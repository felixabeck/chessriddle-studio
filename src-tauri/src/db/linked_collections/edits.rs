//! Edits of a whole collection: reorder, metadata, another source file, a rebuilt index.
use super::*;
use crate::infra::path_authority::Place;

/// Rewrites the PGN file of the linked index `file` with its games in `order` (a renumber of a
/// linked collection), then rebuilds the index, whose numbers follow the file. Text before the
/// first game stays first; text after a game (up to the next game, or the end of the file) travels
/// with that game; games the index omitted (unreadable) follow the ordered games in their file
/// order. A file without games is written back unchanged.
/// Returns the index's game IDs in their new order: the rebuilt index numbers them 1…N.
pub(crate) async fn reorder_linked_collection(
    service: Arc<CollectionService>,
    authority: SharedPathAuthority,
    file: DatabaseHandle,
    order: super::super::GameOrder,
    cancellation: CancellationToken,
) -> Result<Vec<i32>, Error> {
    let query = order.into_query();
    let listing_service = Arc::clone(&service);
    let listing_authority = authority.clone();
    let listed = BLOCKING_GATEWAY
        .spawn_cancellable(cancellation.clone(), move |token| {
            listing_service.listed_sources(&listing_authority, &file, query, token)
        })
        .await?
        .ok_or_else(|| Error::Conflict("collection index is retired".into()))?;
    let ListedSources {
        record,
        generation,
        ranges: listed_ranges,
        games,
        ids,
        source: _,
    } = listed;
    let resolved = authority
        .with_paths(&[Place::Stored(record.file.path_ref())], |authority| {
            authority.resolve(record.file.path_ref(), PathOperation::WritePgn, &[])
        })??;
    pgn::transform_file_core(
        resolved,
        generation,
        service.pgn_repository.clone(),
        pgn::PgnCapabilityRebind::new(authority.clone(), &record.file).qualified(record.binding()),
        cancellation.clone(),
        pgn::WholeFileVersion::Rewrite,
        move |source, ranges, target, token| {
            if ranges.len() != listed_ranges.len() {
                return Err(Error::StaleGame);
            }
            let Some(first) = ranges.first() else {
                // No game to move: the text (a byte-order mark, comments) stays as it is.
                return pgn::copy_range(source, target, 0, source.metadata()?.len(), token);
            };
            // The bytes before the first game (a byte-order mark, blank lines) stay first.
            pgn::copy_range(source, target, 0, first.start, token)?;
            let mut listed = vec![false; ranges.len()];
            let mut written = 0usize;
            for (ordinal, stamp) in &games {
                let place = listed.get_mut(*ordinal).ok_or(Error::StaleGame)?;
                if std::mem::replace(place, true) {
                    return Err(Error::StaleGame);
                }
                cancellation_check(token)?;
                write_source_game(
                    source,
                    ranges[*ordinal],
                    Some(stamp),
                    written == 0,
                    target,
                    token,
                )?;
                written += 1;
            }
            // Games the index could not read keep their file order after the ordered ones.
            for ordinal in (0..ranges.len()).filter(|ordinal| !listed[*ordinal]) {
                cancellation_check(token)?;
                write_source_game(source, ranges[ordinal], None, written == 0, target, token)?;
                written += 1;
            }
            Ok(())
        },
    )
    .await?;
    // The index is rebuilt even when the bytes did not change, so its numbers become 1…N. The
    // file is already rewritten; a failed rebuild is reported, and the next read retries it.
    let id = record.id;
    BLOCKING_GATEWAY
        .spawn_cancellable(CancellationToken::new(), move |token| {
            service.rebuild_index(&authority, id, true, token)
        })
        .await
        .map_err(|error| {
            log::warn!(
                "collection {id} post-reorder rebuild failed: {}",
                error.diagnostic()
            );
            match error {
                Error::Cancellation => error,
                _ => Error::CommittedDurabilityUncertain(
                    crate::error::DurabilityStage::CollectionIndexRefresh,
                ),
            }
        })?;
    Ok(ids)
}

#[derive(Clone, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum CollectionEdit {
    Delete { games: Vec<LinkedGameLocator> },
    Cleanup { empty: bool, duplicates: bool },
    RenamePlayer { from: String, to: String },
}

#[tauri::command]
#[specta::specta]
pub async fn edit_linked_collection(
    collection: String,
    generation: String,
    edit: CollectionEdit,
    state: tauri::State<'_, AppState>,
) -> Result<bool, Error> {
    let operation = state.operations.accept("edit_linked_collection")?;
    let cancellation = operation.token();
    let authority = state.pgn_path_authority.clone();
    let id = Uuid::parse_str(&collection)
        .map_err(|_| Error::InvalidInput("invalid collection identity".into()))?;
    let service = authority
        .collections()?
        .ok_or_else(|| Error::Conflict("linked collections are unavailable".into()))?;
    crate::infra::operations::run_native_operation(
        operation,
        "edit_linked_collection",
        async move {
            let prepared_service = Arc::clone(&service);
            let record = BLOCKING_GATEWAY
                .spawn_cancellable(cancellation.clone(), move |token| {
                    prepared_service.record(id, token)
                })
                .await?;
            let resolved = authority
                .with_paths(&[Place::Stored(record.file.path_ref())], |authority| {
                    authority.resolve(record.file.path_ref(), PathOperation::WritePgn, &[])
                })??;
            let expected_generation = generation.clone();
            pgn::transform_file_core(
                resolved,
                generation,
                service.pgn_repository.clone(),
                pgn::PgnCapabilityRebind::new(authority.clone(), &record.file)
                    .qualified(record.binding()),
                cancellation.clone(),
                pgn::WholeFileVersion::Edit,
                move |source, ranges, target, token| {
                    // 32 bytes per distinct game, for the length of this edit.
                    let mut seen = HashSet::<[u8; 32]>::new();
                    if let CollectionEdit::Delete { games } = &edit {
                        if games.len() > MAX_SELECTED_GAMES {
                            return Err(Error::ResourceLimit("too many selected games".into()));
                        }
                        for game in games {
                            if game.collection != collection
                                || game.generation != expected_generation
                            {
                                return Err(Error::StaleGame);
                            }
                            let range = ranges
                                .get(usize::try_from(game.ordinal).map_err(|_| Error::StaleGame)?)
                                .ok_or(Error::StaleGame)?;
                            if pgn::game_stamp(&pgn::read_range_bytes(source, *range, token)?)
                                != game.stamp
                            {
                                return Err(Error::StaleGame);
                            }
                        }
                    }
                    let mut offset = 0;
                    for (ordinal, range) in ranges.iter().enumerate() {
                        cancellation_check(token)?;
                        pgn::copy_range(source, target, offset, range.start, token)?;
                        let bytes = pgn::read_range_bytes(source, *range, token)?;
                        let omit = match &edit {
                            CollectionEdit::Delete { games } => games
                                .iter()
                                .any(|game| usize::try_from(game.ordinal).ok() == Some(ordinal)),
                            CollectionEdit::Cleanup { empty, duplicates } => {
                                // A refused (Remainder) range is never judged empty and is copied unchanged.
                                let game = match pgn::read_one_range_game(
                                    &mut BufferedReader::new(bytes.as_slice()),
                                    &mut Importer::new(None),
                                )? {
                                    pgn::RangeGame::One(game) => game,
                                    pgn::RangeGame::Empty | pgn::RangeGame::Remainder => None,
                                };
                                if *empty
                                    && game.as_ref().is_some_and(|game| {
                                        iter_mainline_move_bytes(&game.moves).next().is_none()
                                    })
                                {
                                    true
                                } else if *duplicates {
                                    !seen.insert(Sha256::digest(&bytes).into())
                                } else {
                                    false
                                }
                            }
                            CollectionEdit::RenamePlayer { .. } => false,
                        };
                        if !omit {
                            if let CollectionEdit::RenamePlayer { from, to } = &edit {
                                target.write_all(&rename_player_tags(&bytes, from, to)?)?;
                            } else {
                                target.write_all(&bytes)?;
                            }
                        }
                        offset = range.end;
                    }
                    pgn::copy_range(source, target, offset, source.metadata()?.len(), token)
                },
            )
            .await?;
            let native_authority = authority.clone();
            let refreshed = BLOCKING_GATEWAY
                .spawn_cancellable(CancellationToken::new(), move |token| {
                    service.refresh(&native_authority, id, token)
                })
                .await;
            if let Err(error) = &refreshed {
                log::warn!(
                    "collection {id} post-edit refresh failed: {}",
                    error.diagnostic()
                );
            }
            Ok(refreshed.is_ok())
        },
    )
    .await
}

pub(super) fn rename_player_tags(bytes: &[u8], from: &str, to: &str) -> Result<Vec<u8>, Error> {
    if to.is_empty() || to.len() > MAX_PLAYER_NAME_BYTES || to.contains(['\n', '\r', '\0']) {
        return Err(Error::InvalidInput("invalid player name".into()));
    }
    // Only header spans in the initial header section can change. Movetext, custom headers,
    // comments, variations and every unrelated byte retain their original spelling. A name is
    // matched the way the linked importer stored it (`decode_pgn_text` of the unescaped value),
    // and a header line that changes is written as UTF-8 so it never mixes a UTF-8 name with
    // Windows-1252 bytes (d-20261203-14).
    let matches = |line: &[u8], span: &pgn::TagValueSpan| {
        matches!(&line[span.name.clone()], b"White" | b"Black")
            && super::super::decode_pgn_text(&RawHeader(&line[span.value.clone()]).decode()) == from
    };
    let mut result = Vec::with_capacity(bytes.len());
    let mut in_headers = true;
    for raw_line in bytes.split_inclusive(|byte| *byte == b'\n') {
        if in_headers {
            if let Some(spans) = pgn::tag_value_spans(raw_line) {
                if !spans.iter().any(|span| matches(raw_line, span)) {
                    result.extend_from_slice(raw_line);
                    continue;
                }
                // The changed line is rebuilt piece by piece, each value decoded on its own (the
                // importer's grain), so a line mixing a UTF-8 value with a Windows-1252 value keeps
                // both readable and a leading byte-order mark stays as it is.
                let mut offset = 0;
                for span in spans {
                    let between =
                        super::super::decode_pgn_text(&raw_line[offset..span.value.start]);
                    result.extend_from_slice(between.as_bytes());
                    if matches(raw_line, &span) {
                        for byte in to.bytes() {
                            if matches!(byte, b'\\' | b'"') {
                                result.push(b'\\');
                            }
                            result.push(byte);
                        }
                    } else {
                        let value = super::super::decode_pgn_text(&raw_line[span.value.clone()]);
                        result.extend_from_slice(value.as_bytes());
                    }
                    offset = span.value.end;
                }
                let rest = super::super::decode_pgn_text(&raw_line[offset..]);
                result.extend_from_slice(rest.as_bytes());
                continue;
            }
            if !raw_line.starts_with(b"%") && !raw_line.iter().all(u8::is_ascii_whitespace) {
                in_headers = false;
            }
        }
        result.extend_from_slice(raw_line);
    }
    Ok(result)
}

#[tauri::command]
#[specta::specta]
pub async fn rebuild_linked_collection(
    collection: String,
    force: bool,
    state: tauri::State<'_, AppState>,
) -> Result<CollectionDescriptor, Error> {
    let operation = state.operations.accept("rebuild_linked_collection")?;
    let cancellation = operation.token();
    let authority = state.pgn_path_authority.clone();
    crate::infra::operations::run_native_operation(
        operation,
        "rebuild_linked_collection",
        async move {
            BLOCKING_GATEWAY
                .spawn_cancellable(cancellation, move |token| {
                    let service = authority.collections()?.ok_or_else(|| {
                        Error::Conflict("linked collections are unavailable".into())
                    })?;
                    let id = Uuid::parse_str(&collection)
                        .map_err(|_| Error::InvalidInput("invalid collection identity".into()))?;
                    let record = service.record(id, token)?;
                    let target = service.target(&record)?;
                    if force {
                        // A running rebuild holds this lock, and `describe` starts the next one.
                        crate::infra::blocking::give_back_short_work_permit();
                        service
                            .repository
                            .with_write_lock_cancellable(&target, token, || {
                                let mut db = service
                                    .repository
                                    .initialization_connection(&target, Some(token))?;
                                if has_info_table(&mut db)? {
                                    sql_query("DELETE FROM Info WHERE Name='LinkedGeneration'")
                                        .execute(&mut *db)?;
                                }
                                service.search_cache.invalidate_database(&target);
                                Ok(())
                            })?;
                    }
                    service.describe(&authority, &record, token)
                })
                .await
        },
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn reselect_linked_collection(
    collection: String,
    workspace: FileWorkspaceHandle,
    source: FileWorkspaceHandle,
    state: tauri::State<'_, AppState>,
) -> Result<CollectionDescriptor, Error> {
    let operation = state.operations.accept("reselect_linked_collection")?;
    let cancellation = operation.token();
    let authority = state.pgn_path_authority.clone();
    let mutation = Arc::clone(&state.workspace_mutation);
    crate::infra::operations::run_native_operation(
        operation,
        "reselect_linked_collection",
        async move {
            let service = authority
                .collections()?
                .ok_or_else(|| Error::Conflict("linked collections are unavailable".into()))?;
            let id = Uuid::parse_str(&collection)
                .map_err(|_| Error::InvalidInput("invalid collection identity".into()))?;
            let prepare_service = Arc::clone(&service);
            let mut record = BLOCKING_GATEWAY
                .spawn_cancellable(cancellation.clone(), move |token| {
                    let record = prepare_service.record(id, token)?;
                    Ok(record)
                })
                .await?;
            let edit_owner = service.pgn_repository.collection_edit_lock(id)?;
            #[cfg(test)]
            service.pgn_repository.notify_edit_lock_wait()?;
            let _edit_owner = tokio::select! {
                guard = edit_owner.lock() => guard,
                _ = cancellation.cancelled() => return Err(Error::Cancellation),
            };
            #[cfg(test)]
            service.pgn_repository.notify_edit_lock_acquired()?;
            let worker_service = Arc::clone(&service);
            BLOCKING_GATEWAY
                .spawn_cancellable(cancellation, move |token| {
                    let service = worker_service;
                    let captured = record.binding();
                    service.validate_captured_binding(&captured, token)?;
                    if record.file != source || record.workspace != workspace {
                        service.validate_reselection_batch(&authority, &record, token)?;
                    }
                    let (listing, _) = crate::file_workspace::lock_and_collect_tree_entries(
                        &authority, &mutation, &workspace, token,
                    )?;
                    let mut metadata =
                        selected_metadata(&listing.entries, &source).ok_or_else(|| {
                            Error::InvalidInput(
                                "selected source is not a file in this workspace".into(),
                            )
                        })?;
                    CollectionService::state(&mut *service.lock(token)?)?
                        .replaceable_owner(id, &source)?;
                    metadata.file_type = record.purpose.clone();
                    crate::file_workspace::write_workspace_file_metadata_blocking(
                        workspace.clone(),
                        source.clone(),
                        metadata,
                        &authority,
                        &mutation,
                        token,
                    )?;
                    crate::version_history::record_file_metadata(
                        &service.pgn_repository,
                        &authority,
                        &source,
                    );
                    let locator = relative_locator(&authority, &workspace, &source)?;
                    record.bind_source(&authority, source);
                    record.workspace = workspace;
                    record.locator = locator;
                    record.trash_locator.clear();
                    record.identity = CollectionService::snapshot(&record, &authority)?
                        .identity
                        .pair();
                    let mut guard = service.lock(token)?;
                    let mut registry = CollectionService::state(&mut guard)?.clone();
                    let replaced = registry.replaceable_owner(id, &record.file)?.cloned();
                    if let Some(replaced) = &replaced {
                        registry.records.retain(|prior| prior.id != replaced.id);
                    }
                    let current = registry
                        .records
                        .iter_mut()
                        .find(|prior| prior.id == id)
                        .ok_or(Error::StaleGame)?;
                    if current.binding() != captured {
                        return Err(Error::StaleGame);
                    }
                    if current.file != record.file || current.workspace != record.workspace {
                        current.source_epoch =
                            current.source_epoch.checked_add(1).ok_or_else(|| {
                                Error::ResourceLimit("collection source generation overflow".into())
                            })?;
                        if let Some(pending) = &mut current.pending {
                            pending.clear_preparation();
                        }
                    }
                    current.file = record.file;
                    current.source_key = record.source_key;
                    current.key_released = record.key_released;
                    current.place_released = record.place_released;
                    current.workspace = record.workspace;
                    current.locator = record.locator;
                    current.identity = record.identity;
                    record = current.clone();
                    registry.claim(&authority, id);
                    service.save(&mut guard, registry)?;
                    drop(guard);
                    if let Some(replaced) = &replaced {
                        service.discard_replaced_index(replaced, token);
                    }
                    service.describe(&authority, &record, token)
                })
                .await
        },
    )
    .await
}

/// Removes the Library entry of a linked collection whose file was deleted outside Studio.
#[tauri::command]
#[specta::specta]
pub async fn remove_missing_collection(
    collection: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), Error> {
    let operation = state.operations.accept("remove_missing_collection")?;
    let cancellation = operation.token();
    let authority = state.pgn_path_authority.clone();
    crate::infra::operations::run_native_operation(
        operation,
        "remove_missing_collection",
        async move {
            BLOCKING_GATEWAY
                .spawn_cancellable(cancellation, move |token| {
                    let service = authority.collections()?.ok_or_else(|| {
                        Error::Conflict("linked collections are unavailable".into())
                    })?;
                    let id = Uuid::parse_str(&collection)
                        .map_err(|_| Error::InvalidInput("invalid collection identity".into()))?;
                    service.remove_missing(&authority, id, token)
                })
                .await
        },
    )
    .await
}
