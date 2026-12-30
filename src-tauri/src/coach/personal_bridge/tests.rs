use std::sync::Mutex as StdMutex;

use super::*;
use crate::coach::repertoire_links::PersonalRepertoireLink;
use crate::{
    coach::personal_databases::{validate_lookup, LookupDatabaseInput, PersonalLookupInput},
    infra::path_authority::PathRef,
};

fn handle(id: &str) -> DatabaseHandle {
    DatabaseHandle::new(PathRef { id: id.into() })
}

fn call(name: &str, arguments: Value) -> ToolCall {
    ToolCall {
        id: "c".into(),
        name: name.into(),
        arguments: arguments.to_string(),
        extra_content: None,
    }
}

fn ok(text: &str) -> PersonalToolOutcome {
    PersonalToolOutcome::Ok { text: text.into() }
}

#[test]
fn an_answer_is_taken_only_from_the_asking_window_for_a_waiting_call() {
    let requests = ToolRequests::default();
    let (call, mut receiver, guard) = requests.register("main", "turn-1").unwrap();
    assert_eq!(
        requests.answer("other", "turn-1", &call, ok("x")),
        Err(CoachError::InvalidInput)
    );
    assert_eq!(
        requests.answer("main", "turn-2", &call, ok("x")),
        Err(CoachError::InvalidInput)
    );
    assert!(receiver.try_recv().is_err());
    assert_eq!(
        requests.answer("main", "turn-1", &call, ok("lines")),
        Ok(())
    );
    assert_eq!(receiver.try_recv().unwrap(), ok("lines"));
    // Answered once: a second answer finds no waiting call.
    assert_eq!(
        requests.answer("main", "turn-1", &call, ok("again")),
        Err(CoachError::InvalidInput)
    );
    drop(guard);
    assert!(requests.pending_calls().is_empty());
}

#[test]
fn an_oversized_answer_ends_the_call_as_unavailable_and_the_bound_refuses_more() {
    let requests = ToolRequests::default();
    let (call, mut receiver, _guard) = requests.register("main", "t").unwrap();
    let big = "x".repeat(MAX_TOOL_ANSWER_BYTES + 1);
    assert_eq!(
        requests.answer("main", "t", &call, ok(&big)),
        Err(CoachError::InvalidInput)
    );
    assert_eq!(
        receiver.try_recv().unwrap(),
        PersonalToolOutcome::Error {
            code: PersonalToolErrorCode::Unavailable
        }
    );

    // Links are bounded together, by their JSON.
    let links = |title: usize| PersonalToolOutcome::RepertoireLinks {
        links: vec![ResolvedRepertoireLink {
            code: "ab12".into(),
            link: PersonalRepertoireLink {
                file_key: "file".into(),
                file_name: "x".repeat(title),
                chapter: None,
            },
        }],
    };
    let (call, mut receiver, _guard) = requests.register("main", "t").unwrap();
    assert_eq!(
        requests.answer("main", "t", &call, links(MAX_TOOL_ANSWER_BYTES)),
        Err(CoachError::InvalidInput)
    );
    assert!(matches!(
        receiver.try_recv().unwrap(),
        PersonalToolOutcome::Error { .. }
    ));
    let (call, mut receiver, _guard) = requests.register("main", "t").unwrap();
    assert_eq!(requests.answer("main", "t", &call, links(10)), Ok(()));
    assert_eq!(receiver.try_recv().unwrap(), links(10));

    // Studio's links have the same bound, help a larger one of its own.
    let studio_links = |label: usize| PersonalToolOutcome::StudioLinks {
        links: vec![crate::coach::studio_help::ResolvedStudioLink {
            target: "page:library".into(),
            label: "x".repeat(label),
        }],
    };
    // The links are bounded as the JSON they are, so what stands around the label counts.
    let PersonalToolOutcome::StudioLinks { links: empty } = studio_links(0) else {
        unreachable!()
    };
    let room = MAX_TOOL_ANSWER_BYTES - serde_json::to_string(&empty).unwrap().len();
    let help = |bytes: usize| PersonalToolOutcome::StudioHelp {
        text: "x".repeat(bytes),
    };
    let folders = |path: usize| PersonalToolOutcome::LibraryFolders {
        workspace: FileWorkspaceHandle::new(PathRef { id: "w".into() }),
        folders: vec![crate::coach::folder_tools::LibraryFolder {
            folder: FileWorkspaceHandle::new(PathRef { id: "f".into() }),
            path: "x".repeat(path),
        }],
    };
    let PersonalToolOutcome::LibraryFolders { folders: empty, .. } = folders(0) else {
        unreachable!()
    };
    let folder_room = MAX_FOLDERS_BYTES - serde_json::to_string(&empty).unwrap().len();
    for (outcome, fits) in [
        (folders(folder_room), true),
        (folders(folder_room + 1), false),
        (studio_links(room), true),
        (studio_links(room + 1), false),
        (help(MAX_HELP_ANSWER_BYTES), true),
        (help(MAX_HELP_ANSWER_BYTES + 1), false),
    ] {
        let (call, _receiver, _guard) = requests.register("main", "t").unwrap();
        assert_eq!(requests.answer("main", "t", &call, outcome).is_ok(), fits);
    }

    // Chapters never reach the model: they have a bound of their own, beside the text's.
    let pauses = |text: usize, stamp: usize| PersonalToolOutcome::TrainingPauses {
        text: "x".repeat(text),
        chapters: vec![ChapterPauses {
            chapter: 1,
            stamp: "s".repeat(stamp),
            moves: Vec::new(),
        }],
    };
    for (outcome, fits) in [
        (pauses(10, MAX_TOOL_ANSWER_BYTES + 1), true),
        (pauses(10, MAX_PAUSE_CHAPTERS_BYTES), false),
        (pauses(MAX_TOOL_ANSWER_BYTES + 1, 10), false),
    ] {
        let (call, _receiver, _guard) = requests.register("main", "t").unwrap();
        assert_eq!(requests.answer("main", "t", &call, outcome).is_ok(), fits);
    }

    let held: Vec<_> = (0..MAX_PENDING_REQUESTS)
        .map(|_| requests.register("main", "t").unwrap())
        .collect();
    assert!(requests.register("main", "t").is_none());
    drop(held);
    assert!(requests.pending_calls().is_empty());
    assert!(requests.register("main", "t").is_some());
}

fn bridge_app() -> tauri::AppHandle<tauri::test::MockRuntime> {
    let app = tauri::test::mock_app();
    tauri_specta::Builder::<tauri::test::MockRuntime>::new()
        .events(tauri_specta::collect_events!(
            PersonalToolRequest,
            PersonalToolCancel
        ))
        .mount_events(&app);
    app.handle().clone()
}

fn request() -> PersonalToolCall {
    PersonalToolCall::PracticeResults {
        days: 30,
        file: None,
    }
}

#[tokio::test]
async fn the_window_bridge_waits_for_the_answer_and_removes_the_call_on_every_exit() {
    let requests = Arc::new(ToolRequests::default());
    let bridge = WindowToolBridge::new(
        bridge_app(),
        "main".into(),
        "turn-1".into(),
        Arc::clone(&requests),
    );
    let token = CancellationToken::new();
    let answering = {
        let requests = Arc::clone(&requests);
        async move {
            loop {
                if let Some((turn, call)) = requests.pending_calls().pop() {
                    requests.answer("main", &turn, &call, ok("due: 3")).unwrap();
                    break;
                }
                tokio::task::yield_now().await;
            }
        }
    };
    let (answer, ()) = tokio::join!(bridge.ask(request(), &token), answering);
    assert_eq!(answer, Ok(ok("due: 3")));
    assert!(requests.pending_calls().is_empty());

    // An answer lost after the window was asked is not "never asked".
    let losing = {
        let requests = Arc::clone(&requests);
        async move {
            while requests.pending_calls().is_empty() {
                tokio::task::yield_now().await;
            }
            requests.lose_answers();
        }
    };
    let (answer, ()) = tokio::join!(bridge.ask(request(), &token), losing);
    assert_eq!(answer, Err(BridgeFailure::Lost));

    // No answer: the deadline answers tooSlow, tells the window to stop, and the call is gone.
    let app = bridge_app();
    let cancels = Arc::new(StdMutex::new(Vec::<(String, String)>::new()));
    let requested = Arc::new(StdMutex::new(Vec::<(String, String)>::new()));
    // The events as the window receives them: their JSON payload.
    let record = |name: &'static str, into: &Arc<StdMutex<Vec<(String, String)>>>| {
        let into = Arc::clone(into);
        tauri::Listener::listen_any(&app, name, move |event| {
            let payload: Value = serde_json::from_str(event.payload()).unwrap();
            into.lock().unwrap().push((
                payload["turn"].as_str().unwrap().to_owned(),
                payload["call"].as_str().unwrap().to_owned(),
            ));
        });
    };
    record(PersonalToolCancel::NAME, &cancels);
    record(PersonalToolRequest::NAME, &requested);
    let slow = WindowToolBridge::new(
        app.clone(),
        "main".into(),
        "turn-2".into(),
        Arc::clone(&requests),
    )
    .with_deadline(Duration::from_millis(30));
    assert_eq!(
        slow.ask(request(), &token).await,
        Err(BridgeFailure::TooSlow)
    );
    assert!(requests.pending_calls().is_empty());
    let slow_call = requested
        .lock()
        .unwrap()
        .pop()
        .expect("the request was emitted");
    assert_eq!(slow_call.0, "turn-2");
    assert_eq!(cancels.lock().unwrap().as_slice(), [slow_call]);

    // The turn's cancellation ends the call and tells the window to stop it.
    let cancelled = CancellationToken::new();
    let stop = cancelled.clone();
    let (answer, ()) = tokio::join!(slow.ask(request(), &cancelled), async move {
        tokio::task::yield_now().await;
        stop.cancel();
    });
    assert_eq!(answer, Err(BridgeFailure::Cancelled));
    assert!(requests.pending_calls().is_empty());
    let cancelled_call = requested
        .lock()
        .unwrap()
        .pop()
        .expect("the request was emitted");
    assert_eq!(cancels.lock().unwrap().last(), Some(&cancelled_call));
}

/// Records the requests and answers each with `answer`.
pub(crate) struct FakeBridge {
    pub(crate) answer: Result<PersonalToolOutcome, BridgeFailure>,
    pub(crate) asked: StdMutex<Vec<PersonalToolCall>>,
}

#[async_trait]
impl PersonalToolBridge for FakeBridge {
    async fn ask(
        &self,
        call: PersonalToolCall,
        _cancellation: &CancellationToken,
    ) -> Result<PersonalToolOutcome, BridgeFailure> {
        self.asked.lock().unwrap().push(call);
        self.answer.clone()
    }
}

fn tools_with(
    list: &LookupList,
    answer: Result<PersonalToolOutcome, BridgeFailure>,
) -> (BridgeTools<'_>, Arc<FakeBridge>) {
    let fake = Arc::new(FakeBridge {
        answer,
        asked: StdMutex::default(),
    });
    let bridge: Arc<dyn PersonalToolBridge> = fake.clone();
    (
        BridgeTools::new(list, Some(bridge), CancellationToken::new()),
        fake,
    )
}

async fn run(
    tools: &BridgeTools<'_>,
    call: ToolCall,
) -> (Result<String, CoachError>, Vec<PersonalActivity>) {
    let mut activities = Vec::new();
    let result = tools
        .execute(&call, &mut |activity| activities.push(activity))
        .await
        .expect("a renderer-served tool");
    (result, activities)
}

fn list() -> LookupList {
    validate_lookup(Some(PersonalLookupInput::List {
        databases: vec![LookupDatabaseInput {
            handle: handle("mega-handle"),
            title: "Mega".into(),
            source_key: Some("database:mega.db3".into()),
            games: None,
            reference: false,
            own_games: false,
        }],
    }))
    .unwrap()
}

fn alias(list: &LookupList) -> String {
    match list {
        LookupList::Listed(databases) => databases[0].alias.clone(),
        _ => unreachable!(),
    }
}

#[tokio::test]
async fn the_tools_validate_resolve_the_alias_and_fence_the_answer() {
    let list = list();
    let (tools, fake) = tools_with(&list, Ok(ok("Sicilian: due 2")));

    let (result, activities) = run(
        &tools,
        call(
            REPERTOIRE_LOOKUP,
            json!({ "line": "e4 c5", "color": "white" }),
        ),
    )
    .await;
    assert!(result.unwrap().contains("<repertoire_result>"));
    assert_eq!(activities[0], PersonalActivity::reading_repertoire());
    assert_eq!(
        fake.asked.lock().unwrap()[0],
        PersonalToolCall::RepertoireLookup {
            fen: "rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2".into(),
            color: Some(PersonalColor::White),
        }
    );

    let (result, activities) = run(
        &tools,
        call(
            OPPONENT_PREPARATION,
            json!({ "database": alias(&list), "player": " Doe, Jane ", "opponent_color": "black",
                    "period_years": 3, "min_games": 2 }),
        ),
    )
    .await;
    assert!(result.unwrap().contains("<preparation_result>"));
    assert_eq!(
        activities[0],
        PersonalActivity::preparing_opponent(Some("Doe, Jane"))
    );
    assert_eq!(
        fake.asked.lock().unwrap()[1],
        PersonalToolCall::OpponentPreparation {
            database: handle("mega-handle"),
            player: "Doe, Jane".into(),
            opponent_color: PersonalColor::Black,
            period_years: Some(3),
            min_games: Some(2),
        }
    );

    let (result, _) = run(&tools, call(PRACTICE_RESULTS, json!({}))).await;
    assert!(result.unwrap().contains("<practice_result>"));
    assert_eq!(
        fake.asked.lock().unwrap()[2],
        PersonalToolCall::PracticeResults {
            days: DEFAULT_PRACTICE_DAYS,
            file: None
        }
    );
    run(
        &tools,
        call(
            PRACTICE_RESULTS,
            json!({ "days": MAX_PRACTICE_DAYS, "file": " Sicilian.pgn " }),
        ),
    )
    .await
    .0
    .unwrap();
    assert_eq!(
        fake.asked.lock().unwrap()[3],
        PersonalToolCall::PracticeResults {
            days: MAX_PRACTICE_DAYS,
            file: Some("Sicilian.pgn".into())
        }
    );
    // A FEN instead of a line, without a colour.
    let fen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
    run(&tools, call(REPERTOIRE_LOOKUP, json!({ "fen": fen })))
        .await
        .0
        .unwrap();
    assert_eq!(
        fake.asked.lock().unwrap()[4],
        PersonalToolCall::RepertoireLookup {
            fen: fen.into(),
            color: None,
        }
    );

    // Every book of the player's list, or one by its name; which there are the window knows.
    let (result, activities) = run(&tools, call(OPENING_BOOKS, json!({ "line": "e4" }))).await;
    assert!(result.unwrap().contains("<opening_books_result>"));
    assert_eq!(activities[0], PersonalActivity::reading_opening_books());
    run(
        &tools,
        call(OPENING_BOOKS, json!({ "fen": fen, "book": " Power Book " })),
    )
    .await
    .0
    .unwrap();
    assert_eq!(
        fake.asked.lock().unwrap()[5..],
        [None, Some("Power Book".to_owned())].map(|book| PersonalToolCall::OpeningBooks {
            fen: fen.into(),
            book,
        })
    );

    for (name, bad, reason) in [
        (OPENING_BOOKS, json!({ "line": "e5" }), "e5"),
        (
            OPENING_BOOKS,
            json!({ "line": "e4", "book": " " }),
            "book must be one line",
        ),
        (
            OPENING_BOOKS,
            json!({ "line": "e4", "book": "a\nb" }),
            "book must be one line",
        ),
        (
            OPENING_BOOKS,
            json!({ "line": "e4", "book": "x".repeat(MAX_FILE_NAME_CHARS + 1) }),
            "book must be one line",
        ),
        (
            OPENING_BOOKS,
            json!({ "line": "e4", "path": "/books/a.ctg" }),
            "unknown field `path`",
        ),
        (REPERTOIRE_LOOKUP, json!({ "line": "e5" }), "e5"),
        (
            REPERTOIRE_LOOKUP,
            json!({ "line": "e4", "fen": "x" }),
            "not both",
        ),
        (
            REPERTOIRE_LOOKUP,
            json!({ "color": "green" }),
            "color: unknown variant",
        ),
        (
            OPPONENT_PREPARATION,
            json!({ "database": alias(&list), "player": "", "opponent_color": "white" }),
            "player must be one line",
        ),
        (
            OPPONENT_PREPARATION,
            json!({ "database": alias(&list), "player": "A", "opponent_color": "white", "period_years": 2 }),
            "period_years must be",
        ),
        (
            OPPONENT_PREPARATION,
            json!({ "database": alias(&list), "player": "A", "opponent_color": "white", "min_games": 0 }),
            "min_games must be",
        ),
        (
            OPPONENT_PREPARATION,
            json!({ "database": alias(&list), "player": "A", "opponent_color": "white",
                    "min_games": MAX_PREPARATION_MIN_GAMES + 1 }),
            "min_games must be",
        ),
        (PRACTICE_RESULTS, json!({ "days": 0 }), "days must be"),
        (
            PRACTICE_RESULTS,
            json!({ "days": MAX_PRACTICE_DAYS + 1 }),
            "days must be",
        ),
        (
            PRACTICE_RESULTS,
            json!({ "file": " " }),
            "file must be one line",
        ),
    ] {
        let (result, activities) = run(&tools, call(name, bad.clone())).await;
        let result = result.unwrap();
        assert!(
            result.contains("Invalid arguments") && result.contains(reason),
            "{name} {bad}: {result}"
        );
        assert!(activities.is_empty());
    }
    let (result, _) = run(
        &tools,
        call(
            OPPONENT_PREPARATION,
            json!({ "database": "d1", "player": "A", "opponent_color": "white" }),
        ),
    )
    .await;
    assert!(result.unwrap().contains("unknownDatabase"));
    assert_eq!(fake.asked.lock().unwrap().len(), 7);
    assert!(tool_specs().iter().any(|spec| spec.name == OPENING_BOOKS));
    // No handle in what the model reads.
    assert!(!tool_specs()
        .iter()
        .any(|spec| spec.parameters.to_string().contains("handle")));
}

#[tokio::test]
async fn failures_reach_the_model_as_codes_and_a_cancelled_turn_ends() {
    let list = list();
    for (answer, code) in [
        (
            Ok(PersonalToolOutcome::Error {
                code: PersonalToolErrorCode::NotIndexed,
            }),
            "notIndexed",
        ),
        (
            Ok(PersonalToolOutcome::Error {
                code: PersonalToolErrorCode::NoRepertoire,
            }),
            "noRepertoire",
        ),
        (
            Ok(PersonalToolOutcome::Error {
                code: PersonalToolErrorCode::RepertoirePaused,
            }),
            "repertoirePaused",
        ),
        (
            Ok(PersonalToolOutcome::Error {
                code: PersonalToolErrorCode::NotFound,
            }),
            "notFound",
        ),
        (
            Ok(PersonalToolOutcome::Error {
                code: PersonalToolErrorCode::NoOpeningBooks,
            }),
            "noOpeningBooks",
        ),
        (
            Ok(PersonalToolOutcome::Error {
                code: PersonalToolErrorCode::UnknownOpeningBook,
            }),
            "unknownOpeningBook",
        ),
        (
            Ok(PersonalToolOutcome::Error {
                code: PersonalToolErrorCode::Unavailable,
            }),
            "unavailable",
        ),
        // Links answer a finished answer's codes, never a tool the model calls.
        (
            Ok(PersonalToolOutcome::RepertoireLinks { links: Vec::new() }),
            "unavailable",
        ),
        (Err(BridgeFailure::TooSlow), "tooSlow"),
        (Err(BridgeFailure::Unavailable), "unavailable"),
        // Asked, but what the window did is not known.
        (Err(BridgeFailure::Lost), "unconfirmed"),
    ] {
        let (tools, _) = tools_with(&list, answer);
        let result = run(&tools, call(PRACTICE_RESULTS, json!({})))
            .await
            .0
            .unwrap();
        assert!(result.contains(code), "{code}: {result}");
    }
    let (tools, _) = tools_with(&list, Err(BridgeFailure::Cancelled));
    assert_eq!(
        run(&tools, call(PRACTICE_RESULTS, json!({}))).await.0,
        Err(CoachError::Cancelled)
    );

    let none = BridgeTools::new(&list, None, CancellationToken::new());
    let result = run(&none, call(PRACTICE_RESULTS, json!({})))
        .await
        .0
        .unwrap();
    assert!(result.contains("unavailable"));
    let mut ignore = |_: PersonalActivity| {};
    assert!(none
        .execute(&call("find_player", json!({})), &mut ignore)
        .await
        .is_none());
}

#[test]
fn the_review_tools_check_their_arguments_before_the_window_is_asked() {
    let filtered = unreviewed_games(
        r#"{"start_date":"2024-05-01","end_date":"2024-05-31","opponent":" MÜLLER ","limit":20}"#,
    );
    assert_eq!(
        filtered,
        Ok(PersonalToolCall::UnreviewedGames {
            start_date_key: Some("20240501".into()),
            end_date_key: Some("20240531".into()),
            opponent_lower: Some("müller".into()),
            limit: 20,
        })
    );
    assert_eq!(
        unreviewed_games("{}"),
        Ok(PersonalToolCall::UnreviewedGames {
            start_date_key: None,
            end_date_key: None,
            opponent_lower: None,
            limit: 10,
        })
    );
    for arguments in [
        json!({ "start_date": "2024" }),
        json!({ "start_date": "2024-06-01", "end_date": "2024-05-01" }),
        json!({ "opponent": " " }),
        json!({ "limit": 0 }),
        json!({ "limit": 21 }),
        json!({ "color": "white" }),
    ] {
        assert!(
            unreviewed_games(&arguments.to_string()).is_err(),
            "{arguments}"
        );
    }

    // One identifier written twice, in another spelling, is one request.
    assert_eq!(
        request_reviews(r#"{"games":["0123456789ab"," 0123456789AB ","ffffffffffff"]}"#),
        Ok(PersonalToolCall::RequestReviews {
            games: vec!["0123456789ab".into(), "ffffffffffff".into()]
        })
    );
    let many: Vec<String> = (0..=MAX_REQUESTED_REVIEWS)
        .map(|n| format!("{n:012x}"))
        .collect();
    assert!(request_reviews(&json!({ "games": many[1..] }).to_string()).is_ok());
    for arguments in [
        json!({ "games": many }),
        json!({ "games": [] }),
        json!({ "games": ["d3f9a1c:4711"] }),
        json!({}),
    ] {
        assert!(
            request_reviews(&arguments.to_string()).is_err(),
            "{arguments}"
        );
    }
}

#[test]
fn a_review_store_that_cannot_be_read_is_not_blamed_on_the_players_files() {
    let answer = error_code_result(PersonalToolErrorCode::ReviewsUnavailable);
    assert!(answer.contains("reviewsUnavailable"));
    assert!(answer.contains("Nothing was requested."));
    assert!(!answer.contains("files"));
}

#[tokio::test]
async fn the_review_tools_are_offered_asked_for_and_fenced() {
    let specs = tool_specs();
    for name in [UNREVIEWED_GAMES, REQUEST_REVIEWS] {
        assert!(specs.iter().any(|spec| spec.name == name), "{name}");
    }

    let list = list();
    let (tools, fake) = tools_with(&list, Ok(ok("1 open")));
    for (name, arguments, tag, asked) in [
        (
            UNREVIEWED_GAMES,
            json!({ "limit": 3 }),
            "unreviewed_games_result",
            PersonalToolCall::UnreviewedGames {
                start_date_key: None,
                end_date_key: None,
                opponent_lower: None,
                limit: 3,
            },
        ),
        (
            REQUEST_REVIEWS,
            json!({ "games": ["0123456789ab"] }),
            "request_reviews_result",
            PersonalToolCall::RequestReviews {
                games: vec!["0123456789ab".into()],
            },
        ),
    ] {
        let (result, activities) = run(&tools, call(name, arguments)).await;
        assert_eq!(
            result.unwrap(),
            format!("<{tag}>\n1 open\n</{tag}>"),
            "{name}"
        );
        assert_eq!(activities, [PersonalActivity::finding_games()], "{name}");
        assert_eq!(fake.asked.lock().unwrap().last(), Some(&asked));
    }
    // Refused arguments never reach the window.
    let before = fake.asked.lock().unwrap().len();
    let (refused, _) = run(&tools, call(REQUEST_REVIEWS, json!({ "games": [] }))).await;
    assert!(refused.unwrap().contains("Invalid arguments"));
    assert_eq!(fake.asked.lock().unwrap().len(), before);

    let (tools, _) = tools_with(
        &list,
        Ok(PersonalToolOutcome::Error {
            code: PersonalToolErrorCode::ReviewsUnavailable,
        }),
    );
    let (result, _) = run(
        &tools,
        call(REQUEST_REVIEWS, json!({ "games": ["0123456789ab"] })),
    )
    .await;
    assert!(result.unwrap().contains("reviewsUnavailable"));
}
