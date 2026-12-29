import { getDefaultStore } from "jotai";
import type { DatabaseHandle, GameListQuery, NormalizedGame } from "@/bindings";
import { applyPreviewMovesHidden, type FocusLanding } from "@/state/atoms";
import { databaseGameHeaders } from "./databaseGameTree";
import { nativeGameListQuery } from "./db";
import { createTab } from "./tabs";
import type { RecentEntryInput } from "@/state/recentFiles";
import { gameSignature } from "@/state/gameSignature";
import { databaseGameListSchema, type DatabaseGameList } from "@/state/workspaceTypes";
export { gameSignature, normalizeGameSignature } from "@/state/gameSignature";

/** Record only games whose tab has passed admission. Online games have no database owner. */
export async function openDatabaseGame({
    game,
    database,
    databaseTitle,
    setTabs,
    addRecentFile,
    ownerId,
    store,
    signal,
    targetFens,
    fromPreview,
    list,
    background,
    landing,
}: {
    game: NormalizedGame;
    database?: DatabaseHandle | null;
    databaseTitle?: string;
    setTabs: Parameters<typeof createTab>[0]["setTabs"];
    addRecentFile: (entry: RecentEntryInput) => void;
    ownerId?: string;
    store?: Parameters<typeof createTab>[0]["store"];
    signal?: AbortSignal;
    /** Positions to open at, in order of preference; see `createTab`. */
    targetFens?: readonly string[];
    /** Opened from a game preview: the tab starts with its moves hidden when the hide-preview-moves preference is on. */
    fromPreview?: boolean;
    /** The game list the game was opened from, so the tab can step through it. */
    list?: DatabaseGameList;
    /** Open the tab without showing it (`openTabInBackground`). */
    background?: boolean;
    /** The position the tab stands at; see `createTab`. */
    landing?: FocusLanding | null;
}) {
    const tabStore = store ?? getDefaultStore();
    const seed = databaseGameSeed(game, database, list);
    const id = await createTab({
        ...seed,
        targetFens,
        setTabs,
        ownerId,
        store,
        signal,
        background,
        landing,
    });
    if (id !== null && fromPreview) {
        applyPreviewMovesHidden(tabStore, id);
    }
    if (id !== null && database) {
        addRecentFile(databaseGameRecent({ game, database, name: seed.tab.name, databaseTitle }));
    }
    return id;
}

/**
 * The Recent entry of a database game shown in a tab, which also marks it as its database's last
 * opened game. Written after a fresh open and after a tab steps to another game of the list.
 */
export function databaseGameRecent({
    game,
    database,
    name,
    databaseTitle,
}: {
    game: NormalizedGame;
    database: DatabaseHandle;
    name: string;
    databaseTitle?: string;
}): RecentEntryInput {
    return {
        kind: "database",
        name,
        database,
        gameId: game.id,
        ...(databaseTitle === undefined ? {} : { databaseTitle }),
        ...(game.linked
            ? { linked: { locator: game.linked, signature: gameSignature(game) } }
            : {}),
    };
}

/** Keep all headers and the qualified linked occurrence on every database opening path. */
export function databaseGameSeed(
    game: NormalizedGame,
    database?: DatabaseHandle | null,
    list?: DatabaseGameList,
): Omit<Parameters<typeof createTab>[0], "setTabs"> {
    return {
        tab: { name: `${game.white} - ${game.black}`, type: "analysis" },
        pgn: game.moves,
        databaseGame: game,
        headers: databaseGameHeaders(game),
        gameOrigin: database
            ? {
                  kind: "database",
                  database,
                  gameId: game.id,
                  linked: game.linked ?? undefined,
                  ...(list ? { list } : {}),
              }
            : undefined,
    };
}

/**
 * The list snapshot a game tab carries when opened from the database game list: the query without
 * page, and the game's 0-based position in the whole result with the result count when both are
 * known (paged: the rows before its page plus its row; "all": its row in the loaded records).
 * Returns `undefined` when the query does not fit the stored bounds, so opening never fails on it.
 */
export function databaseGameListSnapshot({
    query,
    listMode,
    records,
    count,
    gameId,
}: {
    query: GameListQuery;
    listMode: "paged" | "all";
    records: readonly { id: number }[];
    count: number | null | undefined;
    gameId: number;
}): DatabaseGameList | undefined {
    const { options } = query;
    // The same filters the list request sends (a full Elo band is no filter).
    const { options: _nativeOptions, ...filters } = nativeGameListQuery(query);
    const snapshotQuery = Object.fromEntries(
        Object.entries({
            ...filters,
            options: options
                ? { skipCount: options.skipCount, sort: options.sort, direction: options.direction }
                : undefined,
        }).filter(([, value]) => value !== undefined),
    );
    const row = records.findIndex((record) => record.id === gameId);
    const pageSize = options?.pageSize;
    const position =
        row === -1
            ? undefined
            : listMode === "all"
              ? row
              : pageSize
                ? ((options?.page ?? 1) - 1) * pageSize + row
                : undefined;
    const positioned = position !== undefined && typeof count === "number" && position < count;
    const parsed = databaseGameListSchema.safeParse({
        query: snapshotQuery,
        ...(positioned ? { position, count } : {}),
    });
    return parsed.success ? parsed.data : undefined;
}
