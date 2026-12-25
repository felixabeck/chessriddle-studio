//! Endgame training: theoretical positions judged with Syzygy tablebases.
//!
//! Three exercise commands, pure functions of their arguments and of the installed tables (the
//! native side keeps no exercise state), and a fourth that issues the download destination of a
//! table set. Positions come from pools built in advance (`pool`), moves are judged against local
//! tables (`tables`, `service`), and the opponent's reply is chosen by `judge`.

#[cfg(test)]
mod builder;
pub mod catalogue;
pub mod grade;
pub mod judge;
pub mod pool;
pub mod select;
pub mod service;
pub mod table_set;
pub mod tables;

use serde::{Deserialize, Serialize};
use shakmaty::fen::Fen;
use shakmaty::uci::UciMove;
use shakmaty::{CastlingMode, Chess, Color, EnPassantMode, Move, Position};
use specta::Type;
use tauri::State;

use crate::error::Error;
use crate::infra::blocking::BLOCKING_GATEWAY;
use catalogue::TableSource;
use catalogue::{EndgameFamily, EndgameRole, EndgameTechnique};
use judge::{uci, JudgeError, Judgement};
pub use judge::{EndgameSecuredReason, EndgameThrownReason};
use pool::{embedded, Pool};
pub use select::{EndgamePoolEntry, EndgameSelection};
use service::{is_missing_table, probe_error, Readiness};
pub use service::{AppOwnedSetDirectory, EndgameTables};
use std::sync::Arc;

/// At most five pieces: the largest table the catalogue uses.
const MAX_PIECES: usize = 5;
/// A FEN in this module is never longer than this.
const MAX_FEN_CHARS: usize = 100;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum EndgameTablesState {
    Ready,
    // The family's set is a download and is not installed.
    Missing,
    // What is there cannot be read.
    Unavailable,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EndgameTechniqueEntry {
    pub technique: EndgameTechnique,
    pub role: EndgameRole,
    // Positions per level, easiest first.
    pub levels: Vec<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EndgameFamilyEntry {
    pub family: EndgameFamily,
    pub table_set: String,
    pub tables: EndgameTablesState,
    pub techniques: Vec<EndgameTechniqueEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EndgameCatalog {
    pub families: Vec<EndgameFamilyEntry>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum EndgameSide {
    White,
    Black,
}

impl From<Color> for EndgameSide {
    fn from(color: Color) -> Self {
        match color {
            Color::White => Self::White,
            Color::Black => Self::Black,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum EndgameExerciseAnswer {
    Exercise {
        fen: String,
        trainee: EndgameSide,
        technique: EndgameTechnique,
        level: u8,
        /// Its place in the technique's pool, for the next request's `recent`.
        index: u32,
    },
    // The family's table set is a download and is not installed: an expected state.
    TablesMissing {
        #[serde(rename = "tableSet")]
        table_set: String,
    },
}

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EndgameJudgeRequest {
    pub start_fen: String,
    pub role: EndgameRole,
    // The moves since the start in UCI, the last one the trainee's.
    pub moves: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum EndgameJudgement {
    // The last move gave the result away; play stops.
    Thrown {
        reason: EndgameThrownReason,
        /// A move from the position before the last move that is not itself thrown.
        #[serde(rename = "correctMove")]
        correct_move: Option<String>,
    },
    // The exercise is solved.
    Secured {
        reason: EndgameSecuredReason,
        reply: Option<String>,
    },
    Continue {
        reply: String,
    },
    // The family's table set is a download and is not installed.
    TablesMissing {
        #[serde(rename = "tableSet")]
        table_set: String,
    },
}

fn fen(position: &Chess) -> String {
    Fen::from_position(position.clone(), EnPassantMode::Legal).to_string()
}

fn tables_state(readiness: &Readiness) -> EndgameTablesState {
    match readiness {
        Readiness::Ready(_) => EndgameTablesState::Ready,
        Readiness::Missing(_) => EndgameTablesState::Missing,
        Readiness::Unavailable(_) => EndgameTablesState::Unavailable,
    }
}

fn table_set_id(family: EndgameFamily) -> &'static str {
    match family.table_source() {
        TableSource::BuiltIn => catalogue::BUILT_IN_SET,
        TableSource::Download(id) => id,
    }
}

/// The catalogue answers whatever state the tables are in, so one unusable family never hides
/// the others.
pub fn catalog(service: &EndgameTables) -> Result<EndgameCatalog, Error> {
    let mut families = Vec::new();
    // Failures are logged by the service where they happen.
    for family in catalogue::FAMILIES {
        let state = service.readiness(family);
        let mut techniques = Vec::new();
        for &technique in family.techniques() {
            let pool = Pool::decode(technique, embedded(technique))?;
            techniques.push(EndgameTechniqueEntry {
                technique,
                role: technique.role(),
                levels: pool.counts().to_vec(),
            });
        }
        families.push(EndgameFamilyEntry {
            family,
            table_set: table_set_id(family).to_owned(),
            tables: tables_state(&state),
            techniques,
        });
    }
    Ok(EndgameCatalog { families })
}

/// The tables an exercise command needs: `Ok(Err(set id))` when the family's set is not
/// installed, an error when what is there cannot be read.
fn ready_tables(
    service: &EndgameTables,
    family: EndgameFamily,
) -> Result<Result<Arc<tables::Tables>, &'static str>, Error> {
    match service.readiness(family) {
        Readiness::Ready(tables) => Ok(Ok(tables)),
        Readiness::Missing(id) => Ok(Err(id)),
        Readiness::Unavailable(reason) => Err(Error::EndgameTables(reason)),
    }
}

pub fn next_exercise(
    service: &EndgameTables,
    selection: EndgameSelection,
    recent: &[EndgamePoolEntry],
    random: &mut impl rand::Rng,
) -> Result<EndgameExerciseAnswer, Error> {
    // An impossible combination is invalid input whatever the tables' state.
    select::techniques(&selection)?;
    if let Err(id) = ready_tables(service, selection.family)? {
        return Ok(EndgameExerciseAnswer::TablesMissing {
            table_set: id.to_owned(),
        });
    }
    let exercise = select::pick(&selection, recent, random)?;
    Ok(EndgameExerciseAnswer::Exercise {
        fen: fen(&exercise.position),
        trainee: exercise.position.turn().into(),
        technique: exercise.entry.technique,
        level: exercise.level,
        index: exercise.entry.index,
    })
}

/// Parses and checks a start position: standard chess, legal, at most five pieces of one
/// catalogue family, no castling rights, the trainee to move on the side the role names.
fn start_position(fen: &str, role: EndgameRole) -> Result<(Chess, EndgameFamily), Error> {
    if fen.len() > MAX_FEN_CHARS {
        return Err(Error::InvalidInput("the start position is too long".into()));
    }
    let position: Chess = fen
        .parse::<Fen>()
        .map_err(|_| Error::InvalidInput("the start position is not a FEN".into()))?
        .into_position(CastlingMode::Standard)
        .map_err(|_| Error::InvalidInput("the start position is not legal".into()))?;
    if position.board().occupied().count() > MAX_PIECES {
        return Err(Error::InvalidInput(
            "the start position has too many pieces".into(),
        ));
    }
    if !catalogue::has_no_castling(&position) {
        return Err(Error::InvalidInput(
            "the start position has castling rights".into(),
        ));
    }
    let Some((family, attacker)) = EndgameFamily::of_board(position.board()) else {
        return Err(Error::InvalidInput(
            "the start position is not a catalogue endgame".into(),
        ));
    };
    let trainee = match role {
        EndgameRole::Attacker => attacker,
        EndgameRole::Defender => !attacker,
    };
    if position.turn() != trainee {
        return Err(Error::InvalidInput(
            "the trainee is not to move at the start".into(),
        ));
    }
    Ok((position, family))
}

fn parse_moves(start: &Chess, moves: &[String]) -> Result<Vec<Move>, Error> {
    if moves.len() > judge::MAX_JUDGED_PLIES {
        return Err(Error::InvalidInput("the move list is too long".into()));
    }
    let mut position = start.clone();
    let mut parsed = Vec::with_capacity(moves.len());
    for text in moves {
        let chess_move = text
            .parse::<UciMove>()
            .map_err(|_| Error::InvalidInput("a move is not UCI".into()))?
            .to_move(&position)
            .map_err(|_| Error::InvalidInput("a move is illegal".into()))?;
        position.play_unchecked(&chess_move);
        parsed.push(chess_move);
    }
    Ok(parsed)
}

pub fn judge_move(
    service: &EndgameTables,
    request: EndgameJudgeRequest,
) -> Result<EndgameJudgement, Error> {
    let (start, family) = start_position(&request.start_fen, request.role)?;
    let moves = parse_moves(&start, &request.moves)?;
    let tables = match ready_tables(service, family)? {
        Ok(tables) => tables,
        Err(id) => {
            return Ok(EndgameJudgement::TablesMissing {
                table_set: id.to_owned(),
            })
        }
    };
    let judgement = service
        .probing(
            tables,
            |tables| judge::judge(tables, &start, request.role, &moves),
            |error| matches!(error, JudgeError::Probe(error) if is_missing_table(error)),
        )
        .map_err(|error| match error {
            JudgeError::InvalidInput(message) => Error::InvalidInput(message),
            JudgeError::Probe(error) => probe_error(error),
            JudgeError::Tables(message) => {
                log::error!("endgame tables contradict themselves: {message}");
                Error::EndgameTables(message)
            }
        })?;
    Ok(match judgement {
        Judgement::Thrown {
            reason,
            correct_move,
        } => EndgameJudgement::Thrown {
            reason,
            correct_move: correct_move.as_ref().map(uci),
        },
        Judgement::Secured { reason, reply } => EndgameJudgement::Secured {
            reason,
            reply: reply.as_ref().map(uci),
        },
        Judgement::Continue { reply } => EndgameJudgement::Continue { reply: uci(&reply) },
    })
}

#[tauri::command]
#[specta::specta]
pub async fn endgame_catalog(
    service: State<'_, std::sync::Arc<EndgameTables>>,
) -> Result<EndgameCatalog, Error> {
    let service = service.inner().clone();
    BLOCKING_GATEWAY.spawn(move || catalog(&service)).await
}

/// `recent`: the positions shown last, oldest first, which are left out while others remain.
#[tauri::command]
#[specta::specta]
pub async fn endgame_next_exercise(
    service: State<'_, std::sync::Arc<EndgameTables>>,
    selection: EndgameSelection,
    recent: Vec<EndgamePoolEntry>,
) -> Result<EndgameExerciseAnswer, Error> {
    let service = service.inner().clone();
    BLOCKING_GATEWAY
        .spawn(move || next_exercise(&service, selection, &recent, &mut rand::thread_rng()))
        .await
}

#[tauri::command]
#[specta::specta]
pub async fn endgame_judge_move(
    service: State<'_, std::sync::Arc<EndgameTables>>,
    request: EndgameJudgeRequest,
) -> Result<EndgameJudgement, Error> {
    let service = service.inner().clone();
    BLOCKING_GATEWAY
        .spawn(move || judge_move(&service, request))
        .await
}

/// The destination of a table-set download: the app-owned `endgame-tables` directory, created
/// here, registered so that every download into it is the table-set class. Not a switchable
/// folder, so it waits for no folder migration.
#[tauri::command]
#[specta::specta]
pub async fn issue_endgame_table_download_destination(
    app: tauri::AppHandle,
    state: State<'_, crate::AppState>,
) -> Result<crate::infra::path_authority::PathRef, Error> {
    let authority = state.pgn_path_authority.clone();
    crate::infra::operations::run_accepted_blocking(
        &state.operations,
        "issue_endgame_table_download_destination",
        move || {
            let app_data = crate::infra::path_authority::AppDataDir::for_app(&app)?;
            let directory = crate::infra::path_authority::ensure_app_owned_default_dir(
                &app_data,
                crate::infra::path_authority::AppOwnedDefaultRoot::EndgameTables,
            )?;
            authority.with_paths_unasked(|authority| {
                authority.endgame_tables_download_destination(&directory)
            })?
        },
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use rand::{rngs::StdRng, SeedableRng};
    use select::EndgameColourChoice;

    #[test]
    fn the_catalogue_lists_every_family_with_its_state_and_levels() {
        let service = EndgameTables::default();
        let catalog = catalog(&service).unwrap();
        let ids: Vec<EndgameFamily> = catalog.families.iter().map(|entry| entry.family).collect();
        assert_eq!(ids, catalogue::FAMILIES.to_vec());
        for entry in &catalog.families {
            let (state, set) = match entry.family.table_source() {
                TableSource::BuiltIn => (EndgameTablesState::Ready, catalogue::BUILT_IN_SET),
                TableSource::Download(id) => (EndgameTablesState::Missing, id),
            };
            assert_eq!(entry.tables, state, "{:?}", entry.family);
            assert_eq!(entry.table_set, set, "{:?}", entry.family);
            for technique in &entry.techniques {
                assert!(!technique.levels.is_empty() && technique.levels.len() <= 3);
                assert!(technique.levels.iter().all(|&count| count > 0));
            }
        }
    }

    #[test]
    fn a_family_whose_set_is_not_installed_answers_tables_missing() {
        let service = EndgameTables::new(service::tests::MemoryDirectory::default());
        let answer = next_exercise(
            &service,
            EndgameSelection {
                family: EndgameFamily::RookPawnRook,
                role: EndgameRole::Defender,
                technique: None,
                level: None,
                colour: EndgameColourChoice::Random,
            },
            &[],
            &mut StdRng::seed_from_u64(2),
        )
        .unwrap();
        assert_eq!(
            answer,
            EndgameExerciseAnswer::TablesMissing {
                table_set: catalogue::ROOK_SET.into()
            }
        );
        let judged = judge_move(
            &service,
            EndgameJudgeRequest {
                start_fen: "3K4/3P2k1/8/8/8/8/r7/5R2 w - - 0 1".into(),
                role: EndgameRole::Attacker,
                moves: vec!["f1f2".into()],
            },
        )
        .unwrap();
        assert_eq!(
            judged,
            EndgameJudgement::TablesMissing {
                table_set: catalogue::ROOK_SET.into()
            }
        );
        // An impossible combination is still invalid input, installed or not.
        assert!(matches!(
            next_exercise(
                &service,
                EndgameSelection {
                    family: EndgameFamily::RookPawnRook,
                    role: EndgameRole::Attacker,
                    technique: Some(EndgameTechnique::Philidor),
                    level: None,
                    colour: EndgameColourChoice::White,
                },
                &[],
                &mut StdRng::seed_from_u64(2),
            ),
            Err(Error::InvalidInput(_))
        ));
    }

    #[test]
    fn a_refused_table_directory_makes_only_the_rook_family_unavailable() {
        let directory = service::tests::MemoryDirectory::default();
        *directory.refused.lock().unwrap() = true;
        let service = EndgameTables::new(directory);
        let catalog = catalog(&service).unwrap();
        for entry in &catalog.families {
            let expected = match entry.family.table_source() {
                TableSource::BuiltIn => EndgameTablesState::Ready,
                TableSource::Download(_) => EndgameTablesState::Unavailable,
            };
            assert_eq!(entry.tables, expected, "{:?}", entry.family);
        }
        let judged = judge_move(
            &service,
            EndgameJudgeRequest {
                start_fen: "3K4/3P2k1/8/8/8/8/r7/5R2 w - - 0 1".into(),
                role: EndgameRole::Attacker,
                moves: vec!["f1f2".into()],
            },
        );
        assert!(matches!(judged, Err(Error::EndgameTables(_))), "{judged:?}");
    }

    /// The built-in set without the bishop and knight tables.
    fn without_bishop_knight() -> EndgameTables {
        let full = service::built_in_set().unwrap();
        let kept: Vec<(String, Vec<u8>)> = full
            .table_names()
            .filter(|name| !name.starts_with("KBNvK."))
            .map(|name| (name.to_owned(), full.table_bytes(name).unwrap().to_vec()))
            .collect();
        let set = tables::LoadedSet::parse(
            "partial",
            tables::SetBytes::Owned(table_set::encode(kept).into()),
        )
        .unwrap();
        EndgameTables::with_tables(tables::Tables::new(vec![set]).unwrap())
    }

    #[test]
    fn a_family_without_its_tables_is_unavailable_and_the_others_stay_playable() {
        let service = without_bishop_knight();
        let catalog = catalog(&service).unwrap();
        for entry in &catalog.families {
            let expected = match (entry.family, entry.family.table_source()) {
                (EndgameFamily::BishopKnightMate, _) => EndgameTablesState::Unavailable,
                // No set directory at all: the download family is simply not installed.
                (_, TableSource::Download(_)) => EndgameTablesState::Missing,
                (_, TableSource::BuiltIn) => EndgameTablesState::Ready,
            };
            assert_eq!(entry.tables, expected, "{:?}", entry.family);
        }
        let mut random = StdRng::seed_from_u64(3);
        let selection = |family| EndgameSelection {
            family,
            role: EndgameRole::Attacker,
            technique: None,
            level: None,
            colour: EndgameColourChoice::White,
        };
        assert!(matches!(
            next_exercise(
                &service,
                selection(EndgameFamily::BishopKnightMate),
                &[],
                &mut random
            ),
            Err(Error::EndgameTables(_))
        ));
        assert!(next_exercise(
            &service,
            selection(EndgameFamily::KingPawnKing),
            &[],
            &mut random
        )
        .is_ok());
        let judged = judge_move(
            &service,
            EndgameJudgeRequest {
                start_fen: "8/8/8/4k3/8/8/8/KBN5 w - - 0 1".into(),
                role: EndgameRole::Attacker,
                moves: vec!["a1a2".into()],
            },
        );
        assert!(matches!(judged, Err(Error::EndgameTables(_))), "{judged:?}");
    }

    #[test]
    fn table_failures_reach_the_renderer_as_their_categories() {
        use crate::error::ErrorCategory;
        assert_eq!(
            Error::EndgameTables("x".into()).category(),
            ErrorCategory::MissingResource
        );
        let full = service::built_in_tables().unwrap();
        let castling = tables::tests::position("4k3/8/8/8/8/8/8/R3K3 w Q - 0 1");
        let crowded =
            tables::tests::position("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w - - 0 1");
        for (position, category) in [
            (castling, ErrorCategory::InvalidInput),
            (crowded, ErrorCategory::InvalidInput),
        ] {
            let error = full.value(&position, false).expect_err("not probed");
            assert_eq!(probe_error(error).category(), category);
        }
        let partial = without_bishop_knight().tables().unwrap();
        let missing = partial
            .value(
                &tables::tests::position("8/8/8/4k3/8/8/8/KBN5 w - - 0 1"),
                false,
            )
            .expect_err("missing table");
        assert!(matches!(
            missing,
            shakmaty_syzygy::SyzygyError::MissingTable { .. }
        ));
        assert_eq!(
            probe_error(missing).category(),
            ErrorCategory::MissingResource
        );
        let broken = tables::LoadedSet::parse(
            "broken",
            tables::SetBytes::Owned(
                table_set::encode(vec![(
                    "KPvK.rtbw".to_owned(),
                    table_set::tests::fake_table("KPvK.rtbw"),
                )])
                .into(),
            ),
        )
        .unwrap();
        let broken = tables::Tables::new(vec![broken]).unwrap();
        let failed = broken
            .value(
                &tables::tests::position("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"),
                true,
            )
            .expect_err("corrupt table");
        assert!(
            matches!(failed, shakmaty_syzygy::SyzygyError::ProbeFailed { .. }),
            "{failed:?}"
        );
        assert_eq!(
            probe_error(failed).category(),
            ErrorCategory::MissingResource
        );
    }

    #[test]
    fn a_next_exercise_is_a_legal_start_the_judge_accepts() {
        let service = EndgameTables::default();
        let mut random = StdRng::seed_from_u64(5);
        let answer = next_exercise(
            &service,
            EndgameSelection {
                family: EndgameFamily::KingPawnKing,
                role: EndgameRole::Attacker,
                technique: None,
                level: None,
                colour: EndgameColourChoice::Black,
            },
            &[],
            &mut random,
        )
        .unwrap();
        let EndgameExerciseAnswer::Exercise { fen, trainee, .. } = answer else {
            panic!("the built-in pawn family is installed");
        };
        assert_eq!(trainee, EndgameSide::Black);
        let (start, family) = start_position(&fen, EndgameRole::Attacker).unwrap();
        assert_eq!(family, EndgameFamily::KingPawnKing);
        let first = start.legal_moves()[0].clone();
        let judged = judge_move(
            &service,
            EndgameJudgeRequest {
                start_fen: fen,
                role: EndgameRole::Attacker,
                moves: vec![uci(&first)],
            },
        );
        assert!(judged.is_ok(), "{judged:?}");
    }

    #[test]
    fn start_positions_outside_the_catalogue_are_invalid_input() {
        for (fen, role) in [
            ("not a fen", EndgameRole::Attacker),
            ("4k3/8/8/8/8/8/4P3/4K3 b - - 0 1", EndgameRole::Attacker),
            ("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1", EndgameRole::Defender),
            ("r3k3/8/8/8/8/8/4P3/4K3 w q - 0 1", EndgameRole::Attacker),
            ("4k3/8/8/8/8/8/3PP3/4K3 w - - 0 1", EndgameRole::Attacker),
            (
                "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
                EndgameRole::Attacker,
            ),
        ] {
            assert!(
                matches!(start_position(fen, role), Err(Error::InvalidInput(_))),
                "{fen}"
            );
        }
        let long = "8".repeat(MAX_FEN_CHARS + 1);
        assert!(matches!(
            start_position(&long, EndgameRole::Attacker),
            Err(Error::InvalidInput(_))
        ));
    }

    #[test]
    fn a_move_that_is_not_uci_or_not_legal_is_invalid_input() {
        let start = tables::tests::position("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1");
        assert!(matches!(
            parse_moves(&start, &["zz".into()]),
            Err(Error::InvalidInput(_))
        ));
        assert!(matches!(
            parse_moves(&start, &["e2e5".into()]),
            Err(Error::InvalidInput(_))
        ));
        assert!(matches!(
            parse_moves(
                &start,
                &vec!["e1d2".to_owned(); judge::MAX_JUDGED_PLIES + 1]
            ),
            Err(Error::InvalidInput(_))
        ));
    }
}
