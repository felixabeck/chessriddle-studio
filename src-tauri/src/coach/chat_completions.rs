//! The Chat Completions wire format, as OpenAI-compatible services and local runners speak it.

use std::{collections::HashSet, time::Duration};

use async_trait::async_trait;
use serde_json::{json, Map, Value};
use tokio_util::sync::CancellationToken;

use super::{
    address::Address,
    backend::{
        Message, ModelBackend, Round, RoundFailure, RoundRequest, TextSink, ToolCall, Usage,
        MAX_ROUND_TEXT_BYTES, MAX_STREAMED_TOOL_CALLS, MAX_TOOL_ARGUMENT_BYTES,
        MAX_TOOL_CALL_EXTRA_BYTES,
    },
    error::CoachError,
    http::{
        classify_refusal, classify_stream_error, diagnostic, error_text, input_flagged,
        transport_error, MAX_ERROR_BODY_BYTES,
    },
    sse::{event_json, SseStream},
};
use crate::infra::net::read_bounded_body;

const DONE: &str = "[DONE]";

/// The pauses before a round that an overloaded provider refused is asked again, one per retry.
/// Such a refusal is asked again only before any part of an answer, so asking again repeats
/// nothing; an overload usually passes within seconds.
const OVERLOAD_PAUSES: &[Duration] = &[Duration::from_secs(2), Duration::from_secs(5)];

pub(crate) struct ChatCompletions {
    client: reqwest::Client,
    address: Address,
    key: Option<String>,
    overload_pauses: &'static [Duration],
}

/// Why one request gave no round, and whether asking again could repeat nothing.
struct AskFailure {
    failure: RoundFailure,
    repeatable: bool,
}

impl From<RoundFailure> for AskFailure {
    fn from(failure: RoundFailure) -> Self {
        Self {
            failure,
            repeatable: false,
        }
    }
}

impl ChatCompletions {
    pub(crate) fn new(client: reqwest::Client, address: Address, key: Option<String>) -> Self {
        Self {
            client,
            address,
            key,
            overload_pauses: OVERLOAD_PAUSES,
        }
    }

    /// The provider's own words about a failure, for the native log only.
    fn diagnostic(&self, text: &str) -> String {
        diagnostic(text, self.key.as_deref())
    }

    /// Sends the request once and reads its stream to the end.
    async fn ask(
        &self,
        request: &RoundRequest<'_>,
        url: &url::Url,
        body: &Value,
        on_text: &mut TextSink<'_>,
        cancellation: &CancellationToken,
    ) -> Result<Accumulator, AskFailure> {
        let cancelled = || RoundFailure::new(CoachError::Cancelled);
        let mut builder = self.client.post(url.clone()).json(body);
        if let Some(key) = self.key.as_deref().filter(|_| self.address.owns(url)) {
            builder = builder.bearer_auth(key);
        }
        let response = tokio::select! {
            biased;
            () = cancellation.cancelled() => return Err(cancelled().into()),
            response = builder.send() => response.map_err(|error| RoundFailure::new(transport_error(error)))?,
        };
        let status = response.status();
        if !status.is_success() {
            let refusal = tokio::select! {
                biased;
                () = cancellation.cancelled() => return Err(cancelled().into()),
                body = read_bounded_body(response, MAX_ERROR_BODY_BYTES) => body.unwrap_or_default(),
            };
            let message = error_text(&refusal);
            let flagged = serde_json::from_slice(&refusal).is_ok_and(|body| input_flagged(&body));
            let error = if flagged {
                CoachError::ContentFiltered
            } else {
                classify_refusal(
                    status.as_u16(),
                    &message,
                    request.effort.is_some(),
                    request.has_images(),
                )
            };
            log::warn!(
                "coach: chat completions refused with HTTP {}: {}",
                status.as_u16(),
                self.diagnostic(&message)
            );
            return Err(AskFailure {
                repeatable: error == CoachError::ProviderOverloaded,
                failure: RoundFailure::new(error),
            });
        }
        let mut stream = SseStream::new(response);
        let mut round = Accumulator {
            effort_sent: request.effort.is_some(),
            has_images: request.has_images(),
            ..Accumulator::default()
        };
        loop {
            let data = match stream.next(cancellation).await {
                Ok(Some(data)) => data,
                Ok(None) => break,
                Err(error) => {
                    return Err(RoundFailure {
                        error,
                        text: round.text,
                    }
                    .into())
                }
            };
            if data.trim() == DONE {
                break;
            }
            if let Err((error, message)) = round.accept(&data, on_text) {
                log::warn!(
                    "coach: chat completions stream failed with {error:?}: {}",
                    self.diagnostic(message.as_deref().unwrap_or("no message"))
                );
                return Err(AskFailure {
                    repeatable: error == CoachError::ProviderOverloaded && !round.began,
                    failure: RoundFailure {
                        error,
                        text: round.text,
                    },
                });
            }
        }
        Ok(round)
    }
}

fn request_body(request: &RoundRequest<'_>) -> Value {
    let mut messages = vec![json!({ "role": "system", "content": request.system })];
    for message in request.messages {
        messages.push(match message {
            Message::User(text) => json!({ "role": "user", "content": text }),
            Message::UserWithImages { text, images } => {
                let mut parts = Vec::with_capacity(1 + images.len());
                parts.push(json!({ "type": "text", "text": text }));
                for url in images {
                    parts.push(json!({ "type": "image_url", "image_url": { "url": url } }));
                }
                json!({ "role": "user", "content": parts })
            }
            Message::Assistant {
                text,
                tool_calls,
                extra,
            } => {
                let mut object = extra.clone();
                object.insert("role".into(), "assistant".into());
                object.insert(
                    "content".into(),
                    if text.is_empty() && !tool_calls.is_empty() {
                        Value::Null
                    } else {
                        text.as_str().into()
                    },
                );
                if !tool_calls.is_empty() {
                    let calls: Vec<Value> = tool_calls
                        .iter()
                        .map(|call| {
                            let mut sent = json!({
                                "id": call.id,
                                "type": "function",
                                "function": { "name": call.name, "arguments": call.arguments },
                            });
                            // Returned exactly as it came, and only to a call that came with one.
                            if let Some(extra) = &call.extra_content {
                                sent["extra_content"] = extra.clone();
                            }
                            sent
                        })
                        .collect();
                    object.insert("tool_calls".into(), calls.into());
                }
                Value::Object(object)
            }
            Message::ToolResult { call_id, content } => {
                json!({ "role": "tool", "tool_call_id": call_id, "content": content })
            }
        });
    }
    let mut body = Map::new();
    body.insert("model".into(), request.model.into());
    body.insert("messages".into(), messages.into());
    body.insert("stream".into(), true.into());
    if !request.tools.is_empty() {
        let tools: Vec<Value> = request
            .tools
            .iter()
            .map(|tool| {
                json!({
                    "type": "function",
                    "function": {
                        "name": tool.name,
                        "description": tool.description,
                        "parameters": tool.parameters,
                    },
                })
            })
            .collect();
        body.insert("tools".into(), tools.into());
    }
    // `tool_choice` is never sent: some runners refuse the field, and "auto" is the default.
    if let Some(effort) = request.effort {
        body.insert("reasoning_effort".into(), effort.into());
    }
    Value::Object(body)
}

/// Whether a delta's field says nothing: providers fill in the fields they do not use.
fn is_blank(value: &Value) -> bool {
    match value {
        Value::Null => true,
        Value::String(text) => text.is_empty(),
        Value::Array(items) => items.is_empty(),
        _ => false,
    }
}

#[derive(Default)]
struct PendingCall {
    id: Option<String>,
    name: String,
    arguments: String,
    extra_content: Option<Value>,
}

/// Collects the deltas of one streamed round.
#[derive(Default)]
struct Accumulator {
    /// Whether the request named an effort level and carried images: an error is read by them.
    effort_sent: bool,
    has_images: bool,
    /// Whether any part of an answer has arrived: any field of a delta but its role that says
    /// something, so text, a call, and reasoning under whatever name the provider gives it.
    began: bool,
    text: String,
    refused: bool,
    reasoning: String,
    calls: Vec<PendingCall>,
    finish_reason: Option<String>,
    usage: Option<Usage>,
}

impl Accumulator {
    /// Takes one event. `Err` carries the code and, for the log, what went wrong; the caller adds
    /// the text kept so far.
    fn accept(
        &mut self,
        data: &str,
        on_text: &mut TextSink<'_>,
    ) -> Result<(), (CoachError, Option<String>)> {
        let event = event_json(data)?;
        if let Some(error) = event.get("error").filter(|error| !error.is_null()) {
            let message = error
                .get("message")
                .and_then(Value::as_str)
                .map_or_else(|| error.to_string(), str::to_owned);
            let error = classify_stream_error(&event, &message, self.effort_sent, self.has_images);
            return Err((error, Some(message)));
        }
        // Studio does not ask for usage (`stream_options` is not sent: some runners refuse unknown
        // fields), but a provider that reports it anyway is read (step 7, S5).
        if let Some(usage) = event.get("usage").and_then(|usage| {
            Usage::read(
                usage,
                "/prompt_tokens",
                "/prompt_tokens_details/cached_tokens",
                "/completion_tokens",
            )
        }) {
            self.usage = Some(usage);
        }
        let Some(choice) = event.pointer("/choices/0") else {
            // Usage and keep-alive events carry no choice.
            return Ok(());
        };
        if let Some(delta) = choice.get("delta") {
            self.began |= delta.as_object().is_some_and(|fields| {
                fields
                    .iter()
                    .any(|(name, value)| name != "role" && !is_blank(value))
            });
            // A model that declines says so in `refusal` instead of `content`: that is its answer.
            for (field, text) in ["content", "refusal"]
                .into_iter()
                .filter_map(|field| Some((field, delta.get(field)?.as_str()?)))
            {
                self.refused |= field == "refusal" && !text.is_empty();
                if self.text.len() + text.len() > MAX_ROUND_TEXT_BYTES {
                    return Err((CoachError::LimitExceeded, None));
                }
                self.text.push_str(text);
                if !text.is_empty() {
                    on_text(text);
                }
            }
            if let Some(reasoning) = delta.get("reasoning_content").and_then(Value::as_str) {
                if self.reasoning.len() + reasoning.len() > MAX_ROUND_TEXT_BYTES {
                    return Err((CoachError::LimitExceeded, None));
                }
                self.reasoning.push_str(reasoning);
            }
            if let Some(calls) = delta.get("tool_calls").and_then(Value::as_array) {
                for call in calls {
                    self.accept_call(call).map_err(|error| (error, None))?;
                }
            }
        }
        if let Some(reason) = choice.get("finish_reason").and_then(Value::as_str) {
            self.finish_reason = Some(reason.to_owned());
        }
        Ok(())
    }

    fn accept_call(&mut self, delta: &Value) -> Result<(), CoachError> {
        // Deltas of one call share an index; a provider that sends none sends whole calls.
        let index = match delta.get("index").and_then(Value::as_u64) {
            Some(index) => usize::try_from(index).map_err(|_| CoachError::ProviderFailure)?,
            None => self.calls.len(),
        };
        if index >= MAX_STREAMED_TOOL_CALLS {
            return Err(CoachError::LimitExceeded);
        }
        while self.calls.len() <= index {
            self.calls.push(PendingCall::default());
        }
        let call = &mut self.calls[index];
        // An empty id names nothing: the call then gets an id of its own, like one without any.
        if let Some(id) = delta
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
        {
            call.id = Some(id.to_owned());
        }
        if let Some(extra) = delta.get("extra_content").filter(|extra| extra.is_object()) {
            if extra.to_string().len() > MAX_TOOL_CALL_EXTRA_BYTES {
                return Err(CoachError::LimitExceeded);
            }
            call.extra_content = Some(extra.clone());
        }
        if let Some(function) = delta.get("function") {
            if let Some(name) = function.get("name").and_then(Value::as_str) {
                call.name.push_str(name);
            }
            // Most providers stream the arguments as text; some send the finished object.
            let piece = match function.get("arguments") {
                Some(Value::String(text)) => Some(text.clone()),
                Some(Value::Null) | None => None,
                Some(object) => Some(object.to_string()),
            };
            if let Some(piece) = piece {
                if call.arguments.len() + piece.len() > MAX_TOOL_ARGUMENT_BYTES {
                    return Err(CoachError::LimitExceeded);
                }
                call.arguments.push_str(&piece);
            }
        }
        Ok(())
    }

    /// The round, if the provider said it is complete. A call the provider gave no id gets one
    /// that no call of the turn carries yet (`taken` holds those of the earlier rounds), so that
    /// every tool result names exactly one call.
    fn finish(self, taken: &HashSet<&str>) -> Result<Round, RoundFailure> {
        let fail = |error, text| Err(RoundFailure { error, text });
        match self.finish_reason.as_deref() {
            Some("stop" | "tool_calls" | "function_call") => {}
            Some("length") => return fail(CoachError::AnswerCutOff, self.text),
            Some("content_filter") => return fail(CoachError::ContentFiltered, self.text),
            // A stream that ends without saying why is not a complete answer.
            _ => return fail(CoachError::ProviderFailure, self.text),
        }
        let mut used: HashSet<String> = taken
            .iter()
            .map(|id| (*id).to_owned())
            .chain(self.calls.iter().filter_map(|call| call.id.clone()))
            .collect();
        let mut number = taken.len();
        let mut tool_calls = Vec::with_capacity(self.calls.len());
        for call in self.calls {
            if call.name.is_empty() {
                return fail(CoachError::ProviderFailure, self.text);
            }
            let id = match call.id {
                Some(id) => id,
                None => loop {
                    let candidate = format!("call_{number}");
                    number += 1;
                    if used.insert(candidate.clone()) {
                        break candidate;
                    }
                },
            };
            tool_calls.push(ToolCall {
                id,
                name: call.name,
                arguments: call.arguments,
                extra_content: call.extra_content,
            });
        }
        let mut extra = Map::new();
        if !self.reasoning.is_empty() {
            extra.insert("reasoning_content".into(), self.reasoning.into());
        }
        Ok(Round {
            text: self.text,
            refused: self.refused,
            tool_calls,
            extra,
            usage: self.usage,
        })
    }
}

#[async_trait]
impl ModelBackend for ChatCompletions {
    async fn round(
        &self,
        request: RoundRequest<'_>,
        on_text: &mut TextSink<'_>,
        cancellation: &CancellationToken,
    ) -> Result<Round, RoundFailure> {
        let url = self.address.endpoint("chat/completions");
        let taken: HashSet<&str> = request
            .messages
            .iter()
            .flat_map(|message| match message {
                Message::Assistant { tool_calls, .. } => tool_calls.as_slice(),
                _ => &[],
            })
            .map(|call| call.id.as_str())
            .collect();
        let body = request_body(&request);
        let mut pauses = self.overload_pauses.iter();
        // Each pass asks once; an overload before any part of an answer is asked again after a
        // pause, whether it came as an HTTP status or inside the stream.
        let round = loop {
            let asked = self.ask(&request, &url, &body, on_text, cancellation);
            let AskFailure {
                failure,
                repeatable,
            } = match asked.await {
                Ok(round) => break round,
                Err(refused) => refused,
            };
            let pause = match (repeatable, pauses.next()) {
                (true, Some(pause)) => *pause,
                _ => return Err(failure),
            };
            log::info!(
                "coach: the provider is overloaded; asking again in {} ms",
                pause.as_millis()
            );
            tokio::select! {
                biased;
                () = cancellation.cancelled() => return Err(RoundFailure::new(CoachError::Cancelled)),
                () = tokio::time::sleep(pause) => {}
            }
        };
        let reason = round.finish_reason.clone();
        round.finish(&taken).inspect_err(|failure| {
            log::warn!(
                "coach: chat completions round ended with {:?}, finish_reason={}",
                failure.error,
                self.diagnostic(reason.as_deref().unwrap_or("none"))
            );
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::coach::{backend::ToolSpec, test_server};
    use axum::{
        body::StreamBody,
        http::{header::AUTHORIZATION, header::CONTENT_TYPE, HeaderMap, StatusCode},
        response::IntoResponse,
        routing::post,
        Json, Router,
    };
    use std::sync::{Arc, Mutex};

    type Seen = Arc<Mutex<Vec<(Option<String>, Value)>>>;

    fn sse(chunks: Vec<String>) -> impl IntoResponse {
        let stream =
            futures_util::stream::iter(chunks.into_iter().map(Ok::<_, std::convert::Infallible>));
        (
            [(CONTENT_TYPE, "text/event-stream")],
            StreamBody::new(stream),
        )
    }

    fn event(value: Value) -> String {
        format!("data: {value}\n\n")
    }

    fn text_delta(text: &str) -> String {
        event(json!({ "choices": [{ "index": 0, "delta": { "content": text } }] }))
    }

    fn finish(reason: &str) -> String {
        event(json!({ "choices": [{ "index": 0, "delta": {}, "finish_reason": reason }] }))
    }

    /// A provider double that answers every round with `chunks` and records what it was sent.
    fn provider(chunks: Vec<String>) -> (test_server::TestServer, Seen) {
        let seen = Seen::default();
        let record = seen.clone();
        let router = Router::new().route(
            "/v1/chat/completions",
            post(move |headers: HeaderMap, Json(body): Json<Value>| {
                let authorization = headers
                    .get(AUTHORIZATION)
                    .and_then(|value| value.to_str().ok())
                    .map(str::to_owned);
                record.lock().unwrap().push((authorization, body));
                let chunks = chunks.clone();
                async move { sse(chunks) }
            }),
        );
        (test_server::serve(router), seen)
    }

    fn refusing(status: StatusCode, body: Value) -> test_server::TestServer {
        test_server::serve(Router::new().route(
            "/v1/chat/completions",
            post(move || {
                let body = body.clone();
                async move { (status, Json(body)) }
            }),
        ))
    }

    /// Pauses as short as the tests can afford, two of them as in [`OVERLOAD_PAUSES`].
    const TEST_OVERLOAD_PAUSES: &[Duration] = &[Duration::from_millis(1), Duration::from_millis(1)];

    fn backend(server: &test_server::TestServer, key: Option<&str>) -> ChatCompletions {
        ChatCompletions {
            overload_pauses: TEST_OVERLOAD_PAUSES,
            ..ChatCompletions::new(
                crate::infra::net::local_streaming_http_client(reqwest::Client::builder()).unwrap(),
                Address::parse(&server.url("/v1")).unwrap(),
                key.map(str::to_owned),
            )
        }
    }

    fn tools() -> Vec<ToolSpec> {
        vec![ToolSpec {
            name: "analyse",
            description: "Analyse a line.",
            parameters: json!({ "type": "object", "properties": {} }),
        }]
    }

    async fn run(
        backend: &ChatCompletions,
        messages: &[Message],
        effort: Option<&str>,
        tools: &[ToolSpec],
    ) -> (Result<Round, RoundFailure>, String) {
        let mut streamed = String::new();
        let result = backend
            .round(
                RoundRequest {
                    model: "test-model",
                    effort,
                    system: "You are a coach.",
                    messages,
                    tools,
                    namespace: crate::coach::backend::CHESS_TOOL_NAMESPACE,
                    cache_key: None,
                },
                &mut |text| streamed.push_str(text),
                &CancellationToken::new(),
            )
            .await;
        (result, streamed)
    }

    fn user() -> Vec<Message> {
        vec![Message::User("What is the plan?".into())]
    }

    #[tokio::test]
    async fn usage_is_read_when_a_provider_reports_it_and_no_cache_field_is_ever_sent() {
        let usage = |value: Value| event(json!({ "choices": [], "usage": value }));
        let (server, seen) = provider(vec![
            text_delta("Castle."),
            finish("stop"),
            // The usage chunk some providers send last, with no choice.
            usage(json!({
                "prompt_tokens": 1200,
                "completion_tokens": 40,
                "prompt_tokens_details": { "cached_tokens": 1024 },
            })),
        ]);
        let mut streamed = String::new();
        let round = backend(&server, None)
            .round(
                RoundRequest {
                    model: "test-model",
                    effort: None,
                    system: "You are a coach.",
                    messages: &user(),
                    tools: &tools(),
                    namespace: crate::coach::backend::CHESS_TOOL_NAMESPACE,
                    cache_key: Some("0123abcd"),
                },
                &mut |text| streamed.push_str(text),
                &CancellationToken::new(),
            )
            .await
            .unwrap();
        assert_eq!(round.text, "Castle.");
        assert_eq!(
            round.usage,
            Some(Usage {
                input: Some(1200),
                cached_input: Some(1024),
                output: Some(40),
            })
        );
        // The cache key is a field of the ChatGPT route only; this route never sends one.
        let (_, body) = seen.lock().unwrap()[0].clone();
        let sent = body.to_string();
        assert!(!sent.contains("0123abcd"), "{sent}");
        assert!(body.get("prompt_cache_key").is_none());
        assert!(body.get("stream_options").is_none());

        // Missing or malformed usage is no usage, never an error.
        for chunks in [
            vec![text_delta("Castle."), finish("stop")],
            vec![
                text_delta("Castle."),
                finish("stop"),
                usage(json!({ "prompt_tokens": "many", "completion_tokens": -1 })),
            ],
            vec![text_delta("Castle."), finish("stop"), usage(json!("none"))],
        ] {
            let (server, _) = provider(chunks);
            let (round, _) = run(&backend(&server, None), &user(), None, &tools()).await;
            let round = round.unwrap();
            assert_eq!(round.text, "Castle.");
            assert_eq!(round.usage, None);
        }
    }

    #[tokio::test]
    async fn a_refusal_is_the_answer() {
        let declined = |text: Value| {
            event(
                json!({ "choices": [{ "index": 0, "delta": { "content": null, "refusal": text } }] }),
            )
        };
        let (server, _) = provider(vec![
            declined(Value::Null),
            declined(json!("I cannot ")),
            declined(json!("help with that.")),
            finish("stop"),
        ]);
        let (result, streamed) = run(&backend(&server, None), &user(), None, &tools()).await;
        let round = result.unwrap();
        assert_eq!(round.text, "I cannot help with that.");
        assert!(round.refused);
        assert_eq!(streamed, "I cannot help with that.");
    }

    #[tokio::test]
    async fn a_text_round_streams_and_completes_on_stop() {
        let (server, seen) = provider(vec![
            ": keep-alive\n\n".into(),
            text_delta("Play "),
            // An empty refusal beside the words is none.
            event(
                json!({ "choices": [{ "index": 0, "delta": { "content": "[[Nf3]].", "refusal": "" } }] }),
            ),
            event(json!({ "choices": [], "usage": { "total_tokens": 9 } })),
            finish("stop"),
            "data: [DONE]\n\n".into(),
        ]);
        let (result, streamed) =
            run(&backend(&server, Some("sk-test")), &user(), None, &tools()).await;
        let round = result.unwrap();
        assert_eq!(round.text, "Play [[Nf3]].");
        assert!(!round.refused);
        assert_eq!(streamed, "Play [[Nf3]].");
        assert!(round.tool_calls.is_empty());

        let seen = seen.lock().unwrap();
        let (authorization, body) = &seen[0];
        assert_eq!(authorization.as_deref(), Some("Bearer sk-test"));
        assert_eq!(body["model"], "test-model");
        assert_eq!(body["stream"], true);
        assert_eq!(
            body["messages"][0],
            json!({ "role": "system", "content": "You are a coach." })
        );
        assert_eq!(
            body["messages"][1],
            json!({ "role": "user", "content": "What is the plan?" })
        );
        assert_eq!(body["tools"][0]["function"]["name"], "analyse");
        // No effort is sent unless one was chosen, and `tool_choice` never is.
        assert!(body.get("reasoning_effort").is_none());
        assert!(body.get("tool_choice").is_none());
    }

    #[tokio::test]
    async fn effort_is_sent_only_when_chosen_and_a_keyless_runner_gets_no_header() {
        let (server, seen) = provider(vec![text_delta("ok"), finish("stop")]);
        let backend = backend(&server, None);
        run(&backend, &user(), Some("high"), &[]).await.0.unwrap();
        let seen = seen.lock().unwrap();
        let (authorization, body) = &seen[0];
        assert!(authorization.is_none());
        assert_eq!(body["reasoning_effort"], "high");
        assert!(body.get("tools").is_none());
    }

    #[tokio::test]
    async fn tool_calls_split_across_chunks_are_joined_by_index() {
        let call = |index: u64, id: Option<&str>, name: Option<&str>, arguments: &str| {
            let mut function = Map::new();
            if let Some(name) = name {
                function.insert("name".into(), name.into());
            }
            function.insert("arguments".into(), arguments.into());
            let mut delta = Map::new();
            delta.insert("index".into(), index.into());
            if let Some(id) = id {
                delta.insert("id".into(), id.into());
            }
            delta.insert("function".into(), function.into());
            event(json!({ "choices": [{ "index": 0, "delta": { "tool_calls": [delta] } }] }))
        };
        let (server, _) = provider(vec![
            call(0, Some("call_a"), Some("analyse"), "{\"line\":"),
            call(1, Some("call_b"), Some("analyse"), "{}"),
            call(0, None, None, "\"Nf3\"}"),
            finish("tool_calls"),
        ]);
        let round = run(&backend(&server, None), &user(), None, &tools())
            .await
            .0
            .unwrap();
        assert_eq!(
            round.tool_calls,
            [
                ToolCall {
                    id: "call_a".into(),
                    name: "analyse".into(),
                    arguments: "{\"line\":\"Nf3\"}".into(),
                    extra_content: None,
                },
                ToolCall {
                    id: "call_b".into(),
                    name: "analyse".into(),
                    arguments: "{}".into(),
                    extra_content: None,
                },
            ]
        );
    }

    #[tokio::test]
    async fn the_assistant_round_and_its_tool_results_are_sent_back_with_provider_fields() {
        let (server, seen) = provider(vec![
            event(
                json!({ "choices": [{ "index": 0, "delta": { "reasoning_content": "Think " } }] }),
            ),
            event(
                json!({ "choices": [{ "index": 0, "delta": { "reasoning_content": "hard." } }] }),
            ),
            event(json!({ "choices": [{ "index": 0, "delta": { "tool_calls": [
                { "id": "c1", "function": { "name": "analyse", "arguments": { "line": "e4" } } }
            ] } }] })),
            finish("stop"),
        ]);
        let backend = backend(&server, None);
        let round = run(&backend, &user(), None, &tools()).await.0.unwrap();
        assert_eq!(round.extra["reasoning_content"], "Think hard.");
        assert_eq!(round.tool_calls[0].arguments, "{\"line\":\"e4\"}");

        let mut messages = user();
        messages.push(round.into_message());
        messages.push(Message::ToolResult {
            call_id: "c1".into(),
            content: "{\"lines\":[]}".into(),
        });
        // The loop's last-step line follows the tool results as a user message (step 7b, T3).
        messages.push(Message::User(
            crate::coach::model_loop::LAST_STEP_LINE.into(),
        ));
        run(&backend, &messages, None, &tools()).await.0.unwrap();
        let seen = seen.lock().unwrap();
        let sent = &seen[1].1["messages"];
        assert_eq!(sent[2]["role"], "assistant");
        assert_eq!(sent[2]["content"], Value::Null);
        assert_eq!(sent[2]["reasoning_content"], "Think hard.");
        assert_eq!(sent[2]["tool_calls"][0]["id"], "c1");
        assert_eq!(sent[2]["tool_calls"][0]["type"], "function");
        assert_eq!(
            sent[2]["tool_calls"][0]["function"]["arguments"],
            "{\"line\":\"e4\"}"
        );
        assert_eq!(
            sent[3],
            json!({ "role": "tool", "tool_call_id": "c1", "content": "{\"lines\":[]}" })
        );
        assert_eq!(
            sent[4],
            json!({ "role": "user", "content": crate::coach::model_loop::LAST_STEP_LINE })
        );
        assert_eq!(sent.as_array().unwrap().len(), 5);
    }

    /// Gemini's shape: whole calls without an index, the reasoning signature attached to the
    /// first call of a step only, and sometimes an empty id.
    #[tokio::test]
    async fn what_a_provider_attaches_to_a_tool_call_goes_back_with_that_call() {
        let signature = json!({ "google": { "thought_signature": "c2lnbmF0dXJl" } });
        let (server, seen) = provider(vec![
            event(
                json!({ "choices": [{ "index": 0, "delta": { "role": "assistant", "tool_calls": [
                { "id": "", "type": "function", "extra_content": signature,
                  "function": { "name": "analyse", "arguments": "{\"line\":\"e4\"}" } }
            ] } }] }),
            ),
            event(json!({ "choices": [{ "index": 0, "delta": { "tool_calls": [
                { "id": "second", "type": "function",
                  "function": { "name": "analyse", "arguments": "{\"line\":\"d4\"}" } }
            ] } }] })),
            finish("tool_calls"),
        ]);
        let backend = backend(&server, None);
        let round = run(&backend, &user(), None, &tools()).await.0.unwrap();
        assert_eq!(
            round.tool_calls,
            [
                ToolCall {
                    // The empty id was replaced, so the tool result can name its call.
                    id: "call_0".into(),
                    name: "analyse".into(),
                    arguments: "{\"line\":\"e4\"}".into(),
                    extra_content: Some(signature.clone()),
                },
                ToolCall {
                    id: "second".into(),
                    name: "analyse".into(),
                    arguments: "{\"line\":\"d4\"}".into(),
                    extra_content: None,
                },
            ]
        );

        let mut messages = user();
        messages.push(round.into_message());
        for call_id in ["call_0", "second"] {
            messages.push(Message::ToolResult {
                call_id: call_id.into(),
                content: "{\"lines\":[]}".into(),
            });
        }
        // The next round's call comes without an id again: its id is not one the turn has used.
        let next = run(&backend, &messages, None, &tools()).await.0.unwrap();
        assert_eq!(next.tool_calls[0].id, "call_2");
        assert_eq!(next.tool_calls[1].id, "second");
        let seen = seen.lock().unwrap();
        let calls = &seen[1].1["messages"][2]["tool_calls"];
        // The first call carries what it came with, byte for byte; the second gets no field.
        assert_eq!(calls[0]["id"], "call_0");
        assert_eq!(calls[0]["extra_content"], signature);
        assert_eq!(
            calls[1],
            json!({
                "id": "second",
                "type": "function",
                "function": { "name": "analyse", "arguments": "{\"line\":\"d4\"}" },
            })
        );
        assert_eq!(seen[1].1["messages"][3]["tool_call_id"], "call_0");
    }

    #[tokio::test]
    async fn an_attachment_that_is_no_object_is_dropped_and_an_oversized_one_ends_the_round() {
        let with = |extra: Value| {
            event(json!({ "choices": [{ "index": 0, "delta": { "tool_calls": [
                { "index": 0, "id": "c", "extra_content": extra,
                  "function": { "name": "analyse", "arguments": "{}" } }
            ] } }] }))
        };
        let (server, _) = provider(vec![with(json!("text")), finish("tool_calls")]);
        let round = run(&backend(&server, None), &user(), None, &tools())
            .await
            .0
            .unwrap();
        assert_eq!(round.tool_calls[0].extra_content, None);

        let big =
            json!({ "google": { "thought_signature": "s".repeat(MAX_TOOL_CALL_EXTRA_BYTES) } });
        let (server, _) = provider(vec![with(big), finish("tool_calls")]);
        let error = run(&backend(&server, None), &user(), None, &tools())
            .await
            .0
            .unwrap_err();
        assert_eq!(error.error, CoachError::LimitExceeded);
    }

    #[tokio::test]
    async fn a_round_is_complete_only_when_the_provider_says_so() {
        let nameless = event(json!({ "choices": [{ "index": 0, "delta": { "tool_calls": [
            { "index": 0, "id": "c", "function": { "arguments": "{}" } }
        ] } }] }));
        for (chunks, expected, logged) in [
            (
                vec![text_delta("Half an ans")],
                CoachError::ProviderFailure,
                "round ended with ProviderFailure, finish_reason=none",
            ),
            (
                vec![text_delta("Half an ans"), finish("sk-test\nodd")],
                CoachError::ProviderFailure,
                "round ended with ProviderFailure, finish_reason=[key] odd",
            ),
            (
                vec![text_delta("Half an ans"), nameless, finish("tool_calls")],
                CoachError::ProviderFailure,
                "round ended with ProviderFailure, finish_reason=tool_calls",
            ),
            (
                vec![text_delta("Half an ans"), finish("length")],
                CoachError::AnswerCutOff,
                "round ended with AnswerCutOff, finish_reason=length",
            ),
            (
                vec![text_delta("Half an ans"), finish("content_filter")],
                CoachError::ContentFiltered,
                "round ended with ContentFiltered, finish_reason=content_filter",
            ),
            (
                vec![
                    text_delta("Half an ans"),
                    event(json!({ "error": { "message": "upstream sk-test died", "code": 502 } })),
                ],
                CoachError::ProviderFailure,
                "stream failed with ProviderFailure: upstream [key] died",
            ),
            // An overload after text is not asked again: the text would come twice.
            (
                vec![
                    text_delta("Half an ans"),
                    event(json!({ "error": { "message": "busy", "code": 503 } })),
                ],
                CoachError::ProviderOverloaded,
                "stream failed with ProviderOverloaded: busy",
            ),
            (
                vec![text_delta("Half an ans"), "data: not json\n\n".into()],
                CoachError::ProviderFailure,
                "stream failed with ProviderFailure: an event is not JSON (column 2)",
            ),
        ] {
            let capture = crate::error::LogCaptureScope::start();
            let (server, _) = provider(chunks);
            let (result, streamed) =
                run(&backend(&server, Some("sk-test")), &user(), None, &tools()).await;
            // The text streamed so far is kept with the failure.
            assert_eq!(
                result.unwrap_err(),
                RoundFailure {
                    error: expected,
                    text: "Half an ans".into()
                }
            );
            assert_eq!(streamed, "Half an ans");
            // One line says what ended the round, without the key or the answer.
            assert_eq!(
                capture.messages(),
                [format!("coach: chat completions {logged}")]
            );
        }
    }

    #[tokio::test]
    async fn an_event_beyond_the_streams_bound_ends_the_round_and_is_logged() {
        let capture = crate::error::LogCaptureScope::start();
        let line = format!("data: {}\n\n", "x".repeat(crate::coach::sse::MAX_SSE_BYTES));
        let (server, _) = provider(vec![line]);
        let error = run(&backend(&server, None), &user(), None, &tools())
            .await
            .0
            .unwrap_err();
        assert_eq!(error, RoundFailure::new(CoachError::ProviderFailure));
        assert_eq!(
            capture.messages(),
            ["coach: a stream event could not be read: TooLarge"]
        );
    }

    #[tokio::test]
    async fn oversized_text_arguments_and_call_counts_end_the_round() {
        let big_text = "x".repeat(MAX_ROUND_TEXT_BYTES / 2 + 1);
        let big_argument = "y".repeat(MAX_TOOL_ARGUMENT_BYTES / 2 + 1);
        let argument = |text: &str| {
            event(json!({ "choices": [{ "index": 0, "delta": { "tool_calls": [
                { "index": 0, "id": "c", "function": { "name": "analyse", "arguments": text } }
            ] } }] }))
        };
        let too_many = event(json!({ "choices": [{ "index": 0, "delta": { "tool_calls": [
            { "index": MAX_STREAMED_TOOL_CALLS, "id": "c", "function": { "name": "analyse", "arguments": "{}" } }
        ] } }] }));
        for chunks in [
            vec![text_delta(&big_text), text_delta(&big_text), finish("stop")],
            vec![
                argument(&big_argument),
                argument(&big_argument),
                finish("tool_calls"),
            ],
            vec![too_many, finish("tool_calls")],
        ] {
            let capture = crate::error::LogCaptureScope::start();
            let (server, _) = provider(chunks);
            let error = run(&backend(&server, None), &user(), None, &tools())
                .await
                .0
                .unwrap_err();
            assert_eq!(error.error, CoachError::LimitExceeded);
            // The code says which bound it was; there is nothing of the provider's to add.
            assert_eq!(
                capture.messages(),
                ["coach: chat completions stream failed with LimitExceeded: no message"]
            );
        }
    }

    #[tokio::test]
    async fn refusals_are_told_apart_by_status_and_wording() {
        let message = |text: &str| json!({ "error": { "message": text } });
        for (status, body, effort, expected) in [
            (
                StatusCode::UNAUTHORIZED,
                message("Incorrect API key"),
                None,
                CoachError::KeyRejected,
            ),
            (
                StatusCode::FORBIDDEN,
                message("no access"),
                None,
                CoachError::KeyRejected,
            ),
            // OpenRouter answers flagged input with the same status; other metadata says nothing.
            (
                StatusCode::FORBIDDEN,
                json!({ "error": { "code": 403, "message": "no access", "metadata": {
                    "provider_name": "OpenAI"
                } } }),
                None,
                CoachError::KeyRejected,
            ),
            (
                StatusCode::FORBIDDEN,
                json!({ "error": { "code": 403, "message": "flagged", "metadata": {
                    "reasons": ["violence"], "flagged_input": "take...king",
                    "provider_name": "OpenAI", "model_slug": "openai/x"
                } } }),
                None,
                CoachError::ContentFiltered,
            ),
            // Gemini answers a wrong or missing key with 400, and wraps the error in a list.
            (
                StatusCode::BAD_REQUEST,
                json!([{ "error": { "code": 400, "message": "Please pass a valid API key", "status": "INVALID_ARGUMENT" } }]),
                None,
                CoachError::KeyRejected,
            ),
            (
                StatusCode::BAD_REQUEST,
                json!([{ "error": { "code": 400, "message": "Missing or invalid Authorization header.", "status": "INVALID_ARGUMENT" } }]),
                None,
                CoachError::KeyRejected,
            ),
            (
                StatusCode::TOO_MANY_REQUESTS,
                message("slow down"),
                None,
                CoachError::RateLimited,
            ),
            (
                StatusCode::BAD_REQUEST,
                json!({ "error": "registry.ollama.ai/library/gemma:2b does not support tools" }),
                None,
                CoachError::NoFunctionCalling,
            ),
            (
                StatusCode::NOT_FOUND,
                message("No endpoints found that support tool use."),
                None,
                CoachError::NoFunctionCalling,
            ),
            (
                StatusCode::BAD_REQUEST,
                message("Unsupported parameter: 'reasoning_effort'"),
                Some("high"),
                CoachError::EffortRejected,
            ),
            // Without an effort in the request the same wording is not blamed on it.
            (
                StatusCode::BAD_REQUEST,
                message("Unsupported parameter: 'reasoning_effort'"),
                None,
                CoachError::ProviderFailure,
            ),
            (
                StatusCode::BAD_REQUEST,
                message("The model `gone` does not exist"),
                None,
                CoachError::ModelUnavailable,
            ),
            (
                StatusCode::NOT_FOUND,
                message("unknown"),
                None,
                CoachError::ModelUnavailable,
            ),
            (
                StatusCode::BAD_REQUEST,
                message("This model's maximum context length is 4096 tokens. However, your messages resulted in 24310 tokens."),
                Some("high"),
                CoachError::RequestTooLong,
            ),
            (
                StatusCode::PAYLOAD_TOO_LARGE,
                json!("too large"),
                None,
                CoachError::RequestTooLong,
            ),
            (
                StatusCode::BAD_REQUEST,
                message("bad request"),
                None,
                CoachError::ProviderFailure,
            ),
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                json!("oops"),
                None,
                CoachError::ProviderFailure,
            ),
            // Gemini's answer for an overloaded model (seen 2026-12-07), after every retry.
            (
                StatusCode::SERVICE_UNAVAILABLE,
                json!([{ "error": { "code": 503, "message": "This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.", "status": "UNAVAILABLE" } }]),
                None,
                CoachError::ProviderOverloaded,
            ),
            // A CDN in front of the provider gave up waiting (seen 2026-11-27 on a photo read).
            (
                StatusCode::GATEWAY_TIMEOUT,
                json!("<HTML><TITLE>ERROR: The request could not be satisfied</TITLE></HTML>"),
                Some("high"),
                CoachError::ProviderTimeout,
            ),
        ] {
            let server = refusing(status, body.clone());
            let error = run(
                &backend(&server, Some("sk-test")),
                &user(),
                effort,
                &tools(),
            )
            .await
            .0
            .unwrap_err();
            assert_eq!(error, RoundFailure::new(expected), "{status} {body}");
        }
    }

    /// A provider that refuses the first `refusals` requests with `status` and then answers
    /// "Castle."; the number of requests it was sent.
    fn refusing_first(
        refusals: usize,
        status: StatusCode,
    ) -> (test_server::TestServer, Arc<Mutex<usize>>) {
        let requests = Arc::new(Mutex::new(0));
        let counted = requests.clone();
        let router = Router::new().route(
            "/v1/chat/completions",
            post(move || {
                let counted = counted.clone();
                async move {
                    let mut requests = counted.lock().unwrap();
                    *requests += 1;
                    if *requests <= refusals {
                        (status, Json(json!({ "error": { "message": "busy" } }))).into_response()
                    } else {
                        sse(vec![text_delta("Castle."), finish("stop")]).into_response()
                    }
                }
            }),
        );
        (test_server::serve(router), requests)
    }

    #[tokio::test]
    async fn an_error_event_before_any_answer_is_read_like_the_refusal_it_stands_for() {
        for (error, expected) in [
            (
                json!({ "code": 429, "message": "Rate limit exceeded" }),
                CoachError::RateLimited,
            ),
            (
                json!({ "code": "rate_limit_exceeded", "message": "slow down" }),
                CoachError::RateLimited,
            ),
            (
                json!({ "code": 400, "message": "the request exceeds the available context size, try increasing it" }),
                CoachError::RequestTooLong,
            ),
            (
                json!({ "message": "Cannot truncate prompt: context length of only 4096 tokens" }),
                CoachError::RequestTooLong,
            ),
            (
                json!({ "code": 403, "message": "flagged", "metadata": { "flagged_input": "take...king" } }),
                CoachError::ContentFiltered,
            ),
            (
                json!({ "code": 502, "message": "bad gateway" }),
                CoachError::ProviderFailure,
            ),
            (json!({ "message": "died" }), CoachError::ProviderFailure),
        ] {
            let (server, seen) = provider(vec![event(json!({ "error": error }))]);
            let (result, _) = run(&backend(&server, None), &user(), None, &[]).await;
            assert_eq!(result.unwrap_err(), RoundFailure::new(expected), "{error}");
            assert_eq!(seen.lock().unwrap().len(), 1, "{error}");
        }
    }

    #[tokio::test]
    async fn an_error_event_is_read_by_the_effort_and_the_pictures_the_request_carried() {
        let pictures = vec![Message::UserWithImages {
            text: "Which position?".into(),
            images: vec!["data:image/jpeg;base64,AAAA".into()],
        }];
        let effort = "Unsupported parameter: 'reasoning_effort'";
        let images = "This model does not support image inputs.";
        for (message, messages, sent, expected) in [
            (effort, user(), Some("high"), CoachError::EffortRejected),
            (effort, user(), None, CoachError::ProviderFailure),
            (images, pictures, None, CoachError::ImagesUnsupported),
            (images, user(), None, CoachError::ProviderFailure),
        ] {
            let error = json!({ "error": { "code": 400, "message": message } });
            let (server, _) = provider(vec![event(error)]);
            let (result, _) = run(&backend(&server, None), &messages, sent, &[]).await;
            assert_eq!(
                result.unwrap_err(),
                RoundFailure::new(expected),
                "{message} {sent:?}"
            );
        }
    }

    #[tokio::test]
    async fn an_overload_inside_the_stream_is_asked_again_only_before_any_part_of_an_answer() {
        let overloaded = || event(json!({ "error": { "code": 503, "message": "busy" } }));
        let delta = |fields: Value| event(json!({ "choices": [{ "index": 0, "delta": fields }] }));
        let asked = 1 + TEST_OVERLOAD_PAUSES.len();
        for (before, requests) in [
            (vec![], asked),
            // A first chunk that names the role and fills in unused fields is no answer yet.
            (
                vec![delta(
                    json!({ "role": "assistant", "content": "", "tool_calls": [], "reasoning": null }),
                )],
                asked,
            ),
            (vec![text_delta("Half")], 1),
            (vec![delta(json!({ "reasoning_content": "Hm" }))], 1),
            (vec![delta(json!({ "reasoning": "Hm" }))], 1),
            (
                vec![delta(json!({ "tool_calls": [{ "index": 0, "id": "c" }] }))],
                1,
            ),
        ] {
            let chunks: Vec<String> = before.into_iter().chain([overloaded()]).collect();
            let (server, seen) = provider(chunks.clone());
            let (result, _) = run(&backend(&server, None), &user(), None, &tools()).await;
            assert_eq!(
                result.unwrap_err().error,
                CoachError::ProviderOverloaded,
                "{chunks:?}"
            );
            assert_eq!(seen.lock().unwrap().len(), requests, "{chunks:?}");
        }
    }

    #[test]
    fn a_backend_asks_an_overloaded_provider_again_after_two_and_five_seconds() {
        assert_eq!(
            OVERLOAD_PAUSES,
            [Duration::from_secs(2), Duration::from_secs(5)]
        );
        let backend = ChatCompletions::new(
            reqwest::Client::new(),
            Address::parse("https://example.com/v1").unwrap(),
            None,
        );
        assert_eq!(backend.overload_pauses, OVERLOAD_PAUSES);
    }

    #[tokio::test]
    async fn an_overloaded_provider_is_asked_again_after_each_pause_and_then_given_up_on() {
        // Refused twice: the third request answers, and the round is the answer.
        let (server, requests) = refusing_first(2, StatusCode::SERVICE_UNAVAILABLE);
        let (round, streamed) = run(&backend(&server, None), &user(), None, &[]).await;
        assert_eq!(round.unwrap().text, "Castle.");
        assert_eq!(streamed, "Castle.");
        assert_eq!(*requests.lock().unwrap(), 3);

        // Refused every time: one request and one per pause, then the overload is the answer.
        for status in [
            StatusCode::SERVICE_UNAVAILABLE,
            StatusCode::from_u16(529).unwrap(),
        ] {
            let (server, requests) = refusing_first(usize::MAX, status);
            let (round, streamed) = run(&backend(&server, None), &user(), None, &[]).await;
            assert_eq!(
                round.unwrap_err(),
                RoundFailure::new(CoachError::ProviderOverloaded)
            );
            assert!(streamed.is_empty());
            assert_eq!(
                *requests.lock().unwrap(),
                1 + TEST_OVERLOAD_PAUSES.len(),
                "{status}"
            );
        }

        // Any other refusal is not asked again.
        for status in [
            StatusCode::INTERNAL_SERVER_ERROR,
            StatusCode::TOO_MANY_REQUESTS,
        ] {
            let (server, requests) = refusing_first(usize::MAX, status);
            let (round, _) = run(&backend(&server, None), &user(), None, &[]).await;
            assert!(round.is_err());
            assert_eq!(*requests.lock().unwrap(), 1, "{status}");
        }
    }

    #[tokio::test]
    async fn a_turn_cancelled_during_an_overload_pause_ends_at_once_without_asking_again() {
        let (server, requests) = refusing_first(usize::MAX, StatusCode::SERVICE_UNAVAILABLE);
        const LONG_PAUSE: &[Duration] = &[Duration::from_secs(600)];
        let backend = ChatCompletions {
            overload_pauses: LONG_PAUSE,
            ..backend(&server, None)
        };
        let cancellation = CancellationToken::new();
        let cancel = cancellation.clone();
        let asked = requests.clone();
        tokio::spawn(async move {
            while *asked.lock().unwrap() == 0 {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            // Long enough for the refusal to arrive and be read, so the pause is what runs.
            tokio::time::sleep(Duration::from_millis(300)).await;
            cancel.cancel();
        });
        let result = tokio::time::timeout(
            Duration::from_secs(30),
            backend.round(
                RoundRequest {
                    model: "test-model",
                    effort: None,
                    system: "",
                    messages: &user(),
                    tools: &[],
                    namespace: crate::coach::backend::CHESS_TOOL_NAMESPACE,
                    cache_key: None,
                },
                &mut |_| {},
                &cancellation,
            ),
        )
        .await
        .expect("the pause ends with the cancellation");
        assert_eq!(
            result.unwrap_err(),
            RoundFailure::new(CoachError::Cancelled)
        );
        assert_eq!(*requests.lock().unwrap(), 1);
    }

    #[tokio::test]
    async fn an_unreachable_provider_is_a_network_failure() {
        let address = format!("{}/v1", test_server::UNREACHABLE_ORIGIN);
        let backend = ChatCompletions::new(
            crate::infra::net::local_streaming_http_client(reqwest::Client::builder()).unwrap(),
            Address::parse(&address).unwrap(),
            None,
        );
        let error = run(&backend, &user(), None, &[]).await.0.unwrap_err();
        assert_eq!(error, RoundFailure::new(CoachError::Network));
    }

    #[tokio::test]
    async fn cancellation_ends_a_silent_stream_at_once_and_keeps_the_text() {
        let router = Router::new().route(
            "/v1/chat/completions",
            post(|| async {
                let first = futures_util::stream::iter([Ok::<_, std::convert::Infallible>(
                    text_delta("Thinking"),
                )]);
                let silent = futures_util::stream::pending();
                (
                    [(CONTENT_TYPE, "text/event-stream")],
                    StreamBody::new(futures_util::StreamExt::chain(first, silent)),
                )
            }),
        );
        let server = test_server::serve(router);
        let backend = backend(&server, None);
        let cancellation = CancellationToken::new();
        let (seen_text, mut text_seen) = tokio::sync::mpsc::unbounded_channel::<()>();
        let cancel = cancellation.clone();
        tokio::spawn(async move {
            text_seen.recv().await;
            cancel.cancel();
        });
        let messages = user();
        let capture = crate::error::LogCaptureScope::start();
        let result = tokio::time::timeout(
            std::time::Duration::from_secs(10),
            backend.round(
                RoundRequest {
                    model: "m",
                    effort: None,
                    system: "s",
                    messages: &messages,
                    tools: &[],
                    namespace: crate::coach::backend::CHESS_TOOL_NAMESPACE,
                    cache_key: None,
                },
                &mut |_| {
                    let _ = seen_text.send(());
                },
                &cancellation,
            ),
        )
        .await
        .expect("cancellation must end the round");
        assert_eq!(
            result.unwrap_err(),
            RoundFailure {
                error: CoachError::Cancelled,
                text: "Thinking".into()
            }
        );
        // A stop is no failure: nothing is logged.
        assert!(capture.messages().is_empty());
    }

    #[tokio::test]
    async fn a_provider_that_sends_no_answer_within_the_read_timeout_timed_out() {
        let router = Router::new().route(
            "/v1/chat/completions",
            post(|| async {
                tokio::time::sleep(std::time::Duration::from_secs(3)).await;
                StatusCode::OK
            }),
        );
        let server = test_server::serve(router);
        let backend = ChatCompletions::new(
            reqwest::Client::builder()
                .no_proxy()
                .read_timeout(std::time::Duration::from_millis(300))
                .build()
                .unwrap(),
            Address::parse(&server.url("/v1")).unwrap(),
            None,
        );
        let error = run(&backend, &user(), None, &[]).await.0.unwrap_err();
        assert_eq!(error, RoundFailure::new(CoachError::ProviderTimeout));
    }

    #[tokio::test]
    async fn a_stream_that_falls_silent_past_the_read_timeout_timed_out_and_keeps_the_text() {
        let router = Router::new().route(
            "/v1/chat/completions",
            post(|| async {
                let first = futures_util::stream::iter([Ok::<_, std::convert::Infallible>(
                    text_delta("Thinking"),
                )]);
                let silent = futures_util::stream::pending();
                (
                    [(CONTENT_TYPE, "text/event-stream")],
                    StreamBody::new(futures_util::StreamExt::chain(first, silent)),
                )
            }),
        );
        let server = test_server::serve(router);
        let backend = ChatCompletions::new(
            reqwest::Client::builder()
                .no_proxy()
                .read_timeout(std::time::Duration::from_millis(300))
                .build()
                .unwrap(),
            Address::parse(&server.url("/v1")).unwrap(),
            None,
        );
        let messages = user();
        let result = tokio::time::timeout(
            std::time::Duration::from_secs(10),
            backend.round(
                RoundRequest {
                    model: "m",
                    effort: None,
                    system: "s",
                    messages: &messages,
                    tools: &[],
                    namespace: crate::coach::backend::CHESS_TOOL_NAMESPACE,
                    cache_key: None,
                },
                &mut |_| {},
                &CancellationToken::new(),
            ),
        )
        .await
        .expect("the read timeout must end the round");
        assert_eq!(
            result.unwrap_err(),
            RoundFailure {
                error: CoachError::ProviderTimeout,
                text: "Thinking".into()
            }
        );
    }

    #[test]
    fn a_diagnostic_of_this_backend_never_carries_its_key() {
        let backend = ChatCompletions::new(
            reqwest::Client::new(),
            Address::parse("http://localhost:1/v1").unwrap(),
            Some("sk-secret".into()),
        );
        let text = format!("Incorrect key sk-secret. {}", "z".repeat(2000));
        let diagnostic = backend.diagnostic(&text);
        assert!(!diagnostic.contains("sk-secret"));
        assert!(diagnostic.contains("[key]"));
        assert!(diagnostic.chars().count() < text.chars().count());
    }

    #[tokio::test]
    async fn user_message_with_images_serialises_content_array_without_detail_and_classifies_image_refusal(
    ) {
        let img1 = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
        let img2 = "data:image/jpeg;base64,/9j/4BBQSg==";
        let messages = vec![Message::UserWithImages {
            text: "Transcribe this sheet.".into(),
            images: vec![img1.into(), img2.into()],
        }];
        let (server, seen) = provider(vec![text_delta("{}"), finish("stop")]);
        run(&backend(&server, None), &messages, None, &[])
            .await
            .0
            .unwrap();
        let sent = seen.lock().unwrap()[0].1["messages"][1].clone();
        assert_eq!(
            sent,
            json!({
                "role": "user",
                "content": [
                    { "type": "text", "text": "Transcribe this sheet." },
                    { "type": "image_url", "image_url": { "url": img1 } },
                    { "type": "image_url", "image_url": { "url": img2 } },
                ],
            })
        );
        assert!(sent["content"][1]["image_url"].get("detail").is_none());

        // A 400/404/422 naming images, vision or modalities classifies as ImagesUnsupported when
        // images were sent, and does not when no images were sent.
        let server = refusing(
            StatusCode::BAD_REQUEST,
            json!({ "error": { "message": "This model does not support image inputs." } }),
        );
        let with_images = run(&backend(&server, None), &messages, None, &[])
            .await
            .0
            .unwrap_err();
        assert_eq!(
            with_images,
            RoundFailure::new(CoachError::ImagesUnsupported)
        );
        let without_images = run(&backend(&server, None), &user(), None, &[])
            .await
            .0
            .unwrap_err();
        assert_eq!(
            without_images,
            RoundFailure::new(CoachError::ProviderFailure)
        );
    }
}
