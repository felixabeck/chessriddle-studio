//! How the Coach explains Studio itself: the help topics of the Guide and the list of settings on
//! request (`studio_help`), links to pages and settings in its answers (`[[studio:<target>]]`),
//! and a draft for the feedback form (`draft_feedback`).
//!
//! The window owns the texts, their labels in the interface language and the closed registry of
//! link targets (`src/utils/coach/studioHelp.ts`); native code checks the arguments. A question
//! about chess carries only the topics' ids, in the tool's parameters. Nothing here changes or
//! sends anything: the player sends the feedback form.

use std::{collections::HashMap, sync::Arc};

use serde::{Deserialize, Serialize};
use serde_json::json;
use specta::Type;
use tokio_util::sync::CancellationToken;

use super::{
    backend::{ToolCall, ToolSpec},
    error::CoachError,
    model_loop::WithoutWords,
    personal::PersonalActivity,
    personal_bridge::{
        ask_window, resolve_links, PersonalToolBridge, PersonalToolCall, PersonalToolErrorCode,
        PersonalToolOutcome,
    },
    personal_game_links::{marked_targets, with_links, LinkingCancelled, PersonalSegment},
    tool_result::{invalid_arguments, tool_arguments},
};
use crate::feedback::{FeedbackType, MAX_MESSAGE_CHARS, MIN_MESSAGE_CHARS};

pub(crate) const STUDIO_HELP: &str = "studio_help";
pub(crate) const DRAFT_FEEDBACK: &str = "draft_feedback";

/// What a Studio mark's inside starts with: `[[studio:<target>]]`.
pub(crate) const STUDIO_MARK_PREFIX: &str = "studio:";
/// The target that opens the feedback form.
const FEEDBACK_TARGET: &str = "feedback";
/// The most Studio links one answer shows and the most distinct targets it names; the link that
/// carries a feedback draft may come on top.
pub(crate) const MAX_ANSWER_STUDIO_LINKS: usize = 12;
/// The longest target: a setting's id with its kind.
const MAX_TARGET_CHARS: usize = 128;
const MAX_TOPICS_PER_CALL: usize = 3;

/// The help topics, by the names of their files in `src/components/assistant/topics/`.
const HELP_TOPICS: [&str; 25] = [
    "ai-connections",
    "analysis-board",
    "browser-extension",
    "chess-books",
    "chessbase-import",
    "chessriddle-account",
    "coach",
    "coach-notebook",
    "coach-training",
    "coordinates",
    "databases",
    "endgames",
    "engines",
    "feedback",
    "game-report",
    "import-game",
    "keyboard-shortcuts",
    "library-and-files",
    "online-accounts",
    "play-against-engine",
    "puzzles",
    "repertoires",
    "settings",
    "tabs-and-new-tab",
    "training-sessions",
];

/// A draft for the feedback form, which the player reviews and sends.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PersonalFeedbackDraft {
    pub feedback_type: FeedbackType,
    pub message: String,
}

/// A page, a setting or the feedback form an answer links to.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PersonalStudioLink {
    pub target: String,
    /// The target's name when the answer was given; empty when the window could not say it.
    pub label: String,
    /// What the feedback form opens with; only for the feedback form.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub draft: Option<PersonalFeedbackDraft>,
}

/// What one target is called in the window that started the turn.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ResolvedStudioLink {
    pub target: String,
    pub label: String,
}

/// `studio_help` and `draft_feedback`, in every personal turn.
pub(crate) fn tool_specs() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: STUDIO_HELP,
            description: "How ChessRiddle Studio works: the help topics of its Guide, with the \
                          names of buttons and menus as the player sees them, and with \
                          `settings` every setting and page with the mark that links to it. \
                          Also says which engines are installed. Read the topics that fit before \
                          you explain anything in Studio.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "topics": {
                        "type": "array",
                        "items": { "type": "string", "enum": HELP_TOPICS },
                        "minItems": 1,
                        "maxItems": MAX_TOPICS_PER_CALL
                    },
                    "settings": {
                        "type": "boolean",
                        "description": "Also list every setting and page."
                    }
                },
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: DRAFT_FEEDBACK,
            description: "Prepare a message to Studio's developers when something is broken or \
                          missing in Studio, or the player wants to tell them something. It is \
                          sent nowhere: your answer gets a button that opens the feedback form \
                          with this text, and the player sends it. A later call replaces it.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "feedback_type": {
                        "type": "string",
                        "enum": ["bug", "suggestion", "praise", "other"]
                    },
                    "message": {
                        "type": "string",
                        "minLength": MIN_MESSAGE_CHARS,
                        "maxLength": MAX_MESSAGE_CHARS
                    }
                },
                "required": ["feedback_type", "message"],
                "additionalProperties": false
            }),
        },
    ]
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct HelpArgs {
    #[serde(default)]
    topics: Vec<String>,
    #[serde(default)]
    settings: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DraftArgs {
    feedback_type: FeedbackType,
    message: String,
}

/// The executor of both tools for one personal turn; it holds the answer's draft.
pub(crate) struct StudioHelpTools {
    bridge: Option<Arc<dyn PersonalToolBridge>>,
    cancellation: CancellationToken,
    draft: Option<PersonalFeedbackDraft>,
}

impl StudioHelpTools {
    pub(crate) fn new(
        bridge: Option<Arc<dyn PersonalToolBridge>>,
        cancellation: CancellationToken,
    ) -> Self {
        Self {
            bridge,
            cancellation,
            draft: None,
        }
    }

    /// Runs `call` when it is one of the two tools; `None` for any other tool.
    pub(crate) async fn execute(
        &mut self,
        call: &ToolCall,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Option<Result<String, CoachError>> {
        match call.name.as_str() {
            STUDIO_HELP => Some(self.help(&call.arguments, on_activity).await),
            DRAFT_FEEDBACK => Some(Ok(self.draft(&call.arguments))),
            _ => None,
        }
    }

    async fn help(
        &self,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let args: HelpArgs = match tool_arguments(
            arguments,
            "expected { topics?: [ids], settings?: true }, at least one of them.",
        ) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        if args.topics.is_empty() && !args.settings {
            return Ok(invalid_arguments("give topics, settings or both."));
        }
        if args.topics.len() > MAX_TOPICS_PER_CALL {
            return Ok(invalid_arguments(&format!(
                "at most {MAX_TOPICS_PER_CALL} topics per call."
            )));
        }
        if let Some(unknown) = args
            .topics
            .iter()
            .find(|topic| !HELP_TOPICS.contains(&topic.as_str()))
        {
            return Ok(invalid_arguments(&format!(
                "there is no topic {unknown:?}. The topics are: {}.",
                HELP_TOPICS.join(", ")
            )));
        }
        ask_window(
            self.bridge.as_ref(),
            PersonalToolCall::StudioHelp {
                build: format!(
                    "ChessRiddle Studio {} on {}",
                    env!("CARGO_PKG_VERSION"),
                    std::env::consts::OS
                ),
                topics: args.topics,
                settings: args.settings,
            },
            "studio_help_result",
            PersonalToolErrorCode::TooSlow,
            &self.cancellation,
            on_activity,
        )
        .await
    }

    fn draft(&mut self, arguments: &str) -> String {
        let args: DraftArgs = match tool_arguments(
            arguments,
            "expected { feedback_type: bug, suggestion, praise or other, message }.",
        ) {
            Ok(args) => args,
            Err(refusal) => return refusal,
        };
        let message = args.message.trim();
        let chars = message.chars().count();
        if !(MIN_MESSAGE_CHARS..=MAX_MESSAGE_CHARS).contains(&chars) {
            return invalid_arguments(&format!(
                "message must have {MIN_MESSAGE_CHARS} to {MAX_MESSAGE_CHARS} characters, it has \
                 {chars}."
            ));
        }
        self.draft = Some(PersonalFeedbackDraft {
            feedback_type: args.feedback_type,
            message: message.to_owned(),
        });
        json!({
            "status": "drafted",
            "note": "Nothing was sent. Your answer gets a button that opens the feedback form \
                     with this text; tell the player to check it and send it.",
        })
        .to_string()
    }

    /// An answer without words is one when it shows a draft.
    pub(crate) fn without_words(&self) -> WithoutWords {
        if self.draft.is_some() {
            WithoutWords::Answer
        } else {
            WithoutWords::Nothing
        }
    }

    pub(crate) fn into_draft(self) -> Option<PersonalFeedbackDraft> {
        self.draft
    }
}

/// The target a Studio mark names; `None` when the bracket is no Studio mark or holds nothing like
/// a target.
fn marked_target(written: &str) -> Option<String> {
    let target = written.strip_prefix(STUDIO_MARK_PREFIX)?.trim();
    let is_target = !target.is_empty()
        && target.len() <= MAX_TARGET_CHARS
        && target
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b':' | b'-' | b'_'));
    is_target.then(|| target.to_owned())
}

/// Whether a mark, as written between its brackets, links the feedback form.
pub(crate) fn is_feedback_mark(written: &str) -> bool {
    marked_target(written).as_deref() == Some(FEEDBACK_TARGET)
}

/// Resolves the Studio marks of an answer's `segments` in the window that started the turn. A
/// target the window does not know is dropped. With a `draft`, the first link to the feedback
/// form carries it and is the only one, so a long message is kept once; an answer without one gets
/// the link at its end, also when the window could not answer. Only a cancellation ends the turn.
pub(crate) async fn link_studio(
    segments: Vec<PersonalSegment>,
    draft: Option<PersonalFeedbackDraft>,
    bridge: Option<&Arc<dyn PersonalToolBridge>>,
    turn_id: &str,
    cancellation: &CancellationToken,
) -> Result<Vec<PersonalSegment>, LinkingCancelled> {
    let mut asked = marked_targets(&segments, MAX_ANSWER_STUDIO_LINKS, marked_target);
    if draft.is_some() && !asked.iter().any(|target| target == FEEDBACK_TARGET) {
        asked.push(FEEDBACK_TARGET.to_owned());
    }
    if asked.is_empty() {
        return Ok(with_studio_links(segments, &HashMap::new()));
    }
    let found = resolve_links(
        bridge,
        PersonalToolCall::StudioLinks { targets: asked },
        |outcome| match outcome {
            PersonalToolOutcome::StudioLinks { links } => Some(links),
            _ => None,
        },
        "Studio links",
        turn_id,
        cancellation,
    )
    .await?;
    let mut links: HashMap<String, PersonalStudioLink> = found
        .into_iter()
        .map(|link| {
            let ResolvedStudioLink { target, label } = link;
            (
                target.clone(),
                PersonalStudioLink {
                    target,
                    label,
                    draft: None,
                },
            )
        })
        .collect();
    if draft.is_none() {
        return Ok(with_studio_links(segments, &links));
    }
    let feedback = links
        .entry(FEEDBACK_TARGET.to_owned())
        .or_insert_with(|| PersonalStudioLink {
            target: FEEDBACK_TARGET.to_owned(),
            label: String::new(),
            draft: None,
        });
    feedback.draft = draft;
    let drafted = PersonalSegment::Studio {
        link: feedback.clone(),
    };
    let mut segments = with_studio_links(segments, &links);
    let mut shown = false;
    segments.retain(|segment| *segment != drafted || !std::mem::replace(&mut shown, true));
    if !shown {
        if !segments.is_empty() {
            segments.push(PersonalSegment::Text { text: "\n".into() });
        }
        segments.push(drafted);
    }
    Ok(segments)
}

fn with_studio_links(
    segments: Vec<PersonalSegment>,
    links: &HashMap<String, PersonalStudioLink>,
) -> Vec<PersonalSegment> {
    with_links(
        segments,
        STUDIO_MARK_PREFIX,
        MAX_ANSWER_STUDIO_LINKS,
        marked_target,
        links,
        |link| PersonalSegment::Studio { link: link.clone() },
    )
}

#[cfg(test)]
mod tests;
