import type { createStore } from "jotai";
import type { Cache, ScopedMutator } from "swr";
import type { DatabaseHandle, GameLink, NormalizedGame } from "@/bindings";
import { activateOrOpenTab } from "@/components/coach/openReviewedGame";
import { DATABASE_LIST_KEY, publishDatabaseList } from "@/hooks/useDatabaseList";
import { safeFailureContext, warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import {
    accountKey,
    type ConnectedAccount,
    connectedAccounts,
    downloadedAccount,
    type DownloadedAccount,
    downloadInAccountTurn,
    runForAccount,
} from "@/state/accountDownload";
import { addRecentFileAtom, sessionsAtom } from "@/state/atoms";
import { getMainLine } from "@/utils/chess";
import { walkSourceListing } from "@/utils/coach/sourceListing";
import { openDatabaseGame } from "@/utils/databaseGame";
import { databaseGameToTree } from "@/utils/databaseGameTree";
import type { DatabaseList } from "@/utils/db";
import { writeFileGame } from "@/utils/files";
import { sameAccountUsername } from "@/utils/session";
import { type GameOrigin, type SetTabs, storedGameOrigin } from "@/utils/tabs";
import type { TreeState } from "@/utils/treeReducer";

/** How long a click may wait until the stored game is found. */
const STORED_GAME_WAIT_MS = 30_000;

/** Chess.com lists a finished game a little later; each download after the first waits first. */
const CHESS_COM_RETRY_WAITS_MS = [0, 4_000, 8_000];

/** The variants an account download stores; `is_supported_variant` in `src-tauri/src/db/mod.rs`. */
const STORED_VARIANTS = new Set([
    "",
    "standard",
    "chess",
    "chess960",
    "chess 960",
    "fischerandom",
    "from position",
    "fromposition",
]);

/** The URL forms `provider_game_id` in `src-tauri/src/db/linked_collections/provider_identity.rs` reads. */
const LICHESS_GAME_SITE =
    /^https:\/\/lichess\.org\/(?:game\/)?([a-zA-Z0-9]{8})(?:\/(?:white|black))?$/;

type LinkedGame = {
    link: GameLink;
    pgn: string;
    tree: TreeState;
};

export type OwnGameLinkDeps = {
    store: ReturnType<typeof createStore>;
    cache: Cache;
    mutate: ScopedMutator;
    setTabs: SetTabs;
    showBoard: () => Promise<unknown>;
    /** Ends with the window's link handling: nothing opens and nothing is shown after it. */
    signal: AbortSignal;
};

export type OwnGameLinkOutcome =
    /** Not a finished game of an account with downloaded games: open it as any other game. */
    | { status: "not-own" }
    /** Nothing is left to do: the stored game is on the board, the tab was declined and that was
     * already said, or the window's link handling ended. */
    | { status: "handled" }
    /** The stored game was found but could not be shown. */
    | { status: "failed"; error: unknown }
    /** The game could not be added to the downloaded games in time. The reason is in the log. */
    | { status: "not-added" };

/** Pieces and side to move; the two Chess.com sources may write castling rights differently. */
const startPosition = (fen: string) => fen.split(" ").slice(0, 2).join(" ");

/** The connected accounts that played the linked game, when it is one an account download stores. */
function accountsOfGame({ link, tree }: LinkedGame, accounts: readonly ConnectedAccount[]) {
    const { white, black, result, variant } = tree.headers;
    // An unfinished game stored under its id would contradict the finished one later.
    if (result !== "1-0" && result !== "0-1" && result !== "1/2-1/2") return [];
    if (!STORED_VARIANTS.has((variant ?? "").trim().toLowerCase())) return [];
    const provider = link.site === "lichess" ? "lichess" : "chesscom";
    return accounts.filter(
        (account) =>
            account.provider === provider &&
            (sameAccountUsername(account.username, white) ||
                sameAccountUsername(account.username, black)),
    );
}

function shiftedDay(date: string, days: number): string | null {
    const match = /^(\d{4})\.(\d{2})\.(\d{2})$/.exec(date);
    if (!match) return null;
    const day = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days));
    return day.toISOString().slice(0, 10).replaceAll("-", ".");
}

/**
 * The stored copy of the linked game, or `null`. A Lichess game is known by the id in its Site.
 * Chess.com's single game names neither its start time nor the id its downloaded copy carries, and
 * dates a live game by its end, so there the players, the day give or take one, the start
 * position and the moves decide; of two such games the newest is taken.
 */
async function findStoredGame(
    { link, tree }: LinkedGame,
    { database, username }: DownloadedAccount,
    signal: AbortSignal,
): Promise<NormalizedGame | null> {
    const { white, black, date } = tree.headers;
    const opponent = (sameAccountUsername(username, white) ? black : white).trim();
    const firstDay = shiftedDay(date ?? "", -1);
    const lastDay = shiftedDay(date ?? "", 1);
    const moves = getMainLine(tree.root).join(" ");
    let found: NormalizedGame | null = null;
    const isLinkedGame = async (game: NormalizedGame) => {
        if (link.site === "lichess") {
            return LICHESS_GAME_SITE.exec(game.site)?.[1] === link.game_id;
        }
        if (!sameAccountUsername(game.white, white) || !sameAccountUsername(game.black, black))
            return false;
        if (!game.date || !firstDay || !lastDay) return false;
        if (game.date < firstDay || game.date > lastDay) return false;
        const { root } = await databaseGameToTree(game, undefined, { signal });
        return (
            startPosition(root.fen) === startPosition(tree.root.fen) &&
            getMainLine(root).join(" ") === moves
        );
    };
    const walk = await walkSourceListing(
        database.file,
        { getGames: (handle, query, options) => tauri.getGames(handle, query, options) },
        async (game) => {
            if (await isLinkedGame(game)) {
                found = game;
                return "stop";
            }
            return "continue";
        },
        { signal, ...(opponent === "" || opponent === "?" ? {} : { playerName: opponent }) },
    );
    signal.throwIfAborted();
    if (walk.status === "failed") throw walk.error;
    return found;
}

async function addLichessGame(pgn: string, { database }: DownloadedAccount, signal: AbortSignal) {
    if (!database.collection) {
        signal.throwIfAborted();
        await tauri.insertDbGame(database.file, pgn);
        return;
    }
    const { file } = database.collection;
    const games = await tauri.countPgnGames(file);
    signal.throwIfAborted();
    await writeFileGame(file, games, pgn, { kind: "append" });
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal.aborted) return reject(signal.reason);
        const onAbort = () => {
            clearTimeout(timer);
            reject(signal.reason);
        };
        const timer = setTimeout(() => {
            signal.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        signal.addEventListener("abort", onAbort, { once: true });
    });
}

type StoredGame = { game: NormalizedGame; account: DownloadedAccount };

/** Finds the game in the account's downloaded games and adds it first when it is missing. */
async function findOrAddGame(
    linked: LinkedGame,
    account: DownloadedAccount,
    { store, mutate }: Pick<OwnGameLinkDeps, "store" | "mutate">,
    signal: AbortSignal,
): Promise<StoredGame> {
    const there = await findStoredGame(linked, account, signal);
    if (there) return { game: there, account };
    return runForAccount(accountKey(account), async () => {
        signal.throwIfAborted();
        // The work this turn waited for may have added the game and moved the database's handle.
        let current = account;
        const find = async (): Promise<StoredGame | null> => {
            const listing = await publishDatabaseList(mutate);
            current = (listing && downloadedAccount(listing, account)) ?? current;
            const game = await findStoredGame(linked, current, signal);
            return game && { game, account: current };
        };
        const added = await find();
        if (added) return added;
        if (linked.link.site === "lichess") {
            // One game is enough, and an account download would leave out casual games.
            await addLichessGame(linked.pgn, current, signal);
            const stored = await find();
            if (stored) return stored;
            throw new Error("the added game was not found again");
        }
        for (const ms of CHESS_COM_RETRY_WAITS_MS) {
            await wait(ms, signal);
            const { status } = await downloadInAccountTurn(store, current, {
                mutate,
                quiet: true,
            });
            if (status !== "finished") throw new Error(`the account download was ${status}`);
            const stored = await find();
            if (stored) return stored;
        }
        throw new Error("Chess.com does not list the game yet");
    });
}

async function openStoredGame(
    { game, account }: StoredGame,
    { store, setTabs, showBoard, signal }: OwnGameLinkDeps,
): Promise<OwnGameLinkOutcome> {
    const database: DatabaseHandle = account.database.file;
    let origin: GameOrigin | null = null;
    try {
        ({ origin } = await storedGameOrigin(
            { kind: "database", database, gameId: game.id },
            game,
            signal,
        ));
    } catch {
        // Only finds a tab that already shows the game. Opening asks again and reports a failure.
    }
    if (signal.aborted) return { status: "handled" };
    const result = await activateOrOpenTab({
        store,
        origin,
        landing: null,
        open: () =>
            openDatabaseGame({
                game,
                database,
                databaseTitle: account.database.title,
                setTabs,
                addRecentFile: (entry) => store.set(addRecentFileAtom, entry),
                store,
                signal,
            }),
        navigateToBoard: showBoard,
        signal,
    });
    return result.status === "failed"
        ? { status: "failed", error: result.error }
        : { status: "handled" };
}

/**
 * Opens a linked game of one of the user's own accounts as its stored game, so that saving goes to
 * the account's downloaded games. Adds the game first when it is missing. Never rejects.
 */
export async function openOwnGameLink(
    linked: LinkedGame,
    deps: OwnGameLinkDeps,
): Promise<OwnGameLinkOutcome> {
    const { store, cache, mutate, signal } = deps;
    if (signal.aborted) return { status: "handled" };
    const players = accountsOfGame(linked, connectedAccounts(store.get(sessionsAtom)));
    if (players.length === 0) return { status: "not-own" };
    const name = `${linked.link.site} ${linked.link.game_id} of ${players.map(accountKey).join(", ")}`;
    const waiting = new AbortController();
    const stop = () => waiting.abort(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stored: StoredGame;
    try {
        const expired = new Promise<never>((_resolve, reject) => {
            waiting.signal.addEventListener("abort", () => reject(waiting.signal.reason));
            timer = setTimeout(
                () => waiting.abort(new Error("the game was not stored in time")),
                STORED_GAME_WAIT_MS,
            );
        });
        const found = (async () => {
            const listing =
                (cache.get(DATABASE_LIST_KEY)?.data as DatabaseList | undefined) ??
                (await publishDatabaseList(mutate));
            const account =
                listing &&
                players.map((player) => downloadedAccount(listing, player)).find((own) => own);
            return account ? findOrAddGame(linked, account, deps, waiting.signal) : null;
        })();
        // A download goes on after the wait ended; what it then fails with is only logged.
        found.catch((error: unknown) => {
            if (waiting.signal.aborted && error !== waiting.signal.reason) {
                warnSafely(
                    `The late download for ${name} failed: ${safeFailureContext(error).message}`,
                );
            }
        });
        const result = await Promise.race([found, expired]);
        if (!result) return { status: "not-own" };
        stored = result;
    } catch (error) {
        if (signal.aborted) return { status: "handled" };
        warnSafely(`The linked game ${name} was not added: ${safeFailureContext(error).message}`);
        return { status: "not-added" };
    } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", stop);
    }
    return openStoredGame(stored, deps);
}
