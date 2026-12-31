//! Every section of the authority either touches no file, names the files it touches, or is one of the
//! pinned exceptions. A section that hangs holds the lock for all paths (f-20261222-81).
use crate::infra::blocking::source_scan::{
    ascii_ident, attribute_lines_before, call_argument_list, enclosing_function,
    for_each_production_region, is_test_cfg_attribute,
};
use std::collections::BTreeMap;

/// Methods of `PathAuthority` that touch no stored or picked path. Those that save write the
/// registry in application data.
const TOUCH_NO_PATH: &[&str] = &[
    "abandon_download_artifact",
    "active_image_issuances",
    "active_root_id_for_kind",
    "cancel_folder_switch_grant",
    "clear_catalog_session_use",
    "commit_directory_listing",
    "database_set_grant_name",
    "download_destination_is_known",
    "download_operations",
    "drop_entries_replaced_by_created_file",
    "drop_swept_entries",
    "engine_launch_root",
    "engine_refs",
    "ensure_pgn_not_trashed",
    "entry_matches_identity",
    "has_persistent_id",
    "has_unresolved_journal",
    "is_versionable_pgn",
    "live_handle_for_practice_storage_key",
    "mark_unresolved_journal",
    "pgn_entries_at",
    "photo_sweep_snapshot",
    "practice_storage_key",
    "prepare_folder_move",
    "quiesce_engine_root",
    "rebase_workspace_entries",
    "rebind_workspace_entry",
    "release_completion_resources",
    "remove_journal_file",
    "restore_workspace_records",
    "retain_completion_resources",
    "revoke_dialog",
    "seal_engine_attachments",
    "storage_key_paths",
    "write_journal_file",
];

/// Functions that get the authority from a section and touch no path with it.
const HELPERS_THAT_TOUCH_NO_PATH: &[&str] = &["remap_practice_inventory_handles"];

/// File-system calls a section must not make itself.
const DIRECT_FILE_CALLS: &[&str] = &[
    "fs::",
    "File::",
    "ensure_app_owned_default_dir(",
    "opened_file_identity(",
    "resolve_visible_default_dir(",
];

/// In Studio's own folders or the home folder, without which Studio does not run.
const OWN_FOLDER: &str = "own folder";
/// The files were changed just before. A refusal would leave the registry behind them.
const AFTER_WORK: &str = "after work on the same files";
/// Entries without an answer are skipped.
const SKIPS_SILENT: &str = "skips silent entries";

/// Every use of `with_paths_unasked`: file, function, number and reason.
const UNASKED: &[(&str, &str, usize, &str)] = &[
    ("db/linked_collections.rs", "ensure_cache", 1, OWN_FOLDER),
    ("db/linked_collections.rs", "internal_file", 1, OWN_FOLDER),
    (
        "db/linked_collections/accounts.rs",
        "prepare_account_collection",
        1,
        OWN_FOLDER,
    ),
    (
        "endgame/mod.rs",
        "issue_endgame_table_download_destination",
        1,
        OWN_FOLDER,
    ),
    (
        "file_workspace.rs",
        "get_default_file_workspace_blocking",
        1,
        OWN_FOLDER,
    ),
    (
        "file_workspace/trash.rs",
        "remove_trash_blocking",
        2,
        AFTER_WORK,
    ),
    (
        "file_workspace/trash.rs",
        "remove_trash_bucket",
        1,
        AFTER_WORK,
    ),
    (
        "file_workspace/trash.rs",
        "remove_workspace_target",
        1,
        AFTER_WORK,
    ),
    (
        "infra/path_authority/folder_switch.rs",
        "execute_folder_move_blocking",
        2,
        AFTER_WORK,
    ),
    (
        "infra/path_authority/artifacts.rs",
        "activate_download_artifact_runtime",
        2,
        AFTER_WORK,
    ),
    ("main.rs", "reconcile_engine_attachments", 1, OWN_FOLDER),
    (
        "startup_owners.rs",
        "reconcile_startup_path_owners_core",
        1,
        SKIPS_SILENT,
    ),
    ("main.rs", "shutdown_engine_attachments", 1, OWN_FOLDER),
    ("speech/mod.rs", "helper_launch", 1, OWN_FOLDER),
    ("speech/mod.rs", "speech_install", 1, OWN_FOLDER),
    (
        "workspace_commands.rs",
        "execute_quiesced_folder_move",
        1,
        SKIPS_SILENT,
    ),
    (
        "workspace_commands.rs",
        "issue_engine_image_blocking",
        1,
        OWN_FOLDER,
    ),
];

/// The name of the function around `at`, `None` for a function that only tests have.
fn production_function(source: &str, at: usize) -> Option<String> {
    let (start, name) = enclosing_function(source, at).expect("a section is in a function");
    (!attribute_lines_before(source, start)
        .iter()
        .any(|attribute| is_test_cfg_attribute(attribute)))
    .then_some(name)
}

/// What a `with_mut` section does with files although it names none.
fn touches(section: &str) -> Vec<String> {
    let mut found: Vec<String> = DIRECT_FILE_CALLS
        .iter()
        .filter(|call| section.contains(*call))
        .map(|call| (*call).to_owned())
        .collect();
    let closure = section.find('|').expect("a section is a closure");
    let (name, body) = section[closure + 1..].split_once('|').unwrap();
    let name = name.split(':').next().unwrap().trim();
    if name == "_" {
        return found;
    }
    for (at, _) in body.match_indices(name) {
        let bytes = body.as_bytes();
        let end = at + name.len();
        if at > 0 && (ascii_ident(bytes[at - 1]) || bytes[at - 1] == b'.')
            || bytes.get(end).is_some_and(|byte| ascii_ident(*byte))
        {
            continue;
        }
        let rest = body[end..].trim_start();
        if let Some(call) = rest.strip_prefix('.') {
            let method: String = call
                .trim_start()
                .chars()
                .take_while(|character| character.is_ascii_alphanumeric() || *character == '_')
                .collect();
            if !TOUCH_NO_PATH.contains(&method.as_str()) {
                found.push(method);
            }
        } else {
            let before = body[..at].trim_end().trim_end_matches("&mut").trim_end();
            let helper = before.strip_suffix('(').and_then(|callee| {
                callee
                    .rsplit(|c: char| !c.is_alphanumeric() && c != '_')
                    .next()
            });
            if !helper.is_some_and(|helper| HELPERS_THAT_TOUCH_NO_PATH.contains(&helper)) {
                found.push(format!("{}..{name}", helper.unwrap_or_default()));
            }
        }
    }
    found
}

#[test]
fn sections_that_touch_files_name_them() {
    let mut offending = Vec::new();
    let mut unasked: BTreeMap<(String, String), usize> = BTreeMap::new();
    let mut sections = 0;
    for_each_production_region(|key, production, source| {
        if key == "infra/path_authority/shared.rs" {
            return;
        }
        for call in [".with_mut(", ".with_mut_cancellable("] {
            for (at, _) in source.match_indices(call) {
                let Some(function) = production_function(production, at) else {
                    continue;
                };
                sections += 1;
                let touched = touches(call_argument_list(&source[at..], call));
                if !touched.is_empty() {
                    offending.push(format!("{key} {function}: {}", touched.join(", ")));
                }
            }
        }
        for (at, _) in source.match_indices(".with_paths_unasked(") {
            if let Some(function) = production_function(production, at) {
                *unasked.entry((key.to_owned(), function)).or_default() += 1;
            }
        }
    });
    assert!(sections > 20, "the scan found only {sections} sections");
    assert!(
        offending.is_empty(),
        "these sections touch files without naming them; use with_paths:\n{}",
        offending.join("\n")
    );
    let pinned: BTreeMap<_, _> = UNASKED
        .iter()
        .map(|(file, function, count, _)| (((*file).to_owned(), (*function).to_owned()), *count))
        .collect();
    assert_eq!(unasked, pinned);
}

#[test]
fn a_section_that_touches_a_file_is_found() {
    for section in [
        "|authority| authority.resolve(id, operation, &[])",
        "|auth| { auth.has_persistent_id(id); auth.workspace_root(root, operation) }",
        "|authority| inspect(authority, &file)",
        "|authority| { std::fs::metadata(path); authority.has_persistent_id(id) }",
        "&cancellation, |authority| authority\n    .capability_directory(root, operation)",
    ] {
        assert!(!touches(section).is_empty(), "{section}");
    }
    for section in [
        "|authority| authority.practice_storage_key(id)",
        "|authority: &mut PathAuthority| remap_practice_inventory_handles(authority, inventory)",
        "|_| ()",
    ] {
        assert!(touches(section).is_empty(), "{section}");
    }
}
