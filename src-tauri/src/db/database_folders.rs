//! Folders of the Databases tree: create, rename, delete when empty, and moving a database or a
//! folder into another folder or the root.
//!
//! Moves are renames on the same drive. A rename keeps every file's object identity, length and
//! modification time, so a database's `.ecsi` and `.integrity` sidecars stay valid without a
//! rebuild, and the registry entry keeps its handle: open tabs, recent files, the reference
//! database and Library sync keep pointing at the moved database. A folder rename or move first
//! pauses every database below the folder (pools, search index readers, validation scans),
//! because Windows refuses to rename a directory while a file below it is open.

use crate::infra::path_authority::{FolderSwitchKind, Place};
use std::ffi::{OsStr, OsString};

use super::*;
use crate::infra::path_authority::{
    db3_sidecar_candidates, DatabaseFolderHandle, DatabaseTreeDirectory, FileWorkspaceHandle,
};

/// One entry of the Databases tree a move can name.
#[derive(Clone, Debug, serde::Deserialize, specta::Type)]
#[serde(untagged)]
pub enum DatabaseTreeEntry {
    Database(DatabaseHandle),
    Folder(DatabaseFolderHandle),
}

const RENAME_STAGING_PREFIX: &str = ".chessriddle-rename-";
/// A folder name's bound in Unicode scalar values. Every supported filesystem allows 255 of its own
/// units per name; on Windows `windows_component_refusal` also applies its 255 UTF-16 units.
const MAX_FOLDER_NAME_CHARS: usize = 255;

fn validate_folder_name(name: &str) -> Result<OsString, Error> {
    let name = name.trim();
    let invalid = || Error::InvalidInput("invalid database folder name".into());
    if name.is_empty()
        || name.starts_with('.')
        || name.contains(['/', '\\', '\0'])
        || name.chars().count() > MAX_FOLDER_NAME_CHARS
    {
        return Err(invalid());
    }
    if cfg!(windows)
        && (name.contains(':')
            || crate::infra::path_authority::windows_component_refusal(OsStr::new(name)).is_some())
    {
        return Err(invalid());
    }
    Ok(OsString::from(name))
}

/// A rename refused because source and target are on different drives.
fn cross_device(error: Error) -> Error {
    if crate::infra::path_authority::is_cross_device_error(&error) {
        Error::Conflict(crate::error::DATABASE_MOVE_CROSS_DEVICE.into())
    } else {
        error
    }
}

fn leaf_of(path: &std::path::Path) -> Result<OsString, Error> {
    path.file_name()
        .map(OsStr::to_os_string)
        .ok_or_else(|| Error::InvalidInput("database tree entry needs a name".into()))
}

fn require_folder_depth(destination: &DatabaseTreeDirectory) -> Result<(), Error> {
    if destination.depth + 1 >= crate::infra::path_authority::MAX_DATABASE_TREE_DEPTH {
        return Err(Error::ResourceLimit(
            "database folders cannot be nested this deeply".into(),
        ));
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn create_database_folder(
    parent: Option<DatabaseFolderHandle>,
    name: String,
    state: tauri::State<'_, AppState>,
) -> Result<DatabaseFolderHandle, Error> {
    state
        .folder_switch
        .wait_for_migration(
            crate::infra::path_authority::FolderSwitchKind::Database,
            None,
        )
        .await?;
    let operation = state.operations.accept("create_database_folder")?;
    let cancellation = operation.token();
    let authority = state.pgn_path_authority.clone();
    crate::infra::operations::run_native_operation(
        operation,
        "create_database_folder",
        async move {
            BLOCKING_GATEWAY
                .spawn_cancellable(cancellation, move |token| {
                    create_database_folder_blocking(&authority, parent, &name, token)
                })
                .await
        },
    )
    .await
}

/// What `PathAuthority::database_tree_directory` touches for `folder`.
fn folder_places(folder: Option<&DatabaseFolderHandle>) -> Vec<Place<'_>> {
    let mut places = vec![Place::ActiveRoot(FolderSwitchKind::Database)];
    places.extend(folder.map(|folder| Place::Stored(folder.path_ref())));
    places
}

pub(crate) fn create_database_folder_blocking(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    parent: Option<DatabaseFolderHandle>,
    name: &str,
    cancellation: &CancellationToken,
) -> Result<DatabaseFolderHandle, Error> {
    let leaf = validate_folder_name(name)?;
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    authority.with_paths(&folder_places(parent.as_ref()), |authority| {
        let parent =
            authority.database_tree_directory(parent.as_ref(), PathOperation::DatabaseCreate)?;
        require_folder_depth(&parent)?;
        authority.create_database_tree_folder(&parent, &leaf)
    })?
}

#[tauri::command]
#[specta::specta]
pub async fn rename_database_folder(
    folder: DatabaseFolderHandle,
    name: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), Error> {
    state
        .folder_switch
        .wait_for_migration(
            crate::infra::path_authority::FolderSwitchKind::Database,
            None,
        )
        .await?;
    let operation = state.operations.accept("rename_database_folder")?;
    let cancellation = operation.token();
    let authority = state.pgn_path_authority.clone();
    let repository = Arc::clone(&state.database_repository);
    let search_cache = Arc::clone(&state.search_cache);
    crate::infra::operations::run_native_operation(
        operation,
        "rename_database_folder",
        async move {
            BLOCKING_GATEWAY
                .spawn_cancellable(cancellation, move |token| {
                    relocate_folder_blocking(
                        &authority,
                        &repository,
                        &search_cache,
                        &folder,
                        FolderTarget::Rename(name),
                        token,
                    )
                })
                .await
        },
    )
    .await
}

enum FolderTarget {
    Rename(String),
    Into(Option<DatabaseFolderHandle>),
}

/// Renames a folder or moves it into another folder or the root: pauses every database below
/// it, renames once, and rebases every registry entry below it onto the new location.
fn relocate_folder_blocking(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    search_cache: &SearchCache,
    folder: &DatabaseFolderHandle,
    target: FolderTarget,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    let (path, identity) = authority.with_paths(&folder_places(Some(folder)), |authority| {
        authority.database_folder_location(folder)
    })??;
    let old_leaf = leaf_of(&path)?;
    let source_parent = crate::infra::fs::open_parent_no_follow(&path)?;
    let folder_directory = crate::infra::fs::open_directory_at(&source_parent, &old_leaf, false)?;
    if crate::infra::path_authority::opened_file_identity(&folder_directory)? != identity {
        return Err(Error::Conflict(
            "database folder changed; list the Databases folder again".into(),
        ));
    }
    let scope = super::quiesce::QuiesceScope::for_tree(&folder_directory, cancellation)?;
    drop(folder_directory);
    if let FolderTarget::Into(destination) = &target {
        // A cheap refusal before pausing anything; checked again under the lock below.
        let destination =
            authority.with_paths(&folder_places(destination.as_ref()), |authority| {
                authority
                    .database_tree_directory(destination.as_ref(), PathOperation::DatabaseCreate)
            })??;
        if scope.covers_parent(destination.identity) {
            return Err(Error::InvalidInput(
                "a database folder cannot move into itself".into(),
            ));
        }
        if crate::infra::path_authority::opened_file_identity(&source_parent)?
            == destination.identity
        {
            return Ok(());
        }
    }
    let _databases = repository.quiesce_subtree(scope.clone(), cancellation)?;
    let _search = search_cache.quiesce_scope(&scope, cancellation)?;
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    let mut places = folder_places(Some(folder));
    if let FolderTarget::Into(destination) = &target {
        places.extend(folder_places(destination.as_ref()));
    }
    authority.with_paths(&places, |authority| {
        let (destination_directory, destination_path, new_leaf) = match &target {
            FolderTarget::Rename(name) => {
                let new_leaf = validate_folder_name(name)?;
                if new_leaf == old_leaf {
                    return Ok(());
                }
                let parent_path = path
                    .parent()
                    .ok_or_else(|| Error::InvalidInput("database folder has no parent".into()))?
                    .to_path_buf();
                (None, parent_path, new_leaf)
            }
            FolderTarget::Into(destination) => {
                let destination = authority
                    .database_tree_directory(destination.as_ref(), PathOperation::DatabaseCreate)?;
                if scope.covers_parent(destination.identity) {
                    return Err(Error::InvalidInput(
                        "a database folder cannot move into itself".into(),
                    ));
                }
                require_folder_depth(&destination)?;
                let destination_path = destination.path.clone();
                (
                    Some(destination.directory),
                    destination_path,
                    old_leaf.clone(),
                )
            }
        };
        let target_parent = destination_directory.as_ref().unwrap_or(&source_parent);
        // Spellings the filesystem treats as one name (its own case folding, not Unicode's).
        let case_only = destination_directory.is_none()
            && old_leaf != new_leaf
            && crate::infra::path_authority::fold_leaf_name_for_collision(&old_leaf)
                == crate::infra::path_authority::fold_leaf_name_for_collision(&new_leaf);
        rename_folder(
            &source_parent,
            &old_leaf,
            identity,
            target_parent,
            &new_leaf,
            case_only,
        )
        .map_err(cross_device)?;
        let new_path = destination_path.join(&new_leaf);
        if let Err(error) = authority.rebase_workspace_entries(&path, &new_path) {
            if matches!(error, Error::CommittedDurabilityUncertain(_)) {
                return Err(error);
            }
            let restore = crate::infra::fs::rename_entry_at(
                target_parent,
                &new_leaf,
                identity,
                true,
                &source_parent,
                &old_leaf,
            )
            .map(|_| ());
            return Err(Error::with_cleanup(error, restore));
        }
        Ok(())
    })?
}

/// Renames a folder without replacing anything. A case-only rename on a case-insensitive drive
/// would collide with itself, so it goes through a unique staging name, restored on failure.
fn rename_folder(
    source_parent: &std::fs::File,
    old_leaf: &OsStr,
    identity: (u64, u64),
    target_parent: &std::fs::File,
    new_leaf: &OsStr,
    case_only: bool,
) -> Result<(), Error> {
    if !case_only {
        return crate::infra::fs::rename_workspace_entry_at(
            source_parent,
            old_leaf,
            identity,
            true,
            target_parent,
            new_leaf,
        )
        .map(|_| ());
    }
    let staging = OsString::from(format!("{RENAME_STAGING_PREFIX}{}", uuid::Uuid::new_v4()));
    crate::infra::fs::rename_entry_at(
        source_parent,
        old_leaf,
        identity,
        true,
        source_parent,
        &staging,
    )
    .map(|_| ())?;
    if let Err(error) = crate::infra::fs::rename_workspace_entry_at(
        source_parent,
        &staging,
        identity,
        true,
        target_parent,
        new_leaf,
    ) {
        let restore = crate::infra::fs::rename_entry_at(
            source_parent,
            &staging,
            identity,
            true,
            source_parent,
            old_leaf,
        )
        .map(|_| ());
        return Err(Error::with_cleanup(error, restore));
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn delete_database_folder(
    folder: DatabaseFolderHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), Error> {
    state
        .folder_switch
        .wait_for_migration(
            crate::infra::path_authority::FolderSwitchKind::Database,
            None,
        )
        .await?;
    let operation = state.operations.accept("delete_database_folder")?;
    let cancellation = operation.token();
    let authority = state.pgn_path_authority.clone();
    crate::infra::operations::run_native_operation(
        operation,
        "delete_database_folder",
        async move {
            BLOCKING_GATEWAY
                .spawn_cancellable(cancellation, move |token| {
                    delete_database_folder_blocking(&authority, &folder, token)
                })
                .await
        },
    )
    .await
}

/// Deletes a folder only when it holds nothing at all, hidden files included; databases are
/// never deleted through a folder.
pub(crate) fn delete_database_folder_blocking(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    folder: &DatabaseFolderHandle,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    authority.with_paths(&folder_places(Some(folder)), |authority| {
        let (path, identity) = authority.database_folder_location(folder)?;
        let leaf = leaf_of(&path)?;
        let parent = crate::infra::fs::open_parent_no_follow(&path)?;
        let directory = crate::infra::fs::open_directory_at(&parent, &leaf, false)?;
        if crate::infra::path_authority::opened_file_identity(&directory)? != identity {
            return Err(Error::Conflict(
                "database folder changed; list the Databases folder again".into(),
            ));
        }
        let not_empty = || Error::Conflict(crate::error::DATABASE_FOLDER_NOT_EMPTY.into());
        if !crate::infra::fs::read_directory_entries_at(&directory, cancellation, Some(1), &mut |_| true)?
            .is_empty()
        {
            return Err(not_empty());
        }
        drop(directory);
        crate::infra::fs::remove_empty_directory_at(&parent, &leaf, identity).map_err(|error| {
            // Something appeared in the folder after the check.
            if matches!(error.unlabelled(), Error::Io(io) if io.kind() == std::io::ErrorKind::DirectoryNotEmpty)
            {
                not_empty()
            } else {
                error
            }
        })?;
        authority.remove_database_folder_entry(folder)
    })?
}

#[tauri::command]
#[specta::specta]
pub async fn move_database_entry(
    entry: DatabaseTreeEntry,
    destination: Option<DatabaseFolderHandle>,
    state: tauri::State<'_, AppState>,
) -> Result<(), Error> {
    state
        .folder_switch
        .wait_for_migration(
            crate::infra::path_authority::FolderSwitchKind::Database,
            None,
        )
        .await?;
    let operation = state.operations.accept("move_database_entry")?;
    let cancellation = operation.token();
    let authority = state.pgn_path_authority.clone();
    let repository = Arc::clone(&state.database_repository);
    let search_cache = Arc::clone(&state.search_cache);
    crate::infra::operations::run_native_operation(operation, "move_database_entry", async move {
        BLOCKING_GATEWAY
            .spawn_cancellable(cancellation, move |token| {
                move_database_entry_blocking(
                    &authority,
                    &repository,
                    &search_cache,
                    entry,
                    destination,
                    token,
                )
            })
            .await
    })
    .await
}

pub(crate) fn move_database_entry_blocking(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    search_cache: &SearchCache,
    entry: DatabaseTreeEntry,
    destination: Option<DatabaseFolderHandle>,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    match entry {
        DatabaseTreeEntry::Folder(folder) => relocate_folder_blocking(
            authority,
            repository,
            search_cache,
            &folder,
            FolderTarget::Into(destination),
            cancellation,
        ),
        DatabaseTreeEntry::Database(handle) => move_database_blocking(
            authority,
            repository,
            search_cache,
            &handle,
            destination.as_ref(),
            cancellation,
        ),
    }
}

/// Moves one database with its sidecars. The move is exclusive like a delete (no pooled
/// connection, no validation scan); opens meanwhile see the retryable busy state.
fn move_database_blocking(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    search_cache: &SearchCache,
    handle: &DatabaseHandle,
    destination: Option<&DatabaseFolderHandle>,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    let target = resolve_database(authority, handle, PathOperation::DatabaseMutate)?;
    let source_parent_identity =
        crate::infra::path_authority::opened_file_identity(target.parent())?;
    let destination_identity = authority
        .with_paths(&folder_places(destination), |authority| {
            authority.database_tree_directory(destination, PathOperation::DatabaseCreate)
        })??
        .identity;
    if destination_identity == source_parent_identity {
        return Ok(());
    }
    let _content = content_validation::begin_delete(repository, target.path(), cancellation)?;
    search_cache.invalidate_database(&target);
    let moved = repository.move_exclusive_cancellable(&target, cancellation, || {
        guard_database_mutation(authority, handle, PathOperation::DatabaseMutate)?;
        let mut places = folder_places(destination);
        places.push(Place::Stored(handle.path_ref()));
        authority.with_paths(&places, |authority| {
            let destination =
                authority.database_tree_directory(destination, PathOperation::DatabaseCreate)?;
            let leaf = target.leaf().to_os_string();
            let renamed = rename_database_files(
                target.parent(),
                &leaf,
                target.identity(),
                &destination.directory,
            )
            .map_err(cross_device)?;
            let new_path = destination.path.join(&leaf);
            if let Err(error) = authority.rebind_workspace_entry(
                &FileWorkspaceHandle::new(handle.path_ref().clone()),
                &new_path,
                leaf.to_string_lossy().into_owned(),
                destination.identity,
            ) {
                if matches!(error, Error::CommittedDurabilityUncertain(_)) {
                    return Err(error);
                }
                let restore =
                    restore_database_files(&renamed, &destination.directory, target.parent());
                return Err(Error::with_cleanup(error, restore));
            }
            Ok(())
        })?
    });
    search_cache.invalidate_database(&target);
    if moved.is_ok() {
        content_validation::forget(repository, target.path());
    }
    moved
}

/// The leaves renamed so far, with the identity each was verified against.
type RenamedLeaves = Vec<(OsString, (u64, u64))>;

/// Renames the primary and every present sidecar into `destination`, refusing a linked or
/// non-regular source sidecar and any occupied destination slot before the first rename. A
/// failure part-way renames everything back.
fn rename_database_files(
    source: &std::fs::File,
    leaf: &OsStr,
    primary: (u64, u64),
    destination: &std::fs::File,
) -> Result<RenamedLeaves, Error> {
    let mut present = vec![(leaf.to_os_string(), primary)];
    for sidecar in db3_sidecar_candidates(leaf) {
        match crate::infra::fs::entry_identity_at(source, &sidecar, false) {
            Ok(identity) => present.push((sidecar, identity)),
            Err(error) if error.is_missing_entry() => {}
            Err(error) => return Err(error),
        }
    }
    for name in std::iter::once(leaf.to_os_string()).chain(db3_sidecar_candidates(leaf)) {
        match crate::infra::fs::entry_identity_at(destination, &name, false) {
            Err(error) if error.is_missing_entry() => {}
            // Any occupant, a link included (refused as invalid input by the no-follow probe),
            // would pair with the moved database. Other failures keep their own error.
            Ok(_) => {
                return Err(Error::Conflict(
                    crate::error::WORKSPACE_FILE_NAME_TAKEN.into(),
                ));
            }
            Err(error) if matches!(error.unlabelled(), Error::InvalidInput(_)) => {
                return Err(Error::Conflict(
                    crate::error::WORKSPACE_FILE_NAME_TAKEN.into(),
                ));
            }
            Err(error) => return Err(error),
        }
    }
    let mut renamed: RenamedLeaves = Vec::with_capacity(present.len());
    for (name, identity) in present {
        if let Err(error) = crate::infra::fs::rename_workspace_entry_at(
            source,
            &name,
            identity,
            false,
            destination,
            &name,
        ) {
            let restore = restore_database_files(&renamed, destination, source);
            return Err(Error::with_cleanup(error, restore));
        }
        renamed.push((name, identity));
    }
    Ok(renamed)
}

fn restore_database_files(
    renamed: &[(OsString, (u64, u64))],
    from: &std::fs::File,
    to: &std::fs::File,
) -> Result<(), Error> {
    let mut first_error = None;
    for (name, identity) in renamed.iter().rev() {
        if let Err(error) =
            crate::infra::fs::rename_entry_at(from, name, *identity, false, to, name)
        {
            first_error.get_or_insert(error);
        }
    }
    first_error.map_or(Ok(()), Err)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::infra::path_authority::{DatabaseListing, PathAuthority, SharedPathAuthority};
    use std::path::{Path, PathBuf};

    struct Fixture {
        _tmp: tempfile::TempDir,
        root: PathBuf,
        authority: SharedPathAuthority,
        repository: DatabaseRepository,
        search_cache: SearchCache,
    }

    fn fixture() -> Fixture {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("Databases");
        std::fs::create_dir_all(&root).unwrap();
        let mut authority = PathAuthority::open(tmp.path().join("registry.json"), vec![]).unwrap();
        let handle = authority
            .get_or_create_database_root(&root, "Databases", None)
            .unwrap();
        authority.set_active_database_root(&handle).unwrap();
        let shared = SharedPathAuthority::uninitialized();
        shared.install(authority).unwrap();
        Fixture {
            _tmp: tmp,
            root,
            authority: shared,
            repository: DatabaseRepository::default(),
            search_cache: SearchCache::default(),
        }
    }

    fn canonical(path: &Path) -> PathBuf {
        std::fs::canonicalize(path).unwrap()
    }

    fn token() -> CancellationToken {
        CancellationToken::new()
    }

    impl Fixture {
        fn list(&self) -> DatabaseListing {
            self.authority
                .with_mut(|authority| {
                    let root = authority.active_database_root()?.unwrap();
                    authority.list_database_children_cancellable(&root, &token())
                })
                .unwrap()
                .unwrap()
        }

        fn database(&self, name: &str) -> DatabaseHandle {
            self.list()
                .entries
                .into_iter()
                .find(|entry| entry.filename == name)
                .unwrap_or_else(|| panic!("{name} is listed"))
                .handle
        }

        fn folder(
            &self,
            parent: Option<&DatabaseFolderHandle>,
            name: &str,
        ) -> DatabaseFolderHandle {
            create_database_folder_blocking(&self.authority, parent.cloned(), name, &token())
                .unwrap()
        }

        /// Canonical, so it compares with [`canonical`] on Windows, where the resolved path is
        /// verbatim and the temp directory may be an 8.3 short name.
        fn path_of(&self, handle: &DatabaseHandle) -> PathBuf {
            canonical(
                resolve_database(&self.authority, handle, PathOperation::DatabaseRead)
                    .unwrap()
                    .path(),
            )
        }

        fn move_entry(
            &self,
            entry: DatabaseTreeEntry,
            into: Option<&DatabaseFolderHandle>,
        ) -> Result<(), Error> {
            move_database_entry_blocking(
                &self.authority,
                &self.repository,
                &self.search_cache,
                entry,
                into.cloned(),
                &token(),
            )
        }

        fn rename(&self, folder: &DatabaseFolderHandle, name: &str) -> Result<(), Error> {
            relocate_folder_blocking(
                &self.authority,
                &self.repository,
                &self.search_cache,
                folder,
                FolderTarget::Rename(name.into()),
                &token(),
            )
        }
    }

    fn write_database_with_sidecars(path: &Path) {
        std::fs::write(path, b"database bytes").unwrap();
        let source = crate::db::IndexSource::from_database(path, 0).unwrap();
        crate::db::SearchIndexChunk::default()
            .write_to_with_source(crate::db::get_index_path(path), source)
            .unwrap()
            .expect_durable();
        let mut journal = path.as_os_str().to_os_string();
        journal.push("-journal");
        std::fs::write(journal, b"journal").unwrap();
    }

    #[test]
    fn folders_are_created_nested_and_refuse_duplicates_and_invalid_names() {
        let fixture = fixture();
        let online = fixture.folder(None, "Online games");
        fixture.folder(Some(&online), "2025");
        assert!(fixture.root.join("Online games/2025").is_dir());
        let listing = fixture.list();
        assert_eq!(listing.folders.len(), 2);
        assert!(listing
            .folders
            .iter()
            .any(|folder| folder.name == "2025" && folder.parent.as_ref() == Some(&online)));

        let taken =
            create_database_folder_blocking(&fixture.authority, None, "Online games", &token())
                .unwrap_err();
        assert!(
            matches!(taken, Error::Conflict(message) if message == crate::error::WORKSPACE_FILE_NAME_TAKEN)
        );
        for invalid in ["", "  ", ".hidden", "a/b", "..", "a\\b"] {
            assert!(
                create_database_folder_blocking(&fixture.authority, None, invalid, &token())
                    .is_err(),
                "{invalid:?} must be refused"
            );
        }
    }

    #[test]
    fn moving_a_database_keeps_its_handle_and_valid_sidecars() {
        let fixture = fixture();
        write_database_with_sidecars(&fixture.root.join("games.db3"));
        let handle = fixture.database("games.db3");
        let folder = fixture.folder(None, "Opponents");

        fixture
            .move_entry(DatabaseTreeEntry::Database(handle.clone()), Some(&folder))
            .unwrap();

        let moved = fixture.root.join("Opponents/games.db3");
        assert_eq!(fixture.path_of(&handle), canonical(&moved));
        assert!(!fixture.root.join("games.db3").exists());
        assert!(fixture.root.join("Opponents/games.db3-journal").exists());
        // The rename kept object, length and mtime: the index still describes its database.
        let index = crate::db::MmapSearchIndex::open(crate::db::get_index_path(&moved)).unwrap();
        assert_eq!(
            index.source(),
            &crate::db::IndexSource::from_database(&moved, 0).unwrap()
        );
        let listed = fixture
            .list()
            .entries
            .into_iter()
            .find(|entry| entry.handle == handle)
            .unwrap();
        assert_eq!(listed.parent, Some(folder.clone()));

        // Back to the root, then a move onto its own parent is a no-op.
        fixture
            .move_entry(DatabaseTreeEntry::Database(handle.clone()), None)
            .unwrap();
        assert_eq!(
            fixture.path_of(&handle),
            canonical(&fixture.root.join("games.db3"))
        );
        fixture
            .move_entry(DatabaseTreeEntry::Database(handle.clone()), None)
            .unwrap();
        assert_eq!(
            fixture.path_of(&handle),
            canonical(&fixture.root.join("games.db3"))
        );
    }

    #[test]
    fn an_occupied_destination_slot_refuses_the_move_and_moves_nothing() {
        let fixture = fixture();
        write_database_with_sidecars(&fixture.root.join("games.db3"));
        let handle = fixture.database("games.db3");
        let folder = fixture.folder(None, "Busy");
        // A stray WAL in the destination would pair with the moved database.
        std::fs::write(fixture.root.join("Busy/games.db3-wal"), b"foreign").unwrap();

        let refused = fixture
            .move_entry(DatabaseTreeEntry::Database(handle.clone()), Some(&folder))
            .unwrap_err();
        assert!(
            matches!(refused, Error::Conflict(message) if message == crate::error::WORKSPACE_FILE_NAME_TAKEN)
        );
        assert_eq!(
            fixture.path_of(&handle),
            canonical(&fixture.root.join("games.db3"))
        );
        assert!(fixture.root.join("games.db3-journal").exists());
        assert!(!fixture.root.join("Busy/games.db3").exists());
    }

    #[test]
    fn renaming_and_moving_a_folder_rebases_nested_databases() {
        let fixture = fixture();
        let outer = fixture.folder(None, "Outer");
        let inner = fixture.folder(Some(&outer), "Inner");
        write_database_with_sidecars(&fixture.root.join("Outer/Inner/deep.db3"));
        let deep = fixture.database("deep.db3");

        fixture.rename(&outer, "Renamed").unwrap();
        assert_eq!(
            fixture.path_of(&deep),
            canonical(&fixture.root.join("Renamed/Inner/deep.db3"))
        );

        // A case-only rename works on a case-insensitive drive as well.
        fixture.rename(&outer, "renamed").unwrap();
        assert!(fixture.root.join("renamed").is_dir());
        assert_eq!(
            fixture.path_of(&deep),
            canonical(&fixture.root.join("renamed/Inner/deep.db3"))
        );

        let target = fixture.folder(None, "Target");
        fixture
            .move_entry(DatabaseTreeEntry::Folder(inner.clone()), Some(&target))
            .unwrap();
        assert_eq!(
            fixture.path_of(&deep),
            canonical(&fixture.root.join("Target/Inner/deep.db3"))
        );
        assert_eq!(
            fixture.database("deep.db3"),
            deep,
            "the handle survived both moves"
        );

        // A folder never moves into itself or below itself.
        for into in [&target, &inner] {
            assert!(fixture
                .move_entry(DatabaseTreeEntry::Folder(target.clone()), Some(into))
                .is_err());
        }
        assert!(fixture.root.join("Target/Inner/deep.db3").exists());
    }

    #[test]
    fn only_an_empty_folder_is_deleted() {
        let fixture = fixture();
        let full = fixture.folder(None, "Full");
        let empty = fixture.folder(None, "Empty");
        std::fs::write(fixture.root.join("Full/notes.txt"), b"not a database").unwrap();

        let refused =
            delete_database_folder_blocking(&fixture.authority, &full, &token()).unwrap_err();
        assert_eq!(
            serde_json::to_value(&refused).unwrap()["folderNotEmpty"],
            true,
            "{refused:?}"
        );
        assert!(fixture.root.join("Full/notes.txt").exists());

        delete_database_folder_blocking(&fixture.authority, &empty, &token()).unwrap();
        assert!(!fixture.root.join("Empty").exists());
        assert!(fixture
            .list()
            .folders
            .iter()
            .all(|folder| folder.handle != empty));
        // The deleted handle is gone from the registry.
        assert!(delete_database_folder_blocking(&fixture.authority, &empty, &token()).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_source_sidecar_refuses_the_move_and_moves_nothing() {
        let fixture = fixture();
        std::fs::write(fixture.root.join("games.db3"), b"database bytes").unwrap();
        let games = fixture.database("games.db3");
        let folder = fixture.folder(None, "Club");
        let outside = fixture.root.parent().unwrap().join("outside.ecsi");
        std::fs::write(&outside, b"not ours").unwrap();
        std::os::unix::fs::symlink(&outside, fixture.root.join("games.db3.ecsi")).unwrap();

        assert!(fixture
            .move_entry(DatabaseTreeEntry::Database(games.clone()), Some(&folder))
            .is_err());
        assert!(fixture.root.join("games.db3").is_file());
        assert!(!fixture.root.join("Club/games.db3").exists());
        assert!(!fixture.root.join("Club/games.db3.ecsi").exists());
        assert_eq!(std::fs::read(&outside).unwrap(), b"not ours");
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_destination_slot_is_a_taken_name_and_moves_nothing() {
        let fixture = fixture();
        std::fs::write(fixture.root.join("games.db3"), b"database bytes").unwrap();
        let games = fixture.database("games.db3");
        let folder = fixture.folder(None, "Club");
        let outside = fixture.root.parent().unwrap().join("elsewhere-wal");
        std::os::unix::fs::symlink(&outside, fixture.root.join("Club/games.db3-wal")).unwrap();

        let refused = fixture
            .move_entry(DatabaseTreeEntry::Database(games), Some(&folder))
            .unwrap_err();
        assert!(matches!(refused.unlabelled(), Error::Conflict(message)
            if message == crate::error::WORKSPACE_FILE_NAME_TAKEN));
        assert!(fixture.root.join("games.db3").is_file());
        assert!(!fixture.root.join("Club/games.db3").exists());
        assert!(!outside.exists());
    }

    #[test]
    fn a_rename_across_drives_is_the_same_drive_refusal() {
        #[cfg(unix)]
        let code = libc::EXDEV;
        #[cfg(windows)]
        let code = windows_sys::Win32::Foundation::ERROR_NOT_SAME_DEVICE as i32;
        let crossing = cross_device(Error::Io(Box::new(std::io::Error::from_raw_os_error(code))));
        assert!(matches!(crossing, Error::Conflict(ref message)
            if message == crate::error::DATABASE_MOVE_CROSS_DEVICE));
        assert!(crossing.renderer_payload().cross_device == Some(true));
        let other = cross_device(Error::Io(Box::new(std::io::Error::other("disk"))));
        assert!(matches!(other, Error::Io(_)));
    }

    // Directory handles opened with `File::open`; Windows needs backup semantics for that.
    #[cfg(unix)]
    #[test]
    fn a_failed_move_renames_every_moved_file_back() {
        let source = tempfile::tempdir().unwrap();
        let destination = tempfile::tempdir().unwrap();
        let mut renamed = Vec::new();
        for name in ["games.db3", "games.db3-wal"] {
            std::fs::write(source.path().join(name), name).unwrap();
            let from = std::fs::File::open(source.path()).unwrap();
            let identity =
                crate::infra::fs::entry_identity_at(&from, OsStr::new(name), false).unwrap();
            std::fs::rename(source.path().join(name), destination.path().join(name)).unwrap();
            renamed.push((OsString::from(name), identity));
        }
        restore_database_files(
            &renamed,
            &std::fs::File::open(destination.path()).unwrap(),
            &std::fs::File::open(source.path()).unwrap(),
        )
        .unwrap();
        for name in ["games.db3", "games.db3-wal"] {
            assert_eq!(
                std::fs::read(source.path().join(name)).unwrap(),
                name.as_bytes()
            );
            assert!(!destination.path().join(name).exists());
        }
    }

    #[test]
    fn errors_carry_no_native_path() {
        let fixture = fixture();
        let full = fixture.folder(None, "Full");
        std::fs::write(fixture.root.join("Full/x.db3"), b"").unwrap();
        let error =
            delete_database_folder_blocking(&fixture.authority, &full, &token()).unwrap_err();
        let json = serde_json::to_string(&error).unwrap();
        let sentinel = fixture.root.to_string_lossy().into_owned();
        assert!(!json.contains(&sentinel), "{json}");
    }
}
