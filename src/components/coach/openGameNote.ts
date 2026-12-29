import type {
    DatabaseHandle,
    GameNote,
    GameNoteTakeaway,
    GameSignature,
    LinkedGameIdentity,
    LinkedGameLocator,
    NormalizedGame,
    PersonalGameLink,
} from "@/bindings";
import { safeFailureContext, warnSafely } from "@/platform/errors";
import { lookupSourceKey, lookupSourceOf } from "@/state/coachLookup";
import { isReadyListingDatabase } from "@/utils/coach/gameSources";
import { playersIdentity } from "@/utils/coach/gameIdentity";
import { formatSheetPlayers } from "@/utils/coach/gameSheet";
import {
    buildGameNoteAnalysisTree,
    buildTakeawayAnalysisTree,
    originFromLoadedGame,
    wellFormedNoteOrigin,
} from "@/utils/coach/notebook";
import { computeAnalysisKeyFromRoot } from "@/utils/coach/reviewDocuments";
import { databaseGameToTree } from "@/utils/databaseGameTree";
import { type ManagedDatabaseInfo, sameDatabaseHandle } from "@/utils/db";
import { REVIEW_RULES_VERSION } from "@/utils/gameReview";
import { tauri } from "@/platform/tauri";
import { openTabInBackground } from "@/utils/backgroundTab";
import { createTab, type GameOrigin } from "@/utils/tabs";
import type { GameHeaders, TreeState } from "@/utils/treeReducer";
import {
    isCancelled,
    openReviewedGame,
    type OpenReviewedGameDeps,
    type OpenReviewedGameResult,
    type ReviewedGameTarget,
} from "./openReviewedGame";

export type OpenGameNoteDeps = Pick<
    OpenReviewedGameDeps,
    | "resolveDatabase"
    | "setTabs"
    | "store"
    | "navigateToBoard"
    | "requestReviewerPass"
    | "signal"
    | "background"
    | "addRecentFile"
    | "getDbGame"
    | "getGames"
    | "openGame"
> & {
    lookupByAnalysisKey?: (
        analysisKey: string,
        rulesVersion: number,
    ) => Promise<{ rows: PersonalGameLink[]; cut: boolean }>;
    openReviewed?: typeof openReviewedGame;
    createAnalysisTab?: typeof createTab;
    notifyOpenFailed: (error: unknown) => void;
};

function sameReviewedTarget(a: ReviewedGameTarget, b: ReviewedGameTarget): boolean {
    return (
        a.sourceId === b.sourceId &&
        a.contentId === b.contentId &&
        a.rowNumberHint === b.rowNumberHint
    );
}

function takeawayPly(takeaway: GameNoteTakeaway | undefined): number | undefined {
    if (takeaway == null || takeaway.movesBefore == null) return undefined;
    if (!Number.isInteger(takeaway.movesBefore) || takeaway.movesBefore < 0) return undefined;
    return takeaway.movesBefore + 1;
}

function withPly(target: ReviewedGameTarget, ply: number | undefined): ReviewedGameTarget {
    return ply === undefined ? target : { ...target, ply };
}

function warnOpenFailure(label: string, error: unknown, extra = ""): void {
    warnSafely(`${label} (${safeFailureContext(error).message})${extra}`);
}

function disambiguateCacheRows(note: GameNote, rows: PersonalGameLink[]): PersonalGameLink | null {
    const white = note.white.trim();
    const black = note.black.trim();
    if (white === "" || black === "") return null;
    const expected = formatSheetPlayers(note.white, note.black).toLowerCase();
    const matched = rows.filter((row) => {
        if (row.players.toLowerCase() !== expected) return false;
        if (note.dateKey) return row.dateKey === note.dateKey;
        return row.dateKey === null;
    });
    return matched.length === 1 ? matched[0] : null;
}

async function lookupCacheOrigin(
    note: GameNote,
    deps: OpenGameNoteDeps,
): Promise<ReviewedGameTarget | null | "cancelled"> {
    if (deps.signal?.aborted) return "cancelled";
    const lookup =
        deps.lookupByAnalysisKey ??
        ((analysisKey, rulesVersion) =>
            tauri.reviewCacheLookupByAnalysisKey(analysisKey, rulesVersion));
    let result: { rows: PersonalGameLink[]; cut: boolean };
    try {
        result = await lookup(note.analysisKey, REVIEW_RULES_VERSION);
    } catch (error) {
        if (isCancelled(error, deps.signal)) return "cancelled";
        warnOpenFailure(
            "openGameNote: review cache lookup failed",
            error,
            ` analysisKey=${note.analysisKey}`,
        );
        return null;
    }
    if (deps.signal?.aborted) return "cancelled";
    if (result.cut || result.rows.length === 0) return null;
    const row =
        result.rows.length === 1 ? result.rows[0] : disambiguateCacheRows(note, result.rows);
    if (!row) return null;
    return {
        sourceId: row.sourceId,
        contentId: row.contentId,
        rowNumberHint: row.rowNumberHint,
    };
}

async function copyNoteToAnalysisTab(
    note: GameNote,
    takeaway: GameNoteTakeaway | undefined,
    deps: OpenGameNoteDeps,
): Promise<void> {
    const tree = takeaway
        ? buildTakeawayAnalysisTree(note, takeaway)
        : buildGameNoteAnalysisTree(note);
    if (!tree) return;
    const openTab = deps.createAnalysisTab ?? createTab;
    try {
        const { background } = deps;
        const create = () =>
            openTab({
                tab: {
                    name: `${note.white || "?"} – ${note.black || "?"}`,
                    type: "analysis",
                },
                setTabs: deps.setTabs,
                initialTree: tree,
                store: deps.store,
                background,
            });
        if (background) {
            await openTabInBackground({ store: deps.store, origin: null, open: create });
        } else if ((await create()) !== null) {
            await deps.navigateToBoard();
        }
    } catch (error) {
        if (isCancelled(error, deps.signal)) return;
        deps.notifyOpenFailed(error);
    }
}

/** `true` when the caller should stop: the source settled, or a tab is already open. */
function sourceOpenFinished(
    result: OpenReviewedGameResult,
    note: GameNote,
    deps: OpenGameNoteDeps,
): boolean {
    if (
        result.status === "opened" ||
        result.status === "declined" ||
        result.status === "cancelled"
    ) {
        return true;
    }
    if (result.status === "failed" && result.tabOpened) {
        deps.notifyOpenFailed(result.error);
        return true;
    }
    if (result.status === "failed") {
        warnOpenFailure(
            "openGameNote: source open failed",
            result.error,
            ` analysisKey=${note.analysisKey}`,
        );
    }
    return false;
}

/**
 * Opens a game note on the board: the stored Library or database game when it still resolves,
 * otherwise a reconstructed main-line copy.
 */
export async function openGameNoteOnBoard(
    note: GameNote,
    takeaway: GameNoteTakeaway | undefined,
    deps: OpenGameNoteDeps,
): Promise<void> {
    const ply = takeawayPly(takeaway);
    const open = deps.openReviewed ?? openReviewedGame;
    const stored = wellFormedNoteOrigin(note);
    const identity = playersIdentity(note);
    const trySource = (target: ReviewedGameTarget): Promise<OpenReviewedGameResult> =>
        open({ ...withPly(target, ply), identity }, deps);

    if (stored) {
        const result = await trySource(stored);
        if (sourceOpenFinished(result, note, deps)) return;
        if (result.status !== "changed") {
            await copyNoteToAnalysisTab(note, takeaway, deps);
            return;
        }
    }

    const cache = await lookupCacheOrigin(note, deps);
    if (cache === "cancelled") return;
    if (cache && !(stored && sameReviewedTarget(cache, stored))) {
        const cacheResult = await trySource(cache);
        if (sourceOpenFinished(cacheResult, note, deps)) return;
    }
    await copyNoteToAnalysisTab(note, takeaway, deps);
}

export type ResolveNoteOriginDeps = {
    databases: readonly ManagedDatabaseInfo[];
    getDbGame: (
        database: DatabaseHandle,
        gameId: number,
        linked: LinkedGameIdentity | null,
        options?: { signal?: AbortSignal },
    ) => Promise<{ kind: "found"; game: NormalizedGame } | { kind: "missing" }>;
    signal?: AbortSignal;
};

export type StoredGameMissReason =
    | "no-stored-origin"
    | "no-linked-source"
    | "no-unique-listing-match"
    | "row-missing"
    | "collection-not-ready";

export type StoredGameOfTabResult =
    | { status: "found"; sourceId: string; game: NormalizedGame }
    | { status: "miss"; reason: StoredGameMissReason };

type UniqueReadyListedResult =
    | { status: "found"; database: ManagedDatabaseInfo }
    | { status: "miss"; reason: "no-unique-listing-match" | "collection-not-ready" };

function uniqueReadyListed(
    databases: readonly ManagedDatabaseInfo[],
    same: (database: ManagedDatabaseInfo) => boolean,
): UniqueReadyListedResult {
    const sameRows = databases.filter(same);
    if (
        sameRows.length === 1 &&
        sameRows[0].collection &&
        sameRows[0].collection.status !== "ready"
    ) {
        return { status: "miss", reason: "collection-not-ready" };
    }
    const ready = sameRows.filter(isReadyListingDatabase);
    if (ready.length !== 1) return { status: "miss", reason: "no-unique-listing-match" };
    return { status: "found", database: ready[0] };
}

/**
 * The stored Library or database game of an open tab. A database tab is looked up by handle in
 * the current listing; a file chapter, by the linked collection id. A miss names why: no stored
 * origin kind, no linked source, no unique listing match, a missing row, or a collection that is
 * not ready.
 */
export async function storedGameOfTab(params: {
    gameOrigin: GameOrigin | undefined;
    tree: Pick<TreeState, "headers"> & { linkedSource?: LinkedGameLocator | null };
    deps: ResolveNoteOriginDeps;
}): Promise<StoredGameOfTabResult> {
    const { gameOrigin, tree, deps } = params;
    if (!gameOrigin || (gameOrigin.kind !== "database" && gameOrigin.kind !== "file")) {
        return { status: "miss", reason: "no-stored-origin" };
    }
    const loadOptions = deps.signal ? { signal: deps.signal } : undefined;
    if (gameOrigin.kind === "database") {
        const listed = uniqueReadyListed(deps.databases, (database) =>
            sameDatabaseHandle(database.file, gameOrigin.database),
        );
        if (listed.status === "miss") return { status: "miss", reason: listed.reason };
        const sourceId = lookupSourceKey(lookupSourceOf(listed.database));
        const loaded = await deps.getDbGame(
            gameOrigin.database,
            gameOrigin.gameId,
            null,
            loadOptions,
        );
        return loaded.kind === "found"
            ? { status: "found", sourceId, game: loaded.game }
            : { status: "miss", reason: "row-missing" };
    }
    if (!tree.linkedSource) return { status: "miss", reason: "no-linked-source" };
    const listed = uniqueReadyListed(
        deps.databases,
        (database) => database.collection?.id === tree.linkedSource?.collection,
    );
    if (listed.status === "miss") return { status: "miss", reason: listed.reason };
    const sourceId = lookupSourceKey(lookupSourceOf(listed.database));
    const loaded = await deps.getDbGame(
        listed.database.file,
        gameOrigin.gameNumber + 1,
        { locator: tree.linkedSource, signature: gameSignatureFromHeaders(tree.headers) },
        loadOptions,
    );
    return loaded.kind === "found"
        ? { status: "found", sourceId, game: loaded.game }
        : { status: "miss", reason: "row-missing" };
}

/**
 * Resolves a well-formed origin from the open board tab, or `null` when the tab is not a unique
 * Library or database game whose stored main line matches the snapshot's analysis key.
 */
export async function resolveNoteOriginFromTab(params: {
    snapshot: { analysisKey: string };
    gameOrigin: GameOrigin | undefined;
    tree: Pick<TreeState, "headers"> & { linkedSource?: LinkedGameLocator | null };
    deps: ResolveNoteOriginDeps;
}): Promise<{ sourceId: string; contentId: string; rowNumberHint: number } | null> {
    const { snapshot, deps } = params;
    try {
        const stored = await storedGameOfTab(params);
        if (stored.status !== "found") return null;
        const loadOptions = deps.signal ? { signal: deps.signal } : undefined;
        const built = await databaseGameToTree(stored.game, undefined, loadOptions);
        const analysisKey = await computeAnalysisKeyFromRoot(built.root);
        if (analysisKey !== snapshot.analysisKey) return null;
        return originFromLoadedGame(stored.sourceId, stored.game);
    } catch (error) {
        if (isCancelled(error, deps.signal)) return null;
        warnOpenFailure("resolveNoteOriginFromTab", error);
        return null;
    }
}

function gameSignatureFromHeaders(headers: GameHeaders): GameSignature {
    return {
        white: headers.white,
        black: headers.black,
        event: headers.event,
        site: headers.site,
        date: headers.date ?? null,
        round: headers.round ?? null,
    };
}
