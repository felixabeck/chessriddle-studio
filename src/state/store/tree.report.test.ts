import { produce } from "immer";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { ReportMarksMode } from "@/state/reportSettings";
import { ANNOTATION_INFO, type BasicAnnotation } from "@/utils/annotation";
import { getMainLine, reportFingerprint, reportRootFingerprint } from "@/utils/chess";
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
});

describe("showStoredReview", () => {
    test("shows scores and marks with the summary, with no undo step and no unsaved change", () => {
        const store = makeStore("stored-review-shown", ["e4", "e5"]);
        store.getState().save();
        const { root } = store.getState();
        const fingerprint = reportRootFingerprint(root.fen, getMainLine(root));
        const derived = makeDerived(3);
        const pastBefore = store.getState().history.past.length;

        expect(
            store.getState().showStoredReview(derived, {
                fingerprint,
                engine: "Stockfish 17",
                goMode: { t: "Time", c: 500 },
                marks: "unmarked",
                lines: false,
                createdAt: 1_700_000_000_000,
            }),
        ).toBe(true);
        const after = store.getState();
        expect(after.dirty).toBe(false);
        expect(after.history.past.length).toBe(pastBefore);
        expect(after.root.score).toEqual(derived.evaluations[0].score);
        expect(after.root.depth).toBe(12);
        expect(after.root.children[0].nags).toEqual([ANNOTATION_INFO["??"].nag]);
        expect(after.report.summary).toEqual({
            engine: "Stockfish 17",
            goMode: { t: "Time", c: 500 },
            createdAt: 1_700_000_000_000,
            missingEvaluations: 0,
            novelty: "notRequested",
            fingerprint,
            judgement: [{ mainlineIndex: 1, mark: "??" }],
            facts: derived.facts,
            shownOnly: true,
            lines: false,
        });
    });

    test("keeps every variation, a report's better line included", () => {
        const store = makeStore("stored-review-keeps-lines", ["e4"]);
        store.getState().goToMove([]);
        store.getState().makeMove({ payload: "d4", mainline: false });
        store.setState(
            produce((state: ReturnType<typeof store.getState>) => {
                state.root.children[1].reportLine = true;
            }),
        );
        const { root } = store.getState();
        expect(
            store.getState().showStoredReview(makeDerived(2), {
                fingerprint: reportRootFingerprint(root.fen, getMainLine(root)),
                engine: "Stockfish 17",
                goMode: { t: "Time", c: 500 },
                marks: "unmarked",
                lines: false,
                createdAt: 200,
            }),
        ).toBe(true);
        expect(store.getState().root.children.map((c) => c.san)).toEqual(["e4", "d4"]);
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

        const applied = store.getState().showStoredReview(makeDerived(2), {
            fingerprint: originalFingerprint,
            engine: "Stockfish 17",
            goMode: { t: "Time", c: 500 },
            marks: "all",
            lines: false,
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

        const applied = store.getState().showStoredReview(makeDerived(2), {
            fingerprint,
            engine: "Stockfish 17",
            goMode: { t: "Time", c: 500 },
            marks: "all",
            lines: false,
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
                store.getState().showStoredReview(derived, {
                    fingerprint,
                    engine: "Stockfish 17",
                    goMode: { t: "Time", c: 500 },
                    marks: mode,
                    lines: false,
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
            store.getState().showStoredReview(derived, {
                fingerprint,
                engine: "Stockfish 17",
                goMode: { t: "Time", c: 500 },
                marks: "none",
                lines: false,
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
            store.getState().showStoredReview(derived, {
                fingerprint,
                engine: "Stockfish 17",
                goMode: { t: "Time", c: 500 },
                marks: "none",
                lines: false,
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

describe("a report on a game with moves added after its end", () => {
    const request = {
        engine: "Stockfish",
        goMode: { t: "Time", c: 500 },
        marks: "all",
        lines: true,
        createdAt: 100,
    } as const;

    test("covers the played moves and leaves the added ones as they are", () => {
        const store = makeStore("report-game-end", ["e4", "e5"]);
        store.getState().setGameEnd([0, 0]);
        const fingerprint = reportFingerprint(store.getState().root);
        store.getState().makeMoves({ payload: ["Nf3", "Nc6"], mainline: true });
        store.getState().goToMove([0, 0, 0]);
        store.getState().setAnnotation("!");
        const added = store.getState().root.children[0].children[0].children[0];

        const next = produce(store.getState(), (draft) => {
            const analysis = { ...request, fingerprint };
            expect(applyDerivedReport(draft, makeDerived(5), analysis)).toBe(false);
            expect(applyDerivedReport(draft, makeDerived(3), analysis)).toBe(true);
        });

        expect(next.report.summary?.fingerprint).toBe(reportFingerprint(next.root));
        expect(next.root.children[0].nags).toEqual([ANNOTATION_INFO["??"].nag]);
        expect(next.root.children[0].children[0].score).not.toBeNull();
        expect(next.root.children[0].children[0].children[0]).toEqual(added);
    });

    test("removes a line an earlier report hung after the end marked since then", () => {
        const store = makeStore("report-late-end", ["e4", "e5", "Nf3"]);
        const whole = reportFingerprint(store.getState().root);
        const derived: DerivedReport = {
            ...makeDerived(4),
            facts: [{ mainlineIndex: 3, kind: null, betterLine: ["Nc3"] }],
        };
        store.setState((state) =>
            produce(state, (draft) => {
                applyDerivedReport(draft, derived, { ...request, fingerprint: whole });
            }),
        );
        const end = () => store.getState().root.children[0].children[0];
        expect(end().children).toHaveLength(2);
        store.getState().setGameEnd([0, 0]);
        store.setState((state) =>
            produce(state, (draft) => {
                applyDerivedReport(draft, makeDerived(3), {
                    ...request,
                    fingerprint: reportFingerprint(state.root),
                });
            }),
        );
        expect(end().children.map((child) => child.san)).toEqual(["Nf3"]);
    });

    test("an annotation count steps through the played moves only", () => {
        const store = makeStore("report-jump-end", ["e4", "e5", "Nf3"]);
        store.getState().setGameEnd([0, 0]);
        for (const path of [[0], [0, 0, 0]]) {
            store.getState().goToMove(path);
            store.getState().setAnnotation("?");
        }
        store.getState().goToMove([0, 0, 0]);
        store.getState().makeMoves({ payload: ["Nc6", "Bb5"] });
        store.getState().setAnnotation("?");
        // From a played move and from an added one with a further mark ahead.
        for (const from of [[0], [0, 0, 0]]) {
            store.getState().goToMove(from);
            store.getState().goToAnnotation("?", "white");
            expect(store.getState().position).toEqual([0]);
        }
    });

    test("a run's result applies to the played moves", () => {
        const store = makeStore("report-run-end", ["e4", "e5"]);
        store.getState().setGameEnd([0, 0]);
        store.getState().goToMove([0, 0]);
        store.getState().makeMoves({ payload: ["Nf3"] });
        store.getState().save();
        store.getState().setReportOperationId("run");
        const position = {
            best: [
                {
                    nodes: 1n,
                    depth: 12,
                    score: { value: { type: "cp" as const, value: 20 }, wdl: null },
                    uciMoves: ["e2e4"],
                    sanMoves: [],
                    multipv: 1,
                    nps: 1n,
                },
            ],
            terminal: null,
            isSacrifice: false,
        };
        const applied = store.getState().applyReport(
            { positions: [position, position, position], novelty: { kind: "notRequested" } },
            {
                ...request,
                operationId: "run",
                fingerprint: reportFingerprint(store.getState().root),
            },
        );
        expect(applied).toBe(true);
        expect(store.getState().dirty).toBe(true);
        expect(store.getState().root.children[0].children[0].score).not.toBeNull();
        expect(store.getState().root.children[0].children[0].children[0].score).toBeNull();
    });

    test("takes a shown review off the moves behind an end marked since then", () => {
        const store = makeStore("report-shown-end", ["e4", "e5", "Nf3"]);
        const own = { score: { value: { type: "cp" as const, value: 77 }, wdl: null }, depth: 9 };
        store.setState((state) =>
            produce(state, (draft) => {
                Object.assign(draft.root.children[0].children[0].children[0], own, {
                    nags: [ANNOTATION_INFO.N.nag],
                });
            }),
        );
        const shown = { ...makeDerived(4), marks: [null, null, null, "?" as const], facts: [] };
        store.getState().showStoredReview(shown, {
            ...request,
            fingerprint: reportFingerprint(store.getState().root),
        });
        const tail = () => store.getState().root.children[0].children[0].children[0];
        expect(tail().nags).toEqual([ANNOTATION_INFO.N.nag, ANNOTATION_INFO["?"].nag]);
        expect(tail().score).not.toEqual(own.score);
        store.getState().setGameEnd([0, 0]);
        store.setState((state) =>
            produce(state, (draft) => {
                applyDerivedReport(draft, makeDerived(3), {
                    ...request,
                    fingerprint: reportFingerprint(state.root),
                });
            }),
        );
        expect(tail()).toMatchObject({ ...own, nags: [ANNOTATION_INFO.N.nag] });
        expect(tail().shownReview).toBeUndefined();
        expect(tail().reportMark).toBeUndefined();
    });
});
