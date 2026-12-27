//! The text the Coach saves from the running conversation: which messages may be copied, and how a
//! whole message, the passage between two anchors or a composed text is selected.

use serde::Deserialize;

use super::{conversation::Exchange, notebook::MAX_BODY_BYTES, tool_result::error_result};

/// Most characters of an anchor that names a passage by its first or last words (step 21, C).
const MAX_ANCHOR_CHARS: usize = 200;

/// Where a text the Coach saves (a material's file, the chess background) comes from: a message of the running conversation, whole or
/// between two anchors, or text the Coach composed (step 21, C; package A).
#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum TextSource {
    WholeMessage,
    Passage,
    Composed,
}

/// Whose messages a copy looks in, newest first.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum CopySpeaker {
    Player,
    Coach,
}

/// One copyable message of the running conversation, newest first at index 0.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CopyableMessage {
    pub speaker: CopySpeaker,
    pub text: String,
}

/// Newest-first copyable messages: this turn's player words, then each completed exchange's Coach
/// answer and player words.
pub(crate) fn copyable_messages(this_turn: &str, exchanges: &[Exchange]) -> Vec<CopyableMessage> {
    let mut messages = Vec::with_capacity(1 + exchanges.len() * 2);
    messages.push(CopyableMessage {
        speaker: CopySpeaker::Player,
        text: this_turn.to_owned(),
    });
    for exchange in exchanges.iter().rev() {
        messages.push(CopyableMessage {
            speaker: CopySpeaker::Coach,
            text: super::strip_answer_note(&exchange.answer).to_owned(),
        });
        messages.push(CopyableMessage {
            speaker: CopySpeaker::Player,
            text: super::strip_picture_note(&exchange.question).to_owned(),
        });
    }
    messages
}

fn filtered_copy_messages(
    messages: &[CopyableMessage],
    from: Option<CopySpeaker>,
) -> Vec<&CopyableMessage> {
    messages
        .iter()
        .filter(|message| from.is_none_or(|speaker| message.speaker == speaker))
        .collect()
}

fn check_anchor(anchor: &str) -> Result<(), String> {
    let chars = anchor.chars().count();
    if chars == 0 || chars > MAX_ANCHOR_CHARS {
        Err(format!(
            "each anchor holds 1 to {MAX_ANCHOR_CHARS} characters"
        ))
    } else {
        Ok(())
    }
}

/// Where in `text` the passage from the start of `begins_with` to the end of `ends_with` stands
/// (step 21, C). Each anchor must occur exactly once; `ends_with` must start at or after the start
/// of `begins_with` and end at or after its end. The error is the refusal's reason, which calls
/// the text `place`.
pub(crate) fn passage_range(
    text: &str,
    begins_with: &str,
    ends_with: &str,
    place: &str,
) -> Result<std::ops::Range<usize>, String> {
    check_anchor(begins_with)?;
    check_anchor(ends_with)?;
    let only = |anchor: &str, name: &str| -> Result<usize, String> {
        let mut found = text.match_indices(anchor).map(|(index, _)| index);
        match (found.next(), found.next()) {
            (Some(index), None) => Ok(index),
            (None, _) => Err(format!("{name} is not in {place}")),
            (Some(_), Some(_)) => Err(format!(
                "{name} occurs more than once in {place}; give more words"
            )),
        }
    };
    let start = only(begins_with, "begins_with")?;
    let end_start = only(ends_with, "ends_with")?;
    let end = end_start + ends_with.len();
    if end_start < start || end < start + begins_with.len() {
        return Err("ends_with must come after begins_with".to_owned());
    }
    Ok(start..end)
}

/// The passage of `message` between two anchors ([`passage_range`]).
fn passage_between<'a>(
    message: &'a str,
    begins_with: &str,
    ends_with: &str,
) -> Result<&'a str, String> {
    passage_range(message, begins_with, ends_with, "the message").map(|range| &message[range])
}

/// Text the Coach composed, at most `max_bytes` long.
fn composed_body(body: Option<&str>, max_bytes: usize) -> Result<String, String> {
    let Some(body) = body else {
        return Err(error_result("Refused: text composed needs body."));
    };
    if body.is_empty() || body.len() > max_bytes || body.contains('\0') {
        return Err(error_result(&format!(
            "Refused: composed text must be 1 to {} KiB and contain no NUL characters.",
            max_bytes / 1024
        )));
    }
    nonempty_text(body)
}

fn nonempty_text(text: &str) -> Result<String, String> {
    if text.trim().is_empty() {
        return Err(error_result("Refused: the text is empty."));
    }
    Ok(text.to_owned())
}

fn whole_message_text(
    messages: &[CopyableMessage],
    from: Option<CopySpeaker>,
    message: Option<u32>,
) -> Result<String, String> {
    let Some(index) = message else {
        if matches!(from, Some(CopySpeaker::Coach)) {
            return Err(error_result(
                "Refused: whole_message without message takes this turn's player question; name a \
                 message or leave from out.",
            ));
        }
        let Some(first) = messages
            .first()
            .filter(|message| message.speaker == CopySpeaker::Player)
        else {
            return Err(no_copy_message_refusal(None));
        };
        return nonempty_text(&first.text);
    };
    let filtered = filtered_copy_messages(messages, from);
    let Some(chosen) = filtered.get(index as usize) else {
        return Err(error_result("Refused: there is no message at that index."));
    };
    nonempty_text(&chosen.text)
}

fn no_copy_message_refusal(from: Option<CopySpeaker>) -> String {
    error_result(&format!(
        "Refused: this turn has no message of the {} to take the text from.",
        match from {
            Some(CopySpeaker::Coach) => "Coach",
            _ => "player",
        }
    ))
}

fn passage_from_messages(
    messages: &[CopyableMessage],
    from: Option<CopySpeaker>,
    begins_with: Option<&str>,
    ends_with: Option<&str>,
) -> Result<String, String> {
    let (Some(begins_with), Some(ends_with)) = (begins_with, ends_with) else {
        return Err(error_result(
            "Refused: text passage needs begins_with and ends_with.",
        ));
    };
    if let Err(reason) = check_anchor(begins_with).and(check_anchor(ends_with)) {
        return Err(error_result(&format!("Refused: {reason}.")));
    }
    let filtered = filtered_copy_messages(messages, from);
    if filtered.is_empty() {
        return Err(no_copy_message_refusal(from));
    }
    let mut saw_begins = false;
    let mut saw_ends = false;
    for chosen in filtered {
        let has_begins = chosen.text.contains(begins_with);
        let has_ends = chosen.text.contains(ends_with);
        saw_begins |= has_begins;
        saw_ends |= has_ends;
        if !has_begins || !has_ends {
            continue;
        }
        let passage = passage_between(&chosen.text, begins_with, ends_with)
            .map_err(|reason| error_result(&format!("Refused: {reason}.")))?;
        return nonempty_text(passage);
    }
    Err(error_result(if !saw_begins {
        "Refused: begins_with is not in the message."
    } else if !saw_ends {
        "Refused: ends_with is not in the message."
    } else {
        "Refused: begins_with and ends_with are not in the same message."
    }))
}

fn unused_text_field_refusal(
    source: Option<TextSource>,
    from: Option<CopySpeaker>,
    message: Option<u32>,
    begins_with: Option<&str>,
    ends_with: Option<&str>,
    body: Option<&str>,
) -> Option<String> {
    let has_copy =
        from.is_some() || message.is_some() || begins_with.is_some() || ends_with.is_some();
    let has_body = body.is_some();
    let reason = match source {
        None if has_copy || has_body => "from, message, begins_with, ends_with and body need text",
        Some(TextSource::Composed) if has_copy => "composed text uses body only",
        Some(TextSource::Passage) if has_body || message.is_some() => {
            "passage uses begins_with and ends_with"
        }
        Some(TextSource::WholeMessage)
            if has_body || begins_with.is_some() || ends_with.is_some() =>
        {
            "whole_message does not take body or anchors"
        }
        _ => return None,
    };
    Some(error_result(&format!("Refused: {reason}.")))
}

/// The text a Coach material write takes from the running conversation or from composed body;
/// `Ok(None)` leaves the file unchanged, `Err` is the refusal the model reads.
pub(crate) fn material_text(
    messages: &[CopyableMessage],
    source: Option<TextSource>,
    from: Option<CopySpeaker>,
    message: Option<u32>,
    begins_with: Option<&str>,
    ends_with: Option<&str>,
    body: Option<&str>,
) -> Result<Option<String>, String> {
    let selection = TextSelection {
        source,
        from,
        message,
        begins_with,
        ends_with,
        body,
    };
    selected_text(messages, selection, MAX_BODY_BYTES)
}

/// The arguments with which a tool names the text to save.
pub(super) struct TextSelection<'a> {
    pub(super) source: Option<TextSource>,
    pub(super) from: Option<CopySpeaker>,
    pub(super) message: Option<u32>,
    pub(super) begins_with: Option<&'a str>,
    pub(super) ends_with: Option<&'a str>,
    pub(super) body: Option<&'a str>,
}

/// The text a `selection` names, in which a composed body holds at most `max_composed_bytes`;
/// `Ok(None)` when it names none, `Err` is the refusal the model reads.
pub(super) fn selected_text(
    messages: &[CopyableMessage],
    selection: TextSelection<'_>,
    max_composed_bytes: usize,
) -> Result<Option<String>, String> {
    let TextSelection {
        source,
        from,
        message,
        begins_with,
        ends_with,
        body,
    } = selection;
    if let Some(refusal) =
        unused_text_field_refusal(source, from, message, begins_with, ends_with, body)
    {
        return Err(refusal);
    }
    match source {
        None => Ok(None),
        Some(TextSource::Composed) => composed_body(body, max_composed_bytes).map(Some),
        Some(TextSource::WholeMessage) => whole_message_text(messages, from, message).map(Some),
        Some(TextSource::Passage) => {
            passage_from_messages(messages, from, begins_with, ends_with).map(Some)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_passage_runs_from_the_start_of_one_anchor_to_the_end_of_the_other() {
        let message = "Intro. # Chapter\nBody text.\nThe end. Outro.";
        assert_eq!(
            passage_between(message, "# Chapter", "The end."),
            Ok("# Chapter\nBody text.\nThe end.")
        );
        // Identical and forward-overlapping anchors are valid.
        assert_eq!(passage_between(message, "Body", "Body"), Ok("Body"));
        assert_eq!(
            passage_between(message, "Body text", "text."),
            Ok("Body text.")
        );
        // An end anchor ending inside or before the start anchor is refused.
        assert!(passage_between(message, "# Chapter\nBody", "# Chapter").is_err());
        assert!(passage_between(message, "Outro", "Intro").is_err());
        assert!(passage_between(message, "", "Outro").is_err());
        assert!(passage_between(message, &"x".repeat(201), "Outro").is_err());
    }

    fn exchange(question: &str, answer: &str) -> Exchange {
        Exchange {
            question: question.into(),
            lookups: None,
            body: question.into(),
            answer: answer.into(),
        }
    }

    #[test]
    fn picture_note_suffix_is_stripped_from_earlier_player_words() {
        assert_eq!(super::super::strip_picture_note("1.e4"), "1.e4");
        assert_eq!(
            super::super::strip_picture_note(
                "1.e4\n\n(The player attached 1 picture to this question.)"
            ),
            "1.e4"
        );
        assert_eq!(
            super::super::strip_picture_note(
                "1.e4\n\n(The player attached 3 pictures to this question.)"
            ),
            "1.e4"
        );
        // A question of pictures alone holds no words of the player.
        for pictures in 1..=3 {
            let alone = super::super::with_picture_note("", pictures);
            assert!(alone.starts_with("(The player attached "), "{alone}");
            assert_eq!(super::super::strip_picture_note(&alone), "");
        }
    }

    #[test]
    fn copyable_messages_are_newest_first_player_then_each_exchange_coach_then_player() {
        let pictured = "oldest\n\n(The player attached 1 picture to this question.)";
        let messages = copyable_messages(
            "now",
            &[
                exchange(pictured, "c-old"),
                exchange("newest-done", &crate::coach::with_stopped_note("c-new")),
                exchange("failed", &crate::coach::with_failed_note("c-failed")),
                exchange("wordless", &crate::coach::with_failed_note("")),
            ],
        );
        assert_eq!(
            messages
                .iter()
                .map(|m| (m.speaker, m.text.as_str()))
                .collect::<Vec<_>>(),
            vec![
                (CopySpeaker::Player, "now"),
                (CopySpeaker::Coach, ""),
                (CopySpeaker::Player, "wordless"),
                (CopySpeaker::Coach, "c-failed"),
                (CopySpeaker::Player, "failed"),
                (CopySpeaker::Coach, "c-new"),
                (CopySpeaker::Player, "newest-done"),
                (CopySpeaker::Coach, "c-old"),
                (CopySpeaker::Player, "oldest"),
            ]
        );
    }

    #[test]
    fn passage_takes_the_first_matching_message_and_refuses_duplicate_anchors_there() {
        let messages = copyable_messages(
            "this turn has none of the anchors",
            &[
                exchange("unique foo then bar here", "c-old"),
                exchange("foo twice foo then bar", "c-new"),
            ],
        );
        let err = material_text(
            &messages,
            Some(TextSource::Passage),
            Some(CopySpeaker::Player),
            None,
            Some("foo"),
            Some("bar"),
            None,
        )
        .unwrap_err();
        assert!(err.contains("more than once"), "{err}");
        assert_eq!(
            material_text(
                &messages,
                Some(TextSource::Passage),
                Some(CopySpeaker::Player),
                None,
                Some("unique foo"),
                Some("bar here"),
                None,
            )
            .unwrap()
            .as_deref(),
            Some("unique foo then bar here")
        );
        let empty_anchor = material_text(
            &messages,
            Some(TextSource::Passage),
            Some(CopySpeaker::Player),
            None,
            Some(""),
            Some("bar"),
            None,
        )
        .unwrap_err();
        assert!(
            empty_anchor.contains("each anchor holds 1 to 200 characters"),
            "{empty_anchor}"
        );
        let long_anchor = material_text(
            &messages,
            Some(TextSource::Passage),
            Some(CopySpeaker::Player),
            None,
            Some(&"x".repeat(201)),
            Some("bar"),
            None,
        )
        .unwrap_err();
        assert!(
            long_anchor.contains("each anchor holds 1 to 200 characters"),
            "{long_anchor}"
        );
    }

    #[test]
    fn whole_message_counts_back_on_the_filtered_list() {
        let messages = copyable_messages(
            "now",
            &[
                exchange("p-old", "c-old"),
                exchange("p-mid", "c-mid"),
                exchange("p-new", "c-new"),
            ],
        );
        assert_eq!(
            material_text(
                &messages,
                Some(TextSource::WholeMessage),
                Some(CopySpeaker::Player),
                Some(2),
                None,
                None,
                None,
            )
            .unwrap()
            .as_deref(),
            Some("p-mid")
        );
        let coach = material_text(
            &messages,
            Some(TextSource::WholeMessage),
            Some(CopySpeaker::Coach),
            None,
            None,
            None,
            None,
        )
        .unwrap_err();
        assert!(coach.contains("without message"), "{coach}");
        assert_eq!(
            material_text(
                &messages,
                Some(TextSource::WholeMessage),
                Some(CopySpeaker::Coach),
                Some(0),
                None,
                None,
                None,
            )
            .unwrap()
            .as_deref(),
            Some("c-new")
        );
        let missing = material_text(
            &messages,
            Some(TextSource::WholeMessage),
            Some(CopySpeaker::Coach),
            Some(9),
            None,
            None,
            None,
        )
        .unwrap_err();
        assert!(missing.contains("no message at that index"), "{missing}");
        assert_eq!(
            material_text(
                &messages,
                Some(TextSource::Passage),
                Some(CopySpeaker::Coach),
                None,
                Some("c-mid"),
                Some("c-mid"),
                None,
            )
            .unwrap()
            .as_deref(),
            Some("c-mid")
        );
        let empty_coach = material_text(
            &copyable_messages("now", &[]),
            Some(TextSource::Passage),
            Some(CopySpeaker::Coach),
            None,
            Some("now"),
            Some("now"),
            None,
        )
        .unwrap_err();
        assert!(
            empty_coach.contains("no message of the Coach"),
            "{empty_coach}"
        );
        let split = material_text(
            &messages,
            Some(TextSource::Passage),
            None,
            None,
            Some("p-new"),
            Some("c-old"),
            None,
        )
        .unwrap_err();
        assert!(split.contains("not in the same message"), "{split}");
        let ends_missing = material_text(
            &messages,
            Some(TextSource::Passage),
            Some(CopySpeaker::Player),
            None,
            Some("p-new"),
            Some("absent-end"),
            None,
        )
        .unwrap_err();
        assert!(
            ends_missing.contains("ends_with is not in the message"),
            "{ends_missing}"
        );
    }

    #[test]
    fn composed_body_is_bounded_at_the_note_limit() {
        let ok = "x".repeat(MAX_BODY_BYTES);
        assert_eq!(
            material_text(
                &[],
                Some(TextSource::Composed),
                None,
                None,
                None,
                None,
                Some(&ok),
            )
            .unwrap()
            .as_deref(),
            Some(ok.as_str())
        );
        let over = "x".repeat(MAX_BODY_BYTES + 1);
        let err = material_text(
            &[],
            Some(TextSource::Composed),
            None,
            None,
            None,
            None,
            Some(&over),
        )
        .unwrap_err();
        assert!(err.contains("16 KiB"), "{err}");
        for (body, needle) in [
            (None, "needs body"),
            (Some(""), "16 KiB"),
            (Some("   "), "the text is empty"),
            (Some("a\0b"), "16 KiB"),
        ] {
            let err = material_text(
                &[],
                Some(TextSource::Composed),
                None,
                None,
                None,
                None,
                body,
            )
            .unwrap_err();
            assert!(err.contains(needle), "{err} missing {needle}");
        }
        for (source, from, message, begins, ends, body, needle) in [
            (None, None, None, None, None, Some("takeaway"), "need text"),
            (
                Some(TextSource::Passage),
                None,
                Some(2),
                Some("a"),
                Some("b"),
                None,
                "begins_with and ends_with",
            ),
            (
                Some(TextSource::Composed),
                Some(CopySpeaker::Player),
                None,
                None,
                None,
                Some("takeaway"),
                "composed text uses body only",
            ),
            (
                Some(TextSource::WholeMessage),
                None,
                None,
                Some("a"),
                None,
                Some("body"),
                "whole_message does not take body or anchors",
            ),
        ] {
            let err = material_text(&[], source, from, message, begins, ends, body).unwrap_err();
            assert!(err.contains(needle), "{err} missing {needle}");
        }
        assert_eq!(
            material_text(&[], None, None, None, None, None, None).unwrap(),
            None
        );
    }
}
