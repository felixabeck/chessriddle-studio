use super::*;
use crate::infra::path_authority::Place;
use rusqlite::OptionalExtension;
use std::collections::BTreeMap;

/// One game read with every comment that holds nothing but a `[%clk …]` command left out of its
/// digest. Two copies with the same digest differ only in those clock comments: the same headers
/// in the same order, moves, variations, NAGs, other comments and result.
#[derive(Default)]
struct ClockFreeGame {
    digest: Sha256,
    clocks: bool,
}

impl ClockFreeGame {
    fn token(&mut self, kind: u8, bytes: &[u8]) {
        self.digest.update([kind]);
        self.digest.update((bytes.len() as u64).to_le_bytes());
        self.digest.update(bytes);
    }
}

/// A comment such as Lichess's ` [%clk 0:03:00] `: one clock command and nothing else.
fn is_clock_comment(comment: &[u8]) -> bool {
    comment
        .trim_ascii()
        .strip_prefix(b"[%clk ")
        .and_then(|rest| rest.strip_suffix(b"]"))
        .map(<[u8]>::trim_ascii)
        .is_some_and(|time| {
            !time.is_empty()
                && time
                    .iter()
                    .all(|byte| byte.is_ascii_digit() || matches!(byte, b':' | b'.'))
        })
}

impl Visitor for ClockFreeGame {
    type Result = (String, bool);

    fn header(&mut self, key: &[u8], value: RawHeader<'_>) {
        self.token(b'h', key);
        self.token(b'v', value.as_bytes());
    }

    fn end_headers(&mut self) -> Skip {
        Skip(false)
    }

    fn san(&mut self, san: SanPlus) {
        self.token(b's', san.to_string().as_bytes());
    }

    fn nag(&mut self, nag: Nag) {
        self.token(b'n', nag.to_string().as_bytes());
    }

    fn comment(&mut self, comment: pgn_reader::RawComment<'_>) {
        if is_clock_comment(comment.as_bytes()) {
            self.clocks = true;
        } else {
            self.token(b'c', comment.as_bytes());
        }
    }

    fn unvisited(&mut self, kind: pgn_reader::UnvisitedKind, text: &[u8]) {
        self.token(
            match kind {
                pgn_reader::UnvisitedKind::LineComment => b';',
                pgn_reader::UnvisitedKind::Discarded => b'd',
            },
            text,
        );
    }

    fn begin_variation(&mut self) -> Skip {
        self.token(b'(', b"");
        Skip(false)
    }

    fn end_variation(&mut self) {
        self.token(b')', b"");
    }

    fn outcome(&mut self, outcome: Option<shakmaty::Outcome>) {
        let outcome = outcome.map_or_else(|| "*".to_owned(), |outcome| outcome.to_string());
        self.token(b'o', outcome.as_bytes());
    }

    fn end_game(&mut self) -> Self::Result {
        let digest = std::mem::take(&mut self.digest);
        (
            format!("{:x}", digest.finalize()),
            std::mem::take(&mut self.clocks),
        )
    }
}

/// `(clock-free digest, has clock comments)` of one indexed game; no digest when the bytes do
/// not read as one game.
fn clock_columns(bytes: &[u8]) -> (Option<String>, bool) {
    match BufferedReader::new(bytes).read_game(&mut ClockFreeGame::default()) {
        Ok(Some((digest, clocks))) => (Some(digest), clocks),
        _ => (None, false),
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct PendingBatch {
    pub(super) id: Uuid,
    pub(super) source: FileWorkspaceHandle,
    #[serde(default)]
    pub(super) owned_source: Option<FileWorkspaceHandle>,
    source_revision: String,
    identity: Option<(u64, u64)>,
    #[serde(default)]
    prepared_generation: Option<String>,
    #[serde(default)]
    result_digest: Option<String>,
    #[serde(default)]
    pub(super) completed: bool,
    #[serde(default)]
    pub(super) coverage: Option<ProviderDownload>,
}

impl PendingBatch {
    /// Whether a source with this digest already holds the batch.
    pub(super) fn published(&self, source_digest: &str) -> bool {
        self.result_digest.as_deref() == Some(source_digest)
    }

    pub(super) fn clear_preparation(&mut self) {
        self.prepared_generation = None;
        self.result_digest = None;
    }
}

#[derive(Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AppendOutcome {
    pub appended: i32,
    pub committed: bool,
    pub index_ready: bool,
    pub durability_confirmed: bool,
}

pub(super) fn batch_error(error: rusqlite::Error) -> Error {
    log::warn!("collection membership projection failed: {error}");
    Error::Conflict("collection membership could not be checked".into())
}

pub(super) fn conflict() -> Error {
    Error::Conflict("game identities require reconciliation, the collection and downloaded batch have been preserved".into())
}

/// One downloaded game in the temporary `Batch` table; `settled` says that its ID alone decides:
/// a stored game carries it, or an earlier download delivered the game and the user deleted it.
struct BatchGame {
    id: Option<String>,
    fingerprint: String,
    clock_free: Option<String>,
    clocked: bool,
    settled: bool,
}

/// Membership is derived again under the PGN edit owner. The temporary SQLite projection and
/// range scanner retain at most one bounded game body, independent of collection byte size.
///
/// A downloaded game whose provider ID is written in a stored game is present, whatever the user
/// changed in that copy: the edit stays and nothing is appended (d-20261222-10). Only a stored
/// game without an ID of its own is matched by its content and by the identity evidence.
///
/// A provider download leaves out a game the account's downloads delivered before and the user
/// deleted since (`delivered`).
///
/// A downloaded game already present replaces its stored copy in place when the stored copy has
/// no clock comments, the download has them, and the two differ in nothing else (d-20261129-25).
/// A copy the user annotated or edited differs in more and is kept as it is.
fn append_absent(
    source: &mut crate::infra::inode_ownership::OwnedFile,
    ranges: &[pgn::GameRange],
    batch: &mut crate::infra::inode_ownership::OwnedFile,
    batch_ranges: &[pgn::GameRange],
    target: &mut File,
    context: (&CollectionService, &Record, &str),
    cancellation: &CancellationToken,
) -> Result<i32, Error> {
    let (service, record, generation) = context;
    let account = record.account.as_ref();
    if account.is_none() {
        pgn::copy_range(source, target, 0, source.metadata()?.len(), cancellation)?;
        let mut appended = 0i32;
        for range in batch_ranges {
            cancellation_check(cancellation)?;
            append_range(batch, target, *range, cancellation)?;
            appended = appended
                .checked_add(1)
                .ok_or_else(|| Error::ResourceLimit("batch has too many games".into()))?;
        }
        return Ok(appended);
    }
    let mut membership = legacy::open(service, record)?;
    let binding = legacy::binding(record)?;
    let pending = record.pending.as_ref().ok_or_else(conflict)?;
    // Only a provider download leaves deleted games out. A file the user picks to append is their
    // own choice and may bring one back.
    let provider_download = pending.coverage.is_some();
    membership.execute_batch("CREATE TEMP TABLE Source(Ordinal INTEGER PRIMARY KEY,ID TEXT,Fingerprint TEXT NOT NULL,Stamp TEXT NOT NULL,LegacyFingerprint TEXT NOT NULL,ClockFree TEXT,Clocked INTEGER NOT NULL); CREATE INDEX SourceID ON Source(ID); CREATE INDEX SourceFingerprint ON Source(Fingerprint); CREATE INDEX SourceLegacyFingerprint ON Source(LegacyFingerprint); CREATE INDEX SourceClockFree ON Source(ClockFree); CREATE TEMP TABLE Batch(Ordinal INTEGER PRIMARY KEY,ID TEXT,Fingerprint TEXT NOT NULL,LegacyFingerprint TEXT NOT NULL,ClockFree TEXT,Clocked INTEGER NOT NULL,Settled INTEGER NOT NULL); CREATE INDEX BatchID ON Batch(ID); CREATE INDEX BatchFingerprint ON Batch(Fingerprint); CREATE INDEX BatchLegacyFingerprint ON Batch(LegacyFingerprint); CREATE TEMP TABLE Seen(ID TEXT PRIMARY KEY,Fingerprint TEXT NOT NULL);").map_err(batch_error)?;
    let transaction = membership.transaction().map_err(batch_error)?;
    if let Some(account) = account {
        delivered::begin_merge(&transaction, &binding)?;
        transaction
            .execute_batch("CREATE TEMP TABLE Written(ID TEXT PRIMARY KEY);")
            .map_err(batch_error)?;
        for (ordinal, range) in ranges.iter().enumerate() {
            cancellation_check(cancellation)?;
            let (bytes, game) = identity_range(source, *range, Some(account), cancellation)?;
            let id = readable_provider_game_id(&bytes, account)?;
            if let Some(id) = &id {
                transaction
                    .execute("INSERT OR IGNORE INTO Written VALUES(?)", [id])
                    .map_err(batch_error)?;
            }
            // A stored game without players, date or start time (one the user saved here by hand)
            // cannot be compared with a download. Like an unreadable one it is passed over, so it
            // never blocks the account's downloads; its bytes stay as they are.
            let comparable = game.and_then(|game| {
                linked_semantic_fingerprint(&game, account)
                    .ok()
                    .map(|fingerprint| (game, fingerprint))
            });
            let Some((game, fingerprint)) = comparable else {
                continue;
            };
            let (clock_free, clocked) = clock_columns(&bytes);
            transaction
                .execute(
                    "INSERT INTO Source VALUES(?,?,?,?,?,?,?)",
                    rusqlite::params![
                        ordinal as i64,
                        id,
                        fingerprint,
                        pgn::game_stamp(&bytes),
                        legacy_semantic_fingerprint(&game, account),
                        clock_free,
                        clocked
                    ],
                )
                .map_err(batch_error)?;
        }
        legacy::revalidate_source(&transaction, account, &binding, generation)?;
        let mut skipped = 0usize;
        for (ordinal, range) in batch_ranges.iter().enumerate() {
            cancellation_check(cancellation)?;
            let (bytes, game) = identity_range(batch, *range, Some(account), cancellation)?;
            let Some(game) = game else {
                skipped += 1;
                continue;
            };
            let id = provider_game_id(&bytes, account)?;
            let mut settled: bool = transaction
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM Written WHERE ID=?1)",
                    [&id],
                    |row| row.get(0),
                )
                .map_err(batch_error)?;
            if let Some(id) = id.as_ref().filter(|_| !settled && provider_download) {
                settled = delivered::contains_id(&transaction, account, id)?;
            }
            let fingerprint = match linked_semantic_fingerprint(&game, account) {
                Ok(fingerprint) => fingerprint,
                // Settled by its ID; without a fingerprint it has no clocks to hand over either.
                Err(_) if settled => continue,
                Err(error) => return Err(error),
            };
            let (clock_free, clocked) = clock_columns(&bytes);
            transaction
                .execute(
                    "INSERT INTO Batch VALUES(?,?,?,?,?,?,?)",
                    rusqlite::params![
                        ordinal as i64,
                        id,
                        fingerprint,
                        legacy_semantic_fingerprint(&game, account),
                        clock_free,
                        clocked,
                        settled
                    ],
                )
                .map_err(batch_error)?;
        }
        if skipped != 0 {
            log::info!(
                "collection {} pending batch {} skipped {} unindexable batch games",
                record.id,
                pending.id,
                skipped
            );
        }
        // One download never holds two contents under one ID. A legacy occurrence cannot be
        // assigned between distinct known IDs, and conflicting evidence for a known ID that no
        // stored game carries is never resolved by arrival order or timestamp.
        legacy::check_affected_evidence(&transaction, account)?;
        let ambiguous: i64 = transaction.query_row("SELECT (SELECT count(*) FROM (SELECT ID FROM Batch WHERE ID IS NOT NULL GROUP BY ID HAVING count(DISTINCT Fingerprint)>1)) + (SELECT count(*) FROM (SELECT Fingerprint FROM Source WHERE ID IS NULL AND EXISTS (SELECT 1 FROM Batch WHERE Batch.Fingerprint=Source.Fingerprint AND Batch.ID IS NOT NULL AND Batch.Settled=0) GROUP BY Fingerprint HAVING count(*)>1)) + (SELECT count(*) FROM (SELECT Batch.Fingerprint FROM Batch JOIN Source ON Batch.Fingerprint=Source.Fingerprint WHERE Source.ID IS NULL AND Batch.Settled=0 GROUP BY Batch.Fingerprint HAVING count(DISTINCT Batch.ID)>1)) + (SELECT count(*) FROM Batch WHERE ID IS NOT NULL AND Settled=0 AND NOT EXISTS (SELECT 1 FROM Source WHERE Source.ID=Batch.ID) AND EXISTS (SELECT 1 FROM Source WHERE Source.Fingerprint=Batch.Fingerprint AND Source.ID IS NULL) AND EXISTS (SELECT 1 FROM Source WHERE Source.Fingerprint=Batch.Fingerprint AND Source.ID IS NOT NULL))", [], |row| row.get(0)).map_err(batch_error)?;
        if ambiguous != 0 {
            return Err(conflict());
        }
    }
    let mut absent_ordinals = Vec::new();
    // Stored game ordinal -> the downloaded game that replaces it, in file order.
    let mut clocked_copies = BTreeMap::<usize, usize>::new();
    for ordinal in 0..batch_ranges.len() {
        cancellation_check(cancellation)?;
        let mut absent = true;
        if account.is_some() {
            let game = transaction
                .query_row(
                    "SELECT ID,Fingerprint,ClockFree,Clocked,Settled FROM Batch WHERE Ordinal=?",
                    [ordinal as i64],
                    |row| {
                        Ok(BatchGame {
                            id: row.get(0)?,
                            fingerprint: row.get(1)?,
                            clock_free: row.get(2)?,
                            clocked: row.get(3)?,
                            settled: row.get(4)?,
                        })
                    },
                )
                .optional()
                .map_err(batch_error)?;
            let Some(BatchGame {
                id,
                fingerprint,
                clock_free,
                clocked,
                settled,
            }) = game
            else {
                continue;
            };
            if settled {
                absent = false;
            } else if let Some(id) = &id {
                // Only an ID restored from the evidence can be in Source here.
                let conflicts: i64 = transaction
                    .query_row(
                        "SELECT count(*) FROM Source WHERE ID=? AND Fingerprint!=?",
                        rusqlite::params![id, fingerprint],
                        |row| row.get(0),
                    )
                    .map_err(batch_error)?;
                if conflicts != 0 {
                    return Err(conflict());
                }
                let present: i64 = transaction.query_row("SELECT (SELECT count(*) FROM Source WHERE ID=? OR (ID IS NULL AND Fingerprint=?)) + (SELECT count(*) FROM Seen WHERE ID=?)", rusqlite::params![id,fingerprint,id], |row| row.get(0)).map_err(batch_error)?;
                absent = present == 0;
                if !absent {
                    legacy::assign(
                        &transaction,
                        account.ok_or_else(conflict)?,
                        &binding,
                        generation,
                        id,
                        &fingerprint,
                    )?;
                }
                transaction
                    .execute(
                        "INSERT OR IGNORE INTO Seen VALUES(?,?)",
                        rusqlite::params![id, fingerprint],
                    )
                    .map_err(batch_error)?;
            } else {
                let (present, incoming): (i64,i64) = transaction.query_row("SELECT (SELECT count(*) FROM Source WHERE Fingerprint=?),(SELECT count(*) FROM Batch WHERE Fingerprint=?)", rusqlite::params![fingerprint,fingerprint], |row| Ok((row.get(0)?,row.get(1)?))).map_err(batch_error)?;
                if incoming > 1 {
                    return Err(conflict());
                }
                absent = present == 0;
            }
            if absent && provider_download {
                absent = !delivered::contains_content(
                    &transaction,
                    account.ok_or_else(conflict)?,
                    &fingerprint,
                )?;
            }
            if !absent && clocked {
                if let Some(clock_free) = &clock_free {
                    // The same identity that found the game present, narrowed to stored copies
                    // without clocks whose content is otherwise this download's.
                    let mut statement = transaction
                        .prepare_cached("SELECT Ordinal FROM Source WHERE Clocked=0 AND ClockFree=?3 AND (CASE WHEN ?1 IS NULL THEN Fingerprint=?2 ELSE (ID=?1 OR (ID IS NULL AND Fingerprint=?2)) END)")
                        .map_err(batch_error)?;
                    let stored = statement
                        .query_map(rusqlite::params![id, fingerprint, clock_free], |row| {
                            row.get::<_, i64>(0)
                        })
                        .map_err(batch_error)?;
                    for stored in stored {
                        let stored = usize::try_from(stored.map_err(batch_error)?)
                            .map_err(|_| conflict())?;
                        clocked_copies.entry(stored).or_insert(ordinal);
                    }
                }
            }
        }
        if absent {
            absent_ordinals.push(ordinal);
        }
    }
    let size = source.metadata()?.len();
    let mut position = 0;
    for (&stored, &download) in &clocked_copies {
        let stored = ranges.get(stored).ok_or_else(conflict)?;
        let download = batch_ranges.get(download).ok_or_else(conflict)?;
        pgn::copy_range(source, target, position, stored.start, cancellation)?;
        pgn::copy_range(batch, target, download.start, download.end, cancellation)?;
        // The batch's last game may end at EOF without a newline; the next stored game must
        // still start on a line of its own, or the scanner reads both as one game.
        if stored.end < size && !range_ends_with_newline(batch, download)? {
            target.write_all(b"\n")?;
        }
        position = stored.end;
    }
    pgn::copy_range(source, target, position, size, cancellation)?;
    if !clocked_copies.is_empty() {
        log::info!(
            "collection {} gave {} stored games the clock comments of their download",
            record.id,
            clocked_copies.len()
        );
    }
    let mut appended = 0i32;
    for ordinal in absent_ordinals {
        let range = batch_ranges.get(ordinal).ok_or_else(conflict)?;
        append_range(batch, target, *range, cancellation)?;
        appended = appended
            .checked_add(1)
            .ok_or_else(|| Error::ResourceLimit("batch has too many games".into()))?;
    }
    if let Some(account) = account {
        legacy::remember_source_fingerprints(&transaction, account)?;
        delivered::record_merge(&transaction, account, &binding, pending.id)?;
    }
    transaction.commit().map_err(batch_error)?;
    crate::infra::fs::sync_file(service.root.descriptor())?;
    Ok(appended)
}

fn range_ends_with_newline(
    file: &mut (impl Read + Seek),
    range: &pgn::GameRange,
) -> Result<bool, Error> {
    let Some(last) = range.end.checked_sub(1).filter(|last| *last >= range.start) else {
        return Ok(false);
    };
    file.seek(SeekFrom::Start(last))?;
    let mut byte = [0];
    file.read_exact(&mut byte)?;
    Ok(byte[0] == b'\n')
}

fn append_range(
    batch: &mut crate::infra::inode_ownership::OwnedFile,
    target: &mut File,
    range: pgn::GameRange,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    target.write_all(b"\n\n")?;
    pgn::copy_range(batch, target, range.start, range.end, cancellation)
}

impl CollectionService {
    pub(super) fn validate_reselection_batch(
        &self,
        authority: &SharedPathAuthority,
        record: &Record,
        token: &CancellationToken,
    ) -> Result<(), Error> {
        let current = self.record(record.id, token)?;
        if let Some(expected) = current
            .pending
            .as_ref()
            .and_then(|pending| pending.result_digest.as_ref())
        {
            // A deleted file has no committed batch left to recover.
            if source_is_deleted(authority, &current) {
                return Ok(());
            }
            let mut source = Self::snapshot(record, authority)?.file;
            if digest_file(&mut source, token)? == *expected {
                return Err(Error::Conflict(
                    "finish recovery of the committed batch before selecting another source".into(),
                ));
            }
        }
        Ok(())
    }

    fn set_pending(
        &self,
        collection: Uuid,
        pending: Option<PendingBatch>,
        cancellation: &CancellationToken,
    ) -> Result<(), Error> {
        let mut guard = self.lock(cancellation)?;
        let mut registry = Self::state(&mut guard)?.clone();
        if registry.inactive_migration_index(collection) {
            return Err(Error::StaleGame);
        }
        let record = registry
            .records
            .iter_mut()
            .find(|record| record.id == collection)
            .ok_or(Error::StaleGame)?;
        record.pending = pending;
        self.save(&mut guard, registry)
    }

    pub(super) fn stage_batch(
        &self,
        authority: &SharedPathAuthority,
        collection: Uuid,
        source: FileWorkspaceHandle,
        cancellation: &CancellationToken,
    ) -> Result<PendingBatch, Error> {
        self.require_active(collection, cancellation)?;
        let staging = self.batch_locks.lease(collection);
        let _staging = staging.lock_cancellable(cancellation)?;
        let snapshot =
            authority.with_paths(&[Place::Stored(source.path_ref())], |authority| {
                authority
                    .resolve(source.path_ref(), PathOperation::ReadPgn, &[])?
                    .pgn_snapshot()
            })??;
        let prior = self.record(collection, cancellation)?.pending;
        if let Some(pending) = &prior {
            let leaf = format!("{}-batch.pgn", pending.id);
            let owned_input = self
                .internal_file(authority, &leaf, vec![PathOperation::ReadPgn])
                .ok()
                .map(FileWorkspaceHandle::new)
                .as_ref()
                == Some(&source);
            if !owned_input
                && (pending.source != source
                    || pending.source_revision != pgn::revision_string(&snapshot))
            {
                return Err(Error::Conflict("another batch needs recovery before this input can be appended, both inputs have been preserved".into()));
            }
            if pending.completed {
                return Ok(pending.clone());
            }
            match entry_identity_at(self.root.descriptor(), OsStr::new(&leaf), false) {
                Ok(identity) if Some(identity) == pending.identity => return Ok(pending.clone()),
                Ok(_) => {
                    return Err(Error::Conflict(
                        "pending batch ownership cannot be confirmed".into(),
                    ))
                }
                Err(error) if error.is_missing_entry() && !pending.completed => {}
                Err(error) => return Err(error),
            }
        }
        let receipt = CollectionService::state(&mut *self.lock(cancellation)?)?
            .downloads
            .iter()
            .find(|receipt| {
                receipt.file == source && receipt.revision == pgn::revision_string(&snapshot)
            })
            .cloned();
        if receipt.as_ref().is_some_and(|receipt| {
            self.record(collection, cancellation)
                .map(|record| record.account.as_ref() != Some(&receipt.account))
                .unwrap_or(true)
        }) {
            return Err(Error::Conflict(
                "provider batch belongs to another account collection".into(),
            ));
        }
        let mut pending = prior.unwrap_or_else(|| PendingBatch {
            id: Uuid::new_v4(),
            source,
            owned_source: None,
            source_revision: pgn::revision_string(&snapshot),
            identity: None,
            prepared_generation: None,
            result_digest: None,
            completed: false,
            coverage: receipt,
        });
        self.set_pending(collection, Some(pending.clone()), cancellation)?;
        let mut bytes = snapshot.file.try_clone()?;
        let size = snapshot.revision.size;
        let leaf = format!("{}-batch.pgn", pending.id);
        let installed = crate::infra::fs::atomic_create_at_identified_with_precommit(
            self.root.descriptor(),
            OsStr::new(&leaf),
            crate::infra::fs::NewEntryAccess::Private,
            || {
                if snapshot.current_revision()? != snapshot.revision {
                    return Err(Error::StaleGame);
                }
                cancellation_check(cancellation)
            },
            |file| {
                pgn::copy_range(&mut bytes, file, 0, size, cancellation)?;
                pending.identity = Some(authority::opened_file_identity(file)?);
                self.set_pending(collection, Some(pending.clone()), cancellation)
            },
        )?;
        require_durable(
            installed.outcome,
            crate::error::DurabilityStage::NativeExport,
        )?;
        pending.owned_source = Some(FileWorkspaceHandle::new(self.internal_file(
            authority,
            &leaf,
            vec![PathOperation::ReadPgn],
        )?));
        self.set_pending(collection, Some(pending.clone()), cancellation)?;
        Ok(pending)
    }

    pub(crate) async fn append_batch(
        self: Arc<Self>,
        authority: SharedPathAuthority,
        collection: Uuid,
        source: FileWorkspaceHandle,
        cancellation: CancellationToken,
    ) -> Result<AppendOutcome, Error> {
        let service = Arc::clone(&self);
        let native_authority = authority.clone();
        let (record, pending, batch_snapshot, batch_ranges, generation, already_committed) = BLOCKING_GATEWAY.spawn_cancellable(cancellation.clone(), move |token| {
            let pending = service.stage_batch(&native_authority, collection, source, token)?;
            let record = service.record(collection, token)?;
            #[cfg(test)]
            if let Some(hook) = service.append_admission_hook.lock().unwrap().clone() { hook.notify_and_wait(); }
            if pending.completed { return Ok((record, pending, None, Arc::<[pgn::GameRange]>::from([]), String::new(), true)); }
            let leaf = format!("{}-batch.pgn", pending.id);
            if Some(entry_identity_at(service.root.descriptor(), OsStr::new(&leaf), false)?) != pending.identity { return Err(Error::Conflict("pending batch ownership cannot be confirmed".into())); }
            let handle = FileWorkspaceHandle::new(service.internal_file(&native_authority, &leaf, vec![PathOperation::ReadPgn])?);
            let snapshot = native_authority.with_paths(&[Place::Stored(handle.path_ref())], |authority| authority.resolve(handle.path_ref(), PathOperation::ReadPgn, &[])?.pgn_snapshot())??;
            let (_, ranges) = pgn::scan_current_blocking(snapshot, &service.pgn_repository, token)?;
            let snapshot = native_authority.with_paths(&[Place::Stored(handle.path_ref())], |authority| authority.resolve(handle.path_ref(), PathOperation::ReadPgn, &[])?.pgn_snapshot())??;
            let current = CollectionService::snapshot(&record, &native_authority)?;
            let generation = pgn::revision_string(&current);
            let already_committed = pending.completed || pending.result_digest.as_ref().map(|expected| digest_file(&mut current.file.try_clone()?, token).map(|actual| actual == *expected)).transpose()?.unwrap_or(false);
            if !already_committed && record.account.is_none() && pending.prepared_generation.as_ref().is_some_and(|expected| *expected != generation) {
                return Err(Error::Conflict("the collection changed during an unfinished append, both versions require reconciliation".into()));
            }
            Ok((record, pending, Some(snapshot), ranges, generation, already_committed))
        }).await?;
        if already_committed {
            let owner = self.pgn_repository.collection_edit_lock(collection)?;
            let _owner = tokio::select! {
                guard = owner.lock() => guard,
                _ = cancellation.cancelled() => return Err(Error::Cancellation),
            };
            let service = Arc::clone(&self);
            let batch_id = pending.id;
            #[cfg(test)]
            let injector = self.pgn_repository.atomic_file_injector()?;
            let completion = BLOCKING_GATEWAY
                .spawn_cancellable(CancellationToken::new(), move |token| {
                    #[cfg(test)]
                    let _fault = injector.map(crate::infra::fs::install_test_atomic_file_injector);
                    service.validate_binding(&authority, &record.file, &Some(record.binding()))?;
                    if let Some(expected) = &pending.result_digest {
                        let mut source = Self::snapshot(&record, &authority)?.file;
                        if digest_file(&mut source, token)? != *expected {
                            return Err(Error::StaleGame);
                        }
                    }
                    authority
                        .with_paths(&[Place::Stored(record.file.path_ref())], |authority| {
                            authority.confirm_collection_source_durability(&record.file)
                        })??;
                    delivered::confirm(&service, collection, pending.id, token)?;
                    Ok(service
                        .refresh(&authority, collection, token)
                        .and_then(|_| {
                            service.finish_pending(&authority, collection, pending, token)
                        }))
                })
                .await;
            let durability_confirmed = completion.is_ok();
            let completion = completion.and_then(std::convert::identity);
            let index_ready = completion.is_ok();
            if let Err(error) = completion {
                log::warn!("collection {collection} batch {batch_id} committed recovery remains unconfirmed: {}", error.diagnostic());
            }
            return Ok(AppendOutcome {
                appended: 0,
                committed: true,
                index_ready,
                durability_confirmed,
            });
        }
        let resolved = authority
            .with_paths(&[Place::Stored(record.file.path_ref())], |authority| {
                authority.resolve(record.file.path_ref(), PathOperation::WritePgn, &[])
            })??;
        let binding = record.binding();
        let batch_snapshot = batch_snapshot
            .ok_or_else(|| Error::Conflict("pending batch has no readable input".into()))?;
        let mut prepared = pending.clone();
        prepared.prepared_generation = Some(generation.clone());
        let prepared_generation = generation.clone();
        let prepared_service = Arc::clone(&self);
        let result = pgn::transform_file_core(
            resolved,
            generation,
            self.pgn_repository.clone(),
            pgn::PgnCapabilityRebind::new(authority.clone(), &record.file).qualified(binding),
            cancellation.clone(),
            pgn::WholeFileVersion::Edit,
            move |source, ranges, target, token| {
                #[cfg(test)]
                let _fault = prepared_service
                    .batch_preparation_injector
                    .lock()
                    .unwrap()
                    .clone()
                    .map(crate::infra::fs::install_test_atomic_file_injector);
                let mut batch = batch_snapshot.file;
                let appended = append_absent(
                    source,
                    ranges,
                    &mut batch,
                    &batch_ranges,
                    target,
                    (&prepared_service, &record, &prepared_generation),
                    token,
                )?;
                prepared.result_digest = Some(digest_file(target, token)?);
                prepared_service.set_pending(collection, Some(prepared), token)?;
                Ok(appended)
            },
        )
        .await;
        let (appended, durability_confirmed) = match result {
            Ok(appended) => (appended, true),
            Err(Error::CommittedDurabilityUncertain(
                stage @ (crate::error::DurabilityStage::PgnEdit
                | crate::error::DurabilityStage::PgnCapabilityRebind
                | crate::error::DurabilityStage::PgnCacheInvalidation
                | crate::error::DurabilityStage::CollectionIndexRefresh),
            )) => {
                // The later stages are reported only for a file that is durably replaced. After
                // `PgnEdit` a crash may bring the old file back, without the batch's games.
                if !matches!(stage, crate::error::DurabilityStage::PgnEdit) {
                    let service = Arc::clone(&self);
                    let batch_id = pending.id;
                    let confirmed = BLOCKING_GATEWAY
                        .spawn_cancellable(CancellationToken::new(), move |token| {
                            delivered::confirm(&service, collection, batch_id, token)
                        })
                        .await;
                    if let Err(error) = confirmed {
                        log::warn!("collection {collection} batch {batch_id} delivery record remains unconfirmed: {}", error.diagnostic());
                    }
                }
                return Ok(AppendOutcome {
                    appended: 0,
                    committed: true,
                    index_ready: false,
                    durability_confirmed: false,
                });
            }
            Err(error) => return Err(error),
        };
        // Publication already happened. Cancellation and index errors from here must never tell
        // the caller that no append occurred or trigger an automatic non-idempotent retry.
        let service = Arc::clone(&self);
        let batch_id = pending.id;
        let completion = BLOCKING_GATEWAY
            .spawn_cancellable(CancellationToken::new(), move |token| {
                delivered::confirm(&service, collection, pending.id, token)?;
                service.refresh(&authority, collection, token)?;
                service.finish_pending(&authority, collection, pending, token)
            })
            .await;
        let index_ready = completion.is_ok();
        if let Err(error) = completion {
            log::warn!("collection {collection} batch {batch_id} committed append refresh or cleanup failed: {}", error.diagnostic());
        }
        Ok(AppendOutcome {
            appended,
            committed: true,
            index_ready,
            durability_confirmed,
        })
    }

    pub(super) fn finish_pending(
        &self,
        authority: &SharedPathAuthority,
        collection: Uuid,
        mut pending: PendingBatch,
        cancellation: &CancellationToken,
    ) -> Result<(), Error> {
        let staging = self.batch_locks.lease(collection);
        let _staging = staging.lock_cancellable(cancellation)?;
        match self.record(collection, cancellation)?.pending {
            Some(current) if current.id == pending.id => {}
            None => return Ok(()),
            Some(_) => return Err(Error::StaleGame),
        }
        pending.completed = true;
        self.set_pending(collection, Some(pending.clone()), cancellation)?;
        if let Some(receipt) = &pending.coverage {
            let mut guard = self.lock(cancellation)?;
            let mut registry = Self::state(&mut guard)?.clone();
            let record = registry
                .records
                .iter_mut()
                .find(|record| record.id == collection)
                .ok_or(Error::StaleGame)?;
            if record.account.as_ref() != Some(&receipt.account) {
                return Err(conflict());
            }
            if coverage_cursor_advances_without_gap(receipt.since_ms, record.coverage_cursor_ms) {
                record.coverage_cursor_ms = Some(receipt.through_ms);
                record.coverage_cursor_current = receipt.coverage_cursor_current;
                record.coverage_cursor_clocks = receipt.coverage_cursor_clocks;
            }
            self.save(&mut guard, registry)?;
        }
        let leaf = format!("{}-batch.pgn", pending.id);
        let identity = pending
            .identity
            .ok_or_else(|| Error::Conflict("pending batch has no owned identity".into()))?;
        match remove_entry_at(self.root.descriptor(), OsStr::new(&leaf), identity, false) {
            Ok(()) => {}
            Err(error) if error.is_missing_entry() => {}
            Err(error) => return Err(error),
        }
        if let Some(owned) = &pending.owned_source {
            authority.with_paths(&[Place::Stored(owned.path_ref())], |authority| {
                authority.forget_collection_batch(owned, &self.root, OsStr::new(&leaf), identity)
            })??;
        }
        self.set_pending(collection, None, cancellation)
    }

    pub(super) fn pending_source(
        &self,
        authority: &SharedPathAuthority,
        collection: Uuid,
        cancellation: &CancellationToken,
    ) -> Result<Option<FileWorkspaceHandle>, Error> {
        let Some(pending) = self.record(collection, cancellation)?.pending else {
            return Ok(None);
        };
        if pending.completed {
            self.finish_pending(authority, collection, pending, cancellation)?;
            return Ok(None);
        }
        let leaf = format!("{}-batch.pgn", pending.id);
        match entry_identity_at(self.root.descriptor(), OsStr::new(&leaf), false) {
            Ok(identity) if Some(identity) == pending.identity => {
                let owned = FileWorkspaceHandle::new(self.internal_file(
                    authority,
                    &leaf,
                    vec![PathOperation::ReadPgn],
                )?);
                if pending.owned_source.as_ref() != Some(&owned) {
                    let mut guard = self.lock(cancellation)?;
                    let mut registry = Self::state(&mut guard)?.clone();
                    if let Some(current) = registry
                        .records
                        .iter_mut()
                        .find(|record| record.id == collection)
                        .and_then(|record| record.pending.as_mut())
                        .filter(|current| current.id == pending.id)
                    {
                        current.owned_source = Some(owned.clone());
                        self.save(&mut guard, registry)?;
                    }
                }
                Ok(Some(owned))
            }
            Ok(_) => Err(Error::Conflict(
                "pending batch ownership cannot be confirmed".into(),
            )),
            Err(error) if error.is_missing_entry() => Ok(Some(pending.source)),
            Err(error) => Err(error),
        }
    }
}

pub(super) fn digest_file(
    file: &mut (impl Read + Seek),
    cancellation: &CancellationToken,
) -> Result<String, Error> {
    file.seek(SeekFrom::Start(0))?;
    let mut digest = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        cancellation_check(cancellation)?;
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        digest.update(&buffer[..count]);
    }
    Ok(format!("{:x}", digest.finalize()))
}

pub(crate) async fn append_collection_batch(
    state: &AppState,
    collection: &str,
    source: FileWorkspaceHandle,
    cancellation: CancellationToken,
) -> Result<AppendOutcome, Error> {
    let service = state
        .pgn_path_authority
        .collections()?
        .ok_or_else(|| Error::Conflict("linked collections are unavailable".into()))?;
    let collection = Uuid::parse_str(collection)
        .map_err(|_| Error::InvalidInput("invalid collection ID".into()))?;
    service
        .append_batch(
            state.pgn_path_authority.clone(),
            collection,
            source,
            cancellation,
        )
        .await
}

#[tauri::command]
#[specta::specta]
pub async fn append_collection_games(
    collection: String,
    source: FileWorkspaceHandle,
    state: tauri::State<'_, AppState>,
) -> Result<AppendOutcome, Error> {
    let operation = state.operations.accept("append_collection_games")?;
    let state = state.inner().clone();
    let cancellation = operation.token();
    crate::infra::operations::run_native_operation(
        operation,
        "append_collection_games",
        async move { append_collection_batch(&state, &collection, source, cancellation).await },
    )
    .await
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::path::Path;

    fn game(id: Option<&str>, moves: &str, comment: &str) -> String {
        format!("[Event \"Fixture\"]\n[Site \"Chess.com\"]\n[Date \"2026.10.01\"]\n[UTCTime \"12:00:00\"]\n[White \"Player\"]\n[Black \"Opponent\"]\n[Result \"1-0\"]\n{}[Custom \"kept\"]\n\n1. {moves} {{{comment}}} 1-0\n\n", id.map(|id| format!("[Link \"https://www.chess.com/game/live/{id}\"]\n")).unwrap_or_default())
    }

    fn scanned(
        path: &Path,
    ) -> (
        crate::infra::inode_ownership::OwnedFile,
        Arc<[pgn::GameRange]>,
    ) {
        let mut authority =
            authority::PathAuthority::open(path.with_extension("authority.json"), vec![]).unwrap();
        let handle = authority
            .get_or_create_persistent_file(path, "fixture", vec![PathOperation::ReadPgn])
            .unwrap()
            .id;
        let snapshot = authority
            .resolve(&handle, PathOperation::ReadPgn, &[])
            .unwrap()
            .pgn_snapshot()
            .unwrap();
        let file = snapshot.file.try_clone().unwrap();
        let (_, ranges) = pgn::scan_current_blocking(
            snapshot,
            &PgnRepository::default(),
            &CancellationToken::new(),
        )
        .unwrap();
        (file, ranges)
    }

    fn append_fixture(source: &str, batch: &str) -> (Result<i32, Error>, Vec<u8>) {
        let directory = tempfile::tempdir().unwrap();
        let source_path = directory.path().join("source.pgn");
        let batch_path = directory.path().join("batch.pgn");
        std::fs::write(&source_path, source).unwrap();
        std::fs::write(&batch_path, batch).unwrap();
        let (mut source_file, source_ranges) = scanned(&source_path);
        let (mut batch_file, batch_ranges) = scanned(&batch_path);
        let output_path = directory.path().join("output.pgn");
        let mut output = File::create(&output_path).unwrap();
        let fixture = super::super::tests::Fixture::new();
        fixture.create("source", source, WorkspaceFileType::Game);
        let collection = fixture.list().pop().unwrap();
        fixture.account(&collection.id, "chesscom");
        let mut record = fixture
            .service
            .record(
                Uuid::parse_str(&collection.id).unwrap(),
                &CancellationToken::new(),
            )
            .unwrap();
        record.pending = Some(PendingBatch {
            id: Uuid::new_v4(),
            source: record.file.clone(),
            owned_source: None,
            source_revision: String::new(),
            identity: None,
            prepared_generation: None,
            result_digest: None,
            completed: false,
            coverage: None,
        });
        let result = append_absent(
            &mut source_file,
            &source_ranges,
            &mut batch_file,
            &batch_ranges,
            &mut output,
            (&fixture.service, &record, &collection.generation),
            &CancellationToken::new(),
        );
        drop(output);
        assert_eq!(
            std::fs::read(&source_path).unwrap(),
            source.as_bytes(),
            "source bytes changed before publication"
        );
        assert_eq!(
            std::fs::read(&batch_path).unwrap(),
            batch.as_bytes(),
            "downloaded batch changed during reconciliation"
        );
        (result, std::fs::read(output_path).unwrap())
    }

    #[test]
    fn mixed_identity_overlap_preserves_modified_legacy_annotations() {
        let source = game(None, "e4 e5", "edited by the user");
        let batch = game(Some("123"), "e4 e5", "provider annotation");
        let (result, bytes) = append_fixture(&source, &batch);
        assert_eq!(
            result.unwrap(),
            0,
            "a uniquely compatible legacy occurrence was appended twice"
        );
        assert_eq!(
            bytes,
            source.as_bytes(),
            "overlap replaced the user's annotations or custom headers"
        );
    }

    #[test]
    fn distinct_known_ids_with_identical_semantics_both_survive_and_retry_is_idempotent() {
        let source = game(Some("123"), "e4 e5", "first");
        let batch = game(Some("456"), "e4 e5", "second");
        let (result, bytes) = append_fixture(&source, &batch);
        assert_eq!(
            result.unwrap(),
            1,
            "different provider IDs collapsed by fingerprint"
        );
        let combined = String::from_utf8(bytes).unwrap();
        assert!(combined.starts_with(&source));
        assert!(combined.ends_with(&batch));
        let (result, retried) = append_fixture(&combined, &batch);
        assert_eq!(result.unwrap(), 0, "completed batch was appended again");
        assert_eq!(retried, combined.as_bytes());
    }

    #[test]
    fn ambiguous_legacy_multiplicity_requires_reconciliation_without_losing_versions() {
        let legacy = game(None, "e4 e5", "legacy");
        let (result, _) = append_fixture(
            &format!("{legacy}{legacy}"),
            &game(Some("123"), "e4 e5", "download"),
        );
        assert!(
            matches!(result, Err(Error::Conflict(_))),
            "ambiguous legacy identities were silently assigned"
        );
    }

    #[test]
    fn two_contents_under_one_id_and_incomplete_download_refuse_append() {
        let source = game(Some("123"), "e4 e5", "first");
        for id in ["123", "456"] {
            let batch = format!(
                "{}{}",
                game(Some(id), "e4 e5", "one"),
                game(Some(id), "d4 d5", "two")
            );
            assert!(
                matches!(append_fixture(&source, &batch).0, Err(Error::Conflict(_))),
                "one download with two contents under ID {id} was accepted"
            );
        }
        assert!(matches!(
            append_fixture(&source, &without_start_time(Some("456"), "new")).0,
            Err(Error::Conflict(_))
        ));
    }

    #[test]
    fn edited_stored_game_with_a_written_id_is_present_and_never_blocks_new_games() {
        let download = game(Some("123"), "e4 e5", "download");
        let new = game(Some("456"), "d4 d5", "new");
        let batch = format!("{download}{new}");
        let extended = game(Some("123"), "e4 e5 2. Nf3", "one move further");
        let renamed = download.replace("\"Player\"", "\"Renamed\"");
        for source in [
            extended.clone(),
            renamed.clone(),
            download.replace("2026.10.01", "2026.10.02"),
            // Two stored versions of the same game, one of them edited.
            format!("{download}{extended}"),
            format!("{extended}{renamed}"),
            // Games without an ID beside it, which the download would match by its content.
            format!(
                "{extended}{}{}",
                game(None, "e4 e5", "one"),
                game(None, "e4 e5", "two")
            ),
        ] {
            let (result, bytes) = append_fixture(&source, &batch);
            assert_eq!(result.unwrap(), 1, "{source}");
            let combined = String::from_utf8(bytes).unwrap();
            assert!(combined.starts_with(&source), "the stored bytes changed");
            assert_eq!(combined[source.len()..].trim(), new.trim());
        }
        // A download that names no start time cannot be compared, and need not be.
        let incomplete = format!("{}{new}", without_start_time(Some("123"), "download"));
        assert_eq!(append_fixture(&extended, &incomplete).0.unwrap(), 1);
    }

    #[test]
    fn download_without_an_id_is_present_however_often_it_is_stored() {
        // A game extended by a move is stored again by the next download; once the move is taken
        // back, both stored copies match.
        let stored = game(None, "e4 e5", "stored");
        let source = format!("{stored}{stored}");
        let new = game(None, "d4 d5", "new");
        let batch = format!("{}{new}", game(None, "e4 e5", "download"));
        let (result, bytes) = append_fixture(&source, &batch);
        assert_eq!(result.unwrap(), 1);
        let combined = String::from_utf8(bytes).unwrap();
        assert!(combined.starts_with(&source));
        assert_eq!(combined[source.len()..].trim(), new.trim());
    }

    fn without_start_time(id: Option<&str>, comment: &str) -> String {
        game(id, "e4 e5", comment).replace("[UTCTime \"12:00:00\"]\n", "")
    }

    #[test]
    fn stored_game_without_start_time_never_blocks_downloads() {
        // Chess.com's single-game endpoint names no start time; saved here by hand, such a game
        // used to refuse every later download of the account.
        let saved = without_start_time(None, "saved by hand");
        let download = game(Some("456"), "d4 d5", "download");
        let (result, bytes) = append_fixture(&saved, &download);
        assert_eq!(result.unwrap(), 1);
        let combined = String::from_utf8(bytes).unwrap();
        assert!(combined.starts_with(&saved), "the saved game changed");
        assert!(combined.ends_with(&download));
        // Its own provider ID still says that the game is there.
        let saved = without_start_time(Some("123"), "saved by hand");
        let (result, bytes) = append_fixture(&saved, &game(Some("123"), "e4 e5", "download"));
        assert_eq!(result.unwrap(), 0, "a game known by its ID was added twice");
        assert_eq!(bytes, saved.as_bytes());
    }

    #[test]
    fn mixed_known_and_legacy_source_occurrences_never_guess_a_new_id_assignment() {
        let source = format!(
            "{}{}",
            game(Some("123"), "e4 e5", "known"),
            game(None, "e4 e5", "legacy")
        );
        assert!(matches!(
            append_fixture(&source, &game(Some("456"), "e4 e5", "new ID")).0,
            Err(Error::Conflict(_))
        ));
        let duplicates = format!(
            "{}{}",
            game(None, "e4 e5", "one"),
            game(None, "e4 e5", "two")
        );
        let unrelated = game(Some("456"), "d4 d5", "unrelated");
        let (result, bytes) = append_fixture(&duplicates, &unrelated);
        assert_eq!(result.unwrap(), 1);
        assert!(bytes.starts_with(duplicates.as_bytes()));
    }

    fn chesscom_game(id: &str, movetext: &str) -> String {
        format!("[Event \"Live Chess\"]\n[Site \"Chess.com\"]\n[Date \"2026.10.01\"]\n[UTCTime \"12:00:00\"]\n[White \"Player\"]\n[Black \"Opponent\"]\n[Result \"1-0\"]\n[Link \"https://www.chess.com/game/live/{id}\"]\n\n{movetext} 1-0\n\n")
    }

    #[test]
    fn clock_comments_are_recognised_only_when_they_hold_nothing_else() {
        for comment in [" [%clk 0:03:00] ", "[%clk 0:02:59.9]", "[%clk 1:00:00:00]"] {
            assert!(is_clock_comment(comment.as_bytes()), "{comment:?}");
        }
        for comment in [
            "[%clk 0:03:00] good move",
            "[%clk 0:03:00] [%eval 0.2]",
            "[%clk ]",
            "[%clk x]",
            "[%emt 0:00:01]",
            "",
        ] {
            assert!(!is_clock_comment(comment.as_bytes()), "{comment:?}");
        }
    }

    #[test]
    fn present_game_without_clocks_takes_its_clocked_download_in_place_once() {
        let before = chesscom_game("111", "1. d4 d5");
        let stored = chesscom_game("123", "1. e4 e5");
        let after = chesscom_game("222", "1. c4 c5");
        let clocked = chesscom_game("123", "1. e4 {[%clk 0:03:00]} 1... e5 {[%clk 0:02:59.9]}");
        let source = format!("{before}{stored}{after}");
        let (result, bytes) = append_fixture(&source, &clocked);
        assert_eq!(
            result.unwrap(),
            0,
            "the clocked copy was appended as a second game"
        );
        let combined = String::from_utf8(bytes).unwrap();
        assert_eq!(combined, format!("{before}{clocked}{after}"));
        let (result, retried) = append_fixture(&combined, &clocked);
        assert_eq!(result.unwrap(), 0);
        assert_eq!(
            retried,
            combined.as_bytes(),
            "a repeated download changed the file"
        );
    }

    #[test]
    fn clocked_copies_keep_file_order_and_line_breaks() {
        let first = chesscom_game("111", "1. d4 d5");
        let middle = chesscom_game("222", "1. c4 c5");
        let last = chesscom_game("333", "1. e4 e5");
        let first_clocked = chesscom_game("111", "1. d4 {[%clk 0:03:00]} 1... d5 {[%clk 0:03:00]}");
        let last_clocked = chesscom_game("333", "1. e4 {[%clk 0:03:00]} 1... e5 {[%clk 0:03:00]}");
        // The batch lists the games in the other order and ends at EOF without a newline.
        let batch = format!("{last_clocked}{}", first_clocked.trim_end());
        let (result, bytes) = append_fixture(&format!("{first}{middle}{last}"), &batch);
        assert_eq!(result.unwrap(), 0);
        let combined = String::from_utf8(bytes).unwrap();
        assert_eq!(
            combined,
            format!("{}\n{middle}{last_clocked}", first_clocked.trim_end())
        );
        let (result, retried) = append_fixture(&combined, &batch);
        assert_eq!(result.unwrap(), 0);
        assert_eq!(retried, combined.as_bytes());
    }

    #[test]
    fn present_game_differing_in_more_than_clocks_is_kept() {
        let clocked = chesscom_game("123", "1. e4 {[%clk 0:03:00]} 1... e5 {[%clk 0:02:59]}");
        for stored in [
            // The user's comment, NAG, variation and header edits must survive the download.
            chesscom_game("123", "1. e4 {my plan} 1... e5"),
            chesscom_game("123", "1. e4 $1 e5"),
            chesscom_game("123", "1. e4 (1. d4) 1... e5"),
            chesscom_game("123", "1. e4 e5").replace("[Result", "[Annotator \"me\"]\n[Result"),
            // A copy that already has clocks of its own keeps them.
            chesscom_game("123", "1. e4 {[%clk 0:01:00]} 1... e5 {[%clk 0:01:00]}"),
        ] {
            let (result, bytes) = append_fixture(&stored, &clocked);
            assert_eq!(result.unwrap(), 0, "{stored}");
            assert_eq!(bytes, stored.as_bytes(), "{stored}");
        }
    }

    #[test]
    fn identity_range_dates_account_games_by_utc_date_and_files_by_date() {
        let account = AccountIdentity {
            provider: "lichess".into(),
            account: "Player".into(),
        };
        for pgn in [
            "[Date \"2026.11.15\"]\n[UTCDate \"2026.11.14\"]\n[UTCTime \"23:30:00\"]\n\n1. e4 *\n",
            "[UTCDate \"2026.11.14\"]\n[Date \"2026.11.15\"]\n[UTCTime \"23:30:00\"]\n\n1. e4 *\n",
        ] {
            let range = pgn::GameRange {
                start: 0,
                end: pgn.len() as u64,
            };
            let date = |account: Option<&AccountIdentity>| {
                identity_range(
                    &mut std::io::Cursor::new(pgn.as_bytes()),
                    range,
                    account,
                    &CancellationToken::new(),
                )
                .unwrap()
                .1
                .unwrap()
                .date
            };
            // The sync cursor reads this date with UTCTime as one UTC moment.
            assert_eq!(
                date(Some(&account)).as_deref(),
                Some("2026.11.14"),
                "{pgn:?}"
            );
            assert_eq!(date(None).as_deref(), Some("2026.11.15"), "{pgn:?}");
        }
    }

    #[test]
    fn identity_range_omits_two_games_and_accepts_one_game() {
        for (bytes, usable) in [
            (b"1. e4 *\n\n1. d4 *\n".as_slice(), false),
            (b"1. e4 *\n".as_slice(), true),
        ] {
            let range = pgn::GameRange {
                start: 0,
                end: bytes.len() as u64,
            };
            let (_, game) = identity_range(
                &mut std::io::Cursor::new(bytes),
                range,
                None,
                &CancellationToken::new(),
            )
            .unwrap();
            assert_eq!(game.is_some(), usable);
        }
    }
}
