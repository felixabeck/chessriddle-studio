use super::*;
use serde::Deserialize;
use std::{collections::BTreeMap, sync::OnceLock};

/// Largest accepted difference to a probability of the original network. The weights are stored
/// as 16-bit floats, which alone moves probabilities by up to about 0.0002.
const TOLERANCE: f32 = 0.001;

fn net() -> &'static Net {
    static NET: OnceLock<Net> = OnceLock::new();
    NET.get_or_init(|| crate::load().unwrap())
}

fn engine() -> Engine<'static> {
    Engine::new(net(), fastrand::Rng::with_seed(1))
}

fn engine_at(position: &str) -> Engine<'static> {
    let mut engine = engine();
    run(&mut engine, &[&format!("position {position}")]);
    engine
}

fn run(engine: &mut Engine, commands: &[&str]) -> Vec<String> {
    let mut out = Vec::new();
    for command in commands {
        assert_eq!(engine.command(command, &mut out).unwrap(), Next::Continue);
    }
    String::from_utf8(out)
        .unwrap()
        .lines()
        .map(str::to_owned)
        .collect()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Golden {
    position: String,
    rating: u16,
    moves: BTreeMap<String, f32>,
    loss_draw_win: [f32; 3],
}

#[test]
fn agrees_with_the_original_network() {
    let golden: Vec<Golden> =
        serde_json::from_str(include_str!("../../tests/golden.json")).unwrap();
    assert!(golden.len() > 10);
    let mut largest = 0.0f32;
    for case in golden {
        let mut engine = engine();
        run(
            &mut engine,
            &[
                &format!("setoption name UCI_Elo value {}", case.rating),
                &format!("position {}", case.position),
            ],
        );
        let candidates = engine.candidates();
        let (likeliest, _) = case.moves.iter().max_by(|a, b| a.1.total_cmp(b.1)).unwrap();
        assert_eq!(&engine.uci(&candidates[0].m), likeliest);
        let found: BTreeMap<String, f32> = candidates
            .iter()
            .map(|c| (engine.uci(&c.m), c.probability))
            .collect();
        assert!(found.keys().eq(case.moves.keys()), "{}", case.position);
        for (uci, expected) in &case.moves {
            let difference = (found[uci] - expected).abs();
            assert!(
                difference < TOLERANCE,
                "{} {uci}: {} instead of {expected}",
                case.position,
                found[uci]
            );
            largest = largest.max(difference);
        }
        let value = engine.evaluate(&engine.game).loss_draw_win;
        for (found, expected) in value.iter().zip(case.loss_draw_win) {
            assert!((found - expected).abs() < TOLERANCE, "{}", case.position);
        }
    }
    println!("largest move probability difference {largest}");
}

#[test]
fn introduces_itself_with_a_rating_and_no_strength_switch() {
    let lines = run(&mut engine(), &["uci"]);
    assert_eq!(lines[0], "id name Maia");
    assert_eq!(lines.last().unwrap(), "uciok");
    assert!(
        lines.contains(&"option name UCI_Elo type spin default 1500 min 600 max 2600".to_string())
    );
    assert!(lines.contains(&"option name MultiPV type spin default 1 min 1 max 20".to_string()));
    assert!(!lines.iter().any(|line| line.contains("UCI_LimitStrength")));
}

#[test]
fn writes_one_line_per_asked_move_and_never_more_than_are_legal() {
    let mut engine = engine();
    let lines = run(
        &mut engine,
        &[
            "setoption name MultiPV value 3",
            "position startpos",
            "go movetime 3000",
        ],
    );
    assert_eq!(lines.len(), 4);
    for (index, line) in lines[..3].iter().enumerate() {
        assert!(line.starts_with(&format!("info depth 1 multipv {} score cp ", index + 1)));
        assert!(!line.contains("wdl"));
    }
    assert!(lines[3].starts_with("bestmove "));

    // White's king has a single legal move.
    let lines = run(
        &mut engine,
        &["position fen 8/8/8/8/8/1k6/7r/K7 w - - 0 1", "go nodes 1"],
    );
    assert_eq!(lines.len(), 2);
    assert_eq!(lines[1], "bestmove a1b1");
}

#[test]
fn reports_mate_and_the_chances_when_asked() {
    let lines = run(
        &mut engine(),
        &[
            "setoption name UCI_ShowWDL value true",
            "setoption name Temperature value 0",
            "position fen 6k1/5ppp/8/8/8/8/8/K3R3 w - - 0 1",
            "go depth 5",
        ],
    );
    assert!(
        lines[0].contains("score mate 1 wdl 1000 0 0 "),
        "{}",
        lines[0]
    );
    assert_eq!(lines[1], "bestmove e1e8");
}

#[test]
fn a_move_that_draws_scores_nothing() {
    // Taking the last rook leaves two kings, and the king has no other move.
    let lines = run(
        &mut engine(),
        &[
            "setoption name UCI_ShowWDL value true",
            "position fen 7k/8/8/8/8/8/1r6/K7 w - - 0 1",
            "go",
        ],
    );
    assert!(
        lines[0].contains("score cp 0 wdl 0 1000 0 "),
        "{}",
        lines[0]
    );

    // Qf7 stalemates.
    let engine = engine_at("fen 7k/8/6K1/8/8/8/8/5Q2 w - - 0 1");
    let m = engine
        .candidates()
        .into_iter()
        .find(|c| engine.uci(&c.m) == "f1f7")
        .unwrap()
        .m;
    assert_eq!(engine.evaluation_after(&m).score, "cp 0");
}

#[test]
fn the_chances_add_up_and_follow_the_network() {
    let mut engine = engine_at("startpos moves e2e4");
    let lines = run(
        &mut engine,
        &[
            "setoption name UCI_ShowWDL value true",
            "setoption name MultiPV value 20",
            "go",
        ],
    );
    for line in &lines[..20] {
        let words: Vec<&str> = line.split(' ').collect();
        let start = words.iter().position(|word| *word == "wdl").unwrap() + 1;
        let chances: Vec<u32> = words[start..start + 3]
            .iter()
            .map(|word| word.parse().unwrap())
            .collect();
        assert_eq!(chances.iter().sum::<u32>(), 1000, "{line}");
        assert!(chances.iter().all(|chance| *chance > 0), "{line}");
    }
}

#[test]
fn a_new_game_starts_over_and_an_unreadable_position_changes_nothing() {
    let mut engine = engine_at("startpos moves e2e4 e7e5");
    run(&mut engine, &["position fen not a position", "position"]);
    assert_eq!(engine.game.position().fullmoves().get(), 2);
    run(&mut engine, &["ucinewgame"]);
    assert_eq!(engine.game.position(), &shakmaty::Chess::default());
}

#[test]
fn scores_are_the_movers() {
    for (fen, sign) in [
        ("k7/8/8/8/8/8/PPPPPPPP/RNBQKBNR w KQ - 0 1", 1),
        ("k7/8/8/8/8/8/PPPPPPPP/RNBQKBNR b KQ - 0 1", -1),
    ] {
        let lines = run(&mut engine(), &[&format!("position fen {fen}"), "go"]);
        let score: i32 = lines[0]
            .split_once("cp ")
            .and_then(|(_, rest)| rest.split(' ').next())
            .unwrap()
            .parse()
            .unwrap();
        assert!(score * sign > 300, "{}", lines[0]);
    }
}

#[test]
fn a_finished_game_has_no_move() {
    for fen in [
        "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1",
        "R5k1/5ppp/8/8/8/8/8/K7 b - - 0 1",
    ] {
        let lines = run(&mut engine(), &[&format!("position fen {fen}"), "go"]);
        assert_eq!(lines, ["bestmove (none)"]);
    }
}

#[test]
fn an_endless_search_answers_on_stop_and_only_once() {
    let mut engine = engine();
    assert_eq!(
        run(&mut engine, &["position startpos", "go infinite"]).len(),
        1
    );
    assert_eq!(run(&mut engine, &["isready"]), ["readyok"]);
    assert!(run(&mut engine, &["stop"])[0].starts_with("bestmove "));
    assert!(run(&mut engine, &["stop"]).is_empty());

    run(&mut engine, &["go infinite"]);
    assert_eq!(run(&mut engine, &["go"]).len(), 2);
    assert!(run(&mut engine, &["stop"]).is_empty());

    let mated = "position fen R5k1/5ppp/8/8/8/8/8/K7 b - - 0 1";
    assert!(run(&mut engine, &[mated, "go infinite"]).is_empty());
    assert_eq!(run(&mut engine, &["stop"]), ["bestmove (none)"]);
}

#[test]
fn ignores_what_it_does_not_understand() {
    let mut engine = engine();
    let lines = run(
        &mut engine,
        &[
            "",
            "nonsense",
            "position",
            "position fen not a position",
            "setoption",
            "setoption name UCI_Elo value high",
            "setoption name Hash value 16",
            "isready",
        ],
    );
    assert_eq!(lines, ["readyok"]);
    assert_eq!(engine.rating, DEFAULT_RATING);
    run(&mut engine, &["setoption name UCI_Elo value 9000"]);
    assert_eq!(engine.rating, 2600);
    let mut out = Vec::new();
    assert_eq!(engine.command("quit", &mut out).unwrap(), Next::Quit);
}

#[test]
fn castling_is_written_the_way_the_program_asked_for() {
    let mut engine = engine();
    run(
        &mut engine,
        &["position fen r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1"],
    );
    let moves = |engine: &Engine| -> Vec<String> {
        engine
            .candidates()
            .iter()
            .map(|c| engine.uci(&c.m))
            .collect()
    };
    assert!(moves(&engine).contains(&"e1g1".to_string()));
    run(&mut engine, &["setoption name UCI_Chess960 value true"]);
    assert!(moves(&engine).contains(&"e1h1".to_string()));

    // A Chess960 set-up, after White has castled.
    let set_up = "position fen 1r1k3r/8/8/8/8/8/8/1R1K3R w HBhb - 0 1 moves d1h1";
    run(&mut engine, &[set_up]);
    assert!(moves(&engine).contains(&"d8b8".to_string()));
}

#[test]
fn plays_moves_as_often_as_people_do() {
    let mut engine = engine();
    let candidates = engine.candidates();
    let mut count = |temperature: u16| {
        engine.temperature = temperature;
        (0..2000)
            .filter(|_| engine.choose(&candidates) == Some(&candidates[0].m))
            .count() as f32
            / 2000.0
    };
    assert!((count(100) - candidates[0].probability).abs() < 0.04);
    assert!(count(50) > count(100));
    assert_eq!(count(0), 1.0);
    assert_eq!(count(1), 1.0);
}

#[test]
fn the_rating_changes_the_moves() {
    let mut engine = engine();
    let mut likeliest = |rating: &str| {
        let option = format!("setoption name UCI_Elo value {rating}");
        run(
            &mut engine,
            &[&option, "position startpos moves e2e4 e7e5 d1h5"],
        );
        engine.candidates()[0].probability
    };
    assert_ne!(likeliest("600"), likeliest("2600"));
}

#[test]
fn centipawns_follow_the_expected_score() {
    assert_eq!(centipawns(0.5), 0);
    assert!((centipawns(0.591) - 100).abs() <= 1);
    assert_eq!(centipawns(1.0), -centipawns(0.0));
}
