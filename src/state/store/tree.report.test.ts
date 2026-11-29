import { produce } from "immer";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { ReportPosition } from "@/bindings";
import type { ReportMarksMode } from "@/state/reportSettings";
import { ANNOTATION_INFO, type BasicAnnotation } from "@/utils/annotation";
import { getMainLine, reportRootFingerprint } from "@/utils/chess";
import { type DerivedReport, resolveMainlineJudgements } from "@/utils/gameReview";
import {
    applyDerivedReport,
    captureReportOwner,
    closeTreeStore,
    createTreeStore,
    invalidateReportOwner,
    onReportOwnerClosed,
    restoreReportOwner,
    waitForReportOwner,
} from "./tree";

const createdTabs: string[] = [];

function makeStore(tab: string, moves: string[]) {
    createdTabs.push(tab);
    const store = createTreeStore(tab);
    if (moves.length > 0) {
        store.getState().makeMoves({ payload: moves, mainline: true });
    }
    return store;
}

function makeDerived(length: number): DerivedReport {
    return {
        evaluations: Array.from({ length }, (_, index) => ({
            score: { value: { type: "cp", value: 20 - index * 10 }, wdl: null },
            depth: 12,
        })),
        marks: Array.from({ length }, (_, index) => (index === 1 ? "??" : null)),
        facts: length > 1 ? [{ mainlineIndex: 1, kind: "decisive", betterLine: ["d4"] }] : [],
        missingEvaluations: 0,
    };
}

function makeReportPosition(uciMoves: string[]): ReportPosition {
    return {
        best: [
            {
                nodes: 1n,
                depth: 12,
                score: { value: { type: "cp", value: 30 }, wdl: null },
                uciMoves,
                sanMoves: uciMoves,
                multipv: 1,
                nps: 1n,
            },
        ],
        terminal: null,
        isSacrifice: false,
    };
}

afterEach(() => {
    for (const tab of createdTabs.splice(0)) closeTreeStore(tab);
    vi.restoreAllMocks();
});

describe("applyDerivedReport", () => {
    test("refuses a mismatched fingerprint without mutating the tree or summary", () => {
        const store = makeStore("derived-fingerprint", ["e4"]);
        const state = store.getState();
        const derived = makeDerived(2);

        const next = produce(state, (draft) => {
            const applied = applyDerivedReport(draft, derived, {
                fingerprint: "wrong-fingerprint",
                engine: "Stockfish",
                goMode: { t: "Time", c: 500 },
                marks: "all",
                lines: false,
                createdAt: 100,
            });
            expect(applied).toBe(false);
        });

        expect(next.root.score).toBeNull();
        expect(next.root.children[0].nags).toEqual([]);
        expect(next.report.summary).toBeUndefined();
    });

    test("refuses when derived evaluations or marks length differs from mainline length", () => {
        const store = makeStore("derived-lengths", ["e4"]);
        const state = store.getState();
        const fingerprint = reportRootFingerprint(state.root.fen, getMainLine(state.root));
        const valid = makeDerived(2);

        // Short evaluations
        produce(state, (draft) => {
            expect(
                applyDerivedReport(
                    draft,
                    { ...valid, evaluations: valid.evaluations.slice(0, 1) },
                    {
                        fingerprint,
                        engine: "Stockfish",
                        goMode: { t: "Time", c: 500 },
                        marks: "all",
                        lines: false,
                        createdAt: 100,
                    },
                ),
            ).toBe(false);
            expect(draft.root.score).toBeNull();
        });

        // Short marks
        produce(state, (draft) => {
            expect(
                applyDerivedReport(
                    draft,
                    { ...valid, marks: valid.marks.slice(0, 1) },
                    {
                        fingerprint,
                        engine: "Stockfish",
                        goMode: { t: "Time", c: 500 },
                        marks: "all",
                        lines: false,
                        createdAt: 100,
                    },
                ),
            ).toBe(false);
            expect(draft.root.score).toBeNull();
        });
    });

    test("refuses when request.positions length differs from mainline length", () => {
        const store = makeStore("derived-positions-len", ["e4"]);
        const state = store.getState();
        const fingerprint = reportRootFingerprint(state.root.fen, getMainLine(state.root));
        const derived = makeDerived(2);

        produce(state, (draft) => {
            expect(
                applyDerivedReport(draft, derived, {
                    fingerprint,
                    engine: "Stockfish",
                    goMode: { t: "Time", c: 500 },
                    marks: "all",
                    lines: true,
                    createdAt: 100,
                    positions: [makeReportPosition(["d2d4"])],
                }),
            ).toBe(false);
            expect(draft.root.score).toBeNull();
            expect(draft.report.summary).toBeUndefined();
        });
    });

    test("defaults absent request.novelty to notRequested without stripping an existing novelty mark", () => {
        const store = makeStore("derived-novelty-default", ["e4"]);
        const fingerprint = reportRootFingerprint(
            store.getState().root.fen,
            getMainLine(store.getState().root),
        );
        const derived = makeDerived(2);
        const noveltyNag = ANNOTATION_INFO.N.nag;

        const next = produce(store.getState(), (draft) => {
            draft.root.children[0].nags = [noveltyNag];
            const applied = applyDerivedReport(draft, derived, {
                fingerprint,
                engine: "Stockfish",
                goMode: { t: "Time", c: 500 },
                marks: "all",
                lines: false,
                createdAt: 200,
            });
            expect(applied).toBe(true);
        });

        // Novelty NAG preserved because novelty was notRequested; blunder NAG added.
        expect(next.root.children[0].nags).toContain(noveltyNag);
        expect(next.root.children[0].nags).toContain(ANNOTATION_INFO["??"].nag);
        expect(next.report.summary).toMatchObject({
            engine: "Stockfish",
            novelty: "notRequested",
            fingerprint,
            createdAt: 200,
        });
    });

    test("inserts no engine lines when lines is true but positions are omitted", () => {
        const store = makeStore("derived-lines-without-positions", ["e4"]);
        const state = store.getState();
        const fingerprint = reportRootFingerprint(state.root.fen, getMainLine(state.root));
        const derived = makeDerived(2);

        const next = produce(state, (draft) => {
            const applied = applyDerivedReport(draft, derived, {
                fingerprint,
                engine: "Stockfish",
                goMode: { t: "Time", c: 500 },
                marks: "all",
                lines: true,
                createdAt: 300,
            });
            expect(applied).toBe(true);
        });

        expect(next.root.children).toHaveLength(1);
        expect(next.root.score).toEqual(derived.evaluations[0].score);
        expect(next.root.children[0].nags).toContain(ANNOTATION_INFO["??"].nag);
        expect(next.report.summary?.facts).toEqual(derived.facts);
    });
});

describe("applyStoredReview", () => {
    test("applies derived scores, replaces basic marks while keeping other marks, marks dirty, and supports one-step undo and redo", () => {
        const store = makeStore("stored-review-undo-redo", ["e4", "e5"]);
        // Set a basic mark (!) and a non-basic mark (+-) and novelty (N) on move 1, and a basic mark (?) on move 2.
        store.getState().goToMove([0]);
        store.getState().setAnnotation("!");
        store.getState().setAnnotation("+-");
        store.getState().setAnnotation("N");
        store.getState().goToMove([0, 0]);
        store.getState().setAnnotation("?");
        store.getState().save();
        expect(store.getState().dirty).toBe(false);

        const fingerprint = reportRootFingerprint(
            store.getState().root.fen,
            getMainLine(store.getState().root),
        );
        const derived = makeDerived(3);
        const pastBefore = store.getState().history.past.length;

        const applied = store.getState().applyStoredReview(derived, {
            fingerprint,
            engine: "Stockfish 17",
            goMode: { t: "Time", c: 500 },
            marks: "all",
            createdAt: 1_700_000_000_000,
        });

        expect(applied).toBe(true);
        const after = store.getState();
        expect(after.dirty).toBe(true);
        expect(after.history.past.length).toBe(pastBefore + 1);
        expect(after.root.score).toEqual(derived.evaluations[0].score);
        expect(after.root.depth).toBe(12);
        // Move 1: old basic mark (!) replaced by ??, non-basic marks (+-, N) kept.
        expect(after.root.children[0].nags).toEqual([
            ANNOTATION_INFO["+-"].nag,
            ANNOTATION_INFO.N.nag,
            ANNOTATION_INFO["??"].nag,
        ]);
        // Move 2: old basic mark (?) removed because derived.marks[2] is null.
        expect(after.root.children[0].children[0].nags).toEqual([]);
        expect(after.report.summary).toEqual({
            engine: "Stockfish 17",
            goMode: { t: "Time", c: 500 },
            createdAt: 1_700_000_000_000,
            missingEvaluations: 0,
            novelty: "notRequested",
            fingerprint,
            judgement: [{ mainlineIndex: 1, mark: "??" }],
            facts: derived.facts,
        });

        // One undo restores marks, scores and clears the report summary.
        store.getState().undo();
        const undone = store.getState();
        expect(undone.root.score).toBeNull();
        expect(undone.root.children[0].nags).toEqual([
            ANNOTATION_INFO["!"].nag,
            ANNOTATION_INFO["+-"].nag,
            ANNOTATION_INFO.N.nag,
        ]);
        expect(undone.root.children[0].children[0].nags).toEqual([ANNOTATION_INFO["?"].nag]);
        expect(undone.report.summary).toBeNull();

        // Redo reapplies the stored review completely.
        store.getState().redo();
        const redone = store.getState();
        expect(redone.root.score).toEqual(derived.evaluations[0].score);
        expect(redone.root.children[0].nags).toEqual([
            ANNOTATION_INFO["+-"].nag,
            ANNOTATION_INFO.N.nag,
            ANNOTATION_INFO["??"].nag,
        ]);
        expect(redone.root.children[0].children[0].nags).toEqual([]);
        expect(redone.report.summary?.engine).toBe("Stockfish 17");
    });

    test("removes earlier report lines while keeping user variations", () => {
        const store = makeStore("stored-review-removes-report-lines", ["e4"]);
        // Add a user variation 1. d4 alongside the mainline 1. e4.
        store.getState().goToMove([]);
        store.getState().makeMove({ payload: "d4", mainline: false });
        const fingerprint = reportRootFingerprint(
            store.getState().root.fen,
            getMainLine(store.getState().root),
        );

        // Apply a regular report with lines=true to insert a report-origin variation (1. c4).
        store.getState().setReportOperationId("prior-report");
        const reportPositions: ReportPosition[] = [
            makeReportPosition(["c2c4"]),
            {
                best: [
                    {
                        nodes: 1n,
                        depth: 12,
                        score: { value: { type: "cp", value: -400 }, wdl: null },
                        uciMoves: ["e7e5"],
                        sanMoves: ["e5"],
                        multipv: 1,
                        nps: 1n,
                    },
                ],
                terminal: null,
                isSacrifice: false,
            },
        ];
        expect(
            store.getState().applyReport(
                { positions: reportPositions, novelty: { kind: "notRequested" } },
                {
                    operationId: "prior-report",
                    fingerprint,
                    engine: "Stockfish",
                    goMode: { t: "Time", c: 500 },
                    marks: "all",
                    lines: true,
                    createdAt: 100,
                },
            ),
        ).toBe(true);
        expect(store.getState().root.children.map((c) => c.san)).toEqual(["e4", "d4", "c4"]);
        expect(store.getState().root.children[2].reportLine).toBe(true);

        // Now apply a stored review: the report line (c4) is removed, the user variation (d4) stays.
        const applied = store.getState().applyStoredReview(makeDerived(2), {
            fingerprint,
            engine: "Stockfish 17",
            goMode: { t: "Time", c: 500 },
            marks: "all",
            createdAt: 200,
        });
        expect(applied).toBe(true);
        expect(store.getState().root.children.map((c) => c.san)).toEqual(["e4", "d4"]);
        expect(store.getState().report.summary?.createdAt).toBe(200);
    });

    test("is refused on a changed mainline without mutating state, dirty flag, or history", () => {
        const store = makeStore("stored-review-changed-mainline", ["e4"]);
        const originalFingerprint = reportRootFingerprint(
            store.getState().root.fen,
            getMainLine(store.getState().root),
        );
        // Mainline changes before accepting.
        store.getState().makeMove({ payload: "e5", mainline: true });
        store.getState().save();
        const pastBefore = store.getState().history.past.length;

        const applied = store.getState().applyStoredReview(makeDerived(2), {
            fingerprint: originalFingerprint,
            engine: "Stockfish 17",
            goMode: { t: "Time", c: 500 },
            marks: "all",
            createdAt: 300,
        });

        expect(applied).toBe(false);
        expect(store.getState().dirty).toBe(false);
        expect(store.getState().history.past.length).toBe(pastBefore);
        expect(store.getState().root.score).toBeNull();
        expect(store.getState().report.summary).toBeUndefined();
    });

    test("is refused while a report is running in the tab without mutating state, dirty flag, or history", () => {
        const store = makeStore("stored-review-running-report", ["e4"]);
        const fingerprint = reportRootFingerprint(
            store.getState().root.fen,
            getMainLine(store.getState().root),
        );
        store.getState().save();
        store.getState().setReportInProgress(true);
        const pastBefore = store.getState().history.past.length;

        const applied = store.getState().applyStoredReview(makeDerived(2), {
            fingerprint,
            engine: "Stockfish 17",
            goMode: { t: "Time", c: 500 },
            marks: "all",
            createdAt: 400,
        });

        expect(applied).toBe(false);
        expect(store.getState().dirty).toBe(false);
        expect(store.getState().history.past.length).toBe(pastBefore);
        expect(store.getState().root.score).toBeNull();
        expect(store.getState().report.summary).toBeUndefined();
    });
});

describe("onReportOwnerClosed and closeTreeStore listener dispatch", () => {
    test("notifies the active owner's listener when closing without prior invalidation", () => {
        const tab = "owner-direct-close";
        const owner = captureReportOwner(tab);
        const listener = vi.fn();
        onReportOwnerClosed(tab, owner, listener);

        expect(listener).not.toHaveBeenCalled();
        closeTreeStore(tab);
        expect(listener).toHaveBeenCalledTimes(1);
    });

    test("invokes the listener immediately when the owner is already closed or not current", () => {
        const tab = "owner-already-closed";
        const owner = captureReportOwner(tab);
        closeTreeStore(tab);

        const listener = vi.fn();
        const unregister = onReportOwnerClosed(tab, owner, listener);
        expect(listener).toHaveBeenCalledTimes(1);
        // Unregistering is a safe no-op and closing again does not re-fire.
        unregister();
        closeTreeStore(tab);
        expect(listener).toHaveBeenCalledTimes(1);
    });

    test("unregister removes the listener so closeTreeStore does not invoke it", () => {
        const tab = "owner-unregister";
        const owner = captureReportOwner(tab);
        const listener = vi.fn();
        const unregister = onReportOwnerClosed(tab, owner, listener);

        unregister();
        closeTreeStore(tab);
        expect(listener).not.toHaveBeenCalled();
    });

    test("an aborted close restored via restoreReportOwner does not notify the listener", () => {
        const tab = "owner-aborted-close";
        const owner = captureReportOwner(tab);
        const listener = vi.fn();
        const unregister = onReportOwnerClosed(tab, owner, listener);

        const invalidation = invalidateReportOwner(tab);
        restoreReportOwner(tab, invalidation);
        expect(listener).not.toHaveBeenCalled();

        // Still active: a later real close notifies once.
        closeTreeStore(tab);
        expect(listener).toHaveBeenCalledTimes(1);
        unregister();
    });

    test("registering after invalidateReportOwner waits for closeTreeStore instead of firing immediately", () => {
        const tab = "owner-register-during-close";
        const owner = captureReportOwner(tab);
        invalidateReportOwner(tab);

        const listener = vi.fn();
        onReportOwnerClosed(tab, owner, listener);
        expect(listener).not.toHaveBeenCalled();

        closeTreeStore(tab);
        expect(listener).toHaveBeenCalledTimes(1);
    });

    test("registering after invalidateReportOwner does not fire immediately or on restoreReportOwner", () => {
        const tab = "owner-register-during-aborted-close";
        const owner = captureReportOwner(tab);
        const invalidation = invalidateReportOwner(tab);

        const listener = vi.fn();
        onReportOwnerClosed(tab, owner, listener);
        expect(listener).not.toHaveBeenCalled();

        restoreReportOwner(tab, invalidation);
        expect(listener).not.toHaveBeenCalled();

        closeTreeStore(tab);
        expect(listener).toHaveBeenCalledTimes(1);
    });

    test("a throwing listener does not skip subsequent listeners or closing.decide(false)", async () => {
        const tab = "owner-throwing-listener";
        const owner = captureReportOwner(tab);
        const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
        const boom = new Error("listener boom");
        const first = vi.fn(() => {
            throw boom;
        });
        const second = vi.fn();
        onReportOwnerClosed(tab, owner, first);
        onReportOwnerClosed(tab, owner, second);

        invalidateReportOwner(tab);
        const waiting = waitForReportOwner(tab, owner);

        expect(() => closeTreeStore(tab)).not.toThrow();
        expect(first).toHaveBeenCalledTimes(1);
        expect(second).toHaveBeenCalledTimes(1);
        expect(consoleError).toHaveBeenCalledWith("Report owner close listener failed", boom);
        await expect(waiting).resolves.toBe(false);
    });
});

describe("stored judgement in report summary (F1)", () => {
    const makeDerivedWithMarks = (marks: (BasicAnnotation | null)[]): DerivedReport => ({
        evaluations: marks.map((_, index) => ({
            score: { value: { type: "cp", value: 20 - index * 10 }, wdl: null },
            depth: 12,
        })),
        marks,
        facts: [],
        missingEvaluations: 0,
    });

    test.each(["unmarked", "unannotated", "all", "none"] satisfies ReportMarksMode[])(
        "applying a review with marks mode %s writes the same sparse judgement in game order",
        (mode) => {
            const store = makeStore(`judgement-mode-${mode}`, ["e4", "e5", "Nf3", "Nc6"]);
            // User already marked move 1 with !.
            store.getState().goToMove([0]);
            store.getState().setAnnotation("!");

            const { root } = store.getState();
            const fingerprint = reportRootFingerprint(root.fen, getMainLine(root));
            const derived = makeDerivedWithMarks([null, "??", null, "?", "!"]);

            expect(
                store.getState().applyStoredReview(derived, {
                    fingerprint,
                    engine: "Stockfish 17",
                    goMode: { t: "Time", c: 500 },
                    marks: mode,
                    createdAt: 42,
                }),
            ).toBe(true);

            expect(store.getState().report.summary?.judgement).toEqual([
                { mainlineIndex: 1, mark: "??" },
                { mainlineIndex: 3, mark: "?" },
                { mainlineIndex: 4, mark: "!" },
            ]);
        },
    );

    test("applying a review with no engine marks stores an explicit empty judgement []", () => {
        const store = makeStore("judgement-empty", ["e4", "e5"]);
        const { root } = store.getState();
        const fingerprint = reportRootFingerprint(root.fen, getMainLine(root));
        const derived = makeDerivedWithMarks([null, null, null]);

        expect(
            store.getState().applyStoredReview(derived, {
                fingerprint,
                engine: "Stockfish 17",
                goMode: { t: "Time", c: 500 },
                marks: "none",
                createdAt: 42,
            }),
        ).toBe(true);

        const summary = store.getState().report.summary;
        expect(summary).toBeDefined();
        expect(summary && "judgement" in summary).toBe(true);
        expect(summary?.judgement).toEqual([]);
        expect(summary && "facts" in summary).toBe(false);
    });

    test("editing the main line invalidates the summary fingerprint so the judgement is unused", () => {
        const store = makeStore("judgement-edited", ["e4", "e5"]);
        const { root } = store.getState();
        const fingerprint = reportRootFingerprint(root.fen, getMainLine(root));
        const derived = makeDerivedWithMarks([null, "??", "!"]);

        expect(
            store.getState().applyStoredReview(derived, {
                fingerprint,
                engine: "Stockfish 17",
                goMode: { t: "Time", c: 500 },
                marks: "none",
                createdAt: 42,
            }),
        ).toBe(true);

        const beforeEdit = resolveMainlineJudgements({
            root: store.getState().root,
            summary: store.getState().report.summary,
            userSide: null,
        });
        expect(beforeEdit.hasCurrentJudgement).toBe(true);
        expect(beforeEdit.moves.map((m) => m.engineMark)).toEqual(["??", "!"]);

        // Append a move to the main line.
        store.getState().goToMove([0, 0]);
        store.getState().makeMove({ payload: "Nf3", mainline: true });

        const afterEdit = resolveMainlineJudgements({
            root: store.getState().root,
            summary: store.getState().report.summary,
            userSide: null,
        });
        expect(afterEdit.summaryCurrent).toBe(false);
        expect(afterEdit.hasCurrentJudgement).toBe(false);
        expect(afterEdit.moves.map((m) => m.engineMark)).toEqual([null, null, null]);
    });
});
