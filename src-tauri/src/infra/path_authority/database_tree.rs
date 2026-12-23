//! The Databases root as a tree of folders and `.db3` databases.
//!
//! One descriptor-relative walk, bounded in depth and size, never following links. Hidden
//! directories (a leading `.`) are not part of the tree. A folder that cannot be read, or lies
//! deeper than [`MAX_DATABASE_TREE_DEPTH`], is reported unread and keeps every registered entry
//! below it, so a listing that could not see a branch never retires what the branch holds.

use super::listing::DirectoryListingSnapshot;
use super::*;

/// Same bound as the PGN workspace listing.
pub(crate) const MAX_DATABASE_TREE_DEPTH: usize = 64;

/// A folder the app files its own downloads into, created on demand directly below the Databases
/// root with a fixed English name on disk (the Library shows it translated).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum DefaultDatabaseFolder {
    OnlineGames,
    Opponents,
}

impl DefaultDatabaseFolder {
    pub(crate) const fn name(self) -> &'static str {
        match self {
            Self::OnlineGames => "Online games",
            Self::Opponents => "Opponents",
        }
    }
}

/// Where a new database is created: the Databases root, one of its folders, or a default folder
/// that is found or created by name.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DatabaseCreateTarget {
    Root,
    Folder { folder: DatabaseFolderHandle },
    Default { folder: DefaultDatabaseFolder },
}

#[derive(Default)]
struct DatabaseTreeWalk {
    prepared: Vec<PreparedEntry>,
    entries: Vec<DatabaseDescriptor>,
    folders: Vec<DatabaseFolderDescriptor>,
    unread: Vec<DatabaseUnread>,
    retained_paths: Vec<(Vec<OsString>, bool)>,
    count: usize,
}

impl DatabaseTreeWalk {
    fn unread(
        &mut self,
        components: Vec<OsString>,
        display_name: String,
        kind: DatabaseUnreadKind,
        category: ErrorCategory,
        parent: Option<DatabaseFolderHandle>,
    ) {
        self.retained_paths
            .push((components, kind == DatabaseUnreadKind::Folder));
        self.unread.push(DatabaseUnread {
            filename: display_name,
            category,
            kind,
            parent,
        });
    }
}

/// One enumerated child: its entry, or the kind (when known) and error of an unreadable one.
type ListedChild = Result<DirectoryEntry, (Option<DirectoryEntryKind>, Error)>;

fn is_database_leaf(name: &OsStr) -> bool {
    Path::new(name).extension() == Some(OsStr::new("db3"))
}

/// A leading `.` hides a file or folder from the Databases tree, and keeps it out of a folder switch.
pub(super) fn is_hidden_leaf(name: &OsStr) -> bool {
    name.as_encoded_bytes().first() == Some(&b'.')
}

impl PathAuthority {
    /// Returns the databases and folders below a root and reconciles newly discovered native
    /// entries into persistent opaque handles. File and folder names are backend-derived display
    /// metadata only; callers cannot feed them back as paths.
    pub(crate) fn list_database_children_cancellable(
        &mut self,
        root: &DatabaseRootHandle,
        cancellation: &CancellationToken,
    ) -> Result<DatabaseListing, Error> {
        if self.has_unresolved_journal(FolderSwitchKind::Database) {
            return Err(Self::interrupted_move_root_error());
        }
        let snapshot = self.directory_listing_snapshot(
            root.path_ref(),
            &[EntryPurpose::DatabaseFile, EntryPurpose::DatabaseFolder],
            true,
            None,
        )?;
        let root_directory =
            self.capability_directory(root.path_ref(), PathOperation::DatabaseRead)?;
        let mut walk = DatabaseTreeWalk::default();
        self.walk_database_directory(
            root,
            &snapshot,
            &root_directory,
            Vec::new(),
            None,
            0,
            cancellation,
            &mut walk,
        )?;
        let retained = snapshot.retained_ids(&walk.retained_paths)?;
        self.commit_directory_listing(snapshot, walk.prepared, &retained, cancellation)?;
        Ok(DatabaseListing {
            entries: walk.entries,
            folders: walk.folders,
            unread: walk.unread,
        })
    }

    // The recursion carries the root, the listing snapshot, the open directory and its position
    // (components, parent handle, depth) beside the shared accumulator; bundling the per-level
    // values into a struct would only rename them at every recursive call.
    #[allow(clippy::too_many_arguments)]
    fn walk_database_directory(
        &mut self,
        root: &DatabaseRootHandle,
        snapshot: &DirectoryListingSnapshot,
        directory: &CapabilityDirectory,
        components: Vec<OsString>,
        parent: Option<DatabaseFolderHandle>,
        depth: usize,
        cancellation: &CancellationToken,
        walk: &mut DatabaseTreeWalk,
    ) -> Result<(), Error> {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let listing = directory.listing_entries(cancellation, &mut |name| !is_hidden_leaf(name))?;
        let mut children: Vec<(OsString, ListedChild)> = listing
            .entries
            .into_iter()
            .map(|entry| (entry.name.clone(), Ok(entry)))
            .chain(
                listing
                    .unread
                    .into_iter()
                    .map(|(name, kind, error)| (name, Err((kind, error)))),
            )
            .collect();
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        children
            .sort_by(|(left, _), (right, _)| left.to_string_lossy().cmp(&right.to_string_lossy()));

        // NFC-equivalent database names are a conflict only within one directory: two folders
        // may each hold a `café.db3`.
        let directory_path = components
            .iter()
            .fold(snapshot.root.clone(), |path, leaf| path.join(leaf));
        let mut database_names = BTreeMap::new();
        for stored in &snapshot.entries {
            if stored.purpose != Some(EntryPurpose::DatabaseFile) {
                continue;
            }
            let path = stored.path.to_path()?;
            if path.parent() == Some(directory_path.as_path()) {
                if let Some(leaf) = path.file_name() {
                    database_names.insert(nfc_leaf_name(leaf), leaf.to_os_string());
                }
            }
        }

        for (leaf, observation) in children {
            if cancellation.is_cancelled() {
                return Err(Error::Cancellation);
            }
            let display_name = leaf.to_string_lossy().into_owned();
            let mut child_components = components.clone();
            child_components.push(leaf.clone());
            let entry = match observation {
                Ok(entry) => entry,
                Err((kind, error)) => {
                    let kind = match kind {
                        Some(DirectoryEntryKind::Directory) => DatabaseUnreadKind::Folder,
                        Some(DirectoryEntryKind::RegularFile) | None if is_database_leaf(&leaf) => {
                            DatabaseUnreadKind::Database
                        }
                        // An unknown kind without a database name may still be a folder.
                        None => DatabaseUnreadKind::Folder,
                        _ => continue,
                    };
                    if let Some(category) = listing_child_outcome(error)? {
                        crate::infra::fs::check_directory_listing_bound(
                            walk.count,
                            crate::infra::fs::MAX_DIRECTORY_LISTING_ENTRIES,
                        )?;
                        walk.count += 1;
                        walk.unread(
                            child_components,
                            display_name,
                            kind,
                            category,
                            parent.clone(),
                        );
                    }
                    continue;
                }
            };
            match entry.kind {
                DirectoryEntryKind::Directory => {
                    crate::infra::fs::check_directory_listing_bound(
                        walk.count,
                        crate::infra::fs::MAX_DIRECTORY_LISTING_ENTRIES,
                    )?;
                    walk.count += 1;
                    if depth + 1 >= MAX_DATABASE_TREE_DEPTH {
                        walk.unread(
                            child_components,
                            display_name,
                            DatabaseUnreadKind::Folder,
                            ErrorCategory::ResourceLimit,
                            parent.clone(),
                        );
                        continue;
                    }
                    let opened = directory.open_child_directory(&entry).and_then(|child| {
                        let prepared = self.prepare_database_folder_child(
                            root,
                            &child_components,
                            display_name.clone(),
                            entry.identity,
                        )?;
                        Ok((child, prepared))
                    });
                    let (child, prepared) = match opened {
                        Ok(opened) => opened,
                        Err(error) => {
                            if let Some(category) = listing_child_outcome(error)? {
                                walk.unread(
                                    child_components,
                                    display_name,
                                    DatabaseUnreadKind::Folder,
                                    category,
                                    parent.clone(),
                                );
                            }
                            continue;
                        }
                    };
                    let handle = DatabaseFolderHandle::new(prepared.id());
                    walk.prepared.push(prepared);
                    walk.folders.push(DatabaseFolderDescriptor {
                        handle: handle.clone(),
                        name: display_name,
                        parent: parent.clone(),
                    });
                    self.walk_database_directory(
                        root,
                        snapshot,
                        &child,
                        child_components,
                        Some(handle),
                        depth + 1,
                        cancellation,
                        walk,
                    )?;
                    // The folder is part of the tree only if it is still the object enumerated.
                    directory.confirm_entry(&entry)?;
                }
                DirectoryEntryKind::RegularFile if is_database_leaf(&leaf) => {
                    crate::infra::fs::check_directory_listing_bound(
                        walk.count,
                        crate::infra::fs::MAX_DIRECTORY_LISTING_ENTRIES,
                    )?;
                    walk.count += 1;
                    let normalized = nfc_leaf_name(&leaf);
                    if database_names
                        .get(&normalized)
                        .is_some_and(|name| name != &leaf)
                    {
                        return Err(Error::Conflict(
                            crate::error::DATABASE_FILENAME_TAKEN.into(),
                        ));
                    }
                    database_names.insert(normalized, leaf.clone());
                    let result = self
                        .prepare_nested_database_listing_child(
                            root,
                            &child_components,
                            display_name.clone(),
                            entry.identity,
                            true,
                        )
                        .and_then(|prepared| {
                            // Probe read access without opening a Unix leaf held by SQLite.
                            let probed = probe_regular_file_at(&directory.directory, &leaf)?;
                            refuse_unobserved(
                                VerifiedIdentity::from_pair(probed.identity),
                                entry.identity,
                            )?;
                            Ok(prepared)
                        });
                    match result {
                        Ok(prepared) => {
                            let id = prepared.id();
                            walk.prepared.push(prepared);
                            walk.entries.push(DatabaseDescriptor {
                                handle: DatabaseHandle::new(id),
                                filename: display_name,
                                availability: PathAvailability::Available,
                                parent: parent.clone(),
                            });
                        }
                        Err(error) => {
                            if let Some(category) = listing_child_outcome(error)? {
                                walk.unread(
                                    child_components,
                                    display_name,
                                    DatabaseUnreadKind::Database,
                                    category,
                                    parent.clone(),
                                );
                            }
                        }
                    }
                }
                _ => {}
            }
        }
        Ok(())
    }

    /// Prepares the registry entry of one folder below the Databases root, reusing the existing
    /// entry when the same object is already recorded at the same path.
    fn prepare_database_folder_child(
        &self,
        root: &DatabaseRootHandle,
        components: &[OsString],
        display_name: String,
        observed: (u64, u64),
    ) -> Result<PreparedEntry, Error> {
        validate_components(components)?;
        let root_entry = self
            .persistent
            .get(&root.path_ref().id)
            .ok_or_else(|| Error::InvalidInput("database root is not persistent".into()))?;
        // Older roots were promoted without the download operation and carry no purpose; the
        // capability itself decides, as it does for PGN workspace roots.
        if !root_entry.stored.target_is_dir
            || !root_entry
                .stored
                .operations
                .contains(&PathOperation::DatabaseRead)
        {
            return Err(Error::InvalidInput("invalid database root".into()));
        }
        let path = components
            .iter()
            .fold(root_entry.stored.path.to_path()?, |path, leaf| {
                path.join(leaf)
            });
        let identity = Identity {
            a: observed.0,
            b: observed.1,
        };
        if let Some(entry) = self.persistent.values().find(|entry| {
            entry.stored.purpose == Some(EntryPurpose::DatabaseFolder)
                && entry.stored.target_is_dir
                && entry.stored.identity == identity
                && entry.stored.path.to_path().ok().as_ref() == Some(&path)
        }) {
            let mut stored = entry.stored.clone();
            stored.operations = canonical_operations(EntryPurpose::DatabaseFolder);
            stored.display_name = display_name;
            return Ok(PreparedEntry {
                stored,
                reused: true,
            });
        }
        Ok(PreparedEntry {
            stored: StoredEntry {
                id: PathRef::fresh(),
                display_name,
                class: PathClass::PersistentCustomRoot,
                purpose: Some(EntryPurpose::DatabaseFolder),
                operations: canonical_operations(EntryPurpose::DatabaseFolder),
                path: NativePath::from_path(&path),
                identity,
                parent_identity: None,
                target_is_dir: true,
                practice_key: None,
                creation: None,
            },
            reused: false,
        })
    }
}

/// A directory of the active Databases tree, opened through its capability: the root itself or
/// one of its folders.
pub(crate) struct DatabaseTreeDirectory {
    pub(crate) directory: fs::File,
    pub(crate) path: PathBuf,
    pub(crate) identity: (u64, u64),
    /// Folders between the root and this directory; 0 for the root.
    pub(crate) depth: usize,
}

impl PathAuthority {
    fn active_database_tree_root(&mut self) -> Result<(DatabaseRootHandle, PathBuf), Error> {
        let root = self
            .active_database_root()?
            .ok_or_else(|| Error::InvalidInput("no Databases folder is active".into()))?;
        let path = self.database_root_path(&root)?;
        Ok((root, path))
    }

    /// The recorded location of a folder of the active Databases tree. A handle of another
    /// purpose, or of a folder outside the active root, is refused: the root itself is never a
    /// folder.
    pub(crate) fn database_folder_location(
        &mut self,
        folder: &DatabaseFolderHandle,
    ) -> Result<(PathBuf, (u64, u64)), Error> {
        let (_, root_path) = self.active_database_tree_root()?;
        self.renew_entry(folder.path_ref());
        let entry = self
            .persistent
            .get(&folder.path_ref().id)
            .filter(|entry| {
                entry.stored.purpose == Some(EntryPurpose::DatabaseFolder)
                    && entry.stored.target_is_dir
            })
            .ok_or_else(|| Error::InvalidInput("unknown or unauthorized database folder".into()))?;
        let path = entry.stored.path.to_path()?;
        if path == root_path || !path.starts_with(&root_path) {
            return Err(Error::InvalidInput(
                "database folder is outside the active Databases folder".into(),
            ));
        }
        Ok((path, (entry.stored.identity.a, entry.stored.identity.b)))
    }

    /// Opens the root (`None`) or a folder of the active Databases tree for `operation`.
    pub(crate) fn database_tree_directory(
        &mut self,
        folder: Option<&DatabaseFolderHandle>,
        operation: PathOperation,
    ) -> Result<DatabaseTreeDirectory, Error> {
        let (root, root_path) = self.active_database_tree_root()?;
        let (id, path) = match folder {
            None => (root.path_ref().clone(), root_path.clone()),
            Some(folder) => {
                let (path, _) = self.database_folder_location(folder)?;
                (folder.path_ref().clone(), path)
            }
        };
        let directory = self.capability_directory(&id, operation)?.directory;
        let identity = opened_file_identity(&directory)?;
        let depth = path
            .strip_prefix(&root_path)
            .map(|relative| relative.components().count())
            .unwrap_or(0);
        Ok(DatabaseTreeDirectory {
            directory,
            path,
            identity,
            depth,
        })
    }

    /// Forgets a deleted folder (and anything still recorded below it).
    pub(crate) fn remove_database_folder_entry(
        &mut self,
        folder: &DatabaseFolderHandle,
    ) -> Result<(), Error> {
        let mut dropped_engine_executables = Vec::new();
        require_durable(
            self.remove_workspace_entry(
                &FileWorkspaceHandle::new(folder.path_ref().clone()),
                WorkspaceRemovalStatus::Complete,
                &mut dropped_engine_executables,
            )?
            .0,
        )
    }

    /// Creates the folder `leaf` in `parent` and registers it. A failed registration removes the
    /// folder again; durability uncertainty after the registration is reported, not undone.
    pub(crate) fn create_database_tree_folder(
        &mut self,
        parent: &DatabaseTreeDirectory,
        leaf: &OsStr,
    ) -> Result<DatabaseFolderHandle, Error> {
        let outcome = crate::infra::fs::create_workspace_directory_at(&parent.directory, leaf)?;
        let uncertainty = crate::infra::fs::map_atomic_file_outcome(
            outcome,
            crate::error::DurabilityStage::WorkspaceDirectoryCreation,
            |error| log::warn!("database folder creation parent sync failed: {error}"),
        );
        let (identity, _) = crate::infra::fs::entry_observation_at(&parent.directory, leaf, true)?;
        let handle = match self.register_database_folder(
            &parent.path.join(leaf),
            leaf.to_string_lossy().into_owned(),
            identity,
        ) {
            Ok(handle) => handle,
            Err(error @ Error::CommittedDurabilityUncertain(_)) => return Err(error),
            Err(error) => {
                let cleanup =
                    crate::infra::fs::remove_empty_directory_at(&parent.directory, leaf, identity);
                return Err(Error::with_cleanup(error, cleanup));
            }
        };
        if let Some(stage) = uncertainty {
            return Err(Error::CommittedDurabilityUncertain(stage));
        }
        Ok(handle)
    }

    /// The default folder directly below the active Databases root, created when it is missing.
    /// Opened without following links: a link, a junction or a file of that name fails closed,
    /// and so does a case or Unicode variant of the name on a filesystem that tells them apart
    /// (on one that does not, the variant opens as the folder itself and is reused). Never falls
    /// back to the root.
    pub(crate) fn default_database_folder(
        &mut self,
        folder: DefaultDatabaseFolder,
    ) -> Result<DatabaseFolderHandle, Error> {
        let root = self.database_tree_directory(None, PathOperation::DatabaseCreate)?;
        match find_named_directory_at(&root.directory, folder.name(), &CancellationToken::new())? {
            NamedDirectory::Existing { spelling, identity } => self.register_database_folder(
                &root.path.join(&spelling),
                spelling.to_string_lossy().into_owned(),
                identity,
            ),
            NamedDirectory::Missing => {
                self.create_database_tree_folder(&root, OsStr::new(folder.name()))
            }
        }
    }

    /// Whether a database named like `leaf` sits in a folder below the download `destination`.
    pub(crate) fn database_leaf_in_download_folders(
        &mut self,
        destination: &PathRef,
        leaf: &OsStr,
        cancellation: &CancellationToken,
    ) -> Result<bool, Error> {
        let directory = self
            .capability_directory(destination, PathOperation::DownloadFile)?
            .directory;
        database_leaf_in_subfolders(&directory, leaf, cancellation)
    }

    /// The folder of `root` a new database goes into, `None` for the root itself.
    pub(crate) fn database_create_folder(
        &mut self,
        root: &DatabaseRootHandle,
        target: &DatabaseCreateTarget,
    ) -> Result<Option<DatabaseFolderHandle>, Error> {
        Ok(match target {
            DatabaseCreateTarget::Root => None,
            DatabaseCreateTarget::Folder { folder } => Some(folder.clone()),
            DatabaseCreateTarget::Default { folder } => {
                // Default folders are made only in the active tree, which `root` must be.
                if self.active_database_root()?.as_ref() != Some(root) {
                    return Err(Error::InvalidInput(
                        "database root is not the active Databases folder".into(),
                    ));
                }
                Some(self.default_database_folder(*folder)?)
            }
        })
    }

    /// Registers a folder just created at `path` (inside the active Databases tree).
    pub(crate) fn register_database_folder(
        &mut self,
        path: &Path,
        name: String,
        observed: (u64, u64),
    ) -> Result<DatabaseFolderHandle, Error> {
        let (root, root_path) = self.active_database_tree_root()?;
        let components: Vec<OsString> = path
            .strip_prefix(&root_path)
            .map_err(|_| {
                Error::InvalidInput("database folder is outside the Databases folder".into())
            })?
            .components()
            .map(|component| component.as_os_str().to_os_string())
            .collect();
        self.renew_entries(|stored| stored == path);
        let prepared = self.prepare_database_folder_child(&root, &components, name, observed)?;
        let commit = self.publish_prepared_entry(prepared)?;
        require_durable(commit.durability)?;
        Ok(DatabaseFolderHandle::new(commit.id))
    }
}

/// Whether a database named like `leaf` (NFC-equivalent) exists in any folder below `root`, the
/// root itself excluded. Leaf names stay unique across the tree for everything the app creates,
/// because opponent links, account lookups and Coach sources find a database by its leaf name. A
/// folder that cannot be read fails the check rather than hiding a duplicate.
pub(super) fn database_leaf_in_subfolders(
    root: &fs::File,
    leaf: &OsStr,
    cancellation: &CancellationToken,
) -> Result<bool, Error> {
    fn visit(
        directory: &fs::File,
        leaf: &OsStr,
        depth: usize,
        cancellation: &CancellationToken,
    ) -> Result<bool, Error> {
        if depth >= MAX_DATABASE_TREE_DEPTH {
            return Err(Error::ResourceLimit(format!(
                "database folders exceed {MAX_DATABASE_TREE_DEPTH} levels"
            )));
        }
        let entries = read_directory_entries_at(directory, cancellation, None, &mut |name| {
            !is_hidden_leaf(name)
        })?;
        for entry in entries {
            if cancellation.is_cancelled() {
                return Err(Error::Cancellation);
            }
            if entry.kind != DirectoryEntryKind::Directory {
                continue;
            }
            let child = match open_directory_at(directory, &entry.name, false) {
                Ok(child) => child,
                Err(error) if error.is_missing_entry() => continue,
                // A junction or link is not part of the tree.
                Err(error) if matches!(error.unlabelled(), Error::InvalidInput(_)) => continue,
                Err(error) => return Err(error),
            };
            if !equivalent_sibling_leaves(&child, leaf, cancellation)?.is_empty()
                || visit(&child, leaf, depth + 1, cancellation)?
            {
                return Ok(true);
            }
        }
        Ok(false)
    }
    visit(root, leaf, 0, cancellation)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    struct Tree {
        _tmp: TempDir,
        root_path: PathBuf,
        authority: PathAuthority,
        root: DatabaseRootHandle,
    }

    fn tree() -> Tree {
        let tmp = TempDir::new().unwrap();
        let root_path = tmp.path().join("Databases");
        fs::create_dir_all(&root_path).unwrap();
        let mut authority = PathAuthority::open(tmp.path().join("registry.json"), vec![]).unwrap();
        let root = authority
            .get_or_create_database_root(&root_path, "Databases", None)
            .unwrap();
        authority.set_active_database_root(&root).unwrap();
        Tree {
            _tmp: tmp,
            root_path,
            authority,
            root,
        }
    }

    fn list(tree: &mut Tree) -> DatabaseListing {
        tree.authority
            .list_database_children_cancellable(&tree.root, &CancellationToken::new())
            .unwrap()
    }

    fn folder_names(
        listing: &DatabaseListing,
        parent: Option<&DatabaseFolderHandle>,
    ) -> Vec<String> {
        let mut names: Vec<_> = listing
            .folders
            .iter()
            .filter(|folder| folder.parent.as_ref() == parent)
            .map(|folder| folder.name.clone())
            .collect();
        names.sort();
        names
    }

    fn folder<'a>(listing: &'a DatabaseListing, name: &str) -> &'a DatabaseFolderDescriptor {
        listing
            .folders
            .iter()
            .find(|folder| folder.name == name)
            .unwrap_or_else(|| panic!("folder {name} is listed"))
    }

    fn database<'a>(listing: &'a DatabaseListing, name: &str) -> &'a DatabaseDescriptor {
        listing
            .entries
            .iter()
            .find(|entry| entry.filename == name)
            .unwrap_or_else(|| panic!("database {name} is listed"))
    }

    #[test]
    fn nested_folders_list_with_parents_and_keep_their_handles() {
        let mut tree = tree();
        let root = tree.root_path.clone();
        fs::create_dir_all(root.join("Online games/2025")).unwrap();
        fs::create_dir_all(root.join("Empty")).unwrap();
        fs::create_dir_all(root.join(".hidden")).unwrap();
        for path in [
            "top.db3",
            "Online games/alice_lichess.db3",
            "Online games/2025/archive.db3",
            ".hidden/secret.db3",
            "Online games/notes.txt",
        ] {
            fs::write(root.join(path), b"").unwrap();
        }
        let first = list(&mut tree);
        assert_eq!(folder_names(&first, None), ["Empty", "Online games"]);
        let online = folder(&first, "Online games").handle.clone();
        assert_eq!(folder_names(&first, Some(&online)), ["2025"]);
        let year = folder(&first, "2025").handle.clone();
        assert_eq!(database(&first, "top.db3").parent, None);
        assert_eq!(
            database(&first, "alice_lichess.db3").parent,
            Some(online.clone())
        );
        assert_eq!(database(&first, "archive.db3").parent, Some(year));
        assert_eq!(
            first.entries.len(),
            3,
            "hidden folders and other files are not listed"
        );
        assert!(first.unread.is_empty());

        // A second listing reuses every handle, nested ones included.
        let second = list(&mut tree);
        for name in ["top.db3", "alice_lichess.db3", "archive.db3"] {
            assert_eq!(
                database(&first, name).handle,
                database(&second, name).handle
            );
        }
        assert_eq!(folder(&second, "Online games").handle, online);
        // A nested handle resolves to its file.
        let target = tree
            .authority
            .database_file_target(
                &database(&second, "archive.db3").handle,
                PathOperation::DatabaseRead,
            )
            .unwrap();
        // Canonical on both sides: Windows resolves to a verbatim path, the temp root may be 8.3.
        assert_eq!(
            fs::canonicalize(target.path()).unwrap(),
            fs::canonicalize(root.join("Online games/2025/archive.db3")).unwrap()
        );
    }

    #[test]
    fn equivalent_names_conflict_only_within_one_folder() {
        let mut tree = tree();
        let root = tree.root_path.clone();
        fs::create_dir_all(root.join("A")).unwrap();
        fs::create_dir_all(root.join("B")).unwrap();
        fs::write(root.join("A/caf\u{e9}.db3"), b"").unwrap();
        fs::write(root.join("B/cafe\u{301}.db3"), b"").unwrap();
        let listing = list(&mut tree);
        assert_eq!(listing.entries.len(), 2);
    }

    #[test]
    fn a_folder_beyond_the_depth_bound_is_unread_and_listed_as_incomplete() {
        let mut tree = tree();
        let mut deep = tree.root_path.clone();
        for level in 0..MAX_DATABASE_TREE_DEPTH {
            deep.push(format!("l{level}"));
        }
        fs::create_dir_all(&deep).unwrap();
        fs::write(deep.join("deep.db3"), b"").unwrap();
        let listing = list(&mut tree);
        assert!(listing.entries.is_empty());
        assert_eq!(listing.unread.len(), 1);
        let unread = &listing.unread[0];
        assert_eq!(unread.kind, DatabaseUnreadKind::Folder);
        assert_eq!(unread.category, ErrorCategory::ResourceLimit);
        assert_eq!(unread.filename, format!("l{}", MAX_DATABASE_TREE_DEPTH - 1));
        assert!(unread.parent.is_some());
    }

    #[test]
    fn listing_json_carries_no_native_path() {
        let mut tree = tree();
        let root = tree.root_path.clone();
        fs::create_dir_all(root.join("Folder")).unwrap();
        fs::write(root.join("Folder/inside.db3"), b"").unwrap();
        let listing = list(&mut tree);
        let json = serde_json::to_string(&listing).unwrap();
        let sentinel = tree.root_path.to_string_lossy().into_owned();
        assert!(
            !json.contains(&sentinel),
            "listing leaked {sentinel}: {json}"
        );
        assert!(!json.contains("Databases/Folder"));
    }

    #[test]
    fn creating_a_database_whose_name_exists_in_a_folder_is_refused() {
        let mut tree = tree();
        let root = tree.root_path.clone();
        fs::create_dir_all(root.join("Opponents")).unwrap();
        fs::write(root.join("Opponents/games.db3"), b"").unwrap();
        let refused = tree
            .authority
            .create_database_child(&tree.root, None, OsStr::new("games.db3"))
            .unwrap_err();
        assert!(
            matches!(refused, Error::Conflict(message) if message == "database filename already exists")
        );
        assert!(!root.join("games.db3").exists());
        tree.authority
            .create_database_child(&tree.root, None, OsStr::new("other.db3"))
            .unwrap();
    }

    fn create_in(
        tree: &mut Tree,
        target: DatabaseCreateTarget,
        name: &str,
    ) -> Result<DatabaseHandle, Error> {
        let folder = tree.authority.database_create_folder(&tree.root, &target)?;
        tree.authority
            .create_database_child(&tree.root, folder.as_ref(), OsStr::new(name))
    }

    #[test]
    fn default_folders_are_created_once_and_hold_the_new_database() {
        let mut tree = tree();
        let opponents = DatabaseCreateTarget::Default {
            folder: DefaultDatabaseFolder::Opponents,
        };
        let first = create_in(&mut tree, opponents.clone(), "alice.db3").unwrap();
        let second = create_in(&mut tree, opponents, "bob.db3").unwrap();
        let online = DatabaseCreateTarget::Default {
            folder: DefaultDatabaseFolder::OnlineGames,
        };
        create_in(&mut tree, online, "me_lichess.db3").unwrap();
        let root = tree.root_path.clone();
        assert!(root.join("Opponents/alice.db3").is_file());
        assert!(root.join("Opponents/bob.db3").is_file());
        assert!(root.join("Online games/me_lichess.db3").is_file());

        let listing = list(&mut tree);
        assert_eq!(folder_names(&listing, None), ["Online games", "Opponents"]);
        let opponents = folder(&listing, "Opponents").handle.clone();
        assert_eq!(database(&listing, "alice.db3").handle, first);
        assert_eq!(database(&listing, "bob.db3").handle, second);
        assert_eq!(
            database(&listing, "bob.db3").parent,
            Some(opponents.clone())
        );
        // The folder the creates registered is the one the listing finds.
        assert_eq!(
            tree.authority
                .default_database_folder(DefaultDatabaseFolder::Opponents)
                .unwrap(),
            opponents
        );
    }

    #[test]
    fn a_renamed_default_folder_is_made_again_and_names_stay_unique_across_folders() {
        let mut tree = tree();
        let opponents = DatabaseCreateTarget::Default {
            folder: DefaultDatabaseFolder::Opponents,
        };
        create_in(&mut tree, opponents.clone(), "alice.db3").unwrap();
        let root = tree.root_path.clone();
        fs::rename(root.join("Opponents"), root.join("Club")).unwrap();
        create_in(&mut tree, opponents.clone(), "bob.db3").unwrap();
        assert!(root.join("Opponents/bob.db3").is_file());
        assert!(root.join("Club/alice.db3").is_file());

        // A leaf that exists anywhere in the tree is refused, in a folder and at the top.
        for target in [opponents, DatabaseCreateTarget::Root] {
            let refused = create_in(&mut tree, target, "alice.db3").unwrap_err();
            assert!(
                matches!(refused, Error::Conflict(message) if message == "database filename already exists")
            );
        }
        let listing = list(&mut tree);
        let club = folder(&listing, "Club").handle.clone();
        let refused = create_in(
            &mut tree,
            DatabaseCreateTarget::Folder {
                folder: club.clone(),
            },
            "bob.db3",
        )
        .unwrap_err();
        assert!(matches!(refused, Error::Conflict(_)));
        create_in(
            &mut tree,
            DatabaseCreateTarget::Folder { folder: club },
            "carol.db3",
        )
        .unwrap();
        assert!(root.join("Club/carol.db3").is_file());
    }

    #[test]
    fn a_default_folder_name_taken_by_a_file_or_a_case_variant_fails_closed() {
        let mut tree = tree();
        let root = tree.root_path.clone();
        fs::write(root.join("Opponents"), b"").unwrap();
        let target = DatabaseCreateTarget::Default {
            folder: DefaultDatabaseFolder::Opponents,
        };
        assert!(create_in(&mut tree, target.clone(), "alice.db3").is_err());
        assert!(
            !root.join("alice.db3").exists(),
            "never falls back to the root"
        );
        fs::remove_file(root.join("Opponents")).unwrap();

        fs::create_dir(root.join("opponents")).unwrap();
        let outcome = create_in(&mut tree, target, "alice.db3");
        if root.join("Opponents").exists() && fs::read_dir(&root).unwrap().count() == 1 {
            // Case-insensitive: the variant is the same folder and is reused.
            outcome.unwrap();
            assert!(root.join("opponents/alice.db3").is_file());
        } else {
            assert!(matches!(outcome, Err(Error::Conflict(_))));
            assert!(!root.join("Opponents").exists());
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_symlinked_default_folder_fails_closed() {
        let mut tree = tree();
        let outside = TempDir::new().unwrap();
        std::os::unix::fs::symlink(outside.path(), tree.root_path.join("Online games")).unwrap();
        let target = DatabaseCreateTarget::Default {
            folder: DefaultDatabaseFolder::OnlineGames,
        };
        assert!(create_in(&mut tree, target, "me_lichess.db3").is_err());
        assert_eq!(fs::read_dir(outside.path()).unwrap().count(), 0);
        assert!(!tree.root_path.join("me_lichess.db3").exists());
    }

    #[test]
    fn a_default_folder_is_made_only_in_the_active_root() {
        let mut tree = tree();
        let other_path = tree.root_path.parent().unwrap().join("Other");
        fs::create_dir(&other_path).unwrap();
        let other = tree
            .authority
            .get_or_create_database_root(&other_path, "Other", None)
            .unwrap();
        let target = DatabaseCreateTarget::Default {
            folder: DefaultDatabaseFolder::Opponents,
        };
        assert!(tree
            .authority
            .database_create_folder(&other, &target)
            .is_err());
        assert!(!tree.root_path.join("Opponents").exists());
    }

    #[cfg(unix)]
    #[test]
    fn an_unreadable_folder_keeps_the_databases_registered_below_it() {
        use std::os::unix::fs::PermissionsExt;
        let mut tree = tree();
        let root = tree.root_path.clone();
        fs::create_dir_all(root.join("Locked/Inner")).unwrap();
        fs::write(root.join("Locked/Inner/kept.db3"), b"").unwrap();
        let first = list(&mut tree);
        let kept = database(&first, "kept.db3").handle.clone();
        fs::set_permissions(root.join("Locked"), fs::Permissions::from_mode(0o000)).unwrap();
        let readable = fs::read_dir(root.join("Locked")).is_ok();
        let second = list(&mut tree);
        fs::set_permissions(root.join("Locked"), fs::Permissions::from_mode(0o755)).unwrap();
        if readable {
            return; // Running as a user that ignores permissions; nothing to prove.
        }
        assert!(second.entries.is_empty());
        assert!(
            second
                .unread
                .iter()
                .any(|unread| unread.kind == DatabaseUnreadKind::Folder
                    && unread.filename == "Locked")
        );
        let third = list(&mut tree);
        assert_eq!(
            database(&third, "kept.db3").handle,
            kept,
            "the handle survived the unread listing"
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_symlinked_folder_is_not_part_of_the_tree() {
        let mut tree = tree();
        let outside = TempDir::new().unwrap();
        fs::write(outside.path().join("outside.db3"), b"").unwrap();
        std::os::unix::fs::symlink(outside.path(), tree.root_path.join("Link")).unwrap();
        let listing = list(&mut tree);
        assert!(listing.entries.is_empty());
        assert!(listing.folders.is_empty());
    }
}
