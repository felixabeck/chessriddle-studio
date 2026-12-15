//! The UCI side: options, positions, and answering `go`.

use crate::{
    game::{move_index, Game},
    net::{softmax, Net, Output},
};
use shakmaty::{uci::UciMove, CastlingMode, Move, Position as _};
use std::{
    io::{self, Write},
    ops::RangeInclusive,
};

const MULTI_PV: RangeInclusive<u16> = 1..=20;
/// The ratings offered. The network was trained on Lichess games, so they are Lichess ratings.
const RATING: RangeInclusive<u16> = 600..=2600;
const DEFAULT_RATING: u16 = 1500;
/// Percent. 100 plays moves as often as people do, 0 always plays the most common one.
const TEMPERATURE: RangeInclusive<u16> = 0..=200;
const DEFAULT_TEMPERATURE: u16 = 100;

/// Slope of Lichess's curve from centipawns to expected score.
const WIN_CHANCE_SLOPE: f32 = 0.003_682_08;
/// Keeps the centipawn value finite when the network is certain.
const CERTAIN: f32 = 0.998;

pub struct Engine<'a> {
    net: &'a Net,
    random: fastrand::Rng,
    game: Game,
    multi_pv: u16,
    rating: u16,
    temperature: u16,
    show_wdl: bool,
    chess960: bool,
    /// The answer held back until `stop`, after `go infinite`.
    pending: Option<String>,
}

/// Whether the caller should keep reading commands.
#[derive(PartialEq, Debug)]
pub enum Next {
    Continue,
    Quit,
}

struct Candidate {
    m: Move,
    probability: f32,
}

struct Evaluation {
    score: String,
    win_draw_loss: [f32; 3],
}

impl<'a> Engine<'a> {
    pub fn new(net: &'a Net, random: fastrand::Rng) -> Self {
        Self {
            net,
            random,
            game: Game::default(),
            multi_pv: *MULTI_PV.start(),
            rating: DEFAULT_RATING,
            temperature: DEFAULT_TEMPERATURE,
            show_wdl: false,
            chess960: false,
            pending: None,
        }
    }

    /// Carries out one command. Unknown and malformed ones are ignored, as UCI asks.
    pub fn command(&mut self, line: &str, out: &mut impl Write) -> io::Result<Next> {
        let line = line.trim();
        let (command, arguments) = line.split_once(char::is_whitespace).unwrap_or((line, ""));
        match command {
            "uci" => Self::introduce(out)?,
            "isready" => writeln!(out, "readyok")?,
            "ucinewgame" => self.game = Game::default(),
            "setoption" => self.set_option(arguments),
            "position" => {
                if let Some(game) = Game::parse(arguments) {
                    self.game = game;
                }
            }
            "go" => {
                self.pending = None;
                let answer = self.search(out)?;
                if arguments.split_whitespace().any(|word| word == "infinite") {
                    self.pending = Some(answer);
                } else {
                    writeln!(out, "bestmove {answer}")?;
                }
            }
            "stop" => {
                if let Some(answer) = self.pending.take() {
                    writeln!(out, "bestmove {answer}")?;
                }
            }
            "quit" => return Ok(Next::Quit),
            _ => {}
        }
        out.flush()?;
        Ok(Next::Continue)
    }

    fn introduce(out: &mut impl Write) -> io::Result<()> {
        writeln!(out, "id name Maia")?;
        writeln!(
            out,
            "id author CSSLab, University of Toronto (UCI port: ChessRiddle Studio)"
        )?;
        for (name, default, range) in [
            ("MultiPV", *MULTI_PV.start(), MULTI_PV),
            ("UCI_Elo", DEFAULT_RATING, RATING),
            ("Temperature", DEFAULT_TEMPERATURE, TEMPERATURE),
        ] {
            let (min, max) = range.into_inner();
            writeln!(
                out,
                "option name {name} type spin default {default} min {min} max {max}"
            )?;
        }
        writeln!(out, "option name UCI_ShowWDL type check default false")?;
        writeln!(out, "option name UCI_Chess960 type check default false")?;
        writeln!(out, "uciok")
    }

    fn set_option(&mut self, arguments: &str) {
        let Some((name, value)) = arguments
            .trim()
            .strip_prefix("name")
            .and_then(|rest| rest.split_once(" value "))
        else {
            return;
        };
        let value = value.trim();
        match name.trim().to_ascii_lowercase().as_str() {
            "multipv" => set_within(&mut self.multi_pv, value, MULTI_PV),
            "uci_elo" => set_within(&mut self.rating, value, RATING),
            "temperature" => set_within(&mut self.temperature, value, TEMPERATURE),
            "uci_showwdl" => self.show_wdl = value.eq_ignore_ascii_case("true"),
            "uci_chess960" => self.chess960 = value.eq_ignore_ascii_case("true"),
            _ => {}
        }
    }

    /// Writes the likeliest moves and returns the move to play.
    fn search(&mut self, out: &mut impl Write) -> io::Result<String> {
        let candidates = self.candidates();
        for (index, candidate) in candidates.iter().take(self.multi_pv.into()).enumerate() {
            let Evaluation {
                score,
                win_draw_loss: [win, draw, _],
            } = self.evaluation_after(&candidate.m);
            write!(out, "info depth 1 multipv {} score {score}", index + 1)?;
            if self.show_wdl {
                let win = (win * 1000.0).round() as u32;
                let draw = ((draw * 1000.0).round() as u32).min(1000 - win);
                write!(out, " wdl {win} {draw} {}", 1000 - win - draw)?;
            }
            // One evaluation for the position itself and one per line so far.
            writeln!(out, " nodes {} pv {}", index + 2, self.uci(&candidate.m))?;
        }
        Ok(match self.choose(&candidates) {
            Some(m) => self.uci(m),
            None => "(none)".into(),
        })
    }

    /// The legal moves by how likely a player of the chosen rating is to play them.
    fn candidates(&self) -> Vec<Candidate> {
        let legal = self.game.position().legal_moves();
        if legal.is_empty() {
            return Vec::new();
        }
        let turn = self.game.position().turn();
        let Output { moves: scores, .. } = self.evaluate(&self.game);
        let mut probabilities: Vec<f32> =
            legal.iter().map(|m| scores[move_index(turn, m)]).collect();
        softmax(&mut probabilities);
        let mut candidates: Vec<Candidate> = legal
            .into_iter()
            .zip(probabilities)
            .map(|(m, probability)| Candidate { m, probability })
            .collect();
        candidates.sort_by(|a, b| b.probability.total_cmp(&a.probability));
        candidates
    }

    fn choose<'c>(&mut self, candidates: &'c [Candidate]) -> Option<&'c Move> {
        let likeliest = candidates.first()?;
        if self.temperature == 0 {
            return Some(&likeliest.m);
        }
        let exponent = 100.0 / f32::from(self.temperature);
        // Relative to the likeliest move, so that a small temperature cannot round all to zero.
        let weights: Vec<f32> = candidates
            .iter()
            .map(|c| (c.probability / likeliest.probability).powf(exponent))
            .collect();
        let mut left = self.random.f32() * weights.iter().sum::<f32>();
        for (candidate, weight) in candidates.iter().zip(weights) {
            left -= weight;
            if left < 0.0 {
                return Some(&candidate.m);
            }
        }
        Some(&likeliest.m)
    }

    /// The position after `m`, judged for the side that plays it.
    fn evaluation_after(&self, m: &Move) -> Evaluation {
        let next = self.game.after(m);
        if next.position().is_checkmate() {
            return Evaluation {
                score: "mate 1".into(),
                win_draw_loss: [1.0, 0.0, 0.0],
            };
        }
        let [win, draw, loss] =
            if next.position().is_stalemate() || next.position().is_insufficient_material() {
                [0.0, 1.0, 0.0]
            } else {
                // The network speaks for the side to move, the opponent: their loss is our win.
                self.evaluate(&next).loss_draw_win
            };
        Evaluation {
            score: format!("cp {}", centipawns(win + draw / 2.0)),
            win_draw_loss: [win, draw, loss],
        }
    }

    fn evaluate(&self, game: &Game) -> Output {
        self.net.evaluate(&game.planes(), f32::from(self.rating))
    }

    fn uci(&self, m: &Move) -> String {
        let mode = if self.chess960 {
            CastlingMode::Chess960
        } else {
            CastlingMode::Standard
        };
        UciMove::from_move(m, mode).to_string()
    }
}

/// Stores a number pulled into its range, and leaves the option alone when it is none.
fn set_within(option: &mut u16, value: &str, range: RangeInclusive<u16>) {
    if let Ok(value) = value.parse::<u16>() {
        *option = value.clamp(*range.start(), *range.end());
    }
}

/// The evaluation at which Lichess expects this score, so that the value reads like any engine's.
fn centipawns(expected_score: f32) -> i32 {
    let expected = expected_score.clamp(1.0 - CERTAIN, CERTAIN);
    ((expected / (1.0 - expected)).ln() / WIN_CHANCE_SLOPE).round() as i32
}

#[cfg(test)]
mod tests;
