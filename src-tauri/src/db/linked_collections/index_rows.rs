//! The disposable index of a collection: building its rows and qualifying them by generation.
use super::*;

#[derive(QueryableByName)]
struct MetadataRow {
    #[diesel(sql_type = Text)]
    name: String,
    #[diesel(sql_type = diesel::sql_types::Nullable<Text>)]
    value: Option<String>,
}

pub(super) fn has_info_table(db: &mut SqliteConnection) -> Result<bool, Error> {
    #[derive(QueryableByName)]
    struct Row {
        #[diesel(sql_type = diesel::sql_types::BigInt)]
        count: i64,
    }
    Ok(
        sql_query("SELECT count(*) AS count FROM sqlite_master WHERE type='table' AND name='Info'")
            .get_result::<Row>(db)?
            .count
            != 0,
    )
}

#[derive(QueryableByName)]
pub(super) struct ListedSourceRow {
    #[diesel(sql_type = diesel::sql_types::Integer)]
    pub(super) game_id: i32,
    #[diesel(sql_type = diesel::sql_types::Integer)]
    pub(super) ordinal: i32,
    #[diesel(sql_type = Text)]
    pub(super) stamp: String,
}

#[derive(QueryableByName)]
pub(super) struct LocatorRow {
    #[diesel(sql_type = diesel::sql_types::Integer)]
    pub(super) game_id: i32,
    #[diesel(sql_type = diesel::sql_types::Integer)]
    pub(super) ordinal: i32,
    #[diesel(sql_type = Text)]
    pub(super) stamp: String,
}

/// The numbers the games of an index had, which its rebuild gives them again: Coach reviews, notes,
/// lessons and chat links keep a game's number, and an edit of one game must not move all the
/// others. A game keeps its number while its text is unchanged, or while its players, date, time,
/// start position and main line are (its comments, variations or other tags were edited).
///
/// Numbers stay in file order. The first game that had none therefore ends the reuse: it gets a
/// new number above all earlier ones, and so does every game after it.
#[derive(Default)]
struct PriorNumbers {
    /// In file order.
    games: VecDeque<PriorGame>,
}

struct PriorGame {
    id: i32,
    stamp: String,
    /// Only for a game whose text the file no longer holds (as often).
    identity: Option<String>,
}

impl PriorNumbers {
    fn load(
        db: &mut SqliteConnection,
        source: &mut (impl Read + Seek),
        ranges: &[pgn::GameRange],
        cancellation: &CancellationToken,
    ) -> Result<Self, Error> {
        if !migrations::table_exists(db, "LinkedSource")? {
            return Ok(Self::default());
        }
        let rows = sql_query(
            "SELECT l.GameID AS game_id,l.Ordinal AS ordinal,l.Stamp AS stamp FROM LinkedSource l \
             JOIN Games g ON g.ID=l.GameID ORDER BY l.Ordinal",
        )
        .load::<ListedSourceRow>(db)?;
        if rows.is_empty() {
            return Ok(Self::default());
        }
        // How often the index holds each text beyond the times the file still does.
        let mut gone: HashMap<String, i64> = HashMap::with_capacity(rows.len());
        for row in &rows {
            *gone.entry(row.stamp.clone()).or_default() += 1;
        }
        for range in ranges {
            cancellation_check(cancellation)?;
            match pgn::read_range_bytes(source, *range, cancellation) {
                Ok(bytes) => {
                    if let Some(count) = gone.get_mut(&pgn::game_stamp(&bytes)) {
                        *count -= 1;
                    }
                }
                // Too large to index, so it never had a number.
                Err(Error::ResourceLimit(_)) => {}
                Err(error) => return Err(error),
            }
        }
        let mut games = VecDeque::with_capacity(rows.len());
        let mut last = 0;
        for row in rows {
            cancellation_check(cancellation)?;
            // Numbers in file order are what the reuse keeps; an index without it is renumbered.
            if row.game_id <= last {
                return Ok(Self::default());
            }
            last = row.game_id;
            let identity = if gone.get(&row.stamp).is_some_and(|count| *count > 0) {
                Some(stored_rebuild_identity(db, row.game_id)?)
            } else {
                None
            };
            games.push_back(PriorGame {
                id: row.game_id,
                stamp: row.stamp,
                identity,
            });
        }
        Ok(Self { games })
    }

    /// The number `game`, the next one of the file, had; `None` gives it a new one.
    fn take(&mut self, stamp: &str, game: &TempGame) -> Option<i32> {
        if self.games.is_empty() {
            return None;
        }
        let identity = rebuild_identity(
            game.white_name.as_deref(),
            game.black_name.as_deref(),
            game.date.as_deref(),
            game.time.as_deref(),
            game.fen.as_deref(),
            &game.moves,
        );
        let found = self.games.iter().position(|prior| {
            prior.stamp == stamp || prior.identity.as_deref() == Some(identity.as_str())
        });
        match found {
            Some(index) => self.games.drain(..=index).next_back().map(|prior| prior.id),
            None => {
                self.games.clear();
                None
            }
        }
    }
}

/// What makes an edited game the same game for [`PriorNumbers`].
fn rebuild_identity(
    white: Option<&str>,
    black: Option<&str>,
    date: Option<&str>,
    time: Option<&str>,
    fen: Option<&str>,
    moves: &[u8],
) -> String {
    // An absent player ("?", "") is indexed as the player "Unknown".
    let name = |name: Option<&str>| {
        super::super::name_identity::normalize_name(
            super::super::database_index_name(name).unwrap_or("Unknown"),
        )
    };
    let mut digest = Sha256::new();
    for field in [
        name(white),
        name(black),
        date.unwrap_or_default().to_owned(),
        time.unwrap_or_default().to_owned(),
        fen.unwrap_or_default().to_owned(),
    ] {
        digest.update((field.len() as u64).to_le_bytes());
        digest.update(field.as_bytes());
    }
    digest.update(iter_mainline_move_bytes(moves).collect::<Vec<_>>());
    format!("{:x}", digest.finalize())
}

/// [`rebuild_identity`] of an indexed game.
fn stored_rebuild_identity(db: &mut SqliteConnection, id: i32) -> Result<String, Error> {
    use diesel::sql_types::{Binary, Integer, Nullable};
    #[derive(QueryableByName)]
    struct Row {
        #[diesel(sql_type = Nullable<Text>)]
        white: Option<String>,
        #[diesel(sql_type = Nullable<Text>)]
        black: Option<String>,
        #[diesel(sql_type = Nullable<Text>)]
        date: Option<String>,
        #[diesel(sql_type = Nullable<Text>)]
        time: Option<String>,
        #[diesel(sql_type = Nullable<Text>)]
        fen: Option<String>,
        #[diesel(sql_type = Binary)]
        moves: Vec<u8>,
    }
    let row = sql_query(
        "SELECT w.Name AS white,b.Name AS black,g.Date AS date,g.UTCTime AS time,g.FEN AS fen,\
         g.Moves AS moves FROM Games g LEFT JOIN Players w ON w.ID=g.WhiteID \
         LEFT JOIN Players b ON b.ID=g.BlackID WHERE g.ID=?",
    )
    .bind::<Integer, _>(id)
    .get_result::<Row>(db)?;
    Ok(rebuild_identity(
        row.white.as_deref(),
        row.black.as_deref(),
        row.date.as_deref(),
        row.time.as_deref(),
        row.fen.as_deref(),
        &row.moves,
    ))
}

/// Match headers within this collection only. Rebuild ids and source positions are not identity.
pub(in crate::db) fn recent_game_id(
    db: &mut SqliteConnection,
    file: &DatabaseHandle,
    authority: &SharedPathAuthority,
    identity: &LinkedGameIdentity,
    game_id: i32,
    cancellation: &CancellationToken,
) -> Result<Option<i32>, Error> {
    let Some(service) = authority.collections()? else {
        return Ok(Some(game_id));
    };
    let records = CollectionService::state(&mut *service.lock(cancellation)?)?
        .records
        .clone();
    if !records.iter().any(|record| {
        record.database.as_ref() == Some(file)
            && record.id.to_string() == identity.locator.collection
    }) {
        return Ok(Some(game_id));
    }
    #[derive(QueryableByName)]
    struct IdRow {
        #[diesel(sql_type = diesel::sql_types::Integer)]
        id: i32,
    }
    let signature = identity.signature.normalized();
    let predicate = SignatureField::ALL
        .into_iter()
        .map(|field| format!("{} IS ?", field.normalized_sql()))
        .collect::<Vec<_>>()
        .join(" AND ");
    let query = format!(
        "SELECT g.ID AS id FROM Games g
        JOIN Players w ON w.ID=g.WhiteID JOIN Players b ON b.ID=g.BlackID
        JOIN Events e ON e.ID=g.EventID JOIN Sites s ON s.ID=g.SiteID
        JOIN LinkedSource l ON l.GameID=g.ID WHERE {predicate}
        ORDER BY (l.Stamp=?) DESC, ABS(CAST(l.Ordinal AS BIGINT)-?), l.Ordinal LIMIT 1"
    );
    sqlite_cancellation::with_sqlite_cancellation(cancellation, || {
        sql_query(query)
            .bind::<diesel::sql_types::Nullable<Text>, _>(signature.white)
            .bind::<diesel::sql_types::Nullable<Text>, _>(signature.black)
            .bind::<diesel::sql_types::Nullable<Text>, _>(signature.event)
            .bind::<diesel::sql_types::Nullable<Text>, _>(signature.site)
            .bind::<diesel::sql_types::Nullable<Text>, _>(signature.date)
            .bind::<diesel::sql_types::Nullable<Text>, _>(signature.round)
            .bind::<Text, _>(&identity.locator.stamp)
            .bind::<diesel::sql_types::Integer, _>(identity.locator.ordinal)
            .get_result::<IdRow>(db)
            .optional()
    })
    .map(|row| row.map(|row| row.id))
}

pub(in crate::db) fn qualify_games(
    db: &mut SqliteConnection,
    file: &DatabaseHandle,
    authority: &SharedPathAuthority,
    games: &mut [NormalizedGame],
) -> Result<(), Error> {
    let Some(service) = authority.collections()? else {
        return Ok(());
    };
    let records = CollectionService::state(&mut *service.lock(&CancellationToken::new())?)?
        .records
        .clone();
    let Some(record) = records
        .iter()
        .find(|record| record.database.as_ref() == Some(file))
    else {
        return Ok(());
    };
    let (generation, _) = linked_metadata(db)?.ok_or(Error::StaleGame)?;
    for game in games {
        let row =
            sql_query("SELECT GameID AS game_id,Ordinal AS ordinal,Stamp AS stamp FROM LinkedSource WHERE GameID=?")
                .bind::<diesel::sql_types::Integer, _>(game.id)
                .get_result::<LocatorRow>(db)?;
        game.linked = Some(LinkedGameLocator {
            collection: record.id.to_string(),
            generation: generation.clone(),
            ordinal: row.ordinal,
            stamp: row.stamp,
        });
    }
    service.validate_result(authority, file, &Some(generation))
}

pub(in crate::db) fn linked_metadata(
    db: &mut SqliteConnection,
) -> Result<Option<(String, i32)>, Error> {
    let rows: Vec<MetadataRow> = sql_query("SELECT Name AS name,Value AS value FROM Info WHERE Name IN ('LinkedGeneration','LinkedOmitted')").load(db)?;
    let generation = rows
        .iter()
        .find(|row| row.name == "LinkedGeneration")
        .and_then(|row| row.value.clone());
    Ok(generation.map(|generation| {
        (
            generation,
            rows.iter()
                .find(|row| row.name == "LinkedOmitted")
                .and_then(|row| row.value.as_ref())
                .and_then(|value| value.parse().ok())
                .unwrap_or_default(),
        )
    }))
}

pub(in crate::db) fn read_snapshot<T>(
    db: &mut SqliteConnection,
    authority: &SharedPathAuthority,
    file: &DatabaseHandle,
    read: impl FnOnce(&mut SqliteConnection) -> Result<T, Error>,
) -> Result<T, Error> {
    let Some(service) = authority.collections()? else {
        return read(db);
    };
    if !service.is_linked(file)? {
        return read(db);
    }
    db.transaction::<_, Error, _>(|db| {
        let generation = linked_metadata(db)?
            .map(|(generation, _)| generation)
            .ok_or(Error::StaleGame)?;
        let value = read(db)?;
        service.validate_result(authority, file, &Some(generation))?;
        Ok(value)
    })
}

impl CollectionService {
    /// A single transaction publishes rows, byte locators, digest and DataRevision.
    /// Provider membership is reconciled separately by batch and legacy identity processing.
    /// Failed builds leave the previous generation unavailable through the authority facade.
    pub(super) fn refresh(
        &self,
        authority: &SharedPathAuthority,
        id: Uuid,
        cancellation: &CancellationToken,
    ) -> Result<(String, i32), Error> {
        self.rebuild_index(authority, id, false, cancellation)
    }

    /// The generation and omitted count the index holds, `None` without a usable one. Callers
    /// may hold a short-work permit, so a locked index is waited for only as long as other
    /// metadata reads wait, not the 30 s of an ordinary connection.
    pub(super) fn index_metadata(
        &self,
        target: &DatabaseFileTarget,
        cancellation: &CancellationToken,
    ) -> Result<Option<(String, i32)>, Error> {
        let read = self
            .repository
            .schema_access(target, Some(cancellation))
            .and_then(|access| match access {
                repository::SchemaAccess::Current(mut db) => linked_metadata(&mut db),
                repository::SchemaAccess::Upgrade(_) => Ok(None),
                repository::SchemaAccess::Failed(error) => Err(Error::Shared(error)),
            });
        match read {
            Err(error)
                if error.is_database_busy() || migrations::is_uninitialized_database(&error) =>
            {
                Ok(None)
            }
            read => read,
        }
    }

    /// What an index that already holds the source's current games answers, read without the write
    /// lock. `None` leaves the answer to the rebuild, which checks again under the lock and
    /// reports what is wrong.
    fn current_index(
        &self,
        authority: &SharedPathAuthority,
        record: &Record,
        target: &DatabaseFileTarget,
        cancellation: &CancellationToken,
    ) -> Result<Option<(String, i32)>, Error> {
        let read = Self::snapshot(record, authority).and_then(|snapshot| {
            let generation = pgn::revision_string(&snapshot);
            Ok(self
                .index_metadata(target, cancellation)?
                .filter(|(indexed, _)| *indexed == generation))
        });
        match read {
            Err(Error::Cancellation) => Err(Error::Cancellation),
            Err(error) => {
                log::debug!(
                    "collection {} index check is left to its rebuild: {}",
                    record.id,
                    error.diagnostic()
                );
                Ok(None)
            }
            current => current,
        }
    }

    /// `refresh`, and with `renumber` the rebuild of a renumber: it runs even when the index
    /// already holds the file's current generation (a reorder that left the bytes unchanged) and
    /// numbers the games 1…N. An ordinary rebuild gives the games their numbers again
    /// ([`PriorNumbers`]) and counts on for every other one, so a number a reader still holds
    /// names the same game or none.
    ///
    /// A rebuild reads the whole file, and readers of the same collection wait for it, so the
    /// caller gives a short-work permit back first (`give_back_short_work_permit`).
    /// `rebuild_slots` bounds the rebuilds instead.
    pub(super) fn rebuild_index(
        &self,
        authority: &SharedPathAuthority,
        id: Uuid,
        renumber: bool,
        cancellation: &CancellationToken,
    ) -> Result<(String, i32), Error> {
        let record = self.current_record(authority, id, cancellation)?;
        if !matches!(
            record.purpose,
            WorkspaceFileType::Game | WorkspaceFileType::Tournament
        ) {
            return Err(Error::Conflict("collection index is retired".into()));
        }
        let target = self.target(&record)?;
        if !renumber {
            if let Some(current) = self.current_index(authority, &record, &target, cancellation)? {
                return Ok(current);
            }
        }
        crate::infra::blocking::give_back_short_work_permit();
        self.repository.with_write_lock_cancellable(&target, cancellation, || {
            self.repository.ensure_schema_if_initialized(&target, cancellation)?;
            let mut db = self.repository.initialization_connection(&target, Some(cancellation))?;
            for attempt in 0..SOURCE_REBUILD_ATTEMPTS {
                let snapshot = Self::snapshot(&record, authority)?;
                let generation = pgn::revision_string(&snapshot);
                let prior = if has_info_table(&mut db)? { linked_metadata(&mut db)? } else { None };
                if let Some((revision, omitted)) = prior { if !renumber && revision == generation { return Ok((generation, omitted)); } }
                // Taken last: a rebuild that has a slot waits for no other rebuild.
                let _slot = self.rebuild_slots.take(cancellation)?;
                let mut source = snapshot.file.try_clone()?;
                let (_, ranges) = pgn::scan_current_blocking(snapshot, &self.pgn_repository, cancellation)?;
                let result = write_transaction(&mut db, |db| {
                    migrations::prepare_database_with_validation(db, &record.database_title(), "")?;
                    let mut prior_numbers = if renumber {
                        PriorNumbers::default()
                    } else {
                        PriorNumbers::load(db, &mut source, &ranges, cancellation)?
                    };
                    if super::super::scoresheet_photos_table_exists(db)? {
                        db.batch_execute("DELETE FROM ScoresheetPhotos")?;
                    }
                    db.batch_execute("DROP TABLE IF EXISTS LinkedSource; CREATE TABLE LinkedSource (GameID INTEGER PRIMARY KEY, Ordinal INTEGER NOT NULL, Stamp TEXT NOT NULL); DELETE FROM Games;")?;
                    if renumber {
                        db.batch_execute("DELETE FROM sqlite_sequence WHERE name='Games'")?;
                    }
                    let mut omitted = 0;
                    for (ordinal, range) in ranges.iter().enumerate() {
                        cancellation_check(cancellation)?;
                        let (bytes, game) = identity_range(&mut source, *range, record.account.as_ref(), cancellation)?;
                        let Some(game) = game else { omitted += 1; continue; };
                        let stamp = pgn::game_stamp(&bytes);
                        game.insert_to_db_as(db, prior_numbers.take(&stamp, &game))?;
                        let ordinal = i32::try_from(ordinal).map_err(|_| Error::ResourceLimit("collection has too many games".into()))?;
                        sql_query("INSERT INTO LinkedSource(GameID,Ordinal,Stamp) VALUES(last_insert_rowid(),?,?)")
                            .bind::<diesel::sql_types::Integer,_>(ordinal).bind::<Text,_>(stamp)
                            .execute(db)?;
                    }
                    cancellation_check(cancellation)?;
                    let digest = digest_file(&mut source, cancellation)?;
                    #[cfg(test)]
                    {
                        let hook = self.rebuild_hook.lock().unwrap().clone();
                        if let Some(hook) = hook { hook()?; }
                    }
                    let current = Self::snapshot(&record, authority)?;
                    if pgn::revision_string(&current) != generation { return Err(Error::StaleGame); }
                    self.require_active(record.id, cancellation)?;
                    let revision = repository::read_data_revision(db)?.checked_add(1).and_then(|value| i64::try_from(value).ok()).ok_or_else(|| Error::ResourceLimit("collection generation overflow".into()))?;
                    update_info_count(db, "DataRevision", revision)?;
                    for (name, value) in [("LinkedGeneration", generation.clone()), ("LinkedOmitted", omitted.to_string()), ("LinkedDigest", digest)] {
                        sql_query("INSERT INTO Info(Name,Value) VALUES(?,?) ON CONFLICT(Name) DO UPDATE SET Value=excluded.Value").bind::<Text,_>(name).bind::<Text,_>(value).execute(db)?;
                    }
                    db.batch_execute("DELETE FROM Players WHERE ID != 0 AND NOT EXISTS(SELECT 1 FROM Games WHERE WhiteID=Players.ID OR BlackID=Players.ID); DELETE FROM Events WHERE ID != 0 AND NOT EXISTS(SELECT 1 FROM Games WHERE EventID=Events.ID); DELETE FROM Sites WHERE ID != 0 AND NOT EXISTS(SELECT 1 FROM Games WHERE SiteID=Sites.ID);")?;
                    super::super::game_patterns::fill_dirty_game_patterns(db, cancellation)?;
                    refresh_derived_database_data(db)?; create_required_indexes(db)?;
                    cancellation_check(cancellation)?;
                    Ok((generation.clone(), omitted))
                });
                self.search_cache.invalidate_database(&target);
                match result { Err(Error::StaleGame) if attempt + 1 < SOURCE_REBUILD_ATTEMPTS => continue, result => return result }
            }
            Err(Error::StaleGame)
        })
    }
}
