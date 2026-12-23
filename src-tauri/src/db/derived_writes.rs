//! Keeps a database's search index valid while values derived from its games are stored.
//!
//! A search index is bound to the database's revision, file length and modification time
//! ([`IndexSource`]). Storing derived values (`game_patterns`) changes no game and no field of the
//! index, so it does not raise the revision, but it still changes length and time whenever a batch
//! is checkpointed into the file. A [`CarriedIdentity`] pairs the identity the index was built for
//! with the database's identity after the last batch, and [`probe_index_source`] answers the first
//! when it finds the second. After the run, [`finish_batches`] writes the new identity into the
//! index file once. Any other write changes the identity without a pairing, so the index is stale
//! as after every edit. A process that ends before the last step leaves an index that looks stale
//! and is built once more.

use std::{collections::HashMap, sync::Arc, time::Duration};

use diesel::{RunQueryDsl, SqliteConnection};
use tokio_util::sync::CancellationToken;

use super::{
    repository::DatabaseIdentity,
    search_index::{self, IndexSource, SidecarFileStamp},
    DatabaseHandle, DatabaseRepository,
};
use crate::{
    error::Error,
    infra::{
        keyed_locks::KeyedLocks,
        path_authority::{DatabaseFileTarget, PathOperation, SharedPathAuthority},
    },
    SearchCache,
};

/// The pairings of this process, by database object.
#[derive(Default)]
pub(crate) struct CarriedIdentities {
    /// Held for every probe of an index source and for every derived batch, so a probe never sees
    /// a batch's half-checkpointed file. The repository's write lock and a pooled connection are
    /// taken before it, never while it is held.
    locks: KeyedLocks<(u64, u64), parking_lot::Mutex<()>>,
    /// At most one per database that stored derived values. Read and written under its lock.
    pairs: parking_lot::Mutex<HashMap<(u64, u64), CarriedIdentity>>,
}

#[derive(Clone)]
struct CarriedIdentity {
    /// What a valid index file of this database records.
    indexed: DatabaseIdentity,
    /// The database after the last derived batch, with the same games.
    current: DatabaseIdentity,
}

impl CarriedIdentities {
    fn pair(&self, object: (u64, u64)) -> Option<CarriedIdentity> {
        self.pairs.lock().get(&object).cloned()
    }

    fn set_pair(&self, object: (u64, u64), pair: Option<CarriedIdentity>) {
        let mut pairs = self.pairs.lock();
        match pair {
            Some(pair) => pairs.insert(object, pair),
            None => pairs.remove(&object),
        };
    }

    /// Forgets every pairing, as the end of the process does.
    #[cfg(test)]
    pub(super) fn forget_for_test(&self) {
        self.pairs.lock().clear();
    }

    /// Waits for a last step in progress.
    #[cfg(test)]
    pub(super) fn is_carrying(&self, object: (u64, u64)) -> bool {
        let lease = self.locks.lease(object);
        let _guard = lease.lock();
        self.pairs.lock().contains_key(&object)
    }

    /// Call it while a batch runs: the lock lives only as long as someone holds a lease of it.
    #[cfg(all(test, unix))]
    pub(super) fn observe_wait(
        &self,
        object: (u64, u64),
    ) -> crate::infra::cancellable_lock::LockWaitObserver {
        self.locks.lease(object).observe_wait()
    }
}

/// The source a valid index of `target` must record.
pub(super) fn probe_index_source(
    repository: &DatabaseRepository,
    search_cache: &SearchCache,
    target: &DatabaseFileTarget,
    cancellation: &CancellationToken,
) -> Result<IndexSource, Error> {
    let object = target.identity();
    let lease = search_cache.carried_identities.locks.lease(object);
    let _guard = lease.lock_cancellable(cancellation)?;
    let identity = repository.database_identity_expected(target, object, Some(cancellation))?;
    match search_cache.carried_identities.pair(object) {
        Some(pair) if pair.current == identity => {
            IndexSource::from_database_identity(&pair.indexed)
        }
        _ => IndexSource::from_database_identity(&identity),
    }
}

/// The source a new index of `target` records: the database as it is now. Forgets the pairing,
/// which spoke for the index being replaced. The caller holds the write lock, so no derived batch
/// runs until the new index is published.
pub(super) fn reset_index_source(
    repository: &DatabaseRepository,
    search_cache: &SearchCache,
    target: &DatabaseFileTarget,
    cancellation: &CancellationToken,
) -> Result<IndexSource, Error> {
    let object = target.identity();
    let lease = search_cache.carried_identities.locks.lease(object);
    let _guard = lease.lock_cancellable(cancellation)?;
    let identity = repository.database_identity_expected(target, object, Some(cancellation))?;
    search_cache.carried_identities.set_pair(object, None);
    IndexSource::from_database_identity(&identity)
}

/// Runs one committed batch that changes no field of the index. The caller holds the database's
/// write lock.
pub(super) fn store_batch<T>(
    repository: &DatabaseRepository,
    search_cache: &SearchCache,
    target: &DatabaseFileTarget,
    connection: &mut SqliteConnection,
    cancellation: &CancellationToken,
    write: impl FnOnce(&mut SqliteConnection) -> Result<T, Error>,
) -> Result<T, Error> {
    let object = target.identity();
    let carried = &search_cache.carried_identities;
    let lease = carried.locks.lease(object);
    let _guard = lease.lock_cancellable(cancellation)?;
    // An identity that cannot be told leaves an index that looks stale and is built once more,
    // which is no reason to fail the batch. Not cancellable: a cancelled run still pairs the batch
    // it committed.
    let identity = || {
        repository
            .database_identity_expected(target, object, None)
            .map_err(|error| log_stale(target.leaf(), &error))
            .ok()
    };
    let before = identity();
    let written = write(connection)?;
    super::settle_wal(connection, target.leaf());
    let pair = match (before, identity()) {
        (Some(before), Some(current)) if before.data_revision == current.data_revision => {
            let indexed = match carried.pair(object) {
                Some(pair) if pair.current == before => pair.indexed,
                _ => before,
            };
            Some(CarriedIdentity { indexed, current })
        }
        _ => None,
    };
    carried.set_pair(object, pair);
    Ok(written)
}

fn log_stale(leaf: &std::ffi::OsStr, error: &Error) {
    log::warn!(
        "search index of {leaf:?} will be built again after derived writes: {}",
        error.diagnostic()
    );
}

/// How often and how long the last step waits for a reader: the game list's own count, started
/// before the values were stored, can run for most of a minute on a large database.
const SETTLE_INTERVAL: Duration = Duration::from_secs(1);
const SETTLE_ATTEMPTS: u32 = 120;

/// The last step of a run, after success, failure and cancellation alike. A reader that began
/// before the last batch keeps that batch out of the database file, and its later checkpoint would
/// make the index stale; the step is then repeated in the background until the reader is gone. The
/// pairing stays meanwhile, so searches keep using the index.
pub(super) fn finish_batches(
    authority: &SharedPathAuthority,
    repository: &Arc<DatabaseRepository>,
    search_cache: &Arc<SearchCache>,
    file: &DatabaseHandle,
    target: &DatabaseFileTarget,
) {
    match rebind_index(repository, search_cache, target) {
        Ok(true) => return,
        Ok(false) => {}
        Err(error) => return log_stale(target.leaf(), &error),
    }
    let authority = authority.clone();
    let repository = Arc::clone(repository);
    let search_cache = Arc::clone(search_cache);
    let file = file.clone();
    let object = target.identity();
    let leaf = target.leaf().to_owned();
    // Ends by itself after SETTLE_ATTEMPTS and holds nothing between two attempts, so it never
    // keeps the database from being moved or deleted.
    tauri::async_runtime::spawn(async move {
        for _ in 0..SETTLE_ATTEMPTS {
            tokio::time::sleep(SETTLE_INTERVAL).await;
            let (authority, file) = (authority.clone(), file.clone());
            let (repository, search_cache) = (Arc::clone(&repository), Arc::clone(&search_cache));
            let attempt = crate::infra::blocking::DATABASE_SCAN_BLOCKING_GATEWAY
                .spawn(move || {
                    let target =
                        super::resolve_database(&authority, &file, PathOperation::DatabaseMutate)?;
                    if target.identity() != object {
                        return Ok(true);
                    }
                    rebind_index(&repository, &search_cache, &target)
                })
                .await;
            match attempt {
                Ok(true) => return,
                Ok(false) => {}
                Err(error) => return log_stale(&leaf, &error),
            }
        }
    });
}

#[derive(diesel::QueryableByName)]
struct Checkpoint {
    #[diesel(sql_type = diesel::sql_types::Integer)]
    busy: i32,
    #[diesel(sql_type = diesel::sql_types::Integer)]
    log: i32,
    #[diesel(sql_type = diesel::sql_types::Integer)]
    checkpointed: i32,
}

/// Moves what the batches wrote into the database file and records its identity in the index
/// file. `false` when a reader still keeps a part of it in the WAL.
fn rebind_index(
    repository: &DatabaseRepository,
    search_cache: &SearchCache,
    target: &DatabaseFileTarget,
) -> Result<bool, Error> {
    let object = target.identity();
    let carried = &search_cache.carried_identities;
    // Its lease also keeps the database from being moved or deleted meanwhile.
    let mut connection = repository.initialization_connection(target, None)?;
    let lease = carried.locks.lease(object);
    let _guard = lease.lock_cancellable(&CancellationToken::new())?;
    let Some(CarriedIdentity { indexed, current }) = carried.pair(object) else {
        return Ok(true);
    };
    // Whatever fails from here on leaves no pairing behind.
    carried.set_pair(object, None);
    if repository.database_identity_expected(target, object, None)? != current {
        return Ok(true);
    }
    let checkpoint: Checkpoint =
        diesel::sql_query("PRAGMA wal_checkpoint(PASSIVE)").get_result(&mut *connection)?;
    let settled = repository.database_identity_expected(target, object, None)?;
    if settled.data_revision != current.data_revision {
        return Ok(true);
    }
    if checkpoint.busy != 0 || checkpoint.checkpointed != checkpoint.log {
        let current = settled;
        carried.set_pair(object, Some(CarriedIdentity { indexed, current }));
        return Ok(false);
    }
    if indexed == settled {
        return Ok(true);
    }
    // Before, because a mapped index file cannot be replaced on every Windows file system; after,
    // because the mapping and the results of the replaced file are never asked for again.
    search_cache.invalidate_database(target);
    let rebound = search_index::rebind_index_source_at(
        target.parent(),
        &search_index::preferred_sidecar_leaf(target.leaf()),
        SidecarFileStamp::from(&indexed),
        SidecarFileStamp::from(&settled),
    );
    search_cache.invalidate_database(target);
    rebound.map(|_| true)
}
