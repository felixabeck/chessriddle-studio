//! Coach: an AI chat about the position (d-20261122-18 to d-20261122-21).
//!
//! The native side owns the connections, their secrets and all provider traffic. The renderer
//! sees connection summaries and model lists, never a key or a token.

pub(crate) mod account_training;
pub(crate) mod accounts;
pub(crate) mod address;
pub(crate) mod answer;
pub(crate) mod answer_games;
pub(crate) mod backend;
pub(crate) mod book_moves;
pub(crate) mod brackets;
pub(crate) mod chat_completions;
pub(crate) mod chatgpt;
pub(crate) mod connections;
pub(crate) mod conversation;
pub(crate) mod conversation_text;
pub(crate) mod coordinates_rounds;
pub(crate) mod document_pictures;
pub(crate) mod document_text;
pub(crate) mod driver;
pub(crate) mod engine;
pub(crate) mod error;
pub(crate) mod folder_tools;
pub(crate) use crate::db::game_comment_edit;
pub(crate) mod game_comment_tools;
pub(crate) mod game_comments;
#[cfg(test)]
mod game_comments_tests;
pub(crate) mod game_content_id;
pub(crate) mod game_detail_tools;
pub(crate) mod game_note_game;
pub(crate) mod game_note_import;
pub(crate) mod game_note_proposal;
pub(crate) mod game_note_tools;
pub(crate) mod grok;
pub(crate) mod http;
pub(crate) mod job_tools;
pub(crate) mod jobs;
pub(crate) mod lines;
pub(crate) mod live_marks;
pub(crate) mod lookup_record;
pub(crate) mod material_file;
pub(crate) mod material_parts;
pub(crate) mod model_call;
pub(crate) mod model_loop;
pub(crate) mod models;
pub(crate) mod note_import;
pub(crate) mod notebook;
pub(crate) mod notebook_access_tools;
pub(crate) mod notebook_note_tools;
mod pdf_columns;
pub(crate) mod pdf_text;
pub(crate) mod personal;
pub(crate) mod personal_bridge;
pub(crate) mod personal_briefing;
pub(crate) mod personal_databases;
pub(crate) mod personal_game_links;
pub(crate) mod personal_game_moves;
pub(crate) mod personal_games;
pub(crate) mod personal_materials;
pub(crate) mod personal_overview;
pub(crate) mod personal_tools;
pub(crate) mod picture_lessons;
pub(crate) mod picture_position;
pub(crate) mod played_line;
pub(crate) mod practice_sessions;
pub(crate) mod prompt;
pub(crate) mod puzzle_notes;
pub(crate) mod puzzle_records;
pub(crate) mod repertoire_check_tools;
pub(crate) mod repertoire_checks;
pub(crate) mod repertoire_files;
pub(crate) mod repertoire_links;
pub(crate) mod repertoire_tools;
pub(crate) mod responses;
pub(crate) mod review_cache;
pub(crate) mod run_records;
pub(crate) mod saved_conversations;
pub(crate) mod scoresheet;
pub(crate) mod scoresheet_pdf;
pub(crate) mod scoresheet_photo;
pub(crate) mod scoresheet_photo_store;
pub(crate) mod scoresheet_photo_sweep;
pub(crate) mod search_text;
pub(crate) mod sqlite_store;
pub(crate) mod sse;
pub(crate) mod stats;
pub(crate) mod studio_help;
pub(crate) mod studio_tools;
#[cfg(test)]
mod studio_tools_tests;
#[cfg(test)]
pub(crate) use crate::infra::test_server;
pub(crate) mod tool_result;
pub(crate) mod tools;
pub(crate) mod tracking_sheet_import;
pub(crate) mod training_options;
pub(crate) mod training_overview;
pub(crate) mod training_write_tools;
pub(crate) mod turn;
pub(crate) mod turn_usage;

use std::{
    collections::HashSet,
    sync::{atomic::AtomicBool, Arc, Mutex, PoisonError},
};

use tokio_util::sync::CancellationToken;

pub(crate) use self::game_note_import::{GameNoteReadInput, MAX_GAME_NOTE_IMPORT_CALLS};
pub(crate) use self::game_note_proposal::PersonalGameNoteProposal;
pub(crate) use self::material_file::MaterialFileStore;
pub(crate) use self::note_import::{
    ImportCompareInput, ImportComparison, ImportPartInput, ImportPartProposals, ImportedDocument,
    NoteImportPool,
};
pub(crate) use self::notebook::NotebookStore;
use self::notebook::{CoachJob, CoachTurnUndoResult, JobAction, JobStatus, NotebookError};
pub(crate) use self::personal::{
    PersonalTurnEvent, PersonalTurnInput, PersonalTurnUpdate, MAX_PERSONAL_TURNS,
    MAX_PERSONAL_TURN_ID_CHARS,
};
pub(crate) use self::picture_position::{PositionReadInput, PositionReading, MAX_POSITION_READS};
pub(crate) use self::practice_sessions::PracticeSessionStore;
pub(crate) use self::repertoire_checks::RepertoireCheckStore;
pub(crate) use self::review_cache::ReviewCache;
pub(crate) use self::saved_conversations::SavedConversationStore;
pub(crate) use self::scoresheet::{ScoresheetGame, ScoresheetReadInput, MAX_SCORESHEET_READS};
pub(crate) use self::scoresheet_photo::{
    clear_window_dropped_photos, handle_drop as handle_scoresheet_drop, DroppedPhotoSlots,
    ScoresheetPhoto, ScoresheetPhotoBatch, ScoresheetPhotosDropped,
};
pub(crate) use self::scoresheet_photo_store::{PhotoStoreError, StoredPhotoRead};
pub(crate) use self::scoresheet_photo_sweep::ScoresheetPhotoSweep;
use self::{
    accounts::{Accounts, ConnectionBearer, HeldSignIn, SignInProvider},
    address::Address,
    backend::{Message, ModelBackend},
    chat_completions::ChatCompletions,
    chatgpt::ChatGpt,
    connections::{
        ApiConnectionInput, ConnectionRemoved, ConnectionSaved, ConnectionSummary, Connections,
        Secret,
    },
    conversation::ConversationStore,
    driver::PERSONAL_TURN_DEADLINE,
    engine::{Analyst, EngineAnalyst},
    error::CoachError,
    grok::{Grok, GrokCode, PendingSignIn},
    http::HttpClients,
    models::{ModelList, MAX_MODEL_LIST_BYTES},
    responses::{PlanProvider, Responses},
    stats::{DatabaseStatistics, Statistics},
};
use crate::{
    credentials::{CoachConnectionHandle, CoachCredentials},
    engine::EngineKey,
    infra::{
        blocking::BLOCKING_GATEWAY,
        path_authority::AppDataDir,
        sign_in_attempts::{SignInAttempts, SignInKind},
        sign_in_link::{sign_in_opener, BrowserOpener},
    },
};

/// Turns that may run at the same time, over all windows and tabs.
const MAX_TURNS: usize = 4;
/// The longest question of every turn kind (step 19, C: a pasted questionnaire fits whole).
pub(crate) const MAX_QUESTION_CHARS: usize = 32_000;
pub(crate) const MAX_HISTORY_MESSAGES: usize = 40;
/// The earlier messages a turn sends at most (step 19, C: two long questions with their answers).
pub(crate) const MAX_HISTORY_BYTES: usize = 192 * 1024;
pub(crate) const MAX_GAME_BYTES: usize = 24 * 1024;
const MAX_REPERTOIRE_BYTES: usize = 8 * 1024;
pub(crate) const MAX_MODEL_CHARS: usize = 200;
pub(crate) const MAX_EFFORT_CHARS: usize = 32;
const MAX_TURN_PLIES: usize = 2000;
const MAX_TAB_CHARS: usize = 128;

/// Kill switch for the Coach in release builds. Felix released it on 2026-11-24; setting it
/// false in a patch release hides the Coach again. `.dev` builds always have it.
pub(crate) const RELEASE_AVAILABLE: bool = true;

fn available_for(identifier: &str) -> bool {
    RELEASE_AVAILABLE || identifier.ends_with(".dev")
}

pub(crate) struct Coach {
    available: bool,
    connections: Connections,
    credentials: Arc<CoachCredentials>,
    http: HttpClients,
    turns: Arc<TurnSlots>,
    personal_turns: Arc<TurnSlots<String, MAX_PERSONAL_TURNS>>,
    scoresheet_reads: Arc<TurnSlots<String, MAX_SCORESHEET_READS>>,
    /// Position readings from a board picture: one per window, two overall.
    position_reads: Arc<TurnSlots<String, MAX_POSITION_READS>>,
    /// The model calls of notes imports: per window up to three part calls or one comparison, six
    /// overall (step 11a, R5).
    note_imports: NoteImportPool,
    /// The model calls of game-note imports from annotated games: one per window, four overall.
    game_note_imports: Arc<TurnSlots<String, MAX_GAME_NOTE_IMPORT_CALLS>>,
    /// The model calls of tracking-sheet imports: an own pool with the notes import's bounds,
    /// of which only the parts door is used.
    tracking_sheet_imports: NoteImportPool,
    chatgpt: Arc<ChatGpt>,
    grok: Arc<Grok>,
    /// The tokens of the signed-in connections.
    accounts: Accounts,
    /// The Grok sign-in whose result has not been fetched yet.
    grok_sign_in: Arc<PendingSignIn>,
    /// Per-window-label pending grants for dropped scoresheet photos.
    dropped_photos: DroppedPhotoSlots,
    /// Set once the ChatGPT route refused `prompt_cache_key`; shared with every backend of that
    /// route, so the field is not sent again while Studio runs (step 7, S6).
    chatgpt_cache_key_refused: Arc<AtomicBool>,
    /// Set once the ChatGPT route refused the cached request shape and today's shape answered;
    /// shared the same way, so the shape is not tried again while Studio runs (step 12).
    chatgpt_shape_refused: Arc<AtomicBool>,
    /// The renderer-served tool calls waiting for their window's answer (step 18, G).
    tool_requests: Arc<personal_bridge::ToolRequests>,
    /// The one running step of a job, over all windows.
    job_steps: Arc<jobs::JobSteps>,
    /// The personal Coach's conversations as the provider saw them, in memory only (step 7, S2).
    conversations: Arc<ConversationStore>,
}

/// Active turns, keyed by `K`: one per key, `MAX` overall.
pub(crate) struct TurnSlots<K = (String, String), const MAX: usize = MAX_TURNS>(
    pub(crate) Mutex<HashSet<K>>,
);

impl<K, const MAX: usize> Default for TurnSlots<K, MAX> {
    fn default() -> Self {
        Self(Mutex::new(HashSet::new()))
    }
}

/// One running turn's place. Dropping it frees the place on every way the turn ends.
pub(crate) struct TurnSlot<K: Eq + std::hash::Hash, const MAX: usize> {
    slots: Arc<TurnSlots<K, MAX>>,
    key: K,
}

impl<K: Eq + std::hash::Hash + Clone, const MAX: usize> TurnSlots<K, MAX> {
    pub(crate) fn take_key(self: &Arc<Self>, key: K) -> Result<TurnSlot<K, MAX>, CoachError> {
        let mut running = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if running.len() >= MAX || !running.insert(key.clone()) {
            return Err(CoachError::Busy);
        }
        Ok(TurnSlot {
            slots: Arc::clone(self),
            key,
        })
    }
}

impl TurnSlots<(String, String), MAX_TURNS> {
    fn take(
        self: &Arc<Self>,
        window: &str,
        tab: &str,
    ) -> Result<TurnSlot<(String, String), MAX_TURNS>, CoachError> {
        self.take_key((window.to_owned(), tab.to_owned()))
    }
}

impl<K: Eq + std::hash::Hash, const MAX: usize> Drop for TurnSlot<K, MAX> {
    fn drop(&mut self) {
        self.slots
            .0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&self.key);
    }
}

/// Whether `text` is a short plain value: not empty, at most `max_chars` characters, and without
/// control characters. The one check for every label, id and name that crosses into the Coach.
pub(crate) fn plain(text: &str, max_chars: usize) -> bool {
    !text.is_empty() && text.chars().count() <= max_chars && !text.chars().any(char::is_control)
}

pub(crate) fn effort_is_plain(effort: Option<&str>) -> bool {
    effort.is_none_or(|effort| {
        !effort.is_empty()
            && effort.len() <= MAX_EFFORT_CHARS
            && effort
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    })
}

const PICTURE_NOTE_ONE: &str = "\n\n(The player attached 1 picture to this question.)";
const PICTURE_NOTE_MANY_PREFIX: &str = "\n\n(The player attached ";
const PICTURE_NOTE_MANY_SUFFIX: &str = " pictures to this question.)";

/// A question as the provider reads it: the player's words and, when pictures came with it, one
/// fixed line saying how many. The pictures themselves go only with their own question; a later
/// request carries this line in their place. The same text is what a conversation's history is
/// matched by, so a question is always noted the same way. A question of pictures alone is the
/// line alone.
pub(crate) fn with_picture_note(question: &str, pictures: usize) -> String {
    let question = question.trim();
    let noted = match pictures {
        0 => question.to_owned(),
        1 => format!("{question}{PICTURE_NOTE_ONE}"),
        count => format!("{question}{PICTURE_NOTE_MANY_PREFIX}{count}{PICTURE_NOTE_MANY_SUFFIX}"),
    };
    if question.is_empty() {
        noted.trim_start().to_owned()
    } else {
        noted
    }
}

/// The player's words of a stored exchange: Studio's picture-count suffix stripped when present.
pub(crate) fn strip_picture_note(question: &str) -> &str {
    if (1..=scoresheet_photo::MAX_CHAT_PICTURES)
        .any(|pictures| question == with_picture_note("", pictures))
    {
        return "";
    }
    if let Some(words) = question.strip_suffix(PICTURE_NOTE_ONE) {
        return words;
    }
    if let Some(without_end) = question.strip_suffix(PICTURE_NOTE_MANY_SUFFIX) {
        if let Some(idx) = without_end.rfind(PICTURE_NOTE_MANY_PREFIX) {
            let count = &without_end[idx + PICTURE_NOTE_MANY_PREFIX.len()..];
            if !count.is_empty() && count.bytes().all(|b| b.is_ascii_digit()) {
                return &question[..idx];
            }
        }
    }
    question
}

/// The last line of an answer the player stopped, as the provider reads it.
pub(crate) const STOPPED_NOTE: &str = "(The player stopped this answer before it was finished.)";

/// A stopped answer's text as the provider reads it: what was written until then and
/// [`STOPPED_NOTE`], or the note alone. A conversation's history is matched by the same text, so a
/// stopped answer is always noted the same way.
pub(crate) fn with_stopped_note(answer: &str) -> String {
    noted_answer(answer, STOPPED_NOTE)
}

fn noted_answer(answer: &str, note: &str) -> String {
    match answer.trim() {
        "" => note.to_owned(),
        answer => format!("{answer}\n\n{note}"),
    }
}

/// The last line of an answer that ended with an error, as the provider reads it.
pub(crate) const FAILED_NOTE: &str = "(This answer failed before it was finished.)";

/// A failed answer's text as the provider reads it, noted like a stopped one
/// ([`with_stopped_note`]).
pub(crate) fn with_failed_note(answer: &str) -> String {
    noted_answer(answer, FAILED_NOTE)
}

/// The Coach's own words of a stored answer: Studio's note of a stop or a failure left out.
pub(crate) fn strip_answer_note(answer: &str) -> &str {
    [STOPPED_NOTE, FAILED_NOTE]
        .into_iter()
        .find_map(|note| answer.strip_suffix(note))
        .map_or(answer, str::trim_end)
}

/// A question's words, trimmed: at most [`MAX_QUESTION_CHARS`], and empty only when pictures came
/// with it. Anything else refuses the turn.
pub(crate) fn validate_question(question: &str, pictures: &[String]) -> Result<String, CoachError> {
    let question = question.trim();
    if (question.is_empty() && pictures.is_empty()) || question.chars().count() > MAX_QUESTION_CHARS
    {
        return Err(CoachError::InvalidInput);
    }
    Ok(question.to_owned())
}

/// The pictures of a question as the renderer sent them: at most
/// [`scoresheet_photo::MAX_CHAT_PICTURES`], each a JPEG data URL within the photo output bound
/// (what the intake commands produce). Anything else refuses the turn.
pub(crate) fn validate_pictures(pictures: Option<Vec<String>>) -> Result<Vec<String>, CoachError> {
    let pictures = pictures.unwrap_or_default();
    let valid = pictures.len() <= scoresheet_photo::MAX_CHAT_PICTURES
        && pictures.iter().all(|picture| {
            crate::infra::validation::validate_image_data_url(
                picture,
                &[crate::infra::validation::RasterFormat::Jpeg],
                scoresheet_photo::MAX_OUTPUT_JPEG_BYTES,
            )
            .is_some()
        });
    if valid {
        Ok(pictures)
    } else {
        Err(CoachError::InvalidInput)
    }
}

/// Refuses a history message whose picture count is more than one question may carry.
pub(crate) fn validate_history_pictures(count: Option<u8>) -> Result<(), CoachError> {
    if usize::from(count.unwrap_or(0)) > scoresheet_photo::MAX_CHAT_PICTURES {
        return Err(CoachError::InvalidInput);
    }
    Ok(())
}

/// A history message's text as the provider reads it: a question with its picture count noted
/// ([`with_picture_note`]), anything else unchanged. Borrowed when nothing is noted.
pub(crate) fn noted_history_text(
    text: &str,
    is_user: bool,
    pictures: Option<u8>,
) -> std::borrow::Cow<'_, str> {
    match pictures.filter(|_| is_user).map(usize::from) {
        None | Some(0) => std::borrow::Cow::Borrowed(text),
        Some(count) => std::borrow::Cow::Owned(with_picture_note(text, count)),
    }
}

/// The question of a turn as its last message: with its pictures when it has any.
pub(crate) fn question_message(text: String, pictures: &[String]) -> Message {
    if pictures.is_empty() {
        Message::User(text)
    } else {
        Message::UserWithImages {
            text,
            images: pictures.to_vec(),
        }
    }
}

/// The newest history messages that fit the bounds, oldest first. Older ones are left out rather
/// than refused: a long conversation stays usable.
pub(crate) fn bounded_history(history: Vec<personal::PersonalHistoryMessage>) -> Vec<Message> {
    let mut kept = Vec::new();
    let mut bytes = 0;
    for message in history.into_iter().rev() {
        bytes += message.noted_text().len();
        if kept.len() == MAX_HISTORY_MESSAGES || bytes > MAX_HISTORY_BYTES {
            break;
        }
        let is_user = message.is_user();
        let text = message.noted_text().into_owned();
        kept.push(if is_user {
            Message::User(text)
        } else {
            Message::Assistant {
                text,
                tool_calls: Vec::new(),
                extra: serde_json::Map::new(),
            }
        });
    }
    kept.reverse();
    kept
}

impl Coach {
    fn new(available: bool, credentials: Arc<CoachCredentials>) -> Result<Self, CoachError> {
        let http = HttpClients::new()?;
        let chatgpt = ChatGpt::new(http.public().clone());
        let grok = Grok::new(http.public().clone());
        Ok(Self::with_providers(
            available,
            credentials,
            http,
            chatgpt,
            grok,
        ))
    }

    /// The Coach around given sign-in providers, which tests point at provider doubles.
    fn with_providers(
        available: bool,
        credentials: Arc<CoachCredentials>,
        http: HttpClients,
        chatgpt: ChatGpt,
        grok: Grok,
    ) -> Self {
        let connections = Connections::new(credentials.clone());
        let (chatgpt, grok) = (Arc::new(chatgpt), Arc::new(grok));
        Self {
            available,
            accounts: Accounts::start(connections.clone(), chatgpt.clone(), grok.clone()),
            connections,
            credentials,
            http,
            turns: Arc::default(),
            personal_turns: Arc::default(),
            scoresheet_reads: Arc::default(),
            position_reads: Arc::default(),
            note_imports: NoteImportPool::default(),
            game_note_imports: Arc::default(),
            tracking_sheet_imports: NoteImportPool::default(),
            chatgpt,
            grok,
            grok_sign_in: Arc::default(),
            dropped_photos: DroppedPhotoSlots::default(),
            chatgpt_cache_key_refused: Arc::default(),
            chatgpt_shape_refused: Arc::default(),
            tool_requests: Arc::default(),
            job_steps: Arc::default(),
            conversations: Arc::default(),
        }
    }

    /// The model backend of a connection, from what is stored for it now.
    async fn backend(
        &self,
        handle: CoachConnectionHandle,
    ) -> Result<Box<dyn ModelBackend>, CoachError> {
        match self.connections.secret(handle.clone()).await? {
            Secret::Api { address, key } => {
                let address = Address::parse(&address).map_err(|_| CoachError::NeedsRepair)?;
                let client = self.http.for_address(&address).clone();
                Ok(Box::new(ChatCompletions::new(client, address, key)))
            }
            Secret::ChatGpt(secret) => {
                if secret.refresh_token.is_none() {
                    return Err(CoachError::SignInAgain);
                }
                Ok(Box::new(
                    Responses::new(
                        self.chatgpt.http().clone(),
                        self.chatgpt.api("responses"),
                        ConnectionBearer {
                            accounts: self.accounts.clone(),
                            handle,
                        },
                        PlanProvider::ChatGpt,
                    )
                    .sharing_cache_key_refusal(Arc::clone(&self.chatgpt_cache_key_refused))
                    .sharing_shape_refusal(Arc::clone(&self.chatgpt_shape_refused)),
                ))
            }
            Secret::Grok(secret) => {
                if secret.refresh_token.is_none() {
                    return Err(CoachError::SignInAgain);
                }
                Ok(Box::new(Responses::new(
                    self.grok.http().clone(),
                    self.grok.api("responses"),
                    ConnectionBearer {
                        accounts: self.accounts.clone(),
                        handle,
                    },
                    PlanProvider::Grok,
                )))
            }
        }
    }

    /// The models of a sign-in, from its provider's model list at `url`. A token refused before
    /// the answer was read is replaced once.
    async fn plan_models(
        &self,
        handle: CoachConnectionHandle,
        provider: PlanProvider,
        http: &reqwest::Client,
        url: String,
    ) -> Result<ModelList, CoachError> {
        let mut bearer = self.accounts.bearer(handle.clone()).await?;
        for retry in [false, true] {
            let request = http.get(&url).bearer_auth(&bearer.token);
            let (status, body) = http::send_bounded(request, MAX_MODEL_LIST_BYTES).await?;
            match status {
                200 => return models::parse_plan_models(&body),
                401 if !retry => {
                    bearer = self
                        .accounts
                        .rejected(handle.clone(), bearer.generation)
                        .await?;
                }
                _ => {
                    let (error, message) =
                        responses::classify_plan_refusal(provider, status, &body, false, false);
                    log::warn!(
                        "coach: the plan model list was refused with HTTP {status}: {}",
                        http::diagnostic(&message, Some(&bearer.token))
                    );
                    return Err(error);
                }
            }
        }
        Err(CoachError::ProviderFailure)
    }

    /// Saves an API connection. One that moved to another provider came back under a new handle;
    /// the old one is then removed with everything held for it. When that fails, the save still
    /// stands and Settings lists both; the old one's conversations go either way.
    async fn save_api(&self, input: ApiConnectionInput) -> Result<ConnectionSaved, CoachError> {
        let edited = input.handle.clone();
        let mut saved = self.connections.save_api(input).await?;
        if let Some(old) = edited.filter(|old| *old != saved.connection.handle) {
            match self.remove(old.clone()).await {
                Ok(removed) => saved.durability_uncertain |= removed.durability_uncertain,
                Err(error) => {
                    self.conversations.remove_connection(&old);
                    // An old one without a keyring entry is already dropped by the store.
                    if error != CoachError::NotFound {
                        log::warn!("coach: a moved connection's old entry stays: {error:?}");
                    }
                }
            }
        }
        Ok(saved)
    }

    /// Removes a connection: here first, durably, with whatever the token owner holds for it;
    /// then, for a sign-in, the provider is asked once to withdraw it. The token used for that
    /// is already gone from this computer.
    ///
    /// The removal does not depend on the keyring being readable. What is withdrawn is the token
    /// in memory if there is one (a rotation may not have reached the keyring), otherwise the
    /// stored one. With neither, and a keyring that could not be read, a sign-in may be left at
    /// the provider, and the result says so.
    async fn remove(&self, handle: CoachConnectionHandle) -> Result<ConnectionRemoved, CoachError> {
        let stored = self.connections.secret(handle.clone()).await;
        let mut removed = self.connections.remove(handle.clone()).await?;
        // What the personal Coach's conversations hold of this connection goes with it (step 7).
        self.conversations.remove_connection(&handle);
        let held = match self.accounts.forget(handle).await {
            Ok(held) => held,
            Err(error) => {
                log::warn!("coach: the removed connection's tokens were not dropped: {error:?}");
                None
            }
        };
        let unread = matches!(stored, Err(CoachError::Storage));
        let sign_in = held.or_else(|| match stored.ok()? {
            Secret::ChatGpt(secret) => Some(HeldSignIn {
                provider: SignInProvider::ChatGpt {
                    client_id: secret.client_id,
                },
                // A sign-in the provider already ended has no token left to withdraw.
                refresh: secret.refresh_token?,
            }),
            Secret::Grok(secret) => Some(HeldSignIn {
                provider: SignInProvider::Grok {
                    token_endpoint: secret.token_endpoint,
                },
                refresh: secret.refresh_token?,
            }),
            Secret::Api { .. } => None,
        });
        removed.revocation_pending = match sign_in {
            Some(HeldSignIn {
                provider: SignInProvider::ChatGpt { client_id },
                refresh,
            }) => !self.chatgpt.revoke(&client_id, &refresh).await,
            Some(HeldSignIn {
                provider: SignInProvider::Grok { .. },
                refresh,
            }) => !self.grok.revoke(&refresh).await,
            None => unread,
        };
        Ok(removed)
    }

    /// Runs a ChatGPT sign-in as the one attempt of its kind and hands its tokens to their owner.
    async fn sign_in_chatgpt(
        &self,
        sign_ins: &Arc<SignInAttempts>,
        attempt: &str,
        window: &str,
        opener: BrowserOpener,
    ) -> Result<ConnectionSaved, CoachError> {
        sign_ins
            .run(
                SignInKind::ChatGpt,
                attempt,
                window,
                |cancellation| async move {
                    let (saved, client_id, tokens) = self
                        .chatgpt
                        .sign_in(&self.connections, &self.credentials, &cancellation, &opener)
                        .await?;
                    self.accounts
                        .signed_in(
                            saved.connection.handle.clone(),
                            SignInProvider::ChatGpt { client_id },
                            tokens,
                        )
                        .await?;
                    Ok(saved)
                },
            )
            .await
            .map_err(CoachError::from)
    }

    async fn models(&self, handle: CoachConnectionHandle) -> Result<ModelList, CoachError> {
        let (address, key) = match self.connections.secret(handle.clone()).await? {
            Secret::Api { address, key } => (address, key),
            Secret::ChatGpt(_) => {
                let (http, url) = (self.chatgpt.http(), self.chatgpt.api("models"));
                return self
                    .plan_models(handle, PlanProvider::ChatGpt, http, url)
                    .await;
            }
            Secret::Grok(_) => {
                let (http, url) = (self.grok.http(), self.grok.api("models"));
                return self
                    .plan_models(handle, PlanProvider::Grok, http, url)
                    .await;
            }
        };
        // The class is derived from the stored text on every use, never taken from the caller.
        let address = Address::parse(&address).map_err(|_| CoachError::NeedsRepair)?;
        let url = address.endpoint("models");
        let mut request = self.http.for_address(&address).get(url.clone());
        if let Some(key) = key.as_deref().filter(|_| address.owns(&url)) {
            request = request.bearer_auth(key);
        }
        let (status, body) = http::send_bounded(request, MAX_MODEL_LIST_BYTES).await?;
        if status == 200 {
            return models::parse_model_list(&body);
        }
        let message = http::error_text(&body);
        log::warn!(
            "coach: the model list was refused with HTTP {status}: {}",
            http::diagnostic(&message, key.as_deref())
        );
        if http::key_refused(status, &message) {
            Err(CoachError::KeyRejected)
        } else if http::timed_out(status) {
            Err(CoachError::ProviderTimeout)
        } else if http::overloaded(status) {
            Err(CoachError::ProviderOverloaded)
        } else if status == 429 {
            Err(CoachError::RateLimited)
        } else {
            Err(CoachError::ProviderFailure)
        }
    }
}

pub(crate) fn initialize(app: &tauri::AppHandle) -> Result<Coach, CoachError> {
    let identifier = app.config().identifier.clone();
    let credentials = Arc::new(CoachCredentials::new(&identifier));
    let worker_credentials = credentials.clone();
    let handle = app.clone();
    tauri::async_runtime::block_on(BLOCKING_GATEWAY.spawn_cancellable(
        CancellationToken::new(),
        move |_| {
            let data = AppDataDir::for_app(&handle)?;
            worker_credentials.initialize(&data)
        },
    ))
    .map_err(connections::storage_failure(
        "opening the connection registry",
    ))?;
    credentials.finish_interrupted_in_background();
    Coach::new(available_for(&identifier), credentials)
}

/// Every Coach command goes through here, so a build with the switch off refuses all of them.
fn coach(state: &crate::StudioState) -> Result<&Coach, CoachError> {
    state
        .coach
        .get()
        .filter(|coach| coach.available)
        .ok_or(CoachError::Unavailable)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_available(
    state: tauri::State<'_, crate::StudioState>,
) -> Result<bool, CoachError> {
    Ok(coach(&state).is_ok())
}

/// Handles of all connections in the credential registry, answered without reading the system
/// keyring. Returns an empty list when no connection exists.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_connection_handles(
    state: tauri::State<'_, crate::StudioState>,
) -> Result<Vec<CoachConnectionHandle>, CoachError> {
    coach(&state)?.connections.handles().await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_connections(
    state: tauri::State<'_, crate::StudioState>,
) -> Result<Vec<ConnectionSummary>, CoachError> {
    coach(&state)?.connections.list().await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_save_api_connection(
    connection: ApiConnectionInput,
    state: tauri::State<'_, crate::StudioState>,
) -> Result<ConnectionSaved, CoachError> {
    coach(&state)?.save_api(connection).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_remove_connection(
    handle: CoachConnectionHandle,
    state: tauri::State<'_, crate::StudioState>,
) -> Result<ConnectionRemoved, CoachError> {
    coach(&state)?.remove(handle).await
}

fn browser_opener(app: tauri::AppHandle) -> BrowserOpener {
    Arc::new(move |url: &str| {
        crate::infra::system_open::open_url(&app, url)
            .map_err(|_| "the system browser could not be opened".into())
    })
}

/// Signs in with ChatGPT in the system browser and returns the connection once the user is back.
/// `attempt` is the caller's own id for this sign-in, the one `cancel_sign_in` takes.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_sign_in_chatgpt(
    attempt: String,
    state: tauri::State<'_, crate::StudioState>,
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<ConnectionSaved, CoachError> {
    let opener = sign_in_opener(app, window.label().to_owned(), attempt.clone());
    start_chatgpt_sign_in(&attempt, &state, window.label(), opener).await
}

async fn start_chatgpt_sign_in(
    attempt: &str,
    state: &crate::StudioState,
    window: &str,
    opener: BrowserOpener,
) -> Result<ConnectionSaved, CoachError> {
    coach(state)?
        .sign_in_chatgpt(&state.sign_ins, attempt, window, opener)
        .await
}

/// Starts a sign-in with Grok and returns the code the user enters at the provider. The page for
/// it is opened in the system browser. `attempt` is the caller's own id for this sign-in: the one
/// `coach_finish_grok_sign_in` waits with and `cancel_sign_in` takes.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_begin_grok_sign_in(
    attempt: String,
    state: tauri::State<'_, crate::StudioState>,
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<GrokCode, CoachError> {
    begin_grok_sign_in(attempt, &state, window.label(), browser_opener(app)).await
}

async fn begin_grok_sign_in(
    attempt: String,
    state: &crate::StudioState,
    window: &str,
    opener: BrowserOpener,
) -> Result<GrokCode, CoachError> {
    let coach = coach(state)?;
    let sign_in = grok::SignIn {
        grok: coach.grok.clone(),
        connections: coach.connections.clone(),
        accounts: coach.accounts.clone(),
        attempts: state.sign_ins.clone(),
        pending: coach.grok_sign_in.clone(),
    };
    sign_in.begin(attempt, window.to_owned(), opener).await
}

/// Waits until the Grok sign-in with this id is over and returns its connection. A sign-in that
/// is unknown, was replaced by a newer one, or whose result was already fetched is `cancelled`.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_finish_grok_sign_in(
    attempt: String,
    state: tauri::State<'_, crate::StudioState>,
) -> Result<ConnectionSaved, CoachError> {
    coach(&state)?.grok_sign_in.finish(&attempt).await
}

/// Opens the page where the user manages what their ChatGPT plan is used for.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_open_usage(
    state: tauri::State<'_, crate::StudioState>,
    app: tauri::AppHandle,
) -> Result<(), CoachError> {
    open_usage(&state, &browser_opener(app))
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn scoresheet_pick_photos(
    filter_name: String,
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::StudioState>,
) -> Result<ScoresheetPhotoBatch, CoachError> {
    scoresheet_photo::pick_photos(app, filter_name, &state).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn scoresheet_paste_photo(
    state: tauri::State<'_, crate::StudioState>,
) -> Result<ScoresheetPhoto, CoachError> {
    scoresheet_photo::paste_photo(&state).await
}

/// The window's answer to one renderer-served tool call of its personal turn (step 18, G).
/// Refused for a call that is not waiting, of another window, or with a text over 24 KiB.
#[tauri::command]
#[specta::specta]
pub(crate) async fn personal_tool_answer<R: tauri::Runtime>(
    turn: String,
    call: String,
    outcome: personal_bridge::PersonalToolOutcome,
    window: tauri::WebviewWindow<R>,
    state: tauri::State<'_, crate::StudioState>,
) -> Result<(), CoachError> {
    coach(&state)?
        .tool_requests
        .answer(window.label(), &turn, &call, outcome)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn scoresheet_take_dropped_photos(
    drop: String,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, crate::StudioState>,
) -> Result<ScoresheetPhotoBatch, CoachError> {
    scoresheet_photo::take_dropped_photos(drop, window.label(), &state).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn scoresheet_read(
    read: ScoresheetReadInput,
    ticket: Option<String>,
    state: tauri::State<'_, crate::StudioState>,
    window: tauri::WebviewWindow,
) -> Result<ScoresheetGame, CoachError> {
    scoresheet::read_scoresheet(read, ticket, &state, window.label()).await
}

/// One board picture from the system clipboard, at most 1,024 px on its long edge.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_paste_picture(
    state: tauri::State<'_, crate::StudioState>,
) -> Result<ScoresheetPhoto, CoachError> {
    scoresheet_photo::paste_picture(&state).await
}

/// One board picture from a single-file picker (JPEG, PNG or WebP), at most 1,024 px on its long
/// edge. A dismissed picker is `cancelled`.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_choose_picture(
    filter_name: String,
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::StudioState>,
) -> Result<ScoresheetPhoto, CoachError> {
    scoresheet_photo::pick_picture(app, filter_name, &state).await
}

/// Up to three pictures for a Coach question from a multi-file picker (JPEG, PNG or
/// WebP), at most 2,048 px on their long edge; the rest are counted as skipped. A dismissed picker
/// is `cancelled`.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_chat_choose_pictures(
    filter_name: String,
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::StudioState>,
) -> Result<ScoresheetPhotoBatch, CoachError> {
    scoresheet_photo::pick_chat_pictures(app, filter_name, &state).await
}

/// The images of the window's pending drop as the pictures of a question (at most three, PDFs
/// counted as skipped); consumes the drop like `scoresheet_take_dropped_photos`.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_chat_take_dropped_pictures(
    drop: String,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, crate::StudioState>,
) -> Result<ScoresheetPhotoBatch, CoachError> {
    scoresheet_photo::take_dropped_chat_pictures(drop, window.label(), &state).await
}

/// One document for a notes import (Coach 5a): a picker for `.docx`, `.txt` and `.md`, and the
/// chosen file read once through a single-use grant. A dismissed picker is `cancelled`.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_pick_document(
    filter_name: String,
    ticket: Option<String>,
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::StudioState>,
    window: tauri::WebviewWindow,
) -> Result<ImportedDocument, CoachError> {
    note_import::pick_document(app, filter_name, ticket, &state, window.label()).await
}

/// Reads one part of a notes import with the chosen connection and answers the model's
/// proposals for it (Coach 5a, I3).
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_import_part(
    input: ImportPartInput,
    ticket: Option<String>,
    state: tauri::State<'_, crate::StudioState>,
    window: tauri::WebviewWindow,
) -> Result<ImportPartProposals, CoachError> {
    note_import::read_part(input, ticket, &state, window.label()).await
}

/// Reads one of the player's annotated games with the chosen connection and answers the proposed
/// game note (Coach 5b, H2).
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_read_game_note(
    input: GameNoteReadInput,
    ticket: Option<String>,
    state: tauri::State<'_, crate::StudioState>,
    window: tauri::WebviewWindow,
) -> Result<PersonalGameNoteProposal, CoachError> {
    game_note_import::read_game_note(input, ticket, &state, window.label()).await
}

/// Reads one part of a tracking sheet with the chosen connection and answers the game entries
/// found in it (tracking-sheet import, O1).
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_read_tracking_sheet_part(
    input: tracking_sheet_import::TrackingSheetPartInput,
    ticket: Option<String>,
    state: tauri::State<'_, crate::StudioState>,
    window: tauri::WebviewWindow,
) -> Result<tracking_sheet_import::TrackingSheetPart, CoachError> {
    tracking_sheet_import::read_part(input, ticket, &state, window.label()).await
}

/// Asks which proposals of an import say the same or contradict each other (Coach 5a, I4), and
/// which say the same as an entry already in the notebook (step 8, R1.5).
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_import_compare(
    input: ImportCompareInput,
    ticket: Option<String>,
    state: tauri::State<'_, crate::StudioState>,
    window: tauri::WebviewWindow,
) -> Result<ImportComparison, CoachError> {
    note_import::compare_proposals(input, ticket, &state, window.label()).await
}

/// Reads the chess position in one board picture with the chosen connection.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_read_position(
    read: PositionReadInput,
    ticket: Option<String>,
    state: tauri::State<'_, crate::StudioState>,
    window: tauri::WebviewWindow,
) -> Result<PositionReading, CoachError> {
    picture_position::read_position(read, ticket, &state, window.label()).await
}

/// Reads the moves a chess book gives after one of its diagrams with the chosen connection.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_read_book_moves(
    input: book_moves::BookMovesInput,
    ticket: Option<String>,
    state: tauri::State<'_, crate::StudioState>,
    window: tauri::WebviewWindow,
) -> Result<book_moves::BookMoves, CoachError> {
    book_moves::read_book_moves(input, ticket, &state, window.label()).await
}

fn map_photo_store_error(error: PhotoStoreError) -> CoachError {
    match error {
        PhotoStoreError::InvalidInput => CoachError::InvalidInput,
        PhotoStoreError::Cancelled => CoachError::Cancelled,
        PhotoStoreError::Storage => CoachError::PhotoStorage,
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn scoresheet_store_photos(
    photos: Vec<String>,
    app: tauri::AppHandle,
) -> Result<Vec<String>, CoachError> {
    scoresheet_photo_store::store_photos(app, photos)
        .await
        .map_err(map_photo_store_error)
}

async fn read_scoresheet_photos_with<F, Fut>(
    ticket: Option<String>,
    state: &crate::StudioState,
    window: &str,
    run: F,
) -> Result<Vec<StoredPhotoRead>, CoachError>
where
    F: FnOnce(CancellationToken) -> Fut + Send + 'static,
    Fut: std::future::Future<Output = Result<Vec<StoredPhotoRead>, PhotoStoreError>>
        + Send
        + 'static,
{
    let operation = match ticket {
        Some(ticket) => state
            .operations
            .claim_read(&ticket, window, "scoresheet_read_photos"),
        None => state.operations.accept("scoresheet_read_photos"),
    }
    .map_err(|error| {
        log::warn!("scoresheet_read_photos: operation admission failed: {error}");
        match error {
            crate::error::Error::Cancellation => CoachError::Cancelled,
            crate::error::Error::ResourceLimit(_) => CoachError::Busy,
            crate::error::Error::Conflict(_) => CoachError::PhotoStorage,
            _ => CoachError::InvalidInput,
        }
    })?;
    let cancellation = operation.token();
    let workflow = async move { Ok(run(cancellation).await.map_err(map_photo_store_error)) };
    crate::infra::operations::run_native_operation(operation, "scoresheet_read_photos", workflow)
        .await
        .map_err(|error| {
            log::warn!("scoresheet_read_photos: native operation failed: {error}");
            match error {
                crate::error::Error::Cancellation => CoachError::Cancelled,
                _ => CoachError::PhotoStorage,
            }
        })?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn scoresheet_read_photos(
    ids: Vec<String>,
    ticket: Option<String>,
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::StudioState>,
    window: tauri::WebviewWindow,
) -> Result<Vec<StoredPhotoRead>, CoachError> {
    read_scoresheet_photos_with(ticket, &state, window.label(), move |cancellation| {
        scoresheet_photo_store::read_photos(app, ids, cancellation)
    })
    .await
}

fn open_usage(state: &crate::StudioState, opener: &BrowserOpener) -> Result<(), CoachError> {
    coach(state)?.chatgpt.open_usage(opener)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_models(
    handle: CoachConnectionHandle,
    state: tauri::State<'_, crate::StudioState>,
) -> Result<ModelList, CoachError> {
    coach(&state)?.models(handle).await
}

/// Waits for a migration of the reference database reserved under the analysis reservation
/// `ticket` of `tab`, with the board's own turn's mapping of the outcome (step 4, K1).
async fn wait_for_board_database_migration(
    state: &crate::StudioState,
    ticket: &str,
    window: &str,
    tab: &str,
) -> Result<(), CoachError> {
    #[cfg(test)]
    tests::record_personal_board_migration_wait(ticket);
    crate::wait_for_reserved_migration(
        state,
        crate::infra::path_authority::FolderSwitchKind::Database,
        Some(ticket),
        window,
        crate::infra::operations::ReservationKind::Analysis { tab },
    )
    .await
    .map(|_| ())
    .map_err(|error| match error {
        crate::error::Error::Cancellation => CoachError::Cancelled,
        crate::error::Error::Conflict(_) => CoachError::Busy,
        other => {
            // The renderer only learns that the turn failed; the cause stays in the log.
            log::warn!("personal board turn: the reference database wait failed: {other}");
            CoachError::ProviderFailure
        }
    })
}

/// Why a turn or a step of a job that waits for the Databases folder to move does not start.
fn databases_folder_wait_failed(error: crate::error::Error) -> CoachError {
    match error {
        crate::error::Error::Cancellation => CoachError::Cancelled,
        // The move did not finish in time: the app is busy, not the provider.
        other => {
            log::warn!("coach: the Databases folder wait failed: {other}");
            CoachError::Busy
        }
    }
}

/// Runs one personal Coach turn. `id` is the renderer's turn id carried on every
/// `PersonalTurnEvent` and keying the turn's notebook changes; `ticket` is the turn's one
/// reservation: a window-owned read reservation reserved with `prepare_native_read`, or, for a
/// turn with a board part, the tab's analysis reservation reserved with `prepare_analysis`. With a
/// board part the turn's engine runs under the analysis key of that ticket, so `cancel_analysis`,
/// closing the tab, a reload and quitting all end it, and the turn also takes the board's slot of
/// the tab (step 4, K1). One personal turn may run per window, two in all. Returns the same
/// terminal update the last event carried; an `Err` means the turn never started and no event
/// follows.
#[tauri::command]
#[specta::specta]
pub(crate) async fn personal_turn(
    id: String,
    ticket: String,
    turn: PersonalTurnInput,
    state: tauri::State<'_, crate::StudioState>,
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<PersonalTurnUpdate, CoachError> {
    // The turn may write the Coach's comments into a Library database or restore one (area 2):
    // it waits while the Databases folder moves.
    state
        .folder_switch
        .wait_for_migration(
            crate::infra::path_authority::FolderSwitchKind::Database,
            None,
        )
        .await
        .map_err(databases_folder_wait_failed)?;
    start_personal_turn(id, ticket, turn, state.inner(), app, window.label()).await
}

async fn start_personal_turn<R: tauri::Runtime>(
    id: String,
    ticket: String,
    turn: PersonalTurnInput,
    state: &crate::StudioState,
    app: tauri::AppHandle<R>,
    window: &str,
) -> Result<PersonalTurnUpdate, CoachError> {
    let coach = coach(state)?;
    if !plain(&id, MAX_PERSONAL_TURN_ID_CHARS) {
        return Err(CoachError::InvalidInput);
    }
    let personal::PersonalTurnParts {
        connection,
        request,
        board_claim,
        engine,
    } = turn.into_parts()?;
    let slot = coach.personal_turns.take_key(window.to_owned())?;
    let (operation, board_slot, engine_key) = match &board_claim {
        None => (
            state
                .operations
                .claim_read(&ticket, window, &format!("personal_turn {id}"))
                .map_err(|_| CoachError::Busy)?,
            None,
            // Stop, a reload and closing the window cancel the reservation's token, which the
            // search observes.
            match &engine {
                Some(_) => Some(
                    EngineKey::new("analysis".into(), ticket.clone())
                        .map_err(|_| CoachError::InvalidInput)?,
                ),
                None => None,
            },
        ),
        Some(board) => {
            // The board's slot of the tab beside the personal slot: no two turns with an engine
            // run on one tab, and the bound of four board turns holds.
            let board_slot = coach.turns.take(window, &board.tab)?;
            let key = EngineKey::new("analysis".into(), ticket.clone())
                .map_err(|_| CoachError::InvalidInput)?;
            if board.reference_db.is_some() {
                wait_for_board_database_migration(state, &ticket, window, &board.tab).await?;
            }
            let operation = state
                .operations
                .claim_analysis(&ticket, window, &board.tab, &format!("personal_turn {id}"))
                .map_err(|_| CoachError::InvalidInput)?;
            (operation, Some(board_slot), Some(key))
        }
    };
    let backend = coach.backend(connection.clone()).await?;
    let notebook = Arc::clone(&state.notebook);
    let review_cache = Arc::clone(&state.review_cache);
    let material_files = Arc::clone(&state.material_files);
    let conversations = Arc::clone(&coach.conversations);
    // The repertoire, preparation and practice tools are served by the window that asked.
    let tool_bridge: Arc<dyn personal_bridge::PersonalToolBridge> =
        Arc::new(personal_bridge::WindowToolBridge::new(
            app.clone(),
            window.to_owned(),
            id.clone(),
            Arc::clone(&coach.tool_requests),
        ));
    let cancellation = operation.token();
    let state = state.clone();
    let workflow = async move {
        let _slot = slot;
        let _board_slot = board_slot;
        let mut tools = match (board_claim, engine, engine_key) {
            (Some(board), _, Some(key)) => {
                #[cfg(test)]
                let recorded_key = key.clone();
                let analyst = EngineAnalyst::new(
                    state.clone(),
                    key,
                    board.engine,
                    board.engine_id,
                    board.uci_options,
                    cancellation.clone(),
                );
                // The lookups report their progress under an id of the turn, which no view
                // listens to.
                let statistics = board.reference_db.map(|database| {
                    DatabaseStatistics::new(
                        state.clone(),
                        app.clone(),
                        format!("coach:{id}"),
                        database,
                        cancellation.clone(),
                    )
                });
                #[cfg(test)]
                tests::record_personal_board_start(&recorded_key, statistics.is_some());
                Some((analyst, statistics))
            }
            (None, Some(engine), Some(key)) => {
                #[cfg(test)]
                tests::record_personal_board_start(&key, false);
                Some((
                    EngineAnalyst::new(
                        state.clone(),
                        key,
                        engine.engine,
                        engine.engine_id,
                        engine.uci_options,
                        cancellation.clone(),
                    ),
                    None,
                ))
            }
            _ => None,
        };
        let engine_tools =
            tools
                .as_mut()
                .map(|(analyst, statistics)| personal::PersonalEngineTools {
                    analyst: analyst as &mut dyn Analyst,
                    statistics: statistics
                        .as_mut()
                        .map(|statistics| statistics as &mut dyn Statistics),
                });
        let end = personal::drive_turn(
            &app,
            &id,
            backend.as_ref(),
            &notebook,
            &review_cache,
            &material_files,
            &request,
            engine_tools,
            &conversations,
            &connection,
            Some(tool_bridge),
            &cancellation,
            PERSONAL_TURN_DEADLINE,
        )
        .await;
        // The engine ends after the driver returned, as the board's command ends it (K1).
        if let Some((analyst, _statistics)) = tools {
            analyst.finish().await;
        }
        // C5: Wait behind any store change still running when the turn ended (including on
        // cancellation or deadline) before returning, so the renderer's change-log query sees it.
        personal::wait_for_store(&notebook, &id).await;
        Ok(end)
    };
    crate::infra::operations::run_native_operation(operation, "personal_turn", workflow)
        .await
        .map_err(|_| CoachError::ProviderFailure)
}

/// The control of jobs, for a window's command.
fn job_control<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<jobs::JobControl, NotebookError> {
    jobs::JobControl::of(app).ok_or(NotebookError::Unavailable)
}

/// The newest job, unless the player dismissed it.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_job(
    state: tauri::State<'_, crate::StudioState>,
) -> Result<Option<CoachJob>, NotebookError> {
    state.notebook.coach_job().await
}

/// Pauses, resumes, stops or dismisses a job, or puts its exceptions back in line. A step that
/// runs ends when the job does not run any more.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_job_change(
    job: String,
    action: JobAction,
    app: tauri::AppHandle,
) -> Result<CoachJob, NotebookError> {
    job_control(&app)?.act(job, action).await
}

/// Undoes everything a job that does not run changed, except what was edited since.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_job_undo(
    job: String,
    sources: Vec<game_note_tools::ReviewSourceInput>,
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::StudioState>,
) -> Result<CoachTurnUndoResult, NotebookError> {
    let control = job_control(&app)?;
    state
        .folder_switch
        .wait_for_migration(
            crate::infra::path_authority::FolderSwitchKind::Database,
            None,
        )
        .await
        .map_err(|error| match databases_folder_wait_failed(error) {
            CoachError::Cancelled => NotebookError::Cancelled,
            _ => NotebookError::Storage,
        })?;
    let games = game_comments::NativeCoachGames::of(&app);
    control
        .undo(
            &job,
            &state.material_files,
            games.as_deref(),
            &sources,
            &tokio_util::sync::CancellationToken::new(),
        )
        .await?
        .turn_result()
}

/// Runs one step of the running job on the item the window chose. `id` is the step's turn id, by
/// which the window serves its tools; `ticket` a read reservation of the window, which also keys
/// the step's engine. One step runs at a time over all windows, beside the chat's turns.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_job_step(
    id: String,
    ticket: String,
    step: jobs::JobStepInput,
    state: tauri::State<'_, crate::StudioState>,
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<jobs::JobStepReport, CoachError> {
    state
        .folder_switch
        .wait_for_migration(
            crate::infra::path_authority::FolderSwitchKind::Database,
            None,
        )
        .await
        .map_err(databases_folder_wait_failed)?;
    start_job_step(id, ticket, step, state.inner(), app, window.label()).await
}

async fn start_job_step<R: tauri::Runtime>(
    id: String,
    ticket: String,
    step: jobs::JobStepInput,
    state: &crate::StudioState,
    app: tauri::AppHandle<R>,
    window: &str,
) -> Result<jobs::JobStepReport, CoachError> {
    let coach = coach(state)?;
    if !plain(&id, MAX_PERSONAL_TURN_ID_CHARS) {
        return Err(CoachError::InvalidInput);
    }
    let (job, position, engine, job_window) = step.into_parts()?;
    let control = jobs::JobControl::of(&app).ok_or(CoachError::Unavailable)?;
    let games = game_comments::NativeCoachGames::of(&app).ok_or(CoachError::Unavailable)?;
    let key =
        EngineKey::new("analysis".into(), ticket.clone()).map_err(|_| CoachError::InvalidInput)?;
    let operation = state
        .operations
        .claim_read(&ticket, window, &format!("coach_job_step {id}"))
        .map_err(|_| CoachError::Busy)?;
    let cancellation = operation.token();
    let slot = control.steps().take(&job, cancellation.clone())?;
    // The connection is the job's, whatever the window has chosen by now.
    let connection = match state.notebook.newest_coach_job().await {
        Ok(Some(newest)) if newest.id == job && newest.status == JobStatus::Running => {
            newest.connection
        }
        // Asked for nothing of the connection either, which may be gone or signed out by now.
        Ok(newest) => {
            return Ok(jobs::JobStepReport {
                outcome: jobs::JobStepOutcome::Stopped,
                job: newest,
            })
        }
        Err(NotebookError::Cancelled) => return Err(CoachError::Cancelled),
        Err(error) => {
            log::warn!("coach_job: the job could not be read: {error:?}");
            return Err(CoachError::Storage);
        }
    };
    let backend = coach.backend(CoachConnectionHandle(connection)).await?;
    let bridge: Arc<dyn personal_bridge::PersonalToolBridge> =
        Arc::new(personal_bridge::WindowToolBridge::new(
            app.clone(),
            window.to_owned(),
            id.clone(),
            Arc::clone(&coach.tool_requests),
        ));
    let state = state.clone();
    let workflow = async move {
        let _slot = slot;
        let mut analyst = engine.map(|engine| {
            EngineAnalyst::new(
                state.clone(),
                key,
                engine.engine,
                engine.engine_id,
                engine.uci_options,
                cancellation.clone(),
            )
            .in_background()
        });
        let report = jobs::run_step(
            jobs::StepRun {
                job: &job,
                turn_id: &id,
                backend: backend.as_ref(),
                notebook: &state.notebook,
                review_cache: &state.review_cache,
                material_files: &state.material_files,
                store: games,
                access: personal::native_lookup_access(&app, &id),
                bridge,
                engine: analyst
                    .as_mut()
                    .map(|analyst| (analyst as &mut dyn Analyst, &state.player_searches)),
                window: &job_window,
                cancellation: &cancellation,
                deadline: PERSONAL_TURN_DEADLINE,
                engine_wait: jobs::ENGINE_WAIT,
            },
            position,
        )
        .await;
        if let Some(analyst) = analyst {
            analyst.finish().await;
        }
        control.announce(&job);
        Ok(report)
    };
    crate::infra::operations::run_native_operation(operation, "coach_job_step", workflow)
        .await
        // The step itself broke; as a failure of the provider the job would try it for an hour.
        .map_err(|_| CoachError::Storage)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::credentials::MemoryCredentialStore;
    use crate::infra::path_authority::{DatabaseHandle, EngineHandle};
    use axum::{
        http::{header::AUTHORIZATION, HeaderMap, StatusCode},
        routing::get,
        Router,
    };
    use std::sync::Mutex;
    use std::time::Duration;
    use tauri::Manager;
    use tauri_specta::Event;

    /// The command answers only its own window's waiting call, by turn and call (step 18, G).
    #[tokio::test]
    async fn personal_tool_answer_delivers_the_window_answer_to_its_waiting_call() {
        use tauri::Manager;
        let (coach, _dir) = test_coach(true);
        let app = tauri::test::mock_app();
        let state = crate::StudioState::default();
        assert!(state.coach.set(coach).is_ok());
        crate::studio_state::manage_state(&app, state);
        let main = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let other = tauri::WebviewWindowBuilder::new(&app, "other", Default::default())
            .build()
            .unwrap();
        let requests = Arc::clone(&the_coach(&app.state::<crate::StudioState>()).tool_requests);
        let (call, receiver, _guard) = requests.register("main", "turn-1").unwrap();
        let ok = || personal_bridge::PersonalToolOutcome::Ok {
            text: "due 2".into(),
        };
        let answer = |turn: &str, call: &str, window: &tauri::WebviewWindow<_>| {
            personal_tool_answer(
                turn.to_owned(),
                call.to_owned(),
                ok(),
                window.clone(),
                app.state::<crate::StudioState>(),
            )
        };
        assert_eq!(
            answer("turn-1", &call, &other).await,
            Err(CoachError::InvalidInput)
        );
        assert_eq!(
            answer(&call, "turn-1", &main).await,
            Err(CoachError::InvalidInput)
        );
        assert_eq!(answer("turn-1", &call, &main).await, Ok(()));
        assert_eq!(receiver.await.unwrap(), ok());
    }

    fn test_coach(available: bool) -> (Coach, tempfile::TempDir) {
        let (credentials, directory) =
            CoachCredentials::for_test(Arc::new(MemoryCredentialStore::default()));
        (
            Coach::new(available, Arc::new(credentials)).unwrap(),
            directory,
        )
    }

    async fn local_connection(
        coach: &Coach,
        address: &str,
        key: Option<&str>,
    ) -> CoachConnectionHandle {
        coach
            .connections
            .save_api(ApiConnectionInput {
                handle: None,
                label: "Test".into(),
                address: address.into(),
                key: key.map(str::to_owned),
            })
            .await
            .unwrap()
            .connection
            .handle
    }

    #[test]
    fn release_and_dev_builds_have_the_coach_while_the_release_switch_is_on() {
        assert!(available_for("com.chessriddle.studio"));
        assert!(available_for("com.chessriddle.studio.dev"));
    }

    #[test]
    fn photo_store_errors_and_read_outcomes_map_to_closed_ipc_shapes() {
        assert_eq!(
            map_photo_store_error(PhotoStoreError::InvalidInput),
            CoachError::InvalidInput
        );
        assert_eq!(
            map_photo_store_error(PhotoStoreError::Cancelled),
            CoachError::Cancelled
        );
        assert_eq!(
            map_photo_store_error(PhotoStoreError::Storage),
            CoachError::PhotoStorage
        );
        assert_eq!(
            serde_json::to_value(CoachError::PhotoStorage).unwrap(),
            serde_json::json!("photoStorage")
        );
        assert_eq!(
            serde_json::to_value(StoredPhotoRead::Ok {
                data_url: "data:image/jpeg;base64,AAAA".into(),
            })
            .unwrap(),
            serde_json::json!({
                "status": "ok",
                "dataUrl": "data:image/jpeg;base64,AAAA",
            })
        );
        assert_eq!(
            serde_json::to_value(StoredPhotoRead::Missing).unwrap(),
            serde_json::json!({ "status": "missing" })
        );
        assert_eq!(
            serde_json::to_value(StoredPhotoRead::Unreadable).unwrap(),
            serde_json::json!({ "status": "unreadable" })
        );
    }

    #[tokio::test]
    async fn scoresheet_read_photos_claims_tickets_handles_accept_and_maps_errors() {
        let state = crate::StudioState::default();
        let ok_result = vec![StoredPhotoRead::Ok {
            data_url: "data:image/jpeg;base64,AAAA".into(),
        }];

        // 1. Valid prepared ticket claims and succeeds.
        let ticket = state.operations.prepare_read("main").unwrap();
        let expected = ok_result.clone();
        let result = read_scoresheet_photos_with(Some(ticket), &state, "main", move |_| async {
            Ok(expected)
        })
        .await;
        assert_eq!(result, Ok(ok_result.clone()));

        // 2. Absent ticket uses accept() and succeeds.
        let expected = ok_result.clone();
        let result =
            read_scoresheet_photos_with(None, &state, "main", move |_| async { Ok(expected) })
                .await;
        assert_eq!(result, Ok(ok_result));

        // 3. Unknown, foreign-window, and pre-claim cancelled tickets fail claim_read with
        //    Error::Conflict, which maps to CoachError::PhotoStorage (never misleading InvalidInput).
        assert_eq!(
            read_scoresheet_photos_with(Some("unknown".into()), &state, "main", |_| async {
                Ok(vec![])
            })
            .await,
            Err(CoachError::PhotoStorage)
        );
        let foreign = state.operations.prepare_read("other-window").unwrap();
        assert_eq!(
            read_scoresheet_photos_with(Some(foreign), &state, "main", |_| async { Ok(vec![]) })
                .await,
            Err(CoachError::PhotoStorage)
        );
        let cancelled = state.operations.prepare_read("main").unwrap();
        state.operations.cancel_read(&cancelled, "main").unwrap();
        assert_eq!(
            read_scoresheet_photos_with(Some(cancelled), &state, "main", |_| async { Ok(vec![]) })
                .await,
            Err(CoachError::PhotoStorage)
        );

        // 4. Store errors map to their closed CoachError variants.
        for (store_err, expected_err) in [
            (PhotoStoreError::InvalidInput, CoachError::InvalidInput),
            (PhotoStoreError::Cancelled, CoachError::Cancelled),
            (PhotoStoreError::Storage, CoachError::PhotoStorage),
        ] {
            assert_eq!(
                read_scoresheet_photos_with(None, &state, "main", move |_| async move {
                    Err(store_err)
                })
                .await,
                Err(expected_err)
            );
        }

        // 5. In-flight cancellation cancels the token and maps to CoachError::Cancelled.
        let in_flight = state.operations.prepare_read("main").unwrap();
        let cancel_ticket = in_flight.clone();
        let (started_tx, started_rx) = tokio::sync::oneshot::channel();
        let read_fut =
            read_scoresheet_photos_with(Some(in_flight), &state, "main", |token| async move {
                let _ = started_tx.send(());
                token.cancelled().await;
                Err(PhotoStoreError::Cancelled)
            });
        let cancel_fut = async {
            let _ = started_rx.await;
            state
                .operations
                .cancel_read(&cancel_ticket, "main")
                .unwrap();
        };
        let (read_res, ()) = tokio::join!(read_fut, cancel_fut);
        assert_eq!(read_res, Err(CoachError::Cancelled));

        // 6. Sealed/shutdown registry admission maps Conflict to PhotoStorage (not InvalidInput).
        let shutdown_state = crate::StudioState::default();
        shutdown_state
            .operations
            .seal_and_request_cancellation()
            .unwrap();
        assert_eq!(
            read_scoresheet_photos_with(None, &shutdown_state, "main", |_| async { Ok(vec![]) })
                .await,
            Err(CoachError::PhotoStorage)
        );

        // 7. Saturated operation registry maps Error::ResourceLimit to CoachError::Busy.
        let busy_state = crate::StudioState::default();
        let _held_leases: Vec<_> = (0..crate::infra::operations::MAX_ACCEPTED_OPERATIONS)
            .map(|i| busy_state.operations.accept(&format!("held-{i}")).unwrap())
            .collect();
        assert_eq!(
            read_scoresheet_photos_with(None, &busy_state, "main", |_| async { Ok(vec![]) }).await,
            Err(CoachError::Busy)
        );
    }

    #[tokio::test]
    async fn every_command_refuses_when_the_coach_is_off_or_not_initialized() {
        let handle = || CoachConnectionHandle(uuid::Uuid::new_v4().to_string());
        let input = || ApiConnectionInput {
            handle: None,
            label: "Local".into(),
            address: "http://localhost:11434/v1".into(),
            key: None,
        };
        for coach in [None, Some(test_coach(false))] {
            let app = tauri::test::mock_app();
            let state = crate::StudioState::default();
            let _directory = coach.map(|(coach, directory)| {
                assert!(state.coach.set(coach).is_ok());
                directory
            });
            crate::studio_state::manage_state(&app, state);

            assert_eq!(coach_available(app.state()).await, Ok(false));
            assert_eq!(
                coach_connection_handles(app.state()).await.unwrap_err(),
                CoachError::Unavailable
            );
            assert_eq!(
                coach_connections(app.state()).await.unwrap_err(),
                CoachError::Unavailable
            );
            assert_eq!(
                coach_save_api_connection(input(), app.state())
                    .await
                    .unwrap_err(),
                CoachError::Unavailable
            );
            assert_eq!(
                coach_remove_connection(handle(), app.state())
                    .await
                    .unwrap_err(),
                CoachError::Unavailable
            );
            assert_eq!(
                coach_models(handle(), app.state()).await.unwrap_err(),
                CoachError::Unavailable
            );
            // No browser is opened and no listener started for a Coach that is off.
            let no_browser: BrowserOpener = Arc::new(|_| panic!("the Coach is off"));
            let state = app.state::<crate::StudioState>();
            assert_eq!(
                start_chatgpt_sign_in("attempt", &state, "main", no_browser.clone())
                    .await
                    .unwrap_err(),
                CoachError::Unavailable
            );
            assert_eq!(
                begin_grok_sign_in("attempt".into(), &state, "main", no_browser.clone())
                    .await
                    .unwrap_err(),
                CoachError::Unavailable
            );
            assert_eq!(
                coach_finish_grok_sign_in("attempt".into(), app.state())
                    .await
                    .unwrap_err(),
                CoachError::Unavailable
            );
            assert_eq!(
                open_usage(&state, &no_browser).unwrap_err(),
                CoachError::Unavailable
            );
            assert_eq!(
                scoresheet_photo::paste_picture(&state).await.unwrap_err(),
                CoachError::Unavailable
            );
            let ticket = state.operations.prepare_read("main").unwrap();
            assert_eq!(
                picture_position::read_position(
                    PositionReadInput {
                        connection: handle(),
                        model: "m".into(),
                        effort: None,
                        picture: picture_position::tests::picture(),
                        side_to_move: None,
                    },
                    Some(ticket),
                    &state,
                    "main",
                )
                .await
                .unwrap_err(),
                CoachError::Unavailable
            );
        }
    }

    /// A Coach whose sign-ins talk to the provider double.
    fn signed_in_coach(
        provider: &crate::coach::chatgpt::tests::Provider,
    ) -> (
        crate::StudioState,
        Arc<test_server::FaultyStore>,
        tempfile::TempDir,
    ) {
        let store = Arc::new(test_server::FaultyStore::default());
        let (credentials, directory) = CoachCredentials::for_test(store.clone());
        let coach = Coach::with_providers(
            true,
            Arc::new(credentials),
            HttpClients::new().unwrap(),
            provider.chatgpt(Duration::from_secs(30)),
            crate::coach::grok::tests::grok(&provider.server),
        );
        let state = crate::StudioState::default();
        assert!(state.coach.set(coach).is_ok());
        (state, store, directory)
    }

    fn the_coach(state: &crate::StudioState) -> &Coach {
        coach(state).unwrap()
    }

    fn api_calls(provider: &crate::coach::chatgpt::tests::Provider) -> Vec<(&'static str, String)> {
        provider.api_calls.lock().unwrap().clone()
    }

    fn edited(handle: &CoachConnectionHandle, label: &str, address: &str) -> ApiConnectionInput {
        ApiConnectionInput {
            handle: Some(handle.clone()),
            label: label.into(),
            address: address.into(),
            key: Some("sk-new".into()),
        }
    }

    /// A turn's commit: the question "q" answered with "a".
    fn one_exchange() -> conversation::TurnResult {
        conversation::TurnResult::Committed(Box::new(conversation::TurnCommit {
            exchange: conversation::Exchange {
                question: "q".into(),
                lookups: None,
                body: "briefing + q".into(),
                answer: "a".into(),
            },
            seed: Vec::new(),
            lookups: None,
            blocks: vec![(conversation::Block::Briefing, "briefing".into())],
        }))
    }

    /// Commits one exchange of `connection` to the conversation.
    fn commit_exchange(coach: &Coach, conversation: &str, connection: &CoachConnectionHandle) {
        let start = coach.conversations.begin(conversation, connection, &[]);
        coach.conversations.finish(&start, one_exchange());
    }

    #[tokio::test]
    async fn an_edit_to_another_origin_replaces_the_connection_and_drops_what_was_held_for_it() {
        const CONVERSATION: &str = "00000000-0000-4000-8000-000000000001";
        let (coach, _directory) = test_coach(true);
        let old = local_connection(&coach, "http://localhost:11434/v1", None).await;
        // As many as the user may add: the move needs no free place.
        for _ in 1..connections::MAX_CONNECTIONS {
            local_connection(&coach, "http://localhost:1/v1", None).await;
        }
        commit_exchange(&coach, CONVERSATION, &old);

        // A new name and another path on the same origin are the same provider.
        let same = coach
            .save_api(edited(&old, "Renamed", "http://localhost:11434/v2"))
            .await
            .unwrap();
        assert_eq!(same.connection.handle, old);
        assert_eq!(coach.conversations.conversations(), 1);

        let moved = coach
            .save_api(edited(&old, "Renamed", "https://openrouter.ai/api/v1"))
            .await
            .unwrap();
        assert_ne!(moved.connection.handle, old);
        assert!(!moved.durability_uncertain);
        let handles = coach.connections.handles().await.unwrap();
        assert_eq!(handles.len(), connections::MAX_CONNECTIONS);
        assert!(handles.contains(&moved.connection.handle));
        assert!(!handles.contains(&old));
        assert_eq!(coach.conversations.conversations(), 0);
    }

    #[tokio::test]
    async fn a_move_stands_when_the_old_connection_cannot_be_removed_or_only_uncertainly() {
        use crate::credentials::recording_persistence::RecordingPersistence;
        const CONVERSATION: &str = "00000000-0000-4000-8000-000000000001";
        for old_stays in [true, false] {
            let registry = Arc::new(RecordingPersistence::default());
            let (credentials, _directory) = CoachCredentials::for_test_recorded(
                Arc::new(MemoryCredentialStore::default()),
                registry.clone(),
            );
            let coach = Coach::new(true, Arc::new(credentials)).unwrap();
            let old = local_connection(&coach, "http://localhost:11434/v1", None).await;
            commit_exchange(&coach, CONVERSATION, &old);

            // Storing the new connection takes two registry writes; the third is the removal's.
            let removal = registry.writes() + 3;
            if old_stays {
                registry.fail_on(removal);
            } else {
                registry.return_uncertain_on(removal);
            }
            let moved = coach
                .save_api(edited(&old, "Moved", "https://openrouter.ai/api/v1"))
                .await
                .unwrap();

            assert_ne!(moved.connection.handle, old);
            assert_eq!(moved.durability_uncertain, !old_stays);
            let handles = coach.connections.handles().await.unwrap();
            assert!(handles.contains(&moved.connection.handle));
            assert_eq!(handles.contains(&old), old_stays);
            assert_eq!(coach.conversations.conversations(), 0);
        }
    }

    #[tokio::test]
    async fn a_moved_connection_without_a_keyring_entry_is_replaced_and_its_conversations_go() {
        const CONVERSATION: &str = "00000000-0000-4000-8000-000000000001";
        let store = Arc::new(MemoryCredentialStore::default());
        let (credentials, _directory) = CoachCredentials::for_test(store.clone());
        let coach = Coach::new(true, Arc::new(credentials)).unwrap();
        let old = local_connection(&coach, "http://localhost:11434/v1", None).await;
        commit_exchange(&coach, CONVERSATION, &old);
        crate::credentials::CredentialStore::delete(
            store.as_ref(),
            &format!("coach-connection:{}", old.0),
        )
        .unwrap();

        // Storing the new one already drops the old one, so there is nothing left to remove.
        let moved = coach
            .save_api(edited(&old, "Entered again", "http://localhost:11434/v1"))
            .await
            .unwrap();
        assert_ne!(moved.connection.handle, old);
        assert_eq!(
            coach.connections.handles().await.unwrap(),
            [moved.connection.handle]
        );
        assert_eq!(coach.conversations.conversations(), 0);
    }

    #[tokio::test]
    async fn removing_a_connection_drops_its_conversations_and_a_running_turn_commits_nothing() {
        let (coach, _dir) = test_coach(true);
        let removed = local_connection(&coach, "http://127.0.0.1:9/v1", Some("sk-a")).await;
        let kept = local_connection(&coach, "http://127.0.0.1:9/v1", Some("sk-b")).await;
        let id = |n: u8| format!("00000000-0000-4000-8000-00000000000{n}");
        let store = &coach.conversations;
        commit_exchange(&coach, &id(1), &removed);
        commit_exchange(&coach, &id(2), &kept);
        // A turn of the connection is running while it is removed.
        let running = store.begin(&id(3), &removed, &[]);
        coach.remove(removed.clone()).await.unwrap();
        store.finish(&running, one_exchange());

        let history = [
            Message::User("q".into()),
            Message::Assistant {
                text: "a".into(),
                tool_calls: Vec::new(),
                extra: serde_json::Map::new(),
            },
        ];
        assert_eq!(store.conversations(), 1);
        assert!(store
            .begin(&id(1), &removed, &history)
            .transcript()
            .is_none());
        assert!(store
            .begin(&id(3), &removed, &history)
            .transcript()
            .is_none());
        assert!(store.begin(&id(2), &kept, &history).transcript().is_some());
    }

    /// A Coach with a signed-in ChatGPT connection to `provider`, and that connection's handle.
    async fn chatgpt_connection(
        provider: &crate::coach::chatgpt::tests::Provider,
    ) -> (
        crate::StudioState,
        Arc<test_server::FaultyStore>,
        tempfile::TempDir,
        CoachConnectionHandle,
    ) {
        let (state, store, directory) = signed_in_coach(provider);
        let saved = start_chatgpt_sign_in(
            "attempt-1",
            &state,
            "main",
            provider.approving_browser(1, "oaiapp_issued"),
        )
        .await
        .unwrap();
        let handle = saved.connection.handle.clone();
        (state, store, directory, handle)
    }

    /// One round with the conversation's cache key `key`, on a backend built afresh for
    /// `handle` as every turn builds its own; its answer.
    async fn keyed_round(
        coach: &Coach,
        handle: &CoachConnectionHandle,
        system: &str,
        key: &str,
    ) -> String {
        coach
            .backend(handle.clone())
            .await
            .unwrap()
            .round(
                backend::RoundRequest {
                    model: "gpt-plan",
                    effort: None,
                    system,
                    messages: &[Message::User("Plan?".into())],
                    tools: &tools::specs_with_game_moves(false),
                    namespace: turn::tests::TEST_TOOL_NAMESPACE,
                    cache_key: Some(key),
                },
                &mut |_| {},
                &CancellationToken::new(),
            )
            .await
            .unwrap()
            .text
    }

    #[tokio::test]
    async fn a_refused_cache_key_is_not_sent_again_by_any_later_backend_of_the_chatgpt_route() {
        let provider = crate::coach::chatgpt::tests::Provider::start();
        let (state, _store, _directory, handle) = chatgpt_connection(&provider).await;
        let coach = the_coach(&state);
        let key = personal::conversation_cache_key(personal::tests::TEST_CONVERSATION);
        let bodies = || provider.responses_bodies.lock().unwrap().clone();

        // Accepted: every turn's backend sends the key.
        assert_eq!(keyed_round(coach, &handle, "", &key).await, "Ok.");
        assert_eq!(bodies()[0]["prompt_cache_key"], key.as_str());
        // Refused once: that round is repeated without it ...
        provider
            .refuse_cache_key
            .store(true, std::sync::atomic::Ordering::SeqCst);
        assert_eq!(keyed_round(coach, &handle, "", &key).await, "Ok.");
        assert_eq!(bodies()[1]["prompt_cache_key"], key.as_str());
        assert!(bodies()[2].get("prompt_cache_key").is_none());
        // ... and the next turn's backend, built afresh, does not send it at all.
        assert_eq!(keyed_round(coach, &handle, "", &key).await, "Ok.");
        assert_eq!(bodies().len(), 4);
        assert!(bodies()[3].get("prompt_cache_key").is_none());
    }

    #[tokio::test]
    async fn a_refused_request_shape_is_not_sent_again_by_any_later_backend_of_the_chatgpt_route() {
        let provider = crate::coach::chatgpt::tests::Provider::start();
        let (state, _store, _directory, handle) = chatgpt_connection(&provider).await;
        let coach = the_coach(&state);
        let key = personal::conversation_cache_key(personal::tests::TEST_CONVERSATION);
        let bodies = || provider.responses_bodies.lock().unwrap().clone();
        let ids = || provider.responses_ids.lock().unwrap().clone();
        let shaped = |n: usize| {
            let (body, ids) = (&bodies()[n], &ids()[n]);
            let developer = body["input"][0]
                == serde_json::json!({
                    "role": "developer", "content": "Coach rules.",
                });
            assert_eq!(developer, body.get("instructions").is_none(), "{body}");
            assert_eq!(developer, ids.0.is_some() && ids.1.is_some(), "{ids:?}");
            assert_eq!(body["prompt_cache_key"], key.as_str());
            developer
        };
        let capture = crate::error::LogCaptureScope::start();

        // Accepted: every turn's backend sends the shape.
        assert_eq!(
            keyed_round(coach, &handle, "Coach rules.", &key).await,
            "Ok."
        );
        assert!(shaped(0));
        // Refused once: that round is answered in today's shape ...
        provider
            .refuse_developer
            .store(true, std::sync::atomic::Ordering::SeqCst);
        assert_eq!(
            keyed_round(coach, &handle, "Coach rules.", &key).await,
            "Ok."
        );
        assert!(shaped(1));
        assert!(!shaped(2));
        assert_eq!(bodies()[2]["instructions"], "Coach rules.");
        // ... and the next turn's backend, built afresh, sends today's shape at once.
        assert_eq!(
            keyed_round(coach, &handle, "Coach rules.", &key).await,
            "Ok."
        );
        assert_eq!(bodies().len(), 4);
        assert!(!shaped(3));
        let lines: Vec<String> = capture
            .messages()
            .into_iter()
            .filter(|message| message.contains("refused the cached request shape"))
            .collect();
        assert_eq!(lines.len(), 1, "{lines:?}");
    }

    #[tokio::test]
    async fn a_chatgpt_connection_lists_its_models_and_answers_with_the_tokens_of_its_sign_in() {
        let provider = crate::coach::chatgpt::tests::Provider::start();
        let (state, _store, _directory) = signed_in_coach(&provider);
        let saved = start_chatgpt_sign_in(
            "attempt-1",
            &state,
            "main",
            provider.approving_browser(1, "oaiapp_issued"),
        )
        .await
        .unwrap();
        let handle = saved.connection.handle.clone();
        let coach = the_coach(&state);
        assert!(state.sign_ins.is_idle());
        assert_eq!(
            coach.connections.list().await.unwrap(),
            std::slice::from_ref(&saved.connection)
        );

        // The model list: the provider's listed models, asked with the sign-in's own token.
        let list = coach.models(handle.clone()).await.unwrap();
        assert_eq!(list.models.len(), 1);
        assert_eq!(
            (list.models[0].id.as_str(), list.models[0].name.as_str()),
            ("gpt-plan", "GPT Plan")
        );
        // A round goes to the Responses endpoint with the same token.
        let backend = coach.backend(handle.clone()).await.unwrap();
        let round = backend
            .round(
                backend::RoundRequest {
                    model: "gpt-plan",
                    effort: None,
                    system: "",
                    messages: &[Message::User("Plan?".into())],
                    tools: &tools::specs_with_game_moves(false),
                    namespace: turn::tests::TEST_TOOL_NAMESPACE,
                    cache_key: None,
                },
                &mut |_| {},
                &CancellationToken::new(),
            )
            .await
            .unwrap();
        assert_eq!(round.text, "Ok.");
        assert_eq!(
            api_calls(&provider),
            [
                ("models", "Bearer access-1".to_owned()),
                ("responses", "Bearer access-1".to_owned())
            ]
        );
        // Nothing was exchanged after the sign-in itself.
        assert_eq!(provider.forms.lock().unwrap().len(), 1);

        // A token the API refuses is replaced once, and the rotation is stored.
        provider.refused.lock().unwrap().push("access-1".into());
        provider.answer(
            StatusCode::OK,
            crate::coach::chatgpt::tests::tokens(2, None, ""),
        );
        assert_eq!(coach.models(handle.clone()).await.unwrap().models.len(), 1);
        assert_eq!(
            api_calls(&provider)[2..],
            [
                ("models", "Bearer access-1".to_owned()),
                ("models", "Bearer access-2".to_owned())
            ]
        );
        let (_, secret) = coach.connections.chatgpt().await.unwrap().unwrap();
        assert_eq!(secret.refresh_token.as_deref(), Some("refresh-2"));

        // Once the provider has ended the session there is no backend to ask, only a new sign-in.
        coach
            .connections
            .set_refresh_token(handle.clone(), None)
            .await
            .unwrap();
        assert_eq!(
            coach.backend(handle).await.err(),
            Some(CoachError::SignInAgain)
        );
    }

    #[tokio::test]
    async fn a_grok_sign_in_runs_through_its_two_commands_and_answers_with_its_tokens() {
        let provider = crate::coach::chatgpt::tests::Provider::start();
        let (state, store, _directory) = signed_in_coach(&provider);
        let app = tauri::test::mock_app();
        crate::studio_state::manage_state(&app, state.clone());
        let (opening, mut opened) = tokio::sync::mpsc::unbounded_channel::<String>();
        let opener: BrowserOpener = Arc::new(move |url: &str| {
            let _ = opening.send(url.to_owned());
            Ok(())
        });

        // The user never approves: the cancel command ends the wait, and nothing is stored.
        provider.answer(
            StatusCode::BAD_REQUEST,
            serde_json::json!({ "error": "authorization_pending" }),
        );
        let code = begin_grok_sign_in("grok-1".into(), &state, "main", opener.clone())
            .await
            .unwrap();
        assert_eq!(code.user_code, "WXYZ-9876");
        assert_eq!(code.verification_url, provider.server.url("/activate"));
        // The code is handed out first and the page opened after it, so a slow browser cannot
        // hold the dialog back: the page is waited for here, not expected to be open already.
        let page = tokio::time::timeout(Duration::from_secs(10), opened.recv())
            .await
            .expect("the sign-in page is opened");
        assert_eq!(page, Some(provider.server.url("/activate")));
        app.state::<crate::StudioState>().sign_ins.cancel("grok-1");
        assert_eq!(
            coach_finish_grok_sign_in("grok-1".into(), app.state())
                .await
                .unwrap_err(),
            CoachError::Cancelled
        );
        let coach = the_coach(&state);
        assert!(coach.connections.list().await.unwrap().is_empty());

        // The user approves: the second command returns the connection.
        provider.answer(
            StatusCode::OK,
            crate::coach::chatgpt::tests::tokens(1, None, ""),
        );
        begin_grok_sign_in("grok-2".into(), &state, "main", opener)
            .await
            .unwrap();
        let saved = coach_finish_grok_sign_in("grok-2".into(), app.state())
            .await
            .unwrap();
        assert_eq!(saved.connection.kind, connections::ConnectionKind::Grok);
        assert_eq!(saved.connection.label, "Grok");
        let handle = saved.connection.handle.clone();
        assert_eq!(
            coach.connections.list().await.unwrap(),
            std::slice::from_ref(&saved.connection)
        );

        // Its models and its rounds are asked with the token of the sign-in.
        provider.api_calls.lock().unwrap().clear();
        let exchanges = provider.forms.lock().unwrap().len();
        assert_eq!(coach.models(handle.clone()).await.unwrap().models.len(), 1);
        let backend = coach.backend(handle.clone()).await.unwrap();
        let round = backend
            .round(
                backend::RoundRequest {
                    model: "grok-plan",
                    effort: None,
                    system: "",
                    messages: &[Message::User("Plan?".into())],
                    tools: &tools::specs_with_game_moves(false),
                    namespace: turn::tests::TEST_TOOL_NAMESPACE,
                    cache_key: None,
                },
                &mut |_| {},
                &CancellationToken::new(),
            )
            .await
            .unwrap();
        assert_eq!(round.text, "Ok.");
        assert_eq!(
            api_calls(&provider),
            [
                ("models", "Bearer access-1".to_owned()),
                ("responses", "Bearer access-1".to_owned())
            ]
        );
        assert_eq!(provider.forms.lock().unwrap().len(), exchanges);

        // Removal: gone here first, then withdrawn at the endpoint the provider names.
        let removed = coach.remove(handle.clone()).await.unwrap();
        assert!(!removed.revocation_pending);
        assert!(crate::credentials::CredentialStore::get(
            store.as_ref(),
            &format!("coach-connection:{}", handle.0)
        )
        .unwrap()
        .is_none());
        let revocations = provider.revocations.lock().unwrap().clone();
        assert_eq!(revocations.len(), 1);
        assert_eq!(revocations[0]["token"], "refresh-1");
        assert_eq!(revocations[0]["client_id"], grok::CLIENT_ID);
        assert_eq!(
            coach.accounts.bearer(handle).await.err(),
            Some(CoachError::NotFound)
        );
    }

    #[tokio::test]
    async fn removing_a_sign_in_deletes_it_here_first_and_says_whether_the_provider_confirmed() {
        for (revoke_status, pending) in [
            (StatusCode::OK, false),
            (StatusCode::INTERNAL_SERVER_ERROR, true),
        ] {
            let provider = crate::coach::chatgpt::tests::Provider::start();
            let (state, store, _directory) = signed_in_coach(&provider);
            let saved = start_chatgpt_sign_in(
                "attempt-1",
                &state,
                "main",
                provider.approving_browser(1, "oaiapp_issued"),
            )
            .await
            .unwrap();
            let handle = saved.connection.handle;
            *provider.revoke_status.lock().unwrap() = revoke_status;
            let coach = the_coach(&state);
            let removed = coach.remove(handle.clone()).await.unwrap();
            assert_eq!(removed.revocation_pending, pending);
            // Gone here whatever the provider said, with its keyring entry.
            assert!(coach.connections.list().await.unwrap().is_empty());
            assert!(crate::credentials::CredentialStore::get(
                store.as_ref(),
                &format!("coach-connection:{}", handle.0)
            )
            .unwrap()
            .is_none());
            // The provider was asked once, with the token that is no longer stored anywhere.
            let revocations = provider.revocations.lock().unwrap().clone();
            assert_eq!(revocations.len(), 1);
            assert_eq!(revocations[0]["token"], "refresh-1");
            assert_eq!(revocations[0]["client_id"], "oaiapp_issued");
            // The token owner dropped the session with it.
            assert_eq!(
                coach.accounts.bearer(handle.clone()).await.err(),
                Some(CoachError::NotFound)
            );
            assert_eq!(coach.remove(handle).await.err(), Some(CoachError::NotFound));
        }
    }

    #[tokio::test]
    async fn a_removal_does_not_depend_on_a_readable_keyring() {
        use std::sync::atomic::Ordering;
        let provider = crate::coach::chatgpt::tests::Provider::start();
        let (state, store, _directory) = signed_in_coach(&provider);
        let coach = the_coach(&state);

        // A sign-in whose tokens the owner holds: removed while the keyring does not answer.
        let saved = start_chatgpt_sign_in(
            "attempt-1",
            &state,
            "main",
            provider.approving_browser(1, "oaiapp_issued"),
        )
        .await
        .unwrap();
        let handle = saved.connection.handle;
        // The provider rotated since, and the new token never reached the keyring.
        provider.refused.lock().unwrap().push("access-1".into());
        provider.answer(
            StatusCode::OK,
            crate::coach::chatgpt::tests::tokens(2, None, ""),
        );
        store.refuse_writes.store(true, Ordering::SeqCst);
        coach.models(handle.clone()).await.unwrap();
        store.silent.store(true, Ordering::SeqCst);
        let removed = coach.remove(handle.clone()).await.unwrap();
        store.refuse_writes.store(false, Ordering::SeqCst);
        // Withdrawn with the token in memory, the newest one; the stored one is spent.
        assert!(!removed.revocation_pending);
        let revocations = provider.revocations.lock().unwrap().clone();
        assert_eq!(revocations.len(), 1);
        assert_eq!(revocations[0]["token"], "refresh-2");
        assert_eq!(revocations[0]["client_id"], "oaiapp_issued");
        store.silent.store(false, Ordering::SeqCst);
        // Nothing of the sign-in is left in memory.
        assert!(coach
            .accounts
            .forget(handle.clone())
            .await
            .unwrap()
            .is_none());
        assert_eq!(
            coach.accounts.bearer(handle).await.err(),
            Some(CoachError::NotFound)
        );
        assert!(coach.connections.list().await.unwrap().is_empty());

        // A connection of which nothing could be read and nothing is held: it is removed, and
        // the result does not claim that there was nothing to withdraw at a provider.
        let unknown = local_connection(coach, "http://localhost:11434/v1", None).await;
        store.silent.store(true, Ordering::SeqCst);
        let removed = coach.remove(unknown).await.unwrap();
        assert!(removed.revocation_pending);
        assert_eq!(provider.revocations.lock().unwrap().len(), 1);
        store.silent.store(false, Ordering::SeqCst);
        assert!(coach.connections.list().await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn an_api_connection_is_removed_without_asking_any_provider() {
        let provider = crate::coach::chatgpt::tests::Provider::start();
        let (state, _store, _directory) = signed_in_coach(&provider);
        let coach = the_coach(&state);
        let handle = local_connection(coach, "http://localhost:11434/v1", Some("sk-local")).await;
        let removed = coach.remove(handle).await.unwrap();
        assert!(!removed.revocation_pending);
        assert!(provider.revocations.lock().unwrap().is_empty());
    }

    /// Starts a sign-in whose user never comes back from the browser; resolves once the browser
    /// was opened.
    async fn waiting_sign_in(
        state: &crate::StudioState,
        attempt: &'static str,
        window: &'static str,
    ) -> (
        tokio::task::JoinHandle<Result<ConnectionSaved, CoachError>>,
        String,
    ) {
        let (opened, redirect) = tokio::sync::oneshot::channel();
        let opened = Mutex::new(Some(opened));
        let opener: BrowserOpener = Arc::new(move |url: &str| {
            let url = url::Url::parse(url).unwrap();
            let redirect = url
                .query_pairs()
                .find(|(name, _)| name == "redirect_uri")
                .map(|(_, value)| value.into_owned())
                .unwrap();
            if let Some(opened) = opened.lock().unwrap().take() {
                let _ = opened.send(redirect);
            }
            Ok(())
        });
        let state = state.clone();
        let running =
            tokio::spawn(
                async move { start_chatgpt_sign_in(attempt, &state, window, opener).await },
            );
        (running, redirect.await.expect("the browser is opened"))
    }

    async fn ended(
        running: tokio::task::JoinHandle<Result<ConnectionSaved, CoachError>>,
    ) -> Option<CoachError> {
        tokio::time::timeout(Duration::from_secs(5), running)
            .await
            .expect("the sign-in ends")
            .unwrap()
            .err()
    }

    async fn listener_is_closed(redirect: &str) -> bool {
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        http.get(redirect).send().await.is_err()
    }

    #[tokio::test]
    async fn every_way_a_sign_in_can_be_ended_closes_its_listener_and_leaves_no_connection() {
        use crate::infra::sign_in_attempts::cancel_sign_in;
        let provider = crate::coach::chatgpt::tests::Provider::start();
        let (state, _store, _directory) = signed_in_coach(&provider);
        let app = tauri::test::mock_app();
        crate::studio_state::manage_state(&app, state.clone());

        // The user's cancel, by the attempt's id; another id ends nothing.
        let (running, redirect) = waiting_sign_in(&state, "by-id", "main").await;
        cancel_sign_in("another".into(), app.state()).unwrap();
        assert!(!state.sign_ins.is_idle());
        cancel_sign_in("by-id".into(), app.state()).unwrap();
        assert_eq!(ended(running).await, Some(CoachError::Cancelled));
        assert!(listener_is_closed(&redirect).await);

        // The end of its window, or of that window's document; another window ends nothing.
        let (running, redirect) = waiting_sign_in(&state, "by-window", "main").await;
        state.sign_ins.cancel_window("report");
        assert!(!state.sign_ins.is_idle());
        state.sign_ins.cancel_window("main");
        assert_eq!(ended(running).await, Some(CoachError::Cancelled));
        assert!(listener_is_closed(&redirect).await);

        // A new attempt ends the one before it, then runs itself.
        let (first, first_redirect) = waiting_sign_in(&state, "first", "main").await;
        let (second, second_redirect) = waiting_sign_in(&state, "second", "main").await;
        assert_eq!(ended(first).await, Some(CoachError::Cancelled));
        assert!(listener_is_closed(&first_redirect).await);

        // The application's exit ends what still runs and returns when it is over.
        tokio::time::timeout(Duration::from_secs(5), state.sign_ins.shutdown())
            .await
            .expect("shutdown does not wait for a browser");
        assert!(state.sign_ins.is_idle());
        assert_eq!(ended(second).await, Some(CoachError::Cancelled));
        assert!(listener_is_closed(&second_redirect).await);

        assert!(the_coach(&state)
            .connections
            .list()
            .await
            .unwrap()
            .is_empty());
        assert!(provider.forms.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn an_available_coach_answers_its_commands() {
        let (coach, _directory) = test_coach(true);
        let app = tauri::test::mock_app();
        let state = crate::StudioState::default();
        assert!(state.coach.set(coach).is_ok());
        crate::studio_state::manage_state(&app, state);

        assert_eq!(coach_available(app.state()).await, Ok(true));
        assert_eq!(coach_connections(app.state()).await, Ok(vec![]));
    }

    #[tokio::test]
    async fn the_model_list_is_loaded_with_the_stored_key() {
        let seen = Arc::new(Mutex::new(Vec::<Option<String>>::new()));
        let recorded = seen.clone();
        let server = test_server::serve(Router::new().route(
            "/v1/models",
            get(move |headers: HeaderMap| {
                let recorded = recorded.clone();
                async move {
                    recorded.lock().unwrap().push(
                        headers
                            .get(AUTHORIZATION)
                            .and_then(|value| value.to_str().ok())
                            .map(str::to_owned),
                    );
                    r#"{"data":[{"id":"local-model"}]}"#
                }
            }),
        ));
        let (coach, _directory) = test_coach(true);

        let with_key = local_connection(&coach, &server.url("/v1"), Some("sk-local")).await;
        let list = coach.models(with_key).await.unwrap();
        assert_eq!(list.models.len(), 1);
        assert_eq!(list.models[0].id, "local-model");

        let without_key = local_connection(&coach, &server.url("/v1/"), None).await;
        coach.models(without_key).await.unwrap();

        assert_eq!(
            *seen.lock().unwrap(),
            vec![Some("Bearer sk-local".to_owned()), None]
        );
    }

    #[tokio::test]
    async fn model_list_failures_are_typed_and_never_an_empty_list() {
        let oversized = "x".repeat(MAX_MODEL_LIST_BYTES + 1);
        let server = test_server::serve(
            Router::new()
                .route(
                    "/rejected/models",
                    get(|| async { StatusCode::UNAUTHORIZED }),
                )
                .route("/forbidden/models", get(|| async { StatusCode::FORBIDDEN }))
                // Gemini's answer to a wrong key, as observed: 400 with the reason in words.
                .route(
                    "/wrongkey/models",
                    get(|| async {
                        (
                            StatusCode::BAD_REQUEST,
                            r#"{"error":{"code":400,"message":"Please pass a valid API key","status":"INVALID_ARGUMENT"}}"#,
                        )
                    }),
                )
                .route(
                    "/badrequest/models",
                    get(|| async { (StatusCode::BAD_REQUEST, r#"{"error":{"message":"bad"}}"#) }),
                )
                .route(
                    "/limited/models",
                    get(|| async { StatusCode::TOO_MANY_REQUESTS }),
                )
                .route(
                    "/broken/models",
                    get(|| async { StatusCode::INTERNAL_SERVER_ERROR }),
                )
                .route(
                    "/gateway/models",
                    get(|| async { StatusCode::GATEWAY_TIMEOUT }),
                )
                .route(
                    "/overloaded/models",
                    get(|| async { StatusCode::SERVICE_UNAVAILABLE }),
                )
                .route(
                    "/overloaded529/models",
                    get(|| async { StatusCode::from_u16(529).unwrap() }),
                )
                .route(
                    "/html/models",
                    get(|| async { "<html>not a model list</html>" }),
                )
                .route("/huge/models", get(move || async move { oversized })),
        );
        let (coach, _directory) = test_coach(true);
        for (path, expected) in [
            ("/rejected", CoachError::KeyRejected),
            ("/forbidden", CoachError::KeyRejected),
            ("/wrongkey", CoachError::KeyRejected),
            ("/badrequest", CoachError::ProviderFailure),
            ("/limited", CoachError::RateLimited),
            ("/broken", CoachError::ProviderFailure),
            ("/gateway", CoachError::ProviderTimeout),
            ("/overloaded", CoachError::ProviderOverloaded),
            ("/overloaded529", CoachError::ProviderOverloaded),
            ("/missing", CoachError::ProviderFailure),
            ("/html", CoachError::ProviderFailure),
            ("/huge", CoachError::ProviderFailure),
        ] {
            let handle = local_connection(&coach, &server.url(path), Some("sk")).await;
            assert_eq!(coach.models(handle).await.unwrap_err(), expected, "{path}");
        }

        let closed = format!("{}/v1", test_server::UNREACHABLE_ORIGIN);
        let handle = local_connection(&coach, &closed, None).await;
        assert_eq!(coach.models(handle).await.unwrap_err(), CoachError::Network);

        let unknown = CoachConnectionHandle(uuid::Uuid::new_v4().to_string());
        assert_eq!(
            coach.models(unknown).await.unwrap_err(),
            CoachError::NotFound
        );
    }

    const START: &str = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

    #[test]
    fn a_tab_runs_one_turn_and_four_run_overall() {
        let slots = Arc::new(TurnSlots::default());
        let first = slots.take("main", "tab-0").unwrap();
        assert_eq!(slots.take("main", "tab-0").err(), Some(CoachError::Busy));
        // The same tab id in another window is another tab.
        let other_window = slots.take("second", "tab-0").unwrap();
        let more: Vec<_> = (1..MAX_TURNS - 1)
            .map(|index| slots.take("main", &format!("tab-{index}")).unwrap())
            .collect();
        assert_eq!(slots.take("main", "tab-9").err(), Some(CoachError::Busy));
        drop(first);
        // A finished turn frees its place for the tab and for the total.
        let again = slots.take("main", "tab-0").unwrap();
        drop((other_window, more, again));
        assert!(slots.0.lock().unwrap().is_empty());
    }

    #[test]
    fn history_keeps_the_newest_messages_that_fit() {
        let message = |role, text: String| personal::PersonalHistoryMessage {
            role,
            text,
            pictures: None,
            stopped: None,
            failed: None,
        };
        let many: Vec<_> = (0..MAX_HISTORY_MESSAGES + 5)
            .map(|index| {
                message(
                    personal::PersonalHistoryRole::User,
                    format!("question {index}"),
                )
            })
            .collect();
        let kept = bounded_history(many);
        assert_eq!(kept.len(), MAX_HISTORY_MESSAGES);
        assert_eq!(kept[0], Message::User("question 5".into()));
        assert_eq!(
            kept.last(),
            Some(&Message::User(format!(
                "question {}",
                MAX_HISTORY_MESSAGES + 4
            )))
        );

        let big = "x".repeat(MAX_HISTORY_BYTES / 2);
        let kept = bounded_history(vec![
            message(personal::PersonalHistoryRole::User, big.clone()),
            message(personal::PersonalHistoryRole::Assistant, big.clone()),
            message(personal::PersonalHistoryRole::User, "newest".into()),
        ]);
        assert_eq!(kept.len(), 2, "the oldest message no longer fits");
        assert!(matches!(&kept[0], Message::Assistant { text, .. } if *text == big));
        assert_eq!(kept[1], Message::User("newest".into()));
        // Step 19, C: two 32,000-character questions in two-byte characters with long answers
        // are all kept.
        let question = "ü".repeat(32_000);
        let answer = "a".repeat(16 * 1024);
        let kept = bounded_history(vec![
            message(personal::PersonalHistoryRole::User, question.clone()),
            message(personal::PersonalHistoryRole::Assistant, answer.clone()),
            message(personal::PersonalHistoryRole::User, question.clone()),
            message(personal::PersonalHistoryRole::Assistant, answer.clone()),
        ]);
        assert_eq!(kept.len(), 4);
    }

    #[tokio::test]
    async fn coach_connection_handles_reads_registry_without_keyring_and_reports_storage_error() {
        use crate::credentials::CredentialStore;
        use std::sync::atomic::{AtomicUsize, Ordering};

        /// Allows storing a connection into the registry, but fails every keyring read.
        struct NoKeyringReads {
            reads: AtomicUsize,
        }

        impl CredentialStore for NoKeyringReads {
            fn set(&self, _key: &str, _secret: &str) -> Result<(), crate::error::Error> {
                Ok(())
            }

            fn get(&self, _key: &str) -> Result<Option<String>, crate::error::Error> {
                self.reads.fetch_add(1, Ordering::SeqCst);
                Err(crate::error::Error::CredentialFailure(
                    "keyring read must not happen".into(),
                ))
            }

            fn delete(&self, _key: &str) -> Result<(), crate::error::Error> {
                Ok(())
            }
        }

        let store = Arc::new(NoKeyringReads {
            reads: AtomicUsize::new(0),
        });
        let (credentials, _dir) = CoachCredentials::for_test(store.clone());
        let coach = Coach::new(true, Arc::new(credentials)).unwrap();
        let app = tauri::test::mock_app();
        let state = crate::StudioState::default();
        assert!(state.coach.set(coach).is_ok());
        crate::studio_state::manage_state(&app, state);

        // Empty registry -> empty list, zero keyring reads.
        assert_eq!(coach_connection_handles(app.state()).await, Ok(vec![]));
        assert_eq!(store.reads.load(Ordering::SeqCst), 0);

        // Add one connection -> list with that handle, still zero keyring reads.
        let handle = local_connection(
            app.state::<crate::StudioState>().coach.get().unwrap(),
            "http://127.0.0.1:9/v1",
            Some("sk-test"),
        )
        .await;
        assert_eq!(
            coach_connection_handles(app.state()).await,
            Ok(vec![handle])
        );
        assert_eq!(store.reads.load(Ordering::SeqCst), 0);

        // Registry failure (unreadable/poisoned registry) -> Storage, never empty list.
        let (broken_credentials, _broken_dir) = CoachCredentials::for_test(store);
        broken_credentials.poison_registry_for_test();
        let broken_coach = Coach::new(true, Arc::new(broken_credentials)).unwrap();
        let broken_app = tauri::test::mock_app();
        let broken_state = crate::StudioState::default();
        assert!(broken_state.coach.set(broken_coach).is_ok());
        crate::studio_state::manage_state(&broken_app, broken_state);
        assert_eq!(
            coach_connection_handles(broken_app.state()).await,
            Err(CoachError::Storage)
        );
    }

    fn personal_board_input(handle: CoachConnectionHandle, tab: &str) -> PersonalTurnInput {
        PersonalTurnInput {
            workspace: None,
            conversation: personal::tests::TEST_CONVERSATION.into(),
            rules_version: 1,
            work: None,
            connection: handle,
            model: "gpt-test".into(),
            effort: None,
            history: vec![],
            question: "What is the plan here?".into(),
            pictures: None,
            language: "en-US".into(),
            digest: personal::PersonalGamesDigest::None,
            page: personal::PersonalPageKind::Board,
            page_text: None,
            board: Some(personal::PersonalBoardInput {
                tab: tab.into(),
                start_fen: START.into(),
                moves: vec!["e2e4".into()],
                mainline: vec!["e2e4".into()],
                game: "1. e4 *".into(),
                engine: EngineHandle {
                    id: crate::infra::path_authority::PathRef {
                        id: "missing-engine".into(),
                    },
                    kind: crate::infra::path_authority::EngineHandleKind::Engine,
                },
                engine_id: "missing-engine".into(),
                uci_options: Vec::new(),
                reference_db: None,
                repertoire: None,
                repertoire_partial: false,
                analysis_key: None,
                clock_times: None,
                review_packet: None,
                debrief: false,
                note_game: None,
                stored_game: None,
            }),
            engine: None,
            lookup: Default::default(),
            overview: Default::default(),
            writes_game_notes: None,
            writes_game_comments: None,
            writes_training: None,
            repertoire_files: None,
            practice_session: None,
            feedback: None,
            review_sources: None,
        }
    }

    fn personal_turn_app() -> (
        tauri::App<tauri::test::MockRuntime>,
        Arc<Mutex<Vec<serde_json::Value>>>,
    ) {
        use tauri::Listener;
        let app = tauri::test::mock_app();
        tauri_specta::Builder::<tauri::test::MockRuntime>::new()
            .events(tauri_specta::collect_events!(PersonalTurnEvent))
            .mount_events(&app);
        let events = Arc::new(Mutex::new(Vec::new()));
        let sink = events.clone();
        app.listen_any(PersonalTurnEvent::NAME, move |event| {
            let event = serde_json::from_str(event.payload()).expect("the event is JSON");
            sink.lock().unwrap().push(event);
        });
        (app, events)
    }

    /// What a started personal board turn was given, recorded by `start_personal_turn` in tests
    /// only: the key its engine runs under and whether its reference database's statistics were
    /// created.
    #[derive(Debug, PartialEq, Eq)]
    struct RecordedBoardStart {
        engine_key: EngineKey,
        statistics_created: bool,
    }

    static PERSONAL_BOARD_STARTS: Mutex<Vec<RecordedBoardStart>> = Mutex::new(Vec::new());
    /// The tickets under which personal board turns waited for a reference database migration.
    static PERSONAL_BOARD_MIGRATION_WAITS: Mutex<Vec<String>> = Mutex::new(Vec::new());

    pub(super) fn record_personal_board_start(key: &EngineKey, statistics_created: bool) {
        PERSONAL_BOARD_STARTS
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(RecordedBoardStart {
                engine_key: key.clone(),
                statistics_created,
            });
    }

    pub(super) fn record_personal_board_migration_wait(ticket: &str) {
        PERSONAL_BOARD_MIGRATION_WAITS
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(ticket.to_owned());
    }

    /// The recorded start of a board turn whose engine ran under the analysis key `("analysis", id)`.
    fn recorded_board_start(id: &str) -> Option<RecordedBoardStart> {
        let key = analysis_engine_key(id);
        PERSONAL_BOARD_STARTS
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .iter()
            .find(|start| start.engine_key == key)
            .map(|start| RecordedBoardStart {
                engine_key: start.engine_key.clone(),
                statistics_created: start.statistics_created,
            })
    }

    fn analysis_engine_key(id: &str) -> EngineKey {
        EngineKey::new("analysis".into(), id.into()).unwrap()
    }

    fn waited_for_migration_under(ticket: &str) -> bool {
        PERSONAL_BOARD_MIGRATION_WAITS
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .iter()
            .any(|seen| seen == ticket)
    }

    fn slots_are_free(state: &crate::StudioState) -> bool {
        let coach = state.coach.get().unwrap();
        coach.turns.0.lock().unwrap().is_empty()
            && coach.personal_turns.0.lock().unwrap().is_empty()
    }

    #[tokio::test]
    async fn a_personal_board_turn_takes_the_tabs_analysis_reservation_and_board_slot() {
        let (app, events) = personal_turn_app();
        let (coach, _dir) = test_coach(true);
        // The model asks for the engine: nothing starts it before that (f-20261215-17).
        let model = test_server::serve(axum::Router::new().route(
            "/v1/chat/completions",
            axum::routing::post(|| async {
                let call = serde_json::json!({ "choices": [{ "index": 0, "delta": {
                    "role": "assistant",
                    "tool_calls": [{ "index": 0, "id": "a1", "type": "function",
                        "function": { "name": "analyse", "arguments": "{}" } }],
                } }] });
                let end = serde_json::json!({ "choices": [{ "index": 0, "delta": {},
                    "finish_reason": "tool_calls" }] });
                (
                    [(axum::http::header::CONTENT_TYPE, "text/event-stream")],
                    format!("data: {call}\n\ndata: {end}\n\ndata: [DONE]\n\n"),
                )
            }),
        ));
        let handle = local_connection(&coach, &model.url("/v1"), Some("sk-test")).await;
        let state = crate::StudioState::default();
        assert!(state.coach.set(coach).is_ok());
        let start = |ticket: String, input: PersonalTurnInput| {
            start_personal_turn(
                "turn-board".into(),
                ticket,
                input,
                &state,
                app.handle().clone(),
                "main",
            )
        };

        // A malformed board part starts nothing.
        assert_eq!(
            start("t".into(), personal_board_input(handle.clone(), "")).await,
            Err(CoachError::InvalidInput)
        );
        // A read reservation, a ticket of another tab, and a ticket that was never reserved are
        // refused, with no engine started and both slots free.
        let read = state.operations.prepare_read("main").unwrap();
        assert_eq!(
            start(read, personal_board_input(handle.clone(), "tab")).await,
            Err(CoachError::InvalidInput)
        );
        let other = state
            .operations
            .prepare_analysis("main", "other-tab")
            .unwrap();
        assert_eq!(
            start(other, personal_board_input(handle.clone(), "tab")).await,
            Err(CoachError::InvalidInput)
        );
        // A reservation cancelled before the turn (Stop, the tab closing) cannot be claimed.
        let cancelled = state.operations.prepare_analysis("main", "tab").unwrap();
        state
            .operations
            .cancel_analysis(&cancelled, "main")
            .unwrap();
        assert_eq!(
            start(cancelled, personal_board_input(handle.clone(), "tab")).await,
            Err(CoachError::InvalidInput)
        );
        assert!(slots_are_free(&state));
        // A board turn already running on the tab makes the board slot busy.
        let held = the_coach(&state).turns.take("main", "tab").unwrap();
        let ticket = state.operations.prepare_analysis("main", "tab").unwrap();
        assert_eq!(
            start(ticket.clone(), personal_board_input(handle.clone(), "tab")).await,
            Err(CoachError::Busy)
        );
        drop(held);
        assert!(slots_are_free(&state));
        assert!(events.lock().unwrap().is_empty());

        // A started turn: its engine runs under the analysis key of the ticket. The engine of
        // this test does not exist, so the turn fails through its event, keyed by the turn's id,
        // and everything is free again.
        let ended = start(ticket.clone(), personal_board_input(handle.clone(), "tab")).await;
        let failed = PersonalTurnUpdate::Failed {
            error: CoachError::EngineFailed,
            text: String::new(),
        };
        assert_eq!(ended, Ok(failed.clone()));
        let seen = events.lock().unwrap().clone();
        assert!(seen.iter().all(|event| event["turn"] == "turn-board"));
        assert!(seen
            .iter()
            .any(|event| event["update"]["source"] == "engine"));
        assert_eq!(
            seen.last().unwrap()["update"],
            serde_json::to_value(&failed).unwrap()
        );
        assert!(slots_are_free(&state));
        assert!(state
            .operations
            .claim_analysis(&ticket, "main", "tab", "again")
            .is_err());
        assert!(state
            .engine_supervisor
            .get_exact(&EngineKey::new("analysis".into(), ticket.clone()).unwrap())
            .is_none());
        assert!(state
            .engine_supervisor
            .get_exact(&EngineKey::new("analysis".into(), "turn-board".into()).unwrap())
            .is_none());
        // The engine was started under the analysis key of the ticket, which Stop, closing the
        // tab and a reload end (`cancel_analysis_engine`), and never under the turn's id.
        assert_eq!(
            recorded_board_start(&ticket),
            Some(RecordedBoardStart {
                engine_key: analysis_engine_key(&ticket),
                statistics_created: false,
            })
        );
        assert_eq!(recorded_board_start("turn-board"), None);
        assert!(!waited_for_migration_under(&ticket));

        // With a reference database the turn waits for its migration under the ticket and asks
        // its statistics beside the engine.
        let ticket = state.operations.prepare_analysis("main", "tab").unwrap();
        let mut with_database = personal_board_input(handle, "tab");
        with_database.board.as_mut().unwrap().reference_db =
            Some(DatabaseHandle::new(crate::infra::path_authority::PathRef {
                id: "reference-db".into(),
            }));
        let ended = start(ticket.clone(), with_database).await;
        assert!(ended.is_ok(), "{ended:?}");
        assert_eq!(
            recorded_board_start(&ticket),
            Some(RecordedBoardStart {
                engine_key: analysis_engine_key(&ticket),
                statistics_created: true,
            })
        );
        assert!(waited_for_migration_under(&ticket));
        assert!(!waited_for_migration_under("turn-board"));
        assert!(slots_are_free(&state));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_turn_without_a_board_runs_its_engine_under_its_read_ticket() {
        use tauri::Manager as _;

        let (app, events) = personal_turn_app();
        let (directory, engine_app, engine_handle) = crate::chess::scripted_analysis_engine();
        // The scripted engine answers `go` at once.
        std::fs::write(directory.path().join("release"), b"").unwrap();
        let (coach, _dir) = test_coach(true);
        let model = test_server::serve(axum::Router::new().route(
            "/v1/chat/completions",
            axum::routing::post(|| async {
                let arguments = serde_json::json!({ "fen": START }).to_string();
                let call = serde_json::json!({ "choices": [{ "index": 0, "delta": {
                    "role": "assistant",
                    "tool_calls": [{ "index": 0, "id": "a1", "type": "function",
                        "function": { "name": "analyse", "arguments": arguments } }],
                } }] });
                let end = serde_json::json!({ "choices": [{ "index": 0, "delta": {},
                    "finish_reason": "tool_calls" }] });
                (
                    [(axum::http::header::CONTENT_TYPE, "text/event-stream")],
                    format!("data: {call}\n\ndata: {end}\n\ndata: [DONE]\n\n"),
                )
            }),
        ));
        let handle = local_connection(&coach, &model.url("/v1"), Some("sk-test")).await;
        let state = crate::StudioState::over(
            engine_app
                .state::<chessriddle_studio::AppState>()
                .inner()
                .clone(),
        );
        assert!(state.coach.set(coach).is_ok());
        let engine = || personal::PersonalEngineInput {
            engine: engine_handle.clone(),
            engine_id: "coach-engine".into(),
            uci_options: Vec::new(),
        };
        let start = |ticket: String, input: PersonalTurnInput| {
            start_personal_turn(
                "turn-engine".into(),
                ticket,
                input,
                &state,
                app.handle().clone(),
                "main",
            )
        };

        // A board part brings its own engine.
        let mut both = personal_board_input(handle.clone(), "tab");
        both.engine = Some(engine());
        assert_eq!(start("t".into(), both).await, Err(CoachError::InvalidInput));

        // The model of this test only ever asks for the engine, until its rounds are used up.
        let ticket = state.operations.prepare_read("main").unwrap();
        let mut input = personal_board_input(handle, "tab");
        input.board = None;
        input.engine = Some(engine());
        let ended = start(ticket.clone(), input).await;
        assert!(
            matches!(ended, Ok(PersonalTurnUpdate::Failed { .. })),
            "{ended:?}"
        );
        // One process under the turn's ticket served every search and ended with the turn.
        assert_eq!(
            recorded_board_start(&ticket).map(|start| start.engine_key),
            Some(analysis_engine_key(&ticket))
        );
        let sent = std::fs::read_to_string(directory.path().join("capture.log")).unwrap();
        assert_eq!(sent.matches("pid=").count(), 1, "{sent}");
        assert!(sent.matches("wire=go").count() > 1, "{sent}");
        assert!(sent.contains("wire=quit"), "{sent}");
        assert!(events
            .lock()
            .unwrap()
            .iter()
            .any(|event| event["update"]["source"] == "engine"));
        assert!(slots_are_free(&state));
        assert!(state
            .engine_supervisor
            .get_exact(&analysis_engine_key(&ticket))
            .is_none());
    }

    #[tokio::test]
    async fn personal_turn_refuses_switch_off_invalid_id_unclaimable_ticket_and_enforces_slots() {
        let app = tauri::test::mock_app();
        tauri_specta::Builder::<tauri::test::MockRuntime>::new()
            .events(tauri_specta::collect_events!(PersonalTurnEvent))
            .mount_events(&app);

        let sample_input = |handle: CoachConnectionHandle| PersonalTurnInput {
            workspace: None,
            conversation: personal::tests::TEST_CONVERSATION.into(),
            rules_version: 1,
            work: None,
            board: None,
            engine: None,
            connection: handle,
            model: "gpt-test".into(),
            effort: None,
            history: vec![],
            question: "How is my training?".into(),
            pictures: None,
            language: "en-US".into(),
            digest: personal::PersonalGamesDigest::None,
            page: personal::PersonalPageKind::Coach,
            page_text: None,
            lookup: Default::default(),
            overview: Default::default(),
            writes_game_notes: None,
            writes_game_comments: None,
            writes_training: None,
            repertoire_files: None,
            practice_session: None,
            feedback: None,
            review_sources: None,
        };

        // Switch off / uninitialized -> Unavailable.
        for coach in [None, Some(test_coach(false))] {
            let state = crate::StudioState::default();
            let _dir = coach.map(|(c, d)| {
                assert!(state.coach.set(c).is_ok());
                d
            });
            assert_eq!(
                start_personal_turn(
                    "turn-1".into(),
                    "ticket-1".into(),
                    sample_input(CoachConnectionHandle("conn-1".into())),
                    &state,
                    app.handle().clone(),
                    "main",
                )
                .await,
                Err(CoachError::Unavailable)
            );
        }

        let (coach, _dir) = test_coach(true);
        let handle = local_connection(&coach, "http://127.0.0.1:9/v1", Some("sk-test")).await;
        let state = crate::StudioState::default();
        assert!(state.coach.set(coach).is_ok());

        // Invalid turn id -> InvalidInput.
        assert_eq!(
            start_personal_turn(
                "".into(),
                "ticket-1".into(),
                sample_input(handle.clone()),
                &state,
                app.handle().clone(),
                "main",
            )
            .await,
            Err(CoachError::InvalidInput)
        );

        // Unclaimable ticket -> Busy, and slot is freed.
        assert_eq!(
            start_personal_turn(
                "turn-1".into(),
                "no-such-ticket".into(),
                sample_input(handle.clone()),
                &state,
                app.handle().clone(),
                "main",
            )
            .await,
            Err(CoachError::Busy)
        );

        // Slot pool: 1 per window, 2 overall.
        let c = the_coach(&state);
        let slot1 = c.personal_turns.take_key("win-1".into()).unwrap();
        assert_eq!(
            c.personal_turns.take_key("win-1".into()).err(),
            Some(CoachError::Busy)
        );
        let slot2 = c.personal_turns.take_key("win-2".into()).unwrap();
        assert_eq!(
            c.personal_turns.take_key("win-3".into()).err(),
            Some(CoachError::Busy)
        );
        drop(slot1);
        drop(slot2);

        // Cancelled reservation before start ends as Busy (already removed from registry).
        let ticket = state.operations.prepare_read("main").unwrap();
        let _ = state.operations.cancel_read(&ticket, "main");
        assert_eq!(
            start_personal_turn(
                "turn-2".into(),
                ticket,
                sample_input(handle),
                &state,
                app.handle().clone(),
                "main",
            )
            .await,
            Err(CoachError::Busy)
        );
        // Slot is still free after failure.
        assert!(c.personal_turns.take_key("main".into()).is_ok());

        // Cancelling a reservation *during* a running turn ends the command as Cancelled and frees the slot.
        let (started_tx, started_rx) = tokio::sync::oneshot::channel::<()>();
        let started_tx = Arc::new(Mutex::new(Some(started_tx)));
        let router = Router::new().route(
            "/v1/chat/completions",
            axum::routing::post(move || {
                let tx = started_tx.lock().unwrap().take();
                async move {
                    if let Some(tx) = tx {
                        let _ = tx.send(());
                    }
                    std::future::pending::<StatusCode>().await
                }
            }),
        );
        let server = test_server::serve(router);
        let live_handle = local_connection(c, &server.url("/v1"), Some("sk-live")).await;
        let live_ticket = state.operations.prepare_read("main").unwrap();
        let state_arc = Arc::new(state);
        let state_for_turn = Arc::clone(&state_arc);
        let app_handle = app.handle().clone();
        let ticket_for_turn = live_ticket.clone();
        let turn_task = tokio::spawn(async move {
            start_personal_turn(
                "turn-live".into(),
                ticket_for_turn,
                sample_input(live_handle),
                &state_for_turn,
                app_handle,
                "main",
            )
            .await
        });
        tokio::time::timeout(Duration::from_secs(5), started_rx)
            .await
            .expect("provider request started")
            .expect("started signal");
        let _ = state_arc.operations.cancel_read(&live_ticket, "main");
        let outcome = tokio::time::timeout(Duration::from_secs(5), turn_task)
            .await
            .expect("turn ended after cancel")
            .expect("join ok");
        assert_eq!(
            outcome,
            Ok(PersonalTurnUpdate::Cancelled {
                text: String::new()
            })
        );
        // Slot was freed when the cancelled turn ended.
        assert!(the_coach(&state_arc)
            .personal_turns
            .take_key("main".into())
            .is_ok());
    }

    /// A step beside the chat: one over all windows, on the job's connection, ended by a pause
    /// from anywhere, which every window hears of.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_job_step_runs_alone_and_a_pause_from_the_chat_ends_it() {
        use crate::coach::notebook::{job_tests::job_of, JobPause, MAX_ENTRIES};
        use tauri::Listener;

        let fixture = crate::db::linked_collections::fixture::Fixture::new();
        let file = fixture.create(
            "rep",
            "[White \"Open games\"]\n[Result \"*\"]\n\n1. e4 {Zentrum.} e5 *\n\n",
            crate::file_workspace::WorkspaceFileType::Repertoire,
        );
        let app = tauri::test::mock_app();
        tauri_specta::Builder::<tauri::test::MockRuntime>::new()
            .events(tauri_specta::collect_events!(
                jobs::CoachJobChanged,
                personal_bridge::PersonalToolRequest,
                personal_bridge::PersonalToolCancel
            ))
            .mount_events(&app);
        let (coach, dir) = test_coach(true);
        let (started_tx, mut started_rx) = tokio::sync::mpsc::unbounded_channel::<()>();
        let router = Router::new().route(
            "/v1/chat/completions",
            axum::routing::post(move || {
                started_tx.send(()).unwrap();
                std::future::pending::<StatusCode>()
            }),
        );
        let server = test_server::serve(router);
        let connection = local_connection(&coach, &server.url("/v1"), Some("sk-live")).await;
        let mut state = crate::StudioState::over(fixture.state.clone());
        state.notebook = NotebookStore::for_test(
            crate::infra::path_authority::AppDataDir::for_test(dir.path()),
            true,
            MAX_ENTRIES,
            Arc::new(|| 1),
        );
        assert!(state.coach.set(coach).is_ok());
        crate::studio_state::manage_state(&app, state.clone());
        let mut new = job_of(1);
        new.terms.connection = connection.0.clone();
        new.items[0].game = notebook::JobGame::Chapter { file, chapter: 1 };
        new.items[0].line_key =
            game_note_game::stored_line_key("", &["e2e4".to_owned(), "e7e5".to_owned()]).unwrap();
        let control = jobs::JobControl::of(app.handle()).unwrap();
        let job = control.create(new).await.unwrap().id;
        let step =
            |state: crate::StudioState, handle: tauri::AppHandle<_>, window: &'static str| {
                let input = serde_json::from_value(serde_json::json!({
                    "job": job, "position": 0, "workspace": "library", "writesGameComments": true,
                    "rulesVersion": 1, "reviewSources": [], "repertoireFiles": [],
                }))
                .unwrap();
                async move {
                    let ticket = state.operations.prepare_read(window).unwrap();
                    start_job_step(
                        format!("step-{window}"),
                        ticket,
                        input,
                        &state,
                        handle,
                        window,
                    )
                    .await
                }
            };
        // The window says which games are open with unsaved changes.
        let requests = Arc::clone(&the_coach(&state).tool_requests);
        app.listen_any(personal_bridge::PersonalToolRequest::NAME, move |event| {
            let asked: serde_json::Value = serde_json::from_str(event.payload()).unwrap();
            requests
                .answer(
                    "main",
                    asked["turn"].as_str().unwrap(),
                    asked["call"].as_str().unwrap(),
                    personal_bridge::PersonalToolOutcome::BusyGames { games: Vec::new() },
                )
                .unwrap();
        });
        let running = tokio::spawn(step(state.clone(), app.handle().clone(), "main"));
        tokio::time::timeout(Duration::from_secs(5), started_rx.recv())
            .await
            .expect("the job's connection is asked");
        assert_eq!(
            step(state.clone(), app.handle().clone(), "second")
                .await
                .err(),
            Some(CoachError::Busy)
        );
        let (told_tx, told_rx) = std::sync::mpsc::channel();
        jobs::CoachJobChanged::listen(app.handle(), move |event| {
            told_tx.send(event.payload.job).unwrap();
        });
        let pause = JobAction::Pause {
            reason: JobPause::Player,
        };
        control.act(job.clone(), pause).await.unwrap();
        let report = tokio::time::timeout(Duration::from_secs(5), running)
            .await
            .expect("the step ends with the pause")
            .unwrap()
            .unwrap();
        assert_eq!(report.outcome, jobs::JobStepOutcome::Stopped);
        let after = report.job.unwrap();
        assert_eq!((after.status, after.pending), (JobStatus::Paused, vec![0]));
        assert_eq!(told_rx.recv_timeout(Duration::from_secs(5)).unwrap(), job);
        // Its place is free again. A job that does not run starts no step and asks for no
        // connection, which may be gone by now.
        the_coach(&state).remove(connection).await.unwrap();
        let after = step(state.clone(), app.handle().clone(), "second").await;
        assert_eq!(after.unwrap().outcome, jobs::JobStepOutcome::Stopped);
    }

    /// Step 19, D: the personal turn runs under its own, longer deadline, never
    /// under `TURN_DEADLINE`. Pinned on the function body, as a time-paused turn
    /// cannot tell the two deadlines apart without a provider that stays open past the stream's
    /// silence timeout.
    #[test]
    fn the_personal_turn_runs_under_the_personal_deadline() {
        const SOURCE: &str = include_str!("mod.rs");
        let body = |name: &str| {
            let start = SOURCE
                .find(&format!("async fn {name}<"))
                .unwrap_or_else(|| panic!("no fn {name}"));
            let rest = &SOURCE[start..];
            // The function ends at its closing brace in the first column.
            let end = rest
                .find("\n}\n")
                .unwrap_or_else(|| panic!("no end of fn {name}"));
            &rest[..end]
        };
        let personal = body("start_personal_turn");
        assert!(personal.contains("PERSONAL_TURN_DEADLINE,"));
        // A step of a job gives way to the player's use of the engine; a chat turn does not.
        assert!(body("start_job_step").contains(".in_background()"));
        assert!(!personal.contains(".in_background()"));
        assert!(!personal.contains(" TURN_DEADLINE,"));
        assert_eq!(PERSONAL_TURN_DEADLINE, Duration::from_secs(600));
        assert_eq!(super::driver::TURN_DEADLINE, Duration::from_secs(300));
    }

    #[tokio::test]
    async fn start_personal_turn_waits_for_in_flight_write_at_deadline_and_keeps_answer_on_wait_fault(
    ) {
        use crate::coach::notebook::MAX_ENTRIES;
        use crate::infra::path_authority::AppDataDir;
        use axum::http::header::CONTENT_TYPE;

        let app = tauri::test::mock_app();
        tauri_specta::Builder::<tauri::test::MockRuntime>::new()
            .events(tauri_specta::collect_events!(PersonalTurnEvent))
            .mount_events(&app);

        let sample_input = |handle: CoachConnectionHandle| PersonalTurnInput {
            workspace: None,
            conversation: personal::tests::TEST_CONVERSATION.into(),
            rules_version: 1,
            work: None,
            board: None,
            engine: None,
            connection: handle,
            model: "gpt-test".into(),
            effort: None,
            history: vec![],
            question: "Remember my goal.".into(),
            pictures: None,
            language: "en-US".into(),
            digest: personal::PersonalGamesDigest::None,
            page: personal::PersonalPageKind::Coach,
            page_text: None,
            lookup: Default::default(),
            overview: Default::default(),
            writes_game_notes: None,
            writes_game_comments: None,
            writes_training: None,
            repertoire_files: None,
            practice_session: None,
            feedback: None,
            review_sources: None,
        };

        // Case 1: Store write running when deadline ends start_personal_turn finishes before
        // the command returns, so the change is immediately visible in list_coach_changes.
        {
            let (coach, _coach_dir) = test_coach(true);
            let nb_dir = tempfile::tempdir().unwrap();
            let notebook = NotebookStore::for_test(
                AppDataDir::for_test(nb_dir.path()),
                true,
                MAX_ENTRIES,
                Arc::new(|| 1_700_000_000_000),
            );
            let (entered_tx, entered_rx) = tokio::sync::oneshot::channel();
            let (release_tx, release_rx) = std::sync::mpsc::channel();
            notebook.set_coach_write_gate(entered_tx, release_rx);

            let tool_call_sse = concat!(
                "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_1\",\"type\":\"function\",\"function\":{\"name\":\"write_note\",\"arguments\":\"{\\\"kind\\\":\\\"coachNote\\\",\\\"title\\\":\\\"Command deadline note\\\",\\\"body\\\":\\\"Committed before return.\\\"}\"}}]},\"finish_reason\":\"tool_calls\"}]}\n\n",
                "data: [DONE]\n\n"
            );
            let server = test_server::serve(Router::new().route(
                "/v1/chat/completions",
                axum::routing::post(move || async move {
                    ([(CONTENT_TYPE, "text/event-stream")], tool_call_sse)
                }),
            ));
            let handle = local_connection(&coach, &server.url("/v1"), Some("sk-cmd-1")).await;
            let mut state = crate::StudioState::default();
            assert!(state.coach.set(coach).is_ok());
            state.notebook = Arc::clone(&notebook);
            let ticket = state.operations.prepare_read("main").unwrap();

            let cmd_fut = start_personal_turn(
                "turn-cmd-deadline".into(),
                ticket,
                sample_input(handle),
                &state,
                app.handle().clone(),
                "main",
            );
            tokio::pin!(cmd_fut);

            // Drive until coach_write_entry has committed and entered the store-lock gate.
            tokio::select! {
                res = &mut cmd_fut => panic!("command finished before write gate entered: {res:?}"),
                res = entered_rx => res.unwrap(),
            }

            // Pause Tokio time only after the loopback HTTP round-trip has completed and the
            // write is blocked inside the store lock, then advance past PERSONAL_TURN_DEADLINE
            // with zero wall-clock wait.
            tokio::time::pause();
            tokio::time::advance(PERSONAL_TURN_DEADLINE + Duration::from_secs(1)).await;
            let finished_early = tokio::select! {
                biased;
                _ = &mut cmd_fut => true,
                _ = tokio::task::yield_now() => false,
            };
            assert!(
                !finished_early,
                "start_personal_turn must wait behind in-flight store write after deadline"
            );

            // Release the write; command settles as LimitExceeded and change is in the log.
            release_tx.send(()).unwrap();
            let outcome = cmd_fut.await;
            tokio::time::resume();
            assert!(matches!(
                outcome,
                Ok(PersonalTurnUpdate::Failed {
                    error: CoachError::LimitExceeded,
                    ..
                })
            ));
            let changes = state
                .notebook
                .list_coach_changes(Some("turn-cmd-deadline".into()))
                .await
                .unwrap();
            assert_eq!(changes.len(), 1);
            assert_eq!(changes[0].entry_title, "Command deadline note");
        }

        // Case 2: Failing store wait inside start_personal_turn leaves the command's answer unchanged.
        {
            let (coach, _coach_dir) = test_coach(true);
            let nb_dir = tempfile::tempdir().unwrap();
            let notebook = NotebookStore::for_test(
                AppDataDir::for_test(nb_dir.path()),
                true,
                MAX_ENTRIES,
                Arc::new(|| 1_700_000_000_000),
            );
            notebook.set_wait_fault(true);

            let answer_sse = concat!(
                "data: {\"choices\":[{\"delta\":{\"content\":\"Steady work this week.\"},\"finish_reason\":\"stop\"}]}\n\n",
                "data: [DONE]\n\n"
            );
            let server = test_server::serve(Router::new().route(
                "/v1/chat/completions",
                axum::routing::post(move || async move {
                    ([(CONTENT_TYPE, "text/event-stream")], answer_sse)
                }),
            ));
            let handle = local_connection(&coach, &server.url("/v1"), Some("sk-cmd-2")).await;
            let mut state = crate::StudioState::default();
            assert!(state.coach.set(coach).is_ok());
            state.notebook = Arc::clone(&notebook);
            let ticket = state.operations.prepare_read("main").unwrap();

            let outcome = start_personal_turn(
                "turn-cmd-wait-fault".into(),
                ticket,
                sample_input(handle),
                &state,
                app.handle().clone(),
                "main",
            )
            .await;
            assert_eq!(
                outcome,
                Ok(PersonalTurnUpdate::Completed {
                    board: None,
                    text: "Steady work this week.".into(),
                    segments: vec![personal_game_links::PersonalSegment::Text {
                        text: "Steady work this week.".into(),
                    }],
                    plan_proposal: None,
                    tasks_proposal: None,
                    feedback: None,
                })
            );
        }
    }

    #[tokio::test]
    async fn the_import_calls_send_their_instructions_and_answer_the_parsed_reply() {
        use axum::{body::StreamBody, http::header::CONTENT_TYPE, routing::post, Json, Router};
        use serde_json::{json, Value};

        // A provider double that answers each round with the next reply, in call order (the part
        // first, then the comparison), and records the request bodies.
        let replies = Arc::new(Mutex::new(std::collections::VecDeque::from([
            json!({
                "entries": [{ "kind": "principle", "title": "Develop first", "body": "", "group": null }],
                "plan": null,
                "leftOut": [],
            })
            .to_string(),
            json!({
                "same": [{ "a": 2, "b": 1, "reason": "Both: develop." }],
                "contradict": [],
                "known": [{ "a": 2, "n": "N1", "reason": "Same idea as your principle." }],
            })
            .to_string(),
        ])));
        let seen = Arc::new(Mutex::new(Vec::<Value>::new()));
        let (record, script) = (seen.clone(), replies.clone());
        let server = test_server::serve(Router::new().route(
            "/v1/chat/completions",
            post(move |Json(body): Json<Value>| {
                record.lock().unwrap().push(body);
                let reply = script.lock().unwrap().pop_front().unwrap_or_default();
                async move {
                    let body = format!(
                        "data: {}\n\ndata: {}\n\ndata: [DONE]\n\n",
                        json!({ "choices": [{ "index": 0, "delta": { "content": reply } }] }),
                        json!({ "choices": [{ "index": 0, "delta": {}, "finish_reason": "stop" }] }),
                    );
                    let stream =
                        futures_util::stream::iter([Ok::<_, std::convert::Infallible>(body)]);
                    ([(CONTENT_TYPE, "text/event-stream")], StreamBody::new(stream))
                }
            }),
        ));
        let (coach, _directory) = test_coach(true);
        let connection = local_connection(&coach, &server.url("/v1"), None).await;
        let mut state = crate::StudioState::default();
        assert!(state.coach.set(coach).is_ok());
        // Step 8, R1.5: the comparison reads the notebook; the Coach's own note about the player
        // and an archived entry are never sent.
        let notebook_dir = tempfile::tempdir().unwrap();
        let notebook = notebook::NotebookStore::for_test(
            crate::infra::path_authority::AppDataDir::for_test(notebook_dir.path()),
            true,
            notebook::MAX_ENTRIES,
            {
                let clock = Arc::new(std::sync::atomic::AtomicI64::new(1_700_000_000_000));
                Arc::new(move || clock.fetch_add(1_000, std::sync::atomic::Ordering::SeqCst))
            },
        );
        let entry = |kind, title: &str| notebook::CreateNotebookEntryInput {
            kind,
            title: title.into(),
            body: "Archived body".into(),
            group: None,
            source: None,
            in_focus: false,
            position_fen: None,
            orientation: None,
            line_san: Vec::new(),
            picture_id: None,
            when_to_use: None,

            ..Default::default()
        };
        let archived = notebook
            .create_entry(entry(notebook::NotebookEntryKind::Note, "Archived thought"))
            .await
            .unwrap();
        notebook
            .set_entry_archived(archived.id, true)
            .await
            .unwrap();
        notebook
            .coach_write_entry(notebook::CoachWriteEntryInput {
                turn_id: uuid::Uuid::new_v4().to_string(),
                kind: notebook::NotebookEntryKind::CoachNote,
                title: "The player has five hours a week".into(),
                body: String::new(),
                group: None,
                when_to_use: None,

                ..Default::default()
            })
            .await
            .unwrap();
        let mut principle = entry(
            notebook::NotebookEntryKind::Principle,
            "Bring every minor piece out before the queen",
        );
        principle.body = "Then castle.".into();
        notebook.create_entry(principle).await.unwrap();
        state.notebook = notebook;

        let part: note_import::ImportPartInput = serde_json::from_value(json!({
            "connection": connection.clone(), "model": "m", "language": "de-DE",
            "part": "Develop first, then castle.", "number": 1, "total": 1,
        }))
        .unwrap();
        let ticket = state.operations.prepare_read("main").ok();
        let read = note_import::read_part(part, ticket, &state, "main")
            .await
            .unwrap();
        assert_eq!(read.entries[0].title, "Develop first");

        let compare: ImportCompareInput = serde_json::from_value(json!({
            "connection": connection, "model": "m", "language": "de-DE",
            "proposals": [
                { "number": 1, "kind": "principle", "title": "Develop first", "body": "" },
                { "number": 2, "kind": "note", "title": "Pieces out early", "body": "Knights." },
            ],
        }))
        .unwrap();
        let ticket = state.operations.prepare_read("main").ok();
        let pairs = note_import::compare_proposals(compare, ticket, &state, "main")
            .await
            .unwrap();
        assert_eq!(pairs.same.len(), 1);
        assert_eq!((pairs.same[0].a, pairs.same[0].b), (1, 2));
        assert!(pairs.contradict.is_empty());
        // The known pair reaches the renderer with the entry's full title, never its number.
        assert_eq!(pairs.known.len(), 1);
        assert_eq!(pairs.known[0].a, 2);
        assert_eq!(
            pairs.known[0].title,
            "Bring every minor piece out before the queen"
        );

        // Each call sent its own instructions, and the comparison only the starts of the
        // proposals it was given.
        let bodies = seen.lock().unwrap();
        assert_eq!(bodies.len(), 2);
        let text = |body: &Value| body.to_string();
        assert!(text(&bodies[0]).contains("You read one part of a chess player's own notes"));
        assert!(text(&bodies[0]).contains("Develop first, then castle."));
        assert!(text(&bodies[1]).contains("You compare the entries a chess player"));
        assert!(text(&bodies[1]).contains("Pieces out early"));
        assert!(!text(&bodies[1]).contains("then castle"));
        // The notebook's principle went in its own fence, with its title and the start of its
        // body; nothing of the Coach's note about the player or of the archived entry.
        assert!(text(&bodies[1]).contains("<notebook"));
        assert!(text(&bodies[1]).contains("Bring every minor piece out before the queen"));
        assert!(text(&bodies[1]).contains("Then castle."));
        assert!(!text(&bodies[1]).contains("five hours a week"));
        assert!(!text(&bodies[1]).contains("Archived thought"));
        assert_eq!(the_coach(&state).note_imports.running(), 0);
    }

    #[tokio::test]
    async fn scoresheet_read_command_enforces_switch_ticket_slots_claim_and_release() {
        use axum::{
            body::StreamBody,
            http::{header::CONTENT_TYPE, StatusCode},
            routing::post,
            Json, Router,
        };
        use base64::Engine as _;

        let jpeg_url = || {
            let bytes = [0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, b'J', b'F', b'I', b'F'];
            format!(
                "data:image/jpeg;base64,{}",
                base64::engine::general_purpose::STANDARD.encode(bytes)
            )
        };
        let sample_read = |connection: CoachConnectionHandle| ScoresheetReadInput {
            connection,
            model: "vision-model".into(),
            effort: None,
            photos: vec![jpeg_url()],
        };
        let some_handle = || CoachConnectionHandle(uuid::Uuid::new_v4().to_string());

        // 1. Kill switch off / uninitialized -> Unavailable.
        for coach in [None, Some(test_coach(false))] {
            let state = crate::StudioState::default();
            let _dir = coach.map(|(coach, dir)| {
                assert!(state.coach.set(coach).is_ok());
                dir
            });
            assert_eq!(
                scoresheet::read_scoresheet(
                    sample_read(some_handle()),
                    Some("ticket".into()),
                    &state,
                    "main"
                )
                .await,
                Err(CoachError::Unavailable)
            );
        }

        // Loopback ChatCompletions server answering one valid scoresheet JSON round.
        let reply = serde_json::json!({
            "status": "ok",
            "headers": { "white": "Alice", "black": "Bob", "result": "1-0" },
            "moves": [{ "n": 1, "white": "e4", "black": "e5" }]
        })
        .to_string();
        let sse_ok = format!(
            "data: {}\n\ndata: {}\n\ndata: [DONE]\n\n",
            serde_json::json!({ "choices": [{ "index": 0, "delta": { "content": reply } }] }),
            serde_json::json!({ "choices": [{ "index": 0, "delta": {}, "finish_reason": "stop" }] }),
        );
        let ok_server = test_server::serve(Router::new().route(
            "/v1/chat/completions",
            post(move || {
                let body = sse_ok.clone();
                async move {
                    let stream =
                        futures_util::stream::iter([Ok::<_, std::convert::Infallible>(body)]);
                    (
                        [(CONTENT_TYPE, "text/event-stream")],
                        StreamBody::new(stream),
                    )
                }
            }),
        ));
        let err_server = test_server::serve(Router::new().route(
            "/v1/chat/completions",
            post(|| async move {
                (
                    StatusCode::TOO_MANY_REQUESTS,
                    Json(serde_json::json!({ "error": { "message": "slow down" } })),
                )
            }),
        ));
        let hang_server = test_server::serve(Router::new().route(
            "/v1/chat/completions",
            post(|| async move {
                let silent =
                    futures_util::stream::pending::<Result<String, std::convert::Infallible>>();
                (
                    [(CONTENT_TYPE, "text/event-stream")],
                    StreamBody::new(silent),
                )
            }),
        ));

        let (coach, _dir) = test_coach(true);
        let ok_conn = local_connection(&coach, &ok_server.url("/v1"), None).await;
        let err_conn = local_connection(&coach, &err_server.url("/v1"), None).await;
        let hang_conn = local_connection(&coach, &hang_server.url("/v1"), None).await;
        let state = crate::StudioState::default();
        assert!(state.coach.set(coach).is_ok());

        // 2. Missing or blank ticket -> InvalidInput.
        for bad_ticket in [None, Some("".into()), Some("   ".into())] {
            assert_eq!(
                scoresheet::read_scoresheet(
                    sample_read(ok_conn.clone()),
                    bad_ticket,
                    &state,
                    "main"
                )
                .await,
                Err(CoachError::InvalidInput)
            );
        }

        // 3. Slot pool refuses a second read in the same window and a third overall -> Busy.
        {
            let slots = &state.coach.get().unwrap().scoresheet_reads;
            let _hold1 = slots.take_key("main".into()).unwrap();
            let t = state.operations.prepare_read("main").unwrap();
            assert_eq!(
                scoresheet::read_scoresheet(sample_read(ok_conn.clone()), Some(t), &state, "main")
                    .await,
                Err(CoachError::Busy)
            );
            let _hold2 = slots.take_key("second".into()).unwrap();
            let t3 = state.operations.prepare_read("third").unwrap();
            assert_eq!(
                scoresheet::read_scoresheet(
                    sample_read(ok_conn.clone()),
                    Some(t3),
                    &state,
                    "third"
                )
                .await,
                Err(CoachError::Busy)
            );
        }

        // 4. claim_read refusal: unknown, foreign-window, and pre-claim cancelled tickets all
        //    answer InvalidInput (in-flight cancellation answers Cancelled, tested in 5c below).
        assert_eq!(
            scoresheet::read_scoresheet(
                sample_read(ok_conn.clone()),
                Some("unknown-ticket".into()),
                &state,
                "main"
            )
            .await,
            Err(CoachError::InvalidInput)
        );
        let foreign = state.operations.prepare_read("other-window").unwrap();
        assert_eq!(
            scoresheet::read_scoresheet(
                sample_read(ok_conn.clone()),
                Some(foreign),
                &state,
                "main"
            )
            .await,
            Err(CoachError::InvalidInput)
        );
        let cancelled = state.operations.prepare_read("main").unwrap();
        state.operations.cancel_read(&cancelled, "main").unwrap();
        assert_eq!(
            scoresheet::read_scoresheet(
                sample_read(ok_conn.clone()),
                Some(cancelled),
                &state,
                "main"
            )
            .await,
            Err(CoachError::InvalidInput)
        );

        let slots_empty = || {
            state
                .coach
                .get()
                .unwrap()
                .scoresheet_reads
                .0
                .lock()
                .unwrap()
                .is_empty()
        };

        // 5a. Slot released after normal completion.
        let t_ok = state.operations.prepare_read("main").unwrap();
        let game =
            scoresheet::read_scoresheet(sample_read(ok_conn.clone()), Some(t_ok), &state, "main")
                .await
                .expect("read succeeded");
        assert_eq!(game.moves.len(), 2);
        assert!(slots_empty());

        // 5b. Slot released after provider error.
        let t_err = state.operations.prepare_read("main").unwrap();
        assert_eq!(
            scoresheet::read_scoresheet(sample_read(err_conn), Some(t_err), &state, "main").await,
            Err(CoachError::RateLimited)
        );
        assert!(slots_empty());

        // 5c. Slot released after in-flight cancellation.
        let t_cancel = state.operations.prepare_read("main").unwrap();
        let ops = state.operations.clone();
        let cancel_ticket = t_cancel.clone();
        let cancel_task = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(30)).await;
            let _ = ops.cancel_read(&cancel_ticket, "main");
        });
        assert_eq!(
            scoresheet::read_scoresheet(sample_read(hang_conn), Some(t_cancel), &state, "main")
                .await,
            Err(CoachError::Cancelled)
        );
        cancel_task.await.unwrap();
        assert!(slots_empty());
    }

    #[tokio::test]
    async fn a_model_call_frees_its_slot_after_success_failure_and_cancel() {
        model_call_frees_its_slot(|coach| &coach.scoresheet_reads, 1).await;
        model_call_frees_its_slot(
            |coach| &coach.note_imports.parts,
            note_import::MAX_PARTS_AT_ONCE,
        )
        .await;
        model_call_frees_its_slot(|coach| &coach.note_imports.compares, 1).await;
        model_call_frees_its_slot(|coach| &coach.game_note_imports, 1).await;
    }

    /// `per_window` is how many calls of one window the pool admits at once.
    async fn model_call_frees_its_slot<P: crate::coach::model_call::CallSlots>(
        slots_of: fn(&Coach) -> &Arc<P>,
        per_window: usize,
    ) {
        use crate::coach::model_call::{run_model_call, CallPrompt, CallTarget};

        let (coach, _directory) = test_coach(true);
        let connection = local_connection(&coach, "http://127.0.0.1:9/v1", None).await;
        let state = crate::StudioState::default();
        assert!(state.coach.set(coach).is_ok());
        let running = |state: &crate::StudioState| slots_of(the_coach(state)).running();
        let target = || CallTarget {
            connection: connection.clone(),
            model: "m".into(),
            effort: None,
        };
        let prompt = || CallPrompt {
            system: "s",
            user_text: "u".into(),
            images: vec![],
        };

        let ticket = state.operations.prepare_read("main").unwrap();
        let answer = run_model_call(
            &state,
            "main",
            Some(ticket),
            "test_call",
            slots_of,
            target(),
            prompt(),
            |_rounds, messages| {
                Box::pin(async move {
                    assert_eq!(messages, vec![Message::User("u".into())]);
                    Ok(1)
                })
            },
        )
        .await;
        assert_eq!(answer, Ok(1));
        assert_eq!(running(&state), 0);

        let ticket = state.operations.prepare_read("main").unwrap();
        let failed: Result<u8, _> = run_model_call(
            &state,
            "main",
            Some(ticket),
            "test_call",
            slots_of,
            target(),
            prompt(),
            |_rounds, _messages| Box::pin(async { Err(CoachError::RateLimited) }),
        )
        .await;
        assert_eq!(failed, Err(CoachError::RateLimited));
        assert_eq!(running(&state), 0);

        // A running call holds a place of the window; once the window's places are taken, a
        // further call in that window is Busy.
        let ticket = state.operations.prepare_read("main").unwrap();
        let cancel_ticket = ticket.clone();
        let (started_tx, started_rx) = tokio::sync::oneshot::channel();
        let call = run_model_call(
            &state,
            "main",
            Some(ticket),
            "test_call",
            slots_of,
            target(),
            prompt(),
            move |rounds, messages| {
                Box::pin(async move {
                    let _ = started_tx.send(());
                    rounds.cancellation.cancelled().await;
                    // A round asked after the cancel never reaches the provider.
                    crate::coach::model_call::ask_round(&rounds, &messages)
                        .await
                        .map(|_| 0u8)
                })
            },
        );
        let cancel = async {
            let _ = started_rx.await;
            assert_eq!(running(&state), 1);
            let others: Vec<_> = (1..per_window)
                .map(|_| slots_of(the_coach(&state)).take_for("main").unwrap())
                .collect();
            let second = state.operations.prepare_read("main").unwrap();
            let busy: Result<u8, _> = run_model_call(
                &state,
                "main",
                Some(second),
                "test_call",
                slots_of,
                target(),
                prompt(),
                |_rounds, _messages| Box::pin(async { Ok(9) }),
            )
            .await;
            assert_eq!(busy, Err(CoachError::Busy));
            drop(others);
            state
                .operations
                .cancel_read(&cancel_ticket, "main")
                .unwrap();
        };
        let (cancelled, ()) = tokio::join!(call, cancel);
        assert_eq!(cancelled, Err(CoachError::Cancelled));
        assert_eq!(running(&state), 0);

        // A missing ticket is refused before the slot is taken.
        let missing: Result<u8, _> = run_model_call(
            &state,
            "main",
            Some("  ".into()),
            "test_call",
            slots_of,
            target(),
            prompt(),
            |_rounds, _messages| Box::pin(async { Ok(1) }),
        )
        .await;
        assert_eq!(missing, Err(CoachError::InvalidInput));
        assert_eq!(running(&state), 0);
    }

    /// A provider double that records every request body and answers each with `reply` as one
    /// streamed chat completion.
    fn serve_streamed_reply(
        reply: String,
    ) -> (test_server::TestServer, Arc<Mutex<Vec<serde_json::Value>>>) {
        use axum::{
            body::StreamBody, http::header::CONTENT_TYPE, response::IntoResponse, routing::post,
            Json,
        };
        use serde_json::{json, Value};

        let seen = Arc::new(Mutex::new(Vec::<Value>::new()));
        let record = seen.clone();
        let server = test_server::serve(Router::new().route(
            "/v1/chat/completions",
            post(move |Json(body): Json<Value>| {
                record.lock().unwrap().push(body);
                let chunks = vec![
                    format!(
                        "data: {}\n\n",
                        json!({ "choices": [{ "index": 0, "delta": { "content": reply } }] })
                    ),
                    format!(
                        "data: {}\n\n",
                        json!({ "choices": [{ "index": 0, "delta": {}, "finish_reason": "stop" }] })
                    ),
                    "data: [DONE]\n\n".to_owned(),
                ];
                async move {
                    let stream = futures_util::stream::iter(
                        chunks.into_iter().map(Ok::<_, std::convert::Infallible>),
                    );
                    (
                        [(CONTENT_TYPE, "text/event-stream")],
                        StreamBody::new(stream),
                    )
                        .into_response()
                }
            }),
        ));
        (server, seen)
    }

    /// The reading of a book's moves through a provider double, end to end through the command:
    /// the pages reach the provider, the reply is replayed, and the command's refusals come
    /// before any request.
    #[tokio::test]
    async fn a_books_moves_are_read_through_the_provider_and_refusals_come_first() {
        use serde_json::json;

        let picture = picture_position::tests::picture();
        let input =
            |connection: &CoachConnectionHandle, pages: Vec<String>| book_moves::BookMovesInput {
                connection: connection.clone(),
                model: "vision".into(),
                effort: None,
                pages,
                diagram: crate::book::PageBox {
                    x0: 100,
                    y0: 100,
                    x1: 600,
                    y1: 600,
                },
                fen: "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1".into(),
            };
        let reply = json!({
            "status": "moves",
            "moves": [{ "san": "e4" }, { "san": "Kd7" }, { "san": "e5x" }]
        })
        .to_string();
        let (answering, seen) = serve_streamed_reply(reply);

        // The Coach off or not set up answers before anything else.
        for coach in [None, Some(test_coach(false))] {
            let state = crate::StudioState::default();
            let _dir = coach.map(|(coach, dir)| {
                assert!(state.coach.set(coach).is_ok());
                dir
            });
            let handle = CoachConnectionHandle(uuid::Uuid::new_v4().to_string());
            assert_eq!(
                book_moves::read_book_moves(
                    input(&handle, vec![picture.clone()]),
                    Some("ticket".into()),
                    &state,
                    "main"
                )
                .await,
                Err(CoachError::Unavailable)
            );
        }

        let (coach, _directory) = test_coach(true);
        let answers = local_connection(&coach, &answering.url("/v1"), None).await;
        let state = crate::StudioState::default();
        assert!(state.coach.set(coach).is_ok());
        let ticket = || Some(state.operations.prepare_read("main").unwrap());

        let read = book_moves::read_book_moves(
            input(&answers, vec![picture.clone(), picture.clone()]),
            ticket(),
            &state,
            "main",
        )
        .await
        .unwrap();
        assert_eq!(
            read.line
                .iter()
                .map(|node| node.san.as_str())
                .collect::<Vec<_>>(),
            ["e4", "Kd7"]
        );
        assert_eq!(read.line[1].unclear, ["e5x"]);
        {
            let seen = seen.lock().unwrap();
            assert_eq!(seen.len(), 1);
            let content = &seen[0]["messages"][1]["content"];
            assert_eq!(content[1]["image_url"]["url"], json!(picture));
            assert_eq!(content[2]["image_url"]["url"], json!(picture));
        }

        // Refused before any request: a missing ticket, three pages, a window already reading.
        assert_eq!(
            book_moves::read_book_moves(
                input(&answers, vec![picture.clone()]),
                None,
                &state,
                "main"
            )
            .await,
            Err(CoachError::InvalidInput)
        );
        assert_eq!(
            book_moves::read_book_moves(
                input(
                    &answers,
                    vec![picture.clone(), picture.clone(), picture.clone()]
                ),
                ticket(),
                &state,
                "main"
            )
            .await,
            Err(CoachError::InvalidInput)
        );
        let held = the_coach(&state)
            .position_reads
            .take_key("main".into())
            .unwrap();
        assert_eq!(
            book_moves::read_book_moves(
                input(&answers, vec![picture.clone()]),
                ticket(),
                &state,
                "main"
            )
            .await,
            Err(CoachError::Busy)
        );
        drop(held);
        assert_eq!(seen.lock().unwrap().len(), 1);
    }

    /// The reading of a board picture through a provider double, end to end through the command.
    #[tokio::test]
    async fn a_board_picture_is_read_through_the_provider_and_refusals_keep_their_codes() {
        use axum::{routing::post, Json};
        use serde_json::json;

        let picture = picture_position::tests::picture();
        let input = |connection: &CoachConnectionHandle, picture: &str| PositionReadInput {
            connection: connection.clone(),
            model: "vision".into(),
            effort: None,
            picture: picture.to_owned(),
            side_to_move: None,
        };
        let reply = json!({
            "status": "position",
            "fen": "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1",
            "bottom": "white"
        })
        .to_string();
        let (answering, seen) = serve_streamed_reply(reply);
        let refusing = test_server::serve(Router::new().route(
            "/v1/chat/completions",
            post(|| async {
                (
                    StatusCode::BAD_REQUEST,
                    Json(json!({ "error": { "message": "This model does not support image inputs." } })),
                )
            }),
        ));

        let (coach, _directory) = test_coach(true);
        let answers = local_connection(&coach, &answering.url("/v1"), None).await;
        let refuses = local_connection(&coach, &refusing.url("/v1"), None).await;
        let state = crate::StudioState::default();
        assert!(state.coach.set(coach).is_ok());
        let ticket = || Some(state.operations.prepare_read("main").unwrap());

        let reading =
            picture_position::read_position(input(&answers, &picture), ticket(), &state, "main")
                .await;
        assert_eq!(
            reading,
            Ok(PositionReading::Position {
                fen: "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1".into(),
                orientation: crate::db::BoardOrientation::White,
            })
        );
        {
            let seen = seen.lock().unwrap();
            assert_eq!(seen.len(), 1);
            let user = &seen[0]["messages"][1];
            assert_eq!(user["content"][1]["image_url"]["url"], json!(picture));
        }

        // A chosen side reaches the provider and decides which replies are accepted: the reply
        // keeps White to move, so every round is refused.
        let mut black = input(&answers, &picture);
        black.side_to_move = Some(crate::db::BoardOrientation::Black);
        assert_eq!(
            picture_position::read_position(black, ticket(), &state, "main").await,
            Err(CoachError::PositionUnreadable)
        );
        {
            let seen = seen.lock().unwrap();
            assert_eq!(seen.len(), 1 + picture_position::MAX_POSITION_ROUNDS);
            assert_eq!(
                seen[1]["messages"][1]["content"][0]["text"],
                json!(
                    "Read the chess position in this picture. Black is to move in this position."
                )
            );
        }

        assert_eq!(
            picture_position::read_position(input(&refuses, &picture), ticket(), &state, "main")
                .await,
            Err(CoachError::ImagesUnsupported)
        );

        // Refused before any request: a bad picture, a missing ticket, a window already reading.
        assert_eq!(
            picture_position::read_position(
                input(&answers, "data:image/png;base64,iVBORw0KGgo="),
                ticket(),
                &state,
                "main"
            )
            .await,
            Err(CoachError::InvalidInput)
        );
        assert_eq!(
            picture_position::read_position(input(&answers, &picture), None, &state, "main").await,
            Err(CoachError::InvalidInput)
        );
        let held = the_coach(&state)
            .position_reads
            .take_key("main".into())
            .unwrap();
        assert_eq!(
            picture_position::read_position(input(&answers, &picture), ticket(), &state, "main")
                .await,
            Err(CoachError::Busy)
        );
        drop(held);
        // None of the refusals reached the provider.
        assert_eq!(
            seen.lock().unwrap().len(),
            1 + picture_position::MAX_POSITION_ROUNDS
        );
    }
}
