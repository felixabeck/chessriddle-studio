//! The browser step of a sign-in, with the link handed to the window that waits for it.
//!
//! On Linux the system opener only spawns `xdg-open` and reports success once that process
//! exists; it never learns whether a browser window appeared. A sign-in whose browser never opens
//! would then wait out its whole deadline with nothing the user can do. So before the system
//! browser is asked, the sign-in's link goes to the waiting window as [`SignInLink`], where the
//! user can copy it and open it by hand, and an error from the system opener no longer ends the
//! sign-in: the user can still finish it from the copied link. Only when the link could not be
//! handed over either does the opener's error end the sign-in.
//!
//! A flow validates its link before it calls the opener built here, so a link it refuses is
//! neither shown nor opened. The link carries the client id, the loopback redirect, the CSRF state
//! and the PKCE challenge; never the verifier, a code or a token, and the same link goes to the
//! system browser's command line anyway.

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri_plugin_opener::OpenerExt;
use tauri_specta::Event;

/// Hands a link to the system browser.
pub(crate) type BrowserOpener = Arc<dyn Fn(&str) -> Result<(), String> + Send + Sync>;

/// The link of a sign-in that is waiting for the browser. `attempt` is the id the renderer gave
/// the sign-in when it started it; a window shows only the link of its own attempt.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, Event)]
pub(crate) struct SignInLink {
    pub attempt: String,
    pub url: String,
}

/// The opener for one sign-in: it hands the link to `window` and then asks the system browser.
/// A failure of either step alone is logged and the sign-in keeps waiting; it fails only when
/// both fail, because then the user has neither a browser nor a link.
pub(crate) fn sign_in_opener(
    app: tauri::AppHandle,
    window: String,
    attempt: String,
) -> BrowserOpener {
    let announce_app = app.clone();
    announce_then_open(
        attempt,
        window.clone(),
        move |link: SignInLink| {
            link.emit_to(&announce_app, window.as_str())
                .map_err(|error| error.to_string())
        },
        move |url: &str| {
            app.opener()
                .open_url(url, None::<&str>)
                .map_err(|error| error.to_string())
        },
    )
}

/// [`sign_in_opener`] over its two steps, so tests can watch both.
fn announce_then_open<A, O>(attempt: String, window: String, announce: A, open: O) -> BrowserOpener
where
    A: Fn(SignInLink) -> Result<(), String> + Send + Sync + 'static,
    O: Fn(&str) -> Result<(), String> + Send + Sync + 'static,
{
    Arc::new(move |url: &str| {
        let link = SignInLink {
            attempt: attempt.clone(),
            url: url.to_owned(),
        };
        let announced = match announce(link) {
            Ok(()) => true,
            Err(error) => {
                log::warn!(
                    "sign-in {attempt}: the link could not be handed to window {window}: {error}"
                );
                false
            }
        };
        match open(url) {
            Ok(()) => Ok(()),
            // The window shows the link, so the user can still finish the sign-in by hand.
            Err(error) if announced => {
                log::warn!("sign-in {attempt}: the system browser could not be opened: {error}");
                Ok(())
            }
            Err(error) => {
                log::error!(
                    "sign-in {attempt}: neither the system browser nor window {window} got the link: {error}"
                );
                Err(error)
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    type Steps = Arc<Mutex<Vec<String>>>;

    fn recorded(announce_fails: bool, open_fails: bool) -> (BrowserOpener, Steps) {
        let steps: Steps = Arc::default();
        let announced = steps.clone();
        let opened = steps.clone();
        let opener = announce_then_open(
            "attempt-1".into(),
            "main".into(),
            move |link: SignInLink| {
                announced
                    .lock()
                    .unwrap()
                    .push(format!("announce {} {}", link.attempt, link.url));
                if announce_fails {
                    Err("no window".into())
                } else {
                    Ok(())
                }
            },
            move |url: &str| {
                opened.lock().unwrap().push(format!("open {url}"));
                if open_fails {
                    Err("no browser".into())
                } else {
                    Ok(())
                }
            },
        );
        (opener, steps)
    }

    #[test]
    fn hands_the_link_to_the_window_before_the_browser_is_asked() {
        let (opener, steps) = recorded(false, false);
        opener("https://chessriddle.com/auth/connect?state=s").unwrap();
        assert_eq!(
            *steps.lock().unwrap(),
            [
                "announce attempt-1 https://chessriddle.com/auth/connect?state=s",
                "open https://chessriddle.com/auth/connect?state=s",
            ]
        );
    }

    #[test]
    fn an_opener_error_does_not_fail_the_sign_in_once_the_window_has_the_link() {
        let (opener, steps) = recorded(false, true);
        assert_eq!(opener("https://auth.openai.com/oauth/authorize"), Ok(()));
        assert_eq!(steps.lock().unwrap().len(), 2);
    }

    #[test]
    fn with_neither_a_browser_nor_the_link_the_opener_error_fails_the_sign_in() {
        let (opener, steps) = recorded(true, true);
        assert_eq!(
            opener("https://chessriddle.com/auth/connect"),
            Err("no browser".into())
        );
        assert_eq!(steps.lock().unwrap().len(), 2);
    }

    #[test]
    fn a_window_that_cannot_be_told_still_gets_the_browser() {
        let (opener, steps) = recorded(true, false);
        assert_eq!(opener("https://chessriddle.com/auth/connect"), Ok(()));
        assert_eq!(
            steps.lock().unwrap().last().map(String::as_str),
            Some("open https://chessriddle.com/auth/connect")
        );
    }
}
