use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

use super::{
    backend::ToolCall,
    error::CoachError,
    game_comments::CoachGameStore,
    game_note_tools::ReviewSourceInput,
    personal_bridge::{
        BridgeFailure, PersonalToolBridge, PersonalToolCall, PersonalToolErrorCode,
        PersonalToolOutcome,
    },
    personal_databases::LookupList,
    personal_game_links::PersonalGameLink,
    repertoire_files::RepertoireFile,
    review_cache::{ReviewCache, MAX_SOURCE_ID_BYTES},
    studio_tools::*,
};
use crate::infra::path_authority::FileWorkspaceHandle;
use crate::{
    coach::{
        game_comments_tests::{database, encoded, MemoryGames},
        game_note_game::NoteGame,
        game_note_tools::tests::{reviewed_cache, CONTENT, MOVES, RULES},
        personal_bridge::{tests::FakeBridge, PersonalColor},
        personal_databases::{validate_lookup, LookupDatabaseInput, PersonalLookupInput},
        repertoire_files::{validate_repertoire_files, RepertoireFileInput},
    },
    infra::path_authority::PathRef,
};

struct Setup {
    list: LookupList,
    files: Vec<RepertoireFile>,
    sources: Vec<ReviewSourceInput>,
    cache: Arc<ReviewCache>,
    games: Arc<MemoryGames>,
    _dir: tempfile::TempDir,
}

async fn setup() -> Setup {
    let (cache, dir) = reviewed_cache().await;
    let list = validate_lookup(Some(PersonalLookupInput::List {
        databases: vec![LookupDatabaseInput {
            handle: database(),
            title: "My games".into(),
            source_key: Some("database:my-games.db3".into()),
            games: None,
            reference: false,
            own_games: true,
        }],
    }))
    .unwrap();
    let files = validate_repertoire_files(vec![RepertoireFileInput {
        handle: FileWorkspaceHandle::new(PathRef { id: "caro".into() }),
        name: "Caro".into(),
        color: Some(PersonalColor::Black),
        chapters: 3,
    }])
    .unwrap();
    Setup {
        list,
        files,
        sources: vec![ReviewSourceInput {
            source_id: "src".into(),
            database: database(),
        }],
        cache,
        games: MemoryGames::new(encoded(&["e4", "e5", "Nf3"])),
        _dir: dir,
    }
}

impl Setup {
    fn tools(&self, bridge: Option<Arc<FakeBridge>>) -> StudioTools<'_> {
        StudioTools {
            list: &self.list,
            sources: &self.sources,
            review_cache: Arc::clone(&self.cache),
            rules_version: RULES,
            turn_id: "turn-1".into(),
            repertoire_files: &self.files,
            store: Some(self.games.clone() as Arc<dyn CoachGameStore>),
            bridge: bridge.map(|bridge| bridge as Arc<dyn PersonalToolBridge>),
            cancellation: CancellationToken::new(),
        }
    }

    fn database_alias(&self) -> String {
        match &self.list {
            LookupList::Listed(databases) => databases[0].alias.clone(),
            _ => panic!("listed"),
        }
    }
}

fn bridge(answer: Result<PersonalToolOutcome, BridgeFailure>) -> Arc<FakeBridge> {
    Arc::new(FakeBridge {
        answer,
        asked: Mutex::default(),
    })
}

async fn call(tools: &StudioTools<'_>, name: &str, arguments: Value) -> String {
    tools
        .execute(
            &ToolCall {
                id: "c".into(),
                name: name.into(),
                arguments: arguments.to_string(),
                extra_content: None,
            },
            &mut |_| {},
        )
        .await
        .expect("one of these tools")
        .unwrap()
}

#[tokio::test]
async fn each_target_is_named_for_the_window() {
    let s = setup().await;
    let fake = bridge(Ok(PersonalToolOutcome::Ok {
        text: "shown".into(),
    }));
    let tools = s.tools(Some(fake.clone()));
    let file = s.files[0].handle.clone();
    let alias = s.files[0].alias.clone();
    let database_game = format!("{}:7", s.database_alias());
    // After 1. e4 e5: the position 2. Nf3 is played from.
    let before_nf3 = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";
    for (arguments, target) in [
        (
            json!({ "page": "coach_games" }),
            StudioTarget::Page {
                page: StudioPage::CoachGames,
            },
        ),
        (
            json!({ "trainer": "offline_puzzles" }),
            StudioTarget::Trainer {
                trainer: StudioTrainer::OfflinePuzzles,
            },
        ),
        (
            json!({ "repertoire": alias, "practice": true }),
            StudioTarget::Practice { file: file.clone() },
        ),
        (
            json!({ "repertoire": alias }),
            StudioTarget::RepertoireFile { file: file.clone() },
        ),
        (
            json!({ "game": format!("{alias}:2") }),
            StudioTarget::Chapter {
                file: file.clone(),
                game_number: 1,
            },
        ),
        (
            json!({ "game": database_game, "move_number": 2, "side": "white" }),
            StudioTarget::Game {
                database: database(),
                game_id: 7,
                fen: Some(before_nf3.into()),
            },
        ),
        (
            json!({ "game": database_game }),
            StudioTarget::Game {
                database: database(),
                game_id: 7,
                fen: None,
            },
        ),
    ] {
        let answer = call(&tools, OPEN_IN_STUDIO, arguments.clone()).await;
        assert!(
            answer.contains("open_in_studio_result") && answer.contains("shown"),
            "{arguments}: {answer}"
        );
        let asked = fake.asked.lock().unwrap().pop();
        assert_eq!(
            asked,
            Some(PersonalToolCall::OpenInStudio { target }),
            "{arguments}"
        );
    }
}

/// The row of the review is only a hint: the window gets what names the game and finds it.
#[tokio::test]
async fn a_reviewed_game_is_named_by_its_identity_and_not_by_its_row() {
    let s = setup().await;
    let fake = bridge(Ok(PersonalToolOutcome::Ok {
        text: "shown".into(),
    }));
    let tools = s.tools(Some(fake.clone()));
    let id = &CONTENT[..12];
    for (arguments, before_half_moves) in [
        (json!({ "game": id }), None),
        (
            json!({ "game": id, "move_number": 1, "side": "white" }),
            Some(0),
        ),
        (
            json!({ "game": id, "move_number": 23, "side": "black" }),
            Some(45),
        ),
    ] {
        call(&tools, OPEN_IN_STUDIO, arguments.clone()).await;
        assert_eq!(
            fake.asked.lock().unwrap().pop(),
            Some(PersonalToolCall::OpenInStudio {
                target: StudioTarget::ReviewedGame {
                    database: database(),
                    game: PersonalGameLink {
                        source_id: "src".into(),
                        content_id: CONTENT.into(),
                        row_number_hint: 7,
                        players: "Me – Boos".into(),
                        date_key: Some("20261029".into()),
                        analysis_key: Some(
                            NoteGame::from_stored("", MOVES).unwrap().analysis_key()
                        ),
                    },
                    before_half_moves,
                }
            }),
            "{arguments}"
        );
    }
    for number in [0, u32::MAX] {
        let arguments = json!({ "game": id, "move_number": number, "side": "white" });
        let answer = call(&tools, OPEN_IN_STUDIO, arguments).await;
        assert!(answer.contains("no such move"), "{number}: {answer}");
    }
    assert!(fake.asked.lock().unwrap().is_empty());
}

#[tokio::test]
async fn a_wrong_target_asks_the_window_nothing() {
    let s = setup().await;
    let fake = bridge(Ok(PersonalToolOutcome::Ok {
        text: "shown".into(),
    }));
    let tools = s.tools(Some(fake.clone()));
    let database_game = format!("{}:7", s.database_alias());
    let chapter = format!("{}:2", s.files[0].alias);
    for (arguments, words) in [
        (json!({}), "exactly one"),
        (
            json!({ "page": "library", "trainer": "play" }),
            "exactly one",
        ),
        (json!({ "page": "kitchen" }), "Invalid arguments"),
        (
            json!({ "practice": true, "page": "library" }),
            "practice goes with",
        ),
        (
            json!({ "page": "library", "move_number": 1 }),
            "go with game",
        ),
        (json!({ "repertoire": "nope" }), "no repertoire file"),
        (
            json!({ "game": database_game, "move_number": 3, "side": "white" }),
            "no such move",
        ),
        (
            json!({ "game": database_game, "move_number": 2 }),
            "go together",
        ),
        (
            json!({ "game": database_game, "side": "white" }),
            "go together",
        ),
        (
            json!({ "game": database_game, "move_number": 2, "side": "both" }),
            "side is white or black",
        ),
        (
            json!({ "game": chapter, "move_number": 2, "side": "white" }),
            "not a chapter",
        ),
        // A name no list or review gives is refused by the shared name lookup.
        (json!({ "game": "nobody:1" }), "\"error\""),
    ] {
        let answer = call(&tools, OPEN_IN_STUDIO, arguments.clone()).await;
        assert!(answer.contains(words), "{arguments}: {answer}");
    }
    assert!(fake.asked.lock().unwrap().is_empty());
}

#[tokio::test]
async fn settings_are_read_or_one_is_set_as_text() {
    let s = setup().await;
    let fake = bridge(Ok(PersonalToolOutcome::Ok {
        text: "done".into(),
    }));
    let tools = s.tools(Some(fake.clone()));
    for (arguments, request) in [
        (json!({ "action": "read" }), StudioSettingsRequest::Read),
        (
            json!({ "action": "set", "key": "pieceSize", "value": 85 }),
            StudioSettingsRequest::Set {
                key: StudioSettingKey::PieceSize,
                value: "85".into(),
            },
        ),
        (
            json!({ "action": "set", "key": "moveInput", "value": true }),
            StudioSettingsRequest::Set {
                key: StudioSettingKey::MoveInput,
                value: "true".into(),
            },
        ),
        (
            json!({ "action": "set", "key": "theme", "value": "dim" }),
            StudioSettingsRequest::Set {
                key: StudioSettingKey::Theme,
                value: "dim".into(),
            },
        ),
    ] {
        call(&tools, STUDIO_SETTINGS, arguments.clone()).await;
        let asked = fake.asked.lock().unwrap().pop();
        assert_eq!(
            asked,
            Some(PersonalToolCall::StudioSettings { request }),
            "{arguments}"
        );
    }
    for wrong in [
        json!({ "action": "set", "key": "apiKey", "value": "x" }),
        json!({ "action": "set", "key": "pieceSize" }),
        json!({ "action": "set", "key": "pieceSize", "value": "" }),
        json!({ "action": "read", "key": "pieceSize" }),
    ] {
        let answer = call(&tools, STUDIO_SETTINGS, wrong.clone()).await;
        assert!(answer.contains("Invalid arguments"), "{wrong}: {answer}");
    }
    assert!(fake.asked.lock().unwrap().is_empty());
}

#[tokio::test]
async fn a_lost_or_late_answer_is_unconfirmed_and_no_window_is_unavailable() {
    let s = setup().await;
    let page = json!({ "page": "library" });
    for (answer, code) in [
        (Err(BridgeFailure::Lost), "unconfirmed"),
        (Err(BridgeFailure::TooSlow), "unconfirmed"),
        (Err(BridgeFailure::Unavailable), "unavailable"),
        (
            Ok(PersonalToolOutcome::Error {
                code: PersonalToolErrorCode::InvalidValue,
            }),
            "invalidValue",
        ),
        (
            Ok(PersonalToolOutcome::Error {
                code: PersonalToolErrorCode::UnknownTarget,
            }),
            "unknownTarget",
        ),
        (
            Ok(PersonalToolOutcome::Error {
                code: PersonalToolErrorCode::GameNotFound,
            }),
            "gameNotFound",
        ),
        (
            Ok(PersonalToolOutcome::Error {
                code: PersonalToolErrorCode::UnknownMove,
            }),
            "unknownMove",
        ),
    ] {
        let tools = s.tools(Some(bridge(answer)));
        let text = call(&tools, OPEN_IN_STUDIO, page.clone()).await;
        assert!(text.contains(code), "{code}: {text}");
    }
    let text = call(&s.tools(None), OPEN_IN_STUDIO, page).await;
    assert!(text.contains("unavailable"), "{text}");
    let cancelled = s.tools(Some(bridge(Err(BridgeFailure::Cancelled))));
    let outcome = cancelled
        .execute(
            &ToolCall {
                id: "c".into(),
                name: STUDIO_SETTINGS.into(),
                arguments: json!({ "action": "read" }).to_string(),
                extra_content: None,
            },
            &mut |_| {},
        )
        .await;
    assert!(matches!(outcome, Some(Err(CoachError::Cancelled))));
}

#[test]
fn a_move_is_counted_from_the_games_start() {
    let standard = shakmaty::Chess::default();
    assert_eq!(plies_before(&standard, 1, true), Some(0));
    assert_eq!(plies_before(&standard, 1, false), Some(1));
    assert_eq!(plies_before(&standard, 2, false), Some(3));
    // A game that starts at move 10 with Black to move.
    let later: shakmaty::Chess =
        "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 3 10"
            .parse::<shakmaty::fen::Fen>()
            .unwrap()
            .into_position(shakmaty::CastlingMode::Standard)
            .unwrap();
    assert_eq!(plies_before(&later, 10, false), Some(0));
    assert_eq!(plies_before(&later, 10, true), None);
    assert_eq!(plies_before(&later, 11, true), Some(1));

    let moves = encoded(&["e4", "e5", "Nf3"]);
    assert_eq!(
        fen_before_move(&moves, &standard, 0).as_deref(),
        Some("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1")
    );
    assert_eq!(
        fen_before_move(&moves, &standard, 1).as_deref(),
        Some("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1")
    );
    assert_eq!(
        fen_before_move(&moves, &standard, 2).as_deref(),
        Some("rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2")
    );
    // The third move is the last: there is no position a fourth is played from.
    assert_eq!(fen_before_move(&moves, &standard, 3), None);
    // From the later start: Black's 10... a6 is played from the start position itself.
    let from_later = encoded_from(&later, &["a6", "Bb5"]);
    assert_eq!(
        fen_before_move(&from_later, &later, 1).as_deref(),
        Some("r1bqkbnr/1ppp1ppp/p1n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 11")
    );
    assert_eq!(fen_before_move(&from_later, &later, 2), None);
}

#[tokio::test]
async fn a_setting_value_is_one_trimmed_scalar_and_the_answer_is_tagged() {
    let s = setup().await;
    let fake = bridge(Ok(PersonalToolOutcome::Ok {
        text: "pieceSize: 80 -> 85".into(),
    }));
    let tools = s.tools(Some(fake.clone()));
    let mut sources = Vec::new();
    let answer = tools
        .execute(
            &ToolCall {
                id: "c".into(),
                name: STUDIO_SETTINGS.into(),
                arguments: json!({ "action": "set", "key": "pieceSize", "value": "  85 " })
                    .to_string(),
                extra_content: None,
            },
            &mut |activity| sources.push(activity.source),
        )
        .await
        .expect("one of these tools")
        .unwrap();
    assert!(
        answer.contains("studio_settings_result") && answer.contains("80 -> 85"),
        "{answer}"
    );
    assert_eq!(sources, [super::personal::PersonalActivitySource::Studio]);
    assert_eq!(
        fake.asked.lock().unwrap().pop(),
        Some(PersonalToolCall::StudioSettings {
            request: StudioSettingsRequest::Set {
                key: StudioSettingKey::PieceSize,
                value: "85".into(),
            }
        })
    );
    for wrong in [
        json!({ "action": "set", "key": "pieceSize", "value": "   " }),
        json!({ "action": "set", "key": "pieceSize", "value": "x".repeat(MAX_SETTING_VALUE_CHARS + 1) }),
        json!({ "action": "set", "key": "pieceSize", "value": {} }),
        json!({ "action": "set", "key": "pieceSize", "value": [] }),
        json!({ "action": "set", "key": "pieceSize", "value": null }),
        json!({ "action": "read", "value": "85" }),
    ] {
        let answer = call(&tools, STUDIO_SETTINGS, wrong.clone()).await;
        assert!(answer.contains("Invalid arguments"), "{wrong}: {answer}");
    }
    assert!(fake.asked.lock().unwrap().is_empty());
    // The longest value allowed reaches the window.
    let longest = "x".repeat(MAX_SETTING_VALUE_CHARS);
    call(
        &tools,
        STUDIO_SETTINGS,
        json!({ "action": "set", "key": "pieceSet", "value": longest }),
    )
    .await;
    assert_eq!(
        fake.asked.lock().unwrap().pop(),
        Some(PersonalToolCall::StudioSettings {
            request: StudioSettingsRequest::Set {
                key: StudioSettingKey::PieceSet,
                value: longest,
            }
        })
    );
    for (code, words) in [
        (
            PersonalToolErrorCode::SettingUnavailable,
            "settingUnavailable",
        ),
        (PersonalToolErrorCode::NotStored, "notStored"),
    ] {
        let tools = s.tools(Some(bridge(Ok(PersonalToolOutcome::Error { code }))));
        let answer = call(&tools, STUDIO_SETTINGS, json!({ "action": "read" })).await;
        assert!(answer.contains(words), "{words}: {answer}");
    }
}

#[tokio::test]
async fn own_games_asks_the_window_with_a_checked_name_or_source() {
    let s = setup().await;
    let fake = bridge(Ok(PersonalToolOutcome::Ok {
        text: "done".into(),
    }));
    let tools = s.tools(Some(fake.clone()));
    let longest = "n".repeat(MAX_OWN_NAME_CHARS);
    let longest_source = format!("database:{}", "s".repeat(MAX_SOURCE_ID_BYTES - 9));
    for (arguments, request) in [
        (json!({ "action": "read" }), OwnGamesRequest::Read),
        (
            json!({ "action": "add_name", "name": "  FeliX-D " }),
            OwnGamesRequest::AddName {
                name: "FeliX-D".into(),
            },
        ),
        (
            json!({ "action": "add_name", "name": longest }),
            OwnGamesRequest::AddName {
                name: longest.clone(),
            },
        ),
        (
            json!({ "action": "remove_name", "name": "Beck, Felix" }),
            OwnGamesRequest::RemoveName {
                name: "Beck, Felix".into(),
            },
        ),
        (
            json!({ "action": "switch_source", "source": "database:old.db3", "on": false }),
            OwnGamesRequest::SwitchSource {
                source: "database:old.db3".into(),
                on: false,
            },
        ),
        (
            json!({ "action": "switch_source", "source": longest_source, "on": true }),
            OwnGamesRequest::SwitchSource {
                source: longest_source.clone(),
                on: true,
            },
        ),
    ] {
        let answer = call(&tools, OWN_GAMES, arguments.clone()).await;
        assert!(answer.contains("own_games_result"), "{arguments}: {answer}");
        assert_eq!(
            fake.asked.lock().unwrap().pop(),
            Some(PersonalToolCall::OwnGames { request }),
            "{arguments}"
        );
    }
    for (wrong, reason) in [
        (
            json!({ "action": "read", "name": "x" }),
            "Invalid arguments: expected {",
        ),
        (
            json!({ "action": "add_name" }),
            "Invalid arguments: expected {",
        ),
        (
            json!({ "action": "add_name", "name": "   " }),
            "name must be one line",
        ),
        (
            json!({ "action": "add_name", "name": "a\nb" }),
            "name must be one line",
        ),
        (
            json!({ "action": "add_name", "name": "n".repeat(MAX_OWN_NAME_CHARS + 1) }),
            "name must be one line",
        ),
        (
            json!({ "action": "add_name", "name": "x", "on": true }),
            "Invalid arguments: expected {",
        ),
        (
            json!({ "action": "remove_name", "source": "database:a.db3" }),
            "Invalid arguments: expected {",
        ),
        (
            json!({ "action": "switch_source", "source": "database:a.db3" }),
            "Invalid arguments: expected {",
        ),
        (
            json!({ "action": "switch_source", "on": true }),
            "Invalid arguments: expected {",
        ),
        (
            json!({ "action": "switch_source", "source": "s".repeat(MAX_SOURCE_ID_BYTES + 1), "on": true }),
            "source must be one line",
        ),
        (
            json!({ "action": "switch_source", "source": "database:a.db3", "on": "yes" }),
            "on: invalid type",
        ),
        (
            json!({ "action": "rename", "name": "x" }),
            "action: unknown variant `rename`",
        ),
    ] {
        let answer = call(&tools, OWN_GAMES, wrong.clone()).await;
        assert!(
            answer.contains("Invalid arguments") && answer.contains(reason),
            "{wrong}: {answer}"
        );
    }
    assert!(fake.asked.lock().unwrap().is_empty());
}

/// `line` in SAN, encoded as a stored game's moves from `start`.
fn encoded_from(start: &shakmaty::Chess, line: &[&str]) -> Vec<u8> {
    use shakmaty::Position;
    let mut position = start.clone();
    let mut moves = Vec::new();
    for san in line {
        let mv = san
            .parse::<shakmaty::san::San>()
            .unwrap()
            .to_move(&position)
            .unwrap();
        moves.push(crate::db::encoding::encode_move(&mv, &position).unwrap());
        position.play_unchecked(&mv);
    }
    moves
}

/// The privacy notice names a group for every setting (`personalCoachNotice.test.ts` holds it to
/// the setting keys), so the model's description follows it.
#[test]
fn the_settings_tool_names_every_group_of_the_notice() {
    let catalogue: Value =
        serde_json::from_str(include_str!("../../../src/translation/en-US.json")).unwrap();
    let notice = catalogue["translation"]["PersonalCoach.Notice.LookUp.Settings"]
        .as_str()
        .unwrap();
    let groups = |text: &str, before: &str, after: &str| -> Vec<String> {
        let listed = text.split_once(before).unwrap().1;
        let listed = listed.split_once(after).unwrap().0;
        listed
            .replace(" and ", ", ")
            .split(", ")
            .map(str::to_owned)
            .collect()
    };
    let spec = tool_specs()
        .into_iter()
        .find(|spec| spec.name == STUDIO_SETTINGS)
        .unwrap();
    let described = groups(
        spec.description,
        "Studio's settings for ",
        " with their allowed values",
    );
    for group in groups(notice, "Studio's settings for ", ", when your question") {
        assert!(described.contains(&group), "missing: {group}");
    }
}
