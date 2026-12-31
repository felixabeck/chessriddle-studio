//! Authoritative PGN collection identities and disposable, generation-qualified search caches.
use super::*;
use crate::file_workspace::{
    WorkspaceEntry, WorkspaceEntryKind, WorkspaceFileType, WorkspaceListing,
};
use crate::infra::path_authority::Place;
use crate::infra::{
    fs::{
        atomic_create_at_identified, atomic_replace_at, create_regular_at, entry_identity_at,
        is_atomic_temp_name, open_regular_at, read_bounded_bytes, read_directory_entries_at,
        remove_entry_at, require_durable, single_leaf, DirectoryEntryKind, NewEntryAccess,
        RegularFileAccess,
    },
    path_authority::{
        self as authority, AppDataDir, AppOwnedDefaultRoot, AuthorizedDir, SharedPathAuthority,
    },
};
use crate::pgn::{self, PgnRepository};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque},
    ffi::OsString,
    io::{Read, Seek, SeekFrom},
    sync::Mutex,
};
use uuid::Uuid;
mod accounts;
pub mod batch;
mod delivered;
mod edits;
mod index_rows;
mod legacy;
mod migration;
mod provider_identity;
mod reads;
pub use accounts::*;
use batch::digest_file;
pub use edits::*;
pub(super) use index_rows::*;
pub use migration::*;
pub(crate) use provider_identity::*;
pub use reads::*;

/// Why a linked collection's index database or retired copy refuses a mutation.
pub(crate) const INDEX_DATABASE_REFUSAL: &str =
    "database is an index or a retired independent copy";

const REGISTRY: &str = "registry.json";
const MAX_RECORDS: usize = 4096;
const MAX_REGISTRY_BYTES: usize = 4 * 1024 * 1024;
pub(crate) const MAX_ACCOUNT_NAME_BYTES: usize = 64;
const MAX_SELECTED_GAMES: usize = 1000;
const MAX_PLAYER_NAME_BYTES: usize = 1024;
const MIGRATION_SOURCE_OWNER_RETRY: std::time::Duration = std::time::Duration::from_millis(25);
const SOURCE_REBUILD_ATTEMPTS: usize = 3;

#[cfg(test)]
pub(crate) static RECORD_DOWNLOAD_FAILURE: crate::infra::test_hooks::KeyedTestValues<
    (String, String),
    Error,
> = crate::infra::test_hooks::KeyedTestValues::new();

pub(crate) fn supported() -> bool {
    cfg!(any(target_os = "linux", target_os = "macos"))
}

#[tauri::command]
#[specta::specta]
pub fn linked_collections_supported() -> bool {
    supported()
}

#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountIdentity {
    pub provider: String,
    pub account: String,
}

impl AccountIdentity {
    /// `account` is unused by `provider_game_id` for Lichess (Site/Link/GameId only).
    pub(crate) fn for_lichess_provider_game_id() -> Self {
        Self {
            provider: "lichess".into(),
            account: "unused".into(),
        }
    }

    fn validate(mut self) -> Result<Self, Error> {
        if !matches!(self.provider.as_str(), "lichess" | "chesscom")
            || self.account.is_empty()
            || self.account.len() > MAX_ACCOUNT_NAME_BYTES
            || !self
                .account
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        {
            return Err(Error::InvalidInput(
                "invalid collection account identity".into(),
            ));
        }
        self.account.make_ascii_lowercase();
        Ok(self)
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    id: Uuid,
    workspace: FileWorkspaceHandle,
    #[serde(
        serialize_with = "serialize_locator",
        deserialize_with = "deserialize_locator"
    )]
    locator: Vec<OsString>,
    // Retain the last verified trash binding for cleanup after authority removes the handle.
    #[serde(
        default,
        skip_serializing_if = "Vec::is_empty",
        serialize_with = "serialize_locator",
        deserialize_with = "deserialize_locator"
    )]
    trash_locator: Vec<OsString>,
    file: FileWorkspaceHandle,
    /// The source's stable path-authority storage key when it differs from `file`'s id. A
    /// rename outside Studio gives the file a fresh handle that inherits this key
    /// (`inherit_listing_practice_keys`), so the Library listing finds the record again
    /// (f-20261204-03). Absent means `file`'s own id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    source_key: Option<String>,
    /// This record's source was moved outside Studio onto another record's file, and that record
    /// now follows the key (`Registry::claim`). This record follows no key until it is bound
    /// to a file again.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    key_released: bool,
    /// Another record's file now stands at `locator` while this record's own file is gone
    /// (`Registry::claim`). The record keeps the name it is shown under, but no file is matched
    /// to it by place until it is bound to a file again.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    place_released: bool,
    identity: (u64, u64),
    #[serde(default)]
    source_epoch: u64,
    purpose: WorkspaceFileType,
    account: Option<AccountIdentity>,
    database: Option<DatabaseHandle>,
    retired_database: Option<DatabaseHandle>,
    #[serde(default)]
    pending: Option<batch::PendingBatch>,
    #[serde(default)]
    coverage_cursor_ms: Option<i64>,
    #[serde(default)]
    coverage_cursor_current: bool,
    /// The cursor comes from a Lichess download that asked for clock comments. Until one has
    /// completed, the next download starts from the beginning so the merge can give the stored
    /// clock-less copies their clocks (d-20261129-25).
    #[serde(default)]
    coverage_cursor_clocks: bool,
}

/// What a write captured about its collection, compared again before it publishes. The record's
/// persisted file identity is left out: every save replaces the file and the record only catches up
/// at the next listing, so a listing during the next save would refuse it. The source's bytes are
/// checked by the write's own snapshot, another source by `file` and `source_epoch`.
#[derive(Clone, PartialEq, Eq)]
pub(crate) struct SourceBinding {
    id: Uuid,
    workspace: FileWorkspaceHandle,
    locator: Vec<OsString>,
    file: FileWorkspaceHandle,
    source_epoch: u64,
    purpose: WorkspaceFileType,
    preserved_original: bool,
}

impl SourceBinding {
    pub(crate) fn collection(&self) -> Uuid {
        self.id
    }

    pub(crate) fn is_preserved_original(&self) -> bool {
        self.preserved_original
    }
}

impl Record {
    /// The source file's current workspace name, e.g. `GGalileo (Lichess).pgn`.
    fn source_name(&self) -> String {
        self.locator
            .last()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default()
    }

    /// The name the collection's database is shown under: the source file's current name
    /// without its extension. A linked database has no title of its own, so a renamed source
    /// is shown under its new name and the `Title` stored when the index was built is never read.
    fn database_title(&self) -> String {
        let name = self.source_name();
        std::path::Path::new(&name)
            .file_stem()
            .map_or(name.clone(), |stem| stem.to_string_lossy().into_owned())
    }

    /// Whether this is the linked collection whose games live in `file`.
    fn is_source(&self, file: &FileWorkspaceHandle) -> bool {
        self.file == *file
            && matches!(
                self.purpose,
                WorkspaceFileType::Game | WorkspaceFileType::Tournament
            )
    }

    fn is_trashed(&self) -> bool {
        !self.trash_locator.is_empty()
    }

    /// Whether a file found at `locator` belongs to this record.
    fn holds_place(&self) -> bool {
        !self.is_trashed() && !self.place_released
    }

    /// The source's stable storage key: kept across a rename outside Studio, unlike `file`.
    fn storage_key(&self) -> Option<&str> {
        (!self.key_released).then(|| self.source_key.as_deref().unwrap_or(&self.file.id.id))
    }

    /// Bind the record to `file` and remember the file's storage key while its handle is live.
    fn bind_source(&mut self, authority: &SharedPathAuthority, file: FileWorkspaceHandle) {
        self.source_key = source_storage_key(authority, &file).filter(|key| *key != file.id.id);
        self.key_released = false;
        self.place_released = false;
        self.file = file;
    }

    fn source_is_trashed(&self, authority: &SharedPathAuthority) -> bool {
        match relative_locator(authority, &self.workspace, &self.file) {
            Ok(locator) => crate::file_workspace::is_trash_locator(&locator),
            Err(_) => self.is_trashed(),
        }
    }

    fn binding(&self) -> SourceBinding {
        SourceBinding {
            id: self.id,
            workspace: self.workspace.clone(),
            locator: self.locator.clone(),
            file: self.file.clone(),
            source_epoch: self.source_epoch,
            purpose: self.purpose.clone(),
            preserved_original: false,
        }
    }
}

/// The path authority's stable storage key of a live Library file, `None` once its handle is gone.
fn source_storage_key(
    authority: &SharedPathAuthority,
    file: &FileWorkspaceHandle,
) -> Option<String> {
    authority
        .with_mut(|authority| authority.practice_storage_key(file.path_ref()))
        .ok()?
        .ok()
}

/// Whether nothing is left of a record's file at its place, so that the file system may have given
/// the inode number in the record's identity to another file. Asks the disk, because the entry of a
/// file deleted outside Studio stays until its folder is listed. A file that cannot be judged, on a
/// folder that does not answer or without permission, is not gone.
fn source_is_gone(authority: &SharedPathAuthority, file: &FileWorkspaceHandle) -> bool {
    authority
        .with_paths(&[Place::Stored(file.path_ref())], |authority| {
            authority.resolve(file.path_ref(), PathOperation::ReadPgn, &[])
        })
        .and_then(|resolved| resolved.map(drop))
        .is_err_and(|error| {
            error.is_missing_or_replaced_file()
                || matches!(error.unlabelled(), Error::UnknownPathCapability)
        })
}

/// Whether a record's file was deleted: its Library folder answers and is the one the record knows,
/// and neither the file nor anything else stands at its place. A folder that is not connected, does
/// not answer or refuses permission says nothing about its files.
fn source_is_deleted(authority: &SharedPathAuthority, record: &Record) -> bool {
    let folder_answers = authority
        .with_paths(&[Place::Stored(record.workspace.path_ref())], |authority| {
            authority.workspace_root(&record.workspace, PathOperation::ReadPgn)
        })
        .and_then(|root| root)
        .is_ok();
    folder_answers
        && !record.is_trashed()
        && source_is_gone(authority, &record.file)
        // A place that was given up belongs to another record's file.
        && (!record.holds_place()
            || matches!(
                crate::file_workspace::workspace_locator_exists(
                    authority,
                    &record.workspace,
                    &record.locator,
                ),
                Ok(false)
            ))
}

fn visit_file_entries(entries: &[WorkspaceEntry], visit: &mut impl FnMut(&WorkspaceEntry)) {
    for entry in entries {
        match entry.kind {
            WorkspaceEntryKind::File => visit(entry),
            WorkspaceEntryKind::Directory => visit_file_entries(&entry.children, visit),
        }
    }
}

fn selected_metadata(
    entries: &[WorkspaceEntry],
    file: &FileWorkspaceHandle,
) -> Option<crate::file_workspace::WorkspaceMetadata> {
    entries.iter().find_map(|entry| {
        if entry.handle == *file {
            entry.metadata.clone()
        } else {
            selected_metadata(&entry.children, file)
        }
    })
}

pub fn relative_locator(
    authority: &SharedPathAuthority,
    workspace: &FileWorkspaceHandle,
    file: &FileWorkspaceHandle,
) -> Result<Vec<OsString>, Error> {
    authority.with_paths(
        &[
            Place::Stored(workspace.path_ref()),
            Place::Stored(file.path_ref()),
        ],
        |authority| {
            let root = authority.workspace_root(workspace, PathOperation::ReadPgn)?;
            let path = authority.workspace_entry_path(file, PathOperation::ReadPgn)?;
            Ok(path
                .strip_prefix(root)
                .map_err(|_| Error::StaleGame)?
                .components()
                .map(|part| part.as_os_str().to_os_string())
                .collect())
        },
    )?
}

/// Whether the workspace's folder is still the one its handle was issued for. A folder that does not
/// answer is not gone.
fn workspace_resolves(authority: &SharedPathAuthority, workspace: &FileWorkspaceHandle) -> bool {
    authority
        .with_paths(&[Place::Stored(workspace.path_ref())], |authority| {
            authority.workspace_root(workspace, PathOperation::ReadPgn)
        })
        .and_then(|root| root)
        .map_or_else(|error| error.is_unanswered(), |_| true)
}

pub fn serialize_locator<S: serde::Serializer>(
    parts: &[OsString],
    serializer: S,
) -> Result<S::Ok, S::Error> {
    parts
        .iter()
        .map(|part| authority::NativePath::from_path(std::path::Path::new(part)))
        .collect::<Vec<_>>()
        .serialize(serializer)
}

pub fn deserialize_locator<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Vec<OsString>, D::Error> {
    Vec::<authority::NativePath>::deserialize(deserializer)?
        .into_iter()
        .map(|part| {
            part.to_path()
                .map(std::path::PathBuf::into_os_string)
                .map_err(serde::de::Error::custom)
        })
        .collect()
}

/// A file of one Library listing, as `plan_listed_records` matches it to a record.
struct ListedSource {
    handle: FileWorkspaceHandle,
    locator: Vec<OsString>,
    key: Option<String>,
}

#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Registry {
    version: u32,
    records: Vec<Record>,
    #[serde(default)]
    migrations: Vec<MigrationIntent>,
    #[serde(default)]
    creations: Vec<CreationIntent>,
    #[serde(default)]
    restores: Vec<RestoreIntent>,
    #[serde(default)]
    downloads: Vec<ProviderDownload>,
}

impl Registry {
    fn creation_for_source(
        &self,
        authority: &SharedPathAuthority,
        workspace: &FileWorkspaceHandle,
        file: &FileWorkspaceHandle,
        locator: &[OsString],
        purpose: &WorkspaceFileType,
    ) -> Result<Option<CreationIntent>, Error> {
        let mut matched = None;
        let mut source_identity = None;
        for creation in &self.creations {
            let intended_locator = creation.intended_locator()?;
            let at_locator = creation.workspace == *workspace && intended_locator == locator;
            if !at_locator
                && !matches!(
                    purpose,
                    WorkspaceFileType::Game | WorkspaceFileType::Tournament
                )
            {
                continue;
            }
            let identity = if let Some(identity) = source_identity {
                identity
            } else {
                let identity =
                    authority.with_paths(&[Place::Stored(file.path_ref())], |authority| {
                        authority
                            .resolve(file.path_ref(), PathOperation::ReadPgn, &[])?
                            .pgn_snapshot()
                            .map(|snapshot| snapshot.identity.pair())
                    })??;
                source_identity = Some(identity);
                identity
            };
            if !at_locator && creation.identity != Some(identity) {
                continue;
            }
            if matched.is_some()
                || creation.workspace != *workspace
                || intended_locator != locator
                || creation.identity != Some(identity)
                || *purpose != WorkspaceFileType::Game
                || self.records.iter().any(|record| {
                    (record.id == creation.id
                        || record.file == *file
                        || record.identity == identity && !source_is_gone(authority, &record.file)
                        || record.workspace == *workspace
                            && record.holds_place()
                            && record.locator == locator
                        || record.account.as_ref() == Some(&creation.account))
                        && !(record.id == creation.id
                            && record.workspace == *workspace
                            && record.locator == locator
                            && record.file == *file
                            && record.identity == identity
                            && record.purpose == *purpose
                            && record.account.as_ref() == Some(&creation.account))
                })
                || self.migrations.iter().any(|intent| {
                    intent.source.as_ref() == Some(file)
                        || intent.destination.as_ref() == Some(file)
                        || intent.destination_identity == Some(identity)
                        || intent.collection == Some(creation.id)
                        || intent.original_collection == Some(creation.id)
                })
            {
                return Err(Error::Conflict(
                    "account creation source ownership cannot be confirmed".into(),
                ));
            }
            matched = Some(creation.clone());
        }
        Ok(matched)
    }

    /// Record `id` has just been bound to its file and is now the only one at its place and the
    /// only one that follows its key. Another record of its workspace at the same place has lost
    /// its file and gives the place up. One that follows the same key but whose own file is gone,
    /// the one a move outside Studio left behind, gives the key up. So a file found there later, or
    /// a later rename of the file, has exactly one record to continue.
    fn claim(&mut self, authority: &SharedPathAuthority, id: Uuid) {
        let Some((workspace, locator, key)) = self
            .records
            .iter()
            .find(|record| record.id == id)
            .map(|record| {
                (
                    record.workspace.clone(),
                    record.locator.clone(),
                    record.storage_key().map(str::to_owned),
                )
            })
        else {
            return;
        };
        for other in &mut self.records {
            if other.id == id || other.workspace != workspace {
                continue;
            }
            if other.holds_place() && other.locator == locator {
                other.place_released = true;
            }
            if key.is_some()
                && other.storage_key() == key.as_deref()
                && source_storage_key(authority, &other.file).is_none()
            {
                other.key_released = true;
            }
        }
    }

    /// The other workspaces whose folder is gone and whose files `listed` continues. Only a listing
    /// that retired a file's entry hands its storage key on, and only to the file now at the same
    /// place, so a copy of a Library folder opened beside the original carries none of its keys.
    /// A workspace that still resolves keeps its records.
    fn replaced_workspaces(
        &self,
        authority: &SharedPathAuthority,
        workspace: &FileWorkspaceHandle,
        listed: &[ListedSource],
    ) -> HashSet<FileWorkspaceHandle> {
        let keys = listed
            .iter()
            .filter_map(|source| source.key.as_deref())
            .collect::<HashSet<_>>();
        self.records
            .iter()
            .filter(|record| {
                record.workspace != *workspace
                    && record.storage_key().is_some_and(|key| keys.contains(key))
            })
            .map(|record| record.workspace.clone())
            .collect::<HashSet<_>>()
            .into_iter()
            .filter(|other| !workspace_resolves(authority, other))
            .collect()
    }

    /// Which existing record each listed file continues, decided over the whole listing before
    /// any record moves, so the outcome does not depend on listing order. In turn: the record
    /// bound to the file's handle; the only record whose storage key the file inherited, either of
    /// this workspace (a source renamed outside Studio, f-20261204-03) or of one of the `replaced`
    /// ones (f-20261222-75); the record that holds the file's place. A record follows a key to
    /// another place only where no record that stays put holds that place. `None` leaves the file
    /// to a new record.
    fn plan_listed_records(
        &self,
        workspace: &FileWorkspaceHandle,
        listed: &[ListedSource],
        replaced: &HashSet<FileWorkspaceHandle>,
    ) -> Vec<Option<Uuid>> {
        let live = |record: &&Record| record.workspace == *workspace && !record.is_trashed();
        let mut planned = vec![None; listed.len()];
        let mut by_handle = BTreeMap::new();
        for (index, source) in listed.iter().enumerate() {
            if let Some(record) = self
                .records
                .iter()
                .find(|record| record.workspace == *workspace && record.file == source.handle)
            {
                planned[index] = Some(record.id);
                by_handle.insert(record.id, index);
            }
        }
        let carriers = |key: &str| {
            listed
                .iter()
                .filter(|source| source.key.as_deref() == Some(key))
                .count()
        };
        let mut followed = vec![];
        for (index, source) in listed.iter().enumerate() {
            if planned[index].is_some() {
                continue;
            }
            let Some(key) = source.key.as_deref().filter(|key| carriers(key) == 1) else {
                continue;
            };
            let candidates = self
                .records
                .iter()
                .filter(|record| {
                    live(record)
                        || replaced.contains(&record.workspace)
                            && !self.pending_destination(record.id)
                })
                .filter(|record| {
                    !by_handle.contains_key(&record.id) && record.storage_key() == Some(key)
                })
                .collect::<Vec<_>>();
            if let [only] = candidates.as_slice() {
                followed.push((index, only.id));
            }
        }
        loop {
            let moving = followed.iter().map(|(_, id)| *id).collect::<BTreeSet<_>>();
            let stays_at = |record: &Record| match by_handle.get(&record.id) {
                Some(index) => listed[*index].locator.clone(),
                None => record.locator.clone(),
            };
            let before = followed.len();
            followed.retain(|(index, id)| {
                let place = &listed[*index].locator;
                let mut holders = self
                    .records
                    .iter()
                    .filter(live)
                    .filter(|record| record.holds_place());
                // A registry saved before places were given up can name two holders of one place.
                // The one that follows the key is the one whose file is there.
                holders
                    .clone()
                    .any(|record| record.id == *id && record.locator == *place)
                    || !holders
                        .any(|record| !moving.contains(&record.id) && stays_at(record) == *place)
            });
            if followed.len() == before {
                break;
            }
        }
        let mut taken = by_handle.keys().copied().collect::<BTreeSet<_>>();
        for (index, id) in followed {
            planned[index] = Some(id);
            taken.insert(id);
        }
        for (index, source) in listed.iter().enumerate() {
            if planned[index].is_some() {
                continue;
            }
            if let Some(record) = self
                .records
                .iter()
                .filter(live)
                .filter(|record| record.holds_place())
                .find(|record| !taken.contains(&record.id) && record.locator == source.locator)
            {
                planned[index] = Some(record.id);
                taken.insert(record.id);
            }
        }
        planned
    }

    fn pending_destination(&self, collection: Uuid) -> bool {
        self.records
            .iter()
            .find(|record| record.id == collection)
            .is_some_and(|record| {
                self.migrations.iter().any(|intent| {
                    intent.choice == MigrationChoice::Database
                        && intent.collection.is_none()
                        && intent.workspace == record.workspace
                        && (intent.destination.as_ref() == Some(&record.file)
                            || intent.destination_identity == Some(record.identity))
                })
            })
    }

    /// Whether `file` is the independent database a linked collection replaced: by its handle or,
    /// once the caller knows the object on disk, by its identity, which survives a rename made
    /// outside Studio.
    fn retires_database(&self, file: &DatabaseHandle, identity: Option<(u64, u64)>) -> bool {
        self.records
            .iter()
            .any(|record| record.retired_database.as_ref() == Some(file))
            || identity.is_some_and(|identity| {
                self.migrations.iter().any(|intent| {
                    intent.collection.is_some() && intent.database_identity == identity
                })
            })
    }

    /// Whether a finished link of a database to a PGN file names this record. The registry does not
    /// load with such a link when the record is gone.
    fn is_linked_by_migration(&self, collection: Uuid) -> bool {
        self.migrations.iter().any(|intent| {
            intent.collection == Some(collection) || intent.original_collection == Some(collection)
        })
    }

    /// The other record that already follows `file`, for a collection that is to be bound to it. A
    /// record that keeps nothing but its search index gives the file up; any other refuses it.
    fn replaceable_owner(
        &self,
        collection: Uuid,
        file: &FileWorkspaceHandle,
    ) -> Result<Option<&Record>, Error> {
        let owner = self
            .records
            .iter()
            .find(|record| record.id != collection && record.file == *file);
        if owner.is_some_and(|owner| {
            owner.account.is_some()
                || owner.pending.is_some()
                || owner.retired_database.is_some()
                || owner.is_trashed()
                || self.is_linked_by_migration(owner.id)
                || self.inactive_migration_index(owner.id)
        }) {
            return Err(Error::Conflict(
                "selected source already belongs to another collection".into(),
            ));
        }
        Ok(owner)
    }

    fn inactive_migration_index(&self, collection: Uuid) -> bool {
        self.preserves_original(collection) || self.pending_destination(collection)
    }

    fn source_binding(
        &self,
        authority: &SharedPathAuthority,
        file: &FileWorkspaceHandle,
        identity: (u64, u64),
    ) -> Option<SourceBinding> {
        self.records
            .iter()
            .find(|record| {
                record.file == *file
                    || record.identity == identity
                    || CollectionService::snapshot(record, authority)
                        .is_ok_and(|source| source.identity.pair() == identity)
            })
            .map(|record| {
                let mut binding = record.binding();
                binding.preserved_original = self.preserves_original(record.id);
                binding
            })
    }

    fn preserves_original(&self, collection: Uuid) -> bool {
        self.migrations.iter().any(|intent| {
            intent.collection.is_some()
                && intent.choice == MigrationChoice::Database
                && (intent.original_collection == Some(collection)
                    || intent.original_collection.is_none()
                        && self.records.iter().any(|record| {
                            record.id == collection && intent.source.as_ref() == Some(&record.file)
                        }))
        })
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ProviderDownload {
    file: FileWorkspaceHandle,
    revision: String,
    leaf: String,
    identity: (u64, u64),
    account: AccountIdentity,
    since_ms: Option<i64>,
    through_ms: i64,
    #[serde(default)]
    coverage_cursor_current: bool,
    #[serde(default)]
    coverage_cursor_clocks: bool,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct RestoreIntent {
    migration: Uuid,
    destination: DatabaseHandle,
    identity: (u64, u64),
    completed: bool,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreationIntent {
    id: Uuid,
    workspace: FileWorkspaceHandle,
    account: AccountIdentity,
    name: String,
    identity: Option<(u64, u64)>,
    /// The folder below the workspace the file is created in, by name (`Online games`), so a
    /// retry finds it again or recreates it. Absent for intents written before folders, whose
    /// file is at the top of the workspace.
    #[serde(default)]
    folder: Option<String>,
}

impl CreationIntent {
    /// The file's locator relative to the workspace: the folder, if any, then the file.
    fn intended_locator(&self) -> Result<Vec<OsString>, Error> {
        Ok(self
            .folder
            .iter()
            .map(OsString::from)
            .chain(std::iter::once(OsString::from(
                crate::file_workspace::pgn_name(&self.name)?,
            )))
            .collect())
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum MigrationChoice {
    Pgn,
    Database,
    Decline,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MigrationIntent {
    id: Uuid,
    workspace: FileWorkspaceHandle,
    database: DatabaseHandle,
    database_identity: (u64, u64),
    database_revision: u64,
    source: Option<FileWorkspaceHandle>,
    source_revision: Option<String>,
    choice: MigrationChoice,
    account: Option<AccountIdentity>,
    destination_name: String,
    archive_identity: Option<(u64, u64)>,
    #[serde(default)]
    archive_ready: bool,
    source_archive_identity: Option<(u64, u64)>,
    #[serde(default)]
    export_identity: Option<(u64, u64)>,
    destination: Option<FileWorkspaceHandle>,
    #[serde(default)]
    destination_identity: Option<(u64, u64)>,
    collection: Option<Uuid>,
    #[serde(default)]
    original_collection: Option<Uuid>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum CollectionStatus {
    Ready,
    Stale,
    Missing,
    Retired,
    PreservedOriginal,
    Unavailable,
    Trashed,
}

#[derive(Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CollectionDescriptor {
    pub id: String,
    pub name: String,
    pub file: FileWorkspaceHandle,
    pub database: Option<DatabaseHandle>,
    pub account: Option<AccountIdentity>,
    pub status: CollectionStatus,
    pub generation: String,
    pub omitted: i32,
    pub retired_database: Option<DatabaseHandle>,
    pub fetch_since_ms: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub pending_batch: Option<FileWorkspaceHandle>,
}

#[cfg(test)]
type RebuildHook = Arc<dyn Fn() -> Result<(), Error> + Send + Sync>;

/// How many collection indexes are rebuilt at once. A rebuild for short work runs without a
/// gateway permit, so this is its only bound.
const INDEX_REBUILD_SLOTS: usize = 4;

/// The slots of the running rebuilds, each one a lock.
#[derive(Default)]
struct RebuildSlots([parking_lot::Mutex<()>; INDEX_REBUILD_SLOTS]);

impl RebuildSlots {
    fn take(
        &self,
        cancellation: &CancellationToken,
    ) -> Result<parking_lot::MutexGuard<'_, ()>, Error> {
        const POLL: std::time::Duration = std::time::Duration::from_millis(25);
        loop {
            cancellation_check(cancellation)?;
            if let Some(slot) = self.0.iter().find_map(|slot| slot.try_lock()) {
                return Ok(slot);
            }
            std::thread::sleep(POLL);
        }
    }
}

/// The registry is small and bounded. PGN bodies and membership projections stay on disk.
/// The registry lock serializes publication. Database write owners deduplicate rebuilds.
pub struct CollectionService {
    root: AuthorizedDir,
    workspace_mutation: Arc<Mutex<()>>,
    registry: Mutex<Result<Registry, String>>,
    repository: Arc<DatabaseRepository>,
    search_cache: Arc<SearchCache>,
    pgn_repository: PgnRepository,
    batch_locks: crate::infra::keyed_locks::KeyedLocks<Uuid, parking_lot::Mutex<()>>,
    migration_locks:
        crate::infra::keyed_locks::KeyedLocks<authority::PathRef, parking_lot::Mutex<()>>,
    maintenance_done: Mutex<bool>,
    rebuild_slots: RebuildSlots,
    #[cfg(test)]
    rebuild_hook: Mutex<Option<RebuildHook>>,
    #[cfg(any(test, feature = "test-support"))]
    // Its caller, the linked-collections fixture, exists only on Unix.
    #[cfg_attr(not(unix), allow(dead_code))]
    batch_preparation_injector:
        Mutex<Option<Arc<dyn crate::infra::fs::AtomicWriterInjector + Send + Sync>>>,
    #[cfg(test)]
    pub(crate) append_admission_hook: Mutex<Option<pgn::BoundedHook>>,
}

impl CollectionService {
    #[cfg(all(
        any(test, feature = "test-support"),
        any(target_os = "linux", target_os = "macos")
    ))]
    pub fn set_test_record_account(
        &self,
        workspace: &FileWorkspaceHandle,
        file: &FileWorkspaceHandle,
        account: AccountIdentity,
    ) -> Result<(), Error> {
        let token = CancellationToken::new();
        let mut guard = self.lock(&token)?;
        let mut registry = Self::state(&mut guard)?.clone();
        let record = registry
            .records
            .iter_mut()
            .find(|r| r.workspace == *workspace && r.file == *file)
            .ok_or(Error::StaleGame)?;
        record.account = Some(account);
        self.save(&mut guard, registry)
    }

    pub(crate) fn capture_binding(
        &self,
        authority: &SharedPathAuthority,
        file: &FileWorkspaceHandle,
    ) -> Result<Option<SourceBinding>, Error> {
        let selected = authority.with_paths(&[Place::Stored(file.path_ref())], |authority| {
            authority
                .resolve(file.path_ref(), PathOperation::ReadPgn, &[])?
                .pgn_snapshot()
        })??;
        let registry = Self::state(&mut *self.lock(&CancellationToken::new())?)?.clone();
        let binding = registry.source_binding(authority, file, selected.identity.pair());
        if binding
            .as_ref()
            .is_some_and(|binding| registry.pending_destination(binding.collection()))
        {
            return Err(Error::StaleGame);
        }
        Ok(binding)
    }

    pub(crate) fn validate_binding(
        &self,
        authority: &SharedPathAuthority,
        file: &FileWorkspaceHandle,
        binding: &Option<SourceBinding>,
    ) -> Result<(), Error> {
        if self.capture_binding(authority, file)? != *binding {
            return Err(Error::StaleGame);
        }
        Ok(())
    }

    fn validate_captured_binding(
        &self,
        binding: &SourceBinding,
        token: &CancellationToken,
    ) -> Result<(), Error> {
        self.require_active(binding.id, token)?;
        if self.record(binding.id, token)?.binding() != *binding {
            return Err(Error::StaleGame);
        }
        Ok(())
    }

    fn require_active(&self, id: Uuid, token: &CancellationToken) -> Result<(), Error> {
        let mut guard = self.lock(token)?;
        let registry = Self::state(&mut guard)?;
        if registry.inactive_migration_index(id)
            || registry
                .records
                .iter()
                .any(|record| record.id == id && record.is_trashed())
        {
            return Err(Error::StaleGame);
        }
        Ok(())
    }

    fn inactive_status(
        &self,
        record: &Record,
        token: &CancellationToken,
    ) -> Result<Option<CollectionStatus>, Error> {
        let mut guard = self.lock(token)?;
        let registry = Self::state(&mut guard)?;
        // A reconcile since `record` was read may have changed the file's type.
        let purpose = registry
            .records
            .iter()
            .find(|current| current.id == record.id)
            .map_or(&record.purpose, |current| &current.purpose);
        if registry.preserves_original(record.id) {
            Ok(Some(CollectionStatus::PreservedOriginal))
        } else if registry.pending_destination(record.id)
            || !matches!(
                purpose,
                WorkspaceFileType::Game | WorkspaceFileType::Tournament
            )
        {
            Ok(Some(CollectionStatus::Retired))
        } else {
            Ok(None)
        }
    }

    fn retained_files(registry: &Registry) -> HashSet<String> {
        let mut retained = HashSet::new();
        for id in registry
            .records
            .iter()
            .map(|record| record.id)
            .chain(registry.creations.iter().map(|intent| intent.id))
            .chain(registry.migrations.iter().flat_map(|intent| {
                [intent.collection, intent.original_collection]
                    .into_iter()
                    .flatten()
            }))
        {
            let leaf = format!("{id}.db3");
            for suffix in ["", "-wal", "-shm", "-journal", ".ecsi", ".integrity"] {
                retained.insert(format!("{leaf}{suffix}"));
            }
            for suffix in ["", "-wal", "-shm", "-journal"] {
                retained.insert(format!("{id}-identity.db3{suffix}"));
            }
        }
        for record in &registry.records {
            if let Some(pending) = &record.pending {
                retained.insert(format!("{}-batch.pgn", pending.id));
            }
        }
        for intent in &registry.migrations {
            for suffix in [
                "-original.db3",
                "-original.db3-wal",
                "-original.db3-shm",
                "-original.db3-journal",
                "-original.pgn",
                "-export.pgn",
            ] {
                retained.insert(format!("{}{suffix}", intent.id));
            }
        }
        retained
    }

    /// Deletes the files that only `record` and the finished `migrations` removed with it own.
    /// `candidate` is the registry without them.
    fn remove_record_files(
        &self,
        record: &Record,
        migrations: Vec<MigrationIntent>,
        candidate: &Registry,
        token: &CancellationToken,
    ) -> Result<(), Error> {
        let owned = Self::retained_files(&Registry {
            records: vec![record.clone()],
            migrations,
            ..Registry::default()
        });
        let retained = Self::retained_files(candidate);
        let primary = format!("{}.db3", record.id);
        let mut names = owned.difference(&retained).collect::<Vec<_>>();
        // Originals come last, so that an interrupted removal can still restore them.
        names.sort_by_key(|name| (name.contains("-original."), *name == &primary, *name));
        for name in names {
            cancellation_check(token)?;
            let leaf = OsStr::new(name);
            let identity = match entry_identity_at(self.root.descriptor(), leaf, false) {
                Ok(identity) => identity,
                Err(error) if error.is_missing_entry() => continue,
                Err(error) => return Err(error),
            };
            remove_entry_at(self.root.descriptor(), leaf, identity, false)?;
        }
        crate::infra::fs::sync_file(self.root.descriptor())?;
        Ok(())
    }

    fn remove_trashed_records(
        &self,
        authority: &SharedPathAuthority,
        workspace: &FileWorkspaceHandle,
        cancellation: &CancellationToken,
    ) -> Result<(), Error> {
        let records = Self::state(&mut *self.lock(cancellation)?)?
            .records
            .iter()
            .filter(|record| record.workspace == *workspace && record.is_trashed())
            .cloned()
            .collect::<Vec<_>>();
        for record in records {
            let absent = || {
                match relative_locator(authority, workspace, &record.file) {
                    Ok(_) => return Ok(false),
                    Err(error) if error.is_unanswered() => return Ok(false),
                    Err(_) => {}
                }
                crate::file_workspace::workspace_locator_exists(
                    authority,
                    workspace,
                    &record.trash_locator,
                )
                .map(|exists| !exists)
            };
            let result = (|| {
                if absent()? {
                    self.remove_record(&record, cancellation, |registry| {
                        Ok(!registry.is_linked_by_migration(record.id) && absent()?)
                    })?;
                }
                Ok(())
            })();
            if let Err(error) = result {
                if matches!(error, Error::Cancellation) {
                    return Err(error);
                }
                log::warn!(
                    "trashed collection {} cleanup will retry: {}",
                    record.id,
                    error.diagnostic()
                );
            }
        }
        Ok(())
    }

    /// Removes `record`, a finished link of a database to its file, and the files only they own.
    /// `allowed` decides under the locks. `false` means that nothing was removed, because it
    /// refused or the record changed since it was read. The files go before the record, and the
    /// index after its companions, so an interrupted removal can run again.
    fn remove_record(
        &self,
        record: &Record,
        cancellation: &CancellationToken,
        allowed: impl Fn(&Registry) -> Result<bool, Error>,
    ) -> Result<bool, Error> {
        let remove = || {
            let _workspace = crate::infra::cancellable_lock::lock_std_cancellable(
                &self.workspace_mutation,
                cancellation,
                "workspace mutation lock was poisoned",
            )?;
            let mut guard = self.lock(cancellation)?;
            let mut candidate = Self::state(&mut guard)?.clone();
            if !candidate.records.contains(record) || !allowed(&candidate)? {
                return Ok(false);
            }
            candidate.records.retain(|prior| prior.id != record.id);
            // The registry does not load with a link whose collection it lacks.
            let (finished, kept) = std::mem::take(&mut candidate.migrations)
                .into_iter()
                .partition::<Vec<_>, _>(|intent| intent.collection == Some(record.id));
            candidate.migrations = kept;
            candidate
                .restores
                .retain(|restore| finished.iter().all(|intent| intent.id != restore.migration));
            self.remove_record_files(record, finished, &candidate, cancellation)?;
            self.save(&mut guard, candidate)?;
            Ok(true)
        };
        self.with_retired_index(record, cancellation, remove)
    }

    /// Runs `operation` while the record's index is closed and cannot be opened. Database
    /// retirement precedes workspace and registry ownership, as in migration.
    fn with_retired_index<T>(
        &self,
        record: &Record,
        cancellation: &CancellationToken,
        operation: impl FnOnce() -> Result<T, Error>,
    ) -> Result<T, Error> {
        match self.target(record) {
            Ok(target) => {
                self.repository
                    .delete_exclusive_cancellable(&target, cancellation, || {
                        self.search_cache.invalidate_database(&target);
                        let result = operation();
                        self.search_cache.invalidate_database(&target);
                        result
                    })
            }
            Err(error) if error.is_missing_entry() => operation(),
            Err(error) => Err(error),
        }
    }

    /// Removes a collection whose file was deleted outside Studio, because the player asked for
    /// it. A listing never does this by itself (d-20261225-21).
    fn remove_missing(
        &self,
        authority: &SharedPathAuthority,
        id: Uuid,
        cancellation: &CancellationToken,
    ) -> Result<(), Error> {
        let workspace = self.record(id, cancellation)?.workspace;
        // A file renamed or moved outside Studio since the last listing keeps its collection.
        self.reconcile_listing(authority, &workspace, cancellation)?;
        let record = self.record(id, cancellation)?;
        let removed = self.remove_record(&record, cancellation, |registry| {
            if registry.inactive_migration_index(id) {
                return Err(Error::Conflict(
                    "a database link still needs this collection".into(),
                ));
            }
            Ok(source_is_deleted(authority, &record))
        })?;
        if !removed {
            return Err(Error::Conflict(
                "the collection's file is not known to be deleted".into(),
            ));
        }
        Ok(())
    }

    /// Deletes the index of a record that has already left the registry.
    fn discard_replaced_index(&self, record: &Record, cancellation: &CancellationToken) {
        let result = self.with_retired_index(record, cancellation, || {
            let mut guard = self.lock(cancellation)?;
            let registry = Self::state(&mut guard)?;
            self.remove_record_files(record, vec![], registry, cancellation)
        });
        if let Err(error) = result {
            log::warn!(
                "index of replaced collection {} stays until the next start: {}",
                record.id,
                error.diagnostic()
            );
        }
    }

    fn maintain(&self, cancellation: &CancellationToken) -> Result<(), Error> {
        let mut done = crate::infra::cancellable_lock::lock_std_cancellable(
            &self.maintenance_done,
            cancellation,
            "collection maintenance lock was poisoned",
        )?;
        if *done {
            return Ok(());
        }
        let registry = Self::state(&mut *self.lock(cancellation)?)?.clone();
        let retained = Self::retained_files(&registry);
        let entries = read_directory_entries_at(
            self.root.descriptor(),
            cancellation,
            Some(MAX_RECORDS * 16),
            &mut |_| true,
        )?;
        for entry in entries {
            cancellation_check(cancellation)?;
            if entry.kind != DirectoryEntryKind::RegularFile {
                continue;
            }
            let Some(name) = entry.name.to_str() else {
                continue;
            };
            let owned_temporary = is_atomic_temp_name(&entry.name);
            let owned_generation = name.get(..36).is_some_and(|id| Uuid::parse_str(id).is_ok())
                && [
                    ".db3",
                    ".db3-wal",
                    ".db3-shm",
                    ".db3-journal",
                    ".db3.ecsi",
                    ".db3.integrity",
                    "-batch.pgn",
                    "-identity.db3",
                    "-identity.db3-wal",
                    "-identity.db3-shm",
                    "-identity.db3-journal",
                ]
                .iter()
                .any(|suffix| name.get(36..) == Some(*suffix));
            if owned_temporary || owned_generation && !retained.contains(name) {
                remove_entry_at(self.root.descriptor(), &entry.name, entry.identity, false)?;
            }
        }
        let batches = self.root.ensure_child(OsStr::new("batches"))?;
        let retained_batches = registry
            .downloads
            .iter()
            .map(|receipt| receipt.leaf.as_str())
            .chain(registry.records.iter().filter_map(|record| {
                record
                    .pending
                    .as_ref()?
                    .coverage
                    .as_ref()
                    .map(|receipt| receipt.leaf.as_str())
            }))
            .collect::<HashSet<_>>();
        let entries = read_directory_entries_at(
            batches.descriptor(),
            cancellation,
            Some(MAX_RECORDS * 16),
            &mut |_| true,
        )?;
        for entry in entries {
            cancellation_check(cancellation)?;
            let Some(name) = entry.name.to_str() else {
                continue;
            };
            if entry.kind == DirectoryEntryKind::RegularFile && !retained_batches.contains(name) {
                remove_entry_at(batches.descriptor(), &entry.name, entry.identity, false)?;
            }
        }
        *done = true;
        Ok(())
    }
    pub(crate) fn contains_source(&self, file: &FileWorkspaceHandle) -> Result<bool, Error> {
        let mut guard = self.lock(&CancellationToken::new())?;
        let registry = Self::state(&mut guard)?;
        Ok(registry
            .records
            .iter()
            .any(|record| record.is_source(file) && !registry.preserves_original(record.id)))
    }

    pub(crate) fn guard_conversion_source(
        &self,
        authority: &SharedPathAuthority,
        file: &FileWorkspaceHandle,
        cancellation: &CancellationToken,
    ) -> Result<(), Error> {
        let snapshot = authority.with_paths(&[Place::Stored(file.path_ref())], |authority| {
            authority
                .resolve(file.path_ref(), PathOperation::ReadPgn, &[])?
                .pgn_snapshot()
        })??;
        let records = Self::state(&mut *self.lock(cancellation)?)?.records.clone();
        for record in records {
            if matches!(
                record.purpose,
                WorkspaceFileType::Game | WorkspaceFileType::Tournament
            ) && (record.file == *file
                || record.identity == snapshot.identity.pair()
                || Self::snapshot(&record, authority)
                    .is_ok_and(|current| current.identity == snapshot.identity))
            {
                return Err(Error::Conflict(
                    "library collection sources cannot be imported as independent databases".into(),
                ));
            }
        }
        Ok(())
    }

    pub(crate) fn refresh_source(
        &self,
        authority: &SharedPathAuthority,
        file: &FileWorkspaceHandle,
        cancellation: &CancellationToken,
    ) -> Result<(), Error> {
        let records = Self::state(&mut *self.lock(cancellation)?)?.records.clone();
        for record in records.iter().filter(|record| record.is_source(file)) {
            if self.inactive_status(record, cancellation)?.is_some() {
                continue;
            }
            if let Err(error) = self.refresh(authority, record.id, cancellation) {
                log::warn!(
                    "collection {} post-publication source refresh failed: {}",
                    record.id,
                    error.diagnostic()
                );
                return Err(error);
            }
        }
        Ok(())
    }

    pub(crate) fn export_snapshot(
        &self,
        authority: &SharedPathAuthority,
        file: &DatabaseHandle,
        cancellation: &CancellationToken,
    ) -> Result<Option<authority::PgnSnapshot>, Error> {
        let record = Self::state(&mut *self.lock(cancellation)?)?
            .records
            .iter()
            .find(|record| record.database.as_ref() == Some(file))
            .cloned();
        record
            .map(|record| {
                self.refresh(authority, record.id, cancellation)?;
                // The refresh follows a file that was renamed or replaced outside Studio.
                Self::snapshot(&self.record(record.id, cancellation)?, authority)
            })
            .transpose()
    }
    fn internal_file(
        &self,
        authority: &SharedPathAuthority,
        leaf: &str,
        operations: Vec<PathOperation>,
    ) -> Result<authority::PathRef, Error> {
        let identity = entry_identity_at(self.root.descriptor(), OsStr::new(leaf), false)?;
        let commit = authority.with_paths_unasked(|authority| {
            authority.get_or_create_persistent_file_verified(
                &self.root.path().join(leaf),
                leaf,
                operations,
                authority::VerifiedIdentity::from_pair(identity),
                authority::VerifiedIdentity::from_pair(authority::opened_file_identity(
                    self.root.descriptor(),
                )?),
                authority::RegistrationDoor::ExplicitReauthorization,
            )
        })??;
        authority::require_durable(commit.durability)?;
        Ok(commit.id)
    }
    pub fn open(
        root: AuthorizedDir,
        workspace_mutation: Arc<Mutex<()>>,
        repository: Arc<DatabaseRepository>,
        search_cache: Arc<SearchCache>,
        pgn_repository: PgnRepository,
    ) -> Self {
        let registry = Self::load(&root).map_err(|error| {
            log::warn!("collection registry unavailable: {}", error.diagnostic());
            "collection registry is unavailable and has not been overwritten".to_owned()
        });
        Self {
            root,
            workspace_mutation,
            registry: Mutex::new(registry),
            repository,
            search_cache,
            pgn_repository,
            batch_locks: Default::default(),
            migration_locks: Default::default(),
            maintenance_done: Mutex::new(false),
            rebuild_slots: RebuildSlots::default(),
            #[cfg(test)]
            rebuild_hook: Mutex::new(None),
            #[cfg(any(test, feature = "test-support"))]
            batch_preparation_injector: Mutex::new(None),
            #[cfg(test)]
            append_admission_hook: Mutex::new(None),
        }
    }

    fn load(root: &AuthorizedDir) -> Result<Registry, Error> {
        let mut file = match open_regular_at(
            root.descriptor(),
            OsStr::new(REGISTRY),
            RegularFileAccess::ReadOnly,
        ) {
            Ok(file) => file,
            Err(error) if error.is_missing_entry() => {
                return Ok(Registry {
                    version: 1,
                    ..Registry::default()
                })
            }
            Err(error) => return Err(error),
        };
        let length = file.metadata()?.len();
        let bytes = read_bounded_bytes(
            &mut file,
            length,
            MAX_REGISTRY_BYTES,
            "collection registry exceeds its size limit",
            || Ok(()),
        )?;
        let registry: Registry = serde_json::from_slice(&bytes)
            .map_err(|_| Error::InvalidInput("invalid collection registry".into()))?;
        if registry.version != 1
            || registry.records.len() > MAX_RECORDS
            || registry.migrations.len() > MAX_RECORDS
            || registry.creations.len() > MAX_RECORDS
            || registry.restores.len() > MAX_RECORDS
            || registry.downloads.len() > MAX_RECORDS
        {
            return Err(Error::InvalidInput(
                "unsupported collection registry".into(),
            ));
        }
        // Two records may name one place: a registry saved before `place_released`, or by the first
        // save in `reconcile_owned` for a source restored from the trash while another file stands
        // at its old place. The next listing leaves the place to the one whose file is there.
        let mut ids = HashSet::new();
        let mut accounts = HashSet::new();
        let mut sources = HashSet::new();
        let mut caches = HashSet::new();
        for record in &registry.records {
            if !ids.insert(record.id)
                || !sources.insert(record.file.path_ref().id.clone())
                || record.locator.is_empty()
                || record.locator.iter().any(|part| single_leaf(part).is_err())
                || record.is_trashed()
                    && (!crate::file_workspace::is_trash_locator(&record.trash_locator)
                        || record
                            .trash_locator
                            .iter()
                            .any(|part| single_leaf(part).is_err()))
                || record
                    .database
                    .as_ref()
                    .is_some_and(|file| !caches.insert(file.path_ref().id.clone()))
            {
                return Err(Error::InvalidInput(
                    "invalid collection registry identity".into(),
                ));
            }
            if let Some(account) = &record.account {
                if account.clone().validate()? != *account
                    || !accounts.insert((account.provider.clone(), account.account.clone()))
                {
                    return Err(Error::InvalidInput(
                        "invalid collection account association".into(),
                    ));
                }
            }
        }
        let mut migrations = HashSet::new();
        for intent in &registry.migrations {
            if !migrations.insert(intent.id)
                || intent.account.as_ref().is_some_and(|account| {
                    !account
                        .clone()
                        .validate()
                        .is_ok_and(|validated| validated == *account)
                })
                || intent.collection.is_some_and(|id| !ids.contains(&id))
                || intent
                    .original_collection
                    .is_some_and(|id| !ids.contains(&id) || intent.collection == Some(id))
            {
                return Err(Error::InvalidInput(
                    "invalid collection migration record".into(),
                ));
            }
            if intent.choice == MigrationChoice::Database {
                crate::file_workspace::pgn_name(&intent.destination_name)?;
            }
        }
        let mut download_accounts = HashSet::new();
        for receipt in &registry.downloads {
            if receipt.account.clone().validate()? != receipt.account
                || single_leaf(OsStr::new(&receipt.leaf)).is_err()
                || !download_accounts.insert(receipt.account.clone())
            {
                return Err(Error::InvalidInput(
                    "invalid provider staging record".into(),
                ));
            }
        }
        Ok(registry)
    }

    fn lock(
        &self,
        cancellation: &CancellationToken,
    ) -> Result<std::sync::MutexGuard<'_, Result<Registry, String>>, Error> {
        crate::infra::cancellable_lock::lock_std_cancellable(
            &self.registry,
            cancellation,
            "collection registry lock was poisoned",
        )
    }

    fn state(guard: &mut Result<Registry, String>) -> Result<&mut Registry, Error> {
        guard
            .as_mut()
            .map_err(|message| Error::Conflict(message.clone()))
    }

    fn save(&self, guard: &mut Result<Registry, String>, candidate: Registry) -> Result<(), Error> {
        if candidate.records.len() > MAX_RECORDS
            || candidate.migrations.len() > MAX_RECORDS
            || candidate.creations.len() > MAX_RECORDS
            || candidate.restores.len() > MAX_RECORDS
            || candidate.downloads.len() > MAX_RECORDS
        {
            return Err(Error::ResourceLimit(
                "too many linked collection records".into(),
            ));
        }
        let bytes = serde_json::to_vec(&candidate)
            .map_err(|_| Error::InvalidInput("collection registry cannot be encoded".into()))?;
        if bytes.len() > MAX_REGISTRY_BYTES {
            return Err(Error::ResourceLimit(
                "collection registry exceeds its size limit".into(),
            ));
        }
        let outcome = atomic_replace_at(
            self.root.descriptor(),
            OsStr::new(REGISTRY),
            NewEntryAccess::Private,
            |file| {
                file.write_all(&bytes)?;
                Ok(())
            },
        )?;
        *guard = Ok(candidate);
        require_durable(outcome, crate::error::DurabilityStage::RegistryReplacement)
    }

    fn snapshot(
        record: &Record,
        authority: &SharedPathAuthority,
    ) -> Result<authority::PgnSnapshot, Error> {
        if record.is_trashed() {
            return Err(Error::StaleGame);
        }
        if relative_locator(authority, &record.workspace, &record.file)? != record.locator {
            return Err(Error::StaleGame);
        }
        authority.with_paths(&[Place::Stored(record.file.path_ref())], |authority| {
            authority
                .resolve(record.file.path_ref(), PathOperation::ReadPgn, &[])?
                .pgn_snapshot()
        })?
    }

    fn target(&self, record: &Record) -> Result<DatabaseFileTarget, Error> {
        self.root
            .database_target(OsStr::new(&format!("{}.db3", record.id)))
    }

    fn ensure_cache(
        &self,
        authority: &SharedPathAuthority,
        record: &mut Record,
    ) -> Result<(), Error> {
        let leaf = format!("{}.db3", record.id);
        if self.target(record).is_err() {
            let (file, _) = create_regular_at(
                self.root.descriptor(),
                OsStr::new(&leaf),
                NewEntryAccess::Private,
            )?;
            file.sync_all()?;
            crate::infra::fs::sync_file(self.root.descriptor())?;
        }
        let database = authority.with_paths_unasked(|authority| {
            authority.acquire_collection_cache(
                &self.root,
                record.id,
                record.database.as_ref(),
                record.source_name(),
            )
        })??;
        record.database = Some(database);
        Ok(())
    }

    pub(crate) fn ensure_database(
        &self,
        authority: &SharedPathAuthority,
        file: &DatabaseHandle,
    ) -> Result<(), Error> {
        let token = CancellationToken::new();
        let record = Self::state(&mut *self.lock(&token)?)?
            .records
            .iter()
            .find(|record| record.database.as_ref() == Some(file))
            .cloned();
        if let Some(mut record) = record {
            self.require_active(record.id, &token)?;
            if self.target(&record).is_err() {
                self.ensure_cache(authority, &mut record)?;
            }
        }
        Ok(())
    }

    /// Reconcile current workspace metadata through the verified walk under the publication owner.
    /// Locator equality permits replacement. App-renamed handles retain their collection UUID, and
    /// so do files renamed outside Studio, through the storage key their fresh handle inherits.
    /// The same key brings the collections of a replaced folder into the workspace that now
    /// stands for it.
    pub(crate) fn reconcile(
        &self,
        authority: &SharedPathAuthority,
        workspace: &FileWorkspaceHandle,
        cancellation: &CancellationToken,
    ) -> Result<Vec<CollectionDescriptor>, Error> {
        self.discover(authority, workspace, cancellation)?;
        let records = Self::state(&mut *self.lock(cancellation)?)?
            .records
            .iter()
            .filter(|record| record.workspace == *workspace)
            .cloned()
            .collect::<Vec<_>>();
        records
            .iter()
            .map(|record| self.describe(authority, record, cancellation))
            .collect()
    }

    /// The workspace's files and the PGN files without a known game count, with the collection
    /// records brought up to date. It builds no index: a listing does not wait for one.
    pub fn discover(
        &self,
        authority: &SharedPathAuthority,
        workspace: &FileWorkspaceHandle,
        cancellation: &CancellationToken,
    ) -> Result<(WorkspaceListing, Vec<FileWorkspaceHandle>), Error> {
        self.maintain(cancellation)?;
        let listed = self.reconcile_listing(authority, workspace, cancellation)?;
        // Migration takes its database owner before workspace publication. Removing a trashed
        // collection takes both as well, so it runs after releasing workspace ownership.
        self.remove_trashed_records(authority, workspace, cancellation)?;
        Ok(listed)
    }

    /// Lists the workspace and brings the collection records up to date with it, both under the
    /// mutation lock.
    fn reconcile_listing(
        &self,
        authority: &SharedPathAuthority,
        workspace: &FileWorkspaceHandle,
        cancellation: &CancellationToken,
    ) -> Result<(WorkspaceListing, Vec<FileWorkspaceHandle>), Error> {
        self.wait_for_records(authority, workspace, cancellation)?;
        let workspace_guard = crate::infra::cancellable_lock::lock_std_cancellable(
            &self.workspace_mutation,
            cancellation,
            "workspace mutation lock was poisoned",
        )?;
        let (mut listing, missing) = crate::file_workspace::collect_tree_entries(
            authority,
            workspace,
            &workspace_guard,
            cancellation,
        )?;
        self.reconcile_owned(authority, workspace, &mut listing, cancellation)?;
        Ok((listing, missing))
    }

    /// Asks for the files and folders of every record before a lock that all databases need is
    /// taken. Only `workspace` has to answer.
    fn wait_for_records(
        &self,
        authority: &SharedPathAuthority,
        workspace: &FileWorkspaceHandle,
        cancellation: &CancellationToken,
    ) -> Result<(), Error> {
        let records = Self::state(&mut *self.lock(cancellation)?)?.records.clone();
        let mut places = vec![Place::Stored(workspace.path_ref())];
        for record in &records {
            places.push(Place::Stored(record.workspace.path_ref()));
            places.push(Place::Stored(record.file.path_ref()));
        }
        let silent = authority.wait_for_answers(&places, cancellation)?;
        if silent.contains(workspace.path_ref()) {
            return Err(crate::infra::path_authority::does_not_answer());
        }
        Ok(())
    }

    fn reconcile_owned(
        &self,
        authority: &SharedPathAuthority,
        workspace: &FileWorkspaceHandle,
        listing: &mut WorkspaceListing,
        cancellation: &CancellationToken,
    ) -> Result<(), Error> {
        if !supported() {
            return Ok(());
        }
        let mut entries = vec![];
        visit_file_entries(&listing.entries, &mut |entry| entries.push(entry.clone()));
        let mut guard = self.lock(cancellation)?;
        let mut registry = Self::state(&mut guard)?.clone();
        // Sources replaced atomically by appends or edits keep a stale persisted identity, and a
        // reused inode number of the freed old file would falsely match creation_for_source's
        // registry-wide `record.identity == identity` arm.
        for record in &mut registry.records {
            cancellation_check(cancellation)?;
            if let Ok(snapshot) = Self::snapshot(record, authority) {
                record.identity = snapshot.identity.pair();
            }
        }
        for record in registry
            .records
            .iter_mut()
            .filter(|record| record.workspace == *workspace)
        {
            if let Ok(locator) = relative_locator(authority, workspace, &record.file) {
                record.trash_locator = if crate::file_workspace::is_trash_locator(&locator) {
                    locator
                } else {
                    vec![]
                };
            }
        }
        if *Self::state(&mut guard)? != registry {
            self.save(&mut guard, registry.clone())?;
        }
        let mut listed = vec![];
        for entry in &entries {
            let locator = relative_locator(authority, workspace, &entry.handle)?;
            listed.push(ListedSource {
                handle: entry.handle.clone(),
                key: source_storage_key(authority, &entry.handle),
                locator,
            });
        }
        let replaced = registry.replaced_workspaces(authority, workspace, &listed);
        let planned = registry.plan_listed_records(workspace, &listed, &replaced);
        let mut bound = BTreeSet::new();
        for (index, entry) in entries.into_iter().enumerate() {
            cancellation_check(cancellation)?;
            let Some(mut metadata) = entry.metadata else {
                continue;
            };
            let locator = relative_locator(authority, workspace, &entry.handle)?;
            // Only the exact pending owner can complete a missing sidecar. Qualify against
            // its intended Game purpose before inspecting the actual sidecar independently.
            if registry.creations.iter().any(|creation| {
                creation.workspace == *workspace
                    && creation
                        .intended_locator()
                        .is_ok_and(|intended| intended == locator)
            }) {
                registry.creation_for_source(
                    authority,
                    workspace,
                    &entry.handle,
                    &locator,
                    &WorkspaceFileType::Game,
                )?;
                metadata = crate::file_workspace::create_missing_workspace_file_metadata(
                    authority,
                    workspace,
                    &entry.handle,
                    crate::file_workspace::WorkspaceMetadata {
                        file_type: WorkspaceFileType::Game,
                        tags: vec![],
                    },
                    cancellation,
                )?;
            }
            if let Some(current) =
                crate::file_workspace::workspace_entry_mut(&mut listing.entries, &entry.handle)
            {
                current.metadata = Some(metadata.clone());
            }
            let creation = registry.creation_for_source(
                authority,
                workspace,
                &entry.handle,
                &locator,
                &metadata.file_type,
            )?;
            let is_collection = matches!(
                metadata.file_type,
                WorkspaceFileType::Game | WorkspaceFileType::Tournament
            );
            if registry
                .records
                .iter()
                .any(|record| record.workspace != *workspace && record.file == entry.handle)
            {
                return Err(Error::Conflict(
                    "source already belongs to a different library workspace".into(),
                ));
            }
            let position = planned[index]
                .and_then(|id| registry.records.iter().position(|record| record.id == id));
            let preserved_intent = registry.migrations.iter().position(|intent| {
                intent.collection.is_some()
                    && intent.choice == MigrationChoice::Database
                    && (intent.source.as_ref() == Some(&entry.handle)
                        || position.is_some_and(|position| {
                            intent.original_collection == Some(registry.records[position].id)
                                || intent.original_collection.is_none()
                                    && intent.source.as_ref()
                                        == Some(&registry.records[position].file)
                        }))
            });
            let Some(position) = position.or_else(|| {
                if !is_collection && preserved_intent.is_none() {
                    return None;
                }
                registry.records.push(Record {
                    id: creation
                        .as_ref()
                        .map_or_else(Uuid::new_v4, |intent| intent.id),
                    workspace: workspace.clone(),
                    locator: locator.clone(),
                    trash_locator: vec![],
                    file: entry.handle.clone(),
                    source_key: None,
                    key_released: false,
                    place_released: false,
                    identity: (0, 0),
                    source_epoch: 0,
                    purpose: metadata.file_type.clone(),
                    account: creation.as_ref().map(|intent| intent.account.clone()),
                    database: None,
                    retired_database: None,
                    pending: None,
                    coverage_cursor_ms: None,
                    coverage_cursor_current: false,
                    coverage_cursor_clocks: false,
                });
                Some(registry.records.len() - 1)
            }) else {
                continue;
            };
            if let Some(intent) = preserved_intent {
                registry.migrations[intent].original_collection =
                    Some(registry.records[position].id);
            }
            let record = &mut registry.records[position];
            let moved = (record.workspace != *workspace).then(|| record.clone());
            record.workspace = workspace.clone();
            record.locator = locator;
            record.trash_locator.clear();
            record.bind_source(authority, entry.handle);
            record.purpose = metadata.file_type;
            record.identity = Self::snapshot(record, authority)?.identity.pair();
            if let Some(prior) = moved {
                match self.settle_replaced_source(authority, record, &prior, cancellation) {
                    Ok(()) => {}
                    Err(Error::Cancellation) => return Err(Error::Cancellation),
                    // The record stays where it was and gets no second one beside it, so the next
                    // listing tries again.
                    Err(error) => {
                        log::warn!(
                            "collection {} could not follow its replaced folder yet: {}",
                            prior.id,
                            error.diagnostic()
                        );
                        *record = prior;
                        continue;
                    }
                }
            }
            bound.insert(record.id);
            if is_collection && !registry.inactive_migration_index(registry.records[position].id) {
                self.ensure_cache(authority, &mut registry.records[position])?;
            }
            if let Some(creation) = creation {
                registry.creations.retain(|intent| intent.id != creation.id);
            }
        }
        for id in bound {
            registry.claim(authority, id);
        }
        if *Self::state(&mut guard)? != registry {
            self.save(&mut guard, registry)?;
        }
        Ok(())
    }

    /// `record`, which was `prior`, has just followed its file into the folder that replaced its
    /// old one. The same content keeps what earlier downloads recorded. Other content, such as an
    /// older backup, may lack games they delivered, which is no deletion by the user: the account
    /// is then downloaded from the start again, and `delivered::begin_merge` drops the games of
    /// the old binding.
    fn settle_replaced_source(
        &self,
        authority: &SharedPathAuthority,
        record: &mut Record,
        prior: &Record,
        cancellation: &CancellationToken,
    ) -> Result<(), Error> {
        let digest = digest_file(&mut Self::snapshot(record, authority)?.file, cancellation)?;
        let published = record
            .pending
            .as_ref()
            .is_some_and(|pending| pending.published(&digest));
        if !published {
            if let Some(pending) = &mut record.pending {
                pending.clear_preparation();
            }
        }
        if record.account.is_none() {
            return Ok(());
        }
        let same_content = published || self.indexed_digest(record)? == Some(digest);
        if !same_content {
            record.coverage_cursor_ms = None;
            record.coverage_cursor_current = false;
            record.coverage_cursor_clocks = false;
        }
        legacy::rebind(self, record, prior, same_content)
    }

    /// The digest of the source content the record's index was last built from, `None` without a
    /// usable index. An index that cannot be read right now is an error. Opened directly: the
    /// caller holds the registry lock, which an index rebuild takes under its database lock.
    fn indexed_digest(&self, record: &Record) -> Result<Option<String>, Error> {
        use rusqlite::ErrorCode::{DatabaseBusy, DatabaseLocked, SystemIoFailure};
        let target = match self.target(record) {
            Ok(target) => target,
            Err(error) if error.is_missing_entry() => return Ok(None),
            Err(error) => return Err(error),
        };
        let digest = super::bound_sqlite::open_bound_rusqlite(
            &target,
            super::bound_sqlite::SqliteMode::ReadOnly,
            "collection index",
        )?
        .query_row(
            "SELECT Value FROM Info WHERE Name='LinkedDigest'",
            [],
            |row| row.get(0),
        );
        match digest {
            Ok(digest) => Ok(digest),
            Err(error) => {
                log::warn!("collection {} index content is unknown: {error}", record.id);
                match error.sqlite_error_code() {
                    Some(DatabaseBusy | DatabaseLocked | SystemIoFailure) => {
                        Err(Error::Conflict("collection index could not be read".into()))
                    }
                    _ => Ok(None),
                }
            }
        }
    }

    fn descriptor(record: &Record) -> CollectionDescriptor {
        CollectionDescriptor {
            id: record.id.to_string(),
            name: record.source_name(),
            file: record.file.clone(),
            database: record.database.clone(),
            account: record.account.clone(),
            status: CollectionStatus::Stale,
            generation: String::new(),
            omitted: 0,
            retired_database: record.retired_database.clone(),
            fetch_since_ms: Self::fetch_cursor(record).map(|value| value.to_string()),
            pending_batch: record
                .pending
                .as_ref()
                .filter(|pending| !pending.completed)
                .and_then(|pending| pending.owned_source.clone()),
        }
    }

    pub(crate) fn metadata_for_database(
        &self,
        authority: &SharedPathAuthority,
        file: &DatabaseHandle,
        cancellation: &CancellationToken,
    ) -> Result<Option<CollectionDescriptor>, Error> {
        let record = Self::state(&mut *self.lock(cancellation)?)?
            .records
            .iter()
            .find(|record| {
                record.database.as_ref() == Some(file)
                    || record.retired_database.as_ref() == Some(file)
            })
            .cloned();
        let Some(record) = record else {
            return Ok(None);
        };
        if record.source_is_trashed(authority) {
            let mut descriptor = Self::descriptor(&record);
            descriptor.status = CollectionStatus::Trashed;
            return Ok(Some(descriptor));
        }
        if let Some(status) = self.inactive_status(&record, cancellation)? {
            let mut descriptor = Self::descriptor(&record);
            descriptor.status = status;
            descriptor.database = None;
            return Ok(Some(descriptor));
        }
        let mut descriptor = Self::descriptor(&record);
        let check = (|| {
            let current = self.current_record(authority, record.id, cancellation)?;
            descriptor = Self::descriptor(&current);
            descriptor.generation = pgn::revision_string(&Self::snapshot(&current, authority)?);
            let metadata = self.index_metadata(&self.target(&current)?, cancellation)?;
            if let Some((generation, omitted)) = metadata {
                descriptor.omitted = omitted;
                if generation == descriptor.generation {
                    descriptor.status = CollectionStatus::Ready;
                }
            }
            Ok::<_, Error>(())
        })();
        match check {
            Ok(()) => {}
            Err(Error::Cancellation) => return Err(Error::Cancellation),
            Err(_) => descriptor.status = self.failed_status(authority, &record, cancellation)?,
        }
        if let Some(status) = self.inactive_status(&record, cancellation)? {
            descriptor.status = status;
            descriptor.database = None;
        }
        Ok(Some(descriptor))
    }

    /// The status of a collection whose file or index could not be read.
    fn failed_status(
        &self,
        authority: &SharedPathAuthority,
        record: &Record,
        cancellation: &CancellationToken,
    ) -> Result<CollectionStatus, Error> {
        // The failed read may have followed the file to a new handle first. A record removed in the
        // meantime must not fail the listing of the others.
        Ok(match self.record(record.id, cancellation) {
            Err(Error::Cancellation) => return Err(Error::Cancellation),
            Ok(current) if source_is_deleted(authority, &current) => CollectionStatus::Missing,
            _ => CollectionStatus::Unavailable,
        })
    }

    fn describe(
        &self,
        authority: &SharedPathAuthority,
        record: &Record,
        cancellation: &CancellationToken,
    ) -> Result<CollectionDescriptor, Error> {
        let mut descriptor = Self::descriptor(record);
        if record.source_is_trashed(authority) {
            descriptor.status = CollectionStatus::Trashed;
            return Ok(descriptor);
        }
        if let Some(status) = self.inactive_status(record, cancellation)? {
            descriptor.status = status;
            descriptor.database = None;
            return Ok(descriptor);
        }
        match self.refresh(authority, record.id, cancellation) {
            Ok((generation, omitted)) => {
                // The refresh follows a file that was renamed or replaced outside Studio.
                descriptor = Self::descriptor(&self.record(record.id, cancellation)?);
                descriptor.generation = generation;
                descriptor.omitted = omitted;
                descriptor.status = CollectionStatus::Ready;
            }
            Err(Error::Cancellation) => return Err(Error::Cancellation),
            Err(error) => {
                log::warn!(
                    "collection {} refresh failed: {}",
                    record.id,
                    error.diagnostic()
                );
                descriptor.status = self.failed_status(authority, record, cancellation)?;
            }
        }
        match self.pending_source(authority, record.id, cancellation) {
            Ok(source) => descriptor.pending_batch = source,
            Err(Error::Cancellation) => return Err(Error::Cancellation),
            Err(error) => {
                log::warn!(
                    "collection append recovery is unavailable: {}",
                    error.diagnostic()
                );
                // A completed append cannot be checked against a deleted file.
                if descriptor.status != CollectionStatus::Missing {
                    descriptor.status = CollectionStatus::Unavailable;
                }
            }
        }
        if let Some(status) = self.inactive_status(record, cancellation)? {
            descriptor.status = status;
            descriptor.database = None;
        }
        Ok(descriptor)
    }

    fn record(&self, id: Uuid, cancellation: &CancellationToken) -> Result<Record, Error> {
        Self::state(&mut *self.lock(cancellation)?)?
            .records
            .iter()
            .find(|record| record.id == id)
            .cloned()
            .ok_or_else(|| Error::InvalidInput("unknown linked collection".into()))
    }

    fn current_record(
        &self,
        authority: &SharedPathAuthority,
        id: Uuid,
        cancellation: &CancellationToken,
    ) -> Result<Record, Error> {
        self.require_active(id, cancellation)?;
        self.maintain(cancellation)?;
        let mut record = self.record(id, cancellation)?;
        if record.source_is_trashed(authority) {
            return Err(Error::StaleGame);
        }
        let resolves = |record: &Record| match Self::snapshot(record, authority) {
            Ok(_) => Ok(true),
            Err(error) if error.is_unanswered() => Err(error),
            Err(_) => Ok(false),
        };
        if !resolves(&record)? {
            // A rename or move in Studio that is still running, or a change from outside. The
            // reconcile waits for the one and follows the other as every listing does.
            self.reconcile_listing(authority, &record.workspace, cancellation)?;
            self.require_active(id, cancellation)?;
            record = self.record(id, cancellation)?;
            if !resolves(&record)? {
                return Err(Error::StaleGame);
            }
        }
        if self.target(&record).is_err() || record.database.is_none() {
            self.ensure_cache(authority, &mut record)?;
            let mut guard = self.lock(cancellation)?;
            let mut registry = Self::state(&mut guard)?.clone();
            let prior = registry
                .records
                .iter_mut()
                .find(|prior| prior.id == id)
                .ok_or(Error::StaleGame)?;
            if prior.binding() != record.binding() {
                return Err(Error::StaleGame);
            }
            prior.database = record.database.clone();
            record = prior.clone();
            self.save(&mut guard, registry)?;
        }
        Ok(record)
    }

    pub(crate) fn resolve_database(
        &self,
        authority: &SharedPathAuthority,
        file: &DatabaseHandle,
        operation: PathOperation,
        cancellation: &CancellationToken,
    ) -> Result<(), Error> {
        let records = {
            let mut guard = self.lock(cancellation)?;
            let registry = Self::state(&mut guard)?;
            (!registry.retires_database(file, None)).then(|| registry.records.clone())
        };
        let Some(records) = records else {
            return Err(Error::Conflict(
                "database was linked and is no longer an independent edit source".into(),
            ));
        };
        if let Some(record) = records
            .iter()
            .find(|record| record.database.as_ref() == Some(file))
        {
            if matches!(
                operation,
                PathOperation::DatabaseCreate | PathOperation::DatabaseMutate
            ) {
                return Err(Error::Conflict(
                    "linked search indexes cannot be edited directly".into(),
                ));
            }
            self.refresh(authority, record.id, cancellation)?;
        }
        Ok(())
    }

    pub(crate) fn guard_database(
        &self,
        file: &DatabaseHandle,
        operation: PathOperation,
    ) -> Result<(), Error> {
        let mut guard = self.lock(&CancellationToken::new())?;
        let registry = Self::state(&mut guard)?;
        if registry.retires_database(file, None)
            || registry.records.iter().any(|record| {
                record.database.as_ref() == Some(file)
                    && (matches!(
                        operation,
                        PathOperation::DatabaseCreate | PathOperation::DatabaseMutate
                    ) || registry.inactive_migration_index(record.id)
                        || !matches!(
                            record.purpose,
                            WorkspaceFileType::Game | WorkspaceFileType::Tournament
                        ))
            })
        {
            return Err(Error::Conflict(INDEX_DATABASE_REFUSAL.into()));
        }
        Ok(())
    }

    pub(crate) fn is_retired_database(
        &self,
        file: &DatabaseHandle,
        identity: Option<(u64, u64)>,
    ) -> Result<bool, Error> {
        let mut guard = self.lock(&CancellationToken::new())?;
        Ok(Self::state(&mut guard)?.retires_database(file, identity))
    }

    #[cfg(any(test, feature = "test-support"))]
    pub fn insert_retired_database_for_test(&self, file: DatabaseHandle) {
        let source = FileWorkspaceHandle::new(file.path_ref().clone());
        Self::state(&mut self.lock(&CancellationToken::new()).unwrap())
            .unwrap()
            .records
            .push(Record {
                id: Uuid::new_v4(),
                workspace: source.clone(),
                locator: vec![OsString::from("retired.pgn")],
                trash_locator: vec![],
                file: source,
                source_key: None,
                key_released: false,
                place_released: false,
                identity: (0, 0),
                source_epoch: 0,
                purpose: WorkspaceFileType::Game,
                account: None,
                database: None,
                retired_database: Some(file),
                pending: None,
                coverage_cursor_ms: None,
                coverage_cursor_current: false,
                coverage_cursor_clocks: false,
            });
    }

    /// The title of a linked collection's database, `None` for any other database.
    pub(crate) fn linked_database_title(
        &self,
        file: &DatabaseHandle,
    ) -> Result<Option<String>, Error> {
        Ok(Self::state(&mut *self.lock(&CancellationToken::new())?)?
            .records
            .iter()
            .find(|record| record.database.as_ref() == Some(file))
            .map(Record::database_title))
    }

    pub(crate) fn is_linked(&self, file: &DatabaseHandle) -> Result<bool, Error> {
        self.is_linked_index(file, &CancellationToken::new())
    }

    pub(crate) fn guard_database_target(
        &self,
        file: &DatabaseHandle,
        operation: PathOperation,
        identity: (u64, u64),
    ) -> Result<(), Error> {
        self.guard_database(file, operation)?;
        let mut guard = self.lock(&CancellationToken::new())?;
        let registry = Self::state(&mut guard)?;
        if registry.retires_database(file, Some(identity))
            || registry.records.iter().any(|record| {
                self.target(record)
                    .is_ok_and(|target| target.identity() == identity)
                    && (matches!(
                        operation,
                        PathOperation::DatabaseCreate | PathOperation::DatabaseMutate
                    ) || registry.inactive_migration_index(record.id)
                        || record.database.as_ref() != Some(file))
            })
        {
            return Err(Error::Conflict(INDEX_DATABASE_REFUSAL.into()));
        }
        Ok(())
    }

    pub(crate) fn validate_result(
        &self,
        authority: &SharedPathAuthority,
        file: &DatabaseHandle,
        generation: &Option<String>,
    ) -> Result<(), Error> {
        let Some(expected) = generation else {
            return Ok(());
        };
        let records = Self::state(&mut *self.lock(&CancellationToken::new())?)?
            .records
            .clone();
        let record = records
            .iter()
            .find(|record| record.database.as_ref() == Some(file))
            .ok_or(Error::StaleGame)?;
        self.require_active(record.id, &CancellationToken::new())?;
        if pgn::revision_string(&Self::snapshot(record, authority)?) != *expected {
            return Err(Error::StaleGame);
        }
        Ok(())
    }

    pub(crate) fn query_generation(
        &self,
        _authority: &SharedPathAuthority,
        file: &DatabaseHandle,
    ) -> Result<Option<(String, u64)>, Error> {
        let records = Self::state(&mut *self.lock(&CancellationToken::new())?)?
            .records
            .clone();
        records
            .iter()
            .find(|record| record.database.as_ref() == Some(file))
            .map(|record| {
                self.require_active(record.id, &CancellationToken::new())?;
                let mut db = self.repository.connection(&self.target(record)?, None)?;
                let generation = linked_metadata(&mut db)?.ok_or(Error::StaleGame)?.0;
                Ok((generation, repository::read_data_revision(&mut db)?))
            })
            .transpose()
    }
}

pub fn initialize<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    state: &AppState,
) -> Result<(), Error> {
    if !supported() {
        return Ok(());
    }
    let root = authority::ensure_app_owned_default_dir(
        &AppDataDir::for_app(app)?,
        AppOwnedDefaultRoot::Collections,
    )?;
    state
        .pgn_path_authority
        .install_collections(CollectionService::open(
            root,
            Arc::clone(&state.workspace_mutation),
            Arc::clone(&state.database_repository),
            Arc::clone(&state.search_cache),
            state.pgn_repository.clone(),
        ))
}

#[cfg(all(any(test, feature = "test-support"), unix))]
pub mod fixture;
#[cfg(all(test, unix))]
pub(crate) mod tests;

#[cfg(all(test, target_os = "windows"))]
mod platform_tests {
    use super::*;

    #[test]
    fn linked_collections_do_not_initialize_a_registry_or_cache_on_windows() {
        let state = AppState::default();
        let app = tauri::test::mock_app();
        assert!(!linked_collections_supported());
        initialize(app.handle(), &state).unwrap();
        assert!(state.pgn_path_authority.collections().unwrap().is_none());
    }
}
