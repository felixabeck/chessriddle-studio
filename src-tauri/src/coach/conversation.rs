//! The personal Coach's conversations as the provider saw them (step 7, S2).
//!
//! For each conversation of a window the store keeps the transcript: every question's user message
//! as it was sent and the answer as it was shown, the record of what the Coach looked up for the
//! newest question, the text of each context block as last sent, and what the evidence of the last
//! board part depended on. A follow-up question is then sent as the transcript followed by a
//! message with only what is new. A user message is kept as the look-up record at its head and
//! the rest; only the newest records stay in full ([`MAX_KEPT_LOOKUPS_BYTES`], step 7b), an older
//! one is replaced by its short form, so its message is then no longer the one that was sent.
//!
//! The store lives in memory only, owned by the Coach and dropped with it; nothing of it reaches
//! the disk, web storage, an event or a command result. It holds what the provider of the
//! conversation already received. Its use is validated against the renderer's history on every
//! turn and never assumed: a turn whose history does not match starts a new epoch, which sends
//! today's request. Bounds: [`MAX_CONVERSATIONS`] entries, [`MAX_TRANSCRIPT_BYTES`] per entry.

use std::{
    collections::HashMap,
    sync::{Mutex, PoisonError},
};

use super::{backend::Message, lookup_record::KeptRecord};
use crate::{
    credentials::CoachConnectionHandle,
    engine::EngineOption,
    infra::path_authority::{DatabaseHandle, EngineHandle},
};

/// Conversations kept at once; the least recently used is dropped when another is committed.
pub(crate) const MAX_CONVERSATIONS: usize = 8;
/// The messages of one conversation together: the largest first message (a personal turn whose
/// briefing holds a full chess background, 79 KiB, with a question at the 32,000-character limit,
/// up to 125 KiB in UTF-8 but about 32 KiB for most languages) and follow-ups with long answers
/// (step 19, C). A commit beyond it drops the conversation's entry; 8 entries make 3 MiB at most.
pub(crate) const MAX_TRANSCRIPT_BYTES: usize = 384 * 1024;
/// The look-up records of one conversation kept in full together (24 KiB), newest first; the
/// newest is always kept in full (it is within `MAX_LOOKUP_RECORD_BYTES`).
pub(crate) const MAX_KEPT_LOOKUPS_BYTES: usize = 24 * 1024;

/// A personal turn's user message: the look-up record at its head, if any, and the rest.
pub(crate) fn turn_message(lookups: Option<&KeptRecord>, body: &str) -> String {
    match lookups {
        Some(record) => format!("{}\n\n{body}", record.text()),
        None => body.to_owned(),
    }
}

/// One question of a conversation as the provider saw it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Exchange {
    /// The question, trimmed: what the renderer's history is matched by.
    pub question: String,
    /// The look-up record at the head of the user message, in its current form.
    pub lookups: Option<KeptRecord>,
    /// The user message after the record, exactly as it was sent.
    pub body: String,
    /// The answer as the turn's `Completed` update carried it.
    pub answer: String,
}

impl Exchange {
    /// The user message: as it was sent while its record is full.
    pub(crate) fn user_message(&self) -> String {
        turn_message(self.lookups.as_ref(), &self.body)
    }

    fn bytes(&self) -> usize {
        let record = self
            .lookups
            .as_ref()
            .map_or(0, |record| record.text().len() + "\n\n".len());
        record + self.body.len() + self.answer.len()
    }
}

/// The exchanges of a plain history (`bounded_history`'s output), oldest first: each user message
/// with the answer after it, trimmed for matching. A leading answer without its question is left
/// out; any other shape is no history this store can match (`None`).
pub(crate) fn exchanges_of(history: &[Message]) -> Option<Vec<Exchange>> {
    let start = usize::from(matches!(history.first(), Some(Message::Assistant { .. })));
    history[start..]
        .chunks(2)
        .map(|pair| match pair {
            [Message::User(question), Message::Assistant {
                text, tool_calls, ..
            }] if tool_calls.is_empty() => Some(Exchange {
                question: question.trim().to_owned(),
                lookups: None,
                body: question.clone(),
                answer: text.clone(),
            }),
            _ => None,
        })
        .collect()
}

/// A context block of a personal turn's message (S4).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) enum Block {
    /// The briefing's stable part: profile, the Coach's notes, plan, focus principles, materials.
    Briefing,
    /// The overview of the repertoire and practice (step 18, C).
    Overview,
    /// The databases the Coach may look up, by alias (step 18, E).
    Databases,
    /// The briefing's daily part: date and counts, recent training, the newest reviews (step 18).
    Activity,
    /// The games digest, or a pattern review's packet.
    Games,
    OpenPage,
    /// The board's game with the repertoire part and the player's kinds of mistake.
    Game,
    GameNote,
    /// The review packet or the line saying that the game was not reviewed.
    Review,
    /// The position with the engine's and the database's evidence.
    Position,
}

impl Block {
    /// The block's name in the line naming the blocks that did not change.
    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Briefing => "briefing",
            Self::Overview => "overview",
            Self::Databases => "databases",
            Self::Activity => "activity",
            Self::Games => "games",
            Self::OpenPage => "open page",
            Self::Game => "game",
            Self::GameNote => "game note",
            Self::Review => "review",
            Self::Position => "position",
        }
    }
}

/// Everything the evidence of a board part depends on (S4): the position the engine evaluates
/// (the start position and the exact move list, never a joined string), the engine with its
/// executable and its options, and the reference database.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct EvidenceKey {
    pub start_fen: String,
    pub moves: Vec<String>,
    pub engine_id: String,
    pub engine: EngineHandle,
    pub uci_options: Vec<EngineOption>,
    pub reference_db: Option<DatabaseHandle>,
}

/// The evidence last gathered in a conversation: its key, and whether the gathering withdrew the
/// reference database from the turn's tools (a finished game, a database that did not answer).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct EvidenceState {
    pub key: EvidenceKey,
    pub statistics_withdrawn: bool,
}

/// What a turn that matched its conversation continues from.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Transcript {
    pub turns: Vec<Exchange>,
    /// What the Coach looked up for the newest question, to head the next question's message.
    pub lookups: Option<KeptRecord>,
    /// Each block's text as last sent.
    pub blocks: HashMap<Block, String>,
    pub evidence: Option<EvidenceState>,
}

impl Transcript {
    /// The transcript as the messages of the next request, oldest first.
    pub(crate) fn messages(&self) -> Vec<Message> {
        self.turns
            .iter()
            .flat_map(|turn| {
                [
                    Message::User(turn.user_message()),
                    Message::Assistant {
                        text: turn.answer.clone(),
                        tool_calls: Vec::new(),
                        extra: serde_json::Map::new(),
                    },
                ]
            })
            .collect()
    }

    /// Keeps the conversation's look-up records within [`MAX_KEPT_LOOKUPS_BYTES`]: newest first,
    /// the pending record (`lookups`, which the next question carries) before the records heading
    /// the stored messages. From the first record that takes the sum over the bound on, every
    /// older record is replaced by its short form; a shortened record is never restored.
    fn keep_newest_lookups(&mut self) {
        let mut kept = self
            .lookups
            .as_ref()
            .and_then(KeptRecord::full_len)
            .unwrap_or(0);
        let mut over = false;
        for record in self
            .turns
            .iter_mut()
            .rev()
            .filter_map(|turn| turn.lookups.as_mut())
        {
            let Some(len) = record.full_len() else {
                continue;
            };
            kept += len;
            over |= kept > MAX_KEPT_LOOKUPS_BYTES;
            if over {
                record.shorten();
            }
        }
    }
}

/// What an answered turn leaves its conversation.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct TurnCommit {
    pub exchange: Exchange,
    /// A new epoch's plain earlier exchanges, as its request carried them.
    pub seed: Vec<Exchange>,
    /// What the turn looked up, for the next question's message.
    pub lookups: Option<KeptRecord>,
    /// The blocks the turn sent, with their text.
    pub blocks: Vec<(Block, String)>,
    /// The evidence state of the turn's board part, if it had one.
    pub evidence: Option<EvidenceState>,
}

/// How a turn of a conversation ended.
pub(crate) enum TurnResult {
    Answered(Box<TurnCommit>),
    /// Any failure but a cancel, the deadline included.
    Failed,
    Cancelled,
}

/// Where a turn started in its conversation, taken under the store's lock.
pub(crate) struct TurnStart {
    conversation: String,
    connection: CoachConnectionHandle,
    /// The turn continues the transcript (it matched the renderer's history).
    continues: bool,
    /// The transcript, until the turn takes it.
    transcript: Option<Transcript>,
    /// The entry's revision when the turn started; `None` when there was no entry.
    revision: Option<u64>,
    generation: u64,
}

impl TurnStart {
    /// Whether the turn continues the transcript; otherwise it starts a new epoch.
    pub(crate) fn continues(&self) -> bool {
        self.continues
    }

    /// The transcript the turn continues, handed to the turn once.
    pub(crate) fn take_transcript(&mut self) -> Option<Transcript> {
        self.transcript.take()
    }

    #[cfg(test)]
    pub(crate) fn transcript(&self) -> Option<&Transcript> {
        self.transcript.as_ref()
    }
}

struct Entry {
    transcript: Transcript,
    revision: u64,
    /// The connections whose turns committed to the entry: a removal of one drops the entry.
    connections: Vec<CoachConnectionHandle>,
    /// When the entry was last used, for dropping the least recently used.
    used: u64,
}

#[derive(Default)]
struct Entries {
    by_conversation: HashMap<String, Entry>,
    /// Revisions are unique across the store, so a dropped and recreated entry never matches a
    /// revision taken before.
    next_revision: u64,
    /// Raised by every removal of a connection: a turn running across it commits nothing.
    generation: u64,
    clock: u64,
}

impl Entries {
    fn tick(&mut self) -> u64 {
        self.clock += 1;
        self.clock
    }

    fn revision(&mut self) -> u64 {
        self.next_revision += 1;
        self.next_revision
    }
}

/// The conversations of the personal Coach (S2), owned by the Coach.
#[derive(Default)]
pub(crate) struct ConversationStore(Mutex<Entries>);

/// Whether the shorter of two exchange lists equals the newest exchanges of the longer one.
fn newest_agree(entry: &[Exchange], history: &[Exchange]) -> bool {
    let shared = entry.len().min(history.len());
    entry[entry.len() - shared..]
        .iter()
        .zip(&history[history.len() - shared..])
        .all(|(kept, sent)| kept.question == sent.question && kept.answer == sent.answer)
}

impl ConversationStore {
    fn entries(&self) -> std::sync::MutexGuard<'_, Entries> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Takes the conversation's state for a turn. The entry is used only when it and the
    /// renderer's `history` both hold exchanges and the shorter equals the newest of the longer;
    /// otherwise the turn starts a new epoch.
    pub(crate) fn begin(
        &self,
        conversation: &str,
        connection: &CoachConnectionHandle,
        history: &[Message],
    ) -> TurnStart {
        let mut entries = self.entries();
        let used = entries.tick();
        let generation = entries.generation;
        let (transcript, revision) = match entries.by_conversation.get_mut(conversation) {
            Some(entry) => {
                entry.used = used;
                let matches = exchanges_of(history).is_some_and(|exchanges| {
                    !exchanges.is_empty()
                        && !entry.transcript.turns.is_empty()
                        && newest_agree(&entry.transcript.turns, &exchanges)
                });
                (
                    matches.then(|| entry.transcript.clone()),
                    Some(entry.revision),
                )
            }
            None => (None, None),
        };
        TurnStart {
            conversation: conversation.to_owned(),
            connection: connection.clone(),
            continues: transcript.is_some(),
            transcript,
            revision,
            generation,
        }
    }

    /// Ends a turn in its conversation. An answered turn commits if and only if nothing was
    /// committed for the conversation and no connection was removed since it started; otherwise
    /// it commits nothing and drops the conversation's entry. A failed turn that used the entry
    /// drops it; a cancelled turn leaves it as it was.
    pub(crate) fn finish(&self, start: &TurnStart, result: TurnResult) {
        let mut entries = self.entries();
        match result {
            TurnResult::Cancelled => {}
            TurnResult::Failed => {
                if start.continues {
                    entries.by_conversation.remove(&start.conversation);
                }
            }
            TurnResult::Answered(commit) => {
                let commit = *commit;
                let current = entries
                    .by_conversation
                    .get(&start.conversation)
                    .map(|entry| entry.revision);
                if current != start.revision || entries.generation != start.generation {
                    entries.by_conversation.remove(&start.conversation);
                    return;
                }
                let revision = entries.revision();
                let used = entries.tick();
                let entry = match (
                    start.continues,
                    entries.by_conversation.remove(&start.conversation),
                ) {
                    (true, Some(mut entry)) => {
                        let transcript = &mut entry.transcript;
                        transcript.turns.push(commit.exchange);
                        transcript.lookups = commit.lookups;
                        // Shortening comes first: a conversation that fits once its older records
                        // are shortened is kept.
                        transcript.keep_newest_lookups();
                        if transcript.turns.iter().map(Exchange::bytes).sum::<usize>()
                            > MAX_TRANSCRIPT_BYTES
                        {
                            return;
                        }
                        transcript.blocks.extend(commit.blocks);
                        if commit.evidence.is_some() {
                            transcript.evidence = commit.evidence;
                        }
                        if !entry.connections.contains(&start.connection) {
                            entry.connections.push(start.connection.clone());
                        }
                        entry
                    }
                    _ => {
                        let Some(turns) = new_epoch_turns(commit.seed, commit.exchange) else {
                            return;
                        };
                        Entry {
                            transcript: Transcript {
                                turns,
                                lookups: commit.lookups,
                                blocks: commit.blocks.into_iter().collect(),
                                evidence: commit.evidence,
                            },
                            revision,
                            connections: vec![start.connection.clone()],
                            used,
                        }
                    }
                };
                entries.by_conversation.insert(
                    start.conversation.clone(),
                    Entry {
                        revision,
                        used,
                        ..entry
                    },
                );
                if entries.by_conversation.len() > MAX_CONVERSATIONS {
                    let oldest = entries
                        .by_conversation
                        .iter()
                        .min_by_key(|(_, entry)| entry.used)
                        .map(|(conversation, _)| conversation.clone());
                    if let Some(oldest) = oldest {
                        entries.by_conversation.remove(&oldest);
                    }
                }
            }
        }
    }

    /// Drops every conversation a turn of `connection` committed to, and keeps a turn of any
    /// connection that is running now from committing afterwards (the removal of a connection,
    /// which is also the sign-out of a sign-in).
    pub(crate) fn remove_connection(&self, connection: &CoachConnectionHandle) {
        let mut entries = self.entries();
        entries.generation += 1;
        entries
            .by_conversation
            .retain(|_, entry| !entry.connections.contains(connection));
    }

    #[cfg(test)]
    pub(crate) fn conversations(&self) -> usize {
        self.entries().by_conversation.len()
    }
}

/// A new epoch's turns: its plain earlier exchanges and its own, the oldest earlier ones left out
/// until they fit. `None` when the turn's own exchange alone is over the bound.
fn new_epoch_turns(seed: Vec<Exchange>, exchange: Exchange) -> Option<Vec<Exchange>> {
    let mut budget = MAX_TRANSCRIPT_BYTES.checked_sub(exchange.bytes())?;
    let mut kept: Vec<Exchange> = seed
        .into_iter()
        .rev()
        .take_while(|earlier| match budget.checked_sub(earlier.bytes()) {
            Some(rest) => {
                budget = rest;
                true
            }
            None => false,
        })
        .collect();
    kept.reverse();
    kept.push(exchange);
    Some(kept)
}

#[cfg(test)]
mod tests {
    use super::*;

    const CONVERSATION: &str = "00000000-0000-4000-8000-000000000001";

    fn connection(name: &str) -> CoachConnectionHandle {
        CoachConnectionHandle(name.into())
    }

    fn exchange(question: &str, answer: &str) -> Exchange {
        Exchange {
            question: question.trim().into(),
            lookups: None,
            body: question.into(),
            answer: answer.into(),
        }
    }

    /// The renderer's history as `bounded_history` hands it over.
    fn history(pairs: &[(&str, &str)]) -> Vec<Message> {
        pairs
            .iter()
            .flat_map(|(question, answer)| {
                [
                    Message::User((*question).into()),
                    Message::Assistant {
                        text: (*answer).into(),
                        tool_calls: Vec::new(),
                        extra: serde_json::Map::new(),
                    },
                ]
            })
            .collect()
    }

    fn commit(question: &str, user_message: &str, answer: &str) -> TurnCommit {
        TurnCommit {
            exchange: Exchange {
                question: question.into(),
                lookups: None,
                body: user_message.into(),
                answer: answer.into(),
            },
            seed: Vec::new(),
            lookups: None,
            blocks: vec![(Block::Briefing, "briefing".into())],
            evidence: None,
        }
    }

    fn full_record(text: &str) -> KeptRecord {
        KeptRecord::Full {
            full: text.into(),
            short: format!("short form of {}", &text[..text.len().min(8)]),
        }
    }

    /// A record whose full text is `bytes` long.
    fn sized_record(name: &str, bytes: usize) -> KeptRecord {
        full_record(&format!("{name}{}", "r".repeat(bytes - name.len())))
    }

    /// Runs one answered follow-up as the personal turn does: its message carries the pending
    /// record of the transcript it continues, and it leaves `pending` for the next question.
    fn follow_up(
        store: &ConversationStore,
        pairs: &[(&str, &str)],
        question: &str,
        pending: Option<KeptRecord>,
    ) {
        let mut start = store.begin(CONVERSATION, &connection("a"), &history(pairs));
        let transcript = start
            .take_transcript()
            .expect("the follow-up continues the transcript");
        let mut turn = commit(question, &format!("body of {question}"), "a");
        turn.exchange.lookups = transcript.lookups;
        turn.lookups = pending;
        store.finish(&start, TurnResult::Answered(Box::new(turn)));
    }

    fn current(store: &ConversationStore, pairs: &[(&str, &str)]) -> Transcript {
        store
            .begin(CONVERSATION, &connection("a"), &history(pairs))
            .transcript()
            .expect("the conversation is kept")
            .clone()
    }

    #[test]
    fn only_the_newest_look_up_records_stay_in_full() {
        let store = ConversationStore::default();
        let r1 = sized_record("R1", 10 * 1024);
        let r2 = sized_record("R2", 10 * 1024);
        let r3 = sized_record("R3", 10 * 1024);
        let start = store.begin(CONVERSATION, &connection("a"), &[]);
        let mut first = commit("q1", "body of q1", "a");
        first.lookups = Some(r1.clone());
        store.finish(&start, TurnResult::Answered(Box::new(first)));

        // q2 carries R1 and leaves R2: 20 KiB together, both full.
        follow_up(&store, &[("q1", "a")], "q2", Some(r2.clone()));
        let after_q2 = current(&store, &[("q1", "a"), ("q2", "a")]);
        assert_eq!(after_q2.turns[1].lookups.as_ref(), Some(&r1));
        assert_eq!(after_q2.lookups.as_ref(), Some(&r2));
        // While its record is full, the stored message is the message that was sent.
        let sent_q2 = format!("{}\n\nbody of q2", r1.text());
        assert_eq!(after_q2.turns[1].user_message(), sent_q2);
        assert_eq!(after_q2.messages()[2], Message::User(sent_q2.clone()));

        // q3 carries R2 and leaves R3. The pending R3 counts first: R3 + R2 is 20 KiB, R1 would
        // take it to 30 KiB, so R1 is shortened (R2 + R1 alone would have fitted).
        follow_up(&store, &[("q1", "a"), ("q2", "a")], "q3", Some(r3.clone()));
        let pairs = [("q1", "a"), ("q2", "a"), ("q3", "a")];
        let after_q3 = current(&store, &pairs);
        assert_eq!(
            after_q3.turns[1].lookups,
            Some(KeptRecord::Short("short form of R1rrrrrr".into()))
        );
        assert_eq!(after_q3.turns[2].lookups.as_ref(), Some(&r2));
        let shortened = "short form of R1rrrrrr\n\nbody of q2";
        assert_eq!(after_q3.turns[1].user_message(), shortened);
        // The transcript's size follows the current form.
        for turn in &after_q3.turns {
            assert_eq!(turn.bytes(), turn.user_message().len() + turn.answer.len());
        }

        // q4 carries R3 and leaves nothing: R3 + R2 fit, and R1 is never restored.
        follow_up(&store, &pairs, "q4", None);
        let after_q4 = current(
            &store,
            &[("q1", "a"), ("q2", "a"), ("q3", "a"), ("q4", "a")],
        );
        assert_eq!(after_q4.turns[1].user_message(), shortened);
        assert_eq!(after_q4.turns[2].lookups.as_ref(), Some(&r2));
        assert_eq!(after_q4.turns[3].lookups.as_ref(), Some(&r3));
        assert_eq!(after_q4.lookups, None);
    }

    #[test]
    fn a_conversation_that_fits_once_its_older_records_are_shortened_is_kept() {
        // A large first message (18 KiB under the transcript's bound) and three records of half
        // the budget: at q3's commit the transcript holds the first message, R1 and R2 in full,
        // about 6 KiB over the bound; with R1 shortened (R3 pending and R2 fill the budget) it is
        // about 6 KiB under it and fits.
        let half = MAX_KEPT_LOOKUPS_BYTES / 2;
        let (r1, r2, r3) = (
            sized_record("R1", half),
            sized_record("R2", half),
            sized_record("R3", half),
        );
        let first_message = "m".repeat(MAX_TRANSCRIPT_BYTES - 18 * 1024);
        let store = ConversationStore::default();
        let start = store.begin(CONVERSATION, &connection("a"), &[]);
        let mut first = commit("q1", &first_message, "a");
        first.lookups = Some(r1.clone());
        store.finish(&start, TurnResult::Answered(Box::new(first)));
        follow_up(&store, &[("q1", "a")], "q2", Some(r2.clone()));
        let pairs = [("q1", "a"), ("q2", "a")];
        let held: usize = current(&store, &pairs)
            .turns
            .iter()
            .map(|turn| turn.bytes())
            .sum();
        assert!(
            held + half + "\n\nbody of q3a".len() > MAX_TRANSCRIPT_BYTES,
            "with every record in full, q3's commit would be over the bound"
        );
        follow_up(&store, &pairs, "q3", Some(r3.clone()));
        let transcript = current(&store, &[("q1", "a"), ("q2", "a"), ("q3", "a")]);
        assert_eq!(transcript.turns.len(), 3);
        assert_eq!(
            transcript.turns[1]
                .lookups
                .as_ref()
                .and_then(KeptRecord::full_len),
            None
        );
        assert_eq!(transcript.turns[2].lookups.as_ref(), Some(&r2));
        assert_eq!(transcript.lookups.as_ref(), Some(&r3));
        let bytes: usize = transcript.turns.iter().map(Exchange::bytes).sum();
        assert!(bytes <= MAX_TRANSCRIPT_BYTES, "{bytes}");
    }

    /// Runs one answered turn: begins it with `pairs` as the renderer's history and commits.
    fn answered(
        store: &ConversationStore,
        pairs: &[(&str, &str)],
        question: &str,
        answer: &str,
    ) -> bool {
        let start = store.begin(CONVERSATION, &connection("a"), &history(pairs));
        let used = start.transcript().is_some();
        let mut turn = commit(question, &format!("context + {question}"), answer);
        turn.seed = exchanges_of(&history(pairs)).unwrap();
        store.finish(&start, TurnResult::Answered(Box::new(turn)));
        used
    }

    #[test]
    fn exchanges_are_read_in_pairs_and_a_leading_answer_is_left_out() {
        let mut messages = history(&[(" q1 ", "a1"), ("q2", "a2")]);
        assert_eq!(
            exchanges_of(&messages).unwrap(),
            vec![exchange(" q1 ", "a1"), exchange("q2", "a2")]
        );
        assert_eq!(exchanges_of(&messages).unwrap()[0].question, "q1");
        messages.remove(0);
        assert_eq!(exchanges_of(&messages).unwrap(), vec![exchange("q2", "a2")]);
        messages.push(Message::User("q3".into()));
        assert_eq!(exchanges_of(&messages), None);
        assert_eq!(exchanges_of(&[]), Some(Vec::new()));
    }

    #[test]
    fn the_renderers_history_decides_whether_the_transcript_is_used() {
        let store = ConversationStore::default();
        // The first question has no history: a new epoch, committed with its message as sent.
        assert!(!answered(&store, &[], "q1", "a1"));
        // The renderer holds the answered exchange: the transcript is used, and it holds the user
        // message exactly as it was sent.
        let start = store.begin(CONVERSATION, &connection("a"), &history(&[("q1", "a1")]));
        let transcript = start
            .transcript()
            .expect("a matching history uses the transcript");
        assert_eq!(
            transcript.turns,
            vec![exchange("q1", "a1")]
                .into_iter()
                .map(|e| Exchange {
                    body: "context + q1".into(),
                    ..e
                })
                .collect::<Vec<_>>()
        );
        assert_eq!(
            transcript.messages(),
            vec![
                Message::User("context + q1".into()),
                Message::Assistant {
                    text: "a1".into(),
                    tool_calls: Vec::new(),
                    extra: serde_json::Map::new(),
                },
            ]
        );
        // A question with surrounding white space matches its trimmed copy.
        assert!(store
            .begin(
                CONVERSATION,
                &connection("a"),
                &history(&[("  q1\n", "a1")])
            )
            .transcript()
            .is_some());
        // Another answer text, another question, or a turn the renderer never had: a new epoch.
        for pairs in [
            vec![("q1", "a1 changed")],
            vec![("q1 changed", "a1")],
            vec![("q1", "a1"), ("q-uncommitted", "a")],
        ] {
            assert!(store
                .begin(CONVERSATION, &connection("a"), &history(&pairs))
                .transcript()
                .is_none());
        }
        // An empty history never matches, and neither does another conversation.
        assert!(store
            .begin(CONVERSATION, &connection("a"), &[])
            .transcript()
            .is_none());
        assert!(store
            .begin(
                "00000000-0000-4000-8000-000000000002",
                &connection("a"),
                &history(&[("q1", "a1")])
            )
            .transcript()
            .is_none());
    }

    #[test]
    fn either_side_may_hold_older_exchanges_than_the_other() {
        let store = ConversationStore::default();
        // A new epoch seeded with the renderer's plain exchanges: three turns in a row are a
        // mismatch, a new epoch, and then the transcript.
        assert!(!answered(&store, &[("q1", "a1")], "q2", "a2"));
        assert!(answered(&store, &[("q1", "a1"), ("q2", "a2")], "q3", "a3"));
        // The renderer cut its oldest exchanges at its own bound: the entry's newest agree.
        assert!(store
            .begin(
                CONVERSATION,
                &connection("a"),
                &history(&[("q2", "a2"), ("q3", "a3")])
            )
            .transcript()
            .is_some());
        // The renderer holds older exchanges than the entry ever carried.
        let fresh = ConversationStore::default();
        assert!(!answered(&fresh, &[], "q5", "a5"));
        assert!(fresh
            .begin(
                CONVERSATION,
                &connection("a"),
                &history(&[("q3", "a3"), ("q4", "a4"), ("q5", "a5")])
            )
            .transcript()
            .is_some());
    }

    #[test]
    fn a_new_epoch_replaces_the_entry_it_did_not_match() {
        let store = ConversationStore::default();
        assert!(!answered(&store, &[], "q1", "a1"));
        // The renderer's history does not hold the entry's exchange (a reloaded window).
        assert!(!answered(&store, &[("other", "x")], "q2", "a2"));
        let start = store.begin(
            CONVERSATION,
            &connection("a"),
            &history(&[("other", "x"), ("q2", "a2")]),
        );
        let questions: Vec<&str> = start
            .transcript()
            .expect("the new epoch's entry is used")
            .turns
            .iter()
            .map(|turn| turn.question.as_str())
            .collect();
        assert_eq!(questions, ["other", "q2"]);
        assert_eq!(store.conversations(), 1);
    }

    /// Step 19, C: a questionnaire turn (a briefing with a full background, 79 KiB, and a
    /// 32,000-character question in two-byte characters) and a follow-up of the same size, each
    /// with a long answer, stay one conversation.
    #[test]
    fn a_questionnaire_turn_and_a_long_follow_up_stay_one_conversation() {
        let questionnaire = "ü".repeat(32_000);
        let first_message = format!("{}{questionnaire}", "b".repeat(79 * 1024));
        let answer = "a".repeat(16 * 1024);
        let store = ConversationStore::default();
        let start = store.begin(CONVERSATION, &connection("a"), &[]);
        store.finish(
            &start,
            TurnResult::Answered(Box::new(commit("q1", &first_message, &answer))),
        );
        let pairs = [("q1", answer.as_str())];
        let mut start = store.begin(CONVERSATION, &connection("a"), &history(&pairs));
        start
            .take_transcript()
            .expect("the follow-up continues the transcript");
        store.finish(
            &start,
            TurnResult::Answered(Box::new(commit("q2", &questionnaire, &answer))),
        );
        let transcript = current(&store, &[("q1", answer.as_str()), ("q2", answer.as_str())]);
        assert_eq!(transcript.turns.len(), 2);
    }

    #[test]
    fn the_bounds_drop_the_entry_or_its_oldest_plain_exchanges() {
        let big = "x".repeat(MAX_TRANSCRIPT_BYTES / 3);
        let store = ConversationStore::default();
        // A new epoch whose plain history is over the bound keeps only what fits.
        let pairs = [
            ("q1", big.as_str()),
            ("q2", big.as_str()),
            ("q3", big.as_str()),
        ];
        assert!(!answered(&store, &pairs, "q4", "a4"));
        let mut renderer = pairs.to_vec();
        renderer.push(("q4", "a4"));
        let start = store.begin(CONVERSATION, &connection("a"), &history(&renderer));
        let kept: Vec<&str> = start
            .transcript()
            .unwrap()
            .turns
            .iter()
            .map(|turn| turn.question.as_str())
            .collect();
        assert_eq!(kept, ["q2", "q3", "q4"]);

        // A turn whose own message is over the bound leaves no entry.
        let store = ConversationStore::default();
        let start = store.begin(CONVERSATION, &connection("a"), &[]);
        let huge = "y".repeat(MAX_TRANSCRIPT_BYTES + 1);
        store.finish(
            &start,
            TurnResult::Answered(Box::new(commit("q1", &huge, "a1"))),
        );
        assert_eq!(store.conversations(), 0);

        // A commit that takes an entry over the bound drops it.
        assert!(!answered(&store, &[], "q1", "a1"));
        let start = store.begin(CONVERSATION, &connection("a"), &history(&[("q1", "a1")]));
        assert!(start.transcript().is_some());
        store.finish(
            &start,
            TurnResult::Answered(Box::new(commit("q2", &huge, "a2"))),
        );
        assert_eq!(store.conversations(), 0);
    }

    #[test]
    fn a_ninth_conversation_drops_the_least_recently_used() {
        let store = ConversationStore::default();
        let id = |n: usize| format!("00000000-0000-4000-8000-{n:012}");
        for n in 0..MAX_CONVERSATIONS {
            let start = store.begin(&id(n), &connection("a"), &[]);
            store.finish(
                &start,
                TurnResult::Answered(Box::new(commit("q", "m", "a"))),
            );
        }
        // Conversation 0 is used again, so conversation 1 is now the least recently used.
        let reused = store.begin(&id(0), &connection("a"), &history(&[("q", "a")]));
        assert!(reused.transcript().is_some());
        let start = store.begin(&id(MAX_CONVERSATIONS), &connection("a"), &[]);
        store.finish(
            &start,
            TurnResult::Answered(Box::new(commit("q", "m", "a"))),
        );
        assert_eq!(store.conversations(), MAX_CONVERSATIONS);
        let used = |n: usize| {
            store
                .begin(&id(n), &connection("a"), &history(&[("q", "a")]))
                .transcript()
                .is_some()
        };
        assert!(!used(1));
        assert!(used(0) && used(2) && used(MAX_CONVERSATIONS));
    }

    #[test]
    fn of_two_turns_from_one_revision_the_second_drops_the_entry_and_a_cancel_keeps_it() {
        let store = ConversationStore::default();
        assert!(!answered(&store, &[], "q1", "a1"));
        let pairs = [("q1", "a1")];
        let first = store.begin(CONVERSATION, &connection("a"), &history(&pairs));
        let second = store.begin(CONVERSATION, &connection("a"), &history(&pairs));
        store.finish(
            &first,
            TurnResult::Answered(Box::new(commit("q2", "m2", "a2"))),
        );
        assert!(store
            .begin(
                CONVERSATION,
                &connection("a"),
                &history(&[("q1", "a1"), ("q2", "a2")])
            )
            .transcript()
            .is_some());
        store.finish(
            &second,
            TurnResult::Answered(Box::new(commit("q2b", "m2b", "a2b"))),
        );
        assert_eq!(store.conversations(), 0);

        // A cancelled turn commits nothing and leaves the entry usable.
        assert!(!answered(&store, &[], "q1", "a1"));
        let cancelled = store.begin(CONVERSATION, &connection("a"), &history(&pairs));
        store.finish(&cancelled, TurnResult::Cancelled);
        let start = store.begin(CONVERSATION, &connection("a"), &history(&pairs));
        assert_eq!(start.transcript().unwrap().turns.len(), 1);

        // A failed turn drops the entry it used; one that used none changes nothing.
        let unmatched = store.begin(CONVERSATION, &connection("a"), &history(&[("other", "x")]));
        assert!(unmatched.transcript().is_none());
        store.finish(&unmatched, TurnResult::Failed);
        assert_eq!(store.conversations(), 1);
        store.finish(&start, TurnResult::Failed);
        assert_eq!(store.conversations(), 0);
    }

    #[test]
    fn a_removed_connection_takes_its_conversations_and_running_turns_commit_nothing() {
        let store = ConversationStore::default();
        let other = "00000000-0000-4000-8000-000000000002";
        let start = store.begin(CONVERSATION, &connection("a"), &[]);
        store.finish(
            &start,
            TurnResult::Answered(Box::new(commit("q", "m", "a"))),
        );
        let start = store.begin(other, &connection("b"), &[]);
        store.finish(
            &start,
            TurnResult::Answered(Box::new(commit("q", "m", "a"))),
        );
        // A new epoch of connection "a" is running while "a" is removed.
        let running = store.begin(
            "00000000-0000-4000-8000-000000000003",
            &connection("a"),
            &[],
        );
        store.remove_connection(&connection("a"));
        store.finish(
            &running,
            TurnResult::Answered(Box::new(commit("q", "m", "a"))),
        );
        assert_eq!(store.conversations(), 1);
        assert!(store
            .begin(other, &connection("b"), &history(&[("q", "a")]))
            .transcript()
            .is_some());
    }

    #[test]
    fn a_follow_up_keeps_the_blocks_last_sent_and_the_newest_look_ups() {
        let store = ConversationStore::default();
        let start = store.begin(CONVERSATION, &connection("a"), &[]);
        let mut first = commit("q1", "m1", "a1");
        first.blocks = vec![(Block::Briefing, "b1".into()), (Block::Games, "g1".into())];
        first.lookups = Some(full_record("record 1"));
        store.finish(&start, TurnResult::Answered(Box::new(first)));
        let start = store.begin(CONVERSATION, &connection("b"), &history(&[("q1", "a1")]));
        let transcript = start.transcript().unwrap();
        assert_eq!(
            transcript.lookups.as_ref().map(KeptRecord::text),
            Some("record 1")
        );
        let mut second = commit("q2", "m2", "a2");
        second.blocks = vec![(Block::Briefing, "b2".into())];
        second.lookups = None;
        store.finish(&start, TurnResult::Answered(Box::new(second)));
        let start = store.begin(
            CONVERSATION,
            &connection("b"),
            &history(&[("q1", "a1"), ("q2", "a2")]),
        );
        let transcript = start.transcript().unwrap();
        assert_eq!(transcript.lookups, None);
        assert_eq!(transcript.blocks[&Block::Briefing], "b2");
        assert_eq!(transcript.blocks[&Block::Games], "g1");
        // Both connections committed to the entry: removing either drops it.
        store.remove_connection(&connection("a"));
        assert_eq!(store.conversations(), 0);
    }
}
