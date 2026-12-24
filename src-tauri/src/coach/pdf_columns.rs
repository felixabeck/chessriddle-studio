//! The reading order of a PDF page set in columns: which glyphs are read before which.
//!
//! The gap between two columns looks like the gap of a table or a move list. The text beside it
//! tells them apart: columns are wide, their rows are not made of cells, and at least one of them is
//! running text, whose lines mostly fill it. The other may hold a diagram, moves and headings.
//! Measured on a chess book and its solutions booklet (328 pages in one and two columns), on papers
//! in one and two columns with tables, and on tables made with Excel and Word.

use super::pdf_text::{glyph_rows, GlyphRow, PlacedGlyph};

/// A gap between two columns is at least this many font sizes wide.
const MIN_GUTTER_SIZES: f64 = 0.8;
/// A column is at least this many font sizes wide; the cells of most tables are narrower.
const MIN_COLUMN_SIZES: f64 = 12.0;
/// Fewest lines of a column.
const MIN_COLUMN_LINES: usize = 4;
/// A line is full when its text covers this share of its column's width without a gap of
/// [`MIN_GUTTER_SIZES`].
const FULL_LINE_SHARE: f64 = 0.75;
/// Fewest full lines in two columns together.
const MIN_FULL_LINES: usize = 5;
/// Places across a part of a page at which a gap is looked for.
const GUTTER_STEPS: usize = 400;
/// How often a part of a page is divided again: enough for four columns.
const MAX_DIVISIONS: usize = 3;

/// The left and right end of a stretch of glyphs.
type Span = (f64, f64);

/// The rows of a page in the order they are read. What is not set in columns is read from top to
/// bottom.
pub(super) fn reading_order(glyphs: Vec<PlacedGlyph>) -> Vec<GlyphRow> {
    let mut order = Vec::new();
    divide(glyph_rows(glyphs), MAX_DIVISIONS, &mut order);
    order
}

/// Looks for the gap that the most rows leave free. A run of rows that no glyph crosses there is
/// read column by column when it is set in columns.
fn divide(rows: Vec<GlyphRow>, divisions: usize, order: &mut Vec<GlyphRow>) {
    if divisions == 0 {
        order.extend(rows);
        return;
    }
    let lines: Vec<Vec<Span>> = rows.iter().map(ink_spans).collect();
    let Some(gutter) = find_gutter(&lines) else {
        order.extend(rows);
        return;
    };
    let mut rest = rows.into_iter();
    for run in lines.chunk_by(|a, b| is_crossed(a, gutter) == is_crossed(b, gutter)) {
        let rows: Vec<GlyphRow> = rest.by_ref().take(run.len()).collect();
        let min_width = MIN_COLUMN_SIZES * median_size(&rows);
        let is_columns = !is_crossed(&run[0], gutter)
            && Column::beside(run, gutter, min_width, divisions - 1).is_some();
        if !is_columns {
            order.extend(rows);
            continue;
        }
        let (left, right): (Vec<_>, Vec<_>) = rows
            .into_iter()
            .flat_map(|row| row.glyphs)
            .partition(|glyph| glyph.x < gutter);
        for side in [left, right] {
            divide(glyph_rows(side), divisions - 1, order);
        }
    }
}

fn is_crossed(spans: &[Span], x: f64) -> bool {
    spans.iter().any(|&(start, end)| start <= x && x <= end)
}

/// The stretches of a row's glyphs from left to right, divided where a gap is wide enough to lie
/// between columns. White space does not fill a gap, wherever it was drawn.
fn ink_spans(row: &GlyphRow) -> Vec<Span> {
    let mut ink: Vec<Span> = row
        .glyphs
        .iter()
        .filter(|glyph| !glyph.is_blank())
        .map(|glyph| (glyph.x, glyph.end_x))
        .collect();
    ink.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut spans: Vec<Span> = Vec::new();
    for (start, end) in ink {
        match spans.last_mut() {
            Some(last) if start - last.1 < MIN_GUTTER_SIZES * row.size => last.1 = last.1.max(end),
            _ => spans.push((start, end)),
        }
    }
    spans
}

/// The left end of the first and the right end of the last stretch.
fn extent<'a>(spans: impl Iterator<Item = &'a Span>) -> Option<Span> {
    spans.copied().reduce(|a, b| (a.0.min(b.0), a.1.max(b.1)))
}

/// The middle of the first gap that the most lines leave free with text on both sides of it, if these
/// are enough lines for two columns. The columns need not share their baselines, so each side is
/// counted alone. A place inside a column between two others then counts like a gap, but a whole
/// column crosses it; a heading or a page number may cross a gap.
fn find_gutter(lines: &[Vec<Span>]) -> Option<f64> {
    let (start, end) = extent(lines.iter().flatten())?;
    let place = |step: usize| start + (end - start) * step as f64 / GUTTER_STEPS as f64;
    // Per place: the lines on the side with fewer of them, and all lines that do not cross it.
    let counts: Vec<(usize, usize)> = (0..=GUTTER_STEPS)
        .map(|step| {
            let x = place(step);
            let (mut left, mut right, mut free) = (0, 0, 0);
            for line in lines.iter().filter(|line| !is_crossed(line, x)) {
                left += usize::from(line.first().is_some_and(|span| span.1 < x));
                right += usize::from(line.last().is_some_and(|span| x < span.0));
                free += 1;
            }
            (left.min(right), free)
        })
        .collect();
    let (most, freest) = counts.iter().copied().max()?;
    if most < MIN_COLUMN_LINES {
        return None;
    }
    let is_gap =
        |&(beside, free): &(usize, usize)| beside == most && free + MIN_COLUMN_LINES > freest;
    let first = counts.iter().position(is_gap)?;
    let steps = counts[first..]
        .iter()
        .take_while(|count| is_gap(count))
        .count();
    Some((place(first) + place(first + steps - 1)) / 2.0)
}

/// The median font size of the rows, which a heading among them does not change.
fn median_size(rows: &[GlyphRow]) -> f64 {
    let mut sizes: Vec<f64> = rows.iter().map(|row| row.size).collect();
    sizes.sort_by(f64::total_cmp);
    sizes.get(sizes.len() / 2).copied().unwrap_or_default()
}

/// A column, or several beside each other.
struct Column {
    full_lines: usize,
    /// Whether at least half of the lines are full, in one of the columns if there are several.
    is_running_text: bool,
}

impl Column {
    /// The text on one side of a gap: several columns if it is set in them, otherwise one, or `None`
    /// when it is no column: too few lines, too narrow, or at least half of its lines are cells.
    fn of(lines: &[Vec<Span>], min_width: f64, divisions: usize) -> Option<Self> {
        let (start, end) = extent(lines.iter().flatten())?;
        let width = end - start;
        if lines.len() < MIN_COLUMN_LINES || width < min_width {
            return None;
        }
        let columns = divisions
            .checked_sub(1)
            .and_then(|divisions| Self::beside(lines, find_gutter(lines)?, min_width, divisions));
        if columns.is_some() {
            return columns;
        }
        let of_cells = lines.iter().filter(|line| line.len() > 1).count();
        if of_cells * 2 >= lines.len() {
            return None;
        }
        let is_full = |line: &&Vec<Span>| {
            line.iter()
                .any(|(start, end)| end - start >= FULL_LINE_SHARE * width)
        };
        let full_lines = lines.iter().filter(is_full).count();
        Some(Self {
            full_lines,
            is_running_text: full_lines * 2 >= lines.len(),
        })
    }

    /// The columns on both sides of the gap at `gutter`, or `None` when they are none.
    fn beside(lines: &[Vec<Span>], gutter: f64, min_width: f64, divisions: usize) -> Option<Self> {
        let side = |is_left: bool| {
            let on_side = |span: &&Span| (span.1 < gutter) == is_left;
            let lines: Vec<Vec<Span>> = lines
                .iter()
                .filter(|line| !is_crossed(line, gutter))
                .map(|line| line.iter().filter(on_side).copied().collect())
                .filter(|line: &Vec<Span>| !line.is_empty())
                .collect();
            Self::of(&lines, min_width, divisions)
        };
        let (left, right) = (side(true)?, side(false)?);
        let both = Self {
            full_lines: left.full_lines + right.full_lines,
            is_running_text: left.is_running_text || right.is_running_text,
        };
        (both.full_lines >= MIN_FULL_LINES && both.is_running_text).then_some(both)
    }
}
