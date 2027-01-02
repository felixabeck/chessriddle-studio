//! Tells whether the computer has restarted since an earlier moment. No process survives that.
//!
//! Calendar times are not used: a clock correction moves them and would invent a restart.
use serde::{Deserialize, Serialize};

/// One moment of one system start, comparable with a later one.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum SystemStart {
    /// The id Linux gives each start.
    BootId(String),
    /// Milliseconds since the system started, from a clock that never goes back. Windows counts on
    /// through a shutdown with fast startup, which therefore does not count as a restart.
    Uptime(u64),
}

impl SystemStart {
    /// `None` when the system does not tell. That is no evidence of a restart.
    pub(crate) fn now() -> Option<Self> {
        let now = Self::read();
        if now.is_none() {
            log::warn!("the system does not tell when it started");
        }
        now
    }

    fn read() -> Option<Self> {
        #[cfg(target_os = "linux")]
        {
            let id = boot_id()
                .inspect_err(|error| log::warn!("{BOOT_ID} cannot be read: {error}"))
                .ok()?;
            Self::from_boot_id(&id)
        }
        #[cfg(target_os = "macos")]
        {
            let mut time = std::mem::MaybeUninit::<libc::timespec>::uninit();
            // SAFETY: the call gets a valid pointer and fills the value when it returns 0.
            let time = unsafe {
                if libc::clock_gettime(libc::CLOCK_MONOTONIC_RAW, time.as_mut_ptr()) != 0 {
                    return None;
                }
                time.assume_init()
            };
            let seconds = u64::try_from(time.tv_sec).ok()?;
            let nanoseconds = u64::try_from(time.tv_nsec).ok()?;
            Some(Self::Uptime(seconds * 1000 + nanoseconds / 1_000_000))
        }
        #[cfg(windows)]
        {
            // SAFETY: the call has no preconditions.
            Some(Self::Uptime(unsafe {
                windows_sys::Win32::System::SystemInformation::GetTickCount64()
            }))
        }
    }

    #[cfg(target_os = "linux")]
    fn from_boot_id(text: &str) -> Option<Self> {
        let id = uuid::Uuid::parse_str(text.trim()).ok()?;
        (!id.is_nil()).then(|| Self::BootId(id.to_string()))
    }

    /// Whether the computer restarted between `self` and the later moment `now`. An uptime can miss
    /// a restart but never invents one.
    pub(crate) fn ended_before(&self, now: &Self) -> bool {
        match (self, now) {
            (Self::BootId(then), Self::BootId(now)) => then != now,
            (Self::Uptime(then), Self::Uptime(now)) => now < then,
            _ => false,
        }
    }
}

#[cfg(target_os = "linux")]
pub(crate) const BOOT_ID: &str = "/proc/sys/kernel/random/boot_id";

/// The text of [`BOOT_ID`] as the kernel writes it.
#[cfg(target_os = "linux")]
pub(crate) fn boot_id() -> std::io::Result<String> {
    std::fs::read_to_string(BOOT_ID)
}

#[cfg(test)]
mod tests {
    use super::SystemStart::{self, BootId, Uptime};

    #[test]
    fn only_another_boot_id_or_a_smaller_uptime_proves_a_restart() {
        assert!(BootId("a".into()).ended_before(&BootId("b".into())));
        assert!(!BootId("a".into()).ended_before(&BootId("a".into())));
        assert!(Uptime(5).ended_before(&Uptime(4)));
        assert!(!Uptime(5).ended_before(&Uptime(5)));
        assert!(!Uptime(5).ended_before(&Uptime(6)));
        assert!(!Uptime(5).ended_before(&BootId("a".into())));
        assert!(!BootId("a".into()).ended_before(&Uptime(4)));
    }

    #[test]
    fn this_system_names_its_start() {
        let earlier = SystemStart::now().expect("a readable system start");
        let later = SystemStart::now().expect("a readable system start");
        assert!(!earlier.ended_before(&later));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn an_unusable_boot_id_is_no_start() {
        for text in ["", "\n", "unknown", "00000000-0000-0000-0000-000000000000"] {
            assert_eq!(SystemStart::from_boot_id(text), None);
        }
    }
}
