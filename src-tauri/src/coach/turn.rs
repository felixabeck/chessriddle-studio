//! The end of a Coach turn: the checked answer with its repair round.

use std::time::Duration;

use tokio::time::Instant;

use super::{
    answer::{Answer, AnswerBoard},
    answer_games::AnswerGames,
    backend::Message,
    driver::TurnOutcome,
    error::CoachError,
    model_loop::{ModelRounds, ProgressSink},
    prompt,
};

pub(crate) type TurnEnd = TurnOutcome<Answer>;

/// The longest the repair round may take: the player reads the first answer meanwhile.
const REPAIR_TIME: Duration = Duration::from_secs(180);
/// What the repair round leaves of the turn's time, for reading and linking the answer's games.
const REPAIR_RESERVE: Duration = Duration::from_secs(30);

/// How long a repair round of a turn that ends at `ends_at` may take; zero when it has no time.
fn repair_time(ends_at: Option<Instant>) -> Duration {
    ends_at.map_or(REPAIR_TIME, |end| {
        end.saturating_duration_since(Instant::now())
            .saturating_sub(REPAIR_RESERVE)
            .min(REPAIR_TIME)
    })
}

/// Checks the final text against the board (absent without a board part) and the games its marks
/// name, which are read into `games` first. Lines that are not legal get one repair round; whatever
/// is still not legal afterwards stays in the answer as plain text. Game and move marks stay as
/// written in the first check and the repair round's check alike.
///
/// The player keeps reading the first answer meanwhile: the repair is not streamed, `repairing` is
/// shown as the activity, and the completed answer replaces the first one once (f-20261215-16).
/// The first answer is complete, so only a repair that is an answer with no more illegal lines
/// takes its place: one that fails, declines, says nothing or runs out of its own time does not
/// (f-20261224-54).
pub(crate) async fn finish<A>(
    rounds: &ModelRounds<'_>,
    board: Option<AnswerBoard<'_>>,
    games: &mut AnswerGames<'_>,
    mut messages: Vec<Message>,
    text: String,
    sink: &mut (dyn ProgressSink<A> + '_),
    repairing: A,
) -> TurnEnd {
    if let Err(error) = games.load(&text).await {
        return TurnEnd::Failed { error, text };
    }
    let answer = Answer::parse(&text, board, games);
    if answer.failed.is_empty() {
        return TurnEnd::Completed(answer);
    }
    let time = repair_time(sink.ends_at());
    if time.is_zero() {
        log::info!("coach: the turn has no time left for a repair round");
        return TurnEnd::Completed(answer);
    }
    messages.push(Message::Assistant {
        text: text.clone(),
        tool_calls: Vec::new(),
        extra: serde_json::Map::new(),
    });
    messages.push(Message::User(prompt::repair_request(&answer.failed)));
    sink.tool(repairing);
    let why_kept = match tokio::time::timeout(time, repair(rounds, &messages, board, games)).await {
        Ok(Ok(Some(repaired))) if repaired.failed.len() <= answer.failed.len() => {
            return TurnEnd::Completed(repaired);
        }
        Ok(Err(CoachError::Cancelled)) => {
            return TurnEnd::Failed {
                error: CoachError::Cancelled,
                text,
            };
        }
        Ok(Ok(Some(_))) => "it has more illegal lines".to_owned(),
        Ok(Ok(None)) => "it is no answer".to_owned(),
        Ok(Err(error)) => format!("it failed with {error:?}"),
        Err(_) => format!("it took longer than {} s", time.as_secs()),
    };
    log::info!("coach: the repair round does not replace the answer: {why_kept}");
    TurnEnd::Completed(answer)
}

/// Asks for the answer again. `None` when the model asks for a tool, declines or says nothing
/// instead.
async fn repair(
    rounds: &ModelRounds<'_>,
    messages: &[Message],
    board: Option<AnswerBoard<'_>>,
    games: &mut AnswerGames<'_>,
) -> Result<Option<Answer>, CoachError> {
    let round = rounds
        .ask(messages, &mut |_| {})
        .await
        .map_err(|failure| failure.error)?;
    if !round.tool_calls.is_empty() || round.refused || round.says_nothing() {
        return Ok(None);
    }
    games.load(&round.text).await?;
    Ok(Some(Answer::parse(&round.text, board, games)))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::coach::{
        backend::{
            ModelBackend, Round, RoundFailure, RoundRequest, TextSink, ToolCall, ToolNamespace,
        },
        lines::{GameLine, TurnPosition},
        tools,
    };
    use async_trait::async_trait;
    use std::sync::Mutex;
    use tokio_util::sync::CancellationToken;

    pub(crate) type Script = Result<Round, RoundFailure>;

    /// The namespace of test rounds whose tools belong to no real kind of turn.
    pub(crate) const TEST_TOOL_NAMESPACE: ToolNamespace = ToolNamespace {
        name: "test_tools",
        description: "The tools of a test turn.",
    };

    #[derive(Clone)]
    pub(crate) struct SeenRound {
        pub(crate) model: String,
        pub(crate) system: String,
        pub(crate) messages: Vec<Message>,
        pub(crate) effort: Option<String>,
        pub(crate) tools: Vec<&'static str>,
    }

    /// A model double: answers each round from a script and records what it was sent.
    pub(crate) struct ScriptedBackend {
        script: Mutex<Vec<Script>>,
        seen: Mutex<Vec<SeenRound>>,
        pub cancel_on_round: Option<(usize, CancellationToken)>,
    }

    impl ScriptedBackend {
        pub(crate) fn new(script: Vec<Script>) -> Self {
            Self {
                script: Mutex::new(script.into_iter().rev().collect()),
                seen: Mutex::default(),
                cancel_on_round: None,
            }
        }

        pub(crate) fn rounds(&self) -> usize {
            self.seen.lock().unwrap().len()
        }

        pub(crate) fn seen_round(&self, round: usize) -> SeenRound {
            self.seen.lock().unwrap()[round].clone()
        }
    }

    #[async_trait]
    impl ModelBackend for ScriptedBackend {
        async fn round(
            &self,
            request: RoundRequest<'_>,
            on_text: &mut TextSink<'_>,
            _cancellation: &CancellationToken,
        ) -> Result<Round, RoundFailure> {
            let round = {
                let mut seen = self.seen.lock().unwrap();
                seen.push(SeenRound {
                    model: request.model.to_owned(),
                    system: request.system.to_owned(),
                    messages: request.messages.to_vec(),
                    effort: request.effort.map(str::to_owned),
                    tools: request.tools.iter().map(|tool| tool.name).collect(),
                });
                seen.len() - 1
            };
            if let Some((at, token)) = &self.cancel_on_round {
                if *at == round {
                    token.cancel();
                }
            }
            let next = self
                .script
                .lock()
                .unwrap()
                .pop()
                .expect("the script has a round for every request");
            if let Ok(round) = &next {
                if !round.text.is_empty() {
                    on_text(&round.text);
                }
            }
            next
        }
    }

    pub(crate) fn text(value: &str) -> Script {
        Ok(Round {
            text: value.into(),
            ..Round::default()
        })
    }

    pub(crate) fn calls(text: &str, arguments: &[&str]) -> Script {
        Ok(Round {
            text: text.into(),
            tool_calls: arguments
                .iter()
                .enumerate()
                .map(|(index, arguments)| ToolCall {
                    id: format!("call_{index}"),
                    name: tools::ANALYSE.into(),
                    arguments: (*arguments).into(),
                    extra_content: None,
                })
                .collect(),
            ..Round::default()
        })
    }

    // ---------------------------------------------------------------------------------------
    // `finish`, the piece a turn with a board part ends with.
    // ---------------------------------------------------------------------------------------

    use crate::coach::{backend::NO_TOOLS_NAMESPACE, tools::tests::START};

    /// What a sink was told, in order, and when its turn ends.
    #[derive(Default)]
    struct Told {
        events: Vec<String>,
        ends_at: Option<Instant>,
    }

    impl<A> ProgressSink<A> for Told {
        fn text(&mut self, delta: &str) {
            self.events.push(format!("text:{delta}"));
        }
        fn reset(&mut self) {
            self.events.push("reset".into());
        }
        fn tool(&mut self, _activity: A) {
            self.events.push("tool".into());
        }
        fn ends_at(&self) -> Option<Instant> {
            self.ends_at
        }
    }

    fn after_e4_e5() -> TurnPosition {
        TurnPosition::new(START, &["e2e4".to_owned(), "e7e5".to_owned()]).unwrap()
    }

    async fn finished(
        backend: &ScriptedBackend,
        text: &str,
        cancellation: &CancellationToken,
    ) -> (TurnEnd, Vec<String>) {
        finished_before(backend, text, cancellation, None).await
    }

    /// [`finished`] in a turn that ends at `ends_at`.
    async fn finished_before(
        backend: &dyn ModelBackend,
        text: &str,
        cancellation: &CancellationToken,
        ends_at: Option<Instant>,
    ) -> (TurnEnd, Vec<String>) {
        let rounds = ModelRounds {
            max_rounds: crate::coach::model_loop::MAX_ROUNDS,
            last_line: crate::coach::model_loop::LAST_STEP_LINE,
            backend,
            model: "test-model",
            effort: None,
            system: "test",
            tools: &[],
            namespace: NO_TOOLS_NAMESPACE,
            cache_key: None,
            cancellation,
        };
        let mut told = Told {
            ends_at,
            ..Told::default()
        };
        let end = finish::<()>(
            &rounds,
            Some(AnswerBoard {
                turn: &after_e4_e5(),
                game: &GameLine::new(START, &["e2e4".to_owned(), "e7e5".to_owned()]).unwrap(),
            }),
            &mut AnswerGames::of([]),
            vec![Message::User("What now?".into())],
            text.into(),
            &mut told,
            (),
        )
        .await;
        (end, told.events)
    }

    fn completed(end: &TurnEnd) -> &Answer {
        match end {
            TurnEnd::Completed(answer) => answer,
            other => panic!("not completed: {other:?}"),
        }
    }

    #[tokio::test]
    async fn a_legal_answer_needs_no_repair_round() {
        let backend = ScriptedBackend::new(Vec::new());
        let (end, told) = finished(&backend, "Play [[Nf3]].", &CancellationToken::new()).await;
        assert!(completed(&end).failed.is_empty());
        assert_eq!(backend.rounds(), 0);
        assert!(told.is_empty());
    }

    #[tokio::test]
    async fn a_repair_round_replaces_the_answer_only_when_it_fails_no_more_lines() {
        let backend = ScriptedBackend::new(vec![text("Play [[Nf3]] or [[Nc3]].")]);
        let (end, told) = finished(&backend, "Play [[Ke4]].", &CancellationToken::new()).await;
        assert!(completed(&end).failed.is_empty());
        // The first answer stays shown: the repair says what it does and streams nothing.
        assert_eq!(told, ["tool"]);
        // The repair request names the failed line and follows the first answer.
        let repair = backend.seen_round(0).messages;
        assert!(matches!(repair.last(), Some(Message::User(text)) if text.contains("Ke4")));

        // A repair with more failed lines keeps the first answer.
        let backend = ScriptedBackend::new(vec![text("[[Ke4]] [[Kf4]]")]);
        let (end, _) = finished(&backend, "Play [[Ke4]].", &CancellationToken::new()).await;
        assert_eq!(completed(&end).failed.len(), 1);
        assert_eq!(completed(&end).failed[0].written, "Ke4");
    }

    #[tokio::test]
    async fn the_repair_is_read_against_the_game_too() {
        let backend = ScriptedBackend::new(vec![text("Better was [[at:1... c5 Nf3]].")]);
        let (end, _) = finished(
            &backend,
            "Better was [[1... c5 Nf3]].",
            &CancellationToken::new(),
        )
        .await;
        let answer = completed(&end);
        assert!(answer.failed.is_empty());
        assert!(answer
            .segments
            .iter()
            .any(|segment| segment.written() == "[[at:1... c5 Nf3]]"));
    }

    #[tokio::test]
    async fn a_repair_that_calls_a_tool_or_fails_keeps_the_first_answer() {
        let backend = ScriptedBackend::new(vec![calls("Let me check.", &[r#"{"line":"Nf3"}"#])]);
        let (end, _) = finished(&backend, "Play [[Ke4]].", &CancellationToken::new()).await;
        assert_eq!(completed(&end).failed.len(), 1);

        let backend = ScriptedBackend::new(vec![Err(RoundFailure::new(CoachError::Network))]);
        let (end, _) = finished(&backend, "Play [[Ke4]].", &CancellationToken::new()).await;
        assert_eq!(completed(&end).failed.len(), 1);
    }

    #[tokio::test]
    async fn a_repair_without_words_or_declined_keeps_the_first_answer() {
        let declined = Ok(Round {
            text: "I cannot help with that.".into(),
            refused: true,
            ..Round::default()
        });
        for repair in [text(""), text(" \n"), declined] {
            let backend = ScriptedBackend::new(vec![repair]);
            let (end, _) = finished(&backend, "Play [[Ke4]].", &CancellationToken::new()).await;
            assert_eq!(completed(&end).failed.len(), 1);
            assert_eq!(completed(&end).failed[0].written, "Ke4");
        }
    }

    /// A model that never answers.
    struct SilentBackend;

    #[async_trait]
    impl ModelBackend for SilentBackend {
        async fn round(
            &self,
            _request: RoundRequest<'_>,
            _on_text: &mut TextSink<'_>,
            _cancellation: &CancellationToken,
        ) -> Result<Round, RoundFailure> {
            std::future::pending().await
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_repair_that_runs_out_of_time_keeps_the_first_answer() {
        let minutes = |minutes: u64| Duration::from_secs(60 * minutes);
        for (left, waits) in [
            // Its own bound, in a turn with time to spare and in one that nothing ends.
            (Some(minutes(9)), minutes(3)),
            (None, minutes(3)),
            // What the turn has left, without the last half minute.
            (Some(minutes(2)), Duration::from_secs(90)),
        ] {
            let started = Instant::now();
            let (end, told) = finished_before(
                &SilentBackend,
                "Play [[Ke4]].",
                &CancellationToken::new(),
                left.map(|left| started + left),
            )
            .await;
            assert_eq!(completed(&end).failed.len(), 1);
            assert_eq!(told, ["tool"]);
            let waited = started.elapsed();
            assert!(
                waited >= waits && waited < waits + Duration::from_secs(1),
                "waited {waited:?} instead of {waits:?}"
            );
        }

        // Without time for it no repair is asked for.
        let backend = ScriptedBackend::new(Vec::new());
        let (end, told) = finished_before(
            &backend,
            "Play [[Ke4]].",
            &CancellationToken::new(),
            Some(Instant::now() + Duration::from_secs(30)),
        )
        .await;
        assert_eq!(completed(&end).failed.len(), 1);
        assert!(told.is_empty());
    }

    #[tokio::test]
    async fn a_cancelled_repair_ends_the_turn_cancelled_with_the_first_text() {
        let backend = ScriptedBackend::new(vec![Err(RoundFailure::new(CoachError::Cancelled))]);
        let (end, _) = finished(&backend, "Play [[Ke4]].", &CancellationToken::new()).await;
        assert_eq!(
            end,
            TurnEnd::Failed {
                error: CoachError::Cancelled,
                text: "Play [[Ke4]].".into()
            }
        );
    }

    #[tokio::test]
    async fn game_and_move_marks_are_kept_in_both_checks() {
        let backend = ScriptedBackend::new(vec![text("See [[game:0123456789ab]] and [[Nf3]].")]);
        let (end, _) = finished(
            &backend,
            "See [[move:1.e4]] and [[Ke4]].",
            &CancellationToken::new(),
        )
        .await;
        let answer = completed(&end);
        assert!(answer.failed.is_empty());
        assert!(answer
            .segments
            .iter()
            .any(|segment| matches!(segment, crate::coach::answer::Segment::Text { text } if text.contains("[[game:0123456789ab]]"))));
    }
}
