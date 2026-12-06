import { z } from "zod";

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

/** A 64-bit non-cryptographic digest of `text` as 16 hexadecimal digits (two seeded 32-bit mixes). */
function digest64(text: string): string {
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let index = 0; index < text.length; index += 1) {
        const code = text.charCodeAt(index);
        h1 = Math.imul(h1 ^ code, 2654435761);
        h2 = Math.imul(h2 ^ code, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    const hex = (value: number) => (value >>> 0).toString(16).padStart(8, "0");
    return hex(h2) + hex(h1);
}

/** At most this many keys are kept (about 40 KB); confirming another drops the oldest. */
export const MAX_CONFIRMED_REPLIES = 2_000;

const KEY = new RegExp(`^[0-9a-f]{${CONFIRMATION_KEY_LENGTH}}$`);

/**
 * Reads the stored list element by element: an element that is no key is dropped, a repeated one
 * kept once at its last place, and only the newest `MAX_CONFIRMED_REPLIES` are kept. Anything that
 * is not a list reads as empty. A valid stored value parses to itself.
 */
export const confirmedRepliesSchema: z.ZodType<string[], z.ZodTypeDef, unknown> = z
    .unknown()
    .transform((value) => {
        if (!Array.isArray(value)) return [];
        const keys = value.filter(
            (item): item is string => typeof item === "string" && KEY.test(item),
        );
        return lastOccurrences(keys).slice(-MAX_CONFIRMED_REPLIES);
    });

/** `keys` with each key once, at its last place. */
function lastOccurrences(keys: readonly string[]): string[] {
    const seen = new Set<string>();
    const kept: string[] = [];
    for (let index = keys.length - 1; index >= 0; index -= 1) {
        if (seen.has(keys[index])) continue;
        seen.add(keys[index]);
        kept.push(keys[index]);
    }
    return kept.reverse();
}

/** `confirmed` with `key` as its newest element, the oldest dropped beyond the bound. */
export function withConfirmed(confirmed: readonly string[], key: string): string[] {
    return [...confirmed.filter((item) => item !== key), key].slice(-MAX_CONFIRMED_REPLIES);
}

/** `confirmed` without `key`. */
export function withoutConfirmed(confirmed: readonly string[], key: string): string[] {
    return confirmed.filter((item) => item !== key);
}
