use std::borrow::Cow;

pub(super) fn canonical(date: &str) -> Cow<'_, str> {
    if date.len() == 10 {
        return Cow::Borrowed(date);
    }
    let mut parts = date.split('.');
    let (Some(year), Some(month), Some(day), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Cow::Borrowed(date);
    };
    if year.len() != 4
        || !(1..=2).contains(&month.len())
        || !(1..=2).contains(&day.len())
        || ![year, month, day].into_iter().all(|part| {
            part.bytes()
                .all(|byte| byte.is_ascii_digit() || byte == b'?')
        })
    {
        return Cow::Borrowed(date);
    }
    let mut result = String::with_capacity(10);
    result.push_str(year);
    for part in [month, day] {
        result.push('.');
        if part.len() == 1 {
            result.push(if part == "?" { '?' } else { '0' });
        }
        result.push_str(part);
    }
    Cow::Owned(result)
}

/// Whether `date` already has the canonical 10-byte PGN date shape `[0-9?]{4}.[0-9?]{2}.[0-9?]{2}`.
pub(super) fn is_canonical(date: &str) -> bool {
    let bytes = date.as_bytes();
    bytes.len() == 10
        && bytes.iter().enumerate().all(|(index, byte)| {
            if index == 4 || index == 7 {
                *byte == b'.'
            } else {
                byte.is_ascii_digit() || *byte == b'?'
            }
        })
}

/// A date tag as Studio stores it. Files also write dates as `2020-02-19`, `2020/2/19`,
/// `16.08.2025` or `22/07/2022`, which date filters, sorting and the same-game rule cannot read:
/// those become PGN dates. A slash date with the year last is read only when one of its first two
/// numbers is above 12, so it cannot be both day-first and month-first. Everything else stays as
/// written, also `03/04/2022`, which can be March or April.
pub(super) fn from_tag(date: &str) -> Cow<'_, str> {
    let parts: Vec<&str> = date.trim().split(['.', '-', '/']).collect();
    let [first, middle, last] = parts[..] else {
        return Cow::Borrowed(date);
    };
    let (year, month, day) = if first.len() == 4 && !date.contains('.') {
        (first, middle, last)
    } else if last.len() == 4 && !date.contains(['-', '/']) {
        (last, middle, first)
    } else if last.len() == 4 && !date.contains(['-', '.']) {
        let number = |part: &str| part.parse::<u32>().unwrap_or(0);
        match (number(first) > 12, number(middle) > 12) {
            (true, false) => (last, middle, first),
            (false, true) => (last, first, middle),
            _ => return Cow::Borrowed(date),
        }
    } else {
        return Cow::Borrowed(date);
    };
    let within = |part: &str, high: u32| {
        (1..=2).contains(&part.len())
            && part.bytes().all(|byte| byte.is_ascii_digit())
            && part.parse().is_ok_and(|value| (1..=high).contains(&value))
    };
    if !year.bytes().all(|byte| byte.is_ascii_digit()) || !within(month, 12) || !within(day, 31) {
        return Cow::Borrowed(date);
    }
    Cow::Owned(format!("{year}.{month:0>2}.{day:0>2}"))
}

/// A stored date that names at least its year, canonical: `2025`, `2025.06` or a full PGN date,
/// any part after the year's first digit possibly `?`. `None` when it is absent, unknown from its
/// year on, or text that is no date (`øøøø.øø.øø`, `NaN-NaN-NaN`, `22/07/2022` stored before its
/// spelling was read).
pub(super) fn known(date: Option<&str>) -> Option<String> {
    let date = canonical(date?);
    let bytes = date.as_bytes();
    let shaped = matches!(bytes.len(), 4 | 7 | 10)
        && bytes.first().is_some_and(u8::is_ascii_digit)
        && bytes.iter().enumerate().all(|(index, byte)| {
            if index == 4 || index == 7 {
                *byte == b'.'
            } else {
                byte.is_ascii_digit() || *byte == b'?'
            }
        });
    shaped.then(|| date.into_owned())
}

/// [`known`] in SQL: the canonical date, or NULL.
pub(super) fn known_sql(expr: &str) -> String {
    let canonical = canonical_sql(expr);
    let year = "[0-9][0-9?][0-9?][0-9?]";
    let part = ".[0-9?][0-9?]";
    format!(
        "(CASE WHEN length(CAST({canonical} AS BLOB)) IN (4, 7, 10) \
         AND substr({canonical} || '.??.??', 1, 10) GLOB '{year}{part}{part}' THEN {canonical} END)"
    )
}

/// The order of game dates: [`known`] with every `?` read as `0`, so an unknown month or day comes
/// before a known one of the same year, and NULL for a date that is no date (lowest ascending,
/// last descending). `games_date_sort_idx` indexes this expression over `Date`, and an `ORDER BY`
/// walks that index only when it uses the same expression.
pub(super) fn sort_key_sql(expr: &str) -> String {
    format!("REPLACE({}, '?', '0')", known_sql(expr))
}

/// Canonicalises a PGN date and returns it when it matches `[0-9?]{4}.[0-9?]{2}.[0-9?]{2}`.
pub(super) fn parse_canonical(date: &str) -> Option<Cow<'_, str>> {
    let normalized = canonical(date);
    is_canonical(&normalized).then_some(normalized)
}

/// `(year, month, day)` of a PGN date in either spelling; `None` for an absent or unknown year,
/// `month`/`day` `None` when unknown. Values are parsed, not range-checked.
pub(super) fn parts(date: Option<&str>) -> Option<(i32, Option<u32>, Option<u32>)> {
    let date = canonical(date?);
    let mut parts = date.split('.');
    let year = parts.next()?.parse::<i32>().ok()?;
    let month = parts.next().and_then(|month| month.parse::<u32>().ok());
    let day = parts.next().and_then(|day| day.parse::<u32>().ok());
    Some((year, month, day))
}

/// A date with a known year, month and day, in either the one- or two-digit spelling.
pub(super) fn is_complete(date: &str) -> bool {
    let date = canonical(date);
    let bytes = date.as_bytes();
    bytes.len() == 10
        && bytes[4] == b'.'
        && bytes[7] == b'.'
        && bytes
            .iter()
            .enumerate()
            .all(|(index, byte)| index == 4 || index == 7 || byte.is_ascii_digit())
}

pub(super) fn canonical_sql(expr: &str) -> String {
    let expr = format!("({expr})");
    let year = "[0-9?][0-9?][0-9?][0-9?]";
    let mut sql = String::from("CASE");
    for (month_len, day_len) in [(1, 1), (1, 2), (2, 1)] {
        let pattern = format!(
            "{year}.{}.{}",
            "[0-9?]".repeat(month_len),
            "[0-9?]".repeat(day_len)
        );
        let month = format!("substr({expr}, 6, {month_len})");
        let day = format!("substr({expr}, {}, {day_len})", 7 + month_len);
        let month = if month_len == 1 {
            format!("CASE {month} WHEN '?' THEN '??' ELSE '0' || {month} END")
        } else {
            month
        };
        let day = if day_len == 1 {
            format!("CASE {day} WHEN '?' THEN '??' ELSE '0' || {day} END")
        } else {
            day
        };
        sql.push_str(&format!(
            " WHEN length(CAST({expr} AS BLOB)) = {} AND {expr} GLOB '{pattern}' \
             THEN substr({expr}, 1, 4) || '.' || {month} || '.' || {day}",
            6 + month_len + day_len
        ));
    }
    sql.push_str(&format!(" ELSE {expr} END"));
    sql
}

#[cfg(test)]
mod tests {
    use super::*;

    use diesel::{
        prelude::*,
        sql_types::{Nullable, Text},
    };

    #[test]
    fn is_complete_requires_a_known_year_month_and_day() {
        for date in ["2026.11.15", "2026.1.5", "2026.01.5"] {
            assert!(is_complete(date), "{date:?}");
        }
        for date in [
            "",
            "????.??.??",
            "2026.11.??",
            "2026.?.5",
            "2026-11-15",
            "2026.11.155",
            "26.11.15",
        ] {
            assert!(!is_complete(date), "{date:?}");
        }
    }

    #[test]
    fn from_tag_reads_the_common_spellings_and_leaves_the_rest() {
        for (input, expected) in [
            ("2020-02-19", "2020.02.19"),
            ("2020/2/9", "2020.02.09"),
            ("16.08.2025", "2025.08.16"),
            ("6.8.2025", "2025.08.06"),
            ("2025.08.16", "2025.08.16"),
            ("2025.8.16", "2025.8.16"),
            ("2025.??.??", "2025.??.??"),
            ("2025-??-??", "2025-??-??"),
            ("03/04/2022", "03/04/2022"),
            ("22/07/2022", "2022.07.22"),
            ("7/22/2022", "2022.07.22"),
            ("12/12/2022", "12/12/2022"),
            ("22/13/2022", "22/13/2022"),
            ("32/07/2022", "32/07/2022"),
            ("22/07.2022", "22/07.2022"),
            ("16.13.2025", "16.13.2025"),
            ("2025-08-32", "2025-08-32"),
            ("12.10.12", "12.10.12"),
            ("NaN-NaN-NaN", "NaN-NaN-NaN"),
            ("????-02-19", "????-02-19"),
            ("16.08.abcd", "16.08.abcd"),
            ("øøøø.øø.øø", "øøøø.øø.øø"),
            ("", ""),
        ] {
            assert_eq!(from_tag(input), expected, "{input:?}");
        }
    }

    #[test]
    fn parse_canonical_accepts_pgn_date_grammar_and_rejects_malformed_values() {
        for (input, expected) in [
            ("2026.11.15", "2026.11.15"),
            ("2026.1.5", "2026.01.05"),
            ("2026.??.??", "2026.??.??"),
            ("2026.?.?", "2026.??.??"),
            ("????.??.??", "????.??.??"),
            ("????.?.?", "????.??.??"),
            ("202?.?9.1", "202?.?9.01"),
        ] {
            assert_eq!(
                parse_canonical(input).as_deref(),
                Some(expected),
                "{input:?}"
            );
            assert!(is_canonical(expected), "{expected:?}");
        }
        for invalid in [
            "",
            "?",
            "invalid",
            "2026\"01\"01",
            "2026\\01\\01",
            "2026-01-05",
            "2026.01.055",
            "26.01.05",
            "2026.1.15x",
            "2026..1",
            "2026.1.1.",
        ] {
            assert_eq!(parse_canonical(invalid), None, "{invalid:?}");
            assert!(!is_canonical(invalid), "{invalid:?}");
        }
    }

    const KNOWN: &[(&str, Option<&str>)] = &[
        ("2022.07.22", Some("2022.07.22")),
        ("2022.7.2", Some("2022.07.02")),
        ("2022.??.??", Some("2022.??.??")),
        ("202?.?9.1", Some("202?.?9.01")),
        ("2025", Some("2025")),
        ("2025.06", Some("2025.06")),
        ("????.??.??", None),
        ("?025.01.01", None),
        ("øøøø.øø.øø", None),
        ("NaN-NaN-NaN", None),
        ("22/07/2022", None),
        ("2022-07-22", None),
        ("N/A", None),
        ("", None),
        ("2025.6", None),
        ("2025.06.1x", None),
    ];

    #[test]
    fn known_keeps_dates_with_a_year_and_drops_other_text() {
        for &(input, expected) in KNOWN {
            assert_eq!(known(Some(input)).as_deref(), expected, "{input:?}");
        }
        assert_eq!(known(None), None);
    }

    #[test]
    fn known_sql_matches_rust_including_null() {
        #[derive(QueryableByName)]
        struct Row {
            #[diesel(sql_type = Nullable<Text>)]
            value: Option<String>,
        }

        let mut db = SqliteConnection::establish(":memory:").unwrap();
        let sql = format!(
            "SELECT {} AS value FROM (SELECT ? AS input)",
            known_sql("input")
        );
        let inputs = KNOWN
            .iter()
            .map(|(input, _)| *input)
            .chain(CASES.iter().map(|(input, _)| *input))
            .map(Some)
            .chain([None]);
        for input in inputs {
            let row = diesel::sql_query(&sql)
                .bind::<Nullable<Text>, _>(input)
                .get_result::<Row>(&mut db)
                .unwrap();
            assert_eq!(row.value, known(input), "{input:?}");
        }
    }

    #[test]
    fn sort_key_sql_reads_unknown_parts_as_zero_and_no_date_as_null() {
        #[derive(QueryableByName)]
        struct Row {
            #[diesel(sql_type = Nullable<Text>)]
            value: Option<String>,
        }

        let mut db = SqliteConnection::establish(":memory:").unwrap();
        let sql = format!(
            "SELECT {} AS value FROM (SELECT ? AS input)",
            sort_key_sql("input")
        );
        let inputs = KNOWN
            .iter()
            .map(|(input, _)| *input)
            .chain(CASES.iter().map(|(input, _)| *input))
            .map(Some)
            .chain([None]);
        for input in inputs {
            let row = diesel::sql_query(&sql)
                .bind::<Nullable<Text>, _>(input)
                .get_result::<Row>(&mut db)
                .unwrap();
            let expected = known(input).map(|date| date.replace('?', "0"));
            assert_eq!(row.value, expected, "{input:?}");
        }
    }

    const CASES: &[(&str, &str)] = &[
        ("2026.1.15", "2026.01.15"),
        ("2026.9.30", "2026.09.30"),
        ("2026.10.1", "2026.10.01"),
        ("2026.1.?", "2026.01.??"),
        ("2026.?.?", "2026.??.??"),
        ("????.?.?", "????.??.??"),
        ("2026.?.15", "2026.??.15"),
        ("202?.?9.1", "202?.?9.01"),
        ("2026.1.1", "2026.01.01"),
        ("2026.01.15", "2026.01.15"),
        ("????.??.??", "????.??.??"),
        ("2026.0?.?5", "2026.0?.?5"),
        ("", ""),
        ("????", "????"),
        ("invalid", "invalid"),
        ("2026.123.1", "2026.123.1"),
        ("2026.1.123", "2026.1.123"),
        ("2026.1.15x", "2026.1.15x"),
        ("2026.1.1\0", "2026.1.1\0"),
        ("2026.１.1", "2026.１.1"),
        ("２０２６.1.1", "２０２６.1.1"),
        ("éé.1.1", "éé.1.1"),
        ("2026..1", "2026..1"),
        ("2026.1.1.", "2026.1.1."),
    ];

    #[test]
    fn canonical_pads_only_unpadded_pgn_shapes() {
        for &(input, expected) in CASES {
            let actual = canonical(input);
            assert_eq!(actual, expected, "{input:?}");
            assert_eq!(
                matches!(actual, Cow::Borrowed(_)),
                input == expected,
                "{input:?}"
            );
        }
    }

    #[test]
    fn canonical_sql_matches_rust_including_null() {
        #[derive(QueryableByName)]
        struct Row {
            #[diesel(sql_type = Nullable<Text>)]
            value: Option<String>,
        }

        let mut db = SqliteConnection::establish(":memory:").unwrap();
        let sql = format!(
            "SELECT {} AS value FROM (SELECT ? AS input)",
            canonical_sql("input")
        );
        for input in CASES.iter().map(|(input, _)| Some(*input)).chain([None]) {
            let row = diesel::sql_query(&sql)
                .bind::<Nullable<Text>, _>(input)
                .get_result::<Row>(&mut db)
                .unwrap();
            assert_eq!(
                row.value.as_deref(),
                input.map(canonical).as_deref(),
                "{input:?}"
            );
        }
    }
}
