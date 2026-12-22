//! A ChessBase source through the whole import: grant, staging, reader, the PGN importer and the
//! database it writes.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use tauri::Manager;
use tauri_specta::Event;
use tokio_util::sync::CancellationToken;

use super::fixture::{self, annotation, code, Classic, Record};
use super::staging::{self, StagingRoot};
use crate::db::ConvertProgress;
use crate::error::{DatabaseImportFailure, Error};
use crate::infra::path_authority::{
    DatabaseHandle, FileWorkspaceHandle, PathAuthority, PathOperation,
};
use crate::AppState;

/// The fixture database every import test starts from:
/// 1. a game with a variation and every annotation the import carries,
/// 2. a guiding text,
/// 3. a deleted copy of game 1,
/// 4. a game whose white player's name holds a line feed (refused by the framing check),
/// 5. a game whose moves lie past the end of `.cbg` (refused by the reader),
/// 6. a short game after the refused ones.
pub(super) fn sample() -> Classic {
    let mut first = Record::game(
        0,
        1,
        0,
        2,
        &[
            code::E_PAWN_TWO,
            code::START_VARIATION,
            code::E_PAWN_TWO,
            code::G_KNIGHT_TO_F3,
            code::B_KNIGHT_TO_C6,
            code::F_BISHOP_TO_B5,
            code::END_LINE,
            code::C_PAWN_TWO,
            code::END_LINE,
        ],
    );
    // Positions count the stored moves: e4 0, e5 1, Nf3 2, Nc6 3, Bb5 4, c5 5.
    first.annotations = vec![
        (-1, annotation::MEDALS, 1i32.to_be_bytes().to_vec()),
        (
            -1,
            annotation::TIME_CONTROL,
            [
                &540_000i32.to_be_bytes()[..],
                &3_000i32.to_be_bytes(),
                &40i16.to_be_bytes(),
                &[1],
                &180_000i32.to_be_bytes(),
                &3_000i32.to_be_bytes(),
                &1000i16.to_be_bytes(),
                &[3],
                &[0u8; 11],
            ]
            .concat(),
        ),
        (
            0,
            annotation::TEXT_AFTER,
            fixture::text(annotation::ENGLISH, "Best by test"),
        ),
        (0, annotation::SQUARES, vec![2, fixture::square("e4")]),
        (1, annotation::SYMBOLS, vec![6]),
        (
            2,
            annotation::TEXT_AFTER,
            fixture::text(annotation::GERMAN, "Gut für Weiß"),
        ),
        (
            2,
            annotation::ARROWS,
            vec![3, fixture::square("g1"), fixture::square("f3")],
        ),
        (2, annotation::TIME_SPENT, vec![0, 1, 5, 0]),
        (
            3,
            annotation::EVALUATION,
            [
                &35i16.to_le_bytes()[..],
                &0i16.to_le_bytes(),
                &20i16.to_le_bytes(),
            ]
            .concat(),
        ),
        (5, annotation::SYMBOLS, vec![1]),
    ];
    let mut text = Record::game(0, 0, 0, 0, &[]);
    text.kind = 0x03;
    let mut deleted = Record::game(0, 1, 0, 2, &[code::E_PAWN_TWO, code::END_LINE]);
    deleted.kind = 0x81;
    let line_feed = Record::game(2, 0, 0, 1, &[code::E_PAWN_TWO, code::END_LINE]);
    let mut damaged = Record::game(0, 1, 0, 0, &[code::E_PAWN_TWO, code::END_LINE]);
    damaged.moves_past_end = true;
    let last = Record::game(1, 0, 0, 1, &[code::D_PAWN_TWO, code::END_LINE]);
    Classic {
        players: vec![
            ("Carlsen".into(), "Magnus".into()),
            ("Back\\slash".into(), "Bob".into()),
            ("Line\nFeed".into(), "Lou".into()),
        ],
        tournaments: vec![("Cup [A]".into(), "Oslo".into())],
        records: vec![first, text, deleted, line_feed, damaged, last],
    }
}

/// An app with a database root, an empty target database in it, and a folder for source files.
pub(super) struct Case {
    _directory: tempfile::TempDir,
    pub(super) app: tauri::AppHandle<tauri::test::MockRuntime>,
    pub(super) root: PathBuf,
    pub(super) sources: PathBuf,
    target: DatabaseHandle,
    target_path: PathBuf,
    progress: Arc<Mutex<Vec<ConvertProgress>>>,
}

impl Case {
    pub(super) fn new() -> Self {
        let directory = tempfile::tempdir().expect("temporary directory");
        let root = directory.path().join("Databases");
        let sources = directory.path().join("Sources");
        std::fs::create_dir(&root).expect("database root");
        std::fs::create_dir(&sources).expect("source folder");
        let target_path = root.join("Imported.db3");
        std::fs::File::create_new(&target_path).expect("target database");
        let mut authority =
            PathAuthority::open(directory.path().join("registry.json"), vec![]).expect("authority");
        authority.install_database_root_for_test(&root);
        let target = authority.grant_persistent_file_for_test(
            &target_path,
            "Imported.db3",
            vec![
                PathOperation::DatabaseRead,
                PathOperation::DatabaseMutate,
                PathOperation::DatabaseCreate,
                PathOperation::DatabaseExport,
            ],
        );
        let state = AppState::default();
        state
            .pgn_path_authority
            .install(authority)
            .expect("install authority");
        let app = tauri::test::mock_app();
        tauri_specta::Builder::<tauri::test::MockRuntime>::new()
            .events(tauri_specta::collect_events!(ConvertProgress))
            .mount_events(&app);
        app.manage(state);
        let progress = Arc::new(Mutex::new(Vec::new()));
        let seen = Arc::clone(&progress);
        ConvertProgress::listen_any(&app, move |event| {
            if let Ok(mut frames) = seen.lock() {
                frames.push(event.payload);
            }
        });
        Self {
            _directory: directory,
            app: app.handle().clone(),
            root,
            sources,
            target: DatabaseHandle::new(target.id),
            target_path,
            progress,
        }
    }

    pub(super) fn grant(&self, path: &Path) -> FileWorkspaceHandle {
        let state = self.app.state::<AppState>();
        super::grant_import_source(&state.pgn_path_authority, path.to_path_buf())
            .expect("grant database source")
            .handle
    }

    pub(super) fn import(
        &self,
        handle: FileWorkspaceHandle,
        password: Option<&str>,
    ) -> Result<crate::db::ConvertSummary, Error> {
        let state = self.app.state::<AppState>();
        crate::db::convert_import_blocking(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            vec![handle],
            self.target.clone(),
            self.app.clone(),
            "Imported".into(),
            None,
            "chessbase-import".into(),
            password.map(str::to_owned),
            &CancellationToken::new(),
        )
    }

    pub(super) fn connection(&self) -> rusqlite::Connection {
        rusqlite::Connection::open(&self.target_path).expect("open imported database")
    }

    pub(super) fn game_count(&self) -> i64 {
        self.connection()
            .query_row("SELECT COUNT(*) FROM Games", [], |row| row.get(0))
            .expect("count games")
    }

    /// The first 200 games' white player, black player, event, time control and movetext.
    pub(super) fn games(&self) -> Vec<(String, String, String, Option<String>, String)> {
        let connection = self.connection();
        let mut statement = connection
            .prepare(
                // The real-data proof reads a few of millions of games.
                "SELECT w.Name, b.Name, e.Name, g.TimeControl, g.Moves, g.FEN FROM Games g \
                 JOIN Players w ON w.ID = g.WhiteID JOIN Players b ON b.ID = g.BlackID \
                 JOIN Events e ON e.ID = g.EventID ORDER BY g.ID LIMIT 200",
            )
            .expect("prepare games");
        let rows = statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?.unwrap_or_default(),
                    row.get::<_, Option<String>>(1)?.unwrap_or_default(),
                    row.get::<_, Option<String>>(2)?.unwrap_or_default(),
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, Vec<u8>>(4)?,
                    row.get::<_, Option<String>>(5)?,
                ))
            })
            .expect("query games");
        rows.map(|row| {
            let (white, black, event, time_control, moves, fen) = row.expect("game row");
            // A game from a set-up position (common in repertoires) decodes from its own start.
            let start = fen.map_or_else(shakmaty::fen::Fen::default, |fen| {
                fen.parse().expect("stored start position")
            });
            let movetext = crate::db::encoding::decode_game_to_movetext(&moves, start)
                .expect("decode movetext");
            (white, black, event, time_control, movetext)
        })
        .collect()
    }

    pub(super) fn staging_folders(&self) -> Vec<String> {
        std::fs::read_dir(&self.root)
            .expect("list database root")
            .filter_map(|entry| entry.ok())
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .filter(|name| name.starts_with(staging::STAGING_PREFIX))
            .collect()
    }

    fn phases(&self) -> Vec<Option<crate::progress::WorkPhase>> {
        self.progress
            .lock()
            .map(|frames| frames.iter().map(|frame| frame.phase).collect())
            .unwrap_or_default()
    }

    /// The database root as the import gets it: through the path authority, which also opens
    /// directories on Windows (a plain `File::open` of a directory is refused there).
    fn staging_root(&self) -> StagingRoot {
        let (directory, path) = self
            .app
            .state::<AppState>()
            .pgn_path_authority
            .with_mut(|authority| authority.database_root_for_staging())
            .expect("authority")
            .expect("resolve database root")
            .expect("a database root is installed");
        StagingRoot { directory, path }
    }
}

#[test]
fn a_classic_database_imports_its_games_names_and_annotations() {
    let case = Case::new();
    let headers = sample().write(&case.sources, "Repertoire", str::to_owned);
    let summary = case.import(case.grant(&headers), None).expect("import");

    let games = case.games();
    assert_eq!(
        games.len(),
        2,
        "games 1 and 6 import; texts, deleted and refused games do not"
    );
    assert_eq!(
        summary.skipped_games, 2,
        "the import reports games 4 and 5, which could not be read; deleted records and texts are \
         not games that were lost"
    );
    let (white, black, event, time_control, movetext) = &games[0];
    assert_eq!(white, "Carlsen, Magnus");
    assert_eq!(
        black, "Back\\slash, Bob",
        "a backslash in a name is stored as it is"
    );
    assert_eq!(
        event, "Cup [A]",
        "brackets in a tournament name are stored as they are"
    );
    assert!(time_control
        .as_deref()
        .is_some_and(|value| !value.is_empty()));
    for expected in [
        "e4",
        "e5",
        "Nf3",
        "Nc6",
        "Bb5",
        "c5",
        "Best by test",
        "Gut für Weiß",
        "?!",
        "!)",
        "[%csl Ge4]",
        "[%cal Yg1f3]",
        "[%emt",
        "[%eval",
        "[%mdl",
    ] {
        assert!(
            movetext.contains(expected),
            "{expected:?} missing from {movetext}"
        );
    }
    assert!(
        movetext.contains("e5?! (1... c5!) 2. Nf3"),
        "the variation stands after the move it replaces: {movetext}"
    );
    assert_eq!(games[1].0, "Back\\slash, Bob");
    assert!(games[1].4.contains("d4"), "{}", games[1].4);
    assert!(
        case.staging_folders().is_empty(),
        "the staging folder is removed"
    );
}

#[test]
fn the_import_reports_exactly_the_games_it_could_not_read() {
    // `sample()` holds two kept and two refused games; dropping one refused game makes the counts
    // differ, and dropping both is a clean import that reports nothing.
    for (drop_refused, kept, skipped) in [(1, 2, 1), (2, 2, 0)] {
        let case = Case::new();
        let mut database = sample();
        // Records 4 (line feed) and 5 (moves past the end) are the refused ones.
        database.records.drain(3..3 + drop_refused);
        let headers = database.write(&case.sources, "Repertoire", str::to_owned);
        let summary = case.import(case.grant(&headers), None).expect("import");
        assert_eq!(case.game_count(), kept);
        assert_eq!(summary.skipped_games, skipped, "dropped {drop_refused}");
    }
}

#[test]
fn the_import_reports_preparing_and_then_games() {
    let case = Case::new();
    let headers = sample().write(&case.sources, "Repertoire", str::to_owned);
    case.import(case.grant(&headers), None).expect("import");
    let phases = case.phases();
    assert_eq!(
        phases.first(),
        Some(&Some(crate::progress::WorkPhase::Preparing)),
        "{phases:?}"
    );
    assert!(
        phases.iter().skip(1).any(Option::is_none),
        "a frame without a phase follows: {phases:?}"
    );
}

#[test]
fn a_pgn_import_reports_the_games_of_variants_it_leaves_out() {
    let case = Case::new();
    let path = case.sources.join("mixed.pgn");
    std::fs::write(
        &path,
        "[Variant \"Atomic\"]\n[White \"A, B\"]\n\n1. e4 e5 *\n\n\
         [Variant \"Crazyhouse\"]\n[White \"A, B\"]\n\n1. e4 e5 *\n\n\
         [White \"C, D\"]\n\n1. e4 Ke9 *\n\n",
    )
    .unwrap();
    let state = case.app.state::<AppState>();
    let handle =
        crate::workspace_commands::issue_pgn_workspace_blocking(&state.pgn_path_authority, path)
            .expect("PGN grant")
            .handle;
    let summary = case.import(handle, None).expect("import");
    // The last game is kept up to its illegal move, so it is not missing.
    assert_eq!(summary.skipped_games, 2);
    assert_eq!(case.game_count(), 1);
}

#[test]
fn mixed_case_extensions_and_a_non_ascii_name_import() {
    let case = Case::new();
    let headers = sample().write(&case.sources, "Weiß_Königsgambit", |extension| {
        if extension == "cbh" || extension == "cbp" {
            extension.to_ascii_uppercase()
        } else {
            extension.to_owned()
        }
    });
    case.import(case.grant(&headers), None).expect("import");
    assert_eq!(case.game_count(), 2);
}

#[test]
fn a_missing_mandatory_file_is_the_typed_error() {
    let case = Case::new();
    let headers = sample().write(&case.sources, "Repertoire", str::to_owned);
    std::fs::remove_file(case.sources.join("Repertoire.cbp")).expect("remove players");
    let result = case.import(case.grant(&headers), None);
    assert!(
        matches!(
            result,
            Err(Error::DatabaseImport(DatabaseImportFailure::MissingFile))
        ),
        "{result:?}"
    );
    assert!(case.staging_folders().is_empty());
}

#[test]
fn a_folder_in_place_of_a_member_is_refused() {
    let case = Case::new();
    let headers = sample().write(&case.sources, "Repertoire", str::to_owned);
    std::fs::remove_file(case.sources.join("Repertoire.cba")).expect("remove annotations");
    std::fs::create_dir(case.sources.join("Repertoire.cba")).expect("folder");
    let result = case.import(case.grant(&headers), None);
    assert!(
        matches!(
            result,
            Err(Error::DatabaseImport(DatabaseImportFailure::Unreadable))
        ),
        "{result:?}"
    );
    assert!(case.staging_folders().is_empty());
}

#[cfg(unix)]
#[test]
fn a_symlinked_or_fifo_member_is_refused() {
    for replace in ["symlink", "fifo"] {
        let case = Case::new();
        let headers = sample().write(&case.sources, "Repertoire", str::to_owned);
        let member = case.sources.join("Repertoire.cbp");
        let real = std::fs::read(&member).expect("read players");
        std::fs::remove_file(&member).expect("remove players");
        if replace == "symlink" {
            let elsewhere = case.root.join("elsewhere.cbp");
            std::fs::write(&elsewhere, real).expect("players elsewhere");
            std::os::unix::fs::symlink(&elsewhere, &member).expect("symlink");
        } else {
            // `rustix::fs::mknodat` is not built on Apple targets; `mkfifo` exists on every Unix.
            let status = std::process::Command::new("mkfifo")
                .arg(&member)
                .status()
                .expect("run mkfifo");
            assert!(status.success(), "mkfifo failed with {status}");
        }
        let result = case.import(case.grant(&headers), None);
        assert!(
            matches!(
                result,
                Err(Error::DatabaseImport(DatabaseImportFailure::Unreadable))
            ),
            "{replace}: {result:?}"
        );
    }
}

#[test]
fn a_set_whose_games_all_fail_is_the_typed_error() {
    let case = Case::new();
    let mut database = sample();
    database.records.retain(|record| record.moves_past_end);
    let headers = database.write(&case.sources, "Broken", str::to_owned);
    let result = case.import(case.grant(&headers), None);
    assert!(
        matches!(
            result,
            Err(Error::DatabaseImport(DatabaseImportFailure::NoGames))
        ),
        "{result:?}"
    );
    assert!(case.staging_folders().is_empty());
}

#[test]
fn an_archive_imports_its_database_and_stages_no_media() {
    let case = Case::new();
    let mut members = fixture::members(&sample(), "Archive");
    members.push(("Archive.bmp\\0.bmp".into(), b"picture".to_vec()));
    // A SCID index beside the set is no second database of a ChessBase archive.
    members.push(("Other.si4".into(), b"index".to_vec()));
    let path = case.sources.join("Archive.cbv");
    std::fs::write(&path, fixture::archive(&members)).expect("archive");

    let handle = case.grant(&path);
    let state = case.app.state::<AppState>();
    let source = state
        .pgn_path_authority
        .with_mut(|authority| {
            authority
                .resolve(handle.path_ref(), PathOperation::ReadDatabaseSet, &[])?
                .into_database_set_source()
        })
        .expect("authority")
        .expect("resolve");
    let staged = staging::stage_archive(
        source,
        false,
        None,
        &case.staging_root(),
        &CancellationToken::new(),
    )
    .expect("stage");
    let mut names: Vec<String> = std::fs::read_dir(case.root.join(staged.folder_leaf()))
        .expect("list staging folder")
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    assert_eq!(
        names,
        ["db.cba", "db.cbc", "db.cbg", "db.cbh", "db.cbp", "db.cbs", "db.cbt"],
        "only the database's members, under the fixed stem; the archive copy is gone"
    );
    drop(staged);
    assert!(case.staging_folders().is_empty());

    let summary = case.import(case.grant(&path), None).expect("import");
    assert_eq!(case.game_count(), 2);
    assert_eq!(
        summary.skipped_games, 2,
        "an archive reports its unreadable games too"
    );
}

#[test]
fn an_archive_with_an_escaping_member_name_is_refused_whole() {
    let case = Case::new();
    let mut members = fixture::members(&sample(), "Archive");
    members.push(("../Escape.cbh".into(), b"not a database".to_vec()));
    let path = case.sources.join("Escape.cbv");
    std::fs::write(&path, fixture::archive(&members)).expect("archive");

    let error = case
        .import(case.grant(&path), None)
        .expect_err("an unsafe member name refuses the archive");
    assert!(
        matches!(
            error,
            Error::DatabaseImport(DatabaseImportFailure::Unreadable)
        ),
        "{error:?}"
    );
    assert!(!case
        .sources
        .parent()
        .expect("parent")
        .join("Escape.cbh")
        .exists());
    assert!(case.staging_folders().is_empty());
}

#[test]
fn archive_members_that_break_the_set_are_typed_errors() {
    let case = Case::new();
    let expect_failure = |name: &str, archive: Vec<u8>, failure: DatabaseImportFailure| {
        let path = case.sources.join(name);
        std::fs::write(&path, archive).expect("archive");
        let result = case.import(case.grant(&path), None);
        assert!(
            matches!(&result, Err(Error::DatabaseImport(found)) if *found == failure),
            "{name}: {result:?}"
        );
    };

    let mut missing = fixture::members(&sample(), "Archive");
    missing.retain(|(name, _)| !name.ends_with(".cbp"));
    expect_failure(
        "Missing.cbv",
        fixture::archive(&missing),
        DatabaseImportFailure::MissingFile,
    );

    let mut twice = fixture::members(&sample(), "Archive");
    let games = twice
        .iter()
        .find(|(name, _)| name.ends_with(".cbg"))
        .expect("games member")
        .1
        .clone();
    twice.push(("ARCHIVE.CBG".into(), games));
    expect_failure(
        "Twice.cbv",
        fixture::archive(&twice),
        DatabaseImportFailure::Unreadable,
    );

    let members = fixture::members(&sample(), "Archive");
    let index = members
        .iter()
        .position(|(name, _)| name.ends_with(".cbg"))
        .expect("games member");
    let mut oversized = fixture::archive(&members);
    fixture::declare_member_size(&mut oversized, index, 3 * 1024 * 1024 * 1024);
    expect_failure(
        "Oversized.cbv",
        oversized,
        DatabaseImportFailure::MemberTooLarge,
    );
    assert!(case.staging_folders().is_empty());
}

#[test]
fn an_archive_whose_names_differ_in_case_imports() {
    let case = Case::new();
    let members: Vec<(String, Vec<u8>)> = fixture::members(&sample(), "Archive")
        .into_iter()
        .map(|(name, bytes)| {
            if name.ends_with(".cbh") {
                (name, bytes)
            } else {
                (name.to_ascii_uppercase(), bytes)
            }
        })
        .collect();
    let path = case.sources.join("Mixed.cbv");
    std::fs::write(&path, fixture::archive(&members)).expect("archive");
    case.import(case.grant(&path), None).expect("import");
    assert_eq!(case.game_count(), 2);
}

#[test]
fn a_cancelled_staging_leaves_no_folder() {
    let case = Case::new();
    let headers = sample().write(&case.sources, "Repertoire", str::to_owned);
    let handle = case.grant(&headers);
    let state = case.app.state::<AppState>();
    let source = state
        .pgn_path_authority
        .with_mut(|authority| {
            authority
                .resolve(handle.path_ref(), PathOperation::ReadDatabaseSet, &[])?
                .into_database_set_source()
        })
        .expect("authority")
        .expect("resolve");
    let cancelled = CancellationToken::new();
    cancelled.cancel();
    let result = staging::stage_database(
        source,
        staging::DatabaseSet::ChessBaseClassic,
        &case.staging_root(),
        &cancelled,
    );
    assert!(
        matches!(result, Err(Error::Cancellation)),
        "{:?}",
        result.err()
    );
    assert!(case.staging_folders().is_empty());
}

#[test]
fn a_protected_archive_needs_its_password() {
    let case = Case::new();
    let members = fixture::members(&sample(), "Locked");
    let path = case.sources.join("Locked.cbz");
    std::fs::write(&path, fixture::protected_archive(&members, "secret")).expect("archive");
    for (password, expected) in [
        (None, Some(DatabaseImportFailure::PasswordRequired)),
        (Some("wrong"), Some(DatabaseImportFailure::WrongPassword)),
        (Some("secret"), None),
    ] {
        let result = case.import(case.grant(&path), password);
        match expected {
            Some(failure) => assert!(
                matches!(result, Err(Error::DatabaseImport(found)) if found == failure),
                "{password:?}: {result:?}"
            ),
            None => {
                result.expect("import with the right password");
            }
        }
        assert!(case.staging_folders().is_empty());
    }
    assert_eq!(case.game_count(), 2);
}

#[test]
fn an_archive_without_exactly_one_database_is_refused() {
    let case = Case::new();
    let database = sample();
    let none = vec![("Notes.txt".to_owned(), b"text".to_vec())];
    let mut two = fixture::members(&database, "One");
    two.extend(fixture::members(&database, "Two"));
    for (name, members, expected) in [
        ("none.cbv", none, DatabaseImportFailure::NoDatabase),
        ("two.cbv", two, DatabaseImportFailure::SeveralDatabases),
    ] {
        let path = case.sources.join(name);
        std::fs::write(&path, fixture::archive(&members)).expect("archive");
        let result = case.import(case.grant(&path), None);
        assert!(
            matches!(result, Err(Error::DatabaseImport(found)) if found == expected),
            "{name}: {result:?}"
        );
    }
    assert!(case.staging_folders().is_empty());
}

#[test]
fn the_import_passes_with_linked_collections_installed() {
    let case = Case::new();
    let state = case.app.state::<AppState>();
    let collections = crate::infra::path_authority::ensure_app_owned_default_dir(
        &crate::infra::path_authority::AppDataDir::for_test(&case.sources.join("app")),
        crate::infra::path_authority::AppOwnedDefaultRoot::Collections,
    )
    .expect("collections root");
    state
        .pgn_path_authority
        .install_collections(crate::db::linked_collections::CollectionService::open(
            collections,
            Arc::clone(&state.workspace_mutation),
            Arc::clone(&state.database_repository),
            Arc::clone(&state.search_cache),
            state.pgn_repository.clone(),
        ))
        .expect("install collections");
    let headers = sample().write(&case.sources, "Repertoire", str::to_owned);
    case.import(case.grant(&headers), None).expect("import");
    assert_eq!(case.game_count(), 2);
}

#[test]
fn the_root_sweep_removes_leftovers_and_keeps_live_folders() {
    let case = Case::new();
    let leftover = case.root.join(format!(
        "{}-{}",
        staging::STAGING_PREFIX,
        uuid::Uuid::new_v4()
    ));
    std::fs::create_dir(&leftover).expect("leftover");
    std::fs::write(leftover.join("db.cbh"), b"old").expect("leftover member");
    let former = case
        .root
        .join(format!(".chessbase-import-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&former).expect("former leftover");
    let unrelated = case.root.join(".chessbase-import-notes");
    std::fs::create_dir(&unrelated).expect("unrelated");

    let headers = sample().write(&case.sources, "Repertoire", str::to_owned);
    let handle = case.grant(&headers);
    let state = case.app.state::<AppState>();
    let source = state
        .pgn_path_authority
        .with_mut(|authority| {
            authority
                .resolve(handle.path_ref(), PathOperation::ReadDatabaseSet, &[])?
                .into_database_set_source()
        })
        .expect("authority")
        .expect("resolve");
    let live = staging::stage_database(
        source,
        staging::DatabaseSet::ChessBaseClassic,
        &case.staging_root(),
        &CancellationToken::new(),
    )
    .expect("stage");

    let root = case.staging_root();
    assert_eq!(
        crate::infra::staging_folders::sweep_leftovers(
            "database",
            &root.directory,
            &staging::SWEPT_PREFIXES,
            64,
            &CancellationToken::new()
        ),
        2
    );
    assert!(!leftover.exists(), "a crashed import's folder is removed");
    assert!(
        !former.exists(),
        "a folder under the prefix before SCID import is removed too"
    );
    assert!(
        case.root.join(live.folder_leaf()).exists(),
        "a running import's folder stays"
    );
    assert!(unrelated.exists(), "only staging folder names are swept");
    let leaf = live.folder_leaf();
    drop(live);
    assert!(!case.root.join(leaf).exists());
}

#[test]
fn a_pgn_grant_and_a_chessbase_grant_do_not_stand_in_for_each_other() {
    let case = Case::new();
    let headers = sample().write(&case.sources, "Repertoire", str::to_owned);
    let pgn = case.sources.join("games.pgn");
    std::fs::write(&pgn, "[Event \"A\"]\n\n1. e4 *\n").expect("pgn");
    let state = case.app.state::<AppState>();
    let pgn_handle =
        crate::workspace_commands::issue_pgn_workspace_blocking(&state.pgn_path_authority, pgn)
            .expect("PGN grant")
            .handle;
    let chessbase = case.grant(&headers);
    state
        .pgn_path_authority
        .with_mut(|authority| {
            assert!(authority
                .resolve(pgn_handle.path_ref(), PathOperation::ReadDatabaseSet, &[])
                .is_err());
            assert!(authority
                .resolve(chessbase.path_ref(), PathOperation::ReadPgn, &[])
                .is_err());
            assert!(authority
                .database_set_grant_name(pgn_handle.path_ref())
                .is_none());
            assert_eq!(
                authority
                    .database_set_grant_name(chessbase.path_ref())
                    .as_deref(),
                Some("Repertoire.cbh")
            );
        })
        .expect("authority");
}

#[test]
fn the_import_picker_grants_readable_formats_and_refuses_the_rest() {
    let case = Case::new();
    let state = case.app.state::<AppState>();
    let headers = sample().write(&case.sources, "Repertoire", str::to_owned);
    let granted = crate::workspace_commands::issue_import_workspace_blocking(
        &state.pgn_path_authority,
        headers,
    )
    .expect("grant");
    assert_eq!(granted.display_name, "Repertoire.cbh");
    for name in ["Club.si4", "Club.SI5"] {
        let path = case.sources.join(name);
        std::fs::write(&path, b"index").expect("SCID index");
        let granted = crate::workspace_commands::issue_import_workspace_blocking(
            &state.pgn_path_authority,
            path,
        )
        .expect("a SCID index is granted for an import");
        assert_eq!(
            state
                .pgn_path_authority
                .with_mut(|authority| authority.database_set_grant_name(granted.handle.path_ref()))
                .expect("authority")
                .as_deref(),
            Some(name),
            "a database set grant, not a PGN grant"
        );
    }
    for name in ["games.cbone", "games.CBF"] {
        let path = case.sources.join(name);
        std::fs::write(&path, b"x").expect("file");
        assert!(matches!(
            crate::workspace_commands::issue_import_workspace_blocking(
                &state.pgn_path_authority,
                path
            ),
            Err(Error::ChessBaseDatabase)
        ));
    }
    let pgn = case.sources.join("games.pgn");
    std::fs::write(&pgn, "*").expect("pgn");
    let granted =
        crate::workspace_commands::issue_import_workspace_blocking(&state.pgn_path_authority, pgn)
            .expect("a PGN file is granted as before");
    assert!(state
        .pgn_path_authority
        .with_mut(|authority| authority.database_set_grant_name(granted.handle.path_ref()))
        .expect("authority")
        .is_none());
}

#[test]
fn every_failure_reaches_the_renderer_as_its_marker_and_a_fixed_message() {
    for failure in [
        DatabaseImportFailure::Unreadable,
        DatabaseImportFailure::MissingFile,
        DatabaseImportFailure::PasswordRequired,
        DatabaseImportFailure::WrongPassword,
        DatabaseImportFailure::NoDatabase,
        DatabaseImportFailure::SeveralDatabases,
        DatabaseImportFailure::MemberTooLarge,
        DatabaseImportFailure::NoGames,
    ] {
        let payload = Error::DatabaseImport(failure).renderer_payload();
        assert_eq!(payload.database_import, Some(failure));
        assert_eq!(payload.message, failure.message());
        assert!(
            !payload.message.contains(['/', '\\']),
            "{}",
            payload.message
        );
        let shared = Error::Shared(Arc::new(Error::DatabaseImport(failure))).renderer_payload();
        assert_eq!(shared.database_import, Some(failure));
    }
    assert!(Error::ChessBaseDatabase
        .renderer_payload()
        .database_import
        .is_none());
}

/// The real-data proof of the plan: `CHESSBASE_REAL_DATABASES` names ChessBase files (`.cbh`,
/// `.cbv`, …) separated by the platform's path separator; each is imported into a fresh database.
#[test]
#[ignore = "needs local ChessBase databases; run with --ignored chessbase_real_data"]
fn chessbase_real_data() {
    let Some(paths) = std::env::var_os("CHESSBASE_REAL_DATABASES") else {
        panic!("set CHESSBASE_REAL_DATABASES");
    };
    for path in std::env::split_paths(&paths) {
        let case = Case::new();
        let started = std::time::Instant::now();
        case.import(case.grant(&path), None).expect("import");
        let games = case.game_count();
        println!(
            "{}: {games} games in {:.1} s",
            path.display(),
            started.elapsed().as_secs_f64()
        );
        // Decodes every stored game it reads, but prints no content: these are the user's files.
        let annotated = case
            .games()
            .iter()
            .filter(|game| game.4.contains('{'))
            .count();
        println!("{annotated} of the first 200 carry comments or drawings");
        assert!(games > 0);
        assert!(case.staging_folders().is_empty());
    }
}

#[test]
fn the_progress_event_carries_the_preparing_phase() {
    let frame = ConvertProgress {
        id: "id".into(),
        imported_games: 0,
        elapsed_ms: 0,
        source_file_name: None,
        phase: Some(crate::progress::WorkPhase::Preparing),
        cleaned_steps: None,
        cleanup_steps: None,
    };
    let json = serde_json::to_value(&frame).expect("serialize");
    assert_eq!(json["phase"], "preparing");
}
