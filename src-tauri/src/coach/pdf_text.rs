//! The text of a PDF attached to a training material (Coach step 6, F4), read only in the helper
//! child process, never in Studio's own process.
//!
//! The child is the application's own executable started with [`TEXT_HELPER_ARG`] through the
//! scoresheet's shared launcher ([`run_helper_process`]): a cleared environment, the memory cap
//! (`RLIMIT_DATA` on Linux, a job object on Windows; none on macOS, where only the deadline bounds
//! it), the deadline [`PDF_TEXT_DEADLINE`] armed in the child's watchdog and in the parent alike, a
//! bounded standard output, and the caller's cancellation, which kills and reaps the child at once.
//!
//! In the child, the request's buffer is moved into the parser (never copied), every page is
//! interpreted by a device that keeps nothing but glyph runs (each glyph's text and position) and a
//! count of images, and the page's lines are built from the glyphs' baselines, column by column where
//! the page is set in columns ([`super::pdf_columns`]). A glyph without text
//! becomes U+FFFD; a page on which more than 30 % of the glyphs have no text, a page without text
//! that draws an image (a scanned page), or a page whose content streams do not decode is not
//! readable and its text is dropped; a page with none of these and no text is blank. A file whose
//! every read page fails to decode is unreadable as a whole. The catalogue's outline is read to
//! depth 3 and at most 2,000 entries.

use std::{collections::HashMap, io::Write, sync::Arc, time::Duration};

use hayro::{
    hayro_interpret::{
        font::{Glyph, GlyphRun},
        interpret_page,
        kurbo::{Affine, BezPath, Point, Rect},
        BlendMode, ClipPath, Context, Device, DrawMode, DrawProps, Image, ImageDrawProps,
        InterpreterCache, InterpreterSettings, SoftMask, TransformExt as _,
    },
    hayro_syntax::{
        object::{Array, Dict, MaybeRef, Name, Object, ObjectIdentifier, String as PdfString},
        page::Page,
        Pdf,
    },
};
use tokio_util::sync::CancellationToken;

use super::{
    document_text::{cut_at_line_end, MAX_MATERIAL_TEXT_BYTES},
    error::CoachError,
    pdf_columns::reading_order,
    scoresheet_pdf::{
        apply_child_limits, read_pdf_request, run_helper_process, serve_helper_request,
        validate_page_contents, HelperCommandSpec, HelperFailure, HELPER_MEMORY_CAP_BYTES,
    },
};

/// Hidden exact-match argument that switches the executable into the PDF text helper.
pub(crate) const TEXT_HELPER_ARG: &str = "--internal-material-pdf-text";
/// A `.pdf` file attached to a material: at most 128 MiB.
pub(crate) const MAX_PDF_FILE_BYTES: usize = 128 * 1024 * 1024;
/// Pages read of one PDF; the rest is cut.
pub(crate) const MAX_PDF_PAGES: usize = 3_000;
/// The whole read's deadline, in the child's watchdog and in the parent (F4: at most 120 s; on macOS
/// it is the only bound on the child). Measured on Linux, release build, 2026-12-01: a 303-page text
/// PDF 0.12 s (54 MiB peak), a 132 MB PDF of 339 pages 0.19 s (177 MiB), 3,030 pages 1.05 s
/// (112 MiB), a real 79-page book 0.04 s (51 MiB). Four times the slowest is 4.2 s, too tight for
/// slower machines and heavier real books, so the scoresheet helper's 30 s apply: about 28 times
/// the slowest measurement (`d-20261201-21`).
pub(crate) const PDF_TEXT_DEADLINE: Duration = Duration::from_secs(30);
/// Text kept of one PDF, as for every material.
const MAX_PDF_TEXT_BYTES: usize = MAX_MATERIAL_TEXT_BYTES;
/// Outline entries read (kept or not); this also stops a cycle.
pub(crate) const MAX_OUTLINE_ENTRIES: usize = 2_000;
/// The deepest outline level read.
pub(crate) const MAX_OUTLINE_DEPTH: u8 = 3;
/// Bytes of one outline title kept.
pub(crate) const MAX_OUTLINE_TITLE_BYTES: usize = 1_024;
/// Nodes visited in the catalogue's name tree while resolving one named destination.
const MAX_NAME_TREE_NODES: usize = 4_096;
/// Glyphs kept of one page; a page that draws more is read up to here.
const MAX_PAGE_GLYPHS: usize = 200_000;
/// A gap between two glyphs wider than this share of the font size becomes a space. Measured on a
/// justified line of a real book (CC BY, `d-20261201-21`): 0.2 lost the narrowest word gaps, 0.1 keeps
/// them without splitting words.
const WORD_GAP_SHARE: f64 = 0.1;
/// Share of glyphs without text above which a page is not readable (30 %).
const UNREADABLE_GLYPH_PERCENT: usize = 30;
/// A glyph whose baseline climbs more than this share of its advance is rotated and left out.
const MAX_BASELINE_SLOPE: f64 = 0.2;
/// Two glyphs whose baselines differ by at most this share of the font size share a line.
const SAME_LINE_SHARE: f64 = 0.4;
/// A glyph with the text of another one at most this share of the font size away, across and down, is
/// that letter printed again: filled and then outlined, or twice with a small offset to look bold.
/// Measured on 2,553 PDFs, of which 397 print text again: 0.1 took no letter of a word, 0.15 made
/// "f′′" to "f′" and a narrow "ill" to "il". A shadow further away than this stays doubled.
const SAME_PLACE_SHARE: f64 = 0.1;
/// More than this many font sizes between two baselines becomes an empty line.
const PARAGRAPH_GAP_SIZES: f64 = 2.0;
/// The answer's framing: the header (pages read `u32`, cut `u8`), per page its status `u8` and
/// length `u32`, the outline's count `u32`, and per entry its level `u8`, page `u32` and length
/// `u32`.
const ANSWER_HEADER_BYTES: usize = 4 + 1;
const PAGE_FRAME_BYTES: usize = 1 + 4;
const OUTLINE_COUNT_BYTES: usize = 4;
const OUTLINE_FRAME_BYTES: usize = 1 + 4 + 4;
/// Standard output bound: the largest answer the frames allow.
const MAX_TEXT_STDOUT_BYTES: usize = ANSWER_HEADER_BYTES
    + MAX_PDF_PAGES * PAGE_FRAME_BYTES
    + MAX_PDF_TEXT_BYTES
    + OUTLINE_COUNT_BYTES
    + MAX_OUTLINE_ENTRIES * (OUTLINE_FRAME_BYTES + MAX_OUTLINE_TITLE_BYTES);

/// What one page holds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum PageStatus {
    Text,
    Unreadable,
    Blank,
}

impl PageStatus {
    fn code(self) -> u8 {
        match self {
            Self::Text => 0,
            Self::Unreadable => 1,
            Self::Blank => 2,
        }
    }

    fn from_code(code: u8) -> Option<Self> {
        match code {
            0 => Some(Self::Text),
            1 => Some(Self::Unreadable),
            2 => Some(Self::Blank),
            _ => None,
        }
    }
}

/// One page read: its status and, for a readable page, its text.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct PdfPage {
    pub(crate) status: PageStatus,
    pub(crate) text: String,
}

/// One kept outline entry: its level from 1, its page (0-based) and its title.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct PdfOutlineEntry {
    pub(crate) level: u8,
    pub(crate) page: u32,
    pub(crate) title: String,
}

/// The text of a PDF as the child answers it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct PdfText {
    /// The pages read, in order (at most [`MAX_PDF_PAGES`]).
    pub(crate) pages: Vec<PdfPage>,
    /// The outline in document order (unsorted, possibly several entries per page).
    pub(crate) outline: Vec<PdfOutlineEntry>,
    /// Whether pages or text were left out by a bound.
    pub(crate) cut: bool,
}

// ---------------------------------------------------------------------------------------------
// The child
// ---------------------------------------------------------------------------------------------

/// The child's entry: limits first, then the request, the read and the answer.
pub(crate) fn run_text_helper_stdio() -> i32 {
    serve_helper_request(
        || apply_child_limits(HELPER_MEMORY_CAP_BYTES, PDF_TEXT_DEADLINE),
        &mut std::io::stdin().lock(),
        &mut std::io::stdout().lock(),
        read_text_request,
        |(max_pages, bytes)| extract_pdf_text(bytes, max_pages),
        write_text_response,
    )
}

/// The request, the scoresheet's frame: the pages to read (1 to [`MAX_PDF_PAGES`]), then the
/// file's length and bytes (at most [`MAX_PDF_FILE_BYTES`]).
fn read_text_request<R: std::io::Read>(reader: &mut R) -> Result<(usize, Vec<u8>), ()> {
    read_pdf_request(reader, MAX_PDF_PAGES, MAX_PDF_FILE_BYTES)
}

/// Reads the text of the first `max_pages` pages (up to the text bound) and the outline. `bytes`
/// moves into the parser. A file that does not parse, or that needs a password, fails.
pub(crate) fn extract_pdf_text(bytes: Vec<u8>, max_pages: usize) -> Result<PdfText, ()> {
    let pdf = Pdf::new(Arc::new(bytes)).map_err(|_| ())?;
    let pages = pdf.pages();
    let mut out = PdfText {
        pages: Vec::new(),
        outline: Vec::new(),
        cut: pages.len() > max_pages,
    };
    let cache = InterpreterCache::new();
    let mut used = 0usize;
    let mut damaged = 0usize;
    for page in pages.iter().take(max_pages) {
        let read = if validate_page_contents(page).is_err() {
            // hayro skips a content stream it cannot decode; the page is not blank but unreadable.
            damaged += 1;
            PdfPage {
                status: PageStatus::Unreadable,
                text: String::new(),
            }
        } else {
            read_page(page, &cache)
        };
        if !keep_page(&mut out, &mut used, read, MAX_PDF_TEXT_BYTES) {
            break;
        }
    }
    if damaged > 0 && damaged == out.pages.len() {
        return Err(());
    }
    out.outline = read_outline(&pdf, out.pages.len());
    Ok(out)
}

/// One page's status and text through [`TextDevice`].
fn read_page<'a>(page: &Page<'a>, cache: &InterpreterCache<'a>) -> PdfPage {
    match read_page_lines(page, cache) {
        Ok(lines) => PdfPage {
            status: PageStatus::Text,
            text: lines_text(&lines),
        },
        Err(status) => PdfPage {
            status,
            text: String::new(),
        },
    }
}

/// One page's lines in reading order with the place of every character, or why it has none. Runs
/// only in a helper child.
pub(crate) fn read_page_lines<'a>(
    page: &Page<'a>,
    cache: &InterpreterCache<'a>,
) -> Result<Vec<TextLine>, PageStatus> {
    let (width, height) = page.render_dimensions();
    let (width, height) = (f64::from(width), f64::from(height));
    let mut device = TextDevice::default();
    if width.is_finite() && height.is_finite() && width > 0.0 && height > 0.0 {
        let mut context = Context::new(
            page.initial_transform(true).to_kurbo(),
            Rect::new(0.0, 0.0, width, height),
            cache,
            page.xref(),
            InterpreterSettings::default(),
        );
        device.page = Rect::new(0.0, 0.0, width, height);
        interpret_page(page, &mut context, &mut device);
    }
    device.finish()
}

/// Adds a read page within the text bound `max_bytes`; `false` once the bound is reached (the
/// read is cut there). The page that crosses the bound keeps its text up to a line end; a page of
/// which nothing is left is not added.
fn keep_page(out: &mut PdfText, used: &mut usize, mut page: PdfPage, max_bytes: usize) -> bool {
    if *used + page.text.len() <= max_bytes {
        *used += page.text.len();
        out.pages.push(page);
        return true;
    }
    out.cut = true;
    let (kept, _) = cut_at_line_end(&page.text, max_bytes - *used);
    if !kept.trim().is_empty() {
        page.text = kept.to_owned();
        *used += page.text.len();
        out.pages.push(page);
    }
    false
}

/// One glyph placed on the page: its origin, its size, where it ends, and its text.
pub(super) struct PlacedGlyph {
    pub(super) x: f64,
    y: f64,
    size: f64,
    pub(super) end_x: f64,
    text: Option<String>,
}

impl PlacedGlyph {
    /// Whether it is white space, which has no ink.
    pub(super) fn is_blank(&self) -> bool {
        self.text
            .as_deref()
            .is_some_and(|text| text.chars().all(char::is_whitespace))
    }
}

/// Keeps nothing but glyph runs and a count of images.
#[derive(Default)]
struct TextDevice {
    page: Rect,
    glyphs: Vec<PlacedGlyph>,
    images: usize,
}

impl Device<'_> for TextDevice {
    fn draw_path(&mut self, _: &BezPath, _: DrawProps<'_>, _: &DrawMode) {}
    fn push_clip_path(&mut self, _: &ClipPath) {}
    fn push_transparency_group(&mut self, _: f32, _: Option<SoftMask<'_>>, _: BlendMode) {}
    fn draw_glyph_run(&mut self, run: &GlyphRun<'_, '_>, props: DrawProps<'_>, _: &DrawMode) {
        for glyph in run.glyphs() {
            if self.glyphs.len() >= MAX_PAGE_GLYPHS {
                return;
            }
            let transform = props.transform * glyph.transform();
            if let Some(placed) = place(transform, glyph, self.page) {
                self.glyphs.push(placed);
            }
        }
    }
    fn draw_image(&mut self, _: Image<'_, '_>, _: ImageDrawProps<'_>) {
        self.images = self.images.saturating_add(1);
    }
    fn pop_clip(&mut self) {}
    fn pop_transparency_group(&mut self) {}
}

/// Units of a glyph's own space per em.
const GLYPH_UNITS_PER_EM: f64 = 1_000.0;

/// A glyph in page space (y grows downwards), or `None` for a rotated glyph or one outside the
/// page's box.
fn place(transform: Affine, glyph: &Glyph<'_>, page: Rect) -> Option<PlacedGlyph> {
    let origin = transform * Point::ZERO;
    let up = transform * Point::new(0.0, GLYPH_UNITS_PER_EM) - origin;
    let right = transform * Point::new(GLYPH_UNITS_PER_EM, 0.0) - origin;
    let size = up.hypot();
    if !size.is_finite() || size <= 0.0 || !origin.x.is_finite() || !origin.y.is_finite() {
        return None;
    }
    // Rotated (or mirrored) text is left out.
    if right.x <= 0.0 || right.y.abs() > MAX_BASELINE_SLOPE * right.x {
        return None;
    }
    let slack = size;
    if origin.x < page.x0 - slack
        || origin.x > page.x1 + slack
        || origin.y < page.y0 - slack
        || origin.y > page.y1 + slack
    {
        return None;
    }
    let advance = match glyph {
        Glyph::Outline(outline) => outline.advance_width().map(f64::from),
        Glyph::Type3(_) => None,
    }
    .filter(|advance| advance.is_finite() && *advance > 0.0)
    .unwrap_or(GLYPH_UNITS_PER_EM / 2.0);
    let end_x = (transform * Point::new(advance, 0.0)).x;
    let text = glyph.as_unicode().map(|text| match text {
        hayro::hayro_interpret::hayro_cmap::BfString::Char(ch) => ch.to_string(),
        hayro::hayro_interpret::hayro_cmap::BfString::String(text) => text,
    });
    Some(PlacedGlyph {
        x: origin.x,
        y: origin.y,
        size,
        end_x,
        text: text.filter(|text| !text.chars().all(char::is_control)),
    })
}

impl TextDevice {
    /// The page's lines, or the status of a page without readable text (F4).
    fn finish(self) -> Result<Vec<TextLine>, PageStatus> {
        // Without text: a scanned page when it draws an image, otherwise blank.
        let without_text = if self.images > 0 {
            PageStatus::Unreadable
        } else {
            PageStatus::Blank
        };
        if self.glyphs.is_empty() {
            return Err(without_text);
        }
        let missing = self
            .glyphs
            .iter()
            .filter(|glyph| glyph.text.is_none())
            .count();
        if missing * 100 > self.glyphs.len() * UNREADABLE_GLYPH_PERCENT {
            return Err(PageStatus::Unreadable);
        }
        let lines = page_lines(self.glyphs);
        if lines.is_empty() {
            return Err(without_text);
        }
        Ok(lines)
    }
}

/// One character of a line and the span of the glyph it came from, in page space.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct LineChar {
    pub(crate) ch: char,
    pub(crate) x: f64,
    pub(crate) end_x: f64,
}

/// One line: its baseline (y grows downwards), its largest font size and its characters, with
/// single spaces between words and none at the ends.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct TextLine {
    pub(crate) y: f64,
    pub(crate) size: f64,
    pub(crate) chars: Vec<LineChar>,
}

/// Glyphs on one baseline: the topmost one's baseline and the largest font size.
pub(super) struct GlyphRow {
    y: f64,
    pub(super) size: f64,
    pub(super) glyphs: Vec<PlacedGlyph>,
}

/// Rows from glyphs, top to bottom: the same baseline within a share of the font size makes a row.
pub(super) fn glyph_rows(mut glyphs: Vec<PlacedGlyph>) -> Vec<GlyphRow> {
    glyphs.sort_by(|a, b| a.y.total_cmp(&b.y).then(a.x.total_cmp(&b.x)));
    let mut rows: Vec<GlyphRow> = Vec::new();
    for glyph in glyphs {
        match rows.last_mut() {
            Some(row) if (glyph.y - row.y).abs() <= SAME_LINE_SHARE * row.size.max(glyph.size) => {
                row.size = row.size.max(glyph.size);
                row.glyphs.push(glyph);
            }
            _ => rows.push(GlyphRow {
                y: glyph.y,
                size: glyph.size,
                glyphs: vec![glyph],
            }),
        }
    }
    rows
}

/// Lines from glyphs: the rows in reading order, their glyphs left to right; a gap wider than a share
/// of the font size becomes a space. A line of white space alone is left out.
fn page_lines(glyphs: Vec<PlacedGlyph>) -> Vec<TextLine> {
    reading_order(glyphs)
        .into_iter()
        .filter_map(|mut row| {
            row.glyphs.sort_by(|a, b| a.x.total_cmp(&b.x));
            let chars = line_chars(&row.glyphs);
            (!chars.is_empty()).then_some(TextLine {
                y: row.y,
                size: row.size,
                chars,
            })
        })
        .collect()
}

/// A line's glyphs, ordered left to right, without the letters printed again ([`SAME_PLACE_SHARE`]).
/// Only a glyph that stays can show another one to be a copy, so copies never lead on to the next
/// letter.
fn printed_once(line: &[PlacedGlyph]) -> Vec<&PlacedGlyph> {
    let mut kept: Vec<&PlacedGlyph> = Vec::with_capacity(line.len());
    for glyph in line {
        let reach = SAME_PLACE_SHARE * glyph.size;
        let is_copy = kept
            .iter()
            .rev()
            .take_while(|before| glyph.x - before.x <= reach)
            .any(|before| before.text == glyph.text && (glyph.y - before.y).abs() <= reach);
        if !is_copy {
            kept.push(glyph);
        }
    }
    kept
}

/// The characters of a line's glyphs, ordered left to right, with white space made single and a
/// letter printed more than once in its place read once.
fn line_chars(line: &[PlacedGlyph]) -> Vec<LineChar> {
    let mut chars: Vec<LineChar> = Vec::with_capacity(line.len());
    let mut last_end: Option<f64> = None;
    for glyph in printed_once(line) {
        let mut push = |ch: char| {
            let ch = if ch.is_whitespace() { ' ' } else { ch };
            // No space at the start or after another one.
            if ch == ' ' && chars.last().is_none_or(|last| last.ch == ' ') {
                return;
            }
            chars.push(LineChar {
                ch,
                x: glyph.x,
                end_x: glyph.end_x,
            });
        };
        if last_end.is_some_and(|end| glyph.x - end > WORD_GAP_SHARE * glyph.size) {
            push(' ');
        }
        glyph
            .text
            .as_deref()
            .unwrap_or("\u{FFFD}")
            .chars()
            .for_each(&mut push);
        last_end = Some(last_end.map_or(glyph.end_x, |end: f64| end.max(glyph.end_x)));
    }
    if chars.last().is_some_and(|last| last.ch == ' ') {
        chars.pop();
    }
    chars
}

/// The lines as text; more than a line's height down to the next line becomes an empty line. The
/// next column starts higher up, so its text goes on without one.
fn lines_text(lines: &[TextLine]) -> String {
    let mut out = String::new();
    let mut previous: Option<&TextLine> = None;
    for line in lines {
        if let Some(previous) = previous {
            out.push('\n');
            if line.y - previous.y > PARAGRAPH_GAP_SIZES * previous.size.max(line.size) {
                out.push('\n');
            }
        }
        out.extend(line.chars.iter().map(|char| char.ch));
        previous = Some(line);
    }
    out
}

/// The catalogue's outline: entries to [`MAX_OUTLINE_DEPTH`], at most [`MAX_OUTLINE_ENTRIES`] read
/// (which also stops a cycle), kept when their destination is one of the first `pages` pages: a `Dest`
/// array, a `GoTo` action with a `D` array, or a named destination found in the catalogue's
/// `Dests` dictionary or, within a bounded walk, its `Names` tree.
pub(crate) fn read_outline(pdf: &Pdf, pages: usize) -> Vec<PdfOutlineEntry> {
    let page_ids: HashMap<ObjectIdentifier, u32> = pdf
        .pages()
        .iter()
        .take(pages)
        .enumerate()
        .filter_map(|(index, page)| Some((page.raw().obj_id()?, u32::try_from(index).ok()?)))
        .collect();
    let xref = pdf.xref();
    let Some(catalog) = xref.get::<Dict<'_>>(xref.root_id()) else {
        return Vec::new();
    };
    let Some(first) = catalog
        .get::<Dict<'_>>(b"Outlines")
        .and_then(|outlines| outlines.get::<Dict<'_>>(b"First"))
    else {
        return Vec::new();
    };
    let mut kept = Vec::new();
    let mut visited = 0usize;
    // Depth-first in document order: a stack of the next sibling to read at each level.
    let mut stack: Vec<(Dict<'_>, u8)> = vec![(first, 1)];
    while let Some((item, level)) = stack.pop() {
        visited += 1;
        if visited > MAX_OUTLINE_ENTRIES {
            break;
        }
        if let Some(next) = item.get::<Dict<'_>>(b"Next") {
            stack.push((next, level));
        }
        if level < MAX_OUTLINE_DEPTH {
            if let Some(child) = item.get::<Dict<'_>>(b"First") {
                stack.push((child, level + 1));
            }
        }
        let title = item
            .get::<PdfString<'_>>(b"Title")
            .map(|title| pdf_text_string(title.as_bytes()))
            .unwrap_or_default();
        let page = destination_page(&item, &catalog, &page_ids);
        if let (Some(page), false) = (page, title.trim().is_empty()) {
            kept.push(PdfOutlineEntry { level, page, title });
        }
    }
    kept
}

fn destination_page(
    item: &Dict<'_>,
    catalog: &Dict<'_>,
    page_ids: &HashMap<ObjectIdentifier, u32>,
) -> Option<u32> {
    let target = item.get::<Object<'_>>(b"Dest").or_else(|| {
        let action = item.get::<Dict<'_>>(b"A")?;
        (action.get::<Name<'_>>(b"S")?.as_str() == "GoTo")
            .then(|| action.get::<Object<'_>>(b"D"))
            .flatten()
    })?;
    resolve_destination(target, catalog, page_ids, true)
}

fn resolve_destination(
    target: Object<'_>,
    catalog: &Dict<'_>,
    page_ids: &HashMap<ObjectIdentifier, u32>,
    follow_name: bool,
) -> Option<u32> {
    match target {
        Object::Array(array) => array_page(&array, page_ids),
        Object::Dict(dict) => dict
            .get::<Array<'_>>(b"D")
            .and_then(|array| array_page(&array, page_ids)),
        Object::Name(name) if follow_name => {
            let found = catalog
                .get::<Dict<'_>>(b"Dests")
                .and_then(|dests| dests.get::<Object<'_>>(name.as_str().as_bytes()))?;
            resolve_destination(found, catalog, page_ids, false)
        }
        Object::String(name) if follow_name => {
            let tree = catalog
                .get::<Dict<'_>>(b"Names")
                .and_then(|names| names.get::<Dict<'_>>(b"Dests"))?;
            let found = name_tree_lookup(tree, name.as_bytes())?;
            resolve_destination(found, catalog, page_ids, false)
        }
        _ => None,
    }
}

/// The page of a destination array: its first element refers to a page object.
fn array_page(array: &Array<'_>, page_ids: &HashMap<ObjectIdentifier, u32>) -> Option<u32> {
    match array.raw_iter().next()? {
        MaybeRef::Ref(reference) => page_ids.get(&ObjectIdentifier::from(reference)).copied(),
        MaybeRef::NotRef(_) => None,
    }
}

/// A bounded walk of a name tree (`Names` leaves, `Kids` nodes) for `key`.
fn name_tree_lookup<'a>(root: Dict<'a>, key: &[u8]) -> Option<Object<'a>> {
    let mut stack = vec![root];
    let mut visited = 0usize;
    while let Some(node) = stack.pop() {
        visited += 1;
        if visited > MAX_NAME_TREE_NODES {
            return None;
        }
        if let Some(names) = node.get::<Array<'_>>(b"Names") {
            let mut items = names.iter::<Object<'_>>();
            while let (Some(name), Some(value)) = (items.next(), items.next()) {
                if matches!(&name, Object::String(text) if text.as_bytes() == key) {
                    return Some(value);
                }
            }
        }
        if let Some(kids) = node.get::<Array<'_>>(b"Kids") {
            stack.extend(kids.iter::<Dict<'_>>());
        }
    }
    None
}

/// A PDF text string: UTF-16 with a byte-order mark, else PDFDocEncoding read as Latin-1;
/// control characters become spaces and the result is bounded.
fn pdf_text_string(bytes: &[u8]) -> String {
    let text: String = if let Some((units, _)) = super::document_text::utf16_units(bytes) {
        String::from_utf16_lossy(&units)
    } else if let Ok(text) =
        std::str::from_utf8(bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes))
    {
        text.to_owned()
    } else {
        bytes.iter().map(|&byte| char::from(byte)).collect()
    };
    let mut text: String = text
        .chars()
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .collect();
    if text.len() > MAX_OUTLINE_TITLE_BYTES {
        let mut end = MAX_OUTLINE_TITLE_BYTES;
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        text.truncate(end);
    }
    text.trim().to_owned()
}

// ---------------------------------------------------------------------------------------------
// The answer's frames
// ---------------------------------------------------------------------------------------------

fn write_u32<W: Write>(writer: &mut W, value: usize) -> std::io::Result<()> {
    let value = u32::try_from(value)
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidInput, "value overflow"))?;
    writer.write_all(&value.to_le_bytes())
}

/// Header (pages read, cut), one frame per page (status, length, text), then the outline (count,
/// then level, page, length, title per entry).
fn write_text_response<W: Write>(writer: &mut W, text: &PdfText) -> std::io::Result<()> {
    write_u32(writer, text.pages.len())?;
    writer.write_all(&[u8::from(text.cut)])?;
    for page in &text.pages {
        writer.write_all(&[page.status.code()])?;
        write_u32(writer, page.text.len())?;
        writer.write_all(page.text.as_bytes())?;
    }
    write_u32(writer, text.outline.len())?;
    for entry in &text.outline {
        writer.write_all(&[entry.level])?;
        write_u32(writer, entry.page as usize)?;
        write_u32(writer, entry.title.len())?;
        writer.write_all(entry.title.as_bytes())?;
    }
    writer.flush()
}

struct FrameReader<'a> {
    buf: &'a [u8],
    at: usize,
}

impl<'a> FrameReader<'a> {
    fn bytes(&mut self, len: usize) -> Option<&'a [u8]> {
        let slice = self.buf.get(self.at..self.at.checked_add(len)?)?;
        self.at += len;
        Some(slice)
    }

    fn u8(&mut self) -> Option<u8> {
        self.bytes(1).map(|bytes| bytes[0])
    }

    fn u32(&mut self) -> Option<u32> {
        self.bytes(4)
            .map(|bytes| u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
    }

    fn text(&mut self, max: usize) -> Option<String> {
        let len = self.u32()? as usize;
        if len > max {
            return None;
        }
        std::str::from_utf8(self.bytes(len)?)
            .ok()
            .map(str::to_owned)
    }
}

/// The parent's reading of the child's answer for a request of `max_pages`, checked against every
/// bound.
fn parse_text_response(buf: &[u8], max_pages: usize) -> Option<PdfText> {
    let mut reader = FrameReader { buf, at: 0 };
    let read = reader.u32()? as usize;
    if read > max_pages.min(MAX_PDF_PAGES) {
        return None;
    }
    let cut = match reader.u8()? {
        0 => false,
        1 => true,
        _ => return None,
    };
    let mut used = 0usize;
    let mut pages = Vec::with_capacity(read);
    for _ in 0..read {
        let status = PageStatus::from_code(reader.u8()?)?;
        let text = reader.text(MAX_PDF_TEXT_BYTES - used)?;
        used += text.len();
        pages.push(PdfPage { status, text });
    }
    let count = reader.u32()? as usize;
    if count > MAX_OUTLINE_ENTRIES {
        return None;
    }
    let mut outline = Vec::with_capacity(count);
    for _ in 0..count {
        let level = reader.u8()?;
        let page = reader.u32()?;
        let title = reader.text(MAX_OUTLINE_TITLE_BYTES)?;
        if level == 0 || level > MAX_OUTLINE_DEPTH || page as usize >= read {
            return None;
        }
        outline.push(PdfOutlineEntry { level, page, title });
    }
    (reader.at == buf.len()).then_some(PdfText {
        pages,
        outline,
        cut,
    })
}

// ---------------------------------------------------------------------------------------------
// The parent
// ---------------------------------------------------------------------------------------------

/// Reads a PDF's text in the helper child; `bytes` moves into the child's writer. Blocking: run it
/// on the blocking gateway. Failures map to the closed errors (F4): the deadline and any abnormal end
/// that is not one of the helper's own exit codes (a memory-cap abort shows as a signal on Linux and
/// as an exit code on Windows) as `DocumentTooLarge`; the helper's own codes, a malformed answer, a
/// failed spawn or failed limits as `DocumentUnreadable`; a cancellation as `Cancelled`. An empty
/// file is `DocumentUnreadable` before any child starts.
pub(crate) fn read_pdf_text_in_helper(
    bytes: Vec<u8>,
    cancellation: &CancellationToken,
) -> Result<PdfText, CoachError> {
    let exe = std::env::current_exe().map_err(|error| {
        log::warn!(
            "material pdf helper failed: spawn_failed (stage=current_exe, io={:?})",
            error.kind()
        );
        CoachError::DocumentUnreadable
    })?;
    let spec = HelperCommandSpec {
        exe,
        args: vec![TEXT_HELPER_ARG.to_owned()],
        extra_env: Vec::new(),
    };
    read_pdf_text_with(&spec, bytes, MAX_PDF_PAGES, PDF_TEXT_DEADLINE, cancellation)
}

/// [`read_pdf_text_in_helper`] with the helper, the pages to read (at most [`MAX_PDF_PAGES`]) and
/// the deadline given.
pub(crate) fn read_pdf_text_with(
    spec: &HelperCommandSpec,
    bytes: Vec<u8>,
    max_pages: usize,
    deadline: Duration,
    cancellation: &CancellationToken,
) -> Result<PdfText, CoachError> {
    if bytes.is_empty() {
        return Err(CoachError::DocumentUnreadable);
    }
    if bytes.len() > MAX_PDF_FILE_BYTES {
        return Err(CoachError::DocumentTooLarge);
    }
    let max_pages = max_pages.clamp(1, MAX_PDF_PAGES);
    let mut header = u32::try_from(max_pages)
        .map_err(|_| CoachError::DocumentUnreadable)?
        .to_le_bytes()
        .to_vec();
    header.extend_from_slice(
        &u32::try_from(bytes.len())
            .map_err(|_| CoachError::DocumentTooLarge)?
            .to_le_bytes(),
    );
    let stdout = run_helper_process(
        spec,
        header,
        bytes,
        deadline,
        MAX_TEXT_STDOUT_BYTES,
        cancellation,
    )
    .map_err(|failure| {
        let error = map_helper_failure(failure);
        if error != CoachError::Cancelled {
            log::warn!("material pdf helper failed: {failure}");
        }
        error
    })?;
    parse_text_response(&stdout, max_pages).ok_or_else(|| {
        log::warn!("material pdf helper failed: malformed_output");
        CoachError::DocumentUnreadable
    })
}

fn map_helper_failure(failure: HelperFailure) -> CoachError {
    match failure {
        HelperFailure::Cancelled => CoachError::Cancelled,
        HelperFailure::Deadline => CoachError::DocumentTooLarge,
        HelperFailure::ExitStatus { .. } => CoachError::DocumentTooLarge,
        HelperFailure::SpawnFailed { .. }
        | HelperFailure::LimitSetupFailed
        | HelperFailure::WaitFailed { .. }
        | HelperFailure::DecodeFailure
        | HelperFailure::MalformedOutput => CoachError::DocumentUnreadable,
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::coach::scoresheet_pdf::{test_helper_spec, test_pdf::PdfBuilder};

    /// One test page: its lines, glyphs of a font that carry no text, a picture (a scanned page),
    /// nothing (a blank page), a raw content stream, or a content stream that does not decode.
    pub(crate) enum TestPage<'a> {
        Lines(&'a [&'a str]),
        Glyphs(usize),
        Picture,
        Blank,
        Content(&'a str),
        Damaged,
    }

    /// Where a test outline entry points.
    pub(crate) enum Target<'a> {
        /// A `Dest` array to the page (index).
        Page(usize),
        /// A `Dest` array to an object that is not a page.
        Outside,
        /// A `GoTo` action whose `D` array names the page.
        GoTo(usize),
        /// A name looked up in the catalogue's `Dests` dictionary (`d<index>` for every page).
        Named(&'a str),
        /// A string looked up in the catalogue's `Names` tree (`t<index>` for every page; the tree
        /// also lists itself among its kids, a cycle).
        NamedInTree(&'a str),
    }

    /// One test outline entry with its children.
    pub(crate) struct Entry<'a> {
        pub(crate) title: &'a str,
        pub(crate) target: Target<'a>,
        pub(crate) children: &'a [Entry<'a>],
    }

    /// A top-level entry pointing at a page.
    pub(crate) const fn at(title: &str, page: usize) -> Entry<'_> {
        Entry {
            title,
            target: Target::Page(page),
            children: &[],
        }
    }

    fn stream(content: &[u8], dict: &str) -> Vec<u8> {
        let mut out = format!("<< {dict} /Length {} >>\nstream\n", content.len()).into_bytes();
        out.extend_from_slice(content);
        out.extend_from_slice(b"\nendstream");
        out
    }

    fn subtree_size(entry: &Entry<'_>) -> usize {
        1 + entry.children.iter().map(subtree_size).sum::<usize>()
    }

    fn sibling_ids(entries: &[Entry<'_>], first_id: usize) -> Vec<usize> {
        let mut ids = Vec::with_capacity(entries.len());
        let mut id = first_id;
        for entry in entries {
            ids.push(id);
            id += subtree_size(entry);
        }
        ids
    }

    /// The outline items of one level and their subtrees, in id order.
    fn outline_items(
        entries: &[Entry<'_>],
        parent: usize,
        first_id: usize,
        cycle: bool,
        page_id: &dyn Fn(usize) -> usize,
        out: &mut Vec<String>,
    ) {
        let ids = sibling_ids(entries, first_id);
        for (index, entry) in entries.iter().enumerate() {
            let next = if index + 1 < entries.len() {
                format!(" /Next {} 0 R", ids[index + 1])
            } else if cycle {
                format!(" /Next {} 0 R", ids[0])
            } else {
                String::new()
            };
            let children = sibling_ids(entry.children, ids[index] + 1);
            let kids = match (children.first(), children.last()) {
                (Some(first), Some(last)) => format!(" /First {first} 0 R /Last {last} 0 R"),
                _ => String::new(),
            };
            let dest = match &entry.target {
                Target::Page(page) => format!("/Dest [{} 0 R /XYZ 0 842 0]", page_id(*page)),
                Target::Outside => "/Dest [999 0 R /XYZ 0 842 0]".to_owned(),
                Target::GoTo(page) => {
                    format!("/A << /S /GoTo /D [{} 0 R /XYZ 0 842 0] >>", page_id(*page))
                }
                Target::Named(name) => format!("/Dest /{name}"),
                Target::NamedInTree(name) => format!("/Dest ({name})"),
            };
            out.push(format!(
                "<< /Title ({}) /Parent {parent} 0 R {dest}{next}{kids} >>",
                entry.title
            ));
            outline_items(
                entry.children,
                ids[index],
                ids[index] + 1,
                false,
                page_id,
                out,
            );
        }
    }

    /// A PDF built for the tests: Helvetica text, a nested outline and optionally a cycle among
    /// the outline's top-level entries.
    pub(crate) fn test_pdf(pages: &[TestPage<'_>], outline: &[Entry<'_>], cycle: bool) -> Vec<u8> {
        let mut b = PdfBuilder::new();
        let n = pages.len();
        // Fixed ids: 1 catalog, 2 pages, 3 font, 4 font without text, 5 its glyph, 6 picture,
        // 7 the name tree, then a content and a page object per page, then the outline.
        let page_id = |i: usize| 9 + 2 * i;
        let outline_root = 8 + 2 * n;
        let dests: Vec<String> = (0..n)
            .map(|i| format!("/d{i} [{} 0 R /XYZ 0 842 0]", page_id(i)))
            .collect();
        let outlines = if outline.is_empty() {
            String::new()
        } else {
            format!(" /Outlines {outline_root} 0 R")
        };
        b.add_object(
            format!(
                "<< /Type /Catalog /Pages 2 0 R /Dests << {} >> /Names << /Dests 7 0 R >>{outlines} >>",
                dests.join(" ")
            )
            .into_bytes(),
        );
        let kids: Vec<String> = (0..n).map(|i| format!("{} 0 R", page_id(i))).collect();
        b.add_object(
            format!("<< /Type /Pages /Kids [{}] /Count {n} >>", kids.join(" ")).into_bytes(),
        );
        b.add_object(
            b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"
                .to_vec(),
        );
        b.add_object(
            b"<< /Type /Font /Subtype /Type3 /FontBBox [0 0 1000 1000] \
              /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /zz1 5 0 R >> \
              /Encoding << /Type /Encoding /Differences [65 /zz1] >> \
              /FirstChar 65 /LastChar 65 /Widths [600] /Resources << >> >>"
                .to_vec(),
        );
        b.add_object(stream(b"600 0 0 0 500 700 d1 0 0 500 700 re f", ""));
        let jpeg = crate::coach::scoresheet_photo::tests::make_rgb_jpeg(16, 16, [40, 40, 40]);
        b.add_object(stream(
            &jpeg,
            "/Type /XObject /Subtype /Image /Width 16 /Height 16 /ColorSpace /DeviceRGB \
             /BitsPerComponent 8 /Filter /DCTDecode",
        ));
        let tree: Vec<String> = (0..n)
            .map(|i| format!("(t{i}) [{} 0 R /XYZ 0 842 0]", page_id(i)))
            .collect();
        b.add_object(format!("<< /Kids [<< /Names [{}] >> 7 0 R] >>", tree.join(" ")).into_bytes());
        let mut content_id = 8;
        for page in pages {
            let content = match page {
                TestPage::Lines(lines) => {
                    let mut ops = String::from("BT /F1 11 Tf 72 760 Td 14 TL\n");
                    for line in *lines {
                        let escaped = line
                            .replace('\\', "\\\\")
                            .replace('(', "\\(")
                            .replace(')', "\\)");
                        ops.push_str(&format!("({escaped}) Tj T*\n"));
                    }
                    ops.push_str("ET");
                    stream(ops.as_bytes(), "")
                }
                TestPage::Glyphs(count) => stream(
                    format!("BT /F2 11 Tf 72 760 Td ({}) Tj ET", "A".repeat(*count)).as_bytes(),
                    "",
                ),
                TestPage::Picture => stream(b"q 595 0 0 842 0 0 cm /Im1 Do Q", ""),
                TestPage::Blank => stream(b"", ""),
                TestPage::Content(ops) => stream(ops.as_bytes(), ""),
                TestPage::Damaged => stream(b"12345678", "/Filter /DCTDecode"),
            };
            content_id = b.add_object(content);
            b.add_object(
                format!(
                    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] \
                     /Resources << /Font << /F1 3 0 R /F2 4 0 R >> /XObject << /Im1 6 0 R >> >> \
                     /Contents {content_id} 0 R >>"
                )
                .into_bytes(),
            );
        }
        assert!(n == 0 || content_id + 2 == outline_root, "fixed object ids");
        if !outline.is_empty() {
            let tops = sibling_ids(outline, outline_root + 1);
            b.add_object(
                format!(
                    "<< /Type /Outlines /First {} 0 R /Last {} 0 R /Count {} >>",
                    tops[0],
                    tops[tops.len() - 1],
                    outline.len()
                )
                .into_bytes(),
            );
            let mut items = Vec::new();
            outline_items(
                outline,
                outline_root,
                outline_root + 1,
                cycle,
                &page_id,
                &mut items,
            );
            for item in items {
                b.add_object(item.into_bytes());
            }
        }
        b.finish(1, None)
    }

    pub(crate) fn read_in_child(pdf: Vec<u8>) -> Result<PdfText, CoachError> {
        read_pages_in_child(pdf, MAX_PDF_PAGES)
    }

    fn read_pages_in_child(pdf: Vec<u8>, max_pages: usize) -> Result<PdfText, CoachError> {
        read_pdf_text_with(
            &test_helper_spec("text"),
            pdf,
            max_pages,
            PDF_TEXT_DEADLINE,
            &CancellationToken::new(),
        )
    }

    fn statuses(text: &PdfText) -> Vec<PageStatus> {
        text.pages.iter().map(|page| page.status).collect()
    }

    fn outline_entry(level: u8, page: u32, title: &str) -> PdfOutlineEntry {
        PdfOutlineEntry {
            level,
            page,
            title: title.into(),
        }
    }

    #[test]
    fn a_text_pdf_is_read_in_the_child_with_its_lines_its_outline_and_its_page_kinds() {
        let pdf = test_pdf(
            &[
                TestPage::Lines(&[
                    "Chapter one",
                    "The rook belongs behind the passed pawn.",
                    "1.e4 e5 2.Nf3",
                ]),
                TestPage::Blank,
                TestPage::Picture,
                TestPage::Lines(&["Chapter two", "Lucena: build a bridge."]),
                TestPage::Glyphs(40),
            ],
            &[at("Chapter 1", 0), at("Chapter 2", 3)],
            false,
        );
        let text = read_in_child(pdf).expect("read in the child");
        assert!(!text.cut);
        assert_eq!(
            statuses(&text),
            [
                PageStatus::Text,
                PageStatus::Blank,
                PageStatus::Unreadable,
                PageStatus::Text,
                PageStatus::Unreadable
            ]
        );
        assert_eq!(
            text.pages[0].text,
            "Chapter one\nThe rook belongs behind the passed pawn.\n1.e4 e5 2.Nf3"
        );
        assert_eq!(text.pages[3].text, "Chapter two\nLucena: build a bridge.");
        assert_eq!(
            text.outline,
            vec![
                outline_entry(1, 0, "Chapter 1"),
                outline_entry(1, 3, "Chapter 2")
            ]
        );
    }

    /// A page's content: lines of text in the font `F1`, each given by its left end, its baseline
    /// from the page's foot and its text.
    pub(crate) fn placed_lines(font_size: u32, lines: &[(f64, f64, &str)]) -> String {
        let mut ops = format!("BT /F1 {font_size} Tf ");
        for (x, y, line) in lines {
            ops.push_str(&format!("1 0 0 1 {x} {y} Tm ({line}) Tj "));
        }
        ops.push_str("ET");
        ops
    }

    fn text_of_page(lines: &[(f64, f64, &str)]) -> String {
        text_of_page_in(11, lines)
    }

    fn text_of_page_in(font_size: u32, lines: &[(f64, f64, &str)]) -> String {
        let content = placed_lines(font_size, lines);
        let pdf = test_pdf(&[TestPage::Content(&content)], &[], false);
        extract_pdf_text(pdf, 1).unwrap().pages.remove(0).text
    }

    /// Rows of cells, 14 pt apart from `top` down, each cell at the left end of its column.
    fn rows_at<'a>(top: f64, columns: &[f64], rows: &[&[&'a str]]) -> Vec<(f64, f64, &'a str)> {
        let mut lines = Vec::new();
        for (index, row) in rows.iter().enumerate() {
            let y = top - 14.0 * index as f64;
            let cells = columns
                .iter()
                .zip(*row)
                .filter(|(_, cell)| !cell.is_empty());
            lines.extend(cells.map(|(&x, &cell)| (x, y, cell)));
        }
        lines
    }

    fn column(rows: &[&[&str]], index: usize) -> String {
        let cells: Vec<&str> = rows.iter().map(|row| row[index]).collect();
        cells.join("\n").trim().to_owned()
    }

    const TWO_COLUMNS: &[&[&str]] = &[
        &[
            "White has a clear plan on the",
            "The rook belongs behind the",
        ],
        &[
            "queenside, where the pawns are",
            "passed pawn, whether it is your",
        ],
        &[
            "fixed on light squares and the",
            "own or that of the opponent.",
        ],
        &[
            "bishop has nothing to do. Black",
            "From there it supports every",
        ],
        &["waits.", "step."],
    ];

    #[test]
    fn a_page_set_in_columns_is_read_column_by_column() {
        let left = column(TWO_COLUMNS, 0);
        let right = column(TWO_COLUMNS, 1);
        let wide =
            "A heading or a sentence that runs over both columns of this page from side to side";

        // Full-width lines above, between and below keep their place.
        let mut page = vec![(60.0, 780.0, wide)];
        page.extend(rows_at(766.0, &[60.0, 320.0], TWO_COLUMNS));
        page.push((60.0, 696.0, wide));
        page.extend(rows_at(682.0, &[60.0, 320.0], TWO_COLUMNS));
        page.push((60.0, 612.0, wide));
        let columns = format!("{left}\n{right}");
        assert_eq!(
            text_of_page(&page),
            format!("{wide}\n{columns}\n{wide}\n{columns}\n{wide}")
        );

        // Too few lines to tell, also below columns.
        page.extend(rows_at(598.0, &[60.0, 320.0], &TWO_COLUMNS[..3]));
        let few: Vec<String> = TWO_COLUMNS[..3].iter().map(|row| row.join(" ")).collect();
        assert_eq!(
            text_of_page(&page),
            format!(
                "{wide}\n{columns}\n{wide}\n{columns}\n{wide}\n{}",
                few.join("\n")
            )
        );

        // Spaces drawn after a line, up to the other column, are no text.
        let padded: Vec<String> = TWO_COLUMNS
            .iter()
            .map(|row| format!("{}{}", row[0], " ".repeat(33)))
            .collect();
        let padded: Vec<[&str; 2]> = padded
            .iter()
            .zip(TWO_COLUMNS)
            .map(|(left, row)| [left.as_str(), row[1]])
            .collect();
        let padded: Vec<&[&str]> = padded.iter().map(|row| row.as_slice()).collect();
        assert_eq!(
            text_of_page(&rows_at(766.0, &[60.0, 320.0], &padded)),
            columns
        );

        // A column may hold a small table.
        let results: &[&[&str]] = &[
            &["Huber", "2210", "The rook belongs behind the"],
            &["Lang", "2105", "passed pawn, whether it is your"],
            &["Vogl", "1998", "own or that of the opponent."],
            &[
                "White has a clear plan on the",
                "",
                "From there it supports every",
            ],
            &[
                "queenside, where the pawns are",
                "",
                "step until it promotes, and the",
            ],
            &[
                "fixed on light squares and the",
                "",
                "king stays close to the pawns.",
            ],
            &[
                "bishop has nothing to do.",
                "",
                "Nothing else is needed here.",
            ],
        ];
        assert_eq!(
            text_of_page(&rows_at(766.0, &[60.0, 160.0, 320.0], results)),
            format!(
                "Huber 2210\nLang 2105\nVogl 1998\n{}\n{}",
                column(&results[3..], 0),
                column(results, 2)
            )
        );

        // One column may hold little but moves and a heading.
        let moves: &[&[&str]] = &[
            &["White has a clear plan on the", "24. Kg2 Rd8"],
            &["queenside, where the pawns are", "25. Rb1"],
            &[
                "fixed on light squares and the",
                "The end of the game was short",
            ],
            &["bishop has nothing to do. Black", "25... Rd2"],
            &["can only wait for the end, which", "26. Rb7 Kf8"],
            &["comes soon.", "27. a6"],
        ];
        assert_eq!(
            text_of_page(&rows_at(766.0, &[60.0, 320.0], moves)),
            format!("{}\n{}", column(moves, 0), column(moves, 1))
        );

        let three: &[&[&str]] = &[
            &[
                "White has a clear plan on the",
                "The rook belongs behind the",
                "Nothing is decided until both",
            ],
            &[
                "queenside, where the pawns are",
                "passed pawn, whether it is your",
                "queens are off, since a check",
            ],
            &[
                "fixed on light squares and the",
                "own or that of the opponent.",
                "may always come from the side",
            ],
            &[
                "bishop has nothing to do. Black",
                "From there it supports every",
                "or from behind and save the",
            ],
            &[
                "can only wait for the end.",
                "step until it promotes.",
                "half point in the end.",
            ],
        ];
        assert_eq!(
            text_of_page(&rows_at(766.0, &[30.0, 215.0, 400.0], three)),
            [0, 1, 2].map(|index| column(three, index)).join("\n")
        );

        // Text beside two columns of moves, and beside moves with a column between them that stands
        // on baselines of its own.
        let (text, sparse) = (column(moves, 0), column(moves, 1));
        let sparser = format!("{sparse}\n28. a7");
        for (second, shift) in [(&sparser, 0.0), (&text, 7.0)] {
            let mut page = Vec::new();
            for (x, top, body) in [
                (30.0, 766.0, &sparse),
                (215.0, 766.0 - shift, second),
                (400.0, 766.0, &text),
            ] {
                let rows = body.lines().enumerate();
                page.extend(rows.map(|(index, line)| (x, top - 14.0 * index as f64, line)));
            }
            assert_eq!(text_of_page(&page), format!("{sparse}\n{second}\n{text}"));
        }
    }

    #[test]
    fn the_rows_of_tables_and_move_lists_stay_whole() {
        let ratings: &[&[&str]] = &[
            &["Leela Chess Zero, policy net only", "2292", "2224", "88.6"],
            &["Leela Chess Zero, value net only", "2418", "2318", "95.9"],
            &["Leela Chess Zero, 400 simulations", "2858", "2620", "99.6"],
            &["Stockfish 16, 50 ms for each move", "2711", "2713", "99.8"],
            &[
                "Stockfish 16, 1.5 s for each board",
                "2935",
                "2940",
                "100.0",
            ],
            &["AlphaZero", "2470", "", ""],
        ];
        let names: &[&[&str]] = &[
            &[
                "Huber, Maximilian Alexander",
                "Schachclub Wolfratshausen 1948",
            ],
            &["Lang, Eva", "SC Tarrasch"],
            &["Baumgartner, Johann Georg", "Schachfreunde"],
            &["Vogl, Anna", "Schachklub Weilheim in Obb."],
            &["Schuster-Hofmann, Katharina", "SF Bad"],
            &["Kern, Paul", "Schachklub Garmisch-Partenk."],
            &["Roth, Uwe", "SC Penzberg"],
        ];
        let addresses: &[&[&str]] = &[
            &[
                "Schachclub Wolfratshausen 1948",
                "Verlag Kunst und Alltag, Baur",
            ],
            &["Sauerlacher Str.", "Poignring 24c"],
            &[
                "Vereinsheim, Eingang im Hof links",
                "82515 Wolfratshausen, Bayern",
            ],
            &["82515", "Germany"],
        ];
        let labels: &[&[&str]] = &[
            &[
                "Lucena",
                "The stronger side builds a bridge on the fourth rank.",
            ],
            &[
                "Philidor",
                "The weaker side holds the sixth rank with the rook.",
            ],
            &[
                "Vancura",
                "The rook attacks a rook pawn from the side of the board.",
            ],
            &[
                "Saavedra",
                "The pawn becomes a rook instead of a queen and wins.",
            ],
            &[
                "Tarrasch",
                "The rook belongs behind the pawn, your own or not.",
            ],
        ];
        let moves: &[&[&str]] = &[
            &["1. e4", "e5", "21. Re1", "Rd8"],
            &["2. Nf3", "Nc6", "22. Kf1", "Kf8"],
            &["3. Bb5", "a6", "23. Ke2", "Ke7"],
            &["4. Ba4", "Nf6", "24. Rd1", "Rxd1"],
            &["5. O-O", "Be7", "25. Kxd1", "Kd6"],
        ];
        // Too few lines to tell.
        let few = &TWO_COLUMNS[..3];
        for (columns, rows) in [
            (&[60.0, 320.0, 390.0, 460.0][..], ratings),
            (&[60.0, 320.0], names),
            (&[60.0, 320.0], addresses),
            (&[60.0, 220.0], labels),
            (&[60.0, 130.0, 320.0, 390.0], moves),
            (&[60.0, 320.0], few),
        ] {
            let expected: Vec<String> = rows
                .iter()
                .map(|row| {
                    row.join(" ")
                        .split_whitespace()
                        .collect::<Vec<_>>()
                        .join(" ")
                })
                .collect();
            assert_eq!(
                text_of_page(&rows_at(766.0, columns, rows)),
                expected.join("\n")
            );
        }
    }

    #[test]
    fn nested_entries_goto_actions_and_named_destinations_resolve_to_depth_three() {
        let pdf = test_pdf(
            &[
                TestPage::Lines(&["One"]),
                TestPage::Lines(&["Two"]),
                TestPage::Lines(&["Three"]),
            ],
            &[
                Entry {
                    title: "Part A",
                    target: Target::Page(0),
                    children: &[Entry {
                        title: "Chapter A1",
                        target: Target::GoTo(1),
                        children: &[Entry {
                            title: "Section A1a",
                            target: Target::Named("d2"),
                            children: &[at("Too deep", 1)],
                        }],
                    }],
                },
                Entry {
                    title: "Outside",
                    target: Target::Outside,
                    children: &[],
                },
                Entry {
                    title: "In the tree",
                    target: Target::NamedInTree("t1"),
                    children: &[],
                },
                Entry {
                    title: "Not in the tree",
                    target: Target::NamedInTree("missing"),
                    children: &[],
                },
                Entry {
                    title: "Not in Dests",
                    target: Target::Named("missing"),
                    children: &[],
                },
                at("Part B", 2),
            ],
            false,
        );
        let text = read_in_child(pdf).expect("read in the child");
        assert_eq!(
            text.outline,
            vec![
                outline_entry(1, 0, "Part A"),
                outline_entry(2, 1, "Chapter A1"),
                outline_entry(3, 2, "Section A1a"),
                outline_entry(1, 1, "In the tree"),
                outline_entry(1, 2, "Part B"),
            ],
            "document order; level 4, a destination outside the document and names not found \
             (the name tree's cycle bounded) are left out"
        );
    }

    #[test]
    fn an_outline_cycle_and_the_entry_bound_are_kept_in_the_child() {
        let pdf = test_pdf(
            &[TestPage::Lines(&["One"]), TestPage::Lines(&["Two"])],
            &[at("A", 0), at("B", 1)],
            true,
        );
        let text = read_in_child(pdf).expect("read in the child");
        assert!(text.outline.len() <= MAX_OUTLINE_ENTRIES);
        assert_eq!(text.outline[0], outline_entry(1, 0, "A"));
        assert_eq!(text.outline[1], outline_entry(1, 1, "B"));

        let titles: Vec<String> = (0..MAX_OUTLINE_ENTRIES + 5)
            .map(|i| format!("E{i}"))
            .collect();
        let entries: Vec<Entry<'_>> = titles.iter().map(|title| at(title, 0)).collect();
        let text = read_in_child(test_pdf(&[TestPage::Lines(&["One"])], &entries, false))
            .expect("read in the child");
        assert_eq!(text.outline.len(), MAX_OUTLINE_ENTRIES);
        assert_eq!(
            text.outline.last().unwrap().title,
            format!("E{}", MAX_OUTLINE_ENTRIES - 1)
        );
    }

    #[test]
    fn the_page_bound_cuts_in_the_child_and_drops_entries_beyond_the_read_pages() {
        // The bound the request names (MAX_PDF_PAGES in the product; 3 here, since an unoptimised
        // test build reads 3,000 pages in about the deadline): pages 4 and 5 are cut, and the
        // entry on page 4 is left out, not refused.
        let pdf = test_pdf(
            &[
                TestPage::Lines(&["First page"]),
                TestPage::Blank,
                TestPage::Lines(&["Third page"]),
                TestPage::Lines(&["Fourth page"]),
                TestPage::Blank,
            ],
            &[at("Beyond", 3), at("Start", 0), at("Third", 2)],
            false,
        );
        let text = read_pages_in_child(pdf.clone(), 3).expect("read in the child");
        assert_eq!(text.pages.len(), 3);
        assert!(text.cut);
        assert_eq!(
            text.outline,
            vec![outline_entry(1, 0, "Start"), outline_entry(1, 2, "Third")]
        );
        let whole = read_pages_in_child(pdf, 5).expect("read in the child");
        assert_eq!(whole.pages.len(), 5);
        assert!(!whole.cut);
        // A bound above MAX_PDF_PAGES is held to it; the child refuses a request of none.
        let mut request = Vec::new();
        request.extend_from_slice(&0u32.to_le_bytes());
        request.extend_from_slice(&1u32.to_le_bytes());
        request.push(b'x');
        assert!(read_text_request(&mut request.as_slice()).is_err());
        let mut request = Vec::new();
        request.extend_from_slice(&(MAX_PDF_PAGES as u32 + 1).to_le_bytes());
        request.extend_from_slice(&1u32.to_le_bytes());
        request.push(b'x');
        assert!(read_text_request(&mut request.as_slice()).is_err());
    }

    #[test]
    fn an_answer_at_the_full_page_and_entry_bounds_fits_the_output_bound_and_parses() {
        let text = PdfText {
            pages: (0..MAX_PDF_PAGES)
                .map(|_| PdfPage {
                    status: PageStatus::Blank,
                    text: String::new(),
                })
                .collect(),
            outline: (0..MAX_OUTLINE_ENTRIES)
                .map(|i| {
                    outline_entry(
                        1,
                        (i % MAX_PDF_PAGES) as u32,
                        &"t".repeat(MAX_OUTLINE_TITLE_BYTES),
                    )
                })
                .collect(),
            cut: true,
        };
        let mut buf = Vec::new();
        write_text_response(&mut buf, &text).unwrap();
        assert!(buf.len() <= MAX_TEXT_STDOUT_BYTES);
        assert_eq!(parse_text_response(&buf, MAX_PDF_PAGES), Some(text.clone()));
        // More pages than the request named are refused.
        assert_eq!(parse_text_response(&buf, MAX_PDF_PAGES - 1), None);
    }

    #[test]
    fn empty_damaged_and_password_protected_files_are_unreadable() {
        assert_eq!(
            read_in_child(Vec::new()),
            Err(CoachError::DocumentUnreadable)
        );
        assert_eq!(
            read_in_child(b"%PDF-1.4 this is not a pdf".to_vec()),
            Err(CoachError::DocumentUnreadable)
        );
        // Standard security handler whose empty user password does not open the file.
        let mut b = PdfBuilder::new();
        let catalog = b.add_object(b"<< /Type /Catalog /Pages 2 0 R >>".to_vec());
        b.add_object(b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_vec());
        b.add_object(b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>".to_vec());
        let encrypt = b.add_object(
            b"<< /Filter /Standard /V 1 /R 2 /O (12345678901234567890123456789012) \
              /U (12345678901234567890123456789012) /P -4 >>"
                .to_vec(),
        );
        assert_eq!(
            read_in_child(b.finish(catalog, Some(encrypt))),
            Err(CoachError::DocumentUnreadable)
        );
        // Every page's content stream fails to decode: the file is unreadable, not blank.
        assert_eq!(
            read_in_child(test_pdf(
                &[TestPage::Damaged, TestPage::Damaged],
                &[],
                false
            )),
            Err(CoachError::DocumentUnreadable)
        );
        // One such page among readable ones is an unreadable page.
        let text = read_in_child(test_pdf(
            &[TestPage::Lines(&["Readable"]), TestPage::Damaged],
            &[],
            false,
        ))
        .expect("read in the child");
        assert_eq!(statuses(&text), [PageStatus::Text, PageStatus::Unreadable]);
    }

    #[test]
    fn lines_spaces_and_paragraphs_follow_the_glyph_positions() {
        let pdf = test_pdf(
            &[TestPage::Content(
                "BT /F1 11 Tf 72 760 Td (left) Tj 40 0 Td (right) Tj ET \
                 BT /F1 11 Tf 72 740 Td (next line) Tj ET \
                 BT /F1 11 Tf 72 700 Td (after a gap) Tj ET \
                 BT /F1 11 Tf 72 690 Td (ab) Tj (cd) Tj ET \
                 BT /F1 11 Tf 0 1 -1 0 300 400 Tm (Rotated) Tj ET \
                 BT /F1 11 Tf -1 0 0 1 300 300 Tm (Mirrored) Tj ET \
                 BT /F1 11 Tf 72 2000 Td (Outside) Tj ET",
            )],
            &[],
            false,
        );
        let text = read_in_child(pdf).expect("read in the child");
        assert_eq!(
            text.pages[0].text, "left right\nnext line\n\nafter a gap\nabcd",
            "a gap becomes a space, touching glyphs stay one word, a wide line gap an empty line; \
             rotated, mirrored and off-page text is left out"
        );
    }

    #[test]
    fn a_letter_printed_again_in_its_place_is_read_once() {
        let pdf = test_pdf(
            &[
                // Filled and outlined, also with clipping: the library hands out each letter twice.
                TestPage::Content(
                    "BT /F1 18 Tf 2 Tr 72 760 Td (King safety) Tj ET \
                     BT /F1 18 Tf 6 Tr 72 720 Td (Bobby will) Tj ET",
                ),
                // The same text again 0.3 points to the right, and up and to the right.
                TestPage::Content(
                    "BT /F1 11 Tf 72 760 Td (King safety) Tj ET \
                     BT /F1 11 Tf 72.3 760 Td (King safety) Tj ET \
                     BT /F1 11 Tf 72 720 Td (ill will, 11.Bb5) Tj ET \
                     BT /F1 11 Tf 72.3 720.3 Td (ill will, 11.Bb5) Tj ET",
                ),
                // Outlined alone and invisible (the text under a scan) are read; double letters stay.
                TestPage::Content(
                    "BT /F1 11 Tf 1 Tr 72 760 Td (Outlined) Tj ET \
                     BT /F1 11 Tf 3 Tr 72 720 Td (Invisible) Tj ET \
                     BT /F1 11 Tf 0 Tr 72 680 Td (Bobby: ill will, 11.Bb5 ... 0-0) Tj ET",
                ),
            ],
            &[],
            false,
        );
        let text = read_in_child(pdf).expect("read in the child");
        let pages: Vec<&str> = text.pages.iter().map(|page| page.text.as_str()).collect();
        assert_eq!(
            pages,
            [
                "King safety\n\nBobby will",
                "King safety\n\nill will, 11.Bb5",
                "Outlined\n\nInvisible\n\nBobby: ill will, 11.Bb5 ... 0-0",
            ]
        );
    }

    #[test]
    fn only_a_letter_within_a_tenth_of_the_font_size_is_a_copy() {
        for size in [11, 24] {
            // Offsets in shares of the font size: to the right and up.
            let read = |offsets: &[(f64, f64)]| {
                let lines: Vec<_> = offsets
                    .iter()
                    .map(|(right, up)| {
                        let size = f64::from(size);
                        (72.0 + size * right, 700.0 + size * up, "l")
                    })
                    .collect();
                text_of_page_in(size, &lines)
            };
            assert_eq!(read(&[(0.0, 0.0), (0.08, 0.0)]), "l", "{size}");
            assert_eq!(read(&[(0.0, 0.0), (0.0, 0.08)]), "l", "{size}");
            // Two narrow letters, and one above the other.
            assert_eq!(read(&[(0.0, 0.0), (0.13, 0.0)]), "ll", "{size}");
            assert_eq!(read(&[(0.0, 0.0), (0.01, 0.2)]), "ll", "{size}");
            // Two letters close together, both printed again: the first copy stands near the second.
            let both_again = [(0.0, 0.0), (0.06, 0.0), (0.15, 0.0), (0.21, 0.0)];
            assert_eq!(read(&both_again), "ll", "{size}");
        }
    }

    #[test]
    fn a_page_is_unreadable_above_thirty_percent_of_glyphs_without_text() {
        let pdf = test_pdf(
            &[
                // 7 of 10 glyphs carry text: 30 % without, still readable.
                TestPage::Content("BT /F1 11 Tf 72 760 Td (abcdefg) Tj /F2 11 Tf (AAA) Tj ET"),
                // 7 of 11: 36 % without.
                TestPage::Content("BT /F1 11 Tf 72 760 Td (abcdefg) Tj /F2 11 Tf (AAAA) Tj ET"),
                // White space only over a picture: a scanned page, not a blank one.
                TestPage::Content(
                    "q 595 0 0 842 0 0 cm /Im1 Do Q BT /F1 11 Tf 72 760 Td ( ) Tj ET",
                ),
                // White space only: blank.
                TestPage::Content("BT /F1 11 Tf 72 760 Td ( ) Tj ET"),
            ],
            &[],
            false,
        );
        let text = read_in_child(pdf).expect("read in the child");
        assert_eq!(
            statuses(&text),
            [
                PageStatus::Text,
                PageStatus::Unreadable,
                PageStatus::Unreadable,
                PageStatus::Blank
            ]
        );
        assert!(text.pages[0].text.starts_with("abcdefg"));
        assert_eq!(text.pages[0].text.matches('\u{FFFD}').count(), 3);
    }

    #[test]
    fn the_text_bound_cuts_at_a_line_end_and_adds_no_empty_page() {
        let text_page = |text: &str| PdfPage {
            status: PageStatus::Text,
            text: text.into(),
        };
        let mut out = PdfText {
            pages: Vec::new(),
            outline: Vec::new(),
            cut: false,
        };
        let mut used = 0;
        assert!(keep_page(&mut out, &mut used, text_page("aaaa\nbb"), 12));
        assert!(!keep_page(&mut out, &mut used, text_page("cc\ndddd"), 12));
        assert!(out.cut);
        assert_eq!(out.pages.len(), 2);
        assert_eq!(
            out.pages[1].text, "cc",
            "cut at the line end within the bound"
        );
        assert_eq!(used, 9);

        let mut out = PdfText {
            pages: Vec::new(),
            outline: Vec::new(),
            cut: false,
        };
        let mut used = 0;
        assert!(keep_page(
            &mut out,
            &mut used,
            text_page("aaaaaaaaaaaa"),
            12
        ));
        assert!(!keep_page(&mut out, &mut used, text_page("more"), 12));
        assert!(out.cut);
        assert_eq!(
            out.pages.len(),
            1,
            "a page of which nothing is left is not added"
        );
    }

    #[test]
    fn the_deadline_answers_too_large_and_a_cancellation_kills_the_child_at_once() {
        let pdf = test_pdf(&[TestPage::Lines(&["x"])], &[], false);
        let started = std::time::Instant::now();
        assert_eq!(
            read_pdf_text_with(
                &test_helper_spec("hang"),
                pdf.clone(),
                MAX_PDF_PAGES,
                Duration::from_millis(300),
                &CancellationToken::new()
            ),
            Err(CoachError::DocumentTooLarge)
        );
        assert!(started.elapsed() < Duration::from_secs(20));

        let cancellation = CancellationToken::new();
        let trigger = cancellation.clone();
        let canceller = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(300));
            trigger.cancel();
        });
        let started = std::time::Instant::now();
        assert_eq!(
            read_pdf_text_with(
                &test_helper_spec("hang"),
                pdf.clone(),
                MAX_PDF_PAGES,
                PDF_TEXT_DEADLINE,
                &cancellation
            ),
            Err(CoachError::Cancelled)
        );
        // Well before the deadline and the hanging child's own 30 s: the child was killed.
        assert!(
            started.elapsed() < Duration::from_secs(10),
            "{:?}",
            started.elapsed()
        );
        canceller.join().unwrap();
        // Cancelled before the call: no child starts (a spawn of this missing executable would
        // answer DocumentUnreadable).
        let missing = HelperCommandSpec {
            exe: std::env::temp_dir().join("chessriddle-no-such-helper"),
            args: Vec::new(),
            extra_env: Vec::new(),
        };
        assert_eq!(
            read_pdf_text_with(
                &missing,
                pdf.clone(),
                MAX_PDF_PAGES,
                PDF_TEXT_DEADLINE,
                &cancellation
            ),
            Err(CoachError::Cancelled)
        );
        assert_eq!(
            read_pdf_text_with(
                &missing,
                pdf,
                MAX_PDF_PAGES,
                PDF_TEXT_DEADLINE,
                &CancellationToken::new()
            ),
            Err(CoachError::DocumentUnreadable)
        );
    }

    #[test]
    fn the_helper_failures_map_to_the_closed_errors() {
        assert_eq!(
            map_helper_failure(HelperFailure::Deadline),
            CoachError::DocumentTooLarge
        );
        assert_eq!(
            map_helper_failure(HelperFailure::ExitStatus {
                code: Some(-1_073_741_801),
                signal: None
            }),
            CoachError::DocumentTooLarge,
            "a memory-cap abort on Windows is an exit code"
        );
        assert_eq!(
            map_helper_failure(HelperFailure::ExitStatus {
                code: None,
                signal: Some(6)
            }),
            CoachError::DocumentTooLarge
        );
        for failure in [
            HelperFailure::DecodeFailure,
            HelperFailure::MalformedOutput,
            HelperFailure::LimitSetupFailed,
            HelperFailure::SpawnFailed {
                stage: "spawn",
                kind: None,
            },
        ] {
            assert_eq!(map_helper_failure(failure), CoachError::DocumentUnreadable);
        }
        assert_eq!(
            map_helper_failure(HelperFailure::Cancelled),
            CoachError::Cancelled
        );
    }

    #[test]
    fn the_answer_is_checked_against_every_bound() {
        let text = PdfText {
            pages: vec![
                PdfPage {
                    status: PageStatus::Text,
                    text: "ä line".into(),
                },
                PdfPage {
                    status: PageStatus::Blank,
                    text: String::new(),
                },
            ],
            outline: vec![outline_entry(2, 1, "Zwei")],
            cut: false,
        };
        let mut buf = Vec::new();
        write_text_response(&mut buf, &text).unwrap();
        assert_eq!(parse_text_response(&buf, MAX_PDF_PAGES), Some(text));
        assert_eq!(
            parse_text_response(&buf[..buf.len() - 1], MAX_PDF_PAGES),
            None
        );
        let mut longer = buf.clone();
        longer.push(0);
        assert_eq!(parse_text_response(&longer, MAX_PDF_PAGES), None);
        let mut bad = PdfText {
            pages: vec![PdfPage {
                status: PageStatus::Text,
                text: "x".into(),
            }],
            outline: vec![outline_entry(1, 1, "t")],
            cut: false,
        };
        buf.clear();
        write_text_response(&mut buf, &bad).unwrap();
        assert_eq!(
            parse_text_response(&buf, MAX_PDF_PAGES),
            None,
            "an entry on a page not read"
        );
        bad.outline[0] = outline_entry(4, 0, "t");
        buf.clear();
        write_text_response(&mut buf, &bad).unwrap();
        assert_eq!(
            parse_text_response(&buf, MAX_PDF_PAGES),
            None,
            "an entry below the depth bound"
        );
    }

    #[test]
    fn titles_in_utf16_and_pdfdoc_encoding_are_decoded() {
        assert_eq!(
            pdf_text_string(b"\xFE\xFF\x00K\x00\xF6\x00n\x00i\x00g"),
            "König"
        );
        assert_eq!(pdf_text_string(b"Caf\xe9"), "Café");
        assert_eq!(pdf_text_string(b"a\x07b"), "a b");
    }
}
