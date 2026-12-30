use std::sync::Mutex;

use async_trait::async_trait;
use serde_json::Value;

use super::*;
use crate::{coach::personal_bridge::BridgeFailure, feedback::MAX_MESSAGE_CHARS};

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
    tools_after(bridge, Vec::new())
}

fn tools_after(
    bridge: Arc<dyn PersonalToolBridge>,
    earlier: Vec<EarlierFeedback>,
) -> StudioHelpTools {
    StudioHelpTools::new(
        Some(bridge),
        CancellationToken::new(),
        ai_name("vendor/test-model", Some("high")),
        earlier,
    )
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

fn report(text: &str, details: &str, asked: bool) -> String {
    json!({ "feedback_type": "bug", "text": text, "details": details, "asked": asked }).to_string()
}

#[tokio::test]
async fn a_later_message_replaces_the_first_and_a_wrong_one_keeps_it() {
    let window = window(Err(BridgeFailure::Unavailable));
    let mut tools = tools(&window);
    assert_eq!(tools.without_words(), WithoutWords::Nothing);
    let first = report("The board stays empty.", "", false);
    assert!(!is_error(&run(&mut tools, DRAFT_FEEDBACK, &first).await));
    assert_eq!(tools.without_words(), WithoutWords::Answer);
    let most = MAX_CARD_CHARS;
    for wrong in [
        report("short", "", false),
        report(&"x".repeat(most + 1), "", false),
        report(
            "The board stays empty.",
            &"x".repeat(MAX_DETAILS_CHARS + 1),
            false,
        ),
        r#"{"feedback_type": "rant", "text": "The board stays empty.", "asked": true}"#.into(),
        r#"{"feedback_type": "bug", "text": "The board stays empty."}"#.into(),
    ] {
        assert!(is_error(&run(&mut tools, DRAFT_FEEDBACK, &wrong).await));
    }
    assert_eq!(tools.draft.as_ref().unwrap().text, "The board stays empty.");
    let second =
        r#"{"feedback_type": "suggestion", "text": "Please add\n a clock.", "asked": true}"#;
    run(&mut tools, DRAFT_FEEDBACK, second).await;
    assert_eq!(
        tools.into_proposal(),
        Some(PersonalFeedbackProposal {
            feedback_type: FeedbackType::Suggestion,
            text: "Please add a clock.".into(),
            message: "Written by the Coach at the player's request\n\nPlease add a clock.\n\n\
                      Added by Studio:\nAI model: test-model (high)"
                .into(),
        })
    );
    // Nothing was asked, and nothing was sent.
    assert!(window.asked.lock().unwrap().is_empty());
}

#[tokio::test]
async fn the_message_names_the_newest_tools_and_fits_the_form() {
    let window = window(Err(BridgeFailure::Unavailable));
    let mut tools = tools_after(window, Vec::new());
    tools.ai = ai_name(&"m".repeat(500), Some(&"e".repeat(500)));
    tools.note_step("too_old", false);
    for index in 0..MAX_NAMED_STEPS {
        tools.note_step(&format!("{index:0>MAX_STEP_CHARS$}"), index % 2 == 0);
    }
    // Neither the message's own tool nor a name the model made up is one.
    tools.note_step(DRAFT_FEEDBACK, false);
    tools.note_step("read Anna's game", true);
    tools.note_step("", true);
    tools.note_step(&"x".repeat(MAX_STEP_CHARS + 1), true);
    let longest = report(
        &"ß".repeat(MAX_CARD_CHARS),
        &"ß".repeat(MAX_DETAILS_CHARS),
        false,
    );
    assert!(!is_error(&run(&mut tools, DRAFT_FEEDBACK, &longest).await));
    let message = tools.into_proposal().unwrap().message;
    assert!(
        message.starts_with("Suggested by the Coach\n\nß"),
        "{message}"
    );
    assert!(message.contains("Details from the Coach:\nß"), "{message}");
    assert!(
        message.contains("Last tools of this answer: 0"),
        "{message}"
    );
    assert!(message.contains("0 (failed), 0"), "{message}");
    let (_, steps) = message.rsplit_once(": ").unwrap();
    assert_eq!(steps.split(", ").count(), MAX_NAMED_STEPS, "{message}");
    assert!(
        steps.split(", ").all(|step| step.starts_with('0')),
        "{message}"
    );
    let ai = format!(
        "AI model: {} ({})\n",
        "m".repeat(MAX_AI_CHARS),
        "e".repeat(MAX_AI_CHARS)
    );
    assert!(message.contains(&ai), "{message}");
    for left_out in ["too_old", DRAFT_FEEDBACK, "Anna", "xx"] {
        assert!(!message.contains(left_out), "{message}");
    }
    assert!(message.chars().count() <= MAX_MESSAGE_CHARS);
}

#[test]
fn a_models_folders_stay_out_of_its_name() {
    for (model, effort, name) in [
        ("gpt-test", None, "gpt-test"),
        ("vendor/model", Some("low"), "model (low)"),
        ("/home/anna/models/m.gguf", None, "m.gguf"),
        ("C:\\Users\\Anna\\m.gguf", None, "m.gguf"),
    ] {
        assert_eq!(ai_name(model, effort), name);
    }
}

#[tokio::test]
async fn the_coachs_own_idea_waits_for_the_players_answer_and_ends_with_a_no() {
    use PersonalFeedbackAnswer::{Declined, Open, Sent};
    for (answers, own_idea_shown) in [
        (vec![], true),
        (vec![Sent], true),
        (vec![Sent, Open], false),
        (vec![Declined, Sent], false),
    ] {
        let earlier: Vec<_> = answers
            .iter()
            .map(|&answer| EarlierFeedback {
                text: "The board stays empty.".into(),
                answer,
            })
            .collect();
        for asked in [false, true] {
            let bridge = window(Err(BridgeFailure::Unavailable));
            let mut tools = tools_after(bridge, earlier.clone());
            let result = run(
                &mut tools,
                DRAFT_FEEDBACK,
                &report("The clock stands still.", "", asked),
            )
            .await;
            let shown = asked || own_idea_shown;
            assert!(!is_error(&result), "{result}");
            assert_eq!(result.contains("not_shown"), !shown, "{answers:?} {asked}");
            assert_eq!(tools.into_proposal().is_some(), shown);
        }
    }
}

#[test]
fn earlier_messages_are_bounded_and_named_with_their_answer() {
    let one = |text: String, answer| EarlierFeedback { text, answer };
    assert_eq!(format_earlier_feedback(&[]), "");
    let earlier = vec![
        one("No clock.\n- (x) y".into(), PersonalFeedbackAnswer::Open),
        one("ß".repeat(MAX_CARD_CHARS), PersonalFeedbackAnswer::Sent),
    ];
    let text = format_earlier_feedback(&earlier);
    assert!(text.contains("\n- (not answered yet) No clock. - (x) y\n- (sent by the player) ß"));
    assert_eq!(validate_earlier_feedback(earlier.clone()), Ok(earlier));
    for wrong in [
        vec![one(
            "ß".repeat(MAX_CARD_CHARS + 1),
            PersonalFeedbackAnswer::Sent,
        )],
        vec![one("x".into(), PersonalFeedbackAnswer::Sent); MAX_EARLIER_FEEDBACK + 1],
    ] {
        assert_eq!(
            validate_earlier_feedback(wrong),
            Err(CoachError::InvalidInput)
        );
    }
}

fn text(text: &str) -> PersonalSegment {
    PersonalSegment::Text { text: text.into() }
}

fn link(target: &str, label: &str) -> PersonalSegment {
    PersonalSegment::Studio {
        link: PersonalStudioLink {
            target: target.into(),
            label: label.into(),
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
    window: &Arc<Window>,
) -> Result<Vec<PersonalSegment>, LinkingCancelled> {
    let bridge: Arc<dyn PersonalToolBridge> = window.clone();
    let segments = if answer.is_empty() {
        Vec::new()
    } else {
        vec![text(answer)]
    };
    link_studio(segments, Some(&bridge), "t1", &CancellationToken::new()).await
}

#[tokio::test]
async fn a_target_becomes_its_link_and_an_unknown_one_is_dropped() {
    let window = window(found(&["setting:board-image", "page:library"]));
    let segments = linked(
        "Open [[studio:setting:board-image]] in [[studio: page:library ]], not \
         [[studio:setting:none]] or [[studio:no target]]. [[game:abc]]",
        &window,
    )
    .await
    .unwrap();
    assert_eq!(
        segments,
        [
            text("Open "),
            link("setting:board-image", "<setting:board-image>"),
            text(" in "),
            link("page:library", "<page:library>"),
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
        linked("Nothing to open.", &silent).await.unwrap(),
        [text("Nothing to open.")]
    );
    assert!(silent.asked.lock().unwrap().is_empty());

    let window = window(found(&["page:library"]));
    let answer = "[[studio:page:library]]".repeat(MAX_ANSWER_STUDIO_LINKS + 3);
    assert_eq!(
        linked(&answer, &window).await.unwrap().len(),
        MAX_ANSWER_STUDIO_LINKS
    );
}

#[tokio::test]
async fn a_window_that_does_not_answer_costs_the_links_and_a_stop_ends_the_turn() {
    let answer = "Open [[studio:feedback]]";
    assert_eq!(
        linked(answer, &window(Err(BridgeFailure::TooSlow)))
            .await
            .unwrap(),
        [text("Open ")]
    );
    assert_eq!(
        linked(answer, &window(Err(BridgeFailure::Cancelled))).await,
        Err(LinkingCancelled)
    );
}
