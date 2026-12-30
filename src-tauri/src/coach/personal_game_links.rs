//! Game links in a personal Coach answer (step 9).
//!
//! The model marks a game it points the player to as `[[game:<id>]]`, with the identifier it was
//! given, or `[[game:<alias>:<id>]]` for a look-up game this turn read or listed. After the answer
//! is final, review marks are resolved against the player's own review cache by `read_game`'s rule,
//! and alias marks against the turn's in-memory record; a resolved mark becomes a
//! [`PersonalSegment::Game`] whose label the renderer builds from the stored names and date, never
//! from the model's text. Every other `game:` bracket is dropped from what is shown. The answer's
//! text keeps every mark as written.

use std::collections::HashMap;
use std::hash::Hash;
use std::sync::{Arc, Mutex};

use serde::Serialize;
use specta::Type;
use tokio_util::sync::CancellationToken;

use super::{
    answer::{Segment, GAME_MARK_PREFIX},
    answer_games::{AnswerGames, PersonalAnswerGame},
    brackets::{self, Bracket},
    puzzle_records::PersonalPuzzleLink,
    repertoire_links::PersonalRepertoireLink,
    review_cache::{normalized_game_id, ReviewCache, ReviewCacheError, MAX_GAME_LINK_IDS},
    studio_help::PersonalStudioLink,
};

/// The most game links one answer shows, and the most distinct identifiers looked up (D3).
pub(crate) const MAX_ANSWER_GAME_LINKS: usize = MAX_GAME_LINK_IDS;

/// Games this turn read or listed, keyed by `<alias>:<id>`.
pub(crate) type ResolvedTurnGames = Arc<Mutex<HashMap<String, PersonalGameLink>>>;

pub(crate) fn new_resolved_turn_games() -> ResolvedTurnGames {
    Arc::new(Mutex::new(HashMap::new()))
}

pub(crate) fn record_resolved_game(
    record: &ResolvedTurnGames,
    key: String,
    game: PersonalGameLink,
) {
    match record.lock() {
        Ok(mut map) => {
            map.insert(key, game);
        }
        Err(poisoned) => {
            poisoned.into_inner().insert(key, game);
        }
    }
}

pub(crate) fn snapshot_resolved_games(
    record: &ResolvedTurnGames,
) -> HashMap<String, PersonalGameLink> {
    match record.lock() {
        Ok(map) => map.clone(),
        Err(poisoned) => poisoned.into_inner().clone(),
    }
}

/// A game an answer links to (step 9): a reviewed game of the player's own source, or a game this
/// turn listed or read in a look-up database. Nothing is formatted here: the renderer labels it
/// from `players` and `date_key`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PersonalGameLink {
    pub source_id: String,
    /// The game's full content identifier.
    pub content_id: String,
    pub row_number_hint: u32,
    /// The names as the review cache stores them; empty when none are stored.
    pub players: String,
    /// `YYYYMMDD` as stored, `00` for an unknown month or day; null when the game has no date.
    pub date_key: Option<String>,
    /// The game's analysis key (start position and main line), which editing its comments does not
    /// change, unlike `content_id`; null when its moves could not be read.
    pub analysis_key: Option<String>,
}

/// One part of a completed personal Coach answer, in order: prose, a checked line (only in a turn
/// with a board part, unless it starts in a game it names), a link to one of the player's games
/// (D8), recorded puzzles, repertoire places or places of Studio, or a checked move of the board's game or of a game it names.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub(crate) enum PersonalSegment {
    Text {
        text: String,
    },
    /// A line that is legal from where it starts, in the library's SAN with its engine moves.
    #[serde(rename_all = "camelCase")]
    Line {
        san: Vec<String>,
        uci: Vec<String>,
        /// The position the line starts from when it is another one of the board's game or one of
        /// `game`; null for the position the question was asked about.
        start_fen: Option<String>,
        /// The game the line starts in when it is not the board's.
        #[specta(optional)]
        game: Option<PersonalAnswerGame>,
        /// The main-line position the line's mark names, where its game opens: `start_fen`, or
        /// before the moves that lead there; null with a null `start_fen`.
        #[specta(optional)]
        at_fen: Option<String>,
    },
    Game {
        game: PersonalGameLink,
    },
    /// A recorded ChessRiddle puzzle (`puzzle_records.rs`).
    Puzzle {
        puzzle: PersonalPuzzleLink,
    },
    /// A file, chapter or position of the player's repertoire (`repertoire_links.rs`).
    Repertoire {
        link: PersonalRepertoireLink,
    },
    /// A page, a setting or the feedback form of Studio (`studio_help.rs`).
    Studio {
        link: PersonalStudioLink,
    },
    /// A move of a game that its main line confirms (`personal_game_moves.rs`).
    #[serde(rename_all = "camelCase")]
    GameMove {
        /// The absolute half-move count after the move, as a tree node's `halfMoves`.
        half_moves: u32,
        /// The move in the library's SAN.
        san: String,
        /// The position before the move; null only in an answer stored before it was kept.
        start_fen: Option<String>,
        /// The position after the move.
        fen: String,
        /// The game the move is from when it is not the board's.
        #[specta(optional)]
        game: Option<PersonalAnswerGame>,
    },
}

impl PersonalSegment {
    /// The checked `segment` as the renderer gets it; `games` holds the games its lines name.
    pub(crate) fn of(segment: Segment, games: &AnswerGames<'_>) -> Self {
        match segment {
            Segment::Text { text } => Self::Text { text },
            Segment::Line { san, uci, start } => {
                let game = start
                    .as_ref()
                    .and_then(|start| games.find(start.game.as_deref()?))
                    .map(|found| found.game.clone());
                let at_fen = start.as_ref().map(|start| start.at_fen.clone());
                Self::Line {
                    san,
                    uci,
                    start_fen: start.map(|start| start.fen),
                    game,
                    at_fen,
                }
            }
        }
    }
}

/// The identifier a game mark names, as `read_game` takes it, or `<alias>:<id>` for a look-up game,
/// or `None` when the bracket is no game mark or its identifier is not valid.
fn marked_id(written: &str) -> Option<String> {
    game_key(written.strip_prefix(GAME_MARK_PREFIX)?)
}

/// The key of a game as a mark names it: a reviewed game's identifier, or `<alias>:<id>`.
pub(crate) fn game_key(rest: &str) -> Option<String> {
    if let Some(id) = normalized_game_id(rest) {
        return Some(id);
    }
    alias_game_key(rest)
}

fn alias_game_key(rest: &str) -> Option<String> {
    let (alias, id) = rest.split_once(':')?;
    let alias = alias.trim();
    let id = id.trim();
    if alias.is_empty()
        || id.is_empty()
        || alias.chars().any(char::is_control)
        || id.parse::<i32>().ok().filter(|row| *row >= 1).is_none()
    {
        return None;
    }
    Some(format!("{alias}:{id}"))
}

/// The first `most` distinct targets the prose marks, in order, as `target` reads a bracket's inside.
/// Game and puzzle marks are collected here.
pub(crate) fn marked_targets<T: PartialEq>(
    segments: &[PersonalSegment],
    most: usize,
    target: impl Fn(&str) -> Option<T>,
) -> Vec<T> {
    let mut ids: Vec<T> = Vec::new();
    for segment in segments {
        let PersonalSegment::Text { text } = segment else {
            continue;
        };
        brackets::split_segments(
            text,
            |_| (),
            |written| {
                if let Some(id) = target(written) {
                    if ids.len() < most && !ids.contains(&id) {
                        ids.push(id);
                    }
                }
                Bracket::Dropped
            },
        );
    }
    ids
}

/// `segments` with the brackets in their prose rewritten by `resolve` (`brackets::split_segments`),
/// the pass a personal answer's segments go through after its lines are checked: for game, puzzle,
/// repertoire and Studio marks ([`with_links`]), for moves of the board's game
/// ([`super::personal_game_moves`]), and last for the brackets nothing resolved, which become their
/// words (`personal.rs`). Lines and links pass through.
pub(crate) fn rewrite_marks(
    segments: Vec<PersonalSegment>,
    mut resolve: impl FnMut(&str) -> Bracket<PersonalSegment>,
) -> Vec<PersonalSegment> {
    let mut rewritten = Vec::with_capacity(segments.len());
    for segment in segments {
        let PersonalSegment::Text { text } = segment else {
            rewritten.push(segment);
            continue;
        };
        rewritten.extend(brackets::split_segments(
            &text,
            |text| PersonalSegment::Text { text },
            &mut resolve,
        ));
    }
    rewritten
}

/// `segments` with every mark of `prefix` in their prose replaced: one whose `target` is in
/// `targets` becomes `segment` of it while the answer holds fewer than `most` of them; every other
/// bracket of `prefix` is dropped. Any other bracket stays as written.
pub(crate) fn with_links<K: Eq + Hash, T>(
    segments: Vec<PersonalSegment>,
    prefix: &str,
    most: usize,
    target: impl Fn(&str) -> Option<K>,
    targets: &HashMap<K, T>,
    segment: impl Fn(&T) -> PersonalSegment,
) -> Vec<PersonalSegment> {
    let mut links = 0;
    rewrite_marks(segments, |written| {
        if !written.starts_with(prefix) {
            return Bracket::AsWritten;
        }
        match target(written).and_then(|key| targets.get(&key)) {
            Some(found) if links < most => {
                links += 1;
                Bracket::Segment(segment(found))
            }
            _ => Bracket::Dropped,
        }
    })
}

/// [`with_links`] for game marks.
fn with_game_links(
    segments: Vec<PersonalSegment>,
    targets: &HashMap<String, PersonalGameLink>,
) -> Vec<PersonalSegment> {
    with_links(
        segments,
        GAME_MARK_PREFIX,
        MAX_ANSWER_GAME_LINKS,
        marked_id,
        targets,
        |game| PersonalSegment::Game { game: game.clone() },
    )
}

/// The turn was cancelled while its game marks were resolved.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct LinkingCancelled;

/// Resolves the game marks of a final answer's `segments` against the turn's look-up record and
/// the player's review cache, in one read (step 9). A cache that cannot be read drops every review
/// mark of the answer and is logged once; alias marks still resolve from the turn record. Only a
/// cancellation, of the read or of the turn, ends the turn.
pub(crate) async fn link_games(
    segments: Vec<PersonalSegment>,
    cache: &Arc<ReviewCache>,
    rules_version: u32,
    turn_id: &str,
    cancellation: &CancellationToken,
    turn_games: &HashMap<String, PersonalGameLink>,
) -> Result<Vec<PersonalSegment>, LinkingCancelled> {
    let ids = marked_targets(&segments, MAX_ANSWER_GAME_LINKS, marked_id);
    let mut targets = HashMap::new();
    let mut review_ids = Vec::new();
    for id in ids {
        if let Some(game) = turn_games.get(&id) {
            targets.insert(id, game.clone());
        } else if normalized_game_id(&id).is_some() {
            review_ids.push(id);
        }
    }
    if !review_ids.is_empty() {
        if cancellation.is_cancelled() {
            return Err(LinkingCancelled);
        }
        match cache
            .resolve_game_links(review_ids.clone(), rules_version)
            .await
        {
            Ok(found) => {
                for (id, game) in review_ids.into_iter().zip(found) {
                    if let Some(game) = game {
                        targets.insert(id, game);
                    }
                }
            }
            Err(ReviewCacheError::Cancelled) => return Err(LinkingCancelled),
            Err(
                err @ (ReviewCacheError::Unavailable
                | ReviewCacheError::Storage
                | ReviewCacheError::InvalidInput
                | ReviewCacheError::TooLarge),
            ) => {
                log::warn!("personal_coach: game links not resolved (turn_id={turn_id}): {err:?}");
            }
        }
        if cancellation.is_cancelled() {
            return Err(LinkingCancelled);
        }
    }
    Ok(with_game_links(segments, &targets))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn link(source: &str, content: &str) -> PersonalGameLink {
        PersonalGameLink {
            source_id: source.into(),
            content_id: content.into(),
            row_number_hint: 1,
            players: "Me – Elena".into(),
            date_key: Some("20261120".into()),
            analysis_key: None,
        }
    }

    fn text(value: &str) -> PersonalSegment {
        PersonalSegment::Text { text: value.into() }
    }

    fn id(n: usize) -> String {
        format!("{n:012x}")
    }

    #[test]
    fn a_resolved_mark_becomes_a_link_and_every_other_game_bracket_is_dropped() {
        let targets = HashMap::from([(id(1), link("src", &"1".repeat(64)))]);
        let segments = with_game_links(
            vec![text(&format!(
                "Lost to Elena [[game:{}]], beat Ali [[game:{}]], see [[game:nothex]] and [[Nf3]].",
                id(1),
                id(2)
            ))],
            &targets,
        );
        assert_eq!(
            segments,
            [
                text("Lost to Elena "),
                PersonalSegment::Game {
                    game: link("src", &"1".repeat(64))
                },
                text(", beat Ali , see  and [[Nf3]]."),
            ]
        );
    }

    #[test]
    fn a_mark_is_read_as_read_game_reads_its_identifier() {
        assert_eq!(marked_id("game:0123456789AB"), Some("0123456789ab".into()));
        assert_eq!(
            marked_id("game: 0123456789ab "),
            Some("0123456789ab".into())
        );
        assert_eq!(marked_id("game:0123456789a"), None);
        assert_eq!(marked_id("game:0123456789abc"), None);
        assert_eq!(marked_id("0123456789ab"), None);
        assert_eq!(marked_id("Game:0123456789ab"), None);
        assert_eq!(
            marked_id("game:d98bbfc:57216"),
            Some("d98bbfc:57216".into())
        );
        assert_eq!(marked_id("game:d98bbfc:0"), None);
        assert_eq!(marked_id("game:d98bbfc:-1"), None);
    }

    #[test]
    fn marks_inside_emphasis_leave_the_emphasis_in_one_text_segment() {
        let segments = with_game_links(
            vec![text(&format!("**The loss [[game:{}]]** hurt.", id(9)))],
            &HashMap::new(),
        );
        assert_eq!(segments, [text("**The loss ** hurt.")]);
    }

    #[test]
    fn lines_pass_through_and_marks_split_only_the_prose() {
        let targets = HashMap::from([(id(1), link("src", "c"))]);
        let line = PersonalSegment::Line {
            san: vec!["Nf3".into()],
            uci: vec!["g1f3".into()],
            start_fen: None,
            game: None,
            at_fen: None,
        };
        let segments = with_game_links(
            vec![
                text(&format!("As in [[game:{}]], play ", id(1))),
                line.clone(),
                text("."),
            ],
            &targets,
        );
        assert_eq!(
            segments,
            [
                text("As in "),
                PersonalSegment::Game {
                    game: link("src", "c")
                },
                text(", play "),
                line,
                text("."),
            ]
        );
    }

    #[test]
    fn at_most_sixty_distinct_ids_are_looked_up_and_sixty_links_shown() {
        // Area 1: an answer about three batches of 20 game notes links every game.
        assert_eq!(MAX_ANSWER_GAME_LINKS, 60);
        let marks: String = (0..MAX_ANSWER_GAME_LINKS + 3)
            .map(|n| format!("[[game:{}]] [[game:{}]] ", id(n), id(n)))
            .collect();
        let ids = marked_targets(&[text(&marks)], MAX_ANSWER_GAME_LINKS, marked_id);
        assert_eq!(ids, (0..MAX_ANSWER_GAME_LINKS).map(id).collect::<Vec<_>>());

        // Every id resolved: each repeated mark is a link too, so the twelfth link is reached
        // halfway through and everything after it is dropped.
        let targets: HashMap<_, _> = (0..MAX_ANSWER_GAME_LINKS + 3)
            .map(|n| (id(n), link("src", &id(n))))
            .collect();
        let segments = with_game_links(vec![text(&marks)], &targets);
        let games = segments
            .iter()
            .filter(|segment| matches!(segment, PersonalSegment::Game { .. }))
            .count();
        assert_eq!(games, MAX_ANSWER_GAME_LINKS);
        assert!(segments.iter().all(
            |segment| !matches!(segment, PersonalSegment::Text { text } if text.contains("[["))
        ));
    }

    #[test]
    fn invalid_ids_are_not_looked_up() {
        assert!(marked_targets(
            &[text("[[game:xyz]] [[game:]] [[Nf3]] [[game:0123]]")],
            MAX_ANSWER_GAME_LINKS,
            marked_id
        )
        .is_empty());
    }

    #[test]
    fn an_alias_mark_of_a_turn_game_becomes_a_link() {
        let targets = HashMap::from([(
            "d98bbfc:57216".to_owned(),
            link("database:capablanca.db3", &"a".repeat(64)),
        )]);
        let segments = with_game_links(
            vec![text(
                "See Capablanca–Treybal [[game:d98bbfc:57216]] and [[game:missing:1]].",
            )],
            &targets,
        );
        assert_eq!(
            segments,
            [
                text("See Capablanca–Treybal "),
                PersonalSegment::Game {
                    game: link("database:capablanca.db3", &"a".repeat(64))
                },
                text(" and ."),
            ]
        );
    }

    #[tokio::test]
    async fn alias_marks_resolve_when_the_review_cache_has_no_game() {
        use crate::infra::path_authority::AppDataDir;
        let dir = tempfile::tempdir().unwrap();
        let cache = ReviewCache::for_test_default(AppDataDir::for_test(dir.path()));
        let turn_games = HashMap::from([(
            "d98bbfc:57216".to_owned(),
            link("database:capablanca.db3", &"a".repeat(64)),
        )]);
        let segments = link_games(
            vec![text(&format!(
                "Library [[game:d98bbfc:57216]] and review [[game:{}]].",
                id(1)
            ))],
            &cache,
            1,
            "turn-alias",
            &CancellationToken::new(),
            &turn_games,
        )
        .await
        .unwrap();
        assert_eq!(
            segments,
            [
                text("Library "),
                PersonalSegment::Game {
                    game: link("database:capablanca.db3", &"a".repeat(64))
                },
                text(" and review ."),
            ]
        );
    }

    #[test]
    fn a_completed_segment_list_has_its_wire_form() {
        let value = serde_json::to_value([
            text("Lost "),
            PersonalSegment::Game {
                game: PersonalGameLink {
                    source_id: "src".into(),
                    content_id: "c".repeat(64),
                    row_number_hint: 7,
                    players: String::new(),
                    date_key: None,
                    analysis_key: None,
                },
            },
            PersonalSegment::Line {
                san: vec!["Nf3".into()],
                uci: vec!["g1f3".into()],
                start_fen: None,
                game: None,
                at_fen: None,
            },
            PersonalSegment::GameMove {
                half_moves: 1,
                san: "e4".into(),
                start_fen: None,
                fen: "after".into(),
                game: Some(PersonalAnswerGame {
                    game: link("src", "d"),
                    orientation: crate::db::BoardOrientation::Black,
                }),
            },
        ])
        .unwrap();
        assert_eq!(
            value,
            serde_json::json!([
                { "type": "text", "text": "Lost " },
                { "type": "game", "game": {
                    "sourceId": "src",
                    "contentId": "c".repeat(64),
                    "rowNumberHint": 7,
                    "players": "",
                    "dateKey": null,
                    "analysisKey": null,
                } },
                { "type": "line", "san": ["Nf3"], "uci": ["g1f3"], "startFen": null,
                  "game": null, "atFen": null },
                { "type": "gameMove", "halfMoves": 1, "san": "e4", "startFen": null, "fen": "after",
                  "game": {
                    "orientation": "black",
                    "game": {
                        "sourceId": "src",
                        "contentId": "d",
                        "rowNumberHint": 1,
                        "players": "Me – Elena",
                        "dateKey": "20261120",
                        "analysisKey": null,
                    },
                } },
            ])
        );
    }

    #[tokio::test]
    async fn the_cache_refuses_more_ids_than_its_bound_or_an_invalid_one_and_answers_a_miss() {
        use crate::infra::path_authority::AppDataDir;
        let dir = tempfile::tempdir().unwrap();
        let cache = ReviewCache::for_test_default(AppDataDir::for_test(dir.path()));
        let too_many: Vec<String> = (0..=MAX_GAME_LINK_IDS).map(id).collect();
        assert_eq!(
            cache.resolve_game_links(too_many, 1).await,
            Err(ReviewCacheError::InvalidInput)
        );
        assert_eq!(
            cache.resolve_game_links(vec!["nothex".into()], 1).await,
            Err(ReviewCacheError::InvalidInput)
        );
        assert_eq!(
            cache.resolve_game_links(Vec::new(), 1).await,
            Ok(Vec::new())
        );
        assert_eq!(
            cache.resolve_game_links(vec![id(1)], 1).await,
            Ok(vec![None])
        );
    }
}
