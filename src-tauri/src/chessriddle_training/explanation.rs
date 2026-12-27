//! The website's written explanation of a puzzle, which comes with a final verdict.

use super::{play, position, TrainingPuzzleType};
use serde::{Deserialize, Serialize};
use specta::Type;

// Mirrors the server's bound of a published explanation, in characters.
const MAX_EXPLANATION_CHARS: usize = 6000;
/// The languages the website publishes explanations in.
const WEBSITE_LANGUAGES: [&str; 16] = [
    "en", "de", "es", "fr", "it", "pt", "nl", "pl", "ru", "zh", "ja", "ko", "tr", "hi", "id", "ar",
];
const FALLBACK_LANGUAGE: &str = "en";

/// Why the solution is right, in prose. Moves in `text` have English piece letters.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrainingExplanation {
    pub text: String,
    /// The website language `text` is written in.
    pub language: String,
    /// The move the text explains, in UCI; none for an evaluation puzzle.
    pub reference_move: Option<String>,
}

/// The website language for an interface language such as `de-DE`; English where the website has
/// none. The server would otherwise answer an unknown one in the account's language.
pub(crate) fn website_language(interface: &str) -> &'static str {
    let code = interface.split(['-', '_']).next().unwrap_or_default();
    WEBSITE_LANGUAGES
        .into_iter()
        .find(|language| language.eq_ignore_ascii_case(code))
        .unwrap_or(FALLBACK_LANGUAGE)
}

/// The explanation beside a verdict, when it belongs to exactly this puzzle, type and language and
/// its move can be played. The verdict is already stored, so an unusable one is only left out.
pub(super) fn explanation(
    body: &[u8],
    puzzle_id: i32,
    kind: TrainingPuzzleType,
    decision_fen: &str,
    language: &str,
) -> Option<TrainingExplanation> {
    #[derive(Deserialize)]
    struct Envelope {
        coach_explanation: Option<serde_json::Value>,
    }
    #[derive(Deserialize)]
    struct Wire {
        puzzle_id: i64,
        puzzle_type: String,
        locale: String,
        text: String,
        reference_move_uci: Option<String>,
    }
    let envelope: Envelope = serde_json::from_slice(body).ok()?;
    let wire: Wire = serde_json::from_value(envelope.coach_explanation?).ok()?;
    if wire.puzzle_id != i64::from(puzzle_id)
        || Some(wire.puzzle_type.as_str()) != kind.explained_wire()
        || wire.locale != language
        || wire.text.trim().is_empty()
        || wire.text.chars().count() > MAX_EXPLANATION_CHARS
    {
        return None;
    }
    let reference_move = if kind == TrainingPuzzleType::Evaluation {
        None
    } else {
        let mut pos = position(decision_fen).ok()?;
        Some(play(&mut pos, wire.reference_move_uci.as_deref()?).ok()?)
    };
    Some(TrainingExplanation {
        text: wire.text,
        language: wire.locale,
        reference_move,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    const START: &str = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

    fn read(kind: TrainingPuzzleType, change: &dyn Fn(&mut Value)) -> Option<TrainingExplanation> {
        let mut wire = json!({
            "puzzle_id": 7, "puzzle_type": "CONVERSION", "locale": "de",
            "text": "Nf3 entwickelt.", "revision": "r", "reference_move_uci": "g1f3"
        });
        change(&mut wire);
        let body = json!({ "is_correct": true, "coach_explanation": wire });
        explanation(&serde_json::to_vec(&body).unwrap(), 7, kind, START, "de")
    }

    #[test]
    fn an_explanation_belongs_to_the_answered_puzzle() {
        assert_eq!(
            read(TrainingPuzzleType::Conversion, &|_| {}),
            Some(TrainingExplanation {
                text: "Nf3 entwickelt.".into(),
                language: "de".into(),
                reference_move: Some("g1f3".into()),
            })
        );
        for (field, value) in [
            ("puzzle_id", json!(8)),
            ("puzzle_type", json!("RESISTANCE")),
            ("locale", json!("en")),
            ("text", json!(" \n")),
            ("text", json!("ä".repeat(MAX_EXPLANATION_CHARS + 1))),
            ("text", json!(null)),
            ("reference_move_uci", json!(null)),
            ("reference_move_uci", json!("g1g3")),
            ("reference_move_uci", json!("Nf3")),
        ] {
            let refused = read(TrainingPuzzleType::Conversion, &|wire| {
                wire[field] = value.clone();
            });
            assert_eq!(refused, None, "{field}");
        }
        // The bound counts characters, as the server's does.
        let longest = read(TrainingPuzzleType::Conversion, &|wire| {
            wire["text"] = json!("ä".repeat(MAX_EXPLANATION_CHARS));
        });
        assert!(longest.is_some());
    }

    #[test]
    fn every_explained_type_but_evaluation_has_its_move() {
        for (kind, name) in [
            (TrainingPuzzleType::Tactic, "TACTIC"),
            (TrainingPuzzleType::Positional, "POSITIONAL"),
            (TrainingPuzzleType::Conversion, "CONVERSION"),
            (TrainingPuzzleType::Resistance, "RESISTANCE"),
        ] {
            let explained = read(kind, &|wire| wire["puzzle_type"] = json!(name));
            let reference_move = explained.and_then(|explained| explained.reference_move);
            assert_eq!(reference_move.as_deref(), Some("g1f3"), "{name}");
        }
    }

    #[test]
    fn an_evaluation_is_explained_without_a_move() {
        let explained = read(TrainingPuzzleType::Evaluation, &|wire| {
            wire["puzzle_type"] = json!("EVALUATION");
            wire["reference_move_uci"] = json!(null);
        });
        assert_eq!(explained.unwrap().reference_move, None);
    }

    #[test]
    fn a_type_without_explanations_takes_none() {
        for (kind, name) in [
            (TrainingPuzzleType::PreMoves, "PRE_MOVES"),
            (TrainingPuzzleType::Pieceless, "PIECELESS"),
            (TrainingPuzzleType::OpeningBlunder, "OPENING_BLUNDER"),
        ] {
            let explained = read(kind, &|wire| wire["puzzle_type"] = json!(name));
            assert_eq!(explained, None, "{name}");
        }
    }

    #[test]
    fn interface_languages_the_website_lacks_read_english() {
        for (interface, expected) in [
            ("de-DE", "de"),
            ("en-GB", "en"),
            ("zh-TW", "zh"),
            ("pt_PT", "pt"),
            ("DE", "de"),
            ("nb-NO", "en"),
            ("be-BY", "en"),
            ("uk-UA", "en"),
            ("", "en"),
            ("de\r\nX: y", "en"),
        ] {
            assert_eq!(website_language(interface), expected, "{interface}");
        }
    }
}
