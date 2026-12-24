import { describe, expect, test, vi } from "vitest";
import type { Token } from "@/bindings";

vi.mock("@/platform/tauri", () => ({ tauri: {} }));

const { getGameStats, getMainLine, getPlayedLine, parsePgnTokens, reportFingerprint } =
    await import("@/utils/chess");
const { buildKeyMomentItems, getMoveTimeUsage, resolveMainlineJudgements, summarizeGame } =
    await import("@/utils/gameReview");
const { computeAnalysisKeyFromRoot, computeStoredAnalysisKey } =
    await import("@/utils/coach/reviewDocuments");
const { reviewEvaluationsText } = await import("@/utils/coach/reviewEvaluations");
const { findMainlineNovelty } = await import("@/utils/gameReviewRepertoire");
const { ANNOTATION_INFO } = await import("@/utils/annotation");
const { createTreeStore } = await import("@/state/store/tree");
const { treeIteratorMainLine } = await import("@/utils/treeReducer");

const san = (value: string): Token => ({ type: "San", value });
const PLAYED = ["e4", "e5", "Nf3", "Nc6"];
const ADDED = ["Bb5", "a6"];

/** A finished game as it is read, with evaluations, then with `ADDED` played on at its end. */
function finishedGame({ added }: { added: boolean }) {
    const { tree } = parsePgnTokens([...PLAYED.map(san), { type: "Outcome", value: "1-0" }]);
    const store = createTreeStore(undefined, tree);
    if (added) {
        store.getState().goToEnd();
        store.getState().makeMoves({ payload: ADDED });
    }
    store.setState((state) => {
        const root = structuredClone(state.root);
        let value = 20;
        for (const { node, position } of treeIteratorMainLine(root)) {
            // The added moves are blunders: counted, they would change every number.
            value += position.length > PLAYED.length ? 600 : 10;
            node.score = { value: { type: "cp", value }, wdl: null };
            node.depth = 12;
            node.clock = 300 - position.length;
            if (position.length > PLAYED.length)
                node.nags = [ANNOTATION_INFO["??"].nag, ANNOTATION_INFO.N.nag];
        }
        return { root };
    });
    return store;
}

const HEADERS = {
    site: "?",
    time_control: "300+0",
    white_time_control: null,
    black_time_control: null,
};
const LIMIT = { engine: "Stockfish", goMode: { t: "Depth", c: 12 } } as const;

function report(root: ReturnType<ReturnType<typeof finishedGame>["getState"]>["root"]) {
    const summary = { fingerprint: reportFingerprint(root), judgement: [] };
    const judgements = resolveMainlineJudgements({ root, summary, userSide: "white" });
    const timeUsage = getMoveTimeUsage(root, HEADERS);
    const gameSummary = summarizeGame(root);
    return {
        fingerprint: summary.fingerprint,
        stats: getGameStats(root),
        judgements,
        timeUsage,
        gameSummary,
        moments: buildKeyMomentItems({
            root,
            judgements,
            facts: undefined,
            gameSummary,
            timeUsage,
        }),
        evaluations: reviewEvaluationsText(root, LIMIT),
        novelty: findMainlineNovelty(root),
    };
}

describe("moves added after the end of a game", () => {
    test("change nothing a report says about the game", () => {
        const asPlayed = finishedGame({ added: false }).getState().root;
        const withAdded = finishedGame({ added: true }).getState().root;
        expect(getMainLine(withAdded)).toHaveLength(PLAYED.length + ADDED.length);
        expect(getPlayedLine(withAdded)).toEqual(getMainLine(asPlayed));
        expect(report(withAdded)).toEqual(report(asPlayed));
    });

    test("count as moves of the game once its end mark is cleared", () => {
        const store = finishedGame({ added: true });
        store.getState().clearGameEnd();
        const { root } = store.getState();
        const cleared = report(root);
        expect(getPlayedLine(root)).toEqual(getMainLine(root));
        expect(cleared.judgements.moves).toHaveLength(PLAYED.length + ADDED.length);
        expect(cleared.timeUsage.moves).toHaveLength(PLAYED.length + ADDED.length);
        expect(cleared.stats.white.annotations["??"]).toBe(1);
        expect(cleared.moments).not.toEqual([]);
        expect(cleared.novelty?.mainlineIndex).toBe(PLAYED.length + 1);
    });

    test("leave the stored analysis findable and the game's own identity the whole main line", async () => {
        const asPlayed = finishedGame({ added: false }).getState().root;
        const withAdded = finishedGame({ added: true }).getState().root;
        const played = await computeAnalysisKeyFromRoot(asPlayed);
        expect(await computeStoredAnalysisKey(asPlayed)).toBe(played);
        expect(await computeStoredAnalysisKey(withAdded)).toBe(played);
        expect(await computeAnalysisKeyFromRoot(withAdded)).not.toBe(played);
    });
});
