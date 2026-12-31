//! The app-owned version store: one bucket directory per stable file key, an index per bucket,
//! version payloads beside it, and a settings file naming the databases whose history is on.
//!
//! Locking: every index or settings write and every eviction runs under the store-wide `global`
//! mutex. The long phases — copying a payload in, or reading one back during a restore — hold
//! only that bucket's lock, so a multi-GB database copy never blocks another file's capture.
//! Eviction try-locks every other bucket it touches and skips a busy one, so a payload being
//! read or written is never removed underneath its reader or writer. Lock order is always bucket
//! before global.

use crate::{
    error::Error,
    file_workspace::WorkspaceMetadata,
    infra::{
        fs::{
            create_regular_at, entry_identity_at, AtomicFileOutcome, DirectoryEntryKind,
            NewEntryAccess,
        },
        inode_ownership::OwnedFile,
        path_authority::{AuthorizedDir, DatabaseFileTarget},
    },
};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeSet, HashMap},
    ffi::{OsStr, OsString},
    io::{Read, Write},
    path::Path,
    sync::{Arc, Weak},
};
use tokio_util::sync::CancellationToken;

const INDEX_FILE_NAME: &str = "index.json";
const SETTINGS_FILE_NAME: &str = "settings.json";
const STORE_VERSION: u32 = 1;
const MAX_INDEX_BYTES: u64 = 1024 * 1024;
const MAX_SETTINGS_BYTES: u64 = 1024 * 1024;
/// Tags beyond this are left out of the index: a metadata file may hold as much as a whole index,
/// and an index over `MAX_INDEX_BYTES` makes the history unreadable.
const MAX_INDEXED_TAG_BYTES: usize = 64 * 1024;
/// Bounds the bucket count the same way the path-authority registry bounds capability ids.
pub(crate) const MAX_BUCKETS: usize = 4096;
/// At most one automatic version per file per hour (d-20261201-07).
pub(crate) const CAPTURE_INTERVAL_SECONDS: i64 = 60 * 60;
pub(crate) const MAX_PGN_VERSIONS: usize = 30;
pub(crate) const MAX_DATABASE_VERSIONS: usize = 5;
/// Separate budgets so one large database cannot evict repertoire history (d-20261201-07).
pub(crate) const PGN_BUDGET_BYTES: u64 = 2 * 1024 * 1024 * 1024;
pub(crate) const DATABASE_BUDGET_BYTES: u64 = 20 * 1024 * 1024 * 1024;
const PRACTICE_DIR_SUFFIX: &str = "-practice";
const PHOTO_LIST_SUFFIX: &str = "-photos.json";
/// Raised when photo tags are read differently, so every list is made again from its version.
const PHOTO_LIST_VERSION: u32 = 1;
/// Room for more ids than the photo sweep accepts photos (`MAX_PHOTO_SWEEP_ENTRIES`).
const MAX_PHOTO_LIST_BYTES: u64 = 2 * 1024 * 1024;
const SQLITE_SIDECAR_SUFFIXES: [&str; 3] = ["-wal", "-shm", "-journal"];
const TEMP_PREFIX: &str = ".tmp-";
const STAGING_PREFIX: &str = ".restore-";
const STAGED_PAYLOAD: &str = "payload";
const STAGED_PRACTICE: &str = "practice";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum VersionKind {
    Pgn,
    Database,
}

impl VersionKind {
    fn extension(self) -> &'static str {
        match self {
            Self::Pgn => "pgn",
            Self::Database => "db3",
        }
    }

    fn max_versions(self) -> usize {
        match self {
            Self::Pgn => MAX_PGN_VERSIONS,
            Self::Database => MAX_DATABASE_VERSIONS,
        }
    }

    fn budget(self) -> u64 {
        match self {
            Self::Pgn => PGN_BUDGET_BYTES,
            Self::Database => DATABASE_BUDGET_BYTES,
        }
    }
}

/// The scoresheet photo ids one PGN version names, kept beside it so the version is read for
/// them only once. Not part of the index: many games with photos would push that over
/// `MAX_INDEX_BYTES` and make the whole history unreadable.
#[derive(Serialize, Deserialize)]
struct PhotoList {
    version: u32,
    photos: BTreeSet<String>,
}

/// Why a version was taken.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum VersionReason {
    /// Taken automatically before Studio changed the file.
    Edit,
    /// Taken before a restore replaced the file, so the restore can be undone.
    BeforeRestore,
}

/// Whether a capture honours the hourly interval.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CaptureMode {
    Throttled,
    Forced,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredVersion {
    pub id: String,
    /// Unix seconds.
    pub created_at: i64,
    pub game_count: u64,
    /// Bytes of the payload alone: what a restore copies. See [`StoredVersion::stored_bytes`].
    pub size: u64,
    pub has_practice: bool,
    /// Bytes of the practice copy. Zero beside `has_practice` in an index that an older Studio
    /// wrote; `VersionStore::open` then measures the copy.
    #[serde(default)]
    pub practice_size: u64,
    pub reason: VersionReason,
}

impl StoredVersion {
    /// The space the version takes: what the budget counts and the player sees.
    pub(crate) fn stored_bytes(&self) -> u64 {
        self.size.saturating_add(self.practice_size)
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BucketIndex {
    version: u32,
    key: String,
    kind: VersionKind,
    display_name: String,
    /// Type and tags of the PGN file as last seen. They live beside the PGN, not in it, so a copy
    /// of a removed file has no other source for them. `None` for a database and in an index that
    /// an older Studio wrote.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    metadata: Option<WorkspaceMetadata>,
    versions: Vec<StoredVersion>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoreSettings {
    version: u32,
    enabled_databases: BTreeSet<String>,
}

/// One bucket as Settings lists it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct BucketSummary {
    pub key: String,
    pub kind: VersionKind,
    pub display_name: String,
    pub metadata: Option<WorkspaceMetadata>,
    pub version_count: usize,
    /// Payloads and practice copies.
    pub bytes: u64,
}

/// The stable keys whose data the store holds: a bucket of versions or an enabled history switch.
/// Buckets are matched by directory name, so one with an unreadable index still counts.
pub(crate) struct TrackedKeys {
    buckets: BTreeSet<OsString>,
    enabled_databases: BTreeSet<String>,
}

impl TrackedKeys {
    pub(crate) fn contains(&self, key: &str) -> bool {
        self.enabled_databases.contains(key) || self.buckets.contains(OsStr::new(&bucket_leaf(key)))
    }
}

/// What a payload writer produced.
pub struct CapturedPayload {
    pub game_count: u64,
    pub has_practice: bool,
    /// A better label read from the payload itself (a database's title), if any.
    pub display_name: Option<String>,
}

/// `metadata` as the index keeps it: without tags that would take too much of its size limit.
fn indexed_metadata(mut metadata: WorkspaceMetadata) -> WorkspaceMetadata {
    // One more byte per tag, so that very many empty tags count too.
    let tag_bytes: usize = metadata.tags.iter().map(|tag| tag.len() + 1).sum();
    if tag_bytes > MAX_INDEXED_TAG_BYTES {
        metadata.tags.clear();
    }
    metadata
}

/// Writes one version's payload. `content` is the bucket directory and the temporary payload
/// leaf to fill; `practice` is an empty directory for the practice copy (PGN only).
pub(crate) type PayloadWriter<'a> = Box<
    dyn FnOnce(&AuthorizedDir, &OsStr, Option<&AuthorizedDir>) -> Result<CapturedPayload, Error>
        + 'a,
>;

pub struct VersionStore {
    root: AuthorizedDir,
    global: Mutex<()>,
    buckets: Mutex<HashMap<String, Weak<Mutex<()>>>>,
    clock: Arc<dyn Fn() -> i64 + Send + Sync>,
}

fn system_clock() -> i64 {
    chrono::Utc::now().timestamp()
}

pub(crate) fn bucket_leaf(key: &str) -> String {
    format!("{:x}", Sha256::digest(key.as_bytes()))
}

fn is_bucket_leaf(name: &OsStr) -> bool {
    name.to_str()
        .is_some_and(|name| name.len() == 64 && name.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// 16 hex digits of time, a dash and 8 random hex digits.
const VERSION_ID_LEN: usize = 25;

/// Version ids are generated here and validated on every renderer-supplied use, so an id can
/// never name anything but a payload leaf of this store.
pub(crate) fn is_valid_version_id(id: &str) -> bool {
    let Some((time, suffix)) = id.split_once('-') else {
        return false;
    };
    time.len() == 16
        && suffix.len() == 8
        && time.bytes().all(|b| b.is_ascii_hexdigit())
        && suffix.bytes().all(|b| b.is_ascii_hexdigit())
}

fn new_version_id(now: i64) -> String {
    let suffix = uuid::Uuid::new_v4().simple().to_string();
    format!("{:016x}-{}", now.max(0) as u64, &suffix[..8])
}

fn payload_leaf(id: &str, kind: VersionKind) -> OsString {
    OsString::from(format!("{id}.{}", kind.extension()))
}

fn practice_leaf(id: &str) -> OsString {
    OsString::from(format!("{id}{PRACTICE_DIR_SUFFIX}"))
}

fn photo_list_leaf(id: &str) -> String {
    format!("{id}{PHOTO_LIST_SUFFIX}")
}

/// The version id and kind of a payload leaf; `None` for every other name, side files included.
fn payload_of_leaf(name: &OsStr) -> Option<(&str, VersionKind)> {
    let (id, extension) = name.to_str()?.split_once('.')?;
    let kind = [VersionKind::Pgn, VersionKind::Database]
        .into_iter()
        .find(|kind| kind.extension() == extension)?;
    is_valid_version_id(id).then_some((id, kind))
}

/// The version id a payload, SQLite side file, practice copy or photo list in a bucket belongs to;
/// `None` for every other name.
fn version_id_of_leaf(name: &OsStr) -> Option<&str> {
    let name = name.to_str()?;
    let (id, rest) = name.split_at_checked(VERSION_ID_LEN)?;
    if !is_valid_version_id(id) {
        return None;
    }
    let is_payload = |kind: VersionKind| {
        rest.strip_prefix('.')
            .and_then(|rest| rest.strip_prefix(kind.extension()))
            .is_some_and(|suffix| suffix.is_empty() || SQLITE_SIDECAR_SUFFIXES.contains(&suffix))
    };
    let is_version_data = rest == PRACTICE_DIR_SUFFIX
        || rest == PHOTO_LIST_SUFFIX
        || is_payload(VersionKind::Pgn)
        || is_payload(VersionKind::Database);
    is_version_data.then_some(id)
}

fn read_json<T: for<'de> Deserialize<'de>>(
    directory: &AuthorizedDir,
    leaf: &str,
    limit: u64,
) -> Result<Option<T>, Error> {
    let mut file = match directory.open_regular_relative(Path::new(leaf)) {
        Ok(file) => file,
        Err(error) if error.is_missing_entry() => return Ok(None),
        Err(error) => return Err(error),
    };
    let mut bytes = Vec::new();
    (&mut file).take(limit + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Err(Error::ResourceLimit(
            "version history file is too large".into(),
        ));
    }
    serde_json::from_slice(&bytes)
        .map(Some)
        .map_err(|_| Error::Conflict("version history file is unreadable".into()))
}

fn write_json<T: Serialize>(directory: &AuthorizedDir, leaf: &str, value: &T) -> Result<(), Error> {
    let bytes = serde_json::to_vec(value)
        .map_err(|_| Error::InvalidInput("version history serialization failed".into()))?;
    let (outcome, _) = directory.atomic_replace_leaf_identified(OsStr::new(leaf), |file| {
        file.write_all(&bytes)?;
        Ok(())
    })?;
    if let AtomicFileOutcome::CommittedDurabilityUncertain(error) = outcome {
        log::warn!("version history file durability uncertain: {error}");
    }
    Ok(())
}

fn remove_entry_if_present(
    directory: &AuthorizedDir,
    leaf: &OsStr,
    is_dir: bool,
) -> Result<(), Error> {
    match entry_identity_at(directory.descriptor(), leaf, is_dir) {
        Ok(identity) => {
            if is_dir {
                directory.remove_dir_identified_pair(leaf, identity)
            } else {
                directory.remove_leaf_identified_pair(leaf, identity)
            }
        }
        Err(error) if error.is_missing_entry() => Ok(()),
        Err(error) => Err(error),
    }
}

/// Removes the directory `leaf` and everything in it. The removal is descriptor-relative,
/// identity-checked and never follows a link (`infra::fs::remove_entry_at`), and every
/// directory it is used on lives inside the app-owned store.
fn remove_dir_if_present(parent: &AuthorizedDir, leaf: &OsStr) -> Result<(), Error> {
    remove_entry_if_present(parent, leaf, true)
}

/// The child directory `leaf` of `parent`, or `None` when it does not exist.
fn existing_child(parent: &AuthorizedDir, leaf: &OsStr) -> Result<Option<AuthorizedDir>, Error> {
    match entry_identity_at(parent.descriptor(), leaf, true) {
        Ok(_) => Ok(Some(parent.ensure_child(leaf)?)),
        Err(error) if error.is_missing_entry() => Ok(None),
        Err(error) => Err(error),
    }
}

fn log_uncertain(outcome: AtomicFileOutcome) {
    if let AtomicFileOutcome::CommittedDurabilityUncertain(error) = outcome {
        log::warn!("version history rename durability uncertain: {error}");
    }
}

fn payload_size(directory: &AuthorizedDir, leaf: &OsStr) -> Result<u64, Error> {
    let file = directory.open_regular_relative(Path::new(leaf))?;
    Ok(file.metadata()?.len())
}

/// The bytes of every regular file of `directory` (one level, like [`copy_flat_dir`]).
fn flat_dir_size(directory: &AuthorizedDir) -> Result<u64, Error> {
    let mut size = 0u64;
    for entry in directory.entries(&mut |_| true)? {
        if entry.kind == DirectoryEntryKind::RegularFile {
            size = size.saturating_add(payload_size(directory, &entry.name)?);
        }
    }
    Ok(size)
}

impl VersionStore {
    /// Opens the store and removes what a crash left behind: restore staging directories,
    /// temporary copies in the buckets, and version data a usable index does not name. Also
    /// measures the practice copies an older Studio did not count. Runs once at startup, before
    /// any capture or restore can start, so none of it is still in use.
    pub fn open(root: AuthorizedDir) -> Self {
        let store = Self::with_clock(root, Arc::new(system_clock));
        store.sweep_staging();
        store.sweep_buckets();
        store
    }

    /// Removes restore staging directories a crash left behind.
    fn sweep_staging(&self) {
        Self::sweep_entries(&self.root, &mut |name| {
            name.to_str()
                .is_some_and(|name| name.starts_with(STAGING_PREFIX))
        });
    }

    /// Removes what a crash during a capture, a retention or an eviction left in the buckets:
    /// temporary copies, and version data the index does not name. Without a readable index of
    /// this store version nothing says which data is still wanted, so only temporary copies go.
    /// Each usable index also gets the sizes of its uncounted practice copies.
    fn sweep_buckets(&self) {
        let leaves = match self.bucket_leaves() {
            Ok(leaves) => leaves,
            Err(error) => {
                log::warn!("version history buckets could not be listed: {error}");
                return;
            }
        };
        for leaf in leaves {
            let bucket = match self.root.ensure_child(&leaf) {
                Ok(bucket) => bucket,
                Err(error) => {
                    log::warn!(
                        "version history bucket {} could not be opened: {}",
                        leaf.to_string_lossy(),
                        error.diagnostic()
                    );
                    continue;
                }
            };
            let ids_in_usable_index: Option<BTreeSet<String>> = match self.read_index_at(&leaf) {
                Ok(index) => index.map(|(_, mut index)| {
                    Self::measure_practice_copies(&bucket, &mut index);
                    index
                        .versions
                        .into_iter()
                        .map(|version| version.id)
                        .collect()
                }),
                Err(error) => {
                    log::warn!(
                        "version history sweep skipped the unreadable index of {}: {}",
                        leaf.to_string_lossy(),
                        error.diagnostic()
                    );
                    None
                }
            };
            Self::sweep_entries(&bucket, &mut |name| {
                name.to_str()
                    .is_some_and(|name| name.starts_with(TEMP_PREFIX))
                    || ids_in_usable_index.as_ref().is_some_and(|indexed| {
                        version_id_of_leaf(name).is_some_and(|id| !indexed.contains(id))
                    })
            });
        }
    }

    /// Records the size of each practice copy an older Studio kept without counting it. A failure
    /// is logged and leaves the version as it was, so the next start tries again.
    fn measure_practice_copies(bucket: &AuthorizedDir, index: &mut BucketIndex) {
        let mut measured = false;
        for version in &mut index.versions {
            if !version.has_practice || version.practice_size > 0 {
                continue;
            }
            let size = existing_child(bucket, &practice_leaf(&version.id))
                .and_then(|practice| practice.as_ref().map_or(Ok(0), flat_dir_size));
            match size {
                Ok(size) => {
                    version.practice_size = size;
                    measured |= size > 0;
                }
                Err(error) => log::warn!(
                    "practice copy of version {} could not be measured: {}",
                    version.id,
                    error.diagnostic()
                ),
            }
        }
        if !measured {
            return;
        }
        if let Err(error) = write_json(bucket, INDEX_FILE_NAME, index) {
            log::warn!(
                "version history index of {} could not record practice sizes: {}",
                bucket
                    .path()
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy(),
                error.diagnostic()
            );
        }
    }

    /// Removes the files and directories of `directory` whose name `is_leftover` accepts. A
    /// failure is logged and the rest still goes.
    fn sweep_entries(directory: &AuthorizedDir, is_leftover: &mut dyn FnMut(&OsStr) -> bool) {
        let place = directory
            .path()
            .file_name()
            .unwrap_or_default()
            .to_string_lossy();
        let entries = match directory.entries(is_leftover) {
            Ok(entries) => entries,
            Err(error) => {
                log::warn!(
                    "version history leftovers could not be listed in {}: {}",
                    place,
                    error.diagnostic()
                );
                return;
            }
        };
        for entry in entries {
            let is_dir = match entry.kind {
                DirectoryEntryKind::Directory => true,
                DirectoryEntryKind::RegularFile => false,
                DirectoryEntryKind::Other => continue,
            };
            if let Err(error) = remove_entry_if_present(directory, &entry.name, is_dir) {
                log::warn!(
                    "version history leftover {} could not be removed from {}: {}",
                    entry.name.to_string_lossy(),
                    place,
                    error.diagnostic()
                );
            }
        }
    }

    pub(crate) fn with_clock(
        root: AuthorizedDir,
        clock: Arc<dyn Fn() -> i64 + Send + Sync>,
    ) -> Self {
        Self {
            root,
            global: Mutex::new(()),
            buckets: Mutex::new(HashMap::new()),
            clock,
        }
    }

    fn now(&self) -> i64 {
        (self.clock)()
    }

    /// Returns the bucket's lock, creating it on first use. Dead entries are dropped on every
    /// call, so the registry holds at most the buckets with an outstanding lock holder.
    fn bucket_lock(&self, leaf: &str) -> Arc<Mutex<()>> {
        let mut buckets = self.buckets.lock();
        buckets.retain(|_, weak| weak.strong_count() > 0);
        if let Some(lock) = buckets.get(leaf).and_then(Weak::upgrade) {
            return lock;
        }
        let lock = Arc::new(Mutex::new(()));
        buckets.insert(leaf.to_owned(), Arc::downgrade(&lock));
        lock
    }

    fn existing_bucket(&self, key: &str) -> Result<Option<AuthorizedDir>, Error> {
        existing_child(&self.root, OsStr::new(&bucket_leaf(key)))
    }

    fn read_index(bucket: &AuthorizedDir, key: &str) -> Result<Option<BucketIndex>, Error> {
        let index: Option<BucketIndex> = read_json(bucket, INDEX_FILE_NAME, MAX_INDEX_BYTES)?;
        Ok(index.filter(|index| {
            index.version == STORE_VERSION
                && index.key == key
                && index
                    .versions
                    .iter()
                    .all(|version| is_valid_version_id(&version.id))
        }))
    }

    fn bucket_leaves(&self) -> Result<Vec<OsString>, Error> {
        Ok(self
            .root
            .entries(&mut |name| is_bucket_leaf(name))?
            .into_iter()
            .filter(|entry| entry.kind == DirectoryEntryKind::Directory)
            .map(|entry| entry.name)
            .collect())
    }

    fn read_index_at(&self, leaf: &OsStr) -> Result<Option<(AuthorizedDir, BucketIndex)>, Error> {
        let bucket = self.root.ensure_child(leaf)?;
        let index: Option<BucketIndex> = read_json(&bucket, INDEX_FILE_NAME, MAX_INDEX_BYTES)?;
        Ok(index
            .filter(|index| {
                index.version == STORE_VERSION
                    && bucket_leaf(&index.key).as_str() == leaf.to_str().unwrap_or_default()
                    && index
                        .versions
                        .iter()
                        .all(|version| is_valid_version_id(&version.id))
            })
            .map(|index| (bucket, index)))
    }

    /// Whether a throttled capture for `key` would take a version now.
    pub(crate) fn capture_due(&self, key: &str) -> Result<bool, Error> {
        let Some(bucket) = self.existing_bucket(key)? else {
            return Ok(true);
        };
        let _global = self.global.lock();
        let Some(index) = Self::read_index(&bucket, key)? else {
            return Ok(true);
        };
        let now = self.now();
        Ok(!index.versions.iter().any(|version| {
            version.reason == VersionReason::Edit
                && now.saturating_sub(version.created_at) < CAPTURE_INTERVAL_SECONDS
                && version.created_at <= now
        }))
    }

    /// Takes one version. Returns `None` when a throttled capture was not due. Retention and
    /// eviction keep version `protect` of this bucket even when it would otherwise be the one
    /// dropped: a restore saves the current state first and must not evict the version it is
    /// about to restore.
    #[allow(clippy::too_many_arguments)]
    pub fn capture(
        &self,
        key: &str,
        kind: VersionKind,
        display_name: &str,
        mode: CaptureMode,
        reason: VersionReason,
        protect: Option<&str>,
        write: PayloadWriter<'_>,
    ) -> Result<Option<StoredVersion>, Error> {
        if mode == CaptureMode::Throttled && !self.capture_due(key)? {
            return Ok(None);
        }
        let leaf = bucket_leaf(key);
        let bucket_lock = self.bucket_lock(&leaf);
        let _bucket_guard = bucket_lock.lock();
        if self.existing_bucket(key)?.is_none() && self.bucket_leaves()?.len() >= MAX_BUCKETS {
            return Err(Error::ResourceLimit(
                "version history holds too many files".into(),
            ));
        }
        let bucket = self.root.ensure_child(OsStr::new(&leaf))?;
        let now = self.now();
        let id = new_version_id(now);
        let temp = OsString::from(format!("{TEMP_PREFIX}{id}.{}", kind.extension()));
        let temp_practice = OsString::from(format!("{TEMP_PREFIX}{id}{PRACTICE_DIR_SUFFIX}"));
        let practice_dir = match kind {
            VersionKind::Pgn => Some(bucket.ensure_child(&temp_practice)?),
            VersionKind::Database => None,
        };
        let written = write(&bucket, &temp, practice_dir.as_ref()).and_then(|payload| {
            let practice_size = match &practice_dir {
                Some(practice) if payload.has_practice => flat_dir_size(practice)?,
                _ => 0,
            };
            Ok((payload, practice_size))
        });
        let (payload, practice_size) = match written {
            Ok(written) => written,
            Err(error) => {
                let _ = remove_entry_if_present(&bucket, &temp, false);
                let _ = remove_dir_if_present(&bucket, &temp_practice);
                return Err(error);
            }
        };
        // Windows refuses to rename a directory with an open handle, so the practice copy's
        // descriptor closes before the rename below.
        let practice_present = practice_dir.is_some();
        drop(practice_dir);
        let final_leaf = payload_leaf(&id, kind);
        let finalize = || -> Result<u64, Error> {
            let size = payload_size(&bucket, &temp)?;
            let temp_identity = entry_identity_at(bucket.descriptor(), &temp, false)?;
            log_uncertain(bucket.rename_entry_into_child(
                &temp,
                temp_identity,
                false,
                &bucket,
                &final_leaf,
            )?);
            if practice_present {
                if payload.has_practice {
                    let identity = entry_identity_at(bucket.descriptor(), &temp_practice, true)?;
                    log_uncertain(bucket.rename_entry_into_child(
                        &temp_practice,
                        identity,
                        true,
                        &bucket,
                        &practice_leaf(&id),
                    )?);
                } else {
                    remove_dir_if_present(&bucket, &temp_practice)?;
                }
            }
            Ok(size)
        };
        let size = match finalize() {
            Ok(size) => size,
            Err(error) => {
                let _ = remove_entry_if_present(&bucket, &temp, false);
                let _ = remove_dir_if_present(&bucket, &temp_practice);
                Self::remove_payload(&bucket, &id, kind);
                return Err(error);
            }
        };
        let display_name = payload
            .display_name
            .as_deref()
            .filter(|name| !name.trim().is_empty())
            .unwrap_or(display_name);
        let version = StoredVersion {
            id: id.clone(),
            created_at: now,
            game_count: payload.game_count,
            size,
            has_practice: payload.has_practice,
            practice_size,
            reason,
        };
        let _global = self.global.lock();
        let indexed = self.publish_version(&bucket, key, kind, display_name, &version, protect);
        let dropped = match indexed {
            Ok(dropped) => dropped,
            Err(error) => {
                // The payload is renamed into place but not indexed: nothing would ever list,
                // evict or delete it, so it goes now.
                Self::remove_payload(&bucket, &id, kind);
                return Err(error);
            }
        };
        for old in dropped {
            Self::remove_payload(&bucket, &old.id, kind);
        }
        self.evict_over_budget(kind, &leaf, protect);
        Ok(Some(version))
    }

    /// Adds `version` to the bucket's index and applies the per-file retention, returning the
    /// versions retention dropped. Runs under the global lock.
    fn publish_version(
        &self,
        bucket: &AuthorizedDir,
        key: &str,
        kind: VersionKind,
        display_name: &str,
        version: &StoredVersion,
        protect: Option<&str>,
    ) -> Result<Vec<StoredVersion>, Error> {
        let mut index = Self::read_index(bucket, key)?.unwrap_or_else(|| BucketIndex {
            version: STORE_VERSION,
            key: key.to_owned(),
            kind,
            display_name: display_name.to_owned(),
            metadata: None,
            versions: Vec::new(),
        });
        index.kind = kind;
        index.display_name = display_name.to_owned();
        index.versions.push(version.clone());
        index.versions.sort_by(|left, right| {
            right
                .created_at
                .cmp(&left.created_at)
                .then(right.id.cmp(&left.id))
        });
        let mut dropped = Vec::new();
        let mut kept = Vec::with_capacity(index.versions.len());
        for version in std::mem::take(&mut index.versions) {
            if kept.len() < kind.max_versions() || protect == Some(version.id.as_str()) {
                kept.push(version);
            } else {
                dropped.push(version);
            }
        }
        index.versions = kept;
        write_json(bucket, INDEX_FILE_NAME, &index)?;
        Ok(dropped)
    }

    fn remove_payload(bucket: &AuthorizedDir, id: &str, kind: VersionKind) {
        let payload = payload_leaf(id, kind);
        if let Err(error) = remove_entry_if_present(bucket, &payload, false) {
            log::warn!("version payload could not be removed: {error}");
        }
        if kind == VersionKind::Database {
            for suffix in SQLITE_SIDECAR_SUFFIXES {
                let mut sidecar = payload.clone();
                sidecar.push(suffix);
                let _ = remove_entry_if_present(bucket, &sidecar, false);
            }
        }
        if let Err(error) = remove_dir_if_present(bucket, &practice_leaf(id)) {
            log::warn!("version practice copy could not be removed: {error}");
        }
        if let Err(error) = remove_entry_if_present(bucket, OsStr::new(&photo_list_leaf(id)), false)
        {
            log::warn!("version photo list could not be removed: {error}");
        }
    }

    /// Evicts the oldest versions of `kind` across buckets until the kind's budget holds.
    /// A bucket's newest version is never evicted; busy buckets other than `held` are skipped.
    /// Runs under the global lock.
    fn evict_over_budget(&self, kind: VersionKind, held: &str, protect: Option<&str>) {
        let leaves = match self.bucket_leaves() {
            Ok(leaves) => leaves,
            Err(error) => {
                log::warn!("version history eviction could not list buckets: {error}");
                return;
            }
        };
        let mut total = 0u64;
        let mut candidates: Vec<(i64, String, OsString)> = Vec::new();
        for leaf in &leaves {
            let index = match self.read_index_at(leaf) {
                Ok(Some((_, index))) => index,
                Ok(None) => continue,
                Err(error) => {
                    log::warn!("version history eviction skipped an unreadable index: {error}");
                    continue;
                }
            };
            if index.kind != kind {
                continue;
            }
            for (position, version) in index.versions.iter().enumerate() {
                total = total.saturating_add(version.stored_bytes());
                let protected = leaf.to_str() == Some(held) && protect == Some(version.id.as_str());
                if position > 0 && !protected {
                    candidates.push((version.created_at, version.id.clone(), leaf.clone()));
                }
            }
        }
        if total <= kind.budget() {
            return;
        }
        candidates.sort();
        for (_, id, leaf) in candidates {
            if total <= kind.budget() {
                break;
            }
            let leaf_str = leaf.to_string_lossy().into_owned();
            let lock = (leaf_str != held).then(|| self.bucket_lock(&leaf_str));
            let _guard = match &lock {
                Some(lock) => match lock.try_lock() {
                    Some(guard) => Some(guard),
                    None => continue,
                },
                None => None,
            };
            let (bucket, mut index) = match self.read_index_at(&leaf) {
                Ok(Some(found)) => found,
                Ok(None) => continue,
                Err(error) => {
                    log::warn!("version history eviction skipped an unreadable index: {error}");
                    continue;
                }
            };
            let Some(position) = index.versions.iter().position(|version| version.id == id) else {
                continue;
            };
            let removed = index.versions.remove(position);
            if let Err(error) = write_json(&bucket, INDEX_FILE_NAME, &index) {
                log::warn!("version history eviction could not update an index: {error}");
                continue;
            }
            Self::remove_payload(&bucket, &removed.id, kind);
            total = total.saturating_sub(removed.stored_bytes());
        }
    }

    /// Updates the file's type and tags in an existing bucket; without versions there is nothing
    /// to describe. `read` runs under the global lock, so the last call always records what the
    /// last writer saved. It must read an already opened folder and take no other lock. The bucket
    /// lock is not taken: a restore holds it while it waits for databases and collections, and
    /// their owners change types too.
    pub(crate) fn record_metadata(
        &self,
        key: &str,
        read: impl FnOnce() -> Result<WorkspaceMetadata, Error>,
    ) -> Result<(), Error> {
        let _global = self.global.lock();
        let Some(bucket) = self.existing_bucket(key)? else {
            return Ok(());
        };
        let Some(mut index) = Self::read_index(&bucket, key)? else {
            return Ok(());
        };
        let metadata = Some(indexed_metadata(read()?));
        if index.metadata == metadata {
            return Ok(());
        }
        index.metadata = metadata;
        write_json(&bucket, INDEX_FILE_NAME, &index)
    }

    pub(crate) fn list(&self, key: &str) -> Result<Vec<StoredVersion>, Error> {
        let Some(bucket) = self.existing_bucket(key)? else {
            return Ok(Vec::new());
        };
        let _global = self.global.lock();
        Ok(Self::read_index(&bucket, key)?
            .map(|index| index.versions)
            .unwrap_or_default())
    }

    /// Runs `operation` with the version's payload while the bucket lock keeps eviction away.
    pub(crate) fn with_version<T>(
        &self,
        key: &str,
        id: &str,
        operation: impl FnOnce(&VersionAccess<'_>) -> Result<T, Error>,
    ) -> Result<T, Error> {
        if !is_valid_version_id(id) {
            return Err(Error::InvalidInput("unknown version".into()));
        }
        let leaf = bucket_leaf(key);
        let bucket_lock = self.bucket_lock(&leaf);
        let _bucket_guard = bucket_lock.lock();
        let bucket = self
            .existing_bucket(key)?
            .ok_or_else(|| Error::InvalidInput("unknown version".into()))?;
        let (kind, version) = {
            let _global = self.global.lock();
            let index = Self::read_index(&bucket, key)?
                .ok_or_else(|| Error::InvalidInput("unknown version".into()))?;
            let version = index
                .versions
                .iter()
                .find(|version| version.id == id)
                .cloned()
                .ok_or_else(|| Error::InvalidInput("unknown version".into()))?;
            (index.kind, version)
        };
        operation(&VersionAccess {
            payload: StoredPayload {
                bucket: &bucket,
                id,
                kind,
            },
            version,
        })
    }

    /// Every payload in the store, found by its name: one whose index is unreadable or was written
    /// by a newer Studio is listed too. Bounded by the store's own limits.
    pub fn payloads(&self) -> Result<Vec<PayloadName>, Error> {
        let mut payloads = Vec::new();
        for leaf in self.bucket_leaves()? {
            payloads.extend(self.payloads_in(&leaf).inspect_err(|error| {
                log::warn!(
                    "versions in {} could not be listed: {}",
                    leaf.to_string_lossy(),
                    error.diagnostic()
                );
            })?);
        }
        Ok(payloads)
    }

    fn payloads_in(&self, leaf: &OsStr) -> Result<Vec<PayloadName>, Error> {
        let bucket_lock = self.bucket_lock(&leaf.to_string_lossy());
        let _bucket_guard = bucket_lock.lock();
        let Some(bucket) = existing_child(&self.root, leaf)? else {
            return Ok(Vec::new());
        };
        let entries = bucket.entries(&mut |name| payload_of_leaf(name).is_some())?;
        Ok(entries
            .iter()
            .filter_map(|entry| payload_of_leaf(&entry.name))
            .map(|(id, kind)| PayloadName {
                bucket: leaf.to_owned(),
                id: id.to_owned(),
                kind,
            })
            .collect())
    }

    /// Runs `operation` with a listed payload while the bucket lock keeps it in place, or returns
    /// `None` when it was removed since it was listed.
    pub fn with_payload<T>(
        &self,
        name: &PayloadName,
        operation: impl FnOnce(&StoredPayload<'_>) -> T,
    ) -> Result<Option<T>, Error> {
        let bucket_lock = self.bucket_lock(&name.bucket.to_string_lossy());
        let _bucket_guard = bucket_lock.lock();
        let Some(bucket) = existing_child(&self.root, &name.bucket)? else {
            return Ok(None);
        };
        match entry_identity_at(
            bucket.descriptor(),
            &payload_leaf(&name.id, name.kind),
            false,
        ) {
            Ok(_) => Ok(Some(operation(&StoredPayload {
                bucket: &bucket,
                id: &name.id,
                kind: name.kind,
            }))),
            Err(error) if error.is_missing_entry() => Ok(None),
            Err(error) => Err(error),
        }
    }

    /// Copies a version's payload (and practice copy) out of its bucket into a private staging
    /// directory, so a restore can use it across awaits without holding the bucket lock. The
    /// staging directory is removed when the returned value drops.
    pub(crate) fn stage(
        self: &Arc<Self>,
        key: &str,
        id: &str,
        cancellation: &CancellationToken,
    ) -> Result<StagedVersion, Error> {
        self.with_version(key, id, |access| {
            let leaf = OsString::from(format!("{STAGING_PREFIX}{}", uuid::Uuid::new_v4().simple()));
            let dir = self.root.ensure_child(&leaf)?;
            let staged = StagedVersion {
                store: Arc::clone(self),
                leaf,
                dir,
                kind: access.kind(),
                version: access.version.clone(),
            };
            let mut source = access.open_payload()?;
            write_stream_payload(
                &staged.dir,
                OsStr::new(STAGED_PAYLOAD),
                &mut source,
                access.version.size,
                cancellation,
            )?;
            if let Some(practice) = access.practice_dir()? {
                let destination = staged.dir.ensure_child(OsStr::new(STAGED_PRACTICE))?;
                copy_flat_dir(&practice, &destination, cancellation)?;
            }
            Ok(staged)
        })
    }

    /// The stable key a bucket id (as listed in Settings) belongs to.
    pub(crate) fn key_for_bucket(&self, bucket_id: &str) -> Result<Option<String>, Error> {
        if !is_bucket_leaf(OsStr::new(bucket_id)) {
            return Err(Error::InvalidInput("unknown version history entry".into()));
        }
        let _global = self.global.lock();
        if existing_child(&self.root, OsStr::new(bucket_id))?.is_none() {
            return Ok(None);
        }
        Ok(self
            .read_index_at(OsStr::new(bucket_id))?
            .map(|(_, index)| index.key))
    }

    /// Removes a whole bucket: its index, payloads, practice copies and leftovers.
    pub fn delete_bucket(&self, key: &str) -> Result<(), Error> {
        self.delete_bucket_leaf(&bucket_leaf(key))
    }

    /// Removes every bucket, including ones whose index cannot be read.
    pub(crate) fn delete_all(&self) -> Result<(), Error> {
        for leaf in self.bucket_leaves()? {
            self.delete_bucket_leaf(&leaf.to_string_lossy())?;
        }
        Ok(())
    }

    fn delete_bucket_leaf(&self, leaf: &str) -> Result<(), Error> {
        let bucket_lock = self.bucket_lock(leaf);
        let _bucket_guard = bucket_lock.lock();
        let _global = self.global.lock();
        remove_dir_if_present(&self.root, OsStr::new(leaf))
    }

    pub(crate) fn summaries(&self) -> Result<Vec<BucketSummary>, Error> {
        let _global = self.global.lock();
        let mut summaries = Vec::new();
        for leaf in self.bucket_leaves()? {
            let index = match self.read_index_at(&leaf) {
                Ok(Some((_, index))) => index,
                Ok(None) => continue,
                Err(error) => {
                    log::warn!("version history skipped an unreadable index: {error}");
                    continue;
                }
            };
            summaries.push(BucketSummary {
                bytes: index.versions.iter().map(StoredVersion::stored_bytes).sum(),
                version_count: index.versions.len(),
                key: index.key,
                kind: index.kind,
                display_name: index.display_name,
                metadata: index.metadata,
            });
        }
        Ok(summaries)
    }

    /// Every key with data in the store. Bounded like the store itself: at most `MAX_BUCKETS`
    /// buckets and as many enabled databases.
    pub(crate) fn tracked_keys(&self) -> Result<TrackedKeys, Error> {
        let _global = self.global.lock();
        Ok(TrackedKeys {
            buckets: self.bucket_leaves()?.into_iter().collect(),
            enabled_databases: self.settings()?.enabled_databases,
        })
    }

    /// The persisted settings. A missing file is the default (no database has history on); an
    /// unreadable one is an error, so a toggle never overwrites settings it could not read.
    fn settings(&self) -> Result<StoreSettings, Error> {
        match read_json::<StoreSettings>(&self.root, SETTINGS_FILE_NAME, MAX_SETTINGS_BYTES)? {
            Some(settings) if settings.version == STORE_VERSION => Ok(settings),
            Some(_) => Err(Error::Conflict(
                "version history settings were written by a newer Studio".into(),
            )),
            None => Ok(StoreSettings {
                version: STORE_VERSION,
                enabled_databases: BTreeSet::new(),
            }),
        }
    }

    pub(crate) fn database_enabled(&self, key: &str) -> Result<bool, Error> {
        let _global = self.global.lock();
        Ok(self.settings()?.enabled_databases.contains(key))
    }

    pub(crate) fn set_database_enabled(&self, key: &str, enabled: bool) -> Result<(), Error> {
        let _global = self.global.lock();
        let mut settings = self.settings()?;
        if settings.enabled_databases.contains(key) == enabled {
            return Ok(());
        }
        if enabled {
            if settings.enabled_databases.len() >= MAX_BUCKETS {
                return Err(Error::ResourceLimit(
                    "version history holds too many databases".into(),
                ));
            }
            settings.enabled_databases.insert(key.to_owned());
        } else {
            settings.enabled_databases.remove(key);
        }
        write_json(&self.root, SETTINGS_FILE_NAME, &settings)
    }
}

/// A version copied out for a restore; see [`VersionStore::stage`].
pub(crate) struct StagedVersion {
    store: Arc<VersionStore>,
    leaf: OsString,
    dir: AuthorizedDir,
    pub kind: VersionKind,
    pub version: StoredVersion,
}

impl StagedVersion {
    pub(crate) fn payload(&self) -> Result<OwnedFile, Error> {
        self.dir.open_regular_relative(Path::new(STAGED_PAYLOAD))
    }

    pub(crate) fn practice(&self) -> Result<Option<AuthorizedDir>, Error> {
        existing_child(&self.dir, OsStr::new(STAGED_PRACTICE))
    }
}

impl Drop for StagedVersion {
    fn drop(&mut self) {
        if let Err(error) = remove_dir_if_present(&self.store.root, &self.leaf) {
            log::warn!("version history staging could not be removed: {error}");
        }
    }
}

/// Copies every regular file of `source` (one level) into `destination`.
fn copy_flat_dir(
    source: &AuthorizedDir,
    destination: &AuthorizedDir,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    for entry in source.entries(&mut |_| true)? {
        if entry.kind != DirectoryEntryKind::RegularFile {
            continue;
        }
        let mut input = source.open_regular_relative(Path::new(&entry.name))?;
        let size = input.metadata()?.len();
        write_stream_payload(destination, &entry.name, &mut input, size, cancellation)?;
    }
    Ok(())
}

/// One payload as [`VersionStore::payloads`] lists it.
pub struct PayloadName {
    bucket: OsString,
    id: String,
    kind: VersionKind,
}

impl std::fmt::Display for PayloadName {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} in {}", self.id, self.bucket.to_string_lossy())
    }
}

/// A payload in its bucket, valid while [`VersionStore::with_payload`] or
/// [`VersionStore::with_version`] runs.
pub struct StoredPayload<'a> {
    bucket: &'a AuthorizedDir,
    id: &'a str,
    pub kind: VersionKind,
}

impl StoredPayload<'_> {
    pub fn open_payload(&self) -> Result<OwnedFile, Error> {
        self.bucket
            .open_regular_relative(Path::new(&payload_leaf(self.id, self.kind)))
    }

    pub fn database_target(&self) -> Result<DatabaseFileTarget, Error> {
        self.bucket
            .database_target(&payload_leaf(self.id, self.kind))
    }

    /// The photo ids recorded for this payload, or `None` when they must be read from it. A list
    /// that cannot be used is not an error: the payload never changes and still holds the ids.
    pub fn photo_ids(&self) -> Option<BTreeSet<String>> {
        let leaf = photo_list_leaf(self.id);
        match read_json::<PhotoList>(self.bucket, &leaf, MAX_PHOTO_LIST_BYTES) {
            Ok(list) => list
                .filter(|list| list.version == PHOTO_LIST_VERSION)
                .map(|list| list.photos),
            Err(error) => {
                log::warn!(
                    "photo list of version {} could not be read: {}",
                    self.id,
                    error.diagnostic()
                );
                None
            }
        }
    }

    /// Records the photo ids read from this payload. Without the list they are read again.
    pub fn record_photo_ids(&self, photos: BTreeSet<String>) {
        let list = PhotoList {
            version: PHOTO_LIST_VERSION,
            photos,
        };
        let leaf = photo_list_leaf(self.id);
        if let Err(error) = write_json(self.bucket, &leaf, &list) {
            log::warn!(
                "photo list of version {} could not be saved: {}",
                self.id,
                error.diagnostic()
            );
        }
    }
}

/// A version's payload, valid while [`VersionStore::with_version`] runs.
pub(crate) struct VersionAccess<'a> {
    payload: StoredPayload<'a>,
    pub version: StoredVersion,
}

impl VersionAccess<'_> {
    pub(crate) fn kind(&self) -> VersionKind {
        self.payload.kind
    }

    pub(crate) fn open_payload(&self) -> Result<OwnedFile, Error> {
        self.payload.open_payload()
    }

    pub(crate) fn database_target(&self) -> Result<DatabaseFileTarget, Error> {
        self.payload.database_target()
    }

    pub(crate) fn practice_dir(&self) -> Result<Option<AuthorizedDir>, Error> {
        if !self.version.has_practice {
            return Ok(None);
        }
        existing_child(self.payload.bucket, &practice_leaf(&self.version.id))
    }
}

/// Copies `source` (from its start, `size` bytes) into a new temporary payload leaf.
pub(crate) fn write_stream_payload(
    bucket: &AuthorizedDir,
    leaf: &OsStr,
    source: &mut OwnedFile,
    size: u64,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    let (mut file, _) = create_regular_at(bucket.descriptor(), leaf, NewEntryAccess::Private)?;
    crate::pgn::copy_range(source, &mut file, 0, size, cancellation)?;
    file.sync_all()?;
    Ok(())
}

/// Creates an empty temporary payload leaf and fills it through SQLite's online backup.
pub(crate) fn write_database_payload(
    bucket: &AuthorizedDir,
    leaf: &OsStr,
    source: &DatabaseFileTarget,
    cancellation: &CancellationToken,
) -> Result<(u64, Option<String>), Error> {
    let (file, _) = create_regular_at(bucket.descriptor(), leaf, NewEntryAccess::Private)?;
    file.sync_all()?;
    drop(file);
    let destination = bucket.database_target(leaf)?;
    crate::db::bound_sqlite::backup_bound_database(source, &destination, cancellation)?;
    crate::version_history::detach_from_wal(&destination)?;
    crate::version_history::database_version_info(&destination)
}

/// Writes `bytes` as a payload of `games` games without a practice copy.
#[cfg(any(test, feature = "test-support"))]
pub fn bytes_writer(bytes: impl Into<Vec<u8>>, games: u64) -> PayloadWriter<'static> {
    let bytes = bytes.into();
    Box::new(move |bucket, leaf, _| {
        let (mut file, _) = create_regular_at(bucket.descriptor(), leaf, NewEntryAccess::Private)?;
        file.write_all(&bytes)?;
        Ok(CapturedPayload {
            game_count: games,
            has_practice: false,
            display_name: None,
        })
    })
}

/// Writes `bytes` as a PGN payload of `games` games with `deck` as its practice copy, in two files.
#[cfg(test)]
pub(crate) fn practice_writer(
    bytes: impl Into<Vec<u8>>,
    games: u64,
    deck: &[u8],
) -> PayloadWriter<'_> {
    let payload = bytes_writer(bytes, games);
    Box::new(move |bucket, leaf, practice| {
        let payload = payload(bucket, leaf, None)?;
        let practice = practice.expect("a PGN version has a practice directory");
        let (positions, reviews) = deck.split_at(deck.len() / 2);
        for (name, bytes) in [("positions.json", positions), ("reviews.json", reviews)] {
            bytes_writer(bytes, 0)(practice, OsStr::new(name), None)?;
        }
        Ok(CapturedPayload {
            has_practice: true,
            ..payload
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::infra::path_authority::{
        ensure_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot,
    };
    use std::sync::atomic::{AtomicI64, Ordering};

    struct Clock(Arc<AtomicI64>);

    impl Clock {
        fn store(&self, value: i64, _: Ordering) {
            self.0.store(value, Ordering::SeqCst);
        }
    }

    fn store_with_clock() -> (tempfile::TempDir, VersionStore, Clock) {
        let temp = tempfile::tempdir().unwrap();
        let root = ensure_app_owned_default_dir(
            &AppDataDir::for_test(temp.path()),
            AppOwnedDefaultRoot::VersionHistory,
        )
        .unwrap();
        let now = Arc::new(AtomicI64::new(1_000_000));
        let reader = now.clone();
        (
            temp,
            VersionStore::with_clock(root, Arc::new(move || reader.load(Ordering::SeqCst))),
            Clock(now),
        )
    }

    fn read_payload(store: &VersionStore, key: &str, id: &str) -> Vec<u8> {
        store
            .with_version(key, id, |access| {
                let mut bytes = Vec::new();
                access.open_payload()?.read_to_end(&mut bytes)?;
                Ok(bytes)
            })
            .unwrap()
    }

    #[test]
    fn practice_copy_is_kept_and_staging_is_removed_on_drop() {
        let (_temp, store, _clock) = store_with_clock();
        let store = Arc::new(store);
        let version = store
            .capture(
                "k1",
                VersionKind::Pgn,
                "a.pgn",
                CaptureMode::Forced,
                VersionReason::Edit,
                None,
                Box::new(|bucket, leaf, practice| {
                    let (mut file, _) =
                        create_regular_at(bucket.descriptor(), leaf, NewEntryAccess::Private)?;
                    file.write_all(b"[Event \"x\"]")?;
                    let practice = practice.expect("a PGN version has a practice directory");
                    let (mut deck, _) = create_regular_at(
                        practice.descriptor(),
                        OsStr::new("deck.json"),
                        NewEntryAccess::Private,
                    )?;
                    deck.write_all(b"{}")?;
                    Ok(CapturedPayload {
                        game_count: 1,
                        has_practice: true,
                        display_name: None,
                    })
                }),
            )
            .unwrap()
            .unwrap();
        assert!(version.has_practice);
        let staging_leaves = |store: &VersionStore| {
            store
                .root
                .entries(&mut |_| true)
                .unwrap()
                .into_iter()
                .filter(|entry| entry.name.to_string_lossy().starts_with(STAGING_PREFIX))
                .count()
        };
        let staged = store
            .stage("k1", &version.id, &CancellationToken::new())
            .unwrap();
        assert_eq!(staging_leaves(&store), 1);
        let mut bytes = Vec::new();
        staged.payload().unwrap().read_to_end(&mut bytes).unwrap();
        assert_eq!(bytes, b"[Event \"x\"]");
        let practice = staged
            .practice()
            .unwrap()
            .expect("the practice copy is staged");
        let mut deck = Vec::new();
        practice
            .open_regular_relative(Path::new("deck.json"))
            .unwrap()
            .read_to_end(&mut deck)
            .unwrap();
        assert_eq!(deck, b"{}");
        drop(practice);
        drop(staged);
        assert_eq!(staging_leaves(&store), 0);
        assert_eq!(store.list("k1").unwrap().len(), 1);
    }

    #[test]
    fn throttled_capture_takes_one_version_per_hour_and_forced_bypasses() {
        let (_temp, store, clock) = store_with_clock();
        clock.store(10_000_000, Ordering::SeqCst);
        let first = store
            .capture(
                "k1",
                VersionKind::Pgn,
                "a.pgn",
                CaptureMode::Throttled,
                VersionReason::Edit,
                None,
                bytes_writer(b"one", 1),
            )
            .unwrap()
            .unwrap();
        assert!(store
            .capture(
                "k1",
                VersionKind::Pgn,
                "a.pgn",
                CaptureMode::Throttled,
                VersionReason::Edit,
                None,
                bytes_writer(b"two", 2)
            )
            .unwrap()
            .is_none());
        let forced = store
            .capture(
                "k1",
                VersionKind::Pgn,
                "a.pgn",
                CaptureMode::Forced,
                VersionReason::BeforeRestore,
                None,
                bytes_writer(b"three", 3),
            )
            .unwrap()
            .unwrap();
        clock.store(10_000_000 + CAPTURE_INTERVAL_SECONDS, Ordering::SeqCst);
        let later = store
            .capture(
                "k1",
                VersionKind::Pgn,
                "a.pgn",
                CaptureMode::Throttled,
                VersionReason::Edit,
                None,
                bytes_writer(b"four", 4),
            )
            .unwrap()
            .unwrap();
        let listed: Vec<String> = store
            .list("k1")
            .unwrap()
            .into_iter()
            .map(|v| v.id)
            .collect();
        assert_eq!(listed[0], later.id);
        assert!(listed.contains(&forced.id) && listed.contains(&first.id));
        assert_eq!(read_payload(&store, "k1", &first.id), b"one");
        assert_eq!(store.list("k1").unwrap()[0].game_count, 4);
        assert_eq!(store.list("k1").unwrap()[0].size, 4);
    }

    #[test]
    fn retention_keeps_newest_per_kind_and_removes_payloads() {
        let (_temp, store, clock) = store_with_clock();
        let mut ids = Vec::new();
        for step in 0..(MAX_DATABASE_VERSIONS as i64 + 2) {
            clock.store(
                20_000_000 + step * CAPTURE_INTERVAL_SECONDS,
                Ordering::SeqCst,
            );
            ids.push(
                store
                    .capture(
                        "db",
                        VersionKind::Database,
                        "x.db3",
                        CaptureMode::Throttled,
                        VersionReason::Edit,
                        None,
                        bytes_writer(b"d", 1),
                    )
                    .unwrap()
                    .unwrap()
                    .id,
            );
        }
        let listed: Vec<String> = store
            .list("db")
            .unwrap()
            .into_iter()
            .map(|v| v.id)
            .collect();
        assert_eq!(listed.len(), MAX_DATABASE_VERSIONS);
        assert!(!listed.contains(&ids[0]) && !listed.contains(&ids[1]));
        let error = store.with_version("db", &ids[0], |_| Ok(())).unwrap_err();
        assert!(matches!(error, Error::InvalidInput(_)));
        let bucket = store.existing_bucket("db").unwrap().unwrap();
        assert!(bucket
            .open_regular_relative(Path::new(&payload_leaf(&ids[0], VersionKind::Database)))
            .is_err());
    }

    #[test]
    fn restore_safety_capture_keeps_the_version_being_restored() {
        let (_temp, store, clock) = store_with_clock();
        let mut ids = Vec::new();
        for step in 0..MAX_DATABASE_VERSIONS as i64 {
            clock.store(
                50_000_000 + step * CAPTURE_INTERVAL_SECONDS,
                Ordering::SeqCst,
            );
            ids.push(
                store
                    .capture(
                        "db",
                        VersionKind::Database,
                        "x.db3",
                        CaptureMode::Throttled,
                        VersionReason::Edit,
                        None,
                        bytes_writer(b"d", 1),
                    )
                    .unwrap()
                    .unwrap()
                    .id,
            );
        }
        let oldest = ids[0].clone();
        store
            .capture(
                "db",
                VersionKind::Database,
                "x.db3",
                CaptureMode::Forced,
                VersionReason::BeforeRestore,
                Some(&oldest),
                bytes_writer(b"s", 1),
            )
            .unwrap()
            .unwrap();
        let listed: Vec<String> = store
            .list("db")
            .unwrap()
            .into_iter()
            .map(|v| v.id)
            .collect();
        assert!(listed.contains(&oldest), "{listed:?}");
        assert_eq!(read_payload(&store, "db", &oldest), b"d");
    }

    /// Rewrites every version in `key`'s index.
    fn edit_versions(store: &VersionStore, key: &str, edit: impl Fn(&mut StoredVersion)) {
        let bucket = store.existing_bucket(key).unwrap().unwrap();
        let mut index = VersionStore::read_index(&bucket, key).unwrap().unwrap();
        index.versions.iter_mut().for_each(edit);
        write_json(&bucket, INDEX_FILE_NAME, &index).unwrap();
    }

    /// Sets every recorded size in `key`'s index, to put a kind over its budget cheaply.
    fn inflate_sizes(store: &VersionStore, key: &str, size: u64) {
        edit_versions(store, key, |version| version.size = size);
    }

    /// Takes a version of `key` whose payload is `PGN` and whose practice copy holds `DECK`.
    fn capture_with_practice(store: &VersionStore, key: &str) -> StoredVersion {
        store
            .capture(
                key,
                VersionKind::Pgn,
                "rep.pgn",
                CaptureMode::Forced,
                VersionReason::Edit,
                None,
                practice_writer(PGN, 1, DECK),
            )
            .unwrap()
            .unwrap()
    }

    const PGN: &[u8] = b"[Event \"x\"]";
    const DECK: &[u8] = b"a deck larger than its game";

    #[test]
    fn a_versions_space_includes_its_practice_copy() {
        let (_temp, store, _clock) = store_with_clock();
        let version = capture_with_practice(&store, "rep");
        let stored = (PGN.len() + DECK.len()) as u64;

        assert_eq!(version.size, PGN.len() as u64, "a restore copies this many");
        assert_eq!(version.stored_bytes(), stored);
        assert_eq!(store.list("rep").unwrap(), [version]);
        assert_eq!(store.summaries().unwrap()[0].bytes, stored);
    }

    #[test]
    fn practice_copies_alone_can_exceed_the_budget() {
        let (_temp, store, clock) = store_with_clock();
        let mut ids = Vec::new();
        for step in 0..3 {
            clock.store(
                80_000_000 + step * CAPTURE_INTERVAL_SECONDS,
                Ordering::SeqCst,
            );
            ids.push(capture_with_practice(&store, "rep").id);
        }
        // Over the budget with three versions, within it once the oldest is gone.
        edit_versions(&store, "rep", |version| {
            version.practice_size = PGN_BUDGET_BYTES / 2 - PGN.len() as u64;
        });
        {
            let _global = store.global.lock();
            store.evict_over_budget(VersionKind::Pgn, "", None);
        }
        let listed: Vec<String> = store
            .list("rep")
            .unwrap()
            .into_iter()
            .map(|version| version.id)
            .collect();
        assert_eq!(listed, [ids[2].clone(), ids[1].clone()]);
    }

    #[test]
    fn reopening_measures_practice_copies_an_older_studio_did_not_count() {
        let (temp, store, _clock) = store_with_clock();
        let version = capture_with_practice(&store, "rep");
        let index_path = store
            .root
            .path()
            .join(bucket_leaf("rep"))
            .join(INDEX_FILE_NAME);
        let mut index: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&index_path).unwrap()).unwrap();
        index["versions"][0]
            .as_object_mut()
            .unwrap()
            .remove("practiceSize")
            .expect("the index records the practice bytes");
        std::fs::write(&index_path, serde_json::to_vec(&index).unwrap()).unwrap();
        assert_eq!(
            store.list("rep").unwrap()[0].stored_bytes(),
            PGN.len() as u64,
            "an index without the field loads"
        );
        drop(store);

        let store = reopen(&temp);

        assert_eq!(read_payload(&store, "rep", &version.id), PGN);
        assert_eq!(store.list("rep").unwrap(), [version]);
    }

    #[test]
    fn database_budget_pressure_never_evicts_pgn_history() {
        let (_temp, store, clock) = store_with_clock();
        for step in 0..3 {
            clock.store(
                60_000_000 + step * CAPTURE_INTERVAL_SECONDS,
                Ordering::SeqCst,
            );
            store
                .capture(
                    "rep",
                    VersionKind::Pgn,
                    "rep.pgn",
                    CaptureMode::Forced,
                    VersionReason::Edit,
                    None,
                    bytes_writer(b"p", 1),
                )
                .unwrap();
            store
                .capture(
                    "db",
                    VersionKind::Database,
                    "db.db3",
                    CaptureMode::Forced,
                    VersionReason::Edit,
                    None,
                    bytes_writer(b"d", 1),
                )
                .unwrap();
        }
        inflate_sizes(&store, "db", DATABASE_BUDGET_BYTES);
        {
            let _global = store.global.lock();
            store.evict_over_budget(VersionKind::Database, "", None);
        }
        assert_eq!(
            store.list("db").unwrap().len(),
            1,
            "database versions over budget go"
        );
        assert_eq!(
            store.list("rep").unwrap().len(),
            3,
            "PGN versions are another budget"
        );
    }

    #[test]
    fn budget_eviction_keeps_the_version_being_restored() {
        let (_temp, store, clock) = store_with_clock();
        let mut ids = Vec::new();
        for step in 0..3 {
            clock.store(
                70_000_000 + step * CAPTURE_INTERVAL_SECONDS,
                Ordering::SeqCst,
            );
            ids.push(
                store
                    .capture(
                        "db",
                        VersionKind::Database,
                        "db.db3",
                        CaptureMode::Forced,
                        VersionReason::Edit,
                        None,
                        bytes_writer(b"d", 1),
                    )
                    .unwrap()
                    .unwrap()
                    .id,
            );
        }
        inflate_sizes(&store, "db", DATABASE_BUDGET_BYTES);
        {
            let _global = store.global.lock();
            store.evict_over_budget(VersionKind::Database, &bucket_leaf("db"), Some(&ids[0]));
        }
        let listed: Vec<String> = store
            .list("db")
            .unwrap()
            .into_iter()
            .map(|v| v.id)
            .collect();
        assert!(listed.contains(&ids[0]), "{listed:?}");
        assert!(listed.contains(&ids[2]), "the newest version always stays");
        assert!(!listed.contains(&ids[1]));
    }

    #[test]
    fn unreadable_settings_refuse_a_toggle_instead_of_resetting_it() {
        let (_temp, store, _clock) = store_with_clock();
        store.set_database_enabled("keep", true).unwrap();
        std::fs::write(store.root.path().join(SETTINGS_FILE_NAME), b"{broken").unwrap();
        assert!(store.database_enabled("keep").is_err());
        assert!(store.set_database_enabled("other", true).is_err());
        assert_eq!(
            std::fs::read(store.root.path().join(SETTINGS_FILE_NAME)).unwrap(),
            b"{broken"
        );
    }

    #[test]
    fn delete_all_removes_buckets_with_unreadable_indexes() {
        let (_temp, store, _clock) = store_with_clock();
        store
            .capture(
                "a",
                VersionKind::Pgn,
                "a.pgn",
                CaptureMode::Forced,
                VersionReason::Edit,
                None,
                bytes_writer(b"a", 1),
            )
            .unwrap();
        let broken = store.root.path().join(bucket_leaf("b"));
        std::fs::create_dir(&broken).unwrap();
        std::fs::write(broken.join(INDEX_FILE_NAME), b"not json").unwrap();
        store.delete_all().unwrap();
        assert!(store.bucket_leaves().unwrap().is_empty());
    }

    #[test]
    fn renderer_supplied_ids_are_validated() {
        let (_temp, store, _clock) = store_with_clock();
        for id in [
            "../index",
            "index.json",
            "",
            "0000000000000000-zzzzzzzz",
            "a-b",
        ] {
            assert!(matches!(
                store.with_version("k", id, |_| Ok(())).unwrap_err(),
                Error::InvalidInput(_)
            ));
        }
    }

    #[test]
    fn delete_version_bucket_and_summaries() {
        let (_temp, store, clock) = store_with_clock();
        clock.store(30_000_000, Ordering::SeqCst);
        let first = store
            .capture(
                "p",
                VersionKind::Pgn,
                "p.pgn",
                CaptureMode::Forced,
                VersionReason::Edit,
                None,
                bytes_writer(b"12345", 2),
            )
            .unwrap()
            .unwrap();
        store
            .capture(
                "q",
                VersionKind::Pgn,
                "q.pgn",
                CaptureMode::Forced,
                VersionReason::Edit,
                None,
                bytes_writer(b"1", 1),
            )
            .unwrap()
            .unwrap();
        let summaries = store.summaries().unwrap();
        assert_eq!(summaries.len(), 2);
        let p = summaries.iter().find(|s| s.key == "p").unwrap();
        assert_eq!(
            (p.bytes, p.version_count, p.display_name.as_str()),
            (5, 1, "p.pgn")
        );
        assert_eq!(store.list("p").unwrap()[0].id, first.id);
        store.delete_bucket("p").unwrap();
        assert!(store.list("p").unwrap().is_empty());
        store.delete_bucket("q").unwrap();
        assert!(store.existing_bucket("q").unwrap().is_none());
    }

    #[test]
    fn failed_payload_writer_leaves_no_version_or_temp_file() {
        let (_temp, store, _clock) = store_with_clock();
        let error = store
            .capture(
                "f",
                VersionKind::Pgn,
                "f.pgn",
                CaptureMode::Forced,
                VersionReason::Edit,
                None,
                Box::new(|bucket, leaf, _| {
                    let (mut file, _) =
                        create_regular_at(bucket.descriptor(), leaf, NewEntryAccess::Private)?;
                    file.write_all(b"partial")?;
                    Err(Error::Cancellation)
                }),
            )
            .unwrap_err();
        assert!(matches!(error, Error::Cancellation));
        assert!(store.list("f").unwrap().is_empty());
        let bucket = store.existing_bucket("f").unwrap().unwrap();
        assert!(bucket.entries(&mut |_| true).unwrap().is_empty());
    }

    /// Every entry of the bucket for `key`, sorted.
    fn bucket_entries(store: &VersionStore, key: &str) -> Vec<String> {
        let bucket = store.existing_bucket(key).unwrap().unwrap();
        let mut names: Vec<String> = bucket
            .entries(&mut |_| true)
            .unwrap()
            .into_iter()
            .map(|entry| entry.name.to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    /// One indexed version of `key` with a practice copy and a SQLite side file, beside the
    /// temporary and unindexed data an interrupted capture leaves. Returns the entries that
    /// belong to the indexed version, then the unindexed ones.
    fn bucket_with_crash_leftovers(store: &VersionStore, key: &str) -> (Vec<String>, Vec<String>) {
        let version = store
            .capture(
                key,
                VersionKind::Database,
                "x.db3",
                CaptureMode::Forced,
                VersionReason::Edit,
                None,
                bytes_writer(b"kept", 1),
            )
            .unwrap()
            .unwrap();
        let bucket = store.root.path().join(bucket_leaf(key));
        let orphan = new_version_id(5);
        let version_data = |id: &str| {
            vec![
                format!("{id}{PRACTICE_DIR_SUFFIX}"),
                format!("{id}.db3"),
                format!("{id}.db3-wal"),
                format!("{id}{PHOTO_LIST_SUFFIX}"),
            ]
        };
        let kept = version_data(&version.id);
        let mut unindexed = version_data(&orphan);
        unindexed.push(format!("{orphan}.pgn"));
        let temporary: Vec<String> = version_data(&orphan)
            .into_iter()
            .map(|name| format!("{TEMP_PREFIX}{name}"))
            .collect();
        for name in kept.iter().chain(&unindexed).chain(&temporary) {
            let path = bucket.join(name);
            if name.ends_with(PRACTICE_DIR_SUFFIX) {
                std::fs::create_dir(&path).unwrap();
                std::fs::write(path.join("deck.json"), b"{}").unwrap();
            } else if !path.exists() {
                std::fs::write(&path, b"partial").unwrap();
            }
        }
        std::fs::write(bucket.join("notes.txt"), b"not ours").unwrap();
        (kept, unindexed)
    }

    #[test]
    fn retention_removes_the_photo_list_with_its_version() {
        let (_temp, store, clock) = store_with_clock();
        for step in 0..=MAX_PGN_VERSIONS as i64 {
            clock.store(50_000_000 + step, Ordering::SeqCst);
            store
                .capture(
                    "p",
                    VersionKind::Pgn,
                    "p.pgn",
                    CaptureMode::Forced,
                    VersionReason::Edit,
                    None,
                    bytes_writer(b"x", 1),
                )
                .unwrap();
            for name in store.payloads().unwrap() {
                store
                    .with_payload(&name, |payload| payload.record_photo_ids(BTreeSet::new()))
                    .unwrap()
                    .expect("the payload is there");
            }
        }
        let lists: BTreeSet<String> = bucket_entries(&store, "p")
            .into_iter()
            .filter_map(|name| name.strip_suffix(PHOTO_LIST_SUFFIX).map(str::to_owned))
            .collect();
        let kept: BTreeSet<String> = store
            .list("p")
            .unwrap()
            .into_iter()
            .map(|version| version.id)
            .collect();
        assert_eq!(kept.len(), MAX_PGN_VERSIONS);
        assert_eq!(lists, kept);
    }

    #[test]
    fn only_a_payload_that_is_gone_counts_as_removed_after_it_was_listed() {
        let (_temp, store, _clock) = store_with_clock();
        store
            .capture(
                "p",
                VersionKind::Pgn,
                "p.pgn",
                CaptureMode::Forced,
                VersionReason::Edit,
                None,
                bytes_writer(b"x", 1),
            )
            .unwrap();
        let listed = store.payloads().unwrap();
        assert_eq!(listed.len(), 1);
        let version = store.list("p").unwrap().remove(0);
        let bucket = store.existing_bucket("p").unwrap().unwrap();
        VersionStore::remove_payload(&bucket, &version.id, VersionKind::Pgn);
        drop(bucket);
        assert!(store.with_payload(&listed[0], |_| ()).unwrap().is_none());
        let in_its_place = store
            .root
            .path()
            .join(bucket_leaf("p"))
            .join(payload_leaf(&version.id, VersionKind::Pgn));
        std::fs::create_dir(&in_its_place).unwrap();
        assert!(
            store.with_payload(&listed[0], |_| ()).is_err(),
            "a version that cannot be looked at is not taken for a removed one"
        );
        store.delete_bucket("p").unwrap();
        assert!(store.with_payload(&listed[0], |_| ()).unwrap().is_none());
        assert!(
            store.existing_bucket("p").unwrap().is_none(),
            "looking for it does not bring its folder back"
        );
    }

    fn sorted(names: impl IntoIterator<Item = String>) -> Vec<String> {
        let mut names: Vec<String> = names.into_iter().collect();
        names.sort();
        names
    }

    fn reopen(temp: &tempfile::TempDir) -> VersionStore {
        VersionStore::open(
            ensure_app_owned_default_dir(
                &AppDataDir::for_test(temp.path()),
                AppOwnedDefaultRoot::VersionHistory,
            )
            .unwrap(),
        )
    }

    #[test]
    fn reopening_removes_what_an_interrupted_capture_left() {
        let (temp, store, _clock) = store_with_clock();
        let (kept, _) = bucket_with_crash_leftovers(&store, "db");
        let id = store.list("db").unwrap()[0].id.clone();
        drop(store);

        let store = reopen(&temp);

        let others = [INDEX_FILE_NAME.to_owned(), "notes.txt".to_owned()];
        assert_eq!(
            bucket_entries(&store, "db"),
            sorted(kept.into_iter().chain(others))
        );
        assert_eq!(read_payload(&store, "db", &id), b"kept");
    }

    #[test]
    fn reopening_without_a_usable_index_removes_only_temporary_copies() {
        for index in [
            Some(&b"{broken"[..]),
            Some(
                &br#"{"version":2,"key":"db","kind":"database","displayName":"x","versions":[]}"#[..],
            ),
            None,
        ] {
            let (temp, store, _clock) = store_with_clock();
            let (kept, unindexed) = bucket_with_crash_leftovers(&store, "db");
            let index_path = store
                .root
                .path()
                .join(bucket_leaf("db"))
                .join(INDEX_FILE_NAME);
            match index {
                Some(bytes) => std::fs::write(&index_path, bytes).unwrap(),
                None => std::fs::remove_file(&index_path).unwrap(),
            }
            drop(store);

            let store = reopen(&temp);

            let others = index
                .map(|_| INDEX_FILE_NAME.to_owned())
                .into_iter()
                .chain(["notes.txt".to_owned()]);
            assert_eq!(
                bucket_entries(&store, "db"),
                sorted(kept.into_iter().chain(unindexed).chain(others))
            );
        }
    }

    #[test]
    fn database_settings_round_trip() {
        let (_temp, store, _clock) = store_with_clock();
        assert!(!store.database_enabled("d1").unwrap());
        store.set_database_enabled("d1", true).unwrap();
        store.set_database_enabled("d2", true).unwrap();
        assert!(store.database_enabled("d1").unwrap());
        store.set_database_enabled("d1", false).unwrap();
        assert!(!store.database_enabled("d1").unwrap() && store.database_enabled("d2").unwrap());
        store.set_database_enabled("d2", false).unwrap();
        assert!(!store.database_enabled("d2").unwrap());
    }

    #[test]
    fn eviction_spares_each_bucket_newest_version() {
        let (_temp, store, clock) = store_with_clock();
        // Two buckets whose sizes are recorded far above the budget: only older versions go.
        for (step, key) in [(0, "a"), (1, "a"), (2, "b"), (3, "b")] {
            clock.store(
                40_000_000 + step * CAPTURE_INTERVAL_SECONDS,
                Ordering::SeqCst,
            );
            store
                .capture(
                    key,
                    VersionKind::Pgn,
                    key,
                    CaptureMode::Forced,
                    VersionReason::Edit,
                    None,
                    bytes_writer(b"x", 1),
                )
                .unwrap();
        }
        // Inflate recorded sizes so the budget is exceeded.
        for key in ["a", "b"] {
            inflate_sizes(&store, key, PGN_BUDGET_BYTES / 2);
        }
        {
            let _global = store.global.lock();
            store.evict_over_budget(VersionKind::Pgn, "", None);
        }
        assert_eq!(store.list("a").unwrap().len(), 1);
        assert_eq!(store.list("b").unwrap().len(), 1);
    }

    #[test]
    fn tags_that_would_fill_the_index_are_left_out_but_the_type_stays() {
        use crate::file_workspace::WorkspaceFileType;
        let (_temp, store, _clock) = store_with_clock();
        store
            .capture(
                "k1",
                VersionKind::Pgn,
                "a.pgn",
                CaptureMode::Forced,
                VersionReason::Edit,
                None,
                bytes_writer("[Event \"x\"]", 1),
            )
            .unwrap();
        let recorded = |tags: Vec<String>| {
            store
                .record_metadata("k1", || {
                    Ok(WorkspaceMetadata {
                        file_type: WorkspaceFileType::Repertoire,
                        tags,
                    })
                })
                .unwrap();
            store.summaries().unwrap().remove(0).metadata.unwrap()
        };
        let largest = vec!["t".repeat(MAX_INDEXED_TAG_BYTES - 1)];
        assert_eq!(recorded(largest.clone()).tags, largest);
        let kept = recorded(vec!["t".repeat(MAX_INDEXED_TAG_BYTES)]);
        assert_eq!(kept.file_type, WorkspaceFileType::Repertoire);
        assert!(kept.tags.is_empty());
        assert_eq!(store.list("k1").unwrap().len(), 1);
    }
}
