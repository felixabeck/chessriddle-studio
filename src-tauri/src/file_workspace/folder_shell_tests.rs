use super::*;

struct RecordingPicker {
    directory: Option<PathBuf>,
}

impl FolderPickerStart for RecordingPicker {
    fn with_start_directory(self, path: PathBuf) -> Self {
        Self {
            directory: Some(path),
        }
    }
}

#[test]
fn folder_picker_start_seeds_the_dialog_builder() {
    let start = PathBuf::from("/tmp/current-folder");
    let seeded =
        apply_folder_picker_start(RecordingPicker { directory: None }, Some(start.clone()));
    assert_eq!(seeded.directory.as_deref(), Some(start.as_path()));
    let unseeded = apply_folder_picker_start(RecordingPicker { directory: None }, None);
    assert_eq!(unseeded.directory, None);
}

#[test]
fn seed_folder_picker_reaches_set_directory_from_resolver() {
    let directory = tempfile::tempdir().unwrap();
    let authority = SharedPathAuthority::installed(
        PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap(),
    );
    let app = tauri::test::mock_app();
    let start = PathBuf::from("/tmp/current-folder");
    let seeded = seed_folder_picker(
        RecordingPicker { directory: None },
        &authority,
        app.handle(),
        None,
        |_, _| Some(start.clone()),
    );
    assert_eq!(seeded.directory.as_deref(), Some(start.as_path()));
    let unseeded = seed_folder_picker(
        RecordingPicker { directory: None },
        &authority,
        app.handle(),
        None,
        |_, _| None,
    );
    assert_eq!(unseeded.directory, None);
}

#[test]
fn open_resolved_folder_redacts_opener_path_and_logs_native_cause() {
    let fixture_path = PathBuf::from("/private/engine-root");
    let cause = format!("opener rejected private path {}", fixture_path.display());
    let capture = crate::error::LogCaptureScope::start();
    let error = open_resolved_folder(&fixture_path, |path| {
        assert_eq!(path, fixture_path.as_path());
        Err(tauri_plugin_opener::Error::Io(std::io::Error::other(
            cause.clone(),
        )))
    })
    .unwrap_err();
    let payload = serde_json::to_value(&error).unwrap();
    assert!(!payload.to_string().contains(&cause));
    assert!(!payload
        .to_string()
        .contains(&fixture_path.display().to_string()));
    assert_eq!(payload["category"], "platform");
    assert!(matches!(&error, Error::TauriOpener(_)));
    assert!(error.diagnostic().contains(&cause));
    assert!(capture
        .messages()
        .iter()
        .any(|message| message.contains(&cause)));
}

#[test]
fn file_folder_status_and_open_cover_leaf_and_failure() {
    use crate::error::RootFailure;
    use crate::infra::path_authority::PathAuthority;

    let directory = tempfile::tempdir().unwrap();
    let selected = directory.path().join("MyPGN");
    std::fs::create_dir(&selected).unwrap();
    let authority = SharedPathAuthority::installed(
        PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap(),
    );
    let issued = issue_file_workspace_blocking(&authority, selected.clone()).unwrap();
    let no_home = || Err(Error::Conflict("unexpected home lookup".into()));
    let no_app = || Err(Error::Conflict("unexpected app-data lookup".into()));
    let lookups = DefaultDirLookups::new(&no_home, &no_app);
    let status = get_file_folder_status_blocking(&authority, &issued.handle, &lookups).unwrap();
    assert_eq!(status.display_name, "MyPGN");
    assert!(!status.is_default);
    assert_eq!(status.root_failure, None);

    let capture = crate::error::LogCaptureScope::start();
    let cause = format!("opener rejected private path {}", selected.display());
    let error = open_file_workspace_blocking(&authority, &issued.handle, |path| {
        assert_eq!(
            path,
            crate::infra::path_authority::native_shell_path(
                &std::fs::canonicalize(&selected).unwrap()
            )
            .as_path()
        );
        Err(tauri_plugin_opener::Error::Io(std::io::Error::other(
            cause.clone(),
        )))
    })
    .unwrap_err();
    let payload = serde_json::to_value(&error).unwrap();
    assert!(!payload.to_string().contains(&cause));
    assert!(!payload
        .to_string()
        .contains(&selected.display().to_string()));
    assert!(matches!(&error, Error::TauriOpener(_)));
    assert!(error.diagnostic().contains(&cause));
    assert!(capture
        .messages()
        .iter()
        .any(|message| message.contains(&cause)));

    std::fs::remove_dir(&selected).unwrap();
    let missing = get_file_folder_status_blocking(&authority, &issued.handle, &lookups).unwrap();
    assert_eq!(missing.display_name, "MyPGN");
    assert!(!missing.is_default);
    assert_eq!(missing.root_failure, Some(RootFailure::Missing));
}

#[test]
fn root_failure_default_pgn_non_directory_is_unusable() {
    use crate::error::RootFailure;
    use crate::infra::path_authority::HomeDir;
    let directory = tempfile::tempdir().unwrap();
    let (authority, home_path, app_path) = idle_default_parents(&directory);
    std::fs::create_dir(home_path.join("ChessRiddle Studio")).unwrap();
    std::fs::write(
        home_path.join("ChessRiddle Studio").join("PGN"),
        b"not a directory",
    )
    .unwrap();
    let home = || Ok(HomeDir::for_test(&home_path, RELEASE_APP_IDENTIFIER));
    let app_data = || Ok(AppDataDir::for_test(&app_path));
    let lookups = DefaultDirLookups::new(&home, &app_data);
    let error = get_default_file_workspace_blocking(&authority, &lookups).unwrap_err();
    assert_eq!(error.root_failure(), Some(RootFailure::Unusable));
    assert_eq!(error.category(), crate::error::ErrorCategory::Io);
    assert_eq!(error.to_string(), "I/O failure");
    assert_eq!(
        error.diagnostic(),
        "I/O failure: app-owned default root is not a directory"
    );
}

#[test]
fn two_default_pgn_seeds_reuse_one_path_ref() {
    use crate::infra::path_authority::HomeDir;
    let directory = tempfile::tempdir().unwrap();
    let (authority, home_path, app_path) = idle_default_parents(&directory);
    let home = || Ok(HomeDir::for_test(&home_path, RELEASE_APP_IDENTIFIER));
    let app_data = || Ok(AppDataDir::for_test(&app_path));
    let lookups = DefaultDirLookups::new(&home, &app_data);
    let first = get_default_file_workspace_blocking(&authority, &lookups).unwrap();
    let second = get_default_file_workspace_blocking(&authority, &lookups).unwrap();
    assert_eq!(first.handle, second.handle);
    assert_eq!(first.display_name, "PGN");
    assert_eq!(second.display_name, "PGN");
    let status = get_file_folder_status_blocking(&authority, &first.handle, &lookups).unwrap();
    assert_eq!(status.display_name, "PGN");
    assert!(status.is_default);
    assert!(home_path.join("ChessRiddle Studio").join("PGN").is_dir());
    assert!(!app_path.join("db").exists());
}

#[test]
fn file_folder_open_path_follows_identity_checked_resolution() {
    let directory = tempfile::tempdir().unwrap();
    let selected = directory.path().join("MyPGN");
    std::fs::create_dir(&selected).unwrap();
    let authority = SharedPathAuthority::installed(
        PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap(),
    );
    let issued = issue_file_workspace_blocking(&authority, selected.clone()).unwrap();
    let custom = authority
        .with_mut(|authority| authority.file_folder_open_path(&issued.handle).ok())
        .unwrap();
    assert_eq!(
        custom.as_deref(),
        Some(canonical_shell_path(&selected).as_path())
    );

    #[cfg(unix)]
    {
        let displaced = selected.with_file_name("MyPGN-displaced");
        std::fs::rename(&selected, &displaced).unwrap();
        assert_eq!(
            authority
                .with_mut(|authority| authority.file_folder_open_path(&issued.handle).ok())
                .unwrap(),
            None
        );
        std::fs::create_dir(&selected).unwrap();
        assert_eq!(
            authority
                .with_mut(|authority| authority.file_folder_open_path(&issued.handle).ok())
                .unwrap(),
            None
        );
    }
}
