//! PGN import, account import and search-index generation commands.

use super::*;
use crate::infra::path_authority::Place;

#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)] // IPC contract is generated and intentionally stable.
pub async fn convert_pgn(
    progress_id: String,
    files: Vec<FileWorkspaceHandle>,
    database: DatabaseHandle,
    app: tauri::AppHandle,
    title: String,
    description: Option<String>,
    ticket: Option<String>,
    archive_password: Option<String>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<ConvertSummary, Error> {
    convert_pgn_command_core(
        progress_id,
        files,
        database,
        app,
        title,
        description,
        ticket.as_deref(),
        archive_password,
        window.label(),
        &state,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn convert_pgn_command_core<R: tauri::Runtime>(
    progress_id: String,
    files: Vec<FileWorkspaceHandle>,
    database: DatabaseHandle,
    app: tauri::AppHandle<R>,
    title: String,
    description: Option<String>,
    ticket: Option<&str>,
    archive_password: Option<String>,
    owner: &str,
    state: &AppState,
) -> Result<ConvertSummary, Error> {
    crate::wait_for_reserved_migration(
        state,
        crate::infra::path_authority::FolderSwitchKind::Database,
        ticket,
        owner,
        crate::infra::operations::ReservationKind::Conversion,
    )
    .await?;
    let operation = match ticket {
        Some(ticket) => state.operations.claim_conversion(ticket, owner)?,
        None => state.operations.accept("convert_pgn")?,
    };
    let cancellation = operation.token();
    let authority = state.pgn_path_authority.clone();
    let repository = Arc::clone(&state.database_repository);
    let search_cache = Arc::clone(&state.search_cache);
    crate::infra::operations::run_native_operation(operation, "convert_pgn", async move {
        DATABASE_SCAN_BLOCKING_GATEWAY
            .spawn_cancellable(cancellation, move |token| {
                convert_import_blocking(
                    &authority,
                    &repository,
                    &search_cache,
                    files,
                    database,
                    app,
                    title,
                    description,
                    progress_id,
                    archive_password,
                    token,
                )
            })
            .await
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub fn prepare_conversion(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<String, Error> {
    state.operations.prepare_conversion(window.label())
}

#[tauri::command]
#[specta::specta]
pub fn cancel_conversion(
    ticket: String,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<bool, Error> {
    state.operations.cancel_conversion(&ticket, window.label())
}

#[tauri::command]
#[specta::specta]
pub fn release_conversion(
    ticket: String,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<(), Error> {
    state.operations.release_conversion(&ticket, window.label())
}

#[derive(Default)]
pub(super) struct ImportFileContext {
    pub(super) capability_id: Option<String>,
    pub(super) display_name: Option<String>,
    pub(super) game: usize,
    pub(super) source: SourceReadState,
    pub(super) parser_diagnostic: Option<String>,
}

impl ImportFileContext {
    pub(super) fn run(
        &mut self,
        work: impl FnOnce(&mut Self) -> Result<(), Error>,
    ) -> Result<(), Error> {
        let result = work(self);
        if let Err(error) = &result {
            if matches!(error, Error::Cancellation | Error::AnalysisCancelled) {
                return result;
            }
            let diagnostic = error.diagnostic();
            let diagnostic = match &self.parser_diagnostic {
                Some(cause) => format!("{diagnostic}; parser cause: {cause}"),
                None => diagnostic,
            };
            log::error!(
                "PGN import failed capability_id={:?} file={:?} game={} decompressed_offset={}: {}",
                self.capability_id,
                self.display_name.as_deref().unwrap_or("unknown PGN"),
                self.game,
                self.source.bytes_read.get(),
                diagnostic,
            );
        }
        result
    }
}

pub(crate) struct AccountImportContext {
    pub identity: linked_collections::AccountIdentity,
    pub since_ms: Option<i64>,
    pub coverage_holds: Option<Vec<crate::lichess::CoverageHold>>,
    pub coverage_floor_ms: Option<i64>,
}

pub(super) struct AccountImporter {
    context: AccountImportContext,
    newest_start_ms: Option<i64>,
    provider_ids: std::collections::HashSet<String>,
}

#[derive(QueryableByName)]
pub(super) struct AccountGameId {
    #[diesel(sql_type = diesel::sql_types::Integer)]
    game_id: i32,
}

#[derive(QueryableByName)]
struct DeliveredKey {
    #[diesel(sql_type = Text, column_name = "Key")]
    _key: String,
}

impl AccountImporter {
    pub(super) fn new(
        db: &mut SqliteConnection,
        context: AccountImportContext,
        cancellation: &CancellationToken,
    ) -> Result<Self, Error> {
        db.batch_execute(
            "CREATE TABLE IF NOT EXISTS AccountProviderGames (
                Provider TEXT NOT NULL,
                ProviderGameID TEXT NOT NULL,
                GameID INTEGER NOT NULL UNIQUE REFERENCES Games(ID) ON DELETE CASCADE,
                PRIMARY KEY (Provider, ProviderGameID)
            );
            -- No reference to Games: a game the user deletes stays delivered, so that a later
            -- download leaves it out.
            CREATE TABLE IF NOT EXISTS AccountDeliveredGames (
                Provider TEXT NOT NULL,
                Kind TEXT NOT NULL,
                Key TEXT NOT NULL,
                PRIMARY KEY (Provider, Kind, Key)
            ) WITHOUT ROWID;
            CREATE TEMP TABLE IF NOT EXISTS AccountFingerprints (
                GameID INTEGER PRIMARY KEY, Fingerprint TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS temp.AccountFingerprintLookup ON AccountFingerprints(Fingerprint);
            DELETE FROM temp.AccountFingerprints;",
        )?;
        // Bound the decoded row batch. Membership stays in SQLite instead of retaining every
        // stored game's moves in memory while replaying a full-history legacy sync.
        let mut after = -1;
        loop {
            cancellation_check(cancellation)?;
            let (white, black) = diesel::alias!(players as account_white, players as account_black);
            let rows: Vec<(Game, Player, Player)> = games::table
                .inner_join(white.on(games::white_id.eq(white.field(players::id))))
                .inner_join(black.on(games::black_id.eq(black.field(players::id))))
                .select((
                    games::all_columns,
                    white.fields(players::all_columns),
                    black.fields(players::all_columns),
                ))
                .filter(games::id.gt(after))
                .order(games::id.asc())
                .limit(ACCOUNT_IMPORT_BATCH_ROW_LIMIT)
                .load(db)?;
            if rows.is_empty() {
                break;
            }
            for (game, white, black) in rows {
                cancellation_check(cancellation)?;
                after = game.id;
                let stored = TempGame {
                    white_name: white
                        .name
                        .filter(|name| white.id != 0 && database_index_name(Some(name)).is_some()),
                    black_name: black
                        .name
                        .filter(|name| black.id != 0 && database_index_name(Some(name)).is_some()),
                    date: game.date,
                    time: game.time,
                    fen: game.fen,
                    moves: game.moves,
                    ..Default::default()
                };
                Self::remember(
                    db,
                    game.id,
                    &linked_collections::semantic_fingerprint(&stored, &context.identity),
                )?;
            }
        }
        // Seeds a database whose downloads are older than the table.
        sql_query(
            "INSERT OR IGNORE INTO AccountDeliveredGames
             SELECT Provider, 'id', ProviderGameID FROM AccountProviderGames
             UNION SELECT ?, 'content', f.Fingerprint FROM temp.AccountFingerprints f
             WHERE NOT EXISTS (SELECT 1 FROM AccountProviderGames p WHERE p.GameID = f.GameID)",
        )
        .bind::<Text, _>(&context.identity.provider)
        .execute(db)?;
        Ok(Self {
            context,
            newest_start_ms: None,
            provider_ids: Default::default(),
        })
    }

    pub(super) fn remember(
        db: &mut SqliteConnection,
        game_id: i32,
        fingerprint: &str,
    ) -> Result<(), Error> {
        sql_query("INSERT INTO temp.AccountFingerprints (GameID, Fingerprint) VALUES (?, ?)")
            .bind::<diesel::sql_types::Integer, _>(game_id)
            .bind::<Text, _>(fingerprint)
            .execute(db)?;
        Ok(())
    }

    /// Whether an earlier download delivered the game. One the database no longer holds was
    /// deleted by the user and stays deleted.
    fn delivered(
        db: &mut SqliteConnection,
        provider: &str,
        kind: &str,
        key: &str,
    ) -> Result<bool, Error> {
        Ok(sql_query(
            "SELECT Key FROM AccountDeliveredGames WHERE Provider = ? AND Kind = ? AND Key = ?",
        )
        .bind::<Text, _>(provider)
        .bind::<Text, _>(kind)
        .bind::<Text, _>(key)
        .get_result::<DeliveredKey>(db)
        .optional()?
        .is_some())
    }

    fn deliver(
        db: &mut SqliteConnection,
        provider: &str,
        kind: &str,
        key: &str,
    ) -> Result<(), Error> {
        sql_query(
            "INSERT OR IGNORE INTO AccountDeliveredGames (Provider, Kind, Key) VALUES (?, ?, ?)",
        )
        .bind::<Text, _>(provider)
        .bind::<Text, _>(kind)
        .bind::<Text, _>(key)
        .execute(db)?;
        Ok(())
    }

    pub(super) fn insert(
        &mut self,
        db: &mut SqliteConnection,
        mut game: TempGame,
    ) -> Result<bool, Error> {
        if database_index_name(game.white_name.as_deref()).is_none() {
            game.white_name = None;
        }
        if database_index_name(game.black_name.as_deref()).is_none() {
            game.black_name = None;
        }
        let start = game
            .date
            .as_ref()
            .zip(game.time.as_ref())
            .and_then(|(date, time)| {
                Some(
                    NaiveDate::parse_from_str(date, "%Y.%m.%d")
                        .ok()?
                        .and_time(NaiveTime::parse_from_str(time, "%H:%M:%S").ok()?)
                        .and_utc()
                        .timestamp_millis(),
                )
            });
        self.newest_start_ms = self.newest_start_ms.into_iter().chain(start).max();
        let identity = &self.context.identity;
        let id = linked_collections::provider_game_id(&game.provider_headers, identity)?;
        let fingerprint = linked_collections::semantic_fingerprint(&game, identity);
        let mut inserted = false;
        if let Some(id) = id {
            self.provider_ids.insert(id.clone());
            let known = sql_query("SELECT GameID AS game_id FROM AccountProviderGames WHERE Provider = ? AND ProviderGameID = ?")
                .bind::<Text, _>(&identity.provider)
                .bind::<Text, _>(&id)
                .get_result::<AccountGameId>(db).optional()?;
            if known.is_some() || Self::delivered(db, &identity.provider, "id", &id)? {
                return Ok(false);
            }
            let legacy = sql_query("SELECT f.GameID AS game_id FROM temp.AccountFingerprints f WHERE f.Fingerprint = ? AND NOT EXISTS (SELECT 1 FROM AccountProviderGames p WHERE p.GameID = f.GameID) ORDER BY f.GameID LIMIT 1")
                .bind::<Text, _>(&fingerprint)
                .get_result::<AccountGameId>(db).optional()?;
            let game_id = match legacy {
                Some(row) => {
                    // The stored game has its ID now. Its content must not hide another game.
                    sql_query("DELETE FROM AccountDeliveredGames WHERE Provider = ? AND Kind = 'content' AND Key = ?")
                        .bind::<Text, _>(&identity.provider)
                        .bind::<Text, _>(&fingerprint)
                        .execute(db)?;
                    row.game_id
                }
                None if Self::delivered(db, &identity.provider, "content", &fingerprint)? => {
                    return Ok(false);
                }
                None => {
                    let game_id = game.insert_to_db(db)?;
                    Self::remember(db, game_id, &fingerprint)?;
                    inserted = true;
                    game_id
                }
            };
            sql_query("INSERT INTO AccountProviderGames (Provider, ProviderGameID, GameID) VALUES (?, ?, ?)")
                .bind::<Text, _>(&identity.provider)
                .bind::<Text, _>(&id)
                .bind::<diesel::sql_types::Integer, _>(game_id)
                .execute(db)?;
            Self::deliver(db, &identity.provider, "id", &id)?;
        } else {
            let known = sql_query("SELECT GameID AS game_id FROM temp.AccountFingerprints WHERE Fingerprint = ? LIMIT 1")
                .bind::<Text, _>(&fingerprint)
                .get_result::<AccountGameId>(db).optional()?;
            if known.is_none() && !Self::delivered(db, &identity.provider, "content", &fingerprint)?
            {
                let game_id = game.insert_to_db(db)?;
                Self::remember(db, game_id, &fingerprint)?;
                Self::deliver(db, &identity.provider, "content", &fingerprint)?;
                inserted = true;
            }
        }
        Ok(inserted)
    }

    fn finish(self, db: &mut SqliteConnection) -> Result<(), Error> {
        let cursor = linked_collections::account_sync_cursor(
            &self.context.identity.provider,
            self.context.since_ms,
            self.newest_start_ms,
            &self.provider_ids,
            self.context.coverage_holds.as_deref(),
            self.context.coverage_floor_ms,
        );
        let stored = stored_account_sync_cursor(db)?;
        if linked_collections::coverage_cursor_advances_without_gap(self.context.since_ms, stored) {
            update_info_count(db, "AccountSyncCursor", cursor)?;
        }
        db.batch_execute("DELETE FROM temp.AccountFingerprints;")?;
        Ok(())
    }
}

pub(super) fn stored_account_sync_cursor(db: &mut SqliteConnection) -> Result<Option<i64>, Error> {
    let value = info::table
        .filter(info::name.eq("AccountSyncCursor"))
        .select(info::value)
        .first::<Option<String>>(db)
        .optional()?
        .flatten();
    value
        .map(|value| {
            value
                .parse::<i64>()
                .ok()
                .filter(|value| *value >= 0)
                .ok_or_else(|| Error::InvalidInput("invalid account sync cursor".into()))
        })
        .transpose()
}

pub(crate) fn account_sync_cursor_blocking(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    database: &DatabaseHandle,
    cancellation: &CancellationToken,
) -> Result<Option<i64>, Error> {
    let target = resolve_database(authority, database, PathOperation::DatabaseCreate)?;
    repository.with_write_lock_cancellable(&target, cancellation, || {
        repository.ensure_schema_if_initialized(&target, cancellation)?;
        let mut connection = repository.initialization_connection(&target, Some(cancellation))?;
        // New account targets are empty files. Reading their cursor must not initialize them
        // outside the eventual import transaction.
        #[derive(QueryableByName)]
        struct Count {
            #[diesel(sql_type = diesel::sql_types::BigInt)]
            count: i64,
        }
        let tables = sql_query("SELECT count(*) AS count FROM sqlite_master WHERE type = 'table'")
            .get_result::<Count>(&mut *connection)?
            .count;
        if tables == 0 {
            return Ok(None);
        }
        migrations::check_current_database(&mut connection)?;
        stored_account_sync_cursor(&mut connection)
    })
}

/// Games an import read: how many began, how many were left out, and how many were left out or
/// lost content.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct ImportCounts {
    pub started: usize,
    pub skipped: usize,
    pub lossy: usize,
}

pub(super) fn read_import_games(
    source: impl std::io::Read,
    context: &mut ImportFileContext,
    account: Option<&linked_collections::AccountIdentity>,
    cancellation: &CancellationToken,
    mut insert: impl FnMut(TempGame) -> Result<(), Error>,
) -> Result<ImportCounts, Error> {
    let mut importer = Importer::new(account);
    let mut reader = BufferedReader::new(CancellableRead::new(
        SourceRead::new(source, &context.source),
        cancellation,
    ));
    let mut skipped = 0;
    loop {
        context.source.failed.set(false);
        let parsed = reader.read_game(&mut importer);
        context.game = importer.games_started;
        let parsed = parsed.map_err(|error| {
            match map_read_error(error, cancellation) {
                Error::Cancellation => Error::Cancellation,
                Error::Io(error) if context.source.failed.get() => Error::Io(error),
                error => {
                    // Preserve the parser cause locally before replacing the wire message.
                    context.parser_diagnostic = Some(error.diagnostic());
                    Error::InvalidInput(format!(
                        "{}: game {} could not be read (unterminated comment or tag)",
                        context.display_name.as_deref().unwrap_or("unknown PGN"),
                        context.game,
                    ))
                }
            }
        })?;
        let Some(parsed_game) = parsed else {
            return Ok(ImportCounts {
                started: importer.games_started,
                skipped,
                lossy: importer.lossy_games,
            });
        };
        cancellation_check(cancellation)?;
        match parsed_game {
            Some(game) => insert(game)?,
            None => skipped += 1,
        }
    }
}

/// Why a Library sync download cannot be used.
#[derive(Debug)]
pub(crate) enum DownloadImportError {
    /// No game, more than `max_games`, or a game skipped or kept with lost content.
    Invalid,
    Failed(Error),
}

impl From<Error> for DownloadImportError {
    fn from(error: Error) -> Self {
        Self::Failed(error)
    }
}

/// Reads `pgn` like an import without writing anything and refuses it unless every game imports
/// completely and there are 1 to `max_games` games. Returns the game count.
pub(crate) fn check_download_pgn(
    pgn: &[u8],
    max_games: usize,
    cancellation: &CancellationToken,
) -> Result<usize, DownloadImportError> {
    let mut context = ImportFileContext::default();
    let counts =
        read_import_games(pgn, &mut context, None, cancellation, |_| Ok(())).map_err(|error| {
            match error {
                Error::Cancellation => DownloadImportError::Failed(Error::Cancellation),
                _ => DownloadImportError::Invalid,
            }
        })?;
    if counts.started == 0 || counts.started > max_games || counts.lossy > 0 {
        return Err(DownloadImportError::Invalid);
    }
    Ok(counts.started)
}

/// Imports `pgn` strictly (as [`check_download_pgn`]) into `target`, a new scratch database file
/// outside the Library, titled `title`, and returns the hash of the database exported again as
/// PGN, read in the same write lock so nothing changes in between.
pub(crate) fn import_download_into_scratch(
    repository: &DatabaseRepository,
    target: &crate::infra::path_authority::DatabaseFileTarget,
    title: &str,
    pgn: &[u8],
    max_games: usize,
    max_bytes: u64,
    cancellation: &CancellationToken,
) -> Result<String, DownloadImportError> {
    check_download_pgn(pgn, max_games, cancellation)?;
    let mut incomplete = false;
    let exported = repository.with_write_lock_cancellable(target, cancellation, || {
        let mut connection = repository.initialization_connection(target, Some(cancellation))?;
        let db = &mut *connection;
        let mut context = ImportFileContext::default();
        write_transaction(db, |db| {
            migrations::prepare_database_with_validation(db, title, "")?;
            let mut inserted = 0usize;
            let counts = read_import_games(pgn, &mut context, None, cancellation, |game| {
                game.insert_to_db(db)?;
                inserted += 1;
                Ok(())
            })?;
            if counts.lossy > 0 || inserted != counts.started || inserted == 0 {
                // Rolls the transaction back; reported as an invalid download below.
                incomplete = true;
                return Err(Error::InvalidInput(
                    "download did not import completely".into(),
                ));
            }
            if !check_index_exists(db)? {
                create_required_indexes(db)?;
            }
            super::game_patterns::fill_dirty_game_patterns(db, cancellation)?;
            refresh_derived_database_data(db)
        })?;
        super::sync_export::export_connection_pgn_bounded(db, max_games, max_bytes, cancellation)
    });
    match exported {
        Ok(super::sync_export::BoundedDatabaseExport::Exported { sha256, .. }) => Ok(sha256),
        Ok(_) => Err(DownloadImportError::Invalid),
        Err(_) if incomplete => Err(DownloadImportError::Invalid),
        Err(error) => Err(DownloadImportError::Failed(error)),
    }
}

// Individual Arc handles the closure must own: BlockingGateway::spawn is
// `'static` and AppState is not Clone. A bundle type was rejected (plan
// decision D-B).
#[allow(clippy::too_many_arguments)]
pub(crate) fn convert_pgn_blocking<R: tauri::Runtime>(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    search_cache: &Arc<SearchCache>,
    files: Vec<FileWorkspaceHandle>,
    database: DatabaseHandle,
    account: Option<AccountImportContext>,
    app: tauri::AppHandle<R>,
    title: String,
    description: Option<String>,
    progress_id: String,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    convert_sources_blocking(
        authority,
        repository,
        search_cache,
        files.into_iter().map(ImportSource::Workspace).collect(),
        database,
        account,
        app,
        title,
        description,
        progress_id,
        cancellation,
        |_| Ok(()),
    )
    .map(|_| ())
}

/// `convert_pgn`'s import: PGN files and native databases (ChessBase, SCID) picked or dropped by
/// the user. Each database is copied or unpacked into a private staging folder first, outside the
/// database's write lock, and then read as PGN like any staged source; PGN files are read as
/// before. A database reader's typed failure replaces the generic I/O error the import loop
/// reports for it, and the games left out, by a reader or by the import itself, come back in the
/// summary.
#[allow(clippy::too_many_arguments)]
pub(crate) fn convert_import_blocking<R: tauri::Runtime>(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    search_cache: &Arc<SearchCache>,
    files: Vec<FileWorkspaceHandle>,
    database: DatabaseHandle,
    app: tauri::AppHandle<R>,
    title: String,
    description: Option<String>,
    progress_id: String,
    archive_password: Option<String>,
    cancellation: &CancellationToken,
) -> Result<ConvertSummary, Error> {
    let report = Arc::new(crate::native_databases::ReadReport::default());
    let start = Instant::now();
    let mut sources = Vec::with_capacity(files.len());
    for handle in files {
        let opened = crate::native_databases::open_import(
            authority,
            &handle,
            archive_password.as_deref(),
            Arc::clone(&report),
            |name| emit_preparing(&app, &progress_id, start, name),
            cancellation,
        )?;
        sources.push(match opened {
            Some(opened) => ImportSource::Staged {
                name: Some(opened.name),
                reader: opened.reader,
            },
            None => ImportSource::Workspace(handle),
        });
    }
    drop(archive_password);
    let converted = convert_sources_blocking(
        authority,
        repository,
        search_cache,
        sources,
        database,
        None,
        app,
        title,
        description,
        progress_id,
        cancellation,
        |_| Ok(()),
    )
    .map_err(|error| report.take_failure().unwrap_or(error))?;
    let skipped =
        report.skipped_games() + converted.map_or(0, |converted| converted.skipped as u64);
    Ok(ConvertSummary {
        skipped_games: u32::try_from(skipped).unwrap_or(u32::MAX),
    })
}

/// The frame of a conversion that is still preparing a native database; the import's first game
/// frame, which carries no phase, ends it.
fn emit_preparing<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    progress_id: &str,
    start: Instant,
    name: &str,
) {
    let _ = ConvertProgress {
        id: progress_id.to_owned(),
        imported_games: 0,
        elapsed_ms: start.elapsed().as_millis() as u32,
        source_file_name: Some(name.to_owned()),
        phase: Some(crate::progress::WorkPhase::Preparing),
        cleaned_steps: None,
        cleanup_steps: None,
    }
    .emit(app);
}

/// Where an import reads one PGN from.
pub(crate) enum ImportSource {
    /// A workspace file, resolved and opened through the path authority.
    Workspace(FileWorkspaceHandle),
    /// A stream the caller owns, read from its current position as plain PGN: an open file, or a
    /// native database read as PGN. `name` labels it in progress and diagnostics; without one,
    /// the progress entry keeps the label the renderer gave it.
    Staged {
        name: Option<String>,
        reader: Box<dyn std::io::Read + Send>,
    },
}

/// Games between two `ConvertProgress` frames.
const CONVERSION_PROGRESS_INTERVAL: usize = 1000;

/// The `ConvertProgress` frames of one conversion: one every `CONVERSION_PROGRESS_INTERVAL` games,
/// one when a new database's search index is being built, and a final one. "Remove Duplicates"
/// reports only its `cleaning` frames.
pub(crate) struct ConversionProgress<R: tauri::Runtime> {
    app: tauri::AppHandle<R>,
    id: String,
    start: Instant,
    games: usize,
}

impl<R: tauri::Runtime> ConversionProgress<R> {
    pub(crate) fn new(app: tauri::AppHandle<R>, id: String) -> Self {
        Self {
            app,
            id,
            start: Instant::now(),
            games: 0,
        }
    }

    /// Counts one game from `source`, reporting before every thousandth.
    pub(crate) fn record(&mut self, source: &Option<String>) {
        if self.games.is_multiple_of(CONVERSION_PROGRESS_INTERVAL) {
            self.emit(source.clone(), None);
        }
        self.games += 1;
    }

    fn emit(&self, source_file_name: Option<String>, phase: Option<crate::progress::WorkPhase>) {
        let _ = ConvertProgress {
            id: self.id.clone(),
            imported_games: self.games as u32,
            elapsed_ms: self.start.elapsed().as_millis() as u32,
            source_file_name,
            phase,
            cleaned_steps: None,
            cleanup_steps: None,
        }
        .emit(&self.app);
    }

    /// Reports the duplicate removal: `done` of `total` steps.
    /// `imported_games` keeps the number of games copied.
    pub(crate) fn cleaning(&self, done: u64, total: u64) {
        let _ = ConvertProgress {
            id: self.id.clone(),
            imported_games: self.games as u32,
            elapsed_ms: self.start.elapsed().as_millis() as u32,
            source_file_name: None,
            phase: Some(crate::progress::WorkPhase::Cleaning),
            cleaned_steps: Some(u32::try_from(done).unwrap_or(u32::MAX)),
            cleanup_steps: Some(u32::try_from(total).unwrap_or(u32::MAX)),
        }
        .emit(&self.app);
    }
}

/// Writes into `database` in one transaction under its write lock: resolves it for
/// `DatabaseCreate`, captures the version history, prepares Title/Description, runs `write`, creates
/// the required indexes on a newly created database unless `write` already did, refreshes derived
/// data and finishes the search cache. A database this call created gets its search index right
/// after the commit, so its first search does not have to build it (f-20261209-05). `guard` runs
/// under the write lock before the connection opens. PGN import and database merge both go
/// through here.
#[allow(clippy::too_many_arguments)]
pub(crate) fn write_into_database<R: tauri::Runtime, T>(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    search_cache: &Arc<SearchCache>,
    database: &DatabaseHandle,
    app: tauri::AppHandle<R>,
    title: &str,
    description: Option<String>,
    progress_id: String,
    cancellation: &CancellationToken,
    guard: impl FnOnce() -> Result<(), Error>,
    write: impl FnOnce(&mut SqliteConnection, &mut ConversionProgress<R>) -> Result<T, Error>,
) -> Result<T, Error> {
    let target = resolve_database(authority, database, PathOperation::DatabaseCreate)?;
    let description = description.unwrap_or_default();
    let mut progress = ConversionProgress::new(app, progress_id);
    let mut value = None;
    let mut content_validated = false;
    let mut database_was_created = false;
    let result = repository.with_write_lock_cancellable(&target, cancellation, || {
        guard_database_mutation(authority, database, PathOperation::DatabaseCreate)?;
        // A brand-new empty database has no games table and is skipped by the capture.
        crate::version_history::capture_database_before_mutation(
            repository.version_store(),
            authority,
            database,
            &target,
            cancellation,
        );
        repository.ensure_schema_if_initialized(&target, cancellation)?;
        guard()?;
        let mut database_connection =
            repository.initialization_connection(&target, Some(cancellation))?;
        let db = &mut *database_connection;
        write_transaction(db, |db| {
            bump_revision_in_transaction(db, target.path(), cancellation, |db| {
                let (created, validated) =
                    migrations::prepare_database_with_validation(db, title, &description)?;
                database_was_created = created;
                content_validated = validated;
                value = Some(write(db, &mut progress)?);
                if created && !check_index_exists(db)? {
                    create_required_indexes(db)?;
                }
                super::game_patterns::fill_dirty_game_patterns(db, cancellation)?;
                refresh_derived_database_data(db)?;
                #[cfg(test)]
                CONVERSION_BEFORE_REVISION.run(&progress.id);
                Ok(())
            })
        })?;
        if content_validated {
            settle_wal(db, target.leaf());
            content_validation::publish_committed_pass(repository, authority, database, &target);
        }
        Ok(())
    });
    finish_search_cache_after_transaction(result, search_cache, &target)?;

    #[cfg(test)]
    CONVERSION_AFTER_COMMIT.run(&progress.id);

    if database_was_created && progress.games > 0 {
        progress.emit(None, Some(crate::progress::WorkPhase::SearchIndex));
        build_search_index_after_commit(
            authority,
            repository,
            search_cache,
            database,
            &target,
            &progress.id,
            cancellation,
        );
    }

    progress.emit(None, None);
    value.ok_or_else(|| Error::InvalidInput("the conversion wrote nothing".into()))
}

/// Builds the search index of a database a conversion has just committed. The database is complete
/// at this point, so a failure or a cancellation here only logs and the conversion still succeeds:
/// returning an error would make the renderer delete the target as a failed conversion. The next
/// search builds a missing index itself.
fn build_search_index_after_commit(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    search_cache: &Arc<SearchCache>,
    database: &DatabaseHandle,
    target: &DatabaseFileTarget,
    progress_id: &str,
    cancellation: &CancellationToken,
) {
    #[cfg(test)]
    let injected = CONVERSION_INDEX_FAILURE.with(|fail| fail.replace(false));
    #[cfg(not(test))]
    let injected = false;
    let result = if injected {
        Err(Error::InvalidInput("injected search index failure".into()))
    } else {
        super::search::load_search_index_cancellable(
            authority,
            repository,
            search_cache,
            database,
            cancellation,
        )
        .map(|_| ())
    };
    if let Err(error) = result {
        log::warn!(
            "search index for {:?} was not built after conversion {progress_id}; the next search builds it: {error}",
            target.path()
        );
    }
}

#[cfg(test)]
std::thread_local! {
    /// Makes the next post-conversion index build fail, for the failure path's test.
    pub(crate) static CONVERSION_INDEX_FAILURE: std::cell::Cell<bool> =
        const { std::cell::Cell::new(false) };
}

/// What `convert_sources_blocking` imported.
pub(crate) struct ConvertedSources<T> {
    /// Games imported per source.
    pub games: Vec<usize>,
    /// Games of all sources left out because Studio cannot store them (another variant, an
    /// unreadable start position).
    pub skipped: usize,
    /// `after_import`'s value.
    pub after: T,
}

/// Imports every source into `database` in one transaction. `after_import` runs inside that
/// transaction once all games are in, so a failure there rolls the import back with it. Returns
/// `None` without sources.
#[allow(clippy::too_many_arguments)]
pub(crate) fn convert_sources_blocking<R: tauri::Runtime, T>(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    search_cache: &Arc<SearchCache>,
    files: Vec<ImportSource>,
    database: DatabaseHandle,
    account: Option<AccountImportContext>,
    app: tauri::AppHandle<R>,
    title: String,
    description: Option<String>,
    progress_id: String,
    cancellation: &CancellationToken,
    after_import: impl FnOnce(&mut SqliteConnection) -> Result<T, Error>,
) -> Result<Option<ConvertedSources<T>>, Error> {
    #[cfg(test)]
    database_command_checkpoint("convert_pgn", &database);
    resolve_database(authority, &database, PathOperation::DatabaseCreate)?;

    if files.is_empty() {
        return Ok(None);
    }
    let mut games = vec![0usize; files.len()];
    let mut skipped = 0;
    let workspace_sources: Vec<FileWorkspaceHandle> = files
        .iter()
        .filter_map(|source| match source {
            ImportSource::Workspace(handle) => Some(handle.clone()),
            ImportSource::Staged { .. } => None,
        })
        .collect();

    let after = write_into_database(
        authority,
        repository,
        search_cache,
        &database,
        app,
        &title,
        description,
        progress_id,
        cancellation,
        || {
            if let Some(collections) = authority.collections()? {
                for source in &workspace_sources {
                    collections.guard_conversion_source(authority, source, cancellation)?;
                }
            }
            Ok(())
        },
        |db, progress| {
            let mut account_import = account
                .map(|account| AccountImporter::new(db, account, cancellation))
                .transpose()?;

            for (source_index, source) in files.into_iter().enumerate() {
                let mut context = ImportFileContext {
                    capability_id: match &source {
                        ImportSource::Workspace(handle) => Some(handle.path_ref().id.clone()),
                        ImportSource::Staged { .. } => None,
                    },
                    ..Default::default()
                };
                context.run(|context| {
                    cancellation_check(cancellation)?;
                    let uncompressed: Box<dyn std::io::Read + Send> = match source {
                        ImportSource::Workspace(file_handle) => {
                            let file = authority.with_paths(
                                &[Place::Stored(file_handle.path_ref())],
                                |authority| {
                                    context.display_name =
                                        Some(authority.display_name(file_handle.path_ref())?);
                                    let resolved = authority.resolve(
                                        file_handle.path_ref(),
                                        PathOperation::ReadPgn,
                                        &[],
                                    )?;
                                    resolved.into_read_file()
                                },
                            )??;
                            decompressing_reader(context.display_name.as_deref(), file)?
                        }
                        ImportSource::Staged { name, reader } => {
                            context.display_name = name;
                            reader
                        }
                    };
                    let current_file_name = context.display_name.clone();

                    let identity = account_import
                        .as_ref()
                        .map(|importer| importer.context.identity.clone());
                    skipped += read_import_games(
                        uncompressed,
                        context,
                        identity.as_ref(),
                        cancellation,
                        |game| {
                            let inserted = match account_import.as_mut() {
                                Some(importer) => importer.insert(db, game)?,
                                None => {
                                    game.insert_to_db(db)?;
                                    true
                                }
                            };
                            if !inserted {
                                return Ok(());
                            }
                            progress.record(&current_file_name);
                            games[source_index] += 1;
                            Ok(())
                        },
                    )?
                    .skipped;
                    Ok(())
                })?;
            }

            if let Some(importer) = account_import {
                importer.finish(db)?;
            }
            after_import(db)
        },
    )?;
    Ok(Some(ConvertedSources {
        games,
        skipped,
        after,
    }))
}

pub(super) fn decompressing_reader<R: std::io::Read + Send + 'static>(
    display_name: Option<&str>,
    file: R,
) -> std::io::Result<Box<dyn std::io::Read + Send>> {
    let extension = display_name
        .and_then(|name| std::path::Path::new(name).extension())
        .and_then(OsStr::to_str)
        .map(str::to_ascii_lowercase);
    match extension.as_deref() {
        Some("bz2") => Ok(Box::new(bzip2::read::MultiBzDecoder::new(file))),
        Some("zst") => Ok(Box::new(zstd::Decoder::new(file)?)),
        _ => Ok(Box::new(file)),
    }
}

pub fn generate_search_index(
    handle: &DatabaseHandle,
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    search_cache: &SearchCache,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    cancellation_check(cancellation)?;
    let linked = authority
        .collections()?
        .map(|service| service.is_linked(handle))
        .transpose()?
        .unwrap_or(false);
    if let Some(service) = authority.collections()? {
        service.resolve_database(authority, handle, PathOperation::DatabaseRead, cancellation)?;
    }
    let target = resolve_database(
        authority,
        handle,
        if linked {
            PathOperation::DatabaseRead
        } else {
            PathOperation::DatabaseMutate
        },
    )?;
    info!("Preparing search index for {:?}", target.path());
    repository.with_write_lock_cancellable(&target, cancellation, || {
        guard_database_mutation(
            authority,
            handle,
            if linked {
                PathOperation::DatabaseRead
            } else {
                PathOperation::DatabaseMutate
            },
        )?;
        repository.with_index_lock_cancellable(&target, cancellation, || {
            generate_search_index_locked(
                &target,
                repository,
                search_cache,
                cancellation,
                authority,
                handle,
            )
        })
    })
}

#[derive(Queryable)]
pub(super) struct SearchIndexGameRecord {
    id: i32,
    white_id: i32,
    black_id: i32,
    date: Option<String>,
    result: Option<String>,
    moves: Vec<u8>,
    fen: Option<String>,
    pawn_home: i32,
    white_material: i32,
    black_material: i32,
    white_elo: Option<i32>,
    black_elo: Option<i32>,
    time_control: Option<String>,
    /// `None` both for an unnamed event and for a game whose event row is missing.
    event_name: Option<String>,
}

pub(super) fn generate_search_index_locked(
    target: &DatabaseFileTarget,
    repository: &DatabaseRepository,
    search_cache: &SearchCache,
    cancellation: &CancellationToken,
    authority: &crate::infra::path_authority::SharedPathAuthority,
    file: &DatabaseHandle,
) -> Result<(), Error> {
    cancellation_check(cancellation)?;
    let linked = authority
        .collections()?
        .map(|service| service.is_linked(file))
        .transpose()?
        .unwrap_or(false);
    let mut database_connection = if linked {
        repository.connection(target, Some(cancellation))?
    } else {
        get_db_or_create(repository, target, Some(cancellation), authority, file)?
    };
    let db = &mut *database_connection;
    let index_leaf = search_index::preferred_sidecar_leaf(target.leaf());

    info!("Generating search index for {:?}", target.path());
    let start = Instant::now();

    settle_wal(db, target.leaf());

    let source =
        derived_writes::reset_index_source(repository, search_cache, target, cancellation)?;
    let outcome = sqlite_cancellation::with_sqlite_cancellation(cancellation, || {
        // A left join, so a game whose event row is missing still reaches the index.
        let rows = games::table
            .left_join(events::table)
            .select((
                games::id,
                games::white_id,
                games::black_id,
                games::date,
                games::result,
                games::moves,
                games::fen,
                games::pawn_home,
                games::white_material,
                games::black_material,
                games::white_elo,
                games::black_elo,
                games::time_control,
                events::name.nullable(),
            ))
            .load_iter::<SearchIndexGameRecord, DefaultLoadingMode>(db)?
            .map(|row| {
                cancellation_check(cancellation)?;
                let game = row.map_err(Error::from)?;
                SearchGameEntry::from_game_data_cancellable(
                    crate::db::search_index::SearchGameData {
                        id: game.id,
                        white_id: game.white_id,
                        black_id: game.black_id,
                        date: game.date,
                        result: game.result,
                        moves: game.moves,
                        fen: game.fen,
                        pawn_home: game.pawn_home,
                        white_material: game.white_material,
                        black_material: game.black_material,
                        white_elo: game.white_elo,
                        black_elo: game.black_elo,
                        time_control: game.time_control,
                        event_name: game.event_name,
                    },
                    cancellation,
                )
            });
        search_cache.invalidate_database(target);
        search_index::write_entries_to_at(
            target.parent(),
            &index_leaf,
            crate::infra::fs::NewEntryAccess::LikeSibling(target.leaf()),
            source,
            rows,
            cancellation,
        )
    })?;
    // Publication has committed once `write_entries_to_at` returns. From here on the durability
    // and cache-invalidation tail must finish even if cancellation arrives concurrently.
    let durability = crate::infra::fs::require_durable(
        outcome,
        crate::error::DurabilityStage::SearchIndexReplacement,
    );
    search_cache.invalidate_database(target);
    durability?;

    info!("Search index generated in {:?}", start.elapsed());
    Ok(())
}

/// Import progress for a PGN-to-database conversion. A conversion has no total
/// to divide by until it finishes, so this reports the counters the UI shows
/// rather than a percentage.
#[derive(Serialize, Deserialize, Debug, Clone, Type, tauri_specta::Event)]
pub struct ConvertProgress {
    pub id: String,
    pub imported_games: u32,
    pub elapsed_ms: u32,
    pub source_file_name: Option<String>,
    // Set while the conversion builds the new database's search index after its games are in,
    // and while a merge or "Remove Duplicates" removes duplicates (`Cleaning`).
    pub phase: Option<crate::progress::WorkPhase>,
    // While `phase` is `Cleaning`: steps done and steps in all.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub cleaned_steps: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub cleanup_steps: Option<u32>,
}

/// What a finished `convert_pgn` reports beyond the games the new database holds.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, Default, PartialEq, Eq, Type)]
pub struct ConvertSummary {
    /// Games of the sources that could not be read or stored and were left out.
    pub skipped_games: u32,
}

#[derive(Serialize, Deserialize, Debug, Clone, Type, tauri_specta::Event)]
pub struct DatabaseContentFailure {
    pub filename: String,
    pub message: String,
}

#[cfg(test)]
mod migration_gate_tests {
    use super::*;
    use crate::infra::path_authority::{
        DatabaseHandle, FolderSwitchKind, LegacyMigrationCandidate, PathAuthority, PathRef,
        SharedPathAuthority,
    };
    use std::collections::HashSet;
    use std::time::Duration;

    #[tokio::test]
    async fn convert_pgn_parked_past_shortened_ttl_still_claims_and_wakes_on_cancel() {
        let dir = tempfile::tempdir().unwrap();
        let authority = SharedPathAuthority::installed(
            PathAuthority::open(dir.path().join("auth.json"), vec![]).unwrap(),
        );
        let app = tauri::test::mock_app();
        let state = AppState {
            pgn_path_authority: authority,
            operations: crate::infra::operations::OperationRegistry::with_reservation_ttl(
                Duration::from_millis(40),
            ),
            ..AppState::default()
        };

        let mut gates = state
            .folder_switch
            .raise_migration_gates(vec![LegacyMigrationCandidate {
                kind: FolderSwitchKind::Database,
                source_root: PathRef {
                    id: "conv-ttl".into(),
                },
                source_identity: (61, 62),
                source_path: dir.path().join("legacy-db"),
                engine_descendants: HashSet::new(),
            }]);
        let (_, gate) = gates.pop().unwrap();

        let cancel_ticket = state.operations.prepare_conversion("main").unwrap();
        let claim_ticket = state.operations.prepare_conversion("main").unwrap();

        let s1 = state.clone();
        let a1 = app.handle().clone();
        let t1 = cancel_ticket.clone();
        let cancel_task = tokio::spawn(async move {
            convert_pgn_command_core(
                "conv-cancel".into(),
                vec![],
                DatabaseHandle::new(PathRef {
                    id: "dummy-db".into(),
                }),
                a1,
                "Test".into(),
                None,
                Some(&t1),
                None,
                "main",
                &s1,
            )
            .await
        });

        let s2 = state.clone();
        let a2 = app.handle().clone();
        let t2 = claim_ticket.clone();
        let claim_task = tokio::spawn(async move {
            convert_pgn_command_core(
                "conv-claim".into(),
                vec![],
                DatabaseHandle::new(PathRef {
                    id: "dummy-db".into(),
                }),
                a2,
                "Test".into(),
                None,
                Some(&t2),
                None,
                "main",
                &s2,
            )
            .await
        });

        // Wait past the 40ms reservation TTL and trigger `purge_expired`.
        tokio::time::sleep(Duration::from_millis(80)).await;
        let _trigger = state.operations.prepare_conversion("main").unwrap();

        assert!(
            !cancel_task.is_finished(),
            "convert_pgn_command_core must stay parked past TTL"
        );
        assert!(
            !claim_task.is_finished(),
            "convert_pgn_command_core must stay parked past TTL"
        );

        // 1. `cancel_conversion` wakes the parked conversion with `Error::Cancellation`.
        state
            .operations
            .cancel_conversion(&cancel_ticket, "main")
            .unwrap();
        let cancel_res = tokio::time::timeout(Duration::from_secs(2), cancel_task)
            .await
            .expect("cancel_conversion must wake parked convert_pgn_command_core")
            .unwrap();
        assert!(
            matches!(cancel_res, Err(Error::Cancellation)),
            "expected Error::Cancellation, got {cancel_res:?}"
        );

        // 2. Releasing the Database gate lets the second conversion claim its ticket past TTL
        // (must NOT fail with "conversion reservation is unknown or expired").
        gate.release();
        let claim_res = tokio::time::timeout(Duration::from_secs(5), claim_task)
            .await
            .expect("releasing Database gate must wake parked convert_pgn_command_core")
            .unwrap();
        match claim_res {
            Ok(_) => {}
            Err(Error::Conflict(msg)) if msg.contains("reservation") => {
                panic!("parked conversion ticket expired past shortened TTL: {msg}");
            }
            Err(_) => {
                // Claim succeeded; downstream empty-file/dummy-db handling returned its own error.
            }
        }
    }
}

#[cfg(test)]
mod download_check_tests {
    use super::*;

    const GAME: &str = "[Event \"A\"]\n[Result \"*\"]\n\n1. e4 e5 *\n\n";

    fn check(pgn: &str, max_games: usize) -> Result<usize, DownloadImportError> {
        check_download_pgn(pgn.as_bytes(), max_games, &CancellationToken::new())
    }

    #[test]
    fn a_download_is_refused_unless_every_game_imports_completely() {
        assert!(matches!(check(GAME, 5), Ok(1)));
        assert!(matches!(check(&GAME.repeat(3), 3), Ok(3)));
        // No game at all.
        assert!(matches!(check("", 5), Err(DownloadImportError::Invalid)));
        // More games than a Library file may hold.
        assert!(matches!(
            check(&GAME.repeat(3), 2),
            Err(DownloadImportError::Invalid)
        ));
        // One game of several has a move that cannot be played: it would be lost on import.
        let unplayable =
            format!("{GAME}[Event \"B\"]\n[Result \"*\"]\n\n1. e4 e5 2. Ke3 *\n\n{GAME}");
        assert!(matches!(
            check(&unplayable, 5),
            Err(DownloadImportError::Invalid)
        ));
    }
}
