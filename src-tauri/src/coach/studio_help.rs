//! How the Coach explains Studio itself: the help topics of the Guide and the list of settings on
//! request (`studio_help`), links to pages and settings in its answers (`[[studio:<target>]]`),
//! and a message to Studio's developer that the player sends with one click (`draft_feedback`).
//!
//! The window owns the texts, their labels in the interface language and the closed registry of
//! link targets (`src/utils/coach/studioHelp.ts`); native code checks the arguments. A question
//! about chess carries only the topics' ids, in the tool's parameters. Nothing here changes or
//! sends anything: the player sends the message, and can read all of it before.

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
    prompt,
    tool_result::{invalid_arguments, tool_arguments},
};
use crate::feedback::{FeedbackType, MIN_MESSAGE_CHARS};

pub(crate) const STUDIO_HELP: &str = "studio_help";
pub(crate) const DRAFT_FEEDBACK: &str = "draft_feedback";

/// What a Studio mark's inside starts with: `[[studio:<target>]]`.
pub(crate) const STUDIO_MARK_PREFIX: &str = "studio:";
/// The most Studio links one answer shows and the most distinct targets it names.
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

/// Characters of the sentences on the feedback card.
const MIN_CARD_CHARS: usize = MIN_MESSAGE_CHARS;
const MAX_CARD_CHARS: usize = 400;
/// Characters of what the Coach adds for the developer; with everything else it fits into one
/// message of [`crate::feedback::MAX_MESSAGE_CHARS`].
const MAX_DETAILS_CHARS: usize = 3000;
/// The newest tools of the answer that the message names.
const MAX_NAMED_STEPS: usize = 12;
/// A longer tool name is one the model made up and is not named.
const MAX_STEP_CHARS: usize = 40;
/// Characters of the AI model's name and of its effort in the message.
const MAX_AI_CHARS: usize = 80;
/// The most earlier messages of the conversation a question carries.
const MAX_EARLIER_FEEDBACK: usize = 20;

/// A message to Studio's developer the Coach prepared, shown as a card under its answer. Stored
/// nowhere natively; the player sends it, changes it in the feedback form or declines it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PersonalFeedbackProposal {
    pub feedback_type: FeedbackType,
    /// What the card says, in the language of the conversation.
    pub text: String,
    /// All of what is sent, with `text` in it; only the app version and the system are added.
    pub message: String,
}

/// What the player did with a prepared message.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum PersonalFeedbackAnswer {
    Open,
    Sent,
    Declined,
}

/// A message the Coach prepared earlier in the conversation.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct EarlierFeedback {
    pub text: String,
    pub answer: PersonalFeedbackAnswer,
}

/// The conversation's earlier messages within their bounds.
pub(crate) fn validate_earlier_feedback(
    earlier: Vec<EarlierFeedback>,
) -> Result<Vec<EarlierFeedback>, CoachError> {
    let fits = earlier.len() <= MAX_EARLIER_FEEDBACK
        && earlier
            .iter()
            .all(|one| one.text.chars().count() <= MAX_CARD_CHARS);
    fits.then_some(earlier).ok_or(CoachError::InvalidInput)
}

/// What the Coach knows of the conversation's earlier messages; empty without one.
pub(crate) fn format_earlier_feedback(earlier: &[EarlierFeedback]) -> String {
    if earlier.is_empty() {
        return String::new();
    }
    let lines: Vec<String> = earlier
        .iter()
        .map(|one| {
            let answer = match one.answer {
                PersonalFeedbackAnswer::Open => "not answered yet",
                PersonalFeedbackAnswer::Sent => "sent by the player",
                PersonalFeedbackAnswer::Declined => "declined by the player",
            };
            format!("- ({answer}) {}", on_one_line(&one.text))
        })
        .collect();
    format!(
        "Messages to Studio's developer you already prepared in this conversation:\n{}",
        prompt::fenced("earlier_feedback", &lines.join("\n"))
    )
}

fn on_one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The AI model as the message names it. A server on the player's computer may name a model by
/// its file, whose folders stay out.
pub(crate) fn ai_name(model: &str, effort: Option<&str>) -> String {
    let short = |text: &str| -> String { text.chars().take(MAX_AI_CHARS).collect() };
    let name = short(model.rsplit(['/', '\\']).next().unwrap_or_default());
    match effort {
        Some(effort) => format!("{name} ({})", short(effort)),
        None => name,
    }
}

/// A page, a setting or the feedback form an answer links to.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PersonalStudioLink {
    pub target: String,
    /// The target's name when the answer was given.
    pub label: String,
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
            description: "Prepare a message to Felix, who makes Studio, about something in Studio \
                          that does not work as it should or is missing, or that the player wants \
                          to tell him. It is sent nowhere: the player sees `text` on a card below \
                          your answer and sends it with one click, changes it or declines. Call \
                          it last, before your final answer. A later call in the same answer \
                          replaces it.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "feedback_type": {
                        "type": "string",
                        "enum": ["bug", "suggestion", "praise", "other"]
                    },
                    "text": {
                        "type": "string",
                        "minLength": MIN_CARD_CHARS,
                        "maxLength": MAX_CARD_CHARS,
                        "description": "The problem or wish in one or two short sentences, in \
                                        the language of the conversation, in words the player \
                                        understands."
                    },
                    "details": {
                        "type": "string",
                        "maxLength": MAX_DETAILS_CHARS,
                        "description": "For Felix, in English: what kind of task it was, what you \
                                        tried, what happened instead and what you think is the \
                                        cause."
                    },
                    "asked": {
                        "type": "boolean",
                        "description": "true only when the player asked you to report or tell \
                                        this; false when it is your own idea."
                    }
                },
                "required": ["feedback_type", "text", "asked"],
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
    text: String,
    #[serde(default)]
    details: String,
    asked: bool,
}

/// The executor of both tools for one personal turn; it holds the answer's prepared message.
pub(crate) struct StudioHelpTools {
    bridge: Option<Arc<dyn PersonalToolBridge>>,
    cancellation: CancellationToken,
    /// The AI model as the message names it ([`ai_name`]).
    ai: String,
    earlier: Vec<EarlierFeedback>,
    /// The tools the turn called, with whether each failed.
    steps: Vec<(String, bool)>,
    draft: Option<DraftArgs>,
}

impl StudioHelpTools {
    pub(crate) fn new(
        bridge: Option<Arc<dyn PersonalToolBridge>>,
        cancellation: CancellationToken,
        ai: String,
        earlier: Vec<EarlierFeedback>,
    ) -> Self {
        Self {
            bridge,
            cancellation,
            ai,
            earlier,
            steps: Vec::new(),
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
        let mut args: DraftArgs = match tool_arguments(
            arguments,
            "expected { feedback_type: bug, suggestion, praise or other, text, details?, asked }.",
        ) {
            Ok(args) => args,
            Err(refusal) => return refusal,
        };
        args.text = on_one_line(&args.text);
        args.details = args.details.trim().to_owned();
        let chars = args.text.chars().count();
        if !(MIN_CARD_CHARS..=MAX_CARD_CHARS).contains(&chars) {
            return invalid_arguments(&format!(
                "text must have {MIN_CARD_CHARS} to {MAX_CARD_CHARS} characters, it has {chars}."
            ));
        }
        let chars = args.details.chars().count();
        if chars > MAX_DETAILS_CHARS {
            return invalid_arguments(&format!(
                "details may have at most {MAX_DETAILS_CHARS} characters, it has {chars}."
            ));
        }
        if !args.asked {
            let answered = |answer| self.earlier.iter().any(|one| one.answer == answer);
            let refused = if answered(PersonalFeedbackAnswer::Declined) {
                Some("the player declined a message in this conversation")
            } else if answered(PersonalFeedbackAnswer::Open) {
                Some("an earlier message still waits for the player's answer")
            } else {
                None
            };
            if let Some(reason) = refused {
                return json!({
                    "status": "not_shown",
                    "note": format!(
                        "Nothing was prepared: {reason}. Do not bring it up; answer the player's \
                         question."
                    ),
                })
                .to_string();
            }
        }
        self.draft = Some(args);
        json!({
            "status": "drafted",
            "note": "Nothing was sent. The player sees the text on a card below your answer and \
                     sends it, changes it or declines. Finish your answer now; never say that \
                     something was reported.",
        })
        .to_string()
    }

    /// Notes a tool the turn called, for the message.
    pub(crate) fn note_step(&mut self, name: &str, failed: bool) {
        let is_name = (1..=MAX_STEP_CHARS).contains(&name.len())
            && name
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_');
        if is_name && name != DRAFT_FEEDBACK {
            self.steps.push((name.to_owned(), failed));
        }
    }

    /// An answer without words is one when it shows a prepared message.
    pub(crate) fn without_words(&self) -> WithoutWords {
        if self.draft.is_some() {
            WithoutWords::Answer
        } else {
            WithoutWords::Nothing
        }
    }

    /// The prepared message with what Studio itself knows of the answer.
    pub(crate) fn into_proposal(self) -> Option<PersonalFeedbackProposal> {
        let DraftArgs {
            feedback_type,
            text,
            details,
            asked,
        } = self.draft?;
        let mut parts = vec![
            if asked {
                "Written by the Coach at the player's request"
            } else {
                "Suggested by the Coach"
            }
            .to_owned(),
            text.clone(),
        ];
        if !details.is_empty() {
            parts.push(format!("Details from the Coach:\n{details}"));
        }
        let mut facts = format!("Added by Studio:\nAI model: {}", self.ai);
        let newest = &self.steps[self.steps.len().saturating_sub(MAX_NAMED_STEPS)..];
        if !newest.is_empty() {
            let steps: Vec<String> = newest
                .iter()
                .map(|(name, failed)| format!("{name}{}", if *failed { " (failed)" } else { "" }))
                .collect();
            facts.push_str("\nLast tools of this answer: ");
            facts.push_str(&steps.join(", "));
        }
        parts.push(facts);
        Some(PersonalFeedbackProposal {
            feedback_type,
            text,
            message: parts.join("\n\n"),
        })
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

/// Resolves the Studio marks of an answer's `segments` in the window that started the turn. A
/// target the window does not know is dropped. Only a cancellation ends the turn.
pub(crate) async fn link_studio(
    segments: Vec<PersonalSegment>,
    bridge: Option<&Arc<dyn PersonalToolBridge>>,
    turn_id: &str,
    cancellation: &CancellationToken,
) -> Result<Vec<PersonalSegment>, LinkingCancelled> {
    let asked = marked_targets(&segments, MAX_ANSWER_STUDIO_LINKS, marked_target);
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
    let links: HashMap<String, PersonalStudioLink> = found
        .into_iter()
        .map(|link| {
            let ResolvedStudioLink { target, label } = link;
            (target.clone(), PersonalStudioLink { target, label })
        })
        .collect();
    Ok(with_studio_links(segments, &links))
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
