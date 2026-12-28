//! Account collections: creating the file, preparing a download and its coverage cursor.
use super::*;
use crate::infra::path_authority::Place;

#[allow(clippy::too_many_arguments)]
pub(crate) async fn record_download_receipt(
    authority: &SharedPathAuthority,
    file: FileWorkspaceHandle,
    provider: &str,
    account: &str,
    since_ms: Option<i64>,
    coverage_holds: Option<Vec<crate::lichess::CoverageHold>>,
    coverage_floor_ms: Option<i64>,
    cancellation: CancellationToken,
) -> Option<Error> {
    async {
        if let Some(service) = authority.collections()? {
            let authority = authority.clone();
            let provider = provider.to_owned();
            let account = account.to_owned();
            crate::infra::blocking::BLOCKING_GATEWAY
                .spawn_cancellable(cancellation, move |token| {
                    service.record_download(
                        &authority,
                        file,
                        &provider,
                        &account,
                        since_ms,
                        coverage_holds.as_deref(),
                        coverage_floor_ms,
                        token,
                    )
                })
                .await?;
        }
        Ok::<_, Error>(())
    }
    .await
    .err()
}

/// The highest number an account file name carries before it takes the collection id suffix.
pub(super) const ACCOUNT_FILE_NAME_NUMBERED_MAX: u32 = 99;

/// Every candidate `account_file_name` produces: the plain name, `2..=99`, then the id suffix.
const ACCOUNT_FILE_NAME_ATTEMPTS: u32 = ACCOUNT_FILE_NAME_NUMBERED_MAX + 1;

/// The workspace name of a new account collection file for candidate `attempt` (1-based):
/// `GGalile0 (Chess.com)`, then `GGalile0 (Chess.com) 2` … `99` on collisions, and finally
/// the name suffixed with the collection id, e.g. `GGalile0 (Chess.com) <uuid>`.
pub(super) fn account_file_name(display: &str, provider: &str, attempt: u32, id: Uuid) -> String {
    let label = match provider {
        "chesscom" => "Chess.com",
        "lichess" => "Lichess",
        other => other,
    };
    match attempt {
        ..=1 => format!("{display} ({label})"),
        2..=ACCOUNT_FILE_NAME_NUMBERED_MAX => format!("{display} ({label}) {attempt}"),
        _ => format!("{display} ({label}) {id}"),
    }
}

/// The PGN folder new account collections are created in: the same name as the Databases folder
/// account databases go into on Windows.
pub(super) const ACCOUNT_COLLECTION_FOLDER: &str =
    crate::infra::path_authority::DefaultDatabaseFolder::OnlineGames.name();

#[derive(Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountCollectionPreparation {
    pub collection: Option<CollectionDescriptor>,
    pub migration_required: bool,
    pub destination: authority::PathRef,
    pub pending_batch: Option<FileWorkspaceHandle>,
}

#[tauri::command]
#[specta::specta]
pub async fn prepare_account_collection(
    workspace: FileWorkspaceHandle,
    account: AccountIdentity,
    legacy_database: Option<DatabaseHandle>,
    state: tauri::State<'_, AppState>,
) -> Result<Option<AccountCollectionPreparation>, Error> {
    if legacy_database.is_some() {
        state
            .folder_switch
            .wait_for_migration(
                crate::infra::path_authority::FolderSwitchKind::Database,
                None,
            )
            .await?;
    }
    let operation = state.operations.accept("prepare_account_collection")?;
    let cancellation = operation.token();
    let authority = state.pgn_path_authority.clone();
    let mutation = Arc::clone(&state.workspace_mutation);
    crate::infra::operations::run_native_operation(
        operation,
        "prepare_account_collection",
        async move {
            BLOCKING_GATEWAY
                .spawn_cancellable(cancellation, move |token| {
                    let Some(service) = authority.collections()? else {
                        return Ok(None);
                    };
                    // The renderer sends the username as the provider spells it; identity
                    // matching uses the lowercased form, the file name keeps this spelling.
                    let display_account = account.account.clone();
                    let account = account.validate()?;
                    let batches = service.root.ensure_child(OsStr::new("batches"))?;
                    let destination = authority.with_paths_unasked(|authority| {
                        authority.collection_batch_destination(&batches)
                    })??;
                    let find_existing = || {
                        let mut guard = service.lock(token)?;
                        let registry = CollectionService::state(&mut guard)?;
                        Ok::<_, Error>((
                            registry
                                .records
                                .iter()
                                .find(|record| record.account.as_ref() == Some(&account))
                                .cloned(),
                            registry
                                .creations
                                .iter()
                                .any(|intent| intent.account == account),
                        ))
                    };
                    let (mut existing, mut recovering) = find_existing()?;
                    // The Library folder was replaced and not listed since: its files may
                    // continue the account's collection.
                    if existing.as_ref().is_some_and(|record| {
                        record.workspace != workspace
                            && !workspace_resolves(&authority, &record.workspace)
                    }) {
                        service.discover(&authority, &workspace, token)?;
                        (existing, recovering) = find_existing()?;
                    }
                    let existing = existing.filter(|_| !recovering);
                    if let Some(record) = existing {
                        let pending_batch = service.pending_source(&authority, record.id, token)?;
                        return Ok(Some(AccountCollectionPreparation {
                            collection: Some(service.describe(&authority, &record, token)?),
                            migration_required: false,
                            destination,
                            pending_batch,
                        }));
                    }
                    if let Some(database) = legacy_database.as_ref().filter(|_| !recovering) {
                        let choices: Vec<_> = CollectionService::state(&mut *service.lock(token)?)?
                            .migrations
                            .iter()
                            .filter(|intent| intent.database == *database)
                            .map(|intent| (intent.choice.clone(), intent.account.clone()))
                            .collect();
                        // An unfinished link continues only from the revision it started with.
                        if choices
                            .iter()
                            .all(|(choice, _)| *choice == MigrationChoice::Decline)
                        {
                            service.mark_own_history(&authority, database, token)?;
                        }
                        if choices.iter().any(|(choice, linked)| {
                            *choice == MigrationChoice::Decline && linked.as_ref() == Some(&account)
                        }) {
                            return Ok(None);
                        }
                        return Ok(Some(AccountCollectionPreparation {
                            collection: None,
                            migration_required: true,
                            destination,
                            pending_batch: None,
                        }));
                    }
                    let mut guard = service.lock(token)?;
                    let mut registry = CollectionService::state(&mut guard)?.clone();
                    let creation = registry
                        .creations
                        .iter()
                        .find(|creation| creation.account == account)
                        .cloned()
                        .unwrap_or_else(|| {
                            let id = Uuid::new_v4();
                            CreationIntent {
                                id,
                                workspace: workspace.clone(),
                                name: account_file_name(&display_account, &account.provider, 1, id),
                                account: account.clone(),
                                identity: None,
                                folder: Some(ACCOUNT_COLLECTION_FOLDER.into()),
                            }
                        });
                    if !registry
                        .creations
                        .iter()
                        .any(|prior| prior.id == creation.id)
                    {
                        registry.creations.push(creation.clone());
                        service.save(&mut guard, registry)?;
                    }
                    drop(guard);
                    let mut creation = creation;
                    let recovered = service.recover_created_source(
                        &authority,
                        &creation.workspace,
                        creation.folder.as_deref(),
                        &creation.name,
                        creation.identity,
                    )?;
                    let file = if let Some(file) = recovered {
                        file
                    } else {
                        // The first attempt uses the stored name. After a collision, candidates
                        // restart from the plain name, so an intent stored under an older name
                        // still prefers the readable one.
                        let mut attempt = 0;
                        loop {
                            let workspace = creation.workspace.clone();
                            // Found again, or made again after the user removed it.
                            let parent = match creation.folder.as_deref() {
                                Some(folder) => {
                                    crate::file_workspace::ensure_workspace_folder_blocking(
                                        &workspace, folder, &authority, &mutation, token,
                                    )?
                                }
                                None => workspace.clone(),
                            };
                            let name = creation.name.clone();
                            let mut owner = |identity| {
                                creation.identity = Some(identity);
                                service.update_creation(&creation, token)
                            };
                            match crate::file_workspace::create_owned_workspace_file_blocking(
                                workspace,
                                parent,
                                name,
                                crate::file_workspace::WorkspaceMetadata {
                                    file_type: WorkspaceFileType::Game,
                                    tags: vec![],
                                },
                                crate::file_workspace::CreatedFileContent::Request(
                                    crate::file_workspace::WorkspaceFileContent::Text {
                                        pgn: String::new(),
                                    },
                                ),
                                &authority,
                                &mutation,
                                &service.pgn_repository,
                                token,
                                Some(&mut owner),
                            ) {
                                Ok(entry) => break entry.handle,
                                Err(Error::Conflict(message))
                                    if message == crate::error::WORKSPACE_FILE_NAME_TAKEN =>
                                {
                                    // Another file holds this name, possibly after the owner
                                    // recorded our unpublished temp file's identity. Persist the
                                    // next candidate without that identity before creating it, so
                                    // recovery never binds the intent to a foreign file.
                                    let next = loop {
                                        attempt += 1;
                                        if attempt > ACCOUNT_FILE_NAME_ATTEMPTS {
                                            return Err(Error::Conflict(message));
                                        }
                                        let candidate = account_file_name(
                                            &display_account,
                                            &account.provider,
                                            attempt,
                                            creation.id,
                                        );
                                        if candidate != creation.name {
                                            break candidate;
                                        }
                                    };
                                    creation.name = next;
                                    creation.identity = None;
                                    service.update_creation(&creation, token)?;
                                }
                                Err(error) => return Err(error),
                            }
                        }
                    };
                    service.discover(&authority, &creation.workspace, token)?;
                    let record = CollectionService::state(&mut *service.lock(token)?)?
                        .records
                        .iter()
                        .find(|record| {
                            record.id == creation.id
                                && record.file == file
                                && record.workspace == creation.workspace
                        })
                        .cloned()
                        .ok_or_else(|| {
                            Error::Conflict(
                                "account creation source could not be reconciled".into(),
                            )
                        })?;
                    let collection = service.describe(&authority, &record, token)?;
                    let pending_batch = service.pending_source(&authority, creation.id, token)?;
                    Ok(Some(AccountCollectionPreparation {
                        collection: Some(collection),
                        migration_required: false,
                        destination,
                        pending_batch,
                    }))
                })
                .await
        },
    )
    .await
}

/// True when `since` is unset, or `since` is at or behind the stored cursor (no gap).
pub(crate) fn coverage_cursor_advances_without_gap(
    since_ms: Option<i64>,
    stored_cursor_ms: Option<i64>,
) -> bool {
    since_ms.is_none()
        || stored_cursor_ms.is_some_and(|cursor| since_ms.is_some_and(|since| since <= cursor))
}

/// Computes coverage from every game in the export, including games a merge will deduplicate.
/// An unresolved hold pins the cursor; below that pin the coverage floor is not applied.
pub(crate) fn account_sync_cursor(
    provider: &str,
    since_ms: Option<i64>,
    newest_start_ms: Option<i64>,
    provider_ids: &HashSet<String>,
    holds: Option<&[crate::lichess::CoverageHold]>,
    coverage_floor_ms: Option<i64>,
) -> i64 {
    let since = since_ms.unwrap_or(0);
    let newest = newest_start_ms.unwrap_or(since).max(since);
    let floor = coverage_floor_ms.unwrap_or(i64::MIN);
    if provider != "lichess" {
        return newest.max(floor);
    }
    let Some(holds) = holds else {
        return since.max(floor);
    };
    match holds
        .iter()
        .filter(|hold| hold.ongoing || !provider_ids.contains(&hold.id))
        .map(|hold| hold.created_at_ms.saturating_sub(1).max(since))
        .min()
    {
        Some(hold_pin) => newest.min(hold_pin),
        None => newest.max(floor),
    }
}

impl CollectionService {
    /// Keeps an account database that is not linked to a file out of Library sync, also while the
    /// link question is open and no import has marked it yet. A failure is tried again at the next
    /// download and never stops this one or the question; only a cancellation is passed on.
    fn mark_own_history(
        &self,
        authority: &SharedPathAuthority,
        database: &DatabaseHandle,
        cancellation: &CancellationToken,
    ) -> Result<(), Error> {
        match super::super::online_history::mark_own_history_blocking(
            authority,
            &self.repository,
            &self.search_cache,
            database,
            cancellation,
        ) {
            Err(error) if !matches!(error.unlabelled(), Error::Cancellation) => {
                log::warn!(
                    "an account database could not be marked as downloaded games: {}",
                    error.diagnostic()
                );
                Ok(())
            }
            result => result,
        }
    }

    /// Returns the handles and relative locators of non-trashed account-linked collection files
    /// in `workspace`. Read-only; acquires only the collection registry lock.
    pub fn account_linked_files(
        &self,
        authority: &SharedPathAuthority,
        workspace: &FileWorkspaceHandle,
        cancellation: &CancellationToken,
    ) -> Result<(HashSet<FileWorkspaceHandle>, HashSet<Vec<OsString>>), Error> {
        self.wait_for_records(authority, workspace, cancellation)?;
        let mut guard = self.lock(cancellation)?;
        let registry = Self::state(&mut guard)?;
        let mut handles = HashSet::new();
        let mut locators = HashSet::new();
        for record in &registry.records {
            if record.account.is_none() {
                continue;
            }
            let own = record.workspace == *workspace;
            if own && record.is_trashed()
                || !own && workspace_resolves(authority, &record.workspace)
            {
                continue;
            }
            if let Ok(live_locator) = relative_locator(authority, workspace, &record.file) {
                if crate::file_workspace::is_trash_locator(&live_locator) {
                    continue;
                }
                handles.insert(record.file.clone());
                if !live_locator.is_empty() {
                    locators.insert(live_locator);
                }
            } else {
                if own {
                    handles.insert(record.file.clone());
                    if record.holds_place() {
                        locators.insert(record.locator.clone());
                    }
                }
                // Renamed outside Studio, or its folder was replaced, and not listed by the
                // collections yet: the file now carrying the record's key is the account file
                // (f-20261204-03, f-20261222-75).
                let successor = record.storage_key().and_then(|key| {
                    authority
                        .with_mut(|authority| authority.live_handle_for_practice_storage_key(key))
                        .ok()?
                        .ok()?
                });
                if let Some(file) = successor.map(FileWorkspaceHandle::new) {
                    if let Ok(locator) = relative_locator(authority, workspace, &file) {
                        if !crate::file_workspace::is_trash_locator(&locator) && !locator.is_empty()
                        {
                            locators.insert(locator);
                        }
                    }
                    handles.insert(file);
                }
            }
        }
        Ok((handles, locators))
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn record_download(
        &self,
        authority: &SharedPathAuthority,
        file: FileWorkspaceHandle,
        provider: &str,
        account: &str,
        since_ms: Option<i64>,
        coverage_holds: Option<&[crate::lichess::CoverageHold]>,
        coverage_floor_ms: Option<i64>,
        token: &CancellationToken,
    ) -> Result<(), Error> {
        #[cfg(test)]
        if let Some(error) = RECORD_DOWNLOAD_FAILURE.take(&(provider.into(), account.into())) {
            return Err(error);
        }
        let path = authority.with_paths(&[Place::Stored(file.path_ref())], |authority| {
            authority.workspace_entry_path(&file, PathOperation::ReadPgn)
        })??;
        if path.parent() != Some(self.root.path().join("batches").as_path()) {
            return Ok(());
        }
        let account = AccountIdentity {
            provider: provider.into(),
            account: account.into(),
        }
        .validate()?;
        let snapshot = authority.with_paths(&[Place::Stored(file.path_ref())], |authority| {
            authority
                .resolve(file.path_ref(), PathOperation::ReadPgn, &[])?
                .pgn_snapshot()
        })??;
        let revision = pgn::revision_string(&snapshot);
        let identity = snapshot.identity.pair();
        let leaf = path
            .file_name()
            .and_then(OsStr::to_str)
            .ok_or_else(|| {
                Error::InvalidInput("provider staging filename cannot be encoded".into())
            })?
            .to_owned();
        let mut bytes = snapshot.file.try_clone()?;
        let (_, ranges) = pgn::scan_current_blocking(snapshot, &self.pgn_repository, token)?;
        let mut newest_start_ms = None;
        let mut provider_ids = HashSet::new();
        for range in ranges.iter() {
            let (body, game) = identity_range(&mut bytes, *range, Some(&account), token)?;
            if let Some(id) = readable_provider_game_id(&body, &account)? {
                provider_ids.insert(id);
            }
            let Some(game) = game else { continue };
            if let Some((date, time)) = game.date.as_deref().zip(game.time.as_deref()) {
                let date = NaiveDate::parse_from_str(date, "%Y.%m.%d")
                    .map_err(|_| Error::Conflict("provider game has an invalid date".into()))?;
                let time = NaiveTime::parse_from_str(time, "%H:%M:%S")
                    .map_err(|_| Error::Conflict("provider game has an invalid time".into()))?;
                let start = date.and_time(time).and_utc().timestamp_millis();
                newest_start_ms =
                    Some(newest_start_ms.map_or(start, |prior: i64| prior.max(start)));
            } else {
                return Err(Error::Conflict(
                    "provider export has incomplete time coverage".into(),
                ));
            }
        }
        let through_ms = account_sync_cursor(
            &account.provider,
            since_ms,
            newest_start_ms,
            &provider_ids,
            coverage_holds,
            coverage_floor_ms,
        );
        let current = authority.with_paths(&[Place::Stored(file.path_ref())], |authority| {
            authority
                .resolve(file.path_ref(), PathOperation::ReadPgn, &[])?
                .pgn_snapshot()
        })??;
        if pgn::revision_string(&current) != revision {
            return Err(Error::StaleGame);
        }
        let mut guard = self.lock(token)?;
        let mut registry = Self::state(&mut guard)?.clone();
        let obsolete = registry
            .downloads
            .iter()
            .find(|receipt| receipt.account == account && receipt.leaf != leaf)
            .cloned();
        registry
            .downloads
            .retain(|receipt| receipt.account != account);
        registry.downloads.push(ProviderDownload {
            file,
            revision,
            leaf,
            identity,
            account,
            since_ms,
            through_ms,
            coverage_cursor_current: true,
            coverage_cursor_clocks: true,
        });
        // Retain one completed private download per account for idempotent receipt retries.
        // Startup removes abandoned files outside these bounded receipt and pending owners.
        self.save(&mut guard, registry)?;
        drop(guard);
        if let Some(obsolete) = obsolete {
            let batches = self.root.ensure_child(OsStr::new("batches"))?;
            match remove_entry_at(
                batches.descriptor(),
                OsStr::new(&obsolete.leaf),
                obsolete.identity,
                false,
            ) {
                Ok(()) => {}
                Err(error) if error.is_missing_entry() => {}
                Err(error) => return Err(error),
            }
        }
        Ok(())
    }

    pub(super) fn recover_created_file(
        &self,
        authority: &SharedPathAuthority,
        workspace_mutation: &Mutex<()>,
        workspace: &FileWorkspaceHandle,
        name: &str,
        expected: Option<(u64, u64)>,
        cancellation: &CancellationToken,
    ) -> Result<Option<FileWorkspaceHandle>, Error> {
        let file = self.recover_created_source(authority, workspace, None, name, expected)?;
        let Some(file) = file else {
            return Ok(None);
        };
        let _guard = crate::file_workspace::lock_workspace(
            authority,
            workspace_mutation,
            &[workspace, &file],
            cancellation,
        )?;
        let metadata = crate::file_workspace::create_missing_workspace_file_metadata(
            authority,
            workspace,
            &file,
            crate::file_workspace::WorkspaceMetadata {
                file_type: WorkspaceFileType::Game,
                tags: vec![],
            },
            cancellation,
        )?;
        if metadata.file_type != WorkspaceFileType::Game {
            return Err(Error::Conflict(
                "migration destination purpose changed".into(),
            ));
        }
        Ok(Some(file))
    }

    /// Replaces the persisted creation intent with the same id.
    fn update_creation(
        &self,
        creation: &CreationIntent,
        token: &CancellationToken,
    ) -> Result<(), Error> {
        let mut guard = self.lock(token)?;
        let mut registry = Self::state(&mut guard)?.clone();
        *registry
            .creations
            .iter_mut()
            .find(|prior| prior.id == creation.id)
            .ok_or(Error::StaleGame)? = creation.clone();
        self.save(&mut guard, registry)
    }

    /// The file a creation published before an interruption, looked up only where the intent
    /// put it: a missing folder or file is a creation still to do.
    fn recover_created_source(
        &self,
        authority: &SharedPathAuthority,
        workspace: &FileWorkspaceHandle,
        folder: Option<&str>,
        name: &str,
        expected: Option<(u64, u64)>,
    ) -> Result<Option<FileWorkspaceHandle>, Error> {
        let Some(expected) = expected else {
            return Ok(None);
        };
        let filename = crate::file_workspace::pgn_name(name)?;
        let target = authority
            .with_paths(&[Place::Stored(workspace.path_ref())], |authority| {
                authority.workspace_directory_target(workspace)
            })??;
        let locator: Vec<OsString> = folder
            .iter()
            .map(OsString::from)
            .chain(std::iter::once(OsString::from(&filename)))
            .collect();
        let folder = match folder {
            None => None,
            Some(folder) => match crate::infra::fs::open_directory_at(
                target.directory()?,
                OsStr::new(folder),
                false,
            ) {
                Ok(directory) => Some(directory),
                Err(error) if error.is_missing_entry() => return Ok(None),
                Err(error) => return Err(error),
            },
        };
        let (directory, parent_identity) = match &folder {
            Some(directory) => (directory, authority::opened_file_identity(directory)?),
            None => (target.directory()?, target.identity),
        };
        let identity = match entry_identity_at(directory, OsStr::new(&filename), false) {
            Ok(identity) => identity,
            Err(error) if error.is_missing_entry() => return Ok(None),
            Err(error) => return Err(error),
        };
        if identity != expected {
            return Err(Error::Conflict(
                "migration destination ownership cannot be confirmed".into(),
            ));
        }
        let file =
            authority.with_paths(&[Place::Stored(workspace.path_ref())], |authority| {
                authority.register_workspace_child_observed_with_parent(
                    workspace,
                    &locator,
                    name,
                    authority::IdentityBinding::from_pairs(identity, parent_identity),
                    false,
                    PathOperation::WritePgn,
                )
            })??;
        Ok(Some(file))
    }

    pub(super) fn fetch_cursor(record: &Record) -> Option<i64> {
        record.coverage_cursor_ms.filter(|_| {
            (record.coverage_cursor_current && record.coverage_cursor_clocks)
                || record
                    .account
                    .as_ref()
                    .is_none_or(|account| account.provider != "lichess")
        })
    }

    pub(crate) fn fetch_cursor_blocking(
        &self,
        collection: &str,
        cancellation: &CancellationToken,
    ) -> Result<Option<i64>, Error> {
        let collection = Uuid::parse_str(collection)
            .map_err(|_| Error::InvalidInput("invalid collection ID".into()))?;
        let record = self.record(collection, cancellation)?;
        Ok(Self::fetch_cursor(&record))
    }
}
