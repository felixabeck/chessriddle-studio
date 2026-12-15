use super::*;
use crate::db::encoding::{database_start_position, encode_move, COMMENT_MARKER};
use shakmaty::san::SanPlus;
use GamePatternPreset as P;

/// The stored move bytes of `sans` (SAN tokens; move numbers such as "12." are skipped) played
/// from `fen` (the standard start when absent).
fn encode(fen: Option<&str>, sans: &str) -> Vec<u8> {
    let mut position = database_start_position(0, fen).expect("test FEN");
    let mut bytes = Vec::new();
    for token in sans.split_whitespace() {
        if token.ends_with('.') {
            continue;
        }
        let san = SanPlus::from_ascii(token.as_bytes()).expect("test SAN").san;
        let played = san.to_move(&position).unwrap_or_else(|error| {
            panic!("{token} is not legal here: {error}");
        });
        bytes.push(encode_move(&played, &position).expect("encodable move"));
        position.play_unchecked(&played);
    }
    bytes
}

fn presets_of(fen: Option<&str>, sans: &str) -> i64 {
    evaluate_game(fen, &encode(fen, sans), None).presets
}

fn has(bits: i64, preset: GamePatternPreset) -> bool {
    bits & preset.bit() != 0
}

fn matching(bits: i64, among: &[GamePatternPreset]) -> Vec<GamePatternPreset> {
    among
        .iter()
        .copied()
        .filter(|preset| has(bits, *preset))
        .collect()
}

const STRUCTURES: [GamePatternPreset; 11] = [
    P::WhiteIqp,
    P::BlackIqp,
    P::IqpVsIqp,
    P::Carlsbad,
    P::ReversedCarlsbad,
    P::WhiteMaroczyBind,
    P::BlackMaroczyBind,
    P::WhiteHangingPawns,
    P::BlackHangingPawns,
    P::WhiteIsolatedPawnCouple,
    P::BlackIsolatedPawnCouple,
];

const ENDGAMES: [GamePatternPreset; 8] = [
    P::PawnEnding,
    P::RookEnding,
    P::RookEndingBothWings,
    P::QueenEnding,
    P::OppositeColouredBishops,
    P::SameColouredBishops,
    P::RookVsMinorPiece,
    P::KnightVsBishop,
];

const BREAKS: [GamePatternPreset; 4] = [
    P::WhiteIqpBreakVsE6,
    P::WhiteIqpBreakVsC6,
    P::BlackIqpBreakVsE3,
    P::BlackIqpBreakVsC3,
];

/// White IQP: White pawns a2 b2 d4 f2 g2 h2, Black pawns a7 b7 e6 f7 g7 h7; knights on g1/g8
/// shuffle without touching the structure.
const WHITE_IQP: &str = "r3k1n1/pp3ppp/4p3/8/3P4/8/PP3PPP/R3K1N1 w - - 0 1";
const SHUFFLE: [&str; 4] = ["Nf3", "Nf6", "Ng1", "Ng8"];

fn shuffle(plies: usize) -> String {
    (0..plies)
        .map(|ply| SHUFFLE[ply % SHUFFLE.len()])
        .collect::<Vec<_>>()
        .join(" ")
}

#[test]
fn catalogue_is_complete_in_bit_order_and_every_pattern_compiles() {
    let catalogue = build_catalogue();
    let ids: Vec<_> = catalogue.iter().map(|preset| preset.id).collect();
    assert_eq!(ids, GamePatternPreset::ALL.to_vec());
    for (index, preset) in GamePatternPreset::ALL.iter().enumerate() {
        assert_eq!(*preset as usize, index, "{preset:?} bit");
        assert!(index < VERSION_SHIFT as usize);
    }
    let sentinel = |pattern: &CompiledPattern| pattern.required == [Bitboard::FULL; 2];
    for preset in &catalogue {
        match &preset.rule {
            PresetRule::Positions(patterns) => {
                assert!(!patterns.is_empty(), "{:?}", preset.id);
                assert!(
                    !patterns.iter().any(sentinel),
                    "{:?} did not compile",
                    preset.id
                );
            }
            PresetRule::PawnBreak { before, .. } => {
                assert!(!sentinel(before), "{:?} did not compile", preset.id)
            }
            _ => {}
        }
        if let Some(pattern) = &preset.pattern {
            pattern.compile().expect("loadable preset pattern compiles");
            assert!(matches!(&preset.rule, PresetRule::Positions(patterns) if patterns.len() == 1));
        }
    }
    assert!((1..=MAX_CATALOGUE_VERSION).contains(&PATTERN_CATALOGUE_VERSION));
}

#[test]
fn only_single_pattern_presets_are_loadable_into_the_editor() {
    let infos = preset_infos();
    let loadable: Vec<_> = infos
        .iter()
        .filter(|info| info.pattern.is_some())
        .map(|info| info.id)
        .collect();
    for preset in BREAKS
        .iter()
        .chain(&[P::RookVsMinorPiece, P::KnightVsBishop, P::Checkmate])
    {
        assert!(!loadable.contains(preset), "{preset:?}");
    }
    for preset in STRUCTURES
        .iter()
        .chain(&[P::OppositeColouredBishops, P::RookEnding])
    {
        assert!(loadable.contains(preset), "{preset:?}");
    }
    let bishops = infos
        .iter()
        .find(|info| info.id == P::OppositeColouredBishops)
        .and_then(|info| info.pattern.clone())
        .expect("bishop preset pattern");
    assert_eq!(bishops.bishops, Some(BishopRelation::OppositeColoured));
}

#[test]
fn each_structure_fen_matches_exactly_its_preset() {
    let cases = [
        (WHITE_IQP, P::WhiteIqp),
        (
            "r3k1n1/pp3ppp/8/3p4/8/4P3/PP3PPP/R3K1N1 w - - 0 1",
            P::BlackIqp,
        ),
        (
            "r3k1n1/pp3ppp/8/3p4/3P4/8/PP3PPP/R3K1N1 w - - 0 1",
            P::IqpVsIqp,
        ),
        (
            "r3k1n1/pp3ppp/2p5/3p4/3P4/4P3/PP3PPP/R3K1N1 w - - 0 1",
            P::Carlsbad,
        ),
        (
            "r3k1n1/pp3ppp/4p3/3p4/3P4/2P5/PP3PPP/R3K1N1 w - - 0 1",
            P::ReversedCarlsbad,
        ),
        (
            "r3k1n1/pp2pppp/3p4/8/2P1P3/8/PP3PPP/R3K1N1 w - - 0 1",
            P::WhiteMaroczyBind,
        ),
        (
            "r3k1n1/pp3ppp/8/2p1p3/8/3P4/PP2PPPP/R3K1N1 w - - 0 1",
            P::BlackMaroczyBind,
        ),
        (
            "r3k1n1/pp3ppp/4p3/8/2PP4/8/P4PPP/R3K1N1 w - - 0 1",
            P::WhiteHangingPawns,
        ),
        (
            "r3k1n1/p4ppp/8/2pp4/8/4P3/PP3PPP/R3K1N1 w - - 0 1",
            P::BlackHangingPawns,
        ),
        (
            "r3k1n1/pp3ppp/4p3/8/3P4/2P5/P4PPP/R3K1N1 w - - 0 1",
            P::WhiteIsolatedPawnCouple,
        ),
        (
            "r3k1n1/p4ppp/2p5/3p4/8/4P3/PP3PPP/R3K1N1 w - - 0 1",
            P::BlackIsolatedPawnCouple,
        ),
    ];
    for (fen, expected) in cases {
        // No moves: the structure's run ends at the final position.
        let bits = presets_of(Some(fen), "");
        assert_eq!(matching(bits, &STRUCTURES), vec![expected], "{fen}");
    }
}

#[test]
fn a_structure_needs_ten_plies_unless_its_run_reaches_the_end() {
    // Nine positions, then d4-d5 breaks it and the game goes on.
    let nine = format!("{} d5 Nf6 Nf3 Ng8", shuffle(8));
    assert!(!has(presets_of(Some(WHITE_IQP), &nine), P::WhiteIqp));
    // Ten positions, then the same break.
    let ten = format!("{} d5 Ng8 Ng1", shuffle(10));
    assert!(has(presets_of(Some(WHITE_IQP), &ten), P::WhiteIqp));
    // Three positions and the game ends: a run that reaches the final position counts.
    assert!(has(presets_of(Some(WHITE_IQP), &shuffle(2)), P::WhiteIqp));
}

#[test]
fn a_later_run_counts_after_a_short_broken_one() {
    // The IQP holds for two positions, exd5 puts a black pawn on the d-file, and the game ends.
    let fen = "4k1n1/pp3ppp/4p3/Q7/3P4/2N5/PP3PPP/4K1N1 w - - 0 1";
    assert!(!has(presets_of(Some(fen), "Nd5 exd5"), P::WhiteIqp));
    // Qxd5 restores it, and that later run counts.
    let restored = "Nd5 exd5 Qxd5 Nf6 Nf3 Ng8 Ng1 Nf6 Nf3 Ng8 Ng1 Nf6";
    assert!(has(presets_of(Some(fen), restored), P::WhiteIqp));
}

#[test]
fn a_full_game_reaches_and_holds_a_white_iqp() {
    let panov = "1. e4 c6 2. d4 d5 3. exd5 cxd5 4. c4 Nf6 5. Nc3 e6 6. Nf3 Be7 7. cxd5 Nxd5";
    let held =
        format!("{panov} 8. Bd3 O-O 9. O-O Nc6 10. Re1 Bf6 11. Be4 h6 12. h3 Nxc3 13. bxc3 b6");
    let bits = presets_of(None, &held);
    assert!(has(bits, P::WhiteIqp));
    assert!(has(bits, P::SameSideCastling));
    assert!(!has(bits, P::OppositeSideCastling));
    assert!(!has(bits, P::WhiteNeverCastled) && !has(bits, P::BlackNeverCastled));
    // The IQP stands from 7. cxd5; bxc3 breaks it after eight positions, and the isolated pair
    // that follows reaches the end.
    let broken = format!("{panov} 8. Bd3 O-O 9. O-O Nc6 10. Re1 Nxc3 11. bxc3 b6");
    let bits = presets_of(None, &broken);
    assert!(!has(bits, P::WhiteIqp));
    assert!(has(bits, P::WhiteIsolatedPawnCouple));
}

#[test]
fn iqp_breaks_need_their_structure_and_the_pawn_push() {
    let vs_e6 = presets_of(Some(WHITE_IQP), "d5");
    assert_eq!(matching(vs_e6, &BREAKS), vec![P::WhiteIqpBreakVsE6]);
    let vs_c6 = presets_of(
        Some("r3k1n1/pp3ppp/2p5/8/3P4/8/PP3PPP/R3K1N1 w - - 0 1"),
        "d5",
    );
    assert_eq!(matching(vs_c6, &BREAKS), vec![P::WhiteIqpBreakVsC6]);
    let vs_e3 = presets_of(
        Some("r3k1n1/pp3ppp/8/3p4/8/4P3/PP3PPP/R3K1N1 b - - 0 1"),
        "d4",
    );
    assert_eq!(matching(vs_e3, &BREAKS), vec![P::BlackIqpBreakVsE3]);
    let vs_c3 = presets_of(
        Some("r3k1n1/pp3ppp/8/3p4/8/2P5/PP3PPP/R3K1N1 b - - 0 1"),
        "d4",
    );
    assert_eq!(matching(vs_c3, &BREAKS), vec![P::BlackIqpBreakVsC3]);
    // The structure without the push is no break.
    assert!(matching(presets_of(Some(WHITE_IQP), "Nf3"), &BREAKS).is_empty());
}

#[test]
fn iqp_break_witness_games_from_the_plan_review_match() {
    let white = "1. c4 d5 2. cxd5 Qxd5 3. e4 Qxe4+ 4. Be2 Qxg2 5. Bf3 Qg6 6. d4 c6 7. d5";
    assert_eq!(
        matching(presets_of(None, white), &BREAKS),
        vec![P::WhiteIqpBreakVsC6]
    );
    let black = "1. a3 c5 2. d4 cxd4 3. Qxd4 e5 4. Qxe5+ Be7 5. Qxg7 Bf6 6. Qg3 d5 7. c3 d4";
    assert_eq!(
        matching(presets_of(None, black), &BREAKS),
        vec![P::BlackIqpBreakVsC3]
    );
}

#[test]
fn each_endgame_fen_matches_its_presets() {
    let cases: [(&str, &[GamePatternPreset]); 8] = [
        ("4k3/pp6/8/8/8/8/6PP/4K3 w - - 0 1", &[P::PawnEnding]),
        (
            "r3k3/pp6/8/8/8/8/6PP/4K2R w - - 0 1",
            &[P::RookEnding, P::RookEndingBothWings],
        ),
        ("r3k3/6pp/8/8/8/8/6PP/4K2R w - - 0 1", &[P::RookEnding]),
        ("3qk3/6pp/8/8/8/8/6PP/3QK3 w - - 0 1", &[P::QueenEnding]),
        (
            "2b1k3/6pp/8/8/8/8/6PP/2B1K3 w - - 0 1",
            &[P::OppositeColouredBishops],
        ),
        (
            "4kb2/6pp/8/8/8/8/6PP/2B1K3 w - - 0 1",
            &[P::SameColouredBishops],
        ),
        (
            "4kb2/6pp/8/8/8/8/6PP/4K2R w - - 0 1",
            &[P::RookVsMinorPiece],
        ),
        ("4kb2/6pp/8/8/8/8/6PP/4K1N1 w - - 0 1", &[P::KnightVsBishop]),
    ];
    for (fen, expected) in cases {
        assert_eq!(
            matching(presets_of(Some(fen), ""), &ENDGAMES),
            expected.to_vec(),
            "{fen}"
        );
    }
    // Black's knight instead of a rook: rook against a minor piece from the other side.
    let mirrored = presets_of(Some("4k1n1/6pp/8/8/8/8/6PP/R3K3 w - - 0 1"), "");
    assert_eq!(matching(mirrored, &ENDGAMES), vec![P::RookVsMinorPiece]);
    // The opening position is no endgame.
    assert!(matching(presets_of(None, ""), &ENDGAMES).is_empty());
}

#[test]
fn game_events_are_read_from_the_moves_and_the_final_position() {
    let fools_mate = presets_of(None, "f3 e5 g4 Qh4#");
    assert!(has(fools_mate, P::Checkmate));
    assert!(!has(fools_mate, P::SmotheredMate) && !has(fools_mate, P::BackRankMate));
    assert!(!has(fools_mate, P::Stalemate) && !has(fools_mate, P::Promotion));

    let stalemate = presets_of(Some("7k/5K2/8/6Q1/8/8/8/8 w - - 0 1"), "Qg6");
    assert!(has(stalemate, P::Stalemate) && !has(stalemate, P::Checkmate));

    let knight = presets_of(Some("8/P6k/8/8/8/8/8/K7 w - - 0 1"), "a8=N");
    assert!(has(knight, P::Promotion) && has(knight, P::Underpromotion));
    let queen = presets_of(Some("8/P6k/8/8/8/8/8/K7 w - - 0 1"), "a8=Q");
    assert!(has(queen, P::Promotion) && !has(queen, P::Underpromotion));

    let smothered = presets_of(Some("6rk/6pp/8/6N1/8/8/8/K7 w - - 0 1"), "Nf7#");
    assert!(has(smothered, P::Checkmate) && has(smothered, P::SmotheredMate));
    assert!(!has(smothered, P::BackRankMate));

    let back_rank = presets_of(Some("6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1"), "Ra8#");
    assert!(has(back_rank, P::Checkmate) && has(back_rank, P::BackRankMate));
    assert!(!has(back_rank, P::SmotheredMate));
    // A check that is not mate claims neither.
    let check = presets_of(Some("6k1/5pp1/8/8/8/8/8/R5K1 w - - 0 1"), "Ra8+");
    assert!(!has(check, P::Checkmate) && !has(check, P::BackRankMate));
}

#[test]
fn castling_facts_follow_the_castling_moves() {
    let opposite = presets_of(
        None,
        "e4 e5 Nf3 Nc6 Bc4 Bc5 O-O d6 d3 Bg4 Nc3 Qd7 Be3 O-O-O",
    );
    assert!(has(opposite, P::OppositeSideCastling) && !has(opposite, P::SameSideCastling));
    assert!(!has(opposite, P::WhiteNeverCastled) && !has(opposite, P::BlackNeverCastled));

    let none = presets_of(None, "f3 e5 g4 Qh4#");
    assert!(has(none, P::WhiteNeverCastled) && has(none, P::BlackNeverCastled));
    assert!(!has(none, P::OppositeSideCastling) && !has(none, P::SameSideCastling));
}

#[test]
fn never_castled_needs_a_castling_right_at_the_start() {
    let fen = "r1bq1rk1/pp2ppbp/2np1np1/8/3NP3/2N1BP2/PPPQ2PP/2KR1B1R w - - 0 10";
    let bits = presets_of(Some(fen), "g4 Nxd4 Bxd4 Be6");
    assert!(!has(bits, P::WhiteNeverCastled) && !has(bits, P::BlackNeverCastled));
}

#[test]
fn chess960_castling_sides_come_from_king_and_rook_squares() {
    let fen = "rk5r/pppppppp/8/8/8/8/PPPPPPPP/RK5R w HAha - 0 1";
    let bits = presets_of(Some(fen), "O-O O-O-O");
    assert!(has(bits, P::OppositeSideCastling) && !has(bits, P::SameSideCastling));
}

#[test]
fn an_undecodable_game_matches_nothing() {
    let custom = GamePattern {
        min_plies: 1,
        ..structure(PawnConstraint::default(), PawnConstraint::default())
    }
    .compile()
    .unwrap();
    // A valid empty game matches the never-castled presets and an empty custom pattern.
    let valid = evaluate_game(None, &[], Some(&custom));
    assert!(valid.presets != 0 && valid.custom);
    let nothing = GameEvaluation::default();
    assert_eq!(
        evaluate_game(Some("not a fen"), &[], Some(&custom)),
        nothing
    );
    // A comment marker without its length is a truncated blob.
    assert_eq!(
        evaluate_game(None, &[COMMENT_MARKER], Some(&custom)),
        nothing
    );
    // The opening position has 20 legal moves; byte 200 decodes to none of them.
    let mut moves = encode(None, "e4 e5");
    moves.push(200);
    assert_eq!(evaluate_game(None, &moves, Some(&custom)), nothing);
}

#[test]
fn a_custom_pattern_uses_the_same_duration_rule() {
    let pattern = GamePattern {
        white_pawns: PawnConstraint {
            required: vec!["d4".into()],
            forbidden: vec![],
        },
        min_plies: 4,
        ..structure(PawnConstraint::default(), PawnConstraint::default())
    }
    .compile()
    .unwrap();
    let moves = encode(Some(WHITE_IQP), "Nf3 Nf6 d5 Ng8 Ng1");
    // Three positions with d4, then it moves on: four are needed.
    assert!(!evaluate_game(Some(WHITE_IQP), &moves, Some(&pattern)).custom);
    let moves = encode(Some(WHITE_IQP), "Nf3 Nf6 Ng1 Ng8 d5 Nf6");
    assert!(evaluate_game(Some(WHITE_IQP), &moves, Some(&pattern)).custom);
}

#[test]
fn custom_material_and_bishop_relation_are_checked() {
    let pattern = GamePattern {
        white: SideMaterial {
            rooks: Some(CountRange::exactly(1)),
            bishops: Some(CountRange { min: 0, max: 1 }),
            ..SideMaterial::default()
        },
        black: pieces_only(0, 0, 1, 0),
        bishops: None,
        ..ending(SideMaterial::default(), SideMaterial::default())
    }
    .compile()
    .unwrap();
    let fen = "4kb2/6pp/8/8/8/8/6PP/4K2R w - - 0 1";
    assert!(evaluate_game(Some(fen), &[], Some(&pattern)).custom);
    let two_rooks = "4kb2/6pp/8/8/8/8/6PP/R3K2R w - - 0 1";
    assert!(!evaluate_game(Some(two_rooks), &[], Some(&pattern)).custom);
}

#[test]
fn invalid_custom_patterns_are_refused() {
    let base = || GamePattern {
        min_plies: 2,
        ..structure(PawnConstraint::default(), PawnConstraint::default())
    };
    let refused = |pattern: GamePattern| {
        assert!(
            matches!(pattern.compile(), Err(Error::InvalidInput(_))),
            "{pattern:?} should be refused"
        );
    };
    refused(GamePattern {
        min_plies: 0,
        ..base()
    });
    refused(GamePattern {
        min_plies: MAX_PATTERN_PLIES + 1,
        ..base()
    });
    let pawns = |required: &[&str], forbidden: &[&str]| PawnConstraint {
        required: required.iter().map(|s| (*s).to_owned()).collect(),
        forbidden: forbidden.iter().map(|s| (*s).to_owned()).collect(),
    };
    refused(GamePattern {
        white_pawns: pawns(&["z9"], &[]),
        ..base()
    });
    refused(GamePattern {
        white_pawns: pawns(&["e4"], &["e4"]),
        ..base()
    });
    refused(GamePattern {
        black_pawns: pawns(&["e1"], &[]),
        ..base()
    });
    refused(GamePattern {
        white_pawns: pawns(&["e4"], &[]),
        black_pawns: pawns(&["e4"], &[]),
        ..base()
    });
    let many: Vec<String> = (0..65).map(|_| "e4".to_owned()).collect();
    refused(GamePattern {
        white_pawns: PawnConstraint {
            required: vec![],
            forbidden: many,
        },
        ..base()
    });
    refused(GamePattern {
        white: SideMaterial {
            rooks: Some(CountRange { min: 2, max: 1 }),
            ..SideMaterial::default()
        },
        ..base()
    });
    refused(GamePattern {
        black: SideMaterial {
            pawns: Some(CountRange::exactly(9)),
            ..SideMaterial::default()
        },
        ..base()
    });
    base().compile().expect("the base pattern is valid");
}

#[test]
fn stored_values_carry_the_catalogue_version() {
    let bits = P::WhiteIqp.bit() | P::Checkmate.bit();
    let stored = encode_stored_value(bits);
    assert!(stored > 0);
    assert_eq!(stored >> VERSION_SHIFT, PATTERN_CATALOGUE_VERSION);
    assert_eq!(current_stored_presets(Some(stored)), Some(bits));
    let other_version = (bits & PRESET_BITS) | ((PATTERN_CATALOGUE_VERSION + 1) << VERSION_SHIFT);
    assert_eq!(current_stored_presets(Some(other_version)), None);
    assert_eq!(
        current_stored_presets(Some(bits)),
        None,
        "a value without a version is stale"
    );
    assert_eq!(current_stored_presets(None), None);
    assert_eq!(
        current_stored_presets(Some(encode_stored_value(0))),
        Some(0)
    );
    assert_eq!(preset_mask(&[P::WhiteIqp, P::Checkmate]), bits);
}

#[test]
fn a_batch_ends_before_the_game_that_would_pass_its_byte_bound() {
    let sized = |sizes: &[i64]| {
        sizes
            .iter()
            .enumerate()
            .map(|(index, &size)| SizedGame {
                id: i32::try_from(index).unwrap(),
                size,
            })
            .collect::<Vec<_>>()
    };
    let half = FILL_BATCH_BYTES / 2;
    assert_eq!(within_batch_bytes(&sized(&[half, half, 1])).len(), 2);
    assert_eq!(within_batch_bytes(&sized(&[10, 20, 30])).len(), 3);
    // One game larger than the bound still makes a batch of its own.
    assert_eq!(
        within_batch_bytes(&sized(&[FILL_BATCH_BYTES * 3, 1])).len(),
        1
    );
    assert!(within_batch_bytes(&[]).is_empty());
}

#[test]
fn only_a_refused_mutation_counts_as_not_writable() {
    use crate::db::linked_collections::INDEX_DATABASE_REFUSAL;
    assert!(is_mutation_refusal(&Error::InvalidInput(
        "unknown, revoked, or expired path grant".into()
    )));
    assert!(is_mutation_refusal(&Error::Conflict(
        INDEX_DATABASE_REFUSAL.into()
    )));
    assert!(is_mutation_refusal(&Error::Diesel(Box::new(
        diesel::result::Error::DatabaseError(
            diesel::result::DatabaseErrorKind::Unknown,
            Box::new("attempt to write a readonly database".to_owned()),
        )
    ))));
    // A file swapped while it was opened, or any other failure, is an error.
    assert!(!is_mutation_refusal(&Error::Conflict(
        "workspace entry is unavailable because its object changed".into()
    )));
    assert!(!is_mutation_refusal(&Error::Io(Box::new(
        std::io::Error::other("disk gone")
    ))));
    assert!(!is_mutation_refusal(&Error::Diesel(Box::new(
        diesel::result::Error::DatabaseError(
            diesel::result::DatabaseErrorKind::Unknown,
            Box::new("database disk image is malformed".to_owned()),
        )
    ))));
}
