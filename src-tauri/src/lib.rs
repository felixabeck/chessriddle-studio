//! The application's core: databases, PGN files, engines, files and the infrastructure under
//! them. `main.rs` builds the desktop application on top, with the Coach and the accounts.
//!
//! The two are separate crates so that one compiler process never holds the whole application
//! (f-20261227-07). Nothing here may name a module of `main.rs`.
#![cfg_attr(test, allow(clippy::disallowed_methods))]

pub mod app_state;
pub mod cancellable_read;
pub mod chess;
pub mod chesscom;
pub mod credentials;
pub mod ctg;
pub mod db;
pub mod endgame;
pub mod engine;
pub mod error;
pub mod file_workspace;
pub mod fs;
pub mod game;
pub mod infra;
pub mod keyed_leaf_store;
pub mod lexer;
pub mod lichess;
pub mod native_databases;
pub mod oauth;
pub mod oauth_pkce;
pub mod opening;
pub mod pgn;
pub mod practice;
pub mod progress;
pub mod puzzle;
pub mod search_cache;
pub mod shutdown;
pub mod sound;
pub mod speech;
pub mod startup_owners;
pub mod version_history;
pub mod workspace_commands;

pub use app_state::{
    native_read_operation, wait_for_read_migration, wait_for_reserved_migration, AppState,
};
pub use search_cache::{PositionStatsKey, SearchCache, SearchIndexIdentity, SearchResultKey};
