#![allow(warnings, clippy::all)]

pub(crate) mod gamebase;
pub(crate) mod parse;
mod v4;
mod v5;

// ChessRiddle Studio patch (see CHESSFABLE.md): name the index entry types of the two formats.
pub use v4::IndexEntryV4;
pub use v5::IndexEntryV5;

use crate::gamebase::Gamebase;
use memmap2::Mmap;
use shakmaty::fen::ParseFenError;
use shakmaty::{Chess, Color, Move as SMove, Outcome, PositionError, Role, Square};
use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap};
use std::fmt::{Display, Formatter};
use std::fs::File;
use std::marker::PhantomData;
use std::path::Path;

/**
Pre-defined flags supported by SCID.

For each flag, the numerical value is the bitmask used to extract the flag from the encoded value
in [`IndexEntry::flags_code()`].
*/
#[repr(u16)]
#[derive(Debug, Eq, PartialEq, Copy, Clone)]
pub enum IndexFlag {
    Start = 0x01,
    Promotion = 0x02,
    Underpromotion = 0x04,
    Delete = 0x08,
    WhiteOpening = 0x10,
    BlackOpening = 0x20,
    Middlegame = 0x40,
    Endgame = 0x80,
    Novelty = 0x100,
    PawnStructure = 0x200,
    Tactics = 0x400,
    Kingside = 0x800,
    Queenside = 0x1000,
    Brilliancy = 0x2000,
    Blunder = 0x4000,
    User = 0x8000,
}

/**
Each index entry has six flags whose meaning the user can define themselves.

For each flag, the numerical value is the 0-indexed bit number used to store the flag in
[`IndexEntry::user_flags_code()`], so the bitmask to extract it is `1 << flag as u8`.
*/
#[repr(u8)]
#[derive(Debug, Eq, PartialEq, Copy, Clone)]
pub enum UserFlag {
    Custom1 = 0,
    Custom2 = 1,
    Custom3 = 2,
    Custom4 = 3,
    Custom5 = 4,
    Custom6 = 5,
}

/**
The various kinds of rating system SCID allows the user to specify for the ratings of the players.
*/
#[derive(Debug, Eq, PartialEq, Copy, Clone)]
pub enum RatingType {
    Elo,
    Rating,
    Rapid,
    ICCF,
    USCF,
    DWZ,
    ECF,
    /** Only seven values are given meanings in the SCID source code, but the format allows for a
    total of 16 types; if an unknown value is encountered this variant will be used. */
    Unknown(u8),
}

/**
Roughly how many annotations are on a game.

In the index, SCID stores a rough count of the number of annotations (variations, comments, NAGs)
on a game. To save space, the full count is not stored, but rather an approximative binning into
sixteen buckets. The variant names in this enum are chosen to match the (numeric) string labels
used by SCID.
*/
#[derive(Debug, Copy, Clone, Eq, PartialEq)]
pub enum AnnotationCount {
    /// No annotations
    Zero,
    /// One annotation
    One,
    /// Two annotations
    Two,
    /// Three annotations
    Three,
    /// Four annotations
    Four,
    /// Five annotations
    Five,
    /// Six annnotations
    Six,
    /// Seven annotation
    Seven,
    /// Eight annotations
    Eight,
    /// Nine annotations
    Nine,
    /// Ten to twelve annotations
    Ten,
    /// 13 to 17 annotations
    Fifteen,
    /// 18 to 24 annotations
    Twenty,
    /// 25 to 34 annotations
    Thirty,
    /// 35 to 44 annotations
    Forty,
    /// 45 annotations or more
    Fifty,
}

impl AnnotationCount {
    fn from_code(code: u8) -> Self {
        match code {
            0 => Self::Zero,
            1 => Self::One,
            2 => Self::Two,
            3 => Self::Three,
            4 => Self::Four,
            5 => Self::Five,
            6 => Self::Six,
            7 => Self::Seven,
            8 => Self::Eight,
            9 => Self::Nine,
            10 => Self::Ten,
            11 => Self::Fifteen,
            12 => Self::Twenty,
            13 => Self::Thirty,
            14 => Self::Forty,
            /* SCID uses four bits, so a maximum of sixteen codes, but let's just bin all larger
            values into the largest bucket in case something weird happens. */
            _ => Self::Fifty,
        }
    }
}

type Strings = BTreeMap<u32, String>;

/**
A database of chess games.

A SCID database is split into three components, each in its own file:

- First and foremost (and by far the largest!), the game database
- An index, telling us where in the game database file each game's data is located, and the most
  important pieces of information for each game for fast searching
- A list of interned strings (for players, events, sites and rounds), such that the index can
  store numerical IDs instead of full strings.

There are two formats supported, 4 and 5, which differ somewhat in the index and string database
formats, so you need to know which version you are opening and use either [`Self::new_v4()`] or
[`Self::new_v5()`] as appropriate.

# Safety

It's important to note that the index file, for both version 4 and 5, is _memory mapped_ by the
library, which means that concurrent modification of the underlying file is _undefined behaviour_,
so don't do that.
*/
pub struct ScidDatabase<T: IndexEntry> {
    players: Strings,
    events: Strings,
    sites: Strings,
    rounds: Strings,
    games: Gamebase<File>,
    index: Mmap,
    database_type: u32,
    autoload: Option<usize>,
    description: Vec<u8>,
    flag_descriptions: [Vec<u8>; 6],
    phantom: PhantomData<T>,
}

#[allow(private_bounds)]
impl<T: IndexEntry> ScidDatabase<T>
where
    Mmap: Index<T>,
{
    fn new<P: AsRef<Path>>(gamebase: P, index: P) -> Result<Self, ReadError> {
        Ok(Self {
            players: Strings::new(),
            events: Strings::new(),
            sites: Strings::new(),
            rounds: Strings::new(),
            games: Gamebase::new(gamebase)?,
            index: unsafe { Mmap::map(&File::open(index)?)? },
            database_type: 0,
            autoload: None,
            description: Vec::new(),
            flag_descriptions: [const { Vec::new() }; 6],
            phantom: PhantomData,
        })
    }

    /** Returns the number of games in the database. */
    pub fn len(&self) -> usize {
        self.index.game_count()
    }

    /** Are there any games in the database? */
    pub fn is_empty(&self) -> bool {
        self.index.game_count() == 0
    }

    /** Returns game number `index` from the database (0-indexed). */
    pub fn get_game(&self, index: usize) -> Result<Option<Game<'_>>, ReadError> {
        let entry = if let Some(entry) = self.index.get_game(index) {
            entry
        } else {
            return Ok(None);
        };
        let mut game = self.games.read_game(entry.offset(), entry.len())?;

        if let Some(name) = self.players.get(&entry.white_id()) {
            game.pgn_tags.insert("White".into(), name.into());
        }
        if let Some(name) = self.players.get(&entry.black_id()) {
            game.pgn_tags.insert("Black".into(), name.into());
        }
        if let Some(name) = self.events.get(&entry.event_id()) {
            game.pgn_tags.insert("Event".into(), name.into());
        }
        if let Some(name) = self.sites.get(&entry.site_id()) {
            game.pgn_tags.insert("Site".into(), name.into());
        }
        if let Some(name) = self.rounds.get(&entry.round_id()) {
            game.pgn_tags.insert("Round".into(), name.into());
        }
        if let Some(result) = entry.result() {
            game.pgn_tags
                .insert("Result".into(), result.as_str().into());
        }
        if let Some(elo) = entry.white_elo() {
            game.pgn_tags
                .insert("WhiteElo".into(), elo.to_string().into());
        }
        if let Some(elo) = entry.black_elo() {
            game.pgn_tags
                .insert("BlackElo".into(), elo.to_string().into());
        }
        if let Some(date) = entry.date_string() {
            game.pgn_tags.insert("Date".into(), date.into());
        }
        if let Some(date) = entry.event_date_string() {
            game.pgn_tags.insert("EventDate".into(), date.into());
        }
        if let Some(eco) = entry.eco_string() {
            game.pgn_tags.insert("ECO".into(), eco.into());
        }
        if game.pgn_tags.contains_key("SetUp") {
            game.pgn_tags.insert(
                "FEN".into(),
                shakmaty::fen::Fen::from_position(
                    game.starting_position.clone().unwrap_or_else(Chess::new),
                    shakmaty::EnPassantMode::Legal,
                )
                .to_string()
                .into(),
            );
        }

        Ok(Some(game))
    }

    /** Returns index entry for game number `index` from the database (0-indexed). */
    pub fn get_index_entry(&self, index: usize) -> Option<T> {
        self.index.get_game(index)
    }

    pub fn iter(&self) -> Iter<T> {
        Iter::new(self)
    }

    /** Returns the database's type code. */
    pub fn database_type(&self) -> u32 {
        self.database_type
    }

    /** Returns the bytes of the database's description string. */
    pub fn description_bytes(&self) -> &[u8] {
        self.description.as_slice()
    }

    /** Returns the index of the game the database is set to autoload on opening. */
    pub fn autoload(&self) -> Option<usize> {
        self.autoload
    }

    /** Returns the bytes of the description of the user defined flag `flag`. */
    pub fn flag_description_bytes(&self, flag: UserFlag) -> &[u8] {
        self.flag_descriptions[flag as usize].as_slice()
    }

    /** Returns the descriptive string of the database. The string bytes are decoded with
    [`String::from_utf8_lossy()`], for custom decoding see
    [`description_bytes()`](Self::description_bytes()). */
    pub fn description(&self) -> Cow<'_, str> {
        String::from_utf8_lossy(self.description_bytes())
    }

    /** Returns the description of the user defined flag `flag`. The string bytes are decoded with
    [`String::from_utf8_lossy()`], for custom decoding see
    [`flag_description_bytes()`](Self::flag_description_bytes()) */
    pub fn flag_description(&self, flag: UserFlag) -> Cow<'_, str> {
        String::from_utf8_lossy(self.flag_description_bytes(flag))
    }
}

trait Index<T: IndexEntry> {
    fn game_count(&self) -> usize;
    fn get_game(&self, index: usize) -> Option<T>;
}

/// Information stored in the index for a single game.
#[allow(clippy::len_without_is_empty)]
pub trait IndexEntry {
    /** Returns the byte offset in the game file where the game's data start. */
    fn offset(&self) -> usize;

    /** Returns the number of bytes in the game's data. */
    fn len(&self) -> usize;

    /** Returns the ID of the white player's name in the list of player names. */
    fn white_id(&self) -> u32;

    /** Returns the rating of the white player, if any. */
    fn white_elo(&self) -> Option<u16>;

    /** Returns the rating type code of the white player. */
    fn white_rating_type_code(&self) -> u8;

    /** Returns the rating type of the white player. */
    fn white_rating_type(&self) -> RatingType {
        Self::rating_type(self.white_rating_type_code())
    }

    /** Returns the ID of the black player's name in the list of player names. */
    fn black_id(&self) -> u32;

    /** Returns the rating of the black player, if any. */
    fn black_elo(&self) -> Option<u16>;

    /** Returns the rating type code of the black player. */
    fn black_rating_type_code(&self) -> u8;

    /** Returns the rating type of the black player. */
    fn black_rating_type(&self) -> RatingType {
        Self::rating_type(self.black_rating_type_code())
    }

    /** Returns the ID of the event name in the list of event names. */
    fn event_id(&self) -> u32;

    /** Returns the ID of the site name in the list of site names. */
    fn site_id(&self) -> u32;

    /** Returns the ID of the round string in the list of round strings.

    The round number is a string, because in tournaments like the FIDE world cup each round is a
    mini-match, so round "1.1" will be the first game in round 1, "1.2" the second game, and so on. */
    fn round_id(&self) -> u32;

    /** Returns the result of the game, if any. */
    fn result(&self) -> Option<Outcome> {
        let result_code = self.result_code();
        match result_code {
            0 => None,
            1 => Some(Outcome::Decisive {
                winner: Color::White,
            }),
            2 => Some(Outcome::Decisive {
                winner: Color::Black,
            }),
            3 => Some(Outcome::Draw),
            _ => panic!("Invalid result code {result_code}"),
        }
    }

    /** Returns the result code of the game. */
    fn result_code(&self) -> u8;

    /** Returns the encoded date of the game. For details of the date encoding, see
    [`Self::date_to_string()`]. */
    fn date(&self) -> u32;

    /** Returns the date of the game as a PGN-formatted string. Unknown components are represented
    by question marks, four for the year and two for the day and month.*/
    fn date_string(&self) -> Option<String> {
        Self::date_to_string(self.date())
    }

    /** Returns the encoded date of the game's event. For details of the date encoding, see
    [`Self::date_to_string()`]. */
    fn event_date(&self) -> u32;

    /** Returns the event date of the game as a PGN-formatted string. Unknown components are
    represented by question marks, four for the year and two for the day and month.*/
    fn event_date_string(&self) -> Option<String> {
        Self::date_to_string(self.event_date())
    }

    /** Converts a rating type code to a [`RatingType`]. */
    fn rating_type(code: u8) -> RatingType {
        match code {
            0 => RatingType::Elo,
            1 => RatingType::Rating,
            2 => RatingType::Rapid,
            3 => RatingType::ICCF,
            4 => RatingType::USCF,
            5 => RatingType::DWZ,
            6 => RatingType::ECF,
            _ => RatingType::Unknown(code),
        }
    }

    /** Converts an encoded date to a PGN-formatted string. The SCID date encoding uses 20 bits in
    total to encode date; the low 5 bits encode the day number, the next 4 bits encode month
    number, and the remaining bits encode the year number. In all cases a, a value of 0 means the
    component is unknown. */
    fn date_to_string(date: u32) -> Option<String> {
        if date == 0 {
            return None;
        }

        let year = date >> 9;
        let month = (date >> 5) & 0xf;
        let day = date & 0x1f;

        let mut out = String::new();
        if year != 0 {
            out.push_str(&year.to_string());
        } else {
            out.push_str("????");
        }

        out.push('.');

        if month != 0 {
            out.push_str(&format!("{month:02}"));
        } else {
            out.push_str("??");
        }

        out.push('.');

        if day != 0 {
            out.push_str(&format!("{day:02}"));
        } else {
            out.push_str("??");
        }

        Some(out)
    }

    /** Returns the encoded ECO code of the game's opening. */
    fn eco_code(&self) -> u16;

    // TODO: Describe encoding.
    /** Converts an encoded ECO value to its string representation. */
    fn eco_string(&self) -> Option<String> {
        let code = self.eco_code();
        if code == 0 {
            return None;
        }
        let code = code - 1;

        let mut out = String::new();
        let base_code = code / 131;
        out.push(offset_char('A', base_code / 100));
        out.push(offset_char('0', (base_code % 100) / 10));
        out.push(offset_char('0', base_code % 10));

        let extension = code % 131;
        if extension != 0 {
            let extension = extension - 1;
            out.push(offset_char('a', extension / 5));

            let extension = extension % 5;
            if extension != 0 {
                out.push(offset_char('0', extension))
            }
        }

        Some(out)
    }

    /// Get the approximate number of variations in the annotated game.
    fn variation_count(&self) -> AnnotationCount;

    /// Get the approximate number of NAGs (numeric annotation glyphs, like ! and ?!) in the annotated game.
    fn nag_count(&self) -> AnnotationCount;

    /// Get the approximate number of comments in the annotated game.
    fn comment_count(&self) -> AnnotationCount;

    /** Returns the bit-packed flag value from the index. Unless you want to do something specific,
    [`flag()`](Self::flag()) is probably more convenient. */
    fn flags_code(&self) -> u16;

    /** Is `flag` set? */
    fn flag(&self, flag: IndexFlag) -> bool {
        (self.flags_code() & flag as u16) != 0
    }

    /** Returns the bit-packed user-defined flag value from the index. Unless you want to do
    something specific, [`user_flag()`](Self::user_flag()) is probably more convenient.

    The user-defined labels for the flags can be retrieved with [`ScidDatabase::flag_description()`]. */
    fn user_flags_code(&self) -> u8;
    fn user_flag(&self, flag: UserFlag) -> bool {
        (self.user_flags_code() & (1 << flag as u8)) != 0
    }

    // TODO: Final material signature
    // TODO: Stored line code
    // TODO: Home pawn data
}

fn offset_char(c: char, offset: u16) -> char {
    char::try_from(c as u32 + offset as u32).unwrap()
}

/** An iterator over the games in a SCID database. */
pub struct Iter<'db, T: IndexEntry> {
    db: &'db ScidDatabase<T>,
    position: usize,
    length: usize,
}

#[allow(private_bounds)]
impl<'db, T: IndexEntry> Iter<'db, T>
where
    Mmap: Index<T>,
{
    fn new(db: &'db ScidDatabase<T>) -> Self {
        Self {
            db,
            position: 0,
            length: db.len(),
        }
    }
}

impl<'db, T: IndexEntry> Iterator for Iter<'db, T>
where
    Mmap: Index<T>,
{
    type Item = Result<Game<'db>, ReadError>;

    fn next(&mut self) -> Option<Self::Item> {
        if self.position < self.length {
            let out = self.db.get_game(self.position);
            self.position += 1;
            out.transpose()
        } else {
            None
        }
    }
}

/** A chess move stored in a SCID database.

This enum is intentionally very similar to the representation used in [`shakmaty`], but with the
addition of a null move and without the put move, since we don't support variants. */
#[derive(Copy, Clone, Debug, PartialEq)]
pub enum Move {
    Normal {
        role: Role,
        from: Square,
        capture: Option<Role>,
        to: Square,
        promotion: Option<Role>,
    },
    EnPassant {
        from: Square,
        to: Square,
    },
    Castle {
        king: Square,
        rook: Square,
    },
    Null,
}

impl Move {
    /** Converts this move into a [`shakmaty`] move, or `None` in the case of a null move. */
    pub fn as_shakmaty(&self) -> Option<shakmaty::Move> {
        let value = match *self {
            Move::Normal {
                from,
                to,
                role,
                promotion,
                capture,
            } => SMove::Normal {
                from,
                to,
                role,
                promotion,
                capture,
            },
            Move::EnPassant { from, to } => SMove::EnPassant { from, to },
            Move::Castle { king, rook } => SMove::Castle { king, rook },
            Move::Null => return None,
        };
        Some(value)
    }
}

/**
A move with its accompanying annotations.

The annotations can be:

- Any number of variations, where the first move of each variation is an alternative move that can
  be played _instead_ of this move.
- Any number of Numeric Annotation Glyphs (NAGs). The glyphs are encoded as bytes whose meaning are
  specified in the [PGN] standard, but the actual intended meaning can also be different from those
  given in the standard, especially for higher values.
- An optional, single string comment.

[PGN]: https://www.saremba.de/chessgml/standards/pgn/pgn-complete.htm#c10
*/
#[derive(Debug, PartialEq)]
pub struct AnnotatedMove {
    m: Move,
    variations: Vec<Variation>,
    nags: Vec<u8>,
    comment: Option<String>,
}

impl AnnotatedMove {
    /** Returns the move played. */
    pub fn m(&self) -> &Move {
        &self.m
    }

    /** Returns any variations originating at this move; that is, the first move of each variation
    are alternative moves that could be played _instead_ of this move. */
    pub fn variations(&self) -> &Vec<Variation> {
        &self.variations
    }

    /** Returns any Numeric Annotation Glyphs (NAGs) attached to this move. For the typical meaning
    of the codes, see the [PGN] standard.

    [PGN]: https://www.saremba.de/chessgml/standards/pgn/pgn-complete.htm#c10 */
    pub fn nags(&self) -> &Vec<u8> {
        &self.nags
    }

    /** Returns the comment to this move, if any. */
    pub fn comment(&self) -> &Option<String> {
        &self.comment
    }
}

/** A sequence of moves with their annotations, and possibly an initial comment before the very
first move. */
#[derive(Debug, PartialEq)]
pub struct Variation {
    initial_comment: Option<String>,
    moves: Vec<AnnotatedMove>,
}

impl Variation {
    /** Returns the annotated moves of this line. */
    pub fn moves(&self) -> &Vec<AnnotatedMove> {
        &self.moves
    }

    /** Returns the comment before the first move of the variation, if any. */
    pub fn initial_comment(&self) -> &Option<String> {
        &self.initial_comment
    }
}

/** A game of chess stored in a database. */
#[derive(Debug, PartialEq)]
pub struct Game<'db> {
    starting_position: Option<Chess>,
    mainline: Variation,
    pgn_tags: HashMap<Cow<'static, str>, Cow<'db, str>>,
}

impl<'db> Game<'db> {
    /** Returns the starting position of the game, if it is different from the standard chess
    initial position. */
    pub fn starting_position(&self) -> Option<&Chess> {
        self.starting_position.as_ref()
    }

    /** Returns the mainline variation of the game. */
    pub fn mainline(&self) -> &Variation {
        &self.mainline
    }

    /** Returns all the PGN tags attached to the game.

    For details, see the [Seven Tag Roster] and [Supplemental tag names] sections of the PGN
    standard.

    [Seven Tag Roster]: https://www.saremba.de/chessgml/standards/pgn/pgn-complete.htm#c8.1.1
    [Supplemental tag names]: https://www.saremba.de/chessgml/standards/pgn/pgn-complete.htm#c9 */
    pub fn pgn_tags(&self) -> &HashMap<Cow<'static, str>, Cow<'db, str>> {
        &self.pgn_tags
    }
}

/** Errors that can occur when reading SCID database files. */
#[derive(Debug)]
pub enum ReadError {
    /** An error occured while performing the underlying IO. Certain very low-level checks in the
    file format code can also return this error (checking "magical" values identifying the file
    formats and checking that index file lengths are appropriate). */
    Io(std::io::Error),
    /// The FEN string identifying a starting position couldn't be parsed.
    Fen(ParseFenError),
    /// The parsed FEN setup for a starting position couldn't be converted to a legal chess position.
    Position(Box<PositionError<Chess>>),
    /// Input data was left over in an input where we expected to have fully consumed it.
    LeftoverData,
    /** The start/end variation and end game markers in parsed game data were unbalanced, at a
    given depth. That is, if the depth is zero an end variation marker was encountered while we
    were reading the mainline and for non-zero depths and end game marker was encountered while
    reading a variation at some depth. */
    UnbalancedEnd(usize),
    /// A start variation marker was encountered before any moves in the parent variation.
    VariationBeforeMove,
    /// A NAG was encountered in a variation before any move to attach it to has been read.
    NagBeforeMove,
    /** Internal logic error, indicative of a bug in the library (or a corrupted database). The
    move representation in the input indicates that a particular piece is being moved, but the
    board state indicates that the piece is not on the board. */
    MissingPieceAt,
    /// A call to [`Square::offset()`] tried to offset out of the board.
    Offset {
        /// The starting square
        square: Square,
        /// The offset used
        offset: i32,
    },
    /** An invalid knight move was encountered. Most likely a bug in the library, or possibly a
    corrupt database. */
    KnightMove(u8),
    /** An invalid queen move was encountered. Most likely a bug in the library, or possibly a
    corrupt database. */
    QueenMove(u8),
    /** ChessRiddle Studio patch: variations nest deeper than the reader follows. */
    VariationTooDeep,
}

impl Display for ReadError {
    fn fmt(&self, f: &mut Formatter<'_>) -> std::fmt::Result {
        // TODO
        write!(f, "{self:?}")
    }
}

impl std::error::Error for ReadError {}

impl From<std::io::Error> for ReadError {
    fn from(err: std::io::Error) -> Self {
        Self::Io(err)
    }
}

impl From<ParseFenError> for ReadError {
    fn from(value: ParseFenError) -> Self {
        Self::Fen(value)
    }
}

impl From<PositionError<Chess>> for ReadError {
    fn from(value: PositionError<Chess>) -> Self {
        Self::Position(Box::new(value))
    }
}

#[cfg(test)]
mod test;
