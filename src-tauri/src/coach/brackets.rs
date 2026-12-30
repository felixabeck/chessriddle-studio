//! Splits a model's final text at `[[...]]` into prose and bracket contents.
//!
//! What a bracket means (a chess line in the Coach, a link target in the Assistant, a game mark
//! in the personal Coach) belongs to the caller. The caller may also keep a bracket as written or
//! drop it. An unclosed `[[` stays prose.

const OPEN: &str = "[[";
const CLOSE: &str = "]]";

/// What becomes of one closed bracket, as the caller's resolver decides.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Bracket<T> {
    /// Flushes the prose so far and emits this segment.
    Segment(T),
    /// The bracket's inner text, without `[[` and `]]`, joins the surrounding prose.
    Inside,
    /// The whole bracket, `[[` and `]]` included, joins the surrounding prose as written.
    AsWritten,
    /// Nothing of the bracket joins the prose.
    Dropped,
    /// This text joins the surrounding prose in the bracket's place.
    Replaced(String),
}

/// The first closed bracket of `text`: what stands before it, inside it and after it.
fn first_closed(text: &str) -> Option<(&str, &str, &str)> {
    let (before, opened) = text.split_once(OPEN)?;
    let (written, after) = opened.split_once(CLOSE)?;
    Some((before, written, after))
}

/// Splits `text` into caller-defined segments by scanning `[[...]]` brackets.
///
/// `resolve` receives the text inside each closed bracket and says what becomes of it
/// ([`Bracket`]). Prose around a bracket that is not a segment stays one prose segment, so
/// emphasis that spans it still renders. An unclosed `[[` and everything after it stays prose.
pub(crate) fn split_segments<T>(
    text: &str,
    mut on_prose: impl FnMut(String) -> T,
    mut resolve: impl FnMut(&str) -> Bracket<T>,
) -> Vec<T> {
    let mut segments = Vec::new();
    let mut prose = String::new();
    let mut rest = text;
    while let Some((before, written, after)) = first_closed(rest) {
        prose.push_str(before);
        rest = after;
        match resolve(written) {
            Bracket::Segment(segment) => {
                if !prose.is_empty() {
                    segments.push(on_prose(std::mem::take(&mut prose)));
                }
                segments.push(segment);
            }
            Bracket::Inside => prose.push_str(written),
            Bracket::AsWritten => {
                prose.push_str(OPEN);
                prose.push_str(written);
                prose.push_str(CLOSE);
            }
            Bracket::Dropped => {}
            Bracket::Replaced(text) => prose.push_str(&text),
        }
    }
    prose.push_str(rest);
    if !prose.is_empty() {
        segments.push(on_prose(prose));
    }
    segments
}

/// Finds the closed brackets of a text that arrives in parts, as [`split_segments`] finds them in
/// the whole text.
#[derive(Default)]
pub(crate) struct BracketReader {
    /// The text from the first bracket that is not closed yet, or a `[` that may begin one.
    open: String,
}

impl BracketReader {
    /// The insides of the brackets `delta` closes, in order.
    pub(crate) fn push(&mut self, delta: &str) -> Vec<String> {
        self.open.push_str(delta);
        let mut closed = Vec::new();
        let mut rest = self.open.as_str();
        while let Some((_, written, after)) = first_closed(rest) {
            closed.push(written.to_owned());
            rest = after;
        }
        let open = rest
            .find(OPEN)
            .or_else(|| rest.ends_with('[').then(|| rest.len() - 1))
            .unwrap_or(rest.len());
        self.open = rest[open..].to_owned();
        closed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_reader_finds_the_brackets_of_the_whole_text_however_it_is_parted() {
        for text in [
            "Play [[Nf3 d5]] or [[at:2... c5]][[game:x]], not [a] or [[[e4]]].",
            "ä [[é4]] ]] [[]] [ [[open\nstill [[e4]] end [[never",
            "[[a]",
            "",
        ] {
            let mut whole = Vec::new();
            split_segments(
                text,
                |_| (),
                |written| {
                    whole.push(written.to_owned());
                    Bracket::Dropped
                },
            );
            assert_eq!(BracketReader::default().push(text), whole, "{text}");
            let chars: Vec<char> = text.chars().collect();
            for size in 1..=5 {
                let mut reader = BracketReader::default();
                let found: Vec<_> = chars
                    .chunks(size)
                    .flat_map(|part| reader.push(&part.iter().collect::<String>()))
                    .collect();
                assert_eq!(found, whole, "{text} in parts of {size}");
            }
        }
    }

    #[derive(Debug, PartialEq, Eq)]
    enum Part {
        Text(String),
        Link(String),
    }

    fn parse(text: &str) -> Vec<Part> {
        split_segments(text, Part::Text, |written| {
            if matches!(written, "settings:board" | "engines" | "ok") {
                Bracket::Segment(Part::Link(written.to_owned()))
            } else {
                Bracket::Inside
            }
        })
    }

    #[test]
    fn prose_and_resolved_brackets_split_without_empty_prose_segments() {
        assert_eq!(
            parse("See [[settings:board]] or [[engines]]."),
            [
                Part::Text("See ".into()),
                Part::Link("settings:board".into()),
                Part::Text(" or ".into()),
                Part::Link("engines".into()),
                Part::Text(".".into()),
            ]
        );
        // Leading, adjacent and trailing resolved brackets must not produce empty prose segments.
        assert_eq!(
            parse("[[settings:board]] tail"),
            [
                Part::Link("settings:board".into()),
                Part::Text(" tail".into()),
            ]
        );
        assert_eq!(
            parse("[[settings:board]][[engines]]"),
            [
                Part::Link("settings:board".into()),
                Part::Link("engines".into()),
            ]
        );
        assert_eq!(
            parse("head [[engines]]"),
            [Part::Text("head ".into()), Part::Link("engines".into())]
        );
        assert!(parse("").is_empty());
    }

    #[test]
    fn an_unclosed_bracket_stays_prose() {
        assert_eq!(
            parse("Open [[target and never closed"),
            [Part::Text("Open [[target and never closed".into())]
        );
        assert_eq!(
            parse("Before [[ok]] then [[unclosed"),
            [
                Part::Text("Before ".into()),
                Part::Link("ok".into()),
                Part::Text(" then [[unclosed".into()),
            ]
        );
    }

    #[test]
    fn unresolved_brackets_coalesce_into_surrounding_prose_without_delimiters() {
        assert_eq!(
            parse("Open [[unknown]] or [[settings:board]] and [[still open"),
            [
                Part::Text("Open unknown or ".into()),
                Part::Link("settings:board".into()),
                Part::Text(" and [[still open".into()),
            ]
        );
    }

    /// Keeps `keep:` brackets as written and drops `drop:` brackets; links as before.
    fn parse_kept_and_dropped(text: &str) -> Vec<Part> {
        split_segments(text, Part::Text, |written| {
            if written.starts_with("keep:") {
                Bracket::AsWritten
            } else if written.starts_with("drop:") {
                Bracket::Dropped
            } else if written == "ok" {
                Bracket::Segment(Part::Link(written.to_owned()))
            } else {
                Bracket::Inside
            }
        })
    }

    #[test]
    fn a_kept_bracket_joins_the_prose_as_written_and_a_dropped_one_leaves_nothing() {
        assert_eq!(
            parse_kept_and_dropped("Lost to Elena [[keep:abc]] and [[drop:def]] then [[ok]]."),
            [
                Part::Text("Lost to Elena [[keep:abc]] and  then ".into()),
                Part::Link("ok".into()),
                Part::Text(".".into()),
            ]
        );
        assert_eq!(
            parse_kept_and_dropped("[[drop:x]]"),
            Vec::<Part>::new(),
            "a text of one dropped bracket has no segment"
        );
        assert_eq!(
            parse_kept_and_dropped("[[keep:x]]"),
            [Part::Text("[[keep:x]]".into())]
        );
    }

    #[test]
    fn kept_and_dropped_brackets_inside_emphasis_leave_one_prose_segment() {
        // The renderer matches `**…**` within one string, so the emphasis must stay together.
        assert_eq!(
            parse_kept_and_dropped("See **the game [[keep:abc]]** and *this [[drop:def]] one*."),
            [Part::Text(
                "See **the game [[keep:abc]]** and *this  one*.".into()
            )]
        );
        assert_eq!(
            parse_kept_and_dropped("**A [[unknown]] B**"),
            [Part::Text("**A unknown B**".into())]
        );
    }
}
