//! A drive on which Linux makes up the inodes: every mount gives every file another one.
use super::portable_tests::{authority_at, TestClock};
use super::*;
use crate::infra::volume_numbers::is_stand_in;
use crate::infra::volume_numbers::test_support::{
    replug, start_on_fat, start_with_volume, ScopedNumbers,
};
use std::os::unix::fs::MetadataExt;

/// Longer than the step in which FAT stores a creation time.
const CREATION_STEP: Duration = Duration::from_millis(20);

const STICK: &str = "uuid:A258-B308";

struct Drive {
    dir: tempfile::TempDir,
    device: u64,
    numbers: Option<ScopedNumbers>,
}

impl Drive {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        for folder in ["library", "databases/club", "engines"] {
            fs::create_dir_all(dir.path().join(folder)).unwrap();
        }
        for file in [
            "library/games.pgn",
            "databases/games.db3",
            "databases/club/league.db3",
            "engines/engine",
        ] {
            fs::write(dir.path().join(file), b"content").unwrap();
        }
        std::thread::sleep(CREATION_STEP);
        let device = fs::metadata(dir.path()).unwrap().dev();
        let numbers = Some(start_on_fat(dir.path(), device, STICK, "first"));
        Self {
            dir,
            device,
            numbers,
        }
    }

    fn path(&self, relative: &str) -> PathBuf {
        self.dir.path().join(relative)
    }

    fn open(&self) -> PathAuthority {
        authority_at(
            self.path("registry.json"),
            vec![],
            Arc::new(TestClock::new(0)),
            2,
        )
        .unwrap()
    }

    /// Runs `mount` with the drive mounted as another filesystem.
    fn remount(&mut self, mount: impl FnOnce(&Path, u64) -> Option<ScopedNumbers>) {
        self.numbers = None;
        self.numbers = mount(self.dir.path(), self.device);
    }

    fn replace(&self, relative: &str) {
        // The filesystem below the tests may give the inode of a deleted file to the next one.
        let new = self.path("new");
        fs::write(&new, b"content").unwrap();
        fs::rename(&new, self.path(relative)).unwrap();
    }

    fn registry(&self) -> String {
        fs::read_to_string(self.path("registry.json")).unwrap()
    }
}

struct Entries {
    library: FileWorkspaceHandle,
    databases: DatabaseRootHandle,
    engines: EngineRootHandle,
    pgn: PathRef,
    database: PathRef,
    engine: PathRef,
}

impl Entries {
    fn register(drive: &Drive, authority: &mut PathAuthority) -> Self {
        let mut file = |relative: &str, purpose| {
            authority
                .get_or_create_persistent_file(
                    &drive.path(relative),
                    "File",
                    canonical_operations(purpose),
                )
                .unwrap()
                .id
        };
        let pgn = file("library/games.pgn", EntryPurpose::PgnFile);
        let database = file("databases/games.db3", EntryPurpose::DatabaseFile);
        let engine = file("engines/engine", EntryPurpose::EngineExecutable);
        Self {
            library: authority
                .get_or_create_file_workspace_root(&drive.path("library"), "Library", None)
                .unwrap(),
            databases: authority
                .get_or_create_database_root(&drive.path("databases"), "Databases", None)
                .unwrap(),
            engines: authority
                .get_or_create_engine_root(&drive.path("engines"), "Engines", None)
                .unwrap(),
            pgn,
            database,
            engine,
        }
    }

    /// The stored paths `authority` refuses, each for the changed object.
    fn refused(&self, authority: &mut PathAuthority) -> Vec<&'static str> {
        [
            (self.library.path_ref(), PathOperation::ReadPgn, "library"),
            (
                self.databases.path_ref(),
                PathOperation::DatabaseRead,
                "databases",
            ),
            (
                self.engines.path_ref(),
                PathOperation::EngineInstall,
                "engines",
            ),
            (&self.pgn, PathOperation::ReadPgn, "pgn"),
            (&self.database, PathOperation::DatabaseRead, "database"),
            (&self.engine, PathOperation::EngineBinaryInspect, "engine"),
        ]
        .into_iter()
        .filter_map(|(id, operation, name)| {
            let error = authority.resolve(id, operation, &[]).err()?.to_string();
            assert!(error.contains("its object changed"), "{name}: {error}");
            Some(name)
        })
        .collect()
    }
}

fn registered() -> (Drive, PathAuthority, Entries) {
    let drive = Drive::new();
    let mut authority = drive.open();
    let entries = Entries::register(&drive, &mut authority);
    (drive, authority, entries)
}

const NONE: [&str; 0] = [];

#[test]
fn entries_resolve_after_every_restart() {
    let (drive, authority, entries) = registered();
    drop(authority);
    for start in ["second", "third"] {
        replug(start);
        let mut authority = drive.open();
        for entry in authority.persistent.values() {
            assert_eq!(entry.availability, PathAvailability::Available);
        }
        assert_eq!(entries.refused(&mut authority), NONE);
    }
}

#[test]
fn entries_resolve_each_time_the_drive_is_plugged_in_during_a_run() {
    let (_drive, mut authority, entries) = registered();
    for mount in ["second", "third"] {
        replug(mount);
        assert_eq!(entries.refused(&mut authority), NONE);
    }
}

#[test]
fn a_replaced_file_is_refused() {
    let (drive, authority, entries) = registered();
    drop(authority);
    drive.replace("library/games.pgn");
    // Another file moved to the stored path keeps its own creation time.
    fs::write(drive.path("engines/other"), b"content").unwrap();
    fs::rename(drive.path("engines/other"), drive.path("engines/engine")).unwrap();
    let refused = ["pgn", "engine"];
    // In the same mount, and after the next one.
    assert_eq!(entries.refused(&mut drive.open()), refused);
    replug("second");
    assert_eq!(entries.refused(&mut drive.open()), refused);
}

/// Linux sets the creation time of an exFAT folder anew when a file inside it is renamed, so a
/// folder is recognised by its path. The files in it are not.
#[test]
fn a_folder_that_was_created_again_is_accepted_and_its_new_files_are_not() {
    let (drive, authority, entries) = registered();
    drop(authority);
    for (folder, file) in [("databases", "games.db3"), ("engines", "engine")] {
        fs::rename(drive.path(folder), drive.path("moved")).unwrap();
        fs::create_dir(drive.path(folder)).unwrap();
        if folder == "engines" {
            fs::write(drive.path(folder).join(file), b"content").unwrap();
        } else {
            fs::rename(
                drive.path("moved").join(file),
                drive.path(folder).join(file),
            )
            .unwrap();
        }
        fs::remove_dir_all(drive.path("moved")).unwrap();
    }
    replug("second");
    assert_eq!(entries.refused(&mut drive.open()), ["engine"]);
}

#[test]
fn a_file_is_never_taken_for_a_folder_or_the_other_way_round() {
    let (drive, authority, entries) = registered();
    drop(authority);
    fs::remove_dir_all(drive.path("engines")).unwrap();
    fs::write(drive.path("engines"), b"content").unwrap();
    fs::remove_file(drive.path("library/games.pgn")).unwrap();
    fs::create_dir(drive.path("library/games.pgn")).unwrap();
    replug("second");
    let authority = drive.open();
    for id in [entries.engines.path_ref(), &entries.pgn] {
        assert_eq!(
            authority.persistent[&id.id].availability,
            PathAvailability::Unavailable
        );
    }
}

#[test]
fn a_folder_replaced_by_a_link_to_the_same_files_is_refused() {
    let (drive, authority, entries) = registered();
    drop(authority);
    fs::rename(drive.path("engines"), drive.path("moved")).unwrap();
    std::os::unix::fs::symlink(drive.path("moved"), drive.path("engines")).unwrap();
    replug("second");
    let authority = drive.open();
    let entry = &authority.persistent[&entries.engine.id];
    assert_eq!(entry.availability, PathAvailability::Unavailable);
    assert_eq!(
        entry.stored.path.to_path().unwrap(),
        drive.path("engines/engine")
    );
}

#[test]
fn a_file_without_a_creation_time_is_refused_after_a_restart() {
    let (drive, authority, entries) = registered();
    drop(authority);
    let mut registry: serde_json::Value = serde_json::from_str(&drive.registry()).unwrap();
    let stored = registry["entries"].as_array_mut().unwrap();
    for entry in stored.iter_mut() {
        let entry = entry.as_object_mut().unwrap();
        let is_file = entry["class"] == "persistentFile";
        assert_eq!(entry.contains_key("creation"), is_file, "{entry:?}");
        if entry["id"]["id"] == entries.pgn.id.as_str() {
            entry.remove("creation");
        } else if entry["id"]["id"] == entries.engine.id.as_str() {
            entry["creation"] = "unreadable".into();
        }
    }
    fs::write(drive.path("registry.json"), registry.to_string()).unwrap();
    replug("second");
    assert_eq!(entries.refused(&mut drive.open()), ["pgn", "engine"]);
}

#[test]
fn another_filesystem_gets_no_record_and_no_renewal() {
    let (mut drive, authority, entries) = registered();
    drop(authority);
    // The same numbers and creation times, but the inodes of this filesystem last.
    drive.remount(|app_data, device| Some(start_with_volume(app_data, device, STICK)));
    assert_eq!(entries.refused(&mut drive.open()).len(), 6);

    let mut authority = drive.open();
    let id = authority
        .get_or_create_persistent_file(
            &drive.path("databases/club/league.db3"),
            "League",
            canonical_operations(EntryPurpose::DatabaseFile),
        )
        .unwrap()
        .id;
    let mut stored = authority.persistent[&id.id].stored.clone();
    assert_eq!(stored.creation, None);
    stored.identity.b = 1 << 62;
    assert!(is_stand_in(stored.identity.b));
    let marked = stored.clone();
    creation::record(&mut stored);
    creation::renew(&mut stored);
    assert_eq!(stored, marked);
}

/// The files have the same paths and creation times there.
#[test]
fn another_fat_drive_at_the_same_path_is_refused() {
    let (mut drive, authority, entries) = registered();
    drop(authority);
    drive.remount(|app_data, device| {
        Some(start_on_fat(app_data, device, "uuid:0000-0001", "first"))
    });
    assert_eq!(entries.refused(&mut drive.open()).len(), 6);
}

#[test]
fn a_file_saved_by_studio_resolves_after_a_restart() {
    let (drive, mut authority, entries) = registered();
    let resolved = authority
        .resolve(&entries.pgn, PathOperation::ReadPgn, &[])
        .unwrap();
    let before = resolved.identity().unwrap().pair();
    drop(resolved);
    replug("second");
    drop(
        authority
            .resolve(&entries.pgn, PathOperation::ReadPgn, &[])
            .unwrap(),
    );
    let current = &authority.persistent[&entries.pgn.id].stored.identity;
    let current = (current.a, current.b);
    assert_ne!(current, before);
    drive.replace("library/games.pgn");
    let saved = crate::infra::fs::metadata_identity(
        &fs::symlink_metadata(drive.path("library/games.pgn")).unwrap(),
    );
    authority
        .rebind_pgn_file_after_replace(&entries.pgn, current, saved)
        .unwrap();
    drop(authority);
    replug("third");
    assert_eq!(entries.refused(&mut drive.open()), NONE);
}

/// Each case is the first use of its entry after the drive was plugged in again.
#[test]
fn every_use_of_a_stored_entry_recognises_it() {
    let (drive, mut authority, entries) = registered();
    authority
        .set_active_database_root(&entries.databases)
        .unwrap();
    authority.set_active_engine_root(&entries.engines).unwrap();

    replug("workspace root");
    authority
        .workspace_root(&entries.library, PathOperation::ReadPgn)
        .unwrap();

    replug("persistent entry");
    authority
        .database_file_target(
            &DatabaseHandle::new(entries.database.clone()),
            PathOperation::DatabaseRead,
        )
        .unwrap();

    replug("engine folder sweep");
    let opener = authority.engine_folder_for_sweep().unwrap().unwrap();
    opener().unwrap();

    replug("engine registration");
    let engine = authority
        .register_installed_engine_for_test(&entries.engines, "engine")
        .unwrap();
    assert_eq!(engine.path_ref(), &entries.engine);

    replug("default folder");
    let home = || Err(Error::InvalidInput("no home".into()));
    let app_data = || Ok(AppDataDir::for_test(drive.dir.path()));
    let status = authority
        .engine_folder_status(&DefaultDirLookups::new(&home, &app_data))
        .unwrap();
    assert!(status.is_default);
    assert_eq!(status.root_failure, None);
}

#[test]
fn a_new_listing_keeps_the_handles_and_never_moves_a_storage_key_to_another_file() {
    let (drive, mut authority, entries) = registered();
    let list = |authority: &mut PathAuthority| {
        let listing = authority
            .list_database_children_cancellable(&entries.databases, &CancellationToken::new())
            .unwrap();
        let mut handles: Vec<_> = listing
            .entries
            .iter()
            .map(|entry| (entry.filename.clone(), entry.handle.path_ref().id.clone()))
            .chain(
                listing
                    .folders
                    .iter()
                    .map(|folder| (folder.name.clone(), folder.handle.path_ref().id.clone())),
            )
            .collect();
        handles.sort();
        (handles, listing.folders[0].handle.clone())
    };
    let (first, club) = list(&mut authority);
    assert_eq!(first.len(), 3);
    replug("second");
    assert_eq!(list(&mut authority).0, first);

    authority
        .set_active_database_root(&entries.databases)
        .unwrap();
    replug("folder");
    let (path, identity) = authority.database_folder_location(&club).unwrap();
    assert_eq!(
        identity,
        crate::infra::fs::metadata_identity(&fs::symlink_metadata(path).unwrap())
    );

    replug("folder registration");
    let observed =
        crate::infra::fs::metadata_identity(&fs::metadata(drive.path("databases/club")).unwrap());
    let registered = authority
        .register_database_folder(&drive.path("databases/club"), "club".into(), observed)
        .unwrap();
    assert_eq!(registered, club);

    // The stored file is gone, and a new one stands at another path.
    fs::remove_file(drive.path("databases/games.db3")).unwrap();
    fs::write(drive.path("databases/new.db3"), b"content").unwrap();
    replug("third");
    let (last, _) = list(&mut authority);
    let new = &last.iter().find(|(name, _)| name == "new.db3").unwrap().1;
    assert_eq!(
        practice_storage_key(&authority.persistent[new].stored),
        new,
        "{last:?}"
    );
}

#[test]
fn a_file_deleted_elsewhere_is_absent_after_a_restart() {
    let (drive, authority, entries) = registered();
    drop(authority);
    fs::remove_file(drive.path("library/games.pgn")).unwrap();
    replug("second");
    assert!(drive
        .open()
        .registered_file_is_absent(&entries.pgn, PathOperation::ReadPgn)
        .unwrap());
}

#[test]
fn choosing_the_same_object_again_keeps_its_entry() {
    let (drive, mut authority, entries) = registered();
    replug("file");
    let file = authority
        .get_or_create_persistent_file(
            &drive.path("library/games.pgn"),
            "File",
            canonical_operations(EntryPurpose::PgnFile),
        )
        .unwrap();
    assert_eq!(file.id, entries.pgn);

    replug("folder");
    let library = drive.path("library");
    let root = authority
        .get_or_create_file_workspace_root(&library, "Library", None)
        .unwrap();
    assert_eq!(root, entries.library);

    replug("dialog");
    let operations = canonical_operations(EntryPurpose::PgnWorkspace);
    let grant = authority
        .grant_dialog_operations(
            &library,
            "Library",
            PathClass::BoundedDialogGrant,
            operations.clone(),
            Duration::from_secs(60),
            1,
        )
        .unwrap();
    let promoted = authority
        .promote_dialog(
            &grant,
            PathClass::PersistentCustomRoot,
            "Library",
            operations,
        )
        .unwrap();
    assert_eq!(&promoted.id, entries.library.path_ref());
}

/// Entries of a version that stored the inode itself.
#[test]
fn raw_inodes_are_taken_over_while_they_match() {
    let raw = || {
        let mut drive = Drive::new();
        drive.remount(|app_data, device| Some(start_with_volume(app_data, device, STICK)));
        let mut authority = drive.open();
        let entries = Entries::register(&drive, &mut authority);
        drop(authority);
        assert!(!drive.registry().contains("creation"));
        (drive, entries)
    };
    let fat = |app_data: &Path, device| Some(start_on_fat(app_data, device, STICK, "first"));

    let (mut drive, entries) = raw();
    drive.remount(fat);
    assert_eq!(entries.refused(&mut drive.open()), NONE);
    replug("second");
    assert_eq!(entries.refused(&mut drive.open()), NONE);

    let (mut drive, entries) = raw();
    fs::rename(
        drive.path("library/games.pgn"),
        drive.path("library/kept.pgn"),
    )
    .unwrap();
    fs::write(drive.path("library/games.pgn"), b"content").unwrap();
    // A folder follows its path, with a raw inode that no longer matches as well.
    fs::rename(drive.path("databases"), drive.path("moved")).unwrap();
    fs::create_dir(drive.path("databases")).unwrap();
    fs::rename(
        drive.path("moved/games.db3"),
        drive.path("databases/games.db3"),
    )
    .unwrap();
    drive.remount(fat);
    assert_eq!(entries.refused(&mut drive.open()), ["pgn"]);
}
