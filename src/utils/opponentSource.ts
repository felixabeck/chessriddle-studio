import type { DatabaseHandle, Player } from "@/bindings";
import { opponentPlayers } from "@/components/databases/opponentLookup";
import { lookupDatabaseByFilename } from "@/components/databases/databaseLookup";
import { tauri } from "@/platform/tauri";
import {
    accountsOfDownload,
    findOpponentLink,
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
    const link = findOpponentLink(links, playerName);
    if (!link?.database) return none;
    try {
        const { databases, unread } = await listing();
        const lookup = lookupDatabaseByFilename(databases, unread, link.database);
        if (lookup.kind === "absent") return none;
        if (lookup.kind === "unavailable") return { source: null, failed: true };
        const online = lookup.database;
        if (databaseHandleKey(online.file) === databaseHandleKey(database) || !allowed(online)) {
            return none;
        }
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
    const linkId = opponentLinkIdOfFile(databaseFile);
    const link = linkId === null ? undefined : links.find((other) => other.id === linkId);
    return link?.database ?? databaseFile;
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
        const player = await exactPlayer(database.file, playerName);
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
