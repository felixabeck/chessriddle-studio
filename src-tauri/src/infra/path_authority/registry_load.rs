//! Reads the stored registry without letting one record keep the application from starting.
//!
//! A record this version cannot use (an older Studio reading what a newer one stored, or damage)
//! is kept verbatim, confers no capability and is written back by every save. A file that cannot
//! be decoded at all is set aside beside the registry before an empty one replaces it.
use super::registry::read_registry_bytes;
use super::*;
use crate::infra::fs::AtomicFileOutcome;
use serde::de::DeserializeOwned;
use serde_json::Value;

/// Follows the registry's own file name; a UUID completes the leaf.
const SET_ASIDE_INFIX: &str = ".unreadable-";

type StoredRegistry = RegistryFile<Value, Value, Value, Value>;

/// Stored records without authority in this process. They only ever come from the loaded file, so
/// their number never grows while the application runs.
#[derive(Clone, Debug, Default, PartialEq)]
pub(super) struct UnreadRecords {
    pub(super) entries: Vec<Value>,
    pub(super) pending_artifacts: Vec<Value>,
    pub(super) image_cleanup: Vec<Value>,
    pub(super) catalog_installs: BTreeMap<String, Value>,
    pub(super) catalog_uses: Vec<Value>,
    /// Marks and active roots are kept only while they name one of `entries`.
    pub(super) provisional_attachments: BTreeSet<String>,
    pub(super) active_database_root: Option<PathRef>,
    pub(super) active_puzzle_root: Option<PathRef>,
    pub(super) active_engine_root: Option<PathRef>,
}

impl UnreadRecords {
    pub(super) fn len(&self) -> usize {
        self.entries.len()
            + self.pending_artifacts.len()
            + self.image_cleanup.len()
            + self.catalog_installs.len()
            + self.catalog_uses.len()
    }

    fn active_root(&self, kind: FolderSwitchKind) -> Option<&PathRef> {
        match kind {
            FolderSwitchKind::Database => self.active_database_root.as_ref(),
            FolderSwitchKind::Engine => self.active_engine_root.as_ref(),
            FolderSwitchKind::Puzzle => self.active_puzzle_root.as_ref(),
        }
    }
}

#[derive(Default)]
pub(super) struct LoadedRegistry {
    pub(super) persistent: BTreeMap<String, Entry>,
    pub(super) active_database_root: Option<PathRef>,
    pub(super) active_puzzle_root: Option<PathRef>,
    pub(super) active_engine_root: Option<PathRef>,
    pub(super) pending_artifacts: Vec<PendingArtifact>,
    pub(super) provisional_attachments: BTreeSet<String>,
    pub(super) image_cleanup: BTreeMap<String, StoredEntry>,
    pub(super) catalog_installs: BTreeMap<String, catalog_install::CatalogInstall>,
    pub(super) catalog_uses: catalog_install::CatalogUses,
    pub(super) catalog_session_system_starts: catalog_install::SessionSystemStarts,
    pub(super) unread: UnreadRecords,
    /// A registry was set aside, by this start or an earlier one, and still lies beside this one.
    pub(super) set_aside: bool,
}

pub(super) fn load_registry(registry_path: &Path) -> Result<LoadedRegistry, Error> {
    let mut loaded = if registry_path.exists() {
        let file = fs::File::open(registry_path)?;
        let identity = opened_file_identity(&file)?;
        match read_registry_bytes(file).and_then(|bytes| decode_registry(&bytes)) {
            Ok(loaded) => loaded,
            // The file may be intact behind a failed read, so it stays where it is.
            Err(error @ Error::Io(_)) => return Err(error),
            Err(error) => {
                // Logged first: a failed rename ends the start and would hide this cause.
                log::error!("the stored folder registry could not be decoded: {error:?}");
                let leaf = set_aside_registry(registry_path, identity)?;
                log::error!(
                    "the stored folder registry was set aside as {leaf:?}, stored folders and files have to be chosen again"
                );
                LoadedRegistry::default()
            }
        }
    } else {
        LoadedRegistry::default()
    };
    loaded.set_aside = has_set_aside_registry(registry_path);
    if loaded.unread.len() > 0 {
        log::warn!(
            "{} stored path registry records cannot be used by this version and are kept unchanged",
            loaded.unread.len()
        );
    }
    Ok(loaded)
}

fn registry_directory(registry_path: &Path) -> Result<AuthorizedDir, Error> {
    authorize_existing_dir(&canonical_binding(parent_of(registry_path))?)
}

fn set_aside_prefix(registry_path: &Path) -> Result<OsString, Error> {
    let mut prefix = registry_path
        .file_name()
        .ok_or_else(|| Error::InvalidInput("path registry has no file name".into()))?
        .to_os_string();
    prefix.push(SET_ASIDE_INFIX);
    Ok(prefix)
}

/// Moves exactly the file that was read. The set-aside file is the user's data and is never
/// removed here; each one stands for one undecodable registry.
fn set_aside_registry(registry_path: &Path, identity: (u64, u64)) -> Result<OsString, Error> {
    let directory = registry_directory(registry_path)?;
    let source = registry_path
        .file_name()
        .ok_or_else(|| Error::InvalidInput("path registry has no file name".into()))?;
    let mut target = set_aside_prefix(registry_path)?;
    target.push(Uuid::new_v4().to_string());
    match directory.rename_entry_into_child(source, identity, false, &directory, &target)? {
        AtomicFileOutcome::DurableCommit => {}
        AtomicFileOutcome::CommittedDurabilityUncertain(error) => {
            log::warn!("setting the path registry aside could not be synced: {error}");
        }
    }
    Ok(target)
}

/// An unlistable directory counts as holding one, because absence is what permits deletions.
fn has_set_aside_registry(registry_path: &Path) -> bool {
    let listed = set_aside_prefix(registry_path).and_then(|prefix| {
        registry_directory(registry_path)?.entries(&mut |name| {
            name.as_encoded_bytes()
                .starts_with(prefix.as_encoded_bytes())
        })
    });
    match listed {
        Ok(entries) => !entries.is_empty(),
        Err(error) if error.is_missing_entry() => false,
        Err(error) => {
            log::warn!(
                "the path registry folder could not be listed: {}",
                error.category()
            );
            true
        }
    }
}

/// Fails only for a document that is no registry of this schema. Every record failure is kept in
/// [`UnreadRecords`].
pub(super) fn decode_registry(bytes: &[u8]) -> Result<LoadedRegistry, Error> {
    let stored: StoredRegistry = serde_json::from_slice(bytes)
        .map_err(|error| Error::InvalidInput(format!("invalid path registry: {error}")))?;
    if stored.schema_version != SCHEMA_VERSION {
        return Err(Error::InvalidInput(format!(
            "unsupported path registry schema {}",
            stored.schema_version
        )));
    }
    let mut loaded = LoadedRegistry::default();
    let mut unread_ids = BTreeSet::new();
    for value in stored.entries {
        let admitted = admit_record(&value, |stored| {
            let stored = admit_entry(stored)?;
            if loaded.persistent.contains_key(&stored.id.id) {
                return Err(Error::InvalidInput(
                    "duplicate path registry identifier".into(),
                ));
            }
            Ok(stored)
        });
        match admitted {
            Some(stored) => {
                // `check_stored_entries` proves the entry once all of them are loaded.
                let entry = Entry {
                    stored,
                    availability: PathAvailability::Unavailable,
                };
                loaded.persistent.insert(entry.stored.id.id.clone(), entry);
            }
            None => {
                unread_ids.extend(stored_id(&value).map(str::to_owned));
                loaded.unread.entries.push(value);
            }
        }
    }

    (
        loaded.active_database_root,
        loaded.unread.active_database_root,
    ) = split_active_root(
        stored.active_database_root,
        PathOperation::DatabaseRead,
        &loaded.persistent,
        &unread_ids,
    );
    (loaded.active_puzzle_root, loaded.unread.active_puzzle_root) = split_active_root(
        stored.active_puzzle_root,
        PathOperation::PuzzleRead,
        &loaded.persistent,
        &unread_ids,
    );
    (loaded.active_engine_root, loaded.unread.active_engine_root) = split_active_root(
        stored.active_engine_root,
        PathOperation::EngineInstall,
        &loaded.persistent,
        &unread_ids,
    );

    for id in stored.provisional_attachments {
        if loaded
            .persistent
            .get(&id)
            .is_some_and(|entry| is_attachment_record(&entry.stored))
        {
            loaded.provisional_attachments.insert(id);
        } else if unread_ids.contains(&id) {
            loaded.unread.provisional_attachments.insert(id);
        } else {
            // Without the mark the attachment counts as owned, which never retires it.
            log::warn!("dropped provisional mark {id}, which names no engine attachment");
        }
    }

    for value in stored.pending_artifacts {
        match admit_record(&value, Ok) {
            Some(pending) => loaded.pending_artifacts.push(pending),
            None => loaded.unread.pending_artifacts.push(value),
        }
    }

    for value in stored.image_cleanup {
        let admitted = admit_record(&value, |intent: StoredEntry| {
            validate_image_cleanup(&intent)?;
            if loaded.persistent.contains_key(&intent.id.id)
                || unread_ids.contains(&intent.id.id)
                || loaded.image_cleanup.contains_key(&intent.id.id)
            {
                return Err(Error::InvalidInput(
                    "duplicate or overlapping engine image cleanup intent".into(),
                ));
            }
            Ok(intent)
        });
        match admitted {
            Some(intent) => {
                loaded.image_cleanup.insert(intent.id.id.clone(), intent);
            }
            None => loaded.unread.image_cleanup.push(value),
        }
    }

    let mut targets = BTreeSet::new();
    for (id, value) in stored.catalog_installs {
        let admitted = admit_record(&value, |record| {
            if loaded.catalog_installs.len() >= MAX_AUTHORITY_IDS {
                return Err(Error::ResourceLimit("catalog install limit reached".into()));
            }
            catalog_install::validate_record(&id, &record, &mut targets)?;
            Ok(record)
        });
        match admitted {
            Some(record) => {
                loaded.catalog_installs.insert(id, record);
            }
            None => {
                loaded.unread.catalog_installs.insert(id, value);
            }
        }
    }

    let mut uses = catalog_install::UseAdmission::default();
    for value in stored.catalog_uses {
        if admit_record(&value, |record| uses.admit(record)).is_none() {
            loaded.unread.catalog_uses.push(value);
        }
    }
    loaded.catalog_uses = uses.into_uses();
    loaded.catalog_session_system_starts = stored.catalog_session_system_starts;
    Ok(loaded)
}

fn stored_id(record: &Value) -> Option<&str> {
    record["id"]["id"].as_str()
}

fn admit_record<T: DeserializeOwned, R>(
    value: &Value,
    admit: impl FnOnce(T) -> Result<R, Error>,
) -> Option<R> {
    let admitted = T::deserialize(value)
        .map_err(|error| Error::InvalidInput(error.to_string()))
        .and_then(admit);
    match admitted {
        Ok(record) => Some(record),
        Err(error) => {
            log::warn!(
                "stored path registry record {} cannot be used: {error:?}",
                stored_id(value).unwrap_or("without an id")
            );
            None
        }
    }
}

/// Splits a stored active root into the usable one and the one whose entry is unread. A root that
/// names neither is dropped.
fn split_active_root(
    stored: Option<PathRef>,
    operation: PathOperation,
    persistent: &BTreeMap<String, Entry>,
    unread_ids: &BTreeSet<String>,
) -> (Option<PathRef>, Option<PathRef>) {
    let Some(id) = stored else {
        return (None, None);
    };
    match persistent.get(&id.id) {
        Some(entry)
            if entry.stored.target_is_dir && entry.stored.operations.contains(&operation) =>
        {
            (Some(id), None)
        }
        None if unread_ids.contains(&id.id) => (None, Some(id)),
        _ => (None, None),
    }
}

fn admit_entry(mut stored: StoredEntry) -> Result<StoredEntry, Error> {
    validate_persisted_shape(&stored)?;
    let needs_purpose_backfill = stored.purpose.is_none();
    let legacy_engine_file_operations = [
        PathOperation::EngineExecute,
        PathOperation::EngineConfigure,
        PathOperation::EngineInstall,
    ];
    if stored.class == PathClass::PersistentFile
        && same_operation_set(&stored.operations, &legacy_engine_file_operations)
    {
        // This exact, class-restricted backfill is idempotent, so the registry schema
        // does not need to change. Engine roots are PersistentCustomRoot and must keep
        // their exact operation vector for stable reuse across restarts.
        stored.operations.push(PathOperation::EngineBinaryInspect);
    }
    if needs_purpose_backfill {
        stored.purpose = purpose_for_shape(stored.class, stored.target_is_dir, &stored.operations);
    }
    if needs_purpose_backfill {
        if let Some(purpose) = stored.purpose {
            stored.operations = canonical_operations(purpose);
        }
    } else if stored.purpose == Some(EntryPurpose::EngineExecutable)
        && same_operation_set(
            &stored.operations,
            &[
                PathOperation::EngineExecute,
                PathOperation::EngineConfigure,
                PathOperation::EngineInstall,
                PathOperation::EngineBinaryInspect,
            ],
        )
    {
        // Explicitly tagged registries written during the engine-inspection
        // transition may contain the historical install bit. Treat it as recognized
        // history, but leave other purpose-tagged subsets for their issuer to upgrade.
        stored.operations = canonical_operations(EntryPurpose::EngineExecutable);
    }
    Ok(stored)
}

fn is_attachment_record(entry: &StoredEntry) -> bool {
    is_attachment_purpose(entry.purpose)
        && entry.purpose.is_some_and(|purpose| {
            purpose_matches_shape(purpose, entry.class, entry.target_is_dir)
                && entry.operations == canonical_operations(purpose)
        })
}

fn validate_image_cleanup(entry: &StoredEntry) -> Result<(), Error> {
    validate_persisted_shape(entry)?;
    if entry.class != PathClass::PersistentFile
        || entry.target_is_dir
        || entry.purpose != Some(EntryPurpose::EngineImage)
        || entry.operations != canonical_operations(EntryPurpose::EngineImage)
    {
        return Err(Error::InvalidInput(
            "engine image cleanup intent has invalid authority shape".into(),
        ));
    }
    let path = entry.path.to_path()?;
    let Some(leaf) = path.file_name() else {
        return Err(Error::InvalidInput(
            "engine image cleanup intent has no leaf".into(),
        ));
    };
    if Uuid::parse_str(&leaf.to_string_lossy()).is_err() {
        return Err(Error::InvalidInput(
            "engine image cleanup intent has an invalid leaf".into(),
        ));
    }
    Ok(())
}

impl PathAuthority {
    /// Whether the registry may lack references that exist on disk. A cleanup that deletes what
    /// the registry does not name must not run then: an unread or set-aside record can be the
    /// only reference to a user's file.
    pub(super) fn registry_is_incomplete(&self) -> bool {
        self.registry_set_aside || self.unread.len() > 0
    }

    /// Whether an active root of `kind` may be missing from this registry: its entry is unread, or
    /// a set-aside registry may have named another one.
    pub(super) fn active_root_may_be_lost(&self, kind: FolderSwitchKind) -> bool {
        self.registry_set_aside || self.unread.active_root(kind).is_some()
    }
}
