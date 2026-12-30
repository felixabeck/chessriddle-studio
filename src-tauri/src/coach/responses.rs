//! The Responses wire format, as the sign-in providers speak it.
//!
//! Every request is stateless (`store: false`) and streamed. The history of a turn is therefore
//! sent again in `input` each round: what the model put out in an earlier round (its tool calls,
//! and its reasoning where the provider hands that out in a form that can be sent back) followed
//! by the results of the calls. A round counts as complete only when the provider says
//! `response.completed`.
//!
//! Where the providers of this format differ (how tools are declared, what a refusal means) is
//! decided by [`PlanProvider`].

use std::{
    future::Future,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};

use async_trait::async_trait;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use tokio_util::sync::CancellationToken;

use super::{
    accounts::BearerSource,
    backend::{
        Message, ModelBackend, Round, RoundFailure, RoundRequest, TextSink, ToolCall, Usage,
        MAX_ROUND_TEXT_BYTES, MAX_STREAMED_TOOL_CALLS, MAX_TOOL_ARGUMENT_BYTES,
    },
    error::CoachError,
    http::{
        classify_code, classify_code_or_words, classify_refusal, diagnostic_without, error_text,
        timed_out, transport_error, MAX_ERROR_BODY_BYTES,
    },
    sse::{event_json, SseStream},
};
use crate::infra::{net::read_bounded_body, token_session::Bearer};

/// The key under which a round keeps what the model put out, for the next request of its turn.
const OUTPUT: &str = "output";
/// Output items kept from one round.
const MAX_OUTPUT_ITEMS: usize = 64;
/// What one round's output may weigh when it is sent back (1 MiB).
const MAX_OUTPUT_BYTES: usize = 1024 * 1024;
/// Asks for reasoning in a form that can be sent back without the provider storing anything.
const ENCRYPTED_REASONING: &str = "reasoning.encrypted_content";
/// The line some providers end the stream with, after the events.
const DONE: &str = "[DONE]";
/// The field that names the conversation a request belongs to, for the provider's prompt cache.
const PROMPT_CACHE_KEY: &str = "prompt_cache_key";
/// The two headers that tie the requests of one conversation together on the ChatGPT route; with
/// them its cache holds (step 12). Each carries a UUID derived from the cache key.
const SESSION_ID: &str = "session-id";
const THREAD_ID: &str = "thread-id";
/// What the cache key is hashed with to give the two header values.
const REQUEST_IDS_PREFIX: &str = "chessriddle-studio-coach-request-ids:";

/// The sign-in providers that speak this format.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum PlanProvider {
    /// Tools grouped in one namespace; a refusal names what it is about by its code.
    ChatGpt,
    /// Each tool on its own, at the top level; every 403 is about the subscription or its credits.
    Grok,
}

pub(crate) struct Responses<B> {
    client: reqwest::Client,
    url: String,
    tokens: B,
    provider: PlanProvider,
    /// Set once the provider refused `prompt_cache_key`; shared by every backend of the provider,
    /// so that no later request sends the field again while Studio runs (step 7, S6).
    cache_key_refused: Arc<AtomicBool>,
    /// Set once a request in the cached shape was refused and today's shape answered instead;
    /// shared the same way, so that the shape is not tried again while Studio runs (step 12).
    shape_refused: Arc<AtomicBool>,
}

impl<B: BearerSource> Responses<B> {
    pub(crate) fn new(
        client: reqwest::Client,
        url: String,
        tokens: B,
        provider: PlanProvider,
    ) -> Self {
        Self {
            client,
            url,
            tokens,
            provider,
            cache_key_refused: Arc::default(),
            shape_refused: Arc::default(),
        }
    }

    /// Shares the refusal of `prompt_cache_key` with the other backends built for the provider.
    pub(crate) fn sharing_cache_key_refusal(mut self, refused: Arc<AtomicBool>) -> Self {
        self.cache_key_refused = refused;
        self
    }

    /// Shares the refusal of the cached request shape with the other backends built for the
    /// provider.
    pub(crate) fn sharing_shape_refusal(mut self, refused: Arc<AtomicBool>) -> Self {
        self.shape_refused = refused;
        self
    }
}

/// The values of the `session-id` and `thread-id` headers of a conversation's requests.
struct RequestIds {
    session: String,
    thread: String,
}

/// Derives the header values from the cache key (itself a one-way hash of the conversation's
/// identifier): the SHA-256 digest of a fixed prefix and the key, its first 16 bytes for
/// `session-id` and the next 16 for `thread-id`, each as a UUID of version 4 form. The same for
/// every request of a conversation, nothing kept, and no digit of the key in them.
fn request_ids(cache_key: &str) -> RequestIds {
    let digest: [u8; 32] = Sha256::digest(format!("{REQUEST_IDS_PREFIX}{cache_key}")).into();
    let uuid = |offset: usize| {
        uuid::Builder::from_random_bytes(std::array::from_fn(|index| digest[offset + index]))
            .into_uuid()
            .hyphenated()
            .to_string()
    };
    RequestIds {
        session: uuid(0),
        thread: uuid(16),
    }
}

/// The secrets a request carried, to be removed from anything the provider says about it.
fn secrets<'a>(token: &'a str, ids: Option<&'a RequestIds>) -> Vec<&'a str> {
    let mut secrets = vec![token];
    if let Some(ids) = ids {
        secrets.extend([ids.session.as_str(), ids.thread.as_str()]);
    }
    secrets
}

fn tools(request: &RoundRequest<'_>, provider: PlanProvider) -> Vec<Value> {
    let mut functions: Vec<Value> = request
        .tools
        .iter()
        .map(|tool| {
            json!({
                "type": "function",
                "name": tool.name,
                "description": tool.description,
                "parameters": tool.parameters,
            })
        })
        .collect();
    match provider {
        PlanProvider::ChatGpt => {
            // The schemas have optional arguments, which the strict mode there does not allow.
            for function in &mut functions {
                function["strict"] = false.into();
            }
            vec![json!({
                "type": "namespace",
                "name": request.namespace.name,
                "description": request.namespace.description,
                "tools": functions,
            })]
        }
        // The flat declaration is sent exactly as its provider documents it.
        PlanProvider::Grok => functions,
    }
}

/// An output item as it is sent back. A reasoning item can only be sent back in its encrypted
/// form; without that the round's items go back without their ids, which is what ties a tool call
/// to its reasoning.
fn resendable(items: &[Value]) -> Vec<Value> {
    let reasoning_complete = items
        .iter()
        .filter(|item| item["type"] == "reasoning")
        .all(|item| item.get("encrypted_content").is_some_and(Value::is_string));
    items
        .iter()
        .filter(|item| reasoning_complete || item["type"] != "reasoning")
        .map(|item| {
            let mut item = item.clone();
            if let Some(object) = item.as_object_mut() {
                object.remove("status");
                if !reasoning_complete {
                    object.remove("id");
                }
            }
            item
        })
        .collect()
}

/// What one request of a round asks for besides the conversation: the retries take these back.
#[derive(Clone, Copy)]
struct Asks {
    /// Encrypted reasoning, to be sent back in the next round of the turn.
    reasoning: bool,
    /// The conversation's cache key (ChatGPT route only).
    cache_key: bool,
    /// The shape the ChatGPT route caches (step 12): the two headers derived from the cache key,
    /// and the instructions as the first item of `input`. Only together with `cache_key`.
    shape: bool,
}

fn request_body(request: &RoundRequest<'_>, provider: PlanProvider, asks: Asks) -> Value {
    let mut input = Vec::new();
    if asks.shape {
        // Models that append the top-level instructions after `input` keep them out of the
        // cache; the provider's guide asks for a developer message at the beginning instead.
        input.push(json!({ "role": "developer", "content": request.system }));
    }
    for message in request.messages {
        match message {
            Message::User(text) => input.push(json!({ "role": "user", "content": text })),
            Message::UserWithImages { text, images } => {
                let mut parts = Vec::with_capacity(1 + images.len());
                parts.push(json!({ "type": "input_text", "text": text }));
                for url in images {
                    parts.push(json!({ "type": "input_image", "image_url": url }));
                }
                input.push(json!({ "role": "user", "content": parts }));
            }
            Message::Assistant {
                text,
                tool_calls,
                extra,
            } => match extra.get(OUTPUT).and_then(Value::as_array) {
                // A round of this turn: exactly what the model put out.
                Some(items) => input.extend(resendable(items)),
                // An answer of an earlier turn, or of another backend: its text and its calls.
                None => {
                    if !text.is_empty() {
                        input.push(json!({ "role": "assistant", "content": text }));
                    }
                    for call in tool_calls {
                        input.push(json!({
                            "type": "function_call",
                            "call_id": call.id,
                            "name": call.name,
                            "arguments": call.arguments,
                        }));
                    }
                }
            },
            Message::ToolResult { call_id, content } => input.push(json!({
                "type": "function_call_output",
                "call_id": call_id,
                "output": content,
            })),
        }
    }
    let mut body = Map::new();
    body.insert("model".into(), request.model.into());
    // A system-role item is refused on the plan route; the instructions field is what it takes.
    // A developer item is accepted, and is what the cached shape sends instead (step 12).
    if !asks.shape {
        body.insert("instructions".into(), request.system.into());
    }
    body.insert("input".into(), input.into());
    body.insert("store".into(), false.into());
    body.insert("stream".into(), true.into());
    if !request.tools.is_empty() {
        body.insert("tools".into(), tools(request, provider).into());
    }
    if asks.reasoning {
        body.insert("include".into(), json!([ENCRYPTED_REASONING]));
    }
    if let Some(effort) = request.effort {
        body.insert("reasoning".into(), json!({ "effort": effort }));
    }
    if let Some(key) = request.cache_key.filter(|_| asks.cache_key) {
        body.insert(PROMPT_CACHE_KEY.into(), key.into());
    }
    Value::Object(body)
}

/// The code and the parameter a structured error names.
fn error_fields(error: &Value) -> (&str, &str) {
    let field = |name: &str| error.get(name).and_then(Value::as_str).unwrap_or_default();
    (field("code"), field("param"))
}

/// A refused request of a signed-in connection. `param` is the request field the provider named.
pub(crate) fn classify_plan_refusal(
    provider: PlanProvider,
    status: u16,
    body: &[u8],
    effort_sent: bool,
    has_images: bool,
) -> (CoachError, String) {
    let message = error_text(body);
    let value = serde_json::from_slice::<Value>(body).unwrap_or(Value::Null);
    let (code, param) = value.get("error").map_or(("", ""), error_fields);
    let error = classify_code(code).unwrap_or_else(|| match status {
        // The token itself was accepted as fresh a moment ago: this is no "sign in again".
        401 => CoachError::ProviderFailure,
        // Grok answers an account without credits with the same 403 as an ineligible one, and a
        // spent spending limit with the 429 of a rate limit; only its words tell them apart.
        403 | 429
            if provider == PlanProvider::Grok && message.to_lowercase().contains("credits") =>
        {
            CoachError::CreditsExhausted
        }
        // Signed in, but this account, plan or region may not use the plan from other apps.
        403 if code.is_empty() || provider == PlanProvider::Grok => {
            CoachError::SubscriptionNotEligible
        }
        // On the ChatGPT route a 403 with another code is about how this app asks, not about
        // the account.
        403 => CoachError::ProviderFailure,
        429 | 503 => CoachError::RateLimited,
        status if timed_out(status) => CoachError::ProviderTimeout,
        400 if param.starts_with("reasoning") && effort_sent => CoachError::EffortRejected,
        400 if param.starts_with("tools") => CoachError::NoFunctionCalling,
        400 | 404 | 413 | 422 => {
            match classify_refusal(status, &message, effort_sent, has_images) {
                // There is no key on this route.
                CoachError::KeyRejected => CoachError::ProviderFailure,
                other => other,
            }
        }
        _ => CoachError::ProviderFailure,
    });
    (error, message)
}

/// Whether a refusal is about one optional field of the request: a 400 whose parameter starts
/// with `param` or whose text names `named`.
fn refuses_field(status: u16, body: &[u8], param: &str, named: &str) -> bool {
    if status != 400 {
        return false;
    }
    let value = serde_json::from_slice::<Value>(body).unwrap_or(Value::Null);
    let (_, refused) = value.get("error").map_or(("", ""), error_fields);
    refused.starts_with(param) || error_text(body).contains(named)
}

/// Whether a refusal is about the request asking for encrypted reasoning.
fn refuses_reasoning_include(status: u16, body: &[u8]) -> bool {
    refuses_field(status, body, "include", ENCRYPTED_REASONING)
}

/// Whether a refusal is about the request's `prompt_cache_key`.
fn refuses_cache_key(status: u16, body: &[u8]) -> bool {
    refuses_field(status, body, PROMPT_CACHE_KEY, PROMPT_CACHE_KEY)
}

/// Whether a refusal of a request in the cached shape may be about that shape: a 400 the route
/// does not otherwise understand (`classified` is a plain provider failure) that names no field,
/// or one of the two fields the shape changes. No error text is read.
fn refuses_shape(status: u16, body: &[u8], classified: CoachError) -> bool {
    if status != 400 || classified != CoachError::ProviderFailure {
        return false;
    }
    let value = serde_json::from_slice::<Value>(body).unwrap_or(Value::Null);
    let (_, param) = value.get("error").map_or(("", ""), error_fields);
    param.is_empty() || param.starts_with("input") || param.starts_with("instructions")
}

/// Collects the events of one streamed round.
#[derive(Default)]
struct Accumulator {
    text: String,
    refused: bool,
    items: Vec<Value>,
    items_bytes: usize,
    completed: bool,
    usage: Option<Usage>,
}

impl Accumulator {
    fn keep(&mut self, item: &Value) -> Result<(), CoachError> {
        let bytes = item.to_string().len();
        if self.items.len() == MAX_OUTPUT_ITEMS || self.items_bytes + bytes > MAX_OUTPUT_BYTES {
            return Err(CoachError::LimitExceeded);
        }
        self.items_bytes += bytes;
        self.items.push(item.clone());
        Ok(())
    }

    /// Takes one event. `Err` carries the code and, for the log, what went wrong.
    fn accept(
        &mut self,
        data: &str,
        on_text: &mut TextSink<'_>,
    ) -> Result<(), (CoachError, Option<String>)> {
        let event = event_json(data)?;
        let said = |error: &Value| {
            let (code, _) = error_fields(error);
            let message = error
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or_default();
            (
                classify_code_or_words(code, message),
                Some(format!("{code}: {message}")),
            )
        };
        match event
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or_default()
        {
            // A model that declines says so in refusal events instead: that is its answer.
            kind @ ("response.output_text.delta" | "response.refusal.delta") => {
                self.refused |= kind == "response.refusal.delta";
                let text = event
                    .get("delta")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                if self.text.len() + text.len() > MAX_ROUND_TEXT_BYTES {
                    return Err((CoachError::LimitExceeded, None));
                }
                self.text.push_str(text);
                if !text.is_empty() {
                    on_text(text);
                }
            }
            "response.output_item.done" => {
                if let Some(item) = event.get("item") {
                    self.keep(item).map_err(|error| (error, None))?;
                }
            }
            "response.completed" => {
                // A provider that streamed no items lists them here.
                if self.items.is_empty() {
                    let listed = event
                        .pointer("/response/output")
                        .and_then(Value::as_array)
                        .cloned()
                        .unwrap_or_default();
                    for item in &listed {
                        self.keep(item).map_err(|error| (error, None))?;
                    }
                }
                self.usage = event.pointer("/response/usage").and_then(|usage| {
                    Usage::read(
                        usage,
                        "/input_tokens",
                        "/input_tokens_details/cached_tokens",
                        "/output_tokens",
                    )
                });
                self.completed = true;
            }
            "response.failed" => {
                return Err(event
                    .pointer("/response/error")
                    .map_or((CoachError::ProviderFailure, None), said));
            }
            "response.incomplete" => {
                let reason = event
                    .pointer("/response/incomplete_details/reason")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                return Err((
                    match reason {
                        "max_output_tokens" => CoachError::AnswerCutOff,
                        "content_filter" => CoachError::ContentFiltered,
                        _ => CoachError::ProviderFailure,
                    },
                    Some(format!("incomplete: {reason}")),
                ));
            }
            // The top-level error event carries its fields itself or under `error`.
            "error" => return Err(said(event.get("error").unwrap_or(&event))),
            // Every other event repeats what the events above already told.
            _ => {}
        }
        Ok(())
    }

    /// The parts of the message items: whether each is a refusal, and its text.
    fn listed_parts(&self) -> impl Iterator<Item = (bool, &str)> {
        self.items
            .iter()
            .filter(|item| item["type"] == "message")
            .filter_map(|item| item.get("content").and_then(Value::as_array))
            .flatten()
            .filter_map(|part| match part["type"].as_str()? {
                "output_text" => Some((false, part.get("text")?.as_str()?)),
                "refusal" => Some((true, part.get("refusal")?.as_str()?)),
                _ => None,
            })
    }

    /// The round, if the provider said it is complete.
    fn finish(mut self) -> Result<Round, RoundFailure> {
        if !self.completed {
            // A stream that just ends is not a complete answer.
            return Err(RoundFailure {
                error: CoachError::ProviderFailure,
                text: self.text,
            });
        }
        if self.text.is_empty() {
            // For a provider that sent no text deltas.
            self.text = self.listed_parts().map(|(_, text)| text).collect();
            if self.text.len() > MAX_ROUND_TEXT_BYTES {
                return Err(RoundFailure::new(CoachError::LimitExceeded));
            }
        }
        let refused = self.refused || self.listed_parts().any(|(refusal, _)| refusal);
        let mut tool_calls = Vec::new();
        for item in self
            .items
            .iter()
            .filter(|item| item["type"] == "function_call")
        {
            let field = |name: &str| item.get(name).and_then(Value::as_str).unwrap_or_default();
            let (id, name, arguments) = (field("call_id"), field("name"), field("arguments"));
            let failure = if id.is_empty() || name.is_empty() {
                Some(CoachError::ProviderFailure)
            } else if tool_calls.len() == MAX_STREAMED_TOOL_CALLS
                || arguments.len() > MAX_TOOL_ARGUMENT_BYTES
            {
                Some(CoachError::LimitExceeded)
            } else {
                None
            };
            if let Some(error) = failure {
                return Err(RoundFailure {
                    error,
                    text: self.text,
                });
            }
            tool_calls.push(ToolCall {
                id: id.to_owned(),
                name: name.to_owned(),
                arguments: arguments.to_owned(),
                extra_content: None,
            });
        }
        let mut extra = Map::new();
        extra.insert(OUTPUT.into(), self.items.into());
        Ok(Round {
            text: self.text,
            refused,
            tool_calls,
            extra,
            usage: self.usage,
        })
    }
}

/// Waits for a token until the turn is stopped. The account worker finishes a request whose
/// caller is gone, so a rotated token is still stored.
async fn unless_cancelled(
    cancellation: &CancellationToken,
    token: impl Future<Output = Result<Bearer, CoachError>>,
) -> Result<Bearer, CoachError> {
    tokio::select! {
        biased;
        () = cancellation.cancelled() => Err(CoachError::Cancelled),
        bearer = token => bearer,
    }
}

impl<B: BearerSource> Responses<B> {
    /// Sends one request and returns its answer once it is one to read: a request refused as
    /// unauthorized before anything of its answer was read is repeated once with a newer token.
    /// The token the answer belongs to is returned with it, so that nothing the provider says
    /// about the request reaches the log with that token in it. `ids` go on both attempts.
    async fn send(
        &self,
        body: &Value,
        ids: Option<&RequestIds>,
        cancellation: &CancellationToken,
    ) -> Result<(reqwest::Response, String), CoachError> {
        let mut bearer = unless_cancelled(cancellation, self.tokens.bearer()).await?;
        for retry in [false, true] {
            let mut request = self
                .client
                .post(&self.url)
                .bearer_auth(&bearer.token)
                .json(body);
            if let Some(ids) = ids {
                request = request
                    .header(SESSION_ID, &ids.session)
                    .header(THREAD_ID, &ids.thread);
            }
            let response = tokio::select! {
                biased;
                () = cancellation.cancelled() => return Err(CoachError::Cancelled),
                response = request.send() => response.map_err(transport_error)?,
            };
            if response.status().as_u16() == 401 && !retry {
                bearer =
                    unless_cancelled(cancellation, self.tokens.rejected(bearer.generation)).await?;
                continue;
            }
            return Ok((response, bearer.token));
        }
        Err(CoachError::ProviderFailure)
    }
}

#[async_trait]
impl<B: BearerSource> ModelBackend for Responses<B> {
    async fn round(
        &self,
        request: RoundRequest<'_>,
        on_text: &mut TextSink<'_>,
        cancellation: &CancellationToken,
    ) -> Result<Round, RoundFailure> {
        let cache_key = request.cache_key.filter(|_| {
            self.provider == PlanProvider::ChatGpt
                && !self.cache_key_refused.load(Ordering::Relaxed)
        });
        let mut asks = Asks {
            reasoning: true,
            cache_key: cache_key.is_some(),
            shape: cache_key.is_some() && !self.shape_refused.load(Ordering::Relaxed),
        };
        let ids = cache_key.filter(|_| asks.shape).map(request_ids);
        // The first shape refusal's diagnostic, once the shape was dropped in this round.
        let mut fell_back: Option<String> = None;
        // Every retry below turns one flag of `asks` from true to false, so a round sends at most
        // four requests, each repeated at most once inside `send` on a 401.
        let (response, token) = loop {
            let body = request_body(&request, self.provider, asks);
            let (response, token) = self
                .send(&body, ids.as_ref().filter(|_| asks.shape), cancellation)
                .await
                .map_err(RoundFailure::new)?;
            let status = response.status();
            if status.is_success() {
                break (response, token);
            }
            let refusal = tokio::select! {
                biased;
                () = cancellation.cancelled() => return Err(RoundFailure::new(CoachError::Cancelled)),
                body = read_bounded_body(response, MAX_ERROR_BODY_BYTES) => body.unwrap_or_default(),
            };
            // A provider that does not hand out encrypted reasoning is asked once more without.
            if asks.reasoning && refuses_reasoning_include(status.as_u16(), &refusal) {
                asks.reasoning = false;
                continue;
            }
            // A refused cache key is asked once more without, and never sent again.
            if asks.cache_key && refuses_cache_key(status.as_u16(), &refusal) {
                if !self.cache_key_refused.swap(true, Ordering::Relaxed) {
                    log::info!(
                        "coach: the provider refused prompt_cache_key; it is not sent again while \
                         Studio runs"
                    );
                }
                // The shape is tied to the key: without it the route sends what it sent before.
                asks.cache_key = false;
                asks.shape = false;
                continue;
            }
            let (error, message) = classify_plan_refusal(
                self.provider,
                status.as_u16(),
                &refusal,
                request.effort.is_some(),
                request.has_images(),
            );
            // The header values are removed from every line of the round, also after a fallback.
            let said = diagnostic_without(&message, &secrets(&token, ids.as_ref()));
            // A refusal that may be about the cached shape is asked once more in today's shape.
            if asks.shape && refuses_shape(status.as_u16(), &refusal, error) {
                fell_back = Some(said);
                asks.shape = false;
                continue;
            }
            log::warn!(
                "coach: responses refused with HTTP {}: {said}",
                status.as_u16()
            );
            return Err(RoundFailure::new(error));
        };
        if let Some(said) = fell_back {
            if !self.shape_refused.swap(true, Ordering::Relaxed) {
                log::info!(
                    "coach: the provider refused the cached request shape (HTTP 400: {said}); it \
                     is not used again while Studio runs"
                );
            }
        }
        let mut stream = SseStream::new(response);
        let mut round = Accumulator::default();
        loop {
            let data = match stream.next(cancellation).await {
                Ok(Some(data)) => data,
                Ok(None) => break,
                Err(error) => {
                    return Err(RoundFailure {
                        error,
                        text: round.text,
                    })
                }
            };
            if data.trim() == DONE {
                break;
            }
            if let Err((error, message)) = round.accept(&data, on_text) {
                log::warn!(
                    "coach: responses stream failed with {error:?}: {}",
                    diagnostic_without(
                        message.as_deref().unwrap_or("no message"),
                        &secrets(&token, ids.as_ref())
                    )
                );
                return Err(RoundFailure {
                    error,
                    text: round.text,
                });
            }
            if round.completed {
                break;
            }
        }
        let completed = round.completed;
        round.finish().inspect_err(|failure| {
            log::warn!(
                "coach: responses round ended with {:?}, completed={completed}",
                failure.error
            );
        })
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::coach::{backend::ToolSpec, test_server};
    use axum::{
        body::StreamBody,
        http::{header::AUTHORIZATION, header::CONTENT_TYPE, HeaderMap, StatusCode},
        response::IntoResponse,
        routing::post,
        Json, Router,
    };
    use std::sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    };

    /// What the provider double was sent: each request's authorization header, JSON body and
    /// headers.
    pub(crate) type Seen = Arc<Mutex<Vec<(Option<String>, Value, HeaderMap)>>>;

    /// The `session-id` and `thread-id` a request carried.
    pub(crate) type SentIds = (Option<String>, Option<String>);

    /// The [`SentIds`] of a request's headers.
    pub(crate) fn sent_ids(headers: &HeaderMap) -> SentIds {
        let header = |name: &str| {
            headers
                .get(name)
                .and_then(|value| value.to_str().ok())
                .map(str::to_owned)
        };
        (header(SESSION_ID), header(THREAD_ID))
    }

    /// A token source that counts how often a token was reported as refused.
    #[derive(Default)]
    pub(crate) struct Tokens {
        generation: AtomicU64,
        rejected: Mutex<Vec<u64>>,
        fail_with: Option<CoachError>,
    }

    #[async_trait]
    impl BearerSource for Arc<Tokens> {
        async fn bearer(&self) -> Result<Bearer, CoachError> {
            if let Some(error) = self.fail_with {
                return Err(error);
            }
            let generation = self.generation.load(Ordering::SeqCst);
            Ok(Bearer {
                token: format!("access-{generation}"),
                generation,
            })
        }

        async fn rejected(&self, generation: u64) -> Result<Bearer, CoachError> {
            self.rejected.lock().unwrap().push(generation);
            self.generation.store(generation + 1, Ordering::SeqCst);
            self.bearer().await
        }
    }

    fn sse(chunks: Vec<String>) -> impl IntoResponse {
        let stream =
            futures_util::stream::iter(chunks.into_iter().map(Ok::<_, std::convert::Infallible>));
        (
            [(CONTENT_TYPE, "text/event-stream")],
            StreamBody::new(stream),
        )
    }

    fn event(value: Value) -> String {
        // The event name line is what real streams send; the reader goes by the data's own type.
        format!(
            "event: {}\ndata: {value}\n\n",
            value["type"].as_str().unwrap()
        )
    }

    pub(crate) fn text_delta(text: &str) -> String {
        event(json!({ "type": "response.output_text.delta", "delta": text }))
    }

    pub(crate) fn item_done(item: Value) -> String {
        event(json!({ "type": "response.output_item.done", "item": item }))
    }

    pub(crate) fn completed() -> String {
        event(json!({ "type": "response.completed", "response": { "status": "completed" } }))
    }

    /// What the provider double answers one request with.
    pub(crate) enum Answer {
        Stream(Vec<String>),
        Refusal(StatusCode, Value),
    }

    /// A provider double that answers the requests in order and records what it was sent.
    pub(crate) fn provider(answers: Vec<Answer>) -> (test_server::TestServer, Seen) {
        let seen = Seen::default();
        let record = seen.clone();
        let answers = Arc::new(Mutex::new(answers.into_iter().rev().collect::<Vec<_>>()));
        let router = Router::new().route(
            "/v1/responses",
            post(move |headers: HeaderMap, Json(body): Json<Value>| {
                let (record, answers) = (record.clone(), answers.clone());
                async move {
                    let authorization = headers
                        .get(AUTHORIZATION)
                        .and_then(|value| value.to_str().ok())
                        .map(str::to_owned);
                    record.lock().unwrap().push((authorization, body, headers));
                    match answers.lock().unwrap().pop() {
                        Some(Answer::Stream(chunks)) => sse(chunks).into_response(),
                        Some(Answer::Refusal(status, body)) => (status, Json(body)).into_response(),
                        None => StatusCode::GONE.into_response(),
                    }
                }
            }),
        );
        (test_server::serve(router), seen)
    }

    pub(crate) fn backend(
        server: &test_server::TestServer,
        tokens: Arc<Tokens>,
    ) -> Responses<Arc<Tokens>> {
        Responses::new(
            reqwest::Client::builder().no_proxy().build().unwrap(),
            server.url("/v1/responses"),
            tokens,
            PlanProvider::ChatGpt,
        )
    }

    #[tokio::test]
    async fn the_flat_layout_declares_each_tool_on_its_own_and_reads_past_the_end_marker() {
        let (server, seen) = provider(vec![
            Answer::Stream(vec![
                text_delta("Castle."),
                completed(),
                "data: [DONE]\n\n".into(),
            ]),
            // The marker alone does not make an answer complete.
            Answer::Stream(vec![text_delta("Half an"), "data: [DONE]\n\n".into()]),
        ]);
        let flat = grok(&server);
        let (result, _) = ask(&flat, &question(), None).await;
        let round = result.unwrap();
        assert_eq!(round.text, "Castle.");
        assert!(!round.refused);
        let (_, body, _) = seen.lock().unwrap()[0].clone();
        assert_eq!(
            body["tools"],
            json!([{
                "type": "function",
                "name": "analyse",
                "description": "Run the engine.",
                "parameters": { "type": "object", "properties": { "line": { "type": "string" } } },
            }])
        );
        assert_eq!(body["store"], false);
        assert!(body.get("reasoning").is_none());

        // Whatever a 403 names, on this route it is about the subscription or its credits.
        for body in [
            json!({ "code": "permission_denied", "error": "no access" }),
            json!({ "error": { "code": "forbidden", "message": "no access" } }),
        ] {
            assert_eq!(
                classify_plan_refusal(
                    PlanProvider::Grok,
                    403,
                    body.to_string().as_bytes(),
                    false,
                    false
                )
                .0,
                CoachError::SubscriptionNotEligible
            );
        }

        let (result, _) = ask(&flat, &question(), None).await;
        let Err(failure) = result else {
            panic!("an answer without its completion is no answer");
        };
        assert_eq!(failure.error, CoachError::ProviderFailure);
        assert_eq!(failure.text, "Half an");
    }

    #[tokio::test]
    async fn a_refusal_is_the_answer_streamed_or_listed() {
        let listed = item_done(json!({
            "type": "message",
            "content": [{ "type": "refusal", "refusal": "I cannot help with that." }],
        }));
        let delta = event(json!({
            "type": "response.refusal.delta", "delta": "I cannot help with that.",
        }));
        let (server, _) = provider(vec![
            Answer::Stream(vec![delta, completed()]),
            Answer::Stream(vec![listed, completed()]),
        ]);
        let backend = backend(&server, Arc::default());
        for streams in [true, false] {
            let (result, streamed) = ask(&backend, &question(), None).await;
            let round = result.unwrap();
            assert_eq!(round.text, "I cannot help with that.");
            assert!(round.refused);
            assert_eq!(!streamed.is_empty(), streams);
        }
    }

    /// A token source that has no answer: for the first token, or only for a refused one.
    struct SilentTokens {
        first: bool,
    }

    #[async_trait]
    impl BearerSource for SilentTokens {
        async fn bearer(&self) -> Result<Bearer, CoachError> {
            if self.first {
                std::future::pending::<()>().await;
            }
            Ok(Bearer {
                token: "access".into(),
                generation: 0,
            })
        }

        async fn rejected(&self, _generation: u64) -> Result<Bearer, CoachError> {
            std::future::pending().await
        }
    }

    #[tokio::test]
    async fn a_stop_ends_the_wait_for_either_token() {
        for first in [true, false] {
            let (server, seen) = provider(vec![Answer::Refusal(
                StatusCode::UNAUTHORIZED,
                json!({ "error": "expired" }),
            )]);
            let backend = Responses::new(
                reqwest::Client::builder().no_proxy().build().unwrap(),
                server.url("/v1/responses"),
                SilentTokens { first },
                PlanProvider::ChatGpt,
            );
            let cancellation = CancellationToken::new();
            let messages = question();
            let mut ignored = |_: &str| {};
            let round = backend.round(
                RoundRequest {
                    model: "gpt-test",
                    effort: None,
                    system: "You are the Coach.",
                    messages: &messages,
                    tools: &[],
                    namespace: crate::coach::backend::NO_TOOLS_NAMESPACE,
                    cache_key: None,
                },
                &mut ignored,
                &cancellation,
            );
            let stop = async {
                // The second wait begins once the refused request has arrived.
                while !first && seen.lock().unwrap().is_empty() {
                    tokio::time::sleep(std::time::Duration::from_millis(5)).await;
                }
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                cancellation.cancel();
            };
            let (result, ()) = tokio::time::timeout(std::time::Duration::from_secs(10), async {
                tokio::join!(round, stop)
            })
            .await
            .expect("the stop ends the round");
            assert_eq!(
                result.unwrap_err(),
                RoundFailure::new(CoachError::Cancelled),
                "first token: {first}"
            );
        }
    }

    fn tool() -> ToolSpec {
        ToolSpec {
            name: "analyse",
            description: "Run the engine.",
            parameters: json!({ "type": "object", "properties": { "line": { "type": "string" } } }),
        }
    }

    async fn ask(
        backend: &Responses<Arc<Tokens>>,
        messages: &[Message],
        effort: Option<&str>,
    ) -> (Result<Round, RoundFailure>, String) {
        let tools = [tool()];
        let mut streamed = String::new();
        let result = backend
            .round(
                RoundRequest {
                    model: "gpt-test",
                    effort,
                    system: "You are the Coach.",
                    messages,
                    tools: &tools,
                    namespace: crate::coach::turn::tests::TEST_TOOL_NAMESPACE,
                    cache_key: None,
                },
                &mut |delta| streamed.push_str(delta),
                &CancellationToken::new(),
            )
            .await;
        (result, streamed)
    }

    /// One round asked with the conversation's cache key `key`.
    async fn ask_keyed(
        backend: &Responses<Arc<Tokens>>,
        key: Option<&str>,
    ) -> Result<Round, RoundFailure> {
        ask_keyed_with(backend, key, None, &CancellationToken::new()).await
    }

    /// [`ask_keyed`] with an effort and a cancellation.
    async fn ask_keyed_with(
        backend: &Responses<Arc<Tokens>>,
        key: Option<&str>,
        effort: Option<&str>,
        cancellation: &CancellationToken,
    ) -> Result<Round, RoundFailure> {
        let tools = [tool()];
        backend
            .round(
                RoundRequest {
                    model: "gpt-test",
                    effort,
                    system: "You are the Coach.",
                    messages: &question(),
                    tools: &tools,
                    namespace: crate::coach::turn::tests::TEST_TOOL_NAMESPACE,
                    cache_key: key,
                },
                &mut |_| {},
                cancellation,
            )
            .await
    }

    fn completed_with_usage(usage: Value) -> String {
        event(json!({
            "type": "response.completed",
            "response": { "status": "completed", "usage": usage },
        }))
    }

    fn answered() -> Answer {
        Answer::Stream(vec![text_delta("Castle."), completed()])
    }

    #[tokio::test]
    async fn usage_is_read_from_the_terminal_event_and_absent_or_malformed_usage_is_no_error() {
        let (server, _) = provider(vec![
            Answer::Stream(vec![
                text_delta("Castle."),
                completed_with_usage(json!({
                    "input_tokens": 31000,
                    "input_tokens_details": { "cached_tokens": 28000 },
                    "output_tokens": 420,
                    "output_tokens_details": { "reasoning_tokens": 300 },
                })),
            ]),
            // A provider without a cache reports no cached count; the others are still read.
            Answer::Stream(vec![
                text_delta("Castle."),
                completed_with_usage(json!({ "input_tokens": 900, "output_tokens": 12 })),
            ]),
            answered(),
            Answer::Stream(vec![
                text_delta("Castle."),
                completed_with_usage(json!({ "input_tokens": "lots", "output_tokens": null })),
            ]),
            Answer::Stream(vec![text_delta("Castle."), completed_with_usage(json!(17))]),
        ]);
        let backend = backend(&server, Arc::default());
        let round = ask_keyed(&backend, None).await.unwrap();
        assert_eq!(
            round.usage,
            Some(Usage {
                input: Some(31000),
                cached_input: Some(28000),
                output: Some(420),
            })
        );
        assert_eq!(
            ask_keyed(&backend, None).await.unwrap().usage,
            Some(Usage {
                input: Some(900),
                cached_input: None,
                output: Some(12),
            })
        );
        for _ in 0..3 {
            let round = ask_keyed(&backend, None).await.unwrap();
            assert_eq!(round.text, "Castle.");
            assert_eq!(round.usage, None);
        }
    }

    #[tokio::test]
    async fn the_cache_key_goes_only_to_the_chatgpt_route_and_a_refusal_turns_it_off_for_good() {
        let conversation = "00000000-0000-4000-8000-000000000001";
        let key = crate::coach::personal::conversation_cache_key(conversation);
        let other =
            crate::coach::personal::conversation_cache_key("00000000-0000-4000-8000-000000000002");
        // A one-way hash: the same for every request of a conversation, another for another
        // conversation, and never the identifier itself or a part of it.
        assert_eq!(
            key,
            crate::coach::personal::conversation_cache_key(conversation)
        );
        assert_ne!(key, other);
        assert_eq!(key.len(), 64);
        assert!(!key.contains(conversation) && !key.contains("00000000"));

        let (server, seen) = provider(vec![answered(), answered(), answered()]);
        let chatgpt = backend(&server, Arc::default());
        ask_keyed(&chatgpt, Some(&key)).await.unwrap();
        ask_keyed(&chatgpt, Some(&key)).await.unwrap();
        // A request without a key (an import, the board's own turn) sends none.
        ask_keyed(&chatgpt, None).await.unwrap();
        {
            let seen = seen.lock().unwrap();
            assert_eq!(seen[0].1["prompt_cache_key"], key.as_str());
            assert_eq!(seen[1].1["prompt_cache_key"], key.as_str());
            assert!(seen[2].1.get("prompt_cache_key").is_none());
            // Still stateless.
            assert!(seen
                .iter()
                .all(|(_, body, _)| body["store"] == false
                    && body.get("previous_response_id").is_none()));
        }

        // The Grok route never sends it.
        let (server, seen) = provider(vec![answered()]);
        let grok = grok(&server);
        ask_keyed(&grok, Some(&key)).await.unwrap();
        assert!(seen.lock().unwrap()[0].1.get("prompt_cache_key").is_none());

        // A 400 that names the field: one repeat without it, and the shared latch keeps a second
        // backend of the route from sending it again.
        let refusal = json!({
            "error": {
                "message": "Unknown parameter: 'prompt_cache_key'.",
                "type": "invalid_request_error",
                "param": "prompt_cache_key",
                "code": "unknown_parameter",
            }
        });
        let (server, seen) = provider(vec![
            Answer::Refusal(StatusCode::BAD_REQUEST, refusal.clone()),
            answered(),
            answered(),
        ]);
        let latch = Arc::new(AtomicBool::new(false));
        let first = backend(&server, Arc::default()).sharing_cache_key_refusal(Arc::clone(&latch));
        assert_eq!(ask_keyed(&first, Some(&key)).await.unwrap().text, "Castle.");
        assert!(latch.load(Ordering::Relaxed));
        let second = backend(&server, Arc::default()).sharing_cache_key_refusal(Arc::clone(&latch));
        ask_keyed(&second, Some(&key)).await.unwrap();
        {
            let seen = seen.lock().unwrap();
            assert_eq!(seen.len(), 3);
            assert_eq!(seen[0].1["prompt_cache_key"], key.as_str());
            assert!(seen[1].1.get("prompt_cache_key").is_none());
            assert!(seen[2].1.get("prompt_cache_key").is_none());
            // The reasoning retry is independent: it was not used up by the key's refusal.
            assert_eq!(seen[1].1["include"], json!(["reasoning.encrypted_content"]));
        }

        // Any other refusal of a request with the key is not about the key: it is not repeated
        // and leaves the key on.
        for (status, body) in [
            (
                StatusCode::BAD_REQUEST,
                json!({ "error": { "message": "Unsupported model.", "param": "model" } }),
            ),
            (
                StatusCode::TOO_MANY_REQUESTS,
                json!({ "error": { "message": "prompt_cache_key is fine, slow down" } }),
            ),
        ] {
            let (server, seen) = provider(vec![Answer::Refusal(status, body), answered()]);
            let latch = Arc::new(AtomicBool::new(false));
            let other =
                backend(&server, Arc::default()).sharing_cache_key_refusal(Arc::clone(&latch));
            assert!(ask_keyed(&other, Some(&key)).await.is_err());
            assert_eq!(seen.lock().unwrap().len(), 1, "{status}");
            assert!(!latch.load(Ordering::Relaxed), "{status}");
        }

        // A provider refusing both `include` and the key ends in at most three requests, the
        // last without either.
        let include_refusal = json!({
            "error": { "message": "include is not supported", "param": "include" }
        });
        let (server, seen) = provider(vec![
            Answer::Refusal(StatusCode::BAD_REQUEST, include_refusal),
            Answer::Refusal(StatusCode::BAD_REQUEST, refusal),
            answered(),
        ]);
        let both = backend(&server, Arc::default());
        assert_eq!(ask_keyed(&both, Some(&key)).await.unwrap().text, "Castle.");
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 3);
        assert!(seen[2].1.get("include").is_none());
        assert!(seen[2].1.get("prompt_cache_key").is_none());
    }

    /// The conversation of the cache key tests, its key, and the header values the derivation
    /// gives for that key (computed once and checked by hand: version 4, RFC 4122 variant).
    const SHAPE_CONVERSATION: &str = "00000000-0000-4000-8000-000000000001";
    const SHAPE_SESSION_ID: &str = "9d849fab-edb2-4e62-b3d7-8b9ef66b8a12";
    const SHAPE_THREAD_ID: &str = "4ea96a08-c47c-4503-b549-d007770e5392";

    fn shape_key() -> String {
        crate::coach::personal::conversation_cache_key(SHAPE_CONVERSATION)
    }

    /// The developer item a request in the cached shape starts its input with.
    fn developer_item() -> Value {
        json!({ "role": "developer", "content": "You are the Coach." })
    }

    /// Whether a request was sent in the cached shape: both headers, the developer item first and
    /// no top-level instructions. Panics on a request that is half of each.
    fn in_shape(request: &(Option<String>, Value, HeaderMap)) -> bool {
        let (_, body, headers) = request;
        let ids = sent_ids(headers);
        let developer = body["input"][0] == developer_item();
        let instructions = body.get("instructions").is_some();
        if ids.0.is_some() && ids.1.is_some() && developer && !instructions {
            assert_eq!(
                ids,
                (Some(SHAPE_SESSION_ID.into()), Some(SHAPE_THREAD_ID.into()))
            );
            return true;
        }
        assert!(
            ids == (None, None) && !developer && instructions,
            "half of the shape: {ids:?} {body}"
        );
        assert_eq!(body["instructions"], "You are the Coach.");
        false
    }

    /// A refusal whose text echoes the token and both header values, as a provider might.
    fn echoing_refusal(param: Option<&str>) -> Answer {
        let mut error = json!({
            "message": format!(
                "Bad request from access-0 in {SHAPE_SESSION_ID} / {SHAPE_THREAD_ID}"
            ),
            "type": "invalid_request_error",
        });
        if let Some(param) = param {
            error["param"] = param.into();
        }
        Answer::Refusal(StatusCode::BAD_REQUEST, json!({ "error": error }))
    }

    /// No captured log record names the token, a header value or the cache key.
    fn assert_scrubbed(capture: &crate::error::LogCaptureScope) {
        let key = shape_key();
        for message in capture.messages() {
            for secret in [
                "access-0",
                "access-1",
                SHAPE_SESSION_ID,
                SHAPE_THREAD_ID,
                &key,
            ] {
                assert!(!message.contains(secret), "{message}");
            }
        }
    }

    /// The shape latch's log lines.
    fn latch_lines(capture: &crate::error::LogCaptureScope) -> Vec<String> {
        capture
            .messages()
            .into_iter()
            .filter(|message| message.contains("refused the cached request shape"))
            .collect()
    }

    fn grok(server: &test_server::TestServer) -> Responses<Arc<Tokens>> {
        Responses::new(
            reqwest::Client::builder().no_proxy().build().unwrap(),
            server.url("/v1/responses"),
            Arc::<Tokens>::default(),
            PlanProvider::Grok,
        )
    }

    #[test]
    fn the_two_header_values_are_derived_from_the_cache_key_as_version_4_uuids() {
        let key = shape_key();
        let ids = request_ids(&key);
        // Pinned: another prefix, hash or byte order goes red.
        assert_eq!(ids.session, SHAPE_SESSION_ID);
        assert_eq!(ids.thread, SHAPE_THREAD_ID);
        assert_ne!(ids.session, ids.thread);
        for id in [&ids.session, &ids.thread] {
            let parsed = uuid::Uuid::parse_str(id).unwrap();
            assert_eq!(parsed.get_version(), Some(uuid::Version::Random));
            assert_eq!(parsed.get_variant(), uuid::Variant::RFC4122);
            assert_eq!(&parsed.hyphenated().to_string(), id);
            // Neither the conversation, nor the key, nor a 32-digit run of the key.
            let digits = id.replace('-', "");
            assert!(!id.contains(SHAPE_CONVERSATION));
            assert!(!digits.contains(&key));
            for start in 0..=key.len() - 32 {
                assert!(!digits.contains(&key[start..start + 32]));
            }
        }
        // Another conversation, other values; the same key, the same values.
        let other = request_ids(&crate::coach::personal::conversation_cache_key(
            "00000000-0000-4000-8000-000000000002",
        ));
        assert_ne!(other.session, ids.session);
        assert_ne!(other.thread, ids.thread);
        assert_eq!(request_ids(&key).session, ids.session);
        // Any key text works.
        let short = request_ids("k");
        assert!(uuid::Uuid::parse_str(&short.session).is_ok());
    }

    #[tokio::test]
    async fn only_a_keyed_chatgpt_request_is_sent_in_the_cached_shape() {
        let key = shape_key();
        let other_key =
            crate::coach::personal::conversation_cache_key("00000000-0000-4000-8000-000000000002");
        let (server, seen) = provider(vec![answered(), answered(), answered(), answered()]);
        let chatgpt = backend(&server, Arc::default());
        ask_keyed(&chatgpt, Some(&key)).await.unwrap();
        ask_keyed(&chatgpt, Some(&key)).await.unwrap();
        ask_keyed(&chatgpt, Some(&other_key)).await.unwrap();
        // A request without a key (an import, the board's own turn): today's request.
        ask_keyed(&chatgpt, None).await.unwrap();
        let seen = seen.lock().unwrap().clone();
        for request in &seen[..2] {
            assert!(in_shape(request));
            let (_, body, _) = request;
            assert_eq!(
                body["input"],
                json!([developer_item(), { "role": "user", "content": "What is the plan?" }])
            );
            assert_eq!(body["prompt_cache_key"], key.as_str());
            assert_eq!(body["store"], false);
            assert!(body.get("previous_response_id").is_none());
        }
        let other = sent_ids(&seen[2].2);
        assert_eq!(seen[2].1["input"][0], developer_item());
        assert!(other.0.is_some() && other.1.is_some());
        assert_ne!(other.0.as_deref(), Some(SHAPE_SESSION_ID));
        assert_ne!(other.1.as_deref(), Some(SHAPE_THREAD_ID));
        assert!(!in_shape(&seen[3]));

        // Outside the shape the body is today's, field for field.
        let today = |provider: PlanProvider, key: Option<&str>| {
            let mut body = json!({
                "model": "gpt-test",
                "instructions": "You are the Coach.",
                "input": [{ "role": "user", "content": "What is the plan?" }],
                "store": false,
                "stream": true,
                "tools": tools(
                    &RoundRequest {
                        model: "gpt-test",
                        effort: None,
                        system: "You are the Coach.",
                        messages: &[],
                        tools: &[tool()],
                        namespace: crate::coach::turn::tests::TEST_TOOL_NAMESPACE,
                        cache_key: None,
                    },
                    provider,
                ),
                "include": ["reasoning.encrypted_content"],
            });
            if let Some(key) = key {
                body["prompt_cache_key"] = key.into();
            }
            body
        };
        assert_eq!(seen[3].1, today(PlanProvider::ChatGpt, None));

        // The Grok route, also with a key.
        let (server, seen) = provider(vec![answered()]);
        ask_keyed(&grok(&server), Some(&key)).await.unwrap();
        let seen = seen.lock().unwrap().clone();
        assert!(!in_shape(&seen[0]));
        assert_eq!(seen[0].1, today(PlanProvider::Grok, None));

        // A ChatGPT request whose shape is latched off keeps its key and nothing else changes.
        let (server, seen) = provider(vec![answered()]);
        let latched =
            backend(&server, Arc::default()).sharing_shape_refusal(Arc::new(AtomicBool::new(true)));
        ask_keyed(&latched, Some(&key)).await.unwrap();
        let seen = seen.lock().unwrap().clone();
        assert!(!in_shape(&seen[0]));
        assert_eq!(seen[0].1, today(PlanProvider::ChatGpt, Some(&key)));

        // A ChatGPT request whose key is latched off: no key, so no shape either.
        let (server, seen) = provider(vec![answered()]);
        let latched = backend(&server, Arc::default())
            .sharing_cache_key_refusal(Arc::new(AtomicBool::new(true)));
        ask_keyed(&latched, Some(&key)).await.unwrap();
        let seen = seen.lock().unwrap().clone();
        assert!(!in_shape(&seen[0]));
        assert_eq!(seen[0].1, today(PlanProvider::ChatGpt, None));
    }

    #[tokio::test]
    async fn a_shape_refusal_falls_back_to_todays_request_and_turns_the_shape_off_for_good() {
        let key = shape_key();
        for param in [
            Some("input"),
            Some("input[0].role"),
            Some("instructions"),
            None,
        ] {
            let capture = crate::error::LogCaptureScope::start();
            let (server, seen) = provider(vec![echoing_refusal(param), answered(), answered()]);
            let latch = Arc::new(AtomicBool::new(false));
            let first = backend(&server, Arc::default()).sharing_shape_refusal(Arc::clone(&latch));
            assert_eq!(ask_keyed(&first, Some(&key)).await.unwrap().text, "Castle.");
            assert!(latch.load(Ordering::Relaxed), "{param:?}");
            // Another backend of the same route sends today's request at once.
            let second = backend(&server, Arc::default()).sharing_shape_refusal(Arc::clone(&latch));
            ask_keyed(&second, Some(&key)).await.unwrap();
            let seen = seen.lock().unwrap().clone();
            assert_eq!(seen.len(), 3, "{param:?}");
            assert!(in_shape(&seen[0]));
            for request in &seen[1..] {
                assert!(!in_shape(request));
                // The key and the include stay as they were.
                assert_eq!(request.1["prompt_cache_key"], key.as_str());
                assert_eq!(request.1["include"], json!(["reasoning.encrypted_content"]));
            }
            let lines = latch_lines(&capture);
            assert_eq!(lines.len(), 1, "{lines:?}");
            assert!(lines[0].contains("HTTP 400: Bad request from [key] in [key] / [key]"));
            assert_scrubbed(&capture);
        }

        // The fallback's token is refused and renewed: the latch line still carries the first
        // refusal's text without the token it was sent with.
        let capture = crate::error::LogCaptureScope::start();
        let (server, seen) = provider(vec![
            echoing_refusal(Some("input")),
            Answer::Refusal(StatusCode::UNAUTHORIZED, json!({ "detail": "no" })),
            answered(),
        ]);
        let latch = Arc::new(AtomicBool::new(false));
        let renewed = backend(&server, Arc::default()).sharing_shape_refusal(Arc::clone(&latch));
        assert_eq!(
            ask_keyed(&renewed, Some(&key)).await.unwrap().text,
            "Castle."
        );
        let seen = seen.lock().unwrap().clone();
        assert_eq!(seen.len(), 3);
        assert_eq!(seen[2].0.as_deref(), Some("Bearer access-1"));
        assert!(in_shape(&seen[0]) && !in_shape(&seen[1]) && !in_shape(&seen[2]));
        assert!(latch.load(Ordering::Relaxed));
        let lines = latch_lines(&capture);
        assert_eq!(lines.len(), 1, "{lines:?}");
        assert!(lines[0].contains("Bad request from [key] in [key] / [key]"));
        assert_scrubbed(&capture);
    }

    #[tokio::test]
    async fn a_refusal_that_is_not_about_the_shape_is_not_repeated_and_leaves_it_on() {
        let key = shape_key();
        // A shape refusal that today's request also gets: reported once, the latch stays unset.
        let capture = crate::error::LogCaptureScope::start();
        let (server, seen) = provider(vec![echoing_refusal(Some("input")), echoing_refusal(None)]);
        let latch = Arc::new(AtomicBool::new(false));
        let refused = backend(&server, Arc::default()).sharing_shape_refusal(Arc::clone(&latch));
        assert_eq!(
            ask_keyed(&refused, Some(&key)).await.unwrap_err(),
            RoundFailure::new(CoachError::ProviderFailure)
        );
        assert!(!latch.load(Ordering::Relaxed));
        assert_eq!(seen.lock().unwrap().len(), 2);
        assert!(latch_lines(&capture).is_empty());
        let warnings: Vec<String> = capture
            .messages()
            .into_iter()
            .filter(|message| message.contains("responses refused with HTTP 400"))
            .collect();
        assert_eq!(warnings.len(), 1, "{warnings:?}");
        assert_scrubbed(&capture);
        drop(capture);

        // A plain failure that is no 400: one request, also without a named field.
        for status in [
            StatusCode::INTERNAL_SERVER_ERROR,
            StatusCode::BAD_GATEWAY,
            StatusCode::UNPROCESSABLE_ENTITY,
        ] {
            let (server, seen) = provider(vec![
                Answer::Refusal(status, json!({ "error": { "message": "Failed." } })),
                answered(),
            ]);
            let latch = Arc::new(AtomicBool::new(false));
            let other = backend(&server, Arc::default()).sharing_shape_refusal(Arc::clone(&latch));
            assert_eq!(
                ask_keyed(&other, Some(&key)).await.unwrap_err(),
                RoundFailure::new(CoachError::ProviderFailure),
                "{status}"
            );
            assert_eq!(seen.lock().unwrap().len(), 1, "{status}");
            assert!(!latch.load(Ordering::Relaxed), "{status}");
        }

        // A 400 naming another field, and refusals the route already classifies: one request.
        for (body, effort, expected) in [
            (
                json!({ "error": { "message": "Unsupported model.", "param": "model" } }),
                None,
                CoachError::ProviderFailure,
            ),
            (
                json!({ "error": { "message": "Bad.", "param": "tools" } }),
                None,
                CoachError::NoFunctionCalling,
            ),
            (
                json!({ "error": { "message": "Bad.", "param": "reasoning.effort" } }),
                Some("high"),
                CoachError::EffortRejected,
            ),
            (
                json!({ "error": { "message": "The model gpt-test does not exist." } }),
                None,
                CoachError::ModelUnavailable,
            ),
            (
                json!({ "error": { "code": "subscription_sharing_usage_limit_exceeded",
                                   "message": "Limit." } }),
                None,
                CoachError::UsageLimitReached,
            ),
        ] {
            let capture = crate::error::LogCaptureScope::start();
            let (server, seen) = provider(vec![
                Answer::Refusal(StatusCode::BAD_REQUEST, body.clone()),
                answered(),
            ]);
            let latch = Arc::new(AtomicBool::new(false));
            let other = backend(&server, Arc::default()).sharing_shape_refusal(Arc::clone(&latch));
            let result =
                ask_keyed_with(&other, Some(&key), effort, &CancellationToken::new()).await;
            assert_eq!(result.unwrap_err(), RoundFailure::new(expected), "{body}");
            let seen = seen.lock().unwrap().clone();
            assert_eq!(seen.len(), 1, "{body}");
            assert!(in_shape(&seen[0]));
            assert!(!latch.load(Ordering::Relaxed), "{body}");
            assert!(latch_lines(&capture).is_empty());
        }
    }

    #[tokio::test]
    async fn the_retries_keep_their_order_inside_the_shape_and_stop_after_four_requests() {
        let key = shape_key();
        let include_refusal = || {
            Answer::Refusal(
                StatusCode::BAD_REQUEST,
                json!({ "error": { "message": "include is not supported", "param": "include" } }),
            )
        };
        let key_refusal = || {
            Answer::Refusal(
                StatusCode::BAD_REQUEST,
                json!({ "error": { "message": "Unknown parameter: 'prompt_cache_key'.",
                                   "param": "prompt_cache_key" } }),
            )
        };

        // A refused include is dropped and the shape kept.
        let (server, seen) = provider(vec![include_refusal(), answered()]);
        let shape = Arc::new(AtomicBool::new(false));
        let chatgpt = backend(&server, Arc::default()).sharing_shape_refusal(Arc::clone(&shape));
        ask_keyed(&chatgpt, Some(&key)).await.unwrap();
        let seen = seen.lock().unwrap().clone();
        assert_eq!(seen.len(), 2);
        assert!(in_shape(&seen[0]) && in_shape(&seen[1]));
        assert!(seen[1].1.get("include").is_none());
        assert!(!shape.load(Ordering::Relaxed));

        // A refused key drops the key and with it the shape; the shape latch stays unset.
        let (server, seen) = provider(vec![key_refusal(), answered()]);
        let (shape, cache_key) = (Arc::new(AtomicBool::new(false)), Arc::default());
        let chatgpt = backend(&server, Arc::default())
            .sharing_shape_refusal(Arc::clone(&shape))
            .sharing_cache_key_refusal(Arc::clone(&cache_key));
        ask_keyed(&chatgpt, Some(&key)).await.unwrap();
        let seen = seen.lock().unwrap().clone();
        assert!(in_shape(&seen[0]) && !in_shape(&seen[1]));
        assert!(seen[1].1.get("prompt_cache_key").is_none());
        assert!(cache_key.load(Ordering::Relaxed));
        assert!(!shape.load(Ordering::Relaxed));

        // Include, then the shape, then the key: four requests, the last with none of them.
        let capture = crate::error::LogCaptureScope::start();
        let (server, seen) = provider(vec![
            include_refusal(),
            echoing_refusal(Some("input")),
            key_refusal(),
            answered(),
            // Never asked for: the round stops at four.
            answered(),
        ]);
        let shape = Arc::new(AtomicBool::new(false));
        let chatgpt = backend(&server, Arc::default()).sharing_shape_refusal(Arc::clone(&shape));
        assert_eq!(
            ask_keyed(&chatgpt, Some(&key)).await.unwrap().text,
            "Castle."
        );
        let seen = seen.lock().unwrap().clone();
        assert_eq!(seen.len(), 4);
        assert!(in_shape(&seen[0]) && in_shape(&seen[1]));
        assert!(!in_shape(&seen[2]) && !in_shape(&seen[3]));
        assert!(seen[1].1.get("include").is_none());
        assert_eq!(seen[2].1["prompt_cache_key"], key.as_str());
        assert!(seen[3].1.get("include").is_none());
        assert!(seen[3].1.get("prompt_cache_key").is_none());
        assert!(shape.load(Ordering::Relaxed));
        assert_eq!(latch_lines(&capture).len(), 1);
        assert_scrubbed(&capture);
        drop(capture);

        // A fallback whose repeat is refused for good leaves the latch unset.
        let (server, _) = provider(vec![echoing_refusal(None)]);
        let shape = Arc::new(AtomicBool::new(false));
        let chatgpt = backend(&server, Arc::default()).sharing_shape_refusal(Arc::clone(&shape));
        assert!(ask_keyed(&chatgpt, Some(&key)).await.is_err());
        assert!(!shape.load(Ordering::Relaxed));

        // A fallback whose repeat is cancelled leaves it unset too.
        let cancellation = CancellationToken::new();
        let requests = Arc::new(AtomicU64::new(0));
        let router = Router::new().route(
            "/v1/responses",
            post({
                let (cancellation, requests) = (cancellation.clone(), Arc::clone(&requests));
                move || async move {
                    if requests.fetch_add(1, Ordering::SeqCst) == 0 {
                        return (
                            StatusCode::BAD_REQUEST,
                            Json(json!({ "error": { "message": "Bad.", "param": "input" } })),
                        )
                            .into_response();
                    }
                    cancellation.cancel();
                    tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                    StatusCode::OK.into_response()
                }
            }),
        );
        let server = test_server::serve(router);
        let shape = Arc::new(AtomicBool::new(false));
        let chatgpt = backend(&server, Arc::default()).sharing_shape_refusal(Arc::clone(&shape));
        assert_eq!(
            ask_keyed_with(&chatgpt, Some(&key), None, &cancellation)
                .await
                .unwrap_err(),
            RoundFailure::new(CoachError::Cancelled)
        );
        assert_eq!(requests.load(Ordering::SeqCst), 2);
        assert!(!shape.load(Ordering::Relaxed));

        // The 401 repeat inside `send` keeps both headers.
        let (server, seen) = provider(vec![
            Answer::Refusal(StatusCode::UNAUTHORIZED, json!({ "detail": "no" })),
            answered(),
        ]);
        ask_keyed(&backend(&server, Arc::default()), Some(&key))
            .await
            .unwrap();
        let seen = seen.lock().unwrap().clone();
        assert_eq!(seen.len(), 2);
        assert_eq!(seen[0].0.as_deref(), Some("Bearer access-0"));
        assert_eq!(seen[1].0.as_deref(), Some("Bearer access-1"));
        assert!(in_shape(&seen[0]) && in_shape(&seen[1]));
        assert_eq!(seen[0].1, seen[1].1);
    }

    #[tokio::test]
    async fn a_failed_stream_of_a_request_in_the_shape_logs_nothing_it_carried() {
        let key = shape_key();
        let echoed = format!("echo access-0 {SHAPE_SESSION_ID} {SHAPE_THREAD_ID}");
        for failure in [
            event(json!({
                "type": "response.failed",
                "response": { "error": { "code": "server_error", "message": echoed } },
            })),
            event(json!({ "type": "error", "code": "server_error", "message": echoed })),
        ] {
            let capture = crate::error::LogCaptureScope::start();
            let (server, seen) = provider(vec![Answer::Stream(vec![text_delta("Half"), failure])]);
            let result = ask_keyed(&backend(&server, Arc::default()), Some(&key)).await;
            assert_eq!(
                result.unwrap_err(),
                RoundFailure {
                    error: CoachError::ProviderFailure,
                    text: "Half".into()
                }
            );
            assert!(in_shape(&seen.lock().unwrap()[0]));
            let messages = capture.messages();
            assert!(
                messages
                    .iter()
                    .any(|message| message.contains("responses stream failed")
                        && message.contains("echo [key] [key] [key]")),
                "{messages:?}"
            );
            assert_scrubbed(&capture);
        }
    }

    fn question() -> Vec<Message> {
        vec![Message::User("What is the plan?".into())]
    }

    #[tokio::test]
    async fn a_request_is_stateless_streamed_and_declares_its_tools_in_one_namespace() {
        let (server, seen) = provider(vec![Answer::Stream(vec![
            text_delta("Develop "),
            text_delta("first."),
            completed(),
        ])]);
        let (result, streamed) =
            ask(&backend(&server, Arc::default()), &question(), Some("high")).await;
        let round = result.unwrap();
        assert_eq!(round.text, "Develop first.");
        assert_eq!(streamed, "Develop first.");
        assert!(round.tool_calls.is_empty());

        let (authorization, body, _) = seen.lock().unwrap()[0].clone();
        assert_eq!(authorization.as_deref(), Some("Bearer access-0"));
        assert_eq!(body["model"], "gpt-test");
        assert_eq!(body["store"], false);
        assert_eq!(body["stream"], true);
        assert_eq!(body["instructions"], "You are the Coach.");
        assert_eq!(
            body["input"],
            json!([{ "role": "user", "content": "What is the plan?" }])
        );
        assert_eq!(body["reasoning"], json!({ "effort": "high" }));
        assert_eq!(body["include"], json!(["reasoning.encrypted_content"]));
        assert_eq!(
            body["tools"],
            json!([{
                "type": "namespace",
                "name": "test_tools",
                "description": "The tools of a test turn.",
                "tools": [{
                    "type": "function",
                    "name": "analyse",
                    "description": "Run the engine.",
                    "parameters": { "type": "object", "properties": { "line": { "type": "string" } } },
                    "strict": false,
                }],
            }])
        );
        // Fields the plan route refuses are never sent.
        for absent in [
            "previous_response_id",
            "temperature",
            "max_output_tokens",
            "tool_choice",
            "metadata",
            "user",
        ] {
            assert!(body.get(absent).is_none(), "{absent}");
        }
    }

    #[tokio::test]
    async fn without_an_effort_no_reasoning_field_is_sent() {
        let (server, seen) = provider(vec![Answer::Stream(vec![text_delta("Ok."), completed()])]);
        ask(&backend(&server, Arc::default()), &question(), None)
            .await
            .0
            .unwrap();
        assert!(seen.lock().unwrap()[0].1.get("reasoning").is_none());
    }

    #[tokio::test]
    async fn a_request_without_tools_sends_neither_tools_nor_a_namespace() {
        let (server, seen) = provider(vec![Answer::Stream(vec![text_delta("Ok."), completed()])]);
        backend(&server, Arc::default())
            .round(
                RoundRequest {
                    model: "gpt-test",
                    effort: None,
                    system: "You read a picture.",
                    messages: &question(),
                    tools: &[],
                    namespace: crate::coach::backend::NO_TOOLS_NAMESPACE,
                    cache_key: None,
                },
                &mut |_| {},
                &CancellationToken::new(),
            )
            .await
            .unwrap();
        assert_eq!(seen.lock().unwrap()[0].1.get("tools"), None);
    }

    #[tokio::test]
    async fn tool_calls_come_from_the_finished_items_and_go_back_with_their_reasoning() {
        let reasoning = json!({
            "type": "reasoning", "id": "rs_1", "summary": [], "encrypted_content": "sealed",
        });
        let call = json!({
            "type": "function_call", "id": "fc_1", "call_id": "call_1", "status": "completed",
            "name": "analyse", "namespace": "test_tools", "arguments": "{\"line\":\"Nf3\"}",
        });
        let (server, seen) = provider(vec![
            Answer::Stream(vec![
                event(json!({ "type": "response.created", "response": {} })),
                item_done(reasoning.clone()),
                event(json!({
                    "type": "response.function_call_arguments.delta", "delta": "{\"li",
                })),
                item_done(call.clone()),
                completed(),
            ]),
            Answer::Stream(vec![text_delta("Play [[Nf3]]."), completed()]),
        ]);
        let backend = backend(&server, Arc::default());
        let (first, _) = ask(&backend, &question(), None).await;
        let first = first.unwrap();
        assert_eq!(
            first.tool_calls,
            [ToolCall {
                id: "call_1".into(),
                name: "analyse".into(),
                arguments: "{\"line\":\"Nf3\"}".into(),
                extra_content: None,
            }]
        );

        let mut messages = question();
        messages.push(first.into_message());
        messages.push(Message::ToolResult {
            call_id: "call_1".into(),
            content: "{\"evaluation\":\"+0.30\"}".into(),
        });
        // The loop's last-step line follows the tool results as a user item (step 7b, T3).
        messages.push(Message::User(
            crate::coach::model_loop::LAST_STEP_LINE.into(),
        ));
        let (second, _) = ask(&backend, &messages, None).await;
        assert_eq!(second.unwrap().text, "Play [[Nf3]].");

        // The second request holds the first round's items as they were (without their status),
        // then the result of the call and the last-step line.
        let mut sent_call = call;
        sent_call.as_object_mut().unwrap().remove("status");
        assert_eq!(
            seen.lock().unwrap()[1].1["input"],
            json!([
                { "role": "user", "content": "What is the plan?" },
                reasoning,
                sent_call,
                { "type": "function_call_output", "call_id": "call_1",
                  "output": "{\"evaluation\":\"+0.30\"}" },
                { "role": "user", "content": crate::coach::model_loop::LAST_STEP_LINE },
            ])
        );
    }

    #[tokio::test]
    async fn reasoning_that_cannot_be_sent_back_is_left_out_and_the_calls_lose_their_ids() {
        let items = [
            json!({ "type": "reasoning", "id": "rs_1", "summary": [] }),
            json!({ "type": "function_call", "id": "fc_1", "call_id": "call_1",
                    "name": "analyse", "arguments": "{}" }),
        ];
        assert_eq!(
            resendable(&items),
            [json!({ "type": "function_call", "call_id": "call_1",
                     "name": "analyse", "arguments": "{}" })]
        );
    }

    #[tokio::test]
    async fn a_provider_that_refuses_encrypted_reasoning_is_asked_once_more_without_it() {
        let (server, seen) = provider(vec![
            Answer::Refusal(
                StatusCode::BAD_REQUEST,
                json!({ "error": { "code": "subscription_sharing_unsupported_capability",
                                   "param": "include", "message": "Unsupported." } }),
            ),
            Answer::Stream(vec![text_delta("Ok."), completed()]),
        ]);
        let (result, _) = ask(&backend(&server, Arc::default()), &question(), None).await;
        assert_eq!(result.unwrap().text, "Ok.");
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 2);
        assert!(seen[0].1.get("include").is_some());
        assert!(seen[1].1.get("include").is_none());
    }

    #[tokio::test]
    async fn history_from_earlier_turns_is_sent_as_plain_text() {
        let (server, seen) = provider(vec![Answer::Stream(vec![text_delta("Ok."), completed()])]);
        let messages = vec![
            Message::User("Earlier question".into()),
            Message::Assistant {
                text: "Earlier answer".into(),
                tool_calls: Vec::new(),
                extra: Map::new(),
            },
            Message::User("And now?".into()),
        ];
        ask(&backend(&server, Arc::default()), &messages, None)
            .await
            .0
            .unwrap();
        assert_eq!(
            seen.lock().unwrap()[0].1["input"],
            json!([
                { "role": "user", "content": "Earlier question" },
                { "role": "assistant", "content": "Earlier answer" },
                { "role": "user", "content": "And now?" },
            ])
        );
    }

    #[tokio::test]
    async fn a_refused_token_is_reported_and_the_request_repeated_once_with_a_newer_one() {
        let unauthorized = || Answer::Refusal(StatusCode::UNAUTHORIZED, json!({ "detail": "no" }));
        let (server, seen) = provider(vec![
            unauthorized(),
            Answer::Stream(vec![text_delta("Ok."), completed()]),
        ]);
        let tokens = Arc::new(Tokens::default());
        let (result, _) = ask(&backend(&server, tokens.clone()), &question(), None).await;
        assert_eq!(result.unwrap().text, "Ok.");
        assert_eq!(tokens.rejected.lock().unwrap().as_slice(), [0]);
        let sent: Vec<Option<String>> = seen
            .lock()
            .unwrap()
            .iter()
            .map(|(authorization, _, _)| authorization.clone())
            .collect();
        assert_eq!(
            sent,
            [
                Some("Bearer access-0".into()),
                Some("Bearer access-1".into())
            ]
        );

        // A second refusal is final: no third request, and no "sign in again" either.
        let (server, seen) = provider(vec![unauthorized(), unauthorized()]);
        let tokens = Arc::new(Tokens::default());
        let (result, _) = ask(&backend(&server, tokens.clone()), &question(), None).await;
        assert_eq!(
            result.unwrap_err(),
            RoundFailure::new(CoachError::ProviderFailure)
        );
        assert_eq!(seen.lock().unwrap().len(), 2);
        assert_eq!(tokens.rejected.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn a_connection_without_a_token_never_reaches_the_provider() {
        let (server, seen) = provider(Vec::new());
        let tokens = Arc::new(Tokens {
            fail_with: Some(CoachError::SignInAgain),
            ..Default::default()
        });
        let (result, _) = ask(&backend(&server, tokens), &question(), None).await;
        assert_eq!(
            result.unwrap_err(),
            RoundFailure::new(CoachError::SignInAgain)
        );
        assert!(seen.lock().unwrap().is_empty());
    }

    #[test]
    fn a_grok_account_without_credits_is_told_apart_from_an_ineligible_one() {
        let refusal = |message: &str| {
            let body = json!({ "error": message }).to_string();
            classify_plan_refusal(PlanProvider::Grok, 403, body.as_bytes(), false, false).0
        };
        assert_eq!(
            refusal("You have run out of credits or need a Grok subscription. Add credits at https://grok.com/?_s=usage or upgrade at https://grok.com/supergrok."),
            CoachError::CreditsExhausted
        );
        assert_eq!(refusal("forbidden"), CoachError::SubscriptionNotEligible);
        let limited = |message: &str| {
            let body = json!({ "error": message }).to_string();
            classify_plan_refusal(PlanProvider::Grok, 429, body.as_bytes(), false, false).0
        };
        assert_eq!(
            limited("Your team has either used all available credits or reached its monthly spending limit."),
            CoachError::CreditsExhausted
        );
        assert_eq!(limited("Too many requests"), CoachError::RateLimited);
        // Only Grok says it in words; another provider's 403 keeps its meaning.
        let body = json!({ "error": "You have run out of credits" }).to_string();
        assert_eq!(
            classify_plan_refusal(PlanProvider::ChatGpt, 403, body.as_bytes(), false, false).0,
            CoachError::SubscriptionNotEligible
        );
    }

    #[tokio::test]
    async fn refusals_are_told_apart_by_their_code_status_and_named_field() {
        let coded = |code: &str, param: &str| json!({ "error": { "code": code, "param": param, "message": "refused" } });
        for (status, body, effort, expected) in [
            (
                StatusCode::TOO_MANY_REQUESTS,
                coded("subscription_sharing_usage_limit_exceeded", ""),
                None,
                CoachError::UsageLimitReached,
            ),
            (
                StatusCode::TOO_MANY_REQUESTS,
                coded("", ""),
                None,
                CoachError::RateLimited,
            ),
            (
                StatusCode::FORBIDDEN,
                coded("subscription_sharing_user_not_eligible", ""),
                None,
                CoachError::SubscriptionNotEligible,
            ),
            (
                StatusCode::FORBIDDEN,
                json!({ "detail": "region" }),
                None,
                CoachError::SubscriptionNotEligible,
            ),
            (
                StatusCode::FORBIDDEN,
                coded("subscription_sharing_route_not_supported", ""),
                None,
                CoachError::ProviderFailure,
            ),
            (
                StatusCode::SERVICE_UNAVAILABLE,
                coded("subscription_sharing_usage_unavailable", ""),
                None,
                CoachError::RateLimited,
            ),
            (
                StatusCode::GATEWAY_TIMEOUT,
                json!({ "detail": "upstream timed out" }),
                None,
                CoachError::ProviderTimeout,
            ),
            (
                StatusCode::SERVICE_UNAVAILABLE,
                json!({ "detail": "busy" }),
                None,
                CoachError::RateLimited,
            ),
            (
                StatusCode::BAD_REQUEST,
                coded(
                    "subscription_sharing_unsupported_capability",
                    "reasoning.effort",
                ),
                Some("high"),
                CoachError::EffortRejected,
            ),
            (
                StatusCode::BAD_REQUEST,
                coded("subscription_sharing_unsupported_capability", "tools"),
                None,
                CoachError::NoFunctionCalling,
            ),
            (
                StatusCode::BAD_REQUEST,
                coded("context_length_exceeded", "input"),
                None,
                CoachError::RequestTooLong,
            ),
            (
                StatusCode::BAD_REQUEST,
                json!({ "error": { "param": "input", "message": "Your input exceeds the context window of this model. Please adjust your input and try again." } }),
                None,
                CoachError::RequestTooLong,
            ),
            (
                StatusCode::PAYLOAD_TOO_LARGE,
                json!({ "detail": "too large" }),
                None,
                CoachError::RequestTooLong,
            ),
            (
                StatusCode::BAD_REQUEST,
                json!({ "error": { "message": "The model gpt-test does not exist." } }),
                None,
                CoachError::ModelUnavailable,
            ),
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Value::Null,
                None,
                CoachError::ProviderFailure,
            ),
        ] {
            let (server, _) = provider(vec![Answer::Refusal(status, body.clone())]);
            let (result, _) = ask(&backend(&server, Arc::default()), &question(), effort).await;
            assert_eq!(
                result.unwrap_err(),
                RoundFailure::new(expected),
                "{status} {body}"
            );
        }
    }

    #[tokio::test]
    async fn a_round_is_complete_only_when_the_provider_says_so() {
        let failed = |code: &str| {
            event(json!({
                "type": "response.failed",
                "response": { "error": { "code": code, "message": "failed" } },
            }))
        };
        let incomplete = |reason: &str| {
            event(json!({
                "type": "response.incomplete",
                "response": { "incomplete_details": { "reason": reason } },
            }))
        };
        let nameless = event(json!({
            "type": "response.output_item.done",
            "item": { "type": "function_call", "call_id": "c", "arguments": "{}" },
        }));
        for (chunks, expected, logged) in [
            // A failure the provider gives no reason for.
            (
                vec![
                    text_delta("Half"),
                    event(json!({ "type": "response.failed", "response": {} })),
                ],
                CoachError::ProviderFailure,
                "stream failed with ProviderFailure: no message",
            ),
            // The stream just ends.
            (
                vec![text_delta("Half")],
                CoachError::ProviderFailure,
                "round ended with ProviderFailure, completed=false",
            ),
            // A call without a name.
            (
                vec![text_delta("Half"), nameless, completed()],
                CoachError::ProviderFailure,
                "round ended with ProviderFailure, completed=true",
            ),
            // A conversation that outgrew the model's context window.
            (
                vec![text_delta("Half"), failed("context_length_exceeded")],
                CoachError::RequestTooLong,
                "stream failed with RequestTooLong: context_length_exceeded: failed",
            ),
            // The same, told only by the words of an event without a known code.
            (
                vec![
                    text_delta("Half"),
                    event(json!({
                        "type": "error",
                        "message": "Your input exceeds the context window of this model.",
                    })),
                ],
                CoachError::RequestTooLong,
                "stream failed with RequestTooLong: : Your input exceeds the context window of this model.",
            ),
            (
                vec![text_delta("Half"), failed("server_error")],
                CoachError::ProviderFailure,
                "stream failed with ProviderFailure: server_error: failed",
            ),
            // The plan's limit can be hit while an answer is being written.
            (
                vec![
                    text_delta("Half"),
                    failed("subscription_sharing_usage_limit_exceeded"),
                ],
                CoachError::UsageLimitReached,
                "stream failed with UsageLimitReached: \
                 subscription_sharing_usage_limit_exceeded: failed",
            ),
            (
                vec![text_delta("Half"), incomplete("max_output_tokens")],
                CoachError::AnswerCutOff,
                "stream failed with AnswerCutOff: incomplete: max_output_tokens",
            ),
            (
                vec![text_delta("Half"), incomplete("content_filter")],
                CoachError::ContentFiltered,
                "stream failed with ContentFiltered: incomplete: content_filter",
            ),
            (
                vec![
                    text_delta("Half"),
                    event(json!({ "type": "error", "code": "server_error", "message": "x" })),
                ],
                CoachError::ProviderFailure,
                "stream failed with ProviderFailure: server_error: x",
            ),
            (
                vec![text_delta("Half"), "data: not json\n\n".to_owned()],
                CoachError::ProviderFailure,
                "stream failed with ProviderFailure: an event is not JSON (column 2)",
            ),
        ] {
            let capture = crate::error::LogCaptureScope::start();
            let (server, _) = provider(vec![Answer::Stream(chunks)]);
            let (result, streamed) =
                ask(&backend(&server, Arc::default()), &question(), None).await;
            assert_eq!(
                result.unwrap_err(),
                RoundFailure {
                    error: expected,
                    text: "Half".into()
                }
            );
            assert_eq!(streamed, "Half");
            assert_eq!(capture.messages(), [format!("coach: responses {logged}")]);
        }
    }

    #[tokio::test]
    async fn a_provider_that_only_lists_its_output_at_the_end_is_read_from_there() {
        let (server, _) = provider(vec![Answer::Stream(vec![event(json!({
            "type": "response.completed",
            "response": { "output": [
                { "type": "message", "role": "assistant",
                  "content": [{ "type": "output_text", "text": "Listed." }] },
                { "type": "function_call", "call_id": "call_9", "name": "analyse",
                  "arguments": "{}" },
            ] },
        }))])]);
        let (result, streamed) = ask(&backend(&server, Arc::default()), &question(), None).await;
        let round = result.unwrap();
        assert_eq!(round.text, "Listed.");
        assert!(!round.refused);
        assert_eq!(streamed, "", "nothing was streamed");
        assert_eq!(round.tool_calls[0].id, "call_9");
    }

    #[tokio::test]
    async fn the_bounds_of_a_round_hold_for_text_calls_and_arguments() {
        let call = |index: usize, arguments: String| {
            item_done(json!({
                "type": "function_call", "call_id": format!("call_{index}"),
                "name": "analyse", "arguments": arguments,
            }))
        };
        let mut too_many: Vec<String> = (0..=MAX_STREAMED_TOOL_CALLS)
            .map(|index| call(index, "{}".into()))
            .collect();
        too_many.push(completed());
        for chunks in [
            vec![text_delta(&"x".repeat(MAX_ROUND_TEXT_BYTES + 1))],
            vec![
                call(0, "x".repeat(MAX_TOOL_ARGUMENT_BYTES + 1)),
                completed(),
            ],
            too_many,
        ] {
            let (server, _) = provider(vec![Answer::Stream(chunks)]);
            let (result, _) = ask(&backend(&server, Arc::default()), &question(), None).await;
            assert_eq!(result.unwrap_err().error, CoachError::LimitExceeded);
        }
        // A call without a name or an id is not a call.
        let (server, _) = provider(vec![Answer::Stream(vec![
            item_done(json!({ "type": "function_call", "call_id": "call_1", "arguments": "{}" })),
            completed(),
        ])]);
        let (result, _) = ask(&backend(&server, Arc::default()), &question(), None).await;
        assert_eq!(result.unwrap_err().error, CoachError::ProviderFailure);
    }

    #[tokio::test]
    async fn a_provider_that_sends_no_answer_within_the_read_timeout_timed_out() {
        let router = Router::new().route(
            "/v1/responses",
            post(|| async {
                tokio::time::sleep(std::time::Duration::from_secs(3)).await;
                StatusCode::OK
            }),
        );
        let server = test_server::serve(router);
        let backend = Responses::new(
            reqwest::Client::builder()
                .no_proxy()
                .read_timeout(std::time::Duration::from_millis(300))
                .build()
                .unwrap(),
            server.url("/v1/responses"),
            Arc::<Tokens>::default(),
            PlanProvider::ChatGpt,
        );
        let tools = [tool()];
        let result = backend
            .round(
                RoundRequest {
                    model: "gpt-test",
                    effort: None,
                    system: "",
                    messages: &question(),
                    tools: &tools,
                    namespace: crate::coach::turn::tests::TEST_TOOL_NAMESPACE,
                    cache_key: None,
                },
                &mut |_| {},
                &CancellationToken::new(),
            )
            .await;
        assert_eq!(
            result.unwrap_err(),
            RoundFailure::new(CoachError::ProviderTimeout)
        );
    }

    #[tokio::test]
    async fn cancellation_ends_a_round_at_once() {
        let (server, _) = provider(vec![Answer::Stream(vec![text_delta("Thinking")])]);
        let backend = backend(&server, Arc::default());
        let cancellation = CancellationToken::new();
        cancellation.cancel();
        let tools = [tool()];
        let capture = crate::error::LogCaptureScope::start();
        let result = backend
            .round(
                RoundRequest {
                    model: "gpt-test",
                    effort: None,
                    system: "",
                    messages: &question(),
                    tools: &tools,
                    namespace: crate::coach::turn::tests::TEST_TOOL_NAMESPACE,
                    cache_key: None,
                },
                &mut |_| {},
                &cancellation,
            )
            .await;
        assert_eq!(
            result.unwrap_err(),
            RoundFailure::new(CoachError::Cancelled)
        );
        // A stop is no failure: nothing is logged.
        assert!(capture.messages().is_empty());
    }

    #[tokio::test]
    async fn user_message_with_images_serialises_input_array_without_detail_and_classifies_image_refusal(
    ) {
        let img1 = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
        let img2 = "data:image/jpeg;base64,/9j/4BBQSg==";
        let messages = vec![Message::UserWithImages {
            text: "Transcribe this sheet.".into(),
            images: vec![img1.into(), img2.into()],
        }];
        let (server, seen) = provider(vec![Answer::Stream(vec![text_delta("{}"), completed()])]);
        ask(&backend(&server, Arc::default()), &messages, None)
            .await
            .0
            .unwrap();
        let sent = seen.lock().unwrap()[0].1["input"][0].clone();
        assert_eq!(
            sent,
            json!({
                "role": "user",
                "content": [
                    { "type": "input_text", "text": "Transcribe this sheet." },
                    { "type": "input_image", "image_url": img1 },
                    { "type": "input_image", "image_url": img2 },
                ],
            })
        );
        assert!(sent["content"][1].get("detail").is_none());

        // Refusal naming modalities/vision/images classifies as ImagesUnsupported only when images were sent.
        let refusal =
            json!({ "error": { "message": "Selected model does not support vision modalities." } });
        let (server, _) = provider(vec![
            Answer::Refusal(StatusCode::UNPROCESSABLE_ENTITY, refusal.clone()),
            Answer::Refusal(StatusCode::UNPROCESSABLE_ENTITY, refusal),
        ]);
        let b = backend(&server, Arc::default());
        assert_eq!(
            ask(&b, &messages, None).await.0.unwrap_err(),
            RoundFailure::new(CoachError::ImagesUnsupported)
        );
        assert_eq!(
            ask(&b, &question(), None).await.0.unwrap_err(),
            RoundFailure::new(CoachError::ProviderFailure)
        );
    }

    #[tokio::test]
    async fn chatgpt_declares_the_tools_in_the_namespace_of_the_turn_and_grok_in_none() {
        let (server, seen) = provider(vec![
            Answer::Stream(vec![text_delta("Ok"), completed()]),
            Answer::Stream(vec![text_delta("Ok"), completed()]),
            Answer::Stream(vec![text_delta("Ok"), completed()]),
        ]);
        let tools = [tool()];
        let chatgpt = backend(&server, Arc::default());

        // Personal turn at a board.
        chatgpt
            .round(
                RoundRequest {
                    model: "gpt-test",
                    effort: None,
                    system: "You are the Coach at a board.",
                    messages: &question(),
                    tools: &tools,
                    namespace: crate::coach::personal::PERSONAL_BOARD_TOOL_NAMESPACE,
                    cache_key: None,
                },
                &mut |_| {},
                &CancellationToken::new(),
            )
            .await
            .unwrap();

        // Personal turn: "coach_notebook" namespace.
        chatgpt
            .round(
                RoundRequest {
                    model: "gpt-test",
                    effort: None,
                    system: "You are the personal Coach.",
                    messages: &question(),
                    tools: &tools,
                    namespace: crate::coach::personal::PERSONAL_TOOL_NAMESPACE,
                    cache_key: None,
                },
                &mut |_| {},
                &CancellationToken::new(),
            )
            .await
            .unwrap();

        // Grok ignores namespace and sends flat function declarations.
        let grok = grok(&server);
        grok.round(
            RoundRequest {
                model: "grok-test",
                effort: None,
                system: "You are the personal Coach.",
                messages: &question(),
                tools: &tools,
                namespace: crate::coach::personal::PERSONAL_TOOL_NAMESPACE,
                cache_key: None,
            },
            &mut |_| {},
            &CancellationToken::new(),
        )
        .await
        .unwrap();

        let requests = seen.lock().unwrap();
        assert_eq!(requests[0].1["tools"][0]["type"], "namespace");
        assert_eq!(
            requests[0].1["tools"][0]["name"],
            crate::coach::personal::PERSONAL_BOARD_TOOL_NAMESPACE.name
        );
        assert_eq!(
            requests[0].1["tools"][0]["description"],
            crate::coach::personal::PERSONAL_BOARD_TOOL_NAMESPACE.description
        );
        assert_eq!(requests[1].1["tools"][0]["type"], "namespace");
        assert_eq!(requests[1].1["tools"][0]["name"], "coach_notebook");
        assert_eq!(
            requests[1].1["tools"][0]["description"],
            crate::coach::personal::PERSONAL_TOOL_NAMESPACE.description
        );
        assert_eq!(requests[2].1["tools"][0]["type"], "function");
    }
}
