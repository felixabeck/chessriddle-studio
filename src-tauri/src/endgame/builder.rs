//! Developer-only data builders, run by hand as `#[ignore]` tests driven by environment variables
//! (the route `db::catalog_conversion::catalog_conversion` takes). Their outputs are committed
//! under `src-tauri/data/endgame/`; nothing here runs in the app or in CI.
//!
//! ```text
//! ENDGAME_SET_SOURCE=<dir of .rtbw/.rtbz> ENDGAME_SET_NAMES=max4|<a,b,...> ENDGAME_SET_OUT=<file> \
//!   cargo test --bins -- --ignored --exact endgame::builder::endgame_build_table_set
//! ENDGAME_POOL_OUT=<dir> [ENDGAME_POOL_TECHNIQUES=<ids>] [ENDGAME_POOL_REPORT=<dir>] \
//!   cargo test --release --bins -- --ignored --exact endgame::builder::endgame_build_pools
//! ```

use std::collections::HashSet;
use std::fmt::Write as _;
use std::time::Instant;

use shakmaty::fen::Fen;
use shakmaty::{EnPassantMode, Position, Square};

use super::catalogue::TableSource;
use super::catalogue::{
    canonical_trainee, position_from_squares, squares_of, stored_form, tests::REFERENCES,
    EndgameRole, EndgameTechnique, TECHNIQUES,
};
use super::grade::build::{
    score, AttackerSearch, MIN_ATTACKER_DISTANCE, NARROW_WEIGHT, TRAP_WEIGHT,
};
use super::grade::Search;
use super::pool::{self, level_cuts, level_of, POOL_CAP};
use super::service::{built_in_tables, tests::tables_with_rook_set};
use super::table_set;
use super::tables::{Tables, Value};

/// Large enough for the deepest attacker search (about 250 plies of recursion).
const BUILD_STACK_BYTES: usize = 512 * 1024 * 1024;
/// Positions printed per level for the hand check of each pool.
const SAMPLES_PER_LEVEL: usize = 12;
/// Other positions of the easiest level for each one whose pawn simply runs: a third are races.
const EASIEST_OTHERS_PER_RUNNER: usize = 2;

fn env(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|value| !value.is_empty())
}

#[test]
#[ignore = "developer data builder"]
fn endgame_build_table_set() {
    let source = env("ENDGAME_SET_SOURCE").expect("ENDGAME_SET_SOURCE");
    let names = env("ENDGAME_SET_NAMES").expect("ENDGAME_SET_NAMES");
    let out = env("ENDGAME_SET_OUT").expect("ENDGAME_SET_OUT");
    let mut files: Vec<String> = std::fs::read_dir(&source)
        .expect("source directory")
        .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
        .filter(|name| table_set::is_table_name(name))
        .collect();
    files.sort();
    let wanted: Vec<String> = if names == "max4" {
        files
            .into_iter()
            .filter(|name| {
                name.split('.')
                    .next()
                    .unwrap_or_default()
                    .chars()
                    .filter(char::is_ascii_uppercase)
                    .count()
                    <= 4
            })
            .collect()
    } else {
        names.split(',').map(str::to_owned).collect()
    };
    let tables: Vec<(String, Vec<u8>)> = wanted
        .iter()
        .map(|name| {
            let bytes = std::fs::read(format!("{source}/{name}"))
                .unwrap_or_else(|error| panic!("{name}: {error}"));
            (name.clone(), bytes)
        })
        .collect();
    let bytes = table_set::encode(tables);
    let index = table_set::parse(&bytes).expect("the built set validates");
    std::fs::write(&out, &bytes).expect("write set");
    println!(
        "{out}: {} tables, {} bytes",
        index.tables.len(),
        bytes.len()
    );
}

fn enumerate(technique: EndgameTechnique, squares: &mut Vec<Square>, out: &mut Vec<Vec<Square>>) {
    let family = technique.family();
    let pieces = family.pieces();
    if squares.len() == pieces.len() {
        if technique.admits(squares) && stored_form(family, squares) == *squares {
            out.push(squares.clone());
        }
        return;
    }
    let (_, role) = pieces[squares.len()];
    for square in Square::ALL {
        if squares.contains(&square) {
            continue;
        }
        if role == shakmaty::Role::Pawn {
            if matches!(
                square.rank(),
                shakmaty::Rank::First | shakmaty::Rank::Eighth
            ) {
                continue;
            }
            if square.file() > shakmaty::File::D {
                continue;
            }
        }
        squares.push(square);
        enumerate(technique, squares, out);
        squares.pop();
    }
}

#[derive(Default)]
struct Report {
    enumerated: usize,
    illegal_or_check: usize,
    wrong_result: usize,
    trivial: usize,
    running_pawn: usize,
    dropped_budget: usize,
    dropped_other: usize,
    graded: usize,
}

fn fen(technique: EndgameTechnique, squares: &[Square]) -> String {
    let position = position_from_squares(
        technique.family(),
        squares,
        canonical_trainee(technique.role()),
    )
    .expect("pool entries are legal");
    Fen::from_position(position, EnPassantMode::Legal).to_string()
}

fn build(technique: EndgameTechnique, tables: &Tables) -> (Vec<u8>, String) {
    let started = Instant::now();
    let family = technique.family();
    let attacker = technique.role() == EndgameRole::Attacker;
    let expected = if attacker { Value::Win } else { Value::Draw };
    let turn = canonical_trainee(technique.role());
    let mut report = Report::default();
    let mut candidates = Vec::new();
    enumerate(technique, &mut Vec::new(), &mut candidates);
    report.enumerated = candidates.len();

    let mut shared = Search::with_symmetry(tables, !family.has_pawn());
    // One attacker search for the whole build: its memo is what keeps the long families affordable.
    let mut search = AttackerSearch::new(&mut shared);
    let mut starts = Vec::new();
    for squares in candidates {
        let Some(position) = position_from_squares(family, &squares, turn) else {
            report.illegal_or_check += 1;
            continue;
        };
        if position.is_check() || position.is_game_over() {
            report.illegal_or_check += 1;
            continue;
        }
        if search.search.value(&position).expect("probe") != expected {
            report.wrong_result += 1;
            continue;
        }
        let distance = tables.distance_to_zeroing(&position).expect("probe");
        starts.push((distance, squares, position));
    }
    // Shortest first: each search then finds most of its tree already memoised.
    starts.sort_by(|left, right| left.0.cmp(&right.0).then_with(|| left.1.cmp(&right.1)));

    let references: HashSet<Vec<Square>> = REFERENCES
        .iter()
        .filter(|(reference, _)| *reference == technique)
        .map(|(_, fen)| {
            let position = super::tables::tests::position(fen);
            stored_form(
                family,
                &squares_of(family, position.board()).expect("reference material"),
            )
        })
        .collect();

    // (squares, score, whether the pawn wins by running)
    let mut graded: Vec<(Vec<Square>, u32, bool)> = Vec::new();
    let mut reference_notes = String::new();
    for (_, squares, position) in starts {
        let grade = if attacker {
            search.grade_attacker(&position)
        } else {
            search.search.grade_defender(&position)
        };
        let grade = match grade {
            Ok(grade) => grade,
            Err(super::grade::GradeError::Budget) => {
                report.dropped_budget += 1;
                continue;
            }
            Err(error) => {
                report.dropped_other += 1;
                let _ = writeln!(
                    reference_notes,
                    "  dropped {}: {error}",
                    fen(technique, &squares)
                );
                continue;
            }
        };
        let trivial = if attacker {
            grade.distance < MIN_ATTACKER_DISTANCE
        } else {
            grade.narrow == 0
                || match search.search.defender_can_secure_at_once(&position) {
                    Ok(secures) => secures,
                    Err(error) => {
                        report.dropped_other += 1;
                        let _ = writeln!(
                            reference_notes,
                            "  dropped {}: {error}",
                            fen(technique, &squares)
                        );
                        continue;
                    }
                }
        };
        let running = attacker && search.pawn_runs(&position).expect("probe");
        if references.contains(&squares) {
            let _ = writeln!(
                reference_notes,
                "  reference {}: narrow {} traps {} distance {} score {} trivial {trivial} running pawn {running}",
                fen(technique, &squares),
                grade.narrow,
                grade.traps,
                grade.distance,
                score(grade, attacker)
            );
        }
        if trivial {
            report.trivial += 1;
            continue;
        }
        report.graded += 1;
        report.running_pawn += usize::from(running);
        graded.push((squares, score(grade, attacker), running));
    }

    // A pawn that wins by running belongs to the easiest level (Felix, 2026-12-08); the level cuts
    // split the other positions.
    let scores: Vec<u32> = graded
        .iter()
        .filter(|(_, _, running)| !running)
        .map(|(_, score, _)| *score)
        .collect();
    let cuts = level_cuts(&scores);
    let levels = cuts.len() + 1;
    let mut random = pool::SplitMix64(
        0x00E7_D6A3_E000 + TECHNIQUES.iter().position(|t| *t == technique).unwrap_or(0) as u64,
    );
    let (runners, others): (Vec<_>, Vec<_>) = graded.iter().partition(|(_, _, running)| *running);
    let mut leveled: Vec<(Vec<Square>, u8)> = others
        .into_iter()
        .map(|(squares, score, _)| (squares.clone(), level_of(*score, &cuts)))
        .collect();
    // Most won positions with a pawn of one's own are races, so uncapped they would fill the easiest
    // level: they get one place for every `EASIEST_OTHERS_PER_RUNNER` other positions there (Felix,
    // 2026-12-26). Capped before the pool is sampled, so they take no room from the others.
    let easiest_others = leveled.iter().filter(|(_, level)| *level == 0).count();
    let runners = pool::draw_sample(
        runners
            .into_iter()
            .map(|(squares, _, _)| squares.clone())
            .collect(),
        easiest_others / EASIEST_OTHERS_PER_RUNNER,
        &mut random,
        |squares| references.contains(squares),
    );
    let runners_kept = runners.len();
    leveled.extend(runners.into_iter().map(|squares| (squares, 0)));
    let before: Vec<usize> = (0..levels)
        .map(|level| {
            leveled
                .iter()
                .filter(|(_, l)| usize::from(*l) == level)
                .count()
        })
        .collect();
    let sampled = pool::sample(leveled, levels, POOL_CAP, &mut random, |squares| {
        references.contains(squares)
    });
    let counts: Vec<u32> = sampled.iter().map(|entries| entries.len() as u32).collect();
    let flat: Vec<Vec<Square>> = sampled.iter().flatten().cloned().collect();
    let bytes = pool::encode(technique, &counts, &flat);

    let mut text = String::new();
    let _ = writeln!(
        text,
        "{} ({:?}, {:?})",
        technique.id(),
        family,
        technique.role()
    );
    let _ = writeln!(
        text,
        "  enumerated {} | illegal, in check or over {} | other result {} | trivial {} | running pawn {} ({runners_kept} kept, easiest level) | dropped (budget) {} | dropped (other) {} | graded {}",
        report.enumerated,
        report.illegal_or_check,
        report.wrong_result,
        report.trivial,
        report.running_pawn,
        report.dropped_budget,
        report.dropped_other,
        report.graded
    );
    let _ = writeln!(
        text,
        "  score cuts {cuts:?}; per level before sampling {before:?}; in pool {counts:?}"
    );
    if attacker {
        let decoded: Vec<String> = cuts
            .iter()
            .map(|cut| {
                format!(
                    "(narrow {}, traps {}, distance {})",
                    cut / NARROW_WEIGHT,
                    cut % NARROW_WEIGHT / TRAP_WEIGHT,
                    cut % TRAP_WEIGHT
                )
            })
            .collect();
        let _ = writeln!(text, "  cuts decoded: {}", decoded.join(" | "));
    }
    let _ = writeln!(
        text,
        "  memo entries {}; build time {:.1} s",
        search.memo_entries(),
        started.elapsed().as_secs_f64()
    );
    text.push_str(&reference_notes);
    for (level, entries) in sampled.iter().enumerate() {
        let _ = writeln!(text, "  level {level} sample:");
        let step = (entries.len() / SAMPLES_PER_LEVEL).max(1);
        for squares in entries.iter().step_by(step).take(SAMPLES_PER_LEVEL) {
            let score = graded
                .iter()
                .find(|(entry, _, _)| entry == squares)
                .map(|(_, score, _)| *score);
            let _ = writeln!(text, "    {} score {score:?}", fen(technique, squares));
        }
    }
    (bytes, text)
}

#[test]
#[ignore = "developer data builder"]
fn endgame_build_pools() {
    let out = env("ENDGAME_POOL_OUT").expect("ENDGAME_POOL_OUT");
    let report_dir = env("ENDGAME_POOL_REPORT");
    let selected: Vec<EndgameTechnique> = match env("ENDGAME_POOL_TECHNIQUES") {
        Some(ids) => ids
            .split(',')
            .map(|id| {
                *TECHNIQUES
                    .iter()
                    .find(|technique| technique.id() == id)
                    .unwrap_or_else(|| panic!("unknown technique {id}"))
            })
            .collect(),
        None => TECHNIQUES.to_vec(),
    };
    let handles: Vec<_> = selected
        .into_iter()
        .map(|technique| {
            let out = out.clone();
            let report_dir = report_dir.clone();
            std::thread::Builder::new()
                .stack_size(BUILD_STACK_BYTES)
                .spawn(move || {
                    // A downloaded family's pools need its set: `ENDGAME_ROOK_SET`.
                    let tables = match technique.family().table_source() {
                        TableSource::BuiltIn => built_in_tables().expect("built-in tables"),
                        TableSource::Download(_) => tables_with_rook_set(),
                    };
                    let (bytes, text) = build(technique, &tables);
                    std::fs::write(format!("{out}/{}.pool", technique.id()), bytes)
                        .expect("write pool");
                    if let Some(dir) = report_dir {
                        std::fs::write(format!("{dir}/{}.txt", technique.id()), &text)
                            .expect("write report");
                    }
                    print!("{text}");
                })
                .expect("builder thread")
        })
        .collect();
    for handle in handles {
        handle.join().expect("a pool build panicked");
    }
}
