//! Gives every volume one number that outlives a restart, and every file on FAT and exFAT a number
//! that no other file gets later.
//!
//! Studio identifies a stored folder or file by device number and inode. Linux hands out device
//! numbers while the system runs, so the same disk can carry another one after a restart. Every
//! identity is therefore built by [`stable_identity`], whose device half stands for the volume
//! itself: comparisons stay equality of two pairs, and no store has to know about it.
//!
//! What counts as the same volume is a security decision (`d-20261222-17`): the filesystem's own
//! UUID, for btrfs together with the subvolume. A volume without one keeps its raw number, and a
//! changed raw number is refused.
//!
//! Linux makes up the inodes of FAT and exFAT while the drive is mounted, and counts from the start
//! again after a restart. There the inode half is a stand-in that also names the system start
//! (`d-20261223-07`). It changes at every mount, and `path_authority::creation` recognises a stored
//! entry behind it.
//!
//! [`stable_identity`] runs while the inode ownership registry is locked. This module therefore
//! takes no lock but its own, and writes its file without `infra::fs`, whose writer needs that
//! registry.

#[cfg(target_os = "linux")]
pub(crate) use linux::{has_made_up_inodes, initialize, is_lasting, is_stand_in, stable_identity};

#[cfg(all(any(test, feature = "test-support"), target_os = "linux"))]
pub use linux::test_support;

/// Only Linux renumbers devices in a way Studio can recognise.
#[cfg(all(unix, not(target_os = "linux")))]
pub(crate) fn stable_identity(device: u64, inode: u64) -> (u64, u64) {
    (device, inode)
}

/// Whether the number recorded for `path` can only ever mean one volume. Windows numbers are volume
/// serials. macOS hands out device numbers anew like Linux, but mounts every other drive below
/// `/Volumes`: elsewhere a path was on the startup disk.
#[cfg(not(target_os = "linux"))]
pub(crate) fn is_lasting(number: u64, path: &std::path::Path) -> bool {
    number != 0 && (cfg!(windows) || cfg!(target_os = "macos") && !path.starts_with("/Volumes"))
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn initialize(_: &std::path::Path) -> Result<(), crate::error::Error> {
    Ok(())
}

#[cfg(target_os = "linux")]
mod linux;

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::is_lasting;
    use std::path::Path;

    #[test]
    fn only_the_startup_disk_has_a_lasting_number() {
        assert!(is_lasting(7, Path::new("/Users/player/Chess")));
        assert!(!is_lasting(7, Path::new("/Volumes/Stick/Chess")));
        assert!(!is_lasting(0, Path::new("/Users/player/Chess")));
    }
}
