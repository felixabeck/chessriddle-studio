import { z } from "zod";
import type { SyncStorage, SyncStringStorage } from "jotai/vanilla/utils/atomWithStorage";
import type { DatabaseHandle } from "@/bindings";
import { capabilityKey } from "@/utils/pathCapabilities";
import { deserializeStorageValue, serializeStorageValue } from "./store/debouncedStorage";
import { reportPreferenceStorageFailure } from "./utils";

export const MAX_LAST_OPENED = 1000;
// Allow composite game keys containing an opaque database capability and a numeric game id.
const MAX_LAST_OPENED_KEY_LENGTH = 1024;
export type LastOpened = Record<string, number>;

export function boundLastOpened(record: LastOpened): LastOpened {
    return Object.fromEntries(
        Object.entries(record)
            .sort(([, left], [, right]) => right - left)
            .slice(0, MAX_LAST_OPENED),
    );
}

const storedLastOpenedSchema = z.object({
    version: z.literal(1),
    items: z.record(
        z.string().min(1).max(MAX_LAST_OPENED_KEY_LENGTH),
        z.number().finite().nonnegative(),
    ),
});

/** A game key contains only native authority and the database-local game id, never headers. */
export function databaseGameOpenedKey(database: DatabaseHandle, gameId: number): string {
    return JSON.stringify(["database-game", capabilityKey(database), gameId]);
}

/**
 * The stored record's shape for the startup path-owner snapshot, read without the bound or the
 * storage contract's failure reporting.
 */
export const storedLastOpenedOwnersSchema = z
    .object({ version: z.literal(1), items: z.record(z.string(), z.unknown()) })
    .passthrough();

const databaseGameKeySchema = z.tuple([
    z.literal("database-game"),
    z.string().min(1),
    z.number().int(),
]);

/** The database id and game id of a key written by `databaseGameOpenedKey`, else `null`. */
export function parseDatabaseGameOpenedKey(
    key: string,
): { database: string; gameId: number } | null {
    if (!key.startsWith('["database-game",')) return null;
    try {
        const parsed = databaseGameKeySchema.safeParse(JSON.parse(key));
        return parsed.success ? { database: parsed.data[1], gameId: parsed.data[2] } : null;
    } catch {
        return null;
    }
}

/** The most recently opened game of `database` and when it was opened. */
export function lastOpenedDatabaseGameEntry(
    record: LastOpened,
    database: string,
): { gameId: number; at: number } | undefined {
    let latest: { gameId: number; at: number } | undefined;
    for (const [key, at] of Object.entries(record)) {
        const game = parseDatabaseGameOpenedKey(key);
        if (game?.database === database && (latest === undefined || at > latest.at)) {
            latest = { gameId: game.gameId, at };
        }
    }
    return latest;
}

/** The most recently opened game of `database`, which the game list marks and lands on. */
export function lastOpenedDatabaseGame(record: LastOpened, database: string): number | undefined {
    return lastOpenedDatabaseGameEntry(record, database)?.gameId;
}

/**
 * Database `from` was replaced by `to`: its game keys follow, keeping their times. Returns
 * `record` itself when no key names `from`.
 */
export function replaceLastOpenedDatabase(
    record: LastOpened,
    from: string,
    to: string,
): LastOpened {
    if (!Object.keys(record).some((key) => parseDatabaseGameOpenedKey(key)?.database === from)) {
        return record;
    }
    return Object.fromEntries(
        Object.entries(record).map(([key, at]) => {
            const game = parseDatabaseGameOpenedKey(key);
            return game?.database === from
                ? [JSON.stringify(["database-game", to, game.gameId]), at]
                : [key, at];
        }),
    );
}

/** A deleted database keeps neither its own last-opened time nor any of its game keys. */
export function withoutLastOpenedDatabase(record: LastOpened, database: string): LastOpened {
    const kept = Object.entries(record).filter(
        ([key]) => key !== database && parseDatabaseGameOpenedKey(key)?.database !== database,
    );
    return kept.length === Object.keys(record).length ? record : Object.fromEntries(kept);
}

/**
 * Game keys kept per database. Stepping through a long puzzle collection writes one key per game;
 * without this bound one database would push every other database's last game and every file's
 * open time out of the shared record.
 */
export const MAX_GAME_KEYS_PER_DATABASE = 20;

/** Keeps only the most recently opened `MAX_GAME_KEYS_PER_DATABASE` game keys of `database`. */
export function boundDatabaseGameKeys(record: LastOpened, database: string): LastOpened {
    const games = Object.entries(record)
        .filter(([key]) => parseDatabaseGameOpenedKey(key)?.database === database)
        .sort(([, left], [, right]) => right - left);
    if (games.length <= MAX_GAME_KEYS_PER_DATABASE) return record;
    const dropped = new Set(games.slice(MAX_GAME_KEYS_PER_DATABASE).map(([key]) => key));
    return Object.fromEntries(Object.entries(record).filter(([key]) => !dropped.has(key)));
}

/** One compressed, validated storage contract for both hydration and writes. */
export function createLastOpenedStorage(storage: SyncStringStorage): SyncStorage<LastOpened> {
    return {
        getItem(key, initialValue) {
            try {
                const stored = storage.getItem(key);
                if (stored === null) return initialValue;
                const parsed = storedLastOpenedSchema.safeParse(deserializeStorageValue(stored));
                return parsed.success ? boundLastOpened(parsed.data.items) : initialValue;
            } catch (error) {
                reportPreferenceStorageFailure("read", error);
                return initialValue;
            }
        },
        setItem(key, value) {
            try {
                const record = storedLastOpenedSchema.parse({
                    version: 1,
                    items: boundLastOpened(value),
                });
                storage.setItem(key, serializeStorageValue(record));
            } catch (error) {
                reportPreferenceStorageFailure("save", error);
            }
        },
        removeItem(key) {
            try {
                storage.removeItem(key);
            } catch (error) {
                reportPreferenceStorageFailure("save", error);
            }
        },
    };
}
