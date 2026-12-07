//! Picking an exercise from the pools: uniform over the matching entries, mirrored left to right
//! at random, and colour-flipped when the canonical trainee colour is not the requested one.

use rand::Rng;
use serde::Deserialize;
use shakmaty::{CastlingMode, Chess, Color, EnPassantMode, FromSetup, Position, Setup};
use specta::Type;

use super::catalogue::{EndgameFamily, EndgameRole, EndgameTechnique};
use super::pool::{embedded, Pool};
use crate::error::Error;

/// The colour the user asked to play.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum EndgameColourChoice {
    White,
    Black,
    Random,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EndgameSelection {
    pub family: EndgameFamily,
    pub role: EndgameRole,
    pub technique: Option<EndgameTechnique>,
    pub level: Option<u8>,
    pub colour: EndgameColourChoice,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Exercise {
    pub position: Chess,
    pub technique: EndgameTechnique,
    pub level: u8,
}

/// The techniques a selection draws from, or an invalid-input error for a combination the
/// catalogue does not offer.
pub fn techniques(selection: &EndgameSelection) -> Result<Vec<EndgameTechnique>, Error> {
    let offered: Vec<EndgameTechnique> = selection
        .family
        .techniques()
        .iter()
        .copied()
        .filter(|technique| technique.role() == selection.role)
        .collect();
    if offered.is_empty() {
        return Err(Error::InvalidInput(
            "this endgame family has no technique for that role".into(),
        ));
    }
    match selection.technique {
        None => Ok(offered),
        Some(technique) if offered.contains(&technique) => Ok(vec![technique]),
        Some(_) => Err(Error::InvalidInput(
            "the technique belongs to another family or role".into(),
        )),
    }
}

/// Flips a position so the other colour is to move with the same play: ranks reversed,
/// colours swapped.
pub fn flip_colours(position: &Chess) -> Chess {
    transform(position, |setup| {
        setup.board.mirror();
        setup.turn = !setup.turn;
    })
}

/// Mirrors a position left to right.
pub fn mirror_files(position: &Chess) -> Chess {
    transform(position, |setup| setup.board.flip_horizontal())
}

fn transform(position: &Chess, change: impl FnOnce(&mut Setup)) -> Chess {
    let mut setup = position.clone().into_setup(EnPassantMode::Legal);
    change(&mut setup);
    // Every catalogue position has no castling rights and no en-passant square, and both
    // symmetries map a legal position of that kind to a legal position.
    Chess::from_setup(setup, CastlingMode::Standard).unwrap_or_else(|_| position.clone())
}

pub fn pick(selection: &EndgameSelection, random: &mut impl Rng) -> Result<Exercise, Error> {
    let techniques = techniques(selection)?;
    let pools = techniques
        .iter()
        .map(|&technique| Pool::decode(technique, embedded(technique)))
        .collect::<Result<Vec<_>, _>>()?;
    let ranges: Vec<(&Pool, std::ops::Range<usize>)> = pools
        .iter()
        .filter_map(|pool| match selection.level {
            Some(level) => pool.level_range(level).map(|range| (pool, range)),
            None => Some((pool, 0..pool.len())),
        })
        .filter(|(_, range)| !range.is_empty())
        .collect();
    let total: usize = ranges.iter().map(|(_, range)| range.len()).sum();
    if total == 0 {
        return Err(Error::InvalidInput(
            "no endgame position matches the selection".into(),
        ));
    }
    let mut pick = random.gen_range(0..total);
    for (pool, range) in ranges {
        if pick < range.len() {
            let (canonical, level) = pool.position(range.start + pick)?;
            let mut position = canonical;
            if random.gen_bool(0.5) {
                position = mirror_files(&position);
            }
            let wanted = match selection.colour {
                EndgameColourChoice::White => Color::White,
                EndgameColourChoice::Black => Color::Black,
                EndgameColourChoice::Random => {
                    if random.gen_bool(0.5) {
                        Color::White
                    } else {
                        Color::Black
                    }
                }
            };
            if position.turn() != wanted {
                position = flip_colours(&position);
            }
            return Ok(Exercise {
                position,
                technique: pool.technique,
                level,
            });
        }
        pick -= range.len();
    }
    Err(Error::InvalidInput(
        "no endgame position matches the selection".into(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::endgame::catalogue::{FAMILIES, TECHNIQUES};
    use crate::endgame::service::built_in_tables;
    use crate::endgame::tables::{tests::position, Value};
    use rand::{rngs::StdRng, SeedableRng};

    fn selection(family: EndgameFamily, role: EndgameRole) -> EndgameSelection {
        EndgameSelection {
            family,
            role,
            technique: None,
            level: None,
            colour: EndgameColourChoice::Random,
        }
    }

    #[test]
    fn mirror_and_colour_flip_keep_the_result_and_the_trainee_to_move() {
        let tables = built_in_tables().unwrap();
        let mut random = StdRng::seed_from_u64(11);
        // The rook selections are probed by the rook verification tests (`endgame_rook_`).
        for technique in TECHNIQUES.into_iter().filter(|technique| {
            technique.family().table_source() == crate::endgame::catalogue::TableSource::BuiltIn
        }) {
            let expected = match technique.role() {
                EndgameRole::Attacker => Value::Win,
                EndgameRole::Defender => Value::Draw,
            };
            for colour in [
                EndgameColourChoice::White,
                EndgameColourChoice::Black,
                EndgameColourChoice::Random,
            ] {
                for _ in 0..20 {
                    let exercise = pick(
                        &EndgameSelection {
                            family: technique.family(),
                            role: technique.role(),
                            technique: Some(technique),
                            level: None,
                            colour,
                        },
                        &mut random,
                    )
                    .unwrap();
                    assert_eq!(exercise.technique, technique);
                    let position = &exercise.position;
                    match colour {
                        EndgameColourChoice::White => assert_eq!(position.turn(), Color::White),
                        EndgameColourChoice::Black => assert_eq!(position.turn(), Color::Black),
                        EndgameColourChoice::Random => {}
                    }
                    assert_eq!(tables.value(position, true).unwrap(), expected);
                    assert!(!position.is_check());
                }
            }
        }
    }

    #[test]
    fn flipping_maps_a_known_position_exactly() {
        let lucena = position("3K4/3P2k1/8/8/8/8/r7/5R2 w - - 0 1");
        let flipped = flip_colours(&lucena);
        assert_eq!(
            shakmaty::fen::Fen::from_position(flipped, EnPassantMode::Legal).to_string(),
            "5r2/R7/8/8/8/8/3p2K1/3k4 b - - 0 1"
        );
        let mirrored = mirror_files(&lucena);
        assert_eq!(
            shakmaty::fen::Fen::from_position(mirrored, EnPassantMode::Legal).to_string(),
            "4K3/1k2P3/8/8/8/8/7r/2R5 w - - 0 1"
        );
    }

    #[test]
    fn combinations_the_catalogue_does_not_offer_are_invalid_input() {
        let mut random = StdRng::seed_from_u64(1);
        let defender_mate = selection(EndgameFamily::BishopKnightMate, EndgameRole::Defender);
        assert!(matches!(
            pick(&defender_mate, &mut random),
            Err(Error::InvalidInput(_))
        ));
        let foreign = EndgameSelection {
            technique: Some(EndgameTechnique::QueenRookWin),
            ..selection(EndgameFamily::KingPawnKing, EndgameRole::Attacker)
        };
        assert!(matches!(
            pick(&foreign, &mut random),
            Err(Error::InvalidInput(_))
        ));
        let wrong_role = EndgameSelection {
            technique: Some(EndgameTechnique::PawnHold),
            ..selection(EndgameFamily::KingPawnKing, EndgameRole::Attacker)
        };
        assert!(matches!(
            pick(&wrong_role, &mut random),
            Err(Error::InvalidInput(_))
        ));
        let no_level = EndgameSelection {
            level: Some(7),
            ..selection(EndgameFamily::KingPawnKing, EndgameRole::Attacker)
        };
        assert!(matches!(
            pick(&no_level, &mut random),
            Err(Error::InvalidInput(_))
        ));
        for family in FAMILIES {
            assert!(
                pick(&selection(family, EndgameRole::Attacker), &mut random).is_ok(),
                "{family:?}"
            );
        }
    }
}
