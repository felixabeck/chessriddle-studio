//! Native sync of Studio PGN files and game databases with the private ChessRiddle Library:
//! uploads, newer website versions from the user's other devices, files got onto this device,
//! and the user's answer when a file changed on two devices.

pub(crate) mod commands;
pub(crate) mod planner;
pub(crate) mod rejected_game;
pub(crate) mod scan;
pub(crate) mod state;
pub(crate) mod transfer;
pub(crate) mod wire;
pub(crate) mod worker;

use crate::infra::path_authority::{DatabaseHandle, FileWorkspaceHandle};
use serde::{Deserialize, Serialize};
use specta::Type;

pub(crate) use worker::{initialize, shutdown, LibrarySyncOwner};

/// Opaque handle for one item in the Library sync list: either a workspace PGN file or a
/// standalone game database. Serialises untagged as the underlying capability handle object.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(untagged)]
pub(crate) enum LibrarySyncHandle {
    File(FileWorkspaceHandle),
    Database(DatabaseHandle),
}

/// Number of consecutive complete scans (at least one scan interval apart) that must miss a file
/// before it is deleted from the website Library (S-4, D5).
pub(crate) const ABSENCE_DELETE_THRESHOLD: u32 = 2;

/// Closed command error vocabulary for Library sync IPC commands.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum LibrarySyncError {
    Unavailable,
    Busy,
    LocalStorage,
    InvalidWorkspace,
    NotActive,
}

/// How turning Library sync off treats files already synced to the website.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum LibrarySyncTurnOffMode {
    Keep,
    Remove,
}

/// Closed per-file sync status vocabulary exposed to the renderer.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum LibrarySyncFileStatus {
    Synced,
    Pending,
    Uploading,
    NotSelected,
    TooLarge,
    TooManyMoves,
    TooManyGames,
    #[serde(rename_all = "camelCase")]
    InvalidPgn {
        game_number: Option<u32>,
        problem: Option<LibrarySyncGameProblem>,
        header: Option<LibrarySyncGameHeader>,
    },
    UnsupportedVariant,
    TooComplex,
    CommentTooLong,
    Empty,
    LibraryFull,
    StorageFull,
    Unreadable,
    Rejected,
    /// The file changed here and on another device since they last agreed, or a website file of
    /// the same name has other content; the user chooses.
    #[serde(rename_all = "camelCase")]
    Conflict {
        /// The website version the conflict is about; passed back with the user's choice.
        server_version: u32,
        /// This device's content the conflict is about; passed back with the user's choice.
        local_sha: String,
        /// Why the user's last choice for this conflict did not work, if it did not.
        last_attempt: Option<LibrarySyncAttemptFailure>,
        /// The two were never synced with each other: they only have the same name.
        same_name: bool,
    },
    /// Another device removed the website copy. The item stays here and is not uploaded again
    /// until the user says so.
    RemovedElsewhere,
    /// A new PGN file without any game: it is uploaded once it has one.
    NoGamesYet,
    /// The newer website version is being downloaded into this file.
    Downloading,
    /// The newer website version could not be downloaded or is not usable.
    #[serde(rename_all = "camelCase")]
    DownloadFailed {
        problem: LibrarySyncTransferProblem,
    },
    /// The newer website version could not be written into this file.
    #[serde(rename_all = "camelCase")]
    UpdateFailed {
        problem: LibrarySyncTransferProblem,
    },
}

/// Why getting a website version onto this device did not work.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum LibrarySyncTransferProblem {
    /// The website no longer has the file.
    Gone,
    TooLarge,
    /// The downloaded content was incomplete or did not match what the website announced.
    Corrupt,
    /// The website version has no games, too many games, or a game Studio cannot read.
    Invalid,
    /// The ChessRiddle website does not offer downloads yet.
    NeedsNewerWebsite,
    /// The current content could not be saved as a version before replacing it.
    SafetyVersion,
    /// The file or database could not be written.
    LocalWrite,
}

/// Why the user's last choice for a conflict did not work.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum LibrarySyncAttemptFailure {
    /// "Keep mine": the website refused this device's version; `status` says why.
    #[serde(rename_all = "camelCase")]
    WebsiteRefused { status: LibrarySyncRefusal },
    /// "Use the website version" or "Keep both": the website version could not be used.
    #[serde(rename_all = "camelCase")]
    Transfer { problem: LibrarySyncTransferProblem },
}

/// The website's reason for refusing an upload, as far as the conflict dialog names it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum LibrarySyncRefusal {
    TooLarge,
    TooManyGames,
    TooManyMoves,
    InvalidPgn,
    LibraryFull,
    StorageFull,
    Other,
}

/// The user's choice for a conflict.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum LibrarySyncResolution {
    UseWebsite,
    KeepMine,
    KeepBoth,
}

/// What becomes of the website copies of databases that are not in the new Databases folder.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum LibrarySyncDatabaseFolderAnswer {
    Keep,
    Remove,
}

/// What a synced website file is in Studio, as far as the website knows.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum LibrarySyncRemoteSource {
    File,
    Database,
}

/// Progress of getting one website file onto this device.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum LibrarySyncRemoteStatus {
    Available,
    Downloading,
    #[serde(rename_all = "camelCase")]
    Failed {
        problem: LibrarySyncTransferProblem,
    },
}

/// A synced website file this device does not have.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LibrarySyncRemoteFile {
    pub id: String,
    pub name: String,
    pub source: LibrarySyncRemoteSource,
    pub status: LibrarySyncRemoteStatus,
}

/// Why the website could not read a game, when the cause is one the user can act on.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum LibrarySyncGameProblem {
    IllegalMove,
    InvalidPosition,
    EmptyGame,
}

/// Header of the game the website rejected, read from the uploaded bytes so the user can find
/// the game; a field is absent when the PGN leaves it empty or as a placeholder made only of
/// `?`, `.` and `-` (`?`, `????.??.??`, Round `-`).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LibrarySyncGameHeader {
    pub white: Option<String>,
    pub black: Option<String>,
    pub event: Option<String>,
    pub date: Option<String>,
    pub round: Option<String>,
}

impl LibrarySyncFileStatus {
    /// Studio itself could not read the bytes as PGN, so no website game is named.
    pub(crate) fn local_invalid_pgn() -> Self {
        Self::InvalidPgn {
            game_number: None,
            problem: None,
            header: None,
        }
    }

    pub(crate) fn is_attention(&self) -> bool {
        matches!(
            self,
            Self::TooLarge
                | Self::TooManyMoves
                | Self::TooManyGames
                | Self::InvalidPgn { .. }
                | Self::UnsupportedVariant
                | Self::TooComplex
                | Self::CommentTooLong
                | Self::Empty
                | Self::LibraryFull
                | Self::StorageFull
                | Self::Unreadable
                | Self::Rejected
                | Self::Conflict { .. }
                | Self::RemovedElsewhere
                | Self::DownloadFailed { .. }
                | Self::UpdateFailed { .. }
        )
    }
}

/// One candidate PGN file or game database in the Library sync snapshot.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LibrarySyncFile {
    pub handle: LibrarySyncHandle,
    pub name: String,
    pub folder_label: String,
    pub selected: bool,
    pub status: LibrarySyncFileStatus,
}

/// Closed overall Library sync state vocabulary exposed to the renderer.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "status", rename_all = "camelCase")]
pub(crate) enum LibrarySyncState {
    Off,
    OtherFolder,
    Syncing {
        done: u32,
        total: u32,
    },
    Synced,
    Attention {
        count: u32,
    },
    Removing {
        done: u32,
        total: u32,
    },
    Offline,
    ServerBusy,
    ServerError,
    SignInNeeded,
    Unavailable,
    FolderUnavailable,
    /// The Databases folder cannot be read now: PGN files sync, databases wait untouched.
    DatabaseFolderUnavailable,
    /// Another Databases folder was chosen and `count` synced databases are not in it. PGN files
    /// sync, databases wait until the user answers.
    DatabaseFolderChanged {
        count: u32,
    },
    /// The sync state could not be saved on this device.
    LocalError,
    /// The keyring did not give or store the account's sign-in.
    KeyringError,
}

/// Full Library sync snapshot for one workspace.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LibrarySyncSnapshot {
    pub workspace: FileWorkspaceHandle,
    pub revision: u32,
    pub available: bool,
    pub active: bool,
    pub state: LibrarySyncState,
    pub files: Vec<LibrarySyncFile>,
    /// Synced website files this device does not have yet (empty unless sync is on here).
    pub remote_files: Vec<LibrarySyncRemoteFile>,
}

/// Monotonic change signal emitted to the renderer (at most 4 Hz); the renderer refetches the
/// snapshot for its active workspace.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LibrarySyncChanged {
    pub revision: u32,
    /// Databases sync wrote since the previous event, so open views reload them.
    pub written_databases: Vec<DatabaseHandle>,
    /// The folder whose files sync wrote since the previous event, if any.
    pub written_workspace: Option<FileWorkspaceHandle>,
    /// PGN files sync wrote since the previous event, so their open views read them again.
    /// `written_workspace` is set whenever this is not empty.
    pub written_files: Vec<FileWorkspaceHandle>,
}
