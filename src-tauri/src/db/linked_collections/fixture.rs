//! A temporary Library with its linked collections, for the tests of both crates.

use super::*;
use crate::{
    file_workspace::{WorkspaceFileContent, WorkspaceMetadata},
    infra::{
        fs,
        path_authority::{PathAuthority, PathClass},
    },
};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};

pub struct Fixture {
    // Declared first: fields drop in order, so the pools close before the directory goes.
    pub repositories: RetireOnDrop,
    pub directory: tempfile::TempDir,
    pub state: AppState,
    pub workspace: FileWorkspaceHandle,
    pub service: Arc<CollectionService>,
}

/// `app()` leaves a fixture's state in a Tauri mock app, which never drops it, and one test
/// builds hundreds of fixtures: their repositories retire their idle pools when the fixture
/// drops (f-20261205-01). Names the state's repository and each one `restart` built without
/// keeping them: a restart drops the service's previous repository, as the app does.
pub struct RetireOnDrop(Vec<std::sync::Weak<DatabaseRepository>>);

impl Drop for RetireOnDrop {
    fn drop(&mut self) {
        for repository in self.0.iter().filter_map(std::sync::Weak::upgrade) {
            repository.retire_idle_entries_for_test();
        }
    }
}

pub fn game(id: Option<&str>, moves: &str, note: &str) -> String {
    format!("[Event \"Collection fixture\"]\n[Site \"https://www.chess.com\"]\n[Date \"2026.10.01\"]\n[UTCTime \"12:00:00\"]\n[White \"Player\"]\n[Black \"Opponent\"]\n[Result \"1-0\"]\n{}[Custom \"keep this tag\"]\n\n1. {moves} {{{note}}} 1-0\n\n", id.map(|id| format!("[Link \"https://www.chess.com/game/live/{id}\"]\n")).unwrap_or_default())
}

pub(super) fn grant_and_promote_library(
    authority: &mut PathAuthority,
    path: &Path,
    display: &str,
) -> FileWorkspaceHandle {
    let grant = authority
        .grant_dialog_operations(
            path,
            display,
            PathClass::BoundedDialogGrant,
            vec![PathOperation::ReadPgn, PathOperation::WritePgn],
            Duration::from_secs(60),
            4,
        )
        .unwrap();
    FileWorkspaceHandle::new(
        authority
            .promote_dialog(
                &grant,
                PathClass::PersistentCustomRoot,
                display,
                vec![PathOperation::ReadPgn, PathOperation::WritePgn],
            )
            .unwrap()
            .id,
    )
}

impl Default for Fixture {
    fn default() -> Self {
        Self::new()
    }
}

impl Fixture {
    pub fn set_batch_preparation_fault(&self, enabled: bool) {
        *self.service.batch_preparation_injector.lock().unwrap() = enabled.then(|| {
            Arc::new(fs::ParentSyncFault("chunk preparation parent sync"))
                as Arc<dyn fs::AtomicWriterInjector + Send + Sync>
        });
    }

    pub fn trash(&self, file: &FileWorkspaceHandle) {
        let _trash_item = crate::file_workspace::trash_entry(
            &self.state.pgn_path_authority,
            &self.state.workspace_mutation,
            &self.workspace,
            file,
            &CancellationToken::new(),
        )
        .unwrap();
    }

    pub fn rename(&self, file: &FileWorkspaceHandle, name: &str) -> Result<(), Error> {
        crate::file_workspace::rename_workspace_file_blocking(
            self.workspace.clone(),
            file.clone(),
            name.into(),
            WorkspaceMetadata {
                file_type: WorkspaceFileType::Game,
                tags: vec![],
            },
            &self.state.pgn_path_authority,
            &self.state.workspace_mutation,
            &CancellationToken::new(),
        )
    }

    /// The folder `name` directly in the Library, created when it is missing.
    pub fn folder(&self, name: &str) -> FileWorkspaceHandle {
        crate::file_workspace::ensure_workspace_folder_blocking(
            &self.workspace,
            name,
            &self.state.pgn_path_authority,
            &self.state.workspace_mutation,
            &CancellationToken::new(),
        )
        .unwrap()
    }

    pub fn restore(&self, file: &FileWorkspaceHandle) {
        crate::file_workspace::restore_entry(
            &self.state.pgn_path_authority,
            &self.state.workspace_mutation,
            &self.workspace,
            file,
            &CancellationToken::new(),
        )
        .unwrap();
    }

    pub fn new() -> Self {
        let directory = tempfile::tempdir().unwrap();
        let workspace_path = directory.path().join("library");
        std::fs::create_dir(&workspace_path).unwrap();
        let mut authority =
            PathAuthority::open(directory.path().join("authority.json"), vec![]).unwrap();
        let workspace = grant_and_promote_library(&mut authority, &workspace_path, "Library");
        let state = AppState::default();
        state.pgn_path_authority.install(authority).unwrap();
        let root = authority::ensure_app_owned_default_dir(
            &AppDataDir::for_test(&directory.path().join("app")),
            AppOwnedDefaultRoot::Collections,
        )
        .unwrap();
        let service = CollectionService::open(
            root,
            Arc::clone(&state.workspace_mutation),
            Arc::clone(&state.database_repository),
            Arc::clone(&state.search_cache),
            state.pgn_repository.clone(),
        );
        state
            .pgn_path_authority
            .install_collections(service)
            .unwrap();
        let service = state.pgn_path_authority.collections().unwrap().unwrap();
        Self {
            repositories: RetireOnDrop(vec![Arc::downgrade(&state.database_repository)]),
            directory,
            state,
            workspace,
            service,
        }
    }

    pub fn create(
        &self,
        name: &str,
        body: &str,
        purpose: WorkspaceFileType,
    ) -> FileWorkspaceHandle {
        crate::file_workspace::create_workspace_file_blocking(
            self.workspace.clone(),
            self.workspace.clone(),
            name.into(),
            WorkspaceMetadata {
                file_type: purpose,
                tags: vec!["preserved".into()],
            },
            WorkspaceFileContent::Text { pgn: body.into() },
            &self.state.pgn_path_authority,
            &self.state.workspace_mutation,
            &self.state.pgn_repository,
            &CancellationToken::new(),
        )
        .unwrap()
        .handle
    }

    pub fn list(&self) -> Vec<CollectionDescriptor> {
        let token = CancellationToken::new();
        self.service
            .reconcile(&self.state.pgn_path_authority, &self.workspace, &token)
            .unwrap()
    }

    pub fn registered_ids(&self) -> Vec<String> {
        CollectionService::state(&mut self.service.lock(&CancellationToken::new()).unwrap())
            .unwrap()
            .records
            .iter()
            .map(|record| record.id.to_string())
            .collect()
    }

    pub fn path(&self, name: &str) -> PathBuf {
        self.directory
            .path()
            .join("library")
            .join(format!("{name}.pgn"))
    }

    /// The folder new account collections are created in.
    pub fn account_folder(&self) -> PathBuf {
        self.directory
            .path()
            .join("library")
            .join(ACCOUNT_COLLECTION_FOLDER)
    }

    /// An account file by name inside the account folder.
    pub fn account_path(&self, name: &str) -> PathBuf {
        self.account_folder().join(format!("{name}.pgn"))
    }

    /// Where a creation intent puts its file: inside its folder, or at the top for an intent
    /// without one.
    pub fn creation_path(&self, creation: &CreationIntent) -> PathBuf {
        creation_directory(&self.directory.path().join("library"), creation)
            .join(crate::file_workspace::pgn_name(&creation.name).unwrap())
    }

    pub fn rows(&self, collection: &CollectionDescriptor) -> Vec<NormalizedGame> {
        get_games_blocking(
            &self.state.pgn_path_authority,
            &self.state.database_repository,
            collection.database.clone().unwrap(),
            GameQuery::new(),
            &CancellationToken::new(),
        )
        .unwrap()
        .data
    }

    pub fn version_history(&self) -> Arc<crate::version_history::store::VersionStore> {
        self.state
            .pgn_repository
            .open_test_version_history(&self.directory.path().join("app"))
    }

    pub fn restart(&mut self) {
        self.state
            .pgn_path_authority
            .install(
                PathAuthority::open(self.directory.path().join("authority.json"), vec![]).unwrap(),
            )
            .unwrap();
        let root = authority::ensure_app_owned_default_dir(
            &AppDataDir::for_test(&self.directory.path().join("app")),
            AppOwnedDefaultRoot::Collections,
        )
        .unwrap();
        let repository = Arc::new(DatabaseRepository::default());
        self.repositories.0.push(Arc::downgrade(&repository));
        self.state
            .pgn_path_authority
            .install_collections(CollectionService::open(
                root,
                Arc::clone(&self.state.workspace_mutation),
                repository,
                Arc::clone(&self.state.search_cache),
                PgnRepository::default(),
            ))
            .unwrap();
        self.service = self
            .state
            .pgn_path_authority
            .collections()
            .unwrap()
            .unwrap();
    }

    pub fn account(&self, id: &str, provider: &str) {
        let mut guard = self.service.lock(&CancellationToken::new()).unwrap();
        let mut registry = CollectionService::state(&mut guard).unwrap().clone();
        registry
            .records
            .iter_mut()
            .find(|record| record.id.to_string() == id)
            .unwrap()
            .account = Some(AccountIdentity {
            provider: provider.into(),
            account: "player".into(),
        });
        self.service.save(&mut guard, registry).unwrap();
    }

    pub fn set_coverage_cursor(&self, id: &str, cursor: i64) {
        let mut guard = self.service.lock(&CancellationToken::new()).unwrap();
        let mut registry = CollectionService::state(&mut guard).unwrap().clone();
        registry
            .records
            .iter_mut()
            .find(|record| record.id.to_string() == id)
            .unwrap()
            .coverage_cursor_ms = Some(cursor);
        self.service.save(&mut guard, registry).unwrap();
    }

    pub fn download_destination(&self) -> authority::PathRef {
        let root = self
            .service
            .root
            .ensure_child(OsStr::new("batches"))
            .unwrap();
        self.state
            .pgn_path_authority
            .with_mut(|authority| authority.collection_batch_destination(&root))
            .unwrap()
            .unwrap()
    }

    pub fn reference(&self, name: &str, body: &str) -> DatabaseHandle {
        let path = self.directory.path().join(format!("{name}.db3"));
        File::create(&path).unwrap();
        let handle = DatabaseHandle::new(
            self.state
                .pgn_path_authority
                .with_mut(|authority| {
                    authority.get_or_create_persistent_file(
                        &path,
                        name,
                        vec![
                            PathOperation::DatabaseRead,
                            PathOperation::DatabaseMutate,
                            PathOperation::DatabaseExport,
                            PathOperation::DatabaseCreate,
                        ],
                    )
                })
                .unwrap()
                .unwrap()
                .id,
        );
        let source = self.create(&format!("import-{name}"), body, WorkspaceFileType::Other);
        convert_pgn_blocking(
            &self.state.pgn_path_authority,
            &self.state.database_repository,
            &self.state.search_cache,
            vec![source],
            handle.clone(),
            None,
            self.app().handle().clone(),
            name.into(),
            None,
            format!("import-{name}"),
            &CancellationToken::new(),
        )
        .unwrap();
        handle
    }

    pub fn app(&self) -> tauri::App<tauri::test::MockRuntime> {
        use tauri::Manager;
        let app = tauri::test::mock_app();
        app.manage(self.state.clone());
        tauri_specta::Builder::<tauri::test::MockRuntime>::new()
            .events(tauri_specta::collect_events!(
                crate::progress::ProgressEvent,
                super::super::ConvertProgress
            ))
            .mount_events(&app);
        app
    }

    /// Links `database` to a new PGN file, which retires the database.
    pub fn link(&self, database: DatabaseHandle) -> CollectionDescriptor {
        let intent = self.migration(database, None, MigrationChoice::Database);
        self.service
            .migrate(
                &self.state.pgn_path_authority,
                &self.state.workspace_mutation,
                intent,
                &CancellationToken::new(),
            )
            .unwrap()
    }

    pub fn migration(
        &self,
        database: DatabaseHandle,
        source: Option<FileWorkspaceHandle>,
        choice: MigrationChoice,
    ) -> MigrationIntent {
        let token = CancellationToken::new();
        let target = resolve_database(
            &self.state.pgn_path_authority,
            &database,
            PathOperation::DatabaseRead,
        )
        .unwrap();
        let identity = self
            .state
            .database_repository
            .database_identity(&target)
            .unwrap();
        let source_revision = source.as_ref().map(|file| {
            self.state
                .pgn_path_authority
                .with_mut(|authority| {
                    authority
                        .resolve(file.path_ref(), PathOperation::ReadPgn, &[])
                        .unwrap()
                        .pgn_snapshot()
                        .map(|snapshot| pgn::revision_string(&snapshot))
                })
                .unwrap()
                .unwrap()
        });
        let intent = MigrationIntent {
            id: Uuid::new_v4(),
            workspace: self.workspace.clone(),
            database,
            database_identity: target.identity(),
            database_revision: identity.data_revision,
            source,
            source_revision,
            choice,
            account: Some(AccountIdentity {
                provider: "chesscom".into(),
                account: "player".into(),
            }),
            destination_name: "migrated".into(),
            archive_identity: None,
            archive_ready: false,
            source_archive_identity: None,
            export_identity: None,
            destination: None,
            destination_identity: None,
            collection: None,
            original_collection: None,
        };
        self.service.update_intent(intent.clone(), &token).unwrap();
        intent
    }
}

/// The directory below `library` a creation intent puts its file in.
pub(super) fn creation_directory(library: &Path, creation: &CreationIntent) -> PathBuf {
    match &creation.folder {
        Some(folder) => library.join(folder),
        None => library.to_path_buf(),
    }
}
