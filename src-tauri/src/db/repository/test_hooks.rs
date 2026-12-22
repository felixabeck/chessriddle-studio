//! Callbacks tests install at named points of the repository's pool and retirement code.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
};

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum TestHook {
    #[cfg(unix)]
    PreBuild,
    #[cfg(unix)]
    PostBuild,
    #[cfg(unix)]
    PreInsert,
    #[cfg(unix)]
    PreGet,
    BeforePoolGet,
    PoolGetFailed,
    BoundRefusal,
    PostGet,
    AfterProbeCurrent,
    AfterReadRevision,
    WorkerBeforeAdmission,
    WorkerAfterAdmission,
    WorkerBeforeEstablish,
    PredecessorWait,
    WorkerPredecessorWait,
    PredecessorDrained,
    RetirementPublished,
    RetirementCapacityWait,
    RetirementReservedWait,
    VanishedHolderSelected,
    VanishedHoldersRetired,
    BeforeVanishedShmRename,
    BeforeAcquireBound,
    ScanBeforeAdmission,
    ScanAfterEstablish,
    ScanValidationCheckpoint,
    PoolBeyondRetireDeadline,
    PoolBeforeFailureArbitration,
    PoolAfterFirstRequest,
    #[cfg(unix)]
    AfterBumpOp,
    #[cfg(unix)]
    BeforeRevisionBump,
}

#[derive(Default)]
pub(crate) struct TestHooks {
    generation: u64,
    scope: Option<PathBuf>,
    pub(super) by_path: HashMap<(TestHook, PathBuf), Box<dyn FnMut() + Send>>,
    #[cfg(unix)]
    pub(crate) pre_build: Option<Box<dyn FnMut() + Send>>,
    #[cfg(unix)]
    pub(crate) post_build: Option<Box<dyn FnMut() + Send>>,
    #[cfg(unix)]
    pub(crate) pre_insert: Option<Box<dyn FnMut() + Send>>,
    #[cfg(unix)]
    pub(crate) pre_get: Option<Box<dyn FnMut() + Send>>,
    pub(crate) before_pool_get: Option<Box<dyn FnMut() + Send>>,
    pub(crate) pool_get_failed: Option<Box<dyn FnMut() + Send>>,
    pub(crate) bound_refusal: Option<Box<dyn FnMut() + Send>>,
    pub(crate) post_get: Option<Box<dyn FnMut() + Send>>,
    pub(crate) after_probe_current: Option<Box<dyn FnMut(usize) + Send>>,
    pub(crate) after_read_revision: Option<Box<dyn FnMut() + Send>>,
    pub(super) worker_before_admission: Option<Box<dyn FnMut() + Send>>,
    pub(super) worker_after_admission: Option<Box<dyn FnMut() + Send>>,
    pub(super) worker_before_establish: Option<Box<dyn FnMut() + Send>>,
    pub(super) predecessor_wait: Option<Box<dyn FnMut() + Send>>,
    pub(super) worker_predecessor_wait: Option<Box<dyn FnMut() + Send>>,
    pub(super) predecessor_drained: Option<Box<dyn FnMut() + Send>>,
    pub(super) retirement_published: Option<Box<dyn FnMut() + Send>>,
    pub(super) retirement_capacity_wait: Option<Box<dyn FnMut() + Send>>,
    pub(super) retirement_reserved_wait: Option<Box<dyn FnMut() + Send>>,
    pub(super) scan_before_admission: Option<Box<dyn FnMut() + Send>>,
    pub(super) scan_after_establish: Option<Box<dyn FnMut() + Send>>,
    pub(super) scan_validation_checkpoint: Option<Box<dyn FnMut() + Send>>,
    pub(super) pool_beyond_retire_deadline: Option<Box<dyn FnMut() + Send>>,
    #[cfg(unix)]
    pub(crate) after_bump_op: Option<Box<dyn FnMut() + Send>>,
    #[cfg(unix)]
    pub(crate) before_revision_bump: Option<Box<dyn FnMut() + Send>>,
    pub(crate) probe_current_count: usize,
}

pub(super) static TEST_HOOKS: std::sync::OnceLock<std::sync::Mutex<TestHooks>> =
    std::sync::OnceLock::new();

static TEST_HOOK_SERIAL: std::sync::Mutex<()> = std::sync::Mutex::new(());

static NEXT_TEST_HOOK_GENERATION: std::sync::atomic::AtomicU64 =
    std::sync::atomic::AtomicU64::new(1);

fn test_hook_scope_matches(hooks: &TestHooks, path: &Path) -> bool {
    let normalized_path = normalize_test_hook_path(path);
    hooks
        .scope
        .as_deref()
        .is_some_and(|scope| normalized_path.starts_with(scope))
}

pub(super) fn normalize_test_hook_path(scope: &Path) -> PathBuf {
    if scope.is_dir() {
        return scope.canonicalize().unwrap_or_else(|_| scope.to_path_buf());
    }

    let Some(file_name) = scope.file_name().filter(|name| !name.is_empty()) else {
        return scope.to_path_buf();
    };
    let parent = scope
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    std::fs::canonicalize(parent)
        .map(|parent| parent.join(file_name))
        .unwrap_or_else(|_| scope.to_path_buf())
}

pub(crate) struct TestHooksGuard {
    previous: Option<TestHooks>,
    _serial: std::sync::MutexGuard<'static, ()>,
}

pub(crate) fn configure_test_hooks(
    scope: impl AsRef<Path>,
    configure: impl FnOnce(&mut TestHooks),
) -> TestHooksGuard {
    let serial = TEST_HOOK_SERIAL
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let scope = normalize_test_hook_path(scope.as_ref());
    let generation = NEXT_TEST_HOOK_GENERATION.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let mut guard = TestHooksGuard {
        previous: None,
        _serial: serial,
    };
    let hooks_mutex = TEST_HOOKS.get_or_init(|| std::sync::Mutex::new(TestHooks::default()));
    let mut hooks = hooks_mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    guard.previous = Some(std::mem::take(&mut *hooks));
    hooks.generation = generation;
    hooks.scope = Some(scope);
    configure(&mut hooks);
    guard
}

impl Drop for TestHooksGuard {
    fn drop(&mut self) {
        let Some(previous) = self.previous.take() else {
            return;
        };
        if let Some(hooks) = TEST_HOOKS.get() {
            let mut hooks = hooks
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let _ = std::mem::replace(&mut *hooks, previous);
        }
    }
}

pub(crate) fn run_test_hook(hook: TestHook, path: &Path) {
    match hook {
        #[cfg(unix)]
        TestHook::PreBuild | TestHook::PostBuild | TestHook::PreInsert | TestHook::PreGet => {
            run_noarg_test_hook(hook, path)
        }
        TestHook::BeforePoolGet
        | TestHook::PoolGetFailed
        | TestHook::BoundRefusal
        | TestHook::PostGet => run_noarg_test_hook(hook, path),
        TestHook::AfterProbeCurrent => run_after_probe_current_test_hook(path),
        TestHook::AfterReadRevision => run_noarg_test_hook(hook, path),
        TestHook::WorkerBeforeAdmission
        | TestHook::WorkerAfterAdmission
        | TestHook::WorkerBeforeEstablish
        | TestHook::PredecessorWait
        | TestHook::WorkerPredecessorWait
        | TestHook::PredecessorDrained
        | TestHook::RetirementPublished
        | TestHook::RetirementCapacityWait
        | TestHook::RetirementReservedWait
        | TestHook::VanishedHolderSelected
        | TestHook::VanishedHoldersRetired
        | TestHook::BeforeVanishedShmRename
        | TestHook::BeforeAcquireBound
        | TestHook::ScanBeforeAdmission
        | TestHook::ScanAfterEstablish
        | TestHook::ScanValidationCheckpoint
        | TestHook::PoolBeyondRetireDeadline
        | TestHook::PoolBeforeFailureArbitration
        | TestHook::PoolAfterFirstRequest => run_noarg_test_hook(hook, path),
        #[cfg(unix)]
        TestHook::AfterBumpOp => run_noarg_test_hook(hook, path),
        #[cfg(unix)]
        TestHook::BeforeRevisionBump => run_noarg_test_hook(hook, path),
    }
}

fn run_noarg_test_hook(hook: TestHook, path: &Path) {
    let hooks_mutex = TEST_HOOKS.get_or_init(|| std::sync::Mutex::new(TestHooks::default()));
    let mut hooks = hooks_mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if !test_hook_scope_matches(&hooks, path) {
        return;
    }
    let mut callback = hooks
        .by_path
        .remove(&(hook, normalize_test_hook_path(path)))
        .or_else(|| match hook {
            #[cfg(unix)]
            TestHook::PreBuild => hooks.pre_build.take(),
            #[cfg(unix)]
            TestHook::PostBuild => hooks.post_build.take(),
            #[cfg(unix)]
            TestHook::PreInsert => hooks.pre_insert.take(),
            #[cfg(unix)]
            TestHook::PreGet => hooks.pre_get.take(),
            TestHook::BeforePoolGet => hooks.before_pool_get.take(),
            TestHook::PoolGetFailed => hooks.pool_get_failed.take(),
            TestHook::BoundRefusal => hooks.bound_refusal.take(),
            TestHook::PostGet => hooks.post_get.take(),
            TestHook::AfterProbeCurrent
            | TestHook::PoolBeforeFailureArbitration
            | TestHook::PoolAfterFirstRequest
            | TestHook::VanishedHolderSelected
            | TestHook::VanishedHoldersRetired
            | TestHook::BeforeVanishedShmRename
            | TestHook::BeforeAcquireBound => None,
            TestHook::AfterReadRevision => hooks.after_read_revision.take(),
            TestHook::WorkerBeforeAdmission => hooks.worker_before_admission.take(),
            TestHook::WorkerAfterAdmission => hooks.worker_after_admission.take(),
            TestHook::WorkerBeforeEstablish => hooks.worker_before_establish.take(),
            TestHook::PredecessorWait => hooks.predecessor_wait.take(),
            TestHook::WorkerPredecessorWait => hooks.worker_predecessor_wait.take(),
            TestHook::PredecessorDrained => hooks.predecessor_drained.take(),
            TestHook::RetirementPublished => hooks.retirement_published.take(),
            TestHook::RetirementCapacityWait => hooks.retirement_capacity_wait.take(),
            TestHook::RetirementReservedWait => hooks.retirement_reserved_wait.take(),
            TestHook::ScanBeforeAdmission => hooks.scan_before_admission.take(),
            TestHook::ScanAfterEstablish => hooks.scan_after_establish.take(),
            TestHook::ScanValidationCheckpoint => hooks.scan_validation_checkpoint.take(),
            TestHook::PoolBeyondRetireDeadline => hooks.pool_beyond_retire_deadline.take(),
            #[cfg(unix)]
            TestHook::AfterBumpOp => hooks.after_bump_op.take(),
            #[cfg(unix)]
            TestHook::BeforeRevisionBump => hooks.before_revision_bump.take(),
        });
    let generation = hooks.generation;
    drop(hooks);
    if let Some(mut callback_fn) = callback.take() {
        callback_fn();
        let mut hooks = hooks_mutex
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if hooks.generation == generation {
            match hook {
                #[cfg(unix)]
                TestHook::PreBuild => hooks.pre_build = Some(callback_fn),
                #[cfg(unix)]
                TestHook::PostBuild => hooks.post_build = Some(callback_fn),
                #[cfg(unix)]
                TestHook::PreInsert => hooks.pre_insert = Some(callback_fn),
                #[cfg(unix)]
                TestHook::PreGet => hooks.pre_get = Some(callback_fn),
                TestHook::BeforePoolGet | TestHook::PoolGetFailed | TestHook::BoundRefusal => {}
                TestHook::PostGet | TestHook::AfterProbeCurrent => {}
                TestHook::AfterReadRevision => hooks.after_read_revision = Some(callback_fn),
                TestHook::WorkerBeforeAdmission
                | TestHook::WorkerAfterAdmission
                | TestHook::WorkerBeforeEstablish
                | TestHook::WorkerPredecessorWait
                | TestHook::PredecessorDrained
                | TestHook::RetirementPublished
                | TestHook::RetirementCapacityWait
                | TestHook::RetirementReservedWait
                | TestHook::ScanBeforeAdmission
                | TestHook::ScanAfterEstablish
                | TestHook::ScanValidationCheckpoint
                | TestHook::PoolBeyondRetireDeadline
                | TestHook::PoolBeforeFailureArbitration
                | TestHook::PoolAfterFirstRequest => {}
                TestHook::VanishedHolderSelected
                | TestHook::VanishedHoldersRetired
                | TestHook::BeforeVanishedShmRename
                | TestHook::BeforeAcquireBound => {
                    hooks
                        .by_path
                        .insert((hook, normalize_test_hook_path(path)), callback_fn);
                }
                TestHook::PredecessorWait => hooks.predecessor_wait = Some(callback_fn),
                #[cfg(unix)]
                TestHook::AfterBumpOp => hooks.after_bump_op = Some(callback_fn),
                #[cfg(unix)]
                TestHook::BeforeRevisionBump => hooks.before_revision_bump = Some(callback_fn),
            }
        }
    }
}

fn run_after_probe_current_test_hook(path: &Path) {
    let hooks_mutex = TEST_HOOKS.get_or_init(|| std::sync::Mutex::new(TestHooks::default()));
    let mut hooks = hooks_mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if !test_hook_scope_matches(&hooks, path) {
        return;
    }
    hooks.probe_current_count = hooks.probe_current_count.saturating_add(1);
    let (mut callback, count, generation) = (
        hooks.after_probe_current.take(),
        hooks.probe_current_count,
        hooks.generation,
    );
    drop(hooks);
    if let Some(mut callback_fn) = callback.take() {
        callback_fn(count);
        let mut hooks = hooks_mutex
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if hooks.generation == generation {
            hooks.after_probe_current = Some(callback_fn);
        }
    }
}
