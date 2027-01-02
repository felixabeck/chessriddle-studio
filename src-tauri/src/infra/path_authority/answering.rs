//! Asks whether a path answers before a section of the authority touches it.
//!
//! A system call on a network mount whose server is gone blocks for as long as the server is, and
//! nothing can take the call back. Under the authority lock it would stop every other path too. The
//! question therefore runs on its own thread, and the caller waits for it without the lock and for a
//! bounded time.
//!
//! An answer proves nothing about the object at the path. The section still does that, under the
//! lock.
use super::*;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};
use std::time::Instant;

/// How long a caller waits, counted from the start of the question. A disk that has to spin up
/// answers within it.
const ANSWER_LIMIT: Duration = Duration::from_secs(10);
/// How long a waiting worker keeps its permit of the blocking gateway.
const PERMIT_GRACE: Duration = Duration::from_millis(100);
/// How long an answer holds. Loops over one folder ask once.
const ANSWER_HOLDS: Duration = Duration::from_secs(1);
const MAX_QUESTIONS_PER_VOLUME: usize = 8;
const CANCELLATION_POLL: Duration = Duration::from_millis(25);

/// What a section is about to touch.
#[derive(Clone, Copy, Debug)]
pub enum Place<'a> {
    /// A stored entry or a dialog grant. An unknown id is not asked for; the section refuses it.
    Stored(&'a PathRef),
    ActiveRoot(FolderSwitchKind),
    /// A path outside the registry, as the user picked it.
    Picked(&'a Path),
}

/// Where a place is now.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Asked {
    id: Option<PathRef>,
    path: PathBuf,
    /// The volume the entry was recorded on.
    volume: Option<u64>,
}

struct Question {
    number: u64,
    /// Set by an answer. A question that ends without one failed.
    answered: Arc<AtomicBool>,
    volume: Option<u64>,
    since: Instant,
    reported: bool,
}

impl Question {
    fn ticket(&self, path: &Path) -> Ticket {
        Ticket {
            path: path.to_path_buf(),
            number: self.number,
            answered: Arc::clone(&self.answered),
        }
    }
}

#[derive(Default)]
struct Questions {
    running: HashMap<PathBuf, Question>,
    answered: HashMap<PathBuf, Instant>,
    next_number: u64,
}

struct Shared {
    questions: Mutex<Questions>,
    ended: Condvar,
    limit: Duration,
    /// Used where the caller's thread has no hook, such as on a blocking worker.
    #[cfg(test)]
    hook: Mutex<Option<RefreshEntryHook>>,
}

impl Shared {
    /// Every change to the questions is a single insertion or removal, so a panic elsewhere leaves
    /// them usable.
    fn questions(&self) -> MutexGuard<'_, Questions> {
        self.questions
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }
}

/// The questions of one authority.
#[derive(Clone)]
pub(super) struct Answers(Arc<Shared>);

/// The question a caller waits for. A path that hangs beyond the volume's share waits for the
/// question of another path there.
#[derive(Clone)]
struct Ticket {
    path: PathBuf,
    number: u64,
    answered: Arc<AtomicBool>,
}

enum Outcome {
    Answered,
    Silent,
}

/// Ends the question also when its thread panics or never started. Only an answer is remembered.
struct Running {
    shared: Arc<Shared>,
    ticket: Ticket,
}

impl Drop for Running {
    fn drop(&mut self) {
        let mut questions = self.shared.questions();
        questions.running.remove(&self.ticket.path);
        let now = Instant::now();
        questions
            .answered
            .retain(|_, at| now.duration_since(*at) < ANSWER_HOLDS);
        if self.ticket.answered.load(Ordering::Acquire) {
            questions.answered.insert(self.ticket.path.clone(), now);
        }
        drop(questions);
        self.shared.ended.notify_all();
    }
}

/// Returns once the file system behind `path` answers. An error is an answer.
///
/// `symlink_metadata` alone can be served from the attribute cache of a mount that is gone;
/// `statfs` asks the server. Neither opens the file: closing a descriptor of an open database would
/// drop the locks SQLite holds on it.
fn ask(path: &Path) {
    let existing = match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.file_type().is_symlink() => return,
        Ok(_) => path,
        // The section looks at the folder of a missing file, and "missing" can be cached as well.
        Err(_) => match path.parent() {
            Some(parent) => parent,
            None => return,
        },
    };
    #[cfg(unix)]
    let _ = rustix::fs::statfs(existing);
    #[cfg(not(unix))]
    let _ = fs::symlink_metadata(existing);
}

impl Answers {
    pub(super) fn new() -> Self {
        Self::with_limit(ANSWER_LIMIT)
    }

    pub(super) fn with_limit(limit: Duration) -> Self {
        Self(Arc::new(Shared {
            questions: Mutex::default(),
            ended: Condvar::new(),
            limit,
            #[cfg(test)]
            hook: Mutex::default(),
        }))
    }

    pub(super) fn deadline(&self) -> Instant {
        Instant::now() + self.0.limit
    }

    /// Starts the question, joins a running one, or returns `None` for a path that just answered.
    fn start(&self, asked: &Asked) -> Result<Option<Ticket>, Error> {
        let mut questions = self.0.questions();
        let now = Instant::now();
        if let Some(question) = questions.running.get(&asked.path) {
            return Ok(Some(question.ticket(&asked.path)));
        }
        if questions
            .answered
            .get(&asked.path)
            .is_some_and(|at| now.duration_since(*at) < ANSWER_HOLDS)
        {
            return Ok(None);
        }
        if asked.volume.is_some() {
            let of_volume = || {
                questions
                    .running
                    .iter()
                    .filter(|(_, question)| question.volume == asked.volume)
            };
            if of_volume().count() >= MAX_QUESTIONS_PER_VOLUME {
                return Ok(of_volume()
                    .max_by_key(|(_, question)| question.number)
                    .map(|(path, question)| question.ticket(path)));
            }
        }
        let number = questions.next_number;
        questions.next_number += 1;
        let question = Question {
            number,
            answered: Arc::default(),
            volume: asked.volume,
            since: now,
            reported: false,
        };
        let ticket = question.ticket(&asked.path);
        questions.running.insert(asked.path.clone(), question);
        drop(questions);

        let running = Running {
            shared: Arc::clone(&self.0),
            ticket: ticket.clone(),
        };
        #[cfg(test)]
        let hook = REFRESH_ENTRY_HOOK
            .with(|slot| slot.borrow().clone())
            .or_else(|| self.0.hook.lock().unwrap().clone())
            .map(|hook| {
                let name = match &asked.id {
                    Some(id) => id.id.clone(),
                    None => asked.path.to_string_lossy().into_owned(),
                };
                (hook, name)
            });
        // When the thread cannot be started, the closure is dropped and `running` ends the question.
        std::thread::Builder::new()
            .name("path-answer".into())
            .spawn(move || {
                let running = running;
                #[cfg(test)]
                if let Some((hook, name)) = hook {
                    hook(&name);
                }
                ask(&running.ticket.path);
                running.ticket.answered.store(true, Ordering::Release);
            })?;
        Ok(Some(ticket))
    }

    fn wait(
        &self,
        ticket: &Ticket,
        deadline: Instant,
        cancellation: Option<&CancellationToken>,
    ) -> Result<Outcome, Error> {
        let started = Instant::now();
        let mut keeps_permit = true;
        let mut questions = self.0.questions();
        loop {
            let now = Instant::now();
            let Some(question) = questions
                .running
                .get_mut(&ticket.path)
                .filter(|question| question.number == ticket.number)
            else {
                return if ticket.answered.load(Ordering::Acquire) {
                    Ok(Outcome::Answered)
                } else {
                    Err(Error::Conflict("a path could not be asked".into()))
                };
            };
            if cancellation.is_some_and(CancellationToken::is_cancelled) {
                return Err(Error::Cancellation);
            }
            let end = deadline.min(question.since + self.0.limit);
            if now >= end {
                if !std::mem::replace(&mut question.reported, true) {
                    log::warn!(
                        "{:?} does not answer, waited {:?}",
                        ticket.path,
                        now.duration_since(question.since)
                    );
                }
                return Ok(Outcome::Silent);
            }
            let mut pause = end.duration_since(now);
            if keeps_permit {
                let grace = started + PERMIT_GRACE;
                if now >= grace {
                    keeps_permit = false;
                    crate::infra::blocking::give_back_permit();
                } else {
                    pause = pause.min(grace.duration_since(now));
                }
            }
            if cancellation.is_some() {
                pause = pause.min(CANCELLATION_POLL);
            }
            questions = self
                .0
                .ended
                .wait_timeout(questions, pause)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
    }

    #[cfg(test)]
    pub(super) fn hang(&self, check: &tests::HangingCheck) {
        *self.0.hook.lock().unwrap() = Some(check.hook());
    }

    #[cfg(test)]
    pub(super) fn forget(&self) {
        let mut questions = self
            .0
            .ended
            .wait_timeout_while(self.0.questions(), tests::PATIENCE, |questions| {
                !questions.running.is_empty()
            })
            .unwrap()
            .0;
        questions.answered.clear();
    }

    #[cfg(test)]
    pub(super) fn running(&self) -> usize {
        self.0.questions().running.len()
    }

    /// Every question runs before the first wait, so several silent places cost one limit.
    fn start_all(&self, places: &[Asked]) -> Result<Vec<Option<Ticket>>, Error> {
        places.iter().map(|asked| self.start(asked)).collect()
    }

    /// Asks for all places at once and returns those that did not answer before `deadline`.
    pub(super) fn silent(
        &self,
        places: Vec<Asked>,
        deadline: Instant,
        cancellation: &CancellationToken,
    ) -> Result<Vec<Asked>, Error> {
        let mut silent = Vec::new();
        let tickets = self.start_all(&places)?;
        for (asked, ticket) in places.into_iter().zip(tickets) {
            let Some(ticket) = ticket else {
                continue;
            };
            if let Outcome::Silent = self.wait(&ticket, deadline, Some(cancellation))? {
                silent.push(asked);
            }
        }
        Ok(silent)
    }

    /// Returns once every place answered.
    pub(super) fn all(
        &self,
        places: &[Asked],
        deadline: Instant,
        cancellation: Option<&CancellationToken>,
    ) -> Result<(), Error> {
        for ticket in self.start_all(places)?.into_iter().flatten() {
            if let Outcome::Silent = self.wait(&ticket, deadline, cancellation)? {
                return Err(does_not_answer());
            }
        }
        Ok(())
    }
}

impl Asked {
    pub(super) fn into_id(self) -> Option<PathRef> {
        self.id
    }

    pub(super) fn into_location(self) -> PathBuf {
        self.path
    }
}

impl PathAuthority {
    /// Where the places are now. One without a readable path is left to the section, which refuses
    /// it.
    pub(super) fn whereabouts(&self, places: &[Place<'_>]) -> Vec<Asked> {
        places
            .iter()
            .filter_map(|place| {
                let id = match place {
                    Place::Picked(path) => {
                        return Some(Asked {
                            id: None,
                            path: path.to_path_buf(),
                            volume: None,
                        })
                    }
                    Place::Stored(id) => id,
                    Place::ActiveRoot(FolderSwitchKind::Database) => {
                        self.active_database_root.as_ref()?
                    }
                    Place::ActiveRoot(FolderSwitchKind::Engine) => {
                        self.active_engine_root.as_ref()?
                    }
                    Place::ActiveRoot(FolderSwitchKind::Puzzle) => {
                        self.active_puzzle_root.as_ref()?
                    }
                };
                let stored = self
                    .persistent
                    .get(&id.id)
                    .or_else(|| self.retired_attachments.get(&id.id))
                    .map(|entry| &entry.stored)
                    .or_else(|| self.dialogs.get(&id.id).map(|grant| &grant.entry.stored))?;
                Some(Asked {
                    id: Some(id.clone()),
                    path: stored.path.to_path().ok()?,
                    volume: Some(stored.identity.a),
                })
            })
            .collect()
    }
}

#[cfg(any(test, feature = "test-support"))]
impl PathAuthority {
    /// Lets the section that starts now touch only what it named, or what is above or below that.
    /// The default folder that a missing active root is replaced by is not known before.
    pub(super) fn name_places(&mut self, places: &[Place<'_>], asked: &[Asked]) {
        let creates_default = places.iter().any(|place| {
            matches!(place, Place::ActiveRoot(_)) && self.whereabouts(&[*place]).is_empty()
        });
        self.named = (!creates_default).then(|| {
            // Stored paths are canonical, a picked one is as the dialog gave it.
            asked
                .iter()
                .flat_map(|asked| {
                    [
                        Some(asked.path.clone()),
                        canonical_binding(&asked.path).ok(),
                    ]
                })
                .flatten()
                .collect()
        });
    }

    pub(super) fn name_nothing(&mut self) {
        self.named = None;
    }

    pub(super) fn assert_named(&self, stored: &StoredEntry) {
        let (Some(named), Ok(path)) = (&self.named, stored.path.to_path()) else {
            return;
        };
        assert!(
            named
                .iter()
                .any(|named| path.starts_with(named) || named.starts_with(&path)),
            "a section touches {path:?} but named only {named:?}; name it in with_paths"
        );
    }
}

pub(crate) fn does_not_answer() -> Error {
    std::io::Error::new(std::io::ErrorKind::TimedOut, "the path does not answer").into()
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::infra::blocking::{BlockingGateway, BLOCKING_GATEWAY_PERMITS};
    use std::sync::mpsc;

    /// Long enough for a loaded machine, and short enough that a test cannot hang.
    pub(crate) const PATIENCE: Duration = Duration::from_secs(30);

    /// Makes the check of some entries, or of some picked paths, hang, as on a mount whose server is gone, until the release.
    /// It works on threads that [`HangingCheck::install`]ed it.
    pub(crate) struct HangingCheck {
        released: Arc<(Mutex<bool>, Condvar)>,
        hook: RefreshEntryHook,
        asked: Mutex<mpsc::Receiver<String>>,
    }

    impl HangingCheck {
        /// Installed on the calling thread.
        pub(crate) fn on(hanging: &str) -> Self {
            let hanging = hanging.to_owned();
            Self::on_all(move |id| id == hanging)
        }

        pub(crate) fn on_all(hangs: impl Fn(&str) -> bool + Send + Sync + 'static) -> Self {
            let released = Arc::new((Mutex::new(false), Condvar::new()));
            let gate = Arc::clone(&released);
            let (sender, asked) = mpsc::channel();
            let hook: RefreshEntryHook = Arc::new(move |id| {
                if hangs(id) {
                    let _ = sender.send(id.to_owned());
                    let (released, changed) = &*gate;
                    let _released = changed.wait_timeout_while(
                        released.lock().unwrap_or_else(PoisonError::into_inner),
                        PATIENCE,
                        |released| !*released,
                    );
                }
            });
            let check = Self {
                released,
                hook,
                asked: Mutex::new(asked),
            };
            check.install();
            check
        }

        pub(crate) fn install(&self) {
            REFRESH_ENTRY_HOOK.with(|slot| *slot.borrow_mut() = Some(Arc::clone(&self.hook)));
        }

        pub(super) fn hook(&self) -> RefreshEntryHook {
            Arc::clone(&self.hook)
        }

        /// Waits until a check hangs.
        pub(crate) fn wait_until_asked(&self) -> String {
            self.asked
                .lock()
                .unwrap()
                .recv_timeout(PATIENCE)
                .expect("nothing asked for the hanging path")
        }

        pub(crate) fn release(&self) {
            let (released, changed) = &*self.released;
            *released.lock().unwrap_or_else(PoisonError::into_inner) = true;
            changed.notify_all();
        }
    }

    impl Drop for HangingCheck {
        fn drop(&mut self) {
            let _ = REFRESH_ENTRY_HOOK.try_with(|slot| {
                if let Ok(mut slot) = slot.try_borrow_mut() {
                    *slot = None;
                }
            });
            self.release();
        }
    }

    const SHORT: Duration = Duration::from_millis(300);

    struct Files {
        dir: tempfile::TempDir,
        shared: SharedPathAuthority,
    }

    impl Files {
        fn new(limit: Duration) -> Self {
            let dir = tempfile::tempdir().unwrap();
            let authority = PathAuthority::open(dir.path().join("registry.json"), vec![]).unwrap();
            Self {
                dir,
                shared: SharedPathAuthority::installed(authority).with_answer_limit(limit),
            }
        }

        fn pgn(&self, name: &str) -> PathRef {
            let path = self.dir.path().join(name);
            fs::write(&path, b"1. e4 *").unwrap();
            self.shared
                .with_mut(|authority| {
                    authority.get_or_create_persistent_file(
                        &path,
                        name,
                        canonical_operations(EntryPurpose::PgnFile),
                    )
                })
                .unwrap()
                .unwrap()
                .id
        }

        fn resolve(&self, id: &PathRef) -> Result<PathBuf, Error> {
            resolve(&self.shared, id)
        }
    }

    fn resolve(shared: &SharedPathAuthority, id: &PathRef) -> Result<PathBuf, Error> {
        shared.with_paths(&[Place::Stored(id)], |authority| {
            let resolved = authority.resolve(id, PathOperation::ReadPgn, &[])?;
            Ok(resolved.target().unwrap().to_path_buf())
        })?
    }

    /// Resolves `id` on another thread and changes the registry while the path is being asked.
    fn resolve_while(
        files: &Files,
        id: &PathRef,
        change: impl FnOnce(&mut PathAuthority),
    ) -> Result<PathBuf, Error> {
        let check = HangingCheck::on(&id.id);
        std::thread::scope(|scope| {
            let resolving = scope.spawn(|| {
                check.install();
                files.resolve(id)
            });
            check.wait_until_asked();
            files.shared.with_mut(change).unwrap();
            check.release();
            resolving.join().unwrap()
        })
    }

    #[test]
    fn a_path_that_hangs_leaves_the_others_usable() {
        let files = Files::new(PATIENCE);
        let (hanging, local) = (files.pgn("hanging.pgn"), files.pgn("local.pgn"));
        let check = HangingCheck::on(&hanging.id);
        std::thread::scope(|scope| {
            let resolving = scope.spawn(|| {
                check.install();
                files.resolve(&hanging)
            });
            check.wait_until_asked();
            let started = Instant::now();
            files.resolve(&local).unwrap();
            assert!(started.elapsed() < PATIENCE / 2, "the local file waited");
            assert!(!resolving.is_finished());
            check.release();
            resolving.join().unwrap().unwrap();
        });
    }

    #[test]
    fn an_entry_removed_while_its_path_is_asked_is_refused() {
        let files = Files::new(PATIENCE);
        let id = files.pgn("game.pgn");
        let result = resolve_while(&files, &id, |authority| {
            authority.persistent.remove(&id.id);
        });
        assert!(
            matches!(result, Err(Error::UnknownPathCapability)),
            "{result:?}"
        );
    }

    #[test]
    fn an_entry_rebound_while_its_path_is_asked_is_refused() {
        let files = Files::new(PATIENCE);
        let id = files.pgn("game.pgn");
        let result = resolve_while(&files, &id, |authority| {
            let entry = authority.persistent.get_mut(&id.id).unwrap();
            entry.stored.identity.b ^= 1;
        });
        assert!(matches!(result, Err(Error::Conflict(_))), "{result:?}");
    }

    #[test]
    fn an_entry_moved_while_its_path_is_asked_is_asked_at_its_new_path() {
        let files = Files::new(PATIENCE);
        let id = files.pgn("old.pgn");
        let moved = files.dir.path().join("new.pgn");
        let asked = Arc::new(Mutex::new(0));
        let check = {
            let asked = Arc::clone(&asked);
            let id = id.id.clone();
            HangingCheck::on_all(move |other| {
                *asked.lock().unwrap() += usize::from(other == id);
                other == id
            })
        };
        let resolved = std::thread::scope(|scope| {
            let resolving = scope.spawn(|| {
                check.install();
                files.resolve(&id)
            });
            check.wait_until_asked();
            fs::rename(files.dir.path().join("old.pgn"), &moved).unwrap();
            files
                .shared
                .with_mut(|authority| {
                    let entry = authority.persistent.get_mut(&id.id).unwrap();
                    entry.stored.path = NativePath::from_path(&canonical_binding(&moved).unwrap());
                })
                .unwrap();
            check.release();
            resolving.join().unwrap()
        });
        assert!(resolved.unwrap().ends_with("new.pgn"));
        assert_eq!(*asked.lock().unwrap(), 2);
    }

    #[test]
    #[should_panic(expected = "name it in with_paths")]
    fn a_section_that_touches_more_than_it_named_fails_its_test() {
        let files = Files::new(PATIENCE);
        let (named, other) = (files.pgn("named.pgn"), files.pgn("other.pgn"));
        let _ = files
            .shared
            .with_paths(&[Place::Stored(&named)], |authority| {
                authority
                    .resolve(&other, PathOperation::ReadPgn, &[])
                    .is_ok()
            });
    }

    #[test]
    fn the_wait_is_bounded_and_the_path_works_again_after_the_answer() {
        let files = Files::new(SHORT);
        let id = files.pgn("game.pgn");
        let check = HangingCheck::on(&id.id);

        assert!(files.resolve(&id).unwrap_err().is_unanswered());
        let started = Instant::now();
        assert!(files.resolve(&id).unwrap_err().is_unanswered());
        assert!(
            started.elapsed() < SHORT,
            "a known silent path waited again"
        );

        check.release();
        let deadline = Instant::now() + PATIENCE;
        while files.resolve(&id).is_err() {
            assert!(Instant::now() < deadline, "the path stayed silent");
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    #[test]
    fn several_silent_paths_cost_one_limit_and_are_named() {
        let files = Files::new(SHORT);
        let ids: Vec<_> = (0..4).map(|n| files.pgn(&format!("{n}.pgn"))).collect();
        let answering = ids[3].id.clone();
        let _check = HangingCheck::on_all(move |id| id != answering);
        let places: Vec<_> = ids.iter().map(Place::Stored).collect();

        let started = Instant::now();
        let silent = files
            .shared
            .wait_for_answers(&places, &CancellationToken::new())
            .unwrap();
        assert!(started.elapsed() < SHORT * 2, "{:?}", started.elapsed());
        assert_eq!(silent, ids[..3]);
    }

    #[test]
    fn a_silent_volume_runs_a_bounded_number_of_questions() {
        let files = Files::new(SHORT);
        let ids: Vec<_> = (0..MAX_QUESTIONS_PER_VOLUME + 3)
            .map(|n| files.pgn(&format!("{n}.pgn")))
            .collect();
        let picked = files.dir.path().join("picked.pgn");
        let hanging = ids.clone();
        let _check = HangingCheck::on_all(move |name| hanging.iter().any(|id| id.id == name));
        let places: Vec<_> = ids.iter().map(Place::Stored).collect();
        let silent = files
            .shared
            .wait_for_answers(&places, &CancellationToken::new())
            .unwrap();
        assert_eq!(silent, ids);
        assert_eq!(files.shared.running_questions(), MAX_QUESTIONS_PER_VOLUME);

        files
            .shared
            .with_paths(&[Place::Picked(&picked)], |_| ())
            .expect("a picked path waited for the question of another");
    }

    #[test]
    fn a_question_that_panics_is_no_answer() {
        let files = Files::new(PATIENCE);
        let id = files.pgn("game.pgn");
        REFRESH_ENTRY_HOOK
            .with(|slot| *slot.borrow_mut() = Some(Arc::new(|_| panic!("question fails"))));
        let failed = files.resolve(&id);
        assert!(matches!(failed, Err(Error::Conflict(_))), "{failed:?}");
        assert_eq!(files.shared.running_questions(), 0);

        let asked = Arc::new(Mutex::new(0));
        let counter = Arc::clone(&asked);
        REFRESH_ENTRY_HOOK.with(|slot| {
            *slot.borrow_mut() = Some(Arc::new(move |_| *counter.lock().unwrap() += 1));
        });
        files.resolve(&id).unwrap();
        REFRESH_ENTRY_HOOK.with(|slot| *slot.borrow_mut() = None);
        assert_eq!(
            *asked.lock().unwrap(),
            1,
            "the failed question was remembered"
        );
    }

    #[test]
    fn a_cancelled_caller_stops_waiting() {
        let files = Files::new(PATIENCE);
        let id = files.pgn("game.pgn");
        let check = HangingCheck::on(&id.id);
        let token = CancellationToken::new();
        std::thread::scope(|scope| {
            let resolving = scope.spawn(|| {
                check.install();
                files
                    .shared
                    .with_paths_cancellable(&[Place::Stored(&id)], &token, |_| {
                        panic!("the section ran")
                    })
            });
            check.wait_until_asked();
            token.cancel();
            assert!(matches!(
                resolving.join().unwrap(),
                Err(Error::Cancellation)
            ));
        });
    }

    #[test]
    fn unavailable_authority_never_runs_the_section() {
        for poisoned in [true, false] {
            let shared = SharedPathAuthority::uninitialized();
            if poisoned {
                shared.poison();
            }
            let expected = if poisoned {
                AuthorityUnavailable::Poisoned
            } else {
                AuthorityUnavailable::Uninitialized
            };
            for result in [
                shared.with_paths(&[], |_| panic!("the section ran")),
                shared.with_paths_cancellable(&[], &CancellationToken::new(), |_| {
                    panic!("the section ran")
                }),
            ] {
                let error: Error = result.unwrap_err();
                assert_eq!(error.to_string(), Error::from(expected).to_string());
            }
        }
    }

    #[tokio::test]
    async fn work_that_waits_for_a_silent_path_leaves_the_gateway_to_others() {
        let files = Files::new(PATIENCE);
        let id = files.pgn("game.pgn");
        let gateway = Arc::new(BlockingGateway::new(BLOCKING_GATEWAY_PERMITS));
        let check = Arc::new(HangingCheck::on(&id.id));
        let waiting: Vec<_> = (0..BLOCKING_GATEWAY_PERMITS)
            .map(|_| {
                let (gateway, check) = (Arc::clone(&gateway), Arc::clone(&check));
                let (shared, id) = (files.shared.clone(), id.clone());
                tokio::spawn(async move {
                    gateway
                        .spawn(move || {
                            check.install();
                            let result = resolve(&shared, &id).map(|_| ());
                            REFRESH_ENTRY_HOOK.with(|slot| *slot.borrow_mut() = None);
                            result
                        })
                        .await
                })
            })
            .collect();
        tokio::task::yield_now().await;
        tokio::time::timeout(PATIENCE / 2, gateway.spawn(|| Ok(())))
            .await
            .expect("the gateway was full")
            .unwrap();
        assert!(waiting.iter().all(|task| !task.is_finished()));
        check.release();
        for task in waiting {
            task.await.unwrap().unwrap();
        }
        tokio::time::timeout(PATIENCE, async {
            for _ in 0..=BLOCKING_GATEWAY_PERMITS {
                gateway.spawn(|| Ok(())).await.unwrap();
            }
        })
        .await
        .unwrap();
    }

    /// Closing any descriptor of a file drops the POSIX locks the process holds on it, and SQLite
    /// holds such locks on open databases.
    #[cfg(target_os = "linux")]
    #[test]
    fn asking_keeps_the_locks_of_an_open_database() {
        use std::os::fd::AsRawFd;
        let file = tempfile::NamedTempFile::new().unwrap();
        // SAFETY: an all-zero `flock` is a valid value; `fcntl` reads and writes only it.
        let fcntl = |file: &fs::File, command, kind: i32| unsafe {
            let mut lock: libc::flock = std::mem::zeroed();
            lock.l_type = kind as libc::c_short;
            assert_eq!(libc::fcntl(file.as_raw_fd(), command, &mut lock), 0);
            i32::from(lock.l_type)
        };
        fcntl(file.as_file(), libc::F_SETLK, libc::F_WRLCK);
        ask(file.path());
        let other = fs::File::open(file.path()).unwrap();
        assert_eq!(
            fcntl(&other, libc::F_OFD_GETLK, libc::F_WRLCK),
            libc::F_WRLCK,
            "the lock is gone"
        );
    }
}
