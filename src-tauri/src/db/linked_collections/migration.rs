//! Linking an independent database to a PGN file, and restoring its archive.
use super::*;
use crate::infra::path_authority::Place;

#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)]
pub async fn migrate_linked_collection(
    request_id: String,
    workspace: FileWorkspaceHandle,
    database: DatabaseHandle,
    source: Option<FileWorkspaceHandle>,
    choice: MigrationChoice,
    account: Option<AccountIdentity>,
    destination_name: String,
    state: tauri::State<'_, AppState>,
) -> Result<Option<CollectionDescriptor>, Error> {
    state
        .folder_switch
        .wait_for_migration(
            crate::infra::path_authority::FolderSwitchKind::Database,
            None,
        )
        .await?;
    let operation = state.operations.accept("migrate_linked_collection")?;
    let cancellation = operation.token();
    let authority = state.pgn_path_authority.clone();
    let mutation = Arc::clone(&state.workspace_mutation);
    crate::infra::operations::run_native_operation(
        operation,
        "migrate_linked_collection",
        async move {
            BLOCKING_GATEWAY
                .spawn_cancellable(cancellation, move |token| {
                    let service = authority.collections()?.ok_or_else(|| {
                        Error::Conflict("linked collections are unavailable".into())
                    })?;
                    let id = Uuid::parse_str(&request_id)
                        .map_err(|_| Error::InvalidInput("invalid migration identity".into()))?;
                    let migration_owner =
                        service.migration_locks.lease(database.path_ref().clone());
                    let _migration_owner = migration_owner.lock_cancellable(token)?;
                    let account = account.map(AccountIdentity::validate).transpose()?;
                    let existing = CollectionService::state(&mut *service.lock(token)?)?
                        .migrations
                        .iter()
                        .find(|intent| {
                            intent.id == id
                                || intent.database == database
                                    && intent.choice != MigrationChoice::Decline
                        })
                        .cloned();
                    if choice == MigrationChoice::Decline {
                        if let Some(mut prior) = existing.clone() {
                            if prior.workspace != workspace || prior.database != database {
                                return Err(Error::Conflict(
                                    "migration identity was already used for different inputs"
                                        .into(),
                                ));
                            }
                            if let Some(collection) = prior.collection {
                                return service
                                    .describe(
                                        &authority,
                                        &service.record(collection, token)?,
                                        token,
                                    )
                                    .map(Some);
                            }
                            prior.choice = MigrationChoice::Decline;
                            service.update_intent(prior, token)?;
                            return Ok(None);
                        }
                    }
                    let intent = if let Some(existing) = existing {
                        if existing.workspace != workspace
                            || existing.database != database
                            || existing.source != source
                            || existing.choice != choice
                            || existing.account != account
                            || existing.destination_name != destination_name
                        {
                            return Err(Error::Conflict(
                                "migration identity was already used for different inputs".into(),
                            ));
                        }
                        existing
                    } else {
                        let target =
                            resolve_database(&authority, &database, PathOperation::DatabaseRead)?;
                        let identity = service.repository.database_identity(&target)?;
                        let source_revision = source
                            .as_ref()
                            .map(|source| {
                                authority.with_paths(
                                    &[Place::Stored(source.path_ref())],
                                    |authority| {
                                        authority
                                            .resolve(
                                                source.path_ref(),
                                                PathOperation::ReadPgn,
                                                &[],
                                            )?
                                            .pgn_snapshot()
                                            .map(|snapshot| pgn::revision_string(&snapshot))
                                    },
                                )?
                            })
                            .transpose()?;
                        let intent = MigrationIntent {
                            id,
                            workspace,
                            database,
                            database_identity: target.identity(),
                            database_revision: identity.data_revision,
                            source,
                            source_revision,
                            choice,
                            account,
                            destination_name,
                            archive_identity: None,
                            archive_ready: false,
                            source_archive_identity: None,
                            export_identity: None,
                            destination: None,
                            destination_identity: None,
                            collection: None,
                            original_collection: None,
                        };
                        service.update_intent(intent.clone(), token)?;
                        intent
                    };
                    if intent.choice == MigrationChoice::Decline {
                        return Ok(None);
                    }
                    service
                        .migrate(&authority, &mutation, intent, token)
                        .map(Some)
                })
                .await
        },
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn restore_collection_archive(
    collection: String,
    destination: DatabaseHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), Error> {
    state
        .folder_switch
        .wait_for_migration(
            crate::infra::path_authority::FolderSwitchKind::Database,
            None,
        )
        .await?;
    let operation = state.operations.accept("restore_collection_archive")?;
    let cancellation = operation.token();
    let authority = state.pgn_path_authority.clone();
    crate::infra::operations::run_native_operation(
        operation,
        "restore_collection_archive",
        async move {
            BLOCKING_GATEWAY
                .spawn_cancellable(cancellation, move |token| {
                    let service = authority.collections()?.ok_or_else(|| {
                        Error::Conflict("linked collections are unavailable".into())
                    })?;
                    let id = Uuid::parse_str(&collection)
                        .map_err(|_| Error::InvalidInput("invalid collection identity".into()))?;
                    service.restore_archive(&authority, id, &destination, token)
                })
                .await
        },
    )
    .await
}

impl CollectionService {
    pub(super) fn update_intent(
        &self,
        intent: MigrationIntent,
        cancellation: &CancellationToken,
    ) -> Result<(), Error> {
        let mut guard = self.lock(cancellation)?;
        let mut candidate = Self::state(&mut guard)?.clone();
        if let Some(prior) = candidate
            .migrations
            .iter_mut()
            .find(|prior| prior.id == intent.id)
        {
            *prior = intent;
        } else {
            candidate.migrations.push(intent);
        }
        if candidate.migrations.len() > MAX_RECORDS {
            return Err(Error::ResourceLimit(
                "too many collection migrations".into(),
            ));
        }
        self.save(&mut guard, candidate)
    }

    fn export_database(
        &self,
        target: &DatabaseFileTarget,
        leaf: &str,
        cancellation: &CancellationToken,
        mut owner: impl FnMut((u64, u64)) -> Result<(), Error>,
    ) -> Result<(u64, u64), Error> {
        let mut db = self.repository.connection(target, Some(cancellation))?;
        let installed = atomic_create_at_identified(
            self.root.descriptor(),
            OsStr::new(leaf),
            NewEntryAccess::Private,
            |file| {
                db.transaction::<_, Error, _>(|db| {
                    super::super::export::stream_database_to_pgn(
                        db,
                        &mut *file,
                        true,
                        cancellation,
                        None,
                    )
                })?;
                owner(authority::opened_file_identity(file)?)
            },
        )?;
        require_durable(
            installed.outcome,
            crate::error::DurabilityStage::NativeExport,
        )?;
        Ok(installed.identity)
    }

    pub(super) fn migrate(
        &self,
        authority: &SharedPathAuthority,
        workspace_mutation: &Mutex<()>,
        intent: MigrationIntent,
        cancellation: &CancellationToken,
    ) -> Result<CollectionDescriptor, Error> {
        if let Some(collection) = intent.collection {
            return self.describe(
                authority,
                &self.record(collection, cancellation)?,
                cancellation,
            );
        }
        if matches!(intent.choice, MigrationChoice::Decline) {
            return Err(Error::Cancellation);
        }
        let source_target =
            authority.with_paths(&[Place::Stored(intent.database.path_ref())], |authority| {
                authority.database_file_target(&intent.database, PathOperation::DatabaseRead)
            })??;
        self.repository
            .with_write_lock_cancellable(&source_target, cancellation, || {
                let mut rebind = intent
                    .source
                    .as_ref()
                    .map(|source| pgn::PgnCapabilityRebind::new(authority.clone(), source));
                let owner = if let (Some(rebind), Some(source)) = (&mut rebind, &intent.source) {
                    rebind.capture_binding()?;
                    let snapshot = authority.with_paths(
                        &[Place::Stored(source.path_ref())],
                        |authority| {
                            authority
                                .resolve(source.path_ref(), PathOperation::ReadPgn, &[])?
                                .pgn_snapshot()
                        },
                    )??;
                    Some(rebind.edit_lock(&self.pgn_repository, snapshot.identity)?)
                } else {
                    None
                };
                // Migration runs on the blocking gateway. Use the same PGN owner and retain
                // cancellation while waiting, including when a source edit was already admitted.
                let _source_owner = if let Some(owner) = &owner {
                    #[cfg(test)]
                    let mut reported_wait = false;
                    Some(loop {
                        cancellation_check(cancellation)?;
                        if let Ok(guard) = owner.try_lock() {
                            break guard;
                        }
                        #[cfg(test)]
                        if !reported_wait {
                            self.pgn_repository.notify_edit_lock_wait()?;
                            reported_wait = true;
                        }
                        std::thread::sleep(MIGRATION_SOURCE_OWNER_RETRY);
                    })
                } else {
                    None
                };
                if let Some(rebind) = &rebind {
                    rebind.validate_binding()?;
                }
                self.migrate_owned(
                    authority,
                    workspace_mutation,
                    intent,
                    &source_target,
                    rebind.as_ref(),
                    cancellation,
                )
            })
    }

    fn migrate_owned(
        &self,
        authority: &SharedPathAuthority,
        workspace_mutation: &Mutex<()>,
        mut intent: MigrationIntent,
        source_target: &DatabaseFileTarget,
        source_binding: Option<&pgn::PgnCapabilityRebind>,
        cancellation: &CancellationToken,
    ) -> Result<CollectionDescriptor, Error> {
        #[cfg(test)]
        database_command_checkpoint("migration_snapshot", &intent.database);
        self.guard_database_target(
            &intent.database,
            PathOperation::DatabaseMutate,
            source_target.identity(),
        )?;
        if let Some(source) = &intent.source {
            let selected =
                authority.with_paths(&[Place::Stored(source.path_ref())], |authority| {
                    authority
                        .resolve(source.path_ref(), PathOperation::ReadPgn, &[])?
                        .pgn_snapshot()
                })??;
            let registry = Self::state(&mut *self.lock(cancellation)?)?.clone();
            let original_id = registry
                .source_binding(authority, source, selected.identity.pair())
                .map(|binding| binding.collection());
            let records = &registry.records;
            for record in records
                .iter()
                .filter(|record| Some(record.id) == original_id)
            {
                self.require_active(record.id, cancellation)?;
            }
            if intent.choice == MigrationChoice::Database
                && records.iter().any(|record| {
                    Some(record.id) == original_id
                        && (record.account.is_some() || record.pending.is_some())
                })
            {
                return Err(Error::Conflict("the selected original has an account association or unfinished batch that must be reconciled first".into()));
            }
            if records.iter().any(|record| {
                record.retired_database.is_some()
                    && (record.file == *source
                        || record.identity == selected.identity.pair()
                        || Self::snapshot(record, authority)
                            .is_ok_and(|current| current.identity == selected.identity))
            }) {
                return Err(Error::Conflict(
                    "selected source already has a completed database migration".into(),
                ));
            }
        }
        // A standalone writer that acquired the owner first belongs to the initial snapshot.
        if intent.archive_identity.is_none() {
            intent.database_revision = self
                .repository
                .database_identity(source_target)?
                .data_revision;
            self.update_intent(intent.clone(), cancellation)?;
        }
        if source_target.identity() != intent.database_identity
            || self
                .repository
                .database_identity(source_target)?
                .data_revision
                != intent.database_revision
        {
            return Err(Error::StaleGame);
        }
        if let Some(file) = &intent.source {
            let revision =
                authority.with_paths(&[Place::Stored(file.path_ref())], |authority| {
                    authority
                        .resolve(file.path_ref(), PathOperation::ReadPgn, &[])?
                        .pgn_snapshot()
                        .map(|snapshot| pgn::revision_string(&snapshot))
                })??;
            if intent.source_revision.as_ref() != Some(&revision) {
                return Err(Error::StaleGame);
            }
        }
        let archive_leaf = format!("{}-original.db3", intent.id);
        if entry_identity_at(self.root.descriptor(), OsStr::new(&archive_leaf), false)
            .is_err_and(|error| error.is_missing_entry())
        {
            let installed = atomic_create_at_identified(
                self.root.descriptor(),
                OsStr::new(&archive_leaf),
                NewEntryAccess::Private,
                |file| {
                    intent.archive_identity = Some(authority::opened_file_identity(file)?);
                    self.update_intent(intent.clone(), cancellation)
                },
            )?;
            require_durable(
                installed.outcome,
                crate::error::DurabilityStage::NativeExport,
            )?;
        }
        let archive = self.root.database_target(OsStr::new(&archive_leaf))?;
        if Some(archive.identity()) != intent.archive_identity {
            return Err(Error::Conflict(
                "migration archive ownership changed".into(),
            ));
        }
        // Copy through SQLite's online backup API. A raw copy of the database leaf would lose WAL.
        if !intent.archive_ready {
            super::super::bound_sqlite::backup_bound_database(
                source_target,
                &archive,
                cancellation,
            )?;
        }
        migrations::validate_content(
            &mut *self.repository.connection(&archive, Some(cancellation))?,
        )?;
        let archive_revision = self.repository.database_identity(&archive)?.data_revision;
        if archive_revision != intent.database_revision {
            return Err(Error::StaleGame);
        }
        if !intent.archive_ready {
            intent.archive_ready = true;
            self.update_intent(intent.clone(), cancellation)?;
        }
        if matches!(intent.choice, MigrationChoice::Database) {
            if let Some(source) = &intent.source {
                let source_archive = format!("{}-original.pgn", intent.id);
                if entry_identity_at(self.root.descriptor(), OsStr::new(&source_archive), false)
                    .is_err_and(|error| error.is_missing_entry())
                {
                    let snapshot = authority.with_paths(
                        &[Place::Stored(source.path_ref())],
                        |authority| {
                            authority
                                .resolve(source.path_ref(), PathOperation::ReadPgn, &[])?
                                .pgn_snapshot()
                        },
                    )??;
                    let mut source = snapshot.file;
                    let size = source.metadata()?.len();
                    let installed = atomic_create_at_identified(
                        self.root.descriptor(),
                        OsStr::new(&source_archive),
                        NewEntryAccess::Private,
                        |file| {
                            pgn::copy_range(&mut source, file, 0, size, cancellation)?;
                            intent.source_archive_identity =
                                Some(authority::opened_file_identity(file)?);
                            self.update_intent(intent.clone(), cancellation)
                        },
                    )?;
                    require_durable(
                        installed.outcome,
                        crate::error::DurabilityStage::NativeExport,
                    )?;
                    intent.source_archive_identity = Some(installed.identity);
                    self.update_intent(intent.clone(), cancellation)?;
                }
                if Some(entry_identity_at(
                    self.root.descriptor(),
                    OsStr::new(&source_archive),
                    false,
                )?) != intent.source_archive_identity
                {
                    return Err(Error::Conflict(
                        "migration source archive ownership changed".into(),
                    ));
                }
            }
            if intent.destination.is_none() {
                intent.destination = self.recover_created_file(
                    authority,
                    workspace_mutation,
                    &intent.workspace,
                    &intent.destination_name,
                    intent.destination_identity,
                    cancellation,
                )?;
            }
            if intent.destination.is_none() {
                let export_leaf = format!("{}-export.pgn", intent.id);
                if entry_identity_at(self.root.descriptor(), OsStr::new(&export_leaf), false)
                    .is_err_and(|error| error.is_missing_entry())
                {
                    self.export_database(&archive, &export_leaf, cancellation, |identity| {
                        intent.export_identity = Some(identity);
                        self.update_intent(intent.clone(), cancellation)
                    })?;
                }
                if Some(entry_identity_at(
                    self.root.descriptor(),
                    OsStr::new(&export_leaf),
                    false,
                )?) != intent.export_identity
                {
                    return Err(Error::Conflict("migration export ownership changed".into()));
                }
                let handle = FileWorkspaceHandle::new(self.internal_file(
                    authority,
                    &export_leaf,
                    vec![PathOperation::ReadPgn],
                )?);
                let revision =
                    authority.with_paths(&[Place::Stored(handle.path_ref())], |authority| {
                        authority
                            .resolve(handle.path_ref(), PathOperation::ReadPgn, &[])?
                            .pgn_snapshot()
                            .map(|snapshot| pgn::revision_string(&snapshot))
                    })??;
                let mut owned_intent = intent.clone();
                let mut owner = |identity| {
                    owned_intent.destination_identity = Some(identity);
                    self.update_intent(owned_intent.clone(), cancellation)
                };
                let entry = crate::file_workspace::create_owned_workspace_file_blocking(
                    intent.workspace.clone(),
                    intent.workspace.clone(),
                    intent.destination_name.clone(),
                    crate::file_workspace::WorkspaceMetadata {
                        file_type: WorkspaceFileType::Game,
                        tags: vec![],
                    },
                    crate::file_workspace::CreatedFileContent::Request(
                        crate::file_workspace::WorkspaceFileContent::Copy {
                            source: handle,
                            revision,
                        },
                    ),
                    authority,
                    workspace_mutation,
                    &self.pgn_repository,
                    cancellation,
                    Some(&mut owner),
                )?;
                intent.destination_identity = owned_intent.destination_identity;
                intent.destination = Some(entry.handle);
                self.update_intent(intent.clone(), cancellation)?;
            }
        } else {
            intent.destination = intent.source.clone();
        }
        cancellation_check(cancellation)?;
        if self
            .repository
            .database_identity(source_target)?
            .data_revision
            != intent.database_revision
        {
            return Err(Error::StaleGame);
        }
        if let Some(source) = &intent.source {
            let current =
                authority.with_paths(&[Place::Stored(source.path_ref())], |authority| {
                    authority
                        .resolve(source.path_ref(), PathOperation::ReadPgn, &[])?
                        .pgn_snapshot()
                })??;
            if intent.source_revision.as_ref() != Some(&pgn::revision_string(&current)) {
                return Err(Error::StaleGame);
            }
        }
        let file = intent
            .destination
            .clone()
            .ok_or_else(|| Error::InvalidInput("migration requires a selected PGN".into()))?;
        let (listing, _) = crate::file_workspace::lock_and_collect_tree_entries(
            authority,
            workspace_mutation,
            &intent.workspace,
            cancellation,
        )?;
        let mut metadata = selected_metadata(&listing.entries, &file).ok_or(Error::StaleGame)?;
        if !matches!(
            metadata.file_type,
            WorkspaceFileType::Game | WorkspaceFileType::Tournament
        ) {
            metadata.file_type = WorkspaceFileType::Game;
            crate::file_workspace::write_workspace_file_metadata_blocking(
                intent.workspace.clone(),
                file.clone(),
                metadata,
                authority,
                workspace_mutation,
                cancellation,
            )?;
            crate::version_history::record_file_metadata(&self.pgn_repository, authority, &file);
        }
        let snapshot = authority.with_paths(&[Place::Stored(file.path_ref())], |authority| {
            authority
                .resolve(file.path_ref(), PathOperation::ReadPgn, &[])?
                .pgn_snapshot()
        })??;
        let locator = relative_locator(authority, &intent.workspace, &file)?;
        if let Some(binding) = source_binding {
            binding.validate_binding()?;
        }
        self.wait_for_records(authority, &intent.workspace, cancellation)?;
        let mut guard = self.lock(cancellation)?;
        let mut registry = Self::state(&mut guard)?.clone();
        if let (Some(binding), Some(source)) = (source_binding, &intent.source) {
            let current =
                authority.with_paths(&[Place::Stored(source.path_ref())], |authority| {
                    authority
                        .resolve(source.path_ref(), PathOperation::ReadPgn, &[])?
                        .pgn_snapshot()
                })??;
            if registry.source_binding(authority, source, current.identity.pair())
                != *binding.captured_binding()?
                || intent.source_revision.as_ref() != Some(&pgn::revision_string(&current))
            {
                return Err(Error::StaleGame);
            }
        }
        let collection = registry
            .records
            .iter()
            .find(|record| record.workspace == intent.workspace && record.file == file)
            .map(|record| record.id)
            .unwrap_or_else(Uuid::new_v4);
        if registry.records.iter().any(|record| {
            record.id == collection
                && (record.retired_database.is_some()
                    || record.pending.is_some()
                    || record.account.is_some() && record.account != intent.account)
        }) {
            return Err(Error::Conflict("the selected collection has an account association or unfinished batch that must be reconciled first".into()));
        }
        if registry.records.iter().any(|record| {
            record.account.is_some() && record.account == intent.account && record.id != collection
        }) {
            return Err(Error::Conflict(
                "account already has a linked collection".into(),
            ));
        }
        let prior = registry.records.iter().find(|prior| prior.id == collection);
        let mut record = Record {
            id: collection,
            workspace: intent.workspace.clone(),
            locator,
            trash_locator: vec![],
            source_key: source_storage_key(authority, &file).filter(|key| *key != file.id.id),
            key_released: false,
            place_released: false,
            file,
            identity: snapshot.identity.pair(),
            source_epoch: prior.map_or(0, |prior| prior.source_epoch),
            purpose: WorkspaceFileType::Game,
            account: intent.account.clone(),
            database: None,
            retired_database: Some(intent.database.clone()),
            pending: None,
            coverage_cursor_ms: prior.and_then(|prior| prior.coverage_cursor_ms),
            coverage_cursor_current: prior.is_some_and(|prior| prior.coverage_cursor_current),
            coverage_cursor_clocks: prior.is_some_and(|prior| prior.coverage_cursor_clocks),
        };
        self.ensure_cache(authority, &mut record)?;
        if intent.choice == MigrationChoice::Database {
            if let Some(source) = &intent.source {
                let original_metadata =
                    selected_metadata(&listing.entries, source).ok_or(Error::StaleGame)?;
                let original_snapshot =
                    authority.with_paths(&[Place::Stored(source.path_ref())], |authority| {
                        authority
                            .resolve(source.path_ref(), PathOperation::ReadPgn, &[])?
                            .pgn_snapshot()
                    })??;
                let original_locator = relative_locator(authority, &intent.workspace, source)?;
                let original_id = registry
                    .source_binding(authority, source, original_snapshot.identity.pair())
                    .map(|binding| binding.collection());
                let position = registry.records.iter().position(|prior| {
                    Some(prior.id) == original_id && prior.workspace == intent.workspace
                });
                if let Some(position) = position {
                    let prior = &registry.records[position];
                    if prior.account.is_some()
                        || prior.pending.is_some()
                        || prior.retired_database.is_some()
                        || registry.preserves_original(prior.id)
                    {
                        return Err(Error::Conflict("the selected original has existing collection ownership that must be reconciled first".into()));
                    }
                    intent.original_collection = Some(prior.id);
                } else {
                    let id = Uuid::new_v4();
                    registry.records.push(Record {
                        id,
                        workspace: intent.workspace.clone(),
                        locator: original_locator,
                        trash_locator: vec![],
                        file: source.clone(),
                        source_key: source_storage_key(authority, source)
                            .filter(|key| *key != source.id.id),
                        key_released: false,
                        place_released: false,
                        identity: original_snapshot.identity.pair(),
                        source_epoch: 0,
                        purpose: original_metadata.file_type,
                        account: None,
                        database: None,
                        retired_database: None,
                        pending: None,
                        coverage_cursor_ms: None,
                        coverage_cursor_current: false,
                        coverage_cursor_clocks: false,
                    });
                    intent.original_collection = Some(id);
                }
            }
        }
        registry.records.retain(|prior| prior.id != collection);
        registry.records.push(record.clone());
        registry.claim(authority, collection);
        intent.collection = Some(collection);
        if let Some(prior) = registry
            .migrations
            .iter_mut()
            .find(|prior| prior.id == intent.id)
        {
            *prior = intent;
        }
        self.save(&mut guard, registry)?;
        drop(guard);
        self.describe(authority, &record, cancellation)
    }

    pub(super) fn restore_archive(
        &self,
        authority: &SharedPathAuthority,
        id: Uuid,
        destination: &DatabaseHandle,
        token: &CancellationToken,
    ) -> Result<(), Error> {
        let intent = Self::state(&mut *self.lock(token)?)?
            .migrations
            .iter()
            .find(|intent| intent.collection == Some(id))
            .cloned()
            .ok_or_else(|| Error::InvalidInput("collection has no migration archive".into()))?;
        let archive = self
            .root
            .database_target(OsStr::new(&format!("{}-original.db3", intent.id)))?;
        if Some(archive.identity()) != intent.archive_identity {
            return Err(Error::Conflict(
                "migration archive ownership cannot be confirmed".into(),
            ));
        }
        let target = resolve_database(authority, destination, PathOperation::DatabaseCreate)?;
        self.repository
            .with_write_lock_cancellable(&target, token, || {
                self.guard_database_target(
                    destination,
                    PathOperation::DatabaseCreate,
                    target.identity(),
                )?;
                let mut guard = self.lock(token)?;
                let mut registry = Self::state(&mut guard)?.clone();
                let prior = registry
                    .restores
                    .iter()
                    .find(|restore| restore.destination == *destination)
                    .cloned();
                if let Some(prior) = &prior {
                    if prior.migration != intent.id || prior.identity != target.identity() {
                        return Err(Error::Conflict(
                            "restore destination belongs to a different operation".into(),
                        ));
                    }
                    if prior.completed {
                        let current = self.repository.database_identity(&target)?.data_revision;
                        if current != intent.database_revision {
                            return Err(Error::Conflict(
                                "restored database has been edited since restoration".into(),
                            ));
                        }
                        migrations::validate_content(
                            &mut *self.repository.connection(&target, Some(token))?,
                        )?;
                        return Ok(());
                    }
                } else {
                    if target.probe_current()?.length != 0 {
                        return Err(Error::Conflict(
                            "archive restore requires an exclusively created empty database".into(),
                        ));
                    }
                    registry.restores.push(RestoreIntent {
                        migration: intent.id,
                        destination: destination.clone(),
                        identity: target.identity(),
                        completed: false,
                    });
                    self.save(&mut guard, registry)?;
                }
                drop(guard);
                super::super::bound_sqlite::backup_bound_database(&archive, &target, token)?;
                migrations::validate_content(
                    &mut *self.repository.connection(&target, Some(token))?,
                )?;
                if self.repository.database_identity(&target)?.data_revision
                    != intent.database_revision
                {
                    return Err(Error::StaleGame);
                }
                self.search_cache.invalidate_database(&target);
                let mut guard = self.lock(token)?;
                let mut registry = Self::state(&mut guard)?.clone();
                registry
                    .restores
                    .iter_mut()
                    .find(|restore| restore.destination == *destination)
                    .ok_or(Error::StaleGame)?
                    .completed = true;
                self.save(&mut guard, registry)
            })
    }
}
