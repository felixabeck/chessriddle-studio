use super::*;

fn round(mode: CoordinatesMode, score: u32, missed: &[&str]) -> PracticeCoordinatesRound {
    PracticeCoordinatesRound {
        mode,
        side: TrainingSide::White,
        seconds: Some(30),
        show_coordinates: true,
        show_pieces: false,
        score,
        mistakes: missed.len() as u32,
        missed: missed.iter().map(|square| (*square).to_owned()).collect(),
    }
}

#[test]
fn a_round_names_only_squares_that_took_a_wrong_answer() {
    let valid = round(CoordinatesMode::FindSquare, 12, &["e4", "h8"]);
    assert!(valid_round(&valid));
    assert!(valid_round(&round(CoordinatesMode::NameSquare, 0, &[])));
    assert!(valid_round(&PracticeCoordinatesRound {
        seconds: None,
        ..valid.clone()
    }));
    for refused in [
        round(CoordinatesMode::FindSquare, 1, &["i4"]),
        round(CoordinatesMode::FindSquare, 1, &["e9"]),
        PracticeCoordinatesRound {
            mistakes: 1,
            ..valid.clone()
        },
        PracticeCoordinatesRound {
            seconds: Some(0),
            ..valid.clone()
        },
        PracticeCoordinatesRound {
            mistakes: 65,
            missed: vec!["e4".into(); 65],
            ..valid.clone()
        },
    ] {
        assert!(!valid_round(&refused), "{refused:?}");
    }
}

#[test]
fn a_round_reads_as_one_line() {
    assert_eq!(
        round_text(
            &round(CoordinatesMode::FindSquare, 12, &["e4", "h8"]),
            30_000
        ),
        "Find (the name is given, the player clicks the square), 30 s, from White's side, \
         coordinates shown, pieces hidden: 12 right, 2 wrong answers; missed e4 h8"
    );
    let stopped = PracticeCoordinatesRound {
        side: TrainingSide::Black,
        seconds: None,
        ..round(CoordinatesMode::NameSquare, 40, &[])
    };
    assert_eq!(
        round_text(&stopped, 95_400),
        "Name (the square is marked, the player picks its name from six), no time limit, stopped \
         after 95 s, from Black's side, coordinates shown, pieces hidden: 40 right, 0 wrong answers"
    );
}

#[test]
fn the_totals_compare_only_standard_rounds_of_one_mode() {
    assert_eq!(rounds_text(&[]), None);
    let unlimited = PracticeCoordinatesRound {
        seconds: None,
        ..round(CoordinatesMode::FindSquare, 99, &["c3"])
    };
    assert_eq!(
        rounds_text(&[
            round(CoordinatesMode::FindSquare, 10, &["e4", "c3"]),
            round(CoordinatesMode::FindSquare, 15, &["c3"]),
            round(CoordinatesMode::NameSquare, 8, &[]),
            unlimited,
        ])
        .unwrap(),
        "30-second rounds of Find: 2, best score 15, average 12.5. 30-second rounds of Name: 1, \
         best score 8, average 8.0. Squares missed in most rounds: c3 (3), e4 (1)."
    );
}
