//! The coordinates trainer's finished rounds on the account. The round itself is played in the
//! renderer, as on the website; only its result goes out.

use crate::chessriddle::AccountError;
use serde::{Deserialize, Serialize};
use specta::Type;

/// The website's route for a finished round.
pub(crate) const COORDINATES_SUBMIT_ROUTE: &str = "/coordinates/submit";
/// Mirrors the server's bound on the score of one 30-second round.
const MAX_COORDINATES_SCORE: u32 = 50;

/// What a coordinates round asks for. The names are the server's.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum CoordinatesMode {
    /// A square's name is shown; the player clicks the square.
    FindSquare,
    /// A square is marked; the player picks its name.
    NameSquare,
}

/// A 30-second round played to its end. The server knows rounds of no other length.
#[derive(Clone, Debug, Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CoordinatesSubmission {
    pub mode: CoordinatesMode,
    pub score: u32,
    /// One UUID per round: the server stores a repeated submission only once.
    pub attempt_id: String,
    /// When the round ended, in milliseconds since the epoch.
    pub finished_at: f64,
}

/// What the server answered to a saved round.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CoordinatesSaved {
    /// The round beat the account's best score in its mode.
    pub new_record: bool,
}

#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct CoordinatesBody {
    mode: CoordinatesMode,
    score: u32,
    client_attempt_id: uuid::Uuid,
    played_at: String,
}

pub(crate) fn coordinates_body(
    request: &CoordinatesSubmission,
) -> Result<CoordinatesBody, AccountError> {
    if request.score > MAX_COORDINATES_SCORE || !request.finished_at.is_finite() {
        return Err(AccountError::InvalidRequest);
    }
    let played_at = chrono::DateTime::from_timestamp_millis(request.finished_at as i64)
        .ok_or(AccountError::InvalidRequest)?;
    Ok(CoordinatesBody {
        mode: request.mode,
        score: request.score,
        client_attempt_id: uuid::Uuid::parse_str(&request.attempt_id)
            .map_err(|_| AccountError::InvalidRequest)?,
        played_at: played_at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
    })
}

/// The server's answer to a saved round: 201 for a new one, 200 for one it already had.
pub(crate) fn coordinates_saved(
    status: u16,
    body: &[u8],
) -> Result<CoordinatesSaved, AccountError> {
    #[derive(Deserialize)]
    struct Wire {
        is_new_record: bool,
    }
    if !matches!(status, 200 | 201) {
        return Err(super::server_error(status, body));
    }
    serde_json::from_slice::<Wire>(body)
        .map(|wire| CoordinatesSaved {
            new_record: wire.is_new_record,
        })
        .map_err(|_| AccountError::Server)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ATTEMPT: &str = "550e8400-e29b-41d4-a716-446655440000";

    fn submission() -> CoordinatesSubmission {
        CoordinatesSubmission {
            mode: CoordinatesMode::FindSquare,
            score: 23,
            attempt_id: ATTEMPT.into(),
            finished_at: 1_765_620_000_250.0,
        }
    }

    #[test]
    fn a_round_is_sent_in_the_servers_words() {
        assert_eq!(
            serde_json::to_value(coordinates_body(&submission()).unwrap()).unwrap(),
            serde_json::json!({
                "mode": "findSquare",
                "score": 23,
                "client_attempt_id": ATTEMPT,
                "played_at": "2025-12-13T10:00:00.250Z",
            })
        );
        let named = CoordinatesSubmission {
            mode: CoordinatesMode::NameSquare,
            ..submission()
        };
        assert_eq!(
            serde_json::to_value(coordinates_body(&named).unwrap()).unwrap()["mode"],
            "nameSquare"
        );
    }

    #[test]
    fn a_round_the_server_would_refuse_is_not_sent() {
        let highest = CoordinatesSubmission {
            score: MAX_COORDINATES_SCORE,
            ..submission()
        };
        assert!(coordinates_body(&highest).is_ok());
        for refused in [
            CoordinatesSubmission {
                score: MAX_COORDINATES_SCORE + 1,
                ..submission()
            },
            CoordinatesSubmission {
                attempt_id: "round-1".into(),
                ..submission()
            },
            CoordinatesSubmission {
                finished_at: f64::NAN,
                ..submission()
            },
            CoordinatesSubmission {
                finished_at: f64::MAX,
                ..submission()
            },
        ] {
            assert_eq!(
                coordinates_body(&refused),
                Err(AccountError::InvalidRequest),
                "{refused:?}"
            );
        }
    }

    #[test]
    fn a_saved_round_and_its_repetition_answer_alike() {
        let body = br#"{"id":7,"mode":"findSquare","score":23,"created_at":"2025-12-13T10:00:00Z","is_new_record":true}"#;
        for status in [200, 201] {
            assert_eq!(
                coordinates_saved(status, body),
                Ok(CoordinatesSaved { new_record: true })
            );
        }
        assert_eq!(coordinates_saved(201, b"{}"), Err(AccountError::Server));
        assert_eq!(
            coordinates_saved(
                403,
                br#"{"error":{"code":"FORBIDDEN","details":{"reason":"desktop_route_forbidden"}}}"#
            ),
            Err(AccountError::UpdateRequired)
        );
        assert_eq!(coordinates_saved(429, b""), Err(AccountError::RateLimited));
        assert_eq!(coordinates_saved(503, b""), Err(AccountError::Server));
    }
}
