pub(crate) use super::fixture::{game, Fixture};
pub(crate) use native_tests::received_provider_batch_with_floor;

#[cfg(test)]
mod native_tests {
    use super::super::{fixture::*, *};
    use crate::file_workspace::{WorkspaceFileContent, WorkspaceMetadata};
    use crate::infra::fs;
    use crate::infra::path_authority::PathClass;
    use std::{
        path::{Path, PathBuf},
        time::Duration,
    };

    #[test]
    fn account_cursor_covers_ongoing_and_unexported_finished_games() {
        use crate::lichess::CoverageHold;
        let present = HashSet::from(["Present1".into()]);
        let hold = CoverageHold {
            id: "Present1".into(),
            created_at_ms: 101,
            ongoing: true,
        };
        assert_eq!(
            account_sync_cursor(
                "lichess",
                Some(50),
                Some(500),
                &present,
                Some(std::slice::from_ref(&hold)),
                None
            ),
            100
        );
        let mut finished = hold.clone();
        finished.ongoing = false;
        assert_eq!(
            account_sync_cursor(
                "lichess",
                Some(50),
                Some(500),
                &present,
                Some(std::slice::from_ref(&finished)),
                None
            ),
            500
        );
        finished.id = "Missing1".into();
        assert_eq!(
            account_sync_cursor(
                "lichess",
                Some(50),
                Some(500),
                &present,
                Some(std::slice::from_ref(&finished)),
                None
            ),
            100
        );
        assert_eq!(
            account_sync_cursor(
                "chesscom",
                Some(50),
                Some(500),
                &present,
                Some(&[hold]),
                None
            ),
            500
        );
        assert_eq!(
            account_sync_cursor("lichess", Some(50), Some(500), &present, None, None),
            50
        );
        assert_eq!(
            account_sync_cursor("lichess", None, Some(500), &present, None, None),
            0
        );
        assert_eq!(
            account_sync_cursor("lichess", Some(500), Some(50), &present, Some(&[]), None),
            500
        );
        assert_eq!(
            account_sync_cursor("lichess", Some(50), None, &present, Some(&[finished]), None),
            50
        );
    }

    #[test]
    fn semantic_fingerprint_normalizes_unicode_names() {
        let account = AccountIdentity {
            provider: "lichess".into(),
            account: "Player".into(),
        };
        let mut game = TempGame {
            white_name: Some("José".into()),
            black_name: Some("Müller".into()),
            date: Some("2026.10.01".into()),
            time: Some("12:00:00".into()),
            ..TempGame::default()
        };
        let expected = semantic_fingerprint(&game, &account);
        for (white, black) in [
            ("José", "Müller"),
            ("Jose\u{301}", "Mu\u{308}ller"),
            ("José", "MÜLLER"),
            ("José", "müller"),
        ] {
            game.white_name = Some(white.into());
            game.black_name = Some(black.into());
            assert_eq!(semantic_fingerprint(&game, &account), expected);
            assert_eq!(
                linked_semantic_fingerprint(&game, &account).unwrap(),
                expected
            );
        }
    }

    #[test]
    fn shared_fingerprint_preserves_complete_identity_and_linked_validation() {
        let account = AccountIdentity {
            provider: "lichess".into(),
            account: "player".into(),
        };
        let mut complete = TempGame {
            white_name: Some("Player".into()),
            black_name: Some("Opponent".into()),
            date: Some("2026.10.01".into()),
            time: Some("12:00:00".into()),
            ..TempGame::default()
        };
        // Golden value from the original complete-game fingerprint field encoding.
        let golden = "9089a005c0d8218b50f8e915604d126356419d98a96f67368e1d59bd877c2afa";
        assert_eq!(semantic_fingerprint(&complete, &account), golden);
        assert_eq!(
            linked_semantic_fingerprint(&complete, &account).unwrap(),
            golden
        );
        for field in ["white", "black", "date", "time"] {
            let slot = match field {
                "white" => &mut complete.white_name,
                "black" => &mut complete.black_name,
                "date" => &mut complete.date,
                _ => &mut complete.time,
            };
            let saved = slot.take();
            let absent = semantic_fingerprint(&complete, &account);
            assert!(matches!(
                linked_semantic_fingerprint(&complete, &account),
                Err(Error::Conflict(_))
            ));
            match field {
                "white" => complete.white_name = Some(String::new()),
                "black" => complete.black_name = Some(String::new()),
                "date" => complete.date = Some(String::new()),
                _ => complete.time = Some(String::new()),
            }
            assert_ne!(absent, semantic_fingerprint(&complete, &account));
            assert!(linked_semantic_fingerprint(&complete, &account).is_err());
            match field {
                "white" => complete.white_name = saved,
                "black" => complete.black_name = saved,
                "date" => complete.date = saved,
                _ => complete.time = saved,
            }
        }
    }

    fn received_batch(
        fixture: &Fixture,
        name: &str,
        body: &str,
        since: Option<i64>,
        holds: &[crate::lichess::CoverageHold],
    ) -> FileWorkspaceHandle {
        received_provider_batch(fixture, name, body, "lichess", since, Some(holds))
    }

    fn received_provider_batch(
        fixture: &Fixture,
        name: &str,
        body: &str,
        provider: &str,
        since: Option<i64>,
        holds: Option<&[crate::lichess::CoverageHold]>,
    ) -> FileWorkspaceHandle {
        received_provider_batch_with_floor(fixture, name, body, provider, since, holds, None)
    }

    pub(crate) fn received_provider_batch_with_floor(
        fixture: &Fixture,
        name: &str,
        body: &str,
        provider: &str,
        since: Option<i64>,
        holds: Option<&[crate::lichess::CoverageHold]>,
        floor: Option<i64>,
    ) -> FileWorkspaceHandle {
        let root = fixture
            .service
            .root
            .ensure_child(OsStr::new("batches"))
            .unwrap();
        let path = root.path().join(name);
        std::fs::write(&path, body).unwrap();
        let file = FileWorkspaceHandle::new(
            fixture
                .state
                .pgn_path_authority
                .with_mut(|authority| {
                    authority.get_or_create_persistent_file(
                        &path,
                        name,
                        vec![PathOperation::ReadPgn],
                    )
                })
                .unwrap()
                .unwrap()
                .id,
        );
        fixture
            .service
            .record_download(
                &fixture.state.pgn_path_authority,
                file.clone(),
                provider,
                "player",
                since,
                holds,
                floor,
                &CancellationToken::new(),
            )
            .unwrap();
        file
    }

    #[test]
    fn account_cursor_applies_month_floor_and_preserves_no_floor_semantics() {
        let ids = HashSet::new();
        for (provider, holds, expected) in [
            ("chesscom", None, 500),
            ("lichess", None, 50),
            ("lichess", Some([].as_slice()), 500),
        ] {
            assert_eq!(
                account_sync_cursor(provider, Some(50), Some(500), &ids, holds, None),
                expected
            );
            assert_eq!(
                account_sync_cursor(provider, Some(50), Some(500), &ids, holds, Some(1000)),
                1000
            );
        }
        assert_eq!(
            account_sync_cursor("chesscom", None, None, &ids, None, Some(1000)),
            1000
        );
        assert_eq!(
            account_sync_cursor("chesscom", Some(2000), Some(500), &ids, None, Some(1000)),
            2000
        );
    }

    #[test]
    fn account_cursor_unresolved_hold_ignores_floor_and_resolved_holds_keep_newest_max_floor() {
        use crate::lichess::CoverageHold;
        let present = HashSet::from(["Present1".into()]);
        let hold = CoverageHold {
            id: "Present1".into(),
            created_at_ms: 101,
            ongoing: true,
        };
        assert_eq!(
            account_sync_cursor(
                "lichess",
                Some(50),
                Some(500),
                &present,
                Some(std::slice::from_ref(&hold)),
                Some(1000)
            ),
            100
        );
        let finished = CoverageHold {
            id: "Present1".into(),
            created_at_ms: 101,
            ongoing: false,
        };
        assert_eq!(
            account_sync_cursor(
                "lichess",
                Some(50),
                Some(500),
                &present,
                Some(std::slice::from_ref(&finished)),
                Some(1000)
            ),
            1000
        );
        assert_eq!(
            account_sync_cursor("lichess", Some(50), Some(500), &present, None, Some(1000)),
            1000
        );
        assert_eq!(
            account_sync_cursor("lichess", Some(50), Some(500), &present, None, None),
            50
        );
        assert_eq!(
            account_sync_cursor(
                "chesscom",
                Some(50),
                Some(500),
                &present,
                Some(&[hold]),
                Some(1000)
            ),
            1000
        );
    }

    #[tokio::test]
    async fn linked_receipt_carries_month_floor_through_empty_batch_and_native_fetch_cursor() {
        let fixture = Fixture::new();
        fixture.create(
            "history",
            &game(Some("1"), "e4 e5", "original"),
            WorkspaceFileType::Game,
        );
        let collection = fixture.list().pop().unwrap();
        fixture.account(&collection.id, "chesscom");
        let file = received_provider_batch_with_floor(
            &fixture,
            "empty.pgn",
            "",
            "chesscom",
            None,
            None,
            Some(2_000_000_000_000),
        );
        let outcome = fixture
            .service
            .clone()
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                Uuid::parse_str(&collection.id).unwrap(),
                file,
                CancellationToken::new(),
            )
            .await
            .unwrap();
        assert!(outcome.index_ready && outcome.durability_confirmed);
        assert_eq!(
            fixture.list().pop().unwrap().fetch_since_ms,
            Some("2000000000000".into())
        );
        assert_eq!(
            fixture
                .service
                .fetch_cursor_blocking(&collection.id, &CancellationToken::new())
                .unwrap(),
            Some(2_000_000_000_000)
        );
        assert!(fixture
            .service
            .record(
                Uuid::parse_str(&collection.id).unwrap(),
                &CancellationToken::new()
            )
            .unwrap()
            .pending
            .is_none());
    }

    #[tokio::test]
    async fn linked_receipt_lowers_cursor_and_later_imports_correspondence_once() {
        for ongoing in [true, false] {
            let mut fixture = Fixture::new();
            let blitz = game(None, "e4 e5", "blitz")
                .replace("https://www.chess.com", "https://lichess.org/Blitz001")
                .replace("2026.10.01", "2026.10.10");
            let correspondence = game(None, "d4 d5", "correspondence")
                .replace("https://www.chess.com", "https://lichess.org/Corresp1");
            fixture.create("history", &blitz, WorkspaceFileType::Game);
            let collection = fixture.list().pop().unwrap();
            let id = Uuid::parse_str(&collection.id).unwrap();
            fixture.account(&collection.id, "lichess");
            let start = NaiveDate::from_ymd_opt(2026, 10, 1)
                .unwrap()
                .and_hms_opt(12, 0, 0)
                .unwrap()
                .and_utc()
                .timestamp_millis();
            let newest = start + 9 * 86_400_000;
            {
                let mut guard = fixture.service.lock(&CancellationToken::new()).unwrap();
                let mut registry = CollectionService::state(&mut guard).unwrap().clone();
                let record = registry
                    .records
                    .iter_mut()
                    .find(|record| record.id == id)
                    .unwrap();
                record.coverage_cursor_ms = Some(newest);
                fixture.service.save(&mut guard, registry).unwrap();
            }
            let hold = crate::lichess::CoverageHold {
                id: "Corresp1".into(),
                created_at_ms: start,
                ongoing,
            };
            let batch = received_batch(&fixture, "first.pgn", &blitz, None, &[hold]);
            let receipt = CollectionService::state(
                &mut fixture.service.lock(&CancellationToken::new()).unwrap(),
            )
            .unwrap()
            .downloads[0]
                .clone();
            assert_eq!(receipt.through_ms, start - 1);
            let first = fixture
                .service
                .clone()
                .append_batch(
                    fixture.state.pgn_path_authority.clone(),
                    id,
                    batch,
                    CancellationToken::new(),
                )
                .await
                .unwrap();
            assert_eq!(first.appended, 0);
            fixture.restart();
            let current = fixture.list().pop().unwrap();
            assert_eq!(current.fetch_since_ms, Some((start - 1).to_string()));
            let covered = crate::lichess::CoverageHold {
                id: "Corresp1".into(),
                created_at_ms: start,
                ongoing: false,
            };
            let batch = received_batch(
                &fixture,
                "second.pgn",
                &format!("{correspondence}{blitz}"),
                Some(start - 1),
                &[covered],
            );
            let second = fixture
                .service
                .clone()
                .append_batch(
                    fixture.state.pgn_path_authority.clone(),
                    id,
                    batch.clone(),
                    CancellationToken::new(),
                )
                .await
                .unwrap();
            assert_eq!(second.appended, 1);
            let retry = fixture
                .service
                .clone()
                .append_batch(
                    fixture.state.pgn_path_authority.clone(),
                    id,
                    batch,
                    CancellationToken::new(),
                )
                .await
                .unwrap();
            assert_eq!(retry.appended, 0);
            let current = fixture.list().pop().unwrap();
            assert_eq!(current.fetch_since_ms, Some(newest.to_string()));
            assert_eq!(fixture.rows(&current).len(), 2);
        }
    }

    #[test]
    fn legacy_registry_resets_only_lichess_fetch_cursor() {
        // Either marker missing (a cursor from before held games or before clock comments)
        // makes the next Lichess download start from the first game.
        for marker in ["coverage_cursor_current", "coverage_cursor_clocks"] {
            let mut fixture = Fixture::new();
            for provider in ["lichess", "chesscom"] {
                fixture.create(provider, "", WorkspaceFileType::Game);
                let collection = fixture
                    .list()
                    .into_iter()
                    .find(|collection| collection.name == format!("{provider}.pgn"))
                    .unwrap();
                fixture.account(&collection.id, provider);
            }
            {
                let mut guard = fixture.service.lock(&CancellationToken::new()).unwrap();
                let mut registry = CollectionService::state(&mut guard).unwrap().clone();
                for record in &mut registry.records {
                    record.coverage_cursor_ms = Some(1234);
                    record.coverage_cursor_current = true;
                    record.coverage_cursor_clocks = true;
                }
                fixture.service.save(&mut guard, registry).unwrap();
            }
            assert!(
                fixture
                    .list()
                    .iter()
                    .all(|collection| collection.fetch_since_ms.as_deref() == Some("1234")),
                "{marker}"
            );
            let path = fixture.service.root.path().join(REGISTRY);
            let mut registry: serde_json::Value =
                serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
            for record in registry["records"].as_array_mut().unwrap() {
                record.as_object_mut().unwrap().remove(marker);
            }
            std::fs::write(&path, serde_json::to_vec(&registry).unwrap()).unwrap();
            fixture.restart();
            for collection in fixture.list() {
                assert_eq!(
                    collection.fetch_since_ms,
                    if collection.account.as_ref().unwrap().provider == "lichess" {
                        None
                    } else {
                        Some("1234".into())
                    },
                    "{marker}"
                );
            }
        }
    }

    #[tokio::test]
    async fn legacy_pending_receipt_does_not_certify_old_cursor_semantics() {
        for marker in ["coverage_cursor_current", "coverage_cursor_clocks"] {
            legacy_pending_receipt_without(marker).await;
        }
    }

    async fn legacy_pending_receipt_without(marker: &str) {
        let fixture = Fixture::new();
        fixture.create("history", "", WorkspaceFileType::Game);
        let collection = fixture.list().pop().unwrap();
        fixture.account(&collection.id, "lichess");
        let body = game(None, "e4 e5", "legacy receipt")
            .replace("https://www.chess.com", "https://lichess.org/Blitz001");
        let file = received_batch(&fixture, "legacy.pgn", &body, None, &[]);
        {
            let mut guard = fixture.service.lock(&CancellationToken::new()).unwrap();
            let mut registry = CollectionService::state(&mut guard).unwrap().clone();
            let mut serialized = serde_json::to_value(&registry.downloads[0]).unwrap();
            serialized.as_object_mut().unwrap().remove(marker);
            registry.downloads[0] = serde_json::from_value(serialized).unwrap();
            fixture.service.save(&mut guard, registry).unwrap();
        }
        fixture
            .service
            .clone()
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                Uuid::parse_str(&collection.id).unwrap(),
                file,
                CancellationToken::new(),
            )
            .await
            .unwrap();
        assert_eq!(
            fixture.list().pop().unwrap().fetch_since_ms,
            None,
            "{marker}"
        );
    }

    /// A game as Lichess's account export writes it today, with or without `clocks=true`.
    fn lichess_export_game(id: &str, second: u32, clocks: bool, moves: [&str; 3]) -> String {
        let [first, reply, second_move] = moves;
        let movetext = if clocks {
            format!("1. {first} {{ [%clk 0:10:00] }} 1... {reply} {{ [%clk 0:10:00] }} 2. {second_move} {{ [%clk 0:09:58] }}")
        } else {
            format!("1. {first} {reply} 2. {second_move}")
        };
        format!("[Event \"rated rapid game\"]\n[Site \"https://lichess.org/game/{id}\"]\n[Date \"2026.10.01\"]\n[Round \"-\"]\n[White \"Player\"]\n[Black \"Opponent\"]\n[Result \"1-0\"]\n[GameId \"{id}\"]\n[UTCDate \"2026.10.01\"]\n[UTCTime \"12:00:{second:02}\"]\n[WhiteElo \"1500\"]\n[BlackElo \"1500\"]\n[Variant \"Standard\"]\n[TimeControl \"600+5\"]\n[Termination \"Normal\"]\n\n{movetext} 1-0\n\n\n")
    }

    #[test]
    fn lichess_provider_id_reads_current_and_older_export_shapes() {
        let account = AccountIdentity::for_lichess_provider_game_id();
        let read = |headers: &str| {
            provider_game_id(format!("{headers}\n1. e4 *\n\n").as_bytes(), &account)
        };
        for headers in [
            "[Site \"https://lichess.org/game/UkaJOAUa\"]\n[GameId \"UkaJOAUa\"]",
            "[Site \"https://lichess.org/game/UkaJOAUa\"]",
            "[Site \"https://lichess.org/game/UkaJOAUa/black\"]",
            "[Site \"https://lichess.org/UkaJOAUa\"]",
            "[Site \"https://lichess.org/UkaJOAUa/white\"]",
            "[Site \"?\"]\n[GameId \"UkaJOAUa\"]",
        ] {
            assert_eq!(
                read(headers).unwrap().as_deref(),
                Some("UkaJOAUa"),
                "{headers}"
            );
        }
        for headers in [
            "[Site \"https://lichess.org/game/short\"]",
            "[Site \"https://lichess.org/tournament/UkaJOAUa\"]",
            "[Site \"?\"]\n[GameId \"not-an-id\"]",
        ] {
            assert_eq!(read(headers).unwrap(), None, "{headers}");
        }
        assert!(matches!(
            read("[Site \"https://lichess.org/game/UkaJOAUa\"]\n[GameId \"uqHPin8A\"]"),
            Err(Error::Conflict(_))
        ));
        // GameId is Lichess's header; another provider's identity never reads it.
        let chesscom = AccountIdentity {
            provider: "chesscom".into(),
            account: "player".into(),
        };
        assert_eq!(
            provider_game_id(b"[GameId \"UkaJOAUa\"]\n\n1. e4 *\n\n", &chesscom).unwrap(),
            None
        );
    }

    #[tokio::test]
    async fn lichess_receipt_advances_past_exported_games_in_the_current_site_shape() {
        let fixture = Fixture::new();
        // Stored under the old reading: the current shape was read as carrying no id.
        let stored = lichess_export_game("AAAAAAAA", 0, false, ["e4", "e5", "Nf3"]);
        fixture.create("history", &stored, WorkspaceFileType::Game);
        let collection = fixture.list().pop().unwrap();
        fixture.account(&collection.id, "lichess");
        let start = NaiveDate::from_ymd_opt(2026, 10, 1)
            .unwrap()
            .and_hms_opt(12, 0, 0)
            .unwrap()
            .and_utc()
            .timestamp_millis();
        let holds = [
            crate::lichess::CoverageHold {
                id: "AAAAAAAA".into(),
                created_at_ms: start,
                ongoing: false,
            },
            crate::lichess::CoverageHold {
                id: "BBBBBBBB".into(),
                created_at_ms: start + 1_000,
                ongoing: false,
            },
        ];
        let newer = lichess_export_game("BBBBBBBB", 1, false, ["d4", "d5", "c4"]);
        let batch = received_batch(
            &fixture,
            "first.pgn",
            &format!("{stored}{newer}"),
            None,
            &holds,
        );
        let receipt =
            CollectionService::state(&mut fixture.service.lock(&CancellationToken::new()).unwrap())
                .unwrap()
                .downloads[0]
                .clone();
        assert_eq!(
            receipt.through_ms,
            start + 1_000,
            "finished games present in the export must not hold the cursor"
        );
        let outcome = fixture
            .service
            .clone()
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                Uuid::parse_str(&collection.id).unwrap(),
                batch,
                CancellationToken::new(),
            )
            .await
            .unwrap();
        assert_eq!(outcome.appended, 1);
        let written = std::fs::read_to_string(fixture.path("history")).unwrap();
        assert_eq!(written.matches("[Event ").count(), 2, "{written}");
        assert_eq!(
            fixture.list().pop().unwrap().fetch_since_ms,
            Some((start + 1_000).to_string())
        );
    }

    #[tokio::test]
    async fn lichess_download_brings_clocks_to_stored_games_once_without_duplicates() {
        let fixture = Fixture::new();
        let plain = lichess_export_game("AAAAAAAA", 0, false, ["e4", "e5", "Nf3"]);
        let annotated = lichess_export_game("BBBBBBBB", 1, false, ["d4", "d5", "c4"])
            .replace("2. c4 1-0", "2. c4 { my plan } 1-0");
        fixture.create(
            "history",
            &format!("{plain}{annotated}"),
            WorkspaceFileType::Game,
        );
        let collection = fixture.list().pop().unwrap();
        fixture.account(&collection.id, "lichess");
        {
            // A cursor written by a download that asked for no clocks: current, without clocks.
            let mut guard = fixture.service.lock(&CancellationToken::new()).unwrap();
            let mut registry = CollectionService::state(&mut guard).unwrap().clone();
            let record = &mut registry.records[0];
            record.coverage_cursor_ms = Some(1_000);
            record.coverage_cursor_current = true;
            fixture.service.save(&mut guard, registry).unwrap();
        }
        assert_eq!(
            fixture.list().pop().unwrap().fetch_since_ms,
            None,
            "a clock-less Lichess cursor must restart the download from the first game"
        );
        let plain_clocked = lichess_export_game("AAAAAAAA", 0, true, ["e4", "e5", "Nf3"]);
        let annotated_clocked = lichess_export_game("BBBBBBBB", 1, true, ["d4", "d5", "c4"]);
        let new_clocked = lichess_export_game("CCCCCCCC", 2, true, ["c4", "c5", "Nc3"]);
        let batch = format!("{plain_clocked}{annotated_clocked}{new_clocked}");
        let collection_id = Uuid::parse_str(&collection.id).unwrap();
        let append = |name: &str| {
            let file = received_batch(&fixture, name, &batch, None, &[]);
            fixture.service.clone().append_batch(
                fixture.state.pgn_path_authority.clone(),
                collection_id,
                file,
                CancellationToken::new(),
            )
        };
        let outcome = append("first.pgn").await.unwrap();
        assert_eq!(outcome.appended, 1);
        assert!(outcome.index_ready);
        let stored = std::fs::read_to_string(fixture.path("history")).unwrap();
        assert_eq!(stored.matches("[Event ").count(), 3, "{stored}");
        assert!(stored.starts_with(plain_clocked.trim_end()), "{stored}");
        assert!(
            stored.contains(annotated.trim()),
            "the user's comment was lost: {stored}"
        );
        assert!(stored.contains(new_clocked.trim()), "{stored}");
        assert_eq!(stored.matches("[%clk").count(), 6, "{stored}");
        let rows = fixture.rows(&fixture.list().pop().unwrap());
        assert_eq!(rows.len(), 3);
        assert!(rows.iter().any(|row| row.moves.contains("[%clk 0:09:58]")));
        assert!(fixture.list().pop().unwrap().fetch_since_ms.is_some());

        let outcome = append("second.pgn").await.unwrap();
        assert_eq!(outcome.appended, 0);
        assert_eq!(
            std::fs::read_to_string(fixture.path("history")).unwrap(),
            stored
        );
    }

    fn unindexable_game(id: Option<&str>, note: &str) -> String {
        game(id, "e4 e5", note).replacen("[Custom", "[FEN \"invalid\"]\n[Custom", 1)
    }

    #[test]
    fn linked_refresh_keeps_event_summaries_current() {
        let fixture = Fixture::new();
        let first = game(None, "e4 e5", "first");
        fixture.create("summaries", &first, WorkspaceFileType::Game);
        let collection = fixture.list().pop().unwrap();
        let id = Uuid::parse_str(&collection.id).unwrap();
        for body in [
            first.clone(),
            format!(
                "{first}{}",
                game(None, "d4 d5", "second")
                    .replace("Collection fixture", "Other event")
                    .replace("2026.10.01", "2016.??.??")
            ),
        ] {
            std::fs::write(fixture.path("summaries"), body).unwrap();
            fixture
                .service
                .refresh(
                    &fixture.state.pgn_path_authority,
                    id,
                    &CancellationToken::new(),
                )
                .unwrap();
            let handle = collection.database.as_ref().unwrap();
            let target = resolve_database(
                &fixture.state.pgn_path_authority,
                handle,
                PathOperation::DatabaseRead,
            )
            .unwrap();
            let mut db = fixture
                .state
                .database_repository
                .connection(&target, None)
                .unwrap();
            crate::db::event_summary_tests::assert_event_summaries(&mut db);
        }
    }

    /// A game of its own players, so every game of a file has another identity.
    fn numbered_game(white: &str, movetext: &str) -> String {
        game(None, "e4 e5", "")
            .replace("[White \"Player\"]", &format!("[White \"{white}\"]"))
            .replace("1. e4 e5 {}", movetext)
    }

    /// The index's games as (number, White) in file order, after `body` replaced the file.
    fn numbers_after(fixture: &Fixture, body: &str) -> Vec<(i32, String)> {
        std::fs::write(fixture.path("numbers"), body).unwrap();
        let mut rows = fixture.rows(&fixture.list().pop().unwrap());
        rows.sort_by_key(|row| row.linked.as_ref().unwrap().ordinal);
        rows.into_iter().map(|row| (row.id, row.white)).collect()
    }

    fn numbered(games: &[(i32, &str)]) -> Vec<(i32, String)> {
        games
            .iter()
            .map(|(id, white)| (*id, (*white).to_owned()))
            .collect()
    }

    #[test]
    fn newest_first_orders_every_game_of_the_file_by_date() {
        let fixture = Fixture::new();
        let token = CancellationToken::new();
        let dated =
            |white: &str, date: &str| numbered_game(white, "1. e4 e5").replace("2026.10.01", date);
        // Neither file order nor its reverse, one game without a date, two the index leaves out.
        let body = [
            dated("Old", "2026.11.23"),
            dated("Newest", "2027.01.02"),
            unindexable_game(None, "left out"),
            dated("Undated", "????.??.??"),
            dated("Middle", "2026.12.05"),
            unindexable_game(None, "left out too"),
        ]
        .concat();
        fixture.create("games", &body, WorkspaceFileType::Game);
        let collection = fixture.list().pop().unwrap();
        assert_eq!(collection.omitted, 2);
        let order = |database: &DatabaseHandle| {
            fixture
                .service
                .newest_first(&fixture.state.pgn_path_authority, database, &token)
                .unwrap()
        };
        let database = collection.database.unwrap();
        assert_eq!(order(&database), Some(vec![1, 4, 0, 3, 5, 2]));

        // A game added to the file outside Studio takes its place by date.
        let added = format!("{body}{}", dated("Added", "2026.12.31"));
        std::fs::write(fixture.path("games"), added).unwrap();
        assert_eq!(order(&database), Some(vec![1, 6, 4, 0, 3, 5, 2]));

        let unlinked = fixture.reference("unlinked", &dated("Other", "2026.01.01"));
        assert_eq!(order(&unlinked), None);
    }

    #[test]
    fn a_rebuild_keeps_the_numbers_of_unchanged_and_annotated_games() {
        let fixture = Fixture::new();
        let a = numbered_game("A", "1. e4 e5");
        let b = numbered_game("B", "1. d4 d5");
        let c = numbered_game("C", "1. c4 c5");
        fixture.create("numbers", &format!("{a}{b}{c}"), WorkspaceFileType::Game);
        let all = numbered(&[(1, "A"), (2, "B"), (3, "C")]);
        assert_eq!(numbers_after(&fixture, &format!("{a}{b}{c}")), all);

        // Comments, variations, symbols and another tag are edited in the middle game.
        let annotated = numbered_game("B", "1. d4! {Centre.} (1. e4 c5) 1... d5 {Solid.}")
            .replace("keep this tag", "another tag");
        assert_eq!(numbers_after(&fixture, &format!("{a}{annotated}{c}")), all);
        // Every game at once.
        let reviewed = [&a, &annotated, &c]
            .map(|body| body.replace("1-0\n\n", "{Reviewed.} 1-0\n\n"))
            .concat();
        assert_eq!(numbers_after(&fixture, &reviewed), all);
        // An added game counts on, a removed one leaves a gap.
        let d = numbered_game("D", "1. Nf3 Nf6");
        let added = numbers_after(&fixture, &format!("{a}{annotated}{c}{d}"));
        assert_eq!(added[..3], all[..]);
        assert!(added[3].0 > 3, "{added:?}");
        assert_eq!(
            numbers_after(&fixture, &format!("{a}{c}{d}")),
            numbered(&[(1, "A"), (3, "C"), (added[3].0, "D")])
        );
    }

    #[test]
    fn a_rebuild_never_gives_a_number_to_another_game_and_keeps_file_order() {
        let fixture = Fixture::new();
        let a = numbered_game("A", "1. e4 e5");
        let b = numbered_game("B", "1. d4 d5");
        let c = numbered_game("C", "1. c4 c5");
        fixture.create("numbers", &format!("{a}{b}{c}"), WorkspaceFileType::Game);
        numbers_after(&fixture, &format!("{a}{b}{c}"));
        // Another main line is another game, though the headers are the same.
        let replaced = numbers_after(
            &fixture,
            &format!("{a}{}{c}", numbered_game("B", "1. d4 Nf6")),
        );
        assert_eq!(replaced[0], (1, "A".to_owned()));
        assert!(
            replaced[1].0 > 3 && replaced[2].0 > replaced[1].0,
            "{replaced:?}"
        );
        // So are another player and another date.
        let b = numbered_game("B", "1. d4 Nf6");
        for other in [
            b.replace("[White \"B\"]", "[White \"X\"]"),
            b.replace("2026.10.01", "2026.10.02"),
        ] {
            let before = numbers_after(&fixture, &format!("{a}{b}{c}"));
            let after = numbers_after(&fixture, &format!("{a}{other}{c}"));
            assert_eq!(after[0], before[0]);
            assert!(after[1].0 > before[2].0, "{before:?} {after:?}");
        }
        // Games moved by hand are numbered in the new file order.
        let moved = numbers_after(&fixture, &format!("{c}{a}{b}"));
        assert!(
            moved.windows(2).all(|pair| pair[0].0 < pair[1].0),
            "{moved:?}"
        );
        assert_eq!(
            moved
                .iter()
                .map(|(_, white)| white.as_str())
                .collect::<Vec<_>>(),
            ["C", "A", "B"]
        );
    }

    #[test]
    fn annotating_one_of_two_identical_games_keeps_every_number() {
        let copy = numbered_game("A", "1. e4 e5");
        let last = numbered_game("B", "1. d4 d5");
        let annotated = numbered_game("A", "1. e4 {Centre.} e5");
        let unchanged = format!("{copy}{copy}{last}");
        for body in [
            format!("{annotated}{copy}{last}"),
            format!("{copy}{annotated}{last}"),
        ] {
            let fixture = Fixture::new();
            fixture.create("numbers", &unchanged, WorkspaceFileType::Game);
            let all = numbered(&[(1, "A"), (2, "A"), (3, "B")]);
            assert_eq!(numbers_after(&fixture, &unchanged), all);
            assert_eq!(numbers_after(&fixture, &body), all);
        }
    }

    #[test]
    fn an_annotated_game_of_unknown_players_keeps_its_number() {
        for absent in ["[White \"?\"]\n", "[White \"\"]\n", ""] {
            let fixture = Fixture::new();
            let body = |movetext: &str| {
                let first = numbered_game("X", movetext).replace("[White \"X\"]\n", absent);
                format!("{first}{}", numbered_game("B", "1. d4 d5"))
            };
            fixture.create("numbers", &body("1. e4 e5"), WorkspaceFileType::Game);
            let before = numbers_after(&fixture, &body("1. e4 e5"));
            assert_eq!([before[0].0, before[1].0], [1, 2]);
            let after = numbers_after(&fixture, &body("1. e4 {Centre.} e5"));
            assert_eq!(after, before, "{absent:?}");
        }
    }

    #[test]
    fn a_kept_number_never_keeps_the_photo_of_the_games_earlier_text() {
        let fixture = Fixture::new();
        let plain = numbered_game("A", "1. e4 e5");
        let id = "0123456789abcdef".repeat(4);
        let with_photo = plain.replace("[Custom", &format!("[ScoresheetPhotos \"{id}\"]\n[Custom"));
        fixture.create("numbers", &with_photo, WorkspaceFileType::Game);
        let photo = |fixture: &Fixture| {
            fixture
                .rows(&fixture.list().pop().unwrap())
                .pop()
                .unwrap()
                .scoresheet_photos
        };
        assert!(photo(&fixture).is_some());
        assert_eq!(numbers_after(&fixture, &plain), numbered(&[(1, "A")]));
        assert_eq!(photo(&fixture), None);
    }

    #[test]
    fn a_linked_rebuild_stores_the_pattern_value_of_every_game() {
        let fixture = Fixture::new();
        let body = format!(
            "{}{}",
            game(None, "e4 e5", "first"),
            game(None, "d4 d5", "second")
        );
        fixture.create("patterns", &body, WorkspaceFileType::Game);
        let collection = fixture.list().pop().unwrap();
        let target = resolve_database(
            &fixture.state.pgn_path_authority,
            collection.database.as_ref().unwrap(),
            PathOperation::DatabaseRead,
        )
        .unwrap();
        let mut db = fixture
            .state
            .database_repository
            .connection(&target, None)
            .unwrap();
        let count = |db: &mut SqliteConnection, sql: &str| -> i64 {
            diesel::select(diesel::dsl::sql::<diesel::sql_types::BigInt>(sql))
                .get_result(db)
                .unwrap()
        };
        // The index database cannot be backfilled later, so its rebuild stores every value.
        assert_eq!(count(&mut db, "(SELECT COUNT(*) FROM Games)"), 2);
        assert_eq!(
            count(
                &mut db,
                "(SELECT COUNT(*) FROM Games WHERE Patterns IS NULL)"
            ),
            0
        );
        assert_eq!(count(&mut db, "(SELECT COUNT(*) FROM PatternDirty)"), 0);
    }

    fn recent_identity(game: &NormalizedGame) -> LinkedGameIdentity {
        LinkedGameIdentity {
            locator: game.linked.clone().unwrap(),
            signature: GameSignature {
                white: Some(game.white.clone()),
                black: Some(game.black.clone()),
                event: Some(game.event.clone()),
                site: Some(game.site.clone()),
                date: game.date.clone(),
                round: game.round.clone(),
            },
        }
    }

    fn recent_lookup(
        fixture: &Fixture,
        database: &DatabaseHandle,
        id: i32,
        identity: &LinkedGameIdentity,
    ) -> DbGameLookup {
        get_db_game_blocking(
            &fixture.state.pgn_path_authority,
            &fixture.state.database_repository,
            database.clone(),
            id,
            Some(identity),
            &CancellationToken::new(),
        )
        .unwrap()
    }

    fn recent_found(
        fixture: &Fixture,
        database: &DatabaseHandle,
        id: i32,
        identity: &LinkedGameIdentity,
    ) -> NormalizedGame {
        match recent_lookup(fixture, database, id, identity) {
            DbGameLookup::Found { game } => *game,
            DbGameLookup::Missing => panic!("remembered linked game must be found"),
        }
    }

    fn named_recent_game(name: &str, moves: &str, note: &str) -> String {
        game(None, moves, note).replace("[White \"Player\"]", &format!("[White \"{name}\"]"))
    }

    #[test]
    fn recent_game_survives_lost_disposable_cache() {
        let mut fixture = Fixture::new();
        fixture.create(
            "recent",
            &game(None, "d4 d5", "remembered"),
            WorkspaceFileType::Game,
        );
        let collection = fixture.list().remove(0);
        let database = collection.database.as_ref().unwrap();
        let row = fixture.rows(&collection).remove(0);
        let identity = recent_identity(&row);
        fixture.restart();
        let cache = fixture
            .directory
            .path()
            .join("app/collections")
            .join(format!("{}.db3", collection.id));
        for suffix in ["", "-wal", "-shm"] {
            let path = PathBuf::from(format!("{}{suffix}", cache.display()));
            if path.exists() {
                std::fs::remove_file(path).unwrap();
            }
        }
        assert!(!cache.exists());
        let found = recent_found(&fixture, database, row.id, &identity);
        assert_eq!(recent_identity(&found).signature, identity.signature);
        assert_eq!(found.moves, row.moves);
        assert!(cache.exists());
    }

    #[test]
    fn recent_signature_requires_every_header_to_match() {
        let fixture = Fixture::new();
        fixture.create(
            "recent",
            &game(None, "e4 e5", "only candidate"),
            WorkspaceFileType::Game,
        );
        let collection = fixture.list().remove(0);
        let database = collection.database.as_ref().unwrap();
        let row = fixture.rows(&collection).remove(0);
        for field in [
            SignatureField::Black,
            SignatureField::Event,
            SignatureField::Site,
            SignatureField::Date,
            SignatureField::Round,
        ] {
            let mut identity = recent_identity(&row);
            let value = match field {
                SignatureField::Black => &mut identity.signature.black,
                SignatureField::Event => &mut identity.signature.event,
                SignatureField::Site => &mut identity.signature.site,
                SignatureField::Date => &mut identity.signature.date,
                SignatureField::Round => &mut identity.signature.round,
                SignatureField::White => unreachable!(),
            };
            *value = Some("Different".into());
            assert!(
                matches!(
                    recent_lookup(&fixture, database, row.id, &identity),
                    DbGameLookup::Missing
                ),
                "{} must match",
                field.column().0
            );
        }
    }

    #[test]
    fn recent_game_survives_append_comment_move_save_and_earlier_removal() {
        let fixture = Fixture::new();
        let a = named_recent_game("A", "e4 e5", "earlier");
        let b = named_recent_game("B", "d4 d5", "remembered");
        fixture.create(
            "recent",
            &format!("{a}{}", b.trim_end()),
            WorkspaceFileType::Game,
        );
        let collection = fixture.list().remove(0);
        let database = collection.database.as_ref().unwrap();
        let row = fixture
            .rows(&collection)
            .into_iter()
            .find(|row| row.white == "B")
            .unwrap();
        let identity = recent_identity(&row);
        let c = named_recent_game("C", "c4 e5", "appended");
        std::fs::write(fixture.path("recent"), format!("{a}{b}{c}")).unwrap();
        let appended = recent_found(&fixture, database, row.id, &identity);
        assert_eq!(
            appended.id, row.id,
            "an added game renumbers none before it"
        );
        assert_ne!(appended.linked, row.linked);
        assert_ne!(
            appended.linked.as_ref().unwrap().stamp,
            identity.locator.stamp
        );
        assert_eq!(appended.white, "B");
        assert_eq!(appended.moves, row.moves);
        let comment = named_recent_game("B", "d4 d5", "new comment");
        std::fs::write(fixture.path("recent"), format!("{a}{comment}{c}")).unwrap();
        let saved = recent_found(&fixture, database, row.id, &identity);
        assert_eq!(
            saved.moves,
            row.moves.replace("{remembered}", "{new comment}")
        );
        assert_ne!(saved.linked, appended.linked);
        let moved = named_recent_game("B", "Nf3 d5", "new move");
        std::fs::write(fixture.path("recent"), format!("{a}{moved}{c}")).unwrap();
        let saved = recent_found(&fixture, database, row.id, &identity);
        assert_eq!(saved.moves, "1. Nf3 d5 {new move} 1-0");
        assert_ne!(saved.id, row.id, "found by its identity, not its number");
        std::fs::write(fixture.path("recent"), format!("{moved}{c}")).unwrap();
        let shifted = recent_found(&fixture, database, row.id, &identity);
        assert_eq!(shifted.white, "B");
        assert_eq!(shifted.moves, saved.moves);
        assert_eq!(shifted.linked.as_ref().unwrap().ordinal, 0);
    }

    #[test]
    fn recent_removed_middle_game_never_falls_back_to_its_neighbor_and_tag_edits_drop_identity() {
        let fixture = Fixture::new();
        let a = named_recent_game("A", "e4 e5", "a");
        let b = named_recent_game("B", "d4 d5", "b");
        let c = named_recent_game("C", "c4 e5", "c");
        fixture.create("recent", &format!("{a}{b}{c}"), WorkspaceFileType::Game);
        let collection = fixture.list().remove(0);
        let rows = fixture.rows(&collection);
        let database = collection.database.as_ref().unwrap();
        let remembered = rows.iter().find(|row| row.white == "B").unwrap();
        let earlier = rows.iter().find(|row| row.white == "A").unwrap();
        let identity = recent_identity(remembered);
        std::fs::write(fixture.path("recent"), format!("{a}{c}")).unwrap();
        assert!(matches!(
            recent_lookup(&fixture, database, remembered.id, &identity),
            DbGameLookup::Missing
        ));
        let a_identity = recent_identity(earlier);
        std::fs::write(
            fixture.path("recent"),
            format!("{}{c}", a.replace("[White \"A\"]", "[White \"Edited\"]")),
        )
        .unwrap();
        assert!(matches!(
            recent_lookup(&fixture, database, earlier.id, &a_identity),
            DbGameLookup::Missing
        ));
    }

    #[test]
    fn recent_tagless_game_survives_renderer_serializer_placeholders() {
        let fixture = Fixture::new();
        let body =
            "[Event \"Tagless\"]\n[White \"A\"]\n[Black \"B\"]\n[Result \"*\"]\n\n1. e4 e5 *\n";
        fixture.create("tagless", body, WorkspaceFileType::Game);
        let collection = fixture.list().remove(0);
        let database = collection.database.as_ref().unwrap();
        let row = fixture.rows(&collection).remove(0);
        let identity = recent_identity(&row);
        assert_eq!(identity.signature.site.as_deref(), Some("Unknown"));
        assert!(identity.signature.date.is_none());
        assert!(identity.signature.round.is_none());
        // This is the renderer serializer's seven-tag roster for absent source tags.
        let saved = body.replace(
            "[Result",
            "[Site \"?\"]\n[Date \"????.??.??\"]\n[Round \"?\"]\n[Result",
        );
        std::fs::write(fixture.path("tagless"), saved).unwrap();
        let found = recent_found(&fixture, database, row.id, &identity);
        assert_eq!(found.white, "A");
        assert_eq!(found.moves, row.moves);
        assert_eq!(found.site, "Unknown");
        assert_eq!(found.site_id, 0);
        assert_eq!(found.date.as_deref(), Some("????.??.??"));
    }

    #[test]
    fn recent_identical_signatures_prefer_stamp_then_nearest_ordinal_then_lower_ordinal() {
        let fixture = Fixture::new();
        let first = named_recent_game("A", "e4 e5", "first");
        let middle = named_recent_game("B", "d4 d5", "middle");
        let last = named_recent_game("A", "c4 e5", "last");
        fixture.create(
            "ties",
            &format!("{first}{middle}{last}"),
            WorkspaceFileType::Game,
        );
        let collection = fixture.list().remove(0);
        let database = collection.database.as_ref().unwrap();
        let rows = fixture.rows(&collection);
        let first_row = rows.iter().find(|row| row.moves.contains("e4")).unwrap();
        let middle_row = rows.iter().find(|row| row.white == "B").unwrap();
        let last_row = rows.iter().find(|row| row.moves.contains("c4")).unwrap();
        let mut identity = recent_identity(first_row);
        identity.locator.stamp = last_row.linked.as_ref().unwrap().stamp.clone();
        assert_eq!(
            recent_found(&fixture, database, first_row.id, &identity).id,
            last_row.id
        );
        identity.locator.stamp = "0".repeat(64);
        identity.locator.ordinal = middle_row.linked.as_ref().unwrap().ordinal;
        assert_eq!(
            recent_found(&fixture, database, first_row.id, &identity).id,
            first_row.id
        );
        identity.locator.ordinal = last_row.linked.as_ref().unwrap().ordinal + 1;
        assert_eq!(
            recent_found(&fixture, database, first_row.id, &identity).id,
            last_row.id
        );
    }

    #[test]
    fn trashed_source_keeps_identity_across_same_name_recreation_restart_and_restore() {
        let mut fixture = Fixture::new();
        let source = fixture.create(
            "games",
            &game(None, "e4 e5", "original"),
            WorkspaceFileType::Game,
        );
        let original = fixture.list().remove(0);
        fixture.trash(&source);
        let trashed = fixture.list().remove(0);
        assert_eq!(trashed.status, CollectionStatus::Trashed);
        assert_eq!(trashed.id, original.id);
        assert_eq!(trashed.database, original.database);
        assert_eq!(
            fixture
                .service
                .record(
                    Uuid::parse_str(&original.id).unwrap(),
                    &CancellationToken::new()
                )
                .unwrap()
                .locator,
            vec![OsString::from("games.pgn")]
        );
        assert_eq!(
            fixture
                .service
                .metadata_for_database(
                    &fixture.state.pgn_path_authority,
                    original.database.as_ref().unwrap(),
                    &CancellationToken::new()
                )
                .unwrap()
                .unwrap()
                .status,
            CollectionStatus::Trashed
        );
        assert!(fixture
            .service
            .current_record(
                &fixture.state.pgn_path_authority,
                Uuid::parse_str(&original.id).unwrap(),
                &CancellationToken::new()
            )
            .is_err());
        let replacement = fixture.create(
            "games",
            &game(None, "d4 d5", "new"),
            WorkspaceFileType::Game,
        );
        let records = fixture.list();
        assert_eq!(records.len(), 2);
        assert!(records.iter().any(|record| record.id != original.id
            && record.file == replacement
            && record.status == CollectionStatus::Ready));
        assert!(records.iter().any(|record| record.id == original.id
            && record.file == source
            && record.status == CollectionStatus::Trashed));
        fixture.restart();
        assert_eq!(
            fixture
                .list()
                .iter()
                .find(|record| record.id == original.id)
                .unwrap()
                .status,
            CollectionStatus::Trashed
        );
        assert_eq!(
            fixture
                .service
                .record(
                    Uuid::parse_str(&original.id).unwrap(),
                    &CancellationToken::new()
                )
                .unwrap()
                .locator,
            vec![OsString::from("games.pgn")]
        );
        fixture.trash(&replacement);
        fixture.restore(&source);
        let restored = fixture
            .list()
            .into_iter()
            .find(|record| record.id == original.id)
            .unwrap();
        assert_eq!(restored.status, CollectionStatus::Ready);
        assert_eq!(restored.file, source);
        assert_eq!(restored.database, original.database);
    }

    #[test]
    fn trashed_source_removal_retries_and_respects_other_cache_owners() {
        let mut fixture = Fixture::new();
        let source = fixture.create(
            "games",
            &game(None, "e4 e5", "original"),
            WorkspaceFileType::Game,
        );
        let original = fixture.list().remove(0);
        let id = Uuid::parse_str(&original.id).unwrap();
        let evidence = format!("{id}-identity.db3");
        std::fs::write(fixture.service.root.path().join(&evidence), b"evidence").unwrap();
        fixture.trash(&source);
        fixture.list();
        let locator = fixture
            .service
            .record(id, &CancellationToken::new())
            .unwrap()
            .trash_locator;
        let trash_path = locator
            .iter()
            .fold(fixture.directory.path().join("library"), |path, leaf| {
                path.join(leaf)
            });
        std::fs::remove_file(trash_path).unwrap();
        let cache = fixture.service.root.path().join(format!("{id}.db3"));
        let token = CancellationToken::new();
        // A pending creation with this identity still owns the cache and identity evidence.
        let mut guard = fixture.service.lock(&token).unwrap();
        let mut registry = CollectionService::state(&mut guard).unwrap().clone();
        let record = registry.records[0].clone();
        registry.creations.push(CreationIntent {
            id,
            workspace: fixture.workspace.clone(),
            name: "other".into(),
            account: AccountIdentity {
                provider: "lichess".into(),
                account: "player".into(),
            },
            identity: None,
            folder: None,
        });
        let mut candidate = registry.clone();
        candidate.records.clear();
        fixture
            .service
            .remove_record_files(&record, vec![], &candidate, &token)
            .unwrap();
        assert!(cache.exists());
        assert!(fixture.service.root.path().join(&evidence).exists());
        candidate.creations.clear();
        let batch_id = Uuid::new_v4();
        let mut batch_record = record.clone();
        batch_record.pending = Some(
            serde_json::from_value(serde_json::json!({
                "id": batch_id, "source": source, "owned_source": null, "source_revision": "batch",
                "identity": null, "completed": false, "coverage": null
            }))
            .unwrap(),
        );
        let shared_batch = format!("{batch_id}-batch.pgn");
        std::fs::write(fixture.service.root.path().join(&shared_batch), b"batch").unwrap();
        let mut other = batch_record.clone();
        other.id = Uuid::new_v4();
        candidate.records.push(other);
        candidate.migrations.push(MigrationIntent {
            id: Uuid::new_v4(),
            workspace: fixture.workspace.clone(),
            database: original.database.clone().unwrap(),
            database_identity: (0, 0),
            database_revision: 0,
            source: Some(source.clone()),
            source_revision: None,
            choice: MigrationChoice::Database,
            account: None,
            destination_name: "migration".into(),
            archive_identity: None,
            archive_ready: false,
            source_archive_identity: None,
            export_identity: None,
            destination: None,
            destination_identity: None,
            collection: Some(id),
            original_collection: None,
        });
        fixture
            .service
            .remove_record_files(&batch_record, vec![], &candidate, &token)
            .unwrap();
        assert!(cache.exists());
        assert!(fixture.service.root.path().join(&evidence).exists());
        assert!(fixture.service.root.path().join(&shared_batch).exists());
        registry.creations.clear();
        registry.migrations = candidate.migrations;
        fixture.service.save(&mut guard, registry).unwrap();
        drop(guard);
        assert_eq!(fixture.list()[0].status, CollectionStatus::Trashed);
        fixture.restart();
        assert_eq!(fixture.list()[0].status, CollectionStatus::Trashed);
        let mut guard = fixture.service.lock(&token).unwrap();
        let mut registry = CollectionService::state(&mut guard).unwrap().clone();
        registry.migrations.clear();
        fixture.service.save(&mut guard, registry).unwrap();
        drop(guard);
        {
            let _fault = fs::scoped_test_removal_injector(Arc::new(fs::RemovalFault(
                fs::RemovalFaultPoint::BeforeTopOpen,
            )));
            assert_eq!(fixture.list()[0].status, CollectionStatus::Trashed);
        }
        assert!(fixture.list().is_empty());
        assert!(!cache.exists());
        assert!(!fixture.service.root.path().join(&evidence).exists());
    }

    struct EmptyMetadataRestoreCase {
        fixture: Fixture,
        collection: Uuid,
        archive: PathBuf,
        destination: DatabaseHandle,
        destination_path: PathBuf,
        expected_export: Vec<u8>,
    }

    impl EmptyMetadataRestoreCase {
        fn new() -> Self {
            let fixture = Fixture::new();
            let database = fixture.reference(
                "archive-source",
                &game(Some("789"), "c4 c5", "preserved archive annotation"),
            );
            let expected = fixture.create("expected-archive", "", WorkspaceFileType::Other);
            export_to_pgn_blocking(
                &fixture.state.pgn_path_authority,
                &fixture.state.database_repository,
                database.clone(),
                expected,
                None,
                &CancellationToken::new(),
            )
            .unwrap();
            let expected_export = std::fs::read(fixture.path("expected-archive")).unwrap();
            let intent = fixture.migration(database, None, MigrationChoice::Database);
            let archive = fixture
                .service
                .root
                .path()
                .join(format!("{}-original.db3", intent.id));
            let collection = fixture
                .service
                .migrate(
                    &fixture.state.pgn_path_authority,
                    &fixture.state.workspace_mutation,
                    intent,
                    &CancellationToken::new(),
                )
                .unwrap();
            let root_path = fixture.directory.path().join("databases");
            std::fs::create_dir(&root_path).unwrap();
            let root = fixture
                .state
                .pgn_path_authority
                .with_mut(|authority| {
                    authority.get_or_create_database_root(&root_path, "Databases", None)
                })
                .unwrap()
                .unwrap();
            // Use the same exclusive raw-file producer as create_workspace_database.
            let destination = crate::workspace_commands::create_workspace_database_blocking(
                &fixture.state.pgn_path_authority,
                root,
                "restored.db3".into(),
                crate::infra::path_authority::DatabaseCreateTarget::Root,
            )
            .unwrap();
            Self {
                fixture,
                collection: Uuid::parse_str(&collection.id).unwrap(),
                archive,
                destination,
                destination_path: root_path.join("restored.db3"),
                expected_export,
            }
        }

        fn read_metadata(&self) {
            let before = empty_metadata_file_snapshot(&self.destination_path);
            let result = get_db_info_blocking(
                &self.fixture.state.pgn_path_authority,
                &self.fixture.state.database_repository,
                self.destination.clone(),
            );
            let error = match result {
                Err(error) => error,
                Ok(_) => panic!("ordinary metadata unexpectedly initialized the restore target"),
            };
            let after = empty_metadata_file_snapshot(&self.destination_path);
            println!("empty restore target metadata before={before} after={after} error={error:?}");
            assert!(
                matches!(&error, Error::InvalidInput(message) if message == "Database has not been initialized yet"),
                "ordinary metadata changed the not-initialized error: {error:?}"
            );
        }

        fn restore(&self) -> Result<(), Error> {
            self.fixture.service.restore_archive(
                &self.fixture.state.pgn_path_authority,
                self.collection,
                &self.destination,
                &CancellationToken::new(),
            )
        }
    }

    fn empty_metadata_file_snapshot(path: &std::path::Path) -> serde_json::Value {
        let bytes = std::fs::read(path).unwrap();
        let sidecars: Vec<_> = ["-wal", "-shm", "-journal", ".integrity"]
            .into_iter()
            .map(|suffix| {
                let mut sidecar = path.as_os_str().to_os_string();
                sidecar.push(suffix);
                let bytes = match std::fs::read(&sidecar) {
                    Ok(bytes) => Some(bytes),
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
                    Err(error) => panic!("cannot inspect fixture sidecar {sidecar:?}: {error}"),
                };
                serde_json::json!({
                    "suffix": suffix,
                    "length": bytes.as_ref().map(Vec::len),
                    "header": bytes.as_ref().map(|bytes| &bytes[..bytes.len().min(32)]),
                })
            })
            .collect();
        serde_json::json!({
            "length": bytes.len(),
            "header": &bytes[..bytes.len().min(32)],
            "sidecars": sidecars,
        })
    }

    #[test]
    fn root_prerequisite_empty_metadata_preserves_restore_target_bytes() {
        let case = EmptyMetadataRestoreCase::new();
        let before = std::fs::read(&case.destination_path).unwrap();
        let snapshot_before = empty_metadata_file_snapshot(&case.destination_path);
        let target = resolve_database(
            &case.fixture.state.pgn_path_authority,
            &case.destination,
            PathOperation::DatabaseRead,
        )
        .unwrap();
        let identity_before = target.probe_current().unwrap().identity;
        let archive_before = std::fs::read(&case.archive).unwrap();
        assert!(
            before.is_empty(),
            "exclusive creation must produce raw empty bytes"
        );
        assert!(snapshot_before["sidecars"]
            .as_array()
            .unwrap()
            .iter()
            .all(|sidecar| sidecar["length"].is_null()));
        for _ in 0..3 {
            case.read_metadata();
            let after = std::fs::read(&case.destination_path).unwrap();
            assert_eq!(std::fs::read(&case.archive).unwrap(), archive_before);
            assert_eq!(
                after.len(),
                before.len(),
                "ordinary metadata changed the empty archive restore destination length"
            );
            assert_eq!(after, before, "ordinary metadata changed destination bytes");
            assert_eq!(target.probe_current().unwrap().identity, identity_before);
            assert_eq!(
                empty_metadata_file_snapshot(&case.destination_path),
                snapshot_before,
                "ordinary metadata created a SQLite or integrity sidecar"
            );
        }
    }

    #[test]
    fn root_prerequisite_empty_metadata_preserves_restore_target_for_same_handle_restore() {
        let mut case = EmptyMetadataRestoreCase::new();
        assert!(std::fs::read(&case.destination_path).unwrap().is_empty());
        let archive_before = std::fs::read(&case.archive).unwrap();
        for _ in 0..3 {
            case.read_metadata();
        }
        // Keep restoration separate so the byte-preservation failure cannot hide it.
        let restored = case.restore();
        println!("same-handle archive restoration after ordinary metadata: {restored:?}");
        assert_eq!(std::fs::read(&case.archive).unwrap(), archive_before);
        assert!(
            restored.is_ok(),
            "the same exclusively created handle must remain restorable after metadata: {restored:?}"
        );
        let exported = case
            .fixture
            .create("restored-export", "", WorkspaceFileType::Other);
        export_to_pgn_blocking(
            &case.fixture.state.pgn_path_authority,
            &case.fixture.state.database_repository,
            case.destination.clone(),
            exported,
            None,
            &CancellationToken::new(),
        )
        .unwrap();
        assert_eq!(
            std::fs::read(case.fixture.path("restored-export")).unwrap(),
            case.expected_export,
            "restoration must recover the actual archived games and annotations"
        );
        assert_eq!(std::fs::read(&case.archive).unwrap(), archive_before);
        let restored_before_retry = std::fs::read(&case.destination_path).unwrap();
        case.fixture.restart();
        for _ in 0..2 {
            case.restore().unwrap();
            assert_eq!(
                std::fs::read(&case.destination_path).unwrap(),
                restored_before_retry,
                "restart retry changed the completed restoration"
            );
            assert_eq!(std::fs::read(&case.archive).unwrap(), archive_before);
        }
    }

    #[test]
    fn root_prerequisite_empty_metadata_preserves_restore_target_nonempty_refusal() {
        let case = EmptyMetadataRestoreCase::new();
        let archive_before = std::fs::read(&case.archive).unwrap();
        let saved = b"existing destination bytes must survive archive restoration";
        std::fs::write(&case.destination_path, saved).unwrap();
        let result = case.restore();
        assert!(
            matches!(&result, Err(Error::Conflict(message)) if message == "archive restore requires an exclusively created empty database"),
            "nonempty destination must retain the restore guard: {result:?}"
        );
        assert_eq!(std::fs::read(&case.destination_path).unwrap(), saved);
        assert_eq!(std::fs::read(&case.archive).unwrap(), archive_before);
    }

    #[test]
    fn migration_database_choice_preserves_original_without_duplicate_active_versions() {
        let mut fixture = Fixture::new();
        let original = game(None, "e4 e5", "independent PGN version");
        let source = fixture.create("prior", &original, WorkspaceFileType::Tournament);
        let prior = fixture.list().pop().unwrap();
        let database = fixture.reference(
            "independent",
            &format!(
                "{}{}",
                game(None, "c4 c5", "database version"),
                game(None, "Nf3 Nf6", "second database game")
            ),
        );
        let original_before = fixture.directory.path().join("original-before.pgn");
        std::fs::copy(fixture.path("prior"), &original_before).unwrap();
        let before_listing = crate::file_workspace::collect_tree_for_test(
            &fixture.state.pgn_path_authority,
            &fixture.workspace,
            &CancellationToken::new(),
        )
        .unwrap()
        .0;
        let before_metadata = selected_metadata(&before_listing.entries, &source).unwrap();
        let expected_database = fixture.create("expected-database", "", WorkspaceFileType::Other);
        export_to_pgn_blocking(
            &fixture.state.pgn_path_authority,
            &fixture.state.database_repository,
            database.clone(),
            expected_database,
            None,
            &CancellationToken::new(),
        )
        .unwrap();
        let intent = fixture.migration(database, Some(source.clone()), MigrationChoice::Database);
        let chosen = fixture
            .service
            .migrate(
                &fixture.state.pgn_path_authority,
                &fixture.state.workspace_mutation,
                intent.clone(),
                &CancellationToken::new(),
            )
            .unwrap();
        fixture.restart();
        let listed = fixture.list();
        assert_eq!(
            std::fs::read(fixture.path("prior")).unwrap(),
            original.as_bytes()
        );
        assert_eq!(
            listed
                .iter()
                .filter(|c| matches!(c.status, CollectionStatus::Ready))
                .count(),
            1,
            "Database choice left both prior and chosen versions actively indexed"
        );
        let preserved = listed.iter().find(|c| c.id == prior.id).unwrap();
        assert!(matches!(
            preserved.status,
            CollectionStatus::PreservedOriginal
        ));
        assert!(preserved.database.is_none());
        assert_eq!(fixture.rows(&chosen).len(), 2);
        assert!(fixture
            .rows(&chosen)
            .iter()
            .any(|row| row.moves.contains("c4")));
        assert!(fixture
            .rows(&chosen)
            .iter()
            .any(|row| row.moves.contains("Nf3")));
        let archive = fixture
            .service
            .root
            .path()
            .join(format!("{}-original.pgn", intent.id));
        assert_eq!(std::fs::read(archive).unwrap(), original.as_bytes());
        let after_listing = crate::file_workspace::collect_tree_for_test(
            &fixture.state.pgn_path_authority,
            &fixture.workspace,
            &CancellationToken::new(),
        )
        .unwrap()
        .0;
        let after_metadata = selected_metadata(&after_listing.entries, &source).unwrap();
        assert_eq!(before_metadata.file_type, after_metadata.file_type);
        assert_eq!(before_metadata.tags, after_metadata.tags);
        let restored_path = fixture.directory.path().join("restored-original.db3");
        File::create(&restored_path).unwrap();
        let restored = DatabaseHandle::new(
            fixture
                .state
                .pgn_path_authority
                .with_mut(|authority| {
                    authority.get_or_create_persistent_file(
                        &restored_path,
                        "restored",
                        vec![
                            PathOperation::DatabaseCreate,
                            PathOperation::DatabaseRead,
                            PathOperation::DatabaseExport,
                        ],
                    )
                })
                .unwrap()
                .unwrap()
                .id,
        );
        fixture
            .service
            .restore_archive(
                &fixture.state.pgn_path_authority,
                Uuid::parse_str(&chosen.id).unwrap(),
                &restored,
                &CancellationToken::new(),
            )
            .unwrap();
        let restored_export = fixture.create("restored-export", "", WorkspaceFileType::Other);
        export_to_pgn_blocking(
            &fixture.state.pgn_path_authority,
            &fixture.state.database_repository,
            restored,
            restored_export,
            None,
            &CancellationToken::new(),
        )
        .unwrap();
        assert_eq!(
            std::fs::read(fixture.path("migrated")).unwrap(),
            std::fs::read(fixture.path("expected-database")).unwrap()
        );
        assert_eq!(
            std::fs::read(fixture.path("restored-export")).unwrap(),
            std::fs::read(fixture.path("expected-database")).unwrap()
        );
        if std::env::var_os("CHESSFABLE_LINKED_ARTIFACTS").is_some() {
            let disposition = fixture.directory.path().join("migration-disposition.json");
            let app = fixture.app();
            let query: GameQuery = serde_json::from_value(serde_json::json!({"position":{"fen":"rnbqkbnr/pppppppp/8/8/2P5/8/PP1PPPPP/RNBQKBNR b KQkq c3 0 1","type_":"exact"}})).unwrap();
            let searched = super::super::search::run_position_search(
                app.handle(),
                chosen.database.as_ref().unwrap(),
                query.clone(),
                "migration-original-search",
            )
            .unwrap();
            let refusal = match super::super::search::run_position_search(
                app.handle(),
                prior.database.as_ref().unwrap(),
                query,
                "migration-original-old-reference",
            ) {
                Err(error) => error,
                Ok(_) => panic!("preserved original reference search unexpectedly succeeded"),
            };
            let search_path = fixture.directory.path().join("migration-search.json");
            std::fs::write(&search_path, serde_json::to_vec(&searched).unwrap()).unwrap();
            std::fs::write(&disposition, serde_json::to_vec(&serde_json::json!({"collections":listed,"originalId":prior.id,"chosenId":chosen.id,"metadataBefore":before_metadata,"metadataAfter":after_metadata,"oldReferenceError":refusal})).unwrap()).unwrap();
            println!(
                "migration-original-artifacts {}",
                serde_json::json!({"migrationOriginal":fixture.path("prior"),"migrationOriginalBefore":original_before,"migrationChosen":fixture.path("migrated"),"migrationExpectedDatabase":fixture.path("expected-database"),"migrationArchiveExport":fixture.path("restored-export"),"migrationDisposition":disposition,"migrationSearch":search_path})
            );
            println!(
                "migration-original-artifact-directory {}",
                fixture.directory.keep().display()
            );
        }
    }

    #[tokio::test]
    async fn migration_original_waits_for_admitted_source_owner_and_preserves_winning_edit() {
        use tauri::Manager;
        let fixture = Fixture::new();
        let original = game(None, "e4 e5", "prior PGN");
        let source = fixture.create("prior", &original, WorkspaceFileType::Game);
        let prior = fixture.list().pop().unwrap();
        let database = fixture.reference("independent", &game(None, "c4 c5", "database"));
        let intent = fixture.migration(database, Some(source.clone()), MigrationChoice::Database);
        let (hook, entered, release) = pgn::BoundedHook::new();
        fixture
            .state
            .pgn_repository
            .set_edit_worker_hook(Some(hook))
            .unwrap();
        let app = fixture.app();
        let write = pgn::write_game(
            source,
            0,
            game(None, "Nf3 Nf6", "winning edit"),
            pgn::WriteExpectation::LinkedGame {
                stamp: pgn::game_stamp(original.as_bytes()),
                revision: prior.generation,
            },
            app.state::<AppState>(),
        );
        tokio::pin!(write);
        tokio::select! { result = &mut write => panic!("write did not enter its real publication barrier: {}", result.is_ok()), result = entered => result.unwrap() }
        let waiting = fixture
            .state
            .pgn_repository
            .observe_edit_lock_wait()
            .unwrap();
        let service = Arc::clone(&fixture.service);
        let authority = fixture.state.pgn_path_authority.clone();
        let mutation = Arc::clone(&fixture.state.workspace_mutation);
        let migration = tokio::task::spawn_blocking(move || {
            service.migrate(&authority, &mutation, intent, &CancellationToken::new())
        });
        tokio::pin!(migration);
        tokio::select! { result = &mut migration => panic!("migration bypassed the admitted original PGN edit owner: {}", result.unwrap().is_ok()), result = waiting => result.unwrap() }
        release.send(()).unwrap();
        let (write, migration) = tokio::join!(write, migration);
        write.unwrap();
        assert!(
            matches!(migration.unwrap(), Err(Error::StaleGame)),
            "migration failed to revalidate the winning source edit"
        );
        assert!(std::fs::read_to_string(fixture.path("prior"))
            .unwrap()
            .contains("Nf3"));
        assert_eq!(
            fixture
                .list()
                .iter()
                .filter(|c| c.status == CollectionStatus::Ready)
                .count(),
            1
        );
    }

    #[tokio::test]
    async fn migration_original_rejects_captured_linked_save_and_old_index_after_activation() {
        use tauri::Manager;
        let mut fixture = Fixture::new();
        let original = game(None, "e4 e5", "original");
        let source = fixture.create("prior", &original, WorkspaceFileType::Game);
        let prior = fixture.list().pop().unwrap();
        let rows = fixture.rows(&prior);
        let id = Uuid::parse_str(&prior.id).unwrap();
        let mut rebind =
            pgn::PgnCapabilityRebind::new(fixture.state.pgn_path_authority.clone(), &source);
        rebind.capture_binding().unwrap();
        let resolved = fixture
            .state
            .pgn_path_authority
            .with_mut(|authority| {
                authority.resolve(source.path_ref(), PathOperation::WritePgn, &[])
            })
            .unwrap()
            .unwrap();
        let lease = fixture.state.operations.accept("write_game").unwrap();
        let database = fixture.reference("independent", &game(None, "c4 c5", "database"));
        let intent = fixture.migration(database, Some(source.clone()), MigrationChoice::Database);
        fixture
            .service
            .migrate(
                &fixture.state.pgn_path_authority,
                &fixture.state.workspace_mutation,
                intent,
                &CancellationToken::new(),
            )
            .unwrap();
        let result = pgn::write_game_core(
            lease,
            resolved,
            0,
            game(None, "d4 d5", "dirty linked edit"),
            pgn::WriteExpectation::LinkedGame {
                stamp: pgn::game_stamp(original.as_bytes()),
                revision: prior.generation.clone(),
            },
            fixture.state.pgn_repository.clone(),
            Some(rebind),
        )
        .await;
        assert!(
            matches!(result, Err(Error::StaleGame)),
            "captured linked save published through original retirement"
        );
        let app = fixture.app();
        let fresh = pgn::write_game(
            source.clone(),
            0,
            game(None, "d4 d5", "old linked save admitted after activation"),
            pgn::WriteExpectation::LinkedGame {
                stamp: pgn::game_stamp(original.as_bytes()),
                revision: prior.generation.clone(),
            },
            app.state::<AppState>(),
        )
        .await;
        assert!(
            matches!(fresh, Err(Error::StaleGame)),
            "a newly admitted old linked save edited the preserved original"
        );
        drop(app);
        assert!(
            fixture
                .service
                .resolve_game(
                    &fixture.state.pgn_path_authority,
                    prior.database.as_ref().unwrap(),
                    rows[0].id,
                    rows[0].linked.as_ref(),
                    &CancellationToken::new()
                )
                .is_err(),
            "old linked result still opened as an active collection"
        );
        assert!(
            fixture
                .service
                .validate_result(
                    &fixture.state.pgn_path_authority,
                    prior.database.as_ref().unwrap(),
                    &Some(prior.generation)
                )
                .is_err(),
            "admitted old search results survived original retirement"
        );
        assert!(
            get_games_blocking(
                &fixture.state.pgn_path_authority,
                &fixture.state.database_repository,
                prior.database.clone().unwrap(),
                GameQuery::new(),
                &CancellationToken::new()
            )
            .is_err(),
            "old reference index remained searchable"
        );
        let descriptor = fixture
            .service
            .metadata_for_database(
                &fixture.state.pgn_path_authority,
                prior.database.as_ref().unwrap(),
                &CancellationToken::new(),
            )
            .unwrap()
            .unwrap();
        assert!(
            descriptor.status == CollectionStatus::PreservedOriginal
                && descriptor.database.is_none()
        );
        let record = fixture
            .service
            .record(id, &CancellationToken::new())
            .unwrap();
        let target = fixture.service.target(&record).unwrap();
        fixture
            .state
            .database_repository
            .close_and_invalidate(&target)
            .unwrap();
        std::fs::remove_file(target.path()).unwrap();
        fixture.restart();
        let preserved = fixture
            .list()
            .into_iter()
            .find(|c| c.id == prior.id)
            .unwrap();
        assert!(
            preserved.status == CollectionStatus::PreservedOriginal && preserved.database.is_none()
        );
        assert!(
            !target.path().exists(),
            "reconciliation recreated the preserved original's disposable cache"
        );
        crate::file_workspace::rename_workspace_file_blocking(
            fixture.workspace.clone(),
            source,
            "renamed-original".into(),
            WorkspaceMetadata {
                file_type: WorkspaceFileType::Game,
                tags: vec!["preserved".into()],
            },
            &fixture.state.pgn_path_authority,
            &fixture.state.workspace_mutation,
            &CancellationToken::new(),
        )
        .unwrap();
        fixture.restart();
        let renamed = fixture
            .list()
            .into_iter()
            .find(|c| c.id == prior.id)
            .unwrap();
        assert_eq!(renamed.name, "renamed-original.pgn");
        assert_eq!(renamed.status, CollectionStatus::PreservedOriginal);
        assert_eq!(
            std::fs::read(fixture.path("renamed-original")).unwrap(),
            original.as_bytes()
        );
    }

    #[test]
    fn migration_original_late_reconciliation_and_pre_activation_refusal_preserve_ownership() {
        struct RefuseRename;
        impl fs::AtomicWriterInjector for RefuseRename {
            fn inject(&self, point: fs::AtomicFileFaultPoint) -> std::io::Result<()> {
                if point == fs::AtomicFileFaultPoint::Rename {
                    Err(std::io::Error::other(
                        "migration original preactivation storage refusal",
                    ))
                } else {
                    Ok(())
                }
            }
        }
        for indexed in [false, true] {
            let mut fixture = Fixture::new();
            let original = game(None, "e4 e5", "prior PGN");
            let source = fixture.create("prior", &original, WorkspaceFileType::Game);
            if indexed {
                fixture.list();
            }
            let database = fixture.reference("independent", &game(None, "c4 c5", "database"));
            let intent = fixture.migration(database, Some(source), MigrationChoice::Database);
            let cancelled = CancellationToken::new();
            cancelled.cancel();
            assert!(matches!(
                fixture.service.migrate(
                    &fixture.state.pgn_path_authority,
                    &fixture.state.workspace_mutation,
                    intent.clone(),
                    &cancelled
                ),
                Err(Error::Cancellation)
            ));
            assert_eq!(
                CollectionService::state(
                    &mut fixture.service.lock(&CancellationToken::new()).unwrap()
                )
                .unwrap()
                .records
                .len(),
                usize::from(indexed)
            );
            let fault = fs::install_test_atomic_file_injector(Arc::new(RefuseRename));
            assert!(fixture
                .service
                .migrate(
                    &fixture.state.pgn_path_authority,
                    &fixture.state.workspace_mutation,
                    intent.clone(),
                    &CancellationToken::new()
                )
                .is_err());
            drop(fault);
            assert_eq!(
                CollectionService::state(
                    &mut fixture.service.lock(&CancellationToken::new()).unwrap()
                )
                .unwrap()
                .records
                .len(),
                usize::from(indexed)
            );
            let chosen = fixture
                .service
                .migrate(
                    &fixture.state.pgn_path_authority,
                    &fixture.state.workspace_mutation,
                    intent.clone(),
                    &CancellationToken::new(),
                )
                .unwrap();
            let saved = CollectionService::state(
                &mut fixture.service.lock(&CancellationToken::new()).unwrap(),
            )
            .unwrap()
            .migrations
            .iter()
            .find(|saved| saved.id == intent.id)
            .unwrap()
            .clone();
            fixture.restart();
            let repeated = fixture
                .service
                .migrate(
                    &fixture.state.pgn_path_authority,
                    &fixture.state.workspace_mutation,
                    saved,
                    &CancellationToken::new(),
                )
                .unwrap();
            assert_eq!(chosen.id, repeated.id);
            let listed = fixture.list();
            assert_eq!(
                listed
                    .iter()
                    .filter(|c| c.status == CollectionStatus::Ready)
                    .count(),
                1
            );
            assert_eq!(
                listed
                    .iter()
                    .filter(|c| c.status == CollectionStatus::PreservedOriginal)
                    .count(),
                1
            );
            assert_eq!(
                std::fs::read(fixture.path("prior")).unwrap(),
                original.as_bytes()
            );
        }
    }

    #[test]
    fn migration_original_refuses_existing_account_or_pending_ownership() {
        for account in [false, true] {
            let mut fixture = Fixture::new();
            let original = game(None, "e4 e5", "original");
            let source = fixture.create("prior", &original, WorkspaceFileType::Game);
            let prior = fixture.list().pop().unwrap();
            if account {
                fixture.account(&prior.id, "chesscom");
            } else {
                let incoming = fixture.create(
                    "pending",
                    &game(None, "d4 d5", "pending input"),
                    WorkspaceFileType::Other,
                );
                fixture
                    .service
                    .stage_batch(
                        &fixture.state.pgn_path_authority,
                        Uuid::parse_str(&prior.id).unwrap(),
                        incoming,
                        &CancellationToken::new(),
                    )
                    .unwrap();
            }
            let before = fixture
                .service
                .record(
                    Uuid::parse_str(&prior.id).unwrap(),
                    &CancellationToken::new(),
                )
                .unwrap();
            let database = fixture.reference("independent", &game(None, "c4 c5", "database"));
            let intent = fixture.migration(database, Some(source), MigrationChoice::Database);
            assert!(matches!(
                fixture.service.migrate(
                    &fixture.state.pgn_path_authority,
                    &fixture.state.workspace_mutation,
                    intent.clone(),
                    &CancellationToken::new()
                ),
                Err(Error::Conflict(_))
            ));
            assert!(!fixture.service.root.path().join(format!("{}-original.db3", intent.id)).exists(), "incompatible original ownership was discovered only after creating recovery artifacts");
            fixture.restart();
            let after = fixture
                .service
                .record(
                    Uuid::parse_str(&prior.id).unwrap(),
                    &CancellationToken::new(),
                )
                .unwrap();
            assert!(
                before.account == after.account
                    && before.pending == after.pending
                    && before.coverage_cursor_ms == after.coverage_cursor_ms
            );
            assert_eq!(
                fixture
                    .list()
                    .iter()
                    .filter(|c| c.status == CollectionStatus::Ready)
                    .count(),
                1
            );
            assert_eq!(
                std::fs::read(fixture.path("prior")).unwrap(),
                original.as_bytes()
            );
        }
    }

    /// A migration that stopped after its real export and before activation: the original's
    /// collection, the migration and the original's text.
    fn stopped_before_activation(
        fixture: &mut Fixture,
    ) -> (CollectionDescriptor, MigrationIntent, String) {
        struct RefuseActivation {
            registry: PathBuf,
            intent: Uuid,
        }
        impl fs::AtomicWriterInjector for RefuseActivation {
            fn inject(&self, point: fs::AtomicFileFaultPoint) -> std::io::Result<()> {
                if point == fs::AtomicFileFaultPoint::Rename {
                    let current: Registry = serde_json::from_slice(&std::fs::read(&self.registry)?)
                        .map_err(std::io::Error::other)?;
                    if current.migrations.iter().any(|intent| {
                        intent.id == self.intent
                            && intent.destination.is_some()
                            && intent.collection.is_none()
                    }) {
                        return Err(std::io::Error::other(
                            "refuse after real export and before activation",
                        ));
                    }
                }
                Ok(())
            }
        }
        let original = game(None, "e4 e5", "prior PGN");
        let source = fixture.create("prior", &original, WorkspaceFileType::Game);
        let prior = fixture.list().pop().unwrap();
        let database = fixture.reference("independent", &game(None, "c4 c5", "database"));
        let intent = fixture.migration(database, Some(source), MigrationChoice::Database);
        let fault = fs::install_test_atomic_file_injector(Arc::new(RefuseActivation {
            registry: fixture.service.root.path().join(REGISTRY),
            intent: intent.id,
        }));
        assert!(fixture
            .service
            .migrate(
                &fixture.state.pgn_path_authority,
                &fixture.state.workspace_mutation,
                intent.clone(),
                &CancellationToken::new()
            )
            .is_err());
        drop(fault);
        assert!(
            fixture.path("migrated").exists(),
            "fixture did not reach a real prepared export"
        );
        fixture.restart();
        (prior, intent, original)
    }

    /// The prepared export of an unfinished migration belongs to that migration, which still names
    /// the old folder, so its record does not follow the file into the replaced one.
    #[test]
    fn an_unfinished_migration_keeps_its_prepared_collection_in_the_old_folder() {
        let mut fixture = Fixture::new();
        let (prior, _, _) = stopped_before_activation(&mut fixture);
        let prepared = fixture
            .list()
            .into_iter()
            .find(|current| current.id != prior.id)
            .unwrap();
        let old = fixture.workspace.clone();
        let copy = copy_library(&fixture, "copy");
        register_replacement(&mut fixture, &copy, false);
        let listed = fixture.list();
        assert!(listed.iter().any(|current| current.id == prior.id));
        assert!(listed.iter().all(|current| current.id != prepared.id));
        let record = fixture
            .service
            .record(
                Uuid::parse_str(&prepared.id).unwrap(),
                &CancellationToken::new(),
            )
            .unwrap();
        assert_eq!(record.workspace, old);
    }

    #[tokio::test]
    async fn migration_original_pre_activation_export_cannot_become_a_second_active_version() {
        use tauri::Manager;
        let mut fixture = Fixture::new();
        let (prior, intent, original) = stopped_before_activation(&mut fixture);
        let pending = fixture.list();
        assert_eq!(
            pending
                .iter()
                .filter(|c| c.status == CollectionStatus::Ready)
                .count(),
            1,
            "preactivation export became a second active version before migration committed"
        );
        assert!(pending
            .iter()
            .any(|c| c.id == prior.id && c.status == CollectionStatus::Ready));
        assert_eq!(
            std::fs::read(fixture.path("prior")).unwrap(),
            original.as_bytes()
        );
        let prepared = pending.iter().find(|entry| entry.id != prior.id).unwrap();
        let prepared_id = prepared.id.clone();
        assert_eq!(prepared.status, CollectionStatus::Retired);
        let exported = std::fs::read(fixture.path("migrated")).unwrap();
        let app = fixture.app();
        let attempted = pgn::write_game(
            prepared.file.clone(),
            1,
            game(None, "d4 d5", "edit before migration activation"),
            pgn::WriteExpectation::Append,
            app.state::<AppState>(),
        )
        .await;
        assert!(
            matches!(attempted, Err(Error::StaleGame)),
            "a prepared migration export admitted a source mutation before activation"
        );
        drop(app);
        assert_eq!(std::fs::read(fixture.path("migrated")).unwrap(), exported);
        assert_eq!(
            std::fs::read(fixture.path("prior")).unwrap(),
            original.as_bytes()
        );
        let saved =
            CollectionService::state(&mut fixture.service.lock(&CancellationToken::new()).unwrap())
                .unwrap()
                .migrations
                .iter()
                .find(|saved| saved.id == intent.id)
                .unwrap()
                .clone();
        let activated = fixture
            .service
            .migrate(
                &fixture.state.pgn_path_authority,
                &fixture.state.workspace_mutation,
                saved,
                &CancellationToken::new(),
            )
            .unwrap();
        assert_eq!(
            activated.id, prepared_id,
            "retry replaced the prepared collection identity"
        );
        assert_eq!(std::fs::read(fixture.path("migrated")).unwrap(), exported);
        assert_eq!(
            fixture
                .list()
                .iter()
                .filter(|c| c.status == CollectionStatus::Ready)
                .count(),
            1
        );
    }

    async fn reselect_after_legacy_match(
        fixture: &mut Fixture,
        selected_body: &str,
        drop_cache: bool,
    ) -> (CollectionDescriptor, FileWorkspaceHandle) {
        use tauri::Manager;
        let original = game(None, "e4 e5", "legacy annotation");
        fixture.create("source", &original, WorkspaceFileType::Game);
        let collection = fixture.list().pop().unwrap();
        let id = Uuid::parse_str(&collection.id).unwrap();
        fixture.account(&collection.id, "chesscom");
        let incoming = fixture.create(
            "incoming",
            &game(Some("123"), "e4 e5", "provider annotation"),
            WorkspaceFileType::Other,
        );
        let first = Arc::clone(&fixture.service)
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                id,
                incoming.clone(),
                CancellationToken::new(),
            )
            .await
            .unwrap();
        assert_eq!(first.appended, 0);
        assert!(first.committed && first.index_ready && first.durability_confirmed);
        assert_eq!(
            std::fs::read(fixture.path("source")).unwrap(),
            original.as_bytes()
        );
        let before = fixture
            .service
            .record(id, &CancellationToken::new())
            .unwrap();
        let selected = fixture.create("selected", selected_body, WorkspaceFileType::Other);
        let app = fixture.app();
        let selected_collection = reselect_linked_collection(
            collection.id,
            fixture.workspace.clone(),
            selected,
            app.state::<AppState>(),
        )
        .await
        .unwrap();
        drop(app);
        fixture.restart();
        let current = fixture
            .service
            .record(id, &CancellationToken::new())
            .unwrap();
        assert_eq!(current.source_epoch, before.source_epoch + 1);
        assert_eq!(current.file, selected_collection.file);
        if drop_cache {
            let target = fixture.service.target(&current).unwrap();
            fixture
                .service
                .repository
                .close_and_invalidate(&target)
                .unwrap();
            fixture
                .state
                .database_repository
                .close_and_invalidate(&target)
                .unwrap();
            std::fs::remove_file(target.path()).unwrap();
        }
        assert_eq!(
            std::fs::read(fixture.path("source")).unwrap(),
            original.as_bytes()
        );
        assert_eq!(
            std::fs::read(fixture.path("selected")).unwrap(),
            selected_body.as_bytes()
        );
        (selected_collection, incoming)
    }

    #[tokio::test]
    async fn native_repair_reselection_explicit_identity_survives_restart_and_cache_loss() {
        for drop_cache in [false, true] {
            let mut fixture = Fixture::new();
            let selected_body = game(Some("123"), "e4 e5", "selected annotation")
                .replace("Collection fixture", "Selected explicit identity");
            let (collection, incoming) =
                reselect_after_legacy_match(&mut fixture, &selected_body, drop_cache).await;
            let id = Uuid::parse_str(&collection.id).unwrap();
            let result = Arc::clone(&fixture.service)
                .append_batch(
                    fixture.state.pgn_path_authority.clone(),
                    id,
                    incoming,
                    CancellationToken::new(),
                )
                .await;
            // Assert preservation before checking the outcome so the original red also proves it.
            assert_eq!(
                std::fs::read(fixture.path("source")).unwrap(),
                game(None, "e4 e5", "legacy annotation").as_bytes()
            );
            assert_eq!(
                std::fs::read(fixture.path("selected")).unwrap(),
                selected_body.as_bytes()
            );
            assert_eq!(
                std::fs::read(fixture.path("incoming")).unwrap(),
                game(Some("123"), "e4 e5", "provider annotation").as_bytes()
            );
            assert!(result.is_ok(), "current explicit ID123 was blocked by obsolete legacy binding, cache removed={drop_cache}: {:?}", result.err());
            let outcome = result.unwrap();
            assert_eq!(
                outcome.appended, 0,
                "explicit current identity was appended twice"
            );
            assert!(outcome.committed && outcome.index_ready && outcome.durability_confirmed);
            let current = fixture
                .service
                .describe(
                    &fixture.state.pgn_path_authority,
                    &fixture
                        .service
                        .record(id, &CancellationToken::new())
                        .unwrap(),
                    &CancellationToken::new(),
                )
                .unwrap();
            let rows = fixture.rows(&current);
            assert_eq!(rows.len(), 1);
            assert_eq!(rows[0].event, "Selected explicit identity");
            assert_eq!(
                rows[0].linked.as_ref().unwrap().generation,
                current.generation
            );
            assert!(fixture
                .service
                .record(id, &CancellationToken::new())
                .unwrap()
                .pending
                .is_none());
        }
    }

    #[tokio::test]
    async fn native_repair_reselection_retains_legacy_conflicts_and_accepts_written_ids() {
        let matching = game(Some("123"), "e4 e5", "selected known identity");
        let conflicting = game(Some("123"), "d4 d5", "conflicting known identity");
        for (case, selected_body, incoming_moves, present) in [
            (
                "new ID-less binding",
                game(None, "e4 e5", "legacy annotation"),
                "e4 e5",
                false,
            ),
            (
                "written ID stored twice",
                format!("{matching}{matching}"),
                "e4 e5",
                true,
            ),
            (
                "written ID with other moves than the download",
                conflicting.clone(),
                "e4 e5",
                true,
            ),
            (
                "written ID with other moves than the evidence",
                conflicting.clone(),
                "d4 d5",
                true,
            ),
            (
                "written ID stored in two versions",
                format!("{matching}{conflicting}"),
                "e4 e5",
                true,
            ),
            (
                "distinct known identity",
                game(Some("456"), "e4 e5", "distinct known game"),
                "e4 e5",
                false,
            ),
        ] {
            let mut fixture = Fixture::new();
            let (collection, _) =
                reselect_after_legacy_match(&mut fixture, &selected_body, true).await;
            let id = Uuid::parse_str(&collection.id).unwrap();
            let incoming_body = game(Some("123"), incoming_moves, "overlap annotation");
            let incoming = fixture.create("overlap", &incoming_body, WorkspaceFileType::Other);
            let result = Arc::clone(&fixture.service)
                .append_batch(
                    fixture.state.pgn_path_authority.clone(),
                    id,
                    incoming,
                    CancellationToken::new(),
                )
                .await;
            // An ID written in the selected file needs no legacy evidence (d-20261222-10).
            if present {
                assert_eq!(result.unwrap().appended, 0, "{case}");
            } else {
                assert!(
                    matches!(result, Err(Error::Conflict(_))),
                    "{case} silently reused obsolete legacy identity"
                );
            }
            assert_eq!(
                std::fs::read(fixture.path("source")).unwrap(),
                game(None, "e4 e5", "legacy annotation").as_bytes(),
                "{case}"
            );
            assert_eq!(
                std::fs::read(fixture.path("selected")).unwrap(),
                selected_body.as_bytes(),
                "{case}"
            );
            assert_eq!(
                std::fs::read(fixture.path("incoming")).unwrap(),
                game(Some("123"), "e4 e5", "provider annotation").as_bytes(),
                "{case}"
            );
            assert_eq!(
                std::fs::read(fixture.path("overlap")).unwrap(),
                incoming_body.as_bytes(),
                "{case}"
            );
            if present {
                assert_batch_complete(&fixture, id);
                continue;
            }
            let pending = fixture
                .service
                .record(id, &CancellationToken::new())
                .unwrap()
                .pending
                .unwrap();
            let staged = fixture
                .service
                .root
                .path()
                .join(format!("{}-batch.pgn", pending.id));
            assert_eq!(
                std::fs::read(staged).unwrap(),
                incoming_body.as_bytes(),
                "pending input lost for {case}"
            );
        }
    }

    #[tokio::test]
    async fn native_repair_legacy_assignment_survives_restart_cache_loss_and_annotations() {
        let mut fixture = Fixture::new();
        let original = game(None, "e4 e5", "legacy annotation");
        fixture.create("source", &original, WorkspaceFileType::Game);
        let collection = fixture.list().pop().unwrap();
        let id = Uuid::parse_str(&collection.id).unwrap();
        fixture.account(&collection.id, "chesscom");
        let first = fixture.create(
            "first",
            &game(Some("123"), "e4 e5", "provider"),
            WorkspaceFileType::Other,
        );
        let outcome = Arc::clone(&fixture.service)
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                id,
                first,
                CancellationToken::new(),
            )
            .await
            .unwrap();
        assert_eq!(outcome.appended, 0);
        assert!(outcome.committed && outcome.index_ready);
        assert_eq!(
            std::fs::read(fixture.path("source")).unwrap(),
            original.as_bytes()
        );
        fixture.restart();
        let record = fixture
            .service
            .record(id, &CancellationToken::new())
            .unwrap();
        let target = fixture.service.target(&record).unwrap();
        fixture
            .state
            .database_repository
            .close_and_invalidate(&target)
            .unwrap();
        std::fs::remove_file(target.path()).unwrap();
        let annotated = original.replace("legacy annotation", "user changed annotation");
        std::fs::write(fixture.path("source"), &annotated).unwrap();
        fixture.list();
        let second = fixture.create(
            "second",
            &game(Some("456"), "e4 e5", "different known game"),
            WorkspaceFileType::Other,
        );
        let outcome = Arc::clone(&fixture.service)
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                id,
                second,
                CancellationToken::new(),
            )
            .await
            .unwrap();
        assert_eq!(
            outcome.appended, 1,
            "a second known ID reused the assigned legacy occurrence"
        );
        let bytes = std::fs::read(fixture.path("source")).unwrap();
        assert!(bytes.starts_with(annotated.as_bytes()));
        assert!(String::from_utf8_lossy(&bytes).contains("/456"));
        assert_eq!(fixture.rows(&fixture.list().pop().unwrap()).len(), 2);
    }

    #[test]
    fn native_repair_conversion_refuses_verified_linked_alias_without_cache() {
        let fixture = Fixture::new();
        let source = fixture.create(
            "source",
            &game(None, "e4 e5", "library"),
            WorkspaceFileType::Game,
        );
        let collection = fixture.list().pop().unwrap();
        let record = fixture
            .service
            .record(
                Uuid::parse_str(&collection.id).unwrap(),
                &CancellationToken::new(),
            )
            .unwrap();
        let cache = fixture.service.target(&record).unwrap();
        fixture
            .state
            .database_repository
            .close_and_invalidate(&cache)
            .unwrap();
        std::fs::remove_file(cache.path()).unwrap();
        let alias = FileWorkspaceHandle::new(
            fixture
                .state
                .pgn_path_authority
                .with_mut(|authority| {
                    authority.grant_dialog_operations(
                        &fixture.path("source"),
                        "Fresh picker",
                        PathClass::BoundedDialogGrant,
                        vec![PathOperation::ReadPgn],
                        Duration::from_secs(60),
                        4,
                    )
                })
                .unwrap()
                .unwrap(),
        );
        let external = fixture.create(
            "external",
            &game(None, "d4 d5", "external"),
            WorkspaceFileType::Other,
        );
        let target = fixture.reference("reference", &game(None, "Nf3 Nf6", "existing"));
        let result = convert_pgn_blocking(
            &fixture.state.pgn_path_authority,
            &fixture.state.database_repository,
            &fixture.state.search_cache,
            vec![external, alias],
            target.clone(),
            None,
            fixture.app().handle().clone(),
            "reference".into(),
            None,
            "native-repair-mixed".into(),
            &CancellationToken::new(),
        );
        assert!(
            matches!(result, Err(Error::Conflict(_))),
            "mixed conversion admitted linked source {source:?}"
        );
        let target = resolve_database(
            &fixture.state.pgn_path_authority,
            &target,
            PathOperation::DatabaseRead,
        )
        .unwrap();
        let count: i64 = games::table
            .count()
            .get_result(
                &mut *fixture
                    .state
                    .database_repository
                    .connection(&target, None)
                    .unwrap(),
            )
            .unwrap();
        assert_eq!(
            count, 1,
            "mixed-source refusal changed the reference database"
        );
    }

    #[test]
    fn native_repair_second_migration_preserves_first_retirement_and_archive() {
        let fixture = Fixture::new();
        let source = fixture.create(
            "source",
            &game(None, "e4 e5", "source"),
            WorkspaceFileType::Game,
        );
        let automatic = fixture.list().pop().unwrap();
        let first = fixture.reference("first-db", &game(None, "d4 d5", "first"));
        let intent = fixture.migration(first.clone(), Some(source.clone()), MigrationChoice::Pgn);
        let first_intent = intent.clone();
        let collection = fixture
            .service
            .migrate(
                &fixture.state.pgn_path_authority,
                &fixture.state.workspace_mutation,
                intent,
                &CancellationToken::new(),
            )
            .unwrap();
        assert_eq!(
            collection.id, automatic.id,
            "first pairing replaced the automatically indexed collection identity"
        );
        let second = fixture.reference("second-db", &game(None, "Nf3 Nf6", "second"));
        let intent = fixture.migration(second, Some(source), MigrationChoice::Pgn);
        let archive = format!("{}-original.db3", intent.id);
        let result = fixture.service.migrate(
            &fixture.state.pgn_path_authority,
            &fixture.state.workspace_mutation,
            intent,
            &CancellationToken::new(),
        );
        assert!(
            matches!(result, Err(Error::Conflict(_))),
            "second migration replaced the first retirement"
        );
        assert!(
            entry_identity_at(
                fixture.service.root.descriptor(),
                OsStr::new(&archive),
                false
            )
            .is_err_and(|error| error.is_missing_entry()),
            "refused migration created an archive"
        );
        assert!(fixture
            .service
            .guard_database(&first, PathOperation::DatabaseMutate)
            .is_err());
        let record = fixture
            .service
            .record(
                Uuid::parse_str(&collection.id).unwrap(),
                &CancellationToken::new(),
            )
            .unwrap();
        assert_eq!(record.retired_database, Some(first));
        let completed =
            CollectionService::state(&mut fixture.service.lock(&CancellationToken::new()).unwrap())
                .unwrap()
                .migrations
                .iter()
                .find(|intent| intent.id == first_intent.id)
                .unwrap()
                .clone();
        assert_eq!(
            fixture
                .service
                .migrate(
                    &fixture.state.pgn_path_authority,
                    &fixture.state.workspace_mutation,
                    completed,
                    &CancellationToken::new()
                )
                .unwrap()
                .id,
            collection.id
        );
    }

    #[test]
    fn native_repair_current_record_keeps_newer_registry_state() {
        let fixture = Fixture::new();
        fixture.create(
            "source",
            &game(None, "e4 e5", "original"),
            WorkspaceFileType::Game,
        );
        let collection = fixture.list().pop().unwrap();
        let id = Uuid::parse_str(&collection.id).unwrap();
        let replacement = fixture.path("replacement");
        std::fs::write(&replacement, game(None, "d4 d5", "external replacement")).unwrap();
        std::fs::rename(&replacement, fixture.path("source")).unwrap();
        let service = Arc::clone(&fixture.service);
        crate::file_workspace::set_workspace_listing_pre_register_hook(Some(Box::new(move || {
            let token = CancellationToken::new();
            let mut guard = service.lock(&token).unwrap();
            let mut registry = CollectionService::state(&mut guard).unwrap().clone();
            let current = registry
                .records
                .iter_mut()
                .find(|record| record.id == id)
                .unwrap();
            current.coverage_cursor_ms = Some(123456);
            current.account = Some(AccountIdentity {
                provider: "chesscom".into(),
                account: "newer".into(),
            });
            service.save(&mut guard, registry).unwrap();
        })));
        let result = fixture.service.current_record(
            &fixture.state.pgn_path_authority,
            id,
            &CancellationToken::new(),
        );
        crate::file_workspace::set_workspace_listing_pre_register_hook(None);
        let record = result.unwrap();
        assert_eq!(
            record.coverage_cursor_ms,
            Some(123456),
            "source reconciliation overwrote newer coverage"
        );
        assert_eq!(
            record.account.as_ref().unwrap().account,
            "newer",
            "source reconciliation overwrote newer account"
        );
        assert_eq!(
            fixture
                .service
                .record(id, &CancellationToken::new())
                .unwrap()
                .coverage_cursor_ms,
            Some(123456)
        );
    }

    #[tokio::test]
    async fn nested_collection_discovery_and_replacement_rebind_use_relative_locator() {
        use tauri::Manager;
        let mut fixture = Fixture::new();
        let root_body = game(None, "e4 e5", "same basename at root");
        let root_file = fixture.create("games", &root_body, WorkspaceFileType::Game);
        let app = fixture.app();
        let nested = crate::file_workspace::create_workspace_directory(
            fixture.workspace.clone(),
            fixture.workspace.clone(),
            "nested".into(),
            app.state::<AppState>(),
        )
        .await
        .unwrap();
        let deep = crate::file_workspace::create_workspace_directory(
            fixture.workspace.clone(),
            nested.handle,
            "deep".into(),
            app.state::<AppState>(),
        )
        .await
        .unwrap();
        let original = game(None, "d4 d5", "nested source");
        let nested_file = crate::file_workspace::create_workspace_file_blocking(
            fixture.workspace.clone(),
            deep.handle,
            "games".into(),
            WorkspaceMetadata {
                file_type: WorkspaceFileType::Tournament,
                tags: vec!["nested annotation".into()],
            },
            WorkspaceFileContent::Text {
                pgn: original.clone(),
            },
            &fixture.state.pgn_path_authority,
            &fixture.state.workspace_mutation,
            &fixture.state.pgn_repository,
            &CancellationToken::new(),
        )
        .unwrap()
        .handle;
        drop(app);
        let source = fixture
            .directory
            .path()
            .join("library/nested/deep/games.pgn");
        let sidecar = source.with_file_name(
            authority::workspace_sidecar_leaf(source.file_name().unwrap()).unwrap(),
        );
        let metadata = std::fs::read(&sidecar).unwrap();
        let listed = fixture.list();
        assert_eq!(listed.len(), 2);
        let collection = listed
            .iter()
            .find(|entry| entry.file == nested_file)
            .unwrap();
        let root = listed.iter().find(|entry| entry.file == root_file).unwrap();
        assert_ne!(collection.id, root.id);
        assert_eq!(collection.status, CollectionStatus::Ready);
        assert!(fixture.rows(collection)[0].moves.contains("d4"));
        let id = Uuid::parse_str(&collection.id).unwrap();
        let held_source = File::open(&source).unwrap();
        let original_identity = authority::opened_file_identity(&held_source).unwrap();
        let replacement = game(None, "c4 c5", "replacement at the nested locator");
        let temporary = fixture.directory.path().join("replacement.pgn");
        std::fs::write(&temporary, &replacement).unwrap();
        std::fs::rename(temporary, &source).unwrap();
        // No listing before this: current_record itself has to bring the record up to date.
        let rebound = fixture
            .service
            .current_record(
                &fixture.state.pgn_path_authority,
                id,
                &CancellationToken::new(),
            )
            .unwrap();
        assert_eq!(rebound.id, id);
        assert_eq!(
            rebound.locator,
            vec![
                OsString::from("nested"),
                OsString::from("deep"),
                OsString::from("games.pgn")
            ]
        );
        assert_ne!(rebound.identity, original_identity);
        let current = fixture
            .service
            .describe(
                &fixture.state.pgn_path_authority,
                &rebound,
                &CancellationToken::new(),
            )
            .unwrap();
        assert_eq!(current.status, CollectionStatus::Ready);
        assert_eq!(fixture.rows(&current).len(), 1);
        assert!(fixture.rows(&current)[0].moves.contains("c4"));
        fixture.restart();
        for _ in 0..2 {
            let current = fixture.list();
            assert_eq!(current.len(), 2);
            assert!(
                current
                    .iter()
                    .any(|entry| entry.id == id.to_string()
                        && entry.status == CollectionStatus::Ready)
            );
            assert!(current
                .iter()
                .any(|entry| entry.id == root.id && entry.file == root_file));
            assert_eq!(std::fs::read(&source).unwrap(), replacement.as_bytes());
            assert_eq!(std::fs::read(&sidecar).unwrap(), metadata);
            assert_eq!(
                std::fs::read(fixture.path("games")).unwrap(),
                root_body.as_bytes()
            );
        }
    }

    #[tokio::test]
    async fn native_repair_reselection_waits_for_admitted_pgn_publication() {
        use tauri::Manager;
        let fixture = Fixture::new();
        let original = game(None, "e4 e5", "original");
        let old = fixture.create("source", &original, WorkspaceFileType::Game);
        let collection = fixture.list().pop().unwrap();
        let selected = fixture.create(
            "selected",
            &game(None, "d4 d5", "selected"),
            WorkspaceFileType::Other,
        );
        let (hook, entered, release) = pgn::BoundedHook::new();
        fixture
            .state
            .pgn_repository
            .set_edit_worker_hook(Some(hook))
            .unwrap();
        let app = fixture.app();
        let write = pgn::write_game(
            old,
            0,
            game(None, "Nf3 Nf6", "admitted write"),
            pgn::WriteExpectation::LinkedGame {
                stamp: pgn::game_stamp(original.as_bytes()),
                revision: collection.generation,
            },
            app.state::<AppState>(),
        );
        tokio::pin!(write);
        tokio::select! { result = &mut write => panic!("write did not enter publication barrier: {}", result.is_ok()), result = entered => result.unwrap() }
        let waiting = fixture
            .state
            .pgn_repository
            .observe_edit_lock_wait()
            .unwrap();
        let mut acquired = fixture
            .state
            .pgn_repository
            .observe_edit_lock_acquired()
            .unwrap();
        let selection = reselect_linked_collection(
            collection.id,
            fixture.workspace.clone(),
            selected,
            app.state::<AppState>(),
        );
        tokio::pin!(selection);
        tokio::select! { result = &mut selection => panic!("source reselection bypassed the admitted PGN edit owner: completed {}", result.is_ok()), result = waiting => result.unwrap() }
        // Poll the actual selection admission while the write future still retains its owner.
        // The acquired signal runs before queued native work, so gateway load cannot mask it.
        let mut completed_selection = None;
        let bypassed_owner = std::future::poll_fn(|context| {
            use std::future::Future;
            if let std::task::Poll::Ready(result) = selection.as_mut().poll(context) {
                completed_selection = Some(result);
            }
            std::task::Poll::Ready(acquired.try_recv().is_ok())
        })
        .await;
        release.send(()).unwrap();
        let (write, selection) = if let Some(selection) = completed_selection {
            (write.await, selection)
        } else {
            tokio::join!(write, selection)
        };
        assert!(
            !bypassed_owner,
            "source reselection bypassed the admitted PGN edit owner"
        );
        assert!(
            write.is_ok(),
            "admitted PGN publication lost its binding before reselection"
        );
        selection.unwrap();
        assert!(std::fs::read_to_string(fixture.path("source"))
            .unwrap()
            .contains("Nf3"));
    }

    /// Both change the type of a file whose versions already name another one.
    #[tokio::test]
    async fn a_type_changed_for_a_collection_reaches_the_files_versions() {
        use crate::file_workspace::WorkspaceMetadata;
        use tauri::Manager;
        for reselect in [true, false] {
            let fixture = Fixture::new();
            let versions = fixture.version_history();
            let body = game(None, "e4 e5", "versioned");
            let file = fixture.create("versioned", &body, WorkspaceFileType::Repertoire);
            let key = fixture
                .state
                .pgn_path_authority
                .with_mut(|authority| authority.practice_storage_key(file.path_ref()))
                .unwrap()
                .unwrap();
            versions
                .capture(
                    &key,
                    crate::version_history::store::VersionKind::Pgn,
                    "versioned.pgn",
                    crate::version_history::store::CaptureMode::Forced,
                    crate::version_history::store::VersionReason::Edit,
                    None,
                    crate::version_history::store::bytes_writer(body.clone(), 1),
                )
                .unwrap();
            if reselect {
                fixture.create("source", &body, WorkspaceFileType::Game);
                let collection = fixture.list().pop().unwrap();
                let app = fixture.app();
                reselect_linked_collection(
                    collection.id,
                    fixture.workspace.clone(),
                    file,
                    app.state::<AppState>(),
                )
                .await
                .unwrap();
            } else {
                let database = fixture.reference("reference", &body);
                let intent = fixture.migration(database, Some(file), MigrationChoice::Pgn);
                fixture
                    .service
                    .migrate(
                        &fixture.state.pgn_path_authority,
                        &fixture.state.workspace_mutation,
                        intent,
                        &CancellationToken::new(),
                    )
                    .unwrap();
            }
            let summaries = versions.summaries().unwrap();
            assert_eq!(summaries.len(), 1);
            assert_eq!(
                summaries[0].metadata,
                Some(WorkspaceMetadata {
                    file_type: WorkspaceFileType::Game,
                    tags: vec!["preserved".into()],
                }),
                "reselected: {reselect}"
            );
        }
    }

    #[tokio::test]
    async fn native_repair_reselection_keeps_pending_and_coverage_published_while_waiting() {
        use tauri::Manager;
        let fixture = Fixture::new();
        fixture.create(
            "source",
            &game(None, "e4 e5", "old"),
            WorkspaceFileType::Game,
        );
        let collection = fixture.list().pop().unwrap();
        let id = Uuid::parse_str(&collection.id).unwrap();
        let new_source = fixture.create(
            "selected",
            &game(None, "d4 d5", "selected"),
            WorkspaceFileType::Other,
        );
        let incoming = fixture.create(
            "incoming",
            &game(None, "Nf3 Nf6", "pending"),
            WorkspaceFileType::Other,
        );
        let owner = fixture
            .state
            .pgn_repository
            .collection_edit_lock(id)
            .unwrap();
        let guard = owner.lock().await;
        let entered = fixture
            .state
            .pgn_repository
            .observe_edit_lock_wait()
            .unwrap();
        let app = fixture.app();
        let selection = reselect_linked_collection(
            collection.id,
            fixture.workspace.clone(),
            new_source,
            app.state::<AppState>(),
        );
        tokio::pin!(selection);
        tokio::select! {
            result = &mut selection => panic!("reselection bypassed held edit owner: {}", result.is_ok()),
            result = entered => result.unwrap(),
        }
        let pending = fixture
            .service
            .stage_batch(
                &fixture.state.pgn_path_authority,
                id,
                incoming,
                &CancellationToken::new(),
            )
            .unwrap();
        {
            let mut state = fixture.service.lock(&CancellationToken::new()).unwrap();
            let mut registry = CollectionService::state(&mut state).unwrap().clone();
            registry
                .records
                .iter_mut()
                .find(|record| record.id == id)
                .unwrap()
                .coverage_cursor_ms = Some(98765);
            fixture.service.save(&mut state, registry).unwrap();
        }
        drop(guard);
        selection.await.unwrap();
        let record = fixture
            .service
            .record(id, &CancellationToken::new())
            .unwrap();
        assert_eq!(
            record.pending.as_ref().map(|pending| pending.id),
            Some(pending.id),
            "reselection erased the newer pending batch"
        );
        assert_eq!(
            record.coverage_cursor_ms,
            Some(98765),
            "reselection erased newer coverage"
        );
    }

    #[tokio::test]
    async fn native_repair_held_old_source_append_refuses_after_explicit_reselection() {
        use tauri::Manager;
        let fixture = Fixture::new();
        let original = game(None, "e4 e5", "old source");
        fixture.create("source", &original, WorkspaceFileType::Game);
        let collection = fixture.list().pop().unwrap();
        let id = Uuid::parse_str(&collection.id).unwrap();
        let selected_body = game(None, "d4 d5", "selected source");
        let selected = fixture.create("selected", &selected_body, WorkspaceFileType::Other);
        let incoming = fixture.create(
            "incoming",
            &game(None, "Nf3 Nf6", "incoming"),
            WorkspaceFileType::Other,
        );
        let (hook, entered, release) = pgn::BoundedHook::new();
        *fixture.service.append_admission_hook.lock().unwrap() = Some(hook);
        let append = tokio::spawn(Arc::clone(&fixture.service).append_batch(
            fixture.state.pgn_path_authority.clone(),
            id,
            incoming,
            CancellationToken::new(),
        ));
        tokio::time::timeout(Duration::from_secs(10), entered)
            .await
            .unwrap()
            .unwrap();
        let app = fixture.app();
        reselect_linked_collection(
            collection.id,
            fixture.workspace.clone(),
            selected,
            app.state::<AppState>(),
        )
        .await
        .unwrap();
        release.send(()).unwrap();
        let result = append.await.unwrap();
        assert!(
            matches!(result, Err(Error::StaleGame)),
            "held old-source append published after reselection"
        );
        assert_eq!(
            std::fs::read(fixture.path("source")).unwrap(),
            original.as_bytes()
        );
        assert_eq!(
            std::fs::read(fixture.path("selected")).unwrap(),
            selected_body.as_bytes()
        );
        assert!(fixture
            .service
            .record(id, &CancellationToken::new())
            .unwrap()
            .pending
            .is_some());
    }

    #[tokio::test]
    async fn native_repair_save_delete_and_bulk_refuse_superseded_source_binding() {
        use tauri::Manager;
        for action in ["save", "delete", "bulk"] {
            let fixture = Fixture::new();
            let original = game(None, "e4 e5", "old source");
            let old = fixture.create("source", &original, WorkspaceFileType::Game);
            let collection = fixture.list().pop().unwrap();
            let id = Uuid::parse_str(&collection.id).unwrap();
            let selected_body = game(None, "d4 d5", "selected source");
            let selected = fixture.create("selected", &selected_body, WorkspaceFileType::Other);
            let versions = fixture.version_history();
            let app = fixture.app();
            let owner = fixture
                .state
                .pgn_repository
                .collection_edit_lock(id)
                .unwrap();
            let guard = owner.lock().await;
            let entered = fixture
                .state
                .pgn_repository
                .observe_edit_lock_wait()
                .unwrap();
            let selection = reselect_linked_collection(
                collection.id.clone(),
                fixture.workspace.clone(),
                selected,
                app.state::<AppState>(),
            );
            tokio::pin!(selection);
            tokio::select! { result = &mut selection => panic!("selection bypassed owner: {}", result.is_ok()), result = entered => result.unwrap() }
            let entered = fixture
                .state
                .pgn_repository
                .observe_edit_lock_wait()
                .unwrap();
            let action_future = async {
                match action {
                    "save" => pgn::write_game(
                        old,
                        0,
                        game(None, "Nf3 Nf6", "save"),
                        pgn::WriteExpectation::LinkedGame {
                            stamp: pgn::game_stamp(original.as_bytes()),
                            revision: collection.generation.clone(),
                        },
                        app.state::<AppState>(),
                    )
                    .await
                    .map(|_| ()),
                    "delete" => {
                        pgn::delete_game(
                            old,
                            0,
                            pgn::game_stamp(original.as_bytes()),
                            collection.generation.clone(),
                            app.state::<AppState>(),
                        )
                        .await
                    }
                    _ => edit_linked_collection(
                        collection.id.clone(),
                        collection.generation.clone(),
                        CollectionEdit::RenamePlayer {
                            from: "Player".into(),
                            to: "Changed".into(),
                        },
                        app.state::<AppState>(),
                    )
                    .await
                    .map(|_| ()),
                }
            };
            tokio::pin!(action_future);
            tokio::select! { result = &mut action_future => panic!("{action} bypassed owner: {}", result.is_ok()), result = entered => result.unwrap() }
            drop(guard);
            let (selection, result) = tokio::join!(selection, action_future);
            selection.unwrap();
            assert!(
                matches!(result, Err(Error::StaleGame)),
                "{action} published through a superseded binding"
            );
            assert!(
                versions.summaries().unwrap().is_empty(),
                "{action} took a version before its binding was checked"
            );
            assert_eq!(
                std::fs::read(fixture.path("source")).unwrap(),
                original.as_bytes()
            );
            assert_eq!(
                std::fs::read(fixture.path("selected")).unwrap(),
                selected_body.as_bytes()
            );
        }
    }

    #[test]
    fn native_repair_fresh_database_alias_cannot_mutate_a_retired_object() {
        let fixture = Fixture::new();
        let database = fixture.reference("legacy", &game(None, "e4 e5", "original"));
        let target = resolve_database(
            &fixture.state.pgn_path_authority,
            &database,
            PathOperation::DatabaseRead,
        )
        .unwrap();
        fixture.link(database);
        // A live original pool also refuses aliases. Release it so this case proves durable
        // collection retirement independently of that transient repository protection.
        fixture
            .state
            .database_repository
            .close_and_invalidate(&target)
            .unwrap();
        std::fs::hard_link(
            fixture.directory.path().join("legacy.db3"),
            fixture.directory.path().join("legacy-alias.db3"),
        )
        .unwrap();
        let alias = DatabaseHandle::new(
            fixture
                .state
                .pgn_path_authority
                .with_mut(|authority| {
                    let grant = authority.grant_dialog_operations(
                        &fixture.directory.path().join("legacy-alias.db3"),
                        "Fresh database picker",
                        PathClass::BoundedDialogGrant,
                        vec![PathOperation::DatabaseMutate],
                        Duration::from_secs(60),
                        4,
                    )?;
                    authority
                        .promote_dialog(
                            &grant,
                            PathClass::PersistentFile,
                            "Fresh database picker",
                            vec![PathOperation::DatabaseMutate],
                        )
                        .map(|commit| commit.id)
                })
                .unwrap()
                .unwrap(),
        );
        let result = write_db_game_blocking(
            &fixture.state.pgn_path_authority,
            &fixture.state.database_repository,
            &fixture.state.search_cache,
            alias,
            1,
            game(None, "d4 d5", "forbidden"),
            String::new(),
            &CancellationToken::new(),
        );
        assert!(
            matches!(result, Err(Error::Conflict(_))),
            "fresh capability bypassed retirement of the verified database object: {:?}",
            result.as_ref().err().map(Error::diagnostic)
        );
    }

    #[test]
    fn native_repair_admitted_board_save_refuses_after_migration_retirement() {
        let fixture = Fixture::new();
        let database = fixture.reference("legacy", &game(None, "e4 e5", "original"));
        let intent = fixture.migration(database.clone(), None, MigrationChoice::Database);
        let (entered, release) = install_database_command_checkpoint("mutation_owner", &database);
        let state = fixture.state.clone();
        let handle = database.clone();
        let worker = std::thread::spawn(move || {
            write_db_game_blocking(
                &state.pgn_path_authority,
                &state.database_repository,
                &state.search_cache,
                handle.clone(),
                1,
                game(None, "d4 d5", "obsolete save"),
                test_game_stamp(&state, &handle, 1),
                &CancellationToken::new(),
            )
        });
        entered.recv_timeout(Duration::from_secs(5)).unwrap();
        fixture
            .service
            .migrate(
                &fixture.state.pgn_path_authority,
                &fixture.state.workspace_mutation,
                intent,
                &CancellationToken::new(),
            )
            .unwrap();
        release.send(()).unwrap();
        assert!(
            matches!(worker.join().unwrap(), Err(Error::Conflict(_))),
            "an admitted board save committed after retirement"
        );
    }

    #[test]
    fn native_repair_writer_that_wins_is_preserved_in_snapshot_and_source() {
        let fixture = Fixture::new();
        let database = fixture.reference("legacy", &game(None, "e4 e5", "original"));
        let intent = fixture.migration(database.clone(), None, MigrationChoice::Database);
        let archive_leaf = format!("{}-original.db3", intent.id);
        let (entered, release) = install_database_command_checkpoint("mutation_owned", &database);
        let state = fixture.state.clone();
        let worker = std::thread::spawn(move || {
            write_db_game_blocking(
                &state.pgn_path_authority,
                &state.database_repository,
                &state.search_cache,
                database.clone(),
                1,
                game(None, "d4 d5", "winning save"),
                test_game_stamp(&state, &database, 1),
                &CancellationToken::new(),
            )
        });
        entered.recv_timeout(Duration::from_secs(5)).unwrap();
        let (snapshot_entered, snapshot_release) =
            install_database_command_checkpoint("migration_snapshot", &intent.database);
        let service = Arc::clone(&fixture.service);
        let state = fixture.state.clone();
        let (started, admission) = std::sync::mpsc::sync_channel(1);
        let migration = std::thread::spawn(move || {
            started.send(()).unwrap();
            service.migrate(
                &state.pgn_path_authority,
                &state.workspace_mutation,
                intent,
                &CancellationToken::new(),
            )
        });
        admission.recv_timeout(Duration::from_secs(5)).unwrap();
        let snapshot_bypassed_owner = snapshot_entered
            .recv_timeout(Duration::from_millis(250))
            .is_ok();
        release.send(()).unwrap();
        if !snapshot_bypassed_owner {
            snapshot_entered
                .recv_timeout(Duration::from_secs(5))
                .unwrap();
        }
        snapshot_release.send(()).unwrap();
        let result = migration.join().unwrap();
        worker.join().unwrap().unwrap();
        assert!(
            !snapshot_bypassed_owner,
            "migration snapshot bypassed the admitted writer mutation owner"
        );
        let collection = result.unwrap();
        let source = std::fs::read_to_string(fixture.path("migrated")).unwrap();
        assert!(
            source.contains("d4"),
            "winning writer was absent from the migration source"
        );
        let archive = fixture
            .service
            .root
            .database_target(OsStr::new(&archive_leaf))
            .unwrap();
        let mut db = fixture
            .state
            .database_repository
            .connection(&archive, None)
            .unwrap();
        let moves: Vec<u8> = games::table.select(games::moves).first(&mut *db).unwrap();
        assert_eq!(
            moves,
            parse_identity_fixture_moves(&game(None, "d4 d5", "winning save")),
            "winning writer was absent from the archive"
        );
        assert_eq!(fixture.rows(&collection).len(), 1);
    }

    fn parse_identity_fixture_moves(body: &str) -> Vec<u8> {
        BufferedReader::new(body.as_bytes())
            .read_game(&mut Importer::new(None))
            .unwrap()
            .unwrap()
            .unwrap()
            .moves
    }

    #[tokio::test]
    async fn native_repair_invalid_legacy_evidence_blocks_only_related_incoming_games() {
        assert_invalid_legacy_evidence_blocks_only_related_incoming_games(
            "Opponent", "Opponent", None,
        )
        .await;
    }

    #[tokio::test]
    async fn native_repair_invalid_unicode_legacy_evidence_blocks_only_related_incoming_games() {
        assert_invalid_legacy_evidence_blocks_only_related_incoming_games(
            "MÜLLER",
            "MÜLLER",
            // Pre-Unicode ASCII-lowercase digest for Player / MÜLLER and e4 e5.
            Some("9fcba1811d7f93f1958f378c3d61411eab12f8a81944548618f08433cd7239db"),
        )
        .await;
    }

    #[tokio::test]
    async fn native_repair_invalid_unicode_legacy_evidence_blocks_variant_spellings() {
        for (original, incoming) in [
            ("MÜLLER", "Müller"),
            ("MÜLLER", "müller"),
            ("JOSÉ", "Jose\u{301}"),
            ("Jose\u{301}", "José"),
        ] {
            let body = game(None, "e4 e5", "legacy")
                .replace("[Black \"Opponent\"]", &format!("[Black \"{original}\"]"));
            let parsed = parse_first_db_game(body.as_bytes(), &CancellationToken::new()).unwrap();
            let account = AccountIdentity {
                provider: "chesscom".into(),
                account: "player".into(),
            };
            let old = legacy_semantic_fingerprint(&parsed, &account);
            assert_invalid_legacy_evidence_blocks_only_related_incoming_games(
                original,
                incoming,
                Some(&old),
            )
            .await;
        }
    }

    async fn assert_invalid_legacy_evidence_blocks_only_related_incoming_games(
        black: &str,
        incoming_black: &str,
        pre_unicode_fingerprint: Option<&str>,
    ) {
        let game = |id, moves, note| {
            game(id, moves, note).replace("[Black \"Opponent\"]", &format!("[Black \"{black}\"]"))
        };
        for ambiguous in [false, true] {
            let mut fixture = Fixture::new();
            let original = game(None, "e4 e5", "legacy");
            fixture.create("source", &original, WorkspaceFileType::Game);
            let collection = fixture.list().pop().unwrap();
            let id = Uuid::parse_str(&collection.id).unwrap();
            fixture.account(&collection.id, "chesscom");
            let first = fixture.create(
                "first",
                &game(Some("123"), "e4 e5", "provider"),
                WorkspaceFileType::Other,
            );
            assert_eq!(
                Arc::clone(&fixture.service)
                    .append_batch(
                        fixture.state.pgn_path_authority.clone(),
                        id,
                        first,
                        CancellationToken::new()
                    )
                    .await
                    .unwrap()
                    .appended,
                0
            );
            if let Some(old) = pre_unicode_fingerprint {
                let record = fixture
                    .service
                    .record(id, &CancellationToken::new())
                    .unwrap();
                let parsed =
                    parse_first_db_game(original.as_bytes(), &CancellationToken::new()).unwrap();
                let account = record.account.as_ref().unwrap();
                assert_ne!(old, semantic_fingerprint(&parsed, account));
                assert_eq!(old, legacy_semantic_fingerprint(&parsed, account));
                legacy::open(&fixture.service, &record)
                    .unwrap()
                    .execute("UPDATE Evidence SET Fingerprint=? WHERE ID='123'", [old])
                    .unwrap();
            }
            fixture.restart();
            let changed = if ambiguous {
                format!("{original}{original}")
            } else {
                game(Some("777"), "Nf3 Nf6", "replacement")
            };
            std::fs::write(fixture.path("source"), &changed).unwrap();
            fixture.list();
            let unrelated = fixture.create(
                "unrelated",
                &game(Some("999"), "d4 d5", "unrelated"),
                WorkspaceFileType::Other,
            );
            assert_eq!(
                Arc::clone(&fixture.service)
                    .append_batch(
                        fixture.state.pgn_path_authority.clone(),
                        id,
                        unrelated,
                        CancellationToken::new()
                    )
                    .await
                    .unwrap()
                    .appended,
                1,
                "unrelated incoming game was globally blocked by missing evidence"
            );
            let before = std::fs::read(fixture.path("source")).unwrap();
            let record = fixture
                .service
                .record(id, &CancellationToken::new())
                .unwrap();
            let evidence_snapshot = || {
                let evidence = legacy::open(&fixture.service, &record).unwrap();
                let mut statement = evidence
                    .prepare("SELECT * FROM Evidence ORDER BY Provider,Account,ID")
                    .unwrap();
                let columns = statement.column_count();
                statement
                    .query_map([], |row| {
                        (0..columns)
                            .map(|column| row.get::<_, rusqlite::types::Value>(column))
                            .collect::<Result<Vec<_>, _>>()
                    })
                    .unwrap()
                    .collect::<Result<Vec<_>, _>>()
                    .unwrap()
            };
            let evidence_before = evidence_snapshot();
            assert_eq!(evidence_before.len(), 1);
            let related = fixture.create(
                "related",
                &game(Some("456"), "e4 e5", "related").replace(
                    &format!("[Black \"{black}\"]"),
                    &format!("[Black \"{incoming_black}\"]"),
                ),
                WorkspaceFileType::Other,
            );
            let result = Arc::clone(&fixture.service)
                .append_batch(
                    fixture.state.pgn_path_authority.clone(),
                    id,
                    related,
                    CancellationToken::new(),
                )
                .await;
            assert!(
                matches!(result, Err(Error::Conflict(_))),
                "invalid evidence silently reassigned a legacy occurrence"
            );
            assert_eq!(std::fs::read(fixture.path("source")).unwrap(), before);
            assert_eq!(evidence_snapshot(), evidence_before);
            assert!(fixture
                .service
                .record(id, &CancellationToken::new())
                .unwrap()
                .pending
                .is_some());
        }
    }

    #[test]
    fn native_repair_scanner_inline_tags_keep_source_ordinals() {
        let fixture = Fixture::new();
        let body = "\u{feff}[Event \"A\"] [Site \"X\"]\r\n[White \"W\"]\r\n[Black \"B\"]\r\n[Result \"*\"]\r\n\r\n1. e4 *\r\n\r\n[Event \"B\"]\r\n[White \"Next\"]\r\n\r\n1. d4 *\r\n";
        fixture.create("inline", body, WorkspaceFileType::Game);
        let collection = fixture.list().pop().unwrap();
        let mut rows = fixture.rows(&collection);
        rows.sort_by_key(|row| row.linked.as_ref().unwrap().ordinal);
        assert_eq!(
            rows.len(),
            2,
            "inline header pairs split a game into indexed fragments"
        );
        assert_eq!(
            rows[0].linked.as_ref().unwrap().ordinal,
            0,
            "inline header pairs split a game into indexed fragments"
        );
        assert_eq!(
            rows[1].linked.as_ref().unwrap().ordinal,
            1,
            "inline header pairs split a game into indexed fragments"
        );
        assert_eq!(
            rows.iter()
                .map(|row| (row.event.as_str(), row.white.as_str()))
                .collect::<Vec<_>>(),
            vec![("A", "W"), ("B", "Next")],
            "inline header pairs split a game into indexed fragments or replaced game identities"
        );
        assert_eq!(
            std::fs::read(fixture.path("inline")).unwrap(),
            body.as_bytes()
        );
    }

    #[tokio::test]
    async fn native_repair_stale_batch_completion_cannot_erase_a_new_batch() {
        let fixture = Fixture::new();
        fixture.create(
            "source",
            &game(None, "e4 e5", "source"),
            WorkspaceFileType::Game,
        );
        let collection = fixture.list().pop().unwrap();
        let id = Uuid::parse_str(&collection.id).unwrap();
        let first = fixture.create(
            "first",
            &game(None, "d4 d5", "first"),
            WorkspaceFileType::Other,
        );
        let old = fixture
            .service
            .stage_batch(
                &fixture.state.pgn_path_authority,
                id,
                first.clone(),
                &CancellationToken::new(),
            )
            .unwrap();
        Arc::clone(&fixture.service)
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                id,
                first,
                CancellationToken::new(),
            )
            .await
            .unwrap();
        let second = fixture.create(
            "second",
            &game(None, "Nf3 Nf6", "second"),
            WorkspaceFileType::Other,
        );
        let current = fixture
            .service
            .stage_batch(
                &fixture.state.pgn_path_authority,
                id,
                second,
                &CancellationToken::new(),
            )
            .unwrap();
        let result = fixture.service.finish_pending(
            &fixture.state.pgn_path_authority,
            id,
            old,
            &CancellationToken::new(),
        );
        assert!(
            matches!(result, Err(Error::StaleGame)),
            "stale completion replaced the current pending batch"
        );
        assert_eq!(
            fixture
                .service
                .record(id, &CancellationToken::new())
                .unwrap()
                .pending
                .map(|pending| pending.id),
            Some(current.id)
        );
    }

    #[tokio::test]
    async fn native_repair_preparation_uncertainty_is_not_source_publication() {
        let fixture = Fixture::new();
        let original = game(None, "e4 e5", "original");
        fixture.create("source", &original, WorkspaceFileType::Game);
        let collection = fixture.list().pop().unwrap();
        let id = Uuid::parse_str(&collection.id).unwrap();
        let incoming = fixture.create(
            "incoming",
            &game(None, "d4 d5", "incoming"),
            WorkspaceFileType::Other,
        );
        *fixture.service.batch_preparation_injector.lock().unwrap() = Some(Arc::new(
            fs::ParentSyncFault("registry preparation parent sync"),
        ));
        let outcome = Arc::clone(&fixture.service)
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                id,
                incoming.clone(),
                CancellationToken::new(),
            )
            .await;
        assert!(
            matches!(
                outcome,
                Err(Error::CommittedDurabilityUncertain(
                    crate::error::DurabilityStage::RegistryReplacement
                ))
            ),
            "private preparation uncertainty claimed a committed source"
        );
        assert_eq!(
            std::fs::read(fixture.path("source")).unwrap(),
            original.as_bytes()
        );
        assert!(fixture
            .service
            .record(id, &CancellationToken::new())
            .unwrap()
            .pending
            .is_some());
        *fixture.service.batch_preparation_injector.lock().unwrap() = None;
        let outcome = Arc::clone(&fixture.service)
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                id,
                incoming,
                CancellationToken::new(),
            )
            .await
            .unwrap();
        assert_eq!(outcome.appended, 1);
    }

    #[tokio::test]
    async fn native_repair_retry_reports_source_confirmation_independently_of_index_failure() {
        let fixture = Fixture::new();
        fixture.create(
            "source",
            &game(None, "e4 e5", "original"),
            WorkspaceFileType::Game,
        );
        let collection = fixture.list().pop().unwrap();
        let id = Uuid::parse_str(&collection.id).unwrap();
        let incoming = fixture.create(
            "incoming",
            &game(None, "d4 d5", "incoming"),
            WorkspaceFileType::Other,
        );
        fixture
            .state
            .pgn_repository
            .set_atomic_file_injector(Some(Arc::new(fs::ParentSyncFault(
                "source publication parent sync",
            ))))
            .unwrap();
        let first = Arc::clone(&fixture.service)
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                id,
                incoming.clone(),
                CancellationToken::new(),
            )
            .await
            .unwrap();
        assert!(first.committed && !first.durability_confirmed);
        let bytes = std::fs::read(fixture.path("source")).unwrap();
        fixture
            .state
            .pgn_repository
            .set_atomic_file_injector(None)
            .unwrap();
        let record = fixture
            .service
            .record(id, &CancellationToken::new())
            .unwrap();
        let cache = fixture.service.target(&record).unwrap();
        fixture
            .state
            .database_repository
            .close_and_invalidate(&cache)
            .unwrap();
        std::fs::remove_file(cache.path()).unwrap();
        *fixture.service.rebuild_hook.lock().unwrap() = Some(Arc::new(|| {
            Err(Error::ResourceLimit("index refresh unavailable".into()))
        }));
        let retry = Arc::clone(&fixture.service)
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                id,
                incoming,
                CancellationToken::new(),
            )
            .await
            .unwrap();
        assert!(
            retry.committed && retry.durability_confirmed && !retry.index_ready,
            "successful source confirmation was hidden by index failure"
        );
        assert!(fixture
            .service
            .record(id, &CancellationToken::new())
            .unwrap()
            .pending
            .is_some());
        assert_eq!(std::fs::read(fixture.path("source")).unwrap(), bytes);
    }

    #[tokio::test]
    async fn native_repair_retry_must_sync_authoritative_source_parent() {
        struct ConfirmationParentFault(std::sync::atomic::AtomicBool);
        impl fs::AtomicWriterInjector for ConfirmationParentFault {
            fn inject(&self, point: fs::AtomicFileFaultPoint) -> std::io::Result<()> {
                use std::sync::atomic::Ordering;
                match point {
                    fs::AtomicFileFaultPoint::TempfileCreate => {
                        self.0.store(true, Ordering::SeqCst);
                    }
                    fs::AtomicFileFaultPoint::ParentSync
                        if !self.0.swap(false, Ordering::SeqCst) =>
                    {
                        return Err(std::io::Error::other(
                            "current source parent confirmation refused",
                        ));
                    }
                    _ => {}
                }
                Ok(())
            }
        }
        let fixture = Fixture::new();
        fixture.create(
            "source",
            &game(None, "e4 e5", "original"),
            WorkspaceFileType::Game,
        );
        let collection = fixture.list().pop().unwrap();
        let id = Uuid::parse_str(&collection.id).unwrap();
        let incoming = fixture.create(
            "incoming",
            &game(None, "d4 d5", "incoming"),
            WorkspaceFileType::Other,
        );
        fixture
            .state
            .pgn_repository
            .set_atomic_file_injector(Some(Arc::new(fs::ParentSyncFault("source parent sync"))))
            .unwrap();
        let outcome = Arc::clone(&fixture.service)
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                id,
                incoming.clone(),
                CancellationToken::new(),
            )
            .await
            .unwrap();
        assert!(outcome.committed && !outcome.durability_confirmed);
        let bytes = std::fs::read(fixture.path("source")).unwrap();
        fixture
            .state
            .pgn_repository
            .set_atomic_file_injector(Some(Arc::new(ConfirmationParentFault(
                std::sync::atomic::AtomicBool::new(false),
            ))))
            .unwrap();
        let outcome = Arc::clone(&fixture.service)
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                id,
                incoming.clone(),
                CancellationToken::new(),
            )
            .await
            .unwrap();
        assert!(
            outcome.committed && !outcome.durability_confirmed,
            "retry confirmed durability without syncing source parent"
        );
        assert!(
            fixture
                .service
                .record(id, &CancellationToken::new())
                .unwrap()
                .pending
                .is_some(),
            "failed source confirmation discarded the pending batch"
        );
        assert_eq!(std::fs::read(fixture.path("source")).unwrap(), bytes);
        fixture
            .state
            .pgn_repository
            .set_atomic_file_injector(None)
            .unwrap();
        let outcome = Arc::clone(&fixture.service)
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                id,
                incoming,
                CancellationToken::new(),
            )
            .await
            .unwrap();
        assert!(outcome.committed && outcome.durability_confirmed && outcome.index_ready);
        assert_eq!(std::fs::read(fixture.path("source")).unwrap(), bytes);
    }

    #[test]
    fn native_repair_rename_changes_only_player_value_spans() {
        let input = b"\xef\xbb\xbf  [Event \"A\"] [White \"Pl\\\"ayer\"] [Site \"keep\"]\r\n\t[Black \"Pl\\\"ayer\"] [Custom \"escape \\\\ keep\"]\r\n\r\n1. e4 {Pl\"ayer} *\r\n";
        let expected = b"\xef\xbb\xbf  [Event \"A\"] [White \"New\\\\name\"] [Site \"keep\"]\r\n\t[Black \"New\\\\name\"] [Custom \"escape \\\\ keep\"]\r\n\r\n1. e4 {Pl\"ayer} *\r\n";
        assert_eq!(
            rename_player_tags(input, "Pl\"ayer", "New\\name").unwrap(),
            expected,
            "player rename changed unrelated inline tag bytes"
        );
    }

    #[test]
    fn native_rename_matches_windows_1252_names_and_writes_changed_lines_as_utf8() {
        // d-20261203-14: the linked importer stores `decode_pgn_text` names, so a Latin-1
        // "Müller" matches "Müller", the changed header line is written as UTF-8, and lines
        // that do not change keep their bytes.
        let input = b"\xef\xbb\xbf[Event \"Er\xf6ffnung\"]\r\n[White \"M\xfcller\"] [Black \"M\xfcller\"] [Site \"K\xf6ln\"]\r\n[Annotator \"M\xfcller\"]\r\n\r\n1. e4 {M\xfcller} *\r\n";
        let renamed = rename_player_tags(input, "M\u{fc}ller", "Meier").unwrap();
        assert_eq!(
            renamed,
            [
                b"\xef\xbb\xbf[Event \"Er\xf6ffnung\"]\r\n".as_slice(),
                "[White \"Meier\"] [Black \"Meier\"] [Site \"K\u{f6}ln\"]\r\n".as_bytes(),
                b"[Annotator \"M\xfcller\"]\r\n\r\n1. e4 {M\xfcller} *\r\n",
            ]
            .concat()
        );
        let line_with_utf8_name = rename_player_tags(
            b"[White \"M\xfcller\"] [Black \"Ren\xe9\"]\n*\n",
            "Ren\u{e9}",
            "M\u{f6}ller",
        )
        .unwrap();
        assert_eq!(
            String::from_utf8(line_with_utf8_name).expect("changed line is UTF-8"),
            "[White \"M\u{fc}ller\"] [Black \"M\u{f6}ller\"]\n*\n"
        );
        // A line already mixing a UTF-8 value with a Windows-1252 value: each value is read on
        // its own, so the UTF-8 name still matches and the other value is not turned into
        // mojibake.
        let mixed = b"[White \"M\xc3\xbcller\"] [Black \"Ren\xe9\"]\n*\n";
        assert_eq!(
            String::from_utf8(rename_player_tags(mixed, "M\u{fc}ller", "Meier").unwrap())
                .expect("changed line is UTF-8"),
            "[White \"Meier\"] [Black \"Ren\u{e9}\"]\n*\n"
        );
        assert_eq!(
            String::from_utf8(rename_player_tags(mixed, "Ren\u{e9}", "Rita").unwrap())
                .expect("changed line is UTF-8"),
            "[White \"M\u{fc}ller\"] [Black \"Rita\"]\n*\n"
        );
        // A byte-order mark in front of a matching Windows-1252 line stays the same three bytes.
        assert_eq!(
            rename_player_tags(
                b"\xef\xbb\xbf[White \"M\xfcller\"]\n*\n",
                "M\u{fc}ller",
                "Meier"
            )
            .unwrap(),
            b"\xef\xbb\xbf[White \"Meier\"]\n*\n"
        );
    }

    #[test]
    fn native_r2_rename_preserves_percent_escape_header_context() {
        let input = b"\xef\xbb\xbf[Event \"A\"]\r\n% exporter { [White \"Pl\\\"ayer\"]\r\n[White \"Pl\\\"ayer\"] [Custom \"keep\"]\r\n% } ignored\r\n[Black \"Pl\\\"ayer\"]\r\n\r\n1. e4 {\r\n[White \"Pl\\\"ayer\"]\r\n}\r\n% escape after moves\r\n[Black \"Pl\\\"ayer\"]\r\n*\r\n";
        let expected = b"\xef\xbb\xbf[Event \"A\"]\r\n% exporter { [White \"Pl\\\"ayer\"]\r\n[White \"New\\\\name\"] [Custom \"keep\"]\r\n% } ignored\r\n[Black \"New\\\\name\"]\r\n\r\n1. e4 {\r\n[White \"Pl\\\"ayer\"]\r\n}\r\n% escape after moves\r\n[Black \"Pl\\\"ayer\"]\r\n*\r\n";
        assert_eq!(
            rename_player_tags(input, "Pl\"ayer", "New\\name").unwrap(),
            expected,
            "percent escape line ended the initial header section"
        );
        for input in [
            b"[Event \"A\"]\n{ comment\n% escape\n[White \"Player\"]\n}\n*\n".as_slice(),
            b"[Event \"A\"]\n1. e4\n% escape\n[White \"Player\"]\n*\n",
            b"[Event \"A\"]\n % not column zero\n[White \"Player\"]\n*\n",
        ] {
            assert_eq!(
                rename_player_tags(input, "Player", "Changed").unwrap(),
                input
            );
        }
    }

    #[tokio::test]
    async fn linked_latin1_collection_opens_decoded_games_and_renames_players() {
        // f-20261202-06 / d-20261203-14: a Windows-1252 file is linked, its games open as
        // text, and a player rename finds the importer's decoded name.
        use tauri::Manager;
        let fixture = Fixture::new();
        fixture.create(
            "latin1",
            "[Event \"placeholder\"]\n\n*\n",
            WorkspaceFileType::Game,
        );
        let latin1 = b"[Event \"Er\xf6ffnung\"]\n[White \"M\xfcller\"]\n[Black \"B\"]\n[Result \"*\"]\n\n1. e4 {Er\xf6ffnung} *\n\n";
        std::fs::write(fixture.path("latin1"), latin1).unwrap();
        let collection = fixture.list().pop().unwrap();
        assert!(matches!(collection.status, CollectionStatus::Ready));
        let rows = fixture.rows(&collection);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].white, "M\u{fc}ller");
        let opened = fixture
            .service
            .resolve_game(
                &fixture.state.pgn_path_authority,
                collection.database.as_ref().unwrap(),
                rows[0].id,
                rows[0].linked.as_ref(),
                &CancellationToken::new(),
            )
            .unwrap()
            .unwrap();
        assert_eq!(
            opened.game.pgn,
            "[Event \"Er\u{f6}ffnung\"]\n[White \"M\u{fc}ller\"]\n[Black \"B\"]\n[Result \"*\"]\n\n1. e4 {Er\u{f6}ffnung} *\n\n"
        );
        let app = fixture.app();
        edit_linked_collection(
            collection.id.clone(),
            collection.generation.clone(),
            CollectionEdit::RenamePlayer {
                from: "M\u{fc}ller".into(),
                to: "Meier".into(),
            },
            app.state::<AppState>(),
        )
        .await
        .unwrap();
        assert_eq!(
            std::fs::read(fixture.path("latin1")).unwrap(),
            b"[Event \"Er\xf6ffnung\"]\n[White \"Meier\"]\n[Black \"B\"]\n[Result \"*\"]\n\n1. e4 {Er\xf6ffnung} *\n\n"
        );
        assert_eq!(
            fixture.rows(&fixture.list().pop().unwrap())[0].white,
            "Meier"
        );
    }

    #[tokio::test]
    async fn linked_bulk_edits_preserve_custom_data_and_stale_duplicate_occurrences() {
        use tauri::Manager;
        let fixture = Fixture::new();
        let original = game(Some("123"), "e4 e5", "preserve $1 (1. d4 d5)")
            .replace("[Custom", "[SetUp \"1\"]\n[FEN \"rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq d3 0 7\"]\n[Custom")
            .replace("1. e4 e5", "7... d5 8. c4");
        fixture.create(
            "games",
            &format!("{original}{original}"),
            WorkspaceFileType::Game,
        );
        let collection = fixture.list().pop().unwrap();
        let rows = fixture.rows(&collection);
        assert_ne!(
            rows[0].linked.as_ref().unwrap().ordinal,
            rows[1].linked.as_ref().unwrap().ordinal,
            "identical source occurrences collapsed"
        );
        let app = fixture.app();
        edit_linked_collection(
            collection.id.clone(),
            collection.generation.clone(),
            CollectionEdit::RenamePlayer {
                from: "Player".into(),
                to: "Edited Player".into(),
            },
            app.state::<AppState>(),
        )
        .await
        .unwrap();
        let renamed = std::fs::read_to_string(fixture.path("games")).unwrap();
        assert_eq!(
            renamed,
            format!("{original}{original}")
                .replace("[White \"Player\"]", "[White \"Edited Player\"]")
        );
        assert!(
            matches!(
                edit_linked_collection(
                    collection.id.clone(),
                    collection.generation,
                    CollectionEdit::Delete {
                        games: vec![rows[0].linked.clone().unwrap()]
                    },
                    app.state::<AppState>()
                )
                .await,
                Err(Error::StaleGame)
            ),
            "old equal-text locator deleted a shifted occurrence"
        );
        let current = fixture.list().pop().unwrap();
        edit_linked_collection(
            current.id,
            current.generation,
            CollectionEdit::Cleanup {
                empty: false,
                duplicates: true,
            },
            app.state::<AppState>(),
        )
        .await
        .unwrap();
        assert_eq!(fixture.rows(&fixture.list().pop().unwrap()).len(), 1);
        assert_eq!(
            std::fs::read_to_string(fixture.path("games")).unwrap(),
            original.replace("[White \"Player\"]", "[White \"Edited Player\"]")
        );
    }

    #[test]
    fn migration_publication_faults_restart_without_losing_either_original() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        struct FailBoundary {
            count: AtomicUsize,
            nth: usize,
            point: fs::AtomicFileFaultPoint,
        }
        impl fs::AtomicWriterInjector for FailBoundary {
            fn inject(&self, point: fs::AtomicFileFaultPoint) -> std::io::Result<()> {
                if point == self.point && self.count.fetch_add(1, Ordering::SeqCst) + 1 == self.nth
                {
                    Err(std::io::Error::other(
                        "migration publication fixture refusal",
                    ))
                } else {
                    Ok(())
                }
            }
        }
        for point in [
            fs::AtomicFileFaultPoint::Write,
            fs::AtomicFileFaultPoint::Rename,
            fs::AtomicFileFaultPoint::ParentSync,
        ] {
            let baseline = Fixture::new();
            let database =
                baseline.reference("original", &game(Some("456"), "d4 d5", "database version"));
            let source = baseline.create(
                "selected",
                &game(Some("123"), "e4 e5", "original PGN edit"),
                WorkspaceFileType::Other,
            );
            let intent = baseline.migration(database, Some(source), MigrationChoice::Database);
            let observer = Arc::new(FailBoundary {
                count: AtomicUsize::new(0),
                nth: usize::MAX,
                point,
            });
            let guard = fs::install_test_atomic_file_injector(observer.clone());
            baseline
                .service
                .migrate(
                    &baseline.state.pgn_path_authority,
                    &baseline.state.workspace_mutation,
                    intent,
                    &CancellationToken::new(),
                )
                .unwrap();
            drop(guard);
            let boundaries = observer.count.load(Ordering::SeqCst);
            assert!(boundaries > 0);
            for nth in 1..=boundaries {
                let mut fixture = Fixture::new();
                let original = game(Some("123"), "e4 e5", "original PGN edit");
                let database = fixture.reference(
                    "original",
                    &game(Some("456"), "d4 d5", "different database version"),
                );
                let source = fixture.create("selected", &original, WorkspaceFileType::Other);
                let intent = fixture.migration(database, Some(source), MigrationChoice::Database);
                let injector = Arc::new(FailBoundary {
                    count: AtomicUsize::new(0),
                    nth,
                    point,
                });
                let fault = fs::install_test_atomic_file_injector(injector);
                let _result = fixture.service.migrate(
                    &fixture.state.pgn_path_authority,
                    &fixture.state.workspace_mutation,
                    intent.clone(),
                    &CancellationToken::new(),
                );
                drop(fault);
                assert_eq!(
                    std::fs::read(fixture.path("selected")).unwrap(),
                    original.as_bytes(),
                    "migration boundary {point:?}/{nth} overwrote the selected original"
                );
                fixture.restart();
                let saved = CollectionService::state(
                    &mut fixture.service.lock(&CancellationToken::new()).unwrap(),
                )
                .unwrap()
                .migrations
                .iter()
                .find(|saved| saved.id == intent.id)
                .unwrap()
                .clone();
                let collection = fixture
                    .service
                    .migrate(
                        &fixture.state.pgn_path_authority,
                        &fixture.state.workspace_mutation,
                        saved,
                        &CancellationToken::new(),
                    )
                    .unwrap_or_else(|error| panic!("restart after {point:?}/{nth}: {error}"));
                let repeated = CollectionService::state(
                    &mut fixture.service.lock(&CancellationToken::new()).unwrap(),
                )
                .unwrap()
                .migrations
                .iter()
                .find(|saved| saved.id == intent.id)
                .unwrap()
                .clone();
                assert_eq!(
                    fixture
                        .service
                        .migrate(
                            &fixture.state.pgn_path_authority,
                            &fixture.state.workspace_mutation,
                            repeated,
                            &CancellationToken::new()
                        )
                        .unwrap()
                        .id,
                    collection.id
                );
                assert_eq!(fixture.rows(&collection).len(), 1);
                assert_eq!(
                    std::fs::read(fixture.path("selected")).unwrap(),
                    original.as_bytes()
                );
                let archive = fixture
                    .service
                    .root
                    .database_target(OsStr::new(&format!("{}-original.db3", intent.id)))
                    .unwrap();
                let mut db = fixture
                    .service
                    .repository
                    .connection(&archive, None)
                    .unwrap();
                assert_eq!(
                    games::table.count().get_result::<i64>(&mut *db).unwrap(),
                    1,
                    "WAL-consistent archive lost history"
                );
                let source_archive = fixture
                    .service
                    .root
                    .path()
                    .join(format!("{}-original.pgn", intent.id));
                assert_eq!(std::fs::read(source_archive).unwrap(), original.as_bytes());
            }
            println!("linked_collections migration {point:?}: all {boundaries} durable boundaries recovered after restart");
        }
    }

    #[test]
    fn startup_maintenance_removes_only_unreferenced_owned_artifacts() {
        let mut fixture = Fixture::new();
        fixture.create(
            "games",
            &game(None, "e4 e5", "kept"),
            WorkspaceFileType::Game,
        );
        let current = fixture.list().pop().unwrap();
        let orphan = fixture
            .service
            .root
            .path()
            .join(format!("{}.db3", Uuid::new_v4()));
        std::fs::write(&orphan, b"abandoned cache").unwrap();
        let unknown = fixture.service.root.path().join("leave-this-file");
        std::fs::write(&unknown, b"preserved").unwrap();
        fixture.restart();
        assert_eq!(fixture.list()[0].id, current.id);
        assert!(!orphan.exists());
        assert_eq!(std::fs::read(unknown).unwrap(), b"preserved");
    }

    #[test]
    fn explicit_purpose_rename_replacement_restart_and_missing_identity() {
        let mut fixture = Fixture::new();
        let original = game(Some("123"), "e4 e5", "custom (1. d4 d5) $1");
        let file = fixture.create("games", &original, WorkspaceFileType::Game);
        for (name, purpose) in [
            ("repertoire", WorkspaceFileType::Repertoire),
            ("other", WorkspaceFileType::Other),
            ("puzzle", WorkspaceFileType::Puzzle),
        ] {
            fixture.create(name, &original, purpose);
        }
        let collection = fixture.list().pop().unwrap();
        assert_eq!(fixture.list().len(), 1, "plain files were indexed");
        assert!(matches!(collection.status, CollectionStatus::Ready));
        let rows = fixture.rows(&collection);
        assert_eq!(rows.len(), 1);
        let opened = fixture
            .service
            .resolve_game(
                &fixture.state.pgn_path_authority,
                collection.database.as_ref().unwrap(),
                rows[0].id,
                rows[0].linked.as_ref(),
                &CancellationToken::new(),
            )
            .unwrap()
            .unwrap();
        assert_eq!(
            opened.game.pgn.as_bytes(),
            original.as_bytes(),
            "linked opening reconstructed a lossy database row"
        );
        crate::file_workspace::rename_workspace_file_blocking(
            fixture.workspace.clone(),
            file,
            "renamed".into(),
            WorkspaceMetadata {
                file_type: WorkspaceFileType::Game,
                tags: vec!["preserved".into()],
            },
            &fixture.state.pgn_path_authority,
            &fixture.state.workspace_mutation,
            &CancellationToken::new(),
        )
        .unwrap();
        let renamed = fixture.list().pop().unwrap();
        assert_eq!(renamed.id, collection.id, "app rename lost the UUID");
        fixture.restart();
        assert_eq!(
            fixture.list()[0].id,
            collection.id,
            "restart lost collection identity"
        );
        let replacement = game(Some("456"), "d4 d5", "new data (1. e4 e5) $1");
        let replaced = fixture.directory.path().join("replacement.pgn");
        std::fs::write(&replaced, &replacement).unwrap();
        std::fs::rename(replaced, fixture.path("renamed")).unwrap();
        let current = fixture.list().pop().unwrap();
        assert_eq!(current.id, collection.id);
        assert_ne!(current.generation, renamed.generation);
        assert_eq!(fixture.rows(&current).len(), 1);
        assert!(matches!(
            fixture.service.resolve_game(
                &fixture.state.pgn_path_authority,
                current.database.as_ref().unwrap(),
                rows[0].id,
                rows[0].linked.as_ref(),
                &CancellationToken::new()
            ),
            Err(Error::StaleGame)
        ));
        std::fs::rename(fixture.path("renamed"), fixture.path("externally-moved")).unwrap();
        assert!(
            fixture
                .service
                .refresh(
                    &fixture.state.pgn_path_authority,
                    Uuid::parse_str(&current.id).unwrap(),
                    &CancellationToken::new()
                )
                .is_err(),
            "external rename silently rebound by content or basename"
        );
    }

    #[test]
    fn same_size_mtime_preserved_rewrite_changes_generation_and_rejects_normalization_race() {
        let fixture = Fixture::new();
        let first = game(Some("123"), "e4 e5", "first");
        let second = game(Some("456"), "d4 d5", "other");
        assert_eq!(first.len(), second.len());
        fixture.create("games", &first, WorkspaceFileType::Game);
        let collection = fixture.list().pop().unwrap();
        let app = fixture.app();
        let query: GameQuery = serde_json::from_value(serde_json::json!({"position":{"fen":"rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1","type_":"exact"}})).unwrap();
        let before = super::super::search::run_position_search(
            app.handle(),
            collection.database.as_ref().unwrap(),
            query.clone(),
            "linked-before",
        )
        .unwrap();
        assert_eq!(before.0[0].move_, "e5");
        assert_eq!(before.1.len(), 1);
        let modified = std::fs::metadata(fixture.path("games"))
            .unwrap()
            .modified()
            .unwrap();
        std::fs::write(fixture.path("games"), &second).unwrap();
        File::options()
            .write(true)
            .open(fixture.path("games"))
            .unwrap()
            .set_modified(modified)
            .unwrap();
        let current = fixture.list().pop().unwrap();
        assert_ne!(
            collection.generation, current.generation,
            "ctime was omitted from generation"
        );
        let after = super::super::search::run_position_search(
            app.handle(),
            current.database.as_ref().unwrap(),
            query,
            "linked-after",
        )
        .unwrap();
        assert!(
            after.0.is_empty() && after.1.is_empty(),
            "old mmap statistics survived the source rewrite"
        );
        let target = fixture
            .service
            .target(
                &fixture
                    .service
                    .record(
                        Uuid::parse_str(&current.id).unwrap(),
                        &CancellationToken::new(),
                    )
                    .unwrap(),
            )
            .unwrap();
        let mut db = fixture
            .service
            .repository
            .connection(&target, None)
            .unwrap();
        let result = read_snapshot(
            &mut db,
            &fixture.state.pgn_path_authority,
            current.database.as_ref().unwrap(),
            |_| {
                std::fs::write(fixture.path("games"), &first)?;
                Ok(())
            },
        );
        assert!(
            matches!(result, Err(Error::StaleGame)),
            "a query returned rows from an obsolete admitted source generation"
        );
    }

    #[test]
    fn source_rewrite_after_mmap_admission_refuses_cached_and_normalized_search_results() {
        let fixture = Fixture::new();
        let original = game(Some("123"), "e4 e5", "original");
        fixture.create("source", &original, WorkspaceFileType::Game);
        let collection = fixture.list().pop().unwrap();
        let app = fixture.app();
        let query: GameQuery = serde_json::from_value(serde_json::json!({"position":{"fen":"rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1","type_":"exact"}})).unwrap();
        super::super::search::run_position_search(
            app.handle(),
            collection.database.as_ref().unwrap(),
            query.clone(),
            "warm-racing-source",
        )
        .unwrap();
        for cached in [false, true] {
            std::fs::write(fixture.path("source"), &original).unwrap();
            fixture.list();
            super::super::search::run_position_search(
                app.handle(),
                collection.database.as_ref().unwrap(),
                query.clone(),
                "warm-current-source",
            )
            .unwrap();
            let path = fixture.path("source");
            super::super::search::AFTER_FAST_IDENTITY_PROBE_HOOK.with(|slot| {
                *slot.borrow_mut() = Some(Box::new(move || {
                    std::fs::write(
                        path,
                        game(
                            Some("456"),
                            "d4 d5",
                            "external rewrite after mmap admission",
                        ),
                    )
                    .unwrap()
                }))
            });
            let mut admitted = query.clone();
            if !cached {
                admitted.start_date = Some("2026.01.01".into());
            }
            let result = super::super::search::run_position_search(
                app.handle(),
                collection.database.as_ref().unwrap(),
                admitted,
                "racing-source",
            );
            assert!(
            matches!(result, Err(Error::StaleGame)),
            "source changed after admission but cached={cached} returned mixed-generation results"
        );
        }
    }

    #[tokio::test]
    async fn an_old_equal_text_locator_cannot_save_a_different_duplicate_after_an_external_insertion(
    ) {
        use tauri::Manager;
        let fixture = Fixture::new();
        let duplicate = game(None, "e4 e5", "identical source occurrence");
        let file = fixture.create(
            "source",
            &format!("{duplicate}{duplicate}"),
            WorkspaceFileType::Game,
        );
        let collection = fixture.list().pop().unwrap();
        let selected = fixture
            .rows(&collection)
            .into_iter()
            .find_map(|game| game.linked.filter(|locator| locator.ordinal == 1))
            .unwrap();
        let external = format!(
            "{}{duplicate}{duplicate}",
            game(None, "d4 d5", "external insertion")
        );
        std::fs::write(fixture.path("source"), &external).unwrap();
        let app = fixture.app();
        let result = pgn::write_game(
            file,
            selected.ordinal,
            game(None, "c4 c5", "dirty tree"),
            pgn::WriteExpectation::LinkedGame {
                stamp: selected.stamp,
                revision: selected.generation,
            },
            app.state::<AppState>(),
        )
        .await;
        assert!(
            matches!(result, Err(Error::StaleGame)),
            "an old equal-text locator saved a different source occurrence"
        );
        assert_eq!(
            std::fs::read(fixture.path("source")).unwrap(),
            external.as_bytes()
        );
    }

    #[test]
    fn an_index_upgraded_from_2_6_0_reads_the_annotators_of_its_file() {
        let fixture = Fixture::new();
        fixture.create(
            "games",
            &game(Some("123"), "e4 e5", "first")
                .replace("[Result", "[Annotator \"Nunn, John\"]\n[Result"),
            WorkspaceFileType::Game,
        );
        let collection = fixture.list().pop().unwrap();
        let id = Uuid::parse_str(&collection.id).unwrap();
        let record = fixture
            .service
            .record(id, &CancellationToken::new())
            .unwrap();
        let target = fixture.service.target(&record).unwrap();
        let annotators = || {
            games::table
                .select(games::annotator)
                .load::<Option<String>>(
                    &mut *fixture
                        .service
                        .repository
                        .connection(&target, None)
                        .unwrap(),
                )
                .unwrap()
        };
        assert_eq!(annotators(), [Some("Nunn, John".to_owned())]);
        // The index as version 2.6.0 left it: current for its file, without the tag (and without
        // what 2.8.0 added).
        fixture
            .service
            .repository
            .connection(&target, None)
            .unwrap()
            .batch_execute(
                "DROP INDEX games_annotator_idx;
                 DROP TRIGGER player_elo_insert;
                 DROP TRIGGER player_elo_delete;
                 DROP TRIGGER player_elo_update;
                 DROP TABLE PlayerEloDirty;
                 DROP INDEX players_sort_name_idx;
                 ALTER TABLE Players DROP COLUMN SortName;
                 ALTER TABLE Games DROP COLUMN WhiteFideID;
                 ALTER TABLE Games DROP COLUMN BlackFideID;
                 ALTER TABLE Games DROP COLUMN Annotator;
                 UPDATE Info SET Value='2.6.0' WHERE Name='Version';",
            )
            .unwrap();
        fixture
            .service
            .refresh(
                &fixture.state.pgn_path_authority,
                id,
                &CancellationToken::new(),
            )
            .unwrap();
        assert_eq!(annotators(), [Some("Nunn, John".to_owned())]);
    }

    const REBUILD_DEADLINE: Duration = Duration::from_secs(10);

    /// Holds every rebuild at its end until it is dropped.
    struct HeldRebuilds {
        gate: Arc<(Mutex<bool>, std::sync::Condvar)>,
        entered: tokio::sync::mpsc::UnboundedReceiver<()>,
    }

    impl HeldRebuilds {
        fn hold(fixture: &Fixture) -> Self {
            let (entered_tx, entered) = tokio::sync::mpsc::unbounded_channel();
            let gate = Arc::new((Mutex::new(false), std::sync::Condvar::new()));
            let held = Arc::clone(&gate);
            *fixture.service.rebuild_hook.lock().unwrap() = Some(Arc::new(move || {
                let _ = entered_tx.send(());
                let open = held.0.lock().unwrap();
                drop(held.1.wait_while(open, |open| !*open).unwrap());
                Ok(())
            }));
            Self { gate, entered }
        }

        async fn next(&mut self) {
            tokio::time::timeout(REBUILD_DEADLINE, self.entered.recv())
                .await
                .expect("the rebuild starts")
                .unwrap();
        }
    }

    impl Drop for HeldRebuilds {
        fn drop(&mut self) {
            *self.gate.0.lock().unwrap() = true;
            self.gate.1.notify_all();
        }
    }

    /// A collection whose file was changed outside Studio, so its index is out of date.
    fn changed_outside(fixture: &Fixture, name: &str) -> Record {
        let file = fixture.create(
            name,
            &game(Some("123"), "e4 e5", "first"),
            WorkspaceFileType::Game,
        );
        fixture.list();
        std::fs::write(fixture.path(name), game(Some("456"), "d4 d5", "second")).unwrap();
        record_of(fixture, &file)
    }

    fn record_of(fixture: &Fixture, file: &FileWorkspaceHandle) -> Record {
        CollectionService::state(&mut fixture.service.lock(&CancellationToken::new()).unwrap())
            .unwrap()
            .records
            .iter()
            .find(|record| record.file == *file)
            .unwrap()
            .clone()
    }

    async fn short_work_runs(fixture: &Fixture, file: &FileWorkspaceHandle) {
        let resolved = fixture
            .state
            .pgn_path_authority
            .with_paths(&[Place::Stored(file.path_ref())], |authority| {
                authority.resolve(file.path_ref(), PathOperation::ReadPgn, &[])
            })
            .unwrap()
            .unwrap();
        tokio::time::timeout(
            REBUILD_DEADLINE,
            pgn::file_revision_core(resolved, &CancellationToken::new()),
        )
        .await
        .expect("the open board's file check waits for no rebuild")
        .unwrap();
    }

    async fn reads_leave_the_gateway_to_short_work(fixture: Fixture, record: Record) {
        let database = record.database.clone().unwrap();
        let mut held = HeldRebuilds::hold(&fixture);
        let read = || {
            let service = Arc::clone(&fixture.service);
            let authority = fixture.state.pgn_path_authority.clone();
            let database = database.clone();
            tokio::spawn(BLOCKING_GATEWAY.spawn_cancellable(
                CancellationToken::new(),
                move |token| {
                    service.resolve_database(
                        &authority,
                        &database,
                        PathOperation::DatabaseRead,
                        token,
                    )
                },
            ))
        };
        let mut reads = vec![read()];
        held.next().await;
        // The waiting reads alone would fill the gateway.
        reads.extend((0..crate::infra::blocking::BLOCKING_GATEWAY_PERMITS).map(|_| read()));
        tokio::task::yield_now().await;
        short_work_runs(&fixture, &record.file).await;
        assert!(reads.iter().all(|read| !read.is_finished()));

        *held.gate.0.lock().unwrap() = true;
        held.gate.1.notify_all();
        for read in reads {
            read.await.unwrap().unwrap();
        }
        assert!(
            held.entered.try_recv().is_err(),
            "the waiting reads use the one rebuilt index"
        );
    }

    #[tokio::test]
    async fn reads_waiting_for_an_index_rebuild_leave_the_gateway_to_short_work() {
        let fixture = Fixture::new();
        let record = changed_outside(&fixture, "games");
        reads_leave_the_gateway_to_short_work(fixture, record).await;
    }

    /// Before its first build the index is an empty file.
    #[tokio::test]
    async fn reads_waiting_for_the_first_index_build_leave_the_gateway_to_short_work() {
        let fixture = Fixture::new();
        let file = fixture.create(
            "games",
            &game(Some("123"), "e4 e5", "first"),
            WorkspaceFileType::Game,
        );
        fixture
            .service
            .discover(
                &fixture.state.pgn_path_authority,
                &fixture.workspace,
                &CancellationToken::new(),
            )
            .unwrap();
        let record = record_of(&fixture, &file);
        reads_leave_the_gateway_to_short_work(fixture, record).await;
    }

    /// Its permit bounds the rest of a whole-database job.
    #[tokio::test]
    async fn a_whole_database_job_keeps_its_permit_while_its_index_is_rebuilt() {
        use crate::infra::blocking::DATABASE_SCAN_BLOCKING_GATEWAY;
        let fixture = Fixture::new();
        let record = changed_outside(&fixture, "games");
        let mut held = HeldRebuilds::hold(&fixture);
        let jobs: Vec<_> = (0..crate::infra::blocking::BLOCKING_GATEWAY_PERMITS)
            .map(|_| {
                let service = Arc::clone(&fixture.service);
                let authority = fixture.state.pgn_path_authority.clone();
                tokio::spawn(DATABASE_SCAN_BLOCKING_GATEWAY.spawn(move || {
                    service.refresh(&authority, record.id, &CancellationToken::new())
                }))
            })
            .collect();
        held.next().await;
        assert!(
            tokio::time::timeout(
                Duration::from_millis(500),
                DATABASE_SCAN_BLOCKING_GATEWAY.spawn(|| Ok(()))
            )
            .await
            .is_err(),
            "the jobs gave their permits back"
        );
        drop(held);
        for job in jobs {
            job.await.unwrap().unwrap();
        }
    }

    #[tokio::test]
    async fn forced_rebuilds_that_wait_for_another_leave_the_gateway_to_short_work() {
        let fixture = Fixture::new();
        let record = changed_outside(&fixture, "games");
        let app = fixture.app();
        let mut held = HeldRebuilds::hold(&fixture);
        let (service, authority) = (
            Arc::clone(&fixture.service),
            fixture.state.pgn_path_authority.clone(),
        );
        let running = tokio::task::spawn_blocking(move || {
            service.refresh(&authority, record.id, &CancellationToken::new())
        });
        held.next().await;
        let mut forced = Box::pin(futures_util::future::join_all(
            (0..crate::infra::blocking::BLOCKING_GATEWAY_PERMITS).map(|_| {
                rebuild_linked_collection(record.id.to_string(), true, app.state::<AppState>())
            }),
        ));
        assert!(
            tokio::time::timeout(Duration::from_millis(200), &mut forced)
                .await
                .is_err(),
            "the forced rebuilds wait for the running one"
        );
        short_work_runs(&fixture, &record.file).await;
        drop(held);
        running.await.unwrap().unwrap();
        for collection in forced.await {
            assert!(matches!(
                collection.unwrap().status,
                CollectionStatus::Ready
            ));
        }
    }

    #[tokio::test]
    async fn index_rebuilds_are_bounded_and_a_waiting_one_can_be_cancelled() {
        let fixture = Fixture::new();
        let records: Vec<_> = (0..=INDEX_REBUILD_SLOTS)
            .map(|index| changed_outside(&fixture, &format!("games {index}")))
            .collect();
        // Listing the later files rebuilt the earlier ones.
        for index in 0..records.len() {
            std::fs::write(
                fixture.path(&format!("games {index}")),
                game(Some("789"), "c4 c5", "third"),
            )
            .unwrap();
        }
        let mut held = HeldRebuilds::hold(&fixture);
        let refresh = |record: &Record, token: CancellationToken| {
            let (service, authority, id) = (
                Arc::clone(&fixture.service),
                fixture.state.pgn_path_authority.clone(),
                record.id,
            );
            tokio::task::spawn_blocking(move || service.refresh(&authority, id, &token))
        };
        let (last, first) = records.split_last().unwrap();
        let running: Vec<_> = first
            .iter()
            .map(|record| refresh(record, CancellationToken::new()))
            .collect();
        for _ in first {
            held.next().await;
        }
        let token = CancellationToken::new();
        let waiting = refresh(last, token.clone());
        assert!(
            tokio::time::timeout(Duration::from_millis(500), held.entered.recv())
                .await
                .is_err(),
            "a rebuild without a slot waits"
        );
        token.cancel();
        assert!(matches!(
            tokio::time::timeout(REBUILD_DEADLINE, waiting)
                .await
                .unwrap()
                .unwrap(),
            Err(Error::Cancellation)
        ));
        drop(held);
        for rebuild in running {
            rebuild.await.unwrap().unwrap();
        }
        refresh(last, CancellationToken::new())
            .await
            .unwrap()
            .unwrap();
    }

    #[tokio::test]
    async fn preparing_an_account_collection_rebuilds_no_other_index() {
        let fixture = Fixture::new();
        let record = changed_outside(&fixture, "games");
        let target = fixture.service.target(&record).unwrap();
        let token = CancellationToken::new();
        let before = fixture.service.index_metadata(&target, &token).unwrap();
        assert!(before.is_some());
        let app = fixture.app();
        let prepared = prepare_account_collection(
            fixture.workspace.clone(),
            AccountIdentity {
                provider: "lichess".into(),
                account: "Player".into(),
            },
            None,
            app.state::<AppState>(),
        )
        .await
        .unwrap()
        .unwrap();
        assert!(matches!(
            prepared.collection.unwrap().status,
            CollectionStatus::Ready
        ));
        assert_eq!(
            fixture.service.index_metadata(&target, &token).unwrap(),
            before
        );
    }

    #[test]
    fn a_current_index_is_read_without_its_write_lock() {
        let fixture = Fixture::new();
        fixture.create(
            "games",
            &game(Some("123"), "e4 e5", "first"),
            WorkspaceFileType::Game,
        );
        let collection = fixture.list().pop().unwrap();
        let id = Uuid::parse_str(&collection.id).unwrap();
        let token = CancellationToken::new();
        let target = fixture
            .service
            .target(&fixture.service.record(id, &token).unwrap())
            .unwrap();
        let (generation, _) = fixture
            .service
            .repository
            .with_write_lock_cancellable(&target, &token, || {
                std::thread::scope(|scope| {
                    let (answer, answered) = std::sync::mpsc::channel();
                    let reader = CancellationToken::new();
                    let cancel = reader.clone();
                    let (service, authority) =
                        (&fixture.service, &fixture.state.pgn_path_authority);
                    scope.spawn(move || {
                        let _ = answer.send(service.refresh(authority, id, &reader));
                    });
                    let result = answered.recv_timeout(Duration::from_secs(10));
                    cancel.cancel();
                    result.expect("a current index waits for no lock")
                })
            })
            .unwrap();
        assert_eq!(generation, collection.generation);
    }

    #[tokio::test]
    async fn listing_the_library_rebuilds_no_index() {
        let fixture = Fixture::new();
        changed_outside(&fixture, "games");
        let rebuilds = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counted = Arc::clone(&rebuilds);
        *fixture.service.rebuild_hook.lock().unwrap() = Some(Arc::new(move || {
            counted.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Ok(())
        }));
        crate::file_workspace::list_file_workspace_core(
            &fixture.workspace,
            &fixture.state.pgn_path_authority,
            &fixture.state.workspace_mutation,
            &fixture.state.pgn_repository,
            &CancellationToken::new(),
        )
        .await
        .unwrap();
        assert_eq!(rebuilds.load(std::sync::atomic::Ordering::SeqCst), 0);
        assert!(matches!(
            fixture.list().pop().unwrap().status,
            CollectionStatus::Ready
        ));
        assert_eq!(rebuilds.load(std::sync::atomic::Ordering::SeqCst), 1);
    }

    #[test]
    fn rebuild_revalidation_rollback_cancellation_and_recovery() {
        let fixture = Fixture::new();
        fixture.create(
            "games",
            &game(Some("123"), "e4 e5", "first"),
            WorkspaceFileType::Game,
        );
        let collection = fixture.list().pop().unwrap();
        let id = Uuid::parse_str(&collection.id).unwrap();
        let target = fixture
            .service
            .target(
                &fixture
                    .service
                    .record(id, &CancellationToken::new())
                    .unwrap(),
            )
            .unwrap();
        let before = fixture
            .service
            .repository
            .database_identity(&target)
            .unwrap()
            .data_revision;
        let before_moves = games::table
            .select(games::moves)
            .load::<Vec<u8>>(
                &mut *fixture
                    .service
                    .repository
                    .connection(&target, None)
                    .unwrap(),
            )
            .unwrap();
        super::super::super::player_game_count_tests::assert_player_counts(
            &mut fixture
                .service
                .repository
                .connection(&target, None)
                .unwrap(),
        );
        std::fs::write(fixture.path("games"), game(Some("456"), "d4 d5", "second")).unwrap();
        *fixture.service.rebuild_hook.lock().unwrap() = Some(Arc::new(|| {
            Err(Error::ResourceLimit(
                "simulated index storage refusal".into(),
            ))
        }));
        assert!(fixture
            .service
            .refresh(
                &fixture.state.pgn_path_authority,
                id,
                &CancellationToken::new()
            )
            .is_err());
        let mut db = fixture
            .service
            .repository
            .connection(&target, None)
            .unwrap();
        assert_eq!(
            repository::read_data_revision(&mut db).unwrap(),
            before,
            "failed rebuild published a partial generation"
        );
        assert_eq!(
            games::table
                .select(games::moves)
                .load::<Vec<u8>>(&mut *db)
                .unwrap(),
            before_moves,
            "failed rebuild exposed partially replaced game rows"
        );
        assert_eq!(
            linked_metadata(&mut db).unwrap().unwrap().0,
            collection.generation,
            "failed rebuild committed source metadata"
        );
        drop(db);
        let token = CancellationToken::new();
        let cancel = token.clone();
        *fixture.service.rebuild_hook.lock().unwrap() = Some(Arc::new(move || {
            cancel.cancel();
            Ok(())
        }));
        assert!(matches!(
            fixture
                .service
                .refresh(&fixture.state.pgn_path_authority, id, &token),
            Err(Error::Cancellation)
        ));
        let path = fixture.path("games");
        *fixture.service.rebuild_hook.lock().unwrap() = Some(Arc::new(move || {
            std::fs::write(&path, game(Some("789"), "c4 c5", "racing"))?;
            Ok(())
        }));
        assert!(
            matches!(
                fixture.service.refresh(
                    &fixture.state.pgn_path_authority,
                    id,
                    &CancellationToken::new()
                ),
                Err(Error::StaleGame)
            ),
            "racing source was published as current"
        );
        *fixture.service.rebuild_hook.lock().unwrap() = None;
        assert!(fixture
            .service
            .refresh(
                &fixture.state.pgn_path_authority,
                id,
                &CancellationToken::new()
            )
            .is_ok());
        assert_eq!(fixture.rows(&fixture.list().pop().unwrap()).len(), 1);
        super::super::super::player_game_count_tests::assert_player_counts(
            &mut fixture
                .service
                .repository
                .connection(&target, None)
                .unwrap(),
        );
    }

    #[test]
    fn malformed_games_keep_ordinal_gaps_and_identical_occurrences_remain_distinct() {
        let fixture = Fixture::new();
        let valid = game(None, "e4 e5", "kept");
        let body = format!(
            "{valid}[Event \"Malformed\"]\n[FEN \"not a position\"]\n\n*\n\n{valid}{valid}"
        );
        fixture.create("source", &body, WorkspaceFileType::Tournament);
        let collection = fixture.list().pop().unwrap();
        assert!(matches!(collection.status, CollectionStatus::Ready));
        assert_eq!(collection.omitted, 1);
        let rows = fixture.rows(&collection);
        assert_eq!(rows.len(), 3);
        let mut ordinals = rows
            .iter()
            .map(|game| game.linked.as_ref().unwrap().ordinal)
            .collect::<Vec<_>>();
        ordinals.sort_unstable();
        assert_eq!(ordinals, vec![0, 2, 3]);
        let metadata = get_db_info_blocking(
            &fixture.state.pgn_path_authority,
            &fixture.state.database_repository,
            collection.database.unwrap(),
        )
        .unwrap();
        let DatabaseInfoResult::Ready(info) = metadata.info else {
            panic!("linked collection fixture must return ready metadata");
        };
        assert_eq!(info.game_count, 3);
        assert_eq!(
            info.player_count, 3,
            "counts include the reserved Unknown player"
        );
        assert_eq!(
            std::fs::read(fixture.path("source")).unwrap(),
            body.as_bytes()
        );
    }

    /// Starts `access` on its own thread once the replaced file is in place and its folder is
    /// about to be synced, and gives it time to finish there if nothing holds it back.
    struct AfterRename {
        access: Arc<dyn Fn() + Send + Sync>,
        started: std::sync::Mutex<Option<std::thread::JoinHandle<()>>>,
        fired: std::sync::atomic::AtomicBool,
    }

    impl AfterRename {
        fn new(access: impl Fn() + Send + Sync + 'static) -> Arc<Self> {
            Arc::new(Self {
                access: Arc::new(access),
                started: std::sync::Mutex::new(None),
                fired: std::sync::atomic::AtomicBool::new(false),
            })
        }

        fn join(&self) {
            let started = self.started.lock().unwrap().take();
            started
                .expect("the access must start after the rename")
                .join()
                .unwrap();
        }
    }

    impl fs::AtomicWriterInjector for AfterRename {
        fn inject(&self, point: fs::AtomicFileFaultPoint) -> std::io::Result<()> {
            if point == fs::AtomicFileFaultPoint::ParentSync
                && !self.fired.swap(true, std::sync::atomic::Ordering::SeqCst)
            {
                let access = Arc::clone(&self.access);
                let started = std::thread::spawn(move || access());
                let until = std::time::Instant::now() + Duration::from_millis(500);
                while !started.is_finished() && std::time::Instant::now() < until {
                    std::thread::sleep(Duration::from_millis(5));
                }
                *self.started.lock().unwrap() = Some(started);
            }
            Ok(())
        }
    }

    fn list_folder(fixture: &Fixture) -> impl Fn() + Send + Sync + 'static {
        let (authority, workspace) = (
            fixture.state.pgn_path_authority.clone(),
            fixture.workspace.clone(),
        );
        move || {
            crate::file_workspace::collect_tree_for_test(
                &authority,
                &workspace,
                &CancellationToken::new(),
            )
            .unwrap();
        }
    }

    fn current_revision(fixture: &Fixture, file: &FileWorkspaceHandle) -> Result<String, Error> {
        let snapshot = fixture.state.pgn_path_authority.with_mut(|authority| {
            authority
                .resolve(file.path_ref(), PathOperation::ReadPgn, &[])?
                .pgn_snapshot()
        })??;
        Ok(pgn::revision_string(&snapshot))
    }

    async fn save_with_access_after_rename(
        fixture: &Fixture,
        file: &FileWorkspaceHandle,
        linked: bool,
        access: impl Fn() + Send + Sync + 'static,
    ) -> pgn::WriteStamp {
        use tauri::Manager;
        let stamp = pgn::game_stamp(&std::fs::read(fixture.path("games")).unwrap());
        let after_rename = AfterRename::new(access);
        fixture
            .state
            .pgn_repository
            .set_atomic_file_injector(Some(after_rename.clone()))
            .unwrap();
        let app = fixture.app();
        let written = pgn::write_game(
            file.clone(),
            0,
            game(Some("1"), "e4 e5", "another word"),
            if linked {
                pgn::WriteExpectation::LinkedGame {
                    stamp,
                    revision: current_revision(fixture, file).unwrap(),
                }
            } else {
                pgn::WriteExpectation::Game { stamp }
            },
            app.state::<AppState>(),
        )
        .await
        .unwrap();
        after_rename.join();
        written
    }

    #[tokio::test]
    async fn save_keeps_the_open_handle_when_the_folder_is_listed_after_the_rename() {
        for purpose in [WorkspaceFileType::Game, WorkspaceFileType::Other] {
            let linked = purpose == WorkspaceFileType::Game;
            let fixture = Fixture::new();
            let file = fixture.create("games", &game(Some("1"), "e4 e5", "a word"), purpose);
            fixture.list();
            let written =
                save_with_access_after_rename(&fixture, &file, linked, list_folder(&fixture)).await;
            assert_eq!(current_revision(&fixture, &file).ok(), written.revision);
            assert!(written.stamp.is_some());
        }
    }

    #[tokio::test]
    async fn a_listing_during_the_next_save_does_not_refuse_it() {
        use tauri::Manager;
        for list_during_save in [false, true] {
            let fixture = Fixture::new();
            let first = game(Some("1"), "e4 e5", "a word");
            let file = fixture.create("games", &first, WorkspaceFileType::Game);
            fixture.list();
            let app = fixture.app();
            let one = pgn::write_game(
                file.clone(),
                0,
                game(Some("1"), "e4 e5", "second word"),
                pgn::WriteExpectation::LinkedGame {
                    stamp: pgn::game_stamp(first.as_bytes()),
                    revision: current_revision(&fixture, &file).unwrap(),
                },
                app.state::<AppState>(),
            )
            .await
            .unwrap();
            let (hook, entered, release) = pgn::BoundedHook::new();
            fixture
                .state
                .pgn_repository
                .set_edit_worker_hook(Some(hook))
                .unwrap();
            let write = pgn::write_game(
                file.clone(),
                0,
                game(Some("1"), "e4 e5", "third word"),
                pgn::WriteExpectation::LinkedGame {
                    stamp: one.stamp.unwrap(),
                    revision: one.revision.unwrap(),
                },
                app.state::<AppState>(),
            );
            tokio::pin!(write);
            tokio::select! { _ = &mut write => panic!("the save finished before the listing"), result = entered => result.unwrap() }
            if list_during_save {
                fixture.list();
            }
            release.send(()).unwrap();
            let result = write.await;
            assert!(
                result.is_ok(),
                "list_during_save={list_during_save}: {:?}",
                result.err()
            );
        }
    }

    // The renderer asks for this at the start and end of every save.
    #[tokio::test]
    async fn save_keeps_the_open_handle_when_its_collection_is_checked_after_the_rename() {
        let fixture = Fixture::new();
        let body = game(Some("1"), "e4 e5", "a word");
        let file = fixture.create("games", &body, WorkspaceFileType::Game);
        let database = fixture.list().pop().unwrap().database.unwrap();
        let (authority, service) = (
            fixture.state.pgn_path_authority.clone(),
            fixture.service.clone(),
        );
        let written = save_with_access_after_rename(&fixture, &file, true, move || {
            service
                .metadata_for_database(&authority, &database, &CancellationToken::new())
                .unwrap();
        })
        .await;
        assert_eq!(current_revision(&fixture, &file).ok(), written.revision);
        assert!(written.stamp.is_some());
    }

    /// The renderer asks for a collection's state at any time. The check finds the source gone while
    /// a rename has moved the file and not yet its entry, and looks for it in the folder.
    #[test]
    fn a_rename_keeps_its_entry_when_the_collection_is_checked_in_the_middle() {
        let fixture = Fixture::new();
        let body = game(Some("1"), "e4 e5", "a word");
        let file = fixture.create("games", &body, WorkspaceFileType::Game);
        let collection = fixture.list().pop().unwrap();
        let database = collection.database.unwrap();
        let (authority, service) = (
            fixture.state.pgn_path_authority.clone(),
            fixture.service.clone(),
        );
        let check = crate::file_workspace::run_in_the_middle_of_the_next_rename(
            &fixture.state.workspace_mutation,
            move || service.metadata_for_database(&authority, &database, &CancellationToken::new()),
        );
        let renamed = fixture.rename(&file, "renamed");
        let checked = check.recv().expect("a check ran").join().unwrap();
        renamed.unwrap();
        let checked = checked.unwrap().unwrap();
        assert_eq!(checked.file, file);
        assert_eq!(checked.status, CollectionStatus::Stale);
        assert!(!fixture.path("games").exists());
        assert_eq!(
            relative_locator(&fixture.state.pgn_path_authority, &fixture.workspace, &file).unwrap(),
            [OsString::from("renamed.pgn")]
        );
        let listed = fixture.list();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, collection.id);
        assert_eq!(listed[0].file, file);
        assert_eq!(listed[0].status, CollectionStatus::Ready);
    }

    #[test]
    fn a_collection_checked_while_its_source_moves_does_not_take_a_new_file_at_the_old_place() {
        for (change, status) in [
            ("trash", CollectionStatus::Unavailable),
            ("rename", CollectionStatus::Stale),
        ] {
            let fixture = Fixture::new();
            let body = game(Some("1"), "e4 e5", "a word");
            let file = fixture.create("games", &body, WorkspaceFileType::Game);
            let collection = fixture.list().pop().unwrap();
            let database = collection.database.unwrap();
            let (authority, service) = (
                fixture.state.pgn_path_authority.clone(),
                fixture.service.clone(),
            );
            let path = fixture.path("games");
            let check = crate::file_workspace::run_in_the_middle_of_the_next_rename(
                &fixture.state.workspace_mutation,
                move || {
                    std::fs::write(path, game(Some("2"), "d4 d5", "another game")).unwrap();
                    service.metadata_for_database(&authority, &database, &CancellationToken::new())
                },
            );
            if change == "trash" {
                fixture.trash(&file);
            } else {
                fixture.rename(&file, "renamed").unwrap();
            }
            let checked = check.recv().expect("a check ran").join().unwrap();
            assert_eq!(checked.unwrap().unwrap().status, status, "{change}");
            let id = Uuid::parse_str(&collection.id).unwrap();
            let record = fixture
                .service
                .record(id, &CancellationToken::new())
                .unwrap();
            assert_eq!(record.file, file, "{change}");
            if change == "rename" {
                assert_eq!(record.locator, [OsString::from("renamed.pgn")]);
            }
        }
    }

    #[test]
    fn a_collection_checked_while_another_source_takes_its_place_leaves_that_one_alone() {
        let fixture = Fixture::new();
        let gone = fixture.create(
            "games",
            &game(Some("1"), "e4 e5", "a word"),
            WorkspaceFileType::Game,
        );
        let other = fixture.create(
            "other",
            &game(Some("2"), "d4 d5", "another word"),
            WorkspaceFileType::Game,
        );
        let listed = fixture.list();
        let of = |file: &FileWorkspaceHandle| {
            let found = listed.iter().find(|entry| entry.file == *file).unwrap();
            found.clone()
        };
        let (gone, other_id) = (of(&gone), of(&other).id);
        std::fs::remove_file(fixture.path("games")).unwrap();
        std::fs::remove_file(fixture.path("games").with_extension("info")).unwrap();
        let (authority, service) = (
            fixture.state.pgn_path_authority.clone(),
            fixture.service.clone(),
        );
        let database = gone.database.unwrap();
        let check = crate::file_workspace::run_in_the_middle_of_the_next_rename(
            &fixture.state.workspace_mutation,
            move || service.metadata_for_database(&authority, &database, &CancellationToken::new()),
        );
        fixture.rename(&other, "games").unwrap();
        let checked = check.recv().expect("a check ran").join().unwrap();
        assert_eq!(checked.unwrap().unwrap().status, CollectionStatus::Missing);
        let after = fixture.list();
        let owner = after.iter().find(|entry| entry.id == other_id).unwrap();
        assert_eq!(owner.file, other);
        assert_eq!(owner.status, CollectionStatus::Ready);
        assert!(after
            .iter()
            .all(|entry| entry.id == other_id || entry.file != other));
    }

    /// Each read is the first one after a rename in the file manager.
    #[test]
    fn a_read_after_a_rename_outside_studio_uses_the_file_under_its_new_name() {
        let fixture = Fixture::new();
        let body = game(Some("1"), "e4 e5", "a word");
        fixture.create("games", &body, WorkspaceFileType::Game);
        let database = fixture.list().pop().unwrap().database.unwrap();
        let (service, authority) = (&fixture.service, &fixture.state.pgn_path_authority);
        let token = CancellationToken::new();
        let mut name = "games".to_string();
        for read in ["export", "game", "selection", "metadata", "description"] {
            for extension in ["pgn", "info"] {
                std::fs::rename(
                    fixture.path(&name).with_extension(extension),
                    fixture.path(read).with_extension(extension),
                )
                .unwrap();
            }
            name = read.into();
            let found = match read {
                "export" => {
                    let snapshot = service.export_snapshot(authority, &database, &token);
                    // A snapshot carries no name: the old one would not resolve.
                    assert!(snapshot.unwrap().is_some());
                    continue;
                }
                "game" => {
                    let found = service.source_game(
                        authority,
                        CollectionOf::Database(&database),
                        SourceGameKey::Ordinal(0),
                        &token,
                    );
                    let SourceGameLookup::Found(found) = found.unwrap() else {
                        panic!("the game is not found");
                    };
                    let locator = relative_locator(authority, &fixture.workspace, &found.file);
                    locator.unwrap()[0].clone().into_string().unwrap()
                }
                "selection" => {
                    let sources =
                        service.listed_sources(authority, &database, GameQuery::new(), &token);
                    sources.unwrap().unwrap().record.source_name()
                }
                "metadata" => {
                    let found = service.metadata_for_database(authority, &database, &token);
                    found.unwrap().unwrap().name
                }
                _ => {
                    let records = CollectionService::state(&mut service.lock(&token).unwrap())
                        .unwrap()
                        .records
                        .clone();
                    let described = service.describe(authority, &records[0], &token).unwrap();
                    assert_eq!(described.status, CollectionStatus::Ready);
                    described.name
                }
            };
            assert_eq!(found, format!("{read}.pgn"));
        }
    }

    #[test]
    fn a_check_after_a_rename_outside_studio_uses_the_files_new_type() {
        let fixture = Fixture::new();
        let body = game(Some("1"), "e4 e5", "a word");
        fixture.create("games", &body, WorkspaceFileType::Game);
        let database = fixture.list().pop().unwrap().database.unwrap();
        std::fs::rename(fixture.path("games"), fixture.path("lines")).unwrap();
        std::fs::remove_file(fixture.path("games").with_extension("info")).unwrap();
        std::fs::write(
            fixture.path("lines").with_extension("info"),
            br#"{"type":"repertoire","tags":[]}"#,
        )
        .unwrap();
        let checked = fixture
            .service
            .metadata_for_database(
                &fixture.state.pgn_path_authority,
                &database,
                &CancellationToken::new(),
            )
            .unwrap()
            .unwrap();
        assert_eq!(checked.status, CollectionStatus::Retired);
        assert_eq!(checked.database, None);
    }

    #[test]
    fn export_keeps_the_destination_handle_when_the_folder_is_listed_after_the_rename() {
        let fixture = Fixture::new();
        let body = game(Some("1"), "e4 e5", "a word");
        let file = fixture.create("games", &body, WorkspaceFileType::Other);
        let after_rename = AfterRename::new(list_folder(&fixture));
        let injector = fs::install_test_atomic_file_injector(after_rename.clone());
        pgn::PgnExportTarget::prepare(&fixture.state.pgn_path_authority, &file)
            .unwrap()
            .replace(
                &CancellationToken::new(),
                crate::error::DurabilityStage::NativeExport,
                |target| {
                    use std::io::Write;
                    target.write_all(b"1. d4 *\n").map_err(Error::from)
                },
            )
            .unwrap();
        drop(injector);
        after_rename.join();
        current_revision(&fixture, &file).unwrap();
    }

    #[tokio::test]
    async fn library_sync_download_keeps_the_open_handle_when_the_folder_is_listed_after_the_rename(
    ) {
        let fixture = Fixture::new();
        let body = game(Some("1"), "e4 e5", "a word");
        let file = fixture.create("games", &body, WorkspaceFileType::Other);
        let versions = fixture.version_history();
        let after_rename = AfterRename::new(list_folder(&fixture));
        fixture
            .state
            .pgn_repository
            .set_atomic_file_injector(Some(after_rename.clone()))
            .unwrap();
        let download = game(Some("1"), "d4 d5", "from the other computer");
        let stale = pgn::replace_pgn_with_download(
            fixture.state.pgn_path_authority.clone(),
            fixture.state.pgn_repository.clone(),
            &file,
            "old".into(),
            download.clone().into_bytes(),
            CancellationToken::new(),
        )
        .await;
        assert!(matches!(stale, Err(Error::StaleGame)), "{stale:?}");
        assert!(
            versions.summaries().unwrap().is_empty(),
            "a stale download took a version"
        );
        pgn::replace_pgn_with_download(
            fixture.state.pgn_path_authority.clone(),
            fixture.state.pgn_repository.clone(),
            &file,
            current_revision(&fixture, &file).unwrap(),
            download.clone().into_bytes(),
            CancellationToken::new(),
        )
        .await
        .unwrap();
        assert_eq!(
            std::fs::read_to_string(fixture.path("games")).unwrap(),
            download
        );
        assert_eq!(versions.summaries().unwrap().len(), 1);
        after_rename.join();
        current_revision(&fixture, &file).unwrap();
    }

    /// Saves go on while a folder is walked: a file the walk has already seen is replaced, twice,
    /// before the listing commits.
    #[test]
    fn listing_keeps_the_open_handle_of_a_file_saved_after_the_walk_saw_it() {
        let fixture = Fixture::new();
        for name in ["first", "second"] {
            let body = game(Some("1"), "e4 e5", name);
            fixture.create(name, &body, WorkspaceFileType::Other);
        }
        let list = || {
            let (listing, _) = crate::file_workspace::collect_tree_for_test(
                &fixture.state.pgn_path_authority,
                &fixture.workspace,
                &CancellationToken::new(),
            )
            .unwrap();
            listing
                .entries
                .into_iter()
                .map(|entry| (entry.name, entry.handle))
                .collect::<BTreeMap<_, _>>()
        };
        let open = list();
        let saved = Arc::new(std::sync::Mutex::new(None));
        let (authority, handles, result) = (
            fixture.state.pgn_path_authority.clone(),
            open.clone(),
            saved.clone(),
        );
        let mut seen = None;
        crate::file_workspace::set_workspace_listing_pre_confirm_hook(Some(Box::new(
            move |entry| {
                let name = entry
                    .name
                    .to_string_lossy()
                    .trim_end_matches(".pgn")
                    .to_owned();
                let previous = seen.replace(name.clone());
                let Some(previous) = previous.filter(|previous| *previous != name) else {
                    return;
                };
                for word in ["one", "two"] {
                    pgn::PgnExportTarget::prepare(&authority, &handles[&previous])
                        .unwrap()
                        .replace(
                            &CancellationToken::new(),
                            crate::error::DurabilityStage::NativeExport,
                            |target| {
                                use std::io::Write;
                                writeln!(target, "1. e4 {{ {word} }} *").map_err(Error::from)
                            },
                        )
                        .unwrap();
                }
                *result.lock().unwrap() = Some(previous);
            },
        )));
        let listed = list();
        crate::file_workspace::set_workspace_listing_pre_confirm_hook(None);
        let saved = saved
            .lock()
            .unwrap()
            .take()
            .expect("a save during the walk");
        assert_eq!(listed, open);
        current_revision(&fixture, &open[&saved]).unwrap();
    }

    #[tokio::test]
    async fn app_save_append_delete_and_native_cache_write_refusal() {
        use tauri::Manager;
        let fixture = Fixture::new();
        let original = game(Some("123"), "e4 e5", "original");
        let file = fixture.create("games", &original, WorkspaceFileType::Game);
        let collection = fixture.list().pop().unwrap();
        let first = fixture.rows(&collection).pop().unwrap();
        let locator = first.linked.unwrap();
        let app = fixture.app();
        assert!(write_db_game(
            collection.database.clone().unwrap(),
            first.id,
            game(None, "d4 d5", "stale database writer"),
            first.stamp.unwrap(),
            app.state::<AppState>()
        )
        .await
        .is_err());
        assert!(matches!(
            pgn::write_game(
                file.clone(),
                0,
                game(None, "c4 c5", "unqualified file write"),
                pgn::WriteExpectation::Game {
                    stamp: locator.stamp.clone()
                },
                app.state::<AppState>()
            )
            .await,
            Err(Error::StaleGame)
        ));
        assert!(matches!(
            pgn::set_games_orientation(
                file.clone(),
                vec![0],
                crate::db::BoardOrientation::Black,
                app.state::<AppState>()
            )
            .await,
            Err(Error::StaleGame)
        ));
        for operation in [PathOperation::DatabaseCreate, PathOperation::DatabaseMutate] {
            assert!(resolve_database(
                &fixture.state.pgn_path_authority,
                collection.database.as_ref().unwrap(),
                operation
            )
            .is_err());
        }
        let changed = game(Some("123"), "d4 d5", "changed, with $1 and a custom header");
        let versions = fixture.version_history();
        let resolved = fixture
            .state
            .pgn_path_authority
            .with_mut(|authority| authority.resolve(file.path_ref(), PathOperation::WritePgn, &[]))
            .unwrap()
            .unwrap();
        let written = pgn::write_game_core(
            fixture.state.operations.accept("write_game").unwrap(),
            resolved,
            0,
            changed.clone(),
            pgn::WriteExpectation::LinkedGame {
                stamp: locator.stamp,
                revision: locator.generation,
            },
            fixture.state.pgn_repository.clone(),
            Some(pgn::PgnCapabilityRebind::new(
                fixture.state.pgn_path_authority.clone(),
                &file,
            )),
        )
        .await
        .unwrap();
        assert_eq!(versions.summaries().unwrap().len(), 1);
        assert_eq!(written.linked.as_ref().unwrap().ordinal, 0);
        assert_eq!(
            written.linked.as_ref().unwrap().generation,
            *written.revision.as_ref().unwrap()
        );
        let after = fixture.list().pop().unwrap();
        assert_ne!(collection.generation, after.generation);
        assert_eq!(
            std::fs::read(fixture.path("games")).unwrap(),
            changed.as_bytes()
        );
        let selected = fixture.rows(&after).pop().unwrap().linked.unwrap();
        let resolved = fixture
            .state
            .pgn_path_authority
            .with_mut(|authority| authority.resolve(file.path_ref(), PathOperation::WritePgn, &[]))
            .unwrap()
            .unwrap();
        pgn::delete_game_core(
            fixture.state.operations.accept("delete_game").unwrap(),
            resolved,
            selected.ordinal,
            selected.stamp,
            selected.generation,
            fixture.state.pgn_repository.clone(),
            Some(pgn::PgnCapabilityRebind::new(
                fixture.state.pgn_path_authority.clone(),
                &file,
            )),
        )
        .await
        .unwrap();
        assert!(fixture.rows(&fixture.list().pop().unwrap()).is_empty());
        let appended = pgn::write_game(
            file.clone(),
            0,
            original,
            pgn::WriteExpectation::Append,
            app.state::<AppState>(),
        )
        .await
        .unwrap();
        let locator = appended.linked.unwrap();
        assert_eq!(locator.ordinal, 0);
        assert_eq!(Some(locator.generation.clone()), appended.revision);
        let saved = pgn::write_game(
            file,
            0,
            game(Some("123"), "c4 c5", "edited appended game"),
            pgn::WriteExpectation::LinkedGame {
                stamp: locator.stamp,
                revision: locator.generation,
            },
            app.state::<AppState>(),
        )
        .await
        .unwrap();
        assert!(saved.linked.is_some());
        assert!(fixture.rows(&fixture.list().pop().unwrap())[0]
            .moves
            .contains("c4"));
    }

    #[tokio::test]
    async fn database_only_migration_restart_overlap_restore_and_private_batch_conflict() {
        let mut fixture = Fixture::new();
        let original = game(Some("123"), "e4 e5", "database annotations");
        let database = fixture.reference("account", &original);
        std::fs::remove_file(fixture.path("import-account")).unwrap();
        assert!(
            !fixture.path("import-account").exists(),
            "database-only migration still had its old import PGN"
        );
        let intent = fixture.migration(database.clone(), None, MigrationChoice::Database);
        let migrated = fixture
            .service
            .migrate(
                &fixture.state.pgn_path_authority,
                &fixture.state.workspace_mutation,
                intent.clone(),
                &CancellationToken::new(),
            )
            .unwrap();
        assert!(
            resolve_database(
                &fixture.state.pgn_path_authority,
                &database,
                PathOperation::DatabaseMutate
            )
            .is_err(),
            "retired pre-link database remained writable"
        );
        fixture.restart();
        let id = Uuid::parse_str(&migrated.id).unwrap();
        let batch = fixture.create("batch", &original, WorkspaceFileType::Other);
        let outcome = Arc::clone(&fixture.service)
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                id,
                batch,
                CancellationToken::new(),
            )
            .await
            .unwrap();
        assert_eq!(
            outcome.appended, 0,
            "ID-bearing provider game duplicated its migrated ID-less occurrence"
        );
        assert!(outcome.committed && outcome.index_ready);
        assert_eq!(fixture.rows(&fixture.list().pop().unwrap()).len(), 1);
        let first = fixture.create(
            "pending-first",
            &game(Some("456"), "d4 d5", "one"),
            WorkspaceFileType::Other,
        );
        let second = fixture.create(
            "pending-second",
            &game(Some("789"), "c4 c5", "two"),
            WorkspaceFileType::Other,
        );
        fixture
            .service
            .stage_batch(
                &fixture.state.pgn_path_authority,
                id,
                first.clone(),
                &CancellationToken::new(),
            )
            .unwrap();
        assert!(
            matches!(
                fixture.service.stage_batch(
                    &fixture.state.pgn_path_authority,
                    id,
                    second,
                    &CancellationToken::new()
                ),
                Err(Error::Conflict(_))
            ),
            "new input silently received the old pending batch"
        );
        fixture.restart();
        let owned = fixture
            .service
            .pending_source(
                &fixture.state.pgn_path_authority,
                id,
                &CancellationToken::new(),
            )
            .unwrap()
            .unwrap();
        assert_ne!(
            owned, first,
            "recovery depends on an overwritten provider download"
        );
        let outcome = Arc::clone(&fixture.service)
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                id,
                owned,
                CancellationToken::new(),
            )
            .await
            .unwrap();
        assert_eq!(outcome.appended, 1);
        let destination_path = fixture.directory.path().join("restored.db3");
        File::create(&destination_path).unwrap();
        let destination = DatabaseHandle::new(
            fixture
                .state
                .pgn_path_authority
                .with_mut(|authority| {
                    authority.get_or_create_persistent_file(
                        &destination_path,
                        "restored",
                        vec![
                            PathOperation::DatabaseCreate,
                            PathOperation::DatabaseRead,
                            PathOperation::DatabaseMutate,
                        ],
                    )
                })
                .unwrap()
                .unwrap()
                .id,
        );
        fixture
            .service
            .restore_archive(
                &fixture.state.pgn_path_authority,
                id,
                &destination,
                &CancellationToken::new(),
            )
            .unwrap();
        fixture.restart();
        fixture
            .service
            .restore_archive(
                &fixture.state.pgn_path_authority,
                id,
                &destination,
                &CancellationToken::new(),
            )
            .unwrap();
        assert_eq!(
            get_games_blocking(
                &fixture.state.pgn_path_authority,
                &fixture.state.database_repository,
                destination,
                GameQuery::new(),
                &CancellationToken::new()
            )
            .unwrap()
            .data
            .len(),
            1,
            "archive restore lost the original accumulated database"
        );
    }

    #[test]
    fn corrupt_registry_is_preserved_without_inventing_a_source() {
        let mut fixture = Fixture::new();
        fixture.create(
            "games",
            &game(None, "e4 e5", "kept"),
            WorkspaceFileType::Game,
        );
        fixture.list();
        let path = fixture.service.root.path().join(REGISTRY);
        let corrupt = b"{unsupported and incomplete";
        std::fs::write(&path, corrupt).unwrap();
        fixture.restart();
        assert!(fixture
            .service
            .record(Uuid::new_v4(), &CancellationToken::new())
            .is_err());
        assert_eq!(std::fs::read(path).unwrap(), corrupt);
        assert_eq!(
            std::fs::read(fixture.path("games")).unwrap(),
            game(None, "e4 e5", "kept").as_bytes()
        );
        assert_eq!(
            supported(),
            cfg!(any(target_os = "linux", target_os = "macos"))
        );
    }

    #[test]
    fn account_file_names_are_readable_with_numbered_and_id_fallbacks() {
        let id = Uuid::nil();
        assert_eq!(
            account_file_name("GGalile0", "chesscom", 1, id),
            "GGalile0 (Chess.com)"
        );
        assert_eq!(
            account_file_name("ggalileo", "lichess", 1, id),
            "ggalileo (Lichess)"
        );
        assert_eq!(
            account_file_name("GGalile0", "chesscom", 2, id),
            "GGalile0 (Chess.com) 2"
        );
        assert_eq!(
            account_file_name("GGalile0", "lichess", ACCOUNT_FILE_NAME_NUMBERED_MAX, id),
            format!("GGalile0 (Lichess) {ACCOUNT_FILE_NAME_NUMBERED_MAX}")
        );
        assert_eq!(
            account_file_name(
                "GGalile0",
                "lichess",
                ACCOUNT_FILE_NAME_NUMBERED_MAX + 1,
                id
            ),
            format!("GGalile0 (Lichess) {id}")
        );
    }

    #[tokio::test]
    async fn account_preparation_numbers_a_taken_name_and_persists_it() {
        use tauri::Manager;
        let fixture = Fixture::new();
        let folder = fixture.account_folder();
        std::fs::create_dir(&folder).unwrap();
        std::fs::write(folder.join("GGalile0 (Chess.com).pgn"), b"foreign").unwrap();
        std::fs::write(folder.join("GGalile0 (Chess.com) 2.pgn"), b"foreign").unwrap();
        let app = fixture.app();
        let prepared = prepare_account_collection(
            fixture.workspace.clone(),
            AccountIdentity {
                provider: "chesscom".into(),
                account: "GGalile0".into(),
            },
            None,
            app.state::<AppState>(),
        )
        .await
        .unwrap()
        .unwrap();
        let collection = prepared.collection.unwrap();
        let record = fixture
            .service
            .record(
                Uuid::parse_str(&collection.id).unwrap(),
                &CancellationToken::new(),
            )
            .unwrap();
        assert_eq!(
            record.locator,
            vec![
                OsString::from(ACCOUNT_COLLECTION_FOLDER),
                OsString::from("GGalile0 (Chess.com) 3.pgn")
            ]
        );
        assert_eq!(
            std::fs::read(folder.join("GGalile0 (Chess.com).pgn")).unwrap(),
            b"foreign"
        );
        assert_eq!(
            std::fs::read(folder.join("GGalile0 (Chess.com) 2.pgn")).unwrap(),
            b"foreign"
        );
        assert_eq!(
            std::fs::read(folder.join("GGalile0 (Chess.com) 3.pgn")).unwrap(),
            b""
        );

        let repeated = prepare_account_collection(
            fixture.workspace.clone(),
            AccountIdentity {
                provider: "chesscom".into(),
                account: "ggalile0".into(),
            },
            None,
            app.state::<AppState>(),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(repeated.collection.unwrap().id, collection.id);
    }

    #[tokio::test]
    async fn account_preparation_falls_back_to_the_id_after_every_numbered_name() {
        use tauri::Manager;
        let fixture = Fixture::new();
        let folder = fixture.account_folder();
        std::fs::create_dir(&folder).unwrap();
        std::fs::write(folder.join("Player (Lichess).pgn"), b"foreign").unwrap();
        for n in 2..=ACCOUNT_FILE_NAME_NUMBERED_MAX {
            std::fs::write(folder.join(format!("Player (Lichess) {n}.pgn")), b"foreign").unwrap();
        }
        let app = fixture.app();
        let collection = prepare_account_collection(
            fixture.workspace.clone(),
            AccountIdentity {
                provider: "lichess".into(),
                account: "Player".into(),
            },
            None,
            app.state::<AppState>(),
        )
        .await
        .unwrap()
        .unwrap()
        .collection
        .unwrap();
        let record = fixture
            .service
            .record(
                Uuid::parse_str(&collection.id).unwrap(),
                &CancellationToken::new(),
            )
            .unwrap();
        assert_eq!(
            record.locator,
            vec![
                OsString::from(ACCOUNT_COLLECTION_FOLDER),
                OsString::from(format!("Player (Lichess) {}.pgn", collection.id))
            ]
        );
    }

    #[tokio::test]
    async fn account_preparation_prefers_the_readable_name_over_a_taken_legacy_name() {
        use tauri::Manager;
        let fixture = Fixture::new();
        let account = AccountIdentity {
            provider: "chesscom".into(),
            account: "player".into(),
        };
        let id = Uuid::new_v4();
        let legacy = format!("chesscom-player-{id}");
        std::fs::write(fixture.path(&legacy), b"foreign").unwrap();
        {
            let mut guard = fixture.service.lock(&CancellationToken::new()).unwrap();
            let mut registry = CollectionService::state(&mut guard).unwrap().clone();
            registry.creations.push(CreationIntent {
                id,
                workspace: fixture.workspace.clone(),
                name: legacy.clone(),
                account: account.clone(),
                identity: None,
                folder: None,
            });
            fixture.service.save(&mut guard, registry).unwrap();
        }
        let app = fixture.app();
        let collection = prepare_account_collection(
            fixture.workspace.clone(),
            AccountIdentity {
                account: "Player".into(),
                ..account
            },
            None,
            app.state::<AppState>(),
        )
        .await
        .unwrap()
        .unwrap()
        .collection
        .unwrap();
        assert_eq!(collection.id, id.to_string());
        let record = fixture
            .service
            .record(id, &CancellationToken::new())
            .unwrap();
        assert_eq!(
            record.locator,
            vec![OsString::from("Player (Chess.com).pgn")]
        );
        assert_eq!(std::fs::read(fixture.path(&legacy)).unwrap(), b"foreign");
    }

    #[tokio::test]
    async fn account_preparation_persists_the_next_name_without_a_stale_identity() {
        use std::sync::{
            atomic::{AtomicBool, Ordering},
            Mutex,
        };
        use tauri::Manager;
        // Loses the publication race for the plain name after the owner recorded the temp
        // file's identity, then stops before the numbered candidate's temp file exists.
        struct RaceThenStop {
            registry: PathBuf,
            library: PathBuf,
            raced: AtomicBool,
            stopped: Mutex<Option<Option<(u64, u64)>>>,
        }
        impl fs::AtomicWriterInjector for RaceThenStop {
            fn inject(&self, point: fs::AtomicFileFaultPoint) -> std::io::Result<()> {
                if !self.registry.exists() {
                    return Ok(());
                }
                let registry: Registry = serde_json::from_slice(&std::fs::read(&self.registry)?)
                    .map_err(std::io::Error::other)?;
                let Some(creation) = registry.creations.first() else {
                    return Ok(());
                };
                if point == fs::AtomicFileFaultPoint::Rename
                    && creation.name == "Player (Chess.com)"
                    && creation.identity.is_some()
                    && !self.raced.swap(true, Ordering::SeqCst)
                {
                    std::fs::write(
                        creation_directory(&self.library, creation).join("Player (Chess.com).pgn"),
                        b"foreign",
                    )?;
                }
                if point == fs::AtomicFileFaultPoint::TempfileCreate
                    && creation.name == "Player (Chess.com) 2"
                {
                    *self.stopped.lock().unwrap() = Some(creation.identity);
                    return Err(std::io::Error::other(
                        "induced stop before the next candidate",
                    ));
                }
                Ok(())
            }
        }
        let fixture = Fixture::new();
        let library = fixture.directory.path().join("library");
        let injector = Arc::new(RaceThenStop {
            registry: fixture.service.root.path().join(REGISTRY),
            library: library.clone(),
            raced: AtomicBool::new(false),
            stopped: Mutex::new(None),
        });
        let fault = fs::install_test_atomic_file_injector(injector.clone());
        let account = AccountIdentity {
            provider: "chesscom".into(),
            account: "Player".into(),
        };
        let app = fixture.app();
        assert!(prepare_account_collection(
            fixture.workspace.clone(),
            account.clone(),
            None,
            app.state::<AppState>()
        )
        .await
        .is_err());
        drop(fault);
        assert!(
            injector.raced.load(Ordering::SeqCst),
            "publication race did not fire"
        );
        assert_eq!(
            *injector.stopped.lock().unwrap(),
            Some(None),
            "the next candidate was not persisted, or kept the lost attempt's identity"
        );
        assert_eq!(
            std::fs::read(fixture.account_path("Player (Chess.com)")).unwrap(),
            b"foreign"
        );
        assert!(!fixture.account_path("Player (Chess.com) 2").exists());

        let collection = prepare_account_collection(
            fixture.workspace.clone(),
            account,
            None,
            app.state::<AppState>(),
        )
        .await
        .unwrap()
        .unwrap()
        .collection
        .unwrap();
        let record = fixture
            .service
            .record(
                Uuid::parse_str(&collection.id).unwrap(),
                &CancellationToken::new(),
            )
            .unwrap();
        assert_eq!(
            record.locator,
            vec![
                OsString::from(ACCOUNT_COLLECTION_FOLDER),
                OsString::from("Player (Chess.com) 2.pgn")
            ]
        );
        assert_eq!(
            std::fs::read(fixture.account_path("Player (Chess.com)")).unwrap(),
            b"foreign"
        );
    }

    #[tokio::test]
    async fn account_preparation_recovers_an_in_flight_intent_under_its_legacy_name() {
        use tauri::Manager;
        let fixture = Fixture::new();
        let account = AccountIdentity {
            provider: "chesscom".into(),
            account: "player".into(),
        };
        let mut creation = interrupt_account_before_sidecar(&fixture, &account).await;
        // An intent persisted by a build that named account files `<provider>-<account>-<id>`
        // and created them at the top of the workspace, before account folders.
        let legacy = format!("chesscom-player-{}", creation.id);
        std::fs::rename(fixture.creation_path(&creation), fixture.path(&legacy)).unwrap();
        creation.name = legacy.clone();
        creation.folder = None;
        {
            let mut guard = fixture.service.lock(&CancellationToken::new()).unwrap();
            let mut registry = CollectionService::state(&mut guard).unwrap().clone();
            registry.creations = vec![creation.clone()];
            fixture.service.save(&mut guard, registry).unwrap();
        }
        let app = fixture.app();
        let prepared = prepare_account_collection(
            fixture.workspace.clone(),
            AccountIdentity {
                account: "Player".into(),
                ..account.clone()
            },
            None,
            app.state::<AppState>(),
        )
        .await
        .unwrap()
        .unwrap();
        let collection = prepared.collection.unwrap();
        assert_eq!(collection.id, creation.id.to_string());
        let record = fixture
            .service
            .record(creation.id, &CancellationToken::new())
            .unwrap();
        assert_eq!(
            record.locator,
            vec![OsString::from(format!("{legacy}.pgn"))]
        );
        assert!(!fixture.path("Player (Chess.com)").exists());
        assert!(!fixture.account_path("Player (Chess.com)").exists());
        assert_eq!(fixture.list().len(), 1);
    }

    #[tokio::test]
    async fn account_preparation_creates_and_reuses_one_source_with_pending_recovery() {
        use tauri::Manager;
        let mut fixture = Fixture::new();
        let app = fixture.app();
        let canonical = AccountIdentity {
            provider: "chesscom".into(),
            account: "player".into(),
        };
        let first = prepare_account_collection(
            fixture.workspace.clone(),
            AccountIdentity {
                account: "Player".into(),
                ..canonical.clone()
            },
            None,
            app.state::<AppState>(),
        )
        .await
        .unwrap()
        .unwrap();
        assert!(!first.migration_required);
        assert!(first.pending_batch.is_none());
        let collection = first.collection.unwrap();
        assert_eq!(collection.account, Some(canonical.clone()));
        assert_eq!(collection.status, CollectionStatus::Ready);
        assert!(collection.database.is_some());
        assert!(collection.retired_database.is_none());
        let id = Uuid::parse_str(&collection.id).unwrap();
        let record = fixture
            .service
            .record(id, &CancellationToken::new())
            .unwrap();
        let source_path = fixture
            .directory
            .path()
            .join("library")
            .join(record.locator.iter().collect::<PathBuf>());
        assert_eq!(std::fs::read(&source_path).unwrap(), b"");
        assert_eq!(
            record.locator,
            vec![
                OsString::from(ACCOUNT_COLLECTION_FOLDER),
                OsString::from("Player (Chess.com).pgn")
            ],
            "the account file keeps the username as sent and names the provider"
        );
        let (listing, _) = crate::file_workspace::collect_tree_for_test(
            &fixture.state.pgn_path_authority,
            &fixture.workspace,
            &CancellationToken::new(),
        )
        .unwrap();
        let metadata = selected_metadata(&listing.entries, &collection.file).unwrap();
        assert_eq!(metadata.file_type, WorkspaceFileType::Game);
        assert!(metadata.tags.is_empty());
        assert_eq!(fixture.list().len(), 1);
        assert!(fixture.rows(&collection).is_empty());

        let repeated = prepare_account_collection(
            fixture.workspace.clone(),
            canonical.clone(),
            None,
            app.state::<AppState>(),
        )
        .await;
        assert!(
            repeated.is_ok(),
            "repeated preparation did not reuse existing account authority"
        );
        let repeated = repeated.unwrap().unwrap();
        let repeated = repeated.collection.unwrap();
        assert_eq!(
            repeated.id, collection.id,
            "repeated preparation replaced the account UUID"
        );
        assert_eq!(repeated.file, collection.file);
        assert_eq!(fixture.list().len(), 1);

        let body = game(Some("123"), "e4 e5", "retained pending download");
        let batch = fixture.create("incoming", &body, WorkspaceFileType::Other);
        fixture
            .service
            .stage_batch(
                &fixture.state.pgn_path_authority,
                id,
                batch.clone(),
                &CancellationToken::new(),
            )
            .unwrap();
        drop(app);
        fixture.restart();
        let app = fixture.app();
        let recovered = prepare_account_collection(
            fixture.workspace.clone(),
            canonical.clone(),
            None,
            app.state::<AppState>(),
        )
        .await
        .unwrap()
        .unwrap();
        assert!(!recovered.migration_required);
        let owned = recovered.pending_batch.unwrap();
        assert_ne!(owned, batch);
        let recovered = recovered.collection.unwrap();
        assert_eq!(
            recovered.id, collection.id,
            "restart replaced the account UUID"
        );
        assert_eq!(recovered.file, collection.file);
        assert_eq!(recovered.pending_batch, Some(owned.clone()));
        assert_eq!(fixture.list().len(), 1);
        assert!(std::fs::read(&source_path).unwrap().is_empty());
        assert_eq!(
            std::fs::read(fixture.path("incoming")).unwrap(),
            body.as_bytes()
        );
        let mut snapshot = fixture
            .state
            .pgn_path_authority
            .with_mut(|authority| {
                authority
                    .resolve(owned.path_ref(), PathOperation::ReadPgn, &[])?
                    .pgn_snapshot()
            })
            .unwrap()
            .unwrap();
        let mut retained = vec![];
        snapshot.file.read_to_end(&mut retained).unwrap();
        assert_eq!(retained, body.as_bytes());
        Arc::clone(&fixture.service)
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                id,
                owned,
                CancellationToken::new(),
            )
            .await
            .unwrap();
        let completed = prepare_account_collection(
            fixture.workspace.clone(),
            canonical,
            None,
            app.state::<AppState>(),
        )
        .await
        .unwrap()
        .unwrap();
        assert!(completed.pending_batch.is_none());
        assert_eq!(completed.collection.as_ref().unwrap().id, collection.id);
        assert_eq!(fixture.list().len(), 1);
        assert_eq!(
            fixture.rows(completed.collection.as_ref().unwrap()).len(),
            1
        );
    }

    /// The single account file listed inside the account folder.
    fn account_entry(
        entries: &[crate::file_workspace::WorkspaceEntry],
    ) -> &crate::file_workspace::WorkspaceEntry {
        let folder = entries
            .iter()
            .find(|entry| entry.name == ACCOUNT_COLLECTION_FOLDER)
            .expect("the account folder is not listed");
        assert_eq!(
            folder.children.len(),
            1,
            "the account folder holds one file"
        );
        &folder.children[0]
    }

    async fn refuse_account_activation(
        fixture: &Fixture,
        account: &AccountIdentity,
    ) -> CreationIntent {
        use std::sync::atomic::{AtomicBool, Ordering};
        use tauri::Manager;
        struct RefuseCreatedSourceActivation {
            registry: PathBuf,
            authority_registry: PathBuf,
            library: PathBuf,
            account: AccountIdentity,
            fired: Arc<AtomicBool>,
        }
        impl fs::AtomicWriterInjector for RefuseCreatedSourceActivation {
            fn inject(&self, point: fs::AtomicFileFaultPoint) -> std::io::Result<()> {
                if point != fs::AtomicFileFaultPoint::Rename || !self.registry.exists() {
                    return Ok(());
                }
                let registry: Registry = serde_json::from_slice(&std::fs::read(&self.registry)?)
                    .map_err(std::io::Error::other)?;
                for creation in &registry.creations {
                    if creation.account != self.account {
                        continue;
                    }
                    let cache = self
                        .registry
                        .parent()
                        .unwrap()
                        .join(format!("{}.db3", creation.id));
                    let authority: serde_json::Value =
                        serde_json::from_slice(&std::fs::read(&self.authority_registry)?)
                            .map_err(std::io::Error::other)?;
                    let cache_path = serde_json::to_value(authority::NativePath::from_path(&cache))
                        .map_err(std::io::Error::other)?;
                    let cache_registered = authority["entries"].as_array().is_some_and(|entries| {
                        entries.iter().any(|entry| entry["path"] == cache_path)
                    });
                    let filename = crate::file_workspace::pgn_name(&creation.name)
                        .map_err(std::io::Error::other)?;
                    let sidecar = authority::workspace_sidecar_leaf(OsStr::new(&filename))
                        .map_err(std::io::Error::other)?;
                    if creation.identity.is_some()
                        && cache_registered
                        && creation_directory(&self.library, creation)
                            .join(&filename)
                            .exists()
                        && creation_directory(&self.library, creation)
                            .join(sidecar)
                            .exists()
                        && self
                            .registry
                            .parent()
                            .is_some_and(|root| root.join(format!("{}.db3", creation.id)).exists())
                        && !registry
                            .records
                            .iter()
                            .any(|record| record.id == creation.id)
                    {
                        self.fired.store(true, Ordering::SeqCst);
                        return Err(std::io::Error::other(
                            "refuse activation after account PGN and metadata publication",
                        ));
                    }
                }
                Ok(())
            }
        }
        let fired = Arc::new(AtomicBool::new(false));
        let fault =
            fs::install_test_atomic_file_injector(Arc::new(RefuseCreatedSourceActivation {
                registry: fixture.service.root.path().join(REGISTRY),
                authority_registry: fixture.directory.path().join("authority.json"),
                library: fixture.directory.path().join("library"),
                account: account.clone(),
                fired: Arc::clone(&fired),
            }));
        let app = fixture.app();
        assert!(prepare_account_collection(
            fixture.workspace.clone(),
            account.clone(),
            None,
            app.state::<AppState>()
        )
        .await
        .is_err());
        assert!(
            fired.load(Ordering::SeqCst),
            "fixture did not reach published account source metadata"
        );
        drop(fault);
        drop(app);
        let creation =
            CollectionService::state(&mut fixture.service.lock(&CancellationToken::new()).unwrap())
                .unwrap()
                .creations
                .iter()
                .find(|creation| creation.account == *account)
                .unwrap()
                .clone();
        assert!(creation.identity.is_some());
        creation
    }

    fn created_source_bytes(fixture: &Fixture, creation: &CreationIntent) -> (Vec<u8>, Vec<u8>) {
        let source = fixture.creation_path(creation);
        let metadata = source.with_file_name(
            authority::workspace_sidecar_leaf(source.file_name().unwrap()).unwrap(),
        );
        (
            std::fs::read(source).unwrap(),
            std::fs::read(metadata).unwrap(),
        )
    }

    async fn interrupt_account_before_sidecar(
        fixture: &Fixture,
        account: &AccountIdentity,
    ) -> CreationIntent {
        use std::sync::atomic::{AtomicBool, Ordering};
        use tauri::Manager;
        struct InterruptPublishedPgn {
            registry: PathBuf,
            library: PathBuf,
            account: AccountIdentity,
            fired: Arc<AtomicBool>,
        }
        impl fs::AtomicWriterInjector for InterruptPublishedPgn {
            fn inject(&self, point: fs::AtomicFileFaultPoint) -> std::io::Result<()> {
                if point != fs::AtomicFileFaultPoint::ParentSync || !self.registry.exists() {
                    return Ok(());
                }
                let registry: Registry = serde_json::from_slice(&std::fs::read(&self.registry)?)
                    .map_err(std::io::Error::other)?;
                for creation in &registry.creations {
                    if creation.account != self.account || creation.identity.is_none() {
                        continue;
                    }
                    let filename = crate::file_workspace::pgn_name(&creation.name).unwrap();
                    let sidecar = authority::workspace_sidecar_leaf(OsStr::new(&filename)).unwrap();
                    let directory = creation_directory(&self.library, creation);
                    let source = directory.join(&filename);
                    if source.exists() && !directory.join(sidecar).exists() {
                        assert_eq!(
                            authority::opened_file_identity(&File::open(source).unwrap()).unwrap(),
                            creation.identity.unwrap()
                        );
                        self.fired.store(true, Ordering::SeqCst);
                        // Unwind instead of an I/O error so normal creation rollback cannot run.
                        panic!(
                            "induced interruption after PGN publication before sidecar creation"
                        );
                    }
                }
                Ok(())
            }
        }
        let fired = Arc::new(AtomicBool::new(false));
        let fault = fs::install_test_atomic_file_injector(Arc::new(InterruptPublishedPgn {
            registry: fixture.service.root.path().join(REGISTRY),
            library: fixture.directory.path().join("library"),
            account: account.clone(),
            fired: Arc::clone(&fired),
        }));
        let app = fixture.app();
        assert!(matches!(
            prepare_account_collection(
                fixture.workspace.clone(), account.clone(), None, app.state::<AppState>()
            ).await,
            Err(Error::Conflict(message)) if message == "Blocking task panicked"
        ));
        drop(fault);
        assert!(
            fired.load(Ordering::SeqCst),
            "publication interruption did not fire"
        );
        // A fresh process has a new workspace mutex. The fixture retains AppState on restart.
        fixture.state.workspace_mutation.clear_poison();
        let registry =
            CollectionService::state(&mut fixture.service.lock(&CancellationToken::new()).unwrap())
                .unwrap()
                .clone();
        assert!(registry.records.is_empty());
        assert_eq!(registry.creations.len(), 1);
        let creation = registry.creations[0].clone();
        assert_eq!(creation.account, *account);
        assert!(creation.identity.is_some());
        creation
    }

    #[tokio::test]
    async fn native_r2_coordination_live_publishers_preserve_source_and_complete_discovery() {
        use std::sync::atomic::{AtomicBool, Ordering};
        use tauri::Manager;
        struct PausePublishedPgn {
            registry: PathBuf,
            library: PathBuf,
            account: AccountIdentity,
            hook: pgn::BoundedHook,
            paused: AtomicBool,
        }
        impl fs::AtomicWriterInjector for PausePublishedPgn {
            fn inject(&self, point: fs::AtomicFileFaultPoint) -> std::io::Result<()> {
                if point != fs::AtomicFileFaultPoint::ParentSync || !self.registry.exists() {
                    return Ok(());
                }
                let registry: Registry = serde_json::from_slice(&std::fs::read(&self.registry)?)
                    .map_err(std::io::Error::other)?;
                for creation in &registry.creations {
                    if creation.account != self.account || creation.identity.is_none() {
                        continue;
                    }
                    let filename = crate::file_workspace::pgn_name(&creation.name).unwrap();
                    let sidecar = authority::workspace_sidecar_leaf(OsStr::new(&filename)).unwrap();
                    let directory = creation_directory(&self.library, creation);
                    if directory.join(filename).exists()
                        && !directory.join(sidecar).exists()
                        && !self.paused.swap(true, Ordering::SeqCst)
                    {
                        self.hook.notify_and_wait();
                    }
                }
                Ok(())
            }
        }
        for provider in ["chesscom", "lichess"] {
            for linked_first in [false, true] {
                let fixture = Fixture::new();
                let account = AccountIdentity {
                    provider: provider.into(),
                    account: "player".into(),
                };
                let (hook, entered, release) = pgn::BoundedHook::new();
                let injector = Arc::new(PausePublishedPgn {
                    registry: fixture.service.root.path().join(REGISTRY),
                    library: fixture.directory.path().join("library"),
                    account: account.clone(),
                    hook,
                    paused: AtomicBool::new(false),
                });
                let app = fixture.app();
                let workspace = fixture.workspace.clone();
                let creator_account = account.clone();
                let creator = tokio::spawn(async move {
                    let _fault = fs::install_test_atomic_file_injector(injector);
                    prepare_account_collection(
                        workspace,
                        creator_account,
                        None,
                        app.state::<AppState>(),
                    )
                    .await
                });
                tokio::time::timeout(Duration::from_secs(10), entered)
                    .await
                    .unwrap()
                    .unwrap();
                let registry: Registry = serde_json::from_slice(
                    &std::fs::read(fixture.service.root.path().join(REGISTRY)).unwrap(),
                )
                .unwrap();
                assert!(registry.records.is_empty());
                let creation = registry.creations.first().unwrap().clone();
                assert_eq!(creation.account, account);
                let source = fixture.creation_path(&creation);
                let sidecar = source.with_file_name(
                    authority::workspace_sidecar_leaf(source.file_name().unwrap()).unwrap(),
                );
                let original = std::fs::read(&source).unwrap();
                assert_eq!(
                    creation.identity,
                    Some(authority::opened_file_identity(&File::open(&source).unwrap()).unwrap())
                );
                let (stale, _) = crate::file_workspace::collect_tree_for_test(
                    &fixture.state.pgn_path_authority,
                    &fixture.workspace,
                    &CancellationToken::new(),
                )
                .unwrap();
                assert_eq!(
                    account_entry(&stale.entries)
                        .metadata
                        .as_ref()
                        .unwrap()
                        .file_type,
                    WorkspaceFileType::Other
                );
                assert!(!sidecar.exists());
                let waiting = crate::infra::cancellable_lock::observe_std_lock_wait(
                    fixture.state.workspace_mutation.as_ref(),
                );
                let (events, mut received) = tokio::sync::mpsc::unbounded_channel();
                let wait_events = events.clone();
                let observer = tokio::task::spawn_blocking(move || {
                    if waiting.recv_timeout(Duration::from_secs(10)).is_ok() {
                        let _ = wait_events.send("workspace owner contended");
                    }
                });
                let authority = fixture.state.pgn_path_authority.clone();
                let repository = fixture.state.pgn_repository.clone();
                let workspace = fixture.workspace.clone();
                let mutation = Arc::clone(&fixture.state.workspace_mutation);
                let discovery = tokio::spawn(async move {
                    let token = CancellationToken::new();
                    let result = if linked_first {
                        list_linked_collections_core(
                            Some(workspace),
                            &authority,
                            &repository,
                            &token,
                        )
                        .await
                        .map(|_| ())
                    } else {
                        crate::file_workspace::list_file_workspace_core(
                            &workspace,
                            &authority,
                            &mutation,
                            &repository,
                            &token,
                        )
                        .await
                        .map(|listing| {
                            assert_eq!(
                                account_entry(&listing.entries)
                                    .metadata
                                    .as_ref()
                                    .unwrap()
                                    .file_type,
                                WorkspaceFileType::Game,
                                "complete workspace discovery returned stale metadata"
                            );
                        })
                    };
                    let _ = events.send("complete discovery finished");
                    result
                });
                // Either real contention or completed uncoordinated recovery releases the
                // original publisher. No elapsed delay chooses the semantic outcome.
                let event = tokio::time::timeout(Duration::from_secs(10), received.recv())
                    .await
                    .unwrap()
                    .unwrap();
                release.send(()).unwrap();
                let created = tokio::time::timeout(Duration::from_secs(10), creator)
                    .await
                    .unwrap()
                    .unwrap();
                let discovered = tokio::time::timeout(Duration::from_secs(10), discovery)
                    .await
                    .unwrap()
                    .unwrap();
                observer.await.unwrap();
                assert!(
                    created.is_ok(),
                    "live creator rolled back its published source after discovery: {:?}",
                    created.as_ref().err().map(Error::diagnostic)
                );
                assert!(
                    discovered.is_ok(),
                    "concurrent discovery refused the live publisher"
                );
                assert_eq!(event, "workspace owner contended");
                let owner = created.unwrap().unwrap().collection.unwrap();
                assert_eq!(owner.id, creation.id.to_string());
                assert_eq!(owner.account, Some(account.clone()));
                assert_eq!(owner.status, CollectionStatus::Ready);
                assert!(
                    fixture.rows(&owner).is_empty(),
                    "empty source index is usable"
                );
                assert_eq!(std::fs::read(&source).unwrap(), original);
                let expected = serde_json::to_vec(&WorkspaceMetadata {
                    file_type: WorkspaceFileType::Game,
                    tags: vec![],
                })
                .unwrap();
                assert_eq!(std::fs::read(&sidecar).unwrap(), expected);
                let custom =
                    b"{\n \"tags\": [\"retained live annotation\"], \"type\": \"game\"\n}\n";
                std::fs::write(&sidecar, custom).unwrap();
                for _ in 0..3 {
                    let listing = crate::file_workspace::list_file_workspace_core(
                        &fixture.workspace,
                        &fixture.state.pgn_path_authority,
                        &fixture.state.workspace_mutation,
                        &fixture.state.pgn_repository,
                        &CancellationToken::new(),
                    )
                    .await
                    .unwrap();
                    assert_eq!(
                        account_entry(&listing.entries)
                            .metadata
                            .as_ref()
                            .unwrap()
                            .file_type,
                        WorkspaceFileType::Game
                    );
                    let collections = list_linked_collections_core(
                        Some(fixture.workspace.clone()),
                        &fixture.state.pgn_path_authority,
                        &fixture.state.pgn_repository,
                        &CancellationToken::new(),
                    )
                    .await
                    .unwrap();
                    assert_eq!(collections.len(), 1);
                    assert_eq!(collections[0].id, owner.id);
                    assert_eq!(collections[0].account, Some(account.clone()));
                    assert_eq!(collections[0].status, CollectionStatus::Ready);
                    assert!(fixture.rows(&collections[0]).is_empty());
                    assert_eq!(std::fs::read(&source).unwrap(), original);
                    assert_eq!(std::fs::read(&sidecar).unwrap(), custom);
                }
                let incoming = fixture.create(
                    "incoming",
                    &game(None, "e4 e5", "query the recovered index"),
                    WorkspaceFileType::Other,
                );
                let appended = Arc::clone(&fixture.service)
                    .append_batch(
                        fixture.state.pgn_path_authority.clone(),
                        creation.id,
                        incoming,
                        CancellationToken::new(),
                    )
                    .await
                    .unwrap();
                assert_eq!(appended.appended, 1);
                let collections = list_linked_collections_core(
                    Some(fixture.workspace.clone()),
                    &fixture.state.pgn_path_authority,
                    &fixture.state.pgn_repository,
                    &CancellationToken::new(),
                )
                .await
                .unwrap();
                assert_eq!(collections.len(), 1);
                assert_eq!(collections[0].status, CollectionStatus::Ready);
                assert_eq!(
                    fixture.rows(&collections[0]).len(),
                    1,
                    "complete discovery did not expose a usable current index"
                );
                assert_eq!(std::fs::read(&sidecar).unwrap(), custom);
            }
        }
    }

    #[tokio::test]
    async fn native_r2_coordination_cancellation_preserves_pending_publication() {
        let fixture = Fixture::new();
        let creation = interrupt_account_before_sidecar(
            &fixture,
            &AccountIdentity {
                provider: "lichess".into(),
                account: "player".into(),
            },
        )
        .await;
        let source = fixture.creation_path(&creation);
        let sidecar = source.with_file_name(
            authority::workspace_sidecar_leaf(source.file_name().unwrap()).unwrap(),
        );
        let registry = fixture.service.root.path().join(REGISTRY);
        let before = (
            std::fs::read(&source).unwrap(),
            std::fs::read(&registry).unwrap(),
        );
        let token = CancellationToken::new();
        let _cancel_on_drop = token.clone().drop_guard();
        let holder_token = token.clone();
        let workspace_mutation = Arc::clone(&fixture.state.workspace_mutation);
        let (acquired, acquired_rx) = tokio::sync::oneshot::channel();
        let (release, release_rx) = std::sync::mpsc::sync_channel(1);
        let holder = tokio::task::spawn_blocking(move || {
            let held = crate::infra::cancellable_lock::lock_std_cancellable(
                &workspace_mutation,
                &holder_token,
                "workspace mutation lock was poisoned",
            )?;
            if acquired.send(()).is_err() {
                return Ok(());
            }
            let released = release_rx.recv_timeout(Duration::from_secs(10));
            drop(held);
            released.map_err(|error| {
                Error::Conflict(format!("test workspace holder release failed: {error}"))
            })
        });
        tokio::time::timeout(Duration::from_secs(10), acquired_rx)
            .await
            .unwrap()
            .unwrap();
        let waiting = crate::infra::cancellable_lock::observe_std_lock_wait(
            fixture.state.workspace_mutation.as_ref(),
        );
        let worker_token = token.clone();
        let authority = fixture.state.pgn_path_authority.clone();
        let repository = fixture.state.pgn_repository.clone();
        let workspace = fixture.workspace.clone();
        let mutation = Arc::clone(&fixture.state.workspace_mutation);
        let discovery = tokio::spawn(async move {
            crate::file_workspace::list_file_workspace_core(
                &workspace,
                &authority,
                &mutation,
                &repository,
                &worker_token,
            )
            .await
        });
        tokio::task::spawn_blocking(move || waiting.recv_timeout(Duration::from_secs(10)))
            .await
            .unwrap()
            .unwrap();
        token.cancel();
        let result = tokio::time::timeout(Duration::from_secs(10), discovery)
            .await
            .unwrap()
            .unwrap();
        assert!(matches!(result, Err(Error::Cancellation)));
        assert!(!sidecar.exists());
        assert_eq!(
            (
                std::fs::read(&source).unwrap(),
                std::fs::read(&registry).unwrap()
            ),
            before
        );
        release.send(()).unwrap();
        holder.await.unwrap().unwrap();
        let listing = crate::file_workspace::list_file_workspace_core(
            &fixture.workspace,
            &fixture.state.pgn_path_authority,
            &fixture.state.workspace_mutation,
            &fixture.state.pgn_repository,
            &CancellationToken::new(),
        )
        .await
        .unwrap();
        assert_eq!(
            account_entry(&listing.entries)
                .metadata
                .as_ref()
                .unwrap()
                .file_type,
            WorkspaceFileType::Game
        );
        assert_eq!(fixture.list()[0].id, creation.id.to_string());
    }

    #[tokio::test]
    async fn native_r2_coordination_uses_current_metadata_after_real_purpose_changes() {
        use tauri::Manager;
        for provider in ["chesscom", "lichess"] {
            let fixture = Fixture::new();
            let account = AccountIdentity {
                provider: provider.into(),
                account: "player".into(),
            };
            let creation = interrupt_account_before_sidecar(&fixture, &account).await;
            let (before_publication, _) = crate::file_workspace::collect_tree_for_test(
                &fixture.state.pgn_path_authority,
                &fixture.workspace,
                &CancellationToken::new(),
            )
            .unwrap();
            assert_eq!(
                account_entry(&before_publication.entries)
                    .metadata
                    .as_ref()
                    .unwrap()
                    .file_type,
                WorkspaceFileType::Other
            );
            let listing = crate::file_workspace::list_file_workspace_core(
                &fixture.workspace,
                &fixture.state.pgn_path_authority,
                &fixture.state.workspace_mutation,
                &fixture.state.pgn_repository,
                &CancellationToken::new(),
            )
            .await
            .unwrap();
            assert_eq!(
                account_entry(&listing.entries)
                    .metadata
                    .as_ref()
                    .unwrap()
                    .file_type,
                WorkspaceFileType::Game,
                "recovered workspace view retained stale Other metadata"
            );
            assert!(CollectionService::state(
                &mut fixture.service.lock(&CancellationToken::new()).unwrap()
            )
            .unwrap()
            .creations
            .is_empty());
            let reconciled = fixture
                .service
                .reconcile(
                    &fixture.state.pgn_path_authority,
                    &fixture.workspace,
                    &CancellationToken::new(),
                )
                .unwrap();
            assert_eq!(reconciled.len(), 1);
            assert_eq!(reconciled[0].id, creation.id.to_string());
            assert_eq!(reconciled[0].account, Some(account));
            assert_eq!(
                reconciled[0].status,
                CollectionStatus::Ready,
                "reconciliation retired a current Game collection after intent retirement"
            );
            assert!(reconciled[0].database.is_some());
            assert!(fixture.rows(&reconciled[0]).is_empty());
            let source_before = std::fs::read(fixture.creation_path(&creation)).unwrap();
            let app = fixture.app();
            crate::file_workspace::write_workspace_file_metadata(
                fixture.workspace.clone(),
                reconciled[0].file.clone(),
                WorkspaceMetadata {
                    file_type: WorkspaceFileType::Repertoire,
                    tags: vec!["intentional current purpose".into()],
                },
                app.state::<AppState>(),
            )
            .await
            .unwrap();
            let current = fixture
                .service
                .reconcile(
                    &fixture.state.pgn_path_authority,
                    &fixture.workspace,
                    &CancellationToken::new(),
                )
                .unwrap();
            assert_eq!(
                current[0].status,
                CollectionStatus::Retired,
                "reconciliation ignored a real current purpose change"
            );
            assert!(current[0].database.is_none());
            let listing = crate::file_workspace::list_file_workspace_core(
                &fixture.workspace,
                &fixture.state.pgn_path_authority,
                &fixture.state.workspace_mutation,
                &fixture.state.pgn_repository,
                &CancellationToken::new(),
            )
            .await
            .unwrap();
            assert_eq!(
                account_entry(&listing.entries)
                    .metadata
                    .as_ref()
                    .unwrap()
                    .file_type,
                WorkspaceFileType::Repertoire
            );
            assert_eq!(
                std::fs::read(fixture.creation_path(&creation)).unwrap(),
                source_before
            );
        }
    }

    #[tokio::test]
    async fn native_r2_missing_sidecar_recovers_both_restart_orders_and_providers() {
        use std::os::unix::fs::PermissionsExt;
        use tauri::Manager;
        for provider in ["chesscom", "lichess"] {
            for discovery_first in [false, true] {
                for custom_metadata in [false, true] {
                    let mut fixture = Fixture::new();
                    let plain_body = game(None, "d4 d5", "unrelated plain PGN");
                    fixture.create("plain", &plain_body, WorkspaceFileType::Other);
                    let plain = fixture.path("plain");
                    let plain_sidecar = plain.with_file_name(
                        authority::workspace_sidecar_leaf(plain.file_name().unwrap()).unwrap(),
                    );
                    std::fs::remove_file(&plain_sidecar).unwrap();
                    let account = AccountIdentity {
                        provider: provider.into(),
                        account: "player".into(),
                    };
                    let creation = interrupt_account_before_sidecar(&fixture, &account).await;
                    let permissions = std::fs::metadata(&plain).unwrap().permissions();
                    std::fs::set_permissions(&plain, std::fs::Permissions::from_mode(0o000))
                        .unwrap();
                    assert_eq!(
                        File::open(&plain).unwrap_err().kind(),
                        std::io::ErrorKind::PermissionDenied
                    );
                    let source = fixture.creation_path(&creation);
                    let sidecar = source.with_file_name(
                        authority::workspace_sidecar_leaf(source.file_name().unwrap()).unwrap(),
                    );
                    let original = std::fs::read(&source).unwrap();
                    assert!(!sidecar.exists());
                    let custom = b"{\n \"tags\": [\"custom annotation\"], \"type\": \"game\"\n}\n";
                    if custom_metadata {
                        std::fs::write(&sidecar, custom).unwrap();
                    }
                    fixture.restart();
                    if discovery_first {
                        let discovered = fixture.list();
                        assert_eq!(discovered.len(), 1);
                        assert_eq!(discovered[0].id, creation.id.to_string());
                        assert_eq!(discovered[0].account, Some(account.clone()));
                    }
                    for _ in 0..3 {
                        let app = fixture.app();
                        let result = prepare_account_collection(
                            fixture.workspace.clone(),
                            account.clone(),
                            None,
                            app.state::<AppState>(),
                        )
                        .await;
                        assert!(
                            result.is_ok(),
                            "missing-sidecar recovery refused: {:?}",
                            result.as_ref().err().map(Error::diagnostic)
                        );
                        let owner = result.unwrap().unwrap().collection.unwrap();
                        assert_eq!(owner.id, creation.id.to_string());
                        assert_eq!(owner.account, Some(account.clone()));
                        let listed = fixture.list();
                        assert_eq!(listed.len(), 1, "recovery activated more than one owner");
                        assert_eq!(listed[0].id, owner.id);
                        assert_eq!(std::fs::read(&source).unwrap(), original);
                        if custom_metadata {
                            assert_eq!(std::fs::read(&sidecar).unwrap(), custom);
                        } else {
                            let metadata: WorkspaceMetadata =
                                serde_json::from_slice(&std::fs::read(&sidecar).unwrap()).unwrap();
                            assert_eq!(metadata.file_type, WorkspaceFileType::Game);
                        }
                        assert!(CollectionService::state(
                            &mut fixture.service.lock(&CancellationToken::new()).unwrap()
                        )
                        .unwrap()
                        .creations
                        .is_empty());
                        drop(app);
                        fixture.restart();
                    }
                    std::fs::set_permissions(&plain, permissions).unwrap();
                    assert_eq!(std::fs::read(plain).unwrap(), plain_body.as_bytes());
                    assert!(
                        !plain_sidecar.exists(),
                        "recovery reclassified an unrelated plain PGN"
                    );
                }
            }
        }
    }

    #[tokio::test]
    async fn native_r2_missing_sidecar_refuses_changed_identity_and_existing_invalid_metadata() {
        use std::os::unix::fs::PermissionsExt;
        use tauri::Manager;
        for scenario in [
            "other",
            "repertoire",
            "malformed",
            "unreadable",
            "permission",
            "identity",
        ] {
            for discovery_first in [false, true] {
                let mut fixture = Fixture::new();
                let account = AccountIdentity {
                    provider: "lichess".into(),
                    account: "player".into(),
                };
                let creation = interrupt_account_before_sidecar(&fixture, &account).await;
                let source = fixture.creation_path(&creation);
                let sidecar = source.with_file_name(
                    authority::workspace_sidecar_leaf(source.file_name().unwrap()).unwrap(),
                );
                let held_source = File::open(&source).unwrap();
                match scenario {
                    "identity" => {
                        std::fs::remove_file(&source).unwrap();
                        std::fs::write(&source, game(None, "d4 d5", "replacement must survive"))
                            .unwrap();
                        assert_ne!(
                            authority::opened_file_identity(&held_source).unwrap(),
                            authority::opened_file_identity(&File::open(&source).unwrap()).unwrap()
                        );
                    }
                    "unreadable" => {
                        std::fs::create_dir(&sidecar).unwrap();
                    }
                    "malformed" => {
                        std::fs::write(&sidecar, b"invalid metadata\n").unwrap();
                    }
                    "permission" => {
                        std::fs::write(&sidecar, b"{\"type\":\"game\",\"tags\":[\"private\"]}\n")
                            .unwrap();
                    }
                    purpose => {
                        std::fs::write(
                            &sidecar,
                            format!("{{\"type\":\"{purpose}\",\"tags\":[\"preserve\"]}}\n"),
                        )
                        .unwrap();
                    }
                }
                let source_before = std::fs::read(&source).unwrap();
                let metadata_before = std::fs::read(&sidecar).ok();
                if scenario == "permission" {
                    std::fs::set_permissions(&sidecar, std::fs::Permissions::from_mode(0o000))
                        .unwrap();
                    assert_eq!(
                        File::open(&sidecar).unwrap_err().kind(),
                        std::io::ErrorKind::PermissionDenied
                    );
                }
                let registry_path = fixture.service.root.path().join(REGISTRY);
                let registry_before = std::fs::read(&registry_path).unwrap();
                fixture.restart();
                if discovery_first {
                    let token = CancellationToken::new();
                    let discovery = fixture.service.reconcile(
                        &fixture.state.pgn_path_authority,
                        &fixture.workspace,
                        &token,
                    );
                    assert!(
                        discovery.is_err(),
                        "discovery accepted incompatible {scenario}"
                    );
                }
                let app = fixture.app();
                assert!(
                    prepare_account_collection(
                        fixture.workspace.clone(),
                        account,
                        None,
                        app.state::<AppState>()
                    )
                    .await
                    .is_err(),
                    "preparation accepted incompatible {scenario}"
                );
                assert_eq!(std::fs::read(&source).unwrap(), source_before);
                if scenario == "permission" {
                    std::fs::set_permissions(&sidecar, std::fs::Permissions::from_mode(0o600))
                        .unwrap();
                }
                assert_eq!(std::fs::read(&sidecar).ok(), metadata_before);
                assert_eq!(sidecar.is_dir(), scenario == "unreadable");
                assert_eq!(sidecar.exists(), scenario != "identity");
                assert_eq!(std::fs::read(registry_path).unwrap(), registry_before);
            }
        }
    }

    #[test]
    fn native_r2_destination_recovery_preserves_existing_sidecar_bytes() {
        for purpose in [
            WorkspaceFileType::Game,
            WorkspaceFileType::Other,
            WorkspaceFileType::Repertoire,
        ] {
            let fixture = Fixture::new();
            let file = fixture.create(
                "destination",
                &game(None, "e4 e5", "preserve source"),
                purpose.clone(),
            );
            let target = fixture
                .state
                .pgn_path_authority
                .with_mut(|authority| authority.workspace_mutation_target(&file))
                .unwrap()
                .unwrap();
            let source = fixture.path("destination");
            let sidecar = source.with_file_name(
                authority::workspace_sidecar_leaf(source.file_name().unwrap()).unwrap(),
            );
            let before = (
                std::fs::read(&source).unwrap(),
                std::fs::read(&sidecar).unwrap(),
            );
            let result = fixture.service.recover_created_file(
                &fixture.state.pgn_path_authority,
                &fixture.state.workspace_mutation,
                &fixture.workspace,
                "destination",
                Some(target.identity),
                &CancellationToken::new(),
            );
            assert_eq!(result.is_ok(), purpose == WorkspaceFileType::Game);
            assert_eq!(
                (
                    std::fs::read(source).unwrap(),
                    std::fs::read(sidecar).unwrap()
                ),
                before,
                "destination recovery rewrote an existing sidecar"
            );
        }
    }

    #[tokio::test]
    async fn native_r2_missing_sidecar_conflicting_migration_owner_refuses_before_publication() {
        use tauri::Manager;
        for discovery_first in [false, true] {
            let mut fixture = Fixture::new();
            let account = AccountIdentity {
                provider: "chesscom".into(),
                account: "player".into(),
            };
            let creation = interrupt_account_before_sidecar(&fixture, &account).await;
            let body = game(None, "e4 e5", "independent migration owner");
            let source = fixture.create("independent", &body, WorkspaceFileType::Game);
            let database = fixture.reference("independent", &body);
            let intent = fixture.migration(database, Some(source), MigrationChoice::Pgn);
            let owner = fixture
                .service
                .migrate(
                    &fixture.state.pgn_path_authority,
                    &fixture.state.workspace_mutation,
                    intent,
                    &CancellationToken::new(),
                )
                .unwrap();
            assert_ne!(owner.id, creation.id.to_string());
            assert_eq!(owner.account, Some(account.clone()));
            let source = fixture.creation_path(&creation);
            let sidecar = source.with_file_name(
                authority::workspace_sidecar_leaf(source.file_name().unwrap()).unwrap(),
            );
            let source_before = std::fs::read(&source).unwrap();
            let registry = fixture.service.root.path().join(REGISTRY);
            let registry_before = std::fs::read(&registry).unwrap();
            assert!(!sidecar.exists());
            fixture.restart();
            if discovery_first {
                let token = CancellationToken::new();
                assert!(matches!(
                    fixture.service.reconcile(
                        &fixture.state.pgn_path_authority,
                        &fixture.workspace,
                        &token
                    ),
                    Err(Error::Conflict(_))
                ));
            }
            let app = fixture.app();
            assert!(matches!(
                prepare_account_collection(
                    fixture.workspace.clone(),
                    account,
                    None,
                    app.state::<AppState>()
                )
                .await,
                Err(Error::Conflict(_))
            ));
            assert!(
                !sidecar.exists(),
                "conflicting owner recovery wrote a sidecar"
            );
            assert_eq!(std::fs::read(source).unwrap(), source_before);
            assert_eq!(std::fs::read(registry).unwrap(), registry_before);
            assert_eq!(
                std::fs::read(fixture.path("independent")).unwrap(),
                body.as_bytes()
            );
        }
    }

    #[tokio::test]
    async fn account_preparation_recovers_created_source_after_refusal_and_reconciliation() {
        use tauri::Manager;
        let mut fixture = Fixture::new();
        let account = AccountIdentity {
            provider: "chesscom".into(),
            account: "player".into(),
        };
        let creation = refuse_account_activation(&fixture, &account).await;
        let source = fixture.creation_path(&creation);
        let published = created_source_bytes(&fixture, &creation);
        assert!(published.0.is_empty());
        fixture.restart();
        let discovered = fixture.list();
        assert_eq!(discovered.len(), 1);
        assert_eq!(
            discovered[0].id,
            creation.id.to_string(),
            "discovery replaced the durable creation UUID"
        );
        assert_eq!(discovered[0].account, Some(account.clone()));
        let app = fixture.app();
        let retry = prepare_account_collection(
            fixture.workspace.clone(),
            account.clone(),
            None,
            app.state::<AppState>(),
        )
        .await;
        assert!(
            retry.is_ok(),
            "account creation recovery refused its previously published source"
        );
        let recovered = retry.unwrap().unwrap().collection.unwrap();
        assert_eq!(recovered.id, creation.id.to_string());
        assert_eq!(recovered.account, Some(account.clone()));
        let active = fixture.list();
        assert_eq!(
            active.len(), 1,
            "account preparation and startup reconciliation activated two identities for one source. registry={}",
            std::fs::read_to_string(fixture.service.root.path().join(REGISTRY)).unwrap()
        );
        assert_eq!(created_source_bytes(&fixture, &creation), published);
        assert!(
            CollectionService::state(&mut fixture.service.lock(&CancellationToken::new()).unwrap())
                .unwrap()
                .creations
                .is_empty(),
            "creation intent was not atomically retired with its single owner"
        );
        drop(app);
        std::fs::remove_file(
            fixture
                .service
                .root
                .path()
                .join(format!("{}.db3", creation.id)),
        )
        .unwrap();
        fixture.restart();
        for _ in 0..2 {
            let listed = fixture.list();
            assert_eq!(listed.len(), 1);
            assert_eq!(listed[0].id, recovered.id);
            assert_eq!(listed[0].file, recovered.file);
            assert_eq!(listed[0].status, CollectionStatus::Ready);
            let app = fixture.app();
            let prepared = prepare_account_collection(
                fixture.workspace.clone(),
                account.clone(),
                None,
                app.state::<AppState>(),
            )
            .await
            .unwrap()
            .unwrap();
            assert_eq!(prepared.collection.unwrap().id, recovered.id);
            assert_eq!(created_source_bytes(&fixture, &creation), published);
            drop(app);
            fixture.restart();
        }
        assert!(std::fs::read(source).unwrap().is_empty());
        let sources = |directory: PathBuf| -> Vec<PathBuf> {
            std::fs::read_dir(directory)
                .unwrap()
                .map(|entry| entry.unwrap().path())
                .filter(|path| path.extension().is_some_and(|extension| extension == "pgn"))
                .collect()
        };
        assert_eq!(
            sources(fixture.account_folder()).len(),
            1,
            "recovery created another account source"
        );
        assert!(
            sources(fixture.directory.path().join("library")).is_empty(),
            "recovery created another account source"
        );
    }

    #[tokio::test]
    async fn account_preparation_retries_refused_recovery_without_rewriting_metadata() {
        use tauri::Manager;
        let mut fixture = Fixture::new();
        let account = AccountIdentity {
            provider: "chesscom".into(),
            account: "player".into(),
        };
        let creation = refuse_account_activation(&fixture, &account).await;
        let (listing, _) = crate::file_workspace::collect_tree_for_test(
            &fixture.state.pgn_path_authority,
            &fixture.workspace,
            &CancellationToken::new(),
        )
        .unwrap();
        let file = listing
            .entries
            .iter()
            .find(|entry| entry.name == ACCOUNT_COLLECTION_FOLDER)
            .unwrap()
            .children
            .iter()
            .find(|entry| entry.name == creation.name)
            .unwrap()
            .handle
            .clone();
        crate::file_workspace::write_workspace_file_metadata_blocking(
            fixture.workspace.clone(),
            file,
            WorkspaceMetadata {
                file_type: WorkspaceFileType::Game,
                tags: vec!["retained account annotation".into()],
            },
            &fixture.state.pgn_path_authority,
            &fixture.state.workspace_mutation,
            &CancellationToken::new(),
        )
        .unwrap();
        let published = created_source_bytes(&fixture, &creation);
        fixture.restart();
        let retry = refuse_account_activation(&fixture, &account).await;
        assert_eq!(retry.id, creation.id);
        assert_eq!(retry.identity, creation.identity);
        assert_eq!(created_source_bytes(&fixture, &creation), published);
        fixture.restart();
        let app = fixture.app();
        let recovered = prepare_account_collection(
            fixture.workspace.clone(),
            account.clone(),
            None,
            app.state::<AppState>(),
        )
        .await
        .unwrap()
        .unwrap()
        .collection
        .unwrap();
        assert_eq!(recovered.id, creation.id.to_string());
        assert_eq!(recovered.account, Some(account));
        assert_eq!(fixture.list().len(), 1);
        assert_eq!(created_source_bytes(&fixture, &creation), published);

        let unrelated = fixture.create(
            "ordinary",
            &game(None, "d4 d5", "ordinary discovery"),
            WorkspaceFileType::Game,
        );
        let original = std::fs::read(fixture.path("ordinary")).unwrap();
        let listed = fixture.list();
        assert_eq!(listed.len(), 2);
        let ordinary = listed
            .iter()
            .find(|record| record.file == unrelated)
            .unwrap();
        assert_ne!(ordinary.id, recovered.id);
        assert_eq!(ordinary.account, None);
        assert_eq!(ordinary.status, CollectionStatus::Ready);
        assert_eq!(std::fs::read(fixture.path("ordinary")).unwrap(), original);
        assert_eq!(created_source_bytes(&fixture, &creation), published);
    }

    #[tokio::test]
    async fn account_creation_recovery_does_not_read_unrelated_plain_pgns() {
        use std::os::unix::fs::PermissionsExt;
        for recovering in [false, true] {
            let fixture = Fixture::new();
            let creation = if recovering {
                Some(
                    refuse_account_activation(
                        &fixture,
                        &AccountIdentity {
                            provider: "chesscom".into(),
                            account: "player".into(),
                        },
                    )
                    .await,
                )
            } else {
                fixture.create(
                    "ordinary",
                    &game(None, "e4 e5", "ordinary collection"),
                    WorkspaceFileType::Game,
                );
                None
            };
            let body = game(None, "d4 d5", "plain file must remain independent");
            let plain = fixture.create("plain", &body, WorkspaceFileType::Other);
            let token = CancellationToken::new();
            let (listing, _) = crate::file_workspace::collect_tree_for_test(
                &fixture.state.pgn_path_authority,
                &fixture.workspace,
                &token,
            )
            .unwrap();
            let path = fixture.path("plain");
            let permissions = std::fs::metadata(&path).unwrap().permissions();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o000)).unwrap();
            let probe = File::open(&path);
            if probe.is_ok() {
                // Privileged users cannot create this read-refusal fixture.
                std::fs::set_permissions(&path, permissions).unwrap();
                continue;
            }
            assert_eq!(
                probe.unwrap_err().kind(),
                std::io::ErrorKind::PermissionDenied
            );
            let result = fixture.service.reconcile(
                &fixture.state.pgn_path_authority,
                &fixture.workspace,
                &token,
            );
            std::fs::set_permissions(&path, permissions).unwrap();
            assert!(
                result.is_ok(),
                "ordinary discovery tried to read an inactive plain PGN: {:?}",
                result.as_ref().err().map(Error::diagnostic)
            );
            let collections = result.unwrap();
            assert_eq!(collections.len(), 1);
            assert_ne!(collections[0].file, plain);
            assert_eq!(collections[0].status, CollectionStatus::Ready);
            if let Some(creation) = creation {
                assert_eq!(collections[0].id, creation.id.to_string());
                assert_eq!(collections[0].account, Some(creation.account));
            } else {
                assert_eq!(collections[0].account, None);
            }
            assert_eq!(std::fs::read(path).unwrap(), body.as_bytes());
            assert_eq!(
                selected_metadata(&listing.entries, &plain)
                    .unwrap()
                    .file_type,
                WorkspaceFileType::Other
            );
        }
    }

    #[tokio::test]
    async fn account_creation_recovery_refuses_an_existing_migration_account_owner() {
        use tauri::Manager;
        let mut fixture = Fixture::new();
        let account = AccountIdentity {
            provider: "chesscom".into(),
            account: "player".into(),
        };
        let creation = refuse_account_activation(&fixture, &account).await;
        let published = created_source_bytes(&fixture, &creation);
        let body = game(None, "e4 e5", "independently owned history");
        let source = fixture.create("independent", &body, WorkspaceFileType::Game);
        let database = fixture.reference("independent", &body);
        let intent = fixture.migration(database, Some(source), MigrationChoice::Pgn);
        let owner = fixture
            .service
            .migrate(
                &fixture.state.pgn_path_authority,
                &fixture.state.workspace_mutation,
                intent,
                &CancellationToken::new(),
            )
            .unwrap();
        assert_ne!(owner.id, creation.id.to_string());
        assert_eq!(owner.account, Some(account.clone()));
        let incoming = fixture.create(
            "incoming",
            &game(Some("123"), "e4 e5", "pending provider input"),
            WorkspaceFileType::Other,
        );
        let owner_id = Uuid::parse_str(&owner.id).unwrap();
        let matched = Arc::clone(&fixture.service)
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                owner_id,
                incoming,
                CancellationToken::new(),
            )
            .await
            .unwrap();
        assert_eq!(matched.appended, 0);
        let evidence_path = fixture
            .service
            .root
            .path()
            .join(format!("{owner_id}-identity.db3"));
        let before_evidence = std::fs::read(&evidence_path).unwrap();
        let incoming_body = game(Some("456"), "d4 d5", "retained pending input");
        let incoming = fixture.create("pending", &incoming_body, WorkspaceFileType::Other);
        fixture
            .service
            .stage_batch(
                &fixture.state.pgn_path_authority,
                Uuid::parse_str(&owner.id).unwrap(),
                incoming,
                &CancellationToken::new(),
            )
            .unwrap();
        let registry_path = fixture.service.root.path().join(REGISTRY);
        let before_registry = std::fs::read(&registry_path).unwrap();
        let pending = fixture
            .service
            .record(owner_id, &CancellationToken::new())
            .unwrap()
            .pending
            .unwrap();
        let pending_path = fixture
            .service
            .root
            .path()
            .join(format!("{}-batch.pgn", pending.id));
        let before_pending = std::fs::read(&pending_path).unwrap();
        drop(owner);
        fixture.restart();
        let app = fixture.app();
        let refused = prepare_account_collection(
            fixture.workspace.clone(),
            account,
            None,
            app.state::<AppState>(),
        )
        .await;
        assert!(
            matches!(refused, Err(Error::Conflict(_))),
            "recovery silently accepted a different account owner"
        );
        assert_eq!(std::fs::read(&registry_path).unwrap(), before_registry);
        assert_eq!(created_source_bytes(&fixture, &creation), published);
        assert_eq!(std::fs::read(&evidence_path).unwrap(), before_evidence);
        assert_eq!(std::fs::read(&pending_path).unwrap(), before_pending);
        assert_eq!(
            std::fs::read(fixture.path("pending")).unwrap(),
            incoming_body.as_bytes()
        );
        assert_eq!(
            std::fs::read(fixture.path("independent")).unwrap(),
            body.as_bytes()
        );
        assert!(matches!(
            fixture.service.reconcile(
                &fixture.state.pgn_path_authority,
                &fixture.workspace,
                &CancellationToken::new()
            ),
            Err(Error::Conflict(_))
        ));
        assert_eq!(std::fs::read(&registry_path).unwrap(), before_registry);
        assert_eq!(created_source_bytes(&fixture, &creation), published);
        assert_eq!(std::fs::read(&evidence_path).unwrap(), before_evidence);
        assert_eq!(std::fs::read(&pending_path).unwrap(), before_pending);
    }

    async fn assert_created_account_recovers_after_restart(cache_lost: bool, replaced: bool) {
        use tauri::Manager;
        let mut fixture = Fixture::new();
        let account = AccountIdentity {
            provider: "chesscom".into(),
            account: "player".into(),
        };
        let creation = refuse_account_activation(&fixture, &account).await;
        let published = created_source_bytes(&fixture, &creation);
        let cache_path = fixture
            .service
            .root
            .path()
            .join(format!("{}.db3", creation.id));
        // Keep the actual prepared cache object alive so startup cleanup cannot hide a new
        // cache generation by reusing the old native identity.
        let held_cache = File::open(&cache_path).unwrap();
        let old_identity = authority::opened_file_identity(&held_cache).unwrap();
        let produced_authority: serde_json::Value = serde_json::from_slice(
            &std::fs::read(fixture.directory.path().join("authority.json")).unwrap(),
        )
        .unwrap();
        let cache_locator =
            serde_json::to_value(authority::NativePath::from_path(&cache_path)).unwrap();
        let cache_entry = produced_authority["entries"]
            .as_array()
            .unwrap()
            .iter()
            .find(|entry| entry["path"] == cache_locator)
            .expect("interrupted creation did not durably publish private cache authority");
        assert_eq!(cache_entry["class"], "persistentFile");
        assert_eq!(cache_entry["purpose"], serde_json::Value::Null);
        assert_eq!(
            cache_entry["operations"],
            serde_json::json!(["databaseRead", "databaseExport"])
        );
        assert_eq!(
            cache_entry["identity"],
            serde_json::json!({"a":old_identity.0,"b":old_identity.1})
        );
        if cache_lost {
            std::fs::remove_file(&cache_path).unwrap();
            if replaced {
                File::create(&cache_path).unwrap().sync_all().unwrap();
            }
        }
        fixture.restart();
        let discovered = fixture.service.reconcile(
            &fixture.state.pgn_path_authority,
            &fixture.workspace,
            &CancellationToken::new(),
        );
        assert!(
            discovered.is_ok(),
            "CREATION_CACHE_DISCOVERY_REFUSED cacheLost={cache_lost} replaced={replaced}: {:?}",
            discovered.as_ref().err()
        );
        let discovered = discovered.unwrap();
        assert_eq!(discovered.len(), 1);
        assert_eq!(discovered[0].id, creation.id.to_string());
        assert_eq!(discovered[0].account.as_ref(), Some(&account));
        let app = fixture.app();
        let recovered = prepare_account_collection(
            fixture.workspace.clone(),
            account.clone(),
            None,
            app.state::<AppState>(),
        )
        .await;
        assert_eq!(created_source_bytes(&fixture, &creation), published);
        let current_identity =
            authority::opened_file_identity(&File::open(&cache_path).unwrap()).unwrap();
        assert!(recovered.is_ok(), "CREATION_CACHE_RECOVERY_REFUSED cacheLost={cache_lost}: {:?}\noldCacheIdentity={old_identity:?}\ncurrentCacheIdentity={current_identity:?}\nregistry={}\nauthority={}", recovered.as_ref().err().map(Error::diagnostic), std::fs::read_to_string(fixture.service.root.path().join(REGISTRY)).unwrap(), std::fs::read_to_string(fixture.directory.path().join("authority.json")).unwrap());
        let owner = recovered.unwrap().unwrap().collection.unwrap();
        assert_eq!(owner.id, creation.id.to_string());
        assert_eq!(owner.account.as_ref(), Some(&account));
        assert_eq!(owner.file, discovered[0].file);
        assert_eq!(
            serde_json::to_value(owner.database.as_ref().unwrap().path_ref()).unwrap(),
            cache_entry["id"]
        );
        assert!(fixture.rows(&owner).is_empty());
        assert_eq!(fixture.list().len(), 1);
        let pgn_count = |directory: PathBuf| {
            std::fs::read_dir(directory)
                .unwrap()
                .filter_map(Result::ok)
                .filter(|entry| {
                    entry
                        .path()
                        .extension()
                        .is_some_and(|extension| extension == "pgn")
                })
                .count()
        };
        assert_eq!(pgn_count(fixture.account_folder()), 1);
        assert_eq!(pgn_count(fixture.directory.path().join("library")), 0);
        if cache_lost {
            assert_ne!(
                old_identity, current_identity,
                "held deleted cache unexpectedly retained its native identity"
            );
        }
        fixture.restart();
        let app = fixture.app();
        let repeated = prepare_account_collection(
            fixture.workspace.clone(),
            account.clone(),
            None,
            app.state::<AppState>(),
        )
        .await
        .unwrap()
        .unwrap()
        .collection
        .unwrap();
        assert_eq!(repeated.id, owner.id);
        assert_eq!(repeated.file, owner.file);
        assert_eq!(repeated.database, owner.database);
        assert_eq!(created_source_bytes(&fixture, &creation), published);
        let input_body = game(Some("123"), "e4 e5", "after cache recovery");
        let input = fixture.create("recovered-input", &input_body, WorkspaceFileType::Other);
        let appended = Arc::clone(&fixture.service)
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                creation.id,
                input.clone(),
                CancellationToken::new(),
            )
            .await
            .unwrap();
        assert_eq!(appended.appended, 1);
        assert!(appended.committed && appended.index_ready);
        let after_append = created_source_bytes(&fixture, &creation);
        assert!(after_append.0.starts_with(&published.0));
        assert!(String::from_utf8_lossy(&after_append.0)
            .contains("https://www.chess.com/game/live/123"));
        assert_eq!(after_append.1, published.1);
        assert_eq!(fixture.rows(&fixture.list().pop().unwrap()).len(), 1);
        fixture.restart();
        let overlap = Arc::clone(&fixture.service)
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                creation.id,
                input,
                CancellationToken::new(),
            )
            .await
            .unwrap();
        assert_eq!(overlap.appended, 0);
        let current = fixture.list();
        assert_eq!(current.len(), 1);
        assert_eq!(current[0].id, owner.id);
        assert_eq!(current[0].file, owner.file);
        assert_eq!(current[0].account, Some(account));
        assert_eq!(fixture.rows(&current[0]).len(), 1);
        assert_eq!(created_source_bytes(&fixture, &creation), after_append);
    }

    #[tokio::test]
    async fn account_creation_recovery_rebuilds_its_pre_activation_cache_after_restart() {
        assert_created_account_recovers_after_restart(false, false).await;
    }

    #[tokio::test]
    async fn account_creation_recovery_survives_deleted_pre_activation_cache() {
        assert_created_account_recovers_after_restart(true, false).await;
    }

    #[tokio::test]
    async fn account_creation_recovery_survives_replaced_pre_activation_cache() {
        assert_created_account_recovers_after_restart(true, true).await;
    }

    #[tokio::test]
    async fn account_preparation_recovers_distinct_unfinished_provider_owners_together() {
        use tauri::Manager;
        let mut fixture = Fixture::new();
        let first_account = AccountIdentity {
            provider: "chesscom".into(),
            account: "player".into(),
        };
        let second_account = AccountIdentity {
            provider: "lichess".into(),
            account: "player".into(),
        };
        let first = refuse_account_activation(&fixture, &first_account).await;
        let second = refuse_account_activation(&fixture, &second_account).await;
        assert_ne!(first.id, second.id);
        let first_bytes = created_source_bytes(&fixture, &first);
        let second_bytes = created_source_bytes(&fixture, &second);
        fixture.restart();
        let listed = fixture.list();
        assert_eq!(listed.len(), 2);
        for creation in [&first, &second] {
            let owner = listed
                .iter()
                .find(|record| record.id == creation.id.to_string())
                .unwrap();
            assert_eq!(owner.account.as_ref(), Some(&creation.account));
            assert_eq!(owner.status, CollectionStatus::Ready);
            let app = fixture.app();
            let prepared = prepare_account_collection(
                fixture.workspace.clone(),
                creation.account.clone(),
                None,
                app.state::<AppState>(),
            )
            .await
            .unwrap()
            .unwrap()
            .collection
            .unwrap();
            assert_eq!(prepared.id, owner.id);
            assert_eq!(prepared.file, owner.file);
        }
        fixture.restart();
        assert_eq!(fixture.list().len(), 2);
        assert_eq!(created_source_bytes(&fixture, &first), first_bytes);
        assert_eq!(created_source_bytes(&fixture, &second), second_bytes);
        assert!(CollectionService::state(
            &mut fixture.service.lock(&CancellationToken::new()).unwrap()
        )
        .unwrap()
        .creations
        .is_empty());
    }

    #[tokio::test]
    async fn account_preparation_refuses_invalid_identity_without_touching_owned_history() {
        use tauri::Manager;
        let fixture = Fixture::new();
        let account = AccountIdentity {
            provider: "chesscom".into(),
            account: "player".into(),
        };
        let app = fixture.app();
        let prepared = prepare_account_collection(
            fixture.workspace.clone(),
            account.clone(),
            None,
            app.state::<AppState>(),
        )
        .await
        .unwrap()
        .unwrap()
        .collection
        .unwrap();
        let id = Uuid::parse_str(&prepared.id).unwrap();
        let history = fixture.create(
            "history",
            &game(Some("123"), "e4 e5", "owned history"),
            WorkspaceFileType::Other,
        );
        Arc::clone(&fixture.service)
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                id,
                history,
                CancellationToken::new(),
            )
            .await
            .unwrap();
        let pending_body = game(Some("456"), "d4 d5", "retained pending history");
        let pending = fixture.create("pending", &pending_body, WorkspaceFileType::Other);
        let pending = fixture
            .service
            .stage_batch(
                &fixture.state.pgn_path_authority,
                id,
                pending,
                &CancellationToken::new(),
            )
            .unwrap();
        let record = fixture
            .service
            .record(id, &CancellationToken::new())
            .unwrap();
        let source_path = fixture
            .directory
            .path()
            .join("library")
            .join(record.locator.iter().collect::<PathBuf>());
        let pending_path = fixture
            .service
            .root
            .path()
            .join(format!("{}-batch.pgn", pending.id));
        let registry_path = fixture.service.root.path().join(REGISTRY);
        let source_bytes = std::fs::read(&source_path).unwrap();
        let pending_bytes = std::fs::read(&pending_path).unwrap();
        let registry_bytes = std::fs::read(&registry_path).unwrap();
        let invalid = [
            AccountIdentity {
                provider: "unknown".into(),
                ..account.clone()
            },
            AccountIdentity {
                account: String::new(),
                ..account.clone()
            },
            AccountIdentity {
                account: "x".repeat(65),
                ..account.clone()
            },
            AccountIdentity {
                account: "player/name".into(),
                ..account.clone()
            },
            AccountIdentity {
                account: "pläyer".into(),
                ..account.clone()
            },
        ];
        for invalid in invalid {
            let result = prepare_account_collection(
                fixture.workspace.clone(),
                invalid,
                None,
                app.state::<AppState>(),
            )
            .await;
            assert!(
                matches!(result, Err(Error::InvalidInput(_))),
                "invalid account admission touched an existing collection"
            );
            assert_eq!(std::fs::read(&registry_path).unwrap(), registry_bytes);
            assert_eq!(std::fs::read(&source_path).unwrap(), source_bytes);
            assert_eq!(std::fs::read(&pending_path).unwrap(), pending_bytes);
            assert_eq!(
                std::fs::read(fixture.path("pending")).unwrap(),
                pending_body.as_bytes()
            );
        }
        let other = AccountIdentity {
            provider: "lichess".into(),
            account: "Other-Player_2".into(),
        };
        let other = prepare_account_collection(
            fixture.workspace.clone(),
            other,
            None,
            app.state::<AppState>(),
        )
        .await
        .unwrap()
        .unwrap()
        .collection
        .unwrap();
        assert_eq!(other.account.unwrap().account, "other-player_2");
        assert_ne!(other.id, prepared.id);
        assert_ne!(other.file, prepared.file);
        assert_eq!(fixture.list().len(), 2);
        assert_eq!(std::fs::read(&source_path).unwrap(), source_bytes);
        assert_eq!(std::fs::read(&pending_path).unwrap(), pending_bytes);
    }

    fn overwrite_record_identity_from_next_created_source(fixture: &Fixture, stale_id: Uuid) {
        let service = Arc::clone(&fixture.service);
        fixture
            .state
            .pgn_repository
            .set_create_post_register_hook(Some(Box::new(move || {
                let mut guard = service.lock(&CancellationToken::new()).unwrap();
                let mut registry = CollectionService::state(&mut guard).unwrap().clone();
                let identity = registry
                    .creations
                    .iter()
                    .find_map(|creation| creation.identity)
                    .expect("registered account file records its live identity");
                registry
                    .records
                    .iter_mut()
                    .find(|record| record.id == stale_id)
                    .expect("stale collection remains registered")
                    .identity = identity;
                service.save(&mut guard, registry).unwrap();
            })))
            .unwrap();
    }

    async fn assert_account_preparation_confirms_ownership_when_new_source_reuses_stale_identity(
        fixture: &Fixture,
        stale_workspace: FileWorkspaceHandle,
    ) {
        use tauri::Manager;
        let account = AccountIdentity {
            provider: "chesscom".into(),
            account: "player".into(),
        };
        let app = fixture.app();
        let prepared = prepare_account_collection(
            stale_workspace.clone(),
            account.clone(),
            None,
            app.state::<AppState>(),
        )
        .await
        .unwrap()
        .unwrap()
        .collection
        .unwrap();
        let id = Uuid::parse_str(&prepared.id).unwrap();
        let history = crate::file_workspace::create_workspace_file_blocking(
            stale_workspace.clone(),
            stale_workspace,
            "history".into(),
            WorkspaceMetadata {
                file_type: WorkspaceFileType::Other,
                tags: vec!["preserved".into()],
            },
            WorkspaceFileContent::Text {
                pgn: game(Some("123"), "e4 e5", "owned history"),
            },
            &fixture.state.pgn_path_authority,
            &fixture.state.workspace_mutation,
            &fixture.state.pgn_repository,
            &CancellationToken::new(),
        )
        .unwrap()
        .handle;
        Arc::clone(&fixture.service)
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                id,
                history,
                CancellationToken::new(),
            )
            .await
            .unwrap();
        overwrite_record_identity_from_next_created_source(fixture, id);
        let other = AccountIdentity {
            provider: "lichess".into(),
            account: "Other-Player_2".into(),
        };
        let other = prepare_account_collection(
            fixture.workspace.clone(),
            other,
            None,
            app.state::<AppState>(),
        )
        .await
        .unwrap()
        .unwrap()
        .collection
        .unwrap();
        assert_eq!(other.account.unwrap().account, "other-player_2");
        assert_ne!(other.id, prepared.id);
        assert_ne!(other.file, prepared.file);
    }

    #[tokio::test]
    async fn account_preparation_confirms_ownership_when_new_source_reuses_stale_same_workspace_identity(
    ) {
        let fixture = Fixture::new();
        assert_account_preparation_confirms_ownership_when_new_source_reuses_stale_identity(
            &fixture,
            fixture.workspace.clone(),
        )
        .await;
    }

    #[tokio::test]
    async fn account_preparation_confirms_ownership_when_new_source_reuses_stale_cross_workspace_identity(
    ) {
        let fixture = Fixture::new();
        let workspace_path = fixture.directory.path().join("library-two");
        std::fs::create_dir(&workspace_path).unwrap();
        let second_workspace = fixture
            .state
            .pgn_path_authority
            .with_mut(|authority| {
                grant_and_promote_library(authority, &workspace_path, "Library Two")
            })
            .unwrap();
        assert_account_preparation_confirms_ownership_when_new_source_reuses_stale_identity(
            &fixture,
            second_workspace,
        )
        .await;
    }

    #[tokio::test]
    async fn durable_registry_rejects_corrupted_produced_ownership_without_overwrite() {
        use tauri::Manager;
        let mut fixture = Fixture::new();
        let original = game(None, "d4 d5", "preserved original");
        let source = fixture.create("original", &original, WorkspaceFileType::Tournament);
        fixture.list();
        let history = game(None, "e4 e5", "chosen database history");
        let database = fixture.reference("history", &history);
        let intent = fixture.migration(database, Some(source), MigrationChoice::Database);
        let migration_id = intent.id;
        let chosen = fixture
            .service
            .migrate(
                &fixture.state.pgn_path_authority,
                &fixture.state.workspace_mutation,
                intent,
                &CancellationToken::new(),
            )
            .unwrap();
        let id = Uuid::parse_str(&chosen.id).unwrap();
        let known = fixture.create(
            "known",
            &game(Some("123"), "e4 e5", "known legacy identity"),
            WorkspaceFileType::Other,
        );
        let matched = Arc::clone(&fixture.service)
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                id,
                known,
                CancellationToken::new(),
            )
            .await
            .unwrap();
        assert_eq!(matched.appended, 0);
        let pending = fixture.create(
            "pending",
            &game(Some("456"), "c4 c5", "retained pending batch"),
            WorkspaceFileType::Other,
        );
        let pending = fixture
            .service
            .stage_batch(
                &fixture.state.pgn_path_authority,
                id,
                pending,
                &CancellationToken::new(),
            )
            .unwrap();
        let registry_path = fixture.service.root.path().join(REGISTRY);
        let registry_bytes = std::fs::read(&registry_path).unwrap();
        let good = CollectionService::load(&fixture.service.root).unwrap();
        assert_eq!(good.records.len(), 2);
        assert!(good.records.iter().all(|record| record.database.is_some()));
        let record = fixture
            .service
            .record(id, &CancellationToken::new())
            .unwrap();
        let chosen_path = fixture
            .directory
            .path()
            .join("library")
            .join(record.locator.iter().collect::<PathBuf>());
        let paths = [
            fixture.path("original"),
            chosen_path.clone(),
            fixture.path("original").with_file_name(
                authority::workspace_sidecar_leaf(OsStr::new("original.pgn")).unwrap(),
            ),
            chosen_path
                .with_file_name(authority::workspace_sidecar_leaf(&record.locator[0]).unwrap()),
            fixture
                .service
                .root
                .path()
                .join(format!("{migration_id}-original.db3")),
            fixture
                .service
                .root
                .path()
                .join(format!("{migration_id}-original.pgn")),
            fixture
                .service
                .root
                .path()
                .join(format!("{id}-identity.db3")),
            fixture
                .service
                .root
                .path()
                .join(format!("{}-batch.pgn", pending.id)),
        ];
        let preserved: Vec<_> = paths
            .into_iter()
            .map(|path| {
                let bytes = std::fs::read(&path).unwrap();
                (path, bytes)
            })
            .collect();
        type Corruption = (&'static str, fn(&mut Registry));
        let cases: &[Corruption] = &[
            ("unsupported version", |registry| registry.version = 2),
            ("duplicate collection UUID", |registry| {
                registry.records[1].id = registry.records[0].id
            }),
            ("duplicate source binding", |registry| {
                registry.records[1].file = registry.records[0].file.clone()
            }),
            ("empty relative locator", |registry| {
                registry.records[1].locator.clear()
            }),
            ("invalid locator component", |registry| {
                registry.records[1].locator.push(OsString::new())
            }),
            ("duplicate cache capability", |registry| {
                registry.records[1].database = registry.records[0].database.clone()
            }),
            ("noncanonical account", |registry| {
                registry
                    .records
                    .iter_mut()
                    .find_map(|record| record.account.as_mut())
                    .unwrap()
                    .account = "Player".into()
            }),
            ("duplicate account association", |registry| {
                registry.records[0].account = registry.records[1].account.clone()
            }),
            ("duplicate migration UUID", |registry| {
                registry.migrations.push(registry.migrations[0].clone())
            }),
            ("noncanonical migration account", |registry| {
                registry.migrations[0].account.as_mut().unwrap().account = "Player".into()
            }),
            ("missing chosen identity", |registry| {
                registry.migrations[0].collection = Some(Uuid::new_v4())
            }),
            ("missing original identity", |registry| {
                registry.migrations[0].original_collection = Some(Uuid::new_v4())
            }),
            ("chosen identity as original", |registry| {
                registry.migrations[0].original_collection = registry.migrations[0].collection
            }),
        ];
        for (label, corrupt) in cases {
            let mut corrupted = good.clone();
            corrupt(&mut corrupted);
            let bytes = serde_json::to_vec(&corrupted).unwrap();
            std::fs::write(&registry_path, &bytes).unwrap();
            assert!(
                CollectionService::load(&fixture.service.root).is_err(),
                "source-derived registry admitted {label}"
            );
            fixture.restart();
            let app = fixture.app();
            let result = prepare_account_collection(
                fixture.workspace.clone(),
                record.account.clone().unwrap(),
                None,
                app.state::<AppState>(),
            )
            .await;
            assert!(
                matches!(result, Err(Error::Conflict(_))),
                "public preparation accepted corrupt ownership: {label}"
            );
            assert_eq!(
                std::fs::read(&registry_path).unwrap(),
                bytes,
                "corrupt registry was overwritten: {label}"
            );
            for (path, before) in &preserved {
                assert_eq!(
                    &std::fs::read(path).unwrap(),
                    before,
                    "preserved native data changed for {label}: {}",
                    path.display()
                );
            }
            drop(app);
            std::fs::write(&registry_path, &registry_bytes).unwrap();
            fixture.restart();
            let listed = fixture.list();
            assert_eq!(
                listed
                    .iter()
                    .filter(|record| record.status == CollectionStatus::Ready)
                    .count(),
                1
            );
            assert_eq!(
                listed
                    .iter()
                    .filter(|record| record.status == CollectionStatus::PreservedOriginal)
                    .count(),
                1
            );
            let app = fixture.app();
            let recovered = prepare_account_collection(
                fixture.workspace.clone(),
                record.account.clone().unwrap(),
                None,
                app.state::<AppState>(),
            )
            .await
            .unwrap()
            .unwrap();
            assert_eq!(recovered.collection.unwrap().id, chosen.id);
            assert_eq!(recovered.pending_batch, pending.owned_source);
        }
    }

    #[tokio::test]
    async fn unsupported_identity_evidence_refuses_append_and_preserves_native_input() {
        let fixture = Fixture::new();
        let original = game(None, "e4 e5", "legacy evidence owner");
        fixture.create("source", &original, WorkspaceFileType::Game);
        let collection = fixture.list().pop().unwrap();
        fixture.account(&collection.id, "chesscom");
        let id = Uuid::parse_str(&collection.id).unwrap();
        let known = fixture.create(
            "known",
            &game(Some("123"), "e4 e5", "known legacy identity"),
            WorkspaceFileType::Other,
        );
        let matched = Arc::clone(&fixture.service)
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                id,
                known,
                CancellationToken::new(),
            )
            .await
            .unwrap();
        assert_eq!(matched.appended, 0);
        let body = game(Some("456"), "d4 d5", "independent incoming game");
        let incoming = fixture.create("incoming", &body, WorkspaceFileType::Other);
        let pending = fixture
            .service
            .stage_batch(
                &fixture.state.pgn_path_authority,
                id,
                incoming.clone(),
                &CancellationToken::new(),
            )
            .unwrap();
        let record = fixture
            .service
            .record(id, &CancellationToken::new())
            .unwrap();
        let evidence = legacy::open(&fixture.service, &record).unwrap();
        assert_eq!(
            evidence
                .query_row("SELECT count(*) FROM Evidence WHERE ID='123'", [], |row| {
                    row.get::<_, i64>(0)
                })
                .unwrap(),
            1
        );
        evidence.pragma_update(None, "user_version", 2).unwrap();
        let evidence_path = fixture
            .service
            .root
            .path()
            .join(format!("{id}-identity.db3"));
        let evidence_bytes = std::fs::read(&evidence_path).unwrap();
        let pending_path = fixture
            .service
            .root
            .path()
            .join(format!("{}-batch.pgn", pending.id));
        let pending_bytes = std::fs::read(&pending_path).unwrap();
        let refused = Arc::clone(&fixture.service)
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                id,
                incoming.clone(),
                CancellationToken::new(),
            )
            .await;
        assert!(
            matches!(&refused, Err(Error::Conflict(message)) if message == "unsupported collection identity evidence"),
            "unsupported identity evidence was accepted for append"
        );
        assert_eq!(
            std::fs::read(fixture.path("source")).unwrap(),
            original.as_bytes()
        );
        assert_eq!(
            std::fs::read(fixture.path("incoming")).unwrap(),
            body.as_bytes()
        );
        assert_eq!(std::fs::read(&pending_path).unwrap(), pending_bytes);
        assert_eq!(std::fs::read(&evidence_path).unwrap(), evidence_bytes);
        assert_eq!(
            fixture
                .service
                .record(id, &CancellationToken::new())
                .unwrap()
                .pending
                .unwrap()
                .id,
            pending.id
        );
        evidence.pragma_update(None, "user_version", 1).unwrap();
        drop(evidence);
        let retry = Arc::clone(&fixture.service)
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                id,
                incoming,
                CancellationToken::new(),
            )
            .await
            .unwrap();
        assert_eq!(retry.appended, 1);
        assert!(std::fs::read(fixture.path("source"))
            .unwrap()
            .starts_with(original.as_bytes()));
        let record = fixture
            .service
            .record(id, &CancellationToken::new())
            .unwrap();
        let evidence = legacy::open(&fixture.service, &record).unwrap();
        assert_eq!(
            evidence
                .query_row("SELECT count(*) FROM Evidence WHERE ID='123'", [], |row| {
                    row.get::<_, i64>(0)
                })
                .unwrap(),
            1
        );
    }

    #[tokio::test]
    async fn declined_account_offer_survives_restart_and_explicit_link_remains_available() {
        use tauri::Manager;
        let mut fixture = Fixture::new();
        let body = game(Some("123"), "e4 e5", "accumulated history");
        let database = fixture.reference("legacy-account", &body);
        let account = AccountIdentity {
            provider: "chesscom".into(),
            account: "player".into(),
        };
        let app = fixture.app();
        let database_path = fixture.directory.path().join("legacy-account.db3");
        let games = || {
            rusqlite::Connection::open(&database_path)
                .unwrap()
                .query_row("SELECT count(*) FROM Games", [], |row| row.get::<_, i64>(0))
                .unwrap()
        };
        let mark = || crate::db::online_history::stored_for_test(&database_path);
        assert_eq!(mark(), None);
        let prior_files: std::collections::BTreeSet<_> =
            std::fs::read_dir(fixture.directory.path().join("library"))
                .unwrap()
                .map(|entry| entry.unwrap().file_name())
                .collect();
        let required = prepare_account_collection(
            fixture.workspace.clone(),
            account.clone(),
            Some(database.clone()),
            app.state::<AppState>(),
        )
        .await
        .unwrap()
        .unwrap();
        assert!(required.migration_required);
        assert!(required.collection.is_none());
        assert!(required.pending_batch.is_none());
        assert!(
            fixture.list().is_empty(),
            "legacy preparation created an empty replacement collection"
        );
        let after_files: std::collections::BTreeSet<_> =
            std::fs::read_dir(fixture.directory.path().join("library"))
                .unwrap()
                .map(|entry| entry.unwrap().file_name())
                .collect();
        assert_eq!(
            after_files, prior_files,
            "legacy preparation created a replacement PGN"
        );
        assert_eq!(games(), 1);
        assert_eq!(
            mark().as_deref(),
            Some("own"),
            "an open link question keeps the history out of Library sync"
        );
        // As for a user who declined before Studio marked such a database.
        rusqlite::Connection::open(&database_path)
            .unwrap()
            .execute("DELETE FROM Info WHERE Name = 'OnlineHistory'", [])
            .unwrap();
        assert!(migrate_linked_collection(
            Uuid::new_v4().to_string(),
            fixture.workspace.clone(),
            database.clone(),
            None,
            MigrationChoice::Decline,
            Some(account.clone()),
            "history".into(),
            app.state::<AppState>()
        )
        .await
        .unwrap()
        .is_none());
        drop(app);
        fixture.restart();
        let app = fixture.app();
        assert!(
            prepare_account_collection(
                fixture.workspace.clone(),
                account.clone(),
                Some(database.clone()),
                app.state::<AppState>()
            )
            .await
            .unwrap()
            .is_none(),
            "a remembered decline was offered again"
        );
        assert!(fixture.list().is_empty());
        assert_eq!(games(), 1);
        assert_eq!(mark().as_deref(), Some("own"));
        let linked = migrate_linked_collection(
            Uuid::new_v4().to_string(),
            fixture.workspace.clone(),
            database,
            None,
            MigrationChoice::Database,
            Some(account),
            "history".into(),
            app.state::<AppState>(),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(fixture.rows(&linked).len(), 1);
        assert_eq!(fixture.list().len(), 1);
    }

    #[tokio::test]
    async fn a_history_whose_link_is_unfinished_is_not_marked_so_that_the_link_can_go_on() {
        use tauri::Manager;
        let fixture = Fixture::new();
        let database = fixture.reference("legacy-account", &game(Some("123"), "e4 e5", "kept"));
        let intent = fixture.migration(database.clone(), None, MigrationChoice::Database);
        let app = fixture.app();
        let prepared = prepare_account_collection(
            fixture.workspace.clone(),
            intent.account.clone().unwrap(),
            Some(database.clone()),
            app.state::<AppState>(),
        )
        .await
        .unwrap()
        .unwrap();
        assert!(prepared.migration_required);
        assert_eq!(
            crate::db::online_history::stored_for_test(
                &fixture.directory.path().join("legacy-account.db3")
            ),
            None
        );
        let target = resolve_database(
            &fixture.state.pgn_path_authority,
            &database,
            PathOperation::DatabaseRead,
        )
        .unwrap();
        let revision = fixture
            .service
            .repository
            .database_identity(&target)
            .unwrap()
            .data_revision;
        assert_eq!(revision, intent.database_revision);
    }

    #[tokio::test]
    async fn a_history_that_cannot_be_marked_still_asks_the_link_question() {
        use tauri::Manager;
        let fixture = Fixture::new();
        let database = fixture.reference("legacy-account", &game(Some("123"), "e4 e5", "kept"));
        let database_path = fixture.directory.path().join("legacy-account.db3");
        rusqlite::Connection::open(&database_path)
            .unwrap()
            .execute_batch(
                "CREATE TRIGGER refuse_mark BEFORE INSERT ON Info
                 WHEN NEW.Name = 'OnlineHistory' BEGIN SELECT RAISE(ABORT, 'refused'); END;",
            )
            .unwrap();
        let app = fixture.app();
        let prepared = prepare_account_collection(
            fixture.workspace.clone(),
            AccountIdentity {
                provider: "chesscom".into(),
                account: "player".into(),
            },
            Some(database),
            app.state::<AppState>(),
        )
        .await
        .unwrap()
        .unwrap();
        assert!(prepared.migration_required);
        assert_eq!(
            crate::db::online_history::stored_for_test(&database_path),
            None
        );
    }

    #[test]
    fn get_db_info_refuses_a_database_retired_after_handle_resolution() {
        let fixture = Fixture::new();
        let database = fixture.reference("retired", &game(None, "e4 e5", "original"));
        let target = crate::db::resolve_database(
            &fixture.state.pgn_path_authority,
            &database,
            PathOperation::DatabaseRead,
        )
        .unwrap();
        let (entered, release) =
            crate::db::install_database_command_checkpoint("get_db_info_resolved", &database);
        let authority = fixture.state.pgn_path_authority.clone();
        let repository = Arc::clone(&fixture.state.database_repository);
        let metadata_handle = database.clone();
        let worker = std::thread::spawn(move || {
            crate::db::get_db_info_blocking(&authority, &repository, metadata_handle)
                .map(|metadata| metadata.info)
        });
        entered.recv_timeout(Duration::from_secs(5)).unwrap();
        fixture
            .service
            .insert_retired_database_for_test(database.clone());
        let prior_path_error = crate::db::get_db_or_create(
            &fixture.state.database_repository,
            &target,
            None,
            &fixture.state.pgn_path_authority,
            &database,
        )
        .err()
        .unwrap();
        release.send(()).unwrap();
        let metadata_error = worker
            .join()
            .unwrap()
            .err()
            .expect("metadata must refuse the now-retired database");
        assert!(
            matches!(&metadata_error, Error::Conflict(message) if message == "database was linked and is no longer an independent edit source")
        );
        assert_eq!(metadata_error.to_string(), prior_path_error.to_string());
        assert!(
            matches!(crate::db::get_db_info_blocking(&fixture.state.pgn_path_authority, &fixture.state.database_repository, database), Err(Error::Conflict(message)) if message == "database is an index or a retired independent copy")
        );
    }

    #[test]
    fn get_db_info_refreshes_linked_collection_before_reading_counts() {
        let fixture = Fixture::new();
        let first = game(Some("123"), "e4 e5", "first");
        fixture.create("source", &first, WorkspaceFileType::Game);
        let collection = fixture.list().pop().unwrap();
        let database = collection.database.unwrap();
        let metadata = crate::db::get_db_info_blocking(
            &fixture.state.pgn_path_authority,
            &fixture.state.database_repository,
            database.clone(),
        )
        .unwrap();
        assert_eq!(metadata.game_count, 1);
        std::fs::write(
            fixture.path("source"),
            format!("{first}{}", game(Some("456"), "d4 d5", "second")),
        )
        .unwrap();
        let metadata = crate::db::get_db_info_blocking(
            &fixture.state.pgn_path_authority,
            &fixture.state.database_repository,
            database,
        )
        .unwrap();
        let crate::db::DatabaseInfoResult::Ready(info) = metadata.info else {
            panic!("refreshed linked metadata must be ready");
        };
        assert_eq!(
            info.game_count, 2,
            "metadata must describe the refreshed PGN source"
        );
    }

    /// f-20261204-03: a linked account file renamed in the file manager keeps its collection,
    /// account and index instead of getting a second, account-less record; a second outside
    /// rename after a restart still follows, and a new file created at the old name stays apart.
    #[test]
    fn outside_rename_keeps_the_linked_collection_and_its_account() {
        let mut fixture = Fixture::new();
        let body = game(Some("123"), "e4 e5", "outside rename");
        let file = fixture.create("lichess-player", &body, WorkspaceFileType::Game);
        let collection = fixture.list().pop().unwrap();
        let account = AccountIdentity {
            provider: "lichess".into(),
            account: "player".into(),
        };
        fixture
            .service
            .set_test_record_account(&fixture.workspace, &file, account.clone())
            .unwrap();
        let library = fixture.directory.path().join("library");
        let rename_outside = |from: &str, to: &str| {
            for extension in ["pgn", "info"] {
                std::fs::rename(
                    library.join(format!("{from}.{extension}")),
                    library.join(format!("{to}.{extension}")),
                )
                .unwrap();
            }
        };
        let only_collection = |fixture: &Fixture, name: &str| {
            let collections = fixture.list();
            assert_eq!(
                collections.len(),
                1,
                "an outside rename left a second record beside the linked one"
            );
            let current = collections.into_iter().next().unwrap();
            assert_eq!(
                current.id, collection.id,
                "outside rename lost the collection"
            );
            assert_eq!(current.name, format!("{name}.pgn"));
            assert_eq!(current.account.as_ref(), Some(&account));
            assert!(matches!(current.status, CollectionStatus::Ready));
            assert_eq!(fixture.rows(&current).len(), 1);
        };

        rename_outside("lichess-player", "Player (Lichess)");
        only_collection(&fixture, "Player (Lichess)");

        // The record's own handle is now the renamed file's fresh one; only the persisted
        // storage key still names the original, so this also proves the key survives a restart.
        fixture.restart();
        rename_outside("Player (Lichess)", "Player renamed");
        only_collection(&fixture, "Player renamed");

        // The new name sorts after the old one, so the copy at the old name is listed first and
        // must not take the collection by its name; nor may it in a refresh before the next listing.
        rename_outside("Player renamed", "Player z moved");
        for extension in ["pgn", "info"] {
            std::fs::copy(
                library.join(format!("Player z moved.{extension}")),
                library.join(format!("Player renamed.{extension}")),
            )
            .unwrap();
        }
        let id = Uuid::parse_str(&collection.id).unwrap();
        let token = CancellationToken::new();
        fixture
            .service
            .refresh(&fixture.state.pgn_path_authority, id, &token)
            .unwrap();
        assert_eq!(
            fixture.service.record(id, &token).unwrap().locator,
            [OsString::from("Player z moved.pgn")],
            "a refresh bound the collection to the new file at its old name"
        );
        let collections = fixture.list();
        assert_eq!(collections.len(), 2);
        let moved = collections
            .iter()
            .find(|current| current.name == "Player z moved.pgn")
            .unwrap();
        assert_eq!(
            moved.id, collection.id,
            "a new file at the old name took the renamed file's collection"
        );
        assert_eq!(moved.account.as_ref(), Some(&account));
        let copy = collections
            .iter()
            .find(|current| current.name == "Player renamed.pgn")
            .unwrap();
        assert_ne!(copy.id, collection.id);
        assert_eq!(copy.account, None);
    }

    fn delete_outside(fixture: &Fixture, name: &str) {
        for extension in ["pgn", "info"] {
            std::fs::remove_file(fixture.path(name).with_extension(extension)).unwrap();
        }
    }

    fn status_of(fixture: &Fixture, id: &str) -> CollectionStatus {
        let listed = fixture.list();
        let found = listed.iter().find(|current| current.id == id).unwrap();
        found.status.clone()
    }

    /// The status the open Library asks for between listings.
    fn checked_status(fixture: &Fixture, database: &DatabaseHandle) -> CollectionStatus {
        let authority = &fixture.state.pgn_path_authority;
        let checked =
            fixture
                .service
                .metadata_for_database(authority, database, &CancellationToken::new());
        checked.unwrap().unwrap().status
    }

    async fn remove_missing(fixture: &Fixture, id: &str) -> Result<(), Error> {
        let app = fixture.app();
        remove_missing_collection(id.into(), tauri::Manager::state(&app)).await
    }

    fn cache_files(fixture: &Fixture, id: &str) -> Vec<String> {
        std::fs::read_dir(fixture.service.root.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .filter(|name| name.starts_with(id))
            .collect()
    }

    /// f-20261230-85: a file deleted in the file manager leaves an entry the player can remove.
    #[tokio::test]
    async fn a_collection_whose_file_was_deleted_outside_is_missing_and_can_be_removed() {
        let mut fixture = Fixture::new();
        fixture.create(
            "games",
            &game(Some("1"), "e4 e5", "a"),
            WorkspaceFileType::Game,
        );
        fixture.create(
            "other",
            &game(Some("2"), "d4 d5", "b"),
            WorkspaceFileType::Game,
        );
        let listed = fixture.list();
        let games = listed.iter().find(|entry| entry.name == "games.pgn");
        let (id, database) = (games.unwrap().id.clone(), games.unwrap().database.clone());
        assert!(remove_missing(&fixture, &id).await.is_err());
        assert_eq!(status_of(&fixture, &id), CollectionStatus::Ready);

        delete_outside(&fixture, "games");
        assert_eq!(status_of(&fixture, &id), CollectionStatus::Missing);
        assert_eq!(
            checked_status(&fixture, &database.unwrap()),
            CollectionStatus::Missing
        );
        assert!(!cache_files(&fixture, &id).is_empty());
        remove_missing(&fixture, &id).await.unwrap();
        for _ in 0..2 {
            let names = fixture.list().into_iter().map(|entry| entry.name);
            assert_eq!(names.collect::<Vec<_>>(), ["other.pgn"]);
            assert!(cache_files(&fixture, &id).is_empty());
            fixture.restart();
        }
    }

    /// A folder that is not connected says nothing about its files.
    #[tokio::test]
    async fn a_collection_in_a_folder_that_is_away_is_not_removed() {
        let fixture = Fixture::new();
        fixture.create(
            "games",
            &game(Some("1"), "e4 e5", "a"),
            WorkspaceFileType::Game,
        );
        let collection = fixture.list().remove(0);
        let library = fixture.directory.path().join("library");
        let away = fixture.directory.path().join("away");
        std::fs::rename(&library, &away).unwrap();
        let record = stored_record(&fixture, &collection.id);
        let described = fixture.service.describe(
            &fixture.state.pgn_path_authority,
            &record,
            &CancellationToken::new(),
        );
        assert_eq!(described.unwrap().status, CollectionStatus::Unavailable);
        assert_eq!(
            checked_status(&fixture, &collection.database.unwrap()),
            CollectionStatus::Unavailable
        );
        assert!(remove_missing(&fixture, &collection.id).await.is_err());
        std::fs::rename(&away, &library).unwrap();
        assert_eq!(status_of(&fixture, &collection.id), CollectionStatus::Ready);
    }

    /// The entry of a file that was only renamed is not removed, although the Library was not
    /// listed since.
    #[tokio::test]
    async fn a_file_renamed_outside_since_the_listing_keeps_its_collection() {
        let fixture = Fixture::new();
        fixture.create(
            "games",
            &game(Some("1"), "e4 e5", "a"),
            WorkspaceFileType::Game,
        );
        let id = fixture.list().remove(0).id;
        for extension in ["pgn", "info"] {
            let path = |name| fixture.path(name).with_extension(extension);
            std::fs::rename(path("games"), path("renamed")).unwrap();
        }
        assert!(remove_missing(&fixture, &id).await.is_err());
        assert_eq!(status_of(&fixture, &id), CollectionStatus::Ready);
        assert_eq!(stored_record(&fixture, &id).source_name(), "renamed.pgn");
    }

    /// The next download of an account whose file is gone creates a new file once the entry is
    /// removed.
    #[tokio::test]
    async fn an_account_downloads_into_a_new_file_after_its_missing_entry_is_removed() {
        let (fixture, id) = account_fixture(&game(Some("1"), "e4 e5", "a"));
        let id = id.to_string();
        fixture.set_coverage_cursor(&id, 7);
        delete_outside(&fixture, "source");
        let prepare = || async {
            let app = fixture.app();
            let account = AccountIdentity {
                provider: "chesscom".into(),
                account: "player".into(),
            };
            let state = tauri::Manager::state(&app);
            let prepared =
                prepare_account_collection(fixture.workspace.clone(), account, None, state).await;
            prepared.unwrap().unwrap().collection.unwrap()
        };
        assert_eq!(prepare().await.status, CollectionStatus::Missing);
        remove_missing(&fixture, &id).await.unwrap();
        let created = prepare().await;
        assert_ne!(created.id, id);
        assert_eq!(created.status, CollectionStatus::Ready);
        assert_eq!(created.fetch_since_ms, None);
    }

    /// An account's collection takes over a file that has nothing but its own search index, also
    /// while a batch it has already written to the lost file waits. A file of another account
    /// stays with that one.
    #[tokio::test]
    async fn an_accounts_missing_collection_takes_over_another_games_file() {
        let (mut fixture, id) = account_fixture(&game(Some("1"), "e4 e5", "a"));
        let id = id.to_string();
        let plain = fixture.create(
            "plain",
            &game(Some("2"), "d4 d5", "b"),
            WorkspaceFileType::Game,
        );
        let taken = fixture.create(
            "taken",
            &game(Some("3"), "c4 c5", "c"),
            WorkspaceFileType::Game,
        );
        let listed = fixture.list();
        let of = |file: &FileWorkspaceHandle| {
            let found = listed.iter().find(|entry| entry.file == *file);
            found.unwrap().id.clone()
        };
        let (plain_id, taken_id) = (of(&plain), of(&taken));
        fixture.account(&taken_id, "lichess");
        {
            let mut guard = fixture.service.lock(&CancellationToken::new()).unwrap();
            let mut registry = CollectionService::state(&mut guard).unwrap().clone();
            let record = registry.records.iter_mut().find(|r| r.id.to_string() == id);
            record.unwrap().pending = Some(
                serde_json::from_value(serde_json::json!({
                    "id": Uuid::new_v4(), "source": plain, "source_revision": "batch",
                    "identity": null, "result_digest": "written", "completed": true
                }))
                .unwrap(),
            );
            fixture.service.save(&mut guard, registry).unwrap();
        }
        delete_outside(&fixture, "source");
        assert_eq!(status_of(&fixture, &id), CollectionStatus::Missing);
        let select = |source: FileWorkspaceHandle| {
            let (app, id, workspace) = (fixture.app(), id.clone(), fixture.workspace.clone());
            async move {
                reselect_linked_collection(id, workspace, source, tauri::Manager::state(&app)).await
            }
        };
        assert!(matches!(select(taken).await, Err(Error::Conflict(_))));
        select(plain.clone()).await.unwrap();
        assert!(cache_files(&fixture, &plain_id).is_empty());
        fixture.restart();
        let listed = fixture.list();
        assert_eq!(listed.len(), 2);
        let bound = listed.iter().find(|entry| entry.id == id).unwrap();
        assert_eq!(bound.file, plain);
        assert_eq!(bound.account.as_ref().unwrap().provider, "chesscom");
        assert!(listed.iter().any(|entry| entry.id == taken_id));
    }

    /// A finished link goes with its collection, and with it the archived original. The registry
    /// loads without them.
    #[tokio::test]
    async fn a_missing_collection_is_removed_with_its_finished_link() {
        let mut fixture = Fixture::new();
        let database = fixture.reference("linked", &game(Some("1"), "e4 e5", "a"));
        let collection = fixture.link(database.clone());
        let archives = |fixture: &Fixture| {
            let entries = std::fs::read_dir(fixture.service.root.path()).unwrap();
            entries
                .filter(|entry| {
                    let name = entry.as_ref().unwrap().file_name();
                    name.to_string_lossy().contains("-original.")
                })
                .count()
        };
        assert_ne!(archives(&fixture), 0);
        delete_outside(&fixture, "migrated");
        assert_eq!(
            status_of(&fixture, &collection.id),
            CollectionStatus::Missing
        );
        remove_missing(&fixture, &collection.id).await.unwrap();
        assert_eq!(archives(&fixture), 0);
        fixture.restart();
        assert!(fixture.list().is_empty());
        assert!(!fixture
            .service
            .is_retired_database(&database, None)
            .unwrap());
    }

    /// The preserved original of a finished link and the prepared file of an unfinished one stay,
    /// because the link still needs their records.
    #[tokio::test]
    async fn a_collection_a_link_still_needs_is_not_removed() {
        let mut fixture = Fixture::new();
        let (prior, intent, _) = stopped_before_activation(&mut fixture);
        let refused = |result: Result<(), Error>| match result {
            Err(Error::Conflict(message)) => message.contains("database link still needs"),
            _ => false,
        };
        let listed = fixture.list();
        let prepared = listed.iter().find(|entry| entry.id != prior.id).unwrap();
        let prepared = prepared.id.clone();
        let migrated = fixture.path("migrated");
        let kept = std::fs::read(&migrated).unwrap();
        std::fs::remove_file(&migrated).unwrap();
        assert!(refused(remove_missing(&fixture, &prepared).await));

        std::fs::write(&migrated, kept).unwrap();
        fixture.list();
        let mut finished = intent;
        finished.collection = Some(Uuid::parse_str(&prepared).unwrap());
        finished.original_collection = Some(Uuid::parse_str(&prior.id).unwrap());
        let token = CancellationToken::new();
        fixture.service.update_intent(finished, &token).unwrap();
        delete_outside(&fixture, "prior");
        assert!(refused(remove_missing(&fixture, &prior.id).await));
        fixture.restart();
        assert_eq!(
            status_of(&fixture, &prior.id),
            CollectionStatus::PreservedOriginal
        );
    }

    /// A file is only given up by a collection that keeps nothing but its search index.
    #[test]
    fn a_collection_that_keeps_more_than_an_index_does_not_give_its_file_up() {
        let fixture = Fixture::new();
        let file = fixture.create("games", &game(None, "e4 e5", "a"), WorkspaceFileType::Game);
        let id = Uuid::parse_str(&fixture.list()[0].id).unwrap();
        let database = fixture.reference("independent", &game(None, "c4 c5", "b"));
        let link = fixture.migration(database.clone(), None, MigrationChoice::Database);
        let mut guard = fixture.service.lock(&CancellationToken::new()).unwrap();
        let mut plain = CollectionService::state(&mut guard).unwrap().clone();
        plain.migrations.clear();
        let taker = Uuid::new_v4();
        let owner = plain.replaceable_owner(taker, &file).unwrap();
        assert_eq!(owner.unwrap().id, id);
        assert!(plain.replaceable_owner(id, &file).unwrap().is_none());
        type Change<'a> = Box<dyn Fn(&mut Registry) + 'a>;
        let keeps: Vec<(&str, Change)> = vec![
            ("account", {
                Box::new(|registry| {
                    registry.records[0].account =
                        Some(AccountIdentity::for_lichess_provider_game_id())
                })
            }),
            ("batch", {
                Box::new(|registry| {
                    registry.records[0].pending = Some(
                        serde_json::from_value(serde_json::json!({
                            "id": Uuid::new_v4(), "source": file, "source_revision": "batch",
                            "identity": null
                        }))
                        .unwrap(),
                    )
                })
            }),
            ("archive", {
                Box::new(|registry| registry.records[0].retired_database = Some(database.clone()))
            }),
            ("trash", {
                Box::new(|registry| registry.records[0].trash_locator = vec!["trashed".into()])
            }),
            ("finished link", {
                Box::new(|registry| {
                    let mut link = link.clone();
                    link.original_collection = Some(id);
                    registry.migrations.push(link);
                })
            }),
            ("unfinished link", {
                Box::new(|registry| {
                    let mut link = link.clone();
                    link.destination = Some(file.clone());
                    registry.migrations.push(link);
                })
            }),
        ];
        for (case, change) in keeps {
            let mut registry = plain.clone();
            change(&mut registry);
            let owner = registry.replaceable_owner(taker, &file);
            assert!(matches!(owner, Err(Error::Conflict(_))), "{case}");
        }
    }

    fn stored_record(fixture: &Fixture, id: &str) -> Record {
        let id = Uuid::parse_str(id).unwrap();
        fixture
            .service
            .record(id, &CancellationToken::new())
            .unwrap()
    }

    /// Two linked collections, `games.pgn` with an account and `other.pgn`. `games.pgn` was
    /// deleted outside Studio and `other.pgn` then renamed to its name in Studio. Returns the ids
    /// of both collections.
    fn renamed_onto_a_deleted_source(fixture: &Fixture, list_between: bool) -> (String, String) {
        let games = game(Some("1"), "e4 e5", "games");
        fixture.create("games", &games, WorkspaceFileType::Game);
        let other = fixture.create(
            "other",
            &game(Some("2"), "d4 d5", "other"),
            WorkspaceFileType::Game,
        );
        let before = fixture.list();
        let id = |name: &str| {
            let found = before.iter().find(|current| current.name == name).unwrap();
            found.id.clone()
        };
        let (deleted, renamed) = (id("games.pgn"), id("other.pgn"));
        fixture.account(&deleted, "chesscom");
        fixture.set_coverage_cursor(&deleted, 7);
        delete_outside(fixture, "games");
        if list_between {
            fixture.list();
        }
        fixture.rename(&other, "games").unwrap();
        (deleted, renamed)
    }

    /// The renamed file keeps its collection, and the deleted file's record is still there with
    /// its account and download state but holds no place.
    fn assert_place_belongs_to_renamed(fixture: &Fixture, deleted: &str, renamed: &str) {
        let listed = fixture.list();
        assert_eq!(listed.len(), 2, "a listing added or dropped a record");
        let ready = listed
            .iter()
            .filter(|current| current.status == CollectionStatus::Ready)
            .collect::<Vec<_>>();
        assert_eq!(
            ready.len(),
            1,
            "the file at the place has not one collection"
        );
        assert_eq!(
            ready[0].id, renamed,
            "the deleted file's collection took it"
        );
        assert_eq!(ready[0].name, "games.pgn");
        assert_eq!(ready[0].account, None);
        assert!(stored_record(fixture, renamed).holds_place());
        let gone = stored_record(fixture, deleted);
        assert!(!gone.holds_place());
        assert_eq!(gone.account.unwrap().provider, "chesscom");
        assert_eq!(gone.coverage_cursor_ms, Some(7));
        CollectionService::load(&fixture.service.root).unwrap();
    }

    /// f-20261225-47
    #[test]
    fn a_source_renamed_to_the_name_of_a_deleted_one_keeps_its_collection_after_a_restart() {
        for list_between in [true, false] {
            let mut fixture = Fixture::new();
            let (deleted, renamed) = renamed_onto_a_deleted_source(&fixture, list_between);
            assert_place_belongs_to_renamed(&fixture, &deleted, &renamed);
            fixture.restart();
            assert_place_belongs_to_renamed(&fixture, &deleted, &renamed);

            // Library sync leaves account files out. The file at the place is none.
            let (_, account_places) = fixture
                .service
                .account_linked_files(
                    &fixture.state.pgn_path_authority,
                    &fixture.workspace,
                    &CancellationToken::new(),
                )
                .unwrap();
            assert!(account_places.is_empty());

            // A file put at the place after the renamed one was deleted too continues the
            // collection that held it last.
            let path = fixture.path("games");
            let bytes = std::fs::read(&path).unwrap();
            std::fs::remove_file(&path).unwrap();
            fixture.list();
            std::fs::write(&path, bytes).unwrap();
            assert_place_belongs_to_renamed(&fixture, &deleted, &renamed);
        }
    }

    /// A record that gave its place up takes a new one when its file comes back.
    #[test]
    fn a_collection_without_a_place_holds_the_one_of_the_source_it_is_bound_to_again() {
        let mut fixture = Fixture::new();
        let (deleted, renamed) = renamed_onto_a_deleted_source(&fixture, true);
        assert_place_belongs_to_renamed(&fixture, &deleted, &renamed);
        let selected = fixture.create(
            "selected",
            &game(Some("1"), "e4 e5", "games"),
            WorkspaceFileType::Other,
        );
        let app = fixture.app();
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let bound = runtime
            .block_on(reselect_linked_collection(
                deleted.clone(),
                fixture.workspace.clone(),
                selected,
                tauri::Manager::state(&app),
            ))
            .unwrap();
        drop(app);
        assert_eq!(bound.id, deleted);
        assert_eq!(bound.status, CollectionStatus::Ready);
        fixture.restart();
        let names = fixture
            .list()
            .into_iter()
            .map(|current| (current.name, current.id))
            .collect::<std::collections::BTreeMap<_, _>>();
        assert_eq!(names["selected.pgn"], deleted);
        assert_eq!(names["games.pgn"], renamed);
        assert!(stored_record(&fixture, &deleted).holds_place());
    }

    /// Registries saved before records gave their place up name it twice. They load, and the next
    /// listing leaves the place to the collection whose file is there, also when that file was
    /// replaced outside Studio in the meantime.
    #[test]
    fn a_registry_with_two_live_records_at_one_place_loads_and_is_settled() {
        for replaced_outside in [false, true] {
            let mut fixture = Fixture::new();
            let (deleted, renamed) = renamed_onto_a_deleted_source(&fixture, true);
            fixture.list();
            let path = fixture.service.root.path().join(REGISTRY);
            let mut saved: serde_json::Value =
                serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
            let released = saved["records"]
                .as_array_mut()
                .unwrap()
                .iter_mut()
                .filter_map(|record| record.as_object_mut().unwrap().remove("place_released"))
                .count();
            assert_eq!(released, 1);
            std::fs::write(&path, serde_json::to_vec(&saved).unwrap()).unwrap();
            if replaced_outside {
                let source = fixture.path("games");
                let staged = source.with_extension("tmp");
                std::fs::copy(&source, &staged).unwrap();
                std::fs::rename(&staged, &source).unwrap();
            }
            fixture.restart();
            assert_place_belongs_to_renamed(&fixture, &deleted, &renamed);
            fixture.restart();
            assert_place_belongs_to_renamed(&fixture, &deleted, &renamed);
        }
    }

    /// A migration that makes its PGN at the place of a deleted source takes the place over.
    #[test]
    fn a_migration_to_the_name_of_a_deleted_source_keeps_the_registry_settled() {
        let mut fixture = Fixture::new();
        let database = fixture.reference("history", &game(None, "e4 e5", "history"));
        let mut intent = fixture.migration(database, None, MigrationChoice::Database);
        intent.destination_name = "games".into();
        let source = game(Some("1"), "d4 d5", "deleted");
        fixture.create("games", &source, WorkspaceFileType::Game);
        let deleted = fixture.list().remove(0).id;
        delete_outside(&fixture, "games");
        fixture.list();
        let migrated = fixture
            .service
            .migrate(
                &fixture.state.pgn_path_authority,
                &fixture.state.workspace_mutation,
                intent,
                &CancellationToken::new(),
            )
            .unwrap();
        assert_ne!(migrated.id, deleted);
        assert_eq!(migrated.name, "games.pgn");
        assert!(stored_record(&fixture, &migrated.id).holds_place());
        assert!(!stored_record(&fixture, &deleted).holds_place());
        fixture.restart();
        assert!(fixture
            .list()
            .iter()
            .any(|current| current.id == migrated.id && current.status == CollectionStatus::Ready));
    }

    /// The original of a migration was renamed in Studio and not listed since, and the migration
    /// makes its PGN at the original's old name. The new collection holds that place.
    #[test]
    fn a_migration_to_the_old_name_of_its_renamed_original_holds_the_place() {
        let fixture = Fixture::new();
        let body = game(None, "d4 d5", "original");
        let source = fixture.create("other", &body, WorkspaceFileType::Game);
        let original = fixture.list().remove(0).id;
        let database = fixture.reference("history", &game(None, "e4 e5", "history"));
        fixture.rename(&source, "renamed").unwrap();
        let mut intent = fixture.migration(database, Some(source), MigrationChoice::Database);
        intent.destination_name = "other".into();
        let migrated = fixture
            .service
            .migrate(
                &fixture.state.pgn_path_authority,
                &fixture.state.workspace_mutation,
                intent,
                &CancellationToken::new(),
            )
            .unwrap();
        assert_ne!(migrated.id, original);
        assert_eq!(migrated.name, "other.pgn");
        assert!(stored_record(&fixture, &migrated.id).holds_place());
        fixture.list();
        assert!(stored_record(&fixture, &migrated.id).holds_place());
        let original = stored_record(&fixture, &original);
        assert!(original.holds_place());
        assert_eq!(original.locator, [OsString::from("renamed.pgn")]);
    }

    /// A place that was given up and is free again is open to a linked file moved there outside
    /// Studio and to a new account collection.
    #[test]
    fn a_free_place_that_was_given_up_takes_other_collections() {
        for new_account in [false, true] {
            let fixture = Fixture::new();
            let body = game(Some("3"), "c4 c5", "third");
            fixture.create("third", &body, WorkspaceFileType::Game);
            let (deleted, renamed) = renamed_onto_a_deleted_source(&fixture, true);
            let listed = fixture.list();
            let third = listed.iter().find(|current| current.name == "third.pgn");
            let third = third.unwrap().id.clone();
            let back = stored_record(&fixture, &renamed).file;
            fixture.rename(&back, "back").unwrap();
            fixture.list();
            assert!(!stored_record(&fixture, &deleted).holds_place());

            let expected = if new_account {
                let file = fixture.create("games", &body, WorkspaceFileType::Game);
                let id = Uuid::new_v4();
                let token = CancellationToken::new();
                let identity = fixture
                    .state
                    .pgn_path_authority
                    .with_mut(|authority| {
                        authority
                            .resolve(file.path_ref(), PathOperation::ReadPgn, &[])?
                            .pgn_snapshot()
                    })
                    .unwrap()
                    .unwrap()
                    .identity
                    .pair();
                let mut guard = fixture.service.lock(&token).unwrap();
                let mut registry = CollectionService::state(&mut guard).unwrap().clone();
                registry.creations.push(CreationIntent {
                    id,
                    workspace: fixture.workspace.clone(),
                    name: "games".into(),
                    account: AccountIdentity {
                        provider: "lichess".into(),
                        account: "player".into(),
                    },
                    identity: Some(identity),
                    folder: None,
                });
                // The file system may give the new file the inode number of the deleted one.
                let gone = registry
                    .records
                    .iter_mut()
                    .find(|record| record.id.to_string() == deleted);
                gone.unwrap().identity = identity;
                fixture.service.save(&mut guard, registry).unwrap();
                id.to_string()
            } else {
                for extension in ["pgn", "info"] {
                    std::fs::rename(
                        fixture.path("third").with_extension(extension),
                        fixture.path("games").with_extension(extension),
                    )
                    .unwrap();
                }
                third
            };
            let after = fixture.list();
            let at_place = after
                .iter()
                .filter(|current| {
                    current.name == "games.pgn" && current.status == CollectionStatus::Ready
                })
                .map(|current| current.id.clone())
                .collect::<Vec<_>>();
            assert_eq!(at_place, [expected]);
            assert!(after
                .iter()
                .any(|current| current.name == "back.pgn" && current.id == renamed));
        }
    }

    /// The new file of an account may get the inode number of a deleted one. A record that still
    /// has its file, also in the trash, refuses a file with the same identity.
    #[test]
    fn only_a_record_that_has_its_file_keeps_its_identity_from_a_new_account_file() {
        for (case, trashed, listed, gone) in [
            ("live", false, false, false),
            ("deleted, folder not listed since", false, false, true),
            ("deleted, folder listed since", false, true, true),
            ("in the trash", true, true, false),
            ("deleted from the trash", true, false, true),
        ] {
            let fixture = Fixture::new();
            let body = game(Some("1"), "e4 e5", "owner");
            let owner = fixture.create("owner", &body, WorkspaceFileType::Game);
            let owner_id = fixture.list().remove(0).id;
            if trashed {
                fixture.trash(&owner);
                fixture.list();
            }
            if gone {
                let trash = fixture
                    .directory
                    .path()
                    .join("library")
                    .join(crate::file_workspace::TRASH_DIRECTORY);
                let place = if trashed {
                    std::fs::read_dir(trash)
                        .unwrap()
                        .map(|bucket| bucket.unwrap().path().join("owner.pgn"))
                        .find(|place| place.is_file())
                        .unwrap()
                } else {
                    fixture.path("owner")
                };
                std::fs::remove_file(place).unwrap();
            }
            if listed {
                fixture.list();
            }
            let file = fixture.create("games", &body, WorkspaceFileType::Game);
            let identity = fixture
                .state
                .pgn_path_authority
                .with_mut(|authority| {
                    authority
                        .resolve(file.path_ref(), PathOperation::ReadPgn, &[])?
                        .pgn_snapshot()
                })
                .unwrap()
                .unwrap()
                .identity
                .pair();
            let mut registry = CollectionService::state(
                &mut fixture.service.lock(&CancellationToken::new()).unwrap(),
            )
            .unwrap()
            .clone();
            let record = registry
                .records
                .iter_mut()
                .find(|record| record.id.to_string() == owner_id);
            record.unwrap().identity = identity;
            let id = Uuid::new_v4();
            registry.creations.push(CreationIntent {
                id,
                workspace: fixture.workspace.clone(),
                name: "games".into(),
                account: AccountIdentity {
                    provider: "lichess".into(),
                    account: "player".into(),
                },
                identity: Some(identity),
                folder: None,
            });
            let found = registry.creation_for_source(
                &fixture.state.pgn_path_authority,
                &fixture.workspace,
                &file,
                &["games.pgn".into()],
                &WorkspaceFileType::Game,
            );
            if gone {
                assert_eq!(
                    found.unwrap().map(|creation| creation.id),
                    Some(id),
                    "{case}"
                );
            } else {
                assert!(matches!(found, Err(Error::Conflict(_))), "{case}");
            }
        }
    }

    /// Selecting a file that stands at the place of a deleted source takes the place over.
    #[tokio::test]
    async fn a_source_selected_at_the_place_of_a_deleted_one_takes_the_place() {
        use tauri::Manager;
        let fixture = Fixture::new();
        let body = game(Some("1"), "e4 e5", "games");
        fixture.create("games", &body, WorkspaceFileType::Game);
        let deleted = fixture.list().remove(0).id;
        fixture.create("other", &body, WorkspaceFileType::Game);
        let listed = fixture.list();
        let other = listed.iter().find(|current| current.id != deleted);
        let other = other.unwrap().id.clone();
        delete_outside(&fixture, "games");
        fixture.list();
        let selected = fixture.create("games", &body, WorkspaceFileType::Other);
        let app = fixture.app();
        let bound = reselect_linked_collection(
            other.clone(),
            fixture.workspace.clone(),
            selected,
            app.state::<AppState>(),
        )
        .await
        .unwrap();
        assert_eq!(bound.id, other);
        assert!(stored_record(&fixture, &other).holds_place());
        assert!(!stored_record(&fixture, &deleted).holds_place());
    }

    /// A linked file moved outside Studio onto another linked file's name: the record still
    /// named like the file keeps it, also after a restart.
    #[test]
    fn outside_move_onto_another_linked_file_keeps_the_record_of_that_name() {
        let mut fixture = Fixture::new();
        fixture.create(
            "first",
            &game(Some("1"), "e4 e5", "first"),
            WorkspaceFileType::Game,
        );
        fixture.create(
            "second",
            &game(Some("2"), "d4 d5", "second"),
            WorkspaceFileType::Game,
        );
        let before = fixture.list();
        assert_eq!(before.len(), 2);
        let second = before
            .iter()
            .find(|current| current.name == "second.pgn")
            .unwrap()
            .id
            .clone();
        let library = fixture.directory.path().join("library");
        for extension in ["pgn", "info"] {
            std::fs::rename(
                library.join(format!("first.{extension}")),
                library.join(format!("second.{extension}")),
            )
            .unwrap();
        }
        let named = |collections: &[CollectionDescriptor]| {
            collections
                .iter()
                .filter(|current| current.name == "second.pgn")
                .map(|current| current.id.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(named(&fixture.list()), vec![second.clone()]);
        fixture.restart();
        assert_eq!(named(&fixture.list()), vec![second]);
    }

    /// Outside renames that reuse another linked file's name are matched over the whole listing,
    /// whatever order it lists the files in: a swap and a chain of renames keep every collection
    /// with its file, and a later rename follows the record the move left in place. Every state
    /// survives a restart.
    #[test]
    fn outside_swaps_and_chained_renames_keep_every_collection() {
        let mut fixture = Fixture::new();
        for (name, id) in [
            ("a", "1"),
            ("b", "2"),
            ("x", "3"),
            ("y", "4"),
            ("p", "5"),
            ("q", "6"),
        ] {
            fixture.create(
                name,
                &game(Some(id), "e4 e5", name),
                WorkspaceFileType::Game,
            );
        }
        let ids = |fixture: &Fixture| {
            fixture
                .list()
                .into_iter()
                .map(|current| (current.name, current.id))
                .collect::<std::collections::BTreeMap<_, _>>()
        };
        let before = ids(&fixture);
        assert_eq!(before.len(), 6);
        let library = fixture.directory.path().join("library");
        let mv = |from: &str, to: &str| {
            for extension in ["pgn", "info"] {
                std::fs::rename(
                    library.join(format!("{from}.{extension}")),
                    library.join(format!("{to}.{extension}")),
                )
                .unwrap();
            }
        };
        mv("a", "swap");
        mv("b", "a");
        mv("swap", "b");
        mv("y", "z");
        mv("x", "y");
        // `p` moved onto `q`: the record named `q` keeps the file, the record of `p` is missing.
        mv("p", "q");
        let after = ids(&fixture);
        assert_eq!(after["a.pgn"], before["b.pgn"], "swap lost b's collection");
        assert_eq!(after["b.pgn"], before["a.pgn"], "swap lost a's collection");
        assert_eq!(after["y.pgn"], before["x.pgn"], "chain lost x's collection");
        assert_eq!(after["z.pgn"], before["y.pgn"], "chain lost y's collection");
        assert_eq!(after["q.pgn"], before["q.pgn"]);
        assert_eq!(
            after["p.pgn"], before["p.pgn"],
            "the moved file's record left its name"
        );
        assert_eq!(after.len(), 6, "a rename left an extra record: {after:?}");
        fixture.restart();
        assert_eq!(ids(&fixture), after);
        mv("q", "r");
        let renamed = ids(&fixture);
        assert_eq!(
            renamed["r.pgn"], before["q.pgn"],
            "the rename did not follow the record the move left in place"
        );
        fixture.restart();
        assert_eq!(ids(&fixture), renamed);
    }

    /// A chain that moves one linked file onto another's name and the next onto the first's
    /// drops both renames (the second only once the first is dropped), so every name keeps its
    /// record; and a file renamed outside Studio, then moved onto another linked file, leaves
    /// that file's record as the only one a later rename follows.
    #[test]
    fn outside_chains_onto_linked_names_keep_one_record_per_name() {
        let mut fixture = Fixture::new();
        for (name, id) in [("a", "1"), ("b", "2"), ("c", "3"), ("p0", "4"), ("q", "5")] {
            fixture.create(
                name,
                &game(Some(id), "e4 e5", name),
                WorkspaceFileType::Game,
            );
        }
        let ids = |fixture: &Fixture| {
            fixture
                .list()
                .into_iter()
                .map(|current| (current.name, current.id))
                .collect::<std::collections::BTreeMap<_, _>>()
        };
        let before = ids(&fixture);
        let library = fixture.directory.path().join("library");
        let mv = |from: &str, to: &str| {
            for extension in ["pgn", "info"] {
                std::fs::rename(
                    library.join(format!("{from}.{extension}")),
                    library.join(format!("{to}.{extension}")),
                )
                .unwrap();
            }
        };
        mv("b", "c");
        mv("a", "b");
        mv("p0", "p");
        let after = ids(&fixture);
        assert_eq!(after["b.pgn"], before["b.pgn"]);
        assert_eq!(after["c.pgn"], before["c.pgn"]);
        assert_eq!(
            after["a.pgn"], before["a.pgn"],
            "a's record is kept, missing"
        );
        assert_eq!(after["p.pgn"], before["p0.pgn"]);
        assert_eq!(after.len(), 5, "a rename left an extra record: {after:?}");
        fixture.restart();
        assert_eq!(ids(&fixture), after);
        mv("p", "q");
        let moved = ids(&fixture);
        assert_eq!(moved["q.pgn"], before["q.pgn"]);
        fixture.restart();
        mv("q", "r");
        let renamed = ids(&fixture);
        assert_eq!(
            renamed["r.pgn"], before["q.pgn"],
            "the rename did not follow the record the move left in place"
        );
        assert_eq!(
            renamed.len(),
            5,
            "a rename left an extra record: {renamed:?}"
        );
        fixture.restart();
        assert_eq!(ids(&fixture), renamed);
        // p0's record gave its key to q's record. Moving r (q's file) to p0's record's name and
        // refreshing that record binds it to r's file and takes the key back from q's record, so
        // a later outside rename has exactly one record to follow.
        mv("r", "p");
        fixture
            .service
            .refresh(
                &fixture.state.pgn_path_authority,
                Uuid::parse_str(&before["p0.pgn"]).unwrap(),
                &CancellationToken::new(),
            )
            .unwrap();
        mv("p", "p2");
        let relinked = ids(&fixture);
        assert_eq!(
            relinked["p2.pgn"], before["p0.pgn"],
            "a record bound again did not follow its new file's rename"
        );
        assert_eq!(
            relinked.len(),
            5,
            "a rename left an extra record: {relinked:?}"
        );
    }

    #[test]
    fn get_db_info_titles_a_linked_database_by_its_source_file_current_name() {
        let fixture = Fixture::new();
        let file = fixture.create(
            "lichess-player",
            &game(Some("123"), "e4 e5", "first"),
            WorkspaceFileType::Game,
        );
        let database = fixture.list().pop().unwrap().database.unwrap();
        let title = |database: &DatabaseHandle| {
            let metadata = crate::db::get_db_info_blocking(
                &fixture.state.pgn_path_authority,
                &fixture.state.database_repository,
                database.clone(),
            )
            .unwrap();
            let crate::db::DatabaseInfoResult::Ready(info) = metadata.info else {
                panic!("database metadata must be ready");
            };
            info.title
        };
        assert_eq!(title(&database), "lichess-player");
        crate::file_workspace::rename_workspace_file_blocking(
            fixture.workspace.clone(),
            file,
            "Player (Lichess)".into(),
            WorkspaceMetadata {
                file_type: WorkspaceFileType::Game,
                tags: vec![],
            },
            &fixture.state.pgn_path_authority,
            &fixture.state.workspace_mutation,
            &CancellationToken::new(),
        )
        .unwrap();
        let renamed = fixture.list().pop().unwrap();
        assert_eq!(renamed.name, "Player (Lichess).pgn");
        assert_eq!(
            title(renamed.database.as_ref().unwrap()),
            "Player (Lichess)",
            "the title stored when the index was built outlived a rename"
        );

        // A database that is not a linked collection keeps the title stored in it, also while
        // linked collections exist.
        let independent = fixture.reference("independent", &game(None, "c4 c5", "database"));
        crate::db::edit_db_info_blocking(
            &fixture.state.pgn_path_authority,
            &fixture.state.database_repository,
            &fixture.state.search_cache,
            independent.clone(),
            Some("Stored title".into()),
            None,
            &CancellationToken::new(),
        )
        .unwrap();
        assert_eq!(title(&independent), "Stored title");
    }

    #[test]
    fn get_db_info_maps_busy_from_linked_refresh_to_busy_status() {
        let fixture = Fixture::new();
        let first = game(Some("123"), "e4 e5", "first");
        fixture.create("source", &first, WorkspaceFileType::Game);
        let database = fixture.list().pop().unwrap().database.unwrap();
        std::fs::write(
            fixture.path("source"),
            format!("{first}{}", game(Some("456"), "d4 d5", "second")),
        )
        .unwrap();
        *fixture.service.rebuild_hook.lock().unwrap() = Some(Arc::new(|| {
            Err(Error::Shared(Arc::new(Error::from(
                diesel::result::Error::DatabaseError(
                    diesel::result::DatabaseErrorKind::Unknown,
                    Box::new("database is locked".to_string()),
                ),
            ))))
        }));
        let metadata = crate::db::get_db_info_blocking(
            &fixture.state.pgn_path_authority,
            &fixture.state.database_repository,
            database,
        )
        .unwrap();
        assert!(matches!(
            metadata.info,
            crate::db::DatabaseInfoResult::Busy { .. }
        ));
    }

    #[test]
    fn metadata_checks_never_rebuild_and_a_lost_disposable_cache_keeps_its_capability() {
        let mut fixture = Fixture::new();
        let original = game(Some("123"), "e4 e5", "original");
        fixture.create("source", &original, WorkspaceFileType::Game);
        let collection = fixture.list().pop().unwrap();
        let database = collection.database.clone().unwrap();
        let old_query: GameQuery = serde_json::from_value(serde_json::json!({"position":{"fen":"rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1","type_":"exact"}})).unwrap();
        assert_eq!(
            super::super::search::run_position_search(
                fixture.app().handle(),
                &database,
                old_query,
                "before-cache-loss"
            )
            .unwrap()
            .1
            .len(),
            1
        );
        let changed = game(Some("456"), "d4 d5", "external");
        std::fs::write(fixture.path("source"), &changed).unwrap();
        *fixture.service.rebuild_hook.lock().unwrap() = Some(Arc::new(|| {
            Err(Error::Conflict("index storage refused".into()))
        }));
        let metadata = fixture
            .service
            .metadata_for_database(
                &fixture.state.pgn_path_authority,
                &database,
                &CancellationToken::new(),
            )
            .unwrap()
            .unwrap();
        assert!(matches!(metadata.status, CollectionStatus::Stale));
        assert_ne!(metadata.generation, collection.generation);
        assert!(get_games_blocking(
            &fixture.state.pgn_path_authority,
            &fixture.state.database_repository,
            database.clone(),
            GameQuery::new(),
            &CancellationToken::new()
        )
        .is_err());
        fixture.restart();
        let path = fixture
            .directory
            .path()
            .join("app/collections")
            .join(format!("{}.db3", collection.id));
        for suffix in ["", "-wal", "-shm"] {
            let path = PathBuf::from(format!("{}{suffix}", path.display()));
            if path.exists() {
                std::fs::remove_file(path).unwrap();
            }
        }
        let rows = get_games_blocking(
            &fixture.state.pgn_path_authority,
            &fixture.state.database_repository,
            database.clone(),
            GameQuery::new(),
            &CancellationToken::new(),
        )
        .unwrap();
        assert_eq!(rows.data.len(), 1);
        assert!(rows.data[0].moves.contains("d4"));
        let current = fixture.list().pop().unwrap();
        assert_eq!(current.database, Some(database.clone()));
        assert_eq!(current.id, collection.id);
        let query: GameQuery = serde_json::from_value(serde_json::json!({"position":{"fen":"rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq d3 0 1","type_":"exact"}})).unwrap();
        let searched = super::super::search::run_position_search(
            fixture.app().handle(),
            &database,
            query,
            "after-cache-loss",
        )
        .unwrap();
        assert_eq!(searched.1.len(), 1);
        assert_eq!(searched.0[0].move_, "d5");
        assert_eq!(
            searched.1[0].linked.as_ref().unwrap().generation,
            current.generation
        );
        assert!(
            matches!(
                fixture.service.resolve_game(
                    &fixture.state.pgn_path_authority,
                    &database,
                    rows.data[0].id,
                    None,
                    &CancellationToken::new()
                ),
                Err(Error::StaleGame)
            ),
            "a cache row without its admitted generation was opened"
        );
        assert_eq!(
            std::fs::read(fixture.path("source")).unwrap(),
            changed.as_bytes()
        );
    }

    #[tokio::test]
    async fn a_failed_migration_can_be_declined_without_overwriting_its_recovery_artifacts() {
        use tauri::Manager;
        let mut fixture = Fixture::new();
        let original = game(Some("456"), "d4 d5", "original file edits");
        let source = fixture.create("selected", &original, WorkspaceFileType::Other);
        let database =
            fixture.reference("legacy", &game(Some("123"), "e4 e5", "original database"));
        let request = Uuid::new_v4();
        let occupied = fixture
            .service
            .root
            .path()
            .join(format!("{request}-original.db3"));
        std::fs::write(&occupied, b"an existing recovery artifact must survive").unwrap();
        let app = fixture.app();
        assert!(migrate_linked_collection(
            request.to_string(),
            fixture.workspace.clone(),
            database.clone(),
            Some(source.clone()),
            MigrationChoice::Database,
            None,
            "history".into(),
            app.state::<AppState>()
        )
        .await
        .is_err());
        assert!(migrate_linked_collection(
            request.to_string(),
            fixture.workspace.clone(),
            database.clone(),
            Some(source.clone()),
            MigrationChoice::Decline,
            None,
            "history".into(),
            app.state::<AppState>()
        )
        .await
        .unwrap()
        .is_none());
        let rows = get_games_blocking(
            &fixture.state.pgn_path_authority,
            &fixture.state.database_repository,
            database.clone(),
            GameQuery::new(),
            &CancellationToken::new(),
        )
        .unwrap();
        write_db_game(
            database.clone(),
            rows.data[0].id,
            game(Some("123"), "c4 c5", "database remains editable"),
            rows.data[0].stamp.clone().unwrap(),
            app.state::<AppState>(),
        )
        .await
        .unwrap();
        drop(app);
        fixture.restart();
        assert!(fixture.list().is_empty());
        let app = fixture.app();
        let linked = migrate_linked_collection(
            Uuid::new_v4().to_string(),
            fixture.workspace.clone(),
            database,
            Some(source),
            MigrationChoice::Database,
            None,
            "history".into(),
            app.state::<AppState>(),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(fixture.rows(&linked).len(), 1);
        assert!(fixture.rows(&linked)[0].moves.contains("c4"));
        assert_eq!(
            std::fs::read(fixture.path("selected")).unwrap(),
            original.as_bytes()
        );
        assert_eq!(
            std::fs::read(occupied).unwrap(),
            b"an existing recovery artifact must survive"
        );
    }

    #[tokio::test]
    async fn concurrent_migration_commands_publish_one_collection_and_one_new_source() {
        use tauri::Manager;
        let fixture = Fixture::new();
        let database =
            fixture.reference("legacy", &game(Some("123"), "e4 e5", "accumulated history"));
        std::fs::remove_file(fixture.path("import-legacy")).unwrap();
        let app = fixture.app();
        let (first, second) = tokio::join!(
            migrate_linked_collection(
                Uuid::new_v4().to_string(),
                fixture.workspace.clone(),
                database.clone(),
                None,
                MigrationChoice::Database,
                None,
                "history".into(),
                app.state::<AppState>()
            ),
            migrate_linked_collection(
                Uuid::new_v4().to_string(),
                fixture.workspace.clone(),
                database,
                None,
                MigrationChoice::Database,
                None,
                "history".into(),
                app.state::<AppState>()
            )
        );
        assert_eq!(first.unwrap().unwrap().id, second.unwrap().unwrap().id);
        assert_eq!(fixture.list().len(), 1);
        assert_eq!(
            std::fs::read_dir(fixture.directory.path().join("library"))
                .unwrap()
                .filter(|entry| entry
                    .as_ref()
                    .unwrap()
                    .path()
                    .extension()
                    .is_some_and(|extension| extension == "pgn"))
                .count(),
            1
        );
    }

    #[tokio::test]
    async fn incomplete_legacy_identity_stays_searchable_and_never_blocks_account_append() {
        let fixture = Fixture::new();
        let original =
            game(Some("123"), "e4 e5", "legacy history").replace("[UTCTime \"12:00:00\"]\n", "");
        let database = fixture.reference("legacy-identity", &original);
        std::fs::remove_file(fixture.path("import-legacy-identity")).unwrap();
        let collection = fixture.link(database);
        assert!(matches!(collection.status, CollectionStatus::Ready), "valid legacy games became unsearchable because account identity fields were incomplete");
        assert_eq!(fixture.rows(&collection).len(), 1);
        let before = std::fs::read(fixture.path("migrated")).unwrap();
        let body = game(Some("123"), "e4 e5", "new provider body");
        let input = fixture.create("incoming", &body, WorkspaceFileType::Other);
        // The stored copy names neither start time nor provider ID, so nothing says that the
        // download is the same game: both are kept, and the account's downloads go on.
        let outcome = Arc::clone(&fixture.service)
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                Uuid::parse_str(&collection.id).unwrap(),
                input,
                CancellationToken::new(),
            )
            .await
            .unwrap();
        assert_eq!(outcome.appended, 1);
        assert!(std::fs::read(fixture.path("migrated"))
            .unwrap()
            .starts_with(&before));
        assert_eq!(
            std::fs::read(fixture.path("incoming")).unwrap(),
            body.as_bytes()
        );
    }

    #[test]
    fn native_relative_locator_preserves_non_unicode_filename_bytes_across_restart() {
        use std::os::unix::ffi::OsStringExt;
        let mut fixture = Fixture::new();
        let body = game(None, "e4 e5", "untouched");
        let filename = OsString::from_vec(b"games-\xff.pgn".to_vec());
        let path = fixture.directory.path().join("library").join(&filename);
        let creation = std::fs::write(&path, &body);
        #[cfg(target_os = "macos")]
        if creation
            .as_ref()
            .is_err_and(|error| error.raw_os_error() == Some(libc::EILSEQ))
        {
            return;
        }
        creation.unwrap();
        let file = FileWorkspaceHandle::new(
            fixture
                .state
                .pgn_path_authority
                .with_mut(|authority| {
                    authority.get_or_create_persistent_file(
                        &path,
                        "Native source",
                        vec![PathOperation::ReadPgn, PathOperation::WritePgn],
                    )
                })
                .unwrap()
                .unwrap()
                .id,
        );
        let snapshot = fixture
            .state
            .pgn_path_authority
            .with_mut(|authority| {
                authority
                    .resolve(file.path_ref(), PathOperation::ReadPgn, &[])?
                    .pgn_snapshot()
            })
            .unwrap()
            .unwrap();
        let id = Uuid::new_v4();
        let mut record = Record {
            id,
            workspace: fixture.workspace.clone(),
            locator: vec![filename.clone()],
            trash_locator: vec![],
            file,
            source_key: None,
            key_released: false,
            place_released: false,
            identity: snapshot.identity.pair(),
            source_epoch: 0,
            purpose: WorkspaceFileType::Game,
            account: None,
            database: None,
            retired_database: None,
            pending: None,
            coverage_cursor_ms: None,
            coverage_cursor_current: false,
            coverage_cursor_clocks: false,
        };
        fixture
            .service
            .ensure_cache(&fixture.state.pgn_path_authority, &mut record)
            .unwrap();
        let mut guard = fixture.service.lock(&CancellationToken::new()).unwrap();
        let mut registry = CollectionService::state(&mut guard).unwrap().clone();
        registry.records.push(record.clone());
        fixture.service.save(&mut guard, registry).unwrap();
        drop(guard);
        fixture
            .service
            .refresh(
                &fixture.state.pgn_path_authority,
                id,
                &CancellationToken::new(),
            )
            .unwrap();
        fixture.restart();
        let restored = fixture
            .service
            .record(id, &CancellationToken::new())
            .unwrap();
        assert_eq!(restored.locator, vec![filename]);
        assert_eq!(
            fixture
                .rows(
                    &fixture
                        .service
                        .describe(
                            &fixture.state.pgn_path_authority,
                            &restored,
                            &CancellationToken::new()
                        )
                        .unwrap()
                )
                .len(),
            1
        );
        assert_eq!(std::fs::read(path).unwrap(), body.as_bytes());
    }

    #[test]
    fn three_hundred_megabyte_collection_rebuild_streams_bounded_game_bodies() {
        let fixture = Fixture::new();
        fixture.create("large", "", WorkspaceFileType::Game);
        let block = format!("{}\n", "x".repeat(1023)).repeat(1024);
        let body = game(None, "e4 e5", &block);
        let mut file = std::io::BufWriter::new(
            File::options()
                .write(true)
                .open(fixture.path("large"))
                .unwrap(),
        );
        for _ in 0..300 {
            file.write_all(body.as_bytes()).unwrap();
        }
        file.flush().unwrap();
        drop(file);
        assert!(std::fs::metadata(fixture.path("large")).unwrap().len() >= 300 * 1024 * 1024);
        let (collections, peak) = super::super::allocation_probe::measure(|| fixture.list());
        assert!(
            peak < 64 * 1024 * 1024,
            "collection rebuild retained {peak} Rust heap bytes"
        );
        assert_eq!(fixture.rows(&collections[0]).len(), 300);
        println!("linked_collections 300 MB rebuild peak synchronous Rust heap: {peak} bytes, excluding SQLite allocations and mmap pages");
    }

    #[tokio::test]
    async fn verification_artifacts_use_real_migration_append_export_and_restore() {
        use tauri::Manager;
        let fixture = Fixture::new();
        let original = game(Some("123"), "e4 (1. d4 d5) $1 e5", "original note");
        let source = fixture.create("source", &original, WorkspaceFileType::Other);
        let database = fixture.reference(
            "original-reference",
            &game(Some("789"), "c4 c5", "database version"),
        );
        let intent = fixture.migration(database, Some(source), MigrationChoice::Pgn);
        let collection = fixture
            .service
            .migrate(
                &fixture.state.pgn_path_authority,
                &fixture.state.workspace_mutation,
                intent,
                &CancellationToken::new(),
            )
            .unwrap();
        let batch = fixture.create(
            "incoming",
            &format!(
                "{}{}",
                game(Some("123"), "e4 e5", "download"),
                game(Some("456"), "d4 d5", "new game")
            ),
            WorkspaceFileType::Other,
        );
        let outcome = Arc::clone(&fixture.service)
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                Uuid::parse_str(&collection.id).unwrap(),
                batch,
                CancellationToken::new(),
            )
            .await
            .unwrap();
        assert_eq!(outcome.appended, 1);
        assert!(outcome.index_ready);
        let current = fixture.list().pop().unwrap();
        edit_linked_collection(
            current.id,
            current.generation,
            CollectionEdit::RenamePlayer {
                from: "Player".into(),
                to: "Edited Player".into(),
            },
            fixture.app().state::<AppState>(),
        )
        .await
        .unwrap();
        let exported = fixture.create("exported", "", WorkspaceFileType::Other);
        export_to_pgn_blocking(
            &fixture.state.pgn_path_authority,
            &fixture.state.database_repository,
            collection.database.clone().unwrap(),
            exported,
            None,
            &CancellationToken::new(),
        )
        .unwrap();
        let restored_path = fixture.directory.path().join("restored.db3");
        File::create(&restored_path).unwrap();
        let restored = DatabaseHandle::new(
            fixture
                .state
                .pgn_path_authority
                .with_mut(|authority| {
                    authority.get_or_create_persistent_file(
                        &restored_path,
                        "restored",
                        vec![
                            PathOperation::DatabaseCreate,
                            PathOperation::DatabaseRead,
                            PathOperation::DatabaseExport,
                        ],
                    )
                })
                .unwrap()
                .unwrap()
                .id,
        );
        fixture
            .service
            .restore_archive(
                &fixture.state.pgn_path_authority,
                Uuid::parse_str(&collection.id).unwrap(),
                &restored,
                &CancellationToken::new(),
            )
            .unwrap();
        let archive_export = fixture.create("restored-export", "", WorkspaceFileType::Other);
        export_to_pgn_blocking(
            &fixture.state.pgn_path_authority,
            &fixture.state.database_repository,
            restored,
            archive_export,
            None,
            &CancellationToken::new(),
        )
        .unwrap();
        assert_eq!(
            std::fs::read(fixture.path("source")).unwrap(),
            std::fs::read(fixture.path("exported")).unwrap()
        );
        assert_eq!(fixture.rows(&fixture.list().pop().unwrap()).len(), 2);
        if std::env::var_os("CHESSFABLE_LINKED_ARTIFACTS").is_some() {
            let query: GameQuery = serde_json::from_value(serde_json::json!({"position":{"fen":"rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq d3 0 1","type_":"exact"}})).unwrap();
            let search = super::super::search::run_position_search(
                fixture.app().handle(),
                collection.database.as_ref().unwrap(),
                query,
                "artifact-search",
            )
            .unwrap();
            let search_path = fixture.directory.path().join("search.json");
            std::fs::write(&search_path, serde_json::to_vec(&search).unwrap()).unwrap();
            let artifacts = serde_json::json!({"source":fixture.path("source"),"exported":fixture.path("exported"),"archived":fixture.path("restored-export"),"cache":fixture.service.root.path().join(format!("{}.db3",collection.id)),"search":search_path});
            println!("linked-collection-artifacts {artifacts}");
            let retained = fixture.directory.keep();
            println!(
                "linked-collection-artifact-directory {}",
                retained.display()
            );
        }
    }

    #[tokio::test]
    async fn interrupted_library_append_recognizes_published_bytes_after_restart_without_provider_ids(
    ) {
        let mut fixture = Fixture::new();
        let original = game(None, "e4 e5", "user data");
        fixture.create("source", &original, WorkspaceFileType::Game);
        let collection = fixture.list().pop().unwrap();
        let id = Uuid::parse_str(&collection.id).unwrap();
        let incoming = fixture.create(
            "incoming",
            &game(None, "d4 d5", "new occurrence"),
            WorkspaceFileType::Other,
        );
        *fixture.service.rebuild_hook.lock().unwrap() = Some(Arc::new(|| {
            Err(Error::ResourceLimit(
                "index storage unavailable after publication".into(),
            ))
        }));
        let outcome = Arc::clone(&fixture.service)
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                id,
                incoming,
                CancellationToken::new(),
            )
            .await
            .unwrap();
        assert!(
            outcome.committed && !outcome.index_ready && !outcome.durability_confirmed,
            "a post-publication failure was reported as no append"
        );
        let bytes = std::fs::read(fixture.path("source")).unwrap();
        assert_eq!(
            String::from_utf8_lossy(&bytes).matches("[Event ").count(),
            2
        );
        fixture.restart();
        let pending = fixture
            .service
            .pending_source(
                &fixture.state.pgn_path_authority,
                id,
                &CancellationToken::new(),
            )
            .unwrap()
            .unwrap();
        let outcome = Arc::clone(&fixture.service)
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                id,
                pending,
                CancellationToken::new(),
            )
            .await
            .unwrap();
        assert!(outcome.committed && outcome.index_ready);
        assert_eq!(
            outcome.appended, 0,
            "uncertain non-provider batch was appended twice"
        );
        assert_eq!(std::fs::read(fixture.path("source")).unwrap(), bytes);
        assert_eq!(fixture.rows(&fixture.list().pop().unwrap()).len(), 2);
        assert!(fixture
            .service
            .pending_source(
                &fixture.state.pgn_path_authority,
                id,
                &CancellationToken::new()
            )
            .unwrap()
            .is_none());
    }

    #[tokio::test]
    async fn append_cancellation_and_external_commit_race_preserve_input_and_retry_from_current_source(
    ) {
        use std::time::Duration;
        let fixture = Fixture::new();
        let original = game(Some("123"), "e4 e5", "original");
        fixture.create("source", &original, WorkspaceFileType::Game);
        let collection = fixture.list().pop().unwrap();
        let id = Uuid::parse_str(&collection.id).unwrap();
        fixture.account(&collection.id, "chesscom");
        let incoming = fixture.create(
            "incoming",
            &game(Some("456"), "d4 d5", "new"),
            WorkspaceFileType::Other,
        );
        let cancelled = CancellationToken::new();
        cancelled.cancel();
        assert!(matches!(
            Arc::clone(&fixture.service)
                .append_batch(
                    fixture.state.pgn_path_authority.clone(),
                    id,
                    incoming.clone(),
                    cancelled
                )
                .await,
            Err(Error::Cancellation)
        ));
        assert_eq!(
            std::fs::read(fixture.path("source")).unwrap(),
            original.as_bytes()
        );
        let (hook, entered, release) = pgn::BoundedHook::new();
        fixture
            .state
            .pgn_repository
            .set_edit_worker_hook(Some(hook))
            .unwrap();
        let task = tokio::spawn(Arc::clone(&fixture.service).append_batch(
            fixture.state.pgn_path_authority.clone(),
            id,
            incoming,
            CancellationToken::new(),
        ));
        tokio::time::timeout(Duration::from_secs(10), entered)
            .await
            .unwrap()
            .unwrap();
        let different = fixture.create(
            "concurrent-input",
            &game(Some("999"), "Nf3 Nf6", "a different Library input"),
            WorkspaceFileType::Other,
        );
        assert!(
            matches!(
                Arc::clone(&fixture.service)
                    .append_batch(
                        fixture.state.pgn_path_authority.clone(),
                        id,
                        different,
                        CancellationToken::new()
                    )
                    .await,
                Err(Error::Conflict(_))
            ),
            "a concurrent append silently adopted the first caller's batch"
        );
        assert!(std::fs::read_to_string(fixture.path("concurrent-input"))
            .unwrap()
            .contains("/999\""));
        let external = game(Some("789"), "c4 c5", "external user rewrite");
        std::fs::write(fixture.path("source"), &external).unwrap();
        release.send(()).unwrap();
        assert!(
            task.await.unwrap().is_err(),
            "an append overwrote a source changed after preparation"
        );
        assert_eq!(
            std::fs::read(fixture.path("source")).unwrap(),
            external.as_bytes()
        );
        let batch = fixture
            .service
            .pending_source(
                &fixture.state.pgn_path_authority,
                id,
                &CancellationToken::new(),
            )
            .unwrap()
            .unwrap();
        let retry = Arc::clone(&fixture.service)
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                id,
                batch,
                CancellationToken::new(),
            )
            .await
            .unwrap();
        assert_eq!(retry.appended, 1);
        assert!(std::fs::read(fixture.path("source"))
            .unwrap()
            .starts_with(external.as_bytes()));
    }

    #[tokio::test]
    async fn a_completed_append_retries_cleanup_after_its_owned_batch_has_already_been_removed() {
        let fixture = Fixture::new();
        fixture.create(
            "source",
            &game(None, "e4 e5", "original"),
            WorkspaceFileType::Game,
        );
        let collection = fixture.list().pop().unwrap();
        let id = Uuid::parse_str(&collection.id).unwrap();
        let input = fixture.create(
            "incoming",
            &game(None, "d4 d5", "new"),
            WorkspaceFileType::Other,
        );
        *fixture.service.rebuild_hook.lock().unwrap() = Some(Arc::new(|| {
            Err(Error::ResourceLimit("index completion refused".into()))
        }));
        let outcome = Arc::clone(&fixture.service)
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                id,
                input.clone(),
                CancellationToken::new(),
            )
            .await
            .unwrap();
        assert!(outcome.committed && !outcome.index_ready);
        let before = std::fs::read(fixture.path("source")).unwrap();
        *fixture.service.rebuild_hook.lock().unwrap() = None;
        fixture
            .service
            .refresh(
                &fixture.state.pgn_path_authority,
                id,
                &CancellationToken::new(),
            )
            .unwrap();
        let pending = fixture
            .service
            .record(id, &CancellationToken::new())
            .unwrap()
            .pending
            .unwrap();
        let leaf = fixture
            .service
            .root
            .path()
            .join(format!("{}-batch.pgn", pending.id));
        let fault = fs::scoped_test_removal_injector(Arc::new(fs::RemovalFault(
            fs::RemovalFaultPoint::ParentSync,
        )));
        assert!(fixture
            .service
            .finish_pending(
                &fixture.state.pgn_path_authority,
                id,
                pending,
                &CancellationToken::new()
            )
            .is_err());
        drop(fault);
        assert!(!leaf.exists());
        let retried = Arc::clone(&fixture.service)
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                id,
                input,
                CancellationToken::new(),
            )
            .await
            .unwrap();
        assert!(retried.committed && retried.index_ready);
        assert_eq!(
            retried.appended, 0,
            "cleanup retry appended an already committed non-provider batch"
        );
        assert_eq!(std::fs::read(fixture.path("source")).unwrap(), before);
        assert!(fixture
            .service
            .record(id, &CancellationToken::new())
            .unwrap()
            .pending
            .is_none());
    }

    #[tokio::test]
    async fn library_pending_input_remains_recoverable_after_the_original_input_changes_and_restart(
    ) {
        let mut fixture = Fixture::new();
        fixture.create(
            "source",
            &game(None, "e4 e5", "original"),
            WorkspaceFileType::Game,
        );
        let collection = fixture.list().pop().unwrap();
        let id = Uuid::parse_str(&collection.id).unwrap();
        let old_body = game(None, "d4 d5", "preserved old input");
        let input = fixture.create("incoming", &old_body, WorkspaceFileType::Other);
        fixture
            .service
            .stage_batch(
                &fixture.state.pgn_path_authority,
                id,
                input.clone(),
                &CancellationToken::new(),
            )
            .unwrap();
        let new_body = game(None, "c4 c5", "newly selected input");
        std::fs::write(fixture.path("incoming"), &new_body).unwrap();
        assert!(matches!(
            Arc::clone(&fixture.service)
                .append_batch(
                    fixture.state.pgn_path_authority.clone(),
                    id,
                    input.clone(),
                    CancellationToken::new()
                )
                .await,
            Err(Error::Conflict(_))
        ));
        fixture.restart();
        let current = fixture.list().pop().unwrap();
        let owned = current.pending_batch.unwrap();
        assert_ne!(owned, input);
        let grant_is_recorded = || {
            let registry: serde_json::Value = serde_json::from_reader(
                File::open(fixture.directory.path().join("authority.json")).unwrap(),
            )
            .unwrap();
            registry["entries"]
                .as_array()
                .unwrap()
                .iter()
                .any(|entry| entry["id"]["id"] == owned.path_ref().id)
        };
        assert!(
            grant_is_recorded(),
            "pending batch has no durable read grant"
        );
        assert!(fixture
            .state
            .pgn_path_authority
            .with_mut(|authority| authority.display_name(owned.path_ref()))
            .unwrap()
            .is_ok());
        let result = Arc::clone(&fixture.service)
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                id,
                owned.clone(),
                CancellationToken::new(),
            )
            .await
            .unwrap();
        assert_eq!(result.appended, 1);
        assert!(
            !grant_is_recorded(),
            "completed batch retained its durable authority grant"
        );
        assert!(
            fixture
                .state
                .pgn_path_authority
                .with_mut(|authority| authority.display_name(owned.path_ref()))
                .unwrap()
                .is_err(),
            "completed batch retained its transient authority grant"
        );
        let source = std::fs::read_to_string(fixture.path("source")).unwrap();
        assert!(source.contains("1. d4 d5") && !source.contains("1. c4 c5"));
        assert_eq!(
            std::fs::read(fixture.path("incoming")).unwrap(),
            new_body.as_bytes()
        );
        let result = Arc::clone(&fixture.service)
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                id,
                input,
                CancellationToken::new(),
            )
            .await
            .unwrap();
        assert_eq!(result.appended, 1);
        assert_eq!(fixture.rows(&fixture.list().pop().unwrap()).len(), 3);
    }

    #[tokio::test]
    async fn purpose_retirement_and_library_trash_restore_keep_the_source_and_collection_identity()
    {
        use tauri::Manager;
        let fixture = Fixture::new();
        let body = game(None, "e4 e5", "custom data");
        let file = fixture.create("source", &body, WorkspaceFileType::Game);
        let collection = fixture.list().pop().unwrap();
        let app = fixture.app();
        let id = Uuid::parse_str(&collection.id).unwrap();
        crate::file_workspace::write_workspace_file_metadata(
            fixture.workspace.clone(),
            file.clone(),
            WorkspaceMetadata {
                file_type: WorkspaceFileType::Other,
                tags: vec!["kept".into()],
            },
            app.state::<AppState>(),
        )
        .await
        .unwrap();
        let retired = fixture
            .service
            .metadata_for_database(
                &fixture.state.pgn_path_authority,
                collection.database.as_ref().unwrap(),
                &CancellationToken::new(),
            )
            .unwrap()
            .unwrap();
        assert!(matches!(retired.status, CollectionStatus::Retired));
        assert!(resolve_database(
            &fixture.state.pgn_path_authority,
            collection.database.as_ref().unwrap(),
            PathOperation::DatabaseRead
        )
        .is_err());
        assert_eq!(
            std::fs::read(fixture.path("source")).unwrap(),
            body.as_bytes()
        );
        crate::file_workspace::write_workspace_file_metadata(
            fixture.workspace.clone(),
            file.clone(),
            WorkspaceMetadata {
                file_type: WorkspaceFileType::Game,
                tags: vec!["kept".into()],
            },
            app.state::<AppState>(),
        )
        .await
        .unwrap();
        assert_eq!(fixture.list()[0].id, collection.id);
        let trash_item = crate::file_workspace::trash_workspace_entry(
            fixture.workspace.clone(),
            file.clone(),
            app.state::<AppState>(),
        )
        .await
        .unwrap();
        assert!(!fixture.path("source").exists());
        assert!(
            fixture
                .service
                .refresh(
                    &fixture.state.pgn_path_authority,
                    id,
                    &CancellationToken::new()
                )
                .is_err(),
            "trashed source was still advertised as a current collection"
        );
        crate::file_workspace::restore_workspace_trash_item(
            fixture.workspace.clone(),
            trash_item,
            app.state::<AppState>(),
        )
        .await
        .unwrap();
        assert_eq!(fixture.list()[0].id, collection.id);
        assert_eq!(
            std::fs::read(fixture.path("source")).unwrap(),
            body.as_bytes()
        );
    }

    #[test]
    fn two_game_range_is_omitted_from_linked_projection() {
        let fixture = Fixture::new();
        fixture.create("games", "1. e4 *\n\n1. d4 *\n", WorkspaceFileType::Game);
        let collection = fixture.list().pop().unwrap();
        assert_eq!(collection.omitted, 1);
        assert!(fixture.rows(&collection).is_empty());
    }

    #[test]
    fn unreadable_range_is_omitted_from_linked_projection() {
        // The vendored reader returns InvalidData when a header value has no
        // closing quote and no newline before EOF. Scan still yields a range.
        let unreadable = "[Event \"B\"]\n[Event \"no-close";
        assert!(
            BufferedReader::new(unreadable.as_bytes())
                .read_game(&mut Importer::new(None))
                .is_err(),
            "fixture must make read_game return Err"
        );
        let fixture = Fixture::new();
        let valid = game(None, "e4 e5", "kept");
        fixture.create(
            "games",
            &format!("{valid}{unreadable}"),
            WorkspaceFileType::Game,
        );
        let collection = fixture.list().pop().unwrap();
        assert!(matches!(collection.status, CollectionStatus::Ready));
        assert_eq!(collection.omitted, 1);
        assert_eq!(fixture.rows(&collection).len(), 1);
    }

    #[test]
    fn cancellation_during_two_game_projection_fails_the_rebuild() {
        let fixture = Fixture::new();
        fixture.create("games", "1. e4 *\n\n1. d4 *\n", WorkspaceFileType::Game);
        let collection = fixture.list().pop().unwrap();
        let id = Uuid::parse_str(&collection.id).unwrap();
        std::fs::write(fixture.path("games"), "1. c4 *\n\n1. d5 *\n").unwrap();
        let token = CancellationToken::new();
        let cancel = token.clone();
        *fixture.service.rebuild_hook.lock().unwrap() = Some(Arc::new(move || {
            cancel.cancel();
            Ok(())
        }));
        assert!(matches!(
            fixture
                .service
                .refresh(&fixture.state.pgn_path_authority, id, &token),
            Err(Error::Cancellation)
        ));
        *fixture.service.rebuild_hook.lock().unwrap() = None;
        let (generation, omitted) = fixture
            .service
            .refresh(
                &fixture.state.pgn_path_authority,
                id,
                &CancellationToken::new(),
            )
            .unwrap();
        assert_eq!(omitted, 1);
        assert_eq!(fixture.list().pop().unwrap().generation, generation);
    }

    #[tokio::test]
    async fn empty_cleanup_keeps_a_refused_range_byte_identical() {
        use tauri::Manager;

        let fixture = Fixture::new();
        let body = "[Event \"A\"]\n\n*\n\n1. d4 *\n";
        fixture.create("games", body, WorkspaceFileType::Game);
        let collection = fixture.list().pop().unwrap();
        edit_linked_collection(
            collection.id,
            collection.generation,
            CollectionEdit::Cleanup {
                empty: true,
                duplicates: false,
            },
            fixture.app().state::<AppState>(),
        )
        .await
        .unwrap();
        assert_eq!(
            std::fs::read_to_string(fixture.path("games")).unwrap(),
            body
        );
    }

    #[test]
    fn provider_export_records_receipt_for_a_two_game_range() {
        let fixture = Fixture::new();
        let batches = fixture
            .service
            .root
            .ensure_child(OsStr::new("batches"))
            .unwrap();
        let path = batches.path().join("two-game.pgn");
        std::fs::write(&path, format!("{}1. d4 *\n", game(None, "e4 e5", "export"))).unwrap();
        let handle = FileWorkspaceHandle::new(
            fixture
                .state
                .pgn_path_authority
                .with_mut(|authority| {
                    authority.get_or_create_persistent_file(
                        &path,
                        "two-game",
                        vec![PathOperation::ReadPgn],
                    )
                })
                .unwrap()
                .unwrap()
                .id,
        );
        fixture
            .service
            .record_download(
                &fixture.state.pgn_path_authority,
                handle,
                "chesscom",
                "player",
                None,
                None,
                None,
                &CancellationToken::new(),
            )
            .unwrap();
        let mut guard = fixture.service.lock(&CancellationToken::new()).unwrap();
        let receipt = CollectionService::state(&mut guard)
            .unwrap()
            .downloads
            .last()
            .unwrap();
        assert_eq!(receipt.through_ms, 0);
    }

    async fn append_fixture_batch(
        fixture: &Fixture,
        id: Uuid,
        input: FileWorkspaceHandle,
    ) -> Result<batch::AppendOutcome, Error> {
        Arc::clone(&fixture.service)
            .append_batch(
                fixture.state.pgn_path_authority.clone(),
                id,
                input,
                CancellationToken::new(),
            )
            .await
    }

    fn account_fixture(body: &str) -> (Fixture, Uuid) {
        let fixture = Fixture::new();
        fixture.create("source", body, WorkspaceFileType::Game);
        let collection = fixture.list().pop().unwrap();
        fixture.account(&collection.id, "chesscom");
        let id = Uuid::parse_str(&collection.id).unwrap();
        (fixture, id)
    }

    fn assert_batch_complete(fixture: &Fixture, id: Uuid) {
        assert!(fixture
            .service
            .record(id, &CancellationToken::new())
            .unwrap()
            .pending
            .is_none());
    }

    #[tokio::test]
    async fn account_merge_rehashes_old_unicode_evidence_and_deduplicates_variants() {
        let rename = |pgn: String, white: &str, black: &str| {
            pgn.replace("[White \"Player\"]", &format!("[White \"{white}\"]"))
                .replace("[Black \"Opponent\"]", &format!("[Black \"{black}\"]"))
        };
        let source = rename(game(None, "e4 e5", "legacy"), "Jose\u{301}", "MÜLLER");
        let (fixture, id) = account_fixture(&source);
        let incoming = rename(game(Some("100"), "e4 e5", "incoming"), "José", "müller");
        let input = fixture.create("first", &incoming, WorkspaceFileType::Other);
        assert_eq!(
            append_fixture_batch(&fixture, id, input)
                .await
                .unwrap()
                .appended,
            0
        );
        let record = fixture
            .service
            .record(id, &CancellationToken::new())
            .unwrap();
        let parsed = parse_first_db_game(source.as_bytes(), &CancellationToken::new()).unwrap();
        let account = record.account.as_ref().unwrap();
        // Pre-Unicode ASCII-lowercase digest, including mainline move bytes [12, 12].
        let old = "b016cf2bf7a969866503f0689eb3fef88a83450b5bfbe29d815f0519acd18c8d";
        let new = semantic_fingerprint(&parsed, account);
        assert_ne!(old, new);
        {
            let evidence = legacy::open(&fixture.service, &record).unwrap();
            evidence
                .execute("UPDATE Evidence SET Fingerprint=? WHERE ID='100'", [old])
                .unwrap();
        }
        // The persisted pre-upgrade digest must be rehashed from source before revalidation.
        for (index, white, black) in [
            (0, "José", "Müller"),
            (1, "Jose\u{301}", "Mu\u{308}ller"),
            (2, "José", "MÜLLER"),
        ] {
            let incoming = rename(game(Some("100"), "e4 e5", "retry"), white, black);
            let input = fixture.create(
                &format!("retry-{index}"),
                &incoming,
                WorkspaceFileType::Other,
            );
            assert_eq!(
                append_fixture_batch(&fixture, id, input)
                    .await
                    .unwrap()
                    .appended,
                0
            );
        }
        let evidence = legacy::open(&fixture.service, &record).unwrap();
        let rehashed: String = evidence
            .query_row(
                "SELECT Fingerprint FROM Evidence WHERE ID='100'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(rehashed, new);
        assert_eq!(
            std::fs::read_to_string(fixture.path("source")).unwrap(),
            source
        );
    }

    #[tokio::test]
    async fn account_batch_skips_unindexable_game_and_appends_normal_games() {
        let (fixture, id) = account_fixture(&game(Some("100"), "e4 e5", "source"));
        let body = format!(
            "{}{}{}",
            game(Some("101"), "d4 d5", "normal"),
            unindexable_game(Some("102"), "variant"),
            game(Some("103"), "c4 c5", "normal")
        );
        let input = fixture.create("incoming", &body, WorkspaceFileType::Other);
        let result = append_fixture_batch(&fixture, id, input).await.unwrap();
        assert_eq!(result.appended, 2);
        assert!(result.committed && result.index_ready);
        let source = std::fs::read_to_string(fixture.path("source")).unwrap();
        assert!(!source.contains("[FEN \"invalid\"]"));
        assert_eq!(fixture.rows(&fixture.list().pop().unwrap()).len(), 3);
        assert_batch_complete(&fixture, id);
    }

    #[tokio::test]
    async fn account_source_preserves_omitted_game_verbatim() {
        let original = format!(
            "{}{}",
            unindexable_game(Some("100"), "variant"),
            game(Some("101"), "e4 e5", "source")
        );
        let (fixture, id) = account_fixture(&original);
        let input = fixture.create(
            "incoming",
            &game(Some("102"), "d4 d5", "new"),
            WorkspaceFileType::Other,
        );
        assert_eq!(
            append_fixture_batch(&fixture, id, input)
                .await
                .unwrap()
                .appended,
            1
        );
        assert!(std::fs::read(fixture.path("source"))
            .unwrap()
            .starts_with(original.as_bytes()));
        let collection = fixture.list().pop().unwrap();
        assert_eq!(collection.omitted, 1);
        assert_eq!(fixture.rows(&collection).len(), 2);
        assert_batch_complete(&fixture, id);
    }

    #[tokio::test]
    async fn account_pending_variant_batch_recovers_through_own_input() {
        let (mut fixture, id) = account_fixture(&game(Some("100"), "e4 e5", "source"));
        let body = format!(
            "{}{}",
            unindexable_game(Some("101"), "variant"),
            game(Some("102"), "d4 d5", "new")
        );
        let input = fixture.create("incoming", &body, WorkspaceFileType::Other);
        // Stage the durable state left by the old append failure, then restart and use Retry's input.
        fixture
            .service
            .stage_batch(
                &fixture.state.pgn_path_authority,
                id,
                input,
                &CancellationToken::new(),
            )
            .unwrap();
        fixture.restart();
        let retry = fixture.list().pop().unwrap().pending_batch.unwrap();
        assert_eq!(
            append_fixture_batch(&fixture, id, retry)
                .await
                .unwrap()
                .appended,
            1
        );
        assert_batch_complete(&fixture, id);
        let next = fixture.create(
            "next",
            &game(Some("103"), "c4 c5", "next"),
            WorkspaceFileType::Other,
        );
        assert_eq!(
            append_fixture_batch(&fixture, id, next)
                .await
                .unwrap()
                .appended,
            1
        );
        assert_batch_complete(&fixture, id);
    }

    #[tokio::test]
    async fn omitted_source_id_suppresses_batch_before_affected_evidence_check() {
        let (fixture, id) = account_fixture(&game(None, "e4 e5", "legacy"));
        let known = game(Some("100"), "e4 e5", "known");
        let input = fixture.create("first", &known, WorkspaceFileType::Other);
        assert_eq!(
            append_fixture_batch(&fixture, id, input)
                .await
                .unwrap()
                .appended,
            0
        );
        let evidence_row = || {
            let record = fixture
                .service
                .record(id, &CancellationToken::new())
                .unwrap();
            let db = legacy::open(&fixture.service, &record).unwrap();
            db.query_row("SELECT Provider,Account,ID,Binding,Generation,Ordinal,Stamp,Fingerprint FROM Evidence WHERE ID='100'", [], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?, row.get::<_, String>(3)?, row.get::<_, String>(4)?, row.get::<_, i64>(5)?, row.get::<_, String>(6)?, row.get::<_, String>(7)?))
            }).unwrap()
        };
        let before = evidence_row();
        let omitted = unindexable_game(Some("100"), "now omitted");
        std::fs::write(fixture.path("source"), &omitted).unwrap();
        let body = format!("{}{}", known, game(Some("101"), "d4 d5", "new"));
        let input = fixture.create("incoming", &body, WorkspaceFileType::Other);
        assert_eq!(
            append_fixture_batch(&fixture, id, input)
                .await
                .unwrap()
                .appended,
            1
        );
        assert_eq!(evidence_row(), before);
        let result = std::fs::read_to_string(fixture.path("source")).unwrap();
        assert!(result.starts_with(&omitted));
        assert_eq!(result.matches("/live/100").count(), 1);
        assert_eq!(fixture.list().pop().unwrap().omitted, 1);
        assert_batch_complete(&fixture, id);
    }

    async fn append_download(fixture: &Fixture, id: Uuid, name: &str, body: &str) -> i32 {
        let input = received_provider_batch(fixture, name, body, "chesscom", None, None);
        let outcome = append_fixture_batch(fixture, id, input).await.unwrap();
        assert_batch_complete(fixture, id);
        outcome.appended
    }

    fn overwrite_source(fixture: &Fixture, body: &str) {
        std::fs::write(fixture.path("source"), body).unwrap();
        fixture.list();
    }

    #[tokio::test]
    async fn a_deleted_game_stays_deleted_in_later_downloads() {
        let stored = game(Some("100"), "e4 e5", "stored before the first download");
        let kept = game(Some("101"), "d4 d5", "kept");
        let deleted = game(Some("102"), "c4 c5", "deleted");
        let idless = game(None, "g3 g6", "deleted, without an ID");
        let new = game(Some("103"), "Nf3 Nf6", "new");
        let (mut fixture, id) = account_fixture(&stored);
        let month = format!("{kept}{deleted}{idless}");
        assert_eq!(append_download(&fixture, id, "1.pgn", &month).await, 3);

        // The first game was only ever stored, the others came with the download.
        overwrite_source(&fixture, &kept);
        fixture.restart();
        let month = format!("{stored}{month}{new}");
        assert_eq!(append_download(&fixture, id, "2.pgn", &month).await, 1);
        let source = std::fs::read_to_string(fixture.path("source")).unwrap();
        assert!(source.contains("[Link \"https://www.chess.com/game/live/103\"]"));
        assert_eq!(source.matches("[Event ").count(), 2);
        assert_eq!(append_download(&fixture, id, "3.pgn", &month).await, 0);

        // A file the user picks brings the game back, and it is an ordinary game again.
        let picked = fixture.create("picked", &deleted, WorkspaceFileType::Other);
        let outcome = append_fixture_batch(&fixture, id, picked).await.unwrap();
        assert_eq!(outcome.appended, 1);
        assert_eq!(append_download(&fixture, id, "4.pgn", &month).await, 0);
    }

    #[tokio::test]
    async fn a_deleted_legacy_game_with_restored_id_does_not_stop_downloads() {
        let legacy = game(None, "e4 e5", "legacy copy without an ID");
        let download = game(Some("100"), "e4 e5", "download");
        let (fixture, id) = account_fixture(&legacy);
        assert_eq!(append_download(&fixture, id, "1.pgn", &download).await, 0);
        let other = game(Some("101"), "d4 d5", "other");
        overwrite_source(&fixture, &other);
        assert_eq!(append_download(&fixture, id, "2.pgn", &download).await, 0);
        assert_eq!(
            std::fs::read_to_string(fixture.path("source")).unwrap(),
            other
        );
    }

    #[tokio::test]
    async fn a_batch_that_was_never_published_does_not_count_as_delivered() {
        let stored = game(Some("100"), "e4 e5", "stored");
        let (fixture, id) = account_fixture(&stored);
        let month = format!("{stored}{}", game(Some("101"), "d4 d5", "new"));
        let input = received_provider_batch(&fixture, "1.pgn", &month, "chesscom", None, None);
        // The merge transaction is committed, but the file is not replaced.
        fixture.set_batch_preparation_fault(true);
        assert!(append_fixture_batch(&fixture, id, input.clone())
            .await
            .is_err());
        fixture.set_batch_preparation_fault(false);
        assert_eq!(
            std::fs::read_to_string(fixture.path("source")).unwrap(),
            stored
        );
        let record = fixture
            .service
            .record(id, &CancellationToken::new())
            .unwrap();
        let unconfirmed: i64 = legacy::open(&fixture.service, &record)
            .unwrap()
            .query_row(
                "SELECT count(*) FROM Delivered WHERE Key='101' AND Batch IS NOT NULL",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(unconfirmed, 1);
        let outcome = append_fixture_batch(&fixture, id, input).await.unwrap();
        assert_eq!(outcome.appended, 1);
        assert_batch_complete(&fixture, id);
        overwrite_source(&fixture, &stored);
        assert_eq!(append_download(&fixture, id, "2.pgn", &month).await, 0);
    }

    #[tokio::test]
    async fn a_legacy_game_with_restored_id_does_not_hide_another_game_with_its_content() {
        let legacy = game(None, "e4 e5", "legacy copy without an ID");
        let (fixture, id) = account_fixture(&legacy);
        let other = game(Some("101"), "d4 d5", "other");
        assert_eq!(append_download(&fixture, id, "1.pgn", &other).await, 1);
        let first = game(Some("100"), "e4 e5", "download");
        assert_eq!(append_download(&fixture, id, "2.pgn", &first).await, 0);
        let both = format!("{first}{}", game(Some("200"), "e4 e5", "same content"));
        assert_eq!(append_download(&fixture, id, "3.pgn", &both).await, 1);
    }

    #[tokio::test]
    async fn a_deletion_survives_the_retry_after_a_failed_index_refresh() {
        let stored = game(Some("100"), "e4 e5", "stored");
        let (fixture, id) = account_fixture(&stored);
        let month = format!("{stored}{}", game(Some("101"), "d4 d5", "new"));
        let input = received_provider_batch(&fixture, "1.pgn", &month, "chesscom", None, None);
        *fixture.service.rebuild_hook.lock().unwrap() = Some(Arc::new(|| {
            Err(Error::ResourceLimit("index storage".into()))
        }));
        let outcome = append_fixture_batch(&fixture, id, input.clone())
            .await
            .unwrap();
        assert!(outcome.committed && !outcome.index_ready);
        assert!(std::fs::read_to_string(fixture.path("source"))
            .unwrap()
            .contains("/101\""));
        std::fs::write(fixture.path("source"), &stored).unwrap();
        *fixture.service.rebuild_hook.lock().unwrap() = None;
        let outcome = append_fixture_batch(&fixture, id, input).await.unwrap();
        assert_eq!(outcome.appended, 0);
        assert_batch_complete(&fixture, id);
        assert_eq!(
            std::fs::read_to_string(fixture.path("source")).unwrap(),
            stored
        );
    }

    #[tokio::test]
    async fn recovery_of_a_published_batch_records_its_games_as_delivered() {
        let stored = game(Some("100"), "e4 e5", "stored");
        let (fixture, id) = account_fixture(&stored);
        let month = format!("{stored}{}", game(Some("101"), "d4 d5", "new"));
        let input = received_provider_batch(&fixture, "1.pgn", &month, "chesscom", None, None);
        *fixture.service.rebuild_hook.lock().unwrap() = Some(Arc::new(|| {
            Err(Error::ResourceLimit("index storage".into()))
        }));
        let outcome = append_fixture_batch(&fixture, id, input.clone())
            .await
            .unwrap();
        assert!(outcome.committed && !outcome.index_ready);
        *fixture.service.rebuild_hook.lock().unwrap() = None;
        // Studio ended after the file was published and before the games were recorded.
        {
            let record = fixture
                .service
                .record(id, &CancellationToken::new())
                .unwrap();
            let batch = record.pending.as_ref().unwrap().id.to_string();
            let changed = legacy::open(&fixture.service, &record)
                .unwrap()
                .execute("UPDATE Delivered SET Batch=? WHERE Key='101'", [batch])
                .unwrap();
            assert_eq!(changed, 1);
        }
        let outcome = append_fixture_batch(&fixture, id, input).await.unwrap();
        assert_eq!(outcome.appended, 0);
        assert_batch_complete(&fixture, id);
        overwrite_source(&fixture, &stored);
        assert_eq!(append_download(&fixture, id, "2.pgn", &month).await, 0);
    }

    /// Replaces the Library folder by a copy of itself with `source` as its source file, the way
    /// a restored backup does, and registers it through the default-folder button or the picker.
    fn replace_library(fixture: &mut Fixture, source: &str, default_root: bool) {
        let copy = copy_library(fixture, "copy");
        std::fs::write(copy.join("source.pgn"), source).unwrap();
        register_replacement(fixture, &copy, default_root);
    }

    fn register_replacement(fixture: &mut Fixture, copy: &Path, default_root: bool) {
        let library = fixture.directory.path().join("library");
        std::fs::rename(&library, fixture.directory.path().join("replaced")).unwrap();
        std::fs::rename(copy, &library).unwrap();
        let replaced = fixture
            .state
            .pgn_path_authority
            .with_mut(|authority| {
                if default_root {
                    let library = library.canonicalize().unwrap();
                    let identity =
                        authority::opened_file_identity(&File::open(&library).unwrap()).unwrap();
                    let expected = authority::VerifiedIdentity::from_pair(identity);
                    authority
                        .get_or_create_file_workspace_root(&library, "Library", Some(expected))
                        .unwrap()
                } else {
                    grant_and_promote_library(authority, &library, "Library")
                }
            })
            .unwrap();
        assert_ne!(replaced, fixture.workspace);
        fixture.workspace = replaced;
    }

    fn copy_library(fixture: &Fixture, name: &str) -> PathBuf {
        let copy = fixture.directory.path().join(name);
        std::fs::create_dir(&copy).unwrap();
        for entry in std::fs::read_dir(fixture.directory.path().join("library")).unwrap() {
            let entry = entry.unwrap();
            if entry.file_type().unwrap().is_file() {
                std::fs::copy(entry.path(), copy.join(entry.file_name())).unwrap();
            }
        }
        copy
    }

    fn source_collection(fixture: &Fixture) -> CollectionDescriptor {
        let mut named = fixture
            .list()
            .into_iter()
            .filter(|collection| collection.name == "source.pgn")
            .collect::<Vec<_>>();
        assert_eq!(named.len(), 1);
        named.pop().unwrap()
    }

    /// f-20261222-75: the collection, its account, its sync position and its deletions follow the
    /// file into the folder that replaced the old one.
    #[tokio::test]
    async fn a_replaced_library_folder_keeps_the_account_collection() {
        for default_root in [true, false] {
            let stored = game(Some("100"), "e4 e5", "stored");
            let deleted = game(Some("101"), "d4 d5", "deleted");
            let (mut fixture, id) = account_fixture(&stored);
            let month = format!("{stored}{deleted}");
            assert_eq!(append_download(&fixture, id, "1.pgn", &month).await, 1);
            overwrite_source(&fixture, &stored);
            fixture.set_coverage_cursor(&id.to_string(), 5_000);

            replace_library(&mut fixture, &stored, default_root);
            fixture.restart();
            let current = source_collection(&fixture);
            assert_eq!(current.id, id.to_string(), "the collection was lost");
            assert_eq!(current.account.as_ref().unwrap().account, "player");
            assert_eq!(current.status, CollectionStatus::Ready);
            assert_eq!(current.fetch_since_ms.as_deref(), Some("5000"));
            assert_eq!(fixture.rows(&current).len(), 1);
            fixture.restart();
            assert_eq!(source_collection(&fixture).id, id.to_string());
            assert_eq!(
                append_download(&fixture, id, "2.pgn", &month).await,
                0,
                "a deleted game came back with the replaced folder"
            );
        }
    }

    /// An older backup lacks games a later download delivered. They are not deletions, so the
    /// next download starts from the beginning and brings them back.
    #[tokio::test]
    async fn an_older_backup_of_the_library_gets_its_missing_games_back() {
        let stored = game(Some("100"), "e4 e5", "stored");
        let later = game(Some("101"), "d4 d5", "downloaded after the backup");
        let (mut fixture, id) = account_fixture(&stored);
        let month = format!("{stored}{later}");
        assert_eq!(append_download(&fixture, id, "1.pgn", &month).await, 1);
        fixture.set_coverage_cursor(&id.to_string(), 5_000);

        replace_library(&mut fixture, &stored, false);
        let current = source_collection(&fixture);
        assert_eq!(current.id, id.to_string());
        assert_eq!(current.fetch_since_ms, None);
        assert_eq!(append_download(&fixture, id, "2.pgn", &month).await, 1);
    }

    /// A legacy game whose ID only the evidence knows is still recognised in an older backup, so
    /// the full download neither stops nor adds it twice.
    #[tokio::test]
    async fn an_older_backup_keeps_the_ids_found_for_legacy_games() {
        let legacy = game(None, "e4 e5", "legacy copy without an ID");
        let known = game(Some("100"), "e4 e5", "download");
        let later = game(Some("101"), "d4 d5", "later");
        let (mut fixture, id) = account_fixture(&legacy);
        let month = format!("{known}{later}");
        assert_eq!(append_download(&fixture, id, "1.pgn", &month).await, 1);

        replace_library(&mut fixture, &legacy, false);
        assert_eq!(source_collection(&fixture).id, id.to_string());
        assert_eq!(append_download(&fixture, id, "2.pgn", &month).await, 1);
    }

    /// A copy of the Library folder opened beside the original takes none of its collections,
    /// although it is listed first.
    #[test]
    fn a_copied_library_folder_leaves_the_collections_with_the_original() {
        let (mut fixture, id) = account_fixture(&game(Some("100"), "e4 e5", "stored"));
        let original = fixture.workspace.clone();
        let copy = copy_library(&fixture, "beside");
        fixture.workspace = fixture
            .state
            .pgn_path_authority
            .with_mut(|authority| grant_and_promote_library(authority, &copy, "Library"))
            .unwrap();
        let copied = source_collection(&fixture);
        assert_ne!(copied.id, id.to_string());
        assert_eq!(copied.account, None);
        fixture.workspace = original;
        let kept = source_collection(&fixture);
        assert_eq!(kept.id, id.to_string());
        assert!(kept.account.is_some());
        assert_eq!(kept.status, CollectionStatus::Ready);
    }

    /// A file may carry a collection's key in the listing of another folder that contains the
    /// Library. While the Library itself still resolves, its collection stays there.
    #[test]
    fn a_library_that_still_resolves_keeps_its_collection() {
        let (fixture, id) = account_fixture(&game(Some("100"), "e4 e5", "stored"));
        let library = fixture.directory.path().join("library");
        for extension in ["pgn", "info"] {
            std::fs::rename(
                library.join(format!("source.{extension}")),
                library.join(format!("renamed.{extension}")),
            )
            .unwrap();
        }
        let outer = fixture
            .state
            .pgn_path_authority
            .with_mut(|authority| {
                grant_and_promote_library(authority, fixture.directory.path(), "Outer")
            })
            .unwrap();
        let token = CancellationToken::new();
        let authority = &fixture.state.pgn_path_authority;
        crate::file_workspace::collect_tree_for_test(authority, &outer, &token).unwrap();
        let (_, excluded) = fixture
            .service
            .account_linked_files(authority, &outer, &token)
            .unwrap();
        assert!(excluded.is_empty());
        let listed = fixture
            .service
            .reconcile(authority, &outer, &token)
            .unwrap();
        assert!(listed.iter().any(|current| current.name == "renamed.pgn"));
        assert!(listed.iter().all(|current| current.id != id.to_string()));
        let record = fixture.service.record(id, &token).unwrap();
        assert_eq!(record.workspace, fixture.workspace);
    }

    /// f-20261222-81: a Library that does not answer is not gone. Its collection stays there while
    /// a folder that lists the same file is read, and nobody else waits for it.
    #[test]
    fn a_silent_library_keeps_its_collection_and_holds_no_other() {
        use authority::HangingCheck;
        let (fixture, id) = account_fixture(&game(Some("100"), "e4 e5", "stored"));
        let token = CancellationToken::new();
        let record = fixture.service.record(id, &token).unwrap();
        let library = fixture.directory.path().join("library");
        for extension in ["pgn", "info"] {
            std::fs::rename(
                library.join(format!("source.{extension}")),
                library.join(format!("renamed.{extension}")),
            )
            .unwrap();
        }
        let shared = fixture
            .state
            .pgn_path_authority
            .clone()
            .with_answer_limit(Duration::from_secs(2));
        let outer = shared
            .with_mut(|authority| {
                grant_and_promote_library(authority, fixture.directory.path(), "Outer")
            })
            .unwrap();
        let hanging = [record.workspace.clone(), record.file.clone()];
        let check =
            HangingCheck::on_all(move |id| hanging.iter().any(|silent| silent.path_ref().id == id));
        shared.hang(&check);

        let listed = std::thread::scope(|scope| {
            let listing = scope.spawn(|| fixture.service.reconcile(&shared, &outer, &token));
            check.wait_until_asked();
            // The listing waits now, and holds nothing.
            assert!(fixture.state.workspace_mutation.try_lock().is_ok());
            let database = record.database.as_ref().unwrap();
            fixture
                .service
                .guard_database(database, PathOperation::DatabaseRead)
                .unwrap();
            assert!(!listing.is_finished());
            listing.join().unwrap().unwrap()
        });
        assert!(listed.iter().any(|current| current.name == "renamed.pgn"));
        assert!(listed.iter().all(|current| current.id != id.to_string()));
        let kept = fixture.service.record(id, &token).unwrap();
        assert_eq!(kept.workspace, record.workspace);
        assert_eq!(kept.file, record.file);
        assert_eq!(kept.storage_key(), record.storage_key());
        assert!(matches!(
            fixture.service.reconcile(&shared, &record.workspace, &token),
            Err(error) if error.is_unanswered()
        ));
    }

    /// A trashed file that does not answer is not known to be deleted for good.
    #[test]
    fn a_silent_trashed_file_keeps_its_collection() {
        let fixture = Fixture::new();
        let source = fixture.create(
            "games",
            &game(None, "e4 e5", "original"),
            WorkspaceFileType::Game,
        );
        let id = Uuid::parse_str(&fixture.list().remove(0).id).unwrap();
        fixture.trash(&source);
        fixture.list();
        let token = CancellationToken::new();
        let record = fixture.service.record(id, &token).unwrap();
        assert!(record.is_trashed());
        let trashed = record
            .trash_locator
            .iter()
            .fold(fixture.directory.path().join("library"), |path, leaf| {
                path.join(leaf)
            });
        std::fs::remove_file(trashed).unwrap();
        let shared = fixture
            .state
            .pgn_path_authority
            .clone()
            .with_answer_limit(Duration::from_millis(300));
        let clean = || {
            fixture
                .service
                .remove_trashed_records(&shared, &fixture.workspace, &token)
                .unwrap();
            fixture.service.record(id, &token).is_ok()
        };
        let check = authority::HangingCheck::on(&record.file.path_ref().id);
        shared.forget_answers();
        assert!(clean(), "a silent file counted as deleted");
        drop(check);
        shared.forget_answers();
        assert!(!clean(), "the deleted file kept its collection");
    }

    /// Only the file is silent. Its collection is neither stale nor bound to another file.
    #[test]
    fn a_silent_file_does_not_make_its_collection_stale() {
        let (fixture, id) = account_fixture(&game(Some("100"), "e4 e5", "stored"));
        let token = CancellationToken::new();
        let record = fixture.service.record(id, &token).unwrap();
        let shared = fixture
            .state
            .pgn_path_authority
            .clone()
            .with_answer_limit(Duration::from_millis(300));
        let _check = authority::HangingCheck::on(&record.file.path_ref().id);
        let current = fixture.service.current_record(&shared, id, &token);
        assert!(current.is_err_and(|error| error.is_unanswered()));
    }

    /// While the account's download history or the index cannot be read, the collection waits in
    /// its old place and gets no second record; the next listing moves it with everything it
    /// recorded.
    #[tokio::test]
    async fn a_replaced_library_folder_waits_for_an_unreadable_database() {
        for index in [false, true] {
            let stored = game(Some("100"), "e4 e5", "stored");
            let deleted = game(Some("101"), "d4 d5", "deleted");
            let (mut fixture, id) = account_fixture(&stored);
            let month = format!("{stored}{deleted}");
            assert_eq!(append_download(&fixture, id, "1.pgn", &month).await, 1);
            overwrite_source(&fixture, &stored);
            let token = CancellationToken::new();
            let before = fixture.service.record(id, &token).unwrap();
            let busy = if index {
                // Without other connections the index can leave WAL, where a writer blocks readers.
                fixture.service.repository.retire_idle_entries_for_test();
                let target = fixture.service.target(&before).unwrap();
                let connection = crate::db::bound_sqlite::open_bound_rusqlite(
                    &target,
                    crate::db::bound_sqlite::SqliteMode::ReadWrite,
                    "collection index",
                )
                .unwrap();
                connection
                    .execute_batch("PRAGMA journal_mode=DELETE")
                    .unwrap();
                connection
            } else {
                legacy::open(&fixture.service, &before).unwrap()
            };
            busy.execute_batch("BEGIN EXCLUSIVE").unwrap();

            replace_library(&mut fixture, &stored, false);
            assert!(fixture
                .list()
                .iter()
                .all(|current| current.name != "source.pgn"));
            assert_eq!(fixture.registered_ids(), vec![id.to_string()]);
            assert!(fixture.service.record(id, &token).unwrap() == before);

            busy.execute_batch("ROLLBACK").unwrap();
            drop(busy);
            assert_eq!(source_collection(&fixture).id, id.to_string());
            assert_eq!(append_download(&fixture, id, "2.pgn", &month).await, 0);
        }
    }

    /// An append that was published, but not finished, before the folder was replaced is not
    /// appended again when the copy holds it, and is appended when the copy is older.
    #[tokio::test]
    async fn an_unfinished_append_is_judged_by_the_replaced_folder() {
        let stored = game(Some("100"), "e4 e5", "stored");
        let added = game(Some("101"), "d4 d5", "added");
        for copy_holds_the_batch in [true, false] {
            let mut fixture = Fixture::new();
            fixture.create("source", &stored, WorkspaceFileType::Game);
            let id = Uuid::parse_str(&fixture.list().pop().unwrap().id).unwrap();
            let input = fixture.create("incoming", &added, WorkspaceFileType::Other);
            *fixture.service.rebuild_hook.lock().unwrap() = Some(Arc::new(|| {
                Err(Error::ResourceLimit("index storage".into()))
            }));
            let outcome = append_fixture_batch(&fixture, id, input).await.unwrap();
            assert!(outcome.committed && !outcome.index_ready);
            *fixture.service.rebuild_hook.lock().unwrap() = None;
            let published = std::fs::read_to_string(fixture.path("source")).unwrap();
            assert_eq!(published.matches("[Event ").count(), 2);

            let copy = if copy_holds_the_batch {
                &published
            } else {
                &stored
            };
            replace_library(&mut fixture, copy, false);
            let retry = source_collection(&fixture).pending_batch.unwrap();
            let outcome = append_fixture_batch(&fixture, id, retry).await.unwrap();
            assert_eq!(outcome.appended, i32::from(!copy_holds_the_batch));
            let source = std::fs::read_to_string(fixture.path("source")).unwrap();
            assert_eq!(source.matches("[Event ").count(), 2);
            assert_batch_complete(&fixture, id);
        }
    }

    /// Before the collections list the replaced folder, an account download and the Library sync
    /// already treat the file in it as the account's file.
    #[tokio::test]
    async fn a_replaced_library_folder_is_recognised_before_its_first_listing() {
        use tauri::Manager;
        let stored = game(Some("100"), "e4 e5", "stored");
        let (mut fixture, id) = account_fixture(&stored);
        let token = CancellationToken::new();
        let other = changed_outside(&fixture, "games");
        let other = fixture.service.target(&other).unwrap();
        let other_index = fixture.service.index_metadata(&other, &token).unwrap();
        assert!(other_index.is_some());
        replace_library(&mut fixture, &stored, false);
        let authority = fixture.state.pgn_path_authority.clone();
        crate::file_workspace::collect_tree_for_test(&authority, &fixture.workspace, &token)
            .unwrap();
        let (_, locators) = fixture
            .service
            .account_linked_files(&authority, &fixture.workspace, &token)
            .unwrap();
        assert_eq!(
            locators,
            HashSet::from([vec![OsString::from("source.pgn")]])
        );

        let app = fixture.app();
        let prepared = prepare_account_collection(
            fixture.workspace.clone(),
            AccountIdentity {
                provider: "chesscom".into(),
                account: "player".into(),
            },
            None,
            app.state::<AppState>(),
        )
        .await
        .unwrap()
        .unwrap();
        let collection = prepared.collection.unwrap();
        assert_eq!(collection.id, id.to_string());
        assert_eq!(collection.status, CollectionStatus::Ready);
        assert_eq!(
            fixture.service.index_metadata(&other, &token).unwrap(),
            other_index,
            "the index of another collection was rebuilt"
        );
    }

    #[tokio::test]
    async fn another_source_file_starts_without_the_deletions_of_the_first() {
        let stored = game(Some("100"), "e4 e5", "stored");
        let deleted = game(Some("101"), "d4 d5", "deleted");
        let (fixture, id) = account_fixture(&format!("{stored}{deleted}"));
        let month = format!("{stored}{deleted}");
        assert_eq!(append_download(&fixture, id, "1.pgn", &month).await, 0);
        overwrite_source(&fixture, &stored);
        {
            let mut guard = fixture.service.lock(&CancellationToken::new()).unwrap();
            let mut registry = CollectionService::state(&mut guard).unwrap().clone();
            let record = registry.records.iter_mut().find(|record| record.id == id);
            record.unwrap().source_epoch += 1;
            fixture.service.save(&mut guard, registry).unwrap();
        }
        assert_eq!(append_download(&fixture, id, "2.pgn", &month).await, 1);
    }

    #[tokio::test]
    async fn account_empty_receipt_batch_completes_and_advances_coverage() {
        let (fixture, id) = account_fixture(&game(Some("100"), "e4 e5", "source"));
        fixture.account(&id.to_string(), "lichess");
        let original = std::fs::read(fixture.path("source")).unwrap();
        let input = received_batch(&fixture, "empty.pgn", "", None, &[]);
        let through_ms = {
            let mut guard = fixture.service.lock(&CancellationToken::new()).unwrap();
            CollectionService::state(&mut guard)
                .unwrap()
                .downloads
                .iter()
                .find(|receipt| receipt.file == input)
                .unwrap()
                .through_ms
        };
        let result = append_fixture_batch(&fixture, id, input).await.unwrap();
        assert_eq!(result.appended, 0);
        assert!(result.committed && result.index_ready);
        assert_eq!(std::fs::read(fixture.path("source")).unwrap(), original);
        assert_eq!(
            fixture
                .service
                .record(id, &CancellationToken::new())
                .unwrap()
                .coverage_cursor_ms,
            Some(through_ms)
        );
        assert_batch_complete(&fixture, id);
    }

    #[tokio::test]
    async fn account_oversized_batch_range_completes_through_retry() {
        let (fixture, id) = account_fixture(&game(Some("100"), "e4 e5", "source"));
        // Keep lines below the scanner line limit while exceeding the bounded 10 MiB game read.
        // N@f3 stays: omission here is the size limit, not an unplayable SAN.
        let oversized = game(Some("101"), "N@f3", &"padding\n".repeat(1_500_000));
        let body = format!("{}{}", oversized, game(Some("102"), "d4 d5", "new"));
        let input = fixture.create("incoming", &body, WorkspaceFileType::Other);
        fixture
            .service
            .stage_batch(
                &fixture.state.pgn_path_authority,
                id,
                input,
                &CancellationToken::new(),
            )
            .unwrap();
        let retry = fixture.list().pop().unwrap().pending_batch.unwrap();
        assert_eq!(
            append_fixture_batch(&fixture, id, retry)
                .await
                .unwrap()
                .appended,
            1
        );
        assert!(!std::fs::read_to_string(fixture.path("source"))
            .unwrap()
            .contains("padding"));
        assert_batch_complete(&fixture, id);
    }

    #[tokio::test]
    async fn unparsable_receipt_retains_ids_and_advances_coverage_after_append() {
        let (fixture, id) = account_fixture("");
        let variant = unindexable_game(Some("100"), "variant").replace("2026.10.01", "2026.10.02");
        let normal = game(Some("101"), "e4 e5", "normal");
        let start = NaiveDate::from_ymd_opt(2026, 10, 1)
            .unwrap()
            .and_hms_opt(12, 0, 0)
            .unwrap()
            .and_utc()
            .timestamp_millis();
        let input = received_provider_batch(
            &fixture,
            "mixed.pgn",
            &format!("{variant}{normal}"),
            "chesscom",
            None,
            None,
        );
        let result = append_fixture_batch(&fixture, id, input).await.unwrap();
        assert_eq!(result.appended, 1);
        assert_eq!(
            fixture
                .service
                .record(id, &CancellationToken::new())
                .unwrap()
                .coverage_cursor_ms,
            Some(start)
        );
        assert_batch_complete(&fixture, id);
        let input = received_provider_batch(
            &fixture,
            "only-omitted.pgn",
            &variant,
            "chesscom",
            Some(start),
            None,
        );
        assert_eq!(
            append_fixture_batch(&fixture, id, input)
                .await
                .unwrap()
                .appended,
            0
        );
        assert_eq!(
            fixture
                .service
                .record(id, &CancellationToken::new())
                .unwrap()
                .coverage_cursor_ms,
            Some(start)
        );
        assert_batch_complete(&fixture, id);
    }

    #[tokio::test]
    async fn written_id_of_an_omitted_game_is_present_beside_a_restored_legacy_identity(
    ) -> Result<(), Error> {
        let legacy_game = game(None, "e4 e5", "legacy");
        let (fixture, id) = account_fixture(&legacy_game);
        let first = fixture.create(
            "first",
            &game(Some("100"), "e4 e5", "known"),
            WorkspaceFileType::Other,
        );
        assert_eq!(append_fixture_batch(&fixture, id, first).await?.appended, 0);
        let record = fixture.service.record(id, &CancellationToken::new())?;
        let evidence = legacy::open(&fixture.service, &record)?;
        let assigned: i64 = evidence
            .query_row("SELECT count(*) FROM Evidence WHERE ID='100'", [], |row| {
                row.get(0)
            })
            .map_err(batch::batch_error)?;
        assert_eq!(assigned, 1);
        drop(evidence);
        let original = format!(
            "{}{}",
            legacy_game,
            unindexable_game(Some("100"), "variant")
        );
        std::fs::write(fixture.path("source"), &original)?;
        let body = game(Some("100"), "d4 d5", "conflicting");
        let input = fixture.create("incoming", &body, WorkspaceFileType::Other);
        // The ID is written in the unindexable game, so the restored assignment is not needed.
        assert_eq!(append_fixture_batch(&fixture, id, input).await?.appended, 0);
        assert_batch_complete(&fixture, id);
        assert_eq!(std::fs::read(fixture.path("source"))?, original.as_bytes());
        assert_eq!(std::fs::read(fixture.path("incoming"))?, body.as_bytes());
        Ok(())
    }

    async fn check_oversized_source_id_is_present(prior_evidence: bool) -> Result<(), Error> {
        let original = game(Some("100"), "e4 e5", "known");
        let source = if prior_evidence {
            game(None, "e4 e5", "legacy")
        } else {
            original.clone()
        };
        let (fixture, id) = account_fixture(&source);
        if prior_evidence {
            let first = fixture.create("first", &original, WorkspaceFileType::Other);
            assert_eq!(append_fixture_batch(&fixture, id, first).await?.appended, 0);
            let record = fixture.service.record(id, &CancellationToken::new())?;
            let evidence = legacy::open(&fixture.service, &record)?;
            let assigned: i64 = evidence
                .query_row("SELECT count(*) FROM Evidence WHERE ID='100'", [], |row| {
                    row.get(0)
                })
                .map_err(batch::batch_error)?;
            assert_eq!(assigned, 1);
        }
        // Short comment lines exceed the 10 MiB range limit without exceeding the line limit.
        let oversized = game(Some("100"), "e4 e5", &"padding\n".repeat(1_500_000));
        let source = format!("{}{}", oversized, game(Some("101"), "c4 c5", "normal"));
        std::fs::write(fixture.path("source"), &source)?;
        let body = format!("{}{}", original, game(Some("102"), "d4 d5", "new"));
        let input = fixture.create("incoming", &body, WorkspaceFileType::Other);
        let pending = fixture.service.stage_batch(
            &fixture.state.pgn_path_authority,
            id,
            input,
            &CancellationToken::new(),
        )?;
        let retry = pending.owned_source.ok_or_else(batch::conflict)?;
        assert_eq!(append_fixture_batch(&fixture, id, retry).await?.appended, 1);
        let result = std::fs::read_to_string(fixture.path("source"))?;
        assert!(result.starts_with(&source));
        assert_eq!(result.matches("/live/100").count(), 1);
        assert_eq!(result.matches("/live/102").count(), 1);
        let collection = fixture.list().pop().ok_or_else(batch::conflict)?;
        assert_eq!(collection.omitted, 1);
        assert_eq!(fixture.rows(&collection).len(), 2);
        assert_batch_complete(&fixture, id);
        Ok(())
    }

    #[tokio::test]
    async fn oversized_source_id_suppresses_batch_duplicate() -> Result<(), Error> {
        check_oversized_source_id_is_present(false).await
    }

    #[tokio::test]
    async fn oversized_source_id_with_prior_evidence_allows_retry() -> Result<(), Error> {
        check_oversized_source_id_is_present(true).await
    }

    #[tokio::test]
    async fn omitted_lichess_receipt_retains_finished_hold_id() -> Result<(), Error> {
        for oversized in [false, true] {
            let (fixture, id) = account_fixture("");
            fixture.account(&id.to_string(), "lichess");
            let variant = if oversized {
                game(None, "e4 e5", &"padding\n".repeat(1_500_000))
            } else {
                unindexable_game(None, "variant")
            }
            .replace("https://www.chess.com", "https://lichess.org/Omitted1");
            let normal = game(None, "e4 e5", "normal")
                .replace("https://www.chess.com", "https://lichess.org/Normal01");
            let start = NaiveDate::from_ymd_opt(2026, 10, 1)
                .and_then(|date| date.and_hms_opt(12, 0, 0))
                .ok_or_else(batch::conflict)?
                .and_utc()
                .timestamp_millis();
            let hold = crate::lichess::CoverageHold {
                id: "Omitted1".into(),
                created_at_ms: start - 86_400_000,
                ongoing: false,
            };
            let input = received_batch(
                &fixture,
                "mixed.pgn",
                &format!("{variant}{normal}"),
                None,
                &[hold],
            );
            {
                let mut guard = fixture.service.lock(&CancellationToken::new())?;
                let receipt = CollectionService::state(&mut guard)?
                    .downloads
                    .last()
                    .ok_or_else(batch::conflict)?;
                assert_eq!(receipt.through_ms, start, "oversized={oversized}");
            }
            assert_eq!(append_fixture_batch(&fixture, id, input).await?.appended, 1);
            assert_eq!(
                fixture
                    .service
                    .record(id, &CancellationToken::new())?
                    .coverage_cursor_ms,
                Some(start)
            );
            assert_batch_complete(&fixture, id);
        }
        Ok(())
    }

    #[tokio::test]
    async fn written_id_is_present_beside_an_omitted_duplicate() {
        let original = format!(
            "{}{}",
            game(Some("100"), "e4 e5", "valid"),
            unindexable_game(Some("100"), "variant")
        );
        let (fixture, id) = account_fixture(&original);
        let body = game(Some("100"), "d4 d5", "conflicting");
        let input = fixture.create("incoming", &body, WorkspaceFileType::Other);
        assert_eq!(
            append_fixture_batch(&fixture, id, input)
                .await
                .unwrap()
                .appended,
            0
        );
        assert_eq!(
            std::fs::read_to_string(fixture.path("source")).unwrap(),
            original
        );
        assert_eq!(
            std::fs::read_to_string(fixture.path("incoming")).unwrap(),
            body
        );
    }

    #[test]
    fn maintain_removes_atomic_uuid_temp_and_keeps_non_uuid_atomic_file() {
        let fixture = Fixture::new();
        let root = fixture.service.root.path();
        let orphan_temp = root.join(format!(
            "{}{}",
            crate::infra::fs::ATOMIC_TEMP_PREFIX,
            Uuid::new_v4()
        ));
        let non_uuid_atomic = root.join(format!(
            "{}not-a-uuid",
            crate::infra::fs::ATOMIC_TEMP_PREFIX
        ));
        std::fs::write(&orphan_temp, b"crash orphan").unwrap();
        std::fs::write(&non_uuid_atomic, b"keep non-uuid").unwrap();

        fixture.service.maintain(&CancellationToken::new()).unwrap();

        assert!(!orphan_temp.exists(), "atomic UUID temp must be removed");
        assert!(
            non_uuid_atomic.is_file(),
            "non-UUID .atomic-* file must be kept"
        );
    }

    #[test]
    fn migrate_database_to_linked_collection_preserves_scoresheet_photos_tag() {
        let fixture = Fixture::new();
        let photos = format!("{},{}", "a".repeat(64), "b".repeat(64));
        let photo_pgn = format!(
            "[Event \"Club\"]\n[Site \"Berlin\"]\n[Date \"2026.11.26\"]\n[Round \"1\"]\n[White \"Alice\"]\n[Black \"Bob\"]\n[Result \"*\"]\n[ScoresheetPhotos \"{photos}\"]\n\n1. e4 e5 *\n"
        );
        let database = fixture.reference("photo-migration", &photo_pgn);
        let collection = fixture.link(database);
        let migrated_file = fixture
            .state
            .pgn_path_authority
            .with_mut(|authority| {
                authority
                    .resolve(collection.file.path_ref(), PathOperation::ReadPgn, &[])?
                    .into_read_file()
            })
            .unwrap()
            .unwrap();
        let migrated_pgn = std::io::read_to_string(migrated_file).unwrap();
        assert!(
            migrated_pgn.contains(&format!("[ScoresheetPhotos \"{photos}\"]")),
            "migrated linked collection PGN must keep ScoresheetPhotos tag: {migrated_pgn}"
        );
    }

    fn white_game(white: &str, newline: &str) -> String {
        format!(
            "[Event \"Club\"]{newline}[White \"{white}\"]{newline}[Black \"B\"]{newline}[Result \"*\"]{newline}{newline}1. e4 e5 *{newline}{newline}"
        )
    }

    async fn reorder(
        fixture: &Fixture,
        collection: &CollectionDescriptor,
        direction: SortDirection,
    ) -> Result<Vec<i32>, Error> {
        reorder_linked_collection(
            Arc::clone(&fixture.service),
            fixture.state.pgn_path_authority.clone(),
            collection.database.clone().unwrap(),
            GameOrder {
                sort: GameSort::White,
                direction,
            },
            CancellationToken::new(),
        )
        .await
    }

    /// A collection of `source` whose index numbers its `games` games above 1…N, as when they
    /// replaced the file's earlier games: an ordinary rebuild counts on for new games.
    fn numbered_above_n(fixture: &Fixture, source: &str, games: i32) -> CollectionDescriptor {
        let replaced = white_game("Zulu", "\n").repeat(games as usize);
        fixture.create("games", &replaced, WorkspaceFileType::Game);
        let collection = fixture.list().pop().unwrap();
        std::fs::write(fixture.path("games"), source).unwrap();
        fixture
            .service
            .rebuild_index(
                &fixture.state.pgn_path_authority,
                uuid::Uuid::parse_str(&collection.id).unwrap(),
                false,
                &CancellationToken::new(),
            )
            .unwrap();
        let ids: Vec<i32> = whites_by_id(fixture)
            .into_iter()
            .map(|(id, _)| id)
            .collect();
        assert_eq!(ids.len(), games as usize);
        assert!(ids.iter().all(|id| *id > games), "{ids:?}");
        fixture.list().pop().unwrap()
    }

    fn whites_by_id(fixture: &Fixture) -> Vec<(i32, String)> {
        let mut rows: Vec<(i32, String)> = fixture
            .rows(&fixture.list().pop().unwrap())
            .into_iter()
            .map(|row| (row.id, row.white))
            .collect();
        rows.sort();
        rows
    }

    #[tokio::test]
    async fn a_linked_renumber_rewrites_the_file_in_order_and_numbers_the_games_one_to_n() {
        let fixture = Fixture::new();
        let source = format!(
            "\u{feff}\n{}{}{}",
            white_game("Bravo", "\n"),
            white_game("Charlie", "\n"),
            white_game("Alpha", "\n").trim_end()
        );
        let collection = numbered_above_n(&fixture, &source, 3);
        let ordered = reorder(&fixture, &collection, SortDirection::Desc)
            .await
            .unwrap();
        assert_eq!(ordered.len(), 3);
        assert_eq!(
            std::fs::read_to_string(fixture.path("games")).unwrap(),
            format!(
                "\u{feff}\n{}{}{}",
                white_game("Charlie", "\n"),
                white_game("Bravo", "\n"),
                white_game("Alpha", "\n")
            )
        );
        assert_eq!(
            whites_by_id(&fixture),
            [
                (1, "Charlie".to_owned()),
                (2, "Bravo".to_owned()),
                (3, "Alpha".to_owned()),
            ]
        );
    }

    #[tokio::test]
    async fn a_linked_renumber_of_a_file_already_in_order_still_numbers_one_to_n() {
        let fixture = Fixture::new();
        let source = format!("{}{}", white_game("Alpha", "\n"), white_game("Bravo", "\n"));
        let collection = numbered_above_n(&fixture, &source, 2);
        reorder(&fixture, &collection, SortDirection::Asc)
            .await
            .unwrap();
        assert_eq!(
            std::fs::read_to_string(fixture.path("games")).unwrap(),
            source
        );
        assert_eq!(
            whites_by_id(&fixture),
            [(1, "Alpha".to_owned()), (2, "Bravo".to_owned())]
        );
    }

    #[tokio::test]
    async fn a_linked_renumber_keeps_line_endings_and_tagless_games_separate() {
        let fixture = Fixture::new();
        // A tagless first game, then CRLF games; the tagless game sorts last by White ("?").
        let source = format!(
            "1. d4 d5 *\r\n\r\n{}{}",
            white_game("Bravo", "\r\n"),
            white_game("Alpha", "\r\n")
        );
        fixture.create("games", &source, WorkspaceFileType::Game);
        let collection = fixture.list().pop().unwrap();
        let before = fixture.rows(&collection).len();
        reorder(&fixture, &collection, SortDirection::Desc)
            .await
            .unwrap();
        let written = std::fs::read_to_string(fixture.path("games")).unwrap();
        assert!(
            !written.contains("\n\n\n") && written.contains("\r\n\r\n"),
            "{written:?}"
        );
        // The tagless game, written after another one, got a tag line and stayed its own game.
        assert_eq!(fixture.rows(&fixture.list().pop().unwrap()).len(), before);
        assert!(
            written.contains("[Event \"?\"]\r\n\r\n1. d4 d5 *")
                || written.starts_with("1. d4 d5 *"),
            "{written:?}"
        );
    }

    #[tokio::test]
    async fn a_linked_renumber_keeps_a_one_line_tagged_first_game_separate() {
        let fixture = Fixture::new();
        // Tags and moves on one line: the scanner starts the first game on any line, a later one
        // only on a tag line, which this is not.
        let source = format!(
            "[White \"Zulu\"] [Black \"B\"] [Result \"*\"] 1. d4 d5 *\n\n{}",
            white_game("Alpha", "\n")
        );
        fixture.create("games", &source, WorkspaceFileType::Game);
        let collection = fixture.list().pop().unwrap();
        let before = fixture.rows(&collection).len();
        reorder(&fixture, &collection, SortDirection::Asc)
            .await
            .unwrap();
        let written = std::fs::read_to_string(fixture.path("games")).unwrap();
        assert!(
            written.ends_with(
                "[Event \"?\"]\n[White \"Zulu\"] [Black \"B\"] [Result \"*\"] 1. d4 d5 *\n\n"
            ),
            "{written:?}"
        );
        assert_eq!(fixture.rows(&fixture.list().pop().unwrap()).len(), before);
    }

    #[tokio::test]
    async fn a_failed_rebuild_after_a_linked_renumber_is_reported() {
        let fixture = Fixture::new();
        fixture.create(
            "games",
            &format!("{}{}", white_game("Bravo", "\n"), white_game("Alpha", "\n")),
            WorkspaceFileType::Game,
        );
        let collection = fixture.list().pop().unwrap();
        *fixture.service.rebuild_hook.lock().unwrap() = Some(Arc::new(|| {
            Err(Error::Conflict("injected rebuild failure".into()))
        }));
        let result = reorder(&fixture, &collection, SortDirection::Asc).await;
        *fixture.service.rebuild_hook.lock().unwrap() = None;
        // The file is rewritten; the failed rebuild is reported as a change that was made but
        // could not be completed, not as a success and not as a refusal.
        assert!(
            matches!(result, Err(Error::CommittedDurabilityUncertain(_))),
            "{result:?}"
        );
    }

    #[tokio::test]
    async fn a_linked_renumber_of_a_file_without_games_leaves_its_text() {
        let fixture = Fixture::new();
        let source = "\u{feff}; only a note\n\n";
        fixture.create("games", source, WorkspaceFileType::Game);
        let collection = fixture.list().pop().unwrap();
        let ordered = reorder(&fixture, &collection, SortDirection::Asc)
            .await
            .unwrap();
        assert!(ordered.is_empty());
        assert_eq!(
            std::fs::read_to_string(fixture.path("games")).unwrap(),
            source
        );
    }

    #[tokio::test]
    async fn a_linked_renumber_keeps_unreadable_games_after_the_ordered_ones() {
        let fixture = Fixture::new();
        let lost = unindexable_game(None, "kept verbatim");
        let source = format!(
            "{}{}{}",
            white_game("Bravo", "\n"),
            lost,
            white_game("Alpha", "\n")
        );
        fixture.create("games", &source, WorkspaceFileType::Game);
        let collection = fixture.list().pop().unwrap();
        assert_eq!(collection.omitted, 1);
        reorder(&fixture, &collection, SortDirection::Asc)
            .await
            .unwrap();
        assert_eq!(
            std::fs::read_to_string(fixture.path("games")).unwrap(),
            format!(
                "{}{}{}",
                white_game("Alpha", "\n"),
                white_game("Bravo", "\n"),
                lost
            )
        );
    }

    #[tokio::test]
    async fn a_linked_renumber_saves_a_version_every_time() {
        let fixture = Fixture::new();
        fixture.create(
            "games",
            &format!("{}{}", white_game("Bravo", "\n"), white_game("Alpha", "\n")),
            WorkspaceFileType::Game,
        );
        let collection = fixture.list().pop().unwrap();
        let store = fixture.version_history();
        reorder(&fixture, &collection, SortDirection::Asc)
            .await
            .unwrap();
        // A second renumber inside the throttle window still saves the file before it.
        reorder(&fixture, &collection, SortDirection::Desc)
            .await
            .unwrap();
        let key = collection.file.path_ref().id.clone();
        assert_eq!(store.list(&key).unwrap().len(), 2);
    }

    #[test]
    fn a_linked_selection_exports_the_file_text_in_list_order() {
        let fixture = Fixture::new();
        let noted = game(None, "e4 e5", "a comment that stays");
        fixture.create(
            "games",
            &format!(
                "{noted}{}{}",
                white_game("Bravo", "\n"),
                white_game("Alpha", "\n")
            ),
            WorkspaceFileType::Game,
        );
        let collection = fixture.list().pop().unwrap();
        let ids = whites_by_id(&fixture);
        let id_of = |white: &str| ids.iter().find(|(_, name)| name == white).unwrap().0;
        let selection = crate::db::GameSelection {
            query: crate::db::GameListQuery {
                options: Some(QueryOptions {
                    skip_count: true,
                    page: Some(1),
                    page_size: Some(25),
                    sort: GameSort::White,
                    direction: SortDirection::Asc,
                }),
                ..crate::db::GameListQuery::default()
            },
            games: crate::db::SelectedGames::Only {
                ids: vec![id_of("Player"), id_of("Alpha")],
            },
        };
        let exported = fixture.create("selection", "", WorkspaceFileType::Other);
        export_to_pgn_blocking(
            &fixture.state.pgn_path_authority,
            &fixture.state.database_repository,
            collection.database.clone().unwrap(),
            exported,
            Some(selection.into_query().unwrap()),
            &CancellationToken::new(),
        )
        .unwrap();
        let text = std::fs::read_to_string(fixture.path("selection")).unwrap();
        // White order: Alpha before Player; the comment of the file's text comes along.
        let alpha = text.find("[White \"Alpha\"]").unwrap();
        let player = text.find("{a comment that stays}").unwrap();
        assert!(alpha < player, "{text}");
        assert!(!text.contains("Bravo"), "{text}");
    }
}
