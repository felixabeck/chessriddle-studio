//! `propose_game_note`: the game note a debrief proposes (Coach platform step 4, K4).
//!
//! The tool stores nothing. A valid proposal is kept by the turn's executor and attached to the
//! completed update; a later valid call in the same turn replaces it; an invalid call is an error
//! result for the model. The bounds are the game note's (step 2b).

use serde::{Deserialize, Serialize};
use serde_json::json;
use specta::Type;

use super::{
    backend::ToolSpec,
    notebook::{
        MAX_CATEGORY_NAME_CHARS, MAX_CONCLUSION_BYTES, MAX_ID_CHARS, MAX_PRINCIPLE_MARKS_PER_NOTE,
        MAX_TAKEAWAYS_PER_NOTE, MAX_TAKEAWAY_MOVES_BEFORE, MAX_TAKEAWAY_TEXT_BYTES,
    },
};

pub(crate) const PROPOSE_GAME_NOTE: &str = "propose_game_note";
/// Highest move number a takeaway may name: from the standard start, White's move of this number
/// is the last one a game note can keep (`MAX_TAKEAWAY_MOVES_BEFORE` main-line moves before it).
/// A takeaway whose move the game does not have is laid over the note as one for the whole game.
pub(crate) const MAX_PROPOSED_MOVE_NUMBER: u32 = MAX_TAKEAWAY_MOVES_BEFORE / 2 + 1;

/// The side that played a takeaway's move.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ProposedSide {
    White,
    Black,
}

/// One proposed takeaway: the move by its number and side, a kind of mistake by name or none,
/// and the text.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProposedTakeaway {
    pub move_number: u32,
    pub side: ProposedSide,
    pub category: Option<String>,
    pub text: String,
}

/// One proposed mark for a principle in focus: kept or broken in this game.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProposedPrincipleMark {
    pub principle_id: String,
    pub kept: bool,
}

/// The game note a debrief proposes; stored nowhere natively (K4).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PersonalGameNoteProposal {
    pub conclusion: String,
    pub takeaways: Vec<ProposedTakeaway>,
    pub principle_marks: Vec<ProposedPrincipleMark>,
}

pub(crate) fn tool_spec() -> ToolSpec {
    ToolSpec {
        name: PROPOSE_GAME_NOTE,
        description: "Propose the game note for the game on the board: a conclusion, the \
                      takeaways (each tied to a move by its number and side, with one of the \
                      player's kinds of mistake by name or none) and marks for principles in \
                      focus by their identifiers. Nothing is stored; the player reviews the \
                      proposal and saves it.",
        parameters: json!({
            "type": "object",
            "properties": {
                "conclusion": {
                    "type": "string",
                    "description": "The game's conclusion in a few sentences (at most 4 KiB)."
                },
                "takeaways": {
                    "type": "array",
                    "maxItems": MAX_TAKEAWAYS_PER_NOTE,
                    "items": {
                        "type": "object",
                        "properties": {
                            "move_number": {
                                "type": "integer",
                                "minimum": 1,
                                "description": "The move number as the game shows it."
                            },
                            "side": { "type": "string", "enum": ["white", "black"] },
                            "category": {
                                "type": ["string", "null"],
                                "description": "One of the player's kinds of mistake by name, or null."
                            },
                            "text": { "type": "string", "description": "The takeaway (at most 1 KiB)." }
                        },
                        "required": ["move_number", "side", "text"],
                        "additionalProperties": false
                    }
                },
                "principle_marks": {
                    "type": "array",
                    "maxItems": MAX_PRINCIPLE_MARKS_PER_NOTE,
                    "items": {
                        "type": "object",
                        "properties": {
                            "principle_id": {
                                "type": "string",
                                "description": "The identifier of a principle in focus, as the briefing lists it."
                            },
                            "kept": { "type": "boolean" }
                        },
                        "required": ["principle_id", "kept"],
                        "additionalProperties": false
                    }
                }
            },
            "required": ["conclusion", "takeaways"],
            "additionalProperties": false
        }),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TakeawayArgs {
    move_number: u32,
    side: ProposedSide,
    #[serde(default)]
    category: Option<String>,
    text: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MarkArgs {
    principle_id: String,
    kept: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProposeGameNoteArgs {
    conclusion: String,
    takeaways: Vec<TakeawayArgs>,
    #[serde(default)]
    principle_marks: Vec<MarkArgs>,
}

fn error(message: &str) -> String {
    json!({ "error": message }).to_string()
}

/// Text the player can read: no NUL and no control characters other than line breaks and tabs.
fn readable(text: &str) -> bool {
    !text
        .chars()
        .any(|c| c.is_control() && c != '\n' && c != '\t')
}

/// Parses and checks one call. `Err` is the error result the model receives.
pub(crate) fn parse(arguments: &str) -> Result<PersonalGameNoteProposal, String> {
    let args: ProposeGameNoteArgs = serde_json::from_str(arguments).map_err(|_| {
        error(
            "Invalid arguments: expected { conclusion, takeaways: [{ move_number, side, \
             category?, text }], principle_marks?: [{ principle_id, kept }] }.",
        )
    })?;
    let conclusion = args.conclusion.trim().to_owned();
    if conclusion.len() > MAX_CONCLUSION_BYTES || !readable(&conclusion) {
        return Err(error(
            "Invalid arguments: conclusion must be at most 4 KiB of plain text.",
        ));
    }
    if args.takeaways.len() > MAX_TAKEAWAYS_PER_NOTE {
        return Err(error(
            "Invalid arguments: at most 30 takeaways are allowed.",
        ));
    }
    let mut takeaways = Vec::with_capacity(args.takeaways.len());
    for takeaway in args.takeaways {
        let text = takeaway.text.trim().to_owned();
        if text.is_empty() || text.len() > MAX_TAKEAWAY_TEXT_BYTES || !readable(&text) {
            return Err(error(
                "Invalid arguments: each takeaway needs a text of at most 1 KiB of plain text.",
            ));
        }
        if takeaway.move_number == 0 || takeaway.move_number > MAX_PROPOSED_MOVE_NUMBER {
            return Err(error(
                "Invalid arguments: move_number must be a move of the game.",
            ));
        }
        let category = match takeaway.category.map(|name| name.trim().to_owned()) {
            Some(name) if name.is_empty() => None,
            Some(name)
                if name.chars().count() > MAX_CATEGORY_NAME_CHARS
                    || name.chars().any(char::is_control) =>
            {
                return Err(error(
                    "Invalid arguments: a kind of mistake is a name of at most 64 characters.",
                ))
            }
            other => other,
        };
        takeaways.push(ProposedTakeaway {
            move_number: takeaway.move_number,
            side: takeaway.side,
            category,
            text,
        });
    }
    if conclusion.is_empty() && takeaways.is_empty() {
        return Err(error(
            "Invalid arguments: a game note needs a conclusion or at least one takeaway.",
        ));
    }
    if args.principle_marks.len() > MAX_PRINCIPLE_MARKS_PER_NOTE {
        return Err(error(
            "Invalid arguments: at most 10 principle marks are allowed.",
        ));
    }
    let mut principle_marks: Vec<ProposedPrincipleMark> = Vec::new();
    for mark in args.principle_marks {
        let id = mark.principle_id.trim().to_owned();
        if !super::plain(&id, MAX_ID_CHARS) {
            return Err(error(
                "Invalid arguments: principle_id must be an identifier from the briefing.",
            ));
        }
        if principle_marks.iter().any(|seen| seen.principle_id == id) {
            return Err(error(
                "Invalid arguments: each principle may be marked once.",
            ));
        }
        principle_marks.push(ProposedPrincipleMark {
            principle_id: id,
            kept: mark.kept,
        });
    }
    Ok(PersonalGameNoteProposal {
        conclusion,
        takeaways,
        principle_marks,
    })
}

/// The tool result for a valid proposal.
pub(crate) fn accepted(proposal: &PersonalGameNoteProposal) -> String {
    json!({
        "status": "proposed",
        "takeaways": proposal.takeaways.len(),
        "principle_marks": proposal.principle_marks.len(),
        "note": "The player sees the proposal under your answer and saves it if they agree.",
    })
    .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn call(value: Value) -> Result<PersonalGameNoteProposal, String> {
        parse(&value.to_string())
    }

    fn takeaway(text: &str) -> Value {
        json!({ "move_number": 12, "side": "black", "category": "Missed tactic", "text": text })
    }

    #[test]
    fn a_valid_proposal_is_parsed_with_its_takeaways_and_marks() {
        let proposal = call(json!({
            "conclusion": "  I lost the thread in the middlegame.  ",
            "takeaways": [takeaway("Check forcing moves first."), {
                "move_number": 30, "side": "white", "category": null, "text": "Calm endgame."
            }],
            "principle_marks": [{ "principle_id": "p-1", "kept": false }]
        }))
        .unwrap();
        assert_eq!(proposal.conclusion, "I lost the thread in the middlegame.");
        assert_eq!(
            proposal.takeaways[0],
            ProposedTakeaway {
                move_number: 12,
                side: ProposedSide::Black,
                category: Some("Missed tactic".into()),
                text: "Check forcing moves first.".into(),
            }
        );
        assert_eq!(proposal.takeaways[1].category, None);
        assert_eq!(
            proposal.principle_marks,
            vec![ProposedPrincipleMark {
                principle_id: "p-1".into(),
                kept: false
            }]
        );
        assert!(accepted(&proposal).contains("\"status\":\"proposed\""));
        // The spec names the bounds the parser enforces.
        let spec = tool_spec();
        assert_eq!(spec.name, PROPOSE_GAME_NOTE);
        assert_eq!(
            spec.parameters["properties"]["takeaways"]["maxItems"],
            MAX_TAKEAWAYS_PER_NOTE
        );
    }

    #[test]
    fn every_bound_of_the_game_note_holds_and_one_beyond_is_an_error() {
        let takeaways = |count: usize, text: &str| Value::Array(vec![takeaway(text); count]);
        let marks = |count: usize| {
            Value::Array(
                (0..count)
                    .map(|index| json!({ "principle_id": format!("p-{index}"), "kept": true }))
                    .collect(),
            )
        };
        let with = |conclusion: Value, takeaways: Value, marks: Value| json!({ "conclusion": conclusion, "takeaways": takeaways, "principle_marks": marks });
        let long_text = "t".repeat(MAX_TAKEAWAY_TEXT_BYTES);
        assert!(call(with(
            json!("c".repeat(MAX_CONCLUSION_BYTES)),
            takeaways(MAX_TAKEAWAYS_PER_NOTE, &long_text),
            marks(MAX_PRINCIPLE_MARKS_PER_NOTE),
        ))
        .is_ok());

        let one_takeaway = |value: Value| Value::Array(vec![value]);
        let mut last_move = takeaway("t");
        last_move["move_number"] = json!(MAX_PROPOSED_MOVE_NUMBER);
        assert!(call(with(json!("x"), one_takeaway(last_move), marks(0))).is_ok());
        let mut cases = vec![
            with(
                json!("c".repeat(MAX_CONCLUSION_BYTES + 1)),
                takeaways(0, ""),
                marks(0),
            ),
            with(
                json!("x"),
                takeaways(MAX_TAKEAWAYS_PER_NOTE + 1, "t"),
                marks(0),
            ),
            with(json!("x"), takeaways(1, &format!("{long_text}t")), marks(0)),
            with(
                json!("x"),
                takeaways(0, ""),
                marks(MAX_PRINCIPLE_MARKS_PER_NOTE + 1),
            ),
            with(json!("bad\u{0007}"), takeaways(0, ""), marks(0)),
            with(json!(""), takeaways(0, ""), marks(0)),
            with(json!("x"), takeaways(1, "   "), marks(0)),
        ];
        for (field, value) in [
            ("move_number", json!(0)),
            ("move_number", json!(MAX_PROPOSED_MOVE_NUMBER + 1)),
            ("side", json!("green")),
            ("category", json!("k".repeat(MAX_CATEGORY_NAME_CHARS + 1))),
        ] {
            let mut bad = takeaway("t");
            bad[field] = value;
            cases.push(with(json!("x"), one_takeaway(bad), marks(0)));
        }
        let mut twice = marks(1);
        twice
            .as_array_mut()
            .unwrap()
            .push(json!({ "principle_id": "p-0", "kept": false }));
        cases.push(with(json!("x"), takeaways(0, ""), twice));
        cases.push(with(
            json!("x"),
            takeaways(0, ""),
            json!([{ "principle_id": "", "kept": true }]),
        ));
        let mut extra = with(json!("x"), takeaways(0, ""), marks(0));
        extra["extra"] = json!(1);
        cases.push(extra);
        cases.push(json!({ "takeaways": [] }));
        for (index, value) in cases.into_iter().enumerate() {
            let error = call(value).expect_err(&format!("case {index}"));
            assert!(error.contains("Invalid arguments"), "case {index}: {error}");
        }
    }
}
