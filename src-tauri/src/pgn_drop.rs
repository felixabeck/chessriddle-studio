//! Operating-system drag and drop of PGN files on the main window, and of pictures also on the
//! second one, whose panels belong to the main window's renderer.
//!
//! Paths stay native: a drop grants them off the GUI event loop and sends the renderer only the
//! resulting file workspace descriptors. Database (ChessBase, SCID) and photo files in the same drop
//! belong to `native_databases::handle_drop` and `coach::handle_scoresheet_drop`.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use tauri::Manager;
use tauri_specta::Event;

use crate::coach::scoresheet_photo::is_picture_file_path;
use crate::error::Error;
use crate::infra::capped_grants::{grant_capped, saturating_u32, CappedGrants};
use crate::infra::operations::{run_accepted_blocking, OperationRegistry};
use crate::infra::path_authority::{is_pgn_path, FileWorkspaceDescriptor, SharedPathAuthority};
use crate::second_window::SECOND_WINDOW_LABEL;
use crate::window_cloak::MAIN_WINDOW_LABEL;
use crate::workspace_commands::issue_pgn_workspace_blocking;

/// Most `.pgn` files granted from one drop; the rest are counted as skipped. The renderer's
/// `Library.DragDrop.FilesSkipped` strings state this number.
const MAX_DROPPED_PGN_FILES: usize = 20;
/// Pairs the `Dropping` of a drop with its `Drop`.
static NEXT_DROP_ID: AtomicU64 = AtomicU64::new(1);
/// WebView2 reports physical client pixels. WebKitGTK widget coordinates and Cocoa points are
/// already logical.
const DIVIDE_BY_SCALE_FACTOR: bool = cfg!(windows);

/// The window a drag is over.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum DropWindow {
    Main,
    Second,
}

impl DropWindow {
    /// The window of `label`, if its drops have a receiver.
    pub(crate) fn of(label: &str) -> Option<Self> {
        match label {
            MAIN_WINDOW_LABEL => Some(Self::Main),
            SECOND_WINDOW_LABEL => Some(Self::Second),
            _ => None,
        }
    }
}

/// A drag position in CSS pixels from the top-left corner of `window`'s webview.
#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize, serde::Deserialize, specta::Type)]
pub(crate) struct PgnFileDragPosition {
    pub window: DropWindow,
    pub x: f64,
    pub y: f64,
}

/// Sent to the main window only, whose renderer also owns what the second window shows. A drag over
/// the second window never carries PGN: only its pictures have a receiver there. `Over` and `Leave` are sent for every drag; the receiver
/// ignores them unless the current drag's `Enter` carried the files it takes: PGN, or the pictures
/// a Coach or Assistant chat shows its drop area for. A drop with no `.pgn` path is
/// reported as `Leave`.
/// A drop with `.pgn` paths is reported as `Dropping`, sent at once on release, and later as
/// `Drop`; both carry the same `drop` id, which increases with every such drop of the process.
/// `Dropping` ends the drag, so the receiver takes the drop's target from what it shows then.
/// `Drop` is emitted asynchronously, after the files are granted, so it can arrive after a later
/// drag's `Enter`, and two drops may complete out of order. The receiver must not assume that
/// `Drop` ends the current drag.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, specta::Type, Event)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum PgnFileDrag {
    Enter {
        #[serde(rename = "carriesPgn")]
        carries_pgn: bool,
        #[serde(rename = "carriesPictures")]
        carries_pictures: bool,
        position: PgnFileDragPosition,
    },
    Over {
        position: PgnFileDragPosition,
    },
    Leave,
    Dropping {
        // A JSON number, exact far beyond any count of drops.
        #[specta(type = u32)]
        drop: u64,
        position: PgnFileDragPosition,
    },
    Drop {
        #[specta(type = u32)]
        drop: u64,
        position: PgnFileDragPosition,
        files: Vec<FileWorkspaceDescriptor>,
        skipped: u32,
        failed: u32,
    },
}

/// Converts a native drag position to CSS pixels. A scale factor that errors or is not finite
/// and positive is treated as 1.0, so a drop is never lost to it.
fn css_position(
    window: DropWindow,
    position: tauri::PhysicalPosition<f64>,
    scale_factor: tauri::Result<f64>,
    divide: bool,
) -> PgnFileDragPosition {
    let scale = match scale_factor {
        Ok(scale) if divide && scale.is_finite() && scale > 0.0 => scale,
        _ => 1.0,
    };
    PgnFileDragPosition {
        window,
        x: position.x / scale,
        y: position.y / scale,
    }
}

/// A native drag position in CSS pixels, with the window's scale factor: the one conversion of
/// every drop event the renderer places on its page (PGN files and photos).
pub(crate) fn drag_css_position(
    window: DropWindow,
    position: &tauri::PhysicalPosition<f64>,
    scale_factor: tauri::Result<f64>,
) -> PgnFileDragPosition {
    css_position(window, *position, scale_factor, DIVIDE_BY_SCALE_FACTOR)
}

/// Handles native window `DragDrop` events next to `native_databases::handle_drop`.
pub(crate) fn handle_drop<R: tauri::Runtime>(
    window: &tauri::Window<R>,
    event: &tauri::DragDropEvent,
) -> tauri::Result<()> {
    handle_drop_with(
        window,
        event,
        || window.scale_factor(),
        issue_pgn_workspace_blocking,
    )
}

fn handle_drop_with<R, S, G>(
    window: &tauri::Window<R>,
    event: &tauri::DragDropEvent,
    scale_factor: S,
    grant: G,
) -> tauri::Result<()>
where
    R: tauri::Runtime,
    S: Fn() -> tauri::Result<f64>,
    G: Fn(&SharedPathAuthority, PathBuf) -> Result<FileWorkspaceDescriptor, Error> + Send + 'static,
{
    let Some(over) = DropWindow::of(window.label()) else {
        return Ok(());
    };
    let takes_pgn = over == DropWindow::Main;
    let css =
        |position: &tauri::PhysicalPosition<f64>| drag_css_position(over, position, scale_factor());
    let drag = match event {
        tauri::DragDropEvent::Enter { paths, position } => PgnFileDrag::Enter {
            carries_pgn: takes_pgn && paths.iter().any(|path| is_pgn_path(path)),
            carries_pictures: paths.iter().any(|path| is_picture_file_path(path)),
            position: css(position),
        },
        tauri::DragDropEvent::Over { position } => PgnFileDrag::Over {
            position: css(position),
        },
        tauri::DragDropEvent::Leave => PgnFileDrag::Leave,
        tauri::DragDropEvent::Drop { paths, position } => {
            let pgn_paths: Vec<PathBuf> = paths
                .iter()
                .filter(|path| takes_pgn && is_pgn_path(path))
                .cloned()
                .collect();
            if pgn_paths.is_empty() {
                PgnFileDrag::Leave
            } else {
                let drop = NEXT_DROP_ID.fetch_add(1, Ordering::Relaxed);
                let position = css(position);
                // Sent before the grants, while the window still shows what was dropped on.
                // The files are granted and sent even if this emit fails.
                let dropping_emitted =
                    PgnFileDrag::Dropping { drop, position }.emit_to(window, MAIN_WINDOW_LABEL);
                grant_then_emit(window, drop, position, pgn_paths, grant);
                return dropping_emitted;
            }
        }
        // `DragDropEvent` is non-exhaustive.
        _ => return Ok(()),
    };
    drag.emit_to(window, MAIN_WINDOW_LABEL)
}

/// Returns at once: the GUI event loop must not wait for the grants. The spawned task always ends
/// by emitting `Drop`, and the grants are an accepted operation that shutdown drains.
fn grant_then_emit<R, G>(
    window: &tauri::Window<R>,
    drop: u64,
    position: PgnFileDragPosition,
    paths: Vec<PathBuf>,
    grant: G,
) where
    R: tauri::Runtime,
    G: Fn(&SharedPathAuthority, PathBuf) -> Result<FileWorkspaceDescriptor, Error> + Send + 'static,
{
    let grant_state = window
        .app_handle()
        .try_state::<crate::AppState>()
        .map(|state| (state.operations.clone(), state.pgn_path_authority.clone()));
    let window = window.clone();
    tauri::async_runtime::spawn(async move {
        let CappedGrants {
            granted,
            skipped,
            failed,
        } = grant_dropped_pgn_files(grant_state, paths, grant).await;
        let dropped = PgnFileDrag::Drop {
            drop,
            position,
            files: granted,
            skipped,
            failed,
        };
        if let Err(error) = dropped.emit_to(&window, MAIN_WINDOW_LABEL) {
            log::warn!("could not emit PGN file drop: {error}");
        }
    });
}

async fn grant_dropped_pgn_files<G>(
    grant_state: Option<(OperationRegistry, SharedPathAuthority)>,
    paths: Vec<PathBuf>,
    grant: G,
) -> CappedGrants<FileWorkspaceDescriptor>
where
    G: Fn(&SharedPathAuthority, PathBuf) -> Result<FileWorkspaceDescriptor, Error> + Send + 'static,
{
    let total = paths.len();
    let Some((operations, authority)) = grant_state else {
        log::warn!("could not grant dropped PGN files: application state is unavailable");
        return all_failed(total);
    };
    run_accepted_blocking(&operations, "grant_dropped_pgn_files", move || {
        Ok(grant_dropped_pgn_files_blocking(&authority, paths, grant))
    })
    .await
    .unwrap_or_else(|error| {
        log::warn!("could not grant dropped PGN files: {}", error.diagnostic());
        all_failed(total)
    })
}

/// Nothing could be tried: every path of the drop failed, those over the limit included.
fn all_failed(total: usize) -> CappedGrants<FileWorkspaceDescriptor> {
    CappedGrants {
        granted: Vec::new(),
        skipped: 0,
        failed: saturating_u32(total),
    }
}

fn grant_dropped_pgn_files_blocking<G>(
    authority: &SharedPathAuthority,
    paths: Vec<PathBuf>,
    grant: G,
) -> CappedGrants<FileWorkspaceDescriptor>
where
    G: Fn(&SharedPathAuthority, PathBuf) -> Result<FileWorkspaceDescriptor, Error>,
{
    grant_capped(paths, MAX_DROPPED_PGN_FILES, |path| {
        grant(authority, path).inspect_err(|error| {
            log::warn!("could not grant a dropped PGN file: {}", error.diagnostic());
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::Duration;
    use tauri::test::MockRuntime;

    const EVENT_WAIT: Duration = Duration::from_secs(10);

    struct Harness {
        app: tauri::App<MockRuntime>,
        window: tauri::Window<MockRuntime>,
        events: mpsc::Receiver<PgnFileDrag>,
        directory: tempfile::TempDir,
    }

    impl Harness {
        fn new(label: &str, with_state: bool) -> Result<Self, Box<dyn std::error::Error>> {
            use crate::infra::path_authority::PathAuthority;
            let directory = tempfile::tempdir()?;
            let app = tauri::test::mock_app();
            tauri_specta::Builder::<MockRuntime>::new()
                .events(tauri_specta::collect_events!(
                    PgnFileDrag,
                    crate::native_databases::NativeDatabaseSelected
                ))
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
            let webview =
                tauri::WebviewWindowBuilder::new(&app, label, Default::default()).build()?;
            let window = webview.as_ref().window();
            let (sender, events) = mpsc::channel();
            // Any target: an event emitted to a window other than the dropped-on one is seen too.
            PgnFileDrag::listen_any(&app, move |event| {
                let _ = sender.send(event.payload);
            });
            Ok(Self {
                app,
                window,
                events,
                directory,
            })
        }

        fn pgn(&self, name: &str) -> std::io::Result<PathBuf> {
            let path = self.directory.path().join(name);
            std::fs::write(&path, "[Event \"drop\"]\n\n1. e4 *\n")?;
            Ok(path)
        }

        fn handle(&self, event: tauri::DragDropEvent) -> tauri::Result<()> {
            handle_drop(&self.window, &event)
        }

        fn next(&self) -> Result<PgnFileDrag, mpsc::RecvTimeoutError> {
            self.events.recv_timeout(EVENT_WAIT)
        }

        /// The drop event of a PGN drop, which its `Dropping` has to precede.
        fn next_drop(&self) -> Result<PgnFileDrag, Box<dyn std::error::Error>> {
            let dropping = self.next()?;
            let dropped = self.next()?;
            match (&dropping, &dropped) {
                (
                    PgnFileDrag::Dropping { drop, position },
                    PgnFileDrag::Drop {
                        drop: dropped_id,
                        position: dropped_position,
                        ..
                    },
                ) => assert_eq!((drop, position), (dropped_id, dropped_position)),
                _ => return Err(format!("expected a drop, got {dropping:?}, {dropped:?}").into()),
            }
            Ok(dropped)
        }

        fn assert_no_further_event(&self) {
            assert!(self.events.try_recv().is_err());
        }
    }

    fn drop_of(paths: Vec<PathBuf>) -> tauri::DragDropEvent {
        tauri::DragDropEvent::Drop {
            paths,
            position: tauri::PhysicalPosition::new(30.0, 40.0),
        }
    }

    const POSITION: PgnFileDragPosition = PgnFileDragPosition {
        window: DropWindow::Main,
        x: 30.0,
        y: 40.0,
    };

    fn dropped(
        event: PgnFileDrag,
    ) -> Result<(Vec<FileWorkspaceDescriptor>, u32, u32), Box<dyn std::error::Error>> {
        match event {
            PgnFileDrag::Drop {
                position,
                files,
                skipped,
                failed,
                ..
            } => {
                assert_eq!(position, POSITION);
                Ok((files, skipped, failed))
            }
            other => Err(format!("expected a drop event, got {other:?}").into()),
        }
    }

    fn names(files: &[FileWorkspaceDescriptor]) -> Vec<&str> {
        files
            .iter()
            .map(|file| file.display_name.as_str())
            .collect()
    }

    #[test]
    fn enter_reports_whether_any_path_is_pgn_or_a_picture() -> Result<(), Box<dyn std::error::Error>>
    {
        let harness = Harness::new("main", true)?;
        for (paths, pgn, pictures) in [
            (vec!["page.jpg", "games.PgN"], true, true),
            (vec!["games.pgn"], true, false),
            (
                vec!["page.jpg", "games.pgn.zst", "games.cbh", "pgn"],
                false,
                true,
            ),
            (vec!["games.cbh", "screenshot.PNG"], false, true),
            (vec!["scoresheet.pdf", "png"], false, false),
            (vec![], false, false),
        ] {
            harness.handle(tauri::DragDropEvent::Enter {
                paths: paths.into_iter().map(PathBuf::from).collect(),
                position: tauri::PhysicalPosition::new(30.0, 40.0),
            })?;
            let event = harness.next()?;
            assert!(
                matches!(
                    event,
                    PgnFileDrag::Enter {
                        carries_pgn,
                        carries_pictures,
                        position: POSITION,
                    } if carries_pgn == pgn && carries_pictures == pictures
                ),
                "{event:?}"
            );
        }
        harness.assert_no_further_event();
        Ok(())
    }

    #[test]
    fn over_and_leave_are_forwarded() -> Result<(), Box<dyn std::error::Error>> {
        let harness = Harness::new("main", true)?;
        harness.handle(tauri::DragDropEvent::Over {
            position: tauri::PhysicalPosition::new(30.0, 40.0),
        })?;
        assert!(matches!(
            harness.next()?,
            PgnFileDrag::Over { position: POSITION }
        ));
        harness.handle(tauri::DragDropEvent::Leave)?;
        assert!(matches!(harness.next()?, PgnFileDrag::Leave));
        harness.assert_no_further_event();
        Ok(())
    }

    #[test]
    fn event_serializes_to_the_renderer_contract() -> Result<(), serde_json::Error> {
        assert_eq!(
            serde_json::to_value(PgnFileDrag::Enter {
                carries_pgn: true,
                carries_pictures: false,
                position: POSITION,
            })?,
            serde_json::json!({
                "kind": "enter",
                "carriesPgn": true,
                "carriesPictures": false,
                "position": { "window": "main", "x": 30.0, "y": 40.0 },
            })
        );
        assert_eq!(
            serde_json::to_value(PgnFileDrag::Over { position: POSITION })?,
            serde_json::json!({ "kind": "over", "position": { "window": "main", "x": 30.0, "y": 40.0 } })
        );
        assert_eq!(
            serde_json::to_value(PgnFileDrag::Leave)?,
            serde_json::json!({ "kind": "leave" })
        );
        assert_eq!(
            serde_json::to_value(PgnFileDrag::Dropping {
                drop: 7,
                position: POSITION,
            })?,
            serde_json::json!({
                "kind": "dropping",
                "drop": 7,
                "position": { "window": "main", "x": 30.0, "y": 40.0 },
            })
        );
        assert_eq!(
            serde_json::to_value(PgnFileDrag::Drop {
                drop: 7,
                position: POSITION,
                files: vec![],
                skipped: 1,
                failed: 2,
            })?,
            serde_json::json!({
                "kind": "drop",
                "drop": 7,
                "position": { "window": "main", "x": 30.0, "y": 40.0 },
                "files": [],
                "skipped": 1,
                "failed": 2,
            })
        );
        Ok(())
    }

    #[tokio::test]
    async fn drop_grants_pgn_files_that_the_count_command_core_can_read(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let harness = Harness::new("main", true)?;
        let first = harness.pgn("first.pgn")?;
        let second = harness.pgn("second.PGN")?;
        harness.handle(drop_of(vec![first, second]))?;

        let (files, skipped, failed) = dropped(harness.next_drop()?)?;
        assert_eq!(names(&files), ["first.pgn", "second.PGN"]);
        assert_eq!((skipped, failed), (0, 0));
        let state = harness.app.state::<crate::AppState>();
        for file in &files {
            let resolved = state
                .pgn_path_authority
                .with_mut(|authority| {
                    authority.resolve(
                        file.handle.path_ref(),
                        crate::infra::path_authority::PathOperation::ReadPgn,
                        &[],
                    )
                })
                .map_err(Error::from)??;
            let games = crate::pgn::count_pgn_games_core(
                resolved,
                &tokio_util::sync::CancellationToken::new(),
                &state.pgn_repository,
            )
            .await?;
            assert_eq!(games, 1);
        }
        harness.assert_no_further_event();
        Ok(())
    }

    #[test]
    fn drop_without_pgn_only_leaves() -> Result<(), Box<dyn std::error::Error>> {
        let harness = Harness::new("main", true)?;
        harness.handle(drop_of(vec!["page.jpg".into(), "games.cbh".into()]))?;
        assert!(matches!(harness.next()?, PgnFileDrag::Leave));
        harness.handle(drop_of(vec![]))?;
        assert!(matches!(harness.next()?, PgnFileDrag::Leave));
        harness.assert_no_further_event();
        Ok(())
    }

    #[test]
    fn drop_grants_at_most_twenty_files_and_counts_the_rest_as_skipped(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let harness = Harness::new("main", true)?;
        let paths = (0..23)
            .map(|index| harness.pgn(&format!("game-{index:02}.pgn")))
            .collect::<Result<Vec<_>, _>>()?;
        harness.handle(drop_of(paths))?;

        let (files, skipped, failed) = dropped(harness.next_drop()?)?;
        let expected: Vec<String> = (0..20)
            .map(|index| format!("game-{index:02}.pgn"))
            .collect();
        assert_eq!(names(&files), expected);
        assert_eq!((skipped, failed), (3, 0));
        harness.assert_no_further_event();
        Ok(())
    }

    #[test]
    fn refused_paths_are_counted_as_failed() -> Result<(), Box<dyn std::error::Error>> {
        let harness = Harness::new("main", true)?;
        let missing = harness.directory.path().join("missing.pgn");
        let folder = harness.directory.path().join("x.pgn");
        std::fs::create_dir(&folder)?;
        let valid = harness.pgn("valid.pgn")?;

        harness.handle(drop_of(vec![missing.clone(), folder.clone(), valid]))?;
        let (files, skipped, failed) = dropped(harness.next_drop()?)?;
        assert_eq!(names(&files), ["valid.pgn"]);
        assert_eq!((skipped, failed), (0, 2));

        // A drop whose files are all refused is still reported.
        harness.handle(drop_of(vec![missing, folder]))?;
        let (files, skipped, failed) = dropped(harness.next_drop()?)?;
        assert!(files.is_empty());
        assert_eq!((skipped, failed), (0, 2));
        harness.assert_no_further_event();
        Ok(())
    }

    #[test]
    fn chessbase_files_stay_with_the_chessbase_handler() -> Result<(), Box<dyn std::error::Error>> {
        let harness = Harness::new("main", true)?;
        let (sender, selected) = mpsc::channel();
        crate::native_databases::NativeDatabaseSelected::listen(&harness.window, move |_| {
            let _ = sender.send(());
        });

        let alone = drop_of(vec![harness.directory.path().join("games.CBH")]);
        crate::native_databases::handle_drop(&harness.window, &alone)?;
        harness.handle(alone)?;
        selected.recv_timeout(EVENT_WAIT)?;
        assert!(matches!(harness.next()?, PgnFileDrag::Leave));

        let mixed = drop_of(vec![
            harness.directory.path().join("games.cbh"),
            harness.pgn("games.pgn")?,
        ]);
        crate::native_databases::handle_drop(&harness.window, &mixed)?;
        harness.handle(mixed)?;
        selected.recv_timeout(EVENT_WAIT)?;
        let (files, skipped, failed) = dropped(harness.next_drop()?)?;
        assert_eq!(names(&files), ["games.pgn"]);
        assert_eq!((skipped, failed), (0, 0));
        harness.assert_no_further_event();
        Ok(())
    }

    #[test]
    fn other_windows_emit_nothing_and_grant_nothing() -> Result<(), Box<dyn std::error::Error>> {
        let harness = Harness::new("secondary", true)?;
        let pgn = harness.pgn("games.pgn")?;
        let grant =
            |_: &SharedPathAuthority, _: PathBuf| -> Result<FileWorkspaceDescriptor, Error> {
                panic!("a secondary window must not grant")
            };
        let position = tauri::PhysicalPosition::new(30.0, 40.0);
        for event in [
            tauri::DragDropEvent::Enter {
                paths: vec![pgn.clone()],
                position,
            },
            tauri::DragDropEvent::Over { position },
            tauri::DragDropEvent::Leave,
            drop_of(vec![pgn]),
            drop_of(vec!["page.jpg".into()]),
        ] {
            handle_drop_with(&harness.window, &event, || Ok(1.0), grant)?;
        }
        assert!(harness
            .events
            .recv_timeout(Duration::from_millis(200))
            .is_err());
        assert!(!harness.directory.path().join("registry.json").exists());
        Ok(())
    }

    #[test]
    fn the_second_window_reports_pictures_to_the_main_one_and_never_pgn(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let harness = Harness::new(SECOND_WINDOW_LABEL, true)?;
        let main =
            tauri::WebviewWindowBuilder::new(&harness.app, MAIN_WINDOW_LABEL, Default::default())
                .build()?;
        // Only what is sent to the main window, the one with a renderer.
        let (sender, events) = mpsc::channel();
        PgnFileDrag::listen(&main, move |event| {
            let _ = sender.send(event.payload);
        });
        let next = || events.recv_timeout(EVENT_WAIT);
        let pgn = harness.pgn("games.pgn")?;
        let grant =
            |_: &SharedPathAuthority, _: PathBuf| -> Result<FileWorkspaceDescriptor, Error> {
                panic!("the second window takes no PGN files")
            };
        let position = tauri::PhysicalPosition::new(30.0, 40.0);
        let there = css_position(
            DropWindow::Second,
            position,
            Ok(1.0),
            DIVIDE_BY_SCALE_FACTOR,
        );
        for event in [
            tauri::DragDropEvent::Enter {
                paths: vec![pgn.clone(), "page.jpg".into()],
                position,
            },
            tauri::DragDropEvent::Over { position },
            drop_of(vec![pgn, "page.jpg".into()]),
        ] {
            handle_drop_with(&harness.window, &event, || Ok(1.0), grant)?;
        }
        assert!(matches!(
            next()?,
            PgnFileDrag::Enter { carries_pgn: false, carries_pictures: true, position } if position == there
        ));
        assert!(matches!(next()?, PgnFileDrag::Over { position } if position == there));
        assert!(matches!(next()?, PgnFileDrag::Leave));
        Ok(())
    }

    #[test]
    fn missing_app_state_still_reports_every_path_as_failed(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let harness = Harness::new("main", false)?;
        let paths = (0..22)
            .map(|index| harness.pgn(&format!("game-{index:02}.pgn")))
            .collect::<Result<Vec<_>, _>>()?;
        harness.handle(drop_of(paths))?;

        let (files, skipped, failed) = dropped(harness.next_drop()?)?;
        assert!(files.is_empty());
        assert_eq!((skipped, failed), (0, 22));
        harness.assert_no_further_event();
        Ok(())
    }

    #[test]
    fn refused_operation_still_reports_every_path_as_failed(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let harness = Harness::new("main", true)?;
        let paths = (0..22)
            .map(|index| harness.pgn(&format!("game-{index:02}.pgn")))
            .collect::<Result<Vec<_>, _>>()?;
        harness
            .app
            .state::<crate::AppState>()
            .operations
            .seal_and_request_cancellation()?;
        harness.handle(drop_of(paths))?;

        let (files, skipped, failed) = dropped(harness.next_drop()?)?;
        assert!(files.is_empty());
        assert_eq!((skipped, failed), (0, 22));
        assert!(!harness.directory.path().join("registry.json").exists());
        harness.assert_no_further_event();
        Ok(())
    }

    #[test]
    fn drop_handler_returns_before_any_grant_runs() -> Result<(), Box<dyn std::error::Error>> {
        let harness = Harness::new("main", true)?;
        let (entered_sender, entered) = mpsc::channel();
        let (release, gate) = mpsc::channel::<()>();
        let gate = std::sync::Mutex::new(gate);
        let operations = harness.app.state::<crate::AppState>().operations.clone();

        handle_drop_with(
            &harness.window,
            &drop_of(vec![harness.pgn("games.pgn")?]),
            || Ok(1.0),
            move |authority: &SharedPathAuthority, path: PathBuf| {
                let _ = entered_sender.send(std::thread::current().id());
                // A handler that granted inline could never be released and would time out here.
                gate.lock()
                    .map_err(|_| Error::Conflict("test gate poisoned".into()))?
                    .recv_timeout(EVENT_WAIT)
                    .map_err(|_| Error::Conflict("test gate was never released".into()))?;
                issue_pgn_workspace_blocking(authority, path)
            },
        )?;

        // `Dropping` was emitted by the handler itself, while the grant is still held back.
        let dropping = harness.events.try_recv()?;
        let PgnFileDrag::Dropping {
            drop,
            position: POSITION,
        } = dropping
        else {
            return Err(format!("expected a dropping event, got {dropping:?}").into());
        };
        let grant_thread = entered.recv_timeout(EVENT_WAIT)?;
        assert_ne!(grant_thread, std::thread::current().id());
        harness.assert_no_further_event();
        assert_eq!(
            operations.outstanding_labels()?,
            ["grant_dropped_pgn_files"]
        );
        release.send(())?;

        let reported = harness.next()?;
        assert!(
            matches!(reported, PgnFileDrag::Drop { drop: id, .. } if id == drop),
            "{reported:?}"
        );
        let (files, skipped, failed) = dropped(reported)?;
        assert_eq!(names(&files), ["games.pgn"]);
        assert_eq!((skipped, failed), (0, 0));
        Ok(())
    }

    #[test]
    fn every_pgn_drop_gets_a_higher_id() -> Result<(), Box<dyn std::error::Error>> {
        let harness = Harness::new("main", true)?;
        let pgn = harness.pgn("games.pgn")?;
        let mut ids = Vec::new();
        for _ in 0..3 {
            harness.handle(drop_of(vec![pgn.clone()]))?;
            match harness.next_drop()? {
                PgnFileDrag::Drop { drop, .. } => ids.push(drop),
                other => return Err(format!("expected a drop event, got {other:?}").into()),
            }
        }
        // Other tests share the counter, so the ids need not be consecutive.
        assert!(ids.windows(2).all(|pair| pair[0] < pair[1]), "{ids:?}");
        Ok(())
    }

    #[test]
    fn handler_converts_positions_with_the_window_scale_factor_for_this_platform(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let harness = Harness::new("main", true)?;
        let expected = if cfg!(windows) {
            PgnFileDragPosition {
                window: DropWindow::Main,
                x: 15.0,
                y: 20.0,
            }
        } else {
            POSITION
        };
        let position = tauri::PhysicalPosition::new(30.0, 40.0);
        let pgn = harness.pgn("games.pgn")?;
        for event in [
            tauri::DragDropEvent::Enter {
                paths: vec![pgn.clone()],
                position,
            },
            tauri::DragDropEvent::Over { position },
            drop_of(vec![pgn]),
        ] {
            handle_drop_with(
                &harness.window,
                &event,
                || Ok(2.0),
                issue_pgn_workspace_blocking,
            )?;
            let reported = if matches!(event, tauri::DragDropEvent::Drop { .. }) {
                harness.next_drop()?
            } else {
                harness.next()?
            };
            match reported {
                PgnFileDrag::Enter { position, .. }
                | PgnFileDrag::Over { position }
                | PgnFileDrag::Drop { position, .. } => assert_eq!(position, expected),
                PgnFileDrag::Leave | PgnFileDrag::Dropping { .. } => {
                    return Err("expected another positioned event".into())
                }
            }
        }
        harness.assert_no_further_event();
        Ok(())
    }

    #[test]
    fn position_is_divided_by_the_scale_factor_only_when_asked() {
        let physical = tauri::PhysicalPosition::new(300.0, 90.0);
        assert_eq!(
            css_position(DropWindow::Main, physical, Ok(2.0), true),
            PgnFileDragPosition {
                window: DropWindow::Main,
                x: 150.0,
                y: 45.0
            }
        );
        assert_eq!(
            css_position(DropWindow::Main, physical, Ok(2.0), false),
            PgnFileDragPosition {
                window: DropWindow::Main,
                x: 300.0,
                y: 90.0
            }
        );
    }

    #[test]
    fn unusable_scale_factor_keeps_the_position() {
        let physical = tauri::PhysicalPosition::new(300.0, 90.0);
        let kept = PgnFileDragPosition {
            window: DropWindow::Main,
            x: 300.0,
            y: 90.0,
        };
        for divide in [true, false] {
            for scale in [0.0, -2.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
                assert_eq!(
                    css_position(DropWindow::Main, physical, Ok(scale), divide),
                    kept,
                    "{scale}"
                );
            }
            let error = Err(tauri::Error::WindowNotFound);
            assert_eq!(
                css_position(DropWindow::Main, physical, error, divide),
                kept
            );
        }
    }
}
