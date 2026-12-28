use dashmap::DashMap;
use diesel::prelude::*;
use log::info;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use shakmaty::{fen::Fen, san::SanPlus, Bitboard, Chess, Color, EnPassantMode, Position, Setup};
use specta::Type;
use std::{
    cmp::Reverse,
    collections::{BinaryHeap, HashMap, HashSet},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, Mutex,
    },
    time::Instant,
};
use tauri::Manager;
use tokio::sync::OwnedSemaphorePermit;
use tokio_util::sync::CancellationToken;

#[cfg(test)]
use crate::db::search_index::get_index_path;
use crate::db::search_index::preferred_sidecar_leaf;
#[cfg(test)]
use crate::progress::ProgressUpdateHook;
use crate::{
    db::{
        encoding::{
            database_setup_to_chess, database_start_position, decode_move,
            try_iter_mainline_move_bytes_cancellable,
        },
        get_db_or_create, get_pawn_home, load_and_normalize_games,
        models::*,
        position_counts::{MoveCounts, PositionCountsForFen},
        schema::*,
        search_index::{GameResult, IndexSource, MmapSearchIndex, SearchGameEntryRef},
        DatabaseRepository,
    },
    error::Error,
    infra::{
        blocking::DATABASE_SCAN_BLOCKING_GATEWAY,
        path_authority::{
            classify_probe_error, DatabaseFileTarget, DatabaseHandle, PathOperation,
            ProbeErrorClass,
        },
    },
    progress::{
        handle_running_progress_result, report_running_phase, update_progress_with_state,
        JobProgress, ProgressLease, ProgressState, WorkPhase,
    },
    AppState, PositionStatsKey, SearchCache, SearchIndexIdentity, SearchResultKey,
};

use super::{queries::site_time_control_filter, GameQuery, SampleOrder, SiteTimeControls};
use crate::db::ReviewTimeClass;

const MAX_SAMPLES: usize = 500;

/// Only these filters are accepted by position search, which has no pagination
/// and returns at most 500 sample games (`MAX_SAMPLES`).
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PositionSearchQuery {
    #[specta(optional)]
    pub player1: Option<i32>,
    #[specta(optional)]
    pub player2: Option<i32>,
    #[specta(optional)]
    pub start_date: Option<String>,
    #[specta(optional)]
    pub end_date: Option<String>,
    #[specta(optional)]
    pub range1: Option<(i32, i32)>,
    #[specta(optional)]
    pub range2: Option<(i32, i32)>,
    #[specta(optional)]
    pub position: Option<PositionQueryJs>,
    #[specta(optional)]
    pub wanted_result: Option<String>,
    /// The time classes a game must count as; see `GameQuery::time_classes`.
    #[specta(optional)]
    pub time_classes: Option<Vec<ReviewTimeClass>>,
    #[specta(optional)]
    pub include_unknown_results: Option<bool>,
    #[specta(optional)]
    pub sample_order: Option<SampleOrder>,
    /// The time controls a game must carry, by the site it was played on.
    #[specta(optional)]
    pub site_time_controls: Option<SiteTimeControls>,
    /// Never build a search index: an unindexed database is refused with `not-indexed` (the
    /// Coach's opponent preparation). Not part of the query a result is cached under.
    #[specta(optional)]
    pub read_only: Option<bool>,
}

impl From<PositionSearchQuery> for GameQuery {
    fn from(query: PositionSearchQuery) -> Self {
        Self {
            player1: query.player1,
            player2: query.player2,
            start_date: query.start_date,
            end_date: query.end_date,
            range1: query.range1,
            range2: query.range2,
            position: query.position,
            wanted_result: query.wanted_result,
            time_classes: query.time_classes,
            include_unknown_results: query.include_unknown_results,
            sample_order: query.sample_order,
            site_time_controls: query.site_time_controls,
            ..Self::default()
        }
    }
}

/// Optional metadata filter for batch position statistics (`search_positions_stats`).
#[derive(Debug, Clone, Default, Deserialize, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PositionStatsFilter {
    #[specta(optional)]
    pub player1: Option<i32>,
    #[specta(optional)]
    pub player2: Option<i32>,
    #[specta(optional)]
    pub start_date: Option<String>,
    #[specta(optional)]
    pub include_unknown_results: Option<bool>,
}

impl PositionStatsFilter {
    fn is_empty(&self) -> bool {
        self.player1.is_none()
            && self.player2.is_none()
            && self.start_date.is_none()
            && self.include_unknown_results != Some(true)
    }
}

impl From<PositionStatsFilter> for GameQuery {
    fn from(filter: PositionStatsFilter) -> Self {
        Self {
            player1: filter.player1,
            player2: filter.player2,
            start_date: filter.start_date,
            include_unknown_results: filter.include_unknown_results,
            ..Self::default()
        }
    }
}

#[derive(Debug, Hash, PartialEq, Eq, Clone)]
pub struct ExactData {
    pawn_home: u16,
    position: Chess,
}

#[derive(Debug, Hash, PartialEq, Eq, Clone)]
pub(crate) struct ExactPositionIdentity {
    board: shakmaty::Board,
    turn: Color,
    castling_rights: Bitboard,
    ep_square: Option<shakmaty::Square>,
}

impl ExactPositionIdentity {
    fn new(position: &Chess) -> Self {
        Self {
            board: position.board().clone(),
            turn: position.turn(),
            castling_rights: position.castles().castling_rights(),
            ep_square: position.ep_square(EnPassantMode::Legal),
        }
    }

    #[cfg(test)]
    pub(crate) fn from_fen_for_test(fen: &str) -> Self {
        match PositionQuery::exact_from_fen(fen).unwrap() {
            PositionQuery::Exact(data) => Self::new(&data.position),
            PositionQuery::Partial(_) => unreachable!("exact_from_fen builds an exact query"),
        }
    }

    pub(crate) fn to_stored(&self) -> super::position_counts::StoredPosition {
        let board = &self.board;
        super::position_counts::StoredPosition {
            roles: shakmaty::Role::ALL.map(|role| board.by_role(role).0),
            colors: [board.white().0, board.black().0],
            white_to_move: self.turn == Color::White,
            castling_rights: self.castling_rights.0,
            ep_square: self.ep_square.map(u8::from),
        }
    }

    /// `None` for bitboards no board can have (a damaged store); never panics.
    pub(crate) fn from_stored(stored: &super::position_counts::StoredPosition) -> Option<Self> {
        let mut occupied = 0_u64;
        for role in stored.roles {
            if occupied & role != 0 {
                return None;
            }
            occupied |= role;
        }
        let [white, black] = stored.colors;
        if white & black != 0 || occupied != white | black {
            return None;
        }
        let [pawn, knight, bishop, rook, queen, king] = stored.roles.map(Bitboard);
        let board = shakmaty::Board::from_bitboards(
            shakmaty::ByRole {
                pawn,
                knight,
                bishop,
                rook,
                queen,
                king,
            },
            shakmaty::ByColor {
                white: Bitboard(white),
                black: Bitboard(black),
            },
        );
        let ep_square = match stored.ep_square {
            Some(square) => Some(shakmaty::Square::try_from(square).ok()?),
            None => None,
        };
        Some(Self {
            board,
            turn: if stored.white_to_move {
                Color::White
            } else {
                Color::Black
            },
            castling_rights: Bitboard(stored.castling_rights),
            ep_square,
        })
    }
}

/// Content identity of a game to exclude at most once from a presence scan:
/// its starting position and decoded mainline moves.
#[derive(Debug, Clone)]
pub(crate) struct ExcludedGame {
    start: ExactPositionIdentity,
    moves: Vec<shakmaty::Move>,
}

impl ExcludedGame {
    pub(crate) fn new(start: &Chess, moves: Vec<shakmaty::Move>) -> Self {
        Self {
            start: ExactPositionIdentity::new(start),
            moves,
        }
    }
}

#[derive(Debug, Hash, PartialEq, Eq, Clone)]
pub enum PositionQuery {
    Exact(ExactData),
    Partial(Setup),
}

impl PositionQuery {
    pub fn exact_from_fen(fen: &str) -> Result<PositionQuery, Error> {
        let fen = Fen::from_ascii(fen.as_bytes())?;
        let position = database_setup_to_chess(fen.into_setup())?;
        let pawn_home = get_pawn_home(position.board());
        Ok(PositionQuery::Exact(ExactData {
            pawn_home,
            position,
        }))
    }

    pub fn partial_from_fen(fen: &str) -> Result<PositionQuery, Error> {
        let fen = Fen::from_ascii(fen.as_bytes())?;
        Ok(PositionQuery::Partial(fen.into_setup()))
    }
}

#[derive(Debug, Clone, Deserialize, Type, PartialEq, Eq, Hash)]
pub struct PositionQueryJs {
    pub fen: String,
    pub type_: String,
}

fn convert_position_query(query: PositionQueryJs) -> Result<PositionQuery, Error> {
    match query.type_.as_str() {
        "exact" => PositionQuery::exact_from_fen(&query.fen),
        "partial" => PositionQuery::partial_from_fen(&query.fen),
        _ => Err(Error::InvalidInput(format!(
            "unsupported position query type: {}",
            query.type_
        ))),
    }
}

impl PositionQuery {
    fn matches(&self, position: &Chess) -> bool {
        match self {
            PositionQuery::Exact(ref data) => {
                // Exact search matches side-to-move, board layout, castling rights, and en-passant state.
                // Halfmove and fullmove counters are intentionally excluded.
                data.position.turn() == position.turn()
                    && data.position.board() == position.board()
                    && data.position.castles().castling_rights()
                        == position.castles().castling_rights()
                    && data.position.ep_square(EnPassantMode::Legal)
                        == position.ep_square(EnPassantMode::Legal)
            }
            PositionQuery::Partial(ref data) => {
                let query_board = &data.board;
                let tested_board = position.board();

                is_contained(tested_board.pawns(), query_board.pawns())
                    && is_contained(tested_board.knights(), query_board.knights())
                    && is_contained(tested_board.bishops(), query_board.bishops())
                    && is_contained(tested_board.rooks(), query_board.rooks())
                    && is_contained(tested_board.queens(), query_board.queens())
                    && is_contained(tested_board.kings(), query_board.kings())
                    && is_contained(
                        tested_board.by_color(Color::White),
                        query_board.by_color(Color::White),
                    )
                    && is_contained(
                        tested_board.by_color(Color::Black),
                        query_board.by_color(Color::Black),
                    )
            }
        }
    }

    fn is_reachable_by(&self, pawn_home: u16) -> bool {
        match self {
            PositionQuery::Exact(ref data) => is_end_reachable(data.pawn_home, pawn_home),
            PositionQuery::Partial(_) => true,
        }
    }

    fn can_reach(&self, pawn_home: u16) -> bool {
        match self {
            PositionQuery::Exact(ref data) => is_end_reachable(pawn_home, data.pawn_home),
            PositionQuery::Partial(_) => true,
        }
    }
}

/// Returns true if the end pawn structure is reachable
fn is_end_reachable(end: u16, pos: u16) -> bool {
    end & !pos == 0
}

#[cfg(all(test, unix))]
pub(crate) fn load_search_index(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    search_cache: &Arc<SearchCache>,
    handle: &DatabaseHandle,
) -> Result<(SearchIndexIdentity, MmapSearchIndex), Error> {
    load_search_index_cancellable(
        authority,
        repository,
        search_cache,
        handle,
        &CancellationToken::new(),
    )
}

#[cfg(test)]
std::thread_local! {
    pub(super) static AFTER_FAST_IDENTITY_PROBE_HOOK: std::cell::RefCell<Option<Box<dyn FnOnce()>>> =
        const { std::cell::RefCell::new(None) };
    static AFTER_SIDECAR_OPEN_HOOK: std::cell::RefCell<Option<Box<dyn FnOnce()>>> =
        const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
fn run_after_fast_identity_probe_hook() {
    AFTER_FAST_IDENTITY_PROBE_HOOK.with(|slot| {
        if let Some(hook) = slot.borrow_mut().take() {
            hook();
        }
    });
}

/// Whether loading a search index may build its sidecar (step 18, F): the Coach's
/// look-ups never write next to a database, so they refuse with [`Error::NotIndexed`] instead.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IndexBuild {
    Allowed,
    Refused,
}

/// The index policy of a position-search command: a read-only caller (the Coach's opponent
/// preparation, step 18 G) never builds a search index and is refused with
/// [`Error::NotIndexed`] instead.
fn index_build_for(read_only: Option<bool>) -> IndexBuild {
    if read_only == Some(true) {
        IndexBuild::Refused
    } else {
        IndexBuild::Allowed
    }
}

/// Loads the search index for `handle`, serving a sidecar only when its archived
/// provenance equals the database identity probed by this call.
///
/// The identity probe is the linearization point, so no re-probe after the sidecar open
/// is added (`d-20260929-03`): the sidecar is opened relative to the retained parent,
/// and every call probes again before any cached index or result is reused, so a later
/// change is seen by the next call. Its object, length, mtime and revision now come from
/// the authority-bound file and its bound SQLite open, so one probe describes one object
/// through an A-B-A leaf swap (`f-20260912-07`, `f-20260929-01`).
pub(crate) fn load_search_index_cancellable(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    search_cache: &Arc<SearchCache>,
    handle: &DatabaseHandle,
    cancellation: &CancellationToken,
) -> Result<(SearchIndexIdentity, MmapSearchIndex), Error> {
    load_search_index_with_build(
        authority,
        repository,
        search_cache,
        handle,
        cancellation,
        IndexBuild::Allowed,
        &|| Ok(()),
    )
}

/// Reports a search's phase on its progress lease: the search index build the user is waiting
/// for, then its end (f-20261209-05). A revoked lease cancels the search, like any running report.
fn lease_phase_reporter<'a, R: tauri::Runtime>(
    app: &'a tauri::AppHandle<R>,
    lease: &'a ProgressLease,
    cancellation: &'a CancellationToken,
) -> impl Fn(Option<WorkPhase>) -> Result<(), Error> + 'a {
    let diagnosed = AtomicBool::new(false);
    move |phase| {
        report_running_phase(
            &app.state::<AppState>().progress_state,
            app,
            lease,
            phase,
            "search index",
            &diagnosed,
            cancellation,
        )
    }
}

fn load_search_index_with_build(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    search_cache: &Arc<SearchCache>,
    handle: &DatabaseHandle,
    cancellation: &CancellationToken,
    build: IndexBuild,
    // Called once, before waiting for the generation lock, when this load has to build the index.
    on_generate: &dyn Fn() -> Result<(), Error>,
) -> Result<(SearchIndexIdentity, MmapSearchIndex), Error> {
    resolve_collection_for_read(authority, handle, cancellation)?;
    let probe_attempt =
        || probe_database_source(authority, repository, search_cache, handle, cancellation);
    let (read_target, invalidation_snapshot, expected_source) = probe_attempt()?;
    #[cfg(test)]
    run_after_fast_identity_probe_hook();
    repository.check_target_not_quiesced(&read_target)?;
    if let Some((identity, index)) = open_valid_preferred(
        &read_target,
        &expected_source,
        cancellation,
        Some((search_cache, invalidation_snapshot)),
    )? {
        repository.check_target_not_quiesced(&read_target)?;
        return cache_loaded_index(
            search_cache,
            identity,
            index,
            invalidation_snapshot,
            cancellation,
        );
    }

    // A read-only caller stops here: no valid sidecar means no generation.
    if build == IndexBuild::Refused {
        return Err(Error::NotIndexed);
    }
    on_generate()?;

    // Different queries for the same database may arrive concurrently. One
    // object-owned lock serializes generation across every authorized spelling.
    let generation_object = read_target.identity();
    let generation_lease = search_cache.generation_lock(&read_target);
    let _generation_guard = generation_lease.lock_cancellable(cancellation)?;

    let (read_target, invalidation_snapshot, expected_source) = probe_attempt()?;
    require_generation_object(
        &read_target,
        generation_object,
        "database changed while waiting for search generation",
    )?;
    repository.check_target_not_quiesced(&read_target)?;
    if let Some((identity, index)) = open_valid_preferred(
        &read_target,
        &expected_source,
        cancellation,
        Some((search_cache, invalidation_snapshot)),
    )? {
        repository.check_target_not_quiesced(&read_target)?;
        return cache_loaded_index(
            search_cache,
            identity,
            index,
            invalidation_snapshot,
            cancellation,
        );
    }

    let linked = authority
        .collections()?
        .map(|service| service.is_linked(handle))
        .transpose()?
        .unwrap_or(false);
    let mutate_target = super::resolve_database(
        authority,
        handle,
        if linked {
            PathOperation::DatabaseRead
        } else {
            PathOperation::DatabaseMutate
        },
    )?;
    require_generation_object(
        &mutate_target,
        generation_object,
        "database changed before search generation",
    )?;
    repository.check_target_not_quiesced(&mutate_target)?;
    info!("Search index is absent, corrupt, or stale; generating automatically...");
    let generation_error = match super::generate_search_index(
        handle,
        authority,
        repository,
        search_cache,
        cancellation,
    ) {
        Ok(()) => None,
        Err(
            error @ Error::CommittedDurabilityUncertain(
                crate::error::DurabilityStage::SearchIndexReplacement,
            ),
        ) => Some(error),
        Err(error) => return Err(error),
    };

    let (read_target, invalidation_snapshot, expected_source) = probe_attempt()?;
    let Some((identity, index)) = open_valid_preferred(
        &read_target,
        &expected_source,
        cancellation,
        Some((search_cache, invalidation_snapshot)),
    )?
    else {
        return Err(generation_error
            .unwrap_or_else(|| Error::Conflict("search index changed while loading".into())));
    };
    // Generation's rename landed; the new sidecar is the only copy. Returning
    // CommittedDurabilityUncertain here would fail a search whose index is now valid.
    cache_loaded_index(
        search_cache,
        identity,
        index,
        invalidation_snapshot,
        cancellation,
    )
}

/// A linked collection is refreshed from its PGN (and a retired database refused) before any
/// identity of it is probed.
fn resolve_collection_for_read(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    handle: &DatabaseHandle,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    if let Some(service) = authority.collections()? {
        service.resolve_database(authority, handle, PathOperation::DatabaseRead, cancellation)?;
    }
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    Ok(())
}

/// The database's current target and the index source a valid sidecar must carry, with the
/// search cache's invalidation snapshot taken before the probe (plan O3 / d-20261005-06).
fn probe_database_source(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    search_cache: &SearchCache,
    handle: &DatabaseHandle,
    cancellation: &CancellationToken,
) -> Result<(DatabaseFileTarget, u64, IndexSource), Error> {
    let target = super::resolve_database(authority, handle, PathOperation::DatabaseRead)?;
    let invalidation_snapshot = search_cache.invalidation_snapshot();
    let expected_source =
        super::derived_writes::probe_index_source(repository, search_cache, &target, cancellation)?;
    Ok((target, invalidation_snapshot, expected_source))
}

/// The front of an index load without mapping the index: the identity the index would have, and
/// the invalidation snapshot taken before it was probed. `None` when there is no usable sidecar or
/// the database is a linked collection, whose results are validated only inside the search
/// transaction (`with_search_index`).
fn probe_stored_counts_identity(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    search_cache: &SearchCache,
    handle: &DatabaseHandle,
    cancellation: &CancellationToken,
) -> Result<Option<(SearchIndexIdentity, u64)>, Error> {
    if let Some(service) = authority.collections()? {
        if service.is_linked(handle)? {
            return Ok(None);
        }
    }
    resolve_collection_for_read(authority, handle, cancellation)?;
    let (target, invalidation_snapshot, expected_source) =
        probe_database_source(authority, repository, search_cache, handle, cancellation)?;
    repository.check_target_not_quiesced(&target)?;
    let Some(file) = open_preferred_sidecar(&target)? else {
        return Ok(None);
    };
    let identity = SearchIndexIdentity::from_opened_sidecar(&target, expected_source, &file)?;
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    Ok(Some((identity, invalidation_snapshot)))
}

fn require_generation_object(
    target: &DatabaseFileTarget,
    expected_object: (u64, u64),
    failure_message: &'static str,
) -> Result<(), Error> {
    if target.identity() != expected_object {
        return Err(Error::Conflict(failure_message.into()));
    }
    Ok(())
}

/// The preferred sidecar opened read-only, or `None` when it is absent, a reparse point or
/// malformed; any other open error fails the caller.
fn open_preferred_sidecar(
    target: &DatabaseFileTarget,
) -> Result<Option<crate::infra::inode_ownership::OwnedFile>, Error> {
    let leaf = preferred_sidecar_leaf(target.leaf());
    match crate::infra::fs::open_regular_at(
        target.parent(),
        &leaf,
        crate::infra::fs::RegularFileAccess::ReadOnly,
    ) {
        Ok(file) => Ok(Some(file)),
        Err(error) => match classify_probe_error(&error, target.parent(), &leaf) {
            ProbeErrorClass::NotFound | ProbeErrorClass::Reparse => Ok(None),
            ProbeErrorClass::Malformed => Ok(None),
            ProbeErrorClass::WrongKind | ProbeErrorClass::MappedFile | ProbeErrorClass::Other => {
                Err(error)
            }
        },
    }
}

pub(crate) fn open_valid_preferred(
    target: &DatabaseFileTarget,
    expected_source: &IndexSource,
    cancellation: &CancellationToken,
    cache: Option<(&SearchCache, u64)>,
) -> Result<Option<(SearchIndexIdentity, MmapSearchIndex)>, Error> {
    let Some(file) = open_preferred_sidecar(target)? else {
        return Ok(None);
    };
    #[cfg(test)]
    AFTER_SIDECAR_OPEN_HOOK.with(|slot| {
        if let Some(hook) = slot.borrow_mut().take() {
            hook();
        }
    });
    let identity =
        SearchIndexIdentity::from_opened_sidecar(target, expected_source.clone(), &file)?;
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    if let Some((cache, snapshot)) = cache {
        if let Some(index) = cache.get_index(&identity) {
            // Check after the lookup so an invalidation that began since the
            // database probe cannot reuse a mapping awaiting eviction.
            if cache.invalidation_snapshot() == snapshot {
                return Ok(Some((identity, index)));
            }
        }
    }
    let index = match MmapSearchIndex::open_file_cancellable(file, cancellation) {
        Ok(index) => index,
        Err(Error::Io(error)) if error.kind() == std::io::ErrorKind::InvalidData => {
            return Ok(None)
        }
        Err(error) => return Err(error),
    };
    Ok((index.source() == expected_source).then_some((identity, index)))
}

#[cfg(all(test, unix))]
pub(crate) fn ownership_preferred_probe(
    target: &DatabaseFileTarget,
    source: &IndexSource,
) -> Result<(), Error> {
    open_valid_preferred(target, source, &CancellationToken::new(), None).map(|_| ())
}

fn cache_loaded_index(
    search_cache: &SearchCache,
    identity: SearchIndexIdentity,
    index: MmapSearchIndex,
    invalidation_snapshot: u64,
    cancellation: &CancellationToken,
) -> Result<(SearchIndexIdentity, MmapSearchIndex), Error> {
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    let index = search_cache.insert_index(identity.clone(), index, invalidation_snapshot)?;
    Ok((identity, index))
}

/// Returns true if the subset is contained in the container
fn is_contained(container: Bitboard, subset: Bitboard) -> bool {
    container & subset == subset
}

// Date interval containment: a shaped PGN date with a known year matches when its earliest
// possible date >= start and latest <= end. Unknown years fail bounded queries.
// Unknown months span 01..12. Unknown days end at the known month's last day,
// or 31 for unknown/invalid months. `2025` and `2025.06` stay lexical; text that is no date
// (`NaN-NaN-NaN`) fails bounded queries like an unknown year.
fn matches_date(date: Option<&str>, start: Option<&str>, end: Option<&str>) -> bool {
    if start.is_none() && end.is_none() {
        return true;
    }
    let Some(date) = date.filter(|date| super::pgn_date::known(Some(date)).is_some()) else {
        return false;
    };
    let date = super::pgn_date::canonical(date);
    let date = date.as_ref();
    if !super::pgn_date::is_canonical(date) {
        return start.is_none_or(|bound| date >= bound) && end.is_none_or(|bound| date <= bound);
    }
    let bytes = date.as_bytes();
    if bytes[..4].contains(&b'?') {
        return false;
    }

    let mut earliest = *b"0000.00.00";
    earliest.copy_from_slice(bytes);
    let mut latest = earliest;
    let year = bytes[..4]
        .iter()
        .fold(0_u32, |year, digit| year * 10 + u32::from(digit - b'0'));
    let last_day = match &bytes[5..7] {
        b"04" | b"06" | b"09" | b"11" => b"30",
        b"02" if year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) => b"29",
        b"02" => b"28",
        _ => b"31",
    };
    for (range, last) in [(5..7, b"12"), (8..10, last_day)] {
        if bytes[range.clone()].contains(&b'?') {
            earliest[range.clone()].copy_from_slice(b"01");
            latest[range].copy_from_slice(last);
        }
    }
    start.is_none_or(|bound| earliest.as_slice() >= bound.as_bytes())
        && end.is_none_or(|bound| latest.as_slice() <= bound.as_bytes())
}

pub(super) fn date_interval_endpoint_sql(
    latest: bool,
) -> diesel::expression::SqlLiteral<
    diesel::sql_types::Nullable<diesel::sql_types::Text>,
    impl diesel::query_builder::QueryFragment<diesel::sqlite::Sqlite> + Clone + Send,
> {
    let (month, day) = if latest { ("12", "31") } else { ("01", "01") };
    // Fragments 0..3 are separated by the month, latest and day binds, in that order.
    let endpoint_sql = |date: &str| {
        [
            format!(
                "CASE WHEN length(CAST(({date}) AS BLOB)) = 10
            AND ({date}) GLOB '[0-9?][0-9?][0-9?][0-9?].[0-9?][0-9?].[0-9?][0-9?]'
        THEN CASE WHEN instr(substr(({date}), 1, 4), '?') > 0 THEN NULL
            ELSE substr(({date}), 1, 4) || '.' ||
                CASE WHEN instr(substr(({date}), 6, 2), '?') > 0
                    THEN "
            ),
            format!(
                " ELSE substr(({date}), 6, 2) END || '.' ||
                CASE WHEN instr(substr(({date}), 9, 2), '?') > 0
                    THEN CASE WHEN "
            ),
            format!(
                " AND substr(({date}), 6, 2) BETWEEN '01' AND '12'
                    THEN coalesce(strftime('%d', date(
                        substr(({date}), 1, 4) || '-' ||
                        substr(({date}), 6, 2) || '-01', '+1 month', '-1 day')), '31')
                    ELSE "
            ),
            format!(
                " END ELSE substr(({date}), 9, 2) END
            END
        ELSE ({date}) END"
            ),
        ]
    };
    let date = r#""Games"."Date""#;
    let canonical = endpoint_sql(&super::pgn_date::canonical_sql(date));
    let raw = endpoint_sql(date);
    // Text that is no date has no endpoint, so it fails every bound (`matches_date`).
    diesel::dsl::sql(&format!(
        r#"CASE WHEN {} IS NULL THEN NULL
        WHEN length(CAST("Games"."Date" AS BLOB)) IN (8, 9) THEN ("#,
        super::pgn_date::known_sql(date)
    ))
    .sql(&canonical[0])
    .bind::<diesel::sql_types::Text, _>(month)
    .sql(&canonical[1])
    .bind::<diesel::sql_types::Bool, _>(latest)
    .sql(&canonical[2])
    .bind::<diesel::sql_types::Text, _>(day)
    .sql(&canonical[3])
    .sql(") ELSE (")
    .sql(&raw[0])
    .bind::<diesel::sql_types::Text, _>(month)
    .sql(&raw[1])
    .bind::<diesel::sql_types::Bool, _>(latest)
    .sql(&raw[2])
    .bind::<diesel::sql_types::Text, _>(day)
    .sql(&raw[3])
    .sql(") END")
}

/// Inclusive Elo bound. The index stores a missing rating as 0, so a band
/// starting above 0 excludes unrated players.
fn elo_in_range(elo: i16, range: Option<(i32, i32)>) -> bool {
    let elo = i32::from(elo);
    range.is_none_or(|(min, max)| elo >= min && elo <= max)
}

#[cfg(test)]
thread_local! {
    // Per thread, not per process: search_position_blocking reads it on the calling test's
    // thread, so a parallel search test cannot count into an instrumented test's counters.
    static SEARCH_POSITION_INSTRUMENT: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    // Replaces only loop input, after the real sidecar has been fully validated.
    static SEARCH_ENTRY_MOVES_OVERRIDE: std::cell::Cell<Option<&'static [u8]>> = const { std::cell::Cell::new(None) };
}
// Taken only by `mod tests`, which is unix-only; `cfg(test)` alone is dead code on Windows.
#[cfg(all(test, unix))]
static SEARCH_POSITION_INSTRUMENT_LOCK: Mutex<()> = Mutex::new(());
#[cfg(test)]
static PROCESS_ENTRY_CALLS: AtomicUsize = AtomicUsize::new(0);
#[cfg(test)]
static MAINLINE_REPLAYS: std::sync::LazyLock<Mutex<HashMap<i32, usize>>> =
    std::sync::LazyLock::new(|| Mutex::new(HashMap::new()));

#[cfg(test)]
type GameIdLoadHook = Box<dyn FnOnce() -> Option<Result<HashSet<i32>, Error>>>;

#[cfg(test)]
thread_local! {
    // Runs at the start of load_time_control_game_ids, inside the SQLite cancellation scope.
    // Some(result) replaces the whole load.
    static GAME_ID_LOAD_HOOK: std::cell::RefCell<Option<GameIdLoadHook>> =
        const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
fn take_game_id_load_hook() -> Option<Result<HashSet<i32>, Error>> {
    GAME_ID_LOAD_HOOK
        .with(|hook| hook.borrow_mut().take())
        .and_then(|hook| hook())
}

/// Bounds of the renderer-supplied time-control allow-list.
const MAX_TIME_CONTROLS: usize = 1024;
/// Over-the-board databases spell whole time controls out in the tag.
const MAX_TIME_CONTROL_BYTES: usize = 512;

/// The cache-key form of a time-class filter: an empty list is refused (the renderer sends none
/// instead), the rest is sorted and de-duplicated so equivalent lists share one collision lock and
/// one cache entry, and every class, the same search as no filter, becomes none.
fn canonical_time_class_filter(
    time_classes: &mut Option<Vec<ReviewTimeClass>>,
) -> Result<(), Error> {
    let Some(classes) = time_classes else {
        return Ok(());
    };
    if classes.is_empty() {
        return Err(Error::InvalidInput(
            "time class filter names no time class".into(),
        ));
    }
    classes.sort_unstable();
    classes.dedup();
    if classes.len() == crate::db::time_class::TIME_CLASSES.len() {
        *time_classes = None;
    }
    Ok(())
}

/// Refuses an oversized allow-list of verbatim `TimeControl` values.
pub(super) fn check_time_control_values(values: &[String]) -> Result<(), Error> {
    if values.len() > MAX_TIME_CONTROLS {
        return Err(Error::InvalidInput(format!(
            "time control filter exceeds {MAX_TIME_CONTROLS} entries"
        )));
    }
    if values
        .iter()
        .any(|value| value.len() > MAX_TIME_CONTROL_BYTES)
    {
        return Err(Error::InvalidInput(format!(
            "time control filter entry exceeds {MAX_TIME_CONTROL_BYTES} bytes"
        )));
    }
    Ok(())
}

/// Ids of the games of the query's players that carry one of its time controls. The players
/// bound the read through their indexes: a large database has millions of other games.
/// Runs as the entire body of one `with_sqlite_cancellation` scope.
fn load_time_control_game_ids(
    db: &mut SqliteConnection,
    query: &GameQuery,
    time_controls: &SiteTimeControls,
) -> Result<HashSet<i32>, Error> {
    #[cfg(test)]
    if let Some(result) = take_game_id_load_hook() {
        return result;
    }
    let mut matching = games::table
        .select(games::id)
        .filter(site_time_control_filter(time_controls.keys()?))
        .into_boxed();
    if let Some(white) = query.player1 {
        matching = matching.filter(games::white_id.eq(white));
    }
    if let Some(black) = query.player2 {
        matching = matching.filter(games::black_id.eq(black));
    }
    let ids: Vec<i32> = matching.load(db)?;
    Ok(ids.into_iter().collect())
}

fn parse_wanted_result(value: Option<&str>) -> Result<Option<GameResult>, Error> {
    value
        .map(|value| match value {
            "any" => Ok(None),
            "whitewon" => Ok(Some(GameResult::WhiteWin)),
            "blackwon" => Ok(Some(GameResult::BlackWin)),
            "draw" => Ok(Some(GameResult::Draw)),
            _ => Err(Error::InvalidInput(format!(
                "unsupported result filter: {value}"
            ))),
        })
        .transpose()
        .map(Option::flatten)
}

fn matches_search_metadata(
    entry: SearchGameEntryRef<'_>,
    query: &GameQuery,
    wanted_result: Option<GameResult>,
    time_class_mask: Option<u8>,
    time_control_game_ids: Option<&HashSet<i32>>,
) -> bool {
    query.player1.is_none_or(|id| id == entry.white_id)
        && query.player2.is_none_or(|id| id == entry.black_id)
        && match wanted_result {
            Some(wanted) => entry.result == wanted,
            None => {
                query.include_unknown_results == Some(true)
                    || !matches!(entry.result, GameResult::None | GameResult::Other)
            }
        }
        && matches_date(
            entry.date,
            query.start_date.as_deref(),
            query.end_date.as_deref(),
        )
        && elo_in_range(entry.white_elo, query.range1)
        && elo_in_range(entry.black_elo, query.range2)
        && time_class_mask.is_none_or(|mask| entry.time_classes & mask != 0)
        && time_control_game_ids.is_none_or(|ids| ids.contains(&entry.id))
}

const RECENT_GAMES_PER_MOVE: usize = 10;

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq, Type)]
pub struct YearCount {
    pub year: i32,
    pub count: i32,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq, Type)]
pub struct RecentGame {
    pub date: String,
    pub game_id: i32,
}

/// Lowest average rating of each explorer rating band: below 1600, 1600–1999, 2000–2399, 2400 up.
const RATING_BAND_FLOORS: [i32; 4] = [0, 1600, 2000, 2400];
/// FIDE's 400-point rule, as `fideExpectedScore` in `src/utils/fideRating.ts`.
const MAX_COUNTED_RATING_DIFFERENCE: i32 = 400;
/// The Elo scale: a 400-point difference is a tenfold difference in winning odds.
const ELO_SCALE: f64 = 400.0;

/// White's expected score of one game, 1 / (1 + 10^(−d/400)) with the rating difference d clamped
/// to ±400: the rule of `fideExpectedScore` in `src/utils/fideRating.ts`, which the explorer's
/// figures must agree with.
fn white_expected_score(white_elo: i32, black_elo: i32) -> f64 {
    let difference = (white_elo - black_elo).clamp(
        -MAX_COUNTED_RATING_DIFFERENCE,
        MAX_COUNTED_RATING_DIFFERENCE,
    );
    1.0 / (1.0 + 10f64.powf(-f64::from(difference) / ELO_SCALE))
}

/// The band of a game by its players' average rating.
fn rating_band_floor(white_elo: i32, black_elo: i32) -> i32 {
    let average = (white_elo + black_elo) / 2;
    RATING_BAND_FLOORS
        .into_iter()
        .rfind(|floor| average >= *floor)
        .unwrap_or(RATING_BAND_FLOORS[0])
}

/// The games of one rating band in which both players are rated and the result is known.
#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Type)]
pub struct RatingBandScore {
    /// The band's lowest average rating, 0 for the lowest band.
    pub min_elo: i32,
    pub white: i32,
    pub draw: i32,
    pub black: i32,
    /// White's expected points over these games from the players' ratings.
    pub white_expected: f64,
}

// PGN unknown components sort below known components, as in `pgn_date::sort_key_sql`.
fn date_order_components(date: &str) -> impl Iterator<Item = char> + '_ {
    date.chars()
        .map(|value| if value == '?' { '0' } else { value })
}

fn compare_recent_game(
    a_date: &str,
    a_game_id: i32,
    b_date: &str,
    b_game_id: i32,
) -> std::cmp::Ordering {
    date_order_components(b_date)
        .cmp(date_order_components(a_date))
        .then_with(|| b_game_id.cmp(&a_game_id))
}

fn recency_year(date: &str) -> Option<i32> {
    let digits = date.as_bytes().get(..4)?;
    if !digits.iter().all(u8::is_ascii_digit)
        || !matches!(date.as_bytes().get(4), None | Some(b'.'))
    {
        return None;
    }
    let year = digits
        .iter()
        .fold(0, |year, digit| year * 10 + i32::from(digit - b'0'));
    (year > 0).then_some(year)
}

#[derive(Debug, Default, Serialize, Deserialize, Clone, Type)]
pub struct PositionStats {
    #[serde(rename = "move")]
    pub move_: String,
    pub white: i32,
    pub draw: i32,
    pub black: i32,
    pub unknown: i32,
    pub last_played: Option<String>,
    pub year_counts: Vec<YearCount>,
    pub recent: Vec<RecentGame>,
    /// Rated games with a known result by rating band, ascending, empty bands left out.
    pub rating_bands: Vec<RatingBandScore>,
}

impl PositionStats {
    /// The heap bytes of the figures besides the move text, which callers count themselves.
    pub(crate) fn figures_heap_bytes(&self) -> usize {
        self.last_played.as_ref().map_or(0, String::capacity)
            + self.year_counts.capacity() * std::mem::size_of::<YearCount>()
            + self.rating_bands.capacity() * std::mem::size_of::<RatingBandScore>()
            + self.recent.capacity() * std::mem::size_of::<RecentGame>()
            + self
                .recent
                .iter()
                .map(|game| game.date.capacity())
                .sum::<usize>()
    }

    fn record_rating(&mut self, white_elo: i16, black_elo: i16, result: GameResult) {
        let (white_elo, black_elo) = (i32::from(white_elo), i32::from(black_elo));
        // The index stores a missing rating as 0.
        if white_elo <= 0 || black_elo <= 0 {
            return;
        }
        let tally: fn(&mut RatingBandScore) = match result {
            GameResult::WhiteWin => |band| band.white += 1,
            GameResult::Draw => |band| band.draw += 1,
            GameResult::BlackWin => |band| band.black += 1,
            GameResult::Other | GameResult::None => return,
        };
        let min_elo = rating_band_floor(white_elo, black_elo);
        let index = match self
            .rating_bands
            .binary_search_by_key(&min_elo, |band| band.min_elo)
        {
            Ok(index) => index,
            Err(index) => {
                self.rating_bands.insert(
                    index,
                    RatingBandScore {
                        min_elo,
                        white: 0,
                        draw: 0,
                        black: 0,
                        white_expected: 0.0,
                    },
                );
                index
            }
        };
        let band = &mut self.rating_bands[index];
        tally(band);
        band.white_expected += white_expected_score(white_elo, black_elo);
    }

    fn record_date(&mut self, date: Option<&str>, game_id: i32) {
        let Some((date, year)) = date.and_then(|date| recency_year(date).map(|year| (date, year)))
        else {
            return;
        };
        let date = super::pgn_date::canonical(date);
        match self
            .year_counts
            .binary_search_by_key(&year, |item| item.year)
        {
            Ok(index) => self.year_counts[index].count += 1,
            Err(index) => self.year_counts.insert(index, YearCount { year, count: 1 }),
        }
        if self.last_played.as_deref().is_none_or(|last| {
            date_order_components(&date)
                .cmp(date_order_components(last))
                .is_gt()
        }) {
            self.last_played = Some(date.as_ref().to_owned());
        }
        if self.recent.len() == RECENT_GAMES_PER_MOVE {
            if self.recent.last().is_some_and(|oldest| {
                compare_recent_game(&oldest.date, oldest.game_id, &date, game_id).is_le()
            }) {
                return;
            }
            self.recent.pop();
        }
        let insert_at = self.recent.partition_point(|existing| {
            compare_recent_game(&existing.date, existing.game_id, &date, game_id).is_le()
        });
        self.recent.insert(
            insert_at,
            RecentGame {
                date: date.into_owned(),
                game_id,
            },
        );
    }
}

/// The counts recorded here are kept across restarts by `db::position_counts`: a change of what
/// is counted, or how, bumps its `FORMAT_VERSION` so stored figures are dropped.
fn record_opening<K: Eq + std::hash::Hash>(
    openings: &DashMap<K, PositionStats>,
    key: K,
    entry: SearchGameEntryRef<'_>,
) {
    let mut opening = openings.entry(key).or_default();
    match entry.result {
        GameResult::WhiteWin => opening.white += 1,
        GameResult::BlackWin => opening.black += 1,
        GameResult::Draw => opening.draw += 1,
        GameResult::Other | GameResult::None => opening.unknown += 1,
    }
    opening.record_rating(entry.white_elo, entry.black_elo, entry.result);
    opening.record_date(entry.date, entry.id);
}

fn collect_openings(openings: DashMap<String, PositionStats>) -> Vec<PositionStats> {
    openings
        .into_iter()
        .map(|(key, mut value)| {
            value.move_ = key;
            value
        })
        .collect()
}

fn invalid_move_stream(game_id: i32, error: Error) -> Error {
    match error {
        Error::Cancellation => Error::Cancellation,
        error => Error::InvalidInput(format!("game {game_id} has invalid move stream: {error}")),
    }
}

/// The "move" a game that ended in the searched position is counted under.
pub const GAME_ENDED_MOVE: &str = "*";

fn matched_position_continuation(
    game_id: i32,
    chess: Chess,
    next_byte: Option<u8>,
) -> Result<String, Error> {
    let Some(next_byte) = next_byte else {
        return Ok(GAME_ENDED_MOVE.to_string());
    };
    let next_move = decode_move(next_byte, &chess).ok_or_else(|| {
        Error::InvalidInput(format!(
            "game {game_id} has illegal encoded move {next_byte}"
        ))
    })?;
    let san = SanPlus::from_move(chess, &next_move);
    Ok(san.to_string())
}

fn get_move_after_match(
    game_id: i32,
    move_blob: &[u8],
    fen: &Option<&str>,
    query: &PositionQuery,
    cancellation: &CancellationToken,
) -> Result<Option<String>, Error> {
    // A single query uses `matches` directly, avoiding an exact-identity hash lookup.
    let matcher = ReplayQueries {
        queries: std::slice::from_ref(query),
        exact: HashMap::new(),
        linear_queries: vec![0],
    };
    Ok(replay_position_matches(
        game_id,
        move_blob,
        *fen,
        &matcher,
        vec![0],
        cancellation,
        #[cfg(test)]
        false,
    )?
    .pop()
    .map(|(_, continuation)| continuation))
}

/// Exact hashes select candidates, while `matches` remains the matching authority.
struct ReplayQueries<'a> {
    queries: &'a [PositionQuery],
    exact: HashMap<ExactPositionIdentity, Vec<usize>>,
    /// Queries checked by `matches` without an exact-identity hash lookup.
    linear_queries: Vec<usize>,
}

impl<'a> ReplayQueries<'a> {
    fn new(queries: &'a [PositionQuery]) -> Self {
        let mut exact = HashMap::<_, Vec<_>>::new();
        let mut linear_queries = Vec::new();
        for (index, query) in queries.iter().enumerate() {
            match query {
                PositionQuery::Exact(data) => exact
                    .entry(ExactPositionIdentity::new(&data.position))
                    .or_default()
                    .push(index),
                PositionQuery::Partial(_) => linear_queries.push(index),
            }
        }
        Self {
            queries,
            exact,
            linear_queries,
        }
    }
}

fn entry_matches_excluded_game(
    entry: SearchGameEntryRef<'_>,
    excluded: &ExcludedGame,
    cancellation: &CancellationToken,
) -> Result<bool, Error> {
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    let mut chess = database_start_position(entry.id, entry.fen)?;
    if ExactPositionIdentity::new(&chess) != excluded.start {
        return Ok(false);
    }
    let mainline_bytes: Vec<u8> =
        try_iter_mainline_move_bytes_cancellable(entry.moves, cancellation)
            .map_err(|error| invalid_move_stream(entry.id, error))?
            .collect();
    if mainline_bytes.len() != excluded.moves.len() {
        return Ok(false);
    }
    for (byte, expected) in mainline_bytes.into_iter().zip(&excluded.moves) {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let decoded = decode_move(byte, &chess).ok_or_else(|| {
            Error::InvalidInput(format!("game {} has illegal encoded move {byte}", entry.id))
        })?;
        if decoded != *expected {
            return Ok(false);
        }
        chess.play_unchecked(&decoded);
    }
    Ok(true)
}

#[allow(clippy::too_many_arguments)]
fn replay_position_matches(
    game_id: i32,
    move_blob: &[u8],
    fen: Option<&str>,
    matcher: &ReplayQueries<'_>,
    mut candidates: Vec<usize>,
    cancellation: &CancellationToken,
    #[cfg(test)] instrument: bool,
) -> Result<Vec<(usize, String)>, Error> {
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    let mut chess = database_start_position(game_id, fen)?;

    #[cfg(test)]
    if instrument {
        *MAINLINE_REPLAYS
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .entry(game_id)
            .or_default() += 1;
    }
    let mut mainline = try_iter_mainline_move_bytes_cancellable(move_blob, cancellation)
        .map_err(|error| invalid_move_stream(game_id, error))?
        .peekable();
    let mut found = Vec::new();
    loop {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let exact_matches = if matcher.exact.is_empty() {
            None
        } else {
            matcher.exact.get(&ExactPositionIdentity::new(&chess))
        };
        let matching = exact_matches
            .into_iter()
            .flatten()
            .chain(matcher.linear_queries.iter());
        for &index in matching {
            if candidates.contains(&index) && matcher.queries[index].matches(&chess) {
                let continuation = matched_position_continuation(
                    game_id,
                    chess.clone(),
                    mainline.peek().copied(),
                )?;
                found.push((index, continuation));
                candidates.retain(|candidate| *candidate != index);
            }
        }
        if candidates.is_empty() {
            break;
        }
        let Some(byte) = mainline.next() else { break };
        let m = decode_move(byte, &chess).ok_or_else(|| {
            Error::InvalidInput(format!("game {game_id} has illegal encoded move {byte}"))
        })?;
        chess.play_unchecked(&m);

        if super::position_signature::is_irreversible(&m) {
            let board = chess.board();
            let pawn_home = get_pawn_home(board);
            candidates.retain(|index| matcher.queries[*index].is_reachable_by(pawn_home));
            if candidates.is_empty() {
                break;
            }
        }
    }
    Ok(found)
}

fn search_progress_percent(processed: usize, total: usize) -> f32 {
    if total == 0 {
        return 0.0;
    }
    (processed as f64 / total as f64 * 100.0) as f32
}

#[allow(clippy::too_many_arguments)]
fn report_position_search_progress<R: tauri::Runtime>(
    processed: usize,
    total: usize,
    app: &tauri::AppHandle<R>,
    lease: &ProgressLease,
    context: &str,
    progress_error_diagnosed: &AtomicBool,
    cancellation: &CancellationToken,
    #[cfg(test)] progress_update: Option<&ProgressUpdateHook<'_>>,
) -> Result<(), Error> {
    if !processed.is_multiple_of(POSITION_SEARCH_PROGRESS_INTERVAL) {
        return Ok(());
    }
    let percent = search_progress_percent(processed, total);
    let report_progress = || {
        update_progress_with_state(
            &app.state::<AppState>().progress_state,
            app,
            lease,
            percent,
            ProgressState::Running,
        )
    };
    #[cfg(test)]
    let progress_result = progress_update
        .and_then(|update| update(lease, percent))
        .unwrap_or_else(report_progress);
    #[cfg(not(test))]
    let progress_result = report_progress();
    handle_running_progress_result(
        progress_result,
        context,
        lease,
        progress_error_diagnosed,
        Some(cancellation),
    )
}

#[derive(Debug, Serialize, Clone, Type)]
pub struct PositionStatsForFen {
    pub fen: String,
    pub openings: Vec<PositionStats>,
}

#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)]
pub async fn search_positions_stats(
    file: DatabaseHandle,
    fens: Vec<String>,
    filter: Option<PositionStatsFilter>,
    read_only: Option<bool>,
    app: tauri::AppHandle,
    tab_id: String,
    ticket: Option<String>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<PositionStatsForFen>, Error> {
    dispatch_position_search(
        "search_positions_stats",
        tab_id,
        ticket,
        app,
        window,
        state,
        move |authority, repository, search_cache, permit, lease, app, token| {
            search_positions_stats_blocking(
                &authority,
                &repository,
                &search_cache,
                permit,
                lease,
                app,
                file,
                fens,
                filter,
                index_build_for(read_only),
                token,
            )
        },
    )
    .await
}

#[cfg(test)]
thread_local! {
    static CANCEL_AFTER_ENTRY: std::cell::Cell<Option<usize>> = const { std::cell::Cell::new(None) };
    /// Makes the next scan on this thread replay every game, as it did before signature segments.
    static FULL_SCAN_ONLY: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    /// How many positions the last counts request on this thread scanned (`None`: no scan).
    static COUNTS_SCANNED: std::cell::Cell<Option<usize>> = const { std::cell::Cell::new(None) };
}

/// The requested FENs as exact positions: one key per FEN in request order, and each distinct
/// position once with its query.
type ExactRequest = (
    Vec<ExactPositionIdentity>,
    HashMap<ExactPositionIdentity, PositionQuery>,
);

fn exact_positions(
    fens: &[String],
    cancellation: &CancellationToken,
) -> Result<ExactRequest, Error> {
    let mut input_keys = Vec::with_capacity(fens.len());
    let mut unique = HashMap::new();
    for fen in fens {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let query = PositionQuery::exact_from_fen(fen)
            .map_err(|error| Error::InvalidInput(format!("invalid exact position FEN: {error}")))?;
        if let PositionQuery::Exact(data) = &query {
            let key = ExactPositionIdentity::new(&data.position);
            input_keys.push(key.clone());
            unique.entry(key).or_insert(query);
        }
    }
    Ok((input_keys, unique))
}

/// Test-only inputs of one `visit_games` scan, taken from the calling test's thread before the scan
/// starts.
#[cfg(test)]
struct ScanTestHooks {
    instrument: bool,
    moves_override: Option<&'static [u8]>,
    cancel_after: Option<usize>,
    full_scan_only: bool,
}

#[cfg(test)]
impl ScanTestHooks {
    fn take() -> Self {
        Self {
            instrument: SEARCH_POSITION_INSTRUMENT.get(),
            moves_override: SEARCH_ENTRY_MOVES_OVERRIDE.take(),
            cancel_after: CANCEL_AFTER_ENTRY.take(),
            full_scan_only: FULL_SCAN_ONLY.take(),
        }
    }
}

/// The games to replay, ascending and each once, and per game the queries it is a candidate for:
/// `queries[starts[i]..starts[i + 1]]` for `entries[i]`.
struct SignatureVisits {
    entries: Vec<usize>,
    starts: Vec<usize>,
    queries: Vec<usize>,
}

/// How many games `visit_games` visits for `listed`.
fn visit_count(index: &MmapSearchIndex, listed: Option<&SignatureVisits>) -> usize {
    listed.map_or(index.len(), |visits| visits.entries.len())
}

impl SignatureVisits {
    fn queries_of(&self, slot: usize) -> &[usize] {
        &self.queries[self.starts[slot]..self.starts[slot + 1]]
    }
}

/// The games to replay for `queries`, each with the queries it may answer, when every query is an
/// exact position within the index's signature depth and their lists name at most half as many
/// game-query pairs as the index has games; `None` otherwise, when one pass over every game for all
/// queries costs no more (an uncovered query needs that pass anyway). The bound also caps the
/// visit list at half the index.
fn signature_visits(
    index: &MmapSearchIndex,
    queries: &[PositionQuery],
    cancellation: &CancellationToken,
    #[cfg(test)] hooks: &ScanTestHooks,
) -> Result<Option<SignatureVisits>, Error> {
    #[cfg(test)]
    if hooks.full_scan_only {
        return Ok(None);
    }
    let mut by_key: HashMap<u64, Vec<usize>> = HashMap::new();
    for (query_index, query) in queries.iter().enumerate() {
        let PositionQuery::Exact(data) = query else {
            return Ok(None);
        };
        let signature = super::position_signature::signature(data.position.board());
        if signature.depth > index.signature_depth() {
            return Ok(None);
        }
        by_key.entry(signature.key).or_default().push(query_index);
    }
    let budget = index.len() / 2;
    let mut visits = Vec::new();
    for (key, key_queries) in by_key {
        let candidates = index.signature_candidates(key, cancellation)?;
        if visits
            .len()
            .saturating_add(candidates.len().saturating_mul(key_queries.len()))
            > budget
        {
            return Ok(None);
        }
        for entry in candidates {
            visits.extend(key_queries.iter().map(|query_index| (entry, *query_index)));
        }
    }
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    visits.par_sort_unstable();
    let mut grouped = SignatureVisits {
        entries: Vec::new(),
        starts: Vec::new(),
        queries: Vec::with_capacity(visits.len()),
    };
    for (entry, query_index) in visits {
        if grouped.entries.last() != Some(&entry) {
            grouped.entries.push(entry);
            grouped.starts.push(grouped.queries.len());
        }
        grouped.queries.push(query_index);
    }
    grouped.starts.push(grouped.queries.len());
    Ok(Some(grouped))
}

/// Runs `visit` in parallel on the games of `listed`, each with the queries it is a candidate for,
/// or on every game of the index without a candidate list. The first `Err` ends the scan: games
/// not started by then are not visited.
fn visit_games<E: Send + From<Error>>(
    index: &MmapSearchIndex,
    listed: Option<&SignatureVisits>,
    cancellation: &CancellationToken,
    #[cfg(test)] hooks: &ScanTestHooks,
    visit: impl Fn(&CancellationToken, SearchGameEntryRef<'_>, Option<&[usize]>) -> Result<(), E> + Sync,
) -> Result<(), E> {
    #[cfg(test)]
    let started = AtomicUsize::new(0);
    let visit =
        |token: &CancellationToken, entry: SearchGameEntryRef<'_>, candidates: Option<&[usize]>| {
            #[cfg(test)]
            let entry = SearchGameEntryRef {
                moves: hooks.moves_override.unwrap_or(entry.moves),
                ..entry
            };
            #[cfg(test)]
            if hooks.instrument {
                PROCESS_ENTRY_CALLS.fetch_add(1, Ordering::SeqCst);
            }
            if token.is_cancelled() {
                return Err(Error::Cancellation.into());
            }
            #[cfg(test)]
            if hooks.cancel_after == Some(started.fetch_add(1, Ordering::Relaxed) + 1) {
                cancellation.cancel();
            }
            visit(token, entry, candidates)
        };
    // Per-job child tokens avoid sharing a mutex on every metadata check and on every replayed
    // move: the replay must receive the child, never the shared token (measured on 11.4M games:
    // 45-60 s per position with the shared token, 1-2 s without).
    match listed {
        Some(visits) => index
            .par_entries_at(&visits.entries)
            .map_init(
                || cancellation.child_token(),
                |token, (slot, entry)| {
                    let entry = entry.ok_or_else(|| {
                        Error::InvalidInput(format!(
                            "search index has no entry {} listed under a signature",
                            visits.entries[slot]
                        ))
                    })?;
                    visit(token, entry, Some(visits.queries_of(slot)))
                },
            )
            .try_for_each(|result| result),
        None => index
            .par_iter()
            .map_init(
                || cancellation.child_token(),
                |token, entry| visit(token, entry, None),
            )
            .try_for_each(|result| result),
    }
}

/// Counts the move played from each matched position of `queries` (exact positions), replaying
/// only the games the index lists under their signatures when that is cheaper
/// (`signature_visits`), every game otherwise. The result is grouped by query
/// index; a query without a match has no entry. Both batch commands scan through here.
fn scan_position_stats<R: tauri::Runtime>(
    index: &MmapSearchIndex,
    queries: &[PositionQuery],
    filter_query: &GameQuery,
    progress: (&tauri::AppHandle<R>, &ProgressLease),
    cancellation: &CancellationToken,
    #[cfg(test)] hooks: &ScanTestHooks,
) -> Result<HashMap<usize, Vec<PositionStats>>, Error> {
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    let (app, lease) = progress;
    let listed = signature_visits(
        index,
        queries,
        cancellation,
        #[cfg(test)]
        hooks,
    )?;
    let matcher = ReplayQueries::new(queries);
    let openings: DashMap<(usize, String), PositionStats> = DashMap::new();
    let processed = AtomicUsize::new(0);
    let total = visit_count(index, listed.as_ref());
    let progress_error_diagnosed = AtomicBool::new(false);
    let every_query = (0..queries.len()).collect::<Vec<_>>();
    let visit = |token: &CancellationToken,
                 entry: SearchGameEntryRef<'_>,
                 queries_of_entry: Option<&[usize]>|
     -> Result<(), Error> {
        let count = processed.fetch_add(1, Ordering::Relaxed) + 1;
        report_position_search_progress(
            count,
            total,
            app,
            lease,
            "position statistics search",
            &progress_error_diagnosed,
            cancellation,
            #[cfg(test)]
            None,
        )?;
        if !matches_search_metadata(entry, filter_query, None, None, None) {
            return Ok(());
        }
        let candidates = queries_of_entry
            .unwrap_or(&every_query)
            .iter()
            .copied()
            .filter(|query_index| queries[*query_index].can_reach(entry.pawn_home))
            .collect::<Vec<_>>();
        if candidates.is_empty() {
            return Ok(());
        }
        for (i, continuation) in replay_position_matches(
            entry.id,
            entry.moves,
            entry.fen,
            &matcher,
            candidates,
            token,
            #[cfg(test)]
            hooks.instrument,
        )? {
            record_opening(&openings, (i, continuation), entry);
        }
        Ok(())
    };
    visit_games(
        index,
        listed.as_ref(),
        cancellation,
        #[cfg(test)]
        hooks,
        visit,
    )?;
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    let mut grouped: HashMap<usize, Vec<PositionStats>> = HashMap::new();
    for ((query_index, move_), mut stats) in openings {
        stats.move_ = move_;
        grouped.entry(query_index).or_default().push(stats);
    }
    Ok(grouped)
}

#[allow(clippy::too_many_arguments)]
fn search_positions_stats_blocking<R: tauri::Runtime>(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    search_cache: &Arc<SearchCache>,
    _permit: OwnedSemaphorePermit,
    lease: ProgressLease,
    app: tauri::AppHandle<R>,
    file: DatabaseHandle,
    fens: Vec<String>,
    filter: Option<PositionStatsFilter>,
    build: IndexBuild,
    cancellation: &CancellationToken,
) -> Result<Vec<PositionStatsForFen>, Error> {
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    let effective_filter = filter.filter(|item| !item.is_empty());
    let use_cache = effective_filter.is_none();
    let filter_query = effective_filter.map(GameQuery::from).unwrap_or_default();
    let (input_keys, unique) = exact_positions(&fens, cancellation)?;
    if fens.is_empty() {
        return Ok(Vec::new());
    }
    let target = resolve_search_target(authority, &file)?;
    #[cfg(test)]
    let hooks = ScanTestHooks::take();
    with_search_index(
        authority,
        repository,
        search_cache,
        &target,
        &file,
        cancellation,
        build,
        &lease_phase_reporter(&app, &lease, cancellation),
        |_db, identity, index, validate| {
            let mut results: HashMap<ExactPositionIdentity, Vec<PositionStats>> = HashMap::new();
            let mut misses = Vec::new();
            let mut queries = Vec::new();
            for (position, query) in unique {
                if use_cache {
                    let key = PositionStatsKey {
                        position: position.clone(),
                        identity: identity.clone(),
                    };
                    if let Some(stats) = search_cache.get_position_stats(&key) {
                        results.insert(position, stats);
                        continue;
                    }
                }
                misses.push(position);
                queries.push(query);
            }
            if !misses.is_empty() {
                let mut grouped = scan_position_stats(
                    index,
                    &queries,
                    &filter_query,
                    (&app, &lease),
                    cancellation,
                    #[cfg(test)]
                    &hooks,
                )?;
                validate()?;
                for (index, position) in misses.into_iter().enumerate() {
                    let stats = grouped.remove(&index).unwrap_or_default();
                    if use_cache {
                        search_cache.insert_position_stats(
                            PositionStatsKey {
                                position: position.clone(),
                                identity: identity.clone(),
                            },
                            stats.clone(),
                        );
                    }
                    if !stats.is_empty() {
                        results.insert(position, stats);
                    }
                }
            }
            validate()?;
            Ok(fens
                .into_iter()
                .zip(input_keys)
                .map(|(fen, key)| {
                    let openings = results.get(&key).cloned().unwrap_or_default();
                    PositionStatsForFen { fen, openings }
                })
                .collect())
        },
    )
}

/// The moves played from each position with their results, for consumers that need counts only
/// (the repertoire views). Answered from the stored counts that survive a restart
/// (`db::position_counts`) when the database and its sidecar are unchanged; otherwise only the
/// positions not stored are scanned, and then kept. Never reads or fills the full statistics
/// cache of `search_positions_stats`.
#[tauri::command]
#[specta::specta]
pub async fn search_positions_counts(
    file: DatabaseHandle,
    fens: Vec<String>,
    app: tauri::AppHandle,
    tab_id: String,
    ticket: Option<String>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<PositionCountsForFen>, Error> {
    dispatch_position_search(
        "search_positions_counts",
        tab_id,
        ticket,
        app,
        window,
        state,
        move |authority, repository, search_cache, permit, lease, app, token| {
            search_positions_counts_blocking(
                &authority,
                &repository,
                &search_cache,
                permit,
                lease,
                app,
                file,
                fens,
                token,
            )
        },
    )
    .await
}

fn counts_in_request_order(
    fens: Vec<String>,
    input_keys: Vec<ExactPositionIdentity>,
    answers: &HashMap<ExactPositionIdentity, Vec<MoveCounts>>,
) -> Vec<PositionCountsForFen> {
    fens.into_iter()
        .zip(input_keys)
        .map(|(fen, key)| PositionCountsForFen {
            fen,
            moves: answers.get(&key).cloned().unwrap_or_default(),
        })
        .collect()
}

fn move_counts(stats: Vec<PositionStats>) -> Vec<MoveCounts> {
    stats
        .into_iter()
        .map(|stats| MoveCounts {
            move_: stats.move_,
            white: stats.white,
            draw: stats.draw,
            black: stats.black,
        })
        .collect()
}

#[allow(clippy::too_many_arguments)]
fn search_positions_counts_blocking<R: tauri::Runtime>(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    search_cache: &Arc<SearchCache>,
    _permit: OwnedSemaphorePermit,
    lease: ProgressLease,
    app: tauri::AppHandle<R>,
    file: DatabaseHandle,
    fens: Vec<String>,
    cancellation: &CancellationToken,
) -> Result<Vec<PositionCountsForFen>, Error> {
    #[cfg(test)]
    COUNTS_SCANNED.set(None);
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    let (input_keys, unique) = exact_positions(&fens, cancellation)?;
    if fens.is_empty() {
        return Ok(Vec::new());
    }
    let target = resolve_search_target(authority, &file)?;
    let store = &search_cache.position_counts;
    let positions = unique.keys().collect::<Vec<_>>();

    // Every position stored for the unchanged database and sidecar: no index is mapped.
    if let Some((identity, snapshot)) =
        probe_stored_counts_identity(authority, repository, search_cache, &file, cancellation)?
    {
        let found = store.get(&identity, &positions);
        if found.iter().all(Option::is_some) && search_cache.invalidation_snapshot() == snapshot {
            if cancellation.is_cancelled() {
                return Err(Error::Cancellation);
            }
            let answers = positions
                .iter()
                .map(|position| (*position).clone())
                .zip(found.into_iter().flatten())
                .collect::<HashMap<_, _>>();
            return Ok(counts_in_request_order(fens, input_keys, &answers));
        }
    }

    #[cfg(test)]
    let hooks = ScanTestHooks::take();
    let (reply, scanned) = with_search_index(
        authority,
        repository,
        search_cache,
        &target,
        &file,
        cancellation,
        IndexBuild::Allowed,
        &lease_phase_reporter(&app, &lease, cancellation),
        |_db, identity, index, validate| {
            let found = store.get(&identity, &positions);
            let mut answers = HashMap::new();
            let mut misses = Vec::new();
            let mut queries = Vec::new();
            for (position, stored) in positions.iter().zip(found) {
                match stored {
                    Some(moves) => {
                        answers.insert((*position).clone(), moves);
                    }
                    None => {
                        misses.push((*position).clone());
                        queries.push(unique[*position].clone());
                    }
                }
            }
            let mut scanned = Vec::with_capacity(misses.len());
            if !misses.is_empty() {
                #[cfg(test)]
                COUNTS_SCANNED.set(Some(misses.len()));
                let mut grouped = scan_position_stats(
                    index,
                    &queries,
                    &GameQuery::default(),
                    (&app, &lease),
                    cancellation,
                    #[cfg(test)]
                    &hooks,
                )?;
                validate()?;
                for (query_index, position) in misses.into_iter().enumerate() {
                    let moves = move_counts(grouped.remove(&query_index).unwrap_or_default());
                    answers.insert(position.clone(), moves.clone());
                    scanned.push((position, moves));
                }
            }
            validate()?;
            let reply = counts_in_request_order(fens, input_keys, &answers);
            Ok((reply, (identity, scanned)))
        },
    )?;
    // Kept only after the whole search, its revision check and its validation succeeded.
    let (identity, scanned) = scanned;
    let keep = unique.into_keys().collect::<HashSet<_>>();
    store.insert(&identity, scanned, &keep);
    Ok(reply)
}

#[tauri::command]
#[specta::specta]
pub async fn search_position(
    file: DatabaseHandle,
    query: PositionSearchQuery,
    app: tauri::AppHandle,
    tab_id: String,
    ticket: Option<String>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<(Vec<PositionStats>, Vec<NormalizedGame>), Error> {
    let build = index_build_for(query.read_only);
    dispatch_position_search(
        "search_position",
        tab_id,
        ticket,
        app,
        window,
        state,
        move |authority, repository, search_cache, permit, lease, app, token| {
            search_position_blocking(
                &authority,
                &repository,
                &search_cache,
                permit,
                lease,
                app,
                file,
                query.into(),
                build,
                token,
                #[cfg(test)]
                None,
            )
        },
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn dispatch_position_search<T, F>(
    command: &'static str,
    tab_id: String,
    ticket: Option<String>,
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    worker: F,
) -> Result<T, Error>
where
    T: Send + 'static,
    F: FnOnce(
            crate::infra::path_authority::SharedPathAuthority,
            Arc<DatabaseRepository>,
            Arc<SearchCache>,
            OwnedSemaphorePermit,
            ProgressLease,
            tauri::AppHandle,
            &CancellationToken,
        ) -> Result<T, Error>
        + Send
        + 'static,
{
    crate::wait_for_read_migration(
        &state,
        crate::infra::path_authority::FolderSwitchKind::Database,
        ticket.as_deref(),
        window.label(),
    )
    .await?;
    let operation = crate::native_read_operation(ticket, &window, &state, command)?;
    let cancellation = operation.token();
    let progress = JobProgress::new(app.clone(), tab_id)?;
    let resources = SearchResources::of(&state);
    crate::infra::operations::run_native_operation(
        operation,
        command,
        offload_position_search(resources, progress, app, cancellation, worker),
    )
    .await
}

/// What a position search needs from the application state, owned so it can move into its
/// operation.
struct SearchResources {
    authority: crate::infra::path_authority::SharedPathAuthority,
    repository: Arc<DatabaseRepository>,
    search_cache: Arc<SearchCache>,
    new_request: Arc<tokio::sync::Semaphore>,
}

impl SearchResources {
    fn of(state: &AppState) -> Self {
        Self {
            authority: state.pgn_path_authority.clone(),
            repository: Arc::clone(&state.database_repository),
            search_cache: Arc::clone(&state.search_cache),
            new_request: state.new_request.clone(),
        }
    }
}

/// What every position search does once it runs inside an operation: wait for a search permit,
/// run the blocking worker under the operation's cancellation, and give the progress job its
/// terminal state.
async fn offload_position_search<R, T, F>(
    resources: SearchResources,
    progress: JobProgress<R>,
    app: tauri::AppHandle<R>,
    cancellation: CancellationToken,
    worker: F,
) -> Result<T, Error>
where
    R: tauri::Runtime,
    T: Send + 'static,
    F: FnOnce(
            crate::infra::path_authority::SharedPathAuthority,
            Arc<DatabaseRepository>,
            Arc<SearchCache>,
            OwnedSemaphorePermit,
            ProgressLease,
            tauri::AppHandle<R>,
            &CancellationToken,
        ) -> Result<T, Error>
        + Send
        + 'static,
{
    let lease = progress.lease();
    let permit = acquire_search_request(resources.new_request, &cancellation).await?;
    DATABASE_SCAN_BLOCKING_GATEWAY
        .spawn_cancellable(cancellation, move |token| {
            let result = worker(
                resources.authority,
                resources.repository,
                resources.search_cache,
                permit,
                lease,
                app,
                token,
            );
            progress.complete(match &result {
                Ok(_) => ProgressState::Succeeded,
                Err(Error::Cancellation) => ProgressState::Cancelled,
                Err(_) => ProgressState::Failed,
            });
            result
        })
        .await
}

/// The moves played from one position, for a native workflow that already runs inside its own
/// operation (a Coach turn). It is the explorer's stats-only search: the same permit, the same
/// position-statistics cache, no sample games. `progress_id` names the progress job, which no
/// view has to listen to. Callers: the board's reference database (`IndexBuild::Allowed`, no
/// filter) and the personal Coach's `position_stats` look-up (`IndexBuild::Refused`, optionally
/// one player's games, step 18).
// The operation's app, progress id, file, position, filter, build mode and token are each a
// caller's choice, and the two callers choose them differently.
#[allow(clippy::too_many_arguments)]
pub async fn position_stats_for_operation<R: tauri::Runtime>(
    state: &AppState,
    app: tauri::AppHandle<R>,
    progress_id: String,
    file: DatabaseHandle,
    fen: String,
    filter: Option<PositionStatsFilter>,
    build: IndexBuild,
    cancellation: &CancellationToken,
) -> Result<Vec<PositionStats>, Error> {
    state
        .folder_switch
        .wait_for_migration(
            crate::infra::path_authority::FolderSwitchKind::Database,
            Some(cancellation),
        )
        .await?;
    let progress = JobProgress::new(app.clone(), progress_id)?;
    let found = offload_position_search(
        SearchResources::of(state),
        progress,
        app,
        cancellation.clone(),
        move |authority, repository, search_cache, permit, lease, app, token| {
            search_positions_stats_blocking(
                &authority,
                &repository,
                &search_cache,
                permit,
                lease,
                app,
                file,
                vec![fen],
                filter,
                build,
                token,
            )
        },
    )
    .await?;
    found
        .into_iter()
        .next()
        .map(|position| position.openings)
        .ok_or_else(|| Error::Conflict("missing position statistics".into()))
}

async fn acquire_search_request(
    new_request: Arc<tokio::sync::Semaphore>,
    cancellation: &CancellationToken,
) -> Result<OwnedSemaphorePermit, Error> {
    tokio::select! {
        biased;
        _ = cancellation.cancelled() => Err(Error::Cancellation),
        permit = new_request.acquire_owned() => {
            permit.map_err(|_| Error::Conflict("position search permit unavailable".into()))
        }
    }
}

const POSITION_SEARCH_PROGRESS_INTERVAL: usize = 50_000;

/// Shared command admission, before the collision lock or database connection.
fn resolve_search_target(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    database_handle: &DatabaseHandle,
) -> Result<DatabaseFileTarget, Error> {
    super::resolve_database(authority, database_handle, PathOperation::DatabaseRead)
}

// The search's resources, its target and its build mode are each needed separately here.
#[allow(clippy::too_many_arguments)]
fn with_search_index<T>(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    search_cache: &Arc<SearchCache>,
    target: &DatabaseFileTarget,
    database_handle: &DatabaseHandle,
    cancellation: &CancellationToken,
    build: IndexBuild,
    // The search's phase report: the index build it waits for, then `None` before its scan.
    report_phase: &dyn Fn(Option<WorkPhase>) -> Result<(), Error>,
    search: impl FnOnce(
        &mut SqliteConnection,
        SearchIndexIdentity,
        &MmapSearchIndex,
        &dyn Fn() -> Result<(), Error>,
    ) -> Result<T, Error>,
) -> Result<T, Error> {
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    let mut connection = get_db_or_create(
        repository,
        target,
        Some(cancellation),
        authority,
        database_handle,
    )?;
    let building = std::cell::Cell::new(false);
    let (identity, index) = load_search_index_with_build(
        authority,
        repository,
        search_cache,
        database_handle,
        cancellation,
        build,
        &|| {
            building.set(true);
            report_phase(Some(WorkPhase::SearchIndex))
        },
    )?;
    if building.get() {
        report_phase(None)?;
    }
    connection.transaction::<_, Error, _>(|db| {
        if super::repository::read_data_revision(db)? != index.source().revision {
            return Err(Error::StaleGame);
        }
        let generation =
            super::linked_collections::linked_metadata(db)?.map(|(generation, _)| generation);
        let validate = || {
            if cancellation.is_cancelled() {
                return Err(Error::Cancellation);
            }
            if let Some(service) = authority.collections()? {
                service.validate_result(authority, database_handle, &generation)?;
            }
            Ok(())
        };
        let result = search(db, identity, &index, &validate)?;
        validate()?;
        Ok(result)
    })
}

/// The preference order of an explorer's sample games: the greatest keys are the samples, and the
/// list shows them greatest first. One search builds keys of one variant only.
#[derive(Debug, PartialEq, Eq, PartialOrd, Ord)]
enum SampleKey {
    /// The stronger player's rating, then the other's (unrated 0), then the newer id.
    Elo(i16, i16, i32),
    /// The date with unknown parts below known ones, undated last, then the newer id.
    Date(Option<String>, i32),
}

impl SampleKey {
    fn new(order: SampleOrder, entry: SearchGameEntryRef<'_>) -> Self {
        match order {
            SampleOrder::Elo => Self::Elo(
                entry.white_elo.max(entry.black_elo),
                entry.white_elo.min(entry.black_elo),
                entry.id,
            ),
            SampleOrder::Date => Self::Date(
                super::pgn_date::known(entry.date)
                    .map(|date| date_order_components(&date).collect()),
                entry.id,
            ),
        }
    }

    fn game_id(&self) -> i32 {
        match self {
            Self::Elo(_, _, id) | Self::Date(_, id) => *id,
        }
    }
}

// Individual Arc handles the closure must own: BlockingGateway::spawn is
// `'static` and AppState is not Clone. A bundle type was rejected (plan
// decision D-B).
/// The position search under an index policy: `IndexBuild::Refused` answers only from an index
/// that exists and is refused with `NotIndexed` otherwise.
#[allow(clippy::too_many_arguments)]
pub(super) fn search_position_blocking<R: tauri::Runtime>(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    search_cache: &Arc<SearchCache>,
    permit: OwnedSemaphorePermit,
    lease: ProgressLease,
    app: tauri::AppHandle<R>,
    file: DatabaseHandle,
    query: GameQuery,
    build: IndexBuild,
    cancellation: &CancellationToken,
    #[cfg(test)] progress_update: Option<&ProgressUpdateHook<'_>>,
) -> Result<(Vec<PositionStats>, Vec<NormalizedGame>), Error> {
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    #[cfg(test)]
    let hooks = ScanTestHooks::take();
    // Omitted and explicit false are the same query and must share a cache key.
    let mut query = query;
    if query.include_unknown_results == Some(false) {
        query.include_unknown_results = None;
    }
    if query.sample_order == Some(super::SampleOrder::Elo) {
        query.sample_order = None;
    }
    // Refused before the collision lock, the index or a connection is touched.
    canonical_time_class_filter(&mut query.time_classes)?;
    if let Some(time_controls) = &mut query.site_time_controls {
        time_controls.normalize()?;
    }
    let database_handle = file;
    let target = resolve_search_target(authority, &database_handle)?;
    let collision_lease = search_cache.collision_lock(query.clone(), &target);
    let _guard = collision_lease.lock_cancellable(cancellation)?;

    let start = Instant::now();
    info!("start loading games");

    with_search_index(
        authority,
        repository,
        search_cache,
        &target,
        &database_handle,
        cancellation,
        build,
        &lease_phase_reporter(&app, &lease, cancellation),
        |db, identity, mmap_index, validate| {
            let cache_key = SearchResultKey::new(query.clone(), identity);
            if let Some(result) = search_cache.get_result(&cache_key) {
                validate()?;
                return Ok(result);
            }

            let game_count = mmap_index.len();

            info!(
                "Ready to search {} games: {:?}",
                game_count,
                start.elapsed()
            );

            let openings: DashMap<String, PositionStats> = DashMap::new();
            let sample_order = query.sample_order.unwrap_or(SampleOrder::Elo);
            let top_games: Mutex<BinaryHeap<Reverse<SampleKey>>> =
                Mutex::new(BinaryHeap::with_capacity(MAX_SAMPLES + 1));

            let processed = AtomicUsize::new(0);
            let progress_error_diagnosed = AtomicBool::new(false);

            let parsed_position_query: Option<PositionQuery> = if let Some(pq) = &query.position {
                Some(convert_position_query(pq.clone())?)
            } else {
                None
            };

            let wanted_result = parse_wanted_result(query.wanted_result.as_deref())?;

            let time_class_mask = query
                .time_classes
                .as_deref()
                .map(crate::db::time_class::time_class_mask);

            let time_control_game_ids: Option<HashSet<i32>> = match &query.site_time_controls {
                Some(time_controls) => Some(super::sqlite_cancellation::with_sqlite_cancellation(
                    cancellation,
                    || load_time_control_game_ids(db, &query, time_controls),
                )?),
                None => None,
            };

            info!("start search on {}", lease.id);

            // Without a position every game is visited, as for a query the lists do not cover.
            let listed = match &parsed_position_query {
                Some(position_query) => signature_visits(
                    mmap_index,
                    std::slice::from_ref(position_query),
                    cancellation,
                    #[cfg(test)]
                    &hooks,
                )?,
                None => None,
            };
            let total = visit_count(mmap_index, listed.as_ref());

            // The candidate list adds nothing here: there is one query, and it is checked below.
            let process_entry = |entry_cancellation: &CancellationToken,
                                 entry: SearchGameEntryRef<'_>,
                                 _: Option<&[usize]>|
             -> Result<(), Error> {
                let index = processed.fetch_add(1, Ordering::Relaxed) + 1;
                report_position_search_progress(
                    index,
                    total,
                    &app,
                    &lease,
                    "position search",
                    &progress_error_diagnosed,
                    cancellation,
                    #[cfg(test)]
                    progress_update,
                )?;

                if !matches_search_metadata(
                    entry,
                    &query,
                    wanted_result,
                    time_class_mask,
                    time_control_game_ids.as_ref(),
                ) {
                    return Ok(());
                }

                // Open-time validation covers every stream. Only metadata candidates
                // reach replay, which retains its own validation and error context.
                if let Some(position_query) = &parsed_position_query {
                    if position_query.can_reach(entry.pawn_home) {
                        if let Some(m) = get_move_after_match(
                            entry.id,
                            entry.moves,
                            &entry.fen,
                            position_query,
                            entry_cancellation,
                        )? {
                            let key = SampleKey::new(sample_order, entry);
                            let mut heap = top_games.lock().map_err(|_| {
                                Error::InvalidInput("Sample heap lock poisoned".into())
                            })?;
                            if heap.len() < MAX_SAMPLES {
                                heap.push(Reverse(key));
                            } else if heap.peek().is_some_and(|Reverse(least)| key > *least) {
                                heap.pop();
                                heap.push(Reverse(key));
                            }
                            drop(heap);

                            record_opening(&openings, m, entry);
                        }
                    }
                }
                Ok(())
            };

            // Progress lease revocation cancels the original operation token, which cancels the
            // per-job child tokens.
            visit_games(
                mmap_index,
                listed.as_ref(),
                cancellation,
                #[cfg(test)]
                &hooks,
                process_entry,
            )?;

            let openings = collect_openings(openings);
            // Ascending `Reverse` keys: the preferred sample first.
            let ids: Vec<i32> = top_games
                .into_inner()
                .map_err(|_| Error::InvalidInput("Sample heap lock poisoned".into()))?
                .into_sorted_vec()
                .into_iter()
                .map(|Reverse(key)| key.game_id())
                .collect();

            info!("finished search in {:?}", start.elapsed());

            let (white_players, black_players) = diesel::alias!(players as white, players as black);
            let mut games: Vec<(Game, Player, Player, Event, Site)> =
                super::sqlite_cancellation::with_sqlite_cancellation(cancellation, || {
                    games::table
                        .inner_join(
                            white_players.on(games::white_id.eq(white_players.field(players::id))),
                        )
                        .inner_join(
                            black_players.on(games::black_id.eq(black_players.field(players::id))),
                        )
                        .inner_join(events::table.on(games::event_id.eq(events::id)))
                        .inner_join(sites::table.on(games::site_id.eq(sites::id)))
                        .filter(games::id.eq_any(&ids))
                        .load(db)
                })?;
            // The rows come back in any order; the list shows the order the samples were picked by.
            let places: HashMap<i32, usize> =
                ids.iter().enumerate().map(|(at, id)| (*id, at)).collect();
            games.sort_by_key(|(game, ..)| places.get(&game.id).copied());
            if cancellation.is_cancelled() {
                return Err(Error::Cancellation);
            }
            let mut normalized_games = load_and_normalize_games(db, games, cancellation)?;
            super::linked_collections::qualify_games(
                db,
                &database_handle,
                authority,
                &mut normalized_games,
            )?;
            validate()?;
            if cancellation.is_cancelled() {
                return Err(Error::Cancellation);
            }
            search_cache.insert_result(cache_key, (openings.clone(), normalized_games.clone()));

            drop(permit);

            Ok((openings, normalized_games))
        },
    )
}

/// Why a presence scan ended before its last game.
enum PresenceStop {
    /// The position is present; no further game can change that.
    Found,
    Failed(Error),
}

impl From<Error> for PresenceStop {
    fn from(error: Error) -> Self {
        Self::Failed(error)
    }
}

/// Whether a game of the index reaches `query`, `excluded_game`'s first stored copy not counted.
/// Visits the games listed under the position's signature, or every game when the lists do not
/// cover it, and ends at the first game that proves the presence.
fn position_occurs(
    index: &MmapSearchIndex,
    query: &PositionQuery,
    excluded_game: Option<&ExcludedGame>,
    cancellation: &CancellationToken,
    #[cfg(test)] hooks: &ScanTestHooks,
) -> Result<bool, Error> {
    let listed = signature_visits(
        index,
        std::slice::from_ref(query),
        cancellation,
        #[cfg(test)]
        hooks,
    )?;
    let copy_found = AtomicBool::new(false);
    let scan = visit_games(
        index,
        listed.as_ref(),
        cancellation,
        #[cfg(test)]
        hooks,
        |token, entry, _| {
            if !query.can_reach(entry.pawn_home)
                || get_move_after_match(entry.id, entry.moves, &entry.fen, query, token)?.is_none()
            {
                return Ok(());
            }
            let is_copy = match excluded_game {
                Some(excluded) => entry_matches_excluded_game(entry, excluded, token)?,
                None => false,
            };
            if is_copy && !copy_found.swap(true, Ordering::Relaxed) {
                return Ok(());
            }
            Err(PresenceStop::Found)
        },
    );
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    match scan {
        Ok(()) => Ok(false),
        Err(PresenceStop::Found) => Ok(true),
        Err(PresenceStop::Failed(error)) => Err(error),
    }
}

#[cfg(all(test, unix))]
pub fn is_position_in_db(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    search_cache: &Arc<SearchCache>,
    file: &DatabaseHandle,
    query: &GameQuery,
) -> Result<bool, Error> {
    is_position_in_db_cancellable(
        authority,
        repository,
        search_cache,
        file,
        query,
        None,
        &CancellationToken::new(),
    )
}

pub(crate) fn is_position_in_db_cancellable(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    search_cache: &Arc<SearchCache>,
    file: &DatabaseHandle,
    query: &GameQuery,
    excluded_game: Option<&ExcludedGame>,
    cancellation: &CancellationToken,
) -> Result<bool, Error> {
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    let database_handle = file;
    let target = super::resolve_database(authority, database_handle, PathOperation::DatabaseRead)?;
    let collision_lease = search_cache.collision_lock(query.clone(), &target);
    let _guard = collision_lease.lock_cancellable(cancellation)?;

    let parsed_position_query: Option<PositionQuery> = if let Some(pq) = &query.position {
        Some(convert_position_query(pq.clone())?)
    } else {
        None
    };

    let start = Instant::now();
    info!("start loading games for is_position_in_db");

    let (_identity, mmap_index) = load_search_index_cancellable(
        authority,
        repository,
        search_cache,
        database_handle,
        cancellation,
    )?;
    let service = authority.collections()?;
    let admitted = service
        .as_ref()
        .map(|service| service.query_generation(authority, file))
        .transpose()?
        .flatten();
    if admitted
        .as_ref()
        .is_some_and(|(_, revision)| *revision != mmap_index.source().revision)
    {
        return Err(Error::StaleGame);
    }
    // Presence scans the index itself and never reads the explorer's cached statistics: those can be
    // empty because of an outcome or another filter, which does not prove absence.
    let exists = match &parsed_position_query {
        Some(position_query) => position_occurs(
            &mmap_index,
            position_query,
            excluded_game,
            cancellation,
            #[cfg(test)]
            &ScanTestHooks::take(),
        )?,
        None => false,
    };

    info!("finished search in {:?}", start.elapsed());

    if let Some(service) = service {
        service.validate_result(authority, file, &admitted.map(|(generation, _)| generation))?;
    }
    Ok(exists)
}

#[cfg(test)]
fn mount_progress_test_events(app: &impl tauri::Manager<tauri::test::MockRuntime>) {
    tauri_specta::Builder::<tauri::test::MockRuntime>::new()
        .events(tauri_specta::collect_events!(
            crate::progress::ProgressEvent
        ))
        .mount_events(app);
}

#[cfg(test)]
mod descriptor_identity_tests {
    use super::*;
    use crate::db::SearchIndexChunk;
    use crate::infra::path_authority::opened_file_identity;

    pub(super) fn preferred_sidecar_test_case(
        file_stem: &str,
        operations: Vec<PathOperation>,
        archive: SearchIndexChunk,
    ) -> (
        tempfile::TempDir,
        tauri::AppHandle<tauri::test::MockRuntime>,
        DatabaseHandle,
        std::path::PathBuf,
        DatabaseFileTarget,
        IndexSource,
    ) {
        let (dir, app, handle, database) =
            super::super::schema_database_case(file_stem, operations);
        let state = app.state::<AppState>();
        let target = super::super::resolve_database(
            &state.pgn_path_authority,
            &handle,
            PathOperation::DatabaseRead,
        )
        .unwrap();
        let database_identity = state
            .database_repository
            .database_identity_expected(&target, target.identity(), None)
            .unwrap();
        let source = IndexSource::from_database_identity(&database_identity).unwrap();
        archive
            .write_to_with_source(get_index_path(&database), source.clone())
            .unwrap()
            .expect_durable();
        (dir, app, handle, database, target, source)
    }

    fn descriptor_fixture() -> (
        tempfile::TempDir,
        tauri::AppHandle<tauri::test::MockRuntime>,
        DatabaseHandle,
        DatabaseFileTarget,
        IndexSource,
    ) {
        let (dir, app, handle, _database, target, source) = preferred_sidecar_test_case(
            "descriptor",
            vec![PathOperation::DatabaseRead, PathOperation::DatabaseMutate],
            SearchIndexChunk::default(),
        );
        (dir, app, handle, target, source)
    }

    #[test]
    fn generation_object_agreement_accepts_equal_authority_bound_objects() {
        let (_dir, app, handle, target, _source) = descriptor_fixture();
        let state = app.state::<AppState>();
        let resolved = super::super::resolve_database(
            &state.pgn_path_authority,
            &handle,
            PathOperation::DatabaseRead,
        )
        .unwrap();
        assert_eq!(resolved.identity(), target.identity());
        for failure_message in [
            "database changed while waiting for search generation",
            "database changed before search generation",
        ] {
            assert!(
                require_generation_object(&resolved, target.identity(), failure_message).is_ok()
            );
        }
    }

    fn assert_generation_object_rejected(expected_message: &'static str) {
        let (_dir, _app, _handle, target, _source) = descriptor_fixture();
        let (_other_dir, _other_app, _other_handle, other_target, _other_source) =
            descriptor_fixture();
        assert_ne!(other_target.identity(), target.identity());

        let result = require_generation_object(&other_target, target.identity(), expected_message);
        assert!(matches!(result, Err(Error::Conflict(message))
            if message == expected_message));
    }

    #[test]
    fn generation_object_agreement_rejects_different_object_after_wait() {
        assert_generation_object_rejected("database changed while waiting for search generation");
    }

    #[test]
    fn generation_object_agreement_rejects_different_object_before_generation() {
        assert_generation_object_rejected("database changed before search generation");
    }

    #[test]
    fn descriptor_identity_and_mapping_retain_the_opened_preferred_object_after_replacement() {
        let (_dir, _app, _handle, target, source) = descriptor_fixture();
        let preferred = get_index_path(target.path());
        let original = std::fs::File::open(&preferred).unwrap();
        let original_object = opened_file_identity(&original).unwrap();
        let original_metadata = original.metadata().unwrap();
        let replacement = preferred.with_file_name("replacement.ecsi");
        let mut replacement_source = source.clone();
        replacement_source.revision += 1;
        SearchIndexChunk::default()
            .write_to_with_source(&replacement, replacement_source.clone())
            .unwrap()
            .expect_durable();
        std::fs::File::options()
            .write(true)
            .open(&replacement)
            .unwrap()
            .set_times(std::fs::FileTimes::new().set_modified(
                std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1),
            ))
            .unwrap();
        assert_ne!(
            original_metadata.modified().unwrap(),
            std::fs::metadata(&replacement).unwrap().modified().unwrap()
        );
        let replacement_object =
            opened_file_identity(&std::fs::File::open(&replacement).unwrap()).unwrap();
        assert_ne!(original_object, replacement_object);
        let preferred_for_hook = preferred.clone();
        AFTER_SIDECAR_OPEN_HOOK.with(|slot| {
            *slot.borrow_mut() = Some(Box::new(move || {
                std::fs::rename(&replacement, &preferred_for_hook).unwrap();
            }));
        });
        let (identity, index) =
            open_valid_preferred(&target, &source, &CancellationToken::new(), None)
                .unwrap()
                .unwrap();
        assert_eq!(
            identity.sidecar_object, original_object,
            "identity must stamp the opened descriptor A"
        );
        assert_ne!(
            identity.sidecar_object, replacement_object,
            "identity must not stamp replacement B"
        );
        assert_eq!(identity.length, original_metadata.len());
        assert_eq!(
            identity.modified_nanos,
            original_metadata
                .modified()
                .unwrap()
                .duration_since(std::time::SystemTime::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        assert_eq!(
            identity.parent_object,
            crate::search_cache::search_parent_identity(&target).unwrap()
        );
        assert_eq!(index.source(), &source, "mapping must retain A's bytes");
        assert_eq!(
            MmapSearchIndex::open(&preferred).unwrap().source(),
            &replacement_source
        );
    }

    #[test]
    fn descriptor_stamp_failure_propagates_from_open() {
        let (_dir, _app, _handle, target, source) = descriptor_fixture();
        crate::search_cache::FAIL_NEXT_SIDECAR_STAMP.with(|fail| fail.set(true));
        let opened = open_valid_preferred(&target, &source, &CancellationToken::new(), None);
        assert!(
            matches!(opened, Err(Error::Io(ref error)) if error.to_string() == "injected sidecar descriptor stamp failure"),
            "descriptor stamp failure must propagate from open_valid_preferred: {opened:?}"
        );
        assert!(
            open_valid_preferred(&target, &source, &CancellationToken::new(), None)
                .unwrap()
                .is_some(),
            "fault injection must fail only once"
        );
    }

    #[test]
    fn descriptor_stamp_failure_propagates_from_loader_without_cache_publication() {
        let (_dir, app, handle, _target, _source) = descriptor_fixture();
        crate::search_cache::FAIL_NEXT_SIDECAR_STAMP.with(|fail| fail.set(true));
        let state = app.state::<AppState>();
        let loaded = load_search_index_cancellable(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            &handle,
            &CancellationToken::new(),
        );
        assert!(
            matches!(loaded, Err(Error::Io(ref error)) if error.to_string() == "injected sidecar descriptor stamp failure"),
            "descriptor stamp failure must propagate from the loader: {loaded:?}"
        );
        assert_eq!(
            state.search_cache.cached_index_count(),
            0,
            "failed descriptor stamp must not publish an index"
        );
        assert!(
            state
                .search_cache
                .results
                .lock()
                .unwrap()
                .entries
                .values
                .is_empty(),
            "failed descriptor stamp must not publish results"
        );
    }
}

#[cfg(test)]
mod progress_error_tests {
    use super::*;
    use crate::db::{SearchGameEntry, SearchIndexChunk};
    use crate::error::LogCaptureScope;
    use crate::progress::ProgressStore;

    fn checkpoint_fixture(
        count: usize,
    ) -> (
        tempfile::TempDir,
        tauri::AppHandle<tauri::test::MockRuntime>,
        DatabaseHandle,
    ) {
        // Only the first entry matches the player filter. The rest cheaply exercise
        // real Rayon checkpoints without inserting thousands of database rows.
        let entries = (0..count)
            .map(|index| SearchGameEntry {
                id: i32::try_from(index + 1).unwrap(),
                white_id: i32::from(index == 0),
                black_id: 0,
                date: None,
                result: GameResult::Draw,
                pawn_home: 0,
                white_material: 0,
                black_material: 0,
                white_elo: 0,
                black_elo: 0,
                fen: None,
                moves: vec![],
                time_classes: crate::db::time_class::NO_CLUE_TIME_CLASSES,
            })
            .collect();
        let (dir, app, handle, database, target, _source) =
            super::descriptor_identity_tests::preferred_sidecar_test_case(
                "progress-checkpoint",
                vec![PathOperation::DatabaseRead, PathOperation::DatabaseMutate],
                SearchIndexChunk::default(),
            );
        // Pool initialization enables WAL and changes database freshness. Archive
        // provenance only after that initialization so the core serves this index.
        let state = app.state::<AppState>();
        drop(
            get_db_or_create(
                &state.database_repository,
                &target,
                None,
                &state.pgn_path_authority,
                &handle,
            )
            .unwrap(),
        );
        let identity = state
            .database_repository
            .database_identity_expected(&target, target.identity(), None)
            .unwrap();
        SearchIndexChunk { entries }
            .write_to_with_source(
                get_index_path(&database),
                IndexSource::from_database_identity(&identity).unwrap(),
            )
            .unwrap()
            .expect_durable();
        mount_progress_test_events(&app);
        (dir, app, handle)
    }

    fn run_checkpoint_search(
        app: &tauri::AppHandle<tauri::test::MockRuntime>,
        handle: DatabaseHandle,
        lease: ProgressLease,
        cancellation: &CancellationToken,
        progress_update: &ProgressUpdateHook<'_>,
    ) -> Result<(Vec<PositionStats>, Vec<NormalizedGame>), Error> {
        let state = app.state::<AppState>();
        let mut query = GameQuery::new().position(PositionQueryJs {
            fen: Fen::from_position(Chess::default(), EnPassantMode::Legal).to_string(),
            type_: "exact".into(),
        });
        query.player1 = Some(1);
        search_position_blocking(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            state.new_request.clone().try_acquire_owned().unwrap(),
            lease,
            app.clone(),
            handle,
            query,
            IndexBuild::Allowed,
            cancellation,
            Some(progress_update),
        )
    }

    #[test]
    fn production_checkpoint_revoked_lease_cancels_without_publishing_results() {
        let pool = rayon::ThreadPoolBuilder::new()
            .num_threads(1)
            .build()
            .unwrap();
        pool.install(|| {
            for clear in [false, true] {
                let capture = LogCaptureScope::start();
                let (_dir, app, handle) = checkpoint_fixture(100_000);
                let state = app.state::<AppState>();
                let progress = JobProgress::new(app.clone(), "revoked-search".into()).unwrap();
                let lease = progress.lease();
                let newer = Mutex::new(None);
                let checkpoints = AtomicUsize::new(0);
                let revoke = |old: &ProgressLease, _percent: f32| {
                    if checkpoints.fetch_add(1, Ordering::SeqCst) == 0 {
                        if clear {
                            state.progress_state.clear(&old.id).unwrap();
                        }
                        let replacement = state.progress_state.start(old.id.clone()).unwrap();
                        state
                            .progress_state
                            .transition(&replacement, 17.0, ProgressState::Running)
                            .unwrap();
                        *newer.lock().unwrap() = state.progress_state.get(&old.id).unwrap();
                    }
                    // Let the actual typed production update reject the stale lease.
                    None
                };
                let cancellation = CancellationToken::new();
                let result =
                    run_checkpoint_search(&app, handle, lease.clone(), &cancellation, &revoke);
                assert!(
                    matches!(result, Err(Error::Cancellation)),
                    "revoked search must return Cancellation, got error {:?}",
                    result.as_ref().err()
                );
                assert!(
                    cancellation.is_cancelled(),
                    "Rayon sibling token must be cancelled"
                );
                assert!((1..=2).contains(&checkpoints.load(Ordering::SeqCst)));
                assert!(state
                    .search_cache
                    .results
                    .lock()
                    .unwrap()
                    .entries
                    .values
                    .is_empty());
                assert!(capture
                    .records()
                    .iter()
                    .all(|record| record.level != log::Level::Error));
                progress.complete(ProgressState::Cancelled);
                drop(progress);
                let current = state.progress_state.get(&lease.id).unwrap();
                assert_eq!(current, *newer.lock().unwrap());
                assert!(current.unwrap().generation > lease.generation);
            }
        });
    }

    #[test]
    fn production_checkpoint_delivery_failures_diagnose_once_and_publish_results() {
        let pool = rayon::ThreadPoolBuilder::new()
            .num_threads(1)
            .build()
            .unwrap();
        pool.install(|| {
            for store_failure in [false, true] {
                let capture = LogCaptureScope::start();
                let (_dir, app, handle) = checkpoint_fixture(100_000);
                let state = app.state::<AppState>();
                let progress = JobProgress::new(app.clone(), "best-effort-search".into()).unwrap();
                let lease = progress.lease();
                let checkpoints = AtomicUsize::new(0);
                let checkpoint_percentages = Mutex::new(Vec::new());
                let fail = |lease: &ProgressLease, percent: f32| {
                    checkpoints.fetch_add(1, Ordering::SeqCst);
                    checkpoint_percentages.lock().unwrap().push(percent);
                    Some(if store_failure {
                        Err(Error::Conflict("injected progress store failure".into()))
                    } else {
                        // An emitter fails after the store has accepted the transition.
                        state
                            .progress_state
                            .transition(lease, percent, ProgressState::Running)
                            .unwrap();
                        Err(Error::Tauri(Box::new(tauri::Error::Io(
                            std::io::Error::other("injected native emitter failure"),
                        ))))
                    })
                };
                let cancellation = CancellationToken::new();
                let (stats, games) =
                    run_checkpoint_search(&app, handle, lease.clone(), &cancellation, &fail)
                        .unwrap();
                assert!(!cancellation.is_cancelled());
                assert_eq!(
                    checkpoints.load(Ordering::SeqCst),
                    2,
                    "keep the 50,000-game cadence"
                );
                assert_eq!(
                    *checkpoint_percentages.lock().unwrap(),
                    [50.0, 100.0],
                    "checkpoints must report 50 and 100 percent over 100,000 entries"
                );
                assert_eq!(stats.len(), 1);
                assert_eq!(stats[0].move_, "*");
                assert_eq!(stats[0].draw, 1);
                assert!(games.is_empty());
                let cache = state.search_cache.results.lock().unwrap();
                assert_eq!(
                    cache.entries.values.len(),
                    1,
                    "successful results must be published"
                );
                drop(cache);
                let diagnostics: Vec<_> = capture
                    .records()
                    .into_iter()
                    .filter(|record| record.level == log::Level::Error)
                    .collect();
                assert_eq!(
                    diagnostics.len(),
                    1,
                    "checkpoint failures must emit exactly one native ERROR record per search"
                );
                assert!(diagnostics[0]
                    .message
                    .contains("position search progress update failed"));
                assert!(diagnostics[0].message.contains(&lease.id));
                assert!(diagnostics[0]
                    .message
                    .contains(&format!("generation {}", lease.generation)));
                assert!(diagnostics[0].message.contains(if store_failure {
                    "injected progress store failure"
                } else {
                    "injected native emitter failure"
                }));
            }
        });
    }

    #[test]
    fn progress_error_policy_cancels_stale_even_after_a_delivery_diagnostic() {
        let store = ProgressStore::default();
        let lease = store.start("policy".into()).unwrap();
        let cancellation = CancellationToken::new();
        let diagnosed = AtomicBool::new(false);
        let capture = LogCaptureScope::start();
        handle_running_progress_result(
            Err(Error::Conflict("store failure".into())),
            "position search",
            &lease,
            &diagnosed,
            Some(&cancellation),
        )
        .unwrap();
        assert!(!cancellation.is_cancelled());
        assert!(matches!(
            handle_running_progress_result(
                Err(Error::StaleProgressLease),
                "position search",
                &lease,
                &diagnosed,
                Some(&cancellation),
            ),
            Err(Error::Cancellation)
        ));
        assert!(cancellation.is_cancelled());
        assert_eq!(
            capture
                .records()
                .iter()
                .filter(|record| record.level == log::Level::Error)
                .count(),
            1
        );
    }

    #[test]
    fn progress_error_policy_diagnoses_concurrent_failures_once_per_search() {
        let store = ProgressStore::default();
        let lease = store.start("concurrent-policy".into()).unwrap();
        for _ in 0..2 {
            let diagnosed = AtomicBool::new(false);
            let cancellation = CancellationToken::new();
            let diagnostics: usize = (0..32)
                .into_par_iter()
                .map(|_| {
                    let capture = LogCaptureScope::start();
                    handle_running_progress_result(
                        Err(Error::Conflict("concurrent store failure".into())),
                        "position search",
                        &lease,
                        &diagnosed,
                        Some(&cancellation),
                    )
                    .unwrap();
                    capture
                        .records()
                        .iter()
                        .filter(|record| record.level == log::Level::Error)
                        .count()
                })
                .sum();
            assert_eq!(diagnostics, 1);
            assert!(!cancellation.is_cancelled());
        }
    }
}

#[cfg(test)]
pub(super) fn run_position_search(
    app: &tauri::AppHandle<tauri::test::MockRuntime>,
    handle: &DatabaseHandle,
    query: GameQuery,
    progress_id: &str,
) -> Result<(Vec<PositionStats>, Vec<NormalizedGame>), Error> {
    let state = app.state::<AppState>();
    let progress = JobProgress::new(app.clone(), progress_id.into()).unwrap();
    let permit = state.new_request.clone().try_acquire_owned().unwrap();
    search_position_blocking(
        &state.pgn_path_authority,
        &state.database_repository,
        &state.search_cache,
        permit,
        progress.lease(),
        app.clone(),
        handle.clone(),
        query,
        IndexBuild::Allowed,
        &CancellationToken::new(),
        None,
    )
}

#[cfg(test)]
fn exact_position_query(fen: &str) -> GameQuery {
    GameQuery::new().position(PositionQueryJs {
        fen: fen.to_string(),
        type_: "exact".to_string(),
    })
}

#[cfg(any(test, feature = "test-support"))]
pub mod imported_search_fixture {
    use super::*;

    /// A database imported from `pgn` into a fresh app, with its search index (also the
    /// Coach's look-up tests, step 18).
    pub fn imported_search_database(
        pgn: &str,
    ) -> (
        tempfile::TempDir,
        tauri::AppHandle<tauri::test::MockRuntime>,
        DatabaseHandle,
        std::path::PathBuf,
    ) {
        let dir = tempfile::tempdir().unwrap();
        let authority = crate::infra::path_authority::PathAuthority::open(
            dir.path().join("registry.json"),
            vec![],
        )
        .unwrap();
        let state = AppState::default();
        state.pgn_path_authority.install(authority).unwrap();
        let app = tauri::test::mock_app();
        tauri_specta::Builder::<tauri::test::MockRuntime>::new()
            .events(tauri_specta::collect_events!(
                crate::progress::ProgressEvent
            ))
            .mount_events(&app);
        app.manage(state);
        let app = app.handle().clone();
        let (handle, database) =
            super::super::import_pgn_into_app_database(&app, dir.path(), "imported-search", pgn);
        (dir, app, handle, database)
    }
}

#[cfg(test)]
pub(crate) mod imported_search_tests {
    use super::imported_search_fixture::imported_search_database;
    use super::*;

    const NINE_PAWN_FEN: &str = "4k3/8/8/8/8/P7/PPPPPPPP/4K3 w - - 0 1";
    const KINGS_FEN: &str = "4k3/8/8/8/8/8/8/4K3 w - - 0 1";
    const AFTER_E4_FEN: &str = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1";
    const ABSENT_FEN: &str = "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2";

    /// One batch search on the test thread under `build` (also the unix batch tests).
    pub(crate) fn run_batch_built(
        app: &tauri::AppHandle<tauri::test::MockRuntime>,
        handle: &DatabaseHandle,
        fens: &[String],
        filter: Option<PositionStatsFilter>,
        build: IndexBuild,
        token: &CancellationToken,
    ) -> Result<Vec<PositionStatsForFen>, Error> {
        let state = app.state::<AppState>();
        let progress = JobProgress::new(app.clone(), "batch-test".into()).unwrap();
        let result = search_positions_stats_blocking(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            state.new_request.clone().try_acquire_owned().unwrap(),
            progress.lease(),
            app.clone(),
            handle.clone(),
            fens.to_vec(),
            filter,
            build,
            token,
        );
        progress.complete(match &result {
            Ok(_) => ProgressState::Succeeded,
            Err(Error::Cancellation) => ProgressState::Cancelled,
            Err(_) => ProgressState::Failed,
        });
        result
    }

    /// One counts request on the test thread against `search_cache` (a restart is a new cache on
    /// the same store directory). Returns the reply and how many positions it scanned.
    fn run_counts(
        app: &tauri::AppHandle<tauri::test::MockRuntime>,
        search_cache: &Arc<SearchCache>,
        handle: &DatabaseHandle,
        fens: &[&str],
    ) -> (Vec<PositionCountsForFen>, Option<usize>) {
        let state = app.state::<AppState>();
        let progress = JobProgress::new(app.clone(), "counts-test".into()).unwrap();
        let result = search_positions_counts_blocking(
            &state.pgn_path_authority,
            &state.database_repository,
            search_cache,
            state.new_request.clone().try_acquire_owned().unwrap(),
            progress.lease(),
            app.clone(),
            handle.clone(),
            fens.iter().map(|fen| (*fen).to_owned()).collect(),
            &CancellationToken::new(),
        );
        progress.complete(ProgressState::Succeeded);
        (result.unwrap(), COUNTS_SCANNED.get())
    }

    fn counts_cache(store_root: &std::path::Path) -> Arc<SearchCache> {
        let cache = SearchCache::default();
        cache.position_counts.attach_directory(
            crate::infra::path_authority::ensure_app_owned_default_dir(
                &crate::infra::path_authority::AppDataDir::for_test(store_root),
                crate::infra::path_authority::AppOwnedDefaultRoot::PositionStatistics,
            )
            .unwrap(),
        );
        Arc::new(cache)
    }

    fn sorted(mut moves: Vec<MoveCounts>) -> Vec<MoveCounts> {
        moves.sort_by(|a, b| a.move_.cmp(&b.move_));
        moves
    }

    const COUNTS_PGN: &str = concat!(
        "[Event \"A\"]\n[Result \"1-0\"]\n\n1. e4 e5 2. Nf3 Nc6 1-0\n\n",
        "[Event \"B\"]\n[Result \"0-1\"]\n\n1. Nf3 Nc6 2. e4 e5 0-1\n\n",
        "[Event \"C\"]\n[Result \"1/2-1/2\"]\n\n1. e4 1/2-1/2\n\n",
        "[Event \"D\"]\n[Result \"*\"]\n\n1. d4 d5 *\n\n",
        "[Event \"E\"]\n[Result \"1-0\"]\n\n1. e4 d5 2. e5 f5 3. exf6 1-0\n",
    );
    const START_FEN: &str = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    const TRANSPOSED_FEN: &str = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3";
    const EP_FEN: &str = "rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3";
    /// Game D ends here with an unknown result: a `*` row without results.
    const ENDED_FEN: &str = "rnbqkbnr/ppp1pppp/8/3p4/3P4/8/PPP1PPPP/RNBQKBNR w KQkq - 0 2";

    fn counts_fens() -> Vec<&'static str> {
        vec![
            START_FEN,
            AFTER_E4_FEN,
            TRANSPOSED_FEN,
            EP_FEN,
            ENDED_FEN,
            ABSENT_FEN,
            START_FEN,
        ]
    }

    /// The counts are the scan's own figures: the four fields of `search_positions_stats` for the
    /// same positions, in request order (a repeated FEN answered twice).
    #[test]
    fn counts_equal_the_full_statistics_of_the_same_positions() {
        let (dir, app, handle, _database) = imported_search_database(COUNTS_PGN);
        let cache = counts_cache(dir.path());
        let fens = counts_fens();
        let (counts, scanned) = run_counts(&app, &cache, &handle, &fens);
        assert_eq!(scanned, Some(fens.len() - 1));
        let owned = fens.iter().map(|fen| (*fen).to_owned()).collect::<Vec<_>>();
        let token = CancellationToken::new();
        let stats =
            run_batch_built(&app, &handle, &owned, None, IndexBuild::Allowed, &token).unwrap();
        assert_eq!(counts.len(), stats.len());
        for (counts, stats) in counts.into_iter().zip(stats) {
            assert_eq!(counts.fen, stats.fen);
            assert_eq!(
                sorted(counts.moves),
                sorted(move_counts(stats.openings)),
                "{}",
                counts.fen
            );
        }
        let (again, _) = run_counts(&app, &cache, &handle, &[START_FEN]);
        assert!(again[0]
            .moves
            .iter()
            .any(|row| row.move_ == "e4" && row.white == 2));
    }

    /// A restart (a new search cache on the same store directory) answers every stored position
    /// without mapping the index; a new position among them is the only one scanned.
    #[test]
    fn a_restart_answers_stored_positions_without_the_index_and_scans_only_new_ones() {
        let (dir, app, handle, _database) = imported_search_database(COUNTS_PGN);
        let fens = counts_fens();
        let (first, _) = run_counts(&app, &counts_cache(dir.path()), &handle, &fens[..4]);

        let restarted = counts_cache(dir.path());
        let (second, scanned) = run_counts(&app, &restarted, &handle, &fens[..4]);
        assert_eq!(scanned, None, "nothing scanned");
        assert_eq!(restarted.cached_index_count(), 0, "no index mapped");
        for (first, second) in first.iter().zip(&second) {
            assert_eq!(sorted(first.moves.clone()), sorted(second.moves.clone()));
        }
        // The counts command never reads or fills the full statistics cache.
        assert!(restarted
            .position_stats
            .lock()
            .unwrap()
            .entries
            .values
            .is_empty());

        let restarted = counts_cache(dir.path());
        let (_, scanned) = run_counts(&app, &restarted, &handle, &fens[..5]);
        assert_eq!(scanned, Some(1), "only the new position");
    }

    /// The counts command leaves an entry of the full statistics cache alone and adds none.
    #[test]
    fn counts_neither_read_nor_fill_the_full_statistics_cache() {
        let (dir, app, handle, _database) = imported_search_database(COUNTS_PGN);
        let state = app.state::<AppState>();
        let token = CancellationToken::new();
        run_batch_built(
            &app,
            &handle,
            &[START_FEN.to_owned()],
            None,
            IndexBuild::Allowed,
            &token,
        )
        .unwrap();
        let before = state
            .search_cache
            .position_stats
            .lock()
            .unwrap()
            .entries
            .values
            .len();
        assert_eq!(before, 1);
        let shared = Arc::clone(&state.search_cache);
        shared.position_counts.attach_directory(
            crate::infra::path_authority::ensure_app_owned_default_dir(
                &crate::infra::path_authority::AppDataDir::for_test(dir.path()),
                crate::infra::path_authority::AppOwnedDefaultRoot::PositionStatistics,
            )
            .unwrap(),
        );
        let (_, scanned) = run_counts(&app, &shared, &handle, &counts_fens());
        assert_eq!(
            scanned,
            Some(counts_fens().len() - 1),
            "the start position was scanned too"
        );
        assert_eq!(
            state
                .search_cache
                .position_stats
                .lock()
                .unwrap()
                .entries
                .values
                .len(),
            before
        );
    }

    /// A changed database (a new data revision) and a replaced sidecar are new identities: their
    /// positions are scanned again and the new figures returned.
    #[test]
    fn a_changed_database_or_replaced_sidecar_is_scanned_again() {
        let (dir, app, handle, database) = imported_search_database(COUNTS_PGN);
        let (before, _) = run_counts(&app, &counts_cache(dir.path()), &handle, &[START_FEN]);
        assert!(before[0]
            .moves
            .iter()
            .any(|row| row.move_ == "e4" && row.white == 2));

        let token = CancellationToken::new();
        let mut connection = SqliteConnection::establish(database.to_str().unwrap()).unwrap();
        connection
            .transaction::<_, Error, _>(|db| {
                super::super::bump_revision_in_transaction(db, &database, &token, |db| {
                    diesel::update(games::table)
                        .set(games::result.eq("0-1"))
                        .execute(db)?;
                    Ok(())
                })
            })
            .unwrap();
        drop(connection);
        let restarted = counts_cache(dir.path());
        let (after, scanned) = run_counts(&app, &restarted, &handle, &[START_FEN]);
        assert_eq!(scanned, Some(1));
        let e4 = after[0].moves.iter().find(|row| row.move_ == "e4").unwrap();
        assert_eq!((e4.white, e4.draw, e4.black), (0, 0, 3));

        // The same database with a rebuilt sidecar: the stored figures are not used. The cache
        // that mapped the old sidecar goes first (Windows refuses to delete a mapped file).
        drop(restarted);
        let sidecar = get_index_path(&database);
        std::fs::remove_file(&sidecar).unwrap();
        let restarted = counts_cache(dir.path());
        let (rebuilt, scanned) = run_counts(&app, &restarted, &handle, &[START_FEN]);
        assert!(sidecar.is_file());
        assert_eq!(scanned, Some(1));
        assert_eq!(
            sorted(rebuilt[0].moves.clone()),
            sorted(after[0].moves.clone())
        );
    }

    /// A database in a directory the app cannot write keeps its counts in the app's own store.
    #[cfg(unix)]
    #[test]
    fn a_database_in_a_read_only_directory_is_answered_from_the_app_store() {
        use std::os::unix::fs::PermissionsExt;
        let (dir, app, handle, database) = imported_search_database(COUNTS_PGN);
        // The sidecar exists; the counts are then scanned and stored while the database's
        // directory refuses every write, and answered from the store after a restart.
        let token = CancellationToken::new();
        let start = [START_FEN.to_owned()];
        run_batch_built(&app, &handle, &start, None, IndexBuild::Allowed, &token).unwrap();
        let store_root = tempfile::tempdir().unwrap();
        let parent = database.parent().unwrap().to_path_buf();
        let before = std::fs::read_dir(&parent).unwrap().count();
        std::fs::set_permissions(&parent, std::fs::Permissions::from_mode(0o555)).unwrap();
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let first = run_counts(
                &app,
                &counts_cache(store_root.path()),
                &handle,
                &[START_FEN],
            );
            let restarted = run_counts(
                &app,
                &counts_cache(store_root.path()),
                &handle,
                &[START_FEN],
            );
            (first, restarted)
        }));
        std::fs::set_permissions(&parent, std::fs::Permissions::from_mode(0o755)).unwrap();
        let ((_, first_scanned), (counts, scanned)) = result.unwrap();
        assert_eq!(first_scanned, Some(1));
        assert_eq!(scanned, None);
        assert!(counts[0].moves.iter().any(|row| row.move_ == "e4"));
        assert_eq!(std::fs::read_dir(&parent).unwrap().count(), before);
        drop(dir);
    }

    /// A scan cancelled midway stores nothing: a restart scans the positions again.
    #[test]
    fn a_cancelled_scan_stores_nothing() {
        let (dir, app, handle, _database) = imported_search_database(COUNTS_PGN);
        let state = app.state::<AppState>();
        let cache = counts_cache(dir.path());
        CANCEL_AFTER_ENTRY.set(Some(1));
        let progress = JobProgress::new(app.clone(), "counts-cancel".into()).unwrap();
        let result = search_positions_counts_blocking(
            &state.pgn_path_authority,
            &state.database_repository,
            &cache,
            state.new_request.clone().try_acquire_owned().unwrap(),
            progress.lease(),
            app.clone(),
            handle.clone(),
            vec![START_FEN.to_owned()],
            &CancellationToken::new(),
        );
        progress.complete(ProgressState::Cancelled);
        assert!(matches!(result, Err(Error::Cancellation)), "{result:?}");
        let (_, scanned) = run_counts(&app, &counts_cache(dir.path()), &handle, &[START_FEN]);
        assert_eq!(scanned, Some(1));
    }

    /// Clearing the search cache, and invalidating the database, drop its loaded counts from
    /// memory; the stored file answers the next request.
    #[test]
    fn clearing_or_invalidating_the_search_cache_drops_loaded_counts() {
        let (dir, app, handle, _database) = imported_search_database(COUNTS_PGN);
        let state = app.state::<AppState>();
        let cache = counts_cache(dir.path());
        run_counts(&app, &cache, &handle, &[START_FEN]);
        assert_eq!(cache.position_counts.loaded_identities().len(), 1);
        cache.clear();
        assert!(cache.position_counts.loaded_identities().is_empty());
        let (_, scanned) = run_counts(&app, &cache, &handle, &[START_FEN]);
        assert_eq!(scanned, None);
        assert_eq!(cache.position_counts.loaded_identities().len(), 1);
        let target = super::super::resolve_database(
            &state.pgn_path_authority,
            &handle,
            PathOperation::DatabaseRead,
        )
        .unwrap();
        cache.invalidate_database(&target);
        assert!(cache.position_counts.loaded_identities().is_empty());
    }

    /// A linked collection is never answered from stored counts without the search transaction,
    /// whose validation checks the collection's generation.
    #[cfg(unix)]
    #[test]
    fn a_linked_collection_takes_the_full_path() {
        let fixture = super::super::linked_collections::tests::Fixture::new();
        fixture.create(
            "linked",
            &super::super::linked_collections::tests::game(None, "e4 e5", "counts"),
            crate::file_workspace::WorkspaceFileType::Game,
        );
        let database = fixture.list().pop().unwrap().database.unwrap();
        let state = &fixture.state;
        assert!(fixture.service.is_linked(&database).unwrap());
        // With its sidecar built, only the linked check keeps the probe from an identity.
        load_search_index_cancellable(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            &database,
            &CancellationToken::new(),
        )
        .unwrap();
        let probed = probe_stored_counts_identity(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            &database,
            &CancellationToken::new(),
        )
        .unwrap();
        assert!(probed.is_none());
    }

    /// Only an explicit `read_only: true` refuses the index build; an older renderer sends none.
    /// The command passes its argument through `index_build_for` to the batch search, which a
    /// read-only caller leaves unindexed and unwritten.
    #[test]
    fn only_a_read_only_caller_refuses_the_index_build() {
        assert_eq!(index_build_for(Some(true)), IndexBuild::Refused);
        assert_eq!(index_build_for(Some(false)), IndexBuild::Allowed);
        assert_eq!(index_build_for(None), IndexBuild::Allowed);

        let source = include_str!("search.rs");
        let command = &source[source
            .find("pub async fn search_positions_stats(")
            .expect("the command")..];
        let command = &command[..command.find("\n}\n").expect("its end")];
        assert!(command.contains("index_build_for(read_only)"), "{command}");

        let (dir, app, handle, _database) =
            imported_search_database("[Event \"A\"]\n[Result \"1-0\"]\n\n1. e4 e5 1-0\n");
        let start = vec!["rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1".to_owned()];
        let token = CancellationToken::new();
        let listing = || {
            let mut names: Vec<_> = std::fs::read_dir(dir.path())
                .unwrap()
                .map(|entry| entry.unwrap().file_name())
                .collect();
            names.sort();
            names
        };
        let before = listing();
        let refused = index_build_for(Some(true));
        assert!(matches!(
            run_batch_built(&app, &handle, &start, None, refused, &token),
            Err(Error::NotIndexed)
        ));
        assert_eq!(listing(), before, "a read-only batch writes nothing");
        let allowed = index_build_for(None);
        assert_eq!(
            run_batch_built(&app, &handle, &start, None, allowed, &token)
                .unwrap()
                .len(),
            1
        );
    }

    /// A read-only position search (the Coach's opponent preparation reading the opponent's
    /// games) is refused with `NotIndexed` and writes nothing beside an unindexed database; the
    /// same search without it builds the index and answers as before.
    #[test]
    fn a_read_only_position_search_refuses_the_index_build() {
        use tauri::Manager;
        let source = include_str!("search.rs");
        let command = &source[source
            .find("pub async fn search_position(")
            .expect("the command")..];
        let command = &command[..command.find("\n}\n").expect("its end")];
        assert!(
            command.contains("index_build_for(query.read_only)"),
            "{command}"
        );

        let (dir, app, handle, _database) =
            imported_search_database("[Event \"A\"]\n[Result \"1-0\"]\n\n1. e4 e5 1-0\n");
        let listing = || {
            let mut names: Vec<_> = std::fs::read_dir(dir.path())
                .unwrap()
                .map(|entry| entry.unwrap().file_name())
                .collect();
            names.sort();
            names
        };
        let search = |build| {
            let state = app.state::<AppState>();
            let progress = JobProgress::new(app.clone(), "read-only-position".into()).unwrap();
            let permit = state.new_request.clone().try_acquire_owned().unwrap();
            let query = GameQuery {
                position: Some(PositionQueryJs {
                    fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1".into(),
                    type_: "exact".into(),
                }),
                ..GameQuery::default()
            };
            search_position_blocking(
                &state.pgn_path_authority,
                &state.database_repository,
                &state.search_cache,
                permit,
                progress.lease(),
                app.clone(),
                handle.clone(),
                query,
                build,
                &CancellationToken::new(),
                None,
            )
        };
        let before = listing();
        assert!(matches!(
            search(index_build_for(Some(true))),
            Err(Error::NotIndexed)
        ));
        assert_eq!(
            listing(),
            before,
            "a read-only position search writes nothing"
        );
        let (_openings, games) = search(index_build_for(None)).unwrap();
        assert_eq!(games.len(), 1);
        // Once the index exists, the read-only search is answered from it.
        app.state::<AppState>().search_cache.clear();
        let (_openings, games) = search(index_build_for(Some(true))).unwrap();
        assert_eq!(games.len(), 1);
    }

    /// Step 18, F: a read-only caller never builds the index. Before the explorer built it the
    /// caller is refused with `NotIndexed` and nothing is written beside the database; once it is
    /// built, the same caller is answered from it.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_read_only_caller_is_refused_until_the_index_exists_and_answered_after() {
        use tauri::Manager;
        let (dir, app, handle, _database) = imported_search_database(
            "[Event \"A\"]\n[Result \"1-0\"]\n\n1. e4 e5 1-0\n\n[Event \"B\"]\n[Result \"0-1\"]\n\n1. d4 d5 0-1\n",
        );
        let state = app.state::<AppState>();
        let token = CancellationToken::new();
        let start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1".to_owned();
        let listing = || {
            let mut names: Vec<_> = std::fs::read_dir(dir.path())
                .unwrap()
                .map(|entry| entry.unwrap().file_name())
                .collect();
            names.sort();
            names
        };
        let before = listing();
        let stats = |build| {
            position_stats_for_operation(
                &state,
                app.clone(),
                "stats".into(),
                handle.clone(),
                start.clone(),
                None,
                build,
                &token,
            )
        };
        assert!(matches!(
            stats(IndexBuild::Refused).await,
            Err(Error::NotIndexed)
        ));
        assert_eq!(listing(), before, "a refused caller writes nothing");
        let built = stats(IndexBuild::Allowed).await.unwrap();
        assert_eq!(built.len(), 2);
        state.search_cache.clear();
        let read = stats(IndexBuild::Refused).await.unwrap();
        assert_eq!(read.len(), 2);
    }

    fn assert_imported_too_much_material_search(query_fen: &str, query_type: &str) {
        // Reuse the portable schema and capability fixture. This runs the actual
        // PGN conversion, index generation, search and normalized-game decoder.
        let (_dir, app, handle, database) = imported_search_database(&format!(
            "[Event \"Setup policy\"]\n[Site \"Fixture\"]\n[White \"Nine pawns\"]\n[Black \"King\"]\n[Result \"1-0\"]\n[SetUp \"1\"]\n[FEN \"{NINE_PAWN_FEN}\"]\n\n1. a4 1-0\n"
        ));
        let state = app.state::<AppState>();

        let mut connection = SqliteConnection::establish(database.to_str().unwrap()).unwrap();
        let imported = games::table.load::<Game>(&mut connection).unwrap();
        assert_eq!(imported.len(), 1, "the nine-pawn PGN must be imported");
        assert_eq!(imported[0].fen.as_deref(), Some(NINE_PAWN_FEN));
        assert_eq!(imported[0].moves.len(), 1);
        assert_eq!(
            super::super::encoding::decode_game_to_movetext(
                &imported[0].moves,
                NINE_PAWN_FEN.parse().unwrap(),
            )
            .unwrap(),
            "1. a4"
        );
        drop(connection);

        let query = GameQuery::new().position(PositionQueryJs {
            fen: query_fen.into(),
            type_: query_type.into(),
        });
        for progress_id in ["setup-policy-first", "setup-policy-cached"] {
            let result = run_position_search(&app, &handle, query.clone(), progress_id);
            assert!(
                result.is_ok(),
                "imported nine-pawn setup must be searchable by {query_type}: {:?}",
                result.as_ref().err()
            );
            let (stats, samples) = result.unwrap();
            assert_eq!(stats.len(), 1);
            assert_eq!(stats[0].move_, "a4");
            assert_eq!((stats[0].white, stats[0].draw, stats[0].black), (1, 0, 0));
            assert_eq!(samples.len(), 1);
            assert_eq!(samples[0].id, imported[0].id);
            assert_eq!(samples[0].fen, NINE_PAWN_FEN);
            assert_eq!(samples[0].moves, "1. a4 1-0");

            let cache = state.search_cache.results.lock().unwrap();
            assert_eq!(cache.entries.values.len(), 1);
            let (key, cached) = cache.entries.values.iter().next().unwrap();
            assert_eq!(key.query, query);
            assert_eq!(
                serde_json::to_value(&cached.value).unwrap(),
                serde_json::to_value(&(stats, samples)).unwrap()
            );
        }
        let index = MmapSearchIndex::open(get_index_path(&database)).unwrap();
        assert_eq!(index.len(), 1);
        let entry = index.get_entry_ref(0).unwrap();
        assert_eq!(entry.id, imported[0].id);
        assert_eq!(entry.fen, Some(NINE_PAWN_FEN));
        assert_eq!(entry.moves, imported[0].moves);
    }

    #[test]
    fn too_much_material_import_is_searchable_by_partial_kings() {
        assert_imported_too_much_material_search(KINGS_FEN, "partial");
    }

    #[test]
    fn too_much_material_import_is_searchable_by_exact_setup() {
        assert_imported_too_much_material_search(NINE_PAWN_FEN, "exact");
    }

    #[test]
    fn import_and_replacement_preserve_material_minima_and_index() {
        fn material_pgn(fen: &str, movetext: &str) -> String {
            format!("[SetUp \"1\"]\n[FEN \"{fen}\"]\n[Result \"*\"]\n\n{movetext}\n")
        }

        let cases = [
            (
                "kr6/pp6/8/QQQQQQQQ/QQQQQQQQ/QQQQQQQQ/QQQQQ3/7K w - - 0 1",
                "*",
                (39, 7),
                None,
            ),
            (
                "7k/qqqqq3/qqqqqqqq/qqqqqqqq/qqqqqqqq/8/PP6/KR6 b - - 0 1",
                "*",
                (7, 39),
                None,
            ),
            (
                "7k/P7/8/8/8/8/8/7K w - - 0 1",
                "1. a8=Q+ *",
                (1, 0),
                Some(("a8=Q+", "Q6k/8/8/8/8/8/8/7K b - - 0 1")),
            ),
            (
                "7k/8/8/8/8/8/p7/7K b - - 0 1",
                "1... a1=Q+ *",
                (0, 1),
                Some(("a1=Q+", "7k/8/8/8/8/8/8/q6K w - - 0 2")),
            ),
        ];

        // Validate the supplied promotion SAN and full final FEN before exercising
        // the actual import, replacement and index pipeline for every case.
        for &(fen, _, _, promotion) in &cases {
            let mut position =
                database_setup_to_chess(fen.parse::<Fen>().unwrap().into_setup()).unwrap();
            if let Some((san, final_fen)) = promotion {
                let m = SanPlus::from_ascii(san.as_bytes())
                    .unwrap()
                    .san
                    .to_move(&position)
                    .unwrap();
                assert!(m.is_promotion());
                position.play_unchecked(&m);
                assert!(position.is_check());
                assert_eq!(
                    Fen::from_position(position, EnPassantMode::Always).to_string(),
                    final_fen
                );
            }
        }

        for (case_index, &(fen, movetext, _, _)) in cases.iter().enumerate() {
            let pgn = material_pgn(fen, movetext);
            let (_dir, app, handle, database) = imported_search_database(&pgn);
            let state = app.state::<AppState>();
            let mut connection = SqliteConnection::establish(database.to_str().unwrap()).unwrap();
            let imported = games::table.load::<Game>(&mut connection).unwrap();
            assert_eq!(imported.len(), 1, "setup must be imported: {fen}");
            let game_id = imported[0].id;
            drop(connection);

            // Adjacent cases are opposite colours. Keep one row identity through
            // both operations and use the same assertions for excess and promotion.
            for (operation, &(fen, movetext, minimum, promotion)) in
                [cases[case_index], cases[case_index ^ 1]]
                    .iter()
                    .enumerate()
            {
                if operation == 1 {
                    super::super::write_db_game_blocking(
                        &state.pgn_path_authority,
                        &state.database_repository,
                        &state.search_cache,
                        handle.clone(),
                        game_id,
                        material_pgn(fen, movetext),
                        super::super::test_game_stamp(&state, &handle, game_id),
                        &CancellationToken::new(),
                    )
                    .unwrap();
                }

                let mut connection =
                    SqliteConnection::establish(database.to_str().unwrap()).unwrap();
                let saved = games::table.load::<Game>(&mut connection).unwrap();
                assert_eq!(saved.len(), 1);
                let saved = &saved[0];
                assert_eq!(saved.id, game_id);
                assert_eq!(saved.fen.as_deref(), Some(fen));
                assert_eq!(saved.result.as_deref(), Some("*"));
                assert_eq!(
                    (saved.white_material, saved.black_material),
                    minimum,
                    "persisted minimum for operation {operation}, setup {fen}"
                );
                assert_eq!(saved.ply_count, Some(i32::from(promotion.is_some())));
                assert_eq!(saved.moves.len(), usize::from(promotion.is_some()));
                drop(connection);

                super::super::generate_search_index(
                    &handle,
                    &state.pgn_path_authority,
                    &state.database_repository,
                    &state.search_cache,
                    &CancellationToken::new(),
                )
                .unwrap();
                let index = MmapSearchIndex::open(get_index_path(&database)).unwrap();
                assert_eq!(index.len(), 1);
                let entry = index.get_entry_ref(0).unwrap();
                assert_eq!(entry.id, game_id);
                assert_eq!(entry.fen, Some(fen));
                assert_eq!(entry.moves, saved.moves);
                drop(index);
                assert!(presence(&app, &handle, &exact_position_query(fen)));
                if let Some((_, final_fen)) = promotion {
                    assert!(presence(&app, &handle, &exact_position_query(final_fen)));
                }
            }
        }
    }

    fn imported_e4_e5(
        result: &str,
    ) -> (
        tempfile::TempDir,
        tauri::AppHandle<tauri::test::MockRuntime>,
        DatabaseHandle,
        std::path::PathBuf,
    ) {
        let fixture = imported_search_database(&format!(
            "[Event \"Presence\"]\n[Site \"Fixture\"]\n[White \"White\"]\n[Black \"Black\"]\n[Result \"{result}\"]\n\n1. e4 e5 {result}\n"
        ));
        let (_, _, _, database) = &fixture;
        let mut db = SqliteConnection::establish(database.to_str().unwrap()).unwrap();
        let imported = games::table.load::<Game>(&mut db).unwrap();
        assert_eq!(imported.len(), 1);
        assert_eq!(imported[0].result.as_deref(), Some(result));
        assert_eq!(imported[0].moves.len(), 2);
        fixture
    }

    fn presence(
        app: &tauri::AppHandle<tauri::test::MockRuntime>,
        handle: &DatabaseHandle,
        query: &GameQuery,
    ) -> bool {
        let state = app.state::<AppState>();
        is_position_in_db_cancellable(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            handle,
            query,
            None,
            &CancellationToken::new(),
        )
        .unwrap()
    }

    #[test]
    fn imported_presence_and_explorer_have_independent_predicates_in_both_orders() {
        for result in ["*", "1-0"] {
            for presence_first in [false, true] {
                let (_dir, app, handle, _database) = imported_e4_e5(result);
                let state = app.state::<AppState>();
                for (fen, expected_presence) in [(AFTER_E4_FEN, true), (ABSENT_FEN, false)] {
                    let query = exact_position_query(fen);
                    let prior_tuples = state
                        .search_cache
                        .results
                        .lock()
                        .unwrap()
                        .entries
                        .values
                        .len();
                    if presence_first {
                        assert_eq!(presence(&app, &handle, &query), expected_presence);
                        assert_eq!(
                            state
                                .search_cache
                                .results
                                .lock()
                                .unwrap()
                                .entries
                                .values
                                .len(),
                            prior_tuples,
                            "presence must not publish explorer tuples"
                        );
                    }
                    let explorer =
                        run_position_search(&app, &handle, query.clone(), "explorer").unwrap();
                    if result == "1-0" && expected_presence {
                        assert_eq!(explorer.0.len(), 1);
                        assert_eq!(explorer.0[0].move_, "e5");
                        assert_eq!(
                            (explorer.0[0].white, explorer.0[0].draw, explorer.0[0].black),
                            (1, 0, 0)
                        );
                        assert_eq!(explorer.1.len(), 1);
                    } else {
                        assert!(explorer.0.is_empty() && explorer.1.is_empty());
                    }
                    let (identity, _) = load_search_index_cancellable(
                        &state.pgn_path_authority,
                        &state.database_repository,
                        &state.search_cache,
                        &handle,
                        &CancellationToken::new(),
                    )
                    .unwrap();
                    let key = SearchResultKey::new(query.clone(), identity);
                    let cached = state.search_cache.get_result(&key).unwrap();
                    assert_eq!(
                        serde_json::to_value(&cached).unwrap(),
                        serde_json::to_value(&explorer).unwrap()
                    );
                    assert_eq!(
                        presence(&app, &handle, &query),
                        expected_presence,
                        "explorer statistics must not change occurrence presence for {result}"
                    );
                    let reused =
                        run_position_search(&app, &handle, query, "explorer-cached").unwrap();
                    assert_eq!(
                        serde_json::to_value(&reused).unwrap(),
                        serde_json::to_value(&explorer).unwrap()
                    );
                    assert_eq!(
                        state
                            .search_cache
                            .results
                            .lock()
                            .unwrap()
                            .entries
                            .values
                            .len(),
                        prior_tuples + 1
                    );
                }
                assert_eq!(state.search_cache.cached_index_count(), 1);
            }
        }
    }

    #[test]
    fn novelty_lookup_keeps_unfinished_import_present_after_empty_explorer_statistics() {
        let (_dir, app, handle, _database) = imported_e4_e5("*");
        let state = app.state::<AppState>();
        let present = exact_position_query(AFTER_E4_FEN);
        let absent = exact_position_query(ABSENT_FEN);
        assert!(
            presence(&app, &handle, &present),
            "cold unfinished occurrence"
        );
        let explorer =
            run_position_search(&app, &handle, present.clone(), "unfinished-explorer").unwrap();
        assert!(explorer.0.is_empty() && explorer.1.is_empty());
        assert_eq!(
            state
                .search_cache
                .results
                .lock()
                .unwrap()
                .entries
                .values
                .len(),
            1
        );
        let found = crate::chess::novelty_lookup_blocking(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            state.new_request.clone().try_acquire_owned().unwrap(),
            handle,
            vec![present, absent],
            None,
            &CancellationToken::new(),
        )
        .unwrap();
        assert_eq!(
            found,
            [true, false],
            "warmed occurrence precedes genuine absence"
        );
        assert_eq!(
            state
                .search_cache
                .results
                .lock()
                .unwrap()
                .entries
                .values
                .len(),
            1
        );
    }

    #[test]
    fn search_rejects_malformed_fen_invalid_kings_and_move_blobs() {
        let partial = PositionQuery::partial_from_fen(KINGS_FEN).unwrap();
        for (fen, message) in [
            ("invalid fen", "game 42 has invalid FEN:"),
            (
                "8/8/8/8/8/P7/PPPPPPPP/4K3 w - - 0 1",
                "game 42 has invalid FEN setup:",
            ),
            (
                "4k3/8/8/8/8/P7/PPPPPPPP/3KK3 w - - 0 1",
                "game 42 has invalid FEN setup:",
            ),
        ] {
            assert!(PositionQuery::exact_from_fen(fen).is_err());
            let error =
                get_move_after_match(42, &[], &Some(fen), &partial, &CancellationToken::new())
                    .unwrap_err();
            assert!(
                matches!(error, Error::InvalidInput(ref cause) if cause.starts_with(message)),
                "{error}"
            );
        }
        for (blob, message) in [
            (&[251][..], "game 42 has illegal encoded move 251"),
            (&[253, 1][..], "game 42 has invalid move stream:"),
        ] {
            let error = get_move_after_match(
                42,
                blob,
                &Some(NINE_PAWN_FEN),
                &partial,
                &CancellationToken::new(),
            )
            .unwrap_err();
            assert!(
                matches!(error, Error::InvalidInput(ref cause) if cause.starts_with(message)),
                "{error}"
            );
        }
    }

    fn analysed_game_queries_and_exclusion(
        start_fen: Option<&str>,
        uci_moves: &[&str],
    ) -> (Vec<GameQuery>, ExcludedGame) {
        let setup = match start_fen {
            Some(fen) => Fen::from_ascii(fen.as_bytes()).unwrap().into_setup(),
            None => Fen::default().into_setup(),
        };
        let (mut chess, _) = crate::engine::engine_setup_to_chess(setup).unwrap();
        let start = chess.clone();
        let mut queries = Vec::with_capacity(uci_moves.len());
        let mut moves = Vec::with_capacity(uci_moves.len());
        for &uci in uci_moves {
            let parsed = shakmaty::uci::UciMove::from_ascii(uci.as_bytes()).unwrap();
            let played = parsed.to_move(&chess).unwrap();
            chess.play_unchecked(&played);
            let fen = Fen::from_position(chess.clone(), EnPassantMode::Legal);
            queries.push(exact_position_query(&fen.to_string()));
            moves.push(played);
        }
        (queries, ExcludedGame::new(&start, moves))
    }

    fn novelty_lookup_with_exclusion(
        app: &tauri::AppHandle<tauri::test::MockRuntime>,
        handle: &DatabaseHandle,
        queries: Vec<GameQuery>,
        excluded: Option<&ExcludedGame>,
    ) -> Result<Vec<bool>, Error> {
        let state = app.state::<AppState>();
        crate::chess::novelty_lookup_blocking(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            state.new_request.clone().try_acquire_owned().unwrap(),
            handle.clone(),
            queries,
            excluded,
            &CancellationToken::new(),
        )
    }

    #[test]
    fn novelty_exclusion_ignores_only_copy_of_analysed_game() {
        let pgn = "[Event \"Self\"]\n[Site \"Fixture\"]\n[White \"A\"]\n[Black \"B\"]\n[Result \"1-0\"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 1-0\n";
        let (_dir, app, handle, _database) = imported_search_database(pgn);
        let (queries, excluded) = analysed_game_queries_and_exclusion(
            None,
            &["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6"],
        );

        let without_exclusion =
            novelty_lookup_with_exclusion(&app, &handle, queries.clone(), None).unwrap();
        assert_eq!(without_exclusion, vec![true; 6]);

        let with_exclusion =
            novelty_lookup_with_exclusion(&app, &handle, queries, Some(&excluded)).unwrap();
        assert_eq!(with_exclusion, vec![false]);
    }

    #[test]
    fn novelty_exclusion_finds_first_move_not_played_by_other_game() {
        let pgn = "\
[Event \"Game G\"]\n[Site \"Fixture\"]\n[White \"A\"]\n[Black \"B\"]\n[Result \"1-0\"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 1-0\n\n\
[Event \"Game H\"]\n[Site \"Fixture\"]\n[White \"C\"]\n[Black \"D\"]\n[Result \"0-1\"]\n\n1. e4 e5 2. Nf3 d6 3. d4 Nf6 0-1\n";
        let (_dir, app, handle, _database) = imported_search_database(pgn);
        let (queries, excluded) = analysed_game_queries_and_exclusion(
            None,
            &["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6"],
        );

        let without_exclusion =
            novelty_lookup_with_exclusion(&app, &handle, queries.clone(), None).unwrap();
        assert_eq!(without_exclusion, vec![true; 6]);

        let with_exclusion =
            novelty_lookup_with_exclusion(&app, &handle, queries, Some(&excluded)).unwrap();
        assert_eq!(with_exclusion, vec![true, true, true, false]);
    }

    #[test]
    fn novelty_exclusion_keeps_position_present_when_two_copies_exist() {
        let pgn = "\
[Event \"Copy 1\"]\n[Site \"Fixture\"]\n[White \"A\"]\n[Black \"B\"]\n[Result \"1-0\"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 1-0\n\n\
[Event \"Copy 2\"]\n[Site \"Fixture\"]\n[White \"C\"]\n[Black \"D\"]\n[Result \"0-1\"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 0-1\n";
        let (_dir, app, handle, _database) = imported_search_database(pgn);
        let (queries, excluded) = analysed_game_queries_and_exclusion(
            None,
            &["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6"],
        );

        let with_exclusion =
            novelty_lookup_with_exclusion(&app, &handle, queries, Some(&excluded)).unwrap();
        assert_eq!(with_exclusion, vec![true; 6]);
    }

    #[test]
    fn novelty_exclusion_ignores_comments_nags_and_variations_in_stored_copy() {
        let pgn = "[Event \"Annotated\"]\n[Site \"Fixture\"]\n[White \"A\"]\n[Black \"B\"]\n[Result \"1-0\"]\n\n1. e4 {best by test} ! e5 (1... c5 2. Nf3 d6) 2. Nf3 $1 Nc6 {solid} 3. Bb5 a6 1-0\n";
        let (_dir, app, handle, _database) = imported_search_database(pgn);
        let (queries, excluded) = analysed_game_queries_and_exclusion(
            None,
            &["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6"],
        );

        let without_exclusion =
            novelty_lookup_with_exclusion(&app, &handle, queries.clone(), None).unwrap();
        assert_eq!(without_exclusion, vec![true; 6]);

        let with_exclusion =
            novelty_lookup_with_exclusion(&app, &handle, queries, Some(&excluded)).unwrap();
        assert_eq!(with_exclusion, vec![false]);
    }

    #[test]
    fn novelty_exclusion_does_not_exclude_longer_or_shorter_stored_games() {
        let (queries, excluded) =
            analysed_game_queries_and_exclusion(None, &["e2e4", "e7e5", "g1f3", "b8c6"]);

        // Stored game has one extra trailing move: not a copy of G.
        let longer_pgn = "[Event \"Longer\"]\n[Site \"Fixture\"]\n[White \"A\"]\n[Black \"B\"]\n[Result \"1-0\"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 1-0\n";
        let (_dir, app, handle, _database) = imported_search_database(longer_pgn);
        let with_longer =
            novelty_lookup_with_exclusion(&app, &handle, queries.clone(), Some(&excluded)).unwrap();
        assert_eq!(with_longer, vec![true, true, true, true]);

        // Stored game has one fewer trailing move: not a copy of G.
        let shorter_pgn = "[Event \"Shorter\"]\n[Site \"Fixture\"]\n[White \"A\"]\n[Black \"B\"]\n[Result \"1-0\"]\n\n1. e4 e5 2. Nf3 1-0\n";
        let (_dir, app, handle, _database) = imported_search_database(shorter_pgn);
        let with_shorter =
            novelty_lookup_with_exclusion(&app, &handle, queries, Some(&excluded)).unwrap();
        assert_eq!(with_shorter, vec![true, true, true, false]);
    }

    #[test]
    fn novelty_exclusion_does_not_exclude_same_length_game_with_different_moves() {
        // Reference database holds only H: same start position and same mainline length as G
        // (4 plies), sharing the first three plies but differing on ply 4 (2... Nf6 vs 2... Nc6).
        let h_pgn = "[Event \"Same Length Different Move\"]\n[Site \"Fixture\"]\n[White \"C\"]\n[Black \"D\"]\n[Result \"1-0\"]\n\n1. e4 e5 2. Nf3 Nf6 1-0\n";
        let (_dir, app, handle, _database) = imported_search_database(h_pgn);
        let (queries, excluded) =
            analysed_game_queries_and_exclusion(None, &["e2e4", "e7e5", "g1f3", "b8c6"]);

        let with_exclusion =
            novelty_lookup_with_exclusion(&app, &handle, queries, Some(&excluded)).unwrap();
        assert_eq!(with_exclusion, vec![true, true, true, false]);
    }

    #[test]
    fn novelty_exclusion_handles_custom_fen_chess960_castling_and_start_identity() {
        // Custom FEN.
        let custom_fen = "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1";
        let custom_pgn = format!(
            "[Event \"Custom\"]\n[Site \"Fixture\"]\n[White \"A\"]\n[Black \"B\"]\n[Result \"1-0\"]\n[SetUp \"1\"]\n[FEN \"{custom_fen}\"]\n\n1. e4 Ke7 2. e5 Ke6 1-0\n"
        );
        let (_dir, app, handle, _database) = imported_search_database(&custom_pgn);
        let (queries, excluded) = analysed_game_queries_and_exclusion(
            Some(custom_fen),
            &["e2e4", "e8e7", "e4e5", "e7e6"],
        );
        assert_eq!(
            novelty_lookup_with_exclusion(&app, &handle, queries.clone(), None).unwrap(),
            vec![true; 4]
        );
        assert_eq!(
            novelty_lookup_with_exclusion(&app, &handle, queries, Some(&excluded)).unwrap(),
            vec![false]
        );

        // Chess960 setup with castling rights and a castling move.
        let frc_fen = "rk2r3/pppppppp/8/8/8/8/PPPPPPPP/RK2R3 w AEae - 0 1";
        let frc_pgn = format!(
            "[Event \"Chess960\"]\n[Site \"Fixture\"]\n[White \"A\"]\n[Black \"B\"]\n[Result \"1-0\"]\n[Variant \"Chess960\"]\n[SetUp \"1\"]\n[FEN \"{frc_fen}\"]\n\n1. O-O O-O 2. Rfe1 1-0\n"
        );
        let (_dir, app, handle, _database) = imported_search_database(&frc_pgn);
        let (queries, excluded) =
            analysed_game_queries_and_exclusion(Some(frc_fen), &["b1e1", "b8e8", "f1e1"]);
        assert_eq!(
            novelty_lookup_with_exclusion(&app, &handle, queries.clone(), None).unwrap(),
            vec![true; 3]
        );
        assert_eq!(
            novelty_lookup_with_exclusion(&app, &handle, queries, Some(&excluded)).unwrap(),
            vec![false]
        );

        // Negative case: stored start differs only in a castling right that is lost on move 1.
        // Both games reach the exact same positions after ply 1 with the exact same Move sequence.
        let analysed_start = "4k3/8/8/8/8/8/8/4K2R w K - 0 1";
        let stored_start = "4k3/8/8/8/8/8/8/4K2R w - - 0 1";
        let different_start_pgn = format!(
            "[Event \"Different Start\"]\n[Site \"Fixture\"]\n[White \"A\"]\n[Black \"B\"]\n[Result \"1-0\"]\n[SetUp \"1\"]\n[FEN \"{stored_start}\"]\n\n1. Kf1 Kf8 2. Kg1 Kg8 1-0\n"
        );
        let (_dir, app, handle, _database) = imported_search_database(&different_start_pgn);
        let (queries, excluded) = analysed_game_queries_and_exclusion(
            Some(analysed_start),
            &["e1f1", "e8f8", "f1g1", "f8g8"],
        );
        assert_eq!(
            novelty_lookup_with_exclusion(&app, &handle, queries, Some(&excluded)).unwrap(),
            vec![true, true, true, true]
        );
    }

    #[test]
    fn novelty_exclusion_reports_illegal_encoded_move_after_matched_position() {
        let pgn = "[Event \"Corrupt Copy\"]\n[Site \"Fixture\"]\n[White \"A\"]\n[Black \"B\"]\n[Result \"1-0\"]\n\n1. e4 e5 2. Nf3 Nc6 1-0\n";
        let (_dir, app, handle, database) = imported_search_database(pgn);
        let state = app.state::<AppState>();

        let mut connection = SqliteConnection::establish(database.to_str().unwrap()).unwrap();
        let imported = games::table.load::<Game>(&mut connection).unwrap();
        assert_eq!(imported.len(), 1);
        let game_id = imported[0].id;
        let mut corrupted_moves = imported[0].moves.clone();
        assert_eq!(corrupted_moves.len(), 4);
        // Ply 4 (index 3) is three plies after AFTER_E4_FEN (ply 1), past the continuation
        // move at ply 2 that replay_position_matches decodes. 250 is below NAG_MARKER (252)
        // and not a legal-move index after 1. e4 e5 2. Nf3.
        corrupted_moves[3] = 250;
        diesel::update(games::table.filter(games::id.eq(game_id)))
            .set(games::moves.eq(&corrupted_moves))
            .execute(&mut connection)
            .unwrap();
        drop(connection);

        let target = super::super::resolve_database(
            &state.pgn_path_authority,
            &handle,
            PathOperation::DatabaseRead,
        )
        .unwrap();
        state.search_cache.invalidate_database(&target);
        let index_path = get_index_path(&database);
        if index_path.exists() {
            std::fs::remove_file(&index_path).unwrap();
        }

        let query = exact_position_query(AFTER_E4_FEN);
        let (_, excluded) =
            analysed_game_queries_and_exclusion(None, &["e2e4", "e7e5", "g1f3", "b8c6"]);

        // Control: without exclusion, the scan stops at the match (and its ply-2 continuation),
        // never decoding ply 4, so the position is still reported present.
        let control = is_position_in_db_cancellable(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            &handle,
            &query,
            None,
            &CancellationToken::new(),
        )
        .unwrap();
        assert!(control, "None control must report present");

        // With exclusion, the copy comparison decodes ply 4 and must return a typed error
        // naming the game id rather than panicking or treating the entry as not a copy.
        let error = is_position_in_db_cancellable(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            &handle,
            &query,
            Some(&excluded),
            &CancellationToken::new(),
        )
        .unwrap_err();
        let expected_message = format!("game {game_id} has illegal encoded move 250");
        assert!(
            matches!(error, Error::InvalidInput(ref cause) if cause == &expected_message),
            "expected {expected_message:?}, got {error:?}"
        );
    }
}

#[cfg(test)]
mod date_filter_tests {
    use super::*;
    use crate::db::{blocking_database_case, get_games_blocking, GameQuery, TempGame};

    const BOUNDS: [(Option<&str>, Option<&str>); 6] = [
        (None, None),
        (Some("2025.11.01"), None),
        (Some("2024.01.01"), Some("2024.12.31")),
        (Some("2024.06.15"), Some("2024.06.15")),
        (None, Some("2024.06.15")),
        (Some("2024.06.15"), None),
    ];

    const CASES: &[(Option<&str>, [bool; BOUNDS.len()])] = &[
        (None, [true, false, false, false, false, false]),
        (
            Some("????.??.??"),
            [true, false, false, false, false, false],
        ),
        (
            Some("202?.01.01"),
            [true, false, false, false, false, false],
        ),
        (
            Some("?024.01.01"),
            [true, false, false, false, false, false],
        ),
        (Some("2024.??.??"), [true, false, true, false, false, false]),
        (Some("2024.06.??"), [true, false, true, false, false, false]),
        (Some("2024.05.??"), [true, false, true, false, true, false]),
        (Some("2024.07.??"), [true, false, true, false, false, true]),
        (Some("2024.??.15"), [true, false, true, false, false, false]),
        (Some("2024.0?.?5"), [true, false, true, false, false, false]),
        (Some("2024.06.?5"), [true, false, true, false, false, false]),
        (Some("2024.06.14"), [true, false, true, false, true, false]),
        (Some("2024.06.15"), [true, false, true, true, true, true]),
        (Some("2024.06.16"), [true, false, true, false, false, true]),
        (Some("2024.01.01"), [true, false, true, false, true, false]),
        (Some("2024.12.31"), [true, false, true, false, false, true]),
        (Some("2023.??.??"), [true, false, false, false, true, false]),
        (Some("2025.??.??"), [true, false, false, false, false, true]),
        (Some("2025.10.??"), [true, false, false, false, false, true]),
        (Some("2025.11.??"), [true, true, false, false, false, true]),
        (Some("2025.11.01"), [true, true, false, false, false, true]),
        (Some("2025.10.31"), [true, false, false, false, false, true]),
        (Some("2024"), [true, false, false, false, true, false]),
        (Some("2024.??"), [true, false, false, false, false, true]),
        // Text that is no date fails every bound, like an unknown year.
        (Some(""), [true, false, false, false, false, false]),
        (Some("????"), [true, false, false, false, false, false]),
        (
            Some("2024-??-??"),
            [true, false, false, false, false, false],
        ),
        (
            Some("2024.xx.xx"),
            [true, false, false, false, false, false],
        ),
        (
            Some("NaN-NaN-NaN"),
            [true, false, false, false, false, false],
        ),
        (
            Some("øøøø.øø.øø"),
            [true, false, false, false, false, false],
        ),
        (
            Some("2024.??.??extra"),
            [true, false, false, false, false, false],
        ),
        (
            Some("2024.??.??\0extra"),
            [true, false, false, false, false, false],
        ),
        (
            Some("2024.０?.??"),
            [true, false, false, false, false, false],
        ),
        (Some("2024.00.00"), [true, false, false, false, true, false]),
        (Some("2024.99.99"), [true, false, false, false, false, true]),
    ];

    const MONTH_CASES: &[(&str, &str, &str, bool)] = &[
        ("2026.1.15", "2026.01.10", "2026.01.20", true),
        ("2026.1.9", "2026.01.10", "2026.01.20", false),
        ("2026.1.21", "2026.01.10", "2026.01.20", false),
        ("2026.1.?", "2026.01.01", "2026.01.31", true),
        ("2026.?.?", "2026.01.01", "2026.12.31", true),
        ("????.?.?", "2026.01.01", "2026.12.31", false),
        ("2026.9.30", "2026.10.01", "2026.10.31", false),
        ("2026.10.1", "2026.10.01", "2026.10.31", true),
        ("2024.06.??", "2024.06.01", "2024.06.30", true),
        ("2024.06.?5", "2024.06.01", "2024.06.30", true),
        ("2024.02.??", "2024.02.01", "2024.02.29", true),
        ("2024.02.??", "2024.02.01", "2024.02.28", false),
        ("2023.02.??", "2023.02.01", "2023.02.28", true),
        ("1900.02.??", "1900.02.01", "1900.02.28", true),
        ("2000.02.??", "2000.02.01", "2000.02.29", true),
        ("2000.02.??", "2000.02.01", "2000.02.28", false),
        ("0000.02.??", "0000.02.01", "0000.02.29", true),
        ("9999.12.??", "9999.12.01", "9999.12.31", true),
        ("2024.??.??", "2024.01.01", "2024.12.30", false),
        ("2024.00.??", "2024.00.01", "2024.00.31", true),
        ("2024.00.??", "2024.00.01", "2024.00.30", false),
        ("2024.13.??", "2024.13.01", "2024.13.31", true),
        ("2024.13.??", "2024.13.01", "2024.13.30", false),
        ("2024.99.??", "2024.99.01", "2024.99.31", true),
    ];

    #[test]
    fn index_date_filter_matches_shared_interval_cases() {
        for &(date, expected) in CASES {
            for ((start, end), expected) in BOUNDS.into_iter().zip(expected) {
                assert_eq!(
                    matches_date(date, start, end),
                    expected,
                    "date {date:?}, start {start:?}, end {end:?}"
                );
            }
        }
        for &(date, start, end, expected) in MONTH_CASES {
            assert_eq!(
                matches_date(Some(date), Some(start), Some(end)),
                expected,
                "date {date:?}, start {start:?}, end {end:?}"
            );
        }
    }

    #[test]
    fn production_date_filter_matches_shared_interval_cases_for_rows_and_counts(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let (_directory, app, file, path) = blocking_database_case();
        let mut db = SqliteConnection::establish(&path.to_string_lossy())?;
        let mut stored = Vec::new();
        for date in CASES
            .iter()
            .map(|(date, _)| *date)
            .chain(MONTH_CASES.iter().map(|(date, _, _, _)| Some(*date)))
        {
            let id = TempGame {
                date: date.map(str::to_owned),
                ..Default::default()
            }
            .insert_to_db(&mut db)?;
            stored.push((id, date));
        }
        drop(db);

        let state = app.state::<crate::AppState>();
        for (start, end) in BOUNDS.into_iter().chain(
            MONTH_CASES
                .iter()
                .map(|(_, start, end, _)| (Some(*start), Some(*end))),
        ) {
            let expected: Vec<i32> = stored
                .iter()
                .filter(|(_, date)| matches_date(*date, start, end))
                .map(|(id, _)| *id)
                .collect();
            let response = get_games_blocking(
                &state.pgn_path_authority,
                &state.database_repository,
                file.clone(),
                GameQuery {
                    start_date: start.map(str::to_owned),
                    end_date: end.map(str::to_owned),
                    options: Some(crate::db::QueryOptions {
                        direction: crate::db::SortDirection::Asc,
                        ..Default::default()
                    }),
                    ..Default::default()
                },
                &CancellationToken::new(),
            )?;
            let actual: Vec<i32> = response.data.iter().map(|game| game.id).collect();
            assert_eq!(actual, expected, "start {start:?}, end {end:?}");
            assert_eq!(
                response.count,
                Some(i32::try_from(expected.len())?),
                "count for start {start:?}, end {end:?}"
            );
        }
        Ok(())
    }
}

#[cfg(test)]
mod position_query_tests {
    use super::*;

    #[test]
    fn partial_constructor_preserves_a_full_board_of_queens() {
        let query = PositionQuery::partial_from_fen(
            "QQQQQQQQ/QQQQQQQQ/QQQQQQQQ/QQQQQQQQ/QQQQQQQQ/QQQQQQQQ/QQQQQQQQ/QQQQQQQQ w - - 0 1",
        )
        .unwrap();
        let PositionQuery::Partial(data) = &query else {
            panic!("partial constructor must produce a partial query");
        };
        assert_eq!(data.board.queens(), Bitboard::FULL);
        assert_eq!(data.board.by_color(Color::White), Bitboard::FULL);
        let chess = Chess::default();
        assert!(query.is_reachable_by(0));
        assert!(query.can_reach(0));
        assert!(!query.matches(&chess));
    }

    #[test]
    fn exact_reachability_follows_the_direction_in_which_home_pawns_disappear() {
        let start = Chess::default();
        let all_home = get_pawn_home(start.board());
        let before_e4 = PositionQuery::exact_from_fen(
            &Fen::from_position(start, EnPassantMode::Legal).to_string(),
        )
        .unwrap();
        let after_e4 = PositionQuery::exact_from_fen(
            "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
        )
        .unwrap();
        let PositionQuery::Exact(ExactData {
            pawn_home: e2_empty,
            ..
        }) = after_e4
        else {
            panic!("exact constructor must produce an exact query");
        };
        assert_ne!(all_home, e2_empty);

        // `is_reachable_by`: a game standing at these home pawns can still reach the query.
        assert!(after_e4.is_reachable_by(all_home));
        assert!(!before_e4.is_reachable_by(e2_empty));

        // `can_reach`: a game that ends with these home pawns can have passed the query.
        assert!(before_e4.can_reach(e2_empty));
        assert!(!after_e4.can_reach(all_home));
    }

    #[test]
    fn position_stats_filter_keeps_every_field_as_a_game_query() {
        let query = GameQuery::from(PositionStatsFilter {
            player1: Some(7),
            player2: Some(11),
            start_date: Some("2024.01.01".into()),
            include_unknown_results: Some(true),
        });
        assert_eq!(query.player1, Some(7));
        assert_eq!(query.player2, Some(11));
        assert_eq!(query.start_date.as_deref(), Some("2024.01.01"));
        assert_eq!(query.include_unknown_results, Some(true));
    }
}

#[cfg(all(test, unix))]
mod batch_tests {
    use super::*;

    fn fixture() -> (
        tempfile::TempDir,
        tauri::AppHandle<tauri::test::MockRuntime>,
        DatabaseHandle,
        std::path::PathBuf,
        Vec<String>,
    ) {
        let pgn = r#"[Event "Transposition A"]
[Result "1-0"]
[Date "2026.01.02"]

1. Nf3 Nf6 2. Nc3 Nc6 3. e4 e5 1-0

[Event "Transposition B"]
[Result "0-1"]

1. Nc3 Nc6 2. Nf3 Nf6 3. e4 d5 0-1

[Event "Repetition first continuation"]
[Result "1/2-1/2"]

1. Nf3 Nf6 2. Ng1 Ng8 3. e4 e5 1/2-1/2

[Event "Setup"]
[Result "1-0"]
[SetUp "1"]
[FEN "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1"]

1... e5 2. Nf3 1-0

[Event "Unknown"]
[Result "*"]

1. e4 c5 *

[Event "Pruned"]
[Result "0-1"]

1. d4 d5 2. c4 e6 0-1

[Event "Ends here"]
[Result "1-0"]

1. e4 1-0
"#;
        let (dir, app, handle, path) = imported_search_fixture::imported_search_database(pgn);
        let mut chess = Chess::default();
        let mut fens = vec![Fen::from_position(chess.clone(), EnPassantMode::Legal).to_string()];
        for san in ["Nf3", "Nf6", "Nc3", "Nc6", "e4"] {
            let m = SanPlus::from_ascii(san.as_bytes())
                .unwrap()
                .san
                .to_move(&chess)
                .unwrap();
            chess.play_unchecked(&m);
            fens.push(Fen::from_position(chess.clone(), EnPassantMode::Legal).to_string());
        }
        fens.push("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1".into());
        (dir, app, handle, path, fens)
    }

    pub(super) fn run_batch(
        app: &tauri::AppHandle<tauri::test::MockRuntime>,
        handle: &DatabaseHandle,
        fens: &[String],
        token: &CancellationToken,
    ) -> Result<Vec<PositionStatsForFen>, Error> {
        run_batch_filtered(app, handle, fens, None, token)
    }

    fn run_batch_filtered(
        app: &tauri::AppHandle<tauri::test::MockRuntime>,
        handle: &DatabaseHandle,
        fens: &[String],
        filter: Option<PositionStatsFilter>,
        token: &CancellationToken,
    ) -> Result<Vec<PositionStatsForFen>, Error> {
        super::imported_search_tests::run_batch_built(
            app,
            handle,
            fens,
            filter,
            IndexBuild::Allowed,
            token,
        )
    }

    fn sorted(mut stats: Vec<PositionStats>) -> serde_json::Value {
        stats.sort_by(|a, b| a.move_.cmp(&b.move_));
        serde_json::to_value(stats).unwrap()
    }

    #[test]
    fn batch_equals_single_search_with_transpositions_repetition_setup_unknown_pruning_and_terminal(
    ) {
        let (_dir, app, handle, _path, mut fens) = fixture();
        fens.push(fens[0].replace("0 1", "8 5"));
        let result = run_batch(&app, &handle, &fens, &CancellationToken::new()).unwrap();
        assert_eq!(result.len(), fens.len());
        // This fixture's only draw repeats the start before e4. Count its first Nf3 once.
        let first_continuation = result[0]
            .openings
            .iter()
            .find(|item| item.move_ == "Nf3")
            .unwrap();
        assert_eq!(first_continuation.draw, 1);
        assert!(result[0]
            .openings
            .iter()
            .filter(|item| item.move_ != "Nf3")
            .all(|item| item.draw == 0));
        let later_continuation = result[0]
            .openings
            .iter()
            .find(|item| item.move_ == "e4")
            .unwrap();
        assert_eq!(later_continuation.draw, 0);
        assert!(app
            .state::<AppState>()
            .search_cache
            .results
            .lock()
            .unwrap()
            .entries
            .values
            .is_empty());
        for (i, (fen, batch)) in fens.iter().zip(result).enumerate() {
            assert_eq!(&batch.fen, fen);
            let single = run_position_search(
                &app,
                &handle,
                exact_position_query(fen),
                &format!("single-{i}"),
            )
            .unwrap();
            assert_eq!(sorted(batch.openings), sorted(single.0), "{fen}");
        }
        let state = app.state::<AppState>();
        assert_eq!(
            state
                .search_cache
                .position_stats
                .lock()
                .unwrap()
                .entries
                .values
                .len(),
            fens.len() - 1
        );
        let e4 = run_batch(&app, &handle, &fens[6..7], &CancellationToken::new()).unwrap();
        assert!(e4[0]
            .openings
            .iter()
            .any(|item| item.move_ == "*" && item.white == 1));
        assert!(e4[0]
            .openings
            .iter()
            .all(|item| item.unknown == 0 && item.move_ != "c5"));
    }

    #[test]
    fn batch_distinguishes_castling_and_legal_en_passant_in_queries_and_cache() {
        let pgn = r#"[Event "With castling rights"]
[Result "1-0"]
[SetUp "1"]
[FEN "4k3/8/8/8/8/8/8/4K2R w K - 0 1"]

1. O-O 1-0

[Event "Without castling rights"]
[Result "0-1"]
[SetUp "1"]
[FEN "4k3/8/8/8/8/8/8/4K2R w - - 0 1"]

1. Rh2 0-1

[Event "With legal en passant"]
[Result "1-0"]
[SetUp "1"]
[FEN "4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2"]

2. exd6 1-0

[Event "Without en passant"]
[Result "0-1"]
[SetUp "1"]
[FEN "4k3/8/8/3pP3/8/8/8/4K3 w - - 0 2"]

2. e6 0-1
"#;
        let (_dir, app, handle, _path) = imported_search_fixture::imported_search_database(pgn);
        let state = app.state::<AppState>();
        let _instrument = tests::SearchInstrument::start();
        let token = CancellationToken::new();
        for (fens, moves) in [
            (
                [
                    "4k3/8/8/8/8/8/8/4K2R w K - 0 1",
                    "4k3/8/8/8/8/8/8/4K2R w - - 0 1",
                ],
                ["O-O", "Rh2"],
            ),
            (
                [
                    "4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2",
                    "4k3/8/8/3pP3/8/8/8/4K3 w - - 0 2",
                ],
                ["exd6", "e6"],
            ),
        ] {
            let fens = fens.map(str::to_owned);
            let assert_stats = |result: &PositionStatsForFen, index: usize| {
                assert_eq!(result.fen, fens[index]);
                assert_eq!(result.openings.len(), 1, "{}", result.fen);
                let item = &result.openings[0];
                assert_eq!(
                    (
                        item.move_.as_str(),
                        item.white,
                        item.draw,
                        item.black,
                        item.unknown
                    ),
                    (
                        moves[index],
                        i32::from(index == 0),
                        0,
                        i32::from(index == 1),
                        0
                    ),
                    "{}",
                    result.fen
                );
            };

            // Both identities must survive deduplication in the same cold batch.
            state.search_cache.clear();
            PROCESS_ENTRY_CALLS.store(0, Ordering::SeqCst);
            let result = run_batch(&app, &handle, &fens, &token).unwrap();
            assert_eq!(PROCESS_ENTRY_CALLS.swap(0, Ordering::SeqCst), 4);
            assert_eq!(result.len(), 2);
            for (index, stats) in result.iter().enumerate() {
                assert_stats(stats, index);
            }

            // Warming either identity alone must leave the other as a cache miss.
            for first in [0, 1] {
                state.search_cache.clear();
                for index in [first, 1 - first] {
                    let result = run_batch(&app, &handle, &fens[index..=index], &token).unwrap();
                    assert_eq!(PROCESS_ENTRY_CALLS.swap(0, Ordering::SeqCst), 4);
                    assert_stats(&result[0], index);
                }
                let cached = run_batch(&app, &handle, &fens, &token).unwrap();
                assert_eq!(PROCESS_ENTRY_CALLS.load(Ordering::SeqCst), 0);
                for (index, stats) in cached.iter().enumerate() {
                    assert_stats(stats, index);
                }
            }
        }
    }

    #[test]
    fn batch_work_bound_has_identical_entry_and_replay_counts_for_one_and_five_queries() {
        let (_dir, app, handle, _path, fens) = fixture();
        let state = app.state::<AppState>();
        let (_, index) = load_search_index(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            &handle,
        )
        .unwrap();
        let _instrument = tests::SearchInstrument::start();
        let mut previous = None;
        for k in [1, 5] {
            *state.search_cache.position_stats.lock().unwrap() = Default::default();
            PROCESS_ENTRY_CALLS.store(0, Ordering::SeqCst);
            MAINLINE_REPLAYS.lock().unwrap().clear();
            run_batch(&app, &handle, &fens[..k], &CancellationToken::new()).unwrap();
            let visits = PROCESS_ENTRY_CALLS.load(Ordering::SeqCst);
            let replays = MAINLINE_REPLAYS.lock().unwrap().clone();
            assert_eq!(visits, index.len());
            assert!(replays.values().all(|count| *count == 1));
            assert_eq!(replays.len(), 6);
            println!("coverage batch k={k}: entries={visits}, mainline_replays={}, max_replays_per_game={}", replays.values().sum::<usize>(), replays.values().max().unwrap());
            if let Some(previous) = &previous {
                assert_eq!(&replays, previous);
            }
            previous = Some(replays);
        }
    }

    #[test]
    fn batch_cache_hits_misses_revision_and_invalidation_keep_sample_cache_separate() {
        let (_dir, app, handle, path, fens) = fixture();
        let state = app.state::<AppState>();
        let _instrument = tests::SearchInstrument::start();
        let token = CancellationToken::new();
        run_batch(&app, &handle, &fens[..5], &token).unwrap();
        assert_eq!(PROCESS_ENTRY_CALLS.swap(0, Ordering::SeqCst), 7);
        run_batch(&app, &handle, &fens[..5], &token).unwrap();
        assert_eq!(PROCESS_ENTRY_CALLS.load(Ordering::SeqCst), 0);
        run_batch(&app, &handle, &fens[..6], &token).unwrap();
        assert_eq!(PROCESS_ENTRY_CALLS.swap(0, Ordering::SeqCst), 7);
        assert!(state
            .search_cache
            .results
            .lock()
            .unwrap()
            .entries
            .values
            .is_empty());
        let mut connection = SqliteConnection::establish(path.to_str().unwrap()).unwrap();
        connection
            .transaction::<_, Error, _>(|db| {
                super::super::bump_revision_in_transaction(db, &path, &token, |db| {
                    diesel::update(games::table)
                        .set(games::date.eq("2026.11.11"))
                        .execute(db)?;
                    Ok(())
                })
            })
            .unwrap();
        run_batch(&app, &handle, &fens[..6], &token).unwrap();
        assert_eq!(PROCESS_ENTRY_CALLS.swap(0, Ordering::SeqCst), 7);
        let target = super::super::resolve_database(
            &state.pgn_path_authority,
            &handle,
            PathOperation::DatabaseRead,
        )
        .unwrap();
        state.search_cache.invalidate_database(&target);
        assert!(state
            .search_cache
            .position_stats
            .lock()
            .unwrap()
            .entries
            .values
            .is_empty());
        run_batch(&app, &handle, &fens[..6], &token).unwrap();
        assert_eq!(PROCESS_ENTRY_CALLS.swap(0, Ordering::SeqCst), 7);
        state.search_cache.clear();
        assert!(state
            .search_cache
            .position_stats
            .lock()
            .unwrap()
            .entries
            .values
            .is_empty());
    }

    #[test]
    fn batch_errors_are_typed_and_never_publish_partial_statistics() {
        let (_dir, app, handle, _path, fens) = fixture();
        let _instrument = tests::SearchInstrument::start();
        let state = app.state::<AppState>();
        let cancelled = CancellationToken::new();
        cancelled.cancel();
        assert!(matches!(
            run_batch(&app, &handle, &fens, &cancelled),
            Err(Error::Cancellation)
        ));
        assert!(matches!(
            run_batch(
                &app,
                &handle,
                &["bad fen".into()],
                &CancellationToken::new()
            ),
            Err(Error::InvalidInput(_))
        ));
        CANCEL_AFTER_ENTRY.set(Some(1));
        assert!(matches!(
            run_batch(&app, &handle, &fens, &CancellationToken::new()),
            Err(Error::Cancellation)
        ));
        assert!(state
            .search_cache
            .position_stats
            .lock()
            .unwrap()
            .entries
            .values
            .is_empty());
        SEARCH_ENTRY_MOVES_OVERRIDE.set(Some(&[crate::db::encoding::NAG_MARKER, 1]));
        let batch = run_batch(&app, &handle, &fens[..1], &CancellationToken::new()).unwrap_err();
        SEARCH_ENTRY_MOVES_OVERRIDE.set(Some(&[crate::db::encoding::NAG_MARKER, 1]));
        let single = run_position_search(
            &app,
            &handle,
            exact_position_query(&fens[0]),
            "corrupt-single",
        )
        .err()
        .expect("corrupt candidate stream must fail single-position search");
        assert!(
            matches!(batch, Error::InvalidInput(ref message) if message.contains("invalid move stream"))
        );
        assert!(
            matches!(single, Error::InvalidInput(ref message) if message.contains("invalid move stream"))
        );
        assert!(state
            .search_cache
            .position_stats
            .lock()
            .unwrap()
            .entries
            .values
            .is_empty());
        assert!(state
            .search_cache
            .results
            .lock()
            .unwrap()
            .entries
            .values
            .is_empty());
    }

    #[test]
    fn filtered_batch_equals_single_search_for_players_dates_and_unknown_results() {
        use super::super::schema::players;

        let pgn = r#"[Event "Alice White Old"]
[White "Alice"]
[Black "Bob"]
[Date "2022.05.01"]
[Result "1-0"]

1. e4 e5 2. Nf3 Nc6 1-0

[Event "Alice White Recent"]
[White "Alice"]
[Black "Carol"]
[Date "2025.03.10"]
[Result "1-0"]

1. e4 c5 2. Nf3 d6 1-0

[Event "Alice White Unknown Recent"]
[White "Alice"]
[Black "Bob"]
[Date "2026.01.15"]
[Result "*"]

1. e4 e5 *

[Event "Alice White Terminal"]
[White "Alice"]
[Black "Bob"]
[Date "2026.02.20"]
[Result "1/2-1/2"]

1. e4 1/2-1/2

[Event "Alice White Undated"]
[White "Alice"]
[Black "Carol"]
[Date "????.??.??"]
[Result "0-1"]

1. d4 d5 0-1

[Event "Carol White vs Bob Black"]
[White "Carol"]
[Black "Bob"]
[Date "2025.07.04"]
[Result "0-1"]

1. e4 e5 2. Bc4 Nf6 0-1
"#;
        let (_dir, app, handle, path) = imported_search_fixture::imported_search_database(pgn);
        let mut connection = SqliteConnection::establish(path.to_str().unwrap()).unwrap();
        let player_id = |conn: &mut SqliteConnection, name: &str| -> i32 {
            players::table
                .select(players::id)
                .filter(players::name.eq(name))
                .first::<i32>(conn)
                .unwrap()
        };
        let alice = player_id(&mut connection, "Alice");
        let bob = player_id(&mut connection, "Bob");

        let fen_after = |moves: &[&str]| -> String {
            let mut chess = Chess::default();
            for san in moves {
                let m = SanPlus::from_ascii(san.as_bytes())
                    .unwrap()
                    .san
                    .to_move(&chess)
                    .unwrap();
                chess.play_unchecked(&m);
            }
            Fen::from_position(chess, EnPassantMode::Legal).to_string()
        };
        let fens = vec![
            fen_after(&[]),
            fen_after(&["e4"]),
            fen_after(&["e4", "e5"]),
            fen_after(&["h4", "h5"]),
        ];

        let filters = [
            PositionStatsFilter {
                player1: Some(alice),
                ..Default::default()
            },
            PositionStatsFilter {
                player2: Some(bob),
                ..Default::default()
            },
            PositionStatsFilter {
                start_date: Some("2025.01.01".into()),
                ..Default::default()
            },
            PositionStatsFilter {
                include_unknown_results: Some(true),
                ..Default::default()
            },
            PositionStatsFilter {
                player1: Some(alice),
                start_date: Some("2025.01.01".into()),
                include_unknown_results: Some(true),
                ..Default::default()
            },
            PositionStatsFilter {
                player2: Some(bob),
                start_date: Some("2025.01.01".into()),
                include_unknown_results: Some(true),
                ..Default::default()
            },
        ];

        let token = CancellationToken::new();
        for (filter_index, filter) in filters.iter().enumerate() {
            let batch =
                run_batch_filtered(&app, &handle, &fens, Some(filter.clone()), &token).unwrap();
            assert_eq!(batch.len(), fens.len());
            assert!(batch[3].openings.is_empty(), "unreached FEN must be empty");
            for (i, (fen, item)) in fens.iter().zip(batch).enumerate() {
                assert_eq!(&item.fen, fen);
                let mut query = GameQuery::from(filter.clone());
                query.position = Some(PositionQueryJs {
                    fen: fen.clone(),
                    type_: "exact".into(),
                });
                let single = run_position_search(
                    &app,
                    &handle,
                    query,
                    &format!("filtered-{filter_index}-{i}"),
                )
                .unwrap();
                assert_eq!(sorted(item.openings), sorted(single.0), "{filter:?} {fen}");
            }
        }

        // Verify "*" row, unknown count, last_played and year_counts directly on the combined filter.
        let combined = run_batch_filtered(
            &app,
            &handle,
            &fens[1..2],
            Some(PositionStatsFilter {
                player1: Some(alice),
                start_date: Some("2025.01.01".into()),
                include_unknown_results: Some(true),
                ..Default::default()
            }),
            &token,
        )
        .unwrap();
        let after_e4 = &combined[0].openings;
        let terminal = after_e4.iter().find(|row| row.move_ == "*").unwrap();
        assert_eq!(terminal.draw, 1);
        assert_eq!(terminal.last_played.as_deref(), Some("2026.02.20"));
        assert_eq!(
            terminal.year_counts,
            vec![YearCount {
                year: 2026,
                count: 1
            }]
        );
        let e5_row = after_e4.iter().find(|row| row.move_ == "e5").unwrap();
        assert_eq!(e5_row.unknown, 1);
        assert_eq!(e5_row.white, 0);
        assert_eq!(e5_row.last_played.as_deref(), Some("2026.01.15"));
        assert_eq!(
            e5_row.year_counts,
            vec![YearCount {
                year: 2026,
                count: 1
            }]
        );
    }

    #[test]
    fn filtered_batch_bypasses_cache_and_empty_filter_uses_cache() {
        let (_dir, app, handle, _path, fens) = fixture();
        let state = app.state::<AppState>();
        let _instrument = tests::SearchInstrument::start();
        let token = CancellationToken::new();
        let filtered = PositionStatsFilter {
            start_date: Some("2026.01.01".into()),
            ..Default::default()
        };

        // Cold cache: a filtered request scans and leaves position_stats cache empty.
        PROCESS_ENTRY_CALLS.store(0, Ordering::SeqCst);
        let filtered_cold =
            run_batch_filtered(&app, &handle, &fens[..1], Some(filtered.clone()), &token).unwrap();
        assert_eq!(PROCESS_ENTRY_CALLS.swap(0, Ordering::SeqCst), 7);
        assert!(state
            .search_cache
            .position_stats
            .lock()
            .unwrap()
            .entries
            .values
            .is_empty());

        // Unfiltered request returns unfiltered counts and populates the cache.
        let unfiltered_before = run_batch(&app, &handle, &fens[..1], &token).unwrap();
        assert_eq!(PROCESS_ENTRY_CALLS.swap(0, Ordering::SeqCst), 7);
        assert_ne!(
            sorted(filtered_cold[0].openings.clone()),
            sorted(unfiltered_before[0].openings.clone())
        );
        assert_eq!(
            state
                .search_cache
                .position_stats
                .lock()
                .unwrap()
                .entries
                .values
                .len(),
            1
        );

        // Warm cache: a filtered request ignores the cache and returns filtered counts.
        let filtered_warm =
            run_batch_filtered(&app, &handle, &fens[..1], Some(filtered), &token).unwrap();
        assert_eq!(PROCESS_ENTRY_CALLS.swap(0, Ordering::SeqCst), 7);
        assert_eq!(
            sorted(filtered_warm[0].openings.clone()),
            sorted(filtered_cold[0].openings.clone())
        );

        // Unfiltered request after filtered request still gets unfiltered cached counts.
        let unfiltered_after = run_batch(&app, &handle, &fens[..1], &token).unwrap();
        assert_eq!(PROCESS_ENTRY_CALLS.load(Ordering::SeqCst), 0);
        assert_eq!(
            sorted(unfiltered_after[0].openings.clone()),
            sorted(unfiltered_before[0].openings.clone())
        );

        // An all-empty filter (all None or include_unknown_results = false) behaves like no filter.
        for empty in [
            PositionStatsFilter::default(),
            PositionStatsFilter {
                include_unknown_results: Some(false),
                ..Default::default()
            },
        ] {
            let hit =
                run_batch_filtered(&app, &handle, &fens[..1], Some(empty.clone()), &token).unwrap();
            assert_eq!(PROCESS_ENTRY_CALLS.load(Ordering::SeqCst), 0);
            assert_eq!(
                sorted(hit[0].openings.clone()),
                sorted(unfiltered_before[0].openings.clone())
            );

            state.search_cache.clear();
            let filled =
                run_batch_filtered(&app, &handle, &fens[..1], Some(empty), &token).unwrap();
            assert_eq!(PROCESS_ENTRY_CALLS.swap(0, Ordering::SeqCst), 7);
            assert_eq!(
                sorted(filled[0].openings.clone()),
                sorted(unfiltered_before[0].openings.clone())
            );
            assert_eq!(
                state
                    .search_cache
                    .position_stats
                    .lock()
                    .unwrap()
                    .entries
                    .values
                    .len(),
                1
            );
        }
    }

    #[test]
    fn filtered_batch_cancellation_stays_typed() {
        let (_dir, app, handle, _path, fens) = fixture();
        let state = app.state::<AppState>();
        let filter = Some(PositionStatsFilter {
            include_unknown_results: Some(true),
            ..Default::default()
        });
        let cancelled = CancellationToken::new();
        cancelled.cancel();
        assert!(matches!(
            run_batch_filtered(&app, &handle, &fens, filter.clone(), &cancelled),
            Err(Error::Cancellation)
        ));
        CANCEL_AFTER_ENTRY.set(Some(1));
        assert!(matches!(
            run_batch_filtered(&app, &handle, &fens, filter, &CancellationToken::new()),
            Err(Error::Cancellation)
        ));
        assert!(state
            .search_cache
            .position_stats
            .lock()
            .unwrap()
            .entries
            .values
            .is_empty());
    }

    #[test]
    fn position_stats_filter_deserializes_camel_case_and_rejects_unknown_or_snake_case() {
        let empty: PositionStatsFilter = serde_json::from_value(serde_json::json!({})).unwrap();
        assert!(empty.is_empty());

        let false_only: PositionStatsFilter =
            serde_json::from_value(serde_json::json!({ "includeUnknownResults": false })).unwrap();
        assert!(false_only.is_empty());

        let full: PositionStatsFilter = serde_json::from_value(serde_json::json!({
            "player1": 7,
            "player2": 11,
            "startDate": "2024.01.01",
            "includeUnknownResults": true
        }))
        .unwrap();
        assert!(!full.is_empty());
        assert_eq!(full.player1, Some(7));
        assert_eq!(full.player2, Some(11));
        assert_eq!(full.start_date.as_deref(), Some("2024.01.01"));
        assert_eq!(full.include_unknown_results, Some(true));

        for invalid in [
            serde_json::json!({ "unknownField": 1 }),
            serde_json::json!({ "endDate": "2025.01.01" }),
            serde_json::json!({ "start_date": "2024.01.01" }),
            serde_json::json!({ "include_unknown_results": true }),
        ] {
            assert!(
                serde_json::from_value::<PositionStatsFilter>(invalid.clone()).is_err(),
                "must refuse {invalid}"
            );
        }
    }

    #[test]
    fn batch_working_memory_does_not_grow_with_a_table_per_unreached_position() {
        let (_dir, app, handle, _path, _fens) = fixture();
        let state = app.state::<AppState>();
        // Warm the index outside the measured scope so we only measure batch working memory.
        let _ = load_search_index(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            &handle,
        )
        .unwrap();

        // Build 2,000 distinct legal positions that no game in the fixture reaches:
        // kings on a1/h8 with one white pawn and one black pawn on distinct squares of ranks 3..=6.
        let mut unreached = Vec::with_capacity(1_984);
        for wp in 0..32usize {
            for bp in 0..32usize {
                if wp == bp {
                    continue;
                }
                for side in ['w', 'b'] {
                    let mut rows = String::from("7k/8/");
                    for rank in (0..4usize).rev() {
                        let mut empty = 0usize;
                        for file in 0..8usize {
                            let sq = rank * 8 + file;
                            let piece = if sq == wp {
                                Some('P')
                            } else if sq == bp {
                                Some('p')
                            } else {
                                None
                            };
                            if let Some(ch) = piece {
                                if empty > 0 {
                                    rows.push(char::from(b'0' + empty as u8));
                                    empty = 0;
                                }
                                rows.push(ch);
                            } else {
                                empty += 1;
                            }
                        }
                        if empty > 0 {
                            rows.push(char::from(b'0' + empty as u8));
                        }
                        rows.push('/');
                    }
                    rows.push_str("8/K7 ");
                    rows.push(side);
                    rows.push_str(" - - 0 1");
                    unreached.push(rows);
                }
            }
        }

        // Measured legitimate working memory for 1,984 unreached positions is 1,557,104 B
        // (~785 B/position, filtered) and 1,622,183 B (~818 B/position, unfiltered) for
        // fens, input_keys, unique, misses, queries and ReplayQueries.
        const LEGIT_BATCH_BYTES_PER_POSITION: usize = 1_024;
        // Measured live_at_end for 1,984 unreached filtered positions is 157,792 B
        // (~80 B/position for PositionStatsForFen { fen, openings: Vec::new() }).
        const RESULT_BYTES_PER_POSITION: usize = 256;

        let (single_map, single_table_bytes) =
            super::super::allocation_probe::measure(DashMap::<String, PositionStats>::new);
        drop(single_map);
        let pre_change_bytes =
            unreached.len() * (LEGIT_BATCH_BYTES_PER_POSITION + single_table_bytes);
        let threshold = unreached.len() * (LEGIT_BATCH_BYTES_PER_POSITION + single_table_bytes / 2);
        super::super::allocation_probe::assert_detects_owned_collection(
            pre_change_bytes,
            threshold,
        );

        let pool = rayon::ThreadPoolBuilder::new()
            .num_threads(1)
            .build()
            .unwrap();
        let token = CancellationToken::new();
        for filter in [
            Some(PositionStatsFilter {
                include_unknown_results: Some(true),
                ..Default::default()
            }),
            None,
        ] {
            state.search_cache.clear();
            let (result, measurement) = pool.install(|| {
                super::super::allocation_probe::measure_with_live(|| {
                    run_batch_filtered(&app, &handle, &unreached, filter.clone(), &token)
                })
            });
            let result = result.unwrap();
            assert_eq!(result.len(), unreached.len());
            assert!(result.iter().all(|item| item.openings.is_empty()));
            let working_memory = measurement.working_memory();
            assert!(
                working_memory < threshold,
                "batch working memory {working_memory} bytes (peak {}, live_at_end {}) for {} unreached positions (filter={filter:?}) exceeded threshold {threshold} (single={single_table_bytes})",
                measurement.peak,
                measurement.live_at_end,
                unreached.len()
            );
            if filter.is_some() {
                let retained_bound = unreached.len() * RESULT_BYTES_PER_POSITION;
                assert!(
                    measurement.live_at_end < retained_bound,
                    "filtered batch retained {} bytes for {} unreached positions, exceeding {retained_bound}",
                    measurement.live_at_end,
                    unreached.len()
                );
            }
        }
    }

    /// A search that builds an index holds its permit for a minute or more; the file freshness
    /// checks on `BLOCKING_GATEWAY` have a 2 s deadline.
    #[tokio::test]
    async fn position_searches_do_not_take_the_permits_of_short_work() {
        use crate::infra::blocking::{
            tests::park_gateway_holders, BLOCKING_GATEWAY, BLOCKING_GATEWAY_PERMITS,
        };
        let (_dir, app, handle, _path, fens) = fixture();
        let state = app.state::<AppState>();
        let token = CancellationToken::new();
        let search = |id: &str| {
            position_stats_for_operation(
                &state,
                app.clone(),
                id.into(),
                handle.clone(),
                fens[0].clone(),
                None,
                IndexBuild::Allowed,
                &token,
            )
        };
        let deadline = std::time::Duration::from_secs(5);

        let (scans, scan_workers) =
            park_gateway_holders(&DATABASE_SCAN_BLOCKING_GATEWAY, BLOCKING_GATEWAY_PERMITS).await;
        tokio::time::timeout(deadline, BLOCKING_GATEWAY.spawn(|| Ok(())))
            .await
            .expect("short work must not wait for database scans")
            .unwrap();
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(200), search("waiting"))
                .await
                .is_err(),
            "a search must wait for a database scan permit"
        );
        drop(scans);
        for worker in scan_workers {
            worker.await.unwrap().unwrap();
        }

        let (short, short_workers) =
            park_gateway_holders(&BLOCKING_GATEWAY, BLOCKING_GATEWAY_PERMITS).await;
        tokio::time::timeout(deadline, search("running"))
            .await
            .expect("a search must not need a short-work permit")
            .unwrap();
        drop(short);
        for worker in short_workers {
            worker.await.unwrap().unwrap();
        }
    }

    #[tokio::test]
    async fn the_native_entry_answers_one_position_like_the_batch_under_its_callers_token() {
        let (_dir, app, handle, _path, fens) = fixture();
        let state = app.state::<AppState>();
        let permits = state.new_request.available_permits();
        let progress = |id: &str| state.progress_state.get(id).unwrap().map(|item| item.state);
        let token = CancellationToken::new();
        let found = position_stats_for_operation(
            &state,
            app.clone(),
            "coach:turn".into(),
            handle.clone(),
            fens[0].clone(),
            None,
            IndexBuild::Allowed,
            &token,
        )
        .await
        .unwrap();
        let batch = run_batch(&app, &handle, &fens[..1], &token).unwrap();
        assert!(!found.is_empty());
        assert_eq!(sorted(found), sorted(batch[0].openings.clone()));
        assert_eq!(progress("coach:turn"), Some(ProgressState::Succeeded));
        assert_eq!(state.new_request.available_permits(), permits);

        // A caller whose operation is over is refused before any work, its progress job ends,
        // and nothing is held.
        let stopped = CancellationToken::new();
        stopped.cancel();
        let refused = position_stats_for_operation(
            &state,
            app.clone(),
            "coach:stopped".into(),
            handle.clone(),
            fens[0].clone(),
            None,
            IndexBuild::Allowed,
            &stopped,
        )
        .await;
        assert!(matches!(refused, Err(Error::Cancellation)));
        assert_eq!(progress("coach:stopped"), Some(ProgressState::Cancelled));
        assert_eq!(state.new_request.available_permits(), permits);

        // A position that cannot be read is the search's typed refusal, not an empty answer.
        let invalid = position_stats_for_operation(
            &state,
            app.clone(),
            "coach:invalid".into(),
            handle,
            "bad fen".into(),
            None,
            IndexBuild::Allowed,
            &token,
        )
        .await;
        assert!(matches!(invalid, Err(Error::InvalidInput(_))));
        assert_eq!(progress("coach:invalid"), Some(ProgressState::Failed));
    }

    #[test]
    fn position_stats_cache_enforces_entry_and_byte_limits_with_lru_reuse() {
        let (_dir, app, handle, _path, fens) = fixture();
        run_batch(&app, &handle, &fens[..1], &CancellationToken::new()).unwrap();
        let state = app.state::<AppState>();
        let base = state
            .search_cache
            .position_stats
            .lock()
            .unwrap()
            .entries
            .values
            .keys()
            .next()
            .unwrap()
            .clone();
        state.search_cache.clear();
        let key = |revision: usize| {
            let mut key = base.clone();
            key.identity.source.revision = revision as u64;
            key
        };
        for revision in 0..crate::search_cache::POSITION_STATS_CACHE_CAPACITY {
            state
                .search_cache
                .insert_position_stats(key(revision), vec![]);
        }
        assert!(state.search_cache.get_position_stats(&key(0)).is_some());
        state.search_cache.insert_position_stats(
            key(crate::search_cache::POSITION_STATS_CACHE_CAPACITY),
            vec![],
        );
        assert!(state.search_cache.get_position_stats(&key(0)).is_some());
        assert!(state.search_cache.get_position_stats(&key(1)).is_none());
        state.search_cache.clear();
        let stats = |bytes| {
            vec![PositionStats {
                move_: "x".repeat(bytes),
                white: 0,
                draw: 0,
                black: 0,
                unknown: 0,
                last_played: None,
                year_counts: vec![],
                recent: vec![],
                rating_bands: Vec::new(),
            }]
        };
        state.search_cache.insert_position_stats(
            key(0),
            stats(crate::search_cache::POSITION_STATS_CACHE_MAX_BYTES),
        );
        assert!(state.search_cache.get_position_stats(&key(0)).is_none());
        state.search_cache.insert_position_stats(
            key(1),
            stats(crate::search_cache::POSITION_STATS_CACHE_MAX_BYTES / 2),
        );
        state.search_cache.insert_position_stats(
            key(2),
            stats(crate::search_cache::POSITION_STATS_CACHE_MAX_BYTES / 2),
        );
        assert!(state.search_cache.get_position_stats(&key(1)).is_none());
        assert!(state.search_cache.get_position_stats(&key(2)).is_some());
        // Replacing a large entry must release its old weight before another insert.
        state.search_cache.insert_position_stats(key(2), vec![]);
        state.search_cache.insert_position_stats(
            key(3),
            stats(crate::search_cache::POSITION_STATS_CACHE_MAX_BYTES / 2),
        );
        assert!(state.search_cache.get_position_stats(&key(2)).is_some());
        assert!(state.search_cache.get_position_stats(&key(3)).is_some());
        let target = super::super::resolve_database(
            &state.pgn_path_authority,
            &handle,
            PathOperation::DatabaseRead,
        )
        .unwrap();
        state.search_cache.invalidate_database(&target);
        assert_eq!(state.search_cache.position_stats.lock().unwrap().bytes, 0);
        state.search_cache.insert_position_stats(
            key(4),
            stats(crate::search_cache::POSITION_STATS_CACHE_MAX_BYTES / 2),
        );
        assert!(state.search_cache.get_position_stats(&key(4)).is_some());
        state.search_cache.clear();
        assert_eq!(state.search_cache.position_stats.lock().unwrap().bytes, 0);
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn position_search_query_rejects_unused_fields_and_converts_all_filters() {
        use serde_json::json;

        for invalid in [
            json!({ "options": null }),
            json!({ "playerName": "Carlsen" }),
        ] {
            assert!(serde_json::from_value::<PositionSearchQuery>(invalid)
                .unwrap_err()
                .to_string()
                .contains("unknown field"));
        }
        let query: PositionSearchQuery = serde_json::from_value(json!({
            "player1": 1, "player2": 2,
            "startDate": "2020.01.01", "endDate": "2026.12.31",
            "range1": [1000, 2000], "range2": [1500, 2500],
            "position": { "fen": "startpos", "type_": "exact" },
            "wantedResult": "draw", "timeClasses": ["rapid"],
            "includeUnknownResults": false, "sampleOrder": "date",
            "siteTimeControls": { "lichess": ["600+5"], "chessCom": [], "other": [""] },
            "readOnly": true
        }))
        .unwrap();
        // The index policy travels beside the query, never in what a result is cached under.
        assert_eq!(query.read_only, Some(true));
        let expected = GameQuery {
            player1: Some(1),
            player2: Some(2),
            start_date: Some("2020.01.01".into()),
            end_date: Some("2026.12.31".into()),
            range1: Some((1000, 2000)),
            range2: Some((1500, 2500)),
            position: Some(PositionQueryJs {
                fen: "startpos".into(),
                type_: "exact".into(),
            }),
            wanted_result: Some("draw".into()),
            time_classes: Some(vec![ReviewTimeClass::Rapid]),
            include_unknown_results: Some(false),
            sample_order: Some(SampleOrder::Date),
            site_time_controls: Some(SiteTimeControls {
                lichess: vec!["600+5".into()],
                chess_com: Vec::new(),
                other: vec![String::new()],
            }),
            ..GameQuery::default()
        };
        assert_eq!(GameQuery::from(query), expected);
    }

    use crate::infra::keyed_locks::KeyedLockLease;
    use crate::{
        db::{
            get_material_count,
            models::NewGame,
            ops::{create_event, create_game, create_player, create_site},
            SearchIndexChunk,
        },
        infra::fs::set_test_atomic_file_injector,
    };
    use diesel::connection::SimpleConnection;
    use diesel::Connection;
    use parking_lot::Mutex as ParkingMutex;
    use shakmaty::FromSetup;
    use std::{hash::Hash, path::PathBuf, sync::Arc};
    use tempfile::TempDir;

    fn loader_test_case(
        operations: Vec<PathOperation>,
    ) -> (
        TempDir,
        tauri::AppHandle<tauri::test::MockRuntime>,
        DatabaseHandle,
        PathBuf,
    ) {
        super::super::schema_database_case("search", operations)
    }

    fn preferred_loader_test_case() -> (
        TempDir,
        tauri::AppHandle<tauri::test::MockRuntime>,
        DatabaseHandle,
        PathBuf,
    ) {
        let (dir, app, handle, database, _target, _source) =
            super::descriptor_identity_tests::preferred_sidecar_test_case(
                "search",
                vec![PathOperation::DatabaseRead],
                SearchIndexChunk {
                    entries: vec![crate::db::SearchGameEntry {
                        id: 1,
                        white_id: 0,
                        black_id: 0,
                        date: None,
                        result: GameResult::Draw,
                        pawn_home: 0,
                        white_material: 0,
                        black_material: 0,
                        white_elo: 0,
                        black_elo: 0,
                        fen: None,
                        moves: vec![],
                        time_classes: crate::db::time_class::NO_CLUE_TIME_CLASSES,
                    }],
                },
            );
        (dir, app, handle, database)
    }

    fn load_preferred_after_probe(
        app: &tauri::AppHandle<tauri::test::MockRuntime>,
        handle: &DatabaseHandle,
        hook: impl FnOnce() + 'static,
    ) -> Result<(SearchIndexIdentity, MmapSearchIndex), Error> {
        AFTER_FAST_IDENTITY_PROBE_HOOK.with(|slot| {
            *slot.borrow_mut() = Some(Box::new(hook));
        });
        let state = app.state::<AppState>();
        load_search_index_cancellable(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            handle,
            &CancellationToken::new(),
        )
    }

    #[test]
    fn search_index_loader_fast_path_does_not_wait_for_generation_lock() {
        let (_dir, app, handle, database) = preferred_loader_test_case();
        let state = app.state::<AppState>();
        let target = DatabaseFileTarget::for_test_path(&database).unwrap();
        let generation_lease = state.search_cache.generation_lock(&target);
        let _generation_guard = generation_lease.lock();
        let cancellation = CancellationToken::new();
        let timer_token = cancellation.clone();
        let (timer_sender, timer_receiver) = std::sync::mpsc::channel::<()>();
        let timer = std::thread::spawn(move || {
            if matches!(
                timer_receiver.recv_timeout(std::time::Duration::from_secs(2)),
                Err(std::sync::mpsc::RecvTimeoutError::Timeout)
            ) {
                timer_token.cancel();
            }
        });
        let result = load_search_index_cancellable(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            &handle,
            &cancellation,
        );
        drop(timer_sender);
        timer.join().unwrap();
        let (_, index) = result.unwrap();
        assert_eq!(index.get_entry_ref(0).unwrap().id, 1);
        assert_eq!(state.search_cache.cached_index_count(), 1);
    }

    #[test]
    fn search_index_loader_same_database_invalidation_returns_mapping_uncached() {
        let (_dir, app, handle, database) = preferred_loader_test_case();
        let cache = Arc::clone(&app.state::<AppState>().search_cache);
        let (_, index) = load_preferred_after_probe(&app, &handle, move || {
            cache.invalidate_database(&DatabaseFileTarget::for_test_path(&database).unwrap());
        })
        .unwrap();
        assert_eq!(index.get_entry_ref(0).unwrap().id, 1);
        assert_eq!(app.state::<AppState>().search_cache.cached_index_count(), 0);
    }

    #[test]
    fn search_index_loader_without_invalidation_caches_mapping() {
        let (_dir, app, handle, _database) = preferred_loader_test_case();
        let (_, index) = load_preferred_after_probe(&app, &handle, || {}).unwrap();
        assert_eq!(index.get_entry_ref(0).unwrap().id, 1);
        assert_eq!(app.state::<AppState>().search_cache.cached_index_count(), 1);
    }

    #[test]
    fn queries_reuse_validation_until_invalidation_sidecar_change_or_revision_change() {
        let (_dir, app, handle, database) = position_search_database();
        mount_progress_test_events(&app);
        let validations = Arc::new(AtomicUsize::new(0));
        let observed = Arc::clone(&validations);
        let _observer = super::super::search_index::MoveValidationObserver::install(move |_| {
            observed.fetch_add(1, Ordering::SeqCst);
        });
        let query = exact_position_query(STARTING_FEN);
        let first = run_position_search(&app, &handle, query.clone(), "validation-first").unwrap();
        assert_eq!(validations.load(Ordering::SeqCst), 1);

        // A different query forces the search loop as well as the loader to run.
        let other = exact_position_query(AFTER_D4_FEN);
        let empty = run_position_search(&app, &handle, other, "validation-other").unwrap();
        assert!(empty.0.is_empty());
        assert_eq!(validations.load(Ordering::SeqCst), 1);
        let cached =
            run_position_search(&app, &handle, query.clone(), "validation-cached").unwrap();
        assert_eq!(
            serde_json::to_value(&first).unwrap(),
            serde_json::to_value(&cached).unwrap()
        );
        assert_eq!(validations.load(Ordering::SeqCst), 1);

        let state = app.state::<AppState>();
        let target = DatabaseFileTarget::for_test_path(&database).unwrap();
        state.search_cache.invalidate_database(&target);
        let after =
            run_position_search(&app, &handle, query.clone(), "validation-invalidated").unwrap();
        assert_eq!(validations.load(Ordering::SeqCst), 2);
        assert_eq!(
            serde_json::to_value(&first).unwrap(),
            serde_json::to_value(&after).unwrap()
        );

        // Atomic replacement preserves the archived provenance, but changes the
        // sidecar descriptor identity and must still trigger full validation.
        let sidecar = get_index_path(&database);
        let replacement = database.with_extension("replacement");
        std::fs::write(&replacement, std::fs::read(&sidecar).unwrap()).unwrap();
        std::fs::rename(replacement, &sidecar).unwrap();
        run_position_search(&app, &handle, query.clone(), "validation-replaced").unwrap();
        assert_eq!(validations.load(Ordering::SeqCst), 3);

        let mut db = SqliteConnection::establish(database.to_str().unwrap()).unwrap();
        db.transaction::<_, Error, _>(|db| {
            super::super::bump_revision_in_transaction(
                db,
                &database,
                &CancellationToken::new(),
                |db| {
                    insert_white_win_e4_e5(db);
                    Ok(())
                },
            )
        })
        .unwrap();
        let revised = run_position_search(&app, &handle, query, "validation-revised").unwrap();
        assert!(validations.load(Ordering::SeqCst) > 3);
        assert_eq!(counted_games(&revised), 2);
    }

    #[test]
    fn invalidation_after_probe_bypasses_an_already_cached_mapping() {
        let (_dir, app, handle, database) = preferred_loader_test_case();
        let validations = Arc::new(AtomicUsize::new(0));
        let observed = Arc::clone(&validations);
        let _observer = super::super::search_index::MoveValidationObserver::install(move |_| {
            observed.fetch_add(1, Ordering::SeqCst);
        });
        let state = app.state::<AppState>();
        load_search_index(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            &handle,
        )
        .unwrap();
        let cache = Arc::clone(&state.search_cache);
        load_preferred_after_probe(&app, &handle, move || {
            cache.invalidate_database(&DatabaseFileTarget::for_test_path(&database).unwrap());
        })
        .unwrap();
        assert_eq!(validations.load(Ordering::SeqCst), 2);
        assert_eq!(state.search_cache.cached_index_count(), 0);
    }

    #[test]
    fn search_index_loader_other_database_invalidation_returns_mapping_uncached() {
        let (dir, app, handle, _database) = preferred_loader_test_case();
        let other = dir.path().join("other.db3");
        std::fs::write(&other, b"other database").unwrap();
        let cache = Arc::clone(&app.state::<AppState>().search_cache);
        // The counter is global: another database's invalidation costs one uncached load.
        let (_, index) = load_preferred_after_probe(&app, &handle, move || {
            cache.invalidate_database(&DatabaseFileTarget::for_test_path(&other).unwrap());
        })
        .unwrap();
        assert_eq!(index.get_entry_ref(0).unwrap().id, 1);
        assert_eq!(app.state::<AppState>().search_cache.cached_index_count(), 0);
    }

    #[test]
    fn search_index_loader_database_removed_after_probe_returns_mapping_uncached_after_invalidation(
    ) {
        let (_dir, app, handle, database) = preferred_loader_test_case();
        let sidecar = get_index_path(&database);
        let cache = Arc::clone(&app.state::<AppState>().search_cache);
        let result = load_preferred_after_probe(&app, &handle, move || {
            cache.invalidate_database(&DatabaseFileTarget::for_test_path(&database).unwrap());
            std::fs::remove_file(&database).unwrap();
        });
        assert!(sidecar.exists());
        let (_, index) = result
            .expect("database removed after probe must return its mapping after invalidation");
        assert_eq!(index.get_entry_ref(0).unwrap().id, 1);
        assert_eq!(app.state::<AppState>().search_cache.cached_index_count(), 0);
    }

    #[test]
    fn search_index_loader_database_removed_after_probe_caches_mapping_but_next_load_fails() {
        let (_dir, app, handle, database) = preferred_loader_test_case();
        let sidecar = get_index_path(&database);
        let result = load_preferred_after_probe(&app, &handle, move || {
            std::fs::remove_file(&database).unwrap();
        });
        assert!(sidecar.exists());
        let (identity, index) = result
            .expect("database removed after probe must return its mapping without invalidation");
        assert_eq!(index.get_entry_ref(0).unwrap().id, 1);
        let state = app.state::<AppState>();
        assert_eq!(state.search_cache.cached_index_count(), 1);
        assert!(state.search_cache.get_index(&identity).is_some());
        assert!(load_search_index_cancellable(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            &handle,
            &CancellationToken::new(),
        )
        .is_err());
    }

    struct CacheEvictionProbe {
        cache: Arc<SearchCache>,
        identity: SearchIndexIdentity,
        observed: AtomicBool,
    }

    impl crate::infra::fs::AtomicWriterInjector for CacheEvictionProbe {
        fn inject(&self, point: crate::infra::fs::AtomicFileFaultPoint) -> std::io::Result<()> {
            if point == crate::infra::fs::AtomicFileFaultPoint::TempfileCreate {
                if self.cache.get_index(&self.identity).is_some() {
                    return Err(std::io::Error::other(
                        "search index cache was not invalidated before replacement",
                    ));
                }
                self.observed.store(true, Ordering::SeqCst);
            }
            Ok(())
        }
    }

    #[test]
    fn search_commands_resolve_with_their_own_operation() {
        let (_dir, app, handle, _database) = loader_test_case(vec![PathOperation::DatabaseRead]);
        mount_progress_test_events(&app);
        let state = app.state::<AppState>();
        let progress = JobProgress::new(app.clone(), "matrix-search".into()).unwrap();
        let permit = state.new_request.clone().try_acquire_owned().unwrap();
        let _ = super::super::take_resolve_database_operations();
        let result = search_position_blocking(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            permit,
            progress.lease(),
            app.clone(),
            handle,
            GameQuery::new(),
            IndexBuild::Allowed,
            &CancellationToken::new(),
            None,
        );
        let recorded = super::super::take_resolve_database_operations();
        assert_eq!(recorded.first(), Some(&PathOperation::DatabaseRead));
        assert!(matches!(
            result,
            Err(Error::InvalidInput(message))
                if message == "workspace entry does not permit this operation"
        ));

        let (_dir, app, handle, _database) = loader_test_case(vec![PathOperation::DatabaseRead]);
        let state = app.state::<AppState>();
        let _ = super::super::take_resolve_database_operations();
        let result = is_position_in_db_cancellable(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            &handle,
            &GameQuery::new(),
            None,
            &CancellationToken::new(),
        );
        let recorded = super::super::take_resolve_database_operations();
        assert_eq!(recorded.first(), Some(&PathOperation::DatabaseRead));
        assert!(matches!(
            result,
            Err(Error::InvalidInput(message))
                if message == "workspace entry does not permit this operation"
        ));

        let (_dir, app, handle, _database) = loader_test_case(vec![
            PathOperation::DatabaseRead,
            PathOperation::DatabaseMutate,
        ]);
        let state = app.state::<AppState>();
        let _ = super::super::take_resolve_database_operations();
        load_search_index_cancellable(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            &handle,
            &CancellationToken::new(),
        )
        .unwrap();
        assert_eq!(
            super::super::take_resolve_database_operations(),
            vec![
                PathOperation::DatabaseRead,
                PathOperation::DatabaseRead,
                PathOperation::DatabaseMutate,
                PathOperation::DatabaseMutate,
                PathOperation::DatabaseRead,
            ]
        );

        let (_dir, app, handle, _database) = loader_test_case(vec![PathOperation::DatabaseRead]);
        let state = app.state::<AppState>();
        let _ = super::super::take_resolve_database_operations();
        let result = load_search_index_cancellable(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            &handle,
            &CancellationToken::new(),
        );
        assert_eq!(
            super::super::take_resolve_database_operations(),
            vec![
                PathOperation::DatabaseRead,
                PathOperation::DatabaseRead,
                PathOperation::DatabaseMutate,
            ]
        );
        assert!(matches!(
            result,
            Err(Error::InvalidInput(message))
                if message == "workspace entry does not permit this operation"
        ));
    }

    fn loader_source(
        app: &tauri::AppHandle<tauri::test::MockRuntime>,
        database: &std::path::Path,
    ) -> IndexSource {
        IndexSource::from_database_identity(
            &app.state::<AppState>()
                .database_repository
                .database_identity(&crate::db::test_target(database))
                .unwrap(),
        )
        .unwrap()
    }

    #[test]
    fn search_index_database_read_only_loads_valid_preferred_sidecar() {
        let (_dir, app, handle, database) = loader_test_case(vec![PathOperation::DatabaseRead]);
        SearchIndexChunk::default()
            .write_to_with_source(get_index_path(&database), loader_source(&app, &database))
            .unwrap()
            .expect_durable();

        let loaded = {
            let state = app.state::<AppState>();
            load_search_index(
                &state.pgn_path_authority,
                &state.database_repository,
                &state.search_cache,
                &handle,
            )
        };
        assert!(loaded.is_ok());
    }

    #[test]
    fn a_loaded_index_is_not_served_after_the_database_changes_in_place() {
        let (_dir, app, handle, database) = loader_test_case(vec![PathOperation::DatabaseRead]);
        SearchIndexChunk::default()
            .write_to_with_source(get_index_path(&database), loader_source(&app, &database))
            .unwrap()
            .expect_durable();
        let state = app.state::<AppState>();
        let load = || {
            load_search_index(
                &state.pgn_path_authority,
                &state.database_repository,
                &state.search_cache,
                &handle,
            )
        };
        let (identity, _index) = load().unwrap();
        assert!(state.search_cache.get_index(&identity).is_some());

        // Same inode, new freshness: the sidecar and the cached index now describe
        // an earlier state. A read-only load must re-probe and refuse them, which
        // surfaces as the generation path's missing Mutate permission.
        // Any mtime other than the one just probed; the epoch is never a fresh file's.
        let stale_mtime = std::time::UNIX_EPOCH;
        std::fs::OpenOptions::new()
            .write(true)
            .open(&database)
            .unwrap()
            .set_modified(stale_mtime)
            .unwrap();
        assert!(matches!(
            load(),
            Err(Error::InvalidInput(message))
                if message == "workspace entry does not permit this operation"
        ));
    }

    /// Closing the last pooled connection moves the WAL into the database file. That changes the
    /// file's modification time but no game, so it must not cost a second index build.
    #[test]
    fn an_index_built_over_pending_wal_writes_stays_valid_after_their_checkpoint() {
        let (_dir, app, handle, database) = loader_test_case(vec![
            PathOperation::DatabaseRead,
            PathOperation::DatabaseMutate,
        ]);
        let mut writer = SqliteConnection::establish(database.to_str().unwrap()).unwrap();
        writer
            .batch_execute(
                "PRAGMA journal_mode=WAL; PRAGMA wal_checkpoint(TRUNCATE);
                 CREATE TABLE PendingWrite (value INTEGER);",
            )
            .unwrap();
        // Distinct from any later write's time, whatever the filesystem's clock resolution.
        let before_build = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000_000);
        std::fs::OpenOptions::new()
            .write(true)
            .open(&database)
            .unwrap()
            .set_modified(before_build)
            .unwrap();
        let state = app.state::<AppState>();
        load_search_index(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            &handle,
        )
        .unwrap();

        writer
            .batch_execute("PRAGMA wal_checkpoint(TRUNCATE);")
            .unwrap();
        assert_ne!(
            std::fs::metadata(&database).unwrap().modified().unwrap(),
            before_build,
            "the pending write must have reached the database file"
        );
        let reloaded = load_search_index_with_build(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            &handle,
            &CancellationToken::new(),
            IndexBuild::Refused,
            &|| Ok(()),
        );
        assert!(reloaded.is_ok(), "{:?}", reloaded.err());
    }

    #[test]
    fn search_index_database_read_only_never_generates() {
        let (_missing_dir, missing_app, missing_handle, missing_database) =
            loader_test_case(vec![PathOperation::DatabaseRead]);
        let result = {
            let state = missing_app.state::<AppState>();
            load_search_index(
                &state.pgn_path_authority,
                &state.database_repository,
                &state.search_cache,
                &missing_handle,
            )
        };
        assert!(matches!(result, Err(Error::InvalidInput(_))));
        assert!(!get_index_path(&missing_database).exists());
    }

    #[test]
    fn search_index_generation_parent_sync_loads_committed_index() {
        let (_dir, app, handle, database) = loader_test_case(vec![
            PathOperation::DatabaseRead,
            PathOperation::DatabaseMutate,
        ]);
        set_test_atomic_file_injector(Some(Arc::new(crate::infra::fs::ParentSyncFault(
            "injected parent sync failure",
        ))));
        let result = {
            let state = app.state::<AppState>();
            load_search_index(
                &state.pgn_path_authority,
                &state.database_repository,
                &state.search_cache,
                &handle,
            )
        };
        set_test_atomic_file_injector(None);

        if let Err(error) = result {
            panic!("{error:?}");
        }
        assert!(get_index_path(&database).exists());
    }

    #[test]
    fn old_search_index_version_is_regenerated_when_mutation_is_authorized() {
        let (_dir, app, handle, database) = loader_test_case(vec![
            PathOperation::DatabaseRead,
            PathOperation::DatabaseMutate,
        ]);
        let path = get_index_path(&database);
        let mut old_header = vec![0_u8; 32];
        old_header[..4].copy_from_slice(b"ECSI");
        old_header[4..8].copy_from_slice(&6_u32.to_le_bytes());
        std::fs::write(&path, old_header).unwrap();

        let loaded = {
            let state = app.state::<AppState>();
            load_search_index(
                &state.pgn_path_authority,
                &state.database_repository,
                &state.search_cache,
                &handle,
            )
        }
        .unwrap();
        assert_eq!(loaded.1.len(), 0);
        assert!(MmapSearchIndex::open(path).is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn operational_search_index_open_error_propagates() {
        let (_dir, app, handle, database) = loader_test_case(vec![PathOperation::DatabaseRead]);
        std::fs::create_dir(get_index_path(&database)).unwrap();

        let result = {
            let state = app.state::<AppState>();
            load_search_index(
                &state.pgn_path_authority,
                &state.database_repository,
                &state.search_cache,
                &handle,
            )
        };
        // The loader refuses a non-regular sidecar at open instead of failing later in mmap;
        // this pins propagation, not the error variant.
        assert!(matches!(result, Err(Error::InvalidInput(_))));
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_search_index_is_rejected_without_modifying_target() {
        use std::os::unix::fs::symlink;

        let (_dir, app, handle, database) = loader_test_case(vec![
            PathOperation::DatabaseRead,
            PathOperation::DatabaseMutate,
        ]);
        let outside = database.with_file_name("outside.ecsi");
        std::fs::write(&outside, b"outside").unwrap();
        symlink(&outside, get_index_path(&database)).unwrap();

        let state = app.state::<AppState>();
        let target = super::super::resolve_database(
            &state.pgn_path_authority,
            &handle,
            PathOperation::DatabaseRead,
        )
        .unwrap();
        let db_identity = state
            .database_repository
            .database_identity_expected(&target, target.identity(), None)
            .unwrap();
        let expected_source = IndexSource::from_database_identity(&db_identity).unwrap();
        let result =
            open_valid_preferred(&target, &expected_source, &CancellationToken::new(), None);
        assert!(matches!(result, Ok(None)), "{result:?}");
        assert_eq!(std::fs::read(&outside).unwrap(), b"outside");
    }

    /// Before 2.0 the index of `games.db3` was `games.ecsi`, in formats this reader refuses.
    #[test]
    fn a_file_under_the_pre_2_0_index_name_is_ignored_and_a_new_index_is_generated() {
        let (_dir, app, handle, database) = loader_test_case(vec![
            PathOperation::DatabaseRead,
            PathOperation::DatabaseMutate,
        ]);
        let old = database.with_extension("ecsi");
        let old_bytes = [b"ECSI".as_slice(), &4_u32.to_le_bytes(), &[0; 64]].concat();
        std::fs::write(&old, &old_bytes).unwrap();
        let state = app.state::<AppState>();
        load_search_index(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            &handle,
        )
        .unwrap();
        assert_eq!(std::fs::read(&old).unwrap(), old_bytes);
        assert!(MmapSearchIndex::open(get_index_path(&database)).is_ok());
    }

    #[test]
    fn search_index_generation_evicts_cache_before_replacement() {
        let (_dir, app, handle, database) = loader_test_case(vec![
            PathOperation::DatabaseRead,
            PathOperation::DatabaseMutate,
        ]);
        let state = app.state::<AppState>();
        let target = super::super::resolve_database(
            &state.pgn_path_authority,
            &handle,
            PathOperation::DatabaseRead,
        )
        .unwrap();
        let db_identity = state
            .database_repository
            .database_identity_expected(&target, target.identity(), None)
            .unwrap();
        let source = IndexSource::from_database_identity(&db_identity).unwrap();
        let preferred = get_index_path(&database);
        SearchIndexChunk::default()
            .write_to_with_source(&preferred, source.clone())
            .unwrap()
            .expect_durable();
        let identity = SearchIndexIdentity::for_test_database(&database, source).unwrap();
        let index = MmapSearchIndex::open(&preferred).unwrap();
        state
            .search_cache
            .insert_index(
                identity.clone(),
                index,
                state.search_cache.invalidation_snapshot(),
            )
            .unwrap();
        std::fs::remove_file(&preferred).unwrap();

        let probe = Arc::new(CacheEvictionProbe {
            cache: Arc::clone(&state.search_cache),
            identity,
            observed: AtomicBool::new(false),
        });
        set_test_atomic_file_injector(Some(probe.clone()));
        let result = load_search_index(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            &handle,
        );
        set_test_atomic_file_injector(None);

        assert!(result.is_ok());
        assert!(probe.observed.load(Ordering::SeqCst));
    }

    #[test]
    fn search_index_loader_uses_fd_relative_authority_boundaries() {
        let source = include_str!("search.rs");
        let production = source
            .split("#[cfg(all(test, unix))]\nmod tests {")
            .next()
            .unwrap();
        let loader = production
            .split("pub(crate) fn load_search_index_cancellable(")
            .nth(1)
            .unwrap()
            .split("pub(crate) fn open_valid_preferred(")
            .next()
            .unwrap();
        assert!(loader.contains("resolve_database("));
        assert!(!loader.contains("canonicalize("));
        assert!(!loader.contains("database_path("));
        assert!(!loader.contains("workspace_entry_path("));
        assert!(!loader.contains("let database"));
        assert!(loader
            .contains("cache_loaded_index(\n            search_cache,\n            identity,"));
        assert!(loader.contains("generation_lock(&read_target)"));
        assert!(loader.contains("let generation_object = read_target.identity()"));
        assert!(!loader.contains("atomic_replace(&"));
        assert!(!loader.contains("std::fs::remove_file"));
    }

    #[test]
    fn generation_lock_recovers_after_a_panicking_owner() {
        let (_dir, app, handle, database) = loader_test_case(vec![PathOperation::DatabaseRead]);
        let target = DatabaseFileTarget::for_test_path(&database).unwrap();
        let state = app.state::<AppState>();
        let lock = state.search_cache.generation_lock(&target);
        let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _guard = lock.lock();
            panic!("poison the search cache generation lock");
        }));
        assert!(panicked.is_err());

        let result = {
            let state = app.state::<AppState>();
            load_search_index(
                &state.pgn_path_authority,
                &state.database_repository,
                &state.search_cache,
                &handle,
            )
        };
        assert!(!matches!(result, Err(Error::Conflict(ref message)) if message.contains("lock")));
    }

    #[test]
    fn collision_lock_recovers_after_a_panicking_owner() {
        let (_dir, app, handle, database) = loader_test_case(vec![PathOperation::DatabaseRead]);
        let query = GameQuery::new();
        let target = DatabaseFileTarget::for_test_path(&database).unwrap();
        let state = app.state::<AppState>();
        let lock = state.search_cache.collision_lock(query.clone(), &target);
        let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _guard = lock.lock();
            panic!("poison the search cache collision lock");
        }));
        assert!(panicked.is_err());

        let result = {
            let state = app.state::<AppState>();
            is_position_in_db(
                &state.pgn_path_authority,
                &state.database_repository,
                &state.search_cache,
                &handle,
                &query,
            )
        };
        assert!(!matches!(result, Err(Error::Conflict(ref message)) if message.contains("lock")));
    }

    fn collision_lease_for_cache(
        cache: &SearchCache,
        (query, database): (GameQuery, (u64, u64)),
    ) -> KeyedLockLease<'_, (GameQuery, (u64, u64)), ParkingMutex<()>> {
        cache.collisions.lease((query, database))
    }

    fn generation_lease_for_cache(
        cache: &SearchCache,
        database: (u64, u64),
    ) -> KeyedLockLease<'_, (u64, u64), ParkingMutex<()>> {
        cache.generation_locks.lease(database)
    }

    fn assert_search_lock_wait_cancels<K>(
        cache: &SearchCache,
        key: K,
        lease_for_cache: for<'a> fn(&'a SearchCache, K) -> KeyedLockLease<'a, K, ParkingMutex<()>>,
    ) where
        K: Clone + Eq + Hash + Send + Sync,
    {
        let holder_lease = lease_for_cache(cache, key.clone());
        let held_guard = holder_lease.lock();
        let worker_observer_lease = lease_for_cache(cache, key.clone());
        let observer = worker_observer_lease.observe_wait();
        let cancellation = CancellationToken::new();
        let worker_cancellation = cancellation.clone();
        let (done_tx, done_rx) = std::sync::mpsc::sync_channel(1);

        std::thread::scope(|scope| {
            let worker_key = key.clone();
            let worker = scope.spawn(move || {
                let worker_lease = lease_for_cache(cache, worker_key);
                let result = worker_lease
                    .lock_cancellable(&worker_cancellation)
                    .map(|_guard| ());
                let _ = done_tx.send(result);
            });

            observer
                .recv_timeout(std::time::Duration::from_secs(5))
                .expect("worker must reach an active contended lock wait");
            cancellation.cancel();
            assert!(matches!(
                done_rx
                    .recv_timeout(std::time::Duration::from_secs(5))
                    .expect("cancellation must end the active wait"),
                Err(Error::Cancellation)
            ));
            assert!(
                holder_lease.try_lock().is_none(),
                "holder remains locked during cancellation"
            );
            drop(held_guard);
            worker.join().expect("cancelled worker must finish");
        });
    }

    #[test]
    fn production_generation_and_collision_lock_waits_cancel_while_contended() {
        let (_dir, app, _handle, database) = loader_test_case(vec![PathOperation::DatabaseRead]);
        let state = app.state::<AppState>();
        let cache = state.search_cache.as_ref();
        assert_search_lock_wait_cancels(
            cache,
            DatabaseFileTarget::for_test_path(&database)
                .unwrap()
                .identity(),
            generation_lease_for_cache,
        );
        assert_search_lock_wait_cancels(
            cache,
            (
                GameQuery::new(),
                DatabaseFileTarget::for_test_path(&database)
                    .unwrap()
                    .identity(),
            ),
            collision_lease_for_cache,
        );
    }

    fn grant_alias(
        app: &tauri::AppHandle<tauri::test::MockRuntime>,
        alias: &std::path::Path,
    ) -> DatabaseHandle {
        let state = app.state::<AppState>();
        let mut guard = state.pgn_path_authority.raw_for_test().lock().unwrap();
        let commit = guard.as_mut().unwrap().grant_persistent_file_for_test(
            alias,
            "alias",
            vec![PathOperation::DatabaseRead, PathOperation::DatabaseMutate],
        );
        DatabaseHandle::new(commit.id)
    }

    #[test]
    fn generation_integration_waits_on_the_hard_link_object() {
        let (dir, app, _handle, database) = loader_test_case(vec![PathOperation::DatabaseRead]);
        let original = DatabaseFileTarget::for_test_path(&database).unwrap();
        let alias = dir.path().join("alias.db3");
        std::fs::hard_link(&database, &alias).unwrap();
        let handle = grant_alias(&app, &alias);
        let state = app.state::<AppState>();
        let holder = state.search_cache.generation_lock(&original);
        let held = holder.lock();
        let observer = holder.observe_wait();
        let cancellation = CancellationToken::new();
        std::thread::scope(|scope| {
            let worker = scope.spawn(|| {
                load_search_index_cancellable(
                    &state.pgn_path_authority,
                    &state.database_repository,
                    &state.search_cache,
                    &handle,
                    &cancellation,
                )
            });
            let waiting = observer.recv_timeout(std::time::Duration::from_secs(5));
            cancellation.cancel();
            let result = worker.join().unwrap();
            assert!(
                waiting.is_ok(),
                "hard-link generation must wait on the original object lease: {result:?}"
            );
            assert!(matches!(result, Err(Error::Cancellation)));
        });
        assert!(!get_index_path(&alias).exists());
        drop(held);
        drop(holder);
        assert_eq!(state.search_cache.generation_locks.len(), 0);
    }

    #[test]
    fn presence_collision_integration_waits_on_the_hard_link_object() {
        assert_collision_integration_waits_on_the_hard_link_object(false);
    }

    #[test]
    fn position_search_collision_integration_waits_on_the_hard_link_object() {
        assert_collision_integration_waits_on_the_hard_link_object(true);
    }

    fn assert_collision_integration_waits_on_the_hard_link_object(position_search: bool) {
        // JobProgress emits through the same registry mounted by the application.
        let (dir, app, _handle, database) = loader_test_case(vec![PathOperation::DatabaseRead]);
        let original = DatabaseFileTarget::for_test_path(&database).unwrap();
        let alias = dir.path().join("alias.db3");
        std::fs::hard_link(&database, &alias).unwrap();
        let handle = grant_alias(&app, &alias);
        let state = app.state::<AppState>();
        mount_progress_test_events(&app);
        let query = GameQuery::new();
        let holder = state.search_cache.collision_lock(query.clone(), &original);
        let held = holder.lock();
        let observer = holder.observe_wait();
        let cancellation = CancellationToken::new();
        std::thread::scope(|scope| {
            let worker = scope.spawn(|| {
                if position_search {
                    let progress = JobProgress::new(app.clone(), "alias-search".into()).unwrap();
                    search_position_blocking(
                        &state.pgn_path_authority,
                        &state.database_repository,
                        &state.search_cache,
                        state.new_request.clone().try_acquire_owned().unwrap(),
                        progress.lease(),
                        app.clone(),
                        handle.clone(),
                        query.clone(),
                        IndexBuild::Allowed,
                        &cancellation,
                        None,
                    )
                    .map(|_| ())
                } else {
                    is_position_in_db_cancellable(
                        &state.pgn_path_authority,
                        &state.database_repository,
                        &state.search_cache,
                        &handle,
                        &query,
                        None,
                        &cancellation,
                    )
                    .map(|_| ())
                }
            });
            let waiting = observer.recv_timeout(std::time::Duration::from_secs(5));
            cancellation.cancel();
            let result = worker.join().unwrap();
            assert!(waiting.is_ok(), "collision integration {position_search} must wait on the original object lease: {result:?}");
            assert!(matches!(result, Err(Error::Cancellation)));
        });
        drop(held);
        drop(holder);
        assert_eq!(state.search_cache.collisions.len(), 0);
    }

    #[test]
    fn changed_database_after_generation_wait_is_rejected_without_publication() {
        // Authority refuses the replacement before the object-agreement guards.
        // This integration proves rejection and no publication, not those guards.
        let (dir, app, handle, database) = loader_test_case(vec![
            PathOperation::DatabaseRead,
            PathOperation::DatabaseMutate,
        ]);
        let original = DatabaseFileTarget::for_test_path(&database).unwrap();
        let state = app.state::<AppState>();
        let holder = state.search_cache.generation_lock(&original);
        let held = holder.lock();
        let observer = holder.observe_wait();
        std::thread::scope(|scope| {
            let worker = scope.spawn(|| {
                load_search_index(
                    &state.pgn_path_authority,
                    &state.database_repository,
                    &state.search_cache,
                    &handle,
                )
            });
            let waiting = observer.recv_timeout(std::time::Duration::from_secs(5));
            if waiting.is_ok() {
                std::fs::rename(&database, dir.path().join("old.db3")).unwrap();
                std::fs::write(&database, b"replacement").unwrap();
            }
            drop(held);
            let result = worker.join().unwrap();
            assert!(waiting.is_ok(), "loader must reach generation wait");
            assert!(
                result.is_err(),
                "changed target after wait must be rejected"
            );
        });
        assert!(!get_index_path(&database).exists());
        assert_eq!(state.search_cache.cached_index_count(), 0);
        assert!(state
            .search_cache
            .results
            .lock()
            .unwrap()
            .entries
            .values
            .is_empty());
        drop(holder);
        assert_eq!(state.search_cache.generation_locks.len(), 0);
    }

    fn assert_partial_match(fen1: &str, fen2: &str) {
        let query = PositionQuery::partial_from_fen(fen1).unwrap();
        let fen = Fen::from_ascii(fen2.as_bytes()).unwrap();
        let chess = Chess::from_setup(fen.into_setup(), shakmaty::CastlingMode::Chess960).unwrap();
        assert!(query.matches(&chess));
    }

    fn assert_partial_no_match(fen1: &str, fen2: &str) {
        let query = PositionQuery::partial_from_fen(fen1).unwrap();
        let fen = Fen::from_ascii(fen2.as_bytes()).unwrap();
        let chess = Chess::from_setup(fen.into_setup(), shakmaty::CastlingMode::Chess960).unwrap();
        assert!(!query.matches(&chess));
    }

    #[test]
    fn exact_matches() {
        let query = PositionQuery::exact_from_fen(
            "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        )
        .unwrap();
        let chess = Chess::default();
        assert!(query.matches(&chess));
    }

    #[test]
    fn empty_matches_anything() {
        assert_partial_match(
            "8/8/8/8/8/8/8/8 w - - 0 1",
            "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        );
    }

    #[test]
    fn correct_partial_match() {
        assert_partial_match(
            "8/8/8/8/8/8/8/6N1 w - - 0 1",
            "3k4/8/8/8/8/4P3/3PKP2/6N1 w - - 0 1",
        );
    }

    #[test]
    fn partial_match_requires_the_piece_colour_on_each_specified_square() {
        assert_partial_no_match(
            "8/8/8/8/8/8/8/6N1 w - - 0 1",
            "3k4/8/8/8/8/4P3/3PKP2/6n1 w - - 0 1",
        );
        assert_partial_no_match(
            "8/8/8/8/8/8/8/6n1 w - - 0 1",
            "3k4/8/8/8/8/4p3/3PKP2/6N1 w - - 0 1",
        );
    }

    #[test]
    fn partial_match_accepts_extra_unspecified_pieces_of_either_colour() {
        assert_partial_match(
            "8/8/8/8/8/8/8/6N1 w - - 0 1",
            "3k4/8/8/8/8/4p3/3PKP2/6N1 w - - 0 1",
        );
    }

    #[test]
    #[should_panic]
    fn fail_partial_match() {
        assert_partial_match(
            "8/8/8/8/8/8/8/6N1 w - - 0 1",
            "3k4/8/8/8/8/4P3/3PKP2/7N w - - 0 1",
        );
        assert_partial_match(
            "8/8/8/8/8/8/8/6N1 w - - 0 1",
            "3k4/8/8/8/8/4P3/3PKP2/6n1 w - - 0 1",
        );
    }

    #[test]
    fn correct_exact_is_reachable() {
        let query =
            PositionQuery::exact_from_fen("rnbqkb1r/pppp1ppp/5n2/4p3/4P3/2N5/PPPP1PPP/R1BQKBNR")
                .unwrap();
        let chess = Chess::default();
        assert!(query.is_reachable_by(get_pawn_home(chess.board())));
    }

    #[test]
    fn correct_partial_is_reachable() {
        let query = PositionQuery::partial_from_fen("8/8/8/8/8/8/8/8").unwrap();
        let chess = Chess::default();
        assert!(query.is_reachable_by(get_pawn_home(chess.board())));
    }

    #[test]
    fn correct_partial_can_reach() {
        let query = PositionQuery::partial_from_fen("8/8/8/8/8/8/8/8").unwrap();
        let chess = Chess::default();
        assert!(query.can_reach(get_pawn_home(chess.board())));
    }

    #[test]
    fn get_move_after_exact_match_test() {
        let game = vec![12, 12]; // 1. e4 e5

        let query = PositionQuery::exact_from_fen(
            "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        )
        .unwrap();
        let result =
            get_move_after_match(1, &game, &None, &query, &CancellationToken::new()).unwrap();
        assert_eq!(result, Some("e4".to_string()));

        let query = PositionQuery::exact_from_fen(
            "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1",
        )
        .unwrap();
        let result =
            get_move_after_match(1, &game, &None, &query, &CancellationToken::new()).unwrap();
        assert_eq!(result, Some("e5".to_string()));

        let query = PositionQuery::exact_from_fen(
            "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2",
        )
        .unwrap();
        let result =
            get_move_after_match(1, &game, &None, &query, &CancellationToken::new()).unwrap();
        assert_eq!(result, Some("*".to_string()));
    }

    #[test]
    fn exact_match_rights_regression() {
        let mut chess = Chess::default();
        chess.play_unchecked(
            &SanPlus::from_ascii(b"e4")
                .unwrap()
                .san
                .to_move(&chess)
                .unwrap(),
        );
        chess.play_unchecked(
            &SanPlus::from_ascii(b"e5")
                .unwrap()
                .san
                .to_move(&chess)
                .unwrap(),
        );

        // Correct match
        let query = PositionQuery::exact_from_fen(
            "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
        )
        .unwrap();
        assert!(query.matches(&chess));

        // Missing castling right
        let query = PositionQuery::exact_from_fen(
            "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w Qkq - 0 2",
        )
        .unwrap();
        assert!(!query.matches(&chess));

        // Wrong side to move
        let query = PositionQuery::exact_from_fen(
            "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 2",
        )
        .unwrap();
        assert!(!query.matches(&chess));

        // Let's create an en passant scenario
        let mut chess2 = Chess::default();
        for san in ["e4", "e5", "d4", "exd4", "e5", "f5"] {
            chess2.play_unchecked(
                &SanPlus::from_ascii(san.as_bytes())
                    .unwrap()
                    .san
                    .to_move(&chess2)
                    .unwrap(),
            );
        }

        // Correct ep square f6
        let query = PositionQuery::exact_from_fen(
            "rnbqkbnr/pppp2pp/8/4Pp2/3p4/8/PPP2PPP/RNBQKBNR w KQkq f6 0 4",
        )
        .unwrap();
        assert!(query.matches(&chess2));

        // Missing ep square
        let query = PositionQuery::exact_from_fen(
            "rnbqkbnr/pppp2pp/8/4Pp2/3p4/8/PPP2PPP/RNBQKBNR w KQkq - 0 4",
        )
        .unwrap();
        assert!(!query.matches(&chess2));
    }

    #[test]
    fn get_move_after_partial_match_test() {
        let game = vec![12, 12]; // 1. e4 e5

        let query = PositionQuery::partial_from_fen("8/pppppppp/8/8/8/8/PPPPPPPP/8").unwrap();
        let result =
            get_move_after_match(1, &game, &None, &query, &CancellationToken::new()).unwrap();
        assert_eq!(result, Some("e4".to_string()));
    }

    #[test]
    fn invalid_position_query_discriminant_is_an_input_error() {
        let error = convert_position_query(PositionQueryJs {
            fen: "8/8/8/8/8/8/8/8 w - - 0 1".into(),
            type_: "surprise".into(),
        })
        .unwrap_err();
        assert!(matches!(error, Error::InvalidInput(_)));
    }

    #[test]
    fn invalid_result_filter_is_an_input_error() {
        assert!(matches!(
            parse_wanted_result(Some("anything")),
            Err(Error::InvalidInput(_))
        ));
    }

    #[test]
    fn result_filter_maps_every_supported_value_and_absence() {
        assert_eq!(parse_wanted_result(None).unwrap(), None);
        assert_eq!(parse_wanted_result(Some("any")).unwrap(), None);
        assert_eq!(
            parse_wanted_result(Some("whitewon")).unwrap(),
            Some(GameResult::WhiteWin)
        );
        assert_eq!(
            parse_wanted_result(Some("blackwon")).unwrap(),
            Some(GameResult::BlackWin)
        );
        assert_eq!(
            parse_wanted_result(Some("draw")).unwrap(),
            Some(GameResult::Draw)
        );
    }

    #[test]
    fn pawn_home_reachability_rejects_a_required_home_pawn_that_is_absent() {
        assert!(!is_end_reachable(0b0001, 0));
        assert!(is_end_reachable(0b0001, 0b0011));
    }

    #[test]
    fn promotion_material_is_not_pruned_as_unreachable() {
        let query = PositionQuery::exact_from_fen("7k/Q7/8/8/8/8/8/4K3 w - - 0 1").unwrap();
        assert!(query.is_reachable_by(0));
    }

    #[test]
    fn bounded_date_queries_exclude_unknown_dates() {
        assert!(!matches_date(None, Some("2024.01.01"), None));
        assert!(!matches_date(None, None, Some("2024.12.31")));
        assert!(matches_date(
            Some("2024.06.01"),
            Some("2024.01.01"),
            Some("2024.12.31")
        ));
        assert!(!matches_date(Some("2023.12.31"), Some("2024.01.01"), None));
    }

    #[test]
    fn corrupt_game_stream_is_reported_with_game_context() {
        let query = PositionQuery::exact_from_fen(
            "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        )
        .unwrap();
        let error = get_move_after_match(42, &[252, 1], &None, &query, &CancellationToken::new())
            .unwrap_err();
        assert!(error.to_string().contains("game 42"));
    }

    #[test]
    fn search_progress_percent_handles_zero_game_searches() {
        assert_eq!(search_progress_percent(0, 0), 0.0);
        assert_eq!(search_progress_percent(7, 0), 0.0);
        assert_eq!(search_progress_percent(0, 200), 0.0);
        assert_eq!(search_progress_percent(50, 200), 25.0);
        assert_eq!(search_progress_percent(200, 200), 100.0);
    }

    #[tokio::test]
    async fn search_cancellation_while_queued_for_request_semaphore_never_admits_work() {
        let semaphore = Arc::new(tokio::sync::Semaphore::new(1));
        let held = semaphore.clone().acquire_owned().await.unwrap();
        let cancellation = CancellationToken::new();
        let worker_token = cancellation.clone();
        let worker_semaphore = Arc::clone(&semaphore);
        let queued =
            tokio::spawn(
                async move { acquire_search_request(worker_semaphore, &worker_token).await },
            );
        tokio::task::yield_now().await;
        cancellation.cancel();
        assert!(matches!(
            tokio::time::timeout(std::time::Duration::from_secs(1), queued)
                .await
                .unwrap()
                .unwrap(),
            Err(Error::Cancellation)
        ));
        assert_eq!(semaphore.available_permits(), 0);
        drop(held);
    }

    fn progress_test_app() -> tauri::AppHandle<tauri::test::MockRuntime> {
        let app = tauri::test::mock_app();
        // The store emits a typed Specta event, so the mock app needs the same
        // event registry the real application mounts in `main.rs`.
        mount_progress_test_events(&app);
        app.manage(AppState::default());
        app.handle().clone()
    }

    #[test]
    fn search_progress_is_visible_through_the_shared_store() {
        let app = progress_test_app();
        let progress = JobProgress::new(app.clone(), "tab-1".into()).unwrap();

        let store = &app.state::<AppState>().progress_state;
        assert_eq!(
            store.get("tab-1").unwrap().unwrap().state,
            ProgressState::Running
        );

        let _ = update_progress_with_state(
            &app.state::<AppState>().progress_state,
            &app,
            &progress.lease(),
            search_progress_percent(50, 200),
            ProgressState::Running,
        );
        assert_eq!(store.get("tab-1").unwrap().unwrap().progress, 25.0);

        progress.complete(ProgressState::Succeeded);
        let item = store.get("tab-1").unwrap().unwrap();
        assert_eq!(item.state, ProgressState::Succeeded);
        assert_eq!(item.progress, 100.0);

        // Dropping after a terminal transition must not reopen the entry as cancelled.
        drop(progress);
        assert_eq!(
            store.get("tab-1").unwrap().unwrap().state,
            ProgressState::Succeeded
        );
    }

    #[test]
    fn abandoned_search_is_cancelled_on_drop() {
        let app = progress_test_app();
        let progress = JobProgress::new(app.clone(), "tab-2".into()).unwrap();
        let _ = update_progress_with_state(
            &app.state::<AppState>().progress_state,
            &app,
            &progress.lease(),
            search_progress_percent(10, 100),
            ProgressState::Running,
        );
        drop(progress);

        let store = &app.state::<AppState>().progress_state;
        let item = store.get("tab-2").unwrap().unwrap();
        assert_eq!(item.state, ProgressState::Cancelled);
        assert!(item.finished);
    }

    #[test]
    fn search_cancellation_emits_exactly_one_cancelled_terminal_and_never_failed() {
        use tauri_specta::Event as _;

        let app = progress_test_app();
        let frames = Arc::new(std::sync::Mutex::new(Vec::new()));
        let captured = Arc::clone(&frames);
        crate::progress::ProgressEvent::listen(&app, move |event| {
            captured.lock().unwrap().push(event.payload);
        });
        let progress = JobProgress::new(app, "cancelled-search".into()).unwrap();
        progress.complete(ProgressState::Cancelled);
        drop(progress);
        let frames = frames.lock().unwrap();
        assert_eq!(
            frames
                .iter()
                .filter(|frame| frame.state == ProgressState::Cancelled && frame.finished)
                .count(),
            1
        );
        assert!(!frames
            .iter()
            .any(|frame| frame.state == ProgressState::Failed));
    }

    #[test]
    fn search_position_production_core_cancels_during_index_sql_without_cache_publication() {
        let (_dir, app, handle, database) = loader_test_case(vec![
            PathOperation::DatabaseRead,
            PathOperation::DatabaseMutate,
        ]);
        mount_progress_test_events(&app);
        let state = app.state::<AppState>();
        let progress = JobProgress::new(app.clone(), "held-search".into()).unwrap();
        let permit = state.new_request.clone().try_acquire_owned().unwrap();
        let cancellation = CancellationToken::new();
        let checkpoints =
            crate::db::sqlite_cancellation::cancel_on_callback(cancellation.clone(), 2);
        let result = search_position_blocking(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            permit,
            progress.lease(),
            app.clone(),
            handle,
            GameQuery::new(),
            IndexBuild::Allowed,
            &cancellation,
            None,
        );
        assert!(matches!(result, Err(Error::Cancellation)));
        assert!(checkpoints.load(Ordering::SeqCst) >= 2);
        assert!(!get_index_path(&database).exists());
        assert!(state
            .search_cache
            .results
            .lock()
            .unwrap()
            .entries
            .values
            .is_empty());
    }

    #[test]
    fn search_position_cancels_during_post_sql_normalization_without_cache_publication() {
        let (_dir, app, handle, _database) = position_search_database();
        mount_progress_test_events(&app);
        let state = app.state::<AppState>();
        let progress = JobProgress::new(app.clone(), "normalization-search".into()).unwrap();
        let permit = state.new_request.clone().try_acquire_owned().unwrap();
        let cancellation = CancellationToken::new();
        crate::db::encoding::cancel_decode_after_checkpoints(cancellation.clone(), 2);
        let result = search_position_blocking(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            permit,
            progress.lease(),
            app.clone(),
            handle,
            exact_position_query(STARTING_FEN),
            IndexBuild::Allowed,
            &cancellation,
            None,
        );
        assert!(matches!(result, Err(Error::Cancellation)));
        assert!(state
            .search_cache
            .results
            .lock()
            .unwrap()
            .entries
            .values
            .is_empty());
    }

    #[tokio::test]
    async fn novelty_core_observes_analysis_cancellation_after_engine_exit() {
        let (_dir, app, handle, database) = position_search_database();
        let state = app.state::<AppState>();
        let cancellation = CancellationToken::new();
        let checkpoints =
            crate::db::sqlite_cancellation::cancel_on_callback(cancellation.clone(), 2);
        let permit = state.new_request.clone().try_acquire_owned().unwrap();

        // analyze_game_core has already retired its engine before it calls this
        // production novelty helper. Cancellation must still reach the real
        // index-generation SQL scope and suppress every cache publication.
        let result = crate::chess::novelty_lookup_blocking(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            permit,
            handle,
            vec![exact_position_query(AFTER_E4_E5_NF3_FEN)],
            None,
            &cancellation,
        );

        let outcome = match &result {
            Ok(present) => format!("success with {} presence flags", present.len()),
            Err(error) => error.to_string(),
        };
        assert!(
            matches!(result, Err(Error::Cancellation)),
            "novelty lookup returned {outcome} after {} SQLite checkpoints",
            checkpoints.load(Ordering::SeqCst)
        );
        assert!(checkpoints.load(Ordering::SeqCst) >= 2);
        assert!(!get_index_path(&database).exists());
        assert!(state
            .search_cache
            .results
            .lock()
            .unwrap()
            .entries
            .values
            .is_empty());
        assert!(state.search_cache.indexes.lock().unwrap().values.is_empty());
    }

    #[test]
    fn a_newer_search_on_the_same_tab_supersedes_the_older_producer() {
        let app = progress_test_app();
        let older = JobProgress::new(app.clone(), "tab-3".into()).unwrap();
        let newer = JobProgress::new(app.clone(), "tab-3".into()).unwrap();

        // The stale producer's updates are refused rather than driving the new bar.
        let _ = update_progress_with_state(
            &app.state::<AppState>().progress_state,
            &app,
            &older.lease(),
            search_progress_percent(90, 100),
            ProgressState::Running,
        );
        let store = &app.state::<AppState>().progress_state;
        assert_eq!(store.get("tab-3").unwrap().unwrap().progress, 0.0);

        let _ = update_progress_with_state(
            &app.state::<AppState>().progress_state,
            &app,
            &newer.lease(),
            search_progress_percent(10, 100),
            ProgressState::Running,
        );
        assert_eq!(store.get("tab-3").unwrap().unwrap().progress, 10.0);

        // Even the stale producer's Drop must not cancel the running search.
        drop(older);
        assert_eq!(
            store.get("tab-3").unwrap().unwrap().state,
            ProgressState::Running
        );
    }

    const STARTING_FEN: &str = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    const AFTER_E4_E5_NF3_FEN: &str =
        "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2";
    const AFTER_D4_FEN: &str = "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq d3 0 1";

    /// Run against the migrated disposable Mega copy. When absent, generation
    /// is measured alone. Invoke again in a fresh process for search timings.
    #[test]
    #[ignore]
    fn benchmark_mega_player_position_search() {
        let path = PathBuf::from(std::env::var("OPPONENT_PREP_BENCH_DB").unwrap());
        let registry = tempfile::tempdir().unwrap();
        let (app, handle) = super::super::database_app_with_grant(
            registry.path(),
            &path,
            "Mega position benchmark",
            super::super::full_database_operations(),
        );
        mount_progress_test_events(&app);
        let state = app.state::<AppState>();
        if !get_index_path(&path).exists() {
            let start = Instant::now();
            load_search_index(
                &state.pgn_path_authority,
                &state.database_repository,
                &state.search_cache,
                &handle,
            )
            .unwrap();
            println!("Mega sidecar generation and initial validation: {:?}. Run again in a fresh process for timings.", start.elapsed());
            return;
        }
        let mut query = exact_position_query(STARTING_FEN);
        query.player1 = Some(411646);
        query.include_unknown_results = Some(true);
        query.sample_order = Some(super::super::SampleOrder::Date);
        let mut first = None;
        for iteration in 0..2 {
            // Keep the mapping warm while forcing a real filtered scan on the
            // second call, instead of measuring only a cached result clone.
            if iteration == 1 {
                *state.search_cache.results.lock().unwrap() = Default::default();
            }
            let start = Instant::now();
            let result = run_position_search(
                &app,
                &handle,
                query.clone(),
                &format!("mega-position-{iteration}"),
            )
            .unwrap();
            let elapsed = start.elapsed();
            println!("Mega player1=411646 exact start position iteration={iteration}: {elapsed:?}, games={}, moves={}", result.1.len(), result.0.len());
            assert!(!result.1.is_empty());
            let mut stats = result.0.clone();
            stats.sort_by(|a, b| a.move_.cmp(&b.move_));
            let value = serde_json::to_value((stats, result.1)).unwrap();
            if let Some(first) = &first {
                assert_eq!(first, &value);
            } else {
                first = Some(value);
            }
            assert!(elapsed < std::time::Duration::from_secs(if iteration == 0 { 10 } else { 2 }));
        }
    }

    fn insert_white_win_e4_e5(connection: &mut SqliteConnection) -> i32 {
        insert_e4_e5_game(
            connection,
            ("Carlsen", Some(2800)),
            ("Nakamura", Some(2700)),
            "Candidates",
        )
    }

    /// Inserts a 1-0 game with the same 1. e4 e5 mainline as the base fixture,
    /// so it matches every starting-position search.
    fn insert_e4_e5_game(
        connection: &mut SqliteConnection,
        (white_name, white_elo): (&str, Option<i32>),
        (black_name, black_elo): (&str, Option<i32>),
        event_name: &str,
    ) -> i32 {
        let white = create_player(connection, white_name).unwrap();
        let black = create_player(connection, black_name).unwrap();
        let event = create_event(connection, event_name, Some("2026.08.09")).unwrap();
        let site = create_site(connection, "Madrid").unwrap();

        let mut chess = Chess::default();
        for san in ["e4", "e5"] {
            let m = SanPlus::from_ascii(san.as_bytes())
                .unwrap()
                .san
                .to_move(&chess)
                .unwrap();
            chess.play_unchecked(&m);
        }
        let material = get_material_count(chess.board());
        create_game(
            connection,
            NewGame {
                event_id: event.id,
                site_id: site.id,
                white_id: white.id,
                black_id: black.id,
                white_elo,
                black_elo,
                white_material: i32::from(material.white),
                black_material: i32::from(material.black),
                date: Some("2026.08.09"),
                time: Some("12:00:00"),
                round: None,
                result: Some("1-0"),
                time_control: None,
                eco: Some("C20"),
                ply_count: 2,
                fen: None,
                moves: &[12, 12],
                pawn_home: i32::from(get_pawn_home(chess.board())),
                orientation: None,
                annotator: None,
                white_fide_id: None,
                black_fide_id: None,
            },
        )
        .unwrap()
        .id
    }

    fn position_search_database() -> (
        TempDir,
        tauri::AppHandle<tauri::test::MockRuntime>,
        DatabaseHandle,
        PathBuf,
    ) {
        let (dir, app, handle, database) = loader_test_case(vec![
            PathOperation::DatabaseRead,
            PathOperation::DatabaseMutate,
        ]);
        let mut connection = SqliteConnection::establish(database.to_str().unwrap()).unwrap();
        insert_white_win_e4_e5(&mut connection);
        drop(connection);
        (dir, app, handle, database)
    }

    /// The phases of the progress events of `progress_id` while `run` runs, in order.
    fn recorded_phases(
        app: &tauri::AppHandle<tauri::test::MockRuntime>,
        progress_id: &str,
        run: impl FnOnce(),
    ) -> Vec<(Option<WorkPhase>, bool)> {
        use tauri::Listener;
        let events = Arc::new(Mutex::new(Vec::new()));
        let recorded = events.clone();
        let id = progress_id.to_owned();
        let listener = app.listen_any(
            <crate::progress::ProgressEvent as tauri_specta::Event>::NAME,
            move |event| {
                let payload: crate::progress::ProgressEvent =
                    serde_json::from_str(event.payload()).unwrap();
                if payload.id == id {
                    recorded
                        .lock()
                        .unwrap()
                        .push((payload.phase, payload.finished));
                }
            },
        );
        run();
        app.unlisten(listener);
        let phases = events.lock().unwrap().clone();
        phases
    }

    #[test]
    fn a_search_that_builds_the_index_reports_that_phase_and_clears_it_before_its_result() {
        let (_dir, app, handle, database) = filter_search_database(&[]);
        let sidecar = PathBuf::from(format!("{}.ecsi", database.display()));
        assert!(!sidecar.exists());

        let phases = recorded_phases(&app, "index-phase", || {
            run_position_search(
                &app,
                &handle,
                exact_position_query(STARTING_FEN),
                "index-phase",
            )
            .unwrap();
        });
        assert!(sidecar.exists());
        let building = phases
            .iter()
            .position(|(phase, _)| *phase == Some(WorkPhase::SearchIndex))
            .expect("the index build is reported");
        let cleared = phases
            .iter()
            .skip(building)
            .position(|(phase, finished)| phase.is_none() && !finished)
            .expect("the phase ends before the search's result");
        assert!(building + cleared < phases.len() - 1, "{phases:?}");
        assert!(phases
            .last()
            .is_some_and(|(phase, finished)| *finished && phase.is_none()));

        // With the index in place no search reports the phase.
        let phases = recorded_phases(&app, "index-ready", || {
            run_position_search(
                &app,
                &handle,
                exact_position_query(STARTING_FEN),
                "index-ready",
            )
            .unwrap();
        });
        assert!(
            phases.iter().all(|(phase, _)| phase.is_none()),
            "{phases:?}"
        );
    }

    #[test]
    fn a_search_waiting_for_another_index_build_reports_the_phase_while_it_waits() {
        let (_dir, app, handle, _database) = filter_search_database(&[]);
        let state = app.state::<AppState>();
        let target = resolve_search_target(&state.pgn_path_authority, &handle).unwrap();
        // Another load holds the generation lock, as one that is building the index would.
        let lease = state.search_cache.generation_lock(&target);
        let guard = lease.lock_cancellable(&CancellationToken::new()).unwrap();

        use tauri::Listener;
        let (seen_tx, seen_rx) = std::sync::mpsc::channel();
        let listener = app.listen_any(
            <crate::progress::ProgressEvent as tauri_specta::Event>::NAME,
            move |event| {
                let payload: crate::progress::ProgressEvent =
                    serde_json::from_str(event.payload()).unwrap();
                if payload.id == "waiting-search" && payload.phase == Some(WorkPhase::SearchIndex) {
                    let _ = seen_tx.send(());
                }
            },
        );
        let search_app = app.clone();
        let search_handle = handle.clone();
        let search = std::thread::spawn(move || {
            run_position_search(
                &search_app,
                &search_handle,
                exact_position_query(STARTING_FEN),
                "waiting-search",
            )
        });
        seen_rx
            .recv_timeout(std::time::Duration::from_secs(10))
            .expect("the phase is reported before the lock is free");
        assert!(!search.is_finished());
        drop(guard);
        search.join().unwrap().unwrap();
        app.unlisten(listener);
    }

    #[test]
    fn the_stats_and_counts_searches_report_the_index_build_too() {
        let fens = vec![STARTING_FEN.to_owned()];
        let (_dir, app, handle, _database) = filter_search_database(&[]);
        let phases = recorded_phases(&app, "stats-index", || {
            let state = app.state::<AppState>();
            let progress = JobProgress::new(app.clone(), "stats-index".into()).unwrap();
            let permit = state.new_request.clone().try_acquire_owned().unwrap();
            search_positions_stats_blocking(
                &state.pgn_path_authority,
                &state.database_repository,
                &state.search_cache,
                permit,
                progress.lease(),
                app.clone(),
                handle.clone(),
                fens.clone(),
                None,
                IndexBuild::Allowed,
                &CancellationToken::new(),
            )
            .unwrap();
        });
        assert!(
            phases.contains(&(Some(WorkPhase::SearchIndex), false)),
            "{phases:?}"
        );

        let (_dir, app, handle, _database) = filter_search_database(&[]);
        let phases = recorded_phases(&app, "counts-index", || {
            let state = app.state::<AppState>();
            let progress = JobProgress::new(app.clone(), "counts-index".into()).unwrap();
            let permit = state.new_request.clone().try_acquire_owned().unwrap();
            search_positions_counts_blocking(
                &state.pgn_path_authority,
                &state.database_repository,
                &state.search_cache,
                permit,
                progress.lease(),
                app.clone(),
                handle.clone(),
                fens.clone(),
                &CancellationToken::new(),
            )
            .unwrap();
        });
        assert!(
            phases.contains(&(Some(WorkPhase::SearchIndex), false)),
            "{phases:?}"
        );
    }

    #[test]
    fn a_revoked_lease_while_announcing_the_index_build_cancels_the_search() {
        let (_dir, app, handle, database) = filter_search_database(&[]);
        let state = app.state::<AppState>();
        let progress = JobProgress::new(app.clone(), "revoked-index".into()).unwrap();
        let lease = progress.lease();
        // Restarting the id revokes the search's lease before it reports the index build.
        let _successor = JobProgress::new(app.clone(), "revoked-index".into()).unwrap();
        let permit = state.new_request.clone().try_acquire_owned().unwrap();
        let cancellation = CancellationToken::new();
        let result = search_position_blocking(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            permit,
            lease,
            app.clone(),
            handle,
            exact_position_query(STARTING_FEN),
            IndexBuild::Allowed,
            &cancellation,
            None,
        );
        assert!(
            matches!(result, Err(Error::Cancellation)),
            "{:?}",
            result.as_ref().err()
        );
        assert!(cancellation.is_cancelled());
        assert!(!PathBuf::from(format!("{}.ecsi", database.display())).exists());
    }

    #[test]
    fn is_position_in_db_finds_a_played_position_and_rejects_an_unplayed_one() {
        let (_dir, app, handle, _database) = position_search_database();
        let state = app.state::<AppState>();

        let present = is_position_in_db(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            &handle,
            &exact_position_query(STARTING_FEN),
        )
        .unwrap();
        assert!(
            present,
            "the starting position of 1. e4 e5 must be found in the database"
        );

        let absent = is_position_in_db(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            &handle,
            &exact_position_query(AFTER_E4_E5_NF3_FEN),
        )
        .unwrap();
        assert!(
            !absent,
            "1. e4 e5 2. Nf3 is not a position of the stored game"
        );

        let absent_again = is_position_in_db(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            &handle,
            &exact_position_query(AFTER_E4_E5_NF3_FEN),
        )
        .unwrap();
        assert!(
            !absent_again,
            "a repeated occurrence scan must still report the unplayed position absent"
        );

        let no_position = is_position_in_db(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            &handle,
            &GameQuery::new(),
        )
        .unwrap();
        assert!(
            !no_position,
            "a query without a position is not a position match"
        );

        let pruned = is_position_in_db(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            &handle,
            &exact_position_query(AFTER_D4_FEN),
        )
        .unwrap();
        assert!(
            !pruned,
            "1. d4 is unreachable from a game that never moved the d-pawn"
        );

        let invalid = is_position_in_db(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            &handle,
            &GameQuery::new().position(PositionQueryJs {
                fen: STARTING_FEN.to_string(),
                type_: "surprise".to_string(),
            }),
        );
        assert!(
            matches!(invalid, Err(Error::InvalidInput(_))),
            "an unsupported position query type must be rejected, not treated as a miss"
        );
    }

    #[test]
    fn production_position_search_applies_filters_and_reuses_exact_cached_results() {
        let (_dir, app, handle, database) = position_search_database();
        mount_progress_test_events(&app);
        let mut connection = SqliteConnection::establish(database.to_str().unwrap()).unwrap();
        let white_id = players::table
            .filter(players::name.eq("Carlsen"))
            .select(players::id)
            .first::<i32>(&mut connection)
            .unwrap();
        let black_id = players::table
            .filter(players::name.eq("Nakamura"))
            .select(players::id)
            .first::<i32>(&mut connection)
            .unwrap();
        drop(connection);

        let query = exact_position_query(STARTING_FEN);
        let first = run_position_search(&app, &handle, query.clone(), "search-success").unwrap();
        assert_eq!(first.0.len(), 1);
        assert_eq!(first.0[0].move_, "e4");
        assert_eq!(
            (first.0[0].white, first.0[0].draw, first.0[0].black),
            (1, 0, 0)
        );
        assert_eq!(first.1.len(), 1);

        let cached = run_position_search(&app, &handle, query, "search-cached").unwrap();
        assert_eq!(cached.0[0].move_, "e4");
        assert_eq!(cached.1[0].white, "Carlsen");

        let mut matching_filters = exact_position_query(STARTING_FEN);
        matching_filters.player1 = Some(white_id);
        matching_filters.player2 = Some(black_id);
        matching_filters.wanted_result = Some("whitewon".into());
        matching_filters.start_date = Some("2026.01.01".into());
        matching_filters.end_date = Some("2026.12.31".into());
        let matched =
            run_position_search(&app, &handle, matching_filters, "search-filter-hit").unwrap();
        assert_eq!(matched.0[0].white, 1);
        assert_eq!(matched.1.len(), 1);

        let mut wrong_white = exact_position_query(STARTING_FEN);
        wrong_white.player1 = Some(white_id + 10_000);
        let excluded_white =
            run_position_search(&app, &handle, wrong_white, "search-white-miss").unwrap();
        assert_eq!((excluded_white.0.len(), excluded_white.1.len()), (0, 0));

        let mut wrong_black = exact_position_query(STARTING_FEN);
        wrong_black.player2 = Some(black_id + 10_000);
        let excluded_black =
            run_position_search(&app, &handle, wrong_black, "search-black-miss").unwrap();
        assert_eq!((excluded_black.0.len(), excluded_black.1.len()), (0, 0));

        let mut wrong_result = exact_position_query(STARTING_FEN);
        wrong_result.wanted_result = Some("draw".into());
        let excluded_result =
            run_position_search(&app, &handle, wrong_result, "search-result-miss").unwrap();
        assert_eq!((excluded_result.0.len(), excluded_result.1.len()), (0, 0));

        let mut wrong_date = exact_position_query(STARTING_FEN);
        wrong_date.start_date = Some("2027.01.01".into());
        let excluded_date =
            run_position_search(&app, &handle, wrong_date, "search-date-miss").unwrap();
        assert_eq!((excluded_date.0.len(), excluded_date.1.len()), (0, 0));
    }

    /// Base fixture plus extra 1. e4 e5 games, inserted before the first
    /// search builds the index.
    /// (White name, Elo), (Black name, Elo), event name.
    type ExtraGame<'a> = ((&'a str, Option<i32>), (&'a str, Option<i32>), &'a str);

    fn filter_search_database(
        extra: &[ExtraGame<'_>],
    ) -> (
        TempDir,
        tauri::AppHandle<tauri::test::MockRuntime>,
        DatabaseHandle,
        PathBuf,
    ) {
        let (dir, app, handle, database) = position_search_database();
        mount_progress_test_events(&app);
        let mut connection = SqliteConnection::establish(database.to_str().unwrap()).unwrap();
        for &(white, black, event) in extra {
            insert_e4_e5_game(&mut connection, white, black, event);
        }
        drop(connection);
        (dir, app, handle, database)
    }

    /// Total games counted across all moves.
    fn counted_games(result: &(Vec<PositionStats>, Vec<NormalizedGame>)) -> i32 {
        result.0.iter().map(|m| m.white + m.draw + m.black).sum()
    }

    fn sample_events(result: &(Vec<PositionStats>, Vec<NormalizedGame>)) -> Vec<String> {
        let mut events: Vec<String> = result.1.iter().map(|game| game.event.clone()).collect();
        events.sort();
        events
    }

    /// Holds the instrumentation lock for a whole test sequence, with the
    /// counters reset. Dropping clears the instrument flag, also on panic.
    pub(super) struct SearchInstrument {
        _lock: std::sync::MutexGuard<'static, ()>,
    }

    impl SearchInstrument {
        pub(super) fn start() -> Self {
            let lock = SEARCH_POSITION_INSTRUMENT_LOCK
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            PROCESS_ENTRY_CALLS.store(0, Ordering::SeqCst);
            MAINLINE_REPLAYS.lock().unwrap().clear();
            SEARCH_POSITION_INSTRUMENT.set(true);
            Self { _lock: lock }
        }
    }

    impl Drop for SearchInstrument {
        fn drop(&mut self) {
            SEARCH_POSITION_INSTRUMENT.set(false);
        }
    }

    #[test]
    fn metadata_filters_skip_move_stream_work() {
        let (_dir, app, handle, database) = filter_search_database(&[]);
        let mut db = SqliteConnection::establish(database.to_str().unwrap()).unwrap();
        diesel::update(events::table.filter(events::name.eq("Candidates")))
            .set(events::name.eq("Candidates Blitz"))
            .execute(&mut db)
            .unwrap();
        // Fully validate before measuring the search loop alone.
        let state = app.state::<AppState>();
        load_search_index(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            &handle,
        )
        .unwrap();
        let _instrument = SearchInstrument::start();
        let mut queries = Vec::new();
        let base = exact_position_query(STARTING_FEN);
        let mut white = base.clone();
        white.player1 = Some(-1);
        queries.push(white);
        let mut black = base.clone();
        black.player2 = Some(-1);
        queries.push(black);
        let mut result = base.clone();
        result.wanted_result = Some("blackwon".into());
        queries.push(result);
        let mut date = base.clone();
        date.start_date = Some("2030.01.01".into());
        queries.push(date);
        let mut elo = base.clone();
        elo.range1 = Some((1, 100));
        queries.push(elo);
        let mut black_elo = base.clone();
        black_elo.range2 = Some((1, 100));
        queries.push(black_elo);
        let mut classical = base.clone();
        classical.time_classes = Some(vec![ReviewTimeClass::Classical]);
        queries.push(classical);
        for (i, query) in queries.into_iter().enumerate() {
            // A malformed sentinel makes any premature stream validation fail.
            // The same sentinel must fail replay for a metadata candidate below.
            SEARCH_ENTRY_MOVES_OVERRIDE.set(Some(&[crate::db::encoding::NAG_MARKER, 1]));
            let result =
                run_position_search(&app, &handle, query, &format!("skip-stream-{i}")).unwrap();
            assert!(result.0.is_empty());
            assert!(result.1.is_empty());
        }
        assert_eq!(PROCESS_ENTRY_CALLS.load(Ordering::SeqCst), 7);
        SEARCH_ENTRY_MOVES_OVERRIDE.set(Some(&[crate::db::encoding::NAG_MARKER, 1]));
        assert!(matches!(
            run_position_search(&app, &handle, base, "candidate-stream"),
            Err(Error::InvalidInput(message)) if message.contains("invalid move stream")
        ));
    }

    #[test]
    fn elo_in_range_excludes_unrated_zero_when_band_starts_above_zero() {
        assert!(elo_in_range(0, None));
        assert!(!elo_in_range(0, Some((1, 3000))));
        assert!(elo_in_range(0, Some((0, 2000))));
        assert!(elo_in_range(1850, Some((1850, 2350))));
        assert!(elo_in_range(2350, Some((1850, 2350))));
        assert!(!elo_in_range(2351, Some((1850, 2350))));
        // Bounds outside i16 must widen the rating, not narrow the bound.
        assert!(elo_in_range(i16::MAX, Some((0, 40_000))));
        assert!(!elo_in_range(i16::MAX, Some((40_000, 50_000))));
    }

    #[test]
    fn position_search_elo_band_requires_both_players_and_excludes_unrated() {
        let (_dir, app, handle, _database) = filter_search_database(&[(
            ("Unrated White", None),
            ("Unrated Black", None),
            "Club Open",
        )]);

        let unfiltered = run_position_search(
            &app,
            &handle,
            exact_position_query(STARTING_FEN),
            "elo-none",
        )
        .unwrap();
        assert_eq!(counted_games(&unfiltered), 2);
        assert_eq!(sample_events(&unfiltered), vec!["Candidates", "Club Open"]);

        let mut both_in = exact_position_query(STARTING_FEN);
        both_in.range1 = Some((2700, 2900));
        both_in.range2 = Some((2700, 2900));
        let hit = run_position_search(&app, &handle, both_in, "elo-hit").unwrap();
        assert_eq!(counted_games(&hit), 1);
        assert_eq!(hit.0[0].move_, "e4");
        assert_eq!(sample_events(&hit), vec!["Candidates"]);
        assert_eq!(hit.1[0].white, "Carlsen");

        let mut slice = exact_position_query(STARTING_FEN);
        slice.range1 = Some((1850, 2350));
        slice.range2 = Some((1850, 2350));
        let missed = run_position_search(&app, &handle, slice, "elo-slice").unwrap();
        assert_eq!((missed.0.len(), missed.1.len()), (0, 0));

        let mut black_out = exact_position_query(STARTING_FEN);
        black_out.range1 = Some((2700, 2900));
        black_out.range2 = Some((1000, 1200));
        let missed = run_position_search(&app, &handle, black_out, "elo-black-out").unwrap();
        assert_eq!((missed.0.len(), missed.1.len()), (0, 0));

        let mut positive_band = exact_position_query(STARTING_FEN);
        positive_band.range1 = Some((1, 3000));
        positive_band.range2 = Some((1, 3000));
        let rated = run_position_search(&app, &handle, positive_band, "elo-unrated").unwrap();
        assert_eq!(counted_games(&rated), 1);
        assert_eq!(sample_events(&rated), vec!["Candidates"]);
    }

    #[test]
    fn position_search_time_classes_follow_the_event_name_without_a_tag() {
        let (_dir, app, handle, _database) = filter_search_database(&[
            (
                ("Firouzja", Some(2750)),
                ("So", Some(2750)),
                "World BLITZ Championship",
            ),
            (("Caruana", Some(2780)), ("Ding", Some(2760)), "Rapid Open"),
            (("Nakamura", Some(2740)), ("Giri", Some(2730)), "Bullet Cup"),
            (
                ("Nepo", Some(2760)),
                ("Aronian", Some(2750)),
                "Armageddon Final",
            ),
        ]);
        let search = |classes: Vec<ReviewTimeClass>, id: &str| {
            let mut query = exact_position_query(STARTING_FEN);
            query.time_classes = Some(classes);
            sample_events(&run_position_search(&app, &handle, query, id).unwrap())
        };
        assert_eq!(
            search(
                vec![ReviewTimeClass::Rapid, ReviewTimeClass::Classical],
                "slow"
            ),
            vec!["Candidates", "Rapid Open"]
        );
        assert_eq!(
            search(vec![ReviewTimeClass::Blitz], "blitz"),
            vec!["Armageddon Final", "World BLITZ Championship"]
        );
        assert_eq!(
            search(vec![ReviewTimeClass::Bullet], "bullet"),
            vec!["Bullet Cup"]
        );
        assert_eq!(
            search(vec![ReviewTimeClass::Classical], "classical"),
            vec!["Candidates"]
        );
    }

    #[test]
    fn position_search_time_classes_follow_a_parsed_tag_before_the_event_name() {
        let (_dir, app, handle, database) = time_control_search_database();
        // The 300+0 game's event names another speed: its tag must win over that name.
        let mut db = SqliteConnection::establish(database.to_str().unwrap()).unwrap();
        diesel::update(events::table.filter(events::name.eq("Blitz Game")))
            .set(events::name.eq("Rapid Cup"))
            .execute(&mut db)
            .unwrap();
        let search = |classes: Vec<ReviewTimeClass>, id: &str| {
            let mut query = exact_position_query(STARTING_FEN);
            query.time_classes = Some(classes);
            sample_events(&run_position_search(&app, &handle, query, id).unwrap())
        };
        // "Rapid Game" is tagged 600+5 and "Rapid Cup" 300+0; "Empty Game" has an empty tag
        // and a name that names no speed, so it counts as classical with the untagged game.
        assert_eq!(
            search(vec![ReviewTimeClass::Rapid], "tag-rapid"),
            vec!["Rapid Game"]
        );
        assert_eq!(
            search(vec![ReviewTimeClass::Blitz], "tag-blitz"),
            vec!["Rapid Cup"]
        );
        assert_eq!(
            search(vec![ReviewTimeClass::Classical], "tag-classical"),
            vec!["Candidates", "Empty Game"]
        );
    }

    #[test]
    fn position_search_refuses_an_empty_time_class_list() {
        let (_dir, app, handle, _database) = filter_search_database(&[]);
        let mut query = exact_position_query(STARTING_FEN);
        query.time_classes = Some(vec![]);
        assert!(matches!(
            run_position_search(&app, &handle, query, "classes-empty"),
            Err(Error::InvalidInput(message)) if message.contains("names no time class")
        ));
    }

    #[test]
    fn position_search_equivalent_time_class_lists_share_cache_key() {
        let (_dir, app, handle, _database) = filter_search_database(&[]);
        let instrument = SearchInstrument::start();

        let omitted =
            run_position_search(&app, &handle, exact_position_query(STARTING_FEN), "omitted")
                .unwrap();
        assert_eq!(counted_games(&omitted), 1);
        assert!(PROCESS_ENTRY_CALLS.load(Ordering::SeqCst) > 0);
        PROCESS_ENTRY_CALLS.store(0, Ordering::SeqCst);

        // Every class, permuted and repeated, is the same search as no filter.
        let mut every = exact_position_query(STARTING_FEN);
        every.time_classes = Some(vec![
            ReviewTimeClass::Classical,
            ReviewTimeClass::Bullet,
            ReviewTimeClass::Rapid,
            ReviewTimeClass::Blitz,
            ReviewTimeClass::Bullet,
        ]);
        let cached = run_position_search(&app, &handle, every, "every-class").unwrap();
        assert_eq!(counted_games(&cached), 1);
        assert_eq!(PROCESS_ENTRY_CALLS.load(Ordering::SeqCst), 0);

        let mut slow = exact_position_query(STARTING_FEN);
        slow.time_classes = Some(vec![ReviewTimeClass::Rapid, ReviewTimeClass::Classical]);
        run_position_search(&app, &handle, slow, "slow").unwrap();
        PROCESS_ENTRY_CALLS.store(0, Ordering::SeqCst);
        let mut slow_permuted = exact_position_query(STARTING_FEN);
        slow_permuted.time_classes = Some(vec![
            ReviewTimeClass::Classical,
            ReviewTimeClass::Rapid,
            ReviewTimeClass::Classical,
        ]);
        run_position_search(&app, &handle, slow_permuted, "slow-permuted").unwrap();
        assert_eq!(PROCESS_ENTRY_CALLS.load(Ordering::SeqCst), 0);
        drop(instrument);
    }

    /// Four games after 1. e4 e5: "Candidates" without a time control, and one
    /// event each for "300+0", "600+5" and the empty string.
    fn time_control_search_database() -> (
        TempDir,
        tauri::AppHandle<tauri::test::MockRuntime>,
        DatabaseHandle,
        PathBuf,
    ) {
        let fixture = filter_search_database(&[
            (("Firouzja", Some(2750)), ("So", Some(2750)), "Blitz Game"),
            (("Caruana", Some(2780)), ("Ding", Some(2760)), "Rapid Game"),
            (("Nakamura", Some(2740)), ("Giri", Some(2730)), "Empty Game"),
        ]);
        let mut db = SqliteConnection::establish(fixture.3.to_str().unwrap()).unwrap();
        for (event, time_control) in [
            ("Blitz Game", "300+0"),
            ("Rapid Game", "600+5"),
            ("Empty Game", ""),
        ] {
            let event_ids = events::table
                .filter(events::name.eq(event))
                .select(events::id);
            diesel::update(games::table.filter(games::event_id.eq_any(event_ids)))
                .set(games::time_control.eq(time_control))
                .execute(&mut db)
                .unwrap();
        }
        fixture
    }

    fn time_control_query(values: &[&str]) -> GameQuery {
        let mut query = exact_position_query(STARTING_FEN);
        query.site_time_controls = Some(SiteTimeControls {
            other: values.iter().map(|value| (*value).to_string()).collect(),
            ..SiteTimeControls::default()
        });
        query
    }

    #[test]
    fn position_search_time_controls_allow_list_matches_verbatim_values() {
        let (_dir, app, handle, _database) = time_control_search_database();

        let blitz =
            run_position_search(&app, &handle, time_control_query(&["300+0"]), "tc-blitz").unwrap();
        assert_eq!(sample_events(&blitz), vec!["Blitz Game"]);
        assert_eq!(counted_games(&blitz), 1);

        let both = run_position_search(
            &app,
            &handle,
            time_control_query(&["300+0", "600+5"]),
            "tc-both",
        )
        .unwrap();
        assert_eq!(sample_events(&both), vec!["Blitz Game", "Rapid Game"]);

        // The empty string stands for a missing value as well as an empty one.
        let missing =
            run_position_search(&app, &handle, time_control_query(&[""]), "tc-missing").unwrap();
        assert_eq!(sample_events(&missing), vec!["Candidates", "Empty Game"]);

        let none = run_position_search(&app, &handle, time_control_query(&[]), "tc-none").unwrap();
        assert_eq!(counted_games(&none), 0);
        assert!(none.1.is_empty());

        let unfiltered = run_position_search(
            &app,
            &handle,
            exact_position_query(STARTING_FEN),
            "tc-unfiltered",
        )
        .unwrap();
        assert_eq!(counted_games(&unfiltered), 4);
    }

    #[test]
    fn position_search_time_controls_read_each_value_at_its_own_site() {
        let (_dir, app, handle, database) = time_control_search_database();
        let mut db = SqliteConnection::establish(database.to_str().unwrap()).unwrap();
        for (event, site, time_control) in [
            ("Blitz Game", "https://lichess.org/abcdefgh", "480+0"),
            ("Rapid Game", "Chess.com", "480+0"),
        ] {
            let site = create_site(&mut db, site).unwrap();
            let event_ids = events::table
                .filter(events::name.eq(event))
                .select(events::id);
            diesel::update(games::table.filter(games::event_id.eq_any(event_ids)))
                .set((
                    games::site_id.eq(site.id),
                    games::time_control.eq(time_control),
                ))
                .execute(&mut db)
                .unwrap();
        }
        drop(db);

        let mut query = exact_position_query(STARTING_FEN);
        query.site_time_controls = Some(SiteTimeControls {
            lichess: vec!["480+0".into()],
            chess_com: vec!["300+0".into()],
            other: Vec::new(),
        });
        let found = run_position_search(&app, &handle, query, "tc-site").unwrap();
        assert_eq!(sample_events(&found), vec!["Blitz Game"]);
        assert_eq!(counted_games(&found), 1);
    }

    #[test]
    fn the_time_control_read_is_bounded_by_the_searched_player() {
        let (_dir, _app, _handle, database) = time_control_search_database();
        let mut db = SqliteConnection::establish(database.to_str().unwrap()).unwrap();
        let (game, white, black): (i32, i32, i32) = games::table
            .filter(games::time_control.eq("300+0"))
            .select((games::id, games::white_id, games::black_id))
            .first(&mut db)
            .unwrap();
        let mut ids = |player1, player2| {
            let query = GameQuery {
                player1,
                player2,
                ..time_control_query(&["300+0", "600+5"])
            };
            let time_controls = query.site_time_controls.clone().unwrap();
            load_time_control_game_ids(&mut db, &query, &time_controls).unwrap()
        };
        assert_eq!(ids(None, None).len(), 2);
        assert_eq!(ids(Some(white), None), HashSet::from([game]));
        assert_eq!(ids(None, Some(black)), HashSet::from([game]));
        assert!(ids(None, Some(white)).is_empty());
    }

    #[test]
    fn position_search_time_controls_permuted_duplicates_share_cache_key() {
        let (_dir, app, handle, _database) = time_control_search_database();
        let instrument = SearchInstrument::start();

        let first = run_position_search(
            &app,
            &handle,
            time_control_query(&["600+5", "300+0", "300+0"]),
            "tc-first",
        )
        .unwrap();
        assert_eq!(counted_games(&first), 2);
        assert!(PROCESS_ENTRY_CALLS.load(Ordering::SeqCst) > 0);
        PROCESS_ENTRY_CALLS.store(0, Ordering::SeqCst);

        let cached = run_position_search(
            &app,
            &handle,
            time_control_query(&["300+0", "600+5"]),
            "tc-cached",
        )
        .unwrap();
        assert_eq!(counted_games(&cached), 2);
        assert_eq!(PROCESS_ENTRY_CALLS.load(Ordering::SeqCst), 0);
        drop(instrument);
    }

    #[test]
    fn position_search_time_controls_bounds_refuse_before_the_database_is_resolved() {
        let (_dir, app, handle, database) = time_control_search_database();
        // With the file gone, any query that reaches the database fails there.
        std::fs::remove_file(&database).unwrap();
        let reached =
            run_position_search(&app, &handle, time_control_query(&["300+0"]), "tc-reached");
        assert!(
            matches!(&reached, Err(error) if !matches!(error, Error::InvalidInput(_))),
            "{:?}",
            reached.as_ref().err()
        );

        let values: Vec<String> = (0..=MAX_TIME_CONTROLS)
            .map(|index| index.to_string())
            .collect();
        let too_many = time_control_query(&values.iter().map(String::as_str).collect::<Vec<_>>());
        let result = run_position_search(&app, &handle, too_many, "tc-too-many");
        assert!(
            matches!(
                &result,
                Err(Error::InvalidInput(message))
                    if message == "time control filter exceeds 1024 entries"
            ),
            "{:?}",
            result.as_ref().err()
        );

        let too_long = "9".repeat(MAX_TIME_CONTROL_BYTES + 1);
        let result = run_position_search(
            &app,
            &handle,
            time_control_query(&[&too_long]),
            "tc-too-long",
        );
        assert!(
            matches!(
                &result,
                Err(Error::InvalidInput(message))
                    if message == "time control filter entry exceeds 512 bytes"
            ),
            "{:?}",
            result.as_ref().err()
        );
    }

    #[test]
    fn position_search_time_controls_cancels_during_sql_without_cache_publication() {
        let (_dir, app, handle, _database) = time_control_search_database();
        let state = app.state::<AppState>();
        load_search_index(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            &handle,
        )
        .unwrap();

        let instrument = SearchInstrument::start();
        let cancellation = CancellationToken::new();
        let hook_token = cancellation.clone();
        GAME_ID_LOAD_HOOK.with(|hook| {
            *hook.borrow_mut() = Some(Box::new(move || {
                hook_token.cancel();
                None
            }));
        });
        let progress = JobProgress::new(app.clone(), "tc-cancel".into()).unwrap();
        let permit = state.new_request.clone().try_acquire_owned().unwrap();
        let result = search_position_blocking(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            permit,
            progress.lease(),
            app.clone(),
            handle.clone(),
            time_control_query(&["300+0"]),
            IndexBuild::Allowed,
            &cancellation,
            None,
        );
        assert!(
            matches!(result, Err(Error::Cancellation)),
            "{:?}",
            result.as_ref().err()
        );
        assert!(state
            .search_cache
            .results
            .lock()
            .unwrap()
            .entries
            .values
            .is_empty());
        assert_eq!(PROCESS_ENTRY_CALLS.load(Ordering::SeqCst), 0);
        drop(instrument);
    }

    #[test]
    fn unknown_results_are_opt_in_counted_and_separate_cached_queries() {
        let (_dir, app, handle, database) = filter_search_database(&[]);
        let mut db = SqliteConnection::establish(database.to_str().unwrap()).unwrap();
        for result in [Some("*"), None, Some("abandoned")] {
            let id = insert_white_win_e4_e5(&mut db);
            db.batch_execute("PRAGMA ignore_check_constraints=ON")
                .unwrap();
            diesel::update(games::table.find(id))
                .set(games::result.eq(result))
                .execute(&mut db)
                .unwrap();
            db.batch_execute("PRAGMA ignore_check_constraints=OFF")
                .unwrap();
        }
        let query = exact_position_query(STARTING_FEN);
        let default = run_position_search(&app, &handle, query.clone(), "unknown-default").unwrap();
        assert_eq!(
            (default.0[0].white, default.0[0].unknown, default.1.len()),
            (1, 0, 1)
        );
        let mut included = query.clone();
        included.include_unknown_results = Some(true);
        let all = run_position_search(&app, &handle, included.clone(), "unknown-included").unwrap();
        assert_eq!((all.0[0].white, all.0[0].unknown, all.1.len()), (1, 3, 4));
        let cached =
            run_position_search(&app, &handle, included.clone(), "unknown-cached").unwrap();
        assert_eq!((cached.0[0].unknown, cached.1.len()), (3, 4));
        included.wanted_result = Some("whitewon".into());
        let explicit = run_position_search(&app, &handle, included, "unknown-filtered").unwrap();
        assert_eq!(
            (explicit.0[0].white, explicit.0[0].unknown, explicit.1.len()),
            (1, 0, 1)
        );
        let instrument = SearchInstrument::start();
        let mut defaults = query;
        defaults.include_unknown_results = Some(false);
        defaults.sample_order = Some(super::super::SampleOrder::Elo);
        let same = run_position_search(&app, &handle, defaults, "unknown-false").unwrap();
        assert_eq!(same.1.len(), 1);
        assert_eq!(PROCESS_ENTRY_CALLS.load(Ordering::SeqCst), 0);
        drop(instrument);
    }

    #[test]
    fn position_recency_counts_only_usable_years_and_orders_partial_dates(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let (_dir, app, handle, database) = filter_search_database(&[]);
        let mut db = SqliteConnection::establish(database.to_str().ok_or("non-UTF-8 test path")?)?;
        // The fixture's game ends at the root, exercising the terminal move too.
        diesel::update(games::table)
            .set((games::date.eq("2018"), games::moves.eq(Vec::<u8>::new())))
            .execute(&mut db)?;
        let dates = [
            Some("2025.??.??"),
            Some("2024.12.31"),
            Some("2025.06.??"),
            Some("2025.06.15"),
            Some("2025"),
            Some("2023.03.??"),
            Some("2001"),
            Some("2022.garbage"),
            Some("????.??.??"),
            None,
            Some(""),
            Some("202"),
            Some("2024x.01.01"),
            Some("0000.01.01"),
            Some("éé.01.01"),
            Some("２０２６.01.01"),
        ];
        for date in dates {
            let id = insert_white_win_e4_e5(&mut db);
            diesel::update(games::table.find(id))
                .set(games::date.eq(date))
                .execute(&mut db)?;
        }
        let result = run_position_search(
            &app,
            &handle,
            exact_position_query(STARTING_FEN),
            "recency-mixed",
        )?;
        let e4 = result
            .0
            .iter()
            .find(|row| row.move_ == "e4")
            .ok_or("missing e4")?;
        assert_eq!(e4.white, dates.len() as i32);
        assert_eq!(e4.last_played.as_deref(), Some("2025.06.15"));
        assert_eq!(
            e4.year_counts,
            vec![
                YearCount {
                    year: 2001,
                    count: 1
                },
                YearCount {
                    year: 2022,
                    count: 1
                },
                YearCount {
                    year: 2023,
                    count: 1
                },
                YearCount {
                    year: 2024,
                    count: 1
                },
                YearCount {
                    year: 2025,
                    count: 4
                },
            ]
        );
        let terminal = result
            .0
            .iter()
            .find(|row| row.move_ == "*")
            .ok_or("missing terminal")?;
        let terminal_id = games::table.select(games::id).first::<i32>(&mut db)?;
        assert_eq!(terminal.last_played.as_deref(), Some("2018"));
        assert_eq!(
            terminal.year_counts,
            vec![YearCount {
                year: 2018,
                count: 1
            }]
        );
        assert_eq!(
            terminal.recent,
            vec![RecentGame {
                date: "2018".into(),
                game_id: terminal_id,
            }]
        );

        let mut unknown = PositionStats {
            move_: String::new(),
            white: 0,
            black: 0,
            draw: 0,
            unknown: 1,
            last_played: None,
            year_counts: vec![],
            recent: vec![],
            rating_bands: Vec::new(),
        };
        for (index, date) in [
            None,
            Some("????.??.??"),
            Some("2024x"),
            Some("0000"),
            Some("éé"),
        ]
        .into_iter()
        .enumerate()
        {
            unknown.record_date(date, index as i32 + 1);
        }
        assert!(unknown.last_played.is_none());
        assert!(unknown.year_counts.is_empty());
        assert!(unknown.recent.is_empty());
        Ok(())
    }

    /// The reference values `fideExpectedScore` is pinned to in `src/utils/fideRating.test.ts`.
    #[test]
    fn white_expected_score_follows_the_fide_rule_with_the_400_point_clamp() {
        for (white, black, expected) in [
            (2000, 2000, 0.5),
            (2100, 2000, 0.640_065),
            (2000, 2200, 0.240_253),
            (2400, 2000, 0.909_091),
            (2800, 2000, 0.909_091),
            (1000, 2600, 0.090_909),
        ] {
            let actual = white_expected_score(white, black);
            assert!(
                (actual - expected).abs() < 1e-6,
                "{white} vs {black}: {actual} != {expected}"
            );
        }
    }

    #[test]
    fn rating_bands_split_at_1600_2000_and_2400_by_the_average_rating() {
        for (white, black, band) in [
            (1, 1, 0),
            (1599, 1600, 0),
            (1600, 1600, 1600),
            (1500, 1700, 1600),
            (1999, 1999, 1600),
            (2000, 1999, 1600),
            (2000, 2000, 2000),
            (2399, 2400, 2000),
            (2400, 2400, 2400),
            (i32::from(i16::MAX), i32::from(i16::MAX), 2400),
        ] {
            assert_eq!(rating_band_floor(white, black), band, "{white} / {black}");
        }
    }

    #[test]
    fn record_rating_counts_only_rated_games_with_a_known_result() {
        let mut stats = PositionStats::default();
        stats.record_rating(2100, 2000, GameResult::WhiteWin);
        stats.record_rating(2100, 2000, GameResult::Draw);
        stats.record_rating(1500, 1500, GameResult::BlackWin);
        stats.record_rating(2500, 2450, GameResult::Draw);
        // A missing rating (stored as 0), a negative one or an unknown result is left out.
        stats.record_rating(0, 2000, GameResult::WhiteWin);
        stats.record_rating(2000, 0, GameResult::WhiteWin);
        stats.record_rating(-5, 2000, GameResult::WhiteWin);
        stats.record_rating(2000, 2000, GameResult::None);
        stats.record_rating(2000, 2000, GameResult::Other);

        let bands: Vec<_> = stats
            .rating_bands
            .iter()
            .map(|band| (band.min_elo, band.white, band.draw, band.black))
            .collect();
        assert_eq!(bands, vec![(0, 0, 0, 1), (2000, 1, 1, 0), (2400, 0, 1, 0)]);
        let expected: Vec<_> = stats
            .rating_bands
            .iter()
            .map(|band| band.white_expected)
            .collect();
        let close = |a: f64, b: f64| (a - b).abs() < 1e-9;
        assert!(close(expected[0], 0.5), "{expected:?}");
        assert!(
            close(expected[1], 2.0 * white_expected_score(2100, 2000)),
            "{expected:?}"
        );
        assert!(
            close(expected[2], white_expected_score(2500, 2450)),
            "{expected:?}"
        );

        let without_bands = PositionStats {
            rating_bands: Vec::new(),
            ..stats.clone()
        };
        assert!(stats.figures_heap_bytes() > without_bands.figures_heap_bytes());
    }

    #[test]
    fn the_explorer_search_reports_rated_games_by_band() {
        // The base game: 2800 v 2700, 1-0.
        let (_dir, app, handle, _database) = filter_search_database(&[
            (("Club", Some(1500)), ("Club 2", Some(1500)), "Open"),
            (("Unrated", Some(1500)), ("Unknown", None), "Open"),
            (("Expert", Some(2100)), ("Expert 2", Some(1900)), "Open"),
            (("Strong", Some(3000)), ("Weaker", Some(2000)), "Open"),
        ]);
        let result = run_position_search(
            &app,
            &handle,
            exact_position_query(STARTING_FEN),
            "rating-bands",
        )
        .unwrap();
        let e4 = result.0.iter().find(|row| row.move_ == "e4").unwrap();
        assert_eq!(e4.white, 5);
        let bands: Vec<_> = e4
            .rating_bands
            .iter()
            .map(|band| (band.min_elo, band.white, band.draw, band.black))
            .collect();
        assert_eq!(bands, vec![(0, 1, 0, 0), (2000, 1, 0, 0), (2400, 2, 0, 0)]);
        let top = &e4.rating_bands[2];
        let wanted = white_expected_score(2800, 2700) + white_expected_score(3000, 2000);
        assert!((top.white_expected - wanted).abs() < 1e-9, "{top:?}");
    }

    #[test]
    fn record_date_canonicalizes_unpadded_recency() {
        let mut stats = PositionStats {
            move_: String::new(),
            white: 0,
            black: 0,
            draw: 0,
            unknown: 0,
            last_played: None,
            year_counts: Vec::new(),
            recent: Vec::new(),
            rating_bands: Vec::new(),
        };
        stats.record_date(Some("2026.9.30"), 10);
        assert_eq!(stats.last_played.as_deref(), Some("2026.09.30"));
        stats.record_date(Some("2026.10.01"), 5);
        stats.record_date(Some("2026.9.30"), 20);
        assert_eq!(stats.last_played.as_deref(), Some("2026.10.01"));
        assert_eq!(
            stats.year_counts,
            vec![YearCount {
                year: 2026,
                count: 3
            }]
        );
        assert_eq!(
            stats.recent,
            vec![
                RecentGame {
                    date: "2026.10.01".into(),
                    game_id: 5,
                },
                RecentGame {
                    date: "2026.09.30".into(),
                    game_id: 20,
                },
                RecentGame {
                    date: "2026.09.30".into(),
                    game_id: 10,
                },
            ]
        );
    }

    #[test]
    fn position_recent_keeps_ten_newest_per_move_across_search_and_batch(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let (_dir, app, handle, database) = filter_search_database(&[]);
        let mut db = SqliteConnection::establish(database.to_str().ok_or("non-UTF-8 test path")?)?;
        let terminal_id = games::table.select(games::id).first::<i32>(&mut db)?;
        diesel::update(games::table.find(terminal_id))
            .set((
                games::date.eq("2021.05.04"),
                games::moves.eq(Vec::<u8>::new()),
            ))
            .execute(&mut db)?;

        let mut insert_e4 = |date: Option<&str>| -> Result<i32, Error> {
            let id = insert_white_win_e4_e5(&mut db);
            diesel::update(games::table.find(id))
                .set(games::date.eq(date))
                .execute(&mut db)?;
            Ok(id)
        };
        for old in ["2020.01.01", "2021.01.01", "2022.01.01", "2023.01.01"] {
            insert_e4(Some(old))?;
        }
        let id_2024_a = insert_e4(Some("2024.06.01"))?;
        let id_2024_b = insert_e4(Some("2024.06.01"))?;
        let id_2025_jan = insert_e4(Some("2025.01.10"))?;
        let id_2025_feb_partial = insert_e4(Some("2025.02.??"))?;
        let id_2025_feb = insert_e4(Some("2025.02.01"))?;
        let id_2025_sep = insert_e4(Some("2025.9.30"))?;
        let id_2025_oct = insert_e4(Some("2025.10.01"))?;
        let id_2026_a = insert_e4(Some("2026.01.05"))?;
        let id_2026_b = insert_e4(Some("2026.01.05"))?;
        let id_2026_c = insert_e4(Some("2026.01.05"))?;
        for bad_date in [None, Some("????.??.??"), Some("2026x"), Some("0000.01.01")] {
            insert_e4(bad_date)?;
        }

        let expected_e4 = vec![
            RecentGame {
                date: "2026.01.05".into(),
                game_id: id_2026_c,
            },
            RecentGame {
                date: "2026.01.05".into(),
                game_id: id_2026_b,
            },
            RecentGame {
                date: "2026.01.05".into(),
                game_id: id_2026_a,
            },
            RecentGame {
                date: "2025.10.01".into(),
                game_id: id_2025_oct,
            },
            RecentGame {
                date: "2025.09.30".into(),
                game_id: id_2025_sep,
            },
            RecentGame {
                date: "2025.02.01".into(),
                game_id: id_2025_feb,
            },
            RecentGame {
                date: "2025.02.??".into(),
                game_id: id_2025_feb_partial,
            },
            RecentGame {
                date: "2025.01.10".into(),
                game_id: id_2025_jan,
            },
            RecentGame {
                date: "2024.06.01".into(),
                game_id: id_2024_b,
            },
            RecentGame {
                date: "2024.06.01".into(),
                game_id: id_2024_a,
            },
        ];
        let expected_terminal = vec![RecentGame {
            date: "2021.05.04".into(),
            game_id: terminal_id,
        }];

        let search_result = run_position_search(
            &app,
            &handle,
            exact_position_query(STARTING_FEN),
            "recent-search",
        )?;
        let batch_result = super::batch_tests::run_batch(
            &app,
            &handle,
            &[STARTING_FEN.to_string()],
            &CancellationToken::new(),
        )?;

        for openings in [&search_result.0, &batch_result[0].openings] {
            let e4 = openings
                .iter()
                .find(|row| row.move_ == "e4")
                .ok_or("missing e4")?;
            assert_eq!(e4.recent.len(), RECENT_GAMES_PER_MOVE);
            assert_eq!(e4.recent, expected_e4);
            let terminal = openings
                .iter()
                .find(|row| row.move_ == "*")
                .ok_or("missing terminal")?;
            assert_eq!(terminal.recent, expected_terminal);
        }

        let e4 = search_result
            .0
            .iter()
            .find(|row| row.move_ == "e4")
            .ok_or("missing e4")?;
        let mut without_recent = e4.clone();
        without_recent.recent = Vec::new();
        assert!(e4.figures_heap_bytes() > without_recent.figures_heap_bytes());
        Ok(())
    }

    #[test]
    fn record_date_at_capacity_drops_older_inserts_middle_and_orders_equal_date_ties() {
        let mut stats = PositionStats::default();
        for (date, id) in [
            ("2026.10.01", 100),
            ("2026.09.01", 90),
            ("2026.08.01", 80),
            ("2026.07.01", 70),
            ("2026.06.01", 60),
            ("2026.05.01", 50),
            ("2026.04.01", 40),
            ("2026.03.01", 30),
            ("2026.02.01", 20),
            ("2026.01.01", 10),
        ] {
            stats.record_date(Some(date), id);
        }
        // Older than the 10th: dropped by early return.
        stats.record_date(Some("2025.12.31"), 999);
        assert_eq!(
            stats.recent[9],
            RecentGame {
                date: "2026.01.01".into(),
                game_id: 10,
            }
        );
        // Middle of the 10: inserted and oldest ("2026.01.01", 10) popped.
        stats.record_date(Some("2026.06.15"), 65);
        // Equal to the new 10th ("2026.02.01", 20): lower id dropped, higher id replaces it.
        stats.record_date(Some("2026.02.01"), 15);
        assert_eq!(
            stats.recent[9],
            RecentGame {
                date: "2026.02.01".into(),
                game_id: 20,
            }
        );
        stats.record_date(Some("2026.02.01"), 25);
        // Equal to a middle date ("2026.06.01", 60): lower and higher ids order around it.
        stats.record_date(Some("2026.06.01"), 55);
        stats.record_date(Some("2026.06.01"), 65);

        assert_eq!(
            stats.recent,
            vec![
                RecentGame {
                    date: "2026.10.01".into(),
                    game_id: 100,
                },
                RecentGame {
                    date: "2026.09.01".into(),
                    game_id: 90,
                },
                RecentGame {
                    date: "2026.08.01".into(),
                    game_id: 80,
                },
                RecentGame {
                    date: "2026.07.01".into(),
                    game_id: 70,
                },
                RecentGame {
                    date: "2026.06.15".into(),
                    game_id: 65,
                },
                RecentGame {
                    date: "2026.06.01".into(),
                    game_id: 65,
                },
                RecentGame {
                    date: "2026.06.01".into(),
                    game_id: 60,
                },
                RecentGame {
                    date: "2026.06.01".into(),
                    game_id: 55,
                },
                RecentGame {
                    date: "2026.05.01".into(),
                    game_id: 50,
                },
                RecentGame {
                    date: "2026.04.01".into(),
                    game_id: 40,
                },
            ]
        );
    }

    #[test]
    fn date_sample_order_retains_dated_game_among_500_undated_games() {
        let (_dir, app, handle, database) = filter_search_database(&[]);
        let mut db = SqliteConnection::establish(database.to_str().unwrap()).unwrap();
        let dated_id = games::table
            .select(games::id)
            .first::<i32>(&mut db)
            .unwrap();
        db.transaction::<_, Error, _>(|db| {
            diesel::update(games::table.find(dated_id))
                .set(games::date.eq("2026.11.07"))
                .execute(db)?;
            for _ in 0..500 {
                let id = insert_white_win_e4_e5(db);
                diesel::update(games::table.find(id))
                    .set(games::date.eq("????.??.??"))
                    .execute(db)?;
            }
            Ok(())
        })
        .unwrap();
        let mut query = exact_position_query(STARTING_FEN);
        query.sample_order = Some(super::super::SampleOrder::Date);
        let result = run_position_search(&app, &handle, query, "sample-undated-cap").unwrap();
        assert_eq!(result.0[0].white, 501);
        assert_eq!(result.1.len(), 500);
        assert_eq!(result.1[0].id, dated_id);
        assert_eq!(result.1[0].date.as_deref(), Some("2026.11.07"));
        assert!(result.1[1..]
            .iter()
            .all(|game| game.date.as_deref() == Some("????.??.??")));
        assert!(result.1[1..].windows(2).all(|pair| pair[0].id > pair[1].id));
    }

    #[test]
    fn date_sample_order_canonicalizes_unpadded_dates_before_cap_and_return() {
        let (_dir, app, handle, database) = filter_search_database(&[]);
        let mut db = SqliteConnection::establish(database.to_str().unwrap()).unwrap();
        let (filler_ids, [september, october, january_15, january_16], excluded) = db
            .transaction::<_, Error, _>(|db| {
                let mut filler_ids = vec![games::table.select(games::id).first::<i32>(db)?];
                for _ in 0..495 {
                    filler_ids.push(insert_white_win_e4_e5(db));
                }
                diesel::update(games::table)
                    .set(games::date.eq("2026.02.01"))
                    .execute(db)?;
                let mut insert = |date| {
                    let id = insert_white_win_e4_e5(db);
                    diesel::update(games::table.find(id))
                        .set(games::date.eq(date))
                        .execute(db)?;
                    Ok::<_, Error>(id)
                };
                let dated_ids = [
                    insert("2026.9.30")?,
                    insert("2026.10.01")?,
                    insert("2026.1.15")?,
                    insert("2026.01.16")?,
                ];
                let excluded = insert("2026.1.01")?;
                Ok((filler_ids, dated_ids, excluded))
            })
            .unwrap();
        let mut query = exact_position_query(STARTING_FEN);
        query.sample_order = Some(super::super::SampleOrder::Date);
        let result = run_position_search(&app, &handle, query, "sample-unpadded-cap").unwrap();
        let retained_ids = result.1.iter().map(|game| game.id).collect::<Vec<_>>();
        assert_eq!(result.0[0].white, 501);
        assert_eq!(retained_ids.len(), 500);
        assert!(
            !retained_ids.contains(&excluded),
            "unpadded January 1 must not displace a later game at the sample cap"
        );
        assert_eq!(&retained_ids[..2], &[october, september]);
        assert_eq!(&retained_ids[498..], &[january_16, january_15]);
        let mut expected_ids = vec![october, september];
        expected_ids.extend(filler_ids.into_iter().rev());
        expected_ids.extend([january_16, january_15]);
        assert_eq!(retained_ids, expected_ids);
        assert_eq!(result.1[1].date.as_deref(), Some("2026.9.30"));
        assert_eq!(result.1[499].date.as_deref(), Some("2026.1.15"));
    }

    #[test]
    fn date_sample_order_puts_text_that_is_no_date_after_every_dated_game() {
        let (_dir, app, handle, database) = filter_search_database(&[]);
        let mut db = SqliteConnection::establish(database.to_str().unwrap()).unwrap();
        let (dated_ids, undated) = db
            .transaction::<_, Error, _>(|db| {
                let mut dated_ids = vec![games::table.select(games::id).first::<i32>(db)?];
                for _ in 0..499 {
                    dated_ids.push(insert_white_win_e4_e5(db));
                }
                diesel::update(games::table)
                    .set(games::date.eq("2020.12.31"))
                    .execute(db)?;
                let mut undated = Vec::new();
                for date in ["NaN-NaN-NaN", "øøøø.øø.øø"] {
                    let id = insert_white_win_e4_e5(db);
                    diesel::update(games::table.find(id))
                        .set(games::date.eq(date))
                        .execute(db)?;
                    undated.push(id);
                }
                Ok((dated_ids, undated))
            })
            .unwrap();
        let mut query = exact_position_query(STARTING_FEN);
        query.sample_order = Some(super::super::SampleOrder::Date);
        let result = run_position_search(&app, &handle, query, "sample-no-date-cap").unwrap();
        let retained_ids = result.1.iter().map(|game| game.id).collect::<Vec<_>>();
        assert_eq!(result.0[0].white, 502);
        assert_eq!(retained_ids.len(), 500);
        assert!(undated.iter().all(|id| !retained_ids.contains(id)));
        let mut expected = dated_ids;
        expected.sort_unstable_by(|a, b| b.cmp(a));
        assert_eq!(retained_ids, expected);
    }

    #[test]
    fn date_sample_order_normalizes_partial_dates_before_cap() {
        let (_dir, app, handle, database) = filter_search_database(&[]);
        let mut db = SqliteConnection::establish(database.to_str().unwrap()).unwrap();
        let (known_ids, newer_partial, older_partial) = db
            .transaction::<_, Error, _>(|db| {
                let mut known_ids = vec![games::table.select(games::id).first::<i32>(db)?];
                for _ in 0..499 {
                    known_ids.push(insert_white_win_e4_e5(db));
                }
                diesel::update(games::table)
                    .set(games::date.eq("2020.12.31"))
                    .execute(db)?;
                let newer_partial = insert_white_win_e4_e5(db);
                diesel::update(games::table.find(newer_partial))
                    .set(games::date.eq("2021.??.??"))
                    .execute(db)?;
                let older_partial = insert_white_win_e4_e5(db);
                diesel::update(games::table.find(older_partial))
                    .set(games::date.eq("2020.??.??"))
                    .execute(db)?;
                Ok((known_ids, newer_partial, older_partial))
            })
            .unwrap();
        let mut query = exact_position_query(STARTING_FEN);
        query.sample_order = Some(super::super::SampleOrder::Date);
        let result = run_position_search(&app, &handle, query, "sample-partial-cap").unwrap();
        let retained_ids = result.1.iter().map(|game| game.id).collect::<Vec<_>>();
        assert_eq!(result.0[0].white, 502);
        assert_eq!(retained_ids.len(), 500);
        assert!(
            !retained_ids.contains(&older_partial),
            "2020.??.?? must rank below every 2020.12.31 game before the cap"
        );
        assert!(!retained_ids.contains(&known_ids[0]));
        // Retain the newer partial date, followed by the 499 highest known-date
        // IDs in descending order. The older partial date must not displace one.
        let mut expected_ids = vec![newer_partial];
        expected_ids.extend(known_ids.iter().rev().take(499).copied());
        assert_eq!(retained_ids, expected_ids);
    }

    #[test]
    fn date_sample_order_normalizes_partial_dates_and_ties_unknown_dates_by_id() {
        let (_dir, app, handle, database) = filter_search_database(&[]);
        let mut db = SqliteConnection::establish(database.to_str().unwrap()).unwrap();
        let mut expected = vec![games::table
            .select(games::id)
            .first::<i32>(&mut db)
            .unwrap()];
        // Descending date order, with tied normalized dates and unknown dates
        // inserted in reverse ID order to check the final SQL tie breaker.
        for date in [
            Some("2020.12.31"),
            Some("2020.12.??"),
            Some("2020.??.??"),
            Some("2020.00.00"),
            Some("2019.12.31"),
            None,
            Some(""),
            Some("????.??.??"),
            Some("?020.12.31"),
            Some("NaN-NaN-NaN"),
            Some("øøøø.øø.øø"),
        ] {
            let id = insert_white_win_e4_e5(&mut db);
            diesel::update(games::table.find(id))
                .set(games::date.eq(date))
                .execute(&mut db)
                .unwrap();
            expected.push(id);
        }
        expected[3..5].reverse();
        expected[6..].reverse();
        let mut query = exact_position_query(STARTING_FEN);
        query.sample_order = Some(super::super::SampleOrder::Date);
        let result = run_position_search(&app, &handle, query, "sample-partial-dates").unwrap();
        assert_eq!(
            result.1.iter().map(|game| game.id).collect::<Vec<_>>(),
            expected
        );
    }

    #[test]
    fn date_sample_order_selects_before_cap_and_orders_date_then_id() {
        let (_dir, app, handle, database) = filter_search_database(&[]);
        let mut db = SqliteConnection::establish(database.to_str().unwrap()).unwrap();
        let latest = db
            .transaction::<_, Error, _>(|db| {
                for _ in 0..501 {
                    insert_white_win_e4_e5(db);
                }
                let latest = insert_white_win_e4_e5(db);
                let tied = insert_white_win_e4_e5(db);
                diesel::update(games::table.find(latest))
                    .set((
                        games::date.eq("2030.01.01"),
                        games::white_elo.eq(100),
                        games::black_elo.eq(100),
                    ))
                    .execute(db)?;
                diesel::update(games::table.find(tied))
                    .set((
                        games::date.eq("2030.01.01"),
                        games::white_elo.eq(100),
                        games::black_elo.eq(100),
                    ))
                    .execute(db)?;
                Ok((latest, tied))
            })
            .unwrap();
        let mut query = exact_position_query(STARTING_FEN);
        let elo = run_position_search(&app, &handle, query.clone(), "sample-elo").unwrap();
        assert_eq!(elo.1.len(), 500);
        assert_eq!(elo.0[0].white, 504);
        assert!(!elo.1.iter().any(|g| g.id == latest.0 || g.id == latest.1));
        query.sample_order = Some(super::super::SampleOrder::Date);
        let dated = run_position_search(&app, &handle, query.clone(), "sample-date").unwrap();
        assert_eq!(dated.1.len(), 500);
        assert_eq!(dated.0[0].white, 504);
        assert_eq!((dated.1[0].id, dated.1[1].id), (latest.1, latest.0));
        assert!(dated
            .1
            .windows(2)
            .all(|pair| (pair[0].date.as_deref(), pair[0].id)
                >= (pair[1].date.as_deref(), pair[1].id)));
        let cached = run_position_search(&app, &handle, query, "sample-date-cached").unwrap();
        assert_eq!(
            cached.1.iter().map(|g| g.id).collect::<Vec<_>>(),
            dated.1.iter().map(|g| g.id).collect::<Vec<_>>()
        );
    }
}

/// The scans through the signature lists (statistics, explorer, presence) against the pass over
/// every game they replace.
// Unix-only like `mod tests`, whose instrumentation lock it shares.
#[cfg(all(test, unix))]
mod signature_scan_tests {
    use super::*;
    use crate::db::search_index::{
        random_encoded_game, with_small_records, SearchGameEntry, SearchIndexChunk,
    };
    use crate::progress::{JobProgress, ProgressState};

    fn app() -> tauri::AppHandle<tauri::test::MockRuntime> {
        let app = tauri::test::mock_app();
        mount_progress_test_events(&app);
        app.manage(AppState::default());
        app.handle().clone()
    }

    /// A game of random legal moves from `fen` (or the start), stored as the importer stores it,
    /// with every position it passes.
    fn random_game(
        seed: u64,
        plies: usize,
        fen: Option<&str>,
        id: i32,
    ) -> (SearchGameEntry, Vec<Chess>) {
        let (moves, positions) = random_encoded_game(seed, plies, fen);
        let end = positions.last().unwrap();
        let results = [
            GameResult::WhiteWin,
            GameResult::BlackWin,
            GameResult::Draw,
            GameResult::None,
        ];
        let entry = SearchGameEntry {
            id,
            white_id: id,
            black_id: id + 1000,
            date: Some(format!("20{:02}.01.01", id % 30)),
            result: results[id as usize % results.len()],
            pawn_home: get_pawn_home(end.board()),
            white_material: 0,
            black_material: 0,
            white_elo: 2000,
            black_elo: 2000,
            fen: fen.map(str::to_owned),
            moves,
            time_classes: crate::db::time_class::NO_CLUE_TIME_CLASSES,
        };
        (entry, positions)
    }

    /// Games sharing openings (so lists hold several games and positions transpose), start FENs and
    /// Chess960, written in segments of five games.
    fn fixture(
        dir: &std::path::Path,
        extra: Vec<SearchGameEntry>,
    ) -> (MmapSearchIndex, Vec<Chess>) {
        let mut entries = Vec::new();
        let mut positions = Vec::new();
        for id in 0..60_i32 {
            let fen = match id % 10 {
                4 => Some("rnbqkbnr/pp1ppppp/8/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2"),
                7 => Some("bqnb1rkr/pp3ppp/3ppn2/2p5/5P2/P2P4/NPP1P1PP/BQ1BNRKR w HFhf - 2 9"),
                _ => None,
            };
            // Seeds repeat, so groups of games share their first moves before they diverge.
            let (entry, passed) = random_game((id % 12) as u64, 10 + id as usize, fen, id);
            entries.push(entry);
            positions.extend(passed);
        }
        entries.extend(extra);
        let path = dir.join("signature.ecsi");
        with_small_records(5, || SearchIndexChunk { entries }.write_to(&path)).unwrap();
        (MmapSearchIndex::open(&path).unwrap(), positions)
    }

    fn queries_of(positions: &[Chess]) -> Vec<PositionQuery> {
        let mut seen = HashSet::new();
        let mut queries = Vec::new();
        for chess in positions {
            let fen =
                shakmaty::fen::Fen::from_position(chess.clone(), EnPassantMode::Legal).to_string();
            if seen.insert(fen.clone()) {
                queries.push(PositionQuery::exact_from_fen(&fen).unwrap());
            }
        }
        // Never reached by any game.
        queries.push(PositionQuery::exact_from_fen("4k3/8/8/8/8/8/8/R3K3 w Q - 0 1").unwrap());
        queries.push(
            PositionQuery::exact_from_fen(
                "rnbqkbnr/pppppppp/8/8/8/2N5/PPPPPPPP/R1BQKBNR b KQkq - 1 1",
            )
            .unwrap(),
        );
        queries
    }

    type Figures = Vec<(usize, Vec<(String, i32, i32, i32, i32, Option<String>)>)>;

    fn figures(result: HashMap<usize, Vec<PositionStats>>) -> Figures {
        let mut figures = result
            .into_iter()
            .map(|(query, stats)| {
                let mut rows = stats
                    .into_iter()
                    .map(|row| {
                        (
                            row.move_,
                            row.white,
                            row.draw,
                            row.black,
                            row.unknown,
                            row.last_played,
                        )
                    })
                    .collect::<Vec<_>>();
                rows.sort();
                (query, rows)
            })
            .collect::<Vec<_>>();
        figures.sort();
        figures
    }

    fn scan(
        index: &MmapSearchIndex,
        queries: &[PositionQuery],
        full: bool,
        cancellation: &CancellationToken,
    ) -> Result<HashMap<usize, Vec<PositionStats>>, Error> {
        let app = app();
        let progress = JobProgress::new(app.clone(), "signature-scan".into()).unwrap();
        FULL_SCAN_ONLY.set(full);
        let hooks = ScanTestHooks::take();
        let result = scan_position_stats(
            index,
            queries,
            &GameQuery::default(),
            (&app, &progress.lease()),
            cancellation,
            &hooks,
        );
        progress.complete(ProgressState::Succeeded);
        result
    }

    fn exact_query(chess: &Chess) -> PositionQuery {
        PositionQuery::exact_from_fen(
            &shakmaty::fen::Fen::from_position(chess.clone(), EnPassantMode::Legal).to_string(),
        )
        .unwrap()
    }

    /// Every position the games pass, alone, gives the full scan's figures; most of them through
    /// the signature lists. A batch of every position gives them too (by one pass over every game).
    #[test]
    fn the_signature_path_counts_exactly_what_the_full_scan_counts() {
        let dir = tempfile::tempdir().unwrap();
        let (index, positions) = fixture(dir.path(), Vec::new());
        let queries = queries_of(&positions);
        let token = CancellationToken::new();
        let _instrument = super::tests::SearchInstrument::start();
        let full = figures(scan(&index, &queries, true, &token).unwrap());
        assert!(full.len() > 100);
        assert_eq!(
            figures(scan(&index, &queries, false, &token).unwrap()),
            full
        );
        let mut listed = 0;
        for (query_index, query) in queries.iter().enumerate() {
            PROCESS_ENTRY_CALLS.store(0, Ordering::SeqCst);
            let single = figures(scan(&index, std::slice::from_ref(query), false, &token).unwrap());
            if PROCESS_ENTRY_CALLS.load(Ordering::SeqCst) < index.len() {
                listed += 1;
            }
            let expected = full
                .iter()
                .find(|(index, _)| *index == query_index)
                .map(|(_, rows)| vec![(0, rows.clone())])
                .unwrap_or_default();
            assert_eq!(single, expected, "query {query_index}");
        }
        assert!(
            listed > 300,
            "{listed} of {} through the lists",
            queries.len()
        );
    }

    /// Two positions a reversible move apart share a signature: one replay of each listed game
    /// answers both, with the full scan's figures.
    #[test]
    fn positions_sharing_a_signature_are_answered_by_one_replay_per_game() {
        let dir = tempfile::tempdir().unwrap();
        let (index, _) = fixture(dir.path(), Vec::new());
        let (_, line) = random_game(2, 14, None, 0);
        let deep = &line[14];
        let sibling = deep
            .legal_moves()
            .into_iter()
            .find(|candidate| !super::super::position_signature::is_irreversible(candidate))
            .map(|reversible| {
                let mut next = deep.clone();
                next.play_unchecked(&reversible);
                next
            })
            .unwrap();
        let queries = [exact_query(deep), exact_query(&sibling)];
        let token = CancellationToken::new();
        let _instrument = super::tests::SearchInstrument::start();
        let listed = figures(scan(&index, &queries, false, &token).unwrap());
        let visited = PROCESS_ENTRY_CALLS.swap(0, Ordering::SeqCst);
        let candidates = index
            .signature_candidates(
                super::super::position_signature::signature(deep.board()).key,
                &token,
            )
            .unwrap();
        assert_eq!(visited, candidates.len());
        assert!(visited < index.len() / 4);
        assert!(!listed.is_empty());
        assert_eq!(
            listed,
            figures(scan(&index, &queries, true, &token).unwrap())
        );
    }

    /// Positions of one line (distinct signatures listing the same games) are answered by one
    /// replay of each listed game; positions whose lists together name more than half of the games
    /// are answered by one pass over every game. Both give the full scan's figures.
    #[test]
    fn several_signatures_replay_each_listed_game_once_within_the_budget() {
        let dir = tempfile::tempdir().unwrap();
        let (index, positions) = fixture(dir.path(), Vec::new());
        let token = CancellationToken::new();
        let depth = index.signature_depth();
        let candidates_of = |chess: &Chess| {
            let signature = super::super::position_signature::signature(chess.board());
            (signature.depth <= depth)
                .then(|| index.signature_candidates(signature.key, &token).unwrap())
        };
        let _instrument = super::tests::SearchInstrument::start();

        let (_, line) = random_game(2, 14, None, 0);
        let mut keys = HashSet::new();
        let mut union = HashSet::new();
        let mut pairs = 0;
        let mut batch = Vec::new();
        for chess in &line[8..] {
            let key = super::super::position_signature::signature(chess.board()).key;
            let candidates = candidates_of(chess).unwrap();
            pairs += candidates.len();
            if keys.insert(key) {
                union.extend(candidates);
            }
            batch.push(exact_query(chess));
        }
        assert!(keys.len() >= 3, "{} keys", keys.len());
        assert!(
            pairs <= index.len() / 2 && union.len() < pairs,
            "{pairs} pairs, {union:?}"
        );
        let listed = figures(scan(&index, &batch, false, &token).unwrap());
        assert_eq!(PROCESS_ENTRY_CALLS.swap(0, Ordering::SeqCst), union.len());
        assert!(
            listed.len() >= 3,
            "the line's games are counted: {listed:?}"
        );
        assert_eq!(listed, figures(scan(&index, &batch, true, &token).unwrap()));

        // Lists of at most half the games each, more than half together.
        let mut over = Vec::new();
        let mut total = 0;
        let mut seen = HashSet::new();
        for chess in &positions {
            let key = super::super::position_signature::signature(chess.board()).key;
            if let Some(candidates) = candidates_of(chess) {
                if candidates.len() <= index.len() / 2 && seen.insert(key) {
                    total += candidates.len();
                    over.push(exact_query(chess));
                    if total > index.len() / 2 {
                        break;
                    }
                }
            }
        }
        assert!(total > index.len() / 2 && over.len() >= 2);
        PROCESS_ENTRY_CALLS.store(0, Ordering::SeqCst);
        let passed = figures(scan(&index, &over, false, &token).unwrap());
        assert_eq!(PROCESS_ENTRY_CALLS.swap(0, Ordering::SeqCst), index.len());
        assert_eq!(passed, figures(scan(&index, &over, true, &token).unwrap()));
    }

    /// One position beyond the depth bound sends a small batch with a listed position to one pass
    /// over every game, which answers both.
    #[test]
    fn a_position_beyond_the_bound_sends_its_batch_to_one_full_pass() {
        let dir = tempfile::tempdir().unwrap();
        let (index, _) = fixture(dir.path(), Vec::new());
        let depth = index.signature_depth();
        let (_, line) = random_game(2, 14, None, 0);
        // Fixture game 49: seed 1, 59 plies, a Black win.
        let (_, long) = random_game(1, 59, None, 49);
        let deep = long
            .iter()
            .find(|chess| super::super::position_signature::signature(chess.board()).depth > depth)
            .unwrap();
        let batch = [exact_query(&line[14]), exact_query(deep)];
        let token = CancellationToken::new();
        let _instrument = super::tests::SearchInstrument::start();
        let mixed = figures(scan(&index, &batch, false, &token).unwrap());
        assert_eq!(PROCESS_ENTRY_CALLS.swap(0, Ordering::SeqCst), index.len());
        assert_eq!(mixed.len(), 2, "both positions are reached");
        assert_eq!(mixed, figures(scan(&index, &batch, true, &token).unwrap()));
    }

    /// Opening the index validates every move stream; a presence scan does not read the stream of
    /// a game its final pawns rule out again.
    #[test]
    fn presence_does_not_read_the_moves_of_a_pruned_game() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("short.ecsi");
        // Ten plies leave at least six pawns at home; the queried position has none.
        let entries = (0..5)
            .map(|id| random_game(id as u64, 10, None, id).0)
            .collect();
        SearchIndexChunk { entries }.write_to(&path).unwrap();
        let index = MmapSearchIndex::open(&path).unwrap();
        let pruned = PositionQuery::exact_from_fen("4k3/8/8/8/8/8/8/R3K3 w Q - 0 1").unwrap();
        let malformed: &[u8] = &[crate::db::encoding::NAG_MARKER, 1];
        let token = CancellationToken::new();
        SEARCH_ENTRY_MOVES_OVERRIDE.set(Some(malformed));
        assert!(!occurs(&index, &pruned, None, true, &token).unwrap());
        // Control: a game that is not ruled out is read.
        SEARCH_ENTRY_MOVES_OVERRIDE.set(Some(malformed));
        assert!(occurs(&index, &exact_query(&Chess::default()), None, true, &token).is_err());
    }

    /// A covered position deep in one line replays a few games, not all of them.
    #[test]
    fn a_covered_position_replays_only_the_games_listed_under_its_signature() {
        let dir = tempfile::tempdir().unwrap();
        let (index, _) = fixture(dir.path(), Vec::new());
        let (_, line) = random_game(2, 14, None, 0);
        let query = exact_query(&line[14]);
        let _instrument = super::tests::SearchInstrument::start();
        scan(
            &index,
            std::slice::from_ref(&query),
            false,
            &CancellationToken::new(),
        )
        .unwrap();
        let visited = PROCESS_ENTRY_CALLS.swap(0, Ordering::SeqCst);
        scan(
            &index,
            std::slice::from_ref(&query),
            true,
            &CancellationToken::new(),
        )
        .unwrap();
        assert_eq!(PROCESS_ENTRY_CALLS.load(Ordering::SeqCst), index.len());
        assert!(
            visited > 0 && visited < index.len() / 4,
            "{visited} of {}",
            index.len()
        );
    }

    /// A game whose moves stop decoding before its depth passes the bound is replayed for every
    /// covered position, so the query fails as the full scan fails.
    #[test]
    fn an_undecodable_game_fails_a_covered_query_as_the_full_scan_does() {
        let dir = tempfile::tempdir().unwrap();
        let (mut broken, _) = random_game(1, 0, None, 999);
        // 1. Nf3, which prunes nothing, then a byte that decodes to no legal move.
        let start = Chess::default();
        let knight = shakmaty::san::San::from_ascii(b"Nf3")
            .unwrap()
            .to_move(&start)
            .unwrap();
        broken.moves = vec![
            crate::db::encoding::encode_move(&knight, &start).unwrap(),
            250,
        ];
        // No pawn on its home square at the end: no position is pruned before the replay.
        broken.pawn_home = 0;
        // A decided game: the default filter leaves out unknown results.
        broken.result = GameResult::WhiteWin;
        let (index, positions) = fixture(dir.path(), vec![broken]);
        // Game 0's second position: the broken game replays past its first move to look for it.
        let query = queries_of(&positions[2..3]).remove(0);
        let token = CancellationToken::new();
        let full = scan(&index, std::slice::from_ref(&query), true, &token);
        let _instrument = super::tests::SearchInstrument::start();
        let covered = scan(&index, std::slice::from_ref(&query), false, &token);
        assert!(matches!(full, Err(Error::InvalidInput(_))), "{full:?}");
        assert_eq!(format!("{covered:?}"), format!("{full:?}"));
        // The listed path failed: one query within the bound whose list names fewer than half of
        // the games takes it, and it visited no game outside that list.
        let PositionQuery::Exact(data) = &query else {
            unreachable!("an exact position")
        };
        let signature = super::super::position_signature::signature(data.position.board());
        let listed = index.signature_candidates(signature.key, &token).unwrap();
        assert!(signature.depth <= index.signature_depth());
        assert!(listed.len() <= index.len() / 2, "{} listed", listed.len());
        assert!(
            listed.contains(&(index.len() - 1)),
            "the broken game is a candidate"
        );
        assert!(PROCESS_ENTRY_CALLS.load(Ordering::SeqCst) <= listed.len());
    }

    /// Cancelled before it starts and during the replay of the listed games, a scan through the
    /// signature lists returns `Cancellation`.
    #[test]
    fn a_cancelled_signature_scan_returns_cancellation() {
        let dir = tempfile::tempdir().unwrap();
        let (index, _) = fixture(dir.path(), Vec::new());
        let (_, line) = random_game(2, 14, None, 0);
        let listed = exact_query(&line[14]);
        // A covered position no game reaches: a4 and h4, no other move.
        let unreached = PositionQuery::exact_from_fen(
            "rnbqkbnr/pppppppp/8/8/P6P/8/1PPPPPP1/RNBQKBNR w KQkq - 0 2",
        )
        .unwrap();
        let cancelled = CancellationToken::new();
        cancelled.cancel();
        for query in [&unreached, &listed] {
            assert!(matches!(
                scan(&index, std::slice::from_ref(query), false, &cancelled),
                Err(Error::Cancellation)
            ));
        }
        let _instrument = super::tests::SearchInstrument::start();
        // Not cancelled, the unreached position lists no game: nothing is replayed or found.
        PROCESS_ENTRY_CALLS.store(0, Ordering::SeqCst);
        assert!(scan(
            &index,
            std::slice::from_ref(&unreached),
            false,
            &CancellationToken::new()
        )
        .unwrap()
        .is_empty());
        assert_eq!(PROCESS_ENTRY_CALLS.load(Ordering::SeqCst), 0);
        CANCEL_AFTER_ENTRY.set(Some(1));
        assert!(matches!(
            scan(
                &index,
                std::slice::from_ref(&listed),
                false,
                &CancellationToken::new()
            ),
            Err(Error::Cancellation)
        ));
        assert!(PROCESS_ENTRY_CALLS.load(Ordering::SeqCst) < index.len());
    }

    fn occurs(
        index: &MmapSearchIndex,
        query: &PositionQuery,
        excluded: Option<&ExcludedGame>,
        full: bool,
        cancellation: &CancellationToken,
    ) -> Result<bool, Error> {
        FULL_SCAN_ONLY.set(full);
        position_occurs(index, query, excluded, cancellation, &ScanTestHooks::take())
    }

    /// Every position the games pass is present and the unreached ones are absent, through the
    /// lists as through the pass over every game.
    #[test]
    fn presence_through_the_lists_agrees_with_the_full_scan() {
        let dir = tempfile::tempdir().unwrap();
        let (index, positions) = fixture(dir.path(), Vec::new());
        let queries = queries_of(&positions);
        let reached = queries.len() - 2;
        let token = CancellationToken::new();
        for (at, query) in queries.iter().enumerate() {
            for full in [false, true] {
                assert_eq!(
                    occurs(&index, query, None, full, &token).unwrap(),
                    at < reached,
                    "query {at}, full {full}"
                );
            }
        }
    }

    /// The first game that proves a presence ends the scan, on the pass over every game as well.
    #[test]
    fn presence_stops_at_the_first_game_that_proves_it() {
        let dir = tempfile::tempdir().unwrap();
        let (index, positions) = fixture(dir.path(), Vec::new());
        let start = exact_query(&positions[0]);
        let _instrument = super::tests::SearchInstrument::start();
        // One worker, so that no other game is in flight when the first is found.
        let pool = rayon::ThreadPoolBuilder::new()
            .num_threads(1)
            .build()
            .unwrap();
        let hooks = ScanTestHooks::take();
        let token = CancellationToken::new();
        assert!(pool
            .install(|| position_occurs(&index, &start, None, &token, &hooks))
            .unwrap());
        assert_eq!(PROCESS_ENTRY_CALLS.load(Ordering::SeqCst), 1);
        assert!(!token.is_cancelled(), "a found position is no cancellation");
    }

    /// An absent position within the signature depth visits only the games listed for it.
    #[test]
    fn an_absent_position_visits_only_the_listed_games() {
        let dir = tempfile::tempdir().unwrap();
        let (index, _) = fixture(dir.path(), Vec::new());
        let (_, line) = random_game(2, 14, None, 0);
        let mut absent = line[14].clone();
        // The same pawns and pieces, with the kings' castling rights gone: listed, never reached.
        let mut setup = absent.clone().into_setup(EnPassantMode::Legal);
        setup.castling_rights = Bitboard::EMPTY;
        setup.turn = !setup.turn;
        absent = database_setup_to_chess(setup).unwrap();
        let query = exact_query(&absent);
        let token = CancellationToken::new();
        let listed = index
            .signature_candidates(
                super::super::position_signature::signature(absent.board()).key,
                &token,
            )
            .unwrap();
        let _instrument = super::tests::SearchInstrument::start();
        assert!(!occurs(&index, &query, None, false, &token).unwrap());
        assert_eq!(PROCESS_ENTRY_CALLS.swap(0, Ordering::SeqCst), listed.len());
        assert!(!listed.is_empty() && listed.len() < index.len() / 4);
        assert!(!occurs(&index, &query, None, true, &token).unwrap());
        assert_eq!(PROCESS_ENTRY_CALLS.load(Ordering::SeqCst), index.len());
    }

    /// One stored copy of the excluded game does not count, a second one does.
    #[test]
    fn presence_excludes_one_copy_through_the_lists() {
        let token = CancellationToken::new();
        // A line of its own: no fixture game uses this seed.
        let (copy, line) = random_game(77, 14, None, 900);
        let mut start = Chess::default();
        let moves = copy
            .moves
            .iter()
            .map(|byte| {
                let played = decode_move(*byte, &start).unwrap();
                start.play_unchecked(&played);
                played
            })
            .collect();
        let excluded = ExcludedGame::new(&Chess::default(), moves);
        let query = exact_query(&line[14]);
        for (copies, present) in [(1, false), (2, true)] {
            let dir = tempfile::tempdir().unwrap();
            let stored = (0..copies)
                .map(|at| random_game(77, 14, None, 900 + at).0)
                .collect();
            let (index, _) = fixture(dir.path(), stored);
            for full in [false, true] {
                assert!(occurs(&index, &query, None, full, &token).unwrap());
                assert_eq!(
                    occurs(&index, &query, Some(&excluded), full, &token).unwrap(),
                    present,
                    "{copies} copies, full {full}"
                );
            }
        }
    }

    /// A presence scan cancelled before it starts or while it runs returns `Cancellation`, also
    /// when the visited game would prove the presence.
    #[test]
    fn a_cancelled_presence_scan_returns_cancellation() {
        let dir = tempfile::tempdir().unwrap();
        let (index, _) = fixture(dir.path(), Vec::new());
        let (_, line) = random_game(2, 14, None, 0);
        let query = exact_query(&line[14]);
        for full in [false, true] {
            let cancelled = CancellationToken::new();
            cancelled.cancel();
            assert!(matches!(
                occurs(&index, &query, None, full, &cancelled),
                Err(Error::Cancellation)
            ));
            CANCEL_AFTER_ENTRY.set(Some(1));
            assert!(matches!(
                occurs(&index, &query, None, full, &CancellationToken::new()),
                Err(Error::Cancellation)
            ));
        }
    }

    const EXPLORER_PGN: &str = "\
[Event \"A\"]\n[White \"A\"]\n[Black \"B\"]\n[WhiteElo \"2500\"]\n[BlackElo \"2400\"]\n[Result \"1-0\"]\n\n1. d4 d5 2. c4 e6 1-0\n\n\
[Event \"B\"]\n[White \"C\"]\n[Black \"D\"]\n[WhiteElo \"2300\"]\n[BlackElo \"2800\"]\n[Result \"0-1\"]\n\n1. c4 d5 2. d4 c6 0-1\n\n\
[Event \"C\"]\n[White \"E\"]\n[Black \"F\"]\n[Result \"1-0\"]\n\n1. e4 e5 2. Nf3 Nc6 1-0\n\n\
[Event \"D\"]\n[White \"G\"]\n[Black \"H\"]\n[Result \"1-0\"]\n\n1. e4 c5 2. Nf3 d6 1-0\n\n\
[Event \"E\"]\n[White \"I\"]\n[Black \"J\"]\n[Result \"1/2-1/2\"]\n\n1. e4 e6 2. d4 d5 1/2-1/2\n\n\
[Event \"F\"]\n[White \"K\"]\n[Black \"L\"]\n[Result \"1-0\"]\n\n1. Nf3 Nf6 2. g3 g6 1-0\n";

    /// The explorer visits only the games listed under an exact position's signature and shows what
    /// the pass over every game shows; a partial position still visits every game.
    #[test]
    fn the_explorer_visits_the_listed_games_and_shows_what_the_full_scan_shows() {
        let (_dir, app, handle, _path) =
            imported_search_fixture::imported_search_database(EXPLORER_PGN);
        let state = app.state::<AppState>();
        let fen = "rnbqkbnr/ppp1pppp/8/3p4/2PP4/8/PP2PPPP/RNBQKBNR b KQkq - 0 2";
        let _instrument = super::tests::SearchInstrument::start();
        let run = |query: GameQuery, full: bool| {
            state.search_cache.clear();
            FULL_SCAN_ONLY.set(full);
            let mut result = run_position_search(&app, &handle, query, "explorer-lists").unwrap();
            result.0.sort_by(|a, b| a.move_.cmp(&b.move_));
            (
                PROCESS_ENTRY_CALLS.swap(0, Ordering::SeqCst),
                serde_json::to_value(&result).unwrap(),
                result,
            )
        };
        let (visited, listed, result) = run(exact_position_query(fen), false);
        assert_eq!(visited, 2);
        assert_eq!(
            result.0.iter().map(|row| &*row.move_).collect::<Vec<_>>(),
            ["c6", "e6"]
        );
        assert_eq!(result.1.len(), 2);
        let (visited, full, _) = run(exact_position_query(fen), true);
        assert_eq!(visited, 6);
        assert_eq!(listed, full);

        let mut partial = exact_position_query("8/8/8/3p4/2PP4/8/8/8 b - - 0 1");
        partial.position.as_mut().unwrap().type_ = "partial".into();
        let (visited, _, result) = run(partial, false);
        assert_eq!(visited, 6);
        assert_eq!(result.1.len(), 2);
    }

    /// Samples are listed by the rating they are picked by, the stronger player's, then the other
    /// player's, then the newer game; games without ratings come last.
    #[test]
    fn samples_are_listed_by_the_stronger_players_rating() {
        let game = |event: &str, elos: Option<(i32, i32)>| {
            let ratings = elos.map_or(String::new(), |(white, black)| {
                format!("[WhiteElo \"{white}\"]\n[BlackElo \"{black}\"]\n")
            });
            format!("[Event \"{event}\"]\n[White \"{event} w\"]\n[Black \"{event} b\"]\n{ratings}[Result \"1-0\"]\n\n1. e4 e5 1-0\n\n")
        };
        let pgn = [
            game("unrated", None),
            game("white stronger", Some((2500, 2400))),
            game("older tie", Some((2300, 2800))),
            game("newer tie", Some((2800, 2300))),
            game("both strong", Some((2700, 2800))),
        ]
        .concat();
        let (_dir, app, handle, _path) = imported_search_fixture::imported_search_database(&pgn);
        let result = run_position_search(
            &app,
            &handle,
            exact_position_query("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"),
            "sample-order",
        )
        .unwrap();
        assert_eq!(
            result.1.iter().map(|game| &*game.event).collect::<Vec<_>>(),
            [
                "both strong",
                "newer tie",
                "older tie",
                "white stronger",
                "unrated"
            ]
        );
    }
}
