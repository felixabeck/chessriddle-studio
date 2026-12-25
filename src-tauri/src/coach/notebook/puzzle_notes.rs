//! The notes on ChessRiddle puzzles (schema 21, f-20261224-44).
//!
//! A note is the player's own text, so it lives in the notebook with its backups and not in the
//! practice store, which keeps only the newest sessions. It carries its own copy of the judged
//! attempt (position, submitted tree, verdict, times) and never depends on the attempt's row: the
//! overview words it and the board opens it after the session is gone. The kind of mistake is kept
//! by its name when the note was written.
//!
//! A note is addressed by session and attempt number ([`named_note`]). Its id also holds the
//! attempt's time, because a training session's id can come back with new attempts after its rows
//! were deleted.
//!
//! Notes written before schema 21 are in the practice store. `coach/puzzle_notes.rs` reads both
//! stores and hands them to [`NotebookStore::copy_puzzle_notes`] once.

use std::sync::Arc;

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde_json::json;
use tokio_util::sync::CancellationToken;

use super::{
    coach_training::{mark_player_write, OwnedTable},
    ensure_edit_base, maybe_run_daily_backup, EditBase, NotebookEntryWriter, NotebookError,
    NotebookStore, StoreOpError,
};
use crate::coach::practice_sessions::{
    stored_json, AttemptNote, AttemptRow, PracticeAttemptNote, PracticeAttemptResult,
};

/// The most notes on puzzles; a new one past it is refused.
pub(crate) const MAX_PUZZLE_NOTES: i64 = 5_000;

/// The `NotebookMeta` key that says the practice store's old notes were copied.
const COPIED_KEY: &str = "puzzle_notes_copied";

/// A note with the attempt it is about.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct PuzzleNote {
    pub(crate) id: String,
    pub(crate) session: String,
    /// The judged attempt as it was when the note was written, with the note in `note`.
    pub(crate) attempt: AttemptRow,
    pub(crate) updated_at: i64,
    /// No newer note has the same session and number.
    pub(crate) newest: bool,
}

/// A note of the practice store, from before schema 21.
pub(crate) struct OldPuzzleNote {
    pub(crate) session: String,
    pub(crate) attempt: AttemptRow,
    pub(crate) note: PracticeAttemptNote,
}

const SELECT: &str = "SELECT n.Id, n.SessionId, n.Attempt, n.At, n.Exercise, n.Fen, n.Result, \
     n.Hint, n.SolutionShown, n.ResponseMs, n.Verdict, n.Puzzle, n.Category, n.Text, n.Writer, \
     n.UpdatedAt, NOT EXISTS (SELECT 1 FROM PuzzleNotes later WHERE later.SessionId = n.SessionId \
         AND later.Attempt = n.Attempt AND later.At > n.At) FROM PuzzleNotes n";

fn row_to_note(row: &Row<'_>) -> rusqlite::Result<PuzzleNote> {
    let id: String = row.get(0)?;
    let result: String = row.get(6)?;
    let writer: String = row.get(14)?;
    Ok(PuzzleNote {
        session: row.get(1)?,
        attempt: AttemptRow {
            number: row.get(2)?,
            at: row.get(3)?,
            exercise: row.get(4)?,
            fen: row.get(5)?,
            // The table admits these two results only.
            result: PracticeAttemptResult::from_key(&result)
                .unwrap_or(PracticeAttemptResult::Wrong),
            hint: row.get(7)?,
            solution_shown: row.get(8)?,
            response_ms: row.get(9)?,
            verdict: stored_json(format_args!("verdict of puzzle note {id}"), row.get(10)?),
            puzzle: stored_json(format_args!("puzzle of puzzle note {id}"), row.get(11)?),
            note: Some(AttemptNote {
                category: row.get(12)?,
                text: row.get(13)?,
                writer: NotebookEntryWriter::from_db(&writer)?,
            }),
            // An attempt with a puzzle record says all of this in the record.
            expected: None,
            moves: Vec::new(),
            retries: 0,
            round: None,
            line: None,
        },
        updated_at: row.get(15)?,
        newest: row.get(16)?,
        id,
    })
}

fn read_notes(
    conn: &Connection,
    filter: &str,
    params: impl rusqlite::Params,
    cancel: &CancellationToken,
) -> Result<Vec<PuzzleNote>, StoreOpError<NotebookError>> {
    let mut select = conn.prepare(&format!("{SELECT} {filter}"))?;
    let mut rows = select.query(params)?;
    let mut notes = Vec::new();
    while let Some(row) = rows.next()? {
        if cancel.is_cancelled() {
            return Err(StoreOpError::Cancelled);
        }
        notes.push(row_to_note(row)?);
    }
    Ok(notes)
}

/// Every note, newest attempt first, for the export.
pub(super) fn all_notes(
    conn: &Connection,
    cancel: &CancellationToken,
) -> Result<Vec<PuzzleNote>, StoreOpError<NotebookError>> {
    read_notes(conn, "ORDER BY n.At DESC, n.Id", [], cancel)
}

pub(super) fn note_by_id(conn: &Connection, id: &str) -> rusqlite::Result<Option<PuzzleNote>> {
    conn.query_row(&format!("{SELECT} WHERE n.Id = ?1"), [id], row_to_note)
        .optional()
}

/// The note that a session and an attempt number name: the one about the stored attempt when there
/// is one (`at` is its time), else the newest one.
pub(super) fn named_note(
    conn: &Connection,
    session: &str,
    number: u32,
    at: Option<i64>,
) -> rusqlite::Result<Option<PuzzleNote>> {
    conn.query_row(
        &format!(
            "{SELECT} WHERE n.SessionId = ?1 AND n.Attempt = ?2 AND (?3 IS NULL OR n.At = ?3) \
             ORDER BY n.At DESC LIMIT 1"
        ),
        params![session, number, at],
        row_to_note,
    )
    .optional()
}

/// Inserts a note about `attempt` and answers its id. The row is the player's; a Coach write marks
/// it as the Coach's afterwards. The caller has made sure that the attempt has none.
fn insert_note(
    conn: &Connection,
    session: &str,
    attempt: &AttemptRow,
    note: &PracticeAttemptNote,
    now: i64,
) -> rusqlite::Result<String> {
    let id = note_id(session, attempt);
    conn.execute(
        "INSERT INTO PuzzleNotes (Id, SessionId, Attempt, At, Exercise, Fen, Result, Hint, \
             SolutionShown, ResponseMs, Verdict, Puzzle, Category, Text, CreatedAt, UpdatedAt) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?15)",
        params![
            id,
            session,
            attempt.number,
            attempt.at,
            attempt.exercise,
            attempt.fen,
            attempt.result.key(),
            attempt.hint,
            attempt.solution_shown,
            attempt.response_ms,
            attempt
                .verdict
                .as_ref()
                .map(|verdict| json!(verdict).to_string()),
            attempt
                .puzzle
                .as_ref()
                .map(|puzzle| json!(puzzle).to_string()),
            note.category,
            note.text,
            now,
        ],
    )?;
    Ok(id)
}

fn note_id(session: &str, attempt: &AttemptRow) -> String {
    format!("{session}:{}:{}", attempt.number, attempt.at)
}

/// [`insert_note`] while the notebook has room for one more.
pub(super) fn add_note(
    conn: &Connection,
    session: &str,
    attempt: &AttemptRow,
    note: &PracticeAttemptNote,
    now: i64,
) -> Result<String, StoreOpError<NotebookError>> {
    let count: i64 = conn.query_row("SELECT COUNT(*) FROM PuzzleNotes", [], |row| row.get(0))?;
    if count >= MAX_PUZZLE_NOTES {
        return Err(StoreOpError::Domain(NotebookError::Full));
    }
    Ok(insert_note(conn, session, attempt, note, now)?)
}

pub(super) fn update_note(
    conn: &Connection,
    id: &str,
    note: &PracticeAttemptNote,
    now: i64,
) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE PuzzleNotes SET Category = ?2, Text = ?3, UpdatedAt = ?4 WHERE Id = ?1",
        params![id, note.category, note.text, now],
    )?;
    Ok(())
}

pub(super) fn delete_note(conn: &Connection, id: &str) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM PuzzleNotes WHERE Id = ?1", [id])?;
    Ok(())
}

impl NotebookStore {
    /// Whether the practice store's old notes were copied into this notebook.
    pub(crate) async fn puzzle_notes_copied(self: &Arc<Self>) -> Result<bool, NotebookError> {
        self.run_db("puzzle_notes_copied", |open, _max_entries, _cancel| {
            Ok(open.connection.query_row(
                "SELECT EXISTS(SELECT 1 FROM NotebookMeta WHERE Key = ?1)",
                [COPIED_KEY],
                |row| row.get(0),
            )?)
        })
        .await
    }

    /// Copies the practice store's old notes and marks them copied, in one transaction. A note
    /// that is here already stays as it is, and a second copy changes nothing.
    pub(crate) async fn copy_puzzle_notes(
        self: &Arc<Self>,
        old: Vec<OldPuzzleNote>,
    ) -> Result<(), NotebookError> {
        let now = self.now_ms();
        let today = self.local_now().date();
        self.run_db("copy_puzzle_notes", move |open, _max_entries, cancel| {
            maybe_run_daily_backup(open, today, cancel);
            let tx = open.connection.unchecked_transaction()?;
            let marked = tx.execute(
                "INSERT OR IGNORE INTO NotebookMeta (Key, Value) VALUES (?1, ?2)",
                params![COPIED_KEY, now.to_string()],
            )?;
            if marked == 0 {
                return Ok(());
            }
            for OldPuzzleNote {
                session,
                attempt,
                note,
            } in &old
            {
                if cancel.is_cancelled() {
                    return Err(StoreOpError::Cancelled);
                }
                if note_by_id(&tx, &note_id(session, attempt))?.is_none() {
                    insert_note(&tx, session, attempt, note, now)?;
                }
            }
            tx.commit()?;
            Ok(())
        })
        .await
    }

    /// The note that `session` and `number` name ([`named_note`]).
    pub(crate) async fn puzzle_note(
        self: &Arc<Self>,
        session: String,
        number: u32,
        at: Option<i64>,
    ) -> Result<Option<PuzzleNote>, NotebookError> {
        self.run_db("puzzle_note", move |open, _max_entries, _cancel| {
            Ok(named_note(&open.connection, &session, number, at)?)
        })
        .await
    }

    /// The notes on the attempts of `session`.
    pub(crate) async fn puzzle_notes_of_session(
        self: &Arc<Self>,
        session: String,
    ) -> Result<Vec<PuzzleNote>, NotebookError> {
        self.run_db(
            "puzzle_notes_of_session",
            move |open, _max_entries, cancel| {
                read_notes(
                    &open.connection,
                    "WHERE n.SessionId = ?1 ORDER BY n.Attempt, n.At",
                    [session],
                    cancel,
                )
            },
        )
        .await
    }

    /// The notes on attempts that ended from `from` up to, but not at, `to`, oldest first.
    pub(crate) async fn puzzle_notes_between(
        self: &Arc<Self>,
        from: i64,
        to: i64,
    ) -> Result<Vec<PuzzleNote>, NotebookError> {
        self.run_db("puzzle_notes_between", move |open, _max_entries, cancel| {
            read_notes(
                &open.connection,
                "WHERE n.At >= ?1 AND n.At < ?2 ORDER BY n.At, n.Id",
                [from, to],
                cancel,
            )
        })
        .await
    }

    /// The player writes, changes or (`None`) removes the note that `session` and `number` name.
    /// `attempt` is the judged attempt while it is stored; without it only a note that exists can
    /// be changed. `Conflict` when the stored note is not the one `base` names.
    pub(crate) async fn write_puzzle_note(
        self: &Arc<Self>,
        (session, number): (String, u32),
        attempt: Option<AttemptRow>,
        note: Option<PracticeAttemptNote>,
        base: EditBase,
    ) -> Result<(), NotebookError> {
        let now = self.now_ms();
        let today = self.local_now().date();
        self.run_db("write_puzzle_note", move |open, _max_entries, cancel| {
            maybe_run_daily_backup(open, today, cancel);
            let tx = open.connection.unchecked_transaction()?;
            let at = attempt.as_ref().map(|attempt| attempt.at);
            let stored = named_note(&tx, &session, number, at)?;
            ensure_edit_base(base, stored.as_ref().map(|note| note.updated_at as f64))?;
            match (stored, attempt, note) {
                (None, None, _) => return Err(StoreOpError::Domain(NotebookError::NotFound)),
                (None, Some(_), None) => {}
                (None, Some(attempt), Some(note)) => {
                    add_note(&tx, &session, &attempt, &note, now)?;
                }
                (Some(stored), _, None) => delete_note(&tx, &stored.id)?,
                (Some(stored), _, Some(note)) => {
                    update_note(&tx, &stored.id, &note, now)?;
                    mark_player_write(&tx, OwnedTable::PuzzleNotes, &stored.id)?;
                }
            }
            tx.commit()?;
            Ok(())
        })
        .await
    }
}
