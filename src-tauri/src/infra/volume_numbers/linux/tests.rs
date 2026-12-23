use super::*;
use std::{
    os::unix::fs::PermissionsExt,
    sync::{Arc, Mutex as StdMutex},
};

const DISK: &str = "uuid:4551aca9-50ff-4493-a439-e7826a5ca60a";
const STICK: &str = "uuid:A258-B308";
const SYSTEM_START: &str = "9f3b8c1e";

type Next = Arc<StdMutex<Option<io::Result<Mounted>>>>;

struct FakeMounts(Next);

impl Mounts for FakeMounts {
    fn changed(&mut self) -> io::Result<Option<Mounted>> {
        self.0.lock().unwrap().take().transpose()
    }
}

struct Run {
    numbers: VolumeNumbers,
    next: Next,
    /// What the mountinfo rows say beside the device.
    row: Vec<u8>,
}

impl Run {
    /// A run of the application that finds `volumes` mounted, each as a block device.
    fn start(app_data: &Path, volumes: &[(u64, Option<&str>)]) -> Self {
        let next = Next::default();
        let numbers = VolumeNumbers::load(
            app_data.join(FILE_NAME),
            Box::new(FakeMounts(next.clone())),
            SYSTEM_START.into(),
        )
        .unwrap();
        let run = Self {
            numbers,
            next,
            row: b"first".to_vec(),
        };
        run.mount(volumes);
        run
    }

    fn mount(&self, volumes: &[(u64, Option<&str>)]) {
        *self.next.lock().unwrap() = Some(Ok(Mounted {
            identities: volumes
                .iter()
                .filter_map(|(device, identity)| Some((*device, (*identity)?.to_owned())))
                .collect(),
            block_mounts: volumes
                .iter()
                .map(|(device, _)| (*device, self.row.clone()))
                .collect(),
            made_up_inodes: HashSet::new(),
        }));
    }

    fn number(&mut self, device: u64) -> u64 {
        self.numbers.number(device)
    }
}

fn app_data() -> tempfile::TempDir {
    tempfile::tempdir().unwrap()
}

#[test]
fn a_volume_starts_with_its_device_number_and_keeps_it_when_renumbered() {
    let dir = app_data();
    assert_eq!(Run::start(dir.path(), &[(10, Some(DISK))]).number(10), 10);
    assert_eq!(Run::start(dir.path(), &[(20, Some(DISK))]).number(20), 10);
}

#[test]
fn swapped_disks_keep_their_own_numbers() {
    let dir = app_data();
    let mut run = Run::start(dir.path(), &[(10, Some(DISK)), (20, Some(STICK))]);
    assert_eq!((run.number(10), run.number(20)), (10, 20));
    let mut run = Run::start(dir.path(), &[(20, Some(DISK)), (10, Some(STICK))]);
    assert_eq!((run.number(20), run.number(10)), (10, 20));
}

#[test]
fn a_new_volume_never_takes_the_number_of_another() {
    let dir = app_data();
    Run::start(dir.path(), &[(10, Some(DISK))]).number(10);
    let mut run = Run::start(dir.path(), &[(10, Some(STICK)), (20, Some(DISK))]);
    let stick = run.number(10);
    assert_ne!(stick, 10);
    assert_eq!(stick & ASSIGNED_MARK, ASSIGNED_MARK);
    assert_eq!(run.number(20), 10);
    // The stick's own number is as lasting as the disk's.
    assert_eq!(
        Run::start(dir.path(), &[(30, Some(STICK))]).number(30),
        stick
    );
}

#[test]
fn made_up_inodes_get_a_number_that_names_the_system_start() {
    let dir = app_data();
    let numbers = |system_start: &str| {
        let mut numbers = VolumeNumbers::load(
            dir.path().join(FILE_NAME),
            Box::new(FakeMounts(Arc::new(StdMutex::new(Some(Ok(Mounted {
                made_up_inodes: HashSet::from([10]),
                ..Mounted::default()
            })))))),
            system_start.into(),
        )
        .unwrap();
        numbers.refresh();
        numbers
    };
    let first = numbers(SYSTEM_START);
    let number = first.inode_number(10, 262);
    assert!(is_stand_in(number));
    assert!(i64::try_from(number).is_ok());
    assert_ne!(first.inode_number(10, 263), number);
    assert_eq!(numbers(SYSTEM_START).inode_number(10, 262), number);
    assert_ne!(numbers("another start").inode_number(10, 262), number);
    // The root folder and every other filesystem keep theirs.
    assert_eq!(first.inode_number(10, FAT_ROOT_INODE), FAT_ROOT_INODE);
    assert_eq!(first.inode_number(11, 262), 262);
}

#[test]
fn every_filesystem_without_stored_inodes_is_known() {
    let machine = Machine::new();
    let mounted = machine.mounted(
        "31 29 8:1 / /a rw - vfat /dev/sda1 rw\n\
         32 29 8:2 / /b rw - exfat /dev/sda2 rw\n\
         33 29 8:3 / /c rw - msdos /dev/sda3 rw\n\
         34 29 8:4 / /d rw - ntfs3 /dev/sda4 rw\n",
    );
    assert_eq!(
        mounted.made_up_inodes,
        HashSet::from([1, 2, 3].map(|minor| libc::makedev(8, minor)))
    );
}

#[test]
fn a_derived_number_already_in_use_is_derived_again() {
    let dir = app_data();
    let mut run = Run::start(dir.path(), &[]);
    let first = run.numbers.free_number(STICK);
    run.numbers.assigned.insert(DISK.into(), first);
    let second = run.numbers.free_number(STICK);
    assert_ne!(second, first);
    assert_eq!(second & ASSIGNED_MARK, ASSIGNED_MARK);
}

#[test]
fn a_device_without_identity_keeps_its_number_unless_a_volume_owns_it() {
    let dir = app_data();
    let mut run = Run::start(dir.path(), &[(10, Some(DISK)), (11, None)]);
    assert_eq!((run.number(10), run.number(11)), (10, 11));
    let mut run = Run::start(dir.path(), &[(20, Some(DISK)), (10, None)]);
    assert_eq!(run.number(10), 10 | DISPLACED_MARK);
    assert_eq!(run.number(20), 10);
}

#[test]
fn a_device_number_reused_during_a_run_is_not_taken_for_the_old_volume() {
    let dir = app_data();
    let mut run = Run::start(dir.path(), &[(10, Some(DISK))]);
    assert_eq!(run.number(10), 10);
    run.mount(&[]);
    assert_ne!(run.number(10), 10);
    run.mount(&[(10, Some(STICK))]);
    assert_ne!(run.number(10), 10);
    run.mount(&[(20, Some(DISK)), (10, Some(STICK))]);
    assert_eq!(run.number(20), 10);
}

#[test]
fn a_disk_mounted_after_the_start_is_recognised() {
    let dir = app_data();
    Run::start(dir.path(), &[(10, Some(DISK))]).number(10);
    let mut run = Run::start(dir.path(), &[]);
    assert_eq!(run.number(5), 5);
    run.mount(&[(20, Some(DISK))]);
    assert_eq!(run.number(20), 10);
}

#[test]
fn a_clone_that_takes_over_the_link_does_not_take_the_number() {
    let dir = app_data();
    let mut run = Run::start(dir.path(), &[(10, Some(DISK))]);
    assert_eq!(run.number(10), 10);
    run.mount(&[(10, None), (20, Some(DISK))]);
    assert_eq!((run.number(10), run.number(20)), (10, 20));
    // The link names another filesystem on the first device: it was exchanged.
    run.mount(&[(10, Some(STICK)), (20, Some(DISK))]);
    assert_eq!(run.number(20), 10);
    assert_ne!(run.number(10), 10);
}

/// Both changes can fall between two calls, so only the row tells the second disk from the first.
#[test]
fn a_disk_swapped_in_unseen_does_not_inherit_the_identity() {
    let dir = app_data();
    let mut run = Run::start(dir.path(), &[(10, Some(DISK))]);
    assert_eq!(run.number(10), 10);
    run.row = b"second".to_vec();
    run.mount(&[(10, None)]);
    assert_eq!(run.number(10), 10 | DISPLACED_MARK);
}

#[test]
fn unreadable_mounts_leave_no_volume_recognised_until_they_can_be_read() {
    let dir = app_data();
    Run::start(dir.path(), &[(10, Some(DISK))]).number(10);
    let mut run = Run::start(dir.path(), &[(20, Some(DISK))]);
    assert_eq!(run.number(20), 10);
    *run.next.lock().unwrap() = Some(Err(io::Error::other("no /proc")));
    assert_eq!(run.number(20), 20);
    run.mount(&[(20, Some(DISK))]);
    assert_eq!(run.number(20), 10);
}

#[test]
fn volumes_beyond_the_limit_have_no_identity() {
    let dir = app_data();
    let mut run = Run::start(dir.path(), &[(10, Some(DISK)), (20, Some(STICK))]);
    run.numbers.assigned = (0..MAX_VOLUMES as u64 - 1)
        .map(|index| (format!("uuid:{index}"), 1000 + index))
        .collect();
    assert_eq!(run.number(10), 10);
    assert_eq!(run.numbers.assigned.len(), MAX_VOLUMES);
    assert_eq!(run.number(20), 20);
    assert!(!run.numbers.assigned.contains_key(STICK));
}

#[test]
fn a_number_that_cannot_be_stored_is_not_given_out() {
    let dir = app_data();
    Run::start(dir.path(), &[(10, Some(DISK))]).number(10);
    // The stick needs a derived number. A folder in the way of the temporary file refuses it.
    let blocked = dir.path().join(format!("{FILE_NAME}.tmp"));
    fs::create_dir(&blocked).unwrap();
    let mut run = Run::start(dir.path(), &[(10, Some(STICK)), (20, Some(DISK))]);
    assert_eq!(run.number(10), 10 | DISPLACED_MARK);
    fs::remove_dir(&blocked).unwrap();
    // Constant while mounted, so nothing changes its identity in the middle of a run.
    assert_eq!(run.number(10), 10 | DISPLACED_MARK);
    assert_eq!(run.number(20), 10);
    run.mount(&[(20, Some(DISK))]);
    run.number(20);
    run.mount(&[(10, Some(STICK)), (20, Some(DISK))]);
    assert_eq!(run.number(10) & ASSIGNED_MARK, ASSIGNED_MARK);
}

/// The folder can be written and entered but not opened, so only the sync after the rename fails.
#[test]
fn a_folder_that_cannot_be_synced_does_not_take_a_stored_number_back() {
    // SAFETY: `geteuid` has no preconditions. Folder permissions do not bind root.
    if unsafe { libc::geteuid() } == 0 {
        return;
    }
    let dir = app_data();
    Run::start(dir.path(), &[(10, Some(DISK))]).number(10);
    fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o300)).unwrap();
    let mut run = Run::start(dir.path(), &[(10, Some(STICK))]);
    let stick = run.number(10);
    fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(stick & ASSIGNED_MARK, ASSIGNED_MARK);
    assert_eq!(
        Run::start(dir.path(), &[(30, Some(STICK))]).number(30),
        stick
    );
}

#[test]
fn a_file_that_does_not_decode_is_set_aside() {
    for content in [
        "{".to_owned(),
        r#"{"schemaVersion":2,"numbers":{}}"#.to_owned(),
        format!(r#"{{"schemaVersion":1,"numbers":{{"{DISK}":7,"{STICK}":7}}}}"#),
        " ".repeat(MAX_FILE_BYTES as usize + 1),
    ] {
        let dir = app_data();
        fs::write(dir.path().join(FILE_NAME), &content).unwrap();
        assert_eq!(Run::start(dir.path(), &[(10, Some(DISK))]).number(10), 10);
        let aside: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .filter(|path| path.to_string_lossy().contains(SET_ASIDE_INFIX))
            .collect();
        assert_eq!(aside.len(), 1);
        assert_eq!(fs::read_to_string(&aside[0]).unwrap(), content);
    }
}

#[test]
fn a_file_that_cannot_be_set_aside_ends_the_start_and_stays() {
    // SAFETY: `geteuid` has no preconditions. Folder permissions do not bind root.
    if unsafe { libc::geteuid() } == 0 {
        return;
    }
    let dir = app_data();
    let path = dir.path().join(FILE_NAME);
    fs::write(&path, "{").unwrap();
    fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o500)).unwrap();
    let loaded = VolumeNumbers::load(
        path.clone(),
        Box::new(FakeMounts(Next::default())),
        SYSTEM_START.into(),
    );
    fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o700)).unwrap();
    assert!(matches!(loaded, Err(Error::Io(_))));
    assert_eq!(fs::read(&path).unwrap(), b"{");
}

#[test]
fn a_file_that_cannot_be_read_ends_the_start_and_stays() {
    let dir = app_data();
    // Reading a folder fails for every user, also for root.
    let path = dir.path().join(FILE_NAME);
    fs::create_dir(&path).unwrap();
    let loaded = VolumeNumbers::load(
        path.clone(),
        Box::new(FakeMounts(Next::default())),
        SYSTEM_START.into(),
    );
    assert!(matches!(loaded, Err(Error::Io(_))));
    assert!(path.is_dir());
}

#[test]
fn the_stored_file_is_private_and_leaves_no_temporary_file() {
    let dir = app_data();
    Run::start(dir.path(), &[(10, Some(DISK))]).number(10);
    let names: Vec<_> = fs::read_dir(dir.path())
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .collect();
    assert_eq!(names, [FILE_NAME]);
    let mode = fs::metadata(dir.path().join(FILE_NAME)).unwrap().mode();
    assert_eq!(mode & 0o777, fs::Permissions::from_mode(0o600).mode());
}

/// The system files of a machine, below a temporary folder.
struct Machine {
    dir: tempfile::TempDir,
    paths: SystemPaths,
}

impl Machine {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let paths = SystemPaths {
            mountinfo: dir.path().join("mountinfo"),
            by_uuid: dir.path().join("by-uuid"),
            btrfs: dir.path().join("btrfs"),
        };
        fs::create_dir(&paths.by_uuid).unwrap();
        Self { dir, paths }
    }

    fn btrfs(&self, uuid: &str, device: &str, temporary: &str) {
        let member = self.paths.btrfs.join(uuid).join("devices/member");
        fs::create_dir_all(&member).unwrap();
        fs::write(member.join("dev"), format!("{device}\n")).unwrap();
        fs::write(
            self.paths.btrfs.join(uuid).join("temp_fsid"),
            format!("{temporary}\n"),
        )
        .unwrap();
    }

    fn mounted(&self, rows: &str) -> Mounted {
        read_mounted(rows.as_bytes(), &self.paths)
    }
}

const BTRFS_UUID: &str = "360a34b6-15c7-4927-a00a-87e3b8e1d6b5";

fn mount_id(path: &Path) -> u64 {
    crate::infra::fs::read_fdinfo_mount_id(&File::open(path).unwrap()).unwrap()
}

#[test]
fn a_block_device_is_identified_by_its_uuid_link() {
    let machine = Machine::new();
    let link = machine.paths.by_uuid.join("A258-B308");
    fs::write(&link, "").unwrap();
    test_support::set_block_devices([(link, libc::makedev(259, 2))]);
    let mounted = machine.mounted(
        "29 1 252:1 / / rw,relatime shared:1 - ext4 /dev/mapper/root rw\n\
         31 29 259:2 / /boot/efi rw - vfat /dev/nvme0n1p2 rw,fmask=0077\n\
         32 29 0:40 / /tmp rw shared:2 master:1 - tmpfs tmpfs rw\n\
         33 29 0:50 / /net rw - nfs4 server:/export rw\n\
         malformed\n",
    );
    test_support::set_block_devices([]);
    assert_eq!(
        mounted.identities,
        HashMap::from([(libc::makedev(259, 2), STICK.to_owned())])
    );
    assert_eq!(
        mounted
            .block_mounts
            .iter()
            .map(|(device, _)| *device)
            .collect::<HashSet<_>>(),
        HashSet::from([libc::makedev(252, 1), libc::makedev(259, 2)])
    );
    assert_eq!(
        mounted.made_up_inodes,
        HashSet::from([libc::makedev(259, 2)])
    );
}

/// Rows of two subvolumes of one btrfs filesystem, mounted at the temporary folder itself.
#[test]
fn a_btrfs_subvolume_is_identified_by_filesystem_and_subvolume_under_its_own_number() {
    let machine = Machine::new();
    machine.btrfs(BTRFS_UUID, "7:0", "0");
    test_support::set_block_devices([(PathBuf::from("/dev/loop0"), libc::makedev(7, 0))]);
    let folder = machine.dir.path().join("with space");
    fs::create_dir(&folder).unwrap();
    let escaped = folder.to_str().unwrap().replace(' ', "\\040");
    let id = mount_id(&folder);
    // The number of the files there, not the 0:55 of the row.
    let device = fs::metadata(&folder).unwrap().dev();
    let row = |id: u64, subvolume: &str| {
        format!(
            "{id} 1 0:55 /home {escaped} rw - btrfs /dev/loop0 rw,ssd{subvolume},subvol=/home\n"
        )
    };
    let identity = |rows: &str| machine.mounted(rows).identities;

    assert_eq!(
        identity(&row(id, ",subvolid=256")),
        HashMap::from([(device, format!("btrfs:{BTRFS_UUID}:256"))])
    );
    assert_eq!(
        identity(&row(id, ",subvolid=257")),
        HashMap::from([(device, format!("btrfs:{BTRFS_UUID}:257"))])
    );
    // Something else is mounted over it.
    assert_eq!(
        identity(&row(id + 1_000_000, ",subvolid=256")),
        HashMap::new()
    );
    assert_eq!(identity(&row(id, "")), HashMap::new());
    // A clone beside its original: the kernel made its UUID up for this mount, so it has none here.
    machine.btrfs(BTRFS_UUID, "7:0", "1");
    assert_eq!(identity(&row(id, ",subvolid=256")), HashMap::new());
    test_support::set_block_devices([]);
}

#[test]
fn an_evidence_folder_that_cannot_be_listed_costs_only_its_own_volumes() {
    let machine = Machine::new();
    // A file where the kernel's btrfs folder should be.
    fs::write(&machine.paths.btrfs, "").unwrap();
    let link = machine.paths.by_uuid.join("A258-B308");
    fs::write(&link, "").unwrap();
    test_support::set_block_devices([
        (link, libc::makedev(259, 2)),
        (PathBuf::from("/dev/loop0"), libc::makedev(7, 0)),
    ]);
    let mounted = machine.mounted(
        "31 29 259:2 / /boot/efi rw - vfat /dev/nvme0n1p2 rw\n\
         32 29 0:55 / / rw - btrfs /dev/loop0 rw,subvolid=5,subvol=/\n",
    );
    test_support::set_block_devices([]);
    assert_eq!(
        mounted.identities,
        HashMap::from([(libc::makedev(259, 2), STICK.to_owned())])
    );
}

/// The kernel reports a mount change as `POLLERR`, which is no failure here.
#[test]
fn an_error_condition_on_the_watched_file_is_a_change() {
    let (reader, writer) = io::pipe().unwrap();
    let mut mounts = SystemMounts::new();
    mounts.watched = Some(File::from(std::os::fd::OwnedFd::from(writer)));
    assert!(mounts.unchanged().unwrap());
    drop(reader);
    assert!(!mounts.unchanged().unwrap());
}

#[test]
fn mounts_are_read_again_after_a_failure() {
    let machine = Machine::new();
    let mut mounts = SystemMounts {
        paths: machine.paths.clone(),
        watched: None,
    };
    assert!(mounts.changed().is_err());
    fs::write(&machine.paths.mountinfo, "").unwrap();
    assert_eq!(mounts.changed().unwrap(), Some(Mounted::default()));
}

#[test]
fn the_running_system_names_a_mounted_disk() {
    let mut mounts = SystemMounts::new();
    let mounted = mounts.changed().unwrap().expect("first read");
    let links = by_uuid_links(&SystemPaths::default().by_uuid);
    for (device, _) in &mounted.block_mounts {
        assert_eq!(
            mounted.identities.get(device),
            links
                .get(device)
                .map(|uuid| format!("uuid:{uuid}"))
                .as_ref()
        );
    }
}
