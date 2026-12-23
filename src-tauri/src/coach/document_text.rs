//! A document's bytes become text, shared by the notes import (step 5a) and the files attached to
//! training materials (step 6, [`super::material_file`]).
//!
//! Picking and reading: one picker in `spawn_blocking` (never holding a gateway permit), the
//! renderer's ticket claimed before the picker opens, a single-use [`PathOperation::DocumentRead`]
//! grant, and the bounded no-follow read with the kind's own file bound ([`pick_and_run`],
//! [`read_picked_file`]). No path is kept; only the file's display name ([`display_name`]).
//!
//! Conversion: a text file in UTF-8 ([`text_from_plain`]) and a Word document's main part
//! ([`docx_content`]) become lines: headings `#` by level, list items `- `, table rows joined by
//! ` | `, and each drawing the marker `[picture N]`. Decoding the pictures a Word document's
//! drawings show is not part of the conversion: only the import asks for it
//! ([`super::document_pictures::read_pictures`]).

use crate::infra::path_authority::Place;
use std::{
    future::Future,
    io::{BufReader, Cursor, Read},
    path::{Path, PathBuf},
};

use quick_xml::events::{BytesRef, BytesStart, Event};
use tokio_util::sync::CancellationToken;

use super::{coach, error::CoachError};
use crate::infra::path_authority::{
    document_reader_for, read_verified_document_bytes, PathClass, PathOperation, PathRef,
    SharedPathAuthority, PICKER_DIALOG_GRANT_TTL,
};

/// A `.txt` or `.md` file: at most 2 MiB.
pub(crate) const MAX_TEXT_FILE_BYTES: usize = 2 * 1024 * 1024;
/// A `.docx` file: at most 256 MiB, read into memory whole (step 11a, R1, D1: a notes document
/// with 168 pictures is 73 MB). Only the bounds on what is unpacked limit the work done with it;
/// the peak memory of picking one at this bound was measured below 1 GiB.
pub(crate) const MAX_DOCX_FILE_BYTES: usize = 256 * 1024 * 1024;
/// Entries in a `.docx` archive.
pub(crate) const MAX_DOCX_ENTRIES: usize = 2_000;
/// Unpacked bytes of `word/document.xml`, counted while reading.
pub(crate) const MAX_DOCX_PART_BYTES: u64 = 16 * 1024 * 1024;
/// Nesting of XML elements in `word/document.xml`.
pub(crate) const MAX_XML_DEPTH: usize = 64;

/// The main part of a Word document, the only one read for the text (the pictures of its drawings
/// are read by [`document_pictures`]).
pub(crate) const DOCX_MAIN_PART: &str = "word/document.xml";
/// The start of the marker a drawing becomes, `[picture N]`.
const PICTURE_MARKER_START: &str = "[picture ";
/// Digits of a marker's number that are read: nine always fit a `u32`.
const MAX_MARKER_DIGITS: usize = 9;

/// The marker drawing `number` becomes in the text.
pub(crate) fn picture_marker(number: usize) -> String {
    format!("{PICTURE_MARKER_START}{number}]")
}

/// The numbers of every well-formed marker `[picture N]` in `text`, `N` from 1.
pub(crate) fn picture_numbers_in(text: &str) -> std::collections::HashSet<u32> {
    let mut numbers = std::collections::HashSet::new();
    for (at, _) in text.match_indices(PICTURE_MARKER_START) {
        let rest = &text[at + PICTURE_MARKER_START.len()..];
        let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
        if digits == 0 || digits > MAX_MARKER_DIGITS || rest.as_bytes().get(digits) != Some(&b']') {
            continue;
        }
        if let Ok(number @ 1..) = rest[..digits].parse::<u32>() {
            numbers.insert(number);
        }
    }
    numbers
}

/// A `.pgn` file: at most 32 MiB.
pub(crate) const MAX_PGN_FILE_BYTES: usize = 32 * 1024 * 1024;

/// The kind of a picked file, by its ending.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum DocumentKind {
    /// `.txt` or `.md`.
    Text,
    /// `.docx`.
    Docx,
    /// `.pgn`.
    Pgn,
    /// `.pdf`, read only in the helper child ([`super::pdf_text`]).
    Pdf,
}

impl DocumentKind {
    /// The kind by the file's ending, compared without regard to ASCII case.
    pub(crate) fn of(path: &Path) -> Result<Self, CoachError> {
        let extension = path
            .extension()
            .and_then(|extension| extension.to_str())
            .ok_or(CoachError::DocumentUnsupported)?;
        if extension.eq_ignore_ascii_case("docx") {
            Ok(Self::Docx)
        } else if extension.eq_ignore_ascii_case("txt") || extension.eq_ignore_ascii_case("md") {
            Ok(Self::Text)
        } else if extension.eq_ignore_ascii_case("pgn") {
            Ok(Self::Pgn)
        } else if extension.eq_ignore_ascii_case("pdf") {
            Ok(Self::Pdf)
        } else {
            Err(CoachError::DocumentUnsupported)
        }
    }

    pub(crate) fn max_file_bytes(self) -> usize {
        match self {
            Self::Text => MAX_TEXT_FILE_BYTES,
            Self::Docx => MAX_DOCX_FILE_BYTES,
            Self::Pgn => MAX_PGN_FILE_BYTES,
            Self::Pdf => super::pdf_text::MAX_PDF_FILE_BYTES,
        }
    }
}

/// A picked file read within its kind's bound: its display name, its kind and its bytes.
pub(crate) struct PickedFile {
    pub(crate) name: String,
    pub(crate) kind: DocumentKind,
    pub(crate) bytes: Vec<u8>,
}

/// The shared pick flow: the Coach must be on; the renderer's ticket (when given) is claimed under
/// `command` before the picker opens, so a picker that stays open longer than a ticket lives cannot
/// expire it and a cancel while it is open skips the work; the picker runs outside the blocking
/// gateway; a dismissed picker is `Cancelled`. `work` gets the picked path and the read's
/// cancellation and runs inside the claimed operation.
///
/// Cancellation outranks every picker outcome. An operation already cancelled opens no picker; a
/// cancellation while the picker is open (shutdown's seal, a renderer cancel, the window closing)
/// ends the wait at once, so the claimed operation is released and shutdown's drain never waits
/// for the player to answer the dialog. The picker's thread is then left behind: no platform
/// dialog can be closed from here, and the dialog ends with the process or when answered, its
/// late answer discarded unread.
pub(crate) async fn pick_and_run<T, F, E, W, Fut>(
    state: &crate::AppState,
    window: &str,
    ticket: Option<String>,
    command: &'static str,
    pick: F,
    work: W,
) -> Result<T, CoachError>
where
    T: Send + 'static,
    F: FnOnce() -> Option<Result<PathBuf, E>> + Send + 'static,
    E: Send + 'static,
    W: FnOnce(SharedPathAuthority, PathBuf, CancellationToken) -> Fut + Send + 'static,
    Fut: Future<Output = Result<T, CoachError>> + Send + 'static,
{
    coach(state)?;
    let lease = match ticket.filter(|value| !value.trim().is_empty()) {
        Some(ticket) => Some(
            state
                .operations
                .claim_read(&ticket, window, command)
                .map_err(|error| match error {
                    crate::error::Error::Cancellation => CoachError::Cancelled,
                    _ => CoachError::InvalidInput,
                })?,
        ),
        None => None,
    };
    let cancellation = lease
        .as_ref()
        .map_or_else(CancellationToken::new, |lease| lease.token());
    let authority = state.pgn_path_authority.clone();
    let flow = async move {
        if cancellation.is_cancelled() {
            return Err(CoachError::Cancelled);
        }
        // The picker runs outside the blocking gateway so an open dialog never holds a permit.
        let picker = tokio::task::spawn_blocking(pick);
        let picked = tokio::select! {
            biased;
            () = cancellation.cancelled() => return Err(CoachError::Cancelled),
            picked = picker => picked,
        };
        if cancellation.is_cancelled() {
            return Err(CoachError::Cancelled);
        }
        let picked = picked.map_err(|error| {
            log::error!("document picker task failed: {error}");
            CoachError::DocumentUnreadable
        })?;
        let path = picked
            .ok_or(CoachError::Cancelled)?
            .map_err(|_| CoachError::DocumentUnreadable)?;
        work(authority, path, cancellation).await
    };
    let Some(lease) = lease else {
        return flow.await;
    };
    crate::infra::operations::run_native_operation(lease, command, async move { Ok(flow.await) })
        .await
        .map_err(|error| match error {
            crate::error::Error::Cancellation => CoachError::Cancelled,
            _ => CoachError::DocumentUnreadable,
        })?
}

/// The native picker for one file with the given endings (list every ending in lower and upper
/// case: GTK filters are case-sensitive); blocking, so run it through [`pick_and_run`].
pub(crate) fn pick_one_file(
    app: &tauri::AppHandle,
    extensions: &[&str],
) -> Option<Result<PathBuf, impl Send + 'static>> {
    use tauri_plugin_dialog::DialogExt as _;
    app.dialog()
        .file()
        .add_filter("Documents", extensions)
        .blocking_pick_file()
        .map(tauri_plugin_dialog::FilePath::into_path)
}

/// Reads the chosen file only through a single-use grant and the bounded no-follow read, after its
/// ending named one of the `accepted` kinds (`DocumentUnsupported` otherwise). Blocking: run it on
/// the blocking gateway.
pub(crate) fn read_picked_file(
    authority: &SharedPathAuthority,
    path: &Path,
    accepted: &[DocumentKind],
    cancellation: &CancellationToken,
) -> Result<PickedFile, CoachError> {
    let kind = DocumentKind::of(path)?;
    if !accepted.contains(&kind) {
        return Err(CoachError::DocumentUnsupported);
    }
    let name = display_name(path);
    let grant = grant_document_path(authority, path, &name).map_err(|error| {
        log::warn!("document grant refused: {}", error.category());
        CoachError::DocumentUnreadable
    })?;
    let max_bytes = kind.max_file_bytes();
    let (file, declared) =
        document_reader_for(authority, &grant, max_bytes).map_err(map_file_error)?;
    let bytes = read_verified_document_bytes(file, declared, max_bytes, cancellation)
        .map_err(map_file_error)?;
    Ok(PickedFile { name, kind, bytes })
}

pub(crate) fn grant_document_path(
    authority: &SharedPathAuthority,
    path: &Path,
    name: &str,
) -> Result<PathRef, crate::error::Error> {
    authority.with_paths(&[Place::Picked(path)], |authority| {
        authority.grant_dialog(
            path,
            name.to_owned(),
            PathClass::SingleDialogGrant,
            PathOperation::DocumentRead,
            PICKER_DIALOG_GRANT_TTL,
            1,
        )
    })?
}

/// The reader never answers `storage`, whose text speaks of the keyring.
pub(crate) fn map_file_error(error: crate::error::Error) -> CoachError {
    match error {
        crate::error::Error::ResourceLimit(_) => CoachError::DocumentTooLarge,
        crate::error::Error::Cancellation => CoachError::Cancelled,
        other => {
            log::warn!("document read failed: {}", other.category());
            CoachError::DocumentUnreadable
        }
    }
}

/// The file's name without its folder, with control characters made spaces.
pub(crate) fn display_name(path: &Path) -> String {
    let name: String = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
        .chars()
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .collect();
    let name = name.trim();
    if name.is_empty() {
        "document".to_owned()
    } else {
        name.to_owned()
    }
}

/// A `.txt` or `.md` file: valid UTF-8, a byte-order mark dropped, line ends made `\n`.
pub(crate) fn text_from_plain(bytes: &[u8]) -> Result<String, CoachError> {
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    let text = std::str::from_utf8(bytes).map_err(|_| CoachError::DocumentUnreadable)?;
    Ok(tidy(&text.replace("\r\n", "\n").replace('\r', "\n")))
}

/// Control characters other than tab and line end become nothing; trailing white space on each
/// line goes; at most one empty line stands between two lines; no empty lines at either end.
pub(crate) fn tidy(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut blank_run = 0usize;
    for line in text.split('\n') {
        let line: String = line
            .chars()
            .filter(|ch| *ch == '\t' || !ch.is_control())
            .collect();
        let line = line.trim_end();
        if line.is_empty() {
            blank_run += 1;
            continue;
        }
        if !out.is_empty() {
            out.push('\n');
            if blank_run > 0 {
                out.push('\n');
            }
        }
        blank_run = 0;
        out.push_str(line);
    }
    out
}

/// Why the counting reader stopped a read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ReadStop {
    TooLarge,
    Cancelled,
}

/// Counts unpacked bytes and refuses to read past its limit ([`MAX_DOCX_PART_BYTES`] for the main
/// part), whatever the archive's header says; also stops once the read is cancelled.
pub(super) struct CountingReader<'a, R> {
    inner: R,
    read: u64,
    limit: u64,
    cancellation: &'a CancellationToken,
    stop: Option<ReadStop>,
}

impl<'a, R> CountingReader<'a, R> {
    pub(super) fn new(inner: R, limit: u64, cancellation: &'a CancellationToken) -> Self {
        Self {
            inner,
            read: 0,
            limit,
            cancellation,
            stop: None,
        }
    }

    /// Whether the reader stopped the read because it was cancelled.
    pub(super) fn cancelled(&self) -> bool {
        self.stop == Some(ReadStop::Cancelled)
    }
}

impl<R: Read> Read for CountingReader<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.cancellation.is_cancelled() {
            self.stop = Some(ReadStop::Cancelled);
            return Err(std::io::Error::other("cancelled"));
        }
        let allowed = (self.limit - self.read).saturating_add(1);
        let want = buf
            .len()
            .min(usize::try_from(allowed).unwrap_or(usize::MAX));
        let got = self.inner.read(&mut buf[..want])?;
        self.read += got as u64;
        if self.read > self.limit {
            self.stop = Some(ReadStop::TooLarge);
            return Err(std::io::Error::other("document part exceeds its bound"));
        }
        Ok(got)
    }
}

/// The text of a `.docx` file with its markers, and the relation each drawing names.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct DocxContent {
    /// The main part's paragraphs as lines (see [`DocxText`]), drawings as `[picture N]`.
    pub text: String,
    /// For drawing `N` (entry `N - 1`), the relation id of the picture it shows, when it names
    /// one: `r:embed` of its first `a:blip`, or `r:id` of a VML `v:imagedata`.
    pub drawings: Vec<Option<String>>,
}

/// A `.docx` file: its main part's text with a marker per drawing. No picture is decoded here.
pub(crate) fn docx_content(
    bytes: &[u8],
    cancellation: &CancellationToken,
) -> Result<DocxContent, CoachError> {
    docx_content_within(bytes, MAX_DOCX_PART_BYTES, cancellation)
}

pub(crate) fn docx_content_within(
    bytes: &[u8],
    part_limit: u64,
    cancellation: &CancellationToken,
) -> Result<DocxContent, CoachError> {
    let mut archive =
        zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| CoachError::DocumentUnreadable)?;
    if archive.len() > MAX_DOCX_ENTRIES {
        return Err(CoachError::DocumentTooLarge);
    }
    let part = match archive.by_name(DOCX_MAIN_PART) {
        Ok(part) => part,
        Err(zip::result::ZipError::FileNotFound) => return Err(CoachError::DocumentUnsupported),
        Err(_) => return Err(CoachError::DocumentUnreadable),
    };
    let counting = CountingReader::new(part, part_limit, cancellation);
    let mut reader = quick_xml::Reader::from_reader(BufReader::new(counting));
    let mut text = DocxText::default();
    let mut buf = Vec::new();
    loop {
        let event = match reader.read_event_into(&mut buf) {
            Ok(event) => event,
            Err(_) => {
                return Err(match reader.get_ref().get_ref().stop {
                    Some(ReadStop::TooLarge) => CoachError::DocumentTooLarge,
                    Some(ReadStop::Cancelled) => CoachError::Cancelled,
                    None => CoachError::DocumentUnreadable,
                })
            }
        };
        match event {
            Event::Start(start) => text.start(&start)?,
            Event::Empty(start) => {
                text.start(&start)?;
                text.end();
            }
            Event::End(_) => text.end(),
            Event::Text(content) => {
                let content = content
                    .decode()
                    .map_err(|_| CoachError::DocumentUnreadable)?;
                text.characters(&content);
            }
            Event::CData(content) => {
                let content = content
                    .decode()
                    .map_err(|_| CoachError::DocumentUnreadable)?;
                text.characters(&content);
            }
            Event::GeneralRef(reference) => text.reference(&reference)?,
            // A document type can declare entities; Word never writes one.
            Event::DocType(_) => return Err(CoachError::DocumentUnreadable),
            Event::Decl(_) | Event::PI(_) | Event::Comment(_) => {}
            Event::Eof => break,
        }
        buf.clear();
    }
    if !text.stack.is_empty() {
        return Err(CoachError::DocumentUnreadable);
    }
    Ok(DocxContent {
        text: tidy(&text.lines.join("\n")),
        drawings: text.drawings,
    })
}

/// The elements of `word/document.xml` the reader acts on, by local name.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Tag {
    Paragraph,
    ParagraphProperties,
    Run,
    Text,
    Table,
    Row,
    Cell,
    Drawing,
    /// `mc:Fallback`: the copy of `mc:Choice` for older readers, never read.
    Fallback,
    Other,
}

impl Tag {
    fn of(local: &[u8]) -> Self {
        match local {
            b"p" => Self::Paragraph,
            b"pPr" => Self::ParagraphProperties,
            b"r" => Self::Run,
            b"t" => Self::Text,
            b"tbl" => Self::Table,
            b"tr" => Self::Row,
            b"tc" => Self::Cell,
            b"drawing" | b"pict" | b"object" => Self::Drawing,
            b"Fallback" => Self::Fallback,
            _ => Self::Other,
        }
    }
}

/// The paragraph being read.
#[derive(Default)]
struct Paragraph {
    text: String,
    heading: Option<usize>,
    list: bool,
}

/// One table row being read: its finished cells and the cell being read.
#[derive(Default)]
struct Row {
    cells: Vec<String>,
    cell: Option<String>,
}

/// Turns the events of `word/document.xml` into lines: a paragraph becomes a line, a heading style
/// a `#` line of its level, a list paragraph a `- ` line, a table row one line with ` | ` between
/// its cells, a drawing the marker `[picture N]`, a tab `\t` and a line break a new line. Nothing
/// inside a drawing or an `mc:Fallback` becomes text; inside a drawing only the relation of its
/// picture is noted.
#[derive(Default)]
struct DocxText {
    lines: Vec<String>,
    stack: Vec<Tag>,
    paragraphs: Vec<Paragraph>,
    rows: Vec<Row>,
    drawings: Vec<Option<String>>,
}

impl DocxText {
    fn parent(&self) -> Option<Tag> {
        self.stack.last().copied()
    }

    /// Inside a drawing or an `mc:Fallback`, whose content never becomes text.
    fn in_skipped(&self) -> bool {
        self.stack
            .iter()
            .any(|tag| matches!(tag, Tag::Drawing | Tag::Fallback))
    }

    /// Inside a drawing, the first picture relation it names is kept for its marker: a
    /// namespaced `embed` of `a:blip`, or a namespaced `id` or `relid` of VML `v:imagedata` (whose
    /// unprefixed `id` is the shape's own name, not a relation).
    fn drawing_relation(&mut self, local: &[u8], start: &BytesStart<'_>) {
        let attribute: &[&[u8]] = match local {
            b"blip" => &[b"embed"],
            b"imagedata" => &[b"id", b"relid"],
            _ => return,
        };
        // A drawing inside `mc:Fallback` has no marker of its own, so it names nothing.
        if !self.stack.contains(&Tag::Drawing) || self.stack.contains(&Tag::Fallback) {
            return;
        }
        let Some(slot) = self.drawings.last_mut() else {
            return;
        };
        if slot.is_some() {
            return;
        }
        *slot = start
            .attributes()
            .flatten()
            .find(|candidate| {
                candidate.key.prefix().is_some()
                    && attribute.contains(&candidate.key.local_name().as_ref())
            })
            .and_then(|found| {
                std::str::from_utf8(&found.value)
                    .ok()
                    .map(str::trim)
                    .filter(|id| !id.is_empty())
                    .map(str::to_owned)
            });
    }

    fn start(&mut self, start: &BytesStart<'_>) -> Result<(), CoachError> {
        if self.stack.len() >= MAX_XML_DEPTH {
            return Err(CoachError::DocumentUnreadable);
        }
        let local = start.local_name();
        let tag = Tag::of(local.as_ref());
        let skipped = self.in_skipped();
        let parent = self.parent();
        self.stack.push(tag);
        if skipped {
            self.drawing_relation(local.as_ref(), start);
            return Ok(());
        }
        match tag {
            Tag::Paragraph => self.paragraphs.push(Paragraph::default()),
            Tag::Row => self.rows.push(Row::default()),
            Tag::Cell => {
                if let Some(row) = self.rows.last_mut() {
                    row.cell = Some(String::new());
                }
            }
            Tag::Drawing => {
                self.drawings.push(None);
                self.push_text(&picture_marker(self.drawings.len()));
            }
            Tag::Other if parent == Some(Tag::Run) => match local.as_ref() {
                b"tab" => self.push_text("\t"),
                b"br" | b"cr" => self.push_text("\n"),
                _ => {}
            },
            Tag::Other if parent == Some(Tag::ParagraphProperties) => {
                self.paragraph_property(local.as_ref(), start)
            }
            _ => {}
        }
        Ok(())
    }

    fn paragraph_property(&mut self, local: &[u8], start: &BytesStart<'_>) {
        let value = value_attribute(start);
        let Some(paragraph) = self.paragraphs.last_mut() else {
            return;
        };
        match local {
            b"pStyle" => {
                if let Some(style) = value {
                    let style = style.to_lowercase();
                    if let Some(level) = heading_level(&style) {
                        paragraph.heading = Some(level);
                    } else if style == "listparagraph" || style == "listenabsatz" {
                        paragraph.list = true;
                    }
                }
            }
            b"outlineLvl" => {
                if let Some(level) = value.and_then(|value| value.parse::<usize>().ok()) {
                    // Word writes 9 for body text.
                    if level < 9 {
                        paragraph.heading = Some(level + 1);
                    }
                }
            }
            b"numPr" => paragraph.list = true,
            _ => {}
        }
    }

    fn end(&mut self) {
        let Some(tag) = self.stack.pop() else {
            return;
        };
        if self.in_skipped() {
            return;
        }
        match tag {
            Tag::Paragraph => {
                if let Some(paragraph) = self.paragraphs.pop() {
                    let line = paragraph_line(paragraph);
                    self.push_line(line);
                }
            }
            Tag::Cell => {
                if let Some(row) = self.rows.last_mut() {
                    if let Some(cell) = row.cell.take() {
                        row.cells
                            .push(cell.split_whitespace().collect::<Vec<_>>().join(" "));
                    }
                }
            }
            Tag::Row => {
                if let Some(row) = self.rows.pop() {
                    let line = row.cells.join(" | ");
                    self.push_line(line);
                }
            }
            _ => {}
        }
    }

    fn characters(&mut self, content: &str) {
        if self.parent() == Some(Tag::Text) && !self.in_skipped() {
            self.push_text(content);
        }
    }

    /// Only the five entities of XML and character references are resolved.
    fn reference(&mut self, reference: &BytesRef<'_>) -> Result<(), CoachError> {
        let resolved = match reference
            .resolve_char_ref()
            .map_err(|_| CoachError::DocumentUnreadable)?
        {
            Some(ch) => ch,
            None => {
                let name = reference
                    .decode()
                    .map_err(|_| CoachError::DocumentUnreadable)?;
                match name.as_ref() {
                    "lt" => '<',
                    "gt" => '>',
                    "amp" => '&',
                    "apos" => '\'',
                    "quot" => '"',
                    _ => return Err(CoachError::DocumentUnreadable),
                }
            }
        };
        let mut encoded = [0u8; 4];
        self.characters(resolved.encode_utf8(&mut encoded));
        Ok(())
    }

    /// Text goes into the paragraph being read; outside one it starts its own line.
    fn push_text(&mut self, text: &str) {
        match self.paragraphs.last_mut() {
            Some(paragraph) => paragraph.text.push_str(text),
            None => self.push_line(text.to_owned()),
        }
    }

    /// A finished line goes into the table cell being read, or becomes a line of the text.
    fn push_line(&mut self, line: String) {
        if let Some(cell) = self.rows.last_mut().and_then(|row| row.cell.as_mut()) {
            if !cell.is_empty() {
                cell.push(' ');
            }
            cell.push_str(&line);
        } else {
            self.lines.push(line);
        }
    }
}

fn paragraph_line(paragraph: Paragraph) -> String {
    let text = paragraph.text.trim_end().to_owned();
    if text.trim().is_empty() {
        return String::new();
    }
    match (paragraph.heading, paragraph.list) {
        (Some(level), _) => format!("{} {}", "#".repeat(level.min(6)), text.trim_start()),
        (None, true) => format!("- {}", text.trim_start()),
        (None, false) => text,
    }
}

/// The level of a heading style by its identifier: Word's English and German built-in styles
/// (`Heading1`, `berschrift1` for "Überschrift 1") and the title style (level 1).
fn heading_level(style: &str) -> Option<usize> {
    if style == "title" || style == "titel" {
        return Some(1);
    }
    let digits = ["heading", "berschrift", "überschrift"]
        .iter()
        .find_map(|prefix| style.strip_prefix(prefix))?;
    match digits.parse::<usize>() {
        Ok(level @ 1..=9) => Some(level),
        _ => None,
    }
}

fn value_attribute(start: &BytesStart<'_>) -> Option<String> {
    start
        .attributes()
        .flatten()
        .find(|attribute| attribute.key.local_name().as_ref() == b"val")
        .and_then(|attribute| {
            std::str::from_utf8(&attribute.value)
                .ok()
                .map(str::to_owned)
        })
}
