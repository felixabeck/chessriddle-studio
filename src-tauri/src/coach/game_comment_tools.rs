//! The Coach writes its comments and variations into the player's stored games (Coach write
//! access, area 2).
//!
//! `write_game_comments` writes up to [`MAX_GAMES_PER_CALL`] games in one call. Each names its
//! game like a game note (area 1): `board` (the stored game behind a clean board tab), a Library
//! game `<alias>:<id>`, or a reviewed game's identifier, whose stored game must still be the one
//! reviewed. The operations are the Coach's own comments and variations at main-line moves
//! ([`super::game_comment_edit`]); the write, its change record and its undo are
//! [`super::game_comments`]. Offered only while the player lets the Coach write game comments.

use std::sync::Arc;

use serde::Deserialize;
use serde_json::{json, Value};
use shakmaty::Color;
use specta::Type;
use tokio_util::sync::CancellationToken;

use super::{
    backend::{ToolCall, ToolSpec},
    error::CoachError,
    game_comment_edit::{
        mainline_uci, CoachMark, CommentOperation, MoveRef, MAX_COMMENT_OPERATIONS,
        MAX_VARIATION_OPERATIONS, MAX_VARIATION_PLIES,
    },
    game_comments::{
        source_key_of, write_game_comments, BusyGameInput, CoachGameStore, CommentWrite,
        CommentWriteFailure, CommentWriteOutcome,
    },
    game_note_game::NoteGame,
    game_note_tools::{
        resolve_stored_game_name, BoardNoteGameInput, ReviewSourceInput, StoredGameName,
        NOT_WHERE_REVIEWED,
    },
    notebook::NotebookStore,
    personal::{PersonalActivity, PersonalActivitySource},
    personal_databases::{bounded_lookup, LookupDatabases, LookupList, LOOKUP_DEADLINE},
    personal_tools::{bound_tool_result, error_result},
    review_cache::ReviewCache,
};
use crate::{
    db::{
        coach_game_write::{CoachGameRef, ReadOutcome},
        DbGameLookup,
    },
    infra::path_authority::{DatabaseHandle, FileWorkspaceHandle},
};

pub(crate) const WRITE_GAME_COMMENTS: &str = "write_game_comments";
/// The games one `write_game_comments` call writes at most.
pub(crate) const MAX_GAMES_PER_CALL: usize = 5;

/// The stored game behind the board, sent only while the board's tab has no unsaved changes.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum BoardStoredGameInput {
    #[serde(rename_all = "camelCase")]
    Database {
        database: DatabaseHandle,
        game_id: i32,
    },
    #[serde(rename_all = "camelCase")]
    File {
        file: FileWorkspaceHandle,
        game_number: i32,
    },
}

/// The tool specifications: `write_game_comments` only while the player lets the Coach write
/// game comments.
pub(crate) fn tool_specs(writes_game_comments: bool) -> Vec<ToolSpec> {
    if writes_game_comments {
        vec![write_spec()]
    } else {
        Vec::new()
    }
}

fn move_properties() -> Value {
    json!({
        "move_number": { "type": "integer", "minimum": 1 },
        "side": { "type": "string", "enum": ["white", "black"] },
        "move": { "type": "string", "description": "The main-line move in SAN, as the game has it." }
    })
}

fn write_spec() -> ToolSpec {
    let mut comment = move_properties();
    comment["text"] = json!({
        "type": "string",
        "description": "Your comment (at most 2 KiB); empty removes your comment at this move."
    });
    let mut variation = move_properties();
    variation["line"] = json!({
        "type": "array",
        "minItems": 1,
        "maxItems": MAX_VARIATION_PLIES,
        "items": { "type": "string" },
        "description": "The variation in SAN, starting with the alternative to the move played."
    });
    variation["comments"] = json!({
        "type": "array",
        "items": {
            "type": "object",
            "properties": {
                "index": { "type": "integer", "minimum": 0, "description": "Index into line." },
                "text": { "type": "string" }
            },
            "required": ["index", "text"],
            "additionalProperties": false
        }
    });
    variation["remove"] = json!({
        "type": "boolean",
        "description": "Remove your variation at this move that starts with line[0]."
    });
    ToolSpec {
        name: WRITE_GAME_COMMENTS,
        description: "Write your own comments and variations into the player's stored games, 1 to \
                      5 games per call. Each names its game: 'board' for the stored game on the \
                      board, a Library game as '<database alias>:<id>', or a reviewed game's \
                      identifier. A comment or variation goes at a main-line move given by move \
                      number, side and the move itself. Your comments and variations are marked \
                      as yours; the player's annotations are never changed. Writing a comment \
                      where you commented before replaces yours; a variation starting with the \
                      same move as one of yours replaces it. The result says per game what was \
                      written, with a change id for undo_changes.",
        parameters: json!({
            "type": "object",
            "properties": {
                "games": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": MAX_GAMES_PER_CALL,
                    "items": {
                        "type": "object",
                        "properties": {
                            "game": {
                                "type": "string",
                                "description": "'board', '<alias>:<id>' or a reviewed game's identifier."
                            },
                            "comments": {
                                "type": "array",
                                "maxItems": MAX_COMMENT_OPERATIONS,
                                "items": {
                                    "type": "object",
                                    "properties": comment,
                                    "required": ["move_number", "side", "move", "text"],
                                    "additionalProperties": false
                                }
                            },
                            "variations": {
                                "type": "array",
                                "maxItems": MAX_VARIATION_OPERATIONS,
                                "items": {
                                    "type": "object",
                                    "properties": variation,
                                    "required": ["move_number", "side", "move", "line"],
                                    "additionalProperties": false
                                }
                            }
                        },
                        "required": ["game"],
                        "additionalProperties": false
                    }
                }
            },
            "required": ["games"],
            "additionalProperties": false
        }),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WriteArgs {
    games: Vec<GameArg>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GameArg {
    game: String,
    #[serde(default)]
    comments: Vec<CommentArg>,
    #[serde(default)]
    variations: Vec<VariationArg>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CommentArg {
    move_number: u32,
    side: String,
    #[serde(rename = "move")]
    played: String,
    text: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct VariationArg {
    move_number: u32,
    side: String,
    #[serde(rename = "move")]
    played: String,
    line: Vec<String>,
    #[serde(default)]
    comments: Vec<LineCommentArg>,
    #[serde(default)]
    remove: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LineCommentArg {
    index: usize,
    text: String,
}

fn color_of(side: &str) -> Option<Color> {
    match side.trim() {
        "white" => Some(Color::White),
        "black" => Some(Color::Black),
        _ => None,
    }
}

fn operations_of(game: &GameArg) -> Result<Vec<CommentOperation>, String> {
    let at = |number: u32, side: &str, played: &str| {
        color_of(side)
            .map(|side| MoveRef {
                move_number: number,
                side,
                san: played.trim().to_owned(),
            })
            .ok_or_else(|| "side is 'white' or 'black'.".to_owned())
    };
    let mut operations = Vec::with_capacity(game.comments.len() + game.variations.len());
    for comment in &game.comments {
        let at = at(comment.move_number, &comment.side, &comment.played)?;
        operations.push(if comment.text.trim().is_empty() {
            CommentOperation::RemoveComment { at }
        } else {
            CommentOperation::SetComment {
                at,
                text: comment.text.clone(),
            }
        });
    }
    for variation in &game.variations {
        let at = at(variation.move_number, &variation.side, &variation.played)?;
        let first = variation
            .line
            .first()
            .ok_or_else(|| "A variation needs at least one move.".to_owned())?;
        operations.push(if variation.remove {
            CommentOperation::RemoveVariation {
                at,
                first: first.clone(),
            }
        } else {
            CommentOperation::SetVariation {
                at,
                moves: variation.line.clone(),
                comments: variation
                    .comments
                    .iter()
                    .map(|comment| (comment.index, comment.text.clone()))
                    .collect(),
            }
        });
    }
    if operations.is_empty() {
        return Err("Give at least one comment or variation.".to_owned());
    }
    Ok(operations)
}

fn marks_json(marks: &[CoachMark]) -> Value {
    Value::Array(
        marks
            .iter()
            .map(|mark| match mark {
                CoachMark::Comment { label, text } => json!({ "at": label, "comment": text }),
                CoachMark::Variation { label, line } => json!({ "at": label, "variation": line }),
            })
            .collect(),
    )
}

/// The game a write names, resolved to its store and the title of its change.
struct NamedGame {
    game: CoachGameRef,
    plain_source_key: Option<String>,
    title: String,
    /// A reviewed game's analysis key, which the stored game must still have.
    analysis_key: Option<String>,
    link: Option<String>,
}

pub(crate) struct CommentWriteTools<'a> {
    notebook: Arc<NotebookStore>,
    store: Option<Arc<dyn CoachGameStore>>,
    review_cache: Arc<ReviewCache>,
    rules_version: u32,
    turn_id: String,
    writes_game_comments: bool,
    list: &'a LookupList,
    sources: &'a [ReviewSourceInput],
    access: Option<Arc<dyn LookupDatabases>>,
    board: Option<(&'a BoardStoredGameInput, Option<&'a BoardNoteGameInput>)>,
    busy: &'a [BusyGameInput],
    cancellation: CancellationToken,
}

impl<'a> CommentWriteTools<'a> {
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn new(
        notebook: Arc<NotebookStore>,
        store: Option<Arc<dyn CoachGameStore>>,
        review_cache: Arc<ReviewCache>,
        rules_version: u32,
        turn_id: String,
        writes_game_comments: bool,
        list: &'a LookupList,
        sources: &'a [ReviewSourceInput],
        access: Option<Arc<dyn LookupDatabases>>,
        board: Option<(&'a BoardStoredGameInput, Option<&'a BoardNoteGameInput>)>,
        busy: &'a [BusyGameInput],
        cancellation: CancellationToken,
    ) -> Self {
        Self {
            notebook,
            store,
            review_cache,
            rules_version,
            turn_id,
            writes_game_comments,
            list,
            sources,
            access,
            board,
            busy,
            cancellation,
        }
    }

    /// Runs `call` when it is this tool; `None` otherwise.
    pub(crate) async fn execute(
        &self,
        call: &ToolCall,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Option<Result<String, CoachError>> {
        if call.name != WRITE_GAME_COMMENTS {
            return None;
        }
        if !self.writes_game_comments {
            return Some(Ok(error_result(
                "The player has switched off writing game comments for the Coach.",
            )));
        }
        Some(self.write(&call.arguments, on_activity).await)
    }

    async fn write(
        &self,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let Ok(args) = serde_json::from_str::<WriteArgs>(arguments) else {
            return Ok(error_result(
                "Invalid arguments: expected { games: [{ game, comments?: [{ move_number, side, \
                 move, text }], variations?: [{ move_number, side, move, line, comments?, \
                 remove? }] }] }.",
            ));
        };
        if args.games.is_empty() || args.games.len() > MAX_GAMES_PER_CALL {
            return Ok(error_result(&format!(
                "Give 1 to {MAX_GAMES_PER_CALL} games per call."
            )));
        }
        let Some(store) = self.store.clone() else {
            return Ok(error_result(
                "The player's games cannot be written in this turn.",
            ));
        };
        on_activity(PersonalActivity::with_text(
            PersonalActivitySource::GameComment,
            None,
        ));
        let total = args.games.len();
        let mut items = Vec::with_capacity(total);
        for (index, game) in args.games.iter().enumerate() {
            if self.cancellation.is_cancelled() {
                return Err(CoachError::Cancelled);
            }
            let name = game.game.trim().to_owned();
            let refused =
                |reason: String| json!({ "game": name, "outcome": "refused", "reason": reason });
            let operations = match operations_of(game) {
                Ok(operations) => operations,
                Err(reason) => {
                    items.push(refused(reason));
                    continue;
                }
            };
            let named = match self.resolve(&name).await? {
                Ok(named) => named,
                Err(reason) => {
                    items.push(refused(reason));
                    continue;
                }
            };
            if let Some(key) = &named.analysis_key {
                match self.stored_key(&*store, &named.game).await? {
                    Ok(stored) if &stored == key => {}
                    Ok(_) => {
                        items.push(refused(NOT_WHERE_REVIEWED.to_owned()));
                        continue;
                    }
                    Err(reason) => {
                        items.push(refused(reason));
                        continue;
                    }
                }
            }
            let outcome = write_game_comments(
                &*store,
                &self.notebook,
                CommentWrite {
                    turn_id: &self.turn_id,
                    game: named.game,
                    plain_source_key: named.plain_source_key.as_deref(),
                    title: named.title,
                    operations: &operations,
                    busy: self.busy,
                },
                &self.cancellation,
            )
            .await;
            let mut item = match outcome {
                Ok(CommentWriteOutcome::Written { change_id, marks }) => json!({
                    "game": name, "outcome": "written", "change_id": change_id,
                    "coach_marks": marks_json(&marks),
                }),
                Ok(CommentWriteOutcome::Unchanged { marks }) => json!({
                    "game": name, "outcome": "unchanged", "coach_marks": marks_json(&marks),
                }),
                Ok(CommentWriteOutcome::Unconfirmed { change_id }) => json!({
                    "game": name, "outcome": "unconfirmed", "change_id": change_id,
                    "reason": "The game may have been written, but Studio could not confirm it. \
                               Do not write it again; read it or undo this change.",
                }),
                Ok(CommentWriteOutcome::Refused(reason)) => refused(reason),
                Err(CommentWriteFailure::Cancelled) => return Err(CoachError::Cancelled),
                Err(CommentWriteFailure::Notebook(err)) => {
                    log::warn!(
                        "personal_coach: write_game_comments stopped (turn_id={}): the notebook store failed: {err:?}",
                        self.turn_id
                    );
                    items.push(json!({ "game": name, "outcome": "notAttempted",
                        "reason": "The change log could not be written; nothing more was written." }));
                    for _ in index + 1..total {
                        items.push(json!({ "outcome": "notAttempted" }));
                    }
                    break;
                }
            };
            if let Some(link) = &named.link {
                item["link"] = json!(link);
            }
            items.push(item);
        }
        Ok(bound_tool_result(
            "write_game_comments_result",
            &serde_json::to_string_pretty(&json!({ "games": items })).unwrap_or_default(),
        ))
    }

    /// The analysis key of the stored game's main line, as a reviewed game's key is computed.
    /// The inner `Err` is the refusal when the game cannot be read for a write.
    async fn stored_key(
        &self,
        store: &dyn CoachGameStore,
        game: &CoachGameRef,
    ) -> Result<Result<String, String>, CoachError> {
        match store.read(game.clone(), &self.cancellation).await {
            Ok(ReadOutcome::Found(found)) => Ok(mainline_uci(&found.moves, &found.start)
                .ok()
                .and_then(|uci| NoteGame::from_line(found.start_fen().unwrap_or(""), &uci).ok())
                .map(|note_game| note_game.analysis_key())
                .ok_or_else(|| NOT_WHERE_REVIEWED.to_owned())),
            Ok(ReadOutcome::Missing) => Ok(Err(NOT_WHERE_REVIEWED.to_owned())),
            Ok(ReadOutcome::Refused(refusal)) => Ok(Err(refusal.text().to_owned())),
            Err(crate::error::Error::Cancellation) => Err(CoachError::Cancelled),
            Err(err) => {
                log::warn!(
                    "personal_coach: write_game_comments could not read a reviewed game (turn_id={}): {}",
                    self.turn_id,
                    err.diagnostic()
                );
                Ok(Err("The game's database could not be read.".to_owned()))
            }
        }
    }

    async fn resolve(&self, name: &str) -> Result<Result<NamedGame, String>, CoachError> {
        if name == "board" {
            let Some((stored, header)) = self.board else {
                return Ok(Err(
                    "The game on the board has unsaved changes or is not stored in a database; \
                     ask the player to save it."
                        .to_owned(),
                ));
            };
            let title = header.map_or_else(
                || "The board's game".to_owned(),
                |header| {
                    game_title(
                        &header.white,
                        &header.black,
                        &header.event,
                        header.date.as_deref(),
                    )
                },
            );
            return Ok(Ok(match stored {
                BoardStoredGameInput::Database { database, game_id } => NamedGame {
                    plain_source_key: source_key_of(self.sources, database).map(str::to_owned),
                    game: CoachGameRef::Database {
                        database: database.clone(),
                        game_id: *game_id,
                    },
                    title,
                    analysis_key: None,
                    link: None,
                },
                BoardStoredGameInput::File { file, game_number } => NamedGame {
                    plain_source_key: None,
                    game: CoachGameRef::LinkedFile {
                        file: file.clone(),
                        ordinal: *game_number,
                    },
                    title,
                    analysis_key: None,
                    link: None,
                },
            }));
        }
        match resolve_stored_game_name(
            name,
            self.list,
            self.sources,
            &self.review_cache,
            self.rules_version,
            WRITE_GAME_COMMENTS,
            &self.turn_id,
        )
        .await?
        {
            Err(refusal) => Ok(Err(refusal)),
            Ok(StoredGameName::Library {
                database,
                game_id,
                alias,
            }) => {
                let title = self.title_of(database.clone(), game_id, &alias).await?;
                Ok(Ok(NamedGame {
                    plain_source_key: source_key_of(self.sources, &database).map(str::to_owned),
                    game: CoachGameRef::Database { database, game_id },
                    title,
                    analysis_key: None,
                    link: None,
                }))
            }
            Ok(StoredGameName::Reviewed {
                id,
                target,
                source,
                row,
            }) => {
                let title = self
                    .title_of(source.database.clone(), row, &target.source_id)
                    .await?;
                Ok(Ok(NamedGame {
                    plain_source_key: Some(source.source_id.clone()),
                    game: CoachGameRef::Database {
                        database: source.database.clone(),
                        game_id: row,
                    },
                    title,
                    analysis_key: Some(target.analysis_key),
                    link: Some(format!("[[game:{id}]]")),
                }))
            }
        }
    }

    /// The change's title: the game's players, event and date.
    async fn title_of(
        &self,
        database: DatabaseHandle,
        id: i32,
        label: &str,
    ) -> Result<String, CoachError> {
        let Some(access) = self.access.clone() else {
            return Ok(format!("{label}:{id}"));
        };
        let looked_up = bounded_lookup(
            &self.cancellation,
            LOOKUP_DEADLINE,
            WRITE_GAME_COMMENTS,
            label,
            |token| async move { access.read_game(database, id, &token).await },
        )
        .await?;
        Ok(match looked_up {
            Ok(DbGameLookup::Found { game }) => {
                game_title(&game.white, &game.black, &game.event, game.date.as_deref())
            }
            _ => format!("{label}:{id}"),
        })
    }
}

fn game_title(white: &str, black: &str, event: &str, date: Option<&str>) -> String {
    let mut title = format!("{} – {}", white.trim(), black.trim());
    let details: Vec<&str> = [Some(event.trim()), date.map(str::trim)]
        .into_iter()
        .flatten()
        .filter(|part| !part.is_empty() && *part != "?" && !part.starts_with("????"))
        .collect();
    if !details.is_empty() {
        title.push_str(&format!(" ({})", details.join(", ")));
    }
    title
}
