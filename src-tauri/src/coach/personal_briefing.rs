//! Native briefing builder for the personal Coach turn (C3).
//!
//! Reads the player's notebook and training records from [`NotebookStore`], formats each part
//! within its own byte bound inside its own data fence (whole items first, newest first, with a
//! line saying there is more to look up when cut), replaces any unreadable store part with one
//! line saying so, and propagates store cancellation as [`CoachError::Cancelled`].

use std::collections::HashMap;
use std::sync::Arc;

use chrono::{Datelike, Days, NaiveDate, Weekday};

use super::{
    error::CoachError,
    notebook::{
        truncate_chars, NotebookEntry, NotebookError, NotebookKindCounts, NotebookStore,
        TrainingMinutesSummary, TrainingMinutesSummaryQuery, TrainingPlan, TrainingPlanState,
        TrainingReview, TrainingReviewPeriodKind, TrainingSessionNote,
        TrainingSessionNoteListQuery, MAX_PAGE_LIMIT,
    },
    personal::PersonalGamesDigest,
    prompt,
};

/// Combined byte budget for parts 1 (date/language) and 7 (notebook counts): 0.5 KiB.
pub(crate) const MAX_META_AND_COUNTS_BYTES: usize = 512;
/// Byte budget for part 2 (non-archived Coach's notes): 8 KiB.
pub(crate) const MAX_COACH_NOTES_BYTES: usize = 8 * 1024;
/// Byte budget for part 3 (training plan): 4 KiB.
pub(crate) const MAX_PLAN_BYTES: usize = 4 * 1024;
/// Byte budget for part 4 (principles in focus): 3 KiB.
pub(crate) const MAX_FOCUS_PRINCIPLES_BYTES: usize = 3 * 1024;
/// Maximum characters of each focus principle's body included in part 4.
pub(crate) const MAX_FOCUS_PRINCIPLE_BODY_CHARS: usize = 500;
/// Byte budget for part 5 (this week and last week training): 2 KiB.
pub(crate) const MAX_TRAINING_WEEKS_BYTES: usize = 2 * 1024;
/// Maximum characters of a session note's text included in the briefing.
pub(crate) const MAX_BRIEFING_SESSION_NOTE_CHARS: usize = 200;
/// Maximum session notes fetched per week for the briefing.
pub(crate) const MAX_BRIEFING_SESSION_NOTES_PER_WEEK: u32 = 50;
/// Byte budget for each of the newest weekly and newest monthly review in part 6: 1.5 KiB each.
pub(crate) const MAX_SINGLE_REVIEW_BYTES: usize = 1536;
/// Byte budget for part 8 (games digest): 10 KiB.
pub(crate) const MAX_GAMES_DIGEST_BYTES: usize = 10 * 1024;
/// Total ceiling for the entire briefing including headings and fences: 32 KiB.
#[cfg(test)]
pub(crate) const MAX_BRIEFING_TOTAL_BYTES: usize = 32 * 1024;

const MORE_TO_LOOK_UP_LINE: &str = "(More items exist; look them up with the notebook tools.)";
const STORE_UNREADABLE_LINE: &str = "This part of the notebook could not be read.";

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

/// Joins formatted whole items (newest first) within `max_bytes` (measured after fence-defusing).
/// When an item does not fit, stops adding items and appends [`MORE_TO_LOOK_UP_LINE`].
/// If even the very first item exceeds `max_bytes`, truncates that single item and appends the
/// notice line.
fn pack_whole_items(tag: &str, items: &[String], max_bytes: usize) -> String {
    if items.is_empty() {
        return String::new();
    }
    let notice = format!("\n{MORE_TO_LOOK_UP_LINE}");
    let notice_len = defused_len(tag, &notice);
    let mut out = String::new();
    for (index, item) in items.iter().enumerate() {
        let candidate = if out.is_empty() {
            item.clone()
        } else {
            format!("{out}\n{item}")
        };
        let has_more = index + 1 < items.len();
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
                out = format!("{cut}{notice}");
            } else {
                out.push_str(&notice);
            }
            return out;
        }
    }
    out
}

/// Maps a `NotebookStore` read result: `Cancelled` ends the turn as `CoachError::Cancelled`;
/// any other store error becomes `Ok(None)` so the briefing writes an unreadable-part line.
fn handle_store_read<T>(
    part: &str,
    result: Result<T, NotebookError>,
) -> Result<Option<T>, CoachError> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(NotebookError::Cancelled) => Err(CoachError::Cancelled),
        Err(err) => {
            log::warn!("personal_coach: briefing read failed for {part} ({err:?})");
            Ok(None)
        }
    }
}

fn format_coach_note_item(entry: &NotebookEntry) -> String {
    let group_part = match &entry.group {
        Some(group) if !group.is_empty() => format!(" [group: {group}]"),
        _ => String::new(),
    };
    if entry.body.trim().is_empty() {
        format!("- [{}] {}{}", entry.id, entry.title, group_part)
    } else {
        format!(
            "- [{}] {}{}: {}",
            entry.id,
            entry.title,
            group_part,
            entry.body.trim()
        )
    }
}

fn format_focus_principle_item(entry: &NotebookEntry) -> String {
    let body = truncate_chars(entry.body.trim(), MAX_FOCUS_PRINCIPLE_BODY_CHARS);
    if body.is_empty() {
        format!("- [{}] {}", entry.id, entry.title)
    } else {
        format!("- [{}] {}: {}", entry.id, entry.title, body)
    }
}

fn format_training_plan(plan: &TrainingPlan) -> String {
    let mut lines = Vec::new();
    if !plan.goal.trim().is_empty() {
        lines.push(format!("Goal: {}", plan.goal.trim()));
    }
    if !plan.note.trim().is_empty() {
        lines.push(format!("Note: {}", plan.note.trim()));
    }
    lines.push(format!(
        "First weekday of week: {}",
        first_weekday_name(plan.first_weekday)
    ));
    if !plan.areas.is_empty() {
        lines.push("Areas:".to_owned());
        for area in &plan.areas {
            match area.weekly_target_minutes {
                Some(mins) => lines.push(format!("- {}: {} min/week", area.name, mins)),
                None => lines.push(format!("- {}: no weekly target", area.name)),
            }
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
    lines.join("\n")
}

fn format_week_section(
    heading: &str,
    start: NaiveDate,
    end: NaiveDate,
    summary: &TrainingMinutesSummary,
    sessions: &[TrainingSessionNote],
    plan: Option<&TrainingPlan>,
) -> Vec<String> {
    let mut items = Vec::new();
    let targets: HashMap<&str, (&str, Option<u32>)> = plan
        .map(|p| {
            p.areas
                .iter()
                .map(|a| (a.id.as_str(), (a.name.as_str(), a.weekly_target_minutes)))
                .collect()
        })
        .unwrap_or_default();

    let mut header = format!(
        "{heading} ({} to {}): {} min total across {} session(s).",
        format_date(start),
        format_date(end),
        summary.total_minutes,
        summary.session_count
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
    items.push(header);

    for session in sessions {
        let area_label = match session.area_id.as_deref() {
            Some(id) => targets
                .get(id)
                .map(|(name, _)| (*name).to_owned())
                .unwrap_or_else(|| format!("area {id}")),
            None => "no area".to_owned(),
        };
        items.push(format_session_note_line(
            session,
            &area_label,
            MAX_BRIEFING_SESSION_NOTE_CHARS,
        ));
    }
    items
}

/// Formats one training session note line, shared by the briefing and `training_log` tool.
pub(crate) fn format_session_note_line(
    session: &TrainingSessionNote,
    area_label: &str,
    max_chars: usize,
) -> String {
    let text = truncate_chars(session.text.trim(), max_chars);
    if text.is_empty() {
        format!(
            "- {} ({} min, {})",
            session.date, session.minutes, area_label
        )
    } else {
        format!(
            "- {} ({} min, {}): {}",
            session.date, session.minutes, area_label, text
        )
    }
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
        lines.push(format!("A: {}", qa.answer.trim()));
    }
    if !review.ratings.is_empty() {
        let ratings: Vec<String> = review
            .ratings
            .iter()
            .map(|r| format!("{}: {}", r.label, r.value))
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

/// Builds the complete native briefing for one personal turn (C3).
///
/// Parts and bounds (sum = 30.5 KiB, plus headings/fences <= 1.5 KiB -> <= 32 KiB total):
/// 1. Today's date, weekday, interface language + 7. Notebook counts (<= 0.5 KiB combined)
/// 2. Non-archived Coach's notes, newest first (<= 8 KiB)
/// 3. Training plan (<= 4 KiB)
/// 4. Principles in focus with identifiers (<= 3 KiB)
/// 5. Training of this week and last week (<= 2 KiB)
/// 6. Newest weekly review (<= 1.5 KiB) and newest monthly review (<= 1.5 KiB)
/// 8. Games digest (<= 10 KiB)
pub(crate) async fn build_briefing(
    notebook: &Arc<NotebookStore>,
    today: NaiveDate,
    language: &str,
    digest: &PersonalGamesDigest,
) -> Result<String, CoachError> {
    // Read all needed parts from the notebook store. A cancelled read ends the turn as Cancelled;
    // any other store failure replaces only that part with an unreadable-part line.
    let counts: Option<NotebookKindCounts> =
        handle_store_read("counts", notebook.count_all_kinds().await)?;
    let coach_notes: Option<Vec<NotebookEntry>> = handle_store_read(
        "coach_notes",
        notebook.list_coach_notes_by_recency(MAX_PAGE_LIMIT).await,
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

    let mut sections = Vec::with_capacity(8);

    // Part 1 + Part 7 (<= 0.5 KiB combined).
    let counts_line = match counts {
        Some(c) => format!(
            "Notebook counts: {} principles, {} lessons, {} notes, {} Coach's notes, {} game notes.",
            c.principles, c.lessons, c.notes, c.coach_notes, c.game_notes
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
    sections.push(truncate_for_fence(
        None,
        &meta,
        MAX_META_AND_COUNTS_BYTES,
        "…",
    ));

    // Part 2: Coach's notes (<= 8 KiB).
    let coach_notes_section = match coach_notes {
        None => format!("Coach's notes:\n{STORE_UNREADABLE_LINE}"),
        Some(entries) if entries.is_empty() => "Coach's notes:\nNone yet.".to_owned(),
        Some(entries) => {
            let formatted: Vec<String> = entries.iter().map(format_coach_note_item).collect();
            let packed = pack_whole_items("coach_notes", &formatted, MAX_COACH_NOTES_BYTES);
            format!("Coach's notes:\n{}", prompt::fenced("coach_notes", &packed))
        }
    };
    sections.push(coach_notes_section);

    // Part 3: Training plan (<= 4 KiB).
    let plan_section = match &plan_state {
        None => format!("Training plan:\n{STORE_UNREADABLE_LINE}"),
        Some(state) => match &state.plan {
            None => "Training plan:\nNo training plan saved.".to_owned(),
            Some(plan) => {
                let raw = format_training_plan(plan);
                let cut = truncate_for_fence(
                    Some("training_plan"),
                    &raw,
                    MAX_PLAN_BYTES,
                    &format!("\n{MORE_TO_LOOK_UP_LINE}"),
                );
                format!("Training plan:\n{}", prompt::fenced("training_plan", &cut))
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
            let packed =
                pack_whole_items("focus_principles", &formatted, MAX_FOCUS_PRINCIPLES_BYTES);
            format!(
                "Principles in focus:\n{}",
                prompt::fenced("focus_principles", &packed)
            )
        }
    };
    sections.push(focus_section);

    // Part 5: Training of this week and last week (<= 2 KiB).
    let training_weeks_section = match (this_summary, this_sessions, prev_summary, prev_sessions) {
        (Some(ts), Some(tn), Some(ps), Some(pn)) => {
            let plan_ref = plan_state.as_ref().and_then(|s| s.plan.as_ref());
            let mut items =
                format_week_section("This week", this_start, this_end, &ts, &tn.notes, plan_ref);
            items.extend(format_week_section(
                "Last week",
                prev_start,
                prev_end,
                &ps,
                &pn.notes,
                plan_ref,
            ));
            let packed = pack_whole_items("training_weeks", &items, MAX_TRAINING_WEEKS_BYTES);
            format!(
                "Recent training:\n{}",
                prompt::fenced("training_weeks", &packed)
            )
        }
        _ => format!("Recent training:\n{STORE_UNREADABLE_LINE}"),
    };
    sections.push(training_weeks_section);

    // Part 6: Newest weekly and newest monthly review (<= 1.5 KiB each).
    sections.push(format_review_section(
        "Newest weekly review",
        "weekly_review",
        newest_weekly,
    ));
    sections.push(format_review_section(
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
    };
    sections.push(digest_section);

    Ok(sections.join("\n\n"))
}
