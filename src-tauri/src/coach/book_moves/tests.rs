use std::time::Duration;

use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

use super::*;
use crate::coach::{
    backend::Message,
    model_call::run_call_under_deadline,
    picture_position::tests::picture,
    turn::tests::{text, ScriptedBackend},
};

const START: &str = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
/// Black to move at move 12, both sides still able to castle short.
const MIDDLE: &str = "r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQK2R b KQkq - 0 12";
const BOX: PageBox = PageBox {
    x0: 200,
    y0: 300,
    x1: 600,
    y1: 700,
};

fn position(fen: &str) -> Chess {
    start_position(fen).expect("legal test position")
}

async fn read(backend: &ScriptedBackend, fen: &str) -> Result<BookMoves, CoachError> {
    let start = position(fen);
    run_call_under_deadline(
        backend,
        "m",
        None,
        reading_prompt(vec![picture()], BOX, &start),
        &CancellationToken::new(),
        Duration::from_secs(10),
        move |rounds, messages| {
            Box::pin(async move {
                finish(
                    ask_until_parsed(&rounds, messages, MAX_BOOK_MOVE_ROUNDS, |json| {
                        parse_reply(json, &start)
                    })
                    .await?,
                )
            })
        },
    )
    .await
}

fn moves(value: Value) -> String {
    json!({ "status": "moves", "moves": value }).to_string()
}

fn node(san: &str) -> BookMoveNode {
    BookMoveNode {
        san: san.into(),
        unclear: vec![],
        variations: vec![],
    }
}

fn replay(fen: &str, line: Value) -> Line {
    let read = read_line(&line).expect("model shape");
    Replay {
        budget: MAX_BOOK_MOVES,
    }
    .line(&read, &position(fen), 0)
}

#[tokio::test]
async fn the_main_line_and_its_variations_come_back_in_library_san() {
    let backend = ScriptedBackend::new(vec![text(&format!(
        "```json\n{}\n```",
        moves(json!([
            { "san": "e4", "variations": [[{ "san": "d4" }, { "san": "d5" }]] },
            { "san": "e5" },
            { "san": "Ng1-f3" },
            { "san": "Nc6" }
        ]))
    ))]);
    let read = read(&backend, START).await.unwrap();
    assert_eq!(read.fen, START);
    assert!(read.unclear_at_start.is_empty());
    let mut first = node("e4");
    first.variations = vec![vec![node("d4"), node("d5")]];
    assert_eq!(read.line[0], first);
    assert_eq!(
        read.line.iter().map(|n| n.san.as_str()).collect::<Vec<_>>(),
        ["e4", "e5", "Nf3", "Nc6"]
    );
    assert_eq!(backend.rounds(), 1);
    let first_round = backend.seen_round(0);
    assert_eq!(first_round.system, SYSTEM_PROMPT);
    assert_eq!(
        first_round.messages,
        vec![Message::UserWithImages {
            text: format!(
                "Read the book's moves after the diagram in the box x 200–600, y 300–700 of the \
                 first picture. Its position is {START}: 1. White to move."
            ),
            images: vec![picture()],
        }]
    );
}

#[test]
fn the_move_number_comes_from_the_fen_and_castling_from_its_rights() {
    let start = position(MIDDLE);
    let prompt = reading_prompt(vec![picture(), picture()], BOX, &start);
    assert!(prompt
        .user_text
        .ends_with(": 12... Black to move. The second picture is the next page."));
    assert_eq!(prompt.images.len(), 2);
    let line = replay(
        MIDDLE,
        json!([{ "san": "0-0" }, { "san": "13.O-O-O" }, { "san": "O-O" }]),
    );
    // "0-0" is Black's short castling. White's long castling is blocked by the bishop on c1: the
    // line ends there with the book's move marked as written.
    assert_eq!(
        line.nodes
            .iter()
            .map(|n| n.san.as_str())
            .collect::<Vec<_>>(),
        ["O-O"]
    );
    assert_eq!(line.nodes[0].unclear, ["13.O-O-O"]);
}

#[test]
fn a_move_that_cannot_be_played_ends_its_line_and_is_marked_on_the_move_before() {
    let line = replay(
        START,
        json!([{ "san": "e4" }, { "san": "e5" }, { "san": "Bb5x" }, { "san": "a6" }]),
    );
    assert_eq!(
        line.nodes
            .iter()
            .map(|n| n.san.as_str())
            .collect::<Vec<_>>(),
        ["e4", "e5"]
    );
    assert_eq!(line.nodes[1].unclear, ["Bb5x"]);
    // Long algebraic notation as books print it is read as the move between those squares.
    let line = replay(
        START,
        json!([{ "san": "e2-e4" }, { "san": "e7-e5" }, { "san": "Ng1-f3" }, { "san": "Bf8-c5" }, { "san": "Nf3xe5" }, { "san": "Ke8-e7" }]),
    );
    assert_eq!(
        line.nodes
            .iter()
            .map(|n| n.san.as_str())
            .collect::<Vec<_>>(),
        ["e4", "e5", "Nf3", "Bc5", "Nxe5", "Ke7"]
    );
    // A piece letter that does not match the piece on the square is no move.
    let line = replay(START, json!([{ "san": "Bg1-f3" }]));
    assert_eq!(line.unclear_before, ["Bg1-f3"]);
    // Move numbers, results and symbols are no moves and are passed over.
    let line = replay(
        START,
        json!([{ "san": "1." }, { "san": "e4!" }, { "san": "1-0" }]),
    );
    assert_eq!(line.nodes, vec![node("e4")]);
}

#[test]
fn a_playable_variation_carries_on_where_the_book_move_cannot_be_played() {
    let line = replay(
        START,
        json!([
            { "san": "e4" },
            { "san": "Qh4", "variations": [
                [{ "san": "Ke3" }],
                [{ "san": "c5" }, { "san": "Nf3" }],
                [{ "san": "e5" }]
            ] },
            { "san": "Nf3" }
        ]),
    );
    // Qh4 is no legal move for Black here; "Ke3" cannot start either. "c5 Nf3" carries on, "e5"
    // stays beside it, and both unplayable moves are marked.
    assert_eq!(
        line.nodes
            .iter()
            .map(|n| n.san.as_str())
            .collect::<Vec<_>>(),
        ["e4", "c5", "Nf3"]
    );
    assert_eq!(line.nodes[0].unclear, ["Qh4"]);
    assert_eq!(line.nodes[1].unclear, ["Ke3"]);
    assert_eq!(line.nodes[1].variations, vec![vec![node("e5")]]);
}

#[test]
fn a_variation_that_cannot_start_is_marked_on_its_move_and_the_others_are_kept() {
    let line = replay(
        START,
        json!([{ "san": "e4", "variations": [[{ "san": "Nf6" }], [{ "san": "d4" }]] }]),
    );
    let mut first = node("e4");
    first.unclear = vec!["Nf6".into()];
    first.variations = vec![vec![node("d4")]];
    assert_eq!(line.nodes, vec![first]);
}

#[test]
fn long_answers_are_cut_at_the_move_budget_and_the_variation_depth() {
    // 401 knight moves back and forth: 400 are kept and the line ends with the cut mark.
    let shuffle: Vec<Value> = ["Nf3", "Nf6", "Ng1", "Ng8"]
        .iter()
        .cycle()
        .take(MAX_BOOK_MOVES + 1)
        .map(|san| json!({ "san": san }))
        .collect();
    let line = replay(START, Value::Array(shuffle));
    assert_eq!(line.nodes.len(), MAX_BOOK_MOVES);
    assert_eq!(line.nodes.last().unwrap().unclear, [CUT_MARK]);

    // Variations nested nine deep: the ninth is cut and marked.
    let mut nested = json!([{ "san": "d4" }]);
    for _ in 0..MAX_VARIATION_DEPTH {
        nested = json!([{ "san": "d4", "variations": [nested] }]);
    }
    let line = replay(START, json!([{ "san": "e4", "variations": [nested] }]));
    let mut depth = 0;
    let mut current = &line.nodes[0];
    while let Some(next) = current.variations.first() {
        depth += 1;
        current = &next[0];
    }
    assert_eq!(depth, MAX_VARIATION_DEPTH);
    assert_eq!(current.unclear, [CUT_MARK]);
}

#[tokio::test]
async fn a_first_move_that_cannot_be_played_is_asked_again_with_the_move_number() {
    let backend = ScriptedBackend::new(vec![
        text(&moves(json!([{ "san": "12..." }, { "san": "e4" }]))),
        text(&moves(json!([{ "san": "Nxe4" }, { "san": "Nxe4" }]))),
    ]);
    let read = read(&backend, MIDDLE).await.unwrap();
    assert_eq!(read.line[0].san, "Nxe4");
    assert_eq!(backend.rounds(), 2);
    let Some(Message::User(retry)) = backend.seen_round(1).messages.last().cloned() else {
        panic!("a retry text");
    };
    assert!(retry.contains("its first move \"e4\" cannot be played"));
    assert!(retry.contains("12... Black to move"));
}

#[tokio::test]
async fn no_moves_and_three_refused_replies_are_unreadable_and_no_image_is_images_unsupported() {
    let backend = ScriptedBackend::new(vec![text("{\"status\": \"no_moves\"}")]);
    assert_eq!(
        read(&backend, START).await,
        Err(CoachError::BookMovesUnreadable)
    );
    let backend = ScriptedBackend::new(vec![text("{\"status\": \"no_image\"}")]);
    assert_eq!(
        read(&backend, START).await,
        Err(CoachError::ImagesUnsupported)
    );
    let backend = ScriptedBackend::new(vec![
        text("I see a lovely chess book."),
        text(&moves(json!({ "san": "e4" }))),
        text(&moves(json!([{ "san": "Ke2" }]))),
        text(&moves(json!([{ "san": "e4" }]))),
    ]);
    assert_eq!(
        read(&backend, START).await,
        Err(CoachError::BookMovesUnreadable)
    );
    assert_eq!(backend.rounds(), 3);
    assert_eq!(
        backend.seen_round(1).messages.last(),
        Some(&Message::User(RETRY_FORMAT.into()))
    );
}

#[test]
fn marks_keep_no_comment_delimiters_or_control_characters() {
    assert_eq!(mark_text(" N}x{e5\n "), "Nxe5");
    assert_eq!(mark_text("{}"), "?");
    assert_eq!(mark_text(&"a".repeat(40)).chars().count(), MAX_MARK_CHARS);
}

#[test]
fn the_input_is_checked_before_anything_is_sent() {
    let connection = "0f8b8f3e-6d34-4c1e-9d7a-1c3c7a3d9f00";
    let input = |value: Value| serde_json::from_value::<BookMovesInput>(value);
    let ok = json!({
        "connection": connection, "model": "m", "pages": [picture()],
        "diagram": { "x0": 200, "y0": 300, "x1": 600, "y1": 700 }, "fen": MIDDLE,
    });
    assert_eq!(
        input(ok.clone())
            .unwrap()
            .validate()
            .map(|start| position_fen(&start)),
        Ok(MIDDLE.into())
    );
    let mut unknown = ok.clone();
    unknown["extra"] = json!(1);
    assert!(input(unknown).is_err());
    for (field, bad) in [
        ("pages", json!([])),
        ("pages", json!([picture(), picture(), picture()])),
        ("pages", json!(["data:image/png;base64,iVBORw0KGgo="])),
        (
            "diagram",
            json!({ "x0": 600, "y0": 300, "x1": 200, "y1": 700 }),
        ),
        ("fen", json!("8/8/8/8/8/8/8/4K3 w - - 0 1")),
        ("fen", json!("not a fen")),
        ("model", json!("m\nx")),
    ] {
        let mut value = ok.clone();
        value[field] = bad;
        let parsed = input(value).expect("known fields");
        assert_eq!(
            parsed.validate().err(),
            Some(CoachError::InvalidInput),
            "{field}"
        );
    }
}

#[test]
fn the_answer_crosses_in_camel_case() {
    let moves = BookMoves {
        fen: START.into(),
        unclear_at_start: vec!["Qh5".into()],
        line: vec![node("e4")],
    };
    assert_eq!(
        serde_json::to_value(moves).unwrap(),
        json!({
            "fen": START,
            "unclearAtStart": ["Qh5"],
            "line": [{ "san": "e4", "unclear": [], "variations": [] }],
        })
    );
    assert_eq!(
        serde_json::to_value(CoachError::BookMovesUnreadable).unwrap(),
        json!("bookMovesUnreadable")
    );
}
