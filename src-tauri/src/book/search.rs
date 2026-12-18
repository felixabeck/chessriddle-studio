//! Finds a text on the pages of a book. Runs only in the helper child ([`super::helper`]).
//!
//! The match ignores case, takes any white space and a line's end as one space, reads the printed
//! ligatures as their letters, and takes the hyphen at a line's end as there or not, because only
//! the reader knows whether the word has one ("end-game" or "endgame").

use hayro::{hayro_interpret::InterpreterCache, hayro_syntax::Pdf};

use super::{page_units, BookHit, BookSearch, PageBox};
use crate::coach::{
    pdf_text::{read_page_lines, TextLine},
    scoresheet_pdf::validate_page_contents,
};

/// Fewest and most characters of a query.
pub(crate) const MIN_QUERY_CHARS: usize = 2;
pub(crate) const MAX_QUERY_CHARS: usize = 100;
/// Most hits answered; the answer says when there are more.
pub(crate) const MAX_HITS: usize = 200;
/// Most boxes of one hit, which is one per line it runs over.
pub(crate) const MAX_HIT_AREAS: usize = 8;
/// A line's box above and below its baseline, as shares of its font size.
const ASCENT: f64 = 0.85;
const DESCENT: f64 = 0.25;

/// The query as it is matched, or `None` when it is too short or too long.
pub(crate) fn checked_query(query: &str) -> Option<String> {
    let query = query.split_whitespace().collect::<Vec<_>>().join(" ");
    (MIN_QUERY_CHARS..=MAX_QUERY_CHARS)
        .contains(&query.chars().count())
        .then_some(query)
}

fn is_hyphen(ch: char) -> bool {
    matches!(ch, '-' | '\u{00AD}' | '\u{2010}' | '\u{2011}')
}

/// A character as it is compared: lower case, a ligature as its letters, every hyphen alike.
fn folded(ch: char) -> impl Iterator<Item = char> {
    let letters = match ch {
        '\u{FB00}' => "ff",
        '\u{FB01}' => "fi",
        '\u{FB02}' => "fl",
        '\u{FB03}' => "ffi",
        '\u{FB04}' => "ffl",
        _ => "",
    };
    let single = letters
        .is_empty()
        .then_some(if is_hyphen(ch) { '-' } else { ch });
    letters
        .chars()
        .chain(single.into_iter().flat_map(char::to_lowercase))
}

/// One compared character and where it stands: its line and its place in the line.
struct Place {
    ch: char,
    line: usize,
    at: usize,
    /// A hyphen at a line's end, which a query may leave out.
    optional: bool,
}

/// The page as one run of compared characters.
fn places(lines: &[TextLine]) -> Vec<Place> {
    let mut out: Vec<Place> = Vec::new();
    for (line, text) in lines.iter().enumerate() {
        let last = text.chars.len().saturating_sub(1);
        // A word divided at the line's end goes on at once in the next line.
        let divided = line + 1 < lines.len()
            && last > 0
            && is_hyphen(text.chars[last].ch)
            && text.chars[last - 1].ch.is_alphabetic();
        for (at, char) in text.chars.iter().enumerate() {
            out.extend(folded(char.ch).map(|ch| Place {
                ch,
                line,
                at,
                optional: divided && at == last,
            }));
        }
        if !divided && line + 1 < lines.len() {
            out.push(Place {
                ch: ' ',
                line,
                at: last,
                optional: false,
            });
        }
    }
    out
}

/// Where a match of `query` that starts at `start` ends (exclusive).
fn match_end(places: &[Place], start: usize, query: &[char]) -> Option<usize> {
    let mut at = start;
    for (index, wanted) in query.iter().enumerate() {
        let mut place = places.get(at)?;
        if place.ch != *wanted && place.optional && index > 0 {
            at += 1;
            place = places.get(at)?;
        }
        if place.ch != *wanted {
            return None;
        }
        at += 1;
    }
    Some(at)
}

/// The boxes of a match, one per line.
fn areas(lines: &[TextLine], matched: &[Place], page: (f64, f64)) -> Vec<PageBox> {
    matched
        .chunk_by(|a, b| a.line == b.line)
        .take(MAX_HIT_AREAS)
        .filter_map(|places| {
            let line = &lines[places.first()?.line];
            let spans = places.iter().map(|place| &line.chars[place.at]);
            let x0 = spans
                .clone()
                .map(|char| char.x)
                .fold(f64::INFINITY, f64::min);
            let x1 = spans
                .map(|char| char.end_x)
                .fold(f64::NEG_INFINITY, f64::max);
            let area = PageBox {
                x0: page_units(x0, page.0),
                y0: page_units(line.y - ASCENT * line.size, page.1),
                x1: page_units(x1, page.0),
                y1: page_units(line.y + DESCENT * line.size, page.1),
            };
            area.is_valid().then_some(area)
        })
        .collect()
}

/// Every place `query` (checked by [`checked_query`]) stands in the book, in page order. A book of
/// which no page decodes fails: it is damaged, not a scan without text.
pub(crate) fn search(pdf: &Pdf, query: &str) -> Result<BookSearch, ()> {
    let query: Vec<char> = query.chars().flat_map(folded).collect();
    let mut found = BookSearch {
        hits: Vec::new(),
        more: false,
        has_text: false,
    };
    let cache = InterpreterCache::new();
    let mut decoded = false;
    for (number, page) in (1u32..).zip(pdf.pages().iter()) {
        if validate_page_contents(page).is_err() {
            continue;
        }
        decoded = true;
        let Ok(lines) = read_page_lines(page, &cache) else {
            continue;
        };
        found.has_text = true;
        let (width, height) = page.render_dimensions();
        let size = (f64::from(width), f64::from(height));
        let places = places(&lines);
        let mut at = 0;
        while at < places.len() {
            let Some(end) = match_end(&places, at, &query) else {
                at += 1;
                continue;
            };
            if found.hits.len() == MAX_HITS {
                found.more = true;
                return Ok(found);
            }
            found.hits.push(BookHit {
                page: number,
                areas: areas(&lines, &places[at..end], size),
            });
            at = end;
        }
    }
    decoded.then_some(found).ok_or(())
}
