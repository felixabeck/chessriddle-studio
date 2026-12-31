//! The Coach edits the comments, variations and move symbols of the player's stored games (Coach
//! write access, area 2).
//!
//! `write_game_comments` writes up to [`MAX_GAMES_PER_CALL`] games in one call. Each names its
//! game like a game note (area 1): `board` (the stored game behind a clean board tab), a Library
//! game `<alias>:<id>`, a repertoire chapter `<file alias>:<chapter>`, or a reviewed game's
//! identifier, whose stored game must still be the one reviewed. The operations rewrite, add or delete the player's or the Coach's comment, a symbol or
//! a variation at any move (a main-line move, or a move inside a variation named by its line), or
//! the player's comment before the game's or a variation's first move, and never change the moves played
//! ([`super::game_comment_edit`]); the write, its change record and its undo are
//! [`super::game_comments`]. Offered only while the player lets the Coach write into games and
//! repertoires; reading the repertoire files ([`super::repertoire_tools`]) is offered always.

use std::sync::Arc;

use serde::Deserialize;
use serde_json::{json, Value};
use shakmaty::Color;
use specta::Type;
use tokio_util::sync::CancellationToken;

use super::{
    backend::{ToolCall, ToolSpec},
    error::CoachError,
    folder_tools::{self, RENAME_FOLDER},
    game_comment_edit::{
        Author, CommentOperation, MoveAnnotations, MoveRef, MAX_COMMENT_OPERATIONS, MAX_SYMBOLS,
        MAX_VARIATION_OPERATIONS, MAX_VARIATION_PLIES,
    },
    game_comments::{
        source_key_of, write_stored_game, CoachGameStore, ExpectedLine, GameEdit, GameWrite,
        GameWriteFailure, GameWriteOutcome, WriteBlock, OPEN_GAMES_UNKNOWN,
    },
    game_detail_tools::{self, CREATE_GAME, WRITE_GAME_DETAILS},
    game_note_tools::{
        resolve_stored_game_name, BoardNoteGameInput, ReviewSourceInput, StoredGameName,
        NOT_WHERE_REVIEWED,
    },
    job_tools::{self, JobDesk, CONTROL_JOB, JOB_STATUS, START_JOB},
    jobs::JobScope,
    notebook::NotebookStore,
    personal::{PersonalActivity, PersonalActivitySource},
    personal_bridge::PersonalToolBridge,
    personal_databases::{bounded_lookup, LookupDatabases, LookupList, LOOKUP_DEADLINE},
    personal_game_links::ResolvedTurnGames,
    repertoire_files::{chapter_ref, find_chapter, RepertoireFile},
    repertoire_tools::{
        self, CREATE_REPERTOIRE, READ_REPERTOIRE, TRAIN_ONE_MOVE, WRITE_REPERTOIRE,
    },
    review_cache::ReviewCache,
    tool_result::{error_result, tool_arguments, written_items_result},
};
use crate::{
    db::{coach_game_write::CoachGameRef, DbGameLookup},
    infra::path_authority::{DatabaseHandle, FileWorkspaceHandle},
};

pub(crate) const WRITE_GAME_COMMENTS: &str = "write_game_comments";
/// The longest line naming a move inside a variation, in plies.
const MAX_LINE_PLIES: usize = 200;
/// The games one `write_game_comments` call writes at most.
pub(crate) const MAX_GAMES_PER_CALL: usize = 5;

/// The field of a written game that reads back what is stored now at the places it changed.
pub(super) const READ_BACK: &str = "now";

/// What an answer says of a change whose record could not be completed.
pub(super) const NOT_UNDOABLE: &str = "The change is stored, but it cannot be undone.";

/// The refusal of a training pause outside a repertoire.
const PAUSE_NEEDS_CHAPTER: &str = "Training is paused only in a repertoire: name the chapter as \
    '<file alias>:<chapter>'. Nothing was changed.";

/// The refusal of a `board` write whose stored game has other moves than the board.
const NOT_THE_BOARDS_GAME: &str =
    "The stored game no longer has the moves on the board: the database or file changed. Nothing \
     was written; ask the player to open the game again.";

/// The stored game behind the board, sent only while the board's tab has no unsaved changes and
/// still shows the game the question was asked about. `mainline_key` is the analysis key of the
/// tab's main line when the turn began; a write is refused when the stored game has another one.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum BoardStoredGameInput {
    #[serde(rename_all = "camelCase")]
    Database {
        database: DatabaseHandle,
        game_id: i32,
        mainline_key: String,
    },
    #[serde(rename_all = "camelCase")]
    File {
        file: FileWorkspaceHandle,
        game_number: i32,
        mainline_key: String,
    },
}

/// The tool specifications: reading the repertoire files always, the writing tools while the
/// player lets the Coach write into games and repertoires.
pub(crate) fn tool_specs(writes_game_comments: bool) -> Vec<ToolSpec> {
    let mut specs = vec![repertoire_tools::read_spec()];
    if writes_game_comments {
        specs.push(write_spec());
        specs.extend(game_detail_tools::tool_specs());
        specs.extend(repertoire_tools::write_specs());
        specs.push(folder_tools::spec());
        specs.extend(job_tools::tool_specs());
    }
    specs
}

fn move_properties() -> Value {
    json!({
        "move_number": { "type": "integer", "minimum": 1 },
        "side": { "type": "string", "enum": ["white", "black"] },
        "move": { "type": "string", "description": "The main-line move in SAN, as the game has it." },
        "line": {
            "type": "array",
            "maxItems": MAX_LINE_PLIES,
            "items": { "type": "string" },
            "description": "For a move inside a variation: the moves in SAN from the position \
                            before the main-line move above to the move meant, through the \
                            variations (for example [\"c5\", \"Nf3\"] for 2. Nf3 in the \
                            variation 1... c5 2. Nf3 at 1... e5). Omit for the main-line move. \
                            When several lines at one place start with the same move, write the \
                            number of the one you mean after it, from 1 in the order of the \
                            game's text, the line's own next move included: [\"c5[2]\", \"Nf3\"]."
        }
    })
}

fn write_spec() -> ToolSpec {
    let mut comment = move_properties();
    comment["player_comment"] = json!({
        "type": "string",
        "description": "The player's whole new comment after this move (at most 2 KiB), \
                        replacing the player's comment there; empty deletes it. Use it for words \
                        the player dictates or asks to have rewritten; to add to the player's \
                        comment, repeat its text and add the new words. Clock times, arrows and \
                        other embedded commands stay."
    });
    comment["comment_before"] = json!({
        "type": "string",
        "description": "Only for a variation's first move: the player's whole new comment before \
                        that move (at most 2 KiB), such as a label that introduces the \
                        variation; empty deletes it. The chapter or game shows it right after the \
                        variation's opening parenthesis. It is apart from player_comment, the \
                        comment after the move: rewrite or translate each where it stands. Only \
                        words the player dictates or asks to have rewritten; your own go into \
                        coach_comment."
    });
    comment["coach_comment"] = json!({
        "type": "string",
        "description": "Your own comment after this move (at most 2 KiB), replacing your earlier \
                        one there; empty deletes it. Your feedback, review and analysis go here; \
                        Studio shows it apart from the player's comment."
    });
    comment["symbols"] = json!({
        "type": "array",
        "maxItems": MAX_SYMBOLS,
        "items": { "type": "string" },
        "description": "The move's symbols, replacing the ones there, such as \"!\", \"?!\", \
                        \"±\" or \"=\"; [] deletes them. Set them only when the player asks."
    });
    comment["training"] = json!({
        "type": "string",
        "enum": ["paused", "active"],
        "description": "Repertoire chapters only, when the player asks: paused leaves this move \
                        and everything after it out of opening training and opponent \
                        preparation, while the line stays in the repertoire ([%crpause] in its \
                        comment); active takes the pause off the move that carries it."
    });
    let mut variation = move_properties();
    variation["action"] = json!({
        "type": "string",
        "enum": ["add", "continue", "delete"],
        "description": "add: a new variation as an alternative to the move named, starting with \
                        moves[0] (refused when a line starting with that move is already there). \
                        continue: append moves to the variation whose last move is the move \
                        named. delete: delete the whole variation whose first move is the move \
                        named; alone in its call when a line carries a number, because the \
                        numbers change with it."
    });
    variation["moves"] = json!({
        "type": "array",
        "minItems": 1,
        "maxItems": MAX_VARIATION_PLIES,
        "items": { "type": "string" },
        "description": "For add and continue: the moves in SAN."
    });
    variation["comments"] =
        line_comments_schema("moves", "Comments after moves of the added moves.");
    variation["comment_before"] = json!({
        "type": "string",
        "description": "For add with by_player true: the player's comment before the \
                        variation's first move."
    });
    variation["by_player"] = json!({
        "type": "boolean",
        "description": "true for a line the player dictates: no Coach mark, and its comments are \
                        the player's. Otherwise the line and its comments are yours."
    });
    ToolSpec {
        name: WRITE_GAME_COMMENTS,
        description:
            "Edit the comments, variations and move symbols of the player's stored games, \
                      1 to 5 games per call; the moves played are never changed. Each names its \
                      game: 'board' for the stored game on the board, a Library game as \
                      '<database alias>:<id>', or a reviewed game's identifier. A move is named \
                      by its main-line move (move number, side, the move itself) and, for a move \
                      inside a variation, the line leading to it. Every move holds two comments: \
                      the player's (player_comment) and yours (coach_comment), which Studio shows \
                      apart. A variation's first move can also have a player's comment before it \
                      (comment_before). You may rewrite, add to or delete any of them, and any symbol or \
                      variation, the player's included. game_comment is the player's comment \
                      before the first move. Read the game first so you know what is there. The \
                      result has a change id per game for undo_changes and reads back each \
                      place you changed, as far as it fits.",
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
                                "description": "'board', '<alias>:<id>', a reviewed game's identifier, or a repertoire chapter as '<file alias>:<chapter>'."
                            },
                            "game_comment": {
                                "type": "string",
                                "description": "The player's whole new comment before the first move; empty deletes it."
                            },
                            "comments": {
                                "type": "array",
                                "maxItems": MAX_COMMENT_OPERATIONS,
                                "items": {
                                    "type": "object",
                                    "properties": comment,
                                    "required": ["move_number", "side", "move"],
                                    "additionalProperties": false
                                }
                            },
                            "variations": {
                                "type": "array",
                                "maxItems": MAX_VARIATION_OPERATIONS,
                                "items": {
                                    "type": "object",
                                    "properties": variation,
                                    "required": ["move_number", "side", "move", "action"],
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
    game_comment: Option<String>,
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
    #[serde(default)]
    line: Vec<String>,
    #[serde(default)]
    comment_before: Option<String>,
    #[serde(default)]
    player_comment: Option<String>,
    #[serde(default)]
    coach_comment: Option<String>,
    #[serde(default)]
    symbols: Option<Vec<String>>,
    #[serde(default)]
    training: Option<TrainingArg>,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum TrainingArg {
    Paused,
    Active,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum VariationAction {
    Add,
    Continue,
    Delete,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct VariationArg {
    move_number: u32,
    side: String,
    #[serde(rename = "move")]
    played: String,
    #[serde(default)]
    line: Vec<String>,
    action: VariationAction,
    #[serde(default)]
    comment_before: Option<String>,
    #[serde(default)]
    moves: Vec<String>,
    #[serde(default)]
    comments: Vec<LineCommentArg>,
    #[serde(default)]
    by_player: bool,
}

/// A comment after a move of a line, by its index into the line's moves.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct LineCommentArg {
    index: usize,
    text: String,
}

/// The comments of a line as an edit takes them.
pub(super) fn line_comments(comments: &[LineCommentArg]) -> Vec<(usize, String)> {
    comments
        .iter()
        .map(|comment| (comment.index, comment.text.clone()))
        .collect()
}

/// The schema of a line's comments, indexing into the argument `moves`.
pub(super) fn line_comments_schema(moves: &str, description: &str) -> Value {
    json!({
        "type": "array",
        "items": {
            "type": "object",
            "properties": {
                "index": {
                    "type": "integer",
                    "minimum": 0,
                    "description": format!("Index into {moves}.")
                },
                "text": { "type": "string" }
            },
            "required": ["index", "text"],
            "additionalProperties": false
        },
        "description": description
    })
}

fn color_of(side: &str) -> Option<Color> {
    match side.trim() {
        "white" => Some(Color::White),
        "black" => Some(Color::Black),
        _ => None,
    }
}

/// A comment argument's text; an empty one deletes the comment.
fn some_text(text: &str) -> Option<String> {
    (!text.trim().is_empty()).then(|| text.to_owned())
}

fn operations_of(game: &GameArg) -> Result<Vec<CommentOperation>, String> {
    let at = |number: u32, side: &str, played: &str, line: &[String]| {
        color_of(side)
            .map(|side| MoveRef {
                move_number: number,
                side,
                san: played.trim().to_owned(),
                line: line.iter().map(|san| san.trim().to_owned()).collect(),
            })
            .ok_or_else(|| "side is 'white' or 'black'.".to_owned())
    };
    let mut operations = Vec::with_capacity(game.comments.len() * 5 + game.variations.len() + 1);
    if let Some(text) = &game.game_comment {
        operations.push(CommentOperation::SetGameComment {
            text: some_text(text),
        });
    }
    for comment in &game.comments {
        let at = at(
            comment.move_number,
            &comment.side,
            &comment.played,
            &comment.line,
        )?;
        if comment.comment_before.is_none()
            && comment.player_comment.is_none()
            && comment.coach_comment.is_none()
            && comment.symbols.is_none()
            && comment.training.is_none()
        {
            return Err(
                "Each comment item gives comment_before, player_comment, coach_comment, symbols, \
                 training or several."
                    .to_owned(),
            );
        }
        if let Some(text) = &comment.comment_before {
            operations.push(CommentOperation::SetCommentBefore {
                at: at.clone(),
                text: some_text(text),
            });
        }
        for (text, author) in [
            (&comment.player_comment, Author::Player),
            (&comment.coach_comment, Author::Coach),
        ] {
            if let Some(text) = text {
                operations.push(if text.trim().is_empty() {
                    CommentOperation::RemoveComment {
                        at: at.clone(),
                        author,
                    }
                } else {
                    CommentOperation::SetComment {
                        at: at.clone(),
                        author,
                        text: text.clone(),
                    }
                });
            }
        }
        if let Some(symbols) = &comment.symbols {
            operations.push(CommentOperation::SetSymbols {
                at: at.clone(),
                symbols: symbols.clone(),
            });
        }
        if let Some(training) = comment.training {
            operations.push(CommentOperation::SetTrainingPause {
                at,
                paused: matches!(training, TrainingArg::Paused),
            });
        }
    }
    for variation in &game.variations {
        let at = at(
            variation.move_number,
            &variation.side,
            &variation.played,
            &variation.line,
        )?;
        let author = if variation.by_player {
            Author::Player
        } else {
            Author::Coach
        };
        let comments = line_comments(&variation.comments);
        let needs_moves = !matches!(variation.action, VariationAction::Delete);
        if needs_moves && variation.moves.is_empty() {
            return Err("add and continue need at least one move in moves.".to_owned());
        }
        if !needs_moves && (!variation.moves.is_empty() || !comments.is_empty()) {
            return Err("delete takes no moves or comments.".to_owned());
        }
        let comment_before = variation.comment_before.as_deref().and_then(some_text);
        if comment_before.is_some()
            && !(variation.by_player && matches!(variation.action, VariationAction::Add))
        {
            return Err(
                "comment_before of a variation holds the player's words and needs action add with \
                 by_player true. For a variation that is there already, give comment_before in \
                 comments, naming its first move; your own words go after a move."
                    .to_owned(),
            );
        }
        operations.push(match variation.action {
            VariationAction::Add => CommentOperation::AddVariation {
                at,
                author,
                comment_before,
                moves: variation.moves.clone(),
                comments,
            },
            VariationAction::Continue => CommentOperation::ContinueVariation {
                at,
                author,
                moves: variation.moves.clone(),
                comments,
            },
            VariationAction::Delete => CommentOperation::RemoveVariation { at },
        });
    }
    if operations.is_empty() {
        return Err("Give at least one comment, symbol or variation.".to_owned());
    }
    Ok(operations)
}

fn touched_json(touched: &[MoveAnnotations]) -> Value {
    Value::Array(
        touched
            .iter()
            .map(|place| {
                let mut value = json!({
                    "at": place.label,
                    "player_comment": place.comment,
                    "coach_comment": place.coach_comment,
                    "symbols": place.symbols,
                    "variations": place.variations,
                });
                if let Some(before) = &place.comment_before {
                    value["comment_before"] = json!(before);
                }
                if place.training_paused {
                    value["training"] = json!("paused");
                }
                if !place.line.is_empty() {
                    value["line"] = json!(place.line);
                    value["line_continues"] = json!(place.continues);
                }
                value
            })
            .collect(),
    )
}

/// The game a write names, resolved to its store and the title of its change.
pub(super) struct NamedGame {
    pub(super) game: CoachGameRef,
    pub(super) plain_source_key: Option<String>,
    pub(super) title: String,
    /// The main line the stored game must still have.
    pub(super) expected_line: Option<ExpectedLine>,
    pub(super) link: Option<String>,
}

/// The tools that write into stored games and repertoires: this one and those of
/// [`super::game_detail_tools`] and [`super::repertoire_tools`].
pub(crate) struct CommentWriteTools<'a> {
    pub(super) notebook: Arc<NotebookStore>,
    pub(super) store: Option<Arc<dyn CoachGameStore>>,
    pub(super) review_cache: Arc<ReviewCache>,
    pub(super) rules_version: u32,
    pub(super) turn_id: String,
    writes_game_comments: bool,
    pub(super) list: &'a LookupList,
    pub(super) sources: &'a [ReviewSourceInput],
    pub(super) access: Option<Arc<dyn LookupDatabases>>,
    board: Option<(&'a BoardStoredGameInput, Option<&'a BoardNoteGameInput>)>,
    pub(super) cancellation: CancellationToken,
    /// The games this turn's answer may link; a created game joins them.
    pub(super) resolved_games: Option<ResolvedTurnGames>,
    /// The player's repertoire files the turn names.
    pub(super) repertoire_files: &'a [RepertoireFile],
    /// The window, which knows the games open with unsaved changes and creates a new repertoire
    /// file.
    pub(super) bridge: Option<Arc<dyn PersonalToolBridge>>,
    /// In a step of a job: the one game it writes and what it may change there.
    pub(super) job: Option<&'a JobScope>,
    /// In the chat: what a job is started with and how it is steered.
    pub(super) jobs: Option<JobDesk>,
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
        bridge: Option<Arc<dyn PersonalToolBridge>>,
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
            cancellation,
            resolved_games: None,
            repertoire_files: &[],
            bridge,
            job: None,
            jobs: None,
        }
    }

    pub(crate) fn with_job(mut self, scope: &'a JobScope) -> Self {
        self.job = Some(scope);
        self
    }

    pub(crate) fn with_jobs(mut self, desk: Option<JobDesk>) -> Self {
        self.jobs = desk;
        self
    }

    pub(crate) fn with_repertoire(mut self, files: &'a [RepertoireFile]) -> Self {
        self.repertoire_files = files;
        self
    }

    pub(crate) fn with_resolved_games(mut self, resolved: ResolvedTurnGames) -> Self {
        self.resolved_games = Some(resolved);
        self
    }

    /// Runs `call` when it is one of these tools; `None` otherwise.
    pub(crate) async fn execute(
        &self,
        call: &ToolCall,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Option<Result<String, CoachError>> {
        let name = call.name.as_str();
        if ![
            WRITE_GAME_COMMENTS,
            WRITE_GAME_DETAILS,
            CREATE_GAME,
            READ_REPERTOIRE,
            WRITE_REPERTOIRE,
            CREATE_REPERTOIRE,
            TRAIN_ONE_MOVE,
            RENAME_FOLDER,
            START_JOB,
            JOB_STATUS,
            CONTROL_JOB,
        ]
        .contains(&name)
        {
            return None;
        }
        let arguments = call.arguments.as_str();
        if name == CREATE_REPERTOIRE && self.writes_game_comments {
            return Some(self.create_repertoire(arguments, on_activity).await);
        }
        if name != READ_REPERTOIRE && !self.writes_game_comments {
            return Some(Ok(error_result(
                "The player has switched off writing into games for the Coach.",
            )));
        }
        let Some(store) = self.store.clone() else {
            return Some(Ok(error_result(
                "The player's games cannot be written in this turn.",
            )));
        };
        Some(match name {
            WRITE_GAME_DETAILS => self.write_details(&*store, arguments, on_activity).await,
            CREATE_GAME => self.create_game(&*store, arguments, on_activity).await,
            READ_REPERTOIRE => self.read_repertoire(&*store, arguments, on_activity).await,
            WRITE_REPERTOIRE => self.write_repertoire(&*store, arguments, on_activity).await,
            RENAME_FOLDER => self.rename_folder(&*store, arguments, on_activity).await,
            START_JOB => self.start_job(&*store, arguments, on_activity).await,
            JOB_STATUS => self.job_status().await,
            CONTROL_JOB => self.control_job(arguments).await,
            TRAIN_ONE_MOVE => self.train_one_move(&*store, arguments, on_activity).await,
            _ => self.write_comments(&*store, arguments, on_activity).await,
        })
    }

    async fn write_comments(
        &self,
        store: &dyn CoachGameStore,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let args: WriteArgs = match tool_arguments(
            arguments,
            "expected { games: [{ game, game_comment?, comments?: \
                 [{ move_number, side, move, line?, comment_before?, player_comment?, \
                 coach_comment?, symbols?, training? }], \
                 variations?: [{ move_number, side, move, line?, action: add|continue|delete, \
                 moves?, comment_before?, comments?, by_player? }] }] }.",
        ) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        if args.games.is_empty() || args.games.len() > MAX_GAMES_PER_CALL {
            return Ok(error_result(&format!(
                "Give 1 to {MAX_GAMES_PER_CALL} games per call."
            )));
        }
        on_activity(PersonalActivity::with_text(
            PersonalActivitySource::GameComment,
            None,
        ));
        let edits = args
            .games
            .iter()
            .map(|game| {
                let name = game.game.trim().to_owned();
                let edit = operations_of(game).and_then(|operations| {
                    let pauses = operations
                        .iter()
                        .any(|op| matches!(op, CommentOperation::SetTrainingPause { .. }));
                    let in_chapter = match self.job {
                        Some(job) => job.is_chapter(),
                        None => find_chapter(self.repertoire_files, &name).is_some(),
                    };
                    if pauses && !in_chapter {
                        return Err(PAUSE_NEEDS_CHAPTER.to_owned());
                    }
                    Ok(GameEdit::Comments(operations))
                });
                (name, edit)
            })
            .collect();
        self.write_games(store, WRITE_GAME_COMMENTS, edits).await
    }

    /// Writes one edit per named game, each with its own outcome in the answer. An edit that is
    /// already refused keeps its reason.
    pub(super) async fn write_games(
        &self,
        store: &dyn CoachGameStore,
        tool: &'static str,
        edits: Vec<(String, Result<GameEdit, String>)>,
    ) -> Result<String, CoachError> {
        let edits = edits
            .into_iter()
            .map(|(name, edit)| (name, edit, None))
            .collect();
        let (items, _) = self.write_game_items(store, tool, edits).await?;
        Ok(written_items_result(
            &format!("{tool}_result"),
            "games",
            READ_BACK,
            items,
        ))
    }

    /// The outcome of each edit of [`Self::write_games`], and whether more may be written: not
    /// after the change log failed or the window did not answer. An edit may name the stamp of the
    /// game it was decided on.
    pub(super) async fn write_game_items(
        &self,
        store: &dyn CoachGameStore,
        tool: &'static str,
        edits: Vec<(String, Result<GameEdit, String>, Option<String>)>,
    ) -> Result<(Vec<Value>, bool), CoachError> {
        let total = edits.len();
        let mut items = Vec::with_capacity(total);
        for (index, (name, edit, expected_stamp)) in edits.into_iter().enumerate() {
            if self.cancellation.is_cancelled() {
                return Err(CoachError::Cancelled);
            }
            let refused =
                |reason: String| json!({ "game": name, "outcome": "refused", "reason": reason });
            let allowed = edit.and_then(|edit| match self.job.map(|job| job.refusal(&edit)) {
                Some(Some(reason)) => Err(reason),
                _ => Ok(edit),
            });
            let edit = match allowed {
                Ok(edit) => edit,
                Err(reason) => {
                    items.push(refused(reason));
                    continue;
                }
            };
            let named = match self.resolve(&name, tool).await? {
                Ok(named) => named,
                Err(reason) => {
                    items.push(refused(reason));
                    continue;
                }
            };
            let outcome = write_stored_game(
                store,
                &self.notebook,
                GameWrite {
                    turn_id: &self.turn_id,
                    game: named.game,
                    plain_source_key: named.plain_source_key.as_deref(),
                    title: named.title,
                    edit: &edit,
                    window: self.bridge.as_deref(),
                    expected_line: named.expected_line.as_ref(),
                    expected_stamp: expected_stamp.as_deref(),
                },
                &self.cancellation,
            )
            .await;
            if let (Some(job), Ok(GameWriteOutcome::Written { stamp, .. })) = (self.job, &outcome) {
                job.follow_line(
                    store,
                    &self.notebook,
                    &self.turn_id,
                    &edit,
                    stamp,
                    &self.cancellation,
                )
                .await;
            }
            if let Some(job) = self.job {
                match &outcome {
                    Ok(GameWriteOutcome::Blocked(block)) => job.note_block(*block),
                    // The item waits like one with unsaved changes.
                    Err(GameWriteFailure::OpenGamesUnknown) => job.note_block(WriteBlock::Unsaved),
                    _ => {}
                }
            }
            let comments = matches!(edit, GameEdit::Comments(_));
            let with_places = |mut item: Value, touched: &[MoveAnnotations]| {
                if comments {
                    item[READ_BACK] = touched_json(touched);
                }
                item
            };
            let mut item = match outcome {
                Ok(GameWriteOutcome::Written {
                    change_id,
                    touched,
                    undoable,
                    ..
                }) => {
                    let mut item = with_places(
                        json!({ "game": name, "outcome": "written", "change_id": change_id }),
                        &touched,
                    );
                    if !undoable {
                        item["note"] = json!(NOT_UNDOABLE);
                    }
                    item
                }
                Ok(GameWriteOutcome::Unchanged { touched }) => {
                    with_places(json!({ "game": name, "outcome": "unchanged" }), &touched)
                }
                Ok(GameWriteOutcome::Unconfirmed {
                    change_id,
                    undoable,
                }) => json!({
                    "game": name, "outcome": "unconfirmed", "change_id": change_id,
                    "reason": if undoable {
                        "The game may have been written, but Studio could not confirm it. Do not \
                         write it again; read it or undo this change."
                    } else {
                        "The game may have been written, but Studio could not confirm it. Do not \
                         write it again; read it first. It cannot be undone from here."
                    },
                }),
                Ok(GameWriteOutcome::Refused(reason)) => refused(reason),
                Ok(GameWriteOutcome::Blocked(block)) => refused(block.text().to_owned()),
                Err(failure) => {
                    let reason = match failure {
                        GameWriteFailure::Cancelled => return Err(CoachError::Cancelled),
                        GameWriteFailure::OpenGamesUnknown => OPEN_GAMES_UNKNOWN,
                        GameWriteFailure::Notebook(err) => {
                            log::warn!(
                                "personal_coach: {tool} stopped (turn_id={}): the notebook store failed: {err:?}",
                                self.turn_id
                            );
                            "The change log could not be written; nothing more was written."
                        }
                    };
                    items
                        .push(json!({ "game": name, "outcome": "notAttempted", "reason": reason }));
                    for _ in index + 1..total {
                        items.push(json!({ "outcome": "notAttempted" }));
                    }
                    return Ok((items, false));
                }
            };
            if let Some(link) = &named.link {
                item["link"] = json!(link);
            }
            items.push(item);
        }
        Ok((items, true))
    }

    async fn resolve(
        &self,
        name: &str,
        tool: &'static str,
    ) -> Result<Result<NamedGame, String>, CoachError> {
        if let Some(job) = self.job {
            return Ok(job.named(name));
        }
        if name == "board" {
            let Some((stored, header)) = self.board else {
                return Ok(Err(
                    "The game on the board has unsaved changes, is not stored in a database, or \
                     the tab shows another game than when the question was asked. Ask the player \
                     to save it, or to ask again with the game on the board."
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
                BoardStoredGameInput::Database {
                    database,
                    game_id,
                    mainline_key,
                } => NamedGame {
                    plain_source_key: source_key_of(self.sources, database).map(str::to_owned),
                    game: CoachGameRef::Database {
                        database: database.clone(),
                        game_id: *game_id,
                    },
                    title,
                    expected_line: Some(ExpectedLine {
                        key: mainline_key.clone(),
                        refusal: NOT_THE_BOARDS_GAME,
                    }),
                    link: None,
                },
                BoardStoredGameInput::File {
                    file,
                    game_number,
                    mainline_key,
                } => NamedGame {
                    plain_source_key: None,
                    game: CoachGameRef::File {
                        file: file.clone(),
                        ordinal: *game_number,
                    },
                    title,
                    expected_line: Some(ExpectedLine {
                        key: mainline_key.clone(),
                        refusal: NOT_THE_BOARDS_GAME,
                    }),
                    link: None,
                },
            }));
        }
        if let Some((file, chapter)) = find_chapter(self.repertoire_files, name) {
            return Ok(Ok(NamedGame {
                plain_source_key: None,
                game: chapter_ref(&file.handle, chapter),
                title: format!("{} {chapter}", file.name),
                expected_line: None,
                link: None,
            }));
        }
        self.stored_game(name, tool).await
    }

    /// The Library game or reviewed game `name` names.
    pub(super) async fn stored_game(
        &self,
        name: &str,
        tool: &'static str,
    ) -> Result<Result<NamedGame, String>, CoachError> {
        match resolve_stored_game_name(
            name,
            self.list,
            self.sources,
            &self.review_cache,
            self.rules_version,
            tool,
            &self.turn_id,
        )
        .await?
        {
            Err(refusal) => Ok(Err(refusal.text())),
            Ok(StoredGameName::Library {
                database,
                game_id,
                alias,
            }) => {
                let title = self
                    .title_of(database.clone(), game_id, &alias, tool)
                    .await?;
                Ok(Ok(NamedGame {
                    plain_source_key: source_key_of(self.sources, &database).map(str::to_owned),
                    game: CoachGameRef::Database { database, game_id },
                    title,
                    expected_line: None,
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
                    .title_of(source.database.clone(), row, &target.source_id, tool)
                    .await?;
                Ok(Ok(NamedGame {
                    plain_source_key: Some(source.source_id.clone()),
                    game: CoachGameRef::Database {
                        database: source.database.clone(),
                        game_id: row,
                    },
                    title,
                    expected_line: Some(ExpectedLine {
                        key: target.analysis_key,
                        refusal: NOT_WHERE_REVIEWED,
                    }),
                    link: Some(format!("[[game:{id}]]")),
                }))
            }
        }
    }

    /// The change's title: the game's players, event and date.
    pub(super) async fn title_of(
        &self,
        database: DatabaseHandle,
        id: i32,
        label: &str,
        tool: &'static str,
    ) -> Result<String, CoachError> {
        let Some(access) = self.access.clone() else {
            return Ok(format!("{label}:{id}"));
        };
        let looked_up = bounded_lookup(
            &self.cancellation,
            LOOKUP_DEADLINE,
            tool,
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

pub(super) fn game_title(white: &str, black: &str, event: &str, date: Option<&str>) -> String {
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
