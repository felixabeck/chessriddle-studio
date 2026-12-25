//! When two stored games are one game, and when two names are one player: the rule of the
//! ChessRiddle website's opponent history (`chess-tactics-app`, `game_identity.py`,
//! `normalization.py` and `scripts/opponent_history/records.py`), ported once for every Studio
//! path that removes copies: the catalog conversion, the database merge and "Remove Duplicates"
//! (plan `2026-12-18-catalog-same-game-cleanup`).
//!
//! This file holds the rule itself: name cleaning and keys, `same_person`, `is_same_game`, date
//! intervals, grouping copies and the player linker. The pass over a database that applies it is
//! `same_game::pass`.

use std::collections::HashMap;

use caseless::Caseless;
use tokio_util::sync::CancellationToken;
use unicode_normalization::{char::is_combining_mark, UnicodeNormalization};

use crate::error::Error;

/// Copies sharing fewer plies than this need both players and a date close together.
pub(super) const DUPLICATE_MIN_PLIES: usize = 20;
/// Copies sharing at least this many plies are long games: one matching player is enough when
/// they are identical, and a copy with a wrong ending still matches.
pub(super) const DUPLICATE_LONG_PLIES: usize = 40;
const DUPLICATE_TINY_DAYS: i64 = 1;
const DUPLICATE_CUT_DAYS: i64 = 3;
const DUPLICATE_SHORT_DAYS: i64 = 31;
const DUPLICATE_LONG_DAYS: i64 = 370;
/// The website bounds stored names to this many characters.
const PLAYER_NAME_MAX_LENGTH: usize = 200;
const MIN_SIMILAR_TOKEN_LENGTH: usize = 5;
const MIN_TOKEN_SIMILARITY: f64 = 0.8;

/// Names that stand for no person, after normalisation and as a token set.
const PLACEHOLDER_KEYS: [&str; 6] = ["", "n", "nn", "unknown", "bye", "anonymous"];
const TITLES: [&str; 14] = [
    "GM", "WGM", "IM", "WIM", "FM", "WFM", "CM", "WCM", "NM", "WNM", "AGM", "AIM", "AFM", "ACM",
];
const FEDERATION_CODES: &str = "AFG AHO ALB ALG AND ANG ANT ARG ARM ARU AUS AUT AZE BAH BAN BAR \
BDI BEL BER BHU BIH BIZ BLR BOL BOT BRA BRN BRU BUL BUR CAF CAM CAN CAY CHA CHI CHN CIV CMR COD \
COL COM CPV CRC CRO CUB CYP CZE DEN DJI DMA DOM ECU EGY ENG ERI ESA ESP EST ETH FAI FID FIJ FIN \
FRA GAB GAM GCI GEO GEQ GER GHA GRE GRL GRN GUA GUM GUY HAI HKG HON HUN INA IND IOM IRI IRL IRQ \
ISL ISR ISV ITA IVB JAM JCI JOR JPN KAZ KEN KGZ KOR KOS KSA KUW LAO LAT LBA LBN LBR LCA LES LIE \
LTU LUX MAC MAD MAR MAS MAW MDA MDV MEX MGL MKD MLI MLT MNC MNE MOZ MRI MTN MYA NAM NCA NCL NED \
NEP NGR NIG NOR NRU NZL OMA PAK PAN PAR PER PHI PLE PLW PNG POL POR PUR QAT ROU RSA RUS RWA SCO \
SEN SEY SGP SKN SLE SLO SMR SOL SOM SRB SRI SSD STP SUD SUI SUR SVK SWE SWZ SYR TAN TGA THA TJK \
TKM TLS TOG TPE TTO TUN TUR UAE UGA UKR URU USA UZB VAN VEN VIE VIN WLS YEM ZAM ZIM";

/// Unicode format characters (category Cf) that turn up in pasted names; with the control
/// characters they are the "C" categories the website drops. Private-use and unassigned code
/// points are kept: Rust's standard library cannot name them without a Unicode table crate.
fn is_format_character(character: char) -> bool {
    matches!(
        character,
        '\u{00AD}'
            | '\u{0600}'..='\u{0605}'
            | '\u{061C}'
            | '\u{06DD}'
            | '\u{070F}'
            | '\u{180E}'
            | '\u{200B}'..='\u{200F}'
            | '\u{202A}'..='\u{202E}'
            | '\u{2060}'..='\u{2064}'
            | '\u{2066}'..='\u{206F}'
            | '\u{FEFF}'
            | '\u{FFF9}'..='\u{FFFB}'
    )
}

fn is_invisible(character: char) -> bool {
    character.is_control() || is_format_character(character)
}

/// Python's `str.isupper`: at least one cased character, and no lowercase one.
fn is_upper(text: &str) -> bool {
    let mut cased = false;
    for character in text.chars() {
        if character.is_lowercase() {
            return false;
        }
        cased |= character.is_uppercase();
    }
    cased
}

/// `^(title)\.?\s+(?=\S+[\s,]+\S)`: a leading title in front of at least two more words.
fn strip_leading_title(name: &str) -> &str {
    for title in TITLES {
        let Some(rest) = name.strip_prefix(title) else {
            continue;
        };
        let rest = rest.strip_prefix('.').unwrap_or(rest);
        let trimmed = rest.trim_start();
        if trimmed.len() == rest.len() {
            continue;
        }
        if two_words_follow(trimmed) {
            return trimmed;
        }
    }
    name
}

/// The lookahead `(?=\S+[\s,]+\S)` at the start of `text`: some position `p > 0` inside the
/// first whitespace-free run holds a space or comma, and a non-space character follows it.
fn two_words_follow(text: &str) -> bool {
    let first_space = text.find(char::is_whitespace).unwrap_or(text.len());
    text.char_indices()
        .filter(|(position, character)| {
            *position > 0
                && *position <= first_space
                && (character.is_whitespace() || *character == ',')
        })
        .any(|(position, character)| {
            text[position + character.len_utf8()..]
                .chars()
                .any(|after| !after.is_whitespace())
        })
}

/// `\s+\(?[12]\d{3}\)?$`: a trailing rating, optionally in brackets.
fn strip_trailing_rating(name: &str) -> &str {
    let without_close = name.strip_suffix(')').unwrap_or(name);
    let digits: Vec<char> = without_close.chars().rev().take(4).collect();
    if digits.len() < 4
        || !digits.iter().all(char::is_ascii_digit)
        || !matches!(digits[3], '1' | '2')
    {
        return name;
    }
    let before = &without_close[..without_close.len() - 4];
    // "\(?" and "\)?" are independent in the website's pattern: either bracket may stand alone.
    let before = before.strip_suffix('(').unwrap_or(before);
    let trimmed = before.trim_end();
    if trimmed.len() == before.len() {
        return name;
    }
    trimmed
}

/// `\s+(?:\(([A-Z]{3})\)|([A-Z]{3}))$`: the trailing three-letter code and the name before it.
fn trailing_federation(name: &str) -> Option<(&str, &str)> {
    let (body, code) = if let Some(inner) = name.strip_suffix(')') {
        let code = inner.get(inner.len().checked_sub(3)?..)?;
        let before = inner.get(..inner.len() - 3)?.strip_suffix('(')?;
        (before, code)
    } else {
        let code = name.get(name.len().checked_sub(3)?..)?;
        (name.get(..name.len() - 3)?, code)
    };
    if !code.bytes().all(|byte| byte.is_ascii_uppercase()) {
        return None;
    }
    let rest = body.trim_end();
    (rest.len() < body.len()).then_some((rest, code))
}

/// `(?<=[^\W\d_])\d{1,2}$`: Lumbra's number after a namesake ("Richter, Felix1").
fn strip_namesake_number(name: &str) -> &str {
    let digits = name.chars().rev().take_while(char::is_ascii_digit).count();
    if !(1..=2).contains(&digits) {
        return name;
    }
    let stem = &name[..name.len() - digits];
    match stem.chars().next_back() {
        Some(letter) if letter.is_alphabetic() => stem,
        _ => name,
    }
}

/// The person's name without decorations (titles, a trailing rating or federation, invisible
/// characters, surrounding commas), or `None` for a placeholder such as `NN`, `BYE` or `?`.
/// A namesake number is removed only when the side carries a FIDE id, which already tells
/// namesakes apart.
pub(super) fn clean_player_name(raw: &str, has_fide_id: bool) -> Option<String> {
    let visible: String = raw.chars().filter(|c| !is_invisible(*c)).collect();
    let collapsed = visible.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut name = strip_leading_title(&collapsed);
    name = strip_trailing_rating(name);
    if let Some((rest, code)) = trailing_federation(name) {
        if !is_upper(name)
            && FEDERATION_CODES.split(' ').any(|known| known == code)
            && rest.split_whitespace().count() >= 2
        {
            name = rest;
        }
    }
    if has_fide_id {
        name = strip_namesake_number(name);
    }
    let name = name.trim_matches(|c| c == ' ' || c == ',');
    if PLACEHOLDER_KEYS.contains(&player_name_key(&normalize_player_name(name)).as_str()) {
        return None;
    }
    Some(name.chars().take(PLAYER_NAME_MAX_LENGTH).collect())
}

/// `clean_player_name` without a FIDE id, repeated until nothing changes: removing one decoration
/// can uncover another (", GM Carlsen, Magnus"), and a stored name must not need a second pass.
pub(super) fn settled_player_name(raw: &str) -> Option<String> {
    let mut name = clean_player_name(raw, false)?;
    // Every round that changes the name shortens it, so this ends.
    loop {
        let next = clean_player_name(&name, false)?;
        if next == name {
            return Some(name);
        }
        name = next;
    }
}

/// Latin letters that compatibility decomposition does not reduce to a base letter.
pub(super) fn transliterate(character: char) -> Option<&'static str> {
    Some(match character {
        'ø' => "o",
        'ł' => "l",
        'đ' | 'ð' => "d",
        'þ' => "th",
        'æ' => "ae",
        'œ' => "oe",
        'ı' => "i",
        _ => return None,
    })
}

/// Case, accents and punctuation folded: lower case, no diacritics, punctuation as spaces, the
/// German digraphs `ae`, `oe`, `ue` as `a`, `o`, `u`, single spaces.
pub(super) fn normalize_player_name(raw: &str) -> String {
    sort_name(raw)
        .replace("ae", "a")
        .replace("oe", "o")
        .replace("ue", "u")
        .chars()
        .take(PLAYER_NAME_MAX_LENGTH)
        .collect::<String>()
        .trim()
        .to_owned()
}

/// The form a player list sorts names by: case, accents and punctuation folded as in
/// `normalize_player_name`, but the words kept in their order and no digraph folding, so
/// "Østergaard" sorts with "O" and ", Gabriel" with "G".
pub(crate) fn sort_name(name: &str) -> String {
    fold_characters(name.chars())
}

/// The fold of [`sort_name`], one character at a time: what a character becomes never depends on
/// its neighbours, so the fold of a prefix is a prefix of the fold. One pass, because the file
/// search folds up to 512 MiB of text per query.
fn fold_characters(characters: impl Iterator<Item = char>) -> String {
    let mut folded = String::with_capacity(characters.size_hint().0);
    let mut gap = false;
    let mut push = |character: char| {
        if !character.is_alphanumeric() {
            gap = true;
            return;
        }
        if gap && !folded.is_empty() {
            folded.push(' ');
        }
        gap = false;
        folded.push(character);
    };
    for character in characters {
        fold_character(character, &mut push);
    }
    folded
}

/// Gives `push` what one character is compared as: its letters and digits in lower case without
/// accents, a printed ligature as its letters, any other sign as itself.
#[inline]
pub(crate) fn fold_character(character: char, mut push: impl FnMut(char)) {
    if character.is_ascii() {
        push(character.to_ascii_lowercase());
        return;
    }
    let mut push = |character: char| {
        // Some marks (U+0363) also count as letters.
        if character.is_ascii() || !is_combining_mark(character) {
            push(character);
        }
    };
    for lower in std::iter::once(character).default_case_fold() {
        match transliterate(lower) {
            Some(text) => text.chars().for_each(&mut push),
            None => std::iter::once(lower).nfkd().for_each(&mut push),
        }
    }
}

/// Apostrophes, and the quotes and accents people type or paste in their place.
pub(crate) fn is_apostrophe(character: char) -> bool {
    matches!(character, '\'' | '’' | '‘' | 'ʼ' | '`' | '´')
}

/// The folded text of a query, or of a name as one searches for it: case, accents and
/// punctuation folded, apostrophes dropped, so `King's` and `Kings` are the same word.
pub(crate) fn fold_without_apostrophes(text: &str) -> String {
    fold_characters(text.chars().filter(|&character| !is_apostrophe(character)))
}

/// The words of a name search, which match in any order.
pub(crate) fn name_words(query: &str) -> impl Iterator<Item = &str> {
    query
        .split(|character: char| character.is_whitespace() || character == ',')
        .filter(|token| !token.is_empty())
}

/// The order-independent key of a normalised name: its distinct words, sorted.
pub(super) fn player_name_key(normalized: &str) -> String {
    let mut tokens: Vec<&str> = normalized.split_whitespace().collect();
    tokens.sort_unstable();
    tokens.dedup();
    tokens.join(" ")
}

/// The key two spellings of one name share ("Steuer, Christopher" = "Christopher Steuer").
pub(super) fn name_key(raw: &str) -> String {
    let normalized = normalize_player_name(raw);
    if normalized.is_empty() {
        return raw
            .trim()
            .chars()
            .default_case_fold()
            .take(PLAYER_NAME_MAX_LENGTH)
            .collect();
    }
    player_name_key(&normalized)
}

/// One side of a game as far as recognising the person is concerned.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct SidePlayer<'a> {
    /// The `Players` row; 0 for a side without a name.
    pub player: i32,
    pub fide_id: Option<i64>,
    pub name_key: &'a str,
}

/// Python's `difflib.SequenceMatcher(None, a, b).ratio()` for short strings (no junk: the
/// automatic junk heuristic only starts at 200 characters, far above a name word).
pub(super) fn similarity(a: &[char], b: &[char]) -> f64 {
    let total = a.len() + b.len();
    if total == 0 {
        return 1.0;
    }
    2.0 * matching_characters(a, b) as f64 / total as f64
}

/// The characters `get_matching_blocks` matches: the longest common block (the earliest in `a`,
/// then in `b`), then recursively the parts left and right of it.
fn matching_characters(a: &[char], b: &[char]) -> usize {
    let mut queue = vec![(0, a.len(), 0, b.len())];
    let mut matched = 0;
    while let Some((a_low, a_high, b_low, b_high)) = queue.pop() {
        let (best_a, best_b, size) = longest_match(a, b, a_low, a_high, b_low, b_high);
        if size == 0 {
            continue;
        }
        matched += size;
        if a_low < best_a && b_low < best_b {
            queue.push((a_low, best_a, b_low, best_b));
        }
        if best_a + size < a_high && best_b + size < b_high {
            queue.push((best_a + size, a_high, best_b + size, b_high));
        }
    }
    matched
}

/// `SequenceMatcher.find_longest_match` without junk: the longest block, the one that starts
/// earliest in `a` and, among those, earliest in `b`.
fn longest_match(
    a: &[char],
    b: &[char],
    a_low: usize,
    a_high: usize,
    b_low: usize,
    b_high: usize,
) -> (usize, usize, usize) {
    let (mut best_a, mut best_b, mut best_size) = (a_low, b_low, 0);
    let mut lengths: HashMap<usize, usize> = HashMap::new();
    for (i, a_char) in a.iter().enumerate().take(a_high).skip(a_low) {
        let mut next: HashMap<usize, usize> = HashMap::new();
        for (j, b_char) in b.iter().enumerate().take(b_high).skip(b_low) {
            if a_char != b_char {
                continue;
            }
            let k = j
                .checked_sub(1)
                .and_then(|p| lengths.get(&p))
                .copied()
                .unwrap_or(0)
                + 1;
            next.insert(j, k);
            if k > best_size {
                best_a = i + 1 - k;
                best_b = j + 1 - k;
                best_size = k;
            }
        }
        lengths = next;
    }
    (best_a, best_b, best_size)
}

fn tokens_match(a: &str, b: &str) -> bool {
    if a == b {
        return true;
    }
    let a: Vec<char> = a.chars().collect();
    let b: Vec<char> = b.chars().collect();
    if a.len() == 1 || b.len() == 1 {
        return a.first() == b.first();
    }
    if a.len().min(b.len()) < MIN_SIMILAR_TOKEN_LENGTH {
        return false;
    }
    similarity(&a, &b) >= MIN_TOKEN_SIMILARITY
}

/// Whether two names in the same colour of two copies can be one person. FIDE ids decide when
/// both sides carry one. Otherwise every word of the shorter name must match a word of the longer
/// one (full words first; an initial matches a word with that letter; words of five letters or
/// more match at 80 % similarity), and at least one full word must match.
/// Studio's database also holds sides without a name (row 0), which the website's parser never
/// keeps: such a side matches no other side, and two sides on one `Players` row match.
pub(super) fn same_person(a: &SidePlayer<'_>, b: &SidePlayer<'_>) -> bool {
    if let (Some(left), Some(right)) = (a.fide_id, b.fide_id) {
        return left == right;
    }
    if a.player == 0 || b.player == 0 || a.name_key.is_empty() || b.name_key.is_empty() {
        return false;
    }
    if a.player == b.player || a.name_key == b.name_key {
        return true;
    }
    let left: Vec<&str> = a.name_key.split_whitespace().collect();
    let right: Vec<&str> = b.name_key.split_whitespace().collect();
    let (shorter, longer) = if right.len() < left.len() {
        (right, left)
    } else {
        (left, right)
    };
    if shorter.is_empty() || shorter.iter().all(|token| token.chars().count() == 1) {
        return false;
    }
    let mut remaining = longer;
    let mut ordered = shorter;
    // Python's stable sort by length, longest first.
    ordered.sort_by_key(|token| std::cmp::Reverse(token.chars().count()));
    let mut full_match = false;
    for token in ordered {
        let position = remaining
            .iter()
            .position(|other| *other == token)
            .or_else(|| {
                remaining
                    .iter()
                    .position(|other| tokens_match(token, other))
            });
        let Some(position) = position else {
            return false;
        };
        let other = remaining.remove(position);
        full_match |= token.chars().count().min(other.chars().count()) > 1;
    }
    full_match
}

/// How far apart the dates of two copies with this many shared plies may lie.
pub(super) fn duplicate_window_days(plies: usize) -> i64 {
    if plies >= DUPLICATE_LONG_PLIES {
        DUPLICATE_LONG_DAYS
    } else if plies >= DUPLICATE_MIN_PLIES {
        DUPLICATE_SHORT_DAYS
    } else {
        DUPLICATE_TINY_DAYS
    }
}

/// Whether two records are one game, from their moves, dates and players. `days` is the
/// smallest possible distance of both dates, `None` when one is unknown.
pub(super) fn is_same_game(
    shared_plies: usize,
    plies_a: usize,
    plies_b: usize,
    days: Option<i64>,
    white_matches: bool,
    black_matches: bool,
) -> bool {
    let both = white_matches && black_matches;
    if days.is_some_and(|days| days > duplicate_window_days(shared_plies)) {
        return false;
    }
    let identical = shared_plies == plies_a && shared_plies == plies_b;
    if !identical {
        // One copy was cut short or its last moves were entered wrongly.
        let cut = shared_plies >= DUPLICATE_MIN_PLIES && shared_plies == plies_a.min(plies_b);
        let wrong_end = shared_plies >= DUPLICATE_LONG_PLIES;
        return both && (cut || wrong_end) && days.is_some_and(|days| days <= DUPLICATE_CUT_DAYS);
    }
    if shared_plies >= DUPLICATE_LONG_PLIES {
        return white_matches || black_matches;
    }
    // A short game without a date could be any later repetition of the same moves.
    both && (shared_plies >= DUPLICATE_MIN_PLIES || days.is_some())
}

/// How many leading plies two main lines share.
pub(super) fn common_plies(a: &[u8], b: &[u8]) -> usize {
    a.iter()
        .zip(b)
        .take_while(|(left, right)| left == right)
        .count()
}

/// The first and last day (days since the common era) a stored PGN date can stand for: one day,
/// a month or a year; `None` without a year.
pub(super) fn date_interval(date: Option<&str>) -> Option<(i64, i64)> {
    use chrono::{Datelike, NaiveDate};
    let (year, month, day) = super::pgn_date::parts(date)?;
    let first_of = |year: i32, month: u32| NaiveDate::from_ymd_opt(year, month, 1);
    let days = |date: NaiveDate| i64::from(date.num_days_from_ce());
    match (month, day) {
        (Some(month), Some(day)) => {
            let date = NaiveDate::from_ymd_opt(year, month, day)?;
            Some((days(date), days(date)))
        }
        (Some(month), None) => {
            let first = first_of(year, month)?;
            let next = if month == 12 {
                first_of(year + 1, 1)?
            } else {
                first_of(year, month + 1)?
            };
            Some((days(first), days(next) - 1))
        }
        // A day without a month is not a date the website stores: it keeps the year.
        (None, _) => {
            let first = first_of(year, 1)?;
            let last = NaiveDate::from_ymd_opt(year, 12, 31)?;
            Some((days(first), days(last)))
        }
    }
}

/// How precise a stored date is: 0 day, 1 month, 2 year, 3 none (smaller is better).
pub(super) fn date_precision_rank(date: Option<&str>) -> u8 {
    match super::pgn_date::parts(date) {
        Some((year, Some(month), Some(day)))
            if chrono::NaiveDate::from_ymd_opt(year, month, day).is_some() =>
        {
            0
        }
        Some((year, Some(month), _))
            if chrono::NaiveDate::from_ymd_opt(year, month, 1).is_some() =>
        {
            1
        }
        Some(_) => 2,
        None => 3,
    }
}

/// The smallest possible distance of two date intervals, `None` when one is unknown.
pub(super) fn days_apart(a: Option<(i64, i64)>, b: Option<(i64, i64)>) -> Option<i64> {
    let (a, b) = (a?, b?);
    Some(if a.0 > b.1 {
        a.0 - b.1
    } else if b.0 > a.1 {
        b.0 - a.1
    } else {
        0
    })
}

mod pass;
#[cfg(test)]
pub(crate) use pass::CleanupReport;
pub(crate) use pass::{clean_database, CleanupMode};

/// Which game of Lichess or Chess.com a record says it is: the provider's game id, and for
/// Chess.com, whose games are stored without their link, also the start time.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct ProviderGame {
    pub lichess: Option<String>,
    pub chess_com: Option<String>,
    pub chess_com_start: Option<chrono::NaiveTime>,
}

impl ProviderGame {
    /// Reads the game id from a site that is a game's address. The start time counts only beside
    /// Chess.com's own site name: other sources fill it with a round or upload time.
    pub(super) fn of(site: Option<&str>, time: Option<&str>) -> Self {
        let mut named = Self::default();
        if site == Some("Chess.com") {
            named.chess_com_start =
                time.and_then(|time| chrono::NaiveTime::parse_from_str(time, "%H:%M:%S").ok());
        } else if let Some((provider, id)) = site.and_then(super::linked_collections::game_at_url) {
            named.set_id(provider, id);
        }
        named
    }

    /// Stores a provider's game id; providers are spelled as in `AccountIdentity::provider`.
    pub(super) fn set_id(&mut self, provider: &str, id: String) {
        match provider {
            "lichess" => self.lichess = Some(id),
            "chesscom" => self.chess_com = Some(id),
            _ => {}
        }
    }

    /// Whether the two are different games of one provider: their ids differ, or, without two
    /// Chess.com ids to compare, their Chess.com start times do.
    pub(super) fn conflicts(&self, other: &Self) -> bool {
        fn differ<T: PartialEq>(a: &Option<T>, b: &Option<T>) -> Option<bool> {
            Some(a.as_ref()? != b.as_ref()?)
        }
        differ(&self.lichess, &other.lichess) == Some(true)
            || differ(&self.chess_com, &other.chess_com)
                .or_else(|| differ(&self.chess_com_start, &other.chess_com_start))
                == Some(true)
    }

    /// Takes over what another record of the same game knows.
    pub(super) fn learn(&mut self, other: &Self) {
        fn fill<T: Clone>(own: &mut Option<T>, other: &Option<T>) {
            if own.is_none() {
                own.clone_from(other);
            }
        }
        fill(&mut self.lichess, &other.lichess);
        fill(&mut self.chess_com, &other.chess_com);
        fill(&mut self.chess_com_start, &other.chess_com_start);
    }
}

/// One record of a game for the rule: its main line and date, the two sides and the
/// provider's game it names. Records are compared only with records of the same start position,
/// whose move bytes mean the same moves.
pub(super) struct Copy<'a> {
    pub mainline: &'a [u8],
    /// The whole stored move stream, comments and variations included.
    pub stored: &'a [u8],
    pub date: Option<(i64, i64)>,
    /// The stored date with the absent markers of d-20261102-06 folded to `None`.
    pub date_text: Option<&'a str>,
    pub white: SidePlayer<'a>,
    pub black: SidePlayer<'a>,
    pub provider_game: ProviderGame,
}

/// Two FIDE ids that name different players.
fn ids_conflict(a: &SidePlayer<'_>, b: &SidePlayer<'_>) -> bool {
    matches!((a.fide_id, b.fide_id), (Some(left), Some(right)) if left != right)
}

/// Whether two records are copies of one game. Besides the website's rule, two identical
/// records — same player rows, same stored moves, same date, no different FIDE ids — are copies
/// whatever their length: the f-20261115-07 guarantee for bare-movetext games without players or
/// dates. Two different games of a provider are never copies, however alike they are.
pub(super) fn are_copies(a: &Copy<'_>, b: &Copy<'_>) -> bool {
    if a.provider_game.conflicts(&b.provider_game) {
        return false;
    }
    if a.white.player == b.white.player
        && a.black.player == b.black.player
        && a.stored == b.stored
        && a.date_text == b.date_text
        && !ids_conflict(&a.white, &b.white)
        && !ids_conflict(&a.black, &b.black)
    {
        return true;
    }
    let shared = common_plies(a.mainline, b.mainline);
    let days = days_apart(a.date, b.date);
    // The date window alone already rules most pairs out; names are compared only after it.
    if days.is_some_and(|days| days > duplicate_window_days(shared)) {
        return false;
    }
    is_same_game(
        shared,
        a.mainline.len(),
        b.mainline.len(),
        days,
        same_person(&a.white, &b.white),
        same_person(&a.black, &b.black),
    )
}

/// Union-find over the positions of a list; a group's root is its lowest position.
pub(super) struct Groups {
    parent: Vec<u32>,
}

impl Groups {
    pub(super) fn new(size: usize) -> Self {
        Groups {
            parent: (0..size as u32).collect(),
        }
    }

    pub(super) fn root(&mut self, mut index: u32) -> u32 {
        while self.parent[index as usize] != index {
            let next = self.parent[self.parent[index as usize] as usize];
            self.parent[index as usize] = next;
            index = next;
        }
        index
    }

    pub(super) fn is_root(&self, index: u32) -> bool {
        self.parent[index as usize] == index
    }

    pub(super) fn join(&mut self, a: u32, b: u32) {
        let (a, b) = (self.root(a), self.root(b));
        if a != b {
            let (low, high) = if a < b { (a, b) } else { (b, a) };
            self.parent[high as usize] = low;
        }
    }
}

/// Pairs compared between two cancellation checks.
const PAIR_CHECK_INTERVAL: usize = 4096;

/// Splits records that share their moves or players into groups of one real game (indices into
/// `copies`, each group in input order). Two records are in one group when a chain of pairwise
/// copies connects them, as the website's union-find does. A chain never joins two different
/// games of a provider: a record that names none goes to the first group it is compared with.
///
/// "Remove Duplicates" can bring every empty game of a database here at once, so pairs that
/// cannot be copies are not compared: records the rule cannot tell apart stand as one, dated
/// records meet only those inside the date window, and undated ones only where `is_same_game`
/// accepts a missing date. Without provider games the groups are the ones comparing every pair
/// gives.
pub(super) fn group_copies(
    copies: &[Copy<'_>],
    cancellation: &CancellationToken,
) -> Result<Vec<Vec<usize>>, Error> {
    let mut groups = Groups::new(copies.len());
    // What each group's records say together, by root.
    let mut named: Vec<ProviderGame> = copies
        .iter()
        .map(|copy| copy.provider_game.clone())
        .collect();
    let mut compared = 0usize;
    let mut compare = |groups: &mut Groups, a: usize, b: usize| -> Result<(), Error> {
        compared += 1;
        if compared.is_multiple_of(PAIR_CHECK_INTERVAL) && cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let (left, right) = (groups.root(a as u32), groups.root(b as u32));
        if left != right
            && !named[left as usize].conflicts(&named[right as usize])
            && are_copies(&copies[a], &copies[b])
        {
            groups.join(left, right);
            let (root, joined) = (left.min(right) as usize, left.max(right) as usize);
            let joined = std::mem::take(&mut named[joined]);
            named[root].learn(&joined);
        }
        Ok(())
    };

    // Records identical in everything the rule reads: the first one stands for all of them.
    type Identity<'a> = (i32, i32, &'a [u8], Option<&'a str>);
    let mut identical: HashMap<Identity<'_>, Vec<usize>> = HashMap::new();
    let mut dated: Vec<(i64, i64, usize)> = Vec::new();
    let mut undated: Vec<usize> = Vec::new();
    for (index, copy) in copies.iter().enumerate() {
        let alike = identical
            .entry((
                copy.white.player,
                copy.black.player,
                copy.stored,
                copy.date_text,
            ))
            .or_default();
        let twin = alike.iter().copied().find(|other| {
            let other = &copies[*other];
            other.white == copy.white
                && other.black == copy.black
                && other.date == copy.date
                && other.provider_game == copy.provider_game
        });
        if let Some(twin) = twin {
            groups.join(twin as u32, index as u32);
            continue;
        }
        for other in alike.iter() {
            compare(&mut groups, *other, index)?;
        }
        alike.push(index);
        match copy.date {
            Some((first, last)) => dated.push((first, last, index)),
            None => undated.push(index),
        }
    }
    dated.sort_unstable();
    for (position, (_, last, index)) in dated.iter().enumerate() {
        // Two copies share at most the plies of either, and the window grows with them.
        let window = duplicate_window_days(copies[*index].mainline.len());
        for (first, _, other) in &dated[position + 1..] {
            if first - last > window {
                break;
            }
            compare(&mut groups, *index, *other)?;
        }
    }
    // Without a date only identical records (above) or long enough lines can be one game.
    let long_enough = |index: &usize| copies[*index].mainline.len() >= DUPLICATE_MIN_PLIES;
    undated.retain(long_enough);
    for (position, index) in undated.iter().enumerate() {
        for other in undated[position + 1..].iter().chain(
            dated
                .iter()
                .map(|(_, _, other)| other)
                .filter(|other| long_enough(other)),
        ) {
            compare(&mut groups, *index, *other)?;
        }
    }

    let mut lists: Vec<Vec<usize>> = Vec::new();
    let mut slot: HashMap<u32, usize> = HashMap::new();
    for index in 0..copies.len() {
        let position = *slot.entry(groups.root(index as u32)).or_insert_with(|| {
            lists.push(Vec::new());
            lists.len() - 1
        });
        lists[position].push(index);
    }
    Ok(lists)
}

/// A name stands for one FIDE player when that id has this share of its appearances.
const DOMINANT_SHARE: f64 = 0.95;
/// Unrated games follow the rated ones of the same name when this share of those fits.
const CONSISTENT_SHARE: f64 = 0.9;
const MAX_YEARS_BEFORE_RATED: i32 = 30;
const MAX_YEARS_AFTER_RATED: i32 = 15;
const RATING_NEAR_YEARS: i32 = 2;
const RATING_TOLERANCE_NEAR: i32 = 250;
const RATING_TOLERANCE_FAR: i32 = 400;

/// Whether a rating can belong to the player whose rating was `known` `years_apart` years away.
pub(super) fn rating_fits(rating: i32, known: i32, years_apart: i32) -> bool {
    let tolerance = if years_apart <= RATING_NEAR_YEARS {
        RATING_TOLERANCE_NEAR
    } else {
        RATING_TOLERANCE_FAR
    };
    (rating - known).abs() <= tolerance
}

/// Whether a name is complete enough to stand for one FIDE player: two words longer than a letter.
pub(super) fn is_linkable_name(name_key: &str) -> bool {
    name_key
        .split_whitespace()
        .filter(|token| token.chars().count() > 1)
        .count()
        >= 2
}

/// One side as evidence and as the linker sees it: name key, FIDE id, rating of that game.
#[derive(Clone, Copy, Debug)]
pub(super) struct EvidenceSide<'a> {
    pub player: i32,
    pub name_key: &'a str,
    pub fide_id: Option<i64>,
    pub rating: Option<i32>,
}

/// What the games say about which name belongs to which FIDE id, and the ratings per id and year.
#[derive(Default)]
pub(super) struct IdentityEvidence {
    carriers: HashMap<String, HashMap<i64, u32>>,
    ratings: HashMap<(i64, i32), (i64, u32)>,
}

impl IdentityEvidence {
    fn add(&mut self, key: &str, fide_id: i64, rating: Option<i32>, year: Option<i32>) {
        match self.carriers.get_mut(key) {
            Some(ids) => *ids.entry(fide_id).or_default() += 1,
            None => {
                self.carriers
                    .insert(key.to_owned(), HashMap::from([(fide_id, 1)]));
            }
        }
        if let (Some(rating), Some(year)) = (rating, year) {
            let total = self.ratings.entry((fide_id, year)).or_default();
            total.0 += i64::from(rating);
            total.1 += 1;
        }
    }

    /// Learns from one real game: every spelling of a side names the merged side's id. `best` is
    /// the merged side of that colour, `sides` the copies' sides of the same colour.
    pub(super) fn add_copies(
        &mut self,
        best: &EvidenceSide<'_>,
        sides: &[EvidenceSide<'_>],
        year: Option<i32>,
    ) {
        let Some(best_id) = best.fide_id else {
            return;
        };
        let best_person = SidePlayer {
            player: best.player,
            fide_id: best.fide_id,
            name_key: best.name_key,
        };
        for side in sides {
            match side.fide_id {
                Some(fide_id) => self.add(side.name_key, fide_id, side.rating, year),
                None if same_person(
                    &best_person,
                    &SidePlayer {
                        player: side.player,
                        fide_id: None,
                        name_key: side.name_key,
                    },
                ) =>
                {
                    self.add(side.name_key, best_id, side.rating, year)
                }
                None => {}
            }
        }
    }
}

/// Links names without a FIDE id to the one FIDE player they belong to, when ratings agree.
pub(super) struct PlayerLinker {
    candidates: HashMap<String, i64>,
    known_ratings: HashMap<i64, Vec<(i32, i32)>>,
    consistent: std::collections::HashSet<String>,
}

impl PlayerLinker {
    pub(super) fn new(evidence: IdentityEvidence) -> Self {
        let mut candidates = HashMap::new();
        for (key, ids) in evidence.carriers {
            let total: u32 = ids.values().sum();
            // `Counter.most_common(1)`: the highest count; ties do not matter, a tie is never
            // a 95 % share.
            if let Some((fide_id, count)) = ids.into_iter().max_by_key(|(_, count)| *count) {
                if is_linkable_name(&key) && f64::from(count) >= DOMINANT_SHARE * f64::from(total) {
                    candidates.insert(key, fide_id);
                }
            }
        }
        let mut known_ratings: HashMap<i64, Vec<(i32, i32)>> = HashMap::new();
        for ((fide_id, year), (total, count)) in evidence.ratings {
            // Python's round(): halves to even.
            let average = (total as f64 / f64::from(count)).round_ties_even() as i32;
            known_ratings
                .entry(fide_id)
                .or_default()
                .push((year, average));
        }
        for years in known_ratings.values_mut() {
            years.sort_unstable();
        }
        Self {
            candidates,
            known_ratings,
            consistent: Default::default(),
        }
    }

    /// Whether the side's rating fits its candidate; `None` with nothing to compare.
    fn rating_verdict(&self, side: &EvidenceSide<'_>, year: Option<i32>) -> Option<bool> {
        let candidate = self.candidates.get(side.name_key)?;
        let known = self.known_ratings.get(candidate)?;
        let (rating, year) = (side.rating?, year?);
        let index = known.partition_point(|(known_year, _)| *known_year < year);
        let near = known[index.saturating_sub(1)..(index + 1).min(known.len())]
            .iter()
            .min_by_key(|(known_year, _)| (known_year - year).abs())?;
        Some(rating_fits(rating, near.1, (near.0 - year).abs()))
    }

    /// Counts, per name key, the rated sides without an id that fit or misfit their candidate.
    pub(super) fn count_verdict(
        &self,
        verdicts: &mut HashMap<(String, bool), u32>,
        side: &EvidenceSide<'_>,
        year: Option<i32>,
    ) {
        if side.fide_id.is_none() {
            if let Some(verdict) = self.rating_verdict(side, year) {
                *verdicts
                    .entry((side.name_key.to_owned(), verdict))
                    .or_default() += 1;
            }
        }
    }

    /// Names whose rated games mostly fit their candidate also take its id for unrated games.
    pub(super) fn accept_consistent_names(&mut self, verdicts: &HashMap<(String, bool), u32>) {
        for (key, _) in verdicts.keys() {
            let fits = verdicts.get(&(key.clone(), true)).copied().unwrap_or(0);
            let misfits = verdicts.get(&(key.clone(), false)).copied().unwrap_or(0);
            if f64::from(fits) >= CONSISTENT_SHARE * f64::from(fits + misfits) {
                self.consistent.insert(key.clone());
            }
        }
    }

    /// The FIDE id a side stands for: its own, or the one its name links to.
    pub(super) fn link(&self, side: &EvidenceSide<'_>, year: Option<i32>) -> Option<i64> {
        if side.fide_id.is_some() {
            return side.fide_id;
        }
        let candidate = *self.candidates.get(side.name_key)?;
        let verdict = match self.rating_verdict(side, year) {
            Some(verdict) => verdict,
            None => {
                self.consistent.contains(side.name_key) && self.is_plausible_year(candidate, year)
            }
        };
        verdict.then_some(candidate)
    }

    fn is_plausible_year(&self, candidate: i64, year: Option<i32>) -> bool {
        let Some(year) = year else {
            return true;
        };
        let Some(known) = self.known_ratings.get(&candidate) else {
            return false;
        };
        match (known.first(), known.last()) {
            (Some(first), Some(last)) => {
                first.0 - MAX_YEARS_BEFORE_RATED <= year && year <= last.0 + MAX_YEARS_AFTER_RATED
            }
            _ => false,
        }
    }
}
