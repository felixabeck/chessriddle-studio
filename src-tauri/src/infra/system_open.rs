//! The one door through which Studio hands a link or a path to the desktop.
//!
//! A Linux AppImage starts through `AppRun` and the linuxdeploy GTK and GStreamer hooks, which put
//! the AppImage's own `usr/bin` (with a bundled `xdg-open`) first on `PATH`, its libraries first
//! on `LD_LIBRARY_PATH`, its GTK, GIO and GStreamer modules into a dozen variables, and force
//! `GTK_THEME` and `GDK_BACKEND`. The opener plugin passes that environment on, so the bundled
//! `xdg-open` runs and the browser or file manager it starts inherits all of it. On the reporting
//! user's Ubuntu 24.04 no browser appeared, while the `.deb` of the same version worked.
//!
//! So inside a genuine AppImage run the opener commands (the plugin's own list from
//! `open::commands`) start with the environment the user had before `AppRun`: every entry under
//! `APPDIR` leaves the path lists, a variable left empty goes, and the variables the hooks set
//! without a path go too. Everywhere else this is the opener plugin, unchanged.

use std::ffi::OsStr;
use std::path::Path;

use tauri_plugin_opener::OpenerExt;

/// Opens `url` in the user's program for its scheme: the browser, or the mail program for
/// `mailto:`.
pub(crate) fn open_url(
    app: &tauri::AppHandle,
    url: &str,
) -> Result<(), tauri_plugin_opener::Error> {
    open_or_else(OsStr::new(url), || app.opener().open_url(url, None::<&str>))
}

/// Opens `path` with the desktop's handler for it: a folder in the file manager, a file in its
/// program.
pub(crate) fn open_path(
    app: &tauri::AppHandle,
    path: &Path,
) -> Result<(), tauri_plugin_opener::Error> {
    open_or_else(path.as_os_str(), || {
        app.opener().open_path(path.to_string_lossy(), None::<&str>)
    })
}

/// Hands this process's AppImage state and environment to [`linux::open_from`], which decides.
#[cfg(target_os = "linux")]
fn open_or_else(
    target: &OsStr,
    plugin: impl FnOnce() -> Result<(), tauri_plugin_opener::Error>,
) -> Result<(), tauri_plugin_opener::Error> {
    linux::open_from(
        crate::infra::appimage_handler::running_appdir().as_deref(),
        std::env::vars_os().collect(),
        target,
        plugin,
    )
}

#[cfg(not(target_os = "linux"))]
fn open_or_else(
    _target: &OsStr,
    plugin: impl FnOnce() -> Result<(), tauri_plugin_opener::Error>,
) -> Result<(), tauri_plugin_opener::Error> {
    plugin()
}

#[cfg(target_os = "linux")]
mod linux {
    use std::ffi::{OsStr, OsString};
    use std::io;
    use std::os::unix::ffi::OsStrExt as _;
    use std::path::{Path, PathBuf};
    use std::process::{Command, Stdio};

    /// Variables the AppImage hooks set unconditionally, without a path: their value is never the
    /// user's own, so a program started for the user gets the desktop's default instead.
    const HOOK_SET_VARIABLES: [&str; 3] = [
        "GTK_THEME",
        "GDK_BACKEND",
        "GST_REGISTRY_REUSE_PLUGIN_SCANNER",
    ];

    /// Variables of the AppImage runtime itself. A program started for the user, another AppImage
    /// among them, must not take itself for this one.
    const APPIMAGE_RUNTIME_VARIABLES: [&str; 4] = ["APPIMAGE", "APPDIR", "ARGV0", "OWD"];

    /// The environment a program started for the user gets, from `vars` (the process environment)
    /// of an AppImage mounted at each of `appdirs` (the raw and the canonical `APPDIR`).
    fn clean_environment<I>(vars: I, appdirs: &[&Path]) -> Vec<(OsString, OsString)>
    where
        I: IntoIterator<Item = (OsString, OsString)>,
    {
        vars.into_iter()
            .filter(|(name, _)| {
                !HOOK_SET_VARIABLES
                    .iter()
                    .chain(APPIMAGE_RUNTIME_VARIABLES.iter())
                    .any(|dropped| name == OsStr::new(dropped))
            })
            .filter_map(|(name, value)| {
                if !appdirs.iter().any(|appdir| mentions(&value, appdir)) {
                    return Some((name, value));
                }
                let kept: Vec<&[u8]> = split_list(&value)
                    .filter(|entry| {
                        !entry.is_empty() && !appdirs.iter().any(|appdir| is_under(entry, appdir))
                    })
                    .collect();
                if kept.is_empty() {
                    None
                } else {
                    Some((name, OsStr::from_bytes(&kept.join(&b':')).to_os_string()))
                }
            })
            .collect()
    }

    fn split_list(value: &OsStr) -> impl Iterator<Item = &[u8]> {
        value.as_bytes().split(|byte| *byte == b':')
    }

    /// Whether `value` names `appdir` anywhere, as the hooks write it (`$APPDIR//usr/lib` included).
    fn mentions(value: &OsStr, appdir: &Path) -> bool {
        let needle = appdir.as_os_str().as_bytes();
        !needle.is_empty()
            && value
                .as_bytes()
                .windows(needle.len())
                .any(|window| window == needle)
    }

    /// Whether the path `entry` is `appdir` or below it, however many slashes separate the parts.
    fn is_under(entry: &[u8], appdir: &Path) -> bool {
        let entry = Path::new(OsStr::from_bytes(entry))
            .components()
            .collect::<Vec<_>>();
        let appdir = appdir.components().collect::<Vec<_>>();
        !appdir.is_empty() && entry.starts_with(&appdir)
    }

    /// How an opening with the user's environment ended.
    #[derive(Debug, PartialEq, Eq)]
    enum CleanOpen {
        /// An opener runs with the user's environment, in a session of its own.
        Started,
        /// No `setsid` on the user's `PATH`, or one that cannot `--fork` (BusyBox): nothing was
        /// started, the plugin opens as before.
        PluginNeeded,
    }

    /// Opens `target` from a process with the environment `vars`: with the user's environment when
    /// `appdir` (canonical) says this is an AppImage run, otherwise through `plugin`.
    pub(super) fn open_from(
        appdir: Option<&Path>,
        vars: Vec<(OsString, OsString)>,
        target: &OsStr,
        plugin: impl FnOnce() -> Result<(), tauri_plugin_opener::Error>,
    ) -> Result<(), tauri_plugin_opener::Error> {
        let Some(appdir) = appdir else {
            return plugin();
        };
        // The hooks wrote their paths from the raw `APPDIR`, which may be a link to the canonical.
        let raw = vars
            .iter()
            .find(|(name, _)| name == "APPDIR")
            .map(|(_, value)| PathBuf::from(value));
        let appdirs: Vec<&Path> = std::iter::once(appdir).chain(raw.as_deref()).collect();
        match open_with(target, vars, &appdirs)? {
            CleanOpen::Started => Ok(()),
            CleanOpen::PluginNeeded => plugin(),
        }
    }

    /// Starts the first opener that exists for `target` with the user's environment, detached.
    fn open_with<I>(target: &OsStr, vars: I, appdirs: &[&Path]) -> io::Result<CleanOpen>
    where
        I: IntoIterator<Item = (OsString, OsString)>,
    {
        let environment = clean_environment(vars, appdirs);
        let path = environment
            .iter()
            .find(|(name, _)| name == "PATH")
            .map(|(_, value)| value.clone())
            .unwrap_or_default();
        let Some(setsid) = find_on_path(OsStr::new("setsid"), &path) else {
            return Ok(CleanOpen::PluginNeeded);
        };
        for opener in open::commands(target) {
            // The user's own copy, never the AppImage's: its `usr/bin` has left `PATH`. Looking it
            // up here also tells a missing opener apart, which `setsid --fork` would not report.
            if let Some(program) = find_on_path(opener.get_program(), &path) {
                let status = Command::new(&setsid)
                    .arg("--fork")
                    .arg(&program)
                    .args(opener.get_args())
                    .env_clear()
                    .envs(environment.iter().map(|(name, value)| (name, value)))
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status()?;
                // `setsid --fork` returns once it has forked, so neither the opener nor what it
                // starts is a child of Studio and nothing is left to reap.
                // A failure here is `setsid`'s own (an unknown `--fork`, a failed fork): the
                // opener never ran, so the plugin still gets its turn.
                if !status.success() {
                    log::warn!(
                        "setsid could not start {} ({status}); opening through the plugin",
                        program.display()
                    );
                    return Ok(CleanOpen::PluginNeeded);
                }
                return Ok(CleanOpen::Started);
            }
        }
        Err(io::Error::new(
            io::ErrorKind::NotFound,
            "none of the desktop's openers is installed",
        ))
    }

    /// The executable `program` in the first absolute directory of `path` that holds one.
    fn find_on_path(program: &OsStr, path: &OsStr) -> Option<PathBuf> {
        use std::os::unix::fs::PermissionsExt as _;
        std::env::split_paths(path)
            .filter(|directory| directory.is_absolute())
            .map(|directory| directory.join(program))
            .find(|candidate| {
                std::fs::metadata(candidate)
                    .is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
            })
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        fn vars(pairs: &[(&str, &str)]) -> Vec<(OsString, OsString)> {
            pairs
                .iter()
                .map(|(name, value)| (OsString::from(name), OsString::from(value)))
                .collect()
        }

        fn get<'a>(cleaned: &'a [(OsString, OsString)], name: &str) -> Option<&'a str> {
            cleaned
                .iter()
                .find(|(key, _)| key == name)
                .and_then(|(_, value)| value.to_str())
        }

        /// The environment of the published 1.16.0 AppImage after `AppRun` and its hooks, mounted at
        /// `/tmp/.mount_ChessRabc`, over a user session.
        fn appimage_session() -> Vec<(OsString, OsString)> {
            let d = "/tmp/.mount_ChessRabc";
            vars(&[
                ("HOME", "/home/user"),
                ("DISPLAY", ":0"),
                ("WAYLAND_DISPLAY", "wayland-0"),
                ("DBUS_SESSION_BUS_ADDRESS", "unix:path=/run/user/1000/bus"),
                ("XDG_CURRENT_DESKTOP", "ubuntu:GNOME"),
                ("PATH", &format!("{d}/usr/bin/:{d}/usr/sbin/:{d}/usr/games/:{d}/bin/:{d}/sbin/:/home/user/.local/bin:/usr/local/bin:/usr/bin:/bin:/snap/bin")),
                ("LD_LIBRARY_PATH", &format!("{d}/usr/lib/:{d}/usr/lib/i386-linux-gnu/:{d}/usr/lib/x86_64-linux-gnu/:{d}/usr/lib32/:{d}/usr/lib64/:{d}/lib/:{d}/lib/i386-linux-gnu/:{d}/lib/x86_64-linux-gnu/:{d}/lib32/:{d}/lib64/:")),
                ("XDG_DATA_DIRS", &format!("{d}/usr/share:/usr/share:/usr/share/ubuntu:/usr/local/share:/usr/share:/var/lib/snapd/desktop")),
                ("PYTHONPATH", &format!("{d}/usr/share/pyshared/:")),
                ("GTK_DATA_PREFIX", d),
                ("GTK_EXE_PREFIX", &format!("{d}//usr")),
                ("GTK_PATH", &format!("{d}//usr/lib/gtk-3.0")),
                ("GTK_IM_MODULE_FILE", &format!("{d}//usr/lib/gtk-3.0/3.0.0/immodules.cache")),
                ("GDK_PIXBUF_MODULE_FILE", &format!("{d}//usr/lib/gdk-pixbuf-2.0/2.10.0/loaders.cache")),
                ("GIO_EXTRA_MODULES", &format!("{d}/usr/lib/x86_64-linux-gnu/gio/modules")),
                ("GSETTINGS_SCHEMA_DIR", &format!("{d}//usr/share/glib-2.0/schemas")),
                ("GI_TYPELIB_PATH", &format!("{d}//usr/lib/girepository-1.0")),
                ("GST_PLUGIN_SYSTEM_PATH_1_0", &format!("{d}/usr/lib/gstreamer-1.0")),
                ("GST_REGISTRY_REUSE_PLUGIN_SCANNER", "no"),
                ("GTK_THEME", "Adwaita:dark"),
                ("GDK_BACKEND", "x11"),
                ("APPIMAGE", "/home/user/Downloads/ChessRiddle.Studio_1.16.0_amd64.AppImage"),
                ("APPDIR", d),
                ("ARGV0", "./ChessRiddle.Studio_1.16.0_amd64.AppImage"),
                ("OWD", "/home/user/Downloads"),
            ])
        }

        #[test]
        fn the_user_gets_back_the_environment_from_before_apprun() {
            let appdir = Path::new("/tmp/.mount_ChessRabc");
            let cleaned = clean_environment(appimage_session(), &[appdir]);
            assert_eq!(
                get(&cleaned, "PATH"),
                Some("/home/user/.local/bin:/usr/local/bin:/usr/bin:/bin:/snap/bin")
            );
            assert_eq!(
                get(&cleaned, "XDG_DATA_DIRS"),
                Some("/usr/share:/usr/share/ubuntu:/usr/local/share:/usr/share:/var/lib/snapd/desktop")
            );
            for gone in [
                "LD_LIBRARY_PATH",
                "PYTHONPATH",
                "GTK_DATA_PREFIX",
                "GTK_EXE_PREFIX",
                "GTK_PATH",
                "GTK_IM_MODULE_FILE",
                "GDK_PIXBUF_MODULE_FILE",
                "GIO_EXTRA_MODULES",
                "GSETTINGS_SCHEMA_DIR",
                "GI_TYPELIB_PATH",
                "GST_PLUGIN_SYSTEM_PATH_1_0",
                "GST_REGISTRY_REUSE_PLUGIN_SCANNER",
                "GTK_THEME",
                "GDK_BACKEND",
                "APPIMAGE",
                "APPDIR",
                "ARGV0",
                "OWD",
            ] {
                assert_eq!(
                    get(&cleaned, gone),
                    None,
                    "{gone} must not reach the browser"
                );
            }
            for kept in [
                "HOME",
                "DISPLAY",
                "WAYLAND_DISPLAY",
                "DBUS_SESSION_BUS_ADDRESS",
                "XDG_CURRENT_DESKTOP",
            ] {
                assert!(
                    get(&cleaned, kept).is_some(),
                    "{kept} must reach the browser"
                );
            }
        }

        #[test]
        fn the_users_own_library_path_survives_in_order() {
            let appdir = Path::new("/tmp/.mount_X");
            let cleaned = clean_environment(
                vars(&[(
                    "LD_LIBRARY_PATH",
                    "/tmp/.mount_X/usr/lib/:/opt/cuda/lib64:/usr/local/lib",
                )]),
                &[appdir],
            );
            assert_eq!(
                get(&cleaned, "LD_LIBRARY_PATH"),
                Some("/opt/cuda/lib64:/usr/local/lib")
            );
        }

        #[test]
        fn a_sibling_directory_with_the_same_prefix_is_not_the_appimage() {
            let appdir = Path::new("/tmp/.mount_X");
            let cleaned = clean_environment(
                vars(&[(
                    "PATH",
                    "/tmp/.mount_X/usr/bin:/tmp/.mount_Xother/bin:/usr/bin",
                )]),
                &[appdir],
            );
            assert_eq!(
                get(&cleaned, "PATH"),
                Some("/tmp/.mount_Xother/bin:/usr/bin")
            );
        }

        #[test]
        fn the_raw_and_the_canonical_appdir_both_count() {
            let raw = Path::new("/tmp/link/.mount_X");
            let canonical = Path::new("/tmp/real/.mount_X");
            let cleaned = clean_environment(
                vars(&[(
                    "PATH",
                    "/tmp/link/.mount_X/usr/bin:/tmp/real/.mount_X/usr/bin:/usr/bin",
                )]),
                &[canonical, raw],
            );
            assert_eq!(get(&cleaned, "PATH"), Some("/usr/bin"));
        }

        #[test]
        fn a_value_that_is_not_utf8_is_kept_or_cleaned_without_panicking() {
            use std::os::unix::ffi::OsStringExt as _;
            let appdir = Path::new("/tmp/.mount_X");
            let foreign = OsString::from_vec(b"/home/user/\xffbin".to_vec());
            let mixed = OsString::from_vec(b"/tmp/.mount_X/usr/bin:/home/\xff/bin".to_vec());
            let cleaned = clean_environment(
                vec![
                    (OsString::from("FOREIGN"), foreign.clone()),
                    (OsString::from("PATH"), mixed),
                ],
                &[appdir],
            );
            assert_eq!(cleaned[0], (OsString::from("FOREIGN"), foreign));
            assert_eq!(
                cleaned[1],
                (
                    OsString::from("PATH"),
                    OsString::from_vec(b"/home/\xff/bin".to_vec())
                )
            );
        }

        fn script(path: &Path, body: &str) {
            crate::infra::test_executable::publish_test_executable(
                path,
                format!("#!/bin/sh\n{body}\n"),
                0o755,
            )
            .unwrap();
        }

        /// A fake AppImage mount whose `usr/bin` holds a decoy `xdg-open`, and the user's own
        /// `xdg-open` later on `PATH` that records its argument and environment in `calls`.
        fn fake_session(root: &Path) -> (PathBuf, PathBuf, PathBuf) {
            let appdir = root.join(".mount_X");
            let bundled = appdir.join("usr/bin");
            let user_bin = root.join("user-bin");
            std::fs::create_dir_all(&bundled).unwrap();
            std::fs::create_dir_all(&user_bin).unwrap();
            let calls = root.join("calls.log");
            let log = calls.display();
            script(
                &bundled.join("xdg-open"),
                &format!("echo bundled >> '{log}'"),
            );
            script(
                &user_bin.join("xdg-open"),
                &format!("{{ echo \"user $*\"; env; }} >> '{log}'"),
            );
            (appdir, user_bin, calls)
        }

        #[test]
        fn the_users_opener_runs_with_the_cleaned_environment_never_the_bundled_one() {
            let root = tempfile::tempdir().unwrap();
            let (appdir, user_bin, calls) = fake_session(root.path());
            let session = vec![
                (
                    OsString::from("PATH"),
                    OsString::from(format!(
                        "{}/usr/bin:{}:/usr/bin:/bin",
                        appdir.display(),
                        user_bin.display()
                    )),
                ),
                (
                    OsString::from("LD_LIBRARY_PATH"),
                    OsString::from(format!("{}/usr/lib/", appdir.display())),
                ),
                (OsString::from("GDK_BACKEND"), OsString::from("x11")),
                (OsString::from("APPDIR"), appdir.clone().into_os_string()),
                (OsString::from("CHESSRIDDLE_KEPT"), OsString::from("yes")),
            ];
            // A variable only this test process has: the opener must not inherit it either.
            assert!(std::env::var_os("CARGO_MANIFEST_DIR").is_some());
            let outcome = open_with(
                OsStr::new("https://example.invalid/sign-in"),
                session,
                &[&appdir],
            );
            assert_eq!(outcome.unwrap(), CleanOpen::Started);

            // `setsid --fork` returns before the opener has run; give it a moment.
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
            let recorded = loop {
                let recorded = std::fs::read_to_string(&calls).unwrap_or_default();
                if recorded.contains("CHESSRIDDLE_KEPT=yes") || std::time::Instant::now() > deadline
                {
                    break recorded;
                }
                std::thread::sleep(std::time::Duration::from_millis(20));
            };
            assert!(
                recorded.starts_with("user https://example.invalid/sign-in\n"),
                "{recorded}"
            );
            assert!(!recorded.contains("bundled"), "{recorded}");
            assert!(
                !recorded.contains(&appdir.display().to_string()),
                "{recorded}"
            );
            assert!(!recorded.contains("GDK_BACKEND"), "{recorded}");
            assert!(!recorded.contains("LD_LIBRARY_PATH"), "{recorded}");
            assert!(!recorded.contains("CARGO_MANIFEST_DIR"), "{recorded}");
            assert!(recorded.contains("CHESSRIDDLE_KEPT=yes"), "{recorded}");
        }

        /// Opens a link through [`open_from`], as an AppImage run or not (`appimage_run`), in a
        /// [`fake_session`] whose `PATH` is the AppImage's `usr/bin`, then `user_path`. Returns the result and how often the plugin was asked.
        fn open_in_session(
            appimage_run: bool,
            appdir: &Path,
            user_path: &str,
        ) -> (Result<(), tauri_plugin_opener::Error>, usize) {
            let session = vec![
                (
                    OsString::from("PATH"),
                    OsString::from(format!("{}/usr/bin:{user_path}", appdir.display())),
                ),
                (OsString::from("APPDIR"), appdir.as_os_str().to_os_string()),
            ];
            let mut plugin_calls = 0;
            let result = open_from(
                appimage_run.then_some(appdir),
                session,
                OsStr::new("https://example.invalid/"),
                || {
                    plugin_calls += 1;
                    Ok(())
                },
            );
            (result, plugin_calls)
        }

        #[test]
        fn an_appimage_run_opens_without_the_plugin() {
            let root = tempfile::tempdir().unwrap();
            let (appdir, user_bin, calls) = fake_session(root.path());
            let user_path = format!("{}:/usr/bin:/bin", user_bin.display());
            let (result, plugin_calls) = open_in_session(true, &appdir, &user_path);
            result.unwrap();
            assert_eq!(plugin_calls, 0);
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
            while !calls.exists() && std::time::Instant::now() < deadline {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            assert!(calls.exists(), "the user's opener never ran");
        }

        #[test]
        fn outside_an_appimage_run_the_plugin_opens() {
            let root = tempfile::tempdir().unwrap();
            let (appdir, user_bin, calls) = fake_session(root.path());
            let user_path = format!("{}:/usr/bin:/bin", user_bin.display());
            let (result, plugin_calls) = open_in_session(false, &appdir, &user_path);
            result.unwrap();
            assert_eq!(plugin_calls, 1);
            assert!(!calls.exists());
        }

        #[test]
        fn without_setsid_on_the_users_path_the_plugin_opens() {
            let root = tempfile::tempdir().unwrap();
            let (appdir, user_bin, calls) = fake_session(root.path());
            let (result, plugin_calls) =
                open_in_session(true, &appdir, &user_bin.display().to_string());
            result.unwrap();
            assert_eq!(plugin_calls, 1);
            assert!(!calls.exists());
        }

        #[test]
        fn a_setsid_that_cannot_fork_leaves_the_opening_to_the_plugin() {
            let root = tempfile::tempdir().unwrap();
            let (appdir, user_bin, calls) = fake_session(root.path());
            // BusyBox: `setsid: unrecognized option '--fork'`, exit 1.
            script(&user_bin.join("setsid"), "exit 1");
            let (result, plugin_calls) =
                open_in_session(true, &appdir, &user_bin.display().to_string());
            result.unwrap();
            assert_eq!(plugin_calls, 1);
            assert!(!calls.exists());
        }

        #[test]
        fn without_any_opener_the_opening_fails() {
            let root = tempfile::tempdir().unwrap();
            let (appdir, _, calls) = fake_session(root.path());
            let bare = root.path().join("bare");
            std::fs::create_dir(&bare).unwrap();
            script(&bare.join("setsid"), "exit 0");
            let (result, plugin_calls) =
                open_in_session(true, &appdir, &bare.display().to_string());
            assert!(
                matches!(
                    result,
                    Err(tauri_plugin_opener::Error::Io(ref error))
                        if error.kind() == io::ErrorKind::NotFound
                ),
                "{result:?}"
            );
            assert_eq!(plugin_calls, 0);
            assert!(!calls.exists());
        }
    }
}

#[cfg(test)]
mod boundary {
    /// Every link and path Studio hands to the desktop goes through this module, so an AppImage
    /// never passes its own environment to the user's browser or file manager.
    #[test]
    fn no_other_file_calls_the_opener_plugin() {
        fn visit(directory: &std::path::Path, offenders: &mut Vec<String>) {
            for entry in std::fs::read_dir(directory).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    visit(&path, offenders);
                } else if path.extension().is_some_and(|extension| extension == "rs")
                    && !path.ends_with("infra/system_open.rs")
                {
                    let source = std::fs::read_to_string(&path).unwrap();
                    // Calling the plugin needs its trait, a glob import of it, or its free
                    // functions; a comment naming one of them does not count.
                    let calls_plugin = source
                        .lines()
                        .filter(|line| !line.trim_start().starts_with("//"))
                        .any(|line| {
                            line.contains("OpenerExt")
                                || line.contains("tauri_plugin_opener::*")
                                || line.contains("tauri_plugin_opener::open_")
                        });
                    if calls_plugin {
                        offenders.push(path.display().to_string());
                    }
                }
            }
        }
        let mut offenders = Vec::new();
        visit(
            &std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
            &mut offenders,
        );
        assert!(
            offenders.is_empty(),
            "open through infra::system_open: {offenders:?}"
        );
    }
}
