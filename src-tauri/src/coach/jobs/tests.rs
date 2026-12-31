//! Steps of a job against real repertoire files, with a scripted model.

use serde_json::{json, Value};

use super::*;
use crate::{
    coach::{
        backend::{Round, RoundFailure},
        engine::{EngineLine, Evaluation},
        game_comments::{
            write_stored_game, BusyGameInput, GameWrite, GameWriteOutcome, NativeCoachGames,
        },
        game_note_tools::tests::reviewed_cache,
        notebook::{
            job_tests::job_of, CoachChangeAction, CoachChangeKind, CoachGameRecord,
            CoachUndoResult, JOB_UNDO_BATCH, MAX_ENTRIES, MAX_ITEM_STEPS,
        },
        personal_bridge::{BridgeFailure, PersonalToolCall, PersonalToolOutcome},
        repertoire_files::RepertoireFileInput,
        tool_result::{next_offset, MAX_TOOL_RESULT_BYTES},
        turn::tests::{text, ScriptedBackend},
    },
    db::linked_collections::fixture::Fixture,
    file_workspace::WorkspaceFileType,
    infra::path_authority::{AppDataDir, DatabaseHandle, FileWorkspaceHandle},
};

type Script = Result<Round, RoundFailure>;

const CHAPTERS: [&str; 3] = [
    "[White \"Open games\"]\n[Result \"*\"]\n\n1. e4 {Zentrum.} e5 (1... c5 {Sizilianisch.}) *\n\n",
    "[White \"Closed games\"]\n[Result \"*\"]\n\n1. d4 {Damenbauer.} d5 *\n\n",
    "[White \"English\"]\n[Result \"*\"]\n\n1. c4 {Flanke.} e5 *\n\n",
];

struct Window {
    busy: Mutex<Vec<BusyGameInput>>,
    /// The games asked for before the busy ones are told.
    calm_asks: Mutex<usize>,
}

#[async_trait]
impl PersonalToolBridge for Window {
    async fn ask(
        &self,
        call: PersonalToolCall,
        _token: &CancellationToken,
    ) -> Result<PersonalToolOutcome, BridgeFailure> {
        if call != PersonalToolCall::BusyGames {
            return Err(BridgeFailure::Unavailable);
        }
        let mut calm = lock(&self.calm_asks);
        let games = if *calm > 0 {
            *calm -= 1;
            Vec::new()
        } else {
            lock(&self.busy).clone()
        };
        Ok(PersonalToolOutcome::BusyGames { games })
    }
}

struct CountingAnalyst(usize);

#[async_trait]
impl Analyst for CountingAnalyst {
    async fn analyse(
        &mut self,
        _start_fen: &str,
        _moves: &[String],
        _lines: u16,
        _millis: u32,
    ) -> Result<Vec<EngineLine>, CoachError> {
        self.0 += 1;
        Ok(vec![EngineLine {
            evaluation: Evaluation::Centipawns(20),
            depth: 20,
            san: vec!["Nf3".into()],
        }])
    }
}

pub(crate) struct Bench {
    // Declared first: the fixture's pools close before its directory goes.
    pub(crate) fixture: Fixture,
    pub(crate) file: FileWorkspaceHandle,
    pub(crate) notebook: Arc<NotebookStore>,
    pub(crate) reviews: Arc<ReviewCache>,
    pub(crate) materials: Arc<MaterialFileStore>,
    pub(crate) store: Arc<dyn CoachGameStore>,
    window: Arc<Window>,
    pub(crate) context: JobWindow,
    searches: PlayerSearches,
    turns: Mutex<u32>,
    announced: Arc<Mutex<Vec<String>>>,
    pub(crate) control: JobControl,
    _app: tauri::App<tauri::test::MockRuntime>,
    _dirs: Vec<tempfile::TempDir>,
}

fn listed(file: &FileWorkspaceHandle, name: &str) -> Vec<RepertoireFile> {
    repertoire_files::validate_repertoire_files(vec![RepertoireFileInput {
        handle: file.clone(),
        name: name.into(),
        color: None,
        chapters: 3,
    }])
    .unwrap()
}

pub(crate) async fn bench() -> Bench {
    let fixture = Fixture::new();
    let file = fixture.create("rep", &CHAPTERS.concat(), WorkspaceFileType::Repertoire);
    let dir = tempfile::tempdir().unwrap();
    let notebook = NotebookStore::for_test(
        AppDataDir::for_test(dir.path()),
        true,
        MAX_ENTRIES,
        Arc::new(|| 1_700_000_000_000),
    );
    let (reviews, reviews_dir) = reviewed_cache().await;
    let app = tauri::test::mock_app();
    tauri_specta::Builder::<tauri::test::MockRuntime>::new()
        .events(tauri_specta::collect_events!(
            crate::coach::game_comments::CoachGameChanged
        ))
        .mount_events(&app);
    let store = Arc::new(NativeCoachGames::new(
        crate::StudioState::over(fixture.state.clone()),
        app.handle().clone(),
    ));
    let announced = Arc::new(Mutex::new(Vec::new()));
    let heard = Arc::clone(&announced);
    Bench {
        context: JobWindow {
            workspace: Some("library".into()),
            writes_game_comments: true,
            rules_version: 1,
            lookup: LookupList::NotSent,
            review_sources: Vec::new(),
            repertoire_files: listed(&file, "Repertoire"),
        },
        control: JobControl::new(
            Arc::clone(&notebook),
            Arc::default(),
            Arc::new(move |job| lock(&heard).push(job.to_owned())),
        ),
        materials: MaterialFileStore::for_test(AppDataDir::for_test(dir.path())),
        window: Arc::new(Window {
            busy: Mutex::default(),
            calm_asks: Mutex::default(),
        }),
        searches: PlayerSearches::default(),
        turns: Mutex::default(),
        fixture,
        file,
        notebook,
        reviews,
        store,
        announced,
        _app: app,
        _dirs: vec![dir, reviews_dir],
    }
}

pub(crate) fn tool(name: &str, arguments: Value) -> ToolCall {
    ToolCall {
        id: format!("call-{name}"),
        name: name.into(),
        arguments: arguments.to_string(),
        extra_content: None,
    }
}

fn round(tool_calls: Vec<ToolCall>) -> Script {
    Ok(Round {
        tool_calls,
        ..Round::default()
    })
}

fn finish(result: &str) -> ToolCall {
    tool(
        FINISH_JOB_ITEM,
        json!({ "result": result, "note": "What was done." }),
    )
}

/// The player's comment after `san`, White's first move, of the game called `game`.
fn comment(game: &str, san: &str, text: &str) -> ToolCall {
    tool(
        WRITE_GAME_COMMENTS,
        json!({ "games": [{ "game": game, "comments": [
            { "move_number": 1, "side": "white", "move": san, "player_comment": text }
        ] }] }),
    )
}

fn fail(error: CoachError) -> Script {
    Err(RoundFailure::new(error))
}

impl Bench {
    pub(crate) async fn start(&self, items: usize, allowed: JobChanges) -> String {
        let mut job = job_of(items);
        job.terms.allowed = allowed;
        for (item, chapter) in job.items.iter_mut().zip(1..) {
            item.game = JobGame::Chapter {
                file: self.file.clone(),
                chapter,
            };
            item.line_key = self.line_key(chapter).await.unwrap_or("none".into());
        }
        self.control.create(job).await.unwrap().id
    }

    async fn line_key(&self, chapter: i32) -> Option<String> {
        let place = chapter_ref(&self.file, chapter);
        match self.store.read(place, &CancellationToken::new()).await {
            Ok(ReadOutcome::Found(game)) => line_key_of(&game),
            _ => None,
        }
    }

    async fn step(
        &self,
        job: &str,
        position: u32,
        script: Vec<Script>,
    ) -> (JobStepReport, ScriptedBackend) {
        self.step_with(
            job,
            position,
            ScriptedBackend::new(script),
            None,
            CancellationToken::new(),
        )
        .await
    }

    async fn step_with(
        &self,
        job: &str,
        position: u32,
        backend: ScriptedBackend,
        analyst: Option<&mut CountingAnalyst>,
        cancellation: CancellationToken,
    ) -> (JobStepReport, ScriptedBackend) {
        let turn_id = {
            let mut turns = lock(&self.turns);
            *turns += 1;
            format!("step-{turns}")
        };
        let report = run_step(
            StepRun {
                job,
                turn_id: &turn_id,
                backend: &backend,
                notebook: &self.notebook,
                review_cache: &self.reviews,
                material_files: &self.materials,
                store: Arc::clone(&self.store),
                access: None,
                bridge: Arc::clone(&self.window) as Arc<dyn PersonalToolBridge>,
                engine: analyst.map(|analyst| (analyst as &mut dyn Analyst, &self.searches)),
                window: &self.context,
                cancellation: &cancellation,
                deadline: Duration::from_secs(20),
                engine_wait: Duration::from_millis(80),
            },
            position,
        )
        .await
        .unwrap();
        (report, backend)
    }

    /// Works through the first chapter with one changed comment.
    pub(crate) async fn comment_and_finish(&self, job: &str) {
        let script = vec![round(vec![
            comment("item", "e4", "Centre."),
            finish("done"),
        ])];
        self.step(job, 0, script).await;
    }

    pub(crate) fn stored(&self) -> String {
        std::fs::read_to_string(self.fixture.path("rep")).unwrap()
    }

    async fn undo(&self, job: &str) -> Result<CoachUndoOutcome, NotebookError> {
        self.control
            .undo(
                job,
                &self.materials,
                Some(&*self.store),
                &self.context.review_sources,
                &CancellationToken::new(),
            )
            .await
    }
}

pub(crate) const COMMENTS: JobChanges = JobChanges {
    comments: true,
    symbols: false,
    lines: false,
    training: false,
    details: false,
};
const LINES: JobChanges = JobChanges {
    lines: true,
    ..COMMENTS
};

/// The results of the tools the model called, joined.
fn results(backend: &ScriptedBackend, round: usize) -> String {
    backend
        .seen_round(round)
        .messages
        .iter()
        .filter_map(|message| match message {
            Message::ToolResult { content, .. } => Some(content.as_str()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn asked(backend: &ScriptedBackend) -> String {
    match &backend.seen_round(0).messages[..] {
        [Message::User(text)] => text.clone(),
        other => panic!("a fresh step sends one message: {other:?}"),
    }
}

#[tokio::test]
async fn a_step_does_one_chapter_and_leaves_the_others_alone() {
    let bench = bench().await;
    let job = bench.start(3, COMMENTS).await;
    let (report, backend) = bench
        .step(
            &job,
            1,
            vec![round(vec![
                comment("item", "d4", "Queen's pawn."),
                tool(
                    FINISH_JOB_ITEM,
                    json!({ "result": "done", "note": "Translated.",
                            "shared_notes": "Damenbauer = queen's pawn" }),
                ),
            ])],
        )
        .await;
    assert_eq!(report.outcome, JobStepOutcome::Worked);
    let after = report.job.unwrap();
    assert_eq!((after.done, after.changes), (1, 1));
    assert_eq!(after.pending, [0, 2]);
    // Its message holds the task and this chapter, and nothing of the others.
    let message = asked(&backend);
    for part in ["Translate every comment", "Damenbauer.", "comments"] {
        assert!(message.contains(part), "{part}: {message}");
    }
    assert!(!message.contains("Zentrum."), "{message}");
    let stored = bench.stored();
    assert!(stored.contains("Queen's pawn.") && !stored.contains("Damenbauer."));
    assert!(stored.contains(CHAPTERS[0].trim()) && stored.contains(CHAPTERS[2].trim()));
    // The next item reads what the first one noted.
    let (_, backend) = bench.step(&job, 0, vec![round(vec![finish("done")])]).await;
    assert!(asked(&backend).contains("Damenbauer = queen's pawn"));
}

#[tokio::test]
async fn whatever_the_job_does_not_allow_is_refused_and_writes_nothing() {
    let mut bench = bench().await;
    let other = bench
        .fixture
        .create("other", CHAPTERS[0], WorkspaceFileType::Repertoire);
    bench
        .context
        .repertoire_files
        .extend(listed(&other, "Repertoire"));
    let (own, other_alias) = (
        bench.context.repertoire_files[0].alias.clone(),
        bench.context.repertoire_files[1].alias.clone(),
    );
    let before = bench.stored();
    let on_e4 = |more: Value| {
        let mut change = json!({ "move_number": 1, "side": "white", "move": "e4" });
        change
            .as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        change
    };
    let edit = |field: &str, more: Value| {
        let mut game = json!({ "game": "item" });
        game[field] = json!([on_e4(more)]);
        tool(WRITE_GAME_COMMENTS, json!({ "games": [game] }))
    };
    let line = json!({ "file": own, "add_lines": [{ "chapter": 1, "line": ["e4", "e5", "Nf3"] }] });
    let chapter = json!({ "file": own, "add_chapters": [{ "title": "New", "line": ["e4"] }] });
    let details = json!({ "games": [{ "game": "item", "white": "Other title" }] });
    for (allowed, call, words) in [
        (
            COMMENTS,
            edit("comments", json!({ "symbols": ["!"] })),
            "may not change move symbols",
        ),
        (
            COMMENTS,
            edit("comments", json!({ "training": "paused" })),
            "may not change training",
        ),
        (
            COMMENTS,
            edit("variations", json!({ "action": "add", "moves": ["d4"] })),
            "may not change moves",
        ),
        (
            COMMENTS,
            // One forbidden change refuses the whole edit.
            tool(
                WRITE_GAME_COMMENTS,
                json!({ "games": [{ "game": "item",
                    "comments": [on_e4(json!({ "player_comment": "Centre." }))],
                    "variations": [on_e4(json!({ "action": "add", "moves": ["d4"] }))] }] }),
            ),
            "may not change moves",
        ),
        (COMMENTS, tool(WRITE_REPERTOIRE, line), "not offered"),
        (
            COMMENTS,
            tool(WRITE_GAME_DETAILS, details.clone()),
            "not offered",
        ),
        (LINES, tool(WRITE_REPERTOIRE, chapter), "adds no chapters"),
        (
            LINES,
            comment(&format!("{own}:2"), "d4", "Other chapter."),
            "one game only",
        ),
        (
            LINES,
            comment(&format!("{other_alias}:1"), "e4", "Other file."),
            "one game only",
        ),
        (LINES, comment("board", "e4", "The board."), "one game only"),
        (
            JobChanges {
                details: true,
                ..JobChanges::default()
            },
            comment("item", "e4", "Centre."),
            "not offered",
        ),
        (LINES, tool("create_game", json!({})), "not offered"),
        (
            LINES,
            tool("undo_changes", json!({ "last_answer": true })),
            "not offered",
        ),
        (LINES, tool("start_job", json!({})), "not offered"),
        (LINES, tool("studio_settings", json!({})), "not offered"),
        (LINES, tool("train_one_move", json!({})), "not offered"),
    ] {
        let job = bench.start(1, allowed).await;
        let name = format!("{call:?}");
        let (_, backend) = bench
            .step(
                &job,
                0,
                vec![round(vec![call]), round(vec![finish("done")])],
            )
            .await;
        let answer = results(&backend, 1);
        assert!(answer.contains(words), "{name}: {answer}");
        assert_eq!(bench.stored(), before, "{name}");
        assert!(!backend.seen_round(0).tools.contains(&"start_job"));
    }
    assert!(!std::fs::read_to_string(bench.fixture.path("other"))
        .unwrap()
        .contains("Other file."));
}

#[tokio::test]
async fn an_own_line_that_goes_on_the_main_line_does_not_lock_the_item() {
    let bench = bench().await;
    let job = bench.start(1, LINES).await;
    let alias = bench.context.repertoire_files[0].alias.clone();
    let line = |moves: Value| {
        tool(
            WRITE_REPERTOIRE,
            json!({ "file": alias, "add_lines": [{ "chapter": 1, "line": moves }] }),
        )
    };
    let (report, backend) = bench
        .step(
            &job,
            0,
            vec![
                round(vec![
                    line(json!(["e4", "e5", "Nf3"])),
                    comment("item", "e4", "Centre."),
                ]),
                round(vec![finish("more")]),
            ],
        )
        .await;
    assert_eq!(
        results(&backend, 1).matches("\"written\"").count(),
        2,
        "{}",
        results(&backend, 1)
    );
    assert_eq!(report.job.unwrap().changes, 2);
    // The next step finds the item, says what happened, and may go on.
    let (report, backend) = bench
        .step(
            &job,
            0,
            vec![round(vec![
                line(json!(["e4", "e5", "Nf3", "Nc6"])),
                finish("done"),
            ])],
        )
        .await;
    assert_eq!(report.outcome, JobStepOutcome::Worked);
    let message = asked(&backend);
    assert!(
        message.contains("already changed it") && message.contains("What was done."),
        "{message}"
    );
    assert!(bench.stored().contains("Nc6"));
}

#[tokio::test]
async fn an_item_that_is_another_one_now_is_an_exception_without_a_model_call() {
    let bench = bench().await;
    let job = bench.start(3, COMMENTS).await;
    // The player took the first chapter out of the file.
    std::fs::write(bench.fixture.path("rep"), CHAPTERS[1..].concat()).unwrap();
    let before = bench.stored();
    for (position, reason) in [
        (0, JobExceptionReason::Changed),
        (2, JobExceptionReason::Gone),
    ] {
        let (report, backend) = bench.step(&job, position, Vec::new()).await;
        assert_eq!(report.outcome, JobStepOutcome::Skipped);
        assert_eq!(backend.rounds(), 0);
        let job = report.job.unwrap();
        assert!(
            job.exceptions.iter().any(|item| item.reason == reason),
            "{reason:?}: {:?}",
            job.exceptions
        );
    }
    assert_eq!(bench.stored(), before);
}

/// The rows of the plan's counting table (D), as a step reaches them.
#[tokio::test]
async fn how_a_step_ends_decides_for_the_item_and_for_the_runner() {
    let bench = bench().await;
    let job = bench.start(1, COMMENTS).await;
    let write = || round(vec![comment("item", "e4", "Centre.")]);
    // An hour of a provider that limits, one try a minute, leaves the item healthy.
    for error in [
        CoachError::RateLimited,
        CoachError::ProviderOverloaded,
        CoachError::Network,
    ]
    .iter()
    .cycle()
    .take(60)
    {
        let (report, _) = bench.step(&job, 0, vec![fail(*error)]).await;
        assert_eq!(report.outcome, JobStepOutcome::Failed { error: *error });
        assert_eq!(report.job.unwrap().pending, [0]);
    }
    // After a change a failure costs the item no attempt, and the runner still hears of it; an
    // answer without a finish got on. The third failure without a change ends the item.
    let (report, _) = bench
        .step(&job, 0, vec![write(), fail(CoachError::AnswerCutOff)])
        .await;
    assert_eq!(report.outcome, JobStepOutcome::ItemFailed);
    let again = round(vec![comment("item", "e4", "The centre.")]);
    let (report, _) = bench.step(&job, 0, vec![again, text("Done.")]).await;
    assert_eq!(report.outcome, JobStepOutcome::Worked);
    let (report, _) = bench.step(&job, 0, vec![text("I am done.")]).await;
    assert_eq!(report.outcome, JobStepOutcome::ItemFailed);
    let (report, _) = bench
        .step(&job, 0, vec![fail(CoachError::ContentFiltered)])
        .await;
    assert_eq!(report.outcome, JobStepOutcome::ItemFailed);
    let (report, _) = bench
        .step(&job, 0, vec![fail(CoachError::RequestTooLong)])
        .await;
    let ended = report.job.unwrap();
    assert_eq!(ended.status, JobStatus::Finished);
    assert_eq!(ended.exceptions[0].reason, JobExceptionReason::GaveUp);

    // Another job: the item takes a bounded number of steps, however often there is more to do.
    let job = bench.start(1, COMMENTS).await;
    for _ in 0..MAX_ITEM_STEPS {
        bench.step(&job, 0, vec![round(vec![finish("more")])]).await;
    }
    let ended = bench.notebook.coach_job().await.unwrap().unwrap();
    assert_eq!(ended.exceptions[0].reason, JobExceptionReason::GaveUp);

    let job = bench.start(1, COMMENTS).await;
    let (report, _) = bench
        .step(&job, 0, vec![round(vec![finish("cannot")])])
        .await;
    assert_eq!(report.outcome, JobStepOutcome::Worked);
    let exception = &report.job.unwrap().exceptions[0];
    assert_eq!(exception.reason, JobExceptionReason::Coach);
    assert_eq!(exception.note, "What was done.");
    // Its last item ended the job: no step starts any more.
    let (report, backend) = bench.step(&job, 0, Vec::new()).await;
    assert_eq!(
        (report.outcome, backend.rounds()),
        (JobStepOutcome::Stopped, 0)
    );
}

#[tokio::test]
async fn the_last_round_asks_for_the_finish_and_takes_it() {
    let bench = bench().await;
    let job = bench.start(1, COMMENTS).await;
    let mut script: Vec<Script> = (1..STEP_ROUNDS)
        .map(|_| round(vec![tool(READ_ITEM, json!({}))]))
        .collect();
    script.push(round(vec![finish("more")]));
    let (report, backend) = bench.step(&job, 0, script).await;
    assert_eq!(report.outcome, JobStepOutcome::Worked);
    let last = backend.seen_round(STEP_ROUNDS - 1);
    assert_eq!(
        last.messages.last(),
        Some(&Message::User(LAST_ROUND_LINE.into()))
    );
}

#[tokio::test]
async fn an_unsaved_item_waits_also_when_the_player_begins_to_edit_during_the_step() {
    let bench = bench().await;
    let job = bench.start(1, COMMENTS).await;
    let before = bench.stored();
    *lock(&bench.window.busy) = vec![BusyGameInput::WholeFile {
        file: bench.file.clone(),
    }];
    let (report, backend) = bench.step(&job, 0, Vec::new()).await;
    assert_eq!(report.outcome, JobStepOutcome::Unsaved);
    assert_eq!(backend.rounds(), 0, "nothing was asked of the model");
    *lock(&bench.window.calm_asks) = 1;
    let (report, _) = bench
        .step(&job, 0, vec![round(vec![comment("item", "e4", "Centre.")])])
        .await;
    assert_eq!(report.outcome, JobStepOutcome::Unsaved);
    assert_eq!(report.job.unwrap().pending, [0]);
    assert_eq!(bench.stored(), before);
}

#[tokio::test]
async fn a_job_waits_for_its_library_and_the_players_leave_to_write() {
    let mut bench = bench().await;
    let job = bench.start(1, COMMENTS).await;
    bench.context.workspace = Some("other".into());
    let (report, backend) = bench.step(&job, 0, Vec::new()).await;
    assert_eq!(
        (report.outcome, backend.rounds()),
        (JobStepOutcome::Stopped, 0)
    );
    assert_eq!(report.job.unwrap().pause, Some(JobPause::OtherLibrary));
    bench
        .control
        .act(job.clone(), JobAction::Resume)
        .await
        .unwrap();
    bench.context.workspace = Some("library".into());
    bench.context.writes_game_comments = false;
    let (report, _) = bench.step(&job, 0, Vec::new()).await;
    assert_eq!(report.job.unwrap().pause, Some(JobPause::WritesOff));
    let resume = bench.control.act(job.clone(), JobAction::Resume);
    resume.await.unwrap();
}

#[tokio::test]
async fn a_long_chapter_is_read_whole_in_parts() {
    let bench = bench().await;
    let words: Vec<String> = (0..9_000).map(|word| format!("w{word}")).collect();
    let long = format!(
        "[White \"Long\"]\n[Result \"*\"]\n\n1. e4 {{{}}} e5 *\n\n",
        words.join(" ")
    );
    std::fs::write(bench.fixture.path("rep"), long).unwrap();
    let job = bench.start(1, COMMENTS).await;
    let mut read = String::new();
    let mut offset = 0;
    loop {
        let (_, backend) = bench
            .step(
                &job,
                0,
                vec![
                    round(vec![tool(READ_ITEM, json!({ "offset": offset }))]),
                    round(vec![finish("more")]),
                ],
            )
            .await;
        let page = results(&backend, 1);
        assert!(page.len() <= MAX_TOOL_RESULT_BYTES);
        read.push_str(&page);
        match next_offset(&page) {
            Some(next) => offset = next,
            None => break,
        }
    }
    assert!(offset > 0, "it took several parts");
    let read: std::collections::HashSet<&str> =
        read.split(|at: char| !at.is_alphanumeric()).collect();
    assert!(words.iter().all(|word| read.contains(word.as_str())));
}

#[tokio::test]
async fn the_engine_waits_for_the_player_and_a_chat_turn_does_not() {
    let bench = bench().await;
    let job = bench.start(1, COMMENTS).await;
    let start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    let script = || {
        ScriptedBackend::new(vec![
            round(vec![tool(ANALYSE, json!({ "fen": start }))]),
            round(vec![finish("more")]),
        ])
    };
    let mut analyst = CountingAnalyst(0);
    let playing = bench.searches.begin();
    let (report, _) = bench
        .step_with(
            &job,
            0,
            script(),
            Some(&mut analyst),
            CancellationToken::new(),
        )
        .await;
    assert_eq!(report.outcome, JobStepOutcome::WaitingForEngine);
    assert_eq!(analyst.0, 0, "the engine was not asked");
    assert_eq!(report.job.unwrap().pending, [0]);
    // A pause ends the wait at once.
    let cancellation = CancellationToken::new();
    let mut paused =
        ScriptedBackend::new(vec![round(vec![tool(ANALYSE, json!({ "fen": start }))])]);
    paused.cancel_on_round = Some((0, cancellation.clone()));
    let (report, _) = bench
        .step_with(&job, 0, paused, Some(&mut analyst), cancellation)
        .await;
    assert_eq!(report.outcome, JobStepOutcome::Stopped);
    drop(playing);
    let (report, _) = bench
        .step_with(
            &job,
            0,
            script(),
            Some(&mut analyst),
            CancellationToken::new(),
        )
        .await;
    assert_eq!((report.outcome, analyst.0), (JobStepOutcome::Worked, 1));
    // Without an engine the tool is not there.
    let (_, backend) = bench.step(&job, 0, vec![round(vec![finish("more")])]).await;
    assert!(!backend.seen_round(0).tools.contains(&ANALYSE));
}

#[tokio::test]
async fn one_step_runs_at_a_time_and_a_pause_ends_it() {
    let bench = bench().await;
    let job = bench.start(1, COMMENTS).await;
    let steps = Arc::clone(bench.control.steps());
    let token = CancellationToken::new();
    let slot = steps.take(&job, token.clone()).ok().unwrap();
    assert_eq!(
        steps.take(&job, CancellationToken::new()).err(),
        Some(CoachError::Busy)
    );
    lock(&bench.announced).clear();
    bench
        .control
        .act(job.clone(), JobAction::Resume)
        .await
        .unwrap();
    assert!(!token.is_cancelled(), "it still runs");
    let pause = JobAction::Pause {
        reason: JobPause::Player,
    };
    bench.control.act(job.clone(), pause).await.unwrap();
    assert!(token.is_cancelled());
    assert_eq!(*lock(&bench.announced), [job.clone(), job.clone()]);
    drop(slot);
    assert!(steps.take(&job, CancellationToken::new()).is_ok());
}

#[tokio::test]
async fn a_job_is_undone_whole_except_for_what_was_edited_since() {
    let bench = bench().await;
    let original = bench.stored();
    let job = bench.start(3, COMMENTS).await;
    for (position, san) in [(0, "e4"), (1, "d4"), (2, "c4")] {
        let script = vec![round(vec![
            comment("item", san, "First."),
            comment("item", san, "Second."),
            finish(if position == 2 { "more" } else { "done" }),
        ])];
        bench.step(&job, position, script).await;
    }
    assert_eq!(bench.undo(&job).await.err(), Some(NotebookError::Conflict));
    let pause = JobAction::Pause {
        reason: JobPause::Player,
    };
    bench.control.act(job.clone(), pause).await.unwrap();
    // The player edits the second chapter afterwards.
    let edited = bench.stored().replacen("Closed games", "My own title", 1);
    std::fs::write(bench.fixture.path("rep"), edited).unwrap();
    // More changes that cannot be undone than one batch holds stand before the older ones.
    for index in 0..=JOB_UNDO_BATCH {
        bench
            .notebook
            .record_coach_game_change(CoachGameRecord {
                turn_id: "chat".into(),
                action: CoachChangeAction::Changed,
                kind: CoachChangeKind::GameComment,
                entry_id: format!("lost#{index}"),
                title: "Lost".into(),
                previous_game: None,
            })
            .await
            .unwrap();
    }
    bench.notebook.give_changes_to_job("chat", &job).await;

    let outcome = bench.undo(&job).await.unwrap();
    assert_eq!(outcome.undone(), 4, "{:?}", outcome.items);
    let left: Vec<_> = outcome
        .items
        .iter()
        .filter(|item| {
            item.entry_title.as_deref() != Some("Lost") && item.result != CoachUndoResult::Undone
        })
        .collect();
    assert_eq!(left.len(), 2);
    let now = bench.stored();
    assert!(now.contains("My own title") && now.contains("Second."));
    assert!(now.contains(CHAPTERS[0].trim()) && now.contains(CHAPTERS[2].trim()));
    let stopped = bench.notebook.coach_job().await.unwrap().unwrap();
    assert_eq!(stopped.status, JobStatus::Stopped);

    // Once the player takes their edit back, repeating the undo finishes it.
    std::fs::write(
        bench.fixture.path("rep"),
        now.replacen("My own title", "Closed games", 1),
    )
    .unwrap();
    assert_eq!(bench.undo(&job).await.unwrap().undone(), 2);
    assert_eq!(bench.stored(), original);
}

/// Every edit there is, under every permission: each needs its own kind and no other.
#[test]
fn every_kind_of_edit_needs_its_own_permission() {
    use crate::coach::game_comment_edit::{Author, MoveRef};
    use crate::db::coach_game_details::DetailsChange;
    let at = || MoveRef {
        move_number: 1,
        side: shakmaty::Color::White,
        san: "e4".into(),
        line: Vec::new(),
    };
    let (author, moves, comments) = (Author::Coach, vec!["d4".to_owned()], Vec::new());
    let text = Some("Text".to_owned());
    let operations = [
        (
            "comments",
            CommentOperation::SetComment {
                at: at(),
                author,
                text: "Text".into(),
            },
        ),
        (
            "comments",
            CommentOperation::RemoveComment { at: at(), author },
        ),
        (
            "comments",
            CommentOperation::SetGameComment { text: text.clone() },
        ),
        (
            "comments",
            CommentOperation::SetCommentBefore {
                at: at(),
                text: text.clone(),
            },
        ),
        (
            "symbols",
            CommentOperation::SetSymbols {
                at: at(),
                symbols: Vec::new(),
            },
        ),
        (
            "training",
            CommentOperation::SetTrainingPause {
                at: at(),
                paused: true,
            },
        ),
        (
            "training",
            CommentOperation::SetTrainingPauses {
                moves: vec![(at(), true)],
            },
        ),
        (
            "lines",
            CommentOperation::AddVariation {
                at: at(),
                author,
                comment_before: None,
                moves: moves.clone(),
                comments: comments.clone(),
            },
        ),
        (
            "lines",
            CommentOperation::ContinueVariation {
                at: at(),
                author,
                moves: moves.clone(),
                comments: comments.clone(),
            },
        ),
        ("lines", CommentOperation::RemoveVariation { at: at() }),
        (
            "lines",
            CommentOperation::AddLine {
                number: None,
                author,
                moves,
                comments,
            },
        ),
    ];
    let mut edits: Vec<(&str, GameEdit)> = operations
        .into_iter()
        .map(|(kind, operation)| (kind, GameEdit::Comments(vec![operation])))
        .collect();
    edits.push(("details", GameEdit::Details(DetailsChange::default())));
    for (index, (allowed, _)) in CHANGE_KINDS.iter().enumerate() {
        let on = |at: usize| at == index;
        let scope = JobScope {
            listed_name: None,
            game: chapter_ref(
                &FileWorkspaceHandle::new(crate::infra::path_authority::PathRef { id: "f".into() }),
                1,
            ),
            plain_source_key: None,
            title: "Chapter".into(),
            allowed: JobChanges {
                comments: on(0),
                symbols: on(1),
                lines: on(2),
                training: on(3),
                details: on(4),
            },
            line_key: Mutex::default(),
            early_end: Mutex::default(),
        };
        for (needs, edit) in &edits {
            assert_eq!(
                scope.refusal(edit).is_none(),
                needs == allowed,
                "{allowed}: {edit:?}"
            );
        }
    }
}

/// The tools that name a chapter or game reach only the item, also those a job with lines and
/// details offers.
#[tokio::test]
async fn no_write_tool_reaches_another_chapter() {
    let bench = bench().await;
    let before = bench.stored();
    let alias = bench.context.repertoire_files[0].alias.clone();
    let allowed = JobChanges {
        details: true,
        ..LINES
    };
    let job = bench.start(1, allowed).await;
    let line =
        json!({ "file": alias, "add_lines": [{ "chapter": 2, "line": ["d4", "d5", "c4"] }] });
    let details = json!({ "games": [{ "game": format!("{alias}:2"), "white": "Taken" }] });
    let script = vec![
        round(vec![
            tool(WRITE_REPERTOIRE, line),
            tool(WRITE_GAME_DETAILS, details),
        ]),
        round(vec![finish("done")]),
    ];
    let (_, backend) = bench.step(&job, 0, script).await;
    let answers = results(&backend, 1);
    assert_eq!(answers.matches("one game only").count(), 2, "{answers}");
    assert_eq!(bench.stored(), before);
}

/// The two ways an item is known again after the job made its main line longer.
#[tokio::test]
async fn a_longer_main_line_is_known_by_its_stored_key_or_by_the_stamp_of_the_write() {
    let bench = bench().await;
    let job = bench.start(1, LINES).await;
    let alias = bench.context.repertoire_files[0].alias.clone();
    let line = |moves: Value| {
        let lines = json!([{ "chapter": 1, "line": moves }]);
        tool(
            WRITE_REPERTOIRE,
            json!({ "file": alias, "add_lines": lines }),
        )
    };
    let script = vec![round(vec![
        line(json!(["e4", "e5", "Nf3"])),
        finish("more"),
    ])];
    bench.step(&job, 0, script).await;
    // By the key: the player's own comment gives the chapter another stamp.
    let edited = bench.stored().replacen("Zentrum.", "Mein Zentrum.", 1);
    std::fs::write(bench.fixture.path("rep"), edited).unwrap();
    let (report, _) = bench.step(&job, 0, vec![round(vec![finish("more")])]).await;
    assert_eq!(report.outcome, JobStepOutcome::Worked);

    // By the stamp: Studio closed right after the write, before the new line was stored.
    bench
        .notebook
        .begin_job_step(job.clone(), 0, "crashed".into())
        .await
        .unwrap();
    let edit = GameEdit::Comments(vec![CommentOperation::AddLine {
        number: None,
        author: crate::coach::game_comment_edit::Author::Coach,
        moves: ["e4", "e5", "Nf3", "Nc6"].map(str::to_owned).to_vec(),
        comments: Vec::new(),
    }]);
    let written = write_stored_game(
        &*bench.store,
        &bench.notebook,
        GameWrite {
            turn_id: "crashed",
            game: chapter_ref(&bench.file, 1),
            plain_source_key: None,
            title: "Chapter".into(),
            edit: &edit,
            window: Some(&*bench.window),
            expected_line: None,
            expected_stamp: None,
        },
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    assert!(
        matches!(written, GameWriteOutcome::Written { .. }),
        "{written:?}"
    );
    let script = vec![round(vec![
        comment("item", "e4", "Centre."),
        finish("done"),
    ])];
    let (report, _) = bench.step(&job, 0, script).await;
    assert_eq!(report.outcome, JobStepOutcome::Worked);
    assert!(bench.stored().contains("{Centre.}"), "{}", bench.stored());
}

/// Between a write and the look at its main line the player may have put another chapter there.
#[tokio::test]
async fn only_the_game_a_write_left_behind_tells_the_items_new_line() {
    let bench = bench().await;
    let job = bench.start(1, LINES).await;
    bench
        .notebook
        .begin_job_step(job.clone(), 0, "step".into())
        .await
        .unwrap();
    let key = bench.line_key(1).await.unwrap();
    let scope = JobScope {
        listed_name: None,
        game: chapter_ref(&bench.file, 1),
        plain_source_key: None,
        title: "Chapter".into(),
        allowed: LINES,
        line_key: Mutex::new("before".into()),
        early_end: Mutex::default(),
    };
    let edit = GameEdit::Comments(vec![CommentOperation::AddLine {
        number: None,
        author: crate::coach::game_comment_edit::Author::Coach,
        moves: vec!["e4".into()],
        comments: Vec::new(),
    }]);
    let token = CancellationToken::new();
    let follow = |stamp: String| {
        let (scope, bench, edit, token) = (&scope, &bench, &edit, &token);
        async move {
            scope
                .follow_line(&*bench.store, &bench.notebook, "step", edit, &stamp, token)
                .await;
            lock(&scope.line_key).clone()
        }
    };
    assert_eq!(follow("another stamp".into()).await, "before");
    let Ok(ReadOutcome::Found(game)) = bench.store.read(chapter_ref(&bench.file, 1), &token).await
    else {
        panic!("the chapter is there");
    };
    assert_eq!(follow(game.stamp.clone()).await, key);
}

/// A job that may keep no more for its undo pauses with that reason instead of trying on.
#[tokio::test]
async fn a_job_whose_undo_is_full_pauses_at_its_next_write() {
    use crate::coach::notebook::MAX_JOB_CONTENT_BYTES;
    let bench = bench().await;
    let before = bench.stored();
    let job = bench.start(1, COMMENTS).await;
    bench
        .notebook
        .record_coach_game_change(CoachGameRecord {
            turn_id: "earlier".into(),
            action: CoachChangeAction::Changed,
            kind: CoachChangeKind::GameComment,
            entry_id: "large".into(),
            title: "Large".into(),
            previous_game: Some(format!(
                "\"{}\"",
                "x".repeat(MAX_JOB_CONTENT_BYTES as usize - 10)
            )),
        })
        .await
        .unwrap();
    bench.notebook.give_changes_to_job("earlier", &job).await;
    let script = vec![round(vec![comment("item", "e4", "Centre.")])];
    let (report, _) = bench.step(&job, 0, script).await;
    assert_eq!(report.outcome, JobStepOutcome::Stopped);
    let job = report.job.unwrap();
    assert_eq!(job.pause, Some(JobPause::UndoFull));
    assert_eq!(job.pending, [0], "it is no exception");
    assert_eq!(bench.stored(), before);
}

/// A game of a database is written and undone where the job was made for, whatever database of the
/// same name the window lists.
#[tokio::test]
async fn a_game_of_a_database_is_worked_on_where_the_job_found_it() {
    use crate::coach::game_comments_tests::{database, e4_e5, MemoryGames};
    let mut bench = bench().await;
    let games = MemoryGames::new(e4_e5());
    bench.store = games.clone();
    let place = CoachGameRef::Database {
        database: database(),
        game_id: 7,
    };
    let token = CancellationToken::new();
    let Ok(ReadOutcome::Found(game)) = bench.store.read(place, &token).await else {
        panic!("the game is there");
    };
    let mut new = job_of(1);
    new.items[0].game = JobGame::Stored {
        database: database(),
        source_key: "database:games.db3".into(),
        game_id: 7,
    };
    new.items[0].line_key = line_key_of(&game).unwrap();
    let job = bench.control.create(new).await.unwrap().id;
    bench.context.lookup =
        personal_databases::validate_lookup(Some(personal_databases::PersonalLookupInput::List {
            databases: vec![personal_databases::LookupDatabaseInput {
                handle: DatabaseHandle::new(crate::infra::path_authority::PathRef {
                    id: "another".into(),
                }),
                title: "My games".into(),
                source_key: Some("database:games.db3".into()),
                games: None,
                reference: false,
                own_games: true,
            }],
        }))
        .unwrap();
    bench.context.review_sources = vec![ReviewSourceInput {
        source_id: "database:games.db3".into(),
        database: database(),
    }];
    let LookupList::Listed(listed) = &bench.context.lookup else {
        panic!("one database is listed");
    };
    let foreign = format!("{}:7", listed[0].alias);
    let script = vec![
        round(vec![
            comment(&foreign, "e4", "Elsewhere."),
            comment("item", "e4", "Centre."),
        ]),
        round(vec![finish("done")]),
    ];
    let (report, backend) = bench.step(&job, 0, script).await;
    let answers = results(&backend, 1);
    assert!(
        answers.contains("one game only") && answers.contains("\"written\""),
        "{answers}"
    );
    assert_eq!(report.job.unwrap().changes, 1);
    assert_ne!(games.moves(), e4_e5());
    assert_eq!(bench.undo(&job).await.unwrap().undone(), 1);
    assert_eq!(games.moves(), e4_e5());
}

/// After a restart the start keeps what the job refers to, so its undo still finds the file.
#[tokio::test]
async fn a_job_is_undone_after_a_restart() {
    use crate::infra::path_authority::{PathOwnerFamily, PathRef, StartupPathOwners};
    let mut bench = bench().await;
    let original = bench.stored();
    let job = bench.start(1, COMMENTS).await;
    let script = vec![round(vec![
        comment("item", "e4", "Centre."),
        finish("done"),
    ])];
    bench.step(&job, 0, script).await;
    assert_ne!(bench.stored(), original);
    bench.fixture.restart();
    let kept = bench.notebook.coach_kept_path_ids().await.unwrap();
    crate::startup_owners::reconcile_reported_path_owners(
        StartupPathOwners {
            retained_ids: Vec::new(),
            trusted_families: vec![
                PathOwnerFamily::FileWorkspace,
                PathOwnerFamily::RecentFiles,
                PathOwnerFamily::SessionWorkspace,
                PathOwnerFamily::ExpandedDirectories,
                PathOwnerFamily::PracticeDeck,
            ],
        },
        Some(kept.into_iter().map(|id| PathRef { id }).collect()),
        &bench.fixture.state,
    )
    .await
    .unwrap();
    assert_eq!(bench.undo(&job).await.unwrap().undone(), 1);
    assert_eq!(bench.stored(), original);
}

/// An undo that waits for the step to end can itself be stopped.
#[tokio::test]
async fn an_undo_that_waits_for_a_step_ends_with_its_own_stop() {
    let bench = bench().await;
    let job = bench.start(1, COMMENTS).await;
    let steps = Arc::clone(bench.control.steps());
    let _slot = steps.take(&job, CancellationToken::new()).ok().unwrap();
    bench
        .control
        .act(job.clone(), JobAction::Stop)
        .await
        .unwrap();
    let token = CancellationToken::new();
    token.cancel();
    let undone = bench
        .control
        .undo(&job, &bench.materials, Some(&*bench.store), &[], &token)
        .await;
    assert_eq!(undone.err(), Some(NotebookError::Cancelled));
}
