//! Schema-versioned native sync state stored in the app-owned `library-sync` directory (S-2).

use crate::{
    error::Error,
    infra::path_authority::{AuthorizedDir, FileWorkspaceHandle},
    library_sync::{
        transfer::sha256_hex,
        wire::{is_valid_studio_file_id, LibraryFileKind, LibraryRejectionCode, RejectionScope},
        LibrarySyncFileStatus, LibrarySyncGameHeader, LibrarySyncGameProblem, LibrarySyncHandle,
    },
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    ffi::{OsStr, OsString},
    io::{Read, Write},
    path::Path,
};

pub(crate) const STATE_FILE_NAME: &str = "library-sync-state.json";
pub(crate) const STATE_VERSION: u32 = 1;
pub(crate) const MAX_STATE_ENTRIES: usize = 4096;
const MAX_STATE_BYTES: u64 = 8 * 1024 * 1024;
/// Dropped deselections kept; the oldest go first.
const MAX_REMEMBERED_DESELECTIONS: usize = 512;
/// What "Create file" writes. Every new file holds it, so it identifies none.
pub(crate) const NEW_FILE_PGN: &[u8] = b"*";

/// The id of an item the website does not know yet.
pub(crate) fn new_studio_file_id() -> String {
    uuid::Uuid::new_v4().hyphenated().to_string()
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum SyncMode {
    #[default]
    Off,
    On,
    Removing,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FileRejection {
    pub content_sha256: String,
    pub code: LibraryRejectionCode,
    pub game_number: Option<u32>,
    /// Absent in state written before the website named a reason (schema v1 stays readable).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub problem: Option<LibrarySyncGameProblem>,
    /// Absent in state written before Studio read the rejected game's header.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header: Option<LibrarySyncGameHeader>,
    /// The name and kind the rejected upload sent. Absent in state written before Studio
    /// remembered request rejections.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request: Option<RejectedRequest>,
    /// Fingerprint of the account's website files the rejected upload ran against
    /// ([`crate::library_sync::planner::account_listing_fingerprint`]). Absent in state written
    /// before Studio remembered account-capacity rejections.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_listing: Option<String>,
}

/// What a rejected upload sent besides the bytes.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RejectedRequest {
    pub name: String,
    pub kind: LibraryFileKind,
}

impl FileRejection {
    pub(crate) fn file_status(&self) -> LibrarySyncFileStatus {
        self.code
            .to_file_status(self.game_number, self.problem, self.header.clone())
    }

    /// The website would answer an upload of these bytes, with this name and kind, against this
    /// account listing the same way, so an automatic run does not send it again. A key the
    /// rejection did not record never holds: the upload is retried rather than skipped forever.
    pub(crate) fn holds(
        &self,
        content_sha256: &str,
        name: &str,
        kind: LibraryFileKind,
        account_listing: &str,
    ) -> bool {
        if self.content_sha256 != content_sha256 {
            return false;
        }
        match self.code.memo_scope() {
            RejectionScope::Bytes => true,
            RejectionScope::Request => self
                .request
                .as_ref()
                .is_some_and(|request| request.name == name && request.kind == kind),
            RejectionScope::Account => self.account_listing.as_deref() == Some(account_listing),
        }
    }
}

/// Relative locator persisted via the shared `linked_collections` helpers (CR-2).
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub(crate) struct StoredLocator(
    #[serde(
        serialize_with = "crate::db::linked_collections::serialize_locator",
        deserialize_with = "crate::db::linked_collections::deserialize_locator"
    )]
    pub Vec<OsString>,
);

/// Origin of a synced item. Defaults to `File` so v1 state files without `source` keep loading.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum SyncSource {
    #[default]
    File,
    Database,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SyncEntry {
    #[serde(default)]
    pub source: SyncSource,
    #[serde(
        serialize_with = "crate::db::linked_collections::serialize_locator",
        deserialize_with = "crate::db::linked_collections::deserialize_locator"
    )]
    pub locator: Vec<OsString>,
    /// Current-session handle; not persisted because file handles do not survive a restart (P16).
    #[serde(skip)]
    pub handle: Option<LibrarySyncHandle>,
    pub selected: bool,
    /// Hash of the local item at the latest scan (identity pass 3), not the agreed state.
    pub last_content_sha256: Option<String>,
    pub missed_scans: u32,
    pub last_rejection: Option<FileRejection>,
    /// What this device and the website last agreed on. Absent in state an older Studio wrote,
    /// and for an entry that has not been synced yet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<SyncBase>,
    /// This device removed the website copy because the user deselected the item here. Another
    /// device may still sync it; this device then leaves the website row alone.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub removed_by_deselect: bool,
    /// The registry's storage key of a database, which a file renamed or moved outside Studio
    /// inherits. Absent for PGN files, in state an older Studio wrote, and until the next scan.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub storage_key: Option<String>,
    /// Linked to a website row only because both have the same name, and the user has not said yet
    /// whether they are the same file. The row is not this device's: it is never deleted for this
    /// entry. Such an entry has no base.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub name_linked: bool,
    /// The upload whose answer this device has not seen. It lives until the answer or the next
    /// website list, which shows whether the upload arrived.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sent: Option<SentUpload>,
    /// The user ticked this item here, so it goes to the website also when another device removed
    /// it there. It lives until the website has the file or the item is unticked.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub upload_again: bool,
    /// Another device removed the website copy of this ticked item, which stays here until the
    /// user decides. Every website list says it anew ([`crate::library_sync::planner::settle_removals`]).
    #[serde(skip)]
    pub removed_elsewhere: bool,
}

impl SyncEntry {
    /// An entry that knows nothing yet but the item's place and whether it is ticked.
    pub(crate) fn new(source: SyncSource, locator: Vec<OsString>, selected: bool) -> Self {
        Self {
            source,
            locator,
            handle: None,
            selected,
            last_content_sha256: None,
            missed_scans: 0,
            last_rejection: None,
            base: None,
            removed_by_deselect: false,
            storage_key: None,
            name_linked: false,
            sent: None,
            upload_again: false,
            removed_elsewhere: false,
        }
    }

    /// Records the state this item and its website row last had in common.
    pub(crate) fn agree(&mut self, base: SyncBase) {
        self.base = Some(base);
        self.name_linked = false;
        self.sent = None;
        self.found_on_website();
    }

    /// The website has the file, so an earlier removal there is settled.
    pub(crate) fn found_on_website(&mut self) {
        self.upload_again = false;
        self.removed_elsewhere = false;
    }

    /// Records the user's tick, or that they took it away.
    pub(crate) fn select(&mut self, selected: bool) {
        if selected && self.removed_by_deselect {
            // Synced again from here: the website row decides like a first sync.
            self.removed_by_deselect = false;
            self.forget_base();
        } else if !selected && self.removed_elsewhere {
            self.mark_removed_by_deselect();
        }
        self.selected = selected;
        self.upload_again = selected;
        self.removed_elsewhere = false;
    }

    /// The website copy of this unticked item is gone. A row another device creates again later is
    /// that device's.
    pub(crate) fn mark_removed_by_deselect(&mut self) {
        self.removed_by_deselect = true;
        self.forget_base();
    }

    /// Nothing is agreed on any more: the website row decides like a first sync.
    pub(crate) fn forget_base(&mut self) {
        self.base = None;
        self.sent = None;
    }
}

/// An upload as it was sent: what the website stores when it arrives, and the name and kind the
/// local item had then. The two differ when another device renamed the website file.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SentUpload {
    pub content_sha256: String,
    pub name: String,
    pub kind: LibraryFileKind,
    pub local_name: String,
    pub local_kind: LibraryFileKind,
}

/// What sync knew when the user turned it off and kept the website copies. Only hints for the
/// first complete scan of the files, and of the databases, after it is turned on again, and for
/// the ticks shown until then: nothing is counted missing or deleted because of them.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct KeptSync {
    pub account_id: String,
    pub workspace: Option<FileWorkspaceHandle>,
    pub databases_root: Option<String>,
    pub entries: BTreeMap<String, SyncEntry>,
}

impl KeptSync {
    /// Whether the places of the entries of `source` mean the same items in these folders.
    pub(crate) fn same_folder(
        &self,
        source: SyncSource,
        workspace: Option<&FileWorkspaceHandle>,
        databases_root: Option<&str>,
    ) -> bool {
        match source {
            SyncSource::File => workspace.is_some() && self.workspace.as_ref() == workspace,
            SyncSource::Database => {
                databases_root.is_some() && self.databases_root.as_deref() == databases_root
            }
        }
    }
}

/// A deselected item whose entry was dropped because the item was gone. When it comes back, it
/// starts deselected instead of being uploaded as a new one.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RememberedDeselection {
    pub source: SyncSource,
    pub locator: StoredLocator,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content_sha256: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub storage_key: Option<String>,
}

/// The state both sides last had in common: after an upload or a download, or when both hold the
/// same content. The server half comes from a server response, the local half from the local item.
/// A rename that was not sent yet does not change the name and kind of an existing base.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SyncBase {
    pub server_version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server_sha256: Option<String>,
    pub local_sha256: String,
    pub local_name: String,
    pub local_kind: LibraryFileKind,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SyncState {
    pub version: u32,
    pub account_id: Option<String>,
    pub mode: SyncMode,
    pub workspace: Option<FileWorkspaceHandle>,
    /// Registry id of the Databases folder the database entries belong to. The id, not the path: a
    /// folder deleted and created again at the same path is another folder. Absent in state
    /// written before Studio remembered the folder and until the first scan that names one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub databases_root: Option<String>,
    /// Website copies the user asked to remove after the Databases folder changed. They stay here
    /// until the website no longer lists them.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub pending_removals: BTreeSet<String>,
    pub entries: BTreeMap<String, SyncEntry>,
    /// Deselected items that have no entry yet: chosen before the first server list, or a
    /// deselected database that came back and cannot be read yet.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pending_deselected_locators: Vec<StoredLocator>,
    /// Gate-failing database candidates explicitly selected at turn-on or via `set_file_selected`
    /// before the first complete scan mints entries.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pending_selected_locators: Vec<StoredLocator>,
    /// Deselected items that are gone, oldest first.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub remembered_deselections: Vec<RememberedDeselection>,
    /// Set by "Turn off, keep" until the first complete scans after sync is turned on again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kept: Option<KeptSync>,
}

impl Default for SyncState {
    fn default() -> Self {
        Self::off()
    }
}

impl SyncState {
    /// Whether `active_root` is another Databases folder than the one the entries belong to.
    pub(crate) fn is_other_databases_root(&self, active_root: Option<&str>) -> bool {
        matches!(
            (self.databases_root.as_deref(), active_root),
            (Some(known), Some(active)) if known != active
        )
    }

    /// Whether the website row `id` may be linked to an item here: no entry holds it and it is not
    /// waiting to be removed.
    pub(crate) fn offers_row(&self, id: &str) -> bool {
        !self.entries.contains_key(id) && !self.pending_removals.contains(id)
    }

    /// The entry `id`, also when sync was turned off with "keep" meanwhile and only the hints for
    /// the next time still hold it.
    pub(crate) fn known_entry_mut(&mut self, id: &str) -> Option<&mut SyncEntry> {
        self.entries
            .get_mut(id)
            .or_else(|| self.kept.as_mut().and_then(|kept| kept.entries.get_mut(id)))
    }

    /// Drops the entry `id`. That the user did not want the item synced stays known.
    pub(crate) fn drop_entry(&mut self, id: &str) {
        let Some(entry) = self.entries.remove(id) else {
            return;
        };
        if entry.selected {
            return;
        }
        let locator = StoredLocator(entry.locator);
        self.remembered_deselections
            .retain(|known| known.source != entry.source || known.locator != locator);
        let new_file_sha256 = sha256_hex(NEW_FILE_PGN);
        self.remembered_deselections.push(RememberedDeselection {
            source: entry.source,
            locator,
            content_sha256: entry
                .last_content_sha256
                .filter(|sha256| *sha256 != new_file_sha256),
            storage_key: entry.storage_key,
        });
        self.trim_remembered_deselections();
    }

    /// Frees the website row of the unanswered name link `id`: the item goes on under an id of its
    /// own, which is returned. `None` when `id` is no such link.
    pub(crate) fn release_name_link(&mut self, id: &str) -> Option<String> {
        if !self.entries.get(id)?.name_linked {
            return None;
        }
        let mut entry = self.entries.remove(id)?;
        entry.name_linked = false;
        let own_id = new_studio_file_id();
        self.entries.insert(own_id.clone(), entry);
        Some(own_id)
    }

    /// The hints this state leaves behind when sync is turned off and the website copies stay.
    pub(crate) fn into_kept(self) -> Option<KeptSync> {
        let Some(account_id) = self.account_id else {
            // Off already, or turned on without a run since: what was known before still holds.
            return self.kept;
        };
        let mut kept = KeptSync {
            account_id,
            workspace: self.workspace,
            databases_root: self.databases_root,
            entries: self.entries,
        };
        kept.entries.retain(|_, entry| {
            entry.handle = None;
            !entry.name_linked
        });
        // Turned off before a complete scan used up the earlier hints: the rest still holds.
        if let Some(earlier) = self
            .kept
            .filter(|earlier| earlier.account_id == kept.account_id)
        {
            if kept.databases_root.is_none() {
                kept.databases_root = earlier.databases_root.clone();
            }
            for (id, entry) in &earlier.entries {
                let place_known = kept
                    .entries
                    .values()
                    .any(|known| known.source == entry.source && known.locator == entry.locator);
                if !place_known
                    && kept.entries.len() < MAX_STATE_ENTRIES
                    && earlier.same_folder(
                        entry.source,
                        kept.workspace.as_ref(),
                        kept.databases_root.as_deref(),
                    )
                {
                    kept.entries
                        .entry(id.clone())
                        .or_insert_with(|| entry.clone());
                }
            }
        }
        (!kept.entries.is_empty()).then_some(kept)
    }

    fn trim_remembered_deselections(&mut self) {
        let excess = self
            .remembered_deselections
            .len()
            .saturating_sub(MAX_REMEMBERED_DESELECTIONS);
        self.remembered_deselections.drain(..excess);
    }

    pub(crate) fn off() -> Self {
        Self {
            version: STATE_VERSION,
            account_id: None,
            mode: SyncMode::Off,
            workspace: None,
            databases_root: None,
            pending_removals: BTreeSet::new(),
            entries: BTreeMap::new(),
            pending_deselected_locators: Vec::new(),
            pending_selected_locators: Vec::new(),
            remembered_deselections: Vec::new(),
            kept: None,
        }
    }

    /// Reads the persisted state from `directory`. An absent, unreadable, corrupt, oversized, or
    /// other-schema file reads as "sync off" and is replaced on the next write.
    pub(crate) fn load(directory: &AuthorizedDir) -> Self {
        Self::try_load(directory).unwrap_or_else(|error| {
            log::warn!("library sync state could not be read: {error}");
            Self::off()
        })
    }

    /// As [`Self::load`], but a file that is there and cannot be opened or read is an error. On
    /// Windows that includes a file that is being replaced at that moment.
    pub(crate) fn try_load(directory: &AuthorizedDir) -> Result<Self, Error> {
        let mut file = match directory.open_regular_relative(Path::new(STATE_FILE_NAME)) {
            Ok(file) => file,
            Err(error) if error.is_missing_entry() => return Ok(Self::off()),
            Err(error) => return Err(error),
        };
        let mut bytes = Vec::new();
        (&mut file)
            .take(MAX_STATE_BYTES.saturating_add(1))
            .read_to_end(&mut bytes)?;
        Ok(Self::parse(&bytes))
    }

    fn parse(bytes: &[u8]) -> Self {
        if bytes.len() as u64 > MAX_STATE_BYTES {
            log::warn!("library sync state exceeded size limit; resetting to off");
            return Self::off();
        }
        match serde_json::from_slice::<Self>(bytes) {
            Ok(mut state)
                if state.version == STATE_VERSION
                    && state.entries.len() <= MAX_STATE_ENTRIES
                    && state.pending_removals.len() <= MAX_STATE_ENTRIES =>
            {
                let before = state.entries.len();
                state.entries.retain(|id, _| is_valid_studio_file_id(id));
                state
                    .pending_removals
                    .retain(|id| is_valid_studio_file_id(id));
                state.trim_remembered_deselections();
                if let Some(kept) = &mut state.kept {
                    kept.entries.retain(|id, _| is_valid_studio_file_id(id));
                    if kept.entries.len() > MAX_STATE_ENTRIES {
                        state.kept = None;
                    }
                }
                if state.entries.len() != before {
                    log::warn!(
                        "dropped {} library sync state entries with non-UUID keys",
                        before - state.entries.len()
                    );
                }
                state
            }
            Ok(state) => {
                log::warn!(
                    "library sync state schema version {}, entry count {} or removal count {} unsupported; resetting to off",
                    state.version,
                    state.entries.len(),
                    state.pending_removals.len()
                );
                Self::off()
            }
            Err(error) => {
                log::warn!("library sync state was corrupt: {error}");
                Self::off()
            }
        }
    }

    /// Atomically persists `self` into `directory`. On failure nothing in memory changes.
    pub(crate) fn save(&self, directory: &AuthorizedDir) -> Result<(), Error> {
        let bytes = serde_json::to_vec(self)
            .map_err(|_| Error::InvalidInput("library sync state serialization failed".into()))?;
        let (_outcome, _) =
            directory.atomic_replace_leaf_identified(OsStr::new(STATE_FILE_NAME), |file| {
                file.write_all(&bytes)?;
                Ok(())
            })?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::infra::path_authority::{
        ensure_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot, PathRef,
    };

    fn test_dir() -> (tempfile::TempDir, AuthorizedDir) {
        let temp = tempfile::tempdir().unwrap();
        let dir = ensure_app_owned_default_dir(
            &AppDataDir::for_test(temp.path()),
            AppOwnedDefaultRoot::LibrarySync,
        )
        .unwrap();
        (temp, dir)
    }

    #[test]
    fn absent_corrupt_and_other_schema_read_as_off() {
        let (_temp, dir) = test_dir();
        assert_eq!(SyncState::load(&dir), SyncState::off());

        std::fs::write(dir.path().join(STATE_FILE_NAME), b"{not valid json").unwrap();
        assert_eq!(SyncState::load(&dir), SyncState::off());

        let future = serde_json::json!({
            "version": STATE_VERSION + 1,
            "accountId": "u1",
            "mode": "on",
            "workspace": null,
            "entries": {}
        });
        std::fs::write(
            dir.path().join(STATE_FILE_NAME),
            serde_json::to_vec(&future).unwrap(),
        )
        .unwrap();
        assert_eq!(SyncState::load(&dir), SyncState::off());
    }

    #[test]
    fn an_unreadable_file_is_an_error_to_try_load_and_loads_as_off() {
        let (_temp, dir) = test_dir();
        assert_eq!(SyncState::try_load(&dir).unwrap(), SyncState::off());
        // A folder of that name stands for a file that cannot be opened.
        std::fs::create_dir(dir.path().join(STATE_FILE_NAME)).unwrap();
        assert!(SyncState::try_load(&dir).is_err());
        assert_eq!(SyncState::load(&dir), SyncState::off());
    }

    #[test]
    fn too_many_pending_removals_read_as_off() {
        let (_temp, dir) = test_dir();
        let mut state = SyncState::off();
        state.mode = SyncMode::On;
        state.pending_removals = (0..=MAX_STATE_ENTRIES)
            .map(|n| format!("11111111-1111-4111-8111-{n:012}"))
            .collect();
        state.save(&dir).unwrap();
        assert_eq!(SyncState::load(&dir), SyncState::off());
    }

    fn deselected_file(name: &str, sha256: &str) -> SyncEntry {
        SyncEntry {
            last_content_sha256: Some(sha256.into()),
            missed_scans: 2,
            ..SyncEntry::new(SyncSource::File, vec![OsString::from(name)], false)
        }
    }

    #[test]
    fn dropping_an_entry_remembers_only_a_deselection_and_never_by_an_empty_file() {
        let mut state = SyncState::off();
        let ticked = SyncEntry {
            selected: true,
            ..deselected_file("ticked.pgn", "sha-1")
        };
        let new_file = sha256_hex(b"*");
        for (id, entry) in [
            ("a", ticked),
            ("b", deselected_file("b.pgn", "sha-old")),
            ("c", deselected_file("b.pgn", "sha-b")),
            ("d", deselected_file("d.pgn", &new_file)),
        ] {
            state.entries.insert(id.into(), entry);
            state.drop_entry(id);
        }
        assert!(state.entries.is_empty());
        let known: Vec<_> = state
            .remembered_deselections
            .iter()
            .map(|known| (known.locator.0[0].to_str(), known.content_sha256.as_deref()))
            .collect();
        assert_eq!(
            known,
            [(Some("b.pgn"), Some("sha-b")), (Some("d.pgn"), None)]
        );
    }

    #[test]
    fn remembered_deselections_survive_a_restart_and_stay_bounded() {
        let (_temp, dir) = test_dir();
        let mut state = SyncState::off();
        for index in 0..=MAX_REMEMBERED_DESELECTIONS {
            state
                .entries
                .insert("x".into(), deselected_file(&format!("{index}.pgn"), "sha"));
            state.drop_entry("x");
        }
        assert_eq!(
            state.remembered_deselections.len(),
            MAX_REMEMBERED_DESELECTIONS
        );
        assert_eq!(
            state.remembered_deselections[0].locator.0,
            [OsString::from("1.pgn")],
            "the oldest goes first"
        );
        state.save(&dir).unwrap();
        assert_eq!(SyncState::load(&dir), state);

        // A longer list on disk is cut, and sync stays as it is.
        let extra = state.remembered_deselections[0].clone();
        state.remembered_deselections.insert(0, extra);
        state.mode = SyncMode::On;
        state.save(&dir).unwrap();
        let loaded = SyncState::load(&dir);
        assert_eq!(loaded.mode, SyncMode::On);
        assert_eq!(
            loaded.remembered_deselections.len(),
            MAX_REMEMBERED_DESELECTIONS
        );
    }

    #[test]
    fn load_drops_non_uuid_entry_keys() {
        let (_temp, dir) = test_dir();
        let mut state = SyncState::off();
        state.mode = SyncMode::On;
        state.entries.insert(
            "11111111-1111-4111-8111-111111111111".into(),
            SyncEntry::new(SyncSource::File, vec![OsString::from("ok.pgn")], true),
        );
        state.entries.insert(
            "../evil".into(),
            SyncEntry::new(SyncSource::File, vec![OsString::from("bad.pgn")], true),
        );
        state.save(&dir).unwrap();
        let loaded = SyncState::load(&dir);
        assert_eq!(loaded.entries.len(), 1);
        assert!(loaded
            .entries
            .contains_key("11111111-1111-4111-8111-111111111111"));
    }

    #[test]
    fn save_and_load_round_trip_preserves_state_and_drops_session_handles() {
        let (_temp, dir) = test_dir();
        let workspace = FileWorkspaceHandle::new(PathRef {
            id: "ws-1".to_owned(),
        });
        let file_handle = LibrarySyncHandle::File(FileWorkspaceHandle::new(PathRef {
            id: "file-1".to_owned(),
        }));

        let mut state = SyncState {
            version: STATE_VERSION,
            account_id: Some("acct-1".into()),
            mode: SyncMode::On,
            workspace: Some(workspace.clone()),
            databases_root: Some("root-1".into()),
            pending_removals: BTreeSet::from([
                "44444444-4444-4444-8444-444444444444".into(),
                "../evil".into(),
            ]),
            entries: BTreeMap::new(),
            pending_deselected_locators: vec![StoredLocator(vec![OsString::from("skip.pgn")])],
            pending_selected_locators: vec![StoredLocator(vec![OsString::from("mega.db3")])],
            remembered_deselections: Vec::new(),
            kept: None,
        };
        state.entries.insert(
            "11111111-1111-4111-8111-111111111111".into(),
            SyncEntry {
                handle: Some(file_handle),
                last_content_sha256: Some("deadbeef".into()),
                missed_scans: 1,
                last_rejection: Some(FileRejection {
                    content_sha256: "deadbeef".into(),
                    code: LibraryRejectionCode::InvalidPgn,
                    game_number: Some(2),
                    problem: None,
                    header: None,
                    request: Some(RejectedRequest {
                        name: "Sicilian".into(),
                        kind: LibraryFileKind::Repertoire,
                    }),
                    account_listing: Some("listing-fingerprint".into()),
                }),
                ..SyncEntry::new(
                    SyncSource::File,
                    vec![OsString::from("Openings"), OsString::from("Sicilian.pgn")],
                    false,
                )
            },
        );
        state.entries.insert(
            "33333333-3333-4333-8333-333333333333".into(),
            SyncEntry {
                last_content_sha256: Some("cafebabe".into()),
                ..SyncEntry::new(
                    SyncSource::Database,
                    vec![OsString::from("personal.db3")],
                    true,
                )
            },
        );

        state.save(&dir).unwrap();
        let loaded = SyncState::load(&dir);
        assert_eq!(loaded.account_id.as_deref(), Some("acct-1"));
        assert_eq!(loaded.mode, SyncMode::On);
        assert_eq!(loaded.workspace, Some(workspace));
        assert_eq!(loaded.databases_root.as_deref(), Some("root-1"));
        assert_eq!(
            loaded.pending_removals,
            BTreeSet::from(["44444444-4444-4444-8444-444444444444".to_owned()]),
            "an id that is no UUID never reaches a request"
        );
        assert_eq!(
            loaded.pending_deselected_locators,
            vec![StoredLocator(vec![OsString::from("skip.pgn")])]
        );
        assert_eq!(
            loaded.pending_selected_locators,
            vec![StoredLocator(vec![OsString::from("mega.db3")])]
        );
        let entry = loaded
            .entries
            .get("11111111-1111-4111-8111-111111111111")
            .unwrap();
        assert_eq!(entry.source, SyncSource::File);
        assert_eq!(entry.handle, None);
        assert_eq!(
            entry.locator,
            vec![OsString::from("Openings"), OsString::from("Sicilian.pgn")]
        );
        assert!(!entry.selected);
        assert_eq!(entry.missed_scans, 1);
        assert_eq!(
            entry.last_rejection,
            Some(FileRejection {
                content_sha256: "deadbeef".into(),
                code: LibraryRejectionCode::InvalidPgn,
                game_number: Some(2),
                problem: None,
                header: None,
                request: Some(RejectedRequest {
                    name: "Sicilian".into(),
                    kind: LibraryFileKind::Repertoire,
                }),
                account_listing: Some("listing-fingerprint".into()),
            })
        );
        let db_entry = loaded
            .entries
            .get("33333333-3333-4333-8333-333333333333")
            .unwrap();
        assert_eq!(db_entry.source, SyncSource::Database);
        assert_eq!(db_entry.locator, vec![OsString::from("personal.db3")]);
    }

    #[test]
    fn a_rejection_stored_before_its_keys_existed_still_loads_and_holds_by_bytes() {
        let stored: FileRejection = serde_json::from_str(
            r#"{"contentSha256":"deadbeef","code":"invalid_pgn","gameNumber":2}"#,
        )
        .unwrap();
        assert_eq!(stored.request, None);
        assert_eq!(stored.account_listing, None);
        assert!(stored.holds("deadbeef", "Any", LibraryFileKind::Games, "any-listing"));
        assert!(!stored.holds("other", "Any", LibraryFileKind::Games, "any-listing"));
    }

    #[test]
    fn v1_state_without_source_loads_as_file_entries_and_stays_on() {
        let (_temp, dir) = test_dir();
        let workspace = FileWorkspaceHandle::new(PathRef {
            id: "ws-1".to_owned(),
        });
        let mut original = SyncState {
            version: STATE_VERSION,
            account_id: Some("acct-v1".into()),
            mode: SyncMode::On,
            workspace: Some(workspace),
            databases_root: None,
            pending_removals: BTreeSet::new(),
            entries: BTreeMap::new(),
            pending_deselected_locators: Vec::new(),
            pending_selected_locators: Vec::new(),
            remembered_deselections: Vec::new(),
            kept: None,
        };
        original.entries.insert(
            "11111111-1111-4111-8111-111111111111".into(),
            SyncEntry {
                last_content_sha256: Some("abc123".into()),
                ..SyncEntry::new(
                    SyncSource::File,
                    vec![OsString::from("Repertoire.pgn")],
                    true,
                )
            },
        );
        // Strip the additive `source` field to match a pre-database v1 persisted file.
        let mut v1_json = serde_json::to_value(&original).unwrap();
        v1_json["entries"]["11111111-1111-4111-8111-111111111111"]
            .as_object_mut()
            .unwrap()
            .remove("source");
        assert!(v1_json["entries"]["11111111-1111-4111-8111-111111111111"]
            .get("source")
            .is_none());
        std::fs::write(
            dir.path().join(STATE_FILE_NAME),
            serde_json::to_vec(&v1_json).unwrap(),
        )
        .unwrap();

        let loaded = SyncState::load(&dir);
        assert_eq!(loaded.version, STATE_VERSION);
        assert_eq!(loaded.mode, SyncMode::On);
        assert_eq!(loaded.account_id.as_deref(), Some("acct-v1"));
        assert!(loaded.pending_selected_locators.is_empty());
        let entry = loaded
            .entries
            .get("11111111-1111-4111-8111-111111111111")
            .expect("v1 entry must load");
        assert_eq!(entry.source, SyncSource::File);
        assert_eq!(entry.locator, vec![OsString::from("Repertoire.pgn")]);
        assert!(entry.selected);
    }

    #[cfg(unix)]
    #[test]
    fn non_utf8_locator_round_trips_through_shared_helpers() {
        use std::os::unix::ffi::OsStringExt;

        let (_temp, dir) = test_dir();
        let mut state = SyncState::off();
        state.mode = SyncMode::On;
        let weird = OsString::from_vec(vec![b'a', 0xff, b'.', b'p', b'g', b'n']);
        state.entries.insert(
            "22222222-2222-4222-8222-222222222222".into(),
            SyncEntry::new(SyncSource::File, vec![weird.clone()], true),
        );
        state.save(&dir).unwrap();
        let loaded = SyncState::load(&dir);
        assert_eq!(
            loaded
                .entries
                .get("22222222-2222-4222-8222-222222222222")
                .unwrap()
                .locator,
            vec![weird]
        );
    }

    #[cfg(unix)]
    #[test]
    fn unwritable_directory_returns_error() {
        use std::os::unix::fs::PermissionsExt;

        let (_temp, dir) = test_dir();
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o500)).unwrap();
        let result = SyncState::off().save(&dir);
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        assert!(result.is_err());
    }

    const ID_A: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const ID_B: &str = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const ID_C: &str = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

    fn synced_in(folder: &str, entries: &[(&str, SyncEntry)]) -> SyncState {
        let mut state = SyncState::off();
        state.mode = SyncMode::On;
        state.account_id = Some("acct-1".into());
        state.workspace = Some(FileWorkspaceHandle::new(PathRef {
            id: folder.to_owned(),
        }));
        state.entries = entries
            .iter()
            .map(|(id, entry)| ((*id).to_owned(), entry.clone()))
            .collect();
        state
    }

    /// Turned off with "keep" and on again in `folder`, before the first run.
    fn turned_on_again(state: SyncState, folder: &str) -> SyncState {
        let kept = state.into_kept();
        SyncState {
            account_id: None,
            kept,
            ..synced_in(folder, &[])
        }
    }

    #[test]
    fn keeping_remembers_ticks_but_no_unanswered_name_link_and_survives_a_restart() {
        let mut linked = deselected_file("linked.pgn", "sha-2");
        linked.selected = true;
        linked.name_linked = true;
        let state = synced_in(
            "ws-1",
            &[(ID_A, deselected_file("a.pgn", "sha-1")), (ID_B, linked)],
        );
        let off = SyncState {
            kept: state.into_kept(),
            ..SyncState::off()
        };
        let kept = off.kept.as_ref().unwrap();
        assert_eq!(kept.entries.keys().collect::<Vec<_>>(), [ID_A]);
        let (_temp, dir) = test_dir();
        off.save(&dir).unwrap();
        assert_eq!(SyncState::load(&dir), off);

        // An id that is no UUID never reaches a request.
        let mut foreign = off.clone();
        let entries = &mut foreign.kept.as_mut().unwrap().entries;
        entries.insert("../evil".into(), deselected_file("evil.pgn", "sha-3"));
        foreign.save(&dir).unwrap();
        assert_eq!(SyncState::load(&dir), off);

        // Too many hints are dropped without touching the rest of the state.
        foreign.account_id = Some("acct-1".into());
        let entries = &mut foreign.kept.as_mut().unwrap().entries;
        for n in 0..MAX_STATE_ENTRIES {
            let id = format!("11111111-1111-4111-8111-{n:012}");
            entries.insert(id, deselected_file("many.pgn", "sha-4"));
        }
        foreign.save(&dir).unwrap();
        foreign.kept = None;
        assert_eq!(SyncState::load(&dir), foreign);
    }

    #[test]
    fn an_unanswered_name_link_survives_a_restart() {
        let mut linked = deselected_file("linked.pgn", "sha-2");
        linked.name_linked = true;
        let (_temp, dir) = test_dir();
        synced_in("ws-1", &[(ID_A, linked)]).save(&dir).unwrap();
        assert!(SyncState::load(&dir).entries[ID_A].name_linked);
    }

    #[test]
    fn keeping_before_a_complete_scan_holds_on_to_the_unused_hints() {
        let first = synced_in(
            "ws-1",
            &[
                (ID_A, deselected_file("a.pgn", "sha-1")),
                (ID_B, deselected_file("b.pgn", "sha-2")),
            ],
        );
        let again = turned_on_again(first.clone(), "ws-1");
        assert_eq!(again.clone().into_kept(), first.clone().into_kept());

        // An incomplete run found only `b.pgn`, which is another item now.
        let ran = |folder: &str| {
            let mut ran = turned_on_again(first.clone(), folder);
            ran.account_id = Some("acct-1".into());
            ran.entries
                .insert(ID_C.into(), deselected_file("b.pgn", "sha-3"));
            ran
        };
        let ids = |state: SyncState| {
            state
                .into_kept()
                .unwrap()
                .entries
                .into_keys()
                .collect::<Vec<_>>()
        };
        assert_eq!(ids(ran("ws-1")), [ID_A, ID_C]);
        assert_eq!(ids(ran("ws-2")), [ID_C], "places of another folder");
        // The folder of the databases was not reached: their places still hold.
        let mut with_database = first.clone();
        with_database.databases_root = Some("root-a".into());
        with_database.entries.get_mut(ID_A).unwrap().source = SyncSource::Database;
        let mut unreached = turned_on_again(with_database, "ws-2");
        unreached.account_id = Some("acct-1".into());
        let kept = unreached.clone().into_kept().unwrap();
        assert_eq!(kept.databases_root.as_deref(), Some("root-a"));
        assert_eq!(kept.entries.keys().collect::<Vec<_>>(), [ID_A]);
        unreached.databases_root = Some("root-b".into());
        assert_eq!(unreached.into_kept(), None);

        let mut other_account = ran("ws-1");
        other_account.account_id = Some("acct-2".into());
        assert_eq!(ids(other_account), [ID_C]);
    }
}
