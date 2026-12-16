//! Pieces of a Coach turn with a board part: the engine's baseline and the database's statistics
//! before the first model round, and the checked answer with its repair round.

use super::{
    answer::Answer,
    backend::Message,
    driver::TurnOutcome,
    engine::Analyst,
    error::CoachError,
    lines::{terminal, TurnPosition},
    model_loop::{ModelRounds, ProgressSink},
    prompt::{self, Baseline, DatabaseEvidence, Evidence},
    stats::{Statistics, StatsError},
};

const BASELINE_LINES: u16 = 3;
const BASELINE_SEARCH_MILLIS: u32 = 2000;

pub(crate) type TurnEnd = TurnOutcome<Answer>;

/// The engine's baseline and the reference database's statistics for the turn position, asked
/// before the first model round of a turn with a board part. `statistics` becomes `None` when the game is over at the position or the
/// database does not answer, so the database is not offered as a tool afterwards. `on_database`
/// reports that the database is being asked. An `Err` ends the turn with that error.
pub(crate) async fn gather_evidence(
    analyst: &mut dyn Analyst,
    statistics: &mut Option<&mut (dyn Statistics + '_)>,
    turn: &TurnPosition,
    on_database: &mut (dyn FnMut() + Send),
) -> Result<Evidence, CoachError> {
    // The engine speaks first: no model round starts without evidence about the position.
    let baseline = match terminal(turn.position()) {
        Some(terminal) => Baseline::Terminal(terminal),
        None => match analyst
            .analyse(turn.moves(), BASELINE_LINES, BASELINE_SEARCH_MILLIS)
            .await
        {
            Ok(lines) if lines.is_empty() => return Err(CoachError::EngineFailed),
            Ok(lines) => Baseline::Lines(lines),
            Err(error) => return Err(error),
        },
    };
    // Then the reference database: what is played from the position. A finished game has no
    // moves to look up, and a database that does not answer now is not asked again in this turn.
    if matches!(baseline, Baseline::Terminal(_)) {
        *statistics = None;
    }
    let mut database = None;
    if let Some(source) = statistics.as_deref_mut() {
        on_database();
        database = Some(match source.moves(&turn.fen()).await {
            Ok(moves) => DatabaseEvidence::Moves(moves),
            Err(StatsError::Cancelled) => return Err(CoachError::Cancelled),
            Err(StatsError::Unavailable) => DatabaseEvidence::Unavailable,
        });
    }
    if matches!(database, Some(DatabaseEvidence::Unavailable)) {
        *statistics = None;
    }
    Ok(Evidence { baseline, database })
}

/// Checks the final text. Lines that are not legal get one repair round; whatever is still not
/// legal afterwards stays in the answer as plain text. Game and move marks stay as written in the
/// first check and the repair round's check alike.
///
/// The player keeps reading the first answer meanwhile: the repair is not streamed, `repairing` is
/// shown as the activity, and the completed answer replaces the first one once (f-20261215-16).
pub(crate) async fn finish<A>(
    rounds: &ModelRounds<'_>,
    turn: &TurnPosition,
    mut messages: Vec<Message>,
    text: String,
    sink: &mut (dyn ProgressSink<A> + '_),
    repairing: A,
) -> TurnEnd {
    let answer = Answer::parse(&text, turn);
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
            let repaired = Answer::parse(&round.text, turn);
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
    // `gather_evidence` and `finish`, the pieces a turn with a board part runs.
    // ---------------------------------------------------------------------------------------

    use crate::coach::{
        backend::CHESS_TOOL_NAMESPACE,
        stats::tests::{played, ScriptedStatistics},
        tools::tests::{ScriptedAnalyst, START},
    };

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

    async fn evidence_with(
        analyst: &mut ScriptedAnalyst,
        statistics: Option<&mut ScriptedStatistics>,
        turn: &TurnPosition,
    ) -> (Result<Evidence, CoachError>, bool, usize) {
        let mut statistics = statistics.map(|s| s as &mut dyn Statistics);
        let mut told = 0;
        let evidence = gather_evidence(analyst, &mut statistics, turn, &mut || told += 1).await;
        (evidence, statistics.is_some(), told)
    }

    #[tokio::test]
    async fn the_engine_speaks_first_then_the_database_is_asked_once_about_the_position() {
        let mut analyst = ScriptedAnalyst::default();
        let mut stats = ScriptedStatistics {
            answer: Some(Ok(vec![played("Nf3", 6, 3, 1)])),
            ..Default::default()
        };
        let (evidence, offered, told) =
            evidence_with(&mut analyst, Some(&mut stats), &after_e4_e5()).await;
        let evidence = evidence.unwrap();
        assert!(matches!(evidence.baseline, Baseline::Lines(ref lines) if lines.len() == 3));
        assert!(
            matches!(evidence.database, Some(DatabaseEvidence::Moves(ref moves)) if moves.len() == 1)
        );
        assert_eq!(analyst.asked.len(), 1);
        assert_eq!(
            (analyst.asked[0].1, analyst.asked[0].2),
            (BASELINE_LINES, BASELINE_SEARCH_MILLIS)
        );
        assert_eq!(stats.asked, [after_e4_e5().fen()]);
        assert!(offered, "a database that answered stays offered as a tool");
        assert_eq!(told, 1);
    }

    #[tokio::test]
    async fn an_engine_without_lines_or_with_an_error_ends_the_turn_before_the_database() {
        let mut stats = ScriptedStatistics::default();
        let mut empty = ScriptedAnalyst {
            empty: true,
            ..Default::default()
        };
        let (evidence, _, told) = evidence_with(&mut empty, Some(&mut stats), &after_e4_e5()).await;
        assert_eq!(evidence.err(), Some(CoachError::EngineFailed));
        assert_eq!(told, 0);
        let mut failing = ScriptedAnalyst {
            fail_with: Some(CoachError::Cancelled),
            ..Default::default()
        };
        let (evidence, _, _) = evidence_with(&mut failing, Some(&mut stats), &after_e4_e5()).await;
        assert_eq!(evidence.err(), Some(CoachError::Cancelled));
        assert!(stats.asked.is_empty());
    }

    #[tokio::test]
    async fn a_finished_game_asks_neither_the_engine_nor_the_database() {
        let mated =
            TurnPosition::new(START, &["f2f3", "e7e5", "g2g4", "d8h4"].map(String::from)).unwrap();
        let mut analyst = ScriptedAnalyst::default();
        let mut stats = ScriptedStatistics::default();
        let (evidence, offered, told) = evidence_with(&mut analyst, Some(&mut stats), &mated).await;
        let evidence = evidence.unwrap();
        assert!(matches!(evidence.baseline, Baseline::Terminal(_)));
        assert!(evidence.database.is_none());
        assert!(analyst.asked.is_empty() && stats.asked.is_empty());
        assert!(!offered);
        assert_eq!(told, 0);
    }

    #[tokio::test]
    async fn a_database_that_does_not_answer_is_named_and_withdrawn_and_a_cancelled_one_ends_the_turn(
    ) {
        let mut stats = ScriptedStatistics {
            answer: Some(Err(StatsError::Unavailable)),
            ..Default::default()
        };
        let (evidence, offered, _) = evidence_with(
            &mut ScriptedAnalyst::default(),
            Some(&mut stats),
            &after_e4_e5(),
        )
        .await;
        assert!(matches!(
            evidence.unwrap().database,
            Some(DatabaseEvidence::Unavailable)
        ));
        assert!(!offered);

        let mut cancelled = ScriptedStatistics {
            answer: Some(Err(StatsError::Cancelled)),
            ..Default::default()
        };
        let (evidence, _, _) = evidence_with(
            &mut ScriptedAnalyst::default(),
            Some(&mut cancelled),
            &after_e4_e5(),
        )
        .await;
        assert_eq!(evidence.err(), Some(CoachError::Cancelled));

        let (evidence, offered, told) =
            evidence_with(&mut ScriptedAnalyst::default(), None, &after_e4_e5()).await;
        assert!(evidence.unwrap().database.is_none());
        assert!(!offered);
        assert_eq!(told, 0);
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
            &after_e4_e5(),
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
