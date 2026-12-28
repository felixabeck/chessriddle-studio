//! The time classes (bullet, blitz, rapid, classical) a database game counts as, for the board
//! explorer's time-control filter. Worked out once per game while the search index is built and
//! stored in its entry as a bit set (`SearchGameEntry::time_classes`).
//!
//! A game whose `TimeControl` tag parses has exactly the class its length gives. Without one, the
//! event name decides, and an event named for two speeds ("Rapid & Blitz") counts as both. A game
//! with neither counts as classical: over-the-board databases rarely carry the tag, and their
//! untagged games are almost always classical (Felix, 2026-12-09).
//!
//! The same reading of the tag gives the length the game list's Time column sorts by
//! (`time_control_seconds`, an SQL function).

use diesel::{
    prelude::*,
    sql_types::{BigInt, Nullable, Text},
};
use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(
    Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, Type,
)]
#[serde(rename_all = "camelCase")]
pub enum ReviewTimeClass {
    Bullet,
    Blitz,
    Rapid,
    Classical,
}

impl ReviewTimeClass {
    pub fn from_stored(stored: &str) -> Option<Self> {
        [Self::Bullet, Self::Blitz, Self::Rapid, Self::Classical]
            .into_iter()
            .find(|class| class.as_str() == stored)
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Bullet => "bullet",
            Self::Blitz => "blitz",
            Self::Rapid => "rapid",
            Self::Classical => "classical",
        }
    }
}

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
pub fn time_classes_in(mask: u8) -> Vec<ReviewTimeClass> {
    TIME_CLASSES
        .into_iter()
        .filter(|class| mask & time_class_bit(*class) != 0)
        .collect()
}

/// The bit set of `classes`.
pub fn time_class_mask(classes: &[ReviewTimeClass]) -> u8 {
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
    moves: Option<u64>,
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
        moves,
        seconds,
        increment: increment.unwrap_or(0),
    })
}

/// Nobody starts a game with less than this, so a smaller base time is in minutes.
const SHORTEST_BASE_SECONDS: u64 = 15;
/// Below this base time an increment of [`LONG_INCREMENT_SECONDS`] or more shows that the base is
/// in minutes.
const BLITZ_BASE_SECONDS: u64 = 180;
const LONG_INCREMENT_SECONDS: u64 = 5;

/// Whether a PGN base time, meant to be seconds, was written in minutes, as over-the-board
/// databases often do: "3+2", "15+10" and "90+30", while "60+1" and "30+0" are the bullet games
/// they say they are. `isBaseInMinutes` in `src/utils/timeControl.ts`.
fn is_base_in_minutes(seconds: u64, increment: u64) -> bool {
    seconds != 0
        && (seconds < SHORTEST_BASE_SECONDS
            || (seconds < BLITZ_BASE_SECONDS && increment >= LONG_INCREMENT_SECONDS))
}

/// "90 + 30" as "90+30"; anything else unchanged.
fn without_spaces_around_increment(time_control: &str) -> std::borrow::Cow<'_, str> {
    let all_digits =
        |text: &str| !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());
    match time_control.split_once('+') {
        Some((base, increment))
            if all_digits(base.trim_end()) && all_digits(increment.trim_start()) =>
        {
            format!("{}+{}", base.trim_end(), increment.trim_start()).into()
        }
        _ => time_control.into(),
    }
}

/// The class of a game whose estimated length is `seconds`, by the Coach's thresholds.
fn class_for_seconds(seconds: u64) -> ReviewTimeClass {
    match seconds {
        0..180 => ReviewTimeClass::Bullet,
        180..480 => ReviewTimeClass::Blitz,
        480..1500 => ReviewTimeClass::Rapid,
        _ => ReviewTimeClass::Classical,
    }
}

/// The moves the first period's increment is counted for.
const MOVES_FOR_INCREMENT: u64 = 40;

fn is_word_byte(character: Option<char>) -> bool {
    character.is_some_and(|character| character.is_ascii_alphanumeric() || character == '_')
}

/// Whether `rest` starts with a minute unit: "min", an "m" ending the word, or one prime ("90'").
fn starts_with_minute_unit(rest: &str) -> bool {
    let mut characters = rest.chars();
    match characters.next() {
        Some('m') => rest.starts_with("min") || !is_word_byte(characters.next()),
        Some('\'' | '’' | '′') => !matches!(characters.next(), Some('\'' | '’' | '′')),
        _ => false,
    }
}

/// Whether `rest` starts with a second unit: "sec", an "s" ending the word, a double prime or a
/// double quote ("30''", "30\"").
fn starts_with_second_unit(rest: &str) -> bool {
    let mut characters = rest.chars();
    match characters.next() {
        Some('s') => rest.starts_with("sec") || !is_word_byte(characters.next()),
        Some('"' | '”' | '″') => true,
        _ => ["''", "’’", "′′"].iter().any(|unit| rest.starts_with(unit)),
    }
}

/// The first number of one to three digits in `text` that a unit follows, after any blanks.
/// `MINUTES_IN_WORDS` and `SECONDS_IN_WORDS` in `src/utils/timeControl.ts`.
fn number_before_unit(text: &str, starts_with_unit: fn(&str) -> bool) -> Option<u64> {
    let bytes = text.as_bytes();
    let mut start = 0;
    while start < bytes.len() {
        if !bytes[start].is_ascii_digit() {
            start += 1;
            continue;
        }
        let end = bytes[start..]
            .iter()
            .position(|byte| !byte.is_ascii_digit())
            .map_or(bytes.len(), |length| start + length);
        if end - start <= 3 && starts_with_unit(text[end..].trim_start()) {
            return text[start..end].parse().ok();
        }
        start = end;
    }
    None
}

/// Words that name a class in a `TimeControl` tag, checked in this order.
/// `TIME_CONTROL_WORDS` in `src/utils/timeControl.ts`.
const TIME_CONTROL_WORDS: [(ReviewTimeClass, &[&str]); 4] = [
    (ReviewTimeClass::Bullet, &["bullet"]),
    (ReviewTimeClass::Blitz, &["blitz", "armageddon"]),
    (ReviewTimeClass::Rapid, &["rapid", "schnell"]),
    (ReviewTimeClass::Classical, &["classical", "standard"]),
];

/// The estimated length in seconds of a game played under a PGN `TimeControl` tag, or `None` when
/// the tag states no length ("?", "-", a word such as "Rapid", anything malformed):
///
/// * PGN notation: the base seconds of every period plus 40 times the first period's increment.
///   A lone period without a move count whose base is clearly minutes ([`is_base_in_minutes`])
///   counts its base in minutes.
/// * Minutes in words ("90 min + 30 sec", "90' + 30''"): the minutes plus 40 times the seconds.
fn estimated_seconds(time_control: &str) -> Option<u64> {
    let time_control = time_control.trim();
    if time_control.is_empty() {
        return None;
    }
    let notation = without_spaces_around_increment(time_control);
    if let Some(periods) = notation
        .split(':')
        .map(parse_period)
        .collect::<Option<Vec<_>>>()
    {
        let (first, later) = periods.split_first()?;
        let first_seconds = if later.is_empty()
            && first.moves.is_none()
            && is_base_in_minutes(first.seconds, first.increment)
        {
            first.seconds * 60
        } else {
            first.seconds
        };
        let later_seconds: u64 = later.iter().map(|period| period.seconds).sum();
        return Some(first_seconds + later_seconds + MOVES_FOR_INCREMENT * first.increment);
    }
    let lower = time_control.to_lowercase();
    let minutes = number_before_unit(&lower, starts_with_minute_unit)?;
    let increment = number_before_unit(&lower, starts_with_second_unit).unwrap_or(0);
    Some(minutes * 60 + MOVES_FOR_INCREMENT * increment)
}

diesel::sql_function! {
    /// [`estimated_seconds`] of a game's tag, the game list's Time sort.
    fn time_control_seconds(time_control: Nullable<Text>) -> Nullable<BigInt>;
}

pub(super) fn register(conn: &mut SqliteConnection) -> QueryResult<()> {
    time_control_seconds::register_impl(conn, |time_control: Option<String>| {
        time_control
            .as_deref()
            .and_then(estimated_seconds)
            .and_then(|seconds| i64::try_from(seconds).ok())
    })
}

/// The class of a PGN `TimeControl` tag, or `None` when it tells none ("?", "-", "*180",
/// anything malformed). The same rule as `classifyReviewTimeControl` in
/// `src/utils/timeControl.ts`, which classifies the Coach's games; both are tested with
/// the cases in `src/utils/timeControl.cases.json`:
///
/// * A stated length ([`estimated_seconds`]) decides.
/// * Otherwise a word naming a speed ("Rapid"), see [`TIME_CONTROL_WORDS`].
///
/// A length below 180 s is bullet, below 480 s blitz, below 1,500 s rapid, otherwise classical.
pub fn classify_time_control(time_control: &str) -> Option<ReviewTimeClass> {
    if let Some(seconds) = estimated_seconds(time_control) {
        return Some(class_for_seconds(seconds));
    }
    let lower = time_control.to_lowercase();
    TIME_CONTROL_WORDS
        .iter()
        .find(|(_, words)| words.iter().any(|word| lower.contains(word)))
        .map(|(class, _)| *class)
}

/// The classes an event's name names, as a bit set; 0 when it names none. The same rule as
/// `eventNameClasses` in `src/utils/timeControl.ts`; both are tested with the cases in
/// `src/utils/eventName.cases.json`.
pub(crate) fn event_name_mask(event_name: &str) -> u8 {
    let name = event_name.to_lowercase();
    EVENT_NAME_WORDS
        .iter()
        .filter(|(_, words)| words.iter().any(|word| name.contains(word)))
        .fold(0, |mask, (class, _)| mask | time_class_bit(*class))
}

/// The classes one game counts as, as a never-empty bit set.
pub(crate) fn game_time_class_mask(time_control: Option<&str>, event_name: Option<&str>) -> u8 {
    known_time_class_mask(time_control.and_then(classify_time_control), event_name)
}

/// [`game_time_class_mask`] of a game whose time control was classified before.
pub fn known_time_class_mask(class: Option<ReviewTimeClass>, event_name: Option<&str>) -> u8 {
    if let Some(class) = class {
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

    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct TimeControlCase {
        time_control: String,
        time_class: Option<ReviewTimeClass>,
    }

    /// The cases `classifyReviewTimeControl` is tested with in `src/utils/timeControl.test.ts`.
    #[test]
    fn time_control_tags_classify_like_the_coach() {
        let cases: Vec<TimeControlCase> =
            serde_json::from_str(include_str!("../../../src/utils/timeControl.cases.json"))
                .expect("the shared cases are valid JSON");
        assert!(cases.len() > 90);
        for case in cases {
            assert_eq!(
                classify_time_control(&case.time_control),
                case.time_class,
                "{:?}",
                case.time_control
            );
        }
    }

    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct EventNameCase {
        event_name: String,
        time_classes: Vec<ReviewTimeClass>,
    }

    /// The cases `eventNameClasses` is tested with in `src/utils/timeControl.test.ts`.
    #[test]
    fn event_names_name_the_same_classes_as_in_the_renderer() {
        let cases: Vec<EventNameCase> =
            serde_json::from_str(include_str!("../../../src/utils/eventName.cases.json"))
                .expect("the shared cases are valid JSON");
        assert!(cases.len() > 10);
        for case in cases {
            assert_eq!(
                time_classes_in(event_name_mask(&case.event_name)),
                case.time_classes,
                "{:?}",
                case.event_name
            );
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
    fn a_tag_in_minutes_or_words_decides_before_the_event_name() {
        assert_eq!(
            game_time_class_mask(Some("90+30"), Some("Bundesliga Rapid")),
            time_class_bit(Classical)
        );
        assert_eq!(
            game_time_class_mask(Some("Rapid"), Some("Open")),
            time_class_bit(Rapid)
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
