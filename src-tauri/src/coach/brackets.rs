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
    while let Some(open) = rest.find(OPEN) {
        let after_open = &rest[open + OPEN.len()..];
        let Some(close) = after_open.find(CLOSE) else {
            break;
        };
        prose.push_str(&rest[..open]);
        let written = &after_open[..close];
        rest = &after_open[close + CLOSE.len()..];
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

#[cfg(test)]
mod tests {
    use super::*;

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
