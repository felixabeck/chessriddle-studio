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
    // Both fields are required by the board's tool; a caller with `allow_empty` may leave them out.
    #[serde(default)]
    conclusion: Option<String>,
    #[serde(default)]
    takeaways: Option<Vec<TakeawayArgs>>,
    #[serde(default)]
    principle_marks: Vec<MarkArgs>,
}

/// What a caller accepts of a proposal. The board's tool ([`BOARD_LIMITS`]) refuses anything
/// beyond a game note's bounds so the model can correct itself; the import of annotated games
/// (Coach 5b, [`HISTORY_LIMITS`]) keeps what fits and drops or cuts the rest.
pub(crate) struct ProposalLimits {
    /// Takeaways a proposal may carry.
    pub max_takeaways: usize,
    /// What happens to takeaways beyond `max_takeaways`.
    pub extra_takeaways: ExtraTakeaways,
    /// `false` drops every principle mark without checking it.
    pub principle_marks: bool,
    /// `true` cuts a conclusion or a takeaway's text at its bound and drops a kind of mistake
    /// over its bound; `false` refuses the proposal.
    pub cut_long_texts: bool,
    /// `true` accepts a proposal with neither conclusion nor takeaways ("nothing to note").
    pub allow_empty: bool,
}

/// How a proposal's takeaways are held to `max_takeaways`. Either way a takeaway for a move
/// number and side that already has one is merged into the first ([`merge_takeaway`]), so a
/// proposal holds one takeaway per move (step 8, R2.2; step 11b, T5).
pub(crate) enum ExtraTakeaways {
    /// A takeaway for a new move once the bound is reached refuses the proposal, so the model can
    /// correct itself.
    MergeSameMoveThenRefuse,
    /// A takeaway for a new move once the bound is reached is dropped unread.
    MergeSameMoveThenDrop,
}

/// The board Coach's `propose_game_note` (step 4, K4).
pub(crate) const BOARD_LIMITS: ProposalLimits = ProposalLimits {
    max_takeaways: MAX_TAKEAWAYS_PER_NOTE,
    extra_takeaways: ExtraTakeaways::MergeSameMoveThenRefuse,
    principle_marks: true,
    cut_long_texts: false,
    allow_empty: false,
};

/// Takeaways one game of an import of annotated games keeps (Coach 5b, H2).
pub(crate) const MAX_HISTORY_TAKEAWAYS: usize = 8;

/// The import of annotated games (Coach 5b, H2): no marks, at most eight takeaways for eight
/// different moves (step 8, R2.2: one takeaway per move), long texts cut, and "nothing to note"
/// accepted.
pub(crate) const HISTORY_LIMITS: ProposalLimits = ProposalLimits {
    max_takeaways: MAX_HISTORY_TAKEAWAYS,
    extra_takeaways: ExtraTakeaways::MergeSameMoveThenDrop,
    principle_marks: false,
    cut_long_texts: true,
    allow_empty: true,
};

/// Merges `later` into `first`, a takeaway for the same move and side (step 8, R2.2): the later
/// text goes on a new line unless it equals or is contained in the first's, cut at the takeaway's
/// bound; the first's kind of mistake stays, or the later one's when the first has none. The
/// renderer's `mergeProposal` applies the same rule when a proposal is laid over the player's
/// note; `src/utils/coach/gameNoteMergeCases.json` pins both (step 11b, T5).
fn merge_takeaway(first: &mut ProposedTakeaway, later: ProposedTakeaway) {
    first.text = merge_takeaway_text(&first.text, &later.text);
    if first.category.is_none() {
        first.category = later.category;
    }
}

/// The text of a takeaway after a later text for the same move is merged into it: the later
/// text on a new line unless it equals or is contained in the first's, cut at the takeaway's
/// bound. `src/utils/coach/gameNoteMergeCases.json` pins it with the renderer.
pub(crate) fn merge_takeaway_text(first: &str, later: &str) -> String {
    if first.contains(later) {
        return first.to_owned();
    }
    cut_to_bytes(&format!("{first}\n{later}"), MAX_TAKEAWAY_TEXT_BYTES)
}

/// A game note's conclusion after a later conclusion is laid under it, paragraph by paragraph:
/// each paragraph of `later` (split at empty lines) that the result does not already contain goes
/// below it after an empty line, in order, so laying the same text again, or a text of which an
/// earlier merge kept only some paragraphs, repeats nothing; the result is cut at the conclusion's
/// bound. The renderer's `mergeProposal` applies the same rule;
/// `src/utils/coach/gameNoteConclusionMergeCases.json` pins both.
pub(crate) fn merge_conclusion(first: &str, later: &str) -> String {
    let mut merged = first.to_owned();
    for paragraph in later.split("\n\n").map(str::trim).filter(|p| !p.is_empty()) {
        if merged.contains(paragraph) {
            continue;
        }
        if !merged.trim().is_empty() {
            merged.push_str("\n\n");
        }
        merged.push_str(paragraph);
    }
    if merged == first {
        return merged;
    }
    cut_to_bytes(&merged, MAX_CONCLUSION_BYTES)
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

/// `text` cut at `max_bytes` between two characters, trailing white space removed.
fn cut_to_bytes(text: &str, max_bytes: usize) -> String {
    if text.len() <= max_bytes {
        return text.to_owned();
    }
    let mut end = max_bytes;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].trim_end().to_owned()
}

/// Parses and checks one call of the board's tool. `Err` is the error result the model receives.
pub(crate) fn parse(arguments: &str) -> Result<PersonalGameNoteProposal, String> {
    parse_with(arguments, &BOARD_LIMITS)
}

/// Parses and checks one proposal under `limits`. `Err` is the error text for the model.
pub(crate) fn parse_with(
    arguments: &str,
    limits: &ProposalLimits,
) -> Result<PersonalGameNoteProposal, String> {
    let invalid_shape = || {
        error(
            "Invalid arguments: expected { conclusion, takeaways: [{ move_number, side, \
             category?, text }], principle_marks?: [{ principle_id, kept }] }.",
        )
    };
    let args: ProposeGameNoteArgs = serde_json::from_str(arguments).map_err(|_| invalid_shape())?;
    let (conclusion, raw_takeaways) = match (args.conclusion, args.takeaways) {
        (Some(conclusion), Some(takeaways)) => (conclusion, takeaways),
        (conclusion, takeaways) if limits.allow_empty => (
            conclusion.unwrap_or_default(),
            takeaways.unwrap_or_default(),
        ),
        _ => return Err(invalid_shape()),
    };
    let mut conclusion = conclusion.trim().to_owned();
    if limits.cut_long_texts {
        conclusion = cut_to_bytes(&conclusion, MAX_CONCLUSION_BYTES);
    }
    if conclusion.len() > MAX_CONCLUSION_BYTES || !readable(&conclusion) {
        return Err(error(
            "Invalid arguments: conclusion must be at most 4 KiB of plain text.",
        ));
    }
    let mut takeaways: Vec<ProposedTakeaway> = Vec::with_capacity(limits.max_takeaways);
    for takeaway in raw_takeaways {
        // The takeaway already given for this move and side.
        let earlier = takeaways.iter().position(|seen| {
            seen.move_number == takeaway.move_number && seen.side == takeaway.side
        });
        // A takeaway for a new move once the bound is reached.
        if earlier.is_none() && takeaways.len() == limits.max_takeaways {
            match limits.extra_takeaways {
                ExtraTakeaways::MergeSameMoveThenRefuse => {
                    return Err(error(&format!(
                        "Invalid arguments: at most {} takeaways for different moves are allowed.",
                        limits.max_takeaways
                    )));
                }
                ExtraTakeaways::MergeSameMoveThenDrop => continue,
            }
        }
        let mut text = takeaway.text.trim().to_owned();
        if limits.cut_long_texts {
            text = cut_to_bytes(&text, MAX_TAKEAWAY_TEXT_BYTES);
        }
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
                // A name over its bound cannot be one of the player's kinds of mistake.
                if limits.cut_long_texts {
                    None
                } else {
                    return Err(error(
                        "Invalid arguments: a kind of mistake is a name of at most 64 characters.",
                    ));
                }
            }
            other => other,
        };
        let proposed = ProposedTakeaway {
            move_number: takeaway.move_number,
            side: takeaway.side,
            category,
            text,
        };
        match earlier {
            Some(index) => merge_takeaway(&mut takeaways[index], proposed),
            None => takeaways.push(proposed),
        }
    }
    if conclusion.is_empty() && takeaways.is_empty() && !limits.allow_empty {
        return Err(error(
            "Invalid arguments: a game note needs a conclusion or at least one takeaway.",
        ));
    }
    if !limits.principle_marks {
        return Ok(PersonalGameNoteProposal {
            conclusion,
            takeaways,
            principle_marks: Vec::new(),
        });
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
        // One takeaway per move: takeaways of one move would merge into one (step 11b, T5).
        let takeaways = |count: usize, text: &str| {
            Value::Array(
                (1..=count)
                    .map(|move_number| {
                        let mut value = takeaway(text);
                        value["move_number"] = json!(move_number);
                        value
                    })
                    .collect(),
            )
        };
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

    #[test]
    fn the_history_limits_drop_marks_cut_texts_keep_eight_takeaways_and_accept_nothing() {
        let history = |value: Value| parse_with(&value.to_string(), &HISTORY_LIMITS);
        let long_text = "t".repeat(MAX_TAKEAWAY_TEXT_BYTES + 50);
        let proposal = history(json!({
            "conclusion": "c".repeat(MAX_CONCLUSION_BYTES + 10),
            "takeaways": (1..=MAX_HISTORY_TAKEAWAYS as u32 + 3)
                .map(|n| at_move(n, "white", &long_text))
                .collect::<Vec<_>>(),
            "principle_marks": [{ "principle_id": "", "kept": true }, { "principle_id": "", "kept": false }]
        }))
        .unwrap();
        assert_eq!(proposal.conclusion.len(), MAX_CONCLUSION_BYTES);
        assert_eq!(proposal.takeaways.len(), MAX_HISTORY_TAKEAWAYS);
        assert!(proposal
            .takeaways
            .iter()
            .all(|takeaway| takeaway.text.len() == MAX_TAKEAWAY_TEXT_BYTES));
        assert!(proposal.principle_marks.is_empty());

        // A text is cut between two characters, never inside one.
        let wide = "é".repeat(MAX_TAKEAWAY_TEXT_BYTES);
        let cut = history(json!({ "conclusion": "", "takeaways": [takeaway(&wide)] })).unwrap();
        assert!(cut.takeaways[0].text.len() <= MAX_TAKEAWAY_TEXT_BYTES);
        assert!(cut.takeaways[0].text.chars().all(|c| c == 'é'));

        // A kind of mistake over its bound is no kind of mistake.
        let mut named = takeaway("t");
        named["category"] = json!("k".repeat(MAX_CATEGORY_NAME_CHARS + 1));
        let dropped = history(json!({ "conclusion": "x", "takeaways": [named] })).unwrap();
        assert_eq!(dropped.takeaways[0].category, None);

        // Nothing to note: empty lists, or no lists at all.
        for nothing in [
            json!({ "conclusion": "", "takeaways": [] }),
            json!({ "conclusion": "  " }),
            json!({}),
        ] {
            let empty = history(nothing).unwrap();
            assert!(empty.conclusion.is_empty() && empty.takeaways.is_empty());
        }

        // What no limit repairs is still refused.
        for refused in [
            json!({ "conclusion": "x", "takeaways": [takeaway("   ")] }),
            json!({ "conclusion": "bad\u{0007}", "takeaways": [] }),
            json!({ "conclusion": "x", "takeaways": [], "extra": 1 }),
            json!({ "conclusion": "x", "takeaways": [{ "move_number": 0, "side": "white", "text": "t" }] }),
            json!([1, 2]),
        ] {
            assert!(history(refused).is_err());
        }
    }

    fn at_move(move_number: u32, side: &str, text: &str) -> Value {
        json!({ "move_number": move_number, "side": side, "category": null, "text": text })
    }

    #[test]
    fn the_history_limits_merge_takeaways_at_the_same_move_before_the_bound() {
        let history = |takeaways: Vec<Value>| {
            parse_with(
                &json!({ "conclusion": "", "takeaways": takeaways }).to_string(),
                &HISTORY_LIMITS,
            )
            .unwrap()
            .takeaways
        };
        // Distinct texts: the later goes on a new line of the first; another side stays apart.
        let merged = history(vec![
            at_move(12, "white", "I saw the fork too late."),
            at_move(12, "black", "Black's answer."),
            at_move(12, "white", "Next time check every knight move."),
        ]);
        assert_eq!(merged.len(), 2);
        assert_eq!(
            merged[0].text,
            "I saw the fork too late.\nNext time check every knight move."
        );
        assert_eq!(merged[1].side, ProposedSide::Black);
        // An equal text and a text contained in the first add nothing.
        let same = history(vec![
            at_move(5, "white", "Castle before attacking."),
            at_move(5, "white", "Castle before attacking."),
            at_move(5, "white", "before attacking"),
        ]);
        assert_eq!(same.len(), 1);
        assert_eq!(same[0].text, "Castle before attacking.");
        // The first's kind of mistake stays; the later one's is taken when the first has none.
        let mut first = at_move(7, "white", "a");
        first["category"] = json!("Calculation");
        let mut later = at_move(7, "white", "b");
        later["category"] = json!("Time trouble");
        assert_eq!(
            history(vec![first, later.clone()])[0].category.as_deref(),
            Some("Calculation")
        );
        assert_eq!(
            history(vec![at_move(7, "white", "a"), later])[0]
                .category
                .as_deref(),
            Some("Time trouble")
        );
        // The merged text is cut at the takeaway's bound.
        let long = "x".repeat(MAX_TAKEAWAY_TEXT_BYTES - 10);
        let cut = history(vec![
            at_move(9, "white", &long),
            at_move(9, "white", "y".repeat(40).as_str()),
        ]);
        assert_eq!(cut[0].text.len(), MAX_TAKEAWAY_TEXT_BYTES);
        assert!(cut[0].text.starts_with(&long));
        // Nine takeaways with two at one move keep all eight distinct moves.
        let mut nine: Vec<Value> = (1..=8)
            .map(|n| at_move(n, "white", &format!("Move {n}")))
            .collect();
        nine.insert(3, at_move(2, "white", "More about move 2"));
        let kept = history(nine);
        assert_eq!(kept.len(), MAX_HISTORY_TAKEAWAYS);
        assert_eq!(
            kept.iter().map(|t| t.move_number).collect::<Vec<_>>(),
            (1..=8).collect::<Vec<_>>()
        );
        assert_eq!(kept[1].text, "Move 2\nMore about move 2");
        // A takeaway for a ninth move is dropped unread, also when it would be refused.
        let mut beyond: Vec<Value> = (1..=8).map(|n| at_move(n, "white", "t")).collect();
        beyond.push(at_move(0, "white", "never read"));
        assert_eq!(history(beyond).len(), MAX_HISTORY_TAKEAWAYS);
        // A takeaway for a move already there still merges once the bound is reached.
        let mut late: Vec<Value> = (1..=8)
            .map(|n| at_move(n, "white", &format!("Move {n}")))
            .collect();
        late.push(at_move(9, "white", "dropped"));
        late.push(at_move(8, "white", "Late thought on move 8"));
        let merged_late = history(late);
        assert_eq!(merged_late.len(), MAX_HISTORY_TAKEAWAYS);
        assert_eq!(merged_late[7].text, "Move 8\nLate thought on move 8");
    }

    #[test]
    fn the_board_limits_merge_takeaways_at_one_move_and_refuse_more_moves_than_the_bound() {
        // Two takeaways of one move and side become one (step 11b, T5); the other side of the
        // same move number stays apart.
        let proposal = parse(
            &json!({ "conclusion": "c", "takeaways": [
                at_move(22, "white", "Opponent's candidate move missed."),
                at_move(22, "black", "Bh6 was the answer."),
                at_move(22, "white", "Check the opponent's checks first."),
            ] })
            .to_string(),
        )
        .unwrap();
        assert_eq!(proposal.takeaways.len(), 2);
        assert_eq!(
            proposal.takeaways[0].text,
            "Opponent's candidate move missed.\nCheck the opponent's checks first."
        );
        assert_eq!(proposal.takeaways[1].side, ProposedSide::Black);
        // More takeaways than the bound at one move are merged, not refused.
        let mut many: Vec<Value> = (1..=MAX_TAKEAWAYS_PER_NOTE as u32)
            .map(|n| at_move(n, "white", &format!("Move {n}")))
            .collect();
        many.push(at_move(3, "white", "More about move 3"));
        let kept = parse(&json!({ "conclusion": "c", "takeaways": many }).to_string()).unwrap();
        assert_eq!(kept.takeaways.len(), MAX_TAKEAWAYS_PER_NOTE);
        assert_eq!(kept.takeaways[2].text, "Move 3\nMore about move 3");
        // A takeaway for one more move than the bound still refuses the proposal.
        let mut beyond: Vec<Value> = (1..=MAX_TAKEAWAYS_PER_NOTE as u32 + 1)
            .map(|n| at_move(n, "white", "t"))
            .collect();
        assert!(
            parse(&json!({ "conclusion": "c", "takeaways": beyond.clone() }).to_string())
                .unwrap_err()
                .contains("at most 30 takeaways")
        );
        beyond.pop();
        assert!(parse(&json!({ "conclusion": "c", "takeaways": beyond }).to_string()).is_ok());
    }

    /// One case of `src/utils/coach/gameNoteMergeCases.json`, the file the renderer's
    /// `mergeProposal` test reads as well (step 11b, T5).
    #[derive(serde::Deserialize)]
    struct MergeCase {
        name: String,
        first: CaseTakeaway,
        later: CaseTakeaway,
        merged: CaseTakeaway,
    }

    #[derive(serde::Deserialize)]
    struct CaseTakeaway {
        text: String,
        category: Option<String>,
    }

    #[test]
    fn merge_takeaway_follows_the_cases_the_renderer_shares() {
        let cases: Vec<MergeCase> = serde_json::from_str(include_str!(
            "../../../src/utils/coach/gameNoteMergeCases.json"
        ))
        .unwrap();
        assert!(cases.len() >= 9);
        let takeaway = |case: &CaseTakeaway| ProposedTakeaway {
            move_number: 22,
            side: ProposedSide::White,
            category: case.category.clone(),
            text: case.text.clone(),
        };
        for case in &cases {
            let mut first = takeaway(&case.first);
            merge_takeaway(&mut first, takeaway(&case.later));
            assert_eq!(first.text, case.merged.text, "{}", case.name);
            assert_eq!(first.category, case.merged.category, "{}", case.name);
            assert!(first.text.len() <= MAX_TAKEAWAY_TEXT_BYTES, "{}", case.name);
            assert!(first.text.starts_with(&case.first.text), "{}", case.name);
        }
    }

    #[derive(serde::Deserialize)]
    struct ConclusionCase {
        name: String,
        first: String,
        later: String,
        merged: String,
    }

    #[test]
    fn merge_conclusion_follows_the_cases_the_renderer_shares() {
        let cases: Vec<ConclusionCase> = serde_json::from_str(include_str!(
            "../../../src/utils/coach/gameNoteConclusionMergeCases.json"
        ))
        .expect("the shared conclusion cases");
        assert!(!cases.is_empty());
        for case in cases {
            // `{A4093}` stands for 4,093 letters a, so the case reaches the bound.
            let fill = "a".repeat(MAX_CONCLUSION_BYTES - 3);
            let first = case.first.replace("{A4093}", &fill);
            let merged = case.merged.replace("{A4093}", &fill);
            let result = merge_conclusion(&first, &case.later);
            assert_eq!(result, merged, "{}", case.name);
            assert!(result.len() <= MAX_CONCLUSION_BYTES, "{}", case.name);
        }
    }

    #[test]
    fn the_board_limits_are_the_tool_s_own() {
        // `parse` is `parse_with` under the board's limits: both refuse the same inputs.
        for value in [
            json!({ "conclusion": "", "takeaways": [] }),
            json!({ "conclusion": "x" }),
            json!({ "conclusion": "x", "takeaways": (1..=MAX_TAKEAWAYS_PER_NOTE as u32 + 1)
                .map(|n| at_move(n, "black", "t"))
                .collect::<Vec<_>>() }),
        ] {
            assert!(parse(&value.to_string()).is_err());
            assert!(parse_with(&value.to_string(), &BOARD_LIMITS).is_err());
        }
    }
}
