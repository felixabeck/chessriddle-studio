//! Position pools: one compact binary file per technique, built in advance by a developer-only
//! test and embedded in the binary.
//!
//! Layout (integers little-endian):
//!
//! ```text
//! magic        8 bytes  "CFEPOOL\0"
//! version      u16      FORMAT_VERSION
//! id_len       u8, id   the technique's stable id
//! pieces       u8       squares per entry (the family's piece count)
//! levels       u8       1 to 3
//! counts       levels × u32, entries per level
//! entries      squares in the family's piece order, grouped by level, easiest first
//! ```

#[cfg(test)]
use shakmaty::Color;
use shakmaty::{Chess, Square};

#[cfg(test)]
use super::catalogue::EndgameRole;
use super::catalogue::{canonical_trainee, position_from_squares, EndgameTechnique};
use crate::error::Error;

pub const MAGIC: &[u8; 8] = b"CFEPOOL\0";
pub const FORMAT_VERSION: u16 = 1;
pub const MAX_LEVELS: usize = 3;
#[cfg(test)]
/// A pool larger than this is reduced by a seeded, level-preserving sample.
pub const POOL_CAP: usize = 20_000;

/// The committed pool of a technique.
pub fn embedded(technique: EndgameTechnique) -> &'static [u8] {
    use EndgameTechnique as T;
    match technique {
        T::PawnWin => include_bytes!("../../data/endgame/pawn-win.pool"),
        T::PawnHold => include_bytes!("../../data/endgame/pawn-hold.pool"),
        T::QueenPawnWin => include_bytes!("../../data/endgame/queen-pawn-win.pool"),
        T::QueenPawnHold => include_bytes!("../../data/endgame/queen-pawn-hold.pool"),
        T::RookPawnWin => include_bytes!("../../data/endgame/rook-pawn-win.pool"),
        T::RookPawnHold => include_bytes!("../../data/endgame/rook-pawn-hold.pool"),
        T::BishopKnightMate => include_bytes!("../../data/endgame/bishop-knight-mate.pool"),
        T::QueenRookWin => include_bytes!("../../data/endgame/queen-rook-win.pool"),
        T::Lucena => include_bytes!("../../data/endgame/lucena.pool"),
        T::Philidor => include_bytes!("../../data/endgame/philidor.pool"),
        T::Vancura => include_bytes!("../../data/endgame/vancura.pool"),
        T::ShortSide => include_bytes!("../../data/endgame/short-side.pool"),
    }
}

/// A decoded pool: its header checked, its entries still the embedded bytes.
#[derive(Debug)]
pub struct Pool {
    pub technique: EndgameTechnique,
    pieces: usize,
    counts: Vec<u32>,
    entries: &'static [u8],
}

fn invalid(technique: EndgameTechnique, reason: &str) -> Error {
    Error::InvalidInput(format!("endgame pool {} {reason}", technique.id()))
}

impl Pool {
    pub fn decode(technique: EndgameTechnique, bytes: &'static [u8]) -> Result<Self, Error> {
        let fail = |reason| invalid(technique, reason);
        if bytes.len() < MAGIC.len() + 3 || &bytes[..MAGIC.len()] != MAGIC {
            return Err(fail("is not a pool file"));
        }
        let mut cursor = MAGIC.len();
        let version = u16::from_le_bytes([bytes[cursor], bytes[cursor + 1]]);
        cursor += 2;
        if version != FORMAT_VERSION {
            return Err(fail("has an unknown format version"));
        }
        let id_len = usize::from(bytes[cursor]);
        cursor += 1;
        let id = bytes
            .get(cursor..cursor + id_len)
            .ok_or_else(|| fail("is truncated"))?;
        cursor += id_len;
        if id != technique.id().as_bytes() {
            return Err(fail("belongs to another technique"));
        }
        let header = bytes
            .get(cursor..cursor + 2)
            .ok_or_else(|| fail("is truncated"))?;
        let (pieces, levels) = (usize::from(header[0]), usize::from(header[1]));
        cursor += 2;
        if pieces != technique.family().pieces().len() {
            return Err(fail("has the wrong material"));
        }
        if levels == 0 || levels > MAX_LEVELS {
            return Err(fail("has an impossible number of levels"));
        }
        let mut counts = Vec::with_capacity(levels);
        for _ in 0..levels {
            let raw = bytes
                .get(cursor..cursor + 4)
                .ok_or_else(|| fail("is truncated"))?;
            counts.push(u32::from_le_bytes([raw[0], raw[1], raw[2], raw[3]]));
            cursor += 4;
        }
        let total: u64 = counts.iter().map(|&count| u64::from(count)).sum();
        let entries = &bytes[cursor..];
        if entries.len() as u64 != total * pieces as u64 {
            return Err(fail("has a body that does not match its counts"));
        }
        Ok(Self {
            technique,
            pieces,
            counts,
            entries,
        })
    }

    /// Positions per level, easiest first.
    pub fn counts(&self) -> &[u32] {
        &self.counts
    }

    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.counts.iter().map(|&count| count as usize).sum()
    }

    /// The canonical squares and level of entry `index`.
    pub fn entry(&self, index: usize) -> Option<(Vec<Square>, u8)> {
        let raw = self
            .entries
            .get(index * self.pieces..(index + 1) * self.pieces)?;
        let squares = raw
            .iter()
            .map(|&byte| Square::try_from(byte).ok())
            .collect::<Option<Vec<_>>>()?;
        let mut start = 0usize;
        for (level, &count) in self.counts.iter().enumerate() {
            if index < start + count as usize {
                return Some((squares, level as u8));
            }
            start += count as usize;
        }
        None
    }

    /// The index range of one level.
    pub fn level_range(&self, level: u8) -> Option<std::ops::Range<usize>> {
        let level = usize::from(level);
        let count = *self.counts.get(level)? as usize;
        let start: usize = self.counts[..level]
            .iter()
            .map(|&count| count as usize)
            .sum();
        Some(start..start + count)
    }

    /// The canonical position of entry `index`: attacker White, trainee to move.
    pub fn position(&self, index: usize) -> Result<(Chess, u8), Error> {
        let (squares, level) = self
            .entry(index)
            .ok_or_else(|| invalid(self.technique, "has no such entry"))?;
        let turn = canonical_trainee(self.technique.role());
        let position = position_from_squares(self.technique.family(), &squares, turn)
            .ok_or_else(|| invalid(self.technique, "holds an illegal position"))?;
        Ok((position, level))
    }
}

#[cfg(test)]
/// Writes a pool file. `entries` must be grouped by level, easiest first.
pub fn encode(technique: EndgameTechnique, counts: &[u32], entries: &[Vec<Square>]) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&FORMAT_VERSION.to_le_bytes());
    out.push(technique.id().len() as u8);
    out.extend_from_slice(technique.id().as_bytes());
    out.push(technique.family().pieces().len() as u8);
    out.push(counts.len() as u8);
    for count in counts {
        out.extend_from_slice(&count.to_le_bytes());
    }
    for squares in entries {
        out.extend(squares.iter().map(|square| u8::from(*square)));
    }
    out
}

#[cfg(test)]
/// The level cut: three levels at the terciles of the scores, fewer when there are fewer
/// distinct scores. Returns the highest score of each level but the last, easiest first.
pub fn level_cuts(scores: &[u32]) -> Vec<u32> {
    let mut sorted = scores.to_vec();
    sorted.sort_unstable();
    let mut distinct: Vec<(u32, usize)> = Vec::new();
    for (index, &score) in sorted.iter().enumerate() {
        match distinct.last_mut() {
            Some((value, cumulative)) if *value == score => *cumulative = index + 1,
            _ => distinct.push((score, index + 1)),
        }
    }
    if distinct.len() <= MAX_LEVELS {
        return distinct
            .iter()
            .take(distinct.len().saturating_sub(1))
            .map(|(score, _)| *score)
            .collect();
    }
    let total = sorted.len();
    let nearest = |target: usize, range: std::ops::Range<usize>| {
        range
            .min_by_key(|&index| distinct[index].1.abs_diff(target))
            .unwrap_or(0)
    };
    let first = nearest(total / 3, 0..distinct.len() - 2);
    let second = nearest(2 * total / 3, first + 1..distinct.len() - 1);
    vec![distinct[first].0, distinct[second].0]
}

#[cfg(test)]
pub fn level_of(score: u32, cuts: &[u32]) -> u8 {
    cuts.iter().take_while(|&&cut| score > cut).count() as u8
}

#[cfg(test)]
/// SplitMix64: a fixed generator, so a seeded sample never changes with a dependency update.
pub struct SplitMix64(pub u64);

#[cfg(test)]
impl SplitMix64 {
    pub fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    pub fn below(&mut self, bound: usize) -> usize {
        (self.next_u64() % bound as u64) as usize
    }
}

#[cfg(test)]
/// A uniform sample of `count` entries, sorted, that holds every entry for which `keep` holds
/// (more than `count` when `keep` asks for more).
pub fn draw_sample(
    entries: Vec<Vec<Square>>,
    count: usize,
    random: &mut SplitMix64,
    keep: impl Fn(&[Square]) -> bool,
) -> Vec<Vec<Square>> {
    let (mut kept, mut rest): (Vec<_>, Vec<_>) =
        entries.into_iter().partition(|squares| keep(squares));
    // Partial Fisher-Yates: the first `wanted` slots become a uniform sample.
    let wanted = count.saturating_sub(kept.len()).min(rest.len());
    for slot in 0..wanted {
        let pick = slot + random.below(rest.len() - slot);
        rest.swap(slot, pick);
    }
    rest.truncate(wanted);
    kept.extend(rest);
    kept.sort();
    kept
}

#[cfg(test)]
/// Reduces graded entries to at most `cap`, apart from rounding each level's share up and keeping
/// every entry for which `keep` holds. The result is grouped by level and sorted inside a level, so
/// the same input gives the same bytes.
pub fn sample(
    mut graded: Vec<(Vec<Square>, u8)>,
    levels: usize,
    cap: usize,
    random: &mut SplitMix64,
    keep: impl Fn(&[Square]) -> bool,
) -> Vec<Vec<Vec<Square>>> {
    graded.sort();
    let total = graded.len();
    let mut by_level: Vec<Vec<Vec<Square>>> = vec![Vec::new(); levels];
    for (squares, level) in graded {
        by_level[usize::from(level)].push(squares);
    }
    if total <= cap {
        return by_level;
    }
    by_level
        .into_iter()
        .map(|entries| {
            let share = (entries.len() * cap).div_ceil(total).min(entries.len());
            draw_sample(entries, share, random, &keep)
        })
        .collect()
}

#[cfg(test)]
/// The canonical trainee colour of a technique's stored positions.
pub fn stored_turn(technique: EndgameTechnique) -> Color {
    canonical_trainee(technique.role())
}

#[cfg(test)]
/// Whether a role is the attacker's.
pub fn is_attacker(technique: EndgameTechnique) -> bool {
    technique.role() == EndgameRole::Attacker
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::endgame::catalogue::TableSource;
    use crate::endgame::catalogue::{squares_of, stored_form, tests::REFERENCES, TECHNIQUES};
    use crate::endgame::grade::{build::AttackerSearch, Search};
    use crate::endgame::service::built_in_tables;
    use crate::endgame::tables::{tests::position, Value};
    use shakmaty::Position;

    #[test]
    fn level_cuts_split_at_the_terciles_and_shrink_with_few_scores() {
        let scores: Vec<u32> = (1..=9).collect();
        assert_eq!(level_cuts(&scores), vec![3, 6]);
        assert_eq!(level_cuts(&[4, 4, 9]), vec![4]);
        assert_eq!(level_cuts(&[5, 5, 5]), Vec::<u32>::new());
        // Heavy ties on the low end still give three non-empty levels.
        let skewed = [3, 3, 3, 3, 3, 3, 4, 5, 6, 7];
        let cuts = level_cuts(&skewed);
        assert_eq!(cuts.len(), 2);
        let levels: Vec<u8> = skewed.iter().map(|&score| level_of(score, &cuts)).collect();
        assert!(
            levels.contains(&0) && levels.contains(&1) && levels.contains(&2),
            "{levels:?}"
        );
        assert_eq!(level_of(3, &[3, 6]), 0);
        assert_eq!(level_of(4, &[3, 6]), 1);
        assert_eq!(level_of(7, &[3, 6]), 2);
    }

    #[test]
    fn a_sample_keeps_shares_and_kept_entries_and_is_reproducible() {
        let graded: Vec<(Vec<Square>, u8)> = (0u8..60)
            .map(|index| (vec![Square::try_from(index).unwrap()], index % 3))
            .collect();
        let keep = |squares: &[Square]| squares[0] == Square::A1 || squares[0] == Square::B1;
        let first = sample(graded.clone(), 3, 30, &mut SplitMix64(7), keep);
        let second = sample(
            graded.iter().rev().cloned().collect(),
            3,
            30,
            &mut SplitMix64(7),
            keep,
        );
        assert_eq!(first, second);
        assert_eq!(
            first.iter().map(Vec::len).collect::<Vec<_>>(),
            vec![10, 10, 10]
        );
        assert!(first[0].contains(&vec![Square::A1]));
        assert!(first[1].contains(&vec![Square::B1]));
        assert_ne!(sample(graded, 3, 30, &mut SplitMix64(8), keep), first);
    }

    #[test]
    fn a_drawn_sample_has_the_asked_size_but_never_loses_a_kept_entry() {
        let entries: Vec<Vec<Square>> = (0u8..20)
            .map(|index| vec![Square::try_from(index).unwrap()])
            .collect();
        let draw = |count, kept: u8| {
            draw_sample(entries.clone(), count, &mut SplitMix64(7), |squares| {
                u8::from(squares[0]) < kept
            })
        };
        let drawn = draw(5, 2);
        assert_eq!(drawn.len(), 5);
        assert_eq!(drawn[..2], entries[..2]);
        assert!(drawn.is_sorted());
        assert_eq!(draw(2, 4), entries[..4], "more kept than asked for");
        assert_eq!(draw(30, 0), entries, "more asked for than there are");
        assert!(draw(0, 0).is_empty());
    }

    #[test]
    fn a_pool_round_trips_and_refuses_what_is_not_its_own() {
        let entries = vec![
            vec![Square::E1, Square::E2, Square::E8],
            vec![Square::A1, Square::B2, Square::H8],
        ];
        let bytes: &'static [u8] =
            Box::leak(encode(EndgameTechnique::PawnWin, &[1, 1], &entries).into_boxed_slice());
        let pool = Pool::decode(EndgameTechnique::PawnWin, bytes).unwrap();
        assert_eq!(pool.counts(), &[1, 1]);
        assert_eq!(pool.entry(1), Some((entries[1].clone(), 1)));
        assert_eq!(pool.level_range(1), Some(1..2));
        assert!(pool.entry(2).is_none());
        assert!(
            Pool::decode(EndgameTechnique::PawnHold, bytes).is_err(),
            "wrong technique"
        );
        let mut version = bytes.to_vec();
        version[8] = 9;
        assert!(Pool::decode(
            EndgameTechnique::PawnWin,
            Box::leak(version.into_boxed_slice())
        )
        .is_err());
        let truncated: &'static [u8] =
            Box::leak(bytes[..bytes.len() - 1].to_vec().into_boxed_slice());
        assert!(Pool::decode(EndgameTechnique::PawnWin, truncated).is_err());
        let wrong_material: &'static [u8] = Box::leak(
            encode(EndgameTechnique::QueenRookWin, &[1], &[entries[0].clone()]).into_boxed_slice(),
        );
        assert!(Pool::decode(EndgameTechnique::QueenRookWin, wrong_material).is_err());
    }

    /// Checks a committed pool's entries; `every` picks how many are probed against the tables.
    pub(crate) fn check_pool(
        technique: EndgameTechnique,
        tables: Option<&crate::endgame::tables::Tables>,
        every: usize,
    ) {
        let pool =
            Pool::decode(technique, embedded(technique)).unwrap_or_else(|error| panic!("{error}"));
        assert!(pool.len() > 0, "{} pool is empty", technique.id());
        let family = technique.family();
        for index in 0..pool.len() {
            let (squares, level) = pool.entry(index).unwrap();
            assert!(usize::from(level) < pool.counts().len());
            let (position, _) = pool
                .position(index)
                .unwrap_or_else(|error| panic!("{error}"));
            assert_eq!(position.turn(), stored_turn(technique));
            assert!(
                !position.is_check(),
                "{} entry {index} starts in check",
                technique.id()
            );
            assert!(
                technique.admits(&squares),
                "{} entry {index} breaks the predicate",
                technique.id()
            );
            assert_eq!(
                squares_of(family, position.board()).as_deref(),
                Some(&squares[..])
            );
            assert_eq!(
                stored_form(family, &squares),
                squares,
                "{} entry {index} is not stored canonically",
                technique.id()
            );
            if let Some(tables) = tables {
                if index % every == 0 {
                    let expected = if is_attacker(technique) {
                        Value::Win
                    } else {
                        Value::Draw
                    };
                    assert_eq!(
                        tables.value(&position, true).unwrap(),
                        expected,
                        "{} entry {index}",
                        technique.id()
                    );
                }
            }
        }
    }

    fn is_built_in(technique: EndgameTechnique) -> bool {
        technique.family().table_source() == TableSource::BuiltIn
    }

    /// Every committed pool is checked for structure; the built-in ones also against the tables
    /// (the rook pools get that check in the rook verification tests).
    #[test]
    fn every_committed_pool_holds_valid_entries_and_a_built_in_sample_holds_its_result() {
        let tables = built_in_tables().expect("built-in tables");
        for technique in TECHNIQUES {
            check_pool(technique, is_built_in(technique).then_some(&tables), 97);
        }
    }

    #[test]
    #[ignore = "probes every entry of every built-in pool; run by hand after a pool build"]
    fn endgame_full_pool_check() {
        let tables = built_in_tables().expect("built-in tables");
        for technique in TECHNIQUES
            .into_iter()
            .filter(|technique| is_built_in(*technique))
        {
            check_pool(technique, Some(&tables), 1);
        }
    }

    /// A pawn that wins by running asks only for the rule of the square, so it is an exercise for
    /// the easiest level only (Felix, 2026-12-08, feedback row 63), and there for about a third of
    /// the positions (Felix, 2026-12-26, f-20261225-34).
    #[test]
    fn a_pawn_that_wins_by_running_is_a_third_of_the_easiest_level_and_in_no_other() {
        let tables = built_in_tables().expect("built-in tables");
        let technique = EndgameTechnique::PawnWin;
        let pool = Pool::decode(technique, embedded(technique)).unwrap();
        let mut shared = Search::with_symmetry(&tables, false);
        let mut search = AttackerSearch::new(&mut shared);
        let mut easiest_running = 0usize;
        for index in 0..pool.len() {
            let (position, level) = pool.position(index).unwrap();
            let runs = search.pawn_runs(&position).unwrap();
            if level > 0 {
                assert!(
                    !runs,
                    "level {level} holds a running pawn: {}",
                    shakmaty::fen::Fen::from_position(position, shakmaty::EnPassantMode::Legal)
                );
            } else if runs {
                easiest_running += 1;
            }
        }
        let easiest = pool.counts()[0] as usize;
        let percent = easiest_running * 100 / easiest;
        assert!(
            (30..=36).contains(&percent),
            "{easiest_running} of {easiest} easiest positions are running pawns ({percent} %)"
        );
    }

    #[test]
    fn the_trivial_rook_positions_are_not_in_the_lucena_pool() {
        for fen in [
            "1K6/1P6/8/8/7r/R7/8/7k w - - 0 1",
            "4K3/r3P3/8/6k1/3R4/8/8/8 w - - 0 1",
        ] {
            assert!(!contains(EndgameTechnique::Lucena, fen), "{fen}");
        }
    }

    /// The level of a reference position in its pool.
    fn level_in_pool(technique: EndgameTechnique, fen: &str) -> Option<u8> {
        let pool = Pool::decode(technique, embedded(technique)).unwrap();
        let squares = squares_of(technique.family(), position(fen).board()).unwrap();
        let stored = stored_form(technique.family(), &squares);
        (0..pool.len()).find_map(|index| {
            pool.entry(index)
                .filter(|(entry, _)| *entry == stored)
                .map(|(_, level)| level)
        })
    }

    fn rook_techniques() -> Vec<EndgameTechnique> {
        TECHNIQUES
            .into_iter()
            .filter(|technique| !is_built_in(*technique))
            .collect()
    }

    #[test]
    #[ignore = "needs the rook table set: ENDGAME_ROOK_SET=<file>"]
    fn endgame_rook_pools_match_the_tables() {
        let tables = crate::endgame::service::tests::tables_with_rook_set();
        for technique in rook_techniques() {
            check_pool(technique, Some(&tables), 1);
        }
    }

    #[test]
    #[ignore = "needs the rook table set: ENDGAME_ROOK_SET=<file>"]
    fn endgame_rook_references_hold_their_results_and_levels() {
        let tables = crate::endgame::service::tests::tables_with_rook_set();
        for (technique, fen) in REFERENCES {
            if is_built_in(technique) {
                continue;
            }
            let expected = if is_attacker(technique) {
                Value::Win
            } else {
                Value::Draw
            };
            let position = position(fen);
            assert_eq!(tables.value(&position, false).unwrap(), expected, "{fen}");
            assert_eq!(tables.value(&position, true).unwrap(), expected, "{fen}");
            let level = level_in_pool(technique, fen)
                .unwrap_or_else(|| panic!("{fen} is not in the {} pool", technique.id()));
            println!("{} reference {fen}: level {level}", technique.id());
            if technique == EndgameTechnique::Lucena {
                assert!(level >= 1, "the Lucena reference is in the easiest level");
            }
        }
    }

    #[test]
    fn every_reference_position_is_in_its_pool() {
        for (technique, fen) in REFERENCES {
            assert!(
                contains(technique, fen),
                "{fen} is not in the {} pool",
                technique.id()
            );
        }
    }

    pub(crate) fn contains(technique: EndgameTechnique, fen: &str) -> bool {
        let pool = Pool::decode(technique, embedded(technique)).unwrap();
        let squares = squares_of(technique.family(), position(fen).board()).unwrap();
        let stored = stored_form(technique.family(), &squares);
        (0..pool.len()).any(|index| pool.entry(index).is_some_and(|(entry, _)| entry == stored))
    }
}
