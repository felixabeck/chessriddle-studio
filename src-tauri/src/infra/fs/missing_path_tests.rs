use super::is_missing_path;
use std::os::unix::fs::PermissionsExt;

#[test]
fn a_file_that_cannot_be_reached_is_not_missing() {
    // Root searches every directory, so the refusal cannot be staged.
    if unsafe { libc::geteuid() } == 0 {
        return;
    }
    let directory = tempfile::tempdir().unwrap();
    let folder = directory.path().join("folder");
    std::fs::create_dir(&folder).unwrap();
    let file = folder.join("games.pgn");
    std::fs::write(&file, b"*").unwrap();
    std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o000)).unwrap();
    let blocked = is_missing_path(&file);
    std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o700)).unwrap();
    assert!(!blocked);
    assert!(!is_missing_path(&file));
    std::fs::remove_file(&file).unwrap();
    assert!(is_missing_path(&file));
}
