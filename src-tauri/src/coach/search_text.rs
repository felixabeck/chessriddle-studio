//! The text a player or the Coach searches for in stored lower-case text: names of games and the
//! notebook's `SearchText`. Both sides are folded when the search runs, so no folded copy is stored.
//! The search in attached files uses the same rule on the original text ([`FoldedSearchText::find_in`]).

use std::ops::Range;

use rusqlite::{functions::FunctionFlags, types::ValueRef, Connection};
use unicode_normalization::char::is_combining_mark;

use crate::db::same_game::{fold_without_apostrophes, is_apostrophe, name_words};

/// A text searched for in stored lower-case text ([`Self::is_in`]) or in a text in its original
/// spelling ([`Self::find_in`]).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct FoldedSearchText {
    lower: String,
    /// The text without accents, apostrophes and punctuation, so `reti` finds `Réti` and
    /// `kings indian` finds `King's Indian`. `None` for a text with a character no spelling of a
    /// name explains (`%`, `_`, `\`): folding drops it, so such a text matches as written only.
    folded: Option<String>,
}

impl FoldedSearchText {
    /// `lower` is already in lower case (`to_lowercase`).
    pub(crate) fn new(lower: String) -> Self {
        let folds = lower.chars().all(|character| {
            character.is_alphanumeric()
                || character.is_whitespace()
                || is_combining_mark(character)
                || is_apostrophe(character)
                || matches!(character, ',' | ':' | '-')
        });
        let folded = folds
            .then(|| fold_without_apostrophes(&lower))
            .filter(|folded| !folded.is_empty());
        Self { lower, folded }
    }

    /// Whether the text is part of `stored_lower`; no character is a pattern. Folding turns line
    /// breaks into spaces, so each line is folded alone: a match never joins the end of one field
    /// or paragraph with the start of the next.
    pub(crate) fn is_in(&self, stored_lower: &str) -> bool {
        stored_lower.contains(&self.lower)
            || self.folded.as_ref().is_some_and(|folded| {
                stored_lower
                    .lines()
                    .any(|line| fold_without_apostrophes(line).contains(folded))
            })
    }

    /// Where the text first occurs in `text`, which is in its original spelling. A folded match
    /// may cross a line break, which in a file's text is often only the layout of a PDF page; a
    /// text that matches as written only does not.
    pub(crate) fn find_in(&self, text: &str) -> Option<Range<usize>> {
        match &self.folded {
            Some(folded) => first_match(text, |piece| {
                fold_without_apostrophes(piece).contains(folded)
            }),
            None if self.lower.is_empty() => None,
            None => {
                let lower = fold_case(&self.lower);
                first_match(text, |piece| fold_case(piece).contains(&lower))
            }
        }
    }
}

/// A player's name searched for in stored lower-case names: found as one text, or by its words in
/// any order, so `Hans Müller` finds `Müller, Hans`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct NameSearchText {
    text: FoldedSearchText,
    /// Empty for a text of commas alone, which then matches as written only.
    words: Vec<FoldedSearchText>,
}

impl NameSearchText {
    /// `lower` is already in lower case (`to_lowercase`).
    pub(crate) fn new(lower: String) -> Self {
        Self {
            words: name_words(&lower)
                .map(|word| FoldedSearchText::new(word.to_owned()))
                .collect(),
            text: FoldedSearchText::new(lower),
        }
    }

    pub(crate) fn is_in(&self, stored_lower: &str) -> bool {
        self.text.is_in(stored_lower)
            || (!self.words.is_empty() && self.words.iter().all(|word| word.is_in(stored_lower)))
    }
}

/// `text` lowercased character by character with Unicode rules, with the final sigma `ς` folded
/// to `σ` (the one lowercase form that depends on its context).
fn fold_case(text: &str) -> String {
    text.chars()
        .flat_map(char::to_lowercase)
        .map(|low| if low == 'ς' { 'σ' } else { low })
        .collect()
}

/// The place of the first match in `text`, where `holds` says whether a piece contains one. Both
/// folds work character by character, so a longer piece keeps the matches of a shorter one: the
/// match ends with the shortest prefix that holds one and starts with its shortest suffix. Bisected
/// on the fold itself, so no table maps folded text back to the original.
fn first_match(text: &str, holds: impl Fn(&str) -> bool) -> Option<Range<usize>> {
    if !holds(text) {
        return None;
    }
    let ends: Vec<usize> = text
        .char_indices()
        .map(|(at, character)| at + character.len_utf8())
        .collect();
    let end = *ends.get(ends.partition_point(|&end| !holds(&text[..end])))?;
    let starts: Vec<usize> = text[..end].char_indices().map(|(at, _)| at).collect();
    let after_start = starts.partition_point(|&start| holds(&text[start..end]));
    let start = *starts.get(after_start.checked_sub(1)?)?;
    // The accents of the last letter, when they are characters of their own.
    let marks: usize = text[end..]
        .chars()
        .take_while(|&character| is_combining_mark(character))
        .map(char::len_utf8)
        .sum();
    Some(start..end + marks)
}

/// Adds the SQL function `search_text_matches(stored_lower, search_lower)` to `connection`:
/// [`FoldedSearchText::is_in`], with the search text folded once per statement.
pub(crate) fn register_search_function(connection: &Connection) -> rusqlite::Result<()> {
    connection.create_scalar_function(
        "search_text_matches",
        2,
        FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
        |context| {
            let search = context.get_or_create_aux(1, |value: ValueRef<'_>| {
                value
                    .as_str()
                    .map(|lower| FoldedSearchText::new(lower.to_owned()))
            })?;
            Ok(search.is_in(context.get_raw(0).as_str()?))
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn finds(search: &str, stored: &str) -> bool {
        FoldedSearchText::new(search.to_lowercase()).is_in(&stored.to_lowercase())
    }

    #[test]
    fn folds_accents_apostrophes_and_punctuation_on_both_sides() {
        for (search, stored) in [
            ("muller", "A game against Müller."),
            ("Mu\u{0308}ller", "Müller"),
            ("Smíth", "Smith"),
            ("grunfeld", "Plans\nThe Grünfeld (D85)"),
            ("kings indian", "King's Indian"),
            ("King’s-Indian", "the kings indian"),
        ] {
            assert!(finds(search, stored), "{search:?} in {stored:?}");
        }
    }

    #[test]
    fn a_text_with_another_sign_matches_as_written_only() {
        assert!(finds("100% sure", "I was 100% sure"));
        assert!(!finds("muller%", "Müller"));
        assert!(!finds("a_b", "a b"));
        // Punctuation alone folds to nothing, which every text would hold.
        assert!(!finds("-", "Müller"));
        assert!(finds("-", "c3-c4"));
    }

    #[test]
    fn a_folded_match_stays_within_one_line() {
        assert!(!finds("king indian", "King\nIndian"));
        assert!(finds("king\nindian", "King\nIndian"));
    }

    #[test]
    fn a_match_is_found_at_its_place_in_the_original_spelling() {
        for (search, text, original) in [
            ("grunfeld", "ää The Grünfeld (D85), Grunfeld", "Grünfeld"),
            ("GRÜNFELD", "a Gru\u{0308}nfeld", "Gru\u{0308}nfeld"),
            (
                "reti",
                "by Re\u{0301}ti\u{0301}, 1923",
                "Re\u{0301}ti\u{0301}",
            ),
            ("kings indian", "The King’s-Indian: plans", "King’s-Indian"),
            ("King's", "a King’s pawn", "King’s"),
            ("King’s Indian", "the King's\nIndian", "King's\nIndian"),
            ("strasse", "Hauptstraße 1", "straße"),
            // Signs that folding drops: as written, without regard to case.
            ("1.e4 e5", "after 1.E4 E5", "1.E4 E5"),
            // Also with a final sigma in the search text, and after a character whose lower case
            // is longer (İ → i̇).
            ("Οδυσσευς.", "İ ΟΔΥΣΣΕΥΣ.", "ΟΔΥΣΣΕΥΣ."),
            ("İstanbul.", "in İSTANBUL.", "İSTANBUL."),
        ] {
            let place = FoldedSearchText::new(search.to_lowercase()).find_in(text);
            assert_eq!(
                place.map(|place| &text[place]),
                Some(original),
                "{search:?}"
            );
        }
        for (search, text) in [
            ("muller%", "Müller"),
            ("1.e4 e5", "1.e4\ne5"),
            ("turm", ""),
            ("", "turm"),
        ] {
            let search = FoldedSearchText::new(search.to_lowercase());
            assert_eq!(search.find_in(text), None, "{search:?}");
        }
    }

    #[test]
    fn the_sql_function_matches_and_folds_each_statements_own_search_text() {
        let connection = Connection::open_in_memory().unwrap();
        register_search_function(&connection).unwrap();
        connection
            .execute_batch("CREATE TABLE T (S TEXT); INSERT INTO T VALUES ('müller'), ('réti');")
            .unwrap();
        let mut select = connection
            .prepare("SELECT S FROM T WHERE ?1 IS NULL OR search_text_matches(S, ?1)")
            .unwrap();
        let mut found = |search: Option<&str>| {
            select
                .query_map([search], |row| row.get::<_, String>(0))
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap()
        };
        assert_eq!(found(Some("muller")), ["müller"]);
        assert_eq!(found(Some("reti")), ["réti"]);
        assert_eq!(found(None), ["müller", "réti"]);
    }
}
