import { GAME_ID_LENGTH } from "@/utils/coach/gamesDigest";

/** A complete game mark as the personal Coach writes it: `[[game:<id>]]` (step 9). */
const COMPLETE_GAME_MARK = /\[\[game:.*?\]\]/gs;

/** A complete move mark at the board: `[[move:19...hxg5]]`; what it names is shown. */
const COMPLETE_MOVE_MARK = /\[\[move:(.*?)\]\]/gs;

/**
 * The longest move mark inside after `move:` that can still be one: a four-digit number, `...`,
 * a space and a move of 12 characters (`personal_game_moves.rs`, `MAX_MOVE_TOKEN_CHARS`), with
 * room for surrounding spaces.
 */
const MAX_MOVE_MARK_CHARS = 24;

/**
 * A `[[` at the very end that can still become a mark: `[[`, `[[g`, … `[[game:` with up to an
 * identifier's length of characters, `[[m`, … `[[move:` with up to a move's length, each with the
 * first `]`.
 */
const STARTED_MARK = new RegExp(
    `\\[\\[(?:g(?:a(?:m(?:e(?::[^\\]]{0,${GAME_ID_LENGTH}}\\]?)?)?)?)?` +
        `|m(?:o(?:v(?:e(?::[^\\]]{0,${MAX_MOVE_MARK_CHARS}}\\]?)?)?)?)?)?$`,
);

/**
 * Text of the personal Coach shown as it is written (while it streams, or after a cancelled or
 * failed turn) without its marks: a game mark is never shown as text, and a move mark shows the
 * move it names, unchecked and not clickable. Only what is shown changes; the stored text keeps
 * its marks.
 */
export function withoutCoachMarks(text: string): string {
    return text
        .replace(COMPLETE_GAME_MARK, "")
        .replace(COMPLETE_MOVE_MARK, (_mark, named: string) => named.trim())
        .replace(STARTED_MARK, "");
}
