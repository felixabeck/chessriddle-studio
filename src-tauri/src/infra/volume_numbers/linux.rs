use crate::{
    error::Error,
    infra::system_start::{boot_id, BOOT_ID},
};
use rustix::fs::{self as rfs, Mode, OFlags};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    ffi::OsString,
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    os::{
        fd::AsRawFd,
        unix::{
            ffi::OsStringExt,
            fs::{MetadataExt, OpenOptionsExt},
        },
    },
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard},
};

const FILE_NAME: &str = "volume-numbers.json";
/// Follows the file's own name; a UUID completes it.
const SET_ASIDE_INFIX: &str = ".unreadable-";
const SCHEMA_VERSION: u32 = 1;
/// Every disk a user ever stores something on takes one entry.
const MAX_VOLUMES: usize = 1024;
const MAX_FILE_BYTES: u64 = 1024 * 1024;
/// The kernel encodes a device number in 32 bits, so neither mark can meet a real one.
const ASSIGNED_MARK: u64 = 1 << 63;
const DISPLACED_MARK: u64 = 1 << 62;
/// The two highest bits of a stand-in for an inode. SQLite and JSON readers get a positive number.
const STAND_IN_MARK: u64 = 1 << 62;
const STAND_IN_MASK: u64 = 3 << 62;
/// The root folder of FAT and exFAT, the only one with a lasting inode.
const FAT_ROOT_INODE: u64 = 1;

static STATE: Mutex<Option<VolumeNumbers>> = Mutex::new(None);

/// Loads the stored numbers. Until then [`stable_identity`] returns raw numbers.
///
/// Fails when the file exists and cannot be read: it may be intact, and numbers given out
/// without it would contradict it in every store written during this run.
pub(crate) fn initialize(app_data: &Path) -> Result<(), Error> {
    let numbers = VolumeNumbers::load(
        app_data.join(FILE_NAME),
        Box::new(SystemMounts::new()),
        system_start(),
    )?;
    *lock() = Some(numbers);
    Ok(())
}

/// The pair that stands for an object: the number of the volume `device` currently belongs to, and
/// the inode or its stand-in.
pub(crate) fn stable_identity(device: u64, inode: u64) -> (u64, u64) {
    with_numbers(|numbers| (numbers.number(device), numbers.inode_number(device, inode)))
        .unwrap_or((device, inode))
}

/// Whether `number` was given to a volume with an identity of its own. No other volume gets it, so
/// two objects that carry it are on the same volume, whenever each of them was recorded.
pub(crate) fn is_lasting(number: u64, _: &Path) -> bool {
    with_numbers(|numbers| numbers.is_assigned(number)).unwrap_or(false)
}

/// Whether Linux makes up the inodes of the filesystem on `device` while it is mounted.
pub(crate) fn has_made_up_inodes(device: u64) -> bool {
    with_numbers(|numbers| {
        numbers.refresh();
        numbers.mounted.made_up_inodes.contains(&device)
    })
    .unwrap_or(false)
}

/// Whether `inode` can be a stand-in. Other filesystems may use the same range, so only
/// [`has_made_up_inodes`] proves it.
pub(crate) fn is_stand_in(inode: u64) -> bool {
    inode & STAND_IN_MASK == STAND_IN_MARK
}

/// `None` before [`initialize`].
fn with_numbers<T>(read: impl Fn(&mut VolumeNumbers) -> T) -> Option<T> {
    #[cfg(any(test, feature = "test-support"))]
    if let Some(value) = test_support::with_numbers(&read) {
        return Some(value);
    }
    lock().as_mut().map(read)
}

/// Names this start of the system. Linux counts made-up inodes from there. An invented name is safe
/// here, because it only gives files new numbers. `SystemStart` must not use it: there it would
/// prove a restart that never happened.
fn system_start() -> String {
    boot_id().unwrap_or_else(|error| {
        log::warn!("{BOOT_ID} cannot be read, files on FAT drives get new numbers at every start of Studio: {error}");
        uuid::Uuid::new_v4().to_string()
    })
}

fn lock() -> MutexGuard<'static, Option<VolumeNumbers>> {
    STATE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// The volumes mounted at one moment.
#[derive(Clone, Debug, Default, PartialEq)]
pub(super) struct Mounted {
    /// The identity of each device that has one.
    identities: HashMap<u64, String>,
    /// Every mount of a block device, also of one without an identity: its number and its whole
    /// mountinfo row. An unchanged row is still the same mount. Btrfs is left out: its identity
    /// comes from the kernel, not from a link that can move.
    block_mounts: HashSet<(u64, Vec<u8>)>,
    /// Devices with a filesystem that stores no inodes.
    made_up_inodes: HashSet<u64>,
}

pub(super) trait Mounts: Send {
    /// `None` when nothing was mounted or unmounted since the last call.
    fn changed(&mut self) -> io::Result<Option<Mounted>>;
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredNumbers {
    schema_version: u32,
    numbers: BTreeMap<String, u64>,
}

pub(super) struct VolumeNumbers {
    path: PathBuf,
    mounts: Box<dyn Mounts>,
    mounted: Mounted,
    /// Volume identity to its number. An entry never changes and is never removed.
    assigned: BTreeMap<String, u64>,
    /// Volumes whose number could not be stored. They count as having no identity while they
    /// stay mounted, because no store may hold a number the file does not explain.
    unstored: HashSet<String>,
    mounts_unreadable: bool,
    /// Goes into every stand-in, so that an inode used again after a restart gets another one.
    system_start: String,
}

impl VolumeNumbers {
    pub(super) fn load(
        path: PathBuf,
        mounts: Box<dyn Mounts>,
        system_start: String,
    ) -> Result<Self, Error> {
        Ok(Self {
            assigned: read_numbers(&path)?,
            path,
            mounts,
            mounted: Mounted::default(),
            unstored: HashSet::new(),
            mounts_unreadable: false,
            system_start,
        })
    }

    pub(super) fn number(&mut self, device: u64) -> u64 {
        self.refresh();
        let identity = self.mounted.identities.get(&device);
        identity
            .cloned()
            .and_then(|identity| self.volume_number(identity, device))
            .unwrap_or_else(|| self.number_without_identity(device))
    }

    /// Uses the mounts [`Self::number`] read for the same object.
    pub(super) fn inode_number(&self, device: u64, inode: u64) -> u64 {
        if inode == FAT_ROOT_INODE || !self.mounted.made_up_inodes.contains(&device) {
            return inode;
        }
        let digest = Sha256::new()
            .chain_update(self.system_start.as_bytes())
            .chain_update(inode.to_be_bytes())
            .finalize();
        leading_number(&digest) & !STAND_IN_MASK | STAND_IN_MARK
    }

    fn refresh(&mut self) {
        match self.mounts.changed() {
            Ok(None) => {}
            Ok(Some(mounted)) => {
                self.mounts_unreadable = false;
                self.adopt(mounted);
            }
            Err(error) => {
                if !std::mem::replace(&mut self.mounts_unreadable, true) {
                    log::error!("mounted volumes cannot be read, stored folders on a renumbered disk are refused: {error}");
                }
                self.mounted = Mounted::default();
            }
        }
    }

    /// A by-uuid link names one device per UUID. When a cloned disk is plugged in, the link can
    /// move to it. The disk that carried the identity first keeps it while its mountinfo row is
    /// unchanged. A device number alone does not show that it is still the same disk.
    fn adopt(&mut self, mut mounted: Mounted) {
        let still_mounted: HashSet<u64> = self
            .mounted
            .block_mounts
            .intersection(&mounted.block_mounts)
            .map(|(device, _)| *device)
            .collect();
        for (device, identity) in std::mem::take(&mut self.mounted.identities) {
            if !still_mounted.contains(&device) || mounted.identities.contains_key(&device) {
                continue;
            }
            mounted.identities.retain(|_, other| *other != identity);
            mounted.identities.insert(device, identity);
        }
        self.unstored
            .retain(|unstored| mounted.identities.values().any(|live| live == unstored));
        self.mounted = mounted;
    }

    fn volume_number(&mut self, identity: String, device: u64) -> Option<u64> {
        if let Some(number) = self.assigned.get(&identity) {
            return Some(*number);
        }
        if self.unstored.contains(&identity) {
            return None;
        }
        if self.assigned.len() >= MAX_VOLUMES {
            log::error!(
                "volume {identity} gets no number, {MAX_VOLUMES} volumes are already known"
            );
            self.unstored.insert(identity);
            return None;
        }
        let number = if self.is_assigned(device) {
            self.free_number(&identity)
        } else {
            device
        };
        self.assigned.insert(identity.clone(), number);
        if let Err(error) = write_numbers(&self.path, &self.assigned) {
            log::error!(
                "number {number} of volume {identity} could not be stored in {}: {error}",
                self.path.display()
            );
            self.assigned.remove(&identity);
            self.unstored.insert(identity);
            return None;
        }
        Some(number)
    }

    fn is_assigned(&self, number: u64) -> bool {
        self.assigned.values().any(|assigned| *assigned == number)
    }

    /// Derived from the identity, so a lost file cannot hand the number to another volume.
    fn free_number(&self, identity: &str) -> u64 {
        let mut digest = Sha256::digest(identity.as_bytes());
        loop {
            let number = leading_number(&digest) | ASSIGNED_MARK;
            if !self.is_assigned(number) {
                return number;
            }
            digest = Sha256::digest(digest);
        }
    }

    /// The device number itself, moved out of the way when it is some volume's number. Two
    /// devices must never share a number.
    fn number_without_identity(&self, device: u64) -> u64 {
        if self.is_assigned(device) {
            device | DISPLACED_MARK
        } else {
            device
        }
    }
}

fn leading_number(digest: &[u8]) -> u64 {
    let mut head = [0_u8; 8];
    head.copy_from_slice(&digest[..8]);
    u64::from_be_bytes(head)
}

fn read_numbers(path: &Path) -> Result<BTreeMap<String, u64>, Error> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(BTreeMap::new()),
        Err(error) => return Err(error.into()),
    };
    let mut bytes = Vec::new();
    file.take(MAX_FILE_BYTES + 1).read_to_end(&mut bytes)?;
    match decode_numbers(&bytes) {
        Ok(numbers) => Ok(numbers),
        Err(reason) => {
            let mut aside = path.as_os_str().to_os_string();
            aside.push(format!("{SET_ASIDE_INFIX}{}", uuid::Uuid::new_v4()));
            fs::rename(path, &aside)?;
            log::error!(
                "{} was set aside as {aside:?}, stored folders on a renumbered disk have to be chosen again: {reason}",
                path.display()
            );
            Ok(BTreeMap::new())
        }
    }
}

fn decode_numbers(bytes: &[u8]) -> Result<BTreeMap<String, u64>, String> {
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return Err("the file is too large".into());
    }
    let stored: StoredNumbers = serde_json::from_slice(bytes).map_err(|error| error.to_string())?;
    if stored.schema_version != SCHEMA_VERSION {
        return Err(format!("unsupported schema {}", stored.schema_version));
    }
    let distinct: HashSet<_> = stored.numbers.values().collect();
    if distinct.len() != stored.numbers.len() {
        return Err("two volumes share a number".into());
    }
    Ok(stored.numbers)
}

fn write_numbers(path: &Path, numbers: &BTreeMap<String, u64>) -> io::Result<()> {
    let bytes = serde_json::to_vec(&StoredNumbers {
        schema_version: SCHEMA_VERSION,
        numbers: numbers.clone(),
    })?;
    let mut temporary = path.as_os_str().to_os_string();
    temporary.push(".tmp");
    let mut file = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(&temporary)?;
    file.write_all(&bytes)?;
    file.sync_all()?;
    fs::rename(&temporary, path)?;
    // The file explains the number now, so a folder that does not sync does not take it back.
    let folder = path.parent().unwrap_or(Path::new("/"));
    if let Err(error) = File::open(folder).and_then(|folder| folder.sync_all()) {
        log::warn!("{} could not be synced: {error}", folder.display());
    }
    Ok(())
}

/// Where the running system describes its volumes.
#[derive(Clone)]
pub(super) struct SystemPaths {
    pub(super) mountinfo: PathBuf,
    pub(super) by_uuid: PathBuf,
    pub(super) btrfs: PathBuf,
}

impl Default for SystemPaths {
    fn default() -> Self {
        Self {
            mountinfo: "/proc/self/mountinfo".into(),
            by_uuid: "/dev/disk/by-uuid".into(),
            btrfs: "/sys/fs/btrfs".into(),
        }
    }
}

pub(super) struct SystemMounts {
    paths: SystemPaths,
    /// The kernel reports a mount change to `poll` as an error condition, once per open file. It
    /// is therefore opened before the rows are read.
    watched: Option<File>,
}

impl SystemMounts {
    pub(super) fn new() -> Self {
        Self {
            paths: SystemPaths::default(),
            watched: None,
        }
    }

    fn unchanged(&self) -> io::Result<bool> {
        let Some(file) = &self.watched else {
            return Ok(false);
        };
        let mut poll = libc::pollfd {
            fd: file.as_raw_fd(),
            events: libc::POLLPRI,
            revents: 0,
        };
        loop {
            // SAFETY: `poll` points at one initialised entry for the duration of the call.
            match unsafe { libc::poll(&mut poll, 1, 0) } {
                0 => return Ok(true),
                ready if ready > 0 => return Ok(false),
                _ => {
                    let error = io::Error::last_os_error();
                    if error.kind() != io::ErrorKind::Interrupted {
                        return Err(error);
                    }
                }
            }
        }
    }
}

impl Mounts for SystemMounts {
    fn changed(&mut self) -> io::Result<Option<Mounted>> {
        match self.unchanged() {
            Ok(true) => return Ok(None),
            Ok(false) => self.watched = None,
            Err(error) => {
                // The next call reads the mounts anew instead of polling this file again.
                self.watched = None;
                return Err(error);
            }
        }
        let mut file = File::open(&self.paths.mountinfo)?;
        let mut rows = Vec::new();
        file.read_to_end(&mut rows)?;
        self.watched = Some(file);
        Ok(Some(read_mounted(&rows, &self.paths)))
    }
}

struct MountRow<'a> {
    mount_id: u64,
    device: u64,
    mount_point: PathBuf,
    filesystem: &'a [u8],
    source: PathBuf,
    options: &'a [u8],
}

/// One line of `/proc/<pid>/mountinfo`, see proc_pid_mountinfo(5).
fn parse_row(line: &[u8]) -> Option<MountRow<'_>> {
    let mut fields = line.split(|byte| *byte == b' ');
    let mount_id = parse_number(fields.next()?)?;
    let device = parse_device(fields.nth(1)?)?;
    let mount_point = unescape(fields.nth(1)?);
    fields.find(|field| *field == b"-")?;
    Some(MountRow {
        mount_id,
        device,
        mount_point,
        filesystem: fields.next()?,
        source: unescape(fields.next()?),
        options: fields.next().unwrap_or_default(),
    })
}

fn parse_number(digits: &[u8]) -> Option<u64> {
    std::str::from_utf8(digits).ok()?.trim_end().parse().ok()
}

fn parse_device(field: &[u8]) -> Option<u64> {
    let colon = field.iter().position(|byte| *byte == b':')?;
    let major = u32::try_from(parse_number(&field[..colon])?).ok()?;
    let minor = u32::try_from(parse_number(&field[colon + 1..])?).ok()?;
    Some(libc::makedev(major, minor))
}

/// The kernel writes space, tab, newline and backslash as a backslash and three octal digits.
fn unescape(field: &[u8]) -> PathBuf {
    let mut bytes = Vec::with_capacity(field.len());
    let mut rest = field;
    while let Some((&byte, tail)) = rest.split_first() {
        let escaped = (byte == b'\\')
            .then(|| tail.get(..3))
            .flatten()
            .and_then(|digits| std::str::from_utf8(digits).ok())
            .and_then(|digits| u8::from_str_radix(digits, 8).ok());
        match escaped {
            Some(decoded) => {
                bytes.push(decoded);
                rest = &tail[3..];
            }
            None => {
                bytes.push(byte);
                rest = tail;
            }
        }
    }
    PathBuf::from(OsString::from_vec(bytes))
}

/// A volume that cannot be identified is left out. Only btrfs mount points are opened, so a
/// network mount that stopped answering is never touched.
fn read_mounted(rows: &[u8], paths: &SystemPaths) -> Mounted {
    let uuids = by_uuid_links(&paths.by_uuid);
    let btrfs = btrfs_devices(&paths.btrfs);
    let mut mounted = Mounted::default();
    for line in rows.split(|byte| *byte == b'\n') {
        let Some(row) = parse_row(line) else {
            continue;
        };
        if row.filesystem == b"btrfs" {
            match btrfs_volume(&row, &btrfs) {
                Ok((device, identity)) => {
                    mounted.identities.insert(device, identity);
                }
                Err(reason) => log::warn!(
                    "the btrfs volume at {} could not be identified: {reason}",
                    row.mount_point.display()
                ),
            }
        } else if libc::major(row.device) != 0 {
            mounted.block_mounts.insert((row.device, line.to_vec()));
            if matches!(row.filesystem, b"vfat" | b"msdos" | b"exfat") {
                mounted.made_up_inodes.insert(row.device);
            }
            if let Some(uuid) = uuids.get(&row.device) {
                mounted
                    .identities
                    .insert(row.device, format!("uuid:{uuid}"));
            }
        }
    }
    mounted
}

fn names_in(directory: &Path) -> Vec<(String, PathBuf)> {
    let entries = match fs::read_dir(directory) {
        Ok(entries) => entries,
        // No udev, or no btrfs in this kernel.
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Vec::new(),
        Err(error) => {
            log::warn!("{} could not be listed: {error}", directory.display());
            return Vec::new();
        }
    };
    entries
        .filter_map(Result::ok)
        .filter_map(|entry| Some((entry.file_name().into_string().ok()?, entry.path())))
        .collect()
}

/// Block device number to filesystem UUID (a serial for FAT, exFAT and NTFS).
fn by_uuid_links(directory: &Path) -> HashMap<u64, String> {
    names_in(directory)
        .into_iter()
        .filter_map(|(uuid, link)| Some((block_device(&link)?, uuid)))
        .collect()
}

fn block_device(path: &Path) -> Option<u64> {
    #[cfg(any(test, feature = "test-support"))]
    if let Some(device) = test_support::fake_block_device(path) {
        return Some(device);
    }
    use std::os::unix::fs::FileTypeExt;
    let metadata = fs::metadata(path).ok()?;
    metadata
        .file_type()
        .is_block_device()
        .then(|| metadata.rdev())
}

/// Member device number to btrfs filesystem UUID. A clone of a mounted filesystem is mounted
/// under a UUID made up for that mount, which identifies nothing later.
fn btrfs_devices(directory: &Path) -> HashMap<u64, String> {
    let mut devices = HashMap::new();
    for (uuid, filesystem) in names_in(directory) {
        if uuid::Uuid::parse_str(&uuid).is_err()
            || fs::read(filesystem.join("temp_fsid"))
                .is_ok_and(|flag| parse_number(&flag) != Some(0))
        {
            continue;
        }
        for (_, member) in names_in(&filesystem.join("devices")) {
            if let Some(device) = fs::read(member.join("dev"))
                .ok()
                .and_then(|number| parse_device(&number))
            {
                devices.insert(device, uuid.clone());
            }
        }
    }
    devices
}

/// Files on btrfs carry a device number of their subvolume that no table lists, so it is read
/// from the mount point. The mount id proves that nothing else is mounted over it.
fn btrfs_volume(
    row: &MountRow<'_>,
    devices: &HashMap<u64, String>,
) -> Result<(u64, String), String> {
    let uuid = block_device(&row.source)
        .and_then(|source| devices.get(&source))
        .ok_or_else(|| format!("{} has no lasting UUID", row.source.display()))?;
    let subvolume = row
        .options
        .split(|byte| *byte == b',')
        .find_map(|option| option.strip_prefix(b"subvolid="))
        .and_then(parse_number)
        .ok_or("its subvolume is not named")?;
    let mount_point = File::from(
        rfs::open(
            &row.mount_point,
            OFlags::PATH | OFlags::NOFOLLOW | OFlags::CLOEXEC,
            Mode::empty(),
        )
        .map_err(|error| error.to_string())?,
    );
    let opened =
        crate::infra::fs::read_fdinfo_mount_id(&mount_point).map_err(|error| error.to_string())?;
    if opened != row.mount_id {
        return Err("something else is mounted over it".into());
    }
    let device = mount_point
        .metadata()
        .map_err(|error| error.to_string())?
        .dev();
    Ok((device, format!("btrfs:{uuid}:{subvolume}")))
}

#[cfg(any(test, feature = "test-support"))]
// The application's tests use only part of it.
#[cfg_attr(not(test), allow(dead_code, unused_imports))]
pub mod test_support {
    use super::*;
    use std::cell::RefCell;

    std::thread_local! {
        static NUMBERS: RefCell<Option<VolumeNumbers>> = const { RefCell::new(None) };
        static BLOCK_DEVICES: RefCell<HashMap<PathBuf, u64>> = RefCell::new(HashMap::new());
    }

    pub(super) fn with_numbers<T>(read: impl FnOnce(&mut VolumeNumbers) -> T) -> Option<T> {
        // Some tests identify files while their thread already exits.
        NUMBERS
            .try_with(|slot| slot.borrow_mut().as_mut().map(read))
            .ok()
            .flatten()
    }

    pub(super) fn fake_block_device(path: &Path) -> Option<u64> {
        BLOCK_DEVICES.with_borrow(|devices| devices.get(path).copied())
    }

    pub(super) fn set_block_devices(devices: impl IntoIterator<Item = (PathBuf, u64)>) {
        BLOCK_DEVICES.with_borrow_mut(|slot| *slot = devices.into_iter().collect());
    }

    struct OneMount(Option<Mounted>);

    impl Mounts for OneMount {
        fn changed(&mut self) -> io::Result<Option<Mounted>> {
            Ok(self.0.take())
        }
    }

    /// Numbers used by this thread until it is dropped.
    pub struct ScopedNumbers;

    impl Drop for ScopedNumbers {
        fn drop(&mut self) {
            NUMBERS.with_borrow_mut(|slot| *slot = None);
        }
    }

    /// Gives this thread the numbers stored in `app_data`, as a new run would load them, with
    /// `device` mounted as the volume `identity`.
    pub fn start_with_volume(app_data: &Path, device: u64, identity: &str) -> ScopedNumbers {
        start_with(app_data, one_mount(device, identity), "")
    }

    /// Like [`start_with_volume`], with a FAT filesystem on `device` and a named system start.
    pub(crate) fn start_on_fat(
        app_data: &Path,
        device: u64,
        identity: &str,
        system_start: &str,
    ) -> ScopedNumbers {
        let mounted = Mounted {
            made_up_inodes: HashSet::from([device]),
            ..one_mount(device, identity)
        };
        start_with(app_data, mounted, system_start)
    }

    /// Gives every file on the FAT drive another inode, as unplugging it does.
    pub(crate) fn replug(mount: &str) {
        with_numbers(|numbers| numbers.system_start = mount.to_owned()).expect("a started run");
    }

    fn one_mount(device: u64, identity: &str) -> Mounted {
        Mounted {
            identities: HashMap::from([(device, identity.to_owned())]),
            block_mounts: HashSet::from([(device, Vec::new())]),
            made_up_inodes: HashSet::new(),
        }
    }

    fn start_with(app_data: &Path, mounted: Mounted, system_start: &str) -> ScopedNumbers {
        let numbers = VolumeNumbers::load(
            app_data.join(FILE_NAME),
            Box::new(OneMount(Some(mounted))),
            system_start.to_owned(),
        )
        .expect("volume numbers");
        NUMBERS.with_borrow_mut(|slot| *slot = Some(numbers));
        ScopedNumbers
    }

    /// Stores `number` as the one given to the volume `identity` in an earlier run.
    pub fn store_number(app_data: &Path, identity: &str, number: u64) {
        write_numbers(
            &app_data.join(FILE_NAME),
            &BTreeMap::from([(identity.to_owned(), number)]),
        )
        .expect("store volume number");
    }
}

#[cfg(test)]
mod tests;
