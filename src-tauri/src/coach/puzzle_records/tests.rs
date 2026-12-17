use super::*;
use crate::{
    chessriddle_training::{TrainingDrawDetail, TrainingDrawKind},
    coach::practice_sessions::{
        append_session, PracticeAttemptInput, PracticeSessionStart, PracticeSurface,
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
        facts_text(&wrong),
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
    let (store, _dir) = stored().await;
    let cancel = CancellationToken::new();
    let answer = || {
        vec![text(
            "See #770261 [[puzzle:s-1:1]], not [[puzzle:s-1:2]] [[puzzle:gone:1]] [[puzzle:s-1:x]] \
             but [[Nf3]].",
        )]
    };
    assert_eq!(
        link_puzzles(answer(), Some(&store), "t", &cancel).await,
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
        link_puzzles(answer(), None, "t", &cancel).await,
        Ok(vec![text("See #770261 , not    but [[Nf3]].")])
    );
    cancel.cancel();
    assert_eq!(
        link_puzzles(answer(), Some(&store), "t", &cancel).await,
        Err(LinkingCancelled)
    );
}

#[tokio::test]
async fn an_answer_shows_a_bounded_number_of_puzzle_links() {
    let (store, _dir) = stored().await;
    let segments = link_puzzles(
        vec![text(
            &"[[puzzle:s-1:1]] ".repeat(MAX_ANSWER_PUZZLE_LINKS + 3),
        )],
        Some(&store),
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
