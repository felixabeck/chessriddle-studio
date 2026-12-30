import { type Color, parseUci } from "chessops";
import { makeFen } from "chessops/fen";
import { z } from "zod";
import type { BestMoves, EngineOptions, GoMode, ScoreValue } from "@/bindings";
import { remoteHttp } from "@/platform/http";
import { positionFromFen } from "../chessops";
import { getBoardState } from "../treeReducer";
import { replayUciMoves } from "../chess";
import { engineMultiPv } from "../engines";
import { LruCache } from "../lruCache";

const endpoint = "https://www.chessdb.cn/cdb.php";

/** Chances in percent, seen from White like every score in the app. */
export type ChessDBChances = { white: number; draw: number; black: number };

export type ChessDBLine = BestMoves & {
    /** `retrievedAt`: when ChessDB gave the score, in milliseconds since the epoch. */
    chessdb?: { note: string; chances?: ChessDBChances; retrievedAt: number };
};

export type ChessDBOutcome = [number, ChessDBLine[]] | { type: "not-in-database" } | null;

const chessDbMoveSchema = z.object({
    uci: z.string(),
    san: z.string(),
    score: z.number(),
    rank: z.number(),
    note: z.string(),
    // Percentages for the side to move, sent as text.
    winrate: z.string().optional(),
    drawrate: z.string().optional(),
    lossrate: z.string().optional(),
});
const statusSchema = z.object({ status: z.string() }).passthrough();
const nonOkSchema = z.object({ status: z.string().refine((status) => status !== "ok") });
const allOkSchema = z.object({
    status: z.literal("ok"),
    moves: z.array(chessDbMoveSchema),
});
const bestOkSchema = z.object({
    status: z.literal("ok"),
    score: z.number(),
    pv: z.array(z.string()),
    pvSAN: z.array(z.string()),
});
const allResponseSchema = statusSchema.pipe(z.union([allOkSchema, nonOkSchema]));
const bestResponseSchema = statusSchema.pipe(z.union([bestOkSchema, nonOkSchema]));

/**
 * ChessDB goes on analysing, so its scores change: an older answer is asked for again. The
 * Coach's texts say "an hour" (`repertoireCheckTools.ts`, `repertoire_check_tools.rs`).
 */
export const CHESSDB_FRESH_MS = 60 * 60 * 1000;
// Each action retains at most 128 positions (256 entries total), plus bounded pending requests.
export const CHESSDB_CACHE_CAPACITY = 128;
export const CHESSDB_MAX_IN_FLIGHT = 128;
export const CHESSDB_QUEUE_CAPACITY = 128;
// Cap displayed lines and concurrent child PV requests to match LinesSlider's 1..5 policy.
export const CHESSDB_MAX_MULTIPV = 5;

type Retrieved<T> = { value: T; retrievedAt: number };

class PositionRequests<T> {
    private cache = new LruCache<string, Retrieved<T>>(CHESSDB_CACHE_CAPACITY);
    private pending = new Map<string, Promise<Retrieved<T>>>();

    get(
        fen: string,
        load: () => Promise<T>,
        cacheable: (value: T) => boolean,
    ): Promise<Retrieved<T>> {
        const key = getBoardState(fen);
        const cached = this.cache.get(key);
        if (cached && Date.now() - cached.retrievedAt < CHESSDB_FRESH_MS)
            return Promise.resolve(cached);
        const pending = this.pending.get(key);
        if (pending) return pending;
        if (this.pending.size >= CHESSDB_MAX_IN_FLIGHT)
            return Promise.reject(new Error("Too many pending ChessDB requests"));
        const request = load()
            .then((value) => {
                const retrieved = { value, retrievedAt: Date.now() };
                if (cacheable(value)) this.cache.set(key, retrieved);
                return retrieved;
            })
            .finally(() => this.pending.delete(key));
        this.pending.set(key, request);
        return request;
    }
}

/** Asks for the scored moves of the position `fen`; status and scores come back as ChessDB sent them. */
function requestMoves(fen: string, signal?: AbortSignal) {
    return remoteHttp.get(requestUrl("queryall", fen), { schema: allResponseSchema, signal });
}

/** A move ChessDB scored, with its own number from the side to move. */
export type ChessDbKnownMove = { uci: string; score: number };

export type ChessDbPositionAnswer =
    | { kind: "known"; moves: ChessDbKnownMove[] }
    | { kind: "unknown" }
    /** ChessDB answers this with HTTP 200 when an address asks too often. */
    | { kind: "rateLimited" }
    /** Any other status, or an answer without a legal scored move: nothing is known from it. */
    | { kind: "refused"; status: string };

/**
 * What ChessDB knows about a position (`getBoardState`), for a check of many positions: one request,
 * outside the panel's session cache, and never a request to analyse an unknown position. Rejects
 * with an `HttpError`.
 */
export async function queryKnownMoves(
    boardState: string,
    signal: AbortSignal,
): Promise<ChessDbPositionAnswer> {
    const fen = `${boardState} 0 1`;
    const response = await requestMoves(fen, signal);
    if (response.status === "unknown") return { kind: "unknown" };
    if (response.status === "rate limit exceeded") return { kind: "rateLimited" };
    const [position] = positionFromFen(fen);
    const answered = "moves" in response ? response.moves : [];
    const moves = answered.flatMap((known: ChessDbKnownMove) => {
        const move = parseUci(known.uci);
        // Kept natively as a whole number, which is what ChessDB sends.
        return move && position?.isLegal(move)
            ? [{ uci: known.uci, score: Math.round(known.score) }]
            : [];
    });
    return moves.length > 0
        ? { kind: "known", moves }
        : { kind: "refused", status: response.status };
}

const moveLists = new PositionRequests<z.infer<typeof allResponseSchema>>();
const childPvs = new PositionRequests<z.infer<typeof bestResponseSchema>>();
const queuedPositions = new Set<string>();

function requestUrl(action: string, fen: string) {
    const url = new URL(endpoint);
    url.searchParams.set("action", action);
    url.searchParams.set("json", "1");
    url.searchParams.set("board", fen);
    if (action === "querypv") url.searchParams.set("stable", "1");
    return url.toString();
}

function queuePosition(fen: string) {
    const key = getBoardState(fen);
    const queued = queuedPositions.has(key);
    queuedPositions.delete(key);
    queuedPositions.add(key);
    if (queuedPositions.size > CHESSDB_QUEUE_CAPACITY) {
        const oldest = queuedPositions.values().next().value;
        if (oldest !== undefined) queuedPositions.delete(oldest);
    }
    if (!queued)
        void remoteHttp.get(requestUrl("queue", fen), { schema: statusSchema }).catch(() => {});
}

/**
 * The ranked moves with their stored continuations. `onRanked` gets the same lines one move long as
 * soon as the scores are known, before the continuations are asked for.
 */
export async function getBestMoves(
    _tab: string,
    _goMode: GoMode,
    options: EngineOptions,
    onRanked?: (lines: ChessDBLine[]) => void,
): Promise<ChessDBOutcome> {
    const [pos] = positionFromFen(options.fen);
    if (!pos) {
        return null;
    }
    for (const uci of options.moves) {
        const m = parseUci(uci);
        if (!m || !pos.isLegal(m)) {
            return null;
        }
        pos.play(m);
    }
    const fen = makeFen(pos.toSetup());
    const { value: response, retrievedAt } = await moveLists.get(
        fen,
        () => requestMoves(fen),
        (value) => "moves" in value && value.moves.length > 0,
    );
    if (response.status === "unknown" || ("moves" in response && response.moves.length === 0)) {
        queuePosition(fen);
        return { type: "not-in-database" };
    }
    if (!("moves" in response)) throw new Error(`ChessDB lookup failed (${response.status})`);
    const multipv = Math.min(CHESSDB_MAX_MULTIPV, engineMultiPv(options.extraOptions));
    const ranked = response.moves.slice(0, multipv).flatMap((move, i) => {
        const child = pos.clone();
        const { uciMoves, sanMoves } = replayUciMoves(child, [move.uci]);
        if (uciMoves.length === 0) return [];
        const line: ChessDBLine = {
            score: {
                value: chessDBevalToScore(pos.turn === "black" ? -move.score : move.score),
                wdl: null,
            },
            nodes: 0n,
            // ChessDB searches nothing. Its PV "depth" is only the length of the stored line.
            depth: 0,
            multipv: i + 1,
            nps: 0n,
            sanMoves,
            uciMoves,
            chessdb: { note: move.note, chances: chessDbChances(move, pos.turn), retrievedAt },
        };
        return [{ child, line }];
    });
    onRanked?.(ranked.map(({ line }) => line));
    const lines = await Promise.all(
        ranked.map(async ({ child, line }): Promise<ChessDBLine> => {
            const childFen = makeFen(child.toSetup());
            try {
                const { value: pv } = await childPvs.get(
                    childFen,
                    () =>
                        remoteHttp.get(requestUrl("querypv", childFen), {
                            schema: bestResponseSchema,
                        }),
                    (value) => "pv" in value,
                );
                if (!("pv" in pv)) return line;
                const continuation = replayUciMoves(child, pv.pv);
                return {
                    ...line,
                    uciMoves: [...line.uciMoves, ...continuation.uciMoves],
                    sanMoves: [...line.sanMoves, ...continuation.sanMoves],
                };
            } catch {
                // A missing child PV leaves the ranked move available.
                return line;
            }
        }),
    );
    return [100, lines];
}

function percentage(value: string | undefined): number | null {
    const number = value?.trim() ? Number(value) : Number.NaN;
    return number >= 0 && number <= 100 ? number : null;
}

function chessDbChances(
    move: z.infer<typeof chessDbMoveSchema>,
    turn: Color,
): ChessDBChances | undefined {
    const win = percentage(move.winrate);
    const draw = percentage(move.drawrate);
    const loss = percentage(move.lossrate);
    if (win === null || draw === null || loss === null) return undefined;
    return turn === "white" ? { white: win, draw, black: loss } : { white: loss, draw, black: win };
}

/** Beyond this ChessDB's number tells a mate or a tablebase result, not an evaluation. */
export const CHESSDB_DECISIVE_SCORE = 150_00;

function chessDBevalToScore(score: number): ScoreValue {
    if (Math.abs(score) > 250_00) {
        return {
            type: "mate",
            value: Math.floor((300_00 - Math.abs(score) + 1) / 2) * (score > 0 ? 1 : -1),
        };
    }
    if (Math.abs(score) > 200_00) {
        return {
            type: "dtz",
            value: (250_00 - Math.abs(score)) * (score > 0 ? 1 : -1),
        };
    }
    if (Math.abs(score) > CHESSDB_DECISIVE_SCORE) {
        return {
            type: "dtz",
            value: (200_00 - Math.abs(score)) * (score > 0 ? 1 : -1),
        };
    }

    return { type: "cp", value: score };
}
