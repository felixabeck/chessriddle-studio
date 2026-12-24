import { afterEach, describe, expect, test, vi } from "vitest";
import { getMainLine, hasUnsavedReview, reportRootFingerprint, serializeTree } from "@/utils/chess";
import type { BasicAnnotation } from "@/utils/annotation";
import type { DerivedReport } from "@/utils/gameReview";
import { defaultTree, getNodeAtPath, type TreeNode } from "@/utils/treeReducer";
import { createTreeStore, nextContinuation, type TreeStore } from "./tree";

vi.mock("@/utils/sound", () => ({ playSound: vi.fn() }));
afterEach(() => vi.restoreAllMocks());

type Fact = { index: number; line: string[] };

function derivedFor(length: number, facts: Fact[]): DerivedReport {
    const marks: (BasicAnnotation | null)[] = Array.from({ length }, () => null);
    for (const { index } of facts) marks[index] = "??";
    return {
        evaluations: Array.from({ length }, (_, index) => ({
            score: { value: { type: "cp", value: 20 + index }, wdl: null },
            depth: 18,
        })),
        marks,
        facts: facts.map(({ index, line }) => ({
            mainlineIndex: index,
            kind: null,
            betterLine: line,
        })),
        missingEvaluations: 0,
    };
}

function show(store: TreeStore, facts: Fact[], lines = true): boolean {
    const { root } = store.getState();
    const moves = getMainLine(root);
    return store.getState().showStoredReview(derivedFor(moves.length + 1, facts), {
        fingerprint: reportRootFingerprint(root.fen, moves),
        engine: "Stockfish",
        goMode: { t: "Time", c: 500 },
        marks: "unmarked",
        lines,
        createdAt: 1,
    });
}

/** 1.e4 e5 2.Qh5 Nc6, saved, with a shown better line 2.Nf3 Nc6 3.Bb5. */
function reviewed(facts: Fact[] = [{ index: 3, line: ["Nf3", "Nc6", "Bb5"] }]): TreeStore {
    const store = createTreeStore();
    store.getState().makeMoves({ payload: ["e4", "e5", "Qh5", "Nc6"] });
    store.getState().goToMove([]);
    store.getState().save();
    expect(show(store, facts)).toBe(true);
    return store;
}

const sans = (node: TreeNode) => node.children.map((child) => child.san);
const at = (store: TreeStore, path: number[]) => getNodeAtPath(store.getState().root, path);
const pgn = (store: TreeStore) => serializeTree(store.getState());

describe("a stored review's better lines", () => {
    test("show in the tree with the position's evaluation and are not saved", () => {
        const store = reviewed();
        const line = at(store, [0, 0, 1]);
        expect(line).toMatchObject({
            san: "Nf3",
            halfMoves: 3,
            reportLine: true,
            shownLine: true,
            depth: 18,
        });
        expect(line.score?.value.value).toBe(22);
        expect(sans(line)).toEqual(["Nc6"]);
        expect(store.getState().dirty).toBe(false);
        expect(pgn(store)).not.toContain("Nf3");
        expect(pgn(store)).not.toContain("%eval");
    });

    test("stay out when the review is shown without lines", () => {
        const store = createTreeStore();
        store.getState().makeMoves({ payload: ["e4", "e5"] });
        show(store, [{ index: 1, line: ["d4"] }], false);
        expect(sans(store.getState().root)).toEqual(["e4"]);
        expect(store.getState().report.summary?.lines).toBe(false);
    });

    test("are not added beside the player's own variation with the same first move", () => {
        const store = createTreeStore();
        store.getState().makeMoves({ payload: ["e4", "e5"] });
        store.getState().goToMove([]);
        store.getState().makeMove({ payload: "d4" });
        show(store, [{ index: 1, line: ["d4", "d5"] }]);
        expect(sans(store.getState().root)).toEqual(["e4", "d4"]);
        expect(at(store, [1]).children).toHaveLength(0);
        expect(at(store, [1]).shownLine).toBeUndefined();
    });

    test("end at the first move that is not legal", () => {
        const line = at(reviewed([{ index: 3, line: ["Nf3", "Ke4", "Bb5"] }]), [0, 0, 1]);
        expect(line.san).toBe("Nf3");
        expect(line.children).toHaveLength(0);
    });

    test.each([
        {
            name: "promotion",
            fen: "8/P6k/8/8/8/8/8/K7 w - - 0 1",
            played: "Kb1",
            line: ["a8=Q"],
            halfMoves: 1,
        },
        {
            name: "en passant",
            fen: "k7/8/8/3pP3/8/8/8/K7 w - d6 0 1",
            played: "Kb1",
            line: ["exd6"],
            halfMoves: 1,
        },
        {
            name: "Chess960 castling",
            fen: "1r2k3/8/8/8/8/8/8/1R2K3 w Bb - 0 1",
            played: "Kf1",
            line: ["O-O-O", "Rb7"],
            halfMoves: 1,
        },
        {
            name: "Black to move",
            fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
            played: "a6",
            line: ["e5", "Nf3"],
            halfMoves: 2,
        },
    ])("replay a line with $name", ({ fen, played, line, halfMoves }) => {
        const store = createTreeStore(undefined, defaultTree(fen));
        store.getState().makeMoves({ payload: [played] });
        show(store, [{ index: 1, line }]);
        const first = store.getState().root.children[1];
        expect(first.halfMoves).toBe(halfMoves);
        expect([first.san, ...sans(first)]).toEqual(line);
    });

    test("are replaced when the review is shown again, and the cursor keeps its move", () => {
        const store = reviewed();
        store.getState().goToMove([0, 0]);
        store.getState().makeMove({ payload: "d4" });
        expect(store.getState().position).toEqual([0, 0, 2]);
        show(store, [], false);
        expect(sans(at(store, [0, 0]))).toEqual(["Qh5", "d4"]);
        expect(store.getState().currentNode().san).toBe("d4");

        const inside = reviewed();
        inside.getState().goToMove([0, 0, 1, 0]);
        show(inside, [], false);
        expect(inside.getState().currentNode().san).toBe("e5");
    });

    test("are never where → goes from the end of the game", () => {
        // 1.e4 e5 2.Bc4 Nc6 3.Nf3 reaches the shown line's position after 2.Nf3 Nc6 3.Bc4.
        const store = createTreeStore();
        store.getState().makeMoves({ payload: ["e4", "e5", "Bc4", "Nc6", "Nf3"] });
        show(store, [{ index: 3, line: ["Nf3", "Nc6", "Bc4", "Nf6"] }]);
        store.getState().goToEnd();
        expect(nextContinuation(store.getState())).toBeNull();
    });
});

describe("an edit of an engine line makes it the player's", () => {
    test.each([
        {
            edit: "a comment",
            run: (store: TreeStore) => {
                store.getState().goToMove([0, 0, 1, 0]);
                store.getState().setComment("my idea");
            },
        },
        {
            edit: "a further move",
            run: (store: TreeStore) => {
                store.getState().goToMove([0, 0, 1, 0, 0]);
                store.getState().makeMove({ payload: "a6" });
            },
        },
        {
            edit: "inserting the same moves",
            run: (store: TreeStore) => {
                store.getState().goToMove([0, 0]);
                store.getState().makeMoves({ payload: ["Nf3", "Nc6"] });
            },
        },
    ])("$edit", ({ run }) => {
        const store = reviewed([
            { index: 1, line: ["d4"] },
            { index: 3, line: ["Nf3", "Nc6", "Bb5"] },
        ]);
        run(store);
        const line = at(store, [0, 0, 1]);
        expect(line.shownLine).toBeUndefined();
        expect(line.reportLine).toBeUndefined();
        expect(store.getState().dirty).toBe(true);
        expect(pgn(store)).toContain("2. Nf3");
        // The other line is untouched and stays only shown.
        expect(at(store, [1])).toMatchObject({ san: "d4", shownLine: true });
        expect(pgn(store)).not.toContain("1. d4");

        // A review shown again neither removes nor doubles it.
        show(store, [{ index: 3, line: ["Nf3", "Nc6", "Bb5"] }]);
        expect(sans(at(store, [0, 0]))).toEqual(["Qh5", "Nf3"]);

        store.getState().undo();
    });

    test("undo brings back the line that is only shown", () => {
        const store = reviewed();
        store.getState().goToMove([0, 0, 1]);
        store.getState().setComment("x");
        store.getState().undo();
        expect(at(store, [0, 0, 1])).toMatchObject({ shownLine: true, comment: "" });
        expect(pgn(store)).not.toContain("Nf3");
    });

    test("an edit elsewhere leaves it only shown", () => {
        const store = reviewed();
        store.getState().goToMove([0]);
        store.getState().setComment("mine");
        expect(at(store, [0, 0, 1]).shownLine).toBe(true);
        expect(pgn(store)).not.toContain("Nf3");
    });

    test("following it by hand without a new move does not", () => {
        const store = reviewed();
        store.getState().goToMove([0, 0]);
        store.getState().makeMove({ payload: "Nf3" });
        expect(store.getState().position).toEqual([0, 0, 1]);
        expect(at(store, [0, 0, 1]).shownLine).toBe(true);
    });

    test("a promoted line belongs to the game", () => {
        const store = reviewed();
        store.getState().promoteVariation([0, 0, 1]);
        expect(at(store, [0, 0, 0])).toMatchObject({ san: "Nf3" });
        expect(at(store, [0, 0, 0]).shownLine).toBeUndefined();
        expect(pgn(store)).toMatch(/2\. Nf3 .*3\. Bb5/);
    });
});

test("deleting the game's continuation never lets a shown line take its place", () => {
    const store = reviewed();
    store.getState().goToMove([0, 0]);
    store.getState().makeMove({ payload: "d4" });
    store.getState().deleteMove([0, 0, 0]);
    expect(sans(at(store, [0, 0]))).toEqual(["d4"]);
    expect(store.getState().currentNode().san).toBe("d4");

    const alone = reviewed();
    alone.getState().goToMove([0, 0, 1, 0]);
    alone.getState().deleteMove([0, 0, 0]);
    expect(at(alone, [0, 0]).children).toHaveLength(0);
    expect(alone.getState().currentNode().san).toBe("e5");
});

test("following a saved report line makes it the player's own without an unsaved change", () => {
    const store = reviewed();
    store.getState().saveShownReview();
    store.getState().save();
    const saved = pgn(store);
    expect(at(store, [0, 0, 1]).reportLine).toBe(true);

    store.getState().goToMove([0, 0]);
    store.getState().makeMoves({ payload: ["Nf3", "Nc6"] });
    expect(at(store, [0, 0, 1]).reportLine).toBeUndefined();
    expect(pgn(store)).toBe(saved);
    expect(store.getState().dirty).toBe(false);
});

describe("saveShownReview", () => {
    test("writes evaluations, marks and lines into the game as one undo step", () => {
        const store = reviewed();
        expect(hasUnsavedReview(store.getState().root)).toBe(true);
        const steps = store.getState().history.past.length;
        store.getState().saveShownReview();
        const state = store.getState();
        expect(state.dirty).toBe(true);
        expect(state.history.past).toHaveLength(steps + 1);
        expect(state.report.summary?.shownOnly).toBeUndefined();
        expect(hasUnsavedReview(state.root)).toBe(false);
        // The next report the player runs still replaces the line.
        expect(at(store, [0, 0, 1]).reportLine).toBe(true);
        expect(pgn(store)).toContain("Qh5??");
        expect(pgn(store)).toContain("[%eval +0.20,18]");
        expect(pgn(store)).toContain("2. Nf3");

        store.getState().undo();
        expect(store.getState().report.summary?.shownOnly).toBe(true);
        expect(at(store, [0, 0, 1]).shownLine).toBe(true);
        expect(pgn(store)).not.toContain("%eval");
    });

    test("does nothing for a report that is already part of the game", () => {
        const store = createTreeStore();
        store.getState().makeMoves({ payload: ["e4"] });
        const { root, history } = store.getState();
        store.getState().saveShownReview();
        expect(store.getState().root).toBe(root);
        expect(store.getState().history).toBe(history);
    });

    test("nothing is left to save once the same review is shown over the saved game", () => {
        const store = reviewed();
        store.getState().saveShownReview();
        // What a saved and reopened game keeps: values, marks and moves without session markers.
        const reopened = createTreeStore(undefined, {
            ...defaultTree(),
            root: structuredClone(store.getState().root),
        });
        const strip = (node: TreeNode) => {
            delete node.reportLine;
            delete node.reportMark;
            node.children.forEach(strip);
        };
        const root = structuredClone(reopened.getState().root);
        strip(root);
        reopened.setState({ root });
        show(reopened, [{ index: 3, line: ["Nf3", "Nc6", "Bb5"] }]);
        expect(reopened.getState().report.summary?.shownOnly).toBe(true);
        expect(hasUnsavedReview(reopened.getState().root)).toBe(false);
    });
});
