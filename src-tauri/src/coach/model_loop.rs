//! The bounded model loop of a Coach turn.
//!
//! Runs at most [`MAX_ROUNDS`] rounds against a [`ModelBackend`], executes at most
//! [`MAX_TOOL_CALLS_PER_ROUND`] tool calls per round while answering surplus calls with an error,
//! resets streamed text between rounds, and observes cancellation between rounds. Before the
//! last round it tells the model to answer from what it has ([`LAST_STEP_LINE`], step 7b). A round
//! without words and without a tool call may be asked once more, see [`run`] (f-20261224-54).

use async_trait::async_trait;
use serde_json::json;
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

use super::{
    backend::{
        Message, ModelBackend, Round, RoundFailure, RoundRequest, TextSink, ToolCall,
        ToolNamespace, ToolSpec,
    },
    error::CoachError,
};

/// Model rounds per question, not counting any caller-managed follow-up round.
pub(crate) const MAX_ROUNDS: usize = 6;
/// Tool calls executed per round; further calls of the round are answered with an error.
pub(crate) const MAX_TOOL_CALLS_PER_ROUND: usize = 4;

/// Sent as a user message after the tool results of the round before the last one, so the last
/// round answers instead of asking for another tool (step 7b, T3). It belongs to the turn's
/// requests only: no transcript, history or look-up record holds it, and the player never sees it.
pub(crate) const LAST_STEP_LINE: &str = "Studio: this is the last step for this question. Do not \
call a tool now. Answer from what you have looked up so far, and where something is missing, say \
what you could not look up.";

/// The result for a call that is not executed because the round already used its calls.
fn over_the_round_bound() -> String {
    json!({
        "error": format!(
            "Not run: at most {MAX_TOOL_CALLS_PER_ROUND} tool calls are executed per step. \
             Ask again in the next step if you still need it."
        )
    })
    .to_string()
}

/// Where the progress of a turn goes while it runs.
pub(crate) trait ProgressSink<T>: Send {
    fn text(&mut self, delta: &str);
    /// The text streamed so far is superseded by what follows.
    fn reset(&mut self);
    fn tool(&mut self, activity: T);
    /// When the turn is ended from outside, for a step that must leave time for what follows it.
    /// `None` when nothing ends it.
    fn ends_at(&self) -> Option<Instant> {
        None
    }
}

/// What every model round of one turn is asked with.
pub(crate) struct ModelRounds<'a> {
    pub backend: &'a dyn ModelBackend,
    pub model: &'a str,
    pub effort: Option<&'a str>,
    pub system: &'a str,
    /// Declared in every round, because the history refers to them.
    pub tools: &'a [ToolSpec],
    pub namespace: ToolNamespace,
    /// Sent with every round of the turn; see [`RoundRequest::cache_key`].
    pub cache_key: Option<&'a str>,
    pub cancellation: &'a CancellationToken,
    /// The most rounds: [`MAX_ROUNDS`] for a question, more for a step of a job.
    pub max_rounds: usize,
    /// Sent before the last round: [`LAST_STEP_LINE`] for a question.
    pub last_line: &'a str,
}

impl ModelRounds<'_> {
    pub(crate) async fn ask(
        &self,
        messages: &[Message],
        on_text: &mut TextSink<'_>,
    ) -> Result<Round, RoundFailure> {
        self.backend
            .round(
                RoundRequest {
                    model: self.model,
                    effort: self.effort,
                    system: self.system,
                    messages,
                    tools: self.tools,
                    namespace: self.namespace,
                    cache_key: self.cache_key,
                },
                on_text,
                self.cancellation,
            )
            .await
    }
}

/// What the tools leave for the player to see when the model adds no words.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum WithoutWords {
    #[default]
    Nothing,
    /// What the turn changed, which the player sees however the turn ends.
    Changes,
    /// Something only a completed answer carries, such as a proposed plan.
    Answer,
}

/// Executes one tool call for the model loop.
///
/// `Ok(content)` is fed back to the model as a tool result; `Err(error)` ends the loop with the
/// text of the round that was running.
#[async_trait]
pub(crate) trait ToolExecutor<T: Send>: Send {
    async fn execute(
        &mut self,
        call: &ToolCall,
        on_activity: &mut (dyn FnMut(T) + Send),
    ) -> Result<String, CoachError>;

    /// Asked when a round said nothing.
    async fn without_words(&mut self) -> WithoutWords {
        WithoutWords::Nothing
    }
}

/// Where the bounded model loop ended.
#[derive(Debug, PartialEq)]
pub(crate) enum LoopOutcome {
    /// The model answered without asking for more tools. The text is blank only when the tools
    /// leave something to see ([`WithoutWords`]). `messages` is the conversation up to
    /// (but not including) this final assistant message, so a caller that runs a follow-up round
    /// can continue from it.
    Answered {
        text: String,
        messages: Vec<Message>,
    },
    /// Ended without a final answer, with the text of the round that was running.
    Failed { error: CoachError, text: String },
}

/// Runs the bounded model loop until the model answers without tool calls, a round or tool fails,
/// the turn is cancelled, or [`ModelRounds::max_rounds`] are spent. The last round's request ends with
/// [`ModelRounds::last_line`]; a model that still asks for a tool then ends the loop as `LimitExceeded`.
///
/// A round that says nothing is no answer: it is asked once more while rounds are left, and a
/// model that says nothing again ends the loop as `EmptyAnswer`, unless the turn changed something.
/// No message is added for a blank round: some runners refuse an empty assistant message or two
/// user messages in a row. Where the tools hold an answer of their own the loop completes at once,
/// because another round that fails would lose it.
pub(crate) async fn run<T: Send>(
    rounds: &ModelRounds<'_>,
    mut messages: Vec<Message>,
    executor: &mut dyn ToolExecutor<T>,
    sink: &mut dyn ProgressSink<T>,
) -> LoopOutcome {
    let mut last_text = String::new();
    let mut asked_again = false;
    for round in 0..rounds.max_rounds {
        if rounds.cancellation.is_cancelled() {
            return LoopOutcome::Failed {
                error: CoachError::Cancelled,
                text: last_text,
            };
        }
        if round > 0 {
            sink.reset();
        }
        // No earlier round answered; the last one is told to answer.
        if round + 1 == rounds.max_rounds {
            messages.push(Message::User(rounds.last_line.to_owned()));
        }
        let answered = match rounds.ask(&messages, &mut |delta| sink.text(delta)).await {
            Ok(round) => round,
            Err(failure) => {
                return LoopOutcome::Failed {
                    error: failure.error,
                    text: failure.text,
                };
            }
        };
        if answered.says_nothing() {
            let left = executor.without_words().await;
            if left != WithoutWords::Answer && !asked_again && round + 1 < rounds.max_rounds {
                log::info!("coach: the model ended a round without words; asking once more");
                asked_again = true;
                continue;
            }
            if left == WithoutWords::Nothing {
                return LoopOutcome::Failed {
                    error: CoachError::EmptyAnswer,
                    text: last_text,
                };
            }
        }
        if answered.tool_calls.is_empty() {
            return LoopOutcome::Answered {
                text: answered.text,
                messages,
            };
        }
        last_text.clone_from(&answered.text);
        let calls = answered.tool_calls.clone();
        messages.push(answered.into_message());
        for (index, call) in calls.iter().enumerate() {
            let content = if index < MAX_TOOL_CALLS_PER_ROUND {
                let outcome = executor
                    .execute(call, &mut |activity| sink.tool(activity))
                    .await;
                match outcome {
                    Ok(content) => {
                        if rounds.cancellation.is_cancelled() {
                            return LoopOutcome::Failed {
                                error: CoachError::Cancelled,
                                text: last_text,
                            };
                        }
                        content
                    }
                    Err(error) => {
                        return LoopOutcome::Failed {
                            error,
                            text: last_text,
                        };
                    }
                }
            } else {
                // Every call needs a result, so the surplus is answered instead of dropped.
                over_the_round_bound()
            };
            messages.push(Message::ToolResult {
                call_id: call.id.clone(),
                content,
            });
        }
    }
    LoopOutcome::Failed {
        error: CoachError::LimitExceeded,
        text: last_text,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::coach::turn::tests::{calls, text, ScriptedBackend};

    #[derive(Default)]
    struct RecordedSink {
        events: Vec<String>,
    }

    impl ProgressSink<String> for RecordedSink {
        fn text(&mut self, delta: &str) {
            self.events.push(format!("text:{delta}"));
        }

        fn reset(&mut self) {
            self.events.push("reset".into());
        }

        fn tool(&mut self, activity: String) {
            self.events.push(format!("tool:{activity}"));
        }
    }

    #[derive(Default)]
    struct EchoExecutor {
        ran: Vec<String>,
        fail_with: Option<CoachError>,
        left: WithoutWords,
    }

    #[async_trait]
    impl ToolExecutor<String> for EchoExecutor {
        async fn execute(
            &mut self,
            call: &ToolCall,
            on_activity: &mut (dyn FnMut(String) + Send),
        ) -> Result<String, CoachError> {
            self.ran.push(call.id.clone());
            on_activity(call.id.clone());
            if let Some(error) = self.fail_with {
                return Err(error);
            }
            Ok(format!("ok:{}", call.id))
        }

        async fn without_words(&mut self) -> WithoutWords {
            self.left
        }
    }

    fn rounds<'a>(
        backend: &'a dyn ModelBackend,
        cancellation: &'a CancellationToken,
    ) -> ModelRounds<'a> {
        ModelRounds {
            max_rounds: MAX_ROUNDS,
            last_line: LAST_STEP_LINE,
            backend,
            model: "test-model",
            effort: None,
            system: "test system",
            tools: &[],
            namespace: crate::coach::backend::NO_TOOLS_NAMESPACE,
            cache_key: None,
            cancellation,
        }
    }

    #[tokio::test]
    async fn rounds_reset_text_and_answer_surplus_calls_without_running_them() {
        let six = vec!["{}"; MAX_TOOL_CALLS_PER_ROUND + 2];
        let backend = ScriptedBackend::new(vec![calls("Checking.", &six), text("Done.")]);
        let cancellation = CancellationToken::new();
        let mut executor = EchoExecutor::default();
        let mut sink = RecordedSink::default();

        let outcome = run(
            &rounds(&backend, &cancellation),
            vec![Message::User("Hi".into())],
            &mut executor,
            &mut sink,
        )
        .await;

        let LoopOutcome::Answered { text, messages } = outcome else {
            panic!("expected answer");
        };
        assert_eq!(text, "Done.");
        assert_eq!(executor.ran.len(), MAX_TOOL_CALLS_PER_ROUND);
        let results: Vec<&str> = messages
            .iter()
            .filter_map(|message| match message {
                Message::ToolResult { content, .. } => Some(content.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(results.len(), six.len());
        assert_eq!(results[0], "ok:call_0");
        assert!(results[MAX_TOOL_CALLS_PER_ROUND].contains("Not run"));
        assert!(results[MAX_TOOL_CALLS_PER_ROUND + 1].contains("Not run"));
        assert_eq!(
            sink.events,
            [
                "text:Checking.",
                "tool:call_0",
                "tool:call_1",
                "tool:call_2",
                "tool:call_3",
                "reset",
                "text:Done.",
            ]
        );
    }

    /// Runs the loop over `script` and returns how it ended and the backend.
    async fn ran(
        script: Vec<crate::coach::turn::tests::Script>,
        executor: &mut EchoExecutor,
    ) -> (LoopOutcome, ScriptedBackend) {
        let backend = ScriptedBackend::new(script);
        let cancellation = CancellationToken::new();
        let outcome = run(
            &rounds(&backend, &cancellation),
            vec![Message::User("Hi".into())],
            executor,
            &mut RecordedSink::default(),
        )
        .await;
        (outcome, backend)
    }

    /// The loop's end without words, with the text written beside the last tool call.
    fn empty_answer(text: &str) -> LoopOutcome {
        LoopOutcome::Failed {
            error: CoachError::EmptyAnswer,
            text: text.into(),
        }
    }

    #[tokio::test]
    async fn a_round_without_words_is_asked_once_more_with_the_same_request() {
        let mut executor = EchoExecutor::default();
        let (outcome, backend) = ran(vec![text(" \n"), text("Castle.")], &mut executor).await;
        assert_eq!(
            outcome,
            LoopOutcome::Answered {
                text: "Castle.".into(),
                messages: vec![Message::User("Hi".into())],
            }
        );
        assert_eq!(
            backend.seen_round(0).messages,
            backend.seen_round(1).messages
        );

        // Once in a turn: a second round without words ends it, also after a tool call between.
        let (outcome, backend) = ran(vec![text(""), text("")], &mut executor).await;
        assert_eq!(outcome, empty_answer(""));
        assert_eq!(backend.rounds(), 2);
        let (outcome, backend) = ran(
            vec![text(""), calls("Let me see.", &["{}"]), text("")],
            &mut executor,
        )
        .await;
        assert_eq!(outcome, empty_answer("Let me see."));
        assert_eq!(backend.rounds(), 3);
    }

    #[tokio::test]
    async fn no_round_is_asked_again_after_the_last_one() {
        let mut script: Vec<_> = (0..MAX_ROUNDS - 1).map(|_| calls("", &["{}"])).collect();
        script.push(text(""));
        let (outcome, backend) = ran(script, &mut EchoExecutor::default()).await;
        assert_eq!(outcome, empty_answer(""));
        assert_eq!(backend.rounds(), MAX_ROUNDS);
    }

    #[tokio::test]
    async fn a_model_without_words_has_answered_when_the_tools_leave_something_to_see() {
        // Changes are asked about once more; an answer of the tools' own completes at once.
        for (left, rounds) in [(WithoutWords::Changes, 3), (WithoutWords::Answer, 2)] {
            let mut executor = EchoExecutor {
                left,
                ..Default::default()
            };
            let script = vec![calls("", &["{}"]), text(""), text("")];
            let (outcome, backend) = ran(script, &mut executor).await;
            assert!(matches!(outcome, LoopOutcome::Answered { text, .. } if text.is_empty()));
            assert_eq!(backend.rounds(), rounds);
        }
    }

    #[tokio::test]
    async fn hits_round_bound_and_keeps_last_round_text() {
        let script = (0..MAX_ROUNDS)
            .map(|round| calls(&format!("round {round}"), &["{}"]))
            .collect();
        let backend = ScriptedBackend::new(script);
        let cancellation = CancellationToken::new();
        let mut executor = EchoExecutor::default();
        let mut sink = RecordedSink::default();

        let outcome = run(
            &rounds(&backend, &cancellation),
            vec![Message::User("Hi".into())],
            &mut executor,
            &mut sink,
        )
        .await;

        // A model that asks for a tool in the last round too still ends as LimitExceeded.
        assert_eq!(
            outcome,
            LoopOutcome::Failed {
                error: CoachError::LimitExceeded,
                text: format!("round {}", MAX_ROUNDS - 1),
            }
        );
        // The last round's request ends with the line, after the tool result of the round
        // before; no earlier round's request holds it.
        let last = backend.seen_round(MAX_ROUNDS - 1).messages;
        assert_eq!(last.last(), Some(&Message::User(LAST_STEP_LINE.to_owned())));
        assert!(matches!(last[last.len() - 2], Message::ToolResult { .. }));
        for round in 0..MAX_ROUNDS - 1 {
            let earlier = backend.seen_round(round).messages;
            assert!(
                !earlier.contains(&Message::User(LAST_STEP_LINE.to_owned())),
                "round {round}"
            );
        }
    }

    #[tokio::test]
    async fn a_model_that_answers_in_the_last_round_after_the_line_ends_as_answered() {
        let mut script: Vec<_> = (0..MAX_ROUNDS - 1)
            .map(|round| calls(&format!("round {round}"), &["{}"]))
            .collect();
        script.push(text("From what I found: castle."));
        let backend = ScriptedBackend::new(script);
        let cancellation = CancellationToken::new();
        let mut executor = EchoExecutor::default();
        let mut sink = RecordedSink::default();

        let outcome = run(
            &rounds(&backend, &cancellation),
            vec![Message::User("Hi".into())],
            &mut executor,
            &mut sink,
        )
        .await;

        let LoopOutcome::Answered {
            text: answer,
            messages,
        } = outcome
        else {
            panic!("the last round answered: {outcome:?}");
        };
        assert_eq!(answer, "From what I found: castle.");
        assert_eq!(backend.rounds(), MAX_ROUNDS);
        assert_eq!(
            messages.last(),
            Some(&Message::User(LAST_STEP_LINE.to_owned()))
        );
        // A model that answers earlier never sees the line.
        let early = ScriptedBackend::new(vec![calls("one", &["{}"]), text("Done.")]);
        let outcome = run(
            &rounds(&early, &cancellation),
            vec![Message::User("Hi".into())],
            &mut executor,
            &mut sink,
        )
        .await;
        let LoopOutcome::Answered { messages, .. } = outcome else {
            panic!("answered");
        };
        assert!(!messages.contains(&Message::User(LAST_STEP_LINE.to_owned())));
    }

    #[tokio::test]
    async fn cancellation_and_tool_error_keep_text_so_far() {
        let cancellation = CancellationToken::new();
        let mut backend = ScriptedBackend::new(vec![calls("Working.", &["{}"])]);
        backend.cancel_on_round = Some((0, cancellation.clone()));
        let mut executor = EchoExecutor::default();
        let mut sink = RecordedSink::default();

        let outcome = run(
            &rounds(&backend, &cancellation),
            vec![Message::User("Hi".into())],
            &mut executor,
            &mut sink,
        )
        .await;
        assert_eq!(
            outcome,
            LoopOutcome::Failed {
                error: CoachError::Cancelled,
                text: "Working.".into(),
            }
        );
        assert_eq!(sink.events, ["text:Working.", "tool:call_0"]);

        let backend = ScriptedBackend::new(vec![calls("Before error.", &["{}"])]);
        let mut executor = EchoExecutor {
            fail_with: Some(CoachError::EngineFailed),
            ..Default::default()
        };
        let mut sink = RecordedSink::default();
        let outcome = run(
            &rounds(&backend, &CancellationToken::new()),
            vec![Message::User("Hi".into())],
            &mut executor,
            &mut sink,
        )
        .await;
        assert_eq!(
            outcome,
            LoopOutcome::Failed {
                error: CoachError::EngineFailed,
                text: "Before error.".into(),
            }
        );
    }

    #[tokio::test]
    async fn forwards_model_effort_system_and_tools_to_the_backend() {
        let backend = ScriptedBackend::new(vec![text("Ok.")]);
        let cancellation = CancellationToken::new();
        let tools = [ToolSpec {
            name: "read_topic",
            description: "Reads a help topic.",
            parameters: json!({ "type": "object" }),
        }];
        let model_rounds = ModelRounds {
            max_rounds: MAX_ROUNDS,
            last_line: LAST_STEP_LINE,
            backend: &backend,
            model: "assistant-model",
            effort: Some("high"),
            system: "assistant system prompt",
            tools: &tools,
            namespace: crate::coach::turn::tests::TEST_TOOL_NAMESPACE,
            cache_key: None,
            cancellation: &cancellation,
        };
        let mut executor = EchoExecutor::default();
        let mut sink = RecordedSink::default();

        let outcome = run(
            &model_rounds,
            vec![Message::User("Where is board size?".into())],
            &mut executor,
            &mut sink,
        )
        .await;
        assert!(matches!(outcome, LoopOutcome::Answered { text, .. } if text == "Ok."));
        let seen = backend.seen_round(0);
        assert_eq!(seen.model, "assistant-model");
        assert_eq!(seen.effort.as_deref(), Some("high"));
        assert_eq!(seen.system, "assistant system prompt");
        assert_eq!(seen.tools, ["read_topic"]);
    }

    #[tokio::test]
    async fn cancellation_during_last_round_tool_ends_as_cancelled_not_limit_exceeded() {
        struct CancellingExecutor {
            cancel_on_call: usize,
            calls_seen: usize,
            cancellation: CancellationToken,
        }

        #[async_trait]
        impl ToolExecutor<String> for CancellingExecutor {
            async fn execute(
                &mut self,
                call: &ToolCall,
                on_activity: &mut (dyn FnMut(String) + Send),
            ) -> Result<String, CoachError> {
                self.calls_seen += 1;
                on_activity(call.id.clone());
                if self.calls_seen == self.cancel_on_call {
                    self.cancellation.cancel();
                }
                Ok(format!("ok:{}", call.id))
            }
        }

        let mut script: Vec<_> = (0..MAX_ROUNDS - 1)
            .map(|round| calls(&format!("round {round}"), &["{}"]))
            .collect();
        script.push(calls(&format!("round {}", MAX_ROUNDS - 1), &["{}", "{}"]));
        let backend = ScriptedBackend::new(script);
        let cancellation = CancellationToken::new();
        let mut executor = CancellingExecutor {
            cancel_on_call: MAX_ROUNDS,
            calls_seen: 0,
            cancellation: cancellation.clone(),
        };
        let mut sink = RecordedSink::default();

        let outcome = run(
            &rounds(&backend, &cancellation),
            vec![Message::User("Hi".into())],
            &mut executor,
            &mut sink,
        )
        .await;
        assert_eq!(
            outcome,
            LoopOutcome::Failed {
                error: CoachError::Cancelled,
                text: format!("round {}", MAX_ROUNDS - 1),
            }
        );
        // The second tool call of the last round must not run once the first cancelled the turn.
        assert_eq!(executor.calls_seen, MAX_ROUNDS);
    }

    #[tokio::test]
    async fn pre_cancelled_token_stops_before_the_first_round_with_no_events() {
        let backend = ScriptedBackend::new(Vec::new());
        let cancellation = CancellationToken::new();
        cancellation.cancel();
        let mut executor = EchoExecutor::default();
        let mut sink = RecordedSink::default();

        let outcome = run(
            &rounds(&backend, &cancellation),
            vec![Message::User("Hi".into())],
            &mut executor,
            &mut sink,
        )
        .await;
        assert_eq!(
            outcome,
            LoopOutcome::Failed {
                error: CoachError::Cancelled,
                text: String::new(),
            }
        );
        assert!(sink.events.is_empty());
        assert!(executor.ran.is_empty());
    }
}
