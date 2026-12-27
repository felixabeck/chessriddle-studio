//! What a tool answers the model when it cannot read the call's arguments: the field that is wrong
//! and why, beside the shape the tool expects.

use std::fmt::Display;

use serde::de::DeserializeOwned;
use serde_json::Value;

use super::personal_tools::{coded_error_result, error_result};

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
}
