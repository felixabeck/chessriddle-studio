//! The chat's tools for Coach jobs: `start_job`, `job_status` and `control_job`. Offered while the
//! player lets the Coach write into games and repertoires. The player's request is the approval of
//! a job; Studio does the work ([`super::jobs`]), so the chat only starts and steers it.

use serde::Deserialize;
use serde_json::{json, Value};

use super::{
    backend::ToolSpec,
    error::CoachError,
    game_comment_tools::CommentWriteTools,
    game_comments::{CoachGameStore, ExpectedLine},
    game_note_tools::one_line,
    jobs::{line_key_of, JobControl, CHANGE_KINDS},
    notebook::{
        truncate_chars, CoachJob, JobAction, JobChanges, JobExceptionReason, JobGame, JobPause,
        JobStatus, JobTerms, NewCoachJob, NewJobItem, NotebookError, MAX_JOB_INSTRUCTION_BYTES,
        MAX_JOB_ITEMS, MAX_JOB_LABEL_CHARS, MAX_JOB_NOTES_BYTES, MAX_JOB_TITLE_CHARS,
    },
    personal::{PersonalActivity, PersonalActivitySource},
    repertoire_files::{chapter_ref, find_chapter, find_file, RepertoireFile},
    tool_result::{error_result, invalid_arguments, tool_arguments},
};
use crate::{
    db::coach_game_write::{CoachGameRef, GameLocation, ReadOutcome},
    error::Error,
};

pub(crate) const START_JOB: &str = "start_job";
pub(crate) const JOB_STATUS: &str = "job_status";
pub(crate) const CONTROL_JOB: &str = "control_job";

/// The items a refusal names, and the exceptions a status lists.
const MAX_NAMED: usize = 20;

/// How a turn starts and steers a job, and what a new job takes over from the turn.
#[derive(Clone)]
pub(crate) struct JobDesk {
    pub control: JobControl,
    pub connection: String,
    pub model: String,
    pub effort: Option<String>,
    pub language: String,
    pub workspace: Option<String>,
}

pub(super) fn tool_specs() -> [ToolSpec; 3] {
    let kinds: Vec<&str> = CHANGE_KINDS.iter().map(|(name, _)| *name).collect();
    [
        ToolSpec {
            name: START_JOB,
            description:
                "Start a job: one task Studio carries out over many repertoire chapters or \
                          stored games by itself, one after the other, while the player does other \
                          things. Each gets a fresh Coach with your instruction, so nobody has to \
                          say 'continue'. Use it whenever a task covers more than a few chapters \
                          or games. The player's request is enough: do not ask again and do not do \
                          a trial item unless they want one. Studio shows the progress and offers \
                          pause, stop and one undo. After it started, do not do the work in the \
                          chat as well.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "title": { "type": "string", "description": "A few words for the player's progress line." },
                    "instruction": {
                        "type": "string",
                        "description": "The whole task for one item, complete in itself: whoever does it knows nothing of this chat. Say what to change and how, what must stay, the language, and what the player asked for in particular."
                    },
                    "items": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": MAX_JOB_ITEMS,
                        "items": { "type": "string" },
                        "description": "What to work through, in order: '<file alias>' for every chapter of a repertoire file, '<file alias>:<chapter>', '<database alias>:<id>', or a reviewed game's identifier."
                    },
                    "may_change": {
                        "type": "array",
                        "minItems": 1,
                        "items": { "type": "string", "enum": kinds },
                        "description": "Everything the task needs and nothing else; Studio refuses the rest. comments: texts, the player's and yours. symbols: !, ?, = and the like. lines: new variations and lines, and taking variations out. training: training pauses in a repertoire. details: names, titles, event, date."
                    },
                    "notes": {
                        "type": "string",
                        "description": "What must be the same in every item, such as agreed words for terms. The steps read it and may add to it."
                    }
                },
                "required": ["title", "instruction", "items", "may_change"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: JOB_STATUS,
            description: "How far the newest job is: its state, what is done and left, and the \
                          items it could not do, with the reason.",
            parameters: json!({ "type": "object", "properties": {}, "additionalProperties": false }),
        },
        ToolSpec {
            name: CONTROL_JOB,
            description: "Pause, resume or stop the newest job, or have it try the items again it \
                          could not do. To undo what it changed use undo_changes with job.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["pause", "resume", "stop", "retry_exceptions"] }
                },
                "required": ["action"],
                "additionalProperties": false
            }),
        },
    ]
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StartArgs {
    title: String,
    instruction: String,
    items: Vec<String>,
    may_change: Vec<String>,
    #[serde(default)]
    notes: Option<String>,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
enum ControlAction {
    Pause,
    Resume,
    Stop,
    RetryExceptions,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ControlArgs {
    action: ControlAction,
}

fn changes_of(kinds: &[String]) -> Option<JobChanges> {
    let mut changes = JobChanges::default();
    for kind in kinds {
        match kind.trim() {
            "comments" => changes.comments = true,
            "symbols" => changes.symbols = true,
            "lines" => changes.lines = true,
            "training" => changes.training = true,
            "details" => changes.details = true,
            _ => return None,
        }
    }
    (changes != JobChanges::default()).then_some(changes)
}

fn pause_text(pause: JobPause) -> &'static str {
    match pause {
        JobPause::Player => "the player or you paused it",
        JobPause::CoachOff => "the Coach is switched off",
        JobPause::Notice => "the player has not accepted the connection's current notice",
        JobPause::OtherLibrary => "another Library folder is open than the job was started in",
        JobPause::WritesOff => "the player switched off writing into games and repertoires",
        JobPause::UsageLimit => "the AI plan's limit is reached or its credits are used up",
        JobPause::SignIn => "the connection has to be signed in again",
        JobPause::Connection => "the connection or its model cannot be used",
        JobPause::Provider => "the provider did not answer for an hour",
        JobPause::Failures => "several items in a row failed",
        JobPause::UndoFull => {
            "it keeps as much as its undo may; stop it and start another job for the rest"
        }
        JobPause::Restored => "the notebook was restored from a backup",
        JobPause::Other => "something went wrong",
    }
}

fn exception_text(reason: JobExceptionReason, note: &str) -> String {
    match reason {
        JobExceptionReason::Coach => note.to_owned(),
        JobExceptionReason::Gone => "it is no longer there".to_owned(),
        JobExceptionReason::Changed => {
            "another game stands there now, or its main line changed".to_owned()
        }
        JobExceptionReason::NotEditable => "Studio cannot write it back exactly".to_owned(),
        JobExceptionReason::GaveUp if note.is_empty() => "several attempts did not work".to_owned(),
        JobExceptionReason::GaveUp => format!("several attempts did not work: {note}"),
    }
}

fn status_json(job: &CoachJob) -> Value {
    let mut status = json!({
        "title": job.title,
        "state": match job.status {
            JobStatus::Running => "running",
            JobStatus::Paused => "paused",
            JobStatus::Finished => "finished",
            JobStatus::Stopped => "stopped",
        },
        "items": job.total,
        "done": job.done,
        "left": job.pending.len(),
        "changes_not_undone": job.changes,
    });
    if let Some(pause) = job.pause {
        status["paused_because"] = json!(pause_text(pause));
    }
    if !job.exceptions.is_empty() {
        status["could_not_do"] = job
            .exceptions
            .iter()
            .take(MAX_NAMED)
            .map(|item| json!({ "item": item.label, "reason": exception_text(item.reason, &item.note) }))
            .collect();
        if job.exceptions.len() > MAX_NAMED {
            status["could_not_do_more"] = json!(job.exceptions.len() - MAX_NAMED);
        }
    }
    status
}

/// A label on one line within its bound.
fn label_of(text: &str) -> String {
    one_line(text.trim(), MAX_JOB_LABEL_CHARS)
}

/// An item found by its name, before its game was read.
struct Named {
    name: String,
    game: JobGame,
    place: CoachGameRef,
    label: String,
    /// The main line a reviewed game must still have.
    expected_line: Option<ExpectedLine>,
}

impl CommentWriteTools<'_> {
    pub(super) async fn start_job(
        &self,
        store: &dyn CoachGameStore,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let expected = "expected { title, instruction, items: [names], may_change: [comments, \
                        symbols, lines, training, details], notes? }.";
        let args: StartArgs = match tool_arguments(arguments, expected) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        let Some(desk) = &self.jobs else {
            return Ok(error_result("Jobs are not available in this turn."));
        };
        let Some(allowed) = changes_of(&args.may_change) else {
            return Ok(invalid_arguments(expected));
        };
        let instruction = args.instruction.trim();
        let notes = args.notes.as_deref().unwrap_or("").trim();
        if instruction.is_empty()
            || instruction.len() > MAX_JOB_INSTRUCTION_BYTES
            || notes.len() > MAX_JOB_NOTES_BYTES
        {
            return Ok(invalid_arguments(&format!(
                "the instruction is not empty and at most {MAX_JOB_INSTRUCTION_BYTES} bytes, the \
                 notes at most {MAX_JOB_NOTES_BYTES}."
            )));
        }
        if args.items.is_empty() {
            return Ok(invalid_arguments(
                "items names at least one chapter or game.",
            ));
        }
        let title = label_of(&args.title);
        if title.is_empty() {
            return Ok(invalid_arguments("title is a few words."));
        }
        // Said before the items are read, which takes a moment for many.
        match desk.control.newest().await {
            Ok(Some(job)) if matches!(job.status, JobStatus::Running | JobStatus::Paused) => {
                return Ok(unfinished_job(&job))
            }
            Ok(_) => {}
            Err(error) => return self.job_store_failed(error),
        }
        on_activity(PersonalActivity::with_text(
            PersonalActivitySource::ReadingRepertoire,
            None,
        ));
        let items = match self.job_items(store, &args.items).await? {
            Ok(items) => items,
            Err(refusal) => return Ok(refusal),
        };
        let created = desk
            .control
            .create(NewCoachJob {
                terms: JobTerms {
                    title: truncate_chars(&title, MAX_JOB_TITLE_CHARS),
                    instruction: instruction.to_owned(),
                    allowed,
                    notes: notes.to_owned(),
                    connection: desk.connection.clone(),
                    model: desk.model.clone(),
                    effort: desk.effort.clone(),
                    language: desk.language.clone(),
                    workspace: desk.workspace.clone(),
                },
                items,
            })
            .await;
        match created {
            Ok(job) => Ok(json!({
                "started": status_json(&job),
                "note": "Studio works through the items now, also while the player does something \
                         else, as long as Studio is open. Do not do the work in the chat. Tell the \
                         player that it runs and where they see it: in a line in the Coach panel and \
                         on the Coach page.",
            })
            .to_string()),
            Err(NotebookError::Conflict) => Ok(error_result(
                "Another job is not finished. Nothing was started.",
            )),
            Err(error) => self.job_store_failed(error),
        }
    }

    fn job_store_failed(&self, error: NotebookError) -> Result<String, CoachError> {
        if error == NotebookError::Cancelled {
            return Err(CoachError::Cancelled);
        }
        log::warn!(
            "personal_coach: the jobs could not be read or stored (turn_id={}): {error:?}",
            self.turn_id
        );
        Ok(error_result("The jobs could not be read or stored."))
    }

    /// Every item named, read and with the main line it has now; or the refusal that names the
    /// ones that cannot be worked on. Nothing is started then.
    async fn job_items(
        &self,
        store: &dyn CoachGameStore,
        names: &[String],
    ) -> Result<Result<Vec<NewJobItem>, String>, CoachError> {
        let mut found: Vec<Named> = Vec::new();
        let mut refused: Vec<String> = Vec::new();
        for name in names {
            let name = name.trim();
            match self.items_named(store, name).await? {
                Ok(items) => {
                    for item in items {
                        // An item named twice is worked on once.
                        if !found.iter().any(|known| known.game == item.game) {
                            found.push(item);
                        }
                    }
                }
                Err(reason) => refused.push(format!("{name}: {reason}")),
            }
            if found.len() > MAX_JOB_ITEMS {
                return Ok(Err(error_result(&format!(
                    "A job takes at most {MAX_JOB_ITEMS} chapters and games. Nothing was started; \
                     split the task."
                ))));
            }
        }
        let mut items = Vec::with_capacity(found.len());
        for named in found {
            match self.read_item(store, named).await? {
                Ok(item) => items.push(item),
                Err(reason) => refused.push(reason),
            }
        }
        if !refused.is_empty() {
            let more = refused.len().saturating_sub(MAX_NAMED);
            refused.truncate(MAX_NAMED);
            let mut answer = json!({
                "error": "Nothing was started: some items cannot be worked on. Correct them or \
                          leave them out, and tell the player which ones.",
                "items": refused,
            });
            if more > 0 {
                answer["more"] = json!(more);
            }
            return Ok(Err(answer.to_string()));
        }
        Ok(Ok(items))
    }

    async fn items_named(
        &self,
        store: &dyn CoachGameStore,
        name: &str,
    ) -> Result<Result<Vec<Named>, String>, CoachError> {
        let (file, only) = match find_chapter(self.repertoire_files, name) {
            Some((file, chapter)) => (file, Some(chapter)),
            None => match find_file(self.repertoire_files, name) {
                Some(file) => (file, None),
                None => return self.stored_game_named(name).await,
            },
        };
        let heads = match store.chapters(&file.handle, &self.cancellation).await {
            Ok(chapters) => chapters.heads,
            Err(Error::Cancellation) => return Err(CoachError::Cancelled),
            Err(error) => {
                log::warn!(
                    "personal_coach: {START_JOB} could not read a file (turn_id={}): {}",
                    self.turn_id,
                    error.diagnostic()
                );
                return Ok(Err("the file could not be read".to_owned()));
            }
        };
        let chapter = |file: &RepertoireFile, number: i32, title: Option<&str>| Named {
            name: format!("{}:{number}", file.alias),
            game: JobGame::Chapter {
                file: file.handle.clone(),
                chapter: number,
            },
            place: chapter_ref(&file.handle, number),
            label: label_of(
                &match title.map(str::trim).filter(|title| !title.is_empty()) {
                    Some(title) => format!("{} {number}: {title}", file.name),
                    None => format!("{} {number}", file.name),
                },
            ),
            expected_line: None,
        };
        let numbered = heads
            .iter()
            .zip(1..)
            .map(|(head, number)| chapter(file, number, head.title.as_deref()));
        Ok(match only {
            None if heads.is_empty() => Err("the file has no chapters".to_owned()),
            None => Ok(numbered.collect()),
            Some(only) => numbered
                .into_iter()
                .nth(usize::try_from(only - 1).unwrap_or(usize::MAX))
                .map(|item| vec![item])
                .ok_or_else(|| "the file has no such chapter".to_owned()),
        })
    }

    async fn stored_game_named(
        &self,
        name: &str,
    ) -> Result<Result<Vec<Named>, String>, CoachError> {
        let named = match self.stored_game(name, START_JOB).await? {
            Ok(named) => named,
            Err(refusal) => return Ok(Err(refusal)),
        };
        let CoachGameRef::Database { database, game_id } = &named.game else {
            return Ok(Err("name a chapter by its file's alias".to_owned()));
        };
        Ok(Ok(vec![Named {
            name: name.to_owned(),
            game: JobGame::Stored {
                database: database.clone(),
                source_key: named.plain_source_key.unwrap_or_default(),
                game_id: *game_id,
            },
            label: label_of(&named.title),
            expected_line: named.expected_line,
            place: named.game,
        }]))
    }

    async fn read_item(
        &self,
        store: &dyn CoachGameStore,
        named: Named,
    ) -> Result<Result<NewJobItem, String>, CoachError> {
        let refused = |reason: &str| Ok(Err(format!("{}: {reason}", named.name)));
        let game = match store.read(named.place, &self.cancellation).await {
            Ok(ReadOutcome::Found(game)) => game,
            Ok(ReadOutcome::Missing) => return refused("the game is not in its database"),
            Ok(ReadOutcome::Refused(refusal)) => return refused(refusal.text()),
            Err(Error::Cancellation) => return Err(CoachError::Cancelled),
            Err(error) => {
                log::warn!(
                    "personal_coach: {START_JOB} could not read an item (turn_id={}): {}",
                    self.turn_id,
                    error.diagnostic()
                );
                return refused("it could not be read");
            }
        };
        let without_source = matches!(
            &named.game,
            JobGame::Stored { source_key, .. } if source_key.is_empty()
        );
        if without_source && matches!(game.location, GameLocation::Plain { .. }) {
            return refused("this database is not available for Coach writes");
        }
        let Some(line_key) = line_key_of(&game) else {
            return refused("its moves cannot be read");
        };
        if let Some(expected) = named.expected_line.filter(|line| line.key != line_key) {
            return Ok(Err(format!("{}: {}", named.name, expected.refusal)));
        }
        Ok(Ok(NewJobItem {
            game: named.game,
            label: named.label,
            line_key,
        }))
    }

    pub(super) async fn job_status(&self) -> Result<String, CoachError> {
        let Some(desk) = &self.jobs else {
            return Ok(error_result(NO_JOB));
        };
        match desk.control.newest().await {
            Ok(Some(job)) => Ok(status_json(&job).to_string()),
            Ok(None) => Ok(error_result(NO_JOB)),
            Err(error) => self.job_store_failed(error),
        }
    }

    pub(super) async fn control_job(&self, arguments: &str) -> Result<String, CoachError> {
        let expected = "expected { action: pause|resume|stop|retry_exceptions }.";
        let args: ControlArgs = match tool_arguments(arguments, expected) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        let Some(desk) = &self.jobs else {
            return Ok(error_result(NO_JOB));
        };
        let job = match desk.control.newest().await {
            Ok(Some(job)) => job,
            Ok(None) => return Ok(error_result(NO_JOB)),
            Err(error) => return self.job_store_failed(error),
        };
        let action = match args.action {
            ControlAction::Pause => JobAction::Pause {
                reason: JobPause::Player,
            },
            ControlAction::Resume => JobAction::Resume,
            ControlAction::Stop => JobAction::Stop,
            ControlAction::RetryExceptions => JobAction::RetryExceptions,
        };
        match desk.control.act(job.id.clone(), action).await {
            Ok(job) => Ok(status_json(&job).to_string()),
            Err(NotebookError::Conflict) => {
                let mut answer = status_json(&job);
                answer["error"] = json!("The job's state does not allow this; nothing was done.");
                Ok(answer.to_string())
            }
            Err(error) => self.job_store_failed(error),
        }
    }
}

const NO_JOB: &str = "There is no job.";

fn unfinished_job(job: &CoachJob) -> String {
    let mut answer = status_json(job);
    answer["error"] = json!(
        "Another job is not finished. Nothing was started; ask the player whether to wait for it \
         or to stop it."
    );
    answer.to_string()
}

// The Library fixture is Unix only.
#[cfg(all(test, unix))]
mod tests;
