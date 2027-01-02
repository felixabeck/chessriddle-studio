//! One arbitration for SQLite reservations, capability descriptors, sidecars and quarantine.
//! On Unix, each ordinary inode belongs to one domain: all capability owners, or the sidecars
//! of one SQLite registration token. Different domains and SQLite primaries cannot share it.
//! Windows has no inode exclusion.
//! Repository predecessor admission releases its state mutex before this mutex is acquired.
//! VFS lookup also releases this mutex before callbacks or filesystem work. No nested registry
//! acquisition is permitted. Both owner classes close before they are counted out. A sidecar
//! closes under this mutex, because closing any descriptor of its inode drops SQLite's locks. An
//! ordinary descriptor closes before it takes the mutex: its count still refuses SQLite, and on a
//! network mount the close can wait for a server that no longer answers. The atomic writer's
//! temporaries are created outside the mutex for the same reason ([`create_temp_at_mode`]). Every
//! other create, the macOS open and SQLite's own files still wait for their volume under it.
//! Between such a close and its count, a new file can get the inode number of a deleted one
//! ([`Registry::admit_created`]). A new database can still be refused in that moment, and a second
//! attempt succeeds.

use crate::{
    db::bound_sqlite::{BindingKey, Registration},
    error::Error,
};

#[cfg(unix)]
/// The VFS admission threshold also governs ordinary opens. A full retained bucket refuses
/// admission, never closes descriptors. Already admitted opens may exceed the threshold.
pub(crate) const QUARANTINE_ADMISSION_LIMIT: usize = 8;
use std::{
    collections::HashMap,
    fs::File,
    io::{self, Read, Seek, Write},
    sync::{Mutex, MutexGuard, OnceLock, Weak},
};

#[derive(Default)]
pub(crate) struct Registry {
    pub(crate) by_token: HashMap<u64, Weak<Registration>>,
    pub(crate) by_key: HashMap<BindingKey, (PrimaryClaim, Weak<Registration>)>,
    pub(crate) creating: HashMap<BindingKey, PrimaryClaim>,
    ordinary: HashMap<(u64, u64), usize>,
    #[cfg(unix)]
    sidecar_counts: HashMap<(u64, u64), (u64, usize)>,
    #[cfg(unix)]
    sqlite_sidecars: HashMap<u64, SidecarOwners>,
    #[cfg(unix)]
    pub(crate) quarantined_descriptors: HashMap<(u64, u64), Vec<File>>,
    #[cfg(unix)]
    pub(crate) unclassified_descriptors: Vec<File>,
    #[cfg(test)]
    pub(crate) creation_hooks: HashMap<BindingKey, Box<dyn FnOnce() + Send>>,
    #[cfg(test)]
    pub(crate) creation_failures: std::collections::HashSet<BindingKey>,
    #[cfg(test)]
    pub(crate) waiting_hooks: HashMap<BindingKey, Box<dyn FnOnce() + Send>>,
    #[cfg(test)]
    pub(crate) drop_hooks: HashMap<BindingKey, Box<dyn FnOnce() + Send>>,
}

pub(crate) static REGISTRY: OnceLock<Mutex<Registry>> = OnceLock::new();

/// Moves between the existing creating and registered entries without releasing the inode.
/// Every removal drops this owner under admission arbitration, including expired weak entries.
pub(crate) struct PrimaryClaim {
    pub(crate) token: u64,
    #[cfg(unix)]
    _pin: File,
}

#[cfg(all(test, unix))]
thread_local! {
    pub(crate) static PRIMARY_CLOSE_BARRIERS: std::cell::RefCell<Option<(std::sync::Arc<std::sync::Barrier>, std::sync::Arc<std::sync::Barrier>)>> = const { std::cell::RefCell::new(None) };
    pub(crate) static PRIMARY_PIN_TEST_CONTROLS: std::cell::RefCell<OpenTestControls> = std::cell::RefCell::new(OpenTestControls::default());
}

#[cfg(all(test, unix))]
impl Drop for PrimaryClaim {
    fn drop(&mut self) {
        if let Some((entered, resume)) = PRIMARY_CLOSE_BARRIERS
            .try_with(|slot| slot.borrow_mut().take())
            .ok()
            .flatten()
        {
            entered.wait();
            resume.wait();
        }
    }
}

#[derive(Clone, Copy, Debug)]
enum OwnerClass {
    Capability,
    #[cfg(unix)]
    SqliteSidecar(u64),
}

#[cfg(all(test, unix))]
pub(crate) fn open_descriptor_fds(identity: (u64, u64)) -> Vec<libc::c_int> {
    let directory = if cfg!(target_os = "linux") {
        "/proc/self/fd"
    } else {
        "/dev/fd"
    };
    std::fs::read_dir(directory)
        .expect("read process descriptor directory")
        .filter_map(Result::ok)
        .filter_map(|entry| entry.file_name().to_str()?.parse::<libc::c_int>().ok())
        .filter(|fd| {
            let mut stat = std::mem::MaybeUninit::<libc::stat>::uninit();
            if unsafe { libc::fstat(*fd, stat.as_mut_ptr()) } != 0 {
                return false;
            }
            crate::infra::fs::raw_libc_stat_identity(unsafe { &stat.assume_init() }) == identity
        })
        .collect()
}

#[cfg(all(test, target_os = "linux"))]
pub(crate) fn open_descriptor_count(identity: (u64, u64)) -> usize {
    open_descriptor_fds(identity).len()
}

#[cfg(all(test, target_os = "linux"))]
thread_local! {
    pub(crate) static FINAL_RELEASE_COUNTS: std::cell::RefCell<Vec<((u64, u64), usize)>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// Per-registration connection counts control sidecar close only. Primary inode admission
/// always uses the shared by_key/creating state, including cached bindings without connections.
#[cfg(unix)]
#[derive(Default)]
struct SidecarOwners {
    connections: usize,
    files: HashMap<(u64, u64), SidecarPin>,
}

#[cfg(unix)]
struct SidecarPin {
    file: OwnedFile,
    /// SQLite locks byte ranges of the `-shm` file. Closing any descriptor of that inode drops them.
    holds_locks: bool,
}

#[cfg(unix)]
pub(crate) fn begin_connection(token: u64) -> Result<(), Error> {
    let mut registry = lock()?;
    let owners = registry.sqlite_sidecars.entry(token).or_default();
    owners.connections = owners
        .connections
        .checked_add(1)
        .ok_or_else(|| Error::ResourceLimit("SQLite connection owner count exhausted".into()))?;
    Ok(())
}

#[cfg(unix)]
pub(crate) fn finish_connection(token: u64) {
    let mut registry = REGISTRY
        .get_or_init(|| Mutex::new(Registry::default()))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let files = registry
        .sqlite_sidecars
        .get_mut(&token)
        .map(|owners| {
            owners.connections = owners.connections.saturating_sub(1);
            if owners.connections == 0 {
                std::mem::take(&mut owners.files)
            } else {
                HashMap::new()
            }
        })
        .unwrap_or_default();
    for mut pin in files.into_values() {
        pin.file.close_under(&mut registry);
    }
}

#[cfg(all(test, unix))]
#[derive(Default)]
pub(crate) struct OpenTestControls {
    pub(crate) after_identify: Option<Box<dyn FnOnce() + Send>>,
    pub(crate) inspect_error: Option<i32>,
    #[cfg(target_os = "linux")]
    pub(crate) reopen_error: Option<i32>,
}
#[cfg(all(test, unix))]
thread_local! {
    pub(crate) static OPEN_TEST_CONTROLS: std::cell::RefCell<OpenTestControls> = std::cell::RefCell::new(OpenTestControls::default());
    pub(crate) static FINAL_CLOSE_BARRIERS: std::cell::RefCell<Option<(std::sync::Arc<std::sync::Barrier>, std::sync::Arc<std::sync::Barrier>)>> = const { std::cell::RefCell::new(None) };
}

#[cfg(all(test, unix))]
fn after_identify() {
    let callback = OPEN_TEST_CONTROLS.with(|controls| controls.borrow_mut().after_identify.take());
    if let Some(callback) = callback {
        callback();
    }
}

#[cfg(unix)]
fn inspect(file: &File) -> Result<rustix::fs::Stat, rustix::io::Errno> {
    #[cfg(test)]
    if let Some(error) =
        OPEN_TEST_CONTROLS.with(|controls| controls.borrow_mut().inspect_error.take())
    {
        return Err(rustix::io::Errno::from_raw_os_error(error));
    }
    rustix::fs::fstat(file)
}

pub(crate) fn lock() -> Result<MutexGuard<'static, Registry>, Error> {
    REGISTRY
        .get_or_init(|| Mutex::new(Registry::default()))
        .lock()
        .map_err(|_| Error::Conflict("bound SQLite registry was poisoned".into()))
}

/// A read-only preflight avoids predecessor waits for an already incompatible ordinary owner.
/// BoundDatabase still performs final admission under this same arbitration after the barrier.
pub(crate) fn check_sqlite(identity: (u64, u64)) -> Result<(), Error> {
    lock()?.check_sqlite(identity)
}

impl Registry {
    #[cfg(unix)]
    pub(crate) fn remove_sidecars(&mut self, token: u64) {
        if let Some(owners) = self.sqlite_sidecars.remove(&token) {
            for mut pin in owners.files.into_values() {
                pin.file.close_under(self);
            }
        }
    }

    /// Closes the pins of deleted sidecars. In rollback mode every write transaction creates and
    /// deletes its own journal file, so on a connection that stays open their pins would add up to
    /// the process's descriptor limit. A deleted file has no name left to open it by, so it needs
    /// no owner any more.
    #[cfg(unix)]
    fn release_deleted_sidecars(&mut self, token: u64) {
        let Some(owners) = self.sqlite_sidecars.get_mut(&token) else {
            return;
        };
        let deleted: Vec<_> = owners
            .files
            .iter()
            .filter(|(_, pin)| {
                !pin.holds_locks
                    && rustix::fs::fstat(&pin.file).is_ok_and(|stat| stat.st_nlink == 0)
            })
            .map(|(identity, _)| *identity)
            .collect();
        let pins: Vec<_> = deleted
            .iter()
            .filter_map(|identity| owners.files.remove(identity))
            .collect();
        for mut pin in pins {
            pin.file.close_under(self);
        }
    }
    #[cfg(unix)]
    fn any_sqlite_live(&self) -> bool {
        !self.by_key.is_empty() || !self.creating.is_empty()
    }
    pub(crate) fn sqlite_live(&self, identity: (u64, u64)) -> bool {
        self.by_key.keys().any(|key| key.identity == identity)
            || self.creating.keys().any(|key| key.identity == identity)
    }

    /// Opens an ownership reference only after same-key reuse and alias exclusion. This is
    /// separate from metadata-only authority probes and never substitutes for VFS validation.
    pub(crate) fn claim_sqlite(
        &mut self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        token: u64,
    ) -> Result<PrimaryClaim, Error> {
        #[cfg(unix)]
        {
            use rustix::fs::{self as rfs, AtFlags, FileType, Mode, OFlags};
            let io_error = |error: rustix::io::Errno| Error::from(io::Error::from(error));
            if !self.open_admitted() {
                return Err(Error::from(io::Error::from_raw_os_error(libc::EMFILE)));
            }
            let expected = rfs::statat(target.parent(), target.leaf(), AtFlags::SYMLINK_NOFOLLOW)
                .map_err(io_error)?;
            if FileType::from_raw_mode(expected.st_mode) != FileType::RegularFile
                || crate::infra::fs::raw_stat_identity(&expected) != target.identity()
            {
                return Err(Error::Conflict(
                    "database changed after capability resolution".into(),
                ));
            }
            self.check_class(target.identity(), OwnerClass::Capability)?;
            self.check_sqlite(target.identity())?;
            #[cfg(test)]
            if let Some(hook) = PRIMARY_PIN_TEST_CONTROLS
                .with(|controls| controls.borrow_mut().after_identify.take())
            {
                hook();
            }
            #[cfg(target_os = "linux")]
            let flags = OFlags::PATH;
            #[cfg(not(target_os = "linux"))]
            let flags = OFlags::RDONLY | OFlags::NONBLOCK;
            let opened = File::from(
                rfs::openat(
                    target.parent(),
                    target.leaf(),
                    flags | OFlags::NOFOLLOW | OFlags::CLOEXEC,
                    Mode::empty(),
                )
                .map_err(io_error)?,
            );
            #[cfg(test)]
            let inspect_error = PRIMARY_PIN_TEST_CONTROLS
                .with(|controls| controls.borrow_mut().inspect_error.take());
            #[cfg(not(test))]
            let inspect_error: Option<i32> = None;
            let stat = match inspect_error.map_or_else(
                || rfs::fstat(&opened),
                |error| Err(rustix::io::Errno::from_raw_os_error(error)),
            ) {
                Ok(stat) => stat,
                Err(error) => {
                    // O_PATH cannot release locks. All lockable unknown opens use quarantine.
                    #[cfg(not(target_os = "linux"))]
                    self.quarantine(opened, None);
                    return Err(io_error(error));
                }
            };
            let identity = crate::infra::fs::raw_stat_identity(&stat);
            if FileType::from_raw_mode(stat.st_mode) != FileType::RegularFile
                || identity != target.identity()
            {
                #[cfg(not(target_os = "linux"))]
                self.quarantine(opened, Some(identity));
                return Err(Error::Conflict(
                    "database changed after capability resolution".into(),
                ));
            }
            Ok(PrimaryClaim {
                token,
                _pin: opened,
            })
        }
        #[cfg(windows)]
        {
            let _ = target;
            Ok(PrimaryClaim { token })
        }
    }

    pub(crate) fn ordinary_live(&self, identity: (u64, u64)) -> bool {
        cfg!(unix) && self.ordinary.contains_key(&identity)
    }

    pub(crate) fn check_sqlite(&self, identity: (u64, u64)) -> Result<(), Error> {
        if self.ordinary_live(identity) {
            Err(Error::Conflict(
                "file is open through an ordinary capability".into(),
            ))
        } else if self.sidecar_live(identity) {
            Err(Error::Conflict(
                "file is open through a SQLite binding".into(),
            ))
        } else {
            Ok(())
        }
    }

    #[cfg(any(test, windows))]
    pub(crate) fn admit(&mut self, identity: (u64, u64)) -> Result<(), Error> {
        self.admit_class(identity, OwnerClass::Capability)
    }

    fn sidecar_live(&self, identity: (u64, u64)) -> bool {
        #[cfg(unix)]
        return self.sidecar_counts.contains_key(&identity);
        #[cfg(windows)]
        {
            let _ = identity;
            false
        }
    }

    fn check_class(&self, identity: (u64, u64), class: OwnerClass) -> Result<(), Error> {
        self.check_sqlite_owners(identity, class)?;
        match class {
            #[cfg(unix)]
            OwnerClass::SqliteSidecar(_) if self.ordinary_live(identity) => Err(Error::Conflict(
                "file is open through an ordinary capability".into(),
            )),
            _ => Ok(()),
        }
    }

    /// The part of [`Self::check_class`] that is never stale: SQLite's primaries and sidecars
    /// keep their inode until they are counted out.
    fn check_sqlite_owners(&self, identity: (u64, u64), class: OwnerClass) -> Result<(), Error> {
        let other_sqlite_owner = match class {
            OwnerClass::Capability => self.sidecar_live(identity),
            #[cfg(unix)]
            OwnerClass::SqliteSidecar(token) => self
                .sidecar_counts
                .get(&identity)
                .is_some_and(|(owner, _)| *owner != token),
        };
        if other_sqlite_owner || (cfg!(unix) && self.sqlite_live(identity)) {
            return Err(Error::Conflict(
                "file is open through a SQLite binding".into(),
            ));
        }
        Ok(())
    }

    fn admit_class(&mut self, identity: (u64, u64), class: OwnerClass) -> Result<(), Error> {
        self.check_class(identity, class)?;
        self.count_in(identity, class)
    }

    /// Admits an inode this process has just created exclusively. An ordinary count under its
    /// number belongs to a deleted file that is closed and not yet counted out, so it refuses
    /// nothing. Both classes count separately, and the late release takes only its own count.
    #[cfg(unix)]
    fn admit_created(&mut self, identity: (u64, u64), class: OwnerClass) -> Result<(), Error> {
        self.check_sqlite_owners(identity, class)?;
        self.count_in(identity, class)
    }

    fn count_in(&mut self, identity: (u64, u64), class: OwnerClass) -> Result<(), Error> {
        let count = match class {
            OwnerClass::Capability => self.ordinary.entry(identity).or_default(),
            #[cfg(unix)]
            OwnerClass::SqliteSidecar(token) => {
                &mut self.sidecar_counts.entry(identity).or_insert((token, 0)).1
            }
        };
        *count = count
            .checked_add(1)
            .ok_or_else(|| Error::ResourceLimit("ordinary file owner count exhausted".into()))?;
        Ok(())
    }

    fn release(&mut self, identity: (u64, u64), class: OwnerClass) {
        let count = match class {
            OwnerClass::Capability => self.ordinary.get_mut(&identity),
            #[cfg(unix)]
            OwnerClass::SqliteSidecar(token) => self
                .sidecar_counts
                .get_mut(&identity)
                .filter(|(owner, _)| *owner == token)
                .map(|(_, count)| count),
        };
        if let Some(count) = count {
            *count -= 1;
            if *count == 0 {
                match class {
                    OwnerClass::Capability => {
                        self.ordinary.remove(&identity);
                    }
                    #[cfg(unix)]
                    OwnerClass::SqliteSidecar(_) => {
                        self.sidecar_counts.remove(&identity);
                    }
                }
                // A test thread's exiting repositories close their pools after this slot is gone.
                #[cfg(all(test, target_os = "linux"))]
                let _ = FINAL_RELEASE_COUNTS.try_with(|counts| {
                    counts
                        .borrow_mut()
                        .push((identity, open_descriptor_count(identity)));
                });
            }
        }
    }

    #[cfg(unix)]
    pub(crate) fn open_admitted(&self) -> bool {
        self.unclassified_descriptors.len() < QUARANTINE_ADMISSION_LIMIT
            && !self
                .quarantined_descriptors
                .values()
                .any(|files| files.len() >= QUARANTINE_ADMISSION_LIMIT)
    }

    #[cfg(unix)]
    pub(crate) fn quarantine(&mut self, file: File, identity: Option<(u64, u64)>) {
        match identity {
            Some(identity) if self.sqlite_live(identity) || self.sidecar_live(identity) => self
                .quarantined_descriptors
                .entry(identity)
                .or_default()
                .push(file),
            Some(_) => drop(file),
            None if !self.any_sqlite_live() => drop(file),
            None => self.unclassified_descriptors.push(file),
        }
    }

    #[cfg(unix)]
    pub(crate) fn drain_quarantine(&mut self) {
        let retired: Vec<_> = self
            .quarantined_descriptors
            .keys()
            .copied()
            .filter(|id| !self.sqlite_live(*id) && !self.sidecar_live(*id))
            .collect();
        for id in retired {
            drop(self.quarantined_descriptors.remove(&id));
        }
        if !self.any_sqlite_live() {
            drop(std::mem::take(&mut self.unclassified_descriptors));
        }
    }
}

/// A regular descriptor with an inseparable capability or SQLite-sidecar owner.
/// Directory carriers are untracked. No consuming raw File escape outside SQLite handoff.
#[derive(Debug)]
pub struct OwnedFile {
    file: Option<File>,
    identity: (u64, u64),
    tracked: bool,
    class: OwnerClass,
}

impl OwnedFile {
    pub(in crate::infra) fn identity(&self) -> (u64, u64) {
        self.identity
    }

    /// Called only by opening adapters while holding admission arbitration.
    fn admitted(file: File, identity: (u64, u64), class: OwnerClass) -> Self {
        Self {
            file: Some(file),
            identity,
            tracked: true,
            class,
        }
    }

    pub(in crate::infra) fn directory(file: File) -> Result<Self, Error> {
        if !file.metadata()?.is_dir() {
            return Err(Error::InvalidInput(
                "descriptor must name a directory".into(),
            ));
        }
        Ok(Self {
            file: Some(file),
            identity: (0, 0),
            tracked: false,
            class: OwnerClass::Capability,
        })
    }

    fn file(&self) -> io::Result<&File> {
        self.file
            .as_ref()
            .ok_or_else(|| io::Error::other("file descriptor was transferred"))
    }
    pub fn metadata(&self) -> io::Result<std::fs::Metadata> {
        self.file()?.metadata()
    }
    pub fn sync_all(&self) -> io::Result<()> {
        crate::infra::fs::sync_file(self.file()?)
    }
    #[cfg(all(test, windows))]
    pub(crate) fn set_len(&self, length: u64) -> io::Result<()> {
        self.file()?.set_len(length)
    }
    #[cfg(target_os = "macos")]
    pub(crate) fn set_times(&self, times: std::fs::FileTimes) -> io::Result<()> {
        self.file()?.set_times(times)
    }
    #[cfg(unix)]
    pub(crate) fn set_permissions(&self, permissions: std::fs::Permissions) -> io::Result<()> {
        self.file()?.set_permissions(permissions)
    }
    #[cfg(test)]
    pub(crate) fn set_modified(&self, modified: std::time::SystemTime) -> io::Result<()> {
        self.file()?.set_modified(modified)
    }
    pub(crate) fn try_clone(&self) -> io::Result<Self> {
        let mut registry = lock().map_err(|error| io::Error::other(error.diagnostic()))?;
        let file = self.file()?.try_clone()?;
        if self.tracked {
            registry
                .admit_class(self.identity, self.class)
                .map_err(|error| io::Error::other(error.diagnostic()))?;
        }
        Ok(Self {
            file: Some(file),
            identity: self.identity,
            tracked: self.tracked,
            class: self.class,
        })
    }

    /// The only native transfer is into SQLite's owning registration, which retains the lease.
    #[cfg(unix)]
    pub(crate) fn handoff_sqlite(
        mut self,
        registration: &Registration,
        holds_locks: bool,
    ) -> Result<std::os::fd::RawFd, Error> {
        use std::os::fd::IntoRawFd;
        let mut registry = lock()?;
        registry.release_deleted_sidecars(registration.token);
        let identity = self.identity;
        let owners = registry
            .sqlite_sidecars
            .entry(registration.token)
            .or_default();
        if let Some(pin) = owners.files.get_mut(&identity) {
            pin.holds_locks |= holds_locks;
            let native = self.file.take().ok_or_else(|| {
                Error::Conflict("SQLite sidecar descriptor is unavailable".into())
            })?;
            self.close_under(&mut registry);
            Ok(native.into_raw_fd())
        } else {
            // Pin the inode without closing any newly opened descriptor. SQLite takes the original
            // descriptor. This duplicate closes after the last connection, or once the file is
            // deleted and holds no locks.
            let pin = self.file()?.try_clone()?;
            let native = self.file.replace(pin).ok_or_else(|| {
                Error::Conflict("SQLite sidecar descriptor is unavailable".into())
            })?;
            owners.files.insert(
                identity,
                SidecarPin {
                    file: self,
                    holds_locks,
                },
            );
            Ok(native.into_raw_fd())
        }
    }

    fn close_under(&mut self, registry: &mut Registry) {
        drop(self.file.take());
        if self.tracked {
            registry.release(self.identity, self.class);
            self.tracked = false;
        }
    }
}

impl Drop for OwnedFile {
    fn drop(&mut self) {
        if !self.tracked {
            return;
        }
        if matches!(self.class, OwnerClass::Capability) {
            #[cfg(all(test, unix))]
            wait_at_final_close_barriers();
            drop(self.file.take());
        }
        let mut registry = REGISTRY
            .get_or_init(|| Mutex::new(Registry::default()))
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        // Still open means a sidecar, which closes below.
        #[cfg(all(test, unix))]
        if self.file.is_some() {
            wait_at_final_close_barriers();
        }
        self.close_under(&mut registry);
    }
}

/// Fixed test barriers, not callbacks, expose the moment before a dropped descriptor closes.
#[cfg(all(test, unix))]
fn wait_at_final_close_barriers() {
    if let Some((entered, resume)) = FINAL_CLOSE_BARRIERS
        .try_with(|slot| slot.borrow_mut().take())
        .ok()
        .flatten()
    {
        entered.wait();
        resume.wait();
    }
}

impl Read for OwnedFile {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        self.file()?.read(bytes)
    }
}
impl Read for &OwnedFile {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        self.file()?.read(bytes)
    }
}
impl Write for OwnedFile {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.file()?.write(bytes)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.file()?.flush()
    }
}
impl Seek for OwnedFile {
    fn seek(&mut self, position: io::SeekFrom) -> io::Result<u64> {
        self.file()?.seek(position)
    }
}

#[cfg(unix)]
impl std::os::fd::AsFd for OwnedFile {
    fn as_fd(&self) -> std::os::fd::BorrowedFd<'_> {
        // The descriptor is present for the full borrowed carrier lifetime.
        unsafe { std::os::fd::BorrowedFd::borrow_raw(std::os::fd::AsRawFd::as_raw_fd(self)) }
    }
}
#[cfg(unix)]
impl std::os::fd::AsRawFd for OwnedFile {
    fn as_raw_fd(&self) -> std::os::fd::RawFd {
        self.file
            .as_ref()
            .map_or(-1, std::os::fd::AsRawFd::as_raw_fd)
    }
}
#[cfg(windows)]
impl std::os::windows::io::AsRawHandle for OwnedFile {
    fn as_raw_handle(&self) -> std::os::windows::io::RawHandle {
        self.file.as_ref().map_or(
            std::ptr::null_mut(),
            std::os::windows::io::AsRawHandle::as_raw_handle,
        )
    }
}

/// Metadata is shared without exposing a File that could mint an unowned duplicate.
pub trait FileMetadata {
    fn metadata(&self) -> io::Result<std::fs::Metadata>;
    #[cfg(windows)]
    fn native_handle(&self) -> std::os::windows::io::RawHandle;
}
impl FileMetadata for File {
    fn metadata(&self) -> io::Result<std::fs::Metadata> {
        File::metadata(self)
    }
    #[cfg(windows)]
    fn native_handle(&self) -> std::os::windows::io::RawHandle {
        std::os::windows::io::AsRawHandle::as_raw_handle(self)
    }
}
impl FileMetadata for OwnedFile {
    fn metadata(&self) -> io::Result<std::fs::Metadata> {
        OwnedFile::metadata(self)
    }
    #[cfg(windows)]
    fn native_handle(&self) -> std::os::windows::io::RawHandle {
        std::os::windows::io::AsRawHandle::as_raw_handle(self)
    }
}

#[cfg(unix)]
pub(crate) trait NativeFile: FileMetadata + std::os::fd::AsFd {}
#[cfg(unix)]
impl<T: FileMetadata + std::os::fd::AsFd> NativeFile for T {}
#[cfg(windows)]
pub(crate) trait NativeFile: FileMetadata + std::os::windows::io::AsRawHandle {}
#[cfg(windows)]
impl<T: FileMetadata + std::os::windows::io::AsRawHandle> NativeFile for T {}

#[cfg(unix)]
impl std::os::unix::fs::FileExt for OwnedFile {
    fn read_at(&self, bytes: &mut [u8], offset: u64) -> io::Result<usize> {
        self.file()?.read_at(bytes, offset)
    }
    fn write_at(&self, bytes: &[u8], offset: u64) -> io::Result<usize> {
        self.file()?.write_at(bytes, offset)
    }
}

#[cfg(all(test, unix))]
impl OwnedFile {
    pub(crate) fn open(path: impl AsRef<std::path::Path>) -> io::Result<Self> {
        Ok(File::open(path)?.into())
    }
}

#[cfg(test)]
impl From<File> for OwnedFile {
    fn from(file: File) -> Self {
        if file.metadata().unwrap().is_dir() {
            return Self::directory(file).unwrap();
        }
        let identity = crate::infra::path_authority::opened_file_identity(&file).unwrap();
        let admission = lock().unwrap().admit(identity);
        admission.unwrap();
        Self::admitted(file, identity, OwnerClass::Capability)
    }
}

#[cfg(unix)]
pub(crate) fn open_at(
    parent: &File,
    name: &std::ffi::OsStr,
    flags: rustix::fs::OFlags,
    create: bool,
) -> Result<OwnedFile, Error> {
    open_at_mode(
        parent,
        name,
        flags,
        create,
        rustix::fs::Mode::from_raw_mode(0o600),
    )
}

#[cfg(unix)]
pub(crate) fn open_at_mode(
    parent: &File,
    name: &std::ffi::OsStr,
    flags: rustix::fs::OFlags,
    create: bool,
    mode: rustix::fs::Mode,
) -> Result<OwnedFile, Error> {
    open_at_mode_class(parent, name, flags, create, mode, OwnerClass::Capability)
}

#[cfg(unix)]
pub(crate) fn open_sqlite_sidecar_at_mode(
    parent: &File,
    name: &std::ffi::OsStr,
    flags: rustix::fs::OFlags,
    create: bool,
    exclusive: bool,
    mode: rustix::fs::Mode,
    token: u64,
) -> Result<OwnedFile, Error> {
    if create && exclusive {
        create_at_mode_class(parent, name, flags, mode, OwnerClass::SqliteSidecar(token))
    } else {
        open_at_mode_class(
            parent,
            name,
            flags,
            create,
            mode,
            OwnerClass::SqliteSidecar(token),
        )
    }
}

#[cfg(unix)]
fn open_at_mode_class(
    parent: &File,
    name: &std::ffi::OsStr,
    flags: rustix::fs::OFlags,
    create: bool,
    mode: rustix::fs::Mode,
    class: OwnerClass,
) -> Result<OwnedFile, Error> {
    use rustix::fs::{self as rfs, FileType, OFlags};
    let io_error = |error: rustix::io::Errno| Error::from(io::Error::from(error));
    #[cfg(target_os = "linux")]
    {
        use rustix::fs::Mode;
        use std::os::fd::AsRawFd;
        let path_file = match rfs::openat(
            parent,
            name,
            OFlags::PATH | OFlags::NOFOLLOW | OFlags::CLOEXEC,
            Mode::empty(),
        ) {
            Ok(fd) => File::from(fd),
            Err(error) if error == rustix::io::Errno::NOENT && create => {
                match create_at_mode_class(parent, name, flags, mode, class) {
                    Err(Error::Io(error)) if error.raw_os_error() == Some(libc::EEXIST) => {
                        return open_at_mode_class(parent, name, flags, false, mode, class)
                    }
                    result => return result,
                }
            }
            Err(error) => return Err(io_error(error)),
        };
        let stat = inspect(&path_file).map_err(io_error)?;
        if FileType::from_raw_mode(stat.st_mode) == FileType::Symlink {
            return Err(Error::from(io::Error::from_raw_os_error(libc::ELOOP)));
        }
        if FileType::from_raw_mode(stat.st_mode) != FileType::RegularFile {
            // This exact non-regular inode cannot hold a regular database reservation. Open
            // nonblocking only to preserve the kernel's access error before the kind refusal.
            let special = rfs::openat(
                rfs::CWD,
                format!("/proc/self/fd/{}", path_file.as_raw_fd()),
                flags | OFlags::CLOEXEC | OFlags::NONBLOCK,
                Mode::empty(),
            )
            .map_err(io_error)?;
            drop(special);
            return Err(Error::InvalidInput("target must be a regular file".into()));
        }
        let identity = crate::infra::fs::raw_stat_identity(&stat);
        #[cfg(test)]
        after_identify();
        let mut registry = lock()?;
        if !registry.open_admitted() {
            return Err(Error::from(io::Error::from_raw_os_error(libc::EMFILE)));
        }
        registry.admit_class(identity, class)?;
        let mut owned = OwnedFile {
            file: None,
            identity,
            tracked: true,
            class,
        };
        drop(registry);
        #[cfg(test)]
        let reopen_error =
            OPEN_TEST_CONTROLS.with(|controls| controls.borrow_mut().reopen_error.take());
        #[cfg(not(test))]
        let reopen_error: Option<i32> = None;
        let reopened = match reopen_error {
            Some(error) => Err(rustix::io::Errno::from_raw_os_error(error)),
            None => rfs::openat(
                rfs::CWD,
                format!("/proc/self/fd/{}", path_file.as_raw_fd()),
                flags | OFlags::CLOEXEC,
                Mode::empty(),
            ),
        };
        match reopened {
            Ok(fd) => {
                owned.file = Some(File::from(fd));
                Ok(owned)
            }
            Err(error) => Err(io_error(error)),
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        let expected = match rfs::statat(parent, name, rfs::AtFlags::SYMLINK_NOFOLLOW) {
            Ok(stat) => crate::infra::fs::raw_stat_identity(&stat),
            Err(error) if error == rustix::io::Errno::NOENT && create => {
                #[cfg(test)]
                after_identify();
                return match create_at_mode_class(parent, name, flags, mode, class) {
                    Err(Error::Io(error)) if error.raw_os_error() == Some(libc::EEXIST) => {
                        open_at_mode_class(parent, name, flags, false, mode, class)
                    }
                    result => result,
                };
            }
            Err(error) => return Err(io_error(error)),
        };
        #[cfg(test)]
        after_identify();
        let mut registry = lock()?;
        if !registry.open_admitted() {
            return Err(Error::from(io::Error::from_raw_os_error(libc::EMFILE)));
        }
        registry.check_class(expected, class)?;
        let opened = File::from(
            rfs::openat(
                parent,
                name,
                flags | OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::NONBLOCK,
                mode,
            )
            .map_err(io_error)?,
        );
        let stat = match inspect(&opened) {
            Ok(stat) => stat,
            Err(error) => {
                registry.quarantine(opened, None);
                return Err(io_error(error));
            }
        };
        let identity = crate::infra::fs::raw_stat_identity(&stat);
        if let Err(error) = registry.admit_class(identity, class) {
            registry.quarantine(opened, Some(identity));
            return Err(error);
        }
        let owned = OwnedFile::admitted(opened, identity, class);
        drop(registry);
        if expected != identity {
            return Err(Error::Conflict("file changed while opening".into()));
        }
        if FileType::from_raw_mode(stat.st_mode) != FileType::RegularFile {
            return Err(Error::InvalidInput("target must be a regular file".into()));
        }
        if !flags.contains(OFlags::NONBLOCK) {
            let current = rfs::fcntl_getfl(&owned).map_err(io_error)?;
            rfs::fcntl_setfl(&owned, current - OFlags::NONBLOCK).map_err(io_error)?;
        }
        Ok(owned)
    }
}

#[cfg(unix)]
pub(crate) fn create_at_mode(
    parent: &File,
    name: &std::ffi::OsStr,
    flags: rustix::fs::OFlags,
    mode: rustix::fs::Mode,
) -> Result<OwnedFile, Error> {
    create_at_mode_class(parent, name, flags, mode, OwnerClass::Capability)
}

/// Creates a file whose random name nobody else can know, without holding the arbitration while
/// the volume answers. SQLite cannot claim the new inode before it is counted, because it would
/// have to open it by that name.
#[cfg(unix)]
pub(crate) fn create_temp_at_mode(
    parent: &File,
    random_name: &std::ffi::OsStr,
    flags: rustix::fs::OFlags,
    mode: rustix::fs::Mode,
) -> Result<OwnedFile, Error> {
    create_admitted(
        parent,
        random_name,
        flags,
        mode,
        OwnerClass::Capability,
        Arbitration::ReleasedWhileCreating,
    )
}

#[cfg(unix)]
fn create_at_mode_class(
    parent: &File,
    name: &std::ffi::OsStr,
    flags: rustix::fs::OFlags,
    mode: rustix::fs::Mode,
    class: OwnerClass,
) -> Result<OwnedFile, Error> {
    create_admitted(parent, name, flags, mode, class, Arbitration::Held)
}

#[cfg(unix)]
#[derive(Clone, Copy, PartialEq, Eq)]
enum Arbitration {
    /// SQLite could claim the name between its creation and its admission.
    Held,
    ReleasedWhileCreating,
}

#[cfg(unix)]
fn create_admitted(
    parent: &File,
    name: &std::ffi::OsStr,
    flags: rustix::fs::OFlags,
    mode: rustix::fs::Mode,
    class: OwnerClass,
    arbitration: Arbitration,
) -> Result<OwnedFile, Error> {
    use rustix::fs::{self as rfs, OFlags};
    let registry = lock()?;
    if !registry.open_admitted() {
        return Err(Error::from(io::Error::from_raw_os_error(libc::EMFILE)));
    }
    let held = (arbitration == Arbitration::Held).then_some(registry);
    let opened = File::from(
        rfs::openat(
            parent,
            name,
            flags | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC,
            mode,
        )
        .map_err(|error| Error::from(io::Error::from(error)))?,
    );
    #[cfg(test)]
    run_create_hook(false);
    let inspected = inspect_created(&opened);
    let mut registry = match held.map_or_else(lock, Ok) {
        Ok(registry) => registry,
        Err(error) => return Err(compensate_created(parent, name, &opened, None, error).0),
    };
    let stat = match inspected {
        Ok(stat) => stat,
        Err(error) => {
            let (error, identity) = compensate_created(parent, name, &opened, None, error);
            registry.quarantine(opened, identity);
            return Err(error);
        }
    };
    let identity = crate::infra::fs::raw_stat_identity(&stat);
    let validation = (|| {
        if rfs::FileType::from_raw_mode(stat.st_mode) != rfs::FileType::RegularFile {
            return Err(Error::InvalidInput(
                "created file must be a regular file".into(),
            ));
        }
        #[cfg(test)]
        if CREATE_TEST_CONTROLS
            .with(|slot| slot.borrow_mut().admission_failure.take())
            .is_some()
        {
            return Err(Error::Conflict(
                "injected created-file admission failure".into(),
            ));
        }
        #[cfg(test)]
        if CREATE_TEST_CONTROLS.with(|slot| slot.borrow().reused_inode) {
            registry.count_in(identity, OwnerClass::Capability)?;
        }
        registry.admit_created(identity, class)
    })();
    if let Err(error) = validation {
        let (error, _) = compensate_created(parent, name, &opened, Some(identity), error);
        registry.quarantine(opened, Some(identity));
        return Err(error);
    }
    Ok(OwnedFile::admitted(opened, identity, class))
}

#[cfg(all(test, unix))]
#[derive(Default)]
pub(crate) struct CreateTestControls {
    pub(crate) identity_failures: usize,
    pub(crate) admission_failure: Option<()>,
    /// Counts the new inode as if a deleted file with its number were not yet counted out.
    pub(crate) reused_inode: bool,
    pub(crate) after_create: Option<Box<dyn FnOnce() + Send>>,
    pub(crate) before_cleanup: Option<Box<dyn FnOnce() + Send>>,
}

#[cfg(all(test, unix))]
thread_local! {
    pub(crate) static CREATE_TEST_CONTROLS: std::cell::RefCell<CreateTestControls> = std::cell::RefCell::new(CreateTestControls::default());
}

#[cfg(all(test, unix))]
fn run_create_hook(cleanup: bool) {
    let hook = CREATE_TEST_CONTROLS.with(|slot| {
        let mut controls = slot.borrow_mut();
        if cleanup {
            controls.before_cleanup.take()
        } else {
            controls.after_create.take()
        }
    });
    if let Some(hook) = hook {
        hook();
    }
}

#[cfg(unix)]
fn inspect_created(file: &File) -> Result<rustix::fs::Stat, Error> {
    #[cfg(test)]
    if CREATE_TEST_CONTROLS.with(|slot| {
        let mut controls = slot.borrow_mut();
        if controls.identity_failures == 0 {
            false
        } else {
            controls.identity_failures -= 1;
            true
        }
    }) {
        return Err(Error::Io(Box::new(io::Error::other(
            "injected created-file identity failure",
        ))));
    }
    rustix::fs::fstat(file).map_err(|error| Error::from(io::Error::from(error)))
}

#[cfg(unix)]
fn compensate_created(
    parent: &File,
    name: &std::ffi::OsStr,
    file: &File,
    identity: Option<(u64, u64)>,
    primary: Error,
) -> (Error, Option<(u64, u64)>) {
    // Descriptor provenance is mandatory. A pathname observation never establishes ownership.
    let observed = identity.map_or_else(
        || inspect_created(file).map(|stat| crate::infra::fs::raw_stat_identity(&stat)),
        Ok,
    );
    let identity = observed.as_ref().ok().copied();
    #[cfg(test)]
    run_create_hook(true);
    let removal = observed
        .and_then(|identity| crate::infra::fs::remove_entry_at(parent, name, identity, false));
    (
        crate::infra::fs::created_leaf_error_after_cleanup(
            primary,
            removal,
            "exclusive create",
            name,
        ),
        identity,
    )
}

#[cfg(all(test, windows))]
mod windows_tests {
    use super::*;
    use crate::infra::fs::{open_regular_at, RegularFileAccess};

    #[test]
    fn cross_capability_windows_carrier_preserves_rights_clone_and_sqlite_coexistence() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("carrier.db3");
        File::create(&path).unwrap();
        let parent = crate::infra::fs::windows_test_parent(root.path());
        let leaf = path.file_name().unwrap();
        let mut read_only = open_regular_at(&parent, leaf, RegularFileAccess::ReadOnly).unwrap();
        assert!(read_only.write_all(b"refused").is_err());
        assert!(read_only.set_len(4).is_err());
        let target =
            crate::infra::path_authority::DatabaseFileTarget::for_test_path(&path).unwrap();
        let bound = crate::db::bound_sqlite::BoundDatabase::acquire(&target).unwrap();
        let mut writer = open_regular_at(&parent, leaf, RegularFileAccess::ReadWrite).unwrap();
        writer.write_all(b"ordinary").unwrap();
        writer.sync_all().unwrap();
        let mut duplicate = writer.try_clone().unwrap();
        drop(writer);
        duplicate.seek(io::SeekFrom::Start(0)).unwrap();
        let mut bytes = Vec::new();
        duplicate.read_to_end(&mut bytes).unwrap();
        assert_eq!(bytes, b"ordinary");
        assert_eq!(
            crate::infra::path_authority::opened_file_identity(&duplicate).unwrap(),
            target.identity()
        );
        drop(duplicate);
        drop(read_only);
        drop(bound);
    }
}

#[cfg(windows)]
pub(in crate::infra) fn own_windows(file: File) -> Result<OwnedFile, Error> {
    let identity = crate::infra::path_authority::opened_file_identity(&file)?;
    lock()?.admit(identity)?;
    Ok(OwnedFile::admitted(file, identity, OwnerClass::Capability))
}

#[cfg(windows)]
pub(in crate::infra) fn own_windows_created(
    file: File,
    identity: (u64, u64),
) -> Result<OwnedFile, (Error, File)> {
    let result = lock().and_then(|mut registry| {
        #[cfg(test)]
        if WINDOWS_CREATED_ADMISSION_FAILURE.with(std::cell::Cell::take) {
            return Err(Error::Conflict(
                "injected created-file admission failure".into(),
            ));
        }
        registry.admit(identity)
    });
    match result {
        Ok(()) => Ok(OwnedFile::admitted(file, identity, OwnerClass::Capability)),
        Err(error) => Err((error, file)),
    }
}

#[cfg(all(test, windows))]
thread_local! {
    pub(crate) static WINDOWS_CREATED_ADMISSION_FAILURE: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

#[cfg(all(test, unix))]
mod created_tests {
    use super::*;
    use crate::infra::fs::{create_regular_at, open_or_create_regular_at, NewEntryAccess};
    use std::ffi::OsStr;

    fn controls(value: CreateTestControls) {
        CREATE_TEST_CONTROLS.with(|slot| *slot.borrow_mut() = value);
    }

    /// Opens another file on a second thread. `false` when the arbitration did not let it pass.
    fn another_file_opens(parent: &File) -> bool {
        use crate::infra::fs::{open_regular_at, RegularFileAccess};
        let parent = parent.try_clone().unwrap();
        let (opened, wait) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let other = open_regular_at(
                &parent,
                OsStr::new("other.pgn"),
                RegularFileAccess::ReadOnly,
            );
            let _ = opened.send(other.is_ok());
        });
        wait.recv_timeout(std::time::Duration::from_secs(5))
            .unwrap_or(false)
    }

    #[test]
    fn a_waiting_close_of_an_ordinary_file_blocks_no_other_open() {
        use crate::infra::fs::{open_regular_at, RegularFileAccess};
        use std::sync::{Arc, Barrier};
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("remote.pgn"), b"remote").unwrap();
        std::fs::write(root.path().join("other.pgn"), b"other").unwrap();
        let parent = File::open(root.path()).unwrap();
        let remote = open_regular_at(
            &parent,
            OsStr::new("remote.pgn"),
            RegularFileAccess::ReadOnly,
        )
        .unwrap();
        let identity = remote.identity();
        let (entered, resume) = (Arc::new(Barrier::new(2)), Arc::new(Barrier::new(2)));
        let barriers = (Arc::clone(&entered), Arc::clone(&resume));
        let closer = std::thread::spawn(move || {
            FINAL_CLOSE_BARRIERS.with(|slot| *slot.borrow_mut() = Some(barriers));
            drop(remote);
        });
        entered.wait();
        let other_opened = another_file_opens(&parent);
        let sqlite_refused = other_opened && check_sqlite(identity).is_err();
        resume.wait();
        closer.join().unwrap();
        assert!(other_opened, "the close held the arbitration");
        assert!(
            sqlite_refused,
            "a file that is still open was given to SQLite"
        );
        check_sqlite(identity).unwrap();
    }

    fn arbitration_is_held() -> bool {
        matches!(
            REGISTRY.get().unwrap().try_lock(),
            Err(std::sync::TryLockError::WouldBlock)
        )
    }

    /// Closing any descriptor of a sidecar's inode drops SQLite's locks on it.
    #[test]
    fn a_sidecar_closes_and_a_named_create_is_admitted_under_arbitration() {
        use std::sync::{Arc, Barrier};
        let root = tempfile::tempdir().unwrap();
        let parent = File::open(root.path()).unwrap();
        let (report, reported) = std::sync::mpsc::channel();
        controls(CreateTestControls {
            after_create: Some(Box::new(move || {
                report.send(arbitration_is_held()).unwrap();
            })),
            ..Default::default()
        });
        let (named, _) =
            create_regular_at(&parent, OsStr::new("named.db3"), NewEntryAccess::Private).unwrap();
        assert!(
            reported.try_recv().unwrap(),
            "SQLite could claim a named file before it was counted"
        );
        drop(named);

        let file = File::create(root.path().join("games.db3-shm")).unwrap();
        let identity = crate::infra::path_authority::opened_file_identity(&file).unwrap();
        let class = OwnerClass::SqliteSidecar(u64::MAX);
        lock().unwrap().admit_class(identity, class).unwrap();
        let sidecar = OwnedFile::admitted(file, identity, class);
        let (entered, resume) = (Arc::new(Barrier::new(2)), Arc::new(Barrier::new(2)));
        let barriers = (Arc::clone(&entered), Arc::clone(&resume));
        let closer = std::thread::spawn(move || {
            FINAL_CLOSE_BARRIERS.with(|slot| *slot.borrow_mut() = Some(barriers));
            drop(sidecar);
        });
        entered.wait();
        let held = arbitration_is_held();
        resume.wait();
        closer.join().unwrap();
        assert!(held, "a sidecar closed outside the arbitration");
    }

    #[test]
    fn a_new_sidecar_ignores_the_late_count_of_a_deleted_file_with_its_inode() {
        use rustix::fs::{Mode, OFlags};
        let root = tempfile::tempdir().unwrap();
        let parent = File::open(root.path()).unwrap();
        let class = OwnerClass::SqliteSidecar(u64::MAX);
        controls(CreateTestControls {
            reused_inode: true,
            ..Default::default()
        });
        let created = create_at_mode_class(
            &parent,
            OsStr::new("games.db3-journal"),
            OFlags::RDWR,
            Mode::from_raw_mode(0o600),
            class,
        );
        controls(Default::default());
        let sidecar = created.unwrap();
        let identity = sidecar.identity();
        let refused = |class| lock().unwrap().check_class(identity, class).is_err();
        assert!(
            refused(class),
            "only the create may ignore an ordinary count"
        );
        lock().unwrap().release(identity, OwnerClass::Capability);
        assert!(!refused(class));
        assert!(
            refused(OwnerClass::Capability),
            "the late release must not count the sidecar out"
        );
        drop(sidecar);
        assert!(!refused(OwnerClass::Capability));
    }

    #[test]
    fn a_waiting_create_of_a_temporary_blocks_no_other_open() {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("other.pgn"), b"other").unwrap();
        let parent = File::open(root.path()).unwrap();
        let (report, reported) = std::sync::mpsc::channel();
        let hook_parent = parent.try_clone().unwrap();
        controls(CreateTestControls {
            after_create: Some(Box::new(move || {
                report.send(another_file_opens(&hook_parent)).unwrap();
            })),
            ..Default::default()
        });
        crate::infra::fs::atomic_replace_at(
            &parent,
            OsStr::new("remote.pgn"),
            NewEntryAccess::Private,
            |file| file.write_all(b"game").map_err(Error::from),
        )
        .unwrap()
        .expect_durable();
        assert!(
            reported.try_recv().unwrap(),
            "the create held the arbitration"
        );
    }

    #[test]
    fn created_identity_failure_removes_leaf_and_allows_same_name_retry() {
        for open_or_create in [false, true] {
            let root = tempfile::tempdir().unwrap();
            let parent = File::open(root.path()).unwrap();
            controls(CreateTestControls {
                identity_failures: 1,
                ..Default::default()
            });
            let result = if open_or_create {
                open_or_create_regular_at(&parent, OsStr::new("retry"))
            } else {
                create_regular_at(&parent, OsStr::new("retry"), NewEntryAccess::Private)
                    .map(|(file, _)| file)
            };
            let error = result.unwrap_err();
            assert!(error
                .diagnostic()
                .contains("injected created-file identity failure"));
            assert!(
                !root.path().join("retry").exists(),
                "failed exclusive create left its leaf behind"
            );
            let (file, identity) =
                create_regular_at(&parent, OsStr::new("retry"), NewEntryAccess::Private).unwrap();
            assert_eq!(file.identity(), identity);
            assert_eq!(
                identity,
                crate::infra::path_authority::opened_file_identity(&file).unwrap()
            );
        }
    }

    #[test]
    fn created_persistent_identity_failure_preserves_leaf_and_quarantines_unknown_descriptor() {
        crate::db::bound_sqlite::run_isolated_ownership_test(
            "infra::inode_ownership::created_tests::created_persistent_identity_failure_preserves_leaf_and_quarantines_unknown_descriptor",
            || {
                use std::os::fd::AsRawFd;

                let root = tempfile::tempdir().unwrap();
                let primary = root.path().join("primary.db3");
                File::create(&primary).unwrap();
                let target = crate::infra::path_authority::DatabaseFileTarget::for_test_path(&primary).unwrap();
                let bound = crate::db::bound_sqlite::BoundDatabase::acquire(&target).unwrap();
                let parent = File::open(root.path()).unwrap();
                let before = lock().unwrap().unclassified_descriptors.len();
                controls(CreateTestControls {
                    identity_failures: 2,
                    ..Default::default()
                });
                let error = create_regular_at(&parent, OsStr::new("unknown"), NewEntryAccess::Private).unwrap_err();
                assert!(root.path().join("unknown").exists());
                assert!(matches!(error, Error::OperationAndCleanup { .. }));
                let retained_fd = {
                    let registry = lock().unwrap();
                    assert_eq!(registry.unclassified_descriptors.len(), before + 1);
                    registry.unclassified_descriptors[before].as_raw_fd()
                };
                assert_ne!(unsafe { libc::fcntl(retained_fd, libc::F_GETFD) }, -1, "unknown descriptor remains live while its binding is held");
                drop(bound);
                assert_eq!(lock().unwrap().unclassified_descriptors.len(), before);
                assert_eq!(unsafe { libc::fcntl(retained_fd, libc::F_GETFD) }, -1, "final binding retirement closes the quarantined descriptor");
                assert_eq!(io::Error::last_os_error().raw_os_error(), Some(libc::EBADF));
            },
        );
    }

    #[test]
    fn created_admission_failure_removes_known_inode_and_closes_under_arbitration() {
        // The descriptor scan reads every fd in this process. A parallel test can reuse the
        // unlinked inode before the scan, which fails the assertion after the descriptor closed.
        crate::db::bound_sqlite::run_isolated_ownership_test(
            "infra::inode_ownership::created_tests::created_admission_failure_removes_known_inode_and_closes_under_arbitration",
            || {
                let root = tempfile::tempdir().unwrap();
                let parent = File::open(root.path()).unwrap();
                let identity_slot = std::sync::Arc::new(Mutex::new(None));
                let recorded = identity_slot.clone();
                let path = root.path().join("admission");
                controls(CreateTestControls {
                    admission_failure: Some(()),
                    after_create: Some(Box::new(move || {
                        use std::os::unix::fs::MetadataExt;
                        let metadata = std::fs::metadata(path).unwrap();
                        *recorded.lock().unwrap() = Some((metadata.dev(), metadata.ino()));
                    })),
                    ..Default::default()
                });
                let error = create_regular_at(&parent, OsStr::new("admission"), NewEntryAccess::Private).unwrap_err();
                assert!(error.diagnostic().contains("admission failure"));
                assert!(!root.path().join("admission").exists());
                let identity = identity_slot.lock().unwrap().unwrap();
                assert!(open_descriptor_fds(identity).is_empty());
                assert!(!lock().unwrap().ordinary.contains_key(&identity));
            },
        );
    }

    #[test]
    fn created_cleanup_preserves_replacement_and_both_private_diagnostics() {
        let root = tempfile::tempdir().unwrap();
        let parent = File::open(root.path()).unwrap();
        let path = root.path().join("replacement");
        let original = root.path().join("original");
        controls(CreateTestControls {
            identity_failures: 1,
            before_cleanup: Some(Box::new(move || {
                std::fs::rename(&path, original).unwrap();
                std::fs::write(path, b"sentinel").unwrap();
            })),
            ..Default::default()
        });
        let error = create_regular_at(&parent, OsStr::new("replacement"), NewEntryAccess::Private)
            .unwrap_err();
        let Error::OperationAndCleanup { primary, cleanup } = &error else {
            panic!("{error:?}")
        };
        assert!(primary.contains("injected created-file identity failure"));
        assert!(cleanup.contains("changed"));
        assert_eq!(
            std::fs::read(root.path().join("replacement")).unwrap(),
            b"sentinel"
        );
        let wire = serde_json::to_value(&error).unwrap();
        assert_eq!(wire["category"], "operation-and-cleanup");
        assert_eq!(
            wire["message"],
            "Operation failed; temporary cleanup also failed"
        );
        assert!(!wire.to_string().contains("injected"));
    }

    #[test]
    fn created_cleanup_accepts_missing_leaf_and_retains_parent_through_rename() {
        for remove in [false, true] {
            let root = tempfile::tempdir().unwrap();
            let directory = root.path().join("parent");
            let moved = root.path().join("moved");
            std::fs::create_dir(&directory).unwrap();
            let parent = File::open(&directory).unwrap();
            let path = directory.join("leaf");
            controls(CreateTestControls {
                identity_failures: 1,
                before_cleanup: Some(Box::new(move || {
                    if remove {
                        std::fs::remove_file(path).unwrap();
                    }
                    std::fs::rename(&directory, moved).unwrap();
                    std::fs::create_dir(&directory).unwrap();
                    std::fs::write(directory.join("leaf"), b"sentinel").unwrap();
                })),
                ..Default::default()
            });
            let error = create_regular_at(&parent, OsStr::new("leaf"), NewEntryAccess::Private)
                .unwrap_err();
            assert!(!matches!(error, Error::OperationAndCleanup { .. }));
            assert!(!root.path().join("moved/leaf").exists());
            assert_eq!(
                std::fs::read(root.path().join("parent/leaf")).unwrap(),
                b"sentinel"
            );
        }
    }

    #[test]
    fn created_open_or_create_preserves_existing_bytes_without_arming_rollback() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("existing");
        std::fs::write(&path, b"sentinel").unwrap();
        let parent = File::open(root.path()).unwrap();
        controls(CreateTestControls {
            identity_failures: 1,
            ..Default::default()
        });
        let file = open_or_create_regular_at(&parent, OsStr::new("existing")).unwrap();
        assert_eq!(std::fs::read(path).unwrap(), b"sentinel");
        assert_eq!(
            file.identity(),
            crate::infra::path_authority::opened_file_identity(&file).unwrap()
        );
        controls(Default::default());
    }

    #[test]
    fn created_cleanup_parent_sync_uncertainty_keeps_primary_and_warns() {
        use crate::infra::fs::{scoped_test_removal_injector, RemovalFault, RemovalFaultPoint};
        let root = tempfile::tempdir().unwrap();
        let parent = File::open(root.path()).unwrap();
        let _guard = scoped_test_removal_injector(std::sync::Arc::new(RemovalFault(
            RemovalFaultPoint::ParentSync,
        )));
        let capture = crate::error::LogCaptureScope::start();
        controls(CreateTestControls {
            identity_failures: 1,
            ..Default::default()
        });
        let error =
            create_regular_at(&parent, OsStr::new("sync"), NewEntryAccess::Private).unwrap_err();
        assert!(!matches!(error, Error::OperationAndCleanup { .. }));
        assert!(!root.path().join("sync").exists());
        assert!(capture
            .messages()
            .iter()
            .any(|message| message.contains("exclusive create leaf")
                && message.contains("parent sync is uncertain")));
    }

    #[cfg(not(target_os = "linux"))]
    #[test]
    fn created_open_or_create_preserves_an_appearing_existing_leaf() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("appearing");
        let parent = File::open(root.path()).unwrap();
        OPEN_TEST_CONTROLS.with(|slot| {
            slot.borrow_mut().after_identify = Some(Box::new(move || {
                std::fs::write(path, b"sentinel").unwrap();
            }))
        });
        controls(CreateTestControls {
            identity_failures: 1,
            ..Default::default()
        });
        drop(open_or_create_regular_at(&parent, OsStr::new("appearing")).unwrap());
        assert_eq!(
            std::fs::read(root.path().join("appearing")).unwrap(),
            b"sentinel"
        );
        controls(Default::default());
    }
}
