//! Applies the Spell Check setting to the web view.
//!
//! The page's `spellcheck` attributes only choose the fields. WebKitGTK underlines nothing until its
//! web context has spell checking switched on and has a list of languages, and both are unset by
//! default. WebView2 and WKWebView check by themselves.

use serde::{Deserialize, Serialize};
use specta::Type;
#[cfg(target_os = "linux")]
use tauri::Manager;
use tauri::{AppHandle, Runtime};

use crate::error::Error;
#[cfg(target_os = "linux")]
use crate::window_cloak::MAIN_WINDOW_LABEL;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum SpellCheckOutcome {
    Applied,
    /// Spell checking is wanted, but the system has no dictionary for any of the languages.
    NoDictionary,
}

/// Switches spell checking on or off in the running web view, for the app's language and the
/// system's. The second window shares the main window's web context.
#[tauri::command]
#[specta::specta]
pub(crate) async fn set_spell_check(
    app: AppHandle,
    enabled: bool,
    language: String,
) -> Result<SpellCheckOutcome, Error> {
    set_spell_check_with(&app, enabled, language).await
}

#[cfg(target_os = "linux")]
async fn set_spell_check_with<R: Runtime>(
    app: &AppHandle<R>,
    enabled: bool,
    language: String,
) -> Result<SpellCheckOutcome, Error> {
    let window = app
        .get_webview_window(MAIN_WINDOW_LABEL)
        .ok_or(tauri::Error::WebviewNotFound)?;
    let (done, outcome) = tokio::sync::oneshot::channel();
    window.with_webview(move |platform| {
        use webkit2gtk::WebViewExt;
        if let Some(context) = platform.inner().context() {
            // The receiver is gone only when the command was dropped.
            let _ = done.send(linux::apply(&context, enabled, &language));
        }
    })?;
    // The sender is dropped unused when the web view has no context or ended first.
    Ok(outcome.await.map_err(|_| tauri::Error::WebviewNotFound)?)
}

#[cfg(not(target_os = "linux"))]
async fn set_spell_check_with<R: Runtime>(
    _app: &AppHandle<R>,
    _enabled: bool,
    _language: String,
) -> Result<SpellCheckOutcome, Error> {
    Ok(SpellCheckOutcome::Applied)
}

#[cfg(target_os = "linux")]
mod linux {
    use gtk::glib;
    use webkit2gtk::{WebContext, WebContextExt};

    use super::SpellCheckOutcome;

    /// The part of WebKitGTK's web context used here, so that `apply` is testable without a
    /// display.
    pub(super) trait SpellChecker {
        fn set_languages(&self, languages: &[&str]);
        /// Whether a dictionary was found for any of the languages: WebKit drops the others silently.
        fn has_languages(&self) -> bool;
        fn set_enabled(&self, enabled: bool);
    }

    impl SpellChecker for WebContext {
        fn set_languages(&self, languages: &[&str]) {
            self.set_spell_checking_languages(languages);
        }

        fn has_languages(&self) -> bool {
            !self.spell_checking_languages().is_empty()
        }

        fn set_enabled(&self, enabled: bool) {
            self.set_spell_checking_enabled(enabled);
        }
    }

    pub(super) fn apply(
        checker: &impl SpellChecker,
        enabled: bool,
        language: &str,
    ) -> SpellCheckOutcome {
        if !enabled {
            checker.set_enabled(false);
            return SpellCheckOutcome::Applied;
        }
        let system = glib::language_names();
        let languages = dictionary_languages(language, system.iter().map(|name| name.as_str()));
        let names: Vec<&str> = languages.iter().map(String::as_str).collect();
        checker.set_languages(&names);
        let found = checker.has_languages();
        checker.set_enabled(found);
        if found {
            SpellCheckOutcome::Applied
        } else {
            SpellCheckOutcome::NoDictionary
        }
    }

    /// The dictionaries to ask for, as `de_DE`: the app's language, then the system's. A word is
    /// right when one of them knows it. The spelling library itself falls back from `de_DE` to
    /// `de`, so a bare language is asked for only without a regional one.
    pub(super) fn dictionary_languages<'a>(
        app: &'a str,
        system: impl Iterator<Item = &'a str>,
    ) -> Vec<String> {
        let mut names: Vec<String> = Vec::new();
        for name in std::iter::once(app).chain(system) {
            // glib also lists each locale with its encoding or modifier, and "C" at the end.
            if name.contains(['.', '@']) || matches!(name, "" | "C" | "POSIX") {
                continue;
            }
            let name = name.replace('-', "_");
            if !names.contains(&name) {
                names.push(name);
            }
        }
        let regional: Vec<String> = names
            .iter()
            .filter_map(|name| name.split_once('_').map(|(bare, _)| bare.to_owned()))
            .collect();
        names.retain(|name| !regional.contains(name));
        names
    }
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use std::cell::{Cell, RefCell};

    use super::linux::{apply, dictionary_languages, SpellChecker};
    use super::*;

    #[derive(Default)]
    struct FakeChecker {
        installed: Vec<&'static str>,
        languages: RefCell<Vec<String>>,
        enabled: Cell<Option<bool>>,
    }

    impl SpellChecker for FakeChecker {
        fn set_languages(&self, languages: &[&str]) {
            *self.languages.borrow_mut() = languages
                .iter()
                .filter(|language| self.installed.contains(language))
                .map(|language| (*language).to_owned())
                .collect();
        }

        fn has_languages(&self) -> bool {
            !self.languages.borrow().is_empty()
        }

        fn set_enabled(&self, enabled: bool) {
            self.enabled.set(Some(enabled));
        }
    }

    #[test]
    fn switching_on_loads_the_apps_language_and_enables_checking() {
        let checker = FakeChecker {
            installed: vec!["be_BY"],
            ..Default::default()
        };
        assert_eq!(apply(&checker, true, "be-BY"), SpellCheckOutcome::Applied);
        assert_eq!(*checker.languages.borrow(), ["be_BY"]);
        assert_eq!(checker.enabled.get(), Some(true));
    }

    #[test]
    fn without_a_dictionary_checking_stays_off_and_is_reported() {
        let checker = FakeChecker::default();
        assert_eq!(
            apply(&checker, true, "be-BY"),
            SpellCheckOutcome::NoDictionary
        );
        assert_eq!(checker.enabled.get(), Some(false));
    }

    #[test]
    fn switching_off_disables_checking_without_a_dictionary_report() {
        let checker = FakeChecker::default();
        assert_eq!(apply(&checker, false, "be-BY"), SpellCheckOutcome::Applied);
        assert_eq!(checker.enabled.get(), Some(false));
    }

    #[test]
    fn asks_for_the_apps_and_the_systems_languages_once_each() {
        let system = ["de_DE.UTF-8", "de_DE", "de.UTF-8", "de", "en_US", "en", "C"];
        assert_eq!(
            dictionary_languages("en-US", system.into_iter()),
            ["en_US", "de_DE"]
        );
        assert_eq!(
            dictionary_languages("fr-FR", ["eo", "C"].into_iter()),
            ["fr_FR", "eo"]
        );
    }

    #[test]
    fn a_window_that_never_answers_is_an_error_not_a_hang() {
        let app = tauri::test::mock_app();
        let missing = set_spell_check_with(app.handle(), true, "en-US".into());
        assert!(tauri::async_runtime::block_on(missing).is_err());
        // The mock runtime drops the closure unrun, as a window that has ended does.
        tauri::WebviewWindowBuilder::new(&app, MAIN_WINDOW_LABEL, Default::default())
            .build()
            .expect("create main window");
        let unanswered = set_spell_check_with(app.handle(), true, "en-US".into());
        assert!(tauri::async_runtime::block_on(unanswered).is_err());
    }
}
