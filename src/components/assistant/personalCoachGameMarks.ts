import { GAME_ID_LENGTH } from "@/utils/coach/gamesDigest";

/** A complete game mark as the personal Coach writes it: `[[game:<id>]]` (step 9). */
const COMPLETE_MARK = /\[\[game:.*?\]\]/gs;

/**
 * A `[[` at the very end that can still become a game mark: `[[`, `[[g`, … `[[game:`, and
 * `[[game:` with up to an identifier's length of characters and the first `]`.
 */
const STARTED_MARK = new RegExp(
    `\\[\\[(?:g(?:a(?:m(?:e(?::[^\\]]{0,${GAME_ID_LENGTH}}\\]?)?)?)?)?)?$`,
);

/**
 * Text of the personal Coach shown as it is written (while it streams, or after a cancelled or
 * failed turn) without its game marks: a mark is never shown as text. Only what is shown changes;
 * the stored text keeps its marks.
 */
export function withoutGameMarks(text: string): string {
    return text.replace(COMPLETE_MARK, "").replace(STARTED_MARK, "");
}
