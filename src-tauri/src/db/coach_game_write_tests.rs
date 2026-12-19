use super::coach_game_write::*;
#[cfg(unix)]
use super::linked_collections::tests::{game, Fixture};
use super::{blocking_database_case, insert_db_game_from_reader, resolve_database, schema::games};
#[cfg(unix)]
use crate::file_workspace::WorkspaceFileType;
use crate::{
    coach::game_comment_edit::{edit_game, Author, CommentOperation, MoveRef},
    error::Error,
    infra::path_authority::{DatabaseHandle, PathOperation},
    AppState,
};
use diesel::prelude::*;
use shakmaty::Color;
use tauri::Manager;
use tokio_util::sync::CancellationToken;
#[cfg(unix)]
use uuid::Uuid;

fn comment_at_e4(text: &str) -> Vec<CommentOperation> {
    vec![CommentOperation::SetComment {
        at: MoveRef {
            move_number: 1,
            side: Color::White,
            san: "e4".into(),
            line: Vec::new(),
        },
        author: Author::Player,
        text: text.into(),
    }]
}

fn edited(game: &GameForEdit, text: &str) -> Vec<u8> {
    edit_game(
        &game.moves,
        &game.start,
        &comment_at_e4(text),
        &CancellationToken::new(),
    )
    .unwrap()
    .unwrap()
    .moves
}

async fn found(state: &AppState, game: CoachGameRef) -> Box<GameForEdit> {
    match read_game_for_edit(state, game, &CancellationToken::new())
        .await
        .unwrap()
    {
        ReadOutcome::Found(game) => game,
        ReadOutcome::Missing => panic!("game missing"),
        ReadOutcome::Refused(refusal) => panic!("refused: {refusal:?}"),
    }
}

fn row_moves(state: &AppState, database: &DatabaseHandle, game_id: i32) -> Vec<u8> {
    let target = resolve_database(
        &state.pgn_path_authority,
        database,
        PathOperation::DatabaseRead,
    )
    .unwrap();
    let mut db = state.database_repository.connection(&target, None).unwrap();
    games::table
        .find(game_id)
        .select(games::moves)
        .first::<Vec<u8>>(&mut *db)
        .unwrap()
}

#[tokio::test]
async fn a_plain_write_replaces_only_the_moves_and_undo_restores_them_exactly() {
    let (_dir, app, database, _) = blocking_database_case();
    let state = app.state::<AppState>();
    let pgn = "[Event \"E\"]\n[White \"W\"]\n[Black \"B\"]\n[Result \"1-0\"]\n\n1. e4 {mine} e5 2. Nf3 1-0\n";
    let game_id = insert_db_game_from_reader(
        &state.pgn_path_authority,
        &state.database_repository,
        &state.search_cache,
        database.clone(),
        pgn.as_bytes(),
        &CancellationToken::new(),
    )
    .unwrap()
    .id;
    let reference = CoachGameRef::Database {
        database: database.clone(),
        game_id,
    };
    let before = found(&state, reference.clone()).await;
    let original = row_moves(&state, &database, game_id);
    assert_eq!(before.previous, original);
    let write = prepare_write(
        &before,
        edited(&before, "Centre."),
        &CancellationToken::new(),
    )
    .unwrap()
    .unwrap();
    let stamp = commit_write(&state, &write, &CancellationToken::new())
        .await
        .unwrap();
    assert_eq!(
        stamp, write.written_stamp,
        "the written stamp is known before the write"
    );
    let after = found(&state, reference.clone()).await;
    assert_eq!(after.stamp, stamp);
    assert_ne!(row_moves(&state, &database, game_id), original);

    // A second write from the stale read is refused.
    assert!(matches!(
        commit_write(&state, &write, &CancellationToken::new()).await,
        Err(Error::StaleGame)
    ));

    let target = RestoreTarget::Plain {
        database: database.clone(),
        game_id,
    };
    let outcome = restore_game(
        &state,
        target.clone(),
        &stamp,
        &before.stamp,
        before.previous.clone(),
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    assert!(matches!(outcome, RestoreOutcome::Restored { .. }));
    assert_eq!(row_moves(&state, &database, game_id), original);
    assert_eq!(found(&state, reference).await.stamp, before.stamp);
    // Undone twice: the game already holds the previous content.
    assert_eq!(
        restore_game(
            &state,
            target,
            &stamp,
            &before.stamp,
            before.previous.clone(),
            &CancellationToken::new()
        )
        .await
        .unwrap(),
        RestoreOutcome::AlreadyRestored
    );
}

#[tokio::test]
async fn a_plain_restore_after_the_player_changed_the_game_is_skipped() {
    let (_dir, app, database, _) = blocking_database_case();
    let state = app.state::<AppState>();
    let game_id = insert_db_game_from_reader(
        &state.pgn_path_authority,
        &state.database_repository,
        &state.search_cache,
        database.clone(),
        b"1. e4 e5 *\n".as_slice(),
        &CancellationToken::new(),
    )
    .unwrap()
    .id;
    let reference = CoachGameRef::Database {
        database: database.clone(),
        game_id,
    };
    let before = found(&state, reference.clone()).await;
    let write = prepare_write(&before, edited(&before, "One."), &CancellationToken::new())
        .unwrap()
        .unwrap();
    let stamp = commit_write(&state, &write, &CancellationToken::new())
        .await
        .unwrap();
    // The player edits the game after the Coach.
    let current = found(&state, reference.clone()).await;
    let theirs = prepare_write(
        &current,
        edited(&current, "Mine now."),
        &CancellationToken::new(),
    )
    .unwrap()
    .unwrap();
    commit_write(&state, &theirs, &CancellationToken::new())
        .await
        .unwrap();
    let moves = row_moves(&state, &database, game_id);
    assert_eq!(
        restore_game(
            &state,
            RestoreTarget::Plain {
                database: database.clone(),
                game_id
            },
            &stamp,
            &before.stamp,
            before.previous.clone(),
            &CancellationToken::new()
        )
        .await
        .unwrap(),
        RestoreOutcome::Changed
    );
    assert_eq!(row_moves(&state, &database, game_id), moves);
}

#[cfg(unix)]
fn linked_fixture(body: &str) -> (Fixture, DatabaseHandle, Uuid) {
    let fixture = Fixture::new();
    fixture.create("games", body, WorkspaceFileType::Game);
    let collection = fixture.list().pop().unwrap();
    let database = collection.database.clone().unwrap();
    let id = Uuid::parse_str(&collection.id).unwrap();
    (fixture, database, id)
}

#[cfg(unix)]
#[tokio::test]
async fn a_linked_write_rewrites_only_its_game_and_undo_gives_back_the_file_byte_identical() {
    let first = game(None, "e4 e5", "first");
    let second = game(None, "d4 d5", "second").replace("\n\n1.", "\r\n\r\n1.");
    let body = format!("{first}{second}");
    let (fixture, database, collection) = linked_fixture(&body);
    let state = &fixture.state;
    let path = fixture.path("games");
    let original = std::fs::read(&path).unwrap();

    let reference = CoachGameRef::Database {
        database: database.clone(),
        game_id: 1,
    };
    let before = found(state, reference).await;
    let write = prepare_write(
        &before,
        edited(&before, "Centre [!]."),
        &CancellationToken::new(),
    )
    .unwrap()
    .unwrap();
    let stamp = commit_write(state, &write, &CancellationToken::new())
        .await
        .unwrap();
    assert_eq!(stamp, write.written_stamp);
    let written = String::from_utf8(std::fs::read(&path).unwrap()).unwrap();
    assert!(written.starts_with(
        "[Event \"Collection fixture\"]\n[Site \"https://www.chess.com\"]\n[Date \"2026.10.01\"]"
    ));
    assert!(
        written.contains("1. e4 {Centre [!].} e5 {first} 1-0\n\n"),
        "{written}"
    );
    assert!(written.ends_with(&second), "the next game is untouched");
    // The index follows the file, and both games keep their numbers: the next write of the same
    // turn, and the review of either game, still name them.
    for (game_id, stamp) in [(1, Some(&stamp)), (2, None)] {
        let reference = CoachGameRef::Database {
            database: database.clone(),
            game_id,
        };
        let kept = found(state, reference).await;
        let GameLocation::Linked { ordinal, .. } = kept.location else {
            panic!("a linked game");
        };
        assert_eq!(ordinal, game_id - 1);
        assert!(stamp.is_none_or(|stamp| *stamp == kept.stamp));
    }
    let file = fixture.list().pop().unwrap().file;
    let reread = found(state, CoachGameRef::LinkedFile { file, ordinal: 0 }).await;
    assert_eq!(reread.stamp, stamp);

    let outcome = restore_game(
        state,
        RestoreTarget::Linked { collection },
        &stamp,
        &before.stamp,
        before.previous.clone(),
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    assert!(matches!(outcome, RestoreOutcome::Restored { .. }));
    assert_eq!(std::fs::read(&path).unwrap(), original);
    assert_eq!(
        restore_game(
            state,
            RestoreTarget::Linked { collection },
            &stamp,
            &before.stamp,
            before.previous.clone(),
            &CancellationToken::new()
        )
        .await
        .unwrap(),
        RestoreOutcome::AlreadyRestored
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_linked_game_the_reader_would_not_keep_whole_is_refused() {
    for (moves, why) in [
        ("e4 ; a line comment\n e5", "line comment"),
        ("e4 (1. Qh5 Ke7 2. Qxf7) e5", "illegal move in a variation"),
    ] {
        let body = game(None, moves, "x");
        let (fixture, database, _) = linked_fixture(&body);
        let outcome = read_game_for_edit(
            &fixture.state,
            CoachGameRef::Database {
                database,
                game_id: 1,
            },
            &CancellationToken::new(),
        )
        .await
        .unwrap();
        assert!(
            matches!(outcome, ReadOutcome::Refused(ReadRefusal::NotLossless)),
            "{why}"
        );
    }
}

#[cfg(unix)]
#[tokio::test]
async fn a_linked_header_that_shares_a_line_with_moves_refuses_the_write() {
    let body = "[Event \"E\"]\n[White \"W\"] 1. e4 e5 *\n\n";
    let (fixture, database, _) = linked_fixture(body);
    let before = found(
        &fixture.state,
        CoachGameRef::Database {
            database,
            game_id: 1,
        },
    )
    .await;
    assert!(
        prepare_write(&before, edited(&before, "x"), &CancellationToken::new())
            .unwrap()
            .is_none(),
        "the header on the move line would be lost"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_linked_board_game_is_found_by_file_and_ordinal_and_undo_finds_it_by_stamp() {
    let body = format!("{}{}", game(None, "e4 e5", "a"), game(None, "e4 e5", "b"));
    let (fixture, _, collection) = linked_fixture(&body);
    let file = fixture.list().pop().unwrap().file;
    let before = found(
        &fixture.state,
        CoachGameRef::LinkedFile {
            file: file.clone(),
            ordinal: 1,
        },
    )
    .await;
    let write = prepare_write(
        &before,
        edited(&before, "Second game."),
        &CancellationToken::new(),
    )
    .unwrap()
    .unwrap();
    let stamp = commit_write(&fixture.state, &write, &CancellationToken::new())
        .await
        .unwrap();
    let text = std::fs::read_to_string(fixture.path("games")).unwrap();
    assert_eq!(text.matches("Second game.").count(), 1);
    assert!(
        text.find("Second game.").unwrap() > text.find("{a}").unwrap(),
        "the second game got the comment"
    );
    // The player rewrites the game: undo is skipped and the file stays as the player left it.
    std::fs::write(fixture.path("games"), text.replace("Second game.", "Mine.")).unwrap();
    let changed = std::fs::read(fixture.path("games")).unwrap();
    assert_eq!(
        restore_game(
            &fixture.state,
            RestoreTarget::Linked { collection },
            &stamp,
            &before.stamp,
            before.previous.clone(),
            &CancellationToken::new()
        )
        .await
        .unwrap(),
        RestoreOutcome::Changed
    );
    assert_eq!(std::fs::read(fixture.path("games")).unwrap(), changed);
}

#[test]
fn movetext_is_broken_only_between_tokens_outside_comments() {
    let text = "1. e4 {a b c} e5 2. Nf3";
    assert_eq!(wrap_movetext(text, 1000, "\n"), text);
    let wrapped = wrap_movetext(text, 8, "\n");
    assert!(wrapped.contains("{a b c}"), "{wrapped}");
    assert!(wrapped.lines().count() > 1);
    assert_eq!(wrapped.replace('\n', " "), text);
}

#[cfg(unix)]
async fn linked_round_trip(body: &str) -> (Fixture, String) {
    let (fixture, database, _) = linked_fixture(body);
    let before = found(
        &fixture.state,
        CoachGameRef::Database {
            database,
            game_id: 1,
        },
    )
    .await;
    let write = prepare_write(
        &before,
        edited(&before, "Noted."),
        &CancellationToken::new(),
    )
    .unwrap()
    .expect("the rewritten game reads back the same");
    commit_write(&fixture.state, &write, &CancellationToken::new())
        .await
        .unwrap();
    let text = std::fs::read_to_string(fixture.path("games")).unwrap();
    (fixture, text)
}

#[cfg(unix)]
#[tokio::test]
async fn a_linked_rewrite_keeps_the_termination_bom_crlf_and_a_bracket_in_a_comment() {
    let (_fixture, text) = linked_round_trip(
        "\u{feff}[Event \"E\"]\r\n[Result \"1-0\"]\r\n\r\n1. e4 e5 {see [Ref] 2} 1-0 {Black resigned}\r\n",
    )
    .await;
    assert!(
        text.starts_with("\u{feff}[Event \"E\"]\r\n[Result \"1-0\"]\r\n\r\n"),
        "{text:?}"
    );
    assert!(
        text.contains("1. e4 {Noted.} e5 {see [Ref] 2} {Black resigned} 1-0\r\n"),
        "{text:?}"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_linked_game_from_a_set_up_position_is_rewritten_from_that_position() {
    let (_fixture, text) = linked_round_trip(
        "[Event \"E\"]\n[SetUp \"1\"]\n[FEN \"4k3/8/8/8/8/8/4P3/4K3 w - - 0 1\"]\n\n1. e4 Kd7 *\n",
    )
    .await;
    assert!(text.contains("1. e4 {Noted.} Kd7 *\n"), "{text:?}");
}

#[cfg(unix)]
#[tokio::test]
async fn escape_lines_and_non_utf8_games_are_refused() {
    for body in [
        "[Event \"E\"]\n[White \"W\"]\n%escaped\n1. e4 e5 *\n"
            .as_bytes()
            .to_vec(),
        b"[Event \"E\"]\n[White \"M\xfcller\"]\n\n1. e4 e5 *\n".to_vec(),
    ] {
        let fixture = Fixture::new();
        fixture.create("games", "", WorkspaceFileType::Game);
        std::fs::write(fixture.path("games"), &body).unwrap();
        let database = fixture.list().pop().unwrap().database.unwrap();
        let outcome = read_game_for_edit(
            &fixture.state,
            CoachGameRef::Database {
                database,
                game_id: 1,
            },
            &CancellationToken::new(),
        )
        .await
        .unwrap();
        assert!(
            matches!(outcome, ReadOutcome::Refused(ReadRefusal::NotLossless)),
            "{}",
            String::from_utf8_lossy(&body)
        );
    }
}

#[cfg(unix)]
#[tokio::test]
async fn a_stale_linked_write_is_refused_and_leaves_the_file() {
    let (fixture, database, _) = linked_fixture(&game(None, "e4 e5", "x"));
    let before = found(
        &fixture.state,
        CoachGameRef::Database {
            database,
            game_id: 1,
        },
    )
    .await;
    let write = prepare_write(&before, edited(&before, "Late."), &CancellationToken::new())
        .unwrap()
        .unwrap();
    let theirs = game(None, "e4 e5", "the player's edit");
    std::fs::write(fixture.path("games"), &theirs).unwrap();
    assert!(matches!(
        commit_write(&fixture.state, &write, &CancellationToken::new()).await,
        Err(Error::StaleGame)
    ));
    assert_eq!(
        std::fs::read_to_string(fixture.path("games")).unwrap(),
        theirs
    );
}

#[cfg(unix)]
#[tokio::test]
async fn undo_of_a_game_whose_previous_content_now_appears_twice_is_ambiguous() {
    let copy = game(None, "e4 e5", "same");
    let (fixture, _, collection) = linked_fixture(&format!("{copy}{copy}"));
    let file = fixture.list().pop().unwrap().file;
    let before = found(
        &fixture.state,
        CoachGameRef::LinkedFile { file, ordinal: 0 },
    )
    .await;
    let write = prepare_write(&before, edited(&before, "Mine."), &CancellationToken::new())
        .unwrap()
        .unwrap();
    let stamp = commit_write(&fixture.state, &write, &CancellationToken::new())
        .await
        .unwrap();
    // The player puts the original text back by hand: two identical games again.
    std::fs::write(fixture.path("games"), format!("{copy}{copy}")).unwrap();
    assert_eq!(
        restore_game(
            &fixture.state,
            RestoreTarget::Linked { collection },
            &stamp,
            &before.stamp,
            before.previous.clone(),
            &CancellationToken::new()
        )
        .await
        .unwrap(),
        RestoreOutcome::Ambiguous
    );
}

#[tokio::test]
async fn a_plain_game_too_large_to_keep_is_refused_and_a_big_one_still_restores() {
    let (_dir, app, database, _) = blocking_database_case();
    let state = app.state::<AppState>();
    let insert = |pgn: String| {
        insert_db_game_from_reader(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            database.clone(),
            pgn.as_bytes(),
            &CancellationToken::new(),
        )
        .unwrap()
        .id
    };
    let huge = insert(format!(
        "1. e4 {{{}}} e5 *\n",
        "x".repeat(MAX_PREVIOUS_GAME_BYTES)
    ));
    assert!(matches!(
        read_game_for_edit(
            &state,
            CoachGameRef::Database {
                database: database.clone(),
                game_id: huge
            },
            &CancellationToken::new()
        )
        .await
        .unwrap(),
        ReadOutcome::Refused(ReadRefusal::TooLarge)
    ));
    // Just under the cap: written above it, and its undo still finds the written stamp.
    let near = insert(format!(
        "1. e4 {{{}}} e5 *\n",
        "x".repeat(MAX_PREVIOUS_GAME_BYTES - 64)
    ));
    let reference = CoachGameRef::Database {
        database: database.clone(),
        game_id: near,
    };
    let before = found(&state, reference).await;
    let write = prepare_write(
        &before,
        edited(&before, &"y".repeat(200)),
        &CancellationToken::new(),
    )
    .unwrap()
    .unwrap();
    let stamp = commit_write(&state, &write, &CancellationToken::new())
        .await
        .unwrap();
    assert!(matches!(
        restore_game(
            &state,
            RestoreTarget::Plain {
                database: database.clone(),
                game_id: near
            },
            &stamp,
            &before.stamp,
            before.previous.clone(),
            &CancellationToken::new()
        )
        .await
        .unwrap(),
        RestoreOutcome::Restored { .. }
    ));
}

#[test]
fn escape_lines_are_found_after_spaces_and_a_bom_but_not_inside_comments() {
    assert!(has_escape_line("[Event \"E\"]\n%x\n1. e4 *\n"));
    assert!(has_escape_line("[Event \"E\"]\n  %x\n\n1. e4 *\n"));
    assert!(has_escape_line("\u{feff}%x\n1. e4 *\n"));
    assert!(!has_escape_line("1. e4 {win chance:\n%50} e5 *\n"));
    assert!(!has_escape_line("[Event \"100%\"]\n\n1. e4 *\n"));
}

#[tokio::test]
async fn a_plain_write_that_would_exceed_the_written_bound_is_not_prepared() {
    let (_dir, app, database, _) = blocking_database_case();
    let state = app.state::<AppState>();
    let game_id = insert_db_game_from_reader(
        &state.pgn_path_authority,
        &state.database_repository,
        &state.search_cache,
        database.clone(),
        b"1. e4 e5 *\n".as_slice(),
        &CancellationToken::new(),
    )
    .unwrap()
    .id;
    let before = found(&state, CoachGameRef::Database { database, game_id }).await;
    let mut oversized = before.moves.clone();
    crate::db::encoding::encode_comment(&"z".repeat(MAX_WRITTEN_GAME_BYTES), &mut oversized);
    assert!(prepare_write(&before, oversized, &CancellationToken::new())
        .unwrap()
        .is_none());
}

#[cfg(unix)]
#[tokio::test]
async fn linked_games_beyond_the_kept_and_written_bounds_are_refused() {
    let big = format!(
        "[Event \"E\"]\n\n1. e4 {{{}}} e5 *\n",
        "x".repeat(MAX_PREVIOUS_GAME_BYTES)
    );
    let (fixture, database, _) = linked_fixture(&big);
    assert!(matches!(
        read_game_for_edit(
            &fixture.state,
            CoachGameRef::Database {
                database,
                game_id: 1
            },
            &CancellationToken::new()
        )
        .await
        .unwrap(),
        ReadOutcome::Refused(ReadRefusal::TooLarge)
    ));
    let (fixture, database, _) = linked_fixture("[Event \"E\"]\n\n1. e4 e5 *\n");
    let before = found(
        &fixture.state,
        CoachGameRef::Database {
            database,
            game_id: 1,
        },
    )
    .await;
    let mut oversized = before.moves.clone();
    crate::db::encoding::encode_comment(&"z".repeat(MAX_WRITTEN_GAME_BYTES), &mut oversized);
    assert!(prepare_write(&before, oversized, &CancellationToken::new())
        .unwrap()
        .is_none());
}
