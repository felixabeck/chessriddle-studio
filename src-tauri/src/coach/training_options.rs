//! `training_options`: what the player can train with, read by the personal Coach when a question
//! is about how to train (`docs/coach.md`, "Ways to train").
//!
//! The text is one embedded reference (`training_options.md`), sent only when the model asks for
//! it, so an ordinary question does not carry it. Its first line says whether a ChessRiddle
//! account is connected on this computer: yes, no or not known, and nothing else of the account.

use std::{
    sync::{Arc, OnceLock},
    time::Duration,
};

use serde_json::json;
use tokio_util::sync::CancellationToken;

use super::{
    backend::{ToolCall, ToolSpec},
    error::CoachError,
    personal::PersonalActivity,
    personal_tools::bound_tool_result,
};
use crate::chessriddle::AccountOwner;

pub(crate) const TRAINING_OPTIONS: &str = "training_options";

/// The reference itself. It names the website's rules, so it changes with them.
const OPTIONS: &str = include_str!("training_options.md");

/// The account's owner serves one request at a time, so a running request of the training tab
/// can hold the answer back. The options do not wait longer for it.
const ACCOUNT_WAIT: Duration = Duration::from_secs(3);

/// `training_options`, in every personal turn.
pub(crate) fn tool_specs() -> Vec<ToolSpec> {
    vec![ToolSpec {
        name: TRAINING_OPTIONS,
        description: "What the player can train with in Studio and what each way is good for: \
                      offline puzzles, ChessRiddle and its modes, endgames, repertoire practice, \
                      own lessons and playing, with what is free, what needs an account and how \
                      ChessRiddle judges an answer. Also says whether a ChessRiddle account is \
                      connected.",
        parameters: json!({
            "type": "object",
            "properties": {},
            "additionalProperties": false
        }),
    }]
}

/// The executor of `training_options` for one personal turn.
pub(crate) struct TrainingOptionsTool {
    account: Option<Arc<OnceLock<AccountOwner>>>,
    turn_id: String,
    cancellation: CancellationToken,
}

impl TrainingOptionsTool {
    pub(crate) fn new(
        account: Option<Arc<OnceLock<AccountOwner>>>,
        turn_id: String,
        cancellation: CancellationToken,
    ) -> Self {
        Self {
            account,
            turn_id,
            cancellation,
        }
    }

    /// Runs `call` when it is `training_options`; `None` for any other tool. It takes no
    /// arguments, so whatever a model sends along is ignored.
    pub(crate) async fn execute(
        &self,
        call: &ToolCall,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Option<Result<String, CoachError>> {
        (call.name == TRAINING_OPTIONS).then_some(())?;
        on_activity(PersonalActivity::reading_training_options());
        let connected = tokio::select! {
            biased;
            () = self.cancellation.cancelled() => return Some(Err(CoachError::Cancelled)),
            connected = self.connected() => connected,
        };
        Some(Ok(bound_tool_result(
            "training_options_result",
            &format!("{}\n\n{OPTIONS}", account_line(connected)),
        )))
    }

    /// Whether an account is connected; `None` when this cannot be told.
    async fn connected(&self) -> Option<bool> {
        let owner = self.account.as_ref()?.get()?;
        match tokio::time::timeout(ACCOUNT_WAIT, owner.is_connected()).await {
            Ok(Ok(connected)) => Some(connected),
            Ok(Err(error)) => {
                log::warn!(
                    "personal_coach: account state unknown for training options (turn_id={}): \
                     {error:?}",
                    self.turn_id
                );
                None
            }
            Err(_) => {
                log::warn!(
                    "personal_coach: account state timed out for training options (turn_id={})",
                    self.turn_id
                );
                None
            }
        }
    }
}

fn account_line(connected: Option<bool>) -> &'static str {
    match connected {
        Some(true) => "ChessRiddle account: connected. Do not suggest connecting it.",
        Some(false) => "ChessRiddle account: not connected.",
        None => {
            "ChessRiddle account: not known whether one is connected. Ask before you suggest \
             connecting one."
        }
    }
}

#[cfg(test)]
pub(crate) mod tests;
