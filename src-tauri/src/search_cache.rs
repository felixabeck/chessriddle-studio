//! Cached search results, position counts and mapped search indexes, keyed by the opened files.

#[cfg(test)]
use std::path::Path;
use std::{
    collections::{HashMap, VecDeque},
    io,
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::{Duration, Instant, SystemTime},
};

use tokio_util::sync::CancellationToken;

use crate::{
    db::{self, GameQuery, IndexSource, MmapSearchIndex, NormalizedGame, PositionStats},
    error::{self, Error},
    infra::keyed_locks::{KeyedLockLease, KeyedLocks},
};

pub(crate) const SEARCH_RESULT_CACHE_CAPACITY: usize = 128;
const SEARCH_INDEX_CACHE_CAPACITY: usize = 8;
pub(crate) const SEARCH_RESULT_CACHE_MAX_BYTES: usize = 64 * 1024 * 1024;
// Retain larger repertoires across reruns, with bytes as the primary memory bound.
pub(crate) const POSITION_STATS_CACHE_CAPACITY: usize = 16_384;
pub(crate) const POSITION_STATS_CACHE_MAX_BYTES: usize = 16 * 1024 * 1024;
type SearchResult = (Vec<PositionStats>, Vec<NormalizedGame>);

#[derive(Clone)]
pub struct WeightedCacheEntry<V> {
    pub value: V,
    bytes: usize,
}

fn estimated_search_result_bytes(value: &SearchResult) -> usize {
    let position_bytes = value
        .0
        .iter()
        .map(|item| {
            item.move_.len() + std::mem::size_of::<PositionStats>() + item.figures_heap_bytes()
        })
        .sum::<usize>();
    let game_bytes = value
        .1
        .iter()
        .map(|game| {
            game.event.len()
                + game.site.len()
                + game.white.len()
                + game.black.len()
                + game.fen.len()
                + game.moves.len()
                + game.date.as_ref().map_or(0, String::len)
                + game.time.as_ref().map_or(0, String::len)
                + game.round.as_ref().map_or(0, String::len)
                + game.time_control.as_ref().map_or(0, String::len)
                + game.eco.as_ref().map_or(0, String::len)
                + std::mem::size_of_val(game)
        })
        .sum::<usize>();
    position_bytes.saturating_add(game_bytes)
}

/// A cache identity bound to the authorized database and mapped sidecar descriptor. It is also
/// the key of the stored position counts (`db::position_counts`), which survive a restart: every
/// field must be stable across processes for the same, unchanged database and sidecar.
#[derive(Clone, Debug, Eq, Hash, PartialEq, rkyv::Archive, rkyv::Serialize, rkyv::Deserialize)]
pub struct SearchIndexIdentity {
    pub parent_object: (u64, u64),
    pub sidecar_object: (u64, u64),
    pub source: IndexSource,
    pub length: u64,
    pub modified_nanos: u128,
}

impl SearchIndexIdentity {
    pub(crate) fn from_opened_sidecar(
        target: &crate::infra::path_authority::DatabaseFileTarget,
        source: IndexSource,
        file: &impl crate::infra::inode_ownership::FileMetadata,
    ) -> Result<Self, Error> {
        #[cfg(test)]
        if FAIL_NEXT_SIDECAR_STAMP.with(|fail| fail.replace(false)) {
            return Err(io::Error::other("injected sidecar descriptor stamp failure").into());
        }
        let sidecar_object = crate::infra::path_authority::opened_file_identity(file)?;
        let metadata = file.metadata()?;
        Ok(Self {
            parent_object: search_parent_identity(target)?,
            sidecar_object,
            source,
            length: metadata.len(),
            modified_nanos: metadata
                .modified()?
                .duration_since(SystemTime::UNIX_EPOCH)
                .map_err(io::Error::other)?
                .as_nanos(),
        })
    }

    /// The database's parent directory object and its own object: one database location, whose
    /// stored position counts live in one file.
    pub(crate) fn database_location(&self) -> ((u64, u64), (u64, u64)) {
        (self.parent_object, self.source.object)
    }

    /// An identity for a database location that need not exist (store tests).
    #[cfg(test)]
    pub(crate) fn for_test_location(location: u64, revision: u64) -> Self {
        Self {
            parent_object: (1, location),
            sidecar_object: (1, location + 1_000),
            source: IndexSource {
                object: (1, location + 2_000),
                revision,
                database_length: 4_096,
                database_modified_nanos: 1,
            },
            length: 8_192,
            modified_nanos: 2,
        }
    }

    #[cfg(test)]
    pub(crate) fn for_test_database(database: &Path, source: IndexSource) -> Result<Self, Error> {
        let target = crate::infra::path_authority::DatabaseFileTarget::for_test_path(database)?;
        let file = crate::infra::fs::open_regular_at(
            target.parent(),
            db::get_index_path(target.path())
                .file_name()
                .ok_or_else(|| Error::InvalidInput("sidecar path needs a leaf name".into()))?,
            crate::infra::fs::RegularFileAccess::ReadOnly,
        )?;
        Self::from_opened_sidecar(&target, source, &file)
    }

    // A simultaneous replacement and spelling change can leave cached entries
    // under the old object and sidecar. Invalidate the whole parent to cover them.
    pub(crate) fn matches_invalidation_scope(
        &self,
        parent: Option<(u64, u64)>,
        object: (u64, u64),
    ) -> bool {
        parent.is_none_or(|parent| self.parent_object == parent || self.source.object == object)
    }
}

pub fn search_parent_identity(
    target: &crate::infra::path_authority::DatabaseFileTarget,
) -> Result<(u64, u64), Error> {
    #[cfg(test)]
    if FAIL_NEXT_SEARCH_PARENT_IDENTITY.with(|fail| fail.replace(false)) {
        return Err(io::Error::other("injected search parent metadata failure").into());
    }
    crate::infra::path_authority::opened_file_identity(target.parent())
}

#[cfg(test)]
std::thread_local! {
    pub(crate) static FAIL_NEXT_SIDECAR_STAMP: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    pub(crate) static FAIL_NEXT_SEARCH_PARENT_IDENTITY: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
pub struct SearchResultKey {
    pub query: GameQuery,
    identity: SearchIndexIdentity,
}

impl SearchResultKey {
    pub(crate) fn new(query: GameQuery, identity: SearchIndexIdentity) -> Self {
        Self { query, identity }
    }
}

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
pub struct PositionStatsKey {
    pub(crate) position: db::ExactPositionIdentity,
    pub(crate) identity: SearchIndexIdentity,
}

pub struct WeightedSearchCache<K, V> {
    pub entries: BoundedSearchCache<K, WeightedCacheEntry<V>>,
    pub bytes: usize,
}

impl<K, V> Default for WeightedSearchCache<K, V> {
    fn default() -> Self {
        Self {
            entries: BoundedSearchCache::default(),
            bytes: 0,
        }
    }
}

impl<K: Clone + Eq + std::hash::Hash, V: Clone> WeightedSearchCache<K, V> {
    fn get(&mut self, key: &K) -> Option<V> {
        self.entries.get(key).map(|cached| cached.value)
    }

    fn insert(&mut self, key: K, value: V, bytes: usize, capacity: usize, max_bytes: usize) {
        // An oversized value must not displace a previously cached value for this key.
        if bytes > max_bytes {
            return;
        }
        self.bytes += bytes;
        for evicted in self
            .entries
            .insert(key, WeightedCacheEntry { value, bytes }, capacity)
        {
            self.bytes -= evicted.bytes;
        }
        while self.bytes > max_bytes {
            let Some(evicted) = self.entries.evict_oldest() else {
                break;
            };
            self.bytes -= evicted.bytes;
        }
    }

    fn retain(&mut self, mut predicate: impl FnMut(&K, &V) -> bool) {
        for evicted in self
            .entries
            .retain(|key, cached| predicate(key, &cached.value))
        {
            self.bytes -= evicted.bytes;
        }
    }
}

pub struct BoundedSearchCache<K, V> {
    pub values: HashMap<K, V>,
    newest_last: VecDeque<K>,
}

impl<K, V> Default for BoundedSearchCache<K, V> {
    fn default() -> Self {
        Self {
            values: HashMap::new(),
            newest_last: VecDeque::new(),
        }
    }
}

impl<K: Clone + Eq + std::hash::Hash, V: Clone> BoundedSearchCache<K, V> {
    fn get(&mut self, key: &K) -> Option<V> {
        let value = self.values.get(key)?.clone();
        if let Some(position) = self.newest_last.iter().position(|existing| existing == key) {
            self.newest_last.remove(position);
        }
        self.newest_last.push_back(key.clone());
        Some(value)
    }

    /// Returns every value displaced by the insert so the caller can drop them
    /// after releasing the cache mutex.
    fn insert(&mut self, key: K, value: V, capacity: usize) -> Vec<V> {
        let mut evicted = Vec::new();
        evicted.extend(self.values.insert(key.clone(), value));
        if let Some(position) = self
            .newest_last
            .iter()
            .position(|existing| existing == &key)
        {
            self.newest_last.remove(position);
        }
        self.newest_last.push_back(key);
        while self.values.len() > capacity {
            if let Some(oldest) = self.newest_last.pop_front() {
                evicted.extend(self.values.remove(&oldest));
            }
        }
        evicted
    }

    fn evict_oldest(&mut self) -> Option<V> {
        self.newest_last
            .pop_front()
            .and_then(|oldest| self.values.remove(&oldest))
    }

    /// Returns the removed values so the caller can drop them after releasing
    /// the cache mutex.
    fn retain(&mut self, mut predicate: impl FnMut(&K, &V) -> bool) -> Vec<V> {
        let removed_keys = self
            .values
            .iter()
            .filter(|(key, value)| !predicate(key, value))
            .map(|(key, _)| key.clone())
            .collect::<Vec<_>>();
        let removed = removed_keys
            .iter()
            .filter_map(|key| self.values.remove(key))
            .collect();
        self.newest_last.retain(|key| self.values.contains_key(key));
        removed
    }
}

#[derive(Default)]
pub struct SearchCache {
    pub results: Mutex<WeightedSearchCache<SearchResultKey, SearchResult>>,
    pub position_stats: Mutex<WeightedSearchCache<PositionStatsKey, Vec<PositionStats>>>,
    pub indexes: Mutex<BoundedSearchCache<SearchIndexIdentity, MmapSearchIndex>>,
    /// Quiesce scopes and every mapping handed out, under one lock so a mapping is either
    /// registered before a barrier (and waited for) or refused by it.
    barrier: Mutex<SearchBarrierState>,
    pub collisions: KeyedLocks<(GameQuery, (u64, u64)), parking_lot::Mutex<()>>,
    /// Position counts that survive a restart, keyed by index identity (`search_positions_counts`).
    pub position_counts: db::position_counts::PositionCountsStore,
    pub generation_locks: KeyedLocks<(u64, u64), parking_lot::Mutex<()>>,
    /// The database identities that stored derived values keep the index valid for.
    pub(crate) carried_identities: db::derived_writes::CarriedIdentities,
    /// Global invalidation sequence: one atomic, no per-database registry. A load of
    /// another database may skip caching once when any database is invalidated.
    invalidation_counter: AtomicU64,
}

#[derive(Default)]
struct SearchBarrierState {
    scopes: Vec<(u64, db::quiesce::QuiesceScope)>,
    next_id: u64,
    /// One entry per mapping handed out; a clone of a mapping shares its `Arc`, so a dead weak
    /// reference means no reader of that mapping remains. Pruned on every registration.
    readers: Vec<SearchReader>,
}

struct SearchReader {
    parent: (u64, u64),
    mapping: std::sync::Weak<memmap2::Mmap>,
}

impl SearchBarrierState {
    fn covers(&self, identity: &SearchIndexIdentity) -> bool {
        self.scopes
            .iter()
            .any(|(_, scope)| scope.covers_parent(identity.parent_object))
    }
}

/// How long a search-cache barrier waits for readers of mapped indexes inside its scope.
const SEARCH_READER_DRAIN_TIMEOUT: Duration = Duration::from_secs(10);
const SEARCH_READER_DRAIN_POLL: Duration = Duration::from_millis(5);

pub(crate) struct SearchCacheQuiesceGuard<'a> {
    cache: &'a SearchCache,
    id: u64,
}

impl Drop for SearchCacheQuiesceGuard<'_> {
    fn drop(&mut self) {
        self.cache
            .barrier
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .scopes
            .retain(|(id, _)| *id != self.id);
    }
}

impl SearchCache {
    /// Clears cached results and indexes; keyed locks are reclaimed by their outstanding leases.
    pub(crate) fn clear(&self) {
        *self.results.lock().expect("search result cache poisoned") = Default::default();
        *self
            .position_stats
            .lock()
            .unwrap_or_else(|error| error.into_inner()) = Default::default();
        self.position_counts.clear_loaded();
        let evicted =
            std::mem::take(&mut *self.indexes.lock().expect("search index cache poisoned"));
        drop(evicted);
    }

    pub(crate) fn invalidation_snapshot(&self) -> u64 {
        self.invalidation_counter.load(Ordering::SeqCst)
    }

    #[cfg(test)]
    pub(crate) fn cached_index_count(&self) -> usize {
        self.indexes
            .lock()
            .expect("search index cache poisoned")
            .values
            .len()
    }

    pub(crate) fn get_result(&self, key: &SearchResultKey) -> Option<SearchResult> {
        self.results
            .lock()
            .expect("search result cache poisoned")
            .get(key)
    }

    pub(crate) fn get_position_stats(&self, key: &PositionStatsKey) -> Option<Vec<PositionStats>> {
        self.position_stats.lock().ok()?.get(key)
    }

    pub(crate) fn insert_position_stats(&self, key: PositionStatsKey, value: Vec<PositionStats>) {
        let bytes = std::mem::size_of::<PositionStatsKey>()
            + value.capacity() * std::mem::size_of::<PositionStats>()
            + value
                .iter()
                .map(|item| item.move_.capacity() + item.figures_heap_bytes())
                .sum::<usize>();
        let Ok(mut cache) = self.position_stats.lock() else {
            return;
        };
        cache.insert(
            key,
            value,
            bytes,
            POSITION_STATS_CACHE_CAPACITY,
            POSITION_STATS_CACHE_MAX_BYTES,
        );
    }

    pub(crate) fn insert_result(&self, key: SearchResultKey, value: SearchResult) {
        let bytes = estimated_search_result_bytes(&value);
        let mut cache = self.results.lock().expect("search result cache poisoned");
        cache.insert(
            key,
            value,
            bytes,
            SEARCH_RESULT_CACHE_CAPACITY,
            SEARCH_RESULT_CACHE_MAX_BYTES,
        );
    }

    pub(crate) fn get_index(&self, identity: &SearchIndexIdentity) -> Option<MmapSearchIndex> {
        self.indexes.lock().ok()?.get(identity)
    }

    /// The only path by which a mapped index reaches a reader. Refuses with the retryable
    /// `databaseBusy` conflict while a quiesce barrier covers the database; otherwise registers
    /// the mapping as a reader, deduplicates under the indexes mutex, and caches only if no
    /// invalidation began since the loader's probe snapshot. Displaced mappings are dropped after
    /// releasing both mutexes. Lock order: barrier, then indexes.
    pub(crate) fn insert_index(
        &self,
        identity: SearchIndexIdentity,
        index: MmapSearchIndex,
        invalidation_snapshot: u64,
    ) -> Result<MmapSearchIndex, Error> {
        let (loaded, discarded) = {
            let mut barrier = self
                .barrier
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if barrier.covers(&identity) {
                drop(barrier);
                drop(index);
                return Err(Error::Conflict(error::DATABASE_QUIESCED.into()));
            }
            let mut cache = self.indexes.lock().expect("search index cache poisoned");
            let (loaded, discarded) = if let Some(existing) = cache.get(&identity) {
                (existing, vec![index])
            } else if self.invalidation_snapshot() != invalidation_snapshot {
                (index, Vec::new())
            } else {
                let evicted =
                    cache.insert(identity.clone(), index.clone(), SEARCH_INDEX_CACHE_CAPACITY);
                (index, evicted)
            };
            barrier
                .readers
                .retain(|reader| reader.mapping.strong_count() > 0);
            barrier.readers.push(SearchReader {
                parent: identity.parent_object,
                mapping: loaded.mapping_weak(),
            });
            (loaded, discarded)
        };
        drop(discarded);
        Ok(loaded)
    }

    pub(crate) fn collision_lock(
        &self,
        query: GameQuery,
        target: &crate::infra::path_authority::DatabaseFileTarget,
    ) -> KeyedLockLease<'_, (GameQuery, (u64, u64)), parking_lot::Mutex<()>> {
        self.collisions.lease((query, target.identity()))
    }

    pub(crate) fn generation_lock(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
    ) -> KeyedLockLease<'_, (u64, u64), parking_lot::Mutex<()>> {
        self.generation_locks.lease(target.identity())
    }

    /// Invalidates before eviction so publication under the indexes mutex either
    /// precedes the eviction or sees the changed counter and stays uncached.
    /// Readers retain their own mapped generation without waiting (d-20261005-06).
    pub(crate) fn invalidate_database(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
    ) {
        self.invalidation_counter.fetch_add(1, Ordering::SeqCst);
        // Failure to narrow an optional cache operation must evict conservatively.
        let parent = search_parent_identity(target).ok();
        self.position_stats
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .retain(|key, _| {
                !key.identity
                    .matches_invalidation_scope(parent, target.identity())
            });
        self.position_counts
            .drop_loaded(|identity| identity.matches_invalidation_scope(parent, target.identity()));
        self.results
            .lock()
            .expect("search result cache poisoned")
            .retain(|key, _| {
                !key.identity
                    .matches_invalidation_scope(parent, target.identity())
            });
        let evicted = self
            .indexes
            .lock()
            .expect("search index cache poisoned")
            .retain(|identity, _| !identity.matches_invalidation_scope(parent, target.identity()));
        drop(evicted);
    }

    /// Evicts every cached mapped index inside `scope`, so the cache itself holds no `.ecsi`
    /// mapping there. Results and position stats hold no mapping and are keyed by the old
    /// parent identity, so a moved database never reads them again.
    fn evict_mappings_in_scope(&self, scope: &db::quiesce::QuiesceScope) {
        self.invalidation_counter.fetch_add(1, Ordering::SeqCst);
        let in_scope = |identity: &SearchIndexIdentity| scope.covers_parent(identity.parent_object);
        let evicted = self
            .indexes
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .retain(|identity, _| !in_scope(identity));
        drop(evicted);
    }

    /// Installs a barrier over `scope` (a database folder being moved or renamed, or the whole
    /// root during a Settings folder switch): refuses new mappings there, evicts every cached
    /// mapping there, and waits until no reader of a mapping there remains (an in-flight position
    /// scan finishes with its own mapping). Windows refuses to rename a directory while a file
    /// below it is open, whatever its share mode. A single database's own delete or move needs no
    /// drain: its `.ecsi` is opened with FILE_SHARE_DELETE, so readers keep their mapped
    /// generation across the unlink or rename (d-20261005-06). A reader that outlives [`SEARCH_READER_DRAIN_TIMEOUT`]
    /// refuses with the retryable `databaseBusy` conflict before the caller renames anything.
    /// Lifted on `Drop`, including every error return.
    pub(crate) fn quiesce_scope(
        &self,
        scope: &db::quiesce::QuiesceScope,
        cancellation: &CancellationToken,
    ) -> Result<SearchCacheQuiesceGuard<'_>, Error> {
        self.quiesce_scope_until(
            scope,
            Instant::now() + SEARCH_READER_DRAIN_TIMEOUT,
            cancellation,
        )
    }

    fn quiesce_scope_until(
        &self,
        scope: &db::quiesce::QuiesceScope,
        deadline: Instant,
        cancellation: &CancellationToken,
    ) -> Result<SearchCacheQuiesceGuard<'_>, Error> {
        let guard = {
            let mut barrier = self
                .barrier
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            barrier.next_id = barrier.next_id.wrapping_add(1);
            let id = barrier.next_id;
            barrier.scopes.push((id, scope.clone()));
            SearchCacheQuiesceGuard { cache: self, id }
        };
        self.evict_mappings_in_scope(scope);
        loop {
            let readers_remain = {
                let mut barrier = self
                    .barrier
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                barrier
                    .readers
                    .retain(|reader| reader.mapping.strong_count() > 0);
                barrier
                    .readers
                    .iter()
                    .any(|reader| scope.covers_parent(reader.parent))
            };
            if !readers_remain {
                return Ok(guard);
            }
            if cancellation.is_cancelled() {
                return Err(Error::Cancellation);
            }
            if Instant::now() >= deadline {
                return Err(Error::Conflict(error::DATABASE_QUIESCED.into()));
            }
            std::thread::sleep(SEARCH_READER_DRAIN_POLL);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::SearchIndexChunk;
    use std::hash::Hash;
    use std::{io::Write as _, path::PathBuf, sync::Arc};
    use tempfile::tempdir;

    #[test]
    fn estimated_search_result_includes_recency_allocations(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let mut result = (
            vec![PositionStats {
                move_: "e4".into(),
                white: 3,
                draw: 0,
                black: 0,
                unknown: 0,
                last_played: None,
                year_counts: vec![],
                recent: vec![],
                rating_bands: Vec::new(),
            }],
            vec![],
        );
        let empty_recency = estimated_search_result_bytes(&result);
        let mut date = String::with_capacity(32);
        date.push_str("2026.11.08");
        result.0[0].last_played = Some(date);
        assert_eq!(estimated_search_result_bytes(&result), empty_recency + 32);
        result.0[0].year_counts = serde_json::from_str(r#"[{"year":2026,"count":3}]"#)?;
        result.0[0].year_counts.reserve(5);
        let year_bytes =
            result.0[0].year_counts.capacity() * std::mem::size_of_val(&result.0[0].year_counts[0]);
        assert_eq!(
            estimated_search_result_bytes(&result),
            empty_recency + 32 + year_bytes
        );
        result.0[0].recent = serde_json::from_str(r#"[{"date":"2026.11.08","game_id":7}]"#)?;
        result.0[0].recent.reserve(4);
        let recent_bytes = result.0[0].recent.capacity()
            * std::mem::size_of_val(&result.0[0].recent[0])
            + result.0[0].recent[0].date.capacity();
        assert_eq!(
            estimated_search_result_bytes(&result),
            empty_recency + 32 + year_bytes + recent_bytes
        );
        Ok(())
    }

    fn assert_clear_keeps_the_live_lock<K: Clone + Eq + Hash + Send + Sync>(
        cache: &Arc<SearchCache>,
        registry: fn(&SearchCache) -> &KeyedLocks<K, parking_lot::Mutex<()>>,
        key: K,
    ) {
        let holder = registry(cache).lease(key.clone());
        let held = holder.lock();
        let worker_cache = Arc::clone(cache);
        let worker_key = key.clone();
        let (waiting_tx, waiting_rx) = std::sync::mpsc::sync_channel(1);
        let (acquired_tx, acquired_rx) = std::sync::mpsc::sync_channel(1);
        let cancellation = tokio_util::sync::CancellationToken::new();
        let worker_cancellation = cancellation.clone();

        std::thread::scope(|scope| {
            let worker = scope.spawn(move || {
                let worker_lease = registry(&worker_cache).lease(worker_key);
                let _ = waiting_tx.send(());
                let acquired = worker_lease.lock_cancellable(&worker_cancellation).is_ok();
                let _ = acquired_tx.send(acquired);
            });

            waiting_rx
                .recv_timeout(Duration::from_secs(5))
                .expect("second thread takes its lease before waiting");
            cache.clear();
            let third = registry(cache).lease(key);
            assert!(third.try_lock().is_none());
            drop(held);
            assert!(acquired_rx
                .recv_timeout(Duration::from_secs(5))
                .expect("second thread acquires after the holder releases"));
            worker.join().expect("second lease holder must finish");
            drop(third);
        });

        drop(holder);
        assert_eq!(registry(cache).len(), 0);
    }

    fn generation_registry(cache: &SearchCache) -> &KeyedLocks<(u64, u64), parking_lot::Mutex<()>> {
        &cache.generation_locks
    }

    fn collision_registry(
        cache: &SearchCache,
    ) -> &KeyedLocks<(GameQuery, (u64, u64)), parking_lot::Mutex<()>> {
        &cache.collisions
    }

    #[test]
    fn bounded_cache_evicts_the_oldest_key() {
        let mut cache = BoundedSearchCache::default();
        cache.insert("first", 1, 2);
        cache.insert("second", 2, 2);
        cache.insert("third", 3, 2);
        assert_eq!(cache.get(&"first"), None);
        assert_eq!(cache.get(&"second"), Some(2));
        assert_eq!(cache.get(&"third"), Some(3));
    }

    #[test]
    fn weighted_cache_preserves_lru_and_accounts_for_replacement_and_retention() {
        let mut cache = WeightedSearchCache::default();
        cache.insert("first", 1, 4, 2, 10);
        cache.insert("second", 2, 4, 2, 10);
        assert_eq!(cache.get(&"first"), Some(1));
        cache.insert("third", 3, 4, 2, 10);
        assert_eq!(cache.get(&"second"), None);
        assert_eq!(cache.get(&"first"), Some(1));
        assert_eq!(cache.bytes, 8);

        // Replacement releases its old weight and refreshes recency.
        cache.insert("third", 30, 6, 2, 10);
        assert_eq!(cache.bytes, 10);
        cache.insert("third", 300, 11, 2, 10);
        assert_eq!(cache.get(&"third"), Some(30));
        assert_eq!(cache.bytes, 10);
        cache.insert("fourth", 4, 7, 2, 10);
        assert_eq!(cache.get(&"first"), None);
        assert_eq!(cache.get(&"third"), None);
        assert_eq!(cache.get(&"fourth"), Some(4));
        assert_eq!(cache.bytes, 7);

        cache.insert("fifth", 5, 3, 2, 10);
        cache.retain(|key, _| *key == "fifth");
        assert_eq!(cache.get(&"fourth"), None);
        assert_eq!(cache.bytes, 3);
        cache.insert("sixth", 6, 7, 2, 10);
        assert_eq!(cache.get(&"fifth"), Some(5));
        assert_eq!(cache.get(&"sixth"), Some(6));
        assert_eq!(cache.bytes, 10);
    }

    #[test]
    fn database_and_index_revisions_do_not_share_cache_identity() {
        let directory = tempdir().unwrap();
        let first_database = directory.path().join("first.db");
        let second_database = directory.path().join("second.db");
        std::fs::write(&first_database, []).unwrap();
        std::fs::write(&second_database, []).unwrap();
        SearchIndexChunk::default()
            .write_to(db::get_index_path(&first_database))
            .unwrap();
        let mut changed = SearchIndexChunk::default();
        changed.entries.push(crate::db::SearchGameEntry {
            id: 1,
            white_id: 1,
            black_id: 2,
            date: None,
            result: Default::default(),
            pawn_home: 0,
            white_material: 0,
            black_material: 0,
            white_elo: 0,
            black_elo: 0,
            fen: None,
            moves: vec![],
            time_classes: crate::db::time_class::NO_CLUE_TIME_CLASSES,
        });
        changed
            .write_to(db::get_index_path(&second_database))
            .unwrap();

        let first = SearchIndexIdentity::for_test_database(
            &first_database,
            IndexSource::from_database(&first_database, 0).unwrap(),
        )
        .unwrap();
        let second = SearchIndexIdentity::for_test_database(
            &second_database,
            IndexSource::from_database(&second_database, 0).unwrap(),
        )
        .unwrap();
        assert_ne!(first, second);
        assert_ne!(first.source.object, second.source.object);
        assert_eq!(first.parent_object, second.parent_object);
    }

    #[test]
    fn identity_uses_only_the_preferred_sidecar_descriptor() {
        let directory = tempdir().unwrap();
        let database = directory.path().join("legacy.db");
        std::fs::write(&database, []).unwrap();
        let legacy = database.with_extension("ecsi");
        std::fs::write(&legacy, [0_u8; 3]).unwrap();

        let absent = SearchIndexIdentity::for_test_database(
            &database,
            IndexSource::from_database(&database, 0).unwrap(),
        );
        assert!(absent.is_err());

        let preferred = db::get_index_path(&database);
        SearchIndexChunk::default().write_to(&preferred).unwrap();
        let identity = SearchIndexIdentity::for_test_database(
            &database,
            IndexSource::from_database(&database, 0).unwrap(),
        )
        .unwrap();
        let preferred_file = std::fs::File::open(&preferred).unwrap();
        assert_eq!(
            identity.sidecar_object,
            crate::infra::path_authority::opened_file_identity(&preferred_file).unwrap()
        );
        assert_eq!(identity.length, preferred_file.metadata().unwrap().len());
        assert_ne!(
            identity.sidecar_object,
            crate::infra::path_authority::opened_file_identity(
                &std::fs::File::open(&legacy).unwrap()
            )
            .unwrap()
        );
    }

    #[test]
    fn invalidation_matches_replaced_database_at_the_same_path() {
        let (directory, cache, database, identity, key) = invalidation_fixture();
        std::fs::rename(&database, directory.path().join("old.db")).unwrap();
        std::fs::write(&database, b"replacement").unwrap();
        let target =
            crate::infra::path_authority::DatabaseFileTarget::for_test_path(&database).unwrap();
        assert_ne!(identity.source.object, target.identity());
        assert_eq!(
            identity.parent_object,
            search_parent_identity(&target).unwrap()
        );
        cache.invalidate_database(&target);
        assert!(
            cache.get_index(&identity).is_none(),
            "same-path replacement must evict the index"
        );
        assert!(
            cache.get_result(&key).is_none(),
            "same-path replacement must evict results"
        );
    }

    #[test]
    fn invalidation_matches_the_database_object_through_a_hard_link() {
        let (directory, cache, database, identity, key) = invalidation_fixture();
        let other_parent = directory.path().join("other-parent");
        std::fs::create_dir(&other_parent).unwrap();
        let alias = other_parent.join("alias.db");
        std::fs::hard_link(&database, &alias).unwrap();
        let target =
            crate::infra::path_authority::DatabaseFileTarget::for_test_path(&alias).unwrap();
        assert_eq!(identity.source.object, target.identity());
        assert_ne!(
            identity.parent_object,
            search_parent_identity(&target).unwrap()
        );
        cache.invalidate_database(&target);
        assert!(
            cache.get_index(&identity).is_none(),
            "hard-link alias must evict the index"
        );
        assert!(
            cache.get_result(&key).is_none(),
            "hard-link alias must evict results"
        );
    }

    #[test]
    fn invalidation_keeps_another_database_object_at_another_path() {
        let (directory, cache, _database, identity, key) = invalidation_fixture();
        let other_parent = directory.path().join("other-parent");
        std::fs::create_dir(&other_parent).unwrap();
        let other = other_parent.join("other.db");
        std::fs::write(&other, b"other").unwrap();
        let target =
            crate::infra::path_authority::DatabaseFileTarget::for_test_path(&other).unwrap();
        assert_ne!(identity.source.object, target.identity());
        assert_ne!(
            identity.parent_object,
            search_parent_identity(&target).unwrap()
        );
        cache.invalidate_database(&target);
        assert!(
            cache.get_index(&identity).is_some(),
            "unrelated database must keep the index"
        );
        assert!(
            cache.get_result(&key).is_some(),
            "unrelated database must keep results"
        );
    }

    #[test]
    fn scope_barrier_waits_for_an_active_reader_and_refuses_new_mappings() {
        let directory = tempdir().unwrap();
        let nested = directory.path().join("folder/inner");
        std::fs::create_dir_all(&nested).unwrap();
        let cache = Arc::new(SearchCache::default());
        let (identity, _) = seed_database(&cache, &nested.join("cached.db"));
        let reader = cache.get_index(&identity).unwrap();
        let root = crate::infra::path_authority::open_directory_for_identity_probe(
            &directory.path().join("folder"),
        )
        .unwrap();
        let scope = db::quiesce::QuiesceScope::for_tree(&root, &CancellationToken::new()).unwrap();

        // A reader that outlives the bound refuses with the retryable busy conflict and leaves
        // no barrier behind.
        let refused = cache
            .quiesce_scope_until(&scope, Instant::now(), &CancellationToken::new())
            .err()
            .expect("an active reader must hold the barrier");
        assert!(refused.is_database_busy());
        assert!(!cache.barrier.lock().unwrap().covers(&identity));

        // The barrier returns only after the in-flight reader released its mapping.
        let (entered_tx, entered_rx) = std::sync::mpsc::sync_channel(1);
        std::thread::scope(|threads| {
            let barrier_cache: &SearchCache = &cache;
            let scope = scope.clone();
            let waiter = threads.spawn(move || {
                let guard = barrier_cache
                    .quiesce_scope(&scope, &CancellationToken::new())
                    .unwrap();
                let _ = entered_tx.send(());
                guard
            });
            assert!(
                entered_rx.recv_timeout(Duration::from_millis(200)).is_err(),
                "the barrier must not return while a reader holds the mapping"
            );
            drop(reader);
            entered_rx
                .recv_timeout(Duration::from_secs(5))
                .expect("the barrier returns once the reader is gone");
            let guard = waiter.join().unwrap();
            assert_eq!(cache.cached_index_count(), 0);
            let fresh =
                MmapSearchIndex::open(db::get_index_path(&nested.join("cached.db"))).unwrap();
            assert!(cache
                .insert_index(identity.clone(), fresh, cache.invalidation_snapshot())
                .unwrap_err()
                .is_database_busy());
            drop(guard);
        });
        let fresh = MmapSearchIndex::open(db::get_index_path(&nested.join("cached.db"))).unwrap();
        cache
            .insert_index(identity.clone(), fresh, cache.invalidation_snapshot())
            .expect("mapping is admitted again after the barrier lifts");
    }

    #[test]
    fn scope_barrier_keeps_mappings_outside_its_scope() {
        let directory = tempdir().unwrap();
        std::fs::create_dir_all(directory.path().join("moved")).unwrap();
        std::fs::create_dir_all(directory.path().join("kept")).unwrap();
        let cache = SearchCache::default();
        let (kept, _) = seed_database(&cache, &directory.path().join("kept/kept.db"));
        let _held_reader = cache.get_index(&kept).unwrap();
        let moved = crate::infra::path_authority::open_directory_for_identity_probe(
            &directory.path().join("moved"),
        )
        .unwrap();
        let scope = db::quiesce::QuiesceScope::for_tree(&moved, &CancellationToken::new()).unwrap();
        let guard = cache
            .quiesce_scope_until(&scope, Instant::now(), &CancellationToken::new())
            .expect("a reader outside the scope never holds the barrier");
        assert!(cache.get_index(&kept).is_some());
        drop(guard);
    }

    fn invalidation_fixture() -> (
        tempfile::TempDir,
        SearchCache,
        PathBuf,
        SearchIndexIdentity,
        SearchResultKey,
    ) {
        let directory = tempdir().unwrap();
        let database = directory.path().join("cached.db");
        let cache = SearchCache::default();
        let (identity, key) = seed_database(&cache, &database);
        (directory, cache, database, identity, key)
    }

    fn seed_database(
        cache: &SearchCache,
        database: &Path,
    ) -> (SearchIndexIdentity, SearchResultKey) {
        std::fs::write(database, b"database").unwrap();
        let preferred = db::get_index_path(database);
        let source = IndexSource::from_database(database, 0).unwrap();
        SearchIndexChunk::default()
            .write_to_with_source(&preferred, source.clone())
            .unwrap()
            .expect_durable();
        let identity = SearchIndexIdentity::for_test_database(database, source).unwrap();
        let index = MmapSearchIndex::open(&preferred).unwrap();
        let key = SearchResultKey::new(GameQuery::new(), identity.clone());
        cache
            .insert_index(identity.clone(), index, cache.invalidation_snapshot())
            .unwrap();
        cache.insert_result(key.clone(), (Vec::new(), Vec::new()));
        (identity, key)
    }

    #[test]
    fn invalidation_matches_replacement_with_changed_spelling_and_keeps_readers() {
        let (directory, cache, database, identity, key) = invalidation_fixture();
        let reader = cache.get_index(&identity).unwrap();
        let snapshot = cache.invalidation_snapshot();
        std::fs::rename(&database, directory.path().join("old.db")).unwrap();
        let replacement = directory.path().join("CACHED.db");
        std::fs::write(&replacement, b"replacement").unwrap();
        let target =
            crate::infra::path_authority::DatabaseFileTarget::for_test_path(&replacement).unwrap();
        assert_ne!(identity.source.object, target.identity());
        assert_ne!(database.file_name(), replacement.file_name());
        cache.invalidate_database(&target);
        assert!(
            cache.get_index(&identity).is_none(),
            "changed object and spelling must evict index"
        );
        assert!(
            cache.get_result(&key).is_none(),
            "changed object and spelling must evict result"
        );
        assert_eq!(
            reader.source(),
            &identity.source,
            "readers retain the mapped generation"
        );
        cache
            .insert_index(identity.clone(), reader, snapshot)
            .unwrap();
        assert!(
            cache.get_index(&identity).is_none(),
            "late insertion must remain uncached"
        );
    }

    #[test]
    fn invalidation_evicts_other_objects_in_the_same_parent_only() {
        let (directory, cache, database, identity, key) = invalidation_fixture();
        let (sibling, sibling_key) = seed_database(&cache, &directory.path().join("sibling.db"));
        let unrelated = tempdir().unwrap();
        let (other, other_key) = seed_database(&cache, &unrelated.path().join("other.db"));
        let target =
            crate::infra::path_authority::DatabaseFileTarget::for_test_path(&database).unwrap();
        assert_ne!(sibling.source.object, target.identity());
        cache.invalidate_database(&target);
        for (identity, key) in [(&identity, &key), (&sibling, &sibling_key)] {
            assert!(
                cache.get_index(identity).is_none(),
                "same parent must evict index"
            );
            assert!(
                cache.get_result(key).is_none(),
                "same parent must evict result"
            );
        }
        assert!(
            cache.get_index(&other).is_some(),
            "different directory keeps index"
        );
        assert!(
            cache.get_result(&other_key).is_some(),
            "different directory keeps result"
        );
    }

    #[test]
    fn parent_metadata_failure_evicts_both_caches_and_rejects_late_insertion() {
        let (_directory, cache, database, identity, key) = invalidation_fixture();
        let unrelated = tempdir().unwrap();
        let (other, other_key) = seed_database(&cache, &unrelated.path().join("other.db"));
        let reader = cache.get_index(&identity).unwrap();
        let snapshot = cache.invalidation_snapshot();
        let target =
            crate::infra::path_authority::DatabaseFileTarget::for_test_path(&database).unwrap();
        FAIL_NEXT_SEARCH_PARENT_IDENTITY.with(|fail| fail.set(true));
        cache.invalidate_database(&target);
        assert!(
            cache.invalidation_snapshot() > snapshot,
            "failed metadata still advances invalidation"
        );
        for (identity, key) in [(&identity, &key), (&other, &other_key)] {
            assert!(
                cache.get_index(identity).is_none(),
                "metadata failure must clear every index"
            );
            assert!(
                cache.get_result(key).is_none(),
                "metadata failure must clear every result"
            );
        }
        cache
            .insert_index(identity.clone(), reader, snapshot)
            .unwrap();
        assert!(
            cache.get_index(&identity).is_none(),
            "metadata failure must reject late insertion"
        );
    }

    fn assert_alias_shares_cache_and_leases(
        database: &Path,
        alias: &Path,
        cache: &SearchCache,
        identity: &SearchIndexIdentity,
        key: &SearchResultKey,
    ) {
        use crate::infra::path_authority::DatabaseFileTarget;
        let original = DatabaseFileTarget::for_test_path(database).unwrap();
        let aliased = DatabaseFileTarget::for_test_path(alias).unwrap();
        assert_ne!(original.path(), aliased.path());
        assert_eq!(original.identity(), aliased.identity());
        let alias_identity =
            SearchIndexIdentity::for_test_database(alias, identity.source.clone()).unwrap();
        assert_eq!(
            &alias_identity, identity,
            "aliases mapping one sidecar must have equal identities"
        );
        assert!(
            cache.get_index(&alias_identity).is_some(),
            "alias must reuse cached index"
        );
        let alias_key = SearchResultKey::new(key.query.clone(), alias_identity.clone());
        assert!(
            cache.get_result(&alias_key).is_some(),
            "alias must reuse cached result"
        );
        // A competing mapping with distinct provenance proves insert returns the existing mapping.
        let alternate = database.with_extension("alternate.ecsi");
        let mut alternate_source = identity.source.clone();
        alternate_source.revision += 1;
        SearchIndexChunk::default()
            .write_to_with_source(&alternate, alternate_source)
            .unwrap()
            .expect_durable();
        let shared = cache
            .insert_index(
                alias_identity,
                MmapSearchIndex::open(alternate).unwrap(),
                cache.invalidation_snapshot(),
            )
            .unwrap();
        assert_eq!(
            shared.source(),
            &identity.source,
            "alias insertion must deduplicate the mapped index"
        );
        assert_eq!(cache.cached_index_count(), 1);
        let generation = cache.generation_lock(&original);
        let alias_generation = cache.generation_lock(&aliased);
        let held = generation.lock();
        assert!(
            alias_generation.try_lock().is_none(),
            "aliases share generation exclusion"
        );
        drop(held);
        let collision = cache.collision_lock(key.query.clone(), &original);
        let alias_collision = cache.collision_lock(key.query.clone(), &aliased);
        let held = collision.lock();
        assert!(
            alias_collision.try_lock().is_none(),
            "aliases share collision exclusion"
        );
        let mut other_query = key.query.clone();
        other_query.player1 = Some(1);
        assert!(cache
            .collision_lock(other_query, &aliased)
            .try_lock()
            .is_some());
        drop(held);
    }

    #[test]
    fn hard_link_aliases_share_identity_cache_and_leases() {
        let (directory, cache, database, identity, key) = invalidation_fixture();
        let alias = directory.path().join("alias.db");
        std::fs::hard_link(&database, &alias).unwrap();
        std::fs::hard_link(db::get_index_path(&database), db::get_index_path(&alias)).unwrap();
        assert_alias_shares_cache_and_leases(&database, &alias, &cache, &identity, &key);
    }

    #[test]
    fn native_case_aliases_share_identity_cache_and_leases() {
        let (directory, cache, database, identity, key) = invalidation_fixture();
        let alias = directory.path().join("CACHED.db");
        if let Err(error) = std::fs::metadata(&alias) {
            assert_eq!(error.kind(), io::ErrorKind::NotFound);
            writeln!(
                std::io::stderr().lock(),
                "CASE_ALIAS_APPLICABLE=false: alternate spelling is absent on this volume"
            )
            .unwrap();
            return;
        }
        writeln!(
            std::io::stderr().lock(),
            "CASE_ALIAS_APPLICABLE=true: alternate spelling resolves on this volume"
        )
        .unwrap();
        assert_alias_shares_cache_and_leases(&database, &alias, &cache, &identity, &key);
        std::fs::rename(&database, directory.path().join("old.db")).unwrap();
        std::fs::write(&alias, b"replacement").unwrap();
        let target =
            crate::infra::path_authority::DatabaseFileTarget::for_test_path(&alias).unwrap();
        assert_ne!(identity.source.object, target.identity());
        cache.invalidate_database(&target);
        assert!(
            cache.get_index(&identity).is_none(),
            "native alias replacement evicts index"
        );
        assert!(
            cache.get_result(&key).is_none(),
            "native alias replacement evicts result"
        );
    }

    #[test]
    fn parent_metadata_failure_during_identity_construction_propagates() {
        let (_directory, _cache, database, identity, _key) = invalidation_fixture();
        FAIL_NEXT_SEARCH_PARENT_IDENTITY.with(|fail| fail.set(true));
        let result = SearchIndexIdentity::for_test_database(&database, identity.source);
        assert!(
            matches!(result, Err(Error::Io(_))),
            "parent metadata error must propagate before publication"
        );
    }

    #[test]
    fn generation_lock_is_shared_only_for_the_same_object() {
        let (directory, cache, database, _identity, _key) = invalidation_fixture();
        let other_database = directory.path().join("other.db");
        seed_database(&cache, &other_database);
        let target =
            crate::infra::path_authority::DatabaseFileTarget::for_test_path(&database).unwrap();
        let other_target =
            crate::infra::path_authority::DatabaseFileTarget::for_test_path(&other_database)
                .unwrap();
        assert_ne!(target.identity(), other_target.identity());
        let first = cache.generation_lock(&target);
        let same = cache.generation_lock(&target);
        let other = cache.generation_lock(&other_target);
        let held = first.lock();
        assert!(same.try_lock().is_none());
        assert!(other.try_lock().is_some());
        drop(held);
        let first_collision = cache.collision_lock(GameQuery::new(), &target);
        let same_collision = cache.collision_lock(GameQuery::new(), &target);
        let other_collision = cache.collision_lock(GameQuery::new(), &other_target);
        let held = first_collision.lock();
        assert!(same_collision.try_lock().is_none());
        assert!(other_collision.try_lock().is_some());
        drop(held);
    }

    #[test]
    fn clear_keeps_generation_and_collision_locks_with_live_leases() {
        let cache = Arc::new(SearchCache::default());
        assert_clear_keeps_the_live_lock(&cache, generation_registry, (1, 1));
        assert_clear_keeps_the_live_lock(&cache, collision_registry, (GameQuery::new(), (1, 1)));
    }
}
