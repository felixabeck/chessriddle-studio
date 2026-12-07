//! Pure reconcile planner for Studio Library sync (S-4).

use crate::library_sync::{
    scan::ScannedCandidate,
    state::{SyncBase, SyncSource, SyncState},
    wire::{LibraryFileKind, LibraryPrecondition, StudioLibraryFile},
    LibrarySyncHandle, ABSENCE_DELETE_THRESHOLD,
};
use std::collections::HashMap;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum SyncAction {
    Delete {
        studio_file_id: String,
    },
    Put {
        studio_file_id: String,
        handle: LibrarySyncHandle,
        name: String,
        kind: LibraryFileKind,
        precondition: LibraryPrecondition,
    },
    /// The website has a newer version and the local item is unchanged since the base.
    Pull {
        studio_file_id: String,
        server_version: u32,
    },
}

/// A decision that needs no request: both sides already agree, or only the user can decide.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum SyncDecision {
    /// Both sides hold the same bytes: record them as the new base.
    AdoptBase {
        studio_file_id: String,
        base: SyncBase,
    },
    /// Both sides changed since the base (or an entry without a base differs).
    Conflict {
        studio_file_id: String,
        server_version: u32,
        local_sha256: String,
    },
    /// The website has a newer version, but it cannot serve content (older website).
    PullUnavailable { studio_file_id: String },
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct ReconcilePlan {
    pub actions: Vec<SyncAction>,
    pub decisions: Vec<SyncDecision>,
}

/// Whether files whose current bytes the website already rejected are uploaded again.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum RejectedUploadPolicy {
    /// Automatic runs: a memoised file-intrinsic rejection holds until the bytes change.
    Skip,
    /// An explicit "Sync now": the website may accept the same bytes now, so retry them once.
    Retry,
}

/// The server row changed since the base: a new version, or (both known) other bytes. The hash
/// catches a row deleted and re-created at version 1.
pub(crate) fn server_changed(base: &SyncBase, server: &StudioLibraryFile) -> bool {
    server.version != base.server_version
        || matches!(
            (base.server_sha256.as_deref(), server.content_sha256.as_deref()),
            (Some(agreed), Some(current)) if agreed != current
        )
}

/// The base an upload or a download records: the server half from the server row, the local half
/// from the local item as scanned.
pub(crate) fn base_from(
    server: &StudioLibraryFile,
    local_sha256: &str,
    candidate: &ScannedCandidate,
) -> SyncBase {
    SyncBase {
        server_version: server.version,
        server_sha256: server.content_sha256.clone(),
        local_sha256: local_sha256.to_owned(),
        local_name: candidate.normalized_name.clone(),
        local_kind: candidate.kind,
    }
}

/// Computes the ordered reconcile actions and the request-free decisions:
/// 1. Deletes first (deselected entries once; absent entries only after
///    [`ABSENCE_DELETE_THRESHOLD`] consecutive complete scans at least one scan interval apart).
///    Never deletes on an unavailable folder, never deletes absent entries on an incomplete scan
///    for their source, never deletes an id not in `state`, and never deletes a row again that
///    another device re-created after this device removed it on deselection.
/// 2. Pulls in path order: the website changed and the local item did not.
/// 3. Creates in path order (selected, readable, within caps, not deferred, and not
///    memoised-rejected).
/// 4. Replaces in path order: the local item changed and the website did not.
///
/// Both sides changed → a conflict decision, no request. A local item without a hash (deferred,
/// unreadable, over a cap) gets no decision. Under [`RejectedUploadPolicy::Retry`] the
/// memoised-rejected exclusion is lifted for uploads.
#[allow(clippy::too_many_arguments)]
pub(crate) fn plan_reconcile(
    candidates: &[ScannedCandidate],
    matched_ids: &[Option<String>],
    state: &SyncState,
    server_files: &[StudioLibraryFile],
    files_complete: bool,
    databases_complete: bool,
    folder_available: bool,
    rejected_uploads: RejectedUploadPolicy,
    content_download: bool,
) -> ReconcilePlan {
    if !folder_available {
        return ReconcilePlan::default();
    }

    let server_by_id: HashMap<&str, &StudioLibraryFile> = server_files
        .iter()
        .map(|file| (file.studio_file_id.as_str(), file))
        .collect();

    let mut plan = ReconcilePlan::default();

    // 1. Deletes first.
    for (id, entry) in &state.entries {
        if !server_by_id.contains_key(id.as_str()) || entry.removed_by_deselect {
            continue;
        }
        let source_complete = match entry.source {
            SyncSource::File => files_complete,
            SyncSource::Database => databases_complete,
        };
        let delete_deselected = !entry.selected;
        let delete_absent = source_complete && entry.missed_scans >= ABSENCE_DELETE_THRESHOLD;
        if delete_deselected || delete_absent {
            plan.actions.push(SyncAction::Delete {
                studio_file_id: id.clone(),
            });
        }
    }

    let mut pulls = Vec::new();
    let mut creates = Vec::new();
    let mut replaces = Vec::new();

    for (candidate, maybe_id) in candidates.iter().zip(matched_ids.iter()) {
        let Some(id) = maybe_id.as_ref() else {
            continue;
        };
        let Some(entry) = state.entries.get(id) else {
            continue;
        };
        if !entry.selected
            || candidate.oversized
            || candidate.unreadable
            || candidate.too_many_games
            || candidate.empty
            || candidate.invalid_pgn
            || candidate.deferred
        {
            continue;
        }
        let Some(sha) = candidate.content_sha256.as_ref() else {
            continue;
        };
        let memoised_rejection = rejected_uploads == RejectedUploadPolicy::Skip
            && entry
                .last_rejection
                .as_ref()
                .is_some_and(|rej| rej.content_sha256 == *sha && rej.code.is_file_intrinsic());
        let Some(server_file) = server_by_id.get(id.as_str()) else {
            if !memoised_rejection {
                creates.push(SyncAction::Put {
                    studio_file_id: id.clone(),
                    handle: candidate.handle.clone(),
                    name: candidate.normalized_name.clone(),
                    kind: candidate.kind,
                    precondition: LibraryPrecondition::Create,
                });
            }
            continue;
        };
        let same_bytes = server_file.content_sha256.as_deref() == Some(sha.as_str());
        let Some(base) = entry.base.as_ref() else {
            // State written by an older Studio, or a row adopted/created without a recorded base.
            if same_bytes {
                plan.decisions.push(SyncDecision::AdoptBase {
                    studio_file_id: id.clone(),
                    // The agreed name and kind are the website's: this device sent them last.
                    base: SyncBase {
                        server_version: server_file.version,
                        server_sha256: server_file.content_sha256.clone(),
                        local_sha256: sha.clone(),
                        local_name: server_file.name.clone(),
                        local_kind: server_file.kind,
                    },
                });
            } else {
                plan.decisions.push(SyncDecision::Conflict {
                    studio_file_id: id.clone(),
                    server_version: server_file.version,
                    local_sha256: sha.clone(),
                });
            }
            continue;
        };
        let bytes_changed = *sha != base.local_sha256;
        let name_changed = candidate.normalized_name != base.local_name;
        let kind_changed = candidate.kind != base.local_kind;
        if !server_changed(base, server_file) {
            if (bytes_changed || name_changed || kind_changed) && !memoised_rejection {
                replaces.push(SyncAction::Put {
                    studio_file_id: id.clone(),
                    handle: candidate.handle.clone(),
                    // A name or kind changed on another device stays unless it changed here.
                    name: if name_changed {
                        candidate.normalized_name.clone()
                    } else {
                        server_file.name.clone()
                    },
                    kind: if kind_changed {
                        candidate.kind
                    } else {
                        server_file.kind
                    },
                    precondition: LibraryPrecondition::Replace(server_file.version),
                });
            }
            continue;
        }
        if !bytes_changed {
            if content_download {
                pulls.push(SyncAction::Pull {
                    studio_file_id: id.clone(),
                    server_version: server_file.version,
                });
            } else {
                plan.decisions.push(SyncDecision::PullUnavailable {
                    studio_file_id: id.clone(),
                });
            }
        } else if same_bytes {
            plan.decisions.push(SyncDecision::AdoptBase {
                studio_file_id: id.clone(),
                base: base_from(server_file, sha, candidate),
            });
        } else {
            plan.decisions.push(SyncDecision::Conflict {
                studio_file_id: id.clone(),
                server_version: server_file.version,
                local_sha256: sha.clone(),
            });
        }
    }

    plan.actions.extend(pulls);
    plan.actions.extend(creates);
    plan.actions.extend(replaces);
    plan
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        infra::path_authority::{FileWorkspaceHandle, PathRef},
        library_sync::{
            scan::normalize_library_name,
            state::{FileRejection, SyncEntry, SyncSource},
            wire::LibraryRejectionCode,
        },
    };
    use std::ffi::OsString;

    fn make_cand(handle: &str, name: &str, kind: LibraryFileKind, sha: &str) -> ScannedCandidate {
        ScannedCandidate {
            source: SyncSource::File,
            handle: LibrarySyncHandle::File(FileWorkspaceHandle::new(PathRef {
                id: handle.to_owned(),
            })),
            locator: vec![OsString::from(name)],
            name: name.to_owned(),
            normalized_name: normalize_library_name(name),
            folder_label: String::new(),
            kind,
            revision: Some("r1".into()),
            content_sha256: Some(sha.to_owned()),
            oversized: false,
            unreadable: false,
            too_many_games: false,
            empty: false,
            invalid_pgn: false,
            deferred: false,
        }
    }

    fn make_entry(name: &str, selected: bool, missed_scans: u32) -> SyncEntry {
        SyncEntry {
            source: SyncSource::File,
            locator: vec![OsString::from(name)],
            handle: None,
            selected,
            last_content_sha256: None,
            missed_scans,
            last_rejection: None,
            base: None,
            removed_by_deselect: false,
        }
    }

    #[test]
    fn planner_orders_deletes_then_creates_in_path_order_then_replaces() {
        let mut state = SyncState::off();
        state
            .entries
            .insert("id-del".into(), make_entry("del.pgn", false, 0));
        state
            .entries
            .insert("id-abs".into(), make_entry("abs.pgn", true, 2));
        state
            .entries
            .insert("id-c1".into(), make_entry("a.pgn", true, 0));
        state
            .entries
            .insert("id-c2".into(), make_entry("b.pgn", true, 0));
        let mut renamed = make_entry("c.pgn", true, 0);
        // Synced as "old-name"; renamed here since, website unchanged.
        renamed.base = Some(SyncBase {
            server_version: 3,
            server_sha256: Some("sha-c".into()),
            local_sha256: "sha-c".into(),
            local_name: "old-name".into(),
            local_kind: LibraryFileKind::Games,
        });
        state.entries.insert("id-rep".into(), renamed);
        state
            .entries
            .insert("id-same".into(), make_entry("d.pgn", true, 0));

        let server = vec![
            StudioLibraryFile {
                studio_file_id: "id-del".into(),
                name: "del".into(),
                kind: LibraryFileKind::Games,
                version: 1,
                content_sha256: Some("s".into()),
                source: None,
            },
            StudioLibraryFile {
                studio_file_id: "id-abs".into(),
                name: "abs".into(),
                kind: LibraryFileKind::Games,
                version: 1,
                content_sha256: Some("s".into()),
                source: None,
            },
            StudioLibraryFile {
                studio_file_id: "id-unmanaged".into(),
                name: "other-machine".into(),
                kind: LibraryFileKind::Games,
                version: 1,
                content_sha256: Some("s".into()),
                source: None,
            },
            StudioLibraryFile {
                studio_file_id: "id-rep".into(),
                name: "old-name".into(),
                kind: LibraryFileKind::Games,
                version: 3,
                content_sha256: Some("sha-c".into()),
                source: None,
            },
            StudioLibraryFile {
                studio_file_id: "id-same".into(),
                name: "d".into(),
                kind: LibraryFileKind::Games,
                version: 2,
                content_sha256: Some("sha-d".into()),
                source: None,
            },
        ];

        let candidates = vec![
            make_cand("h1", "a.pgn", LibraryFileKind::Repertoire, "sha-a"),
            make_cand("h2", "b.pgn", LibraryFileKind::Games, "sha-b"),
            make_cand("h3", "c.pgn", LibraryFileKind::Games, "sha-c"),
            make_cand("h4", "d.pgn", LibraryFileKind::Games, "sha-d"),
        ];
        let ids = vec![
            Some("id-c1".into()),
            Some("id-c2".into()),
            Some("id-rep".into()),
            Some("id-same".into()),
        ];

        let actions = plan_reconcile(
            &candidates,
            &ids,
            &state,
            &server,
            true,
            true,
            true,
            RejectedUploadPolicy::Skip,
            true,
        )
        .actions;
        assert_eq!(actions.len(), 5);
        assert_eq!(
            actions[0],
            SyncAction::Delete {
                studio_file_id: "id-abs".into()
            }
        );
        assert_eq!(
            actions[1],
            SyncAction::Delete {
                studio_file_id: "id-del".into()
            }
        );
        assert!(matches!(
            &actions[2],
            SyncAction::Put {
                studio_file_id,
                precondition: LibraryPrecondition::Create,
                ..
            } if studio_file_id == "id-c1"
        ));
        assert!(matches!(
            &actions[3],
            SyncAction::Put {
                studio_file_id,
                precondition: LibraryPrecondition::Create,
                ..
            } if studio_file_id == "id-c2"
        ));
        assert!(matches!(
            &actions[4],
            SyncAction::Put {
                studio_file_id,
                precondition: LibraryPrecondition::Replace(3),
                ..
            } if studio_file_id == "id-rep"
        ));
    }

    #[test]
    fn memoised_intrinsic_rejection_skips_upload_until_bytes_change() {
        let mut state = SyncState::off();
        let mut entry = make_entry("bad.pgn", true, 0);
        entry.last_rejection = Some(FileRejection {
            content_sha256: "sha-bad".into(),
            code: LibraryRejectionCode::InvalidPgn,
            game_number: Some(2),
            problem: None,
            header: None,
        });
        state.entries.insert("id-bad".into(), entry);

        let same_bytes = vec![make_cand(
            "h1",
            "bad.pgn",
            LibraryFileKind::Games,
            "sha-bad",
        )];
        let ids = vec![Some("id-bad".into())];
        assert!(plan_reconcile(
            &same_bytes,
            &ids,
            &state,
            &[],
            true,
            true,
            true,
            RejectedUploadPolicy::Skip,
            true,
        )
        .actions
        .is_empty());

        let new_bytes = vec![make_cand(
            "h1",
            "bad.pgn",
            LibraryFileKind::Games,
            "sha-fixed",
        )];
        assert_eq!(
            plan_reconcile(
                &new_bytes,
                &ids,
                &state,
                &[],
                true,
                true,
                true,
                RejectedUploadPolicy::Skip,
                true,
            )
            .actions
            .len(),
            1
        );
    }

    #[test]
    fn sync_now_retries_a_memoised_intrinsic_rejection_with_unchanged_bytes() {
        let mut state = SyncState::off();
        let mut entry = make_entry("bad.pgn", true, 0);
        entry.last_rejection = Some(FileRejection {
            content_sha256: "sha-bad".into(),
            code: LibraryRejectionCode::InvalidPgn,
            game_number: Some(2),
            problem: None,
            header: None,
        });
        state.entries.insert("id-bad".into(), entry);
        let same_bytes = vec![make_cand(
            "h1",
            "bad.pgn",
            LibraryFileKind::Games,
            "sha-bad",
        )];
        let ids = vec![Some("id-bad".into())];
        assert_eq!(
            plan_reconcile(
                &same_bytes,
                &ids,
                &state,
                &[],
                true,
                true,
                true,
                RejectedUploadPolicy::Retry,
                true,
            )
            .actions
            .len(),
            1
        );
    }

    #[test]
    fn non_intrinsic_rejection_is_retried() {
        let mut state = SyncState::off();
        let mut entry = make_entry("ok.pgn", true, 0);
        entry.last_rejection = Some(FileRejection {
            content_sha256: "sha-ok".into(),
            code: LibraryRejectionCode::AccountFileLimit,
            game_number: None,
            problem: None,
            header: None,
        });
        state.entries.insert("id-ok".into(), entry);
        let candidates = vec![make_cand("h1", "ok.pgn", LibraryFileKind::Games, "sha-ok")];
        let ids = vec![Some("id-ok".into())];
        assert_eq!(
            plan_reconcile(
                &candidates,
                &ids,
                &state,
                &[],
                true,
                true,
                true,
                RejectedUploadPolicy::Skip,
                true,
            )
            .actions
            .len(),
            1
        );
    }

    #[test]
    fn unavailable_folder_or_incomplete_scan_blocks_absence_delete() {
        let mut state = SyncState::off();
        state
            .entries
            .insert("id-abs".into(), make_entry("abs.pgn", true, 2));
        let server = vec![StudioLibraryFile {
            studio_file_id: "id-abs".into(),
            name: "abs".into(),
            kind: LibraryFileKind::Games,
            version: 1,
            content_sha256: Some("s".into()),
            source: None,
        }];
        assert!(plan_reconcile(
            &[],
            &[],
            &state,
            &server,
            true,
            true,
            false,
            RejectedUploadPolicy::Skip,
            true,
        )
        .actions
        .is_empty());
        assert!(plan_reconcile(
            &[],
            &[],
            &state,
            &server,
            false,
            true,
            true,
            RejectedUploadPolicy::Skip,
            true,
        )
        .actions
        .is_empty());
    }

    fn based_entry(name: &str, base: SyncBase) -> SyncEntry {
        let mut entry = make_entry(name, true, 0);
        entry.base = Some(base);
        entry
    }

    fn base(version: u32, server_sha: &str, local_sha: &str, name: &str) -> SyncBase {
        SyncBase {
            server_version: version,
            server_sha256: Some(server_sha.into()),
            local_sha256: local_sha.into(),
            local_name: name.into(),
            local_kind: LibraryFileKind::Games,
        }
    }

    fn row(version: u32, sha: &str, name: &str) -> StudioLibraryFile {
        StudioLibraryFile {
            studio_file_id: "id-x".into(),
            name: name.into(),
            kind: LibraryFileKind::Games,
            version,
            content_sha256: Some(sha.into()),
            source: None,
        }
    }

    fn plan_one(entry: SyncEntry, local_sha: &str, server: StudioLibraryFile) -> ReconcilePlan {
        let mut state = SyncState::off();
        state.entries.insert("id-x".into(), entry);
        let candidates = vec![make_cand("h", "x.pgn", LibraryFileKind::Games, local_sha)];
        plan_reconcile(
            &candidates,
            &[Some("id-x".into())],
            &state,
            &[server],
            true,
            true,
            true,
            RejectedUploadPolicy::Skip,
            true,
        )
    }

    #[test]
    fn three_way_table_decides_each_combination() {
        let agreed = base(2, "s1", "l1", "x");
        // Neither changed.
        let plan = plan_one(
            based_entry("x.pgn", agreed.clone()),
            "l1",
            row(2, "s1", "x"),
        );
        assert!(plan.actions.is_empty() && plan.decisions.is_empty());
        // Only local changed: replace pinned to the listed version.
        let plan = plan_one(
            based_entry("x.pgn", agreed.clone()),
            "l2",
            row(2, "s1", "x"),
        );
        assert!(matches!(
            &plan.actions[..],
            [SyncAction::Put {
                precondition: LibraryPrecondition::Replace(2),
                ..
            }]
        ));
        // Only the website changed: pull.
        let plan = plan_one(
            based_entry("x.pgn", agreed.clone()),
            "l1",
            row(3, "s2", "x"),
        );
        assert!(matches!(
            &plan.actions[..],
            [SyncAction::Pull {
                server_version: 3,
                ..
            }]
        ));
        // Both changed to the same bytes: adopt.
        let plan = plan_one(
            based_entry("x.pgn", agreed.clone()),
            "same",
            row(3, "same", "x"),
        );
        assert!(plan.actions.is_empty());
        assert!(matches!(
            &plan.decisions[..],
            [SyncDecision::AdoptBase { .. }]
        ));
        // Both changed differently: conflict, no request.
        let plan = plan_one(
            based_entry("x.pgn", agreed.clone()),
            "l2",
            row(3, "s2", "x"),
        );
        assert!(plan.actions.is_empty());
        assert!(matches!(
            &plan.decisions[..],
            [SyncDecision::Conflict {
                server_version: 3,
                ..
            }]
        ));
        // A row deleted and re-created at version 1 with other bytes counts as changed.
        let recreated = base(1, "s1", "l1", "x");
        let plan = plan_one(based_entry("x.pgn", recreated), "l1", row(1, "other", "x"));
        assert!(matches!(&plan.actions[..], [SyncAction::Pull { .. }]));
    }

    #[test]
    fn entries_without_a_base_adopt_equal_bytes_and_otherwise_ask() {
        let plan = plan_one(
            make_entry("x.pgn", true, 0),
            "same",
            row(4, "same", "Old name"),
        );
        let [SyncDecision::AdoptBase { base, .. }] = &plan.decisions[..] else {
            panic!("{plan:?}");
        };
        // The agreed name is the website's: a rename made here since is uploaded next.
        assert_eq!(base.local_name, "Old name");
        let plan = plan_one(make_entry("x.pgn", true, 0), "mine", row(4, "theirs", "x"));
        assert!(plan.actions.is_empty());
        assert!(matches!(
            &plan.decisions[..],
            [SyncDecision::Conflict { .. }]
        ));
    }

    #[test]
    fn a_rename_elsewhere_is_kept_and_a_rename_here_is_sent() {
        // Website renamed by another device (version moved, bytes the same as agreed): no
        // request, and an upload of local bytes would keep the website's name.
        let agreed = base(2, "s1", "l1", "x");
        let plan = plan_one(
            based_entry("x.pgn", agreed.clone()),
            "l2",
            row(2, "s1", "Theirs"),
        );
        let [SyncAction::Put { name, .. }] = &plan.actions[..] else {
            panic!("{plan:?}");
        };
        assert_eq!(name, "Theirs");
        let mut renamed_here = agreed;
        renamed_here.local_name = "old".into();
        let plan = plan_one(
            based_entry("x.pgn", renamed_here),
            "l1",
            row(2, "s1", "Theirs"),
        );
        let [SyncAction::Put { name, .. }] = &plan.actions[..] else {
            panic!("{plan:?}");
        };
        assert_eq!(name, "x");
    }

    #[test]
    fn a_memoised_rejection_does_not_hide_a_website_change_and_downloads_need_the_website() {
        let mut entry = based_entry("x.pgn", base(2, "s1", "l1", "x"));
        entry.last_rejection = Some(FileRejection {
            content_sha256: "bad".into(),
            code: LibraryRejectionCode::InvalidPgn,
            game_number: None,
            problem: None,
            header: None,
        });
        let plan = plan_one(entry, "bad", row(3, "s2", "x"));
        assert!(matches!(
            &plan.decisions[..],
            [SyncDecision::Conflict { .. }]
        ));

        let mut state = SyncState::off();
        state.entries.insert(
            "id-x".into(),
            based_entry("x.pgn", base(2, "s1", "l1", "x")),
        );
        let plan = plan_reconcile(
            &[make_cand("h", "x.pgn", LibraryFileKind::Games, "l1")],
            &[Some("id-x".into())],
            &state,
            &[row(3, "s2", "x")],
            true,
            true,
            true,
            RejectedUploadPolicy::Skip,
            false,
        );
        assert!(plan.actions.is_empty());
        assert!(matches!(
            &plan.decisions[..],
            [SyncDecision::PullUnavailable { .. }]
        ));
    }

    #[test]
    fn a_deselected_entry_deletes_once() {
        let mut state = SyncState::off();
        let mut entry = make_entry("x.pgn", false, 0);
        state.entries.insert("id-x".into(), entry.clone());
        let server = [row(1, "s", "x")];
        let plan = plan_reconcile(
            &[],
            &[],
            &state,
            &server,
            true,
            true,
            true,
            RejectedUploadPolicy::Skip,
            true,
        );
        assert!(matches!(&plan.actions[..], [SyncAction::Delete { .. }]));
        entry.removed_by_deselect = true;
        state.entries.insert("id-x".into(), entry);
        let plan = plan_reconcile(
            &[],
            &[],
            &state,
            &server,
            true,
            true,
            true,
            RejectedUploadPolicy::Skip,
            true,
        );
        assert!(plan.actions.is_empty());
    }

    #[test]
    fn an_item_without_a_local_hash_is_neither_pulled_nor_a_conflict() {
        // A database the scan could not read this time (busy) has no hash yet.
        let mut state = SyncState::off();
        state.entries.insert(
            "id-x".into(),
            based_entry("x.pgn", base(1, "s1", "l1", "x")),
        );
        let mut candidate = make_cand("h", "x.pgn", LibraryFileKind::Games, "unused");
        candidate.content_sha256 = None;
        candidate.deferred = true;
        let plan = plan_reconcile(
            &[candidate],
            &[Some("id-x".into())],
            &state,
            &[row(2, "s2", "x")],
            true,
            true,
            true,
            RejectedUploadPolicy::Skip,
            true,
        );
        assert!(plan.actions.is_empty(), "{:?}", plan.actions);
        assert!(plan.decisions.is_empty(), "{:?}", plan.decisions);
    }
}
