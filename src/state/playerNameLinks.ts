/**
 * Shared mechanics of a stored, bounded list of entries that each belong to one player name: the
 * name rule, the form names are compared in, element-wise reading, lookup by name, and replacing
 * an entry so it becomes the most recently changed one. Opponent online accounts and official
 * rating links are both such lists.
 */

/** The longest player name an entry can be stored under. */
export const MAX_PLAYER_NAME_LENGTH = 200;

export type PlayerNameEntry = { playerName: string };

/** The form a player name is compared in: surrounding blanks, composition and case do not count. */
export function normalizePlayerName(name: string): string {
    return name.trim().normalize("NFC").toLowerCase();
}

/** Whether an entry can be kept under this player name; what is stored must read back. */
export function isStorablePlayerName(playerName: string | null | undefined): playerName is string {
    const name = playerName?.trim() ?? "";
    return name !== "" && name.length <= MAX_PLAYER_NAME_LENGTH;
}

/**
 * Reads a stored list element by element: `parseEntry` returns `null` for an element it rejects,
 * an element whose player name repeats an earlier one is dropped, and so is one whose
 * `identity` (when given) repeats an earlier one. Only the last `max` entries are kept.
 */
export function parsePlayerNameEntries<T extends PlayerNameEntry>(
    value: unknown,
    parseEntry: (item: unknown) => T | null,
    max: number,
    identity?: (entry: T) => string,
): T[] {
    if (!Array.isArray(value)) return [];
    const names = new Set<string>();
    const identities = new Set<string>();
    const entries: T[] = [];
    for (const item of value) {
        const entry = parseEntry(item);
        if (!entry) continue;
        const name = normalizePlayerName(entry.playerName);
        const key = identity?.(entry);
        if (name === "" || names.has(name) || (key !== undefined && identities.has(key))) continue;
        names.add(name);
        if (key !== undefined) identities.add(key);
        entries.push(entry);
    }
    return entries.slice(-max);
}

export function findByPlayerName<T extends PlayerNameEntry>(
    entries: readonly T[],
    playerName: string | null | undefined,
): T | undefined {
    if (!playerName) return undefined;
    const name = normalizePlayerName(playerName);
    return name === ""
        ? undefined
        : entries.find((entry) => normalizePlayerName(entry.playerName) === name);
}

/**
 * Replaces every entry `same` matches with `entry` and makes it the most recently changed one,
 * dropping the least recently changed entries beyond `max`.
 */
export function withEntryReplaced<T>(
    entries: readonly T[],
    entry: T,
    same: (other: T) => boolean,
    max: number,
): T[] {
    return [...entries.filter((other) => !same(other)), entry].slice(-max);
}
