//! Reads a staged SCID database (`.si4` or `.si5` with its game and name files) as PGN games for
//! the import pipeline.
//!
//! `scid_parse` decodes each game; this module renders it as PGN. The crate is vendored with
//! bounded string lengths and variation depth (`vendor/scid_parse/CHESSFABLE.md`). What it can
//! still do wrong on a damaged database — panic, or point a game outside the game file — is
//! contained here: opening fails with a typed error, one damaged game is skipped.

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::Path;

use scid_parse::{
    Game, IndexEntry, IndexEntryV4, IndexEntryV5, IndexFlag, Move as ScidMove, ReadError,
    ScidDatabase, Variation,
};
use shakmaty::san::SanPlus;
use shakmaty::{Chess, Color, EnPassantMode, Position};

use super::pgn_stream::{GameRecords, NextRecord};
use super::staging::{DatabaseSet, StagedDatabase};
use crate::error::{DatabaseImportFailure, Error};

/// The seven-tag roster, in PGN order, with the value written when a game has none.
const ROSTER: [(&str, &str); 7] = [
    ("Event", "?"),
    ("Site", "?"),
    ("Date", "????.??.??"),
    ("Round", "?"),
    ("White", "?"),
    ("Black", "?"),
    ("Result", "*"),
];

/// Movetext lines are broken between tokens once they would pass this many characters.
const LINE_WIDTH: usize = 79;

/// The longest tag value written. A name or event is far shorter; a longer value in a damaged
/// name file skips its game, well inside the PGN parser's 10 MiB token limit.
const MAX_TAG_VALUE_BYTES: usize = 64 * 1024;

enum Opened {
    V4(ScidDatabase<IndexEntryV4>),
    V5(ScidDatabase<IndexEntryV5>),
}

/// A staged SCID database as a sequence of rendered games, in index order.
pub(crate) struct ScidGames {
    // Declaration order is drop order: the database's files close before the staging folder that
    // holds them is removed (Windows cannot remove an open file).
    database: Opened,
    // Held for its drop: the staging folder goes when the reader does. `None` only in tests that
    // read fixture files in place.
    _staged: Option<StagedDatabase>,
    /// Length of the staged game file: an index entry pointing past it is damage in that entry.
    game_file_len: u64,
    next: usize,
    count: usize,
}

/// Runs `body`, turning a panic in the reader into `None`.
fn contained<T>(body: impl FnOnce() -> T) -> Option<T> {
    catch_unwind(AssertUnwindSafe(body)).ok()
}

/// Whether a reader I/O error is the operating system refusing a read (which ends the import)
/// rather than the reader running off the end of damaged data.
pub(super) fn is_system_failure(error: &std::io::Error) -> bool {
    !matches!(
        error.kind(),
        std::io::ErrorKind::UnexpectedEof | std::io::ErrorKind::InvalidData
    )
}

impl ScidGames {
    /// Opens the staged set. `set` is `Scid4` or `Scid5`.
    pub(crate) fn open(staged: StagedDatabase, set: DatabaseSet) -> Result<Self, Error> {
        let game_file_len = set
            .scid_games_extension()
            .and_then(|extension| staged.member_len(extension))
            .ok_or(Error::DatabaseImport(DatabaseImportFailure::MissingFile))?;
        let prefix = staged.headers().with_extension("");
        Self::from_parts(&prefix, set, game_file_len, Some(staged))
    }

    /// Opens a set in place, for tests that read fixture files without staging them.
    #[cfg(test)]
    pub(super) fn open_in_place(
        prefix: &Path,
        set: DatabaseSet,
        game_file_len: u64,
    ) -> Result<Self, Error> {
        Self::from_parts(prefix, set, game_file_len, None)
    }

    fn from_parts(
        prefix: &Path,
        set: DatabaseSet,
        game_file_len: u64,
        staged: Option<StagedDatabase>,
    ) -> Result<Self, Error> {
        let database = contained(|| open_database(prefix, set)).ok_or_else(|| {
            log::warn!("SCID import: the reader stopped while opening the database");
            Error::DatabaseImport(DatabaseImportFailure::Unreadable)
        })??;
        let count = match &database {
            Opened::V4(database) => database.len(),
            Opened::V5(database) => database.len(),
        };
        Ok(Self {
            database,
            _staged: staged,
            game_file_len,
            next: 0,
            count,
        })
    }
}

fn open_database(prefix: &Path, set: DatabaseSet) -> Result<Opened, Error> {
    let opened = match set {
        DatabaseSet::Scid4 => ScidDatabase::new_v4(prefix).map(Opened::V4),
        DatabaseSet::Scid5 => ScidDatabase::new_v5(prefix).map(Opened::V5),
        _ => return Err(Error::DatabaseImport(DatabaseImportFailure::Unreadable)),
    };
    opened.map_err(|error| {
        log::warn!("SCID import: {error}");
        match error {
            ReadError::Io(source) if is_system_failure(&source) => Error::from(source),
            _ => Error::DatabaseImport(DatabaseImportFailure::Unreadable),
        }
    })
}

/// Reads and renders game `index`: `Passed` for a deleted game, `Skipped` for a damaged one.
/// Only the operating system refusing a read is an error.
fn read_record(
    database: &impl ScidSource,
    index: usize,
    game_file_len: u64,
) -> Result<NextRecord, Error> {
    let id = index as u64 + 1;
    let skipped = |why: String| Ok(NextRecord::Skipped { id, why });
    let Some(entry) = database.entry(index) else {
        return skipped("it has no index entry".into());
    };
    if entry.flag(IndexFlag::Delete) {
        return Ok(NextRecord::Passed);
    }
    let end = (entry.offset() as u64).checked_add(entry.len() as u64);
    if end.is_none_or(|end| end > game_file_len) {
        return skipped("its moves lie outside the game file".into());
    }
    match database.read_game(index) {
        Ok(Some(game)) => match render(&game) {
            Ok(text) => Ok(NextRecord::Framed(text.into_bytes())),
            Err(why) => skipped(why),
        },
        Ok(None) => skipped("it has no index entry".into()),
        Err(ReadError::Io(source)) if is_system_failure(&source) => {
            log::warn!("SCID import: {source}");
            Err(Error::from(source))
        }
        Err(error) => skipped(error.to_string()),
    }
}

/// `ScidDatabase`'s index entry and game for both index versions: the crate bounds those methods
/// by a private trait, so generic code over both versions goes through this one.
trait ScidSource {
    type Entry: IndexEntry;
    fn entry(&self, index: usize) -> Option<Self::Entry>;
    fn read_game(&self, index: usize) -> Result<Option<Game<'_>>, ReadError>;
}

macro_rules! scid_source {
    ($entry:ty) => {
        impl ScidSource for ScidDatabase<$entry> {
            type Entry = $entry;
            fn entry(&self, index: usize) -> Option<$entry> {
                self.get_index_entry(index)
            }
            fn read_game(&self, index: usize) -> Result<Option<Game<'_>>, ReadError> {
                self.get_game(index)
            }
        }
    };
}

scid_source!(IndexEntryV4);
scid_source!(IndexEntryV5);

impl GameRecords for ScidGames {
    fn next_record(&mut self) -> Result<NextRecord, Error> {
        if self.next < self.count {
            let index = self.next;
            self.next += 1;
            let game_file_len = self.game_file_len;
            let database = &self.database;
            let record = contained(|| match database {
                Opened::V4(database) => read_record(database, index, game_file_len),
                Opened::V5(database) => read_record(database, index, game_file_len),
            });
            match record {
                Some(record) => return record,
                None => {
                    return Ok(NextRecord::Skipped {
                        id: index as u64 + 1,
                        why: "the reader stopped on its data".into(),
                    })
                }
            }
        }
        Ok(NextRecord::End)
    }
}

/// Renders one game as PGN text: tags, a blank line, movetext ending in the termination marker,
/// and a blank line. `Err` names why the game cannot be rendered (an illegal move, a line break in
/// a tag).
pub(crate) fn render(game: &Game<'_>) -> Result<String, String> {
    let tags: Vec<(&str, &str)> = game
        .pgn_tags()
        .iter()
        .map(|(name, value)| (name.as_ref(), value.as_ref()))
        .collect();
    render_parts(&tags, game.starting_position(), game.mainline())
}

/// [`render`] from a game's parts: its tags (any order), its set-up position, its mainline.
pub(super) fn render_parts(
    tags: &[(&str, &str)],
    start: Option<&Chess>,
    mainline: &Variation,
) -> Result<String, String> {
    let mut out = String::new();
    let tag = |name: &str| {
        tags.iter()
            .find(|(key, _)| *key == name)
            .map(|(_, value)| *value)
    };
    // Only the four PGN outcomes may end the movetext; any other value is unfinished.
    let termination = tag("Result")
        .filter(|result| matches!(*result, "1-0" | "0-1" | "1/2-1/2"))
        .unwrap_or("*");
    for (name, missing) in ROSTER {
        let value = match name {
            "Result" => termination,
            _ => tag(name).unwrap_or(missing),
        };
        push_tag(&mut out, name, value)?;
    }
    if let Some(position) = start {
        push_tag(&mut out, "SetUp", "1")?;
        let fen = shakmaty::fen::Fen::from_position(position.clone(), EnPassantMode::Legal);
        push_tag(&mut out, "FEN", &fen.to_string())?;
    }
    let mut rest: Vec<(&str, &str)> = tags
        .iter()
        .copied()
        .filter(|(name, _)| {
            !ROSTER.iter().any(|(roster, _)| roster == name) && !matches!(*name, "SetUp" | "FEN")
        })
        .collect();
    rest.sort_unstable();
    for (name, value) in rest {
        push_tag(&mut out, name, value)?;
    }
    out.push('\n');
    let mut movetext = Movetext::default();
    let mut position = start.cloned().unwrap_or_default();
    movetext.line(mainline, &mut position)?;
    movetext.token(termination);
    out.push_str(&movetext.layout());
    out.push_str("\n\n");
    Ok(out)
}

fn push_tag(out: &mut String, name: &str, value: &str) -> Result<(), String> {
    if !super::pgn_stream::is_pgn_tag_name(name) {
        return Err(format!("its tag name {name:?} is not a PGN tag name"));
    }
    if value.contains(['\n', '\r']) {
        return Err(format!("its {name} tag holds a line break"));
    }
    // The PGN parser refuses a tag longer than its token limit and would end the whole import.
    if value.len() > MAX_TAG_VALUE_BYTES {
        return Err(format!(
            "its {name} tag is longer than {MAX_TAG_VALUE_BYTES} bytes"
        ));
    }
    out.push('[');
    out.push_str(name);
    out.push_str(" \"");
    out.push_str(&crate::db::escape_pgn_tag_value(value));
    out.push_str("\"]\n");
    Ok(())
}

/// Movetext being written: whole tokens, laid out into lines by [`Movetext::layout`]. A `(` is
/// part of the token after it and a `)` part of the token before it.
#[derive(Default)]
struct Movetext {
    tokens: Vec<String>,
    /// Open parentheses the next token starts with.
    opening: usize,
    /// The next black move carries its number (`5...`): at the start of a line of play, after a
    /// comment and after a variation.
    number_black: bool,
}

impl Movetext {
    fn token(&mut self, token: &str) {
        let mut text = "(".repeat(self.opening);
        self.opening = 0;
        text.push_str(token);
        self.tokens.push(text);
    }

    fn open_variation(&mut self) {
        self.opening += 1;
    }

    fn close_variation(&mut self) {
        match self.tokens.last_mut() {
            Some(last) if self.opening == 0 => last.push(')'),
            // An empty variation: keep its parentheses together.
            _ => {
                self.opening = self.opening.saturating_sub(1);
                self.token("()");
            }
        }
        self.number_black = true;
    }

    /// The tokens separated by spaces, broken into lines between tokens so that no line passes
    /// [`LINE_WIDTH`] unless one token alone is longer.
    fn layout(&self) -> String {
        let mut text = String::new();
        let mut column = 0;
        for token in &self.tokens {
            let width = token
                .split('\n')
                .next()
                .map_or(0, |first| first.chars().count());
            if column > 0 {
                if column + 1 + width > LINE_WIDTH {
                    text.push('\n');
                    column = 0;
                } else {
                    text.push(' ');
                    column += 1;
                }
            }
            text.push_str(token);
            match token.rfind('\n') {
                // A comment may hold line breaks; the column counts from its last one.
                Some(last) => column = token[last + 1..].chars().count(),
                None => column += width,
            }
        }
        text
    }

    fn comment(&mut self, comment: &str) {
        let mut text = String::with_capacity(comment.len() + 2);
        text.push('{');
        for character in comment.chars() {
            match character {
                '{' => text.push('('),
                '}' => text.push(')'),
                '\r' => {}
                character => text.push(character),
            }
        }
        text.push('}');
        self.token(&text);
        self.number_black = true;
    }

    /// Writes the line of play `variation` from `position`, leaving `position` after its last move.
    /// A null move ends the line: Studio's importer stops a line at one, so nothing after it would
    /// be kept.
    fn line(&mut self, variation: &Variation, position: &mut Chess) -> Result<(), String> {
        self.number_black = true;
        if let Some(comment) = variation.initial_comment() {
            self.comment(comment);
        }
        for annotated in variation.moves() {
            let before = position.clone();
            let number = before.fullmoves().get();
            match before.turn() {
                Color::White => self.token(&format!("{number}.")),
                Color::Black if self.number_black => self.token(&format!("{number}...")),
                Color::Black => {}
            }
            self.number_black = false;
            let m = match annotated.m() {
                ScidMove::Null => {
                    self.token("--");
                    return Ok(());
                }
                other => other
                    .as_shakmaty()
                    .ok_or_else(|| "a move could not be read".to_owned())?,
            };
            if !position.is_legal(&m) {
                return Err(format!("its move {m} is not legal"));
            }
            let san = SanPlus::from_move_and_play_unchecked(position, &m);
            self.token(&san.to_string());
            for nag in annotated.nags() {
                self.token(&format!("${nag}"));
            }
            if let Some(comment) = annotated.comment() {
                self.comment(comment);
            }
            for alternative in annotated.variations() {
                self.open_variation();
                self.line(alternative, &mut before.clone())?;
                self.close_variation();
            }
        }
        Ok(())
    }
}
