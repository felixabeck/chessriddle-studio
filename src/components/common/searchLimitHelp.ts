import { parseUci } from "chessops";
import { normalizeMove } from "chessops/chess";
import type { TFunction } from "i18next";
import type { GoMode } from "@/bindings";
import { positionFromFen } from "@/utils/chessops";
import { formatDuration } from "@/utils/timeControl";

/** Where the search-limit control is shown; each place explains the limit in its own terms. */
export type SearchLimitContext = "report" | "opponent" | "analysis" | "engineDefault";

/** The limit kind the control shows: a missing limit reads as Time in a game, otherwise Infinite. */
export function displayedGoKind(goMode: GoMode | null, gameMode?: boolean): GoMode["t"] {
    return goMode?.t ?? (gameMode ? "Time" : "Infinite");
}

/**
 * How many positions a game report searches: the start position and the position after every
 * main-line move, except finished ones (checkmate, stalemate, insufficient material), which the
 * native report never searches. `null` when the start position or a move cannot be replayed.
 */
export function reportSearchedPositions(
    initialFen: string,
    moves: readonly string[],
): number | null {
    const [position] = positionFromFen(initialFen);
    if (!position) return null;
    let count = position.isEnd() ? 0 : 1;
    for (const uci of moves) {
        const parsed = parseUci(uci);
        if (!parsed) return null;
        const move = normalizeMove(position, parsed);
        if (!position.isLegal(move)) return null;
        position.play(move);
        if (!position.isEnd()) count += 1;
    }
    return count;
}

function analysisHelp(t: TFunction, kind: GoMode["t"]): string | null {
    switch (kind) {
        case "Time":
            return t("GoMode.Help.Analysis.Time");
        case "Depth":
            return t("GoMode.Help.Analysis.Depth");
        case "Nodes":
            return t("GoMode.Help.Analysis.Nodes");
        case "Infinite":
            return t("GoMode.Help.Analysis.Infinite");
        case "PlayersTime":
            return null;
    }
}

function reportTimeHelp(t: TFunction, goMode: GoMode | null, positions: number | null): string {
    const sentence = t("GoMode.Help.Report.Time");
    // A missing limit is displayed as Time but has no milliseconds to estimate from.
    if (goMode?.t !== "Time" || positions === null || positions <= 0) return sentence;
    const seconds = Math.ceil((positions * goMode.c) / 1000);
    const estimate = t("GoMode.Help.Report.Estimate", { duration: formatDuration(seconds, t) });
    return `${sentence} ${estimate}`;
}

/**
 * The help line under the search-limit control for the kind it currently shows, or `null` when
 * that kind has nothing to explain here. `positions` feeds the report's duration estimate.
 */
export function searchLimitHelp(
    t: TFunction,
    context: SearchLimitContext,
    goMode: GoMode | null,
    options: { gameMode?: boolean; positions?: number | null } = {},
): string | null {
    const kind = displayedGoKind(goMode, options.gameMode);
    switch (context) {
        case "report":
            switch (kind) {
                case "Time":
                    return reportTimeHelp(t, goMode, options.positions ?? null);
                case "Depth":
                    return t("GoMode.Help.Report.Depth");
                case "Nodes":
                    return t("GoMode.Help.Report.Nodes");
                default:
                    return null;
            }
        case "opponent":
            switch (kind) {
                case "Time":
                    return t("GoMode.Help.Opponent.Time");
                case "Depth":
                    return t("GoMode.Help.Opponent.Depth");
                case "Nodes":
                    return t("GoMode.Help.Opponent.Nodes");
                default:
                    return null;
            }
        case "analysis":
            return analysisHelp(t, kind);
        case "engineDefault": {
            const analysis = analysisHelp(t, kind);
            return analysis === null ? null : `${t("GoMode.Help.EngineDefault")} ${analysis}`;
        }
    }
}
