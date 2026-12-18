//! Keeps tournaments whole when copies of their games are merged.
//!
//! Two sources name one tournament differently, and each surviving copy brings its own name, so
//! without this step a tournament both sources hold ends up spread over both names. The copies
//! themselves say which names belong together: a merged game belongs to every event its copies
//! carried. Between two such events the one with more games wins and the other follows it, unless
//! the smaller one is a group of its own inside the larger: its players meet only each other
//! there, and most of the larger event goes on without them. That keeps the women's group of a
//! festival, and a real tournament that the other source filed under a catch-all name ("Open",
//! "new tournament description"), apart, and still joins a league's rounds, the board ranges of
//! one open and the single broadcast games ("Round 3: A - B") to their tournament.

use std::cmp::Reverse;
use std::collections::{BTreeMap, HashMap, HashSet};

use diesel::{connection::SimpleConnection, SqliteConnection};
use tokio_util::sync::CancellationToken;

use super::{id_list, Record, CHECK_INTERVAL, ID_CHUNK};
use crate::error::Error;

/// Fewer games than this are never a group of their own, nor a rest that makes one.
const GROUP_MIN_GAMES: usize = 4;
/// When a smaller event is a group of its own: the least share its own games have of all games its
/// players have in the larger event, and the largest share of the larger event's other games that
/// may involve those players. The second pair is for catch-alls, where the players of a tournament
/// play further events under the same name; a league's matches stay below its first share.
const GROUP_SHARES: [(Share, Share); 2] = [((3, 4), (1, 2)), ((2, 5), (1, 10))];
/// More than this share of an event's games lie in the larger event it is the same as.
const SAME_TOURNAMENT_SHARE: Share = (1, 2);
/// A base event holding at least this share of a tournament gives it its name.
const BASE_NAME_SHARE: Share = (3, 4);

/// Numerator and denominator.
type Share = (usize, usize);

/// Whether `part` of `whole` is less than, equal to or more than `share`.
fn compare_share(part: usize, whole: usize, share: Share) -> std::cmp::Ordering {
    (part * share.1).cmp(&(whole * share.0))
}

/// The events the copies of each merged game carried, by the surviving game's row id.
#[derive(Default)]
pub(super) struct MergedEvents(HashMap<i32, Vec<i32>>);

impl MergedEvents {
    /// Records that `survivor` absorbed `copy`, both as (game, event); what the copy had absorbed
    /// in an earlier round comes along. Event 0 says nothing and is left out.
    pub(super) fn absorb(&mut self, survivor: (i32, i32), copy: (i32, i32)) {
        let mut events = self.0.remove(&copy.0).unwrap_or_default();
        events.extend([survivor.1, copy.1]);
        let known = self.0.entry(survivor.0).or_default();
        for event in events {
            if event != 0 && !known.contains(&event) {
                known.push(event);
            }
        }
    }

    /// Every event `record` belongs to.
    fn of<'a>(&'a self, record: &'a Record) -> &'a [i32] {
        match self.0.get(&record.id) {
            Some(events) => events,
            None if record.event == 0 => &[],
            None => std::slice::from_ref(&record.event),
        }
    }
}

/// Which event each game belongs to in the end.
struct Tournaments<'a> {
    /// Events whose name comes from a merge's base database.
    base: &'a HashSet<i32>,
    /// Different games per event.
    sizes: HashMap<i32, usize>,
    /// (smaller, larger) where the smaller is a group of its own inside the larger.
    groups: HashSet<(i32, i32)>,
    /// An event → the larger one it is the same tournament as.
    follows: HashMap<i32, i32>,
    /// A tournament → the event whose name it takes.
    names: HashMap<i32, i32>,
}

impl<'a> Tournaments<'a> {
    fn find(
        records: &[Record],
        merged: &MergedEvents,
        base: &'a HashSet<i32>,
        cancellation: &CancellationToken,
    ) -> Result<Self, Error> {
        let mut found = Tournaments {
            base,
            sizes: HashMap::new(),
            groups: HashSet::new(),
            follows: HashMap::new(),
            names: HashMap::new(),
        };
        for event in records.iter().flat_map(|record| merged.of(record)) {
            *found.sizes.entry(*event).or_default() += 1;
        }
        // (smaller, larger) → the games both hold.
        let mut shared: BTreeMap<(i32, i32), Vec<&Record>> = BTreeMap::new();
        for record in records {
            let events = merged.of(record);
            for smaller in events {
                for larger in events {
                    if found.rank(*larger) > found.rank(*smaller) {
                        shared.entry((*smaller, *larger)).or_default().push(record);
                    }
                }
            }
        }
        found.find_groups(records, merged, &shared, cancellation)?;

        let mut candidates: HashMap<i32, Vec<(usize, i32)>> = HashMap::new();
        for ((smaller, larger), games) in &shared {
            if compare_share(games.len(), found.sizes[smaller], SAME_TOURNAMENT_SHARE).is_gt()
                && !found.groups.contains(&(*smaller, *larger))
            {
                let candidate = (games.len(), *larger);
                candidates.entry(*smaller).or_default().push(candidate);
            }
        }
        for (smaller, mut larger) in candidates {
            larger.sort_unstable_by_key(|(games, event)| Reverse((*games, found.rank(*event))));
            if let Some(event) = found.innermost(larger.into_iter().map(|(_, event)| event)) {
                found.follows.insert(smaller, event);
            }
        }
        found.name_tournaments();
        Ok(found)
    }

    /// More games rank higher; on a tie the base's event, then the older row.
    fn rank(&self, event: i32) -> (usize, bool, Reverse<i32>) {
        (
            self.sizes[&event],
            self.base.contains(&event),
            Reverse(event),
        )
    }

    fn find_groups(
        &mut self,
        records: &[Record],
        merged: &MergedEvents,
        shared: &BTreeMap<(i32, i32), Vec<&Record>>,
        cancellation: &CancellationToken,
    ) -> Result<(), Error> {
        let candidates: Vec<(i32, i32, &Vec<&Record>)> = shared
            .iter()
            .filter(|((_, larger), games)| {
                games.len() >= GROUP_MIN_GAMES
                    && self.sizes[larger] - games.len() >= GROUP_MIN_GAMES
            })
            .map(|((smaller, larger), games)| (*smaller, *larger, games))
            .collect();
        let mut larger_games: HashMap<i32, Vec<&Record>> = candidates
            .iter()
            .map(|(_, larger, _)| (*larger, Vec::new()))
            .collect();
        for record in records {
            for event in merged.of(record) {
                if let Some(games) = larger_games.get_mut(event) {
                    games.push(record);
                }
            }
        }
        for (smaller, larger, games) in candidates {
            if cancellation.is_cancelled() {
                return Err(Error::Cancellation);
            }
            let players: HashSet<i32> = games
                .iter()
                .flat_map(|game| [game.white, game.black])
                .collect();
            let all = &larger_games[&larger];
            let of_players = all
                .iter()
                .filter(|game| players.contains(&game.white) || players.contains(&game.black))
                .count();
            let rest = all.len() - games.len();
            if GROUP_SHARES.iter().any(|(own, others)| {
                compare_share(games.len(), of_players, *own).is_ge()
                    && compare_share(of_players - games.len(), rest, *others).is_le()
            }) {
                self.groups.insert((smaller, larger));
            }
        }
        Ok(())
    }

    /// Gives a tournament the base's name when the base holds enough of it.
    fn name_tournaments(&mut self) {
        let mut names: HashMap<i32, i32> = HashMap::new();
        for event in self
            .follows
            .keys()
            .filter(|event| self.base.contains(event))
        {
            let tournament = self.followed(*event);
            if !self.base.contains(&tournament)
                && compare_share(self.sizes[event], self.sizes[&tournament], BASE_NAME_SHARE)
                    .is_ge()
            {
                let name = names.entry(tournament).or_insert(*event);
                if self.rank(*event) > self.rank(*name) {
                    *name = *event;
                }
            }
        }
        self.names = names;
    }

    /// The tournament `event` follows to in the end. Every step goes to a higher rank.
    fn followed(&self, mut event: i32) -> i32 {
        while let Some(larger) = self.follows.get(&event) {
            event = *larger;
        }
        event
    }

    /// The first event, or the group of its own that stands inside it, and so on.
    fn innermost(&self, events: impl Iterator<Item = i32>) -> Option<i32> {
        events.reduce(|event, other| {
            if self.groups.contains(&(other, event)) {
                other
            } else {
                event
            }
        })
    }

    /// The event a game of `events` belongs to; `None` without any.
    fn event_of(&self, events: &[i32]) -> Option<i32> {
        let mut by_rank = events.to_vec();
        by_rank.sort_unstable_by_key(|event| Reverse(self.rank(*event)));
        let event = self.innermost(by_rank.into_iter())?;
        let event = self.followed(event);
        Some(self.names.get(&event).copied().unwrap_or(event))
    }
}

/// Gives every surviving game the event it belongs to. Returns how many games changed theirs.
pub(super) fn unify_tournaments(
    db: &mut SqliteConnection,
    records: &[Record],
    merged: &MergedEvents,
    base_events: &HashSet<i32>,
    cancellation: &CancellationToken,
) -> Result<u64, Error> {
    let tournaments = Tournaments::find(records, merged, base_events, cancellation)?;
    let mut moves: BTreeMap<i32, Vec<i32>> = BTreeMap::new();
    for record in records {
        match tournaments.event_of(merged.of(record)) {
            Some(event) if event != record.event => {
                moves.entry(event).or_default().push(record.id);
            }
            _ => {}
        }
    }
    drop(tournaments);
    let mut moved = 0;
    let mut unchecked = CHECK_INTERVAL;
    for (event, games) in moves {
        for chunk in games.chunks(ID_CHUNK) {
            if unchecked >= CHECK_INTERVAL {
                unchecked = 0;
                if cancellation.is_cancelled() {
                    return Err(Error::Cancellation);
                }
            }
            unchecked += chunk.len();
            let list = id_list(chunk);
            db.batch_execute(&format!(
                "UPDATE Games SET EventID = {event} WHERE ID IN ({list})"
            ))?;
            moved += chunk.len() as u64;
        }
    }
    Ok(moved)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn game(id: i32, event: i32, white: i32, black: i32) -> Record {
        Record {
            id,
            event,
            white,
            black,
            white_fide: 0,
            black_fide: 0,
            white_elo: 0,
            black_elo: 0,
            first_day: i32::MIN,
            span: 0,
            line: 0,
            opening: 0,
        }
    }

    /// The event of the first of six games both names hold, when their four players have
    /// `further` more games under the catch-all, which holds `others` games without them.
    fn event_beside_a_catch_all(further: i32, others: i32) -> Option<i32> {
        const TOURNAMENT: i32 = 1;
        const CATCH_ALL: i32 = 2;
        let pairs = [(1, 2), (3, 4), (1, 3), (2, 4), (1, 4), (2, 3)];
        let mut merged = MergedEvents::default();
        let mut records = Vec::new();
        for (id, (white, black)) in (1..).zip(pairs) {
            merged.absorb((id, TOURNAMENT), (100 + id, CATCH_ALL));
            records.push(game(id, TOURNAMENT, white, black));
        }
        records.extend((0..further).map(|index| game(200 + index, CATCH_ALL, 1, 2)));
        records.extend((0..others).map(|index| game(1000 + index, CATCH_ALL, 11, 12)));
        let base = HashSet::new();
        let found = Tournaments::find(&records, &merged, &base, &CancellationToken::new()).unwrap();
        found.event_of(merged.of(&records[0]))
    }

    #[test]
    fn a_tournament_stays_out_of_a_catch_all_where_its_players_play_more() {
        // Six of fifteen games are two fifths, and nine of ninety others a tenth.
        assert_eq!(event_beside_a_catch_all(9, 81), Some(1));
        // One other game less: its players are too much of the event.
        assert_eq!(event_beside_a_catch_all(9, 80), Some(2));
        // One further game: the six are a smaller part of what its players play there.
        assert_eq!(event_beside_a_catch_all(10, 200), Some(2));
    }

    #[test]
    fn a_copy_brings_the_events_it_absorbed_in_an_earlier_round() {
        let mut merged = MergedEvents::default();
        merged.absorb((2, 20), (3, 30));
        merged.absorb((1, 10), (2, 20));
        assert_eq!(merged.0.len(), 1);
        let mut events = merged.0[&1].clone();
        events.sort_unstable();
        assert_eq!(events, [10, 20, 30]);
    }
}
