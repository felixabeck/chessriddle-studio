//! The overview the personal Coach knows without a look-up (step 18, C): the player's repertoire
//! files per colour with their chapters' main lines or named positions, and the practice state
//! per file. The renderer builds it from the repertoire index and the practice decks; native code
//! bounds it and sends it as its own block, right after the briefing's stable part.

use serde::Deserialize;
use specta::Type;

use super::{error::CoachError, prompt};

/// Most bytes of the overview's text.
pub(crate) const MAX_OVERVIEW_BYTES: usize = 4 * 1024;

/// Why the renderer could not build the overview. A practice deck that cannot be read is named
/// inside the overview's text instead, beside its file.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum OverviewUnavailable {
    /// The repertoire files could not be listed or read.
    Repertoire,
}

/// The overview as the renderer sends it.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase", tag = "kind", deny_unknown_fields)]
pub(crate) enum PersonalOverviewInput {
    /// The overview; `partial` when the repertoire index was cut or a file was read only in part.
    #[serde(rename_all = "camelCase")]
    Text { text: String, partial: bool },
    /// The player has no repertoire files.
    None,
    #[serde(rename_all = "camelCase")]
    Unavailable { reason: OverviewUnavailable },
}

const HEADING: &str = "Overview of the player's repertoire and practice";

/// Refuses an overview over [`MAX_OVERVIEW_BYTES`] or with control characters other than line
/// ends and tabs.
pub(crate) fn validate_overview(
    input: Option<PersonalOverviewInput>,
) -> Result<Option<PersonalOverviewInput>, CoachError> {
    if let Some(PersonalOverviewInput::Text { text, .. }) = &input {
        if text.len() > MAX_OVERVIEW_BYTES
            || text
                .chars()
                .any(|c| c.is_control() && c != '\n' && c != '\t')
        {
            return Err(CoachError::InvalidInput);
        }
    }
    Ok(input)
}

/// The `overview` block. An older renderer sends none: the block then says so, so the model
/// never reads an empty overview as "no repertoire".
pub(crate) fn format_overview_block(overview: Option<&PersonalOverviewInput>) -> String {
    match overview {
        None => format!("{HEADING}: not available in this question."),
        Some(PersonalOverviewInput::None) => {
            format!("{HEADING}: the player has no repertoire files.")
        }
        Some(PersonalOverviewInput::Unavailable {
            reason: OverviewUnavailable::Repertoire,
        }) => format!(
            "{HEADING}: the repertoire files could not be read. Say so when it matters; do not \
             read it as empty."
        ),
        Some(PersonalOverviewInput::Text { text, partial }) => format!(
            "{HEADING} (computed by Studio{}; look deeper with repertoire_lookup and \
             practice_results):\n{}",
            if *partial {
                "; partial: not every file could be read in full"
            } else {
                ""
            },
            prompt::fenced("overview", text.trim_end())
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_overview_is_bounded_and_each_state_has_its_line() {
        let text = |text: &str, partial| {
            Some(PersonalOverviewInput::Text {
                text: text.into(),
                partial,
            })
        };
        assert!(validate_overview(text(&"a".repeat(MAX_OVERVIEW_BYTES), false)).is_ok());
        assert_eq!(
            validate_overview(text(&"a".repeat(MAX_OVERVIEW_BYTES + 1), false)),
            Err(CoachError::InvalidInput)
        );
        assert_eq!(
            validate_overview(text("White\u{7}", false)),
            Err(CoachError::InvalidInput)
        );
        assert!(validate_overview(text("White:\n\t1. e4", false)).is_ok());

        let block = format_overview_block(text("White: Sicilian file", true).as_ref());
        assert!(block.contains("partial") && block.contains("<overview>"));
        assert!(block.contains("White: Sicilian file"));
        assert!(!format_overview_block(text("x", false).as_ref()).contains("partial"));
        assert!(format_overview_block(Some(&PersonalOverviewInput::None)).contains("no repertoire"));
        assert!(
            format_overview_block(Some(&PersonalOverviewInput::Unavailable {
                reason: OverviewUnavailable::Repertoire
            }))
            .contains("repertoire files could not be read")
        );
        assert!(format_overview_block(None).contains("not available"));
    }
}
