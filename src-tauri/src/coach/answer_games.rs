//! The stored games a personal Coach answer takes moves and lines from.
//!
//! Besides the board's game an answer can name a move of any game the Coach was given an identifier
//! of, `[[move:<game>:19...hxg5]]`, and a line that starts in it, `[[at:<game>:25... Qxd4]]`, where
//! `<game>` is written as in a game mark: a reviewed game's identifier or `<alias>:<id>`. Before an
//! answer is checked the games it names are read as they are stored now, so every move is checked
//! against its own game and never against the one on the board. A game that cannot be read has no
//! moves here: what the answer takes from it shows as plain text.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use specta::Type;
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

use super::{
    answer::START_PREFIX,
    brackets::{self, Bracket},
    error::CoachError,
    game_note_game::{NoteGame, NoteGameError},
    game_note_tools::{
        read_lookup_game, resolve_stored_game_name, NameRefusal, ReadLookupGame, ReadRefusal,
        ReviewSourceInput, StoredGameName,
    },
    lines::GameLine,
    personal_databases::{
        bounded_lookup, stored_game_link, LookupDatabases, LookupList, LOOKUP_DEADLINE,
    },
    personal_game_links::{game_key, PersonalGameLink, MAX_ANSWER_GAME_LINKS},
    personal_game_moves::{move_number, MOVE_MARK_PREFIX},
    review_cache::{ReviewCache, ReviewUserSide},
};
use crate::{
    db::{BoardOrientation, NormalizedGame},
    infra::path_authority::DatabaseHandle,
};

/// How the log names the reads of an answer's games.
const ANSWER_GAMES: &str = "answer games";

/// The game a move or a line of an answer belongs to when it is not the board's.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PersonalAnswerGame {
    pub game: PersonalGameLink,
    /// The side the player sees the game from: the one saved with it, else their own in a reviewed
    /// game, else the one a database game opens with.
    pub orientation: BoardOrientation,
}

/// A named game as it is stored now.
#[derive(Clone, Debug)]
pub(crate) struct AnswerGame {
    pub game: PersonalAnswerGame,
    pub line: GameLine,
}

/// Parts what a move or line mark names into the game it is from, as written, and the rest, which
/// starts with a move number. `None` for the game when the mark names the board's.
pub(crate) fn split_game(named: &str) -> (Option<&str>, &str) {
    if move_number(named).is_some() {
        return (None, named);
    }
    named
        .match_indices(':')
        .map(|(colon, _)| (&named[..colon], &named[colon + 1..]))
        .find(|(_, rest)| move_number(rest).is_some())
        .map_or((None, named), |(game, rest)| (Some(game), rest))
}

/// The distinct games the marks of `text` take moves and lines from, in order.
fn named_games(text: &str) -> Vec<String> {
    let mut keys: Vec<String> = Vec::new();
    brackets::split_segments(
        text,
        |_| (),
        |written| {
            let named = [MOVE_MARK_PREFIX, START_PREFIX]
                .into_iter()
                .find_map(|prefix| written.strip_prefix(prefix));
            if let Some(key) = named
                .and_then(|named| split_game(named).0)
                .and_then(game_key)
            {
                if !keys.contains(&key) {
                    keys.push(key);
                }
            }
            Bracket::Dropped
        },
    );
    keys
}

/// Arguments for [`read_stored_line`].
pub(crate) struct StoredLineRead<'a> {
    pub read: ReadLookupGame<'a>,
    /// What the refusal says when the row is gone or holds another game.
    pub missing: &'a str,
    /// The main line the game must still have; without it the row holds another game.
    pub analysis_key: Option<&'a str>,
}

/// Reads a stored game with its main line. The inner `Err` is the refusal a model reads. Shared
/// with a lesson's `from_game`.
pub(crate) async fn read_stored_line(
    request: StoredLineRead<'_>,
) -> Result<Result<(NormalizedGame, GameLine), String>, CoachError> {
    let game = match read_lookup_game(request.read).await? {
        Ok(game) => game,
        Err(ReadRefusal::Missing) => return Ok(Err(request.missing.to_owned())),
        Err(ReadRefusal::Other(reason)) => return Ok(Err(reason)),
    };
    let note = match NoteGame::from_stored(&game.fen, &game.moves) {
        Ok(note) => note,
        Err(error) => return Ok(Err(unusable_line(error).to_owned())),
    };
    if request
        .analysis_key
        .is_some_and(|key| key != note.analysis_key())
    {
        return Ok(Err(request.missing.to_owned()));
    }
    Ok(GameLine::new(note.root_fen(), note.uci())
        .map(|line| (game, line))
        .map_err(|_| unusable_line(NoteGameError::Unreadable).to_owned()))
}

fn unusable_line(error: NoteGameError) -> &'static str {
    match error {
        NoteGameError::InvalidStart => "The game has no start position that can be used.",
        NoteGameError::Unreadable | NoteGameError::VariationBeforeFirstMove => {
            "The game's moves cannot be read."
        }
        NoteGameError::NoMoves => "The game has no moves.",
    }
}

/// Where a turn reads the games its answer names.
pub(crate) struct AnswerGameSource<'a> {
    pub lookup: &'a LookupList,
    pub review_sources: &'a [ReviewSourceInput],
    pub review_cache: &'a Arc<ReviewCache>,
    pub rules_version: u32,
    pub access: Option<Arc<dyn LookupDatabases>>,
    pub cancellation: &'a CancellationToken,
    pub turn_id: &'a str,
}

/// What became of a named game.
enum Named {
    Read(Box<AnswerGame>),
    /// No game has this identifier.
    Unknown,
    /// The game could not be read just now, or is not where it was stored.
    Unread,
}

/// The games of one answer, read once each. All reads together stay within one
/// [`LOOKUP_DEADLINE`], so an answer never waits longer than for one look-up.
pub(crate) struct AnswerGames<'a> {
    source: Option<AnswerGameSource<'a>>,
    games: HashMap<String, Named>,
    left: Duration,
}

impl<'a> AnswerGames<'a> {
    pub(crate) fn new(source: AnswerGameSource<'a>) -> Self {
        Self {
            source: Some(source),
            games: HashMap::new(),
            left: LOOKUP_DEADLINE,
        }
    }

    /// Already read games, by the key a mark names them with.
    #[cfg(test)]
    pub(crate) fn of(games: impl IntoIterator<Item = (String, AnswerGame)>) -> Self {
        Self {
            source: None,
            games: games
                .into_iter()
                .map(|(key, game)| (key, Named::Read(Box::new(game))))
                .collect(),
            left: LOOKUP_DEADLINE,
        }
    }

    /// The game a mark names, when it was read.
    pub(crate) fn find(&self, written: &str) -> Option<&AnswerGame> {
        match self.games.get(&game_key(written)?)? {
            Named::Read(game) => Some(game),
            Named::Unknown | Named::Unread => None,
        }
    }

    /// Whether the game a mark names exists but could not be read.
    pub(crate) fn unread(&self, written: &str) -> bool {
        game_key(written)
            .and_then(|key| self.games.get(&key))
            .is_some_and(|named| matches!(named, Named::Unread))
    }

    /// Reads the games `text` names that were not read yet. Only the turn's cancellation fails.
    pub(crate) async fn load(&mut self, text: &str) -> Result<(), CoachError> {
        for key in named_games(text) {
            if self.games.contains_key(&key) {
                continue;
            }
            if self.games.len() >= MAX_ANSWER_GAME_LINKS {
                break;
            }
            let named = self.read_named(&key).await?;
            self.games.insert(key, named);
        }
        Ok(())
    }

    /// The game `key` names, or `None` (logged) when it cannot be read or opened.
    pub(crate) async fn read(&mut self, key: &str) -> Result<Option<AnswerGame>, CoachError> {
        Ok(match self.read_named(key).await? {
            Named::Read(game) => Some(*game),
            Named::Unknown | Named::Unread => None,
        })
    }

    async fn read_named(&mut self, key: &str) -> Result<Named, CoachError> {
        let Some(source) = &self.source else {
            return Ok(Named::Unknown);
        };
        let started = Instant::now();
        let game = source.read(key, self.left).await;
        self.left = self.left.saturating_sub(started.elapsed());
        game
    }

    /// The game stored at `id` of `database`.
    pub(crate) async fn read_row(
        &mut self,
        database: &DatabaseHandle,
        id: i32,
    ) -> Result<Option<AnswerGame>, CoachError> {
        let Some(source) = &self.source else {
            return Ok(None);
        };
        let Some(source_id) = source.source_id(database) else {
            return Ok(None);
        };
        source
            .read_at(source_id, database, id, None, None, self.left)
            .await
    }
}

impl AnswerGameSource<'_> {
    /// The stable key of a database the turn lists, by which its games are opened again.
    fn source_id(&self, database: &DatabaseHandle) -> Option<&str> {
        super::game_comments::source_key_of(self.review_sources, database)
            .or_else(|| self.lookup.source_key_of(database))
    }

    async fn read(&self, key: &str, left: Duration) -> Result<Named, CoachError> {
        let named = resolve_stored_game_name(
            key,
            self.lookup,
            self.review_sources,
            self.review_cache,
            self.rules_version,
            ANSWER_GAMES,
            self.turn_id,
        )
        .await?;
        let read = match named {
            Ok(StoredGameName::Library {
                database, game_id, ..
            }) => {
                let Some(source_id) = self.source_id(&database) else {
                    return Ok(Named::Unread);
                };
                self.read_at(source_id, &database, game_id, None, None, left)
                    .await?
            }
            Ok(StoredGameName::Reviewed {
                target,
                source,
                row,
                ..
            }) => {
                let side = target.user_side.map(|side| match side {
                    ReviewUserSide::White => BoardOrientation::White,
                    ReviewUserSide::Black => BoardOrientation::Black,
                });
                self.read_at(
                    &target.source_id,
                    &source.database,
                    row,
                    Some(&target.analysis_key),
                    side,
                    left,
                )
                .await?
            }
            Err(refusal) => {
                log::info!(
                    "personal_coach: an answer's game {key} is not available (turn_id={}): {}",
                    self.turn_id,
                    refusal.text()
                );
                return Ok(match refusal {
                    NameRefusal::Unknown(_) => Named::Unknown,
                    NameRefusal::Unavailable(_) => Named::Unread,
                });
            }
        };
        Ok(read.map_or(Named::Unread, |game| Named::Read(Box::new(game))))
    }

    async fn read_at(
        &self,
        source_id: &str,
        database: &DatabaseHandle,
        id: i32,
        analysis_key: Option<&str>,
        side: Option<BoardOrientation>,
        left: Duration,
    ) -> Result<Option<AnswerGame>, CoachError> {
        let Some(access) = self.access.clone() else {
            return Ok(None);
        };
        let started = Instant::now();
        let stored = read_stored_line(StoredLineRead {
            read: ReadLookupGame {
                access: Some(Arc::clone(&access)),
                cancellation: self.cancellation,
                deadline: left,
                tool: ANSWER_GAMES,
                turn_id: self.turn_id,
                database: database.clone(),
                id,
                label: source_id,
            },
            missing: "The game is not where it was stored.",
            analysis_key,
        })
        .await?;
        let (game, line) = match stored {
            Ok(stored) => stored,
            Err(refusal) => {
                log::info!(
                    "personal_coach: an answer's game at {source_id} row {id} was not read \
                     (turn_id={}): {refusal}",
                    self.turn_id
                );
                return Ok(None);
            }
        };
        let Some(link) = stored_game_link(source_id, &game) else {
            return Ok(None);
        };
        // The side saved with the game wins, as it does when the game opens.
        let orientation = match game.orientation.or(side) {
            Some(side) => side,
            // A game whose side cannot be told shows from White's, as it opens.
            None => bounded_lookup(
                self.cancellation,
                left.saturating_sub(started.elapsed()),
                ANSWER_GAMES,
                source_id,
                |token| {
                    let database = database.clone();
                    async move { access.game_orientation(database, id, &token).await }
                },
            )
            .await?
            .ok()
            .flatten()
            .unwrap_or(BoardOrientation::White),
        };
        Ok(Some(AnswerGame {
            game: PersonalAnswerGame {
                game: link,
                orientation,
            },
            line,
        }))
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A read game with the main line `uci` from `start`.
    pub(crate) fn answer_game(content_id: &str, start: &str, uci: &[&str]) -> AnswerGame {
        let uci: Vec<String> = uci.iter().map(|text| (*text).to_owned()).collect();
        AnswerGame {
            game: PersonalAnswerGame {
                game: PersonalGameLink {
                    source_id: "database:mine.db3".into(),
                    content_id: content_id.into(),
                    row_number_hint: 7,
                    players: "Me – Elena".into(),
                    date_key: Some("20261120".into()),
                    analysis_key: None,
                },
                orientation: BoardOrientation::Black,
            },
            line: GameLine::new(start, &uci).unwrap(),
        }
    }

    #[test]
    fn a_mark_is_parted_into_its_game_and_the_numbered_rest() {
        for (written, game, rest) in [
            ("19...hxg5", None, "19...hxg5"),
            ("0123456789ab:19...hxg5", Some("0123456789ab"), "19...hxg5"),
            ("d98bbfc:57216:24.Qe2", Some("d98bbfc:57216"), "24.Qe2"),
            (
                " 0123456789ab : 25... Qxd4 | Bxf4",
                Some(" 0123456789ab "),
                " 25... Qxd4 | Bxf4",
            ),
            // An identifier of digits alone is no move number.
            ("123456789012:1.e4", Some("123456789012"), "1.e4"),
            ("nothex:1.e4", Some("nothex"), "1.e4"),
            ("19...e:d5", None, "19...e:d5"),
            ("Nf3", None, "Nf3"),
        ] {
            assert_eq!(split_game(written), (game, rest), "{written}");
        }
    }

    #[test]
    fn the_named_games_are_distinct_and_only_those_of_moves_and_lines() {
        assert_eq!(
            named_games(
                "See [[move:0123456789ab:1.e4]], [[at:0123456789AB:1... c5]], \
                 [[at:d98bbfc:12:2. Nf3]], [[move:1.e4]], [[game:aaaaaaaaaaaa]], \
                 [[move:nothex:1.e4]] and [[Nf3]]."
            ),
            ["0123456789ab", "d98bbfc:12"]
        );
    }
}
