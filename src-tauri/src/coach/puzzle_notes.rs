//! The notes on ChessRiddle puzzles between their two stores (f-20261224-44).
//!
//! The attempts are in the practice store, which keeps only the newest sessions; the notes are in
//! the notebook, each with its own copy of its attempt (`notebook/puzzle_notes.rs`). Here the two
//! meet: the commands of the trainer's note dialog and of a puzzle link, the notes a Coach look-up
//! shows, and the one-time copy of the notes that were written before the notebook held them. Each
//! store is used in its own call, one after the other.
//!
//! **The copy** ([`copy_old_notes`]) runs at app start, before later practice can delete an old
//! note with its session, and before every read or write of a note's text. Where it fails, a command
//! answers the failure and a look-up says that the notes are missing, so an old note never reads as
//! "no note". Opening or linking a puzzle needs no copy: the attempt of an old note is still stored.

use std::{collections::HashSet, sync::Arc};

use serde::Serialize;
use specta::Type;
use tokio_util::sync::CancellationToken;

use super::{
    error::CoachError,
    notebook::{EditBase, NotebookError, NotebookStore, PuzzleNote},
    practice_sessions::{
        is_valid_session_id, logged, valid_note, AttemptRow, PeriodAttempt, PeriodRecords,
        PracticeAttemptNote, PracticePuzzleRecord, PracticeSessionStore, PracticeStoreError,
        PracticeSurface,
    },
    puzzle_records::{puzzle_id, PersonalPuzzleLink},
};

impl From<PracticeStoreError> for NotebookError {
    fn from(error: PracticeStoreError) -> Self {
        match error {
            PracticeStoreError::Unavailable => Self::Unavailable,
            PracticeStoreError::Storage => Self::Storage,
            PracticeStoreError::Cancelled => Self::Cancelled,
            PracticeStoreError::Refused => Self::InvalidInput,
            PracticeStoreError::NotFound => Self::NotFound,
        }
    }
}

// ---------------------------------------------------------------------------------------------
// The copy of the old notes
// ---------------------------------------------------------------------------------------------

/// Copies the notes of the practice store into the notebook, once per notebook. The practice store
/// keeps them, so a notebook restored from an older backup copies them again while they exist.
pub(crate) async fn copy_old_notes(
    practice: &PracticeSessionStore,
    notebook: &Arc<NotebookStore>,
) -> Result<(), NotebookError> {
    let copied = async {
        if notebook.puzzle_notes_copied().await? {
            return Ok(());
        }
        notebook
            .copy_puzzle_notes(practice.old_notes().await?)
            .await
    }
    .await;
    if let Err(error) = copied {
        if error != NotebookError::Cancelled {
            log::warn!("puzzle notes: the old notes were not copied: {error}");
        }
    }
    copied
}

/// The copy at app start. Without an old note it leaves the notebook alone, so a player who never
/// used it gets no notebook file. A failure is logged; the next use of the notes tries again.
pub(crate) async fn copy_old_notes_at_start(
    practice: Arc<PracticeSessionStore>,
    notebook: Arc<NotebookStore>,
) {
    match practice.old_notes().await {
        Ok(old) if old.is_empty() => {}
        Ok(_) => {
            let _ = copy_old_notes(&practice, &notebook).await;
        }
        Err(PracticeStoreError::Cancelled) => {}
        Err(error) => log::warn!("puzzle notes: the old notes were not read: {error:?}"),
    }
}

// ---------------------------------------------------------------------------------------------
// The commands
// ---------------------------------------------------------------------------------------------

/// The stored note about a puzzle, as the trainer's dialog opens it.
#[derive(Clone, Debug, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StoredPuzzleNote {
    pub note: PracticeAttemptNote,
    /// What a save names as the version it was based on ([`EditBase`]).
    pub updated_at: f64,
}

/// The judged puzzle at `number` of `session`, `None` when no attempt is stored there. An attempt
/// that takes no note (too short, or without a puzzle record) is `NotFound`.
pub(crate) async fn judged_attempt(
    practice: &PracticeSessionStore,
    session: &str,
    number: u32,
) -> Result<Option<AttemptRow>, PracticeStoreError> {
    match practice.attempt(session.to_owned(), number).await? {
        Some(attempt) if !attempt.takes_note() => Err(PracticeStoreError::NotFound),
        attempt => Ok(attempt),
    }
}

/// The note about attempt `attempt` of `session`, or null.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_practice_attempt_note_read(
    session: String,
    attempt: u32,
    state: tauri::State<'_, crate::StudioState>,
) -> Result<Option<StoredPuzzleNote>, NotebookError> {
    read_note(&state.practice_sessions, &state.notebook, session, attempt).await
}

/// See [`coach_practice_attempt_note_read`]: validation and the stores.
pub(crate) async fn read_note(
    practice: &PracticeSessionStore,
    notebook: &Arc<NotebookStore>,
    session: String,
    number: u32,
) -> Result<Option<StoredPuzzleNote>, NotebookError> {
    if !is_valid_session_id(&session) || number == 0 {
        return Err(NotebookError::InvalidInput);
    }
    copy_old_notes(practice, notebook).await?;
    let at = judged_attempt(practice, &session, number)
        .await?
        .map(|attempt| attempt.at);
    let stored = notebook.puzzle_note(session, number, at).await?;
    Ok(stored.and_then(|stored| {
        let note = stored.attempt.note?;
        Some(StoredPuzzleNote {
            note: PracticeAttemptNote {
                category: note.category,
                text: note.text,
            },
            updated_at: stored.updated_at as f64,
        })
    }))
}

/// Writes the player's note about a judged puzzle, or removes it (`null`). `notFound` when the
/// attempt is neither stored nor noted, or is not such a puzzle; `conflict` when the stored note is
/// not the one the dialog showed (`base`).
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_practice_attempt_note(
    session: String,
    attempt: u32,
    note: Option<PracticeAttemptNote>,
    base: EditBase,
    state: tauri::State<'_, crate::StudioState>,
) -> Result<(), NotebookError> {
    let (practice, notebook) = (&state.practice_sessions, &state.notebook);
    write_note(practice, notebook, (session, attempt), note, base).await
}

/// See [`coach_practice_attempt_note`]: validation and the stores.
pub(crate) async fn write_note(
    practice: &PracticeSessionStore,
    notebook: &Arc<NotebookStore>,
    (session, number): (String, u32),
    note: Option<PracticeAttemptNote>,
    base: EditBase,
) -> Result<(), NotebookError> {
    if !is_valid_session_id(&session) || number == 0 || !note.as_ref().is_none_or(valid_note) {
        return Err(NotebookError::InvalidInput);
    }
    copy_old_notes(practice, notebook).await?;
    let attempt = judged_attempt(practice, &session, number).await?;
    notebook
        .write_puzzle_note((session, number), attempt, note, base)
        .await
}

/// The recorded puzzle of one attempt, for an analysis board: from the practice store, else from
/// the note about it. `notFound` when neither holds one.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_practice_puzzle(
    session: String,
    attempt: u32,
    state: tauri::State<'_, crate::StudioState>,
) -> Result<PracticePuzzleRecord, CoachError> {
    recorded_puzzle(&state.practice_sessions, &state.notebook, session, attempt).await
}

/// See [`coach_practice_puzzle`]: validation and the stores.
pub(crate) async fn recorded_puzzle(
    practice: &PracticeSessionStore,
    notebook: &Arc<NotebookStore>,
    session: String,
    number: u32,
) -> Result<PracticePuzzleRecord, CoachError> {
    if !is_valid_session_id(&session) || number == 0 {
        return Err(CoachError::InvalidInput);
    }
    match practice.puzzle(session.clone(), number).await {
        Err(PracticeStoreError::NotFound) => {}
        found => return found.map_err(|error| logged(error, "puzzle of", &session)),
    }
    let kept = notebook
        .puzzle_note(session.clone(), number, None)
        .await
        .map_err(|error| {
            log::warn!("puzzle notes: attempt {number} of session {session} not read: {error}");
            match error {
                NotebookError::Cancelled => CoachError::Cancelled,
                NotebookError::Unavailable | NotebookError::Damaged | NotebookError::TooNew => {
                    CoachError::Unavailable
                }
                _ => CoachError::Storage,
            }
        })?;
    kept.and_then(|kept| {
        Some(PracticePuzzleRecord {
            puzzle_id: puzzle_id(&kept.attempt.exercise)?,
            fen: kept.attempt.fen,
            puzzle: kept.attempt.puzzle?,
        })
    })
    .ok_or(CoachError::NotFound)
}

// ---------------------------------------------------------------------------------------------
// The notes in a Coach turn
// ---------------------------------------------------------------------------------------------

/// The turn was stopped while the notes were read.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct NotesCancelled;

/// What a read of the notes came to for a look-up: `None` when they could not be read (logged),
/// which the look-up says.
fn for_turn(
    read: Result<Vec<PuzzleNote>, NotebookError>,
    turn_id: &str,
    cancellation: &CancellationToken,
) -> Result<Option<Vec<PuzzleNote>>, NotesCancelled> {
    if cancellation.is_cancelled() {
        return Err(NotesCancelled);
    }
    match read {
        Ok(notes) => Ok(Some(notes)),
        Err(NotebookError::Cancelled) => Err(NotesCancelled),
        Err(error) => {
            log::warn!("personal_coach: puzzle notes not read (turn_id={turn_id}): {error}");
            Ok(None)
        }
    }
}

/// Puts the notes on `attempts` of `session`. `false` when they could not be read.
pub(crate) async fn with_session_notes(
    practice: &PracticeSessionStore,
    notebook: &Arc<NotebookStore>,
    session: &str,
    attempts: &mut [AttemptRow],
    turn_id: &str,
    cancellation: &CancellationToken,
) -> Result<bool, NotesCancelled> {
    let read = async {
        copy_old_notes(practice, notebook).await?;
        notebook.puzzle_notes_of_session(session.to_owned()).await
    }
    .await;
    let Some(notes) = for_turn(read, turn_id, cancellation)? else {
        return Ok(false);
    };
    for note in notes {
        let of = |attempt: &&mut AttemptRow| {
            attempt.number == note.attempt.number && attempt.at == note.attempt.at
        };
        if let Some(attempt) = attempts.iter_mut().find(of) {
            attempt.note = note.attempt.note;
        }
    }
    Ok(true)
}

/// Puts the notes from `from` up to `to` on the attempts of `records`, and the notes whose attempt
/// is no longer stored into its `kept_notes`.
pub(crate) async fn with_period_notes(
    practice: &PracticeSessionStore,
    notebook: &Arc<NotebookStore>,
    records: &mut PeriodRecords,
    (from, to): (i64, i64),
    turn_id: &str,
    cancellation: &CancellationToken,
) -> Result<(), NotesCancelled> {
    let read = async {
        copy_old_notes(practice, notebook).await?;
        notebook.puzzle_notes_between(from, to).await
    }
    .await;
    let Some(notes) = for_turn(read, turn_id, cancellation)? else {
        records.notes_missing = true;
        return Ok(());
    };
    let mut kept = Vec::new();
    for note in notes {
        // The attempts are in the order of their times.
        let first = records
            .attempts
            .partition_point(|attempt| attempt.row.at < note.attempt.at);
        let stored = records.attempts[first..]
            .iter_mut()
            .take_while(|attempt| attempt.row.at == note.attempt.at)
            .find(|attempt| {
                attempt.session == note.session && attempt.row.number == note.attempt.number
            });
        match stored {
            Some(stored) => stored.row.note = note.attempt.note,
            None => kept.push(note),
        }
    }
    // A stored attempt with the same session and number has the link of the two.
    let addresses = kept
        .iter()
        .map(|note| (note.session.clone(), note.attempt.number))
        .collect();
    let taken: HashSet<(String, u32)> = match practice.puzzle_links(addresses, cancellation).await {
        Ok(links) => links
            .into_iter()
            .map(|link| (link.session, link.attempt))
            .collect(),
        Err(PracticeStoreError::Cancelled) => return Err(NotesCancelled),
        Err(error) => {
            log::warn!("personal_coach: puzzle notes not linked (turn_id={turn_id}): {error:?}");
            kept.iter()
                .map(|note| (note.session.clone(), note.attempt.number))
                .collect()
        }
    };
    records.kept_notes = kept
        .into_iter()
        .map(|note| PeriodAttempt {
            linked: note.newest && !taken.contains(&(note.session.clone(), note.attempt.number)),
            session: note.session,
            surface: PracticeSurface::Chessriddle,
            active_ms: 0,
            row: note.attempt,
        })
        .collect();
    Ok(())
}

/// The links of those `wanted` attempts (session, number) that a note keeps.
pub(crate) async fn kept_puzzle_links(
    notebook: &Arc<NotebookStore>,
    wanted: Vec<(String, u32)>,
) -> Result<Vec<PersonalPuzzleLink>, NotebookError> {
    let mut links = Vec::new();
    for (session, attempt) in wanted {
        let kept = notebook.puzzle_note(session.clone(), attempt, None).await?;
        let puzzle_id = kept
            .filter(|kept| kept.attempt.puzzle.is_some())
            .and_then(|kept| puzzle_id(&kept.attempt.exercise));
        links.extend(puzzle_id.map(|puzzle_id| PersonalPuzzleLink {
            session,
            attempt,
            puzzle_id,
        }));
    }
    Ok(links)
}

#[cfg(test)]
pub(crate) mod tests;
