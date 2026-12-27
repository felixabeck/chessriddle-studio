//! The Coach's tools for the rest of the notebook (`d-20261220-20`): the focus, archived entries,
//! the kinds of mistake, and deletes. What the player asks for is done directly, with a record and
//! an undo; the area switches (Game notes, Training) still hold for the items of their area.

use std::sync::Arc;

use serde::Deserialize;
use serde_json::{json, Value};

use super::{
    backend::{ToolCall, ToolSpec},
    error::CoachError,
    notebook::{
        CoachAccessDone, CoachAccessRefusal, CoachDeleteKind, MistakeKindChange, NotebookEntryKind,
        NotebookError, NotebookStore, MAX_ACCESS_ITEMS, MAX_CATEGORY_NAME_CHARS,
        MAX_FOCUS_PRINCIPLES, MAX_MISTAKE_CATEGORIES,
    },
    notebook_note_tools::notes_budget_refusal,
    personal::PersonalActivity,
    tool_result::{error_result, invalid_arguments, map_store_error, tool_arguments},
};

pub(crate) const SET_FOCUS: &str = "set_focus";
pub(crate) const RESTORE_NOTE: &str = "restore_note";
pub(crate) const WRITE_MISTAKE_KINDS: &str = "write_mistake_kinds";
pub(crate) const DELETE_ITEMS: &str = "delete_items";

/// The tools, offered in every personal turn.
pub(crate) fn tool_specs() -> Vec<ToolSpec> {
    let ids = |description: &str| {
        json!({
            "type": "array",
            "maxItems": MAX_FOCUS_PRINCIPLES,
            "items": { "type": "string" },
            "description": description
        })
    };
    vec![
        ToolSpec {
            name: SET_FOCUS,
            description: "Put principles in the player's focus and take others out, when the \
                          player asks for it or agrees. At most 5 are in focus; ids_out leave \
                          first, so one call swaps them. undo_changes takes it back.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "ids_in": ids("Identifiers of active principles to put in focus."),
                    "ids_out": ids("Identifiers of principles to take out of focus.")
                },
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: RESTORE_NOTE,
            description: "Bring an archived notebook entry back. search_notebook marks archived \
                          entries.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "id": { "type": "string", "description": "Identifier of the archived entry." }
                },
                "required": ["id"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: WRITE_MISTAKE_KINDS,
            description: "Change the player's kinds of mistake when the player asks for it, one \
                          operation after the other: add (name), rename (name, new_name), move \
                          (name, position from 1) or delete (name). Takeaways keep a renamed \
                          kind; those of a deleted kind have none. The result says per operation \
                          what was done. undo_changes takes it back.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "operations": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": MAX_ACCESS_ITEMS,
                        "items": {
                            "type": "object",
                            "properties": {
                                "op": { "type": "string", "enum": ["add", "rename", "move", "delete"] },
                                "name": { "type": "string" },
                                "new_name": { "type": "string" },
                                "position": { "type": "integer", "minimum": 1, "maximum": MAX_MISTAKE_CATEGORIES }
                            },
                            "required": ["op", "name"],
                            "additionalProperties": false
                        }
                    }
                },
                "required": ["operations"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: DELETE_ITEMS,
            description: "Delete notebook entries, game notes or training materials, \
                          only when the player asked for exactly that, and then with \
                          player_agreed. Archive an entry instead when the player only wants it \
                          out of the way. A material takes its file with it. The result says per item \
                          what was deleted. undo_changes brings them back.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "items": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": MAX_ACCESS_ITEMS,
                        "items": {
                            "type": "object",
                            "properties": {
                                "kind": {
                                    "type": "string",
                                    "enum": ["entry", "game_note", "material"],
                                    "description": "entry: a principle, lesson, note, procedure or note of yours."
                                },
                                "id": { "type": "string" }
                            },
                            "required": ["kind", "id"],
                            "additionalProperties": false
                        }
                    },
                    "player_agreed": {
                        "type": "boolean",
                        "description": "true only when the player asked for this delete in this conversation."
                    }
                },
                "required": ["items", "player_agreed"],
                "additionalProperties": false
            }),
        },
    ]
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FocusArgs {
    #[serde(default)]
    ids_in: Vec<String>,
    #[serde(default)]
    ids_out: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RestoreArgs {
    id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct KindsArgs {
    operations: Vec<MistakeKindChange>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DeleteArgs {
    items: Vec<DeleteArg>,
    player_agreed: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DeleteArg {
    kind: CoachDeleteKind,
    id: String,
}

fn refusal_text(refusal: &CoachAccessRefusal) -> String {
    match refusal {
        CoachAccessRefusal::NotFound(name) => format!("Nothing was found for '{name}'."),
        CoachAccessRefusal::NotAPrinciple(title) => {
            format!("'{title}' is no principle; only principles can be in focus.")
        }
        CoachAccessRefusal::Archived(title) => {
            format!("'{title}' is archived; bring it back with restore_note first.")
        }
        CoachAccessRefusal::NotArchived => "The entry is not archived.".to_owned(),
        CoachAccessRefusal::FocusFull => format!(
            "At most {MAX_FOCUS_PRINCIPLES} principles are in focus. Ask the player which one \
             leaves, and name it in ids_out."
        ),
        CoachAccessRefusal::TurnLimit => {
            "This answer has made as many changes as one answer may; go on in the next one."
                .to_owned()
        }
        CoachAccessRefusal::NameTaken => "Another kind of mistake has that name.".to_owned(),
        CoachAccessRefusal::BadName => {
            format!("A name has 1 to {MAX_CATEGORY_NAME_CHARS} characters.")
        }
        CoachAccessRefusal::KindsFull => {
            format!("At most {MAX_MISTAKE_CATEGORIES} kinds of mistake fit.")
        }
        CoachAccessRefusal::KindsNotSetUp => {
            "The kinds of mistake are not set up yet; they are when the player opens a game note \
             for the first time."
                .to_owned()
        }
    }
}

fn done_json(status: &str, done: &CoachAccessDone) -> Value {
    json!({ "outcome": status, "id": done.id, "title": done.title, "change_id": done.change_id })
}

pub(crate) struct NotebookAccessTools {
    notebook: Arc<NotebookStore>,
    turn_id: String,
    writes_game_notes: bool,
    writes_training: bool,
}

impl NotebookAccessTools {
    pub(crate) fn new(
        notebook: Arc<NotebookStore>,
        turn_id: String,
        writes_game_notes: bool,
        writes_training: bool,
    ) -> Self {
        Self {
            notebook,
            turn_id,
            writes_game_notes,
            writes_training,
        }
    }

    /// Runs `call` when it is one of these tools; `None` otherwise.
    pub(crate) async fn execute(
        &self,
        call: &ToolCall,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Option<Result<String, CoachError>> {
        let arguments = call.arguments.as_str();
        let result = match call.name.as_str() {
            SET_FOCUS => self.set_focus(arguments, on_activity).await,
            RESTORE_NOTE => self.restore(arguments, on_activity).await,
            WRITE_MISTAKE_KINDS => self.write_kinds(arguments, on_activity).await,
            DELETE_ITEMS => self.delete(arguments, on_activity).await,
            _ => return None,
        };
        Some(result)
    }

    async fn set_focus(
        &self,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let args: FocusArgs = match tool_arguments(
            arguments,
            "expected { ids_in?: [id], ids_out?: [id] }, at least one id, none in both.",
        ) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        if !(1..=2 * MAX_FOCUS_PRINCIPLES).contains(&(args.ids_in.len() + args.ids_out.len())) {
            return Ok(invalid_arguments(&format!(
                "give 1 to {} ids in ids_in and ids_out together.",
                2 * MAX_FOCUS_PRINCIPLES
            )));
        }
        if let Some(id) = args.ids_in.iter().find(|id| args.ids_out.contains(id)) {
            return Ok(invalid_arguments(&format!(
                "'{id}' is in both ids_in and ids_out."
            )));
        }
        on_activity(PersonalActivity::noting(None));
        match self
            .notebook
            .coach_set_focus(self.turn_id.clone(), args.ids_out, args.ids_in)
            .await
        {
            Ok(Ok(changes)) => Ok(json!({
                "changes": changes
                    .iter()
                    .map(|(done, focus)| done_json(if *focus { "focused" } else { "unfocused" }, done))
                    .collect::<Vec<_>>(),
            })
            .to_string()),
            Ok(Err(refusal)) => Ok(error_result(&format!(
                "Refused, nothing was changed: {}",
                refusal_text(&refusal)
            ))),
            Err(error) => map_store_error(error, &self.turn_id, SET_FOCUS),
        }
    }

    async fn restore(
        &self,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let args: RestoreArgs = match tool_arguments(arguments, "expected { id: string }.") {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        // A restored Coach's note is in every briefing again, so it needs room like a new one.
        let entry = match self.notebook.get_entry(args.id.clone()).await {
            Ok(entry) => entry,
            Err(error) => return map_store_error(error, &self.turn_id, RESTORE_NOTE),
        };
        if let Some(note) =
            entry.filter(|entry| entry.archived && entry.kind == NotebookEntryKind::CoachNote)
        {
            if let Some(refusal) = notes_budget_refusal(
                &self.notebook,
                &self.turn_id,
                None,
                &note.title,
                &note.body,
                note.group.as_deref(),
            )
            .await?
            {
                return Ok(refusal);
            }
        }
        on_activity(PersonalActivity::noting(None));
        match self
            .notebook
            .coach_restore_entry(self.turn_id.clone(), args.id)
            .await
        {
            Ok(Ok(done)) => Ok(done_json("restored", &done).to_string()),
            Ok(Err(refusal)) => Ok(error_result(&format!(
                "Refused: {}",
                refusal_text(&refusal)
            ))),
            Err(error) => map_store_error(error, &self.turn_id, RESTORE_NOTE),
        }
    }

    async fn write_kinds(
        &self,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let args: KindsArgs = match tool_arguments(
            arguments,
            &format!(
                "expected {{ operations: [1 to {MAX_ACCESS_ITEMS} of {{ op: \
                 add|rename|move|delete, name, new_name?, position? }}] }}."
            ),
        ) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        if !(1..=MAX_ACCESS_ITEMS).contains(&args.operations.len()) {
            return Ok(invalid_arguments(&format!(
                "give 1 to {MAX_ACCESS_ITEMS} operations per call."
            )));
        }
        on_activity(PersonalActivity::noting(None));
        let mut items = Items::default();
        for operation in args.operations {
            let (status, name) = match &operation {
                MistakeKindChange::Add { name } => ("added", name.clone()),
                MistakeKindChange::Rename { name, .. } => ("renamed", name.clone()),
                MistakeKindChange::Move { name, .. } => ("moved", name.clone()),
                MistakeKindChange::Delete { name } => ("deleted", name.clone()),
            };
            if items.store_failed {
                items.not_attempted(&name);
                continue;
            }
            let outcome = self
                .notebook
                .coach_change_mistake_kind(self.turn_id.clone(), operation)
                .await;
            self.push_item(&mut items, status, &name, outcome, WRITE_MISTAKE_KINDS)?;
        }
        Ok(items.answer("operations"))
    }

    async fn delete(
        &self,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let args: DeleteArgs = match tool_arguments(
            arguments,
            &format!(
                "expected {{ items: [1 to {MAX_ACCESS_ITEMS} of {{ kind: \
                 entry|game_note|material, id }}], player_agreed: boolean }}."
            ),
        ) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        if !(1..=MAX_ACCESS_ITEMS).contains(&args.items.len()) {
            return Ok(invalid_arguments(&format!(
                "give 1 to {MAX_ACCESS_ITEMS} items per call."
            )));
        }
        if !args.player_agreed {
            return Ok(error_result(
                "Refused, nothing was deleted: ask the player first, then call again with \
                 player_agreed.",
            ));
        }
        on_activity(PersonalActivity::noting(None));
        let mut items = Items::default();
        for DeleteArg { kind, id } in args.items {
            if items.store_failed {
                items.not_attempted(&id);
                continue;
            }
            let switched_off = match kind {
                CoachDeleteKind::GameNote if !self.writes_game_notes => Some("game notes"),
                CoachDeleteKind::Material if !self.writes_training => Some("the training side"),
                _ => None,
            };
            if let Some(area) = switched_off {
                items.refused(
                    &id,
                    &format!("The player has switched off writing {area} for the Coach."),
                );
                continue;
            }
            match self
                .notebook
                .coach_delete(self.turn_id.clone(), kind, id.clone())
                .await
            {
                Err(NotebookError::InvalidInput) => items.refused(&id, "This is no identifier."),
                outcome => self.push_item(&mut items, "deleted", &id, outcome, DELETE_ITEMS)?,
            }
        }
        Ok(items.answer("items"))
    }

    /// Adds one item's outcome. After a store failure the items left are not tried, because they
    /// would fail too; what earlier items did stays in the answer.
    fn push_item(
        &self,
        items: &mut Items,
        status: &str,
        name: &str,
        outcome: Result<Result<CoachAccessDone, CoachAccessRefusal>, NotebookError>,
        tool: &str,
    ) -> Result<(), CoachError> {
        match outcome {
            Ok(Ok(done)) => items.list.push(done_json(status, &done)),
            Ok(Err(refusal)) => items.refused(name, &refusal_text(&refusal)),
            Err(NotebookError::Cancelled) => return Err(CoachError::Cancelled),
            Err(error) => {
                log::warn!(
                    "personal_coach: {tool} stopped (turn_id={}): the notebook store failed: {error:?}",
                    self.turn_id
                );
                items.store_failed = true;
                items
                    .list
                    .push(json!({ "outcome": "failed", "item": name }));
            }
        }
        Ok(())
    }
}

/// The outcomes of one call, item by item.
#[derive(Default)]
struct Items {
    list: Vec<Value>,
    store_failed: bool,
}

impl Items {
    fn refused(&mut self, name: &str, reason: &str) {
        self.list
            .push(json!({ "outcome": "refused", "item": name, "reason": reason }));
    }

    fn not_attempted(&mut self, name: &str) {
        self.list
            .push(json!({ "outcome": "notAttempted", "item": name }));
    }

    /// The tool's answer, with the list under `key`.
    fn answer(self, key: &str) -> String {
        let mut answer = json!({ key: self.list });
        if self.store_failed {
            answer["error"] = json!(
                "The notebook could not be written. The items with the outcome failed or \
                 notAttempted were not changed; tell the player."
            );
        }
        answer.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::coach::notebook::{CoachWriteEntryInput, CreateNotebookEntryInput};

    async fn store() -> (Arc<NotebookStore>, tempfile::TempDir) {
        crate::coach::notebook::tests::test_store().await
    }

    async fn run(
        store: &Arc<NotebookStore>,
        (game_notes, training): (bool, bool),
        name: &str,
        arguments: Value,
    ) -> Value {
        let tools =
            NotebookAccessTools::new(Arc::clone(store), "turn-1".into(), game_notes, training);
        let call = ToolCall {
            id: "call-1".into(),
            name: name.into(),
            arguments: arguments.to_string(),
            extra_content: None,
        };
        let text = tools.execute(&call, &mut |_| {}).await.unwrap().unwrap();
        serde_json::from_str(&text).unwrap_or_else(|_| panic!("{text}"))
    }

    async fn entry(store: &Arc<NotebookStore>, kind: NotebookEntryKind, title: &str) -> String {
        store
            .coach_write_entry(CoachWriteEntryInput {
                turn_id: "turn-0".into(),
                kind,
                title: title.into(),
                body: "Body".into(),
                ..CoachWriteEntryInput::default()
            })
            .await
            .unwrap()
            .entry
            .id
    }

    const ALL: (bool, bool) = (true, true);

    #[tokio::test]
    async fn set_focus_names_a_full_focus_and_swaps() {
        let (store, _dir) = store().await;
        let mut ids = Vec::new();
        for index in 0..6 {
            ids.push(entry(&store, NotebookEntryKind::Principle, &format!("P{index}")).await);
        }
        let five = run(&store, ALL, SET_FOCUS, json!({ "ids_in": ids[..5] })).await;
        assert_eq!(five["changes"].as_array().unwrap().len(), 5);
        let full = run(&store, ALL, SET_FOCUS, json!({ "ids_in": [ids[5]] })).await;
        assert!(
            full["error"].as_str().unwrap().contains("ids_out"),
            "{full}"
        );
        let swap = json!({ "ids_in": [ids[5]], "ids_out": [ids[0]] });
        let swapped = run(&store, ALL, SET_FOCUS, swap).await;
        assert_eq!(swapped["changes"][0]["outcome"], "unfocused");
        assert_eq!(swapped["changes"][1]["outcome"], "focused");
        let both = json!({ "ids_in": [ids[5]], "ids_out": [ids[5]] });
        for (invalid, reason) in [(both, "in both"), (json!({}), "give 1 to 10 ids")] {
            let refused = run(&store, ALL, SET_FOCUS, invalid).await;
            let error = refused["error"].as_str().unwrap();
            assert!(
                error.starts_with("Invalid arguments") && error.contains(reason),
                "{error}"
            );
        }
        let note = entry(&store, NotebookEntryKind::Note, "Note").await;
        let refused = run(&store, ALL, SET_FOCUS, json!({ "ids_in": [note] })).await;
        assert!(refused["error"].as_str().unwrap().contains("no principle"));
    }

    #[tokio::test]
    async fn too_many_items_are_refused_with_the_limit_and_a_wrong_one_with_its_place() {
        let (store, _dir) = store().await;
        let kinds = |count: usize| json!({ "operations": vec![json!({ "op": "add", "name": "K" }); count] });
        let items = |count: usize| json!({ "items": vec![json!({ "kind": "entry", "id": "e" }); count], "player_agreed": true });
        for (name, arguments, reason) in [
            (WRITE_MISTAKE_KINDS, kinds(0), "operations per call."),
            (
                WRITE_MISTAKE_KINDS,
                kinds(MAX_ACCESS_ITEMS + 1),
                "operations per call.",
            ),
            (
                WRITE_MISTAKE_KINDS,
                json!({ "operations": [{ "op": "add", "name": "K" }, { "op": "rise", "name": "K" }] }),
                "operations[1]",
            ),
            (DELETE_ITEMS, items(0), "items per call."),
            (DELETE_ITEMS, items(MAX_ACCESS_ITEMS + 1), "items per call."),
            (
                DELETE_ITEMS,
                json!({ "items": [{ "kind": "entry", "id": 7 }], "player_agreed": true }),
                "items[0].id: invalid type",
            ),
        ] {
            let refused = run(&store, ALL, name, arguments).await;
            let error = refused["error"].as_str().unwrap();
            assert!(
                error.starts_with("Invalid arguments") && error.contains(reason),
                "{reason}: {error}"
            );
        }
    }

    #[tokio::test]
    async fn delete_needs_the_players_word_and_each_item_answers_for_itself() {
        let (store, _dir) = store().await;
        let id = entry(&store, NotebookEntryKind::Note, "Note").await;
        let items = json!([
            { "kind": "material", "id": "m-1" },
            { "kind": "game_note", "id": "g-1" },
            { "kind": "entry", "id": "missing" },
            { "kind": "entry", "id": id },
        ]);
        let asked = run(
            &store,
            ALL,
            DELETE_ITEMS,
            json!({ "items": items, "player_agreed": false }),
        )
        .await;
        assert!(asked["error"].as_str().unwrap().contains("ask the player"));
        let answer = run(
            &store,
            (false, false),
            DELETE_ITEMS,
            json!({ "items": items, "player_agreed": true }),
        )
        .await;
        let outcomes = answer["items"].as_array().unwrap();
        assert!(outcomes[0]["reason"]
            .as_str()
            .unwrap()
            .contains("switched off writing the training side"));
        assert!(outcomes[1]["reason"]
            .as_str()
            .unwrap()
            .contains("switched off writing game notes"));
        assert!(outcomes[2]["reason"]
            .as_str()
            .unwrap()
            .contains("Nothing was found"));
        assert_eq!(outcomes[3]["outcome"], "deleted");
        assert_eq!(outcomes[3]["title"], "Note");
    }

    #[tokio::test]
    async fn a_store_failure_names_the_failed_item_and_the_ones_not_tried() {
        let dir = tempfile::tempdir().unwrap();
        // Without the app's instance lock the store cannot be opened.
        let closed = NotebookStore::for_test(
            crate::infra::path_authority::AppDataDir::for_test(dir.path()),
            false,
            10,
            Arc::new(|| 0),
        );
        let items = json!([
            { "kind": "entry", "id": "e-1" },
            { "kind": "entry", "id": "e-2" },
        ]);
        let operations = json!([
            { "op": "add", "name": "e-1" },
            { "op": "delete", "name": "e-2" },
        ]);
        for (tool, arguments, key) in [
            (
                DELETE_ITEMS,
                json!({ "items": items, "player_agreed": true }),
                "items",
            ),
            (
                WRITE_MISTAKE_KINDS,
                json!({ "operations": operations }),
                "operations",
            ),
        ] {
            let answer = run(&closed, ALL, tool, arguments).await;
            assert_eq!(
                answer[key],
                json!([
                    { "outcome": "failed", "item": "e-1" },
                    { "outcome": "notAttempted", "item": "e-2" },
                ])
            );
            assert!(answer["error"]
                .as_str()
                .unwrap()
                .contains("failed or notAttempted were not changed"));
        }
    }

    #[tokio::test]
    async fn an_id_that_is_none_is_refused_and_the_next_item_still_runs() {
        let (store, _dir) = store().await;
        let id = entry(&store, NotebookEntryKind::Note, "Note").await;
        let items = json!([{ "kind": "entry", "id": "" }, { "kind": "entry", "id": id }]);
        let arguments = json!({ "items": items, "player_agreed": true });
        let answer = run(&store, ALL, DELETE_ITEMS, arguments).await;
        assert_eq!(answer["items"][0]["reason"], "This is no identifier.");
        assert_eq!(answer["items"][1]["outcome"], "deleted");
        assert!(answer.get("error").is_none());
    }

    #[tokio::test]
    async fn the_kinds_of_mistake_and_an_archived_entry_answer_with_their_outcome() {
        let (store, _dir) = store().await;
        let add = json!({ "operations": [{ "op": "add", "name": "Endgame" }] });
        let unset = run(&store, ALL, WRITE_MISTAKE_KINDS, add.clone()).await;
        assert_eq!(unset["operations"][0]["outcome"], "refused");
        store
            .list_mistake_categories(vec!["Time".into()])
            .await
            .unwrap();
        let added = run(&store, ALL, WRITE_MISTAKE_KINDS, add).await;
        assert_eq!(added["operations"][0]["outcome"], "added");
        let mixed = json!({ "operations": [
            { "op": "rename", "name": "endgame", "new_name": "Time" },
            { "op": "move", "name": "Endgame", "position": 1 },
        ] });
        let mixed = run(&store, ALL, WRITE_MISTAKE_KINDS, mixed).await;
        assert_eq!(mixed["operations"][0]["outcome"], "refused");
        assert_eq!(mixed["operations"][1]["outcome"], "moved");

        let id = entry(&store, NotebookEntryKind::Lesson, "Lesson").await;
        let active = run(&store, ALL, RESTORE_NOTE, json!({ "id": id })).await;
        assert!(active["error"].as_str().unwrap().contains("not archived"));
        store.set_entry_archived(id.clone(), true).await.unwrap();
        let restored = run(&store, ALL, RESTORE_NOTE, json!({ "id": id })).await;
        assert_eq!(restored["outcome"], "restored");
    }

    /// f-20261224-68: a restored Coach's note counts toward the budget like a new one.
    #[tokio::test]
    async fn a_coach_note_comes_back_only_while_the_budget_has_room() {
        let (store, _dir) = store().await;
        let mut ids = Vec::new();
        for title in ["Archived", "Active"] {
            let note = store
                .create_entry(CreateNotebookEntryInput {
                    kind: NotebookEntryKind::CoachNote,
                    title: title.into(),
                    body: "x".repeat(9_000),
                    ..CreateNotebookEntryInput::default()
                })
                .await
                .unwrap();
            ids.push(note.id);
        }
        store
            .set_entry_archived(ids[0].clone(), true)
            .await
            .unwrap();
        let restore = json!({ "id": ids[0] });
        let refused = run(&store, ALL, RESTORE_NOTE, restore.clone()).await;
        assert!(
            refused["error"]
                .as_str()
                .unwrap()
                .starts_with("Refused: your notes"),
            "{refused}"
        );
        // Another kind of entry needs no room among the notes.
        let lesson = store
            .create_entry(CreateNotebookEntryInput {
                kind: NotebookEntryKind::Lesson,
                title: "Lesson".into(),
                body: "x".repeat(9_000),
                ..CreateNotebookEntryInput::default()
            })
            .await
            .unwrap()
            .id;
        store
            .set_entry_archived(lesson.clone(), true)
            .await
            .unwrap();
        let other = run(&store, ALL, RESTORE_NOTE, json!({ "id": lesson })).await;
        assert_eq!(other["outcome"], "restored", "{other}");
        store
            .set_entry_archived(ids[1].clone(), true)
            .await
            .unwrap();
        let restored = run(&store, ALL, RESTORE_NOTE, restore).await;
        assert_eq!(restored["outcome"], "restored", "{restored}");
    }
}
