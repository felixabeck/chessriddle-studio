use std::sync::Mutex;

use async_trait::async_trait;

use super::*;
use crate::{
    coach::{
        notebook::KeptRepertoireMove,
        personal_bridge::{BridgeFailure, PersonalToolOutcome},
        personal_databases::{validate_lookup, LookupDatabaseInput, PersonalLookupInput},
        repertoire_files::{validate_repertoire_files, RepertoireFileInput},
    },
    infra::path_authority::{AppDataDir, PathRef},
};

fn database(id: &str) -> DatabaseHandle {
    DatabaseHandle::new(PathRef { id: id.into() })
}

fn file(id: &str) -> FileWorkspaceHandle {
    FileWorkspaceHandle::new(PathRef { id: id.into() })
}

fn lookup() -> LookupList {
    validate_lookup(Some(PersonalLookupInput::List {
        databases: vec![serde_json::from_value::<LookupDatabaseInput>(
            json!({ "handle": database("mega"), "title": "Mega" }),
        )
        .unwrap()],
    }))
    .unwrap()
}

fn database_alias() -> String {
    match lookup() {
        LookupList::Listed(databases) => databases[0].alias.clone(),
        _ => unreachable!("one database was listed"),
    }
}

fn files() -> Vec<RepertoireFile> {
    validate_repertoire_files(vec![RepertoireFileInput {
        handle: file("najdorf"),
        name: "Najdorf".into(),
        color: None,
        chapters: 3,
    }])
    .unwrap()
}

/// A window that keeps what it was asked and gives `answer`.
struct Window {
    asked: Mutex<Vec<PersonalToolCall>>,
    answer: Result<PersonalToolOutcome, BridgeFailure>,
}

#[async_trait]
impl PersonalToolBridge for Window {
    async fn ask(
        &self,
        call: PersonalToolCall,
        _cancellation: &CancellationToken,
    ) -> Result<PersonalToolOutcome, BridgeFailure> {
        self.asked.lock().unwrap().push(call);
        self.answer.clone()
    }
}

fn notebook(dir: &tempfile::TempDir) -> Arc<NotebookStore> {
    NotebookStore::for_test(
        AppDataDir::for_test(dir.path()),
        true,
        10,
        Arc::new(|| 1_700_000_000_000),
    )
}

async fn run_with(
    answer: Result<PersonalToolOutcome, BridgeFailure>,
    name: &str,
    arguments: Value,
) -> (String, Vec<PersonalToolCall>) {
    let (list, files) = (lookup(), files());
    let dir = tempfile::tempdir().unwrap();
    let window = Arc::new(Window {
        asked: Mutex::new(Vec::new()),
        answer,
    });
    let bridge: Arc<dyn PersonalToolBridge> = window.clone();
    let tools = RepertoireCheckTools {
        list: &list,
        files: &files,
        bridge: Some(bridge),
        cancellation: CancellationToken::new(),
        notebook: notebook(&dir),
        turn_id: "t-1".into(),
        writes_repertoires: true,
    };
    let call = ToolCall {
        id: "c".into(),
        name: name.into(),
        arguments: arguments.to_string(),
        extra_content: None,
    };
    let text = tools.execute(&call, &mut |_| {}).await.unwrap().unwrap();
    let asked = window.asked.lock().unwrap().clone();
    (text, asked)
}

async fn run(name: &str, arguments: Value) -> (String, Vec<PersonalToolCall>) {
    let answer = PersonalToolOutcome::Ok {
        text: "done".into(),
    };
    run_with(Ok(answer), name, arguments).await
}

const EVERYTHING: RepertoireCheckPart = RepertoireCheckPart {
    file: None,
    chapters: None,
    color: None,
};

#[tokio::test]
async fn a_check_starts_only_when_the_player_asked() {
    for arguments in [
        json!({ "action": "start" }),
        json!({ "action": "start", "player_asked": false }),
    ] {
        let (text, asked) = run(CHECK_REPERTOIRE, arguments).await;
        assert!(text.contains("only when the player asked"), "{text}");
        assert!(asked.is_empty());
    }
    let (_, asked) = run(
        CHECK_REPERTOIRE,
        json!({ "action": "start", "player_asked": true }),
    )
    .await;
    assert_eq!(
        asked,
        [PersonalToolCall::CheckRepertoire {
            request: RepertoireCheckAction::Start {
                part: EVERYTHING,
                reuse_days: DEFAULT_REUSE_DAYS,
            }
        }]
    );
}

#[tokio::test]
async fn a_part_is_named_by_alias_and_chapters_go_with_one_file() {
    let alias = files()[0].alias.clone();
    let start = |rest: Value| {
        let mut arguments = json!({ "action": "start", "player_asked": true });
        arguments
            .as_object_mut()
            .unwrap()
            .extend(rest.as_object().unwrap().clone());
        arguments
    };
    let (_, asked) = run(
        CHECK_REPERTOIRE,
        start(json!({ "file": alias, "chapters": [3, 1, 3], "color": "black", "reuse_days": 0 })),
    )
    .await;
    assert_eq!(
        asked,
        [PersonalToolCall::CheckRepertoire {
            request: RepertoireCheckAction::Start {
                part: RepertoireCheckPart {
                    file: Some(file("najdorf")),
                    chapters: Some(vec![1, 3]),
                    color: Some(PersonalColor::Black),
                },
                reuse_days: 0,
            }
        }]
    );
    for refused in [
        start(json!({ "file": "r000000" })),
        start(json!({ "chapters": [1] })),
        start(json!({ "file": alias, "chapters": [] })),
        start(json!({ "file": alias, "chapters": [0] })),
        start(json!({ "reuse_days": MAX_REUSE_DAYS + 1 })),
        start(json!({ "threshold": 0.4 })),
        json!({ "action": "stop", "file": alias }),
        json!({ "action": "delete" }),
    ] {
        let (text, asked) = run(CHECK_REPERTOIRE, refused.clone()).await;
        assert!(asked.is_empty(), "{refused}: {text}");
    }
    let (_, asked) = run(CHECK_REPERTOIRE, json!({ "action": "pause" })).await;
    assert_eq!(
        asked,
        [PersonalToolCall::CheckRepertoire {
            request: RepertoireCheckAction::Pause
        }]
    );
}

#[tokio::test]
async fn a_late_answer_to_a_start_is_unconfirmed_and_to_a_reading_too_slow() {
    let late = || Err(BridgeFailure::TooSlow);
    let (text, _) = run_with(
        late(),
        CHECK_REPERTOIRE,
        json!({ "action": "start", "player_asked": true }),
    )
    .await;
    assert!(text.contains("unconfirmed"), "{text}");
    let (text, _) = run_with(late(), REPERTOIRE_CHECK_RESULTS, json!({ "list": "worse" })).await;
    assert!(text.contains("tooSlow"), "{text}");
}

#[tokio::test]
async fn a_loss_is_given_in_pawns_and_reaches_the_window_in_centipawns() {
    let (_, asked) = run(
        REPERTOIRE_CHECK_RESULTS,
        json!({ "list": "worse", "min_loss": 0.35, "database": database_alias(),
                "since": "2024", "min_games": 50, "sort": "games", "limit": 5, "offset": 10 }),
    )
    .await;
    assert_eq!(
        asked,
        [PersonalToolCall::RepertoireCheckResults {
            query: RepertoireCheckQuery {
                part: EVERYTHING,
                list: RepertoireCheckList::Worse,
                min_loss_cp: Some(35),
                games: Some(RepertoireCheckGames {
                    database: database("mega"),
                    start_date: Some("2024.01.01".into()),
                    min_games: 50,
                }),
                sort: RepertoireCheckSort::Games,
                limit: 5,
                offset: 10,
            }
        }]
    );
    // Without a smallest loss none is made up.
    let (_, asked) = run(REPERTOIRE_CHECK_RESULTS, json!({ "list": "worse" })).await;
    assert!(matches!(
        &asked[..],
        [PersonalToolCall::RepertoireCheckResults { query }]
            if query.min_loss_cp.is_none() && query.games.is_none()
    ));
    for refused in [
        json!({ "list": "worse", "min_loss": 0 }),
        json!({ "list": "worse", "min_loss": 0.001 }),
        json!({ "list": "worse", "min_loss": 35 }),
        json!({ "list": "worse", "min_loss": -1 }),
        json!({ "list": "unknown_move", "min_loss": 0.3 }),
        json!({ "list": "worse", "since": "2024" }),
        json!({ "list": "worse", "database": database_alias(), "min_games": 50 }),
        json!({ "list": "worse", "sort": "games" }),
        json!({ "list": "worse", "database": "d000000" }),
        json!({ "list": "worse", "limit": 0 }),
        json!({ "list": "worse", "limit": MAX_RESULTS + 1 }),
        json!({}),
    ] {
        let (text, asked) = run(REPERTOIRE_CHECK_RESULTS, refused.clone()).await;
        assert!(asked.is_empty(), "{refused}: {text}");
    }
}

#[tokio::test]
async fn moves_to_confirm_are_legal_in_their_position() {
    let (_, asked) = run(
        CONFIRM_REPERTOIRE_MOVES,
        json!({ "moves": [
            { "line": "1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5", "move": "0-0" },
            { "fen": "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1", "move": "1...c5" },
        ] }),
    )
    .await;
    let [PersonalToolCall::ConfirmRepertoireMoves { moves }] = &asked[..] else {
        panic!("{asked:?}");
    };
    assert_eq!(
        moves.iter().map(|m| m.san.as_str()).collect::<Vec<_>>(),
        ["O-O", "c5"]
    );
    assert!(moves[0]
        .fen
        .starts_with("r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq -"));
    let e4 = json!({ "line": "", "move": "e4" });
    for refused in [
        json!({ "moves": [] }),
        json!({ "moves": [e4, e4, e4, e4] }),
        json!({ "moves": [{ "line": "e4", "move": "Ke2" }] }),
        json!({ "moves": [{ "line": "e4", "move": "e5 Nf3" }] }),
        json!({ "moves": [{ "line": "e4", "move": "" }] }),
        json!({ "moves": [{ "line": "e4", "fen": "x", "move": "e5" }] }),
    ] {
        let (text, asked) = run(CONFIRM_REPERTOIRE_MOVES, refused.clone()).await;
        assert!(asked.is_empty(), "{refused}: {text}");
    }
}

#[tokio::test]
async fn another_tool_is_not_taken() {
    let (list, files) = (lookup(), files());
    let dir = tempfile::tempdir().unwrap();
    let tools = RepertoireCheckTools {
        list: &list,
        files: &files,
        bridge: None,
        cancellation: CancellationToken::new(),
        notebook: notebook(&dir),
        turn_id: "t-1".into(),
        writes_repertoires: true,
    };
    let call = ToolCall {
        id: "c".into(),
        name: "read_repertoire".into(),
        arguments: "{}".into(),
        extra_content: None,
    };
    assert!(tools.execute(&call, &mut |_| {}).await.is_none());
}

/// Runs `keep_repertoire_moves` on `notebook`; the window answers `losses` in order.
async fn keep(
    notebook: &Arc<NotebookStore>,
    writes_repertoires: bool,
    losses: Vec<RepertoireMoveLoss>,
    moves: Value,
) -> (String, usize) {
    let answer = PersonalToolOutcome::RepertoireMoveLosses { moves: losses };
    keep_with(notebook, writes_repertoires, answer, moves).await
}

async fn keep_with(
    notebook: &Arc<NotebookStore>,
    writes_repertoires: bool,
    answer: PersonalToolOutcome,
    moves: Value,
) -> (String, usize) {
    let (list, files) = (lookup(), files());
    let window = Arc::new(Window {
        asked: Mutex::new(Vec::new()),
        answer: Ok(answer),
    });
    let bridge: Arc<dyn PersonalToolBridge> = window.clone();
    let tools = RepertoireCheckTools {
        list: &list,
        files: &files,
        bridge: Some(bridge),
        cancellation: CancellationToken::new(),
        notebook: Arc::clone(notebook),
        turn_id: "t-1".into(),
        writes_repertoires,
    };
    let call = ToolCall {
        id: "c".into(),
        name: KEEP_REPERTOIRE_MOVES.into(),
        arguments: json!({ "moves": moves }).to_string(),
        extra_content: None,
    };
    let text = tools.execute(&call, &mut |_| {}).await.unwrap().unwrap();
    let asked = window.asked.lock().unwrap().len();
    (text, asked)
}

fn loss(san: &str, loss_cp: Option<u32>) -> RepertoireMoveLoss {
    RepertoireMoveLoss {
        position: "p".into(),
        after: format!("p after {san}"),
        san: san.into(),
        loss_cp,
    }
}

fn kept(san: &str, loss_cp: u32, again_if_worse_by_cp: u32) -> KeptRepertoireMove {
    KeptRepertoireMove {
        position: "p".into(),
        after: format!("p after {san}"),
        san: san.into(),
        loss_cp,
        again_if_worse_by_cp,
    }
}

#[tokio::test]
async fn a_move_is_kept_changed_and_let_go_and_each_step_is_undone() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir);
    let f4 = |again: f64| json!([{ "line": "", "move": "f4", "again_if_worse_by": again }]);
    let f4_loss = |cp| vec![loss("f4", Some(cp))];

    keep(&store, true, f4_loss(70), f4(0.5)).await;
    assert_eq!(
        store.kept_repertoire_moves().await.unwrap(),
        [kept("f4", 70, 50)]
    );
    let can_undo = || async {
        let changes = store.list_coach_changes(None).await.unwrap();
        changes.iter().map(|c| c.can_undo).collect::<Vec<_>>()
    };
    assert_eq!(can_undo().await, [true]);
    // The same again records nothing; a loss that changed since does.
    let (text, _) = keep(&store, true, f4_loss(70), f4(0.5)).await;
    assert!(text.contains("unchanged"), "{text}");
    keep(&store, true, f4_loss(90), f4(0.3)).await;
    assert_eq!(
        store.kept_repertoire_moves().await.unwrap(),
        [kept("f4", 90, 30)]
    );
    assert_eq!(can_undo().await, [true, false]);
    let let_go = json!([{ "line": "", "move": "f4", "kept": false }]);
    // Letting go needs no evaluation.
    keep(&store, true, vec![loss("f4", None)], let_go.clone()).await;
    assert!(store.kept_repertoire_moves().await.unwrap().is_empty());
    let (text, _) = keep(&store, true, vec![loss("f4", None)], let_go).await;
    assert!(text.contains("not kept on purpose"), "{text}");

    let changes = store.list_coach_changes(None).await.unwrap();
    assert_eq!(changes.len(), 3);
    assert!(changes.iter().all(|change| change.entry_title == "1. f4"
        && serde_json::to_value(change.entry_kind).unwrap() == "keptMove"));
    assert_eq!(
        changes
            .iter()
            .map(|change| change.can_undo)
            .collect::<Vec<_>>(),
        [true, false, false]
    );
    for (change, left) in changes.iter().zip([
        vec![kept("f4", 90, 30)],
        vec![kept("f4", 70, 50)],
        Vec::new(),
    ]) {
        store.undo_coach_change(change.id.clone()).await.unwrap();
        assert_eq!(store.kept_repertoire_moves().await.unwrap(), left);
    }
}

#[tokio::test]
async fn a_refused_move_leaves_the_others_of_the_call_written() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir);
    let (text, asked) = keep(
        &store,
        true,
        vec![
            loss("a3", None),
            loss("f4", Some(70)),
            loss("g4", Some(110)),
        ],
        json!([
            { "line": "", "move": "a3", "again_if_worse_by": 0.2 },
            { "line": "", "move": "Ke2", "again_if_worse_by": 0.2 },
            { "line": "", "move": "f4" },
            { "line": "", "move": "f4", "again_if_worse_by": 0.2 },
            { "line": "", "move": "f4", "again_if_worse_by": 0 },
            { "line": "", "move": "g4", "again_if_worse_by": 0.4 },
        ]),
    )
    .await;
    assert_eq!(asked, 1);
    for reason in [
        "ChessDB's evaluation of this move is not stored",
        "not a legal move",
        "again_if_worse_by is missing",
        "again_if_worse_by is in pawns",
    ] {
        assert!(text.contains(reason), "{reason}: {text}");
    }
    let mut stored = store.kept_repertoire_moves().await.unwrap();
    stored.sort_by(|a, b| a.san.cmp(&b.san));
    assert_eq!(stored, [kept("f4", 70, 20), kept("g4", 110, 40)]);
}

#[tokio::test]
async fn nothing_is_kept_while_the_switch_is_off_or_the_answers_do_not_match() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir);
    let f4 = json!([{ "line": "", "move": "f4", "again_if_worse_by": 0.2 }]);
    let (text, asked) = keep(&store, false, vec![loss("f4", Some(70))], f4.clone()).await;
    assert!(text.contains("switched off"), "{text}");
    assert_eq!(asked, 0);
    let unreadable = PersonalToolOutcome::Error {
        code: PersonalToolErrorCode::CheckAnswersUnavailable,
    };
    let (text, _) = keep_with(&store, true, unreadable, f4.clone()).await;
    assert!(text.contains("checkAnswersUnavailable"), "{text}");
    let (text, _) = keep(&store, true, Vec::new(), f4).await;
    assert!(text.contains("unavailable"), "{text}");
    assert!(store.kept_repertoire_moves().await.unwrap().is_empty());
    let offered = |on| {
        tool_specs(on)
            .iter()
            .any(|spec| spec.name == KEEP_REPERTOIRE_MOVES)
    };
    assert!(offered(true) && !offered(false));
}
