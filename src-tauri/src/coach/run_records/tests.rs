use super::*;

pub(crate) fn exercise(mode: TrainingMode) -> RunExercise {
    RunExercise {
        source: TrainingSource::Tactics,
        mode,
        difficulty: 0,
        motif: None,
        max_solution: None,
        positional_percentage: None,
        pre_moves: None,
        pieces: None,
        opening_moves: None,
    }
}

pub(crate) fn finished_run() -> PracticeRun {
    let fork = RunExercise {
        motif: Some("fork".into()),
        ..exercise(TrainingMode::Tactic)
    };
    PracticeRun {
        completed: true,
        planned_minutes: 20,
        seconds: 1084,
        sections: vec![
            RunSection {
                phase: RunPhase::Warmup,
                content: RunSectionContent::Fixed {
                    exercises: vec![fork.clone(), fork, exercise(TrainingMode::PreMoves)],
                },
            },
            RunSection {
                phase: RunPhase::Main,
                content: RunSectionContent::Coordinates {
                    mode: CoordinatesMode::FindSquare,
                    seconds: 30,
                    show_coordinates: false,
                    show_pieces: true,
                },
            },
            RunSection {
                phase: RunPhase::Cooldown,
                content: RunSectionContent::Timer {
                    share: 1.0,
                    exercises: vec![RunExercise {
                        source: TrainingSource::Mistakes,
                        ..exercise(TrainingMode::Tactic)
                    }],
                },
            },
        ],
        tallies: vec![
            PracticeRunTally {
                phase: RunPhase::Warmup,
                correct: 2,
                total: 3,
                skipped: 0,
            },
            PracticeRunTally {
                phase: RunPhase::Cooldown,
                correct: 1,
                total: 1,
                skipped: 1,
            },
        ],
        ratings_before: Some(RunRatings {
            tactic: Some(2243.6),
            positional: Some(1900.0),
            visualization: Some(2100.0),
            evaluation: Some(1500.2),
        }),
        ratings_after: Some(RunRatings {
            tactic: Some(2251.2),
            positional: None,
            visualization: Some(2092.0),
            evaluation: Some(1500.0),
        }),
    }
}

#[test]
fn only_a_run_number_behind_the_prefix_names_a_training_session() {
    assert!(is_run_session("run-7"));
    for id in ["run-", "run-7a", "run7", "7", "", "xrun-7"] {
        assert!(!is_run_session(id), "{id}");
    }
}

#[test]
fn a_session_reads_with_its_results_ratings_and_plan() {
    let mut run = finished_run();
    assert!(valid_run(&run));
    assert_eq!(
        run_text(&run),
        "Training session completed: 20 min planned, 18 min spent on its exercises. Results of \
         the whole session, also of exercises solved outside this computer's Studio: warm-up 2 of \
         3 right; cool-down 1 of 1 right, 1 skipped.\nRatings over the session: tactics 2244 to \
         2251 (+7), visualization 2100 to 2092 (-8)."
    );
    assert_eq!(
        plan_text(&run),
        "Plan of the session: warm-up: 2 tactical (fork), 1 pre-moves; main part: a coordinates \
         round of 30 s (Find); cool-down: 1 tactical from the player's mistakes, the last one \
         repeated until the part's time is over."
    );
    run.completed = false;
    run.ratings_after = None;
    let text = run_text(&run);
    assert!(text.starts_with("Training session ended early:"));
    assert!(!text.contains("Ratings"));
}

#[test]
fn a_long_plan_is_cut_and_says_so() {
    let mut run = finished_run();
    run.sections = vec![run.sections[0].clone(); 100];
    assert!(valid_run(&run));
    let text = plan_text(&run);
    assert!(text.ends_with("(the plan is longer and was cut here)"));
    assert!(text.len() < MAX_PLAN_TEXT_BYTES + 100);
}

#[test]
fn a_session_out_of_bounds_is_refused() {
    let changed = |change: fn(&mut PracticeRun)| {
        let mut run = finished_run();
        change(&mut run);
        valid_run(&run)
    };
    assert!(!changed(|run| run.planned_minutes = MAX_RUN_MINUTES + 1));
    assert!(!changed(
        |run| run.sections = vec![run.sections[1].clone(); MAX_SECTIONS + 1]
    ));
    assert!(!changed(|run| {
        run.sections[0].content = RunSectionContent::Fixed {
            exercises: vec![exercise(TrainingMode::Tactic); MAX_EXERCISES + 1],
        };
    }));
    assert!(!changed(|run| run.tallies[0].correct = 4));
    assert!(!changed(|run| {
        run.ratings_after.as_mut().unwrap().tactic = Some(f64::NAN);
    }));
    assert!(!changed(|run| {
        let mut named = exercise(TrainingMode::Tactic);
        named.motif = Some("two\nlines".into());
        run.sections[0].content = RunSectionContent::Fixed {
            exercises: vec![named],
        };
    }));
}
