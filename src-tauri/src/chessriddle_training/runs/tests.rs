use super::*;
use serde_json::{json, Value};

const PLAN: &str = "550e8400-e29b-41d4-a716-446655440000";
const KEY: &str = "650e8400-e29b-41d4-a716-446655440000";

/// A run as the server sends it, one section of every kind.
pub(crate) fn run_wire() -> Value {
    json!({
        "id": 41,
        "status": "in_progress",
        "config": {"duration_minutes": 30, "focus": "tactics", "difficulty": "normal", "motif": null},
        "template": {
            "config": {"duration_minutes": 30, "focus": "tactics", "difficulty": "normal", "motif": null},
            "sections": [
                {"section_type": "fixed", "name": "warmup_budget_1_tactic", "phase": "warmup", "puzzles": [
                    {"puzzle_type": "TACTIC", "difficulty_offset": -500, "config": {"max_pv_length": 2}},
                    {"puzzle_type": "PRE_MOVES", "difficulty_offset": -500,
                     "config": {"num_pre_moves": 4, "max_pv_length": 4}}]},
                {"section_type": "coordinates", "name": "warmup_coordinates", "phase": "warmup",
                 "mode": "findSquare", "duration_seconds": 30, "show_coordinates": false, "show_pieces": true},
                {"section_type": "timer", "name": "main_mixed", "phase": "main",
                 "time_budget_percent": 30.0, "difficulty_profile": [
                    {"puzzle_type": "MIXED", "difficulty_offset": 0,
                     "config": {"puzzle_mode": "mixed", "positional_percentage": 50}}]},
                {"section_type": "fixed", "name": "cooldown", "phase": "cooldown", "puzzles": [
                    {"puzzle_type": "PRACTICE_MISTAKES", "difficulty_offset": 0, "config": {}}]}
            ],
            "total_duration_minutes": 30, "warmup_item_count": 3, "cooldown_item_count": 1,
            "warmup_budget_minutes": 4.5, "cooldown_budget_minutes": 4.5
        },
        "current_section_index": 0,
        "current_puzzle_index": 1,
        "results": [{"section": "warmup_budget_1_tactic", "section_index": 0, "phase": "warmup",
            "puzzle_type": "TACTIC", "difficulty_offset": -500, "correct": true, "skipped": false,
            "time_seconds": 21.5, "config": {}}],
        "started_at": "2026-12-17T10:00:00Z",
        "completed_at": null,
        "rating_snapshot": {"tactic": 1500, "positional": 1400.5, "visualization": 1300, "evaluation": 1200},
        "rating_snapshot_end": null,
        "feedback": null
    })
}

fn parse(wire: &Value) -> Result<TrainingRun, AccountError> {
    run(wire.to_string().as_bytes())
}

#[test]
fn a_run_is_read_with_each_exercises_own_filters() {
    let run = parse(&run_wire()).unwrap();
    assert_eq!(
        (run.id, run.status, run.section_index, run.exercise_index),
        (41, RunStatus::InProgress, 0, 1)
    );
    assert_eq!(
        run.origin,
        RunOrigin::Quickstart {
            choice: Quickstart {
                minutes: 30,
                focus: RunFocus::Tactics,
                difficulty: RunDifficulty::Normal,
                motif: None,
            }
        }
    );
    let plain = RunExercise {
        source: TrainingSource::Tactics,
        mode: TrainingMode::Tactic,
        difficulty: -500,
        motif: None,
        max_solution: Some(2),
        positional_percentage: None,
        pre_moves: None,
        pieces: None,
        opening_moves: None,
    };
    assert_eq!(
        run.sections,
        [
            RunSection {
                phase: RunPhase::Warmup,
                content: RunSectionContent::Fixed {
                    exercises: vec![
                        plain.clone(),
                        RunExercise {
                            mode: TrainingMode::PreMoves,
                            max_solution: Some(4),
                            pre_moves: Some(4),
                            ..plain.clone()
                        },
                    ],
                },
            },
            RunSection {
                phase: RunPhase::Warmup,
                content: RunSectionContent::Coordinates {
                    mode: CoordinatesMode::FindSquare,
                    seconds: 30,
                    show_coordinates: false,
                    show_pieces: true,
                },
            },
            RunSection {
                phase: RunPhase::Main,
                content: RunSectionContent::Timer {
                    share: 30.0,
                    exercises: vec![RunExercise {
                        mode: TrainingMode::Mixed,
                        difficulty: 0,
                        max_solution: None,
                        positional_percentage: Some(50),
                        ..plain.clone()
                    }],
                },
            },
            RunSection {
                phase: RunPhase::Cooldown,
                content: RunSectionContent::Fixed {
                    exercises: vec![RunExercise {
                        source: TrainingSource::Mistakes,
                        difficulty: 0,
                        max_solution: None,
                        ..plain
                    }],
                },
            },
        ]
    );
    assert_eq!((run.warmup_minutes, run.cooldown_minutes), (Some(4.5), 4.5));
    assert_eq!(run.results[0].seconds, 21.5);
    assert_eq!(run.ratings_before.unwrap().positional, Some(1400.5));
    assert!(run.ratings_after.is_none() && !run.has_feedback);
}

#[test]
fn a_plan_run_names_its_plan_and_plays_every_item() {
    let mut wire = run_wire();
    wire["config"] = json!({"plan_id": PLAN, "plan_name": "Club evening", "duration_minutes": 45});
    // A plan's template has no warm-up budget at all.
    wire["template"]
        .as_object_mut()
        .unwrap()
        .remove("warmup_budget_minutes");
    wire["template"]["cooldown_budget_minutes"] = json!(6);
    let run = parse(&wire).unwrap();
    assert_eq!(
        run.origin,
        RunOrigin::Plan {
            plan_id: PLAN.into(),
            name: "Club evening".into(),
            minutes: 45
        }
    );
    assert_eq!((run.warmup_minutes, run.cooldown_minutes), (None, 6.0));
}

#[test]
fn a_run_this_build_cannot_play_asks_for_an_update() {
    let spec = "/template/sections/0/puzzles/0";
    for (path, value) in [
        (format!("{spec}/puzzle_type"), json!("ENDGAME")),
        (format!("{spec}/difficulty_offset"), json!(125)),
        ("/template/sections/1/section_type".into(), json!("video")),
    ] {
        let mut wire = run_wire();
        *wire.pointer_mut(&path).unwrap() = value;
        assert_eq!(parse(&wire), Err(AccountError::UpdateRequired), "{path}");
    }
}

#[test]
fn a_running_run_must_stand_on_one_of_its_exercises() {
    for (section, exercise) in [(4, 0), (0, 2)] {
        let mut wire = run_wire();
        wire["current_section_index"] = json!(section);
        wire["current_puzzle_index"] = json!(exercise);
        assert_eq!(parse(&wire), Err(AccountError::Server));
        // A finished run may stand behind its last one.
        wire["status"] = json!("completed");
        assert_eq!(parse(&wire).unwrap().status, RunStatus::Completed);
    }
    let mut wire = run_wire();
    wire["template"]["sections"][0]["puzzles"] = json!([]);
    assert_eq!(parse(&wire), Err(AccountError::Server));
    assert_eq!(run(b"{}"), Err(AccountError::Server));
}

#[test]
fn filters_outside_the_servers_ranges_never_reach_the_next_request() {
    let mut wire = run_wire();
    wire["template"]["sections"][0]["puzzles"] = json!([
        {"puzzle_type": "PIECELESS", "difficulty_offset": 0, "config": {"pieceless_pieces": 3, "max_pv_length": 99}},
        {"puzzle_type": "OPENING_BLUNDER", "difficulty_offset": 0,
         "config": {"opening_blunder_max_moves": 6, "max_pv_length": 1}},
        {"puzzle_type": "EVALUATION", "difficulty_offset": 0, "config": {"max_pv_length": 4}},
        {"puzzle_type": "PRACTICE_MISTAKES", "difficulty_offset": 0, "config": {"max_pv_length": 4}},
        {"puzzle_type": "TACTIC", "difficulty_offset": 0, "config": {"motif": "fork", "pieceless_pieces": 5}},
    ]);
    let run = parse(&wire).unwrap();
    let RunSectionContent::Fixed { exercises } = &run.sections[0].content else {
        panic!("a fixed section");
    };
    assert_eq!(
        (exercises[0].pieces, exercises[0].max_solution),
        (Some(4), None)
    );
    assert_eq!(
        (exercises[1].opening_moves, exercises[1].max_solution),
        (Some(6), Some(1))
    );
    assert_eq!(exercises[2].max_solution, None);
    // The route of the mistakes takes no length, and the request would be refused.
    assert_eq!(exercises[3].max_solution, None);
    assert_eq!(
        (exercises[4].motif.as_deref(), exercises[4].pieces),
        (Some("fork"), None)
    );
}

fn quickstart(difficulty: RunDifficulty, motif: Option<&str>, minutes: u8) -> RunStart {
    RunStart::Quickstart {
        choice: Quickstart {
            minutes,
            focus: RunFocus::Tactics,
            difficulty,
            motif: motif.map(str::to_owned),
        },
    }
}

#[test]
fn a_start_is_sent_in_the_servers_words() {
    let sent = |start: &RunStart| serde_json::to_value(start_body(start).unwrap()).unwrap();
    assert_eq!(
        sent(&quickstart(RunDifficulty::Easy, Some("fork"), 20)),
        json!({"duration_minutes": 20, "focus": "tactics", "difficulty": "easy", "motif": "fork",
               "supports_phase_budgets": true})
    );
    // The theme belongs to easy tactics only.
    assert_eq!(
        sent(&quickstart(RunDifficulty::Normal, Some("fork"), 90))["motif"],
        Value::Null
    );
    let plan = |id: &str, minutes| RunStart::Plan {
        plan_id: id.into(),
        minutes,
    };
    assert_eq!(
        sent(&plan(PLAN, 45)),
        json!({"plan_id": PLAN, "duration_minutes": 45})
    );
    for refused in [
        quickstart(RunDifficulty::Easy, None, 15),
        quickstart(RunDifficulty::Easy, None, 95),
        quickstart(RunDifficulty::Easy, None, 32),
        quickstart(RunDifficulty::Easy, Some("no motif"), 30),
        plan("../users/me", 30),
        plan(PLAN, 10),
    ] {
        assert_eq!(start_body(&refused), Err(AccountError::InvalidRequest));
    }
}

#[test]
fn a_result_is_sent_in_the_servers_words() {
    let request = |item, seconds, jump| RunSubmission {
        run_id: 41,
        section_index: 2,
        exercise_index: 3,
        expected_results: 7,
        item,
        seconds,
        section_complete: true,
        jump,
        idempotency_key: KEY.into(),
    };
    let sent =
        |request: &RunSubmission| serde_json::to_value(submission_body(request).unwrap()).unwrap();
    let solved = RunItem::Puzzle {
        source: TrainingSource::Tactics,
        mode: TrainingMode::OpeningBlunder,
        correct: false,
    };
    assert_eq!(
        sent(&request(solved.clone(), 12.5, Some(RunJump::Cooldown))),
        json!({"section_index": 2, "puzzle_index": 3, "expected_results_count": 7,
               "puzzle_type": "OPENING_BLUNDER", "correct": false, "skipped": false,
               "time_seconds": 12.5, "section_complete": true, "skip_to_main": false,
               "skip_to_cooldown": true, "complete_session": false, "config": {}})
    );
    let skipped = sent(&request(
        RunItem::Skipped {
            source: TrainingSource::Mistakes,
            mode: TrainingMode::Tactic,
        },
        0.0,
        None,
    ));
    // The server takes no zero, and a skip carries no verdict.
    assert_eq!(skipped["time_seconds"], json!(0.1));
    assert_eq!(skipped["puzzle_type"], json!("PRACTICE_MISTAKES"));
    assert_eq!(
        (&skipped["correct"], &skipped["skipped"]),
        (&Value::Null, &json!(true))
    );
    let round = sent(&request(
        RunItem::Coordinates { score: 14 },
        30.0,
        Some(RunJump::End),
    ));
    assert_eq!(round["puzzle_type"], json!("COORDINATES"));
    assert_eq!(round["config"], json!({"score": 14}));
    assert_eq!(
        (&round["correct"], &round["complete_session"]),
        (&Value::Null, &json!(true))
    );
    assert_eq!(
        submission_body(&request(solved, f64::NAN, None)),
        Err(AccountError::InvalidRequest)
    );
}

#[test]
fn feedback_uses_the_servers_words_for_each_question() {
    let feedback = |comment: String| RunFeedback {
        difficulty: RunFeel::Low,
        variety: RunFeel::High,
        warmup_length: RunFeel::Low,
        main_length: RunFeel::Right,
        cooldown_length: RunFeel::High,
        comment,
    };
    assert_eq!(
        serde_json::to_value(feedback_body(&feedback("  ".into())).unwrap()).unwrap(),
        json!({"difficulty_feel": "easier", "variety_feel": "more", "warmup_length_feel": "shorter",
               "main_length_feel": "right", "cooldown_length_feel": "longer", "comment": null})
    );
    assert!(feedback_body(&feedback("ä".repeat(MAX_FEEDBACK_CHARS))).is_ok());
    assert_eq!(
        feedback_body(&feedback("ä".repeat(MAX_FEEDBACK_CHARS + 1))),
        Err(AccountError::InvalidRequest)
    );
}

#[test]
fn the_last_choice_is_a_quickstart_or_nothing() {
    let choice = json!({"duration_minutes": 45, "focus": "visualization", "difficulty": "difficult", "motif": null});
    assert_eq!(
        last_quickstart(&choice),
        Some(Quickstart {
            minutes: 45,
            focus: RunFocus::Visualization,
            difficulty: RunDifficulty::Difficult,
            motif: None,
        })
    );
    for other in [
        Value::Null,
        json!({"plan_id": PLAN, "plan_name": "Club evening", "duration_minutes": 45}),
        json!({"duration_minutes": 7, "focus": "tactics", "difficulty": "easy"}),
        json!({"duration_minutes": 30, "focus": "endgames", "difficulty": "easy"}),
    ] {
        assert_eq!(last_quickstart(&other), None, "{other}");
    }
}

#[test]
fn plans_and_positions_are_read() {
    let wire = json!({"plans": [{"id": PLAN, "name": "Club evening", "item_counts": {}, "ordered_structure": [],
        "minimum_duration_minutes": 25, "is_valid": false, "guardrail_errors": [{"code": "x", "message": "y"}],
        "updated_at": "2026-12-17T10:00:00Z", "session_count": 3, "last_used_at": "2026-12-16T10:00:00Z",
        "average_accuracy": 71}], "total": 1, "page": 1, "per_page": 100});
    assert_eq!(
        plans(wire.to_string().as_bytes()).unwrap(),
        [RunPlan {
            id: PLAN.into(),
            name: "Club evening".into(),
            minimum_minutes: 25,
            is_complete: false,
            last_used_at: Some("2026-12-16T10:00:00Z".into()),
            accuracy: Some(71),
        }]
    );
    assert_eq!(plans(b"[]"), Err(AccountError::Server));
    let position = br#"{"current_section_index":2,"current_puzzle_index":0,"session_completed":false,"results_count":8}"#;
    assert_eq!(
        run_position(position).unwrap(),
        RunPosition {
            section_index: 2,
            exercise_index: 0,
            results: 8,
            completed: false
        }
    );
    assert_eq!(run_route(0, ""), Err(AccountError::InvalidRequest));
    assert_eq!(
        run_route(41, "/abort").unwrap(),
        "/training/sessions/41/abort"
    );
}
