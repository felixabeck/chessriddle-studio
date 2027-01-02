//! The application's own directories: the app-data and home parents, the default folders under
//! them, the bundled resources, and the lock that admits one process per app-data directory.
use super::*;
use tauri::Manager as _;

/// One of the application's own default root directories under its app-data directory.
/// The set is closed on purpose: the leaf is one half of the security property, so a caller
/// can name only a directory the application itself defines; the declared mode is the other half.
/// [`AppDataDir`] fixes the parent.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AppOwnedDefaultRoot {
    Collections,
    Databases,
    Engines,
    EngineImages,
    Puzzles,
    Credentials,
    Practice,
    UnsavedGames,
    WorkspaceSession,
    LibrarySync,
    ScoresheetPhotos,
    Coach,
    VersionHistory,
    PositionStatistics,
    /// Downloaded endgame table sets.
    EndgameTables,
    /// Downloaded recordings of the voice output.
    VoiceClips,
    /// The speech helper, the recognizer and the voices the Coach's voice downloads.
    Speech,
    #[cfg(target_os = "macos")]
    EngineLaunch,
}

impl AppOwnedDefaultRoot {
    #[cfg(all(test, unix))]
    pub(crate) const ALL: &[Self] = &[
        Self::Collections,
        Self::Databases,
        Self::Engines,
        Self::EngineImages,
        Self::Puzzles,
        Self::Credentials,
        Self::Practice,
        Self::UnsavedGames,
        Self::WorkspaceSession,
        Self::LibrarySync,
        Self::ScoresheetPhotos,
        Self::Coach,
        Self::VersionHistory,
        Self::PositionStatistics,
        Self::EndgameTables,
        Self::VoiceClips,
        Self::Speech,
        #[cfg(target_os = "macos")]
        Self::EngineLaunch,
    ];

    pub(super) fn leaf(self) -> &'static str {
        match self {
            Self::Collections => "collections",
            Self::Databases => "db",
            Self::Engines => "engines",
            Self::EngineImages => "engine-images",
            Self::Puzzles => "puzzles",
            Self::Credentials => "credentials",
            Self::Practice => "practice",
            Self::UnsavedGames => "unsaved-games",
            Self::WorkspaceSession => "workspace-session",
            Self::LibrarySync => "library-sync",
            Self::ScoresheetPhotos => "scoresheet-photos",
            Self::Coach => "coach",
            Self::VersionHistory => "version-history",
            Self::PositionStatistics => "position-statistics",
            Self::EndgameTables => "endgame-tables",
            Self::VoiceClips => "voice-clips",
            Self::Speech => "speech",
            #[cfg(target_os = "macos")]
            Self::EngineLaunch => "engine-launch",
        }
    }

    #[cfg(unix)]
    fn private_mode(self) -> Option<rustix::fs::RawMode> {
        match self {
            Self::Collections => Some(0o700),
            Self::Credentials => Some(0o700),
            Self::UnsavedGames => Some(0o700),
            Self::WorkspaceSession => Some(0o700),
            Self::LibrarySync => Some(0o700),
            Self::ScoresheetPhotos => Some(0o700),
            Self::Coach => Some(0o700),
            Self::VersionHistory => Some(0o700),
            // The stored positions show what the user prepares.
            Self::PositionStatistics => Some(0o700),
            #[cfg(target_os = "macos")]
            Self::EngineLaunch => Some(0o700),
            Self::Databases
            | Self::Engines
            | Self::EngineImages
            | Self::Puzzles
            | Self::Practice
            // Public data, like the puzzle sets.
            | Self::EndgameTables
            | Self::VoiceClips
            // Public data: a program and voices anyone can download.
            | Self::Speech => None,
        }
    }
}

/// One of the visible per-user default folders under the OS home directory.
/// English leaves are fixed so a language switch never moves data (d-20261125-23).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VisibleDefaultKind {
    Databases,
    Puzzles,
    Engines,
    Pgn,
}

impl VisibleDefaultKind {
    pub(crate) fn leaf(self) -> &'static str {
        match self {
            Self::Databases => "Databases",
            Self::Puzzles => "Puzzles",
            Self::Engines => "Engines",
            Self::Pgn => "PGN",
        }
    }

    pub(crate) fn legacy(self) -> Option<AppOwnedDefaultRoot> {
        match self {
            Self::Databases => Some(AppOwnedDefaultRoot::Databases),
            Self::Puzzles => Some(AppOwnedDefaultRoot::Puzzles),
            Self::Engines => Some(AppOwnedDefaultRoot::Engines),
            Self::Pgn => None,
        }
    }
}

/// Lookups for the visible-default resolver: the closed home parent and the
/// legacy app-data parent. Callers pass closures so idle status can skip both.
pub struct DefaultDirLookups<'a> {
    pub home: &'a dyn Fn() -> Result<HomeDir, Error>,
    pub app_data: &'a dyn Fn() -> Result<AppDataDir, Error>,
}

impl<'a> DefaultDirLookups<'a> {
    pub fn new(
        home: &'a dyn Fn() -> Result<HomeDir, Error>,
        app_data: &'a dyn Fn() -> Result<AppDataDir, Error>,
    ) -> Self {
        Self { home, app_data }
    }
}

pub fn with_app_default_lookups<R, T, F>(app: &tauri::AppHandle<R>, f: F) -> Result<T, Error>
where
    R: tauri::Runtime,
    F: FnOnce(&DefaultDirLookups<'_>) -> Result<T, Error>,
{
    let home = || HomeDir::for_app(app);
    let app_data = || AppDataDir::for_app(app);
    f(&DefaultDirLookups::new(&home, &app_data))
}

fn studio_leaf_for_identifier(identifier: &str) -> &'static str {
    if identifier.ends_with(".dev") {
        "ChessRiddle Studio Dev"
    } else {
        "ChessRiddle Studio"
    }
}

/// The application's own app-data directory: the only parent an [`AppOwnedDefaultRoot`] may
/// be materialised under. The type is opaque and its only production constructor derives the
/// path from the Tauri app handle, so no in-crate caller can produce one from a user-picked or
/// dialog-derived directory. Without it the leaf was fixed and the parent was an arbitrary
/// `&Path`, which left `<anywhere>/db` reachable — and `src-tauri/src/infra/**` is invisible to
/// `check-rust-release-surface.mjs`, so such a caller would cost no counted site.
///
/// Construction acquires the directory once: the longest existing prefix of the requested path is
/// canonicalised and opened against its identity, and every missing component below it is created
/// relative to that held descriptor. The canonical pathname and retained descriptor are used to
/// materialise registered paths. The requested spelling is retained only to name the location a
/// fresh startup resolves; it never derives a registered path.
pub struct AppDataDir {
    pub(super) path: PathBuf,
    requested: PathBuf,
    pub(super) directory: fs::File,
}

pub struct InstanceLockGuard {
    pub(super) _files: Vec<OwnedFile>,
    app_data_locked: bool,
}

impl InstanceLockGuard {
    pub fn app_data_locked(&self) -> bool {
        self.app_data_locked
    }
}

pub enum InstanceAdmission {
    Owned(InstanceLockGuard),
    Unguarded,
    HeldElsewhere,
}

/// How long a refused launch waits for an instance that is closing: the whole shutdown budget, and
/// the steps before and after it.
const CLOSING_INSTANCE_WAIT: std::time::Duration =
    crate::shutdown::SHUTDOWN_BUDGET.saturating_add(std::time::Duration::from_secs(5));

/// The pause between two looks at a held instance lock.
const CLOSING_INSTANCE_PAUSE: std::time::Duration = std::time::Duration::from_millis(250);

/// Admits this process, or refuses it while another one holds a lock. An instance stops publishing
/// its handoff endpoint as the first step of its shutdown, so a lock that is held without an
/// endpoint belongs to one that is closing or only just starting: the launch waits for either to
/// change. Blocking, by design: no window or runtime work exists yet.
pub fn admit_instance<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    app_data: &AppDataDir,
) -> Result<InstanceAdmission, Error> {
    use tauri::Manager as _;
    let config = app
        .path()
        .app_config_dir()
        .map_err(|error| instance_lock_failure(error.into()))?;
    let local = app
        .path()
        .app_local_data_dir()
        .map_err(|error| instance_lock_failure(error.into()))?;
    let endpoint = app_data
        .handoff_directory()
        .map_err(instance_lock_failure)?;
    wait_for_closing_instance(
        || {
            admit_instance_with_lock(
                app_data,
                &[("configuration", &config), ("local data", &local)],
                |file| {
                    crate::infra::fs::lock_advisory_file(
                        file,
                        crate::infra::fs::AdvisoryLockMode::NonBlocking,
                    )
                },
            )
        },
        || matches!(endpoint.read(), Ok(Some(_))),
        CLOSING_INSTANCE_WAIT,
        CLOSING_INSTANCE_PAUSE,
    )
}

pub(super) fn wait_for_closing_instance(
    mut admit: impl FnMut() -> Result<InstanceAdmission, Error>,
    mut endpoint_is_published: impl FnMut() -> bool,
    limit: std::time::Duration,
    pause: std::time::Duration,
) -> Result<InstanceAdmission, Error> {
    let deadline = std::time::Instant::now() + limit;
    let mut waiting = false;
    loop {
        let admission = admit()?;
        if !matches!(admission, InstanceAdmission::HeldElsewhere) {
            return Ok(admission);
        }
        if endpoint_is_published() || std::time::Instant::now() >= deadline {
            log::warn!(
                "another ChessRiddle Studio process holds the application data directory; this launch exits"
            );
            return Ok(admission);
        }
        if !waiting {
            log::info!("waiting for another ChessRiddle Studio process that is closing");
            waiting = true;
        }
        std::thread::sleep(pause);
    }
}

fn instance_lock_failure(error: Error) -> Error {
    startup_acquisition_failure(
        error,
        "application data directory instance lock failed",
        "application data directory instance lock could not be acquired",
    )
}

fn startup_acquisition_failure(error: Error, prefix: &str, message: &str) -> Error {
    log::error!("{prefix}: {}", error.diagnostic());
    match &error {
        Error::Io(error) => crate::error::sanitized_io_error(error, message.into()),
        _ => std::io::Error::other(message.to_owned()),
    }
    .into()
}

pub(super) fn admit_instance_with_lock(
    app_data: &AppDataDir,
    extra_roots: &[(&'static str, &Path)],
    mut lock: impl FnMut(&OwnedFile) -> Result<(), crate::infra::fs::AdvisoryLockError>,
) -> Result<InstanceAdmission, Error> {
    use crate::infra::fs::{advisory_lock_is_unsupported, AdvisoryLockError, AdvisoryLockPlatform};
    let platform = AdvisoryLockPlatform::current();
    let mut acquire = || -> Result<InstanceAdmission, Error> {
        let mut identities = Vec::new();
        let mut files = Vec::new();
        let mut app_data_locked = false;
        for (role, root) in std::iter::once(("application data", None))
            .chain(extra_roots.iter().map(|(role, path)| (*role, Some(*path))))
        {
            let acquired;
            let directory = match root {
                None => &app_data.directory,
                Some(path) => {
                    acquired = AppDataDir::acquire_canonical(path)?;
                    &acquired.directory
                }
            };
            let identity = opened_file_identity(directory)?;
            if identities.contains(&identity) {
                continue;
            }
            identities.push(identity);
            let file = crate::infra::fs::open_or_create_regular_at(
                directory,
                OsStr::new("instance.lock"),
            )?;
            match lock(&file) {
                Ok(()) => {
                    if root.is_none() {
                        app_data_locked = true;
                    }
                    files.push(file);
                }
                Err(AdvisoryLockError::HeldElsewhere(_)) => {
                    return Ok(InstanceAdmission::HeldElsewhere);
                }
                Err(AdvisoryLockError::Io(error))
                    if error
                        .raw_os_error()
                        .is_some_and(|code| advisory_lock_is_unsupported(code, platform)) =>
                {
                    log::warn!(
                        "the {role} directory's filesystem does not support advisory locking. ChessRiddle Studio starts without an instance lock there: {error}"
                    );
                }
                Err(AdvisoryLockError::Io(error)) => return Err(error.into()),
            }
        }
        if files.is_empty() {
            Ok(InstanceAdmission::Unguarded)
        } else {
            Ok(InstanceAdmission::Owned(InstanceLockGuard {
                _files: files,
                app_data_locked,
            }))
        }
    };
    acquire().map_err(instance_lock_failure)
}

#[cfg(all(test, unix))]
std::thread_local! {
    static APP_DATA_PRE_OPEN_HOOK: std::cell::RefCell<Option<Box<dyn FnOnce()>>> =
        const { std::cell::RefCell::new(None) };
}

/// Runs once in the next [`AppDataDir`] construction, after the existing prefix was canonicalised
/// and its identity read and before that prefix is opened against the identity.
#[cfg(all(test, unix))]
pub(crate) fn set_app_data_pre_open_hook(hook: Option<Box<dyn FnOnce()>>) {
    APP_DATA_PRE_OPEN_HOOK.with(|slot| *slot.borrow_mut() = hook);
}

pub(super) fn app_data_acquisition_failure(error: Error) -> Error {
    startup_acquisition_failure(
        error,
        "application data directory acquisition failed",
        "application data directory could not be acquired",
    )
}

fn home_acquisition_failure(error: Error) -> Error {
    startup_acquisition_failure(
        error,
        "home directory acquisition failed",
        "home directory could not be acquired",
    )
}

/// Which closed parent is being acquired. Only [`ClosedParentKind::AppData`] runs
/// the test pre-open hook.
enum ClosedParentKind {
    AppData,
    Home,
}

/// Canonicalise the longest existing prefix of `requested` and create any missing
/// components no-follow relative to that held descriptor. `AppDataDir` and `HomeDir`
/// share this body; only the app-data constructor runs the pre-open test hook.
fn acquire_closed_parent(
    requested: &Path,
    kind: ClosedParentKind,
) -> Result<(PathBuf, PathBuf, fs::File), Error> {
    let mut prefix = requested.to_path_buf();
    let mut missing = Vec::new();
    loop {
        match fs::symlink_metadata(&prefix) {
            Ok(_) => break,
            Err(error) if crate::error::is_missing_entry_io(&error) => {
                if !has_normal_leaf(&prefix) {
                    return Err(error.into());
                }
                let (Some(name), Some(parent)) = (prefix.file_name(), prefix.parent()) else {
                    return Err(error.into());
                };
                missing.push(name.to_os_string());
                prefix = parent.to_path_buf();
            }
            Err(error) => return Err(error.into()),
        }
    }
    // Ancestors of the requested path may legitimately be symlinks (`/var -> /private/var`);
    // they are followed exactly once, here, and never again after the descriptor is held.
    let mut path = fs::canonicalize(&prefix)?;
    let id = identity(&path)?;
    #[cfg(all(test, unix))]
    if matches!(kind, ClosedParentKind::AppData) {
        if let Some(hook) = APP_DATA_PRE_OPEN_HOOK.with(|slot| slot.borrow_mut().take()) {
            hook();
        }
    }
    #[cfg(not(all(test, unix)))]
    let _ = kind;
    let mut directory = crate::infra::fs::open_verified_directory(&path, (id.a, id.b))?.into_file();
    for name in missing.iter().rev() {
        directory = crate::infra::fs::ensure_directory_at(
            &directory,
            name,
            crate::infra::fs::NewEntryAccess::Private,
        )?;
        path.push(name);
    }
    Ok((path, requested.to_path_buf(), directory))
}

impl AppDataDir {
    /// The production constructor, and the only one outside tests. Generic over
    /// `R: tauri::Runtime`, matching how `puzzle.rs` and `db/mod.rs` spell that bound, so the
    /// workspace helpers stay reachable from `tauri::test::mock_app()`.
    pub fn for_app<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<Self, Error> {
        use tauri::Manager as _;
        Self::acquire(&app.path().app_data_dir()?)
    }

    /// Test-only, and `#[cfg(test)]`-gated rather than merely private: a constructor from an
    /// arbitrary path is precisely the escape hatch this type exists to remove, so it must not
    /// compile into the shipped binary at all. The tests need it because a real
    /// `app_data_dir()` resolves against the user directory of the machine running them.
    #[cfg(any(test, feature = "test-support"))]
    pub fn for_test(path: &Path) -> Self {
        Self::try_for_test(path).expect("test application data directory is acquirable")
    }

    /// The fallible form of [`AppDataDir::for_test`], for tests that drive a failing construction.
    #[cfg(any(test, feature = "test-support"))]
    pub(crate) fn try_for_test(path: &Path) -> Result<Self, Error> {
        Self::acquire(path)
    }

    /// Every construction failure — including a `Conflict` from a prefix swapped between
    /// canonicalisation and open — becomes `Error::Io` with fixed text, so no native path reaches
    /// the renderer. The shared sanitising helper preserves missing-entry classification and
    /// other I/O kinds, including the Permission category.
    fn acquire(requested: &Path) -> Result<Self, Error> {
        Self::acquire_canonical(requested).map_err(app_data_acquisition_failure)
    }

    fn acquire_canonical(requested: &Path) -> Result<Self, Error> {
        let (path, requested, directory) =
            acquire_closed_parent(requested, ClosedParentKind::AppData)?;
        Ok(Self {
            path,
            requested,
            directory,
        })
    }

    pub(super) fn as_path(&self) -> &Path {
        &self.path
    }

    /// Precedes every identity this process keeps, see `infra::volume_numbers`.
    pub fn load_volume_numbers(&self) -> Result<(), Error> {
        crate::infra::volume_numbers::initialize(&self.path)
    }

    pub(crate) fn startup_location(&self, root: AppOwnedDefaultRoot) -> DefaultRootLocation {
        DefaultRootLocation {
            path: self.requested.join(root.leaf()),
            requested_app_data: self.requested.clone(),
            root,
        }
    }
}

/// The OS user home directory: the only parent a [`VisibleDefaultKind`] may be
/// materialised under. Production construction resolves home natively and bakes the
/// studio folder name from the app identifier (`.dev` → `ChessRiddle Studio Dev`).
/// There is no arbitrary-path constructor in the shipped binary.
pub struct HomeDir {
    path: PathBuf,
    directory: fs::File,
    studio_leaf: &'static str,
}

#[cfg(test)]
pub(crate) const RELEASE_APP_IDENTIFIER: &str = "com.chessriddle.studio";

impl HomeDir {
    pub(crate) fn for_app<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<Self, Error> {
        use tauri::Manager as _;
        let home = app
            .path()
            .home_dir()
            .map_err(|error| home_acquisition_failure(error.into()))?;
        Self::acquire(&home, studio_leaf_for_identifier(&app.config().identifier))
    }

    #[cfg(any(test, feature = "test-support"))]
    pub fn for_test(path: &Path, identifier: &str) -> Self {
        Self::try_for_test(path, identifier).expect("test home directory is acquirable")
    }

    #[cfg(any(test, feature = "test-support"))]
    pub(crate) fn try_for_test(path: &Path, identifier: &str) -> Result<Self, Error> {
        Self::acquire(path, studio_leaf_for_identifier(identifier))
    }

    fn acquire(requested: &Path, studio_leaf: &'static str) -> Result<Self, Error> {
        let (path, _, directory) = acquire_closed_parent(requested, ClosedParentKind::Home)
            .map_err(home_acquisition_failure)?;
        Ok(Self {
            path,
            directory,
            studio_leaf,
        })
    }

    pub(super) fn as_path(&self) -> &Path {
        &self.path
    }

    pub(super) fn studio_leaf(&self) -> &'static str {
        self.studio_leaf
    }
}

/// A sealed pathname naming where startup resolves one app-owned default root.
#[derive(Clone, Debug)]
pub(crate) struct DefaultRootLocation {
    pub(super) path: PathBuf,
    requested_app_data: PathBuf,
    root: AppOwnedDefaultRoot,
}

impl DefaultRootLocation {
    /// Resolves this root through the same acquisition and materialisation path as startup.
    pub(crate) fn reacquire(&self) -> Result<AuthorizedDir, Error> {
        let app_data_dir = AppDataDir::acquire(&self.requested_app_data)?;
        ensure_app_owned_default_dir(&app_data_dir, self.root)
    }
}

/// Bundled resource directory whose production constructor fixes the parent directory.
pub struct ResourceDir(PathBuf);

impl ResourceDir {
    pub fn for_app<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<Self, Error> {
        Ok(Self(app.path().resource_dir()?))
    }

    /// Test-only for the same reason as [`AppDataDir::for_test`]: arbitrary resource roots must
    /// not be constructible in the shipped binary.
    #[cfg(test)]
    pub(crate) fn for_test(path: &Path) -> Self {
        Self(path.to_path_buf())
    }

    fn as_path(&self) -> &Path {
        &self.0
    }
}

pub(super) fn authorize_existing_dir(path: &Path) -> Result<AuthorizedDir, Error> {
    let metadata = fs::symlink_metadata(path)?;
    if is_link_like(&metadata) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "app-owned default root is a reparse point",
        )
        .into());
    }
    if !metadata.is_dir() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "app-owned default root is not a directory",
        )
        .into());
    }
    let id = identity(path)?;
    let directory = crate::infra::fs::open_verified_directory(path, (id.a, id.b))?;
    Ok(AuthorizedDir {
        directory,
        identity: (id.a, id.b),
        path: path.to_path_buf(),
    })
}

#[derive(Clone, Copy)]
enum DefaultDirOpenMode {
    Create,
    OpenExisting { writable: bool },
}

/// Opens or creates one fixed child directory leaf no-follow under `parent`, returning its
/// descriptor and canonical on-disk path (or `Ok(None)` when absent under `OpenExisting`).
fn open_default_child_dir(
    parent: &fs::File,
    parent_path: &Path,
    leaf_name: &str,
    mode: DefaultDirOpenMode,
    access: crate::infra::fs::NewEntryAccess,
) -> Result<Option<(fs::File, PathBuf)>, Error> {
    let leaf = OsStr::new(leaf_name);
    let requested = parent_path.join(leaf);
    let opened = match mode {
        DefaultDirOpenMode::Create => crate::infra::fs::ensure_directory_at(parent, leaf, access)
            .map_err(|error| default_root_refusal(&requested, error))?,
        DefaultDirOpenMode::OpenExisting { writable } => {
            match crate::infra::fs::open_directory_at(parent, leaf, writable) {
                Ok(opened) => opened,
                Err(error) if error.is_missing_entry() => return Ok(None),
                Err(error) => return Err(default_root_refusal(&requested, error)),
            }
        }
    };
    // An existing leaf in another case (case-insensitive NTFS or APFS) keeps its on-disk
    // spelling, which every child below this root is re-proved under.
    let path = parent_path.join(
        on_disk_child_name(parent, leaf_name, &opened)
            .map_err(|error| default_root_refusal(&requested, error))?,
    );
    Ok(Some((opened, path)))
}

fn app_owned_default_dir(
    app_data_dir: &AppDataDir,
    root: AppOwnedDefaultRoot,
    mode: DefaultDirOpenMode,
) -> Result<Option<AuthorizedDir>, Error> {
    let Some((opened, path)) = open_default_child_dir(
        &app_data_dir.directory,
        app_data_dir.as_path(),
        root.leaf(),
        mode,
        crate::infra::fs::NewEntryAccess::Private,
    )?
    else {
        return Ok(None);
    };
    let identity = opened_file_identity(&opened)?;
    let directory = VerifiedDir::new(opened, identity)?;
    #[cfg(unix)]
    if matches!(mode, DefaultDirOpenMode::Create) {
        if let Some(private_mode) = root.private_mode() {
            rustix::fs::fchmod(
                directory.as_file(),
                rustix::fs::Mode::from_raw_mode(private_mode),
            )
            .map_err(|error| Error::Io(Box::new(error.into())))?;
        }
    }
    Ok(Some(AuthorizedDir {
        directory,
        identity,
        path,
    }))
}

fn home_owned_default_dir(
    home: &HomeDir,
    kind: VisibleDefaultKind,
    mode: DefaultDirOpenMode,
) -> Result<Option<AuthorizedDir>, Error> {
    let create = matches!(mode, DefaultDirOpenMode::Create);
    let studio_name = OsStr::new(home.studio_leaf());
    let studio_path = home.as_path().join(studio_name);
    let studio = if create {
        crate::infra::fs::ensure_directory_at(
            &home.directory,
            studio_name,
            crate::infra::fs::NewEntryAccess::FolderDefault,
        )
        .map_err(|error| default_root_refusal(&studio_path, error))?
    } else {
        match crate::infra::fs::open_directory_at(&home.directory, studio_name, false) {
            Ok(studio) => studio,
            Err(error) if error.is_missing_entry() => return Ok(None),
            Err(error) => return Err(default_root_refusal(&studio_path, error)),
        }
    };
    #[cfg(test)]
    if create {
        HOME_DEFAULT_AFTER_STUDIO_OPEN_HOOK.with(|slot| {
            if let Some(hook) = slot.borrow_mut().take() {
                hook();
            }
        });
    }
    let studio_on_disk = on_disk_child_name(&home.directory, home.studio_leaf(), &studio)
        .map_err(|error| default_root_refusal(&studio_path, error))?;
    let studio_path = home.as_path().join(studio_on_disk);
    let Some((opened, path)) = open_default_child_dir(
        &studio,
        &studio_path,
        kind.leaf(),
        mode,
        crate::infra::fs::NewEntryAccess::FolderDefault,
    )?
    else {
        return Ok(None);
    };
    let identity = opened_file_identity(&opened)?;
    let directory = VerifiedDir::new(opened, identity)?;
    Ok(Some(AuthorizedDir {
        directory,
        identity,
        path,
    }))
}

/// Materialise one of the application's own default root directories under `app_data_dir`.
/// Both halves of the path are fixed by the types: the leaf per variant, the parent by
/// [`AppDataDir`]'s constructor. No caller can therefore name a directory the application does
/// not own, and in particular a user-picked path can never acquire create-if-missing semantics.
/// Refuses a leaf that is a symlink or not a directory.
///
/// The leaf is created if missing and opened no-follow relative to the descriptor [`AppDataDir`]
/// retains, so no pathname walk of the app-data spelling happens here and a swapped ancestor
/// cannot redirect it. The returned path is the canonical app-data path joined with the leaf
/// as it is spelled on disk.
/// Subsequent writes must use the returned descriptor rather than reopening the pathname.
///
/// The refusal is built as an `std::io::Error`, so it reaches the renderer as `Error::Io` —
/// fixed text plus the MissingResource/Permission/Io discrimination. `Error::InvalidInput`
/// would render its string verbatim and put a native path on the wire.
pub fn ensure_app_owned_default_dir(
    app_data_dir: &AppDataDir,
    root: AppOwnedDefaultRoot,
) -> Result<AuthorizedDir, Error> {
    app_owned_default_dir(app_data_dir, root, DefaultDirOpenMode::Create)?
        .ok_or_else(|| Error::Conflict("app-owned default directory was not created".into()))
}

/// Materialise one visible default folder under the OS home: first the studio folder
/// (`ChessRiddle Studio` or `ChessRiddle Studio Dev`), then the kind leaf. Both levels
/// are created and opened no-follow and spelled as they are on disk
/// ([`on_disk_child_name`]). A link-like or non-directory component is refused with the
/// same path-free `Error::Io` text as [`ensure_app_owned_default_dir`].
pub fn ensure_home_owned_default_dir(
    home: &HomeDir,
    kind: VisibleDefaultKind,
) -> Result<AuthorizedDir, Error> {
    home_owned_default_dir(home, kind, DefaultDirOpenMode::Create)?
        .ok_or_else(|| Error::Conflict("home default directory was not created".into()))
}

/// Opens an existing app-owned default directory no-follow without creating it.
/// Returns `Ok(None)` when the leaf does not exist; any other error (symlink, non-directory,
/// permission error, I/O error) is returned so fail-closed callers can abort.
/// Callers that remove leaves inside the directory pass `writable = true` so Windows parent
/// directory flushes (`FlushFileBuffers`) succeed.
pub fn open_existing_app_owned_default_dir(
    app_data_dir: &AppDataDir,
    root: AppOwnedDefaultRoot,
    writable: bool,
) -> Result<Option<AuthorizedDir>, Error> {
    app_owned_default_dir(
        app_data_dir,
        root,
        DefaultDirOpenMode::OpenExisting { writable },
    )
}

/// Read-only counterpart of [`resolve_visible_default_dir`]: opens the visible home default
/// folder without creating it. Returns `Ok(None)` when absent, and fails closed if the home
/// directory cannot be resolved or if the studio/kind leaf is unreadable.
pub fn open_existing_visible_default_dir(
    lookups: &DefaultDirLookups<'_>,
    kind: VisibleDefaultKind,
) -> Result<Option<AuthorizedDir>, Error> {
    let home = (lookups.home)()?;
    home_owned_default_dir(
        &home,
        kind,
        DefaultDirOpenMode::OpenExisting { writable: false },
    )
}

/// The on-disk name of `opened`, a directory just opened no-follow as `name` in `parent`.
/// A verified registration keeps the spelling it is given and every later access re-proves
/// it as canonical parent + leaf, so an existing folder in another case (opened
/// case-insensitively on NTFS or APFS) must be spelled as it is on disk, at this level and
/// for every child below it. The name is read from the held parent descriptor, never from a
/// pathname: the entry must be a directory whose identity is the opened one (a link has its
/// own identity), so a rename plus link planted after the open is refused, not followed.
fn on_disk_child_name(parent: &fs::File, name: &str, opened: &fs::File) -> Result<OsString, Error> {
    let target = opened_file_identity(opened)?;
    let entries = crate::infra::fs::read_directory_entries_at(
        parent,
        &CancellationToken::new(),
        None,
        &mut |entry| {
            entry
                .to_str()
                .is_some_and(|entry| entry.eq_ignore_ascii_case(name))
        },
    )?;
    entries
        .into_iter()
        .find(|entry| {
            matches!(entry.kind, crate::infra::fs::DirectoryEntryKind::Directory)
                && entry.identity == target
        })
        .map(|entry| entry.name)
        .ok_or_else(|| Error::Conflict("default folder changed while it was opened".into()))
}

fn log_visible_home_default_fallback(kind: VisibleDefaultKind, error: &Error) {
    fn once_for(kind: VisibleDefaultKind) -> &'static std::sync::Once {
        static DATABASES: std::sync::Once = std::sync::Once::new();
        static PUZZLES: std::sync::Once = std::sync::Once::new();
        static ENGINES: std::sync::Once = std::sync::Once::new();
        static PGN: std::sync::Once = std::sync::Once::new();
        match kind {
            VisibleDefaultKind::Databases => &DATABASES,
            VisibleDefaultKind::Puzzles => &PUZZLES,
            VisibleDefaultKind::Engines => &ENGINES,
            VisibleDefaultKind::Pgn => &PGN,
        }
    }
    once_for(kind).call_once(|| {
        log::warn!(
            "visible home default for {} is unusable ({}: {}); using the legacy application-data default",
            kind.leaf(),
            error.category(),
            error.diagnostic(),
        );
    });
}

/// The one default-location resolver: home producer first; if home cannot be resolved or
/// the producer refuses, kinds that have a legacy app-data leaf fall back to it (logged
/// once per kind). PGN has no legacy leaf.
pub(crate) fn resolve_visible_default_dir(
    lookups: &DefaultDirLookups<'_>,
    kind: VisibleDefaultKind,
) -> Result<AuthorizedDir, Error> {
    match (lookups.home)().and_then(|home| ensure_home_owned_default_dir(&home, kind)) {
        Ok(directory) => Ok(directory),
        Err(error) => match kind.legacy() {
            Some(legacy) => {
                log_visible_home_default_fallback(kind, &error);
                ensure_app_owned_default_dir(&(lookups.app_data)()?, legacy)
            }
            None => Err(error),
        },
    }
}

pub(super) fn probe_plain_dir_identity(path: &Path) -> Result<Option<Identity>, Error> {
    match fs::symlink_metadata(path) {
        Err(error) if crate::error::is_missing_entry_io(&error) => Ok(None),
        Err(error) => Err(error.into()),
        Ok(metadata) if is_link_like(&metadata) => Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "app-owned default root is a reparse point",
        )
        .into()),
        Ok(metadata) if !metadata.is_dir() => Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "app-owned default root is not a directory",
        )
        .into()),
        Ok(_) => identity(path).map(Some),
    }
}

fn live_home_default_identity(
    home: &HomeDir,
    kind: VisibleDefaultKind,
) -> Result<Option<Identity>, Error> {
    let studio = home.as_path().join(home.studio_leaf());
    match probe_plain_dir_identity(&studio)? {
        None => Ok(None),
        Some(_) => probe_plain_dir_identity(&studio.join(kind.leaf())),
    }
}

/// Live identity of the resolver's current default, without creating it. Home is the
/// default whenever it can be acquired; a missing studio or leaf is not a match and
/// is not a fallback. Producer-unusable home (or an unresolvable home) falls back to
/// the legacy leaf identity when that kind has one.
pub(crate) fn live_visible_default_identity(
    lookups: &DefaultDirLookups<'_>,
    kind: VisibleDefaultKind,
) -> Option<Identity> {
    match (lookups.home)().and_then(|home| live_home_default_identity(&home, kind)) {
        Ok(identity) => identity,
        Err(_) => {
            let legacy = kind.legacy()?;
            let app_data = (lookups.app_data)().ok()?;
            probe_plain_dir_identity(&app_data.as_path().join(legacy.leaf()))
                .ok()
                .flatten()
        }
    }
}

/// Names why a default-root leaf could not be opened as a directory. The descriptor open has
/// already failed, so the lookup below only chooses the fixed refusal text; nothing is authorised
/// from it. A link-like leaf (symlink, or a junction on Windows) and a non-directory keep the
/// refusals `authorize_existing_dir` reports; any other failure passes through unchanged.
fn default_root_refusal(path: &Path, error: Error) -> Error {
    let reason = match fs::symlink_metadata(path) {
        Ok(metadata) if is_link_like(&metadata) => "app-owned default root is a reparse point",
        Ok(metadata) if !metadata.is_dir() => "app-owned default root is not a directory",
        _ => return error,
    };
    std::io::Error::new(std::io::ErrorKind::InvalidInput, reason).into()
}

const SOUND_ROOT_LEAF: &str = "sound";

pub fn open_app_owned_resource_dir(resource_dir: &ResourceDir) -> Result<AuthorizedDir, Error> {
    let path = resource_dir.as_path().join(SOUND_ROOT_LEAF);
    authorize_existing_dir(&path)
}

/// The leaf each app-owned default root materialises under, written out verbatim rather than read
/// back from `AppOwnedDefaultRoot::leaf()`. A leaf is the identity of an existing user's app-data
/// directory, so a test that asked the enum for its own expectation would copy a mistyped leaf into
/// its assertion and stay green forever. `portable_tests` and the unix `mod tests` share this one
/// table.
#[cfg(test)]
pub(super) const APP_OWNED_DEFAULT_ROOT_LEAVES: &[(AppOwnedDefaultRoot, &str)] = &[
    (AppOwnedDefaultRoot::Collections, "collections"),
    (AppOwnedDefaultRoot::Databases, "db"),
    (AppOwnedDefaultRoot::Engines, "engines"),
    (AppOwnedDefaultRoot::EngineImages, "engine-images"),
    (AppOwnedDefaultRoot::Puzzles, "puzzles"),
    (AppOwnedDefaultRoot::Credentials, "credentials"),
    (AppOwnedDefaultRoot::Practice, "practice"),
    (AppOwnedDefaultRoot::UnsavedGames, "unsaved-games"),
    (AppOwnedDefaultRoot::WorkspaceSession, "workspace-session"),
    (AppOwnedDefaultRoot::LibrarySync, "library-sync"),
    (AppOwnedDefaultRoot::ScoresheetPhotos, "scoresheet-photos"),
    (AppOwnedDefaultRoot::Coach, "coach"),
    (AppOwnedDefaultRoot::VersionHistory, "version-history"),
    (
        AppOwnedDefaultRoot::PositionStatistics,
        "position-statistics",
    ),
    (AppOwnedDefaultRoot::EndgameTables, "endgame-tables"),
    (AppOwnedDefaultRoot::VoiceClips, "voice-clips"),
    (AppOwnedDefaultRoot::Speech, "speech"),
    #[cfg(target_os = "macos")]
    (AppOwnedDefaultRoot::EngineLaunch, "engine-launch"),
];
