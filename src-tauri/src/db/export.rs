//! PGN export of a database.

use super::*;

pub(super) struct PgnGame {
    orientation: Option<String>,
    scoresheet_photos: Option<String>,
    event: Option<String>,
    site: Option<String>,
    date: Option<String>,
    time: Option<String>,
    round: Option<String>,
    white: Option<String>,
    black: Option<String>,
    result: Option<String>,
    time_control: Option<String>,
    eco: Option<String>,
    white_elo: Option<String>,
    black_elo: Option<String>,
    ply_count: Option<String>,
    fen: Option<String>,
    moves: Option<String>,
}

pub(super) fn write_decoded_pgn_tag(
    writer: &mut impl Write,
    name: &str,
    value: &str,
) -> Result<(), Error> {
    writeln!(writer, "[{name} \"{}\"]", escape_pgn_tag_value(value))?;
    Ok(())
}

impl PgnGame {
    fn write(&self, writer: &mut impl Write) -> Result<(), Error> {
        // Event, Site, Date, UTCTime, and Result retain RawHeader's escaped spelling in existing
        // databases. The fields written through write_decoded_pgn_tag were decoded on import.
        writeln!(
            writer,
            "[Event \"{}\"]",
            self.event.as_deref().unwrap_or("?")
        )?;
        writeln!(writer, "[Site \"{}\"]", self.site.as_deref().unwrap_or("?"))?;
        // f-20261115-07: an absent Date or Round (NULL or any d-20261102-06 marker) is written
        // as the PGN-standard unknown marker, which duplicate cleanup reads as absent.
        writeln!(
            writer,
            "[Date \"{}\"]",
            SignatureField::Date
                .normalize(&self.date)
                .as_deref()
                .unwrap_or(GameSignature::ABSENT_DATE)
        )?;
        if let Some(time) = self.time.as_deref() {
            if !time.is_empty() {
                writeln!(writer, "[UTCTime \"{}\"]", time)?;
            }
        }
        write_decoded_pgn_tag(
            writer,
            "Round",
            SignatureField::Round
                .normalize(&self.round)
                .as_deref()
                .unwrap_or("?"),
        )?;
        write_decoded_pgn_tag(writer, "White", self.white.as_deref().unwrap_or("?"))?;
        write_decoded_pgn_tag(writer, "Black", self.black.as_deref().unwrap_or("?"))?;
        writeln!(
            writer,
            "[Result \"{}\"]",
            self.result.as_deref().unwrap_or("*")
        )?;
        if let Some(time_control) = self.time_control.as_deref() {
            write_decoded_pgn_tag(writer, "TimeControl", time_control)?;
        }
        if let Some(eco) = self.eco.as_deref() {
            write_decoded_pgn_tag(writer, "ECO", eco)?;
        }
        if let Some(white_elo) = self.white_elo.as_deref() {
            if white_elo == "0" {
                writeln!(writer, "[WhiteElo \"-\"]")?;
            } else {
                writeln!(writer, "[WhiteElo \"{}\"]", white_elo)?;
            }
        }
        if let Some(black_elo) = self.black_elo.as_deref() {
            if black_elo == "0" {
                writeln!(writer, "[BlackElo \"-\"]")?;
            } else {
                writeln!(writer, "[BlackElo \"{}\"]", black_elo)?;
            }
        }
        if let Some(ply_count) = self.ply_count.as_deref() {
            writeln!(writer, "[PlyCount \"{}\"]", ply_count)?;
        }
        if let Some(fen) = self.fen.as_deref() {
            writeln!(writer, "[SetUp \"1\"]")?;
            write_decoded_pgn_tag(writer, "FEN", fen)?;
        }
        if let Some(orientation) = self.orientation.as_deref() {
            write_decoded_pgn_tag(writer, "Orientation", orientation)?;
        }
        if let Some(photos) = self
            .scoresheet_photos
            .as_deref()
            .and_then(crate::coach::scoresheet_photo_store::validate_scoresheet_photos_tag)
        {
            write_decoded_pgn_tag(
                writer,
                crate::coach::scoresheet_photo_store::SCORESHEET_PHOTOS_TAG,
                photos,
            )?;
        }
        writeln!(writer)?;
        if let Some(moves) = self.moves.as_deref() {
            if !moves.is_empty() {
                write!(writer, "{} ", moves)?;
            }
        }
        match self.result.as_deref() {
            Some("1-0") => writeln!(writer, "1-0"),
            Some("0-1") => writeln!(writer, "0-1"),
            Some("1/2-1/2") => writeln!(writer, "1/2-1/2"),
            _ => writeln!(writer, "*"),
        }?;
        writeln!(writer)?;
        Ok(())
    }
}

#[tauri::command]
#[specta::specta]
pub async fn export_to_pgn(
    file: DatabaseHandle,
    destination: FileWorkspaceHandle,
    selection: Option<GameSelection>,
    state: tauri::State<'_, AppState>,
) -> Result<(), Error> {
    // A selection is checked before the save dialog's grant is consumed.
    let selection = selection.map(GameSelection::into_query).transpose()?;
    state
        .folder_switch
        .wait_for_migration(
            crate::infra::path_authority::FolderSwitchKind::Database,
            None,
        )
        .await?;
    let operation = state.operations.accept("export_to_pgn")?;
    let cancellation = operation.token();
    let authority = state.pgn_path_authority.clone();
    let repository = Arc::clone(&state.database_repository);
    // Exporting over a Library PGN file replaces it whole, so the file's current content is saved
    // as a version first (d-20261201-07). Any other destination (a Save dialog grant) is written
    // exactly as before; resolving it here would consume a one-shot grant.
    let versioned =
        authority.with_mut(|authority| authority.is_versionable_pgn(destination.path_ref()))?;
    let overwrite = if versioned {
        Some((
            crate::pgn::resolve_pgn(&state, &destination, PathOperation::WritePgn)?,
            state.pgn_repository.clone(),
            crate::pgn::PgnCapabilityRebind::new(authority.clone(), &destination),
        ))
    } else {
        None
    };
    let export = move |cancellation: CancellationToken| async move {
        BLOCKING_GATEWAY
            .spawn_cancellable(cancellation, move |token| {
                export_to_pgn_blocking(&authority, &repository, file, destination, selection, token)
            })
            .await
    };
    crate::infra::operations::run_native_operation(operation, "export_to_pgn", async move {
        match overwrite {
            Some((resolved, pgn_repository, rebind)) => {
                crate::pgn::with_pgn_overwrite(
                    resolved,
                    pgn_repository,
                    rebind,
                    cancellation,
                    export,
                )
                .await
            }
            None => export(cancellation).await,
        }
    })
    .await
}

pub(super) fn export_to_pgn_blocking(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    file: DatabaseHandle,
    destination: FileWorkspaceHandle,
    selection: Option<GameQuery>,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    #[cfg(test)]
    database_command_checkpoint("export_to_pgn", &file);
    let target = resolve_database(authority, &file, PathOperation::DatabaseExport)?;
    let (mut resolved, snapshot) = authority.with_mut(|authority| {
        let resolved = authority.resolve(destination.path_ref(), PathOperation::WritePgn, &[])?;
        let snapshot = resolved.pgn_snapshot()?;
        Ok::<_, Error>((resolved, snapshot))
    })??;

    // A linked index exports its source text (the selected games' text through
    // `write_selection_pgn`).
    let collection_source = match &selection {
        None => authority
            .collections()?
            .map(|service| service.export_snapshot(authority, &file, cancellation))
            .transpose()?
            .flatten(),
        Some(_) => None,
    };
    if authority
        .collections()?
        .map(|service| service.contains_source(&destination))
        .transpose()?
        .unwrap_or(false)
    {
        return Err(Error::Conflict(
            "choose an export destination outside active collections".into(),
        ));
    }
    let mut database_connection = if collection_source.is_none() && selection.is_none() {
        Some(get_db_or_create(
            repository,
            &target,
            Some(cancellation),
            authority,
            &file,
        )?)
    } else {
        None
    };

    let installed = resolved.replace_pgn_atomic(snapshot, cancellation, |_, temporary| {
        if let Some(source) = &collection_source {
            let mut bytes = source.file.try_clone()?;
            crate::pgn::copy_range(&mut bytes, temporary, 0, source.revision.size, cancellation)?;
            if source.current_revision()? != source.revision {
                return Err(Error::StaleGame);
            }
            return Ok(());
        }
        if let Some(query) = &selection {
            return write_selection_pgn(
                authority,
                repository,
                &file,
                query.clone(),
                temporary,
                cancellation,
            )
            .map(|_| ());
        }
        let db = &mut **database_connection
            .as_mut()
            .ok_or_else(|| Error::Conflict("database export source is unavailable".into()))?;
        stream_database_to_pgn(db, temporary, false, cancellation, None)
    })?;
    crate::infra::fs::require_durable(
        installed.outcome,
        crate::error::DurabilityStage::DatabasePgnReplacement,
    )
}

pub(crate) const EXPORT_TOO_MANY_GAMES: &str = "database exceeds maximum game count for PGN export";
const EXPORT_INVALID_FEN_FRAGMENT: &str = " has invalid FEN: ";
const EXPORT_INVALID_MOVETEXT_FRAGMENT: &str = " has invalid movetext: ";

pub(super) fn is_export_too_many_games(error: &Error) -> bool {
    matches!(error.unlabelled(), Error::ResourceLimit(message) if message == EXPORT_TOO_MANY_GAMES)
}

pub(super) fn is_export_game_invalid_input(error: &Error) -> bool {
    matches!(
        error.unlabelled(),
        Error::InvalidInput(message)
            if message.starts_with("game ")
                && (message.contains(EXPORT_INVALID_FEN_FRAGMENT)
                    || message.contains(EXPORT_INVALID_MOVETEXT_FRAGMENT))
    )
}

/// One exported game: its row, both players, its event and site, and its scoresheet photos.
type ExportRow = (Game, Player, Player, Event, Site, Option<String>);

/// The joins every exported game is read with: both players, the event and the site.
macro_rules! export_joins {
    ($white:ident, $black:ident) => {
        games::table
            .inner_join($white.on(games::white_id.eq($white.field(players::id))))
            .inner_join($black.on(games::black_id.eq($black.field(players::id))))
            .inner_join(events::table.on(games::event_id.eq(events::id)))
            .inner_join(sites::table.on(games::site_id.eq(sites::id)))
    };
}

/// Games read per statement while exporting a selection.
const EXPORT_SELECTION_BATCH: usize = 500;

/// Writes the games of database `file` that `query` lists (a selection, see
/// `GameSelection::into_query`) as PGN, in the list's order, and returns how many: a linked
/// index writes each game's source text, any other database its stored games. Export and copy
/// both write a selection through here.
pub(super) fn write_selection_pgn<W: Write>(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    file: &DatabaseHandle,
    query: GameQuery,
    mut destination: W,
    cancellation: &CancellationToken,
) -> Result<usize, Error> {
    if let Some(service) = authority.collections()? {
        if let Some(mut listed) =
            service.listed_sources(authority, file, query.clone(), cancellation)?
        {
            if listed.games.is_empty() {
                return Err(Error::InvalidInput(NO_GAMES_SELECTED.into()));
            }
            listed.write_games(&mut destination, cancellation)?;
            return Ok(listed.games.len());
        }
    }
    let target = resolve_database(authority, file, PathOperation::DatabaseExport)?;
    let mut connection =
        get_db_or_create(repository, &target, Some(cancellation), authority, file)?;
    stream_selection_to_pgn(
        &mut connection,
        authority,
        file,
        query,
        destination,
        cancellation,
    )
}

fn stream_selection_to_pgn<W: Write>(
    db: &mut SqliteConnection,
    authority: &crate::infra::path_authority::SharedPathAuthority,
    file: &DatabaseHandle,
    query: GameQuery,
    mut destination: W,
    cancellation: &CancellationToken,
) -> Result<usize, Error> {
    // One read transaction: the IDs and every batch come from the same snapshot.
    db.transaction::<_, Error, _>(|db| {
        let ids = queries::game_list_ids(db, authority, file, query, cancellation)?;
        if ids.is_empty() {
            return Err(Error::InvalidInput(NO_GAMES_SELECTED.into()));
        }
        for batch in ids.chunks(EXPORT_SELECTION_BATCH) {
            let rows = load_export_rows(db, batch, cancellation)?;
            write_pgn_rows_with_photos(
                &mut destination,
                rows.into_iter().map(Ok::<_, Error>),
                cancellation,
                None,
            )?;
        }
        Ok(ids.len())
    })
}

pub(crate) const NO_GAMES_SELECTED: &str = "no games selected";

/// The export rows of `ids`, in that order. A game deleted since the IDs were read is a stale
/// selection.
fn load_export_rows(
    db: &mut SqliteConnection,
    ids: &[i32],
    cancellation: &CancellationToken,
) -> Result<Vec<ExportRow>, Error> {
    let (white_players, black_players) = diesel::alias!(players as white, players as black);
    let base = export_joins!(white_players, black_players).filter(games::id.eq_any(ids));
    let rows: Vec<ExportRow> = if scoresheet_photos_table_exists(db)? {
        let query = base
            .left_join(scoresheet_photos::table.on(games::id.eq(scoresheet_photos::game_id)))
            .select((
                games::all_columns,
                white_players.fields(players::all_columns),
                black_players.fields(players::all_columns),
                events::all_columns,
                sites::all_columns,
                scoresheet_photos::photos.nullable(),
            ));
        sqlite_cancellation::with_sqlite_cancellation(cancellation, || query.load(db))?
    } else {
        let query = base.select((
            games::all_columns,
            white_players.fields(players::all_columns),
            black_players.fields(players::all_columns),
            events::all_columns,
            sites::all_columns,
        ));
        sqlite_cancellation::with_sqlite_cancellation(cancellation, || {
            query.load::<(Game, Player, Player, Event, Site)>(db)
        })?
        .into_iter()
        .map(|(game, white, black, event, site)| (game, white, black, event, site, None))
        .collect()
    };
    let mut by_id: std::collections::HashMap<i32, ExportRow> =
        rows.into_iter().map(|row| (row.0.id, row)).collect();
    ids.iter()
        .map(|id| by_id.remove(id).ok_or(Error::StaleGame))
        .collect()
}

pub(crate) fn stream_database_to_pgn<W: Write>(
    db: &mut SqliteConnection,
    destination: W,
    order_by_id: bool,
    cancellation: &CancellationToken,
    max_games: Option<usize>,
) -> Result<(), Error> {
    let (white_players, black_players) = diesel::alias!(players as white, players as black);
    let base = export_joins!(white_players, black_players);
    if scoresheet_photos_table_exists(db)? {
        let mut query = base
            .left_join(scoresheet_photos::table.on(games::id.eq(scoresheet_photos::game_id)))
            .select((
                games::all_columns,
                white_players.fields(players::all_columns),
                black_players.fields(players::all_columns),
                events::all_columns,
                sites::all_columns,
                scoresheet_photos::photos.nullable(),
            ))
            .into_boxed();
        if order_by_id {
            query = query.order(games::id.asc());
        }
        let rows = query
            .load_iter::<(Game, Player, Player, Event, Site, Option<String>), DefaultLoadingMode>(
                db,
            )?;
        write_pgn_rows_with_photos(destination, rows, cancellation, max_games)
    } else {
        let mut query = base.into_boxed();
        if order_by_id {
            query = query.order(games::id.asc());
        }
        let rows =
            query.load_iter::<(Game, Player, Player, Event, Site), DefaultLoadingMode>(db)?;
        write_pgn_rows(destination, rows, cancellation, max_games)
    }
}

pub(super) fn write_pgn_rows<W, I>(
    destination: W,
    rows: I,
    cancellation: &CancellationToken,
    max_games: Option<usize>,
) -> Result<(), Error>
where
    W: Write,
    I: IntoIterator<Item = diesel::QueryResult<(Game, Player, Player, Event, Site)>>,
{
    write_pgn_rows_with_photos(
        destination,
        rows.into_iter().map(|row| {
            row.map(|(game, white, black, event, site)| (game, white, black, event, site, None))
        }),
        cancellation,
        max_games,
    )
}

pub(super) fn write_pgn_rows_with_photos<W, I, E>(
    destination: W,
    rows: I,
    cancellation: &CancellationToken,
    max_games: Option<usize>,
) -> Result<(), Error>
where
    W: Write,
    I: IntoIterator<Item = Result<ExportRow, E>>,
    E: Into<Error>,
{
    let mut writer = BufWriter::new(destination);
    let mut rows = rows.into_iter();
    let mut written_games: usize = 0;
    loop {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let Some(row) = rows.next() else { break };
        let (game, white, black, event, site, scoresheet_photos) = row.map_err(Into::into)?;
        if let Some(limit) = max_games {
            if written_games >= limit {
                return Err(Error::ResourceLimit(EXPORT_TOO_MANY_GAMES.into()));
            }
        }
        #[cfg(test)]
        EXPORT_ROW_COUNT.with(|counter| {
            if let Some(counter) = counter.borrow().as_ref() {
                counter.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            }
        });
        #[cfg(test)]
        if let Some(block) = take_export_write_block() {
            block.entered.wait();
            block.release.wait();
        }
        let initial_fen = game
            .fen
            .as_deref()
            .map(|fen| {
                Fen::from_ascii(fen.as_bytes()).map_err(|error| {
                    Error::InvalidInput(format!(
                        "game {}{EXPORT_INVALID_FEN_FRAGMENT}{error}",
                        game.id
                    ))
                })
            })
            .transpose()?
            .unwrap_or_default();
        let moves = decode_game_to_movetext(&game.moves, initial_fen).map_err(|error| {
            Error::InvalidInput(format!(
                "game {}{EXPORT_INVALID_MOVETEXT_FRAGMENT}{error}",
                game.id
            ))
        })?;
        PgnGame {
            orientation: game.orientation,
            scoresheet_photos,
            event: event
                .name
                .filter(|name| event.id != 0 && database_index_name(Some(name)).is_some()),
            site: site
                .name
                .filter(|name| site.id != 0 && database_index_name(Some(name)).is_some()),
            date: game.date,
            time: game.time,
            round: game.round,
            white: white
                .name
                .filter(|name| white.id != 0 && database_index_name(Some(name)).is_some()),
            black: black
                .name
                .filter(|name| black.id != 0 && database_index_name(Some(name)).is_some()),
            result: game.result,
            time_control: game.time_control,
            eco: game.eco,
            white_elo: game.white_elo.map(|elo| elo.to_string()),
            black_elo: game.black_elo.map(|elo| elo.to_string()),
            ply_count: game.ply_count.map(|count| count.to_string()),
            fen: game.fen,
            moves: Some(moves),
        }
        .write(&mut writer)?;
        written_games += 1;
    }
    writer.flush()?;
    Ok(())
}

#[cfg(test)]
pub(super) struct ExportWriteBlock {
    pub(super) entered: std::sync::Barrier,
    pub(super) release: std::sync::Barrier,
}

#[cfg(test)]
std::thread_local! {
    pub(super) static EXPORT_WRITE_BLOCK: std::cell::RefCell<Option<Arc<ExportWriteBlock>>> = const {
        std::cell::RefCell::new(None)
    };
    pub(super) static EXPORT_ROW_COUNT: std::cell::RefCell<Option<Arc<std::sync::atomic::AtomicUsize>>> = const {
        std::cell::RefCell::new(None)
    };
}

#[cfg(test)]
pub(super) fn take_export_write_block() -> Option<Arc<ExportWriteBlock>> {
    EXPORT_WRITE_BLOCK.with(|block| block.borrow_mut().take())
}
