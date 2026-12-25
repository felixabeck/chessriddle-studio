//! A proposed game note: what a model reads out of a player's text for a game (the annotated-games
//! and tracking-sheet imports, step 5b and its successor), checked against the game note's bounds
//! (step 2b). The board's former `propose_game_note` tool is retired: the Coach writes game notes
//! directly with `write_game_notes` (Coach write access, area 1).

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use specta::Type;

use super::{
    document_text::tidy,
    notebook::{
        MAX_CATEGORY_NAME_CHARS, MAX_CONCLUSION_BYTES, MAX_TAKEAWAY_MOVES_BEFORE,
        MAX_TAKEAWAY_TEXT_BYTES,
    },
};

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

/// A game note a model read out of the player's text for one game; the import stores it after the
/// player's review.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PersonalGameNoteProposal {
    pub conclusion: String,
    pub takeaways: Vec<ProposedTakeaway>,
    /// Some of the answered text is missing: a text was cut at its bound, or a takeaway for a move
    /// beyond the bound was left out.
    pub shortened: bool,
}

/// Takeaways one game of an import keeps, for as many different moves (Coach 5b, H2).
pub(crate) const MAX_HISTORY_TAKEAWAYS: usize = 8;

/// Merges `later` into `first`, a takeaway for the same move and side (step 8, R2.2): the later
/// text goes on a new line unless it equals or is contained in the first's, cut at the takeaway's
/// bound; the first's kind of mistake stays, or the later one's when the first has none. The
/// renderer's `mergeNotes` applies the same rule when a proposal is laid over the player's
/// note; `src/utils/coach/gameNoteMergeCases.json` pins both (step 11b, T5).
///
/// Answers whether some of the later text did not fit.
fn merge_takeaway(first: &mut ProposedTakeaway, later: ProposedTakeaway) -> bool {
    let merged = merge_takeaway_text(&first.text, &later.text);
    first.text = merged.text;
    if first.category.is_none() {
        first.category = later.category;
    }
    merged.cut
}

/// What stands between a takeaway's text and one merged into it.
pub(crate) const TAKEAWAY_SEPARATOR: &str = "\n";
/// What stands between the paragraphs of a conclusion.
pub(crate) const PARAGRAPH_SEPARATOR: &str = "\n\n";

/// A text held to its bound, and whether some of it did not fit.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct FittedText {
    pub(crate) text: String,
    pub(crate) cut: bool,
}

impl FittedText {
    fn within(text: &str, max_bytes: usize) -> Self {
        Self {
            text: cut_to_bytes(text, max_bytes),
            cut: text.len() > max_bytes,
        }
    }

    fn unchanged(first: &str) -> Self {
        Self {
            text: first.to_owned(),
            cut: false,
        }
    }
}

/// The text of a takeaway after a later text for the same move is merged into it: the later
/// text on a new line unless it equals or is contained in the first's, cut at the takeaway's
/// bound. `src/utils/coach/gameNoteMergeCases.json` pins it with the renderer.
pub(crate) fn merge_takeaway_text(first: &str, later: &str) -> FittedText {
    if first.contains(later) {
        return FittedText::unchanged(first);
    }
    FittedText::within(
        &format!("{first}{TAKEAWAY_SEPARATOR}{later}"),
        MAX_TAKEAWAY_TEXT_BYTES,
    )
}

/// A game note's conclusion after a later conclusion is laid under it, paragraph by paragraph:
/// each paragraph of `later` (split at empty lines) that the result does not already contain goes
/// below it after an empty line, in order, so laying the same text again, or a text of which an
/// earlier merge kept only some paragraphs, repeats nothing; the result is cut at the conclusion's
/// bound. The renderer's `mergeNotes` applies the same rule;
/// `src/utils/coach/gameNoteConclusionMergeCases.json` pins both.
pub(crate) fn merge_conclusion(first: &str, later: &str) -> FittedText {
    let mut merged = first.to_owned();
    for paragraph in later
        .split(PARAGRAPH_SEPARATOR)
        .map(str::trim)
        .filter(|p| !p.is_empty())
    {
        if merged.contains(paragraph) {
            continue;
        }
        if !merged.trim().is_empty() {
            merged.push_str(PARAGRAPH_SEPARATOR);
        }
        merged.push_str(paragraph);
    }
    if merged == first {
        return FittedText::unchanged(first);
    }
    FittedText::within(&merged, MAX_CONCLUSION_BYTES)
}

/// `text` cut at `max_bytes` between two characters, trailing white space removed.
pub(crate) fn cut_to_bytes(text: &str, max_bytes: usize) -> String {
    if text.len() <= max_bytes {
        return text.to_owned();
    }
    let mut end = max_bytes;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].trim_end().to_owned()
}

/// What [`read_note`] made of one reply.
pub(crate) struct ReadNote {
    pub(crate) note: PersonalGameNoteProposal,
    /// What each takeaway that could not be used says, empty where it says nothing: it names no
    /// move of a game, no side or no text. The caller decides what the loss means.
    pub(crate) unusable: Vec<String>,
}

/// The answered text of `value`, without control characters and without white space around it.
fn answered_text(value: Option<&Value>) -> String {
    tidy(value.and_then(Value::as_str).unwrap_or_default())
        .trim()
        .to_owned()
}

/// What a takeaway that cannot be used says: its text, or all of it as answered when it has none
/// in the asked form, so that a loss is never taken for silence.
fn words_of(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(_) => answered_text(Some(value)),
        _ => match value.get("text") {
            text @ Some(Value::Null | Value::String(_)) => answered_text(text),
            _ => value.to_string(),
        },
    }
}

/// One takeaway, its text held to the bound, or `None` when it cannot be used. A kind of mistake
/// that cannot be one of the player's by its name is none.
fn read_takeaway(value: &Value) -> Option<(ProposedTakeaway, bool)> {
    let move_number = value
        .get("move_number")
        .and_then(Value::as_u64)
        .and_then(|number| u32::try_from(number).ok())
        .filter(|number| (1..=MAX_PROPOSED_MOVE_NUMBER).contains(number))?;
    let side = ProposedSide::deserialize(value.get("side")?).ok()?;
    let text = answered_text(value.get("text"));
    if text.is_empty() {
        return None;
    }
    let fitted = FittedText::within(&text, MAX_TAKEAWAY_TEXT_BYTES);
    let category = value
        .get("category")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|name| super::plain(name, MAX_CATEGORY_NAME_CHARS))
        .map(str::to_owned);
    Some((
        ProposedTakeaway {
            move_number,
            side,
            category,
            text: fitted.text,
        },
        fitted.cut,
    ))
}

/// Reads the `conclusion` and the `takeaways` of one answered object; either may be missing, and
/// both missing or empty means there is nothing to note. Long texts are cut, takeaways for one move
/// and side are merged into the first of them ([`merge_takeaway`]) before the bound of
/// [`MAX_HISTORY_TAKEAWAYS`] applies, and a takeaway for a further move is left out; the note says
/// so (`shortened`). Fields of any other name, such as principle marks, are ignored. `None` when
/// the conclusion is no text or the takeaways are no list.
pub(crate) fn read_note(object: &Map<String, Value>) -> Option<ReadNote> {
    let conclusion = match object.get("conclusion") {
        None | Some(Value::Null | Value::String(_)) => answered_text(object.get("conclusion")),
        Some(_) => return None,
    };
    let answered = match object.get("takeaways") {
        None | Some(Value::Null) => &[],
        Some(Value::Array(takeaways)) => takeaways.as_slice(),
        Some(_) => return None,
    };
    let conclusion = FittedText::within(&conclusion, MAX_CONCLUSION_BYTES);
    let mut shortened = conclusion.cut;
    let mut takeaways: Vec<ProposedTakeaway> = Vec::new();
    let mut unusable = Vec::new();
    for value in answered {
        let Some((takeaway, cut)) = read_takeaway(value) else {
            unusable.push(words_of(value));
            continue;
        };
        shortened |= cut;
        let full = takeaways.len() == MAX_HISTORY_TAKEAWAYS;
        let earlier = takeaways
            .iter_mut()
            .find(|seen| seen.move_number == takeaway.move_number && seen.side == takeaway.side);
        match earlier {
            Some(first) => shortened |= merge_takeaway(first, takeaway),
            None if full => shortened = true,
            None => takeaways.push(takeaway),
        }
    }
    Some(ReadNote {
        note: PersonalGameNoteProposal {
            conclusion: conclusion.text,
            takeaways,
            shortened,
        },
        unusable,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn read(value: Value) -> ReadNote {
        read_note(value.as_object().expect("an object")).expect("a readable note")
    }

    fn at_move(move_number: u32, side: &str, text: &str) -> Value {
        json!({ "move_number": move_number, "side": side, "category": null, "text": text })
    }

    #[test]
    fn a_valid_reply_is_read_with_its_takeaways_and_without_principle_marks() {
        let ReadNote { note, unusable } = read(json!({
            "conclusion": "  I lost the thread in the middlegame.  ",
            "takeaways": [
                { "move_number": 12, "side": "black", "category": " Missed tactic ", "text": "Check forcing moves first." },
                { "move_number": MAX_PROPOSED_MOVE_NUMBER, "side": "white", "category": null, "text": "Calm endgame." },
            ],
            "principle_marks": [{ "principle_id": "p-1", "kept": false }]
        }));
        assert_eq!(note.conclusion, "I lost the thread in the middlegame.");
        assert_eq!(
            note.takeaways[0],
            ProposedTakeaway {
                move_number: 12,
                side: ProposedSide::Black,
                category: Some("Missed tactic".into()),
                text: "Check forcing moves first.".into(),
            }
        );
        assert_eq!(note.takeaways[1].category, None);
        assert!(!note.shortened);
        assert!(unusable.is_empty());
    }

    #[test]
    fn a_text_at_its_bound_stays_whole_and_a_longer_one_is_cut_and_marked() {
        let whole = read(json!({
            "conclusion": "c".repeat(MAX_CONCLUSION_BYTES),
            "takeaways": [at_move(1, "white", &"t".repeat(MAX_TAKEAWAY_TEXT_BYTES))],
        }));
        assert!(!whole.note.shortened);

        let conclusion = read(json!({ "conclusion": "c".repeat(MAX_CONCLUSION_BYTES + 1) })).note;
        assert_eq!(conclusion.conclusion.len(), MAX_CONCLUSION_BYTES);
        assert!(conclusion.shortened);

        // A text is cut between two characters, never inside one.
        let wide = "é".repeat(MAX_TAKEAWAY_TEXT_BYTES);
        let takeaway = read(json!({ "takeaways": [at_move(1, "white", &wide)] })).note;
        assert!(takeaway.takeaways[0].text.len() <= MAX_TAKEAWAY_TEXT_BYTES);
        assert!(takeaway.takeaways[0].text.chars().all(|c| c == 'é'));
        assert!(takeaway.shortened);
    }

    #[test]
    fn control_characters_go_and_a_kind_of_mistake_beyond_its_bound_is_none() {
        let mut named = at_move(3, "white", "bell\u{0007}");
        named["category"] = json!("k".repeat(MAX_CATEGORY_NAME_CHARS + 1));
        let note = read(json!({ "conclusion": "One.\r\n\r\nTwo.", "takeaways": [named] })).note;
        assert_eq!(note.conclusion, "One.\n\nTwo.");
        assert_eq!(note.takeaways[0].text, "bell");
        assert_eq!(note.takeaways[0].category, None);
        assert!(!note.shortened);
    }

    #[test]
    fn nothing_to_note_is_an_empty_note_and_another_shape_is_none() {
        for nothing in [
            json!({ "conclusion": "", "takeaways": [] }),
            json!({ "conclusion": "  " }),
            json!({ "conclusion": null, "takeaways": null }),
        ] {
            let ReadNote { note, unusable } = read(nothing);
            assert!(note.conclusion.is_empty() && note.takeaways.is_empty());
            assert!(!note.shortened && unusable.is_empty());
        }
        for other in [json!({ "conclusion": 3 }), json!({ "takeaways": "none" })] {
            assert!(read_note(other.as_object().unwrap()).is_none(), "{other}");
        }
    }

    #[test]
    fn a_takeaway_that_cannot_be_used_is_left_out_with_its_words() {
        let mut no_side = at_move(35, "white", "Move 35 was the mistake");
        no_side["side"] = Value::Null;
        let ReadNote { note, unusable } = read(json!({ "conclusion": "c", "takeaways": [
            no_side,
            at_move(0, "white", "before the game"),
            at_move(MAX_PROPOSED_MOVE_NUMBER + 1, "white", "after it"),
            at_move(4, "green", "no such side"),
            at_move(5, "white", "   "),
            "only words",
            null,
            { "move_number": 7, "side": "white", "text": null },
            // No text in the asked form: everything it says.
            { "move_number": 8, "side": "white", "text": ["in a list"] },
            { "comment": "under another name" },
            at_move(6, "black", "kept"),
        ] }));
        assert_eq!(note.takeaways.len(), 1);
        assert_eq!(note.takeaways[0].text, "kept");
        assert_eq!(
            unusable,
            [
                "Move 35 was the mistake",
                "before the game",
                "after it",
                "no such side",
                "",
                "only words",
                "",
                "",
                r#"{"move_number":8,"side":"white","text":["in a list"]}"#,
                r#"{"comment":"under another name"}"#,
            ]
        );
        assert!(!note.shortened);
    }

    #[test]
    fn takeaways_at_the_same_move_merge_before_the_bound() {
        let history = |takeaways: Vec<Value>| read(json!({ "takeaways": takeaways })).note;
        // Distinct texts: the later goes on a new line of the first; another side stays apart.
        let merged = history(vec![
            at_move(12, "white", "I saw the fork too late."),
            at_move(12, "black", "Black's answer."),
            at_move(12, "white", "Next time check every knight move."),
        ]);
        assert_eq!(merged.takeaways.len(), 2);
        assert_eq!(
            merged.takeaways[0].text,
            "I saw the fork too late.\nNext time check every knight move."
        );
        assert_eq!(merged.takeaways[1].side, ProposedSide::Black);
        assert!(!merged.shortened);
        // The merged text is cut at the takeaway's bound, and the note says so.
        let long = "x".repeat(MAX_TAKEAWAY_TEXT_BYTES - 10);
        let cut = history(vec![
            at_move(9, "white", &long),
            at_move(9, "white", "y".repeat(40).as_str()),
        ]);
        assert_eq!(cut.takeaways[0].text.len(), MAX_TAKEAWAY_TEXT_BYTES);
        assert!(cut.takeaways[0].text.starts_with(&long));
        assert!(cut.shortened);
        // Nine takeaways with two at one move keep all eight distinct moves.
        let mut nine: Vec<Value> = (1..=8)
            .map(|n| at_move(n, "white", &format!("Move {n}")))
            .collect();
        nine.insert(3, at_move(2, "white", "More about move 2"));
        let kept = history(nine);
        assert_eq!(
            kept.takeaways
                .iter()
                .map(|t| t.move_number)
                .collect::<Vec<_>>(),
            (1..=8).collect::<Vec<_>>()
        );
        assert_eq!(kept.takeaways[1].text, "Move 2\nMore about move 2");
        assert!(!kept.shortened);
        // A takeaway for a ninth move is left out and marked, and a later one for a move already
        // there still merges.
        let mut late: Vec<Value> = (1..=8)
            .map(|n| at_move(n, "white", &format!("Move {n}")))
            .collect();
        late.push(at_move(8, "white", "Late thought on move 8"));
        assert!(!history(late.clone()).shortened);
        late.push(at_move(9, "white", "left out"));
        let full = history(late.clone());
        assert_eq!(full.takeaways.len(), MAX_HISTORY_TAKEAWAYS);
        assert_eq!(full.takeaways[7].text, "Move 8\nLate thought on move 8");
        assert!(full.shortened);
        // One that cannot be used is reported as such, also behind a full list.
        late.pop();
        late.push(at_move(0, "white", "no move"));
        let behind = read(json!({ "takeaways": late }));
        assert_eq!(behind.unusable, ["no move"]);
        assert!(!behind.note.shortened);
    }

    /// One case of `src/utils/coach/gameNoteMergeCases.json`, the file the renderer's
    /// `mergeNotes` test reads as well (step 11b, T5).
    #[derive(serde::Deserialize)]
    struct MergeCase {
        name: String,
        first: CaseTakeaway,
        later: CaseTakeaway,
        merged: CaseMerged,
    }

    #[derive(serde::Deserialize)]
    struct CaseTakeaway {
        text: String,
        category: Option<String>,
    }

    #[derive(serde::Deserialize)]
    struct CaseMerged {
        text: String,
        category: Option<String>,
        cut: bool,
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
            let cut = merge_takeaway(&mut first, takeaway(&case.later));
            assert_eq!(cut, case.merged.cut, "{}", case.name);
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
            let FittedText { text: result, cut } = merge_conclusion(&first, &case.later);
            assert_eq!(cut, case.name.contains("cut"), "{}", case.name);
            assert_eq!(result, merged, "{}", case.name);
            assert!(result.len() <= MAX_CONCLUSION_BYTES, "{}", case.name);
        }
    }
}
