import { z } from "zod";
import { DIGEST64 } from "@/utils/digest64";

/** Stored lists of `digest64` keys, newest last, with a bound: what was added first goes first. */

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

/**
 * Reads a stored list element by element: an element that is no key is dropped, a repeated one
 * kept once at its last place, and only the newest `max` are kept. Anything that is not a list
 * reads as empty. A valid stored value parses to itself.
 */
export function digestListSchema(max: number): z.ZodType<string[], z.ZodTypeDef, unknown> {
    return z.unknown().transform((value) => {
        if (!Array.isArray(value)) return [];
        const keys = value.filter(
            (item): item is string => typeof item === "string" && DIGEST64.test(item),
        );
        return lastOccurrences(keys).slice(-max);
    });
}

/** `list` with `added` as its newest elements, the oldest dropped beyond `max`. */
export function withDigests(
    list: readonly string[],
    added: readonly string[],
    max: number,
): string[] {
    return lastOccurrences([...list, ...added]).slice(-max);
}
