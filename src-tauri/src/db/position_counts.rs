//! Position counts that survive a restart (`search_positions_counts`).
//!
//! For one search index identity (the database and its `.ecsi` sidecar, [`SearchIndexIdentity`]),
//! the store keeps per position the moves played from it with their white, draw and black results,
//! exactly as an unfiltered scan counts them. Each database location has one file in the app-owned
//! `position-statistics` directory; a file is used only when it was written for the very identity
//! asked for, by this application version and format version, and passes its checksum. Anything
//! else reads as "nothing stored", and the next write replaces it.
//!
//! Two locks: `maps` guards only the loaded maps and is never held across file I/O, so
//! `SearchCache::clear` (called from a synchronous command) never waits on the disk; `disk`
//! serializes every read, write and sweep of the directory. Lock order: `disk`, then `maps`. Only a
//! load inserts a map, and a load holds `disk`, so a write (which holds `disk` throughout) never
//! sees its map dropped from memory by another load.

use std::{
    collections::{HashMap, HashSet},
    ffi::{OsStr, OsString},
    io::{Read, Write},
    sync::Arc,
    time::{Duration, SystemTime},
};

use serde::Serialize;
use sha2::{Digest, Sha256};
use specta::Type;
use tokio_util::sync::CancellationToken;

use super::search::ExactPositionIdentity;
use crate::{error::Error, infra::path_authority::AuthorizedDir, SearchIndexIdentity};

/// Bump when the stored fields or the way the scan counts them change (`record_opening`).
const FORMAT_VERSION: u32 = 1;
const MAGIC: &[u8; 4] = b"ECPS";
/// Magic, format version, payload length and the payload's SHA-256.
const HEADER_LEN: usize = 4 + 4 + 8 + 32;
const PAYLOAD_ALIGNMENT: usize = 16;
/// Per database: the estimated in-memory size of the kept counts, about 200,000 positions (the
/// renderer's own bound of reference statistics).
const MAX_DATABASE_BYTES: usize = 64 * 1024 * 1024;
/// A store file longer than this is neither read nor written.
const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;
/// Databases whose counts are held in memory at once (least recently used dropped first).
const LOADED_DATABASES: usize = 2;
/// Store files kept on disk (oldest modification first removed).
const STORED_DATABASES: usize = 4;
/// Entries the directory sweep reads at most.
const SWEEP_LISTING_LIMIT: usize = 1024;
/// A temporary file of an interrupted write is removed once it is this old.
const ORPHAN_TEMP_MIN_AGE: Duration = Duration::from_secs(60 * 60);
const FILE_EXTENSION: &str = ".ecps";

/// One move played from a position (`*` for games that end there) with its results.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Type, rkyv::Archive, rkyv::Serialize, rkyv::Deserialize,
)]
pub struct MoveCounts {
    #[serde(rename = "move")]
    pub move_: String,
    pub white: i32,
    pub draw: i32,
    pub black: i32,
}

impl MoveCounts {
    fn estimated_bytes(&self) -> usize {
        std::mem::size_of::<Self>() + self.move_.capacity()
    }
}

/// The counts of one requested position, in request order.
#[derive(Debug, Clone, Serialize, Type)]
pub struct PositionCountsForFen {
    pub fen: String,
    pub moves: Vec<MoveCounts>,
}

/// A position as stored: the board's six role and two colour bitboards, the side to move, the
/// castling-rights bitboard and the legal en-passant square.
#[derive(Debug, Clone, PartialEq, Eq, rkyv::Archive, rkyv::Serialize, rkyv::Deserialize)]
pub(crate) struct StoredPosition {
    pub(crate) roles: [u64; 6],
    pub(crate) colors: [u64; 2],
    pub(crate) white_to_move: bool,
    pub(crate) castling_rights: u64,
    pub(crate) ep_square: Option<u8>,
}

#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize)]
struct StoredEntry {
    position: StoredPosition,
    moves: Vec<MoveCounts>,
}

#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize)]
struct StoredDatabase {
    identity: SearchIndexIdentity,
    app_version: String,
    entries: Vec<StoredEntry>,
}

#[derive(Clone)]
struct DatabaseCounts {
    identity: SearchIndexIdentity,
    positions: HashMap<ExactPositionIdentity, Vec<MoveCounts>>,
    bytes: usize,
}

impl DatabaseCounts {
    fn empty(identity: SearchIndexIdentity) -> Self {
        Self {
            identity,
            positions: HashMap::new(),
            bytes: 0,
        }
    }

    fn entry_bytes(moves: &[MoveCounts]) -> usize {
        std::mem::size_of::<ExactPositionIdentity>()
            + std::mem::size_of::<Vec<MoveCounts>>()
            + moves.iter().map(MoveCounts::estimated_bytes).sum::<usize>()
    }

    fn insert(&mut self, position: ExactPositionIdentity, moves: Vec<MoveCounts>) {
        self.bytes += Self::entry_bytes(&moves);
        if let Some(previous) = self.positions.insert(position, moves) {
            self.bytes -= Self::entry_bytes(&previous);
        }
    }

    /// Merges `new` under the per-database bound: when it would pass the bound, every position
    /// the request did not ask for (`keep`) is dropped first; when it still would, nothing new is
    /// kept. Returns whether anything changed.
    fn merge(
        &mut self,
        new: Vec<(ExactPositionIdentity, Vec<MoveCounts>)>,
        keep: &HashSet<ExactPositionIdentity>,
        max_bytes: usize,
    ) -> bool {
        let added = new
            .iter()
            .filter(|(position, _)| !self.positions.contains_key(position))
            .map(|(_, moves)| Self::entry_bytes(moves))
            .sum::<usize>();
        let mut changed = false;
        if self.bytes + added > max_bytes {
            let before = self.positions.len();
            self.positions.retain(|position, _| keep.contains(position));
            changed = self.positions.len() != before;
            self.bytes = self
                .positions
                .values()
                .map(|moves| Self::entry_bytes(moves))
                .sum();
            if self.bytes + added > max_bytes {
                return changed;
            }
        }
        for (position, moves) in new {
            self.insert(position, moves);
            changed = true;
        }
        changed
    }
}

/// See the module documentation.
#[derive(Default)]
pub(crate) struct PositionCountsStore {
    /// Loaded maps, least recently used first.
    maps: parking_lot::Mutex<Vec<Arc<DatabaseCounts>>>,
    /// The store directory, if it could be created; `None` keeps counts in memory only.
    disk: parking_lot::Mutex<Option<AuthorizedDir>>,
}

impl PositionCountsStore {
    #[cfg(test)]
    pub(crate) fn with_directory(directory: AuthorizedDir) -> Self {
        let store = Self::default();
        store.attach_directory(directory);
        store
    }

    #[cfg(test)]
    pub(crate) fn loaded_identities(&self) -> Vec<SearchIndexIdentity> {
        self.maps
            .lock()
            .iter()
            .map(|map| map.identity.clone())
            .collect()
    }

    pub(crate) fn attach_directory(&self, directory: AuthorizedDir) {
        *self.disk.lock() = Some(directory);
    }

    /// Drops every loaded map from memory; the files stay.
    pub(crate) fn clear_loaded(&self) {
        let dropped = std::mem::take(&mut *self.maps.lock());
        drop(dropped);
    }

    /// Drops the loaded maps whose identity `matches`; the files stay.
    pub(crate) fn drop_loaded(&self, matches: impl Fn(&SearchIndexIdentity) -> bool) {
        let mut dropped = Vec::new();
        self.maps.lock().retain(|map| {
            let keep = !matches(&map.identity);
            if !keep {
                dropped.push(Arc::clone(map));
            }
            keep
        });
        drop(dropped);
    }

    fn loaded(&self, identity: &SearchIndexIdentity) -> Option<Arc<DatabaseCounts>> {
        let mut maps = self.maps.lock();
        let index = maps.iter().position(|map| &map.identity == identity)?;
        let map = maps.remove(index);
        maps.push(Arc::clone(&map));
        Some(map)
    }

    /// The loaded map of `identity`, read from its file under the held disk lock when it is not
    /// in memory.
    fn ensure_loaded(
        &self,
        disk: &Option<AuthorizedDir>,
        identity: &SearchIndexIdentity,
    ) -> Arc<DatabaseCounts> {
        if let Some(map) = self.loaded(identity) {
            return map;
        }
        let map = Arc::new(
            disk.as_ref()
                .and_then(|directory| read_database(directory, identity))
                .unwrap_or_else(|| DatabaseCounts::empty(identity.clone())),
        );
        let dropped = {
            let mut maps = self.maps.lock();
            maps.push(Arc::clone(&map));
            let excess = maps.len().saturating_sub(LOADED_DATABASES);
            maps.drain(..excess).collect::<Vec<_>>()
        };
        drop(dropped);
        map
    }

    /// The stored counts of each position under `identity`, `None` for a position not stored.
    pub(crate) fn get(
        &self,
        identity: &SearchIndexIdentity,
        positions: &[&ExactPositionIdentity],
    ) -> Vec<Option<Vec<MoveCounts>>> {
        let map = match self.loaded(identity) {
            Some(map) => map,
            None => {
                let disk = self.disk.lock();
                self.ensure_loaded(&disk, identity)
            }
        };
        positions
            .iter()
            .map(|position| map.positions.get(*position).cloned())
            .collect()
    }

    /// Keeps the counts of a scan that passed its validation, and writes the database's whole map
    /// to its file. `keep` names every position of the request, which the bound never drops.
    /// Failures are logged and never reach the caller: the store is a cache.
    pub(crate) fn insert(
        &self,
        identity: &SearchIndexIdentity,
        new: Vec<(ExactPositionIdentity, Vec<MoveCounts>)>,
        keep: &HashSet<ExactPositionIdentity>,
    ) {
        if new.is_empty() {
            return;
        }
        let disk = self.disk.lock();
        self.ensure_loaded(&disk, identity);
        let snapshot = {
            let mut maps = self.maps.lock();
            let Some(map) = maps.iter_mut().find(|map| &map.identity == identity) else {
                return;
            };
            if !Arc::make_mut(map).merge(new, keep, MAX_DATABASE_BYTES) {
                return;
            }
            Arc::clone(map)
        };
        let Some(directory) = disk.as_ref() else {
            return;
        };
        let leaf = store_leaf(identity);
        match write_database(directory, &leaf, &snapshot) {
            // Only a written file counts as the newest of the bound.
            Ok(()) => sweep(directory, &leaf),
            Err(error) => log::warn!(
                "stored position statistics {} could not be written: {error}",
                leaf.to_string_lossy()
            ),
        }
    }
}

/// `<parent device>-<parent inode>-<database device>-<database inode>.ecps` in lowercase hex (the
/// two object identities of the database's location): one file per database location.
fn store_leaf(identity: &SearchIndexIdentity) -> OsString {
    let ((parent_device, parent_inode), (device, inode)) = identity.database_location();
    format!("{parent_device:x}-{parent_inode:x}-{device:x}-{inode:x}{FILE_EXTENSION}").into()
}

fn is_store_leaf(name: &OsStr) -> bool {
    let Some(name) = name.to_str() else {
        return false;
    };
    let Some(stem) = name.strip_suffix(FILE_EXTENSION) else {
        return false;
    };
    let parts = stem.split('-').collect::<Vec<_>>();
    parts.len() == 4
        && parts.iter().all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        })
}

fn app_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

fn read_database(
    directory: &AuthorizedDir,
    identity: &SearchIndexIdentity,
) -> Option<DatabaseCounts> {
    let leaf = store_leaf(identity);
    match read_database_file(directory, &leaf, identity) {
        Ok(found) => found,
        Err(reason) => {
            log::warn!(
                "stored position statistics {} are not used: {reason}",
                leaf.to_string_lossy()
            );
            None
        }
    }
}

/// `Ok(None)`: nothing stored for `identity` (no file, or a file for another identity, version or
/// application version). `Err`: a file that is unreadable or damaged.
fn read_database_file(
    directory: &AuthorizedDir,
    leaf: &OsStr,
    identity: &SearchIndexIdentity,
) -> Result<Option<DatabaseCounts>, String> {
    let mut file = match crate::infra::fs::open_regular_at(
        directory.descriptor(),
        leaf,
        crate::infra::fs::RegularFileAccess::ReadOnly,
    ) {
        Ok(file) => file,
        Err(error) if error.is_missing_entry() => return Ok(None),
        Err(error) => return Err(format!("open failed: {error}")),
    };
    let length = file
        .metadata()
        .map_err(|error| format!("metadata failed: {error}"))?
        .len();
    if length > MAX_FILE_BYTES {
        return Err(format!("{length} bytes exceed the limit"));
    }
    let mut header = [0_u8; HEADER_LEN];
    file.read_exact(&mut header)
        .map_err(|error| format!("header unreadable: {error}"))?;
    if &header[0..4] != MAGIC {
        return Err("not a store file".into());
    }
    let mut version = [0_u8; 4];
    version.copy_from_slice(&header[4..8]);
    if u32::from_le_bytes(version) != FORMAT_VERSION {
        return Ok(None);
    }
    let mut declared = [0_u8; 8];
    declared.copy_from_slice(&header[8..16]);
    let declared = u64::from_le_bytes(declared);
    // The length is checked against the bounded file length before anything is allocated.
    if Some(declared) != length.checked_sub(HEADER_LEN as u64) {
        return Err("payload length does not match the file".into());
    }
    let payload_len = usize::try_from(declared).map_err(|_| "payload too large".to_owned())?;
    let mut payload = rkyv::util::AlignedVec::<PAYLOAD_ALIGNMENT>::with_capacity(payload_len);
    payload.resize(payload_len, 0);
    file.read_exact(&mut payload)
        .map_err(|error| format!("payload unreadable: {error}"))?;
    if Sha256::digest(&payload).as_slice() != &header[16..HEADER_LEN] {
        return Err("checksum mismatch".into());
    }
    let stored = rkyv::from_bytes::<StoredDatabase, rkyv::rancor::Error>(&payload)
        .map_err(|error| format!("invalid archive: {error}"))?;
    if stored.app_version != app_version() || &stored.identity != identity {
        return Ok(None);
    }
    let mut counts = DatabaseCounts::empty(identity.clone());
    for entry in stored.entries {
        let position = ExactPositionIdentity::from_stored(&entry.position)
            .ok_or_else(|| "invalid stored position".to_owned())?;
        counts.insert(position, entry.moves);
    }
    Ok(Some(counts))
}

fn write_database(
    directory: &AuthorizedDir,
    leaf: &OsStr,
    counts: &DatabaseCounts,
) -> Result<(), Error> {
    let stored = StoredDatabase {
        identity: counts.identity.clone(),
        app_version: app_version().to_owned(),
        entries: counts
            .positions
            .iter()
            .map(|(position, moves)| StoredEntry {
                position: position.to_stored(),
                moves: moves.clone(),
            })
            .collect(),
    };
    let payload = rkyv::to_bytes::<rkyv::rancor::Error>(&stored)
        .map_err(|error| Error::InvalidInput(format!("serialization failed: {error}")))?;
    drop(stored);
    if payload.len() as u64 + HEADER_LEN as u64 > MAX_FILE_BYTES {
        return Err(Error::ResourceLimit(format!(
            "{} bytes exceed the store file limit",
            payload.len()
        )));
    }
    let checksum = Sha256::digest(&payload);
    let outcome = crate::infra::fs::atomic_replace_at(
        directory.descriptor(),
        leaf,
        crate::infra::fs::NewEntryAccess::Private,
        |file| {
            file.write_all(MAGIC)?;
            file.write_all(&FORMAT_VERSION.to_le_bytes())?;
            file.write_all(&(payload.len() as u64).to_le_bytes())?;
            file.write_all(&checksum)?;
            file.write_all(&payload)?;
            Ok(())
        },
    )?;
    if let crate::infra::fs::AtomicFileOutcome::CommittedDurabilityUncertain(error) = outcome {
        log::warn!(
            "stored position statistics {} were written, durability uncertain: {error}",
            leaf.to_string_lossy()
        );
    }
    Ok(())
}

/// Removes temporary files of interrupted writes and the store files beyond
/// [`STORED_DATABASES`], oldest first, never `written`. Only regular files with the store's own
/// names count; everything else in the directory is left alone.
fn sweep(directory: &AuthorizedDir, written: &OsStr) {
    let entries = match crate::infra::fs::read_directory_entries_at(
        directory.descriptor(),
        &CancellationToken::new(),
        Some(SWEEP_LISTING_LIMIT),
        &mut |name| is_store_leaf(name) || crate::infra::fs::is_atomic_temp_name(name),
    ) {
        Ok(entries) => entries,
        Err(error) => {
            log::warn!("stored position statistics directory could not be listed: {error}");
            return;
        }
    };
    let now = SystemTime::now();
    let mut stored = Vec::new();
    for entry in entries {
        if entry.kind != crate::infra::fs::DirectoryEntryKind::RegularFile {
            continue;
        }
        if crate::infra::fs::is_atomic_temp_name(&entry.name) {
            if let crate::infra::fs::AtomicTempSweepOutcome::Failed(category) =
                crate::infra::fs::remove_atomic_temp_orphan_at(
                    directory.descriptor(),
                    &entry,
                    now,
                    ORPHAN_TEMP_MIN_AGE,
                )
            {
                log::warn!(
                    "stored position statistics temporary file {} stays: {category:?}",
                    entry.name.to_string_lossy()
                );
            }
        } else if is_store_leaf(&entry.name) && entry.name != written {
            stored.push(entry);
        }
    }
    // The written file is the newest; keep the newest others up to the bound.
    stored.sort_by_key(|entry| std::cmp::Reverse(entry.modified_seconds));
    for entry in stored.into_iter().skip(STORED_DATABASES - 1) {
        if let Err(error) = crate::infra::fs::remove_entry_at(
            directory.descriptor(),
            &entry.name,
            entry.identity,
            false,
        ) {
            log::warn!(
                "old stored position statistics {} could not be removed: {error}",
                entry.name.to_string_lossy()
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::infra::path_authority::{
        ensure_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot,
    };

    const START: &str = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    const AFTER_E4: &str = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
    const LEGAL_EP: &str = "rnbqkbnr/ppp1pppp/8/8/3pP3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 3";
    const CHESS960: &str = "bqnb1rkr/pp3ppp/3ppn2/2p5/5P2/P2P4/NPP1P1PP/BQ1BNRKR w HFhf - 2 9";

    fn position(fen: &str) -> ExactPositionIdentity {
        ExactPositionIdentity::from_fen_for_test(fen)
    }

    fn counts(move_: &str, white: i32, draw: i32, black: i32) -> MoveCounts {
        MoveCounts {
            move_: move_.into(),
            white,
            draw,
            black,
        }
    }

    fn start_moves() -> Vec<MoveCounts> {
        vec![
            counts("e4", 3, 2, 1),
            counts("d4", 1, 0, 4),
            counts("*", 0, 1, 0),
        ]
    }

    fn directory(root: &std::path::Path) -> AuthorizedDir {
        ensure_app_owned_default_dir(
            &AppDataDir::for_test(root),
            AppOwnedDefaultRoot::PositionStatistics,
        )
        .unwrap()
    }

    fn store(root: &std::path::Path) -> PositionCountsStore {
        PositionCountsStore::with_directory(directory(root))
    }

    fn keep(positions: &[&ExactPositionIdentity]) -> HashSet<ExactPositionIdentity> {
        positions
            .iter()
            .map(|position| (*position).clone())
            .collect()
    }

    fn insert_start(store: &PositionCountsStore, identity: &SearchIndexIdentity) {
        let start = position(START);
        store.insert(
            identity,
            vec![(start.clone(), start_moves())],
            &keep(&[&start]),
        );
    }

    fn file_of(root: &std::path::Path, identity: &SearchIndexIdentity) -> std::path::PathBuf {
        root.join("position-statistics").join(store_leaf(identity))
    }

    fn get_one(
        store: &PositionCountsStore,
        identity: &SearchIndexIdentity,
        fen: &str,
    ) -> Option<Vec<MoveCounts>> {
        store.get(identity, &[&position(fen)]).pop().unwrap()
    }

    #[test]
    fn stored_counts_survive_a_new_store_on_the_same_directory() {
        let root = tempfile::tempdir().unwrap();
        let identity = SearchIndexIdentity::for_test_location(1, 7);
        let first = store(root.path());
        insert_start(&first, &identity);
        let after_e4 = position(AFTER_E4);
        first.insert(
            &identity,
            vec![(after_e4.clone(), vec![counts("e5", 2, 0, 1)])],
            &keep(&[&after_e4]),
        );
        drop(first);

        let restarted = store(root.path());
        assert_eq!(get_one(&restarted, &identity, START), Some(start_moves()));
        assert_eq!(
            get_one(&restarted, &identity, AFTER_E4),
            Some(vec![counts("e5", 2, 0, 1)])
        );
        assert_eq!(get_one(&restarted, &identity, LEGAL_EP), None);
        // Another identity at the same location (a changed database) gets nothing stored.
        let changed = SearchIndexIdentity::for_test_location(1, 8);
        assert_eq!(store_leaf(&changed), store_leaf(&identity));
        assert_eq!(get_one(&store(root.path()), &changed, START), None);
    }

    #[test]
    fn positions_round_trip_through_their_stored_form() {
        for fen in [START, AFTER_E4, LEGAL_EP, CHESS960] {
            let original = position(fen);
            assert_eq!(
                ExactPositionIdentity::from_stored(&original.to_stored()),
                Some(original),
                "{fen}"
            );
        }
        assert!(position(LEGAL_EP).to_stored().ep_square.is_some());
        let mut overlapping = position(START).to_stored();
        overlapping.roles[0] |= overlapping.roles[1];
        assert_eq!(ExactPositionIdentity::from_stored(&overlapping), None);
        let mut colourless = position(START).to_stored();
        colourless.colors[0] = 0;
        assert_eq!(ExactPositionIdentity::from_stored(&colourless), None);
        let mut off_board = position(START).to_stored();
        off_board.ep_square = Some(64);
        assert_eq!(ExactPositionIdentity::from_stored(&off_board), None);
    }

    /// Writes a store file with the given header fields and payload.
    fn write_raw(path: &std::path::Path, version: u32, declared: u64, payload: &[u8]) {
        let mut bytes = MAGIC.to_vec();
        bytes.extend_from_slice(&version.to_le_bytes());
        bytes.extend_from_slice(&declared.to_le_bytes());
        bytes.extend_from_slice(&Sha256::digest(payload));
        bytes.extend_from_slice(payload);
        std::fs::write(path, bytes).unwrap();
    }

    fn payload(identity: &SearchIndexIdentity, app_version: &str) -> Vec<u8> {
        rkyv::to_bytes::<rkyv::rancor::Error>(&StoredDatabase {
            identity: identity.clone(),
            app_version: app_version.into(),
            entries: vec![StoredEntry {
                position: position(START).to_stored(),
                moves: start_moves(),
            }],
        })
        .unwrap()
        .to_vec()
    }

    #[test]
    fn damaged_or_foreign_files_read_as_nothing_stored_and_are_replaced() {
        let identity = SearchIndexIdentity::for_test_location(2, 3);
        let valid = payload(&identity, app_version());
        type Damage = Box<dyn Fn(&std::path::Path)>;
        let damages: Vec<(&str, Damage)> = vec![
            (
                "truncated",
                Box::new(|path| {
                    let bytes = std::fs::read(path).unwrap();
                    std::fs::write(path, &bytes[..bytes.len() / 2]).unwrap();
                }),
            ),
            (
                "flipped payload byte",
                Box::new(|path| {
                    let mut bytes = std::fs::read(path).unwrap();
                    let last = bytes.len() - 1;
                    bytes[last] ^= 0x40;
                    std::fs::write(path, bytes).unwrap();
                }),
            ),
            (
                "header length beyond the file",
                Box::new(|path| write_raw(path, FORMAT_VERSION, u64::MAX, b"short")),
            ),
            (
                "file over the limit",
                Box::new(|path| {
                    std::fs::OpenOptions::new()
                        .write(true)
                        .open(path)
                        .unwrap()
                        .set_len(MAX_FILE_BYTES + 1)
                        .unwrap();
                }),
            ),
            (
                "wrong magic",
                Box::new(|path| {
                    let mut bytes = std::fs::read(path).unwrap();
                    bytes[0] = b'X';
                    std::fs::write(path, bytes).unwrap();
                }),
            ),
            (
                "other format version",
                Box::new({
                    let valid = valid.clone();
                    move |path| write_raw(path, FORMAT_VERSION + 1, valid.len() as u64, &valid)
                }),
            ),
            (
                "other application version",
                Box::new({
                    let identity = identity.clone();
                    move |path| {
                        let other = payload(&identity, "0.0.0-other");
                        write_raw(path, FORMAT_VERSION, other.len() as u64, &other)
                    }
                }),
            ),
            (
                "valid checksum over a non-archive payload",
                Box::new(|path| write_raw(path, FORMAT_VERSION, 16, &[7; 16])),
            ),
        ];
        for (name, damage) in damages {
            let root = tempfile::tempdir().unwrap();
            insert_start(&store(root.path()), &identity);
            let file = file_of(root.path(), &identity);
            assert!(file.is_file(), "{name}");
            damage(&file);
            let reader = store(root.path());
            assert_eq!(get_one(&reader, &identity, START), None, "{name}");
            // The next write replaces the damaged file with a valid one.
            let after_e4 = position(AFTER_E4);
            reader.insert(
                &identity,
                vec![(after_e4.clone(), vec![counts("e5", 1, 1, 1)])],
                &keep(&[&after_e4]),
            );
            assert_eq!(
                get_one(&store(root.path()), &identity, AFTER_E4),
                Some(vec![counts("e5", 1, 1, 1)]),
                "{name}"
            );
        }
    }

    #[test]
    fn the_bound_drops_unrequested_positions_first_and_keeps_nothing_it_cannot_hold() {
        let identity = SearchIndexIdentity::for_test_location(3, 1);
        let [start, after_e4, legal_ep] = [START, AFTER_E4, LEGAL_EP].map(position);
        let one = DatabaseCounts::entry_bytes(&start_moves());
        let mut map = DatabaseCounts::empty(identity);
        assert!(map.merge(
            vec![
                (start.clone(), start_moves()),
                (after_e4.clone(), start_moves())
            ],
            &keep(&[&start, &after_e4]),
            2 * one,
        ));
        // A third position passes the bound: the position not asked for goes first.
        assert!(map.merge(
            vec![(legal_ep.clone(), start_moves())],
            &keep(&[&start, &legal_ep]),
            2 * one,
        ));
        assert!(map.positions.contains_key(&start));
        assert!(map.positions.contains_key(&legal_ep));
        assert!(!map.positions.contains_key(&after_e4));
        assert_eq!(map.bytes, 2 * one);
        // The requested positions alone pass the bound: nothing new is kept.
        map.merge(
            vec![(after_e4.clone(), start_moves())],
            &keep(&[&start, &legal_ep, &after_e4]),
            2 * one,
        );
        assert!(!map.positions.contains_key(&after_e4));
        assert_eq!(map.bytes, 2 * one);
    }

    #[test]
    fn a_third_database_drops_the_least_recently_used_map_and_a_later_write_keeps_its_file() {
        let root = tempfile::tempdir().unwrap();
        let store = store(root.path());
        let [first, second, third] =
            [10, 11, 12].map(|n| SearchIndexIdentity::for_test_location(n, 1));
        insert_start(&store, &first);
        insert_start(&store, &second);
        // Reading `first` makes `second` the least recently used.
        assert_eq!(get_one(&store, &first, START), Some(start_moves()));
        insert_start(&store, &third);
        assert_eq!(
            store.loaded_identities(),
            vec![first.clone(), third.clone()]
        );
        assert!(file_of(root.path(), &second).is_file());
        // A write for the dropped database merges into what its file holds.
        let after_e4 = position(AFTER_E4);
        store.insert(
            &second,
            vec![(after_e4.clone(), vec![counts("c5", 0, 0, 2)])],
            &keep(&[&after_e4]),
        );
        let restarted = super::PositionCountsStore::with_directory(directory(root.path()));
        assert_eq!(get_one(&restarted, &second, START), Some(start_moves()));
        assert_eq!(
            get_one(&restarted, &second, AFTER_E4),
            Some(vec![counts("c5", 0, 0, 2)])
        );
    }

    fn set_age(path: &std::path::Path, seconds: u64) {
        std::fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(SystemTime::now() - Duration::from_secs(seconds))
            .unwrap();
    }

    #[test]
    fn the_sweep_keeps_four_store_files_and_removes_only_old_temporaries() {
        let root = tempfile::tempdir().unwrap();
        let store = store(root.path());
        let identities = (20..25)
            .map(|n| SearchIndexIdentity::for_test_location(n, 1))
            .collect::<Vec<_>>();
        for (age, identity) in identities[..4].iter().enumerate() {
            insert_start(&store, identity);
            set_age(&file_of(root.path(), identity), 10_000 - age as u64 * 1_000);
        }
        let dir = root.path().join("position-statistics");
        let old_temp = dir.join(format!(".atomic-{}", uuid::Uuid::new_v4()));
        let new_temp = dir.join(format!(".atomic-{}", uuid::Uuid::new_v4()));
        std::fs::write(&old_temp, b"interrupted").unwrap();
        std::fs::write(&new_temp, b"in progress").unwrap();
        set_age(&old_temp, 2 * 60 * 60);
        let foreign = dir.join("notes.txt");
        std::fs::write(&foreign, b"not ours").unwrap();
        let directory_leaf = dir.join("ab-cd-ef-01.ecps");
        std::fs::create_dir(&directory_leaf).unwrap();

        insert_start(&store, &identities[4]);
        // The oldest of the five store files is gone, everything else stays.
        assert!(!file_of(root.path(), &identities[0]).exists());
        for identity in &identities[1..] {
            assert!(file_of(root.path(), identity).is_file());
        }
        assert!(!old_temp.exists());
        assert!(new_temp.exists());
        assert!(foreign.exists());
        assert!(directory_leaf.is_dir());
    }

    #[cfg(unix)]
    #[test]
    fn a_link_at_a_store_leaf_is_neither_followed_nor_removed() {
        let root = tempfile::tempdir().unwrap();
        let identity = SearchIndexIdentity::for_test_location(30, 1);
        let writer = store(root.path());
        insert_start(&writer, &identity);
        let target = root.path().join("elsewhere.ecps");
        std::fs::rename(file_of(root.path(), &identity), &target).unwrap();
        std::os::unix::fs::symlink(&target, file_of(root.path(), &identity)).unwrap();
        assert_eq!(get_one(&store(root.path()), &identity, START), None);

        let link_leaf = root.path().join("position-statistics/aa-bb-cc-dd.ecps");
        std::os::unix::fs::symlink(&target, &link_leaf).unwrap();
        for n in 31..36 {
            insert_start(&writer, &SearchIndexIdentity::for_test_location(n, 1));
        }
        assert!(link_leaf
            .symlink_metadata()
            .unwrap()
            .file_type()
            .is_symlink());
        assert!(target.is_file());
    }

    #[test]
    fn concurrent_writes_for_one_database_both_reach_the_file() {
        let root = tempfile::tempdir().unwrap();
        let store = Arc::new(store(root.path()));
        let identity = SearchIndexIdentity::for_test_location(40, 1);
        let fens = [START, AFTER_E4, LEGAL_EP, CHESS960];
        std::thread::scope(|scope| {
            for (index, fen) in fens.iter().enumerate() {
                let store = Arc::clone(&store);
                let identity = identity.clone();
                scope.spawn(move || {
                    let position = position(fen);
                    store.insert(
                        &identity,
                        vec![(position.clone(), vec![counts("e4", index as i32, 0, 0)])],
                        &keep(&[&position]),
                    );
                });
            }
        });
        let restarted = super::PositionCountsStore::with_directory(directory(root.path()));
        for (index, fen) in fens.iter().enumerate() {
            assert_eq!(
                get_one(&restarted, &identity, fen),
                Some(vec![counts("e4", index as i32, 0, 0)]),
                "{fen}"
            );
        }
    }

    #[test]
    fn clearing_and_dropping_loaded_maps_keeps_their_files() {
        let root = tempfile::tempdir().unwrap();
        let store = store(root.path());
        let [first, second] = [50, 51].map(|n| SearchIndexIdentity::for_test_location(n, 1));
        insert_start(&store, &first);
        insert_start(&store, &second);
        store.drop_loaded(|identity| identity == &first);
        assert_eq!(store.loaded_identities(), vec![second.clone()]);
        store.clear_loaded();
        assert!(store.loaded_identities().is_empty());
        assert!(file_of(root.path(), &first).is_file());
        assert_eq!(get_one(&store, &first, START), Some(start_moves()));
    }

    #[test]
    fn a_failed_write_keeps_the_counts_in_memory() {
        let root = tempfile::tempdir().unwrap();
        let store = store(root.path());
        let identity = SearchIndexIdentity::for_test_location(60, 1);
        std::fs::create_dir(file_of(root.path(), &identity)).unwrap();
        insert_start(&store, &identity);
        assert_eq!(get_one(&store, &identity, START), Some(start_moves()));
        assert!(file_of(root.path(), &identity).is_dir());
    }

    #[test]
    fn a_failed_write_removes_no_other_store_file() {
        let root = tempfile::tempdir().unwrap();
        let store = store(root.path());
        let kept = (80..84)
            .map(|n| SearchIndexIdentity::for_test_location(n, 1))
            .collect::<Vec<_>>();
        for identity in &kept {
            insert_start(&store, identity);
        }
        let failing = SearchIndexIdentity::for_test_location(84, 1);
        std::fs::create_dir(file_of(root.path(), &failing)).unwrap();
        insert_start(&store, &failing);
        for identity in &kept {
            assert!(file_of(root.path(), identity).is_file());
        }
    }

    #[test]
    fn without_a_directory_the_counts_stay_in_memory() {
        let store = PositionCountsStore::default();
        let identity = SearchIndexIdentity::for_test_location(70, 1);
        insert_start(&store, &identity);
        assert_eq!(get_one(&store, &identity, START), Some(start_moves()));
    }
}
