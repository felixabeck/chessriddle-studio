import type {
    DatabaseHandle,
    DbGameLookup,
    GameListQuery,
    NormalizedGame,
    QueryResponse,
} from "@/bindings";
import { matchUserSide } from "@/state/ownGamesIdentity";
import { commentedGameText } from "@/utils/coachContext";
import { databaseGameHeaders } from "@/utils/databaseGameTree";
import { digest64 } from "@/utils/digest64";
import type { TreeNode, TreeState } from "@/utils/treeReducer";
import { isCancelledError, walkSourceListing } from "./sourceListing";
import {
    buildGameNoteSnapshotFromTree,
    type GameNoteBoardSnapshot,
    originFromLoadedGame,
} from "./notebook";
import { computeAnalysisKeyFromRoot } from "./reviewDocuments";

/** A game qualifies with at least this many characters of the player's comments (D4). */
export const MIN_COMMENT_CHARS = 40;
/** Games one run reads at most (D3). */
export const MAX_QUALIFYING_GAMES = 200;
/** Games of a source one run looks at at most. */
export const MAX_LOOKED_AT_GAMES = 2_000;
/** Games that cannot be read in a row after which the source counts as failing. */
export const MAX_UNREADABLE_IN_A_ROW = 10;
/** Analysis keys one query for existing notes takes (`MAX_GAME_NOTE_EXISTS_KEYS` natively). */
export const MAX_EXISTS_QUERY_KEYS = 200;

/** One evaluation as Lichess writes it into its sentence: pawns with two decimals, or a mate. */
const LICHESS_EVAL = String.raw`(?:-?\d+\.\d{2}|Mate in \d+)`;

/**
 * The sentence Lichess's computer analysis writes at the start of a move's comment (lila
 * `modules/tree/src/main/Advice.scala`, `makeComment`; `Info.scala`, `evalComment`): optionally the
 * evaluation before and after the move in round brackets, joined by an arrow, then one of the
 * judgements or mate descriptions and a full stop, then optionally "<move> was best.". Studio
 * once saved an edited comment with a backslash before each bracket.
 */
const LICHESS_ANALYSIS_SENTENCE = new RegExp(
    String.raw`^\s*(\\?\(${LICHESS_EVAL}(?:\s*→\s*${LICHESS_EVAL})?\\?\)\s*)?` +
        String.raw`(?:Inaccuracy|Mistake|Blunder|Checkmate is now unavoidable|Lost forced checkmate sequence)\.` +
        String.raw`(\s+\S+ was best\.)?`,
    "u",
);

/**
 * `comment` without a leading sentence of Lichess's computer analysis (step 8, R2.1); whatever
 * follows is the player's and stays. Only the exact English forms count, and only with the
 * evaluation in brackets or the "was best." part, so a player's own "Mistake." alone stays.
 */
export function withoutComputerAnalysis(comment: string): string {
    const match = LICHESS_ANALYSIS_SENTENCE.exec(comment);
    if (!match || (match[1] === undefined && match[2] === undefined)) return comment;
    return comment.slice(match[0].length).trim();
}

/** A copy of the tree whose comments hold only the player's words (no analysis sentences). */
function playerCommentsTree(node: TreeNode): TreeNode {
    return {
        ...node,
        comment: withoutComputerAnalysis(node.comment),
        startingComment:
            node.startingComment === undefined
                ? undefined
                : withoutComputerAnalysis(node.startingComment),
        children: node.children.map(playerCommentsTree),
    };
}

/**
 * Characters of the player's comments in a game: every move's comment and every starting
 * comment, on the main line only or in the variations too. The parser has already taken engine
 * and clock markup out of them; the caller passes a tree without analysis sentences.
 */
export function commentChars(root: TreeNode, variations: boolean): number {
    let count = 0;
    const visit = (node: TreeNode) => {
        count += Array.from(node.comment.trim()).length;
        count += Array.from((node.startingComment ?? "").trim()).length;
        const children = variations ? node.children : node.children.slice(0, 1);
        for (const child of children) visit(child);
    };
    visit(root);
    return count;
}

/** A game of the run: what is sent, and what the review and the save need. */
export type HistoryGame = {
    /** The game's row in its source. */
    gameId: number;
    analysisKey: string;
    /** The game's text for the model, with every comment. */
    text: string;
    userSide: "white" | "black";
    /** Players, date, result, start position and main line as a game note keeps them. */
    snapshot: GameNoteBoardSnapshot;
};

/**
 * What the list of games read before keeps of a game: a digest of the text that is sent and the
 * user's side. A game whose comments changed is another text and qualifies again.
 */
export function readGameKey(game: Pick<HistoryGame, "text" | "userSide">): string {
    return digest64(`${game.userSide}|${game.text}`);
}

/** Why games were left out, and how many were looked at. */
export type HistoryCounts = {
    lookedAt: number;
    notOwn: number;
    noComments: number;
    hasNote: number;
    /** Read by an earlier run that stored no note for them. */
    readBefore: number;
    sameMoves: number;
    tooLong: number;
    unreadable: number;
};

export const EMPTY_HISTORY_COUNTS: HistoryCounts = {
    lookedAt: 0,
    notOwn: 0,
    noComments: 0,
    hasNote: 0,
    readBefore: 0,
    sameMoves: 0,
    tooLong: 0,
    unreadable: 0,
};

/** The last reason a game or the listing could not be read. */
export type HistoryReadError =
    | { kind: "error"; error: unknown }
    | { kind: "missing" }
    /** No moves, or a start position a game note cannot keep. */
    | { kind: "notStorable" };

export type HistoryScanOutcome =
    | {
          status: "done";
          games: HistoryGame[];
          counts: HistoryCounts;
          /** The last unreadable game's reason, shown with the count. */
          lastError: HistoryReadError | null;
      }
    | { status: "cancelled" }
    | { status: "failed"; error: HistoryReadError; counts: HistoryCounts }
    /** The query for existing notes failed; it never counts as "no note". */
    | { status: "notesFailed"; error: unknown; counts: HistoryCounts };

export interface HistoryScanDeps {
    getGames(
        database: DatabaseHandle,
        query: GameListQuery,
        options?: { signal?: AbortSignal },
    ): Promise<QueryResponse<NormalizedGame[]>>;
    getDbGame(
        database: DatabaseHandle,
        gameId: number,
        options?: { signal?: AbortSignal },
    ): Promise<DbGameLookup>;
    parsePgn(
        pgn: string,
        initialFen: string,
        options?: { signal?: AbortSignal },
    ): Promise<TreeState>;
    gameNotesExist(analysisKeys: string[]): Promise<boolean[]>;
}

/** What one listed game turned out to be. */
type Examined =
    | { kind: "candidate"; game: HistoryGame }
    | { kind: "left"; reason: "noComments" | "tooLong" }
    | { kind: "unreadable"; error: HistoryReadError }
    | { kind: "cancelled" };

async function examine(
    database: DatabaseHandle,
    row: NormalizedGame,
    userSide: "white" | "black",
    deps: HistoryScanDeps,
    signal: AbortSignal | undefined,
    sourceId: string | undefined,
): Promise<Examined> {
    let loaded: DbGameLookup;
    let tree: TreeState;
    try {
        loaded = await deps.getDbGame(database, row.id, { signal });
        if (signal?.aborted) return { kind: "cancelled" };
        if (loaded.kind !== "found") return { kind: "unreadable", error: { kind: "missing" } };
        tree = await deps.parsePgn(loaded.game.moves, loaded.game.fen, { signal });
    } catch (error) {
        if (signal?.aborted || isCancelledError(error)) return { kind: "cancelled" };
        return { kind: "unreadable", error: { kind: "error", error } };
    }
    if (signal?.aborted) return { kind: "cancelled" };
    const headers = { ...databaseGameHeaders(loaded.game), orientation: userSide };
    tree.headers = headers;
    // The same comments are counted and sent: the player's words, without the sentences of
    // Lichess's computer analysis (step 8, R2.1). The snapshot keeps the game as it is.
    const playerRoot = playerCommentsTree(tree.root);
    // Fewer comments in the whole game than the bound: the shorter text has no more.
    if (commentChars(playerRoot, true) < MIN_COMMENT_CHARS) {
        return { kind: "left", reason: "noComments" };
    }
    // Only the player's own words: the Coach's comments and line marks are left out.
    const written = commentedGameText(playerRoot, headers, "omit");
    if (!written) return { kind: "left", reason: "tooLong" };
    if (!written.variations && commentChars(playerRoot, false) < MIN_COMMENT_CHARS) {
        return { kind: "left", reason: "noComments" };
    }
    const snapshot = await buildGameNoteSnapshotFromTree({ root: tree.root, headers });
    if (!snapshot) return { kind: "unreadable", error: { kind: "notStorable" } };
    const origin = await originFromLoadedGame(sourceId, loaded.game);
    return {
        kind: "candidate",
        game: {
            gameId: row.id,
            analysisKey: await computeAnalysisKeyFromRoot(tree.root),
            text: written.text,
            userSide,
            snapshot: origin ? { ...snapshot, ...origin } : snapshot,
        },
    };
}

/**
 * Looks through `database` newest first with step 1's listing and loads the user's games one by
 * one until it has looked at 2,000 games or found 200 that qualify (H1): the user's by step 1's
 * rule, at least 40 characters of comment in the text that is sent, no game note for its analysis
 * key, not in `readBefore` (`readGameKey`) and no earlier game of this run with the same key. Unreadable games are counted; ten in a
 * row, or an end with unreadable games and none loaded, fail the listing. A failed query for
 * existing notes fails it too.
 */
export async function scanGameHistory(
    database: DatabaseHandle,
    ownNames: ReadonlySet<string>,
    deps: HistoryScanDeps,
    {
        signal,
        onProgress,
        sourceId,
        readBefore,
    }: {
        signal?: AbortSignal;
        onProgress?: (counts: HistoryCounts, found: number) => void;
        sourceId?: string;
        /** Games an earlier run read without a stored note; they are left out and counted. */
        readBefore?: ReadonlySet<string>;
    } = {},
): Promise<HistoryScanOutcome> {
    const counts: HistoryCounts = { ...EMPTY_HISTORY_COUNTS };
    const games: HistoryGame[] = [];
    const pending: HistoryGame[] = [];
    const seenKeys = new Set<string>();
    let lastError: HistoryReadError | null = null;
    let unreadableInARow = 0;
    let loadedAny = false;
    // Set from the listing's callback, which control-flow narrowing does not follow.
    let ending = null as HistoryScanOutcome | null;

    const report = () => onProgress?.({ ...counts }, games.length);

    /** Asks which pending games have a note; `false` when the query failed (the run ends). */
    const flush = async (): Promise<boolean> => {
        if (pending.length === 0) return true;
        const batch = pending.splice(0, pending.length);
        let exists: boolean[];
        try {
            exists = await deps.gameNotesExist(batch.map((game) => game.analysisKey));
            if (signal?.aborted) {
                ending = { status: "cancelled" };
                return false;
            }
        } catch (error) {
            ending = signal?.aborted
                ? { status: "cancelled" }
                : { status: "notesFailed", error, counts: { ...counts } };
            return false;
        }
        if (exists.length !== batch.length) {
            ending = { status: "notesFailed", error: "invalidInput", counts: { ...counts } };
            return false;
        }
        batch.forEach((game, index) => {
            if (exists[index]) counts.hasNote += 1;
            else if (readBefore?.has(readGameKey(game))) counts.readBefore += 1;
            else games.push(game);
        });
        report();
        return true;
    };

    const outcome = await walkSourceListing(
        database,
        deps,
        async (row) => {
            counts.lookedAt += 1;
            const side = matchUserSide(row.white, row.black, ownNames);
            if (!side) {
                counts.notOwn += 1;
                report();
                return "continue";
            }
            const examined = await examine(database, row, side, deps, signal, sourceId);
            if (examined.kind === "cancelled") {
                ending = { status: "cancelled" };
                return "stop";
            }
            if (examined.kind === "unreadable") {
                counts.unreadable += 1;
                lastError = examined.error;
                unreadableInARow += 1;
                report();
                if (unreadableInARow >= MAX_UNREADABLE_IN_A_ROW) {
                    ending = { status: "failed", error: examined.error, counts: { ...counts } };
                    return "stop";
                }
                return "continue";
            }
            loadedAny = true;
            unreadableInARow = 0;
            if (examined.kind === "left") {
                counts[examined.reason] += 1;
                report();
                return "continue";
            }
            if (seenKeys.has(examined.game.analysisKey)) {
                // Newest first: the game kept is the newer one (D6).
                counts.sameMoves += 1;
                report();
                return "continue";
            }
            seenKeys.add(examined.game.analysisKey);
            pending.push(examined.game);
            report();
            // A batch never holds more games than could still qualify.
            const room = Math.min(MAX_EXISTS_QUERY_KEYS, MAX_QUALIFYING_GAMES - games.length);
            if (pending.length >= room) {
                if (!(await flush())) return "stop";
                if (games.length >= MAX_QUALIFYING_GAMES) return "stop";
            }
            return "continue";
        },
        { maxGames: MAX_LOOKED_AT_GAMES, signal },
    );

    if (ending) return ending;
    if (outcome.status === "cancelled" || signal?.aborted) return { status: "cancelled" };
    if (outcome.status === "ok" && outcome.unreadableRows > 0) {
        // Rows of the listing that could not be read were looked at and could not be read.
        counts.lookedAt += outcome.unreadableRows;
        counts.unreadable += outcome.unreadableRows;
        lastError = { kind: "error", error: outcome.lastRowError };
    }
    if (outcome.status === "failed") {
        return {
            status: "failed",
            error: { kind: "error", error: outcome.error },
            counts: { ...counts },
        };
    }
    if (!(await flush())) return ending ?? { status: "cancelled" };
    if (counts.unreadable > 0 && !loadedAny && lastError) {
        // Not one game could be read: the source is the problem, not "no game qualifies".
        return { status: "failed", error: lastError, counts: { ...counts } };
    }
    return { status: "done", games, counts: { ...counts }, lastError };
}
