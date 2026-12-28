//! The sign-in attempts that run now.
//!
//! A sign-in waits for a person in a browser, so it can outlive what started it. This holder owns
//! every attempt from its start to its end: at most one per kind of sign-in, each with the id the
//! renderer gave it, the window that started it and a cancellation token. An attempt is ended by
//! its own result, by the user's cancel (by id), by a new attempt of the same kind (which waits
//! until the old one is gone), by the end of its window or of that window's document, and by the
//! application's exit. Its entry is removed on every one of these ways.

use std::{
    collections::HashMap,
    future::Future,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex, PoisonError,
    },
};

use serde::Serialize;
use specta::Type;
use tokio_util::sync::CancellationToken;

use crate::{error::Error, AppState};

const MAX_ATTEMPT_ID_CHARS: usize = 64;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum SignInKind {
    ChatGpt,
    Grok,
    Lichess,
    ChessRiddle,
}

/// Why an attempt ended without a result.
#[derive(Debug, PartialEq, Eq)]
pub enum AttemptError<E> {
    /// The caller's id cannot name an attempt; nothing was started.
    InvalidId,
    Cancelled,
    Failed(E),
}

/// An attempt that runs now, for a view that was opened after it had started.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
pub struct WaitingSignIn {
    pub attempt: String,
    /// The link for the browser; `None` until the sign-in has made it.
    pub url: Option<String>,
}

/// Whether `id` can name an attempt: short, and without control characters.
pub fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.chars().count() <= MAX_ATTEMPT_ID_CHARS
        && !id.chars().any(char::is_control)
}

struct Attempt {
    /// Tells this attempt from another one that was given the same id.
    number: u64,
    id: String,
    window: String,
    link: Option<String>,
    cancellation: CancellationToken,
    /// Cancelled when the attempt is over and its entry is gone.
    finished: CancellationToken,
}

#[derive(Default)]
pub struct SignInAttempts {
    active: Mutex<HashMap<SignInKind, Attempt>>,
    entered: AtomicU64,
}

/// An attempt's place in the registry. However it ends, its entry is removed and everyone waiting
/// for it is told.
pub struct Entry {
    attempts: Arc<SignInAttempts>,
    kind: SignInKind,
    number: u64,
    cancellation: CancellationToken,
    finished: CancellationToken,
    /// The attempt whose place this one took, until it is gone.
    previous: Option<CancellationToken>,
}

impl Drop for Entry {
    fn drop(&mut self) {
        let mut active = self.attempts.active();
        // A newer attempt may have taken the place already.
        if active
            .get(&self.kind)
            .is_some_and(|attempt| attempt.number == self.number)
        {
            active.remove(&self.kind);
        }
        drop(active);
        self.finished.cancel();
    }
}

impl Entry {
    /// Runs `work` once the attempt before this one is gone, and returns its result. `work` is
    /// given the token that ends it, and never starts when that came first; after a cancellation
    /// any error of `work` becomes `Cancelled`, while a success is still returned as it is.
    pub async fn run<T, E, F, Fut>(mut self, work: F) -> Result<T, AttemptError<E>>
    where
        F: FnOnce(CancellationToken) -> Fut,
        Fut: Future<Output = Result<T, E>>,
    {
        if let Some(previous) = self.previous.take() {
            previous.cancelled().await;
        }
        if self.cancellation.is_cancelled() {
            return Err(AttemptError::Cancelled);
        }
        match work(self.cancellation.clone()).await {
            Ok(value) => Ok(value),
            Err(_) if self.cancellation.is_cancelled() => Err(AttemptError::Cancelled),
            Err(error) => Err(AttemptError::Failed(error)),
        }
    }
}

impl SignInAttempts {
    fn active(&self) -> std::sync::MutexGuard<'_, HashMap<SignInKind, Attempt>> {
        self.active.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Takes the place of its kind for a new attempt, which can be cancelled from now on. An
    /// attempt of the same kind that still runs is cancelled; [`Entry::run`] waits for its end.
    /// `None` when `id` cannot name an attempt.
    pub fn enter(self: &Arc<Self>, kind: SignInKind, id: &str, window: &str) -> Option<Entry> {
        if !valid_id(id) {
            return None;
        }
        let number = self.entered.fetch_add(1, Ordering::Relaxed);
        let cancellation = CancellationToken::new();
        let finished = CancellationToken::new();
        let previous = self.active().insert(
            kind,
            Attempt {
                number,
                id: id.to_owned(),
                window: window.to_owned(),
                link: None,
                cancellation: cancellation.clone(),
                finished: finished.clone(),
            },
        );
        Some(Entry {
            attempts: Arc::clone(self),
            kind,
            number,
            cancellation,
            finished,
            previous: previous.map(|previous| {
                previous.cancellation.cancel();
                previous.finished
            }),
        })
    }

    /// Runs `work` as the one attempt of its kind and returns its result.
    pub async fn run<T, E, F, Fut>(
        self: &Arc<Self>,
        kind: SignInKind,
        id: &str,
        window: &str,
        work: F,
    ) -> Result<T, AttemptError<E>>
    where
        F: FnOnce(CancellationToken) -> Fut,
        Fut: Future<Output = Result<T, E>>,
    {
        match self.enter(kind, id, window) {
            Some(entry) => entry.run(work).await,
            None => Err(AttemptError::InvalidId),
        }
    }

    /// Keeps the link of the attempt with this id for [`waiting`](Self::waiting).
    pub fn set_link(&self, id: &str, url: &str) {
        for attempt in self
            .active()
            .values_mut()
            .filter(|attempt| attempt.id == id)
        {
            attempt.link = Some(url.to_owned());
        }
    }

    /// The attempt of this kind that runs now.
    pub fn waiting(&self, kind: SignInKind) -> Option<WaitingSignIn> {
        self.active().get(&kind).map(|attempt| WaitingSignIn {
            attempt: attempt.id.clone(),
            url: attempt.link.clone(),
        })
    }

    /// Ends the attempt with this id, if it still runs.
    pub fn cancel(&self, id: &str) {
        for attempt in self.active().values().filter(|attempt| attempt.id == id) {
            attempt.cancellation.cancel();
        }
    }

    /// Ends the attempts a window started: the window was destroyed, or its document replaced.
    pub fn cancel_window(&self, window: &str) {
        for attempt in self
            .active()
            .values()
            .filter(|attempt| attempt.window == window)
        {
            attempt.cancellation.cancel();
        }
    }

    /// Ends every attempt and waits until each is gone. The caller bounds the wait.
    pub async fn shutdown(&self) {
        let waiting: Vec<CancellationToken> = self
            .active()
            .values()
            .map(|attempt| {
                attempt.cancellation.cancel();
                attempt.finished.clone()
            })
            .collect();
        for finished in waiting {
            finished.cancelled().await;
        }
    }

    #[cfg(any(test, feature = "test-support"))]
    pub fn is_idle(&self) -> bool {
        self.active().is_empty()
    }
}

/// Ends the sign-in with this id, if it still runs. Its own command then ends as cancelled.
#[tauri::command]
#[specta::specta]
pub fn cancel_sign_in(attempt: String, state: tauri::State<'_, AppState>) -> Result<(), Error> {
    state.sign_ins.cancel(&attempt);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    type Ended<T> = Result<T, AttemptError<&'static str>>;

    /// An attempt that waits for its cancellation, like a sign-in whose user never comes back.
    async fn waiting(
        attempts: Arc<SignInAttempts>,
        id: &'static str,
        window: &'static str,
        started: tokio::sync::mpsc::UnboundedSender<&'static str>,
    ) -> Ended<&'static str> {
        attempts
            .run(SignInKind::ChatGpt, id, window, |cancellation| async move {
                started.send(id).unwrap();
                cancellation.cancelled().await;
                // What a cancelled sign-in reports is replaced by `cancelled`.
                Err("the browser was given up")
            })
            .await
    }

    async fn within<T>(future: impl Future<Output = T>) -> T {
        tokio::time::timeout(Duration::from_secs(5), future)
            .await
            .expect("the attempt ends")
    }

    #[tokio::test]
    async fn an_attempt_returns_its_result_and_leaves_no_entry() {
        let attempts = Arc::new(SignInAttempts::default());
        let done = attempts
            .run(SignInKind::ChatGpt, "a", "main", |_| async {
                Ok::<_, &str>(7)
            })
            .await;
        assert_eq!(done, Ok(7));
        assert!(attempts.is_idle());
        let failed: Ended<()> = attempts
            .run(SignInKind::ChatGpt, "b", "main", |_| async {
                Err("network")
            })
            .await;
        assert_eq!(failed, Err(AttemptError::Failed("network")));
        assert!(attempts.is_idle());
        for id in ["", "x\ny", &"i".repeat(MAX_ATTEMPT_ID_CHARS + 1)] {
            let refused: Ended<()> = attempts
                .run(SignInKind::ChatGpt, id, "main", |_| async {
                    panic!("an attempt without a usable id never starts")
                })
                .await;
            assert_eq!(refused, Err(AttemptError::InvalidId));
        }
    }

    #[tokio::test]
    async fn cancel_by_id_ends_that_attempt_and_no_other() {
        let attempts = Arc::new(SignInAttempts::default());
        let (started, mut starts) = tokio::sync::mpsc::unbounded_channel();
        let running = tokio::spawn(waiting(attempts.clone(), "first", "main", started));
        assert_eq!(starts.recv().await, Some("first"));
        attempts.cancel("another");
        assert!(!attempts.is_idle());
        attempts.cancel("first");
        assert_eq!(within(running).await.unwrap(), Err(AttemptError::Cancelled));
        assert!(attempts.is_idle());
    }

    #[tokio::test]
    async fn an_attempt_that_succeeds_after_its_cancellation_returns_the_success() {
        let attempts = Arc::new(SignInAttempts::default());
        let canceller = attempts.clone();
        let done = attempts
            .run(
                SignInKind::ChatGpt,
                "a",
                "main",
                |cancellation| async move {
                    canceller.cancel("a");
                    assert!(cancellation.is_cancelled());
                    Ok::<_, &str>(7)
                },
            )
            .await;
        assert_eq!(done, Ok(7));
        assert!(attempts.is_idle());
    }

    #[tokio::test]
    async fn a_new_attempt_ends_the_one_before_it_and_starts_only_when_that_is_gone() {
        let attempts = Arc::new(SignInAttempts::default());
        let (started, mut starts) = tokio::sync::mpsc::unbounded_channel();
        let first = tokio::spawn(waiting(attempts.clone(), "first", "main", started.clone()));
        assert_eq!(starts.recv().await, Some("first"));
        let second = tokio::spawn(waiting(attempts.clone(), "second", "main", started));
        assert_eq!(within(first).await.unwrap(), Err(AttemptError::Cancelled));
        assert_eq!(within(starts.recv()).await, Some("second"));
        // The first one's cancel does not reach its successor.
        attempts.cancel("first");
        assert!(!attempts.is_idle());
        attempts.cancel("second");
        assert_eq!(within(second).await.unwrap(), Err(AttemptError::Cancelled));
        assert!(attempts.is_idle());
    }

    #[tokio::test]
    async fn the_end_of_its_window_ends_an_attempt_and_shutdown_waits_for_all() {
        let attempts = Arc::new(SignInAttempts::default());
        let (started, mut starts) = tokio::sync::mpsc::unbounded_channel();
        let running = tokio::spawn(waiting(
            attempts.clone(),
            "first",
            "report",
            started.clone(),
        ));
        assert_eq!(starts.recv().await, Some("first"));
        attempts.cancel_window("main");
        assert!(!attempts.is_idle());
        attempts.cancel_window("report");
        assert_eq!(within(running).await.unwrap(), Err(AttemptError::Cancelled));

        let running = tokio::spawn(waiting(attempts.clone(), "second", "main", started));
        assert_eq!(starts.recv().await, Some("second"));
        within(attempts.shutdown()).await;
        // Shutdown returned only after the attempt's entry was gone.
        assert!(attempts.is_idle());
        assert_eq!(within(running).await.unwrap(), Err(AttemptError::Cancelled));
        // With nothing running it returns at once.
        within(attempts.shutdown()).await;
    }

    #[tokio::test]
    async fn sign_ins_of_different_kinds_run_side_by_side() {
        let attempts = Arc::new(SignInAttempts::default());
        let (started, mut starts) = tokio::sync::mpsc::unbounded_channel();
        let chatgpt = tokio::spawn(waiting(attempts.clone(), "chatgpt", "main", started));
        assert_eq!(starts.recv().await, Some("chatgpt"));
        let grok = attempts
            .run(SignInKind::Grok, "grok", "main", |_| async {
                Ok::<_, &str>(())
            })
            .await;
        assert_eq!(grok, Ok(()));
        // The other kind's attempt was not ended by it.
        assert!(!attempts.is_idle());
        attempts.cancel("chatgpt");
        assert_eq!(within(chatgpt).await.unwrap(), Err(AttemptError::Cancelled));
    }

    #[tokio::test]
    async fn an_attempt_that_is_dropped_midway_frees_its_place() {
        let attempts = Arc::new(SignInAttempts::default());
        let (started, mut starts) = tokio::sync::mpsc::unbounded_channel();
        let running = tokio::spawn(waiting(attempts.clone(), "first", "main", started.clone()));
        assert_eq!(starts.recv().await, Some("first"));
        running.abort();
        let _ = running.await;
        assert!(attempts.is_idle());
        let next = attempts
            .run(SignInKind::ChatGpt, "next", "main", |_| async {
                Ok::<_, &str>(())
            })
            .await;
        assert_eq!(next, Ok(()));
    }

    #[tokio::test]
    async fn a_running_attempt_is_found_by_its_kind_with_its_link_until_it_ends() {
        let attempts = Arc::new(SignInAttempts::default());
        let (started, mut starts) = tokio::sync::mpsc::unbounded_channel();
        let running = tokio::spawn(waiting(attempts.clone(), "first", "main", started));
        assert_eq!(starts.recv().await, Some("first"));
        let shown = |url: Option<&str>| {
            Some(WaitingSignIn {
                attempt: "first".into(),
                url: url.map(str::to_owned),
            })
        };
        assert_eq!(attempts.waiting(SignInKind::ChatGpt), shown(None));
        assert_eq!(attempts.waiting(SignInKind::ChessRiddle), None);
        attempts.set_link("another", "https://elsewhere.test/");
        assert_eq!(attempts.waiting(SignInKind::ChatGpt), shown(None));
        attempts.set_link("first", "https://provider.test/");
        assert_eq!(
            attempts.waiting(SignInKind::ChatGpt),
            shown(Some("https://provider.test/"))
        );
        attempts.cancel("first");
        assert_eq!(within(running).await.unwrap(), Err(AttemptError::Cancelled));
        assert_eq!(attempts.waiting(SignInKind::ChatGpt), None);
    }

    #[tokio::test]
    async fn an_attempt_cancelled_before_it_starts_never_runs() {
        let attempts = Arc::new(SignInAttempts::default());
        // The one before it takes its time to end.
        let (release, held) = tokio::sync::oneshot::channel::<()>();
        let first = attempts
            .enter(SignInKind::Lichess, "first", "main")
            .unwrap();
        let (started, running) = tokio::sync::oneshot::channel::<()>();
        let first = tokio::spawn(first.run(|_| async move {
            started.send(()).unwrap();
            held.await.unwrap();
            Err::<(), _>("ended late")
        }));
        within(running).await.unwrap();
        let second = attempts
            .enter(SignInKind::Lichess, "second", "main")
            .unwrap();
        let never = |_| async { panic!("a cancelled attempt never starts") };
        let second = tokio::spawn(second.run::<(), &str, _, _>(never));
        attempts.cancel("second");
        tokio::task::yield_now().await;
        // It keeps its place until the first one is gone, so that shutdown waits for both.
        assert!(!second.is_finished() && !attempts.is_idle());
        release.send(()).unwrap();
        assert_eq!(within(first).await.unwrap(), Err(AttemptError::Cancelled));
        assert_eq!(within(second).await.unwrap(), Err(AttemptError::Cancelled));
        assert!(attempts.is_idle());
    }
}
