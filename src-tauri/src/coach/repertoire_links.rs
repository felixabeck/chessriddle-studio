//! Repertoire links in a personal Coach answer.
//!
//! The renderer owns the repertoire and writes a code beside every place it tells the model about;
//! the model copies one as `[[rep:<code>]]`. After the answer is final, its codes go back to the
//! window that started the turn, which says what each names now
//! (`src/utils/coach/repertoireLinks.ts`). A code that names nothing is dropped from what is shown;
//! the answer's text keeps every mark as written. Nothing is remembered between the two: a code
//! carries its own check.

use std::{collections::HashMap, sync::Arc};

use serde::{Deserialize, Serialize};
use specta::Type;
use tokio_util::sync::CancellationToken;

use super::{
    personal_bridge::{
        BridgeFailure, PersonalColor, PersonalToolBridge, PersonalToolCall, PersonalToolOutcome,
    },
    personal_game_links::{marked_targets, with_links, LinkingCancelled, PersonalSegment},
};

/// What a repertoire mark's inside starts with: `[[rep:<code>]]`.
pub(crate) const REPERTOIRE_MARK_PREFIX: &str = "rep:";

/// The most repertoire links one answer shows, and the most distinct codes looked up.
pub(crate) const MAX_ANSWER_REPERTOIRE_LINKS: usize = 12;

/// The longest code: two four-character parts, a chapter and a node number, and their colons.
const MAX_CODE_CHARS: usize = 32;

/// A place of the player's repertoire an answer links to, as it was when the answer was given.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PersonalRepertoireLink {
    /// The file's workspace key, which a rename or a move in Studio keeps.
    pub file_key: String,
    pub file_name: String,
    /// The place in the file; null for the file itself.
    pub chapter: Option<PersonalRepertoirePlace>,
}

/// A position of one chapter.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PersonalRepertoirePlace {
    /// The chapter's number in the file, from 1.
    pub number: u32,
    pub title: String,
    /// The SAN moves from the chapter's start to the position; empty for the chapter itself.
    pub line: Vec<String>,
    /// The node's index path then: it tells two places with the same moves apart.
    pub path: Vec<u32>,
    /// The position's absolute half-move count, as a tree node's `halfMoves`.
    pub half_moves: u32,
    pub fen: String,
    /// The side the chapter is played with.
    pub orientation: PersonalColor,
}

/// What one code names.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ResolvedRepertoireLink {
    pub code: String,
    pub link: PersonalRepertoireLink,
}

/// The code a repertoire mark holds, without its prefix and in lower case, as the renderer reads
/// it; `None` when the bracket is no repertoire mark or holds nothing like a code.
fn marked_code(written: &str) -> Option<String> {
    let code = written
        .strip_prefix(REPERTOIRE_MARK_PREFIX)?
        .trim()
        .to_ascii_lowercase();
    let is_code = !code.is_empty()
        && code.len() <= MAX_CODE_CHARS
        && code
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b':');
    is_code.then_some(code)
}

/// Resolves the repertoire marks of a final answer's `segments` in the window that started the
/// turn. Without a window, or when it cannot answer, every mark is dropped and that is logged once;
/// only a cancellation ends the turn.
pub(crate) async fn link_repertoire(
    segments: Vec<PersonalSegment>,
    bridge: Option<&Arc<dyn PersonalToolBridge>>,
    turn_id: &str,
    cancellation: &CancellationToken,
) -> Result<Vec<PersonalSegment>, LinkingCancelled> {
    let codes = marked_targets(&segments, MAX_ANSWER_REPERTOIRE_LINKS, marked_code);
    let mut targets = HashMap::new();
    if !codes.is_empty() {
        let outcome = match bridge {
            Some(bridge) => {
                bridge
                    .ask(PersonalToolCall::RepertoireLinks { codes }, cancellation)
                    .await
            }
            None => Err(BridgeFailure::Unavailable),
        };
        match outcome {
            Ok(PersonalToolOutcome::RepertoireLinks { links }) => {
                targets.extend(links.into_iter().map(|found| (found.code, found.link)));
            }
            Err(BridgeFailure::Cancelled) => return Err(LinkingCancelled),
            Ok(PersonalToolOutcome::Error { code }) => log::warn!(
                "personal_coach: repertoire links not resolved (turn_id={turn_id}): {code:?}"
            ),
            Ok(
                PersonalToolOutcome::Ok { .. }
                | PersonalToolOutcome::TrainingPauses { .. }
                | PersonalToolOutcome::RepertoireMoveLosses { .. }
                | PersonalToolOutcome::BusyGames { .. },
            ) => log::warn!(
                "personal_coach: repertoire links not resolved (turn_id={turn_id}): the window \
                 answered another call"
            ),
            Err(failure) => log::warn!(
                "personal_coach: repertoire links not resolved (turn_id={turn_id}): {failure:?}"
            ),
        }
    }
    Ok(with_links(
        segments,
        REPERTOIRE_MARK_PREFIX,
        MAX_ANSWER_REPERTOIRE_LINKS,
        marked_code,
        &targets,
        |link| PersonalSegment::Repertoire { link: link.clone() },
    ))
}

#[cfg(test)]
mod tests {
    use async_trait::async_trait;

    use super::*;
    use crate::coach::personal_bridge::PersonalToolErrorCode;

    /// Answers every call with `outcome`; the codes asked for must be `expected`.
    struct Window {
        expected: Vec<&'static str>,
        outcome: Result<PersonalToolOutcome, BridgeFailure>,
    }

    #[async_trait]
    impl PersonalToolBridge for Window {
        async fn ask(
            &self,
            call: PersonalToolCall,
            _cancellation: &CancellationToken,
        ) -> Result<PersonalToolOutcome, BridgeFailure> {
            let PersonalToolCall::RepertoireLinks { codes } = call else {
                panic!("another call");
            };
            assert_eq!(codes, self.expected);
            self.outcome.clone()
        }
    }

    fn text(text: &str) -> PersonalSegment {
        PersonalSegment::Text { text: text.into() }
    }

    fn link(file: &str) -> PersonalRepertoireLink {
        PersonalRepertoireLink {
            file_key: file.into(),
            file_name: format!("{file}.pgn"),
            chapter: Some(PersonalRepertoirePlace {
                number: 5,
                title: "1.d4".into(),
                line: vec!["d4".into(), "f5".into()],
                path: vec![0, 0],
                half_moves: 2,
                fen: "rnbqkbnr/ppppp1pp/8/5p2/3P4/8/PPP1PPPP/RNBQKBNR w KQkq - 0 2".into(),
                orientation: PersonalColor::Black,
            }),
        }
    }

    fn links(codes: &[&str]) -> Result<PersonalToolOutcome, BridgeFailure> {
        Ok(PersonalToolOutcome::RepertoireLinks {
            links: codes
                .iter()
                .map(|code| ResolvedRepertoireLink {
                    code: (*code).into(),
                    link: link(code),
                })
                .collect(),
        })
    }

    async fn linked(
        answer: &str,
        expected: Vec<&'static str>,
        outcome: Result<PersonalToolOutcome, BridgeFailure>,
    ) -> Result<Vec<PersonalSegment>, LinkingCancelled> {
        let bridge: Arc<dyn PersonalToolBridge> = Arc::new(Window { expected, outcome });
        link_repertoire(
            vec![text(answer)],
            Some(&bridge),
            "t1",
            &CancellationToken::new(),
        )
        .await
    }

    #[tokio::test]
    async fn a_code_becomes_its_link_and_an_unknown_one_is_dropped() {
        let segments = linked(
            "Your file [[rep:ab12]] plays it [[rep: AB12:5:17:X7Q2 ]], not here [[rep:zz99]] \
             nor [[rep:no code]]. [[game:abc]]",
            vec!["ab12", "ab12:5:17:x7q2", "zz99"],
            links(&["ab12", "ab12:5:17:x7q2"]),
        )
        .await
        .unwrap();
        assert_eq!(
            segments,
            vec![
                text("Your file "),
                PersonalSegment::Repertoire { link: link("ab12") },
                text(" plays it "),
                PersonalSegment::Repertoire {
                    link: link("ab12:5:17:x7q2")
                },
                text(", not here  nor . [[game:abc]]"),
            ]
        );
    }

    #[tokio::test]
    async fn a_window_that_cannot_answer_drops_the_marks_and_a_cancel_ends_the_turn() {
        for outcome in [
            Ok(PersonalToolOutcome::Error {
                code: PersonalToolErrorCode::NoRepertoire,
            }),
            Ok(PersonalToolOutcome::Ok { text: "x".into() }),
            Err(BridgeFailure::Unavailable),
            Err(BridgeFailure::TooSlow),
        ] {
            assert_eq!(
                linked("See [[rep:ab12]].", vec!["ab12"], outcome)
                    .await
                    .unwrap(),
                vec![text("See .")]
            );
        }
        assert_eq!(
            linked(
                "See [[rep:ab12]].",
                vec!["ab12"],
                Err(BridgeFailure::Cancelled)
            )
            .await,
            Err(LinkingCancelled)
        );
        // No window at all.
        assert_eq!(
            link_repertoire(
                vec![text("See [[rep:ab12]].")],
                None,
                "t1",
                &CancellationToken::new()
            )
            .await
            .unwrap(),
            vec![text("See .")]
        );
    }

    #[tokio::test]
    async fn an_answer_without_a_code_asks_nothing_and_links_are_bounded() {
        struct Never;
        #[async_trait]
        impl PersonalToolBridge for Never {
            async fn ask(
                &self,
                _call: PersonalToolCall,
                _cancellation: &CancellationToken,
            ) -> Result<PersonalToolOutcome, BridgeFailure> {
                panic!("asked");
            }
        }
        let never: Arc<dyn PersonalToolBridge> = Arc::new(Never);
        let plain = vec![text("No link [[puzzle:a:1]].")];
        assert_eq!(
            link_repertoire(plain.clone(), Some(&never), "t1", &CancellationToken::new())
                .await
                .unwrap(),
            plain
        );

        let answer = "[[rep:ab12]]".repeat(MAX_ANSWER_REPERTOIRE_LINKS + 3);
        let segments = linked(&answer, vec!["ab12"], links(&["ab12"]))
            .await
            .unwrap();
        assert_eq!(segments.len(), MAX_ANSWER_REPERTOIRE_LINKS);

        // Only the first twelve distinct codes are asked for.
        const CODES: [&str; 13] = [
            "c0", "c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8", "c9", "d0", "d1", "d2",
        ];
        let answer: String = CODES.iter().map(|code| format!("[[rep:{code}]]")).collect();
        let asked = CODES[..MAX_ANSWER_REPERTOIRE_LINKS].to_vec();
        linked(&answer, asked, links(&[])).await.unwrap();
    }
}
