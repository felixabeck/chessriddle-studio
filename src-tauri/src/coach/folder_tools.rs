//! `rename_folder`: the Coach renames a folder of the player's PGN files in the Library.
//!
//! The window names the folders there are; native code finds the one the player means, records the
//! change and renames. The rename is the Library's own (`file_workspace::rename_folder`), so every
//! file keeps its practice and its open tabs, and its undo gives the old name back.
//!
//! The model learns no folder's name but the one the player gave: folder names are not in the
//! privacy notice, so an answer never lists them or completes a path.

use serde::{Deserialize, Serialize};
use serde_json::json;
use specta::Type;

use super::{
    backend::ToolSpec,
    error::CoachError,
    game_comment_tools::CommentWriteTools,
    game_comments::{
        file_source, installed_nothing, void_record, CoachGameStore, KeptGame, PreviousGame,
        WriteBlock, TURN_LIMIT,
    },
    notebook::{
        CoachChangeAction, CoachChangeKind, CoachGameRecord, NotebookError, RecordedGameChange,
    },
    personal::PersonalActivity,
    personal_bridge::{activity_of, BridgeFailure, PersonalToolCall, PersonalToolOutcome},
    tool_result::{error_result, parse_arguments},
};
use crate::{
    error::Error, file_workspace::FolderRename, infra::path_authority::FileWorkspaceHandle,
};

pub(crate) const RENAME_FOLDER: &str = "rename_folder";

/// A folder of this workspace has another name: the Library lists it again.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CoachFolderRenamed {
    pub workspace: FileWorkspaceHandle,
}

/// A folder of the PGN workspace as the window lists it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct LibraryFolder {
    pub folder: FileWorkspaceHandle,
    /// Its names on disk from the workspace down, joined with `/`.
    pub path: String,
}

pub(super) fn spec() -> ToolSpec {
    ToolSpec {
        name: RENAME_FOLDER,
        description: "Rename a folder of the player's PGN files in the Library when the player \
                      asks for it. The files in it stay as they are and keep their practice. It \
                      renames no file and no folder of databases, and the folder of the \
                      downloaded online games keeps its name. The result has a change id for \
                      undo_changes.",
        parameters: json!({
            "type": "object",
            "properties": {
                "folder": {
                    "type": "string",
                    "description": "The folder's name, or its path with / when several folders \
                                    have that name."
                },
                "new_name": { "type": "string", "description": "The new name, without a path." }
            },
            "required": ["folder", "new_name"],
            "additionalProperties": false
        }),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RenameArgs {
    folder: String,
    new_name: String,
}

/// The folder `named` means: the one at exactly that path, else the only one whose path is or ends
/// in it, whatever the letter case. Otherwise what the model reads instead.
fn find_folder<'a>(
    folders: &'a [LibraryFolder],
    named: &str,
) -> Result<&'a LibraryFolder, &'static str> {
    let named = named
        .split('/')
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("/");
    if let Some(exact) = folders.iter().find(|folder| folder.path == named) {
        return Ok(exact);
    }
    let wanted = named.to_lowercase();
    let below = format!("/{wanted}");
    let mut fitting = folders.iter().filter(|folder| {
        let path = folder.path.to_lowercase();
        !wanted.is_empty() && (path == wanted || path.ends_with(&below))
    });
    match (fitting.next(), fitting.next()) {
        (Some(only), None) => Ok(only),
        (None, _) => {
            Err("no folder of PGN files has this name; ask the player for its exact name.")
        }
        _ => Err(
            "several folders have this name; ask the player which one, with the folder it is in.",
        ),
    }
}

impl CommentWriteTools<'_> {
    pub(super) async fn rename_folder(
        &self,
        store: &dyn CoachGameStore,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let refused = |reason: &str| Ok(error_result(&format!("Nothing was renamed: {reason}")));
        let args: RenameArgs = match parse_arguments(arguments) {
            Ok(args) => args,
            Err(reason) => return refused(&format!("{reason}; expected {{ folder, new_name }}.")),
        };
        let Some(bridge) = self.bridge.clone() else {
            return refused("Studio's Library cannot be reached in this question.");
        };
        let call = PersonalToolCall::LibraryFolders;
        on_activity(activity_of(&call));
        let (workspace, folders) = match bridge.ask(call, &self.cancellation).await {
            Ok(PersonalToolOutcome::LibraryFolders { workspace, folders }) => (workspace, folders),
            Err(BridgeFailure::Cancelled) => return Err(CoachError::Cancelled),
            other => {
                log::warn!(
                    "personal_coach: {RENAME_FOLDER} has no folders (turn_id={}): {other:?}",
                    self.turn_id
                );
                return refused("the Library's folders could not be read.");
            }
        };
        let found = match find_folder(&folders, &args.folder) {
            Ok(found) => found,
            Err(reason) => return refused(reason),
        };
        let from = found.path.rsplit('/').next().unwrap_or(&found.path);
        let to = args.new_name.trim();
        if from == to {
            return Ok(json!({ "outcome": "unchanged" }).to_string());
        }
        let source = file_source(&found.folder);
        let previous = PreviousGame {
            source: source.clone(),
            game: KeptGame::Folder {
                workspace: workspace.clone(),
                folder: found.folder.clone(),
            },
            previous_stamp: from.to_owned(),
            written_stamp: to.to_owned(),
            previous: String::new(),
        };
        let not_recorded = "the change log could not be written.";
        let Ok(previous) = serde_json::to_string(&previous) else {
            return refused(not_recorded);
        };
        let record = CoachGameRecord {
            turn_id: self.turn_id.clone(),
            action: CoachChangeAction::Changed,
            kind: CoachChangeKind::Folder,
            entry_id: source,
            title: format!("{from} → {to}"),
            previous_game: Some(previous),
        };
        let change_id = match self.notebook.record_coach_game_change(record).await {
            Ok(RecordedGameChange::Recorded(change_id)) => change_id,
            Ok(RecordedGameChange::JobIsFull) => {
                return Ok(error_result(WriteBlock::JobIsFull.text()))
            }
            Err(NotebookError::Full) => return Ok(error_result(TURN_LIMIT)),
            Err(NotebookError::Cancelled) => return Err(CoachError::Cancelled),
            Err(error) => {
                log::warn!(
                    "personal_coach: {RENAME_FOLDER} stopped (turn_id={}): {error:?}",
                    self.turn_id
                );
                return refused(not_recorded);
            }
        };
        let renamed = store
            .rename_folder(&workspace, &found.folder, from, to)
            .await;
        match renamed {
            // Uncertain only in whether the disk has kept it yet: the folder has its new name.
            Ok(FolderRename::Renamed) | Err(Error::CommittedDurabilityUncertain(_)) => {
                store.folder_renamed(&workspace);
                Ok(json!({
                    "outcome": "renamed",
                    "new_name": to,
                    "change_id": change_id,
                })
                .to_string())
            }
            Ok(FolderRename::Unchanged | FolderRename::ChangedSince) => {
                void_record(&self.notebook, change_id).await;
                refused("the folder got another name in the meantime.")
            }
            Err(Error::Cancellation) => {
                void_record(&self.notebook, change_id).await;
                Err(CoachError::Cancelled)
            }
            // The rename failed halfway and could not be taken back: the record of the attempt
            // stays, and the Library shows where the folder is.
            Err(error @ Error::OperationAndCleanup { .. }) => {
                log::warn!(
                    "personal_coach: a folder's rename is unconfirmed (turn_id={}): {}",
                    self.turn_id,
                    error.diagnostic()
                );
                store.folder_renamed(&workspace);
                Ok(json!({
                    "outcome": "unconfirmed",
                    "change_id": change_id,
                    "reason": "The folder may have been renamed, but Studio could not confirm it. \
                               Ask the player to look in the Library before you try again.",
                })
                .to_string())
            }
            Err(error) => {
                void_record(&self.notebook, change_id).await;
                if !installed_nothing(&error) {
                    log::warn!(
                        "personal_coach: a folder could not be renamed (turn_id={}): {}",
                        self.turn_id,
                        error.diagnostic()
                    );
                }
                refused(match error {
                    Error::Conflict(_) => {
                        "a folder or file with that name is already there, or the folder was \
                         changed outside Studio."
                    }
                    Error::InvalidInput(_) => {
                        "that name is not allowed. The folder of the online games keeps its name, \
                         and no other folder gets it."
                    }
                    _ => "the folder could not be renamed.",
                })
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::infra::path_authority::PathRef;

    fn folders(paths: &[&str]) -> Vec<LibraryFolder> {
        let folder = |path: &&str| LibraryFolder {
            folder: FileWorkspaceHandle::new(PathRef {
                id: (*path).to_owned(),
            }),
            path: (*path).to_owned(),
        };
        paths.iter().map(folder).collect()
    }

    #[test]
    fn a_folder_is_found_by_its_path_or_its_only_name() {
        let all = folders(&["White", "Old/White", "Old/Black", "Blackmar"]);
        let found = |named: &str| find_folder(&all, named).map(|folder| folder.path.as_str());
        assert_eq!(found("White").unwrap(), "White");
        assert_eq!(found(" old / white ").unwrap(), "Old/White");
        assert_eq!(found("black").unwrap(), "Old/Black");
        // No refusal tells the model a folder's name.
        let several = found("white").unwrap_err();
        assert!(several.contains("several folders"), "{several}");
        for unknown in ["ck", "Blac", "", "/"] {
            let missing = found(unknown).unwrap_err();
            assert!(missing.contains("no folder"), "{unknown}: {missing}");
        }
        assert!(find_folder(&[], "White").is_err());
    }
}
