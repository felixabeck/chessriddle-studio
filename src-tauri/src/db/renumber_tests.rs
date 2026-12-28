//! Selection export, copy and renumber of an ordinary database (feedback sheet rows 32 and 41).

use super::*;

fn photo_id(ch: char) -> String {
    std::iter::repeat_n(ch, crate::db::scoresheet_photo_tag::PHOTO_ID_HEX_LEN).collect()
}

fn game_pgn(white: &str, date: &str, photos: Option<&str>) -> String {
    let mut pgn = format!(
        "[Event \"Club\"]\n[Site \"Berlin\"]\n[Date \"{date}\"]\n[Round \"1\"]\n[White \"{white}\"]\n[Black \"Opponent\"]\n[Result \"*\"]\n"
    );
    if let Some(photos) = photos {
        pgn.push_str(&format!("[ScoresheetPhotos \"{photos}\"]\n"));
    }
    pgn.push_str("\n1. e4 e5 *\n");
    pgn
}

struct Case {
    dir: tempfile::TempDir,
    app: tauri::AppHandle<tauri::test::MockRuntime>,
    handle: DatabaseHandle,
}

impl Case {
    fn empty() -> Self {
        let (dir, app, handle, _path) = blocking_database_case();
        Case { dir, app, handle }
    }

    /// A database whose game numbers follow the insertion order and whose dates run backwards,
    /// so a date sort reverses it.
    fn new(games: usize) -> Self {
        let case = Self::empty();
        for index in 0..games {
            case.insert(&format!("White {index:04}"), &date_for(games - index), None);
        }
        case
    }

    /// The games of [`Case::new`] imported in one transaction, for a case too large to commit game
    /// by game: 1,200 commits took up to five minutes on Windows.
    fn imported(games: usize) -> Self {
        let case = Self::empty();
        let pgn: String = (0..games)
            .map(|index| {
                let white = format!("White {index:04}");
                game_pgn(&white, &date_for(games - index), None) + "\n"
            })
            .collect();
        case.with_db(|db| {
            db.transaction::<_, Error, _>(|db| {
                let mut importer = Importer::new(None);
                for game in BufferedReader::new(pgn.as_bytes()).into_iter(&mut importer) {
                    game?.expect("a complete game").insert_to_db(db)?;
                }
                Ok(())
            })
            .unwrap();
        });
        case
    }

    fn state(&self) -> tauri::State<'_, AppState> {
        self.app.state::<AppState>()
    }

    fn insert(&self, white: &str, date: &str, photos: Option<&str>) -> InsertedDbGame {
        let state = self.state();
        insert_db_game_from_reader(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            self.handle.clone(),
            game_pgn(white, date, photos).as_bytes(),
            &CancellationToken::new(),
        )
        .unwrap()
    }

    fn with_db<T>(&self, work: impl FnOnce(&mut SqliteConnection) -> T) -> T {
        let state = self.state();
        let target = resolve_database(
            &state.pgn_path_authority,
            &self.handle,
            PathOperation::DatabaseRead,
        )
        .unwrap();
        let mut db = state.database_repository.connection(&target, None).unwrap();
        work(&mut db)
    }

    /// `(ID, White)` of every game in game-number order.
    fn games(&self) -> Vec<(i32, String)> {
        self.with_db(|db| {
            sql_query(
                "SELECT Games.ID AS id, Players.Name AS name FROM Games
                 JOIN Players ON Players.ID = Games.WhiteID ORDER BY Games.ID",
            )
            .load::<IdName>(db)
            .unwrap()
            .into_iter()
            .map(|row| (row.id, row.name))
            .collect()
        })
    }

    fn renumber(
        &self,
        sort: GameSort,
        direction: SortDirection,
        tracked: Vec<TrackedGame>,
    ) -> Result<RenumberResult, Error> {
        let state = self.state();
        renumber_games_blocking(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            self.handle.clone(),
            GameOrder { sort, direction },
            tracked,
            &CancellationToken::new(),
        )
    }

    fn export(&self, selection: GameSelection) -> Result<String, Error> {
        let path = self.dir.path().join("selection.pgn");
        std::fs::write(&path, "").unwrap();
        let destination = grant_pgn_file(
            &self.app,
            &path,
            "selection.pgn",
            vec![PathOperation::WritePgn],
        );
        let state = self.state();
        export_to_pgn_blocking(
            &state.pgn_path_authority,
            &state.database_repository,
            self.handle.clone(),
            destination,
            Some(selection.into_query()?),
            &CancellationToken::new(),
        )?;
        Ok(std::fs::read_to_string(path).unwrap())
    }
}

#[derive(QueryableByName)]
struct IdName {
    #[diesel(sql_type = diesel::sql_types::Integer)]
    id: i32,
    #[diesel(sql_type = diesel::sql_types::Text)]
    name: String,
}

/// A distinct date per index: index 1 is the earliest.
fn date_for(index: usize) -> String {
    let day = index % 28 + 1;
    let month = (index / 28) % 12 + 1;
    let year = 2000 + index / (28 * 12);
    format!("{year}.{month:02}.{day:02}")
}

fn sorted_by(sort: GameSort, direction: SortDirection) -> GameListQuery {
    GameListQuery {
        options: Some(QueryOptions {
            skip_count: true,
            page: Some(1),
            page_size: Some(25),
            sort,
            direction,
        }),
        ..GameListQuery::default()
    }
}

/// The White names in the order the PGN text lists them.
fn exported_whites(pgn: &str) -> Vec<String> {
    pgn.lines()
        .filter_map(|line| line.strip_prefix("[White \""))
        .map(|rest| rest.trim_end_matches("\"]").to_owned())
        .collect()
}

#[test]
fn a_selection_is_exported_in_list_order_across_batches() {
    let case = Case::imported(1_200);
    let pgn = case
        .export(GameSelection {
            query: sorted_by(GameSort::Date, SortDirection::Asc),
            games: SelectedGames::All { except: vec![1] },
        })
        .unwrap();
    let whites = exported_whites(&pgn);
    // Date ascending reverses insertion order; game 1 (White 0000, the latest date) is left out.
    let expected: Vec<String> = (1..1_200)
        .rev()
        .map(|index| format!("White {index:04}"))
        .collect();
    assert_eq!(whites, expected);
}

#[test]
fn an_explicit_selection_keeps_list_order_and_photos() {
    let case = Case::new(3);
    let photo = photo_id('a');
    let with_photo = case.insert("Photo", "1999.01.01", Some(&photo));
    let pgn = case
        .export(GameSelection {
            query: sorted_by(GameSort::Date, SortDirection::Asc),
            games: SelectedGames::Only {
                ids: vec![1, with_photo.id, 3],
            },
        })
        .unwrap();
    assert_eq!(exported_whites(&pgn), ["Photo", "White 0002", "White 0000"]);
    assert!(pgn.contains(&format!("[ScoresheetPhotos \"{photo}\"]")));
}

#[test]
fn an_empty_or_oversized_selection_is_refused() {
    let case = Case::new(2);
    let empty = case.export(GameSelection {
        query: sorted_by(GameSort::Id, SortDirection::Asc),
        games: SelectedGames::Only { ids: vec![99] },
    });
    assert!(
        matches!(&empty, Err(Error::InvalidInput(message)) if message == NO_GAMES_SELECTED),
        "{empty:?}"
    );
    let oversized = GameSelection {
        query: sorted_by(GameSort::Id, SortDirection::Asc),
        games: SelectedGames::Only {
            ids: (0..=MAX_SELECTION_IDS as i32).collect(),
        },
    }
    .into_query();
    assert!(matches!(oversized, Err(Error::ResourceLimit(_))));
}

#[test]
fn renumber_gives_numbers_in_the_chosen_order_and_keeps_what_belongs_to_each_game() {
    let case = Case::new(4);
    let photo = photo_id('b');
    case.with_db(|db| {
        upsert_scoresheet_photos(db, 2, &photo).unwrap();
    });
    let counts_before: Vec<(i32, i32)> = case.with_db(|db| {
        players::table
            .select((players::id, players::game_count))
            .order(players::id)
            .load(db)
            .unwrap()
    });

    let result = case
        .renumber(GameSort::Date, SortDirection::Asc, vec![])
        .unwrap();

    assert_eq!(result.games, 4);
    assert_eq!(
        case.games(),
        [
            (1, "White 0003".to_owned()),
            (2, "White 0002".to_owned()),
            (3, "White 0001".to_owned()),
            (4, "White 0000".to_owned()),
        ]
    );
    // Game 2 (White 0001) became game 3, and its photos went with it.
    case.with_db(|db| {
        assert_eq!(
            load_game_scoresheet_photos(db, 3).unwrap(),
            Some(photo.clone())
        );
        assert_eq!(load_game_scoresheet_photos(db, 2).unwrap(), None);
        let counts_after: Vec<(i32, i32)> = players::table
            .select((players::id, players::game_count))
            .order(players::id)
            .load(db)
            .unwrap();
        assert_eq!(counts_after, counts_before);
        assert_eq!(super::renumber::game_numbering(db).unwrap(), 1);
    });
    // The next game added takes the number after the last.
    assert_eq!(case.insert("Next", "2030.01.01", None).id, 5);
}

#[test]
fn renumber_closes_gaps_and_ignores_the_list_filters() {
    let case = Case::new(5);
    case.with_db(|db| {
        db.batch_execute("DELETE FROM Games WHERE ID IN (2, 4)")
            .unwrap();
    });
    case.renumber(GameSort::Id, SortDirection::Asc, vec![])
        .unwrap();
    assert_eq!(
        case.games(),
        [
            (1, "White 0000".to_owned()),
            (2, "White 0002".to_owned()),
            (3, "White 0004".to_owned()),
        ]
    );
}

#[test]
fn renumber_refuses_when_a_game_is_missing_from_the_list() {
    let case = Case::new(3);
    // A game whose event row is gone (written with foreign keys off) is not in the game list.
    case.with_db(|db| {
        db.batch_execute(
            "PRAGMA foreign_keys = OFF;
             INSERT INTO Events (Name) VALUES ('Orphaned');
             UPDATE Games SET EventID = last_insert_rowid() WHERE ID = 2;
             DELETE FROM Events WHERE Name = 'Orphaned';
             PRAGMA foreign_keys = ON;",
        )
        .unwrap();
    });
    let before = case.games();
    let refused = case.renumber(GameSort::Date, SortDirection::Asc, vec![]);
    assert!(matches!(refused, Err(Error::Conflict(_))), "{refused:?}");
    assert_eq!(case.games(), before);
    let stored = case.with_db(|db| games::table.count().get_result::<i64>(db).unwrap());
    assert_eq!(stored, 3);
}

#[test]
fn renumber_returns_new_numbers_and_new_stamps_only_for_current_stamps() {
    let case = Case::new(3);
    let state = case.state();
    let current = case.with_db(|db| {
        let row = games::table.find(1).first::<Game>(db).unwrap();
        game_row_stamp_with_photos(&row, None)
    });
    let result = case
        .renumber(
            GameSort::Id,
            SortDirection::Desc,
            vec![
                TrackedGame {
                    id: 1,
                    stamp: Some(current),
                },
                TrackedGame {
                    id: 2,
                    stamp: Some("stale".into()),
                },
                TrackedGame { id: 9, stamp: None },
            ],
        )
        .unwrap();
    assert_eq!(result.renumbered.len(), 2);
    let first = &result.renumbered[0];
    assert_eq!((first.old, first.new), (1, 3));
    let second = &result.renumbered[1];
    assert_eq!(
        (second.old, second.new, second.stamp.as_deref()),
        (2, 2, None)
    );
    // The returned stamp is the one a save of game 1 (now game 3) must present.
    write_db_game_blocking(
        &state.pgn_path_authority,
        &state.database_repository,
        &state.search_cache,
        case.handle.clone(),
        3,
        game_pgn("White 0000", &date_for(3), None),
        first.stamp.clone().unwrap(),
        &CancellationToken::new(),
    )
    .unwrap();
}

#[test]
fn a_rating_fill_read_before_a_renumber_is_refused() {
    let case = Case::new(2);
    case.renumber(GameSort::Id, SortDirection::Desc, vec![])
        .unwrap();
    let state = case.state();
    let refused = fill_player_elos_blocking(
        &state.pgn_path_authority,
        &state.database_repository,
        &state.search_cache,
        case.handle.clone(),
        1,
        "0",
        vec![EloFill {
            game_id: 1,
            side: EloSide::White,
            expected: None,
            elo: 2000,
        }],
        &CancellationToken::new(),
    );
    assert!(matches!(refused, Err(Error::StaleGame)), "{refused:?}");
}

#[test]
fn a_failed_renumber_changes_nothing() {
    let case = Case::new(3);
    let before = case.games();
    // A failure after the renumber, inside its transaction, rolls all of it back.
    let refused = case.with_db(|db| {
        db.transaction::<_, Error, _>(|db| {
            let state = case.state();
            renumber_in_transaction(
                db,
                &state.pgn_path_authority,
                &case.handle,
                GameOrder {
                    sort: GameSort::Id,
                    direction: SortDirection::Desc,
                },
                &[],
                &CancellationToken::new(),
            )?;
            Err::<(), _>(Error::Conflict(
                "injected failure after the renumber".into(),
            ))
        })
    });
    assert!(matches!(refused, Err(Error::Conflict(_))));
    assert_eq!(case.games(), before);
}

#[test]
fn copy_adds_the_selection_to_another_database_in_list_order() {
    let source = Case::new(3);
    tauri_specta::Builder::<tauri::test::MockRuntime>::new()
        .events(tauri_specta::collect_events!(ConvertProgress))
        .mount_events(&source.app);
    let state = source.state();
    source.with_db(|db| {
        online_history::mark_online_history(db, online_history::OnlineHistory::Own).unwrap()
    });
    let target_path = source.dir.path().join("target.db3");
    std::fs::write(&target_path, b"").unwrap();
    let target = grant_database(&source.app, &target_path);
    let copied = copy_games_to_database_blocking(
        &state.pgn_path_authority,
        &state.database_repository,
        &state.search_cache,
        source.handle.clone(),
        GameSelection {
            query: sorted_by(GameSort::Date, SortDirection::Asc),
            games: SelectedGames::Only { ids: vec![1, 2] },
        }
        .into_query()
        .unwrap(),
        target.clone(),
        source.app.clone(),
        "copy".into(),
        &CancellationToken::new(),
    )
    .unwrap();
    assert_eq!(copied, 2);
    assert_eq!(
        online_history::stored_for_test(&target_path),
        None,
        "copied games are the user's own database"
    );
    let target_case = Case {
        dir: tempfile::tempdir().unwrap(),
        app: source.app.clone(),
        handle: target,
    };
    assert_eq!(
        target_case.games(),
        [(1, "White 0001".to_owned()), (2, "White 0000".to_owned())]
    );

    let into_itself = copy_games_to_database_blocking(
        &state.pgn_path_authority,
        &state.database_repository,
        &state.search_cache,
        source.handle.clone(),
        GameSelection {
            query: sorted_by(GameSort::Id, SortDirection::Asc),
            games: SelectedGames::All { except: vec![] },
        }
        .into_query()
        .unwrap(),
        source.handle.clone(),
        source.app.clone(),
        "copy".into(),
        &CancellationToken::new(),
    );
    assert!(matches!(into_itself, Err(Error::InvalidInput(_))));
}

#[test]
fn renumber_saves_a_version_even_right_after_an_edit_saved_one() {
    use crate::infra::path_authority::{
        ensure_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot,
    };
    let case = Case::new(2);
    let state = case.state();
    let store = std::sync::Arc::new(crate::version_history::store::VersionStore::open(
        ensure_app_owned_default_dir(
            &AppDataDir::for_test(case.dir.path()),
            AppOwnedDefaultRoot::VersionHistory,
        )
        .unwrap(),
    ));
    state
        .database_repository
        .initialize_version_history(std::sync::Arc::clone(&store));
    let key = state
        .pgn_path_authority
        .with_mut(|authority| authority.practice_storage_key(case.handle.path_ref()))
        .unwrap()
        .unwrap();
    store.set_database_enabled(&key, true).unwrap();
    case.insert("Edited", "2020.01.01", None);
    assert_eq!(store.list(&key).unwrap().len(), 1);
    // Inside the edit's throttle window, the renumber still saves the database before it.
    case.renumber(GameSort::Date, SortDirection::Asc, vec![])
        .unwrap();
    let versions = store.list(&key).unwrap();
    assert_eq!(versions.len(), 2);
    assert!(versions.iter().any(|version| version.game_count == 3));
}

#[test]
fn renumber_moves_the_account_link_of_each_game_with_it() {
    let case = Case::new(3);
    case.with_db(|db| {
        db.batch_execute(
            "CREATE TABLE AccountProviderGames (
                 Provider TEXT NOT NULL,
                 ProviderGameID TEXT NOT NULL,
                 GameID INTEGER NOT NULL UNIQUE REFERENCES Games(ID) ON DELETE CASCADE,
                 PRIMARY KEY (Provider, ProviderGameID)
             );
             INSERT INTO AccountProviderGames VALUES ('lichess', 'abc', 1);",
        )
        .unwrap();
    });
    case.renumber(GameSort::Id, SortDirection::Desc, vec![])
        .unwrap();
    let linked: i32 = case.with_db(|db| {
        sql_query("SELECT GameID AS id, ProviderGameID AS name FROM AccountProviderGames")
            .get_result::<IdName>(db)
            .unwrap()
            .id
    });
    // Game 1 (White 0000) is game 3 now, and its account link points there.
    assert_eq!(linked, 3);
    assert_eq!(case.games()[2], (3, "White 0000".to_owned()));
}

#[test]
fn a_rating_read_after_a_renumber_carries_the_new_numbering_and_its_fill_applies() {
    let case = Case::new(2);
    case.renumber(GameSort::Id, SortDirection::Desc, vec![])
        .unwrap();
    let state = case.state();
    let player = case.with_db(|db| {
        players::table
            .filter(players::name.eq("White 0000"))
            .select(players::id)
            .first::<i32>(db)
            .unwrap()
    });
    let page = get_player_elo_games_blocking(
        &state.pgn_path_authority,
        &state.database_repository,
        case.handle.clone(),
        player,
        EloGameScope::All,
        None,
        &CancellationToken::new(),
    )
    .unwrap();
    assert_eq!(page.numbering, "1");
    fill_player_elos_blocking(
        &state.pgn_path_authority,
        &state.database_repository,
        &state.search_cache,
        case.handle.clone(),
        player,
        &page.numbering,
        vec![EloFill {
            game_id: 2,
            side: EloSide::White,
            expected: None,
            elo: 2000,
        }],
        &CancellationToken::new(),
    )
    .unwrap();
}

#[test]
fn renumber_keeps_the_games_indexes_and_triggers() {
    let case = Case::new(3);
    let schema = |case: &Case| -> Vec<(String, String)> {
        case.with_db(|db| {
            sql_query(
                "SELECT name AS name, sql AS sql FROM sqlite_master
                 WHERE tbl_name = 'Games' AND type IN ('index', 'trigger') ORDER BY name",
            )
            .load::<NameSql>(db)
            .unwrap()
            .into_iter()
            .map(|row| (row.name, row.sql))
            .collect()
        })
    };
    let before = schema(&case);
    assert!(before
        .iter()
        .any(|(name, _)| name == "player_game_count_delete"));
    case.renumber(GameSort::Id, SortDirection::Desc, vec![])
        .unwrap();
    assert_eq!(schema(&case), before);
    // The count triggers still run: deleting a game lowers its player's count.
    let count_of = |case: &Case| -> i32 {
        case.with_db(|db| {
            players::table
                .filter(players::name.eq("White 0000"))
                .select(players::game_count)
                .first(db)
                .unwrap()
        })
    };
    assert_eq!(count_of(&case), 1);
    case.with_db(|db| {
        db.batch_execute("DELETE FROM Games WHERE ID = 3").unwrap();
    });
    assert_eq!(count_of(&case), 0);
}

#[derive(QueryableByName)]
struct NameSql {
    #[diesel(sql_type = diesel::sql_types::Text)]
    name: String,
    #[diesel(sql_type = diesel::sql_types::Text)]
    sql: String,
}

#[test]
fn a_mutation_cancelled_during_a_write_reports_the_cancellation() {
    let case = Case::new(2);
    let before = case.games();
    let state = case.state();
    let target = resolve_database(
        &state.pgn_path_authority,
        &case.handle,
        PathOperation::DatabaseMutate,
    )
    .unwrap();
    let token = CancellationToken::new();
    let result = with_versioned_mutation(
        &state.database_repository,
        &state.search_cache,
        &target,
        &token,
        &state.pgn_path_authority,
        &case.handle,
        MutationVersion::BeforeRewrite,
        |db| {
            db.batch_execute("DELETE FROM Games WHERE ID = 1")?;
            sqlite_cancellation::cancel_on_scoped_callback(token.clone(), 5);
            // A long write the cancellation interrupts: SQLite rolls the transaction back itself.
            sqlite_cancellation::with_sqlite_cancellation(&token, || {
                db.batch_execute(
                    "CREATE TABLE Filler AS WITH RECURSIVE n(i) AS
                     (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 10000000) SELECT i FROM n",
                )
            })
        },
    );
    assert!(matches!(result, Err(Error::Cancellation)), "{result:?}");
    assert_eq!(case.games(), before);
}

#[test]
fn renumber_keeps_pattern_values_and_dirty_entries_with_their_games() {
    let case = Case::new(3);
    // Game 3 holds a marker value; game 1 waits for its pattern fill.
    let marker = crate::db::game_patterns::encode_stored_value(1);
    case.with_db(|db| {
        sql_query("UPDATE Games SET Patterns = ? WHERE ID = 3")
            .bind::<diesel::sql_types::BigInt, _>(marker)
            .execute(db)
            .unwrap();
        db.batch_execute(
            "UPDATE Games SET Patterns = NULL WHERE ID = 1;
             INSERT INTO PatternDirty (GameID) VALUES (1);",
        )
        .unwrap();
    });
    // Dates run backwards, so a date sort reverses the numbers: 1 <-> 3.
    case.renumber(GameSort::Date, SortDirection::Asc, vec![])
        .unwrap();
    assert_eq!(case.games()[0], (1, "White 0002".to_owned()));
    case.with_db(|db| {
        #[derive(QueryableByName)]
        struct Row {
            #[diesel(sql_type = diesel::sql_types::Integer)]
            id: i32,
            #[diesel(sql_type = diesel::sql_types::Nullable<diesel::sql_types::BigInt>)]
            patterns: Option<i64>,
        }
        let rows: Vec<Row> =
            sql_query("SELECT ID AS id, Patterns AS patterns FROM Games ORDER BY ID")
                .load(db)
                .unwrap();
        // The marker followed its game; the dirty game was filled under its new number, so the
        // marker was not overwritten through a stale dirty entry.
        assert_eq!(rows[0].patterns, Some(marker));
        assert_eq!(rows[2].id, 3);
        assert!(crate::db::game_patterns::current_stored_presets(rows[2].patterns).is_some());
        assert_ne!(rows[2].patterns, Some(marker));
        let dirty: i64 = sql_query("SELECT COUNT(*) AS count FROM PatternDirty")
            .get_result::<CountOnly>(db)
            .unwrap()
            .count;
        assert_eq!(dirty, 0);
    });
}

#[derive(QueryableByName)]
struct CountOnly {
    #[diesel(sql_type = diesel::sql_types::BigInt)]
    count: i64,
}

#[test]
fn a_delete_from_a_list_read_before_a_renumber_is_refused() {
    let case = Case::new(3);
    let state = case.state();
    let stamp_of = |id| test_game_stamp(&state, &case.handle, id);
    let delete = |id, stamp: &str| {
        delete_db_game_blocking(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            case.handle.clone(),
            id,
            stamp,
            &CancellationToken::new(),
        )
    };
    let listed = stamp_of(1);
    case.renumber(GameSort::Id, SortDirection::Desc, vec![])
        .unwrap();
    let renumbered = case.games();
    assert_eq!(renumbered[0], (1, "White 0002".to_owned()));

    let refused = delete(1, &listed);
    assert!(matches!(refused, Err(Error::StaleGame)), "{refused:?}");
    assert_eq!(case.games(), renumbered);

    let current = stamp_of(1);
    delete(1, &current).unwrap();
    assert_eq!(case.games(), renumbered[1..]);
    let gone = delete(1, &current);
    assert!(matches!(gone, Err(Error::GameNotFound(_))), "{gone:?}");
}
