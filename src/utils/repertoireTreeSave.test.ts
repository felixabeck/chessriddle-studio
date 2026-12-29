import { makeFen } from "chessops/fen";
import { makeSan, parseSan } from "chessops/san";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { lex } from "@/state/tests/lexPgn";

const native = vi.hoisted(() => ({ lexPgn: vi.fn() }));
vi.mock("@/platform/tauri", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/platform/tauri")>();
    return { ...actual, tauri: { ...actual.tauri, lexPgn: native.lexPgn } };
});

import { buildDocument, type RepertoireDocument } from "@/state/repertoireDocument";
import { PGN_TEXT_MAX } from "@/state/store/tabStorage";
import { createTreeStore } from "@/state/store/tree";
import { formatPgnEval, parsePGNWithLossReport } from "@/utils/chess";
import { positionFromFen } from "@/utils/chessops";
import { decideOneReply, firstMovePositions, pauseChangesFor } from "@/utils/oneReplyTraining";
import { compareRepertoireTrees, planTreeSave } from "@/utils/repertoireTreeSave";
import {
    createNode,
    defaultTree,
    getBoardState,
    type TreeNode,
    type TreeState,
} from "@/utils/treeReducer";

type Ready = Extract<RepertoireDocument, { status: "ready" }>;

beforeEach(() => {
    native.lexPgn.mockReset().mockImplementation(async (pgn: string) => lex(pgn));
});

/** A document of `texts` as read from a file, game `i` stamped `s<i>`. */
async function documentOf(texts: readonly string[]): Promise<Ready> {
    const read = [];
    for (const [index, pgn] of texts.entries()) {
        read.push({ index, stamp: `s${index}`, parsed: await parsePGNWithLossReport(pgn) });
    }
    return buildDocument("r1", read, null);
}

function edited(document: Ready): TreeState {
    return structuredClone(document.tree!);
}

/** The node reached by `sans` from `root`. */
function at(root: TreeNode, ...sans: string[]): TreeNode {
    let node = root;
    for (const san of sans) {
        const next = node.children.find((child) => child.san === san);
        if (!next) throw new Error(`no ${san}`);
        node = next;
    }
    return node;
}

/** Plays `san` below `parent` in an edited tree, as the tree store adds a move. */
function play(parent: TreeNode, san: string): TreeNode {
    const [position] = positionFromFen(parent.fen);
    const parsed = parseSan(position!, san)!;
    const sanText = makeSan(position!, parsed);
    position!.play(parsed);
    const node = createNode({
        fen: makeFen(position!.toSetup()),
        move: parsed,
        san: sanText,
        halfMoves: parent.halfMoves + 1,
    });
    parent.children.push(node);
    return node;
}

/** Applies a plan to the file's texts the way the native batch does, game for game. */
function apply(
    texts: readonly string[],
    plan: Extract<Awaited<ReturnType<typeof planTreeSave>>, { status: "plan" }>,
): string[] {
    const deleted = new Set(plan.delete.map((entry) => entry.index));
    const replaced = new Map(plan.replace.map((entry) => [entry.index, entry.pgn]));
    const out: string[] = [];
    for (const [index, text] of texts.entries()) {
        if (deleted.has(index)) continue;
        out.push(replaced.get(index) ?? text);
    }
    return [...out, ...plan.append];
}

const W = (moves: string, extra = "") =>
    `[Event "?"]\n[Orientation "white"]${extra}\n\n${moves} *\n\n`;

describe("planTreeSave", () => {
    test("a new move goes into the last game holding its parent", async () => {
        const texts = [W("1. e4 e5 2. Nf3"), W("1. e4 c5 2. Nf3")];
        const document = await documentOf(texts);
        const tree = edited(document);
        play(at(tree.root, "e4"), "e6");
        const plan = await planTreeSave(document, tree);
        expect(plan.status).toBe("plan");
        if (plan.status !== "plan") return;
        expect(plan.replace.map((entry) => entry.index)).toEqual([1]);
        expect(plan.replace[0].pgn).toContain("e6");
        expect(plan.delete).toEqual([]);
    });

    test("promoting a move of the second game above one of the first is refused", async () => {
        const texts = [W("1. e4 e5"), W("1. d4 d5")];
        const document = await documentOf(texts);
        const tree = edited(document);
        tree.root.children.reverse();
        expect(await planTreeSave(document, tree)).toEqual({ status: "refused", reason: "order" });
    });

    test("a changed NAG goes into every game holding the move and keeps each game's comment", async () => {
        const texts = [W("1. e4 {A}"), W("1. e4 {B} e5")];
        const document = await documentOf(texts);
        const tree = edited(document);
        at(tree.root, "e4").nags = [1];
        const plan = await planTreeSave(document, tree);
        if (plan.status !== "plan") throw new Error(plan.reason);
        expect(plan.replace.map((entry) => entry.index)).toEqual([0, 1]);
        expect(plan.replace[0].pgn).toContain("1. e4! {A}");
        expect(plan.replace[0].pgn).not.toContain("{B}");
        expect(plan.replace[1].pgn).toContain("1. e4! {B}");
        expect(plan.replace[1].pgn).not.toContain("{A}");
    });

    test("deleting a game's only line keeps its root comment in the remaining game", async () => {
        const texts = [W("{Sicilian notes} 1. e4 c5"), W("1. d4 d5")];
        const document = await documentOf(texts);
        const tree = edited(document);
        tree.root.children = tree.root.children.filter((child) => child.san !== "e4");
        const plan = await planTreeSave(document, tree);
        if (plan.status !== "plan") throw new Error(plan.reason);
        expect(plan.delete).toEqual([{ index: 0, stamp: "s0" }]);
        expect(plan.replace.map((entry) => entry.index)).toEqual([1]);
        expect(plan.replace[0].pgn).toContain("Sicilian notes");
    });

    test("deleting every move of a two-game tree deletes the first game and empties the last", async () => {
        const texts = [W("1. e4"), W("1. d4")];
        const document = await documentOf(texts);
        const tree = edited(document);
        tree.root.children = [];
        const plan = await planTreeSave(document, tree);
        if (plan.status !== "plan") throw new Error(plan.reason);
        expect(plan.delete.map((entry) => entry.index)).toEqual([0]);
        expect(plan.replace.map((entry) => entry.index)).toEqual([1]);
        expect(plan.replace[0].pgn).not.toContain("d4");
    });

    test("a move added below a game starting at move 10 is numbered from that game", async () => {
        const later = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 10";
        const texts = [
            W("1. e4 e5"),
            `[Event "?"]\n[Orientation "white"]\n[SetUp "1"]\n[FEN "${later}"]\n\n10. d4 d5 *\n\n`,
        ];
        const document = await documentOf(texts);
        expect(document.games.map((game) => game.inTree)).toEqual([true, true]);
        const tree = edited(document);
        // The tree counts from the first game's move 1.
        expect(play(at(tree.root, "d4", "d5"), "Nf3").halfMoves).toBe(3);
        const plan = await planTreeSave(document, tree);
        if (plan.status !== "plan") throw new Error(plan.reason);
        expect(plan.replace.map((entry) => entry.index)).toEqual([1]);
        expect(plan.replace[0].pgn).toContain("11. Nf3");
    });

    test("a Start mark follows its move when indices shift and goes with a deleted move", async () => {
        const texts = [W("1. e4 (1. d4 d5) e5", '\n[Start "[1,0]"]')];
        const document = await documentOf(texts);
        const tree = edited(document);
        tree.root.children = [tree.root.children[1], tree.root.children[0]];
        // The order of one game's own moves is the game's to change.
        let plan = await planTreeSave(document, tree);
        if (plan.status !== "plan") throw new Error(plan.reason);
        expect(plan.replace[0].pgn).toContain('[Start "[0,0]"]');

        const deleting = edited(document);
        deleting.root.children = deleting.root.children.filter((child) => child.san !== "d4");
        plan = await planTreeSave(document, deleting);
        if (plan.status !== "plan") throw new Error(plan.reason);
        expect(plan.replace[0].pgn).not.toContain("[Start");
    });

    test("a tree without games plans nothing unchanged and appends a game for a root comment", async () => {
        const empty = await documentOf([]);
        expect(await planTreeSave(empty, edited(empty))).toEqual({
            status: "plan",
            replace: [],
            delete: [],
            append: [],
        });
        const tree = edited(empty);
        tree.root.comment = "My repertoire";
        const plan = await planTreeSave(empty, tree);
        if (plan.status !== "plan") throw new Error(plan.reason);
        expect(plan.replace).toEqual([]);
        expect(plan.append).toHaveLength(1);
        expect(plan.append[0]).toContain("My repertoire");
        expect(plan.append[0]).toContain('[Orientation "white"]');
    });

    test("an empty game that is part of the tree takes a root comment and stays", async () => {
        const document = await documentOf([`[Event "?"]\n[Orientation "black"]\n\n*\n\n`]);
        expect(document.color).toBe("black");
        const tree = edited(document);
        tree.root.comment = "My Black repertoire";
        const plan = await planTreeSave(document, tree);
        if (plan.status !== "plan") throw new Error(plan.reason);
        expect(plan.append).toEqual([]);
        expect(plan.replace.map((entry) => entry.index)).toEqual([0]);
        expect(plan.replace[0].pgn).toContain("My Black repertoire");
    });

    test("a game that was already empty is not deleted when a save touches it", async () => {
        const document = await documentOf([W(""), W("1. e4")]);
        const tree = edited(document);
        tree.root.children = [];
        tree.root.comment = "Start here";
        const plan = await planTreeSave(document, tree);
        if (plan.status !== "plan") throw new Error(plan.reason);
        expect(plan.delete.map((entry) => entry.index)).toEqual([1]);
        expect(plan.replace.map((entry) => entry.index)).toEqual([0]);
    });

    test("a game's own headers survive a save", async () => {
        const document = await documentOf([W("1. e4 e5", '\n[Custom "kept [tag]"]\n[White "Me"]')]);
        const tree = edited(document);
        play(at(tree.root, "e4", "e5"), "Nf3");
        const plan = await planTreeSave(document, tree);
        if (plan.status !== "plan") throw new Error(plan.reason);
        expect(plan.replace[0].pgn).toContain('[Custom "kept [tag]"]');
        expect(plan.replace[0].pgn).toContain('[White "Me"]');
    });

    test("a paused chapter stays paused through a save of the tree", async () => {
        const document = await documentOf([W("1. e4 e5", '\n[Training "paused"]'), W("1. d4")]);
        const tree = edited(document);
        play(at(tree.root, "e4", "e5"), "Nf3");
        const plan = await planTreeSave(document, tree);
        if (plan.status !== "plan") throw new Error(plan.reason);
        expect(plan.replace.map((entry) => entry.index)).toEqual([0]);
        expect(plan.replace[0].pgn).toContain('[Training "paused"]');
    });

    test("every annotation the merge reads is written into every game holding the move", async () => {
        // c5 is a side line in its own game, so a comment before it has its place there.
        const texts = [W("1. e4 e5 (1... c5)"), W("1. e4 e5")];
        const document = await documentOf(texts);
        const tree = edited(document);
        const e4 = at(tree.root, "e4");
        e4.shapes = [{ orig: "e4", dest: "e5", brush: "green" }];
        e4.commands = "[%tqu x]";
        e4.score = { value: { type: "cp", value: 29 }, wdl: null };
        e4.depth = 20;
        e4.diagram = true;
        e4.positionName = "King pawn";
        e4.positionOrder = 3;
        e4.coachComment = "Good move";
        at(tree.root, "e4", "c5").startingComment = "Sicilian";
        const plan = await planTreeSave(document, tree);
        if (plan.status !== "plan") throw new Error(plan.reason);
        expect(plan.replace.map((entry) => entry.index)).toEqual([0, 1]);
        const rebuilt = await documentOf(apply(texts, plan));
        expect(compareRepertoireTrees(rebuilt.tree!.root, tree.root)).toBe("equal");
        for (const entry of plan.replace) {
            const written = at((await parsePGNWithLossReport(entry.pgn)).tree.root, "e4");
            expect(written).toMatchObject({
                positionName: "King pawn",
                positionOrder: 3,
                commands: "[%tqu x]",
                diagram: true,
                coachComment: "Good move",
                shapes: [{ orig: "e4", dest: "e5", brush: "green" }],
            });
            // The evaluation round-trips as the PGN writes it (29 cp may read back as 28.999…).
            expect(formatPgnEval(written)).toBe("+0.29,20");
        }
        const first = (await parsePGNWithLossReport(plan.replace[0].pgn)).tree.root;
        expect(at(first, "e4", "c5").startingComment).toBe("Sicilian");
    });

    test("a moved folder mark is written into every game holding the move; others stay as they were", async () => {
        const texts = [
            W("1. e4 {[%crfolder Smith]} e5"),
            W("1. e4 e5 2. Nf3 {[%crfolder Jones]}"),
            W("1. d4 d5"),
        ];
        const document = await documentOf(texts);
        // The first game's mark is the merged move's folder.
        expect(at(document.tree!.root, "e4").folder).toBe("Smith");
        const tree = edited(document);
        at(tree.root, "e4", "e5").folder = "Brown";
        delete at(tree.root, "e4", "e5", "Nf3").folder;
        // The Main mark is a mark of its own and is written too.
        at(tree.root, "e4").folder = "";
        const plan = await planTreeSave(document, tree);
        if (plan.status !== "plan") throw new Error(plan.reason);
        expect(plan.replace.map((entry) => entry.index)).toEqual([0, 1]);
        const rebuilt = await documentOf(apply(texts, plan));
        expect(compareRepertoireTrees(rebuilt.tree!.root, tree.root)).toBe("equal");
        const [first, second] = await Promise.all(
            plan.replace.map(async (entry) => (await parsePGNWithLossReport(entry.pgn)).tree.root),
        );
        expect(at(first, "e4", "e5").folder).toBe("Brown");
        expect(at(second, "e4", "e5").folder).toBe("Brown");
        expect(at(second, "e4", "e5", "Nf3").folder).toBeUndefined();
        expect(at(first, "e4").folder).toBe("");
        expect(at(second, "e4").folder).toBe("");
        expect(plan.replace[0].pgn).toContain("[%crfolder]");
        expect(plan.replace[0].pgn).not.toContain("Smith");
    });

    test("an unchanged folder mark keeps each game's own text", async () => {
        const texts = [W("1. e4 {[%crfolder Smith]} e5"), W("1. e4 e5 2. Nf3")];
        const document = await documentOf(texts);
        const tree = edited(document);
        play(at(tree.root, "e4", "e5", "Nf3"), "Nc6");
        const plan = await planTreeSave(document, tree);
        if (plan.status !== "plan") throw new Error(plan.reason);
        // Only the game holding Nf3 takes the new move, and it never gains the first game's mark.
        expect(plan.replace.map((entry) => entry.index)).toEqual([1]);
        const written = (await parsePGNWithLossReport(plan.replace[0].pgn)).tree.root;
        expect(at(written, "e4").folder).toBeUndefined();
    });

    describe("training pauses", () => {
        /** The paused moves of a tree, each with the moves that lead to it. */
        const pausedIn = (root: TreeNode) => {
            const found: string[] = [];
            const visit = (node: TreeNode, line: string[]) => {
                if (node.trainingPaused) found.push(line.join(" "));
                for (const child of node.children) visit(child, [...line, child.san!]);
            };
            visit(root, []);
            return found;
        };
        const save = async (texts: string[], edit: (root: TreeNode) => void) => {
            const document = await documentOf(texts);
            const tree = edited(document);
            edit(tree.root);
            const plan = await planTreeSave(document, tree);
            if (plan.status !== "plan") throw new Error(plan.reason);
            const out = apply(texts, plan);
            const rebuilt = await documentOf(out);
            expect(compareRepertoireTrees(rebuilt.tree!.root, tree.root)).toBe("equal");
            const roots = await Promise.all(
                out.map(async (pgn) => pausedIn((await parsePGNWithLossReport(pgn)).tree.root)),
            );
            return { written: plan.replace.map((entry) => entry.index), roots };
        };

        test("the tree pauses a move only where every chapter holding it does, from above too", async () => {
            const merged = async (...texts: string[]) =>
                pausedIn((await documentOf(texts)).tree!.root);
            const active = W("1. e4 e5 2. Nf3");
            expect(await merged(W("1. e4 {[%crpause]} c5 2. Nf3"), active)).toEqual(["e4 c5"]);
            expect(
                await merged(W("1. e4 {[%crpause]} e5 2. Nf3"), W("1. e4 e5 {[%crpause]} 2. d4")),
            ).toEqual(["e4 e5"]);
            expect(await merged(W("1. e4 {[%crpause]} e5"), active)).toEqual([]);
            expect(await merged(W("1. e4 {[%crpause]} e5 2. Nf3 {[%crpause]}"))).toEqual(["e4"]);
        });

        test("pausing and resuming in the tree writes every chapter that holds the move", async () => {
            const texts = [W("1. e4 e5 2. Nf3"), W("1. e4 e5 2. d4"), W("1. d4 d5")];
            const paused = await save(texts, (root) => {
                at(root, "e4", "e5").trainingPaused = true;
            });
            expect(paused).toEqual({ written: [0, 1], roots: [["e4 e5"], ["e4 e5"], []] });
            const marked = texts.map((text) => text.replace("e5", "e5 {[%crpause]}"));
            const resumed = await save(marked, (root) => {
                delete at(root, "e4", "e5").trainingPaused;
            });
            expect(resumed).toEqual({ written: [0, 1], roots: [[], [], []] });
        });

        test("one move kept in the tree is kept in every chapter, whichever holds the others", async () => {
            const texts = [
                W("1. e4 e5 2. Nf3 Nc6 3. Bb5 (3. Bc4)"),
                W("1. e4 e5 2. Nc3 (2. Nf3 Nc6 3. d4)"),
                W("1. d4 d5"),
            ];
            const { written, roots } = await save(texts, (root) => {
                const store = createTreeStore(undefined, { ...defaultTree(), root });
                const firstMoves = firstMovePositions(root, "white");
                const decisions = decideOneReply(root, {
                    color: "white",
                    decides: (position) => !firstMoves.has(position),
                });
                store
                    .getState()
                    .setTrainingPauses(pauseChangesFor(root, "white", decisions).changes);
                root.children = structuredClone(store.getState().root.children);
            });
            expect(written).toEqual([0, 1]);
            expect(roots).toEqual([["e4 e5 Nf3 Nc6 Bc4"], ["e4 e5 Nf3 Nc6 d4", "e4 e5 Nc3"], []]);
        });

        test("a line resumed below a move its chapter pauses leaves the lines beside it paused", async () => {
            const texts = [W("1. e4 {[%crpause]} c5 (1... c6 2. d4) 2. Nf3"), W("1. e4 e5")];
            const { written, roots } = await save(texts, (root) => {
                expect(pausedIn(root)).toEqual(["e4 c5", "e4 c6"]);
                delete at(root, "e4", "c5").trainingPaused;
            });
            expect(written).toEqual([0]);
            expect(roots).toEqual([["e4 c6"], []]);
        });

        test("a new move in the tree is trained though the chapter that takes it pauses the line", async () => {
            const texts = [W("1. e4 e5"), W("1. e4 {[%crpause]} c5")];
            const { written, roots } = await save(texts, (root) => {
                play(at(root, "e4"), "e6");
            });
            expect(written).toEqual([1]);
            expect(roots).toEqual([[], ["e4 c5"]]);
        });

        test("deleting the trained move beside a paused line saves and changes no pause", async () => {
            const texts = [W("1. e4 {[%crpause]} c5 2. Nf3"), W("1. e4 e5")];
            const { written, roots } = await save(texts, (root) => {
                at(root, "e4").children = at(root, "e4").children.filter(({ san }) => san !== "e5");
            });
            // The second chapter still holds 1. e4, so the tree still trains it.
            expect(written).toEqual([1]);
            expect(roots).toEqual([["e4"], []]);
        });

        test("trees that differ only in a pause are not equal", async () => {
            const { root } = (await documentOf([W("1. e4 e5")])).tree!;
            const other = structuredClone(root);
            at(other, "e4").trainingPaused = true;
            expect(compareRepertoireTrees(root, other)).toBe("merge");
        });

        test("another edit leaves each chapter's own marks", async () => {
            const texts = [W("1. e4 {[%crpause]} e5"), W("1. e4 e5 2. Nf3")];
            const { written, roots } = await save(texts, (root) => {
                at(root, "e4", "e5").comment = "Main";
            });
            expect(written).toEqual([0, 1]);
            expect(roots).toEqual([["e4"], []]);
        });
    });

    test("a game holding one move twice is edited through both copies and keeps its Start", async () => {
        const texts = [W("1. e4 (1. e4 e5) c5", '\n[Start "[1,0]"]')];
        const document = await documentOf(texts);
        const tree = edited(document);
        play(at(tree.root, "e4", "e5"), "Nf3");
        at(tree.root, "e4").children = at(tree.root, "e4").children.filter(
            (child) => child.san !== "c5",
        );
        const plan = await planTreeSave(document, tree);
        if (plan.status !== "plan") throw new Error(plan.reason);
        expect(plan.replace[0].pgn).toContain('[Start "[1,0]"]');
        expect(plan.replace[0].pgn).not.toContain("c5");
        expect(plan.replace[0].pgn).toContain("Nf3");
    });

    test("a cancelled save rejects; a text the lexer refuses as content is refused as merge", async () => {
        const document = await documentOf([W("1. e4 e5")]);
        const tree = edited(document);
        play(at(tree.root, "e4", "e5"), "Nf3");
        const controller = new AbortController();
        controller.abort();
        await expect(planTreeSave(document, tree, { signal: controller.signal })).rejects.toThrow(
            "Cancellation",
        );

        native.lexPgn.mockImplementation(async () => {
            throw { tag: "backend-error", category: "invalid-input", message: "unclosed" };
        });
        expect(await planTreeSave(document, tree)).toEqual({ status: "refused", reason: "merge" });
    });

    test("refuses without a tree, with another root, and over the size bound", async () => {
        const sicilian = "rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";
        const french = "rnbqkbnr/pppp1ppp/4p3/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";
        const starts = await documentOf([
            W("2. Nf3", `\n[SetUp "1"]\n[FEN "${sicilian}"]`),
            W("2. Nf3", `\n[SetUp "1"]\n[FEN "${french}"]`),
        ]);
        expect(starts.tree).toBeNull();
        const anyTree = (await documentOf([W("1. e4")])).tree!;
        expect(await planTreeSave(starts, anyTree)).toEqual({
            status: "refused",
            reason: "no-tree",
        });

        const document = await documentOf([W("1. e4")]);
        const moved = edited(document);
        moved.root = at(moved.root, "e4");
        expect(await planTreeSave(document, moved)).toEqual({ status: "refused", reason: "merge" });

        const huge = edited(document);
        at(huge.root, "e4").comment = "x".repeat(PGN_TEXT_MAX);
        expect(await planTreeSave(document, huge)).toEqual({ status: "refused", reason: "bound" });
    });

    test.each([
        ["new move counters", "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 3 7"],
        ["another position", "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"],
    ])(
        "a root replaced through the headers by %s never deletes the file's moves",
        async (_label, fen) => {
            const document = await documentOf([W("1. e4 e5"), W("1. d4 d5")]);
            const store = createTreeStore(undefined, edited(document));
            store.getState().setHeaders({ ...store.getState().headers, fen });
            expect(store.getState().root.children).toEqual([]);
            expect(await planTreeSave(document, store.getState())).toEqual({
                status: "refused",
                reason: "merge",
            });
        },
    );

    test("a file without games gets its first game from the first move", async () => {
        const document = await documentOf([]);
        const tree = edited(document);
        play(tree.root, "e4");
        const plan = await planTreeSave(document, tree);
        if (plan.status !== "plan") throw new Error(plan.reason);
        expect(plan.replace).toEqual([]);
        expect(plan.append).toHaveLength(1);
        expect(plan.append[0]).toContain('[Orientation "white"]');
        expect(plan.append[0]).toContain("1. e4");
    });

    test("games outside the tree never take part", async () => {
        const B = `[Event "?"]\n[Orientation "black"]\n\n1. e4 c5 *\n\n`;
        const texts = [W("1. e4 e5"), B, W("1. d4")];
        const document = await documentOf(texts);
        const tree = edited(document);
        play(at(tree.root, "e4"), "c6");
        const plan = await planTreeSave(document, tree);
        if (plan.status !== "plan") throw new Error(plan.reason);
        expect([...plan.replace, ...plan.delete].map((entry) => entry.index)).toEqual([0]);
    });

    test("an unchanged tree plans nothing", async () => {
        const document = await documentOf([W("1. e4 e5"), W("1. d4")]);
        expect(await planTreeSave(document, edited(document))).toEqual({
            status: "plan",
            replace: [],
            delete: [],
            append: [],
        });
    });
});

/** A small deterministic generator (mulberry32). */
function random(seed: number) {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const OPENINGS = [
    "1. e4 e5 2. Nf3 Nc6 3. Bb5 (3. Bc4 Bc5) a6",
    "1. e4 c5 2. Nf3 d6 3. d4",
    "1. e4 e5 2. Nf3 Nf6 {Petrov [sic]}",
    "1. d4 d5 2. c4 e6 (2... c6 3. Nf3) 3. Nc3",
    "1. d4 Nf6 2. c4 g6",
    "1. e4 e6 2. d4 d5",
];

function nodesOf(root: TreeNode): TreeNode[] {
    const out: TreeNode[] = [];
    const stack = [root];
    while (stack.length) {
        const node = stack.pop()!;
        out.push(node);
        stack.push(...node.children);
    }
    return out;
}

/** Every move sequence (as board states joined) a tree holds. */
function keysOf(root: TreeNode): Set<string> {
    const keys = new Set<string>();
    const stack: [TreeNode, string][] = [[root, ""]];
    while (stack.length) {
        const [node, key] = stack.pop()!;
        keys.add(key);
        for (const child of node.children)
            stack.push([child, `${key}/${getBoardState(child.fen)}`]);
    }
    return keys;
}

/**
 * What a planned save does to the file: `saved` when writing it gives back the edited tree, never
 * writes the game outside the tree (index 1) and makes no game gain a move it did not hold that
 * the tree held before; else the refusal reason or the first broken rule.
 */
async function checkSaved(
    texts: string[],
    document: Ready,
    tree: TreeState,
    plan: Awaited<ReturnType<typeof planTreeSave>>,
): Promise<string> {
    if (plan.status === "refused") return plan.reason;
    if ([...plan.replace, ...plan.delete].some((entry) => entry.index === 1)) return "outside";
    const rebuilt = await documentOf(apply(texts, plan));
    if (compareRepertoireTrees(rebuilt.tree!.root, tree.root) !== "equal") return "tree";
    const before = keysOf(document.tree!.root);
    for (const entry of plan.replace) {
        const own = keysOf(document.games[entry.index].tree!.root);
        const now = keysOf((await parsePGNWithLossReport(entry.pgn)).tree.root);
        for (const key of now) if (before.has(key) && !own.has(key)) return "gained";
    }
    return "saved";
}

describe("planTreeSave property", () => {
    test.each(Array.from({ length: 40 }, (_, seed) => seed + 1))("seed %i", async (seed) => {
        const next = random(seed);
        const pick = <T>(items: readonly T[]) => items[Math.floor(next() * items.length)];
        const count = 2 + Math.floor(next() * 4);
        const texts: string[] = [];
        for (let index = 0; index < count; index++) {
            const extra = index === 0 ? '\n[Custom "kept [tag]"]' : "";
            const moves = `${index === 1 ? "{root note} " : ""}${pick(OPENINGS)}`;
            let text = W(moves, extra);
            if (index === 2) text = text.replaceAll("\n", "\r\n");
            texts.push(text);
        }
        texts.splice(1, 0, `[Event "?"]\n[Orientation "black"]\n\n1. e4 c5 *\n\n`);
        const document = await documentOf(texts);
        const tree = edited(document);
        const edits = 1 + Math.floor(next() * 3);
        let promoted = false;
        for (let step = 0; step < edits; step++) {
            const nodes = nodesOf(tree.root);
            const node = pick(nodes);
            const kind = pick(["add", "delete", "comment", "nag", "promote"] as const);
            if (kind === "add") {
                const [position] = positionFromFen(node.fen);
                const legal = [...position!.allDests()].flatMap(([from, dests]) =>
                    [...dests].map((to) => ({ from, to })),
                );
                if (legal.length === 0) continue;
                const move = pick(legal);
                const san = makeSan(position!, move);
                if (node.children.some((child) => child.san === san)) continue;
                play(node, san);
            } else if (kind === "delete" && node !== tree.root) {
                const parent = nodes.find((candidate) => candidate.children.includes(node))!;
                parent.children = parent.children.filter((child) => child !== node);
            } else if (kind === "comment") {
                node.comment = `note ${seed}-${step}`;
            } else if (kind === "nag" && node !== tree.root) {
                node.nags = [...node.nags, 5];
            } else if (kind === "promote" && node.children.length > 1) {
                node.children = [
                    node.children[node.children.length - 1],
                    ...node.children.slice(0, -1),
                ];
                promoted = true;
            }
        }
        const plan = await planTreeSave(document, tree);
        const outcome = await checkSaved(texts, document, tree, plan);
        // Only a promotion can ask for an order the games cannot produce.
        expect(outcome).toEqual(promoted && plan.status === "refused" ? "order" : "saved");
    });
});
