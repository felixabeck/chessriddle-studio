//! One model call outside a conversation, shared by the scoresheet read, the reading of a position
//! from a picture and the later readings of notes (plan 5a, I3).
//!
//! [`run_model_call`] owns, in this order: the Coach check; the read ticket (missing or blank is
//! `InvalidInput`); the window's place in the caller's slot pool (`Busy` when taken); the read
//! reservation under the caller's command name; the backend of the connection; and the run under
//! `run_native_operation` and the deadline (`LimitExceeded`, or `Cancelled` when the call was
//! cancelled). The slot is a guard, so it is free again on every way the call ends. A pool is any
//! [`CallSlots`]: a [`TurnSlots`] of one call per window, or the notes import's own pool of several
//! part calls or one comparison per window (step 11a, R5). A caller that
//! has work of its own between the claim and the call (the notes import's comparison reads the
//! notebook first, step 8) uses the two parts, [`claim_model_call`] and [`ClaimedModelCall::run`].
//!
//! The first message is plain text without pictures and text with pictures otherwise, so a
//! text-only call never sends a list of content parts. Every round runs without tools; a round
//! that fails ends the call with that round's code, never retried as a malformed reply.
//!
//! [`ask_until_parsed`] is the one bounded loop "ask until the reply parses" for callers whose
//! reply is a single JSON object.
//!
//! Every call that reached the provider writes one log line of numbers after it ends: its command
//! name, how it ended, the rounds and the token counts the provider reported (plan 13, T6,
//! [`run_counted_call`]). A call refused before that writes none.

use std::{sync::Arc, time::Duration};

use futures_util::future::BoxFuture;
use tokio_util::sync::CancellationToken;

use super::{
    backend::{Message, ModelBackend, NO_TOOLS_NAMESPACE},
    coach,
    driver::TURN_DEADLINE,
    error::CoachError,
    model_loop::ModelRounds,
    turn_usage::{self, MeteredBackend, TurnCounts, TurnEnding, TurnUsage},
    Coach, TurnSlot, TurnSlots,
};
use crate::credentials::CoachConnectionHandle;

/// A pool of places for model calls, one place taken per call of a window. The guard frees the
/// place when it is dropped, on every way the call ends.
pub(crate) trait CallSlots: Send + Sync + 'static {
    type Slot: Send + 'static;
    /// The window's place, or `Busy` when the pool admits no further call of it.
    fn take_for(self: &Arc<Self>, window: &str) -> Result<Self::Slot, CoachError>;
    /// Calls holding a place over all windows.
    #[cfg(test)]
    fn running(&self) -> usize;
}

/// One call per window, `MAX` overall.
impl<const MAX: usize> CallSlots for TurnSlots<String, MAX> {
    type Slot = TurnSlot<String, MAX>;

    fn take_for(self: &Arc<Self>, window: &str) -> Result<Self::Slot, CoachError> {
        self.take_key(window.to_owned())
    }

    #[cfg(test)]
    fn running(&self) -> usize {
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .len()
    }
}

/// Which connection and model a call goes to.
pub(crate) struct CallTarget {
    pub connection: CoachConnectionHandle,
    pub model: String,
    /// `None` sends no effort level: the provider's default applies.
    pub effort: Option<String>,
}

/// What the model is told first: the system text, the first user text and its pictures (validated
/// JPEG data URLs; none for a text-only call).
pub(crate) struct CallPrompt {
    pub system: &'static str,
    pub user_text: String,
    pub images: Vec<String>,
}

/// The first message of a call: plain text without pictures, text with pictures otherwise.
pub(crate) fn first_message(text: String, images: Vec<String>) -> Message {
    if images.is_empty() {
        Message::User(text)
    } else {
        Message::UserWithImages { text, images }
    }
}

/// Runs `body` with the first message under `deadline` with every round counted, independent of
/// Tauri state so tests drive it with a scripted backend. `body` drives the rounds: it receives the
/// round settings and the conversation so far (the first message) and answers the call's result.
/// The deadline answers `LimitExceeded`, or `Cancelled` when the call was cancelled meanwhile.
/// Besides the result it answers how the call ended and what it cost; the counts are owned outside
/// the deadline, so a call dropped at its deadline is counted up to the round that was running.
pub(crate) async fn run_counted_call<T, B>(
    backend: &dyn ModelBackend,
    model: &str,
    effort: Option<&str>,
    prompt: CallPrompt,
    cancellation: &CancellationToken,
    deadline: Duration,
    body: B,
) -> (Result<T, CoachError>, TurnEnding, TurnCounts)
where
    B: for<'a> FnOnce(ModelRounds<'a>, Vec<Message>) -> BoxFuture<'a, Result<T, CoachError>>,
{
    let usage = TurnUsage::default();
    let metered = MeteredBackend {
        inner: backend,
        usage: &usage,
    };
    let rounds = ModelRounds {
        max_rounds: super::model_loop::MAX_ROUNDS,
        last_line: super::model_loop::LAST_STEP_LINE,
        backend: &metered,
        model,
        effort,
        system: prompt.system,
        tools: &[],
        namespace: NO_TOOLS_NAMESPACE,
        cache_key: None,
        cancellation,
    };
    let messages = vec![first_message(prompt.user_text, prompt.images)];
    let (result, deadline_passed) =
        match tokio::time::timeout(deadline, body(rounds, messages)).await {
            Ok(result) => (result, false),
            Err(_) if cancellation.is_cancelled() => (Err(CoachError::Cancelled), true),
            Err(_) => (Err(CoachError::LimitExceeded), true),
        };
    let ending = TurnEnding::of(result.as_ref().err().copied(), deadline_passed);
    (result, ending, usage.counts())
}

/// [`run_counted_call`]'s result alone, for the callers' tests.
#[cfg(test)]
pub(crate) async fn run_call_under_deadline<T, B>(
    backend: &dyn ModelBackend,
    model: &str,
    effort: Option<&str>,
    prompt: CallPrompt,
    cancellation: &CancellationToken,
    deadline: Duration,
    body: B,
) -> Result<T, CoachError>
where
    B: for<'a> FnOnce(ModelRounds<'a>, Vec<Message>) -> BoxFuture<'a, Result<T, CoachError>>,
{
    run_counted_call(backend, model, effort, prompt, cancellation, deadline, body)
        .await
        .0
}

/// One round with `messages`: its text, or the code of the failure that ends the call.
pub(crate) async fn ask_round(
    rounds: &ModelRounds<'_>,
    messages: &[Message],
) -> Result<String, CoachError> {
    if rounds.cancellation.is_cancelled() {
        return Err(CoachError::Cancelled);
    }
    let round = rounds
        .ask(messages, &mut |_| {})
        .await
        .map_err(|failure| failure.error)?;
    Ok(round.text)
}

/// Runs one model call outside a conversation for the calling window (see the module comment).
/// `slots` names the caller's pool in the Coach; `command` is the read reservation's label. It is
/// [`claim_model_call`] followed by [`ClaimedModelCall::run`]: one claim, then the call.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn run_model_call<P: CallSlots, T, B>(
    state: &crate::StudioState,
    window: &str,
    ticket: Option<String>,
    command: &'static str,
    slots: fn(&Coach) -> &Arc<P>,
    target: CallTarget,
    prompt: CallPrompt,
    body: B,
) -> Result<T, CoachError>
where
    T: Send + 'static,
    B: for<'a> FnOnce(ModelRounds<'a>, Vec<Message>) -> BoxFuture<'a, Result<T, CoachError>>
        + Send
        + 'static,
{
    let claimed = claim_model_call(state, window, ticket, command, slots)?;
    claimed.run(state, target, prompt, body).await
}

/// A model call whose window place and read reservation are held: the claimed ticket's lease and
/// the caller's slot. Dropping it frees both, so every way a caller ends (an answer without the
/// model, an error, a cancelled read) releases the reservation it claimed.
pub(crate) struct ClaimedModelCall<P: CallSlots> {
    slot: P::Slot,
    operation: crate::infra::operations::OperationLease,
    command: &'static str,
}

/// The first part of [`run_model_call`]: the Coach check, the read ticket (missing or blank is
/// `InvalidInput`), the window's place in `slots` (`Busy` when taken) and the claim of the read
/// reservation under `command` (a cancelled reservation answers `Cancelled`; an unknown, foreign or
/// already ended ticket answers `InvalidInput`). A command claims at most once.
pub(crate) fn claim_model_call<P: CallSlots>(
    state: &crate::StudioState,
    window: &str,
    ticket: Option<String>,
    command: &'static str,
    slots: fn(&Coach) -> &Arc<P>,
) -> Result<ClaimedModelCall<P>, CoachError> {
    let coach = coach(state)?;
    let ticket = ticket
        .filter(|value| !value.trim().is_empty())
        .ok_or(CoachError::InvalidInput)?;
    let slot = slots(coach).take_for(window)?;
    let operation = state
        .operations
        .claim_read(&ticket, window, command)
        .map_err(|error| match error {
            crate::error::Error::Cancellation => CoachError::Cancelled,
            _ => CoachError::InvalidInput,
        })?;
    Ok(ClaimedModelCall {
        slot,
        operation,
        command,
    })
}

impl<P: CallSlots> ClaimedModelCall<P> {
    /// Whether the claimed reservation was cancelled meanwhile.
    pub(crate) fn is_cancelled(&self) -> bool {
        self.operation.token().is_cancelled()
    }

    /// The second part of [`run_model_call`]: the backend of the connection, then the call under
    /// `run_native_operation` and the deadline (`LimitExceeded`, or `Cancelled` when the call was
    /// cancelled), and its log line of numbers. The slot and the lease are released when the call
    /// has ended.
    pub(crate) async fn run<T, B>(
        self,
        state: &crate::StudioState,
        target: CallTarget,
        prompt: CallPrompt,
        body: B,
    ) -> Result<T, CoachError>
    where
        T: Send + 'static,
        B: for<'a> FnOnce(ModelRounds<'a>, Vec<Message>) -> BoxFuture<'a, Result<T, CoachError>>
            + Send
            + 'static,
    {
        let ClaimedModelCall {
            slot,
            operation,
            command,
        } = self;
        let coach = coach(state)?;
        let backend = coach.backend(target.connection).await?;
        let cancellation = operation.token();
        let CallTarget { model, effort, .. } = target;

        let workflow = async move {
            let _slot = slot;
            let (result, ending, counts) = run_counted_call(
                backend.as_ref(),
                &model,
                effort.as_deref(),
                prompt,
                &cancellation,
                TURN_DEADLINE,
                body,
            )
            .await;
            if let Some(line) = turn_usage::format_call_line(command, ending, counts) {
                log::info!("{line}");
            }
            Ok(result)
        };
        crate::infra::operations::run_native_operation(operation, command, workflow)
            .await
            .map_err(|error| match error {
                crate::error::Error::Cancellation => CoachError::Cancelled,
                _ => CoachError::ProviderFailure,
            })?
    }
}

/// Extracts the first balanced JSON object `{ ... }` from `text`, tolerating surrounding prose or
/// markdown code fences.
pub(crate) fn extract_first_json_object(text: &str) -> Option<&str> {
    let start = text.find('{')?;
    let mut depth = 0usize;
    let mut in_string = false;
    let mut escaped = false;
    for (offset, ch) in text[start..].char_indices() {
        if in_string {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
            continue;
        }
        match ch {
            '"' => in_string = true,
            '{' => depth += 1,
            '}' => {
                depth = depth.checked_sub(1)?;
                if depth == 0 {
                    return Some(&text[start..=start + offset]);
                }
            }
            _ => {}
        }
    }
    None
}

/// What a caller's parser says about one reply.
pub(crate) enum Attempt<T> {
    /// The reply is usable; the loop ends with it.
    Accept(T),
    /// The reply is refused; the text is sent as the next user message (the retry text).
    Refuse(String),
}

/// Where the bounded loop ended.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum ParseOutcome<T> {
    Accepted(T),
    /// Every round's reply was refused; the caller maps this to its own code.
    Exhausted,
}

/// Asks at most `max_rounds` times. Each reply's first JSON object (`None` when the reply has
/// none) goes to `parse`; a refused reply is answered with the parser's retry text, except after
/// the last round. A failing round ends the loop with its code.
pub(crate) async fn ask_until_parsed<T>(
    rounds: &ModelRounds<'_>,
    mut messages: Vec<Message>,
    max_rounds: usize,
    mut parse: impl FnMut(Option<&str>) -> Attempt<T> + Send,
) -> Result<ParseOutcome<T>, CoachError> {
    for round in 1..=max_rounds {
        let reply = ask_round(rounds, &messages).await?;
        let attempt = parse(extract_first_json_object(&reply));
        match attempt {
            Attempt::Accept(value) => return Ok(ParseOutcome::Accepted(value)),
            Attempt::Refuse(retry) => {
                if round == max_rounds {
                    break;
                }
                messages.push(Message::Assistant {
                    text: reply,
                    tool_calls: Vec::new(),
                    extra: serde_json::Map::new(),
                });
                messages.push(Message::User(retry));
            }
        }
    }
    Ok(ParseOutcome::Exhausted)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::coach::{
        backend::{Round, RoundFailure, RoundRequest, TextSink},
        turn::tests::{text, ScriptedBackend},
    };
    use async_trait::async_trait;

    const SYSTEM: &str = "system text";

    fn prompt(images: Vec<String>) -> CallPrompt {
        CallPrompt {
            system: SYSTEM,
            user_text: "read this".into(),
            images,
        }
    }

    /// A body that asks one round and answers its text.
    fn one_round(
        rounds: ModelRounds<'_>,
        messages: Vec<Message>,
    ) -> BoxFuture<'_, Result<String, CoachError>> {
        Box::pin(async move { ask_round(&rounds, &messages).await })
    }

    #[tokio::test]
    async fn a_call_without_pictures_sends_plain_text_and_one_with_pictures_sends_them() {
        let backend = ScriptedBackend::new(vec![text("a"), text("b")]);
        let cancellation = CancellationToken::new();
        let answer = run_call_under_deadline(
            &backend,
            "m",
            Some("low"),
            prompt(vec![]),
            &cancellation,
            Duration::from_secs(10),
            one_round,
        )
        .await;
        assert_eq!(answer, Ok("a".to_owned()));
        let seen = backend.seen_round(0);
        assert_eq!(seen.messages, vec![Message::User("read this".into())]);
        assert_eq!(seen.system, SYSTEM);
        assert_eq!(seen.effort.as_deref(), Some("low"));
        assert!(seen.tools.is_empty());

        let answer = run_call_under_deadline(
            &backend,
            "m",
            None,
            prompt(vec!["data:image/jpeg;base64,AAAA".into()]),
            &cancellation,
            Duration::from_secs(10),
            one_round,
        )
        .await;
        assert_eq!(answer, Ok("b".to_owned()));
        assert_eq!(
            backend.seen_round(1).messages,
            vec![Message::UserWithImages {
                text: "read this".into(),
                images: vec!["data:image/jpeg;base64,AAAA".into()],
            }]
        );
    }

    #[tokio::test]
    async fn a_failing_round_ends_the_call_with_its_code_and_the_deadline_is_typed() {
        let backend = ScriptedBackend::new(vec![Err(RoundFailure::new(CoachError::RateLimited))]);
        let cancellation = CancellationToken::new();
        assert_eq!(
            run_call_under_deadline(
                &backend,
                "m",
                None,
                prompt(vec![]),
                &cancellation,
                Duration::from_secs(10),
                one_round,
            )
            .await,
            Err(CoachError::RateLimited)
        );

        struct HangingBackend;
        #[async_trait]
        impl ModelBackend for HangingBackend {
            async fn round(
                &self,
                _request: RoundRequest<'_>,
                _on_text: &mut TextSink<'_>,
                cancellation: &CancellationToken,
            ) -> Result<Round, RoundFailure> {
                cancellation.cancelled().await;
                Err(RoundFailure::new(CoachError::Cancelled))
            }
        }
        assert_eq!(
            run_call_under_deadline(
                &HangingBackend,
                "m",
                None,
                prompt(vec![]),
                &cancellation,
                Duration::from_millis(20),
                one_round,
            )
            .await,
            Err(CoachError::LimitExceeded)
        );

        let cancelled = CancellationToken::new();
        cancelled.cancel();
        assert_eq!(
            run_call_under_deadline(
                &backend,
                "m",
                None,
                prompt(vec![]),
                &cancelled,
                Duration::from_secs(10),
                one_round,
            )
            .await,
            Err(CoachError::Cancelled)
        );
    }

    #[tokio::test]
    async fn the_deadline_answers_cancelled_when_the_call_was_cancelled_meanwhile() {
        // A body that never finishes, so only the deadline ends the call.
        fn stuck(
            _rounds: ModelRounds<'_>,
            _messages: Vec<Message>,
        ) -> BoxFuture<'_, Result<String, CoachError>> {
            Box::pin(std::future::pending())
        }
        let backend = ScriptedBackend::new(vec![]);
        let live = CancellationToken::new();
        let cancelled = CancellationToken::new();
        cancelled.cancel();
        for (token, expected) in [
            (&live, CoachError::LimitExceeded),
            (&cancelled, CoachError::Cancelled),
        ] {
            assert_eq!(
                run_call_under_deadline(
                    &backend,
                    "m",
                    None,
                    prompt(vec![]),
                    token,
                    Duration::from_millis(20),
                    stuck,
                )
                .await,
                Err(expected)
            );
        }
        assert_eq!(backend.rounds(), 0);
    }

    fn accept_number(json: Option<&str>) -> Attempt<i64> {
        let parsed = json
            .and_then(|text| serde_json::from_str::<serde_json::Value>(text).ok())
            .and_then(|value| value.get("n").and_then(serde_json::Value::as_i64));
        match parsed {
            Some(n) => Attempt::Accept(n),
            None => Attempt::Refuse("give n".into()),
        }
    }

    async fn bounded(
        backend: &ScriptedBackend,
        max_rounds: usize,
    ) -> Result<ParseOutcome<i64>, CoachError> {
        let cancellation = CancellationToken::new();
        run_call_under_deadline(
            backend,
            "m",
            None,
            prompt(vec![]),
            &cancellation,
            Duration::from_secs(10),
            move |rounds, messages| {
                Box::pin(async move {
                    ask_until_parsed(&rounds, messages, max_rounds, accept_number).await
                })
            },
        )
        .await
    }

    #[tokio::test]
    async fn the_bounded_loop_hands_over_the_first_json_object_and_retries_with_the_parsers_text() {
        let backend = ScriptedBackend::new(vec![
            text("no json here"),
            text("Sure: ```json\n{\"n\": 7} {\"n\": 8}\n```"),
        ]);
        assert_eq!(bounded(&backend, 3).await, Ok(ParseOutcome::Accepted(7)));
        assert_eq!(backend.rounds(), 2);
        let second = backend.seen_round(1).messages;
        assert_eq!(second.len(), 3);
        assert_eq!(second[2], Message::User("give n".into()));
        assert!(matches!(&second[1], Message::Assistant { text, .. } if text == "no json here"));
    }

    #[tokio::test]
    async fn the_bounded_loop_stops_at_its_limit_and_answers_exhausted() {
        let backend = ScriptedBackend::new(vec![
            text("{}"),
            text("{\"n\": \"x\"}"),
            text("{}"),
            text("{\"n\": 1}"),
        ]);
        assert_eq!(bounded(&backend, 3).await, Ok(ParseOutcome::Exhausted));
        assert_eq!(backend.rounds(), 3);
    }

    #[tokio::test]
    async fn a_failing_round_inside_the_bounded_loop_is_not_retried() {
        let backend = ScriptedBackend::new(vec![
            text("{}"),
            Err(RoundFailure::new(CoachError::ProviderTimeout)),
            text("{\"n\": 1}"),
        ]);
        assert_eq!(bounded(&backend, 3).await, Err(CoachError::ProviderTimeout));
        assert_eq!(backend.rounds(), 2);
    }

    /// A round that answers `text` and reports its token counts.
    fn counted(
        text: &str,
        input: u64,
        cached: u64,
        output: u64,
    ) -> crate::coach::turn::tests::Script {
        Ok(Round {
            text: text.into(),
            usage: Some(crate::coach::backend::Usage {
                input: Some(input),
                cached_input: Some(cached),
                output: Some(output),
            }),
            ..Round::default()
        })
    }

    async fn counted_call(
        backend: &dyn ModelBackend,
        cancellation: &CancellationToken,
        deadline: Duration,
    ) -> (
        Result<ParseOutcome<i64>, CoachError>,
        TurnEnding,
        TurnCounts,
    ) {
        run_counted_call(
            backend,
            "m",
            None,
            prompt(vec![]),
            cancellation,
            deadline,
            |rounds, messages| {
                Box::pin(async move { ask_until_parsed(&rounds, messages, 3, accept_number).await })
            },
        )
        .await
    }

    #[tokio::test]
    async fn a_counted_call_sums_its_rounds_and_tokens_and_names_its_ending() {
        let backend = ScriptedBackend::new(vec![
            counted("{}", 1200, 1000, 30),
            counted("{\"n\": 4}", 1300, 1100, 26),
        ]);
        let (result, ending, counts) =
            counted_call(&backend, &CancellationToken::new(), Duration::from_secs(10)).await;
        assert_eq!(result, Ok(ParseOutcome::Accepted(4)));
        assert_eq!(ending, TurnEnding::Answered);
        assert_eq!(counts.rounds, 2);
        assert_eq!(counts.input_tokens, Some(2500));
        assert_eq!(counts.cached_input_tokens, Some(2100));
        assert_eq!(counts.output_tokens, Some(56));
        assert_eq!(
            turn_usage::format_call_line("coach_read_position", ending, counts).as_deref(),
            Some(
                "coach: model_call kind=coach_read_position outcome=answered rounds=2 \
                 input_tokens=2500 cached_input_tokens=2100 output_tokens=56"
            )
        );

        // A round without counts leaves the sums unknown.
        let backend = ScriptedBackend::new(vec![text("{\"n\": 1}")]);
        let (_, ending, counts) =
            counted_call(&backend, &CancellationToken::new(), Duration::from_secs(10)).await;
        assert_eq!(
            turn_usage::format_call_line("scoresheet_read", ending, counts).as_deref(),
            Some(
                "coach: model_call kind=scoresheet_read outcome=answered rounds=1 \
                 input_tokens=unknown cached_input_tokens=unknown output_tokens=unknown"
            )
        );
    }

    #[tokio::test]
    async fn a_call_that_fails_is_cancelled_or_passes_its_deadline_keeps_the_counted_rounds() {
        // Fails in its second round.
        let backend = ScriptedBackend::new(vec![
            counted("{}", 500, 0, 9),
            Err(RoundFailure::new(CoachError::RateLimited)),
        ]);
        let (result, ending, counts) =
            counted_call(&backend, &CancellationToken::new(), Duration::from_secs(10)).await;
        assert_eq!(result, Err(CoachError::RateLimited));
        assert_eq!(ending, TurnEnding::Failed(CoachError::RateLimited));
        assert_eq!((counts.rounds, counts.input_tokens), (2, Some(500)));

        // Cancelled after the first round: the second is never asked.
        let cancellation = CancellationToken::new();
        let mut backend = ScriptedBackend::new(vec![counted("{}", 600, 100, 8)]);
        backend.cancel_on_round = Some((0, cancellation.clone()));
        let (result, ending, counts) =
            counted_call(&backend, &cancellation, Duration::from_secs(10)).await;
        assert_eq!(result, Err(CoachError::Cancelled));
        assert_eq!(ending, TurnEnding::Cancelled);
        assert_eq!((counts.rounds, counts.output_tokens), (1, Some(8)));

        // The deadline passes in the second round, which never answers.
        struct SecondRoundHangs(ScriptedBackend);
        #[async_trait]
        impl ModelBackend for SecondRoundHangs {
            async fn round(
                &self,
                request: RoundRequest<'_>,
                on_text: &mut TextSink<'_>,
                cancellation: &CancellationToken,
            ) -> Result<Round, RoundFailure> {
                if self.0.rounds() == 1 {
                    // Only now does the deadline pass: the paused clock jumps to it.
                    tokio::time::pause();
                    return std::future::pending().await;
                }
                self.0.round(request, on_text, cancellation).await
            }
        }
        let backend = SecondRoundHangs(ScriptedBackend::new(vec![counted("{}", 700, 0, 5)]));
        let (result, ending, counts) =
            counted_call(&backend, &CancellationToken::new(), Duration::from_secs(10)).await;
        tokio::time::resume();
        assert_eq!(result, Err(CoachError::LimitExceeded));
        assert_eq!(ending, TurnEnding::PastDeadline);
        assert_eq!((counts.rounds, counts.input_tokens), (2, Some(700)));
        assert_eq!(
            turn_usage::format_call_line("coach_import_part", ending, counts).as_deref(),
            Some(
                "coach: model_call kind=coach_import_part outcome=past_deadline rounds=2 \
                 input_tokens=700 cached_input_tokens=0 output_tokens=5"
            )
        );
    }

    #[tokio::test]
    async fn a_call_that_never_asked_the_model_writes_no_line() {
        let backend = ScriptedBackend::new(vec![]);
        let (result, ending, counts) = run_counted_call(
            &backend,
            "m",
            None,
            prompt(vec![]),
            &CancellationToken::new(),
            Duration::from_secs(10),
            |_rounds, _messages| Box::pin(async { Ok::<u8, CoachError>(1) }),
        )
        .await;
        assert_eq!(result, Ok(1));
        assert_eq!(counts, TurnCounts::default());
        assert_eq!(
            turn_usage::format_call_line("coach_import_compare", ending, counts),
            None
        );
    }

    /// The line is a closed grammar: fixed keys in a fixed order, a kind from the callers' fixed
    /// command names, an ending, and numbers or `unknown`. No text, name or diagnostic fits it.
    #[test]
    fn the_call_line_has_a_closed_grammar() {
        const KINDS: [&str; 5] = [
            "coach_import_part",
            "coach_import_compare",
            "coach_read_game_note",
            "coach_read_position",
            "scoresheet_read",
        ];
        const ENDINGS: [&str; 4] = [
            "answered",
            "failed:ProviderFailure",
            "cancelled",
            "past_deadline",
        ];
        const KEYS: [&str; 6] = [
            "kind",
            "outcome",
            "rounds",
            "input_tokens",
            "cached_input_tokens",
            "output_tokens",
        ];
        let some = TurnCounts {
            rounds: 3,
            tool_calls: 0,
            input_tokens: Some(12),
            cached_input_tokens: None,
            output_tokens: Some(0),
            first_request_bytes: Some(99),
            first_request_pictures: 0,
        };
        for kind in KINDS {
            for ending in [
                TurnEnding::Answered,
                TurnEnding::Failed(CoachError::ProviderFailure),
                TurnEnding::Cancelled,
                TurnEnding::PastDeadline,
            ] {
                let line = turn_usage::format_call_line(kind, ending, some).unwrap();
                let words: Vec<&str> = line.split(' ').collect();
                assert_eq!(words[..2], ["coach:", "model_call"], "{line}");
                assert_eq!(words.len(), 2 + KEYS.len(), "{line}");
                for (word, key) in words[2..].iter().zip(KEYS) {
                    let (name, value) = word.split_once('=').expect("name=value");
                    assert_eq!(name, key, "{line}");
                    let fits = match key {
                        "kind" => KINDS.contains(&value),
                        "outcome" => ENDINGS.contains(&value),
                        _ => {
                            value == "unknown"
                                || (!value.is_empty() && value.chars().all(|c| c.is_ascii_digit()))
                        }
                    };
                    assert!(fits, "{line}");
                }
            }
        }
    }

    #[test]
    fn the_first_json_object_is_found_inside_prose_and_strings() {
        assert_eq!(
            extract_first_json_object("x {\"a\": \"}\"} y {\"b\": 1}"),
            Some("{\"a\": \"}\"}")
        );
        assert_eq!(extract_first_json_object("no object"), None);
        assert_eq!(extract_first_json_object("{\"open\": 1"), None);
    }
}
