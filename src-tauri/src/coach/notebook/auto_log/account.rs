//! ChessRiddle puzzles solved on the website or in the app, in the automatic training log: one
//! entry a day, written and grown by the same rules as the entry of a practice session.
//!
//! The server holds the attempts. A pass reads the newest of them and hands each local day to
//! [`write_sessions`] as one session, so linking, ticking, growing and a deleted entry staying
//! deleted are those of every automatic entry. Attempts made in Studio are left out: this
//! computer's are practice sessions already, and another one has a log of its own. So are rated
//! Duels and Arenas, which are competition rather than planned training.

use std::{
    sync::{Arc, OnceLock},
    time::Duration,
};

use rusqlite::Connection;

use super::{
    auto_log_since, meta_ms, note_failure, set_meta_ms, write_sessions, LoggedSession, PassFailure,
    PassWritten, TrainingLogged, MAX_ACTIVE_GAP_MS,
};
use crate::{
    chessriddle::{AccountError, AccountOwner},
    chessriddle_training::history::{AccountAttempt, AnswerMode, AttemptPlace},
    coach::{
        notebook::{maybe_run_daily_backup, LocalDayFn, NotebookError, NotebookStore},
        practice_sessions::{LoggableSession, PracticeSurface, LEFT_OPEN_RESPONSE_MS},
    },
};

/// The ledger's session id of a day of account training is this and the date. The ids of practice
/// sessions are UUIDs or `run-<number>`. `SESSION_NOTE_SELECT` spells it too.
const ACCOUNT_DAY_PREFIX: &str = "account-";

/// The `NotebookMeta` key holding from when on account training is logged, in ms since the epoch:
/// the first pass, or the last one that found no account connected. Nothing older is logged, so
/// training the player already logged by hand is not counted again.
const SINCE_KEY: &str = "account_log_since";
/// The `NotebookMeta` key holding up to when the account was read last.
const READ_TO_KEY: &str = "account_log_read_to";

/// How far a pass reads back behind the last one: a day that was not over then is read whole, with
/// a day to spare for a clock set wrong and for answers that reach the server late.
const READ_AGAIN_MS: i64 = 48 * 60 * 60 * 1000;

/// A Coach turn, the Training page and a review reading its figures wait for the account, which may
/// be busy or offline.
const ACCOUNT_LOG_WAIT: Duration = Duration::from_secs(5);

/// What one pass over the account did.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct AccountPass {
    pub(crate) written: PassWritten,
    /// `false` when a connected account could not be read, so puzzles may be missing from the log.
    pub(crate) complete: bool,
}

impl From<PassWritten> for AccountPass {
    fn from(written: PassWritten) -> Self {
        Self {
            written,
            complete: true,
        }
    }
}

/// What a pass asks the account for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct ReadWindow {
    /// Automatic logging as the pass found it; switched since, the pass writes nothing.
    auto_since: i64,
    from: i64,
    to: i64,
    /// `from` lies behind the last read: its day is cut and was read whole before.
    first_day_is_cut: bool,
}

/// What to read now, `None` while automatic logging is off. The first call sets [`SINCE_KEY`].
fn read_window(conn: &Connection, now: i64) -> rusqlite::Result<Option<ReadWindow>> {
    let Some(auto_since) = auto_log_since(conn)? else {
        return Ok(None);
    };
    let since = match meta_ms(conn, SINCE_KEY)? {
        Some(since) => since,
        None => {
            set_meta_ms(conn, SINCE_KEY, now)?;
            now
        }
    }
    .max(auto_since);
    let again = meta_ms(conn, READ_TO_KEY)?.map(|read_to| read_to.saturating_sub(READ_AGAIN_MS));
    let from = again.map_or(since, |again| again.max(since));
    Ok(Some(ReadWindow {
        auto_since,
        from,
        to: now,
        first_day_is_cut: from > since,
    }))
}

/// Whether an attempt belongs in this log (see the module comment). One whose place the server does
/// not know may be Studio's.
fn counts_in_log(attempt: &AccountAttempt) -> bool {
    attempt.mode == AnswerMode::Training
        && matches!(attempt.place, AttemptPlace::Website | AttemptPlace::App)
}

/// The account's training as one session per local day, from `attempts`, oldest first.
///
/// An attempt counts the time since the answer before it, wherever that was given. After a break
/// of more than [`MAX_ACTIVE_GAP_MS`] it counts its own response time up to that bound, because a
/// day has many breaks; one of more than [`LEFT_OPEN_RESPONSE_MS`] is a puzzle left open and
/// counts none.
fn account_days(
    attempts: &[AccountAttempt],
    window: ReadWindow,
    local_day: &LocalDayFn,
) -> Vec<LoggableSession> {
    let cut_day = window
        .first_day_is_cut
        .then(|| local_day(window.from as f64))
        .flatten();
    let mut days: Vec<LoggableSession> = Vec::new();
    let mut before: Option<i64> = None;
    for attempt in attempts {
        let gap = before.map(|before| attempt.at.saturating_sub(before).max(0));
        before = Some(attempt.at);
        if !counts_in_log(attempt) {
            continue;
        }
        let Some(day) = local_day(attempt.at as f64) else {
            continue;
        };
        if cut_day == Some(day) {
            continue;
        }
        let active_ms = match gap {
            Some(gap) if gap <= MAX_ACTIVE_GAP_MS => gap,
            _ if attempt.time_ms > LEFT_OPEN_RESPONSE_MS => 0,
            _ => attempt.time_ms.min(MAX_ACTIVE_GAP_MS),
        };
        let id = format!("{ACCOUNT_DAY_PREFIX}{}", day.format("%Y-%m-%d"));
        match days.last_mut().filter(|last| last.id == id) {
            Some(last) => {
                last.ended_at = attempt.at;
                last.active_ms += active_ms;
                last.exercises += 1;
            }
            None => days.push(LoggableSession {
                id,
                surface: PracticeSurface::Chessriddle,
                started_at: attempt.at,
                ended_at: attempt.at,
                open: false,
                active_ms,
                exercises: 1,
            }),
        }
    }
    days
}

impl NotebookStore {
    async fn account_log_window(self: &Arc<Self>) -> Result<Option<ReadWindow>, NotebookError> {
        let now = self.now_ms();
        self.run_db("account_log_window", move |open, _max_entries, _cancel| {
            Ok(read_window(&open.connection, now)?)
        })
        .await
    }

    /// No account is connected: what it holds from before it is connected again is not logged.
    async fn restart_account_log(self: &Arc<Self>, now: i64) -> Result<(), NotebookError> {
        self.run_db("restart_account_log", move |open, _max_entries, _cancel| {
            Ok(set_meta_ms(&open.connection, SINCE_KEY, now)?)
        })
        .await
    }

    async fn write_account_log(
        self: &Arc<Self>,
        window: ReadWindow,
        days: Vec<LoggableSession>,
    ) -> Result<PassWritten, NotebookError> {
        let now = self.now_ms();
        let today = self.local_now().date();
        let local_day = self.local_day();
        let max_session_notes = self.max_session_notes;
        self.run_db("write_account_log", move |open, _max_entries, cancel| {
            if auto_log_since(&open.connection)? != Some(window.auto_since) {
                return Ok(PassWritten::default());
            }
            maybe_run_daily_backup(open, today, cancel);
            let tx = open.connection.unchecked_transaction()?;
            let days: Vec<LoggedSession> = days
                .into_iter()
                .map(LoggedSession::from)
                .filter(LoggedSession::is_long_enough)
                .collect();
            let written = write_sessions(&tx, &days, &*local_day, now, max_session_notes)?;
            // A pass that asked earlier and answers later does not take the mark back.
            let read_to = meta_ms(&tx, READ_TO_KEY)?.map_or(window.to, |mark| mark.max(window.to));
            set_meta_ms(&tx, READ_TO_KEY, read_to)?;
            tx.commit()?;
            Ok(written)
        })
        .await
    }
}

/// Writes the entries of the ChessRiddle puzzles solved on the website or in the app since the last
/// pass (see the module comment). An account that cannot be read now writes nothing and is read
/// from the same moment by the next pass. `trigger` names what ran the pass in the line a failure
/// logs.
pub(crate) async fn log_account_training(
    account: Option<&OnceLock<AccountOwner>>,
    notebook: &Arc<NotebookStore>,
    trigger: &str,
) -> Result<AccountPass, NotebookError> {
    let Some(owner) = account.and_then(OnceLock::get) else {
        return Ok(PassWritten::default().into());
    };
    let report = |error: &NotebookError| {
        if *error != NotebookError::Cancelled {
            note_failure(PassFailure::Notebook(*error), trigger);
        }
    };
    let Some(window) = notebook
        .account_log_window()
        .await
        .inspect_err(report)?
        // Nothing to read yet: the pass that sets where logging starts.
        .filter(|window| window.from < window.to)
    else {
        return Ok(PassWritten::default().into());
    };
    let read = tokio::time::timeout(
        ACCOUNT_LOG_WAIT,
        owner.attempts_of_period(window.from, window.to),
    )
    .await
    .unwrap_or(Err(AccountError::Busy));
    match read {
        Ok(period) => {
            if period.truncated {
                log::warn!(
                    "notebook: the account left out older attempts since {}; they are not logged",
                    window.from
                );
            }
            let days = account_days(&period.attempts, window, &notebook.local_day());
            notebook
                .write_account_log(window, days)
                .await
                .map(AccountPass::from)
        }
        Err(AccountError::NotConnected) => notebook
            .restart_account_log(window.to)
            .await
            .map(|()| PassWritten::default().into()),
        Err(error) => {
            log::warn!(
                "notebook: puzzles solved elsewhere not logged after {trigger}: {error:?}; the \
                 next pass tries again"
            );
            Ok(AccountPass {
                written: PassWritten::default(),
                complete: false,
            })
        }
    }
    .inspect_err(report)
}

/// Logs the ChessRiddle puzzles solved on the website or in the app, for the Training page that
/// opens and for the training figures of a review. Incomplete when a connected account could not be
/// read; a notebook error is returned.
#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_log_account_training(
    state: tauri::State<'_, crate::StudioState>,
) -> Result<TrainingLogged, NotebookError> {
    log_account_training(
        Some(&state.chessriddle),
        &state.notebook,
        "the Training page opening or a review reading its figures",
    )
    .await
    .map(|pass| TrainingLogged::new(pass.written, pass.complete))
}

#[cfg(test)]
mod tests;
