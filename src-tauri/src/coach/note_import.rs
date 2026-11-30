//! Importing notes into the notebook (Coach step 5a).
//!
//! I1/I2, the source: one command opens a picker for a Word document, a text file or a Markdown
//! file, reads the chosen file once through a single-use [`PathOperation::DocumentRead`] grant and
//! answers its plain text. No right to the file remains afterwards, and nothing of the file is kept.
//!
//! The reader's bounds are this module's own: a text file of at most [`MAX_TEXT_FILE_BYTES`] in
//! UTF-8; a Word document of at most [`MAX_DOCX_FILE_BYTES`] whose archive holds at most
//! [`MAX_DOCX_ENTRIES`] entries, of which only `word/document.xml` is read, through a counting
//! reader that stops at [`MAX_DOCX_PART_BYTES`] unpacked whatever the archive's header says, parsed
//! as a stream with no entity resolved beyond the five of XML and a depth bound of
//! [`MAX_XML_DEPTH`]. No other part (pictures, properties, author names, styles) is read. The text
//! is at most [`MAX_IMPORT_TEXT_BYTES`]; a longer one is cut and the answer says so.

use std::{
    io::{BufReader, Cursor, Read},
    path::{Path, PathBuf},
};

use quick_xml::events::{BytesRef, BytesStart, Event};
use serde::Serialize;
use specta::Type;
use tauri_plugin_dialog::DialogExt;
use tokio_util::sync::CancellationToken;

use super::{coach, error::CoachError};
use crate::infra::{
    blocking::BLOCKING_GATEWAY,
    path_authority::{
        document_reader_for, read_verified_document_bytes, PathClass, PathOperation, PathRef,
        SharedPathAuthority, PICKER_DIALOG_GRANT_TTL,
    },
};

/// A `.txt` or `.md` file: at most 2 MiB.
pub(crate) const MAX_TEXT_FILE_BYTES: usize = 2 * 1024 * 1024;
/// A `.docx` file: at most 32 MiB.
pub(crate) const MAX_DOCX_FILE_BYTES: usize = 32 * 1024 * 1024;
/// Entries in a `.docx` archive.
pub(crate) const MAX_DOCX_ENTRIES: usize = 2_000;
/// Unpacked bytes of `word/document.xml`, counted while reading.
pub(crate) const MAX_DOCX_PART_BYTES: u64 = 16 * 1024 * 1024;
/// Nesting of XML elements in `word/document.xml`.
pub(crate) const MAX_XML_DEPTH: usize = 64;
/// The text an import works on (UTF-8 bytes); a longer text is cut.
pub(crate) const MAX_IMPORT_TEXT_BYTES: usize = 512 * 1024;

/// The reservation label of the pick-and-read command.
const PICK_COMMAND: &str = "coach_pick_document";
/// The main part of a Word document, the only one read.
const DOCX_MAIN_PART: &str = "word/document.xml";
/// The marker a drawing becomes.
const PICTURE_MARKER: &str = "[picture]";
/// GTK file filters are case-sensitive, so every ending is listed in lower and upper case.
const DOCUMENT_PICKER_EXTENSIONS: [&str; 6] = ["docx", "DOCX", "txt", "TXT", "md", "MD"];

/// The text of a picked document. Nothing else of the file is answered.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ImportedDocument {
    /// Plain text, lines separated by `\n`, at most [`MAX_IMPORT_TEXT_BYTES`].
    pub text: String,
    /// The file's name without its folder.
    pub name: String,
    /// Whether the text was cut at [`MAX_IMPORT_TEXT_BYTES`].
    pub cut: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DocumentKind {
    Text,
    Docx,
}

impl DocumentKind {
    /// The kind by the file's ending, compared without regard to ASCII case.
    fn of(path: &Path) -> Result<Self, CoachError> {
        let extension = path
            .extension()
            .and_then(|extension| extension.to_str())
            .ok_or(CoachError::DocumentUnsupported)?;
        if extension.eq_ignore_ascii_case("docx") {
            Ok(Self::Docx)
        } else if extension.eq_ignore_ascii_case("txt") || extension.eq_ignore_ascii_case("md") {
            Ok(Self::Text)
        } else {
            Err(CoachError::DocumentUnsupported)
        }
    }

    fn max_file_bytes(self) -> usize {
        match self {
            Self::Text => MAX_TEXT_FILE_BYTES,
            Self::Docx => MAX_DOCX_FILE_BYTES,
        }
    }
}

/// Opens the picker for one document and reads the chosen file (see the module comment). A
/// dismissed picker is `Cancelled`; `ticket` makes the read cancellable from the renderer.
pub(crate) async fn pick_document(
    app: tauri::AppHandle,
    ticket: Option<String>,
    state: &crate::AppState,
    window: &str,
) -> Result<ImportedDocument, CoachError> {
    pick_document_with(state, window, ticket, move || {
        app.dialog()
            .file()
            .add_filter("Documents", &DOCUMENT_PICKER_EXTENSIONS)
            .blocking_pick_file()
            .map(tauri_plugin_dialog::FilePath::into_path)
    })
    .await
}

async fn pick_document_with<F, E>(
    state: &crate::AppState,
    window: &str,
    ticket: Option<String>,
    pick: F,
) -> Result<ImportedDocument, CoachError>
where
    F: FnOnce() -> Option<Result<PathBuf, E>> + Send + 'static,
    E: Send + 'static,
{
    coach(state)?;
    // The reservation is claimed before the picker opens, so a picker that stays open longer
    // than a ticket lives cannot expire it, and a cancel while it is open skips the read.
    let lease = match ticket.filter(|value| !value.trim().is_empty()) {
        Some(ticket) => Some(
            state
                .operations
                .claim_read(&ticket, window, PICK_COMMAND)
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
    let Some(lease) = lease else {
        return pick_and_read(authority, pick, cancellation).await;
    };
    let workflow = async move { Ok(pick_and_read(authority, pick, cancellation).await) };
    crate::infra::operations::run_native_operation(lease, PICK_COMMAND, workflow)
        .await
        .map_err(|error| match error {
            crate::error::Error::Cancellation => CoachError::Cancelled,
            _ => CoachError::DocumentUnreadable,
        })?
}

async fn pick_and_read<F, E>(
    authority: SharedPathAuthority,
    pick: F,
    cancellation: CancellationToken,
) -> Result<ImportedDocument, CoachError>
where
    F: FnOnce() -> Option<Result<PathBuf, E>> + Send + 'static,
    E: Send + 'static,
{
    // The picker runs outside the blocking gateway so an open dialog never holds a permit.
    let picked = tokio::task::spawn_blocking(pick).await.map_err(|error| {
        log::error!("document picker task failed: {error}");
        CoachError::DocumentUnreadable
    })?;
    let path = picked
        .ok_or(CoachError::Cancelled)?
        .map_err(|_| CoachError::DocumentUnreadable)?;
    if cancellation.is_cancelled() {
        return Err(CoachError::Cancelled);
    }
    BLOCKING_GATEWAY
        .spawn(move || Ok(read_picked_document(&authority, &path, &cancellation)))
        .await
        .map_err(|_| CoachError::DocumentUnreadable)?
}

/// Reads the chosen file only through a single-use grant and the bounded no-follow read.
fn read_picked_document(
    authority: &SharedPathAuthority,
    path: &Path,
    cancellation: &CancellationToken,
) -> Result<ImportedDocument, CoachError> {
    let kind = DocumentKind::of(path)?;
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
    let text = match kind {
        DocumentKind::Text => text_from_plain(&bytes)?,
        DocumentKind::Docx => text_from_docx(&bytes, cancellation)?,
    };
    let (text, cut) = cut_text(&text, MAX_IMPORT_TEXT_BYTES);
    Ok(ImportedDocument { text, name, cut })
}

fn grant_document_path(
    authority: &SharedPathAuthority,
    path: &Path,
    name: &str,
) -> Result<PathRef, crate::error::Error> {
    authority.with_mut(|authority| {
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
fn map_file_error(error: crate::error::Error) -> CoachError {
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
fn display_name(path: &Path) -> String {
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
fn text_from_plain(bytes: &[u8]) -> Result<String, CoachError> {
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    let text = std::str::from_utf8(bytes).map_err(|_| CoachError::DocumentUnreadable)?;
    Ok(tidy(&text.replace("\r\n", "\n").replace('\r', "\n")))
}

/// Control characters other than tab and line end become nothing; trailing white space on each
/// line goes; at most one empty line stands between two lines; no empty lines at either end.
fn tidy(text: &str) -> String {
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

/// Cuts `text` to at most `max_bytes`: at the last paragraph end within the bound, else at the end
/// of a sentence, else at a space, else between two characters. The result is never longer, and
/// never empty when `text` has a character that is not white space at its start.
pub(crate) fn cut_text(text: &str, max_bytes: usize) -> (String, bool) {
    if text.len() <= max_bytes {
        return (text.to_owned(), false);
    }
    let mut end = max_bytes;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let window = &text[..end];
    let cut = last_paragraph_end(window)
        .or_else(|| last_sentence_end(window))
        .or_else(|| last_space(window))
        .unwrap_or(end);
    let kept = text[..cut].trim_end();
    let kept = if kept.is_empty() { window } else { kept };
    (kept.to_owned(), true)
}

fn last_paragraph_end(window: &str) -> Option<usize> {
    window
        .rfind('\n')
        .filter(|&at| !window[..at].trim().is_empty())
}

fn last_sentence_end(window: &str) -> Option<usize> {
    let mut best = None;
    let mut chars = window.char_indices().peekable();
    while let Some((at, ch)) = chars.next() {
        if matches!(ch, '.' | '!' | '?' | '…') {
            if let Some(&(_, next)) = chars.peek() {
                if next.is_whitespace() {
                    best = Some(at + ch.len_utf8());
                }
            }
        }
    }
    best.filter(|&at| !window[..at].trim().is_empty())
}

fn last_space(window: &str) -> Option<usize> {
    window
        .char_indices()
        .filter(|(_, ch)| ch.is_whitespace())
        .map(|(at, _)| at)
        .next_back()
        .filter(|&at| !window[..at].trim().is_empty())
}

/// Why the counting reader stopped a read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ReadStop {
    TooLarge,
    Cancelled,
}

/// Counts unpacked bytes and refuses to read past [`MAX_DOCX_PART_BYTES`], whatever the archive's
/// header says; also stops once the read is cancelled.
struct CountingReader<'a, R> {
    inner: R,
    read: u64,
    limit: u64,
    cancellation: &'a CancellationToken,
    stop: Option<ReadStop>,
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

/// A `.docx` file: its main part's paragraphs as lines (see [`DocxText`]).
fn text_from_docx(bytes: &[u8], cancellation: &CancellationToken) -> Result<String, CoachError> {
    text_from_docx_within(bytes, MAX_DOCX_PART_BYTES, cancellation)
}

fn text_from_docx_within(
    bytes: &[u8],
    part_limit: u64,
    cancellation: &CancellationToken,
) -> Result<String, CoachError> {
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
    let counting = CountingReader {
        inner: part,
        read: 0,
        limit: part_limit,
        cancellation,
        stop: None,
    };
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
    Ok(tidy(&text.lines.join("\n")))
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
/// its cells, a drawing the marker `[picture]`, a tab `\t` and a line break a new line.
#[derive(Default)]
struct DocxText {
    lines: Vec<String>,
    stack: Vec<Tag>,
    paragraphs: Vec<Paragraph>,
    rows: Vec<Row>,
}

impl DocxText {
    fn parent(&self) -> Option<Tag> {
        self.stack.last().copied()
    }

    fn in_drawing(&self) -> bool {
        self.stack.contains(&Tag::Drawing)
    }

    fn start(&mut self, start: &BytesStart<'_>) -> Result<(), CoachError> {
        if self.stack.len() >= MAX_XML_DEPTH {
            return Err(CoachError::DocumentUnreadable);
        }
        let local = start.local_name();
        let tag = Tag::of(local.as_ref());
        let in_drawing = self.in_drawing();
        let parent = self.parent();
        self.stack.push(tag);
        if in_drawing {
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
            Tag::Drawing => self.push_text(PICTURE_MARKER),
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
        if self.in_drawing() {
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
        if self.parent() == Some(Tag::Text) && !self.in_drawing() {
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

#[cfg(test)]
mod tests {
    use std::io::Write as _;

    use super::*;
    use crate::infra::path_authority::PathAuthority;

    fn make_test_authority() -> (tempfile::TempDir, SharedPathAuthority) {
        let dir = tempfile::tempdir().expect("tempdir");
        let registry = dir.path().join("registry.json");
        let authority = SharedPathAuthority::installed(
            PathAuthority::open(registry, vec![]).expect("open path authority"),
        );
        (dir, authority)
    }

    fn import_state(
        authority: SharedPathAuthority,
        enabled: Option<bool>,
    ) -> (crate::AppState, Option<tempfile::TempDir>) {
        use crate::{
            coach::Coach,
            credentials::{CoachCredentials, MemoryCredentialStore},
        };
        use std::sync::Arc;
        let state = crate::AppState {
            pgn_path_authority: authority,
            ..Default::default()
        };
        let directory = enabled.map(|flag| {
            let (credentials, directory) =
                CoachCredentials::for_test(Arc::new(MemoryCredentialStore::default()));
            assert!(state
                .coach
                .set(Coach::new(flag, Arc::new(credentials)).expect("coach"))
                .is_ok());
            directory
        });
        (state, directory)
    }

    async fn pick_path(
        state: &crate::AppState,
        path: &Path,
    ) -> Result<ImportedDocument, CoachError> {
        let path = path.to_path_buf();
        // A hang guard for a pick that never returns (a FIFO), not a speed check.
        tokio::time::timeout(
            std::time::Duration::from_secs(60),
            pick_document_with(
                state,
                "main",
                None,
                move || -> Option<Result<PathBuf, ()>> { Some(Ok(path)) },
            ),
        )
        .await
        .expect("a picked document never blocks")
    }

    /// A `.docx` archive with the given main part, plus extra parts.
    fn docx_with(document: &str, extra: &[(&str, &str)]) -> Vec<u8> {
        let mut out = Cursor::new(Vec::new());
        {
            let mut zip = zip::ZipWriter::new(&mut out);
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated);
            zip.start_file("[Content_Types].xml", options).unwrap();
            zip.write_all(b"<Types/>").unwrap();
            zip.start_file(DOCX_MAIN_PART, options).unwrap();
            zip.write_all(document.as_bytes()).unwrap();
            for (name, content) in extra {
                zip.start_file(*name, options).unwrap();
                zip.write_all(content.as_bytes()).unwrap();
            }
            zip.finish().unwrap();
        }
        out.into_inner()
    }

    fn body(content: &str) -> String {
        format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
             <w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">\
             <w:body>{content}</w:body></w:document>"
        )
    }

    fn para(text: &str) -> String {
        format!("<w:p><w:r><w:t xml:space=\"preserve\">{text}</w:t></w:r></w:p>")
    }

    fn styled(style: &str, text: &str) -> String {
        format!(
            "<w:p><w:pPr><w:pStyle w:val=\"{style}\"/></w:pPr><w:r><w:t>{text}</w:t></w:r></w:p>"
        )
    }

    fn docx_text(document: &str) -> Result<String, CoachError> {
        text_from_docx(&docx_with(document, &[]), &CancellationToken::new())
    }

    #[test]
    fn a_word_document_becomes_lines_with_headings_lists_tables_and_pictures() {
        let document = body(&[
            styled("Heading1", "Openings"),
            para("Play the &lt;main&gt; lines &amp; learn them."),
            styled("Heading2", "Sicilian"),
            styled("berschrift3", "Najdorf"),
            "<w:p><w:pPr><w:numPr><w:ilvl w:val=\"0\"/><w:numId w:val=\"1\"/></w:numPr>\
             <w:tabs><w:tab w:val=\"left\" w:pos=\"720\"/></w:tabs></w:pPr>\
             <w:r><w:t>Know 6.Bg5</w:t></w:r></w:p>"
                .to_owned(),
            styled("ListParagraph", "Know 6.Be3"),
            "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Line</w:t></w:r></w:p></w:tc>\
             <w:tc><w:p><w:r><w:t>Score</w:t></w:r></w:p></w:tc></w:tr>\
             <w:tr><w:tc><w:p><w:r><w:t>6.Bg5</w:t></w:r></w:p></w:tc>\
             <w:tc><w:p><w:r><w:t>+=</w:t></w:r></w:p><w:p><w:r><w:t>tested</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"
                .to_owned(),
            "<w:p><w:r><w:drawing><wp:inline xmlns:wp=\"x\"><wp:docPr name=\"Picture 1\" descr=\"secret\"/>\
             <w:t>not text</w:t></wp:inline></w:drawing></w:r>\
             <w:r><w:t>Board one</w:t></w:r></w:p>"
                .to_owned(),
            "<w:p><w:r><w:pict><w:t>hidden</w:t></w:pict></w:r></w:p>".to_owned(),
            "<w:p><w:r><w:t>Move</w:t><w:tab/><w:t>idea</w:t><w:br/><w:t>next line</w:t></w:r></w:p>"
                .to_owned(),
            "<w:p><w:r><w:delText>deleted</w:delText><w:instrText>FIELD</w:instrText></w:r></w:p>"
                .to_owned(),
            para("&#x2654; and &#65;"),
        ]
        .concat());
        assert_eq!(
            docx_text(&document).unwrap(),
            "# Openings\n\
             Play the <main> lines & learn them.\n\
             ## Sicilian\n\
             ### Najdorf\n\
             - Know 6.Bg5\n\
             - Know 6.Be3\n\
             Line | Score\n\
             6.Bg5 | += tested\n\
             [picture]Board one\n\
             [picture]\n\
             Move\tidea\n\
             next line\n\
             \n\
             ♔ and A"
        );
    }

    #[test]
    fn no_metadata_of_the_word_document_reaches_the_text() {
        let core = "<cp:coreProperties><dc:creator>Felix Author</dc:creator>\
                    <dc:title>Secret title</dc:title></cp:coreProperties>";
        let bytes = docx_with(
            &body(&para("Only this")),
            &[
                ("docProps/core.xml", core),
                ("word/comments.xml", "<w:comments>A comment</w:comments>"),
            ],
        );
        let text = text_from_docx(&bytes, &CancellationToken::new()).unwrap();
        assert_eq!(text, "Only this");
    }

    #[test]
    fn a_word_document_is_refused_with_its_code() {
        let token = CancellationToken::new();
        // Not an archive at all, and a damaged one.
        assert_eq!(
            text_from_docx(b"plain text, no zip", &token),
            Err(CoachError::DocumentUnreadable)
        );
        let valid = docx_with(&body(&para("x")), &[]);
        assert_eq!(
            text_from_docx(&valid[..valid.len() / 2], &token),
            Err(CoachError::DocumentUnreadable)
        );
        // An archive without the main part.
        let mut out = Cursor::new(Vec::new());
        {
            let mut zip = zip::ZipWriter::new(&mut out);
            zip.start_file("word/other.xml", zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(b"<x/>").unwrap();
            zip.finish().unwrap();
        }
        assert_eq!(
            text_from_docx(&out.into_inner(), &token),
            Err(CoachError::DocumentUnsupported)
        );
        // Damaged XML, nesting beyond the bound, an entity reference, a document type.
        assert_eq!(
            docx_text("<w:document><w:body><w:p></w:body></w:document>"),
            Err(CoachError::DocumentUnreadable)
        );
        let nested = format!(
            "{}{}",
            "<a>".repeat(MAX_XML_DEPTH + 1),
            "</a>".repeat(MAX_XML_DEPTH + 1)
        );
        assert_eq!(docx_text(&nested), Err(CoachError::DocumentUnreadable));
        let within = format!(
            "{}{}",
            "<a>".repeat(MAX_XML_DEPTH),
            "</a>".repeat(MAX_XML_DEPTH)
        );
        assert_eq!(docx_text(&within), Ok(String::new()));
        assert_eq!(
            docx_text(&body(&para("&lol;"))),
            Err(CoachError::DocumentUnreadable)
        );
        assert_eq!(
            docx_text(
                "<?xml version=\"1.0\"?><!DOCTYPE d [<!ENTITY e \"boom\">]><d><w:p><w:r><w:t>&e;</w:t></w:r></w:p></d>"
            ),
            Err(CoachError::DocumentUnreadable)
        );
        // A cancelled read.
        let cancelled = CancellationToken::new();
        cancelled.cancel();
        assert_eq!(
            text_from_docx(&valid, &cancelled),
            Err(CoachError::Cancelled)
        );
    }

    #[test]
    fn an_archive_with_too_many_entries_is_too_large() {
        let mut out = Cursor::new(Vec::new());
        {
            let mut zip = zip::ZipWriter::new(&mut out);
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Stored);
            zip.start_file(DOCX_MAIN_PART, options).unwrap();
            zip.write_all(body(&para("x")).as_bytes()).unwrap();
            for index in 0..MAX_DOCX_ENTRIES {
                zip.start_file(format!("word/media/{index}.txt"), options)
                    .unwrap();
            }
            zip.finish().unwrap();
        }
        assert_eq!(
            text_from_docx(&out.into_inner(), &CancellationToken::new()),
            Err(CoachError::DocumentTooLarge)
        );
    }

    /// Rewrites the uncompressed size of every entry named `name`, in its local header and in the
    /// central directory, to `claimed`.
    fn lie_about_size(archive: &mut [u8], name: &str, claimed: u32) {
        let name = name.as_bytes();
        let mut patched = 0;
        let mut at = 0;
        while at + 4 <= archive.len() {
            let signature = &archive[at..at + 4];
            let (size_at, name_len_at, name_at) = if signature == b"PK\x03\x04" {
                (at + 22, at + 26, at + 30)
            } else if signature == b"PK\x01\x02" {
                (at + 24, at + 28, at + 46)
            } else {
                at += 1;
                continue;
            };
            let name_len =
                u16::from_le_bytes([archive[name_len_at], archive[name_len_at + 1]]) as usize;
            if archive.get(name_at..name_at + name_len) == Some(name) {
                archive[size_at..size_at + 4].copy_from_slice(&claimed.to_le_bytes());
                patched += 1;
            }
            at += 4;
        }
        assert_eq!(patched, 2, "a local header and a central directory entry");
    }

    #[test]
    fn the_unpacked_main_part_stops_at_its_bound_whatever_the_header_claims() {
        let filler = "a".repeat(64 * 1024);
        let document = body(&para(&filler).repeat(8));
        let mut bytes = docx_with(&document, &[]);
        lie_about_size(&mut bytes, DOCX_MAIN_PART, 100);
        let token = CancellationToken::new();
        // A bound under the real size stops the read; the header's 100 bytes are not believed.
        assert_eq!(
            text_from_docx_within(&bytes, 256 * 1024, &token),
            Err(CoachError::DocumentTooLarge)
        );
        // At the real bound, 16 MiB, the same part reads.
        let text = text_from_docx(&bytes, &token).unwrap();
        assert_eq!(text.lines().count(), 8);
    }

    #[test]
    fn a_text_file_drops_its_byte_order_mark_and_makes_line_ends_newlines() {
        assert_eq!(
            text_from_plain(b"\xEF\xBB\xBF# Notes\r\nfirst\r\n\r\n\r\n\r\nsecond\rthird\x07  \n")
                .unwrap(),
            "# Notes\nfirst\n\nsecond\nthird"
        );
        assert_eq!(
            text_from_plain(b"bad \xFF utf-8"),
            Err(CoachError::DocumentUnreadable)
        );
    }

    #[test]
    fn a_long_text_is_cut_at_a_paragraph_a_sentence_a_space_or_between_characters() {
        // At the last paragraph end within the bound.
        let (cut, was_cut) = cut_text("first line\nsecond line\nthird", 25);
        assert_eq!((cut.as_str(), was_cut), ("first line\nsecond line", true));
        // One paragraph longer than the bound: at the end of a sentence.
        let (cut, _) = cut_text("One idea. Another idea follows here", 20);
        assert_eq!(cut, "One idea.");
        // No sentence end: at a space.
        let (cut, _) = cut_text("alpha beta gamma delta", 13);
        assert_eq!(cut, "alpha beta");
        // No space either: between two characters, never inside one.
        let (cut, _) = cut_text("ääääääää", 5);
        assert_eq!(cut, "ää");
        // Never empty and never longer than the bound (any bound that holds one character).
        let text = "Ü\nword word. more text here and there";
        for bound in 4..text.len() {
            let (cut, was_cut) = cut_text(text, bound);
            assert!(was_cut);
            assert!(!cut.is_empty(), "{bound}");
            assert!(cut.len() <= bound, "{bound}: {cut:?}");
        }
        assert_eq!(cut_text("short", 512), ("short".to_owned(), false));
        let long = format!(
            "{}\n{}",
            "x".repeat(MAX_IMPORT_TEXT_BYTES - 10),
            "y".repeat(100)
        );
        let (cut, was_cut) = cut_text(&long, MAX_IMPORT_TEXT_BYTES);
        assert!(was_cut);
        assert_eq!(cut.len(), MAX_IMPORT_TEXT_BYTES - 10);
    }

    #[tokio::test]
    async fn a_chosen_document_is_read_through_its_grant_with_its_name() {
        let (dir, authority) = make_test_authority();
        let (state, _credentials) = import_state(authority, Some(true));

        let notes = dir.path().join("Training NOTES.TXT");
        std::fs::write(&notes, "\u{FEFF}Line one\r\nLine two\r\n").unwrap();
        assert_eq!(
            pick_path(&state, &notes).await,
            Ok(ImportedDocument {
                text: "Line one\nLine two".into(),
                name: "Training NOTES.TXT".into(),
                cut: false,
            })
        );

        let markdown = dir.path().join("plan.Md");
        std::fs::write(&markdown, "# Plan\n- one").unwrap();
        assert_eq!(
            pick_path(&state, &markdown).await.unwrap().text,
            "# Plan\n- one"
        );

        let word = dir.path().join("Schach-Training.DOCX");
        std::fs::write(&word, docx_with(&body(&styled("Heading1", "Ideas")), &[])).unwrap();
        let document = pick_path(&state, &word).await.unwrap();
        assert_eq!(document.text, "# Ideas");
        assert_eq!(document.name, "Schach-Training.DOCX");

        let long = dir.path().join("long.txt");
        std::fs::write(&long, format!("{}\nend", "z".repeat(MAX_IMPORT_TEXT_BYTES))).unwrap();
        let document = pick_path(&state, &long).await.unwrap();
        assert!(document.cut);
        assert!(document.text.len() <= MAX_IMPORT_TEXT_BYTES);
        assert!(!document.text.is_empty());
    }

    #[tokio::test]
    async fn a_chosen_document_is_refused_with_its_code() {
        let (dir, authority) = make_test_authority();
        let (state, _credentials) = import_state(authority, Some(true));

        let pdf = dir.path().join("notes.pdf");
        std::fs::write(&pdf, b"%PDF-1.7").unwrap();
        assert_eq!(
            pick_path(&state, &pdf).await,
            Err(CoachError::DocumentUnsupported)
        );
        let bare = dir.path().join("notes");
        std::fs::write(&bare, b"x").unwrap();
        assert_eq!(
            pick_path(&state, &bare).await,
            Err(CoachError::DocumentUnsupported)
        );

        let big = dir.path().join("big.txt");
        std::fs::write(&big, vec![b'a'; MAX_TEXT_FILE_BYTES + 1]).unwrap();
        assert_eq!(
            pick_path(&state, &big).await,
            Err(CoachError::DocumentTooLarge)
        );
        let big_word = dir.path().join("big.docx");
        std::fs::write(&big_word, vec![0u8; MAX_DOCX_FILE_BYTES + 1]).unwrap();
        assert_eq!(
            pick_path(&state, &big_word).await,
            Err(CoachError::DocumentTooLarge)
        );

        let invalid = dir.path().join("invalid.md");
        std::fs::write(&invalid, b"\xC3\x28").unwrap();
        assert_eq!(
            pick_path(&state, &invalid).await,
            Err(CoachError::DocumentUnreadable)
        );
        let not_zip = dir.path().join("fake.docx");
        std::fs::write(&not_zip, b"not a zip").unwrap();
        assert_eq!(
            pick_path(&state, &not_zip).await,
            Err(CoachError::DocumentUnreadable)
        );

        // A file that is gone is unreadable, never the keyring's `storage`.
        assert_eq!(
            pick_path(&state, &dir.path().join("missing.txt")).await,
            Err(CoachError::DocumentUnreadable)
        );
        // A dismissed picker says nothing; an unusable selection is unreadable.
        assert_eq!(
            pick_document_with(&state, "main", None, || -> Option<Result<PathBuf, ()>> {
                None
            })
            .await,
            Err(CoachError::Cancelled)
        );
        assert_eq!(
            pick_document_with(&state, "main", None, || -> Option<Result<PathBuf, ()>> {
                Some(Err(()))
            })
            .await,
            Err(CoachError::DocumentUnreadable)
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_chosen_link_or_fifo_is_refused() {
        let (dir, authority) = make_test_authority();
        let (state, _credentials) = import_state(authority, Some(true));
        let real = dir.path().join("real.txt");
        std::fs::write(&real, "text").unwrap();
        let link = dir.path().join("link.txt");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        assert_eq!(
            pick_path(&state, &link).await,
            Err(CoachError::DocumentUnreadable)
        );

        let fifo = dir.path().join("pipe.txt");
        let status = std::process::Command::new("mkfifo")
            .arg(&fifo)
            .status()
            .expect("mkfifo");
        assert!(status.success());
        assert_eq!(
            pick_path(&state, &fifo).await,
            Err(CoachError::DocumentUnreadable)
        );
    }

    #[tokio::test]
    async fn a_chosen_folder_is_refused() {
        let (dir, authority) = make_test_authority();
        let (state, _credentials) = import_state(authority, Some(true));
        let folder = dir.path().join("folder.md");
        std::fs::create_dir(&folder).unwrap();
        assert_eq!(
            pick_path(&state, &folder).await,
            Err(CoachError::DocumentUnreadable)
        );
    }

    #[test]
    fn the_grant_allows_the_document_read_once_and_no_other_operation() {
        let (dir, authority) = make_test_authority();
        let file = dir.path().join("notes.txt");
        std::fs::write(&file, "notes").unwrap();

        let grant = grant_document_path(&authority, &file, "notes.txt").unwrap();
        for operation in [
            PathOperation::ImageRead,
            PathOperation::ReadPgn,
            PathOperation::WritePgn,
            PathOperation::DatabaseRead,
        ] {
            assert!(
                authority
                    .with_mut(|authority| authority.resolve(&grant, operation, &[]).map(|_| ()))
                    .unwrap()
                    .is_err(),
                "{operation:?} must be refused"
            );
        }
        let (reader, declared) =
            document_reader_for(&authority, &grant, MAX_TEXT_FILE_BYTES).unwrap();
        let bytes = read_verified_document_bytes(
            reader,
            declared,
            MAX_TEXT_FILE_BYTES,
            &CancellationToken::new(),
        )
        .unwrap();
        assert_eq!(bytes, b"notes");
        // Used up by its first read.
        assert!(document_reader_for(&authority, &grant, MAX_TEXT_FILE_BYTES).is_err());

        // An image grant does not open a document.
        let image_grant = authority
            .with_mut(|authority| {
                authority.grant_dialog(
                    &file,
                    "notes.txt",
                    PathClass::SingleDialogGrant,
                    PathOperation::ImageRead,
                    PICKER_DIALOG_GRANT_TTL,
                    1,
                )
            })
            .unwrap()
            .unwrap();
        assert!(document_reader_for(&authority, &image_grant, MAX_TEXT_FILE_BYTES).is_err());
    }

    #[test]
    fn a_cancelled_read_stops_between_chunks() {
        let (dir, authority) = make_test_authority();
        let file = dir.path().join("notes.txt");
        std::fs::write(&file, "notes").unwrap();
        let grant = grant_document_path(&authority, &file, "notes.txt").unwrap();
        let (reader, declared) =
            document_reader_for(&authority, &grant, MAX_TEXT_FILE_BYTES).unwrap();
        let cancelled = CancellationToken::new();
        cancelled.cancel();
        assert_eq!(
            read_verified_document_bytes(reader, declared, MAX_TEXT_FILE_BYTES, &cancelled)
                .map_err(map_file_error),
            Err(CoachError::Cancelled)
        );
    }

    #[test]
    fn the_picker_lists_every_ending_in_both_cases_and_no_other() {
        for extension in ["docx", "txt", "md"] {
            assert!(DOCUMENT_PICKER_EXTENSIONS.contains(&extension));
            assert!(DOCUMENT_PICKER_EXTENSIONS.contains(&extension.to_ascii_uppercase().as_str()));
        }
        assert_eq!(DOCUMENT_PICKER_EXTENSIONS.len(), 6);
    }

    #[test]
    fn the_name_has_no_folder_and_no_control_characters() {
        assert_eq!(
            display_name(Path::new("/home/x/My\nNotes.txt")),
            "My Notes.txt"
        );
        assert_eq!(display_name(Path::new("/")), "document");
    }

    #[tokio::test]
    async fn the_pick_refuses_while_the_coach_is_off() {
        for enabled in [None, Some(false)] {
            let (_dir, authority) = make_test_authority();
            let (state, _credentials) = import_state(authority, enabled);
            assert_eq!(
                pick_document_with(&state, "main", None, || -> Option<Result<PathBuf, ()>> {
                    panic!("the picker must not open while the Coach is off")
                })
                .await,
                Err(CoachError::Unavailable)
            );
        }
    }

    #[tokio::test]
    async fn a_ticket_cancelled_while_the_picker_is_open_skips_the_read() {
        let (dir, authority) = make_test_authority();
        let (state, _credentials) = import_state(authority, Some(true));
        let file = dir.path().join("notes.txt");
        std::fs::write(&file, "notes").unwrap();
        let ticket = state.operations.prepare_read("main").unwrap();
        let (opened_tx, opened_rx) = tokio::sync::oneshot::channel::<()>();
        let (go_tx, go_rx) = std::sync::mpsc::channel::<()>();
        let pick = pick_document_with(&state, "main", Some(ticket.clone()), move || {
            // The picker is open until the test has cancelled the ticket.
            let _ = opened_tx.send(());
            let _ = go_rx.recv();
            Some(Ok::<_, ()>(file))
        });
        let cancel = async {
            opened_rx.await.unwrap();
            state.operations.cancel_read(&ticket, "main").unwrap();
            go_tx.send(()).unwrap();
        };
        let (result, ()) = tokio::join!(pick, cancel);
        assert_eq!(result, Err(CoachError::Cancelled));
    }
}
