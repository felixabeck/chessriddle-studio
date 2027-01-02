const SECTION_GAMES: [&str; 4] = [
    "[Event \"A\"]\n[Section \"First\"]\n\n1. e4 *\n\n",
    "[Event \"B\"]\n\n1. d4 *\n\n",
    "[Event \"C\"]\n[Section \"Second\"]\n\n1. c4 *\n\n",
    "[Event \"D\"]\n\n1. Nf3 *\n\n",
];

const UNCLOSED_COMMENT_GAMES: [&str; 2] = [
    "[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 { open\n",
    "[Event \"A\"]\n\n1. e4 } *\n\n[Event \"B\"]\n\n1. d4 { open\n",
];

fn ranges_with_closed_final_comment(input: &str) -> Vec<GameRange> {
    let mut closed = input.as_bytes().to_vec();
    assert_eq!(closed.pop(), Some(b'\n'));
    closed.push(b'}');
    let games = scan_games(std::io::Cursor::new(closed)).unwrap();
    assert_eq!(games.len(), 2);
    assert_eq!(games[1].end, input.len() as u64);
    games
}

fn movement(kind: GameMoveKind, source: i32, before: i32, below_heading: bool) -> PgnLineMove {
    PgnLineMove {
        kind,
        source,
        before,
        below_heading,
    }
}

fn moved_bytes(input: &[u8], movement: PgnLineMove) -> (GameMoveResult, Vec<u8>) {
    let mut source = std::io::Cursor::new(input);
    let ranges = scan_games(&mut source).unwrap();
    let mut prepared =
        prepare_move(&mut source, &ranges, &movement, &CancellationToken::new()).unwrap();
    let mut output = Vec::new();
    if prepared.result.changed {
        output.extend_from_slice(&input[..prepared.target.start as usize]);
        prepared
            .replacement
            .as_file_mut()
            .seek(SeekFrom::Start(0))
            .unwrap();
        prepared.replacement.read_to_end(&mut output).unwrap();
        output.extend_from_slice(&input[prepared.target.end as usize..]);
    } else {
        output.extend_from_slice(input);
    }
    (prepared.result, output)
}

#[test]
fn move_token_rules_keep_headings_at_gaps_and_sections_intact() {
    use GameMoveKind::{Line, Section};
    let headings = vec![
        Some(b"A".to_vec()),
        None,
        Some(b"B".to_vec()),
        None,
        None,
        Some(vec![]),
    ];
    for (movement, expected_order, expected_owners) in [
        (
            movement(Line, 0, 2, false),
            vec![1, 0, 2, 3, 4, 5],
            vec![Some(0), None, Some(2), None, None, Some(5)],
        ),
        (
            movement(Line, 0, 2, true),
            vec![1, 0, 2, 3, 4, 5],
            vec![Some(0), Some(2), None, None, None, Some(5)],
        ),
        (
            movement(Line, 1, 0, false),
            vec![1, 0, 2, 3, 4, 5],
            vec![None, Some(0), Some(2), None, None, Some(5)],
        ),
        (
            movement(Line, 1, 0, true),
            vec![1, 0, 2, 3, 4, 5],
            vec![Some(0), None, Some(2), None, None, Some(5)],
        ),
        (
            movement(Section, 2, 6, false),
            vec![0, 1, 5, 2, 3, 4],
            vec![Some(0), None, Some(5), Some(2), None, None],
        ),
        (
            movement(Section, 2, 0, false),
            vec![2, 3, 4, 0, 1, 5],
            vec![Some(2), None, None, Some(0), None, Some(5)],
        ),
    ] {
        assert_eq!(
            move_tokens(&headings, &movement).unwrap(),
            (expected_order, expected_owners)
        );
    }
    for movement in [
        movement(Line, -1, 0, false),
        movement(Line, 6, 0, false),
        movement(Line, 0, 7, false),
        movement(Line, 0, 1, true),
        movement(Line, 0, 6, true),
        movement(Section, 1, 0, false),
        movement(Section, 2, 3, false),
        movement(Section, 2, 2, true),
    ] {
        assert!(matches!(
            move_tokens(&headings, &movement),
            Err(Error::InvalidInput(_))
        ));
    }
    let adjacent = vec![Some(b"A".to_vec()), Some(b"B".to_vec()), None];
    assert_eq!(
        move_tokens(&adjacent, &movement(Line, 0, 3, false)).unwrap(),
        (vec![1, 2, 0], vec![Some(1), None, None])
    );
}

#[test]
fn move_joins_preserve_bom_crlf_comments_headerless_and_final_bytes() {
    for eol in ["\n", "\r\n"] {
        for first in [
            "[Event \"A\"]\n\n1. e4 {\n[Section \"comment\"]\n} *\n\n",
            "[Event \"A\"]\n\n",
            "1. e4 *\n\n",
        ] {
            for last in [
                "[Event \"B\"]\n\n1. d4 *",
                "[Event \"B\"]",
                "[Event \"B\"]\n",
                "[Event \"B\"]\n\n",
            ] {
                let input = format!(
                    "\u{feff}{}{}",
                    first.replace('\n', eol),
                    last.replace('\n', eol)
                );
                let (result, output) =
                    moved_bytes(input.as_bytes(), movement(GameMoveKind::Line, 1, 0, false));
                assert!(result.changed);
                assert_eq!(result.order, vec![1, 0]);
                assert!(output.starts_with(&[0xef, 0xbb, 0xbf]));
                assert_eq!(
                    output
                        .windows(3)
                        .filter(|bytes| *bytes == [0xef, 0xbb, 0xbf])
                        .count(),
                    1
                );
                let joined = String::from_utf8(output).unwrap();
                assert!(joined.starts_with(&format!("\u{feff}{}", last.replace('\n', eol))));
                if first.starts_with("1.") {
                    assert!(joined.contains(&format!("[Event \"?\"]{eol}1. e4")));
                } else {
                    assert!(joined.ends_with(&first.replace('\n', eol)));
                }
                assert_eq!(scan_games(std::io::Cursor::new(joined)).unwrap().len(), 2);
            }
        }
    }
}

#[test]
fn move_transfers_raw_heading_values_and_reports_the_entire_changed_span() {
    let input = b"[Event \"A\"]\n[Section \"  a\\\"b\\\\c  \"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n\n[Event \"C\"]\n[Section \"\"]\n\n*\n";
    let (result, output) = moved_bytes(input, movement(GameMoveKind::Line, 0, 2, true));
    assert_eq!(
        result,
        GameMoveResult {
            changed: true,
            start: 0,
            order: vec![1, 0, 2]
        }
    );
    let text = String::from_utf8(output).unwrap();
    assert!(text.starts_with("[Event \"B\"]\n[Section \"  a\\\"b\\\\c  \"]\n"));
    assert!(text.contains("[Event \"A\"]\n[Section \"\"]\n"));
    assert!(!text[text.find("[Event \"C\"]").unwrap()..].contains("[Section"));
}

#[test]
fn move_identical_output_and_token_drops_are_noops_without_a_permutation() {
    let input = b"[Event \"A\"]\n\n*\n\n[Event \"A\"]\n\n*\n\n";
    for movement in [
        movement(GameMoveKind::Line, 0, 0, false),
        movement(GameMoveKind::Line, 0, 1, false),
        movement(GameMoveKind::Line, 0, 2, false),
    ] {
        let (result, output) = moved_bytes(input, movement);
        assert!(!result.changed);
        assert!(result.order.is_empty());
        assert_eq!(output, input);
    }
    let input = b"[Section \"A\"]\n\n*\n\n[Section \"B\"]\n\n*\n";
    let (result, output) = moved_bytes(input, movement(GameMoveKind::Section, 0, 1, false));
    assert!(!result.changed);
    assert_eq!(output, input);
}

#[test]
fn move_transfers_the_last_duplicate_section_tag() {
    let input = b"[Event \"A\"]\n[Section \"A\"]\n[Section \"B\"]\n\n1. e4 *\n\n[Event \"C\"]\n\n1. d4 *\n\n";
    let (result, output) = moved_bytes(input, movement(GameMoveKind::Line, 0, 2, false));
    assert_eq!(result.order, vec![1, 0]);
    assert_eq!(
        String::from_utf8(output).unwrap(),
        "[Event \"C\"]\n[Section \"B\"]\n\n1. d4 *\n\n[Event \"A\"]\n\n1. e4 *\n\n"
    );
}

#[test]
fn move_preserves_same_line_header_and_moves_with_a_scannable_first_line() {
    let input = b"[Event \"A\"] 1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n";
    let (result, output) = moved_bytes(input, movement(GameMoveKind::Line, 0, 2, false));
    assert_eq!(result.order, vec![1, 0]);
    assert_eq!(
        output,
        b"[Event \"B\"]\n\n1. d4 *\n\n[Event \"?\"]\n[Event \"A\"] 1. e4 *\n\n"
    );
    assert_eq!(scan_games(std::io::Cursor::new(output)).unwrap().len(), 2);
}

#[test]
fn move_preserves_non_ascii_whitespace_before_a_header() {
    let input = "\u{00a0}[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n";
    let (result, output) = moved_bytes(input.as_bytes(), movement(GameMoveKind::Line, 0, 2, false));
    assert_eq!(result.order, vec![1, 0]);
    assert_eq!(
        String::from_utf8(output).unwrap(),
        "[Event \"B\"]\n\n1. d4 *\n\n[Event \"?\"]\n\u{00a0}[Event \"A\"]\n\n1. e4 *\n\n"
    );
}

#[test]
fn prepare_section_move_preserves_every_game_in_each_section() {
    let (result, output) = moved_bytes(
        SECTION_GAMES.concat().as_bytes(),
        movement(GameMoveKind::Section, 0, 4, false),
    );
    assert_eq!(result.order, vec![2, 3, 0, 1]);
    assert_eq!(result.start, 0);
    assert_eq!(
        output,
        [
            SECTION_GAMES[2],
            SECTION_GAMES[3],
            SECTION_GAMES[0],
            SECTION_GAMES[1]
        ]
        .concat()
        .as_bytes()
    );
}

#[test]
fn move_streams_spans_larger_than_the_single_game_limit() {
    let body = format!("[Event \"A\"]\n\n{{{}}} *\n\n", "x".repeat(700_000));
    let input = format!("{}[Event \"Z\"]\n\n*", body.repeat(16));
    let (result, output) =
        moved_bytes(input.as_bytes(), movement(GameMoveKind::Line, 16, 0, false));
    assert!(result.changed);
    assert_eq!(result.order.len(), 17);
    assert_eq!(scan_games(std::io::Cursor::new(output)).unwrap().len(), 17);
}

#[test]
fn move_boundary_validation_refuses_equal_count_shifted_offsets() {
    let games = [
        GameRange { start: 0, end: 10 },
        GameRange { start: 10, end: 20 },
        GameRange { start: 20, end: 30 },
        GameRange { start: 30, end: 40 },
    ];
    let actual = [
        GameRange { start: 0, end: 10 },
        GameRange { start: 10, end: 23 },
        GameRange { start: 23, end: 35 },
        GameRange { start: 35, end: 45 },
    ];
    let target = GameRange { start: 10, end: 30 };
    let validate =
        |actual: &[GameRange]| validate_move_boundaries(actual, &games, 1, &[10, 23], target, 25);
    validate(&actual).unwrap();
    for index in 0..actual.len() {
        let mut shifted = actual;
        shifted[index].start += 1;
        assert_eq!(shifted.len(), games.len());
        assert!(matches!(
            validate(&shifted),
            Err(Error::InvalidInput(message)) if message == "move would change PGN game boundaries"
        ));
    }
}

#[test]
fn prepare_move_refuses_unclosed_or_swallowed_game_boundaries() {
    for (index, input) in UNCLOSED_COMMENT_GAMES.iter().enumerate() {
        let games = ranges_with_closed_final_comment(input);
        let mut source = std::io::Cursor::new(input.as_bytes());
        let result = prepare_move(
            &mut source,
            &games,
            &movement(GameMoveKind::Line, 1, 0, false),
            &CancellationToken::new(),
        );
        if index == 0 {
            assert!(
                matches!(result, Err(Error::Io(error)) if error.kind() == io::ErrorKind::InvalidData)
            );
        } else {
            assert!(
                matches!(result, Err(Error::InvalidInput(message)) if message == "move would change PGN game boundaries")
            );
        }
    }
}

#[cfg(unix)]
#[tokio::test]
async fn move_command_refuses_unclosed_or_swallowed_boundaries_without_publication() {
    use crate::infra::path_authority::{PathAuthority, PathOperation};

    for (index, input) in UNCLOSED_COMMENT_GAMES.iter().enumerate() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("boundaries.pgn");
        std::fs::write(&path, input).unwrap();
        let mut authority =
            PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap();
        let handle = promote_pgn_file(&mut authority, &path);
        let app = mock_app();
        let state = app.state::<AppState>();
        state.pgn_path_authority.install(authority).unwrap();
        let resolved = resolve_pgn(&state, &handle, PathOperation::WritePgn).unwrap();
        let snapshot = resolved.pgn_snapshot().unwrap();
        let revision = revision_string(&snapshot);
        state
            .pgn_repository
            .retain_if_within_budget(
                snapshot_key(&snapshot),
                ranges_with_closed_final_comment(input).into(),
                RangeRetention::EvictOthers,
            )
            .unwrap();
        let result = move_games_core(
            state.operations.accept("move_games").unwrap(),
            resolved,
            movement(GameMoveKind::Line, 1, 0, false),
            revision,
            state.pgn_repository.clone(),
            PgnCapabilityRebind::new(state.pgn_path_authority.clone(), &handle),
        )
        .await;
        if index == 0 {
            assert!(
                matches!(result, Err(Error::Io(error)) if error.kind() == io::ErrorKind::InvalidData)
            );
        } else {
            assert!(
                matches!(result, Err(Error::InvalidInput(message)) if message == "move would change PGN game boundaries")
            );
        }
        assert_eq!(std::fs::read(&path).unwrap(), input.as_bytes());
    }
}

#[cfg(unix)]
#[tokio::test]
async fn practice_finalization_preserves_publication_outcomes_and_error_mapping() {
    use crate::{
        error::DurabilityStage,
        infra::path_authority::{ensure_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot},
    };
    for outcome in 0..4 {
        for finalizer_fails in [false, true] {
            let temp = tempfile::tempdir().unwrap();
            let directory = ensure_app_owned_default_dir(
                &AppDataDir::for_test(temp.path()),
                AppOwnedDefaultRoot::Practice,
            )
            .unwrap();
            let publication = match outcome {
                0 => Ok(()),
                1 => Err(Error::CommittedDurabilityUncertain(
                    DurabilityStage::PgnEdit,
                )),
                2 => Err(Error::CommittedDurabilityUncertain(
                    DurabilityStage::PgnCapabilityRebind,
                )),
                _ => Err(Error::StaleGame),
            };
            let observed = Arc::new(std::sync::Mutex::new(None));
            let called = observed.clone();
            let result = finalize_practice_mutation(
                publication,
                Some((Arc::new(directory), "file".into())),
                Some("pending".into()),
                "delete",
                move |_, file_id, pending_id, landed| {
                    assert_eq!((file_id, pending_id), ("file", "pending"));
                    *called.lock().unwrap() = Some(landed);
                    if finalizer_fails {
                        Err(Error::Conflict("finalizer failed".into()))
                    } else {
                        Ok(())
                    }
                },
            )
            .await;
            assert_eq!(
                *observed.lock().unwrap(),
                match outcome {
                    1 => None,
                    3 => Some(false),
                    _ => Some(true),
                }
            );
            match (outcome, finalizer_fails) {
                (1, _) => assert!(matches!(
                    result,
                    Err(Error::CommittedDurabilityUncertain(
                        DurabilityStage::PgnEdit
                    ))
                )),
                (3, true) => assert!(
                    matches!(result, Err(Error::Conflict(message)) if message == "finalizer failed")
                ),
                (_, true) => assert!(matches!(
                    result,
                    Err(Error::CommittedDurabilityUncertain(
                        DurabilityStage::PracticeState
                    ))
                )),
                (0, false) => result.unwrap(),
                (2, false) => assert!(matches!(
                    result,
                    Err(Error::CommittedDurabilityUncertain(
                        DurabilityStage::PgnCapabilityRebind
                    ))
                )),
                _ => assert!(matches!(result, Err(Error::StaleGame))),
            }
        }
    }
}

#[cfg(unix)]
#[tokio::test]
async fn reorder_journal_is_durable_before_section_move_publication() {
    use crate::infra::{
        fs::{AtomicFileFaultPoint, AtomicWriterInjector},
        path_authority::{
            ensure_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot, AuthorizedDir,
            PathAuthority, PathOperation,
        },
    };
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Mutex,
    };

    struct JournalProbe {
        points: Mutex<Vec<AtomicFileFaultPoint>>,
        fail_at: Option<AtomicFileFaultPoint>,
    }
    impl AtomicWriterInjector for JournalProbe {
        fn inject(&self, point: AtomicFileFaultPoint) -> io::Result<()> {
            self.points.lock().unwrap().push(point);
            if self.fail_at == Some(point) {
                return Err(io::Error::other("journal durability failure"));
            }
            Ok(())
        }
    }
    struct PublicationProbe {
        journal: Arc<JournalProbe>,
        practice: Arc<AuthorizedDir>,
        file_id: String,
        path: std::path::PathBuf,
        renames: AtomicUsize,
    }
    impl AtomicWriterInjector for PublicationProbe {
        fn inject(&self, point: AtomicFileFaultPoint) -> io::Result<()> {
            if point == AtomicFileFaultPoint::Rename && self.renames.load(Ordering::SeqCst) == 0 {
                assert_eq!(
                    std::fs::read_to_string(&self.path).unwrap(),
                    SECTION_GAMES.concat()
                );
                assert!(
                    crate::practice::has_pending_reorder(&self.practice, &self.file_id).unwrap()
                );
                let points = self.journal.points.lock().unwrap();
                let file_sync = points
                    .iter()
                    .position(|point| *point == AtomicFileFaultPoint::FileSync)
                    .unwrap();
                let parent_sync = points
                    .iter()
                    .position(|point| *point == AtomicFileFaultPoint::ParentSync)
                    .unwrap();
                assert!(file_sync < parent_sync);
                assert!(self.journal.fail_at.is_none());
                self.renames.fetch_add(1, Ordering::SeqCst);
            }
            Ok(())
        }
    }

    for fail_at in [
        None,
        Some(AtomicFileFaultPoint::FileSync),
        Some(AtomicFileFaultPoint::ParentSync),
    ] {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("sections.pgn");
        std::fs::write(&path, SECTION_GAMES.concat()).unwrap();
        let mut authority =
            PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap();
        let handle = promote_pgn_file(&mut authority, &path);
        let app = mock_app();
        let state = app.state::<AppState>();
        state.pgn_path_authority.install(authority).unwrap();
        let practice = ensure_app_owned_default_dir(
            &AppDataDir::for_test(directory.path()),
            AppOwnedDefaultRoot::Practice,
        )
        .unwrap();
        state.pgn_repository.initialize_practice(practice).unwrap();
        let practice = state
            .pgn_repository
            .inner()
            .unwrap()
            .practice_directory
            .clone()
            .unwrap();
        let journal = Arc::new(JournalProbe {
            points: Mutex::new(vec![]),
            fail_at,
        });
        state
            .pgn_repository
            .inner()
            .unwrap()
            .reorder_journal_injector = Some(journal.clone());
        let publication = Arc::new(PublicationProbe {
            journal,
            practice: practice.clone(),
            file_id: handle.path_ref().id.clone(),
            path: path.clone(),
            renames: AtomicUsize::new(0),
        });
        state
            .pgn_repository
            .set_atomic_file_injector(Some(publication.clone()))
            .unwrap();
        let revision = revision_string(
            &resolve_pgn(&state, &handle, PathOperation::ReadPgn)
                .unwrap()
                .pgn_snapshot()
                .unwrap(),
        );
        let result = move_games(
            handle,
            movement(GameMoveKind::Section, 0, 4, false),
            revision,
            app.state(),
        )
        .await;
        if fail_at.is_some() {
            assert!(result.is_err());
            if fail_at == Some(AtomicFileFaultPoint::ParentSync) {
                assert!(matches!(
                    result,
                    Err(Error::CommittedDurabilityUncertain(
                        crate::error::DurabilityStage::PracticeState
                    ))
                ));
            }
            assert_eq!(publication.renames.load(Ordering::SeqCst), 0);
            assert_eq!(
                std::fs::read_to_string(&path).unwrap(),
                SECTION_GAMES.concat()
            );
        } else {
            assert_eq!(
                result.unwrap(),
                GameMoveResult {
                    changed: true,
                    start: 0,
                    order: vec![2, 3, 0, 1]
                }
            );
            assert_eq!(publication.renames.load(Ordering::SeqCst), 1);
            assert_eq!(
                std::fs::read_to_string(&path).unwrap(),
                [
                    SECTION_GAMES[2],
                    SECTION_GAMES[3],
                    SECTION_GAMES[0],
                    SECTION_GAMES[1]
                ]
                .concat()
            );
            assert!(!crate::practice::has_pending_structural_mutation(
                &practice,
                &publication.file_id
            )
            .unwrap());
        }
    }
}

#[cfg(unix)]
#[tokio::test]
async fn move_command_pins_revision_and_recovers_uncertain_publication_with_practice() {
    use crate::infra::path_authority::{
        ensure_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot, PathAuthority, PathOperation,
    };
    for uncertain in [false, true] {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("move.pgn");
        let original = "[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n";
        std::fs::write(&path, original).unwrap();
        let mut authority =
            PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap();
        let handle = promote_pgn_file(&mut authority, &path);
        let app = mock_app();
        let state = app.state::<AppState>();
        state.pgn_path_authority.install(authority).unwrap();
        let practice = ensure_app_owned_default_dir(
            &AppDataDir::for_test(directory.path()),
            AppOwnedDefaultRoot::Practice,
        )
        .unwrap();
        let id = handle.path_ref().id.clone();
        crate::practice::sync_practice_positions_in(
            &practice,
            &id,
            0,
            0,
            0,
            r#"{"positions":[{"fen":"start"}]}"#,
        )
        .unwrap();
        let deck = crate::practice::load_practice_deck_in(&practice, &id, 0)
            .unwrap()
            .unwrap();
        state.pgn_repository.initialize_practice(practice).unwrap();
        let practice = state
            .pgn_repository
            .inner()
            .unwrap()
            .practice_directory
            .clone()
            .unwrap();
        let revision = revision_string(
            &resolve_pgn(&state, &handle, PathOperation::ReadPgn)
                .unwrap()
                .pgn_snapshot()
                .unwrap(),
        );
        let refused = move_games(
            handle.clone(),
            movement(GameMoveKind::Line, 0, 2, false),
            "stale".into(),
            app.state(),
        )
        .await;
        assert!(matches!(refused, Err(Error::StaleGame)));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
        if uncertain {
            state
                .pgn_repository
                .set_atomic_file_injector(Some(Arc::new(crate::infra::fs::ParentSyncFault("move"))))
                .unwrap();
        }
        let result = move_games(
            handle.clone(),
            movement(GameMoveKind::Line, 0, 2, false),
            revision,
            app.state(),
        )
        .await;
        if uncertain {
            assert!(matches!(
                result,
                Err(Error::CommittedDurabilityUncertain(
                    crate::error::DurabilityStage::PgnEdit
                ))
            ));
            assert!(crate::practice::has_pending_structural_mutation(&practice, &id).unwrap());
            state.pgn_repository.set_atomic_file_injector(None).unwrap();
            let landed = std::fs::read(&path).unwrap();
            std::fs::write(&path, "unknown bytes").unwrap();
            assert!(matches!(
                resolve_practice_pending(
                    state.pgn_path_authority.clone(),
                    id.clone(),
                    state.pgn_repository.clone(),
                    practice.clone()
                )
                .await,
                Err(Error::Conflict(_))
            ));
            assert!(crate::practice::has_pending_structural_mutation(&practice, &id).unwrap());
            std::fs::write(&path, landed).unwrap();
            resolve_practice_pending(
                state.pgn_path_authority.clone(),
                id.clone(),
                state.pgn_repository.clone(),
                practice.clone(),
            )
            .await
            .unwrap();
        } else {
            assert_eq!(result.unwrap().order, vec![1, 0]);
        }
        let loaded = crate::practice::load_mapped_practice_deck_in(&practice, &id, 1).unwrap();
        assert_eq!(loaded.deck.unwrap(), deck);
        assert!(!crate::practice::has_pending_structural_mutation(&practice, &id).unwrap());
    }
}

fn with_section(pgn: &str, section: Option<&str>) -> String {
    let value = section.map(|section| escaped_section(section).unwrap());
    String::from_utf8(
        edit_tag_pair(
            pgn.as_bytes(),
            "Section",
            value.as_deref().map(str::as_bytes),
        )
        .unwrap(),
    )
    .unwrap()
}

#[test]
fn section_editor_preserves_the_renderer_byte_expectations() {
    let game = "[Event \"A\"]\n[White \"1.d4\"]\n\n1. d4 f5 { [%csl Gd4] keep } *\n\n";
    assert_eq!(with_section(game, Some("mit g3")), "[Event \"A\"]\n[White \"1.d4\"]\n[Section \"mit g3\"]\n\n1. d4 f5 { [%csl Gd4] keep } *\n\n");
    assert!(with_section(game, Some("")).contains("[Section \"\"]\n\n1. d4"));
    let twice = with_section(&with_section(game, Some("old")), Some("new"));
    assert_eq!(twice.matches("[Section ").count(), 1);
    assert!(twice.contains("[Section \"new\"]"));
    assert_eq!(with_section(&with_section(game, Some("x")), None), game);
    assert_eq!(with_section(game, None), game);
    assert!(with_section(game, Some("a\"b\\c")).contains("[Section \"a\\\"b\\\\c\"]"));
    let moves = "[Event \"A\"]\n\n1. e4 {\n[Section \"inside\"]\n} *\n";
    assert_eq!(with_section(moves, None), moves);
    let header = "[Event \"A\"] {\n[Section \"keep\"]\n}\n1. e4 *\n";
    assert_eq!(with_section(header, None), header);
    let leading = "[Section \"old\"] [White \"Alice\"]\n[Black \"Bob\"]\n\n1. e4 *\n";
    let escaped = "[Event \"A\"]\n% note\n[Section \"old\"]\n\n1. e4 *\n";
    let renamed = with_section(escaped, Some("new"));
    assert_eq!(renamed.matches("[Section ").count(), 1);
    assert!(renamed.contains("[Section \"new\"]"));
    for (input, section, expected) in [
        (
            "[Event \"A\"]\r\n\r\n1. e4 *\r\n",
            Some("s"),
            "[Event \"A\"]\r\n[Section \"s\"]\r\n\r\n1. e4 *\r\n",
        ),
        (
            moves,
            Some("s"),
            "[Event \"A\"]\n[Section \"s\"]\n\n1. e4 {\n[Section \"inside\"]\n} *\n",
        ),
        (
            header,
            Some("s"),
            "[Event \"A\"]\n[Section \"s\"]\n{\n[Section \"keep\"]\n}\n1. e4 *\n",
        ),
        (
            "[Event \"A\"]\n[White \"Alice\"] 1. e4 *\n",
            Some("x"),
            "[Event \"A\"]\n[White \"Alice\"]\n[Section \"x\"]\n1. e4 *\n",
        ),
        (
            leading,
            None,
            "[White \"Alice\"]\n[Black \"Bob\"]\n\n1. e4 *\n",
        ),
        (
            leading,
            Some("new"),
            "[White \"Alice\"]\n[Black \"Bob\"]\n[Section \"new\"]\n\n1. e4 *\n",
        ),
        (
            "[White \"Alice\"] [Section \"a\\\"b\"]\n\n1. e4 *\n",
            None,
            "[White \"Alice\"]\n\n1. e4 *\n",
        ),
        (escaped, None, "[Event \"A\"]\n% note\n\n1. e4 *\n"),
        (
            "[Section \"B\"]\n\n1. d4 *\n",
            None,
            "[Event \"?\"]\n\n1. d4 *\n",
        ),
        ("[Section \"x\"]\n", None, "[Event \"?\"]\n"),
        (
            "[Section \"x\"]\n[Event \"B\"] 1. d4 *\n",
            None,
            "[Event \"?\"]\n[Event \"B\"] 1. d4 *\n",
        ),
        (
            "[Section \"x\"]\n[Event \"B\"] [Site \"S\"]\n\n1. d4 *\n",
            None,
            "[Event \"B\"] [Site \"S\"]\n\n1. d4 *\n",
        ),
        (
            "[Section \"x\"]\n{note} [Event \"B\"]\n\n1. d4 *\n",
            None,
            "[Event \"?\"]\n{note} [Event \"B\"]\n\n1. d4 *\n",
        ),
        (
            "[Section \"x\"]\n[Bad-Name \"B\"]\n\n1. d4 *\n",
            None,
            "[Event \"?\"]\n[Bad-Name \"B\"]\n\n1. d4 *\n",
        ),
        ("1. e4 *\n", Some("s"), "[Section \"s\"]\n\n1. e4 *\n"),
        ("1. e4 *\n", None, "1. e4 *\n"),
        (
            "[Section \"B\"]\n\n1. d4 *\n",
            Some("C"),
            "[Section \"C\"]\n\n1. d4 *\n",
        ),
        (
            "[Event \"A\"]",
            Some("s"),
            "[Event \"A\"]\n[Section \"s\"]\n",
        ),
    ] {
        assert_eq!(
            with_section(input, section),
            expected,
            "{input:?}, {section:?}"
        );
    }
}

#[test]
fn section_editor_normalizes_names_and_transfers_raw_values() {
    assert_eq!(
        escaped_section(" \t a\r\n b\u{a0}\u{feff} c  ").unwrap(),
        "a b c"
    );
    assert_eq!(
        escaped_section(&format!("  a\t b {}", "c".repeat(200))).unwrap(),
        format!("a b {}", "c".repeat(76))
    );
    assert_eq!(escaped_section("   ").unwrap(), "");
    assert_eq!(escaped_section("a\u{85}b").unwrap(), "a\u{85}b");
    assert_eq!(escaped_section(&"😀".repeat(50)).unwrap(), "😀".repeat(40));
    assert!(matches!(
        escaped_section(&format!("{}😀", "a".repeat(79))),
        Err(Error::InvalidInput(_))
    ));
    let raw = b"  a\\\"b\\\\c  ";
    assert_eq!(
        edit_tag_pair(b"[Event \"A\"]\n\n*\n", "Section", Some(raw)).unwrap(),
        b"[Event \"A\"]\n[Section \"  a\\\"b\\\\c  \"]\n\n*\n"
    );
    assert_eq!(
        with_section("[Section \"a\"]\n[Section \"b\"]\n\n*\n", Some("c")),
        "[Section \"c\"]\n\n*\n"
    );
}

fn renamed(pgn: &str, names: GameNamesEdit) -> String {
    String::from_utf8(TagEdit::Names(names).apply(pgn.as_bytes()).unwrap()).unwrap()
}

#[test]
fn renaming_edits_name_tags_in_place_and_keeps_the_rest() {
    let game = "[Event \"Rep\"]\r\n[White \"1.d4 mit g3\"]\r\n[Black \"6.c4\"]\r\n[Section \"S\"]\r\n\r\n1. d4 { [%csl Gd4] keep } f5 *\r\n";
    let names = |white: Option<&str>, black: Option<&str>, event: Option<&str>| GameNamesEdit {
        white: white.map(str::to_owned),
        black: black.map(str::to_owned),
        event: event.map(str::to_owned),
    };
    // Each tag keeps its place, line endings and the moves stay as written.
    assert_eq!(
        renamed(game, names(Some("  Dutch \t g3 "), Some("a\"b\\c"), None)),
        game.replace("1.d4 mit g3", "Dutch g3")
            .replace("6.c4", "a\\\"b\\\\c")
    );
    // An absent name keeps its tag; an empty one is the unknown marker.
    assert_eq!(
        renamed(game, names(None, Some("   "), None)),
        game.replace("\"6.c4\"", "\"?\"")
    );
    assert_eq!(renamed(game, GameNamesEdit::default()), game);
    // A chapter named only by its Event is renamed there.
    assert_eq!(
        renamed(game, names(None, None, Some("New"))),
        game.replace("\"Rep\"", "\"New\"")
    );
    // A missing tag is added after the others, a repeated one is left once.
    assert_eq!(
        renamed("[Event \"A\"]\n\n1. e4 *\n", names(Some("W"), None, None)),
        "[Event \"A\"]\n[White \"W\"]\n\n1. e4 *\n"
    );
    assert_eq!(
        renamed(
            "[White \"a\"]\n[White \"b\"]\n\n1. e4 *\n",
            names(Some("c"), None, None)
        ),
        "[White \"c\"]\n\n1. e4 *\n"
    );
    // A tag-like text inside the moves is not a tag.
    let inside = "[Event \"A\"]\n[White \"x\"]\n\n1. e4 {\n[White \"inside\"]\n} *\n";
    assert_eq!(
        renamed(inside, names(Some("y"), None, None)),
        inside.replacen("\"x\"", "\"y\"", 1)
    );
    assert_eq!(
        escaped_game_name(&"n".repeat(300)).unwrap(),
        "n".repeat(MAX_GAME_NAME_UTF16_UNITS)
    );
}

#[test]
fn renaming_a_side_drops_its_fide_id_only_for_another_player() {
    let game = "[Event \"E\"]\n[White \"Kim \\\"K\\\" Lee\"]\n[Black \"Park, Su\"]\n[WhiteFideId \"11\"]\n[BlackFideId \"22\"]\n\n1. e4 *\n";
    let names = |white: Option<&str>, black: Option<&str>, event: Option<&str>| GameNamesEdit {
        white: white.map(str::to_owned),
        black: black.map(str::to_owned),
        event: event.map(str::to_owned),
    };
    assert_eq!(
        renamed(game, names(Some("Smith, John"), Some("Park, Su"), None)),
        game.replace("Kim \\\"K\\\" Lee", "Smith, John")
            .replace("[WhiteFideId \"11\"]\n", "")
    );
    assert_eq!(
        renamed(game, names(None, Some(""), None)),
        game.replace("Park, Su", "?")
            .replace("[BlackFideId \"22\"]\n", "")
    );
    assert_eq!(
        renamed(game, names(Some(" Kim \"K\" Lee "), None, Some("New"))),
        game.replace("\"E\"", "\"New\"")
    );
}

#[cfg(unix)]
#[tokio::test]
async fn rename_mutation_pins_stamp_and_revision() {
    use crate::infra::path_authority::{PathAuthority, PathOperation};
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("names.pgn");
    let original =
        "[Event \"A\"]\n[White \"Old\"]\n[Black \"Idea\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n";
    std::fs::write(&path, original).unwrap();
    let mut authority =
        PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap();
    let handle = promote_pgn_file(&mut authority, &path);
    let app = mock_app();
    let state = app.state::<AppState>();
    state.pgn_path_authority.install(authority).unwrap();
    let read = read_game_core(
        resolve_pgn(&state, &handle, PathOperation::ReadPgn).unwrap(),
        0,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .unwrap();
    let names = GameNamesEdit {
        white: Some("New".into()),
        black: Some("".into()),
        event: None,
    };
    for (n, stamp, revision) in [
        (0, "wrong".to_owned(), read.revision.clone()),
        (0, read.stamp.clone(), "wrong".to_owned()),
        (1, read.stamp.clone(), read.revision.clone()),
    ] {
        let result = set_game_names(
            handle.clone(),
            n,
            names.clone(),
            stamp,
            revision,
            app.state(),
        )
        .await;
        assert!(matches!(result, Err(Error::StaleGame)), "{result:?}");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
    }
    let written = set_game_names(
        handle.clone(),
        0,
        names,
        read.stamp,
        read.revision,
        app.state(),
    )
    .await
    .unwrap();
    assert_eq!(
        std::fs::read_to_string(&path).unwrap(),
        original
            .replace("\"Old\"", "\"New\"")
            .replace("\"Idea\"", "\"?\"")
    );
    let readback = read_game_core(
        resolve_pgn(&state, &handle, PathOperation::ReadPgn).unwrap(),
        0,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .unwrap();
    assert_eq!(written.stamp, Some(readback.stamp));
    assert_eq!(written.revision, Some(readback.revision));
}

#[cfg(unix)]
#[tokio::test]
async fn section_mutation_pins_stamp_and_revision_and_returns_readback_identity() {
    use crate::infra::path_authority::{PathAuthority, PathOperation};
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("section.pgn");
    let original = "\u{feff}[Event \"A\"]\r\n\r\n1. e4 *\r\n\r\n[Event \"A\"]\r\n\r\n1. e4 *\r\n";
    std::fs::write(&path, original).unwrap();
    let mut authority =
        PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap();
    let handle = promote_pgn_file(&mut authority, &path);
    let app = mock_app();
    let state = app.state::<AppState>();
    state.pgn_path_authority.install(authority).unwrap();
    let read = read_game_core(
        resolve_pgn(&state, &handle, PathOperation::ReadPgn).unwrap(),
        0,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .unwrap();
    for (n, stamp, revision) in [
        (0, "wrong".to_owned(), read.revision.clone()),
        (0, read.stamp.clone(), "wrong".to_owned()),
        (2, read.stamp.clone(), read.revision.clone()),
    ] {
        let result = set_game_section(
            handle.clone(),
            n,
            Some("x".into()),
            stamp,
            revision,
            app.state(),
        )
        .await;
        assert!(matches!(result, Err(Error::StaleGame)), "{result:?}");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
    }
    let written = set_game_section(
        handle.clone(),
        0,
        Some("  a\t b  ".into()),
        read.stamp,
        read.revision,
        app.state(),
    )
    .await
    .unwrap();
    let expected = original.replacen(
        "[Event \"A\"]\r\n",
        "[Event \"A\"]\r\n[Section \"a b\"]\r\n",
        1,
    );
    assert_eq!(std::fs::read_to_string(&path).unwrap(), expected);
    let readback = read_game_core(
        resolve_pgn(&state, &handle, PathOperation::ReadPgn).unwrap(),
        0,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .unwrap();
    assert_eq!(written.stamp, Some(readback.stamp));
    assert_eq!(written.revision, Some(readback.revision));
    let removed = set_game_section(
        handle,
        0,
        None,
        written.stamp.unwrap(),
        written.revision.unwrap(),
        app.state(),
    )
    .await
    .unwrap();
    assert!(removed.stamp.is_some());
    assert!(removed.revision.is_some());
    assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
}

#[cfg(unix)]
#[tokio::test]
async fn section_mutation_refuses_oversized_games_without_writing() {
    use crate::infra::path_authority::{PathAuthority, PathOperation};
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("oversized-section.pgn");
    let original = b"[Event \"A\"]\n\n1. e4 *\n";
    std::fs::write(&path, original).unwrap();
    let mut authority =
        PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap();
    let handle = promote_pgn_file(&mut authority, &path);
    let app = mock_app();
    let state = app.state::<AppState>();
    state.pgn_path_authority.install(authority).unwrap();
    let snapshot = resolve_pgn(&state, &handle, PathOperation::ReadPgn)
        .unwrap()
        .pgn_snapshot()
        .unwrap();
    let revision = revision_string(&snapshot);
    state
        .pgn_repository
        .retain_if_within_budget(
            snapshot_key(&snapshot),
            vec![GameRange {
                start: 0,
                end: MAX_PGN_BYTES as u64 + 1,
            }]
            .into(),
            RangeRetention::EvictOthers,
        )
        .unwrap();
    let result = set_game_section(
        handle,
        0,
        Some("x".into()),
        game_stamp(original),
        revision,
        app.state(),
    )
    .await;
    assert!(matches!(result, Err(Error::ResourceLimit(_))), "{result:?}");
    assert_eq!(std::fs::read(&path).unwrap(), original);
}

#[cfg(unix)]
#[tokio::test]
async fn orientation_mutation_inserts_replaces_and_leaves_other_games_byte_identical() {
    use crate::db::BoardOrientation;
    use crate::infra::path_authority::{PathAuthority, PathOperation};
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("orientation.pgn");
    let original = concat!(
        "\u{feff}[Event \"A\"]\r\n\r\n1. e4 *\r\n\r\n",
        "[Event \"B\"]\r\n[Orientation \"white\"]\r\n\r\n1. d4 *\r\n",
    );
    std::fs::write(&path, original).unwrap();
    let mut authority =
        PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap();
    let handle = promote_pgn_file(&mut authority, &path);
    let app = mock_app();
    let state = app.state::<AppState>();
    state.pgn_path_authority.install(authority).unwrap();
    let first = read_game_core(
        resolve_pgn(&state, &handle, PathOperation::ReadPgn).unwrap(),
        0,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .unwrap();
    let second = read_game_core(
        resolve_pgn(&state, &handle, PathOperation::ReadPgn).unwrap(),
        1,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .unwrap();
    let inserted = set_game_orientation(
        handle.clone(),
        0,
        BoardOrientation::Black,
        first.stamp,
        first.revision,
        app.state(),
    )
    .await
    .unwrap();
    assert!(inserted.stamp.is_some());
    assert!(inserted.revision.is_some());
    let after_insert = std::fs::read_to_string(&path).unwrap();
    assert_eq!(
        after_insert,
        concat!(
            "\u{feff}[Event \"A\"]\r\n[Orientation \"black\"]\r\n\r\n1. e4 *\r\n\r\n",
            "[Event \"B\"]\r\n[Orientation \"white\"]\r\n\r\n1. d4 *\r\n",
        ),
    );
    let second_after_insert = read_game_core(
        resolve_pgn(&state, &handle, PathOperation::ReadPgn).unwrap(),
        1,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .unwrap();
    assert_eq!(second_after_insert.pgn, second.pgn);
    let replaced = set_game_orientation(
        handle.clone(),
        1,
        BoardOrientation::Black,
        second_after_insert.stamp,
        second_after_insert.revision,
        app.state(),
    )
    .await
    .unwrap();
    assert!(replaced.stamp.is_some());
    assert_eq!(
        std::fs::read_to_string(&path).unwrap(),
        concat!(
            "\u{feff}[Event \"A\"]\r\n[Orientation \"black\"]\r\n\r\n1. e4 *\r\n\r\n",
            "[Event \"B\"]\r\n[Orientation \"black\"]\r\n\r\n1. d4 *\r\n",
        ),
    );
    let restored = set_game_orientation(
        handle,
        1,
        BoardOrientation::White,
        replaced.stamp.clone().unwrap(),
        replaced.revision.clone().unwrap(),
        app.state(),
    )
    .await
    .unwrap();
    assert!(restored.stamp.is_some());
    assert_eq!(
        std::fs::read_to_string(&path).unwrap(),
        concat!(
            "\u{feff}[Event \"A\"]\r\n[Orientation \"black\"]\r\n\r\n1. e4 *\r\n\r\n",
            "[Event \"B\"]\r\n[Orientation \"white\"]\r\n\r\n1. d4 *\r\n",
        ),
    );
}

#[cfg(unix)]
#[tokio::test]
async fn orientation_mutation_refuses_stale_revision_and_out_of_range_index() {
    use crate::db::BoardOrientation;
    use crate::infra::path_authority::{PathAuthority, PathOperation};
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("orientation-stale.pgn");
    let original = "[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n";
    std::fs::write(&path, original).unwrap();
    let mut authority =
        PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap();
    let handle = promote_pgn_file(&mut authority, &path);
    let app = mock_app();
    let state = app.state::<AppState>();
    state.pgn_path_authority.install(authority).unwrap();
    let read = read_game_core(
        resolve_pgn(&state, &handle, PathOperation::ReadPgn).unwrap(),
        0,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .unwrap();
    for (n, stamp, revision) in [
        (0, "wrong".to_owned(), read.revision.clone()),
        (0, read.stamp.clone(), "wrong".to_owned()),
        (2, read.stamp.clone(), read.revision.clone()),
    ] {
        let result = set_game_orientation(
            handle.clone(),
            n,
            BoardOrientation::White,
            stamp,
            revision,
            app.state(),
        )
        .await;
        assert!(matches!(result, Err(Error::StaleGame)), "{result:?}");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
    }
}

#[cfg(unix)]
#[tokio::test]
async fn practice_decks_follow_native_delete_and_recover_uncertain_publication() {
    use crate::infra::path_authority::{
        ensure_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot, PathAuthority, PathOperation,
    };
    for uncertain in [false, true] {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("practice.pgn");
        std::fs::write(
            &path,
            "[Event \"White\"]\n\n1. e4 *\n\n[Event \"Black\"]\n\n1. d4 *\n",
        )
        .unwrap();
        let mut authority =
            PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap();
        let handle = promote_pgn_file(&mut authority, &path);
        let app = mock_app();
        let state = app.state::<AppState>();
        state.pgn_path_authority.install(authority).unwrap();
        let practice = ensure_app_owned_default_dir(
            &AppDataDir::for_test(directory.path()),
            AppOwnedDefaultRoot::Practice,
        )
        .unwrap();
        let file_id = handle.path_ref().id.clone();
        for number in [0, 1] {
            crate::practice::sync_practice_positions_in(
                &practice,
                &file_id,
                number,
                0,
                0,
                r#"{"positions":[{"fen":"start"}]}"#,
            )
            .unwrap();
            crate::practice::record_practice_review_in(
                &practice,
                &file_id,
                number,
                0,
                1,
                1,
                r#"{"positions":[{"fen":"start"}]}"#,
                r#"{"fen":"start","rating":3}"#,
                "review",
            )
            .unwrap();
        }
        let expected = crate::practice::load_practice_deck_in(&practice, &file_id, 1)
            .unwrap()
            .unwrap();
        let reviews =
            crate::practice::load_practice_reviews_in(&practice, &file_id, 1, None, 100).unwrap();
        state.pgn_repository.initialize_practice(practice).unwrap();
        let practice = state
            .pgn_repository
            .inner()
            .unwrap()
            .practice_directory
            .clone()
            .unwrap();
        let selected = read_game_core(
            resolve_pgn(&state, &handle, PathOperation::ReadPgn).unwrap(),
            0,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .unwrap();
        let refused = delete_through_capability(
            &app,
            &handle,
            0,
            "wrong stamp".into(),
            selected.revision.clone(),
        )
        .await;
        assert!(matches!(refused, Err(Error::StaleGame)));
        assert_eq!(
            crate::practice::practice_epoch_in(&practice, &file_id, 0)
                .unwrap()
                .epoch,
            "no-map"
        );
        if uncertain {
            state
                .pgn_repository
                .set_atomic_file_injector(Some(Arc::new(crate::infra::fs::ParentSyncFault(
                    "practice delete",
                ))))
                .unwrap();
        }
        let result =
            delete_through_capability(&app, &handle, 0, selected.stamp, selected.revision).await;
        if uncertain {
            assert!(
                matches!(
                    result,
                    Err(Error::CommittedDurabilityUncertain(
                        crate::error::DurabilityStage::PgnEdit
                    ))
                ),
                "{result:?}"
            );
            assert!(crate::practice::has_pending_structural_mutation(&practice, &file_id).unwrap());
            state.pgn_repository.set_atomic_file_injector(None).unwrap();
            resolve_practice_pending(
                state.pgn_path_authority.clone(),
                file_id.clone(),
                state.pgn_repository.clone(),
                practice.clone(),
            )
            .await
            .unwrap();
        } else {
            result.unwrap();
        }
        let loaded = crate::practice::load_mapped_practice_deck_in(&practice, &file_id, 0).unwrap();
        assert_eq!(loaded.deck.unwrap(), expected);
        assert_ne!(loaded.epoch, "no-map");
        assert_eq!(
            crate::practice::load_practice_reviews_in(&practice, &file_id, 1, None, 100).unwrap(),
            reviews
        );
        assert!(
            crate::practice::load_practice_deck_in(&practice, &file_id, 0)
                .unwrap()
                .is_none()
        );
        let inventory = crate::practice::list_practice_decks_in(&practice).unwrap();
        assert_eq!(
            inventory.decks,
            vec![crate::practice::PracticeDeckIdentity { file_id, game: 0 }]
        );
    }
}

#[cfg(unix)]
#[tokio::test]
async fn version_restore_brings_back_content_and_practice_and_is_undoable() {
    use crate::infra::path_authority::{
        ensure_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot, PathAuthority, PathOperation,
    };
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("repertoire.pgn");
    let original = "[Event \"White\"]\n\n1. e4 *\n\n[Event \"Black\"]\n\n1. d4 *\n";
    std::fs::write(&path, original).unwrap();
    let mut authority =
        PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap();
    let handle = promote_pgn_file(&mut authority, &path);
    let app = mock_app();
    let state = app.state::<AppState>();
    state.pgn_path_authority.install(authority).unwrap();
    let app_data = AppDataDir::for_test(directory.path());
    let practice = ensure_app_owned_default_dir(&app_data, AppOwnedDefaultRoot::Practice).unwrap();
    let file_id = handle.path_ref().id.clone();
    for number in [0, 1] {
        crate::practice::sync_practice_positions_in(
            &practice,
            &file_id,
            number,
            0,
            0,
            r#"{"positions":[{"fen":"start"}]}"#,
        )
        .unwrap();
    }
    let first_deck = crate::practice::load_practice_deck_in(&practice, &file_id, 0)
        .unwrap()
        .unwrap();
    state.pgn_repository.initialize_practice(practice).unwrap();
    let practice = state
        .pgn_repository
        .inner()
        .unwrap()
        .practice_directory
        .clone()
        .unwrap();
    let store = state
        .pgn_repository
        .open_test_version_history(directory.path());

    let selected = read_game_core(
        resolve_pgn(&state, &handle, PathOperation::ReadPgn).unwrap(),
        0,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .unwrap();
    delete_through_capability(&app, &handle, 0, selected.stamp, selected.revision)
        .await
        .unwrap();
    assert!(!std::fs::read_to_string(&path).unwrap().contains("1. e4"));
    assert!(
        crate::practice::load_practice_deck_in(&practice, &file_id, 0)
            .unwrap()
            .is_none()
    );

    let epoch_before_restore = crate::practice::practice_epoch_in(&practice, &file_id, 0)
        .unwrap()
        .epoch;
    let versions = store.list(&file_id).unwrap();
    assert_eq!(versions.len(), 1);
    assert_eq!(versions[0].game_count, 2);
    assert!(versions[0].has_practice);
    let restored_id = versions[0].id.clone();

    restore_pgn_version_core(
        resolve_pgn(&state, &handle, PathOperation::WritePgn).unwrap(),
        state.pgn_repository.clone(),
        PgnCapabilityRebind::new(state.pgn_path_authority.clone(), &handle),
        restored_id.clone(),
        CancellationToken::new(),
    )
    .await
    .unwrap();
    assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
    assert_eq!(
        crate::practice::load_practice_deck_in(&practice, &file_id, 0)
            .unwrap()
            .unwrap(),
        first_deck
    );
    // Open practice sessions hold the epoch from before the restore; a fresh one makes their
    // next write fail and reload, and legacy browser data can no longer migrate over it.
    let epoch_after_delete = epoch_before_restore.clone();
    let restored_epoch = crate::practice::practice_epoch_in(&practice, &file_id, 0).unwrap();
    assert_ne!(restored_epoch.epoch, "no-map");
    assert_ne!(restored_epoch.epoch, epoch_after_delete);
    assert!(restored_epoch.legacy_superseded);
    // The restore saved the state it replaced, so it can be undone.
    let versions = store.list(&file_id).unwrap();
    assert_eq!(versions.len(), 2);
    let safety = versions
        .iter()
        .find(|version| {
            version.reason == crate::version_history::store::VersionReason::BeforeRestore
        })
        .unwrap();
    assert_eq!(safety.game_count, 1);
    restore_pgn_version_core(
        resolve_pgn(&state, &handle, PathOperation::WritePgn).unwrap(),
        state.pgn_repository.clone(),
        PgnCapabilityRebind::new(state.pgn_path_authority.clone(), &handle),
        safety.id.clone(),
        CancellationToken::new(),
    )
    .await
    .unwrap();
    assert!(!std::fs::read_to_string(&path).unwrap().contains("1. e4"));
    assert!(
        crate::practice::load_practice_deck_in(&practice, &file_id, 0)
            .unwrap()
            .is_none()
    );
}

#[cfg(unix)]
#[tokio::test]
async fn delete_game_through_inherited_handle_updates_practice_via_practice_file() {
    use crate::infra::path_authority::{
        ensure_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot, PathAuthority, PathOperation,
    };

    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("workspace");
    std::fs::create_dir(&root).unwrap();
    let path = root.join("london.pgn");
    std::fs::write(
        &path,
        "[Event \"White\"]\n\n1. e4 *\n\n[Event \"Black\"]\n\n1. d4 *\n",
    )
    .unwrap();
    let mut authority =
        PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap();
    let workspace = promote_pgn_workspace(&mut authority, &root);
    let app = mock_app();
    let state = app.state::<AppState>();
    state.pgn_path_authority.install(authority).unwrap();
    let handle_a = listed_workspace_file(&state.pgn_path_authority, &workspace, "london");
    let practice = ensure_app_owned_default_dir(
        &AppDataDir::for_test(directory.path()),
        AppOwnedDefaultRoot::Practice,
    )
    .unwrap();
    let donor_key = handle_a.path_ref().id.clone();
    let positions = r#"{"positions":[{"fen":"start"}]}"#;
    for number in [0, 1] {
        crate::practice::sync_practice_positions_in(&practice, &donor_key, number, 0, 0, positions)
            .unwrap();
    }
    crate::practice::record_practice_review_in(
        &practice,
        &donor_key,
        1,
        0,
        1,
        1,
        positions,
        r#"{"fen":"kept","rating":3}"#,
        "review",
    )
    .unwrap();
    let expected = crate::practice::load_practice_deck_in(&practice, &donor_key, 1)
        .unwrap()
        .unwrap();
    state.pgn_repository.initialize_practice(practice).unwrap();
    let practice = state
        .pgn_repository
        .inner()
        .unwrap()
        .practice_directory
        .clone()
        .unwrap();
    let staging = path.with_file_name(".london.pgn-staging");
    std::fs::write(
        &staging,
        "[Event \"White\"]\n\n1. e4 e5 *\n\n[Event \"Black\"]\n\n1. d4 *\n",
    )
    .unwrap();
    std::fs::rename(&staging, &path).unwrap();
    let handle_b = listed_workspace_file(&state.pgn_path_authority, &workspace, "london");
    assert_ne!(handle_a.path_ref().id, handle_b.path_ref().id);
    let selected = read_game_core(
        resolve_pgn(&state, &handle_b, PathOperation::ReadPgn).unwrap(),
        0,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .unwrap();
    delete_through_capability(&app, &handle_b, 0, selected.stamp, selected.revision)
        .await
        .unwrap();
    assert!(
        crate::practice::load_practice_deck_in(&practice, &donor_key, 0)
            .unwrap()
            .is_none()
    );
    assert_eq!(
        crate::practice::load_practice_deck_in(&practice, &donor_key, 1)
            .unwrap()
            .unwrap(),
        expected
    );
    let storage_key = crate::practice::authorize_practice_command(
        &state.pgn_path_authority,
        &handle_b.path_ref().id,
        true,
    )
    .unwrap();
    assert_eq!(storage_key, donor_key);
    let loaded = crate::practice::load_mapped_practice_deck_in(&practice, &storage_key, 0).unwrap();
    assert_eq!(loaded.deck.unwrap(), expected);
}

#[cfg(unix)]
#[tokio::test]
async fn every_content_mutation_resolves_pending_before_it_can_change_count() {
    use crate::infra::path_authority::{
        ensure_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot, PathAuthority, PathOperation,
    };
    for append_expectation in [false, true] {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("practice.pgn");
        std::fs::write(&path, "[Event \"White\"]\n\n1. e4 *\n").unwrap();
        let mut authority =
            PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap();
        let handle = promote_pgn_file(&mut authority, &path);
        let app = mock_app();
        let state = app.state::<AppState>();
        state.pgn_path_authority.install(authority).unwrap();
        let practice = ensure_app_owned_default_dir(
            &AppDataDir::for_test(directory.path()),
            AppOwnedDefaultRoot::Practice,
        )
        .unwrap();
        let file_id = handle.path_ref().id.clone();
        crate::practice::prepare_delete_in(&practice, &file_id, 0, 1).unwrap();
        state.pgn_repository.initialize_practice(practice).unwrap();
        let practice = state
            .pgn_repository
            .inner()
            .unwrap()
            .practice_directory
            .clone()
            .unwrap();
        // A rename and an in-place edit change the revision while keeping count evidence.
        let renamed = directory.path().join("renamed.pgn");
        std::fs::rename(&path, &renamed).unwrap();
        std::fs::rename(&renamed, &path).unwrap();
        std::fs::write(&path, "[Event \"Edited\"]\n\n1. d4 *\n").unwrap();
        write_through_capability(&app, &handle, 0, "[Event \"Saved\"]\n\n1. e4 *\n".into())
            .await
            .unwrap();
        assert!(!crate::practice::has_pending_structural_mutation(&practice, &file_id).unwrap());
        assert_eq!(
            crate::practice::practice_epoch_in(&practice, &file_id, 0)
                .unwrap()
                .epoch,
            "no-map"
        );
        crate::practice::prepare_delete_in(&practice, &file_id, 0, 1).unwrap();
        if append_expectation {
            append_through_capability(&app, &handle, 1, "[Event \"Append\"]\n\n1. c4 *\n".into())
                .await
                .unwrap();
        } else {
            write_through_capability(&app, &handle, 1, "[Event \"End save\"]\n\n1. c4 *\n".into())
                .await
                .unwrap();
        }
        assert!(!crate::practice::has_pending_structural_mutation(&practice, &file_id).unwrap());
        assert_eq!(
            crate::practice::practice_epoch_in(&practice, &file_id, 0)
                .unwrap()
                .epoch,
            "no-map"
        );
        let saved = read_game_core(
            resolve_pgn(&state, &handle, PathOperation::ReadPgn).unwrap(),
            0,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .unwrap();
        // A present but malformed map fails closed, including for ordinary saves.
        for entry in std::fs::read_dir(practice.path()).unwrap() {
            let entry = entry.unwrap();
            if entry
                .file_name()
                .to_string_lossy()
                .ends_with("-deck-map.json")
            {
                std::fs::write(entry.path(), b"{damaged").unwrap();
            }
        }
        let before = std::fs::read(&path).unwrap();
        assert!(matches!(
            write_through_capability(&app, &handle, 0, saved.pgn.clone()).await,
            Err(Error::InvalidInput(_))
        ));
        assert!(matches!(
            append_through_capability(&app, &handle, 2, saved.pgn.clone()).await,
            Err(Error::InvalidInput(_))
        ));
        let resolved = resolve_pgn(&state, &handle, PathOperation::WritePgn).unwrap();
        let transformed = transform_file_core(
            resolved,
            saved.revision.clone(),
            state.pgn_repository.clone(),
            PgnCapabilityRebind::new(state.pgn_path_authority.clone(), &handle),
            CancellationToken::new(),
            WholeFileVersion::Edit,
            |_, _, _, _| -> Result<(), Error> {
                panic!("damaged map must refuse before transform")
            },
        )
        .await;
        assert!(matches!(transformed, Err(Error::InvalidInput(_))));
        assert!(matches!(
            delete_through_capability(&app, &handle, 0, saved.stamp, saved.revision).await,
            Err(Error::InvalidInput(_))
        ));
        assert_eq!(std::fs::read(&path).unwrap(), before);
    }
}

/// The command path end to end, on every platform: `delete_game` resolves the registered
/// file, replaces it atomically and leaves only the other game. On Windows this is the proof
/// that the PGN replacement no longer refuses (f-20261124-17, d-20261124-22).
#[tokio::test]
async fn delete_command_replaces_the_file_without_the_deleted_game() {
    use crate::infra::path_authority::{PathAuthority, PathOperation};
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("two-games.pgn");
    std::fs::write(
        &path,
        "[Event \"First\"]\n\n1. e4 *\n\n[Event \"Second\"]\n\n1. d4 *\n",
    )
    .unwrap();
    let mut authority =
        PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap();
    let handle = promote_pgn_file(&mut authority, &path);
    let app = mock_app();
    let state = app.state::<AppState>();
    state.pgn_path_authority.install(authority).unwrap();
    let resolved = resolve_pgn(&state, &handle, PathOperation::WritePgn).unwrap();
    let selected = read_game_core(
        resolved,
        0,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .unwrap();
    delete_game(
        handle,
        0,
        selected.stamp,
        selected.revision,
        app.state::<AppState>(),
    )
    .await
    .expect("delete_game replaces the PGN on every platform");
    let after = std::fs::read_to_string(&path).unwrap();
    assert!(!after.contains("First"), "{after}");
    assert!(after.contains("[Event \"Second\"]"), "{after}");
    assert!(after.contains("1. d4"), "{after}");
}
use super::*;
use std::{
    io::{BufWriter, Cursor},
    path::Path,
    sync::atomic::{AtomicUsize, Ordering},
    time::Duration,
};
use tauri::Manager;

#[test]
#[cfg(unix)]
fn export_pgn_file_copies_the_file_byte_for_byte() {
    use crate::{db::linked_collections::tests::Fixture, file_workspace::WorkspaceFileType};

    let fixture = Fixture::new();
    // A BOM, CRLF line ends, a comment before the tags and no final newline: a re-serialised
    // game would lose each of them.
    let content = "\u{feff}% kept\r\n[Event \"Rep\"]\r\n\r\n1. e4 (1. d4 d5) e5 { note } *";
    let source = fixture.create("repertoire", content, WorkspaceFileType::Repertoire);
    let destination = fixture.create(
        "copy",
        "[Event \"Old\"]\n\n1. c4 *\n",
        WorkspaceFileType::Other,
    );
    export_pgn_file_blocking(
        &fixture.state.pgn_path_authority,
        &source,
        &destination,
        &CancellationToken::new(),
    )
    .expect("export the file");
    assert_eq!(
        std::fs::read(fixture.path("copy")).unwrap(),
        std::fs::read(fixture.path("repertoire")).unwrap()
    );
    assert_eq!(
        std::fs::read(fixture.path("copy")).unwrap(),
        content.as_bytes()
    );

    // The destination's capability follows the replaced file: a second export to it works.
    export_pgn_file_blocking(
        &fixture.state.pgn_path_authority,
        &source,
        &destination,
        &CancellationToken::new(),
    )
    .expect("export to the same destination again");

    // Choosing the file itself as the destination keeps its bytes and its handle.
    export_pgn_file_blocking(
        &fixture.state.pgn_path_authority,
        &source,
        &source,
        &CancellationToken::new(),
    )
    .expect("export onto itself");
    assert_eq!(
        std::fs::read(fixture.path("repertoire")).unwrap(),
        content.as_bytes()
    );
    export_pgn_file_blocking(
        &fixture.state.pgn_path_authority,
        &source,
        &destination,
        &CancellationToken::new(),
    )
    .expect("the file is still readable through its handle");

    let untouched = fixture.create("untouched", "1. c4 *\n", WorkspaceFileType::Other);
    let cancelled = CancellationToken::new();
    cancelled.cancel();
    let error = export_pgn_file_blocking(
        &fixture.state.pgn_path_authority,
        &source,
        &untouched,
        &cancelled,
    )
    .unwrap_err();
    assert!(matches!(error, Error::Cancellation), "{error:?}");
    assert_eq!(
        std::fs::read(fixture.path("untouched")).unwrap(),
        b"1. c4 *\n"
    );
}

#[test]
#[cfg(unix)]
fn export_pgn_file_refuses_an_active_collections_source_file() {
    use crate::{db::linked_collections::tests::Fixture, file_workspace::WorkspaceFileType};

    let fixture = Fixture::new();
    let source = fixture.create("repertoire", "1. e4 *\n", WorkspaceFileType::Repertoire);
    // A Game file in the Library is the source of an active linked collection.
    let games = fixture.create("games", "1. d4 *\n", WorkspaceFileType::Game);
    assert_eq!(fixture.list().len(), 1);
    let error = export_pgn_file_blocking(
        &fixture.state.pgn_path_authority,
        &source,
        &games,
        &CancellationToken::new(),
    )
    .unwrap_err();
    assert!(matches!(error, Error::Conflict(_)), "{error:?}");
    assert_eq!(std::fs::read(fixture.path("games")).unwrap(), b"1. d4 *\n");
}

#[test]
fn copy_pgn_snapshot_refuses_a_file_changed_after_its_snapshot() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("source.pgn");
    std::fs::write(&path, "1. e4 *\n").unwrap();
    let snapshot = snapshot_for(&directory, &path);
    let mut copied = Vec::new();
    copy_pgn_snapshot(&snapshot, &mut copied, &CancellationToken::new())
        .expect("copy the unchanged file");
    assert_eq!(copied, b"1. e4 *\n");

    std::fs::OpenOptions::new()
        .append(true)
        .open(&path)
        .unwrap()
        .write_all(b"\n1. d4 *\n")
        .unwrap();
    let error =
        copy_pgn_snapshot(&snapshot, &mut Vec::new(), &CancellationToken::new()).unwrap_err();
    assert!(matches!(error, Error::StaleGame), "{error:?}");
}

#[test]
#[cfg(unix)]
fn export_pgn_file_refuses_a_trashed_file_and_keeps_the_destination() {
    use crate::{
        db::linked_collections::tests::Fixture,
        file_workspace::{trash_entry, WorkspaceFileType},
    };

    let fixture = Fixture::new();
    let source = fixture.create("repertoire", "1. e4 *\n", WorkspaceFileType::Repertoire);
    let destination = fixture.create("copy", "1. c4 *\n", WorkspaceFileType::Other);
    let state = &fixture.state;
    trash_entry(
        &state.pgn_path_authority,
        &state.workspace_mutation,
        &fixture.workspace,
        &source,
        &CancellationToken::new(),
    )
    .unwrap();
    let error = export_pgn_file_blocking(
        &state.pgn_path_authority,
        &source,
        &destination,
        &CancellationToken::new(),
    )
    .unwrap_err();
    assert!(matches!(error, Error::FileTrashed), "{error:?}");
    assert_eq!(std::fs::read(fixture.path("copy")).unwrap(), b"1. c4 *\n");
}

#[tokio::test]
#[cfg(unix)]
async fn trash_count_and_read_refuse_linked_and_unlinked_files_then_restore() {
    use crate::{
        db::linked_collections::{tests::Fixture, CollectionStatus},
        error::ErrorCategory,
        file_workspace::{restore_entry, trash_entry, WorkspaceFileType},
    };

    for purpose in [WorkspaceFileType::Game, WorkspaceFileType::Repertoire] {
        let fixture = Fixture::new();
        let file = fixture.create("games", "*", purpose.clone());
        let collections = fixture.list();
        if purpose == WorkspaceFileType::Game {
            assert_eq!(collections.len(), 1);
            assert_eq!(collections[0].file, file);
            assert_eq!(collections[0].status, CollectionStatus::Ready);
        } else {
            assert!(collections.is_empty());
        }
        let token = CancellationToken::new();
        let state = &fixture.state;
        assert_eq!(
            count_workspace_games(state, &file, &token).await.unwrap(),
            1
        );
        let original = read_workspace_game(state, &file, 0, &token).await.unwrap();
        assert!(original.present);
        assert_eq!(
            original.linked.is_some(),
            purpose == WorkspaceFileType::Game
        );

        let _trash_item = trash_entry(
            &state.pgn_path_authority,
            &state.workspace_mutation,
            &fixture.workspace,
            &file,
            &token,
        )
        .unwrap();
        let collections = fixture.list();
        if purpose == WorkspaceFileType::Game {
            assert_eq!(collections[0].status, CollectionStatus::Trashed);
        } else {
            assert!(collections.is_empty());
        }
        let count_error = count_workspace_games(state, &file, &token)
            .await
            .unwrap_err();
        let read_error = read_workspace_game(state, &file, 0, &token)
            .await
            .unwrap_err();
        for error in [count_error, read_error] {
            assert!(matches!(error, Error::FileTrashed), "{error:?}");
            let payload = error.renderer_payload();
            assert_eq!(payload.category, ErrorCategory::MissingResource);
            assert_eq!(payload.message, "The file was moved to the trash");
        }

        restore_entry(
            &state.pgn_path_authority,
            &state.workspace_mutation,
            &fixture.workspace,
            &file,
            &token,
        )
        .unwrap();
        let collections = fixture.list();
        if purpose == WorkspaceFileType::Game {
            assert_eq!(collections[0].status, CollectionStatus::Ready);
        } else {
            assert!(collections.is_empty());
        }
        assert_eq!(
            count_workspace_games(state, &file, &token).await.unwrap(),
            1
        );
        let restored = read_workspace_game(state, &file, 0, &token).await.unwrap();
        assert_eq!(restored.pgn, original.pgn);
        assert_eq!(restored.stamp, original.stamp);
        assert_eq!(restored.linked.is_some(), original.linked.is_some());
    }
}

#[tokio::test]
#[cfg(unix)]
async fn trash_after_read_before_qualification_returns_not_found() {
    use crate::{
        db::linked_collections::tests::Fixture,
        error::ErrorCategory,
        file_workspace::{trash_entry, WorkspaceFileType},
    };

    for purpose in [WorkspaceFileType::Game, WorkspaceFileType::Repertoire] {
        let fixture = Fixture::new();
        let file = fixture.create("games", "1. e4 *", purpose.clone());
        let collections = fixture.list();
        assert_eq!(
            collections.len(),
            usize::from(purpose == WorkspaceFileType::Game)
        );
        let token = CancellationToken::new();
        let original = read_workspace_game(&fixture.state, &file, 0, &token)
            .await
            .unwrap();
        assert_eq!(
            original.linked.is_some(),
            purpose == WorkspaceFileType::Game
        );

        let authority = fixture.state.pgn_path_authority.clone();
        let mutation = Arc::clone(&fixture.state.workspace_mutation);
        let workspace = fixture.workspace.clone();
        let hook_file = file.clone();
        let attempts = Arc::new(AtomicUsize::new(0));
        let hook_attempts = Arc::clone(&attempts);
        fixture
            .state
            .pgn_repository
            .set_read_attempt_action(Some(Arc::new(move || {
                // The bytes have been read and the entry guard has already passed.
                // Rename changes ctime, so let the snapshot retry after this one move.
                if hook_attempts.fetch_add(1, Ordering::SeqCst) == 0 {
                    let _trash_item = trash_entry(
                        &authority,
                        &mutation,
                        &workspace,
                        &hook_file,
                        &CancellationToken::new(),
                    )
                    .unwrap();
                }
            })))
            .unwrap();

        let result = read_workspace_game(&fixture.state, &file, 0, &token).await;
        fixture
            .state
            .pgn_repository
            .set_read_attempt_action(None)
            .unwrap();
        assert!(attempts.load(Ordering::SeqCst) > 0, "read hook did not run");
        assert!(!fixture.path("games").exists());
        let error = result.unwrap_err();
        assert!(matches!(error, Error::FileTrashed), "{error:?}");
        let payload = error.renderer_payload();
        assert_eq!(payload.category, ErrorCategory::MissingResource);
        assert_eq!(payload.message, "The file was moved to the trash");
    }
}

#[tokio::test]
#[cfg(unix)]
async fn trash_directory_descendant_reads_fail_then_restore() {
    use crate::{
        db::linked_collections::tests::Fixture,
        file_workspace::{restore_entry, trash_entry},
        infra::path_authority::{opened_file_identity, PathOperation},
    };

    let fixture = Fixture::new();
    let folder_path = fixture.directory.path().join("library/folder");
    std::fs::create_dir(&folder_path).unwrap();
    let file_path = folder_path.join("child.pgn");
    std::fs::write(&file_path, "*").unwrap();
    let (folder, file) = fixture
        .state
        .pgn_path_authority
        .with_mut(|authority| {
            let mut register = |parts: &[&str], path: &Path, is_dir| {
                authority.register_workspace_child_observed(
                    &fixture.workspace,
                    &parts
                        .iter()
                        .map(std::ffi::OsString::from)
                        .collect::<Vec<_>>(),
                    "fixture",
                    opened_file_identity(&File::open(path)?)?,
                    is_dir,
                    PathOperation::ReadPgn,
                )
            };
            let folder = register(&["folder"], &folder_path, true)?;
            let file = register(&["folder", "child.pgn"], &file_path, false)?;
            Ok::<_, Error>((folder, file))
        })
        .unwrap()
        .unwrap();
    let state = &fixture.state;
    let token = CancellationToken::new();
    assert_eq!(
        count_workspace_games(state, &file, &token).await.unwrap(),
        1
    );
    let _trash_item = trash_entry(
        &state.pgn_path_authority,
        &state.workspace_mutation,
        &fixture.workspace,
        &folder,
        &token,
    )
    .unwrap();
    assert!(matches!(
        count_workspace_games(state, &file, &token).await,
        Err(Error::FileTrashed)
    ));
    assert!(matches!(
        read_workspace_game(state, &file, 0, &token).await,
        Err(Error::FileTrashed)
    ));
    restore_entry(
        &state.pgn_path_authority,
        &state.workspace_mutation,
        &fixture.workspace,
        &folder,
        &token,
    )
    .unwrap();
    assert_eq!(
        count_workspace_games(state, &file, &token).await.unwrap(),
        1
    );
    assert!(
        read_workspace_game(state, &file, 0, &token)
            .await
            .unwrap()
            .present
    );
}

#[tokio::test]
#[cfg(unix)]
async fn trash_guard_preserves_genuine_stale_game_qualification() {
    use crate::{
        db::linked_collections::{qualify_source, tests::Fixture, CollectionStatus},
        file_workspace::WorkspaceFileType,
    };

    let fixture = Fixture::new();
    let file = fixture.create("games", "1. e4 *", WorkspaceFileType::Game);
    let collections = fixture.list();
    assert_eq!(collections.len(), 1);
    assert_eq!(collections[0].file, file);
    assert_eq!(collections[0].status, CollectionStatus::Ready);
    let token = CancellationToken::new();
    let original = read_workspace_game(&fixture.state, &file, 0, &token)
        .await
        .unwrap();
    assert!(original.linked.is_some());
    std::fs::write(fixture.path("games"), "1. d4 d5 2. c4 *").unwrap();
    let error = qualify_source(
        &fixture.state.pgn_path_authority,
        &file,
        0,
        &original.stamp,
        &original.revision,
        &token,
    )
    .unwrap_err();
    assert!(matches!(error, Error::StaleGame));
    assert_eq!(error.category(), crate::error::ErrorCategory::StaleGame);
    assert!(read_workspace_game(&fixture.state, &file, 0, &token)
        .await
        .unwrap()
        .linked
        .is_some());
}

#[tokio::test]
async fn bounded_hook_only_waits_for_its_first_invocation() {
    let (hook, entered, release) = BoundedHook::new();
    let (first_done_tx, first_done_rx) = std::sync::mpsc::sync_channel(1);
    let first_hook = hook.clone();
    let first = std::thread::spawn(move || {
        first_hook.notify_and_wait();
        first_done_tx.send(()).expect("first invocation completed");
    });
    tokio::time::timeout(Duration::from_secs(2), entered)
        .await
        .expect("first invocation entry timeout")
        .expect("first invocation entered");

    let (later_done_tx, later_done_rx) = std::sync::mpsc::sync_channel(1);
    let later = std::thread::spawn(move || {
        hook.notify_and_wait();
        later_done_tx.send(()).expect("later invocation completed");
    });
    // A later invocation must finish while the first still owns the release handshake.
    let later_result = later_done_rx.recv_timeout(Duration::from_secs(2));
    let first_before_release = first_done_rx.try_recv();
    release.send(()).expect("release only the first invocation");
    first.join().expect("join first invocation");
    later.join().expect("join later invocation");

    later_result.expect("later invocation must not wait for another release");
    assert!(matches!(
        first_before_release,
        Err(std::sync::mpsc::TryRecvError::Empty)
    ));
    first_done_rx
        .recv_timeout(Duration::from_secs(2))
        .expect("first invocation finishes after its release");
}

#[tokio::test]
async fn bounded_hook_release_survives_previous_five_second_bound() {
    let (hook, entered, release) = BoundedHook::new();
    let parked = std::thread::spawn(move || {
        hook.notify_and_wait();
    });
    tokio::time::timeout(Duration::from_secs(2), entered)
        .await
        .expect("parked invocation entry timeout")
        .expect("parked invocation entered");

    // Previous recv_timeout was 5 s; sleeping past it proves the hook is still
    // parked so the test, not the hook, decides when the operation resumes.
    const PREVIOUS_RELEASE_BOUND_PLUS_MARGIN: Duration = Duration::from_secs(6);
    tokio::time::sleep(PREVIOUS_RELEASE_BOUND_PLUS_MARGIN).await;

    assert!(
        release.send(()).is_ok(),
        "parked hook must still accept a release after the previous 5 s bound"
    );
    parked.join().expect("join parked invocation");
    assert!(BOUNDED_HOOK_RELEASE_TIMEOUT > Duration::from_secs(10));
}

fn resolved_for(
    directory: &tempfile::TempDir,
    path: &Path,
) -> crate::infra::path_authority::ResolvedPath {
    let mut authority = crate::infra::path_authority::PathAuthority::open(
        directory.path().join("registry.json"),
        vec![],
    )
    .expect("open path authority");
    let descriptor = authority
        .create_pgn_export_destination(path, "test PGN")
        .expect("register PGN");
    authority
        .resolve(
            descriptor.handle.path_ref(),
            crate::infra::path_authority::PathOperation::ReadPgn,
            &[],
        )
        .expect("resolve PGN")
}

fn snapshot_for(
    directory: &tempfile::TempDir,
    path: &Path,
) -> crate::infra::path_authority::PgnSnapshot {
    resolved_for(directory, path)
        .pgn_snapshot()
        .expect("snapshot PGN")
}

#[cfg(test)]
fn rewrite_padded_pgn(path: &Path, attempts: &AtomicUsize) -> usize {
    let count = attempts.fetch_add(1, Ordering::SeqCst) + 1;
    std::fs::write(
        path,
        format!("[Event \"A\"]\n\n1. e4 *\n{}", " ".repeat(count)),
    )
    .expect("rewrite padded PGN");
    count
}

#[test]
fn revision_matches_compares_size_mtime_and_ctime() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("revision-fields.pgn");
    std::fs::write(&path, "[Event \"A\"]\n\n1. e4 *\n").expect("initial PGN");
    let snapshot = snapshot_for(&directory, &path);
    let key = snapshot_key(&snapshot);
    assert!(revision_matches(&snapshot, &key).expect("matching revision"));

    let mut size_key = key.clone();
    size_key.revision.size += 1;
    let mut mtime_key = key.clone();
    mtime_key.revision.mtime_nanos += 1;
    let mut ctime_key = key.clone();
    ctime_key.revision.ctime_nanos += 1;
    for (field, changed_key) in [
        ("size", size_key),
        ("mtime", mtime_key),
        ("ctime", ctime_key),
    ] {
        assert!(
            !revision_matches(&snapshot, &changed_key).expect("compare revision field"),
            "a change to {field} alone must invalidate the revision"
        );
    }
}

async fn assert_read_rewrite(original: &[u8], rewritten: &[u8], page: bool) {
    assert_ne!(original.len(), rewritten.len());
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("read-revision.pgn");
    std::fs::write(&path, original).expect("write original PGN");
    let repository = PgnRepository::default();
    let resolved = resolved_for(&directory, &path);
    let identity = resolved.pgn_snapshot().expect("original snapshot").identity;
    let (hook, entered, release) = BoundedHook::new();
    repository
        .set_read_chunk_hook(Some(hook))
        .expect("read hook");
    let task = tokio::spawn(async move {
        let token = CancellationToken::new();
        if page {
            read_games_core(resolved, 0, 1, &token, &repository).await
        } else {
            read_game_core(resolved, 0, &token, &repository)
                .await
                .map(|game| vec![game])
        }
    });
    tokio::time::timeout(Duration::from_secs(5), entered)
        .await
        .expect("read hook timeout")
        .expect("read hook entered");
    std::fs::write(&path, rewritten).expect("rewrite same inode");
    drop(release);
    let actual = task
        .await
        .expect("join read")
        .expect("read retries rewrite");
    let token = CancellationToken::new();
    let fresh_repository = PgnRepository::default();
    let expected = if page {
        read_games_core(
            resolved_for(&directory, &path),
            0,
            1,
            &token,
            &fresh_repository,
        )
        .await
        .expect("fresh page")
    } else {
        vec![read_game_core(
            resolved_for(&directory, &path),
            0,
            &token,
            &fresh_repository,
        )
        .await
        .expect("fresh game")]
    };
    assert_eq!(actual, expected);
    let snapshot = snapshot_for(&directory, &path);
    assert_eq!(snapshot.identity, identity);
    let ranges = scan_games(snapshot.file).expect("rewritten ranges");
    assert_eq!(ranges.len(), if page { 2 } else { 1 });
    let revision = file_revision_core(resolved_for(&directory, &path), &token)
        .await
        .expect("fresh revision");
    for (game, range) in actual.iter().zip(ranges) {
        assert!(game.present);
        assert_eq!(game.revision, revision);
        assert_eq!(
            game.pgn.as_bytes(),
            &rewritten[range.start as usize..range.end as usize]
        );
        assert_eq!(game.stamp, game_stamp(game.pgn.as_bytes()));
    }
}

#[tokio::test]
async fn read_revision_retry_preserves_bom_and_page_bytes() {
    assert_read_rewrite(
            b"\xef\xbb\xbf[Event \"Old A\"]\n[Site \"Old\"]\n\n1. e4 *\n[Event \"Old B\"]\n\n1. d4 *\n",
            b"\xef\xbb\xbf[Event \"Rewritten first game\"]\n[Site \"New site\"]\n\n1. c4 e5 *\n[Event \"Rewritten second game\"]\n\n1. Nf3 d5 *\n",
            true,
        ).await;
}

#[tokio::test]
async fn read_revision_retry_binds_single_game_stamp() {
    assert_read_rewrite(
            b"\xef\xbb\xbf[Event \"Old A\"]\n[Site \"Old\"]\n\n1. e4 *\n[Event \"Old B\"]\n\n1. d4 *\n",
            b"\xef\xbb\xbf[Event \"One rewritten game with padding\"]\n[Site \"New site\"]\n\n1. c4 e5 {padding to change the size of the file} *\n",
            false,
        ).await;
}

#[tokio::test]
async fn read_revision_retry_discards_shortening_eof_error() {
    assert_read_rewrite(
            b"[Event \"Old first game with padding\"]\n\n1. e4 {old first padding} *\n[Event \"Old second game with padding\"]\n\n1. d4 {old second padding} *\n",
            b"[Event \"A\"]\n\n1. c4 *\n[Event \"B\"]\n\n1. Nf3 *\n",
            true,
        ).await;
}

async fn assert_read_retry_after_append(index: i32, appended: &'static str, expected: &str) {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("append-revision.pgn");
    let first = "[Event \"A\"]\n\n1. e4 *\n";
    std::fs::write(&path, first).expect("first game");
    let repository = PgnRepository::default();
    let attempts = Arc::new(AtomicUsize::new(0));
    let action_attempts = attempts.clone();
    let action_path = path.clone();
    repository
        .set_read_attempt_action(Some(Arc::new(move || {
            if action_attempts.fetch_add(1, Ordering::SeqCst) == 0 {
                std::fs::write(&action_path, format!("{first}{appended}"))
                    .expect("append in place");
            }
        })))
        .expect("attempt action");
    let token = CancellationToken::new();
    let game = read_game_core(resolved_for(&directory, &path), index, &token, &repository)
        .await
        .expect("selection retried after append");
    assert_eq!(attempts.load(Ordering::SeqCst), 2);
    assert!(game.present);
    assert_eq!(game.pgn, expected);
    assert_eq!(game.stamp, game_stamp(expected.as_bytes()));
    assert_eq!(
        game.revision,
        file_revision_core(resolved_for(&directory, &path), &token)
            .await
            .expect("revision")
    );
}

#[tokio::test]
async fn read_revision_retry_reselects_missing_game() {
    let second = "[Event \"Appended\"]\n\n1. d4 *\n";
    assert_read_retry_after_append(1, second, second).await;
}

#[tokio::test]
async fn read_revision_retry_discards_select_error() {
    assert_read_retry_after_append(
        2,
        "[Event \"Second\"]\n\n1. d4 *\n[Event \"Third\"]\n\n1. c4 *\n",
        "[Event \"Third\"]\n\n1. c4 *\n",
    )
    .await;
}

#[tokio::test]
async fn read_revision_exhaustion_is_bounded() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("read-churn.pgn");
    std::fs::write(&path, "[Event \"A\"]\n\n1. e4 *\n").expect("initial PGN");
    let repository = PgnRepository::default();
    let attempts = Arc::new(AtomicUsize::new(0));
    let action_attempts = attempts.clone();
    let action_path = path.clone();
    repository
        .set_read_attempt_action(Some(Arc::new(move || {
            rewrite_padded_pgn(&action_path, &action_attempts);
        })))
        .expect("attempt action");
    let result = read_game_core(
        resolved_for(&directory, &path),
        0,
        &CancellationToken::new(),
        &repository,
    )
    .await;
    assert!(matches!(result, Err(Error::StaleGame)), "{result:?}");
    assert_eq!(attempts.load(Ordering::SeqCst), MAX_REVISION_ATTEMPTS);
    assert!(repository.inner().expect("cache").cache.is_empty());
}

async fn assert_scan_rewrite(original: &[u8], rewritten: &[u8], expected_count: i32) {
    assert_ne!(original.len(), rewritten.len());
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("scan-revision.pgn");
    std::fs::write(&path, original).expect("original PGN");
    let repository = PgnRepository::default();
    let resolved = resolved_for(&directory, &path);
    let old_key = snapshot_key(&resolved.pgn_snapshot().expect("snapshot"));
    let (hook, entered, release) = BoundedHook::new();
    repository
        .set_scan_line_hook(Some(hook))
        .expect("scan hook");
    let task_repository = repository.clone();
    let task = tokio::spawn(async move {
        count_pgn_games_core(resolved, &CancellationToken::new(), &task_repository).await
    });
    tokio::time::timeout(Duration::from_secs(5), entered)
        .await
        .expect("scan timeout")
        .expect("scan entered");
    std::fs::write(&path, rewritten).expect("rewrite during scan");
    drop(release);
    assert_eq!(
        task.await
            .expect("join scan")
            .expect("scan retries rewrite"),
        expected_count
    );
    assert!(repository.get(&old_key).expect("old cache key").is_none());
    let snapshot = snapshot_for(&directory, &path);
    assert_eq!(snapshot.identity, old_key.identity);
    assert!(repository
        .get(&snapshot_key(&snapshot))
        .expect("verified cache key")
        .is_some());
    assert_eq!(
        count_pgn_games_core_blocking(snapshot, &CancellationToken::new(), &repository)
            .expect("blocking count"),
        expected_count
    );
}

#[tokio::test]
async fn scan_revision_retry_retains_only_verified_ranges() {
    assert_scan_rewrite(
        b"[Event \"Old\"]\n\n1. e4 *\n",
        b"[Event \"New A\"]\n\n1. c4 *\n[Event \"New B\"]\n\n1. d4 *\n",
        2,
    )
    .await;
}

#[tokio::test]
async fn scan_revision_exhaustion_is_bounded_and_uncached() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("scan-churn.pgn");
    std::fs::write(&path, "[Event \"A\"]\n\n1. e4 *\n").expect("initial PGN");
    let repository = PgnRepository::default();
    let attempts = Arc::new(AtomicUsize::new(0));
    let action_attempts = attempts.clone();
    let action_path = path.clone();
    repository
        .set_scan_attempt_action(Some(Arc::new(move || {
            rewrite_padded_pgn(&action_path, &action_attempts);
        })))
        .expect("scan action");
    let result = count_pgn_games_core(
        resolved_for(&directory, &path),
        &CancellationToken::new(),
        &repository,
    )
    .await;
    assert!(matches!(result, Err(Error::StaleGame)), "{result:?}");
    assert_eq!(attempts.load(Ordering::SeqCst), MAX_REVISION_ATTEMPTS);
    assert!(repository.inner().expect("cache").cache.is_empty());
}

#[tokio::test]
async fn revision_retry_cancellation_takes_precedence() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("cancel-retry.pgn");
    std::fs::write(&path, "[Event \"A\"]\n\n1. e4 *\n").expect("initial PGN");
    let repository = PgnRepository::default();
    let token = CancellationToken::new();
    let action_token = token.clone();
    let attempts = Arc::new(AtomicUsize::new(0));
    let action_attempts = attempts.clone();
    let action_path = path.clone();
    repository
        .set_read_attempt_action(Some(Arc::new(move || {
            let count = rewrite_padded_pgn(&action_path, &action_attempts);
            if count == 2 {
                action_token.cancel();
            }
        })))
        .expect("attempt action");
    let result = read_game_core(resolved_for(&directory, &path), 0, &token, &repository).await;
    assert!(matches!(result, Err(Error::Cancellation)), "{result:?}");
    assert_eq!(attempts.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn scan_revision_retry_discards_torn_scan_error() {
    // The first old line consumes the entire BufReader buffer. The rewrite places a `{` inside
    // a tag value right at that boundary, so the resumed scan starts mid-line, reads an
    // unclosed brace comment and fails; the retry reads the whole valid file. (A non-UTF-8
    // byte no longer fails a scan, d-20261203-14.)
    let original = format!(
        "[Event \"{}\"]\n\n1. e4 *\n[Event \"B\"]\n\n1. d4 *\n",
        "x".repeat(8181)
    );
    assert_eq!(original.find('\n').expect("first newline") + 1, 8192);
    let rewritten = format!("[Event \"{}{{\"]\n\n1. c4 *\n", "y".repeat(8184));
    assert_eq!(rewritten.as_bytes()[8192], b'{');
    assert_scan_rewrite(original.as_bytes(), rewritten.as_bytes(), 1).await;
}

fn with_line_ending(value: &str, line_ending: &str) -> Vec<u8> {
    value.replace('\n', line_ending).into_bytes()
}

fn for_each_scan_variant(mut assertion: impl FnMut(&str, &[u8])) {
    for line_ending in ["\n", "\r\n"] {
        for bom in [b"".as_slice(), b"\xef\xbb\xbf".as_slice()] {
            assertion(line_ending, bom);
        }
    }
}

fn assert_scan_variants(leading: &str, expected_games: &[&str]) {
    assert_scan_fixture_variants(leading, expected_games, |_, _| {});
}

fn assert_scan_fixture_variants(
    leading: &str,
    expected_games: &[&str],
    mut assertion: impl FnMut(&[u8], &[GameRange]),
) {
    for_each_scan_variant(|line_ending, bom| {
        let leading = with_line_ending(leading, line_ending);
        let expected_games: Vec<Vec<u8>> = expected_games
            .iter()
            .map(|game| with_line_ending(game, line_ending))
            .collect();
        let mut data = bom.to_vec();
        data.extend_from_slice(&leading);
        for game in &expected_games {
            data.extend_from_slice(game);
        }

        let ranges = scan_games(Cursor::new(&data)).expect("scan PGN fixture");
        assert_eq!(ranges.len(), expected_games.len());
        let mut expected_start = (bom.len() + leading.len()) as u64;
        for (range, expected_game) in ranges.iter().zip(&expected_games) {
            let expected_end = expected_start + expected_game.len() as u64;
            assert_eq!(range.start, expected_start);
            assert_eq!(range.end, expected_end);
            assert_eq!(
                &data[range.start as usize..range.end as usize],
                expected_game
            );
            expected_start = expected_end;
        }
        assertion(&data, &ranges);
    });
}

fn assert_invalid_scan_variants(data: &str) {
    for_each_scan_variant(|line_ending, bom| {
        let data = with_line_ending(data, line_ending);
        let mut fixture = bom.to_vec();
        fixture.extend_from_slice(&data);
        assert_eq!(
            scan_games(Cursor::new(fixture))
                .expect_err("unterminated comment must fail")
                .kind(),
            io::ErrorKind::InvalidData
        );
    });
}

fn writable_for(
    directory: &tempfile::TempDir,
    path: &Path,
) -> crate::infra::path_authority::ResolvedPath {
    let mut authority = crate::infra::path_authority::PathAuthority::open(
        directory.path().join("registry.json"),
        vec![],
    )
    .expect("open path authority");
    let descriptor = authority
        .create_pgn_export_destination(path, "test PGN")
        .expect("register PGN");
    authority
        .resolve(
            descriptor.handle.path_ref(),
            crate::infra::path_authority::PathOperation::WritePgn,
            &[],
        )
        .expect("resolve writable PGN")
}

fn poisoned_pgn_repository() -> PgnRepository {
    let repository = PgnRepository::default();
    let inner = Arc::clone(&repository.inner);
    let poisoner = std::thread::spawn(move || {
        let _guard = inner.lock().expect("repository lock");
        panic!("poison the PGN repository lock");
    });
    assert!(poisoner.join().is_err());
    assert!(repository.inner.is_poisoned());
    repository
}

#[test]
fn pgn_edit_lock_registry_refuses_file_admission_after_poison() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("poisoned-admission.pgn");
    std::fs::write(&path, "[Event \"Lock fixture\"]\n\n1. e4 *\n").expect("write PGN fixture");
    let identity = snapshot_for(&directory, &path).identity;
    let repository = poisoned_pgn_repository();

    let error = repository
        .edit_lock(identity)
        .err()
        .expect("poisoned repository must refuse file admission");
    assert!(
        matches!(&error, Error::Conflict(message) if message == "PGN repository lock was poisoned"),
        "unexpected error: {error:?}"
    );
}

#[test]
fn pgn_edit_lock_registry_refuses_collection_admission_after_poison() {
    let repository = poisoned_pgn_repository();

    let error = repository
        .collection_edit_lock(uuid::Uuid::nil())
        .err()
        .expect("poisoned repository must refuse collection admission");
    assert!(
        matches!(&error, Error::Conflict(message) if message == "PGN repository lock was poisoned"),
        "unexpected error: {error:?}"
    );
}

#[test]
fn pgn_edit_lock_registry_preserves_identity_and_key_domains_across_clones() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let first_path = directory.path().join("first.pgn");
    let second_path = directory.path().join("second.pgn");
    for path in [&first_path, &second_path] {
        std::fs::write(path, "[Event \"Lock fixture\"]\n\n1. e4 *\n").expect("write PGN fixture");
    }
    let first = writable_for(&directory, &first_path)
        .pgn_snapshot()
        .expect("first snapshot")
        .identity;
    let second = writable_for(&directory, &second_path)
        .pgn_snapshot()
        .expect("second snapshot")
        .identity;
    assert_ne!(first, second);

    let repository = PgnRepository::default();
    let cloned = repository.clone();
    let file = repository.edit_lock(first.clone()).expect("file lock");
    let file_guard = file.try_lock().expect("hold first file");
    let same_file = cloned.edit_lock(first).expect("same file lock");
    assert!(same_file.try_lock().is_err());
    let other_file = cloned.edit_lock(second).expect("other file lock");
    let other_file_guard = other_file.try_lock().expect("distinct snapshot progresses");

    let collection = repository
        .collection_edit_lock(uuid::Uuid::nil())
        .expect("collection lock");
    let collection_guard = collection
        .try_lock()
        .expect("collection progresses while file locks are held");
    let same_collection = cloned
        .collection_edit_lock(uuid::Uuid::nil())
        .expect("same collection lock");
    assert!(same_collection.try_lock().is_err());
    assert!(same_file.try_lock().is_err());
    let other_collection = cloned
        .collection_edit_lock(uuid::Uuid::from_u128(1))
        .expect("other collection lock");
    let other_collection_guard = other_collection
        .try_lock()
        .expect("distinct collection progresses");
    assert_eq!(
        repository.retained_edit_lock_count().expect("lock count"),
        4
    );

    drop((
        file_guard,
        other_file_guard,
        collection_guard,
        other_collection_guard,
    ));
    drop((
        file,
        same_file,
        other_file,
        collection,
        same_collection,
        other_collection,
    ));
    assert_eq!(
        cloned.retained_edit_lock_count().expect("final lock count"),
        0
    );
}

#[tokio::test]
async fn pgn_edit_lock_registry_cancelled_waiter_preserves_surviving_owner() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("cancelled-waiter.pgn");
    std::fs::write(&path, "[Event \"Lock fixture\"]\n\n1. e4 *\n").expect("write PGN fixture");
    let identity = writable_for(&directory, &path)
        .pgn_snapshot()
        .expect("snapshot")
        .identity;
    let repository = PgnRepository::default();
    let owner = repository.edit_lock(identity.clone()).expect("owner lock");
    let held = owner.try_lock().expect("hold owner lock");
    let waiter_repository = repository.clone();
    let waiter_identity = identity.clone();
    let (waiting_tx, waiting_rx) = tokio::sync::oneshot::channel();
    let task = tokio::spawn(async move {
        let waiter = waiter_repository
            .edit_lock(waiter_identity)
            .expect("waiter lock");
        let mut waiting = Box::pin(waiter.lock());
        assert!(futures_util::poll!(&mut waiting).is_pending());
        waiting_tx.send(()).expect("report polled waiter");
        let _guard = waiting.await;
    });
    tokio::time::timeout(Duration::from_secs(5), waiting_rx)
        .await
        .expect("waiter poll timeout")
        .expect("waiter is queued");
    task.abort();
    let error = tokio::time::timeout(Duration::from_secs(5), task)
        .await
        .expect("waiter cancellation timeout")
        .expect_err("waiting task must cancel");
    assert!(error.is_cancelled());

    let fresh = repository.edit_lock(identity).expect("fresh owner lock");
    assert!(fresh.try_lock().is_err());
    assert_eq!(
        repository.retained_edit_lock_count().expect("lock count"),
        1
    );
    drop(held);
    let fresh_guard = fresh.try_lock().expect("surviving owner progresses");
    assert!(owner.try_lock().is_err());
    drop(fresh_guard);
    drop((owner, fresh));
    assert_eq!(
        repository
            .retained_edit_lock_count()
            .expect("final lock count"),
        0
    );
}

#[tokio::test]
async fn pgn_edit_lock_registry_cancelled_holder_preserves_surviving_owner() {
    let repository = PgnRepository::default();
    let collection = uuid::Uuid::nil();
    let survivor = repository
        .collection_edit_lock(collection)
        .expect("surviving collection lock");
    let holder_repository = repository.clone();
    let (held_tx, held_rx) = tokio::sync::oneshot::channel();
    let task = tokio::spawn(async move {
        let holder = holder_repository
            .collection_edit_lock(collection)
            .expect("holder collection lock");
        let guard = holder.lock().await;
        held_tx.send(()).expect("report held guard");
        std::future::pending::<()>().await;
        drop(guard);
    });
    tokio::time::timeout(Duration::from_secs(5), held_rx)
        .await
        .expect("holder acquisition timeout")
        .expect("holder owns guard");
    assert!(survivor.try_lock().is_err());
    let mut waiting = Box::pin(survivor.lock());
    assert!(futures_util::poll!(&mut waiting).is_pending());
    task.abort();
    let error = tokio::time::timeout(Duration::from_secs(5), task)
        .await
        .expect("holder cancellation timeout")
        .expect_err("holding task must cancel");
    assert!(error.is_cancelled());
    let surviving_guard = tokio::time::timeout(Duration::from_secs(5), waiting.as_mut())
        .await
        .expect("surviving owner must progress after holder cancellation");
    let fresh = repository
        .collection_edit_lock(collection)
        .expect("fresh collection lock");
    assert!(fresh.try_lock().is_err());
    assert_eq!(
        repository.retained_edit_lock_count().expect("lock count"),
        1
    );
    drop(surviving_guard);
    drop(waiting);
    drop((survivor, fresh));
    assert_eq!(
        repository
            .retained_edit_lock_count()
            .expect("final lock count"),
        0
    );
}

#[tokio::test]
async fn held_lock_excludes_others_and_leaves_no_registry_entry() {
    let repository = PgnRepository::default();
    let collection = uuid::Uuid::nil();
    let token = CancellationToken::new();
    let held = repository
        .collection_edit_lock(collection)
        .expect("lease")
        .hold(&token)
        .await
        .expect("held");
    {
        let waiting = repository
            .collection_edit_lock(collection)
            .expect("second lease")
            .hold(&token);
        tokio::pin!(waiting);
        assert!(futures_util::poll!(&mut waiting).is_pending());
        token.cancel();
        assert!(matches!(waiting.await, Err(Error::Cancellation)));
    }
    assert_eq!(repository.retained_edit_lock_count().expect("held"), 1);
    drop(held);
    assert_eq!(repository.retained_edit_lock_count().expect("released"), 0);
    // `select!` polls in random order, so one try could miss a free lock winning over the token.
    for _ in 0..64 {
        let refused = repository
            .collection_edit_lock(collection)
            .expect("third lease")
            .hold(&token)
            .await;
        assert!(matches!(refused, Err(Error::Cancellation)));
    }
    assert_eq!(repository.retained_edit_lock_count().expect("refused"), 0);
}

#[test]
fn pgn_edit_lock_registry_distinct_key_burst_returns_to_zero() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let repository = PgnRepository::default();
    let cloned = repository.clone();
    let mut locks = Vec::new();
    for index in 0..16 {
        let path = directory.path().join(format!("history-{index}.pgn"));
        std::fs::write(&path, "[Event \"Lock fixture\"]\n\n1. e4 *\n").expect("write PGN fixture");
        let identity = writable_for(&directory, &path)
            .pgn_snapshot()
            .expect("snapshot")
            .identity;
        locks.push(repository.edit_lock(identity).expect("file lock"));
        locks.push(
            cloned
                .collection_edit_lock(uuid::Uuid::from_u128(index))
                .expect("collection lock"),
        );
    }
    let guards: Vec<_> = locks
        .iter()
        .map(|lock| lock.try_lock().expect("distinct key progresses"))
        .collect();
    assert_eq!(
        repository
            .retained_edit_lock_count()
            .expect("burst lock count"),
        32
    );
    drop(guards);
    drop(locks);
    assert_eq!(
        cloned.retained_edit_lock_count().expect("final lock count"),
        0
    );
}

#[tokio::test]
async fn practice_file_lock_leases_reclaim_holders_waiters_errors_and_unused_keys() {
    let repository = PgnRepository::default();
    let held_lease = repository.practice_edit_lock("file".into()).unwrap();
    let held = held_lease.lock().await;
    let waiter = repository.practice_edit_lock("file".into()).unwrap();
    let mut waiting = Box::pin(waiter.lock());
    assert!(futures_util::poll!(&mut waiting).is_pending());
    assert_eq!(repository.retained_edit_lock_count().unwrap(), 1);
    // Dropping a cancelled wait releases its lease without disturbing the holder.
    drop(waiting);
    drop(waiter);
    let unused = repository.practice_edit_lock("unused".into()).unwrap();
    assert_eq!(repository.retained_edit_lock_count().unwrap(), 2);
    drop(unused);
    assert_eq!(repository.retained_edit_lock_count().unwrap(), 1);
    drop(held);
    drop(held_lease);
    assert_eq!(repository.retained_edit_lock_count().unwrap(), 0);

    let failed = async {
        let lease = repository.practice_edit_lock("error".into())?;
        let _guard = lease.lock().await;
        Err::<(), Error>(Error::Cancellation)
    }
    .await;
    assert!(failed.is_err());
    assert_eq!(repository.retained_edit_lock_count().unwrap(), 0);
    let burst = (0..32)
        .map(|index| {
            repository
                .practice_edit_lock(format!("file-{index}"))
                .unwrap()
        })
        .collect::<Vec<_>>();
    assert_eq!(repository.retained_edit_lock_count().unwrap(), burst.len());
    drop(burst);
    assert_eq!(repository.retained_edit_lock_count().unwrap(), 0);
}

async fn delete_with_snapshot(
    directory: &tempfile::TempDir,
    path: &Path,
    n: i32,
    selected: StampedGame,
) -> Result<(), Error> {
    let app = mock_app();
    let state = app.state::<AppState>();
    let lease = state.operations.accept("delete_game")?;
    delete_game_core(
        lease,
        writable_for(directory, path),
        n,
        selected.stamp,
        selected.revision,
        state.pgn_repository.clone(),
        None,
    )
    .await
}

fn promote_pgn_file(
    authority: &mut crate::infra::path_authority::PathAuthority,
    path: &Path,
) -> crate::infra::path_authority::FileWorkspaceHandle {
    use crate::infra::path_authority::{PathClass, PathOperation};

    let operations = vec![PathOperation::ReadPgn, PathOperation::WritePgn];
    let grant = authority
        .grant_dialog_operations(
            path,
            "picked PGN",
            PathClass::BoundedDialogGrant,
            operations.clone(),
            Duration::from_secs(60),
            1,
        )
        .expect("grant picked PGN");
    let committed = authority
        .promote_dialog(&grant, PathClass::PersistentFile, "picked PGN", operations)
        .expect("promote picked PGN");
    crate::infra::path_authority::FileWorkspaceHandle::new(committed.id)
}

#[cfg(unix)]
fn promote_pgn_workspace(
    authority: &mut crate::infra::path_authority::PathAuthority,
    path: &Path,
) -> crate::infra::path_authority::FileWorkspaceHandle {
    use crate::infra::path_authority::{PathClass, PathOperation};

    let operations = vec![PathOperation::ReadPgn, PathOperation::WritePgn];
    let grant = authority
        .grant_dialog_operations(
            path,
            "PGN workspace",
            PathClass::BoundedDialogGrant,
            operations.clone(),
            Duration::from_secs(60),
            1,
        )
        .expect("grant PGN workspace");
    let committed = authority
        .promote_dialog(
            &grant,
            PathClass::PersistentCustomRoot,
            "PGN workspace",
            operations,
        )
        .expect("promote PGN workspace");
    crate::infra::path_authority::FileWorkspaceHandle::new(committed.id)
}

#[cfg(unix)]
fn listed_workspace_file(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    workspace: &crate::infra::path_authority::FileWorkspaceHandle,
    name: &str,
) -> crate::infra::path_authority::FileWorkspaceHandle {
    fn search(
        entries: &[crate::file_workspace::WorkspaceEntry],
        name: &str,
    ) -> Option<crate::infra::path_authority::FileWorkspaceHandle> {
        for entry in entries {
            if entry.name == name {
                return Some(entry.handle.clone());
            }
            if let Some(found) = search(&entry.children, name) {
                return Some(found);
            }
        }
        None
    }
    let listing = crate::file_workspace::collect_tree_for_test(
        authority,
        workspace,
        &CancellationToken::new(),
    )
    .expect("workspace listing")
    .0;
    search(&listing.entries, name).expect("listed file")
}

#[cfg(unix)]
fn fs_identity(path: &Path) -> (u64, u64) {
    use std::os::unix::fs::MetadataExt;

    let metadata = std::fs::metadata(path).expect("stat PGN fixture");
    (metadata.dev(), metadata.ino())
}

#[cfg(unix)]
fn registry_identity(
    registry_path: &Path,
    id: &crate::infra::path_authority::PathRef,
) -> (u64, u64) {
    let bytes = std::fs::read(registry_path).expect("read path registry");
    let registry: serde_json::Value = serde_json::from_slice(&bytes).expect("decode path registry");
    let entries = registry
        .get("entries")
        .and_then(serde_json::Value::as_array)
        .expect("registry entries");
    let entry = entries
        .iter()
        .find(|entry| {
            entry
                .get("id")
                .and_then(|id| id.get("id"))
                .and_then(serde_json::Value::as_str)
                == Some(id.id.as_str())
        })
        .expect("capability registry entry");
    let identity = entry.get("identity").expect("stored identity");
    (
        identity
            .get("a")
            .and_then(serde_json::Value::as_u64)
            .expect("stored device identity"),
        identity
            .get("b")
            .and_then(serde_json::Value::as_u64)
            .expect("stored inode identity"),
    )
}

#[cfg(unix)]
async fn write_through_capability(
    app: &tauri::AppHandle<tauri::test::MockRuntime>,
    handle: &crate::infra::path_authority::FileWorkspaceHandle,
    n: i32,
    pgn: String,
) -> Result<WriteStamp, Error> {
    let (lease, resolved, readback_path, repository, rebind) = {
        let state = app.state::<AppState>();
        let lease = state.operations.accept("write_game")?;
        let resolved = resolve_pgn(
            &state,
            handle,
            crate::infra::path_authority::PathOperation::WritePgn,
        )?;
        let readback_path = resolve_pgn(
            &state,
            handle,
            crate::infra::path_authority::PathOperation::ReadPgn,
        )?;
        let repository = state.pgn_repository.clone();
        let rebind = PgnCapabilityRebind {
            authority: state.pgn_path_authority.clone(),
            path_ref: handle.path_ref().clone(),
            binding: None,
        };
        (lease, resolved, readback_path, repository, rebind)
    };
    let current = read_game_core(readback_path, n, &CancellationToken::new(), &repository).await?;
    write_game_core(
        lease,
        resolved,
        n,
        pgn,
        WriteExpectation::Game {
            stamp: current.stamp,
        },
        repository,
        Some(rebind),
    )
    .await
}

async fn append_through_capability(
    app: &tauri::AppHandle<tauri::test::MockRuntime>,
    handle: &crate::infra::path_authority::FileWorkspaceHandle,
    n: i32,
    pgn: String,
) -> Result<WriteStamp, Error> {
    let (lease, resolved, repository, rebind) = {
        let state = app.state::<AppState>();
        let lease = state.operations.accept("write_game")?;
        let resolved = resolve_pgn(
            &state,
            handle,
            crate::infra::path_authority::PathOperation::WritePgn,
        )?;
        let repository = state.pgn_repository.clone();
        let rebind = PgnCapabilityRebind {
            authority: state.pgn_path_authority.clone(),
            path_ref: handle.path_ref().clone(),
            binding: None,
        };
        (lease, resolved, repository, rebind)
    };
    write_game_core(
        lease,
        resolved,
        n,
        pgn,
        WriteExpectation::Append,
        repository,
        Some(rebind),
    )
    .await
}

#[cfg(unix)]
async fn delete_through_capability(
    app: &tauri::AppHandle<tauri::test::MockRuntime>,
    handle: &crate::infra::path_authority::FileWorkspaceHandle,
    n: i32,
    expected_stamp: String,
    expected_revision: String,
) -> Result<(), Error> {
    let (lease, resolved, repository, rebind) = {
        let state = app.state::<AppState>();
        let lease = state.operations.accept("delete_game")?;
        let resolved = resolve_pgn(
            &state,
            handle,
            crate::infra::path_authority::PathOperation::WritePgn,
        )?;
        let repository = state.pgn_repository.clone();
        let rebind = PgnCapabilityRebind {
            authority: state.pgn_path_authority.clone(),
            path_ref: handle.path_ref().clone(),
            binding: None,
        };
        (lease, resolved, repository, rebind)
    };
    delete_game_core(
        lease,
        resolved,
        n,
        expected_stamp,
        expected_revision,
        repository,
        Some(rebind),
    )
    .await
}

#[test]
#[cfg(unix)]
fn edit_existing_file_sync_cancellation_preserves_original_pgn() {
    use crate::infra::fs::{
        install_test_atomic_file_injector, AtomicFileFaultPoint, CancelAtomicFileAt,
    };

    let directory = tempfile::tempdir().expect("PGN directory");
    let path = directory.path().join("games.pgn");
    let original = b"[Event \"before\"]\n\n1. e4 *\n";
    std::fs::write(&path, original).expect("PGN");
    let mut resolved = writable_for(&directory, &path);
    let snapshot = resolved.pgn_snapshot().expect("snapshot");
    let key = snapshot_key(&snapshot);
    let range = GameRange {
        start: 0,
        end: snapshot.revision.size,
    };
    let cancellation = CancellationToken::new();
    let injector = install_test_atomic_file_injector(std::sync::Arc::new(CancelAtomicFileAt {
        cancel_at: AtomicFileFaultPoint::FileSync,
        fail_at: None,
        cancellation: cancellation.clone(),
    }));
    let result = edit_existing(
        &mut resolved,
        key,
        snapshot,
        range,
        Some(PgnReplacement::Bytes(
            b"[Event \"after\"]\n\n1. d4 *\n".to_vec(),
        )),
        None,
        &cancellation,
    );
    drop(injector);
    assert!(cancellation.is_cancelled());
    assert!(matches!(result, Err(Error::Cancellation)), "{result:?}");
    assert_eq!(std::fs::read(&path).expect("original PGN"), original);
}

#[test]
fn edit_existing_keeps_the_replacement_and_reports_uncertain_pgn_edit() {
    let directory = tempfile::tempdir().expect("PGN directory");
    let path = directory.path().join("games.pgn");
    std::fs::write(&path, "[Event \"before\"]\n\n1. e4 *\n").expect("PGN");
    let mut resolved = writable_for(&directory, &path);
    let snapshot = resolved.pgn_snapshot().expect("snapshot");
    let key = snapshot_key(&snapshot);
    let range = GameRange {
        start: 0,
        end: snapshot.revision.size,
    };
    crate::infra::fs::set_test_atomic_file_injector(Some(std::sync::Arc::new(
        crate::infra::fs::ParentSyncFault("uncertain"),
    )));
    let result = edit_existing(
        &mut resolved,
        key,
        snapshot,
        range,
        Some(PgnReplacement::Bytes(
            b"[Event \"after\"]\n\n1. d4 *\n".to_vec(),
        )),
        None,
        &CancellationToken::new(),
    );
    crate::infra::fs::set_test_atomic_file_injector(None);
    assert!(matches!(
        crate::infra::fs::require_durable(
            result.expect("atomic replacement installed").0.outcome,
            crate::error::DurabilityStage::PgnEdit,
        ),
        Err(Error::CommittedDurabilityUncertain(
            crate::error::DurabilityStage::PgnEdit
        ))
    ));
    assert_eq!(
        std::fs::read_to_string(&path).expect("edited PGN"),
        "[Event \"after\"]\n\n1. d4 *\n"
    );
}

#[tokio::test]
#[cfg(unix)]
async fn persistent_file_capability_survives_own_replacements_and_registry_reload() {
    use crate::infra::path_authority::{PathAuthority, PathOperation};

    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("picked.pgn");
    let registry = directory.path().join("registry.json");
    std::fs::write(
        &path,
        "[Event \"First\"]\n\n1. e4 *\n\n[Event \"Second\"]\n\n1. d4 *\n",
    )
    .expect("write PGN fixture");
    let mut authority = PathAuthority::open(registry.clone(), vec![]).expect("open path authority");
    let handle = promote_pgn_file(&mut authority, &path);
    let app = mock_app();
    let authority_arc = {
        let state = app.state::<AppState>();
        let authority_arc = state.pgn_path_authority.clone();
        authority_arc.install(authority).unwrap();
        authority_arc
    };

    let original_identity = fs_identity(&path);
    write_through_capability(
        &app,
        &handle,
        0,
        "[Event \"First write\"]\n\n1. d4 *\n".into(),
    )
    .await
    .expect("first capability write");
    let first_identity = fs_identity(&path);
    assert_ne!(first_identity, original_identity);
    assert_eq!(
        registry_identity(&registry, handle.path_ref()),
        first_identity
    );

    write_through_capability(
        &app,
        &handle,
        0,
        "[Event \"Second write\"]\n\n1. c4 *\n".into(),
    )
    .await
    .expect("second capability write");
    let second_identity = fs_identity(&path);
    assert_ne!(second_identity, first_identity);
    assert_eq!(
        registry_identity(&registry, handle.path_ref()),
        second_identity
    );

    let current = {
        let state = app.state::<AppState>();
        read_game_core(
            resolve_pgn(&state, &handle, PathOperation::ReadPgn).expect("resolve game"),
            0,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .expect("read current game before delete")
    };
    delete_through_capability(&app, &handle, 0, current.stamp, current.revision)
        .await
        .expect("capability delete");
    let deleted_identity = fs_identity(&path);
    assert_ne!(deleted_identity, second_identity);
    assert_eq!(
        registry_identity(&registry, handle.path_ref()),
        deleted_identity
    );

    let reloaded = PathAuthority::open(registry.clone(), vec![]).expect("reload path authority");
    authority_arc.install(reloaded).unwrap();
    let (resolved, repository) = {
        let state = app.state::<AppState>();
        let resolved = resolve_pgn(&state, &handle, PathOperation::ReadPgn)
            .expect("resolve capability after reload");
        (resolved, state.pgn_repository.clone())
    };
    let games = read_games_core(resolved, 0, 0, &CancellationToken::new(), &repository)
        .await
        .expect("read games after reload");
    assert_eq!(games.len(), 1);
    assert!(games[0].pgn.contains("[Event \"Second\"]"));
    assert_eq!(
        registry_identity(&registry, handle.path_ref()),
        deleted_identity
    );
}

#[tokio::test]
#[cfg(unix)]
async fn a_rebind_failure_after_the_replacement_reports_a_committed_write() {
    use crate::infra::path_authority::PathAuthority;

    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("picked.pgn");
    let registry_directory = directory.path().join("registry");
    std::fs::create_dir(&registry_directory).expect("registry directory");
    let registry = registry_directory.join("registry.json");
    std::fs::write(&path, "[Event \"Before\"]\n\n1. e4 *\n").expect("write PGN fixture");
    let mut authority = PathAuthority::open(registry.clone(), vec![]).expect("open path authority");
    let handle = promote_pgn_file(&mut authority, &path);
    let app = mock_app();
    app.state::<AppState>()
        .pgn_path_authority
        .install(authority)
        .expect("path authority lock");
    // The registry cannot be replaced any more, so the rebind that follows the PGN
    // replacement fails with a raw NotFound after the game is already on disk.
    std::fs::remove_dir_all(&registry_directory).expect("remove registry directory");

    let error = write_through_capability(&app, &handle, 0, "[Event \"After\"]\n\n1. d4 *\n".into())
        .await
        .expect_err("the rebind cannot be persisted");

    assert!(
        matches!(
            error,
            Error::CommittedDurabilityUncertain(crate::error::DurabilityStage::PgnCapabilityRebind)
        ),
        "unexpected error: {error:?}"
    );
    assert_eq!(error.category(), crate::error::ErrorCategory::Durability);
    assert_eq!(
        std::fs::read_to_string(&path).expect("replaced PGN"),
        "[Event \"After\"]\n\n1. d4 *\n"
    );
}

#[tokio::test]
#[cfg(unix)]
async fn external_rename_replace_between_persistent_file_writes_stays_conflict() {
    use crate::infra::path_authority::PathAuthority;

    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("picked.pgn");
    let registry = directory.path().join("registry.json");
    std::fs::write(&path, "[Event \"Before\"]\n\n1. e4 *\n").expect("write PGN fixture");
    let mut authority = PathAuthority::open(registry.clone(), vec![]).expect("open path authority");
    let handle = promote_pgn_file(&mut authority, &path);
    let app = mock_app();
    {
        let state = app.state::<AppState>();
        state
            .pgn_path_authority
            .install(authority)
            .expect("path authority lock");
    }

    write_through_capability(
        &app,
        &handle,
        0,
        "[Event \"App write\"]\n\n1. d4 *\n".into(),
    )
    .await
    .expect("first capability write");
    let stored_identity = registry_identity(&registry, handle.path_ref());

    let external = directory.path().join("external.pgn");
    std::fs::write(&external, "[Event \"External\"]\n\n1. c4 *\n")
        .expect("write external replacement");
    std::fs::rename(&external, &path).expect("replace PGN from another writer");
    assert_ne!(fs_identity(&path), stored_identity);

    assert!(matches!(
        write_through_capability(
            &app,
            &handle,
            0,
            "[Event \"Must not commit\"]\n\n1. Nf3 *\n".into(),
        )
        .await,
        Err(Error::Conflict(_))
    ));
    assert_eq!(
        registry_identity(&registry, handle.path_ref()),
        stored_identity
    );
    assert!(std::fs::read_to_string(&path)
        .expect("read external PGN")
        .contains("[Event \"External\"]"));
}

#[tokio::test]
#[cfg(unix)]
async fn pgn_write_rebind_does_not_change_directory_rooted_workspace_handle() {
    use crate::infra::path_authority::{PathAuthority, PathOperation};
    use std::ffi::OsString;

    let directory = tempfile::tempdir().expect("temporary directory");
    let workspace_path = directory.path().join("workspace");
    std::fs::create_dir(&workspace_path).expect("create workspace");
    let path = workspace_path.join("study.pgn");
    std::fs::write(&path, "[Event \"Before\"]\n\n1. e4 *\n").expect("write PGN fixture");
    let registry = directory.path().join("registry.json");
    let mut authority = PathAuthority::open(registry.clone(), vec![]).expect("open path authority");
    let workspace = promote_pgn_workspace(&mut authority, &workspace_path);
    let child = authority
        .register_workspace_child_observed(
            &workspace,
            &[OsString::from("study.pgn")],
            "study.pgn",
            fs_identity(&path),
            false,
            PathOperation::WritePgn,
        )
        .expect("register workspace PGN");
    let parent = crate::infra::fs::open_parent_no_follow(&path).expect("PGN parent descriptor");
    let parent_identity = crate::infra::path_authority::opened_file_identity(&parent)
        .expect("parent descriptor identity");
    assert_eq!(
        authority.parent_identity_for_test(child.path_ref()),
        Some(parent_identity)
    );
    assert!(authority
        .resolve(child.path_ref(), PathOperation::ReadPgn, &[])
        .is_ok());
    let root_identity = fs_identity(&workspace_path);
    assert_eq!(
        registry_identity(&registry, workspace.path_ref()),
        root_identity
    );

    let app = mock_app();
    let authority_arc = {
        let state = app.state::<AppState>();
        let authority_arc = state.pgn_path_authority.clone();
        authority_arc.install(authority).unwrap();
        authority_arc
    };
    write_through_capability(&app, &child, 0, "[Event \"After\"]\n\n1. d4 *\n".into())
        .await
        .expect("write workspace PGN");

    assert_eq!(fs_identity(&workspace_path), root_identity);
    {
        let mut authority = authority_arc
            .raw_for_test()
            .lock()
            .expect("path authority lock");
        let authority = authority.as_mut().expect("path authority");
        assert_eq!(
            authority.parent_identity_for_test(child.path_ref()),
            Some(parent_identity),
            "atomic PGN replacement must preserve the bound parent identity"
        );
        assert!(authority
            .resolve(child.path_ref(), PathOperation::ReadPgn, &[])
            .is_ok());
    }
    assert_eq!(
        registry_identity(&registry, workspace.path_ref()),
        root_identity
    );
    let resolved_root = authority_arc
        .raw_for_test()
        .lock()
        .expect("path authority lock")
        .as_mut()
        .expect("path authority initialized")
        .workspace_root(&workspace, PathOperation::ReadPgn)
        .expect("resolve unchanged workspace root");
    assert_eq!(resolved_root, workspace_path);
    assert_eq!(
        registry_identity(&registry, child.path_ref()),
        fs_identity(&path)
    );
}

fn key_with_size(key: &CacheKey, size: u64) -> CacheKey {
    CacheKey {
        identity: key.identity.clone(),
        revision: FileRevision {
            size,
            mtime_nanos: key.revision.mtime_nanos,
            ctime_nanos: key.revision.ctime_nanos,
        },
    }
}

fn mock_app() -> tauri::AppHandle<tauri::test::MockRuntime> {
    let app = tauri::test::mock_app();
    app.manage(AppState::default());
    app.handle().clone()
}

#[cfg(unix)]
async fn file_revision_through_capability(
    app: &tauri::AppHandle<tauri::test::MockRuntime>,
    handle: &crate::infra::path_authority::FileWorkspaceHandle,
) -> Result<String, Error> {
    let resolved = {
        let state = app.state::<AppState>();
        resolve_pgn(
            &state,
            handle,
            crate::infra::path_authority::PathOperation::ReadPgn,
        )?
    };
    file_revision_core(resolved, &CancellationToken::new()).await
}

#[tokio::test]
#[cfg(unix)]
async fn file_revision_tracks_external_and_app_writes_through_a_persistent_handle() {
    use crate::infra::path_authority::PathAuthority;

    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("revision.pgn");
    let registry = directory.path().join("registry.json");
    std::fs::write(&path, "[Event \"Initial\"]\n\n1. e4 *\n").expect("initial PGN");
    let mut authority = PathAuthority::open(registry, vec![]).expect("path authority");
    let handle = promote_pgn_file(&mut authority, &path);
    let app = mock_app();
    {
        let state = app.state::<AppState>();
        state
            .pgn_path_authority
            .install(authority)
            .expect("path authority lock");
    }

    let initial = file_revision_through_capability(&app, &handle)
        .await
        .expect("initial revision");
    std::fs::write(&path, "[Event \"External\"]\n\n1. d4 d5 *\n").expect("external in-place write");
    let external = file_revision_through_capability(&app, &handle)
        .await
        .expect("revision after external write");
    assert_ne!(external, initial);

    write_through_capability(
        &app,
        &handle,
        0,
        "[Event \"Application\"]\n\n1. c4 e5 *\n".into(),
    )
    .await
    .expect("application write");
    let application = file_revision_through_capability(&app, &handle)
        .await
        .expect("revision after application write");
    assert_ne!(application, external);

    let (resolved, repository) = {
        let state = app.state::<AppState>();
        (
            resolve_pgn(
                &state,
                &handle,
                crate::infra::path_authority::PathOperation::ReadPgn,
            )
            .expect("persistent handle remains usable"),
            state.pgn_repository.clone(),
        )
    };
    let games = read_games_core(resolved, 0, 0, &CancellationToken::new(), &repository)
        .await
        .expect("read through rebound persistent handle");
    assert_eq!(games.len(), 1);
    assert!(games[0].pgn.contains("[Event \"Application\"]"));
}

#[tokio::test]
#[cfg(unix)]
async fn file_revision_reports_delete_and_external_rename_replace_categories() {
    use crate::{error::ErrorCategory, infra::path_authority::PathAuthority};

    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("deleted.pgn");
    let registry = directory.path().join("deleted-registry.json");
    std::fs::write(&path, "[Event \"Delete\"]\n\n1. e4 *\n").expect("initial PGN");
    let mut authority = PathAuthority::open(registry, vec![]).expect("path authority");
    let handle = promote_pgn_file(&mut authority, &path);
    let app = mock_app();
    {
        let state = app.state::<AppState>();
        state
            .pgn_path_authority
            .install(authority)
            .expect("path authority lock");
    }
    file_revision_through_capability(&app, &handle)
        .await
        .expect("initial revision");
    std::fs::remove_file(&path).expect("delete PGN");
    let deleted = file_revision_through_capability(&app, &handle)
        .await
        .expect_err("deleted file must reject revision");
    assert_eq!(deleted.category(), ErrorCategory::MissingResource);

    let replace_dir = tempfile::tempdir().expect("replacement directory");
    let replaced_path = replace_dir.path().join("replaced.pgn");
    let replace_registry = replace_dir.path().join("replace-registry.json");
    std::fs::write(&replaced_path, "[Event \"Before\"]\n\n1. e4 *\n")
        .expect("initial replacement PGN");
    let mut replace_authority =
        PathAuthority::open(replace_registry, vec![]).expect("replace path authority");
    let replace_handle = promote_pgn_file(&mut replace_authority, &replaced_path);
    let replace_app = mock_app();
    {
        let state = replace_app.state::<AppState>();
        state
            .pgn_path_authority
            .install(replace_authority)
            .expect("path authority lock");
    }
    file_revision_through_capability(&replace_app, &replace_handle)
        .await
        .expect("initial revision before replacement");
    let sibling = replace_dir.path().join("replacement.pgn");
    std::fs::write(&sibling, "[Event \"After\"]\n\n1. d4 *\n").expect("replacement PGN");
    std::fs::rename(&sibling, &replaced_path).expect("rename replacement over PGN");
    let replaced = file_revision_through_capability(&replace_app, &replace_handle)
        .await
        .expect_err("replaced file identity must reject revision");
    assert_eq!(replaced.category(), ErrorCategory::Conflict);
}

#[tokio::test]
async fn read_games_core_returns_complete_pages_and_rejects_missing_ranges() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("two-games.pgn");
    std::fs::write(&path, b"[Event \"A\"]\n\n1. e4\n[Event \"B\"]\n\n1. d4\n").expect("write PGN");
    let app = mock_app();
    let state = app.state::<AppState>();

    let page = read_games_core(
        resolved_for(&directory, &path),
        0,
        1,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .expect("read complete two-game page");
    assert_eq!(page.len(), 2);
    assert!(page[0].pgn.starts_with("[Event \"A\"]"));
    assert!(page[1].pgn.starts_with("[Event \"B\"]"));
    assert!(page.iter().all(|game| game.present));
    assert_eq!(page[0].revision, page[1].revision);
    assert_eq!(page[0].stamp, game_stamp(b"[Event \"A\"]\n\n1. e4\n"));
    assert_eq!(page[1].stamp, game_stamp(b"[Event \"B\"]\n\n1. d4\n"));

    let partial = read_games_core(
        resolved_for(&directory, &path),
        1,
        2,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await;
    assert!(matches!(
        partial,
        Err(Error::InvalidInput(message)) if message == "game index is out of bounds"
    ));

    let missing = read_games_core(
        resolved_for(&directory, &path),
        2,
        2,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await;
    assert!(matches!(
        missing,
        Err(Error::InvalidInput(message)) if message == "game index is out of bounds"
    ));
}

fn seed_page_ranges(
    directory: &tempfile::TempDir,
    path: &Path,
    repository: &PgnRepository,
    ranges: Vec<GameRange>,
) {
    repository
        .retain_if_within_budget(
            snapshot_key(&snapshot_for(directory, path)),
            ranges.into(),
            RangeRetention::EvictOthers,
        )
        .expect("seed cached page ranges");
}

#[tokio::test]
async fn page_byte_budget_returns_fitting_prefix_with_unchanged_stamps() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("prefix.pgn");
    let pgn = b"[Event \"A\"]\n\n1. e4 *\n[Event \"B\"]\n\n1. d4 *\n[Event \"C\"]\n\n1. c4 *\n";
    std::fs::write(&path, pgn).expect("write PGN");
    let app = mock_app();
    let state = app.state::<AppState>();
    let expected = read_games_core(
        resolved_for(&directory, &path),
        1,
        2,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .expect("read complete fitting range");
    let mut ranges = scan_games(Cursor::new(pgn)).expect("scan real game ranges");
    let fitting_bytes = ranges[2].end - ranges[1].start;
    let suffix_start = pgn.len() as u64;
    ranges.push(GameRange {
        start: suffix_start,
        end: suffix_start + MAX_PAGE_BYTES as u64 - fitting_bytes + 1,
    });
    seed_page_ranges(&directory, &path, &state.pgn_repository, ranges);

    let page = read_games_core(
        resolved_for(&directory, &path),
        1,
        3,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .expect("read fitting prefix");
    assert_eq!(page.len(), 2);
    assert_eq!(
        page, expected,
        "PGN, stamp, revision and presence stay identical"
    );
}

#[tokio::test]
async fn page_byte_budget_never_reads_excluded_suffix_past_eof() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("unread-suffix.pgn");
    let pgn = b"[Event \"A\"]\n\n1. e4 *\n";
    std::fs::write(&path, pgn).expect("write PGN");
    let app = mock_app();
    let state = app.state::<AppState>();
    let eof = pgn.len() as u64;
    seed_page_ranges(
        &directory,
        &path,
        &state.pgn_repository,
        vec![
            GameRange { start: 0, end: eof },
            // This game meets the per-game limit, but read_exact would fail past EOF.
            GameRange {
                start: eof + 1,
                end: eof + 1 + MAX_PAGE_BYTES as u64,
            },
        ],
    );

    let page = read_games_core(
        resolved_for(&directory, &path),
        0,
        1,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .expect("excluded suffix must never be read");
    assert_eq!(page.len(), 1);
    assert_eq!(page[0].pgn.as_bytes(), pgn);
}

#[tokio::test]
async fn page_byte_budget_includes_exact_sum_and_excludes_next_game() {
    assert_eq!(
        MAX_PAGE_BYTES,
        10 * 1024 * 1024,
        "d-20261004-02 fixes the page budget at 10 MiB"
    );
    assert_eq!(
        MAX_PAGE_BYTES, MAX_PGN_BYTES,
        "d-20261004-02 requires equal page and game byte budgets"
    );
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("exact-budget.pgn");
    let game_bytes = 16 * 1024;
    let mut pgn = b"[Event \"Exact\"]\n\n1. e4 *\n".to_vec();
    pgn.resize(game_bytes, b' ');
    std::fs::write(&path, &pgn).expect("write small PGN");
    let app = mock_app();
    let state = app.state::<AppState>();
    let expected = read_games_core(
        resolved_for(&directory, &path),
        0,
        0,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .expect("read real game");
    let fitting_games = MAX_PAGE_BYTES / game_bytes;
    assert_eq!(fitting_games * game_bytes, MAX_PAGE_BYTES);
    assert!(fitting_games < MAX_PAGE_LEN);
    // Reuse an in-file range to exercise the exact production budget with a small fixture.
    seed_page_ranges(
        &directory,
        &path,
        &state.pgn_repository,
        vec![
            GameRange {
                start: 0,
                end: game_bytes as u64
            };
            fitting_games + 1
        ],
    );

    let page = read_games_core(
        resolved_for(&directory, &path),
        0,
        fitting_games as i32,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .expect("read page landing exactly on budget");
    assert_eq!(page.len(), fitting_games);
    assert_eq!(
        page.iter().map(|game| game.pgn.len()).sum::<usize>(),
        MAX_PAGE_BYTES
    );
    assert!(page.iter().all(|game| game == &expected[0]));
}

#[tokio::test]
async fn page_byte_budget_returns_omission_for_oversized_first_game() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("oversized-first.pgn");
    let pgn = b"[Event \"A\"]\n\n1. e4 *\n";
    let mut file_bytes = pgn.to_vec();
    file_bytes.resize(IO_CHUNK_LEN, b' ');
    std::fs::write(&path, &file_bytes).expect("write PGN");
    let app = mock_app();
    let state = app.state::<AppState>();
    for bytes in [MAX_PGN_BYTES as u64 + 1, u64::MAX] {
        seed_page_ranges(
            &directory,
            &path,
            &state.pgn_repository,
            vec![
                GameRange {
                    start: 0,
                    end: pgn.len() as u64,
                },
                GameRange {
                    start: 0,
                    end: bytes,
                },
                GameRange { start: 0, end: 1 },
            ],
        );
        let prefix = read_games_core(
            resolved_for(&directory, &path),
            0,
            2,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .expect("later oversized game stops the readable prefix");
        assert_eq!(prefix.len(), 1);
        assert_eq!(prefix[0].pgn.as_bytes(), pgn);

        let (hook, mut entered, _release) = BoundedHook::new();
        state
            .pgn_repository
            .set_read_chunk_hook(Some(hook))
            .expect("read chunk hook");
        let page = read_games_core(
            resolved_for(&directory, &path),
            1,
            2,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await;
        assert_eq!(
            entered.try_recv(),
            Err(tokio::sync::oneshot::error::TryRecvError::Empty),
            "oversized omission must not read any body chunks"
        );
        state
            .pgn_repository
            .set_read_chunk_hook(None)
            .expect("clear read chunk hook");
        let page = page.expect("oversized first game is omitted without reading past EOF");
        assert_eq!(page.len(), 1);
        assert_eq!(page[0].omission, Some(GameOmission::TooLarge));
        assert!(page[0].present);
        assert!(page[0].pgn.is_empty());
        assert!(page[0].stamp.is_empty());
        assert_eq!(page[0].revision, prefix[0].revision);
        assert_eq!(
            serde_json::to_value(&page[0]).expect("serialize omission")["omission"],
            "tooLarge"
        );

        let following = read_games_core(
            resolved_for(&directory, &path),
            2,
            2,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .expect("continue after omitted game");
        assert_eq!(following.len(), 1);
        assert_eq!(following[0].pgn, "[");
        assert_eq!(following[0].omission, None);
    }
}

#[tokio::test]
async fn read_games_core_discards_omission_when_revision_changes() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("omission-revision.pgn");
    let original = "[Event \"A\"]\n\n1. e4 *\n";
    let rewritten = "[Event \"Rewritten longer game\"]\n\n1. d4 d5 2. c4 *\n";
    assert!(rewritten.len() > original.len());
    std::fs::write(&path, original).expect("write original PGN");
    let repository = PgnRepository::default();
    seed_page_ranges(
        &directory,
        &path,
        &repository,
        vec![GameRange {
            start: 0,
            end: MAX_PGN_BYTES as u64 + 1,
        }],
    );
    let attempts = Arc::new(AtomicUsize::new(0));
    let action_attempts = attempts.clone();
    let action_path = path.clone();
    repository
        .set_read_attempt_action(Some(Arc::new(move || {
            if action_attempts.fetch_add(1, Ordering::SeqCst) == 0 {
                std::fs::write(&action_path, rewritten).expect("rewrite PGN in place");
            }
        })))
        .expect("attempt action");

    let token = CancellationToken::new();
    let page = read_games_core(resolved_for(&directory, &path), 0, 0, &token, &repository)
        .await
        .expect("omission retried after revision changes");
    assert_eq!(attempts.load(Ordering::SeqCst), 2);
    assert_eq!(page.len(), 1);
    assert!(page[0].present);
    assert_eq!(page[0].pgn, rewritten);
    assert_eq!(page[0].omission, None);
    assert_eq!(page[0].stamp, game_stamp(rewritten.as_bytes()));
    assert_eq!(
        page[0].revision,
        file_revision_core(resolved_for(&directory, &path), &token)
            .await
            .expect("current revision")
    );
}

#[tokio::test]
async fn page_byte_budget_returns_exact_cap_game() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("exact-cap.pgn");
    let mut pgn = String::from("[Event \"Exact cap\"]\n\n1. e4 *\n");
    pgn.extend(std::iter::repeat_n(' ', MAX_PGN_BYTES - pgn.len()));
    assert_eq!(pgn.len(), MAX_PGN_BYTES);
    std::fs::write(&path, &pgn).expect("write exact-cap UTF-8 file");
    let app = mock_app();
    let state = app.state::<AppState>();
    seed_page_ranges(
        &directory,
        &path,
        &state.pgn_repository,
        vec![GameRange {
            start: 0,
            end: MAX_PGN_BYTES as u64,
        }],
    );
    let page = read_games_core(
        resolved_for(&directory, &path),
        0,
        0,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .expect("exact-cap game stays readable");
    assert_eq!(page.len(), 1);
    assert_eq!(page[0].pgn, pgn);
    assert_eq!(page[0].stamp, game_stamp(pgn.as_bytes()));
    assert!(page[0].present);
    assert_eq!(page[0].omission, None);
    assert!(serde_json::to_value(&page[0])
        .expect("serialize readable game")
        .get("omission")
        .is_none());
}

#[tokio::test]
async fn read_game_core_returns_resource_limit_for_oversized_range() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("oversized-single.pgn");
    let mut pgn = b"[Event \"A\"]\n\n1. e4 *\n".to_vec();
    pgn.resize(IO_CHUNK_LEN, b' ');
    std::fs::write(&path, &pgn).expect("write PGN");
    let app = mock_app();
    let state = app.state::<AppState>();
    for bytes in [MAX_PGN_BYTES as u64 + 1, u64::MAX] {
        seed_page_ranges(
            &directory,
            &path,
            &state.pgn_repository,
            vec![GameRange {
                start: 0,
                end: bytes,
            }],
        );
        let (hook, mut entered, _release) = BoundedHook::new();
        state
            .pgn_repository
            .set_read_chunk_hook(Some(hook))
            .expect("read chunk hook");
        let result = read_game_core(
            resolved_for(&directory, &path),
            0,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await;
        assert_eq!(
            entered.try_recv(),
            Err(tokio::sync::oneshot::error::TryRecvError::Empty),
            "oversized range must not read any body chunks"
        );
        state
            .pgn_repository
            .set_read_chunk_hook(None)
            .expect("clear read chunk hook");
        assert!(matches!(result, Err(Error::ResourceLimit(_))));
    }
}

#[tokio::test]
async fn page_byte_budget_checks_whole_requested_range_before_selection() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("missing-end.pgn");
    let pgn = b"[Event \"A\"]\n\n1. e4 *\n";
    std::fs::write(&path, pgn).expect("write PGN");
    let app = mock_app();
    let state = app.state::<AppState>();
    seed_page_ranges(
        &directory,
        &path,
        &state.pgn_repository,
        vec![
            GameRange {
                start: 0,
                end: pgn.len() as u64,
            },
            GameRange {
                start: 0,
                end: MAX_PAGE_BYTES as u64,
            },
        ],
    );

    let result = read_games_core(
        resolved_for(&directory, &path),
        0,
        2,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await;
    assert!(matches!(
        result,
        Err(Error::InvalidInput(message)) if message == "game index is out of bounds"
    ));
}

#[tokio::test]
async fn page_byte_budget_rejects_inverted_cached_ranges() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("inverted.pgn");
    let pgn = b"[Event \"A\"]\n\n1. e4 *\n";
    std::fs::write(&path, pgn).expect("write PGN");
    let app = mock_app();
    let state = app.state::<AppState>();
    let inverted = GameRange { start: 1, end: 0 };
    for ranges in [
        vec![inverted],
        vec![
            GameRange {
                start: 0,
                end: pgn.len() as u64,
            },
            inverted,
        ],
    ] {
        let end = ranges.len() as i32 - 1;
        seed_page_ranges(&directory, &path, &state.pgn_repository, ranges);
        let result = read_games_core(
            resolved_for(&directory, &path),
            0,
            end,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await;
        assert!(matches!(
            result,
            Err(Error::Conflict(message)) if message == "invalid cached PGN byte range"
        ));
    }
}

#[tokio::test]
async fn read_games_core_preserves_only_the_empty_file_opening_range() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("empty.pgn");
    std::fs::write(&path, b"").expect("write empty PGN");
    let app = mock_app();
    let state = app.state::<AppState>();

    let opening = read_games_core(
        resolved_for(&directory, &path),
        0,
        0,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .expect("empty opening range remains valid");
    assert!(opening.is_empty());

    let missing = read_games_core(
        resolved_for(&directory, &path),
        1,
        1,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await;
    assert!(matches!(
        missing,
        Err(Error::InvalidInput(message)) if message == "game index is out of bounds"
    ));
}

#[tokio::test]
async fn delete_game_refuses_when_an_external_insertion_shifts_the_selected_row() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("insert-before-delete.pgn");
    let original = b"[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n";
    std::fs::write(&path, original).expect("write initial PGN");
    let app = mock_app();
    let state = app.state::<AppState>();
    let selected = read_game_core(
        writable_for(&directory, &path),
        1,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .expect("read selected game");
    let changed = b"[Event \"Inserted\"]\n\n1. c4 *\n\n[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n";
    std::fs::write(&path, changed).expect("insert game before selected row");

    let result = delete_with_snapshot(&directory, &path, 1, selected).await;

    assert!(matches!(result, Err(Error::StaleGame)));
    assert_eq!(std::fs::read(&path).expect("read unchanged PGN"), changed);
}

#[tokio::test]
async fn delete_game_uses_revision_to_distinguish_moved_equal_text_duplicates() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("duplicate-delete.pgn");
    let duplicate = b"[Event \"Same\"]\n\n1. e4 *\n";
    let original = [duplicate.as_slice(), b"\n", duplicate.as_slice()].concat();
    std::fs::write(&path, &original).expect("write duplicate PGNs");
    let app = mock_app();
    let state = app.state::<AppState>();
    let selected = read_game_core(
        writable_for(&directory, &path),
        1,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .expect("read second duplicate");
    assert_eq!(selected.stamp, game_stamp(duplicate));
    let inserted = b"[Event \"Inserted\"]\n\n1. c4 *\n\n";
    let changed = [inserted.as_slice(), original.as_slice()].concat();
    std::fs::write(&path, &changed).expect("shift duplicate rows");

    let result = delete_with_snapshot(&directory, &path, 1, selected).await;

    assert!(matches!(result, Err(Error::StaleGame)));
    assert_eq!(std::fs::read(&path).expect("read unchanged PGN"), changed);
}

#[tokio::test]
async fn write_at_revision_refuses_a_moved_equal_text_duplicate() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("duplicate-write.pgn");
    // Each game's range includes its blank line, so all three have the same stamp.
    let duplicate = b"[Event \"Same\"]\n\n1. e4 *\n\n";
    let original = duplicate.repeat(3);
    std::fs::write(&path, &original).expect("write duplicate PGNs");
    let app = mock_app();
    let state = app.state::<AppState>();
    let selected = read_game_core(
        writable_for(&directory, &path),
        1,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .expect("read second duplicate");
    let inserted = b"[Event \"Inserted\"]\n\n1. c4 *\n\n";
    let changed = [inserted.as_slice(), original.as_slice()].concat();
    std::fs::write(&path, &changed).expect("shift duplicate rows");

    let lease = state.operations.accept("write_game").expect("accept write");
    let result = write_game_core(
        lease,
        writable_for(&directory, &path),
        1,
        "[Event \"Same\"]\n[Section \"x\"]\n\n1. e4 *\n".into(),
        WriteExpectation::GameAtRevision {
            stamp: selected.stamp,
            revision: selected.revision,
        },
        state.pgn_repository.clone(),
        None,
    )
    .await;

    assert!(matches!(result, Err(Error::StaleGame)));
    assert_eq!(std::fs::read(&path).expect("read unchanged PGN"), changed);
}

#[cfg(unix)]
#[tokio::test]
async fn write_at_revision_replaces_only_the_selected_game() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("revision-write.pgn");
    std::fs::write(
        &path,
        b"[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n",
    )
    .expect("write PGN");
    let app = mock_app();
    let state = app.state::<AppState>();
    let selected = read_game_core(
        writable_for(&directory, &path),
        1,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .expect("read selected game");

    let lease = state.operations.accept("write_game").expect("accept write");
    write_game_core(
        lease,
        writable_for(&directory, &path),
        1,
        "[Event \"B\"]\n[Section \"x\"]\n\n1. d4 *\n".into(),
        WriteExpectation::GameAtRevision {
            stamp: selected.stamp,
            revision: selected.revision,
        },
        state.pgn_repository.clone(),
        None,
    )
    .await
    .expect("write at the current revision");

    assert_eq!(
        std::fs::read(&path).expect("read PGN"),
        b"[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n[Section \"x\"]\n\n1. d4 *\n"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn replacing_the_first_game_keeps_it_directly_after_a_byte_order_mark() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("bom-write.pgn");
    std::fs::write(&path, b"\xef\xbb\xbf[Event \"A\"]\n\n1. e4 *\n").expect("write PGN");
    let app = mock_app();
    let state = app.state::<AppState>();
    let selected = read_game_core(
        writable_for(&directory, &path),
        0,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .expect("read first game");

    let lease = state.operations.accept("write_game").expect("accept write");
    write_game_core(
        lease,
        writable_for(&directory, &path),
        0,
        "[Event \"Saved\"]\n\n1. d4 *\n".into(),
        WriteExpectation::Game {
            stamp: selected.stamp,
        },
        state.pgn_repository.clone(),
        None,
    )
    .await
    .expect("replace first game");

    assert_eq!(
        std::fs::read(&path).expect("read PGN"),
        b"\xef\xbb\xbf[Event \"Saved\"]\n\n1. d4 *\n"
    );
}

#[tokio::test]
async fn delete_game_refuses_when_the_selected_game_was_edited() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("edited-delete.pgn");
    std::fs::write(&path, b"[Event \"Before\"]\n\n1. e4 *\n").expect("write PGN");
    let app = mock_app();
    let state = app.state::<AppState>();
    let selected = read_game_core(
        writable_for(&directory, &path),
        0,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .expect("read selected game");
    let changed = b"[Event \"Changed after display\"]\n\n1. d4 d5 *\n";
    std::fs::write(&path, changed).expect("edit selected game");

    let result = delete_with_snapshot(&directory, &path, 0, selected).await;

    assert!(matches!(result, Err(Error::StaleGame)));
    assert_eq!(std::fs::read(&path).expect("read unchanged PGN"), changed);
}

#[tokio::test]
async fn delete_game_refuses_a_range_holding_several_games_like_the_batch() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("several-games-delete.pgn");
    // The scanner reads the headerless `1. c4` as part of game 1.
    let original = b"[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n\n1. c4 *\n";
    std::fs::write(&path, original).expect("write PGN");
    let (revision, stamps) = fresh_revision_and_stamps(&path);
    assert_eq!(stamps.len(), 2);
    let app = mock_app();
    let state = app.state::<AppState>();
    let lease = state
        .operations
        .accept("delete_game")
        .expect("accept delete");

    let result = delete_game_core(
        lease,
        writable_for(&directory, &path),
        1,
        stamps[1].clone(),
        revision,
        state.pgn_repository.clone(),
        None,
    )
    .await;

    let error = result.expect_err("a range holding two games is refused");
    assert_eq!(
        error.pgn_batch_refusal(),
        Some(PgnBatchRefusal {
            game: 1,
            reason: PgnBatchRefusalReason::SeveralGames,
        })
    );
    assert_eq!(std::fs::read(&path).expect("read unchanged PGN"), original);
}

#[tokio::test]
async fn delete_game_of_the_first_game_after_a_bom_adds_no_newline() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("bom-delete.pgn");
    let original =
        b"\xEF\xBB\xBF[Event \"A\"]\r\n\r\n1. e4 *\r\n\r\n[Event \"B\"]\r\n\r\n1. d4 *\r\n";
    std::fs::write(&path, original).expect("write PGN");
    let (revision, stamps) = fresh_revision_and_stamps(&path);
    let app = mock_app();
    let state = app.state::<AppState>();
    let lease = state
        .operations
        .accept("delete_game")
        .expect("accept delete");

    delete_game_core(
        lease,
        writable_for(&directory, &path),
        0,
        stamps[0].clone(),
        revision,
        state.pgn_repository.clone(),
        None,
    )
    .await
    .expect("delete the first game");

    assert_eq!(
        std::fs::read(&path).expect("read PGN"),
        b"\xEF\xBB\xBF[Event \"B\"]\r\n\r\n1. d4 *\r\n"
    );
}

#[tokio::test]
async fn delete_game_requires_the_selected_game_stamp_at_the_expected_revision() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("wrong-stamp-delete.pgn");
    let original = b"[Event \"Current\"]\n\n1. e4 *\n";
    std::fs::write(&path, original).expect("write PGN");
    let app = mock_app();
    let state = app.state::<AppState>();
    let mut selected = read_game_core(
        writable_for(&directory, &path),
        0,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .expect("read selected game");
    selected.stamp = "different-game-stamp".into();

    let result = delete_with_snapshot(&directory, &path, 0, selected).await;

    assert!(matches!(result, Err(Error::StaleGame)));
    assert_eq!(std::fs::read(&path).expect("read unchanged PGN"), original);
}

#[tokio::test]
async fn delete_game_refuses_an_out_of_range_row_as_stale_with_current_revision() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("missing-delete.pgn");
    let original = b"[Event \"Before\"]\n\n1. e4 *\n";
    std::fs::write(&path, original).expect("write PGN");
    let app = mock_app();
    let state = app.state::<AppState>();
    let selected = read_game_core(
        writable_for(&directory, &path),
        0,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .expect("read selected game");

    let result = delete_with_snapshot(&directory, &path, 1, selected).await;

    assert!(matches!(result, Err(Error::StaleGame)));
    assert_eq!(std::fs::read(&path).expect("read unchanged PGN"), original);
}

#[tokio::test]
async fn delete_game_rejects_a_changed_commit_snapshot_without_mutating_it() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("changed-commit-snapshot.pgn");
    let original = b"[Event \"Before\"]\n\n1. e4 *\n";
    std::fs::write(&path, original).expect("write PGN");
    let app = mock_app();
    let state = app.state::<AppState>();
    let repository = state.pgn_repository.clone();
    let resolved = writable_for(&directory, &path);
    let cancellation = CancellationToken::new();
    let (key, games) = scan_current(
        resolved.pgn_snapshot().expect("scan snapshot"),
        &repository,
        &cancellation,
    )
    .await
    .expect("scan current PGN");
    let target = games[0];
    let changed = b"[Event \"Changed externally\"]\n\n1. d4 d5 *\n";
    std::fs::write(&path, changed).expect("change PGN after scan");

    let result = commit_pgn_mutation(
        resolved,
        key,
        PgnMutation {
            target,
            replacement: None,
            expectation: Some(WriteExpectation::Game {
                stamp: game_stamp(original),
            }),
            stale_on_snapshot_change: true,
            operation_name: "delete_game",
            rebind: None,
        },
        &repository,
        &cancellation,
    )
    .await;

    assert!(matches!(result, Err(Error::StaleGame)));
    assert_eq!(
        std::fs::read(&path).expect("read unchanged changed PGN"),
        changed
    );
}

#[tokio::test]
async fn delete_game_succeeds_when_the_selected_snapshot_is_unchanged() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("current-delete.pgn");
    let first = b"[Event \"First\"]\n\n1. e4 *\n";
    let second = b"[Event \"Second\"]\n\n1. d4 *\n";
    std::fs::write(&path, [first.as_slice(), b"\n", second.as_slice()].concat())
        .expect("write PGN");
    let app = mock_app();
    let state = app.state::<AppState>();
    let selected = read_game_core(
        writable_for(&directory, &path),
        1,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .expect("read selected game");

    delete_with_snapshot(&directory, &path, 1, selected)
        .await
        .expect("delete current row");

    assert_eq!(
        std::fs::read(&path).expect("read edited PGN"),
        [first.as_slice(), b"\n"].concat()
    );
}

#[tokio::test]
async fn read_game_stamps_exact_bom_prefixed_crlf_game_bytes() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("stamped-games.pgn");
    let first = b"[Event \"A\"]\r\n\r\n1. e4 *\r\n";
    let second = b"[Event \"B\"]\r\n\r\n1. d4 *\r\n";
    let mut fixture = b"\xef\xbb\xbf".to_vec();
    fixture.extend_from_slice(first);
    fixture.extend_from_slice(second);
    std::fs::write(&path, fixture).expect("write PGN fixture");
    let app = mock_app();
    let state = app.state::<AppState>();

    let game = read_game_core(
        resolved_for(&directory, &path),
        1,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .expect("read second game with stamp");

    assert_eq!(game.pgn.as_bytes(), second);
    assert_eq!(game.stamp, game_stamp(second));
    assert!(game.present);
    assert!(!game.revision.is_empty());
}

#[tokio::test]
async fn read_game_returns_the_empty_end_slot_and_rejects_beyond_it() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("end-slot.pgn");
    std::fs::write(&path, b"[Event \"A\"]\n\n1. e4 *\n").expect("write PGN fixture");
    let app = mock_app();
    let state = app.state::<AppState>();

    let end = read_game_core(
        resolved_for(&directory, &path),
        1,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .expect("read the append slot");
    assert_eq!(end.pgn, "");
    assert_eq!(end.stamp, game_stamp(b""));
    assert!(!end.present);

    let beyond = read_game_core(
        resolved_for(&directory, &path),
        2,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await;
    assert!(matches!(beyond, Err(Error::InvalidInput(_))));
}

#[tokio::test]
#[cfg(unix)]
async fn game_cas_at_end_of_empty_file_appends_and_returns_readback_stamp() {
    use crate::infra::path_authority::PathAuthority;

    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("empty-capability.pgn");
    let registry = directory.path().join("registry.json");
    std::fs::write(&path, b"").expect("write empty PGN");
    let mut authority = PathAuthority::open(registry, vec![]).expect("open authority");
    let handle = promote_pgn_file(&mut authority, &path);
    let app = mock_app();
    {
        let state = app.state::<AppState>();
        state
            .pgn_path_authority
            .install(authority)
            .expect("path authority lock");
    }
    let before = {
        let state = app.state::<AppState>();
        read_game_core(
            resolve_pgn(
                &state,
                &handle,
                crate::infra::path_authority::PathOperation::ReadPgn,
            )
            .expect("resolve empty PGN"),
            0,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .expect("read empty slot")
    };
    assert!(!before.present);
    assert_eq!(before.stamp, game_stamp(b""));

    let submitted = "[Event \"Created\"]\n\n1. e4 *\n";
    let written = write_through_capability(&app, &handle, 0, submitted.into())
        .await
        .expect("CAS write into empty slot");
    let after = {
        let state = app.state::<AppState>();
        read_game_core(
            resolve_pgn(
                &state,
                &handle,
                crate::infra::path_authority::PathOperation::ReadPgn,
            )
            .expect("resolve written PGN"),
            0,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .expect("read written game")
    };
    assert!(after.present);
    assert_eq!(written.stamp.as_deref(), Some(after.stamp.as_str()));
    assert_eq!(written.revision.as_deref(), Some(after.revision.as_str()));
    assert_eq!(
        written.revision.as_deref(),
        Some(
            file_revision_through_capability(&app, &handle)
                .await
                .expect("revision after write")
                .as_str()
        )
    );
    assert_eq!(after.pgn.trim(), submitted.trim());
}

#[tokio::test]
async fn stale_game_cas_refuses_without_changing_file_bytes() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("stale-cas.pgn");
    let original = b"[Event \"Before\"]\n\n1. e4 *\n";
    std::fs::write(&path, original).expect("write initial PGN");
    let app = mock_app();
    let state = app.state::<AppState>();
    let stale = read_game_core(
        writable_for(&directory, &path),
        0,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .expect("read original game");
    let changed = b"[Event \"External\"]\n\n1. d4 d5 2. c4 *\n";
    std::fs::write(&path, changed).expect("external in-place write");

    let lease = state.operations.accept("write_game").expect("accept write");
    let result = write_game_core(
        lease,
        writable_for(&directory, &path),
        0,
        "[Event \"Replacement\"]\n\n1. c4 *\n".into(),
        WriteExpectation::Game { stamp: stale.stamp },
        state.pgn_repository.clone(),
        None,
    )
    .await;

    assert!(matches!(result, Err(Error::StaleGame)));
    assert_eq!(std::fs::read(&path).expect("read unchanged PGN"), changed);
}

#[tokio::test]
#[cfg(unix)]
async fn append_expectation_succeeds_at_end_and_rejects_after_another_append() {
    use crate::infra::path_authority::PathAuthority;

    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("append-cas.pgn");
    let registry = directory.path().join("registry.json");
    std::fs::write(&path, b"[Event \"A\"]\n\n1. e4 *\n").expect("write initial PGN");
    let mut authority = PathAuthority::open(registry, vec![]).expect("open authority");
    let handle = promote_pgn_file(&mut authority, &path);
    let app = mock_app();
    let state = app.state::<AppState>();
    state
        .pgn_path_authority
        .install(authority)
        .expect("path authority lock");
    let result = write_game_core(
        state
            .operations
            .accept("write_game")
            .expect("accept append"),
        resolve_pgn(
            &state,
            &handle,
            crate::infra::path_authority::PathOperation::WritePgn,
        )
        .expect("resolve writable PGN"),
        1,
        "[Event \"B\"]\n\n1. d4 *\n".into(),
        WriteExpectation::Append,
        state.pgn_repository.clone(),
        Some(PgnCapabilityRebind {
            authority: state.pgn_path_authority.clone(),
            path_ref: handle.path_ref().clone(),
            binding: None,
        }),
    )
    .await
    .expect("append at current end");
    assert!(result.stamp.is_some());
    let after_first = std::fs::read(&path).expect("read first append");
    let stale = append_through_capability(
        &app,
        &handle,
        1,
        "[Event \"Wrong end\"]\n\n1. c4 *\n".into(),
    )
    .await;
    assert!(matches!(stale, Err(Error::StaleGame)));
    assert_eq!(
        std::fs::read(&path).expect("read after stale append"),
        after_first
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[cfg(unix)]
async fn committed_write_returns_no_stamp_if_post_commit_readback_differs() {
    use crate::infra::path_authority::PathAuthority;

    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("post-commit-change.pgn");
    let registry = directory.path().join("registry.json");
    std::fs::write(&path, b"[Event \"A\"]\n\n1. e4 *\n").expect("write initial PGN");
    let mut authority = PathAuthority::open(registry, vec![]).expect("open authority");
    let handle = promote_pgn_file(&mut authority, &path);
    let app = mock_app();
    let state = app.state::<AppState>();
    state
        .pgn_path_authority
        .install(authority)
        .expect("path authority lock");
    let (hook, entered, release) = BoundedHook::new();
    state
        .pgn_repository
        .set_post_commit_hook(Some(hook))
        .expect("set post-commit hook");
    let writer_app = app.clone();
    let writer_handle = handle.clone();
    let task = tokio::spawn(async move {
        write_through_capability(
            &writer_app,
            &writer_handle,
            0,
            "[Event \"Written\"]\n\n1. d4 *\n".into(),
        )
        .await
    });
    tokio::time::timeout(Duration::from_secs(5), entered)
        .await
        .expect("post-commit hook entry timeout")
        .expect("post-commit hook entry");
    std::fs::write(&path, b"[Event \"External\"]\n\n1. c4 *\n")
        .expect("external in-place write after commit");
    drop(release);

    let written = task.await.expect("join writer").expect("committed write");
    assert_eq!(written.stamp, None);
    assert_eq!(written.revision, None);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[cfg(unix)]
async fn committed_write_returns_success_without_stamp_if_readback_fails() {
    use crate::infra::path_authority::PathAuthority;

    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("post-commit-read-failure.pgn");
    let registry = directory.path().join("registry.json");
    std::fs::write(&path, b"[Event \"A\"]\n\n1. e4 *\n").expect("write initial PGN");
    let mut authority = PathAuthority::open(registry, vec![]).expect("open authority");
    let handle = promote_pgn_file(&mut authority, &path);
    let app = mock_app();
    let state = app.state::<AppState>();
    state
        .pgn_path_authority
        .install(authority)
        .expect("path authority lock");
    let (hook, entered, release) = BoundedHook::new();
    state
        .pgn_repository
        .set_post_commit_hook(Some(hook))
        .expect("set post-commit hook");
    let writer_app = app.clone();
    let writer_handle = handle.clone();
    let task = tokio::spawn(async move {
        write_through_capability(
            &writer_app,
            &writer_handle,
            0,
            "[Event \"Written\"]\n\n1. d4 *\n".into(),
        )
        .await
    });
    tokio::time::timeout(Duration::from_secs(5), entered)
        .await
        .expect("post-commit hook entry timeout")
        .expect("post-commit hook entry");
    std::fs::write(&path, b"[Event \"External\"]\n\n1. e4 {\n")
        .expect("replace bytes with an unclosed brace comment after commit");
    drop(release);

    let written = task.await.expect("join writer").expect("committed write");
    assert_eq!(written.stamp, None);
    assert_eq!(written.revision, None);
}

#[tokio::test]
async fn cancel_long_single_game_read() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("long-game.pgn");
    let mut content = String::from("[Event \"Long Game\"]\n\n");
    while content.len() < 128 * 1024 {
        content.push_str("1. e4 e5 2. Nf3 Nc6 { Comment padding to ensure multiple read chunks } ");
    }
    content.push_str("1-0\n");
    std::fs::write(&path, content.as_bytes()).expect("write large PGN");

    let app = mock_app();
    let state = app.state::<AppState>();
    let resolved = resolved_for(&directory, &path);
    let token = CancellationToken::new();

    let (hook, entered, release) = BoundedHook::new();
    state
        .pgn_repository
        .set_read_chunk_hook(Some(hook))
        .expect("set read chunk hook");

    let repo = state.pgn_repository.clone();
    let token_clone = token.clone();
    let read_task =
        tokio::spawn(async move { read_games_core(resolved, 0, 0, &token_clone, &repo).await });

    // Prove stopping already-running actual read work: wait until chunk reading is active
    tokio::time::timeout(Duration::from_secs(5), entered)
        .await
        .expect("read chunk entered timeout")
        .expect("entered must receive");

    // Cancel while running in the chunk reading loop
    token.cancel();
    drop(release);

    let result = read_task.await.expect("read task must join");
    assert!(matches!(result, Err(Error::Cancellation)));
}

#[test]
fn ranges_preserve_bom_line_endings_and_comment_headers() {
    let data = b"\xef\xbb\xbf[Event \"A\"]\r\n\r\n1. e4 {\r\n[Event \"not a tag\"]\r\n} e5\r\n[Event \"B\"]\r\n\r\n1. d4\r\n";
    let ranges = scan_games(Cursor::new(data)).expect("scan PGN");
    assert_eq!(ranges.len(), 2);
    assert_eq!(
        &data[ranges[0].start as usize..ranges[0].end as usize],
        b"[Event \"A\"]\r\n\r\n1. e4 {\r\n[Event \"not a tag\"]\r\n} e5\r\n"
    );
}

#[test]
fn empty_short_and_non_utf8_inputs_are_exact() {
    assert!(scan_games(Cursor::new(b"".as_slice()))
        .expect("empty scan")
        .is_empty());
    // A partial BOM or a stray byte is text read as Windows-1252, not a refusal.
    scan_games(Cursor::new(b"\xef\xbb".as_slice())).expect("partial BOM scans as text");
    scan_games(Cursor::new(b"\xff".as_slice())).expect("stray byte scans as text");
    assert!(scan_games(Cursor::new(b"[Event \"A\"]\n\n1. e4 {".as_slice())).is_err());
}

fn pickup_parser_events(data: &[u8], skip: bool) -> Vec<Vec<u8>> {
    struct Events {
        event: Vec<u8>,
        skip: bool,
    }

    impl pgn_reader::Visitor for Events {
        type Result = Vec<u8>;

        fn header(&mut self, key: &[u8], value: pgn_reader::RawHeader<'_>) {
            if key == b"Event" {
                self.event = value.as_bytes().to_vec();
            }
        }

        fn end_headers(&mut self) -> pgn_reader::Skip {
            pgn_reader::Skip(self.skip)
        }

        fn end_game(&mut self) -> Self::Result {
            std::mem::take(&mut self.event)
        }
    }

    let mut reader = pgn_reader::BufferedReader::new(Cursor::new(data));
    let mut visitor = Events {
        event: Vec::new(),
        skip,
    };
    let mut events = Vec::new();
    while let Some(event) = reader
        .read_game(&mut visitor)
        .expect("parse pickup fixture")
    {
        events.push(event);
    }
    events
}

fn assert_pickup_header_ranges(expected_games: &[&str], expected_events: &[&[u8]]) {
    assert_pickup_header_ranges_and_sans(expected_games, expected_events, None);
}

fn pickup_parser_sans(data: &[u8]) -> Vec<usize> {
    struct Sans {
        count: usize,
    }

    impl pgn_reader::Visitor for Sans {
        type Result = usize;

        fn san(&mut self, _san: pgn_reader::SanPlus) {
            self.count += 1;
        }

        fn end_game(&mut self) -> Self::Result {
            std::mem::take(&mut self.count)
        }
    }

    let mut reader = pgn_reader::BufferedReader::new(Cursor::new(data));
    let mut visitor = Sans { count: 0 };
    let mut sans = Vec::new();
    while let Some(count) = reader
        .read_game(&mut visitor)
        .expect("parse pickup SAN fixture")
    {
        sans.push(count);
    }
    sans
}

fn assert_pickup_header_ranges_and_sans(
    expected_games: &[&str],
    expected_events: &[&[u8]],
    expected_sans: Option<&[usize]>,
) {
    assert_eq!(expected_games.len(), expected_events.len());
    if let Some(expected_sans) = expected_sans {
        assert_eq!(expected_games.len(), expected_sans.len());
    }
    let mut failures = Vec::new();
    assert_scan_fixture_variants("", expected_games, |data, ranges| {
        for skip in [false, true] {
            let events = pickup_parser_events(data, skip);
            println!("pickup: skip={skip}, data={data:?}, ranges={ranges:?}, events={events:?}");
            if events != expected_events || events.len() != ranges.len() {
                failures.push(format!("skip={skip}, data={data:?}, events={events:?}"));
            }
            if !skip {
                if let Some(expected_sans) = expected_sans {
                    let sans = pickup_parser_sans(data);
                    if sans != expected_sans {
                        failures.push(format!("sans data={data:?}, sans={sans:?}"));
                    }
                }
            }
            for (index, (range, expected_event)) in ranges.iter().zip(expected_events).enumerate() {
                let bytes = &data[range.start as usize..range.end as usize];
                let events = pickup_parser_events(bytes, skip);
                if events != [*expected_event] {
                    failures.push(format!("skip={skip}, range={range:?}, events={events:?}"));
                }
                if !skip {
                    if let Some(expected_sans) = expected_sans {
                        let sans = pickup_parser_sans(bytes);
                        if sans != [expected_sans[index]] {
                            failures.push(format!("sans range={range:?}, sans={sans:?}"));
                        }
                    }
                }
            }
        }
    });
    assert!(
        failures.is_empty(),
        "real parser header events: {failures:#?}"
    );
}

#[test]
fn pgn_scanner_pickup_header_key_horizontal_separators() {
    for separator in [" ", "  ", "\t", " \t ", "\t \t"] {
        assert_pickup_header_ranges(
            &[
                &format!("[Event{separator}\" A \"]\n\n1. e4 *\n"),
                &format!("[Event{separator}\"B\"]\n\n1. d4 *\n"),
            ],
            &[b" A ", b"B"],
        );
    }
}

#[test]
fn pgn_scanner_pickup_c1_percent_after_blank_separator() {
    assert_pickup_header_ranges(
        &["[Event \"A\"]\n\n% comment\n", "[Event \"B\"]\n"],
        &[b"A", b"B"],
    );
}

#[test]
fn pgn_scanner_pickup_c2_indented_percent_continues_headers() {
    for indent in [" ", "\t", " \t"] {
        assert_pickup_header_ranges(
            &[&format!(
                "[Event \"A\"]\n{indent}% comment\n[Event \"B\"]\n"
            )],
            &[b"B"],
        );
    }
}

#[test]
fn pgn_scanner_pickup_p1_indented_tag_continues_headers() {
    for indent in [" ", "\t", " \t"] {
        assert_pickup_header_ranges(
            &[&format!(
                "[Event \"A\"]\n{indent}[Site \"X\"]\n[Event \"B\"]\n"
            )],
            &[b"B"],
        );
    }
}

#[test]
fn pgn_scanner_pickup_pl1_indented_next_game_header() {
    for indent in [" ", "\t", " \t"] {
        assert_pickup_header_ranges(
            &["[Event \"A\"]\n\n", &format!("{indent}[Event \"B\"]\n")],
            &[b"A", b"B"],
        );
    }
}

#[test]
fn pgn_scanner_pickup_escape_and_whitespace_boundary_matrix() {
    for indent in ["", " ", "\t", " \t"] {
        for separator in ["\n", " \t\n"] {
            for escapes in ["% { ignored\n", "% { ignored\n\t% } ignored\n"] {
                for moves in ["", "1. e4 *\n"] {
                    assert_pickup_header_ranges(
                        &[
                            &format!("[Event \"A\"]\n{separator}{moves}{escapes}"),
                            &format!("{indent}[Event \"B\"]\n"),
                        ],
                        &[b"A", b"B"],
                    );
                }
            }
        }
    }
}

#[test]
fn pgn_scanner_pickup_header_only_before_movetext() {
    assert_pickup_header_ranges(
        &["[Event \"empty\"]\n\n", "[Event \"B\"]\n\n1. e4 *"],
        &[b"empty", b"B"],
    );
}

#[test]
fn pgn_scanner_pickup_two_header_only_games() {
    assert_pickup_header_ranges(&["[Event \"A\"]\n\n", "[Event \"B\"]\n"], &[b"A", b"B"]);
}

#[test]
fn pgn_scanner_pickup_header_line_semicolon_ends_block() {
    for first_game in ["[Event \"A\"]\n; comment\n", "[Event \"A\"]\n; { comment\n"] {
        assert_pickup_header_ranges(&[first_game, "[Event \"B\"]\n\n1. e4 *"], &[b"A", b"B"]);
    }
}

#[test]
fn pgn_scanner_pickup_header_line_percent_keeps_block() {
    for game in [
        "[Event \"A\"]\n% comment\n[Site \"B\"]\n\n1. e4 *",
        "[Event \"A\"]\n% { comment\n[Site \"B\"]\n\n1. e4 *",
    ] {
        assert_pickup_header_ranges(&[game], &[b"A"]);
    }
}

#[test]
fn pgn_scanner_pickup_adjacent_and_inline_headers_stay_together() {
    assert_pickup_header_ranges(
        &["[Event \"{literal\"] [Site \"X\\\"Y\"]\n[White \"W\"]\n\n"],
        &[b"{literal"],
    );
}

#[test]
fn pgn_scanner_pickup_blank_lines_inside_brace_comments_do_not_split() {
    assert_pickup_header_ranges(
        &[
            "[Event \"A\"]\n\n{\n\n[Event \"comment\"]\n\n}\n",
            "[Event \"B\"]\n\n1. e4 *",
        ],
        &[b"A", b"B"],
    );
}

#[test]
fn pgn_scanner_pickup_blank_line_inside_headed_movetext_is_one_game() {
    assert_pickup_header_ranges_and_sans(
        &["[Event \"A\"]\n\n1. e4 e5\n\n2. Nf3 Nc6 *"],
        &[b"A"],
        Some(&[4]),
    );
}

#[test]
fn pgn_scanner_pickup_blank_line_after_comment_line_is_one_game() {
    assert_pickup_header_ranges_and_sans(
        &["[Event \"A\"]\n\n{intro}\n\n1. e4 e5\n\n2. Nf3 Nc6 *"],
        &[b"A"],
        Some(&[4]),
    );
}

#[test]
fn pgn_scanner_pickup_headed_games_separated_by_blank_and_tag_stay_two() {
    assert_pickup_header_ranges_and_sans(
        &["[Event \"A\"]\n\n1. e4 *\n", "[Event \"B\"]\n\n1. d4 *"],
        &[b"A", b"B"],
        Some(&[1, 1]),
    );
}

struct PickupOneByteReader<R> {
    inner: R,
    reads: usize,
    error_on_read: Option<(usize, io::ErrorKind)>,
}

impl<R: Read> Read for PickupOneByteReader<R> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        self.reads += 1;
        if let Some((read, kind)) = self.error_on_read {
            if self.reads == read {
                return Err(io::Error::new(kind, "pickup injected read error"));
            }
        }
        let len = buffer.len().min(1);
        self.inner.read(&mut buffer[..len])
    }
}

impl<R: Seek> Seek for PickupOneByteReader<R> {
    fn seek(&mut self, position: SeekFrom) -> io::Result<u64> {
        self.inner.seek(position)
    }
}

#[test]
fn pgn_scanner_pickup_bom_probe_handles_short_reads_and_interruptions() {
    for data in [
        b"\xef\xbb\xbf[Event \"A\"]\r\n\r\n1. e4 *\r\n".as_slice(),
        b"[Event \"A\"]\n\n1. e4 *\n".as_slice(),
        b"*".as_slice(),
        b"*\n".as_slice(),
        b" ".as_slice(),
        b"".as_slice(),
        b"\xef\xbb\xbf".as_slice(),
    ] {
        let expected = scan_games(Cursor::new(data)).expect("scan contiguous fixture");
        for error_on_read in [None, Some((2, io::ErrorKind::Interrupted))] {
            let ranges = scan_games(PickupOneByteReader {
                inner: Cursor::new(data),
                reads: 0,
                error_on_read,
            })
            .expect("scan one-byte reads");
            println!("pickup short reads: data={data:?}, error={error_on_read:?}, {ranges:?}");
            assert_eq!(ranges.len(), expected.len());
            for (range, expected) in ranges.iter().zip(&expected) {
                assert_eq!((range.start, range.end), (expected.start, expected.end));
            }
            if let Some(range) = ranges.first() {
                let start = if data.starts_with(b"\xef\xbb\xbf") {
                    3
                } else {
                    0
                };
                assert_eq!((range.start, range.end), (start, data.len() as u64));
            } else {
                assert!(data.is_empty() || data == b" " || data == b"\xef\xbb\xbf");
            }
        }
    }
}

#[test]
fn pgn_scanner_pickup_bom_probe_reads_partial_bom_as_text_and_preserves_read_errors() {
    for data in [b"\xef".as_slice(), b"\xef\xbb".as_slice()] {
        for error_on_read in [None, Some((2, io::ErrorKind::Interrupted))] {
            scan_games(PickupOneByteReader {
                inner: Cursor::new(data),
                reads: 0,
                error_on_read,
            })
            .expect("partial BOM is scanned as Windows-1252 text");
        }
    }
    assert_eq!(
        scan_games(PickupOneByteReader {
            inner: Cursor::new(b"\xef\xbb\xbf"),
            reads: 0,
            error_on_read: Some((2, io::ErrorKind::PermissionDenied)),
        })
        .expect_err("probe read error must propagate")
        .kind(),
        io::ErrorKind::PermissionDenied
    );
}

#[test]
fn signed_bounds_are_checked_before_conversion() {
    assert!(checked_index(-1).is_err());
    assert!(checked_range(-1, 0).is_err());
    assert!(checked_range(1, 0).is_err());
    assert!(checked_range(0, 1_000).is_err());
    assert_eq!(checked_range(0, 999).expect("bounded range"), (0, 1_000));
}

#[test]
fn header_clusters_and_malformed_headers_do_not_split_games() {
    let data = b"[Event \"A\"]\n[Site \"x\\\"y\"]\n\n1. e4\n[Event \"B\"]\n\n1. d4\n[Event \"unterminated]\n";
    let ranges = scan_games(Cursor::new(data)).expect("scan PGN");
    assert_eq!(ranges.len(), 2);
    assert_eq!(
        &data[ranges[1].start as usize..ranges[1].end as usize],
        b"[Event \"B\"]\n\n1. d4\n[Event \"unterminated]\n"
    );
}

#[test]
fn tag_header_grammar_accepts_underscore_and_rejects_empty_tag_names() {
    assert!(is_tag_header("[Tag_Name \"value\"]\n", false));
    assert!(!is_tag_header("[ \"value\"]\n", false));
    assert!(!is_tag_header("[Tag-Name \"value\"]\n", false));
    assert!(!is_tag_header("[Tag_Name \"value\"]\n", true));
}

#[test]
fn inline_tag_header_spans_and_scanner_share_escaped_grammar() {
    let data = b"\xef\xbb\xbf \t[Event \"A\"] [Site \"X\\\"Y\"]\r\n[White \"W\"]\r\n\r\n1. e4 *\r\n[Event \"B\"] [Site \"Z\"]\r\n\r\n1. d4 *\r\n";
    let ranges = scan_games(Cursor::new(data)).unwrap();
    assert_eq!(
        ranges.len(),
        2,
        "inline tags split a single game into fragments"
    );
    assert!(data[ranges[0].start as usize..ranges[0].end as usize].ends_with(b"1. e4 *\r\n"));
    assert!(is_tag_header(
        " [Event \"A\"]\t[Site \"X\\\"Y\"]\r\n",
        false
    ));
    assert!(!is_tag_header("[Event \"A\"] [Broken]", false));
    assert!(!is_tag_header("[Event \"A\"] 1. e4", false));
    // The sibling preface report is not assumed to be a scanner failure.
    for prefix in ["% preface\n", "; preface\n"] {
        let input = format!("{prefix}[Event \"A\"]\n\n1. e4 *\n");
        let ranges = scan_games(Cursor::new(input.as_bytes())).unwrap();
        assert_eq!(ranges.len(), 1);
        assert_eq!(
            &input[ranges[0].start as usize..],
            "[Event \"A\"]\n\n1. e4 *\n"
        );
    }
}

#[test]
fn quotes_inside_a_tag_value_belong_to_it() {
    const EVENT: &str = "[Event \"Memorial \"V. Petrov\"\"]";
    for newline in ["\n", "\r\n"] {
        let games = [
            "[Event \"A\"]\n\n1. e4 *\n\n".to_owned(),
            format!("{EVENT}\n[White \"Jan \"JJ\" Jansen\" ]\n\n1. d4 *\n\n"),
            "[Event \"C\"]\n\n1. c4 *\n".to_owned(),
        ]
        .map(|game| game.replace('\n', newline));
        for order in [[0, 1, 2], [1, 0, 2]] {
            let data = order.map(|index| games[index].as_str()).concat();
            let ranges = scan_games(Cursor::new(data.as_bytes())).unwrap();
            let found: Vec<_> = ranges
                .iter()
                .map(|range| &data[range.start as usize..range.end as usize])
                .collect();
            assert_eq!(found, order.map(|index| games[index].as_str()));
            for game in found {
                refuse_multi_game_range(game.as_bytes()).unwrap();
            }
        }
        for skip in [false, true] {
            let events = pickup_parser_events(games.concat().as_bytes(), skip);
            assert_eq!(
                events,
                [&b"A"[..], &b"Memorial \"V. Petrov\""[..], &b"C"[..]]
            );
        }
    }
    let tags: Vec<_> = opening_tag_pairs(&format!("{EVENT} [Site \"S\"]"))
        .iter()
        .map(|tag| tag.pair.clone())
        .collect();
    assert_eq!(tags, [0..EVENT.len(), EVENT.len() + 1..EVENT.len() + 11]);
    // Blanks may stand between the closing quote and the bracket.
    let line = "[White \"Jan \"JJ\" Jansen\" \t]";
    let value = "Jan \"JJ\" Jansen";
    let spans = tag_value_spans(line.as_bytes()).unwrap();
    assert_eq!(&line[spans[0].value.clone()], value);
    assert_eq!(&line[opening_tag_pairs(line)[0].value.clone()], value);
}

#[test]
fn a_value_without_a_quote_before_a_bracket_ends_at_its_first_quote() {
    for line in ["[Event \"A\" x]", "[Event \"A\" \"B\"", "[Event \"A\""] {
        assert!(!is_tag_header(line, false), "{line}");
        let text = format!("{line}\n[Site \"S\"]\n");
        assert!(opening_tag_pairs(&text).is_empty(), "{line}");
        assert_eq!(
            pickup_parser_events(format!("{line}\n\n1. e4 *\n").as_bytes(), false)[0],
            b"A",
            "{line}"
        );
    }
    // The bracket may stand on the next line, as before.
    assert_eq!(opening_tag_pairs("[Event \"A\"\n]").len(), 1);
}

#[test]
fn a_quote_at_the_end_of_the_read_buffer_is_judged_by_what_follows() {
    struct OneByte<'a>(&'a [u8]);
    impl Read for OneByte<'_> {
        fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
            let count = buffer.len().min(1);
            self.0.read(&mut buffer[..count])
        }
    }
    struct Event(Vec<u8>);
    impl pgn_reader::Visitor for Event {
        type Result = Vec<u8>;
        fn header(&mut self, _key: &[u8], value: pgn_reader::RawHeader<'_>) {
            self.0 = value.as_bytes().to_vec();
        }
        fn end_game(&mut self) -> Self::Result {
            std::mem::take(&mut self.0)
        }
    }
    // Longer than the reader's first fill, so every later byte arrives alone.
    let value = format!("{} \"Q\" and \"R\"", "x".repeat(9_000));
    let game = format!("[Event \"{value}\"  ]\n\n1. e4 *\n");
    let read = pgn_reader::BufferedReader::new(OneByte(game.as_bytes()))
        .read_game(&mut Event(Vec::new()))
        .unwrap();
    assert_eq!(read, Some(value.into_bytes()));
}

#[test]
fn braces_in_quoted_tag_values_do_not_start_comments() {
    let data = b"[Event \"{literal\"]\n\n1. e4\n[Event \"B\"]\n\n1. d4\n";
    assert_eq!(scan_games(Cursor::new(data)).expect("scan PGN").len(), 2);
}

#[test]
fn quoted_literal_brace_without_semicolon_does_not_start_a_comment() {
    assert_scan_variants(
        "",
        &[
            "[Event \"A\"]\n\n1. e4 \"quoted { literal\" e5\n",
            "[Event \"B\"]\n\n1. d4\n",
        ],
    );
}

#[test]
fn escaped_quote_before_literal_brace_keeps_the_brace_quoted() {
    assert_scan_variants(
        "",
        &[
            "[Event \"A\"]\n\n1. e4 \"quoted \\\" { literal\" e5\n",
            "[Event \"B\"]\n\n1. d4\n",
        ],
    );
}

#[test]
fn unterminated_comment_after_a_closing_quote_is_invalid_data() {
    assert_invalid_scan_variants("[Event \"A\"]\n\n1. e4 \"quoted literal\" {unterminated\n");
}

#[test]
fn quoted_semicolon_before_an_unterminated_comment_is_invalid_data() {
    assert_invalid_scan_variants("[Event \"A\"]\n\n1. e4 \"quoted ; literal\" {unterminated\n");
}

#[test]
fn percent_escape_lines_with_unmatched_braces_do_not_mask_games() {
    assert_scan_variants(
        "% { unmatched before games\n",
        &[
            "[Event \"A\"]\n\n1. e4\n% { unmatched between games\n",
            "[Event \"B\"]\n\n1. d4\n",
        ],
    );
}

#[test]
fn inline_semicolon_comments_cannot_open_brace_comments() {
    let data = b"[Event \"A\"]\n\n1. e4 ; { ignored\n[Event \"B\"]\n\n1. d4\n";
    let ranges = scan_games(Cursor::new(data)).expect("scan PGN");
    assert_eq!(ranges.len(), 2);
    assert_eq!(
        &data[ranges[0].start as usize..ranges[0].end as usize],
        b"[Event \"A\"]\n\n1. e4 ; { ignored\n"
    );
    assert_eq!(
        &data[ranges[1].start as usize..ranges[1].end as usize],
        b"[Event \"B\"]\n\n1. d4\n"
    );
}

#[test]
fn semicolons_and_braces_inside_comments_and_quoted_movetext_keep_their_context() {
    let data = b"[Event \"A\"]\n\n1. e4 { ; remains a brace comment\n} \"quoted ; { ignored\" e5\n[Event \"B\"]\n\n1. d4\n";
    let ranges = scan_games(Cursor::new(data)).expect("scan PGN");
    assert_eq!(ranges.len(), 2);
    assert_eq!(
        &data[ranges[0].start as usize..ranges[0].end as usize],
        b"[Event \"A\"]\n\n1. e4 { ; remains a brace comment\n} \"quoted ; { ignored\" e5\n"
    );
}

#[test]
fn line_comments_and_unclosed_brace_comments_are_handled_explicitly() {
    let data = b"  ; { [Event \"ignored\"]\n\t% [Event \"ignored too\"]\n[Event \"A\"]\n\n1. e4\n";
    assert_eq!(scan_games(Cursor::new(data)).expect("scan PGN").len(), 1);
    assert!(scan_games(Cursor::new(
        b"[Event \"A\"]\n\n1. e4 {unterminated".as_slice()
    ))
    .is_err());
    let comment_close = b"[Event \"A\"]\n\n1. e4 {\n; }\n[Event \"B\"]\n\n1. d4\n";
    assert_eq!(
        scan_games(Cursor::new(comment_close))
            .expect("brace closes inside comment")
            .len(),
        2
    );
}

#[test]
fn oversized_line_fails_before_string_allocation() {
    for (content_bytes, newline, expected_ok) in [
        (MAX_LINE_LEN - 1, true, true),
        (MAX_LINE_LEN, false, true),
        (MAX_LINE_LEN, true, false),
        (MAX_LINE_LEN + 1, false, false),
    ] {
        let mut data = vec![b'x'; content_bytes];
        if newline {
            data.push(b'\n');
        }
        assert_eq!(scan_games(Cursor::new(data)).is_ok(), expected_ok);
    }
}

#[test]
fn scan_file_accepts_a_generated_300_mib_pgn() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("large.pgn");
    let file = File::create(&path).expect("create large PGN");
    let mut writer = BufWriter::new(file);
    writer
        .write_all(b"% generated without a corpus-sized fixture\n")
        .expect("write PGN preface");
    let mut comment_line = vec![b'a'; MAX_LINE_LEN - 1];
    comment_line.push(b'\n');
    for game in 0..301 {
        writeln!(writer, "[Event \"{game}\"]\n\n1. e4 {{").expect("write game header");
        writer
            .write_all(&comment_line)
            .expect("write bounded comment line");
        writer.write_all(b"} e5 1/2-1/2\n\n").expect("finish game");
    }
    writer.flush().expect("flush large PGN");

    let snapshot = snapshot_for(&directory, &path);
    let read_file = snapshot.file.try_clone().expect("clone PGN descriptor");
    assert!(snapshot.revision.size > 300 * 1024 * 1024);
    let expected_size = snapshot.revision.size;
    let (_, games) = scan_file(&snapshot, &CancellationToken::new()).expect("scan large PGN");
    assert_eq!(games.len(), 301);
    assert_eq!(games[300].end, expected_size);
    let late_page = read_ranges(read_file, games[300..].to_vec(), &CancellationToken::new())
        .expect("read final game");
    assert_eq!(late_page.len(), 1);
    assert!(late_page[0].pgn.starts_with("[Event \"300\"]"));
    assert!(late_page[0].pgn.ends_with("} e5 1/2-1/2\n\n"));
}

#[test]
fn scan_file_reads_a_late_page_beyond_100_000_games() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("many-games.pgn");
    let file = File::create(&path).expect("create many-game PGN");
    let mut writer = BufWriter::new(file);
    for game in 0..100_005 {
        writeln!(writer, "[Event \"{game}\"]\n\n1. e4\n").expect("write game");
    }
    writer.flush().expect("flush many-game PGN");

    let snapshot = snapshot_for(&directory, &path);
    let read_file = snapshot.file.try_clone().expect("clone PGN descriptor");
    let (_, games) = scan_file(&snapshot, &CancellationToken::new()).expect("scan many-game PGN");
    assert_eq!(games.len(), 100_005);
    let late_page = read_ranges(
        read_file,
        games[100_000..100_005].to_vec(),
        &CancellationToken::new(),
    )
    .expect("read late page");
    assert_eq!(late_page.len(), 5);
    assert!(late_page[0].pgn.contains("[Event \"100000\"]"));
    assert!(late_page[4].pgn.contains("[Event \"100004\"]"));
}

#[tokio::test]
async fn cache_hits_share_range_storage() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("cache.pgn");
    std::fs::write(&path, b"[Event \"A\"]\n\n1. e4\n").expect("write PGN");
    let resolved = resolved_for(&directory, &path);
    let repository = PgnRepository::default();
    let (_, scanned) = scan_current(
        resolved.pgn_snapshot().expect("first snapshot"),
        &repository,
        &CancellationToken::new(),
    )
    .await
    .expect("initial scan");
    let (_, hit) = scan_current(
        resolved.pgn_snapshot().expect("second snapshot"),
        &repository,
        &CancellationToken::new(),
    )
    .await
    .expect("cached scan");
    assert!(Arc::ptr_eq(&scanned, &hit));
}

#[test]
fn post_epoch_revision_string_keeps_unsigned_mtime_digits() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("timed.pgn");
    std::fs::write(&path, b"1. e4 *").expect("write PGN");
    std::fs::OpenOptions::new()
        .write(true)
        .open(&path)
        .expect("open PGN")
        .set_modified(std::time::SystemTime::UNIX_EPOCH + Duration::from_secs(1))
        .expect("set post-epoch mtime");
    let snapshot = snapshot_for(&directory, &path);
    let metadata = std::fs::metadata(&path).expect("PGN metadata");
    assert_eq!(snapshot.revision.size, metadata.len());
    assert_eq!(
        snapshot.revision.mtime_nanos,
        i128::try_from(
            metadata
                .modified()
                .expect("PGN mtime")
                .duration_since(std::time::SystemTime::UNIX_EPOCH)
                .expect("post-epoch mtime")
                .as_nanos()
        )
        .expect("mtime fits signed nanoseconds")
    );
    assert!(snapshot.revision.mtime_nanos > 0);
    let rendered = revision_string(&snapshot);
    let (device, inode) = snapshot.identity.pair();
    assert_eq!(
        rendered,
        format!(
            "{device}:{inode}:{}:{}:{}",
            snapshot.revision.size, snapshot.revision.mtime_nanos, snapshot.revision.ctime_nanos
        )
    );
    let mtime = snapshot.revision.mtime_nanos.to_string();
    assert!(
        !mtime.starts_with('-'),
        "post-1970 mtime digits must stay unsigned: {mtime}"
    );
}

/// A same-length in-place rewrite that restores the last-write timestamp must still miss the
/// offset cache. On Unix the inode `ctime` moves; on Windows the open handle's `ChangeTime`
/// does. The rewrite goes through the pathname (`std::fs::write`) so identity, size and mtime
/// stay equal and only the change stamp separates the two snapshots.
#[tokio::test]
async fn same_length_rewrite_restoring_mtime_misses_offset_cache() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("rewrite.pgn");
    let two_games = b"[Event \"A\"]\n\n1. e4\n[Event \"B\"]\n\n1. d4\n";
    std::fs::write(&path, two_games).expect("write two-game PGN");
    let resolved = resolved_for(&directory, &path);

    let first_mtime = std::fs::metadata(&path)
        .expect("read metadata")
        .modified()
        .expect("read modified time");
    let first = resolved.pgn_snapshot().expect("first snapshot");
    let first_identity = first.identity.clone();
    let first_revision = first.revision.clone();
    let repository = PgnRepository::default();
    let (_, first_games) = scan_current(first, &repository, &CancellationToken::new())
        .await
        .expect("initial scan");
    assert_eq!(first_games.len(), 2);

    // A one-game PGN padded with trailing whitespace to the exact byte length of the two-game
    // file, so the rewrite preserves `size` and cannot be blamed on a length change.
    let mut one_game = b"[Event \"A\"]\n\n1. e4\n".to_vec();
    one_game.resize(two_games.len(), b' ');
    std::fs::write(&path, &one_game).expect("same-length in-place rewrite");
    std::fs::OpenOptions::new()
        .write(true)
        .open(&path)
        .expect("open rewrite for timestamp restore")
        .set_modified(first_mtime)
        .expect("restore last-write timestamp");

    let second = resolved.pgn_snapshot().expect("second snapshot");
    assert_eq!(
        second.identity, first_identity,
        "in-place rewrite keeps the same identity"
    );
    assert_eq!(
        second.revision.size, first_revision.size,
        "rewrite preserves the byte length"
    );
    assert_eq!(
        second.revision.mtime_nanos, first_revision.mtime_nanos,
        "rewrite restores the last-write timestamp"
    );
    #[cfg(windows)]
    assert_ne!(
        second.revision.ctime_nanos, first_revision.ctime_nanos,
        "ChangeTime must move when a rewrite restores LastWriteTime"
    );

    let (_, second_games) = scan_current(second, &repository, &CancellationToken::new())
        .await
        .expect("rescan after rewrite");
    assert!(
        !Arc::ptr_eq(&first_games, &second_games),
        "stale offset ranges must not be reused after the rewrite"
    );
    assert_eq!(second_games.len(), 1, "rewritten PGN holds one game");
}

/// Pins the Windows change stamp to an inline `GetFileInformationByHandleEx(FileBasicInfo)`
/// query inside `pgn_snapshot_file`. Extracting it beside `windows_file_identity` would move
/// the tokens out of the acceptance slice, so the pin reads the producer text directly.
#[test]
fn windows_pgn_revision_stamp_source_pin() {
    use crate::infra::blocking::source_scan::body_at_indent;

    let source = include_str!("../infra/path_authority/resolved.rs");
    let slice = body_at_indent(source, "fn pgn_snapshot_file");
    assert!(
        slice.contains("GetFileInformationByHandleEx"),
        "the Windows change stamp must query the already-open handle"
    );
    assert!(
        slice.contains("ChangeTime"),
        "the Windows change stamp must be FILE_BASIC_INFO.ChangeTime"
    );
    assert!(
        !slice.contains("creation_time"),
        "the Windows change stamp must not fall back to creation_time"
    );
}

#[test]
fn cache_byte_eviction_replacement_and_invalidation_account_exactly() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("cache-accounting.pgn");
    std::fs::write(&path, b"[Event \"A\"]\n\n1. e4\n").expect("write PGN");
    let base = snapshot_key(&snapshot_for(&directory, &path));
    let range_bytes = std::mem::size_of::<GameRange>();
    let repository = PgnRepository {
        inner: Arc::new(std::sync::Mutex::new(PgnRepositoryInner::default())),
        edit_locks: Arc::new(KeyedLocks::default()),
        cache_byte_limit: range_bytes * 4,
    };
    let key_one = key_with_size(&base, 1);
    let key_two = key_with_size(&base, 2);
    let key_three = key_with_size(&base, 3);
    let two_ranges: Arc<[GameRange]> = vec![GameRange { start: 0, end: 1 }; 2].into();
    repository
        .retain_if_within_budget(
            key_one.clone(),
            two_ranges.clone(),
            RangeRetention::EvictOthers,
        )
        .expect("insert first scan");
    repository
        .retain_if_within_budget(
            key_two.clone(),
            two_ranges.clone(),
            RangeRetention::EvictOthers,
        )
        .expect("insert second scan");
    assert!(repository
        .get(&key_one)
        .expect("touch first scan")
        .is_some());
    repository
        .retain_if_within_budget(key_three.clone(), two_ranges, RangeRetention::EvictOthers)
        .expect("insert third scan");
    assert!(repository.get(&key_one).expect("read first scan").is_some());
    assert!(repository
        .get(&key_two)
        .expect("read evicted scan")
        .is_none());
    assert!(repository
        .get(&key_three)
        .expect("read third scan")
        .is_some());

    let one_range: Arc<[GameRange]> = vec![GameRange { start: 0, end: 1 }].into();
    repository
        .retain_if_within_budget(key_one.clone(), one_range, RangeRetention::EvictOthers)
        .expect("replace first scan");
    assert_eq!(
        repository.inner().expect("inspect cache").retained_bytes,
        range_bytes * 3
    );
    repository
        .invalidate(&base.identity)
        .expect("invalidate identity");
    let inner = repository.inner().expect("inspect invalidated cache");
    assert!(inner.cache.is_empty());
    assert_eq!(inner.retained_bytes, 0);
}

#[test]
fn cached_counts_belong_to_one_revision_and_stay_bounded() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("counts.pgn");
    std::fs::write(&path, b"[Event \"A\"]\n\n1. e4\n").expect("write PGN");
    let base = snapshot_key(&snapshot_for(&directory, &path));
    let file = |inode: u64| CacheKey {
        identity: crate::infra::path_authority::PgnSnapshotIdentity::from_pair((1, inode)),
        revision: base.revision.clone(),
    };
    let repository = PgnRepository::default();

    repository.retain_count(&file(0), 3).expect("first count");
    let rewritten = key_with_size(&file(0), base.revision.size + 1);
    assert_eq!(repository.cached_count(&rewritten).expect("read"), None);
    repository
        .retain_count(&rewritten, 4)
        .expect("newer revision");
    assert_eq!(repository.cached_count(&file(0)).expect("read"), None);
    assert_eq!(repository.cached_count(&rewritten).expect("read"), Some(4));
    assert_eq!(repository.inner().expect("counts").counts.len(), 1);
    repository
        .invalidate(&rewritten.identity)
        .expect("invalidate identity");
    assert_eq!(repository.cached_count(&rewritten).expect("read"), None);

    for inode in 0..MAX_CACHED_COUNTS as u64 {
        repository.retain_count(&file(inode), 1).expect("fill");
    }
    repository
        .retain_count(&file(1), 2)
        .expect("replacing a count at capacity evicts nothing");
    assert_eq!(repository.cached_count(&file(1)).expect("read"), Some(2));
    assert_eq!(repository.cached_count(&file(0)).expect("touch"), Some(1));
    repository
        .retain_count(&file(MAX_CACHED_COUNTS as u64), 1)
        .expect("one more");
    assert_eq!(
        repository.inner().expect("counts").counts.len(),
        MAX_CACHED_COUNTS
    );
    assert_eq!(repository.cached_count(&file(0)).expect("read"), Some(1));
    assert_eq!(repository.cached_count(&file(2)).expect("read"), None);
}

#[test]
fn free_room_retention_keeps_ranges_only_within_the_byte_budget() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("free-room.pgn");
    std::fs::write(&path, b"[Event \"A\"]\n\n1. e4\n").expect("write PGN");
    let base = snapshot_key(&snapshot_for(&directory, &path));
    let ranges =
        |games: usize| -> Arc<[GameRange]> { vec![GameRange { start: 0, end: 1 }; games].into() };
    let repository = PgnRepository {
        cache_byte_limit: std::mem::size_of::<GameRange>() * 3,
        ..PgnRepository::default()
    };
    let (open, listed, small) = (
        key_with_size(&base, 1),
        key_with_size(&base, 2),
        key_with_size(&base, 3),
    );
    repository
        .retain_if_within_budget(open.clone(), ranges(2), RangeRetention::EvictOthers)
        .expect("open file");
    repository
        .retain_if_within_budget(listed.clone(), ranges(2), RangeRetention::FreeRoomOnly)
        .expect("no room by bytes");
    assert!(repository.get(&open).expect("open ranges").is_some());
    assert!(repository.get(&listed).expect("listed ranges").is_none());
    repository
        .retain_if_within_budget(small.clone(), ranges(1), RangeRetention::FreeRoomOnly)
        .expect("fits the free room");
    assert!(repository.get(&small).expect("small ranges").is_some());
    assert!(repository.get(&open).expect("open ranges").is_some());
}

#[tokio::test]
async fn oversized_scan_is_returned_but_not_retained() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("oversized-cache.pgn");
    std::fs::write(&path, b"[Event \"A\"]\n\n1. e4\n[Event \"B\"]\n\n1. d4\n").expect("write PGN");
    let resolved = resolved_for(&directory, &path);
    let snapshot = resolved.pgn_snapshot().expect("snapshot PGN");
    let read_file = snapshot.file.try_clone().expect("clone PGN descriptor");
    let range_bytes = std::mem::size_of::<GameRange>();
    let repository = PgnRepository {
        inner: Arc::new(std::sync::Mutex::new(PgnRepositoryInner::default())),
        edit_locks: Arc::new(KeyedLocks::default()),
        cache_byte_limit: range_bytes,
    };
    let (key, ranges) = scan_current(snapshot, &repository, &CancellationToken::new())
        .await
        .expect("scan remains available to caller");
    assert_eq!(ranges.len(), 2);
    let games = read_ranges(read_file, ranges.to_vec(), &CancellationToken::new())
        .expect("read returned ranges");
    assert!(games[0].pgn.starts_with("[Event \"A\"]"));
    assert!(games[1].pgn.starts_with("[Event \"B\"]"));
    assert!(repository.get(&key).expect("read cache").is_none());
    assert_eq!(repository.inner().expect("inspect cache").retained_bytes, 0);

    let scans = Arc::new(AtomicUsize::new(0));
    let counted = Arc::clone(&scans);
    repository
        .set_scan_attempt_action(Some(Arc::new(move || {
            counted.fetch_add(1, Ordering::SeqCst);
        })))
        .expect("count scans");
    let count = count_pgn_games_core_blocking(
        snapshot_for(&directory, &path),
        &CancellationToken::new(),
        &repository,
    )
    .expect("count");
    assert_eq!(count, 2);
    assert_eq!(scans.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn held_accepted_write_caller_dropped_commits_and_invalidates_cache() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("write-held.pgn");
    std::fs::write(&path, b"[Event \"Initial\"]\n\n1. e4\n").expect("write PGN");
    let resolved = writable_for(&directory, &path);
    let snapshot = resolved.pgn_snapshot().expect("snapshot");

    let app = mock_app();
    let state = app.state::<AppState>();
    let repository = state.pgn_repository.clone();
    let operations = state.operations.clone();

    // Warm the cache so we can verify post-worker invalidation
    let (old_key, _) = scan_current(snapshot, &repository, &CancellationToken::new())
        .await
        .expect("warm cache");
    assert!(repository.get(&old_key).unwrap().is_some());
    // Install bounded hook on the worker
    let (hook, entered, release) = BoundedHook::new();
    repository
        .set_edit_worker_hook(Some(hook))
        .expect("set edit hook");

    let lease = operations.accept("write_game").unwrap();
    let replacement = "[Event \"Updated\"]\n\n1. d4 d5 1-0\n".to_string();
    let expected_stamp = read_game_core(
        writable_for(&directory, &path),
        0,
        &CancellationToken::new(),
        &repository,
    )
    .await
    .expect("read initial game")
    .stamp;
    let caller_task = tokio::spawn(write_game_core(
        lease,
        resolved,
        0,
        replacement,
        WriteExpectation::Game {
            stamp: expected_stamp,
        },
        repository.clone(),
        None,
    ));

    // Wait until worker is actively inside the blocking edit task
    tokio::time::timeout(Duration::from_secs(5), entered)
        .await
        .expect("timeout waiting for worker entry")
        .expect("worker must enter blocking task");

    // Drop the caller future while the accepted worker is running
    caller_task.abort();
    let _ = caller_task.await;

    // Release the worker to finish commit and invalidation
    drop(release);

    let drained = tokio::task::spawn_blocking(move || {
        operations.wait_for_drain(Duration::from_secs(5)).unwrap()
    })
    .await
    .unwrap();
    assert!(drained, "operations must drain after held write");

    // Assert exact old cached identity was invalidated and removed
    assert!(
        repository.get(&old_key).unwrap().is_none(),
        "exact old cache identity must be invalidated"
    );

    let content = std::fs::read_to_string(&path).expect("read committed file");
    assert!(
        content.contains("[Event \"Updated\"]"),
        "file on disk must contain the updated game"
    );
}

#[tokio::test]
async fn a_cache_invalidation_failure_after_the_replacement_reports_a_committed_write() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("invalidation.pgn");
    std::fs::write(&path, b"[Event \"Initial\"]\n\n1. e4\n").expect("write PGN");
    let app = mock_app();
    let state = app.state::<AppState>();
    let repository = state.pgn_repository.clone();
    let expected_stamp = read_game_core(
        writable_for(&directory, &path),
        0,
        &CancellationToken::new(),
        &repository,
    )
    .await
    .expect("read initial game")
    .stamp;
    let (hook, entered, release) = BoundedHook::new();
    repository
        .set_edit_worker_hook(Some(hook))
        .expect("set edit hook");

    let write = tokio::spawn(write_game_core(
        state.operations.accept("write_game").expect("accept write"),
        writable_for(&directory, &path),
        0,
        "[Event \"Updated\"]\n\n1. d4\n".to_string(),
        WriteExpectation::Game {
            stamp: expected_stamp,
        },
        repository.clone(),
        None,
    ));
    tokio::time::timeout(Duration::from_secs(5), entered)
        .await
        .expect("timeout waiting for worker entry")
        .expect("worker must enter blocking task");
    // Poison the repository lock while the edit is held, so only the invalidation that
    // follows the installed replacement can fail.
    let inner = Arc::clone(&repository.inner);
    let poisoner = std::thread::spawn(move || {
        let _guard = inner.lock().expect("repository lock");
        panic!("poison the PGN repository lock");
    });
    assert!(poisoner.join().is_err());
    drop(release);

    let error = write
        .await
        .expect("write task")
        .expect_err("the cache cannot be invalidated");
    assert!(
        matches!(
            error,
            Error::CommittedDurabilityUncertain(
                crate::error::DurabilityStage::PgnCacheInvalidation
            )
        ),
        "unexpected error: {error:?}"
    );
    assert_eq!(
        std::fs::read_to_string(&path).expect("replaced PGN"),
        "[Event \"Updated\"]\n\n1. d4\n"
    );
}

#[tokio::test]
async fn held_accepted_delete_caller_dropped_commits_and_invalidates_cache() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("delete-held.pgn");
    std::fs::write(
        &path,
        b"[Event \"First\"]\n\n1. e4\n\n[Event \"Second\"]\n\n1. d4\n",
    )
    .expect("write PGN");
    let resolved = writable_for(&directory, &path);
    let snapshot = resolved.pgn_snapshot().expect("snapshot");

    let app = mock_app();
    let state = app.state::<AppState>();
    let repository = state.pgn_repository.clone();
    let operations = state.operations.clone();

    // Warm the cache
    let (old_key, _) = scan_current(snapshot, &repository, &CancellationToken::new())
        .await
        .expect("warm cache");
    assert!(repository.get(&old_key).unwrap().is_some());
    let expected = read_game_core(
        writable_for(&directory, &path),
        0,
        &CancellationToken::new(),
        &repository,
    )
    .await
    .expect("read game selected for delete");

    // Install bounded hook on the worker
    let (hook, entered, release) = BoundedHook::new();
    repository
        .set_edit_worker_hook(Some(hook))
        .expect("set edit hook");

    let lease = operations.accept("delete_game").unwrap();
    let caller_task = tokio::spawn(delete_game_core(
        lease,
        resolved,
        0,
        expected.stamp,
        expected.revision,
        repository.clone(),
        None,
    ));

    // Wait until worker is actively inside the blocking edit task
    tokio::time::timeout(Duration::from_secs(5), entered)
        .await
        .expect("timeout waiting for worker entry")
        .expect("worker must enter blocking task");

    // Drop the caller future while the accepted worker is running
    caller_task.abort();
    let _ = caller_task.await;

    // Release the worker to finish commit and invalidation
    drop(release);

    let drained = tokio::task::spawn_blocking(move || {
        operations.wait_for_drain(Duration::from_secs(5)).unwrap()
    })
    .await
    .unwrap();
    assert!(drained, "operations must drain after held delete");

    // Assert exact old cached identity was invalidated and removed
    assert!(
        repository.get(&old_key).unwrap().is_none(),
        "exact old cache identity must be invalidated"
    );

    let content = std::fs::read_to_string(&path).expect("read committed file");
    assert!(
        !content.contains("[Event \"First\"]") && content.contains("[Event \"Second\"]"),
        "file on disk must have first game deleted and second game preserved"
    );
}

#[tokio::test]
async fn held_accepted_write_caller_dropped_with_uncertain_durability_invalidates_cache() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("write-uncertain.pgn");
    std::fs::write(&path, b"[Event \"Initial\"]\n\n1. e4\n").expect("write PGN");
    let resolved = writable_for(&directory, &path);
    let snapshot = resolved.pgn_snapshot().expect("snapshot");

    let app = mock_app();
    let state = app.state::<AppState>();
    let repository = state.pgn_repository.clone();
    let operations = state.operations.clone();

    // Warm the cache
    let (old_key, _) = scan_current(snapshot, &repository, &CancellationToken::new())
        .await
        .expect("warm cache");
    assert!(repository.get(&old_key).unwrap().is_some());

    // Configure atomic file injector for parent sync fault (committed durability uncertain)
    repository
        .set_atomic_file_injector(Some(std::sync::Arc::new(
            crate::infra::fs::ParentSyncFault("injected sync fault"),
        )))
        .expect("set atomic injector");

    // Install bounded hook on the worker
    let (hook, entered, release) = BoundedHook::new();
    repository
        .set_edit_worker_hook(Some(hook))
        .expect("set edit hook");

    let lease = operations.accept("write_game").unwrap();
    let replacement = "[Event \"Updated\"]\n\n1. d4 d5 1-0\n".to_string();
    let expected_stamp = read_game_core(
        writable_for(&directory, &path),
        0,
        &CancellationToken::new(),
        &repository,
    )
    .await
    .expect("read initial game")
    .stamp;
    let caller_task = tokio::spawn(write_game_core(
        lease,
        resolved,
        0,
        replacement,
        WriteExpectation::Game {
            stamp: expected_stamp,
        },
        repository.clone(),
        None,
    ));

    // Wait until worker is actively inside the blocking edit task
    tokio::time::timeout(Duration::from_secs(5), entered)
        .await
        .expect("timeout waiting for worker entry")
        .expect("worker must enter blocking task");

    // Drop the caller future
    caller_task.abort();
    let _ = caller_task.await;

    // Release the worker
    drop(release);

    let drained = tokio::task::spawn_blocking(move || {
        operations.wait_for_drain(Duration::from_secs(5)).unwrap()
    })
    .await
    .unwrap();
    assert!(drained, "operations must drain after held write");

    // Assert exact old cached identity was invalidated despite durability uncertainty
    assert!(
        repository.get(&old_key).unwrap().is_none(),
        "cache identity must be invalidated on committed durability uncertainty"
    );

    let content = std::fs::read_to_string(&path).expect("read committed file");
    assert!(
        content.contains("[Event \"Updated\"]"),
        "committed file must be on disk"
    );
}

async fn queued_edit_shutdown_preserves_file(write: bool) {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join(if write {
        "queued-write.pgn"
    } else {
        "queued-delete.pgn"
    });
    let original = b"[Event \"First\"]\n\n1. e4\n\n[Event \"Second\"]\n\n1. d4\n";
    std::fs::write(&path, original).expect("write PGN");
    let resolved = writable_for(&directory, &path);
    let snapshot = resolved.pgn_snapshot().expect("snapshot");
    let identity = snapshot.identity.clone();
    let app = mock_app();
    let state = app.state::<AppState>();
    let repository = state.pgn_repository.clone();
    let operations = state.operations.clone();
    let (old_key, _) = scan_current(snapshot, &repository, &CancellationToken::new())
        .await
        .expect("warm cache");
    let lock = repository.edit_lock(identity).expect("edit lock");
    let held = lock.lock().await;
    let waiting = repository
        .observe_edit_lock_wait()
        .expect("observe edit wait");
    let expected = read_game_core(
        writable_for(&directory, &path),
        0,
        &CancellationToken::new(),
        &repository,
    )
    .await
    .expect("read game before queued edit");
    let lease = operations
        .accept(if write { "write_game" } else { "delete_game" })
        .expect("accept edit");
    let task = if write {
        let write_repository = repository.clone();
        tokio::spawn(async move {
            write_game_core(
                lease,
                resolved,
                0,
                "[Event \"Replacement\"]\n\n1. c4\n".into(),
                WriteExpectation::Game {
                    stamp: expected.stamp.clone(),
                },
                write_repository,
                None,
            )
            .await
            .map(|_| ())
        })
    } else {
        tokio::spawn(delete_game_core(
            lease,
            resolved,
            0,
            expected.stamp,
            expected.revision,
            repository.clone(),
            None,
        ))
    };
    tokio::time::timeout(Duration::from_secs(5), waiting)
        .await
        .expect("edit wait timeout")
        .expect("edit reached held lock");
    operations
        .seal_and_request_cancellation()
        .expect("request shutdown cancellation");
    let error = tokio::time::timeout(Duration::from_secs(5), task)
        .await
        .expect("queued edit must stop while lock remains held")
        .expect("join queued edit")
        .expect_err("queued edit must cancel");
    assert!(matches!(error, Error::Cancellation));
    assert_eq!(std::fs::read(&path).expect("read unchanged PGN"), original);
    assert!(
        repository.get(&old_key).expect("read cache").is_some(),
        "pre-mutation cancellation must preserve the current scan cache"
    );
    drop(held);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shutdown_cancels_write_queued_at_actual_edit_lock() {
    queued_edit_shutdown_preserves_file(true).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shutdown_cancels_delete_queued_at_actual_edit_lock() {
    queued_edit_shutdown_preserves_file(false).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn active_production_scan_serializes_as_cancellation() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("cancelled.pgn");
    std::fs::write(&path, b"[Event \"A\"]\n\n1. e4\n").expect("write PGN");
    let repository = PgnRepository::default();
    let (hook, entered, release) = BoundedHook::new();
    repository
        .set_scan_line_hook(Some(hook))
        .expect("set scan hook");
    let cancellation = CancellationToken::new();
    let worker_token = cancellation.clone();
    let task = tokio::spawn(async move {
        count_pgn_games_core(resolved_for(&directory, &path), &worker_token, &repository).await
    });
    tokio::time::timeout(Duration::from_secs(5), entered)
        .await
        .expect("scan entry timeout")
        .expect("scan entered");
    cancellation.cancel();
    release.send(()).expect("release scan");
    let error = task
        .await
        .expect("join active scan")
        .expect_err("cancelled scan must fail");
    assert!(matches!(error, Error::Cancellation));
    let serialized = serde_json::to_value(&error).expect("serialize cancellation");
    assert_eq!(serialized["category"], "cancellation");
}

#[test]
fn malformed_scans_remain_io_errors() {
    let malformed = scan_games(Cursor::new(b"[Event \"A\"]\n\n{ open\n"))
        .expect_err("unclosed comment must be malformed");
    assert_eq!(malformed.kind(), io::ErrorKind::InvalidData);
    let serialized = serde_json::to_value(Error::from(malformed)).expect("serialize I/O");
    assert_eq!(serialized["category"], "io");
}

#[test]
fn read_and_seek_errors_propagate_without_retrying() {
    struct FailingRead;
    impl Read for FailingRead {
        fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
            Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "read failure",
            ))
        }
    }
    impl Seek for FailingRead {
        fn seek(&mut self, _: SeekFrom) -> io::Result<u64> {
            Ok(0)
        }
    }
    struct FailingSeek;
    impl Read for FailingSeek {
        fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
            let bom = [0xEF, 0xBB, 0xBF];
            buffer[..bom.len()].copy_from_slice(&bom);
            Ok(bom.len())
        }
    }
    impl Seek for FailingSeek {
        fn seek(&mut self, _: SeekFrom) -> io::Result<u64> {
            Err(io::Error::other("seek failure"))
        }
    }
    assert_eq!(
        scan_games(FailingRead).expect_err("read error").kind(),
        io::ErrorKind::PermissionDenied
    );
    assert_eq!(
        scan_games(FailingSeek).expect_err("seek error").kind(),
        io::ErrorKind::Other
    );
}

fn single_scan_range_bytes(data: &[u8]) -> Vec<u8> {
    let ranges = scan_games(Cursor::new(data)).expect("scan range");
    assert_eq!(ranges.len(), 1, "fixture must be one scanner range");
    data[ranges[0].start as usize..ranges[0].end as usize].to_vec()
}

fn lex_scanned_range(data: &[u8]) -> Result<Vec<crate::lexer::Token>, Error> {
    let range = single_scan_range_bytes(data);
    let text = std::str::from_utf8(&range).expect("range is UTF-8");
    crate::lexer::lex_pgn_cancellable(text, None)
}

fn for_each_line_ending(pgn: &str, mut body: impl FnMut(&[u8])) {
    body(pgn.as_bytes());
    body(pgn.replace('\n', "\r\n").as_bytes());
}

fn assert_more_than_one_game(result: Result<Vec<crate::lexer::Token>, Error>) {
    assert!(
        matches!(
            result,
            Err(Error::InvalidInput(ref message)) if message == MORE_THAN_ONE_GAME
        ),
        "expected more-than-one-game refusal, got {result:?}"
    );
}

#[test]
fn headed_blank_line_range_lexes_all_four_moves() {
    for_each_line_ending("[Event \"A\"]\n\n1. e4 e5\n\n2. Nf3 Nc6 *\n", |data| {
        let tokens = lex_scanned_range(data).expect("headed blank-line game");
        let sans: Vec<_> = tokens
            .iter()
            .filter_map(|token| match token {
                crate::lexer::Token::San(san) => Some(san.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(sans, ["e4", "e5", "Nf3", "Nc6"], "data={data:?}");
    });
}

#[test]
fn refuse_multi_game_range_allows_empty_and_one_game() {
    assert!(matches!(
        refuse_multi_game_range(b"  \n% escape\n\n"),
        Ok(())
    ));
    assert!(matches!(refuse_multi_game_range(b"1. e4 *\n"), Ok(())));
    let error = refuse_multi_game_range(b"1. e4 *\n\n1. d4 *\n").unwrap_err();
    assert!(
        matches!(
            error,
            Error::InvalidInput(ref message) if message == MORE_THAN_ONE_GAME
        ),
        "expected more-than-one-game refusal, got {error:?}"
    );
}

#[test]
fn tagless_two_game_range_is_refused() {
    for_each_line_ending("1. e4 *\n\n1. d4 *\n", |data| {
        assert_more_than_one_game(lex_scanned_range(data));
    });
}

#[test]
fn clk_line_range_is_refused() {
    for_each_line_ending(
        "[Event \"A\"]\n\n1. e4 e5\n[%clk 0:01]\n2. Nf3 Nc6 *\n",
        |data| {
            assert_more_than_one_game(lex_scanned_range(data));
        },
    );
}

#[test]
fn comment_and_semicolon_remainders_are_refused() {
    for remainder in ["{comment}", "; comment"] {
        for_each_line_ending(&format!("1. e4 *\n\n{remainder}\n"), |data| {
            assert_more_than_one_game(lex_scanned_range(data));
        });
    }
}

#[test]
fn percent_escape_and_whitespace_remainders_are_accepted() {
    for remainder in ["% escape", "   \n\t"] {
        for_each_line_ending(&format!("1. e4 *\n\n{remainder}\n"), |data| {
            let tokens = lex_scanned_range(data)
                .unwrap_or_else(|error| panic!("accepted remainder {remainder:?}: {error}"));
            let sans: Vec<_> = tokens
                .iter()
                .filter_map(|token| match token {
                    crate::lexer::Token::San(san) => Some(san.as_str()),
                    _ => None,
                })
                .collect();
            assert_eq!(sans, ["e4"], "remainder {remainder:?} data={data:?}");
        });
    }
}

#[test]
fn cancelling_during_remainder_check_returns_cancellation() {
    let pgn = "1. e4 *\n\n1. d4 *\n";
    let token = CancellationToken::new();
    let (entered_tx, entered_rx) = std::sync::mpsc::sync_channel(1);
    let (release_tx, release_rx) = std::sync::mpsc::sync_channel(1);
    let thread_token = token.clone();
    let pgn_owned = pgn.to_string();
    let worker = std::thread::spawn(move || {
        set_test_remainder_check_hook(Some(RemainderCheckHook {
            entered: entered_tx,
            release: release_rx,
        }));
        struct Cleanup;
        impl Drop for Cleanup {
            fn drop(&mut self) {
                set_test_remainder_check_hook(None);
            }
        }
        let _cleanup = Cleanup;
        crate::lexer::lex_pgn_cancellable(&pgn_owned, Some(&thread_token))
    });
    entered_rx
        .recv_timeout(Duration::from_secs(5))
        .expect("remainder check must start");
    token.cancel();
    let _ = release_tx.send(());
    let result = worker.join().expect("worker thread must complete");
    assert!(
        matches!(result, Err(Error::Cancellation)),
        "expected cancellation during remainder check, got {result:?}"
    );
}

#[tokio::test]
async fn write_game_core_refuses_a_two_game_range_without_changing_bytes() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("two-game.pgn");
    let original = b"1. e4 *\n\n1. d4 *\n";
    std::fs::write(&path, original).expect("write two-game PGN");
    let app = mock_app();
    let state = app.state::<AppState>();
    let current = read_game_core(
        writable_for(&directory, &path),
        0,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .expect("read original range");
    let lease = state.operations.accept("write_game").expect("accept write");
    let result = write_game_core(
        lease,
        writable_for(&directory, &path),
        0,
        "1. c4 *\n".into(),
        WriteExpectation::Game {
            stamp: current.stamp,
        },
        state.pgn_repository.clone(),
        None,
    )
    .await;
    assert!(
        matches!(
            result,
            Err(Error::InvalidInput(ref message)) if message == MORE_THAN_ONE_GAME
        ),
        "expected save refusal, got {result:?}"
    );
    assert_eq!(std::fs::read(&path).expect("read unchanged PGN"), original);
}

#[tokio::test]
#[cfg(unix)]
async fn write_game_core_replaces_a_one_game_range() {
    use crate::infra::path_authority::PathAuthority;

    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("one-game.pgn");
    let registry = directory.path().join("registry.json");
    std::fs::write(&path, b"[Event \"A\"]\n\n1. e4 *\n").expect("write one-game PGN");
    let mut authority = PathAuthority::open(registry, vec![]).expect("open authority");
    let handle = promote_pgn_file(&mut authority, &path);
    let app = mock_app();
    let state = app.state::<AppState>();
    state
        .pgn_path_authority
        .install(authority)
        .expect("path authority lock");
    let submitted = "[Event \"B\"]\n\n1. d4 *\n";
    write_through_capability(&app, &handle, 0, submitted.into())
        .await
        .expect("write over one-game range");
    assert_eq!(
        std::fs::read_to_string(&path)
            .expect("read written PGN")
            .trim(),
        submitted.trim()
    );
}

#[tokio::test]
#[cfg(unix)]
async fn write_game_core_still_appends() {
    use crate::infra::path_authority::PathAuthority;

    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("append.pgn");
    let registry = directory.path().join("registry.json");
    std::fs::write(&path, b"[Event \"A\"]\n\n1. e4 *\n").expect("write one-game PGN");
    let mut authority = PathAuthority::open(registry, vec![]).expect("open authority");
    let handle = promote_pgn_file(&mut authority, &path);
    let app = mock_app();
    let state = app.state::<AppState>();
    state
        .pgn_path_authority
        .install(authority)
        .expect("path authority lock");
    append_through_capability(&app, &handle, 1, "[Event \"B\"]\n\n1. d4 *\n".into())
        .await
        .expect("append after one-game range");
    let body = std::fs::read_to_string(&path).expect("read appended PGN");
    assert!(body.contains("[Event \"A\"]"));
    assert!(body.contains("[Event \"B\"]"));
}

/// The renderer relies on this to let a player retry a refused append (`FILE_NOT_WRITTEN` in
/// `src/utils/tabs.ts`).
#[tokio::test]
async fn an_append_answers_durability_exactly_when_it_replaced_the_file() {
    use crate::error::ErrorCategory;
    use crate::infra::fs::{AtomicFileFaultPoint, AtomicWriterInjector};

    struct FailAt(AtomicFileFaultPoint);
    impl AtomicWriterInjector for FailAt {
        fn inject(&self, point: AtomicFileFaultPoint) -> io::Result<()> {
            if point == self.0 {
                return Err(io::Error::other("injected append fault"));
            }
            Ok(())
        }
    }

    let original: &[u8] = b"[Event \"A\"]\n\n1. e4 *\n";
    for (point, category) in [
        (AtomicFileFaultPoint::Write, ErrorCategory::Io),
        (AtomicFileFaultPoint::FileSync, ErrorCategory::Io),
        (AtomicFileFaultPoint::Rename, ErrorCategory::Io),
        (AtomicFileFaultPoint::ParentSync, ErrorCategory::Durability),
    ] {
        let (_directory, path, app, handle) = batch_test_setup(original);
        app.state::<AppState>()
            .pgn_repository
            .set_atomic_file_injector(Some(Arc::new(FailAt(point))))
            .unwrap();
        let error =
            append_through_capability(&app, &handle, 1, "[Event \"B\"]\n\n1. d4 *\n".into())
                .await
                .expect_err("injected fault");
        assert_eq!(error.category(), category, "{point:?}");
        let replaced = std::fs::read(&path).unwrap() != original;
        assert_eq!(replaced, category == ErrorCategory::Durability, "{point:?}");
    }
}

#[tokio::test]
async fn a_queued_write_scans_the_file_as_it_is_once_the_lock_is_free() {
    use std::io::Write as _;
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("queued-write.pgn");
    let original = "[Event \"A\"]\n\n1. e4 *\n\n";
    std::fs::write(&path, original).expect("write PGN");
    let resolved = writable_for(&directory, &path);
    let snapshot = resolved.pgn_snapshot().expect("snapshot");
    let identity = snapshot.identity.clone();
    let app = mock_app();
    let state = app.state::<AppState>();
    let repository = state.pgn_repository.clone();
    scan_current_blocking(snapshot, &repository, &CancellationToken::new()).expect("warm cache");
    let lease = repository.edit_lock(identity).expect("edit lock");
    let held = lease.lock().await;
    let waiting = repository.observe_edit_lock_wait().expect("observe wait");
    let write = write_game_core(
        state.operations.accept("write_game").expect("operation"),
        resolved,
        0,
        "[Event \"Edited\"]\n\n1. c4 *\n\n".into(),
        WriteExpectation::Game {
            stamp: game_stamp(original.as_bytes()),
        },
        repository.clone(),
        None,
    );
    tokio::pin!(write);
    tokio::select! {
        result = &mut write => panic!("the write did not wait: {result:?}"),
        entered = waiting => entered.expect("write waits for the lock"),
    }
    std::fs::OpenOptions::new()
        .append(true)
        .open(&path)
        .expect("open for append")
        .write_all(b"[Event \"Added\"]\n\n1. d4 *\n")
        .expect("append a game");
    drop(held);
    write.await.expect("the write keeps the added game");
    let written = std::fs::read_to_string(&path).expect("read back");
    assert!(
        written.contains("Edited") && written.contains("Added"),
        "{written}"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn writes_at_an_old_revision_are_refused_before_they_take_a_version() {
    use crate::infra::path_authority::{PathAuthority, PathOperation};
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("stale-edit.pgn");
    let original = "[Event \"A\"]\n\n1. e4 *\n";
    std::fs::write(&path, original).expect("write PGN");
    let mut authority =
        PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap();
    let handle = promote_pgn_file(&mut authority, &path);
    let app = mock_app();
    let state = app.state::<AppState>();
    state.pgn_path_authority.install(authority).unwrap();
    let store = state
        .pgn_repository
        .open_test_version_history(directory.path());
    let revision = revision_string(
        &resolve_pgn(&state, &handle, PathOperation::ReadPgn)
            .unwrap()
            .pgn_snapshot()
            .unwrap(),
    );
    let edit = |revision: String| {
        set_game_section(
            handle.clone(),
            0,
            Some("x".into()),
            game_stamp(original.as_bytes()),
            revision,
            app.state(),
        )
    };

    let stamp = game_stamp(original.as_bytes());
    let tag_edit = edit("old".into()).await.map(|_| ());
    let linked_save = write_game(
        handle.clone(),
        0,
        "[Event \"B\"]\n\n1. d4 *\n".into(),
        WriteExpectation::LinkedGame {
            stamp: stamp.clone(),
            revision: "old".into(),
        },
        app.state(),
    )
    .await
    .map(|_| ());
    let delete = delete_game(handle.clone(), 0, stamp, "old".into(), app.state()).await;
    for (action, refused) in [
        ("tag edit", tag_edit),
        ("linked save", linked_save),
        ("delete", delete),
    ] {
        assert!(
            matches!(refused, Err(Error::StaleGame)),
            "{action}: {refused:?}"
        );
    }
    assert!(store.summaries().unwrap().is_empty());

    edit(revision).await.expect("current revision");
    assert_eq!(store.summaries().unwrap().len(), 1);
}

#[tokio::test]
#[cfg(unix)]
async fn a_game_edit_saves_the_file_before_it_once_per_hour() {
    use crate::infra::path_authority::PathAuthority;

    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("edit.pgn");
    let original = "[Event \"A\"]\n\n1. e4 *\n";
    std::fs::write(&path, original).expect("write one-game PGN");
    let mut authority =
        PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap();
    let handle = promote_pgn_file(&mut authority, &path);
    let app = mock_app();
    let state = app.state::<AppState>();
    state.pgn_path_authority.install(authority).unwrap();
    let store = state
        .pgn_repository
        .open_test_version_history(directory.path());
    let key = handle.path_ref().id.clone();

    write_through_capability(&app, &handle, 0, "[Event \"B\"]\n\n1. d4 *\n".into())
        .await
        .unwrap();
    write_through_capability(&app, &handle, 0, "[Event \"C\"]\n\n1. c4 *\n".into())
        .await
        .unwrap();
    let versions = store.list(&key).unwrap();
    assert_eq!(
        versions.len(),
        1,
        "the second edit within the hour adds no version"
    );
    assert_eq!(versions[0].game_count, 1);
    let saved = store
        .with_version(&key, &versions[0].id, |access| {
            let mut text = String::new();
            std::io::Read::read_to_string(&mut access.open_payload()?, &mut text)?;
            Ok(text)
        })
        .unwrap();
    assert_eq!(
        saved, original,
        "the version holds the file before the first edit"
    );
    assert!(std::fs::read_to_string(&path)
        .unwrap()
        .contains("[Event \"C\"]"));
}

#[test]
fn streaming_pgn_game_counter_matches_scan_game_ranges_at_every_split_point() {
    let payload = concat!(
        "\u{FEFF}",
        "; leading line comment\r\n",
        "% escape line before first game\r\n",
        "[Event \"Cup {Final}\"]\r\n",
        "[White \"Łukasz\"]\r\n",
        "[Black \"Müller\"]\r\n",
        "\r\n",
        "1. e4 e5 { multi-line comment\r\n",
        "[Event \"Fake inside brace comment\"]\r\n",
        "still comment } 2. Nf3 Nc6 1-0\r\n",
        "\r\n",
        "; [Event \"Commented out game\"]\r\n",
        "% [Event \"Escaped out game\"]\r\n",
        "[Event \"Second Game\"]\r\n",
        "[Site \"https://lichess.org/AbCdEfGh\"]\r\n",
        "\r\n",
        "1. d4 d5 1/2-1/2\r\n",
        "\r\n",
        "[Event \"Third Game\"]\n",
        "\n",
        "1. c4 *"
    )
    .as_bytes();
    let expected = scan_game_ranges(io::Cursor::new(payload), &CancellationToken::new())
        .expect("valid PGN payload must scan")
        .len() as u32;
    assert_eq!(expected, 3);

    for split in 0..=payload.len() {
        let mut counter = StreamingPgnGameCounter::new();
        counter.push_bytes(&payload[..split]);
        counter.push_bytes(&payload[split..]);
        assert_eq!(
            counter.finish(),
            expected,
            "count mismatch at 2-way split {split}"
        );
    }

    for chunk_size in [1, 2, 3, 7, 19] {
        let mut counter = StreamingPgnGameCounter::new();
        for chunk in payload.chunks(chunk_size) {
            counter.push_bytes(chunk);
        }
        assert_eq!(
            counter.finish(),
            expected,
            "count mismatch for chunk_size {chunk_size}"
        );
    }
}

#[test]
fn streaming_pgn_game_counter_stops_on_overlong_line_and_reads_non_utf8_lines() {
    let mut overlong_counter = StreamingPgnGameCounter::new();
    overlong_counter.push_bytes(b"[Event \"One\"]\n\n1. e4 e5 *\n\n");
    assert_eq!(overlong_counter.count, 1);
    let huge = vec![b'a'; MAX_LINE_LEN + 16];
    overlong_counter.push_bytes(&huge);
    overlong_counter.push_bytes(b"\n[Event \"Two\"]\n\n1. d4 d5 *\n");
    assert_eq!(overlong_counter.finish(), 1);

    let mut utf8_counter = StreamingPgnGameCounter::new();
    utf8_counter.push_bytes(b"[Event \"One\"]\n\n1. e4 e5 *\n\n");
    assert_eq!(utf8_counter.count, 1);
    utf8_counter.push_bytes(b"\xff\xfe\n[Event \"Two\"]\n\n1. d4 d5 *\n");
    assert_eq!(utf8_counter.finish(), 2);
}

// f-20261202-06 / d-20261203-14: Windows-1252 (Latin-1) PGN files in the file library.
const LATIN1_GAME: &[u8] =
        b"[White \"M\xfcller\"]\r\n[Black \"M\xc3\xb6ller\"]\r\n\r\n1. e4 {Er\xf6ffnung \x80} *\r\n\r\n";
const LATIN1_GAME_TEXT: &str =
        "[White \"M\u{fc}ller\"]\r\n[Black \"M\u{f6}ller\"]\r\n\r\n1. e4 {Er\u{f6}ffnung \u{20ac}} *\r\n\r\n";
const UTF8_GAME: &[u8] = b"[White \"B\"]\n\n1. d4 *\n";

fn latin1_file() -> Vec<u8> {
    [LATIN1_GAME, UTF8_GAME].concat()
}

#[test]
fn decode_text_lines_reads_each_line_on_its_own_and_keeps_line_ends() {
    assert!(matches!(
        crate::db::decode_text_lines(UTF8_GAME),
        std::borrow::Cow::Borrowed(_)
    ));
    // One game mixing a UTF-8 line ("Möller") with Windows-1252 lines: a whole-slice decode
    // would turn the UTF-8 line into mojibake.
    assert_eq!(crate::db::decode_text_lines(LATIN1_GAME), LATIN1_GAME_TEXT);
}

#[test]
fn latin1_file_scans_and_counts_to_raw_byte_ranges() {
    let data = latin1_file();
    let ranges = scan_games(Cursor::new(&data)).expect("Latin-1 file scans");
    let second = LATIN1_GAME.len() as u64;
    let ranges: Vec<_> = ranges
        .iter()
        .map(|range| (range.start, range.end))
        .collect();
    assert_eq!(ranges, vec![(0, second), (second, data.len() as u64)]);
    let mut counter = StreamingPgnGameCounter::new();
    counter.push_bytes(&data);
    assert_eq!(counter.finish(), 2);
}

#[tokio::test]
async fn latin1_games_read_as_text_with_raw_byte_stamps() {
    let directory = tempfile::tempdir().expect("temporary directory");
    let path = directory.path().join("latin1.pgn");
    std::fs::write(&path, latin1_file()).expect("write PGN");
    let app = mock_app();
    let state = app.state::<AppState>();

    let page = read_games_core(
        resolved_for(&directory, &path),
        0,
        1,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .expect("read Latin-1 page");
    assert_eq!(page.len(), 2);
    assert_eq!(page[0].pgn, LATIN1_GAME_TEXT);
    assert_eq!(page[0].stamp, game_stamp(LATIN1_GAME));
    assert_eq!(page[1].pgn.as_bytes(), UTF8_GAME);
    assert_eq!(page[1].stamp, game_stamp(UTF8_GAME));

    let single = read_game_core(
        resolved_for(&directory, &path),
        0,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .expect("read Latin-1 game");
    assert_eq!(single.pgn, LATIN1_GAME_TEXT);
    assert_eq!(single.stamp, game_stamp(LATIN1_GAME));
}

#[cfg(unix)]
#[tokio::test]
async fn latin1_game_saves_and_tag_edits_with_its_read_stamp() {
    use crate::infra::path_authority::{PathAuthority, PathOperation};
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("latin1-edit.pgn");
    let original = [LATIN1_GAME, LATIN1_GAME, UTF8_GAME].concat();
    std::fs::write(&path, &original).unwrap();
    let mut authority =
        PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap();
    let handle = promote_pgn_file(&mut authority, &path);
    let app = mock_app();
    let state = app.state::<AppState>();
    state.pgn_path_authority.install(authority).unwrap();

    let read = read_game_core(
        resolve_pgn(&state, &handle, PathOperation::ReadPgn).unwrap(),
        0,
        &CancellationToken::new(),
        &state.pgn_repository,
    )
    .await
    .unwrap();
    set_game_section(
        handle.clone(),
        0,
        Some("Er\u{f6}ffnung".into()),
        read.stamp,
        read.revision,
        app.state(),
    )
    .await
    .expect("tag edit with the stamp a read returned");
    let edited = "[White \"M\u{fc}ller\"]\r\n[Black \"M\u{f6}ller\"]\r\n[Section \"Er\u{f6}ffnung\"]\r\n\r\n1. e4 {Er\u{f6}ffnung \u{20ac}} *\r\n\r\n";
    assert_eq!(
        std::fs::read(&path).unwrap(),
        [edited.as_bytes(), LATIN1_GAME, UTF8_GAME].concat(),
        "the edited game is written as UTF-8 and the other games keep their bytes"
    );

    write_through_capability(
        &app,
        &handle,
        1,
        "[White \"W\"]\r\n\r\n1. c4 *\r\n\r\n".into(),
    )
    .await
    .expect("save with the stamp a read returned");
    assert_eq!(
        std::fs::read(&path).unwrap(),
        [
            edited.as_bytes(),
            b"[White \"W\"]\r\n\r\n1. c4 *\r\n\r\n",
            UTF8_GAME
        ]
        .concat()
    );
}

#[test]
fn line_move_carries_a_latin1_heading_as_text() {
    // A Windows-1252 byte before the heading shifts decoded offsets against raw offsets.
    let games: [&[u8]; 3] = [
        b"[Event \"M\xfcller\"]\n[Section \"Er\xf6ffnung\"]\n\n1. e4 *\n\n",
        b"[Event \"B\"]\n\n1. d4 *\n\n",
        b"[Event \"C\"]\n[Section \"Zweite\"]\n\n1. c4 *\n\n",
    ];
    let data = games.concat();
    let mut source = Cursor::new(data.clone());
    let ranges = scan_games(&mut source).expect("scan Latin-1 sections");
    assert_eq!(ranges.len(), 3);
    let mut prepared = prepare_move(
        &mut source,
        &ranges,
        &movement(GameMoveKind::Line, 0, 2, false),
        &CancellationToken::new(),
    )
    .expect("prepare move");
    assert!(prepared.result.changed);
    assert_eq!(prepared.target.end, ranges[1].end);
    let mut replacement = Vec::new();
    prepared
        .replacement
        .as_file_mut()
        .seek(SeekFrom::Start(0))
        .unwrap();
    prepared
        .replacement
        .as_file_mut()
        .read_to_end(&mut replacement)
        .unwrap();
    assert_eq!(
            String::from_utf8(replacement).expect("rewritten games are UTF-8"),
            "[Event \"B\"]\n[Section \"Er\u{f6}ffnung\"]\n\n1. d4 *\n\n[Event \"M\u{fc}ller\"]\n\n1. e4 *\n\n"
        );
    assert_eq!(&data[ranges[2].start as usize..], games[2]);

    // A Latin-1 game moved behind another game without a heading change keeps its bytes
    // (the header check after index 0 reads it line by line).
    let plain: [&[u8]; 2] = [
        b"[Event \"M\xfcller\"]\n\n1. e4 *\n\n",
        b"[Event \"B\"]\n\n1. d4 *\n\n",
    ];
    let mut source = Cursor::new(plain.concat());
    let ranges = scan_games(&mut source).expect("scan Latin-1 lines");
    let mut prepared = prepare_move(
        &mut source,
        &ranges,
        &movement(GameMoveKind::Line, 0, 2, false),
        &CancellationToken::new(),
    )
    .expect("prepare move");
    assert!(prepared.result.changed);
    let mut replacement = Vec::new();
    let file = prepared.replacement.as_file_mut();
    file.seek(SeekFrom::Start(0)).unwrap();
    file.read_to_end(&mut replacement).unwrap();
    assert_eq!(replacement, [plain[1], plain[0]].concat());
}

async fn run_test_batch(
    state: &AppState,
    handle: &crate::infra::path_authority::FileWorkspaceHandle,
    revision: String,
    batch: PgnBatch,
) -> Result<PgnBatchResult, Error> {
    let lease = state.operations.accept("apply_pgn_batch")?;
    refuse_positional_collection_write(state, handle)?;
    let resolved = resolve_pgn(
        state,
        handle,
        crate::infra::path_authority::PathOperation::WritePgn,
    )?;
    let repository = state.pgn_repository.clone();
    let rebind = PgnCapabilityRebind::new(state.pgn_path_authority.clone(), handle);
    apply_pgn_batch_core(lease, resolved, revision, batch, repository, rebind).await
}

fn fresh_revision_and_stamps(path: &std::path::Path) -> (String, Vec<String>) {
    let bytes = std::fs::read(path).unwrap();
    let ranges = scan_games(Cursor::new(&bytes)).unwrap();
    let stamps = ranges
        .iter()
        .map(|range| game_stamp(&bytes[range.start as usize..range.end as usize]))
        .collect();
    let directory = path.parent().unwrap();
    let snapshot = snapshot_for_dir(directory, path);
    (revision_string(&snapshot), stamps)
}

fn snapshot_for_dir(
    directory: &std::path::Path,
    path: &std::path::Path,
) -> crate::infra::path_authority::PgnSnapshot {
    let mut authority = crate::infra::path_authority::PathAuthority::open(
        directory.join("snapshot-helper-registry.json"),
        vec![],
    )
    .unwrap();
    let handle = promote_pgn_file(&mut authority, path);
    let resolved = authority
        .resolve(
            handle.path_ref(),
            crate::infra::path_authority::PathOperation::ReadPgn,
            &[],
        )
        .unwrap();
    resolved.pgn_snapshot().unwrap()
}

fn batch_test_setup(
    content: &[u8],
) -> (
    tempfile::TempDir,
    std::path::PathBuf,
    tauri::AppHandle<tauri::test::MockRuntime>,
    crate::infra::path_authority::FileWorkspaceHandle,
) {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("batch.pgn");
    std::fs::write(&path, content).unwrap();
    let mut authority = crate::infra::path_authority::PathAuthority::open(
        directory.path().join("registry.json"),
        vec![],
    )
    .unwrap();
    let handle = promote_pgn_file(&mut authority, &path);
    let app = mock_app();
    let state = app.state::<AppState>();
    state.pgn_path_authority.install(authority).unwrap();
    (directory, path, app, handle)
}

async fn run_test_pause(
    state: &AppState,
    handle: &crate::infra::path_authority::FileWorkspaceHandle,
    revision: String,
    games: Option<Vec<GameStampRef>>,
    paused: bool,
) -> Result<PgnBatchResult, Error> {
    let lease = state.operations.accept("set_training_paused")?;
    let resolved = resolve_pgn(
        state,
        handle,
        crate::infra::path_authority::PathOperation::WritePgn,
    )?;
    let repository = state.pgn_repository.clone();
    let rebind = PgnCapabilityRebind::new(state.pgn_path_authority.clone(), handle);
    set_training_paused_core(lease, resolved, revision, games, paused, repository, rebind).await
}

#[test]
fn training_pause_reads_the_last_training_tag_ignoring_case_and_spaces() {
    assert!(training_paused_in(
        b"[Event \"A\"]\n[Training \"paused\"]\n\n1. e4 *\n"
    ));
    assert!(training_paused_in(b"[Training \" PAUSED \"]\n\n1. e4 *\n"));
    assert!(!training_paused_in(b"[Training \"later\"]\n\n1. e4 *\n"));
    assert!(!training_paused_in(b"[Event \"A\"]\n\n1. e4 *\n"));
    assert!(!training_paused_in(
        b"[Training \"paused\"]\n[Training \"other\"]\n\n1. e4 *\n"
    ));
    assert!(training_paused_in(
        b"[Training \"other\"]\n[Training \"Paused\"]\n\n1. e4 *\n"
    ));
    // A tag-like comment after the moves is not an opening tag.
    assert!(!training_paused_in(
        b"[Event \"A\"]\n\n1. e4 {[Training \"paused\"]} *\n"
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_training_paused_pauses_every_game_and_keeps_paused_ones_byte_for_byte() {
    let original: &[u8] = b"[Event \"A\"]\r\n\r\n1. e4 c5 *\r\n\r\n[Event \"B\"]\r\n[Training \"PAUSED\"]\r\n\r\n1. e4 c6 *\r\n\r\n[Event \"C\"]\r\n[Training \"paused\"]\r\n[Training \"no\"]\r\n\r\n1. d4 *\r\n";
    let (_dir, path, app, handle) = batch_test_setup(original);
    let state = app.state::<AppState>();
    let (revision, _) = fresh_revision_and_stamps(&path);
    let original_games = scan_games(Cursor::new(original)).unwrap();
    let game_b = &original[original_games[1].start as usize..original_games[1].end as usize];

    let result = run_test_pause(&state, &handle, revision, None, true)
        .await
        .unwrap();
    let written = std::fs::read(&path).unwrap();
    let ranges = scan_games(Cursor::new(&written)).unwrap();
    assert_eq!(ranges.len(), 3);
    let game = |index: usize| &written[ranges[index].start as usize..ranges[index].end as usize];
    assert!(
        training_paused_in(game(0)),
        "{}",
        String::from_utf8_lossy(game(0))
    );
    assert_eq!(
        game(1),
        game_b,
        "an already paused game is kept byte for byte"
    );
    let third = String::from_utf8_lossy(game(2));
    assert_eq!(third.matches("[Training ").count(), 1, "{third}");
    assert!(third.contains("[Training \"paused\"]\r\n"), "{third}");
    assert!(!String::from_utf8_lossy(&written)
        .replace("\r\n", "")
        .contains('\n'));
    let (fresh, stamps) = fresh_revision_and_stamps(&path);
    assert_eq!(result.revision, Some(fresh.clone()));
    assert_eq!(result.stamps, Some(stamps));

    // Pausing again changes nothing and writes nothing.
    let again = run_test_pause(&state, &handle, fresh.clone(), None, true)
        .await
        .unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), written);
    assert_eq!(again.revision, Some(fresh));
}

/// Counts the file replacements of a PGN write, or fails each before it lands.
#[derive(Default)]
struct RenameProbe {
    fail: bool,
    renames: AtomicUsize,
}

impl RenameProbe {
    fn failing() -> Self {
        Self {
            fail: true,
            ..Self::default()
        }
    }
}

impl crate::infra::fs::AtomicWriterInjector for RenameProbe {
    fn inject(&self, point: crate::infra::fs::AtomicFileFaultPoint) -> io::Result<()> {
        if point == crate::infra::fs::AtomicFileFaultPoint::Rename {
            self.renames.fetch_add(1, Ordering::SeqCst);
            if self.fail {
                return Err(io::Error::other("injected crash before rename"));
            }
        }
        Ok(())
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_games_orientation_colors_the_named_games_in_one_write() {
    use crate::db::BoardOrientation;
    let original: &[u8] = b"[Event \"A\"]\n[Orientation \"white\"]\n\n1. e4 c5 *\n\n[Orientation \"black\"]\n[Event \"B\"]\n\n1. e4 c6 *\n\n[Event \"C\"]\n\n1. d4 *\n\n[Event \"D\"]\n\n1. c4 *\n";
    let (dir, path, app, handle) = batch_test_setup(original);
    let state = app.state::<AppState>();
    let versions = state.pgn_repository.open_test_version_history(dir.path());
    let original_games = scan_games(Cursor::new(original)).unwrap();
    let original_game = |index: usize| {
        &original[original_games[index].start as usize..original_games[index].end as usize]
    };

    // A failed replacement leaves the file as it was.
    state
        .pgn_repository
        .set_atomic_file_injector(Some(Arc::new(RenameProbe::failing())))
        .unwrap();
    set_games_orientation(
        handle.clone(),
        vec![0, 1, 2],
        BoardOrientation::Black,
        app.state(),
    )
    .await
    .expect_err("injected failure");
    assert_eq!(std::fs::read(&path).unwrap(), original);
    assert_eq!(versions.summaries().unwrap()[0].version_count, 1);

    let probe = Arc::new(RenameProbe::default());
    state
        .pgn_repository
        .set_atomic_file_injector(Some(probe.clone()))
        .unwrap();

    // Game 9 is not in the file.
    set_games_orientation(
        handle.clone(),
        vec![0, 1, 2, 9],
        BoardOrientation::Black,
        app.state(),
    )
    .await
    .unwrap();
    let written = std::fs::read(&path).unwrap();
    let ranges = scan_games(Cursor::new(&written)).unwrap();
    assert_eq!(ranges.len(), 4);
    let game = |index: usize| &written[ranges[index].start as usize..ranges[index].end as usize];
    for index in [0, 2] {
        let text = String::from_utf8_lossy(game(index));
        assert_eq!(text.matches("[Orientation ").count(), 1, "{text}");
        assert!(text.contains("[Orientation \"black\"]"), "{text}");
    }
    assert_eq!(game(1), original_game(1), "a black game is kept as it is");
    assert_eq!(
        String::from_utf8_lossy(game(3)).trim_end(),
        String::from_utf8_lossy(original_game(3)).trim_end(),
        "a game that is not named keeps its text"
    );
    assert_eq!(
        probe.renames.load(Ordering::SeqCst),
        2,
        "one replacement of the file and one of the path registry, however many games change"
    );

    // Nothing is left to change, so nothing is written.
    let (settled, _) = fresh_revision_and_stamps(&path);
    set_games_orientation(
        handle,
        vec![2, 1, 0, 0],
        BoardOrientation::Black,
        app.state(),
    )
    .await
    .unwrap();
    assert_eq!(fresh_revision_and_stamps(&path).0, settled);
    assert_eq!(probe.renames.load(Ordering::SeqCst), 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_games_orientation_accepts_a_file_whose_only_open_game_is_too_large() {
    use crate::db::BoardOrientation;
    let content = format!(
        "[Event \"A\"]\n[Orientation \"white\"]\n\n1. e4 *\n\n[Event \"Large\"]\n\n{{{}}} *\n",
        "words \n".repeat(MAX_PGN_BYTES / 7 + 1)
    );
    let (_dir, path, app, handle) = batch_test_setup(content.as_bytes());
    let color =
        |orientation| set_games_orientation(handle.clone(), vec![0, 1], orientation, app.state());
    color(BoardOrientation::White)
        .await
        .expect("nothing to change");
    assert!(std::fs::read(&path).unwrap() == content.as_bytes());
    color(BoardOrientation::Black)
        .await
        .expect("one small game");
    let written = std::fs::read_to_string(&path).unwrap();
    assert_eq!(written.matches("[Orientation \"black\"]").count(), 1);
}

#[test]
fn an_orientation_rewrite_refuses_a_range_that_holds_two_games() {
    let bytes = b"[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n".to_vec();
    let size = bytes.len() as u64;
    let refused = prepare_orientation(
        &mut Cursor::new(bytes),
        &[GameRange {
            start: 0,
            end: size,
        }],
        size,
        &[0],
        crate::db::BoardOrientation::White,
        &CancellationToken::new(),
    );
    assert!(matches!(
        refused,
        Err(Error::PgnBatch(PgnBatchRefusal {
            game: 0,
            reason: PgnBatchRefusalReason::SeveralGames
        }))
    ));
}

#[test]
fn an_orientation_rewrite_keeps_the_error_of_a_range_it_cannot_parse() {
    let bytes = b"[Event \"never closed".to_vec();
    let size = bytes.len() as u64;
    let refused = prepare_orientation(
        &mut Cursor::new(bytes),
        &[GameRange {
            start: 0,
            end: size,
        }],
        size,
        &[0],
        crate::db::BoardOrientation::White,
        &CancellationToken::new(),
    );
    assert!(matches!(refused, Err(Error::Io(_))));
}

#[test]
fn an_orientation_rewrite_skips_a_game_too_large_to_read() {
    use crate::db::BoardOrientation;
    let small = "[Event \"A\"]\n\n1. e4 *\n\n";
    let large = format!(
        "[Event \"Large\"]\n\n{{{}}} *\n",
        "words \n".repeat(MAX_PGN_BYTES / 7 + 1)
    );
    let mut source = Cursor::new(format!("{small}{large}").into_bytes());
    let ranges = scan_games(&mut source).expect("scan");
    assert_eq!(ranges.len(), 2);
    let size = source.get_ref().len() as u64;
    let prepare = |source: &mut Cursor<Vec<u8>>, named: &[u32]| {
        prepare_orientation(
            source,
            &ranges,
            size,
            named,
            BoardOrientation::White,
            &CancellationToken::new(),
        )
        .expect("prepare")
    };
    assert!(prepare(&mut source, &[1]).is_none());
    let mut prepared = prepare(&mut source, &[0, 1]).expect("the small game changes");
    let mut written = String::new();
    let file = prepared.assembled.as_file_mut();
    file.seek(SeekFrom::Start(0)).unwrap();
    file.read_to_string(&mut written).unwrap();
    assert_eq!(written.matches("[Orientation \"white\"]").count(), 1);
    assert!(written.ends_with(&large));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_training_paused_resumes_named_games_and_refuses_stale_ones_without_writing() {
    let original: &[u8] = b"[Event \"A\"]\n[Training \"paused\"]\n\n1. e4 c5 *\n\n[Event \"B\"]\n[Training \"paused\"]\n\n1. e4 c6 *\n";
    let (_dir, path, app, handle) = batch_test_setup(original);
    let state = app.state::<AppState>();
    let (revision, stamps) = fresh_revision_and_stamps(&path);

    let stale = run_test_pause(
        &state,
        &handle,
        revision.clone(),
        Some(vec![GameStampRef {
            n: 1,
            stamp: stamps[0].clone(),
        }]),
        false,
    )
    .await
    .unwrap_err();
    assert!(matches!(
        stale,
        Error::PgnBatch(PgnBatchRefusal {
            game: 1,
            reason: PgnBatchRefusalReason::Stale
        })
    ));
    let old_revision = run_test_pause(&state, &handle, "old".into(), None, false)
        .await
        .unwrap_err();
    assert!(matches!(old_revision, Error::StaleGame), "{old_revision:?}");
    assert_eq!(std::fs::read(&path).unwrap(), original);

    run_test_pause(
        &state,
        &handle,
        revision,
        Some(vec![GameStampRef {
            n: 1,
            stamp: stamps[1].clone(),
        }]),
        false,
    )
    .await
    .unwrap();
    let written = std::fs::read(&path).unwrap();
    let ranges = scan_games(Cursor::new(&written)).unwrap();
    let game = |index: usize| &written[ranges[index].start as usize..ranges[index].end as usize];
    let original_ranges = scan_games(Cursor::new(original)).unwrap();
    assert_eq!(
        game(0),
        &original[original_ranges[0].start as usize..original_ranges[0].end as usize]
    );
    assert!(!training_paused_in(game(1)));
    assert!(!String::from_utf8_lossy(game(1)).contains("Training"));
    assert!(String::from_utf8_lossy(game(1)).contains("1. e4 c6 *"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_training_paused_pauses_one_named_game_and_replaces_or_removes_every_training_tag() {
    let original: &[u8] = b"[Event \"A\"]\n[Training \"other\"]\n[Training \"later\"]\n\n1. e4 c5 *\n\n[Event \"B\"]\n\n1. e4 c6 *\n";
    let (_dir, path, app, handle) = batch_test_setup(original);
    let state = app.state::<AppState>();
    let (revision, stamps) = fresh_revision_and_stamps(&path);
    let original_ranges = scan_games(Cursor::new(original)).unwrap();
    let original_b = &original[original_ranges[1].start as usize..original_ranges[1].end as usize];

    let paused = run_test_pause(
        &state,
        &handle,
        revision,
        Some(vec![GameStampRef {
            n: 0,
            stamp: stamps[0].clone(),
        }]),
        true,
    )
    .await
    .unwrap();
    let written = std::fs::read(&path).unwrap();
    let ranges = scan_games(Cursor::new(&written)).unwrap();
    let game = |bytes: &[u8], index: usize| -> String {
        let ranges = scan_games(Cursor::new(bytes)).unwrap();
        String::from_utf8_lossy(&bytes[ranges[index].start as usize..ranges[index].end as usize])
            .into_owned()
    };
    let first = game(&written, 0);
    assert_eq!(first.matches("[Training ").count(), 1, "{first}");
    assert!(first.contains("[Training \"paused\"]"), "{first}");
    assert!(first.contains("1. e4 c5 *"), "{first}");
    assert_eq!(
        &written[ranges[1].start as usize..ranges[1].end as usize],
        original_b,
        "an unnamed game is kept byte for byte"
    );

    // A game holding two Training tags loses both on resume.
    let twice = b"[Event \"A\"]\n[Training \"paused\"]\n[Training \"Paused\"]\n\n1. e4 c5 *\n";
    std::fs::write(&path, twice).unwrap();
    let (revision, _) = fresh_revision_and_stamps(&path);
    run_test_pause(&state, &handle, revision, None, false)
        .await
        .unwrap();
    let resumed = std::fs::read(&path).unwrap();
    let resumed = game(&resumed, 0);
    assert!(!resumed.contains("Training"), "{resumed}");
    assert!(resumed.contains("1. e4 c5 *"), "{resumed}");
    assert!(paused.revision.is_some());
}

#[test]
fn prepare_training_pause_refuses_unknown_repeated_and_merged_games() {
    let bytes = b"[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n".to_vec();
    let ranges = scan_games(Cursor::new(&bytes)).unwrap();
    let stamp =
        |index: usize| game_stamp(&bytes[ranges[index].start as usize..ranges[index].end as usize]);
    let size = bytes.len() as u64;
    let prepare = |ranges: &[GameRange], targets: &[GameStampRef]| {
        prepare_training_pause(
            &mut Cursor::new(bytes.clone()),
            ranges,
            size,
            Some(targets),
            true,
            &CancellationToken::new(),
        )
    };

    let beyond = prepare(
        &ranges,
        &[GameStampRef {
            n: 2,
            stamp: stamp(0),
        }],
    );
    assert!(matches!(
        beyond,
        Err(Error::PgnBatch(PgnBatchRefusal {
            game: 2,
            reason: PgnBatchRefusalReason::Stale
        }))
    ));
    let repeated = prepare(
        &ranges,
        &[
            GameStampRef {
                n: 1,
                stamp: stamp(1),
            },
            GameStampRef {
                n: 1,
                stamp: stamp(1),
            },
        ],
    );
    assert!(matches!(repeated, Err(Error::InvalidInput(_))));

    // One range that holds both games (a stale index) is refused, not rewritten as one game.
    let merged = [GameRange {
        start: 0,
        end: size,
    }];
    let whole = game_stamp(&bytes);
    let several = prepare(&merged, &[GameStampRef { n: 0, stamp: whole }]);
    assert!(matches!(
        several,
        Err(Error::PgnBatch(PgnBatchRefusal {
            game: 0,
            reason: PgnBatchRefusalReason::SeveralGames
        }))
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn apply_pgn_batch_refuses_invalid_inputs_stale_and_multi_game_range_without_writing() {
    let original = b"[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n";
    let (_dir, path, app, handle) = batch_test_setup(original);
    let state = app.state::<AppState>();
    let (revision, stamps) = fresh_revision_and_stamps(&path);

    // 1. Replacement holding two games -> NotOneGame, names game 0.
    let err = run_test_batch(
        &state,
        &handle,
        revision.clone(),
        PgnBatch {
            replace: vec![PgnBatchReplace {
                n: 0,
                stamp: stamps[0].clone(),
                pgn: "[Event \"A1\"]\n\n1. e4 *\n\n[Event \"A2\"]\n\n1. c4 *".into(),
            }],
            ..Default::default()
        },
    )
    .await
    .unwrap_err();
    assert_eq!(
        err.pgn_batch_refusal(),
        Some(PgnBatchRefusal {
            game: 0,
            reason: PgnBatchRefusalReason::NotOneGame,
        })
    );
    assert_eq!(std::fs::read(&path).unwrap(), original);

    // 2. Replacement holding an unclosed comment -> UnclosedComment, names game 1.
    let err = run_test_batch(
        &state,
        &handle,
        revision.clone(),
        PgnBatch {
            replace: vec![PgnBatchReplace {
                n: 1,
                stamp: stamps[1].clone(),
                pgn: "[Event \"B\"]\n\n1. d4 { unclosed".into(),
            }],
            ..Default::default()
        },
    )
    .await
    .unwrap_err();
    assert_eq!(
        err.pgn_batch_refusal(),
        Some(PgnBatchRefusal {
            game: 1,
            reason: PgnBatchRefusalReason::UnclosedComment,
        })
    );
    assert_eq!(std::fs::read(&path).unwrap(), original);

    // 3. Replacement holding a line over 1 MiB -> LineTooLong, names game 0.
    let over_line = format!(
        "[Event \"A\"]\n\n1. e4 {{ {} }} *",
        "a".repeat(MAX_LINE_LEN)
    );
    let err = run_test_batch(
        &state,
        &handle,
        revision.clone(),
        PgnBatch {
            replace: vec![PgnBatchReplace {
                n: 0,
                stamp: stamps[0].clone(),
                pgn: over_line,
            }],
            ..Default::default()
        },
    )
    .await
    .unwrap_err();
    assert_eq!(
        err.pgn_batch_refusal(),
        Some(PgnBatchRefusal {
            game: 0,
            reason: PgnBatchRefusalReason::LineTooLong,
        })
    );
    assert_eq!(std::fs::read(&path).unwrap(), original);

    // 4. Stale revision -> Error::StaleGame.
    let err = run_test_batch(
        &state,
        &handle,
        "0:0:0:0:0".into(),
        PgnBatch {
            replace: vec![PgnBatchReplace {
                n: 0,
                stamp: stamps[0].clone(),
                pgn: "[Event \"A\"]\n\n1. e4 e5 *".into(),
            }],
            ..Default::default()
        },
    )
    .await
    .unwrap_err();
    assert!(matches!(err, Error::StaleGame), "{err:?}");
    assert_eq!(std::fs::read(&path).unwrap(), original);

    // 5. Stale stamp -> Stale, names game 1.
    let err = run_test_batch(
        &state,
        &handle,
        revision.clone(),
        PgnBatch {
            replace: vec![PgnBatchReplace {
                n: 1,
                stamp: "0".repeat(64),
                pgn: "[Event \"B\"]\n\n1. d4 d5 *".into(),
            }],
            ..Default::default()
        },
    )
    .await
    .unwrap_err();
    assert_eq!(
        err.pgn_batch_refusal(),
        Some(PgnBatchRefusal {
            game: 1,
            reason: PgnBatchRefusalReason::Stale,
        })
    );
    assert_eq!(std::fs::read(&path).unwrap(), original);

    // 6. Line that only exceeds 1 MiB AFTER CRLF conversion -> LineTooLong, names game 0.
    let crlf_original = b"[Event \"A\"]\r\n\r\n1. e4 *\r\n";
    let (_dir2, crlf_path, crlf_app, crlf_handle) = batch_test_setup(crlf_original);
    let crlf_state = crlf_app.state::<AppState>();
    let (crlf_rev, crlf_stamps) = fresh_revision_and_stamps(&crlf_path);
    // Content of the move line is MAX_LINE_LEN - 1 bytes, so with LF it is MAX_LINE_LEN (ok),
    // but after CRLF conversion it is MAX_LINE_LEN + 1 bytes (too long).
    let prefix = "1. e4 { ";
    let suffix = " } *";
    let fill = MAX_LINE_LEN - 1 - prefix.len() - suffix.len();
    let exact_lf_line = format!("[Event \"A\"]\n\n{prefix}{}{suffix}\n", "x".repeat(fill));
    let err = run_test_batch(
        &crlf_state,
        &crlf_handle,
        crlf_rev,
        PgnBatch {
            replace: vec![PgnBatchReplace {
                n: 0,
                stamp: crlf_stamps[0].clone(),
                pgn: exact_lf_line,
            }],
            ..Default::default()
        },
    )
    .await
    .unwrap_err();
    assert_eq!(
        err.pgn_batch_refusal(),
        Some(PgnBatchRefusal {
            game: 0,
            reason: PgnBatchRefusalReason::LineTooLong,
        })
    );
    assert_eq!(std::fs::read(&crlf_path).unwrap(), crlf_original);

    // 7. Replaced range holding two games -> SeveralGames, names game 0.
    let multi_range = b"[Event \"A\"]\n\n1. e4 *\n\n1. d4 *\n";
    let (_dir3, multi_path, multi_app, multi_handle) = batch_test_setup(multi_range);
    let multi_state = multi_app.state::<AppState>();
    let (multi_rev, multi_stamps) = fresh_revision_and_stamps(&multi_path);
    assert_eq!(multi_stamps.len(), 1);
    let err = run_test_batch(
        &multi_state,
        &multi_handle,
        multi_rev,
        PgnBatch {
            replace: vec![PgnBatchReplace {
                n: 0,
                stamp: multi_stamps[0].clone(),
                pgn: "[Event \"A\"]\n\n1. e4 *".into(),
            }],
            ..Default::default()
        },
    )
    .await
    .unwrap_err();
    assert_eq!(
        err.pgn_batch_refusal(),
        Some(PgnBatchRefusal {
            game: 0,
            reason: PgnBatchRefusalReason::SeveralGames,
        })
    );
    assert_eq!(std::fs::read(&multi_path).unwrap(), multi_range);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn apply_pgn_batch_preserves_bom_crlf_untouched_games_and_returns_fresh_stamps() {
    let bom_crlf = b"\xEF\xBB\xBF[Event \"A\"]\r\n\r\n1. e4 *\r\n\r\n[Event \"B\"]\r\n\r\n1. d4 *\r\n\r\n[Event \"C\"]\r\n\r\n1. c4 *\r\n";
    let (_dir, path, app, handle) = batch_test_setup(bom_crlf);
    let state = app.state::<AppState>();
    let (revision, stamps) = fresh_revision_and_stamps(&path);
    assert_eq!(stamps.len(), 3);

    let result = run_test_batch(
        &state,
        &handle,
        revision,
        PgnBatch {
            replace: vec![PgnBatchReplace {
                n: 1,
                stamp: stamps[1].clone(),
                pgn: "[Event \"B2\"]\n\n1. d4 d5 *".into(),
            }],
            delete: vec![],
            append: vec!["[Event \"D\"]\n\n1. Nf3 *".into()],
        },
    )
    .await
    .unwrap();

    let written = std::fs::read(&path).unwrap();
    assert!(written.starts_with(&[0xEF, 0xBB, 0xBF]));
    // Every line break in the written file is CRLF.
    assert!(!written
        .windows(2)
        .any(|pair| pair[1] == b'\n' && pair[0] != b'\r'));

    let (fresh_rev, fresh_stamps) = fresh_revision_and_stamps(&path);
    assert_eq!(result.revision.as_deref(), Some(fresh_rev.as_str()));
    assert_eq!(result.stamps.as_ref(), Some(&fresh_stamps));
    assert_eq!(fresh_stamps.len(), 4);
    // Untouched game 0 kept its exact bytes and stamp.
    assert_eq!(fresh_stamps[0], stamps[0]);
    // Untouched original last game (game 2) already ended in one \r\n, so appending
    // game 3 padded it with one \r\n to end in a blank line.
    assert_ne!(fresh_stamps[2], stamps[2]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn apply_pgn_batch_handles_no_trailing_newline_header_only_interior_single_lf_and_percent_prefix(
) {
    // 1. Replacing the last game of a file without a final line break, and appending after it.
    let no_eof_nl = b"[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *";
    let (_dir1, path1, app1, handle1) = batch_test_setup(no_eof_nl);
    let state1 = app1.state::<AppState>();
    let (rev1, stamps1) = fresh_revision_and_stamps(&path1);
    let res1 = run_test_batch(
        &state1,
        &handle1,
        rev1,
        PgnBatch {
            replace: vec![PgnBatchReplace {
                n: 1,
                stamp: stamps1[1].clone(),
                pgn: "[Event \"B2\"]\n\n1. d4 d5 *".into(),
            }],
            delete: vec![],
            append: vec!["[Event \"C\"]\n\n1. c4 *".into()],
        },
    )
    .await
    .unwrap();
    let (_, fresh1) = fresh_revision_and_stamps(&path1);
    assert_eq!(fresh1.len(), 3);
    assert_eq!(res1.stamps.as_ref(), Some(&fresh1));
    assert_eq!(fresh1[0], stamps1[0]);

    // 2. Appending after a header-only last game scans to two games.
    let header_only = b"[Event \"OnlyHeader\"]\n";
    let (_dir2, path2, app2, handle2) = batch_test_setup(header_only);
    let state2 = app2.state::<AppState>();
    let (rev2, _) = fresh_revision_and_stamps(&path2);
    let res2 = run_test_batch(
        &state2,
        &handle2,
        rev2,
        PgnBatch {
            append: vec!["[Event \"Second\"]\n\n1. e4 *".into()],
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let (_, fresh2) = fresh_revision_and_stamps(&path2);
    assert_eq!(fresh2.len(), 2);
    assert_eq!(res2.stamps.as_ref(), Some(&fresh2));

    // 3. CR-4: untouched interior game separated from the next game by a single line break
    // (no blank line) stays byte-identical when the next game is replaced.
    let single_lf_interior = b"[Event \"A\"]\n\n1. e4 *\n[Event \"B\"]\n\n1. d4 *\n";
    let (_dir3, path3, app3, handle3) = batch_test_setup(single_lf_interior);
    let state3 = app3.state::<AppState>();
    let (rev3, stamps3) = fresh_revision_and_stamps(&path3);
    assert_eq!(stamps3.len(), 2);
    let res3 = run_test_batch(
        &state3,
        &handle3,
        rev3,
        PgnBatch {
            replace: vec![PgnBatchReplace {
                n: 1,
                stamp: stamps3[1].clone(),
                pgn: "[Event \"B2\"]\n\n1. d4 d5 *".into(),
            }],
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let written3 = std::fs::read(&path3).unwrap();
    let ranges3 = scan_games(Cursor::new(&written3)).unwrap();
    assert_eq!(ranges3.len(), 2);
    assert_eq!(
        &written3[ranges3[0].start as usize..ranges3[0].end as usize],
        b"[Event \"A\"]\n\n1. e4 *\n"
    );
    let (_, fresh3) = fresh_revision_and_stamps(&path3);
    assert_eq!(fresh3[0], stamps3[0]);
    assert_eq!(res3.stamps.as_ref(), Some(&fresh3));

    // 4. A replacement starting with a `%` line passes the boundary check.
    let (_dir4, path4, app4, handle4) =
        batch_test_setup(b"[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n");
    let state4 = app4.state::<AppState>();
    let (rev4, stamps4) = fresh_revision_and_stamps(&path4);
    let res4 = run_test_batch(
        &state4,
        &handle4,
        rev4,
        PgnBatch {
            replace: vec![PgnBatchReplace {
                n: 1,
                stamp: stamps4[1].clone(),
                pgn: "% escape line\n[Event \"B2\"]\n\n1. d4 d5 *".into(),
            }],
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let (_, fresh4) = fresh_revision_and_stamps(&path4);
    assert_eq!(fresh4.len(), 2);
    assert_eq!(res4.stamps.as_ref(), Some(&fresh4));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn apply_pgn_batch_crash_before_rename_leaves_original_intact() {
    let original = b"[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n";
    let (_dir, path, app, handle) = batch_test_setup(original);
    let state = app.state::<AppState>();
    let (revision, stamps) = fresh_revision_and_stamps(&path);
    state
        .pgn_repository
        .set_atomic_file_injector(Some(Arc::new(RenameProbe::failing())))
        .unwrap();

    let err = run_test_batch(
        &state,
        &handle,
        revision,
        PgnBatch {
            replace: vec![PgnBatchReplace {
                n: 0,
                stamp: stamps[0].clone(),
                pgn: "[Event \"A2\"]\n\n1. e4 e5 *".into(),
            }],
            ..Default::default()
        },
    )
    .await
    .unwrap_err();
    state.pgn_repository.set_atomic_file_injector(None).unwrap();
    assert!(matches!(err, Error::Io(_)), "{err:?}");
    assert_eq!(std::fs::read(&path).unwrap(), original);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn apply_pgn_batch_practice_delete_keeps_file_deck_and_interrupted_journal_resolves() {
    use crate::infra::path_authority::{
        ensure_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot,
    };

    let original = b"[Event \"G0\"]\n\n1. e4 *\n\n[Event \"G1\"]\n\n1. d4 *\n\n[Event \"G2\"]\n\n1. c4 *\n\n[Event \"G3\"]\n\n1. Nf3 *\n";
    let (dir, path, app, handle) = batch_test_setup(original);
    let state = app.state::<AppState>();
    let appdata = dir.path().join("appdata");
    std::fs::create_dir_all(&appdata).unwrap();
    let practice = ensure_app_owned_default_dir(
        &AppDataDir::for_test(&appdata),
        AppOwnedDefaultRoot::Practice,
    )
    .unwrap();
    let practice = Arc::new(practice);
    state.pgn_repository.inner().unwrap().practice_directory = Some(practice.clone());
    let file_id = handle.path_ref().id.clone();

    // Create the file deck first, then populate per-game decks 0..4.
    crate::practice::create_practice_file_deck_in(
        &practice,
        &file_id,
        None,
        &[],
        r#"{"positions":[{"fen":"file-deck-card"}]}"#,
    )
    .unwrap();
    for ordinal in 0..4 {
        let doc = format!(r#"{{"positions":[{{"fen":"g{ordinal}"}}]}}"#);
        crate::practice::sync_practice_positions_in(&practice, &file_id, ordinal, 0, 0, &doc)
            .unwrap();
    }

    // Batch deleting game 1 and replacing game 3.
    let (revision, stamps) = fresh_revision_and_stamps(&path);
    let res = run_test_batch(
        &state,
        &handle,
        revision,
        PgnBatch {
            replace: vec![PgnBatchReplace {
                n: 3,
                stamp: stamps[3].clone(),
                pgn: "[Event \"G3-new\"]\n\n1. Nf3 d5 *".into(),
            }],
            delete: vec![PgnBatchDelete {
                n: 1,
                stamp: stamps[1].clone(),
            }],
            append: vec![],
        },
    )
    .await
    .unwrap();
    let (_, fresh) = fresh_revision_and_stamps(&path);
    assert_eq!(fresh.len(), 3);
    assert_eq!(res.stamps.as_ref(), Some(&fresh));
    assert!(!crate::practice::has_pending_structural_mutation(&practice, &file_id).unwrap());

    // Per-game decks: 0 -> g0, 1 -> g2, 2 -> g3; file deck untouched.
    assert!(
        crate::practice::load_mapped_practice_deck_in(&practice, &file_id, 0)
            .unwrap()
            .deck
            .unwrap()
            .positions_document
            .contains("g0")
    );
    assert!(
        crate::practice::load_mapped_practice_deck_in(&practice, &file_id, 1)
            .unwrap()
            .deck
            .unwrap()
            .positions_document
            .contains("g2")
    );
    assert!(
        crate::practice::load_mapped_practice_deck_in(&practice, &file_id, 2)
            .unwrap()
            .deck
            .unwrap()
            .positions_document
            .contains("g3")
    );
    assert!(crate::practice::load_practice_deck_in(
        &practice,
        &file_id,
        crate::practice::FILE_DECK_NUMBER,
    )
    .unwrap()
    .unwrap()
    .positions_document
    .contains("file-deck-card"));
    // Deleted game 1's per-game deck (deck number 1) was actually retired from storage.
    assert!(
        crate::practice::load_practice_deck_in(&practice, &file_id, 1)
            .unwrap()
            .is_none()
    );

    // Simulate an interrupted batch delete journal where the file DID land on disk,
    // and verify recovery resolves it by digest on the next batch call.
    let current_bytes = std::fs::read(&path).unwrap();
    let current_digest = game_stamp(&current_bytes);
    let fake_original_digest = "0".repeat(64);
    crate::practice::prepare_batch_delete_in(
        &practice,
        &file_id,
        3,
        &[0],
        0,
        fake_original_digest,
        current_digest,
    )
    .unwrap();
    assert!(crate::practice::has_pending_structural_mutation(&practice, &file_id).unwrap());

    let (rev_after, _) = fresh_revision_and_stamps(&path);
    run_test_batch(&state, &handle, rev_after, PgnBatch::default())
        .await
        .unwrap();
    assert!(!crate::practice::has_pending_structural_mutation(&practice, &file_id).unwrap());
    // Game 0 was retired by recovery, so ordinal 0 now points to g2.
    assert!(
        crate::practice::load_mapped_practice_deck_in(&practice, &file_id, 0)
            .unwrap()
            .deck
            .unwrap()
            .positions_document
            .contains("g2")
    );
}

// The linked-collection fixture is Unix-only, like the module's other collection tests.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn apply_pgn_batch_refuses_linked_collection_source() {
    use crate::{db::linked_collections::tests::Fixture, file_workspace::WorkspaceFileType};

    let fixture = Fixture::new();
    let games = fixture.create(
        "linked-games",
        "[Event \"A\"]\n\n1. e4 *\n",
        WorkspaceFileType::Game,
    );
    assert_eq!(fixture.list().len(), 1);
    let (revision, stamps) = fresh_revision_and_stamps(&fixture.path("linked-games"));

    let err = run_test_batch(
        &fixture.state,
        &games,
        revision,
        PgnBatch {
            replace: vec![PgnBatchReplace {
                n: 0,
                stamp: stamps[0].clone(),
                pgn: "[Event \"A2\"]\n\n1. d4 *".into(),
            }],
            ..Default::default()
        },
    )
    .await
    .unwrap_err();
    assert!(matches!(err, Error::StaleGame), "{err:?}");
    assert_eq!(
        std::fs::read(fixture.path("linked-games")).unwrap(),
        b"[Event \"A\"]\n\n1. e4 *\n"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn apply_pgn_batch_swallowed_segment_blames_current_segment_and_keeps_file() {
    let original =
        b"[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n\n[Event \"C\"]\n\n1. c4 *\n";
    let (_dir, path, app, handle) = batch_test_setup(original);
    let state = app.state::<AppState>();
    let (revision, stamps) = fresh_revision_and_stamps(&path);

    let err = run_test_batch(
        &state,
        &handle,
        revision,
        PgnBatch {
            replace: vec![PgnBatchReplace {
                n: 1,
                stamp: stamps[1].clone(),
                pgn: "1. d4 *".into(),
            }],
            ..Default::default()
        },
    )
    .await
    .unwrap_err();
    assert_eq!(
        err.pgn_batch_refusal(),
        Some(PgnBatchRefusal {
            game: 1,
            reason: PgnBatchRefusalReason::Boundary,
        })
    );
    assert_eq!(std::fs::read(&path).unwrap(), original);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn apply_pgn_batch_separates_prefix_without_newline_and_pads_kept_last_game_without_newline()
{
    // 1. Prefix-only file (`% Created by ChessBase` with no newline) + append -> 1 game,
    // `%` line kept.
    let (_dir1, path1, app1, handle1) = batch_test_setup(b"% Created by ChessBase");
    let state1 = app1.state::<AppState>();
    let (rev1, stamps1) = fresh_revision_and_stamps(&path1);
    assert!(stamps1.is_empty());
    let res1 = run_test_batch(
        &state1,
        &handle1,
        rev1,
        PgnBatch {
            append: vec!["[Event \"First\"]\n\n1. e4 *".into()],
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let written1 = std::fs::read(&path1).unwrap();
    assert!(written1.starts_with(b"% Created by ChessBase\n"));
    let (_, fresh1) = fresh_revision_and_stamps(&path1);
    assert_eq!(fresh1.len(), 1);
    assert_eq!(res1.stamps.as_ref(), Some(&fresh1));

    // 2. Kept original last game has NO trailing newline and a game is appended ->
    // exercises the `!tail.ends_with(b"\n")` padding branch and scans to 2 games.
    let (_dir2, path2, app2, handle2) = batch_test_setup(b"[Event \"A\"]\n\n1. e4 *");
    let state2 = app2.state::<AppState>();
    let (rev2, _) = fresh_revision_and_stamps(&path2);
    let res2 = run_test_batch(
        &state2,
        &handle2,
        rev2,
        PgnBatch {
            append: vec!["[Event \"B\"]\n\n1. d4 *".into()],
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let written2 = std::fs::read(&path2).unwrap();
    assert_eq!(
        written2,
        b"[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n"
    );
    let (_, fresh2) = fresh_revision_and_stamps(&path2);
    assert_eq!(fresh2.len(), 2);
    assert_eq!(res2.stamps.as_ref(), Some(&fresh2));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn apply_pgn_batch_refuses_invalid_append_and_delete_entries() {
    let original = b"[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n";
    let (_dir, path, app, handle) = batch_test_setup(original);
    let state = app.state::<AppState>();
    let (revision, stamps) = fresh_revision_and_stamps(&path);

    // 1. Append holding two games at offset i = 1 -> game = count + 1 = 3, NotOneGame.
    let err = run_test_batch(
        &state,
        &handle,
        revision.clone(),
        PgnBatch {
            append: vec![
                "[Event \"C\"]\n\n1. c4 *".into(),
                "[Event \"D1\"]\n\n1. Nf3 *\n\n[Event \"D2\"]\n\n1. f4 *".into(),
            ],
            ..Default::default()
        },
    )
    .await
    .unwrap_err();
    assert_eq!(
        err.pgn_batch_refusal(),
        Some(PgnBatchRefusal {
            game: 3,
            reason: PgnBatchRefusalReason::NotOneGame,
        })
    );
    assert_eq!(std::fs::read(&path).unwrap(), original);

    // 2. Delete with stale stamp -> Stale, names game 0.
    let err = run_test_batch(
        &state,
        &handle,
        revision.clone(),
        PgnBatch {
            delete: vec![PgnBatchDelete {
                n: 0,
                stamp: "0".repeat(64),
            }],
            ..Default::default()
        },
    )
    .await
    .unwrap_err();
    assert_eq!(
        err.pgn_batch_refusal(),
        Some(PgnBatchRefusal {
            game: 0,
            reason: PgnBatchRefusalReason::Stale,
        })
    );

    // 3. Delete out-of-range index -> Stale, names game 5.
    let err = run_test_batch(
        &state,
        &handle,
        revision.clone(),
        PgnBatch {
            delete: vec![PgnBatchDelete {
                n: 5,
                stamp: stamps[0].clone(),
            }],
            ..Default::default()
        },
    )
    .await
    .unwrap_err();
    assert_eq!(
        err.pgn_batch_refusal(),
        Some(PgnBatchRefusal {
            game: 5,
            reason: PgnBatchRefusalReason::Stale,
        })
    );

    // 4. Duplicate index across replace and delete -> InvalidInput.
    let err = run_test_batch(
        &state,
        &handle,
        revision.clone(),
        PgnBatch {
            replace: vec![PgnBatchReplace {
                n: 1,
                stamp: stamps[1].clone(),
                pgn: "[Event \"B2\"]\n\n1. d4 d5 *".into(),
            }],
            delete: vec![PgnBatchDelete {
                n: 1,
                stamp: stamps[1].clone(),
            }],
            ..Default::default()
        },
    )
    .await
    .unwrap_err();
    assert!(matches!(err, Error::InvalidInput(_)), "{err:?}");
    assert_eq!(std::fs::read(&path).unwrap(), original);

    // 5. Delete of a range holding two games -> SeveralGames, names game 0.
    let multi = b"[Event \"A\"]\n\n1. e4 *\n\n1. d4 *\n";
    let (_dir2, multi_path, multi_app, multi_handle) = batch_test_setup(multi);
    let multi_state = multi_app.state::<AppState>();
    let (multi_rev, multi_stamps) = fresh_revision_and_stamps(&multi_path);
    let err = run_test_batch(
        &multi_state,
        &multi_handle,
        multi_rev,
        PgnBatch {
            delete: vec![PgnBatchDelete {
                n: 0,
                stamp: multi_stamps[0].clone(),
            }],
            ..Default::default()
        },
    )
    .await
    .unwrap_err();
    assert_eq!(
        err.pgn_batch_refusal(),
        Some(PgnBatchRefusal {
            game: 0,
            reason: PgnBatchRefusalReason::SeveralGames,
        })
    );
    assert_eq!(std::fs::read(&multi_path).unwrap(), multi);
}
