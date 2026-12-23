//! The text a player or the Coach searches for in stored lower-case text: names of games and the
//! notebook's `SearchText`. Both sides are folded when the search runs, so no folded copy is stored.

use rusqlite::{functions::FunctionFlags, types::ValueRef, Connection};
use unicode_normalization::char::is_combining_mark;

use crate::db::same_game::{fold_without_apostrophes, is_apostrophe};

/// A text searched for in stored lower-case text.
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
