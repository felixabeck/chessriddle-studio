//! Picking an exercise from the pools: a technique, then one of its levels, then a position, each
//! step with even chances, so what comes up does not depend on how many positions the builder found
//! for a technique or level (f-20261225-33). The position is mirrored left to right at random, and
//! colour-flipped when the canonical trainee colour is not the requested one.

use rand::{seq::SliceRandom, Rng};
use serde::{Deserialize, Serialize};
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

/// The most recent positions one request may name (`MAX_RECENT_POSITIONS` in the renderer).
pub const MAX_RECENT: usize = 32;

/// A position's place in the pools. Mirroring and the colour flip change the position on the
/// board but not this.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EndgamePoolEntry {
    pub technique: EndgameTechnique,
    pub index: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Exercise {
    pub position: Chess,
    pub entry: EndgamePoolEntry,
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

/// One index of `range`, each with the same chance, without those in `seen` (oldest first). A
/// history that covers the whole range gives its oldest entries back, so one always remains.
fn draw(range: std::ops::Range<usize>, seen: &[usize], random: &mut impl Rng) -> usize {
    let mut skipped: Vec<usize> = Vec::new();
    for &index in seen.iter().rev() {
        if skipped.len() + 1 >= range.len() {
            break;
        }
        if range.contains(&index) && !skipped.contains(&index) {
            skipped.push(index);
        }
    }
    skipped.sort_unstable();
    let mut index = random.gen_range(range.start..range.end - skipped.len());
    for skip in skipped {
        if index >= skip {
            index += 1;
        }
    }
    index
}

/// Picks an exercise for `selection` without the positions in `recent`, oldest first, as long as
/// another one of the drawn technique and level remains.
pub fn pick(
    selection: &EndgameSelection,
    recent: &[EndgamePoolEntry],
    random: &mut impl Rng,
) -> Result<Exercise, Error> {
    if recent.len() > MAX_RECENT {
        return Err(Error::InvalidInput("too many recent positions".into()));
    }
    let nothing = || Error::InvalidInput("no endgame position matches the selection".into());
    // Per technique the ranges of its levels that match and hold a position.
    let mut drawable: Vec<(Pool, Vec<std::ops::Range<usize>>)> = Vec::new();
    for technique in techniques(selection)? {
        let pool = Pool::decode(technique, embedded(technique))?;
        let ranges: Vec<_> = (0..pool.counts().len() as u8)
            .filter(|level| selection.level.is_none_or(|wanted| wanted == *level))
            .filter_map(|level| pool.level_range(level))
            .filter(|range| !range.is_empty())
            .collect();
        if !ranges.is_empty() {
            drawable.push((pool, ranges));
        }
    }
    let (pool, ranges) = drawable.choose(random).ok_or_else(nothing)?;
    let range = ranges.choose(random).ok_or_else(nothing)?.clone();
    let seen: Vec<usize> = recent
        .iter()
        .filter(|entry| entry.technique == pool.technique)
        .map(|entry| entry.index as usize)
        .collect();
    let index = draw(range, &seen, random);
    let (mut position, level) = pool.position(index)?;
    if random.gen_bool(0.5) {
        position = mirror_files(&position);
    }
    let wanted = match selection.colour {
        EndgameColourChoice::White => Color::White,
        EndgameColourChoice::Black => Color::Black,
        EndgameColourChoice::Random => Color::from_white(random.gen_bool(0.5)),
    };
    if position.turn() != wanted {
        position = flip_colours(&position);
    }
    Ok(Exercise {
        position,
        entry: EndgamePoolEntry {
            technique: pool.technique,
            index: index as u32,
        },
        level,
    })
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
                        &[],
                        &mut random,
                    )
                    .unwrap();
                    assert_eq!(exercise.entry.technique, technique);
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

    /// How often each value of `key` comes up in 3,000 picks, in percent.
    fn shares<K: Eq + std::hash::Hash>(
        selection: &EndgameSelection,
        key: impl Fn(&Exercise) -> K,
    ) -> std::collections::HashMap<K, f64> {
        let mut random = StdRng::seed_from_u64(7);
        let mut shares = std::collections::HashMap::new();
        for _ in 0..3_000 {
            let exercise = pick(selection, &[], &mut random).unwrap();
            *shares.entry(key(&exercise)).or_insert(0.0) += 100.0 / 3_000.0;
        }
        shares
    }

    #[test]
    fn levels_and_techniques_come_up_evenly_whatever_their_pools_hold() {
        let levels = shares(
            &selection(EndgameFamily::KingPawnKing, EndgameRole::Attacker),
            |exercise| exercise.level,
        );
        assert_eq!(levels.len(), 3);
        assert!(
            levels.values().all(|share| (28.0..39.0).contains(share)),
            "{levels:?}"
        );
        let techniques = shares(
            &selection(EndgameFamily::RookPawnRook, EndgameRole::Defender),
            |exercise| exercise.entry.technique.id(),
        );
        assert_eq!(techniques.len(), 3);
        assert!(
            techniques
                .values()
                .all(|share| (28.0..39.0).contains(share)),
            "{techniques:?}"
        );
    }

    #[test]
    fn a_small_group_repeats_a_position_only_after_all_the_others() {
        let philidor = EndgameSelection {
            technique: Some(EndgameTechnique::Philidor),
            level: Some(2),
            ..selection(EndgameFamily::RookPawnRook, EndgameRole::Defender)
        };
        let pool = Pool::decode(
            EndgameTechnique::Philidor,
            embedded(EndgameTechnique::Philidor),
        )
        .unwrap();
        let range = pool.level_range(2).unwrap();
        assert!(range.len() < MAX_RECENT, "{range:?}");
        let mut random = StdRng::seed_from_u64(9);
        let mut recent = Vec::new();
        for _ in 0..range.len() {
            let exercise = pick(&philidor, &recent, &mut random).unwrap();
            assert_eq!(exercise.level, 2);
            recent.push(exercise.entry);
        }
        // Every position of the group came up once.
        let mut indices: Vec<usize> = recent.iter().map(|entry| entry.index as usize).collect();
        indices.sort_unstable();
        assert_eq!(indices, range.collect::<Vec<_>>());
        // A history that covers the group gives its oldest position back.
        let again = pick(&philidor, &recent, &mut random).unwrap();
        assert_eq!(again.entry, recent[0]);
        // An entry of another technique with the same index holds nothing back.
        let foreign: Vec<EndgamePoolEntry> = recent
            .iter()
            .map(|entry| EndgamePoolEntry {
                technique: EndgameTechnique::Vancura,
                ..*entry
            })
            .collect();
        assert!(
            (0..20).any(|_| { pick(&philidor, &foreign, &mut random).unwrap().entry != recent[0] })
        );
        let too_many = vec![recent[0]; MAX_RECENT + 1];
        assert!(matches!(
            pick(&philidor, &too_many, &mut random),
            Err(Error::InvalidInput(_))
        ));
    }

    #[test]
    fn a_draw_reaches_every_position_it_may_and_no_other() {
        let mut random = StdRng::seed_from_u64(3);
        let mut reached = |seen: &[usize]| {
            let mut found: Vec<usize> = (0..400).map(|_| draw(10..16, seen, &mut random)).collect();
            found.sort_unstable();
            found.dedup();
            found
        };
        assert_eq!(reached(&[]), [10, 11, 12, 13, 14, 15]);
        assert_eq!(reached(&[10, 15, 12, 12, 40]), [11, 13, 14]);
        assert_eq!(reached(&[13, 10, 11, 12, 14, 15]), [13]);
    }

    #[test]
    fn combinations_the_catalogue_does_not_offer_are_invalid_input() {
        let mut random = StdRng::seed_from_u64(1);
        let defender_mate = selection(EndgameFamily::BishopKnightMate, EndgameRole::Defender);
        assert!(matches!(
            pick(&defender_mate, &[], &mut random),
            Err(Error::InvalidInput(_))
        ));
        let foreign = EndgameSelection {
            technique: Some(EndgameTechnique::QueenRookWin),
            ..selection(EndgameFamily::KingPawnKing, EndgameRole::Attacker)
        };
        assert!(matches!(
            pick(&foreign, &[], &mut random),
            Err(Error::InvalidInput(_))
        ));
        let wrong_role = EndgameSelection {
            technique: Some(EndgameTechnique::PawnHold),
            ..selection(EndgameFamily::KingPawnKing, EndgameRole::Attacker)
        };
        assert!(matches!(
            pick(&wrong_role, &[], &mut random),
            Err(Error::InvalidInput(_))
        ));
        let no_level = EndgameSelection {
            level: Some(7),
            ..selection(EndgameFamily::KingPawnKing, EndgameRole::Attacker)
        };
        assert!(matches!(
            pick(&no_level, &[], &mut random),
            Err(Error::InvalidInput(_))
        ));
        for family in FAMILIES {
            assert!(
                pick(&selection(family, EndgameRole::Attacker), &[], &mut random).is_ok(),
                "{family:?}"
            );
        }
    }
}
