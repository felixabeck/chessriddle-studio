//! Listing a PGN folder and counting the games of its files.
use super::*;

pub(super) const MAX_WORKSPACE_LISTING_DEPTH: usize = 64;

// A pre-existing synchronous helper is the blocking body and gets no pass-through
// wrapper, so the command holds the spawn. Same keep-name rule as puzzle.rs:
// `collect_tree_entries`, `create_workspace_directory_inner`, `trash_entry`,
// `restore_entry`.
/// Lists the workspace and drops the entries of the files it no longer finds. A rename or move
/// changes the disk first and its entry afterwards, and a listing between the two would drop that
/// entry, so the caller holds the workspace mutation lock for the whole walk.
pub(crate) fn collect_tree_entries(
    pgn_path_authority: &SharedPathAuthority,
    workspace: &FileWorkspaceHandle,
    _mutation: &std::sync::MutexGuard<'_, ()>,
    token: &CancellationToken,
) -> Result<(WorkspaceListing, Vec<FileWorkspaceHandle>), Error> {
    struct Staged {
        components: Vec<std::ffi::OsString>,
        name: String,
        identity: Option<(u64, u64)>,
        parent_identity: (u64, u64),
        last_modified: i64,
        body: StagedBody,
    }

    enum StagedBody {
        Directory(Vec<Staged>),
        File(WorkspaceMetadata, Option<ErrorCategory>),
        Unread(Option<WorkspaceEntryKind>, ErrorCategory),
    }

    fn confirm_staged(dir: &CapabilityDirectory, entry: &DirectoryEntry) -> Result<(), Error> {
        #[cfg(all(test, unix))]
        WORKSPACE_LISTING_PRE_CONFIRM_HOOK.with(|slot| {
            if let Some(hook) = slot.borrow_mut().as_mut() {
                hook(entry);
            }
        });
        dir.confirm_entry(entry)
    }

    fn walk(
        dir: &CapabilityDirectory,
        components: Vec<std::ffi::OsString>,
        depth: usize,
        token: &CancellationToken,
        staged_count: &mut usize,
    ) -> Result<Vec<Staged>, Error> {
        if depth > MAX_WORKSPACE_LISTING_DEPTH {
            return Err(Error::ResourceLimit(format!(
                "workspace listing exceeded {MAX_WORKSPACE_LISTING_DEPTH} levels"
            ))
            .with_root_failure(crate::error::RootFailure::TooLarge));
        }
        if token.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let parent_identity = dir.identity()?;
        let listing =
            dir.listing_entries(token, &mut |name| name != OsStr::new(TRASH_DIRECTORY))?;
        if token.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let mut entries: Vec<_> = listing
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
        entries
            .sort_by(|(left, _), (right, _)| left.as_encoded_bytes().cmp(right.as_encoded_bytes()));
        let mut staged = Vec::new();
        for (leaf, observation) in entries {
            if token.is_cancelled() {
                return Err(Error::Cancellation);
            }
            let display = leaf.to_string_lossy().into_owned();
            let mut child_components = components.clone();
            child_components.push(leaf.clone());
            let entry = match observation {
                Ok(entry) => entry,
                Err((kind, error)) => {
                    if let Some(category) =
                        crate::infra::path_authority::listing_child_outcome(error)?
                    {
                        let kind = match kind {
                            Some(DirectoryEntryKind::Directory) => {
                                Some(WorkspaceEntryKind::Directory)
                            }
                            Some(DirectoryEntryKind::RegularFile) => {
                                if !is_admitted_pgn_leaf(&leaf) {
                                    continue;
                                }
                                Some(WorkspaceEntryKind::File)
                            }
                            Some(DirectoryEntryKind::Other) => continue,
                            None => None,
                        };
                        check_directory_listing_bound(
                            *staged_count,
                            MAX_DIRECTORY_LISTING_ENTRIES,
                        )?;
                        *staged_count += 1;
                        staged.push(Staged {
                            components: child_components,
                            name: display.clone(),
                            identity: None,
                            parent_identity,
                            last_modified: 0,
                            body: StagedBody::Unread(kind, category),
                        });
                    }
                    continue;
                }
            };
            let is_directory = match entry.kind {
                DirectoryEntryKind::Directory => true,
                DirectoryEntryKind::RegularFile => false,
                DirectoryEntryKind::Other => continue,
            };
            if !is_directory && !is_admitted_pgn_leaf(&leaf) {
                continue;
            }
            if is_directory && depth + 1 > MAX_WORKSPACE_LISTING_DEPTH {
                return Err(Error::ResourceLimit(format!(
                    "workspace listing exceeded {MAX_WORKSPACE_LISTING_DEPTH} levels"
                ))
                .with_root_failure(crate::error::RootFailure::TooLarge));
            }
            check_directory_listing_bound(*staged_count, MAX_DIRECTORY_LISTING_ENTRIES)?;
            *staged_count += 1;
            let body = (|| {
                if is_directory {
                    let child = dir.open_child_directory(&entry)?;
                    let children = walk(
                        &child,
                        child_components.clone(),
                        depth + 1,
                        token,
                        staged_count,
                    )?;
                    if token.is_cancelled() {
                        return Err(Error::Cancellation);
                    }
                    confirm_staged(dir, &entry)?;
                    Ok(StagedBody::Directory(children))
                } else {
                    // A sidecar failure cannot hide a replacement of the PGN itself.
                    let metadata = metadata_from(dir, &entry);
                    if token.is_cancelled() {
                        return Err(Error::Cancellation);
                    }
                    confirm_staged(dir, &entry)?;
                    match metadata {
                        Ok(metadata) => Ok(StagedBody::File(metadata, None)),
                        Err(error)
                            if error.root_failure().is_none()
                                && (error.category() == ErrorCategory::Permission
                                    || matches!(error.unlabelled(), Error::InvalidInput(message) if message == "invalid PGN metadata")
                                    || matches!(error.unlabelled(), Error::ResourceLimit(message) if message == METADATA_LIMIT_MESSAGE)) =>
                        {
                            Ok(StagedBody::File(
                                WorkspaceMetadata::default(),
                                Some(error.category()),
                            ))
                        }
                        Err(error) => Err(error),
                    }
                }
            })();
            let body = match body {
                Ok(body) => body,
                Err(error) => match crate::infra::path_authority::listing_child_outcome(error)? {
                    None => continue,
                    Some(category) => StagedBody::Unread(
                        Some(if is_directory {
                            WorkspaceEntryKind::Directory
                        } else {
                            WorkspaceEntryKind::File
                        }),
                        category,
                    ),
                },
            };
            let name = if matches!(body, StagedBody::File(..)) {
                display.trim_end_matches(".pgn").to_string()
            } else {
                display
            };
            staged.push(Staged {
                components: child_components,
                name,
                identity: Some(entry.identity),
                parent_identity,
                last_modified: listed_mtime(&entry),
                body,
            });
        }
        Ok(staged)
    }

    struct Preparation {
        missing: Vec<FileWorkspaceHandle>,
        prepared: Vec<PreparedEntry>,
        unread: Vec<WorkspaceUnread>,
        retained_paths: Vec<(Vec<std::ffi::OsString>, bool)>,
    }

    impl Preparation {
        fn unread(
            &mut self,
            entry: &Staged,
            kind: Option<WorkspaceEntryKind>,
            category: ErrorCategory,
            parent: Option<FileWorkspaceHandle>,
        ) {
            // Unknown enumerated types retain descendants without guessing or publishing a handle.
            let recursive = kind != Some(WorkspaceEntryKind::File);
            self.retained_paths
                .push((entry.components.clone(), recursive));
            self.unread.push(WorkspaceUnread {
                name: entry.name.clone(),
                kind,
                category,
                parent,
            });
        }
    }

    fn prepare_staged(
        staged: Vec<Staged>,
        path_authority: &mut PathAuthority,
        workspace: &FileWorkspaceHandle,
        token: &CancellationToken,
        parent: Option<FileWorkspaceHandle>,
        preparation: &mut Preparation,
    ) -> Result<Vec<WorkspaceEntry>, Error> {
        let mut result = Vec::new();
        for entry in staged {
            if token.is_cancelled() {
                return Err(Error::Cancellation);
            }
            if let StagedBody::Unread(kind, category) = &entry.body {
                preparation.unread(&entry, kind.clone(), *category, parent.clone());
                continue;
            }
            #[cfg(test)]
            WORKSPACE_LISTING_PRE_REGISTER_HOOK.with(|slot| {
                if let Some(hook) = slot.borrow_mut().as_mut() {
                    hook();
                }
            });
            let is_dir = matches!(entry.body, StagedBody::Directory(_));
            let identity = entry
                .identity
                .ok_or_else(|| Error::InvalidInput("listing observation is missing".into()))?;
            let registration = match path_authority.prepare_workspace_listing_child(
                workspace,
                &entry.components,
                entry.name.clone(),
                IdentityBinding::from_pairs(identity, entry.parent_identity),
                is_dir,
                PathOperation::ReadPgn,
            ) {
                Ok(registration) => registration,
                Err(error) => {
                    if let Some(category) =
                        crate::infra::path_authority::listing_child_outcome(error)?
                    {
                        preparation.unread(
                            &entry,
                            Some(if is_dir {
                                WorkspaceEntryKind::Directory
                            } else {
                                WorkspaceEntryKind::File
                            }),
                            category,
                            parent.clone(),
                        );
                    }
                    continue;
                }
            };
            let handle = FileWorkspaceHandle::new(registration.id());
            preparation.prepared.push(registration);
            if !is_dir {
                preparation.missing.push(handle.clone());
            }
            let (metadata, read_error, nested) = match entry.body {
                StagedBody::Directory(children) => (
                    None,
                    None,
                    prepare_staged(
                        children,
                        path_authority,
                        workspace,
                        token,
                        Some(handle.clone()),
                        preparation,
                    )?,
                ),
                StagedBody::File(metadata, error) => (Some(metadata), error, Vec::new()),
                StagedBody::Unread(..) => continue,
            };
            result.push(WorkspaceEntry {
                handle,
                kind: if is_dir {
                    WorkspaceEntryKind::Directory
                } else {
                    WorkspaceEntryKind::File
                },
                name: entry.name,
                children: nested,
                metadata,
                read_error,
                game_count: None,
                last_modified: entry.last_modified,
            });
        }
        Ok(result)
    }

    let (root, snapshot) = pgn_path_authority.with_paths(
        &[Place::Stored(workspace.path_ref())],
        |path_authority| {
            let root = path_authority
                .capability_directory(workspace.path_ref(), PathOperation::ReadPgn)?;
            let snapshot = path_authority
                .workspace_listing_snapshot(workspace, OsStr::new(TRASH_DIRECTORY))?;
            Ok::<_, Error>((root, snapshot))
        },
    )??;
    let staged = walk(&root, Vec::new(), 0, token, &mut 0)?;
    let mut preparation = Preparation {
        missing: Vec::new(),
        prepared: Vec::new(),
        unread: Vec::new(),
        retained_paths: Vec::new(),
    };
    pgn_path_authority.with_paths(&[Place::Stored(workspace.path_ref())], |path_authority| {
        let entries = prepare_staged(
            staged,
            path_authority,
            workspace,
            token,
            None,
            &mut preparation,
        )?;
        let retained = snapshot.retained_ids(&preparation.retained_paths)?;
        path_authority.commit_directory_listing(
            snapshot,
            preparation.prepared,
            &retained,
            token,
        )?;
        Ok((
            WorkspaceListing {
                entries,
                unread: preparation.unread,
            },
            preparation.missing,
        ))
    })?
}

/// `collect_tree_entries` for a caller that needs the workspace mutation lock for nothing else.
pub(crate) fn lock_and_collect_tree_entries(
    pgn_path_authority: &SharedPathAuthority,
    workspace_mutation: &Mutex<()>,
    workspace: &FileWorkspaceHandle,
    token: &CancellationToken,
) -> Result<(WorkspaceListing, Vec<FileWorkspaceHandle>), Error> {
    let guard = lock_workspace(pgn_path_authority, workspace_mutation, &[workspace], token)?;
    collect_tree_entries(pgn_path_authority, workspace, &guard, token)
}

/// For tests in which nothing changes the workspace beside the listing.
#[cfg(test)]
pub(crate) fn collect_tree_for_test(
    pgn_path_authority: &SharedPathAuthority,
    workspace: &FileWorkspaceHandle,
    token: &CancellationToken,
) -> Result<(WorkspaceListing, Vec<FileWorkspaceHandle>), Error> {
    let mutation = Mutex::new(());
    let guard = mutation.lock().unwrap();
    collect_tree_entries(pgn_path_authority, workspace, &guard, token)
}

pub(crate) fn workspace_entry_mut<'a>(
    entries: &'a mut [WorkspaceEntry],
    handle: &FileWorkspaceHandle,
) -> Option<&'a mut WorkspaceEntry> {
    for entry in entries {
        if &entry.handle == handle {
            return Some(entry);
        }
        if let Some(found) = workspace_entry_mut(&mut entry.children, handle) {
            return Some(found);
        }
    }
    None
}

fn set_workspace_game_count(
    entries: &mut [WorkspaceEntry],
    handle: &FileWorkspaceHandle,
    game_count: i32,
) {
    if let Some(entry) = workspace_entry_mut(entries, handle) {
        entry.game_count = Some(game_count);
    }
}

fn set_workspace_read_error(
    entries: &mut [WorkspaceEntry],
    handle: &FileWorkspaceHandle,
    category: ErrorCategory,
) {
    if let Some(entry) = workspace_entry_mut(entries, handle) {
        entry.read_error = Some(category);
    }
}

pub(super) fn listing_count_error(error: Error) -> Result<ErrorCategory, Error> {
    if error.root_failure().is_none()
        && (matches!(
            error.category(),
            ErrorCategory::Permission | ErrorCategory::Parsing
        ) || matches!(error.unlabelled(), Error::Io(io) if io.kind() == std::io::ErrorKind::InvalidData)
            || matches!(error.unlabelled(), Error::ResourceLimit(message) if message == pgn::COUNT_LIMIT_MESSAGE))
    {
        Ok(error.category())
    } else {
        Err(error)
    }
}

pub(crate) async fn list_file_workspace_core(
    workspace: &FileWorkspaceHandle,
    authority_arc: &SharedPathAuthority,
    workspace_mutation: &Arc<Mutex<()>>,
    repository: &crate::pgn::PgnRepository,
    cancellation: &CancellationToken,
) -> Result<WorkspaceListing, Error> {
    let result = async {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let pgn_path_authority = authority_arc.clone();
        let workspace_for_tree = workspace.clone();
        let workspace_mutation = Arc::clone(workspace_mutation);
        let (mut listing, missing) = BLOCKING_GATEWAY
            .spawn_cancellable(cancellation.clone(), move |token| {
                if let Some(collections) = pgn_path_authority.collections()? {
                    collections.discover(&pgn_path_authority, &workspace_for_tree, token)
                } else {
                    lock_and_collect_tree_entries(
                        &pgn_path_authority,
                        &workspace_mutation,
                        &workspace_for_tree,
                        token,
                    )
                }
            })
            .await?;
        #[cfg(test)]
        ROOT_FAILURE_POST_WALK_HOOK.with(|slot| {
            if let Some(hook) = slot.borrow_mut().take() {
                hook();
            }
        });
        for handle in missing {
            if cancellation.is_cancelled() {
                return Err(Error::Cancellation);
            }
            let count = async {
                let resolved = {
                    authority_arc.with_paths(
                        &[Place::Stored(handle.path_ref())],
                        |authority| {
                            authority.resolve(handle.path_ref(), PathOperation::ReadPgn, &[])
                        },
                    )??
                };
                pgn::count_listed_pgn_games(resolved, cancellation, repository).await
            }
            .await;
            match count {
                Ok(game_count) => {
                    set_workspace_game_count(&mut listing.entries, &handle, game_count)
                }
                Err(error) => {
                    let category = listing_count_error(error)?;
                    set_workspace_read_error(&mut listing.entries, &handle, category);
                }
            }
        }
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        Ok(listing)
    }
    .await;
    match result {
        Ok(entries) => Ok(entries),
        Err(error) => {
            if cancellation.is_cancelled() {
                return Err(Error::Cancellation);
            }
            if matches!(error.unlabelled(), Error::Cancellation) || error.root_failure().is_some() {
                return Err(error);
            }
            let authority = authority_arc.clone();
            let root = workspace.path_ref().clone();
            BLOCKING_GATEWAY
                .spawn_cancellable(cancellation.clone(), move |token| {
                    Err(crate::infra::path_authority::probe_listing_root_failure(
                        &authority,
                        &root,
                        PathOperation::ReadPgn,
                        error,
                        token,
                    ))
                })
                .await
        }
    }
}

#[tauri::command]
#[specta::specta]
pub async fn list_file_workspace(
    workspace: FileWorkspaceHandle,
    ticket: Option<String>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<WorkspaceListing, Error> {
    let operation = crate::native_read_operation(ticket, &window, &state, "list_file_workspace")?;
    let cancellation = operation.token();
    let authority_arc = state.pgn_path_authority.clone();
    let workspace_mutation = Arc::clone(&state.workspace_mutation);
    let repository = state.pgn_repository.clone();
    crate::infra::operations::run_native_operation(operation, "list_file_workspace", async move {
        list_file_workspace_core(
            &workspace,
            &authority_arc,
            &workspace_mutation,
            &repository,
            &cancellation,
        )
        .await
    })
    .await
}
