import type { DatabaseHandle, Player } from "@/bindings";
import { opponentPlayers } from "@/components/databases/opponentLookup";
import { lookupDatabaseByFilename } from "@/components/databases/databaseLookup";
import { tauri } from "@/platform/tauri";
import {
    accountsOfDownload,
    findLinkOfFile,
    findLinkOfPlayer,
    findOpponentLink,
    normalizeOpponentName,
    type OpponentLink,
    opponentLinkIdOfFile,
} from "@/state/opponentLinks";
import {
    type DatabaseList,
    databaseHandleKey,
    getDatabases,
    type ManagedDatabaseInfo,
    type SuccessDatabaseInfo,
} from "@/utils/db";
import type { PreparationRunSource } from "@/utils/opponentPreparation";

/** The player of exactly this name, the one with the most games when several carry it. */
export async function exactPlayer(database: DatabaseHandle, name: string): Promise<Player | null> {
    const response = await tauri.getPlayers(database, {
        options: { skipCount: true, page: 1, pageSize: 1, sort: "games", direction: "desc" },
        name,
        nameMatch: "exact",
    });
    return response.data[0] ?? null;
}

/**
 * The downloaded online games linked to the opponent, when their database is another one than the
 * one asked for: online games asked for directly are not counted twice. `allowed` can refuse the
 * database. `failed` when the link exists but its database could not be listed or searched; an
 * abort is passed on.
 */
export async function linkedOnlineSource({
    links,
    playerName,
    database,
    listing,
    signal,
    allowed = () => true,
}: {
    links: readonly OpponentLink[];
    playerName: string;
    database: DatabaseHandle;
    listing: () => Promise<DatabaseList>;
    signal: AbortSignal;
    allowed?: (database: ManagedDatabaseInfo) => boolean;
}): Promise<{ source: PreparationRunSource | null; failed: boolean }> {
    const none = { source: null, failed: false };
    // A link found only through the file asked for has its games in that file, so without one of
    // this name there is no second source, and nothing needs to be listed.
    if (!findOpponentLink(links, playerName)?.database) return none;
    try {
        const { databases, unread } = await listing();
        const askedKey = databaseHandleKey(database);
        const asked = databases.find((entry) => databaseHandleKey(entry.file) === askedKey);
        const link = findLinkOfPlayer(links, playerName, asked?.filename);
        if (!link?.database) return none;
        if (asked && opponentLinkIdOfFile(asked.filename) === link.id) return none;
        const lookup = lookupDatabaseByFilename(databases, unread, link.database);
        if (lookup.kind === "absent") return none;
        if (lookup.kind === "unavailable") return { source: null, failed: true };
        const online = lookup.database;
        if (!allowed(online)) return none;
        if (online.type !== "success") return { source: null, failed: true };
        const [player] = await opponentPlayers(online.file, accountsOfDownload(link));
        signal.throwIfAborted();
        return player
            ? { source: { file: online.file, playerId: player.id }, failed: false }
            : none;
    } catch (cause) {
        if (signal.aborted) throw cause;
        // The online games are an addition: the database's own lines still answer without them.
        return { source: null, failed: true };
    }
}

export type ResolvedOpponent =
    | {
          kind: "found";
          database: SuccessDatabaseInfo;
          player: Player;
          online: PreparationRunSource | null;
          /** The linked online games could not be read. */
          onlineFailed: boolean;
      }
    | { kind: "database-missing" }
    | { kind: "player-missing" }
    | { kind: "failed"; error: unknown };

/** The file that holds these games now: an update of an opponent's online games replaces theirs. */
function currentDatabaseFile(databaseFile: string, links: readonly OpponentLink[]): string {
    return findLinkOfFile(links, databaseFile)?.database ?? databaseFile;
}

/**
 * The opponent himself in a file of his downloaded online games, when the kept name is his link's:
 * the account the link is named after may have been removed since, and with it that player name.
 */
async function opponentOfFile(
    database: SuccessDatabaseInfo & ManagedDatabaseInfo,
    playerName: string,
    links: readonly OpponentLink[],
): Promise<Player | null> {
    const link = findLinkOfFile(links, database.filename);
    if (!link || normalizeOpponentName(link.playerName) !== normalizeOpponentName(playerName)) {
        return null;
    }
    const [player] = await opponentPlayers(database.file, accountsOfDownload(link));
    return player ? await tauri.getPlayer(database.file, player.id) : null;
}

/**
 * Finds an opponent kept by database file name and player name, with the linked online games.
 * Failures are results; only an abort is thrown.
 */
export async function resolveOpponent({
    databaseFile,
    playerName,
    links,
    signal,
}: {
    databaseFile: string;
    playerName: string;
    links: readonly OpponentLink[];
    signal: AbortSignal;
}): Promise<ResolvedOpponent> {
    try {
        const listing = await getDatabases({ signal });
        const lookup = lookupDatabaseByFilename(
            listing.databases,
            listing.unread,
            currentDatabaseFile(databaseFile, links),
        );
        if (lookup.kind === "absent") return { kind: "database-missing" };
        if (lookup.kind === "unavailable") return { kind: "failed", error: lookup.error };
        const { database } = lookup;
        if (database.type !== "success") return { kind: "failed", error: undefined };
        const player =
            (await exactPlayer(database.file, playerName)) ??
            (await opponentOfFile(database, playerName, links));
        signal.throwIfAborted();
        if (!player) return { kind: "player-missing" };
        const { source, failed } = await linkedOnlineSource({
            links,
            playerName,
            database: database.file,
            listing: async () => listing,
            signal,
        });
        return { kind: "found", database, player, online: source, onlineFailed: failed };
    } catch (error) {
        if (signal.aborted) throw error;
        return { kind: "failed", error };
    }
}
