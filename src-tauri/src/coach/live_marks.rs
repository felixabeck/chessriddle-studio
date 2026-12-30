//! The marks of a personal Coach answer, resolved while the answer is still being written.
//!
//! The finished answer is checked as a whole (`personal.rs`). Until then the player reads the
//! streamed text, so each mark is resolved as soon as it is closed and told to the window as
//! [`ResolvedMark`]: the mark as written and what it becomes. Both go through the same code
//! ([`checked_segments`], [`AnswerLinks`]), so a running and a finished answer cannot disagree
//! about a mark. The mark's own text is the key: within one turn it names the same thing wherever
//! and whenever it stands, so a result that arrives late is never wrong.
//!
//! A line or move of the board's game needs no reading: [`LiveSink`] resolves it before it passes
//! the text on. Every other mark waits for [`LiveLinker`], which runs beside the model and never
//! holds the text up. A mark nothing resolves is not told; the finished answer decides about it.
//! The stored game behind the board is told too, once a line or move is from it: the player may step
//! to another game meanwhile, and only then is it known that the mark is not from that one.

use std::{
    collections::{HashMap, HashSet},
    convert::Infallible,
    sync::Arc,
};

use serde::Serialize;
use specta::Type;
use tokio::{
    sync::mpsc::{unbounded_channel, UnboundedReceiver, UnboundedSender},
    time::Instant,
};
use tokio_util::sync::CancellationToken;

use super::{
    answer::{Answer, AnswerBoard, GAME_MARK_PREFIX, MAX_ANSWER_LINES, START_PREFIX},
    answer_games::{split_game, AnswerGames, PersonalAnswerGame},
    brackets::BracketReader,
    model_loop::ProgressSink,
    notebook::NotebookStore,
    personal::{board_answer_game, PersonalBoardRequest},
    personal_bridge::PersonalToolBridge,
    personal_game_links::{
        self, LinkingCancelled, PersonalSegment, ResolvedTurnGames, MAX_ANSWER_GAME_LINKS,
    },
    personal_game_moves::{self, MAX_ANSWER_GAME_MOVES, MOVE_MARK_PREFIX},
    practice_sessions::PracticeSessionStore,
    puzzle_records::{self, MAX_ANSWER_PUZZLE_LINKS, PUZZLE_MARK_PREFIX},
    repertoire_links::{self, MAX_ANSWER_REPERTOIRE_LINKS, REPERTOIRE_MARK_PREFIX},
    review_cache::ReviewCache,
    studio_help::{self, PersonalFeedbackDraft, MAX_ANSWER_STUDIO_LINKS, STUDIO_MARK_PREFIX},
};

/// A mark of the running answer and what it becomes.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ResolvedMark {
    /// The text between the brackets, exactly as the model wrote it.
    pub written: String,
    pub segment: PersonalSegment,
}

/// What a running turn tells about its answer besides the text.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum LiveMarks {
    Resolved(Vec<ResolvedMark>),
    /// The stored game of the board, which its lines and moves are from.
    BoardGame(Box<PersonalAnswerGame>),
}

/// Where a turn tells them: the window in the app, a recorder in tests.
pub(crate) type OnMarks = Arc<dyn Fn(LiveMarks) + Send + Sync>;

/// What a [`LiveSink`] leaves to the [`LiveLinker`].
#[derive(Debug, PartialEq, Eq)]
enum LookUp {
    Mark(String),
    BoardGame,
}

/// A checked answer's segments with its moves as buttons: every step that reads nothing.
pub(crate) fn checked_segments(
    answer: Answer,
    board: Option<AnswerBoard<'_>>,
    games: &AnswerGames<'_>,
) -> Vec<PersonalSegment> {
    personal_game_moves::link_moves(
        answer
            .segments
            .into_iter()
            .map(|segment| PersonalSegment::of(segment, games))
            .collect(),
        board.map(|board| board.game),
        games,
    )
}

/// Where the game, puzzle, repertoire and Studio marks of a turn's answer are looked up.
pub(crate) struct AnswerLinks<'a> {
    pub review_cache: &'a Arc<ReviewCache>,
    pub rules_version: u32,
    pub resolved_games: &'a ResolvedTurnGames,
    pub practice_sessions: Option<&'a Arc<PracticeSessionStore>>,
    pub notebook: &'a Arc<NotebookStore>,
    pub bridge: Option<&'a Arc<dyn PersonalToolBridge>>,
    pub turn_id: &'a str,
    pub cancellation: &'a CancellationToken,
}

impl AnswerLinks<'_> {
    /// `segments` with their game, puzzle, repertoire and Studio marks as links. A finished answer
    /// carries the `draft` its turn prepared.
    pub(crate) async fn link(
        &self,
        segments: Vec<PersonalSegment>,
        draft: Option<PersonalFeedbackDraft>,
    ) -> Result<Vec<PersonalSegment>, LinkingCancelled> {
        let turn_games = personal_game_links::snapshot_resolved_games(self.resolved_games);
        let segments = personal_game_links::link_games(
            segments,
            self.review_cache,
            self.rules_version,
            self.turn_id,
            self.cancellation,
            &turn_games,
        )
        .await?;
        let segments = puzzle_records::link_puzzles(
            segments,
            self.practice_sessions,
            self.notebook,
            self.turn_id,
            self.cancellation,
        )
        .await?;
        let segments = repertoire_links::link_repertoire(
            segments,
            self.bridge,
            self.turn_id,
            self.cancellation,
        )
        .await?;
        studio_help::link_studio(
            segments,
            draft,
            self.bridge,
            self.turn_id,
            self.cancellation,
        )
        .await
    }
}

/// The kinds of marks an answer shows only so many of. The finished answer has the same bounds, so a
/// long answer does not show more different links while it is written than at its end.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum MarkKind {
    Line,
    Move,
    Game,
    Puzzle,
    Repertoire,
    Studio,
}

impl MarkKind {
    fn of(written: &str) -> Self {
        [
            (MOVE_MARK_PREFIX, Self::Move),
            (GAME_MARK_PREFIX, Self::Game),
            (PUZZLE_MARK_PREFIX, Self::Puzzle),
            (REPERTOIRE_MARK_PREFIX, Self::Repertoire),
            (STUDIO_MARK_PREFIX, Self::Studio),
        ]
        .into_iter()
        .find_map(|(prefix, kind)| written.starts_with(prefix).then_some(kind))
        .unwrap_or(Self::Line)
    }

    fn max_per_answer(self) -> usize {
        match self {
            Self::Line => MAX_ANSWER_LINES,
            Self::Move => MAX_ANSWER_GAME_MOVES,
            Self::Game => MAX_ANSWER_GAME_LINKS,
            Self::Puzzle => MAX_ANSWER_PUZZLE_LINKS,
            Self::Repertoire => MAX_ANSWER_REPERTOIRE_LINKS,
            Self::Studio => MAX_ANSWER_STUDIO_LINKS,
        }
    }

    /// Whether resolving `written`, a mark of this kind, needs something to be read.
    fn is_looked_up(self, written: &str) -> bool {
        match self {
            Self::Game | Self::Puzzle | Self::Repertoire | Self::Studio => true,
            Self::Line | Self::Move => [MOVE_MARK_PREFIX, START_PREFIX]
                .iter()
                .find_map(|prefix| written.strip_prefix(prefix))
                .is_some_and(|named| split_game(named).0.is_some()),
        }
    }
}

/// The one segment a mark alone became, or `None` when it stayed words or nothing.
fn resolved(segments: Vec<PersonalSegment>) -> Option<PersonalSegment> {
    let [segment] = <[PersonalSegment; 1]>::try_from(segments).ok()?;
    (!matches!(segment, PersonalSegment::Text { .. })).then_some(segment)
}

/// `written` as the text of an answer that is this mark alone.
fn alone(written: &str) -> String {
    format!("[[{written}]]")
}

/// Passes a turn's progress on and resolves the marks of the text on the way.
pub(crate) struct LiveSink<'a, T> {
    inner: &'a mut dyn ProgressSink<T>,
    board: Option<AnswerBoard<'a>>,
    on_marks: OnMarks,
    lookups: UnboundedSender<LookUp>,
    reader: BracketReader,
    /// The marks of the running round, so each is resolved once.
    seen: HashSet<String>,
    /// How many of [`Self::seen`] were resolved or left to the linker, of each kind.
    counts: HashMap<MarkKind, usize>,
    /// The linker was asked for the board's game: once a turn, so a new round keeps this.
    asked_for_board: bool,
}

impl<T> LiveSink<'_, T> {
    /// Resolves `written` when that needs no reading, and leaves it to the linker otherwise.
    fn resolve(&mut self, written: String) -> Option<ResolvedMark> {
        if self.seen.contains(&written) {
            return None;
        }
        let kind = MarkKind::of(&written);
        let count = self.counts.entry(kind).or_default();
        if *count == kind.max_per_answer() {
            return None;
        }
        self.seen.insert(written.clone());
        if kind.is_looked_up(&written) {
            *count += 1;
            // The linker outlives this sink's use; without one the finished answer has the link.
            let _ = self.lookups.send(LookUp::Mark(written));
            return None;
        }
        let none = AnswerGames::of([]);
        let answer = Answer::parse(&alone(&written), self.board, &none);
        let segment = resolved(checked_segments(answer, self.board, &none))?;
        *count += 1;
        if !self.asked_for_board {
            self.asked_for_board = true;
            let _ = self.lookups.send(LookUp::BoardGame);
        }
        Some(ResolvedMark { written, segment })
    }
}

impl<T> ProgressSink<T> for LiveSink<'_, T> {
    fn text(&mut self, delta: &str) {
        let marks: Vec<_> = self
            .reader
            .push(delta)
            .into_iter()
            .filter_map(|written| self.resolve(written))
            .collect();
        // Before the text, so a line is never shown as words first.
        if !marks.is_empty() {
            (self.on_marks)(LiveMarks::Resolved(marks));
        }
        self.inner.text(delta);
    }

    fn reset(&mut self) {
        // A look-up between two rounds may have named what a mark of the last one could not.
        self.reader = BracketReader::default();
        self.seen.clear();
        self.counts.clear();
        self.inner.reset();
    }

    fn tool(&mut self, activity: T) {
        self.inner.tool(activity);
    }

    fn ends_at(&self) -> Option<Instant> {
        self.inner.ends_at()
    }
}

/// Looks up what a [`LiveSink`] leaves to it, one after another, beside the running model.
pub(crate) struct LiveLinker<'a> {
    board: Option<AnswerBoard<'a>>,
    /// Its own reads of the answer's games, so a slow one takes nothing from the finished answer's.
    games: AnswerGames<'a>,
    links: AnswerLinks<'a>,
    asked: Option<&'a PersonalBoardRequest>,
    on_marks: OnMarks,
    lookups: UnboundedReceiver<LookUp>,
}

impl LiveLinker<'_> {
    /// Resolves marks until it is dropped with the turn step it runs beside.
    pub(crate) async fn run(mut self) -> Infallible {
        while let Some(look_up) = self.lookups.recv().await {
            let found = match look_up {
                LookUp::Mark(written) => self
                    .look_up(&written)
                    .await
                    .map(|segment| LiveMarks::Resolved(vec![ResolvedMark { written, segment }])),
                LookUp::BoardGame => self
                    .board_game()
                    .await
                    .map(|game| LiveMarks::BoardGame(Box::new(game))),
            };
            if let Some(found) = found {
                (self.on_marks)(found);
            }
        }
        std::future::pending().await
    }

    /// `None` also when the turn was cancelled: the turn itself ends for that.
    async fn look_up(&mut self, written: &str) -> Option<PersonalSegment> {
        // Only the finished answer knows whether this link carries a draft: without it the form
        // would open empty.
        if studio_help::is_feedback_mark(written) {
            return None;
        }
        let text = alone(written);
        self.games.load(&text).await.ok()?;
        let answer = Answer::parse(&text, self.board, &self.games);
        let segments = checked_segments(answer, self.board, &self.games);
        resolved(self.links.link(segments, None).await.ok()?)
    }

    async fn board_game(&mut self) -> Option<PersonalAnswerGame> {
        let links = &self.links;
        board_answer_game(
            &mut self.games,
            links.review_cache,
            self.asked?,
            links.rules_version,
            links.turn_id,
        )
        .await
        .ok()?
    }
}

/// The two halves that resolve the marks of one turn: the sink its text goes through on the way
/// to `inner`, and the linker to run beside it.
pub(crate) fn live_marks<'a, T>(
    inner: &'a mut dyn ProgressSink<T>,
    asked: Option<&'a PersonalBoardRequest>,
    games: AnswerGames<'a>,
    links: AnswerLinks<'a>,
    on_marks: OnMarks,
) -> (LiveSink<'a, T>, LiveLinker<'a>) {
    let (sender, receiver) = unbounded_channel();
    let board = asked.map(PersonalBoardRequest::answer_board);
    (
        LiveSink {
            inner,
            board,
            on_marks: Arc::clone(&on_marks),
            lookups: sender,
            reader: BracketReader::default(),
            seen: HashSet::new(),
            counts: HashMap::new(),
            asked_for_board: false,
        },
        LiveLinker {
            board,
            games,
            links,
            asked,
            on_marks,
            lookups: receiver,
        },
    )
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;
    use crate::coach::{
        answer_games::tests::answer_game,
        lines::{GameLine, TurnPosition},
    };

    const START: &str = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

    /// What the window is told, in order.
    #[derive(Clone, Default)]
    struct Told(Arc<Mutex<Vec<String>>>);

    impl Told {
        fn push(&self, event: String) {
            self.0.lock().unwrap().push(event);
        }

        fn take(&self) -> Vec<String> {
            std::mem::take(&mut self.0.lock().unwrap())
        }

        fn on_marks(&self) -> OnMarks {
            let told = self.clone();
            Arc::new(move |marks| {
                let LiveMarks::Resolved(marks) = marks else {
                    panic!("the sink reads no game");
                };
                for ResolvedMark { written, segment } in marks {
                    let what = match segment {
                        PersonalSegment::Line { san, .. } => format!("line {}", san.join(" ")),
                        PersonalSegment::GameMove { san, .. } => format!("move {san}"),
                        other => format!("{other:?}"),
                    };
                    told.push(format!("{written} = {what}"));
                }
            })
        }
    }

    impl ProgressSink<()> for Told {
        fn text(&mut self, delta: &str) {
            self.push(delta.to_owned());
        }

        fn reset(&mut self) {
            self.push("reset".to_owned());
        }

        fn tool(&mut self, (): ()) {}
    }

    /// Runs `body` with a sink at a board after 1.e4 e5 of 1.e4 e5 2.Nf3 Nc6, and gives it what the
    /// window was told and what was left to look up.
    fn at_board(body: impl FnOnce(&mut LiveSink<'_, ()>, &Told, &mut UnboundedReceiver<LookUp>)) {
        let moves = |uci: &[&str]| uci.iter().map(|m| (*m).to_owned()).collect::<Vec<_>>();
        let turn = TurnPosition::new(START, &moves(&["e2e4", "e7e5"])).unwrap();
        let game = GameLine::new(START, &moves(&["e2e4", "e7e5", "g1f3", "b8c6"])).unwrap();
        let told = Told::default();
        let mut inner = told.clone();
        let (lookups, mut left) = unbounded_channel();
        let mut sink = LiveSink {
            inner: &mut inner,
            board: Some(AnswerBoard {
                turn: &turn,
                game: &game,
            }),
            on_marks: told.on_marks(),
            lookups,
            reader: BracketReader::default(),
            seen: HashSet::new(),
            counts: HashMap::new(),
            asked_for_board: false,
        };
        body(&mut sink, &told, &mut left);
    }

    #[test]
    fn a_line_and_a_move_of_the_board_are_told_before_the_text_that_closes_them() {
        at_board(|sink, told, left| {
            for part in [
                "Play [[Nc3 N",
                "f6]] or [[at:2. d",
                "4]], not [[move:2.Nf3]].",
            ] {
                sink.text(part);
            }
            assert_eq!(
                told.take(),
                [
                    "Play [[Nc3 N",
                    "Nc3 Nf6 = line Nc3 Nf6",
                    "f6]] or [[at:2. d",
                    "at:2. d4 = line d4",
                    "move:2.Nf3 = move Nf3",
                    "4]], not [[move:2.Nf3]].",
                ]
            );
            assert_eq!(left.try_recv().unwrap(), LookUp::BoardGame);
            assert!(
                left.try_recv().is_err(),
                "its game once, no mark of the board"
            );
        });
    }

    #[test]
    fn a_mark_that_is_not_legal_is_not_told_and_a_repeated_one_once_a_round() {
        at_board(|sink, told, left| {
            let text = "[[Ke4]] [[move:2.d4]] [[Nc3]] [[Nc3]]";
            sink.text(text);
            assert_eq!(told.take(), ["Nc3 = line Nc3", text]);
            assert_eq!(left.try_recv().unwrap(), LookUp::BoardGame);
            sink.text("[[game:d1:5]] [[game:d1:5]]");
            assert_eq!(left.try_recv().unwrap(), LookUp::Mark("game:d1:5".into()));
            assert!(left.try_recv().is_err());
            // A tool may have listed the game since, so the next round asks again.
            sink.reset();
            sink.text("[[game:d1:5]]");
            assert_eq!(left.try_recv().unwrap(), LookUp::Mark("game:d1:5".into()));
        });
    }

    #[test]
    fn marks_of_another_game_and_links_are_left_to_the_linker() {
        at_board(|sink, told, left| {
            let marks = [
                "move:0123456789ab:2...e6",
                "at:0123456789ab:2... c5",
                "puzzle:s:1",
                "rep:k3f9",
                "studio:page:library",
            ];
            for mark in marks {
                sink.text(&alone(mark));
            }
            assert_eq!(
                marks.map(|_| left.try_recv().unwrap()),
                marks.map(|mark| LookUp::Mark(mark.into()))
            );
            assert_eq!(told.take(), marks.map(alone), "only the text");
        });
    }

    #[test]
    fn no_more_marks_of_a_kind_are_resolved_than_a_finished_answer_shows() {
        at_board(|sink, _, left| {
            for (prefix, most) in [
                ("rep:k", MAX_ANSWER_REPERTOIRE_LINKS),
                ("studio:setting:s", MAX_ANSWER_STUDIO_LINKS),
            ] {
                for index in 0..=most {
                    sink.text(&format!("[[{prefix}{index}]]"));
                }
                let asked: Vec<_> = std::iter::from_fn(|| left.try_recv().ok()).collect();
                assert_eq!(asked.len(), most, "{prefix}");
            }
            sink.text("[[puzzle:s:1]]");
            assert_eq!(left.try_recv().unwrap(), LookUp::Mark("puzzle:s:1".into()));
        });
    }

    #[test]
    fn a_line_that_is_not_legal_takes_no_place_from_one_that_is() {
        at_board(|sink, told, _| {
            for index in 0..MAX_ANSWER_LINES {
                sink.text(&format!("[[Ke4 {index}]]"));
            }
            told.take();
            sink.text("[[Nc3]]");
            assert_eq!(told.take(), ["Nc3 = line Nc3", "[[Nc3]]"]);
        });
    }

    #[test]
    fn a_mark_alone_is_resolved_as_in_the_finished_answer() {
        let games = AnswerGames::of([(
            "0123456789ab".to_owned(),
            answer_game("c", START, &["d2d4", "d7d5"]),
        )]);
        let marks = ["move:0123456789ab:1...d5", "at:0123456789ab:1... Nf6"];
        let whole = checked_segments(
            Answer::parse(&marks.map(alone).join(" and "), None, &games),
            None,
            &games,
        );
        for (mark, at) in marks.into_iter().zip([0, 2]) {
            let segments =
                checked_segments(Answer::parse(&alone(mark), None, &games), None, &games);
            assert_eq!(resolved(segments).as_ref(), Some(&whole[at]));
        }
    }
}
