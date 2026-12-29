import type { PersonalPlanProposal, ProposedTrainingArea } from "@/bindings";
import { utf8ByteLength } from "./notebook";
import {
    TRAINING_MAX_AREAS,
    TRAINING_MAX_PLAN_GOAL_BYTES,
    TRAINING_MAX_PLAN_NOTE_BYTES,
    TRAINING_MAX_REVIEW_QUESTION_CHARS,
    TRAINING_MAX_REVIEW_QUESTIONS,
} from "./training";

/** The merged plan and whether merging cut any of its texts or left out an area or a question. */
export type MergedImportPlan = { proposal: PersonalPlanProposal; shortened: boolean };

/** `text` cut to at most `maxBytes` of UTF-8, between two characters; a cut sets `cut.shortened`. */
function cutBytes(text: string, maxBytes: number, cut: { shortened: boolean }): string {
    if (utf8ByteLength(text) <= maxBytes) return text;
    cut.shortened = true;
    let out = "";
    let bytes = 0;
    for (const char of text) {
        const size = utf8ByteLength(char);
        if (bytes + size > maxBytes) break;
        out += char;
        bytes += size;
    }
    return out.trimEnd();
}

function joined(texts: string[], maxBytes: number, cut: { shortened: boolean }): string {
    return cutBytes(
        texts
            .map((text) => text.trim())
            .filter((text) => text !== "")
            .join("\n\n"),
        maxBytes,
        cut,
    );
}

function unitedQuestions(lists: string[][], cut: { shortened: boolean }): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const question of lists.flat()) {
        const chars = Array.from(question.trim());
        if (chars.length > TRAINING_MAX_REVIEW_QUESTION_CHARS) cut.shortened = true;
        const kept = chars.slice(0, TRAINING_MAX_REVIEW_QUESTION_CHARS).join("");
        const key = kept.toLowerCase();
        if (kept === "" || seen.has(key)) continue;
        if (out.length === TRAINING_MAX_REVIEW_QUESTIONS) {
            cut.shortened = true;
            break;
        }
        seen.add(key);
        out.push(kept);
    }
    return out;
}

/**
 * The plans proposed from several parts of an import as one proposal (Coach 5a, I3): goals and
 * notes joined in order, areas united by name without regard to case with the first target given,
 * questions united in order, each cut at the bounds of step 2c, and whether any of that cut a text
 * or left out an area or a question.
 * `null` when there is no plan.
 */
export function mergeImportPlans(plans: PersonalPlanProposal[]): MergedImportPlan | null {
    if (plans.length === 0) return null;
    const cut = { shortened: false };
    const areas: ProposedTrainingArea[] = [];
    for (const area of plans.flatMap((plan) => plan.areas)) {
        const known = areas.find((other) => other.name.toLowerCase() === area.name.toLowerCase());
        if (known) {
            if (known.weeklyTargetMinutes === null && area.weeklyTargetMinutes !== null) {
                known.weeklyTargetMinutes = area.weeklyTargetMinutes;
            }
            if (known.activities.length === 0) known.activities = area.activities;
        } else if (areas.length < TRAINING_MAX_AREAS) {
            areas.push({ ...area });
        } else {
            cut.shortened = true;
        }
    }
    const proposal: PersonalPlanProposal = {
        goal: joined(
            plans.map((plan) => plan.goal),
            TRAINING_MAX_PLAN_GOAL_BYTES,
            cut,
        ),
        note: joined(
            plans.map((plan) => plan.note),
            TRAINING_MAX_PLAN_NOTE_BYTES,
            cut,
        ),
        areas,
        weeklyQuestions: unitedQuestions(
            plans.map((plan) => plan.weeklyQuestions),
            cut,
        ),
        monthlyQuestions: unitedQuestions(
            plans.map((plan) => plan.monthlyQuestions),
            cut,
        ),
    };
    return { proposal, shortened: cut.shortened };
}
