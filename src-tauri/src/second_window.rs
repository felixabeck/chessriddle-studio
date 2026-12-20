//! The second window, which shows board panels on another screen.
//!
//! It is a linked window of the main webview: the renderer asks for it with `window.open`, gets a
//! same-origin `about:blank` document and draws the panels into it. It loads nothing, runs no
//! script of its own and has no capability, so every command still comes from the main window.
//!
//! The main webview owns it. It ends with the main window, with the main webview's document, on
//! [`close_second_window`], and when the user closes it, which alone is reported as
//! [`SecondWindowChange::Closed`].

use std::sync::{Mutex, PoisonError};

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::webview::{NewWindowFeatures, NewWindowResponse, PageLoadEvent};
use tauri::{AppHandle, Manager, Runtime, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_specta::Event;

use crate::error::Error;
use crate::window_cloak::MAIN_WINDOW_LABEL;

pub(crate) const SECOND_WINDOW_LABEL: &str = "panels";
const BLANK_PAGE: &str = "about:blank";
const MIN_INNER_SIZE: (f64, f64) = (320.0, 240.0);
const DEFAULT_INNER_SIZE: (f64, f64) = (900.0, 700.0);

/// Where the second window was, in a form that survives a restart.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SecondWindowScreen {
    /// The system's name for the screen. Some systems have none.
    pub name: Option<String>,
    /// How many connected screens had that name: two screens of one model share it. Without a
    /// name, how many screens were connected.
    pub count: u32,
}

impl SecondWindowScreen {
    fn among(name: Option<String>, connected: &[Option<String>]) -> Self {
        let count = connected
            .iter()
            .filter(|other| name.is_none() || **other == name)
            .count();
        Self {
            name,
            count: u32::try_from(count).unwrap_or(u32::MAX),
        }
    }

    /// Whether as many such screens are connected as when this was recorded.
    fn is_connected(&self, connected: &[Option<String>]) -> bool {
        Self::among(self.name.clone(), connected).count >= self.count.max(1)
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum SecondWindowChange {
    /// The user closed it. The app's own closing is never reported.
    Closed,
    /// It is on this screen now.
    Screen { screen: SecondWindowScreen },
}

/// What happened to the second window, sent to the main window.
#[derive(Clone, Debug, Serialize, Deserialize, Type, Event)]
pub(crate) struct SecondWindowChanged {
    pub change: SecondWindowChange,
}

/// The screen last reported, so that a window being dragged reports each screen once.
#[derive(Default)]
pub(crate) struct ReportedScreen(Mutex<Option<SecondWindowScreen>>);

impl ReportedScreen {
    /// Remembers `screen`; true when it was not the one reported last.
    fn replace(&self, screen: Option<SecondWindowScreen>) -> bool {
        let mut reported = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if *reported == screen {
            return false;
        }
        *reported = screen;
        true
    }
}

/// Only the renderer's own request opens a window, and only one at a time.
fn admits(url: &Url, already_open: bool) -> bool {
    !already_open && url.as_str() == BLANK_PAGE
}

/// Answers the main webview's `window.open`. The window is built before this returns, because the
/// webview waits for it.
pub(crate) fn open<R: Runtime>(
    app: &AppHandle<R>,
    url: &Url,
    features: NewWindowFeatures,
) -> NewWindowResponse<R> {
    if !admits(url, app.get_webview_window(SECOND_WINDOW_LABEL).is_some()) {
        log::warn!("refused a window request of the main webview");
        return NewWindowResponse::Deny;
    }
    if let Some(reported) = app.try_state::<ReportedScreen>() {
        reported.replace(None);
    }
    match build(app, url, features) {
        Ok(window) => NewWindowResponse::Create { window },
        Err(error) => {
            log::error!("the second window could not be created: {error}");
            NewWindowResponse::Deny
        }
    }
}

fn build<R: Runtime>(
    app: &AppHandle<R>,
    url: &Url,
    features: NewWindowFeatures,
) -> tauri::Result<tauri::WebviewWindow<R>> {
    let builder =
        WebviewWindowBuilder::new(app, SECOND_WINDOW_LABEL, WebviewUrl::External(url.clone()))
            .window_features(features)
            .inner_size(DEFAULT_INNER_SIZE.0, DEFAULT_INNER_SIZE.1)
            .min_inner_size(MIN_INNER_SIZE.0, MIN_INNER_SIZE.1)
            .title(app.package_info().name.clone())
            .on_document_title_changed(|window, title| {
                if let Err(error) = window.set_title(&title) {
                    log::warn!("the second window's title could not be set: {error}");
                }
            });
    // A menu of its own keeps the app menu's bar out of this window, also when the app menu is
    // replaced later. macOS has one menu bar for the whole app.
    #[cfg(not(target_os = "macos"))]
    let builder = builder.menu(tauri::menu::Menu::new(app)?);
    builder.build()
}

/// WebKitGTK opens a window only for a click, and a restored window has none.
#[cfg(target_os = "linux")]
pub(crate) fn allow_scripted_open<R: Runtime>(main: &tauri::WebviewWindow<R>) {
    let allowed = main.with_webview(|platform| {
        use webkit2gtk::{SettingsExt, WebViewExt};
        match platform.inner().settings() {
            Some(settings) => settings.set_javascript_can_open_windows_automatically(true),
            None => log::warn!("the main webview has no settings; the second window needs a click"),
        }
    });
    if let Err(error) = allowed {
        log::warn!("the second window could not be allowed to reopen: {error}");
    }
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn allow_scripted_open<R: Runtime>(_main: &tauri::WebviewWindow<R>) {}

/// The window goes without `CloseRequested`, so this end is not reported as the user's.
fn destroy<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    app.get_webview_window(SECOND_WINDOW_LABEL)
        .map_or(Ok(()), |window| window.destroy())
}

fn destroy_logged<R: Runtime>(app: &AppHandle<R>) {
    if let Err(error) = destroy(app) {
        log::error!("the second window could not be closed: {error}");
    }
}

/// A reloaded main document has lost the panels it drew into the second window.
pub(crate) fn end_with_document<R: Runtime>(app: &AppHandle<R>, event: PageLoadEvent) {
    if event == PageLoadEvent::Started {
        destroy_logged(app);
    }
}

/// The process ends with its last window, so the second one must not outlive the main one.
pub(crate) fn end_with_main_window<R: Runtime>(app: &AppHandle<R>, destroyed: &str) {
    if destroyed == MAIN_WINDOW_LABEL {
        destroy_logged(app);
    }
}

fn screen_names(monitors: &[tauri::Monitor]) -> Vec<Option<String>> {
    monitors
        .iter()
        .map(|monitor| monitor.name().cloned())
        .collect()
}

pub(crate) fn handle_window_event<R: Runtime>(
    window: &tauri::Window<R>,
    event: &WindowEvent,
) -> tauri::Result<()> {
    if window.label() != SECOND_WINDOW_LABEL {
        return Ok(());
    }
    let change = match event {
        WindowEvent::CloseRequested { .. } => SecondWindowChange::Closed,
        // Wayland tells a window nothing about its position, but it does about its focus.
        WindowEvent::Moved(_) | WindowEvent::Resized(_) | WindowEvent::Focused(_) => {
            let Some(monitor) = window.current_monitor()? else {
                return Ok(());
            };
            let connected = screen_names(&window.available_monitors()?);
            let screen = SecondWindowScreen::among(monitor.name().cloned(), &connected);
            let reported = window.state::<ReportedScreen>();
            if !reported.replace(Some(screen.clone())) {
                return Ok(());
            }
            SecondWindowChange::Screen { screen }
        }
        _ => return Ok(()),
    };
    SecondWindowChanged { change }.emit_to(window, MAIN_WINDOW_LABEL)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn close_second_window(app: AppHandle) -> Result<(), Error> {
    Ok(destroy(&app)?)
}

/// Brings the second window to the front; nothing happens without one.
#[tauri::command]
#[specta::specta]
pub(crate) async fn focus_second_window(app: AppHandle) -> Result<(), Error> {
    if let Some(window) = app.get_webview_window(SECOND_WINDOW_LABEL) {
        window.unminimize()?;
        window.set_focus()?;
    }
    Ok(())
}

/// Whether the screen the second window was on is still there.
#[tauri::command]
#[specta::specta]
pub(crate) async fn second_window_screen_connected(
    app: AppHandle,
    screen: SecondWindowScreen,
) -> Result<bool, Error> {
    Ok(screen.is_connected(&screen_names(&app.available_monitors()?)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(names: &[&str]) -> Vec<Option<String>> {
        names.iter().map(|name| Some((*name).to_owned())).collect()
    }

    #[test]
    fn admits_only_the_renderers_blank_page_and_one_window() {
        let blank = Url::parse(BLANK_PAGE).unwrap();
        assert!(admits(&blank, false));
        assert!(!admits(&blank, true));
        for other in [
            "https://example.com/",
            "about:blank#x",
            "tauri://localhost/",
        ] {
            assert!(!admits(&Url::parse(other).unwrap(), false), "{other}");
        }
    }

    #[test]
    fn a_screen_is_connected_while_as_many_of_its_name_are() {
        let twins = names(&["Dell", "Dell", "Laptop"]);
        let dell = SecondWindowScreen::among(Some("Dell".into()), &twins);
        assert_eq!(dell.count, 2);
        assert!(dell.is_connected(&twins));
        assert!(!dell.is_connected(&names(&["Dell", "Laptop"])));
        assert!(!dell.is_connected(&names(&["Laptop"])));
    }

    #[test]
    fn a_nameless_screen_is_connected_while_as_many_screens_are() {
        let both = [None, None];
        let nameless = SecondWindowScreen::among(None, &both);
        assert_eq!(nameless.count, 2);
        assert!(nameless.is_connected(&both));
        assert!(!nameless.is_connected(&both[..1]));
        // A stored count of zero never passes without a screen.
        let empty = SecondWindowScreen {
            name: None,
            count: 0,
        };
        assert!(!empty.is_connected(&[]));
    }

    #[test]
    fn each_screen_is_reported_once_until_it_changes() {
        let reported = ReportedScreen::default();
        let first = SecondWindowScreen::among(Some("A".into()), &names(&["A", "B"]));
        let second = SecondWindowScreen::among(Some("B".into()), &names(&["A", "B"]));
        assert!(reported.replace(Some(first.clone())));
        assert!(!reported.replace(Some(first.clone())));
        assert!(reported.replace(Some(second)));
        assert!(reported.replace(Some(first)));
    }

    fn app_with_windows() -> tauri::App<tauri::test::MockRuntime> {
        let app = tauri::test::mock_app();
        for label in [MAIN_WINDOW_LABEL, SECOND_WINDOW_LABEL] {
            WebviewWindowBuilder::new(&app, label, Default::default())
                .build()
                .expect("test window");
        }
        app
    }

    #[test]
    fn only_the_main_windows_end_ends_the_second_window() {
        let app = app_with_windows();
        end_with_main_window(app.handle(), SECOND_WINDOW_LABEL);
        end_with_document(app.handle(), PageLoadEvent::Finished);
        assert!(app.get_webview_window(SECOND_WINDOW_LABEL).is_some());
    }
}
