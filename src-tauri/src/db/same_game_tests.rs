//! The website's identity cases (`backend/tests/services/test_opponent_game_identity.py`,
//! chess-tactics-app `origin/develop` 7819bb9cff), same inputs and expectations.

use std::collections::HashMap;

use caseless::Caseless;
use tokio_util::sync::CancellationToken;
use unicode_normalization::{char::is_combining_mark, UnicodeNormalization};

use super::same_game::*;

#[test]
fn clean_player_name_matches_the_website() {
    for (raw, has_fide_id, expected) in [
        ("Keymer Vincent (GER)", false, Some("Keymer Vincent")),
        ("Meshkovs, Nikita LAT", false, Some("Meshkovs, Nikita")),
        (
            "GM Gretarsson, Helgi Ass",
            false,
            Some("Gretarsson, Helgi Ass"),
        ),
        (
            "FM Tobias Valentin Rostgaard 2339",
            false,
            Some("Tobias Valentin Rostgaard"),
        ),
        ("Richter, Felix1", true, Some("Richter, Felix")),
        // Without an id the number is what keeps two namesakes apart.
        ("Zubarev, Alexander3", false, Some("Zubarev, Alexander3")),
        ("So, W", false, Some("So, W")),
        ("Le, Quang Liem", false, Some("Le, Quang Liem")),
        // All capitals: a three-letter last word is a name, not a federation.
        ("GARCIA LOPEZ ANA ESP", false, Some("GARCIA LOPEZ ANA ESP")),
        ("Carlsen,\u{200b} Magnus", false, Some("Carlsen, Magnus")),
        ("NN", false, None),
        ("N.N.", false, None),
        ("?", false, None),
        ("Unknown", false, None),
        ("BYE, BYE", false, None),
        ("NN, NN", false, None),
        ("Unknown, Unknown", false, None),
        ("", false, None),
        // Studio's own cases from the merged database's player list (2026-12-18).
        ("(Bye)", false, None),
        ("*", false, None),
        (
            ", Gabriel Torres Suarez",
            false,
            Some("Gabriel Torres Suarez"),
        ),
        ("GM", false, Some("GM")),
        ("GM Carlsen", false, Some("GM Carlsen")),
    ] {
        assert_eq!(
            clean_player_name(raw, has_fide_id).as_deref(),
            expected,
            "{raw:?} with id {has_fide_id}"
        );
    }
}

#[test]
fn name_key_ignores_token_order_accents_and_digraphs() {
    assert_eq!(
        name_key("Christopher Steuer"),
        name_key("Steuer, Christopher")
    );
    assert_eq!(name_key("Müller, Jörg"), name_key("Mueller, Joerg"));
    assert_eq!(name_key("Østergaard, Jens"), "jens ostergaard");
    assert_eq!(name_key("BYE, BYE"), "bye");
}

fn person(name: &str) -> String {
    name_key(name)
}

#[test]
fn same_person_by_name_matches_the_website() {
    for (a, b, expected) in [
        ("So, W", "So, Wesley", true),
        ("Krecak", "Krecak, Zvonko", true),
        ("Dordevic", "Djordjevic, Ziva", true),
        ("Vladimirov, Evgeny", "Vladimirov, Yevgeniy", true),
        ("Hill, David F", "Hill, DF", false),
        ("Goihl, Mona", "Lehmann, Mona", false),
        ("Klein, Volker", "Kropp, Volker", false),
        ("Delaney, John", "Delaney, Paul", false),
        // Only initials agree: not enough for a person.
        ("So, W", "Smith, William", false),
        ("W", "Wesley", false),
        // A replacement character from a broken source encoding.
        ("\u{fffd}stergaard, Jens", "Østergaard, Jens", true),
    ] {
        let (left, right) = (person(a), person(b));
        let left = SidePlayer {
            player: 1,
            fide_id: None,
            name_key: &left,
        };
        let right = SidePlayer {
            player: 2,
            fide_id: None,
            name_key: &right,
        };
        assert_eq!(same_person(&left, &right), expected, "{a} / {b}");
        assert_eq!(same_person(&right, &left), expected, "{b} / {a}");
    }
}

#[test]
fn same_person_trusts_fide_ids_over_names() {
    let (gryshko, hryshko) = (person("Gryshko, V"), person("Hryshko, Vitalii"));
    assert!(same_person(
        &SidePlayer {
            player: 1,
            fide_id: Some(7),
            name_key: &gryshko
        },
        &SidePlayer {
            player: 2,
            fide_id: Some(7),
            name_key: &hryshko
        },
    ));
    let smirnov = person("Smirnov, Ivan");
    assert!(!same_person(
        &SidePlayer {
            player: 1,
            fide_id: Some(7),
            name_key: &smirnov
        },
        &SidePlayer {
            player: 1,
            fide_id: Some(8),
            name_key: &smirnov
        },
    ));
}

#[test]
fn similarity_is_difflib_ratio() {
    let chars = |text: &str| text.chars().collect::<Vec<_>>();
    // Values printed by Python's difflib.SequenceMatcher(None, a, b).ratio().
    for (a, b, expected) in [
        ("dordevic", "djordjevic", 16.0 / 18.0),
        ("vladimirov", "vladimirov", 1.0),
        ("evgeny", "yevgeniy", 12.0 / 14.0),
        ("abcd", "bcda", 0.75),
        ("stergaard", "ostergaard", 18.0 / 19.0),
    ] {
        let ratio = similarity(&chars(a), &chars(b));
        assert!((ratio - expected).abs() < 1e-12, "{a} / {b}: {ratio}");
    }
}

fn same(shared: usize, a: usize, b: usize, days: Option<i64>, players: u8) -> bool {
    is_same_game(shared, a, b, days, players >= 1, players == 2)
}

#[test]
fn identical_long_games_need_one_matching_player() {
    assert!(same(40, 40, 40, Some(300), 1));
    assert!(same(40, 40, 40, None, 1));
    assert!(!same(40, 40, 40, Some(300), 0));
    assert!(!same(40, 40, 40, Some(371), 2));
}

#[test]
fn identical_short_games_need_both_players_and_a_near_date() {
    assert!(same(39, 39, 39, Some(31), 2));
    assert!(!same(39, 39, 39, Some(31), 1));
    assert!(!same(39, 39, 39, Some(32), 2));
    // The same two players may repeat a ten-move draw later in the event.
    assert!(same(19, 19, 19, Some(1), 2));
    assert!(!same(19, 19, 19, Some(2), 2));
    assert!(!same(19, 19, 19, None, 2));
}

#[test]
fn cut_or_wrongly_ended_copies_need_both_players_within_days() {
    assert!(same(30, 30, 80, Some(3), 2));
    assert!(same(60, 61, 64, Some(3), 2));
    assert!(!same(30, 31, 80, Some(3), 2));
    assert!(!same(19, 19, 80, Some(0), 2));
    assert!(!same(30, 30, 80, Some(4), 2));
    assert!(!same(30, 30, 80, None, 2));
    assert!(!same(60, 60, 80, Some(0), 1));
}

#[test]
fn common_plies_counts_the_shared_start() {
    assert_eq!(common_plies(&[1, 2], &[1, 2]), 2);
    assert_eq!(common_plies(&[1, 2, 3], &[1, 2]), 2);
    assert_eq!(common_plies(&[1, 2], &[1, 9]), 1);
    assert_eq!(common_plies(&[4], &[5]), 0);
}

#[test]
fn partial_dates_compare_by_the_days_they_can_stand_for() {
    let december = date_interval(Some("2025.12.??")).unwrap();
    assert_eq!(december.1 - december.0, 30);
    let year = date_interval(Some("1990.??.??")).unwrap();
    assert_eq!(year.1 - year.0, 364);
    let day = date_interval(Some("2025.12.27"));
    assert_eq!(days_apart(Some(december), day), Some(0));
    assert_eq!(days_apart(day, date_interval(Some("2025.12.30"))), Some(3));
    assert_eq!(days_apart(day, date_interval(Some("????.??.??"))), None);
    assert_eq!(date_precision_rank(Some("2025.12.27")), 0);
    assert_eq!(date_precision_rank(Some("2025.12.??")), 1);
    assert_eq!(date_precision_rank(Some("2025.??.??")), 2);
    assert_eq!(date_precision_rank(None), 3);
}

#[test]
fn sides_without_a_name_match_nothing_and_one_row_matches_itself() {
    let key = person("So, Wesley");
    let named = SidePlayer {
        player: 5,
        fide_id: None,
        name_key: &key,
    };
    let absent = SidePlayer {
        player: 0,
        fide_id: None,
        name_key: "",
    };
    assert!(!same_person(&absent, &absent));
    assert!(!same_person(&named, &absent));
    let other_spelling = person("W. So");
    assert!(same_person(
        &named,
        &SidePlayer {
            player: 5,
            fide_id: None,
            name_key: &other_spelling
        }
    ));
}

fn copy<'a>(mainline: &'a [u8], date: Option<&'a str>, white: i32, black: i32) -> Copy<'a> {
    let key = |player: i32, name: &'static str| if player == 0 { "" } else { name };
    Copy {
        mainline,
        stored: mainline,
        date: date_interval(date),
        date_text: date,
        white: SidePlayer {
            player: white,
            fide_id: None,
            name_key: key(white, "anna alpha"),
        },
        black: SidePlayer {
            player: black,
            fide_id: None,
            name_key: key(black, "bert beta"),
        },
        provider_game: ProviderGame::default(),
    }
}

/// `copy` as an online game with this Site and UTCTime.
fn online<'a>(copy: Copy<'a>, site: &str, time: &str) -> Copy<'a> {
    Copy {
        provider_game: ProviderGame::of(Some(site), Some(time)),
        ..copy
    }
}

#[test]
fn different_provider_games_are_never_copies() {
    const LICHESS: &str = "https://lichess.org/AbCdEfGh";
    const LIVE: &str = "https://www.chess.com/game/live/1";
    let moves = [1u8; 60];
    // (site and time of each record, whether they are copies)
    for (a, b, copies) in [
        ((LICHESS, "12:00:00"), (LICHESS, "12:00:01"), true),
        (
            (LICHESS, ""),
            ("https://lichess.org/game/AbCdEfGh/black", ""),
            true,
        ),
        ((LICHESS, ""), ("https://lichess.org/ZbCdEfGh", ""), false),
        ((LICHESS, ""), ("http://en.lichess.org/AbCdEfGh", ""), true),
        ((LICHESS, ""), ("http://en.lichess.org/ZbCdEfGh", ""), false),
        ((LIVE, ""), ("https://www.chess.com/game/live/2", ""), false),
        ((LICHESS, ""), (LIVE, ""), true),
        ((LICHESS, "12:00:00"), ("Chess.com", "13:00:00"), true),
        (("Chess.com", "12:00:00"), ("Chess.com", "12:00:00"), true),
        (("Chess.com", "12:00:00"), ("Chess.com", "12:09:00"), false),
        (("Chess.com", "12:00:00"), ("Chess.com", "??:??:??"), true),
        // A tournament's sources write a round or an upload time.
        (
            ("Wijk aan Zee", "12:00:00"),
            ("Wijk aan Zee", "15:00:00"),
            true,
        ),
        (
            (
                "https://lichess.org/broadcast/x/round-1/abcdefgh/AbCdEfGh",
                "",
            ),
            (
                "https://lichess.org/broadcast/x/round-1/abcdefgh/ZbCdEfGh",
                "",
            ),
            true,
        ),
    ] {
        for plies in [7, 60] {
            let game = || copy(&moves[..plies], Some("2024.01.01"), 1, 2);
            let pair = [online(game(), a.0, a.1), online(game(), b.0, b.1)];
            assert_eq!(
                are_copies(&pair[0], &pair[1]),
                copies,
                "{a:?} {b:?} {plies}"
            );
            let groups = group_copies(&pair, &CancellationToken::new()).unwrap();
            assert_eq!(groups.len() == 1, copies, "{a:?} {b:?} {plies}");
        }
    }
}

#[test]
fn one_provider_id_outweighs_two_start_times() {
    let mut a = ProviderGame::of(Some("Chess.com"), Some("12:00:00"));
    let mut b = ProviderGame::of(Some("Chess.com"), Some("12:00:01"));
    assert!(a.conflicts(&b));
    a.set_id("chesscom", "1".into());
    b.set_id("chesscom", "1".into());
    assert!(!a.conflicts(&b));
}

#[test]
fn a_record_without_an_id_does_not_bridge_two_provider_games() {
    let moves = [1u8; 7];
    let game = || copy(&moves, Some("2024.01.01"), 1, 2);
    let first = || online(game(), "https://lichess.org/AbCdEfGh", "");
    let second = || online(game(), "https://lichess.org/ZbCdEfGh", "");
    for copies in [
        [game(), first(), second()],
        [first(), game(), second()],
        [first(), second(), game()],
    ] {
        let groups = group_copies(&copies, &CancellationToken::new()).unwrap();
        assert_eq!(groups.len(), 2, "{groups:?}");
    }
}

#[test]
fn identical_records_are_copies_at_any_length() {
    // Bare movetext without players or date, as f-20261115-07 pins for Remove Duplicates.
    assert!(are_copies(
        &copy(&[1, 2, 3, 4], None, 0, 0),
        &copy(&[1, 2, 3, 4], None, 0, 0)
    ));
    // The same short moves by unnamed players on two dates are two games.
    assert!(!are_copies(
        &copy(&[1, 2, 3, 4], Some("2024.01.01"), 0, 0),
        &copy(&[1, 2, 3, 4], Some("2024.01.02"), 0, 0)
    ));
    // Forty identical plies by unnamed players: no side matches by name.
    let long = [7u8; 40];
    assert!(!are_copies(
        &copy(&long, Some("2024.01.01"), 0, 0),
        &copy(&long, Some("2024.03.01"), 0, 0)
    ));
}

#[test]
fn groups_join_cut_copies_and_keep_other_games_apart() {
    let full = [1u8; 60];
    let copies = [
        copy(&full, Some("2024.05.04"), 1, 2),
        copy(&full[..30], Some("2024.05.04"), 1, 2),
        copy(&[9u8; 60], Some("2024.05.04"), 1, 2),
    ];
    assert_eq!(
        group_copies(&copies, &CancellationToken::new()).unwrap(),
        vec![vec![0, 1], vec![2]]
    );
}

fn rated(
    name: &str,
    fide_id: Option<i64>,
    rating: Option<i32>,
) -> (String, Option<i64>, Option<i32>) {
    (person(name), fide_id, rating)
}

fn linker(games: &[(String, Option<i64>, Option<i32>)], year: i32) -> PlayerLinker {
    let mut collected = IdentityEvidence::default();
    for (key, fide_id, rating) in games {
        let side = EvidenceSide {
            player: 1,
            name_key: key,
            fide_id: *fide_id,
            rating: *rating,
        };
        collected.add_copies(&side, &[side], Some(year));
    }
    PlayerLinker::new(collected)
}

#[test]
fn name_links_by_rating_and_unrated_games_follow() {
    // The website's test_name_links_by_rating_and_unrated_games_follow.
    let mut linker = linker(&[rated("So, Wesley", Some(5_202_213), Some(2770))], 2021);
    let key = person("Wesley So");
    let side = |rating| EvidenceSide {
        player: 2,
        name_key: &key,
        fide_id: None,
        rating,
    };
    assert_eq!(linker.link(&side(Some(2600)), Some(2020)), Some(5_202_213));
    assert_eq!(linker.link(&side(Some(1500)), Some(2020)), None);
    assert_eq!(linker.link(&side(None), Some(2020)), None);
    linker.accept_consistent_names(&HashMap::from([
        ((key.clone(), true), 9),
        ((key.clone(), false), 1),
    ]));
    assert_eq!(linker.link(&side(None), Some(2020)), Some(5_202_213));
    assert_eq!(linker.link(&side(None), Some(1904)), None);
}

#[test]
fn mostly_misfitting_name_does_not_pull_unrated_games() {
    let mut linker = linker(&[rated("So, Wesley", Some(5_202_213), Some(2770))], 2021);
    let key = person("Wesley So");
    linker.accept_consistent_names(&HashMap::from([
        ((key.clone(), true), 8),
        ((key.clone(), false), 2),
    ]));
    let side = EvidenceSide {
        player: 2,
        name_key: &key,
        fide_id: None,
        rating: None,
    };
    assert_eq!(linker.link(&side, Some(2020)), None);
}

#[test]
fn name_of_two_fide_players_links_to_neither() {
    let linker = linker(
        &[
            rated("So, Wesley", Some(5_202_213), Some(2770)),
            rated("So, Wesley", Some(99), Some(2700)),
        ],
        2021,
    );
    let key = person("Wesley So");
    let side = EvidenceSide {
        player: 2,
        name_key: &key,
        fide_id: None,
        rating: Some(2700),
    };
    assert_eq!(linker.link(&side, Some(2021)), None);
}

#[test]
fn sort_name_folds_case_accents_and_punctuation_but_keeps_word_order() {
    assert_eq!(sort_name("Østergaard, Jens"), "ostergaard jens");
    assert_eq!(
        sort_name(", Gabriel Torres Suarez"),
        "gabriel torres suarez"
    );
    assert_eq!(sort_name("Müller, Hans"), "muller hans");
    assert!(sort_name("Østergaard") < sort_name("Pedersen"));
}

/// Stored sort names were written by the fold in whole-text steps; the one-pass fold must give
/// the same text, or sorting and searching stored names would break.
#[test]
fn the_one_pass_fold_equals_the_fold_in_whole_text_steps() {
    let in_steps = |name: &str| {
        let cased: String = name.chars().default_case_fold().collect();
        let mut transliterated = String::new();
        for character in cased.chars() {
            match transliterate(character) {
                Some(text) => transliterated.push_str(text),
                None => transliterated.push(character),
            }
        }
        let spaced: String = transliterated
            .nfkd()
            .filter(|c| !is_combining_mark(*c))
            .map(|c| if c.is_alphanumeric() { c } else { ' ' })
            .collect();
        spaced.split_whitespace().collect::<Vec<_>>().join(" ")
    };
    for character in '\0'..=char::MAX {
        // Twice in a row, inside a word and at both ends.
        let text = format!("{character}a{character}{character}b {character}");
        assert_eq!(sort_name(&text), in_steps(&text), "{character:?}");
    }
    // Marks in an order that decomposition of the whole text sorts.
    let marks = "a\u{0301}\u{0323}b\u{0323}\u{0301} Å\u{0323}";
    assert_eq!(sort_name(marks), in_steps(marks));
}

/// The groups comparing every pair gives, as the website does.
fn group_every_pair(copies: &[Copy<'_>]) -> Vec<Vec<usize>> {
    let mut group: Vec<usize> = (0..copies.len()).collect();
    for i in 0..copies.len() {
        for j in 0..i {
            if are_copies(&copies[i], &copies[j]) {
                let (from, to) = (group[i].max(group[j]), group[i].min(group[j]));
                group
                    .iter_mut()
                    .filter(|g| **g == from)
                    .for_each(|g| *g = to);
            }
        }
    }
    let mut lists: std::collections::BTreeMap<usize, Vec<usize>> = Default::default();
    for (index, root) in group.into_iter().enumerate() {
        lists.entry(root).or_default().push(index);
    }
    lists.into_values().collect()
}

#[test]
fn skipping_impossible_pairs_gives_the_groups_of_comparing_every_pair() {
    let names = ["", "alpha anna", "a alpha", "beta bert", "bert beta c"];
    let line: Vec<u8> = (0..60).map(|ply| ply % 30).collect();
    let mut other_end = line.clone();
    other_end[45..].fill(29);
    let texts = [None, Some("2024.01.01"), Some("2024.01.02"), Some("2024")];
    let mut state = 7u64;
    let mut next = |bound: usize| {
        // A fixed linear congruential sequence: the same cases on every run.
        state = state
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1);
        (state >> 33) as usize % bound
    };
    let mut joined = 0;
    for _ in 0..300 {
        let copies: Vec<Copy<'_>> = (0..14)
            .map(|_| {
                let mainline = match next(6) {
                    0 => &line[..0],
                    1 => &line[..4],
                    2 => &line[..22],
                    3 => &line[..45],
                    4 => &other_end[..],
                    _ => &line[..],
                };
                let text = texts[next(texts.len())];
                let first = 738_000 + next(40) as i64;
                let date = text.map(|text| (first, first + if text.len() == 4 { 365 } else { 0 }));
                let mut side = || {
                    let player = next(names.len());
                    SidePlayer {
                        player: player as i32,
                        fide_id: (next(3) == 0).then(|| 1 + next(2) as i64),
                        name_key: names[player],
                    }
                };
                Copy {
                    mainline,
                    stored: mainline,
                    date,
                    date_text: text,
                    white: side(),
                    black: side(),
                    provider_game: ProviderGame::default(),
                }
            })
            .collect();
        let groups = group_copies(&copies, &CancellationToken::new()).unwrap();
        assert_eq!(groups, group_every_pair(&copies));
        joined += copies.len() - groups.len();
    }
    assert!(joined > 300, "the cases do join copies: {joined}");
}

#[test]
fn identical_records_with_different_fide_ids_are_two_players_games() {
    let record = |fide_id| Copy {
        mainline: &[12, 12],
        stored: &[12, 12],
        date: Some((738_000, 738_000)),
        date_text: Some("2021.07.22"),
        white: SidePlayer {
            player: 1,
            fide_id,
            name_key: "john smith",
        },
        black: SidePlayer {
            player: 2,
            fide_id: None,
            name_key: "kim lee",
        },
        provider_game: ProviderGame::default(),
    };
    assert!(are_copies(&record(Some(111)), &record(Some(111))));
    assert!(are_copies(&record(Some(111)), &record(None)));
    assert!(!are_copies(&record(Some(111)), &record(Some(222))));
}

#[test]
fn a_settled_name_needs_no_second_cleaning() {
    for raw in [
        ", GM Carlsen, Magnus",
        "GM Carlsen, Magnus",
        "Carlsen, Magnus 2850 NOR",
        "Carlsen, Magnus",
    ] {
        assert_eq!(
            settled_player_name(raw).as_deref(),
            Some("Carlsen, Magnus"),
            "{raw}"
        );
    }
    assert_eq!(settled_player_name(", (Bye)"), None);
}
