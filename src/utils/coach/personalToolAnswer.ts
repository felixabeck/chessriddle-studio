import type { PersonalToolOutcome } from "@/bindings";
import { warnSafely } from "@/platform/errors";
import { sanitizePageContextText } from "@/state/pageContext";

/** Most bytes of an answer; must match `MAX_TOOL_ANSWER_BYTES` in `personal_bridge.rs`. */
export const MAX_TOOL_ANSWER_BYTES = 24 * 1024;
/** Most bytes of an answer of help; must match `MAX_HELP_ANSWER_BYTES` in `personal_bridge.rs`. */
export const MAX_HELP_ANSWER_BYTES = 64 * 1024;
/** Room an answer keeps for the line saying it was cut. */
const CUT_NOTE_BYTES = 64;

const encoder = new TextEncoder();
/** The length of `text` in UTF-8, as native code counts it. */
export const bytes = (text: string) => encoder.encode(text).length;

/**
 * A name from the player's files as one line of text: control characters (which native code
 * refuses in the overview) become spaces, line ends included.
 */
export function clean(text: string): string {
    return sanitizePageContextText(text).replace(/\n/g, " ").trim();
}

/** Lines joined until `budget` bytes; `cut` when a line did not fit. */
function within(lines: readonly string[], budget: number): { text: string; cut: boolean } {
    const kept: string[] = [];
    let used = 0;
    for (const line of lines) {
        const size = bytes(line) + 1;
        if (used + size > budget) return { text: kept.join("\n"), cut: true };
        kept.push(line);
        used += size;
    }
    return { text: kept.join("\n"), cut: false };
}

/** The call could not be answered, for `code`. */
export function error(
    code: Extract<PersonalToolOutcome, { kind: "error" }>["code"],
): PersonalToolOutcome {
    return { kind: "error", code };
}

/** The whole lines of `text` within the native bound of an answer; a cut one says so. */
export function fittingText(text: string): string {
    const { text: shown, cut } = within(text.split("\n"), MAX_TOOL_ANSWER_BYTES - CUT_NOTE_BYTES);
    return cut ? `${shown}\n(cut to fit)` : shown;
}

/** An answer of whole lines within the native bound. */
export function ok(text: string): PersonalToolOutcome {
    return { kind: "ok", text: fittingText(text) };
}

/** The first `links` whose JSON array stays within the native bound; a warning says if one did not. */
export function fittingLinks<T>(what: string, links: readonly T[]): T[] {
    // "[", then each link with the "," or "]" after it.
    let used = 1;
    const end = links.findIndex((link) => {
        used += bytes(JSON.stringify(link)) + 1;
        return used > MAX_TOOL_ANSWER_BYTES;
    });
    if (end < 0) return [...links];
    warnSafely(`personal Coach: ${links.length - end} ${what} links left out, over the bound`);
    return links.slice(0, end);
}
