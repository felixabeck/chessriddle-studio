//! The end of a Coach turn: the checked answer with its repair round.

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

/// Checks the final text against the board (absent without a board part) and the games its marks
/// name, which are read into `games` first. Lines that are not legal get one repair round; whatever
/// is still not legal afterwards stays in the answer as plain text. Game and move marks stay as
/// written in the first check and the repair round's check alike.
///
/// The player keeps reading the first answer meanwhile: the repair is not streamed, `repairing` is
/// shown as the activity, and the completed answer replaces the first one once (f-20261215-16).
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
    messages.push(Message::Assistant {
        text: text.clone(),
        tool_calls: Vec::new(),
        extra: serde_json::Map::new(),
    });
    messages.push(Message::User(prompt::repair_request(&answer.failed)));
    sink.tool(repairing);
    // A repair that asks for a tool instead of answering has failed.
    match rounds.ask(&messages, &mut |_| {}).await {
        Ok(round) if round.tool_calls.is_empty() => {
            if let Err(error) = games.load(&round.text).await {
                return TurnEnd::Failed { error, text };
            }
            let repaired = Answer::parse(&round.text, board, games);
            if repaired.failed.len() <= answer.failed.len() {
                TurnEnd::Completed(repaired)
            } else {
                TurnEnd::Completed(answer)
            }
        }
        Err(failure) if failure.error == CoachError::Cancelled => TurnEnd::Failed {
            error: CoachError::Cancelled,
            text,
        },
        // The first answer is complete; a repair that did not work out does not take it away.
        Ok(_) | Err(_) => TurnEnd::Completed(answer),
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::coach::{
        backend::{ModelBackend, Round, RoundFailure, RoundRequest, TextSink, ToolCall},
        lines::{GameLine, TurnPosition},
        tools,
    };
    use async_trait::async_trait;
    use std::sync::Mutex;
    use tokio_util::sync::CancellationToken;

    pub(crate) type Script = Result<Round, RoundFailure>;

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

    use crate::coach::{backend::CHESS_TOOL_NAMESPACE, tools::tests::START};

    /// What a sink was told, in order.
    #[derive(Default)]
    struct Told(Vec<String>);

    impl<A> ProgressSink<A> for Told {
        fn text(&mut self, delta: &str) {
            self.0.push(format!("text:{delta}"));
        }
        fn reset(&mut self) {
            self.0.push("reset".into());
        }
        fn tool(&mut self, _activity: A) {
            self.0.push("tool".into());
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
        let rounds = ModelRounds {
            backend,
            model: "test-model",
            effort: None,
            system: "test",
            tools: &[],
            namespace: CHESS_TOOL_NAMESPACE,
            cache_key: None,
            cancellation,
        };
        let mut told = Told::default();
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
        (end, told.0)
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
        let backend = ScriptedBackend::new(vec![calls("", &[r#"{"line":"Nf3"}"#])]);
        let (end, _) = finished(&backend, "Play [[Ke4]].", &CancellationToken::new()).await;
        assert_eq!(completed(&end).failed.len(), 1);

        let backend = ScriptedBackend::new(vec![Err(RoundFailure::new(CoachError::Network))]);
        let (end, _) = finished(&backend, "Play [[Ke4]].", &CancellationToken::new()).await;
        assert_eq!(completed(&end).failed.len(), 1);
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
