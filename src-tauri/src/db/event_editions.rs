//! Event editions. The games of one event name split into editions where two
//! consecutive known dates lie more than `EDITION_GAP_DAYS` apart, so a club
//! season from October to May or a Christmas tournament stays one edition.
//! The partition depends only on the dates, never on write order; every write
//! path regroups the names it touched in its post-write refresh.

use super::*;
use chrono::Datelike;
use diesel::sql_types::{BigInt, Integer};
use std::collections::{BTreeMap, HashSet};

/// Longest pause between two games of one edition. On Felix's own games 120 days
/// keeps a city championship with a 91-day pause together and still separates two
/// club seasons with a 126-day summer break; on Mega it joins every New Year
/// crossing of league seasons and Christmas tournaments.
const EDITION_GAP_DAYS: i64 = 120;

/// What a stored PGN date can mean, as days of the common era.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DateSpan {
    Day { day: i64, year: i32 },
    Range { first: i64, last: i64, year: i32 },
    Undated,
}

fn day_number(date: NaiveDate) -> i64 {
    i64::from(date.num_days_from_ce())
}

fn year_span(year: i32) -> DateSpan {
    match (
        NaiveDate::from_ymd_opt(year, 1, 1),
        NaiveDate::from_ymd_opt(year, 12, 31),
    ) {
        (Some(first), Some(last)) => DateSpan::Range {
            first: day_number(first),
            last: day_number(last),
            year,
        },
        _ => DateSpan::Undated,
    }
}

/// A valid day is a day; an unknown or invalid day narrows to the month, an
/// unknown or invalid month to the year; no year in 1..=9999 is undated.
fn date_span(date: Option<&str>) -> DateSpan {
    let Some((year, month, day)) =
        pgn_date::parts(date).filter(|(year, ..)| (1..=9999).contains(year))
    else {
        return DateSpan::Undated;
    };
    let Some(month) = month.filter(|month| (1..=12).contains(month)) else {
        return year_span(year);
    };
    if let Some(day) = day.and_then(|day| NaiveDate::from_ymd_opt(year, month, day)) {
        return DateSpan::Day {
            day: day_number(day),
            year,
        };
    }
    let first = NaiveDate::from_ymd_opt(year, month, 1);
    let last = first.and_then(|first| {
        first
            .checked_add_months(chrono::Months::new(1))
            .and_then(|next| next.pred_opt())
    });
    match (first, last) {
        (Some(first), Some(last)) => DateSpan::Range {
            first: day_number(first),
            last: day_number(last),
            year,
        },
        _ => year_span(year),
    }
}

/// The days a date span covers, `None` when undated.
fn span_days(span: DateSpan) -> Option<(i64, i64)> {
    match span {
        DateSpan::Day { day, .. } => Some((day, day)),
        DateSpan::Range { first, last, .. } => Some((first, last)),
        DateSpan::Undated => None,
    }
}

/// Days between two day ranges, 0 where they overlap.
fn gap_days((first, last): (i64, i64), (other_first, other_last): (i64, i64)) -> i64 {
    if last < other_first {
        other_first - last
    } else if first > other_last {
        first - other_last
    } else {
        0
    }
}

/// The days an event row's stored StartDate and EndDate cover, as the summary refresh after
/// the row's last write left them; `None` for a row not refreshed yet or without known dates.
fn row_days(event: &Event) -> Option<(i64, i64)> {
    let (first, _) = span_days(date_span(event.start_date.as_deref()))?;
    let (_, last) = span_days(date_span(event.end_date.as_deref()))?;
    Some((first, last))
}

/// The days the games of event row `event_id` other than `game_id` cover, and whether there is
/// any such game. A rewrite resolves its event before its own row changes, so the stored bounds
/// of the row it sits on still count its old date.
fn other_games_days(
    conn: &mut SqliteConnection,
    event_id: i32,
    game_id: i32,
) -> Result<(Option<(i64, i64)>, bool), diesel::result::Error> {
    let dates = games::table
        .filter(games::event_id.eq(event_id))
        .filter(games::id.ne(game_id))
        .select(games::date)
        .distinct()
        .load::<Option<String>>(conn)?;
    let days = dates
        .iter()
        .filter_map(|date| span_days(date_span(date.as_deref())))
        .reduce(|(first, last), (other_first, other_last)| {
            (first.min(other_first), last.max(other_last))
        });
    Ok((days, !dates.is_empty()))
}

/// The provisional row of a game of `name` dated `date`; the post-write regrouping confirms or
/// corrects it. `replacing` is the stored game a rewrite replaces, `None` for a new game.
///
/// A dated game joins the row whose date bounds lie closest within `EDITION_GAP_DAYS` (ties:
/// more games, then the lower ID). It never joins a row whose other games lie further away: the
/// regrouping would split that row and could give it to this game, moving the games that held
/// it (f-20261220-08). Other rows' bounds are the stored ones, refreshed after every write; the
/// rewritten game's own row is measured without the game. Without a close row the game keeps
/// its own row when no other game holds it, else takes the lowest-ID row of the date's calendar
/// year that no refresh has dated yet (an earlier game of the same import), else a new row.
/// Undated games and the names that are never regrouped keep the calendar-year lookup.
pub(super) fn find_or_create_for_date(
    conn: &mut SqliteConnection,
    name: &str,
    date: Option<&str>,
    replacing: Option<&Game>,
) -> Result<Event, diesel::result::Error> {
    let year = ops::event_year(name, date);
    let days = span_days(date_span(date));
    let (Some(days), false) = (days, matches!(name, "" | "Unknown")) else {
        return ops::find_or_create_event_edition(conn, name, year);
    };
    let rows = events::table
        .filter(events::name.eq(name))
        .load::<Event>(conn)?;
    let own = replacing.filter(|game| rows.iter().any(|row| row.id == game.event_id));
    let own_row = match own {
        Some(game) => Some((
            game.event_id,
            other_games_days(conn, game.event_id, game.id)?,
        )),
        None => None,
    };
    let row_bounds = |row: &Event| match own_row {
        Some((id, (days, _))) if id == row.id => days,
        _ => row_days(row),
    };
    let closest = rows
        .iter()
        .filter_map(|row| {
            let gap = gap_days(days, row_bounds(row)?);
            (gap <= EDITION_GAP_DAYS)
                .then_some(((gap, std::cmp::Reverse(row.game_count), row.id), row))
        })
        .min_by_key(|(key, _)| *key)
        .map(|(_, row)| row);
    let free_own_row = own_row
        .filter(|(_, (_, others))| !others)
        .and_then(|(id, _)| rows.iter().find(|row| row.id == id));
    let chosen = closest.or(free_own_row).or_else(|| {
        rows.iter()
            .filter(|row| row.year == year && row_days(row).is_none())
            .min_by_key(|row| row.id)
    });
    if let Some(row) = chosen {
        return Ok(row.clone());
    }
    diesel::insert_into(events::table)
        .values(&NewEvent { name, year })
        .get_result::<Event>(conn)
}

struct Edition {
    first: i64,
    last: i64,
    full_games: i64,
    year: i32,
}

/// Editions of one name from its (date, game count) groups: the edition index of
/// every group and each edition's Year (the year of its earliest member, 0 for
/// the undated edition).
fn partition(groups: &[(DateSpan, i64)]) -> (Vec<usize>, Vec<i32>) {
    let mut assignment: Vec<Option<usize>> = vec![None; groups.len()];
    let mut editions: Vec<Edition> = Vec::new();

    let mut days: Vec<(i64, i32, usize)> = groups
        .iter()
        .enumerate()
        .filter_map(|(index, (span, _))| match *span {
            DateSpan::Day { day, year } => Some((day, year, index)),
            _ => None,
        })
        .collect();
    days.sort_unstable();
    for (day, year, index) in days {
        let games = groups[index].1;
        match editions.last_mut() {
            Some(edition) if day - edition.last <= EDITION_GAP_DAYS => {
                edition.last = day;
                edition.full_games += games;
            }
            _ => editions.push(Edition {
                first: day,
                last: day,
                full_games: games,
                year,
            }),
        }
        assignment[index] = Some(editions.len() - 1);
    }
    let full_editions = editions.len();

    // A partial date joins the closest full-date edition within the gap. Bounds
    // and game counts stay those of the full dates, so partial dates never
    // bridge editions and their order does not matter.
    let mut unattached: Vec<(i64, i64, i32, usize)> = Vec::new();
    for (index, (span, _)) in groups.iter().enumerate() {
        let DateSpan::Range { first, last, year } = *span else {
            continue;
        };
        let closest = editions[..full_editions]
            .iter()
            .enumerate()
            .map(|(edition_index, edition)| {
                (
                    gap_days((first, last), (edition.first, edition.last)),
                    std::cmp::Reverse(edition.full_games),
                    edition.first,
                    edition_index,
                )
            })
            .filter(|(distance, ..)| *distance <= EDITION_GAP_DAYS)
            .min();
        match closest {
            Some((.., edition_index)) => assignment[index] = Some(edition_index),
            None => unattached.push((first, last, year, index)),
        }
    }
    // Earlier joined partial dates move an edition's Year back.
    for (index, (span, _)) in groups.iter().enumerate() {
        if let (DateSpan::Range { first, year, .. }, Some(edition_index)) =
            (*span, assignment[index])
        {
            let edition = &mut editions[edition_index];
            if first < edition.first {
                edition.first = first;
                edition.year = year;
            }
        }
    }

    // Partial dates that joined nothing form editions among themselves.
    unattached.sort_unstable();
    let mut current: Option<usize> = None;
    for (first, last, year, index) in unattached {
        let edition_index = match current {
            Some(edition_index) if first - editions[edition_index].last <= EDITION_GAP_DAYS => {
                let edition = &mut editions[edition_index];
                edition.last = edition.last.max(last);
                edition_index
            }
            _ => {
                editions.push(Edition {
                    first,
                    last,
                    full_games: 0,
                    year,
                });
                editions.len() - 1
            }
        };
        current = Some(edition_index);
        assignment[index] = Some(edition_index);
    }

    let mut undated = None;
    let assignment = assignment
        .into_iter()
        .map(|edition_index| {
            edition_index.unwrap_or_else(|| {
                *undated.get_or_insert_with(|| {
                    editions.push(Edition {
                        first: i64::MAX,
                        last: i64::MAX,
                        full_games: 0,
                        year: 0,
                    });
                    editions.len() - 1
                })
            })
        })
        .collect();
    (
        assignment,
        editions.iter().map(|edition| edition.year).collect(),
    )
}

#[derive(QueryableByName)]
struct NameGroup {
    #[diesel(sql_type = Text, column_name = Name)]
    name: String,
    #[diesel(sql_type = Integer, column_name = EventID)]
    event_id: i32,
    #[diesel(sql_type = Integer, column_name = Year)]
    year: i32,
    #[diesel(sql_type = Nullable<Text>, column_name = Date)]
    date: Option<String>,
    #[diesel(sql_type = BigInt, column_name = Games)]
    games: i64,
}

/// Names whose editions are regrouped: those of dirty events, never event 0,
/// `NULL`, `""` or `Unknown` (those keep their rows as they are).
const DIRTY_NAMES_SQL: &str = "SELECT e.Name FROM EventSummaryDirty d JOIN Events e ON e.ID = d.ID
     WHERE d.ID != 0 AND e.Name IS NOT NULL AND e.Name NOT IN ('', 'Unknown')";

fn name_groups_sql(source: event_summaries::RowSource) -> String {
    match source {
        event_summaries::RowSource::IndexedDirtyEvents => format!(
            "SELECT e.Name AS Name, e.ID AS EventID, e.Year AS Year, g.Date AS Date,
                    COUNT(g.ID) AS Games
             FROM Events e
             LEFT JOIN Games g INDEXED BY games_event_idx ON g.EventID = e.ID
             WHERE e.ID != 0 AND e.Name IN ({DIRTY_NAMES_SQL})
             GROUP BY e.ID, g.Date
             ORDER BY e.Name, e.ID"
        ),
        // The upgrade touches every name: count Games in one sequential pass
        // instead of one index lookup per game.
        event_summaries::RowSource::FullScan => format!(
            "WITH counts AS MATERIALIZED (
                 SELECT EventID, Date, COUNT(*) AS Games FROM Games NOT INDEXED
                 GROUP BY EventID, Date
             )
             SELECT e.Name AS Name, e.ID AS EventID, e.Year AS Year, c.Date AS Date,
                    COALESCE(c.Games, 0) AS Games
             FROM Events e LEFT JOIN counts c ON c.EventID = e.ID
             WHERE e.ID != 0 AND e.Name IN ({DIRTY_NAMES_SQL})
             ORDER BY e.Name, e.ID"
        ),
    }
}

/// The games of one stored (event row, raw date) pair.
struct Source {
    event_id: i32,
    date: Option<String>,
}

/// An edition without a free row of its name.
struct NewEdition {
    name: String,
    year: i32,
    sources: Vec<Source>,
}

#[derive(Default)]
struct Plan {
    created: Vec<NewEdition>,
    /// Target row and the games that move into it.
    moves: Vec<(i32, Source)>,
    /// (row, Year)
    years: Vec<(i32, i32)>,
    deletions: Vec<i32>,
}

/// An event row of the name being regrouped, with its stored Year.
struct EventRow {
    id: i32,
    year: i32,
}

struct RowGroup {
    event_id: i32,
    date: Option<String>,
    games: i64,
}

fn plan_name(plan: &mut Plan, name: &str, rows: &[EventRow], groups: &[RowGroup]) {
    let spans: Vec<(DateSpan, i64)> = groups
        .iter()
        .map(|group| (date_span(group.date.as_deref()), group.games))
        .collect();
    let (assignment, years) = partition(&spans);
    let mut members: Vec<BTreeMap<i32, i64>> = vec![BTreeMap::new(); years.len()];
    let mut starts = vec![i64::MAX; years.len()];
    for ((group, span), edition) in groups.iter().zip(&spans).zip(&assignment) {
        *members[*edition].entry(group.event_id).or_default() += group.games;
        let first = match span.0 {
            DateSpan::Day { day, .. } => day,
            DateSpan::Range { first, .. } => first,
            DateSpan::Undated => i64::MAX,
        };
        starts[*edition] = starts[*edition].min(first);
    }
    // Larger editions choose first, so each keeps the row holding most of its games.
    let mut order: Vec<usize> = (0..years.len()).collect();
    order.sort_by_key(|edition| {
        (
            std::cmp::Reverse(members[*edition].values().sum::<i64>()),
            starts[*edition],
            *edition,
        )
    });
    let mut used = HashSet::new();
    let mut targets: Vec<Option<i32>> = vec![None; years.len()];
    for edition in order {
        targets[edition] = members[edition]
            .iter()
            .filter(|(id, _)| !used.contains(*id))
            .max_by_key(|(id, games)| (**games, std::cmp::Reverse(**id)))
            .map(|(id, _)| *id);
        if let Some(id) = targets[edition] {
            used.insert(id);
        }
    }
    for (edition, year) in years.iter().enumerate() {
        let moves = groups
            .iter()
            .zip(&assignment)
            .filter(|(group, assigned)| {
                **assigned == edition && Some(group.event_id) != targets[edition]
            })
            .map(|(group, _)| Source {
                event_id: group.event_id,
                date: group.date.clone(),
            });
        match targets[edition] {
            Some(id) => {
                plan.moves.extend(moves.map(|source| (id, source)));
                if rows.iter().any(|row| row.id == id && row.year != *year) {
                    plan.years.push((id, *year));
                }
            }
            None => plan.created.push(NewEdition {
                name: name.to_owned(),
                year: *year,
                sources: moves.collect(),
            }),
        }
    }
    plan.deletions.extend(
        rows.iter()
            .map(|row| row.id)
            .filter(|id| !used.contains(id)),
    );
}

/// Regroups every name of a dirty event inside the caller's write transaction.
/// Moving a game marks its old and new event dirty, so the summary refresh that
/// follows covers every changed row.
pub(super) fn regroup_dirty_names(
    conn: &mut SqliteConnection,
    source: event_summaries::RowSource,
) -> Result<(), Error> {
    let mut plan = Plan::default();
    {
        let mut name: Option<String> = None;
        let mut rows: Vec<EventRow> = Vec::new();
        let mut groups: Vec<RowGroup> = Vec::new();
        let sql = name_groups_sql(source);
        // The iterator releases its statement and connection borrow before any writes.
        for row in sql_query(&sql).load_iter::<NameGroup, DefaultLoadingMode>(conn)? {
            let row = row?;
            if name.as_deref() != Some(row.name.as_str()) {
                if let Some(name) = &name {
                    plan_name(&mut plan, name, &rows, &groups);
                }
                name = Some(row.name.clone());
                rows.clear();
                groups.clear();
            }
            if rows.last().map(|last| last.id) != Some(row.event_id) {
                rows.push(EventRow {
                    id: row.event_id,
                    year: row.year,
                });
            }
            if row.games > 0 {
                groups.push(RowGroup {
                    event_id: row.event_id,
                    date: row.date,
                    games: row.games,
                });
            }
        }
        if let Some(name) = &name {
            plan_name(&mut plan, name, &rows, &groups);
        }
    }
    for edition in plan.created {
        let id = diesel::insert_into(events::table)
            .values(&NewEvent {
                name: &edition.name,
                year: edition.year,
            })
            .returning(events::id)
            .get_result::<i32>(conn)?;
        plan.moves
            .extend(edition.sources.into_iter().map(|source| (id, source)));
    }
    for (to, source) in plan.moves {
        sql_query("UPDATE Games SET EventID = ? WHERE EventID = ? AND Date IS ?")
            .bind::<Integer, _>(to)
            .bind::<Integer, _>(source.event_id)
            .bind::<Nullable<Text>, _>(source.date)
            .execute(conn)?;
    }
    for (id, year) in plan.years {
        diesel::update(events::table.find(id))
            .set(events::year.eq(year))
            .execute(conn)?;
    }
    for id in plan.deletions {
        diesel::delete(events::table.find(id)).execute(conn)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Editions as sorted lists of the input dates, plus each edition's Year.
    fn editions(dates: &[&str]) -> Vec<(i32, Vec<String>)> {
        let groups: Vec<(DateSpan, i64)> = dates
            .iter()
            .map(|date| (date_span(Some(date)), 1))
            .collect();
        let (assignment, years) = partition(&groups);
        let mut result: Vec<(i32, Vec<String>)> =
            years.iter().map(|year| (*year, Vec::new())).collect();
        for (date, edition) in dates.iter().zip(assignment) {
            result[edition].1.push((*date).to_owned());
        }
        for (_, members) in &mut result {
            members.sort();
        }
        result.sort();
        result
    }

    fn edition(year: i32, dates: &[&str]) -> (i32, Vec<String>) {
        let mut dates: Vec<String> = dates.iter().map(|date| (*date).to_owned()).collect();
        dates.sort();
        (year, dates)
    }

    #[test]
    fn a_club_season_is_one_edition_and_the_next_season_another() {
        // Felix's own games: a 126-day summer break separates two seasons.
        let season = [
            "2025.11.27",
            "2026.01.08",
            "2026.01.15",
            "2026.03.28",
            "2026.04.16",
            "2026.06.11",
            "2026.06.18",
        ];
        let mut dates = season.to_vec();
        dates.push("2026.10.22");
        assert_eq!(
            editions(&dates),
            [edition(2025, &season), edition(2026, &["2026.10.22"])]
        );
        // A 91-day pause inside one city championship does not split it.
        let city = [
            "2023.05.26",
            "2023.07.21",
            "2023.09.01",
            "2023.09.22",
            "2023.10.13",
            "2024.01.12",
        ];
        assert_eq!(editions(&city), [edition(2023, &city)]);
    }

    #[test]
    fn the_gap_bound_is_inclusive() {
        // 2024.01.01 + 120 days = 2024.04.30; + 121 days = 2024.05.01.
        assert_eq!(
            editions(&["2024.01.01", "2024.04.30"]),
            [edition(2024, &["2024.01.01", "2024.04.30"])]
        );
        assert_eq!(
            editions(&["2024.01.01", "2024.05.01"]),
            [
                edition(2024, &["2024.01.01"]),
                edition(2024, &["2024.05.01"])
            ]
        );
    }

    #[test]
    fn new_year_joins_and_a_reused_name_in_one_year_splits() {
        assert_eq!(
            editions(&["2023.12.27", "2024.01.05"]),
            [edition(2023, &["2023.12.27", "2024.01.05"])]
        );
        assert_eq!(
            editions(&["2024.03.09", "2024.10.26"]),
            [
                edition(2024, &["2024.03.09"]),
                edition(2024, &["2024.10.26"])
            ]
        );
    }

    #[test]
    fn unpadded_dates_are_the_same_days() {
        assert_eq!(
            editions(&["2025.1.5", "2025.01.06"]),
            [edition(2025, &["2025.01.06", "2025.1.5"])]
        );
        assert_eq!(date_span(Some("2025.1.?")), date_span(Some("2025.01.??")));
    }

    #[test]
    fn partial_dates_join_never_bridge_and_otherwise_form_their_own_editions() {
        // A year joins the edition it overlaps.
        assert_eq!(
            editions(&["2024.05.06", "2024.??.??"]),
            [edition(2024, &["2024.05.06", "2024.??.??"])]
        );
        // A whole year overlapping one of two editions joins it and bridges nothing.
        assert_eq!(
            editions(&["2023.11.01", "2024.??.??", "2024.11.01"]),
            [
                edition(2023, &["2023.11.01"]),
                edition(2024, &["2024.11.01", "2024.??.??"]),
            ]
        );
        // June lies 91 days after 2024.03.02 and 91 days before 2024.09.29: the
        // edition with more games wins the tie, then the earlier one.
        assert_eq!(
            editions(&["2024.03.02", "2024.06.??", "2024.09.29"]),
            [
                edition(2024, &["2024.03.02", "2024.06.??"]),
                edition(2024, &["2024.09.29"]),
            ]
        );
        assert_eq!(
            editions(&["2024.03.02", "2024.06.??", "2024.09.29", "2024.09.30"]),
            [
                edition(2024, &["2024.03.02"]),
                edition(2024, &["2024.06.??", "2024.09.29", "2024.09.30"]),
            ]
        );
        // Far from every full date: own editions, chained by the gap.
        assert_eq!(
            editions(&["2010.01.01", "2020.??.??", "2021.02.??", "2021.12.??"]),
            [
                edition(2010, &["2010.01.01"]),
                edition(2020, &["2020.??.??", "2021.02.??"]),
                edition(2021, &["2021.12.??"]),
            ]
        );
    }

    #[test]
    fn ties_count_games_not_dates() {
        // June is 91 days from both editions; the later one holds three games on
        // one date, the earlier two games on two dates.
        let day = |date| date_span(Some(date));
        let (assignment, _) = partition(&[
            (day("2024.03.01"), 1),
            (day("2024.03.02"), 1),
            (day("2024.06.??"), 1),
            (day("2024.09.29"), 3),
        ]);
        assert_eq!(assignment[2], assignment[3]);
        assert_ne!(assignment[2], assignment[0]);
    }

    #[test]
    fn a_nested_partial_date_keeps_the_edition_end() {
        // February 2020 lies inside 2020; 2021.02 is 32 days after the year's end.
        assert_eq!(
            editions(&["2020.??.??", "2020.02.??", "2021.02.??"]),
            [edition(2020, &["2020.02.??", "2020.??.??", "2021.02.??"])]
        );
    }

    #[test]
    fn an_earlier_joined_partial_date_sets_the_year() {
        assert_eq!(
            editions(&["2024.12.??", "2025.01.15"]),
            [edition(2024, &["2024.12.??", "2025.01.15"])]
        );
    }

    #[test]
    fn unusable_dates_degrade_and_never_panic() {
        assert!(matches!(
            date_span(Some("2024.13.??")),
            DateSpan::Range { year: 2024, .. }
        ));
        assert_eq!(date_span(Some("2024.??.05")), date_span(Some("2024.??.??")));
        assert_eq!(date_span(Some("2024.02.30")), date_span(Some("2024.02.??")));
        assert_eq!(date_span(Some("2024.02.29")), {
            let day = NaiveDate::from_ymd_opt(2024, 2, 29).unwrap();
            DateSpan::Day {
                day: day_number(day),
                year: 2024,
            }
        });
        for date in [
            "0000.01.01",
            "????.??.??",
            "N/A",
            "",
            "99999999999.01.01",
            "10000.01.01",
            "20245",
        ] {
            assert_eq!(date_span(Some(date)), DateSpan::Undated, "{date:?}");
        }
        assert_eq!(date_span(None), DateSpan::Undated);
        assert_eq!(
            editions(&["N/A", "????.??.??", "2024.01.01"]),
            [
                edition(0, &["????.??.??", "N/A"]),
                edition(2024, &["2024.01.01"])
            ]
        );
    }

    #[derive(QueryableByName)]
    struct PlanStep {
        #[diesel(sql_type = Text)]
        detail: String,
    }

    fn plan(source: event_summaries::RowSource) -> Vec<String> {
        let mut db = SqliteConnection::establish(":memory:").unwrap();
        db.batch_execute(CREATE_TABLES_SQL).unwrap();
        sql_query(format!("EXPLAIN QUERY PLAN {}", name_groups_sql(source)))
            .load::<PlanStep>(&mut db)
            .unwrap()
            .into_iter()
            .map(|step| step.detail)
            .collect()
    }

    #[test]
    fn a_write_reaches_games_through_the_event_index_and_the_upgrade_scans_once() {
        let indexed = plan(event_summaries::RowSource::IndexedDirtyEvents);
        assert!(
            indexed
                .iter()
                .any(|step| step.starts_with("SEARCH g USING INDEX games_event_idx")),
            "{indexed:?}"
        );
        assert!(
            !indexed.iter().any(|step| step.starts_with("SCAN g")),
            "{indexed:?}"
        );
        assert!(
            indexed
                .iter()
                .any(|step| step.contains("events_name_year_idx")),
            "{indexed:?}"
        );
        let full = plan(event_summaries::RowSource::FullScan);
        assert!(full.iter().any(|step| step == "SCAN Games"), "{full:?}");
        assert!(
            !full.iter().any(|step| step.contains("games_event_idx")),
            "{full:?}"
        );
    }

    #[test]
    fn the_partition_does_not_depend_on_input_order() {
        let dates = [
            "2023.11.01",
            "2024.??.??",
            "2024.11.01",
            "2024.11.??",
            "2020.??.??",
            "2021.02.??",
            "N/A",
        ];
        let expected = editions(&dates);
        let mut order: Vec<usize> = (0..dates.len()).collect();
        // Every rotation and its reverse.
        for _ in 0..dates.len() {
            order.rotate_left(1);
            for reversed in [false, true] {
                let mut permuted: Vec<&str> = order.iter().map(|index| dates[*index]).collect();
                if reversed {
                    permuted.reverse();
                }
                assert_eq!(editions(&permuted), expected, "{permuted:?}");
            }
        }
    }
}
