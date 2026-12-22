//! Daily backups, their rotation, and explicit recovery from a damaged notebook file (N5), with
//! the damaged-status and recovery commands.

use super::*;

pub(super) const BACKUPS_DIR_NAME: &str = "backups";
pub(super) const MAX_DAILY_BACKUPS: usize = 7;
pub(super) const BACKUP_DATE_STEM_LEN: usize = 8;
pub(super) const MAX_DAMAGED_NAME_COLLISIONS: u32 = 1_000;
pub(super) const SQLITE_SIDE_SUFFIXES: &[&str] = &["-wal", "-shm", "-journal"];

/// Recovery options inspected when the notebook store is in the `Damaged` state (N5).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NotebookDamagedStatus {
    pub(crate) restorable_backup_date: Option<String>,
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_damaged_status(
    state: tauri::State<'_, AppState>,
) -> Result<NotebookDamagedStatus, NotebookError> {
    state.notebook.damaged_status().await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_restore_backup(
    state: tauri::State<'_, AppState>,
) -> Result<(), NotebookError> {
    state.notebook.restore_backup().await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_start_empty(
    state: tauri::State<'_, AppState>,
) -> Result<(), NotebookError> {
    state.notebook.start_empty().await
}

impl NotebookStore {
    /// Inspects the `backups/` folder for the newest backup passing integrity and schema version
    /// validation when the notebook is in the `Damaged` state (N5).
    pub(crate) async fn damaged_status(
        self: &Arc<Self>,
    ) -> Result<NotebookDamagedStatus, NotebookError> {
        let outcome: Result<NotebookDamagedStatus, StoreRunError<NotebookError>> = self
            .store
            .run_locked("damaged_status", move |inner, cancel| {
                if !inner.app_data_locked {
                    return Err(StoreRunError::Unavailable);
                }
                match inner.state {
                    StoreLifecycle::Unavailable => return Err(StoreRunError::Unavailable),
                    StoreLifecycle::TooNew => return Err(StoreRunError::TooNew),
                    StoreLifecycle::Ready | StoreLifecycle::Damaged => {}
                }
                if cancel.is_cancelled() {
                    return Err(StoreRunError::Cancelled);
                }
                let Some(app_data) = inner.app_data.as_ref() else {
                    return Err(StoreRunError::Unavailable);
                };
                let coach_dir = match open_coach_dir(app_data) {
                    Ok(dir) => dir,
                    Err(reason) => {
                        log::warn!(
                            "notebook: damaged_status could not open coach dir (category=coach_dir): {reason}"
                        );
                        return Err(StoreRunError::Storage);
                    }
                };
                let restorable_backup_date = find_newest_valid_backup(&coach_dir)
                    .map_err(|reason| {
                        log::warn!(
                            "notebook: damaged_status backup inspection failed (category=backups_inspect): {reason}"
                        );
                        StoreRunError::Storage
                    })?
                    .map(|(date, _)| format_iso_date(date));
                Ok(NotebookDamagedStatus {
                    restorable_backup_date,
                })
            })
            .await;

        map_store_run_outcome(outcome)
    }

    pub(super) async fn recover_from_damaged<P, PrepareFn, InstallFn>(
        self: &Arc<Self>,
        operation_name: &'static str,
        prepare: PrepareFn,
        install_replacement: InstallFn,
    ) -> Result<(), NotebookError>
    where
        P: Send + 'static,
        PrepareFn:
            FnOnce(&AuthorizedDir) -> Result<P, StoreRunError<NotebookError>> + Send + 'static,
        InstallFn: FnOnce(
                &AuthorizedDir,
                P,
                &CancellationToken,
            ) -> Result<Option<BoundConnection<Connection>>, RecoveryInstallError>
            + Send
            + 'static,
    {
        let local_now = self.local_now();
        #[cfg(test)]
        let fault = self.recovery_fault.lock().unwrap().take();

        let outcome: Result<(), StoreRunError<NotebookError>> = self
            .store
            .run_locked(operation_name, move |inner, cancel| {
                if !inner.app_data_locked {
                    return Err(StoreRunError::Unavailable);
                }
                match inner.state {
                    StoreLifecycle::Damaged => {}
                    StoreLifecycle::TooNew => return Err(StoreRunError::TooNew),
                    StoreLifecycle::Unavailable => return Err(StoreRunError::Unavailable),
                    StoreLifecycle::Ready => {
                        return Err(StoreRunError::Domain(NotebookError::InvalidInput));
                    }
                }
                if cancel.is_cancelled() {
                    return Err(StoreRunError::Cancelled);
                }
                let Some(app_data) = inner.app_data.as_ref() else {
                    return Err(StoreRunError::Unavailable);
                };

                // Close every handle before inspecting or moving files (required on Windows).
                inner.open = None;

                let coach_dir = match open_coach_dir(app_data) {
                    Ok(dir) => dir,
                    Err(reason) => {
                        log::warn!("notebook: {operation_name} could not open coach dir: {reason}");
                        return Err(StoreRunError::Storage);
                    }
                };
                let prepared = prepare(&coach_dir)?;

                let moved = move_damaged_files_aside(
                    &coach_dir,
                    local_now,
                    #[cfg(test)]
                    fault,
                )
                .map_err(|reason| {
                    log::warn!("notebook: {operation_name} move failed: {reason}");
                    StoreRunError::Storage
                })?;

                match install_replacement(&coach_dir, prepared, cancel) {
                    Ok(maybe_connection) => {
                        inner.open = maybe_connection.map(|connection| OpenNotebook {
                            connection,
                            coach_dir,
                            last_backup_attempt_date: None,
                            backups_inspect_error_logged: false,
                        });
                        inner.state = StoreLifecycle::Ready;
                        inner.consecutive_failures = 0;
                        Ok(())
                    }
                    Err(RecoveryInstallError::Cancelled) => {
                        remove_partial_notebook_files(&coach_dir);
                        rollback_moved_files(&coach_dir, &moved);
                        Err(StoreRunError::Cancelled)
                    }
                    Err(RecoveryInstallError::Storage(reason)) => {
                        log::warn!("notebook: {operation_name} replacement failed: {reason}");
                        remove_partial_notebook_files(&coach_dir);
                        rollback_moved_files(&coach_dir, &moved);
                        Err(StoreRunError::Storage)
                    }
                }
            })
            .await;

        map_store_run_outcome(outcome)
    }

    /// Recovery action (N5): from `Damaged` only, closes every handle, moves `notebook.db3` and
    /// its SQLite side files to `notebook.damaged-<yyyymmdd-hhmmss>.db3`, and restores the newest
    /// backup passing integrity and version checks. Rolls back on any move or restore failure.
    pub(crate) async fn restore_backup(self: &Arc<Self>) -> Result<(), NotebookError> {
        #[cfg(test)]
        let replacement_fault = *self.recovery_fault.lock().unwrap();
        self.recover_from_damaged(
            "restore_backup",
            |coach_dir| {
                let Some((_, backup_name)) = find_newest_valid_backup(coach_dir).map_err(|reason| {
                    log::warn!(
                        "notebook: restore_backup backup inspection failed (category=backups_inspect): {reason}"
                    );
                    StoreRunError::Storage
                })? else {
                    return Err(StoreRunError::Domain(NotebookError::NotFound));
                };
                let backups_dir = match open_existing_backups_dir(coach_dir) {
                    Ok(Some(dir)) => dir,
                    Ok(None) => return Err(StoreRunError::Domain(NotebookError::NotFound)),
                    Err(reason) => {
                        log::warn!(
                            "notebook: restore_backup backups open failed (category=backups_dir): {reason}"
                        );
                        return Err(StoreRunError::Storage);
                    }
                };
                Ok((backups_dir, backup_name))
            },
            move |coach_dir, (backups_dir, backup_name), cancel| {
                copy_backup_to_notebook(
                    coach_dir,
                    &backups_dir,
                    &backup_name,
                    cancel,
                    #[cfg(test)]
                    replacement_fault,
                )
            },
        )
        .await
    }

    /// Recovery action (N5): from `Damaged` only, closes every handle, moves `notebook.db3` and
    /// its SQLite side files to `notebook.damaged-<yyyymmdd-hhmmss>.db3`, and creates a fresh
    /// empty notebook. Rolls back on any move or creation failure.
    pub(crate) async fn start_empty(self: &Arc<Self>) -> Result<(), NotebookError> {
        #[cfg(test)]
        let fail_after_partial_create = matches!(
            *self.recovery_fault.lock().unwrap(),
            Some(RecoveryFault::FailReplacementAfterPartialCreate)
        );
        self.recover_from_damaged(
            "start_empty",
            |_coach_dir| Ok(()),
            move |coach_dir, (), _cancel| {
                #[cfg(test)]
                if fail_after_partial_create {
                    let (file, _) = create_regular_at(
                        coach_dir.descriptor(),
                        OsStr::new(NOTEBOOK_FILE_NAME),
                        NewEntryAccess::Private,
                    )
                    .map_err(|error| {
                        RecoveryInstallError::Storage(format!(
                            "partial file creation failed: {error}"
                        ))
                    })?;
                    drop(file);
                    return Err(RecoveryInstallError::Storage(
                        "injected failure after partial notebook creation".into(),
                    ));
                }
                let schema_sql = notebook_schema_sql();
                create_fresh_database(coach_dir, NOTEBOOK_FILE_NAME, &schema_sql)
                    .map(Some)
                    .map_err(RecoveryInstallError::Storage)
            },
        )
        .await
    }
}

// ---------------------------------------------------------------------------
// Daily backups and rotation (N5)
// ---------------------------------------------------------------------------

pub(super) fn parse_backup_filename(name: &OsStr) -> Option<NaiveDate> {
    let raw = name.to_str()?;
    let stem = raw.strip_prefix("notebook-")?.strip_suffix(".db3")?;
    if stem.len() != BACKUP_DATE_STEM_LEN || !stem.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    NaiveDate::parse_from_str(stem, "%Y%m%d").ok()
}

pub(super) fn format_backup_filename(date: NaiveDate) -> String {
    format!("notebook-{}.db3", date.format("%Y%m%d"))
}

pub(super) fn format_iso_date(date: NaiveDate) -> String {
    date.format("%Y-%m-%d").to_string()
}

pub(super) fn open_existing_backups_dir(
    coach_dir: &AuthorizedDir,
) -> Result<Option<AuthorizedDir>, Error> {
    match entry_identity_at(coach_dir.descriptor(), OsStr::new(BACKUPS_DIR_NAME), true) {
        Ok(_) => coach_dir
            .ensure_child(OsStr::new(BACKUPS_DIR_NAME))
            .map(Some),
        Err(error) if error.is_missing_entry() => Ok(None),
        Err(error) => Err(error),
    }
}

pub(super) struct BackupEntry {
    pub(super) date: NaiveDate,
    pub(super) name: OsString,
    pub(super) identity: (u64, u64),
}

pub(super) fn list_backup_entries(backups_dir: &AuthorizedDir) -> Result<Vec<BackupEntry>, Error> {
    let entries = backups_dir.entries(&mut |name| parse_backup_filename(name).is_some())?;
    let mut parsed = Vec::new();
    for entry in entries {
        if entry.kind != crate::infra::fs::DirectoryEntryKind::RegularFile {
            continue;
        }
        if let Some(date) = parse_backup_filename(&entry.name) {
            parsed.push(BackupEntry {
                date,
                name: entry.name,
                identity: entry.identity,
            });
        }
    }
    parsed.sort_by_key(|entry| std::cmp::Reverse(entry.date));
    Ok(parsed)
}

pub(super) fn latest_backup_date_in(
    coach_dir: &AuthorizedDir,
    error_logged: &mut bool,
) -> Option<String> {
    let backups_dir = match open_existing_backups_dir(coach_dir) {
        Ok(Some(dir)) => dir,
        Ok(None) => return None,
        Err(error) => {
            if !*error_logged {
                *error_logged = true;
                log::warn!(
                    "notebook: could not open backups directory (category=backups_dir): {error}"
                );
            }
            return None;
        }
    };
    let entries = match list_backup_entries(&backups_dir) {
        Ok(entries) => entries,
        Err(error) => {
            if !*error_logged {
                *error_logged = true;
                log::warn!(
                    "notebook: could not enumerate backups directory (category=backups_list): {error}"
                );
            }
            return None;
        }
    };
    entries.first().map(|entry| format_iso_date(entry.date))
}

/// How long the photo sweep waits for the notebook store's own write before it gives up (and
/// aborts with zero deletions).
pub(super) const SWEEP_READ_BUSY_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(2);

/// The lesson picture ids of the live notebook, read for the scoresheet photo sweep (schema 6's
/// `Entries.PictureId`). Opens nothing for writing and creates nothing: an absent `coach` root or
/// `notebook.db3` holds no references, and a valid older notebook (versions 1 to 5, before the
/// column existed) holds none either. Every other version (`0` for a zero-byte or truncated file,
/// a newer one) and every open or read failure is an error, so the sweep aborts without deleting.
/// Invalid stored ids are skipped: they cannot name a photo.
pub(crate) fn lesson_picture_ids_for_sweep(
    app_data: &AppDataDir,
    cancellation: &CancellationToken,
) -> Result<Vec<String>, ErrorCategory> {
    let Some(coach_dir) =
        open_existing_app_owned_default_dir(app_data, AppOwnedDefaultRoot::Coach, false)
            .map_err(|error| error.category())?
    else {
        return Ok(Vec::new());
    };
    if !entry_exists(&coach_dir, NOTEBOOK_FILE_NAME).map_err(|_| ErrorCategory::Io)? {
        return Ok(Vec::new());
    }
    let connection = open_bound_connection(&coach_dir, NOTEBOOK_FILE_NAME, SqliteMode::ReadOnly)
        .map_err(|_| ErrorCategory::Database)?;
    let db = |_: rusqlite::Error| ErrorCategory::Database;
    connection
        .busy_timeout(SWEEP_READ_BUSY_TIMEOUT)
        .map_err(db)?;
    let version: i32 = connection
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(db)?;
    match version {
        SCHEMA_VERSION_V1..=SCHEMA_VERSION_V5 => return Ok(Vec::new()),
        // Every version from 6 on has `Entries.PictureId`, so the range runs to the current
        // `SCHEMA_VERSION`; a migration that moves or drops the column must change this arm.
        SCHEMA_VERSION_V6..=SCHEMA_VERSION => {}
        _ => return Err(ErrorCategory::Database),
    }
    // One read transaction: an undo that brings a lesson back between the two reads cannot hide
    // its picture from both.
    let connection = connection.unchecked_transaction().map_err(db)?;
    let mut statement = connection
        .prepare("SELECT PictureId FROM Entries WHERE PictureId IS NOT NULL")
        .map_err(db)?;
    let mut rows = statement.query([]).map_err(db)?;
    let mut ids = Vec::new();
    while let Some(row) = rows.next().map_err(db)? {
        if cancellation.is_cancelled() {
            return Err(ErrorCategory::Cancellation);
        }
        let id: String = row.get(0).map_err(db)?;
        if is_valid_photo_id(&id) {
            ids.push(id);
        }
    }
    drop(rows);
    drop(statement);
    // The pictures of lessons a Coach's delete can still bring back (schema 19). A record that
    // cannot be read fails the whole read, so the sweep deletes nothing.
    if version >= SCHEMA_VERSION_V19 {
        ids.extend(deleted_lesson_pictures(&connection).map_err(db)?);
    }
    Ok(ids)
}

pub(super) fn validate_backup_version(
    dir: &AuthorizedDir,
    file_name: &str,
) -> Result<i32, OpenExistingError> {
    match validate_existing_readonly(dir, file_name, SCHEMA_VERSION, NOTEBOOK_REQUIRED_TABLES) {
        Ok(()) => Ok(SCHEMA_VERSION),
        Err(OpenExistingError::WrongVersion { found, .. }) => {
            let Some(step) = MIGRATION_STEPS
                .iter()
                .find(|step| step.from_version == found)
            else {
                return Err(OpenExistingError::WrongVersion {
                    found,
                    expected: SCHEMA_VERSION,
                });
            };
            validate_existing_readonly(dir, file_name, found, step.from_required_tables)?;
            Ok(found)
        }
        Err(error) => Err(error),
    }
}

pub(super) fn find_newest_valid_backup(
    coach_dir: &AuthorizedDir,
) -> Result<Option<(NaiveDate, OsString)>, String> {
    let Some(backups_dir) = open_existing_backups_dir(coach_dir)
        .map_err(|error| format!("backups directory open failed: {error}"))?
    else {
        return Ok(None);
    };
    let entries = list_backup_entries(&backups_dir)
        .map_err(|error| format!("backups directory listing failed: {error}"))?;
    for entry in entries {
        let Some(name_str) = entry.name.to_str() else {
            continue;
        };
        if validate_backup_version(&backups_dir, name_str).is_ok() {
            return Ok(Some((entry.date, entry.name)));
        }
    }
    Ok(None)
}

pub(super) fn create_and_sync_regular_file(dir: &AuthorizedDir, name: &OsStr) -> Result<(), Error> {
    let (file, _) = create_regular_at(dir.descriptor(), name, NewEntryAccess::Private)?;
    file.sync_all().map_err(Error::from)?;
    drop(file);
    crate::infra::fs::sync_file(dir.descriptor()).map_err(Error::from)
}

pub(super) fn rename_identified_regular_file(
    dir: &AuthorizedDir,
    src: &OsStr,
    dst: &OsStr,
) -> Result<AtomicFileOutcome, Error> {
    let identity = entry_identity_at(dir.descriptor(), src, false)?;
    dir.rename_entry_into_child(src, identity, false, dir, dst)
}

pub(super) fn remove_file_if_present(dir: &AuthorizedDir, leaf: &OsStr) {
    if let Ok(identity) = entry_identity_at(dir.descriptor(), leaf, false) {
        let _ = dir.remove_leaf_identified_pair(leaf, identity);
    }
}

/// Runs the daily backup before the first validated write of a local calendar day (N5).
/// Never blocks the write and never counts as a storage failure: failures are logged once per day
/// with category and date and retried on the next local calendar day.
pub(super) fn maybe_run_daily_backup(
    open: &mut OpenNotebook,
    today: NaiveDate,
    cancel: &CancellationToken,
) {
    if open.last_backup_attempt_date == Some(today) {
        return;
    }
    open.last_backup_attempt_date = Some(today);
    let date_label = format_iso_date(today);

    let backups_dir = match open.coach_dir.ensure_child(OsStr::new(BACKUPS_DIR_NAME)) {
        Ok(dir) => dir,
        Err(error) => {
            log::warn!(
                "notebook: daily backup failed (category=directory, date={date_label}): {error}"
            );
            return;
        }
    };

    let target_name = format_backup_filename(today);
    match entry_exists(&backups_dir, &target_name) {
        Ok(true) => return,
        Ok(false) => {}
        Err(reason) => {
            log::warn!(
                "notebook: daily backup failed (category=check, date={date_label}): {reason}"
            );
            return;
        }
    }

    let tmp_name = format!(".notebook-backup-{}.tmp", Uuid::new_v4());
    let tmp_os = OsStr::new(&tmp_name);
    if let Err(error) = create_and_sync_regular_file(&backups_dir, tmp_os) {
        remove_file_if_present(&backups_dir, tmp_os);
        log::warn!("notebook: daily backup failed (category=create, date={date_label}): {error}");
        return;
    }

    let backup_result = backups_dir.database_target(tmp_os).and_then(|dest_target| {
        backup_connection_to_target(&open.connection, &dest_target, cancel)
    });
    if let Err(error) = backup_result {
        remove_file_if_present(&backups_dir, tmp_os);
        log::warn!("notebook: daily backup failed (category=backup, date={date_label}): {error}");
        return;
    }

    let rename_result =
        rename_identified_regular_file(&backups_dir, tmp_os, OsStr::new(&target_name));
    match rename_result {
        Ok(AtomicFileOutcome::DurableCommit) => {}
        Ok(AtomicFileOutcome::CommittedDurabilityUncertain(error)) => {
            log::warn!(
                "notebook: daily backup durability uncertain (category=durability, date={date_label}): {error}"
            );
        }
        Err(error) => {
            remove_file_if_present(&backups_dir, tmp_os);
            log::warn!(
                "notebook: daily backup failed (category=commit, date={date_label}): {error}"
            );
            return;
        }
    }

    if let Err(error) = prune_old_backups(&backups_dir) {
        log::warn!(
            "notebook: daily backup cleanup failed (category=cleanup, date={date_label}): {error}"
        );
    }
}

pub(super) fn prune_old_backups(backups_dir: &AuthorizedDir) -> Result<(), Error> {
    let entries = list_backup_entries(backups_dir)?;
    let mut first_err: Option<Error> = None;
    for entry in entries.into_iter().skip(MAX_DAILY_BACKUPS) {
        if let Err(error) = backups_dir.remove_leaf_identified_pair(&entry.name, entry.identity) {
            if first_err.is_none() {
                first_err = Some(error);
            }
        }
    }
    match first_err {
        Some(error) => Err(error),
        None => Ok(()),
    }
}

// ---------------------------------------------------------------------------
// Damaged recovery helpers (N5)
// ---------------------------------------------------------------------------

pub(super) struct MovedDamagedFile {
    pub(super) original_name: OsString,
    pub(super) damaged_name: OsString,
    pub(super) identity: (u64, u64),
    pub(super) is_dir: bool,
}

pub(super) fn leaf_exists_any_kind(dir: &AuthorizedDir, name: &OsStr) -> Result<bool, Error> {
    match entry_identity_at(dir.descriptor(), name, false) {
        Ok(_) => Ok(true),
        Err(error) if error.is_missing_entry() => Ok(false),
        Err(Error::InvalidInput(_)) => Ok(true),
        Err(error) => Err(error),
    }
}

pub(super) fn pick_damaged_base_name(
    coach_dir: &AuthorizedDir,
    local_now: NaiveDateTime,
) -> Result<String, String> {
    let stamp = local_now.format("%Y%m%d-%H%M%S");
    for suffix in 0..MAX_DAMAGED_NAME_COLLISIONS {
        let candidate = if suffix == 0 {
            format!("notebook.damaged-{stamp}.db3")
        } else {
            format!("notebook.damaged-{stamp}-{suffix}.db3")
        };
        let mut occupied = leaf_exists_any_kind(coach_dir, OsStr::new(&candidate))
            .map_err(|error| format!("damaged name probe failed: {error}"))?;
        if !occupied {
            for side in SQLITE_SIDE_SUFFIXES {
                let side_candidate = format!("{candidate}{side}");
                if leaf_exists_any_kind(coach_dir, OsStr::new(&side_candidate))
                    .map_err(|error| format!("damaged side name probe failed: {error}"))?
                {
                    occupied = true;
                    break;
                }
            }
        }
        if !occupied {
            return Ok(candidate);
        }
    }
    Err("could not allocate unique damaged notebook filename".into())
}

pub(super) fn rename_damaged_leaf(
    coach_dir: &AuthorizedDir,
    src: &OsStr,
    id: (u64, u64),
    is_dir: bool,
    dst: &OsStr,
    #[cfg(test)] index: usize,
    #[cfg(test)] fault: Option<RecoveryFault>,
) -> Result<AtomicFileOutcome, Error> {
    #[cfg(test)]
    if matches!(fault, Some(RecoveryFault::FailRenameAt(target_index)) if target_index == index) {
        return Err(Error::Io(Box::new(std::io::Error::other(format!(
            "injected rename failure at index {index}"
        )))));
    }
    coach_dir.rename_entry_into_child(src, id, is_dir, coach_dir, dst)
}

pub(super) fn move_damaged_files_aside(
    coach_dir: &AuthorizedDir,
    local_now: NaiveDateTime,
    #[cfg(test)] fault: Option<RecoveryFault>,
) -> Result<Vec<MovedDamagedFile>, String> {
    let damaged_base = pick_damaged_base_name(coach_dir, local_now)?;
    let mut plan: Vec<(OsString, OsString, (u64, u64), bool)> = Vec::new();

    match entry_identity_at(
        coach_dir.descriptor(),
        OsStr::new(NOTEBOOK_FILE_NAME),
        false,
    ) {
        Ok(id) => plan.push((
            OsString::from(NOTEBOOK_FILE_NAME),
            OsString::from(&damaged_base),
            id,
            false,
        )),
        Err(error) if error.is_missing_entry() => {}
        Err(Error::InvalidInput(_)) => {
            let id =
                entry_identity_at(coach_dir.descriptor(), OsStr::new(NOTEBOOK_FILE_NAME), true)
                    .map_err(|error| format!("damaged main entry identity failed: {error}"))?;
            plan.push((
                OsString::from(NOTEBOOK_FILE_NAME),
                OsString::from(&damaged_base),
                id,
                true,
            ));
        }
        Err(error) => {
            return Err(format!("damaged main entry probe failed: {error}"));
        }
    }

    for suffix in SQLITE_SIDE_SUFFIXES {
        let src_name = format!("{NOTEBOOK_FILE_NAME}{suffix}");
        let dst_name = format!("{damaged_base}{suffix}");
        match entry_identity_at(coach_dir.descriptor(), OsStr::new(&src_name), false) {
            Ok(id) => plan.push((
                OsString::from(src_name),
                OsString::from(dst_name),
                id,
                false,
            )),
            Err(error) if error.is_missing_entry() => {}
            Err(error) => {
                return Err(format!(
                    "damaged side file probe failed ({src_name}): {error}"
                ));
            }
        }
    }

    let mut moved = Vec::with_capacity(plan.len());
    for (index, (src, dst, id, is_dir)) in plan.into_iter().enumerate() {
        #[cfg(not(test))]
        let _ = index;

        match rename_damaged_leaf(
            coach_dir,
            &src,
            id,
            is_dir,
            &dst,
            #[cfg(test)]
            index,
            #[cfg(test)]
            fault,
        ) {
            Ok(AtomicFileOutcome::DurableCommit) => {}
            Ok(AtomicFileOutcome::CommittedDurabilityUncertain(error)) => {
                log::warn!(
                    "notebook: damaged quarantine durability uncertain (category=recovery_quarantine_durability): {error}"
                );
            }
            Err(error) => {
                rollback_moved_files(coach_dir, &moved);
                return Err(format!("rename damaged entry failed: {error}"));
            }
        }
        moved.push(MovedDamagedFile {
            original_name: src,
            damaged_name: dst,
            identity: id,
            is_dir,
        });
    }

    Ok(moved)
}

pub(super) fn rollback_moved_files(coach_dir: &AuthorizedDir, moved: &[MovedDamagedFile]) {
    for item in moved.iter().rev() {
        match coach_dir.rename_entry_into_child(
            &item.damaged_name,
            item.identity,
            item.is_dir,
            coach_dir,
            &item.original_name,
        ) {
            Ok(AtomicFileOutcome::DurableCommit) => {}
            Ok(AtomicFileOutcome::CommittedDurabilityUncertain(error)) => {
                log::warn!(
                    "notebook: recovery rollback durability uncertain (category=recovery_rollback_durability): {error}"
                );
            }
            Err(error) => {
                log::warn!(
                    "notebook: rollback rename failed for {:?}: {error}",
                    item.original_name
                );
            }
        }
    }
}

pub(super) fn remove_partial_notebook_files(coach_dir: &AuthorizedDir) {
    remove_file_if_present(coach_dir, OsStr::new(NOTEBOOK_FILE_NAME));
    for suffix in SQLITE_SIDE_SUFFIXES {
        let side = format!("{NOTEBOOK_FILE_NAME}{suffix}");
        remove_file_if_present(coach_dir, OsStr::new(&side));
    }
}

pub(super) fn copy_backup_to_notebook(
    coach_dir: &AuthorizedDir,
    backups_dir: &AuthorizedDir,
    backup_name: &OsStr,
    cancel: &CancellationToken,
    #[cfg(test)] fault: Option<RecoveryFault>,
) -> Result<Option<BoundConnection<Connection>>, RecoveryInstallError> {
    if cancel.is_cancelled() {
        return Err(RecoveryInstallError::Cancelled);
    }
    create_and_sync_regular_file(coach_dir, OsStr::new(NOTEBOOK_FILE_NAME)).map_err(|error| {
        RecoveryInstallError::Storage(format!("could not create restored notebook file: {error}"))
    })?;

    #[cfg(test)]
    if matches!(
        fault,
        Some(RecoveryFault::FailReplacementAfterPartialCreate)
    ) {
        return Err(RecoveryInstallError::Storage(
            "injected failure after partial restore file creation".into(),
        ));
    }

    let source_target = backups_dir
        .database_target(backup_name)
        .map_err(|error| RecoveryInstallError::Storage(format!("backup target failed: {error}")))?;
    let dest_target = coach_dir
        .database_target(OsStr::new(NOTEBOOK_FILE_NAME))
        .map_err(|error| {
            RecoveryInstallError::Storage(format!("notebook target failed: {error}"))
        })?;

    #[cfg(test)]
    if matches!(fault, Some(RecoveryFault::CancelBeforeBackupCopy)) {
        cancel.cancel();
    }

    backup_bound_database(&source_target, &dest_target, cancel).map_err(|error| match error {
        Error::Cancellation => RecoveryInstallError::Cancelled,
        other => RecoveryInstallError::Storage(format!("backup restore copy failed: {other}")),
    })?;

    if cancel.is_cancelled() {
        return Err(RecoveryInstallError::Cancelled);
    }

    let restored_version =
        validate_backup_version(coach_dir, NOTEBOOK_FILE_NAME).map_err(|error| {
            RecoveryInstallError::Storage(format!("restored notebook failed validation: {error}"))
        })?;

    if restored_version < SCHEMA_VERSION {
        // Leave unopened so the next request migrates it through the schema migration path.
        return Ok(None);
    }

    open_existing_and_validate(
        coach_dir,
        NOTEBOOK_FILE_NAME,
        SCHEMA_VERSION,
        NOTEBOOK_REQUIRED_TABLES,
    )
    .map(Some)
    .map_err(|error| {
        RecoveryInstallError::Storage(format!("restored notebook failed validation: {error}"))
    })
}
