//! A document attached to a training material, cut into parts with a table of contents (F2 to F5).
//! Nothing here touches the store ([`super::material_file`]) or a path.
//!
//! A text or Word file starts a part at each heading, a PGN file at each game and a PDF at each page
//! its outline names; what has no headings or outline is packed into whole lines or pages.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use specta::Type;
use tokio_util::sync::CancellationToken;

use super::{
    document_pictures::{read_pictures, DocumentPicture},
    document_text::{
        cut_at_line_end, docx_content, text_from_plain, DocumentKind, PickedFile,
        MAX_MATERIAL_TEXT_BYTES,
    },
    error::CoachError,
    note_import::markers_kept,
    pdf_text::{read_pdf_text_in_helper, PageStatus, PdfText},
    scoresheet_photo::MAX_OUTPUT_JPEG_BYTES,
};
use crate::infra::{
    capped_grants::saturating_u32,
    validation::{validate_image_data_url, RasterFormat},
};

/// The text of one part, so a part with its frame fits the 24 KiB bound of a tool result.
pub(crate) const MAX_MATERIAL_PART_BYTES: usize = 16 * 1024;
/// Parts of one material; when the heading rule gives more, the level bound drops.
pub(crate) const MAX_MATERIAL_PARTS: usize = 2_000;
/// Games of one PGN file; the rest is cut.
const MAX_MATERIAL_GAMES: usize = 2_000;
/// Characters of a part's label.
const MAX_PART_LABEL_CHARS: usize = 120;
/// The deepest heading level that starts a part.
const MAX_PART_HEADING_LEVEL: u8 = 3;
/// A PDF yields "no text" when fewer characters than this were read in all (F4).
const MIN_PDF_TEXT_CHARS: usize = 200;
/// A PDF yields "no text" when more than this share of its pages that are not blank are not
/// readable (80 %, F4).
const MAX_UNREADABLE_PAGE_PERCENT: usize = 80;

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
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::Text => "text",
            Self::Word => "word",
            Self::Pdf => "pdf",
            Self::Pgn => "pgn",
        }
    }

    pub(super) fn parse(raw: &str) -> Option<Self> {
        match raw {
            "text" => Some(Self::Text),
            "word" => Some(Self::Word),
            "pdf" => Some(Self::Pdf),
            "pgn" => Some(Self::Pgn),
            _ => None,
        }
    }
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
    pub(super) fn text_bytes(&self) -> usize {
        self.parts.iter().map(|part| part.text.len()).sum()
    }

    pub(super) fn picture_bytes(&self) -> usize {
        self.pictures.iter().flatten().map(Vec::len).sum()
    }

    pub(super) fn kept_pictures(&self) -> u32 {
        saturating_u32(self.pictures.iter().flatten().count())
    }
}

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

/// A label: one line, control characters removed, white space joined, at most
/// [`MAX_PART_LABEL_CHARS`] characters; `None` when nothing is left.
fn part_label(raw: &str) -> Option<String> {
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
fn parts_from_pgn(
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
fn parts_from_pdf(pdf: &PdfText) -> Result<MaterialText, CoachError> {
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

#[cfg(test)]
pub(crate) mod tests {
    use std::io::Write as _;

    use super::*;
    use crate::coach::pdf_text::{
        tests::{at, read_in_child, test_pdf, TestPage},
        PdfOutlineEntry, PdfPage,
    };

    /// The whole text of a file, as the editor joins it.
    pub(crate) fn text_of(parts: &[MaterialPart]) -> String {
        let mut text = String::new();
        for (index, part) in parts.iter().enumerate() {
            text.push_str(&part.text);
            if index + 1 < parts.len() && !part.line_continues {
                text.push('\n');
            }
        }
        text
    }

    /// A text of `parts` short chapters.
    pub(crate) fn sample(parts: usize) -> MaterialText {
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

    #[test]
    fn every_file_kind_reads_back_from_its_stored_name() {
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

    pub(crate) fn picked(kind: DocumentKind, bytes: Vec<u8>) -> PickedFile {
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

    // --- PDF (F4, F5) ---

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
}
