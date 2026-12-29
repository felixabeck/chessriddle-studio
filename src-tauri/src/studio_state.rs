//! The desktop application's state: the core's shared state plus the owners built on top of it.

use std::{ops::Deref, sync::Arc};

use chessriddle_studio::AppState;
use tauri::Manager;

use crate::error::Error;

#[derive(Clone)]
pub(crate) struct StudioState {
    /// The one [`AppState`] of the process; [`manage_state`] registers this same instance for the
    /// core's commands.
    pub(crate) core: AppState,
    pub(crate) chessriddle: Arc<std::sync::OnceLock<crate::chessriddle::AccountOwner>>,
    pub(crate) library_sync: Arc<std::sync::OnceLock<crate::library_sync::LibrarySyncOwner>>,
    pub(crate) coach: Arc<std::sync::OnceLock<crate::coach::Coach>>,
    pub(crate) review_cache: Arc<crate::coach::ReviewCache>,
    pub(crate) notebook: Arc<crate::coach::NotebookStore>,
    pub(crate) material_files: Arc<crate::coach::MaterialFileStore>,
    /// The practice session records the Coach reads (f-20261212-03).
    pub(crate) practice_sessions: Arc<crate::coach::PracticeSessionStore>,
    /// The Coach's saved conversations (2026-12-15).
    pub(crate) saved_conversations: Arc<crate::coach::SavedConversationStore>,
    /// What ChessDB answered for the player's repertoire (d-20261229-06).
    pub(crate) repertoire_checks: Arc<crate::coach::RepertoireCheckStore>,
    /// At most two book helper children at a time over the process.
    pub(crate) book_helpers: Arc<crate::book::BookHelpers>,
    /// The recordings of the voice output.
    pub(crate) voice: Arc<crate::voice::VoiceStore>,
}

impl StudioState {
    pub(crate) fn try_new(
        credentials: Arc<crate::credentials::CredentialManager>,
    ) -> Result<Self, Error> {
        Ok(Self::over(AppState::try_new(credentials)?))
    }

    pub(crate) fn over(core: AppState) -> Self {
        Self {
            core,
            chessriddle: Arc::new(std::sync::OnceLock::new()),
            library_sync: Arc::new(std::sync::OnceLock::new()),
            coach: Arc::new(std::sync::OnceLock::new()),
            review_cache: Arc::new(crate::coach::ReviewCache::new()),
            material_files: Arc::new(crate::coach::MaterialFileStore::new()),
            practice_sessions: Arc::new(crate::coach::PracticeSessionStore::new()),
            saved_conversations: Arc::new(crate::coach::SavedConversationStore::new()),
            repertoire_checks: Arc::new(crate::coach::RepertoireCheckStore::new()),
            notebook: Arc::new(crate::coach::NotebookStore::new()),
            book_helpers: Arc::default(),
            voice: Arc::default(),
        }
    }
}

impl Deref for StudioState {
    type Target = AppState;

    fn deref(&self) -> &AppState {
        &self.core
    }
}

#[cfg(test)]
impl Default for StudioState {
    fn default() -> Self {
        Self::over(AppState::default())
    }
}

#[cfg(test)]
impl StudioState {
    /// A fresh state over this path authority.
    pub(crate) fn with_paths(
        pgn_path_authority: crate::infra::path_authority::SharedPathAuthority,
    ) -> Self {
        Self::over(AppState {
            pgn_path_authority,
            ..AppState::default()
        })
    }
}

/// Registers the application's state for the commands of both crates. The only place that manages
/// either type, so both always see the same registries, caches and locks.
pub(crate) fn manage_state<R: tauri::Runtime>(manager: &impl Manager<R>, state: StudioState) {
    manager.manage(state.core.clone());
    manager.manage(state);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::infra::blocking::source_scan::{
        attribute_lines_before, enclosing_function, for_each_production_region,
        is_test_cfg_attribute,
    };

    #[test]
    fn both_managed_states_are_one_instance() {
        let app = tauri::test::mock_app();
        manage_state(app.handle(), StudioState::default());
        let core = app.state::<AppState>();
        let studio = app.state::<StudioState>();

        let running = core.operations.accept("core work").unwrap();
        assert_eq!(
            studio.operations.outstanding_labels().unwrap(),
            ["core work"]
        );
        drop(running);
        assert!(Arc::ptr_eq(&core.search_cache, &studio.search_cache));
        assert!(Arc::ptr_eq(
            &core.database_repository,
            &studio.database_repository
        ));
        assert!(Arc::ptr_eq(&core.credentials, &studio.credentials));
    }

    /// A second instance would split locks and caches between the commands of the two crates.
    #[test]
    fn only_manage_state_builds_and_manages_the_state() {
        let mut built = Vec::new();
        let mut managed = Vec::new();
        for_each_production_region(|file, production_source, source| {
            let production = |at: usize| {
                enclosing_function(source, at).is_some_and(|(start, _)| {
                    !attribute_lines_before(production_source, start)
                        .iter()
                        .any(|attribute| is_test_cfg_attribute(attribute))
                })
            };
            for constructor in [
                "AppState::try_new(",
                "AppState::try_new_with_builders(",
                "StudioState::try_new(",
                "StudioState::over(",
            ] {
                for (at, _) in source.match_indices(constructor) {
                    if production(at) {
                        built.push((file.to_owned(), constructor));
                    }
                }
            }
            for (at, call) in source.match_indices(".manage(") {
                let argument = &source[at + call.len()..];
                let argument = &argument[..argument.find([')', '(', ':', '{', ' ']).unwrap()];
                if production(at) && argument.to_lowercase().contains("state") {
                    managed.push((file.to_owned(), argument.to_owned()));
                }
            }
        });
        assert_eq!(
            built,
            [
                ("main.rs".to_owned(), "StudioState::try_new("),
                ("studio_state.rs".to_owned(), "AppState::try_new("),
            ]
        );
        assert_eq!(
            managed,
            [
                ("studio_state.rs".to_owned(), "state.core.clone".to_owned()),
                ("studio_state.rs".to_owned(), "state".to_owned()),
            ]
        );
    }
}
