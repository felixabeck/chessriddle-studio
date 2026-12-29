import { parseSan } from "chessops/san";
import type { PersonalToolCall, PersonalToolOutcome, ReportPosition } from "@/bindings";
import { normalizeEngineOptions } from "@/components/engines/engineOptions";
import { normalizeError, warnSafely } from "@/platform/errors";
import type { Atoms } from "@/state/aiTurnController";
import { activeUserReportsAtom, enginesAtom, reportSettingsAtom } from "@/state/atoms";
import { pickReportEngine, type ReportGoMode } from "@/state/reportSettings";
import { uciNormalize } from "@/utils/chess";
import { positionFromFen } from "@/utils/chessops";
import { type LocalEngine, withWinDrawLoss } from "@/utils/engines";
import { analyzeMove, isAnalyzed } from "@/components/panels/analysis/moveAnalysis";
import { CP_CEILING, normalizeScore } from "@/utils/score";
import { clean, error, ok } from "./personalToolAnswer";
import { scoreText } from "./repertoireCheckTools";

type ConfirmCall = Extract<PersonalToolCall, { kind: "confirmRepertoireMoves" }>;
type RepertoireMove = ConfirmCall["moves"][number];

/** Its own name, so closing a board tab or a background review never ends the search. */
const CONFIRM_TAB = "coach-confirm-repertoire";
const SEARCH_MS = 2_000;
const GO_MODE: ReportGoMode = { t: "Time", c: SEARCH_MS };
/** No move is started after this much of the call's 20 seconds (`TOOL_DEADLINE_MS`). */
export const LAST_START_MS = 13_000;
/** A search that overruns ends here, so the finished moves are still answered in time. */
export const LAST_END_MS = 18_000;

const NOT_CHECKED = "not checked: the time for one call was used up; ask again for it";

/** The evaluation of a searched position in centipawns from the player's side, or `null`. */
function playerScore({ best, terminal }: ReportPosition, color: "white" | "black") {
    const cp =
        terminal === "checkmate"
            ? // Only the player's own move leads to the position.
              CP_CEILING
            : terminal === "draw"
              ? 0
              : best.length > 0
                ? normalizeScore(best[0].score.value, color)
                : null;
    return cp === null ? null : { cp, decisive: Math.abs(cp) >= CP_CEILING };
}

async function confirmMove(
    engine: LocalEngine,
    { fen, san }: RepertoireMove,
    signal: AbortSignal,
): Promise<string> {
    const [position] = positionFromFen(fen);
    const move = position && parseSan(position, san);
    if (!move) return "not checked: the move could not be read";
    const positions = await analyzeMove({
        tab: CONFIRM_TAB,
        engine,
        goMode: GO_MODE,
        fen,
        uci: uciNormalize(position, move),
        uciOptions: withWinDrawLoss(normalizeEngineOptions(engine.settings ?? [])),
        signal,
    });
    if (positions === null) return NOT_CHECKED;
    if (!isAnalyzed(positions)) return "not checked: the engine gave no evaluation";
    const [before, after] = positions;
    const best = playerScore(before, position.turn);
    const own = playerScore(after, position.turn);
    if (!best || !own) return "not checked: the engine gave no evaluation";
    const loss = Math.max(0, best.cp - own.cp) / 100;
    const depth = after.best[0]?.depth;
    return `${scoreText(own)}; the engine's best move is ${before.best[0].sanMoves[0]} ${scoreText(best)}; loses ${loss.toFixed(2)}; depth ${before.best[0].depth}${depth === undefined ? "" : ` before and ${depth} after the move`}`;
}

/**
 * Has the player's report engine look at a few repertoire moves within the call. It counts as an
 * analysis of the player, so the background review yields; while one of theirs runs it is refused.
 * Nothing is stored.
 */
export async function confirmRepertoireMoves(
    atoms: Pick<Atoms, "get" | "set">,
    { moves }: ConfirmCall,
    signal: AbortSignal,
): Promise<PersonalToolOutcome> {
    const engines = atoms.get(enginesAtom);
    if (!engines) return error("unavailable");
    const engine = pickReportEngine(atoms.get(reportSettingsAtom).engine, engines);
    if (!engine) {
        return ok(
            "No chess engine is installed, so nothing was checked: the player can add one on the Engines page.",
        );
    }
    if (atoms.get(activeUserReportsAtom) > 0) {
        return ok("Nothing was checked: a game report of the player is running. Ask again later.");
    }
    const started = Date.now();
    const lines: string[] = [];
    atoms.set(activeUserReportsAtom, (count) => count + 1);
    try {
        for (const move of moves) {
            const spent = Date.now() - started;
            if (signal.aborted) return error("tooSlow");
            if (spent > LAST_START_MS) {
                lines.push(`- ${move.san}: ${NOT_CHECKED}`);
                continue;
            }
            const overrun = AbortSignal.timeout(LAST_END_MS - spent);
            let result: string;
            try {
                result = await confirmMove(engine, move, AbortSignal.any([signal, overrun]));
            } catch (cause) {
                if (signal.aborted) return error("tooSlow");
                if (overrun.aborted) result = NOT_CHECKED;
                else {
                    warnSafely(
                        `personal Coach: a repertoire move was not confirmed: ${normalizeError(cause).message}`,
                    );
                    result = "not checked: the engine failed";
                }
            }
            // An abort between the two native commands rejects nothing.
            if (signal.aborted) return error("tooSlow");
            lines.push(`- ${move.san} in ${move.fen}: ${result}`);
        }
    } finally {
        atoms.set(activeUserReportsAtom, (count) => Math.max(0, count - 1));
    }
    return ok(
        [
            `${clean(engine.name)}, ${SEARCH_MS / 1000} seconds per position, from the player's side:`,
            ...lines,
            "A short search: a small difference is no verdict.",
        ].join("\n"),
    );
}
