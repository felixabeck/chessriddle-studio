//! The Coach's details changes and created games over the real stores.

use diesel::prelude::*;
use tauri::Manager;
use tokio_util::sync::CancellationToken;

#[cfg(unix)]
use super::linked_collections::tests::{game, Fixture};
use super::{
    blocking_database_case,
    coach_game_details::*,
    coach_game_write::*,
    resolve_database,
    schema::{events, games, players},
};
#[cfg(unix)]
use crate::coach::game_comment_edit::{edit_game, CommentOperation};
#[cfg(unix)]
use crate::file_workspace::WorkspaceFileType;
use crate::{
    error::Error,
    infra::path_authority::{DatabaseHandle, PathOperation},
    AppState,
};

const PGN: &str = "[White \"Wit\"]\n[Black \"Zwart\"]\n[Event \"Open\"]\n[Site \"Delft\"]\n\
                   [Round \"2\"]\n[Date \"2026.01.02\"]\n[Result \"1-0\"]\n[WhiteElo \"1800\"]\n\
                   [BlackElo \"1900\"]\n[TimeControl \"5400+30\"]\n\n1. e4 {mine} e5 1-0\n";

fn token() -> CancellationToken {
    CancellationToken::new()
}

async fn found(state: &AppState, game: CoachGameRef) -> Box<GameForEdit> {
    match read_game_for_edit(state, game, &token()).await.unwrap() {
        ReadOutcome::Found(game) => game,
        _ => panic!("the game is there"),
    }
}

async fn prepared(state: &AppState, game: &GameForEdit, change: &DetailsChange) -> PreparedDetails {
    match prepare_details(state, game, change, &token())
        .await
        .unwrap()
    {
        DetailsOutcome::Prepared(prepared) => *prepared,
        DetailsOutcome::Unchanged => panic!("unchanged"),
        DetailsOutcome::NotEditable => panic!("not editable"),
    }
}

fn on_db<T>(
    state: &AppState,
    database: &DatabaseHandle,
    work: impl FnOnce(&mut SqliteConnection) -> T,
) -> T {
    let target = resolve_database(
        &state.pgn_path_authority,
        database,
        PathOperation::DatabaseRead,
    )
    .unwrap();
    work(&mut state.database_repository.connection(&target, None).unwrap())
}

/// What the player sees of a row: names by value, because an undo may give a name a new id.
type Shown = (
    Vec<Option<String>>,
    (Option<i32>, Option<i32>),
    (Option<i32>, Option<i32>),
    Option<String>,
    Vec<u8>,
);

fn shown(state: &AppState, database: &DatabaseHandle, id: i32) -> Shown {
    on_db(state, database, |db| {
        let (white, black, event): (i32, i32, i32) = games::table
            .find(id)
            .select((games::white_id, games::black_id, games::event_id))
            .first(db)
            .unwrap();
        let player = |db: &mut SqliteConnection, id: i32| -> Option<String> {
            players::table
                .find(id)
                .select(players::name)
                .first(db)
                .unwrap()
        };
        let (round, date, result): (Option<String>, Option<String>, Option<String>) = games::table
            .find(id)
            .select((games::round, games::date, games::result))
            .first(db)
            .unwrap();
        let names = vec![
            player(db, white),
            player(db, black),
            events::table
                .find(event)
                .select(events::name)
                .first(db)
                .unwrap(),
            round,
            date,
            result,
        ];
        let (elos, fide, time, moves) = games::table
            .find(id)
            .select((
                (games::white_elo, games::black_elo),
                (games::white_fide_id, games::black_fide_id),
                games::time_control,
                games::moves,
            ))
            .first(db)
            .unwrap();
        (names, elos, fide, time, moves)
    })
}

/// The ids a row names: White, Black, event and site.
fn name_ids(state: &AppState, database: &DatabaseHandle, id: i32) -> (i32, i32, i32, i32) {
    on_db(state, database, |db| {
        games::table
            .find(id)
            .select((
                games::white_id,
                games::black_id,
                games::event_id,
                games::site_id,
            ))
            .first(db)
            .unwrap()
    })
}

async fn insert(state: &AppState, database: &DatabaseHandle, pgn: &str) -> (i32, String) {
    let inserted = insert_game(state, database.clone(), pgn.to_owned(), &token())
        .await
        .unwrap();
    (inserted.id, inserted.stamp)
}

#[tokio::test]
async fn a_rows_details_change_alone_and_the_undo_brings_every_one_back() {
    let (_dir, app, database, _) = blocking_database_case();
    let state = app.state::<AppState>();
    let (id, _) = insert(&state, &database, PGN).await;
    on_db(&state, &database, |db| {
        diesel::update(games::table.find(id))
            .set((
                games::white_fide_id.eq(Some(11)),
                games::black_fide_id.eq(Some(22)),
            ))
            .execute(db)
            .unwrap();
        // An edition that began the year before the game's date.
        diesel::update(events::table.filter(events::name.eq("Open")))
            .set(events::year.eq(2025))
            .execute(db)
            .unwrap()
    });
    let before = shown(&state, &database, id);
    let ids = name_ids(&state, &database, id);
    let reference = CoachGameRef::Database {
        database: database.clone(),
        game_id: id,
    };
    let game = found(&state, reference.clone()).await;
    let change = DetailsChange {
        white: Some(" Witte ".into()),
        black: Some("Zwartje".into()),
        event: Some("Closed".into()),
        site: Some("Leiden".into()),
        result: Some("1/2-1/2".into()),
        date: Some("2026.??.??".into()),
        white_elo: Some(0),
        ..DetailsChange::default()
    };
    let details = prepared(&state, &game, &change).await;
    let stamp = commit_write(&state, &details.write, &token())
        .await
        .unwrap();
    let (names, elos, fide, time, moves) = shown(&state, &database, id);
    let named: Vec<_> = names.iter().map(|name| name.as_deref()).collect();
    assert_eq!(
        named,
        [
            Some("Witte"),
            Some("Zwartje"),
            Some("Closed"),
            Some("2"),
            Some("2026.??.??"),
            Some("1/2-1/2")
        ]
    );
    assert_eq!(elos, (None, Some(1900)));
    assert_eq!(fide, (None, None), "both players are other players now");
    assert_eq!((&time, &moves), (&before.3, &before.4));
    assert_eq!(found(&state, reference.clone()).await.stamp, stamp);

    let target = RestoreTarget::PlainDetails {
        database: database.clone(),
        game_id: id,
    };
    let restore = |stamp: String| {
        restore_undo(
            &state,
            target.clone(),
            stamp,
            &game,
            details.previous.clone(),
        )
    };
    assert!(matches!(
        restore(stamp).await,
        RestoreOutcome::Restored { .. }
    ));
    assert_eq!(shown(&state, &database, id), before);
    assert_eq!(name_ids(&state, &database, id), ids);
    // "Wit" left the database with the change and has its id again, so the stamp is the old one:
    // an earlier change of this game can still be undone.
    assert_eq!(found(&state, reference).await.stamp, game.stamp);
    assert_eq!(
        restore("other".into()).await,
        RestoreOutcome::AlreadyRestored
    );
}

async fn restore_undo(
    state: &AppState,
    target: RestoreTarget,
    written: String,
    before: &GameForEdit,
    previous: Vec<u8>,
) -> RestoreOutcome {
    restore_game(state, target, &written, &before.stamp, previous, &token())
        .await
        .unwrap()
}

#[tokio::test]
async fn details_the_player_changed_since_stay_and_a_taken_id_is_no_obstacle() {
    let (_dir, app, database, _) = blocking_database_case();
    let state = app.state::<AppState>();
    let (id, _) = insert(&state, &database, PGN).await;
    let reference = CoachGameRef::Database {
        database: database.clone(),
        game_id: id,
    };
    let game = found(&state, reference.clone()).await;
    let original = name_ids(&state, &database, id);
    let change = DetailsChange {
        white: Some("Witte".into()),
        event: Some("Closed".into()),
        ..DetailsChange::default()
    };
    let details = prepared(&state, &game, &change).await;
    let stamp = commit_write(&state, &details.write, &token())
        .await
        .unwrap();
    let target = RestoreTarget::PlainDetails {
        database: database.clone(),
        game_id: id,
    };
    let round = |round: &'static str| {
        on_db(&state, &database, |db| {
            diesel::update(games::table.find(id))
                .set(games::round.eq(round))
                .execute(db)
                .unwrap()
        })
    };
    round("7");
    let kept = shown(&state, &database, id);
    let undo = || {
        restore_undo(
            &state,
            target.clone(),
            stamp.clone(),
            &game,
            details.previous.clone(),
        )
    };
    assert_eq!(undo().await, RestoreOutcome::Changed);
    assert_eq!(shown(&state, &database, id), kept);

    // The id of "Wit" belongs to somebody else by now, and the player added a game of the same
    // edition, dated in the year before, which got a new event id: both names come back, under
    // the ids they have now, and the added game keeps its row.
    round("2");
    on_db(&state, &database, |db| {
        diesel::insert_into(players::table)
            .values((players::id.eq(original.0), players::name.eq("Somebody")))
            .execute(db)
            .unwrap()
    });
    let (other, _) = insert(&state, &database, OTHER_OPEN_GAME).await;
    let other_reference = CoachGameRef::Database {
        database: database.clone(),
        game_id: other,
    };
    let other_stamp = found(&state, other_reference.clone()).await.stamp;
    let edition = name_ids(&state, &database, other).2;
    assert_ne!(edition, original.2);
    assert!(matches!(undo().await, RestoreOutcome::Restored { .. }));
    let (names, ..) = shown(&state, &database, id);
    assert_eq!(names[0].as_deref(), Some("Wit"));
    assert_eq!(names[2].as_deref(), Some("Open"));
    let restored = name_ids(&state, &database, id);
    assert_ne!(restored.0, original.0);
    assert_eq!(restored.2, edition, "one edition of the event, not two");
    let editions: i64 = on_db(&state, &database, |db| {
        events::table
            .filter(events::name.eq("Open"))
            .count()
            .get_result(db)
            .unwrap()
    });
    assert_eq!(editions, 1);
    assert_eq!(found(&state, other_reference).await.stamp, other_stamp);
}

/// Changes a database game's details and gives back its row before, the change and the stamp.
async fn change_details(
    state: &AppState,
    database: &DatabaseHandle,
    id: i32,
    change: DetailsChange,
) -> (Box<GameForEdit>, PreparedDetails, String) {
    let game = found(
        state,
        CoachGameRef::Database {
            database: database.clone(),
            game_id: id,
        },
    )
    .await;
    let details = prepared(state, &game, &change).await;
    let stamp = commit_write(state, &details.write, &token()).await.unwrap();
    (game, details, stamp)
}

async fn stamp_of(state: &AppState, database: &DatabaseHandle, id: i32) -> String {
    let game = CoachGameRef::Database {
        database: database.clone(),
        game_id: id,
    };
    found(state, game).await.stamp
}

#[tokio::test]
async fn an_event_shared_with_other_games_takes_the_game_back_and_leaves_their_rows() {
    let (_dir, app, database, _) = blocking_database_case();
    let state = app.state::<AppState>();
    // One edition across New Year: its row has the year it began.
    let (id, _) = insert(&state, &database, PGN).await;
    let (other, _) = insert(&state, &database, OTHER_OPEN_GAME).await;
    let ids = name_ids(&state, &database, id);
    assert_eq!(name_ids(&state, &database, other).2, ids.2);
    let other_stamp = stamp_of(&state, &database, other).await;
    let closed = || DetailsChange {
        event: Some("Closed".into()),
        ..DetailsChange::default()
    };
    let undo = |game: Box<GameForEdit>, details: PreparedDetails, stamp: String| {
        let state = &state;
        let database = database.clone();
        async move {
            let target = RestoreTarget::PlainDetails {
                database,
                game_id: id,
            };
            restore_undo(state, target, stamp, &game, details.previous).await
        }
    };

    let (game, details, stamp) = change_details(&state, &database, id, closed()).await;
    assert!(matches!(
        undo(game.clone(), details, stamp).await,
        RestoreOutcome::Restored { .. }
    ));
    assert_eq!(name_ids(&state, &database, id), ids);
    assert_eq!(stamp_of(&state, &database, id).await, game.stamp);
    assert_eq!(stamp_of(&state, &database, other).await, other_stamp);

    // The other game moves to a later year's edition before the undo: it keeps its row, and the game
    // gets an edition of its own.
    let (game, details, stamp) = change_details(&state, &database, id, closed()).await;
    let later = DetailsChange {
        date: Some("2027.03.01".into()),
        ..DetailsChange::default()
    };
    change_details(&state, &database, other, later).await;
    let other_row = name_ids(&state, &database, other);
    let other_stamp = stamp_of(&state, &database, other).await;
    assert!(matches!(
        undo(game, details, stamp).await,
        RestoreOutcome::Restored { .. }
    ));
    assert_eq!(name_ids(&state, &database, other), other_row);
    assert_eq!(stamp_of(&state, &database, other).await, other_stamp);
    let (names, ..) = shown(&state, &database, id);
    assert_eq!(names[2].as_deref(), Some("Open"));
    assert_ne!(name_ids(&state, &database, id).2, other_row.2);
}

#[tokio::test]
async fn the_undo_finds_the_event_as_by_hand_while_others_hold_the_old_row() {
    let (_dir, app, database, _) = blocking_database_case();
    let state = app.state::<AppState>();
    let (id, _) = insert(&state, &database, PGN).await;
    let (other, _) = insert(&state, &database, OTHER_OPEN_GAME).await;
    let old_row = name_ids(&state, &database, id).2;
    let change = DetailsChange {
        event: Some("Closed".into()),
        ..DetailsChange::default()
    };
    let (game, details, stamp) = change_details(&state, &database, id, change).await;
    // The other game moves within the old row's year, far from the game; a third game of the
    // name opens the next year's row.
    let earlier = DetailsChange {
        date: Some("2025.07.01".into()),
        ..DetailsChange::default()
    };
    change_details(&state, &database, other, earlier).await;
    assert_eq!(name_ids(&state, &database, other).2, old_row);
    let (peer, _) = insert(
        &state,
        &database,
        &OTHER_OPEN_GAME.replace("2025.12.30", "2026.01.03"),
    )
    .await;
    let rows = (
        name_ids(&state, &database, other),
        name_ids(&state, &database, peer),
    );
    let stamps = (
        stamp_of(&state, &database, other).await,
        stamp_of(&state, &database, peer).await,
    );
    let target = RestoreTarget::PlainDetails {
        database: database.clone(),
        game_id: id,
    };
    assert!(matches!(
        restore_undo(&state, target, stamp, &game, details.previous).await,
        RestoreOutcome::Restored { .. }
    ));
    // The game joins the edition its date belongs to; neither other game's row moves.
    assert_eq!(name_ids(&state, &database, id).2, rows.1 .2);
    assert_eq!(
        (
            name_ids(&state, &database, other),
            name_ids(&state, &database, peer),
        ),
        rows
    );
    assert_eq!(
        (
            stamp_of(&state, &database, other).await,
            stamp_of(&state, &database, peer).await,
        ),
        stamps
    );
}

#[tokio::test]
async fn an_old_event_id_another_name_holds_is_not_taken() {
    let (_dir, app, database, _) = blocking_database_case();
    let state = app.state::<AppState>();
    let (id, _) = insert(&state, &database, PGN).await;
    let old_row = name_ids(&state, &database, id).2;
    let change = DetailsChange {
        event: Some("Closed".into()),
        ..DetailsChange::default()
    };
    let (game, details, stamp) = change_details(&state, &database, id, change).await;
    // A row written by older software under the freed id.
    on_db(&state, &database, |db| {
        diesel::insert_into(events::table)
            .values((events::id.eq(old_row), events::name.eq("Elsewhere")))
            .execute(db)
            .unwrap()
    });
    let target = RestoreTarget::PlainDetails {
        database: database.clone(),
        game_id: id,
    };
    assert!(matches!(
        restore_undo(&state, target, stamp, &game, details.previous).await,
        RestoreOutcome::Restored { .. }
    ));
    let (names, ..) = shown(&state, &database, id);
    assert_eq!(names[2].as_deref(), Some("Open"));
    assert_ne!(name_ids(&state, &database, id).2, old_row);
}

const OTHER_OPEN_GAME: &str = "[White \"Ander\"]\n[Black \"Zwart\"]\n[Event \"Open\"]\n\
                               [Site \"Delft\"]\n[Date \"2025.12.30\"]\n[Result \"*\"]\n\n\
                               1. d4 *\n";

#[tokio::test]
async fn the_same_details_change_nothing_and_a_wrong_one_names_its_field() {
    let (_dir, app, database, _) = blocking_database_case();
    let state = app.state::<AppState>();
    let (id, _) = insert(&state, &database, PGN).await;
    let game = found(
        &state,
        CoachGameRef::Database {
            database: database.clone(),
            game_id: id,
        },
    )
    .await;
    let same = DetailsChange {
        white: Some("Wit".into()),
        result: Some("1-0".into()),
        black_elo: Some(1900),
        ..DetailsChange::default()
    };
    assert!(matches!(
        prepare_details(&state, &game, &same, &token()).await,
        Ok(DetailsOutcome::Unchanged)
    ));
    for (change, field) in [
        (
            DetailsChange {
                date: Some("yesterday".into()),
                ..DetailsChange::default()
            },
            "Date",
        ),
        (
            DetailsChange {
                result: Some("2-0".into()),
                ..DetailsChange::default()
            },
            "Result",
        ),
        (
            DetailsChange {
                black_elo: Some(99_999),
                ..DetailsChange::default()
            },
            "BlackElo",
        ),
    ] {
        match prepare_details(&state, &game, &change, &token()).await {
            Err(Error::InvalidInput(problem)) => assert!(problem.contains(field), "{problem}"),
            _ => panic!("{field} is refused"),
        }
    }
}

#[tokio::test]
async fn a_created_game_is_deleted_only_while_it_is_as_the_coach_left_it() {
    let (_dir, app, database, _) = blocking_database_case();
    let state = app.state::<AppState>();
    assert!(collection_end(&state, &database, &token())
        .await
        .unwrap()
        .is_none());
    let (kept, kept_stamp) = insert(&state, &database, PGN).await;
    let (gone, gone_stamp) = insert(&state, &database, "1. d4 d5 *\n").await;
    let undo = |id: i32, stamp: String| {
        let target = RestoreTarget::Created {
            database: database.clone(),
            game_id: id,
        };
        let state = &state;
        async move {
            restore_game(state, target, &stamp, "", Vec::new(), &token())
                .await
                .unwrap()
        }
    };
    assert!(matches!(
        undo(gone, gone_stamp.clone()).await,
        RestoreOutcome::Restored { .. }
    ));
    assert_eq!(
        undo(gone, gone_stamp).await,
        RestoreOutcome::AlreadyRestored
    );
    on_db(&state, &database, |db| {
        diesel::update(games::table.find(kept))
            .set(games::round.eq("9"))
            .execute(db)
            .unwrap()
    });
    assert_eq!(undo(kept, kept_stamp).await, RestoreOutcome::Changed);
    let left: i64 = on_db(&state, &database, |db| {
        games::table.count().get_result(db).unwrap()
    });
    assert_eq!(left, 1);
}

#[cfg(unix)]
#[tokio::test]
async fn a_renamed_side_of_a_file_game_loses_the_former_players_fide_id() {
    let ids = "[WhiteFideId \"11\"]\n[BlackFideId \"22\"]\n";
    let body = game(None, "e4 e5", "first").replacen("[Result", &format!("{ids}[Result"), 1);
    let fixture = Fixture::new();
    let file = fixture.create("ids", &body, WorkspaceFileType::Repertoire);
    let state = &fixture.state;
    let original = std::fs::read_to_string(fixture.path("ids")).unwrap();
    assert!(original.contains(ids));
    let before = found(state, CoachGameRef::File { file, ordinal: 0 }).await;
    for (change, white_id_stays) in [
        (
            DetailsChange {
                white: Some("Smith, John".into()),
                ..DetailsChange::default()
            },
            false,
        ),
        (
            DetailsChange {
                event: Some("Open".into()),
                ..DetailsChange::default()
            },
            true,
        ),
    ] {
        let WriteContent::Text(text) = prepared(state, &before, &change).await.write.content else {
            panic!("a file game is written as text");
        };
        let text = String::from_utf8(text).unwrap();
        assert_eq!(
            text.contains("[WhiteFideId \"11\"]"),
            white_id_stays,
            "{text}"
        );
        assert!(text.contains("[BlackFideId \"22\"]"), "{text}");
    }
}

/// A repertoire file is no linked collection: its games are read and written by their place.
#[cfg(unix)]
#[tokio::test]
async fn a_library_files_game_gets_details_and_the_undo_gives_back_the_file() {
    let body = format!(
        "{}{}{}",
        game(None, "e4 e5", "first"),
        game(None, "d4 d5", "second"),
        game(None, "c4 c5", "third")
    );
    let fixture = Fixture::new();
    let file = fixture.create("lines", &body, WorkspaceFileType::Repertoire);
    let state = &fixture.state;
    let path = fixture.path("lines");
    let original = std::fs::read_to_string(&path).unwrap();
    let reference = CoachGameRef::File {
        file: file.clone(),
        ordinal: 1,
    };
    let before = found(state, reference.clone()).await;
    assert!(matches!(
        before.location,
        GameLocation::File { ordinal: 1, .. }
    ));
    let change = DetailsChange {
        white: Some("Anna \"A\"".into()),
        result: Some("0-1".into()),
        white_elo: Some(1700),
        ..DetailsChange::default()
    };
    let details = prepared(state, &before, &change).await;
    let stamp = commit_write(state, &details.write, &token()).await.unwrap();
    assert_eq!(stamp, details.write.written_stamp);
    let written = std::fs::read_to_string(&path).unwrap();
    let expected = original.replacen(
        &game(None, "d4 d5", "second"),
        &game(None, "d4 d5", "second")
            .replace("[White \"Player\"]", "[White \"Anna \\\"A\\\"\"]")
            .replace("[Result \"1-0\"]", "[Result \"0-1\"]")
            .replace("{second} 1-0", "{second} 0-1")
            .replace(
                "[Custom \"keep this tag\"]\n",
                "[Custom \"keep this tag\"]\n[WhiteElo \"1700\"]\n",
            ),
        1,
    );
    assert_eq!(written, expected);

    // The undo looks at this place only: another stamp there is a game changed since.
    let target = RestoreTarget::File {
        file: file.clone(),
        ordinal: 1,
    };
    let undo = |target: RestoreTarget, stamp: String| {
        restore_undo(state, target, stamp, &before, details.previous.clone())
    };
    let elsewhere = RestoreTarget::File {
        file: file.clone(),
        ordinal: 2,
    };
    assert_eq!(
        undo(elsewhere, stamp.clone()).await,
        RestoreOutcome::Changed
    );
    let past_the_end = RestoreTarget::File {
        file: file.clone(),
        ordinal: 9,
    };
    assert_eq!(
        undo(past_the_end, stamp.clone()).await,
        RestoreOutcome::Missing
    );
    assert!(matches!(
        undo(target.clone(), stamp.clone()).await,
        RestoreOutcome::Restored { .. }
    ));
    assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
    assert_eq!(undo(target, stamp).await, RestoreOutcome::AlreadyRestored);

    // A place before the first game is a wrong argument; a file in the trash has no games.
    let reading = token();
    let before_the_first = CoachGameRef::File {
        file: file.clone(),
        ordinal: -1,
    };
    assert!(matches!(
        read_game_for_edit(state, before_the_first, &reading).await,
        Err(Error::InvalidInput(_))
    ));
    crate::file_workspace::trash_entry(
        &state.pgn_path_authority,
        &state.workspace_mutation,
        &fixture.workspace,
        &file,
        &reading,
    )
    .unwrap();
    assert!(matches!(
        read_game_for_edit(state, reference, &reading).await,
        Ok(ReadOutcome::Refused(ReadRefusal::FileGone))
    ));
}

#[cfg(unix)]
#[tokio::test]
async fn a_linked_game_gets_its_details_in_its_pgn_file() {
    let fixture = Fixture::new();
    fixture.create(
        "games",
        &game(None, "e4 e5", "first"),
        WorkspaceFileType::Game,
    );
    let database = fixture.list().pop().unwrap().database.unwrap();
    let state = &fixture.state;
    let game = found(
        state,
        CoachGameRef::Database {
            database,
            game_id: 1,
        },
    )
    .await;
    let change = DetailsChange {
        event: Some("".into()),
        black: Some("Ben".into()),
        ..DetailsChange::default()
    };
    let details = prepared(state, &game, &change).await;
    commit_write(state, &details.write, &token()).await.unwrap();
    let written = std::fs::read_to_string(fixture.path("games")).unwrap();
    assert!(
        written.starts_with("[Event \"?\"]\n[Site \"https://www.chess.com\"]"),
        "{written}"
    );
    assert!(written.contains("[Black \"Ben\"]"), "{written}");
    assert!(written.contains("1. e4 e5 {first} 1-0"), "{written}");
}

#[cfg(unix)]
#[tokio::test]
async fn a_game_is_added_to_a_collection_only_while_its_file_is_as_it_was_read() {
    let fixture = Fixture::new();
    let body = game(None, "e4 e5", "first");
    fixture.create("games", &body, WorkspaceFileType::Game);
    let database = fixture.list().pop().unwrap().database.unwrap();
    let state = &fixture.state;
    let path = fixture.path("games");
    let end = || async {
        collection_end(state, &database, &token())
            .await
            .unwrap()
            .expect("a linked collection")
    };
    let read = end().await;
    assert_eq!(read.ordinal, 1);
    let longer = format!("{body}{}", game(None, "d4 d5", "second"));
    // As many games as before, and one more: only the file's revision tells the first.
    for changed in [&body.replace("first", "another"), &longer] {
        std::fs::write(&path, changed).unwrap();
        let stale = append_to_collection(state, &read, PGN.into(), &token()).await;
        assert!(matches!(stale, Err(Error::StaleGame)), "{stale:?}");
        assert_eq!(&std::fs::read_to_string(&path).unwrap(), changed);
    }
    let stopped = token();
    stopped.cancel();
    let cancelled = append_to_collection(state, &end().await, PGN.into(), &stopped).await;
    assert!(matches!(cancelled, Err(Error::Cancellation)));
    assert_eq!(std::fs::read_to_string(&path).unwrap(), longer);

    let added = append_to_collection(state, &end().await, PGN.into(), &token())
        .await
        .unwrap();
    assert_eq!(
        std::fs::read_to_string(&path).unwrap(),
        format!("{longer}{PGN}")
    );
    let game_id = added.game_id.expect("the index names the game");
    let stored = found(state, CoachGameRef::Database { database, game_id }).await;
    assert_eq!(Some(stored.stamp.as_str()), added.stamp.as_deref());
    assert!(matches!(
        stored.location,
        GameLocation::Linked { ordinal: 2, .. }
    ));
}

#[cfg(unix)]
#[tokio::test]
async fn a_result_is_written_into_a_game_without_a_termination_marker() {
    let fixture = Fixture::new();
    let body = "[White \"A\"]\n\n1. e4 e5\n";
    let file = fixture.create("lines", body, WorkspaceFileType::Repertoire);
    let state = &fixture.state;
    let game = found(state, CoachGameRef::File { file, ordinal: 0 }).await;
    let change = DetailsChange {
        result: Some("1-0".into()),
        ..DetailsChange::default()
    };
    let details = prepared(state, &game, &change).await;
    commit_write(state, &details.write, &token()).await.unwrap();
    let written = std::fs::read_to_string(fixture.path("lines")).unwrap();
    assert!(written.contains("[Result \"1-0\"]"), "{written}");
    assert!(written.trim_end().ends_with("1. e4 e5 1-0"), "{written}");
}

#[cfg(unix)]
#[tokio::test]
async fn a_library_files_game_takes_comments_loses_a_rating_and_reads_what_it_can_write() {
    let body = format!(
        "{}{}",
        game(None, "e4 e5", "first").replace("[Custom", "[WhiteElo \"1500\"]\n[Custom"),
        game(None, "d4 d5", "second")
    );
    let fixture = Fixture::new();
    let file = fixture.create("lines", &body, WorkspaceFileType::Repertoire);
    let state = &fixture.state;
    let path = fixture.path("lines");
    let at = |ordinal: i32| CoachGameRef::File {
        file: file.clone(),
        ordinal,
    };
    let first = found(state, at(0)).await;
    let same = DetailsChange {
        white: Some("Player".into()),
        white_elo: Some(1500),
        ..DetailsChange::default()
    };
    assert!(matches!(
        prepare_details(state, &first, &same, &token()).await,
        Ok(DetailsOutcome::Unchanged)
    ));
    let no_rating = DetailsChange {
        white_elo: Some(0),
        ..DetailsChange::default()
    };
    let details = prepared(state, &first, &no_rating).await;
    commit_write(state, &details.write, &token()).await.unwrap();
    let written = std::fs::read_to_string(&path).unwrap();
    assert!(!written.contains("WhiteElo"), "{written}");
    assert!(written.contains("[Custom \"keep this tag\"]"), "{written}");

    let second = found(state, at(1)).await;
    let comment = [CommentOperation::SetGameComment {
        text: Some("Queen's pawn.".into()),
    }];
    let edited = edit_game(&second.moves, &second.start, &comment, &token())
        .unwrap()
        .unwrap();
    let write = prepare_write(&second, edited.moves, &token())
        .unwrap()
        .unwrap();
    commit_write(state, &write, &token()).await.unwrap();
    let written = std::fs::read_to_string(&path).unwrap();
    assert!(
        written.contains("{Queen's pawn.} 1. d4 d5 {second} 1-0"),
        "{written}"
    );
    assert!(written.contains("1. e4 e5 {first} 1-0"), "{written}");

    let reading = token();
    let outcome = |ordinal: i32| read_game_for_edit(state, at(ordinal), &reading);
    assert!(matches!(outcome(2).await, Ok(ReadOutcome::Missing)));
    std::fs::write(&path, b"[White \"M\xfcller\"]\n\n1. e4 e5 *\n").unwrap();
    assert!(matches!(
        outcome(0).await,
        Ok(ReadOutcome::Refused(ReadRefusal::NotLossless))
    ));
    std::fs::remove_file(&path).unwrap();
    assert!(matches!(
        outcome(0).await,
        Ok(ReadOutcome::Refused(ReadRefusal::FileGone))
    ));
}
