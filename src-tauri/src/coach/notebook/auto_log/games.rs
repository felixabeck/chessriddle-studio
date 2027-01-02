//! The player's own games in the automatic training log: the online games they played, and the time
//! they worked on their finished games.
//!
//! The renderer knows both. It finds the played games in the databases of the connected accounts and
//! measures the work on a board; native decides what is logged. A game is one entry, known by its start
//! and its players ([`played_game_id`]), so sending it again changes nothing, also after the player
//! wrote comments into it. The time on a game arrives as segments whose time only
//! grows, so a segment sent again never counts twice; the segments of a day and game are one
//! session, written by the rules of every other one.

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::{collections::HashSet, sync::Arc};

use super::{
    auto_log_since, meta_ms, refresh_task_progress, set_auto_log_tx, set_meta_ms, write_sessions,
    LoggedSession, PassWritten, UNTOUCHED_ENTRY,
};
use crate::coach::{
    game_content_id::hex_sha256,
    notebook::{
        calendar::format_date, maybe_run_daily_backup, truncate_chars, validate_id, NotebookError,
        NotebookStore, TrainingActivity, MAX_SESSION_MINUTES,
    },
    review_cache::{is_valid_sha256_hex, ReviewTimeClass},
    sqlite_store::valid_renderer_time,
};

/// The ledger's id of a played game starts with this ([`played_game_id`]).
const PLAYED_PREFIX: &str = "played-";
/// Until Studio 1.23 the ledger's id of a played game was this and its content id. That id covers the
/// comments too, so a game commented on between two passes was logged again
/// ([`adopt_content_id_entries`]).
const CONTENT_ID_PREFIX: &str = "game-";
/// The ledger's id of the work on a game on one day is this, the date and the game's key.
const ANALYSIS_PREFIX: &str = "analysis-";

/// The `NotebookMeta` key holding from when on played games are logged, in ms since the epoch: the
/// first time they were asked for. Nothing older is logged, so a game the player already logged by
/// hand is not counted again.
const GAMES_SINCE_KEY: &str = "games_log_since";
/// The `NotebookMeta` key holding since when blitz and bullet games count too; no row: they do not.
const FAST_GAMES_SINCE_KEY: &str = "fast_games_log_since";

/// The most games one call carries.
const MAX_GAMES_PER_CALL: usize = 500;
/// The most segments one call carries.
const MAX_SEGMENTS_PER_CALL: usize = 50;
/// The most characters of what an entry is about.
const MAX_ENTRY_SUBJECT_CHARS: usize = 200;
/// How long a segment is kept; its entry keeps the minutes.
const KEEP_SEGMENTS_MS: i64 = 31 * 24 * 60 * 60 * 1000;
const MAX_ENTRY_MS: i64 = MAX_SESSION_MINUTES as i64 * 60_000;

/// What Studio logs by itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AutoLogSettings {
    /// Whether anything is logged by itself.
    pub(crate) on: bool,
    /// Whether online blitz and bullet games count, beside rapid and classical ones.
    pub(crate) fast_games: bool,
}

/// One finished online game of the player.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PlayedGameInput {
    /// The game's content id, a SHA-256 in hexadecimal: changes with every comment, so it only finds
    /// the entry an earlier version wrote.
    pub(crate) content_id: String,
    pub(crate) started_at: f64,
    /// The time both sides spent, by the game's clocks.
    pub(crate) played_ms: u32,
    pub(crate) time_class: ReviewTimeClass,
    pub(crate) white: String,
    pub(crate) black: String,
}

/// The time spent on one of the player's games in one go, as far as it has come.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AnalysisSegmentInput {
    pub(crate) id: String,
    /// The game's analysis key, a SHA-256 in hexadecimal.
    pub(crate) game_key: String,
    pub(crate) white: String,
    pub(crate) black: String,
    pub(crate) last_at: f64,
    pub(crate) active_ms: u32,
}

/// "White – Black", as an entry about a game shows it.
fn players(white: &str, black: &str) -> String {
    let name = |raw: &str| {
        let clean: String = raw
            .chars()
            .map(|c| if c.is_control() { ' ' } else { c })
            .collect();
        match clean.trim() {
            "" => "?".to_owned(),
            name => truncate_chars(name, MAX_ENTRY_SUBJECT_CHARS / 2 - 2),
        }
    };
    format!("{} – {}", name(white), name(black))
}

fn read_settings(conn: &Connection) -> rusqlite::Result<AutoLogSettings> {
    Ok(AutoLogSettings {
        on: auto_log_since(conn)?.is_some(),
        fast_games: meta_ms(conn, FAST_GAMES_SINCE_KEY)?.is_some(),
    })
}

/// From when on played games are logged, `None` while the log is off. The first call sets it.
fn games_since(conn: &Connection, now: i64) -> rusqlite::Result<Option<i64>> {
    let Some(auto_since) = auto_log_since(conn)? else {
        return Ok(None);
    };
    let since = match meta_ms(conn, GAMES_SINCE_KEY)? {
        Some(since) => since,
        None => {
            set_meta_ms(conn, GAMES_SINCE_KEY, now)?;
            now
        }
    };
    Ok(Some(since.max(auto_since)))
}

/// What makes a played game the same one on every pass: when it started and who played. Nothing the
/// player adds to the game changes either, and no one starts two games against the same opponent in
/// the same second.
fn played_game_id(started_at: i64, white: &str, black: &str) -> String {
    let players = hex_sha256(format!("{white}\0{black}").as_bytes());
    format!("{PLAYED_PREFIX}{started_at}-{players}")
}

/// Gives `session`, a played game not logged under its own id yet, the entry an earlier version
/// logged under `content_id`, and removes the further entries the same game got each time a comment
/// was written into it: the untouched ones of its day, players and minutes. An entry the player
/// changed stays, and so does one that belongs to another game of this pass (`listed_ids`, as
/// an earlier version's ledger named them). Answers how
/// many it removed.
fn adopt_content_id_entries(
    conn: &Connection,
    session: &LoggedSession,
    content_id: &str,
    listed_ids: &HashSet<String>,
    date: &str,
    now: i64,
) -> rusqlite::Result<u32> {
    let known: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM AutoLoggedSessions WHERE PracticeSessionId = ?1)",
        [&session.id],
        |row| row.get(0),
    )?;
    if known {
        return Ok(0);
    }
    let own = format!("{CONTENT_ID_PREFIX}{content_id}");
    struct Earlier {
        id: String,
        note_id: Option<String>,
        task_id: Option<String>,
        untouched: bool,
    }
    // The one to keep comes first: an entry over a deleted one, then one the player changed.
    let earlier: Vec<Earlier> = conn
        .prepare_cached(&format!(
            "SELECT l.PracticeSessionId, n.Id, n.TaskId, {UNTOUCHED_ENTRY} AS Untouched \
             FROM AutoLoggedSessions l LEFT JOIN TrainingSessionNotes n ON n.Id = l.NoteId \
             WHERE l.PracticeSessionId = ?1 \
                 OR (l.PracticeSessionId LIKE '{CONTENT_ID_PREFIX}%' AND n.Source = ?2 \
                     AND n.Date = ?3 AND n.Subject = ?4 AND l.Minutes = ?5) \
             ORDER BY n.Id IS NULL, Untouched, l.PracticeSessionId <> ?1, l.LoggedAt"
        ))?
        .query_map(
            params![
                own,
                session.activity.key(),
                date,
                session.subject,
                session.minutes()
            ],
            |row| {
                Ok(Earlier {
                    id: row.get(0)?,
                    note_id: row.get(1)?,
                    task_id: row.get(2)?,
                    untouched: row.get(3)?,
                })
            },
        )?
        .collect::<rusqlite::Result<_>>()?;
    let mut earlier = earlier
        .into_iter()
        .filter(|entry| entry.id == own || !listed_ids.contains(&entry.id));
    let Some(kept) = earlier.next() else {
        return Ok(0);
    };
    conn.execute(
        "UPDATE AutoLoggedSessions SET PracticeSessionId = ?2 WHERE PracticeSessionId = ?1",
        params![kept.id, session.id],
    )?;
    let mut removed = 0;
    for entry in earlier.filter(|entry| entry.untouched) {
        conn.execute(
            "DELETE FROM AutoLoggedSessions WHERE PracticeSessionId = ?1",
            [&entry.id],
        )?;
        conn.execute(
            "DELETE FROM TrainingSessionNotes WHERE Id = ?1",
            params![entry.note_id],
        )?;
        refresh_task_progress(conn, entry.task_id.as_deref(), now)?;
        removed += 1;
    }
    Ok(removed)
}

/// The session of a played game; `None` when it is not logged. An invalid one is left out alone,
/// with a warning.
fn game_session(
    game: &PlayedGameInput,
    since: i64,
    fast_since: Option<i64>,
) -> Option<LoggedSession> {
    let Some(started_at) = valid_renderer_time(game.started_at) else {
        log::warn!("notebook: a played game without a readable start is not logged");
        return None;
    };
    if !is_valid_sha256_hex(&game.content_id) {
        log::warn!("notebook: a played game without a valid id is not logged");
        return None;
    }
    let counts_from = match game.time_class {
        ReviewTimeClass::Rapid | ReviewTimeClass::Classical => since,
        ReviewTimeClass::Blitz | ReviewTimeClass::Bullet => since.max(fast_since?),
    };
    if started_at < counts_from || game.played_ms == 0 {
        return None;
    }
    let active_ms = i64::from(game.played_ms).min(MAX_ENTRY_MS);
    Some(LoggedSession {
        id: played_game_id(started_at, &game.white, &game.black),
        activity: TrainingActivity::OnlineGames,
        started_at,
        ended_at: started_at + active_ms,
        open: false,
        active_ms,
        exercises: None,
        subject: Some(players(&game.white, &game.black)),
    })
}

/// The work on own games kept since `since`, one session per local day and game.
pub(super) fn analysis_sessions(
    conn: &Connection,
    since: i64,
) -> rusqlite::Result<Vec<LoggedSession>> {
    conn.prepare_cached(
        "SELECT Date, GameKey, MIN(LastAt), MAX(LastAt), SUM(ActiveMs), MAX(Subject) \
         FROM AnalysisTime WHERE LastAt >= ?1 GROUP BY Date, GameKey ORDER BY MIN(LastAt) ASC",
    )?
    .query_map([since], |row| {
        let date: String = row.get(0)?;
        let key: String = row.get(1)?;
        Ok(LoggedSession {
            id: format!("{ANALYSIS_PREFIX}{date}-{key}"),
            activity: TrainingActivity::GameAnalysis,
            started_at: row.get(2)?,
            ended_at: row.get(3)?,
            // Nothing says when the work ended: a short one waits until the pause is long enough.
            open: true,
            active_ms: row.get(4)?,
            exercises: None,
            subject: row.get(5)?,
        })
    })?
    .collect()
}

impl NotebookStore {
    pub(crate) async fn auto_log_settings(
        self: &Arc<Self>,
    ) -> Result<AutoLogSettings, NotebookError> {
        self.run_db("auto_log_settings", |open, _max_entries, _cancel| {
            Ok(read_settings(&open.connection)?)
        })
        .await
    }

    /// Changes what is given; answers what is stored now. Fast games count from the moment they are
    /// switched on.
    pub(crate) async fn set_auto_log_settings(
        self: &Arc<Self>,
        on: Option<bool>,
        fast_games: Option<bool>,
    ) -> Result<AutoLogSettings, NotebookError> {
        let now = self.now_ms();
        self.run_db(
            "set_auto_log_settings",
            move |open, _max_entries, _cancel| {
                let tx = open.connection.unchecked_transaction()?;
                if let Some(on) = on {
                    set_auto_log_tx(&tx, on, now)?;
                }
                match fast_games {
                    Some(true) if meta_ms(&tx, FAST_GAMES_SINCE_KEY)?.is_none() => {
                        set_meta_ms(&tx, FAST_GAMES_SINCE_KEY, now)?;
                    }
                    Some(false) => {
                        tx.execute(
                            "DELETE FROM NotebookMeta WHERE Key = ?1",
                            [FAST_GAMES_SINCE_KEY],
                        )?;
                    }
                    _ => {}
                }
                let stored = read_settings(&tx)?;
                tx.commit()?;
                Ok(stored)
            },
        )
        .await
    }

    async fn played_games_since(self: &Arc<Self>) -> Result<Option<i64>, NotebookError> {
        let now = self.now_ms();
        self.run_db("played_games_since", move |open, _max_entries, _cancel| {
            Ok(games_since(&open.connection, now)?)
        })
        .await
    }

    async fn log_played_games(
        self: &Arc<Self>,
        games: Vec<PlayedGameInput>,
    ) -> Result<PassWritten, NotebookError> {
        if games.len() > MAX_GAMES_PER_CALL {
            return Err(NotebookError::InvalidInput);
        }
        let now = self.now_ms();
        let today = self.local_now().date();
        let local_day = self.local_day();
        let max_session_notes = self.max_session_notes;
        self.run_db("log_played_games", move |open, _max_entries, cancel| {
            maybe_run_daily_backup(open, today, cancel);
            let tx = open.connection.unchecked_transaction()?;
            let Some(since) = games_since(&tx, now)? else {
                return Ok(PassWritten::default());
            };
            let fast_since = meta_ms(&tx, FAST_GAMES_SINCE_KEY)?;
            let listed_ids: HashSet<String> = games
                .iter()
                .map(|game| format!("{CONTENT_ID_PREFIX}{}", game.content_id))
                .collect();
            let mut sessions = Vec::with_capacity(games.len());
            let mut removed = 0;
            for game in &games {
                let Some(session) = game_session(game, since, fast_since) else {
                    continue;
                };
                if let Some(day) = local_day(session.started_at as f64) {
                    removed += adopt_content_id_entries(
                        &tx,
                        &session,
                        &game.content_id,
                        &listed_ids,
                        &format_date(day),
                        now,
                    )?;
                }
                sessions.push(session);
            }
            let mut written = write_sessions(&tx, &sessions, &*local_day, now, max_session_notes)?;
            // A removed repeat changes the log as an updated entry does: the page reads it again.
            written.updated += removed;
            tx.commit()?;
            Ok(written)
        })
        .await
    }

    /// Keeps the segments that arrived; `false` while nothing is logged by itself.
    async fn keep_analysis_time(
        self: &Arc<Self>,
        segments: Vec<AnalysisSegmentInput>,
    ) -> Result<bool, NotebookError> {
        if segments.len() > MAX_SEGMENTS_PER_CALL {
            return Err(NotebookError::InvalidInput);
        }
        let now = self.now_ms();
        let local_day = self.local_day();
        self.run_db("keep_analysis_time", move |open, _max_entries, _cancel| {
            let Some(since) = auto_log_since(&open.connection)? else {
                return Ok(false);
            };
            let tx = open.connection.unchecked_transaction()?;
            tx.execute(
                "DELETE FROM AnalysisTime WHERE LastAt < ?1",
                [now - KEEP_SEGMENTS_MS],
            )?;
            for segment in segments {
                let last_at = valid_renderer_time(segment.last_at);
                let day = last_at.and_then(|at| local_day(at as f64));
                let (Some(last_at), Some(day), true, true) = (
                    last_at,
                    day,
                    validate_id(&segment.id).is_ok(),
                    is_valid_sha256_hex(&segment.game_key),
                ) else {
                    log::warn!("notebook: an invalid segment of work on a game is not logged");
                    continue;
                };
                if last_at < since {
                    continue;
                }
                // The day stays the first one: the renderer starts a new segment on a new day.
                tx.execute(
                    "INSERT INTO AnalysisTime (Segment, Date, GameKey, Subject, ActiveMs, LastAt) \
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6) \
                     ON CONFLICT(Segment) DO UPDATE SET \
                         ActiveMs = MAX(ActiveMs, excluded.ActiveMs), \
                         LastAt = MAX(LastAt, excluded.LastAt)",
                    params![
                        segment.id,
                        day.format("%Y-%m-%d").to_string(),
                        segment.game_key,
                        players(&segment.white, &segment.black),
                        i64::from(segment.active_ms).min(MAX_ENTRY_MS),
                        last_at,
                    ],
                )?;
            }
            tx.commit()?;
            Ok(true)
        })
        .await
    }

    async fn record_analysis_time(
        self: &Arc<Self>,
        segments: Vec<AnalysisSegmentInput>,
    ) -> Result<PassWritten, NotebookError> {
        if !self.keep_analysis_time(segments).await? {
            return Ok(PassWritten::default());
        }
        self.write_auto_log(Vec::new()).await
    }
}

#[cfg(test)]
impl NotebookStore {
    pub(crate) async fn auto_log_on(self: &Arc<Self>) -> Result<bool, NotebookError> {
        Ok(self.auto_log_settings().await?.on)
    }

    pub(crate) async fn set_auto_log(self: &Arc<Self>, on: bool) -> Result<bool, NotebookError> {
        Ok(self.set_auto_log_settings(Some(on), None).await?.on)
    }
}

/// What Studio logs by itself.
#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_get_auto_log(
    state: tauri::State<'_, crate::StudioState>,
) -> Result<AutoLogSettings, NotebookError> {
    state.notebook.auto_log_settings().await
}

/// Switches the automatic training log, or the counting of fast games, on (from now) or off;
/// answers what is stored.
#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_set_auto_log(
    settings: AutoLogSettings,
    state: tauri::State<'_, crate::StudioState>,
) -> Result<AutoLogSettings, NotebookError> {
    state
        .notebook
        .set_auto_log_settings(Some(settings.on), Some(settings.fast_games))
        .await
}

/// From when on the player's online games are logged, in ms since the epoch; `None` while nothing is
/// logged by itself.
#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_played_games_since(
    state: tauri::State<'_, crate::StudioState>,
) -> Result<Option<f64>, NotebookError> {
    let since = state.notebook.played_games_since().await?;
    Ok(since.map(|since| since as f64))
}

/// Logs the online games not logged yet, and answers how many entries were written, or removed
/// as repeats of one game. Games that do
/// not count are left out.
#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_log_played_games(
    games: Vec<PlayedGameInput>,
    state: tauri::State<'_, crate::StudioState>,
) -> Result<u32, NotebookError> {
    let written = state.notebook.log_played_games(games).await?;
    Ok(written.created + written.updated)
}

/// Keeps the time spent on the player's own games and logs it; answers how many entries were written
/// or changed. Sending a segment again is harmless.
#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_record_analysis_time(
    segments: Vec<AnalysisSegmentInput>,
    state: tauri::State<'_, crate::StudioState>,
) -> Result<u32, NotebookError> {
    let written = state.notebook.record_analysis_time(segments).await?;
    Ok(written.created + written.updated)
}

#[cfg(test)]
mod tests;
