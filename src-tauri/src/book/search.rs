//! Finds a text on the pages of a book. Runs only in the helper child ([`super::helper`]).
//!
//! Letters are compared as in the Coach's searches ([`fold_character`]): without regard to case,
//! accents and apostrophes, a printed ligature as its letters. Every other sign counts as written,
//! because in a chess book it carries meaning (`1.e4`, `Nf3+`, `0-0`); the dashes are all alike,
//! and a space in the query also finds one. White space and a line's end are one space. The hyphen
//! at a line's end counts as there or not, because only the reader knows whether the word has one
//! ("end-game" or "endgame").

use hayro::{hayro_interpret::InterpreterCache, hayro_syntax::Pdf};

use super::{page_units, BookHit, BookSearch, PageBox};
use crate::{
    coach::{
        pdf_text::{read_page_lines, PageStatus, TextLine},
        scoresheet_pdf::validate_page_contents,
    },
    db::same_game::{fold_character, is_apostrophe},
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

fn is_dash(ch: char) -> bool {
    is_hyphen(ch) || matches!(ch, '\u{2012}'..='\u{2015}' | '\u{2212}')
}

/// Gives `push` what a character of the query or the page is compared as; nothing for an apostrophe.
fn compared(ch: char, mut push: impl FnMut(char)) {
    if is_apostrophe(ch) {
        return;
    }
    fold_character(ch, |ch| {
        push(if ch.is_whitespace() {
            ' '
        } else if is_dash(ch) {
            '-'
        } else {
            ch
        });
    });
}

/// The characters of a query as they are compared, with single spaces and none at the ends; none
/// at all for a query of apostrophes alone, which finds nothing.
fn compared_query(query: &str) -> Vec<char> {
    let mut text = String::new();
    for ch in query.chars() {
        compared(ch, |ch| text.push(ch));
    }
    let words: Vec<&str> = text.split_whitespace().collect();
    words.join(" ").chars().collect()
}

/// One compared character and where it stands: its line and its place in the line.
struct Place {
    ch: char,
    line: usize,
    at: usize,
    /// A hyphen at a line's end, which a query may leave out.
    optional: bool,
}

impl Place {
    fn is(&self, wanted: char) -> bool {
        self.ch == wanted || (wanted == ' ' && self.ch == '-')
    }
}

/// Adds a place, but no second space after a space: an apostrophe between two is dropped.
fn push_place(places: &mut Vec<Place>, place: Place) {
    if place.ch != ' ' || places.last().is_none_or(|last| last.ch != ' ') {
        places.push(place);
    }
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
            compared(char.ch, |ch| {
                let optional = divided && at == last;
                push_place(
                    &mut out,
                    Place {
                        ch,
                        line,
                        at,
                        optional,
                    },
                );
            });
        }
        if !divided && line + 1 < lines.len() {
            push_place(
                &mut out,
                Place {
                    ch: ' ',
                    line,
                    at: last,
                    optional: false,
                },
            );
        }
    }
    out
}

/// Where a match of `query` that starts at `start` ends (exclusive).
fn match_end(places: &[Place], start: usize, query: &[char]) -> Option<usize> {
    let mut at = start;
    for (index, wanted) in query.iter().enumerate() {
        let mut place = places.get(at)?;
        if !place.is(*wanted) && place.optional && index > 0 {
            at += 1;
            place = places.get(at)?;
        }
        if !place.is(*wanted) {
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

/// Every match of `query` on a page of `lines`, as the boxes it covers.
fn page_matches<'a>(
    lines: &'a [TextLine],
    query: &'a [char],
    page: (f64, f64),
) -> impl Iterator<Item = Vec<PageBox>> + 'a {
    let places = places(lines);
    let mut at = 0;
    std::iter::from_fn(move || {
        while !query.is_empty() && at < places.len() {
            let start = at;
            if let Some(end) = match_end(&places, start, query) {
                at = end;
                return Some(areas(lines, &places[start..end], page));
            }
            at += 1;
        }
        None
    })
}

/// The places `query` (checked by [`checked_query`]) stands at in the book, read from the 1-based
/// page `from` to the end and then from the front, so a cut at [`MAX_HITS`] keeps the ones the
/// player reads next. A book of which no page decodes fails: it is damaged, not a scan without
/// text. Every page is read even after the cut, because the answer counts the ones without text.
pub(crate) fn search(pdf: &Pdf, query: &str, from: u32) -> Result<BookSearch, ()> {
    let query = compared_query(query);
    let mut found = BookSearch {
        hits: Vec::new(),
        more: false,
        has_text: false,
        unsearched_pages: 0,
    };
    let cache = InterpreterCache::new();
    let mut decoded = false;
    let before = usize::try_from(from)
        .map_err(drop)?
        .checked_sub(1)
        .ok_or(())?;
    let numbered: Vec<_> = (1u32..).zip(pdf.pages().iter()).collect();
    let (front, rest) = numbered.split_at_checked(before).ok_or(())?;
    if rest.is_empty() {
        return Err(());
    }
    for &(number, page) in rest.iter().chain(front) {
        if validate_page_contents(page).is_err() {
            found.unsearched_pages += 1;
            continue;
        }
        decoded = true;
        let lines = match read_page_lines(page, &cache) {
            Ok(lines) => lines,
            Err(PageStatus::Blank) => continue,
            Err(_) => {
                found.unsearched_pages += 1;
                continue;
            }
        };
        found.has_text = true;
        if found.more {
            continue;
        }
        let (width, height) = page.render_dimensions();
        for areas in page_matches(&lines, &query, (f64::from(width), f64::from(height))) {
            if found.hits.len() == MAX_HITS {
                found.more = true;
                break;
            }
            found.hits.push(BookHit {
                page: number,
                areas,
            });
        }
    }
    if !found.more {
        found.hits.sort_by_key(|hit| hit.page);
    }
    decoded.then_some(found).ok_or(())
}
