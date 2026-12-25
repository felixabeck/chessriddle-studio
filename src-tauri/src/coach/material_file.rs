//! A file attached to a training material (Coach step 6).
//!
//! The player attaches one file to a material. Studio reads it once (the shared pick flow and
//! conversion of [`super::document_text`]), splits its text into parts with a table of contents
//! (F5) and keeps them in a store of its own, `coach/material-files.db3` (F6), never in the
//! notebook's file, so the notebook's daily and migration backups stay small. Attach, replace and
//! remove answer only [`MaterialFileInfo`], a summary with the file's display name. The reader
//! ([`coach_read_material_file`]) sends one part's text when the player opens it; a text file's
//! editor ([`coach_save_material_text`]) stores the full string. No path is stored. Nothing is sent
//! anywhere when a file is attached, replaced, opened, saved or removed; the personal Coach reads
//! parts on demand through its own tools.
//!
//! A Word document's pictures are kept beside its text, each under the number of its marker
//! `[picture N]`: the re-encoded JPEG of [`super::document_pictures`], never the original bytes, or
//! nothing for a drawing that could not be read.
//!
//! Open policy (D10): a file of a newer schema or one that cannot be read is left untouched and
//! answered unavailable; a damaged file or one of an older version is removed with its side files
//! and created again empty.
//!
//! Rows of a material that no longer exists (a crash between the notebook's delete and this
//! store's, a failed second step of a delete, a restored notebook backup) are removed by a sweep
//! that runs before every attach and once per session on the first read of the summaries. The sweep
//! reads the notebook's material identifiers and then deletes the other rows: two operations
//! acquired one after the other from async code, never one inside the other.

use std::{
    collections::{HashMap, HashSet},
    ops::Range,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, MutexGuard, PoisonError,
    },
};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use specta::Type;
use tokio_util::sync::CancellationToken;

use super::{
    document_pictures::{read_pictures, DocumentPicture},
    document_text::{
        docx_content, pick_and_run, pick_one_file, read_picked_file, text_from_plain, DocumentKind,
        PickedFile,
    },
    error::CoachError,
    note_import::markers_kept,
    notebook::{EditBase, NotebookError, NotebookStore, MAX_ID_CHARS, MAX_TRAINING_MATERIALS},
    pdf_text::{read_pdf_text_in_helper, PageStatus, PdfText},
    picture_position::PictureReading,
    plain,
    scoresheet_photo::MAX_OUTPUT_JPEG_BYTES,
    scoresheet_photo_store::photo_id,
    search_text::FoldedSearchText,
    sqlite_store::{
        add_missing_column, map_store_run, open_or_recreate_store, CoachSqliteStore, OpenOutcome,
        StoreDomainError, StoreFileSpec, StoreOpError,
    },
    TurnSlot, TurnSlots,
};
use crate::{
    db::bound_sqlite::BoundConnection,
    error::Error,
    infra::{
        blocking::BLOCKING_GATEWAY,
        capped_grants::saturating_u32,
        path_authority::{AppDataDir, SharedPathAuthority},
        validation::{validate_image_data_url, RasterFormat},
    },
};

/// The text of one material, in UTF-8 bytes (a 500-page book is about 1 to 1.5 MiB); a longer text
/// is cut at a line end and the file is marked cut.
pub(crate) const MAX_MATERIAL_TEXT_BYTES: usize = 8 * 1024 * 1024;
/// The text of one part, so a part with its frame fits the 24 KiB bound of a tool result.
pub(crate) const MAX_MATERIAL_PART_BYTES: usize = 16 * 1024;
/// Parts of one material; when the heading rule gives more, the level bound drops.
pub(crate) const MAX_MATERIAL_PARTS: usize = 2_000;
/// Games of one PGN file; the rest is cut.
pub(crate) const MAX_MATERIAL_GAMES: usize = 2_000;
/// The text of all attached files together, over `TextBytes`.
pub(crate) const MAX_MATERIAL_STORE_TEXT_BYTES: u64 = 512 * 1024 * 1024;
/// The pictures of every attached document together; an attach that would pass it is refused.
pub(crate) const MAX_MATERIAL_STORE_PICTURE_BYTES: u64 = 512 * 1024 * 1024;
/// Characters of a part's label.
pub(crate) const MAX_PART_LABEL_CHARS: usize = 120;
/// The deepest heading level that starts a part.
const MAX_PART_HEADING_LEVEL: u8 = 3;

/// The reservation label of the attach command.
const ATTACH_COMMAND: &str = "coach_attach_material_file";
/// The read reservation's label of the choice before a material exists.
const CHOOSE_COMMAND: &str = "coach_choose_material_file";
/// GTK file filters are case-sensitive, so every ending is listed in lower and upper case.
const MATERIAL_PICKER_EXTENSIONS: [&str; 10] = [
    "docx", "DOCX", "txt", "TXT", "md", "MD", "pdf", "PDF", "pgn", "PGN",
];
/// The kinds a material accepts.
const MATERIAL_KINDS: [DocumentKind; 4] = [
    DocumentKind::Text,
    DocumentKind::Docx,
    DocumentKind::Pdf,
    DocumentKind::Pgn,
];
/// A PDF yields "no text" when fewer characters than this were read in all (F4).
const MIN_PDF_TEXT_CHARS: usize = 200;
/// A PDF yields "no text" when more than this share of its pages that are not blank are not
/// readable (80 %, F4).
const MAX_UNREADABLE_PAGE_PERCENT: usize = 80;

const STORE_FILE_NAME: &str = "material-files.db3";
const STORE_SIDE_FILES: &[&str] = &[
    "material-files.db3",
    "material-files.db3-wal",
    "material-files.db3-shm",
    "material-files.db3-journal",
];
const SCHEMA_VERSION: i32 = 1;
const REQUIRED_TABLES: &[&str] = &["MaterialFiles", "MaterialParts"];

/// The kind of an attached file, as the player sees it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum MaterialFileKind {
    Text,
    Word,
    Pdf,
    Pgn,
}

impl MaterialFileKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Text => "text",
            Self::Word => "word",
            Self::Pdf => "pdf",
            Self::Pgn => "pgn",
        }
    }

    fn parse(raw: &str) -> Option<Self> {
        match raw {
            "text" => Some(Self::Text),
            "word" => Some(Self::Word),
            "pdf" => Some(Self::Pdf),
            "pgn" => Some(Self::Pgn),
            _ => None,
        }
    }
}

/// The summary of a material's attached file as the card shows it (name, kind, part count, cut).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MaterialFileInfo {
    pub(crate) material_id: String,
    /// The file's display name (its last path component), never a path.
    pub(crate) name: String,
    pub(crate) kind: MaterialFileKind,
    pub(crate) parts: u32,
    pub(crate) text_bytes: u32,
    /// Whether the text was cut by one of the reader's bounds.
    pub(crate) cut: bool,
    /// Pages of a PDF that held no readable text.
    pub(crate) unreadable_pages: u32,
    /// Pictures of a Word document that are kept beside its text.
    pub(crate) pictures: u32,
    /// Whether the text names pictures of which none was kept: the file was attached before Studio
    /// kept them, and attaching it again adds them.
    pub(crate) pictures_missing: bool,
    /// When this content was stored, in epoch milliseconds: the version an editor names with its
    /// save ([`EditBase`]). Every write gives a new one; the undo of a Coach edit brings the old
    /// one back with the old text.
    #[specta(type = f64)]
    pub(crate) added_at: i64,
}

/// A file chosen for a material that does not exist yet, read and held under the choice's
/// identifier until [`coach_attach_chosen_material_file`] stores it or it is dropped.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChosenMaterialFile {
    /// The file's display name (its last path component), never a path.
    pub(crate) name: String,
    pub(crate) kind: MaterialFileKind,
    pub(crate) parts: u32,
    pub(crate) pictures: u32,
}

/// One part as the reader shows it: its 1-based number, label and text.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MaterialFilePartView {
    pub(crate) number: u32,
    pub(crate) label: String,
    pub(crate) text: String,
    /// Whether the next part continues this part's last line: no line end stands between them.
    /// Says nothing on the last part.
    pub(crate) line_continues: bool,
}

/// One page of a material's file: its summary and the requested part, or `None` when the number
/// is outside `1..=info.parts`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MaterialFileRead {
    pub(crate) info: MaterialFileInfo,
    pub(crate) part: Option<MaterialFilePartView>,
}

/// One part of a material's text.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct MaterialPart {
    pub(crate) label: String,
    pub(crate) level: u8,
    pub(crate) page_from: Option<u32>,
    pub(crate) page_to: Option<u32>,
    pub(crate) text: String,
    /// Whether the next part continues this part's last line: [`pack_lines`] split that line.
    /// Says nothing on the last part.
    pub(crate) line_continues: bool,
}

/// One part's line in a file's contents: its number from 1, label, level, pages and length.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct MaterialPartEntry {
    pub(crate) number: u32,
    pub(crate) label: String,
    pub(crate) level: u8,
    pub(crate) page_from: Option<u32>,
    pub(crate) page_to: Option<u32>,
    /// Characters of the part's text.
    pub(crate) chars: u32,
}

/// A part that contains a search's query, with the text around the first match.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct MaterialHit {
    pub(crate) material_id: String,
    pub(crate) number: u32,
    pub(crate) label: String,
    pub(crate) snippet: String,
}

/// The hits of one search, and whether more parts matched than were kept.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct MaterialHits {
    pub(crate) hits: Vec<MaterialHit>,
    pub(crate) more: bool,
}

/// The text around the first match of `query` in `text`, found by [`FoldedSearchText::find_in`] and
/// shown in the original spelling: `context_chars` characters on each side, white space joined, `…`
/// where the text goes on. `None` without a match.
pub(crate) fn match_snippet(
    text: &str,
    query: &FoldedSearchText,
    context_chars: usize,
) -> Option<String> {
    let Range { start, end } = query.find_in(text)?;
    let before: String = {
        let mut chars: Vec<char> = text[..start].chars().rev().take(context_chars).collect();
        chars.reverse();
        chars.into_iter().collect()
    };
    let after: String = text[end..].chars().take(context_chars).collect();
    let joined = |piece: &str| piece.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut snippet = String::new();
    if before.len() < start {
        snippet.push('…');
    }
    let head = joined(&before);
    snippet.push_str(&head);
    if before.ends_with(char::is_whitespace) && !head.is_empty() {
        snippet.push(' ');
    }
    snippet.push_str(&joined(&text[start..end]));
    let tail = joined(&after);
    if after.starts_with(char::is_whitespace) && !tail.is_empty() {
        snippet.push(' ');
    }
    snippet.push_str(&tail);
    if end + after.len() < text.len() {
        snippet.push('…');
    }
    Some(snippet)
}

/// A file read into parts.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct MaterialText {
    pub(crate) kind: MaterialFileKind,
    pub(crate) parts: Vec<MaterialPart>,
    pub(crate) cut: bool,
    pub(crate) unreadable_pages: u32,
    /// The picture of each marker `[picture N]` (entry `N - 1`): a re-encoded JPEG, or `None` for
    /// a drawing that could not be read. Empty for every kind but a Word document.
    pub(crate) pictures: Vec<Option<Vec<u8>>>,
}

impl MaterialText {
    fn text_bytes(&self) -> usize {
        self.parts.iter().map(|part| part.text.len()).sum()
    }

    fn picture_bytes(&self) -> usize {
        self.pictures.iter().flatten().map(Vec::len).sum()
    }

    fn kept_pictures(&self) -> u32 {
        saturating_u32(self.pictures.iter().flatten().count())
    }
}

/// A picked file after its reading: what an attach stores.
struct ReadMaterialFile {
    name: String,
    source_bytes: u64,
    text: MaterialText,
}

/// Files a window holds at most: the choice its dialog shows and the one that is to replace it.
const MAX_CHOSEN_FILES_PER_WINDOW: usize = 2;

/// The chosen files that wait for their material, by window label, oldest first. Each is named by
/// the identifier its dialog gave the choice, so a late cancel or close drops that choice and no
/// other. They also leave by use, on a reload or the end of the window
/// ([`clear_window_chosen_files`]) and at exit.
#[derive(Default)]
struct ChosenFiles {
    by_window: Mutex<HashMap<String, Vec<(String, ReadMaterialFile)>>>,
}

impl ChosenFiles {
    fn lock(&self) -> MutexGuard<'_, HashMap<String, Vec<(String, ReadMaterialFile)>>> {
        self.by_window
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// Holds a file unless its reading was cancelled. The cancel is read under the lock: a window's
    /// end cancels its readings before it clears its files, so nothing is held after that.
    fn put(
        &self,
        window: &str,
        choice: String,
        file: ReadMaterialFile,
        cancellation: &CancellationToken,
    ) -> Result<(), CoachError> {
        let mut files = self.lock();
        if cancellation.is_cancelled() {
            return Err(CoachError::Cancelled);
        }
        let held = files.entry(window.to_owned()).or_default();
        held.push((choice, file));
        if held.len() > MAX_CHOSEN_FILES_PER_WINDOW {
            held.remove(0);
        }
        Ok(())
    }

    fn take(&self, window: &str, choice: &str) -> Option<ReadMaterialFile> {
        let mut files = self.lock();
        let held = files.get_mut(window)?;
        let at = held.iter().position(|(name, _)| name == choice)?;
        Some(held.remove(at).1)
    }

    fn clear_window(&self, window: &str) {
        self.lock().remove(window);
    }

    fn clear(&self) {
        self.lock().clear();
    }
}

/// Why an operation of the store failed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum MaterialStoreError {
    /// No app-data lock, a newer schema, or the store closed for the run.
    Unavailable,
    /// A statement failed.
    Storage,
    Cancelled,
    /// The attach would pass [`MAX_MATERIAL_STORE_TEXT_BYTES`] or
    /// [`MAX_MATERIAL_STORE_PICTURE_BYTES`].
    Full,
    /// The file is no longer the one the player's editor loaded; nothing was written.
    Conflict,
}

impl MaterialStoreError {
    pub(crate) fn category(self) -> &'static str {
        match self {
            Self::Unavailable => "unavailable",
            Self::Storage => "storage",
            Self::Cancelled => "cancelled",
            Self::Full => "full",
            Self::Conflict => "conflict",
        }
    }
}

impl From<MaterialStoreError> for CoachError {
    fn from(error: MaterialStoreError) -> Self {
        match error {
            MaterialStoreError::Unavailable => CoachError::Unavailable,
            MaterialStoreError::Storage => CoachError::Storage,
            MaterialStoreError::Cancelled => CoachError::Cancelled,
            MaterialStoreError::Full => CoachError::MaterialStoreFull,
            MaterialStoreError::Conflict => CoachError::Conflict,
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Reading a file into parts (F2, F3, F5)
// ---------------------------------------------------------------------------------------------

/// The JPEG bytes of one document picture, or `None` when it is not readable.
fn stored_picture(picture: DocumentPicture) -> Option<Vec<u8>> {
    let DocumentPicture::Readable { data_url } = picture else {
        return None;
    };
    validate_image_data_url(&data_url, &[RasterFormat::Jpeg], MAX_OUTPUT_JPEG_BYTES)
        .map(|(_, bytes)| bytes)
}

/// Turns a picked file into parts. Blocking: run it on the blocking gateway. A Word document's
/// drawings stay as their markers in the text, with their re-encoded pictures beside it.
pub(crate) fn read_material_text(
    file: PickedFile,
    cancellation: &CancellationToken,
) -> Result<MaterialText, CoachError> {
    let text = match file.kind {
        // The file's bytes move into the helper child's writer; nothing of the PDF is parsed here.
        DocumentKind::Pdf => parts_from_pdf(&read_pdf_text_in_helper(file.bytes, cancellation)?)?,
        DocumentKind::Text => {
            parts_from_text(&text_from_plain(&file.bytes)?, MaterialFileKind::Text)
        }
        DocumentKind::Docx => {
            let content = docx_content(&file.bytes, cancellation)?;
            let mut text = parts_from_text(&content.text, MaterialFileKind::Word);
            if !text.parts.is_empty() {
                let kept = text
                    .parts
                    .iter()
                    .map(|part| markers_kept(&part.text, content.drawings.len(), text.cut))
                    .max()
                    .unwrap_or(0);
                text.pictures =
                    read_pictures(&file.bytes, &content.drawings[..kept], cancellation)?
                        .pictures
                        .into_iter()
                        .map(stored_picture)
                        .collect();
            }
            text
        }
        DocumentKind::Pgn => parts_from_pgn(&file.bytes, cancellation)?,
    };
    if cancellation.is_cancelled() {
        return Err(CoachError::Cancelled);
    }
    if text.parts.is_empty() {
        return Err(CoachError::MaterialEmpty);
    }
    Ok(text)
}

/// `text` cut to at most `max_bytes` at the last line end within the bound (between two characters
/// when the first line alone is longer), and whether it was cut.
pub(crate) fn cut_at_line_end(text: &str, max_bytes: usize) -> (&str, bool) {
    if text.len() <= max_bytes {
        return (text, false);
    }
    let mut end = max_bytes;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let window = &text[..end];
    match window.rfind('\n') {
        Some(at) if at > 0 => (&text[..at], true),
        _ => (window, true),
    }
}

/// A label: one line, control characters removed, white space joined, at most
/// [`MAX_PART_LABEL_CHARS`] characters; `None` when nothing is left.
pub(crate) fn part_label(raw: &str) -> Option<String> {
    let joined = raw
        .chars()
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let label: String = joined.chars().take(MAX_PART_LABEL_CHARS).collect();
    (!label.is_empty()).then_some(label)
}

/// A heading line of the shared conversion: `#` to `######`, a space, its title.
fn heading(line: &str) -> Option<(u8, &str)> {
    let hashes = line.bytes().take_while(|byte| *byte == b'#').count();
    if (1..=6).contains(&hashes) && line.as_bytes().get(hashes) == Some(&b' ') {
        u8::try_from(hashes)
            .ok()
            .map(|level| (level, line[hashes + 1..].trim()))
    } else {
        None
    }
}

/// One text of [`pack_lines`].
struct PackedChunk {
    text: String,
    /// Whether the next chunk continues this chunk's last line.
    line_continues: bool,
}

/// Whole lines packed into texts of at most [`MAX_MATERIAL_PART_BYTES`]; a line longer than that
/// is split between two characters. A blank text is left out.
fn pack_lines<'a>(lines: impl IntoIterator<Item = &'a str>) -> Vec<PackedChunk> {
    let mut chunks: Vec<PackedChunk> = Vec::new();
    let mut push = |text: String, line_continues: bool| {
        if !text.trim().is_empty() {
            chunks.push(PackedChunk {
                text,
                line_continues,
            });
        } else if let Some(previous) = chunks.last_mut() {
            // The blank rest of a split line is left out, and the line ends with it.
            previous.line_continues &= line_continues;
        }
    };
    let mut current = String::new();
    for line in lines {
        let mut rest = line;
        loop {
            let needed = if current.is_empty() {
                rest.len()
            } else {
                current.len() + 1 + rest.len()
            };
            if needed <= MAX_MATERIAL_PART_BYTES {
                if !current.is_empty() {
                    current.push('\n');
                }
                current.push_str(rest);
                break;
            }
            if !current.is_empty() {
                push(std::mem::take(&mut current), false);
                continue;
            }
            let mut end = MAX_MATERIAL_PART_BYTES;
            while !rest.is_char_boundary(end) {
                end -= 1;
            }
            push(rest[..end].to_owned(), true);
            rest = &rest[end..];
        }
    }
    push(current, false);
    chunks
}

fn first_line_label(text: &str) -> Option<String> {
    text.lines()
        .find(|line| !line.trim().is_empty())
        .and_then(part_label)
}

/// A label with its running number: " (n)" always stays, the base gives up characters for it.
fn numbered_label(base: &str, number: usize) -> String {
    let suffix = format!(" ({number})");
    let room = MAX_PART_LABEL_CHARS - suffix.chars().count();
    format!(
        "{}{suffix}",
        base.chars().take(room).collect::<String>().trim_end()
    )
}

/// One section's parts: the section's label on the first, then with a running number.
fn section_parts(label: Option<&str>, level: u8, lines: &[&str], parts: &mut Vec<MaterialPart>) {
    let chunks = pack_lines(lines.iter().copied());
    let label = label.and_then(part_label);
    let base = label.clone().or_else(|| {
        chunks
            .first()
            .and_then(|chunk| first_line_label(&chunk.text))
    });
    for (index, chunk) in chunks.into_iter().enumerate() {
        let number = parts.len() + 1;
        let base = base.clone().unwrap_or_else(|| format!("Part {number}"));
        let label = if index == 0 {
            base
        } else {
            numbered_label(&base, index + 1)
        };
        parts.push(MaterialPart {
            label,
            level,
            page_from: None,
            page_to: None,
            text: chunk.text,
            line_continues: chunk.line_continues,
        });
    }
}

/// Parts of a text with heading lines (F5): a part starts at every heading up to `level_bound`.
/// A text without such a heading (always for 0) is packed into whole lines, each part labelled by
/// its first line.
fn parts_with_heading_bound(text: &str, level_bound: u8) -> Vec<MaterialPart> {
    let mut parts = Vec::new();
    let has_heading = text
        .lines()
        .any(|line| heading(line).is_some_and(|(level, _)| level <= level_bound));
    if !has_heading {
        for chunk in pack_lines(text.lines()) {
            let number = parts.len() + 1;
            parts.push(MaterialPart {
                label: first_line_label(&chunk.text).unwrap_or_else(|| format!("Part {number}")),
                level: 0,
                page_from: None,
                page_to: None,
                text: chunk.text,
                line_continues: chunk.line_continues,
            });
        }
        return parts;
    }
    let mut label: Option<&str> = None;
    let mut level = 0;
    let mut lines: Vec<&str> = Vec::new();
    for line in text.lines() {
        if let Some((heading_level, title)) = heading(line).filter(|(lvl, _)| *lvl <= level_bound) {
            section_parts(label, level, &lines, &mut parts);
            lines.clear();
            label = Some(title);
            level = heading_level;
        }
        lines.push(line);
    }
    section_parts(label, level, &lines, &mut parts);
    parts
}

/// Fits a list of parts into [`MAX_MATERIAL_PARTS`] by lowering the heading bound, then cuts.
fn fit_parts(build: impl Fn(u8) -> Vec<MaterialPart>) -> (Vec<MaterialPart>, bool) {
    let mut parts = Vec::new();
    for bound in (0..=MAX_PART_HEADING_LEVEL).rev() {
        parts = build(bound);
        if parts.len() <= MAX_MATERIAL_PARTS {
            return (parts, false);
        }
    }
    parts.truncate(MAX_MATERIAL_PARTS);
    (parts, true)
}

/// A text or Word file's parts (F5), after the cut at [`MAX_MATERIAL_TEXT_BYTES`].
pub(crate) fn parts_from_text(text: &str, kind: MaterialFileKind) -> MaterialText {
    let (text, text_cut) = cut_at_line_end(text, MAX_MATERIAL_TEXT_BYTES);
    let (parts, parts_cut) = fit_parts(|bound| parts_with_heading_bound(text, bound));
    MaterialText {
        kind,
        parts,
        cut: text_cut || parts_cut,
        unreadable_pages: 0,
        pictures: Vec::new(),
    }
}

/// A game's label (F3): `Event` when set and not `?`, then `White – Black` when both are set and
/// not `?`; otherwise `None`.
fn game_label(game: &str) -> Option<String> {
    let mut tags: HashMap<String, String> = HashMap::new();
    for line in game.lines() {
        if line.trim().is_empty() {
            if tags.is_empty() {
                continue;
            }
            break;
        }
        // An escape line stays inside the header block, as the scanner's boundary state keeps it.
        if line.trim_start_matches([' ', '\t']).starts_with('%') {
            continue;
        }
        match crate::pgn::tag_pairs(line) {
            Some(pairs) => {
                for (name, value) in pairs {
                    tags.entry(name).or_insert(value);
                }
            }
            None => break,
        }
    }
    let set = |name: &str| {
        tags.get(name)
            .map(|value| value.trim())
            .filter(|value| !value.is_empty() && *value != "?")
    };
    let players = match (set("White"), set("Black")) {
        (Some(white), Some(black)) => Some(format!("{white} – {black}")),
        _ => None,
    };
    match (set("Event"), players) {
        (Some(event), Some(players)) => part_label(&format!("{event}, {players}")),
        (Some(event), None) => part_label(event),
        (None, Some(players)) => part_label(&players),
        (None, None) => None,
    }
}

/// A PGN file's parts (F3): one game per part, longer games continued; at most
/// [`MAX_MATERIAL_GAMES`] games and [`MAX_MATERIAL_TEXT_BYTES`] of text.
pub(crate) fn parts_from_pgn(
    bytes: &[u8],
    cancellation: &CancellationToken,
) -> Result<MaterialText, CoachError> {
    let split = crate::pgn::split_games_lenient(
        bytes,
        MAX_MATERIAL_GAMES,
        MAX_MATERIAL_TEXT_BYTES,
        cancellation,
    )
    .map_err(|_| CoachError::Cancelled)?;
    let mut cut = split.cut;
    let mut used = 0usize;
    let mut parts = Vec::new();
    for (index, game) in split.games.iter().enumerate() {
        let game = game.trim();
        if game.is_empty() {
            continue;
        }
        let left = MAX_MATERIAL_TEXT_BYTES.saturating_sub(used);
        let (game, game_cut) = cut_at_line_end(game, left);
        if game.trim().is_empty() {
            cut = true;
            break;
        }
        used += game.len();
        let label = game_label(game).unwrap_or_else(|| format!("Game {}", index + 1));
        section_parts(
            Some(&label),
            1,
            &game.lines().collect::<Vec<_>>(),
            &mut parts,
        );
        if game_cut {
            cut = true;
            break;
        }
    }
    if parts.len() > MAX_MATERIAL_PARTS {
        parts.truncate(MAX_MATERIAL_PARTS);
        cut = true;
    }
    Ok(MaterialText {
        kind: MaterialFileKind::Pgn,
        parts,
        cut,
        unreadable_pages: 0,
        pictures: Vec::new(),
    })
}

/// The label of a page range: "Page a" or "Pages a–b".
fn pages_label(from: u32, to: u32) -> String {
    if from == to {
        format!("Page {from}")
    } else {
        format!("Pages {from}–{to}")
    }
}

/// Whole lines of one page range packed into parts of at most [`MAX_MATERIAL_PART_BYTES`], each
/// with the pages its `[page n]` lines name (a part that starts inside a page carries that page).
fn page_range_parts(
    pages: &[(u32, String)],
    label: Option<&str>,
    level: u8,
    parts: &mut Vec<MaterialPart>,
) {
    let mut lines: Vec<(u32, &str)> = Vec::new();
    for (number, block) in pages {
        lines.extend(block.lines().map(|line| (*number, line)));
    }
    let mut start = 0usize;
    let mut chunk_index = 0usize;
    while start < lines.len() {
        let mut used = 0usize;
        let mut end = start;
        while end < lines.len() {
            let extra = lines[end].1.len() + usize::from(end > start);
            if end > start && used + extra > MAX_MATERIAL_PART_BYTES {
                break;
            }
            used += extra;
            end += 1;
        }
        let chunk = &lines[start..end];
        let text: String = chunk
            .iter()
            .map(|(_, line)| *line)
            .collect::<Vec<_>>()
            .join("\n");
        let from = chunk.first().map_or(1, |(page, _)| *page);
        let to = chunk.last().map_or(from, |(page, _)| *page);
        // A single line longer than a part is split between two characters.
        let pieces = if text.len() > MAX_MATERIAL_PART_BYTES {
            pack_lines([text.as_str()])
        } else {
            vec![PackedChunk {
                text,
                line_continues: false,
            }]
        };
        for piece in pieces {
            let base = label.map_or_else(|| pages_label(from, to), str::to_owned);
            let name = if label.is_some() && chunk_index > 0 {
                numbered_label(&base, chunk_index + 1)
            } else {
                base
            };
            parts.push(MaterialPart {
                label: part_label(&name).unwrap_or(name),
                level,
                page_from: Some(from),
                page_to: Some(to),
                text: piece.text,
                line_continues: piece.line_continues,
            });
            chunk_index += 1;
        }
        start = end;
    }
}

/// A PDF's parts (F4, F5): refused as `MaterialNoText` when it holds almost no text or mostly
/// unreadable pages; otherwise a part starts at the page of every kept outline entry (entries
/// beyond the read pages dropped, ordered by page, the first entry of a page labelling it), pages
/// before the first entry forming "Pages 1–n"; without an outline whole pages are packed. Every
/// page's text starts with a line `[page n]`.
pub(crate) fn parts_from_pdf(pdf: &PdfText) -> Result<MaterialText, CoachError> {
    let unreadable = pdf
        .pages
        .iter()
        .filter(|page| page.status == PageStatus::Unreadable)
        .count();
    let not_blank = pdf
        .pages
        .iter()
        .filter(|page| page.status != PageStatus::Blank)
        .count();
    let chars: usize = pdf.pages.iter().map(|page| page.text.chars().count()).sum();
    if chars < MIN_PDF_TEXT_CHARS || unreadable * 100 > not_blank * MAX_UNREADABLE_PAGE_PERCENT {
        return Err(CoachError::MaterialNoText);
    }
    let blocks: Vec<(u32, String)> = pdf
        .pages
        .iter()
        .enumerate()
        .filter(|(_, page)| page.status == PageStatus::Text)
        .map(|(index, page)| {
            let number = u32::try_from(index + 1).unwrap_or(u32::MAX);
            (number, format!("[page {number}]\n{}", page.text))
        })
        .collect();
    let read = u32::try_from(pdf.pages.len()).unwrap_or(u32::MAX);
    let mut entries: Vec<_> = pdf
        .outline
        .iter()
        .filter(|entry| entry.page < read)
        .collect();
    entries.sort_by_key(|entry| entry.page);
    entries.dedup_by_key(|entry| entry.page);
    let mut parts = Vec::new();
    if entries.is_empty() {
        // Whole pages packed: a page that does not fit with the others starts a new part.
        let mut group: Vec<(u32, String)> = Vec::new();
        let mut used = 0usize;
        for (number, block) in blocks {
            if !group.is_empty() && used + 1 + block.len() > MAX_MATERIAL_PART_BYTES {
                page_range_parts(&group, None, 0, &mut parts);
                group.clear();
                used = 0;
            }
            used += block.len() + usize::from(!group.is_empty());
            group.push((number, block));
        }
        if !group.is_empty() {
            page_range_parts(&group, None, 0, &mut parts);
        }
    } else {
        let first_page = entries[0].page + 1;
        if first_page > 1 {
            let before: Vec<_> = blocks
                .iter()
                .filter(|(number, _)| *number < first_page)
                .cloned()
                .collect();
            if !before.is_empty() {
                let label = pages_label(1, first_page - 1);
                page_range_parts(&before, Some(&label), 0, &mut parts);
            }
        }
        for (index, entry) in entries.iter().enumerate() {
            let from = entry.page + 1;
            let to = entries
                .get(index + 1)
                .map_or(u32::MAX, |next| next.page + 1);
            let section: Vec<_> = blocks
                .iter()
                .filter(|(number, _)| *number >= from && *number < to)
                .cloned()
                .collect();
            if section.is_empty() {
                continue;
            }
            let label = part_label(&entry.title).unwrap_or_else(|| pages_label(from, from));
            page_range_parts(&section, Some(&label), entry.level, &mut parts);
        }
    }
    let mut cut = pdf.cut;
    if parts.len() > MAX_MATERIAL_PARTS {
        parts.truncate(MAX_MATERIAL_PARTS);
        cut = true;
    }
    Ok(MaterialText {
        kind: MaterialFileKind::Pdf,
        parts,
        cut,
        unreadable_pages: u32::try_from(unreadable).unwrap_or(u32::MAX),
        pictures: Vec::new(),
    })
}

// ---------------------------------------------------------------------------------------------
// The store (F6)
// ---------------------------------------------------------------------------------------------

type OpenFiles = BoundConnection<Connection>;

/// What all attached files together may hold.
#[derive(Clone, Copy, Debug)]
struct StoreBounds {
    text_bytes: u64,
    picture_bytes: u64,
}

impl StoreBounds {
    const STORE: Self = Self {
        text_bytes: MAX_MATERIAL_STORE_TEXT_BYTES,
        picture_bytes: MAX_MATERIAL_STORE_PICTURE_BYTES,
    };
}

/// Process-wide owner of `coach/material-files.db3`.
pub(crate) struct MaterialFileStore {
    store: Arc<CoachSqliteStore<OpenFiles>>,
    /// Materials whose attach or save runs; a second write of the same material is `Busy`.
    attaching: Arc<TurnSlots<String, MAX_TRAINING_MATERIALS>>,
    /// Whether this session's sweep ran.
    swept: AtomicBool,
    chosen: ChosenFiles,
    bounds: StoreBounds,
}

impl Default for MaterialFileStore {
    fn default() -> Self {
        Self::new()
    }
}

impl MaterialFileStore {
    pub(crate) fn new() -> Self {
        Self::with_store_bounds(StoreBounds::STORE)
    }

    fn with_store_bounds(bounds: StoreBounds) -> Self {
        Self {
            store: Arc::new(CoachSqliteStore::new("material files")),
            attaching: Arc::default(),
            swept: AtomicBool::new(false),
            chosen: ChosenFiles::default(),
            bounds,
        }
    }

    /// Acquires the app-data root for `app` during startup.
    pub(crate) fn configure_for_app(
        &self,
        app: &tauri::AppHandle,
        app_data_locked: bool,
    ) -> Result<(), Error> {
        self.store.configure_for_app(app, app_data_locked)
    }

    #[cfg(test)]
    pub(crate) fn for_test(app_data: AppDataDir) -> Arc<Self> {
        Self::for_test_with_bounds(app_data, StoreBounds::STORE)
    }

    #[cfg(test)]
    fn for_test_with_bounds(app_data: AppDataDir, bounds: StoreBounds) -> Arc<Self> {
        let store = Arc::new(Self::with_store_bounds(bounds));
        store.store.configure_for_test(app_data, true);
        store
    }

    /// Cancels running statements and drops the connection and the chosen files on exit.
    pub(crate) async fn shutdown(&self) {
        self.chosen.clear();
        self.store.shutdown().await;
    }

    /// The guard of one material's attach or save, or `Busy` while another attach or save of it
    /// runs. Dropping it frees the material on every way that write ends, Cancel included.
    pub(crate) fn begin_attach(
        &self,
        material_id: &str,
    ) -> Result<TurnSlot<String, MAX_TRAINING_MATERIALS>, CoachError> {
        self.attaching.take_key(material_id.to_owned())
    }

    async fn run<R, F>(&self, operation: &'static str, work: F) -> Result<R, MaterialStoreError>
    where
        R: Send + 'static,
        F: FnOnce(
                &mut OpenFiles,
                &CancellationToken,
            ) -> Result<R, StoreOpError<MaterialStoreError>>
            + Send
            + 'static,
    {
        map_store_run(self.store.run(operation, open_or_recreate, work).await)
    }

    /// [`Self::run`] that also stops on the Coach turn's cancellation.
    async fn run_for_turn<R, F>(
        &self,
        operation: &'static str,
        turn: &CancellationToken,
        work: F,
    ) -> Result<R, MaterialStoreError>
    where
        R: Send + 'static,
        F: FnOnce(
                &mut OpenFiles,
                &CancellationToken,
            ) -> Result<R, StoreOpError<MaterialStoreError>>
            + Send
            + 'static,
    {
        map_store_run(
            self.store
                .run_with_caller(operation, turn, open_or_recreate, work)
                .await,
        )
    }

    /// One stored file's summary, or `None`; stops on the turn's cancellation.
    pub(crate) async fn summary(
        &self,
        material_id: String,
        turn: &CancellationToken,
    ) -> Result<Option<MaterialFileInfo>, MaterialStoreError> {
        self.run_for_turn("summary", turn, move |open, _cancel| {
            read_summary(open, &material_id)
        })
        .await
    }

    /// The file of `material_id` and the entries of its parts `offset + 1` to `offset + limit`, or
    /// `None` when the material has no file.
    pub(crate) async fn contents(
        &self,
        material_id: String,
        offset: u32,
        limit: u32,
        turn: &CancellationToken,
    ) -> Result<Option<(MaterialFileInfo, Vec<MaterialPartEntry>)>, MaterialStoreError> {
        self.run_for_turn("contents", turn, move |open, cancel| {
            let Some(info) = read_summary(open, &material_id)? else {
                return Ok(None);
            };
            let mut select = open.prepare(
                "SELECT Ord, Label, Level, PageFrom, PageTo, LENGTH(Text) FROM MaterialParts \
                 WHERE MaterialId = ?1 ORDER BY Ord LIMIT ?2 OFFSET ?3",
            )?;
            let rows = select.query_map(params![material_id, limit, offset], |row| {
                Ok(MaterialPartEntry {
                    number: row.get(0)?,
                    label: row.get(1)?,
                    level: row.get(2)?,
                    page_from: row.get(3)?,
                    page_to: row.get(4)?,
                    chars: row.get(5)?,
                })
            })?;
            let mut entries = Vec::new();
            for row in rows {
                if cancel.is_cancelled() {
                    return Err(StoreOpError::Cancelled);
                }
                entries.push(row?);
            }
            Ok(Some((info, entries)))
        })
        .await
    }

    /// The file of `material_id` and its part `number` (from 1; `None` outside the file's parts),
    /// or `None` when the material has no file.
    pub(crate) async fn read_part(
        &self,
        material_id: String,
        number: u32,
        turn: &CancellationToken,
    ) -> Result<Option<(MaterialFileInfo, Option<MaterialPart>)>, MaterialStoreError> {
        use rusqlite::OptionalExtension as _;
        self.run_for_turn("read_part", turn, move |open, _cancel| {
            let Some(info) = read_summary(open, &material_id)? else {
                return Ok(None);
            };
            let part = open
                .query_row(
                    "SELECT Label, Level, PageFrom, PageTo, Text, LineContinues \
                     FROM MaterialParts WHERE MaterialId = ?1 AND Ord = ?2",
                    params![material_id, number],
                    row_to_part,
                )
                .optional()?;
            Ok(Some((info, part)))
        })
        .await
    }

    /// The pictures of `material_id` without their bytes, in marker order; none for a material
    /// without a file or without pictures.
    pub(crate) async fn picture_states(
        &self,
        material_id: String,
        turn: &CancellationToken,
    ) -> Result<Vec<MaterialPicture>, MaterialStoreError> {
        self.run_for_turn("picture_states", turn, move |open, cancel| {
            let mut select = open.prepare(
                "SELECT Number, PhotoId, Reading FROM MaterialPictures WHERE MaterialId = ?1 \
                 ORDER BY Number",
            )?;
            let rows = select.query_map([&material_id], |row| {
                Ok((
                    row.get::<_, u32>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ))
            })?;
            let mut pictures = Vec::new();
            for row in rows {
                if cancel.is_cancelled() {
                    return Err(StoreOpError::Cancelled);
                }
                let (number, photo_id, reading) = row?;
                let reading = reading
                    .map(|raw| serde_json::from_str(&raw))
                    .transpose()
                    .map_err(|_| StoreOpError::Domain(MaterialStoreError::Storage))?;
                pictures.push(MaterialPicture {
                    number,
                    photo_id,
                    reading,
                });
            }
            Ok(pictures)
        })
        .await
    }

    /// The stored JPEG with the id `photo_id` of `material_id`, or `None` when the file was
    /// replaced or removed since.
    pub(crate) async fn picture_bytes(
        &self,
        material_id: String,
        photo_id: String,
        turn: &CancellationToken,
    ) -> Result<Option<Vec<u8>>, MaterialStoreError> {
        use rusqlite::OptionalExtension as _;
        self.run_for_turn("picture_bytes", turn, move |open, _cancel| {
            Ok(open
                .query_row(
                    "SELECT Jpeg FROM MaterialPictures WHERE MaterialId = ?1 AND PhotoId = ?2 \
                     LIMIT 1",
                    [&material_id, &photo_id],
                    |row| row.get(0),
                )
                .optional()?)
        })
        .await
    }

    /// Keeps the reading of one picture with it. `false` when the file was replaced or removed
    /// since, so nothing was stored.
    pub(crate) async fn store_picture_reading(
        &self,
        material_id: String,
        picture: (u32, String),
        reading: &PictureReading,
        turn: &CancellationToken,
    ) -> Result<bool, MaterialStoreError> {
        let raw = serde_json::to_string(reading).map_err(|_| MaterialStoreError::Storage)?;
        self.run_for_turn("store_picture_reading", turn, move |open, _cancel| {
            let (number, photo_id) = picture;
            let changed = open.execute(
                "UPDATE MaterialPictures SET Reading = ?1 \
                 WHERE MaterialId = ?2 AND Number = ?3 AND PhotoId = ?4",
                params![raw, material_id, number, photo_id],
            )?;
            Ok(changed > 0)
        })
        .await
    }

    /// The parts that contain `query`, in one material or in all,
    /// at most `max_hits`, each with [`match_snippet`]'s text. Only rows of the materials in `live`
    /// are read, so the rows of a deleted material that wait for the sweep never take a hit's place.
    /// The parts are read row by row; the turn's cancellation or the store's shutdown stops the
    /// scan between two rows.
    pub(crate) async fn search(
        &self,
        query: FoldedSearchText,
        material_id: Option<String>,
        live: HashSet<String>,
        max_hits: usize,
        context_chars: usize,
        turn: &CancellationToken,
    ) -> Result<MaterialHits, MaterialStoreError> {
        self.run_for_turn("search", turn, move |open, cancel| {
            let mut select = open.prepare(
                "SELECT MaterialId, Ord, Label, Text FROM MaterialParts \
                 WHERE (?1 IS NULL OR MaterialId = ?1) ORDER BY MaterialId, Ord",
            )?;
            let mut rows = select.query([&material_id])?;
            let mut found = MaterialHits::default();
            while let Some(row) = rows.next()? {
                if cancel.is_cancelled() {
                    return Err(StoreOpError::Cancelled);
                }
                let id = row.get_ref(0)?.as_str().map_err(rusqlite::Error::from)?;
                if !live.contains(id) {
                    continue;
                }
                let text = row.get_ref(3)?.as_str().map_err(rusqlite::Error::from)?;
                let Some(snippet) = match_snippet(text, &query, context_chars) else {
                    continue;
                };
                if found.hits.len() == max_hits {
                    found.more = true;
                    break;
                }
                found.hits.push(MaterialHit {
                    material_id: row.get(0)?,
                    number: row.get(1)?,
                    label: row.get(2)?,
                    snippet,
                });
            }
            Ok(found)
        })
        .await
    }
}

impl StoreDomainError for MaterialStoreError {
    fn unavailable() -> Self {
        Self::Unavailable
    }
    fn storage() -> Self {
        Self::Storage
    }
    fn cancelled() -> Self {
        Self::Cancelled
    }
}

impl MaterialFileStore {
    /// Stores `text` as the file of `material_id`, replacing an earlier one, in one transaction.
    pub(crate) async fn store_file(
        &self,
        material_id: String,
        name: String,
        source_bytes: u64,
        text: MaterialText,
    ) -> Result<MaterialFileInfo, MaterialStoreError> {
        self.store_over(material_id, name, source_bytes, text, EditBase::Replace)
            .await
    }

    /// [`Self::store_file`] over the file the player's editor loaded: refused with
    /// [`MaterialStoreError::Conflict`] when `base` no longer names the stored file. The check and
    /// the write are one transaction, because a Coach edit does not take the attach guard.
    async fn store_over(
        &self,
        material_id: String,
        name: String,
        source_bytes: u64,
        text: MaterialText,
        base: EditBase,
    ) -> Result<MaterialFileInfo, MaterialStoreError> {
        let bounds = self.bounds;
        self.run("store_file", move |open, cancel| {
            write_file(
                open,
                material_id,
                name,
                source_bytes,
                &text,
                bounds,
                base,
                cancel,
            )
        })
        .await
    }

    /// Replaces the text of `material_id` with `text` for a Coach edit (area 3, D-files), keeping
    /// the file it replaces under `key` for undo ([`Self::swap_kept`]). Only a text file, or no
    /// file, is replaced; a PDF, PGN or Word file answers [`TextReplacement::NotText`].
    pub(crate) async fn replace_text_keeping(
        &self,
        material_id: String,
        key: String,
        name: String,
        text: MaterialText,
    ) -> Result<TextReplacement, MaterialStoreError> {
        let bounds = self.bounds;
        let source_bytes = text.text_bytes() as u64;
        self.run("replace_text_keeping", move |open, cancel| {
            let tx = open.unchecked_transaction()?;
            tx.execute_batch(MATERIAL_UNDO_SQL)?;
            let current = snapshot_material_file(&tx, &material_id)?;
            if let Some(file) = &current.file {
                if file.kind != MaterialFileKind::Text.as_str() {
                    return Ok(TextReplacement::NotText);
                }
            }
            // One transaction: a failed write keeps neither the new text nor the kept one, and
            // drops no older kept text.
            keep_snapshot(&tx, &key, &material_id, &current)?;
            write_file_in(&tx, material_id, name, source_bytes, &text, bounds, cancel)?;
            tx.commit()?;
            Ok(TextReplacement::Replaced)
        })
        .await
    }

    /// Swaps the material's current file with the one kept under `key`: an undo puts the kept
    /// text back (or removes the file when there was none) and keeps the Coach's text under the
    /// same key, so a second swap rolls the undo back. `false` when nothing is kept under `key`.
    pub(crate) async fn swap_kept(
        &self,
        material_id: String,
        key: String,
    ) -> Result<bool, MaterialStoreError> {
        self.run("swap_kept", move |open, _cancel| {
            let tx = open.unchecked_transaction()?;
            tx.execute_batch(MATERIAL_UNDO_SQL)?;
            let kept: Option<(String, String)> = tx
                .query_row(
                    "SELECT MaterialId, Snapshot FROM MaterialUndo WHERE ChangeKey = ?1",
                    [&key],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()?;
            let Some((kept_material, raw)) = kept else {
                return Ok(false);
            };
            if kept_material != material_id {
                return Err(StoreOpError::Domain(MaterialStoreError::Storage));
            }
            let kept: KeptMaterialFile = serde_json::from_str(&raw)
                .map_err(|_| StoreOpError::Domain(MaterialStoreError::Storage))?;
            let current = snapshot_material_file(&tx, &material_id)?;
            delete_material_rows(&tx, &material_id)?;
            restore_material_file(&tx, &material_id, &kept)?;
            keep_snapshot(&tx, &key, &material_id, &current)?;
            tx.commit()?;
            Ok(true)
        })
        .await
    }

    /// Forgets the file kept under `key` (its change was undone, or the edit was taken back).
    pub(crate) async fn drop_kept(&self, key: String) -> Result<(), MaterialStoreError> {
        self.run("drop_kept", move |open, _cancel| {
            open.execute_batch(MATERIAL_UNDO_SQL)?;
            open.execute("DELETE FROM MaterialUndo WHERE ChangeKey = ?1", [&key])?;
            Ok(())
        })
        .await
    }

    /// The keys of `keys` that still keep a file.
    pub(crate) async fn kept_keys(
        &self,
        keys: Vec<String>,
    ) -> Result<HashSet<String>, MaterialStoreError> {
        self.run("kept_keys", move |open, _cancel| {
            open.execute_batch(MATERIAL_UNDO_SQL)?;
            let mut found = HashSet::new();
            let mut select = open.prepare("SELECT 1 FROM MaterialUndo WHERE ChangeKey = ?1")?;
            for key in keys {
                if select.exists([&key])? {
                    found.insert(key);
                }
            }
            Ok(found)
        })
        .await
    }

    /// Removes the file of `material_id`; a material without a file is not an error.
    pub(crate) async fn remove_file(&self, material_id: String) -> Result<(), MaterialStoreError> {
        self.run("remove_file", move |open, _cancel| {
            let tx = open.unchecked_transaction()?;
            delete_material_rows(&tx, &material_id)?;
            tx.commit()?;
            Ok(())
        })
        .await
    }

    /// Deletes every row whose material is not in `keep`.
    async fn delete_other_than(&self, keep: HashSet<String>) -> Result<usize, MaterialStoreError> {
        self.run("sweep", move |open, cancel| {
            let tx = open.unchecked_transaction()?;
            let mut stored = Vec::new();
            {
                let mut select = tx.prepare(
                    "SELECT MaterialId FROM MaterialFiles \
                     UNION SELECT DISTINCT MaterialId FROM MaterialParts \
                     UNION SELECT DISTINCT MaterialId FROM MaterialPictures",
                )?;
                let rows = select.query_map([], |row| row.get::<_, String>(0))?;
                for row in rows {
                    if cancel.is_cancelled() {
                        return Err(StoreOpError::Cancelled);
                    }
                    stored.push(row?);
                }
            }
            let mut removed = 0;
            for id in stored.iter().filter(|id| !keep.contains(*id)) {
                delete_material_rows(&tx, id)?;
                removed += 1;
            }
            tx.commit()?;
            Ok(removed)
        })
        .await
    }

    /// The sweep: reads the notebook's material identifiers and those of deleted materials a Coach
    /// undo can still bring back, then deletes the rows of other identifiers (two operations, one
    /// after the other). A notebook that cannot be read leaves
    /// the rows; a cancelled read is `Cancelled`. Answers the identifiers
    /// of the materials that exist, when it read them.
    async fn sweep(
        &self,
        notebook: &Arc<NotebookStore>,
    ) -> Result<Option<HashSet<String>>, MaterialStoreError> {
        let (ids, restorable) = match notebook.material_ids_for_sweep().await {
            Ok(ids) => ids,
            Err(NotebookError::Cancelled) => return Err(MaterialStoreError::Cancelled),
            Err(error) => {
                log::warn!("material files: sweep skipped, notebook not readable: {error:?}");
                return Ok(None);
            }
        };
        match self
            .delete_other_than(ids.union(&restorable).cloned().collect())
            .await
        {
            Ok(removed) => {
                if removed > 0 {
                    log::info!("material files: swept the files of {removed} deleted materials");
                }
            }
            Err(MaterialStoreError::Cancelled) => return Err(MaterialStoreError::Cancelled),
            Err(error) => {
                log::warn!("material files: sweep failed: {}", error.category());
            }
        }
        Ok(Some(ids))
    }

    /// The file summaries of the materials `ids` (all stored files for `None`): the one reader of
    /// them, for the list, the export, the briefing and the Coach's tools. The first call of a
    /// session runs the sweep first.
    pub(crate) async fn file_summaries(
        &self,
        notebook: &Arc<NotebookStore>,
        ids: Option<Vec<String>>,
    ) -> Result<HashMap<String, MaterialFileInfo>, MaterialStoreError> {
        if !self.swept.swap(true, Ordering::SeqCst) {
            if let Err(error) = self.sweep(notebook).await {
                self.swept.store(false, Ordering::SeqCst);
                return Err(error);
            }
        }
        self.run("file_summaries", move |open, cancel| {
            let mut out = HashMap::new();
            let mut select = open.prepare(&format!(
                "{SUMMARY_SQL} WHERE (?1 IS NULL OR MaterialId = ?1)"
            ))?;
            let mut read = |id: Option<&str>| -> Result<(), StoreOpError<MaterialStoreError>> {
                let rows = select.query_map([id], row_to_info)?;
                for row in rows {
                    if cancel.is_cancelled() {
                        return Err(StoreOpError::Cancelled);
                    }
                    if let Some(info) = row? {
                        out.insert(info.material_id.clone(), info);
                    }
                }
                Ok(())
            };
            match &ids {
                Some(ids) => {
                    for id in ids {
                        read(Some(id))?;
                    }
                }
                None => read(None)?,
            }
            Ok(out)
        })
        .await
    }

    /// The pictures of one stored file, in marker order.
    #[cfg(test)]
    pub(crate) async fn pictures(
        &self,
        material_id: String,
    ) -> Result<Vec<Option<Vec<u8>>>, MaterialStoreError> {
        self.run("pictures", move |open, _cancel| {
            let mut select = open.prepare(
                "SELECT Jpeg FROM MaterialPictures WHERE MaterialId = ?1 ORDER BY Number",
            )?;
            let rows = select.query_map([&material_id], |row| row.get(0))?;
            Ok(rows.collect::<Result<Vec<_>, _>>()?)
        })
        .await
    }

    /// The parts of one stored file, in order.
    #[cfg(test)]
    pub(crate) async fn parts(
        &self,
        material_id: String,
    ) -> Result<Vec<MaterialPart>, MaterialStoreError> {
        self.run("parts", move |open, _cancel| {
            let mut select = open.prepare(
                "SELECT Label, Level, PageFrom, PageTo, Text, LineContinues \
                 FROM MaterialParts WHERE MaterialId = ?1 ORDER BY Ord",
            )?;
            let rows = select.query_map([&material_id], row_to_part)?;
            Ok(rows.collect::<Result<Vec<_>, _>>()?)
        })
        .await
    }
}

/// One attach, replace or save as one transaction, refused when `base` does not name the stored
/// file; see [`write_file_in`].
#[allow(clippy::too_many_arguments)]
fn write_file(
    connection: &Connection,
    material_id: String,
    name: String,
    source_bytes: u64,
    text: &MaterialText,
    bounds: StoreBounds,
    base: EditBase,
    cancel: &CancellationToken,
) -> Result<MaterialFileInfo, StoreOpError<MaterialStoreError>> {
    let tx = connection.unchecked_transaction()?;
    if !base.allows(stored_version(&tx, &material_id)?.map(|version| version as f64)) {
        return Err(StoreOpError::Domain(MaterialStoreError::Conflict));
    }
    let info = write_file_in(&tx, material_id, name, source_bytes, text, bounds, cancel)?;
    tx.commit()?;
    Ok(info)
}

/// The version of a material's stored file ([`MaterialFileInfo::added_at`]), or `None` without one.
fn stored_version(tx: &Connection, material_id: &str) -> rusqlite::Result<Option<i64>> {
    tx.query_row(
        "SELECT AddedAt FROM MaterialFiles WHERE MaterialId = ?1",
        [material_id],
        |row| row.get(0),
    )
    .optional()
}

/// The stored readings of a material's pictures by picture id, as JSON. Of a picture that occurs
/// more than once with different readings, the one that read the most boards is kept. A reading that
/// does not parse is left out: kept, it would make the new file unreadable as it did the old one.
fn readings_by_picture(
    tx: &Connection,
    material_id: &str,
) -> rusqlite::Result<HashMap<String, String>> {
    let mut select = tx.prepare(
        "SELECT PhotoId, Reading FROM MaterialPictures \
         WHERE MaterialId = ?1 AND PhotoId IS NOT NULL AND Reading IS NOT NULL ORDER BY Number",
    )?;
    let rows = select.query_map([material_id], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;
    let mut readings: HashMap<String, (usize, String)> = HashMap::new();
    for row in rows {
        let (photo_id, raw) = row?;
        let read = match serde_json::from_str::<PictureReading>(&raw) {
            Ok(reading) => reading.read_count(),
            Err(error) => {
                log::warn!(
                    "material files: a stored reading does not parse and is dropped \
                     (material_id={material_id}): {error}"
                );
                continue;
            }
        };
        if readings.get(&photo_id).is_none_or(|(kept, _)| read > *kept) {
            readings.insert(photo_id, (read, raw));
        }
    }
    Ok(readings
        .into_iter()
        .map(|(photo_id, (_, raw))| (photo_id, raw))
        .collect())
}

/// Deletes every row of one material: its file, the parts and the pictures.
fn delete_material_rows(tx: &Connection, material_id: &str) -> rusqlite::Result<()> {
    for statement in [
        "DELETE FROM MaterialPictures WHERE MaterialId = ?1",
        "DELETE FROM MaterialParts WHERE MaterialId = ?1",
        "DELETE FROM MaterialFiles WHERE MaterialId = ?1",
    ] {
        tx.execute(statement, [material_id])?;
    }
    Ok(())
}

/// Whether `added` bytes fit under `max_total` beside the `others` already stored.
fn fits_store_bound(others: i64, added: usize, max_total: u64) -> bool {
    u64::try_from(others)
        .unwrap_or(u64::MAX)
        .saturating_add(added as u64)
        <= max_total
}

/// Writes a material's file rows inside the caller's transaction, which makes an attach or a
/// replace one step: the earlier rows go, and the file row, every part and every picture are
/// written, or nothing is. A picture the replaced file also had keeps its reading.
fn write_file_in(
    tx: &Connection,
    material_id: String,
    name: String,
    source_bytes: u64,
    text: &MaterialText,
    bounds: StoreBounds,
    cancel: &CancellationToken,
) -> Result<MaterialFileInfo, StoreOpError<MaterialStoreError>> {
    let text_bytes = text.text_bytes() as u64;
    let other_text: i64 = tx.query_row(
        "SELECT COALESCE(SUM(TextBytes), 0) FROM MaterialFiles WHERE MaterialId != ?1",
        [&material_id],
        |row| row.get(0),
    )?;
    let other_pictures: i64 = tx.query_row(
        "SELECT COALESCE(SUM(LENGTH(Jpeg)), 0) FROM MaterialPictures WHERE MaterialId != ?1",
        [&material_id],
        |row| row.get(0),
    )?;
    if !fits_store_bound(other_text, text.text_bytes(), bounds.text_bytes)
        || !fits_store_bound(other_pictures, text.picture_bytes(), bounds.picture_bytes)
    {
        return Err(StoreOpError::Domain(MaterialStoreError::Full));
    }
    // Never the version of the file it replaces, also within one millisecond or after the clock
    // was set back.
    let added_at = stored_version(tx, &material_id)?
        .map_or(now_millis(), |replaced| now_millis().max(replaced + 1));
    let readings = readings_by_picture(tx, &material_id)?;
    delete_material_rows(tx, &material_id)?;
    let parts = u32::try_from(text.parts.len()).unwrap_or(u32::MAX);
    tx.execute(
        "INSERT INTO MaterialFiles (MaterialId, Name, Kind, SourceBytes, TextBytes, Parts, \
         Cut, UnreadablePages, AddedAt) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            material_id,
            name,
            text.kind.as_str(),
            i64::try_from(source_bytes).unwrap_or(i64::MAX),
            i64::try_from(text_bytes).unwrap_or(i64::MAX),
            parts,
            i32::from(text.cut),
            text.unreadable_pages,
            added_at,
        ],
    )?;
    {
        let mut insert = tx.prepare(
            "INSERT INTO MaterialParts (MaterialId, Ord, Label, Level, PageFrom, PageTo, \
             Text, LineContinues) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        )?;
        for (index, part) in text.parts.iter().enumerate() {
            if cancel.is_cancelled() {
                return Err(StoreOpError::Cancelled);
            }
            insert.execute(params![
                material_id,
                index + 1,
                part.label,
                part.level,
                part.page_from,
                part.page_to,
                part.text,
                part.line_continues,
            ])?;
        }
        let mut insert = tx.prepare(
            "INSERT INTO MaterialPictures (MaterialId, Number, Jpeg, PhotoId, Reading) \
             VALUES (?1, ?2, ?3, ?4, ?5)",
        )?;
        for (index, picture) in text.pictures.iter().enumerate() {
            if cancel.is_cancelled() {
                return Err(StoreOpError::Cancelled);
            }
            let photo_id = picture.as_deref().map(photo_id);
            let reading = photo_id.as_ref().and_then(|id| readings.get(id));
            insert.execute(params![material_id, index + 1, picture, photo_id, reading])?;
        }
    }
    Ok(MaterialFileInfo {
        material_id,
        name,
        kind: text.kind,
        parts,
        text_bytes: u32::try_from(text_bytes).unwrap_or(u32::MAX),
        cut: text.cut,
        unreadable_pages: text.unreadable_pages,
        pictures: text.kept_pictures(),
        pictures_missing: false,
        added_at,
    })
}

/// Whether a part stored before Studio recorded `LineContinues` breaks off inside a line: a split
/// fills a part up to the next character and leaves no line end in it. Such a row cannot be told
/// from a whole line of exactly that length, which is why new rows record it.
fn looks_split_inside_a_line(text: &str) -> bool {
    text.len() + char::MAX.len_utf8() > MAX_MATERIAL_PART_BYTES && !text.contains('\n')
}

fn row_to_part(row: &rusqlite::Row<'_>) -> rusqlite::Result<MaterialPart> {
    let text: String = row.get(4)?;
    let line_continues = row
        .get::<_, Option<bool>>(5)?
        .unwrap_or_else(|| looks_split_inside_a_line(&text));
    Ok(MaterialPart {
        label: row.get(0)?,
        level: row.get(1)?,
        page_from: row.get(2)?,
        page_to: row.get(3)?,
        text,
        line_continues,
    })
}

/// One picture of an attached Word document, without its bytes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct MaterialPicture {
    /// The number of its marker in the text, from 1.
    pub number: u32,
    /// The id it has as a lesson's picture; `None` when it could not be kept from the file.
    pub photo_id: Option<String>,
    pub reading: Option<PictureReading>,
}

/// The columns of a summary, in [`row_to_info`]'s order. A Word file without a picture row whose
/// text has a marker was attached before its pictures were kept.
const SUMMARY_SQL: &str = "SELECT MaterialId, Name, Kind, Parts, TextBytes, Cut, UnreadablePages, \
    (SELECT COUNT(Jpeg) FROM MaterialPictures \
        WHERE MaterialPictures.MaterialId = MaterialFiles.MaterialId), \
    Kind = 'word' \
        AND NOT EXISTS (SELECT 1 FROM MaterialPictures \
            WHERE MaterialPictures.MaterialId = MaterialFiles.MaterialId) \
        AND EXISTS (SELECT 1 FROM MaterialParts \
            WHERE MaterialParts.MaterialId = MaterialFiles.MaterialId \
              AND INSTR(MaterialParts.Text, '[picture ') > 0), \
    AddedAt \
    FROM MaterialFiles";

/// One stored file's summary, or `None`.
fn read_summary(
    open: &Connection,
    material_id: &str,
) -> Result<Option<MaterialFileInfo>, StoreOpError<MaterialStoreError>> {
    use rusqlite::OptionalExtension as _;
    Ok(open
        .query_row(
            &format!("{SUMMARY_SQL} WHERE MaterialId = ?1"),
            [material_id],
            row_to_info,
        )
        .optional()?
        .flatten())
}

/// A summary row; `None` for a row of an unknown kind (written by a newer build of the same
/// schema version), which is then left out.
fn row_to_info(row: &rusqlite::Row<'_>) -> rusqlite::Result<Option<MaterialFileInfo>> {
    let kind: String = row.get(2)?;
    let Some(kind) = MaterialFileKind::parse(&kind) else {
        return Ok(None);
    };
    Ok(Some(MaterialFileInfo {
        material_id: row.get(0)?,
        name: row.get(1)?,
        kind,
        parts: row.get(3)?,
        text_bytes: row.get(4)?,
        cut: row.get::<_, i32>(5)? != 0,
        unreadable_pages: row.get(6)?,
        pictures: row.get(7)?,
        pictures_missing: row.get(8)?,
        added_at: row.get(9)?,
    }))
}

/// Most files kept for the undo of a Coach text replacement (area 3, D-files).
pub(crate) const MAX_MATERIAL_UNDO_KEPT: i64 = 20;
/// Most bytes the kept files hold together.
pub(crate) const MAX_MATERIAL_UNDO_BYTES: i64 = 32 * 1024 * 1024;

/// The table of kept files, created on first use: no schema version changes, so an older store
/// is never reset for it and an older Studio still opens the file (it checks only its tables).
const MATERIAL_UNDO_SQL: &str = "CREATE TABLE IF NOT EXISTS MaterialUndo ( \
    ChangeKey TEXT PRIMARY KEY NOT NULL, \
    MaterialId TEXT NOT NULL, \
    Snapshot TEXT NOT NULL, \
    Bytes INTEGER NOT NULL, \
    KeptAt INTEGER NOT NULL)";

/// The pictures of attached Word documents: `Number` is the marker's, `Jpeg` is `NULL` for a drawing
/// that could not be read, `PhotoId` is the id the picture has as a lesson's picture, and `Reading`
/// is the Coach's reading of its boards ([`PictureReading`] as JSON), `NULL` until it was read.
/// Created whenever the store opens, without a schema version of its own,
/// because another version would recreate every older store empty.
const MATERIAL_PICTURES_SQL: &str = "CREATE TABLE IF NOT EXISTS MaterialPictures ( \
    MaterialId TEXT NOT NULL, \
    Number INTEGER NOT NULL, \
    Jpeg BLOB, \
    PhotoId TEXT, \
    Reading TEXT, \
    PRIMARY KEY (MaterialId, Number))";

/// What a Coach text replacement came to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum TextReplacement {
    /// The text was replaced, the previous file rows kept for undo.
    Replaced,
    /// The material's file is a PDF, PGN or Word file, which the Coach does not replace.
    NotText,
}

#[derive(Debug, Serialize, Deserialize)]
struct KeptFileRow {
    name: String,
    kind: String,
    source_bytes: i64,
    text_bytes: i64,
    parts: i64,
    cut: i64,
    unreadable_pages: i64,
    added_at: i64,
}

#[derive(Debug, Serialize, Deserialize)]
struct KeptPartRow {
    ord: i64,
    label: String,
    level: i64,
    page_from: Option<i64>,
    page_to: Option<i64>,
    text: String,
    /// `None` for a part stored, or a file kept, before Studio recorded it.
    line_continues: Option<bool>,
}

/// A material's file rows as an undo keeps them; `file: None` is "no file".
#[derive(Debug, Serialize, Deserialize)]
struct KeptMaterialFile {
    file: Option<KeptFileRow>,
    parts: Vec<KeptPartRow>,
}

fn snapshot_material_file(
    conn: &Connection,
    material_id: &str,
) -> rusqlite::Result<KeptMaterialFile> {
    let file = conn
        .query_row(
            "SELECT Name, Kind, SourceBytes, TextBytes, Parts, Cut, UnreadablePages, AddedAt \
             FROM MaterialFiles WHERE MaterialId = ?1",
            [material_id],
            |row| {
                Ok(KeptFileRow {
                    name: row.get(0)?,
                    kind: row.get(1)?,
                    source_bytes: row.get(2)?,
                    text_bytes: row.get(3)?,
                    parts: row.get(4)?,
                    cut: row.get(5)?,
                    unreadable_pages: row.get(6)?,
                    added_at: row.get(7)?,
                })
            },
        )
        .optional()?;
    let mut select = conn.prepare(
        "SELECT Ord, Label, Level, PageFrom, PageTo, Text, LineContinues FROM MaterialParts \
         WHERE MaterialId = ?1 ORDER BY Ord",
    )?;
    let parts = select
        .query_map([material_id], |row| {
            Ok(KeptPartRow {
                ord: row.get(0)?,
                label: row.get(1)?,
                level: row.get(2)?,
                page_from: row.get(3)?,
                page_to: row.get(4)?,
                text: row.get(5)?,
                line_continues: row.get(6)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(KeptMaterialFile { file, parts })
}

fn restore_material_file(
    conn: &Connection,
    material_id: &str,
    kept: &KeptMaterialFile,
) -> rusqlite::Result<()> {
    let Some(file) = &kept.file else {
        return Ok(());
    };
    conn.execute(
        "INSERT INTO MaterialFiles (MaterialId, Name, Kind, SourceBytes, TextBytes, Parts, \
         Cut, UnreadablePages, AddedAt) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            material_id,
            file.name,
            file.kind,
            file.source_bytes,
            file.text_bytes,
            file.parts,
            file.cut,
            file.unreadable_pages,
            file.added_at,
        ],
    )?;
    let mut insert = conn.prepare(
        "INSERT INTO MaterialParts (MaterialId, Ord, Label, Level, PageFrom, PageTo, Text, \
         LineContinues) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
    )?;
    for part in &kept.parts {
        insert.execute(params![
            material_id,
            part.ord,
            part.label,
            part.level,
            part.page_from,
            part.page_to,
            part.text,
            part.line_continues,
        ])?;
    }
    Ok(())
}

/// Keeps `snapshot` under `key` and drops the oldest kept files past the bounds.
fn keep_snapshot(
    conn: &Connection,
    key: &str,
    material_id: &str,
    snapshot: &KeptMaterialFile,
) -> Result<(), StoreOpError<MaterialStoreError>> {
    let raw = serde_json::to_string(snapshot)
        .map_err(|_| StoreOpError::Domain(MaterialStoreError::Storage))?;
    conn.execute(
        "INSERT OR REPLACE INTO MaterialUndo (ChangeKey, MaterialId, Snapshot, Bytes, KeptAt) \
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            key,
            material_id,
            &raw,
            i64::try_from(raw.len()).unwrap_or(i64::MAX),
            now_millis()
        ],
    )?;
    conn.execute(
        "DELETE FROM MaterialUndo WHERE ChangeKey NOT IN ( \
            SELECT ChangeKey FROM MaterialUndo ORDER BY KeptAt DESC, rowid DESC LIMIT ?1)",
        [MAX_MATERIAL_UNDO_KEPT],
    )?;
    // Past the byte bound the oldest go, never the one just kept.
    loop {
        let total: i64 = conn.query_row(
            "SELECT COALESCE(SUM(Bytes), 0) FROM MaterialUndo",
            [],
            |row| row.get(0),
        )?;
        if total <= MAX_MATERIAL_UNDO_BYTES {
            break;
        }
        let removed = conn.execute(
            "DELETE FROM MaterialUndo WHERE ChangeKey = ( \
                SELECT ChangeKey FROM MaterialUndo WHERE ChangeKey != ?1 \
                ORDER BY KeptAt ASC, rowid ASC LIMIT 1)",
            [key],
        )?;
        if removed == 0 {
            break;
        }
    }
    Ok(())
}

fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}

fn open_or_recreate(app_data: &AppDataDir, _cancel: &CancellationToken) -> OpenOutcome<OpenFiles> {
    let schema = format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         CREATE TABLE MaterialFiles ( \
             MaterialId TEXT PRIMARY KEY NOT NULL, \
             Name TEXT NOT NULL, \
             Kind TEXT NOT NULL, \
             SourceBytes INTEGER NOT NULL, \
             TextBytes INTEGER NOT NULL, \
             Parts INTEGER NOT NULL, \
             Cut INTEGER NOT NULL, \
             UnreadablePages INTEGER NOT NULL, \
             AddedAt INTEGER NOT NULL \
         ); \
         CREATE TABLE MaterialParts ( \
             MaterialId TEXT NOT NULL, \
             Ord INTEGER NOT NULL, \
             Label TEXT NOT NULL, \
             Level INTEGER NOT NULL, \
             PageFrom INTEGER, \
             PageTo INTEGER, \
             Text TEXT NOT NULL, \
             LineContinues INTEGER, \
             PRIMARY KEY (MaterialId, Ord) \
         ); \
         {MATERIAL_PICTURES_SQL}; \
         PRAGMA user_version = {SCHEMA_VERSION}; \
         COMMIT;"
    );
    open_or_recreate_store(
        app_data,
        &StoreFileSpec {
            log_label: "material files",
            file_name: STORE_FILE_NAME,
            side_files: STORE_SIDE_FILES,
            schema_version: SCHEMA_VERSION,
            required_tables: REQUIRED_TABLES,
            schema_sql: &schema,
        },
        |connection| {
            connection
                .execute_batch(MATERIAL_PICTURES_SQL)
                .map_err(|error| format!("the pictures table was not created: {error}"))?;
            // NULL in the rows of an older Studio: read by `looks_split_inside_a_line`.
            add_missing_column(connection, "MaterialParts", "LineContinues", "INTEGER")
        },
    )
}

// ---------------------------------------------------------------------------------------------
// Commands (F7)
// ---------------------------------------------------------------------------------------------

fn validate_material_id(material_id: &str) -> Result<(), CoachError> {
    if plain(material_id, MAX_ID_CHARS) {
        Ok(())
    } else {
        Err(CoachError::InvalidInput)
    }
}

/// Reads and converts a picked file on the blocking gateway.
async fn read_picked_material(
    authority: SharedPathAuthority,
    path: PathBuf,
    cancellation: CancellationToken,
) -> Result<ReadMaterialFile, CoachError> {
    let read_cancellation = cancellation.clone();
    let read = BLOCKING_GATEWAY
        .spawn(move || {
            Ok((|| {
                let file =
                    read_picked_file(&authority, &path, &MATERIAL_KINDS, &read_cancellation)?;
                let name = file.name.clone();
                let source_bytes = file.bytes.len() as u64;
                let text = read_material_text(file, &read_cancellation)?;
                Ok::<_, CoachError>(ReadMaterialFile {
                    name,
                    source_bytes,
                    text,
                })
            })())
        })
        .await
        .map_err(|error| {
            log::error!("material file read task failed: {error}");
            CoachError::DocumentUnreadable
        })??;
    if cancellation.is_cancelled() {
        return Err(CoachError::Cancelled);
    }
    Ok(read)
}

/// Keeps a read file as the file of `material_id`: sweeps, checks that the material exists and
/// stores the parts and pictures. The caller holds the material's attach guard.
async fn keep_read_file(
    files: &MaterialFileStore,
    notebook: &Arc<NotebookStore>,
    material_id: String,
    file: ReadMaterialFile,
    cancellation: &CancellationToken,
) -> Result<MaterialFileInfo, CoachError> {
    let ids = match files.sweep(notebook).await {
        Ok(Some(ids)) => ids,
        Ok(None) => return Err(CoachError::Unavailable),
        Err(error) => return Err(error.into()),
    };
    if !ids.contains(&material_id) {
        return Err(CoachError::NotFound);
    }
    if cancellation.is_cancelled() {
        return Err(CoachError::Cancelled);
    }
    // The player's file makes the material theirs: a Coach-created material loses its mark
    // before its file changes, so undoing the Coach's creation can never delete this file
    // (step 21, C).
    clear_coach_mark(notebook, &material_id).await?;
    Ok(files
        .store_file(material_id, file.name, file.source_bytes, file.text)
        .await?)
}

/// Attaches one file to a material (`pick` opens the picker); see [`coach_attach_material_file`].
pub(crate) async fn attach_material_file<F, E>(
    state: &crate::AppState,
    window: &str,
    material_id: String,
    ticket: Option<String>,
    pick: F,
) -> Result<MaterialFileInfo, CoachError>
where
    F: FnOnce() -> Option<Result<PathBuf, E>> + Send + 'static,
    E: Send + 'static,
{
    validate_material_id(&material_id)?;
    let _guard = state.material_files.begin_attach(&material_id)?;
    let files = Arc::clone(&state.material_files);
    let notebook = Arc::clone(&state.notebook);
    pick_and_run(
        state,
        window,
        ticket,
        ATTACH_COMMAND,
        pick,
        move |authority, path, cancellation| async move {
            let file = read_picked_material(authority, path, cancellation.clone()).await?;
            keep_read_file(&files, &notebook, material_id, file, &cancellation).await
        },
    )
    .await
}

/// Reads one file for a material that does not exist yet (`pick` opens the picker); see
/// [`coach_choose_material_file`].
pub(crate) async fn choose_material_file<F, E>(
    state: &crate::AppState,
    window: &str,
    choice: String,
    ticket: Option<String>,
    pick: F,
) -> Result<ChosenMaterialFile, CoachError>
where
    F: FnOnce() -> Option<Result<PathBuf, E>> + Send + 'static,
    E: Send + 'static,
{
    if !plain(&choice, MAX_ID_CHARS) {
        return Err(CoachError::InvalidInput);
    }
    let files = Arc::clone(&state.material_files);
    let owner = window.to_owned();
    pick_and_run(
        state,
        window,
        ticket,
        CHOOSE_COMMAND,
        pick,
        move |authority, path, cancellation| async move {
            let file = read_picked_material(authority, path, cancellation.clone()).await?;
            let chosen = ChosenMaterialFile {
                name: file.name.clone(),
                kind: file.text.kind,
                parts: saturating_u32(file.text.parts.len()),
                pictures: file.text.kept_pictures(),
            };
            files.chosen.put(&owner, choice, file, &cancellation)?;
            Ok(chosen)
        },
    )
    .await
}

/// Reads one file before its training material exists: the picker and the reading of
/// [`coach_attach_material_file`], the result held for this window alone until
/// [`coach_attach_chosen_material_file`] takes it. `choice` is the identifier the dialog gives this
/// choice. Needs the Coach switched on. The window's earlier choice stays until it is dropped.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_choose_material_file(
    choice: String,
    ticket: Option<String>,
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    window: tauri::WebviewWindow,
) -> Result<ChosenMaterialFile, CoachError> {
    choose_material_file(&state, window.label(), choice, ticket, move || {
        pick_one_file(&app, &MATERIAL_PICKER_EXTENSIONS)
    })
    .await
}

/// Attaches the file this window holds for `choice` to a material. The choice is used up whatever
/// the outcome; an identifier that names none is `invalidInput`.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_attach_chosen_material_file(
    material_id: String,
    choice: String,
    state: tauri::State<'_, crate::AppState>,
    window: tauri::WebviewWindow,
) -> Result<MaterialFileInfo, CoachError> {
    attach_chosen_material_file(&state, window.label(), material_id, &choice).await
}

/// See [`coach_attach_chosen_material_file`].
pub(crate) async fn attach_chosen_material_file(
    state: &crate::AppState,
    window: &str,
    material_id: String,
    choice: &str,
) -> Result<MaterialFileInfo, CoachError> {
    let file = state
        .material_files
        .chosen
        .take(window, choice)
        .ok_or(CoachError::InvalidInput)?;
    validate_material_id(&material_id)?;
    let _guard = state.material_files.begin_attach(&material_id)?;
    keep_read_file(
        &state.material_files,
        &state.notebook,
        material_id,
        file,
        &CancellationToken::new(),
    )
    .await
}

/// Drops the file this window holds for `choice`, if it holds one.
#[tauri::command]
#[specta::specta]
pub(crate) fn coach_discard_chosen_material_file(
    choice: String,
    state: tauri::State<'_, crate::AppState>,
    window: tauri::WebviewWindow,
) {
    drop(state.material_files.chosen.take(window.label(), &choice));
}

/// Drops the files a window chose, when its document was replaced or it was destroyed.
pub(crate) fn clear_window_chosen_files(state: &crate::AppState, window: &str) {
    state.material_files.chosen.clear_window(window);
}

/// Attaches one file to a training material: a picker for `.docx`, `.txt`, `.md`, `.pdf` and `.pgn`, the
/// file read once and kept as text in parts on this computer. Needs the Coach switched on. A
/// dismissed picker is `cancelled`. The answer is the file's summary, never its text.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_attach_material_file(
    material_id: String,
    ticket: Option<String>,
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    window: tauri::WebviewWindow,
) -> Result<MaterialFileInfo, CoachError> {
    attach_material_file(&state, window.label(), material_id, ticket, move || {
        pick_one_file(&app, &MATERIAL_PICKER_EXTENSIONS)
    })
    .await
}

/// Removes the text of a material's attached file. Not gated on the Coach switch; a material
/// without a file answers success.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_remove_material_file(
    material_id: String,
    state: tauri::State<'_, crate::AppState>,
) -> Result<(), CoachError> {
    remove_material_file(&state, material_id).await
}

/// See [`coach_remove_material_file`]: the store alone, never the Coach switch.
pub(crate) async fn remove_material_file(
    state: &crate::AppState,
    material_id: String,
) -> Result<(), CoachError> {
    validate_material_id(&material_id)?;
    clear_coach_mark(&state.notebook, &material_id).await?;
    Ok(state.material_files.remove_file(material_id).await?)
}

/// Reads one part of a material's attached file (from 1). A material without a file is `notFound`;
/// a number outside the file's parts answers the summary with `part` unset.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_read_material_file(
    material_id: String,
    part: u32,
    state: tauri::State<'_, crate::AppState>,
) -> Result<MaterialFileRead, CoachError> {
    read_material_file(&state, material_id, part).await
}

/// See [`coach_read_material_file`]: the store alone, never the Coach switch.
pub(crate) async fn read_material_file(
    state: &crate::AppState,
    material_id: String,
    part: u32,
) -> Result<MaterialFileRead, CoachError> {
    validate_material_id(&material_id)?;
    let Some((info, part_row)) = state
        .material_files
        .read_part(material_id, part, &CancellationToken::new())
        .await?
    else {
        return Err(CoachError::NotFound);
    };
    Ok(MaterialFileRead {
        info,
        part: part_row.map(|row| MaterialFilePartView {
            number: part,
            label: row.label,
            text: row.text,
            line_continues: row.line_continues,
        }),
    })
}

/// Replaces the text of a material's attached text file. Other kinds, a missing file, empty text
/// and NUL are refused. `base` is the file as the editor loaded it (its `addedAt`): when the Coach or
/// another window wrote it since, the save is refused with `conflict` and the file stays. The
/// player's write clears the Coach's mark (step 21, C). A longer text is cut at the store's bound.
/// Shares the material's attach busy guard.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_save_material_text(
    material_id: String,
    text: String,
    base: EditBase,
    state: tauri::State<'_, crate::AppState>,
) -> Result<MaterialFileInfo, CoachError> {
    save_material_text(&state, material_id, text, base).await
}

/// See [`coach_save_material_text`]: the store alone, never the Coach switch.
pub(crate) async fn save_material_text(
    state: &crate::AppState,
    material_id: String,
    text: String,
    base: EditBase,
) -> Result<MaterialFileInfo, CoachError> {
    validate_material_id(&material_id)?;
    let _guard = state.material_files.begin_attach(&material_id)?;
    let info = state
        .material_files
        .summary(material_id.clone(), &CancellationToken::new())
        .await?
        .ok_or(CoachError::NotFound)?;
    if info.kind != MaterialFileKind::Text {
        return Err(CoachError::InvalidInput);
    }
    if text.contains('\0') {
        return Err(CoachError::InvalidInput);
    }
    if text.trim().is_empty() {
        return Err(CoachError::MaterialEmpty);
    }
    let parts = parts_from_text(&text, MaterialFileKind::Text);
    if parts.parts.is_empty() {
        return Err(CoachError::MaterialEmpty);
    }
    // Asked before the mark goes, so a save refused here leaves the material the Coach's. The store
    // asks again in the write's own transaction; a save refused only there has cleared the mark.
    if !base.allows(Some(info.added_at as f64)) {
        return Err(CoachError::Conflict);
    }
    clear_coach_mark(&state.notebook, &material_id).await?;
    Ok(state
        .material_files
        .store_over(material_id, info.name, text.len() as u64, parts, base)
        .await?)
}

/// Clears the Coach's mark on a material before the player's file action (step 21, C); a failure
/// fails the file action, so a material the Coach created is never undone over the player's file.
async fn clear_coach_mark(
    notebook: &Arc<NotebookStore>,
    material_id: &str,
) -> Result<(), CoachError> {
    notebook
        .clear_material_coach_mark(material_id.to_owned())
        .await
        .map_err(|error| match error {
            NotebookError::Cancelled => CoachError::Cancelled,
            other => {
                log::warn!(
                    "material files: coach mark of material {material_id} not cleared: {other:?}"
                );
                CoachError::Unavailable
            }
        })
}

/// After the notebook deleted a material: removes its file. A failure is logged and left to the
/// sweep; the delete still succeeded.
pub(crate) async fn remove_after_material_delete(files: &MaterialFileStore, material_id: String) {
    let logged = material_id.clone();
    if let Err(error) = files.remove_file(material_id).await {
        log::warn!(
            "material files: file of deleted material {logged} left to the sweep: {}",
            error.category()
        );
    }
}

/// The file summaries for a list or export: `Ok(None)` when the store cannot be read (logged),
/// `Err(Cancelled)` when the read was cancelled.
pub(crate) async fn summaries_or_unavailable(
    files: &MaterialFileStore,
    notebook: &Arc<NotebookStore>,
    ids: Option<Vec<String>>,
) -> Result<Option<HashMap<String, MaterialFileInfo>>, NotebookError> {
    match files.file_summaries(notebook, ids).await {
        Ok(summaries) => Ok(Some(summaries)),
        Err(MaterialStoreError::Cancelled) => Err(NotebookError::Cancelled),
        Err(error) => {
            log::warn!(
                "material files: summaries not readable: {}",
                error.category()
            );
            Ok(None)
        }
    }
}

#[cfg(test)]
mod tests {
    use std::io::Write as _;
    use std::path::Path;
    use std::sync::atomic::AtomicI64;

    use super::*;
    use crate::coach::notebook::{
        CoachDeleteKind, CreateTrainingMaterialInput, TrainingMaterialListQuery, MAX_ENTRIES,
    };
    use crate::infra::path_authority::{PathAuthority, SharedPathAuthority};

    struct Fixture {
        dir: tempfile::TempDir,
        notebook: Arc<NotebookStore>,
        files: Arc<MaterialFileStore>,
    }

    fn fixture() -> Fixture {
        let dir = tempfile::tempdir().expect("tempdir");
        let counter = Arc::new(AtomicI64::new(1_700_000_000_000));
        let clock = Arc::new(move || counter.fetch_add(1_000, Ordering::SeqCst));
        let notebook =
            NotebookStore::for_test(AppDataDir::for_test(dir.path()), true, MAX_ENTRIES, clock);
        let files = MaterialFileStore::for_test(AppDataDir::for_test(dir.path()));
        Fixture {
            dir,
            notebook,
            files,
        }
    }

    async fn material(notebook: &Arc<NotebookStore>, title: &str) -> String {
        notebook
            .create_material(CreateTrainingMaterialInput {
                title: title.into(),
                kind: None,
                area_id: None,
                location: Some("/home/someone/secret/book.pdf".into()),
                note: String::new(),
                source: None,
                series: None,
                status: None,
            })
            .await
            .expect("material")
            .id
    }

    async fn file_text(files: &MaterialFileStore, id: &str) -> Option<String> {
        let token = CancellationToken::new();
        let (_, entries) = files
            .contents(id.to_owned(), 0, 10, &token)
            .await
            .unwrap()?;
        let mut text = String::new();
        for entry in entries {
            let (_, part) = files
                .read_part(id.to_owned(), entry.number, &token)
                .await
                .unwrap()
                .unwrap();
            text.push_str(&part.unwrap().text);
        }
        Some(text)
    }

    /// Area 3, D-files: a Coach text replacement keeps the replaced file; a swap restores it and
    /// a second swap rolls the undo back; a replacement of no file swaps back to no file.
    #[tokio::test]
    async fn a_replaced_text_is_kept_and_swapped_back() {
        let fx = fixture();
        let id = material(&fx.notebook, "Notes").await;
        let first = fx
            .files
            .replace_text_keeping(
                id.clone(),
                "k-1".into(),
                "Notes.txt".into(),
                parts_from_text("First text.", MaterialFileKind::Text),
            )
            .await
            .unwrap();
        assert_eq!(first, TextReplacement::Replaced);
        fx.files
            .replace_text_keeping(
                id.clone(),
                "k-2".into(),
                "Notes.txt".into(),
                parts_from_text("Second text.", MaterialFileKind::Text),
            )
            .await
            .unwrap();
        assert_eq!(
            file_text(&fx.files, &id).await.as_deref(),
            Some("Second text.")
        );
        assert!(fx.files.swap_kept(id.clone(), "k-2".into()).await.unwrap());
        assert_eq!(
            file_text(&fx.files, &id).await.as_deref(),
            Some("First text.")
        );
        assert!(fx.files.swap_kept(id.clone(), "k-2".into()).await.unwrap());
        assert_eq!(
            file_text(&fx.files, &id).await.as_deref(),
            Some("Second text.")
        );
        assert!(fx.files.swap_kept(id.clone(), "k-2".into()).await.unwrap());
        assert!(fx.files.swap_kept(id.clone(), "k-1".into()).await.unwrap());
        assert_eq!(
            file_text(&fx.files, &id).await,
            None,
            "no file before the first"
        );
        fx.files.drop_kept("k-1".into()).await.unwrap();
        let kept = fx
            .files
            .kept_keys(vec!["k-1".into(), "k-2".into(), "k-3".into()])
            .await
            .unwrap();
        assert_eq!(kept, HashSet::from(["k-2".to_owned()]));
        assert!(!fx.files.swap_kept(id, "k-3".into()).await.unwrap());
    }

    /// The kept-text table needs no schema change: the store reopens the file with its files and
    /// the kept text intact (the open resets a store only on a version or table mismatch).
    #[tokio::test]
    async fn the_store_reopens_with_its_kept_texts() {
        let fx = fixture();
        let id = material(&fx.notebook, "Notes").await;
        fx.files
            .replace_text_keeping(
                id.clone(),
                "k-1".into(),
                "Notes.txt".into(),
                parts_from_text("Kept.", MaterialFileKind::Text),
            )
            .await
            .unwrap();
        fx.files.shutdown().await;
        let reopened = MaterialFileStore::for_test(AppDataDir::for_test(fx.dir.path()));
        assert_eq!(file_text(&reopened, &id).await.as_deref(), Some("Kept."));
        assert_eq!(
            reopened.kept_keys(vec!["k-1".into()]).await.unwrap(),
            HashSet::from(["k-1".to_owned()])
        );
    }

    #[tokio::test]
    async fn a_pgn_file_is_not_replaced_and_old_kept_files_drop() {
        let fx = fixture();
        let id = material(&fx.notebook, "Games").await;
        fx.files
            .store_file(
                id.clone(),
                "games.pgn".into(),
                10,
                MaterialText {
                    kind: MaterialFileKind::Pgn,
                    parts: parts_from_text("1. e4 e5", MaterialFileKind::Text).parts,
                    cut: false,
                    unreadable_pages: 0,
                    pictures: Vec::new(),
                },
            )
            .await
            .unwrap();
        let refused = fx
            .files
            .replace_text_keeping(
                id,
                "k-pgn".into(),
                "x.txt".into(),
                parts_from_text("x", MaterialFileKind::Text),
            )
            .await
            .unwrap();
        assert_eq!(refused, TextReplacement::NotText);
        let other = material(&fx.notebook, "Other").await;
        for index in 0..=MAX_MATERIAL_UNDO_KEPT {
            fx.files
                .replace_text_keeping(
                    other.clone(),
                    format!("k-{index:02}"),
                    "o.txt".into(),
                    parts_from_text(&format!("Text {index}"), MaterialFileKind::Text),
                )
                .await
                .unwrap();
        }
        let keys: Vec<String> = (0..=MAX_MATERIAL_UNDO_KEPT)
            .map(|i| format!("k-{i:02}"))
            .collect();
        let kept = fx.files.kept_keys(keys).await.unwrap();
        assert_eq!(kept.len() as i64, MAX_MATERIAL_UNDO_KEPT);
        assert!(!kept.contains("k-00"), "the oldest kept file drops");
    }

    /// The whole text of a file, as the editor joins it.
    fn text_of(parts: &[MaterialPart]) -> String {
        let mut text = String::new();
        for (index, part) in parts.iter().enumerate() {
            text.push_str(&part.text);
            if index + 1 < parts.len() && !part.line_continues {
                text.push('\n');
            }
        }
        text
    }

    fn text_bound(text_bytes: u64) -> StoreBounds {
        StoreBounds {
            text_bytes,
            ..UNBOUNDED
        }
    }

    const UNBOUNDED: StoreBounds = StoreBounds {
        text_bytes: u64::MAX,
        picture_bytes: u64::MAX,
    };

    fn sample(parts: usize) -> MaterialText {
        MaterialText {
            kind: MaterialFileKind::Text,
            parts: (1..=parts)
                .map(|n| MaterialPart {
                    label: format!("Chapter {n}"),
                    level: 1,
                    page_from: None,
                    page_to: None,
                    text: format!("# Chapter {n}\nText {n}"),
                    line_continues: false,
                })
                .collect(),
            cut: false,
            unreadable_pages: 0,
            pictures: Vec::new(),
        }
    }

    // --- The Coach's reads (F8) ---

    fn searched(query: &str) -> FoldedSearchText {
        FoldedSearchText::new(query.to_lowercase())
    }

    #[test]
    fn a_snippet_shows_the_first_match_in_the_original_spelling() {
        for (text, query, context, snippet) in [
            ("Der TURM steht", "turm", 4, "Der TURM ste…"),
            ("turm", "turm", 120, "turm"),
            // Characters of several bytes keep the offsets right.
            ("Café İSTANBUL\nopen", "İstanbul", 3, "…fé İSTANBUL op…"),
            // White space joined; the context is counted in characters.
            ("ää\n\n  rook   lift ööö", "rook lift", 2, "…rook lift ö…"),
            // A final sigma folds like any other sigma, in the query and in the text.
            ("ΟΔΥΣΣΕΥΣ", "Οδυσσευς", 5, "ΟΔΥΣΣΕΥΣ"),
            ("ο Οδυσσευς", "ΟΔΥΣΣΕΥΣ", 5, "ο Οδυσσευς"),
            // The same where a sign (`.`) makes the query match as written only.
            ("ο Οδυσσευς.", "ΟΔΥΣΣΕΥΣ.", 5, "ο Οδυσσευς."),
            // No trailing space when only white space follows the match.
            ("turm\n", "turm", 10, "turm"),
            ("The Grünfeld Defence", "grunfeld", 4, "The Grünfeld Def…"),
            (
                "The King's\nIndian Attack",
                "Kings Indian",
                4,
                "The King's Indian Att…",
            ),
            ("The King’s pawn", "King's", 5, "The King’s pawn"),
            ("The King's pawn", "King’s", 5, "The King's pawn"),
        ] {
            assert_eq!(
                match_snippet(text, &searched(query), context).as_deref(),
                Some(snippet),
                "{query:?}"
            );
        }
        assert_eq!(match_snippet("no match here", &searched("turm"), 120), None);
    }

    #[tokio::test]
    async fn contents_reads_and_search_answer_from_the_store_for_a_turn() {
        let f = fixture();
        let id = material(&f.notebook, "Book").await;
        f.files
            .store_file(id.clone(), "b.txt".into(), 10, sample(3))
            .await
            .unwrap();
        let turn = CancellationToken::new();
        let (info, entries) = f
            .files
            .contents(id.clone(), 1, 1, &turn)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(info.parts, 3);
        assert_eq!(
            entries,
            vec![MaterialPartEntry {
                number: 2,
                label: "Chapter 2".into(),
                level: 1,
                page_from: None,
                page_to: None,
                chars: 18,
            }]
        );
        let (_, part) = f
            .files
            .read_part(id.clone(), 3, &turn)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(part.unwrap().text, "# Chapter 3\nText 3");
        let (_, beyond) = f
            .files
            .read_part(id.clone(), 4, &turn)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(beyond, None);
        assert_eq!(
            f.files.contents("other".into(), 0, 5, &turn).await,
            Ok(None)
        );
        assert_eq!(f.files.read_part("other".into(), 1, &turn).await, Ok(None));
        let found = f
            .files
            .search(
                searched("text 2"),
                None,
                HashSet::from([id.clone()]),
                20,
                10,
                &turn,
            )
            .await
            .unwrap();
        assert_eq!(found.hits.len(), 1);
        assert_eq!(found.hits[0].number, 2);
        assert_eq!(found.hits[0].snippet, "…Chapter 2 Text 2");
        assert!(!found.more);
        let found = f
            .files
            .search(
                searched("chapter"),
                Some(id.clone()),
                HashSet::from([id.clone()]),
                2,
                10,
                &turn,
            )
            .await
            .unwrap();
        assert_eq!(found.hits.len(), 2);
        assert!(found.more);
    }

    #[tokio::test]
    async fn a_turn_cancelled_before_the_read_runs_nothing() {
        let f = fixture();
        let turn = CancellationToken::new();
        turn.cancel();
        let ran = Arc::new(AtomicBool::new(false));
        let ran_in_work = Arc::clone(&ran);
        let outcome = f
            .files
            .run_for_turn("test_read", &turn, move |_open, _cancel| {
                ran_in_work.store(true, Ordering::SeqCst);
                Ok(())
            })
            .await;
        assert_eq!(outcome, Err(MaterialStoreError::Cancelled));
        assert!(!ran.load(Ordering::SeqCst), "the work never ran");
    }

    #[tokio::test]
    async fn a_cancelled_turn_stops_a_running_read_and_frees_the_store() {
        let f = fixture();
        let turn = CancellationToken::new();
        let trigger = turn.clone();
        let canceller = tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
            trigger.cancel();
        });
        let started = std::time::Instant::now();
        // A scan that runs until its token is cancelled (bounded at 20 s).
        let outcome = f
            .files
            .run_for_turn("test_scan", &turn, |_open, cancel| {
                let until = std::time::Instant::now() + std::time::Duration::from_secs(20);
                while std::time::Instant::now() < until {
                    if cancel.is_cancelled() {
                        return Err(StoreOpError::Cancelled);
                    }
                    std::thread::sleep(std::time::Duration::from_millis(5));
                }
                Ok(())
            })
            .await;
        assert_eq!(outcome, Err(MaterialStoreError::Cancelled));
        assert!(
            started.elapsed() < std::time::Duration::from_secs(10),
            "{:?}",
            started.elapsed()
        );
        canceller.await.unwrap();
        // The lock is free: the next read runs.
        assert_eq!(
            f.files.summary("x".into(), &CancellationToken::new()).await,
            Ok(None)
        );
        // The store's shutdown still stops a read for a turn that is not cancelled.
        let files = Arc::clone(&f.files);
        let shutdown = tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
            files.shutdown().await;
        });
        let outcome = f
            .files
            .run_for_turn("test_scan", &CancellationToken::new(), |_open, cancel| {
                let until = std::time::Instant::now() + std::time::Duration::from_secs(20);
                while std::time::Instant::now() < until {
                    if cancel.is_cancelled() {
                        return Err(StoreOpError::Cancelled);
                    }
                    std::thread::sleep(std::time::Duration::from_millis(5));
                }
                Ok(())
            })
            .await;
        assert_eq!(outcome, Err(MaterialStoreError::Cancelled));
        shutdown.await.unwrap();
    }

    /// The search measurement of F8 (run on demand: `cargo test --release -- --ignored
    /// measure_a_search_over_a_full_store --nocapture`): a store filled to the 512 MiB bound with
    /// book-like text, searched for a text it does not hold (a full scan) and for one it holds in
    /// one part. The numbers are recorded with D8 (no index) as `d-20261201-29`.
    #[tokio::test]
    #[ignore = "measurement: fills 512 MiB"]
    async fn measure_a_search_over_a_full_store() {
        let f = fixture();
        let words = [
            "the",
            "rook",
            "belongs",
            "behind",
            "passed",
            "pawn",
            "king",
            "walks",
            "centre",
            "knight",
            "blockades",
            "square",
            "defender",
            "counterplay",
            "queenside",
            "majority",
            "endgame",
            "Lucena",
            "Philidor",
            "bridge",
            "zugzwang",
            "opposition",
            "Läufer",
            "Springer",
        ];
        let mut seed = 7u64;
        let mut next = || {
            seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
            (seed >> 33) as usize
        };
        let files = (MAX_MATERIAL_STORE_TEXT_BYTES / MAX_MATERIAL_TEXT_BYTES as u64) as usize;
        let parts_per_file = MAX_MATERIAL_TEXT_BYTES / MAX_MATERIAL_PART_BYTES;
        let started = std::time::Instant::now();
        let mut stored = 0usize;
        for file in 0..files {
            let parts: Vec<MaterialPart> = (0..parts_per_file)
                .map(|n| {
                    let mut text = String::with_capacity(MAX_MATERIAL_PART_BYTES);
                    while text.len() < MAX_MATERIAL_PART_BYTES - 200 {
                        for _ in 0..12 {
                            text.push_str(words[next() % words.len()]);
                            text.push(' ');
                        }
                        text.push_str("1.e4 e5 2.Nf3\n");
                    }
                    if file == files - 1 && n == parts_per_file - 1 {
                        text.push_str("a unique needle sentence");
                    }
                    MaterialPart {
                        label: format!("Part {n}"),
                        level: 1,
                        page_from: None,
                        page_to: None,
                        text,
                        line_continues: false,
                    }
                })
                .collect();
            stored += parts.iter().map(|part| part.text.len()).sum::<usize>();
            f.files
                .store_file(
                    format!("m{file:03}"),
                    "book.txt".into(),
                    1,
                    MaterialText {
                        kind: MaterialFileKind::Text,
                        parts,
                        cut: false,
                        unreadable_pages: 0,
                        pictures: Vec::new(),
                    },
                )
                .await
                .expect("fits the bound");
        }
        let filled = started.elapsed();
        let live: HashSet<String> = (0..files).map(|file| format!("m{file:03}")).collect();
        let turn = CancellationToken::new();
        for (query, hits) in [
            ("not in any part", 0),
            ("1.d4 d5", 0),
            ("unique needle", 1),
            ("rook belongs", 20),
            ("laufer", 20),
        ] {
            let started = std::time::Instant::now();
            let found = f
                .files
                .search(searched(query), None, live.clone(), 20, 120, &turn)
                .await
                .unwrap();
            assert_eq!(found.hits.len(), hits, "{query:?}");
            println!(
                "search {query:?}: {:?}, {} hits, more {}",
                started.elapsed(),
                found.hits.len(),
                found.more
            );
        }
        println!(
            "store: {files} files, {} parts, {stored} text bytes, filled in {filled:?}",
            files * parts_per_file
        );
    }

    // --- Parts rule (F5) ---

    #[test]
    fn headings_up_to_level_three_start_parts_and_text_before_them_is_the_first_part() {
        let text = "Preface line\nmore preface\n# One\na\n## Two\nb\n### Three\nc\n#### Four\nd";
        let read = parts_from_text(text, MaterialFileKind::Text);
        let labels: Vec<_> = read.parts.iter().map(|part| part.label.as_str()).collect();
        assert_eq!(labels, ["Preface line", "One", "Two", "Three"]);
        let levels: Vec<_> = read.parts.iter().map(|part| part.level).collect();
        assert_eq!(levels, [0, 1, 2, 3]);
        assert!(
            read.parts[3].text.contains("#### Four\nd"),
            "level 4 stays inside its section"
        );
        assert!(!read.cut);
        assert_eq!(text_of(&read.parts), text, "no line is lost or repeated");
    }

    #[test]
    fn a_long_section_continues_with_the_same_label_and_a_running_number() {
        let line = "x".repeat(1_000);
        let text = format!("# Long\n{}", vec![line.as_str(); 40].join("\n"));
        let read = parts_from_text(&text, MaterialFileKind::Text);
        assert!(read.parts.len() >= 3);
        assert_eq!(read.parts[0].label, "Long");
        assert_eq!(read.parts[1].label, "Long (2)");
        assert_eq!(read.parts[2].label, "Long (3)");
        assert!(read
            .parts
            .iter()
            .all(|part| part.text.len() <= MAX_MATERIAL_PART_BYTES));
        assert_eq!(text_of(&read.parts), text);
    }

    #[test]
    fn a_text_without_headings_is_packed_and_each_part_is_labelled_by_its_first_line() {
        let lines: Vec<String> = (0..60)
            .map(|n| format!("Line {n} {}", "y".repeat(600)))
            .collect();
        let text = lines.join("\n");
        let read = parts_from_text(&text, MaterialFileKind::Text);
        assert!(read.parts.len() >= 2);
        for part in &read.parts {
            let first = part.text.lines().next().unwrap();
            assert_eq!(part.label, part_label(first).unwrap());
            assert_eq!(part.level, 0);
        }
        // A single line longer than a part is split between two characters.
        let long = "ä".repeat(MAX_MATERIAL_PART_BYTES);
        let read = parts_from_text(&long, MaterialFileKind::Text);
        assert_eq!(read.parts.len(), 2);
        assert!(read.parts[0].line_continues && !read.parts[1].line_continues);
        assert_eq!(text_of(&read.parts), long);
    }

    #[test]
    fn a_part_names_whether_the_next_one_continues_its_line() {
        let flags = |text: &str| {
            let read = parts_from_text(text, MaterialFileKind::Text);
            assert_eq!(
                text_of(&read.parts),
                text.trim_end(),
                "no line end is added or lost"
            );
            read.parts
                .iter()
                .map(|part| part.line_continues)
                .collect::<Vec<_>>()
        };
        let full = "x".repeat(MAX_MATERIAL_PART_BYTES);
        // A whole line that fills its part exactly ends there; one character more continues.
        assert_eq!(flags(&format!("{full}\nnext")), [false, false]);
        assert_eq!(flags(&format!("{full}y\nnext")), [true, false]);
        assert_eq!(
            flags(&format!("# One\n{full}y\n# Two\nb")),
            [false, true, false, false]
        );
        // The blank rest of a split line is left out: the next section starts on its own line.
        let read = parts_from_text(&format!("{full}   \n# Two\nb"), MaterialFileKind::Text);
        assert_eq!(text_of(&read.parts), format!("{full}\n# Two\nb"));
    }

    #[test]
    fn too_many_headings_lower_the_level_bound_step_by_step_and_then_cut() {
        // 2,100 level-3 headings under 30 level-2 headings under 3 level-1 headings: level 3 gives
        // too many parts, level 2 fits.
        let mut text = String::new();
        for one in 0..3 {
            text.push_str(&format!("# Book {one}\n"));
            for two in 0..10 {
                text.push_str(&format!("## Chapter {one}.{two}\n"));
                for three in 0..70 {
                    text.push_str(&format!("### Section {one}.{two}.{three}\ntext\n"));
                }
            }
        }
        let read = parts_from_text(&text, MaterialFileKind::Word);
        // 3 book headings and 30 chapters.
        assert_eq!(read.parts.len(), 33);
        assert!(read.parts.iter().all(|part| part.level <= 2));
        assert!(!read.cut);
        // Level 1 when level 2 is too many.
        let mut text = String::new();
        for one in 0..5 {
            text.push_str(&format!("# Part {one}\n"));
            for two in 0..500 {
                text.push_str(&format!("## Chapter {one}.{two}\nt\n"));
            }
        }
        let read = parts_from_text(&text, MaterialFileKind::Word);
        assert_eq!(read.parts.len(), 5);
        // No headings at all when every level gives too many.
        let text: String = (0..2_500).map(|n| format!("# H{n}\n")).collect();
        let read = parts_from_text(&text, MaterialFileKind::Text);
        assert!(read.parts.iter().all(|part| part.level == 0));
        assert!(read.parts.len() <= MAX_MATERIAL_PARTS);
        assert!(!read.cut);
        // Cut when even packing gives too many (packing 8 MiB of text never does).
        let (parts, cut) = fit_parts(|_bound| sample(MAX_MATERIAL_PARTS + 1).parts);
        assert_eq!(parts.len(), MAX_MATERIAL_PARTS);
        assert!(cut);
    }

    #[test]
    fn a_text_longer_than_the_bound_is_cut_at_a_line_end() {
        let line = "w".repeat(999);
        let lines = vec![line.as_str(); MAX_MATERIAL_TEXT_BYTES / 1_000 + 10];
        let text = lines.join("\n");
        let read = parts_from_text(&text, MaterialFileKind::Text);
        assert!(read.cut);
        let kept = text_of(&read.parts);
        assert!(kept.len() <= MAX_MATERIAL_TEXT_BYTES);
        assert!(
            kept.split('\n').all(|line| line.len() == 999),
            "only whole lines are kept"
        );
    }

    #[test]
    fn a_continued_part_of_a_long_heading_keeps_its_running_number() {
        let heading = "a".repeat(200);
        let text = format!("# {heading}\n{}", "x\n".repeat(MAX_MATERIAL_PART_BYTES));
        let read = parts_from_text(&text, MaterialFileKind::Text);
        assert!(read.parts.len() >= 2);
        assert_eq!(read.parts[0].label, "a".repeat(MAX_PART_LABEL_CHARS));
        assert_eq!(read.parts[1].label.chars().count(), MAX_PART_LABEL_CHARS);
        assert!(read.parts[1].label.ends_with(" (2)"));
    }

    #[test]
    fn labels_are_one_line_without_control_characters_and_bounded() {
        assert_eq!(
            part_label("  a\tb\u{7}c\r\nd  ").as_deref(),
            Some("a b c d")
        );
        assert_eq!(
            part_label(&"é".repeat(300)).unwrap().chars().count(),
            MAX_PART_LABEL_CHARS
        );
        assert_eq!(part_label(" \u{1} "), None);
        let read = parts_from_text("# \u{1b}[31mRed\u{7}\nx", MaterialFileKind::Text);
        assert_eq!(read.parts[0].label, "[31mRed");
    }

    // --- Readers (F2) ---

    fn picked(kind: DocumentKind, bytes: Vec<u8>) -> PickedFile {
        PickedFile {
            name: "file".into(),
            kind,
            bytes,
        }
    }

    fn docx(content: &str) -> Vec<u8> {
        let mut out = std::io::Cursor::new(Vec::new());
        {
            let mut zip = zip::ZipWriter::new(&mut out);
            let options = zip::write::SimpleFileOptions::default();
            zip.start_file("[Content_Types].xml", options).unwrap();
            zip.write_all(b"<Types/>").unwrap();
            zip.start_file("word/document.xml", options).unwrap();
            zip.write_all(
                format!(
                    "<?xml version=\"1.0\" encoding=\"UTF-8\"?><w:document \
                     xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">\
                     <w:body>{content}</w:body></w:document>"
                )
                .as_bytes(),
            )
            .unwrap();
            zip.start_file("word/media/image1.png", options).unwrap();
            zip.write_all(b"not a picture").unwrap();
            zip.finish().unwrap();
        }
        out.into_inner()
    }

    #[test]
    fn a_word_file_keeps_its_markers_and_an_unreadable_drawing_keeps_its_number() {
        let bytes = docx(
            "<w:p><w:pPr><w:pStyle w:val=\"Heading1\"/></w:pPr><w:r><w:t>Opening</w:t></w:r></w:p>\
             <w:p><w:r><w:t>Before the board</w:t></w:r></w:p>\
             <w:p><w:r><w:drawing><a:blip xmlns:a=\"a\" r:embed=\"rId7\" xmlns:r=\"r\"/>\
             </w:drawing></w:r></w:p>\
             <w:p><w:r><w:t>After the board</w:t></w:r></w:p>",
        );
        let read = read_material_text(picked(DocumentKind::Docx, bytes), &CancellationToken::new())
            .expect("read");
        assert_eq!(read.kind, MaterialFileKind::Word);
        assert_eq!(read.parts.len(), 1);
        assert_eq!(read.parts[0].label, "Opening");
        assert_eq!(
            read.parts[0].text,
            "# Opening\nBefore the board\n[picture 1]\nAfter the board"
        );
        // The drawing names no relation the archive has: its number stays, without a picture.
        assert_eq!(read.pictures, vec![None]);
    }

    fn png(shade: u8) -> Vec<u8> {
        let image = image::RgbImage::from_pixel(40, 30, image::Rgb([shade, 120, 60]));
        let mut out = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgb8(image)
            .write_to(&mut out, image::ImageFormat::Png)
            .unwrap();
        out.into_inner()
    }

    /// Three drawings: two readable pictures around one whose relation is missing.
    fn docx_with_pictures() -> Vec<u8> {
        let drawing = |id: &str| {
            format!(
                "<w:p><w:r><w:drawing><a:blip xmlns:a=\"a\" r:embed=\"{id}\" xmlns:r=\"r\"/>\
                 </w:drawing></w:r><w:r><w:t>Caption {id}</w:t></w:r></w:p>"
            )
        };
        let document = format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?><w:document \
             xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body>\
             {}{}{}</w:body></w:document>",
            drawing("r1"),
            drawing("r2"),
            drawing("r3")
        );
        let relations = "<Relationships>\
             <Relationship Id=\"r1\" Target=\"media/image1.png\"/>\
             <Relationship Id=\"r3\" Target=\"media/image3.png\"/></Relationships>";
        let mut out = std::io::Cursor::new(Vec::new());
        {
            let mut zip = zip::ZipWriter::new(&mut out);
            let options = zip::write::SimpleFileOptions::default();
            for (name, content) in [
                ("[Content_Types].xml", b"<Types/>".to_vec()),
                ("word/document.xml", document.into_bytes()),
                (
                    "word/_rels/document.xml.rels",
                    relations.as_bytes().to_vec(),
                ),
                ("word/media/image1.png", png(10)),
                ("word/media/image3.png", png(240)),
            ] {
                zip.start_file(name, options).unwrap();
                zip.write_all(&content).unwrap();
            }
            zip.finish().unwrap();
        }
        out.into_inner()
    }

    #[tokio::test]
    async fn the_pictures_of_a_word_file_are_stored_under_their_marker_numbers() {
        let f = fixture();
        let id = material(&f.notebook, "Lessons").await;
        let read = read_material_text(
            picked(DocumentKind::Docx, docx_with_pictures()),
            &CancellationToken::new(),
        )
        .expect("read");
        assert!(read.parts[0].text.contains("[picture 3]Caption r3"));
        f.files
            .store_file(id.clone(), "lessons.docx".into(), 1, read)
            .await
            .unwrap();
        let pictures = f.files.pictures(id.clone()).await.unwrap();
        let [Some(first), None, Some(third)] = pictures.as_slice() else {
            panic!("a picture, a gap and a picture");
        };
        let red = |jpeg: &[u8]| {
            image::load_from_memory_with_format(jpeg, image::ImageFormat::Jpeg)
                .unwrap()
                .into_rgb8()
                .get_pixel(5, 5)[0]
        };
        assert!(red(first) < 60, "marker 1 keeps image 1");
        assert!(red(third) > 200, "marker 3 keeps image 3");

        // Another file takes the pictures of the earlier one with it.
        f.files
            .store_file(id.clone(), "notes.txt".into(), 1, sample(1))
            .await
            .unwrap();
        assert!(f.files.pictures(id).await.unwrap().is_empty());
    }

    fn with_pictures(pictures: Vec<Option<Vec<u8>>>) -> MaterialText {
        MaterialText {
            pictures,
            ..sample(1)
        }
    }

    #[tokio::test]
    async fn removing_a_file_and_the_sweep_remove_the_pictures() {
        let f = fixture();
        let kept = material(&f.notebook, "Kept").await;
        for id in [kept.as_str(), "gone"] {
            f.files
                .store_file(
                    id.to_owned(),
                    "a.docx".into(),
                    1,
                    with_pictures(vec![Some(vec![1, 2, 3])]),
                )
                .await
                .unwrap();
        }
        f.files.sweep(&f.notebook).await.unwrap();
        assert!(f.files.pictures("gone".into()).await.unwrap().is_empty());
        assert_eq!(
            f.files.pictures(kept.clone()).await.unwrap(),
            vec![Some(vec![1, 2, 3])]
        );
        f.files.remove_file(kept.clone()).await.unwrap();
        assert!(f.files.pictures(kept).await.unwrap().is_empty());
    }

    #[test]
    fn drawings_behind_the_text_cut_keep_no_picture() {
        let line = "x".repeat(1_000);
        let body = format!("<w:p><w:r><w:t>{line}</w:t></w:r></w:p>")
            .repeat(MAX_MATERIAL_TEXT_BYTES / 1_000 + 1);
        let drawing = "<w:p><w:r><w:drawing><a:blip xmlns:a=\"a\" r:embed=\"r1\" \
             xmlns:r=\"r\"/></w:drawing></w:r></w:p>";
        let read = read_material_text(
            picked(
                DocumentKind::Docx,
                docx(&format!("{drawing}{body}{drawing}")),
            ),
            &CancellationToken::new(),
        )
        .expect("read");
        assert!(read.cut);
        assert_eq!(read.pictures.len(), 1, "only the drawing before the cut");
    }

    #[tokio::test]
    async fn the_sweep_finds_pictures_whose_file_row_is_gone() {
        let f = fixture();
        f.files
            .run("orphan", |open, _cancel| {
                open.execute(
                    "INSERT INTO MaterialPictures (MaterialId, Number, Jpeg) VALUES ('gone', 1, X'01')",
                    [],
                )?;
                Ok(())
            })
            .await
            .unwrap();
        f.files.sweep(&f.notebook).await.unwrap();
        assert!(f.files.pictures("gone".into()).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn the_picture_bound_counts_the_other_files_only_and_a_refusal_keeps_the_earlier_file() {
        assert_eq!(
            MaterialFileStore::new().bounds.picture_bytes,
            MAX_MATERIAL_STORE_PICTURE_BYTES
        );
        let dir = tempfile::tempdir().unwrap();
        let files = MaterialFileStore::for_test_with_bounds(
            AppDataDir::for_test(dir.path()),
            StoreBounds {
                picture_bytes: 10,
                ..UNBOUNDED
            },
        );
        let store = |id: &str, bytes: usize| {
            files.store_file(
                id.into(),
                "a.docx".into(),
                1,
                with_pictures(vec![Some(vec![7; bytes]), None]),
            )
        };
        store("a", 6).await.unwrap();
        store("b", 4).await.unwrap();
        // Replacing a's own file does not count its earlier pictures; one byte more is refused.
        store("a", 5).await.unwrap();
        assert_eq!(store("a", 7).await, Err(MaterialStoreError::Full));
        assert_eq!(
            files.pictures("a".into()).await.unwrap(),
            vec![Some(vec![7; 5]), None]
        );
    }

    #[test]
    fn a_failed_picture_insert_rolls_back_to_the_earlier_pictures() {
        let dir = tempfile::tempdir().unwrap();
        let OpenOutcome::Opened(connection) =
            open_or_recreate(&AppDataDir::for_test(dir.path()), &CancellationToken::new())
        else {
            panic!("store opens");
        };
        let write = |pictures| {
            write_file(
                &connection,
                "m".into(),
                "a.docx".into(),
                1,
                &with_pictures(pictures),
                UNBOUNDED,
                EditBase::Replace,
                &CancellationToken::new(),
            )
        };
        write(vec![Some(vec![1])]).unwrap();
        connection
            .execute_batch(
                "CREATE TRIGGER refuse_second BEFORE INSERT ON MaterialPictures WHEN NEW.Number = 2 \
                 BEGIN SELECT RAISE(ABORT, 'refused'); END;",
            )
            .unwrap();
        assert!(matches!(
            write(vec![Some(vec![2]), Some(vec![3])]),
            Err(StoreOpError::Sqlite(_))
        ));
        let stored: Vec<u8> = connection
            .query_row("SELECT Jpeg FROM MaterialPictures", [], |row| row.get(0))
            .unwrap();
        assert_eq!(stored, vec![1]);
    }

    #[tokio::test]
    async fn a_store_from_before_the_pictures_keeps_its_files_and_takes_pictures() {
        let f = fixture();
        let id = material(&f.notebook, "Old").await;
        f.files
            .store_file(id.clone(), "old.docx".into(), 1, sample(2))
            .await
            .unwrap();
        f.files.shutdown().await;
        Connection::open(store_path(&f.dir))
            .unwrap()
            .execute_batch("DROP TABLE MaterialPictures")
            .unwrap();
        let files = MaterialFileStore::for_test(AppDataDir::for_test(f.dir.path()));
        assert_eq!(files.parts(id.clone()).await.unwrap().len(), 2);
        assert!(files.pictures(id.clone()).await.unwrap().is_empty());
        files
            .store_file(
                id.clone(),
                "new.docx".into(),
                1,
                with_pictures(vec![Some(vec![9])]),
            )
            .await
            .unwrap();
        assert_eq!(files.pictures(id).await.unwrap(), vec![Some(vec![9])]);
    }

    #[test]
    fn files_without_text_are_refused_as_empty() {
        let none = CancellationToken::new();
        for file in [
            picked(DocumentKind::Text, Vec::new()),
            picked(DocumentKind::Text, b"\xEF\xBB\xBF \n\t\r\n  ".to_vec()),
            picked(
                DocumentKind::Docx,
                docx("<w:p><w:r><w:t>   </w:t></w:r></w:p>"),
            ),
            picked(
                DocumentKind::Pgn,
                b"% only an escape line\n; and a comment\n\n".to_vec(),
            ),
        ] {
            assert_eq!(
                read_material_text(file, &none),
                Err(CoachError::MaterialEmpty)
            );
        }
    }

    #[test]
    fn the_material_kinds_are_the_five_endings_in_any_case() {
        for (name, kind) in [
            ("a.txt", DocumentKind::Text),
            ("a.MD", DocumentKind::Text),
            ("a.Docx", DocumentKind::Docx),
            ("a.pdf", DocumentKind::Pdf),
            ("a.PGN", DocumentKind::Pgn),
        ] {
            assert_eq!(DocumentKind::of(Path::new(name)), Ok(kind));
            assert!(MATERIAL_KINDS.contains(&kind));
        }
        for name in ["a.doc", "a.epub", "noending", "a.cbv"] {
            assert_eq!(
                DocumentKind::of(Path::new(name)),
                Err(CoachError::DocumentUnsupported)
            );
        }
        for ending in MATERIAL_PICKER_EXTENSIONS {
            assert!(MATERIAL_PICKER_EXTENSIONS.contains(&ending.to_ascii_uppercase().as_str()));
            assert!(MATERIAL_PICKER_EXTENSIONS.contains(&ending.to_ascii_lowercase().as_str()));
        }
        for ending in ["docx", "txt", "md", "pdf", "pgn"] {
            assert!(MATERIAL_PICKER_EXTENSIONS.contains(&ending), "{ending}");
            let kind = DocumentKind::of(Path::new(&format!("a.{ending}"))).expect("kind");
            assert!(MATERIAL_KINDS.contains(&kind), "{ending}");
        }
    }

    #[test]
    fn every_file_kind_round_trips_through_the_store() {
        for kind in [
            MaterialFileKind::Text,
            MaterialFileKind::Word,
            MaterialFileKind::Pdf,
            MaterialFileKind::Pgn,
        ] {
            assert_eq!(MaterialFileKind::parse(kind.as_str()), Some(kind));
        }
        assert_eq!(MaterialFileKind::parse("epub"), None);
    }

    // --- PDF (F4, F5) ---

    use crate::coach::pdf_text::{
        tests::{at, read_in_child, test_pdf, TestPage},
        PdfOutlineEntry, PdfPage,
    };

    const LONG: &str = "In a rook endgame the rook belongs behind the passed pawn, whether it is your pawn or the opponent's.";

    fn page(status: PageStatus, text: &str) -> PdfPage {
        PdfPage {
            status,
            text: text.to_owned(),
        }
    }

    fn entry(level: u8, page: u32, title: &str) -> PdfOutlineEntry {
        PdfOutlineEntry {
            level,
            page,
            title: title.to_owned(),
        }
    }

    #[test]
    fn a_pdf_read_in_the_child_becomes_parts_along_its_outline_with_page_lines() {
        let pdf = test_pdf(
            &[
                TestPage::Lines(&["Preface", LONG]),
                TestPage::Lines(&["Chapter one", LONG]),
                TestPage::Lines(&[LONG]),
                TestPage::Lines(&["Chapter two", LONG]),
                TestPage::Glyphs(20),
            ],
            &[at("Rook endgames", 1), at("Pawn endgames", 3)],
            false,
        );
        let read = parts_from_pdf(&read_in_child(pdf).expect("child")).expect("parts");
        assert_eq!(read.kind, MaterialFileKind::Pdf);
        assert_eq!(
            read.unreadable_pages, 1,
            "the page whose font carries no text"
        );
        let summary: Vec<_> = read
            .parts
            .iter()
            .map(|part| (part.label.as_str(), part.page_from, part.page_to))
            .collect();
        assert_eq!(
            summary,
            [
                ("Page 1", Some(1), Some(1)),
                ("Rook endgames", Some(2), Some(3)),
                ("Pawn endgames", Some(4), Some(4)),
            ]
        );
        assert!(read.parts[1].text.starts_with("[page 2]\nChapter one\n"));
        assert!(read.parts[1].text.contains("\n[page 3]\n"));
    }

    #[test]
    fn a_pdf_without_an_outline_packs_whole_pages_with_their_ranges() {
        let pages: Vec<_> = (0..40)
            .map(|_| TestPage::Lines(&[LONG, LONG, LONG, LONG]))
            .collect();
        let read = parts_from_pdf(&read_in_child(test_pdf(&pages, &[], false)).expect("child"))
            .expect("parts");
        assert!(read.parts.len() >= 2);
        assert_eq!(read.parts[0].page_from, Some(1));
        let last = read.parts.last().unwrap();
        assert_eq!(last.page_to, Some(40));
        for pair in read.parts.windows(2) {
            assert_eq!(
                pair[1].page_from,
                pair[0].page_to.map(|page| page + 1),
                "whole pages"
            );
        }
        for part in &read.parts {
            let label = pages_label(part.page_from.unwrap(), part.page_to.unwrap());
            assert_eq!(part.label, label);
            assert!(part.text.len() <= MAX_MATERIAL_PART_BYTES);
        }
    }

    #[test]
    fn outline_entries_are_limited_to_read_pages_ordered_and_one_per_page() {
        let pdf = PdfText {
            pages: (0..4).map(|_| page(PageStatus::Text, LONG)).collect(),
            outline: vec![
                entry(1, 3, "Late chapter"),
                entry(1, 1, "First chapter"),
                entry(2, 1, "Its first section"),
                entry(1, 7, "Beyond the read pages"),
            ],
            cut: true,
        };
        let read = parts_from_pdf(&pdf).expect("parts");
        let labels: Vec<_> = read.parts.iter().map(|part| part.label.as_str()).collect();
        assert_eq!(labels, ["Page 1", "First chapter", "Late chapter"]);
        assert_eq!(
            read.parts
                .iter()
                .map(|part| (part.page_from, part.page_to))
                .collect::<Vec<_>>(),
            [(Some(1), Some(1)), (Some(2), Some(3)), (Some(4), Some(4))]
        );
        assert!(read.cut, "the cut of the read carries over");
    }

    #[test]
    fn an_outlined_section_longer_than_a_part_is_split_with_running_numbers() {
        let long_page = std::iter::repeat_n(LONG, 300)
            .collect::<Vec<_>>()
            .join("\n");
        let pdf = PdfText {
            pages: vec![
                page(PageStatus::Text, &long_page),
                page(PageStatus::Text, LONG),
            ],
            outline: vec![entry(1, 0, "Rook endgames")],
            cut: false,
        };
        let read = parts_from_pdf(&pdf).expect("parts");
        let labels: Vec<_> = read.parts.iter().map(|part| part.label.as_str()).collect();
        assert!(labels.len() >= 2, "{labels:?}");
        assert_eq!(labels[0], "Rook endgames");
        assert_eq!(labels[1], "Rook endgames (2)");
        assert_eq!(read.parts[0].page_from, Some(1));
        assert_eq!(read.parts.last().unwrap().page_to, Some(2));
        assert!(read
            .parts
            .iter()
            .all(|part| part.text.len() <= MAX_MATERIAL_PART_BYTES));
    }

    #[test]
    fn a_pdf_with_almost_no_text_or_mostly_unreadable_pages_has_no_text() {
        let scanned = PdfText {
            pages: vec![page(PageStatus::Unreadable, ""); 3],
            outline: Vec::new(),
            cut: false,
        };
        assert_eq!(parts_from_pdf(&scanned), Err(CoachError::MaterialNoText));
        // A text cover and nine scanned pages: 90 % of the pages that are not blank are unreadable.
        let mut pages = vec![page(PageStatus::Text, &LONG.repeat(5))];
        pages.extend(vec![page(PageStatus::Unreadable, ""); 9]);
        let cover = PdfText {
            pages,
            outline: Vec::new(),
            cut: false,
        };
        assert_eq!(parts_from_pdf(&cover), Err(CoachError::MaterialNoText));
        // Fewer than 200 characters in all.
        let short = PdfText {
            pages: vec![page(PageStatus::Text, "Index")],
            outline: Vec::new(),
            cut: false,
        };
        assert_eq!(parts_from_pdf(&short), Err(CoachError::MaterialNoText));
        // Blank pages count as neither: one text page among blank ones is read.
        let mut pages = vec![page(PageStatus::Text, &LONG.repeat(3))];
        pages.extend(vec![page(PageStatus::Blank, ""); 9]);
        let read = parts_from_pdf(&PdfText {
            pages,
            outline: Vec::new(),
            cut: false,
        })
        .expect("one readable page is enough");
        assert_eq!(read.unreadable_pages, 0);
        assert_eq!(read.parts.len(), 1);
        // Through the real child: a picture-only PDF and a text cover before scanned pages.
        let picture_only = test_pdf(&[TestPage::Picture, TestPage::Picture], &[], false);
        assert_eq!(
            parts_from_pdf(&read_in_child(picture_only).expect("child")),
            Err(CoachError::MaterialNoText)
        );
        let mut pages = vec![TestPage::Lines(&[LONG, LONG, LONG])];
        pages.extend((0..6).map(|_| TestPage::Picture));
        assert_eq!(
            parts_from_pdf(&read_in_child(test_pdf(&pages, &[], false)).expect("child")),
            Err(CoachError::MaterialNoText)
        );
    }

    // --- PGN (F3) ---

    fn pgn(bytes: &[u8]) -> MaterialText {
        parts_from_pgn(bytes, &CancellationToken::new()).expect("pgn")
    }

    fn labels(read: &MaterialText) -> Vec<&str> {
        read.parts.iter().map(|part| part.label.as_str()).collect()
    }

    #[test]
    fn game_labels_come_from_event_and_players_and_skip_unknown_tags() {
        let read = pgn(
            b"[Event \"Chapter 1: The Italian\"]\n[White \"A\"]\n[Black \"B\"]\n\n1. e4 e5 *\n\n\
[Event \"?\"]\n[White \"Carlsen, M\"]\n[Black \"Nepo\"]\n\n1. d4 *\n\n\
[Event \"Only event\"]\n[White \"?\"]\n[Black \"X\"]\n\n1. c4 *\n\n\
[Site \"x\"]\n\n1. Nf3 *\n\n\
[Event \"Say \\\"hi\\\" \\\\ there\"]\n\n1. g3 *\n",
        );
        assert_eq!(
            labels(&read),
            [
                "Chapter 1: The Italian, A – B",
                "Carlsen, M – Nepo",
                "Only event",
                "Game 4",
                "Say \"hi\" \\ there",
            ]
        );
        assert!(read.parts[0]
            .text
            .starts_with("[Event \"Chapter 1: The Italian\"]"));
        assert!(read.parts[0].text.ends_with("1. e4 e5 *"));
        assert!(read.parts.iter().all(|part| part.level == 1));
    }

    #[test]
    fn study_exports_keep_their_chapter_names_and_tags_on_one_line_are_read() {
        let read = pgn(
            b"[Event \"My study: Chapter A\"] [Site \"https://lichess.org/study/x\"]\n\
[White \"?\"] [Black \"?\"]\n\n{ Intro } 1. e4 *\n\n[Event \"My study: Chapter B\"]\n\n1. d4 *\n",
        );
        assert_eq!(
            labels(&read),
            ["My study: Chapter A", "My study: Chapter B"]
        );
    }

    #[test]
    fn a_tag_inside_a_brace_comment_is_not_a_new_game_and_crlf_is_read() {
        let read = pgn(b"[Event \"One\"]\r\n\r\n1. e4 { see\r\n[Event \"Fake\"]\r\n} e5 *\r\n\r\n[Event \"Two\"]\r\n\r\n1. d4 *\r\n");
        assert_eq!(labels(&read), ["One", "Two"]);
        assert!(read.parts[0].text.contains("[Event \"Fake\"]"));
        assert!(!read.parts[0].text.contains('\r'));
    }

    #[test]
    fn latin1_bytes_a_byte_order_mark_and_mixed_files_are_decoded_per_line() {
        let read =
            pgn(b"[Event \"Turnier M\xfcnchen\"]\n[White \"J\xf6rg\"]\n[Black \"B\"]\n\n1. e4 *\n");
        assert_eq!(labels(&read), ["Turnier München, Jörg – B"]);
        let read = pgn(b"\xEF\xBB\xBF[Event \"Caf\xe9\"]\n\n1. e4 *\n");
        assert_eq!(labels(&read), ["Café"], "one game, the mark is no text");
        let read = pgn(
            "[Event \"Größe\"]\n\n1. e4 *\n\n[Event \"M\u{fc}\"]\n\n1. d4 *\n"
                .as_bytes()
                .iter()
                .copied()
                .chain(b"\n[Event \"Gr\xf6\xdfe\"]\n\n1. c4 *\n".iter().copied())
                .collect::<Vec<_>>()
                .as_slice(),
        );
        assert_eq!(labels(&read), ["Größe", "Mü", "Größe"]);
    }

    #[test]
    fn a_game_longer_than_a_part_continues_and_more_than_two_thousand_games_are_cut() {
        let moves = "{ a long comment } 1. e4 e5\n".repeat(1_000);
        let game = format!("[Event \"Long\"]\n\n{moves}*\n");
        let read = pgn(game.as_bytes());
        assert!(read.parts.len() >= 2);
        assert_eq!(read.parts[1].label, "Long (2)");
        assert!(read
            .parts
            .iter()
            .all(|part| part.text.len() <= MAX_MATERIAL_PART_BYTES));
        let many: String = (0..2_005)
            .map(|n| format!("[Event \"G{n}\"]\n\n1. e4 *\n\n"))
            .collect();
        let read = pgn(many.as_bytes());
        assert_eq!(read.parts.len(), MAX_MATERIAL_GAMES);
        assert!(read.cut);
        assert_eq!(read.parts.last().unwrap().label, "G1999");
    }

    #[test]
    fn an_escape_line_in_the_header_keeps_the_players_and_a_large_file_is_never_decoded_whole() {
        let read =
            pgn(b"[Event \"E\"]\n% a note for tools\n[White \"A\"]\n[Black \"B\"]\n\n1. e4 *\n");
        assert_eq!(labels(&read), ["E, A – B"]);
        // Splitting stops past the byte bound: games after it are not even decoded.
        let game = format!(
            "[Event \"G\"]\n\n{{ {} }} 1. e4 *\n\n",
            "c".repeat(1_000_000)
        );
        let big = game.repeat(20);
        let split = crate::pgn::split_games_lenient(
            big.as_bytes(),
            2_000,
            3_000_000,
            &CancellationToken::new(),
        )
        .unwrap();
        assert!(split.cut);
        assert!(split.games.len() <= 4, "{}", split.games.len());
        let read = pgn(big.as_bytes());
        assert!(read.cut);
        // The bound counts the kept text: CRLF line ends count as one byte each.
        let crlf = "[Event \"E\"]\r\n\r\n1. e4 *\r\n";
        let lf_len = crlf.replace("\r\n", "\n").len();
        let exact =
            crate::pgn::split_games_lenient(crlf.as_bytes(), 10, lf_len, &CancellationToken::new())
                .unwrap();
        assert!(!exact.cut, "the LF text fits its bound exactly");
        assert_eq!(exact.games[0].len(), lf_len);
        assert!(text_of(&read.parts).len() <= MAX_MATERIAL_TEXT_BYTES);
    }

    #[test]
    fn a_cancelled_pgn_read_is_cancelled() {
        let cancelled = CancellationToken::new();
        cancelled.cancel();
        assert_eq!(
            parts_from_pgn(b"[Event \"x\"]\n\n1. e4 *\n", &cancelled),
            Err(CoachError::Cancelled)
        );
    }

    // --- Store (F6) ---

    #[tokio::test]
    async fn attach_replaces_in_one_transaction_and_remove_is_idempotent() {
        let f = fixture();
        let id = material(&f.notebook, "Book").await;
        let info = f
            .files
            .store_file(id.clone(), "book.txt".into(), 100, sample(3))
            .await
            .unwrap();
        assert_eq!((info.parts, info.name.as_str()), (3, "book.txt"));
        assert_eq!(f.files.parts(id.clone()).await.unwrap().len(), 3);
        // Replace: the earlier parts are gone, never mixed with the new ones.
        f.files
            .store_file(id.clone(), "other.md".into(), 10, sample(1))
            .await
            .unwrap();
        let parts = f.files.parts(id.clone()).await.unwrap();
        assert_eq!(parts.len(), 1);
        assert_eq!(
            f.files
                .summary(id.clone(), &CancellationToken::new())
                .await
                .unwrap()
                .unwrap()
                .name,
            "other.md"
        );
        f.files.remove_file(id.clone()).await.unwrap();
        assert_eq!(
            f.files
                .summary(id.clone(), &CancellationToken::new())
                .await
                .unwrap(),
            None
        );
        assert!(f.files.parts(id.clone()).await.unwrap().is_empty());
        f.files
            .remove_file(id)
            .await
            .expect("removing a material without a file succeeds");
    }

    #[test]
    fn a_failed_or_cancelled_replace_rolls_back_to_the_earlier_file() {
        let dir = tempfile::tempdir().unwrap();
        let OpenOutcome::Opened(connection) =
            open_or_recreate(&AppDataDir::for_test(dir.path()), &CancellationToken::new())
        else {
            panic!("store opens");
        };
        let none = CancellationToken::new();
        let earlier = sample(2);
        write_file(
            &connection,
            "m".into(),
            "a.txt".into(),
            1,
            &earlier,
            UNBOUNDED,
            EditBase::Replace,
            &none,
        )
        .unwrap();
        // Cancelled after the earlier rows were deleted inside the transaction: everything rolls back.
        let cancelled = CancellationToken::new();
        cancelled.cancel();
        assert!(matches!(
            write_file(
                &connection,
                "m".into(),
                "b.txt".into(),
                1,
                &sample(5),
                UNBOUNDED,
                EditBase::Replace,
                &cancelled
            ),
            Err(StoreOpError::Cancelled)
        ));
        // A failing insert (a trigger refuses the third part) rolls back the same way.
        connection
            .execute_batch(
                "CREATE TRIGGER refuse_third BEFORE INSERT ON MaterialParts WHEN NEW.Ord = 3 \
                 BEGIN SELECT RAISE(ABORT, 'refused'); END;",
            )
            .unwrap();
        assert!(matches!(
            write_file(
                &connection,
                "m".into(),
                "c.txt".into(),
                1,
                &sample(5),
                UNBOUNDED,
                EditBase::Replace,
                &none
            ),
            Err(StoreOpError::Sqlite(_))
        ));
        let name: String = connection
            .query_row(
                "SELECT Name FROM MaterialFiles WHERE MaterialId = 'm'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let parts: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM MaterialParts WHERE MaterialId = 'm'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            (name.as_str(), parts),
            ("a.txt", 2),
            "the earlier file, whole"
        );
    }

    #[tokio::test]
    async fn the_total_bound_refuses_an_attach_that_would_pass_it() {
        let dir = tempfile::tempdir().unwrap();
        let files = MaterialFileStore::for_test_with_bounds(
            AppDataDir::for_test(dir.path()),
            text_bound(60),
        );
        let one = sample(1); // 19 bytes of text
        files
            .store_file("a".into(), "a".into(), 1, one.clone())
            .await
            .unwrap();
        files
            .store_file("b".into(), "b".into(), 1, sample(2))
            .await
            .unwrap();
        assert_eq!(
            files.store_file("c".into(), "c".into(), 1, sample(2)).await,
            Err(MaterialStoreError::Full)
        );
        // Replacing a material's own file does not count its earlier text.
        files
            .store_file("b".into(), "b".into(), 1, sample(2))
            .await
            .unwrap();
        assert_eq!(
            CoachError::from(MaterialStoreError::Full),
            CoachError::MaterialStoreFull
        );
    }

    #[tokio::test]
    async fn the_sweep_removes_rows_of_deleted_materials_and_does_nothing_without_a_notebook() {
        let f = fixture();
        let kept = material(&f.notebook, "Kept").await;
        f.files
            .store_file(kept.clone(), "k".into(), 1, sample(1))
            .await
            .unwrap();
        f.files
            .store_file("gone".into(), "g".into(), 1, sample(1))
            .await
            .unwrap();
        let summaries = f.files.file_summaries(&f.notebook, None).await.unwrap();
        assert_eq!(summaries.keys().collect::<Vec<_>>(), [&kept]);
        assert!(f.files.parts("gone".into()).await.unwrap().is_empty());

        // The file of a material the Coach deleted stays for the undo, and takes no new file.
        f.notebook
            .coach_delete("turn-1".into(), CoachDeleteKind::Material, kept.clone())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(f.files.sweep(&f.notebook).await, Ok(Some(HashSet::new())));
        assert!(!f.files.parts(kept.clone()).await.unwrap().is_empty());
        let attached = keep_read_file(
            &f.files,
            &f.notebook,
            kept.clone(),
            ReadMaterialFile {
                name: "new".into(),
                source_bytes: 1,
                text: sample(1),
            },
            &CancellationToken::new(),
        )
        .await;
        assert!(matches!(attached, Err(CoachError::NotFound)));
        f.notebook.undo_coach_turn_for_test("turn-1").await.unwrap();
        let summaries = f.files.file_summaries(&f.notebook, None).await.unwrap();
        assert_eq!(summaries.keys().collect::<Vec<_>>(), [&kept]);

        // A notebook that cannot be read: the rows stay.
        let dir = tempfile::tempdir().unwrap();
        let closed = NotebookStore::for_test(
            AppDataDir::for_test(dir.path()),
            false,
            MAX_ENTRIES,
            Arc::new(|| 0),
        );
        let files = MaterialFileStore::for_test(AppDataDir::for_test(dir.path()));
        files
            .store_file("orphan".into(), "o".into(), 1, sample(1))
            .await
            .unwrap();
        assert_eq!(files.sweep(&closed).await, Ok(None));
        assert!(files
            .summary("orphan".into(), &CancellationToken::new())
            .await
            .unwrap()
            .is_some());
    }

    #[tokio::test]
    async fn a_second_attach_of_the_same_material_is_busy_until_the_first_settles() {
        let f = fixture();
        let guard = f.files.begin_attach("m").expect("first");
        assert!(matches!(f.files.begin_attach("m"), Err(CoachError::Busy)));
        assert!(f.files.begin_attach("other").is_ok());
        drop(guard);
        assert!(
            f.files.begin_attach("m").is_ok(),
            "released on drop, Cancel included"
        );
    }

    fn store_path(dir: &tempfile::TempDir) -> std::path::PathBuf {
        dir.path().join("coach").join(STORE_FILE_NAME)
    }

    fn write_db(path: &Path, version: i32) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let connection = Connection::open(path).unwrap();
        connection
            .execute_batch(&format!(
                "CREATE TABLE MaterialFiles (MaterialId TEXT); CREATE TABLE MaterialParts (X TEXT); \
                 PRAGMA user_version = {version};"
            ))
            .unwrap();
    }

    #[tokio::test]
    async fn a_newer_store_is_left_untouched_and_answered_unavailable() {
        let dir = tempfile::tempdir().unwrap();
        let path = store_path(&dir);
        write_db(&path, SCHEMA_VERSION + 1);
        let before = std::fs::read(&path).unwrap();
        let files = MaterialFileStore::for_test(AppDataDir::for_test(dir.path()));
        assert_eq!(
            files.summary("x".into(), &CancellationToken::new()).await,
            Err(MaterialStoreError::Unavailable)
        );
        assert_eq!(std::fs::read(&path).unwrap(), before);
        assert_eq!(
            CoachError::from(MaterialStoreError::Unavailable),
            CoachError::Unavailable
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_store_that_cannot_be_read_is_left_untouched_and_read_again_later() {
        use crate::coach::sqlite_store::test_support::UnreadableFile;

        let dir = tempfile::tempdir().unwrap();
        let path = store_path(&dir);
        let files = MaterialFileStore::for_test(AppDataDir::for_test(dir.path()));
        files
            .store_file("x".into(), "x".into(), 1, sample(1))
            .await
            .unwrap();
        files.shutdown().await;
        let before = std::fs::read(&path).unwrap();
        let Some(unreadable) = UnreadableFile::new(&path) else {
            return;
        };

        let files = MaterialFileStore::for_test(AppDataDir::for_test(dir.path()));
        assert_eq!(
            files.summary("x".into(), &CancellationToken::new()).await,
            Err(MaterialStoreError::Unavailable)
        );

        drop(unreadable);
        assert_eq!(std::fs::read(&path).unwrap(), before);
        let files = MaterialFileStore::for_test(AppDataDir::for_test(dir.path()));
        assert!(files
            .summary("x".into(), &CancellationToken::new())
            .await
            .unwrap()
            .is_some());
    }

    #[tokio::test]
    async fn a_damaged_or_older_store_is_created_again_empty() {
        let dir = tempfile::tempdir().unwrap();
        let path = store_path(&dir);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, b"this is not a database at all, only some bytes").unwrap();
        let files = MaterialFileStore::for_test(AppDataDir::for_test(dir.path()));
        assert_eq!(
            files.summary("x".into(), &CancellationToken::new()).await,
            Ok(None)
        );
        files
            .store_file("x".into(), "x".into(), 1, sample(1))
            .await
            .unwrap();

        let dir = tempfile::tempdir().unwrap();
        write_db(&store_path(&dir), 0);
        let files = MaterialFileStore::for_test(AppDataDir::for_test(dir.path()));
        assert_eq!(
            files.summary("x".into(), &CancellationToken::new()).await,
            Ok(None)
        );
        files
            .store_file("x".into(), "x".into(), 1, sample(1))
            .await
            .unwrap();
    }

    // --- Commands and the readers of the summaries (F7) ---

    fn app_state(
        f: &Fixture,
        coach_on: Option<bool>,
    ) -> (crate::AppState, Option<tempfile::TempDir>) {
        use crate::credentials::{CoachCredentials, MemoryCredentialStore};
        let registry = f.dir.path().join("registry.json");
        let authority = SharedPathAuthority::installed(
            PathAuthority::open(registry, vec![]).expect("authority"),
        );
        let state = crate::AppState {
            pgn_path_authority: authority,
            notebook: Arc::clone(&f.notebook),
            material_files: Arc::clone(&f.files),
            ..Default::default()
        };
        let keys = coach_on.map(|on| {
            let (credentials, directory) =
                CoachCredentials::for_test(Arc::new(MemoryCredentialStore::default()));
            assert!(state
                .coach
                .set(super::super::Coach::new(on, Arc::new(credentials)).expect("coach"))
                .is_ok());
            directory
        });
        (state, keys)
    }

    async fn attach(
        state: &crate::AppState,
        id: &str,
        path: Option<std::path::PathBuf>,
    ) -> Result<MaterialFileInfo, CoachError> {
        attach_material_file(state, "main", id.to_owned(), None, move || {
            path.map(Ok::<_, ()>)
        })
        .await
    }

    fn file_in(dir: &tempfile::TempDir, name: &str, bytes: &[u8]) -> std::path::PathBuf {
        let path = dir.path().join(name);
        std::fs::write(&path, bytes).unwrap();
        path
    }

    #[tokio::test]
    async fn attach_reads_stores_and_answers_only_the_summary() {
        let f = fixture();
        let (state, _keys) = app_state(&f, Some(true));
        let id = material(&f.notebook, "Course").await;
        let path = file_in(
            &f.dir,
            "Course games.pgn",
            b"[Event \"Ch 1\"]\n\n1. e4 *\n\n[Event \"Ch 2\"]\n\n1. d4 *\n",
        );
        let info = attach(&state, &id, Some(path)).await.expect("attached");
        let stored: usize = f
            .files
            .parts(id.clone())
            .await
            .unwrap()
            .iter()
            .map(|p| p.text.len())
            .sum();
        assert_eq!(
            info,
            MaterialFileInfo {
                material_id: id.clone(),
                name: "Course games.pgn".into(),
                kind: MaterialFileKind::Pgn,
                parts: 2,
                text_bytes: stored as u32,
                cut: false,
                unreadable_pages: 0,
                pictures: 0,
                pictures_missing: false,
                added_at: info.added_at,
            }
        );
        let json = serde_json::to_string(&info).unwrap();
        let dir_in_json = serde_json::to_string(&f.dir.path().to_string_lossy()).unwrap();
        assert!(!json.contains("1. e4"));
        assert!(
            !json.contains(dir_in_json.trim_matches('"')),
            "no path in the answer"
        );
    }

    async fn choose(
        state: &crate::AppState,
        window: &str,
        choice: &str,
        path: Option<std::path::PathBuf>,
    ) -> Result<ChosenMaterialFile, CoachError> {
        choose_material_file(state, window, choice.into(), None, move || {
            path.map(Ok::<_, ()>)
        })
        .await
    }

    #[tokio::test]
    async fn a_file_is_chosen_before_its_material_exists_and_attached_once() {
        let f = fixture();
        let (state, _keys) = app_state(&f, Some(true));
        let path = file_in(&f.dir, "Lessons.docx", &docx_with_pictures());
        let chosen = choose(&state, "main", "c1", Some(path))
            .await
            .expect("chosen");
        assert_eq!(
            (
                chosen.name.as_str(),
                chosen.kind,
                chosen.parts,
                chosen.pictures
            ),
            ("Lessons.docx", MaterialFileKind::Word, 1, 2)
        );
        assert!(!serde_json::to_string(&chosen).unwrap().contains("Caption"));

        let id = material(&f.notebook, "Lessons").await;
        // Another window's choice is unknown there.
        assert_eq!(
            attach_chosen_material_file(&state, "report", id.clone(), "c1").await,
            Err(CoachError::InvalidInput)
        );
        let info = attach_chosen_material_file(&state, "main", id.clone(), "c1")
            .await
            .expect("attached");
        assert_eq!((info.pictures, info.pictures_missing), (2, false));
        assert_eq!(f.files.pictures(id.clone()).await.unwrap().len(), 3);
        assert_eq!(
            f.files
                .summary(id.clone(), &CancellationToken::new())
                .await
                .unwrap(),
            Some(info),
            "the list reads the same summary"
        );
        assert_eq!(
            attach_chosen_material_file(&state, "main", id, "c1").await,
            Err(CoachError::InvalidInput),
            "used up"
        );
    }

    fn held(f: &Fixture, window: &str) -> Vec<String> {
        f.files
            .chosen
            .lock()
            .get(window)
            .into_iter()
            .flatten()
            .map(|(choice, _)| choice.clone())
            .collect()
    }

    #[tokio::test]
    async fn a_second_choice_that_is_dismissed_fails_or_is_cancelled_leaves_the_first() {
        let f = fixture();
        let (state, _keys) = app_state(&f, Some(true));
        let file = |name: &str, text: &[u8]| Some(file_in(&f.dir, name, text));
        choose(&state, "main", "first", file("a.txt", b"first"))
            .await
            .unwrap();
        assert_eq!(
            choose(&state, "main", "second", None).await,
            Err(CoachError::Cancelled)
        );
        assert_eq!(
            choose(&state, "main", "third", file("empty.txt", b" ")).await,
            Err(CoachError::MaterialEmpty)
        );
        // A cancel that lands after the reading and before the file is held.
        let cancelled = CancellationToken::new();
        cancelled.cancel();
        let read = ReadMaterialFile {
            name: "late.txt".into(),
            source_bytes: 1,
            text: sample(1),
        };
        assert_eq!(
            f.files.chosen.put("main", "late".into(), read, &cancelled),
            Err(CoachError::Cancelled)
        );
        assert_eq!(held(&f, "main"), ["first"]);
        let id = material(&f.notebook, "A").await;
        attach_chosen_material_file(&state, "main", id.clone(), "first")
            .await
            .expect("the first choice is still there");
        assert_eq!(file_text(&f.files, &id).await.as_deref(), Some("first"));
    }

    #[tokio::test]
    async fn dropping_one_choice_keeps_the_other_and_a_window_holds_two_at_most() {
        let f = fixture();
        let (state, _keys) = app_state(&f, Some(true));
        for choice in ["a", "b"] {
            let path = file_in(&f.dir, "x.txt", choice.as_bytes());
            choose(&state, "main", choice, Some(path)).await.unwrap();
        }
        assert!(f.files.chosen.take("main", "a").is_some());
        assert!(f.files.chosen.take("main", "a").is_none());
        assert_eq!(held(&f, "main"), ["b"]);
        for choice in ["c", "d"] {
            let path = file_in(&f.dir, "x.txt", choice.as_bytes());
            choose(&state, "main", choice, Some(path)).await.unwrap();
        }
        assert_eq!(held(&f, "main"), ["c", "d"]);
        assert_eq!(
            choose(&state, "main", "a\u{7}b", None).await,
            Err(CoachError::InvalidInput)
        );
    }

    #[tokio::test]
    async fn a_chosen_file_goes_with_its_window_and_at_exit() {
        let f = fixture();
        let (state, _keys) = app_state(&f, Some(true));
        for window in ["main", "report"] {
            choose(&state, window, "c", Some(file_in(&f.dir, "a.txt", b"text")))
                .await
                .unwrap();
        }
        crate::cancel_destroyed_window_operations(&state, "main");
        assert!(held(&f, "main").is_empty());
        assert_eq!(
            held(&f, "report"),
            ["c"],
            "the other window keeps its choice"
        );
        f.files.shutdown().await;
        assert!(f.files.chosen.lock().is_empty());
    }

    #[tokio::test]
    async fn a_choice_cancelled_while_the_picker_is_open_holds_nothing() {
        let f = fixture();
        let (state, _keys) = app_state(&f, Some(true));
        let path = file_in(&f.dir, "a.txt", b"text");
        let ticket = state.operations.prepare_read("main").expect("ticket");
        let (picker, HeldPicker { opened, answer }) = held_picker();
        let choice = choose_material_file(&state, "main", "c".into(), Some(ticket), picker);
        let leave = async {
            opened.await.expect("the picker opened");
            crate::cancel_destroyed_window_operations(&state, "main");
        };
        let (chosen, ()) = tokio::join!(choice, leave);
        assert_eq!(chosen, Err(CoachError::Cancelled));
        answer.send(path).expect("the picker still waits");
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        assert!(f.files.chosen.lock().is_empty());
    }

    #[tokio::test]
    async fn attaching_a_choice_to_a_material_that_is_gone_stores_nothing() {
        let f = fixture();
        let (state, _keys) = app_state(&f, Some(true));
        choose(&state, "main", "c", Some(file_in(&f.dir, "a.txt", b"text")))
            .await
            .unwrap();
        assert_eq!(
            attach_chosen_material_file(&state, "main", "no-such".into(), "c").await,
            Err(CoachError::NotFound)
        );
        assert!(f.files.parts("no-such".into()).await.unwrap().is_empty());
        assert!(f.files.begin_attach("no-such").is_ok(), "the guard is free");
    }

    #[tokio::test]
    async fn a_word_file_from_before_its_pictures_were_kept_says_so() {
        let f = fixture();
        let id = material(&f.notebook, "Old").await;
        let with_marker = |kind| MaterialText {
            kind,
            ..parts_from_text("Look:\n[picture 1]", MaterialFileKind::Text)
        };
        let missing = |id: String| async {
            f.files
                .summary(id, &CancellationToken::new())
                .await
                .unwrap()
                .unwrap()
                .pictures_missing
        };
        for (text, expected) in [
            (with_marker(MaterialFileKind::Word), true),
            (with_marker(MaterialFileKind::Text), false),
            (parts_from_text("No picture", MaterialFileKind::Word), false),
            (
                // Every drawing unreadable: attaching it again would not help.
                MaterialText {
                    pictures: vec![None],
                    ..with_marker(MaterialFileKind::Word)
                },
                false,
            ),
        ] {
            f.files
                .store_file(id.clone(), "old.docx".into(), 1, text)
                .await
                .unwrap();
            assert_eq!(missing(id.clone()).await, expected);
        }
    }

    #[tokio::test]
    async fn attach_answers_each_closed_error() {
        let f = fixture();
        let id = material(&f.notebook, "Book").await;
        // The Coach switched off, or absent.
        for coach in [Some(false), None] {
            let (state, _keys) = app_state(&f, coach);
            let path = file_in(&f.dir, "a.txt", b"text");
            assert_eq!(
                attach(&state, &id, Some(path)).await,
                Err(CoachError::Unavailable)
            );
        }
        let (state, _keys) = app_state(&f, Some(true));
        // A dismissed picker.
        assert_eq!(attach(&state, &id, None).await, Err(CoachError::Cancelled));
        // Kinds, sizes, content.
        let cases: Vec<(&str, Vec<u8>, CoachError)> = vec![
            ("a.doc", b"x".to_vec(), CoachError::DocumentUnsupported),
            ("a.epub", b"x".to_vec(), CoachError::DocumentUnsupported),
            (
                "big.txt",
                vec![b'a'; super::super::document_text::MAX_TEXT_FILE_BYTES + 1],
                CoachError::DocumentTooLarge,
            ),
            (
                "bad.txt",
                b"\xff\xfe broken".to_vec(),
                CoachError::DocumentUnreadable,
            ),
            (
                "bad.docx",
                b"not a zip".to_vec(),
                CoachError::DocumentUnreadable,
            ),
            ("empty.md", b"  \n".to_vec(), CoachError::MaterialEmpty),
            (
                "none.pgn",
                b"; nothing\n".to_vec(),
                CoachError::MaterialEmpty,
            ),
        ];
        for (name, bytes, expected) in cases {
            let path = file_in(&f.dir, name, &bytes);
            assert_eq!(
                attach(&state, &id, Some(path)).await,
                Err(expected),
                "{name}"
            );
        }
        // Step 11a, R1: the material path takes the same sizes of Word document as the notes
        // import. A file above the bound is only sized: its declared length is checked first.
        let large = file_in(
            &f.dir,
            "large.docx",
            &crate::coach::note_import::tests::docx_with_stored_picture(
                "Develop first.",
                crate::coach::note_import::tests::ABOVE_THE_OLD_DOCX_BOUND,
            ),
        );
        assert!(attach(&state, &id, Some(large)).await.is_ok());
        let too_large = f.dir.path().join("too-large.docx");
        std::fs::File::create(&too_large)
            .unwrap()
            .set_len(super::super::document_text::MAX_DOCX_FILE_BYTES as u64 + 1)
            .unwrap();
        assert_eq!(
            attach(&state, &id, Some(too_large)).await,
            Err(CoachError::DocumentTooLarge)
        );
        assert_eq!(
            attach(&state, "", Some(f.dir.path().join("x.txt"))).await,
            Err(CoachError::InvalidInput)
        );
        // A deleted material.
        let path = file_in(&f.dir, "a.txt", b"text");
        assert_eq!(
            attach(&state, "no-such-material", Some(path)).await,
            Err(CoachError::NotFound)
        );
        // Busy while another attach of the same material runs.
        let guard = f.files.begin_attach(&id).unwrap();
        let path = file_in(&f.dir, "a.txt", b"text");
        assert_eq!(
            attach(&state, &id, Some(path.clone())).await,
            Err(CoachError::Busy)
        );
        drop(guard);
        assert!(attach(&state, &id, Some(path)).await.is_ok());
        // A full store.
        let small = MaterialFileStore::for_test_with_bounds(
            AppDataDir::for_test(f.dir.path()),
            text_bound(2),
        );
        let state = crate::AppState {
            material_files: small,
            ..app_state(&f, Some(true)).0
        };
        let path = file_in(&f.dir, "a.txt", b"some text");
        assert_eq!(
            attach(&state, &id, Some(path)).await,
            Err(CoachError::MaterialStoreFull)
        );
    }

    #[tokio::test]
    async fn a_ticket_cancelled_attach_stores_nothing_and_frees_the_material() {
        let f = fixture();
        let (state, _keys) = app_state(&f, Some(true));
        let id = material(&f.notebook, "Book").await;
        let path = file_in(&f.dir, "a.txt", b"some text");
        let ticket = state.operations.prepare_read("main").expect("ticket");
        let operations = state.operations.clone();
        let cancel_ticket = ticket.clone();
        let answer = attach_material_file(&state, "main", id.clone(), Some(ticket), move || {
            // Cancel while the picker is open: the read never starts.
            operations
                .cancel_read(&cancel_ticket, "main")
                .expect("cancel");
            Some(Ok::<_, ()>(path))
        })
        .await;
        assert_eq!(answer, Err(CoachError::Cancelled));
        assert_nothing_stored_and_guard_free(&f, &id).await;
    }

    /// A fake picker that stays open until the test answers it (or drops `answer`, which dismisses
    /// it), and says through `opened` when it has opened.
    struct HeldPicker {
        opened: tokio::sync::oneshot::Receiver<()>,
        answer: std::sync::mpsc::Sender<std::path::PathBuf>,
    }

    type FakePicker = Box<dyn FnOnce() -> Option<Result<std::path::PathBuf, ()>> + Send>;

    fn held_picker() -> (FakePicker, HeldPicker) {
        let (opened_tx, opened) = tokio::sync::oneshot::channel();
        let (answer, answer_rx) = std::sync::mpsc::channel();
        let picker: FakePicker = Box::new(move || {
            let _ = opened_tx.send(());
            answer_rx.recv().ok().map(Ok)
        });
        (picker, HeldPicker { opened, answer })
    }

    async fn assert_nothing_stored_and_guard_free(f: &Fixture, id: &str) {
        assert_eq!(
            f.files
                .summary(id.to_owned(), &CancellationToken::new())
                .await
                .unwrap(),
            None
        );
        assert!(
            f.files.begin_attach(id).is_ok(),
            "the busy guard was released"
        );
    }

    #[tokio::test]
    async fn shutdown_with_the_picker_open_drains_at_once_and_discards_the_late_pick() {
        let f = fixture();
        let (state, _keys) = app_state(&f, Some(true));
        let id = material(&f.notebook, "Book").await;
        let path = file_in(&f.dir, "a.txt", b"some text");
        let ticket = state.operations.prepare_read("main").expect("ticket");
        let (picker, HeldPicker { opened, answer }) = held_picker();
        let attach = attach_material_file(&state, "main", id.clone(), Some(ticket), picker);
        let shutdown = async {
            opened.await.expect("the picker opened");
            crate::shutdown_backend_with_attachments(
                &crate::engine::EngineSupervisor::default(),
                &crate::game::GameManager::new(),
                None,
                &state.operations,
                std::future::ready(Ok(())),
                std::future::ready(Ok(())),
                crate::SHUTDOWN_BUDGET,
            )
            .await
        };
        // The picker never returns on its own; the drain must not wait for it.
        let (answer_now, clean) = tokio::time::timeout(std::time::Duration::from_secs(3), async {
            tokio::join!(attach, shutdown)
        })
        .await
        .expect("shutdown ends well inside the budget with the picker still open");
        assert_eq!(answer_now, Err(CoachError::Cancelled));
        assert!(clean, "the shutdown cleanup finished without a failure");
        // The player answers the orphaned dialog afterwards: the pick is discarded unread.
        answer.send(path).expect("the picker still waits");
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        assert_nothing_stored_and_guard_free(&f, &id).await;
    }

    #[tokio::test]
    async fn a_renderer_cancel_while_the_picker_is_open_answers_at_once() {
        let f = fixture();
        let (state, _keys) = app_state(&f, Some(true));
        let id = material(&f.notebook, "Book").await;
        let path = file_in(&f.dir, "a.txt", b"some text");
        let ticket = state.operations.prepare_read("main").expect("ticket");
        let (picker, HeldPicker { opened, answer }) = held_picker();
        let attach = attach_material_file(&state, "main", id.clone(), Some(ticket.clone()), picker);
        let cancel = async {
            opened.await.expect("the picker opened");
            state
                .operations
                .cancel_read(&ticket, "main")
                .expect("cancel");
        };
        let (answer_now, ()) = tokio::time::timeout(std::time::Duration::from_secs(3), async {
            tokio::join!(attach, cancel)
        })
        .await
        .expect("the cancel answers without the picker");
        assert_eq!(answer_now, Err(CoachError::Cancelled));
        answer.send(path).expect("the picker still waits");
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        assert_nothing_stored_and_guard_free(&f, &id).await;
    }

    #[tokio::test]
    async fn a_cancellation_outranks_a_picker_failure() {
        let f = fixture();
        let (state, _keys) = app_state(&f, Some(true));
        let id = material(&f.notebook, "Book").await;
        let ticket = state.operations.prepare_read("main").expect("ticket");
        let operations = state.operations.clone();
        let cancel_ticket = ticket.clone();
        let answer = attach_material_file(&state, "main", id.clone(), Some(ticket), move || {
            // The cancellation and the picker's failure are both present when the flow resumes.
            operations
                .cancel_read(&cancel_ticket, "main")
                .expect("cancel");
            Some(Err::<std::path::PathBuf, ()>(()))
        })
        .await;
        assert_eq!(answer, Err(CoachError::Cancelled));
        assert_nothing_stored_and_guard_free(&f, &id).await;
    }

    #[tokio::test]
    async fn remove_needs_no_coach_and_a_store_failure_is_its_closed_code() {
        let f = fixture();
        let id = material(&f.notebook, "Book").await;
        f.files
            .store_file(id.clone(), "a".into(), 1, sample(1))
            .await
            .unwrap();
        for coach in [Some(false), None] {
            let (state, _keys) = app_state(&f, coach);
            remove_material_file(&state, id.clone())
                .await
                .expect("no Coach needed");
            assert_eq!(
                f.files
                    .summary(id.clone(), &CancellationToken::new())
                    .await
                    .unwrap(),
                None
            );
            remove_material_file(&state, id.clone())
                .await
                .expect("no file is no error");
            assert_eq!(
                remove_material_file(&state, String::new()).await,
                Err(CoachError::InvalidInput)
            );
        }
        let (mut state, _keys) = app_state(&f, Some(true));
        state.material_files = Arc::new(MaterialFileStore::new());
        assert_eq!(
            remove_material_file(&state, id).await,
            Err(CoachError::Unavailable)
        );
        assert_eq!(
            CoachError::from(MaterialStoreError::Storage),
            CoachError::Storage
        );
        assert_eq!(
            CoachError::from(MaterialStoreError::Cancelled),
            CoachError::Cancelled
        );
        assert_eq!(
            CoachError::from(MaterialStoreError::Conflict),
            CoachError::Conflict
        );
    }

    /// What the editor that loaded `info` sends with its save.
    fn base_of(info: &MaterialFileInfo) -> EditBase {
        EditBase::Loaded {
            updated_at: info.added_at as f64,
        }
    }

    /// f-20261224-80: a save names the text it was based on, so what the Coach wrote while the
    /// editor was open stays until the player replaces it on purpose.
    #[tokio::test]
    async fn a_save_over_text_written_since_the_load_is_refused_until_the_player_replaces_it() {
        let f = fixture();
        let (state, _keys) = app_state(&f, Some(true));
        let id = material(&f.notebook, "Notes").await;
        f.files
            .store_file(id.clone(), "notes.txt".into(), 12, sample(1))
            .await
            .unwrap();
        let coach_writes = |text: &'static str| {
            f.files.replace_text_keeping(
                id.clone(),
                "change".into(),
                "notes.txt".into(),
                parts_from_text(text, MaterialFileKind::Text),
            )
        };
        let load = || async {
            read_material_file(&state, id.clone(), 1)
                .await
                .expect("read")
        };

        // Without a write in between the save goes through, and its answer is the next base.
        let saved = save_material_text(
            &state,
            id.clone(),
            "Mine".into(),
            base_of(&load().await.info),
        )
        .await
        .expect("saved");
        assert_eq!(load().await.info, saved);
        let loaded = base_of(&saved);

        coach_writes("The Coach's").await.unwrap();
        assert_eq!(
            save_material_text(&state, id.clone(), "Mine again".into(), loaded).await,
            Err(CoachError::Conflict)
        );
        assert_eq!(read_whole_text(&state, &id).await, "The Coach's");

        // The Coach's text was undone: what the editor loaded is stored again.
        assert!(f
            .files
            .swap_kept(id.clone(), "change".into())
            .await
            .unwrap());
        save_material_text(&state, id.clone(), "Mine again".into(), loaded)
            .await
            .expect("saved over the text it loaded");
        assert_eq!(read_whole_text(&state, &id).await, "Mine again");

        // The second save of a refused draft replaces.
        coach_writes("The Coach's second").await.unwrap();
        save_material_text(&state, id.clone(), "Mine at last".into(), EditBase::Replace)
            .await
            .expect("replaced");
        assert_eq!(read_whole_text(&state, &id).await, "Mine at last");
    }

    #[test]
    fn of_a_pictures_readings_the_one_with_the_most_boards_is_kept_and_a_broken_one_dropped() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(MATERIAL_PICTURES_SQL).unwrap();
        let board =
            r#"{"fen":"4k3/8/8/8/8/8/8/4K3 w - - 0 1","bottom":"white","side_certain":true}"#;
        let one = format!(r#"{{"boards":[{board}]}}"#);
        let partial = format!(r#"{{"partial":[{board},null,{board}]}}"#);
        for (number, (photo, reading)) in (1..).zip([
            ("a", "\"unreadable\""),
            ("a", partial.as_str()),
            ("a", one.as_str()),
            ("b", "{\"later\":[]}"),
            ("b", "\"unreadable\""),
            ("c", "{\"later\":[]}"),
        ]) {
            conn.execute(
                "INSERT INTO MaterialPictures (MaterialId, Number, PhotoId, Reading) \
                 VALUES ('m', ?1, ?2, ?3)",
                params![number, photo, reading],
            )
            .unwrap();
        }
        assert_eq!(
            readings_by_picture(&conn, "m").unwrap(),
            HashMap::from([
                ("a".to_owned(), partial),
                ("b".to_owned(), "\"unreadable\"".to_owned()),
            ])
        );
    }

    /// A version is never the one it replaces, also when the clock stands still or was set back.
    #[tokio::test]
    async fn a_replaced_file_gets_a_later_version_whatever_the_clock_says() {
        let f = fixture();
        let store = || {
            f.files
                .store_file("m".into(), "notes.txt".into(), 12, sample(1))
        };
        store().await.unwrap();
        let ahead = now_millis() + 3_600_000;
        Connection::open(store_path(&f.dir))
            .unwrap()
            .execute("UPDATE MaterialFiles SET AddedAt = ?1", [ahead])
            .unwrap();
        assert_eq!(store().await.unwrap().added_at, ahead + 1);
        assert_eq!(store().await.unwrap().added_at, ahead + 2);
    }

    /// A Coach edit does not take the attach guard, so it can land after the command's own check:
    /// the save then waits for the notebook, and the store refuses it.
    #[tokio::test]
    async fn a_coach_edit_between_the_check_and_the_write_of_a_save_stays() {
        use crate::coach::notebook::CoachWriteEntryInput;
        let f = fixture();
        let (state, _keys) = app_state(&f, Some(true));
        let id = material(&f.notebook, "Notes").await;
        let loaded = f
            .files
            .store_file(id.clone(), "notes.txt".into(), 12, sample(1))
            .await
            .unwrap();
        // A write that holds the notebook, for which the save waits after its own check.
        let (entered, holds) = tokio::sync::oneshot::channel();
        let (release, released) = std::sync::mpsc::channel();
        f.notebook.set_coach_write_gate(entered, released);
        let notebook = Arc::clone(&f.notebook);
        let holder = tokio::spawn(async move {
            notebook
                .coach_write_entry(CoachWriteEntryInput {
                    turn_id: "t-hold".into(),
                    title: "Holds the notebook".into(),
                    body: "x".into(),
                    ..CoachWriteEntryInput::default()
                })
                .await
        });
        holds.await.unwrap();
        let save = save_material_text(&state, id.clone(), "Mine".into(), base_of(&loaded));
        let coach = async {
            // Long enough for the save to pass its check. A slower save is refused by that check,
            // so the test never fails for the time it takes.
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
            f.files
                .replace_text_keeping(
                    id.clone(),
                    "change".into(),
                    "notes.txt".into(),
                    parts_from_text("The Coach's", MaterialFileKind::Text),
                )
                .await
                .unwrap();
            release.send(()).unwrap();
        };
        let (saved, ()) = tokio::join!(save, coach);
        assert_eq!(saved, Err(CoachError::Conflict));
        assert_eq!(read_whole_text(&state, &id).await, "The Coach's");
        holder.await.unwrap().expect("the held write went through");
    }

    /// The store's own check, for a file that was replaced or removed.
    #[tokio::test]
    async fn the_store_refuses_a_file_that_is_no_longer_the_loaded_one() {
        let f = fixture();
        let first = f
            .files
            .store_file("m".into(), "notes.txt".into(), 12, sample(1))
            .await
            .unwrap();
        f.files
            .store_file("m".into(), "notes.txt".into(), 12, sample(2))
            .await
            .unwrap();
        for stale in [base_of(&first), EditBase::Nothing] {
            assert_eq!(
                f.files
                    .store_over("m".into(), "notes.txt".into(), 12, sample(3), stale)
                    .await,
                Err(MaterialStoreError::Conflict)
            );
        }
        assert_eq!(f.files.parts("m".into()).await.unwrap().len(), 2);
        f.files.remove_file("m".into()).await.unwrap();
        assert_eq!(
            f.files
                .store_over(
                    "m".into(),
                    "notes.txt".into(),
                    12,
                    sample(3),
                    base_of(&first)
                )
                .await,
            Err(MaterialStoreError::Conflict)
        );
        assert!(f.files.parts("m".into()).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn read_and_save_round_trip_a_one_part_text_file() {
        let f = fixture();
        let (state, _keys) = app_state(&f, Some(true));
        let id = material(&f.notebook, "Notes").await;
        f.files
            .store_file(id.clone(), "notes.md".into(), 12, sample(1))
            .await
            .unwrap();
        let read = read_material_file(&state, id.clone(), 1)
            .await
            .expect("read");
        assert_eq!(read.info.name, "notes.md");
        assert_eq!(read.info.kind, MaterialFileKind::Text);
        assert_eq!(read.info.parts, 1);
        let part = read.part.expect("part 1");
        assert_eq!(part.number, 1);
        assert_eq!(part.label, "Chapter 1");
        assert_eq!(part.text, "# Chapter 1\nText 1");
        let saved = save_material_text(
            &state,
            id.clone(),
            "Edited body".into(),
            base_of(&read.info),
        )
        .await
        .expect("saved");
        assert_eq!(saved.name, "notes.md");
        assert_eq!(saved.kind, MaterialFileKind::Text);
        let again = read_material_file(&state, id, 1).await.expect("reread");
        assert_eq!(again.part.expect("part").text, "Edited body");
    }

    #[tokio::test]
    async fn saving_a_two_part_text_file_without_edits_keeps_the_concatenated_text() {
        let f = fixture();
        let (state, _keys) = app_state(&f, None);
        let id = material(&f.notebook, "Book").await;
        f.files
            .store_file(id.clone(), "book.md".into(), 24, sample(2))
            .await
            .unwrap();
        let stored = f.files.parts(id.clone()).await.unwrap();
        let concatenated = format!("{}\n{}", stored[0].text, stored[1].text);
        assert_eq!(concatenated, "# Chapter 1\nText 1\n# Chapter 2\nText 2");
        let info = save_material_text(&state, id.clone(), concatenated.clone(), EditBase::Replace)
            .await
            .expect("saved");
        assert_eq!(info.parts, 2);
        let again_one = read_material_file(&state, id.clone(), 1)
            .await
            .expect("part 1");
        let again_two = read_material_file(&state, id.clone(), 2)
            .await
            .expect("part 2");
        assert_eq!(
            format!(
                "{}\n{}",
                again_one.part.expect("in range").text,
                again_two.part.expect("in range").text
            ),
            concatenated
        );
        let outside = read_material_file(&state, id.clone(), 3)
            .await
            .expect("summary");
        assert!(outside.part.is_none());
        assert_eq!(outside.info.parts, 2);
        assert_eq!(
            read_material_file(&state, id, 0).await.expect("zero").part,
            None
        );
    }

    /// Every part of a file as the editor joins it, read part by part through the command.
    async fn read_whole_text(state: &crate::AppState, id: &str) -> String {
        let mut text = String::new();
        let mut number = 1;
        loop {
            let read = read_material_file(state, id.to_owned(), number)
                .await
                .expect("read");
            let part = read.part.expect("in range");
            text.push_str(&part.text);
            if number == read.info.parts {
                return text;
            }
            if !part.line_continues {
                text.push('\n');
            }
            number += 1;
        }
    }

    #[tokio::test]
    async fn saving_a_line_longer_than_a_part_unchanged_keeps_it_one_line() {
        let f = fixture();
        let (state, _keys) = app_state(&f, None);
        let id = material(&f.notebook, "Long line").await;
        let text = format!(
            "Intro\n{}\n{}\nEnd",
            "ä".repeat(MAX_MATERIAL_PART_BYTES),
            "x".repeat(MAX_MATERIAL_PART_BYTES)
        );
        f.files
            .store_file(
                id.clone(),
                "long.txt".into(),
                1,
                parts_from_text(&text, MaterialFileKind::Text),
            )
            .await
            .unwrap();
        let opened = read_whole_text(&state, &id).await;
        assert!(opened == text, "the editor shows the stored text");
        save_material_text(&state, id.clone(), opened, EditBase::Replace)
            .await
            .expect("saved");
        assert!(read_whole_text(&state, &id).await == text);
        // The undo of a Coach text replacement puts the split back as it was.
        f.files
            .replace_text_keeping(
                id.clone(),
                "change".into(),
                "long.txt".into(),
                parts_from_text("Short", MaterialFileKind::Text),
            )
            .await
            .unwrap();
        assert!(f
            .files
            .swap_kept(id.clone(), "change".into())
            .await
            .unwrap());
        assert!(read_whole_text(&state, &id).await == text);
    }

    #[tokio::test]
    async fn a_store_without_the_line_column_keeps_its_files_and_reads_a_split_line_as_one() {
        let f = fixture();
        // A split one byte before the bound (between two-byte characters), then a full part of two
        // whole lines, which ends at a line end.
        let text = format!(
            "Intro\na{}zzzzzz\n{}\ncc\nEnd",
            "ä".repeat(MAX_MATERIAL_PART_BYTES / 2),
            "b".repeat(MAX_MATERIAL_PART_BYTES - 4)
        );
        let parts = parts_from_text(&text, MaterialFileKind::Text);
        let lengths: Vec<_> = parts.parts.iter().map(|part| part.text.len()).collect();
        let almost_full = MAX_MATERIAL_PART_BYTES - 1;
        assert_eq!(lengths, [5, almost_full, 8, almost_full, 3]);
        f.files
            .store_file("m".into(), "long.txt".into(), 1, parts)
            .await
            .unwrap();
        f.files.shutdown().await;
        // An older Studio leaves the column of a new file unset; its own file has no such column.
        let older = Connection::open(store_path(&f.dir)).unwrap();
        older
            .execute_batch(
                "UPDATE MaterialParts SET LineContinues = NULL; \
                 ALTER TABLE MaterialParts DROP COLUMN LineContinues;",
            )
            .unwrap();
        drop(older);
        let files = MaterialFileStore::for_test(AppDataDir::for_test(f.dir.path()));
        assert!(text_of(&files.parts("m".into()).await.unwrap()) == text);

        // A file an older Studio kept for undo names no line either.
        files
            .replace_text_keeping("m".into(), "change".into(), "long.txt".into(), sample(1))
            .await
            .expect("the column was added");
        files.shutdown().await;
        let older = Connection::open(store_path(&f.dir)).unwrap();
        older
            .execute_batch(
                "UPDATE MaterialUndo SET Snapshot = REPLACE(Snapshot, ',\"line_continues\":null', '');",
            )
            .unwrap();
        let left: i64 = older
            .query_row(
                "SELECT COUNT(*) FROM MaterialUndo WHERE INSTR(Snapshot, 'line_continues') > 0",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(left, 0);
        drop(older);
        let files = MaterialFileStore::for_test(AppDataDir::for_test(f.dir.path()));
        assert!(files.swap_kept("m".into(), "change".into()).await.unwrap());
        assert!(text_of(&files.parts("m".into()).await.unwrap()) == text);
    }

    #[tokio::test]
    async fn save_refuses_a_non_text_file_a_missing_id_empty_text_and_nul() {
        let f = fixture();
        let (state, _keys) = app_state(&f, Some(true));
        let id = material(&f.notebook, "Pdf").await;
        let mut pdf = sample(1);
        pdf.kind = MaterialFileKind::Pdf;
        f.files
            .store_file(id.clone(), "book.pdf".into(), 8, pdf)
            .await
            .unwrap();
        assert_eq!(
            save_material_text(&state, id.clone(), "new".into(), EditBase::Replace).await,
            Err(CoachError::InvalidInput)
        );
        assert_eq!(
            f.files.parts(id.clone()).await.unwrap()[0].text,
            "# Chapter 1\nText 1"
        );
        let missing = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_owned();
        assert_eq!(
            read_material_file(&state, missing.clone(), 1).await,
            Err(CoachError::NotFound)
        );
        assert_eq!(
            save_material_text(&state, missing, "text".into(), EditBase::Replace).await,
            Err(CoachError::NotFound)
        );
        assert_eq!(
            read_material_file(&state, String::new(), 1).await,
            Err(CoachError::InvalidInput)
        );
        assert_eq!(
            save_material_text(&state, String::new(), "text".into(), EditBase::Replace).await,
            Err(CoachError::InvalidInput)
        );
        let text_id = material(&f.notebook, "Text").await;
        f.files
            .store_file(text_id.clone(), "a.md".into(), 1, sample(1))
            .await
            .unwrap();
        assert_eq!(
            save_material_text(&state, text_id.clone(), "  \n".into(), EditBase::Replace).await,
            Err(CoachError::MaterialEmpty)
        );
        assert_eq!(
            save_material_text(&state, text_id.clone(), "ok\0no".into(), EditBase::Replace).await,
            Err(CoachError::InvalidInput)
        );
        let _guard = f.files.begin_attach(&text_id).unwrap();
        assert_eq!(
            save_material_text(&state, text_id, "busy".into(), EditBase::Replace).await,
            Err(CoachError::Busy)
        );
    }

    /// A refused save is no write of the player's: the material stays the Coach's to undo.
    #[tokio::test]
    async fn a_refused_save_keeps_the_coach_mark() {
        use crate::coach::notebook::CoachCreateMaterialInput;
        let f = fixture();
        let (state, _keys) = app_state(&f, Some(true));
        let created = f
            .notebook
            .coach_create_material(CoachCreateMaterialInput {
                turn_id: "t-refused".into(),
                title: "Coach notes".into(),
                kind: None,
                area_id: None,
                note: String::new(),
                source: None,
                series: None,
                status: None,
            })
            .await
            .unwrap();
        let id = created.material.id;
        f.files
            .store_file(id.clone(), "notes.md".into(), 12, sample(1))
            .await
            .unwrap();
        let stale = EditBase::Loaded { updated_at: 1.0 };
        assert_eq!(
            save_material_text(&state, id, "Mine".into(), stale).await,
            Err(CoachError::Conflict)
        );
        f.notebook
            .undo_coach_change(created.change_id)
            .await
            .expect("still the Coach's");
    }

    #[tokio::test]
    async fn saving_text_clears_the_coach_mark_so_undo_cannot_delete_the_file() {
        use crate::coach::notebook::CoachCreateMaterialInput;
        let f = fixture();
        let (state, _keys) = app_state(&f, Some(true));
        let created = f
            .notebook
            .coach_create_material(CoachCreateMaterialInput {
                turn_id: "t-save".into(),
                title: "Coach notes".into(),
                kind: None,
                area_id: None,
                note: String::new(),
                source: None,
                series: None,
                status: None,
            })
            .await
            .unwrap();
        f.files
            .store_file(
                created.material.id.clone(),
                "notes.md".into(),
                12,
                sample(1),
            )
            .await
            .unwrap();
        save_material_text(
            &state,
            created.material.id.clone(),
            "Mine now".into(),
            EditBase::Replace,
        )
        .await
        .expect("saved");
        assert_eq!(
            f.notebook.undo_coach_change(created.change_id).await,
            Err(NotebookError::InvalidInput)
        );
        let kept = read_material_file(&state, created.material.id, 1)
            .await
            .expect("kept");
        assert_eq!(kept.part.expect("part").text, "Mine now");
        let (mut closed, _keys) = app_state(&f, Some(true));
        closed.material_files = Arc::new(MaterialFileStore::new());
        assert_eq!(
            read_material_file(&closed, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into(), 1).await,
            Err(CoachError::Unavailable)
        );
    }

    #[tokio::test]
    async fn a_cancelled_read_of_the_store_or_the_notebook_cancels_the_list_and_the_export() {
        use crate::coach::notebook::list_materials_with_files;
        let query = TrainingMaterialListQuery {
            include_completed: true,
            limit: 50,
            offset: 0,
        };
        // The file store's read cancelled (its shutdown token): the list and the export cancel.
        let f = fixture();
        material(&f.notebook, "Book").await;
        f.files.shutdown().await;
        assert_eq!(
            list_materials_with_files(&f.notebook, &f.files, query.clone())
                .await
                .err(),
            Some(NotebookError::Cancelled)
        );
        assert_eq!(
            summaries_or_unavailable(&f.files, &f.notebook, None).await,
            Err(NotebookError::Cancelled)
        );
        // The sweep's notebook read cancelled: the summaries cancel and the sweep runs again later.
        let f = fixture();
        f.notebook.shutdown().await;
        assert_eq!(
            f.files.file_summaries(&f.notebook, None).await,
            Err(MaterialStoreError::Cancelled)
        );
        assert!(
            !f.files.swept.load(Ordering::SeqCst),
            "the session's sweep is still due"
        );
    }

    #[tokio::test]
    async fn the_list_carries_the_files_or_says_the_store_is_unavailable() {
        use crate::coach::notebook::list_materials_with_files;
        let f = fixture();
        let with_file = material(&f.notebook, "With").await;
        let _without = material(&f.notebook, "Without").await;
        f.files
            .store_file(with_file.clone(), "w.txt".into(), 1, sample(2))
            .await
            .unwrap();
        let query = TrainingMaterialListQuery {
            include_completed: true,
            limit: 50,
            offset: 0,
        };
        let list = list_materials_with_files(&f.notebook, &f.files, query.clone())
            .await
            .unwrap();
        assert_eq!(list.materials.len(), 2);
        assert_eq!(list.files.len(), 1);
        assert_eq!(list.files[0].material_id, with_file);
        assert!(!list.files_unavailable);

        let unreadable = MaterialFileStore::new();
        let list = list_materials_with_files(&f.notebook, &unreadable, query)
            .await
            .unwrap();
        assert_eq!(list.materials.len(), 2);
        assert!(list.files.is_empty());
        assert!(list.files_unavailable);
    }

    #[tokio::test]
    async fn the_export_names_the_file_never_its_text_and_still_succeeds_without_the_store() {
        let f = fixture();
        let id = material(&f.notebook, "Book").await;
        let mut text = sample(1);
        text.parts[0].text = "SECRET PART TEXT".into();
        f.files
            .store_file(id.clone(), "my book.txt".into(), 1, text)
            .await
            .unwrap();
        let files = summaries_or_unavailable(&f.files, &f.notebook, None)
            .await
            .unwrap();
        let md = f.notebook.export_markdown_with_files(files).await.unwrap();
        assert!(md.contains("File: my book.txt (1 parts)"), "{md}");
        assert!(!md.contains("SECRET PART TEXT"));
        let files = summaries_or_unavailable(&MaterialFileStore::new(), &f.notebook, None)
            .await
            .unwrap();
        assert_eq!(files, None);
        let md = f.notebook.export_markdown_with_files(files).await.unwrap();
        assert!(md.contains("### Book") && !md.contains("File:"));
    }

    #[tokio::test]
    async fn deleting_a_material_removes_its_file_and_a_failed_second_step_still_succeeds() {
        use crate::coach::notebook::delete_material_with_file;
        let f = fixture();
        let id = material(&f.notebook, "Book").await;
        f.files
            .store_file(id.clone(), "a".into(), 1, sample(1))
            .await
            .unwrap();
        delete_material_with_file(&f.notebook, &f.files, id.clone())
            .await
            .unwrap();
        assert_eq!(
            f.files
                .summary(id, &CancellationToken::new())
                .await
                .unwrap(),
            None
        );

        let id = material(&f.notebook, "Second").await;
        f.files
            .store_file(id.clone(), "b".into(), 1, sample(1))
            .await
            .unwrap();
        delete_material_with_file(&f.notebook, &MaterialFileStore::new(), id.clone())
            .await
            .expect("the material is gone, so the delete succeeds");
        // The rows stay until the sweep.
        assert!(f
            .files
            .summary(id.clone(), &CancellationToken::new())
            .await
            .unwrap()
            .is_some());
        f.files.swept.store(false, Ordering::SeqCst);
        f.files.file_summaries(&f.notebook, None).await.unwrap();
        assert_eq!(
            f.files
                .summary(id, &CancellationToken::new())
                .await
                .unwrap(),
            None
        );
    }

    /// Step 21, C: the player's file attach and file removal make a Coach-created material the
    /// player's, so its undo is refused afterwards and can never delete the player's file.
    #[tokio::test]
    async fn a_players_file_attach_or_removal_ends_the_undo_of_a_coach_material() {
        use crate::coach::notebook::CoachCreateMaterialInput;
        let f = fixture();
        let (state, _keys) = app_state(&f, Some(true));
        let create = |title: &str, turn: &str| CoachCreateMaterialInput {
            turn_id: turn.into(),
            title: title.into(),
            kind: None,
            area_id: None,
            note: String::new(),
            source: None,
            series: None,
            status: None,
        };
        let attached = f
            .notebook
            .coach_create_material(create("Attached", "t1"))
            .await
            .unwrap();
        let path = file_in(&f.dir, "mine.txt", b"The player's own text.");
        attach(&state, &attached.material.id, Some(path))
            .await
            .expect("attached");
        assert_eq!(
            f.notebook.undo_coach_change(attached.change_id).await,
            Err(NotebookError::InvalidInput)
        );

        let removed = f
            .notebook
            .coach_create_material(create("Removed", "t2"))
            .await
            .unwrap();
        remove_material_file(&state, removed.material.id.clone())
            .await
            .unwrap();
        assert_eq!(
            f.notebook.undo_coach_change(removed.change_id).await,
            Err(NotebookError::InvalidInput)
        );
    }
}
