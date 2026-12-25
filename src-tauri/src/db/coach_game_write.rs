//! Reading and writing one stored game for the Coach (Coach write access, area 2): its comments,
//! its details, and the undo of both.
//!
//! One facade over the stores. A plain database keeps the game's move stream in `Games.Moves` and
//! its details beside it; a write replaces only the one or the other, under the game's stamp. A
//! linked collection's PGN file is authoritative: the game's exact range is rewritten through the
//! PGN write path (atomic replace, scan cache, index rebuild) under its stamp and the file's
//! generation, keeping the header section and the bytes around the game, and only after the new
//! text was read back to the same headers and the same edited move stream. A game of any other
//! Library PGN file is written the same way by its file and position, under its stamp alone. Undo
//! writes the kept previous content back under the stamp the Coach wrote, so the row or file is
//! byte-identical to before the write.

use std::sync::Arc;

use diesel::prelude::*;
use pgn_reader::{BufferedReader, RawHeader, Skip, Visitor};
use shakmaty::Chess;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use super::{
    coach_game_details::{delete_row, mutate_row, write_row_details, RowDetails},
    encoding::{database_start_position, decode_game_to_movetext_cancellable},
    linked_collections::{CollectionOf, SourceGameKey, SourceGameLookup},
    load_game_scoresheet_photos,
    models::Game,
    queries::{game_row_stamp_with_photos, open_existing_database},
    read_one_game_losslessly,
    schema::games,
    update_game_with_stamp_check,
};
use crate::{
    error::Error,
    infra::{
        blocking::BLOCKING_GATEWAY,
        path_authority::{DatabaseHandle, FileWorkspaceHandle},
    },
    pgn::{self, WriteExpectation},
    AppState,
};

/// Largest game content a Coach write keeps for its undo (`MAX_COACH_GAME_CONTENTS` of
/// them at most are kept).
pub(crate) const MAX_PREVIOUS_GAME_BYTES: usize = 256 * 1024;
/// Largest game content a Coach write produces: the kept limit plus room for the Coach's marks.
pub(super) const MAX_WRITTEN_GAME_BYTES: usize = 2 * MAX_PREVIOUS_GAME_BYTES;
/// Movetext lines are broken between tokens outside comments at this length, like the
/// renderer's writer (`MAX_PGN_MOVETEXT_LINE_BYTES`).
const MOVETEXT_LINE_BYTES: usize = 64 * 1024;

/// The game the Coach names.
#[derive(Clone, Debug)]
pub(crate) enum CoachGameRef {
    /// A game of a database by its id: a plain database's row, or a linked collection's source
    /// game by its search-index id.
    Database {
        database: DatabaseHandle,
        game_id: i32,
    },
    /// A game of a PGN file by its position: a linked collection's source game, or a game of a
    /// Library file such as a repertoire's chapter.
    File {
        file: FileWorkspaceHandle,
        ordinal: i32,
    },
}

/// Where a game read for an edit lives, enough to write it and to find it again.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum GameLocation {
    Plain {
        database: DatabaseHandle,
        game_id: i32,
    },
    Linked {
        collection: Uuid,
        file: FileWorkspaceHandle,
        ordinal: i32,
        generation: String,
    },
    /// A Library PGN file that is no linked collection.
    File {
        file: FileWorkspaceHandle,
        ordinal: i32,
    },
}

impl GameLocation {
    /// The PGN file and position of a game that lives in one.
    pub(crate) fn file(&self) -> Option<(&FileWorkspaceHandle, i32)> {
        match self {
            Self::Plain { .. } => None,
            Self::Linked { file, ordinal, .. } | Self::File { file, ordinal } => {
                Some((file, *ordinal))
            }
        }
    }
}

/// A PGN file's game text around its movetext, kept verbatim.
#[derive(Clone, Debug)]
pub(super) struct FileText {
    pub(super) header_section: String,
    /// The text after the header section, without the trailing whitespace.
    pub(super) body: String,
    pub(super) trailing: String,
    pub(super) line_ending: &'static str,
    /// The headers and termination marker as the reader sees them; the rewritten text must read
    /// back to the same.
    pub(super) frame: GameFrame,
}

/// A game read for an edit: its move stream from its own start position, its stamp and the
/// content an undo restores.
#[derive(Clone, Debug)]
pub(crate) struct GameForEdit {
    pub location: GameLocation,
    pub start: Chess,
    start_fen: Option<String>,
    pub moves: Vec<u8>,
    pub stamp: String,
    /// Plain: the previous `Moves` bytes; in a PGN file: the game's exact range bytes.
    pub previous: Vec<u8>,
    pub(super) text: Option<FileText>,
    /// Plain: the row with its photos, for computing the stamp of the written row.
    pub(super) plain_row: Option<(Game, Option<String>)>,
}

impl GameForEdit {
    /// The game's start FEN as stored; `None` for the standard start.
    pub(crate) fn start_fen(&self) -> Option<&str> {
        self.start_fen.as_deref()
    }

    /// A plain database's game from the standard start, for tests of the write flow.
    #[cfg(test)]
    pub(crate) fn plain_for_test(database: DatabaseHandle, game_id: i32, moves: Vec<u8>) -> Self {
        let row = Game {
            id: game_id,
            moves: moves.clone(),
            ..Game::default()
        };
        Self {
            location: GameLocation::Plain { database, game_id },
            start: Chess::default(),
            start_fen: None,
            stamp: game_row_stamp_with_photos(&row, None),
            previous: moves.clone(),
            moves,
            text: None,
            plain_row: Some((row, None)),
        }
    }

    /// A Library file's game read from `text`, for tests of the write flow.
    #[cfg(test)]
    pub(crate) fn file_for_test(file: FileWorkspaceHandle, ordinal: i32, text: &str) -> Self {
        let location = GameLocation::File { file, ordinal };
        let stamp = pgn::game_stamp(text.as_bytes());
        match file_game_for_edit(
            location,
            text.as_bytes().to_vec(),
            stamp,
            &CancellationToken::new(),
        ) {
            Ok(ReadOutcome::Found(game)) => *game,
            _ => panic!("a test game reads losslessly"),
        }
    }
}

impl PreparedWrite {
    /// The bytes the write installs (plain: the new `Moves`).
    #[cfg(test)]
    pub(crate) fn content(&self) -> &[u8] {
        match &self.content {
            WriteContent::Moves(bytes) | WriteContent::Text(bytes) => bytes,
            WriteContent::Details(_) => panic!("a details write installs no bytes"),
        }
    }
}

/// Why a game cannot be edited, in words the Coach can act on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ReadRefusal {
    /// A linked game that is not valid UTF-8, not one game, or that the reader would not keep
    /// whole (a `;` comment, an unplayable move, unparsed text).
    NotLossless,
    TooLarge,
    /// The game's Library file is gone or in the trash.
    FileGone,
}

impl ReadRefusal {
    pub(crate) fn text(self) -> &'static str {
        match self {
            Self::NotLossless => {
                "This game's PGN holds something Studio would not write back exactly; nothing \
                 was changed."
            }
            Self::TooLarge => "This game is too large for a Coach write with undo.",
            Self::FileGone => {
                "The game's file is no longer in the Library or is in the trash; nothing was \
                 changed."
            }
        }
    }
}

pub(crate) enum ReadOutcome {
    Found(Box<GameForEdit>),
    Missing,
    Refused(ReadRefusal),
}

/// Reads the game for an edit.
pub(crate) async fn read_game_for_edit(
    state: &AppState,
    game: CoachGameRef,
    cancellation: &CancellationToken,
) -> Result<ReadOutcome, Error> {
    let authority = state.pgn_path_authority.clone();
    let repository = Arc::clone(&state.database_repository);
    let in_file = match &game {
        CoachGameRef::File { file, ordinal } => Some((file.clone(), *ordinal)),
        CoachGameRef::Database { .. } => None,
    };
    let found = BLOCKING_GATEWAY
        .spawn_cancellable(cancellation.clone(), move |token| {
            let service = authority.collections()?;
            let found = match (&game, &service) {
                (CoachGameRef::Database { database, game_id }, Some(service)) => service
                    .source_game(
                        &authority,
                        CollectionOf::Database(database),
                        SourceGameKey::GameId(*game_id),
                        token,
                    )?,
                (CoachGameRef::Database { .. }, None) => SourceGameLookup::NotLinked,
                (CoachGameRef::File { file, ordinal }, Some(service)) => service.source_game(
                    &authority,
                    CollectionOf::File(file),
                    SourceGameKey::Ordinal(*ordinal),
                    token,
                )?,
                (CoachGameRef::File { .. }, None) => SourceGameLookup::NotLinked,
            };
            match (found, game) {
                (SourceGameLookup::Found(found), _) => {
                    let location = GameLocation::Linked {
                        collection: found.collection,
                        file: found.file,
                        ordinal: found.ordinal,
                        generation: found.generation,
                    };
                    file_game_for_edit(location, found.bytes, found.stamp, token).map(Some)
                }
                // A database that is no collection's index is a plain database.
                (SourceGameLookup::NotLinked, CoachGameRef::Database { database, game_id }) => {
                    read_plain(&authority, &repository, database, game_id, token).map(Some)
                }
                // A PGN file that is no linked collection is read below.
                (SourceGameLookup::NotLinked, CoachGameRef::File { .. }) => Ok(None),
                _ => Ok(Some(ReadOutcome::Missing)),
            }
        })
        .await?;
    match (found, in_file) {
        (Some(found), _) => Ok(found),
        (None, Some((file, ordinal))) => read_file_game(state, file, ordinal, cancellation).await,
        (None, None) => Ok(ReadOutcome::Missing),
    }
}

/// What a Library file holds at a place.
pub(super) enum FileGameAt {
    Present(pgn::StampedGame),
    /// The file is there and ends before the place.
    PastEnd,
    /// The file is gone or in the trash.
    Gone,
}

impl FileGameAt {
    fn present(self) -> Option<pgn::StampedGame> {
        match self {
            Self::Present(game) => Some(game),
            Self::PastEnd | Self::Gone => None,
        }
    }
}

/// Whether a read failed because the Library file is gone or in the trash.
pub(super) fn is_gone(error: &Error) -> bool {
    matches!(error, Error::FileTrashed) || error.is_missing_entry()
}

/// The game at `ordinal` of a Library file.
pub(super) async fn file_game_at(
    state: &AppState,
    file: &FileWorkspaceHandle,
    ordinal: i32,
    cancellation: &CancellationToken,
) -> Result<FileGameAt, Error> {
    match pgn::read_workspace_game_or_absent(state, file, ordinal, cancellation).await {
        Ok(game) if game.present => Ok(FileGameAt::Present(game)),
        Ok(_) => Ok(FileGameAt::PastEnd),
        Err(error) if is_gone(&error) => Ok(FileGameAt::Gone),
        Err(error) => Err(error),
    }
}

/// A Library file's game through the byte-offset cache.
async fn read_file_game(
    state: &AppState,
    file: FileWorkspaceHandle,
    ordinal: i32,
    cancellation: &CancellationToken,
) -> Result<ReadOutcome, Error> {
    let game = match file_game_at(state, &file, ordinal, cancellation).await? {
        FileGameAt::Present(game) => game,
        FileGameAt::PastEnd => return Ok(ReadOutcome::Missing),
        FileGameAt::Gone => return Ok(ReadOutcome::Refused(ReadRefusal::FileGone)),
    };
    // The stamp is of the bytes in the file; a text that was decoded differently (not UTF-8)
    // would not be written back exactly.
    if pgn::game_stamp(game.pgn.as_bytes()) != game.stamp {
        return Ok(ReadOutcome::Refused(ReadRefusal::NotLossless));
    }
    BLOCKING_GATEWAY
        .spawn_cancellable(cancellation.clone(), move |token| {
            file_game_for_edit(
                GameLocation::File { file, ordinal },
                game.pgn.into_bytes(),
                game.stamp,
                token,
            )
        })
        .await
}

/// A plain database's game row with its photos, or `None` when the game or the database is
/// gone.
fn load_plain_row(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &super::DatabaseRepository,
    database: &DatabaseHandle,
    game_id: i32,
    token: &CancellationToken,
) -> Result<Option<(Game, Option<String>)>, Error> {
    let Some(mut connection) = open_existing_database(authority, repository, database, token)?
    else {
        return Ok(None);
    };
    connection.transaction::<_, Error, _>(|db| {
        let Some(game) = games::table.find(game_id).first::<Game>(db).optional()? else {
            return Ok(None);
        };
        let photos = load_game_scoresheet_photos(db, game_id)?;
        Ok(Some((game, photos)))
    })
}

fn read_plain(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &super::DatabaseRepository,
    database: DatabaseHandle,
    game_id: i32,
    token: &CancellationToken,
) -> Result<ReadOutcome, Error> {
    let Some((game, photos)) = load_plain_row(authority, repository, &database, game_id, token)?
    else {
        return Ok(ReadOutcome::Missing);
    };
    let moves = game.moves.clone();
    if moves.len() > MAX_PREVIOUS_GAME_BYTES {
        return Ok(ReadOutcome::Refused(ReadRefusal::TooLarge));
    }
    let start = database_start_position(game_id, game.fen.as_deref())?;
    let stamp = game_row_stamp_with_photos(&game, photos.as_deref());
    Ok(ReadOutcome::Found(Box::new(GameForEdit {
        location: GameLocation::Plain { database, game_id },
        start,
        start_fen: game.fen.clone(),
        previous: moves.clone(),
        moves,
        stamp,
        text: None,
        plain_row: Some((game, photos)),
    })))
}

/// A game's header pairs (name, raw value) in order, and its termination marker: `None` when the
/// movetext has none, `Some(None)` for `*`.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct GameFrame {
    pub(super) headers: Vec<(Vec<u8>, Vec<u8>)>,
    pub(super) termination: Option<Option<shakmaty::Outcome>>,
}

impl GameFrame {
    /// The termination marker as movetext writes it.
    pub(super) fn termination_token(&self) -> Option<String> {
        self.termination
            .map(|outcome| outcome.map_or_else(|| "*".to_owned(), |outcome| outcome.to_string()))
    }
}

/// Reads a game's [`GameFrame`].
struct FrameReader(GameFrame);

impl Visitor for FrameReader {
    type Result = ();

    fn header(&mut self, key: &[u8], value: RawHeader<'_>) {
        self.0
            .headers
            .push((key.to_vec(), value.as_bytes().to_vec()));
    }

    fn begin_variation(&mut self) -> Skip {
        Skip(true)
    }

    fn outcome(&mut self, outcome: Option<shakmaty::Outcome>) {
        self.0.termination = Some(outcome);
    }

    fn end_game(&mut self) {}
}

pub(super) fn game_frame(text: &str) -> Result<GameFrame, Error> {
    let mut reader = FrameReader(GameFrame::default());
    BufferedReader::new(text.as_bytes()).read_game(&mut reader)?;
    Ok(reader.0)
}

fn file_game_for_edit(
    location: GameLocation,
    bytes: Vec<u8>,
    stamp: String,
    token: &CancellationToken,
) -> Result<ReadOutcome, Error> {
    if bytes.len() > MAX_PREVIOUS_GAME_BYTES {
        return Ok(ReadOutcome::Refused(ReadRefusal::TooLarge));
    }
    let Ok(text) = std::str::from_utf8(&bytes) else {
        return Ok(ReadOutcome::Refused(ReadRefusal::NotLossless));
    };
    if has_escape_line(text) {
        return Ok(ReadOutcome::Refused(ReadRefusal::NotLossless));
    }
    let Some(parsed) = read_one_game_losslessly(text.as_bytes(), token)? else {
        return Ok(ReadOutcome::Refused(ReadRefusal::NotLossless));
    };
    // The header section is the leading run of tag lines and blank lines (the PGN scanner's
    // tag-line rule); everything after it is movetext, rewritten from the edited stream.
    let mut header_end = 0;
    for line in text.split_inclusive('\n') {
        let content = line.trim_end_matches(['\r', '\n']);
        let blank = content.bytes().all(|byte| byte.is_ascii_whitespace());
        if !blank && pgn::tag_value_spans(content.as_bytes()).is_none() {
            break;
        }
        header_end += line.len();
    }
    let header_section = &text[..header_end];
    let body = &text[header_end..];
    let trailing = &body[body.trim_end().len()..];
    let line_ending = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let start = database_start_position(0, parsed.fen.as_deref())?;
    Ok(ReadOutcome::Found(Box::new(GameForEdit {
        location,
        start,
        start_fen: parsed.fen.clone(),
        moves: parsed.moves,
        stamp,
        previous: bytes.clone(),
        text: Some(FileText {
            // The whole game's frame: a header after the cut (on a move line) refuses.
            frame: game_frame(text)?,
            header_section: header_section.to_owned(),
            body: body.trim_end().to_owned(),
            trailing: trailing.to_owned(),
            line_ending,
        }),
        plain_row: None,
    })))
}

/// Whether a line outside a `{ … }` comment is a `%` escape line, which the reader skips without
/// a trace (after leading spaces, tabs or a BOM) and the rewrite would drop.
pub(super) fn has_escape_line(text: &str) -> bool {
    let mut in_comment = false;
    for line in text.split('\n') {
        if !in_comment
            && line
                .trim_start_matches([' ', '\t', '\r', '\u{feff}'])
                .starts_with('%')
        {
            return true;
        }
        pgn::update_brace_comment(line, &mut in_comment);
    }
    false
}

/// Breaks movetext between tokens outside `{…}` comments so no line reaches `limit` bytes.
pub(super) fn wrap_movetext(movetext: &str, limit: usize, line_ending: &str) -> String {
    let mut out = String::with_capacity(movetext.len() + 16);
    let mut line_len = 0;
    let mut in_comment = false;
    let mut last_break: Option<usize> = None;
    for character in movetext.chars() {
        match character {
            '{' => in_comment = true,
            '}' => in_comment = false,
            ' ' if !in_comment => last_break = Some(out.len()),
            _ => {}
        }
        out.push(character);
        line_len += character.len_utf8();
        if line_len >= limit {
            if let Some(at) = last_break.take() {
                out.replace_range(at..at + 1, line_ending);
                line_len = out.len() - at - line_ending.len();
            }
        }
    }
    out
}

/// A write ready to commit: the new content and the stamp the game will have.
#[derive(Clone, Debug)]
pub(crate) struct PreparedWrite {
    pub location: GameLocation,
    /// The stamp the write expects the game to hold.
    pub expected_stamp: String,
    /// The stamp the game holds after the write, computed before it; empty when only the write
    /// can tell it (a plain database's details).
    pub written_stamp: String,
    pub(super) content: WriteContent,
}

/// What a write installs.
#[derive(Clone, Debug)]
pub(super) enum WriteContent {
    /// The new `Games.Moves` of a plain database's game.
    Moves(Vec<u8>),
    /// The new details of a plain database's game; its moves stay.
    Details(Box<RowDetails>),
    /// The new text of a PGN file's game.
    Text(Vec<u8>),
}

/// Builds the write of `edited` (a move stream from [`GameForEdit::start`]). `None` when the
/// rewritten linked text would not read back to the same headers and the same edited stream.
pub(crate) fn prepare_write(
    game: &GameForEdit,
    edited: Vec<u8>,
    cancellation: &CancellationToken,
) -> Result<Option<PreparedWrite>, Error> {
    match (&game.plain_row, &game.text) {
        (Some(_), _) if edited.len() > MAX_WRITTEN_GAME_BYTES => Ok(None),
        (Some((row, photos)), _) => {
            let mut written = row.clone();
            written.moves = edited.clone();
            Ok(Some(PreparedWrite {
                location: game.location.clone(),
                expected_stamp: game.stamp.clone(),
                written_stamp: game_row_stamp_with_photos(&written, photos.as_deref()),
                content: WriteContent::Moves(edited),
            }))
        }
        (None, Some(original)) => {
            let fen = match game.start_fen.as_deref() {
                Some(fen) => fen.parse().map_err(|_| Error::StaleGame)?,
                None => shakmaty::fen::Fen::default(),
            };
            let movetext = decode_game_to_movetext_cancellable(&edited, fen, cancellation)?;
            let movetext = wrap_movetext(&movetext, MOVETEXT_LINE_BYTES, original.line_ending);
            let mut text = original.header_section.clone();
            text.push_str(&movetext);
            if let Some(token) = original.frame.termination_token() {
                if !movetext.is_empty() {
                    text.push(' ');
                }
                text.push_str(&token);
            }
            text.push_str(if original.trailing.is_empty() {
                original.line_ending
            } else {
                &original.trailing
            });
            let readable = text.split('\n').all(|line| line.len() < pgn::MAX_LINE_LEN);
            let read_back = read_one_game_losslessly(text.as_bytes(), cancellation)?;
            let same = readable
                && read_back
                    .is_some_and(|parsed| parsed.moves == edited && parsed.fen == game.start_fen)
                && game_frame(&text)? == original.frame;
            if !same || text.len() > MAX_WRITTEN_GAME_BYTES {
                return Ok(None);
            }
            Ok(Some(PreparedWrite {
                location: game.location.clone(),
                expected_stamp: game.stamp.clone(),
                written_stamp: pgn::game_stamp(text.as_bytes()),
                content: WriteContent::Text(text.into_bytes()),
            }))
        }
        (None, None) => Err(Error::StaleGame),
    }
}

fn no_metadata(_: &mut SqliteConnection) -> Result<(), Error> {
    Ok(())
}

/// Replaces only `Games.Moves` of a plain database's game, under `expected_stamp`; returns the
/// stamp read back.
async fn write_plain_moves(
    state: &AppState,
    database: DatabaseHandle,
    game_id: i32,
    expected_stamp: String,
    moves: Vec<u8>,
    cancellation: &CancellationToken,
) -> Result<String, Error> {
    mutate_row(state, database, cancellation, move |db| {
        update_game_with_stamp_check(
            db,
            game_id,
            &expected_stamp,
            no_metadata,
            |db, _existing| {
                Ok(diesel::update(games::table.filter(games::id.eq(game_id)))
                    .set(games::moves.eq(&moves))
                    .execute(db)?)
            },
        )
    })
    .await
}

/// Commits a prepared write; returns the stamp the game holds afterwards. `StaleGame` when the
/// game changed since it was read; `CommittedDurabilityUncertain` when a linked file was
/// replaced but a step after the replacement failed.
pub(crate) async fn commit_write(
    state: &AppState,
    write: &PreparedWrite,
    cancellation: &CancellationToken,
) -> Result<String, Error> {
    match (&write.location, &write.content) {
        (GameLocation::Plain { database, game_id }, WriteContent::Moves(moves)) => {
            write_plain_moves(
                state,
                database.clone(),
                *game_id,
                write.expected_stamp.clone(),
                moves.clone(),
                cancellation,
            )
            .await
        }
        (GameLocation::Plain { database, game_id }, WriteContent::Details(details)) => {
            write_row_details(
                state,
                database.clone(),
                *game_id,
                write.expected_stamp.clone(),
                (**details).clone(),
                cancellation,
            )
            .await
        }
        (
            GameLocation::Linked {
                file,
                ordinal,
                generation,
                ..
            },
            WriteContent::Text(text),
        ) => {
            let expected = WriteExpectation::LinkedGame {
                stamp: write.expected_stamp.clone(),
                revision: generation.clone(),
            };
            commit_text(state, (file, *ordinal), text, expected, write, cancellation).await
        }
        (GameLocation::File { file, ordinal }, WriteContent::Text(text)) => {
            let expected = WriteExpectation::Game {
                stamp: write.expected_stamp.clone(),
            };
            commit_text(state, (file, *ordinal), text, expected, write, cancellation).await
        }
        _ => Err(Error::InvalidInput(
            "the content does not belong to this kind of game".into(),
        )),
    }
}

async fn commit_text(
    state: &AppState,
    (file, ordinal): (&FileWorkspaceHandle, i32),
    text: &[u8],
    expected: WriteExpectation,
    write: &PreparedWrite,
    cancellation: &CancellationToken,
) -> Result<String, Error> {
    // The PGN write runs under its own operation; a stopped turn writes nothing.
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    let text = String::from_utf8(text.to_vec())
        .map_err(|_| Error::InvalidInput("game text is not UTF-8".into()))?;
    let written = pgn::write_game_with_state(state, file.clone(), ordinal, text, expected).await?;
    Ok(written.stamp.unwrap_or_else(|| write.written_stamp.clone()))
}

/// Where a game a Coach change wrote is found again for its undo.
#[derive(Clone, Debug)]
pub(crate) enum RestoreTarget {
    Plain {
        database: DatabaseHandle,
        game_id: i32,
    },
    Linked {
        collection: Uuid,
    },
    /// A Library file's game: only this position is looked at.
    File {
        file: FileWorkspaceHandle,
        ordinal: i32,
    },
    /// The details of a plain database's game.
    PlainDetails {
        database: DatabaseHandle,
        game_id: i32,
    },
    /// A game the Coach created in a plain database: its undo deletes it.
    Created {
        database: DatabaseHandle,
        game_id: i32,
    },
    /// A chapter, or a linked collection's game, the Coach added at the end of a PGN file: its undo
    /// deletes it while it is the file's last.
    Chapter {
        file: FileWorkspaceHandle,
        ordinal: i32,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum RestoreOutcome {
    /// The previous content is back; the game's location after the restore.
    Restored { location: GameLocation },
    /// The game already holds the previous content (the write never landed).
    AlreadyRestored,
    /// The game changed since the Coach wrote it.
    Changed,
    /// The added chapter or collection's game reads as the Coach wrote it, but it is not the file's
    /// last any more.
    NotLast,
    /// The game or its database is gone.
    Missing,
    /// More than one game holds the written content.
    Ambiguous,
}

/// What a restore comes to without writing: the game is gone, already back, or changed since.
fn settled(current: Option<&str>, written: &str, previous: &str) -> Option<RestoreOutcome> {
    match current {
        None => Some(RestoreOutcome::Missing),
        Some(current) if current == previous => Some(RestoreOutcome::AlreadyRestored),
        Some(current) if current != written => Some(RestoreOutcome::Changed),
        Some(_) => None,
    }
}

/// The stamp of a plain database's game as it is, whatever its size; `None` when it is gone.
async fn plain_stamp(
    state: &AppState,
    database: &DatabaseHandle,
    game_id: i32,
    cancellation: &CancellationToken,
) -> Result<Option<String>, Error> {
    let authority = state.pgn_path_authority.clone();
    let repository = Arc::clone(&state.database_repository);
    let database = database.clone();
    BLOCKING_GATEWAY
        .spawn_cancellable(cancellation.clone(), move |token| {
            Ok(
                load_plain_row(&authority, &repository, &database, game_id, token)?
                    .map(|(game, photos)| game_row_stamp_with_photos(&game, photos.as_deref())),
            )
        })
        .await
}

fn row_restored(
    written: Result<(), Error>,
    database: DatabaseHandle,
    game_id: i32,
) -> Result<RestoreOutcome, Error> {
    match written {
        Ok(()) => Ok(RestoreOutcome::Restored {
            location: GameLocation::Plain { database, game_id },
        }),
        Err(Error::StaleGame) => Ok(RestoreOutcome::Changed),
        Err(Error::GameNotFound(_)) => Ok(RestoreOutcome::Missing),
        Err(error) => Err(error),
    }
}

/// Writes `previous` back over the game the Coach wrote, only while it still holds
/// `written_stamp`.
pub(crate) async fn restore_game(
    state: &AppState,
    target: RestoreTarget,
    written_stamp: &str,
    previous_stamp: &str,
    previous: Vec<u8>,
    cancellation: &CancellationToken,
) -> Result<RestoreOutcome, Error> {
    match target {
        RestoreTarget::Plain { database, game_id } => {
            let current = plain_stamp(state, &database, game_id, cancellation).await?;
            if let Some(settled) = settled(current.as_deref(), written_stamp, previous_stamp) {
                return Ok(settled);
            }
            let written = write_plain_moves(
                state,
                database.clone(),
                game_id,
                written_stamp.to_owned(),
                previous,
                cancellation,
            )
            .await;
            row_restored(written.map(|_| ()), database, game_id)
        }
        RestoreTarget::PlainDetails { database, game_id } => {
            let current = plain_stamp(state, &database, game_id, cancellation).await?;
            if let Some(settled) = settled(current.as_deref(), written_stamp, previous_stamp) {
                return Ok(settled);
            }
            let details = serde_json::from_slice(&previous)
                .map_err(|_| Error::InvalidInput("kept game details are unreadable".into()))?;
            let written = write_row_details(
                state,
                database.clone(),
                game_id,
                written_stamp.to_owned(),
                details,
                cancellation,
            )
            .await;
            row_restored(written.map(|_| ()), database, game_id)
        }
        RestoreTarget::Created { database, game_id } => {
            let Some(current) = plain_stamp(state, &database, game_id, cancellation).await? else {
                return Ok(RestoreOutcome::AlreadyRestored);
            };
            if current != written_stamp {
                return Ok(RestoreOutcome::Changed);
            }
            let deleted = delete_row(
                state,
                database.clone(),
                game_id,
                written_stamp.to_owned(),
                cancellation,
            )
            .await;
            match deleted {
                // Gone since the look above.
                Err(Error::GameNotFound(_)) => Ok(RestoreOutcome::AlreadyRestored),
                deleted => row_restored(deleted, database, game_id),
            }
        }
        RestoreTarget::File { file, ordinal } => {
            let current = file_game_at(state, &file, ordinal, cancellation)
                .await?
                .present()
                .map(|game| game.stamp);
            if let Some(settled) = settled(current.as_deref(), written_stamp, previous_stamp) {
                return Ok(settled);
            }
            if cancellation.is_cancelled() {
                return Err(Error::Cancellation);
            }
            let text = String::from_utf8(previous)
                .map_err(|_| Error::InvalidInput("kept game text is not UTF-8".into()))?;
            let expected = WriteExpectation::Game {
                stamp: written_stamp.to_owned(),
            };
            match pgn::write_game_with_state(state, file.clone(), ordinal, text, expected).await {
                Ok(_) => Ok(RestoreOutcome::Restored {
                    location: GameLocation::File { file, ordinal },
                }),
                Err(Error::StaleGame | Error::Conflict(_)) => Ok(RestoreOutcome::Changed),
                Err(error) => Err(error),
            }
        }
        RestoreTarget::Chapter { file, ordinal } => {
            super::coach_repertoire::delete_added_chapter(
                state,
                &file,
                ordinal,
                written_stamp,
                cancellation,
            )
            .await
        }
        RestoreTarget::Linked { collection } => {
            let authority = state.pgn_path_authority.clone();
            let (written, previous_key) = (written_stamp.to_owned(), previous_stamp.to_owned());
            let found = BLOCKING_GATEWAY
                .spawn_cancellable(cancellation.clone(), move |token| {
                    let Some(service) = authority.collections()? else {
                        return Ok((SourceGameLookup::NotLinked, None));
                    };
                    let of = CollectionOf::Id(collection);
                    // A file that changes during the read is a game changed since.
                    let lookup = |key| match service.source_game(&authority, of, key, token) {
                        Err(Error::StaleGame) => Ok(SourceGameLookup::Missing),
                        other => other,
                    };
                    match lookup(SourceGameKey::Stamp(&written))? {
                        SourceGameLookup::Missing => {
                            let previous = lookup(SourceGameKey::Stamp(&previous_key))?;
                            Ok((SourceGameLookup::Missing, Some(previous)))
                        }
                        other => Ok((other, None)),
                    }
                })
                .await?;
            let game = match found {
                (SourceGameLookup::Found(game), _) => game,
                (SourceGameLookup::Missing, Some(SourceGameLookup::Found(_))) => {
                    return Ok(RestoreOutcome::AlreadyRestored)
                }
                (SourceGameLookup::Missing, Some(SourceGameLookup::Ambiguous))
                | (SourceGameLookup::Ambiguous, _) => return Ok(RestoreOutcome::Ambiguous),
                (SourceGameLookup::NotLinked, _) => return Ok(RestoreOutcome::Missing),
                (SourceGameLookup::Missing, _) => return Ok(RestoreOutcome::Changed),
            };
            if cancellation.is_cancelled() {
                return Err(Error::Cancellation);
            }
            let text = String::from_utf8(previous)
                .map_err(|_| Error::InvalidInput("kept linked game is not UTF-8".into()))?;
            match pgn::write_game_with_state(
                state,
                game.file.clone(),
                game.ordinal,
                text,
                WriteExpectation::LinkedGame {
                    stamp: game.stamp.clone(),
                    revision: game.generation.clone(),
                },
            )
            .await
            {
                Ok(written) => Ok(RestoreOutcome::Restored {
                    location: GameLocation::Linked {
                        collection,
                        file: game.file,
                        ordinal: game.ordinal,
                        generation: written.revision.unwrap_or(game.generation),
                    },
                }),
                // The file changed between the lookup and the write.
                Err(Error::StaleGame | Error::Conflict(_)) => Ok(RestoreOutcome::Changed),
                Err(error) => Err(error),
            }
        }
    }
}
