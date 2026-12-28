//! The trash of a PGN folder: moving entries in, listing, restoring and deleting them.
use super::*;

pub const TRASH_DIRECTORY: &str = ".en-croissant-trash";
pub(super) const MAX_TRASH_ORIGIN_BYTES: usize = 64 * 1024;
pub(super) const TRASH_PAGE_SIZE: usize = 64;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(transparent)]
pub struct TrashItemId(pub(super) String);

#[derive(Clone, Debug, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrashCursor {
    seconds: i64,
    item: String,
}

#[derive(Clone, Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceTrashItem {
    pub item: TrashItemId,
    pub kind: Option<WorkspaceEntryKind>,
    pub name: String,
    pub original_folder: String,
    pub trashed_seconds: i64,
    pub category: Option<ErrorCategory>,
}

#[derive(Clone, Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceTrashPage {
    pub items: Vec<WorkspaceTrashItem>,
    pub older_count: usize,
    pub cursor: Option<TrashCursor>,
}

fn open_trash_directory(
    parent: &fs::File,
    leaf: &OsStr,
    writable: bool,
) -> Result<fs::File, Error> {
    let identity = crate::infra::fs::entry_identity_at(parent, leaf, true)?;
    crate::infra::fs::open_removal_directory_at_with_access(parent, leaf, identity, writable)
        .map(|dir| dir.into_file())
}

enum TrashBucketEntry {
    Item(DirectoryEntry),
    OrphanSidecar(DirectoryEntry),
}

fn classify_trash_bucket(
    bucket: &fs::File,
    cancellation: &CancellationToken,
) -> Result<Option<TrashBucketEntry>, Error> {
    let mut entries = Vec::with_capacity(2);
    crate::infra::fs::visit_directory_entries_at(bucket, cancellation, &mut |entry| {
        if entries.len() == 2 {
            return Err(Error::Conflict("trash bucket has multiple entries".into()));
        }
        entries.push(entry);
        Ok(())
    })?;
    let mut entries = entries.into_iter();
    match (entries.next(), entries.next()) {
        (Some(first), Some(second)) => {
            // Pair by name so a damaged sidecar still reaches the shared removal contract.
            let primary = if sidecar_leaf(&first.name)? == second.name {
                first
            } else if sidecar_leaf(&second.name)? == first.name {
                second
            } else {
                return Err(Error::Conflict("trash bucket has multiple entries".into()));
            };
            if primary.kind == DirectoryEntryKind::Other {
                Err(Error::Conflict(
                    "trash bucket has an unsupported entry".into(),
                ))
            } else {
                Ok(Some(TrashBucketEntry::Item(primary)))
            }
        }
        (Some(entry), None) if entry.kind == DirectoryEntryKind::Other => Err(Error::Conflict(
            "trash bucket has an unsupported entry".into(),
        )),
        (Some(entry), None) => {
            if entry.kind == DirectoryEntryKind::RegularFile
                && entry.name.to_string_lossy().ends_with(".info")
            {
                Ok(Some(TrashBucketEntry::OrphanSidecar(entry)))
            } else {
                Ok(Some(TrashBucketEntry::Item(entry)))
            }
        }
        _ => Ok(None),
    }
}

pub(super) fn trash_item_target(
    root: &WorkspaceMutationTarget,
    item: &TrashItemId,
    writable: bool,
    cancellation: &CancellationToken,
) -> Result<WorkspaceMutationTarget, Error> {
    let uuid = uuid::Uuid::parse_str(&item.0)
        .map_err(|_| Error::InvalidInput("invalid trash item id".into()))?;
    if uuid.to_string() != item.0 {
        return Err(Error::InvalidInput("invalid trash item id".into()));
    }
    let trash = open_trash_directory(root.directory()?, OsStr::new(TRASH_DIRECTORY), writable)?;
    let bucket = open_trash_directory(&trash, OsStr::new(&item.0), writable)?;
    let entry = match classify_trash_bucket(&bucket, cancellation)? {
        Some(TrashBucketEntry::Item(entry)) => entry,
        _ => return Err(Error::InvalidInput("trash bucket is empty".into())),
    };
    let is_dir = entry.kind == DirectoryEntryKind::Directory;
    crate::infra::fs::assert_entry_identity(&bucket, &entry.name, entry.identity, is_dir)?;
    let directory = if is_dir {
        Some(crate::infra::fs::open_directory_at(
            &bucket,
            &entry.name,
            writable,
        )?)
    } else {
        None
    };
    Ok(WorkspaceMutationTarget {
        parent: bucket,
        directory,
        path: root
            .path()
            .join(TRASH_DIRECTORY)
            .join(&item.0)
            .join(&entry.name),
        leaf: entry.name,
        identity: entry.identity,
        is_dir,
    })
}

#[tauri::command]
#[specta::specta]
pub async fn list_workspace_trash(
    workspace: FileWorkspaceHandle,
    cursor: Option<TrashCursor>,
    ticket: Option<String>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<WorkspaceTrashPage, Error> {
    let operation = crate::native_read_operation(ticket, &window, &state, "list_workspace_trash")?;
    let cancellation = operation.token();
    let authority = state.pgn_path_authority.clone();
    let mutation = Arc::clone(&state.workspace_mutation);
    crate::infra::operations::run_native_operation(operation, "list_workspace_trash", async move {
        BLOCKING_GATEWAY
            .spawn_cancellable(cancellation, move |token| {
                list_trash(&authority, &mutation, &workspace, cursor, token)
            })
            .await
    })
    .await
}

pub(super) fn list_trash(
    authority: &SharedPathAuthority,
    mutation: &Mutex<()>,
    workspace: &FileWorkspaceHandle,
    cursor: Option<TrashCursor>,
    cancellation: &CancellationToken,
) -> Result<WorkspaceTrashPage, Error> {
    let _guard = lock_workspace(authority, mutation, &[workspace], cancellation)?;
    let root = directory_target(authority, workspace)?;
    let snapshot = authority
        .with_paths(&[Place::Stored(workspace.path_ref())], |authority| {
            authority.trash_listing_snapshot(workspace, OsStr::new(TRASH_DIRECTORY))
        })??;
    let mut page = WorkspaceTrashPage {
        items: Vec::new(),
        older_count: 0,
        cursor: None,
    };
    let trash = match open_trash_directory(root.directory()?, OsStr::new(TRASH_DIRECTORY), false) {
        Ok(trash) => Some(trash),
        Err(error) if error.is_missing_entry() => None,
        Err(error) => return Err(error),
    };
    let mut total = 0usize;
    // Rows with their page key. The key's seconds come only from the origin record: a bucket
    // without a readable one sorts as oldest (0) by id, because the directory modification time
    // it displays is not stable across pages (NTFS updates the enumerated value lazily).
    let mut keyed: Vec<(i64, WorkspaceTrashItem)> = Vec::new();
    if let Some(trash) = trash {
        crate::infra::fs::visit_directory_entries_at(&trash, cancellation, &mut |entry| {
            let id = entry.name.to_string_lossy().into_owned();
            if entry.kind != DirectoryEntryKind::Directory || uuid::Uuid::parse_str(&id).is_err() {
                return Ok(());
            }
            let item = TrashItemId(id.clone());
            let mut row = WorkspaceTrashItem {
                item: item.clone(),
                kind: None,
                name: id.clone(),
                original_folder: String::new(),
                trashed_seconds: entry.modified_seconds,
                category: None,
            };
            let mut key_seconds = 0i64;
            match trash_item_target(&root, &item, false, cancellation) {
                Ok(source) => {
                    row.name = source.leaf.to_string_lossy().into_owned();
                    row.kind = Some(if source.is_dir {
                        WorkspaceEntryKind::Directory
                    } else {
                        WorkspaceEntryKind::File
                    });
                    match read_trash_origin(
                        &trash,
                        OsStr::new(&format!("{id}.origin")),
                        OriginIdentity::Unchecked,
                        cancellation,
                    ) {
                        Ok(origin) => {
                            row.trashed_seconds =
                                i64::try_from(origin.trashed_seconds).unwrap_or(i64::MAX);
                            key_seconds = row.trashed_seconds;
                            row.original_folder = origin
                                .parents
                                .iter()
                                .filter_map(|part| part.to_path().ok())
                                .map(|part| part.to_string_lossy().into_owned())
                                .collect::<Vec<_>>()
                                .join("/");
                        }
                        Err(Error::Cancellation) => return Err(Error::Cancellation),
                        Err(_) => {}
                    }
                }
                Err(Error::InvalidInput(message)) if message == "trash bucket is empty" => {
                    return Ok(());
                }
                Err(Error::Cancellation) => return Err(Error::Cancellation),
                Err(error) => row.category = Some(error.category()),
            }
            let key = (key_seconds, row.item.0.as_str());
            if cursor
                .as_ref()
                .is_some_and(|cursor| key >= (cursor.seconds, cursor.item.as_str()))
            {
                return Ok(());
            }
            total += 1;
            keyed.push((key_seconds, row));
            keyed.sort_by(|(a_seconds, a), (b_seconds, b)| {
                (*b_seconds, &b.item.0).cmp(&(*a_seconds, &a.item.0))
            });
            keyed.truncate(TRASH_PAGE_SIZE);
            Ok(())
        })?;
    }
    page.older_count = total.saturating_sub(keyed.len());
    if page.older_count > 0 {
        page.cursor = keyed.last().map(|(seconds, row)| TrashCursor {
            seconds: *seconds,
            item: row.item.0.clone(),
        });
    }
    page.items = keyed.into_iter().map(|(_, row)| row).collect();
    let retained = PathAuthority::retained_listing_records(&snapshot, cancellation)?;
    authority.with_mut(|authority| {
        authority.commit_directory_listing(snapshot, Vec::new(), &retained, cancellation)
    })??;
    Ok(page)
}

#[derive(Serialize, Deserialize)]
pub(super) struct TrashOrigin {
    pub(super) parents: Vec<NativePath>,
    pub(super) leaf: NativePath,
    pub(super) trashed_seconds: u64,
}

/// The retained trash parent owns both names. The record is always removed before the bucket.
pub(super) struct TrashBucket {
    pub(super) parent: fs::File,
    leaf: std::ffi::OsString,
    identity: (u64, u64),
    pub(super) origin_identity: Option<(u64, u64)>,
}

impl TrashBucket {
    pub(super) fn origin_leaf(&self) -> std::ffi::OsString {
        let mut leaf = self.leaf.clone();
        leaf.push(".origin");
        leaf
    }

    pub(super) fn cleanup(&self) -> Result<(), Error> {
        let origin = self.origin_leaf();
        let removal = match self.origin_identity {
            Some(identity) => {
                crate::infra::fs::remove_entry_at(&self.parent, &origin, identity, false)
            }
            None => match crate::infra::fs::entry_identity_at(&self.parent, &origin, false) {
                Err(error) if error.is_missing_entry() => Ok(()),
                _ => Err(Error::Conflict(
                    "trash origin changed before cleanup".into(),
                )),
            },
        };
        let removal = match removal {
            Err(error) if error.is_missing_entry() => Ok(()),
            result => result,
        };
        finish_committed_workspace_step(removal, || {
            crate::infra::fs::remove_empty_directory_at(&self.parent, &self.leaf, self.identity)
        })
    }

    fn cleanup_committed(&self) {
        if let Err(error) = self.cleanup() {
            log::warn!(
                "trash bucket cleanup after committed mutation failed: {}",
                error.diagnostic()
            );
        }
    }
}

pub(super) fn source_trash_bucket(
    root: &WorkspaceMutationTarget,
    source: &WorkspaceMutationTarget,
) -> Result<Option<TrashBucket>, Error> {
    let trash_path = root.path().join(TRASH_DIRECTORY);
    let Ok(relative) = source.path().strip_prefix(&trash_path) else {
        return Ok(None);
    };
    let parts: Vec<_> = relative.components().collect();
    if parts.len() != 2 || uuid::Uuid::parse_str(&parts[0].as_os_str().to_string_lossy()).is_err() {
        return Ok(None);
    }
    let parent = open_trash_directory(root.directory()?, OsStr::new(TRASH_DIRECTORY), true)?;
    let leaf = parts[0].as_os_str().to_os_string();
    let identity = crate::infra::path_authority::opened_file_identity(&source.parent)?;
    crate::infra::fs::assert_entry_identity(&parent, &leaf, identity, true)?;
    let mut bucket = TrashBucket {
        parent,
        leaf,
        identity,
        origin_identity: None,
    };
    bucket.origin_identity =
        crate::infra::fs::entry_identity_at(&bucket.parent, &bucket.origin_leaf(), false).ok();
    Ok(Some(bucket))
}

pub(super) enum OriginIdentity {
    Unchecked,
    Absent,
    Expected((u64, u64)),
}

impl From<Option<(u64, u64)>> for OriginIdentity {
    fn from(identity: Option<(u64, u64)>) -> Self {
        identity.map_or(Self::Absent, Self::Expected)
    }
}

pub(super) fn read_trash_origin(
    parent: &fs::File,
    leaf: &OsStr,
    expected: OriginIdentity,
    cancellation: &CancellationToken,
) -> Result<TrashOrigin, Error> {
    let mut file = crate::infra::fs::open_regular_at(parent, leaf, RegularFileAccess::ReadOnly)?;
    let identity = crate::infra::path_authority::opened_file_identity(&file)?;
    if match expected {
        OriginIdentity::Unchecked => false,
        OriginIdentity::Absent => true,
        OriginIdentity::Expected(expected) => expected != identity,
    } {
        return Err(Error::Conflict("trash origin changed before read".into()));
    }
    let declared = file.metadata()?.len();
    let bytes = crate::infra::fs::read_bounded_bytes(
        &mut file,
        declared,
        MAX_TRASH_ORIGIN_BYTES,
        "trash origin exceeds the supported size limit",
        || {
            if cancellation.is_cancelled() {
                return Err(Error::Cancellation);
            }
            Ok(())
        },
    )?;
    serde_json::from_slice(&bytes).map_err(|error| Error::InvalidInput(error.to_string()))
}

pub(super) fn restore_parent_unavailable(error: &Error) -> bool {
    if error.is_missing_entry() {
        return true;
    }
    match error {
        Error::InvalidInput(_) => true,
        Error::Io(error) => {
            if error.kind() == std::io::ErrorKind::NotADirectory {
                return true;
            }
            #[cfg(unix)]
            if error.raw_os_error() == Some(libc::ELOOP) {
                return true;
            }
            false
        }
        _ => false,
    }
}

fn trash_restore_parent(
    root: &WorkspaceMutationTarget,
    source: &WorkspaceMutationTarget,
    bucket: Option<&TrashBucket>,
    cancellation: &CancellationToken,
) -> Result<(fs::File, PathBuf, (u64, u64)), Error> {
    let resolved = (|| {
        let Some(bucket) = bucket else {
            return Ok(None);
        };
        let origin = match read_trash_origin(
            &bucket.parent,
            &bucket.origin_leaf(),
            bucket.origin_identity.into(),
            cancellation,
        ) {
            Ok(origin) => origin,
            Err(Error::Cancellation) => return Err(Error::Cancellation),
            Err(_) => return Ok(None),
        };
        if origin.leaf.to_path().ok().as_deref().map(Path::as_os_str)
            != Some(source.leaf.as_os_str())
        {
            return Ok(None);
        }
        let mut directory = root.directory()?.try_clone()?;
        let mut path = root.path().to_path_buf();
        let trash_identity = crate::infra::path_authority::opened_file_identity(&bucket.parent)?;
        for part in origin.parents {
            if cancellation.is_cancelled() {
                return Err(Error::Cancellation);
            }
            let component = match part.to_path() {
                Ok(part) => part,
                Err(_) => return Ok(None),
            };
            let leaf = component.as_os_str();
            if crate::infra::fs::single_leaf(leaf).is_err() {
                return Ok(None);
            }
            directory = match crate::infra::fs::open_directory_at(&directory, leaf, true) {
                Ok(directory) => directory,
                Err(error) if restore_parent_unavailable(&error) => return Ok(None),
                Err(error) => return Err(error),
            };
            // Identity also catches case variants and Windows aliases of the trash directory.
            if crate::infra::path_authority::opened_file_identity(&directory)? == trash_identity {
                return Ok(None);
            }
            // This path is only registry metadata. Filesystem access uses the retained descriptor.
            path.push(leaf);
        }
        let identity = crate::infra::path_authority::opened_file_identity(&directory)?;
        Ok::<_, Error>(Some((directory, path, identity)))
    })();
    match resolved? {
        Some(parent) => Ok(parent),
        None => Ok((
            root.directory()?.try_clone()?,
            root.path().to_path_buf(),
            root.identity,
        )),
    }
}

pub(crate) fn is_trash_locator(locator: &[std::ffi::OsString]) -> bool {
    locator
        .first()
        .is_some_and(|part| part == OsStr::new(TRASH_DIRECTORY))
}

#[tauri::command]
#[specta::specta]
pub async fn trash_workspace_entry(
    workspace: FileWorkspaceHandle,
    entry: FileWorkspaceHandle,
    state: tauri::State<'_, AppState>,
) -> Result<TrashItemId, Error> {
    let operation = state.operations.accept("trash_workspace_entry")?;
    let cancellation = operation.token();
    let pgn_path_authority = state.pgn_path_authority.clone();
    let workspace_mutation = Arc::clone(&state.workspace_mutation);
    crate::infra::operations::run_native_operation(operation, "trash_workspace_entry", async move {
        BLOCKING_GATEWAY
            .spawn_cancellable(cancellation, move |token| {
                let mut item = None;
                let result = trash_entry(
                    &pgn_path_authority,
                    &workspace_mutation,
                    &workspace,
                    &entry,
                    token,
                )
                .map(|id| item = Some(id));
                finish_committed_workspace_step(result, || {
                    reconcile_workspace_collections(&pgn_path_authority, &workspace)
                })?;
                item.ok_or_else(|| Error::Conflict("trash item was not committed".into()))
            })
            .await
    })
    .await
}

pub fn trash_entry(
    pgn_path_authority: &SharedPathAuthority,
    workspace_mutation: &Mutex<()>,
    workspace: &FileWorkspaceHandle,
    entry: &FileWorkspaceHandle,
    cancellation: &CancellationToken,
) -> Result<TrashItemId, Error> {
    let _guard = lock_workspace(
        pgn_path_authority,
        workspace_mutation,
        &[workspace, entry],
        cancellation,
    )?;
    let root = directory_target(pgn_path_authority, workspace)?;
    let source = mutation_target(pgn_path_authority, entry)?;
    ensure_registered_descendant(&root, &source)?;
    let root_dir = root.directory()?;
    let trash = std::ffi::OsString::from(TRASH_DIRECTORY);
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    // Both components are created through retained descriptors; no recursive pathname creation.
    let trash_dir = crate::infra::fs::ensure_directory_at(
        root_dir,
        &trash,
        crate::infra::fs::NewEntryAccess::FolderDefault,
    )?;
    let trash_path = root.path().join(TRASH_DIRECTORY);
    let bucket = std::ffi::OsString::from(uuid::Uuid::new_v4().to_string());
    let created = crate::infra::fs::create_dir_at_committed(
        &trash_dir,
        &bucket,
        crate::infra::fs::NewEntryAccess::FolderDefault,
    )?;
    let bucket_identity = crate::infra::fs::entry_identity_at(&trash_dir, &bucket, true)?;
    let bucket_path = trash_path.join(&bucket);
    let mut bucket = TrashBucket {
        parent: trash_dir,
        leaf: bucket,
        identity: bucket_identity,
        origin_identity: None,
    };
    let target = bucket_path.join(&source.leaf);
    let prepared = (|| {
        if let crate::infra::fs::AtomicFileOutcome::CommittedDurabilityUncertain(error) = created {
            return Err(Error::Io(Box::new(error)));
        }
        let bucket_dir = crate::infra::fs::open_directory_at(&bucket.parent, &bucket.leaf, true)?;
        let target_parent_identity =
            crate::infra::path_authority::opened_file_identity(&bucket_dir)?;
        if target_parent_identity != bucket.identity {
            return Err(Error::Conflict("trash bucket changed before move".into()));
        }
        crate::infra::fs::assert_entry_identity(
            &bucket.parent,
            &bucket.leaf,
            bucket.identity,
            true,
        )?;
        let relative = source
            .path()
            .strip_prefix(root.path())
            .map_err(|_| Error::InvalidInput("entry is outside workspace".into()))?;
        let parent = relative
            .parent()
            .ok_or_else(|| Error::InvalidInput("entry has no parent".into()))?;
        let origin = TrashOrigin {
            parents: parent
                .components()
                .map(|part| NativePath::from_path(Path::new(part.as_os_str())))
                .collect(),
            leaf: NativePath::from_path(Path::new(&source.leaf)),
            trashed_seconds: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_err(|error| Error::InvalidInput(error.to_string()))?
                .as_secs(),
        };
        let bytes =
            serde_json::to_vec(&origin).map_err(|error| Error::InvalidInput(error.to_string()))?;
        if bytes.len() > MAX_TRASH_ORIGIN_BYTES {
            return Err(Error::ResourceLimit(
                "trash origin exceeds the supported size limit".into(),
            ));
        }
        let installed = crate::infra::fs::atomic_create_at_identified(
            &bucket.parent,
            &bucket.origin_leaf(),
            crate::infra::fs::NewEntryAccess::FolderDefault,
            |file| {
                use std::io::Write;
                file.write_all(&bytes).map_err(Error::from)
            },
        )?;
        bucket.origin_identity = Some(installed.identity);
        if let crate::infra::fs::AtomicFileOutcome::CommittedDurabilityUncertain(error) =
            installed.outcome
        {
            return Err(Error::Io(Box::new(error)));
        }
        #[cfg(test)]
        TRASH_POST_ORIGIN_HOOK.with(|slot| {
            if let Some(hook) = slot.borrow_mut().take() {
                hook()?;
            }
            Ok::<(), Error>(())
        })?;
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        Ok::<_, Error>((bucket_dir, target_parent_identity))
    })();
    let (bucket_dir, target_parent_identity) = match prepared {
        Ok(prepared) => prepared,
        Err(error) => return Err(Error::with_cleanup(error, bucket.cleanup())),
    };
    let (outcome, mut disposition) =
        match paired_rename_inner(&source, &bucket_dir, &source.leaf, cancellation, None) {
            Ok(renamed) => renamed,
            Err(error) => {
                // A failed internal reverse can leave the primary in the bucket. Keep its origin.
                if crate::infra::fs::entry_identity_at(&bucket_dir, &source.leaf, source.is_dir)
                    .is_ok()
                {
                    return Err(error);
                }
                return Err(Error::with_cleanup(error, bucket.cleanup()));
            }
        };
    let result = finish_workspace_rename(outcome, || {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        rebind_after_move(
            pgn_path_authority,
            entry,
            &source,
            &target,
            target_parent_identity,
        )
    });
    compensate_workspace_rename(
        result,
        &source,
        &bucket_dir,
        &source.leaf,
        &mut disposition,
        Some(&bucket),
    )?;
    Ok(TrashItemId(bucket.leaf.to_string_lossy().into_owned()))
}

#[tauri::command]
#[specta::specta]
pub async fn restore_workspace_trash_item(
    workspace: FileWorkspaceHandle,
    item: TrashItemId,
    state: tauri::State<'_, AppState>,
) -> Result<(), Error> {
    let operation = state.operations.accept("restore_workspace_trash_item")?;
    let cancellation = operation.token();
    let pgn_path_authority = state.pgn_path_authority.clone();
    let workspace_mutation = Arc::clone(&state.workspace_mutation);
    crate::infra::operations::run_native_operation(
        operation,
        "restore_workspace_trash_item",
        async move {
            BLOCKING_GATEWAY
                .spawn_cancellable(cancellation, move |token| {
                    let result = restore_trash_item(
                        &pgn_path_authority,
                        &workspace_mutation,
                        &workspace,
                        &item,
                        token,
                    );
                    finish_committed_workspace_step(result, || {
                        reconcile_workspace_collections(&pgn_path_authority, &workspace)
                    })
                })
                .await
        },
    )
    .await
}

#[cfg(any(test, feature = "test-support"))]
// Its caller, the linked-collections fixture, exists only on Unix.
#[cfg_attr(not(unix), allow(dead_code))]
pub(crate) fn restore_entry(
    pgn_path_authority: &SharedPathAuthority,
    workspace_mutation: &Mutex<()>,
    workspace: &FileWorkspaceHandle,
    entry: &FileWorkspaceHandle,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    let source = mutation_target(pgn_path_authority, entry)?;
    let bucket = source
        .path()
        .parent()
        .and_then(Path::file_name)
        .ok_or_else(|| Error::InvalidInput("trash item has no bucket".into()))?;
    restore_trash_item(
        pgn_path_authority,
        workspace_mutation,
        workspace,
        &TrashItemId(bucket.to_string_lossy().into_owned()),
        cancellation,
    )
}

pub(super) fn restore_trash_item(
    pgn_path_authority: &SharedPathAuthority,
    workspace_mutation: &Mutex<()>,
    workspace: &FileWorkspaceHandle,
    item: &TrashItemId,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    let _guard = lock_workspace(
        pgn_path_authority,
        workspace_mutation,
        &[workspace],
        cancellation,
    )?;
    let root = directory_target(pgn_path_authority, workspace)?;
    let source = trash_item_target(&root, item, true, cancellation)?;
    let trash_root = root.path().join(TRASH_DIRECTORY);
    source
        .path()
        .strip_prefix(&trash_root)
        .map_err(|_| Error::InvalidInput("workspace entry is not in trash".into()))?;
    let bucket = source_trash_bucket(&root, &source)?;
    let (target_parent, parent_path, parent_identity) =
        trash_restore_parent(&root, &source, bucket.as_ref(), cancellation)?;
    let target = parent_path.join(&source.leaf);
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    let (outcome, mut disposition) =
        paired_rename_inner(&source, &target_parent, &source.leaf, cancellation, None)?;
    let result = finish_workspace_rename(outcome, || {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        pgn_path_authority.with_mut(|authority| {
            #[cfg(test)]
            WORKSPACE_REBIND_PRE_REGISTER_HOOK.with(|slot| {
                if let Some(hook) = slot.borrow_mut().take() {
                    hook()?;
                }
                Ok::<(), Error>(())
            })?;
            authority.restore_workspace_records(source.path(), &target, parent_identity)
        })?
    });
    let result = compensate_workspace_rename(
        result,
        &source,
        &target_parent,
        &source.leaf,
        &mut disposition,
        None,
    );
    if matches!(
        &result,
        Ok(()) | Err(Error::CommittedDurabilityUncertain(_))
    ) {
        if let Some(bucket) = bucket {
            bucket.cleanup_committed();
        }
    }
    result
}

#[tauri::command]
#[specta::specta]
pub async fn delete_workspace_trash_item(
    workspace: FileWorkspaceHandle,
    item: TrashItemId,
    state: tauri::State<'_, AppState>,
) -> Result<(), Error> {
    let operation = state.operations.accept("delete_workspace_trash_item")?;
    let cancellation = operation.token();
    let state = state.inner().clone();
    crate::infra::operations::run_native_operation(
        operation,
        "delete_workspace_trash_item",
        async move { remove_trash(&state, &workspace, Some(item), cancellation).await },
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn empty_workspace_trash(
    workspace: FileWorkspaceHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), Error> {
    let operation = state.operations.accept("empty_workspace_trash")?;
    let cancellation = operation.token();
    let state = state.inner().clone();
    crate::infra::operations::run_native_operation(operation, "empty_workspace_trash", async move {
        remove_trash(&state, &workspace, None, cancellation).await
    })
    .await
}

pub(super) async fn remove_trash(
    state: &AppState,
    workspace: &FileWorkspaceHandle,
    item: Option<TrashItemId>,
    cancellation: CancellationToken,
) -> Result<(), Error> {
    let authority = state.pgn_path_authority.clone();
    let mutation = Arc::clone(&state.workspace_mutation);
    let workspace = workspace.clone();
    let (executables, result) = BLOCKING_GATEWAY
        .spawn_cancellable(cancellation, move |token| {
            Ok(remove_trash_blocking(
                &authority, &mutation, &workspace, item, token,
            ))
        })
        .await?;
    let retirement = state
        .engine_supervisor
        .retire_executables(executables)
        .await;
    match result {
        Ok(mut removal) => {
            removal.record(retirement, "trash engine retirement", Path::new("trash"));
            removal.finish()
        }
        Err(error) => {
            if let Err(retirement) = retirement {
                log::warn!(
                    "trash engine retirement failed: {}",
                    retirement.diagnostic()
                );
            }
            Err(error)
        }
    }
}

pub(super) fn remove_trash_blocking(
    authority: &SharedPathAuthority,
    workspace_mutation: &Mutex<()>,
    workspace: &FileWorkspaceHandle,
    item: Option<TrashItemId>,
    cancellation: &CancellationToken,
) -> (Vec<PathRef>, Result<CommittedRemoval, Error>) {
    let mut executables = Vec::new();
    let result = (|| {
        let _guard = lock_workspace(authority, workspace_mutation, &[workspace], cancellation)?;
        let root = directory_target(authority, workspace)?;
        let trash = match open_trash_directory(root.directory()?, OsStr::new(TRASH_DIRECTORY), true)
        {
            Ok(trash) => trash,
            Err(error) if error.is_missing_entry() && item.is_none() => {
                let registry = authority
                    .with_paths_unasked(|authority| {
                        authority.remove_workspace_path(
                            &root.path().join(TRASH_DIRECTORY),
                            true,
                            WorkspaceRemovalStatus::Complete,
                            &mut executables,
                        )
                    })
                    .map_err(Error::from)
                    .and_then(|result| result)
                    .and_then(|(durability, _)| {
                        crate::infra::path_authority::require_durable(durability)
                    });
                return Ok(CommittedRemoval::new(0, registry.err()));
            }
            Err(error) => return Err(error),
        };
        let mut count = 0;
        let mut failure = None;
        let mut remains = false;
        let mut remove = |entry: DirectoryEntry| -> Result<(), Error> {
            let name = entry.name.to_string_lossy();
            if let Some(item) = &item {
                if uuid::Uuid::parse_str(&item.0).is_err() || item.0 != name {
                    return Ok(());
                }
            }
            let bucket =
                entry.kind == DirectoryEntryKind::Directory && uuid::Uuid::parse_str(&name).is_ok();
            let origin = entry.kind == DirectoryEntryKind::RegularFile
                && name
                    .strip_suffix(".origin")
                    .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok());
            if !bucket && !origin {
                return Ok(());
            }
            let path = root.path().join(TRASH_DIRECTORY).join(&entry.name);
            let result = remove_trash_bucket(
                &trash,
                &entry,
                &path,
                authority,
                &mut executables,
                item.is_some(),
                cancellation,
            );
            match result {
                Ok(removal) => {
                    let (removed, error) = removal.into_parts();
                    count += removed;
                    if failure.is_none() {
                        failure = error;
                    }
                }
                Err(error) if item.is_none() && error.is_missing_entry() => {}
                Err(error) => {
                    if let Error::PartialRemoval {
                        removed_entries, ..
                    } = &error
                    {
                        count += removed_entries;
                    }
                    if crate::infra::fs::entry_identity_at(&trash, &entry.name, bucket).is_ok() {
                        remains = true;
                    }
                    if failure.is_none() {
                        failure = Some(error);
                    }
                }
            }
            Ok(())
        };
        if let Some(item) = &item {
            // Resolving the primary first refuses malformed ids, symlinks and ambiguous buckets.
            let _source = trash_item_target(&root, item, true, cancellation)?;
            let identity = crate::infra::fs::entry_identity_at(&trash, OsStr::new(&item.0), true)?;
            remove(DirectoryEntry {
                name: item.0.clone().into(),
                kind: DirectoryEntryKind::Directory,
                identity,
                modified_seconds: 0,
            })?;
        } else if let Err(error) =
            crate::infra::fs::visit_directory_entries_at(&trash, cancellation, &mut remove)
        {
            remains = true;
            if failure.is_none() {
                failure = Some(error);
            }
        }
        if item.is_none() {
            let registry = authority
                .with_paths_unasked(|authority| {
                    authority.remove_workspace_path(
                        &root.path().join(TRASH_DIRECTORY),
                        true,
                        WorkspaceRemovalStatus::Partial,
                        &mut executables,
                    )
                })
                .map_err(Error::from)
                .and_then(|result| result)
                .and_then(|(durability, _)| {
                    crate::infra::path_authority::require_durable(durability)
                });
            if let Err(error) = registry {
                if failure.is_none() {
                    failure = Some(error);
                }
            }
        }
        if remains {
            let cause = match failure {
                Some(Error::PartialRemoval { cause, .. }) => cause,
                Some(error) => Box::new(error),
                None => Box::new(Error::Conflict("trash items remain".into())),
            };
            return Err(Error::PartialRemoval {
                removed_entries: count,
                cause,
            });
        }
        Ok(CommittedRemoval::new(count, failure))
    })();
    // Discovery takes workspace ownership itself. Reconcile after releasing the mutation guard,
    // including batches that committed some removals before a later bucket refused removal.
    if matches!(&result, Ok(_) | Err(Error::PartialRemoval { .. })) {
        if let Err(error) = reconcile_workspace_collections(authority, workspace) {
            log::warn!(
                "collection cleanup after trash removal will retry: {}",
                error.diagnostic()
            );
        }
    }
    (executables, result)
}

fn remove_trash_bucket(
    trash: &fs::File,
    entry: &DirectoryEntry,
    path: &Path,
    authority: &SharedPathAuthority,
    executables: &mut Vec<PathRef>,
    item_only: bool,
    cancellation: &CancellationToken,
) -> Result<CommittedRemoval, Error> {
    let is_dir = entry.kind == DirectoryEntryKind::Directory;
    if !is_dir {
        let removal =
            crate::infra::fs::remove_entry_at_counted(trash, &entry.name, entry.identity, false)?;
        let (_, failure) = removal.into_parts();
        return Ok(CommittedRemoval::new(0, failure));
    }
    let directory = crate::infra::fs::open_removal_directory_at_with_access(
        trash,
        &entry.name,
        entry.identity,
        true,
    )?
    .into_file();
    crate::infra::fs::assert_entry_identity(trash, &entry.name, entry.identity, true)?;
    let mut bucket = TrashBucket {
        parent: trash.try_clone()?,
        leaf: entry.name.clone(),
        identity: entry.identity,
        origin_identity: None,
    };
    bucket.origin_identity =
        crate::infra::fs::entry_identity_at(trash, &bucket.origin_leaf(), false).ok();
    let mut count = 0;
    let mut failure = None;
    let mut remove_child = |child: DirectoryEntry| -> Result<(), Error> {
        let result = if child.kind == DirectoryEntryKind::Other {
            // Links and special files stay in the bucket and are never followed.
            Err(Error::Conflict(
                "trash bucket has an unsupported entry".into(),
            ))
        } else if child.kind == DirectoryEntryKind::RegularFile
            && child.name.to_string_lossy().ends_with(".info")
        {
            crate::infra::fs::remove_entry_at_counted(
                &directory,
                &child.name,
                child.identity,
                false,
            )
            .map(|removal| {
                let (_, error) = removal.into_parts();
                CommittedRemoval::new(0, error)
            })
        } else {
            let child_path = path.join(&child.name);
            let is_dir = child.kind == DirectoryEntryKind::Directory;
            let source = WorkspaceMutationTarget {
                parent: directory.try_clone()?,
                directory: None,
                leaf: child.name.clone(),
                identity: child.identity,
                is_dir,
                path: child_path.clone(),
            };
            remove_workspace_target(authority, &source, executables, item_only)
        };
        match result {
            Ok(removal) => {
                let (removed, error) = removal.into_parts();
                count += removed;
                if failure.is_none() {
                    failure = error;
                }
            }
            Err(error) if error.is_missing_entry() => {}
            Err(error) => {
                if let Error::PartialRemoval {
                    removed_entries, ..
                } = &error
                {
                    count += removed_entries;
                }
                if failure.is_none() {
                    failure = Some(error);
                }
            }
        }
        Ok(())
    };
    let walk = if item_only {
        match classify_trash_bucket(&directory, cancellation) {
            Ok(Some(TrashBucketEntry::Item(child) | TrashBucketEntry::OrphanSidecar(child))) => {
                remove_child(child)
            }
            Ok(None) => Ok(()),
            Err(error) => Err(error),
        }
    } else {
        crate::infra::fs::visit_directory_entries_at(&directory, cancellation, &mut remove_child)
    };
    if let Err(error) = walk {
        if failure.is_none() {
            failure = Some(error);
        }
    }
    let cleanup = bucket.cleanup();
    if let Err(error) = cleanup {
        if matches!(error, Error::CommittedDurabilityUncertain(_)) {
            if failure.is_none() {
                failure = Some(error);
            }
        } else {
            let cause = match failure {
                Some(Error::PartialRemoval { cause, .. }) => cause,
                Some(error) => Box::new(error),
                None => Box::new(error),
            };
            return Err(Error::PartialRemoval {
                removed_entries: count,
                cause,
            });
        }
    }
    let registry = authority.with_paths_unasked(|authority| {
        authority.remove_workspace_path(path, true, WorkspaceRemovalStatus::Complete, executables)
    })?;
    let mut removal = CommittedRemoval::new(count, failure);
    removal.record(
        registry
            .and_then(|(durability, _)| crate::infra::path_authority::require_durable(durability)),
        "trash bucket registry cleanup",
        path,
    );
    Ok(removal)
}

pub(super) fn remove_workspace_target(
    authority: &SharedPathAuthority,
    source: &WorkspaceMutationTarget,
    executables: &mut Vec<PathRef>,
    remove_sidecar: bool,
) -> Result<CommittedRemoval, Error> {
    let mut removal = match crate::infra::fs::remove_entry_at_counted(
        &source.parent,
        &source.leaf,
        source.identity,
        source.is_dir,
    ) {
        Ok(removal) => Ok(removal),
        Err(error @ Error::PartialRemoval { .. }) => Err(error),
        Err(error) => return Err(error),
    };
    let sidecar_result = if source.is_dir || !remove_sidecar {
        Ok(())
    } else {
        sidecar_leaf(&source.leaf).and_then(|sidecar| {
            crate::infra::fs::remove_optional_regular_at(&source.parent, &sidecar)
        })
    };
    if let Ok(removal) = &mut removal {
        removal.record(
            sidecar_result,
            "workspace sidecar cleanup",
            Path::new(&source.leaf),
        );
    }
    let removal_status = if removal.is_err() {
        WorkspaceRemovalStatus::Partial
    } else {
        WorkspaceRemovalStatus::Complete
    };
    let registry_result = (|| {
        authority.with_paths_unasked(|authority| {
            authority.remove_workspace_path(
                source.path(),
                source.is_dir,
                removal_status,
                executables,
            )
        })?
    })();

    if let Err(error) = removal {
        match registry_result {
            Ok((CommitDurability::Durable, _)) => {}
            Ok((CommitDurability::DurabilityUncertain(stage), _)) => {
                log::warn!("partial workspace removal registry durability uncertain: {stage}");
            }
            Err(registry_error) => {
                log::warn!(
                    "partial workspace removal registry reconciliation failed: {}",
                    registry_error.diagnostic()
                );
            }
        }
        return Err(error);
    }

    let mut removal = removal?;
    removal.record(
        registry_result
            .and_then(|(durability, _)| crate::infra::path_authority::require_durable(durability)),
        "workspace removal registry reconciliation",
        Path::new(&source.leaf),
    );
    Ok(removal)
}
