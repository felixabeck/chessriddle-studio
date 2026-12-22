//! Gives every volume one number that outlives a restart.
//!
//! Studio identifies a stored folder or file by device number and inode. Linux hands out device
//! numbers while the system runs, so the same disk can carry another one after a restart. Every
//! identity therefore takes its device half from [`stable_device`], which stands for the volume
//! itself: comparisons stay equality of two pairs, and no store has to know about it.
//!
//! What counts as the same volume is a security decision (`d-20261222-17`): the filesystem's own
//! UUID, for btrfs together with the subvolume. A volume without one keeps its raw number, and a
//! changed raw number is refused.
//!
//! [`stable_device`] runs while the inode ownership registry is locked. This module therefore
//! takes no lock but its own, and writes its file without `infra::fs`, whose writer needs that
//! registry.

#[cfg(target_os = "linux")]
pub(crate) use linux::{initialize, stable_device};

#[cfg(all(test, target_os = "linux"))]
pub(crate) use linux::test_support;

/// Only Linux renumbers devices in a way Studio can recognise.
#[cfg(all(unix, not(target_os = "linux")))]
pub(crate) fn stable_device(device: u64) -> u64 {
    device
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn initialize(_: &std::path::Path) -> Result<(), crate::error::Error> {
    Ok(())
}

#[cfg(target_os = "linux")]
mod linux;
