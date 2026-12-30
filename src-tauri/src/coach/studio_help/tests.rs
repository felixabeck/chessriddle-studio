use std::sync::Mutex;

use async_trait::async_trait;
use serde_json::Value;

use super::*;
use crate::coach::personal_bridge::BridgeFailure;

/// Answers every call with `outcome` and notes what was asked.
struct Window {
    outcome: Result<PersonalToolOutcome, BridgeFailure>,
    asked: Mutex<Vec<PersonalToolCall>>,
}

#[async_trait]
impl PersonalToolBridge for Window {
    async fn ask(
        &self,
        call: PersonalToolCall,
        _cancellation: &CancellationToken,
    ) -> Result<PersonalToolOutcome, BridgeFailure> {
        self.asked.lock().unwrap().push(call);
        self.outcome.clone()
    }
}

fn window(outcome: Result<PersonalToolOutcome, BridgeFailure>) -> Arc<Window> {
    Arc::new(Window {
        outcome,
        asked: Mutex::default(),
    })
}

fn tools(window: &Arc<Window>) -> StudioHelpTools {
    let bridge: Arc<dyn PersonalToolBridge> = window.clone();
    StudioHelpTools::new(Some(bridge), CancellationToken::new())
}

fn call(name: &str, arguments: &str) -> ToolCall {
    ToolCall {
        id: "c1".into(),
        name: name.into(),
        arguments: arguments.into(),
        extra_content: None,
    }
}

async fn run(tools: &mut StudioHelpTools, name: &str, arguments: &str) -> String {
    tools
        .execute(&call(name, arguments), &mut |_| {})
        .await
        .expect("one of the tools")
        .unwrap()
}

fn is_error(result: &str) -> bool {
    serde_json::from_str::<Value>(result).is_ok_and(|value| value.get("error").is_some())
}

#[test]
fn the_topics_are_the_guides_files() {
    let directory =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/components/assistant/topics");
    let mut files: Vec<String> = std::fs::read_dir(directory)
        .unwrap()
        .filter_map(|entry| {
            let name = entry.unwrap().file_name().into_string().unwrap();
            name.strip_suffix(".md").map(str::to_owned)
        })
        .collect();
    files.sort();
    assert_eq!(files, HELP_TOPICS);
}

#[tokio::test]
async fn help_is_asked_of_the_window_and_reaches_the_model_whole() {
    let text = "x".repeat(crate::coach::personal_bridge::MAX_HELP_ANSWER_BYTES);
    let window = window(Ok(PersonalToolOutcome::StudioHelp { text: text.clone() }));
    let mut seen = Vec::new();
    let result = tools(&window)
        .execute(
            &call(
                STUDIO_HELP,
                r#"{"topics": ["repertoires"], "settings": true}"#,
            ),
            &mut |activity: PersonalActivity| seen.push(activity.source),
        )
        .await
        .unwrap()
        .unwrap();
    assert!(result.contains(&text), "cut");
    assert_eq!(
        seen,
        [crate::coach::personal::PersonalActivitySource::ReadingHelp]
    );
    assert_eq!(
        *window.asked.lock().unwrap(),
        [PersonalToolCall::StudioHelp {
            build: format!(
                "ChessRiddle Studio {} on {}",
                env!("CARGO_PKG_VERSION"),
                std::env::consts::OS
            ),
            topics: vec!["repertoires".into()],
            settings: true
        }]
    );
}

#[tokio::test]
async fn wrong_help_arguments_are_refused_without_asking() {
    let window = window(Err(BridgeFailure::Unavailable));
    let mut tools = tools(&window);
    for arguments in [
        "{}",
        r#"{"topics": []}"#,
        r#"{"topics": ["no-such-topic"]}"#,
        r#"{"topics": ["coach", "engines", "puzzles", "endgames"]}"#,
        r#"{"settings": false}"#,
        r#"{"topic": "coach"}"#,
        "no json",
    ] {
        let result = run(&mut tools, STUDIO_HELP, arguments).await;
        assert!(is_error(&result), "{arguments}: {result}");
    }
    assert!(window.asked.lock().unwrap().is_empty());
}

#[tokio::test]
async fn a_window_that_cannot_help_gives_an_error_and_a_cancel_ends_the_turn() {
    for outcome in [
        Err(BridgeFailure::Unavailable),
        Err(BridgeFailure::TooSlow),
        Err(BridgeFailure::Lost),
        Ok(PersonalToolOutcome::Error {
            code: PersonalToolErrorCode::Unavailable,
        }),
        // Another tool's answer is none.
        Ok(PersonalToolOutcome::Ok { text: "x".into() }),
    ] {
        let window = window(outcome);
        let result = run(&mut tools(&window), STUDIO_HELP, r#"{"settings": true}"#).await;
        assert!(is_error(&result), "{result}");
    }
    let window = window(Err(BridgeFailure::Cancelled));
    assert_eq!(
        tools(&window)
            .execute(&call(STUDIO_HELP, r#"{"settings": true}"#), &mut |_| {})
            .await
            .unwrap(),
        Err(CoachError::Cancelled)
    );
}

#[tokio::test]
async fn another_tool_is_not_answered_with_help() {
    let window: Arc<dyn PersonalToolBridge> =
        window(Ok(PersonalToolOutcome::StudioHelp { text: "x".into() }));
    let result = ask_window(
        Some(&window),
        PersonalToolCall::BusyGames,
        "tag",
        PersonalToolErrorCode::TooSlow,
        &CancellationToken::new(),
        &mut |_| {},
    )
    .await
    .unwrap();
    assert!(is_error(&result), "{result}");
}

#[tokio::test]
async fn a_later_draft_replaces_the_first_and_a_wrong_one_keeps_it() {
    let window = window(Err(BridgeFailure::Unavailable));
    let mut tools = tools(&window);
    assert_eq!(tools.without_words(), WithoutWords::Nothing);
    let first = r#"{"feedback_type": "bug", "message": " The board stays empty. "}"#;
    assert!(!is_error(&run(&mut tools, DRAFT_FEEDBACK, first).await));
    assert_eq!(tools.without_words(), WithoutWords::Answer);
    for wrong in [
        r#"{"feedback_type": "bug", "message": "short"}"#.to_owned(),
        r#"{"feedback_type": "rant", "message": "The board stays empty."}"#.to_owned(),
        format!(
            r#"{{"feedback_type": "bug", "message": "{}"}}"#,
            "x".repeat(MAX_MESSAGE_CHARS + 1)
        ),
    ] {
        assert!(is_error(&run(&mut tools, DRAFT_FEEDBACK, &wrong).await));
    }
    assert_eq!(tools.draft, Some(draft("The board stays empty.")));
    let second = r#"{"feedback_type": "suggestion", "message": "Please add a clock."}"#;
    run(&mut tools, DRAFT_FEEDBACK, second).await;
    assert_eq!(
        tools.into_draft(),
        Some(PersonalFeedbackDraft {
            feedback_type: FeedbackType::Suggestion,
            message: "Please add a clock.".into()
        })
    );
    // Nothing was asked, and nothing was sent.
    assert!(window.asked.lock().unwrap().is_empty());
}

fn draft(message: &str) -> PersonalFeedbackDraft {
    PersonalFeedbackDraft {
        feedback_type: FeedbackType::Bug,
        message: message.into(),
    }
}

fn text(text: &str) -> PersonalSegment {
    PersonalSegment::Text { text: text.into() }
}

fn link(target: &str, label: &str, draft: Option<PersonalFeedbackDraft>) -> PersonalSegment {
    PersonalSegment::Studio {
        link: PersonalStudioLink {
            target: target.into(),
            label: label.into(),
            draft,
        },
    }
}

fn found(targets: &[&str]) -> Result<PersonalToolOutcome, BridgeFailure> {
    Ok(PersonalToolOutcome::StudioLinks {
        links: targets
            .iter()
            .map(|target| ResolvedStudioLink {
                target: (*target).into(),
                label: format!("<{target}>"),
            })
            .collect(),
    })
}

async fn linked(
    answer: &str,
    draft: Option<PersonalFeedbackDraft>,
    window: &Arc<Window>,
) -> Result<Vec<PersonalSegment>, LinkingCancelled> {
    let bridge: Arc<dyn PersonalToolBridge> = window.clone();
    let segments = if answer.is_empty() {
        Vec::new()
    } else {
        vec![text(answer)]
    };
    link_studio(
        segments,
        draft,
        Some(&bridge),
        "t1",
        &CancellationToken::new(),
    )
    .await
}

#[tokio::test]
async fn a_target_becomes_its_link_and_an_unknown_one_is_dropped() {
    let window = window(found(&["setting:board-image", "page:library"]));
    let segments = linked(
        "Open [[studio:setting:board-image]] in [[studio: page:library ]], not \
         [[studio:setting:none]] or [[studio:no target]]. [[game:abc]]",
        None,
        &window,
    )
    .await
    .unwrap();
    assert_eq!(
        segments,
        [
            text("Open "),
            link("setting:board-image", "<setting:board-image>", None),
            text(" in "),
            link("page:library", "<page:library>", None),
            text(", not  or . [[game:abc]]"),
        ]
    );
    assert_eq!(
        *window.asked.lock().unwrap(),
        [PersonalToolCall::StudioLinks {
            targets: vec![
                "setting:board-image".into(),
                "page:library".into(),
                "setting:none".into()
            ]
        }]
    );
}

#[tokio::test]
async fn an_answer_without_marks_asks_nothing_and_its_links_are_bounded() {
    let silent = window(Err(BridgeFailure::Unavailable));
    assert_eq!(
        linked("Nothing to open.", None, &silent).await.unwrap(),
        [text("Nothing to open.")]
    );
    assert!(silent.asked.lock().unwrap().is_empty());

    let window = window(found(&["page:library"]));
    let answer = "[[studio:page:library]]".repeat(MAX_ANSWER_STUDIO_LINKS + 3);
    assert_eq!(
        linked(&answer, None, &window).await.unwrap().len(),
        MAX_ANSWER_STUDIO_LINKS
    );
}

#[tokio::test]
async fn a_draft_is_reached_from_the_answer_whatever_the_window_says() {
    let bug = draft("The board stays empty.");
    // Its own link carries it, and no second one is added.
    assert_eq!(
        linked(
            "Send it: [[studio:feedback]]",
            Some(bug.clone()),
            &window(found(&["feedback"]))
        )
        .await
        .unwrap(),
        [
            text("Send it: "),
            link("feedback", "<feedback>", Some(bug.clone()))
        ]
    );
    // Another link beside it does not carry it.
    assert_eq!(
        linked(
            "See [[studio:page:library]], then [[studio:feedback]]",
            Some(bug.clone()),
            &window(found(&["page:library", "feedback"]))
        )
        .await
        .unwrap(),
        [
            text("See "),
            link("page:library", "<page:library>", None),
            text(", then "),
            link("feedback", "<feedback>", Some(bug.clone()))
        ]
    );
    // Named twice, the message is kept once.
    assert_eq!(
        linked(
            "[[studio:feedback]] or [[studio:feedback]]",
            Some(bug.clone()),
            &window(found(&["feedback"]))
        )
        .await
        .unwrap(),
        [
            link("feedback", "<feedback>", Some(bug.clone())),
            text(" or ")
        ]
    );
    // Without one it stands at the end; the window's failure costs only the label.
    assert_eq!(
        linked(
            "I wrote it down.",
            Some(bug.clone()),
            &window(Err(BridgeFailure::TooSlow))
        )
        .await
        .unwrap(),
        [
            text("I wrote it down."),
            text("\n"),
            link("feedback", "", Some(bug.clone()))
        ]
    );
    // An answer without words is the draft alone.
    assert_eq!(
        linked("", Some(bug.clone()), &window(found(&["feedback"])))
            .await
            .unwrap(),
        [link("feedback", "<feedback>", Some(bug.clone()))]
    );
    assert_eq!(
        linked("x", Some(bug), &window(Err(BridgeFailure::Cancelled))).await,
        Err(LinkingCancelled)
    );
}
