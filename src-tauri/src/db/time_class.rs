//! The time classes (bullet, blitz, rapid, classical) a database game counts as, for the board
//! explorer's time-control filter. Worked out once per game while the search index is built and
//! stored in its entry as a bit set (`SearchGameEntry::time_classes`).
//!
//! A game whose `TimeControl` tag parses has exactly the class its length gives. Without one, the
//! event name decides, and an event named for two speeds ("Rapid & Blitz") counts as both. A game
//! with neither counts as classical: over-the-board databases rarely carry the tag, and their
//! untagged games are almost always classical (Felix, 2026-12-09).

use crate::coach::review_cache::ReviewTimeClass;

/// Every class, in display order.
pub(crate) const TIME_CLASSES: [ReviewTimeClass; 4] = [
    ReviewTimeClass::Bullet,
    ReviewTimeClass::Blitz,
    ReviewTimeClass::Rapid,
    ReviewTimeClass::Classical,
];

/// The bit of one class in a `time_classes` set.
pub(crate) const fn time_class_bit(class: ReviewTimeClass) -> u8 {
    match class {
        ReviewTimeClass::Bullet => 1,
        ReviewTimeClass::Blitz => 1 << 1,
        ReviewTimeClass::Rapid => 1 << 2,
        ReviewTimeClass::Classical => 1 << 3,
    }
}

/// The time classes of a game with no time control and no speed in its event name.
pub(crate) const NO_CLUE_TIME_CLASSES: u8 = time_class_bit(ReviewTimeClass::Classical);

/// The classes in a bit set, in display order.
pub(crate) fn time_classes_in(mask: u8) -> Vec<ReviewTimeClass> {
    TIME_CLASSES
        .into_iter()
        .filter(|class| mask & time_class_bit(*class) != 0)
        .collect()
}

/// The bit set of `classes`.
pub(crate) fn time_class_mask(classes: &[ReviewTimeClass]) -> u8 {
    classes
        .iter()
        .fold(0, |mask, class| mask | time_class_bit(*class))
}

/// Case-insensitive event-name words per class. "titled tue" is Chess.com's Titled Tuesday, a
/// 3+1 blitz event that the large commercial databases carry without a time-control tag;
/// "schnell" is German rapid ("Schnellschach"), kept as rapid since d-20260919-09.
const EVENT_NAME_WORDS: [(ReviewTimeClass, &[&str]); 3] = [
    (ReviewTimeClass::Bullet, &["bullet"]),
    (
        ReviewTimeClass::Blitz,
        &["blitz", "armageddon", "titled tue"],
    ),
    (ReviewTimeClass::Rapid, &["rapid", "schnell"]),
];

const MAX_TIME_CONTROL_MOVES: u64 = 500;
/// A period's base time may run to a year (Chess.com daily games are `1/<seconds per move>`, up to
/// `1/1209600`); an increment to a day. Both as in `src/utils/clock.ts`.
const MAX_TIME_CONTROL_PERIOD_SECONDS: u64 = 31_536_000;
const MAX_TIME_CONTROL_INCREMENT_SECONDS: u64 = 86_400;
/// Digits a `TimeControl` number may have, as in `src/utils/clock.ts`: eight for a period's base
/// time, six for the moves and the increment.
const MAX_TIME_CONTROL_SECONDS_DIGITS: usize = 8;
const MAX_TIME_CONTROL_DIGITS: usize = 6;

/// One period of a `TimeControl` tag: `[moves/]seconds[+increment]`.
struct Period {
    seconds: u64,
    increment: u64,
}

fn parse_number(text: &str, max_digits: usize) -> Option<u64> {
    if text.is_empty() || text.len() > max_digits || !text.bytes().all(|byte| byte.is_ascii_digit())
    {
        return None;
    }
    text.parse().ok()
}

fn parse_period(field: &str) -> Option<Period> {
    let (moves, rest) = match field.split_once('/') {
        Some((moves, rest)) => (Some(parse_number(moves, MAX_TIME_CONTROL_DIGITS)?), rest),
        None => (None, field),
    };
    if moves.is_some_and(|moves| !(1..=MAX_TIME_CONTROL_MOVES).contains(&moves)) {
        return None;
    }
    let (seconds, increment) = match rest.split_once('+') {
        Some((seconds, increment)) => (
            parse_number(seconds, MAX_TIME_CONTROL_SECONDS_DIGITS)?,
            Some(parse_number(increment, MAX_TIME_CONTROL_DIGITS)?),
        ),
        None => (parse_number(rest, MAX_TIME_CONTROL_SECONDS_DIGITS)?, None),
    };
    if seconds > MAX_TIME_CONTROL_PERIOD_SECONDS
        || increment.is_some_and(|increment| increment > MAX_TIME_CONTROL_INCREMENT_SECONDS)
        || (seconds < 1 && increment.unwrap_or(0) < 1)
    {
        return None;
    }
    Some(Period {
        seconds,
        increment: increment.unwrap_or(0),
    })
}

/// The class of a PGN `TimeControl` tag, or `None` when it does not parse ("?", "-", "*180",
/// anything malformed). The same rule as `classifyReviewTimeControl` in
/// `src/utils/timeControl.ts`, which classifies the Coach's games: the base seconds of every
/// period plus 40 times the first period's increment, below 180 s bullet, below 480 s blitz,
/// below 1,500 s rapid, otherwise classical. This module's tests repeat that file's test cases.
pub(crate) fn classify_time_control(time_control: &str) -> Option<ReviewTimeClass> {
    let time_control = time_control.trim();
    if time_control.is_empty() {
        return None;
    }
    let mut total = 0u64;
    let mut first_increment = None;
    for field in time_control.split(':') {
        let period = parse_period(field)?;
        total += period.seconds;
        first_increment.get_or_insert(period.increment);
    }
    total += 40 * first_increment.unwrap_or(0);
    Some(match total {
        0..180 => ReviewTimeClass::Bullet,
        180..480 => ReviewTimeClass::Blitz,
        480..1500 => ReviewTimeClass::Rapid,
        _ => ReviewTimeClass::Classical,
    })
}

/// The classes an event's name names, as a bit set; 0 when it names none.
pub(crate) fn event_name_mask(event_name: &str) -> u8 {
    let name = event_name.to_lowercase();
    EVENT_NAME_WORDS
        .iter()
        .filter(|(_, words)| words.iter().any(|word| name.contains(word)))
        .fold(0, |mask, (class, _)| mask | time_class_bit(*class))
}

/// The classes one game counts as, as a never-empty bit set.
pub(crate) fn game_time_class_mask(time_control: Option<&str>, event_name: Option<&str>) -> u8 {
    if let Some(class) = time_control.and_then(classify_time_control) {
        return time_class_bit(class);
    }
    match event_name.map(event_name_mask).unwrap_or(0) {
        0 => NO_CLUE_TIME_CLASSES,
        mask => mask,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ReviewTimeClass::{Blitz, Bullet, Classical, Rapid};

    /// The cases of `classifyReviewTimeControl` in `src/utils/timeControl.test.ts`, in its order.
    #[test]
    fn time_control_tags_classify_like_the_coach() {
        let cases: [(&str, Option<ReviewTimeClass>); 52] = [
            ("179", Some(Bullet)),
            ("180", Some(Blitz)),
            ("479", Some(Blitz)),
            ("480", Some(Rapid)),
            ("1499", Some(Rapid)),
            ("1500", Some(Classical)),
            ("60+1", Some(Bullet)),
            ("120+1", Some(Bullet)),
            ("140+1", Some(Blitz)),
            ("180+0", Some(Blitz)),
            ("180+2", Some(Blitz)),
            ("300+3", Some(Blitz)),
            ("300+5", Some(Rapid)),
            ("600+0", Some(Rapid)),
            ("600+5", Some(Rapid)),
            ("900+10", Some(Rapid)),
            ("900+15", Some(Classical)),
            ("1800+0", Some(Classical)),
            ("0+5", Some(Blitz)),
            ("40/179", Some(Bullet)),
            ("40/180", Some(Blitz)),
            ("40/600", Some(Rapid)),
            ("40/5400+30", Some(Classical)),
            ("1/86400", Some(Classical)),
            ("1/172800", Some(Classical)),
            ("1/259200", Some(Classical)),
            ("1/604800", Some(Classical)),
            ("1/1209600", Some(Classical)),
            ("40/100:79", Some(Bullet)),
            ("40/100:80", Some(Blitz)),
            ("40/300:300+5", Some(Rapid)),
            ("40/300+10:300", Some(Rapid)),
            ("40/600+15:300", Some(Classical)),
            ("40/100+2:200", Some(Blitz)),
            ("", None),
            ("   ", None),
            ("-", None),
            ("?", None),
            ("0+0", None),
            ("abc", None),
            ("300+", None),
            ("40/300:bad", None),
            ("1/31536001", None),
            ("1800+86401", None),
            // Beyond the shared list: FIDE's classical control and surrounding blanks.
            ("40/7200:3600", Some(Classical)),
            ("40/5400+30:1800+30", Some(Classical)),
            (" 300+3 ", Some(Blitz)),
            ("60", Some(Bullet)),
            ("600+5", Some(Rapid)),
            ("300", Some(Blitz)),
            ("31536000", Some(Classical)),
            ("1209600+30", Some(Classical)),
        ];
        for (tag, expected) in cases {
            assert_eq!(classify_time_control(tag), expected, "{tag:?}");
        }
    }

    #[test]
    fn malformed_time_control_tags_have_no_class() {
        for tag in [
            "",
            "*180",
            "0",
            "0+0",
            "abc",
            "300+",
            "+5",
            "123456789",
            "1234567/60",
            "300+1234567",
            "501/7200",
            "0/7200",
            "31536001",
            "300+86401",
            "40/",
            "300:",
            "3e2",
        ] {
            assert_eq!(classify_time_control(tag), None, "{tag:?}");
        }
    }

    #[test]
    fn a_parsed_tag_decides_before_the_event_name() {
        assert_eq!(
            game_time_class_mask(Some("5400+30"), Some("World Blitz Championship")),
            time_class_bit(Classical)
        );
    }

    #[test]
    fn without_a_tag_the_event_name_decides() {
        assert_eq!(
            game_time_class_mask(None, Some("World BLITZ 2023")),
            time_class_bit(Blitz)
        );
        assert_eq!(
            game_time_class_mask(Some("?"), Some("Lichess Bullet Arena")),
            time_class_bit(Bullet)
        );
        assert_eq!(
            game_time_class_mask(Some("-"), Some("Titled Tue 18th Aug")),
            time_class_bit(Blitz)
        );
        assert_eq!(
            game_time_class_mask(None, Some("Norway Armageddon")),
            time_class_bit(Blitz)
        );
        assert_eq!(
            game_time_class_mask(None, Some("Tata Steel Rapid")),
            time_class_bit(Rapid)
        );
        assert_eq!(
            game_time_class_mask(None, Some("Bayerische Schnellschach-Meisterschaft")),
            time_class_bit(Rapid)
        );
    }

    #[test]
    fn an_event_named_for_two_speeds_counts_as_both() {
        assert_eq!(
            game_time_class_mask(None, Some("Superbet Rapid & Blitz Poland")),
            time_class_bit(Rapid) | time_class_bit(Blitz)
        );
    }

    #[test]
    fn a_game_without_any_clue_counts_as_classical() {
        assert_eq!(game_time_class_mask(None, None), time_class_bit(Classical));
        assert_eq!(
            game_time_class_mask(Some("?"), Some("FIDE World Chess Championship")),
            time_class_bit(Classical)
        );
    }

    #[test]
    fn masks_cover_each_class_once() {
        assert_eq!(time_class_mask(&TIME_CLASSES), 0b1111);
        assert_eq!(time_class_mask(&[Rapid, Rapid]), time_class_bit(Rapid));
        assert_eq!(time_class_mask(&[]), 0);
        assert_eq!(time_classes_in(0b1111), TIME_CLASSES);
        assert_eq!(
            time_classes_in(time_class_mask(&[Rapid, Blitz])),
            [Blitz, Rapid]
        );
        assert_eq!(time_classes_in(0), []);
    }
}
