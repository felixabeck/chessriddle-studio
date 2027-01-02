// infra/ is the sanctioned owner of pathname filesystem reaches (f-20260912-03).
#![allow(clippy::disallowed_methods)]

pub mod appimage_handler;
pub mod archive_staging_sweep;
pub mod blocking;
pub mod cancellable_lock;
pub mod capped_grants;
pub mod clipboard;
pub mod external_url;
pub mod fs;
pub mod game_link;
pub mod game_link_handoff;
pub mod inode_ownership;
pub mod keyed_locks;
pub mod net;
pub mod operations;
pub mod path_authority;
pub(crate) mod platform_support;
#[cfg(test)]
mod reload_completion_tests;
pub mod runtime;
pub mod sign_in_attempts;
pub mod sign_in_link;
pub mod staging_folders;
pub mod system_open;
pub(crate) mod system_start;
#[cfg(all(any(test, feature = "test-support"), unix))]
// The application's tests use only part of it.
#[cfg_attr(not(test), allow(dead_code, unused_imports))]
pub mod test_executable;
#[cfg(test)]
pub(crate) mod test_hooks;
#[cfg(any(test, feature = "test-support"))]
pub mod test_server;
pub mod token_session;
pub mod validation;
pub mod volume_numbers;
