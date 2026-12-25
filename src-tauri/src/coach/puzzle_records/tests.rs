use super::*;
use crate::{
    chessriddle_training::{TrainingDrawDetail, TrainingDrawKind, TrainingExplanation},
    coach::{
        practice_sessions::{
            append_session, PracticeAttemptInput, PracticeSessionStart, PracticeSurface,
        },
        puzzle_notes::tests::notebook,
    },
    infra::path_authority::AppDataDir,
};

const START: &str = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

fn node(uci: &str, children: Vec<TrainingTreeNode>) -> TrainingTreeNode {
    TrainingTreeNode {
        r#move: uci.into(),
        children,
    }
}

fn verdict(feedback: TrainingFeedback, path: Option<Vec<i32>>) -> TrainingVerdict {
    TrainingVerdict {
        is_correct: false,
        too_short: false,
        rating_change: 0.0,
        player_rating: None,
        puzzle_rating: 1500.0,
        rated: false,
        rating_pending: false,
        feedback,
        correct_variation: Vec::new(),
        incorrect_move: None,
        correct_move: None,
        incorrect_move_path: path,
        evaluation: None,
        explanation: None,
    }
}

fn puzzle(feedback: TrainingFeedback, path: Option<Vec<i32>>) -> PracticePuzzle {
    PracticePuzzle {
        kind: TrainingPuzzleType::Positional,
        classified_as: Some(TrainingPuzzleType::Tactic),
        difficulty: None,
        player_rating_before: None,
        tree: node("e2e4", Vec::new()),
        verdict: verdict(feedback, path),
        pre_moves: None,
        announced: None,
        revealed: false,
        opening: None,
    }
}

#[test]
fn a_tree_is_numbered_from_its_position_with_side_lines() {
    let tree = node(
        "g1f3",
        vec![
            node("d7d5", vec![node("d2d4", vec![node("g8f6", vec![])])]),
            node("c7c5", vec![node("e2e4", vec![node("d7d6", vec![])])]),
            node("e7e6", vec![]),
        ],
    );
    assert_eq!(
        tree_text(START, &tree),
        "1.Nf3 d5 (1...c5 2.e4 d6) (1...e6) 2.d4 Nf6"
    );
    assert_eq!(tree_text(START, &node("", vec![])), "");
}

/// The largest tree a submission may hold: one solver move, ten replies to it, seven plies deep.
fn largest_tree(before: &Chess, ply: usize) -> Vec<TrainingTreeNode> {
    if ply > MAX_TRAINING_SUBMISSION_PLIES {
        return Vec::new();
    }
    before
        .legal_moves()
        .iter()
        .take(if ply % 2 == 1 { 1 } else { 10 })
        .map(|mv| {
            let mut after = before.clone();
            after.play_unchecked(mv);
            node(
                &UciMove::from_standard(mv).to_string(),
                largest_tree(&after, ply + 1),
            )
        })
        .collect()
}

#[test]
fn the_largest_tree_is_cut_and_says_so() {
    let tree = largest_tree(&position(START).unwrap(), 1).remove(0);
    assert!(canonical_tree(&tree, START, false).is_ok());
    let text = tree_text(START, &tree);
    assert!(
        text.ends_with("(the tree is longer and was cut here)"),
        "{text}"
    );
    assert!(!text.contains("()"), "{text}");
    assert!(text.len() < MAX_TREE_TEXT_BYTES + 200, "{}", text.len());
}

#[test]
fn each_failure_has_one_reason() {
    use PuzzleReason::*;
    let best = || TrainingFeedback::PlayerMoveNotBest { san: "e4".into() };
    for (feedback, path, reason) in [
        (TrainingFeedback::Misclassified, None, WrongType),
        (
            TrainingFeedback::OpponentDefenseWeak {
                sans: vec!["e5".into()],
            },
            Some(vec![0]),
            WeakDefence,
        ),
        (
            TrainingFeedback::OpponentResponseMissing,
            None,
            MissingReply,
        ),
        (TrainingFeedback::LineTooShort, None, LineTooShort),
        (TrainingFeedback::Draw { detail: None }, None, Draw),
        (TrainingFeedback::PlayerMated, None, OwnKingMated),
        (best(), Some(vec![-1]), WrongFirstMove),
        (best(), Some(vec![1, 0]), WrongLaterMove),
        (TrainingFeedback::Incorrect, Some(vec![0]), Other),
        (TrainingFeedback::Incorrect, None, Other),
    ] {
        let verdict = verdict(feedback, path);
        assert_eq!(PuzzleReason::of(false, &verdict), reason, "{verdict:?}");
        assert_eq!(PuzzleReason::of(true, &verdict), SolutionShown);
    }
}

#[test]
fn the_wrong_move_is_numbered_for_the_side_that_played_it() {
    let best = TrainingFeedback::PlayerMoveNotBest { san: "x".into() };
    let black = "4k3/8/8/8/8/8/8/4K2R b - - 0 20";
    let white = "4k3/8/8/8/8/8/8/4K2R w K - 0 20";
    for (fen, path, expected) in [
        (
            white,
            vec![-1],
            "20.X (half-move 1, White, played for the player)",
        ),
        (
            white,
            vec![0],
            "20...X (half-move 2, Black, played for the opponent)",
        ),
        (
            white,
            vec![0, 0],
            "21.X (half-move 3, White, played for the player)",
        ),
        (
            black,
            vec![-1],
            "20...X (half-move 1, Black, played for the player)",
        ),
        (
            black,
            vec![0],
            "21.X (half-move 2, White, played for the opponent)",
        ),
        (
            black,
            vec![2, 0],
            "21...X (half-move 3, Black, played for the player)",
        ),
    ] {
        let text = reason_text(fen, &puzzle(best.clone(), Some(path)), false, Some("X"));
        assert!(text.ends_with(&format!("wrong move {expected}")), "{text}");
    }
    let draw = TrainingFeedback::Draw {
        detail: Some(TrainingDrawDetail {
            kind: TrainingDrawKind::Stalemate,
            san: "Qf7".into(),
        }),
    };
    assert_eq!(
        reason_text(white, &puzzle(draw, None), false, None),
        "reason: line leads to a draw (Qf7)"
    );
}

#[test]
fn a_wrong_type_guess_is_named_and_counted() {
    let wrong = puzzle(TrainingFeedback::Misclassified, None);
    assert_eq!(
        facts_text(&wrong, START),
        "positional (player guessed tactical), puzzle rating 1500, unrated"
    );
    let totals = puzzle_totals(&[PuzzleRow {
        exercise: "tactics#1".into(),
        result: PracticeAttemptResult::Wrong,
        solution_shown: false,
        puzzle: wrong,
    }])
    .unwrap();
    assert_eq!(
        totals.text(),
        "Puzzles: 0 right at the first submission, 0 right after one that was too short; not \
         right: 1 only the puzzle type guessed wrong; average puzzle rating 1500; puzzle type \
         guessed wrong 1 of 1 times."
    );
}

fn evaluation_puzzle(guess: Option<f64>, actual: f64, uncapped: Option<f64>) -> PracticePuzzle {
    let (lower, upper) = crate::chessriddle_training::accepted_evaluations(actual);
    let mut puzzle = puzzle(TrainingFeedback::Incorrect, None);
    puzzle.kind = TrainingPuzzleType::Evaluation;
    puzzle.classified_as = None;
    puzzle.tree = node("", vec![]);
    puzzle.verdict.evaluation = Some(EvaluationVerdict {
        guess,
        actual,
        uncapped,
        lower,
        upper,
        depth: Some(26),
    });
    puzzle
}

#[test]
fn a_strategy_puzzle_is_named_by_its_task() {
    for (kind, task) in [
        (
            TrainingPuzzleType::Conversion,
            "conversion (one move that keeps a clearly better position clearly better)",
        ),
        (
            TrainingPuzzleType::Resistance,
            "resistance (the one move that resists most in a worse position)",
        ),
    ] {
        let mut puzzle = puzzle(TrainingFeedback::Incorrect, None);
        puzzle.kind = kind;
        puzzle.classified_as = None;
        assert!(valid_puzzle(&puzzle, START, false));
        assert!(facts_text(&puzzle, START).starts_with(task));
    }
}

#[test]
fn a_record_never_holds_the_explanation() {
    let mut puzzle = puzzle(TrainingFeedback::Incorrect, None);
    assert!(valid_puzzle(&puzzle, START, false));
    puzzle.verdict.explanation = Some(TrainingExplanation {
        text: "Why".into(),
        language: "en".into(),
        reference_move: None,
    });
    assert!(!valid_puzzle(&puzzle, START, false));
}

#[test]
fn an_estimate_is_told_beside_the_engine_with_its_direction() {
    let missed = evaluation_puzzle(Some(0.5), -1.2, None);
    assert!(valid_puzzle(&missed, START, false));
    assert_eq!(
        facts_text(&missed, START),
        "evaluation (estimate the engine's evaluation), puzzle rating 1500, unrated"
    );
    assert_eq!(
        evaluation_text(missed.verdict.evaluation.as_ref().unwrap()),
        "estimated +0.5, Stockfish at depth 26 -1.2 (pawns, + is better for White; accepted -1.9 \
         to -0.5)"
    );
    assert_eq!(
        reason_text(START, &missed, false, None),
        "reason: position estimated too good for White"
    );
    assert_eq!(
        reason_text(START, &evaluation_puzzle(Some(1.0), 3.0, None), false, None),
        "reason: position estimated too good for Black"
    );
    let capped = evaluation_puzzle(None, 5.0, Some(7.3));
    assert_eq!(
        evaluation_text(capped.verdict.evaluation.as_ref().unwrap()),
        "no estimate submitted, Stockfish at depth 26 +7.3, graded as +5.0, the end of the scale \
         (pawns, + is better for White; accepted +3.0 to +5.0)"
    );
    assert_eq!(
        reason_text(START, &capped, true, None),
        "reason: solution shown"
    );
}

#[test]
fn only_an_evaluation_puzzle_is_answered_with_a_number() {
    let valid = evaluation_puzzle(Some(0.5), 1.0, None);
    let changed = |change: &dyn Fn(&mut PracticePuzzle)| {
        let mut puzzle = valid.clone();
        change(&mut puzzle);
        puzzle
    };
    for refused in [
        changed(&|puzzle| puzzle.kind = TrainingPuzzleType::Tactic),
        changed(&|puzzle| puzzle.verdict.evaluation = None),
        changed(&|puzzle| puzzle.tree = node("e2e4", vec![])),
        changed(&|puzzle| puzzle.verdict.evaluation.as_mut().unwrap().guess = Some(0.55)),
        // Only a shown solution has no estimate.
        changed(&|puzzle| puzzle.verdict.evaluation.as_mut().unwrap().guess = None),
        changed(&|puzzle| puzzle.verdict.evaluation.as_mut().unwrap().upper = 5.1),
        changed(&|puzzle| puzzle.verdict.evaluation.as_mut().unwrap().actual = f64::NAN),
    ] {
        assert!(!valid_puzzle(&refused, START, false), "{refused:?}");
    }
    let shown = evaluation_puzzle(None, 1.0, None);
    assert!(valid_puzzle(&shown, START, true));
    assert!(!valid_puzzle(&valid, START, true));
    // Records from before evaluation puzzles and explanations have no such fields.
    let mut stored = serde_json::to_value(puzzle(TrainingFeedback::Incorrect, None)).unwrap();
    for field in ["evaluation", "explanation"] {
        let verdict = stored["verdict"].as_object_mut().unwrap();
        assert!(verdict.remove(field).is_some(), "{field}");
    }
    let read: PracticePuzzle = serde_json::from_value(stored).unwrap();
    assert_eq!(read.verdict.evaluation, None);
    assert_eq!(read.verdict.explanation, None);
}

#[test]
fn the_totals_say_in_which_direction_estimates_miss() {
    let row = |number: u32, puzzle, result, solution_shown| PuzzleRow {
        exercise: format!("tactics#{number}"),
        result,
        solution_shown,
        puzzle,
    };
    let totals = puzzle_totals(&[
        row(
            1,
            evaluation_puzzle(Some(2.0), 0.5, None),
            PracticeAttemptResult::Wrong,
            false,
        ),
        row(
            2,
            evaluation_puzzle(Some(0.8), 1.0, None),
            PracticeAttemptResult::Right,
            false,
        ),
        row(
            3,
            evaluation_puzzle(None, 5.0, None),
            PracticeAttemptResult::Wrong,
            true,
        ),
    ])
    .unwrap();
    assert_eq!(
        totals.text(),
        "Puzzles: 1 right at the first submission, 0 right after one that was too short; not \
         right: 1 solution shown, 1 position estimated too good for White; average puzzle rating \
         1500; 2 positions estimated, on average 0.85 pawns off, with a mean error of +0.65 (+ is \
         too good for White)."
    );
}

/// 1.e4 e5 2.Nf3 f6, the blunder, and the game's next move.
fn opening(selected_ply: Option<u16>) -> PracticeOpening {
    PracticeOpening {
        game: TrainingGame {
            moves: ["e4", "e5", "Nf3", "f6", "Bc4"].map(String::from).to_vec(),
            ply: 4,
        },
        selected_ply,
    }
}
const AFTER_NF3: &str = "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2";
const AFTER_F6: &str = "rnbqkbnr/pppp2pp/5p2/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 3";

fn opening_puzzle(selected: Option<u16>, tree: TrainingTreeNode) -> PracticePuzzle {
    PracticePuzzle {
        kind: TrainingPuzzleType::OpeningBlunder,
        classified_as: None,
        tree,
        opening: Some(opening(selected)),
        ..puzzle(
            TrainingFeedback::WrongPosition {
                actual: 2,
                selected: 2,
                move_number: 3,
                black: false,
                san: "Nxe5".into(),
            },
            None,
        )
    }
}

#[test]
fn a_wrongly_named_blunder_is_told_with_both_moves() {
    let wrong = opening_puzzle(Some(3), node("b8c6", vec![]));
    assert!(valid_puzzle(&wrong, AFTER_NF3, false));
    assert_eq!(
        facts_text(&wrong, AFTER_NF3),
        "opening blunder (find the mistake in an opening and refute it), opening 1.e4 e5 2.Nf3 \
         f6, puzzle rating 1500, unrated"
    );
    assert_eq!(
        reason_text(AFTER_NF3, &wrong, false, None),
        "reason: another move of the opening named as the blunder (named 2.Nf3, the blunder was \
         2...f6)"
    );
    // A move after the blunder extends the opening that is told.
    assert_eq!(opening(Some(5)).text(), "1.e4 e5 2.Nf3 f6 3.Bc4");
}

#[test]
fn an_opening_must_lead_to_the_attempts_position() {
    let right = node("f3e5", vec![]);
    assert!(valid_puzzle(
        &opening_puzzle(Some(4), right.clone()),
        AFTER_F6,
        false
    ));
    // The solution shown before any answer: the position after the blunder itself.
    assert!(valid_puzzle(
        &opening_puzzle(None, node("", vec![])),
        AFTER_F6,
        true
    ));
    assert!(!valid_puzzle(
        &opening_puzzle(Some(3), right.clone()),
        AFTER_F6,
        false
    ));
    for selected in [0, 6] {
        assert!(!valid_puzzle(
            &opening_puzzle(Some(selected), right.clone()),
            AFTER_F6,
            false
        ));
    }
    let mut illegal = opening_puzzle(Some(3), node("b8c6", vec![]));
    illegal.opening.as_mut().unwrap().game.moves[3] = "Kd4".into();
    assert!(!valid_puzzle(&illegal, AFTER_NF3, false));
    let mut bare = opening_puzzle(Some(4), right.clone());
    bare.opening = None;
    assert!(!valid_puzzle(&bare, AFTER_F6, false));
    let mut foreign = opening_puzzle(Some(4), right);
    foreign.kind = TrainingPuzzleType::Tactic;
    assert!(!valid_puzzle(&foreign, AFTER_F6, false));
}

#[test]
fn announced_moves_pieces_and_a_reveal_are_told() {
    let seen = |kind, pre_moves, revealed| {
        let puzzle = PracticePuzzle {
            kind,
            classified_as: None,
            pre_moves,
            revealed,
            ..puzzle(TrainingFeedback::Incorrect, None)
        };
        facts_text(&puzzle, "4k3/8/8/8/8/8/4q3/R3K2R w KQ - 0 1")
    };
    assert_eq!(
        seen(TrainingPuzzleType::PreMoves, Some(4), false),
        "pre-moves (moves announced, not shown on the board), 4 half-moves announced, puzzle \
         rating 1500, unrated"
    );
    assert_eq!(
        seen(TrainingPuzzleType::Pieceless, None, true),
        "pieceless (solved from a list of the pieces), 5 pieces, with the pieces shown on the \
         board, puzzle rating 1500, unrated"
    );
}

#[test]
fn a_record_from_before_the_visualization_types_still_loads() {
    let mut stored = serde_json::to_value(puzzle(TrainingFeedback::Misclassified, None)).unwrap();
    for field in ["preMoves", "revealed", "opening"] {
        assert!(stored.as_object_mut().unwrap().remove(field).is_some());
    }
    let read: PracticePuzzle = serde_json::from_value(stored).unwrap();
    assert_eq!(read, puzzle(TrainingFeedback::Misclassified, None));
}

async fn stored() -> (Arc<PracticeSessionStore>, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    (stored_in(dir.path()).await, dir)
}

/// A store under `root` whose session `s-1` holds puzzle 770261 twice: recorded, then without its
/// record.
pub(crate) async fn stored_in(root: &std::path::Path) -> Arc<PracticeSessionStore> {
    let store = PracticeSessionStore::for_test(AppDataDir::for_test(root));
    let attempt = |puzzle: Option<PracticePuzzle>| PracticeAttemptInput {
        exercise: "tactics#770261".into(),
        fen: START.into(),
        result: PracticeAttemptResult::Wrong,
        expected: None,
        moves: vec!["e4".into()],
        retries: 0,
        hint: false,
        solution_shown: false,
        response_ms: 1,
        at: 1_765_620_000_000.0,
        verdict: None,
        puzzle,
        round: None,
        line: None,
    };
    append_session(
        &store,
        PracticeSessionStart {
            id: "s-1".into(),
            surface: PracticeSurface::Chessriddle,
            subject: "ChessRiddle Training".into(),
        },
        vec![
            attempt(Some(puzzle(TrainingFeedback::Incorrect, None))),
            attempt(None),
        ],
    )
    .await
    .unwrap();
    store
}

fn text(value: &str) -> PersonalSegment {
    PersonalSegment::Text { text: value.into() }
}

#[tokio::test]
async fn a_mark_of_a_recorded_puzzle_becomes_its_link_and_any_other_is_dropped() {
    let (store, dir) = stored().await;
    let notebook = notebook(&dir);
    let cancel = CancellationToken::new();
    let answer = || {
        vec![text(
            "See #770261 [[puzzle:s-1:1]], not [[puzzle:s-1:2]] [[puzzle:gone:1]] [[puzzle:s-1:x]] \
             but [[Nf3]].",
        )]
    };
    assert_eq!(
        link_puzzles(answer(), Some(&store), &notebook, "t", &cancel).await,
        Ok(vec![
            text("See #770261 "),
            PersonalSegment::Puzzle {
                puzzle: PersonalPuzzleLink {
                    session: "s-1".into(),
                    attempt: 1,
                    puzzle_id: 770261,
                },
            },
            text(", not    but [[Nf3]]."),
        ])
    );
    // Without a store no mark stays in the prose.
    assert_eq!(
        link_puzzles(answer(), None, &notebook, "t", &cancel).await,
        Ok(vec![text("See #770261 , not    but [[Nf3]].")])
    );
    cancel.cancel();
    assert_eq!(
        link_puzzles(answer(), Some(&store), &notebook, "t", &cancel).await,
        Err(LinkingCancelled)
    );
}

#[tokio::test]
async fn an_answer_shows_a_bounded_number_of_puzzle_links() {
    let (store, dir) = stored().await;
    let notebook = notebook(&dir);
    let segments = link_puzzles(
        vec![text(
            &"[[puzzle:s-1:1]] ".repeat(MAX_ANSWER_PUZZLE_LINKS + 3),
        )],
        Some(&store),
        &notebook,
        "t",
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    let links = segments
        .iter()
        .filter(|segment| matches!(segment, PersonalSegment::Puzzle { .. }))
        .count();
    assert_eq!(links, MAX_ANSWER_PUZZLE_LINKS);
}

#[test]
fn an_attempt_of_the_account_gets_the_reason_its_code_stands_for() {
    use crate::{
        chessriddle_training::history::{AccountAttempt, AttemptPlace},
        coach::account_training::tests::attempt,
    };
    let failed = |code: Option<&str>, half_move| AccountAttempt {
        reject_code: code.map(Into::into),
        wrong_half_move: half_move,
        ..attempt(1, 1, 0, AttemptPlace::App)
    };
    for (code, half_move, label) in [
        (
            Some("misclassified"),
            None,
            "only the puzzle type guessed wrong",
        ),
        (
            Some("wrong_position"),
            None,
            "another move of the opening named as the blunder",
        ),
        (
            Some("opponent_defense_weak"),
            Some(2),
            "weak opponent defence",
        ),
        (
            Some("opponent_response_missing"),
            None,
            "an opponent reply missing",
        ),
        (Some("line_too_short"), None, "line too short"),
        (Some("draw"), Some(3), "line leads to a draw"),
        (Some("player_mated"), Some(2), "own king mated"),
        (
            Some("player_move_not_best"),
            Some(1),
            "own first move wrong",
        ),
        (Some("illegal_move"), Some(5), "own later move wrong"),
        (Some("a_later_code"), None, "other"),
        (None, None, "other"),
    ] {
        assert_eq!(
            PuzzleReason::of_account(&failed(code, half_move)).label(),
            label
        );
    }
    let shown = AccountAttempt {
        solution_shown: true,
        ..failed(Some("line_too_short"), None)
    };
    assert_eq!(PuzzleReason::of_account(&shown).label(), "solution shown");
}
