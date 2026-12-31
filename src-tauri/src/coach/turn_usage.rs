//! What one personal Coach turn cost, as the provider reported it (step 7, S5): the model rounds,
//! the executed tool calls and the token sums, written as one log line of numbers after the turn.
//! The one-shot model calls outside a conversation (notes import, picture and scoresheet readings)
//! are counted the same way and write their own line (plan 13, T6, [`format_call_line`]).
//!
//! The counts are owned outside the deadline, so a turn or call dropped at its deadline is counted
//! up to the round that was running. Nothing of this reaches the renderer or the interface.

use std::sync::{Mutex, PoisonError};

use async_trait::async_trait;
use tokio_util::sync::CancellationToken;

use super::{
    backend::{Message, ModelBackend, Round, RoundFailure, RoundRequest, TextSink, Usage},
    error::CoachError,
};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct TurnCounts {
    /// Model rounds started, the board's repair round included.
    pub rounds: u32,
    /// Tool calls the executor ran.
    pub tool_calls: u32,
    /// Each sum is `None` until a round reported its count.
    pub input_tokens: Option<u64>,
    pub cached_input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    /// The bytes of the message texts in the turn's first request.
    pub first_request_bytes: Option<usize>,
    /// The pictures the turn's first request carried (those of the player's question).
    pub first_request_pictures: usize,
}

/// The counts of one turn, shared by the turn's rounds and its executor.
#[derive(Default)]
pub(crate) struct TurnUsage(Mutex<TurnCounts>);

fn add(sum: &mut Option<u64>, count: Option<u64>) {
    if let Some(count) = count {
        *sum = Some(sum.unwrap_or(0).saturating_add(count));
    }
}

impl TurnUsage {
    fn update(&self, change: impl FnOnce(&mut TurnCounts)) {
        change(&mut self.0.lock().unwrap_or_else(PoisonError::into_inner));
    }

    pub(crate) fn counts(&self) -> TurnCounts {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn tool_call(&self) {
        self.update(|counts| counts.tool_calls = counts.tool_calls.saturating_add(1));
    }

    fn round_started(&self, messages: &[Message]) {
        self.update(|counts| {
            counts.rounds = counts.rounds.saturating_add(1);
            if counts.first_request_bytes.is_none() {
                counts.first_request_bytes = Some(messages_bytes(messages));
                counts.first_request_pictures = messages_pictures(messages);
            }
        });
    }

    fn reported(&self, usage: Usage) {
        self.update(|counts| {
            add(&mut counts.input_tokens, usage.input);
            add(&mut counts.cached_input_tokens, usage.cached_input);
            add(&mut counts.output_tokens, usage.output);
        });
    }
}

/// The bytes of the texts of `messages`: what the request carries besides instructions and tools.
pub(crate) fn messages_bytes(messages: &[Message]) -> usize {
    messages
        .iter()
        .map(|message| match message {
            Message::User(text) | Message::UserWithImages { text, .. } => text.len(),
            Message::Assistant { text, .. } => text.len(),
            Message::ToolResult { content, .. } => content.len(),
        })
        .sum()
}

/// The pictures `messages` carry.
fn messages_pictures(messages: &[Message]) -> usize {
    messages
        .iter()
        .map(|message| match message {
            Message::UserWithImages { images, .. } => images.len(),
            _ => 0,
        })
        .sum()
}

/// A backend that counts every round it passes on to `inner`.
pub(crate) struct MeteredBackend<'a> {
    pub inner: &'a dyn ModelBackend,
    pub usage: &'a TurnUsage,
}

#[async_trait]
impl ModelBackend for MeteredBackend<'_> {
    async fn round(
        &self,
        request: RoundRequest<'_>,
        on_text: &mut TextSink<'_>,
        cancellation: &CancellationToken,
    ) -> Result<Round, RoundFailure> {
        // Counted before it is sent: a round dropped at the deadline was still asked.
        self.usage.round_started(request.messages);
        let round = self.inner.round(request, on_text, cancellation).await;
        if let Ok(Round {
            usage: Some(usage), ..
        }) = &round
        {
            self.usage.reported(*usage);
        }
        round
    }
}

/// How a turn ended, for the log line.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum TurnEnding {
    Answered,
    Failed(CoachError),
    Cancelled,
    PastDeadline,
}

impl TurnEnding {
    /// The ending of a turn from its terminal error, if any. `deadline_passed` says that the
    /// driver ended the turn at its deadline.
    pub(crate) fn of(error: Option<CoachError>, deadline_passed: bool) -> Self {
        match error {
            None => Self::Answered,
            Some(CoachError::Cancelled) => Self::Cancelled,
            Some(_) if deadline_passed => Self::PastDeadline,
            Some(error) => Self::Failed(error),
        }
    }

    /// The ending's fixed word; a failure carries its code, for example `failed:ProviderFailure`.
    fn word(self) -> String {
        match self {
            Self::Answered => "answered".into(),
            Self::Failed(error) => format!("failed:{error:?}"),
            Self::Cancelled => "cancelled".into(),
            Self::PastDeadline => "past_deadline".into(),
        }
    }
}

/// Whether a turn continued its conversation's transcript or started a new epoch (step 7, S2).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ConversationContext {
    Transcript,
    NewEpoch,
}

fn count_text(count: Option<u64>) -> String {
    count.map_or_else(|| "unknown".to_owned(), |count| count.to_string())
}

/// What a turn worked on, for the log line.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum TurnKind {
    Board,
    Page,
    /// A step of a job.
    Job,
}

impl TurnKind {
    fn word(self) -> &'static str {
        match self {
            Self::Board => "board",
            Self::Page => "page",
            Self::Job => "job",
        }
    }
}

/// The turn's log line: only the kind, the ending, whether a transcript was used, and numbers.
/// No question, answer, name, or identifier of a game, a conversation or a connection.
pub(crate) fn format_line(
    kind: TurnKind,
    ending: TurnEnding,
    context: ConversationContext,
    counts: TurnCounts,
) -> String {
    format!(
        "personal_coach: turn kind={} outcome={} context={} rounds={} tool_calls={} \
         input_tokens={} cached_input_tokens={} output_tokens={} first_request_bytes={} first_request_pictures={}",
        kind.word(),
        ending.word(),
        match context {
            ConversationContext::Transcript => "transcript",
            ConversationContext::NewEpoch => "new_epoch",
        },
        counts.rounds,
        counts.tool_calls,
        count_text(counts.input_tokens),
        count_text(counts.cached_input_tokens),
        count_text(counts.output_tokens),
        counts.first_request_bytes.unwrap_or(0),
        counts.first_request_pictures,
    )
}

/// The log line of one model call outside a conversation: its fixed command name, the ending and
/// numbers, no text, file name, model output or connection. `None` when no round was asked: the
/// call ended before it reached the provider.
pub(crate) fn format_call_line(
    kind: &'static str,
    ending: TurnEnding,
    counts: TurnCounts,
) -> Option<String> {
    (counts.rounds > 0).then(|| {
        format!(
            "coach: model_call kind={kind} outcome={} rounds={} input_tokens={} \
             cached_input_tokens={} output_tokens={}",
            ending.word(),
            counts.rounds,
            count_text(counts.input_tokens),
            count_text(counts.cached_input_tokens),
            count_text(counts.output_tokens),
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sums_stay_unknown_until_reported_and_add_up_afterwards() {
        let usage = TurnUsage::default();
        usage.round_started(&[Message::User("abcd".into())]);
        usage.round_started(&[Message::User("abcdefgh".into())]);
        usage.tool_call();
        assert_eq!(
            usage.counts(),
            TurnCounts {
                rounds: 2,
                tool_calls: 1,
                first_request_bytes: Some(4),
                ..TurnCounts::default()
            }
        );
        usage.reported(Usage {
            input: Some(100),
            cached_input: None,
            output: Some(7),
        });
        usage.reported(Usage {
            input: Some(50),
            cached_input: Some(40),
            output: None,
        });
        let counts = usage.counts();
        assert_eq!(counts.input_tokens, Some(150));
        assert_eq!(counts.cached_input_tokens, Some(40));
        assert_eq!(counts.output_tokens, Some(7));
        assert_eq!(
            format_line(
                TurnKind::Board,
                TurnEnding::PastDeadline,
                ConversationContext::NewEpoch,
                counts
            ),
            "personal_coach: turn kind=board outcome=past_deadline context=new_epoch rounds=2 \
             tool_calls=1 input_tokens=150 cached_input_tokens=40 output_tokens=7 \
             first_request_bytes=4 first_request_pictures=0"
        );
        assert_eq!(
            format_line(
                TurnKind::Page,
                TurnEnding::Answered,
                ConversationContext::Transcript,
                TurnCounts::default()
            ),
            "personal_coach: turn kind=page outcome=answered context=transcript rounds=0 \
             tool_calls=0 input_tokens=unknown cached_input_tokens=unknown output_tokens=unknown \
             first_request_bytes=0 first_request_pictures=0"
        );
        let pictured = TurnUsage::default();
        pictured.round_started(&[Message::UserWithImages {
            text: "q".into(),
            images: vec!["data:image/jpeg;base64,AA==".into(); 2],
        }]);
        pictured.round_started(&[Message::User("later".into())]);
        assert_eq!(pictured.counts().first_request_pictures, 2);
    }

    #[test]
    fn the_ending_follows_the_terminal_error_and_the_deadline() {
        assert_eq!(TurnEnding::of(None, false), TurnEnding::Answered);
        assert_eq!(
            TurnEnding::of(Some(CoachError::Cancelled), true),
            TurnEnding::Cancelled
        );
        assert_eq!(
            TurnEnding::of(Some(CoachError::LimitExceeded), true),
            TurnEnding::PastDeadline
        );
        assert_eq!(
            TurnEnding::of(Some(CoachError::LimitExceeded), false),
            TurnEnding::Failed(CoachError::LimitExceeded)
        );
        assert_eq!(
            TurnEnding::of(Some(CoachError::ProviderFailure), false),
            TurnEnding::Failed(CoachError::ProviderFailure)
        );
        assert!(format_line(
            TurnKind::Board,
            TurnEnding::Failed(CoachError::ProviderFailure),
            ConversationContext::NewEpoch,
            TurnCounts::default()
        )
        .starts_with("personal_coach: turn kind=board outcome=failed:ProviderFailure context="));
    }
}
