//! What a Coach tool answers the model: results fenced and cut to the size limit, pages of whole
//! lines and items, store failures, and arguments that cannot be read, with the field that is wrong
//! and why.

use std::fmt::Display;

use serde::de::DeserializeOwned;
use serde_json::{json, Value};

use super::{
    error::CoachError,
    lookup_record::MAX_KEPT_RESULT_BYTES,
    notebook::{
        truncate_chars, NotebookError, MAX_COACH_CHANGES_PER_TURN, MAX_COACH_LESSONS_PER_TURN,
    },
    personal_briefing::{defused_len, pack_counted_items, truncate_for_fence},
    prompt,
};

/// Maximum UTF-8 byte length of any single tool result returned to the model (24 KiB, C4).
pub(crate) const MAX_TOOL_RESULT_BYTES: usize = 24 * 1024;
const RESULT_CUT_LINE: &str = "\n(Result was cut to fit the size limit.)";

pub(crate) fn error_result(message: &str) -> String {
    json!({ "error": message }).to_string()
}

/// A failed tool call with a stable `code` the model can act on, beside its message.
pub(crate) fn coded_error_result(code: &str, message: &str) -> String {
    json!({ "error": message, "code": code }).to_string()
}

/// A tool result fenced as data under `tag` and cut to [`MAX_TOOL_RESULT_BYTES`] with a line.
pub(crate) fn bound_tool_result(tag: &str, body: &str) -> String {
    bound_tool_result_with_tail(tag, body, None)
}

/// [`bound_tool_result`] whose last line `tail` is kept whole: the body is cut first.
pub(crate) fn bound_tool_result_with_tail(tag: &str, body: &str, tail: Option<&str>) -> String {
    let overhead = format!("<{tag}>\n\n</{tag}>").len();
    let tail_len = tail.map_or(0, |tail| defused_len(tag, tail) + 1);
    let inner_budget = MAX_TOOL_RESULT_BYTES.saturating_sub(overhead + tail_len);
    let mut bounded = truncate_for_fence(Some(tag), body, inner_budget, RESULT_CUT_LINE);
    if let Some(tail) = tail {
        bounded.push('\n');
        bounded.push_str(tail);
    }
    prompt::fenced(tag, &bounded)
}

/// The bytes of the longest `end(shown)` that up to `count` lines can have.
pub(super) fn longest_end(tag: &str, count: usize, end: impl Fn(usize) -> String) -> usize {
    (0..=count)
        .map(|shown| defused_len(tag, &end(shown)))
        .max()
        .unwrap_or_default()
}

/// As many whole `lines` as fit in `max_bytes` beside `end(shown)`, which follows them and is always
/// kept; `shown` is the number of lines that stand before it.
pub(super) fn whole_lines_with_end(
    tag: &str,
    lines: &[String],
    max_bytes: usize,
    end: impl Fn(usize) -> String,
) -> String {
    let end_len = longest_end(tag, lines.len(), &end);
    let (text, shown) =
        pack_counted_items(tag, lines, max_bytes.saturating_sub(end_len), "", false);
    format!("{}{}", text.trim_end(), end(shown))
}

/// A page of `lines` (the items from `offset` of `total`) fenced under `tag` within
/// [`MAX_TOOL_RESULT_BYTES`]: whole lines only, so every item of the page is either shown or named
/// as the next offset. `head` (lines before them, or empty), the range and `end` (text after it, or
/// empty) are always kept.
pub(crate) fn paged_tool_result(
    tag: &str,
    head: &str,
    lines: &[String],
    offset: usize,
    total: usize,
    end: &str,
) -> String {
    let head = if head.is_empty() {
        String::new()
    } else {
        format!("{head}\n")
    };
    let range = |shown: usize| {
        let last = offset + shown;
        let more = if last < total {
            format!(" Go on from offset {last}.")
        } else {
            String::new()
        };
        format!("\nShowing {}–{last} of {total}.{more}{end}", offset + 1)
    };
    let room = MAX_TOOL_RESULT_BYTES.saturating_sub(prompt::fenced(tag, &head).len());
    let page = whole_lines_with_end(tag, lines, room, range);
    prompt::fenced(tag, &format!("{head}{page}"))
}

/// The items read by identifier (identifier and text), whole ones only, fenced under `tag` within
/// [`MAX_TOOL_RESULT_BYTES`]; those that do not fit beside the others are named at the end.
pub(super) fn whole_items_result(tag: &str, items: &[(String, String)]) -> String {
    const BETWEEN: &str = "\n\n---\n\n";
    let left_out_line = |ids: &[&str]| {
        format!(
            "Not shown, the result would be too long: {}. Read them in a call of their own.",
            ids.join(", ")
        )
    };
    let texts: Vec<&str> = items.iter().map(|(_, text)| text.as_str()).collect();
    let whole = prompt::fenced(tag, &texts.join(BETWEEN));
    if whole.len() <= MAX_TOOL_RESULT_BYTES {
        return whole;
    }
    let all: Vec<&str> = items.iter().map(|(id, _)| id.as_str()).collect();
    let mut room = MAX_TOOL_RESULT_BYTES
        .saturating_sub(prompt::fenced(tag, "").len() + defused_len(tag, &left_out_line(&all)));
    let mut shown = Vec::new();
    let mut left_out = Vec::new();
    for (id, text) in items {
        let needed = defused_len(tag, text) + BETWEEN.len();
        if needed <= room {
            room -= needed;
            shown.push(text.clone());
        } else {
            left_out.push(id.as_str());
        }
    }
    if !left_out.is_empty() {
        shown.push(left_out_line(&left_out));
    }
    bound_tool_result(tag, &shown.join(BETWEEN))
}

/// The offset a paged result names for its next page.
#[cfg(test)]
pub(crate) fn next_offset(page: &str) -> Option<usize> {
    let rest = page.split("Go on from offset ").nth(1)?;
    rest.split('.').next()?.parse().ok()
}

/// What stands in a write's result where the stored text of an item was left out.
pub(crate) const READ_BACK_LEFT_OUT: &str =
    "Not shown, the result would be too long. The outcome holds.";

/// The characters an outcome's texts are cut to, one after the other, when the outcomes alone are
/// too long: only names and reasons are ever that long, identifiers are shorter than the last.
const SHORT_OUTCOME_CHARS: [usize; 3] = [200, 100, 50];

/// The result of a batch of writes, `{ key: items }` fenced under `tag` within
/// [`MAX_KEPT_RESULT_BYTES`], so the next question still knows its outcomes and change ids. Every
/// item keeps its outcome, reason and identifiers. What was stored, its field `read_back`, stands whole while there is room, item after item, and otherwise
/// says that it was left out ([`READ_BACK_LEFT_OUT`]).
pub(crate) fn written_items_result(
    tag: &str,
    key: &str,
    read_back: &str,
    items: Vec<Value>,
) -> String {
    let render =
        |items: &[Value]| serde_json::to_string_pretty(&json!({ key: items })).unwrap_or_default();
    let room = MAX_KEPT_RESULT_BYTES.saturating_sub(prompt::fenced(tag, "").len());
    let fits = |items: &[Value]| defused_len(tag, &render(items)) <= room;
    if fits(&items) {
        return prompt::fenced(tag, &render(&items));
    }
    let mut shown = items.clone();
    for item in &mut shown {
        if let Some(stored) = item.get_mut(read_back) {
            *stored = json!(READ_BACK_LEFT_OUT);
        }
    }
    for max_chars in SHORT_OUTCOME_CHARS {
        if fits(&shown) {
            break;
        }
        for (field, value) in shown.iter_mut().filter_map(Value::as_object_mut).flatten() {
            if let (true, Value::String(text)) = (field != read_back, value) {
                *text = truncate_chars(text, max_chars);
            }
        }
    }
    for (index, item) in items.iter().enumerate() {
        let Some(stored) = item.get(read_back) else {
            continue;
        };
        let left_out = std::mem::replace(&mut shown[index][read_back], stored.clone());
        if !fits(&shown) {
            shown[index][read_back] = left_out;
        }
    }
    bound_tool_result(tag, &render(&shown))
}

pub(crate) fn map_store_error(
    err: NotebookError,
    turn_id: &str,
    tool: &str,
) -> Result<String, CoachError> {
    match err {
        NotebookError::Cancelled => Err(CoachError::Cancelled),
        NotebookError::InvalidInput => Ok(error_result("Invalid arguments for notebook query.")),
        NotebookError::NotFound => Ok(error_result("Requested item was not found.")),
        NotebookError::Unavailable
        | NotebookError::Damaged
        | NotebookError::TooNew
        | NotebookError::Storage
        | NotebookError::WriteFailed
        | NotebookError::Full
        | NotebookError::FocusLimit
        | NotebookError::GameNotRestored
        // Only a player's save is refused as changed meanwhile; listed so a Coach tool that ever
        // meets it reports a store failure rather than panicking.
        | NotebookError::Conflict => {
            log::warn!(
                "personal_coach: tool store read failed (turn_id={turn_id}, tool={tool}): {err:?}"
            );
            Ok(error_result("The notebook store could not be read."))
        }
    }
}

#[derive(Clone, Copy)]
pub(super) enum WriteOp {
    Create,
    Modify,
}

pub(super) fn map_write_store_error(
    err: NotebookError,
    op: WriteOp,
    turn_id: &str,
    tool: &str,
) -> Result<String, CoachError> {
    match err {
        NotebookError::Cancelled => Err(CoachError::Cancelled),
        NotebookError::Full => Ok(error_result(&match op {
            WriteOp::Create => format!(
                "Refused: at most {MAX_COACH_CHANGES_PER_TURN} notebook changes, and \
                 {MAX_COACH_LESSONS_PER_TURN} new lessons beside them, are allowed in one turn, or \
                 the notebook is full."
            ),
            WriteOp::Modify => format!(
                "Refused: at most {MAX_COACH_CHANGES_PER_TURN} notebook changes are allowed in one \
                 turn."
            ),
        })),
        NotebookError::NotFound => Ok(error_result(
            "Refused: no notebook entry was found with that identifier.",
        )),
        NotebookError::InvalidInput => Ok(error_result(match op {
            WriteOp::Create => "Refused: invalid entry kind or field exceeds notebook bounds.",
            WriteOp::Modify => "Refused: a field exceeds the notebook's bounds.",
        })),
        NotebookError::Unavailable
        | NotebookError::Damaged
        | NotebookError::TooNew
        | NotebookError::Storage
        | NotebookError::WriteFailed
        | NotebookError::FocusLimit
        | NotebookError::GameNotRestored
        // Only a player's save is refused as changed meanwhile; listed so a Coach tool that ever
        // meets it reports a store failure rather than panicking.
        | NotebookError::Conflict => {
            log::warn!(
                "personal_coach: tool store write failed (turn_id={turn_id}, tool={tool}): {err:?}"
            );
            Ok(error_result("The notebook store could not be written."))
        }
    }
}

/// The most characters of a parser's reason a refusal carries. A reason quotes the wrong value,
/// which may be a whole note.
const MAX_REASON_CHARS: usize = 300;
/// How much of a longer reason's end is kept: it says what was expected.
const REASON_END_CHARS: usize = 120;

/// Reads a tool call's arguments; an error result that names the wrong field and says what is
/// `expected`, a phrase such as "expected { id: string }.".
pub(crate) fn tool_arguments<T: DeserializeOwned>(
    arguments: &str,
    expected: &str,
) -> Result<T, String> {
    expected_arguments(arguments, expected).map_err(|detail| invalid_arguments(&detail))
}

/// [`tool_arguments`] of the tools whose errors carry a stable code.
pub(crate) fn coded_tool_arguments<T: DeserializeOwned>(
    arguments: &str,
    expected: &str,
) -> Result<T, String> {
    expected_arguments(arguments, expected).map_err(|detail| coded_invalid_arguments(&detail))
}

fn expected_arguments<T: DeserializeOwned>(arguments: &str, expected: &str) -> Result<T, String> {
    parse_arguments(arguments).map_err(|reason| format!("{reason}; {expected}"))
}

/// The error result for arguments that were refused because of `detail`.
pub(crate) fn invalid_arguments(detail: &str) -> String {
    error_result(&format!("Invalid arguments: {detail}"))
}

/// [`invalid_arguments`] with the stable code of the tools whose errors carry one.
pub(crate) fn coded_invalid_arguments(detail: &str) -> String {
    coded_error_result("invalidArguments", &format!("Invalid arguments: {detail}"))
}

/// Reads a tool call's arguments; the reason with the path of the wrong field when they do not
/// have the shape of `T`. Text after them is refused.
pub(crate) fn parse_arguments<T: DeserializeOwned>(arguments: &str) -> Result<T, String> {
    let mut parser = serde_json::Deserializer::from_str(arguments);
    let read = serde_path_to_error::deserialize(&mut parser).map_err(|error| reason_of(&error))?;
    parser
        .end()
        .map_err(|error| cut_reason(&error.to_string()))?;
    Ok(read)
}

/// [`parse_arguments`] for a part of the arguments that was read as any value before.
pub(crate) fn parse_value<T: DeserializeOwned>(value: Value) -> Result<T, String> {
    serde_path_to_error::deserialize(value).map_err(|error| reason_of(&error))
}

fn reason_of<E: Display>(error: &serde_path_to_error::Error<E>) -> String {
    let path = error.path();
    let reason = if path.iter().next().is_none() {
        error.inner().to_string()
    } else {
        format!("{path}: {}", error.inner())
    };
    cut_reason(&reason)
}

/// `reason` within [`MAX_REASON_CHARS`], cut in the middle.
fn cut_reason(reason: &str) -> String {
    let count = reason.chars().count();
    if count <= MAX_REASON_CHARS {
        return reason.to_owned();
    }
    let start: String = reason
        .chars()
        .take(MAX_REASON_CHARS - REASON_END_CHARS - 1)
        .collect();
    let end: String = reason.chars().skip(count - REASON_END_CHARS).collect();
    format!("{start}…{end}")
}

#[cfg(test)]
mod tests {
    use serde::Deserialize;

    use super::*;

    #[derive(Debug, Deserialize, PartialEq)]
    #[serde(deny_unknown_fields)]
    struct Item {
        name: String,
        #[serde(default)]
        minutes: Option<u32>,
    }

    #[derive(Debug, Deserialize, PartialEq)]
    #[serde(deny_unknown_fields)]
    struct Args {
        items: Vec<Item>,
    }

    fn reason(arguments: &str) -> String {
        parse_arguments::<Args>(arguments).unwrap_err()
    }

    #[test]
    fn a_wrong_value_is_named_with_its_path() {
        assert!(
            reason(r#"{"items":[{"name":"a"},{"name":"b","minutes":"30"}]}"#)
                .starts_with("items[1].minutes: invalid type: string \"30\", expected u32"),
        );
        assert!(
            reason(r#"{"items":[{"minutes":30}]}"#).starts_with("items[0]: missing field `name`")
        );
        let unknown = reason(r#"{"items":[{"name":"a","minuts":30}]}"#);
        assert!(
            unknown.starts_with("items[0].minuts: unknown field `minuts`"),
            "{unknown}"
        );
        // Without a path there is only the parser's own reason.
        assert!(reason("{}").starts_with("missing field `items`"));
        assert_eq!(
            parse_value::<Args>(serde_json::json!({ "items": [{ "name": 1 }] })).unwrap_err(),
            "items[0].name: invalid type: integer `1`, expected a string"
        );
    }

    #[test]
    fn valid_arguments_are_read_and_text_after_them_is_refused() {
        let valid = r#"{"items":[{"name":"a","minutes":30}]}"#;
        assert_eq!(
            parse_arguments::<Args>(valid),
            Ok(Args {
                items: vec![Item {
                    name: "a".into(),
                    minutes: Some(30)
                }]
            })
        );
        assert!(reason(&format!("{valid} {valid}")).starts_with("trailing characters"));
    }

    #[test]
    fn a_long_reason_keeps_its_path_and_what_was_expected() {
        let long = "ä".repeat(5_000);
        let cut = reason(&format!(
            r#"{{"items":[{{"name":"a","minutes":"{long}"}}]}}"#
        ));
        assert_eq!(cut.chars().count(), MAX_REASON_CHARS);
        assert!(cut.starts_with("items[0].minutes: invalid type: string"));
        assert!(cut.contains("expected u32"), "{cut}");
    }

    #[test]
    fn a_refusal_carries_the_reason_and_the_expected_shape() {
        let refusal = tool_arguments::<Args>(r#"{"items":1}"#, "expected { items: [{ name }] }.")
            .unwrap_err();
        let refusal: Value = serde_json::from_str(&refusal).unwrap();
        let text = refusal["error"].as_str().unwrap();
        assert!(
            text.starts_with("Invalid arguments: items: invalid type: integer `1`"),
            "{text}"
        );
        assert!(
            text.ends_with("; expected { items: [{ name }] }."),
            "{text}"
        );
        assert!(refusal.get("code").is_none());
        let coded = coded_tool_arguments::<Args>(r#"{"items":1}"#, "expected {}.").unwrap_err();
        let coded: Value = serde_json::from_str(&coded).unwrap();
        assert_eq!(coded["code"], "invalidArguments");
        assert!(coded["error"]
            .as_str()
            .unwrap()
            .contains("items: invalid type"));
    }

    /// f-20261224-64: every outcome of a batch of writes stands in its result, whatever was stored.
    #[test]
    fn a_write_result_keeps_every_outcome_and_leaves_whole_read_backs_out() {
        let item = |index: usize, stored: usize| {
            json!({ "game": format!("g{index}"), "outcome": "written",
                    "change_id": format!("c{index}"), "now": "x".repeat(stored) })
        };
        let parsed = |result: &str| -> Vec<Value> {
            assert!(result.len() <= MAX_KEPT_RESULT_BYTES);
            let json = result
                .strip_prefix("<r>\n")
                .and_then(|rest| rest.strip_suffix("\n</r>"))
                .unwrap();
            let value: Value = serde_json::from_str(json).unwrap();
            value["games"].as_array().unwrap().clone()
        };
        // All fit: nothing is left out.
        let small = vec![item(0, 100), item(1, 100)];
        assert_eq!(
            parsed(&written_items_result("r", "games", "now", small.clone())),
            small
        );
        // The second is too long beside the first, the third fits again. The whole stays short
        // enough for the record the next question carries.
        let items = vec![item(0, 12_000), item(1, 12_000), item(2, 5_000)];
        let shown = parsed(&written_items_result("r", "games", "now", items.clone()));
        assert_eq!(shown[0], items[0]);
        assert_eq!(shown[1]["now"], READ_BACK_LEFT_OUT);
        assert_eq!(shown[1]["change_id"], "c1");
        assert_eq!(shown[2], items[2]);
        // Outcomes too long by themselves are shortened, never dropped.
        let refused: Vec<Value> = (0..40)
            .map(|index| {
                json!({ "title": "ü".repeat(2_000), "outcome": "refused",
                        "reason": format!("Reason {index}: {}", "y".repeat(900)) })
            })
            .collect();
        let shown = parsed(&written_items_result("r", "games", "now", refused));
        assert_eq!(shown.len(), 40);
        assert!(shown[39]["reason"]
            .as_str()
            .unwrap()
            .starts_with("Reason 39"));
    }

    /// Items read by identifier come whole or are named, never cut away at the end.
    #[test]
    fn items_that_do_not_fit_are_named_with_their_identifier() {
        let items: Vec<(String, String)> = [("a", 14_000), ("b", 14_000), ("c", 500)]
            .iter()
            .map(|(id, length)| (id.to_string(), id.repeat(*length)))
            .collect();
        let result = whole_items_result("r", &items);
        assert!(result.len() <= MAX_TOOL_RESULT_BYTES);
        assert!(result.contains(&items[0].1) && result.contains(&items[2].1));
        assert!(!result.contains("bb") && !result.contains("cut to fit"));
        assert!(
            result.contains("would be too long: b. Read them"),
            "{result}"
        );
        // Two that fill the result to its last bytes need no room for that line.
        let exact = [
            ("a".to_owned(), "a".repeat(12_000)),
            ("b".to_owned(), "b".repeat(MAX_TOOL_RESULT_BYTES - 12_020)),
        ];
        assert!(!whole_items_result("r", &exact).contains("Not shown"));
        let both = whole_items_result("r", &items[1..]);
        assert_eq!(
            both,
            format!("<r>\n{}\n\n---\n\n{}\n</r>", items[1].1, items[2].1)
        );
    }
}
