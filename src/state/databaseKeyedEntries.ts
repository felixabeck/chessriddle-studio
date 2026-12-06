import { z } from "zod";

/**
 * A stored list of per-database entries, read element by element: an invalid element, or one
 * whose database repeats an earlier one, is dropped and the valid ones are kept unchanged (so a
 * valid stored value parses to itself). Only the last `max` entries are kept.
 */
export function databaseKeyedEntriesSchema<T extends { database: string }>(
    entry: z.ZodType<T, z.ZodTypeDef, unknown>,
    max: number,
): z.ZodType<T[], z.ZodTypeDef, unknown> {
    return z.unknown().transform((value) => {
        if (!Array.isArray(value)) return [];
        const entries = new Map<string, T>();
        for (const item of value) {
            const parsed = entry.safeParse(item);
            if (parsed.success && !entries.has(parsed.data.database)) {
                entries.set(parsed.data.database, parsed.data);
            }
        }
        return [...entries.values()].slice(-max);
    });
}

/**
 * The database ids a stored per-database list owns, for the startup path-owner snapshot.
 * Deliberately looser than the read schemas: an element this accepts keeps its database id alive
 * even if the rest of it is later dropped as invalid.
 */
export const databaseKeyedOwnersSchema = z.array(
    z.object({ database: z.string().min(1) }).passthrough(),
);
