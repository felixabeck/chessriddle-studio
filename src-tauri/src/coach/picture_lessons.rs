//! The Coach reads the boards of pictures and saves lessons from them.
//!
//! `read_picture_positions` reads the boards of an attached document's pictures, or of the
//! question's own pictures, through the running turn's model; a document's readings are stored with
//! the document, so a later answer pays for none of them again. `write_lessons` saves up to
//! [`MAX_LESSONS_PER_CALL`] lessons, each from a board that was read or, for a board that is
//! doubtful or could not be read, from the picture alone. A lesson never takes a position the model typed from sight: the position is the
//! board's own, or one legal move before it.
//!
//! What is left to do is derived, not stored: [`pictures_line`] compares the stored readings with
//! the active lessons.

use std::{collections::HashMap, sync::Arc};

use futures_util::{stream::FuturesUnordered, StreamExt as _};
use serde::Deserialize;
use serde_json::{json, Value};
use shakmaty::{fen::Fen, Color};
use tokio_util::sync::CancellationToken;

use super::{
    backend::{ModelBackend, ToolCall, ToolSpec},
    error::CoachError,
    material_file::{MaterialFileStore, MaterialPicture, MaterialStoreError},
    notebook::{
        lesson_line_positions, lesson_positions_after_a_move, replay_lesson_line,
        validate_lesson_position_fen, CoachLessonFields, CoachWriteEntryInput, CoachWrittenEntry,
        LessonBoards, NotebookEntryKind, NotebookError, NotebookStore, MAX_COACH_LESSONS_PER_TURN,
        MAX_LINE_MOVES,
    },
    notebook_note_tools::{parse_line_tokens, parse_orientation, validate_note_fields},
    personal::{PersonalActivity, PersonalActivitySource},
    personal_materials::{map_files_error, named_material, no_file_line, no_material_line},
    picture_position::{read_picture_boards, PictureBoard, PictureReading},
    scoresheet_photo::{encode_jpeg_data_url, MAX_OUTPUT_JPEG_BYTES},
    scoresheet_photo_store::{photo_id, store_photo, PhotoDirOpener, PhotoStoreError},
    tool_result::{
        bound_tool_result, bound_tool_result_with_tail, error_result, map_store_error, parse_value,
        tool_arguments, MAX_TOOL_RESULT_BYTES,
    },
};
use crate::{
    db::BoardOrientation,
    infra::validation::{validate_image_data_url, RasterFormat},
};

pub(crate) const READ_PICTURE_POSITIONS: &str = "read_picture_positions";
pub(crate) const WRITE_LESSONS: &str = "write_lessons";

/// Pictures one `read_picture_positions` call names at most.
pub(crate) const MAX_PICTURES_PER_CALL: usize = 20;
/// Pictures sent to the model in one answer; readings already stored cost nothing.
pub(crate) const MAX_PICTURES_PER_TURN: usize = 40;
/// Pictures read at the same time.
const MAX_PARALLEL_READS: usize = 4;
/// Failed requests in a row that stop further reads of a call, as the notes import's "Read all".
const MAX_FAILURES_IN_A_ROW: usize = 3;
/// The lessons one `write_lessons` call writes at most; three calls fit a turn's rounds.
pub(crate) const MAX_LESSONS_PER_CALL: usize = 20;
/// Lessons named per picture in a reading's result.
const MAX_LESSONS_NAMED: usize = 4;
/// Room of a reading's result kept for its last line.
const RESULT_TAIL_ROOM: usize = 1024;

const READ_RESULT_TAG: &str = "read_picture_positions_result";
const WRITE_RESULT_TAG: &str = "write_lessons_result";
const FILE_CHANGED: &str = "The material's file was replaced or removed meanwhile. Look at its \
contents again.";

pub(crate) fn tool_specs() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: READ_PICTURE_POSITIONS,
            description: "Read the chess boards shown in pictures: pictures of a Word file \
                          attached to a training material, named by the N of their [picture N] \
                          markers (1 to 20 per call, 40 new ones per answer), or the pictures of \
                          the player's question when material is left out. Answers for each \
                          picture its boards with a reference such as 18.1 and the full FEN or \
                          that this board could not be read, or that it shows no board, and the player's lessons that already have the \
                          picture or the position. Pictures read before are answered from the \
                          store.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "material": {
                        "type": "string",
                        "description": "The material's identifier; leave it out for the pictures of the player's question."
                    },
                    "pictures": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": MAX_PICTURES_PER_CALL,
                        "items": { "type": "integer", "minimum": 1 },
                        "description": "The pictures' numbers. Needed with material; the question's pictures count from 1, all of them when left out."
                    },
                    "again": {
                        "type": "boolean",
                        "description": "Read the named pictures again although a reading is stored, when one or a board of it could not be read or its reading is wrong (default false)."
                    }
                },
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: WRITE_LESSONS,
            description: "Save 1 to 20 lessons made from boards that read_picture_positions read, \
                          each with the original picture. Name the board by its reference; Studio \
                          takes the position from the reading. For a board whose position could \
                          not be read or is doubtful give picture instead: the lesson keeps the \
                          picture and the text, without a position. A lesson whose position \
                          already exists is refused. The result says per lesson what was saved or \
                          why not.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "material": {
                        "type": "string",
                        "description": "The material the pictures belong to; leave it out for the pictures of the player's question."
                    },
                    "lessons": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": MAX_LESSONS_PER_CALL,
                        "items": {
                            "type": "object",
                            "properties": {
                                "title": { "type": "string", "description": "1 to 200 characters." },
                                "text": { "type": "string", "description": "The lesson's plain text (up to 16 KiB)." },
                                "board": { "type": "string", "description": "The board's reference, such as \"18.1\". Exactly one of board and picture." },
                                "picture": { "type": "integer", "minimum": 1, "description": "The picture of a board whose position is doubtful or could not be read: saved with the picture and the text only." },
                                "side_to_move": { "type": "string", "enum": ["white", "black"], "description": "Who is to move on the board, when the text says it and the reading does not." },
                                "fen": { "type": "string", "description": "Instead of side_to_move: the board's position with castling or en passant added, or the position exactly one legal move before the board, when the picture shows the captioned move already played." },
                                "line": { "type": "string", "description": format!("The moves from the position, in English SAN, at most {MAX_LINE_MOVES}.") },
                                "group": { "type": "string", "description": "Group name (up to 64 characters)." },
                                "source": { "type": "string", "description": "Where it comes from (up to 200 characters)." },
                                "orientation": { "type": "string", "enum": ["white", "black"], "description": "Side at the bottom; the picture's own when left out." },
                                "another": { "type": "boolean", "description": "Save it although a lesson with this position exists, because the player wants another one." }
                            },
                            "required": ["title", "text"],
                            "additionalProperties": false
                        }
                    }
                },
                "required": ["lessons"],
                "additionalProperties": false
            }),
        },
    ]
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReadArgs {
    #[serde(default)]
    material: Option<String>,
    #[serde(default)]
    pictures: Option<Vec<u32>>,
    #[serde(default)]
    again: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WriteArgs {
    #[serde(default)]
    material: Option<String>,
    /// Parsed one by one, so a malformed lesson refuses only itself.
    lessons: Vec<Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LessonArg {
    title: String,
    text: String,
    #[serde(default)]
    board: Option<String>,
    #[serde(default)]
    picture: Option<u32>,
    #[serde(default)]
    side_to_move: Option<String>,
    #[serde(default)]
    fen: Option<String>,
    #[serde(default)]
    line: Option<String>,
    #[serde(default)]
    group: Option<String>,
    #[serde(default)]
    source: Option<String>,
    #[serde(default)]
    orientation: Option<String>,
    #[serde(default)]
    another: bool,
}

/// The piece placement of a FEN.
fn placement(fen: &str) -> &str {
    fen.split(' ').next().unwrap_or("")
}

/// The board state of a FEN: placement, side to move, castling rights and en passant.
fn board_state(fen: &str) -> Vec<&str> {
    fen.split(' ').take(4).collect()
}

/// "18.1" as the picture's number and the board's, both from 1.
fn board_reference(raw: &str) -> Option<(u32, usize)> {
    let (picture, board) = raw.trim().split_once('.')?;
    Some((picture.parse().ok()?, board.parse().ok()?))
}

/// "1–3, 7, 9–10" of ascending numbers.
fn ranges(numbers: &[u32]) -> String {
    let mut runs: Vec<(u32, u32)> = Vec::new();
    for &number in numbers {
        match runs.last_mut() {
            Some((_, last)) if *last + 1 == number => *last = number,
            _ => runs.push((number, number)),
        }
    }
    runs.iter()
        .map(|(first, last)| {
            if first == last {
                first.to_string()
            } else {
                format!("{first}–{last}")
            }
        })
        .collect::<Vec<_>>()
        .join(", ")
}

/// How many boards have a lesson of their own among `lessons`, each of which shows that board in
/// its position or on its line. One lesson covers at most one board, so this is a matching:
/// a lesson already taken is freed when its board fits another one.
fn covered_boards(boards: &[&PictureBoard], lessons: &[&LessonBoards]) -> usize {
    fn cover(
        board: usize,
        fits: &[Vec<usize>],
        taken_by: &mut HashMap<usize, usize>,
        tried: &mut Vec<usize>,
    ) -> bool {
        for &lesson in &fits[board] {
            if tried.contains(&lesson) {
                continue;
            }
            tried.push(lesson);
            let free = match taken_by.get(&lesson).copied() {
                None => true,
                Some(other) => cover(other, fits, taken_by, tried),
            };
            if free {
                taken_by.insert(lesson, board);
                return true;
            }
        }
        false
    }
    let fits: Vec<Vec<usize>> = boards
        .iter()
        .map(|board| {
            lessons
                .iter()
                .enumerate()
                .filter(|(_, lesson)| shows_placement(lesson, &board.fen).is_some())
                .map(|(index, _)| index)
                .collect()
        })
        .collect();
    let mut taken_by = HashMap::new();
    (0..boards.len())
        .filter(|&board| cover(board, &fits, &mut taken_by, &mut Vec::new()))
        .count()
}

/// How the active lessons that carry a picture stand to the boards of its reading.
struct PictureCoverage<'a> {
    /// The lessons that carry the picture.
    carried: Vec<&'a LessonBoards>,
    /// Those of them that show none of the read boards: saved from the picture alone, or with
    /// another position.
    apart: Vec<&'a LessonBoards>,
    /// Read boards without a lesson of their own.
    open: usize,
    /// Boards that could not be read. A lesson cannot show one, so each takes one of `apart`.
    not_read: usize,
}

impl<'a> PictureCoverage<'a> {
    fn new(photo: &str, reading: &PictureReading, lessons: &'a [LessonBoards]) -> Self {
        let boards = reading.boards();
        let read: Vec<&PictureBoard> = boards.iter().copied().flatten().collect();
        let carried: Vec<&LessonBoards> = lessons
            .iter()
            .filter(|lesson| lesson.picture_id.as_deref() == Some(photo))
            .collect();
        Self {
            apart: carried
                .iter()
                .copied()
                .filter(|lesson| {
                    !read
                        .iter()
                        .any(|board| shows_placement(lesson, &board.fen).is_some())
                })
                .collect(),
            open: read.len() - covered_boards(&read, &carried),
            not_read: boards.len() - read.len(),
            carried,
        }
    }

    /// Whether every board has its lesson.
    fn done(&self) -> bool {
        self.open == 0 && self.apart.len() >= self.not_read
    }

    /// The lesson that already stands for the picture, when no board is left for another one from
    /// the picture alone.
    fn taken_by(&self) -> Option<&'a LessonBoards> {
        if self.apart.len() < self.open + self.not_read {
            return None;
        }
        self.apart.first().or(self.carried.first()).copied()
    }
}

/// The position of `lesson`, or on its line, that has the placement of `fen`.
fn shows_placement<'a>(lesson: &'a LessonBoards, fen: &str) -> Option<&'a str> {
    lesson
        .positions
        .iter()
        .find(|position| placement(position) == placement(fen))
        .map(String::as_str)
}

/// Where a document's pictures stand: which are not read, hold no board, could not be read, still
/// need a lesson, or are done. `None` for a document without pictures.
pub(crate) fn pictures_line(
    pictures: &[MaterialPicture],
    lessons: &[LessonBoards],
) -> Option<String> {
    if pictures.is_empty() {
        return None;
    }
    let mut not_kept = Vec::new();
    let mut unread = Vec::new();
    let mut no_board = Vec::new();
    let mut unreadable = Vec::new();
    let mut open = Vec::new();
    let mut done = Vec::new();
    for picture in pictures {
        let Some(id) = picture.photo_id.as_deref() else {
            not_kept.push(picture.number);
            continue;
        };
        let list = match &picture.reading {
            None => &mut unread,
            Some(reading) if reading.boards().is_empty() => &mut no_board,
            Some(reading) if PictureCoverage::new(id, reading, lessons).done() => &mut done,
            Some(PictureReading::Unreadable) => &mut unreadable,
            Some(_) => &mut open,
        };
        list.push(picture.number);
    }
    let mut line = format!(
        "The file has {} picture{}, at the [picture N] markers of its text.",
        pictures.len(),
        if pictures.len() == 1 { "" } else { "s" }
    );
    for (label, numbers) in [
        ("Not read yet", &unread),
        ("Boards still without a lesson", &open),
        ("Could not be read, without a lesson", &unreadable),
        ("Done, with a lesson for every board", &done),
        ("No board", &no_board),
        ("Not kept from the file", &not_kept),
    ] {
        if !numbers.is_empty() {
            line.push_str(&format!(" {label}: {}.", ranges(numbers)));
        }
    }
    Some(line)
}

/// The position a lesson of `board` starts from: the board's own, with the side to move the text
/// names, or a full FEN that has the board's placement or leads to it by exactly one legal move.
fn lesson_position(
    board: &PictureBoard,
    side_to_move: Option<&str>,
    fen: Option<&str>,
) -> Result<String, String> {
    match (side_to_move, fen) {
        (Some(_), Some(_)) => Err("Give side_to_move or fen, not both.".to_owned()),
        (None, None) => validate_lesson_position_fen(&board.fen),
        (Some(side), None) => {
            let turn = match side {
                "white" => Color::White,
                "black" => Color::Black,
                _ => return Err("side_to_move is white or black.".to_owned()),
            };
            let mut setup = board
                .fen
                .parse::<Fen>()
                .map_err(|error| format!("Invalid position: {error}"))?
                .into_setup();
            if setup.turn != turn {
                setup.turn = turn;
                setup.ep_square = None;
            }
            validate_lesson_position_fen(&Fen::from_setup(setup).to_string())
        }
        (None, Some(fen)) => {
            let position = validate_lesson_position_fen(fen)?;
            if placement(&position) == placement(&board.fen) {
                return Ok(position);
            }
            let leading = lesson_positions_after_a_move(&position)?
                .iter()
                .filter(|after| placement(after) == placement(&board.fen))
                .count();
            if leading == 1 {
                Ok(position)
            } else {
                Err(format!(
                    "The fen is neither the board's position nor exactly one legal move before \
                     it. The board reads {}.",
                    board.fen
                ))
            }
        }
    }
}

/// How one picture's request failed, when the turn goes on without its reading.
fn unread_reason(error: CoachError) -> Option<&'static str> {
    Some(match error {
        CoachError::RateLimited => "the provider's rate limit was reached",
        CoachError::ProviderOverloaded => "the provider is overloaded",
        CoachError::Network => "the connection failed",
        CoachError::ProviderTimeout => "the provider did not answer in time",
        CoachError::ProviderFailure => "the provider failed",
        CoachError::RequestTooLong => "the picture is too large for the model",
        CoachError::ContentFiltered => "the provider filtered the content",
        CoachError::AnswerCutOff => "the provider cut the answer off",
        CoachError::LimitExceeded => "the answer exceeded its limits",
        // Everything else, an error added later included, ends the turn.
        _ => return None,
    })
}

/// A named picture, ready to be asked about or compared.
struct NamedPictures {
    /// `None` for the question's own pictures.
    material: Option<String>,
    pictures: Vec<MaterialPicture>,
}

/// The executor of the two tools for one personal turn. The readings of the question's pictures
/// and the count of sent pictures live here and end with the turn.
pub(crate) struct PictureLessonTools<'a> {
    backend: &'a dyn ModelBackend,
    model: &'a str,
    effort: Option<&'a str>,
    files: Arc<MaterialFileStore>,
    notebook: Arc<NotebookStore>,
    turn_id: String,
    /// The question's pictures as JPEG data URLs.
    question: &'a [String],
    question_pictures: Vec<MaterialPicture>,
    /// Where a lesson's picture is stored; `None` saves no lesson.
    photos: Option<PhotoDirOpener>,
    sends_left: usize,
    cancellation: &'a CancellationToken,
}

impl<'a> PictureLessonTools<'a> {
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn new(
        backend: &'a dyn ModelBackend,
        model: &'a str,
        effort: Option<&'a str>,
        files: Arc<MaterialFileStore>,
        notebook: Arc<NotebookStore>,
        turn_id: String,
        question: &'a [String],
        photos: Option<PhotoDirOpener>,
        cancellation: &'a CancellationToken,
    ) -> Self {
        let question_pictures = (1..)
            .zip(question)
            .map(|(number, picture)| MaterialPicture {
                number,
                photo_id: validate_image_data_url(
                    picture,
                    &[RasterFormat::Jpeg],
                    MAX_OUTPUT_JPEG_BYTES,
                )
                .map(|(_, bytes)| photo_id(&bytes)),
                reading: None,
            })
            .collect();
        Self {
            backend,
            model,
            effort,
            files,
            notebook,
            turn_id,
            question,
            question_pictures,
            photos,
            sends_left: MAX_PICTURES_PER_TURN,
            cancellation,
        }
    }

    /// Runs `call` when it is one of the two tools; `None` for any other tool.
    pub(crate) async fn execute(
        &mut self,
        call: &ToolCall,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Option<Result<String, CoachError>> {
        match call.name.as_str() {
            READ_PICTURE_POSITIONS => Some(self.read(&call.arguments, on_activity).await),
            WRITE_LESSONS => Some(self.write(&call.arguments, on_activity).await),
            _ => None,
        }
    }

    /// The pictures a call is about: a material's, or the question's own. The inner error is the
    /// tool's result.
    async fn named_pictures(
        &self,
        material: Option<&str>,
        tool: &str,
    ) -> Result<Result<NamedPictures, String>, CoachError> {
        let Some(raw) = material else {
            if self.question_pictures.is_empty() {
                return Ok(Err(error_result(
                    "This question has no pictures. Name a material for the pictures of its file.",
                )));
            }
            return Ok(Ok(NamedPictures {
                material: None,
                pictures: self.question_pictures.clone(),
            }));
        };
        let id = match named_material(raw) {
            Ok(id) => id,
            Err(refusal) => return Ok(Err(refusal)),
        };
        let titles = match self.notebook.material_titles().await {
            Ok(titles) => titles,
            Err(error) => return map_store_error(error, &self.turn_id, tool).map(Err),
        };
        let Some(title) = titles.get(&id) else {
            return Ok(Err(error_result(&no_material_line(&id))));
        };
        let info = match self.files.summary(id.clone(), self.cancellation).await {
            Ok(Some(info)) => info,
            Ok(None) => return Ok(Err(error_result(&no_file_line(title)))),
            Err(error) => return map_files_error(error, &self.turn_id, tool).map(Err),
        };
        if info.pictures_missing {
            return Ok(Err(error_result(PICTURES_MISSING_LINE)));
        }
        match self
            .files
            .picture_states(id.clone(), self.cancellation)
            .await
        {
            Ok(pictures) if pictures.is_empty() => Ok(Err(error_result(
                "This material's file has no pictures. Only the pictures of a Word file are kept.",
            ))),
            Ok(pictures) => Ok(Ok(NamedPictures {
                material: Some(id),
                pictures,
            })),
            Err(error) => map_files_error(error, &self.turn_id, tool).map(Err),
        }
    }

    async fn read(
        &mut self,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let progress = |done: usize, of: usize| {
            PersonalActivity::with_text(
                PersonalActivitySource::ReadingPictures,
                Some(&format!("{done} / {of}")),
            )
        };
        on_activity(PersonalActivity::with_text(
            PersonalActivitySource::ReadingPictures,
            None,
        ));
        let args: ReadArgs = match tool_arguments(
            arguments,
            "expected { material?: string, pictures?: [integer from 1], \
                 again?: boolean }.",
        ) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        let mut named = match self
            .named_pictures(args.material.as_deref(), READ_PICTURE_POSITIONS)
            .await?
        {
            Ok(named) => named,
            Err(result) => return Ok(result),
        };
        let mut numbers = match args.pictures {
            Some(numbers) => numbers,
            None if named.material.is_none() => named
                .pictures
                .iter()
                .map(|picture| picture.number)
                .collect(),
            None => Vec::new(),
        };
        numbers.sort_unstable();
        numbers.dedup();
        if numbers.is_empty() || numbers.len() > MAX_PICTURES_PER_CALL {
            return Ok(error_result(&format!(
                "Invalid arguments: name 1 to {MAX_PICTURES_PER_CALL} pictures."
            )));
        }
        // Read before anything is sent: a notebook that cannot be read costs no picture.
        let lessons = match self.notebook.active_lesson_boards().await {
            Ok(lessons) => lessons,
            Err(error) => return map_store_error(error, &self.turn_id, READ_PICTURE_POSITIONS),
        };

        let mut unread: HashMap<u32, String> = HashMap::new();
        let mut queue: Vec<MaterialPicture> = named
            .pictures
            .iter()
            .filter(|picture| {
                numbers.contains(&picture.number)
                    && picture.photo_id.is_some()
                    && (args.again || picture.reading.is_none())
            })
            .cloned()
            .collect();
        for picture in queue.split_off(queue.len().min(self.sends_left)) {
            unread.insert(
                picture.number,
                format!(
                    "at most {MAX_PICTURES_PER_TURN} pictures are read per answer; read it in the \
                     next one"
                ),
            );
        }
        let total = queue.len();
        let mut queue = queue.into_iter();
        let mut running = FuturesUnordered::new();
        let mut stopped: Option<&'static str> = None;
        let mut failures = 0;
        let mut done = 0;
        loop {
            while stopped.is_none() && running.len() < MAX_PARALLEL_READS {
                let Some(picture) = queue.next() else { break };
                self.sends_left -= 1;
                running.push(read_one(
                    self.backend,
                    self.model,
                    self.effort,
                    &self.files,
                    self.question,
                    named.material.as_deref(),
                    picture,
                    self.cancellation,
                ));
            }
            let Some((picture, outcome)) = running.next().await else {
                break;
            };
            done += 1;
            on_activity(progress(done, total));
            let reading = match outcome {
                Ok(reading) => reading,
                Err(ReadFailure::FileChanged) => return Ok(error_result(FILE_CHANGED)),
                Err(ReadFailure::Store(error)) => {
                    return map_files_error(error, &self.turn_id, READ_PICTURE_POSITIONS)
                }
                Err(ReadFailure::Model(error)) => {
                    let Some(reason) = unread_reason(error) else {
                        return Err(error);
                    };
                    unread.insert(picture.number, reason.to_owned());
                    failures += 1;
                    if matches!(
                        error,
                        CoachError::RateLimited | CoachError::ProviderOverloaded
                    ) || failures >= MAX_FAILURES_IN_A_ROW
                    {
                        stopped = Some(reason);
                    }
                    continue;
                }
            };
            failures = 0;
            // A second reading that is no better does not take back the boards of the first.
            if picture
                .reading
                .as_ref()
                .is_some_and(|earlier| !reading.replaces(earlier))
            {
                unread.insert(picture.number, "the new one was no better".to_owned());
                continue;
            }
            match (&named.material, picture.photo_id) {
                (Some(material), Some(photo)) => {
                    match self
                        .files
                        .store_picture_reading(
                            material.clone(),
                            (picture.number, photo),
                            &reading,
                            self.cancellation,
                        )
                        .await
                    {
                        Ok(true) => {}
                        Ok(false) => return Ok(error_result(FILE_CHANGED)),
                        Err(error) => {
                            return map_files_error(error, &self.turn_id, READ_PICTURE_POSITIONS)
                        }
                    }
                }
                _ => set_reading(&mut self.question_pictures, picture.number, &reading),
            }
            set_reading(&mut named.pictures, picture.number, &reading);
        }
        // What was never sent because the reading stopped.
        if let Some(reason) = stopped {
            for picture in queue {
                unread.insert(picture.number, reason.to_owned());
            }
        }

        let mut body = String::new();
        let mut left_out = Vec::new();
        for number in numbers {
            let picture = named
                .pictures
                .iter()
                .find(|picture| picture.number == number);
            let block = picture_block(
                number,
                picture,
                unread.get(&number).map(String::as_str),
                &lessons,
            );
            if body.len() + block.len() > MAX_TOOL_RESULT_BYTES - RESULT_TAIL_ROOM {
                left_out.push(number);
                continue;
            }
            body.push_str(&block);
        }
        let tail = (!left_out.is_empty()).then(|| {
            format!(
                "Left out for space: pictures {}. Ask for them again; what was read is stored.",
                ranges(&left_out)
            )
        });
        Ok(bound_tool_result_with_tail(
            READ_RESULT_TAG,
            body.trim_end(),
            tail.as_deref(),
        ))
    }

    async fn write(
        &self,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let args: WriteArgs = match tool_arguments(
            arguments,
            "expected { material?: string, lessons: [{ title, text, \
                 board | picture, side_to_move?, fen?, line?, group?, source?, orientation?, \
                 another? }] }.",
        ) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        if args.lessons.is_empty() || args.lessons.len() > MAX_LESSONS_PER_CALL {
            return Ok(error_result(&format!(
                "Give 1 to {MAX_LESSONS_PER_CALL} lessons per call."
            )));
        }
        on_activity(PersonalActivity::noting(None));
        let named = match self
            .named_pictures(args.material.as_deref(), WRITE_LESSONS)
            .await?
        {
            Ok(named) => named,
            Err(result) => return Ok(result),
        };
        let mut lessons = match self.notebook.active_lesson_boards().await {
            Ok(lessons) => lessons,
            Err(error) => return map_store_error(error, &self.turn_id, WRITE_LESSONS),
        };
        let total = args.lessons.len();
        let mut saved = 0;
        let mut lines = Vec::with_capacity(total);
        let mut stopped = false;
        for (index, raw) in args.lessons.into_iter().enumerate() {
            // A stopped turn writes nothing more, also between the lessons of one call.
            if self.cancellation.is_cancelled() {
                return Err(CoachError::Cancelled);
            }
            let name = index + 1;
            if stopped {
                lines.push(format!("{name}. Not attempted."));
                continue;
            }
            match self
                .write_one(raw, &named, &mut lessons, on_activity)
                .await?
            {
                ItemOutcome::Saved(line) => {
                    saved += 1;
                    lines.push(format!("{name}. Saved, {line}"));
                }
                ItemOutcome::Refused(reason) => lines.push(format!("{name}. Refused: {reason}")),
                ItemOutcome::Stopped(reason) => {
                    stopped = true;
                    lines.push(format!("{name}. Not saved: {reason}"));
                }
            }
        }
        let mut body = format!("Saved {saved} of {total} lessons.\n{}", lines.join("\n"));
        if named.material.is_some() {
            if let Some(line) = pictures_line(&named.pictures, &lessons) {
                body.push_str(&format!("\n{line}"));
            }
        }
        Ok(bound_tool_result(WRITE_RESULT_TAG, &body))
    }

    /// Checks and saves one lesson; a saved one joins `lessons`, so the next of the call is
    /// compared with it too.
    async fn write_one(
        &self,
        raw: Value,
        named: &NamedPictures,
        lessons: &mut Vec<LessonBoards>,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<ItemOutcome, CoachError> {
        let lesson: LessonArg = match parse_value(raw) {
            Ok(lesson) => lesson,
            Err(reason) => return Ok(ItemOutcome::Refused(format!("not a lesson: {reason}."))),
        };
        let checked = match check_lesson(&lesson, &named.pictures, lessons) {
            Ok(checked) => checked,
            Err(reason) => return Ok(ItemOutcome::Refused(reason)),
        };
        on_activity(PersonalActivity::noting(Some(&checked.title)));
        // The picture first: a lesson never names one that is not stored, and a picture without a
        // lesson goes with the photo store's sweep.
        let data = match picture_data(
            &self.files,
            self.question,
            named.material.as_deref(),
            checked.picture,
            self.cancellation,
        )
        .await
        {
            Ok(Some(data)) => data,
            Ok(None) => return Ok(ItemOutcome::Refused(FILE_CHANGED.to_owned())),
            Err(error) => {
                map_files_error(error, &self.turn_id, WRITE_LESSONS)?;
                return Ok(ItemOutcome::Stopped(
                    "the store of attached files could not be read.".to_owned(),
                ));
            }
        };
        let stored = match &self.photos {
            Some(photos) => store_photo(Arc::clone(photos), data).await,
            None => Err(PhotoStoreError::Storage),
        };
        let picture_id = match stored {
            Ok(id) => id,
            Err(PhotoStoreError::Cancelled) => return Err(CoachError::Cancelled),
            Err(PhotoStoreError::InvalidInput | PhotoStoreError::Storage) => {
                return Ok(ItemOutcome::Refused(
                    "its picture could not be stored on this computer.".to_owned(),
                ))
            }
        };
        match self
            .notebook
            .coach_write_entry(CoachWriteEntryInput {
                turn_id: self.turn_id.clone(),
                kind: NotebookEntryKind::Lesson,
                title: lesson.title,
                body: lesson.text,
                group: lesson.group,
                when_to_use: None,
                lesson: CoachLessonFields {
                    source: lesson.source,
                    position_fen: checked.position,
                    orientation: checked.orientation,
                    line_san: checked.line_san,
                    picture_id: Some(picture_id),
                    ..CoachLessonFields::default()
                },
            })
            .await
        {
            Ok(CoachWrittenEntry { entry, change_id }) => {
                let from = match &entry.position_fen {
                    Some(fen) => format!("position {fen}"),
                    None => format!(
                        "picture {} and text, without a position",
                        checked.picture.number
                    ),
                };
                let line = format!(
                    "change_id {change_id}: [{}] \"{}\", {from}.",
                    entry.id, entry.title
                );
                lessons.push(LessonBoards {
                    positions: entry
                        .position_fen
                        .as_deref()
                        .map(|fen| lesson_line_positions(fen, &entry.line_san))
                        .unwrap_or_default(),
                    id: entry.id,
                    title: entry.title,
                    position_fen: entry.position_fen,
                    picture_id: entry.picture_id,
                });
                Ok(ItemOutcome::Saved(line))
            }
            Err(NotebookError::Cancelled) => Err(CoachError::Cancelled),
            Err(NotebookError::InvalidInput) => Ok(ItemOutcome::Refused(
                "a field exceeds the notebook's bounds.".to_owned(),
            )),
            Err(NotebookError::Full) => Ok(ItemOutcome::Stopped(format!(
                "at most {MAX_COACH_LESSONS_PER_TURN} new lessons are saved per answer, or the \
                 notebook is full."
            ))),
            Err(error) => {
                log::warn!(
                    "personal_coach: write_lessons stopped (turn_id={}): {error:?}",
                    self.turn_id
                );
                Ok(ItemOutcome::Stopped(
                    "the notebook could not be written.".to_owned(),
                ))
            }
        }
    }
}

/// Said wherever the pictures of a file attached before pictures were kept are asked for.
pub(crate) const PICTURES_MISSING_LINE: &str = "The pictures of this file are not kept, because \
it was attached before Studio kept pictures. The player has to attach it again with \"Replace \
file…\" in the Materials view; then you can read them.";

enum ItemOutcome {
    Saved(String),
    /// Only this lesson was not saved.
    Refused(String),
    /// A store takes or gives nothing more; the call stops here.
    Stopped(String),
}

enum ReadFailure {
    Model(CoachError),
    Store(MaterialStoreError),
    FileChanged,
}

fn set_reading(pictures: &mut [MaterialPicture], number: u32, reading: &PictureReading) {
    if let Some(picture) = pictures.iter_mut().find(|picture| picture.number == number) {
        picture.reading = Some(reading.clone());
    }
}

/// The JPEG data URL of one kept picture; `None` when the file was replaced meanwhile.
async fn picture_data(
    files: &MaterialFileStore,
    question: &[String],
    material: Option<&str>,
    picture: &MaterialPicture,
    cancellation: &CancellationToken,
) -> Result<Option<String>, MaterialStoreError> {
    let Some(material) = material else {
        return Ok(question.get(picture.number as usize - 1).cloned());
    };
    let Some(photo) = picture.photo_id.clone() else {
        return Ok(None);
    };
    Ok(files
        .picture_bytes(material.to_owned(), photo, cancellation)
        .await?
        .map(|bytes| encode_jpeg_data_url(&bytes)))
}

#[allow(clippy::too_many_arguments)]
async fn read_one(
    backend: &dyn ModelBackend,
    model: &str,
    effort: Option<&str>,
    files: &MaterialFileStore,
    question: &[String],
    material: Option<&str>,
    picture: MaterialPicture,
    cancellation: &CancellationToken,
) -> (MaterialPicture, Result<PictureReading, ReadFailure>) {
    let data = match picture_data(files, question, material, &picture, cancellation).await {
        Ok(Some(data)) => data,
        Ok(None) => return (picture, Err(ReadFailure::FileChanged)),
        Err(error) => return (picture, Err(ReadFailure::Store(error))),
    };
    let reading = read_picture_boards(backend, model, effort, data, cancellation)
        .await
        .map_err(ReadFailure::Model);
    (picture, reading)
}

/// What a reading's result says about one named picture.
fn picture_block(
    number: u32,
    picture: Option<&MaterialPicture>,
    unread: Option<&str>,
    lessons: &[LessonBoards],
) -> String {
    let Some(picture) = picture else {
        return format!("Picture {number}: there is no such picture.\n");
    };
    let Some(photo) = picture.photo_id.as_deref() else {
        return format!("Picture {number}: it could not be kept from the file.\n");
    };
    let boards = match &picture.reading {
        // Said of the whole picture.
        None | Some(PictureReading::Unreadable) => Vec::new(),
        Some(reading) => reading.boards(),
    };
    let mut block = match (&picture.reading, unread) {
        (None, reason) => format!(
            "Picture {number}: not read yet ({}).\n",
            reason.unwrap_or("it was not sent")
        ),
        (Some(PictureReading::Unreadable), _) => {
            format!("Picture {number}: its position could not be read.\n")
        }
        (Some(_), _) if boards.is_empty() => format!("Picture {number}: no board.\n"),
        (Some(_), _) => format!("Picture {number}:\n"),
    };
    if let (Some(_), Some(reason)) = (&picture.reading, unread) {
        block.push_str(&format!(
            "- not replaced by a new reading ({reason}); the earlier reading holds\n"
        ));
    }
    for (at, board) in (1..).zip(&boards) {
        let Some(board) = board else {
            block.push_str(&format!(
                "- board {number}.{at}: its position could not be read\n"
            ));
            continue;
        };
        block.push_str(&format!(
            "- board {number}.{at}: {} ({} at the bottom; {})\n",
            board.fen,
            match board.bottom {
                BoardOrientation::White => "White",
                BoardOrientation::Black => "Black",
            },
            if board.side_certain {
                "the picture shows who is to move"
            } else {
                "who is to move is not shown"
            }
        ));
    }
    let mut named = Vec::new();
    for lesson in lessons {
        let at = (1..)
            .zip(&boards)
            .find_map(|(at, board)| Some((at, shows_placement(lesson, &(*board)?.fen)?)));
        let has_picture = lesson.picture_id.as_deref() == Some(photo);
        let what = match at {
            Some((board, fen)) => format!(
                "has {}board {number}.{board}{}: {fen}",
                if has_picture { "this picture and " } else { "" },
                if lesson.positions.first().is_some_and(|first| first == fen) {
                    ""
                } else {
                    " on its line"
                }
            ),
            None if has_picture => match &lesson.position_fen {
                Some(fen) => format!("has this picture, with another position: {fen}"),
                None => "has this picture, without a position".to_owned(),
            },
            None => continue,
        };
        named.push(format!(
            "- lesson [{}] \"{}\" {what}\n",
            lesson.id, lesson.title
        ));
    }
    let more = named.len().saturating_sub(MAX_LESSONS_NAMED);
    block.extend(named.into_iter().take(MAX_LESSONS_NAMED));
    if more > 0 {
        block.push_str(&format!("- and {more} more lessons with it\n"));
    }
    block
}

/// A lesson whose every field was checked.
struct CheckedLesson<'a> {
    title: String,
    picture: &'a MaterialPicture,
    position: Option<String>,
    orientation: Option<BoardOrientation>,
    line_san: Vec<String>,
}

/// The kept picture with `number`, or why there is none.
fn kept_picture(pictures: &[MaterialPicture], number: u32) -> Result<&MaterialPicture, String> {
    let picture = pictures
        .iter()
        .find(|picture| picture.number == number)
        .ok_or_else(|| format!("there is no picture {number}."))?;
    if picture.photo_id.is_none() {
        return Err(format!("picture {number} could not be kept from the file."));
    }
    Ok(picture)
}

/// Checks one lesson against the pictures' readings and the player's active lessons.
fn check_lesson<'a>(
    lesson: &LessonArg,
    pictures: &'a [MaterialPicture],
    lessons: &[LessonBoards],
) -> Result<CheckedLesson<'a>, String> {
    let title = validate_note_fields(&lesson.title, &lesson.text, lesson.group.as_deref())?;
    let reference = match (&lesson.board, lesson.picture) {
        (Some(board), None) => board,
        (None, Some(number)) => {
            if lesson.side_to_move.is_some()
                || lesson.fen.is_some()
                || lesson.orientation.is_some()
                || lesson
                    .line
                    .as_deref()
                    .is_some_and(|line| !line.trim().is_empty())
            {
                return Err(
                    "a lesson from a picture alone has no position, so it takes no side_to_move, \
                     fen, line or orientation."
                        .to_owned(),
                );
            }
            let picture = kept_picture(pictures, number)?;
            let (Some(photo), Some(reading)) = (&picture.photo_id, &picture.reading) else {
                return Err(format!(
                    "picture {number} is not read yet; read it with {READ_PICTURE_POSITIONS} \
                     first."
                ));
            };
            if reading.boards().is_empty() {
                return Err(format!("picture {number} shows no board."));
            }
            if let Some(existing) = PictureCoverage::new(photo, reading, lessons).taken_by() {
                return Err(format!(
                    "the lesson \"{}\" [{}] already has this picture.",
                    existing.title, existing.id
                ));
            }
            return Ok(CheckedLesson {
                title,
                picture,
                position: None,
                orientation: None,
                line_san: Vec::new(),
            });
        }
        _ => return Err("give exactly one of board and picture.".to_owned()),
    };
    let (number, board) =
        board_reference(reference).ok_or("a board's reference looks like \"18.1\".")?;
    let picture = kept_picture(pictures, number)?;
    let boards = picture
        .reading
        .as_ref()
        .map(PictureReading::boards)
        .unwrap_or_default();
    let board = board
        .checked_sub(1)
        .and_then(|index| boards.get(index).copied())
        .ok_or_else(|| {
            format!(
                "there is no board {reference}; read picture {number} with \
                 {READ_PICTURE_POSITIONS} first."
            )
        })?
        .ok_or_else(|| {
            format!(
                "the position of board {reference} could not be read; save it with picture \
                 {number} alone."
            )
        })?;
    let position = lesson_position(board, lesson.side_to_move.as_deref(), lesson.fen.as_deref())?;
    let line_san = replay_lesson_line(&position, &parse_line_tokens(lesson.line.as_deref())?)?;
    if !lesson.another {
        if let Some(existing) = lessons.iter().find(|existing| {
            existing
                .positions
                .iter()
                .any(|other| board_state(other) == board_state(&position))
        }) {
            return Err(format!(
                "the lesson \"{}\" [{}] already has this position. Set another only when the \
                 player wants a second one.",
                existing.title, existing.id
            ));
        }
    }
    Ok(CheckedLesson {
        title,
        picture,
        orientation: Some(
            parse_orientation(lesson.orientation.as_deref())?.unwrap_or(board.bottom),
        ),
        position: Some(position),
        line_san,
    })
}

#[cfg(test)]
mod tests {
    use std::{
        collections::VecDeque,
        sync::{
            atomic::{AtomicI64, AtomicUsize, Ordering},
            Mutex,
        },
        time::Duration,
    };

    use async_trait::async_trait;
    use chrono::NaiveDate;

    use super::*;
    use crate::{
        coach::{
            backend::{Message, Round, RoundFailure, RoundRequest, TextSink},
            driver::TurnOutcome,
            game_note_tools::UNDO_CHANGES,
            material_parts::{MaterialFileKind, MaterialPart, MaterialText},
            model_loop::ProgressSink,
            notebook::{
                CreateNotebookEntryInput, CreateTrainingMaterialInput, NotebookEntry, MAX_ENTRIES,
            },
            personal::{run_turn_with_board_tools, tests::base_request, TurnContext},
            personal_briefing::ATTACHED_FILES_UNREADABLE_LINE,
            personal_materials::MATERIAL_CONTENTS,
            picture_position::MAX_BOARDS_PER_PICTURE,
            review_cache::ReviewCache,
            scoresheet_photo::tests::make_rgb_jpeg,
            scoresheet_photo_store::photo_dir_opener_for_test,
        },
        infra::path_authority::AppDataDir,
    };

    const ITALIAN: &str = "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3";
    const ROOKS: &str = "4k3/8/8/8/8/8/3R4/4K2R w K - 0 1";
    const PAWNS: &str = "4k3/pppp4/8/8/8/8/PPPP4/4K3 w - - 0 1";

    /// Answers a picture by its own script, so the order in which parallel reads arrive does not
    /// matter, and the turn's other rounds by the turn's script.
    #[derive(Default)]
    struct PictureBackend {
        turn: Mutex<VecDeque<Round>>,
        turn_messages: Mutex<Vec<Vec<Message>>>,
        pictures: Mutex<HashMap<String, VecDeque<Result<String, CoachError>>>>,
        sent: Mutex<Vec<String>>,
        running: AtomicUsize,
        most_running: AtomicUsize,
        cancel: Option<CancellationToken>,
        /// Replaces this material's file while a picture is read.
        replace: Mutex<Option<(Arc<MaterialFileStore>, String)>>,
    }

    impl PictureBackend {
        fn answer(&self, jpeg: &[u8], replies: Vec<Result<String, CoachError>>) {
            self.pictures
                .lock()
                .unwrap()
                .insert(encode_jpeg_data_url(jpeg), replies.into());
        }

        fn sent(&self) -> usize {
            self.sent.lock().unwrap().len()
        }

        fn call(&self, name: &str, arguments: Value) -> &Self {
            self.turn.lock().unwrap().push_back(Round {
                tool_calls: vec![tool_call(name, arguments)],
                ..Round::default()
            });
            self
        }

        fn end(&self) {
            self.turn.lock().unwrap().push_back(Round {
                text: "Done.".into(),
                ..Round::default()
            });
        }

        /// The results of the turn's tool calls, from its last request.
        fn results(&self) -> Vec<String> {
            self.turn_messages
                .lock()
                .unwrap()
                .last()
                .unwrap()
                .iter()
                .filter_map(|message| match message {
                    Message::ToolResult { content, .. } => Some(content.clone()),
                    _ => None,
                })
                .collect()
        }
    }

    #[async_trait]
    impl ModelBackend for PictureBackend {
        async fn round(
            &self,
            request: RoundRequest<'_>,
            _on_text: &mut TextSink<'_>,
            _cancellation: &CancellationToken,
        ) -> Result<Round, RoundFailure> {
            let reading = request.system.starts_with("You read the chess boards");
            let picture = request.messages.iter().find_map(|message| match message {
                Message::UserWithImages { images, .. } if reading => images.first().cloned(),
                _ => None,
            });
            let Some(picture) = picture else {
                self.turn_messages
                    .lock()
                    .unwrap()
                    .push(request.messages.to_vec());
                return Ok(self.turn.lock().unwrap().pop_front().expect("a round"));
            };
            assert_eq!(request.model, "gpt-test");
            assert!(request.tools.is_empty());
            let running = self.running.fetch_add(1, Ordering::SeqCst) + 1;
            self.most_running.fetch_max(running, Ordering::SeqCst);
            tokio::time::sleep(Duration::from_millis(2)).await;
            self.running.fetch_sub(1, Ordering::SeqCst);
            if let Some(cancel) = &self.cancel {
                cancel.cancel();
                return Err(RoundFailure::new(CoachError::Cancelled));
            }
            let replace = self.replace.lock().unwrap().take();
            if let Some((files, id)) = replace {
                attach(&files, &id, vec![Some(jpeg(9))]).await;
            }
            self.sent.lock().unwrap().push(picture.clone());
            let reply = self
                .pictures
                .lock()
                .unwrap()
                .get_mut(&picture)
                .and_then(VecDeque::pop_front)
                .expect("a reply for the picture");
            reply
                .map(|text| Round {
                    text,
                    ..Round::default()
                })
                .map_err(RoundFailure::new)
        }
    }

    struct Silent;

    impl ProgressSink<PersonalActivity> for Silent {
        fn text(&mut self, _delta: &str) {}
        fn reset(&mut self) {}
        fn tool(&mut self, _activity: PersonalActivity) {}
    }

    fn tool_call(name: &str, arguments: Value) -> ToolCall {
        ToolCall {
            id: "c".into(),
            name: name.into(),
            arguments: arguments.to_string(),
            extra_content: None,
        }
    }

    struct Fixture {
        dir: tempfile::TempDir,
        notebook: Arc<NotebookStore>,
        files: Arc<MaterialFileStore>,
        backend: PictureBackend,
        cancellation: CancellationToken,
    }

    fn fixture() -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let counter = Arc::new(AtomicI64::new(1_700_000_000_000));
        let clock = Arc::new(move || counter.fetch_add(1_000, Ordering::SeqCst));
        Fixture {
            notebook: NotebookStore::for_test(
                AppDataDir::for_test(dir.path()),
                true,
                MAX_ENTRIES,
                clock,
            ),
            files: MaterialFileStore::for_test(AppDataDir::for_test(dir.path())),
            dir,
            backend: PictureBackend::default(),
            cancellation: CancellationToken::new(),
        }
    }

    fn jpeg(tag: u8) -> Vec<u8> {
        // Far enough apart that the encoder keeps every tag's picture different.
        make_rgb_jpeg(16, 16, [tag * 5, 40, 80])
    }

    fn boards(list: &[(&str, &str, bool)]) -> Result<String, CoachError> {
        Ok(json!({
            "status": "boards",
            "boards": list.iter().map(|(fen, bottom, side_certain)| {
                json!({ "fen": fen, "bottom": bottom, "side_certain": side_certain })
            }).collect::<Vec<_>>()
        })
        .to_string())
    }

    fn one(fen: &str) -> Vec<Result<String, CoachError>> {
        vec![boards(&[(fen, "white", true)])]
    }

    fn no_board() -> Vec<Result<String, CoachError>> {
        vec![Ok(json!({ "status": "no_board" }).to_string())]
    }

    fn unreadable() -> Vec<Result<String, CoachError>> {
        vec![Ok("I cannot tell.".to_owned()); 3]
    }

    async fn attach(files: &MaterialFileStore, id: &str, pictures: Vec<Option<Vec<u8>>>) {
        let text: String = (1..=pictures.len().max(1))
            .map(|number| format!("{number}...Se5 [picture {number}]\n"))
            .collect();
        files
            .store_file(
                id.to_owned(),
                "training.docx".into(),
                100,
                MaterialText {
                    kind: MaterialFileKind::Word,
                    parts: vec![MaterialPart {
                        label: "Middlegame".into(),
                        level: 1,
                        page_from: None,
                        page_to: None,
                        text,
                        line_continues: false,
                    }],
                    cut: false,
                    unreadable_pages: 0,
                    pictures,
                },
            )
            .await
            .unwrap();
    }

    impl Fixture {
        async fn material(&self) -> String {
            self.notebook
                .create_material(CreateTrainingMaterialInput {
                    title: "Middlegame".into(),
                    kind: None,
                    area_id: None,
                    location: None,
                    note: String::new(),
                    source: None,
                    series: None,
                    status: None,
                })
                .await
                .unwrap()
                .id
        }

        /// A material whose file has a picture per reading, numbered from 1.
        async fn document(&self, readings: Vec<Vec<Result<String, CoachError>>>) -> String {
            let id = self.material().await;
            let mut pictures = Vec::new();
            for (tag, replies) in (1..).zip(readings) {
                self.backend.answer(&jpeg(tag), replies);
                pictures.push(Some(jpeg(tag)));
            }
            attach(&self.files, &id, pictures).await;
            id
        }

        fn tools<'a>(&'a self, question: &'a [String]) -> PictureLessonTools<'a> {
            PictureLessonTools::new(
                &self.backend,
                "gpt-test",
                None,
                Arc::clone(&self.files),
                Arc::clone(&self.notebook),
                "turn-1".into(),
                question,
                Some(photo_dir_opener_for_test(self.dir.path())),
                &self.cancellation,
            )
        }

        async fn lessons(&self) -> Vec<NotebookEntry> {
            let mut entries = Vec::new();
            for lesson in self.notebook.active_lesson_boards().await.unwrap() {
                entries.push(self.notebook.get_entry(lesson.id).await.unwrap().unwrap());
            }
            entries
        }

        async fn progress(&self, material: &str) -> String {
            pictures_line(
                &self
                    .files
                    .picture_states(material.to_owned(), &self.cancellation)
                    .await
                    .unwrap(),
                &self.notebook.active_lesson_boards().await.unwrap(),
            )
            .unwrap()
        }

        async fn player_lesson(&self, fen: &str, line: &[&str]) -> NotebookEntry {
            self.notebook
                .create_entry(CreateNotebookEntryInput {
                    kind: NotebookEntryKind::Lesson,
                    title: "By hand".into(),
                    body: String::new(),
                    group: None,
                    source: None,
                    in_focus: false,
                    position_fen: Some(fen.into()),
                    orientation: Some(BoardOrientation::White),
                    line_san: line.iter().map(|san| (*san).to_owned()).collect(),
                    picture_id: None,
                    when_to_use: None,
                    ..Default::default()
                })
                .await
                .unwrap()
        }

        async fn run_turn(&self, turn: &str) -> Vec<String> {
            let context = TurnContext::default()
                .with_lesson_photos(photo_dir_opener_for_test(self.dir.path()));
            let outcome = run_turn_with_board_tools(
                turn,
                &self.backend,
                &self.notebook,
                &Arc::new(ReviewCache::new()),
                &self.files,
                &base_request("Make lessons from my document."),
                None,
                NaiveDate::from_ymd_opt(2026, 12, 16).unwrap(),
                &context,
                &mut Silent,
                &self.cancellation,
            )
            .await;
            assert!(matches!(outcome, TurnOutcome::Completed(_)), "{outcome:?}");
            self.backend.results()
        }
    }

    async fn call(
        tools: &mut PictureLessonTools<'_>,
        name: &str,
        arguments: Value,
    ) -> Result<String, CoachError> {
        tools
            .execute(&tool_call(name, arguments), &mut |_| {})
            .await
            .expect("one of the two tools")
    }

    async fn read(
        tools: &mut PictureLessonTools<'_>,
        material: &str,
        pictures: Value,
    ) -> Result<String, CoachError> {
        call(
            tools,
            READ_PICTURE_POSITIONS,
            json!({ "material": material, "pictures": pictures }),
        )
        .await
    }

    async fn write(tools: &mut PictureLessonTools<'_>, material: &str, lessons: Value) -> String {
        call(
            tools,
            WRITE_LESSONS,
            json!({ "material": material, "lessons": lessons }),
        )
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn a_document_becomes_lessons_is_continued_and_undone() {
        let f = fixture();
        f.player_lesson(PAWNS, &[]).await;
        let id = f
            .document(vec![
                vec![boards(&[(ITALIAN, "black", false)])],
                no_board(),
                one(PAWNS),
                unreadable(),
            ])
            .await;
        f.backend
            .call(MATERIAL_CONTENTS, json!({ "material": id }))
            .call(
                READ_PICTURE_POSITIONS,
                json!({ "material": id, "pictures": [1, 2, 3, 4, 9] }),
            )
            .call(
                WRITE_LESSONS,
                json!({ "material": id, "lessons": [
                    { "title": "Develop", "text": "Develop with a threat.", "board": "1.1",
                      "line": "Nf6 Ng5", "group": "Openings", "source": "Training, Middlegame" },
                    { "title": "Pawns", "text": "t", "board": "3.1" },
                    { "title": "Unclear", "text": "The picture is blurred.", "picture": 4 },
                    { "title": "Chart", "text": "t", "picture": 2 }
                ] }),
            )
            .end();
        let results = f.run_turn("turn-1").await;
        assert!(results[0].contains("4 pictures"), "{}", results[0]);
        assert!(results[0].contains("Not read yet: 1–4."), "{}", results[0]);
        assert!(
            results[1].contains(&format!(
                "- board 1.1: {ITALIAN} (Black at the bottom; who is to move is not shown)"
            )),
            "{}",
            results[1]
        );
        assert!(results[1].contains("Picture 2: no board."));
        assert!(results[1].contains("\"By hand\" has board 3.1: 4k3/pppp4"));
        assert!(results[1].contains("Picture 4: its position could not be read."));
        assert!(results[1].contains("Picture 9: there is no such picture."));
        let written = &results[2];
        assert!(written.contains("Saved 2 of 4 lessons."), "{written}");
        assert!(written.contains("2. Refused: the lesson \"By hand\""));
        assert!(written.contains("4. Refused: picture 2 shows no board."));
        assert!(written.contains("Boards still without a lesson: 3."));
        assert!(written.contains("Done, with a lesson for every board: 1, 4."));
        let changes = f.notebook.list_coach_changes(None).await.unwrap();
        for (line, title) in [("1. Saved", "Develop"), ("3. Saved", "Unclear")] {
            let change = changes.iter().find(|c| c.entry_title == title).unwrap();
            let saved = format!("{line}, change_id {}: [{}] ", change.id, change.entry_id);
            assert!(written.contains(&saved), "{written}");
        }
        // One request each for the two boards and the chart, three for the refused replies.
        assert_eq!(f.backend.sent(), 6);

        let lessons = f.lessons().await;
        assert_eq!(lessons.len(), 3);
        let clear = &lessons[1];
        assert_eq!(clear.position_fen.as_deref(), Some(ITALIAN));
        assert_eq!(clear.orientation, Some(BoardOrientation::Black));
        assert_eq!(clear.line_san, ["Nf6", "Ng5"]);
        assert_eq!(clear.group.as_deref(), Some("Openings"));
        assert_eq!(clear.source.as_deref(), Some("Training, Middlegame"));
        assert_eq!(clear.picture_id, Some(photo_id(&jpeg(1))));
        let doubtful = &lessons[2];
        assert_eq!(doubtful.position_fen, None);
        assert_eq!(doubtful.picture_id, Some(photo_id(&jpeg(4))));
        for lesson in [clear, doubtful] {
            let stored = f
                .dir
                .path()
                .join("scoresheet-photos")
                .join(lesson.picture_id.as_ref().unwrap());
            assert!(stored.is_file());
        }

        // "Continue": the stored readings answer, and nothing is sent again.
        f.backend
            .call(MATERIAL_CONTENTS, json!({ "material": id }))
            .call(
                READ_PICTURE_POSITIONS,
                json!({ "material": id, "pictures": [1, 3, 4] }),
            )
            .call(UNDO_CHANGES, json!({ "last_answer": true }))
            .end();
        let results = f.run_turn("turn-2").await;
        assert!(results[0].contains("Done, with a lesson for every board: 1, 4."));
        assert!(results[1].contains("\"Develop\" has this picture and board 1.1"));
        assert!(results[1].contains("\"Unclear\" has this picture, without a position"));
        assert_eq!(f.backend.sent(), 6);
        // The undo took the whole first answer back.
        assert_eq!(f.lessons().await.len(), 1, "{}", results[2]);
        assert!(f.progress(&id).await.contains(
            "Boards still without a lesson: 1, 3. Could not be read, without a lesson: 4."
        ));
    }

    #[tokio::test]
    async fn a_pictures_two_boards_of_the_question_are_read_and_saved() {
        let f = fixture();
        f.backend.answer(
            &jpeg(1),
            vec![boards(&[(ITALIAN, "white", true), (ROOKS, "black", true)])],
        );
        let question = vec![encode_jpeg_data_url(&jpeg(1))];
        let mut tools = f.tools(&question);
        let result = call(&mut tools, READ_PICTURE_POSITIONS, json!({}))
            .await
            .unwrap();
        assert!(
            result.contains("board 1.1") && result.contains("board 1.2"),
            "{result}"
        );
        let result = call(
            &mut tools,
            WRITE_LESSONS,
            json!({ "lessons": [
                { "title": "First", "text": "", "board": "1.1" },
                { "title": "Second", "text": "", "board": "1.2" },
                { "title": "Third", "text": "", "board": "1.3" }
            ] }),
        )
        .await
        .unwrap();
        assert!(result.contains("Saved 2 of 3 lessons."), "{result}");
        assert!(result.contains("there is no board 1.3"));
        let lessons = f.lessons().await;
        assert_eq!(lessons[0].position_fen.as_deref(), Some(ITALIAN));
        assert_eq!(lessons[1].position_fen.as_deref(), Some(ROOKS));
        assert_eq!(lessons[1].orientation, Some(BoardOrientation::Black));
        // Both carry the original picture.
        assert!(lessons
            .iter()
            .all(|lesson| lesson.picture_id == Some(photo_id(&jpeg(1)))));
        // A second reading of the same answer is not sent again.
        call(
            &mut tools,
            READ_PICTURE_POSITIONS,
            json!({ "pictures": [1] }),
        )
        .await
        .unwrap();
        assert_eq!(f.backend.sent(), 1);
        // Without a picture the question has nothing to read.
        let mut none = f.tools(&[]);
        assert!(call(&mut none, READ_PICTURE_POSITIONS, json!({}))
            .await
            .unwrap()
            .contains("This question has no pictures."));
    }

    #[tokio::test]
    async fn a_lesson_starts_at_the_board_or_one_legal_move_before_it() {
        let f = fixture();
        let after_castling = "4k3/8/8/8/8/8/3R4/5RK1 b - - 0 1";
        let id = f
            .document(vec![one(ITALIAN), one(after_castling), one(PAWNS)])
            .await;
        let mut tools = f.tools(&[]);
        read(&mut tools, &id, json!([1, 2, 3])).await.unwrap();
        let before = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3";
        let two_before = "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2";
        let before_castling = "4k3/8/8/8/8/8/3R4/4K2R w K - 0 1";
        let result = write(
            &mut tools,
            &id,
            json!([
                { "title": "Too far", "text": "", "board": "1.1", "fen": two_before },
                { "title": "Italian", "text": "", "board": "1.1", "fen": before, "line": "Bc4 Bc5" },
                { "title": "Castle", "text": "", "board": "2.1", "fen": before_castling, "line": "O-O" },
                { "title": "Illegal", "text": "", "board": "3.1", "line": "Dd4" },
                { "title": "Both", "text": "", "board": "3.1", "fen": PAWNS, "side_to_move": "black" },
                { "title": "Black to move", "text": "", "board": "3.1", "side_to_move": "black", "line": "a5" },
                { "title": 5 },
                { "title": "Neither", "text": "" }
            ]),
        )
        .await;
        assert!(result.contains("Saved 3 of 8 lessons."), "{result}");
        assert!(result.contains("1. Refused: The fen is neither the board's position nor"));
        assert!(result.contains("4. Refused: Illegal move 1"));
        assert!(result.contains("5. Refused: Give side_to_move or fen, not both."));
        assert!(result.contains("7. Refused: not a lesson"));
        assert!(result.contains("8. Refused: give exactly one of board and picture."));
        // A lesson that starts before the board still covers it on its line.
        assert!(
            result.contains("Done, with a lesson for every board: 1–3."),
            "{result}"
        );
        let lessons = f.lessons().await;
        assert_eq!(lessons[0].position_fen.as_deref(), Some(before));
        assert_eq!(lessons[1].position_fen.as_deref(), Some(before_castling));
        assert_eq!(lessons[1].line_san, ["O-O"]);
        assert_eq!(
            lessons[2].position_fen.as_deref(),
            Some("4k3/pppp4/8/8/8/8/PPPP4/4K3 b - - 0 1")
        );
    }

    #[test]
    fn a_fen_may_add_to_the_boards_placement_what_a_picture_cannot_show() {
        let board = PictureBoard {
            fen: "r3k2r/8/8/8/8/8/8/R3K2R w - - 0 1".into(),
            bottom: BoardOrientation::White,
            side_certain: false,
        };
        let with_rights = "r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 20";
        assert_eq!(
            lesson_position(&board, None, Some(with_rights)).as_deref(),
            Ok(with_rights)
        );
        assert_eq!(
            lesson_position(&board, None, None).as_deref(),
            Ok(board.fen.as_str())
        );
        assert!(lesson_position(&board, Some("green"), None).is_err());
        assert!(lesson_position(&board, None, Some("not a fen")).is_err());
    }

    #[tokio::test]
    async fn only_the_same_board_state_is_a_duplicate() {
        let f = fixture();
        // The player's lesson reaches ITALIAN on its line, with Black to move.
        f.player_lesson(
            "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3",
            &["Bc4"],
        )
        .await;
        let id = f.document(vec![one(ITALIAN)]).await;
        let mut tools = f.tools(&[]);
        let reading = read(&mut tools, &id, json!([1])).await.unwrap();
        assert!(
            reading.contains(&format!("has board 1.1 on its line: {ITALIAN}")),
            "{reading}"
        );
        let result = write(
            &mut tools,
            &id,
            json!([
                { "title": "Same", "text": "", "board": "1.1" },
                { "title": "Other side", "text": "", "board": "1.1", "side_to_move": "white" },
                { "title": "Again", "text": "", "board": "1.1", "side_to_move": "white" },
                { "title": "Wanted", "text": "", "board": "1.1", "another": true }
            ]),
        )
        .await;
        assert!(result.contains("Saved 2 of 4 lessons."), "{result}");
        assert!(result.contains("1. Refused: the lesson \"By hand\""));
        // The next item meets the lesson saved just before it.
        assert!(result.contains("3. Refused: the lesson \"Other side\""));
    }

    #[tokio::test]
    async fn a_picture_is_done_only_with_a_lesson_per_board() {
        let f = fixture();
        let id = f
            .document(vec![vec![boards(&[
                (ITALIAN, "white", true),
                (ROOKS, "white", true),
            ])]])
            .await;
        let mut tools = f.tools(&[]);
        read(&mut tools, &id, json!([1])).await.unwrap();
        for lessons in [
            json!([{ "title": "A", "text": "", "board": "1.1" }]),
            json!([{ "title": "A2", "text": "", "board": "1.1", "another": true }]),
        ] {
            let result = write(&mut tools, &id, lessons).await;
            assert!(result.contains("Saved 1 of 1"), "{result}");
            assert!(
                result.contains("Boards still without a lesson: 1."),
                "{result}"
            );
        }
        let result = write(
            &mut tools,
            &id,
            json!([{ "title": "B", "text": "", "board": "1.2" }]),
        )
        .await;
        assert!(
            result.contains("Done, with a lesson for every board: 1."),
            "{result}"
        );
        // Archived lessons count for nothing.
        let second = f.lessons().await.pop().unwrap();
        f.notebook
            .set_entry_archived(second.id, true)
            .await
            .unwrap();
        assert!(f
            .progress(&id)
            .await
            .contains("Boards still without a lesson: 1."));
    }

    fn lesson(positions: &[&str]) -> LessonBoards {
        LessonBoards {
            id: "l".into(),
            title: "L".into(),
            position_fen: positions.first().map(|fen| (*fen).to_owned()),
            positions: positions.iter().map(|fen| (*fen).to_owned()).collect(),
            picture_id: None,
        }
    }

    #[test]
    fn one_lesson_covers_one_board_and_the_best_assignment_counts() {
        let board = |fen: &str| PictureBoard {
            fen: fen.into(),
            bottom: BoardOrientation::White,
            side_certain: true,
        };
        let both = lesson(&[ITALIAN, ROOKS]);
        let italian = lesson(&[ITALIAN]);
        let (first, second) = (board(ITALIAN), board(ROOKS));
        let boards = [&first, &second];
        assert_eq!(covered_boards(&boards, &[&both]), 1);
        // `both` is taken by the first board until `italian` frees it, in either order.
        assert_eq!(covered_boards(&boards, &[&both, &italian]), 2);
        assert_eq!(covered_boards(&boards, &[&italian, &both]), 2);
        assert_eq!(covered_boards(&boards, &[&italian, &italian]), 1);
        // Two boards with one placement need two lessons.
        let twins = [&second, &second];
        assert_eq!(covered_boards(&twins, &[&both]), 1);
        assert_eq!(covered_boards(&twins, &[&both, &both]), 2);
    }

    /// f-20261224-77: the good boards of a picture are saved beside one that could not be read,
    /// which gets its lesson from the picture alone.
    #[tokio::test]
    async fn a_partly_read_picture_gives_lessons_for_all_its_boards() {
        let f = fixture();
        let partly = || {
            boards(&[
                (ITALIAN, "white", true),
                ("8/pppp4/8/8/8/8/PPPP4/8 w - - 0 1", "white", true),
                (ROOKS, "white", true),
            ])
        };
        let mut replies = vec![partly(); 3];
        // Read again: two boards fewer in every reply.
        replies.extend(vec![
            boards(&[
                (PAWNS, "white", true),
                ("not a fen", "white", true)
            ]);
            3
        ]);
        let id = f.document(vec![replies]).await;
        let mut tools = f.tools(&[]);
        let result = read(&mut tools, &id, json!([1])).await.unwrap();
        for line in [
            &format!("- board 1.1: {ITALIAN} ("),
            "- board 1.2: its position could not be read\n",
            &format!("- board 1.3: {ROOKS} ("),
        ] {
            assert!(result.contains(line), "{result}");
        }
        let result = write(
            &mut tools,
            &id,
            json!([
                { "title": "A", "text": "", "board": "1.1" },
                { "title": "Skeleton", "text": "", "board": "1.2" },
                { "title": "C", "text": "", "board": "1.3" },
                { "title": "C2", "text": "", "board": "1.3", "another": true }
            ]),
        )
        .await;
        assert!(result.contains("Saved 3 of 4"), "{result}");
        assert!(
            result
                .contains("2. Refused: the position of board 1.2 could not be read; save it with"),
            "{result}"
        );
        // A second lesson of a read board does not stand for the one that could not be read.
        assert!(
            result.contains("Boards still without a lesson: 1."),
            "{result}"
        );
        let result = write(
            &mut tools,
            &id,
            json!([
                { "title": "Skeleton", "text": "", "picture": 1 },
                { "title": "Twice", "text": "", "picture": 1 }
            ]),
        )
        .await;
        assert!(result.contains("Saved 1 of 2"), "{result}");
        assert!(result.contains("2. Refused: the lesson \"Skeleton\""));
        assert!(
            result.contains("Done, with a lesson for every board: 1."),
            "{result}"
        );
        let result = call(
            &mut tools,
            READ_PICTURE_POSITIONS,
            json!({ "material": id, "pictures": [1], "again": true }),
        )
        .await
        .unwrap();
        assert!(result.contains(&format!("board 1.3: {ROOKS}")), "{result}");
        assert!(
            result.contains(
                "not replaced by a new reading (the new one was no better); the earlier reading holds"
            ),
            "{result}"
        );
        // Lessons are named by the board's number in the picture, the unread one counted.
        assert!(result.contains("\"C\" has this picture and board 1.3: "));
        assert!(result.contains("\"Skeleton\" has this picture, without a position"));
        assert_eq!(f.backend.sent(), 6);
    }

    #[tokio::test]
    async fn every_board_left_over_takes_one_lesson_from_the_picture_alone() {
        let f = fixture();
        let unread = ("not a fen", "white", true);
        let mut replies = unreadable();
        replies.extend(vec![boards(&[(ITALIAN, "white", true), unread]); 3]);
        let id = f.document(vec![replies]).await;
        let mut tools = f.tools(&[]);
        read(&mut tools, &id, json!([1])).await.unwrap();
        // A partly read picture takes the place of an unreadable one.
        let result = call(
            &mut tools,
            READ_PICTURE_POSITIONS,
            json!({ "material": id, "pictures": [1], "again": true }),
        )
        .await
        .unwrap();
        assert!(result.contains("- board 1.2: its position could not be read"));
        let alone = json!({ "title": "Alone", "text": "", "picture": 1 });
        let result = write(&mut tools, &id, json!([alone, alone, alone])).await;
        assert!(result.contains("Saved 2 of 3"), "{result}");
        assert!(result.contains("3. Refused: the lesson \"Alone\""));
    }

    /// f-20261224-77: a board that was read and does not fit its text is saved from the picture
    /// alone although the other boards have lessons with that picture.
    #[tokio::test]
    async fn a_doubtful_board_is_saved_beside_the_lessons_of_the_others() {
        let f = fixture();
        let id = f
            .document(vec![vec![boards(&[
                (ITALIAN, "white", true),
                (ROOKS, "white", true),
            ])]])
            .await;
        let mut tools = f.tools(&[]);
        read(&mut tools, &id, json!([1])).await.unwrap();
        let result = write(
            &mut tools,
            &id,
            json!([
                { "title": "A", "text": "", "board": "1.1" },
                { "title": "Doubtful", "text": "", "picture": 1 },
                { "title": "Twice", "text": "", "picture": 1 }
            ]),
        )
        .await;
        assert!(result.contains("Saved 2 of 3"), "{result}");
        assert!(result.contains("3. Refused: the lesson \"Doubtful\""));
        // A board that was read is done only with a lesson that shows it (d-20261216-14).
        assert!(result.contains("Boards still without a lesson: 1."));
        // With a lesson for every board nothing is left for the picture alone.
        let f = fixture();
        let mut tools = f.tools(&[]);
        let id = f.document(vec![one(PAWNS)]).await;
        read(&mut tools, &id, json!([1])).await.unwrap();
        let result = write(
            &mut tools,
            &id,
            json!([
                { "title": "P", "text": "", "board": "1.1" },
                { "title": "Again", "text": "", "picture": 1 }
            ]),
        )
        .await;
        assert!(result.contains("2. Refused: the lesson \"P\""), "{result}");
    }

    #[tokio::test]
    async fn a_second_reading_opens_a_doubtful_picture_and_never_loses_boards() {
        let f = fixture();
        let mut replies = unreadable();
        replies.extend(one(ROOKS));
        replies.extend(unreadable());
        let id = f.document(vec![replies]).await;
        let mut tools = f.tools(&[]);
        read(&mut tools, &id, json!([1])).await.unwrap();
        let result = write(
            &mut tools,
            &id,
            json!([
                { "title": "Unclear", "text": "", "picture": 1 },
                { "title": "Twice", "text": "", "picture": 1 },
                { "title": "With a side", "text": "", "picture": 1, "side_to_move": "white" }
            ]),
        )
        .await;
        assert!(result.contains("Saved 1 of 3"), "{result}");
        assert!(result.contains("2. Refused: the lesson \"Unclear\""));
        assert!(result.contains("3. Refused: a lesson from a picture alone has no position"));
        assert!(f.progress(&id).await.contains("Done"));
        // A repeat without `again` costs nothing.
        read(&mut tools, &id, json!([1])).await.unwrap();
        assert_eq!(f.backend.sent(), 3);
        let again = json!({ "material": id, "pictures": [1], "again": true });
        let result = call(&mut tools, READ_PICTURE_POSITIONS, again.clone())
            .await
            .unwrap();
        assert!(result.contains("board 1.1"), "{result}");
        assert!(f
            .progress(&id)
            .await
            .contains("Boards still without a lesson: 1."));
        let result = call(&mut tools, READ_PICTURE_POSITIONS, again)
            .await
            .unwrap();
        assert!(result.contains("board 1.1"), "{result}");
        assert_eq!(f.backend.sent(), 7);
    }

    #[tokio::test]
    async fn failed_requests_leave_their_picture_unread() {
        let f = fixture();
        // One failure: the others are read, and the failed one is read by the next call.
        let id = f
            .document(vec![
                vec![Err(CoachError::Network), boards(&[(ROOKS, "white", true)])],
                one(PAWNS),
            ])
            .await;
        let mut tools = f.tools(&[]);
        let result = read(&mut tools, &id, json!([1, 2])).await.unwrap();
        assert!(
            result.contains("Picture 1: not read yet (the connection failed)."),
            "{result}"
        );
        assert!(result.contains("board 2.1"));
        assert!(f.progress(&id).await.contains("Not read yet: 1."));
        let result = read(&mut tools, &id, json!([1, 2])).await.unwrap();
        assert!(result.contains("board 1.1"), "{result}");
        assert_eq!(f.backend.sent(), 3);
        // A lesson needs the reading first.
        let other = f.document(vec![one(ROOKS)]).await;
        let result = write(
            &mut tools,
            &other,
            json!([
                { "title": "A", "text": "", "picture": 1 },
                { "title": "B", "text": "", "board": "1.1" }
            ]),
        )
        .await;
        assert!(result.contains("Saved 0 of 2"), "{result}");
        assert!(result.contains("1. Refused: picture 1 is not read yet"));
        assert!(result.contains("2. Refused: there is no board 1.1; read picture 1"));
    }

    #[tokio::test]
    async fn a_rate_limit_or_three_failures_in_a_row_stop_further_reads() {
        for (error, reason) in [
            (
                CoachError::RateLimited,
                "the provider's rate limit was reached",
            ),
            (CoachError::ProviderOverloaded, "the provider is overloaded"),
            (
                CoachError::ProviderTimeout,
                "the provider did not answer in time",
            ),
            (
                CoachError::RequestTooLong,
                "the picture is too large for the model",
            ),
        ] {
            let f = fixture();
            let id = f.document(vec![vec![Err(error)]; 12]).await;
            let mut tools = f.tools(&[]);
            let result = read(&mut tools, &id, json!((1..=12).collect::<Vec<_>>()))
                .await
                .unwrap();
            assert_eq!(result.matches(reason).count(), 12, "{result}");
            // At most what ran beside the failure that stopped the reading.
            let before_stop = match error {
                CoachError::RateLimited | CoachError::ProviderOverloaded => 1,
                _ => MAX_FAILURES_IN_A_ROW,
            };
            assert!(
                f.backend.sent() < before_stop + MAX_PARALLEL_READS,
                "{error:?}: {}",
                f.backend.sent()
            );
            assert!(f.progress(&id).await.contains("Not read yet: 1–12."));
        }
    }

    #[tokio::test]
    async fn a_reading_between_failures_keeps_the_call_going() {
        let f = fixture();
        // The failures are further apart than the reads that run side by side.
        let replies = (1..=20)
            .map(|number| match number {
                1 | 8 | 15 => vec![Err(CoachError::Network)],
                _ => no_board(),
            })
            .collect();
        let id = f.document(replies).await;
        let mut tools = f.tools(&[]);
        read(&mut tools, &id, json!((1..=20).collect::<Vec<_>>()))
            .await
            .unwrap();
        assert!(f.progress(&id).await.contains("Not read yet: 1, 8, 15."));
    }

    #[tokio::test]
    async fn any_other_error_and_a_cancellation_end_the_turn() {
        for error in [
            CoachError::KeyRejected,
            CoachError::ImagesUnsupported,
            CoachError::UsageLimitReached,
        ] {
            let f = fixture();
            let id = f.document(vec![vec![Err(error)]]).await;
            let mut tools = f.tools(&[]);
            assert_eq!(read(&mut tools, &id, json!([1])).await, Err(error));
        }
        let mut f = fixture();
        f.backend.cancel = Some(f.cancellation.clone());
        let id = f.document(vec![one(ROOKS)]).await;
        let mut tools = f.tools(&[]);
        assert_eq!(
            read(&mut tools, &id, json!([1])).await,
            Err(CoachError::Cancelled)
        );
        // A stopped turn writes nothing either.
        assert_eq!(
            call(
                &mut tools,
                WRITE_LESSONS,
                json!({ "material": id, "lessons": [{ "title": "A", "text": "", "board": "1.1" }] }),
            )
            .await,
            Err(CoachError::Cancelled)
        );
    }

    #[tokio::test]
    async fn an_answer_reads_at_most_forty_pictures_four_at_a_time() {
        let f = fixture();
        let id = f.document(vec![no_board(); 45]).await;
        let mut tools = f.tools(&[]);
        let numbers = |from: u32, to: u32| json!((from..=to).collect::<Vec<_>>());
        assert!(read(&mut tools, &id, numbers(1, 21))
            .await
            .unwrap()
            .contains("name 1 to 20 pictures"));
        assert!(read(&mut tools, &id, json!([]))
            .await
            .unwrap()
            .contains("name 1 to 20 pictures"));
        read(&mut tools, &id, numbers(1, 20)).await.unwrap();
        read(&mut tools, &id, numbers(21, 38)).await.unwrap();
        let last = read(&mut tools, &id, numbers(37, 45)).await.unwrap();
        assert_eq!(f.backend.sent(), MAX_PICTURES_PER_TURN);
        assert!(last.contains("Picture 40: no board."), "{last}");
        assert!(last.contains("Picture 41: not read yet (at most 40 pictures are read per answer"));
        assert!(f.backend.most_running.load(Ordering::SeqCst) <= MAX_PARALLEL_READS);
        assert!(f.backend.most_running.load(Ordering::SeqCst) > 1);
    }

    #[tokio::test]
    async fn a_lesson_is_not_saved_without_its_picture_or_past_the_cap() {
        let f = fixture();
        let id = f.document(vec![one(ROOKS)]).await;
        let mut tools = f.tools(&[]);
        read(&mut tools, &id, json!([1])).await.unwrap();
        tools.photos = None;
        let result = write(
            &mut tools,
            &id,
            json!([{ "title": "A", "text": "", "board": "1.1" }]),
        )
        .await;
        assert!(
            result.contains("1. Refused: its picture could not be stored"),
            "{result}"
        );
        assert!(f.lessons().await.is_empty());

        let mut tools = f.tools(&[]);
        let batch = json!(vec![
            json!({ "title": "A", "text": "", "board": "1.1", "another": true });
            20
        ]);
        for _ in 0..MAX_COACH_LESSONS_PER_TURN / MAX_LESSONS_PER_CALL {
            let result = write(&mut tools, &id, batch.clone()).await;
            assert!(result.contains("Saved 20 of 20"), "{result}");
        }
        let result = write(
            &mut tools,
            &id,
            json!([
                { "title": "A", "text": "", "board": "1.1", "another": true },
                { "title": "B", "text": "", "board": "1.1", "another": true }
            ]),
        )
        .await;
        assert!(result.contains("Saved 0 of 2"), "{result}");
        assert!(result.contains("1. Not saved: at most 60 new lessons"));
        assert!(result.contains("2. Not attempted."));
    }

    #[tokio::test]
    async fn materials_without_pictures_say_what_to_do() {
        let f = fixture();
        let mut tools = f.tools(&[]);
        let id = f.material().await;
        assert!(read(&mut tools, &id, json!([1]))
            .await
            .unwrap()
            .contains("has no attached file"));
        assert!(read(&mut tools, "unknown", json!([1]))
            .await
            .unwrap()
            .contains("No training material has the identifier unknown"));
        // A Word file whose text names pictures the store does not have was attached before
        // pictures were kept.
        attach(&f.files, &id, Vec::new()).await;
        assert!(read(&mut tools, &id, json!([1]))
            .await
            .unwrap()
            .contains("has to attach it again"));
        attach(&f.files, &id, vec![None]).await;
        assert!(read(&mut tools, &id, json!([1]))
            .await
            .unwrap()
            .contains("Picture 1: it could not be kept from the file."));
        assert!(f.progress(&id).await.contains("Not kept from the file: 1."));
    }

    /// f-20261224-78: a newer version of a document keeps what was read of the pictures it still
    /// has, wherever they stand now, so only the new ones go to the provider.
    #[tokio::test]
    async fn a_replaced_file_keeps_the_readings_of_the_pictures_it_still_has() {
        let f = fixture();
        let id = f.document(vec![one(ROOKS), one(PAWNS)]).await;
        let mut tools = f.tools(&[]);
        read(&mut tools, &id, json!([1, 2])).await.unwrap();
        let readings = || async {
            f.files
                .picture_states(id.clone(), &f.cancellation)
                .await
                .unwrap()
                .into_iter()
                .map(|picture| picture.reading)
                .collect::<Vec<_>>()
        };
        let before = readings().await;
        assert!(before.iter().all(Option::is_some));
        attach(
            &f.files,
            &id,
            vec![Some(jpeg(9)), Some(jpeg(1)), None, Some(jpeg(2))],
        )
        .await;
        assert_eq!(
            readings().await,
            [None, before[0].clone(), None, before[1].clone()]
        );

        // Three copies of one picture: the second keeps its board, the others get a reading without
        // one. The board is kept for every copy of the next file.
        attach(&f.files, &id, vec![Some(jpeg(1)); 3]).await;
        for (number, reading) in [
            (1, PictureReading::Unreadable),
            (3, PictureReading::Boards(Vec::new())),
        ] {
            assert!(f
                .files
                .store_picture_reading(
                    id.clone(),
                    (number, photo_id(&jpeg(1))),
                    &reading,
                    &f.cancellation,
                )
                .await
                .unwrap());
        }
        attach(&f.files, &id, vec![Some(jpeg(1)); 2]).await;
        assert_eq!(readings().await, [before[0].clone(), before[0].clone()]);
    }

    #[tokio::test]
    async fn a_picture_replaced_by_another_one_loses_its_reading_and_takes_no_old_one() {
        let f = fixture();
        let id = f.document(vec![one(ROOKS)]).await;
        let mut tools = f.tools(&[]);
        read(&mut tools, &id, json!([1])).await.unwrap();
        attach(&f.files, &id, vec![Some(jpeg(9))]).await;
        assert!(f.progress(&id).await.contains("Not read yet: 1."));
        assert_eq!(
            f.files
                .store_picture_reading(
                    id.clone(),
                    (1, photo_id(&jpeg(1))),
                    &PictureReading::Unreadable,
                    &f.cancellation,
                )
                .await,
            Ok(false)
        );
        assert!(f.progress(&id).await.contains("Not read yet: 1."));
    }

    #[tokio::test]
    async fn a_file_replaced_during_a_call_is_said_and_nothing_of_the_old_one_is_kept() {
        let f = fixture();
        let id = f.document(vec![one(ROOKS)]).await;
        let mut tools = f.tools(&[]);
        // While the picture is read: the reading does not go to the new file.
        *f.backend.replace.lock().unwrap() = Some((Arc::clone(&f.files), id.clone()));
        let result = read(&mut tools, &id, json!([1])).await.unwrap();
        assert!(result.contains(FILE_CHANGED), "{result}");
        assert!(f.progress(&id).await.contains("Not read yet: 1."));

        // Between the look at the pictures and their bytes: neither read nor saved as a lesson.
        let old = MaterialPicture {
            number: 1,
            photo_id: Some(photo_id(&jpeg(1))),
            reading: Some(PictureReading::Boards(vec![PictureBoard {
                fen: ROOKS.into(),
                bottom: BoardOrientation::White,
                side_certain: true,
            }])),
        };
        let (_, outcome) = read_one(
            &f.backend,
            "gpt-test",
            None,
            &f.files,
            &[],
            Some(&id),
            old.clone(),
            &f.cancellation,
        )
        .await;
        assert!(matches!(outcome, Err(ReadFailure::FileChanged)));
        let named = NamedPictures {
            material: Some(id),
            pictures: vec![old],
        };
        let outcome = tools
            .write_one(
                json!({ "title": "A", "text": "", "board": "1.1" }),
                &named,
                &mut Vec::new(),
                &mut |_| {},
            )
            .await
            .unwrap();
        assert!(matches!(outcome, ItemOutcome::Refused(reason) if reason == FILE_CHANGED));
        assert!(f.lessons().await.is_empty());
        assert_eq!(f.backend.sent(), 1);
    }

    #[tokio::test]
    async fn a_failed_write_refuses_its_lesson_or_stops_the_batch() {
        let f = fixture();
        let id = f.document(vec![one(ROOKS), one(PAWNS)]).await;
        let mut tools = f.tools(&[]);
        read(&mut tools, &id, json!([1, 2])).await.unwrap();
        // A field past the notebook's bounds refuses only its lesson.
        let result = write(
            &mut tools,
            &id,
            json!([
                { "title": "A", "text": "", "board": "1.1", "source": "s".repeat(201) },
                { "title": "B", "text": "", "board": "2.1" }
            ]),
        )
        .await;
        assert!(result.contains("Saved 1 of 2"), "{result}");
        assert!(result.contains("1. Refused: a field exceeds the notebook's bounds."));
        // A notebook that fills up in the middle keeps what was saved and stops there.
        let batch = |count: usize| {
            json!(vec![
                json!({ "title": "C", "text": "", "board": "1.1", "another": true });
                count
            ])
        };
        for count in [20, 20, 18] {
            write(&mut tools, &id, batch(count)).await;
        }
        let result = write(&mut tools, &id, batch(3)).await;
        assert!(result.contains("Saved 1 of 3"), "{result}");
        assert!(result.contains("2. Not saved: at most 60 new lessons"));
        assert!(result.contains("3. Not attempted."));
        // A store that fails as a whole.
        let checked = f
            .files
            .picture_states(id.clone(), &f.cancellation)
            .await
            .unwrap();
        let named = NamedPictures {
            material: Some(id.clone()),
            pictures: checked,
        };
        let lesson = json!({ "title": "D", "text": "", "board": "1.1" });
        for broken in ["notebook", "files"] {
            let mut tools = f.tools(&[]);
            if broken == "notebook" {
                tools.notebook = Arc::new(NotebookStore::default());
                let result = write(&mut tools, &id, batch(1)).await;
                assert!(result.contains("\"error\""), "{result}");
            } else {
                tools.files = Arc::new(MaterialFileStore::new());
            }
            let outcome = tools
                .write_one(lesson.clone(), &named, &mut Vec::new(), &mut |_| {})
                .await
                .unwrap();
            assert!(matches!(outcome, ItemOutcome::Stopped(_)), "{broken}");
        }
    }

    #[tokio::test]
    async fn the_player_sees_how_many_pictures_are_read_and_which_lesson_is_saved() {
        let f = fixture();
        let id = f.document(vec![one(ROOKS), no_board()]).await;
        let mut tools = f.tools(&[]);
        let mut seen = Vec::new();
        for (name, arguments) in [
            (
                READ_PICTURE_POSITIONS,
                json!({ "material": id, "pictures": [1, 2] }),
            ),
            (
                WRITE_LESSONS,
                json!({ "material": id, "lessons": [{ "title": "Rooks", "text": "", "board": "1.1" }] }),
            ),
        ] {
            tools
                .execute(&tool_call(name, arguments), &mut |activity| {
                    seen.push((activity.source, activity.text))
                })
                .await
                .unwrap()
                .unwrap();
        }
        let reading = PersonalActivitySource::ReadingPictures;
        let noting = PersonalActivitySource::Noting;
        assert_eq!(
            seen,
            [
                (reading, None),
                (reading, Some("1 / 2".into())),
                (reading, Some("2 / 2".into())),
                (noting, None),
                (noting, Some("Rooks".into())),
            ]
        );
    }

    #[tokio::test]
    async fn a_reading_names_lessons_with_the_picture_and_says_what_was_not_read_again() {
        let f = fixture();
        let id = f
            .document(vec![vec![
                boards(&[(ROOKS, "white", true)]),
                Err(CoachError::Network),
            ]])
            .await;
        let mut tools = f.tools(&[]);
        read(&mut tools, &id, json!([1])).await.unwrap();
        let result = call(
            &mut tools,
            READ_PICTURE_POSITIONS,
            json!({ "material": id, "pictures": [1], "again": true }),
        )
        .await
        .unwrap();
        assert!(result.contains("board 1.1"), "{result}");
        assert!(result.contains(
            "not replaced by a new reading (the connection failed); the earlier reading holds"
        ));
        let lessons = vec![json!({ "title": "A", "text": "", "board": "1.1", "another": true }); 6];
        write(&mut tools, &id, json!(lessons)).await;
        let result = read(&mut tools, &id, json!([1])).await.unwrap();
        assert_eq!(result.matches("has this picture and board 1.1").count(), 4);
        assert!(result.contains("- and 2 more lessons with it"), "{result}");
        // A lesson whose position was changed since still carries the picture.
        let picture = MaterialPicture {
            number: 1,
            photo_id: Some("p".into()),
            reading: None,
        };
        let moved = LessonBoards {
            picture_id: Some("p".into()),
            ..lesson(&[PAWNS])
        };
        assert!(picture_block(1, Some(&picture), None, &[moved])
            .contains(&format!("has this picture, with another position: {PAWNS}")));
    }

    #[tokio::test]
    async fn a_store_that_cannot_be_read_is_an_error_and_sends_nothing() {
        let f = fixture();
        let id = f.document(vec![one(ROOKS)]).await;
        let mut tools = f.tools(&[]);
        tools.notebook = Arc::new(NotebookStore::default());
        let result = read(&mut tools, &id, json!([1])).await.unwrap();
        assert!(result.contains("\"error\""), "{result}");
        let mut tools = f.tools(&[]);
        tools.files = Arc::new(MaterialFileStore::new());
        let result = read(&mut tools, &id, json!([1])).await.unwrap();
        assert!(result.contains(ATTACHED_FILES_UNREADABLE_LINE), "{result}");
        assert_eq!(f.backend.sent(), 0);
    }

    #[tokio::test]
    async fn a_long_reading_names_the_pictures_it_left_out() {
        let f = fixture();
        let many = vec![(ITALIAN, "white", true); MAX_BOARDS_PER_PICTURE];
        let id = f.document(vec![vec![boards(&many)]; 20]).await;
        let mut tools = f.tools(&[]);
        let result = read(&mut tools, &id, json!((1..=20).collect::<Vec<_>>()))
            .await
            .unwrap();
        assert!(result.len() <= MAX_TOOL_RESULT_BYTES);
        assert!(result.contains("Left out for space: pictures "), "{result}");
        assert!(result.contains("–20. Ask for them again"));
    }

    #[test]
    fn numbers_are_listed_as_ranges() {
        assert_eq!(ranges(&[1, 2, 3, 7, 9, 10]), "1–3, 7, 9–10");
        assert_eq!(ranges(&[4]), "4");
        assert_eq!(board_reference(" 18.2 "), Some((18, 2)));
        assert_eq!(board_reference("18"), None);
        assert_eq!(board_reference("a.1"), None);
    }
}
