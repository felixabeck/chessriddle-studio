//! Checks the stored entries at startup without letting one that never answers hold the window.
//!
//! A path on a network mount whose server is gone can block in the kernel for good, and no call
//! can take such a check back. The checks therefore run on their own threads, and startup waits
//! only so long for them. A result that comes later is adopted at the next use of the authority.
//! An entry without a result stays `Unavailable`. Resolving it proves it again; the other startup
//! steps leave it alone.
use super::*;
use std::sync::{mpsc, Mutex, PoisonError};

/// How long the window waits. Local disks answer within milliseconds.
pub(super) const STARTUP_CHECK_WAIT: Duration = Duration::from_secs(1);
/// A volume that hangs keeps its worker, the others go on.
const MAX_CHECK_WORKERS: usize = 8;

/// The entry as it was stored and as its check left it.
pub(super) struct CheckedEntry {
    before: StoredEntry,
    after: Entry,
}

impl CheckedEntry {
    fn check(before: StoredEntry) -> Self {
        let mut after = Entry {
            stored: before.clone(),
            availability: PathAvailability::Unavailable,
        };
        refresh_entry(&mut after);
        rebind_legacy_entry(&mut after);
        Self { before, after }
    }
}

/// Checks still running. Dropping it ends every worker after its current entry; a worker that
/// hangs ends with the process.
pub(super) struct StartupChecks {
    results: mpsc::Receiver<CheckedEntry>,
    /// Entries without a result, also when their worker is gone.
    outstanding: BTreeSet<String>,
}

impl StartupChecks {
    fn start(entries: Vec<StoredEntry>) -> Self {
        let outstanding = entries.iter().map(|entry| entry.id.id.clone()).collect();
        // Entries of one volume answer or hang together, so they share a worker.
        let mut volumes: BTreeMap<u64, Vec<StoredEntry>> = BTreeMap::new();
        for entry in entries {
            volumes.entry(entry.identity.a).or_default().push(entry);
        }
        let workers = volumes.len().min(MAX_CHECK_WORKERS);
        let queue = Arc::new(Mutex::new(volumes.into_values().collect::<Vec<_>>()));
        let (sender, results) = mpsc::channel();
        for _ in 0..workers {
            let (queue, sender) = (Arc::clone(&queue), sender.clone());
            #[cfg(test)]
            let hook = REFRESH_ENTRY_HOOK.with(|slot| slot.borrow().clone());
            let spawned = std::thread::Builder::new()
                .name("startup-path-check".into())
                .spawn(move || {
                    #[cfg(test)]
                    REFRESH_ENTRY_HOOK.with(|slot| *slot.borrow_mut() = hook);
                    run_worker(&queue, &sender);
                });
            if let Err(error) = spawned {
                log::warn!("a stored path check could not be started: {error}");
            }
        }
        Self {
            results,
            outstanding,
        }
    }

    /// The results that arrive until `deadline`, or until every entry has one.
    fn receive_until(&mut self, deadline: std::time::Instant) -> Vec<CheckedEntry> {
        let mut checked = Vec::new();
        while !self.outstanding.is_empty() {
            let left = deadline.saturating_duration_since(std::time::Instant::now());
            match self.results.recv_timeout(left) {
                Ok(result) => {
                    self.outstanding.remove(&result.before.id.id);
                    checked.push(result);
                }
                Err(mpsc::RecvTimeoutError::Timeout | mpsc::RecvTimeoutError::Disconnected) => {
                    break;
                }
            }
        }
        checked
    }
}

fn run_worker(queue: &Mutex<Vec<Vec<StoredEntry>>>, results: &mpsc::Sender<CheckedEntry>) {
    loop {
        let volume = queue.lock().unwrap_or_else(PoisonError::into_inner).pop();
        let Some(volume) = volume else {
            return;
        };
        for entry in volume {
            if results.send(CheckedEntry::check(entry)).is_err() {
                return;
            }
        }
    }
}

impl PathAuthority {
    /// Checks every stored entry and rebinds legacy spellings. `wait` bounds the time this takes;
    /// `None` checks on the calling thread and waits for every entry.
    pub(super) fn check_stored_entries(&mut self, wait: Option<Duration>) {
        let entries: Vec<_> = self
            .persistent
            .values()
            .filter(|entry| entry.stored.class != PathClass::AppOwnedRoot)
            .map(|entry| entry.stored.clone())
            .collect();
        let Some(wait) = wait else {
            self.adopt_checked_entries(entries.into_iter().map(CheckedEntry::check).collect());
            return;
        };
        let deadline = std::time::Instant::now() + wait;
        let mut checks = StartupChecks::start(entries);
        let checked = checks.receive_until(deadline);
        if !checks.outstanding.is_empty() {
            log::warn!(
                "startup continues without a check of the stored paths {:?}, waited up to {wait:?}",
                checks.outstanding
            );
            self.startup_checks = Some(checks);
        }
        self.adopt_checked_entries(checked);
    }

    pub(super) fn startup_check_is_outstanding(&self, id: &str) -> bool {
        self.startup_checks
            .as_ref()
            .is_some_and(|checks| checks.outstanding.contains(id))
    }

    /// Takes over the checks that finished since the last call. Never waits.
    pub(super) fn adopt_late_checks(&mut self) {
        let Some(mut checks) = self.startup_checks.take() else {
            return;
        };
        let checked = checks.receive_until(std::time::Instant::now());
        if !checks.outstanding.is_empty() {
            self.startup_checks = Some(checks);
        }
        self.adopt_checked_entries(checked);
    }

    /// An entry that changed since its check started keeps what it has now.
    fn adopt_checked_entries(&mut self, checked: Vec<CheckedEntry>) {
        let mut rebound_ids = Vec::new();
        for CheckedEntry { before, after } in checked {
            if after.availability != PathAvailability::Available {
                continue;
            }
            let Some(entry) = self.persistent.get_mut(&before.id.id) else {
                continue;
            };
            if entry.stored != before {
                continue;
            }
            if after.stored != before {
                rebound_ids.push(before.id.id);
            }
            *entry = after;
        }
        if rebound_ids.is_empty() {
            return;
        }
        let durability = self.commit_registry(
            self.persistent.clone(),
            self.active_database_root.clone(),
            self.active_puzzle_root.clone(),
            self.active_engine_root.clone(),
            self.pending_artifacts.clone(),
            None,
            true,
        );
        if let Err(error) = durability {
            log::warn!(
                "legacy path rebinding could not be persisted for entries {:?}: {}",
                rebound_ids,
                error.category()
            );
        }
    }
}

/// Stores the canonical spelling and the parent identity that older versions left out, once the
/// entry proves to be the same object.
fn rebind_legacy_entry(entry: &mut Entry) {
    let path = match entry.stored.path.to_path() {
        Ok(path) => path,
        Err(error) => {
            entry.availability = PathAvailability::Unavailable;
            log::warn!(
                "legacy path rebinding skipped for entry {}: {}",
                entry.stored.id.id,
                error.category()
            );
            return;
        }
    };
    let needs_parent_upgrade = !entry.stored.target_is_dir
        && has_normal_leaf(&path)
        && entry.stored.parent_identity.is_none();
    let spelling_needs_rebinding = match classify_canonical_binding(&path) {
        CanonicalBindingStatus::Canonical if !needs_parent_upgrade => return,
        CanonicalBindingStatus::Leafless => return,
        CanonicalBindingStatus::Canonical => false,
        CanonicalBindingStatus::NeedsRebinding => true,
        CanonicalBindingStatus::Failed(error) => {
            entry.availability = PathAvailability::Unavailable;
            log::warn!(
                "legacy path rebinding skipped for entry {} at {:?}: {}",
                entry.stored.id.id,
                path,
                error.category()
            );
            return;
        }
    };
    let shape = AcquireShape::for_persistent_class(
        entry.stored.class,
        parent_access_for_operations(&entry.stored.operations),
    );
    let acquired = match acquire_target(&path, shape) {
        Ok(acquired) => acquired,
        Err(error) => {
            entry.availability = PathAvailability::Unavailable;
            log::warn!(
                "legacy {} skipped for entry {} at {:?}: {}",
                if spelling_needs_rebinding {
                    "path rebinding"
                } else {
                    "parent identity upgrade"
                },
                entry.stored.id.id,
                path,
                error.category()
            );
            return;
        }
    };
    if acquired.identity != entry.stored.identity {
        entry.availability = PathAvailability::Unavailable;
        log::warn!(
            "legacy path rebinding skipped for entry {} at {:?}: identity changed",
            entry.stored.id.id,
            path
        );
        return;
    }
    if let Some(expected_parent) = entry.stored.parent_identity.as_ref() {
        if acquired.parent_identity.as_ref() != Some(expected_parent) {
            entry.availability = PathAvailability::Unavailable;
            log::warn!(
                "legacy path rebinding skipped for entry {} at {:?}: parent identity changed",
                entry.stored.id.id,
                path
            );
            return;
        }
    } else if needs_parent_upgrade {
        let Some(parent_identity) = acquired.parent_identity.clone() else {
            entry.availability = PathAvailability::Unavailable;
            log::warn!(
                "legacy parent identity upgrade skipped for entry {} at {:?}: parent is unavailable",
                entry.stored.id.id,
                path
            );
            return;
        };
        entry.stored.parent_identity = Some(parent_identity);
    }
    entry.stored.path = NativePath::from_path(&acquired.path);
    entry.availability = PathAvailability::Available;
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Condvar;
    use std::time::Instant;

    /// Long enough for a loaded machine, and short enough that a test cannot hang.
    const PATIENCE: Duration = Duration::from_secs(30);

    #[cfg(target_os = "macos")]
    const NO_LAUNCH_ROOT: LaunchRootArgument = None;
    #[cfg(not(target_os = "macos"))]
    const NO_LAUNCH_ROOT: LaunchRootArgument = ();

    /// Makes the check of one entry hang, as on a mount whose server is gone, until the release.
    struct HangingCheck(Arc<(Mutex<bool>, Condvar)>);

    impl HangingCheck {
        fn on(hanging: &str) -> Self {
            let released = Arc::new((Mutex::new(false), Condvar::new()));
            let (hanging, gate) = (hanging.to_owned(), Arc::clone(&released));
            REFRESH_ENTRY_HOOK.with(|slot| {
                *slot.borrow_mut() = Some(Arc::new(move |id| {
                    if id == hanging {
                        let (released, changed) = &*gate;
                        let _released = changed
                            .wait_timeout_while(released.lock().unwrap(), PATIENCE, |released| {
                                !*released
                            })
                            .unwrap();
                    }
                }));
            });
            Self(released)
        }

        fn release(&self) {
            let (released, changed) = &*self.0;
            *released.lock().unwrap() = true;
            changed.notify_all();
        }
    }

    impl Drop for HangingCheck {
        fn drop(&mut self) {
            REFRESH_ENTRY_HOOK.with(|slot| *slot.borrow_mut() = None);
            self.release();
        }
    }

    struct Stored {
        dir: tempfile::TempDir,
        authority: PathAuthority,
    }

    impl Stored {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            let authority = PathAuthority::open_with_launch_root_argument(
                dir.path().join("registry.json"),
                vec![],
                Arc::new(SystemClock),
                DEFAULT_DIALOG_CAPACITY,
                NO_LAUNCH_ROOT,
                None,
            )
            .unwrap();
            Self { dir, authority }
        }

        fn pgn(&mut self, name: &str) -> PathRef {
            let path = self.dir.path().join(name);
            fs::write(&path, b"1. e4 *").unwrap();
            self.authority
                .get_or_create_persistent_file(
                    &path,
                    name,
                    canonical_operations(EntryPurpose::PgnFile),
                )
                .unwrap()
                .id
        }

        fn change(&mut self, id: &PathRef, change: impl FnOnce(&mut StoredEntry)) {
            change(&mut self.authority.persistent.get_mut(&id.id).unwrap().stored);
            self.authority.save().unwrap();
        }

        /// The next start, as `main` does it.
        fn start(self) -> (tempfile::TempDir, PathAuthority) {
            let registry = self.authority.registry_path.clone();
            drop(self.authority);
            let authority = PathAuthority::open_for_app(registry, vec![], NO_LAUNCH_ROOT).unwrap();
            (self.dir, authority)
        }
    }

    fn adopt_until(authority: &mut PathAuthority, done: impl Fn(&PathAuthority) -> bool) {
        let deadline = Instant::now() + PATIENCE;
        while !done(authority) {
            assert!(Instant::now() < deadline, "the checks did not finish");
            std::thread::sleep(Duration::from_millis(5));
            authority.adopt_late_checks();
        }
    }

    fn is_available(authority: &PathAuthority, id: &PathRef) -> bool {
        authority.persistent[&id.id].availability == PathAvailability::Available
    }

    #[test]
    fn a_path_that_never_answers_holds_neither_the_start_nor_another_volume() {
        let mut stored = Stored::new();
        let (mut hanging, mut local) = (stored.pgn("first.pgn"), stored.pgn("second.pgn"));
        // Entries are checked in the order of their ids: a shared worker would meet the hanging
        // one first.
        if local.id < hanging.id {
            std::mem::swap(&mut hanging, &mut local);
        }
        stored.change(&hanging, |entry| entry.identity.a ^= 1);
        let check = HangingCheck::on(&hanging.id);

        let started = Instant::now();
        let (_dir, mut authority) = stored.start();
        assert!(started.elapsed() < PATIENCE / 2, "the start waited");

        assert!(authority.startup_check_is_outstanding(&hanging.id));
        adopt_until(&mut authority, |authority| is_available(authority, &local));
        assert!(authority
            .resolve(&local, PathOperation::ReadPgn, &[])
            .is_ok());
        assert!(authority.startup_check_is_outstanding(&hanging.id));
        drop(check);
    }

    /// Runs `access` as one of the two ways every command reaches the authority.
    type Access = fn(&SharedPathAuthority, &mut dyn FnMut(&mut PathAuthority));

    #[test]
    fn a_late_answer_is_adopted_and_stored_by_the_next_access() {
        let accesses: [Access; 2] = [
            |shared, access| shared.with_mut(access).unwrap(),
            |shared, access| {
                shared
                    .with_mut_cancellable(&CancellationToken::new(), access)
                    .unwrap()
                    .unwrap();
            },
        ];
        for access in accesses {
            let mut stored = Stored::new();
            let late = stored.pgn("late.pgn");
            let parent = stored.authority.persistent[&late.id]
                .stored
                .parent_identity
                .clone();
            assert!(parent.is_some());
            stored.change(&late, |entry| entry.parent_identity = None);
            let check = HangingCheck::on(&late.id);
            let (_dir, authority) = stored.start();
            assert!(!is_available(&authority, &late));
            let registry = authority.registry_path.clone();
            let shared = SharedPathAuthority::installed(authority);

            check.release();
            let deadline = Instant::now() + PATIENCE;
            let mut adopted = false;
            while !adopted {
                assert!(Instant::now() < deadline, "the answer was not adopted");
                std::thread::sleep(Duration::from_millis(5));
                access(&shared, &mut |authority| {
                    adopted = is_available(authority, &late);
                    assert_eq!(adopted, authority.startup_checks.is_none());
                });
            }

            let decoded = registry_load::decode_registry(&fs::read(registry).unwrap()).unwrap();
            assert_eq!(decoded.persistent[&late.id].stored.parent_identity, parent);
        }
    }

    #[test]
    fn an_entry_whose_worker_is_gone_still_counts_as_unanswered() {
        let mut checks = StartupChecks {
            results: mpsc::channel().1,
            outstanding: BTreeSet::from(["lost".to_owned()]),
        };
        assert!(checks.receive_until(Instant::now() + PATIENCE).is_empty());
        assert_eq!(checks.outstanding, BTreeSet::from(["lost".to_owned()]));
    }

    #[test]
    fn a_late_answer_leaves_an_entry_that_changed_meanwhile() {
        let mut stored = Stored::new();
        let late = stored.pgn("late.pgn");
        stored.change(&late, |entry| entry.parent_identity = None);
        let check = HangingCheck::on(&late.id);
        let (dir, mut authority) = stored.start();
        let moved = NativePath::from_path(&dir.path().join("moved.pgn"));
        authority.persistent.get_mut(&late.id).unwrap().stored.path = moved.clone();

        check.release();
        adopt_until(&mut authority, |authority| {
            authority.startup_checks.is_none()
        });
        let entry = &authority.persistent[&late.id];
        assert_eq!(entry.stored.path, moved);
        assert_eq!(entry.stored.parent_identity, None);
        assert_eq!(entry.availability, PathAvailability::Unavailable);
    }

    #[test]
    fn an_unanswered_folder_is_described_by_a_check_of_its_own() {
        let mut stored = Stored::new();
        let library = stored.dir.path().join("library");
        fs::create_dir(&library).unwrap();
        let handle = stored
            .authority
            .get_or_create_file_workspace_root(&library, "Library", None)
            .unwrap();
        let check = HangingCheck::on(&handle.path_ref().id);
        let (_dir, mut authority) = stored.start();
        assert!(!is_available(&authority, handle.path_ref()));

        drop(check);
        let descriptor = authority.file_workspace_descriptor(handle).unwrap();
        assert_eq!(descriptor.availability, PathAvailability::Available);
    }

    #[test]
    fn an_unanswered_engine_on_another_volume_is_not_looked_up_below_a_folder() {
        let mut stored = Stored::new();
        let mut engine = |name: &str| {
            let id = stored.pgn(name);
            stored.change(&id, |entry| {
                entry.purpose = Some(EntryPurpose::EngineExecutable);
                entry.operations = canonical_operations(EntryPurpose::EngineExecutable);
            });
            id
        };
        let (elsewhere, here) = (engine("elsewhere"), engine("here"));
        let folder = stored.authority.persistent[&here.id]
            .stored
            .parent_identity
            .clone()
            .unwrap();
        stored.change(&elsewhere, |entry| entry.identity.a ^= 1);
        let source = (folder.a, folder.b);
        let found = |authority: &PathAuthority| authority.collect_engine_refs_under_root(source).0;
        assert_eq!(
            found(&stored.authority),
            std::collections::HashSet::from([elsewhere.clone(), here.clone()])
        );

        let check = HangingCheck::on(&elsewhere.id);
        let (_dir, authority) = stored.start();
        assert_eq!(found(&authority), std::collections::HashSet::from([here]));
        drop(check);
    }

    #[cfg(unix)]
    #[test]
    fn a_download_below_an_unanswered_folder_stays_pending_for_the_next_start() {
        let dir = tempfile::tempdir().unwrap();
        let (registry, _) = super::super::tests::registry_with_recoverable_artifact(&dir, "real");
        let open =
            || PathAuthority::open_for_app(registry.clone(), vec![], NO_LAUNCH_ROOT).unwrap();
        let check = HangingCheck::on("legacy-pending-root");
        assert_eq!(open().pending_artifacts.len(), 1);
        drop(check);

        let mut authority = open();
        adopt_until(&mut authority, |authority| {
            authority.startup_checks.is_none()
        });
        assert!(authority.pending_artifacts.is_empty());
    }
}
