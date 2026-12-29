//! The repertoire moves the player keeps on purpose although ChessDB scores them lower
//! (schema 25, `d-20261229-06`).
//!
//! The Coach writes one when the player says so ([`NotebookStore::coach_keep_repertoire_move`]);
//! the window reads them all and leaves such a move out of the worse moves a check lists while its
//! loss stays within the agreed amount. A move is its position and the position after it, as the
//! window names both (`getBoardState`): native code compares these keys and computes none.

use std::sync::Arc;

use rusqlite::{params, Connection, Row};
use serde::Serialize;
use specta::Type;

use super::{NotebookError, NotebookStore, StoreOpError};
use crate::StudioState;

/// The most kept moves; a new one past it is refused.
pub(crate) const MAX_KEPT_MOVES: i64 = 5_000;

/// Schema 25: the kept moves, and `CoachChanges` rebuilt without the CHECKs of `Action` and
/// `EntryKind`: reading a change tests both words, and each new word cost a rebuild of the table.
pub(super) const V25_ADDITIONS_SQL: &str = "\
    CREATE TABLE KeptRepertoireMoves ( \
        Id TEXT PRIMARY KEY NOT NULL, \
        Position TEXT NOT NULL, \
        After TEXT NOT NULL, \
        San TEXT NOT NULL, \
        LossCp INTEGER NOT NULL CHECK (LossCp >= 0), \
        AgainIfWorseByCp INTEGER NOT NULL CHECK (AgainIfWorseByCp > 0), \
        Writer TEXT NOT NULL DEFAULT 'user' CHECK (Writer IN ('user', 'coach')), \
        CoachChangeId TEXT, \
        CreatedAt INTEGER NOT NULL, \
        UpdatedAt INTEGER NOT NULL \
    ); \
    CREATE TABLE CoachChanges_v25 ( \
        Seq INTEGER PRIMARY KEY AUTOINCREMENT, \
        Id TEXT NOT NULL UNIQUE, \
        ChangedAt INTEGER NOT NULL, \
        TurnId TEXT NOT NULL, \
        Action TEXT NOT NULL, \
        EntryId TEXT NOT NULL, \
        EntryKind TEXT NOT NULL, \
        EntryTitle TEXT NOT NULL, \
        PreviousTitle TEXT, \
        PreviousBody TEXT, \
        PreviousGroup TEXT, \
        PreviousWriter TEXT CHECK (PreviousWriter IS NULL OR PreviousWriter IN ('user', 'coach')), \
        PreviousCoachChangeId TEXT, \
        PreviousGameNote TEXT, \
        PreviousGame TEXT, \
        PreviousRow TEXT, \
        PreviousWhenToUse TEXT, \
        PreviousLesson TEXT, \
        Undone INTEGER NOT NULL DEFAULT 0 CHECK (Undone IN (0, 1)) \
    ); \
    INSERT INTO CoachChanges_v25 ( \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, PreviousCoachChangeId, \
        PreviousGameNote, PreviousGame, PreviousRow, PreviousWhenToUse, PreviousLesson, Undone \
    ) \
    SELECT \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, PreviousCoachChangeId, \
        PreviousGameNote, PreviousGame, PreviousRow, PreviousWhenToUse, PreviousLesson, Undone \
    FROM CoachChanges; \
    DROP TABLE CoachChanges; \
    ALTER TABLE CoachChanges_v25 RENAME TO CoachChanges; \
    CREATE INDEX CoachChangesByTurn \
        ON CoachChanges(TurnId, Seq DESC); \
    CREATE INDEX CoachChangesByEntry \
        ON CoachChanges(EntryId, Seq DESC);";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct KeptRepertoireMove {
    pub(crate) position: String,
    /// The position after the move, which tells it apart in its position.
    pub(crate) after: String,
    pub(crate) san: String,
    /// What the move lost against ChessDB's best one when it was kept, in centipawns.
    pub(crate) loss_cp: u32,
    /// It is listed again once it loses more than `loss_cp` and this together.
    pub(crate) again_if_worse_by_cp: u32,
}

/// The row's key. Neither position holds a `|`: both are the first fields of a FEN.
pub(super) fn kept_move_id(position: &str, after: &str) -> String {
    format!("{position}|{after}")
}

fn row_to_move(row: &Row<'_>) -> rusqlite::Result<KeptRepertoireMove> {
    Ok(KeptRepertoireMove {
        position: row.get(0)?,
        after: row.get(1)?,
        san: row.get(2)?,
        loss_cp: row.get(3)?,
        again_if_worse_by_cp: row.get(4)?,
    })
}

/// Writes `kept` under `id`, over the row there is; a new one while there is room.
pub(super) fn store_kept_move(
    conn: &Connection,
    id: &str,
    kept: &KeptRepertoireMove,
    is_new: bool,
    now: i64,
) -> Result<(), StoreOpError<NotebookError>> {
    if is_new {
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM KeptRepertoireMoves", [], |row| {
            row.get(0)
        })?;
        if count >= MAX_KEPT_MOVES {
            return Err(StoreOpError::Domain(NotebookError::Full));
        }
    }
    conn.execute(
        "INSERT INTO KeptRepertoireMoves \
             (Id, Position, After, San, LossCp, AgainIfWorseByCp, CreatedAt, UpdatedAt) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7) \
         ON CONFLICT(Id) DO UPDATE SET San = excluded.San, LossCp = excluded.LossCp, \
             AgainIfWorseByCp = excluded.AgainIfWorseByCp, UpdatedAt = excluded.UpdatedAt",
        params![
            id,
            kept.position,
            kept.after,
            kept.san,
            kept.loss_cp,
            kept.again_if_worse_by_cp,
            now
        ],
    )?;
    Ok(())
}

pub(super) fn delete_kept_move(conn: &Connection, id: &str) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM KeptRepertoireMoves WHERE Id = ?1", [id])?;
    Ok(())
}

impl NotebookStore {
    /// Every kept move, in the order they were first kept.
    pub(crate) async fn kept_repertoire_moves(
        self: &Arc<Self>,
    ) -> Result<Vec<KeptRepertoireMove>, NotebookError> {
        self.run_db("kept_repertoire_moves", |open, _max_entries, _cancel| {
            let mut select = open.connection.prepare(
                "SELECT Position, After, San, LossCp, AgainIfWorseByCp FROM KeptRepertoireMoves \
                 ORDER BY CreatedAt, Id",
            )?;
            let moves = select
                .query_map([], row_to_move)?
                .collect::<rusqlite::Result<_>>()?;
            Ok(moves)
        })
        .await
    }
}

/// The repertoire moves the player keeps on purpose, for the results of a ChessDB check.
#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_kept_repertoire_moves(
    state: tauri::State<'_, StudioState>,
) -> Result<Vec<KeptRepertoireMove>, NotebookError> {
    state.notebook.kept_repertoire_moves().await
}
