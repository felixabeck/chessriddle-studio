//! The pass that applies the same-game rule to a whole database (plan
//! `2026-12-18-catalog-same-game-cleanup`, approach B): the catalog conversion and the merge run it
//! in `Build` mode, "Remove Duplicates" in `DuplicatesOnly` mode.
//!
//! As the website's offline build: stage 1 groups games with one start position and an identical
//! main line, and learns from them which names belong to which FIDE id; stage 2 groups what is
//! left by start position, linked players and the first 20 plies, for copies that were cut short
//! or end wrongly. A merged game can know more than its copies did (a FIDE id, a full date) and so
//! meet further copies: both stages repeat over the merged records until a round removes nothing,
//! which is what a second pass would find. Memory is one compact record per game; move streams are read again only for
//! groups with more than one member.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::hash::{Hash, Hasher};

use diesel::{
    connection::{DefaultLoadingMode, SimpleConnection},
    prelude::*,
    sql_query,
    sql_types::{Binary, Integer, Nullable, Text},
};
use serde::Serialize;
use tokio_util::sync::CancellationToken;

use super::{
    clean_player_name, date_interval, date_precision_rank, group_copies, name_key, same_person,
    settled_player_name, sort_name, Copy, EvidenceSide, Groups, IdentityEvidence, PlayerLinker,
    ProviderGame, SidePlayer, DUPLICATE_MIN_PLIES,
};
use crate::coach::scoresheet_photo::MAX_SCORESHEET_PHOTOS;
use crate::coach::scoresheet_photo_store::validate_scoresheet_photos_tag;
use crate::db::encoding::{
    read_comment, skip_nag, try_iter_mainline_move_bytes_cancellable, COMMENT_MARKER, NAG_MARKER,
    VARIATION_END_MARKER, VARIATION_START_MARKER,
};
use crate::db::queries::SignatureField;
use crate::error::Error;

mod tournaments;

use tournaments::{unify_tournaments, MergedEvents};

/// What the pass may do besides removing copies.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum CleanupMode {
    /// Catalog conversion and merge: also cleans player names and drops games that are no use
    /// for preparation (no or a placeholder player, a set-up position, no moves, one player on
    /// both sides), and keeps tournaments whole whose copies carried different names.
    Build,
    /// "Remove Duplicates": removes copies and nothing else.
    DuplicatesOnly,
}

/// What a pass changed, per reason.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub(crate) struct CleanupReport {
    pub games_before: u64,
    pub games_after: u64,
    pub dropped_absent_player: u64,
    pub dropped_placeholder_player: u64,
    pub dropped_set_up_position: u64,
    pub dropped_no_moves: u64,
    pub dropped_same_player: u64,
    pub merged_same_moves: u64,
    pub merged_other_ending: u64,
    pub annotated_copies_kept: u64,
    pub players_renamed: u64,
    pub players_joined: u64,
    pub tournament_games_moved: u64,
}

/// Rows read and written per statement where a statement takes a list of ids.
const ID_CHUNK: usize = 500;
/// Records processed between two cancellation checks and progress calls.
const CHECK_INTERVAL: usize = 4096;

/// One game, compact: about 56 bytes, so 15 million games fit in well under a gigabyte.
#[derive(Clone, Copy)]
struct Record {
    id: i32,
    event: i32,
    white: i32,
    black: i32,
    white_fide: i32,
    black_fide: i32,
    white_elo: u16,
    black_elo: u16,
    /// First day the date can stand for, `i32::MIN` without a date.
    first_day: i32,
    /// Last day minus first day.
    span: u16,
    /// Hash of start position and the whole main line.
    line: u64,
    /// Hash of start position and the first `DUPLICATE_MIN_PLIES` plies.
    opening: u32,
}

impl Record {
    fn date(&self) -> Option<(i64, i64)> {
        (self.first_day != i32::MIN).then(|| {
            (
                i64::from(self.first_day),
                i64::from(self.first_day) + i64::from(self.span),
            )
        })
    }

    fn set_date(&mut self, date: Option<(i64, i64)>) {
        self.first_day = date
            .and_then(|(first, _)| i32::try_from(first).ok())
            .unwrap_or(i32::MIN);
        self.span = date
            .map(|(first, last)| u16::try_from(last - first).unwrap_or(u16::MAX))
            .unwrap_or(0);
    }

    /// Takes over what a merge stored in the survivor's row; its moves did not change.
    fn set(&mut self, merged: &Merged) {
        self.set_date(merged.date);
        let fide = |side: &Side| side.fide.and_then(|id| i32::try_from(id).ok()).unwrap_or(0);
        self.white = merged.white.player;
        self.white_fide = fide(&merged.white);
        self.white_elo = stored_elo(merged.white.elo);
        self.black = merged.black.player;
        self.black_fide = fide(&merged.black);
        self.black_elo = stored_elo(merged.black.elo);
    }

    fn side(&self, white: bool) -> Side {
        let (player, fide_id, rating) = if white {
            (self.white, self.white_fide, self.white_elo)
        } else {
            (self.black, self.black_fide, self.black_elo)
        };
        Side {
            player,
            fide: (fide_id > 0).then_some(i64::from(fide_id)),
            elo: (rating > 0).then_some(i32::from(rating)),
        }
    }
}

/// A rating as a record holds it: 0 without one.
fn stored_elo(elo: Option<i32>) -> u16 {
    positive(elo)
        .and_then(|elo| u16::try_from(elo).ok())
        .unwrap_or(0)
}

fn year_of(date: Option<(i64, i64)>) -> Option<i32> {
    use chrono::Datelike;
    let first = i32::try_from(date?.0).ok()?;
    chrono::NaiveDate::from_num_days_from_ce_opt(first).map(|day| day.year())
}

fn positive(value: Option<i32>) -> Option<i32> {
    value.filter(|value| *value > 0)
}

#[derive(QueryableByName)]
struct ScannedGame {
    #[diesel(sql_type = Integer, column_name = "ID")]
    id: i32,
    #[diesel(sql_type = Integer, column_name = "EventID")]
    event: i32,
    #[diesel(sql_type = Integer, column_name = "WhiteID")]
    white: i32,
    #[diesel(sql_type = Integer, column_name = "BlackID")]
    black: i32,
    #[diesel(sql_type = Nullable<Integer>, column_name = "WhiteFideID")]
    white_fide: Option<i32>,
    #[diesel(sql_type = Nullable<Integer>, column_name = "BlackFideID")]
    black_fide: Option<i32>,
    #[diesel(sql_type = Nullable<Integer>, column_name = "WhiteElo")]
    white_elo: Option<i32>,
    #[diesel(sql_type = Nullable<Integer>, column_name = "BlackElo")]
    black_elo: Option<i32>,
    #[diesel(sql_type = Nullable<Text>, column_name = "Date")]
    date: Option<String>,
    #[diesel(sql_type = Nullable<Text>, column_name = "FEN")]
    fen: Option<String>,
    #[diesel(sql_type = Binary, column_name = "Moves")]
    moves: Vec<u8>,
}

/// A game read again for comparing and merging: everything the rule and the fill need.
#[derive(QueryableByName, Clone)]
struct FullGame {
    #[diesel(sql_type = Integer, column_name = "ID")]
    id: i32,
    #[diesel(sql_type = Integer, column_name = "WhiteID")]
    white: i32,
    #[diesel(sql_type = Integer, column_name = "BlackID")]
    black: i32,
    #[diesel(sql_type = Nullable<Integer>, column_name = "WhiteFideID")]
    white_fide: Option<i32>,
    #[diesel(sql_type = Nullable<Integer>, column_name = "BlackFideID")]
    black_fide: Option<i32>,
    #[diesel(sql_type = Nullable<Integer>, column_name = "WhiteElo")]
    white_elo: Option<i32>,
    #[diesel(sql_type = Nullable<Integer>, column_name = "BlackElo")]
    black_elo: Option<i32>,
    #[diesel(sql_type = Nullable<Text>, column_name = "Date")]
    date: Option<String>,
    #[diesel(sql_type = Nullable<Text>, column_name = "FEN")]
    fen: Option<String>,
    #[diesel(sql_type = Binary, column_name = "Moves")]
    moves: Vec<u8>,
    #[diesel(sql_type = Integer, column_name = "EventID")]
    event: i32,
    #[diesel(sql_type = Nullable<Text>, column_name = "Round")]
    round: Option<String>,
    #[diesel(sql_type = Nullable<Text>, column_name = "Result")]
    result: Option<String>,
    #[diesel(sql_type = Nullable<Text>, column_name = "ECO")]
    eco: Option<String>,
    #[diesel(sql_type = Nullable<Text>, column_name = "TimeControl")]
    time_control: Option<String>,
    #[diesel(sql_type = Integer, column_name = "SiteID")]
    site: i32,
    #[diesel(sql_type = Nullable<Text>, column_name = "SiteName")]
    site_name: Option<String>,
    #[diesel(sql_type = Nullable<Text>, column_name = "UTCTime")]
    time: Option<String>,
    #[diesel(sql_type = Nullable<Text>, column_name = "Annotator")]
    annotator: Option<String>,
}

impl FullGame {
    fn side(&self, white: bool) -> Side {
        let (player, fide_id, rating) = if white {
            (self.white, self.white_fide, self.white_elo)
        } else {
            (self.black, self.black_fide, self.black_elo)
        };
        Side {
            player,
            fide: positive(fide_id).map(i64::from),
            elo: positive(rating),
        }
    }

    /// The provider's game this row is, with what the pass already knows about it.
    fn provider_game(&self, known: &ProviderGames) -> ProviderGame {
        let mut named = known.get(&self.id).cloned().unwrap_or_default();
        named.learn(&ProviderGame::of(
            self.site_name.as_deref(),
            self.time.as_deref(),
        ));
        named
    }
}

/// Provider games by row id, beyond what the rows themselves say: the ids an account download
/// recorded, and what merged copies said.
type ProviderGames = HashMap<i32, ProviderGame>;

#[derive(QueryableByName)]
struct AccountGame {
    #[diesel(sql_type = Integer, column_name = "GameID")]
    game: i32,
    #[diesel(sql_type = Text, column_name = "Provider")]
    provider: String,
    #[diesel(sql_type = Text, column_name = "ProviderGameID")]
    provider_game: String,
}

/// The provider game ids an account download recorded; other databases have no such table.
fn load_account_games(db: &mut SqliteConnection) -> Result<ProviderGames, Error> {
    let tables = sql_query(
        "SELECT COUNT(*) AS count FROM sqlite_master \
         WHERE type = 'table' AND name = 'AccountProviderGames'",
    )
    .get_result::<CountRow>(db)?
    .count;
    let mut games = ProviderGames::new();
    if tables > 0 {
        for row in sql_query("SELECT GameID, Provider, ProviderGameID FROM AccountProviderGames")
            .load::<AccountGame>(db)?
        {
            games
                .entry(row.game)
                .or_default()
                .set_id(&row.provider, row.provider_game);
        }
    }
    Ok(games)
}

const FULL_GAME_COLUMNS: &str = "ID, WhiteID, BlackID, WhiteFideID, BlackFideID, WhiteElo, \
     BlackElo, Date, FEN, COALESCE(Moves, X'') AS Moves, EventID, Round, Result, ECO, TimeControl, \
     SiteID, (SELECT Name FROM Sites WHERE Sites.ID = Games.SiteID) AS SiteName, UTCTime, \
     Annotator";

#[derive(QueryableByName)]
struct NamedPlayer {
    #[diesel(sql_type = Integer, column_name = "ID")]
    id: i32,
    #[diesel(sql_type = Nullable<Text>, column_name = "Name")]
    name: Option<String>,
}

#[derive(QueryableByName)]
struct CountRow {
    #[diesel(sql_type = diesel::sql_types::BigInt, column_name = "count")]
    count: i64,
}

/// The game's main line; a damaged stream fails the pass with the game named.
fn mainline_of(
    moves: &[u8],
    game: i32,
    cancellation: &CancellationToken,
) -> Result<Vec<u8>, Error> {
    match try_iter_mainline_move_bytes_cancellable(moves, cancellation) {
        Ok(bytes) => Ok(bytes.collect()),
        Err(Error::Cancellation) => Err(Error::Cancellation),
        Err(error) => Err(Error::InvalidInput(format!(
            "game {game} has a damaged move stream ({error})"
        ))),
    }
}

/// The start position as the rule compares it: the standard start and NULL are one.
fn start_key(fen: Option<&str>) -> &str {
    match fen {
        None | Some("") => "",
        Some(fen) if fen == crate::db::merge::STANDARD_START_FEN => "",
        Some(fen) => fen,
    }
}

fn hash_of(parts: impl Hash) -> u64 {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    parts.hash(&mut hasher);
    hasher.finish()
}

/// Name keys of every player row, interned; per row the key without and with a FIDE id (only the
/// latter drops Lumbra's namesake number).
struct Names {
    keys: Vec<String>,
    index: HashMap<String, u32>,
    rows: HashMap<i32, (u32, u32)>,
}

impl Names {
    fn intern(&mut self, key: String) -> u32 {
        if let Some(found) = self.index.get(&key) {
            return *found;
        }
        let position = self.keys.len() as u32;
        self.index.insert(key.clone(), position);
        self.keys.push(key);
        position
    }

    fn load(players: &[(i32, String)]) -> Self {
        let mut names = Names {
            keys: vec![String::new()],
            index: HashMap::from([(String::new(), 0)]),
            rows: HashMap::new(),
        };
        for (id, name) in players {
            let plain = clean_player_name(name, false).unwrap_or_else(|| name.clone());
            let with_id = clean_player_name(name, true).unwrap_or_else(|| name.clone());
            let plain = names.intern(name_key(&plain));
            let with_id = names.intern(name_key(&with_id));
            names.rows.insert(*id, (plain, with_id));
        }
        names
    }

    fn key(&self, player: i32, has_fide: bool) -> &str {
        match self.rows.get(&player) {
            Some((plain, with_id)) => &self.keys[*if has_fide { with_id } else { plain } as usize],
            None => "",
        }
    }

    fn key_index(&self, player: i32, has_fide: bool) -> u32 {
        self.rows
            .get(&player)
            .map(|(plain, with_id)| if has_fide { *with_id } else { *plain })
            .unwrap_or(0)
    }
}

/// One side of a game: the player row, the FIDE id and the rating.
#[derive(Clone, Copy)]
struct Side {
    player: i32,
    fide: Option<i64>,
    elo: Option<i32>,
}

impl Side {
    fn name_key<'a>(&self, names: &'a Names) -> &'a str {
        names.key(self.player, self.fide.is_some())
    }

    fn person<'a>(&self, names: &'a Names) -> SidePlayer<'a> {
        SidePlayer {
            player: self.player,
            fide_id: self.fide,
            name_key: self.name_key(names),
        }
    }

    fn evidence<'a>(&self, names: &'a Names) -> EvidenceSide<'a> {
        EvidenceSide {
            player: self.player,
            name_key: self.name_key(names),
            fide_id: self.fide,
            rating: self.elo,
        }
    }

    /// The player as a key: the FIDE id, else the name key.
    fn key(&self, names: &Names) -> (i64, u32) {
        match self.fide {
            Some(fide_id) => (fide_id, u32::MAX),
            None => (0, names.key_index(self.player, false)),
        }
    }
}

/// The merged side of a group of sides of one colour (the website's `_merge_side`): the most
/// common FIDE id and the first side carrying it, else the side with the longest name key; the
/// rating of the first side that is the same person. Sides are in fill order, at least one.
fn merge_side(sides: &[Side], names: &Names) -> Side {
    let mut counts: Vec<(i64, usize)> = Vec::new();
    for fide_id in sides.iter().filter_map(|side| side.fide) {
        match counts.iter_mut().find(|(id, _)| *id == fide_id) {
            Some(entry) => entry.1 += 1,
            None => counts.push((fide_id, 1)),
        }
    }
    // `Counter.most_common(1)`: the highest count, the first seen on a tie.
    let common = counts
        .iter()
        .fold(None::<(i64, usize)>, |best, (id, count)| match best {
            Some((_, best_count)) if best_count >= *count => best,
            _ => Some((*id, *count)),
        });
    let mut best = sides[0];
    match common {
        Some((fide_id, _)) => {
            if let Some(side) = sides.iter().find(|side| side.fide == Some(fide_id)) {
                best = *side;
            }
        }
        None => {
            for side in sides {
                if side.name_key(names).len() > best.name_key(names).len() {
                    best = *side;
                }
            }
        }
    }
    let person = best.person(names);
    let elo = best.elo.or_else(|| {
        sides
            .iter()
            .filter(|side| same_person(&person, &side.person(names)))
            .find_map(|side| side.elo)
    });
    Side { elo, ..best }
}

/// A stage-1 game: one or more copies with identical moves, as the rule sees them merged.
#[derive(Clone, Copy)]
struct Merged {
    date: Option<(i64, i64)>,
    white: Side,
    black: Side,
}

impl Merged {
    fn single(record: &Record) -> Self {
        Merged {
            date: record.date(),
            white: record.side(true),
            black: record.side(false),
        }
    }
}

/// The stage-1 games with more than one copy, by root position; every other root is the record
/// itself, so a database's millions of single games cost no entry.
#[derive(Default)]
struct StageOne {
    /// All positions of the group, the root first.
    members: HashMap<u32, Vec<u32>>,
    merged: HashMap<u32, Merged>,
}

impl StageOne {
    fn collect(records: &[Record], groups: &mut Groups, names: &Names) -> Self {
        let mut members: HashMap<u32, Vec<u32>> = HashMap::new();
        for position in 0..records.len() as u32 {
            let root = groups.root(position);
            if root != position {
                members
                    .entry(root)
                    .or_insert_with(|| vec![root])
                    .push(position);
            }
        }
        let merged = members
            .iter()
            .map(|(root, list)| (*root, merged_records(records, list, names)))
            .collect();
        StageOne { members, merged }
    }

    fn game(&self, records: &[Record], root: u32) -> Merged {
        self.merged
            .get(&root)
            .copied()
            .unwrap_or_else(|| Merged::single(&records[root as usize]))
    }

    /// The group's positions, the root first.
    fn list(&self, root: u32) -> Vec<u32> {
        self.members
            .get(&root)
            .cloned()
            .unwrap_or_else(|| vec![root])
    }
}

/// The sides of one colour of several records, in order.
fn record_sides(records: &[Record], list: &[u32], white: bool) -> Vec<Side> {
    list.iter()
        .map(|position| records[*position as usize].side(white))
        .collect()
}

fn merged_records(records: &[Record], list: &[u32], names: &Names) -> Merged {
    let date = list
        .iter()
        .map(|position| records[*position as usize].date())
        // The most precise date: a day, then a month, then a year; the first on a tie.
        .min_by_key(|date| match date {
            Some((first, last)) if first == last => 0,
            Some((first, last)) if last - first <= 31 => 1,
            Some(_) => 2,
            None => 3,
        })
        .flatten();
    Merged {
        date,
        white: merge_side(&record_sides(records, list, true), names),
        black: merge_side(&record_sides(records, list, false), names),
    }
}

fn id_list(ids: &[i32]) -> String {
    ids.iter().map(i32::to_string).collect::<Vec<_>>().join(",")
}

fn load_full_games(
    db: &mut SqliteConnection,
    ids: &[i32],
) -> Result<HashMap<i32, FullGame>, Error> {
    let mut games = HashMap::with_capacity(ids.len());
    for chunk in ids.chunks(ID_CHUNK) {
        let list = id_list(chunk);
        for game in sql_query(format!(
            "SELECT {FULL_GAME_COLUMNS} FROM Games WHERE ID IN ({list})"
        ))
        .load::<FullGame>(db)?
        {
            games.insert(game.id, game);
        }
    }
    Ok(games)
}

fn delete_games(db: &mut SqliteConnection, ids: &[i32]) -> Result<(), Error> {
    for chunk in ids.chunks(ID_CHUNK) {
        let list = id_list(chunk);
        db.batch_execute(&format!("DELETE FROM Games WHERE ID IN ({list})"))?;
    }
    Ok(())
}

/// Stores cleaned player names (`Build` only). Returns the rows whose name is a placeholder.
fn clean_player_rows(
    db: &mut SqliteConnection,
    players: &mut Vec<(i32, String)>,
    report: &mut CleanupReport,
) -> Result<HashSet<i32>, Error> {
    let mut placeholders = HashSet::new();
    let mut by_name: HashMap<String, i32> = players
        .iter()
        .map(|(id, name)| (name.clone(), *id))
        .collect();
    let mut kept = Vec::with_capacity(players.len());
    for (id, name) in players.drain(..) {
        let Some(cleaned) = settled_player_name(&name) else {
            placeholders.insert(id);
            kept.push((id, name));
            continue;
        };
        if cleaned == name {
            kept.push((id, name));
            continue;
        }
        // A settled name is never renamed again, so the row that already has it stays.
        match by_name.get(&cleaned).copied() {
            Some(target) if target != id => {
                sql_query("UPDATE Games SET WhiteID = ? WHERE WhiteID = ?")
                    .bind::<Integer, _>(target)
                    .bind::<Integer, _>(id)
                    .execute(db)?;
                sql_query("UPDATE Games SET BlackID = ? WHERE BlackID = ?")
                    .bind::<Integer, _>(target)
                    .bind::<Integer, _>(id)
                    .execute(db)?;
                report.players_joined += 1;
            }
            _ => {
                sql_query("UPDATE Players SET Name = ?, SortName = ? WHERE ID = ?")
                    .bind::<Text, _>(&cleaned)
                    .bind::<Text, _>(sort_name(&cleaned))
                    .bind::<Integer, _>(id)
                    .execute(db)?;
                by_name.remove(&name);
                by_name.insert(cleaned.clone(), id);
                kept.push((id, cleaned));
                report.players_renamed += 1;
            }
        }
    }
    *players = kept;
    Ok(placeholders)
}

/// Applies the rule to every game of `db` inside the caller's transaction, then removes the
/// players, events and sites no game uses any more. `last_base_game` is the highest game id of a
/// merge's base database, whose tournament names are preferred. `progress` receives (done, total)
/// steps.
pub(crate) fn clean_database(
    db: &mut SqliteConnection,
    mode: CleanupMode,
    last_base_game: Option<i32>,
    cancellation: &CancellationToken,
    progress: &mut dyn FnMut(u64, u64),
) -> Result<CleanupReport, Error> {
    let mut report = CleanupReport::default();
    let total_games = sql_query("SELECT COUNT(*) AS count FROM Games")
        .get_result::<CountRow>(db)?
        .count
        .max(0) as u64;
    report.games_before = total_games;
    // Five steps per game: scan, the first round's stage 1, stage 2 and merging, further rounds.
    let total_steps = total_games.saturating_mul(5).max(1);

    let mut players: Vec<(i32, String)> = sql_query("SELECT ID, Name FROM Players WHERE ID != 0")
        .load::<NamedPlayer>(db)?
        .into_iter()
        .filter_map(|row| row.name.map(|name| (row.id, name)))
        .collect();
    let placeholders = if mode == CleanupMode::Build {
        clean_player_rows(db, &mut players, &mut report)?
    } else {
        HashSet::new()
    };
    let names = Names::load(&players);

    // Scan: one compact record per usable game.
    let mut records: Vec<Record> = Vec::with_capacity(total_games as usize);
    let mut dropped: Vec<i32> = Vec::new();
    let mut base_events: HashSet<i32> = HashSet::new();
    {
        let rows = sql_query(
            "SELECT ID, EventID, WhiteID, BlackID, WhiteFideID, BlackFideID, WhiteElo, BlackElo, \
             Date, FEN, COALESCE(Moves, X'') AS Moves FROM Games ORDER BY ID",
        )
        .load_iter::<ScannedGame, DefaultLoadingMode>(db)?;
        for (position, row) in rows.enumerate() {
            if position % CHECK_INTERVAL == 0 {
                if cancellation.is_cancelled() {
                    return Err(Error::Cancellation);
                }
                progress(position as u64, total_steps);
            }
            let game = row?;
            let mainline = mainline_of(&game.moves, game.id, cancellation)?;
            let start = start_key(game.fen.as_deref());
            if mode == CleanupMode::Build {
                let reason = if game.white == 0 || game.black == 0 {
                    Some(&mut report.dropped_absent_player)
                } else if placeholders.contains(&game.white) || placeholders.contains(&game.black) {
                    Some(&mut report.dropped_placeholder_player)
                } else if !start.is_empty() {
                    Some(&mut report.dropped_set_up_position)
                } else if mainline.is_empty() {
                    Some(&mut report.dropped_no_moves)
                } else {
                    None
                };
                if let Some(count) = reason {
                    *count += 1;
                    dropped.push(game.id);
                    continue;
                }
            }
            let date = date_interval(game.date.as_deref());
            let opening_end = mainline.len().min(DUPLICATE_MIN_PLIES);
            let mut record = Record {
                id: game.id,
                event: game.event,
                white: game.white,
                black: game.black,
                white_fide: positive(game.white_fide).unwrap_or(0),
                black_fide: positive(game.black_fide).unwrap_or(0),
                white_elo: stored_elo(game.white_elo),
                black_elo: stored_elo(game.black_elo),
                first_day: i32::MIN,
                span: 0,
                line: hash_of((start, &mainline)),
                opening: hash_of((start, &mainline[..opening_end])) as u32,
            };
            record.set_date(date);
            if last_base_game.is_some_and(|last| game.id <= last) {
                base_events.insert(game.event);
            }
            records.push(record);
        }
    }

    delete_games(db, &dropped)?;
    drop(dropped);

    let mut merged_events = MergedEvents::default();
    let mut provider_games = load_account_games(db)?;
    let mut round = 0;
    loop {
        // The first round fills three steps, the second one step; the few after it are short.
        let mut round_progress = |done: u64| match round {
            0 => progress(total_games + done, total_steps),
            1 => progress(total_games * 4 + done / 3, total_steps),
            _ => {}
        };
        let removed = clean_round(
            db,
            &mut records,
            &names,
            mode,
            total_games,
            cancellation,
            &mut round_progress,
            &mut merged_events,
            &mut provider_games,
            &mut report,
        )?;
        if !removed {
            break;
        }
        round += 1;
    }

    if mode == CleanupMode::Build {
        report.tournament_games_moved =
            unify_tournaments(db, &records, &merged_events, &base_events, cancellation)?;
    }

    crate::db::deletion::delete_orphaned_data(db)?;
    report.games_after = sql_query("SELECT COUNT(*) AS count FROM Games")
        .get_result::<CountRow>(db)?
        .count
        .max(0) as u64;
    progress(total_steps, total_steps);
    Ok(report)
}

/// What one round changes, by record position.
#[derive(Default)]
struct Changes {
    removed: HashSet<u32>,
    /// Survivors with the event, date and sides they now store.
    survivors: Vec<(u32, i32, Merged)>,
}

/// One round of both stages over `records`: merges or drops what it finds in the database and in
/// `records` alike. Returns whether it removed a game. `progress` receives up to three steps per
/// game of the database.
#[allow(clippy::too_many_arguments)] // The pass's shared state.
fn clean_round(
    db: &mut SqliteConnection,
    records: &mut Vec<Record>,
    names: &Names,
    mode: CleanupMode,
    total_games: u64,
    cancellation: &CancellationToken,
    progress: &mut dyn FnMut(u64),
    merged_events: &mut MergedEvents,
    provider_games: &mut ProviderGames,
    report: &mut CleanupReport,
) -> Result<bool, Error> {
    progress(0);
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    // Only the last round says which annotated copies stay.
    report.annotated_copies_kept = 0;
    let mut groups = Groups::new(records.len());

    // Stage 1: identical main lines from one start position.
    {
        let mut order: Vec<u32> = (0..records.len() as u32).collect();
        order.sort_unstable_by_key(|position| records[*position as usize].line);
        let mut done = 0;
        for same_line in
            order.chunk_by(|a, b| records[*a as usize].line == records[*b as usize].line)
        {
            join_copies(
                db,
                records,
                same_line,
                names,
                cancellation,
                &mut groups,
                &StageOne::default(),
                provider_games,
            )?;
            let before = done;
            done += same_line.len();
            if before / CHECK_INTERVAL != done / CHECK_INTERVAL {
                progress(done as u64);
            }
        }
    }
    let stage_one = StageOne::collect(records, &mut groups, names);

    // Stage 2: start position, linked players and the first 20 plies. A game whose two sides
    // link to one player is self-play; one whose sides are one player without the links (father
    // and son sharing a name) is checked once its group is final.
    let mut self_play: Vec<u32> = Vec::new();
    let mut same_names: Vec<u32> = Vec::new();
    let mut stage_two: Vec<(u64, u32)> = Vec::new();
    {
        let linker = player_linker(records, &groups, &stage_one, names);
        let linked_key = |side: &Side, year: Option<i32>| -> (i64, u32) {
            match linker.link(&side.evidence(names), year) {
                Some(fide_id) => (fide_id, u32::MAX),
                None => side.key(names),
            }
        };
        for root in (0..records.len() as u32).filter(|position| groups.is_root(*position)) {
            let game = stage_one.game(records, root);
            let year = year_of(game.date);
            let (white, black) = (linked_key(&game.white, year), linked_key(&game.black, year));
            if mode == CleanupMode::Build {
                if white == black {
                    self_play.push(root);
                    continue;
                }
                if game.white.key(names) == game.black.key(names) {
                    same_names.push(root);
                }
            }
            let record = records[root as usize];
            stage_two.push((hash_of((record.opening, white, black)), root));
        }
    }
    progress(total_games);
    stage_two.sort_unstable();
    let mut done = 0;
    for same_players in stage_two.chunk_by(|a, b| a.0 == b.0) {
        let roots: Vec<u32> = same_players.iter().map(|(_, root)| *root).collect();
        join_copies(
            db,
            records,
            &roots,
            names,
            cancellation,
            &mut groups,
            &stage_one,
            provider_games,
        )?;
        let before = done;
        done += roots.len();
        if before / CHECK_INTERVAL != done / CHECK_INTERVAL {
            progress(total_games + done as u64);
        }
    }
    drop(stage_two);

    // Self-play games never reached stage 2, so their group is the stage-1 one.
    let mut changes = Changes::default();
    for root in &self_play {
        let list = stage_one.list(*root);
        report.dropped_same_player += list.len() as u64;
        changes.removed.extend(list);
    }
    let self_play: HashSet<u32> = self_play.into_iter().collect();

    // The final groups with more than one record, and the single games still to be checked.
    let mut final_groups: BTreeMap<u32, Vec<u32>> = same_names
        .into_iter()
        .map(|root| (groups.root(root), Vec::new()))
        .collect();
    for position in 0..records.len() as u32 {
        let root = groups.root(position);
        if root != position {
            final_groups.entry(root).or_default().push(position);
        }
    }
    let mut stage_one_root: HashMap<u32, u32> = HashMap::new();
    for (root, list) in &stage_one.members {
        for position in list {
            stage_one_root.insert(*position, *root);
        }
    }
    drop(stage_one);
    progress(total_games * 2);
    // Also without a group to merge: the last round has none.
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    let group_count = final_groups.len() as u64;
    for (finished, (root, rest)) in final_groups.into_iter().enumerate() {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        if finished % CHECK_INTERVAL == 0 {
            let share = total_games * finished as u64 / group_count;
            progress(total_games * 2 + share);
        }
        if self_play.contains(&root) {
            continue;
        }
        let list: Vec<u32> = std::iter::once(root).chain(rest).collect();
        if mode == CleanupMode::Build {
            // The website's second self-play check, on the merged sides of the final group.
            let merged = merged_records(records, &list, names);
            if merged.white.key(names) == merged.black.key(names) {
                report.dropped_same_player += list.len() as u64;
                changes.removed.extend(list);
                continue;
            }
        }
        if list.len() > 1 {
            merge_group(
                db,
                records,
                &list,
                &stage_one_root,
                names,
                cancellation,
                &mut changes,
                merged_events,
                provider_games,
                report,
            )?;
        }
    }

    let ids: Vec<i32> = changes
        .removed
        .iter()
        .map(|position| records[*position as usize].id)
        .collect();
    delete_games(db, &ids)?;
    for (position, event, merged) in &changes.survivors {
        let record = &mut records[*position as usize];
        record.event = *event;
        record.set(merged);
    }
    let mut position = 0;
    records.retain(|_| {
        position += 1;
        !changes.removed.contains(&(position - 1))
    });
    Ok(!changes.removed.is_empty())
}

/// What the stage-1 games say about which name belongs to which FIDE id.
fn player_linker(
    records: &[Record],
    groups: &Groups,
    stage_one: &StageOne,
    names: &Names,
) -> PlayerLinker {
    let roots = || (0..records.len() as u32).filter(|position| groups.is_root(*position));
    let mut evidence = IdentityEvidence::default();
    for root in roots() {
        let game = stage_one.game(records, root);
        let year = year_of(game.date);
        for (white, best) in [(true, game.white), (false, game.black)] {
            if best.fide.is_none() {
                continue;
            }
            let sides: Vec<EvidenceSide<'_>> = record_sides(records, &stage_one.list(root), white)
                .iter()
                .map(|side| side.evidence(names))
                .collect();
            evidence.add_copies(&best.evidence(names), &sides, year);
        }
    }
    let mut linker = PlayerLinker::new(evidence);
    let mut verdicts = HashMap::new();
    for root in roots() {
        let game = stage_one.game(records, root);
        let year = year_of(game.date);
        for side in [game.white, game.black] {
            linker.count_verdict(&mut verdicts, &side.evidence(names), year);
        }
    }
    linker.accept_consistent_names(&verdicts);
    linker
}

/// Reads the games of `positions` (records in stage 1, with an empty `stage_one`; stage-1 roots
/// in stage 2) and joins the ones the rule calls copies. Only games of one start position are
/// ever compared. A joined group's root learns the provider game its copies name, because stage 2
/// reads the root alone.
#[allow(clippy::too_many_arguments)] // The pass's shared state.
fn join_copies(
    db: &mut SqliteConnection,
    records: &[Record],
    positions: &[u32],
    names: &Names,
    cancellation: &CancellationToken,
    groups: &mut Groups,
    stage_one: &StageOne,
    provider_games: &mut ProviderGames,
) -> Result<(), Error> {
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    if positions.len() < 2 {
        return Ok(());
    }
    let ids: Vec<i32> = positions.iter().map(|p| records[*p as usize].id).collect();
    let games = load_full_games(db, &ids)?;
    // Start position → (record position, game, main line).
    type SameStart<'a> = Vec<(u32, &'a FullGame, Vec<u8>)>;
    let mut by_start: HashMap<String, SameStart<'_>> = HashMap::new();
    for position in positions {
        let record = &records[*position as usize];
        let Some(game) = games.get(&record.id) else {
            continue;
        };
        let mainline = mainline_of(&game.moves, game.id, cancellation)?;
        by_start
            .entry(start_key(game.fen.as_deref()).to_owned())
            .or_default()
            .push((*position, game, mainline));
    }
    for same_start in by_start.values() {
        if same_start.len() < 2 {
            continue;
        }
        let date_texts: Vec<Option<String>> = same_start
            .iter()
            .map(|(_, game, _)| SignatureField::Date.normalize(&game.date))
            .collect();
        let copies: Vec<Copy<'_>> = same_start
            .iter()
            .zip(&date_texts)
            .map(|((position, game, mainline), date_text)| {
                let stage = stage_one.game(records, *position);
                Copy {
                    mainline,
                    stored: &game.moves,
                    date: stage.date,
                    date_text: date_text.as_deref(),
                    white: stage.white.person(names),
                    black: stage.black.person(names),
                    provider_game: game.provider_game(provider_games),
                }
            })
            .collect();
        for group in group_copies(&copies, cancellation)? {
            if group.len() < 2 {
                continue;
            }
            for pair in group.windows(2) {
                groups.join(same_start[pair[0]].0, same_start[pair[1]].0);
            }
            let mut named = ProviderGame::default();
            for index in &group {
                named.learn(&copies[*index].provider_game);
            }
            let root = groups.root(same_start[group[0]].0);
            remember_provider_game(provider_games, [records[root as usize].id], &named);
        }
    }
    Ok(())
}

/// Notes for rows of one game which provider's game it is, when that is known.
fn remember_provider_game(
    provider_games: &mut ProviderGames,
    ids: impl IntoIterator<Item = i32>,
    named: &ProviderGame,
) {
    if *named != ProviderGame::default() {
        provider_games.extend(ids.into_iter().map(|id| (id, named.clone())));
    }
}

fn is_decisive(result: Option<&str>) -> bool {
    matches!(result, Some("1-0" | "0-1" | "1/2-1/2"))
}

fn present(value: &Option<String>) -> bool {
    value
        .as_deref()
        .is_some_and(|value| !value.trim().is_empty())
}

/// Whether a stored start time is one, not empty or a placeholder such as `??:??:??`.
fn is_known_time(time: &Option<String>) -> bool {
    present(time) && !time.as_deref().is_some_and(|time| time.contains('?'))
}

/// One copy while its group is merged.
struct Version {
    /// Its record.
    position: u32,
    game: FullGame,
    /// Length of the main line.
    plies: usize,
    annotations: BTreeSet<(usize, Vec<u8>)>,
}

/// What a stored move stream holds besides its main line: every comment, NAG and whole variation
/// as stored, with the ply it stands at.
fn annotations_of(moves: &[u8]) -> Result<BTreeSet<(usize, Vec<u8>)>, Error> {
    let mut found = BTreeSet::new();
    let (mut ply, mut cursor, mut depth, mut variation_start) = (0, 0, 0usize, 0);
    while cursor < moves.len() {
        let start = cursor;
        cursor += 1;
        match moves[start] {
            VARIATION_START_MARKER => {
                if depth == 0 {
                    variation_start = start;
                }
                depth += 1;
            }
            VARIATION_END_MARKER => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    found.insert((ply, moves[variation_start..cursor].to_vec()));
                }
            }
            marker @ (COMMENT_MARKER | NAG_MARKER) => {
                if marker == COMMENT_MARKER {
                    read_comment(moves, &mut cursor)?;
                } else {
                    skip_nag(moves, &mut cursor)?;
                }
                if depth == 0 {
                    found.insert((ply, moves[start..cursor].to_vec()));
                }
            }
            _ if depth == 0 => ply += 1,
            _ => {}
        }
    }
    Ok(found)
}

/// Merges one final group: chooses survivors, fills them from the copies they absorb, and
/// queues the absorbed copies for removal. Nothing a copy says is lost: a survivor absorbs only
/// copies whose main line is no longer than its own, whose annotations it has as well and whose
/// scoresheet photos it has or can take within the photo limit.
#[allow(clippy::too_many_arguments)] // The pass's shared state for one group.
fn merge_group(
    db: &mut SqliteConnection,
    records: &[Record],
    list: &[u32],
    stage_one_root: &HashMap<u32, u32>,
    names: &Names,
    cancellation: &CancellationToken,
    changes: &mut Changes,
    merged_events: &mut MergedEvents,
    provider_games: &mut ProviderGames,
    report: &mut CleanupReport,
) -> Result<(), Error> {
    // Records are in row-id order, so the list is too.
    let ids: Vec<i32> = list.iter().map(|p| records[*p as usize].id).collect();
    let mut games = load_full_games(db, &ids)?;
    let photos = crate::db::load_scoresheet_photos_for_games(db, &ids, cancellation)?;
    let root_of = |position: &u32| *stage_one_root.get(position).unwrap_or(position);
    let mut remaining: Vec<Version> = Vec::with_capacity(ids.len());
    let mut named = ProviderGame::default();
    for (position, id) in list.iter().zip(&ids) {
        if let Some(game) = games.remove(id) {
            let plies = mainline_of(&game.moves, *id, cancellation)?.len();
            let annotations = annotations_of(&game.moves)?;
            named.learn(&game.provider_game(provider_games));
            remaining.push(Version {
                position: *position,
                game,
                plies,
                annotations,
            });
        }
    }
    // A survivor keeps its own site, so its row may not say what an absorbed copy said.
    remember_provider_game(provider_games, ids.iter().copied(), &named);
    let (mut kept, mut annotated_kept) = (0, 0);
    while !remaining.is_empty() {
        // The survivor: a photo copy, else the most annotated one, else the longest main line;
        // the lowest row id on a tie.
        let rank = |version: &Version| {
            (
                photos.contains_key(&version.game.id),
                version.annotations.len(),
                version.plies,
            )
        };
        let mut best = 0;
        for position in 1..remaining.len() {
            if rank(&remaining[position]) > rank(&remaining[best]) {
                best = position;
            }
        }
        let survivor = remaining.remove(best);
        let own_photos = photos.get(&survivor.game.id);
        let mut united_photos = own_photos.cloned();
        let (mut absorbed, mut others) = (Vec::new(), Vec::new());
        for copy in remaining {
            let united = (copy.plies <= survivor.plies
                && copy.annotations.is_subset(&survivor.annotations))
            .then(|| unite_photos(united_photos.as_deref(), photos.get(&copy.game.id)))
            .flatten();
            match united {
                Some(united) => {
                    united_photos = united;
                    absorbed.push(copy);
                }
                None => others.push(copy),
            }
        }
        remaining = others;
        kept += 1;
        annotated_kept += u64::from(!survivor.annotations.is_empty());
        if absorbed.is_empty() {
            continue;
        }
        let (event, merged) = fill_survivor(db, &survivor.game, &absorbed, names)?;
        if let Some(united) = united_photos.filter(|united| Some(united) != own_photos) {
            crate::db::upsert_scoresheet_photos(db, survivor.game.id, &united)?;
        }
        changes.survivors.push((survivor.position, event, merged));
        for copy in &absorbed {
            merged_events.absorb(
                (survivor.game.id, survivor.game.event),
                (copy.game.id, copy.game.event),
            );
            if root_of(&copy.position) == root_of(&survivor.position) {
                report.merged_same_moves += 1;
            } else {
                report.merged_other_ending += 1;
            }
            changes.removed.insert(copy.position);
        }
    }
    // More than one row left: annotated versions that each say something of their own.
    if kept > 1 {
        report.annotated_copies_kept += annotated_kept;
    }
    Ok(())
}

/// The survivor's scoresheet photos after it absorbs a copy carrying `copy`: its own ids first,
/// then the copy's ids it lacks, in their order. `None` when the copy cannot be absorbed without
/// losing a photo: the union would pass the per-game limit, or either value is not a valid photo
/// list (a value written outside Studio is never rewritten, so such a copy stays apart unless it
/// matches the survivor's exactly).
fn unite_photos(survivor: Option<&str>, copy: Option<&String>) -> Option<Option<String>> {
    let Some(copy) = copy else {
        return Some(survivor.map(str::to_owned));
    };
    if survivor == Some(copy.as_str()) {
        return Some(Some(copy.clone()));
    }
    let copy = validate_scoresheet_photos_tag(copy)?;
    let mut united: Vec<&str> = match survivor {
        Some(own) => validate_scoresheet_photos_tag(own)?.split(',').collect(),
        None => Vec::new(),
    };
    for id in copy.split(',') {
        if !united.contains(&id) {
            united.push(id);
        }
    }
    (united.len() <= MAX_SCORESHEET_PHOTOS).then(|| Some(united.join(",")))
}

/// Fills what the survivor lacks from the copies it absorbs (the website's `merge_copies`):
/// result, the most precise date, event, site, round, ECO, time control, annotator, the start time
/// of a copy with that date, and per side the player row, FIDE id and rating of the merged side.
/// Its moves stay as they are. Returns the event, date
/// and sides now stored.
fn fill_survivor(
    db: &mut SqliteConnection,
    survivor: &FullGame,
    absorbed: &[Version],
    names: &Names,
) -> Result<(i32, Merged), Error> {
    let ordered: Vec<&FullGame> = std::iter::once(survivor)
        .chain(absorbed.iter().map(|copy| &copy.game))
        .collect();
    let result = ordered
        .iter()
        .find(|game| is_decisive(game.result.as_deref()))
        .map(|game| game.result.clone())
        .unwrap_or_else(|| survivor.result.clone());
    let date = ordered
        .iter()
        .min_by_key(|game| date_precision_rank(game.date.as_deref()))
        .and_then(|game| game.date.clone());
    let event = ordered
        .iter()
        .map(|game| game.event)
        .find(|event| *event != 0)
        .unwrap_or(survivor.event);
    let site = ordered
        .iter()
        .find(|game| SignatureField::Site.normalize(&game.site_name).is_some())
        .map_or(survivor.site, |game| game.site);
    // Another day's time would name a moment at which nobody played.
    let date_text = SignatureField::Date.normalize(&date);
    let time = if is_known_time(&survivor.time) {
        survivor.time.clone()
    } else {
        ordered
            .iter()
            .find(|game| {
                is_known_time(&game.time) && SignatureField::Date.normalize(&game.date) == date_text
            })
            .map_or_else(|| survivor.time.clone(), |game| game.time.clone())
    };
    let round = ordered
        .iter()
        .find_map(|game| SignatureField::Round.normalize(&game.round))
        .or_else(|| survivor.round.clone());
    let eco = ordered
        .iter()
        .find(|game| present(&game.eco))
        .and_then(|game| game.eco.clone());
    let time_control = ordered
        .iter()
        .find(|game| present(&game.time_control))
        .and_then(|game| game.time_control.clone());
    let annotator = ordered
        .iter()
        .find(|game| present(&game.annotator))
        .and_then(|game| game.annotator.clone());
    let side = |white: bool| -> Side {
        let sides: Vec<Side> = ordered.iter().map(|game| game.side(white)).collect();
        merge_side(&sides, names)
    };
    let (mut white, mut black) = (side(true), side(false));
    white.elo = white.elo.or(survivor.white_elo);
    black.elo = black.elo.or(survivor.black_elo);
    let merged = Merged {
        date: date_interval(date.as_deref()),
        white,
        black,
    };
    sql_query(
        "UPDATE Games SET Result = ?, Date = ?, EventID = ?, Round = ?, ECO = ?, \
         TimeControl = ?, WhiteID = ?, WhiteFideID = ?, WhiteElo = ?, BlackID = ?, \
         BlackFideID = ?, BlackElo = ?, SiteID = ?, UTCTime = ?, Annotator = ? WHERE ID = ?",
    )
    .bind::<Nullable<Text>, _>(result)
    .bind::<Nullable<Text>, _>(date)
    .bind::<Integer, _>(event)
    .bind::<Nullable<Text>, _>(round)
    .bind::<Nullable<Text>, _>(eco)
    .bind::<Nullable<Text>, _>(time_control)
    .bind::<Integer, _>(white.player)
    .bind::<Nullable<Integer>, _>(white.fide.and_then(|id| i32::try_from(id).ok()))
    .bind::<Nullable<Integer>, _>(white.elo)
    .bind::<Integer, _>(black.player)
    .bind::<Nullable<Integer>, _>(black.fide.and_then(|id| i32::try_from(id).ok()))
    .bind::<Nullable<Integer>, _>(black.elo)
    .bind::<Integer, _>(site)
    .bind::<Nullable<Text>, _>(time)
    .bind::<Nullable<Text>, _>(annotator)
    .bind::<Integer, _>(survivor.id)
    .execute(db)?;
    Ok((event, merged))
}
