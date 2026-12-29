import { digest64 } from "@/utils/digest64";
import { digestListSchema, withDigests } from "./digestList";

/**
 * Positions with several own replies the user confirmed in the Repertoire panel's list, as
 * `confirmationKey`s (position and reply set, independent of the file). A confirmed entry is only
 * hidden from that list: nothing else reads these keys, practice included.
 */

/** Length of a confirmation key: 16 hexadecimal digits. */
export const CONFIRMATION_KEY_LENGTH = 16;

/**
 * The stored key of a confirmed position: a fixed-length digest of the position (`getBoardState`)
 * and its set of own replies, so another reply set is another key and every key has one shape.
 */
export function confirmationKey(boardState: string, sans: readonly string[]): string {
    return digest64(`${boardState}|${[...new Set(sans)].sort().join(",")}`);
}

/** At most this many keys are kept (about 40 KB); confirming another drops the oldest. */
export const MAX_CONFIRMED_REPLIES = 2_000;

/** The stored list as it is read (`digestListSchema`). */
export const confirmedRepliesSchema = digestListSchema(MAX_CONFIRMED_REPLIES);

/** `confirmed` with `key` as its newest element, the oldest dropped beyond the bound. */
export function withConfirmed(confirmed: readonly string[], key: string): string[] {
    return withDigests(confirmed, [key], MAX_CONFIRMED_REPLIES);
}

/** `confirmed` without `key`. */
export function withoutConfirmed(confirmed: readonly string[], key: string): string[] {
    return confirmed.filter((item) => item !== key);
}
