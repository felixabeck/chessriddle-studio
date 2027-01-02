//! Native briefing builder for the personal Coach turn (C3).
//!
//! Reads the player's notebook and training records from [`NotebookStore`], formats each part
//! within its own byte bound inside its own data fence (whole items first, in each part's order,
//! with a line saying there is more to look up when cut), replaces any unreadable store part with one
//! line saying so, and propagates store cancellation as [`CoachError::Cancelled`].

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use chrono::{Datelike, Days, NaiveDate, Weekday};

use super::{
    error::CoachError,
    material_file::{MaterialFileInfo, MaterialFileStore},
    notebook::{
        all_materials_with_files,
        calendar::{format_occurrence_lines, format_task_line, CalendarRange, CalendarRangeQuery},
        profile::ProfileField,
        truncate_chars, MaterialTime, MaterialTotals, NotebookEntry, NotebookEntryKind,
        NotebookEntryWriter, NotebookError, NotebookKindCounts, NotebookMapGroup, NotebookStore,
        PlayerProfile, TrainingMaterial, TrainingMaterialListResult, TrainingMaterialStatus,
        TrainingMinutesSummary, TrainingMinutesSummaryQuery, TrainingPlan, TrainingPlanState,
        TrainingReview, TrainingReviewPeriodKind, TrainingSessionNote,
        TrainingSessionNoteListQuery, TrainingSessionNoteListResult, MAX_PAGE_LIMIT,
    },
    personal::PersonalGamesDigest,
    prompt,
};

/// Combined byte budget for parts 1 (date/language) and 7 (notebook counts): 0.5 KiB.
pub(crate) const MAX_META_AND_COUNTS_BYTES: usize = 512;
/// The most the player's profile takes, the briefing's first part (step 18, A; first since step 21,
/// when the background became a line after it): six fields of 600 characters at four bytes each,
/// with their labels. No budget to cut to: `update_profile` replaces a whole field, so the Coach
/// always sees all of each (f-20261224-100).
#[cfg(test)]
pub(crate) const MAX_PROFILE_BYTES: usize = 15 * 1024;
/// Byte budget for the notebook map (step 21, B): 2 KiB.
pub(crate) const MAX_NOTEBOOK_MAP_BYTES: usize = 2 * 1024;
/// Byte budget for the procedures index (title and when-to-use, newest change first).
pub(crate) const MAX_PROCEDURES_INDEX_BYTES: usize = 2 * 1024;
/// Bytes of a map line kept free for its tail: the cut ", n more groups with m" and the closing
/// full stop (the "; without group: n" part is counted where it is built).
const MAP_LINE_TAIL_BYTES: usize = 48;
/// Days of logged training the activity part sums up beside this week and last week (step 18, A).
pub(crate) const ACTUAL_TRAINING_DAYS: u64 = 28;
/// Byte budget for part 2 (non-archived Coach's notes): 16 KiB since step 21 (8 KiB before), the
/// room the chess background left when it became a look-up. The write budget is the same number,
/// counted with [`coach_note_bytes`].
pub(crate) const MAX_COACH_NOTES_BYTES: usize = 16 * 1024;
/// Byte budget for part 3 (training plan): 4 KiB.
pub(crate) const MAX_PLAN_BYTES: usize = 4 * 1024;
/// Byte budget for part 4 (principles in focus): 3 KiB.
pub(crate) const MAX_FOCUS_PRINCIPLES_BYTES: usize = 3 * 1024;
/// Maximum characters of each focus principle's body included in part 4.
pub(crate) const MAX_FOCUS_PRINCIPLE_BODY_CHARS: usize = 500;
/// Byte budget for part 5 (this week and last week training): 2 KiB.
pub(crate) const MAX_TRAINING_WEEKS_BYTES: usize = 2 * 1024;
/// Most bytes one week's line of part 5 takes, so both weeks' totals always have room before the
/// sessions, also with twelve areas of long names.
const MAX_WEEK_LINE_BYTES: usize = 768;
/// Most bytes one week's line of planned minutes per area takes in the calendar part.
const MAX_PLANNED_WEEK_BYTES: usize = 512;
/// Heads the sessions of both weeks in part 5.
const RECENT_SESSIONS_HEADING: &str = "Sessions of both weeks, newest first:";
/// Part 5's look-up line, naming the `training_log` tool.
pub(crate) const MORE_SESSIONS_LINE: &str =
    "(More sessions exist; read any period with the training_log tool.)";
/// The plan's look-up line, naming the tool that reads it whole.
pub(crate) const MORE_PLAN_LINE: &str =
    "(The plan is cut here; read all of it with read_training_plan.)";
/// Maximum characters of a session note's text included in the briefing.
pub(crate) const MAX_BRIEFING_SESSION_NOTE_CHARS: usize = 200;
/// Maximum session notes fetched per week for the briefing.
pub(crate) const MAX_BRIEFING_SESSION_NOTES_PER_WEEK: u32 = 50;
/// Days before today the calendar part shows dates from (step 20).
pub(crate) const CALENDAR_PAST_DAYS: u64 = 7;
/// Days after today the calendar part shows dates to: eight weeks (step 20).
pub(crate) const CALENDAR_AHEAD_DAYS: u64 = 56;
/// Byte budget for the calendar part's dates: 2 KiB.
pub(crate) const MAX_CALENDAR_DATES_BYTES: usize = 2 * 1024;
/// Byte budget for the calendar part's tasks of this week and next week: 3 KiB.
pub(crate) const MAX_CALENDAR_TASKS_BYTES: usize = 3 * 1024;
/// Maximum characters of a task's comment in the calendar part.
pub(crate) const MAX_BRIEFING_TASK_COMMENT_CHARS: usize = 200;
/// The calendar part's look-up line, naming the `training_log` tool.
pub(crate) const MORE_CALENDAR_LINE: &str =
    "(More exist; read any period with the training_log tool.)";
/// Byte budget for each of the newest weekly and newest monthly review in part 6: 1.5 KiB each.
pub(crate) const MAX_SINGLE_REVIEW_BYTES: usize = 1536;
/// Byte budget for part 8 (games digest): 10 KiB.
pub(crate) const MAX_GAMES_DIGEST_BYTES: usize = 10 * 1024;
/// Byte budget for the games packet of a pattern review, in place of part 8 (step 4, K5): 16 KiB.
pub(crate) const MAX_GAMES_PACKET_BYTES: usize = 16 * 1024;
/// Byte budget for the training materials part (in the stable part), its counts line included: 3 KiB.
pub(crate) const MAX_MATERIALS_BYTES: usize = 3 * 1024;
/// Most bytes the counts per source and series take of the materials part, so the active materials
/// before them never push them out and they leave room for the other lines.
const MAX_MATERIAL_GROUPS_BYTES: usize = 1024;
/// The least room worth starting the lines of the ungrouped materials in.
const MIN_LOOSE_MATERIALS_BYTES: usize = 256;
const MATERIAL_GROUPS_HEADING: &str = "Not active, by source and series:";
const MORE_MATERIAL_GROUPS_LINE: &str =
    "(More groups exist; look them up with the materials tool.)";
/// Maximum characters of a material's note in the briefing's materials part.
pub(crate) const MAX_BRIEFING_MATERIAL_NOTE_CHARS: usize = 160;
/// Maximum characters of a material's title in a session note line.
pub(crate) const MAX_SESSION_MATERIAL_TITLE_CHARS: usize = 80;
/// Total ceiling for the entire briefing including headings and fences: 67 KiB (35 KiB before the
/// profile of step 18, 39 KiB before the background of step 19, 79 KiB before the calendar of
/// step 20, 84 KiB before step 21 replaced the 40 KiB background by one line and added 8 KiB of
/// Coach's notes and the 2 KiB map, 54 KiB before the 2 KiB procedures index, 56 KiB while the
/// profile was cut to 4 KiB).
#[cfg(test)]
pub(crate) const MAX_BRIEFING_TOTAL_BYTES: usize = 27 * 1024
    + MAX_PROFILE_BYTES
    + MAX_COACH_NOTES_BYTES
    + MAX_CALENDAR_DATES_BYTES
    + MAX_CALENDAR_TASKS_BYTES
    + MAX_NOTEBOOK_MAP_BYTES
    + MAX_PROCEDURES_INDEX_BYTES;
/// The same ceiling with the games packet in place of the digest: 6 KiB more (step 4, K5).
#[cfg(test)]
pub(crate) const MAX_BRIEFING_WITH_PACKET_BYTES: usize =
    MAX_BRIEFING_TOTAL_BYTES + MAX_GAMES_PACKET_BYTES - MAX_GAMES_DIGEST_BYTES;

pub(crate) const MORE_TO_LOOK_UP_LINE: &str =
    "(More items exist; look them up with the notebook tools.)";
/// The procedures index look-up line, naming the tools that read a cut procedure.
pub(crate) const MORE_PROCEDURES_LINE: &str =
    "(More procedures exist; look them up with search_notebook or read_notebook.)";
/// The materials part's look-up line, naming the `materials` tool.
pub(crate) const MORE_MATERIALS_LINE: &str =
    "(More materials exist; look them up with the materials tool.)";
const MATERIALS_TAG: &str = "training_materials";
const COACH_NOTES_TAG: &str = "coach_notes";
const TRAINING_WEEKS_TAG: &str = "training_weeks";
pub(crate) const PLAN_TAG: &str = "training_plan";
pub(crate) const STORE_UNREADABLE_LINE: &str = "This part of the notebook could not be read.";
/// Ends the materials part and the `materials` tool's result when the files attached to materials
/// cannot be read, so a missing `file` mark is not taken as "no file attached" (F8).
pub(crate) const ATTACHED_FILES_UNREADABLE_LINE: &str = "Attached files cannot be read right now.";

fn weekday_from_number(first_weekday: u8) -> Weekday {
    match first_weekday {
        1 => Weekday::Mon,
        2 => Weekday::Tue,
        3 => Weekday::Wed,
        4 => Weekday::Thu,
        5 => Weekday::Fri,
        6 => Weekday::Sat,
        7 => Weekday::Sun,
        _ => Weekday::Mon,
    }
}

/// Computes the inclusive `[start, end]` calendar dates of the week containing `today` and the
/// immediately preceding week, starting on `first_weekday` (`1 = Monday ..= 7 = Sunday`).
pub(crate) fn current_and_previous_week_bounds(
    today: NaiveDate,
    first_weekday: u8,
) -> ((NaiveDate, NaiveDate), (NaiveDate, NaiveDate)) {
    let start_wd = weekday_from_number(first_weekday);
    let today_num = today.weekday().num_days_from_monday() as i64;
    let start_num = start_wd.num_days_from_monday() as i64;
    let offset = (today_num - start_num).rem_euclid(7) as u64;
    let this_start = today.checked_sub_days(Days::new(offset)).unwrap_or(today);
    let this_end = this_start
        .checked_add_days(Days::new(6))
        .unwrap_or(this_start);
    let prev_start = this_start
        .checked_sub_days(Days::new(7))
        .unwrap_or(this_start);
    let prev_end = this_start
        .checked_sub_days(Days::new(1))
        .unwrap_or(this_start);
    ((this_start, this_end), (prev_start, prev_end))
}

fn weekday_name(weekday: Weekday) -> &'static str {
    match weekday {
        Weekday::Mon => "Monday",
        Weekday::Tue => "Tuesday",
        Weekday::Wed => "Wednesday",
        Weekday::Thu => "Thursday",
        Weekday::Fri => "Friday",
        Weekday::Sat => "Saturday",
        Weekday::Sun => "Sunday",
    }
}

fn first_weekday_name(first_weekday: u8) -> &'static str {
    weekday_name(weekday_from_number(first_weekday))
}

fn format_date(date: NaiveDate) -> String {
    date.format("%Y-%m-%d").to_string()
}

/// Defuses closing fence tags inside `text` the same way `prompt::fenced` does, so byte budgets
/// measured before fencing stay exact after fencing.
pub(crate) fn defused_len(tag: &str, text: &str) -> usize {
    let closing = format!("</{tag}>");
    let count = text.matches(&closing).count();
    text.len() + count
}

/// Truncates `text` to fit within `max_bytes` on a UTF-8 char boundary.
/// When `tag` is `Some`, lengths are measured after `prompt::fenced` closing-tag defusing;
/// when `None`, raw UTF-8 byte lengths are used. If truncated, appends `suffix` (fitting within
/// `max_bytes`).
pub(crate) fn truncate_for_fence(
    tag: Option<&str>,
    text: &str,
    max_bytes: usize,
    suffix: &str,
) -> String {
    let measure = |s: &str| match tag {
        Some(tag) => defused_len(tag, s),
        None => s.len(),
    };
    if measure(text) <= max_bytes {
        return text.to_owned();
    }
    let suffix_budget = measure(suffix);
    if suffix_budget >= max_bytes {
        return String::new();
    }
    let body_budget = max_bytes - suffix_budget;
    let mut end = 0usize;
    for (idx, ch) in text.char_indices() {
        let next = idx + ch.len_utf8();
        if measure(&text[..next]) > body_budget {
            break;
        }
        end = next;
    }
    let trimmed = text[..end].trim_end();
    format!("{trimmed}{suffix}")
}

/// Joins formatted whole items, in the caller's order, within `max_bytes` (measured after
/// fence-defusing). When an item does not fit, stops adding items and appends `notice_line` (the
/// part's look-up line, such as [`MORE_TO_LOOK_UP_LINE`]) on its own line. With
/// `more_beyond_items` (more items exist than the caller passed), the notice line is always
/// appended and its bytes are reserved for every item. If even the very first item exceeds
/// `max_bytes`, truncates that single item and appends the notice line.
fn pack_whole_items(
    tag: &str,
    items: &[String],
    max_bytes: usize,
    notice_line: &str,
    more_beyond_items: bool,
) -> String {
    pack_counted_items(tag, items, max_bytes, notice_line, more_beyond_items).0
}

/// [`pack_whole_items`] with the number of items it holds; a single item cut to fit counts.
pub(crate) fn pack_counted_items(
    tag: &str,
    items: &[String],
    max_bytes: usize,
    notice_line: &str,
    more_beyond_items: bool,
) -> (String, usize) {
    if items.is_empty() {
        let text = if more_beyond_items { notice_line } else { "" };
        return (text.to_owned(), 0);
    }
    // Items that fit together need no room for the look-up line.
    if !more_beyond_items {
        let all = items.join("\n");
        if defused_len(tag, &all) <= max_bytes {
            return (all, items.len());
        }
    }
    let notice = format!("\n{notice_line}");
    let notice_len = defused_len(tag, &notice);
    let mut out = String::new();
    for (index, item) in items.iter().enumerate() {
        let candidate = if out.is_empty() {
            item.clone()
        } else {
            format!("{out}\n{item}")
        };
        let has_more = more_beyond_items || index + 1 < items.len();
        let needed = if has_more {
            defused_len(tag, &candidate) + notice_len
        } else {
            defused_len(tag, &candidate)
        };
        if needed <= max_bytes {
            out = candidate;
        } else {
            if out.is_empty() {
                let single_budget = max_bytes.saturating_sub(notice_len);
                let cut = truncate_for_fence(Some(tag), item, single_budget, "…");
                return (format!("{cut}{notice}"), 1);
            }
            out.push_str(&notice);
            return (out, index);
        }
    }
    if more_beyond_items {
        out.push_str(&notice);
    }
    (out, items.len())
}

/// Maps a `NotebookStore` read result: `Cancelled` ends the turn as `CoachError::Cancelled`;
/// any other store error is logged and becomes `Ok(None)`, so the caller says that the part could
/// not be read.
pub(crate) fn handle_store_read<T>(
    part: &str,
    result: Result<T, NotebookError>,
) -> Result<Option<T>, CoachError> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(NotebookError::Cancelled) => Err(CoachError::Cancelled),
        Err(err) => {
            log::warn!("personal_coach: notebook read failed for {part} ({err:?})");
            Ok(None)
        }
    }
}

/// The player's chess background line (step 21, B): the background is a look-up, so the briefing
/// names only whether it exists, its length, its last change and the tool that reads it. Says the
/// profile could not be read when it could not (never that no background exists).
pub(crate) fn format_background_line(
    profile: Option<&PlayerProfile>,
    local_day: &dyn Fn(f64) -> Option<NaiveDate>,
) -> String {
    const HEADING: &str = "The player's chess background:";
    let Some(profile) = profile else {
        return format!("{HEADING} {STORE_UNREADABLE_LINE}");
    };
    match profile
        .fields
        .iter()
        .find(|value| value.field == ProfileField::Background)
    {
        None => format!("{HEADING} The player has not given their background yet."),
        Some(value) => {
            let changed = local_day(value.updated_at)
                .map(|date| format!(", last changed {date}"))
                .unwrap_or_default();
            format!(
                "{HEADING} saved, {} characters{changed}. Read it with read_background.",
                value.text.chars().count()
            )
        }
    }
}

/// The player's profile part (step 18, A): each short field with text, in field order, fenced as
/// data, after the date its newest field was updated (step 21, B). The background has its own
/// line.
fn format_profile_part(
    profile: Option<&PlayerProfile>,
    local_day: &dyn Fn(f64) -> Option<NaiveDate>,
) -> String {
    const HEADING: &str = "The player's profile, in their own words";
    let short = |profile: &PlayerProfile| {
        profile
            .fields
            .iter()
            .filter(|value| value.field != ProfileField::Background)
            .map(|value| format!("- {}: {}", value.field.label(), value.text.trim()))
            .collect::<Vec<String>>()
    };
    match profile {
        None => format!("{HEADING}:\n{STORE_UNREADABLE_LINE}"),
        Some(profile) if short(profile).is_empty() => {
            format!("{HEADING}:\nThe player has not described themselves yet.")
        }
        Some(profile) => {
            let newest = profile
                .fields
                .iter()
                .filter(|value| value.field != ProfileField::Background)
                .filter_map(|value| local_day(value.updated_at))
                .max()
                .map(|date| format!(" (updated {date})"))
                .unwrap_or_default();
            format!(
                "{HEADING}{newest}:\n{}",
                prompt::fenced("player_profile", &short(profile).join("\n"))
            )
        }
    }
}

/// The notebook map part (step 21, B): per kind of the player's entries, how many are active and
/// how they are grouped, largest group first, so the Coach knows where to look. Each kind's line
/// gets a third of the bound; the groups that do not fit are summed.
pub(crate) fn format_notebook_map_part(groups: Option<&[NotebookMapGroup]>) -> String {
    const HEADING: &str =
        "Notebook map (the player's active entries by kind and group; look them up with the notebook tools):";
    const TAG: &str = "notebook_map";
    let Some(groups) = groups else {
        return format!("{HEADING}\n{STORE_UNREADABLE_LINE}");
    };
    let kinds = [
        (NotebookEntryKind::Principle, "Principles"),
        (NotebookEntryKind::Lesson, "Lessons"),
        (NotebookEntryKind::Note, "Notes"),
    ];
    let line_bound = MAX_NOTEBOOK_MAP_BYTES / kinds.len();
    let named = |group: &NotebookMapGroup| -> Option<String> {
        group
            .group
            .as_deref()
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .map(str::to_owned)
    };
    let mut lines = Vec::new();
    for (kind, label) in kinds {
        let of_kind: Vec<&NotebookMapGroup> =
            groups.iter().filter(|group| group.kind == kind).collect();
        let total: u32 = of_kind.iter().map(|group| group.count).sum();
        if total == 0 {
            lines.push(format!("{label}: none."));
            continue;
        }
        let ungrouped: u32 = of_kind
            .iter()
            .filter(|group| named(group).is_none())
            .map(|group| group.count)
            .sum();
        let mut grouped: Vec<(String, u32)> = of_kind
            .iter()
            .filter_map(|group| named(group).map(|name| (name, group.count)))
            .collect();
        grouped.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        let without = if ungrouped > 0 {
            format!("; without group: {ungrouped}")
        } else {
            String::new()
        };
        let head = format!("{label}: {total}");
        let mut shown: Vec<String> = Vec::new();
        let mut more_groups = 0usize;
        let mut more_entries = 0u32;
        for (name, count) in &grouped {
            let item = format!("{name} {count}");
            let used =
                head.len() + without.len() + shown.iter().map(|s| s.len() + 2).sum::<usize>();
            if more_groups == 0 && used + item.len() + MAP_LINE_TAIL_BYTES <= line_bound {
                shown.push(item);
            } else {
                more_groups += 1;
                more_entries += count;
            }
        }
        let mut line = head;
        if !grouped.is_empty() {
            line.push_str(" — groups: ");
            line.push_str(&shown.join(", "));
            if more_groups > 0 {
                if !shown.is_empty() {
                    line.push_str(", ");
                }
                line.push_str(&format!("{more_groups} more groups with {more_entries}"));
            }
        }
        line.push_str(&without);
        line.push('.');
        lines.push(line);
    }
    let cut = truncate_for_fence(Some(TAG), &lines.join("\n"), MAX_NOTEBOOK_MAP_BYTES, "…");
    format!("{HEADING}\n{}", prompt::fenced(TAG, &cut))
}

/// The last four weeks' logged training against the plan's weekly targets (step 18, A).
fn format_actual_training_line(
    summary: &TrainingMinutesSummary,
    plan: Option<&TrainingPlan>,
) -> String {
    let planned: u32 = plan
        .map(|plan| {
            plan.areas
                .iter()
                .filter_map(|area| area.weekly_target_minutes)
                .sum()
        })
        .unwrap_or(0);
    let planned_part = if planned > 0 {
        format!(
            " The plan's weekly targets add up to {}.",
            format_minutes(planned)
        )
    } else {
        String::new()
    };
    format!(
        "Last {ACTUAL_TRAINING_DAYS} days: {} logged in {} sessions and {} ticked tasks.{planned_part}",
        format_minutes(summary.total_minutes),
        summary.session_count,
        summary.done_task_count
    )
}

fn format_minutes(minutes: u32) -> String {
    match (minutes / 60, minutes % 60) {
        (0, m) => format!("{m} min"),
        (h, 0) => format!("{h} h"),
        (h, m) => format!("{h} h {m} min"),
    }
}

fn format_procedure_index_item(entry: &NotebookEntry) -> String {
    let when = entry.when_to_use.as_deref().unwrap_or("");
    format!("- [{}] {} — {when}", entry.id, entry.title)
}

/// One Coach's note as the briefing carries it, with the date it was last updated (step 18, B), so
/// the Coach can judge what is stale.
fn format_coach_note_line(
    id: &str,
    title: &str,
    group: Option<&str>,
    body: &str,
    updated: Option<NaiveDate>,
) -> String {
    let group = group
        .map(str::trim)
        .filter(|group| !group.is_empty())
        .map(|group| format!(" [group: {group}]"))
        .unwrap_or_default();
    let updated = updated
        .map(|date| format!(" (updated {date})"))
        .unwrap_or_default();
    let head = format!("- [{id}] {}{group}{updated}", title.trim());
    match body.trim() {
        "" => head,
        body => format!("{head}: {body}"),
    }
}

/// The bytes a Coach's note takes in the briefing's notes part, its line break included. The write
/// budget counts with this, so every note it accepts is in every briefing. All dates are equally
/// long, so any date stands for the day of the write.
pub(crate) fn coach_note_bytes(id: &str, title: &str, group: Option<&str>, body: &str) -> usize {
    let line = format_coach_note_line(id, title, group, body, Some(NaiveDate::default()));
    defused_len(COACH_NOTES_TAG, &line) + 1
}

/// Marks what the Coach wrote in the lists it reads: that it may change on its own.
pub(crate) fn yours(coach_written: bool) -> &'static str {
    if coach_written {
        " (yours)"
    } else {
        ""
    }
}

fn format_focus_principle_item(entry: &NotebookEntry) -> String {
    let body = truncate_chars(entry.body.trim(), MAX_FOCUS_PRINCIPLE_BODY_CHARS);
    let mark = yours(entry.writer == NotebookEntryWriter::Coach);
    if body.is_empty() {
        format!("- [{}] {}{mark}", entry.id, entry.title)
    } else {
        format!("- [{}] {}{mark}: {}", entry.id, entry.title, body)
    }
}

/// The whole plan as text, shared by the briefing and the `read_training_plan` tool. The goal and
/// the note, the two long texts, come last, so a cut takes the end of the note before it takes any
/// area or review question.
pub(crate) fn format_training_plan(plan: &TrainingPlan) -> String {
    let mut lines = vec![format!(
        "First weekday of week: {}",
        first_weekday_name(plan.first_weekday)
    )];
    if !plan.areas.is_empty() {
        lines.push("Areas:".to_owned());
        for area in &plan.areas {
            let target = match area.weekly_target_minutes {
                Some(mins) => format!("{mins} min/week"),
                None => "no weekly target".to_owned(),
            };
            let logs: Vec<&str> = area.activities.iter().map(|one| one.key()).collect();
            let logs = if logs.is_empty() {
                String::new()
            } else {
                format!("; Studio logs here: {}", logs.join(", "))
            };
            lines.push(format!("- {}: {target}{logs}", area.name));
        }
    }
    if !plan.weekly_questions.is_empty() {
        lines.push("Weekly review questions:".to_owned());
        for q in &plan.weekly_questions {
            lines.push(format!("- {}", q.text));
        }
    }
    if !plan.monthly_questions.is_empty() {
        lines.push("Monthly review questions:".to_owned());
        for q in &plan.monthly_questions {
            lines.push(format!("- {}", q.text));
        }
    }
    if !plan.goal.trim().is_empty() {
        lines.push(format!("Goal: {}", plan.goal.trim()));
    }
    if !plan.note.trim().is_empty() {
        lines.push(format!("Note: {}", plan.note.trim()));
    }
    lines.join("\n")
}

/// One week's totals: minutes, sessions and ticked tasks, then the minutes per area beside the
/// plan's targets, within [`MAX_WEEK_LINE_BYTES`].
fn format_week_line(
    heading: &str,
    start: NaiveDate,
    end: NaiveDate,
    summary: &TrainingMinutesSummary,
    plan: Option<&TrainingPlan>,
) -> String {
    let targets: HashMap<&str, (&str, Option<u32>)> = plan
        .map(|p| {
            p.areas
                .iter()
                .map(|a| (a.id.as_str(), (a.name.as_str(), a.weekly_target_minutes)))
                .collect()
        })
        .unwrap_or_default();

    let mut header = format!(
        "{heading} ({} to {}): {} min logged across {} session(s) and {} ticked task(s).",
        format_date(start),
        format_date(end),
        summary.total_minutes,
        summary.session_count,
        summary.done_task_count
    );
    let mut area_parts = Vec::new();
    for entry in &summary.by_area {
        if let Some((name, target)) = targets.get(entry.area_id.as_str()) {
            match target {
                Some(t) => area_parts.push(format!("{name}: {}/{} min", entry.minutes, t)),
                None => area_parts.push(format!("{name}: {} min", entry.minutes)),
            }
        } else {
            area_parts.push(format!("area {}: {} min", entry.area_id, entry.minutes));
        }
    }
    // Also mention plan areas with 0 minutes logged.
    if let Some(p) = plan {
        for area in &p.areas {
            if !summary.by_area.iter().any(|e| e.area_id == area.id) {
                match area.weekly_target_minutes {
                    Some(t) => area_parts.push(format!("{}: 0/{} min", area.name, t)),
                    None => area_parts.push(format!("{}: 0 min", area.name)),
                }
            }
        }
    }
    if summary.without_area_minutes > 0 {
        area_parts.push(format!(
            "without area: {} min",
            summary.without_area_minutes
        ));
    }
    if !area_parts.is_empty() {
        header.push(' ');
        header.push_str(&area_parts.join("; "));
        header.push('.');
    }
    truncate_for_fence(Some(TRAINING_WEEKS_TAG), &header, MAX_WEEK_LINE_BYTES, "…")
}

/// Part 5's body: the four weeks' line and both weeks' totals, then the sessions of both weeks,
/// newest first, so a full part drops the oldest sessions and never a total.
fn format_training_weeks(
    totals: [String; 3],
    this_week: &TrainingSessionNoteListResult,
    last_week: &TrainingSessionNoteListResult,
) -> String {
    let mut items = Vec::from(totals);
    let shown = this_week.notes.len() + last_week.notes.len();
    if shown > 0 {
        items.push(RECENT_SESSIONS_HEADING.to_owned());
    }
    items.extend(
        this_week
            .notes
            .iter()
            .chain(&last_week.notes)
            .map(|session| {
                format_session_note_line(
                    session,
                    session.area_name.as_deref().unwrap_or("no area"),
                    MAX_BRIEFING_SESSION_NOTE_CHARS,
                )
            }),
    );
    pack_whole_items(
        TRAINING_WEEKS_TAG,
        &items,
        MAX_TRAINING_WEEKS_BYTES,
        MORE_SESSIONS_LINE,
        (this_week.total + last_week.total) as usize > shown,
    )
}

/// Formats one training session note line, shared by the briefing and `training_log` tool.
/// A note with a material names its title (cut to [`MAX_SESSION_MATERIAL_TITLE_CHARS`]) after
/// the area; a deleted material leaves no title and the line as without one. A note counting
/// toward a task names the task, and an entry Studio logged by itself says so with its trainer and
/// exercises (#21).
pub(crate) fn format_session_note_line(
    session: &TrainingSessionNote,
    area_label: &str,
    max_chars: usize,
) -> String {
    let text = truncate_chars(session.text.trim(), max_chars);
    let material = session
        .material_title
        .as_deref()
        .map(str::trim)
        .filter(|title| !title.is_empty())
        .map(|title| {
            format!(
                ", {}",
                truncate_chars(title, MAX_SESSION_MATERIAL_TITLE_CHARS)
            )
        })
        .unwrap_or_default();
    let task = session
        .task_title
        .as_deref()
        .map(str::trim)
        .filter(|title| !title.is_empty())
        .map(|title| {
            format!(
                ", for the task \"{}\"",
                truncate_chars(title, MAX_SESSION_MATERIAL_TITLE_CHARS)
            )
        })
        .unwrap_or_default();
    let source = crate::coach::notebook::auto_log::entry_source_text(session)
        .map(|source| format!(", {source}"))
        .unwrap_or_default();
    if text.is_empty() {
        format!(
            "- {} ({} min, {}{}{}{})",
            session.date, session.minutes, area_label, material, task, source
        )
    } else {
        format!(
            "- {} ({} min, {}{}{}{}): {}",
            session.date, session.minutes, area_label, material, task, source, text
        )
    }
}

/// "ChessMood › Endgames", or the one of source and series that is set; `None` without both.
fn material_group_label(material: &TrainingMaterial) -> Option<String> {
    match (material.source.as_deref(), material.series.as_deref()) {
        (None, None) => None,
        (Some(one), None) | (None, Some(one)) => Some(one.to_owned()),
        (Some(source), Some(series)) => Some(format!("{source} › {series}")),
    }
}

/// How many of `materials` have each status, such as "2 active, 16 library": the statuses that
/// occur, in the list's order.
fn status_counts<'a>(materials: impl Iterator<Item = &'a TrainingMaterial> + Clone) -> String {
    [
        Some(TrainingMaterialStatus::Active),
        None,
        Some(TrainingMaterialStatus::Library),
        Some(TrainingMaterialStatus::Completed),
    ]
    .into_iter()
    .filter_map(|status| {
        let count = materials.clone().filter(|m| m.status == status).count();
        let label = status.map_or("without a status", TrainingMaterialStatus::as_db);
        (count > 0).then(|| format!("{count} {label}"))
    })
    .collect::<Vec<_>>()
    .join(", ")
}

/// One line per source and series of `materials` (compared without regard to case) with the
/// number of its materials by status.
fn material_group_lines(materials: &[&TrainingMaterial]) -> Vec<String> {
    let mut groups: BTreeMap<(String, String), Vec<&TrainingMaterial>> = BTreeMap::new();
    for material in materials {
        let key = |name: &Option<String>| name.as_deref().unwrap_or_default().to_lowercase();
        groups
            .entry((key(&material.source), key(&material.series)))
            .or_default()
            .push(material);
    }
    groups
        .values()
        .filter_map(|group| {
            let label = material_group_label(group.first()?)?;
            let counts = status_counts(group.iter().copied());
            Some(format!("- {label}: {} ({counts})", group.len()))
        })
        .collect()
}

/// Formats one training material line, shared by the briefing's materials part and the
/// `materials` tool: identifier, title, kind and area, source and series when set, the status, the time logged
/// with it, `file: <n> parts` when a file is attached, and the note's first `note_chars`
/// characters. A material's location and its file's name are never part of the line (the location
/// may hold local paths or addresses with tokens).
pub(crate) fn format_material_line(
    material: &TrainingMaterial,
    area_name: Option<&str>,
    time: Option<&MaterialTime>,
    file: Option<&MaterialFileInfo>,
    note_chars: usize,
) -> String {
    let mut details: Vec<String> = Vec::new();
    let kind_and_area: Vec<&str> = [
        material.kind.as_deref().map(str::trim),
        area_name.map(str::trim),
    ]
    .into_iter()
    .flatten()
    .filter(|part| !part.is_empty())
    .collect();
    if !kind_and_area.is_empty() {
        details.push(kind_and_area.join(", "));
    }
    if let Some(group) = material_group_label(material) {
        details.push(group);
    }
    details.push(
        material
            .status
            .map_or("no status", TrainingMaterialStatus::as_db)
            .to_owned(),
    );
    details.push(match time {
        Some(time) => format!(
            "{} min in {} session{}, last {}",
            time.minutes,
            time.sessions,
            if time.sessions == 1 { "" } else { "s" },
            time.last_date
        ),
        None => "no time logged".to_owned(),
    });
    if let Some(file) = file {
        details.push(format!(
            "file: {} part{}",
            file.parts,
            if file.parts == 1 { "" } else { "s" }
        ));
    }
    let head = format!(
        "- [{}] {} ({})",
        material.id,
        material.title.trim(),
        details.join("; ")
    );
    let note = truncate_chars(material.note.trim(), note_chars);
    if note.is_empty() {
        head
    } else {
        format!("{head}: {note}")
    }
}

/// Formats one line per listed material (see [`format_material_line`]) with its area name from
/// the list's areas (an unknown area id is left out) and its time from `totals`; shared by the
/// briefing's materials part and the `materials` tool, which differ only in `note_chars`.
pub(crate) fn format_material_lines(
    list: &TrainingMaterialListResult,
    totals: &MaterialTotals,
    note_chars: usize,
) -> Vec<String> {
    let area_names: HashMap<&str, &str> = list
        .areas
        .iter()
        .map(|area| (area.id.as_str(), area.name.as_str()))
        .collect();
    let times: HashMap<&str, &MaterialTime> = totals
        .by_material
        .iter()
        .map(|time| (time.material_id.as_str(), time))
        .collect();
    let files: HashMap<&str, &MaterialFileInfo> = list
        .files
        .iter()
        .map(|file| (file.material_id.as_str(), file))
        .collect();
    list.materials
        .iter()
        .map(|material| {
            format_material_line(
                material,
                material
                    .area_id
                    .as_deref()
                    .and_then(|id| area_names.get(id).copied()),
                times.get(material.id.as_str()).copied(),
                files.get(material.id.as_str()).copied(),
                note_chars,
            )
        })
        .collect()
}

/// Formats the briefing's materials part from every material and the time logged with them, within
/// [`MAX_MATERIALS_BYTES`]: the counts by status, the active materials as whole lines, one line
/// with counts per source and series for the others, then the others that have neither as lines.
/// [`MORE_MATERIALS_LINE`] says that material lines were cut.
pub(crate) fn format_materials_part(
    list: &TrainingMaterialListResult,
    totals: &MaterialTotals,
) -> String {
    if list.materials.is_empty() {
        return "Training materials:\nNo materials listed.".to_owned();
    }
    let len = |text: &str| defused_len(MATERIALS_TAG, text) + 1;
    let mut body = format!(
        "{} materials ({}).",
        list.materials.len(),
        status_counts(list.materials.iter())
    );
    let mut left = MAX_MATERIALS_BYTES.saturating_sub(len(&body));
    // The line about unreadable files is kept within the part's bound.
    if list.files_unavailable {
        left = left.saturating_sub(len(ATTACHED_FILES_UNREADABLE_LINE));
    }

    let mut active = Vec::new();
    let mut loose = Vec::new();
    let mut grouped = Vec::new();
    let lines = format_material_lines(list, totals, MAX_BRIEFING_MATERIAL_NOTE_CHARS);
    for (material, line) in list.materials.iter().zip(lines) {
        if material.status == Some(TrainingMaterialStatus::Active) {
            active.push(line);
        } else if material_group_label(material).is_some() {
            grouped.push(material);
        } else {
            loose.push(line);
        }
    }

    let groups = (!grouped.is_empty()).then(|| {
        let packed = pack_whole_items(
            MATERIALS_TAG,
            &material_group_lines(&grouped),
            MAX_MATERIAL_GROUPS_BYTES,
            MORE_MATERIAL_GROUPS_LINE,
            false,
        );
        format!("{MATERIAL_GROUPS_HEADING}\n{packed}")
    });
    left = left.saturating_sub(groups.as_deref().map_or(0, len));

    let mut cut = false;
    if !active.is_empty() {
        let reserve = if loose.is_empty() {
            0
        } else {
            len(MORE_MATERIALS_LINE)
        };
        let (packed, shown) = pack_counted_items(
            MATERIALS_TAG,
            &active,
            left.saturating_sub(reserve + 1),
            MORE_MATERIALS_LINE,
            false,
        );
        // A single line cut to fit counts as shown and ends with the look-up line too.
        cut = shown < active.len() || packed.ends_with(MORE_MATERIALS_LINE);
        left = left.saturating_sub(len(&packed));
        body.push('\n');
        body.push_str(&packed);
    }
    if let Some(groups) = groups {
        body.push('\n');
        body.push_str(&groups);
    }
    // Cut active lines already end with the look-up line.
    if !loose.is_empty() && !cut {
        body.push('\n');
        if left < MIN_LOOSE_MATERIALS_BYTES {
            body.push_str(MORE_MATERIALS_LINE);
        } else {
            body.push_str(&pack_whole_items(
                MATERIALS_TAG,
                &loose,
                left - 1,
                MORE_MATERIALS_LINE,
                false,
            ));
        }
    }
    if list.files_unavailable {
        body.push('\n');
        body.push_str(ATTACHED_FILES_UNREADABLE_LINE);
    }
    format!(
        "Training materials:\n{}",
        prompt::fenced(MATERIALS_TAG, &body)
    )
}

/// The calendar part (step 20): the player's dates in `dates` and the tasks in `tasks`, each list
/// packed within its budget with a look-up line when cut.
/// The minutes this week's and next week's tasks plan per area of the plan, beside its weekly
/// target, so the Coach sees where its tasks leave the plan; empty without areas.
fn format_planned_weeks(
    range: &CalendarRange,
    this_start: NaiveDate,
    plan: &TrainingPlan,
) -> String {
    if plan.areas.is_empty() {
        return String::new();
    }
    let next_start = this_start
        .checked_add_days(chrono::Days::new(7))
        .unwrap_or(this_start);
    let next_end = next_start
        .checked_add_days(chrono::Days::new(7))
        .unwrap_or(next_start);
    [
        ("this", this_start, next_start),
        ("next", next_start, next_end),
    ]
    .into_iter()
    .map(|(week, start, end)| {
        let (start, end) = (format_date(start), format_date(end));
        let areas: Vec<String> = plan
            .areas
            .iter()
            .map(|area| {
                let planned: u32 = range
                    .tasks
                    .iter()
                    .filter(|task| task.date >= start && task.date < end)
                    .filter(|task| task.area_id.as_ref() == Some(&area.id))
                    .filter_map(|task| task.minutes)
                    .fold(0, u32::saturating_add);
                match area.weekly_target_minutes {
                    Some(target) => format!("{} {planned}/{target}", area.name),
                    None => format!("{} {planned}", area.name),
                }
            })
            .collect();
        let line = format!(
            "Planned by {week} week's tasks, in minutes beside the weekly target: {}.",
            areas.join("; ")
        );
        let line = truncate_for_fence(Some("calendar"), &line, MAX_PLANNED_WEEK_BYTES, "…");
        format!("{line}\n")
    })
    .collect()
}

fn format_calendar_part(
    range: &CalendarRange,
    today: NaiveDate,
    dates: (NaiveDate, NaiveDate),
    tasks: (NaiveDate, NaiveDate),
    plan: Option<&TrainingPlan>,
) -> String {
    // Newest past date first, then what is still to come, so a full budget drops the oldest past
    // dates and the farthest coming ones.
    let today = format_date(today);
    let (past, coming): (Vec<_>, Vec<_>) = range
        .occurrences
        .iter()
        .partition(|occurrence| occurrence.end_date < today);
    let date_lines = format_occurrence_lines(&range.events, past.into_iter().rev().chain(coming));
    let (task_start, task_end) = (format_date(tasks.0), format_date(tasks.1));
    let task_lines: Vec<String> = range
        .tasks
        .iter()
        .filter(|task| task.date >= task_start && task.date <= task_end)
        .map(|task| format_task_line(task, MAX_BRIEFING_TASK_COMMENT_CHARS))
        .collect();

    let dates_text = if date_lines.is_empty() {
        "No dates entered.".to_owned()
    } else {
        pack_whole_items(
            "calendar",
            &date_lines,
            MAX_CALENDAR_DATES_BYTES,
            MORE_CALENDAR_LINE,
            range.truncated,
        )
    };
    let tasks_text = if task_lines.is_empty() {
        "No tasks planned.".to_owned()
    } else {
        pack_whole_items(
            "calendar",
            &task_lines,
            MAX_CALENDAR_TASKS_BYTES,
            MORE_CALENDAR_LINE,
            false,
        )
    };
    let body = format!(
        "Dates from {} to {}:\n{dates_text}\n{}Tasks from {task_start} to {task_end} ([x] done):\n{tasks_text}",
        format_date(dates.0),
        format_date(dates.1),
        plan.map(|plan| format_planned_weeks(range, tasks.0, plan))
            .unwrap_or_default(),
    );
    format!("Calendar:\n{}", prompt::fenced("calendar", &body))
}

/// Output style for [`format_training_review`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ReviewFormat {
    /// Briefing section style: `"Period: <start> to <end>"` header, answers and ratings only.
    Briefing,
    /// `reviews` tool style: `"Review (<kind>) <start> to <end>:"` header, answers, ratings, and
    /// stored facts when present.
    Tool,
}

/// Formats one training review in either [`ReviewFormat::Briefing`] or [`ReviewFormat::Tool`]
/// form, shared by the briefing and the `reviews` tool.
pub(crate) fn format_training_review(review: &TrainingReview, format: ReviewFormat) -> String {
    let mut lines = Vec::new();
    match format {
        ReviewFormat::Tool => lines.push(format!(
            "Review ({}) {} to {}:",
            review.period_kind.as_db(),
            review.start_date,
            review.end_date
        )),
        ReviewFormat::Briefing => lines.push(format!(
            "Period: {} to {}",
            review.start_date, review.end_date
        )),
    }
    for qa in &review.answers {
        lines.push(format!("Q: {}", qa.question));
        // The answers the Coach saved stay apart from the player's own (area 3).
        let by = if qa.writer == NotebookEntryWriter::Coach {
            " (saved by you)"
        } else {
            ""
        };
        lines.push(format!("A{by}: {}", qa.answer.trim()));
    }
    if !review.ratings.is_empty() {
        let ratings: Vec<String> = review
            .ratings
            .iter()
            .map(|r| {
                let by = if r.writer == NotebookEntryWriter::Coach {
                    " (saved by you)"
                } else {
                    ""
                };
                format!("{}: {}{by}", r.label, r.value)
            })
            .collect();
        lines.push(format!("Ratings: {}", ratings.join(", ")));
    }
    if format == ReviewFormat::Tool {
        if let Some(facts) = &review.facts_json {
            if !facts.trim().is_empty() {
                lines.push(format!("Facts: {}", facts.trim()));
            }
        }
    }
    lines.join("\n")
}

fn format_review_section(heading: &str, tag: &str, reviews: Option<Vec<TrainingReview>>) -> String {
    match reviews {
        None => format!("{heading}:\n{STORE_UNREADABLE_LINE}"),
        Some(list) => match list.first() {
            None => format!("{heading}:\nNone."),
            Some(review) => {
                let raw = format_training_review(review, ReviewFormat::Briefing);
                let cut = truncate_for_fence(
                    Some(tag),
                    &raw,
                    MAX_SINGLE_REVIEW_BYTES,
                    &format!("\n{MORE_TO_LOOK_UP_LINE}"),
                );
                format!("{heading}:\n{}", prompt::fenced(tag, &cut))
            }
        },
    }
}

/// The briefing as one text, as the tests read it.
#[cfg(test)]
pub(crate) async fn build_briefing(
    notebook: &Arc<NotebookStore>,
    files: &MaterialFileStore,
    today: NaiveDate,
    language: &str,
    digest: &PersonalGamesDigest,
) -> Result<String, CoachError> {
    Ok(
        build_briefing_parts(notebook, files, today, language, digest)
            .await?
            .text(),
    )
}

/// The briefing in its three context blocks (step 7, S4; step 18, D): the stable part, the daily
/// activity, and the games section, which comes last.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct BriefingParts {
    /// What changes rarely: the profile, the Coach's notes, the plan, the principles in focus and
    /// the materials (step 18, D: first, for the provider's cache).
    pub head: String,
    /// What changes daily: the date and counts, recent training, the calendar, the newest reviews.
    pub activity: String,
    pub games: String,
}

impl BriefingParts {
    /// The briefing as one text, as the first message of a conversation carries it.
    #[cfg(test)]
    pub(crate) fn text(&self) -> String {
        format!("{}\n\n{}\n\n{}", self.head, self.activity, self.games)
    }

    /// The briefing with `blocks` (the overview and the databases since step 18) between its
    /// stable and daily parts, as the first message of a conversation carries it.
    #[cfg(test)]
    pub(crate) fn text_with_blocks(&self, blocks: &[String]) -> String {
        let mut parts = vec![self.head.clone()];
        parts.extend(blocks.iter().cloned());
        parts.push(self.activity.clone());
        parts.push(self.games.clone());
        parts.join("\n\n")
    }
}

/// Builds the complete native briefing for one personal turn (C3).
///
/// Parts and bounds (<= 67 KiB in all with headings and fences):
/// 0. The player's profile in their own words (never cut, <= 15 KiB, step 18) and one line on the chess
///    background, which `read_background` reads (step 21; the 40 KiB background of step 19 left)
/// 1. Today's date, weekday, interface language + 7. Notebook counts (<= 0.5 KiB combined)
/// 2. Non-archived Coach's notes, newest first (<= 16 KiB since step 21)
/// 3. Training plan (<= 4 KiB)
/// 4. Principles in focus with identifiers (<= 3 KiB)
/// 5. Training of this week and last week (<= 2 KiB)
/// 6. Newest weekly review (<= 1.5 KiB) and newest monthly review (<= 1.5 KiB)
/// 8. Games digest (<= 10 KiB)
/// 9. The calendar (step 20): dates from 7 days ago to 8 weeks ahead, newest past first
///    (<= 2 KiB), and the tasks of this week and next week (<= 3 KiB)
///
/// Step 3c adds the training materials part, with counts and the time logged per material
/// (<= 3 KiB); since step 18 it closes the stable part.
///
/// Step 21 adds the notebook map (kinds, groups and counts, <= 2 KiB) before the materials.
///
/// Returned in three parts (step 7, S4; step 18, D): the stable part (0, 2, 3, 4, the map and the
/// materials),
/// the activity (1 and 7, 5 with the last four weeks' total, 9, 6), and the games section (8).
pub(crate) async fn build_briefing_parts(
    notebook: &Arc<NotebookStore>,
    files: &MaterialFileStore,
    today: NaiveDate,
    language: &str,
    digest: &PersonalGamesDigest,
) -> Result<BriefingParts, CoachError> {
    // Read all needed parts from the notebook store. A cancelled read ends the turn as Cancelled;
    // any other store failure replaces only that part with an unreadable-part line.
    let profile: Option<PlayerProfile> =
        handle_store_read("profile", notebook.get_player_profile().await)?;
    let notebook_map: Option<Vec<NotebookMapGroup>> =
        handle_store_read("notebook_map", notebook.notebook_map().await)?;
    let counts: Option<NotebookKindCounts> =
        handle_store_read("counts", notebook.count_all_kinds().await)?;
    let coach_notes: Option<Vec<NotebookEntry>> = handle_store_read(
        "coach_notes",
        notebook.list_coach_notes_by_recency(MAX_PAGE_LIMIT).await,
    )?;
    let procedures: Option<Vec<NotebookEntry>> = handle_store_read(
        "procedures",
        notebook.list_procedures_by_recency(MAX_PAGE_LIMIT).await,
    )?;
    let plan_state: Option<TrainingPlanState> =
        handle_store_read("training_plan", notebook.get_training_plan().await)?;
    let focus_principles: Option<Vec<NotebookEntry>> =
        handle_store_read("focus_principles", notebook.list_focus_principles().await)?;

    let first_weekday = plan_state
        .as_ref()
        .and_then(|s| s.plan.as_ref())
        .map(|p| p.first_weekday)
        .unwrap_or(1);
    let ((this_start, this_end), (prev_start, prev_end)) =
        current_and_previous_week_bounds(today, first_weekday);

    let this_summary = handle_store_read(
        "this_week_minutes",
        notebook
            .training_minutes_summary(TrainingMinutesSummaryQuery {
                start_date: format_date(this_start),
                end_date: format_date(this_end),
            })
            .await,
    )?;
    let this_sessions = handle_store_read(
        "this_week_sessions",
        notebook
            .list_session_notes(TrainingSessionNoteListQuery {
                start_date: Some(format_date(this_start)),
                end_date: Some(format_date(this_end)),
                limit: MAX_BRIEFING_SESSION_NOTES_PER_WEEK,
                offset: 0,
            })
            .await,
    )?;
    let prev_summary = handle_store_read(
        "last_week_minutes",
        notebook
            .training_minutes_summary(TrainingMinutesSummaryQuery {
                start_date: format_date(prev_start),
                end_date: format_date(prev_end),
            })
            .await,
    )?;
    let prev_sessions = handle_store_read(
        "last_week_sessions",
        notebook
            .list_session_notes(TrainingSessionNoteListQuery {
                start_date: Some(format_date(prev_start)),
                end_date: Some(format_date(prev_end)),
                limit: MAX_BRIEFING_SESSION_NOTES_PER_WEEK,
                offset: 0,
            })
            .await,
    )?;

    let actual_start = today
        .checked_sub_days(chrono::Days::new(ACTUAL_TRAINING_DAYS - 1))
        .unwrap_or(today);
    let actual_summary = handle_store_read(
        "actual_training",
        notebook
            .training_minutes_summary(TrainingMinutesSummaryQuery {
                start_date: format_date(actual_start),
                end_date: format_date(today),
            })
            .await,
    )?;

    // Step 20: the dates from a week ago to eight weeks ahead, which hold this week and next week.
    let calendar_start = today
        .checked_sub_days(chrono::Days::new(CALENDAR_PAST_DAYS))
        .unwrap_or(today);
    let calendar_end = today
        .checked_add_days(chrono::Days::new(CALENDAR_AHEAD_DAYS))
        .unwrap_or(today);
    let calendar = handle_store_read(
        "calendar",
        notebook
            .list_calendar(CalendarRangeQuery {
                start_date: format_date(calendar_start),
                end_date: format_date(calendar_end),
            })
            .await,
    )?;
    let next_end = this_end
        .checked_add_days(chrono::Days::new(7))
        .unwrap_or(this_end);

    let newest_weekly = handle_store_read(
        "newest_weekly_review",
        notebook
            .list_training_reviews_by_kind(TrainingReviewPeriodKind::Week, 1)
            .await,
    )?;
    let newest_monthly = handle_store_read(
        "newest_monthly_review",
        notebook
            .list_training_reviews_by_kind(TrainingReviewPeriodKind::Month, 1)
            .await,
    )?;

    let materials =
        handle_store_read("materials", all_materials_with_files(notebook, files).await)?;
    let material_totals = handle_store_read("material_totals", notebook.material_totals().await)?;

    let mut sections = Vec::with_capacity(6);
    let mut activity = Vec::with_capacity(4);

    // The short fields of the profile (step 18, A; never cut), then one line on the chess
    // background, which is a look-up since step 21.
    // Store timestamps are dated by the player's local day, like `today` (f-20261211-06).
    let local_day = notebook.local_day();
    sections.push(format_profile_part(profile.as_ref(), local_day.as_ref()));
    sections.push(format_background_line(profile.as_ref(), local_day.as_ref()));

    // Part 1 + Part 7 (<= 0.5 KiB combined), in the activity part.
    let counts_line = match counts {
        Some(c) => format!(
            "Notebook counts: {} principles, {} lessons, {} notes, {} Coach's notes, {} game notes, {} procedures.",
            c.principles, c.lessons, c.notes, c.coach_notes, c.game_notes, c.procedures
        ),
        None => format!("Notebook counts: {STORE_UNREADABLE_LINE}"),
    };
    let meta = format!(
        "Today: {} ({}). Interface language: {}.\n{}",
        format_date(today),
        weekday_name(today.weekday()),
        language,
        counts_line
    );
    activity.push(truncate_for_fence(
        None,
        &meta,
        MAX_META_AND_COUNTS_BYTES,
        "…",
    ));

    // Part 2: Coach's notes (<= 16 KiB).
    let coach_notes_section = match coach_notes {
        None => format!("Coach's notes:\n{STORE_UNREADABLE_LINE}"),
        Some(entries) if entries.is_empty() => "Coach's notes:\nNone yet.".to_owned(),
        Some(entries) => {
            let formatted: Vec<String> = entries
                .iter()
                .map(|entry| {
                    format_coach_note_line(
                        &entry.id,
                        &entry.title,
                        entry.group.as_deref(),
                        &entry.body,
                        local_day(entry.updated_at),
                    )
                })
                .collect();
            let packed = pack_whole_items(
                COACH_NOTES_TAG,
                &formatted,
                MAX_COACH_NOTES_BYTES,
                MORE_TO_LOOK_UP_LINE,
                false,
            );
            format!(
                "Coach's notes:\n{}",
                prompt::fenced(COACH_NOTES_TAG, &packed)
            )
        }
    };
    sections.push(coach_notes_section);

    // Procedures index: title and when-to-use, newest change first (<= 2 KiB).
    let procedures_section = match procedures {
        None => format!("Procedures:\n{STORE_UNREADABLE_LINE}"),
        Some(entries) if entries.is_empty() => "Procedures:\nNone yet.".to_owned(),
        Some(entries) => {
            let formatted: Vec<String> = entries.iter().map(format_procedure_index_item).collect();
            let packed = pack_whole_items(
                "procedures",
                &formatted,
                MAX_PROCEDURES_INDEX_BYTES,
                MORE_PROCEDURES_LINE,
                false,
            );
            format!("Procedures:\n{}", prompt::fenced("procedures", &packed))
        }
    };
    sections.push(procedures_section);

    // Part 3: Training plan (<= 4 KiB).
    let plan_section = match &plan_state {
        None => format!("Training plan:\n{STORE_UNREADABLE_LINE}"),
        Some(state) => match &state.plan {
            None => "Training plan:\nNo training plan saved.".to_owned(),
            Some(plan) => {
                let raw = format_training_plan(plan);
                let cut = truncate_for_fence(
                    Some(PLAN_TAG),
                    &raw,
                    MAX_PLAN_BYTES,
                    &format!("\n{MORE_PLAN_LINE}"),
                );
                format!("Training plan:\n{}", prompt::fenced(PLAN_TAG, &cut))
            }
        },
    };
    sections.push(plan_section);

    // Part 4: Principles in focus (<= 3 KiB, with identifiers).
    let focus_section = match focus_principles {
        None => format!("Principles in focus:\n{STORE_UNREADABLE_LINE}"),
        Some(entries) if entries.is_empty() => "Principles in focus:\nNone.".to_owned(),
        Some(entries) => {
            let formatted: Vec<String> = entries.iter().map(format_focus_principle_item).collect();
            let packed = pack_whole_items(
                "focus_principles",
                &formatted,
                MAX_FOCUS_PRINCIPLES_BYTES,
                MORE_TO_LOOK_UP_LINE,
                false,
            );
            format!(
                "Principles in focus:\n{}",
                prompt::fenced("focus_principles", &packed)
            )
        }
    };
    sections.push(focus_section);

    // Part 5: Training of this week and last week (<= 2 KiB), with the last four weeks' total.
    let plan_ref = plan_state.as_ref().and_then(|s| s.plan.as_ref());
    let actual_line = match actual_summary.as_ref() {
        Some(summary) => format_actual_training_line(summary, plan_ref),
        None => format!("Last {ACTUAL_TRAINING_DAYS} days: {STORE_UNREADABLE_LINE}"),
    };
    let training_weeks_section = match (this_summary, this_sessions, prev_summary, prev_sessions) {
        (Some(ts), Some(tn), Some(ps), Some(pn)) => {
            let totals = [
                actual_line,
                format_week_line("This week", this_start, this_end, &ts, plan_ref),
                format_week_line("Last week", prev_start, prev_end, &ps, plan_ref),
            ];
            let packed = format_training_weeks(totals, &tn, &pn);
            format!(
                "Recent training:\n{}",
                prompt::fenced(TRAINING_WEEKS_TAG, &packed)
            )
        }
        _ => format!("Recent training:\n{STORE_UNREADABLE_LINE}"),
    };
    activity.push(training_weeks_section);

    // Step 20: the calendar (dates <= 2 KiB, tasks of this week and next week <= 3 KiB).
    activity.push(match calendar.as_ref() {
        Some(range) => format_calendar_part(
            range,
            today,
            (calendar_start, calendar_end),
            (this_start, next_end),
            plan_state.as_ref().and_then(|state| state.plan.as_ref()),
        ),
        None => format!("Calendar:\n{STORE_UNREADABLE_LINE}"),
    });

    // The notebook map (step 21, B; <= 2 KiB): where the player's entries are.
    sections.push(format_notebook_map_part(notebook_map.as_deref()));

    // Training materials, the stable part's last (<= 3 KiB); either read failing makes the part
    // unreadable.
    sections.push(match (materials, material_totals) {
        (Some(list), Some(totals)) => format_materials_part(&list, &totals),
        _ => format!("Training materials:\n{STORE_UNREADABLE_LINE}"),
    });

    // Part 6: Newest weekly and newest monthly review (<= 1.5 KiB each).
    activity.push(format_review_section(
        "Newest weekly review",
        "weekly_review",
        newest_weekly,
    ));
    activity.push(format_review_section(
        "Newest monthly review",
        "monthly_review",
        newest_monthly,
    ));

    // Part 8: Games digest (<= 10 KiB).
    let digest_section = match digest {
        PersonalGamesDigest::None => "Games digest:\nNo reviewed games yet.".to_owned(),
        PersonalGamesDigest::Unavailable => {
            "Games digest:\nGame data could not be read.".to_owned()
        }
        PersonalGamesDigest::Text { text } => {
            let cut = truncate_for_fence(
                Some("games_digest"),
                text.trim(),
                MAX_GAMES_DIGEST_BYTES,
                &format!("\n{MORE_TO_LOOK_UP_LINE}"),
            );
            format!("Games digest:\n{}", prompt::fenced("games_digest", &cut))
        }
        PersonalGamesDigest::Packet { text } => {
            let cut = truncate_for_fence(
                Some("games_packet"),
                text.trim(),
                MAX_GAMES_PACKET_BYTES,
                &format!("\n{MORE_TO_LOOK_UP_LINE}"),
            );
            format!(
                "Games of this pattern review:\n{}",
                prompt::fenced("games_packet", &cut)
            )
        }
    };
    Ok(BriefingParts {
        head: sections.join("\n\n"),
        activity: activity.join("\n\n"),
        games: digest_section,
    })
}

#[cfg(test)]
mod actual_training_tests {
    use super::*;
    use crate::coach::notebook::{calendar::TrainingTask, TrainingArea};

    fn area(name: &str, minutes: Option<u32>) -> TrainingArea {
        TrainingArea {
            id: name.into(),
            name: name.into(),
            weekly_target_minutes: minutes,
            activities: Vec::new(),
            sort_order: 0,
        }
    }

    #[test]
    fn the_planned_minutes_stand_beside_the_weekly_targets_for_this_and_the_next_week() {
        let task = |date: &str, area: &str, minutes: Option<u32>| TrainingTask {
            games: None,
            logged_games: 0,
            coach_written: false,
            id: date.into(),
            date: date.into(),
            title: "t".into(),
            minutes,
            area_id: Some(area.into()),
            area_name: Some(area.into()),
            material_id: None,
            material_title: None,
            done: false,
            comment: String::new(),
            series_id: None,
            activity: None,
            logged_minutes: None,
            done_minutes: None,
            created_at: 0.0,
            updated_at: 0.0,
        };
        let range = CalendarRange {
            occurrences: Vec::new(),
            events: Vec::new(),
            tasks: vec![
                task("2026-12-21", "Fix", Some(90)),
                task("2026-12-27", "Fix", Some(90)),
                task("2026-12-22", "Study", None),
                task("2026-12-28", "Study", Some(30)),
                task("2027-01-04", "Study", Some(60)),
            ],
            trained: Vec::new(),
            truncated: false,
        };
        let mut plan = TrainingPlan {
            goal: String::new(),
            note: String::new(),
            first_weekday: 1,
            areas: vec![area("Fix", Some(79)), area("Study", None)],
            weekly_questions: Vec::new(),
            monthly_questions: Vec::new(),
            created_at: 0.0,
            updated_at: 0.0,
        };
        let monday = NaiveDate::from_ymd_opt(2026, 12, 21).unwrap();
        assert_eq!(
            format_planned_weeks(&range, monday, &plan),
            "Planned by this week's tasks, in minutes beside the weekly target: Fix 180/79; Study 0.\n\
             Planned by next week's tasks, in minutes beside the weekly target: Fix 0/79; Study 30.\n"
        );
        plan.areas.clear();
        assert_eq!(format_planned_weeks(&range, monday, &plan), "");
    }

    #[test]
    fn the_four_weeks_line_sums_the_plans_weekly_targets_and_writes_hours() {
        let summary = TrainingMinutesSummary {
            by_area: Vec::new(),
            without_area_minutes: 0,
            total_minutes: 605,
            session_count: 9,
            done_task_count: 2,
        };
        let plan = TrainingPlan {
            goal: String::new(),
            note: String::new(),
            first_weekday: 1,
            areas: vec![
                area("Tactics", Some(120)),
                area("Openings", None),
                area("Endgames", Some(60)),
            ],
            weekly_questions: Vec::new(),
            monthly_questions: Vec::new(),
            created_at: 0.0,
            updated_at: 0.0,
        };
        assert_eq!(
            format_actual_training_line(&summary, Some(&plan)),
            "Last 28 days: 10 h 5 min logged in 9 sessions and 2 ticked tasks. The plan's weekly targets add up to 3 h."
        );
        assert_eq!(
            format_actual_training_line(&summary, None),
            "Last 28 days: 10 h 5 min logged in 9 sessions and 2 ticked tasks."
        );
        assert_eq!(format_minutes(45), "45 min");
        let day = |raw: &str| NaiveDate::parse_from_str(raw, "%Y-%m-%d").unwrap();
        assert_eq!(
            format_week_line(
                "This week",
                day("2026-12-14"),
                day("2026-12-20"),
                &summary,
                None,
            ),
            "This week (2026-12-14 to 2026-12-20): 605 min logged across 9 session(s) and 2 ticked task(s)."
        );
        assert_eq!(format_minutes(120), "2 h");
    }

    fn session(date: &str, text: &str) -> TrainingSessionNote {
        TrainingSessionNote {
            id: date.into(),
            date: date.into(),
            minutes: 30,
            area_id: Some("a-1".into()),
            area_name: Some("Tactics".into()),
            text: text.into(),
            material_id: None,
            material_title: None,
            source: None,
            solved_elsewhere: false,
            subject: None,
            exercises: None,
            task_id: None,
            task_title: None,
            coach_written: false,
            created_at: 0.0,
            updated_at: 0.0,
        }
    }

    fn sessions(notes: Vec<TrainingSessionNote>) -> TrainingSessionNoteListResult {
        TrainingSessionNoteListResult {
            total: notes.len() as u32,
            notes,
        }
    }

    /// f-20261224-68: a busy week never pushes out last week's totals; it drops the oldest sessions
    /// and names the tool that reads them.
    #[test]
    fn a_busy_week_keeps_every_total_and_drops_the_oldest_sessions() {
        let totals = || {
            [
                "Last 28 days".into(),
                "This week (".into(),
                "Last week (".into(),
            ]
        };
        let quiet = format_training_weeks(totals(), &sessions(vec![]), &sessions(vec![]));
        assert_eq!(quiet, "Last 28 days\nThis week (\nLast week (");

        let few = format_training_weeks(
            totals(),
            &sessions(vec![session("2026-12-22", "")]),
            &sessions(vec![session("2026-12-16", "Rooks")]),
        );
        assert_eq!(
            few,
            format!(
                "{quiet}\n{RECENT_SESSIONS_HEADING}\n- 2026-12-22 (30 min, Tactics)\n\
                 - 2026-12-16 (30 min, Tactics): Rooks"
            )
        );

        let busy = format_training_weeks(
            totals(),
            &sessions(
                (0..20)
                    .map(|i| session("2026-12-22", &format!("{i:02} {}", "s".repeat(150))))
                    .collect(),
            ),
            &sessions(vec![session("2026-12-16", "oldest")]),
        );
        assert!(busy.starts_with(&quiet), "{busy}");
        assert!(busy.contains(": 00 s"), "{busy}");
        assert!(!busy.contains("oldest"), "{busy}");
        assert!(busy.ends_with(MORE_SESSIONS_LINE), "{busy}");
        assert!(busy.len() <= MAX_TRAINING_WEEKS_BYTES);

        // Sessions beyond the page that was read are named too.
        let mut page = sessions(vec![session("2026-12-22", "")]);
        page.total = 51;
        let paged = format_training_weeks(totals(), &page, &sessions(vec![]));
        assert!(paged.ends_with(MORE_SESSIONS_LINE), "{paged}");
    }

    /// Items that fit are all shown, also when the look-up line would not fit beside them.
    #[test]
    fn items_that_fill_the_part_exactly_are_all_shown() {
        let items = ["first".to_owned(), "x".to_owned()];
        let bound = "first\nx".len();
        assert_eq!(
            pack_counted_items("t", &items, bound, MORE_TO_LOOK_UP_LINE, false),
            ("first\nx".to_owned(), 2)
        );
        let (_, shown) = pack_counted_items("t", &items, bound - 1, MORE_TO_LOOK_UP_LINE, false);
        assert!(shown < 2);
    }

    /// Twelve areas of the longest names leave room for both weeks' totals.
    #[test]
    fn a_week_line_is_bounded_with_its_totals_first() {
        let summary = TrainingMinutesSummary {
            by_area: Vec::new(),
            without_area_minutes: 0,
            total_minutes: 90,
            session_count: 3,
            done_task_count: 0,
        };
        let plan = TrainingPlan {
            goal: String::new(),
            note: String::new(),
            first_weekday: 1,
            areas: (0..12)
                .map(|i| area(&format!("{}{i:02}", "ü".repeat(62)), Some(60)))
                .collect(),
            weekly_questions: Vec::new(),
            monthly_questions: Vec::new(),
            created_at: 0.0,
            updated_at: 0.0,
        };
        let day = NaiveDate::from_ymd_opt(2026, 12, 21).unwrap();
        let line = format_week_line("This week", day, day, &summary, Some(&plan));
        assert!(line.contains("90 min logged across 3 session(s)"), "{line}");
        assert!(
            line.len() <= MAX_WEEK_LINE_BYTES && line.ends_with('…'),
            "{line}"
        );
    }

    fn group(kind: NotebookEntryKind, name: Option<&str>, count: u32) -> NotebookMapGroup {
        NotebookMapGroup {
            kind,
            group: name.map(str::to_owned),
            count,
        }
    }

    /// Step 21, B: the map names each kind's count and groups, largest first, sums the groups that
    /// do not fit its line, says when the notebook could not be read, and stays within its bound.
    #[test]
    fn the_notebook_map_orders_groups_sums_the_rest_and_keeps_its_bound() {
        let groups = vec![
            group(NotebookEntryKind::Principle, Some("Openings"), 2),
            group(NotebookEntryKind::Principle, Some("Endgames"), 5),
            group(NotebookEntryKind::Principle, None, 3),
            group(NotebookEntryKind::Note, Some("Tournament"), 1),
        ];
        let map = format_notebook_map_part(Some(&groups));
        assert!(
            map.contains("Principles: 10 — groups: Endgames 5, Openings 2; without group: 3.\nLessons: none.\nNotes: 1 — groups: Tournament 1."),
            "{map}"
        );
        assert!(format_notebook_map_part(None).ends_with(STORE_UNREADABLE_LINE));

        let many: Vec<NotebookMapGroup> = (0..400)
            .map(|i| {
                group(
                    NotebookEntryKind::Note,
                    Some(&format!("Group number {i:03}")),
                    1,
                )
            })
            .collect();
        let map = format_notebook_map_part(Some(&many));
        assert!(map.contains("more groups with"), "{map}");
        assert!(map.len() <= MAX_NOTEBOOK_MAP_BYTES + 200, "{}", map.len());
    }

    /// Step 21, B: the Coach's notes hold 16 KiB, the write budget the same constant.
    #[test]
    fn the_coach_notes_hold_sixteen_kib() {
        assert_eq!(MAX_COACH_NOTES_BYTES, 16 * 1024);
        assert_eq!(
            crate::coach::notebook_note_tools::MAX_COACH_NOTES_BUDGET_BYTES,
            MAX_COACH_NOTES_BYTES
        );
    }

    #[test]
    fn the_procedures_index_packs_newest_first_and_cuts_at_two_kib() {
        let first = NotebookEntry {
            id: "p-new".into(),
            kind: NotebookEntryKind::Procedure,
            writer: NotebookEntryWriter::Coach,
            title: "Newest".into(),
            body: "Body".into(),
            group: None,
            source: None,
            in_focus: false,
            archived: false,
            position_fen: None,
            orientation: None,
            line_san: Vec::new(),
            created_at: 2.0,
            updated_at: 2.0,
            picture_id: None,
            coach_changed: false,
            when_to_use: Some("When reviewing.".into()),
            source_id: None,
            content_id: None,
            row_number_hint: None,
            origin_label: None,
            origin_white: None,
        };
        assert_eq!(
            format_procedure_index_item(&first),
            "- [p-new] Newest — When reviewing."
        );

        let many: Vec<String> = (0..200)
            .map(|i| {
                format_procedure_index_item(&NotebookEntry {
                    id: format!("p-{i:03}"),
                    title: format!("Procedure {i:03}"),
                    when_to_use: Some("When this task comes up.".into()),
                    ..first.clone()
                })
            })
            .collect();
        let packed = pack_whole_items(
            "procedures",
            &many,
            MAX_PROCEDURES_INDEX_BYTES,
            MORE_PROCEDURES_LINE,
            false,
        );
        assert!(packed.contains("- [p-000] Procedure 000 — When this task comes up."));
        assert!(packed.contains(MORE_PROCEDURES_LINE));
        assert!(packed.len() <= MAX_PROCEDURES_INDEX_BYTES + MORE_PROCEDURES_LINE.len() + 8);
    }
}
