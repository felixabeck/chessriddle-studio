//! A game's details (players, event, site, round, date, result, ratings) changed by the Coach, and
//! the games the Coach creates (`d-20261220-20`). The moves are never changed here.
//!
//! A plain database's game keeps everything a change does not name: its time control, and a side's
//! FIDE id while that side's name stays. The undo writes the whole previous details back
//! ([`RowDetails`]), the FIDE ids included. A PGN file's game gets its tags edited in place; a new
//! result also replaces the termination marker, which a reader prefers over the `Result` tag.

use std::{str::FromStr, sync::Arc};

use diesel::prelude::*;
use serde::{Deserialize, Serialize};
use shakmaty::Outcome;
use tokio_util::sync::CancellationToken;

use super::{
    coach_game_write::{
        game_frame, FileText, GameForEdit, GameLocation, PreparedWrite, WriteContent,
        MAX_WRITTEN_GAME_BYTES,
    },
    coach_repertoire::append_game,
    database_index_name, delete_db_game_transaction, insert_db_game_from_reader,
    linked_collections::{CollectionEnd, CollectionOf, SourceGameKey, SourceGameLookup},
    models::Game,
    optional_escaped_index_name, optional_header_text, read_one_game_losslessly,
    remove_orphans_and_refresh_derived_data, resolve_database, resolve_game_index_ids,
    schema::{events, players, sites},
    set_row_headers, trim_single_line_header, update_game_with_stamp_check, validate_elo,
    validate_header_date, validate_header_result, with_validated_mutation, InsertedDbGame,
    RowHeaders,
};
use crate::{
    error::Error,
    infra::{
        blocking::BLOCKING_GATEWAY,
        path_authority::{DatabaseHandle, PathOperation},
    },
    pgn, AppState,
};

/// The details a change names; an absent one stays. An empty text clears a field, a rating of 0
/// removes it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct DetailsChange {
    pub(crate) white: Option<String>,
    pub(crate) black: Option<String>,
    pub(crate) event: Option<String>,
    pub(crate) site: Option<String>,
    pub(crate) round: Option<String>,
    pub(crate) date: Option<String>,
    pub(crate) result: Option<String>,
    pub(crate) white_elo: Option<i32>,
    pub(crate) black_elo: Option<i32>,
}

impl DetailsChange {
    pub(crate) fn is_empty(&self) -> bool {
        *self == Self::default()
    }
}

/// Everything of a plain database's row that a details change may touch, as stored.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct RowDetails {
    white: Option<String>,
    black: Option<String>,
    event: Option<String>,
    site: Option<String>,
    round: Option<String>,
    date: Option<String>,
    result: Option<String>,
    white_elo: Option<i32>,
    black_elo: Option<i32>,
    white_fide_id: Option<i32>,
    black_fide_id: Option<i32>,
    /// The ids of the names as they were. The undo gives a name that left the database meanwhile
    /// its id back: the stamp covers these ids, and an earlier change of the same game can only be
    /// undone when its stamp returns. `None` for the details a change writes.
    ids: Option<NameIds>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct NameIds {
    white: i32,
    black: i32,
    event: i32,
    /// The year of the game's event row, given back with the row when the event is gone.
    event_year: i32,
    site: i32,
}

/// A details write, with what its undo writes back.
pub(crate) struct PreparedDetails {
    pub(crate) write: PreparedWrite,
    pub(crate) previous: Vec<u8>,
}

pub(crate) enum DetailsOutcome {
    Prepared(Box<PreparedDetails>),
    /// The game already holds exactly this.
    Unchanged,
    /// The PGN would not read back with only these details changed.
    NotEditable,
}

/// Checks `change` and builds its write. A value out of bounds is `InvalidInput`, naming the field.
pub(crate) async fn prepare_details(
    state: &AppState,
    game: &GameForEdit,
    change: &DetailsChange,
    cancellation: &CancellationToken,
) -> Result<DetailsOutcome, Error> {
    if let Some(text) = &game.text {
        return prepare_text_details(game, text, change, cancellation);
    }
    let (GameLocation::Plain { database, .. }, Some((row, _))) = (&game.location, &game.plain_row)
    else {
        return Err(Error::StaleGame);
    };
    let before = read_row_details(state, database.clone(), row.clone(), cancellation).await?;
    let after = changed_row(&before, change)?;
    if (RowDetails {
        ids: before.ids,
        ..after.clone()
    }) == before
    {
        return Ok(DetailsOutcome::Unchanged);
    }
    Ok(DetailsOutcome::Prepared(Box::new(PreparedDetails {
        previous: serde_json::to_vec(&before)
            .map_err(|_| Error::InvalidInput("game details cannot be kept".into()))?,
        write: PreparedWrite {
            location: game.location.clone(),
            expected_stamp: game.stamp.clone(),
            // The stamp covers the ids of the players and the event, which exist only after the
            // write; the caller records the stamp the write answers.
            written_stamp: String::new(),
            content: WriteContent::Details(Box::new(after)),
        },
    })))
}

fn changed_row(before: &RowDetails, change: &DetailsChange) -> Result<RowDetails, Error> {
    let name = |field: &str, new: &Option<String>, old: &Option<String>| match new {
        None => Ok::<_, Error>(old.clone()),
        Some(new) => {
            Ok(database_index_name(trim_single_line_header(field, Some(new))?).map(str::to_owned))
        }
    };
    let white = name("White", &change.white, &before.white)?;
    let black = name("Black", &change.black, &before.black)?;
    let escaped = |field: &str, new: &Option<String>, old: &Option<String>| match new {
        None => Ok::<_, Error>(old.clone()),
        Some(new) => optional_escaped_index_name(field, Some(new)),
    };
    let elo = |field: &str, new: Option<i32>, old: Option<i32>| match new {
        None => Ok::<_, Error>(old),
        Some(0) => Ok(None),
        Some(new) => validate_elo(field, Some(new)),
    };
    Ok(RowDetails {
        // A FIDE id belongs to the player, so it goes when the side names another one.
        white_fide_id: before.white_fide_id.filter(|_| white == before.white),
        black_fide_id: before.black_fide_id.filter(|_| black == before.black),
        event: escaped("Event", &change.event, &before.event)?,
        site: escaped("Site", &change.site, &before.site)?,
        round: match &change.round {
            None => before.round.clone(),
            Some(round) => optional_header_text("Round", Some(round))?,
        },
        date: match &change.date {
            None => before.date.clone(),
            Some(date) => validate_header_date(Some(date), before.date.as_deref())?,
        },
        result: match &change.result {
            None => before.result.clone(),
            Some(result) => validate_header_result(Some(result))?,
        },
        ids: None,
        white_elo: elo("WhiteElo", change.white_elo, before.white_elo)?,
        black_elo: elo("BlackElo", change.black_elo, before.black_elo)?,
        white,
        black,
    })
}

async fn read_row_details(
    state: &AppState,
    database: DatabaseHandle,
    row: Game,
    cancellation: &CancellationToken,
) -> Result<RowDetails, Error> {
    let authority = state.pgn_path_authority.clone();
    let repository = Arc::clone(&state.database_repository);
    BLOCKING_GATEWAY
        .spawn_cancellable(cancellation.clone(), move |token| {
            let mut connection =
                super::queries::open_existing_database(&authority, &repository, &database, token)?
                    .ok_or(Error::StaleGame)?;
            let db = &mut *connection;
            // Id 0 is the unknown player, event and site.
            let player = |db: &mut SqliteConnection, id: i32| -> Result<Option<String>, Error> {
                if id == 0 {
                    return Ok(None);
                }
                Ok(players::table
                    .find(id)
                    .select(players::name)
                    .first::<Option<String>>(db)
                    .optional()?
                    .flatten())
            };
            let edition = events::table
                .find(row.event_id)
                .select((events::name, events::year))
                .first::<(Option<String>, i32)>(db)
                .optional()?;
            let (event, event_year) = edition.unwrap_or_default();
            Ok(RowDetails {
                ids: Some(NameIds {
                    white: row.white_id,
                    black: row.black_id,
                    event: row.event_id,
                    event_year,
                    site: row.site_id,
                }),
                white: player(db, row.white_id)?,
                black: player(db, row.black_id)?,
                event: event.filter(|_| row.event_id != 0),
                site: if row.site_id == 0 {
                    None
                } else {
                    sites::table
                        .find(row.site_id)
                        .select(sites::name)
                        .first::<Option<String>>(db)
                        .optional()?
                        .flatten()
                },
                round: row.round,
                date: row.date,
                result: row.result,
                white_elo: row.white_elo,
                black_elo: row.black_elo,
                white_fide_id: row.white_fide_id,
                black_fide_id: row.black_fide_id,
            })
        })
        .await
}

/// Writes a plain database's details under `expected_stamp`; returns the stamp read back. Used by
/// the change and by its undo.
pub(super) async fn write_row_details(
    state: &AppState,
    database: DatabaseHandle,
    game_id: i32,
    expected_stamp: String,
    details: RowDetails,
    cancellation: &CancellationToken,
) -> Result<String, Error> {
    mutate_row(state, database, cancellation, move |db| {
        update_game_with_stamp_check(
            db,
            game_id,
            &expected_stamp,
            remove_orphans_and_refresh_derived_data,
            |db, existing| {
                let ids = details_ids(db, &details, &existing)?;
                let headers = RowHeaders {
                    ids,
                    round: details.round,
                    date: details.date,
                    result: details.result,
                    elos: (details.white_elo, details.black_elo),
                    fide_ids: (details.white_fide_id, details.black_fide_id),
                    time_control: existing.time_control.clone(),
                };
                set_row_headers(db, game_id, &headers)
            },
        )
    })
    .await
}

/// The ids of the details' names: the kept ones where they still mean the same name or are free
/// again, else as for any write.
fn details_ids(
    db: &mut SqliteConnection,
    details: &RowDetails,
    existing: &Game,
) -> Result<(i32, i32, i32, i32), Error> {
    let kept = details.ids;
    for (name, id) in [
        (&details.white, kept.map(|ids| ids.white)),
        (&details.black, kept.map(|ids| ids.black)),
    ] {
        if let (Some(name), Some(id)) = (name, id) {
            diesel::insert_or_ignore_into(players::table)
                .values((
                    players::id.eq(id),
                    players::name.eq(name),
                    players::sort_name.eq(super::same_game::sort_name(name)),
                ))
                .execute(db)?;
        }
    }
    if let (Some(name), Some(ids)) = (&details.site, kept) {
        diesel::insert_or_ignore_into(sites::table)
            .values((sites::id.eq(ids.site), sites::name.eq(name)))
            .execute(db)?;
    }
    // Events have no unique name, and the regrouping after every write gives each edition the
    // row holding most of its games, whatever the rows' years. The old id comes back only while
    // no event of that name exists, so no other game's row is involved; otherwise the event is
    // found as an edit by hand finds it, and the regrouping puts the game back into its edition.
    let mut revived_event = None;
    if let (Some(name), Some(ids)) = (&details.event, kept) {
        let name_exists = diesel::select(diesel::dsl::exists(
            events::table.filter(events::name.eq(name)),
        ))
        .get_result::<bool>(db)?;
        if !name_exists {
            let inserted = diesel::insert_or_ignore_into(events::table)
                .values((
                    events::id.eq(ids.event),
                    events::name.eq(name),
                    events::year.eq(ids.event_year),
                ))
                .execute(db)?;
            revived_event = (inserted == 1).then_some(ids.event);
        }
    }
    let (white, black, event, site) = resolve_game_index_ids(
        db,
        details.white.as_deref(),
        details.black.as_deref(),
        details.event.as_deref().filter(|_| revived_event.is_none()),
        details.site.as_deref(),
        details.date.as_deref(),
        Some(existing),
    )?;
    Ok((white, black, revived_event.unwrap_or(event), site))
}

/// Deletes a game while it holds `expected_stamp`.
pub(super) async fn delete_row(
    state: &AppState,
    database: DatabaseHandle,
    game_id: i32,
    expected_stamp: String,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    mutate_row(state, database, cancellation, move |db| {
        delete_db_game_transaction(db, game_id, &expected_stamp)
    })
    .await
}

/// Runs `work` on a plain database under its write route.
pub(super) async fn mutate_row<T: Send + 'static>(
    state: &AppState,
    database: DatabaseHandle,
    cancellation: &CancellationToken,
    work: impl FnOnce(&mut SqliteConnection) -> Result<T, Error> + Send + 'static,
) -> Result<T, Error> {
    let authority = state.pgn_path_authority.clone();
    let repository = Arc::clone(&state.database_repository);
    let search_cache = Arc::clone(&state.search_cache);
    BLOCKING_GATEWAY
        .spawn_cancellable(cancellation.clone(), move |token| {
            let target = resolve_database(&authority, &database, PathOperation::DatabaseMutate)?;
            let mut written = None;
            with_validated_mutation(
                &repository,
                &search_cache,
                &target,
                token,
                &authority,
                &database,
                |db| {
                    written = Some(work(db)?);
                    Ok(())
                },
            )?;
            written.ok_or_else(|| Error::InvalidInput("write returned nothing".into()))
        })
        .await
}

/// Where a new game goes when the database is the index of a linked collection, whose games live
/// in its PGN file; `None` for a plain database.
pub(crate) async fn collection_end(
    state: &AppState,
    database: &DatabaseHandle,
    cancellation: &CancellationToken,
) -> Result<Option<CollectionEnd>, Error> {
    let authority = state.pgn_path_authority.clone();
    let database = database.clone();
    BLOCKING_GATEWAY
        .spawn_cancellable(cancellation.clone(), move |token| {
            match authority.collections()? {
                Some(service) => service.collection_end(&authority, &database, token),
                None => Ok(None),
            }
        })
        .await
}

/// A game added to a linked collection's PGN file: what the write could tell of it.
#[derive(Clone, Debug)]
pub(crate) struct AddedSourceGame {
    pub(crate) stamp: Option<String>,
    /// The game's id in the search index, which the write brought up to date.
    pub(crate) game_id: Option<i32>,
}

/// Adds one game after the last one of a linked collection's PGN file, while the file is still as
/// `end` read it. The game is stored once this succeeds: an id that cannot be read is only
/// missing.
pub(crate) async fn append_to_collection(
    state: &AppState,
    end: &CollectionEnd,
    pgn: String,
    cancellation: &CancellationToken,
) -> Result<AddedSourceGame, Error> {
    let expected = pgn::WriteExpectation::LinkedGame {
        stamp: pgn::game_stamp(b""),
        revision: end.revision.clone(),
    };
    let written = append_game(state, &end.file, end.ordinal, expected, pgn, cancellation).await?;
    let game_id = match &written.stamp {
        Some(stamp) => added_game_id(state, end, stamp, cancellation).await,
        None => None,
    };
    Ok(AddedSourceGame {
        stamp: written.stamp,
        game_id,
    })
}

async fn added_game_id(
    state: &AppState,
    end: &CollectionEnd,
    stamp: &str,
    cancellation: &CancellationToken,
) -> Option<i32> {
    let authority = state.pgn_path_authority.clone();
    let (collection, ordinal, stamp) = (end.collection, end.ordinal, stamp.to_owned());
    let found = BLOCKING_GATEWAY
        .spawn_cancellable(cancellation.clone(), move |token| {
            let service = authority.collections()?.ok_or(Error::StaleGame)?;
            let of = CollectionOf::Id(collection);
            match service.source_game(&authority, of, SourceGameKey::Ordinal(ordinal), token)? {
                SourceGameLookup::Found(game) if game.stamp == stamp => Ok(game.game_id),
                _ => Err(Error::StaleGame),
            }
        })
        .await;
    match found {
        Ok(game_id) => Some(game_id),
        Err(error) => {
            log::warn!(
                "personal_coach: an added game's id could not be read \
                 (collection={collection}): {}",
                error.diagnostic()
            );
            None
        }
    }
}

/// Adds one game to a plain database, as the by-hand insert does.
pub(crate) async fn insert_game(
    state: &AppState,
    database: DatabaseHandle,
    pgn: String,
    cancellation: &CancellationToken,
) -> Result<InsertedDbGame, Error> {
    let authority = state.pgn_path_authority.clone();
    let repository = Arc::clone(&state.database_repository);
    let search_cache = Arc::clone(&state.search_cache);
    BLOCKING_GATEWAY
        .spawn_cancellable(cancellation.clone(), move |token| {
            insert_db_game_from_reader(
                &authority,
                &repository,
                &search_cache,
                database,
                pgn.as_bytes(),
                token,
            )
        })
        .await
}

// ---------------------------------------------------------------------------
// PGN files
// ---------------------------------------------------------------------------

/// The tags a change writes, with their escaped values; `None` removes the tag (a rating).
pub(crate) fn changed_tags(
    change: &DetailsChange,
    stored_date: Option<&str>,
) -> Result<Vec<(&'static str, Option<String>)>, Error> {
    let mut tags = Vec::new();
    for (tag, value) in [
        ("White", &change.white),
        ("Black", &change.black),
        ("Event", &change.event),
        ("Site", &change.site),
        ("Round", &change.round),
    ] {
        if let Some(value) = value {
            let value = trim_single_line_header(tag, Some(value))?.unwrap_or_default();
            tags.push((tag, Some(pgn::escaped_game_name(value)?)));
        }
    }
    if let Some(date) = &change.date {
        let date = validate_header_date(Some(date), stored_date)?;
        tags.push((
            "Date",
            Some(date.unwrap_or_else(|| "????.??.??".to_owned())),
        ));
    }
    if let Some(result) = &change.result {
        let result = validate_header_result(Some(result))?;
        tags.push(("Result", Some(result.unwrap_or_else(|| "*".to_owned()))));
    }
    for (tag, elo) in [
        ("WhiteElo", change.white_elo),
        ("BlackElo", change.black_elo),
    ] {
        if let Some(elo) = validate_elo(tag, elo)? {
            tags.push((tag, (elo != 0).then(|| elo.to_string())));
        }
    }
    Ok(tags)
}

fn prepare_text_details(
    game: &GameForEdit,
    original: &FileText,
    change: &DetailsChange,
    cancellation: &CancellationToken,
) -> Result<DetailsOutcome, Error> {
    let stored = |tag: &str| {
        original
            .frame
            .headers
            .iter()
            .find(|(name, _)| name == tag.as_bytes())
            .and_then(|(_, value)| std::str::from_utf8(value).ok())
    };
    let mut tags = changed_tags(change, stored("Date"))?;
    let former_id_tags: Vec<_> = tags
        .iter()
        .filter_map(|(tag, value)| {
            let id_tag = pgn::fide_id_tag_name(tag)?;
            pgn::names_another_player(stored(tag), value.as_deref()?).then_some((id_tag, None))
        })
        .collect();
    tags.extend(former_id_tags);
    let mut headers = original.header_section.clone().into_bytes();
    let mut expected = original.frame.clone();
    for (tag, value) in &tags {
        if value.as_deref() == stored(tag) {
            continue;
        }
        headers = match value {
            Some(value) => pgn::set_tag_value(&headers, tag, value)?,
            None => pgn::edit_tag_pair(&headers, tag, None)?,
        };
        let place = expected
            .headers
            .iter()
            .position(|(name, _)| name == tag.as_bytes());
        match (place, value) {
            (Some(place), Some(value)) => expected.headers[place].1 = value.clone().into_bytes(),
            (Some(place), None) => {
                expected.headers.remove(place);
            }
            (None, Some(value)) => expected
                .headers
                .push((tag.as_bytes().to_vec(), value.clone().into_bytes())),
            (None, None) => {}
        }
    }
    let mut body = original.body.clone();
    if let Some((_, Some(result))) = tags.iter().find(|(tag, _)| *tag == "Result") {
        let outcome = Outcome::from_str(result).ok();
        if original.frame.termination != Some(outcome) {
            if let Some(token) = original.frame.termination_token() {
                let Some(moves) = body.strip_suffix(token.as_str()) else {
                    return Ok(DetailsOutcome::NotEditable);
                };
                body = moves.trim_end().to_owned();
            }
            if !body.is_empty() {
                body.push(' ');
            }
            body.push_str(result);
            expected.termination = Some(outcome);
        }
    }
    let mut text = String::from_utf8(headers)
        .map_err(|_| Error::InvalidInput("the game's tags are not UTF-8".into()))?;
    text.push_str(&body);
    text.push_str(&original.trailing);
    if text.as_bytes() == game.previous {
        return Ok(DetailsOutcome::Unchanged);
    }
    // Only these details may differ when the new text is read again.
    let same_moves =
        read_one_game_losslessly(text.as_bytes(), cancellation)?.is_some_and(|parsed| {
            parsed.moves == game.moves && parsed.fen.as_deref() == game.start_fen()
        });
    let readable = text.split('\n').all(|line| line.len() < pgn::MAX_LINE_LEN);
    if !same_moves
        || !readable
        || game_frame(&text)? != expected
        || text.len() > MAX_WRITTEN_GAME_BYTES
    {
        return Ok(DetailsOutcome::NotEditable);
    }
    Ok(DetailsOutcome::Prepared(Box::new(PreparedDetails {
        previous: game.previous.clone(),
        write: PreparedWrite {
            location: game.location.clone(),
            expected_stamp: game.stamp.clone(),
            written_stamp: pgn::game_stamp(text.as_bytes()),
            content: WriteContent::Text(text.into_bytes()),
        },
    })))
}
