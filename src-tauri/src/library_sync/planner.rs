//! Pure reconcile planner for Studio Library sync (S-4).

use crate::library_sync::{
    scan::ScannedCandidate,
    state::{SentUpload, SyncBase, SyncEntry, SyncSource, SyncState},
    wire::{LibraryFileKind, LibraryPrecondition, StudioLibraryFile, StudioLibraryList},
    LibrarySyncHandle, ABSENCE_DELETE_THRESHOLD,
};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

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

/// Whether an upload the website already rejected is sent again.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum RejectedUploadPolicy {
    /// Automatic runs: a remembered rejection holds until its key changes
    /// ([`crate::library_sync::state::FileRejection::holds`]).
    Skip,
    /// An explicit "Sync now": the website may accept the same upload now, so retry it once.
    Retry,
}

/// Fingerprint of the account's website files, the key an account-capacity rejection is
/// remembered under: removing a row, replacing its content or adding one changes it, so the
/// upload is retried once after the account changed and not otherwise.
pub(crate) fn account_listing_fingerprint(files: &[StudioLibraryFile]) -> String {
    let mut rows: Vec<&StudioLibraryFile> = files.iter().collect();
    rows.sort_by(|a, b| a.studio_file_id.cmp(&b.studio_file_id));
    let mut hasher = Sha256::new();
    for row in rows {
        hasher.update(row.studio_file_id.as_bytes());
        hasher.update([0]);
        hasher.update(row.version.to_be_bytes());
        hasher.update([0]);
        hasher.update(row.content_sha256.as_deref().unwrap_or("").as_bytes());
        hasher.update(b"\n");
    }
    format!("{:x}", hasher.finalize())
}

/// The content of the server row changed since the base. Every upload raises the version, also one
/// that changes only the name or the kind, so it counts only when a hash is missing.
pub(crate) fn server_content_changed(base: &SyncBase, server: &StudioLibraryFile) -> bool {
    match (
        base.server_sha256.as_deref(),
        server.content_sha256.as_deref(),
    ) {
        (Some(agreed), Some(current)) => agreed != current,
        _ => server.version != base.server_version,
    }
}

/// The base recorded when both sides hold the same content without an upload from here. The name
/// and the kind of `previous` stay the agreed ones: a rename made here since was not sent yet.
pub(crate) fn base_from(
    server: &StudioLibraryFile,
    local_sha256: &str,
    candidate: &ScannedCandidate,
    previous: Option<&SyncBase>,
) -> SyncBase {
    let (local_name, local_kind) = previous.map_or_else(
        || (candidate.normalized_name.clone(), candidate.kind),
        |base| (base.local_name.clone(), base.local_kind),
    );
    SyncBase {
        server_version: server.version,
        server_sha256: server.content_sha256.clone(),
        local_sha256: local_sha256.to_owned(),
        local_name,
        local_kind,
    }
}

/// Whether the website row shows that `sent` arrived. When only the name or the kind was new, the
/// same content does not tell: then the row must have the name and the kind that were sent.
pub(crate) fn upload_arrived(
    sent: &SentUpload,
    base: Option<&SyncBase>,
    server: &StudioLibraryFile,
) -> bool {
    let new_content = base.is_none_or(|base| {
        let agreed = base.server_sha256.as_ref().unwrap_or(&base.local_sha256);
        *agreed != sent.content_sha256
    });
    server.content_sha256.as_ref() == Some(&sent.content_sha256)
        && (new_content || (server.name == sent.name && server.kind == sent.kind))
}

/// Settles the uploads whose answer was lost, against a fresh website list: one that arrived
/// becomes the base, so that this device's own upload is not taken for another device's change.
/// Any other is forgotten, because the same content appearing later is another device's.
pub(crate) fn settle_sent_uploads(state: &mut SyncState, server_files: &[StudioLibraryFile]) {
    for (id, entry) in &mut state.entries {
        let Some(sent) = entry.sent.take() else {
            continue;
        };
        let row = server_files.iter().find(|row| {
            row.studio_file_id == *id && upload_arrived(&sent, entry.base.as_ref(), row)
        });
        if let Some(row) = row {
            entry.last_rejection = None;
            entry.agree(SyncBase {
                server_version: row.version,
                server_sha256: row.content_sha256.clone(),
                local_sha256: sent.content_sha256,
                local_name: sent.local_name,
                local_kind: sent.local_kind,
            });
        }
    }
}

/// Notes which ticked items another device removed from the website, against a fresh website list:
/// those are not uploaded again unless the user ticked them here since. An unticked one counts as
/// removed from here.
pub(crate) fn settle_removals(state: &mut SyncState, list: &StudioLibraryList) {
    let listed: HashSet<&str> = list
        .files
        .iter()
        .map(|row| row.studio_file_id.as_str())
        .collect();
    let removed_ids: HashSet<&str> = list
        .removed_studio_file_ids
        .iter()
        .map(String::as_str)
        .collect();
    for (id, entry) in &mut state.entries {
        if listed.contains(id.as_str()) {
            entry.found_on_website();
            continue;
        }
        let removed = removed_ids.contains(id.as_str());
        entry.removed_elsewhere = removed && entry.selected && !entry.upload_again;
        if removed && !entry.selected {
            entry.mark_removed_by_deselect();
        }
    }
}

/// Computes the ordered reconcile actions and the request-free decisions:
/// 1. Deletes first (deselected entries once; absent entries only after
///    [`ABSENCE_DELETE_THRESHOLD`] consecutive complete scans at least one scan interval apart).
///    Never deletes absent entries on an incomplete scan for their source, never deletes an id not
///    in `state`, never deletes a row again that another device re-created after this device
///    removed it on deselection, and never deletes the row of an unanswered name link.
/// 2. Pulls in path order: the website changed and the local item did not.
/// 3. Creates in path order (selected, readable, within caps, not deferred, and not
///    remembered as rejected).
/// 4. Replaces in path order: the local item changed and the website did not.
///
/// An item another device removed from the website ([`settle_removals`]) is not created again.
/// Both sides changed → a conflict decision, no request. A local item without a hash (deferred,
/// unreadable, over a cap) gets no decision. Under [`RejectedUploadPolicy::Retry`] the
/// remembered-rejection exclusion is lifted for uploads.
#[allow(clippy::too_many_arguments)]
pub(crate) fn plan_reconcile(
    candidates: &[ScannedCandidate],
    matched_ids: &[Option<String>],
    state: &SyncState,
    server_files: &[StudioLibraryFile],
    files_complete: bool,
    databases_complete: bool,
    rejected_uploads: RejectedUploadPolicy,
    content_download: bool,
) -> ReconcilePlan {
    let server_by_id: HashMap<&str, &StudioLibraryFile> = server_files
        .iter()
        .map(|file| (file.studio_file_id.as_str(), file))
        .collect();

    let mut plan = ReconcilePlan::default();
    let account_listing = account_listing_fingerprint(server_files);
    // Under `Skip`, an upload the website already rejected for the same key is not sent again.
    let remembered_rejection = |entry: &SyncEntry, sha: &str, name: &str, kind: LibraryFileKind| {
        rejected_uploads == RejectedUploadPolicy::Skip
            && entry
                .last_rejection
                .as_ref()
                .is_some_and(|rejection| rejection.holds(sha, name, kind, &account_listing))
    };

    // 1. Deletes first.
    for (id, entry) in &state.entries {
        if !server_by_id.contains_key(id.as_str()) || entry.removed_by_deselect || entry.name_linked
        {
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
        let Some(server_file) = server_by_id.get(id.as_str()) else {
            if entry.removed_elsewhere {
                continue;
            }
            // The website takes no file without a game: a new one waits for its first game.
            let waits_for_a_game = candidate.without_games && entry.base.is_none();
            if !waits_for_a_game
                && !remembered_rejection(entry, sha, &candidate.normalized_name, candidate.kind)
            {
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
            // State written by an older Studio, a row adopted/created without a recorded base, or
            // an unanswered name link.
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
        if !server_content_changed(base, server_file) {
            // A name or kind changed on another device stays unless it changed here.
            let name = if name_changed {
                &candidate.normalized_name
            } else {
                &server_file.name
            };
            let kind = if kind_changed {
                candidate.kind
            } else {
                server_file.kind
            };
            if (bytes_changed || name_changed || kind_changed)
                && !remembered_rejection(entry, sha, name, kind)
            {
                replaces.push(SyncAction::Put {
                    studio_file_id: id.clone(),
                    handle: candidate.handle.clone(),
                    name: name.clone(),
                    kind,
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
                base: base_from(server_file, sha, candidate, Some(base)),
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
            state::{FileRejection, RejectedRequest, SyncSource},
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
            without_games: false,
            storage_key: None,
        }
    }

    fn make_entry(name: &str, selected: bool, missed_scans: u32) -> SyncEntry {
        SyncEntry {
            missed_scans,
            ..SyncEntry::new(SyncSource::File, vec![OsString::from(name)], selected)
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
            request: None,
            account_listing: None,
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
            request: None,
            account_listing: None,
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
                RejectedUploadPolicy::Retry,
                true,
            )
            .actions
            .len(),
            1
        );
    }

    fn other_row(id: &str, version: u32, sha: &str) -> StudioLibraryFile {
        StudioLibraryFile {
            studio_file_id: id.into(),
            ..row(version, sha, id)
        }
    }

    /// Plans one create for `candidate` (entry `id-new`, no website row) and returns how many
    /// uploads the planner chose.
    fn creates_for(
        rejection: FileRejection,
        candidate: ScannedCandidate,
        server: &[StudioLibraryFile],
        policy: RejectedUploadPolicy,
    ) -> usize {
        let mut state = SyncState::off();
        let mut entry = make_entry("new.pgn", true, 0);
        entry.last_rejection = Some(rejection);
        state.entries.insert("id-new".into(), entry);
        plan_reconcile(
            &[candidate],
            &[Some("id-new".into())],
            &state,
            server,
            true,
            true,
            policy,
            true,
        )
        .actions
        .len()
    }

    #[test]
    fn account_capacity_rejection_holds_until_the_account_listing_or_bytes_change() {
        let server = vec![
            other_row("row-a", 1, "sha-a"),
            other_row("row-b", 2, "sha-b"),
        ];
        let rejection = FileRejection {
            content_sha256: "sha-new".into(),
            code: LibraryRejectionCode::AccountStorageLimit,
            game_number: None,
            problem: None,
            header: None,
            request: Some(RejectedRequest {
                name: "new".into(),
                kind: LibraryFileKind::Games,
            }),
            account_listing: Some(account_listing_fingerprint(&server)),
        };
        let cand = |sha: &str| make_cand("h1", "new.pgn", LibraryFileKind::Games, sha);
        let skip = RejectedUploadPolicy::Skip;

        // Same bytes, same account (rows in another order): not sent again.
        let reordered = vec![server[1].clone(), server[0].clone()];
        assert_eq!(
            creates_for(rejection.clone(), cand("sha-new"), &reordered, skip),
            0
        );
        // A renamed file does not free space either.
        assert_eq!(
            creates_for(
                rejection.clone(),
                make_cand("h1", "renamed.pgn", LibraryFileKind::Games, "sha-new"),
                &server,
                skip
            ),
            0
        );
        // A website row removed, or replaced by other content: retried.
        assert_eq!(
            creates_for(rejection.clone(), cand("sha-new"), &server[..1], skip),
            1
        );
        let replaced = vec![server[0].clone(), other_row("row-b", 3, "sha-b2")];
        assert_eq!(
            creates_for(rejection.clone(), cand("sha-new"), &replaced, skip),
            1
        );
        // Other bytes: retried.
        assert_eq!(
            creates_for(rejection.clone(), cand("sha-edited"), &server, skip),
            1
        );
        // "Sync now": retried.
        assert_eq!(
            creates_for(
                rejection,
                cand("sha-new"),
                &server,
                RejectedUploadPolicy::Retry
            ),
            1
        );
    }

    #[test]
    fn request_rejection_holds_until_the_name_kind_or_bytes_change() {
        let rejection = FileRejection {
            content_sha256: "sha-new".into(),
            code: LibraryRejectionCode::NameInvalid,
            game_number: None,
            problem: None,
            header: None,
            request: Some(RejectedRequest {
                name: normalize_library_name("new.pgn"),
                kind: LibraryFileKind::Games,
            }),
            account_listing: Some(account_listing_fingerprint(&[])),
        };
        let skip = RejectedUploadPolicy::Skip;
        let cand = |name: &str, kind: LibraryFileKind, sha: &str| make_cand("h1", name, kind, sha);

        assert_eq!(
            creates_for(
                rejection.clone(),
                cand("new.pgn", LibraryFileKind::Games, "sha-new"),
                &[],
                skip
            ),
            0
        );
        // The account changing does not make the name acceptable.
        assert_eq!(
            creates_for(
                rejection.clone(),
                cand("new.pgn", LibraryFileKind::Games, "sha-new"),
                &[other_row("row-a", 1, "sha-a")],
                skip
            ),
            0
        );
        assert_eq!(
            creates_for(
                rejection.clone(),
                cand("renamed.pgn", LibraryFileKind::Games, "sha-new"),
                &[],
                skip
            ),
            1
        );
        assert_eq!(
            creates_for(
                rejection.clone(),
                cand("new.pgn", LibraryFileKind::Repertoire, "sha-new"),
                &[],
                skip
            ),
            1
        );
        assert_eq!(
            creates_for(
                rejection,
                cand("new.pgn", LibraryFileKind::Games, "sha-edited"),
                &[],
                skip
            ),
            1
        );
    }

    #[test]
    fn a_remembered_replace_rejection_compares_the_name_the_replace_would_send() {
        // Synced as "old"; renamed here to "new" and the website refused the name. The replace
        // would send the local name, so the rejection holds; the server row is unchanged.
        let mut state = SyncState::off();
        let mut entry = make_entry("new.pgn", true, 0);
        entry.base = Some(SyncBase {
            server_version: 4,
            server_sha256: Some("sha-x".into()),
            local_sha256: "sha-x".into(),
            local_name: "old".into(),
            local_kind: LibraryFileKind::Games,
        });
        entry.last_rejection = Some(FileRejection {
            content_sha256: "sha-x".into(),
            code: LibraryRejectionCode::NameInvalid,
            game_number: None,
            problem: None,
            header: None,
            request: Some(RejectedRequest {
                name: "new".into(),
                kind: LibraryFileKind::Games,
            }),
            account_listing: None,
        });
        state.entries.insert("id-x".into(), entry);
        let server = vec![StudioLibraryFile {
            studio_file_id: "id-x".into(),
            name: "old".into(),
            kind: LibraryFileKind::Games,
            version: 4,
            content_sha256: Some("sha-x".into()),
            source: None,
        }];
        let plan = |name: &str| {
            plan_reconcile(
                &[make_cand("h1", name, LibraryFileKind::Games, "sha-x")],
                &[Some("id-x".into())],
                &state,
                &server,
                true,
                true,
                RejectedUploadPolicy::Skip,
                true,
            )
            .actions
            .len()
        };
        assert_eq!(plan("new.pgn"), 0);
        assert_eq!(plan("newer.pgn"), 1);
    }

    #[test]
    fn a_rejection_without_its_recorded_key_is_retried() {
        let mut state = SyncState::off();
        let mut entry = make_entry("ok.pgn", true, 0);
        entry.last_rejection = Some(FileRejection {
            content_sha256: "sha-ok".into(),
            code: LibraryRejectionCode::AccountFileLimit,
            game_number: None,
            problem: None,
            header: None,
            request: None,
            account_listing: None,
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
                RejectedUploadPolicy::Skip,
                true,
            )
            .actions
            .len(),
            1
        );
    }

    #[test]
    fn an_incomplete_scan_blocks_absence_delete() {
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
            false,
            true,
            RejectedUploadPolicy::Skip,
            true,
        )
        .actions
        .is_empty());
    }

    #[test]
    fn a_file_without_games_is_sent_only_once_it_was_synced_before() {
        let mut candidate = make_cand("h", "Endgames.pgn", LibraryFileKind::Games, "sha-new");
        candidate.without_games = true;
        let ids = vec![Some("id".to_owned())];
        let synced = base(1, "sha-old", "sha-old", "Endgames");
        for policy in [RejectedUploadPolicy::Skip, RejectedUploadPolicy::Retry] {
            for (entry, puts) in [
                (make_entry("Endgames.pgn", true, 0), 0),
                (based_entry("Endgames.pgn", synced.clone()), 1),
            ] {
                let mut state = SyncState::off();
                state.entries.insert("id".into(), entry);
                let candidates = [candidate.clone()];
                let plan = plan_reconcile(&candidates, &ids, &state, &[], true, true, policy, true);
                assert_eq!(plan.actions.len(), puts);
            }
        }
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
        // Website renamed by another device: the version moved, the bytes are the agreed ones.
        let agreed = base(2, "s1", "l1", "x");
        let plan = plan_one(
            based_entry("x.pgn", agreed.clone()),
            "l1",
            row(3, "s1", "Theirs"),
        );
        assert_eq!(plan, ReconcilePlan::default());
        // An upload of local bytes keeps the website's name.
        let plan = plan_one(
            based_entry("x.pgn", agreed.clone()),
            "l2",
            row(3, "s1", "Theirs"),
        );
        let [SyncAction::Put {
            name, precondition, ..
        }] = &plan.actions[..]
        else {
            panic!("{plan:?}");
        };
        assert_eq!(name, "Theirs");
        assert_eq!(*precondition, LibraryPrecondition::Replace(3));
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
    fn without_a_hash_the_version_tells_a_website_change() {
        let agreed = base(2, "s1", "l1", "x");
        let without_hash = |version| StudioLibraryFile {
            content_sha256: None,
            ..row(version, "", "x")
        };
        assert!(!server_content_changed(&agreed, &without_hash(2)));
        assert!(server_content_changed(&agreed, &without_hash(3)));
    }

    #[test]
    fn a_base_without_an_upload_keeps_the_agreed_name_and_kind() {
        let mut agreed = base(2, "s1", "l1", "old");
        agreed.local_kind = LibraryFileKind::Repertoire;
        let plan = plan_one(based_entry("x.pgn", agreed), "same", row(3, "same", "old"));
        let [SyncDecision::AdoptBase { base, .. }] = &plan.decisions[..] else {
            panic!("{plan:?}");
        };
        assert_eq!(base.server_version, 3);
        assert_eq!(base.local_sha256, "same");
        assert_eq!(base.local_name, "old");
        assert_eq!(base.local_kind, LibraryFileKind::Repertoire);
        let candidate = make_cand("h", "x.pgn", LibraryFileKind::Games, "same");
        let first = base_from(&row(3, "same", "old"), "same", &candidate, None);
        assert_eq!(first.local_name, "x");
        assert_eq!(first.local_kind, LibraryFileKind::Games);
    }

    #[test]
    fn a_lost_answer_is_settled_by_the_next_website_list() {
        let agreed = base(2, "s1", "s1", "old");
        let settle = |base: Option<SyncBase>, sha: &str, server: StudioLibraryFile| {
            let mut state = SyncState::off();
            let mut entry = make_entry("x.pgn", true, 0);
            entry.base = base;
            entry.sent = Some(SentUpload {
                content_sha256: sha.into(),
                name: "sent".into(),
                kind: LibraryFileKind::Games,
                local_name: "here".into(),
                local_kind: LibraryFileKind::Repertoire,
            });
            state.entries.insert("id-x".into(), entry);
            settle_sent_uploads(&mut state, &[server]);
            let entry = state.entries.remove("id-x").unwrap();
            assert_eq!(entry.sent, None);
            entry.base
        };
        let arrived = |version, sha: &str| {
            Some(SyncBase {
                local_kind: LibraryFileKind::Repertoire,
                ..base(version, sha, sha, "here")
            })
        };
        // New content arrived, also when another device renamed the file since.
        for name in ["sent", "Theirs"] {
            assert_eq!(settle(None, "s2", row(1, "s2", name)), arrived(1, "s2"));
            assert_eq!(
                settle(Some(agreed.clone()), "s2", row(3, "s2", name)),
                arrived(3, "s2")
            );
        }
        // It did not arrive, or another device replaced it.
        for sha in ["s1", "s3"] {
            assert_eq!(
                settle(Some(agreed.clone()), "s2", row(3, sha, "sent")),
                Some(agreed.clone())
            );
        }
        // Only a new name or kind was sent: the row tells whether it arrived.
        assert_eq!(
            settle(Some(agreed.clone()), "s1", row(3, "s1", "sent")),
            arrived(3, "s1")
        );
        let other_kind = StudioLibraryFile {
            kind: LibraryFileKind::Repertoire,
            ..row(3, "s1", "sent")
        };
        // Also for a base from a website that sent no hashes yet, and for a database, whose local
        // export differs from the downloaded bytes.
        let without_hash = SyncBase {
            server_sha256: None,
            ..agreed.clone()
        };
        let database = base(2, "s1", "l1", "old");
        for agreed in [agreed, without_hash, database] {
            for server in [row(3, "s1", "Theirs"), other_kind.clone()] {
                assert_eq!(
                    settle(Some(agreed.clone()), "s1", server),
                    Some(agreed.clone())
                );
            }
        }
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
            request: None,
            account_listing: None,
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
            RejectedUploadPolicy::Skip,
            true,
        );
        assert!(plan.actions.is_empty(), "{:?}", plan.actions);
        assert!(plan.decisions.is_empty(), "{:?}", plan.decisions);
    }

    #[test]
    fn an_unanswered_name_link_is_a_conflict_and_never_deletes_the_website_file() {
        let id = "11111111-1111-4111-8111-111111111111";
        let plan_for = |selected: bool, missed_scans: u32, name_linked: bool, present: bool| {
            let mut state = SyncState::off();
            state.entries.insert(
                id.into(),
                SyncEntry {
                    name_linked,
                    ..make_entry("Alpha.pgn", selected, missed_scans)
                },
            );
            let candidates = [make_cand("h", "Alpha.pgn", LibraryFileKind::Games, "mine")];
            let candidates = if present { &candidates[..] } else { &[] };
            let ids = vec![Some(id.to_owned()); candidates.len()];
            plan_reconcile(
                candidates,
                &ids,
                &state,
                &[StudioLibraryFile {
                    studio_file_id: id.into(),
                    name: "Alpha".into(),
                    kind: LibraryFileKind::Games,
                    version: 3,
                    content_sha256: Some("theirs".into()),
                    source: None,
                }],
                true,
                true,
                RejectedUploadPolicy::Retry,
                true,
            )
        };
        let asked = plan_for(true, 0, true, true);
        assert_eq!(asked.actions, []);
        assert!(matches!(
            asked.decisions[..],
            [SyncDecision::Conflict {
                server_version: 3,
                ..
            }]
        ));
        for (selected, missed) in [(true, ABSENCE_DELETE_THRESHOLD), (false, 0)] {
            assert_eq!(plan_for(selected, missed, true, false).actions, []);
            assert_eq!(plan_for(selected, missed, false, false).actions.len(), 1);
        }
    }

    /// A state with the one entry, settled against a list without its row.
    fn settled_after_removal(entry: SyncEntry) -> SyncEntry {
        let mut state = SyncState::off();
        state.entries.insert("id".into(), entry);
        let list = StudioLibraryList {
            account_id: "acct".into(),
            files: Vec::new(),
            content_download: true,
            removed_studio_file_ids: vec!["id".into()],
        };
        settle_removals(&mut state, &list);
        state.entries.remove("id").unwrap()
    }

    #[test]
    fn a_removal_elsewhere_holds_until_the_item_is_ticked_here() {
        let mut entry = settled_after_removal(make_entry("a.pgn", true, 0));
        assert!(entry.removed_elsewhere);

        // Ticked: asked for once, and remembered over a restart until the website has the file.
        entry.select(true);
        assert!(!entry.removed_elsewhere);
        let stored = serde_json::to_string(&entry).unwrap();
        let mut entry = settled_after_removal(serde_json::from_str(&stored).unwrap());
        assert!(entry.upload_again && !entry.removed_elsewhere);
        entry.agree(SyncBase {
            server_version: 1,
            server_sha256: None,
            local_sha256: "sha".into(),
            local_name: "a".into(),
            local_kind: LibraryFileKind::Games,
        });
        assert!(settled_after_removal(entry).removed_elsewhere);
    }

    #[test]
    fn a_row_on_the_website_ends_an_earlier_tick() {
        let mut entry = make_entry("a.pgn", true, 0);
        entry.select(true);
        let mut state = SyncState::off();
        state.entries.insert("id".into(), entry);
        let row = StudioLibraryFile {
            studio_file_id: "id".into(),
            name: "a".into(),
            kind: LibraryFileKind::Games,
            version: 1,
            content_sha256: None,
            source: None,
        };
        let list = StudioLibraryList {
            account_id: "acct".into(),
            files: vec![row],
            content_download: true,
            removed_studio_file_ids: Vec::new(),
        };
        settle_removals(&mut state, &list);
        assert!(!state.entries["id"].upload_again);
    }

    #[test]
    fn unticking_an_item_removed_elsewhere_counts_as_removed_before_and_after_the_next_list() {
        let mut shown = settled_after_removal(make_entry("a.pgn", true, 0));
        shown.select(false);
        assert!(shown.removed_by_deselect);

        // Unticked before this device heard of the removal.
        let mut unaware = make_entry("a.pgn", true, 0);
        unaware.select(false);
        assert!(!unaware.removed_by_deselect);
        assert!(settled_after_removal(unaware).removed_by_deselect);
    }
}
