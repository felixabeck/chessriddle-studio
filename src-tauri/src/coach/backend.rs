//! What every model backend has in common: the conversation it is sent, the tools it may call,
//! and the one round it answers with.

use async_trait::async_trait;
use serde_json::{Map, Value};
use tokio_util::sync::CancellationToken;

use super::error::CoachError;

/// Text one round may stream before the turn is ended (256 KiB).
pub(crate) const MAX_ROUND_TEXT_BYTES: usize = 256 * 1024;
/// The largest argument document of one tool call (64 KiB).
pub(crate) const MAX_TOOL_ARGUMENT_BYTES: usize = 64 * 1024;
/// Tool calls kept from one round; a provider that streams more has its round ended.
pub(crate) const MAX_STREAMED_TOOL_CALLS: usize = 16;
/// The largest provider document that travels back with one tool call (256 KiB).
pub(crate) const MAX_TOOL_CALL_EXTRA_BYTES: usize = 256 * 1024;

/// A read-only tool as it is described to the model.
pub(crate) struct ToolSpec {
    pub name: &'static str,
    pub description: &'static str,
    /// JSON Schema of the arguments object.
    pub parameters: Value,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ToolCall {
    pub id: String,
    pub name: String,
    /// The arguments as the model wrote them: untrusted text that should be a JSON object.
    pub arguments: String,
    /// What the provider attached to this call and wants back unchanged with it for the rest of
    /// the turn. Gemini puts the signature of its reasoning here and refuses the next round of a
    /// turn without it. It is never read, only returned to the provider it came from.
    pub extra_content: Option<Value>,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Message {
    User(String),
    /// A user message that carries text together with one or more validated JPEG data URLs.
    UserWithImages {
        text: String,
        images: Vec<String>,
    },
    Assistant {
        text: String,
        tool_calls: Vec<ToolCall>,
        /// Provider fields that have to be sent back unchanged within the same turn.
        extra: Map<String, Value>,
    },
    ToolResult {
        call_id: String,
        content: String,
    },
}

/// ChatGPT Responses API tool namespace metadata for one kind of turn.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct ToolNamespace {
    pub name: &'static str,
    pub description: &'static str,
}

/// Namespace used by the board Coach, the Assistant, and scoresheet turns.
pub(crate) const CHESS_TOOL_NAMESPACE: ToolNamespace = ToolNamespace {
    name: "chess",
    description: "Read-only chess tools: the engine and the reference database.",
};

pub(crate) struct RoundRequest<'a> {
    pub model: &'a str,
    /// `None` sends no effort: the provider's default applies.
    pub effort: Option<&'a str>,
    pub system: &'a str,
    pub messages: &'a [Message],
    pub tools: &'a [ToolSpec],
    pub namespace: ToolNamespace,
    /// A one-way hash of the conversation, for a provider that caches request beginnings per key.
    /// Only the personal Coach's turn sets it, and only the ChatGPT route sends it (step 7, S6);
    /// there it also selects the request shape that route caches: two headers derived from the
    /// key and the instructions as the first input item (step 12).
    pub cache_key: Option<&'a str>,
}

impl RoundRequest<'_> {
    pub(crate) fn has_images(&self) -> bool {
        self.messages
            .iter()
            .any(|message| matches!(message, Message::UserWithImages { images, .. } if !images.is_empty()))
    }
}

/// The token counts a provider reported for one round; each is `None` when it was not reported.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Usage {
    pub input: Option<u64>,
    /// The part of `input` the provider read from its cache.
    pub cached_input: Option<u64>,
    pub output: Option<u64>,
}

impl Usage {
    /// The counts of a provider's `usage` object at the given JSON pointers (`"/input_tokens"`),
    /// when any of them is a well-formed count. Anything else is no usage, never an error.
    pub(crate) fn read(usage: &Value, input: &str, cached: &str, output: &str) -> Option<Self> {
        let count = |pointer: &str| usage.pointer(pointer).and_then(Value::as_u64);
        let read = Self {
            input: count(input),
            cached_input: count(cached),
            output: count(output),
        };
        (read != Self::default()).then_some(read)
    }
}

/// One completed model round: its text, and the tool calls it asks for (none ends the loop).
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Round {
    pub text: String,
    /// The provider marked the text, or a part of it, as the model declining to answer.
    pub refused: bool,
    pub tool_calls: Vec<ToolCall>,
    pub extra: Map<String, Value>,
    /// What the provider said the round cost, when it said so (step 7, S5).
    pub usage: Option<Usage>,
}

impl Round {
    /// Whether the round holds neither words nor a tool call: nothing an answer could be made of.
    pub(crate) fn says_nothing(&self) -> bool {
        self.tool_calls.is_empty() && self.text.trim().is_empty()
    }

    pub(crate) fn into_message(self) -> Message {
        Message::Assistant {
            text: self.text,
            tool_calls: self.tool_calls,
            extra: self.extra,
        }
    }
}

/// A failed round together with the text it had streamed until then.
#[derive(Debug, PartialEq)]
pub(crate) struct RoundFailure {
    pub error: CoachError,
    pub text: String,
}

impl RoundFailure {
    pub(crate) fn new(error: CoachError) -> Self {
        Self {
            error,
            text: String::new(),
        }
    }
}

/// Receives the answer text of a round as it arrives.
pub(crate) type TextSink<'a> = dyn for<'text> FnMut(&'text str) + Send + 'a;

#[async_trait]
pub(crate) trait ModelBackend: Send + Sync {
    /// Runs one round. `on_text` receives the answer text as it arrives; a round only counts as
    /// complete when the provider said so, and cancellation ends it at once.
    async fn round(
        &self,
        request: RoundRequest<'_>,
        on_text: &mut TextSink<'_>,
        cancellation: &CancellationToken,
    ) -> Result<Round, RoundFailure>;
}
