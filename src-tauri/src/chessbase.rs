//! ChessBase databases and archives: recognising them in pickers and drops, granting them for an
//! import, and opening them as PGN for the import pipeline.
//!
//! An import never hands a user path to the reader: [`staging`] copies the picked database (or
//! unpacks the picked archive) into a private folder in the database root, and [`reader`] reads
//! only that copy.

use std::path::{Path, PathBuf};

use tauri::Manager;
use tauri_specta::Event;

use crate::error::Error;
use crate::infra::capped_grants::saturating_u32;
use crate::infra::path_authority::{
    FileWorkspaceDescriptor, FileWorkspaceHandle, PathAvailability, PathClass, PathOperation,
    SharedPathAuthority,
};

mod reader;
mod staging;

#[cfg(test)]
mod fixture;
#[cfg(test)]
mod import_tests;

pub(crate) use reader::{ChessBasePgnReader, FailureSlot};
pub(crate) use staging::{sweep_leftovers, Generation, StagingRoot};

/// Every ChessBase file extension. The PGN pickers list them so a ChessBase file is recognised
/// rather than hidden; only [`import_kind`]'s subset can be imported.
const EXTENSIONS: [&str; 6] = ["cbh", "2cbh", "cbone", "cbv", "cbz", "cbf"];

/// How long a picked or dropped ChessBase file stays granted for its import.
const IMPORT_GRANT_TTL: std::time::Duration = std::time::Duration::from_secs(30 * 60);
/// Resolutions one grant allows: the import resolves it once; the rest cover a retry.
const IMPORT_GRANT_USES: u32 = 4;

/// What an importable ChessBase file is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ImportKind {
    /// A database: its headers file.
    Database(Generation),
    /// A `.cbv` archive, or a password-protected `.cbz` archive.
    Archive { protected: bool },
}

/// Any ChessBase database or archive, importable or not.
pub(crate) fn is_chessbase_file(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| {
            EXTENSIONS
                .iter()
                .any(|known| extension.eq_ignore_ascii_case(known))
        })
}

/// The ChessBase files an import can read; `None` for everything else, `.cbone` and `.cbf`
/// included.
pub(crate) fn import_kind(path: &Path) -> Option<ImportKind> {
    let extension = path.extension()?.to_str()?;
    if let Some(generation) = Generation::of_extension(extension) {
        return Some(ImportKind::Database(generation));
    }
    if extension.eq_ignore_ascii_case("cbv") {
        Some(ImportKind::Archive { protected: false })
    } else if extension.eq_ignore_ascii_case("cbz") {
        Some(ImportKind::Archive { protected: true })
    } else {
        None
    }
}

pub(crate) fn picker_extensions() -> Vec<String> {
    std::iter::once("pgn".to_owned())
        .chain(
            EXTENSIONS
                .iter()
                .flat_map(|extension| [extension.to_string(), extension.to_ascii_uppercase()]),
        )
        .collect()
}

/// Grants one ChessBase database or archive the user picked or dropped for an import: a bounded
/// dialog grant for `ReadChessBase` only, never persisted. A format Studio cannot read is refused
/// with `Error::ChessBaseDatabase`, before any file access.
pub(crate) fn grant_import_source(
    authority: &SharedPathAuthority,
    path: PathBuf,
) -> Result<FileWorkspaceDescriptor, Error> {
    if import_kind(&path).is_none() {
        return Err(Error::ChessBaseDatabase);
    }
    let display_name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "ChessBase".into());
    authority.with_mut(|authority| {
        let grant = authority.grant_dialog(
            &path,
            display_name.clone(),
            PathClass::BoundedDialogGrant,
            PathOperation::ReadChessBase,
            IMPORT_GRANT_TTL,
            IMPORT_GRANT_USES,
        )?;
        Ok(FileWorkspaceDescriptor {
            handle: FileWorkspaceHandle::new(grant),
            display_name,
            availability: PathAvailability::Available,
        })
    })?
}

/// Sent to the main window when ChessBase files are dropped on it.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, specta::Type, Event)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum ChessBaseSelected {
    /// The first importable file of the drop, granted for an import; `skipped` counts the
    /// drop's other importable ChessBase files, which are not granted.
    Import {
        file: FileWorkspaceDescriptor,
        skipped: u32,
    },
    /// The drop holds only ChessBase formats Studio cannot read (`.cbone`, `.cbf`).
    Unsupported,
    /// The importable file could not be granted (it vanished, it is a folder, the app is closing).
    Failed,
}

/// Handles native window `DragDrop` events next to `pgn_drop::handle_drop`. Returns at once: the
/// grant runs off the event loop as an accepted operation, and its task always ends by emitting
/// `Import` or `Failed`.
pub(crate) fn handle_drop<R: tauri::Runtime>(
    window: &tauri::Window<R>,
    event: &tauri::DragDropEvent,
) -> tauri::Result<()> {
    if window.label() != "main" {
        return Ok(());
    }
    let tauri::DragDropEvent::Drop { paths, .. } = event else {
        return Ok(());
    };
    if !paths.iter().any(|path| is_chessbase_file(path)) {
        return Ok(());
    }
    let mut importable = paths
        .iter()
        .filter(|path| import_kind(path).is_some())
        .cloned();
    let Some(first) = importable.next() else {
        return ChessBaseSelected::Unsupported.emit_to(window, window.label());
    };
    let skipped = saturating_u32(importable.count());
    let grant_state = window
        .app_handle()
        .try_state::<crate::AppState>()
        .map(|state| (state.operations.clone(), state.pgn_path_authority.clone()));
    let window = window.clone();
    tauri::async_runtime::spawn(async move {
        let granted = match grant_state {
            Some((operations, authority)) => {
                crate::infra::operations::run_accepted_blocking(
                    &operations,
                    "grant_dropped_chessbase_file",
                    move || grant_import_source(&authority, first),
                )
                .await
            }
            None => Err(Error::Conflict("application state is unavailable".into())),
        };
        let event = match granted {
            Ok(file) => ChessBaseSelected::Import { file, skipped },
            Err(error) => {
                log::warn!(
                    "could not grant a dropped ChessBase file: {}",
                    error.diagnostic()
                );
                ChessBaseSelected::Failed
            }
        };
        if let Err(error) = event.emit_to(&window, window.label()) {
            log::warn!("could not emit ChessBase selection: {error}");
        }
    });
    Ok(())
}

/// A ChessBase source opened for the import pipeline.
pub(crate) struct OpenedImport {
    /// The picked file's name, for progress and diagnostics.
    pub(crate) name: String,
    pub(crate) reader: ChessBasePgnReader,
}

/// Opens the ChessBase source behind `handle` for an import: copies or unpacks it into a private
/// staging folder in the database root and opens that copy as PGN. `Ok(None)` when `handle` is not
/// a ChessBase grant (a PGN file). `preparing` is called once the source is known to be ChessBase,
/// before the copy starts. A `.cbz` needs `password`; it is used for this archive only and never
/// logged.
pub(crate) fn open_import(
    authority: &SharedPathAuthority,
    handle: &FileWorkspaceHandle,
    password: Option<&str>,
    failure: FailureSlot,
    preparing: impl FnOnce(&str),
    cancellation: &tokio_util::sync::CancellationToken,
) -> Result<Option<OpenedImport>, Error> {
    let Some(name) =
        authority.with_mut(|authority| authority.chessbase_grant_name(handle.path_ref()))?
    else {
        return Ok(None);
    };
    let kind = import_kind(Path::new(&name)).ok_or(Error::ChessBaseDatabase)?;
    let (source, root) = authority.with_mut(|authority| -> Result<_, Error> {
        let source = authority
            .resolve(handle.path_ref(), PathOperation::ReadChessBase, &[])?
            .into_chessbase_source()?;
        let (directory, path) = authority.database_root_for_staging()?.ok_or_else(|| {
            Error::InvalidInput("no database folder is set for the import".into())
        })?;
        Ok((source, StagingRoot { directory, path }))
    })??;
    preparing(&name);
    let staged = match kind {
        ImportKind::Database(generation) => {
            staging::stage_database(source, generation, &root, cancellation)?
        }
        ImportKind::Archive { protected } => {
            staging::stage_archive(source, protected, password, &root, cancellation)?
        }
    };
    let reader = ChessBasePgnReader::open(staged, failure)?;
    Ok(Some(OpenedImport { name, reader }))
}

/// The typed failure a reader left behind, if any, in place of the generic I/O error the import
/// loop reported for it.
pub(crate) fn take_failure(slot: &FailureSlot) -> Option<Error> {
    slot.lock().ok().and_then(|mut slot| slot.take())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::Error;
    use crate::workspace_commands::issue_pgn_workspace_blocking;

    #[test]
    fn chessbase_classifier_and_filter_list() {
        let filters = picker_extensions();
        assert_eq!(filters.len(), 13);
        assert_eq!(filters[0], "pgn");
        for extension in EXTENSIONS {
            for case in [
                extension.to_owned(),
                extension.to_ascii_uppercase(),
                extension
                    .chars()
                    .enumerate()
                    .map(|(index, value)| {
                        if index % 2 == 0 {
                            value.to_ascii_uppercase()
                        } else {
                            value
                        }
                    })
                    .collect(),
            ] {
                assert!(is_chessbase_file(Path::new(&format!("games.{case}"))));
            }
            assert!(filters.contains(&extension.to_owned()));
            assert!(filters.contains(&extension.to_ascii_uppercase()));
        }
        for file in ["games.pgn", "games", "games.cbh.pgn"] {
            assert!(!is_chessbase_file(Path::new(file)));
        }
    }

    #[test]
    fn importable_formats() {
        for (name, kind) in [
            ("games.cbh", Some(ImportKind::Database(Generation::Classic))),
            ("games.CBH", Some(ImportKind::Database(Generation::Classic))),
            ("games.2CbH", Some(ImportKind::Database(Generation::TwoCbh))),
            ("games.cbv", Some(ImportKind::Archive { protected: false })),
            ("games.CBZ", Some(ImportKind::Archive { protected: true })),
            ("games.cbone", None),
            ("games.cbf", None),
            ("games.pgn", None),
            ("games", None),
        ] {
            assert_eq!(import_kind(Path::new(name)), kind, "{name}");
        }
    }

    struct DropHarness {
        _directory: tempfile::TempDir,
        _app: tauri::App<tauri::test::MockRuntime>,
        window: tauri::Window<tauri::test::MockRuntime>,
        events: std::sync::mpsc::Receiver<ChessBaseSelected>,
        path: PathBuf,
    }

    fn drop_harness(with_state: bool) -> Result<DropHarness, Box<dyn std::error::Error>> {
        use crate::infra::path_authority::PathAuthority;
        let directory = tempfile::tempdir()?;
        let app = tauri::test::mock_app();
        tauri_specta::Builder::<tauri::test::MockRuntime>::new()
            .events(tauri_specta::collect_events!(ChessBaseSelected))
            .mount_events(&app);
        if with_state {
            let authority = SharedPathAuthority::installed(PathAuthority::open(
                directory.path().join("registry.json"),
                vec![],
            )?);
            app.manage(crate::AppState {
                pgn_path_authority: authority,
                ..Default::default()
            });
        }
        let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default()).build()?;
        let window = webview.as_ref().window();
        let (sender, events) = std::sync::mpsc::channel();
        ChessBaseSelected::listen_any(&app, move |event| {
            let _ = sender.send(event.payload);
        });
        let path = directory.path().join("Repertoire.cbh");
        std::fs::write(&path, b"headers")?;
        Ok(DropHarness {
            _directory: directory,
            _app: app,
            window,
            events,
            path,
        })
    }

    fn dropped(paths: Vec<PathBuf>) -> tauri::DragDropEvent {
        tauri::DragDropEvent::Drop {
            paths,
            position: tauri::PhysicalPosition::new(0.0, 0.0),
        }
    }

    const EVENT_WAIT: std::time::Duration = std::time::Duration::from_secs(10);

    #[test]
    fn a_dropped_database_is_granted_for_an_import() -> Result<(), Box<dyn std::error::Error>> {
        let harness = drop_harness(true)?;
        let other = harness.path.with_file_name("Other.cbv");
        handle_drop(
            &harness.window,
            &dropped(vec![
                "games.pgn".into(),
                harness.path.clone(),
                other,
                "old.cbone".into(),
            ]),
        )?;
        match harness.events.recv_timeout(EVENT_WAIT)? {
            ChessBaseSelected::Import { file, skipped } => {
                assert_eq!(file.display_name, "Repertoire.cbh");
                assert_eq!(skipped, 1);
            }
            other => panic!("expected Import, got {other:?}"),
        }
        Ok(())
    }

    #[test]
    fn only_unreadable_formats_open_the_guide() -> Result<(), Box<dyn std::error::Error>> {
        let harness = drop_harness(true)?;
        handle_drop(
            &harness.window,
            &dropped(vec!["old.cbone".into(), "older.CBF".into()]),
        )?;
        assert!(matches!(
            harness.events.recv_timeout(EVENT_WAIT)?,
            ChessBaseSelected::Unsupported
        ));
        Ok(())
    }

    #[test]
    fn a_drop_that_cannot_be_granted_reports_failure() -> Result<(), Box<dyn std::error::Error>> {
        let without_state = drop_harness(false)?;
        handle_drop(
            &without_state.window,
            &dropped(vec![without_state.path.clone()]),
        )?;
        assert!(matches!(
            without_state.events.recv_timeout(EVENT_WAIT)?,
            ChessBaseSelected::Failed
        ));
        let missing = drop_harness(true)?;
        handle_drop(
            &missing.window,
            &dropped(vec![missing.path.with_file_name("Gone.cbh")]),
        )?;
        assert!(matches!(
            missing.events.recv_timeout(EVENT_WAIT)?,
            ChessBaseSelected::Failed
        ));
        Ok(())
    }

    #[test]
    fn drops_without_chessbase_files_and_other_events_are_ignored(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let harness = drop_harness(true)?;
        handle_drop(&harness.window, &dropped(vec!["games.pgn".into()]))?;
        handle_drop(&harness.window, &tauri::DragDropEvent::Leave)?;
        handle_drop(
            &harness.window,
            &tauri::DragDropEvent::Enter {
                paths: vec![harness.path.clone()],
                position: tauri::PhysicalPosition::new(0.0, 0.0),
            },
        )?;
        assert!(harness
            .events
            .recv_timeout(std::time::Duration::from_millis(300))
            .is_err());
        Ok(())
    }

    #[test]
    fn chessbase_selection_refuses_before_authority_and_pgn_still_succeeds(
    ) -> Result<(), Box<dyn std::error::Error>> {
        use crate::infra::path_authority::{PathAuthority, SharedPathAuthority};
        let directory = tempfile::tempdir()?;
        let registry = directory.path().join("registry.json");
        let authority =
            SharedPathAuthority::installed(PathAuthority::open(registry.clone(), vec![])?);
        let before = authority
            .with_mut(|authority| serde_json::to_value(authority.descriptors()))
            .map_err(Error::from)??;
        for name in [
            "games.cbh",
            "games.2CbH",
            "games.CBONE",
            "games.cbv",
            "games.cbz",
            "games.cbf",
        ] {
            // The path need not exist: refusal must precede all file access and authority changes.
            let result = issue_pgn_workspace_blocking(&authority, directory.path().join(name));
            assert!(matches!(result, Err(Error::ChessBaseDatabase)));
            let after = authority
                .with_mut(|authority| serde_json::to_value(authority.descriptors()))
                .map_err(Error::from)??;
            assert_eq!(before, after);
            assert!(!registry.exists());
        }
        let pgn = directory.path().join("games.pgn");
        std::fs::write(&pgn, "*")?;
        let descriptor = issue_pgn_workspace_blocking(&authority, pgn)?;
        assert_eq!(descriptor.display_name, "games.pgn");
        assert!(registry.exists());
        let persisted = PathAuthority::open(registry, vec![])?.descriptors();
        assert_eq!(persisted.len(), 1);
        Ok(())
    }
}
