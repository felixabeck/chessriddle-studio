import { produce } from "immer";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ReportMarksMode } from "@/state/reportSettings";
import { lex } from "@/state/tests/lexPgn";
import { type Annotation, ANNOTATION_INFO, type BasicAnnotation } from "@/utils/annotation";
import { getMainLine, getPGN, parsePGN, reportRootFingerprint } from "@/utils/chess";
import {
    type DerivedReport,
    getReportMarkState,
    resolveMainlineJudgements,
} from "@/utils/gameReview";
import {
    defaultTree,
    type TreeNode,
    treeIterator,
    treeIteratorMainLine,
} from "@/utils/treeReducer";

const mocks = vi.hoisted(() => ({ lexPgn: vi.fn() }));

vi.mock(import("@/platform/tauri"), async (importOriginal) => {
    const original = await importOriginal();
    // Only the native lexer is replaced, so a saved game can be read back with the real parser.
    return { ...original, tauri: { ...original.tauri, lexPgn: mocks.lexPgn } };
});

import { reviewPacketFromGame } from "@/utils/coach/reviewPacket";
import { applyDerivedReport, closeTreeStore, createTreeStore } from "./tree";
import { recordEdit } from "./treeHistory";

type Marks = (BasicAnnotation | null)[];
type Store = ReturnType<typeof createTreeStore>;

const nag = (mark: BasicAnnotation) => ANNOTATION_INFO[mark].nag;
const createdTabs: string[] = [];

function makeStore(tab: string, moves: string[], fen?: string) {
    createdTabs.push(tab);
    const store = createTreeStore(tab);
    if (fen) store.getState().setFen(fen);
    store.getState().makeMoves({ payload: moves, mainline: true });
    return store;
}

/** A review whose mark for mainline index `i` is `marks[i]` (index 0 is the root). */
function derivedWith(marks: Marks): DerivedReport {
    return {
        evaluations: marks.map((_, index) => ({
            score: { value: { type: "cp", value: index * 10 }, wdl: null },
            depth: 12,
        })),
        marks,
        facts: [],
        missingEvaluations: 0,
    };
}

/** Writes a review into the game, as a report the user runs does. */
function applyReview(store: Store, marks: Marks, mode: ReportMarksMode) {
    let applied = false;
    store.setState((before) => ({
        ...produce(before, (state) => {
            applied = applyDerivedReport(state, derivedWith(marks), {
                ...reviewRequest(store, mode),
                lines: false,
            });
        }),
        history: recordEdit(before.history, before, null, "applyReport"),
    }));
    return applied;
}

function reviewRequest(store: Store, marks: ReportMarksMode) {
    const { root } = store.getState();
    return {
        fingerprint: reportRootFingerprint(root.fen, getMainLine(root)),
        engine: "Stockfish 17",
        goMode: { t: "Time" as const, c: 500 },
        marks,
        lines: false,
        createdAt: 1,
    };
}

/** The user marks the move at `path` (or removes the mark when it is already there). */
function userMarks(store: Store, path: number[], mark: Annotation) {
    store.getState().goToMove(path);
    store.getState().setAnnotation(mark);
}

const mainlineNags = (store: Store) =>
    Array.from(treeIteratorMainLine(store.getState().root), ({ node }) => node.nags);
const mainlineReportMarks = (store: Store) =>
    Array.from(treeIteratorMainLine(store.getState().root), ({ node }) => node.reportMark);
const mainlineMarkStates = (store: Store) =>
    Array.from(treeIteratorMainLine(store.getState().root), ({ node }) => getReportMarkState(node));

beforeEach(() => {
    mocks.lexPgn.mockReset().mockImplementation(async (pgn: string) => lex(pgn));
});

afterEach(() => {
    for (const tab of createdTabs.splice(0)) closeTreeStore(tab);
});

/**
 * 1.e4 e5 2.Nf3 Nc6 with the user's `!` and `+-` on 1.e4 and the user's `?` on 1...e5; 2.Nf3 and
 * 2...Nc6 carry no mark. The review says `??` for 1.e4, nothing for 1...e5, `?` for 2.Nf3 and `!`
 * for 2...Nc6.
 */
function mixedGame(tab: string) {
    const store = makeStore(tab, ["e4", "e5", "Nf3", "Nc6"]);
    userMarks(store, [0], "!");
    userMarks(store, [0], "+-");
    userMarks(store, [0, 0], "?");
    return store;
}
const REVIEW: Marks = [null, "??", null, "?", "!"];

describe("the three choices on a game with the user's own marks", () => {
    test("only moves I have not marked: the user's marks stay, unmarked moves get the review's", () => {
        const store = mixedGame("marks-unmarked");
        expect(applyReview(store, REVIEW, "unmarked")).toBe(true);
        expect(mainlineNags(store)).toEqual([
            [],
            [nag("!"), ANNOTATION_INFO["+-"].nag],
            [nag("?")],
            [nag("?")],
            [nag("!")],
        ]);
        // Only the marks the review wrote are remembered as the review's.
        expect(mainlineReportMarks(store)).toEqual([
            undefined,
            undefined,
            undefined,
            nag("?"),
            nag("!"),
        ]);
        // The evaluations are written whatever the choice.
        expect(store.getState().root.children[0].score?.value).toEqual({ type: "cp", value: 10 });
    });

    test("all moves: the review sets every mark, replaces the user's and keeps other symbols", () => {
        const store = mixedGame("marks-all");
        expect(applyReview(store, REVIEW, "all")).toBe(true);
        expect(mainlineNags(store)).toEqual([
            [],
            [ANNOTATION_INFO["+-"].nag, nag("??")],
            [],
            [nag("?")],
            [nag("!")],
        ]);
        expect(mainlineReportMarks(store)).toEqual([
            undefined,
            nag("??"),
            undefined,
            nag("?"),
            nag("!"),
        ]);
    });

    test("none: the review writes no mark and leaves the user's alone, evaluations still written", () => {
        const store = mixedGame("marks-none");
        expect(applyReview(store, REVIEW, "none")).toBe(true);
        expect(mainlineNags(store)).toEqual([
            [],
            [nag("!"), ANNOTATION_INFO["+-"].nag],
            [nag("?")],
            [],
            [],
        ]);
        expect(mainlineReportMarks(store)).toEqual([
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
        ]);
        expect(store.getState().root.children[0].children[0].score?.value).toEqual({
            type: "cp",
            value: 20,
        });
        expect(store.getState().report.summary?.engine).toBe("Stockfish 17");
    });

    test("comments, variations and their marks are never touched", () => {
        const store = mixedGame("marks-untouched");
        store.getState().goToMove([0, 0, 0]);
        store.getState().setComment("my note");
        // A side line 2.Nc3 with the user's own mark.
        store.getState().goToMove([0, 0]);
        store.getState().makeMove({ payload: "Nc3" });
        store.getState().setAnnotation("?!");
        const sideLine = () => store.getState().root.children[0].children[0].children[1];
        expect(sideLine().san).toBe("Nc3");

        expect(applyReview(store, REVIEW, "all")).toBe(true);
        expect(sideLine().nags).toEqual([nag("?!")]);
        expect(sideLine().reportMark).toBeUndefined();
        expect(store.getState().root.children[0].children[0].children[0].comment).toBe("my note");
    });
});

describe("a later review in the same session", () => {
    test("replaces the earlier review's marks and still keeps the user's", () => {
        const store = mixedGame("marks-second-review");
        applyReview(store, REVIEW, "unmarked");
        // The second review disagrees everywhere: `?` for 1.e4, `!!` for 1...e5, nothing for
        // 2.Nf3 and `??` for 2...Nc6.
        expect(applyReview(store, [null, "?", "!!", null, "??"], "unmarked")).toBe(true);
        expect(mainlineNags(store)).toEqual([
            [],
            [nag("!"), ANNOTATION_INFO["+-"].nag],
            [nag("?")],
            [],
            [nag("??")],
        ]);
        expect(mainlineReportMarks(store)).toEqual([
            undefined,
            undefined,
            undefined,
            undefined,
            nag("??"),
        ]);
    });

    test("with None removes the earlier review's marks and keeps the user's", () => {
        const store = mixedGame("marks-none-after-review");
        applyReview(store, REVIEW, "unmarked");
        expect(applyReview(store, REVIEW, "none")).toBe(true);
        expect(mainlineNags(store)).toEqual([
            [],
            [nag("!"), ANNOTATION_INFO["+-"].nag],
            [nag("?")],
            [],
            [],
        ]);
        expect(mainlineReportMarks(store).every((mark) => mark === undefined)).toBe(true);
    });

    test("after All moves, the review's marks on formerly user-marked moves are the review's", () => {
        const store = mixedGame("marks-all-then-unmarked");
        applyReview(store, REVIEW, "all");
        expect(applyReview(store, [null, null, "!", "?", "!"], "unmarked")).toBe(true);
        expect(mainlineNags(store)).toEqual([
            [],
            [ANNOTATION_INFO["+-"].nag],
            [nag("!")],
            [nag("?")],
            [nag("!")],
        ]);
    });
});

describe("a user edit of a mark the review wrote", () => {
    test("changing it makes the mark the user's", () => {
        const store = mixedGame("marks-user-changes");
        applyReview(store, REVIEW, "unmarked");
        userMarks(store, [0, 0, 0], "!?");
        expect(
            store.getState().root.children[0].children[0].children[0].reportMark,
        ).toBeUndefined();

        applyReview(store, [null, "??", null, "??", "!"], "unmarked");
        expect(mainlineNags(store)[3]).toEqual([nag("!?")]);
        expect(mainlineReportMarks(store)[3]).toBeUndefined();
    });

    test("removing it leaves the move unmarked and remembers the removal", () => {
        const store = mixedGame("marks-user-removes");
        applyReview(store, REVIEW, "unmarked");
        // Choosing the mark that is already there removes it.
        userMarks(store, [0, 0, 0], "?");
        expect(mainlineNags(store)[3]).toEqual([]);
        expect(mainlineReportMarks(store)[3]).toBeUndefined();
        expect(mainlineMarkStates(store)[3]).toBe("removed");

        applyReview(store, [null, "??", null, "??", "!"], "unmarked");
        expect(mainlineNags(store)[3]).toEqual([]);
        expect(mainlineMarkStates(store)[3]).toBe("removed");
    });

    test("removing it and setting the same mark again makes it the user's", () => {
        const store = mixedGame("marks-user-resets");
        applyReview(store, REVIEW, "unmarked");
        userMarks(store, [0, 0, 0], "?");
        userMarks(store, [0, 0, 0], "?");
        expect(mainlineNags(store)[3]).toEqual([nag("?")]);
        expect(mainlineReportMarks(store)[3]).toBeUndefined();
        // Case F: a mark set after a removal is a change of the review's mark (case B).
        expect(mainlineMarkStates(store)[3]).toBe("changed");

        applyReview(store, [null, "??", null, "??", "!"], "unmarked");
        expect(mainlineNags(store)[3]).toEqual([nag("?")]);
    });

    test("another symbol on the same move leaves the review's mark the review's", () => {
        const store = mixedGame("marks-user-other-symbol");
        applyReview(store, REVIEW, "unmarked");
        userMarks(store, [0, 0, 0], "+-");
        expect(mainlineReportMarks(store)[3]).toBe(nag("?"));

        applyReview(store, [null, "??", null, null, "!"], "unmarked");
        expect(mainlineNags(store)[3]).toEqual([ANNOTATION_INFO["+-"].nag]);
    });

    test("a marker that no longer names the move's one mark never claims the mark", () => {
        const store = mixedGame("marks-stale-marker");
        applyReview(store, REVIEW, "unmarked");
        // An edit that bypassed `setAnnotation`: the mark changed, the marker stayed.
        store.setState(
            produce((state: ReturnType<Store["getState"]>) => {
                state.root.children[0].children[0].children[0].nags = [nag("!!")];
            }),
        );
        expect(mainlineReportMarks(store)[3]).toBe(nag("?"));

        applyReview(store, [null, "??", null, "??", "!"], "unmarked");
        expect(mainlineNags(store)[3]).toEqual([nag("!!")]);
        expect(mainlineReportMarks(store)[3]).toBeUndefined();
    });
});

/**
 * 1.e4 e5 2.Nf3 Nc6 without marks of the user's, reviewed with `?` on 2.Nf3 and `!` on 2...Nc6;
 * then the user changes 2.Nf3's `?` to `!?` (case B) and removes 2...Nc6's `!` (case C).
 */
function overriddenGame(tab: string) {
    const store = makeStore(tab, ["e4", "e5", "Nf3", "Nc6"]);
    applyReview(store, [null, null, null, "?", "!"], "unmarked");
    userMarks(store, [0, 0, 0], "!?");
    userMarks(store, [0, 0, 0, 0], "!");
    expect(mainlineMarkStates(store)).toEqual([null, null, null, "changed", "removed"]);
    return store;
}
const SECOND_REVIEW: Marks = [null, "!", null, "??", "?"];

describe("a later review after the user changed or removed the review's marks", () => {
    test("only moves I have not marked: neither move gets a mark again, the overrides stay", () => {
        const store = overriddenGame("override-unmarked");
        applyReview(store, SECOND_REVIEW, "unmarked");
        expect(mainlineNags(store)).toEqual([[], [nag("!")], [], [nag("!?")], []]);
        expect(mainlineMarkStates(store)).toEqual([null, "report", null, "changed", "removed"]);
    });

    test("only in games I have not annotated: a removed mark makes the game annotated, so nothing is written", () => {
        const store = overriddenGame("override-unannotated");
        applyReview(store, SECOND_REVIEW, "unannotated");
        expect(mainlineNags(store)).toEqual([[], [], [], [nag("!?")], []]);
        expect(mainlineMarkStates(store)).toEqual([null, null, null, "changed", "removed"]);
    });

    test("only in games I have not annotated: a game whose only edit is a removed mark is annotated", () => {
        const store = makeStore("override-unannotated-removed-only", ["e4", "e5", "Nf3"]);
        applyReview(store, [null, null, null, "?"], "unmarked");
        userMarks(store, [0, 0, 0], "?");
        applyReview(store, [null, "??", null, "?"], "unannotated");
        expect(mainlineNags(store)).toEqual([[], [], [], []]);
        expect(mainlineMarkStates(store)[3]).toBe("removed");
    });

    test("all moves: the review writes every mark again and the overrides end", () => {
        const store = overriddenGame("override-all");
        applyReview(store, SECOND_REVIEW, "all");
        expect(mainlineNags(store)).toEqual([[], [nag("!")], [], [nag("??")], [nag("?")]]);
        expect(mainlineMarkStates(store)).toEqual([null, "report", null, "report", "report"]);
        expect(
            store.getState().root.children[0].children[0].children[0].reportMarkOverridden,
        ).toBeUndefined();
    });

    test("none: nothing is written and the overrides stay", () => {
        const store = overriddenGame("override-none");
        applyReview(store, SECOND_REVIEW, "none");
        expect(mainlineNags(store)).toEqual([[], [], [], [nag("!?")], []]);
        expect(mainlineMarkStates(store)).toEqual([null, null, null, "changed", "removed"]);
    });

    test("undo of the removal gives the mark back to the review, redo removes it again", () => {
        const store = overriddenGame("override-undo");
        store.getState().undo();
        expect(mainlineNags(store)[4]).toEqual([nag("!")]);
        expect(mainlineMarkStates(store)[4]).toBe("report");
        store.getState().redo();
        expect(mainlineNags(store)[4]).toEqual([]);
        expect(mainlineMarkStates(store)[4]).toBe("removed");
    });

    test("saved and reopened, the PGN forgets the removal and the change", async () => {
        const store = overriddenGame("override-saved");
        const { root, headers } = store.getState();
        const pgn = getPGN(root, {
            headers,
            comments: true,
            extraMarkups: true,
            glyphs: true,
            variations: true,
        });
        const reopened = await parsePGN(pgn);
        const states = Array.from(treeIterator(reopened.root), ({ node }) =>
            getReportMarkState(node),
        );
        expect(states.every((state) => state === null)).toBe(true);
        // The player's changed mark is in the file; the removed one is gone.
        expect(Array.from(treeIteratorMainLine(reopened.root), ({ node }) => node.nags)).toEqual([
            [],
            [],
            [],
            [nag("!?")],
            [],
        ]);
    });
});

describe("undo", () => {
    test("one step takes back a review's marks, evaluations and its memory of them, redo restores them", () => {
        const store = mixedGame("marks-undo");
        const before = store.getState().root;
        const pastBefore = store.getState().history.past.length;
        applyReview(store, REVIEW, "unmarked");
        expect(store.getState().history.past.length).toBe(pastBefore + 1);
        const reviewed = store.getState().root;

        store.getState().undo();
        expect(store.getState().root).toBe(before);
        expect(mainlineNags(store)).toEqual([
            [],
            [nag("!"), ANNOTATION_INFO["+-"].nag],
            [nag("?")],
            [],
            [],
        ]);
        expect(store.getState().root.score).toBeNull();
        expect(store.getState().report.summary).toBeNull();

        store.getState().redo();
        expect(store.getState().root).toBe(reviewed);
        expect(mainlineReportMarks(store)).toEqual([
            undefined,
            undefined,
            undefined,
            nag("?"),
            nag("!"),
        ]);
    });

    test("undoing a second review brings back the first review's marks as the review's", () => {
        const store = mixedGame("marks-undo-second");
        applyReview(store, REVIEW, "unmarked");
        applyReview(store, [null, null, null, null, "??"], "unmarked");
        store.getState().undo();
        expect(mainlineNags(store)[3]).toEqual([nag("?")]);
        expect(mainlineReportMarks(store)[3]).toBe(nag("?"));

        // Still the review's: the next review replaces them.
        applyReview(store, [null, null, null, "!", null], "unmarked");
        expect(mainlineNags(store).slice(3)).toEqual([[nag("!")], []]);
    });

    test("undoing the user's edit of a review mark gives the mark back to the review", () => {
        const store = mixedGame("marks-undo-edit");
        applyReview(store, REVIEW, "unmarked");
        userMarks(store, [0, 0, 0], "!?");
        store.getState().undo();
        expect(mainlineNags(store)[3]).toEqual([nag("?")]);
        expect(mainlineReportMarks(store)[3]).toBe(nag("?"));
    });
});

describe("chess tree rules", () => {
    test("the root never gets a mark, also when the game starts with Black to move", () => {
        // Black to move after 1.e4: the first mainline move is Black's.
        const store = makeStore(
            "marks-black-to-move",
            ["e5", "Nf3", "Nc6"],
            "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
        );
        userMarks(store, [0, 0], "!");
        // A mark for index 0 is not a move's mark and must be ignored.
        expect(applyReview(store, ["??", "?", "??", "!!"], "unmarked")).toBe(true);
        const { root } = store.getState();
        expect(root.nags).toEqual([]);
        expect(root.reportMark).toBeUndefined();
        expect(mainlineNags(store)).toEqual([[], [nag("?")], [nag("!")], [nag("!!")]]);
        // Marks follow the mainline index, not a colour derived from it.
        expect(root.children[0].san).toBe("e5");
        expect(root.children[0].halfMoves % 2).toBe(0);

        expect(applyReview(store, ["??", null, "??", "!!"], "all")).toBe(true);
        expect(store.getState().root.nags).toEqual([]);
        expect(mainlineNags(store)).toEqual([[], [], [nag("??")], [nag("!!")]]);
    });

    test("a review mark on a move that left the main line is not touched", () => {
        const store = makeStore("marks-demoted", ["e4", "e5"]);
        applyReview(store, [null, "?", "!"], "unmarked");
        // 1...c5 becomes the main line; 1...e5 keeps the earlier review's `!` in a side line.
        store.getState().goToMove([0]);
        store.getState().makeMove({ payload: "c5" });
        store.getState().promoteToMainline([0, 1]);
        const { root } = store.getState();
        expect(root.children[0].children.map((child) => child.san)).toEqual(["c5", "e5"]);

        expect(applyReview(store, [null, "??", "?"], "unmarked")).toBe(true);
        const after = store.getState().root.children[0];
        expect(after.nags).toEqual([nag("??")]);
        expect(after.children[0].nags).toEqual([nag("?")]);
        expect(after.children[1].nags).toEqual([nag("!")]);
    });
});

describe("a game saved and loaded again", () => {
    test("the PGN carries nothing that tells a review's mark from the user's", () => {
        const store = mixedGame("marks-pgn");
        applyReview(store, REVIEW, "unmarked");
        const { root, headers } = store.getState();
        const options = {
            headers,
            comments: true,
            extraMarkups: true,
            glyphs: true,
            variations: true,
        };
        const stripped = structuredClone(root);
        for (const { node } of treeIterator(stripped)) {
            delete node.reportMark;
            delete node.playerSetMark;
        }
        expect(Array.from(treeIterator(root)).some(({ node }) => node.playerSetMark)).toBe(true);
        expect(getPGN(root, options)).toBe(getPGN(stripped, options));
        expect(getPGN(root, options)).toContain("2. Nf3?");
    });

    test("every mark in the file counts as the user's, so a later review keeps them", async () => {
        const store = mixedGame("marks-reloaded");
        applyReview(store, REVIEW, "unmarked");
        const { root, headers } = store.getState();
        const pgn = getPGN(root, {
            headers,
            comments: true,
            extraMarkups: true,
            glyphs: true,
            variations: true,
        });

        const reloaded = await parsePGN(pgn);
        const reopened = makeStore("marks-reloaded-copy", []);
        reopened.getState().setState(reloaded);
        expect(mainlineNags(reopened)).toEqual([
            [],
            [nag("!"), ANNOTATION_INFO["+-"].nag],
            [nag("?")],
            [nag("?")],
            [nag("!")],
        ]);
        expect(mainlineReportMarks(reopened).every((mark) => mark === undefined)).toBe(true);

        // The first review's `?` and `!` came back from the file as ordinary marks.
        expect(applyReview(reopened, [null, "??", "!!", "??", null], "unmarked")).toBe(true);
        expect(mainlineNags(reopened)).toEqual([
            [],
            [nag("!"), ANNOTATION_INFO["+-"].nag],
            [nag("?")],
            [nag("?")],
            [nag("!")],
        ]);
    });
});

describe("who set a mark, as the Coach reads it", () => {
    const origins = (root: TreeNode) =>
        resolveMainlineJudgements({ root, summary: null, userSide: "white" }).moves.map(
            (move) => move.markOrigin,
        );

    test("a mark the user sets by hand is the player's, a move without one has none", () => {
        const store = mixedGame("origin-by-hand");
        expect(origins(store.getState().root)).toEqual(["player", "player", null, null]);
    });

    test("removing a hand-set mark forgets it; setting another makes that one the player's", () => {
        const store = mixedGame("origin-removed");
        userMarks(store, [0, 0], "?");
        expect(store.getState().root.children[0].children[0].playerSetMark).toBeUndefined();
        userMarks(store, [0, 0], "?!");
        expect(store.getState().root.children[0].children[0].playerSetMark).toBe(nag("?!"));
        expect(origins(store.getState().root)[1]).toBe("player");
    });

    test("a review that replaces a hand-set mark owns it; a changed review mark is the player's", () => {
        const store = mixedGame("origin-review-all");
        applyReview(store, REVIEW, "all");
        expect(store.getState().root.children[0].playerSetMark).toBeUndefined();
        expect(origins(store.getState().root)).toEqual([null, null, null, null]);
        userMarks(store, [0, 0, 0], "!?");
        expect(origins(store.getState().root)[2]).toBe("player");
    });

    test("a mark changed outside the user's edit is of unknown origin", () => {
        const store = mixedGame("origin-stale");
        store.setState(
            produce((state) => {
                state.root.children[0].children[0].nags = [nag("??")];
            }),
        );
        expect(origins(store.getState().root)[1]).toBe("unknown");
    });

    test("the Coach's review packet names a hand-set mark the player's own, a reopened one not", async () => {
        const packet = (root: TreeNode) =>
            reviewPacketFromGame({
                root,
                headers: defaultTree().headers,
                summary: {
                    engine: "Stockfish 17",
                    goMode: { t: "Time", c: 500 },
                    createdAt: 1,
                    missingEvaluations: 0,
                    novelty: "notRequested",
                    fingerprint: reportRootFingerprint(root.fen, getMainLine(root)),
                    judgement: [{ mainlineIndex: 1, mark: "??" }],
                },
                userSide: "white",
                repertoire: null,
            })!;
        const store = mixedGame("origin-packet");
        const live = packet(store.getState().root);
        expect(live).toContain("1. e4 (White, the player); engine ??; the player's own mark !");
        expect(live).toContain(
            "1... e5 (Black, the opponent); engine none; the player's own mark ?",
        );
        expect(live).not.toContain("origin unknown");

        const { root, headers } = store.getState();
        const reopened = await parsePGN(
            getPGN(root, {
                headers,
                comments: true,
                extraMarkups: true,
                glyphs: true,
                variations: true,
            }),
        );
        const reread = packet(reopened.root);
        expect(reread).toContain(
            "1. e4 (White, the player); engine ??; the game's mark ! (origin unknown)",
        );
        expect(reread).not.toContain("the player's own mark");
    });

    test("saved and reopened, every mark in the file is of unknown origin", async () => {
        const store = mixedGame("origin-reopened");
        const { root, headers } = store.getState();
        const pgn = getPGN(root, {
            headers,
            comments: true,
            extraMarkups: true,
            glyphs: true,
            variations: true,
        });
        const reopened = await parsePGN(pgn);
        expect(origins(reopened.root)).toEqual(["unknown", "unknown", null, null]);
    });
});

describe("only in games I have not annotated (unannotated)", () => {
    const allNodeNags = (store: Store) =>
        Array.from(treeIterator(store.getState().root), ({ node }) => [...node.nags]);

    test("an annotated game (comment only) leaves every node's nags unchanged", () => {
        const store = makeStore("unannotated-comment-only", ["e4", "e5", "Nf3", "Nc6"]);
        store.getState().goToMove([0, 0]);
        store.getState().setComment("Solid reply");
        const beforeNags = allNodeNags(store);

        expect(applyReview(store, REVIEW, "unannotated")).toBe(true);
        expect(allNodeNags(store)).toEqual(beforeNags);
        expect(mainlineReportMarks(store).every((mark) => mark === undefined)).toBe(true);
        // Evaluations are still written.
        expect(store.getState().root.children[0].score?.value).toEqual({ type: "cp", value: 10 });
    });

    test("an annotated game (root comment before the first move) leaves every node's nags unchanged", () => {
        const store = makeStore("unannotated-root-comment", ["e4", "e5", "Nf3", "Nc6"]);
        store.getState().goToMove([]);
        store.getState().setComment("Round 3 game");
        const beforeNags = allNodeNags(store);

        expect(applyReview(store, REVIEW, "unannotated")).toBe(true);
        expect(allNodeNags(store)).toEqual(beforeNags);
    });

    test("an annotated game (mark only) leaves every node's nags unchanged", () => {
        const store = makeStore("unannotated-mark-only", ["e4", "e5", "Nf3", "Nc6"]);
        userMarks(store, [0], "!");
        const beforeNags = allNodeNags(store);

        expect(applyReview(store, REVIEW, "unannotated")).toBe(true);
        expect(allNodeNags(store)).toEqual(beforeNags);
        expect(mainlineReportMarks(store).every((mark) => mark === undefined)).toBe(true);
    });

    test("an annotated game (mark in a variation) leaves every node's nags unchanged", () => {
        const store = makeStore("unannotated-variation-mark", ["e4", "e5", "Nf3", "Nc6"]);
        store.getState().goToMove([0]);
        store.getState().makeMove({ payload: "c5" });
        store.getState().setAnnotation("!?");
        const beforeNags = allNodeNags(store);

        expect(applyReview(store, REVIEW, "unannotated")).toBe(true);
        expect(allNodeNags(store)).toEqual(beforeNags);
    });

    test("an annotated game (prose starting comment of a variation) leaves every node's nags unchanged", () => {
        const store = makeStore("unannotated-starting-comment-prose", ["e4", "e5", "Nf3", "Nc6"]);
        store.getState().goToMove([0]);
        store.getState().makeMove({ payload: "c5" });
        store.setState(
            produce((state: ReturnType<Store["getState"]>) => {
                state.root.children[0].children[1].startingComment =
                    "[%clk 0:04:55] Sicilian alternative";
            }),
        );
        const beforeNags = allNodeNags(store);

        expect(applyReview(store, REVIEW, "unannotated")).toBe(true);
        expect(allNodeNags(store)).toEqual(beforeNags);
    });

    test("an annotated game (comment on a promoted report line) leaves every node's nags unchanged", () => {
        const store = makeStore("unannotated-promoted-report-line", ["e4", "e5", "Nf3", "Nc6"]);
        store.setState(
            produce((state: ReturnType<Store["getState"]>) => {
                // A promoted report line sits at children[0] while keeping reportLine === true.
                state.root.children[0].children[0].reportLine = true;
                state.root.children[0].children[0].comment = "Promoted engine line";
            }),
        );
        const beforeNags = allNodeNags(store);

        expect(applyReview(store, REVIEW, "unannotated")).toBe(true);
        expect(allNodeNags(store)).toEqual(beforeNags);
    });

    test("an unannotated game with only clock commands and commands gets the review's marks", () => {
        const store = makeStore("unannotated-clocks-only", ["e4", "e5", "Nf3", "Nc6"]);
        store.setState(
            produce((state: ReturnType<Store["getState"]>) => {
                state.root.children[0].clock = 295;
                state.root.children[0].commands = "[%emt 0:00:05]";
                state.root.children[0].children[0].clock = 290;
            }),
        );

        expect(applyReview(store, REVIEW, "unannotated")).toBe(true);
        expect(mainlineNags(store)).toEqual([[], [nag("??")], [], [nag("?")], [nag("!")]]);
        expect(mainlineReportMarks(store)).toEqual([
            undefined,
            nag("??"),
            undefined,
            nag("?"),
            nag("!"),
        ]);
    });

    test("an unannotated game with a command-only starting comment gets the review's marks", () => {
        const store = makeStore("unannotated-starting-comment-cmd", ["e4", "e5", "Nf3", "Nc6"]);
        store.getState().goToMove([0]);
        store.getState().makeMove({ payload: "c5" });
        store.setState(
            produce((state: ReturnType<Store["getState"]>) => {
                state.root.children[0].children[1].startingComment =
                    "[%clk 0:04:55] [%emt 0:00:03]";
            }),
        );

        expect(applyReview(store, REVIEW, "unannotated")).toBe(true);
        expect(mainlineNags(store)).toEqual([[], [nag("??")], [], [nag("?")], [nag("!")]]);
    });

    test("an unannotated game with only an earlier review's marks and novelty gets the new review's marks", () => {
        const store = makeStore("unannotated-earlier-report-marks", ["e4", "e5", "Nf3", "Nc6"]);
        expect(applyReview(store, REVIEW, "unannotated")).toBe(true);
        // Add a novelty NAG (146) on move 2 — novelty does not count as player annotation.
        store.setState(
            produce((state: ReturnType<Store["getState"]>) => {
                state.root.children[0].children[0].nags = [ANNOTATION_INFO.N.nag];
            }),
        );

        expect(applyReview(store, [null, "!", null, "??", null], "unannotated")).toBe(true);
        expect(mainlineNags(store)).toEqual([
            [],
            [nag("!")],
            [ANNOTATION_INFO.N.nag],
            [nag("??")],
            [],
        ]);
    });

    test("an unannotated game with comments and marks only inside report lines gets the review's marks", () => {
        const store = makeStore("unannotated-report-line-notes", ["e4", "e5", "Nf3", "Nc6"]);
        store.getState().goToMove([0]);
        store.getState().makeMove({ payload: "c5" });
        store.getState().makeMove({ payload: "Nf3" });
        store.setState(
            produce((state: ReturnType<Store["getState"]>) => {
                const reportBranch = state.root.children[0].children[1];
                reportBranch.reportLine = true;
                reportBranch.comment = "Engine suggestion";
                reportBranch.nags = [nag("!")];
                reportBranch.children[0].comment = "Follow-up";
                reportBranch.children[0].nags = [nag("?")];
            }),
        );

        expect(applyReview(store, REVIEW, "unannotated")).toBe(true);
        expect(mainlineNags(store)).toEqual([[], [nag("??")], [], [nag("?")], [nag("!")]]);
    });

    test("after saving and reopening, earlier review marks count as the player's under unannotated", async () => {
        const store = makeStore("unannotated-reloaded", ["e4", "e5", "Nf3", "Nc6"]);
        expect(applyReview(store, REVIEW, "unannotated")).toBe(true);
        const { root, headers } = store.getState();
        const pgn = getPGN(root, {
            headers,
            comments: true,
            extraMarkups: true,
            glyphs: true,
            variations: true,
        });

        const reloaded = await parsePGN(pgn);
        const reopened = makeStore("unannotated-reloaded-copy", []);
        reopened.getState().setState(reloaded);
        const beforeNags = allNodeNags(reopened);

        expect(applyReview(reopened, [null, "!", "!!", null, "??"], "unannotated")).toBe(true);
        expect(allNodeNags(reopened)).toEqual(beforeNags);
    });
});

describe("a stored review shown on the game", () => {
    const show = (store: Store, marks: Marks, mode: ReportMarksMode = "unmarked") =>
        store.getState().showStoredReview(derivedWith(marks), reviewRequest(store, mode));
    const pgn = (store: Store) =>
        getPGN(store.getState().root, {
            headers: store.getState().headers,
            comments: true,
            extraMarkups: true,
            glyphs: true,
            variations: true,
        });

    test.each(["unmarked", "all", "none"] as const)(
        "with %s it is on the board but not in the saved game",
        (mode) => {
            const store = mixedGame(`shown-${mode}`);
            store.getState().save();
            const before = pgn(store);
            const steps = store.getState().history.past.length;

            expect(show(store, REVIEW, mode)).toBe(true);
            // Own marks stay whatever the choice, "all" included.
            expect(mainlineNags(store)).toEqual([
                [],
                [nag("!"), ANNOTATION_INFO["+-"].nag],
                [nag("?")],
                mode === "none" ? [] : [nag("?")],
                mode === "none" ? [] : [nag("!")],
            ]);
            expect(store.getState().root.children[0].score?.value).toEqual({
                type: "cp",
                value: 10,
            });
            expect(store.getState().report.summary?.shownOnly).toBe(true);
            expect(pgn(store)).toBe(before);
            expect(store.getState().dirty).toBe(false);
            expect(store.getState().history.past).toHaveLength(steps);
        },
    );

    test("the game's own evaluation is what is saved, also after a second review", () => {
        const store = makeStore("shown-over-eval", ["e4", "e5"]);
        store.setState(
            produce((state: ReturnType<Store["getState"]>) => {
                state.root.children[0].score = { value: { type: "cp", value: 55 }, wdl: null };
                state.root.children[0].depth = 33;
            }),
        );
        const before = pgn(store);
        expect(before).toContain("[%eval +0.55,33]");
        show(store, [null, "??", null]);
        show(store, [null, "?", "!"]);
        expect(mainlineNags(store)).toEqual([[], [nag("?")], [nag("!")]]);
        expect(pgn(store)).toBe(before);
    });

    test("a mark the player sets over the review's is saved, the review's others are not", () => {
        const store = makeStore("shown-user-mark", ["e4", "e5"]);
        show(store, [null, "??", "?"]);
        userMarks(store, [0], "!");
        expect(pgn(store)).toContain("1. e4!");
        expect(pgn(store)).not.toContain("e5?");
        expect(pgn(store)).not.toContain("%eval");
    });

    test("a mark an earlier report wrote into the game stays and stays saved", () => {
        const store = makeStore("shown-over-written", ["e4", "e5"]);
        applyReview(store, [null, "??", null], "unmarked");
        const before = pgn(store);
        show(store, [null, "!", "?"]);
        expect(mainlineNags(store)).toEqual([[], [nag("??")], [nag("?")]]);
        expect(pgn(store)).toBe(before);
    });

    test("a report the user runs afterwards is written into the game", () => {
        const store = makeStore("shown-then-run", ["e4", "e5"]);
        show(store, [null, "??", "?"]);
        applyReview(store, [null, "!", null], "unmarked");
        expect(mainlineNags(store)).toEqual([[], [nag("!")], []]);
        expect(pgn(store)).toContain("1. e4!");
        expect(pgn(store)).toContain("%eval");
        expect(store.getState().report.summary?.shownOnly).toBeUndefined();
    });

    test("undo and redo of the player's edits never bring the shown review into the game", () => {
        const store = makeStore("shown-undo", ["e4", "e5"]);
        show(store, [null, "??", "?"]);
        const before = pgn(store);
        store.getState().goToMove([0]);
        store.getState().setComment("my note");
        const edited = pgn(store);
        expect(edited).toContain("my note");
        store.getState().undo();
        expect(pgn(store)).toBe(before);
        expect(mainlineNags(store)).toEqual([[], [nag("??")], [nag("?")]]);
        expect(store.getState().report.summary?.shownOnly).toBe(true);
        store.getState().redo();
        expect(pgn(store)).toBe(edited);

        // Undoing a report that was run over it goes back to the shown review, unsaved.
        applyReview(store, [null, "!", null], "unmarked");
        expect(pgn(store)).toContain("1. e4!");
        store.getState().undo();
        expect(pgn(store)).toBe(edited);
        expect(store.getState().report.summary?.shownOnly).toBe(true);
    });

    test("a reload of the stored game drops the shown review's summary, so it is shown again", () => {
        const store = makeStore("shown-reload", ["e4", "e5"]);
        const stored = structuredClone(store.getState().root);
        show(store, [null, "??", null]);
        store.getState().installStoredGame({ ...store.getState(), ...defaultTree(), root: stored });
        expect(store.getState().report.summary).toBeNull();
        expect(show(store, [null, "??", null])).toBe(true);
        expect(mainlineNags(store)[1]).toEqual([nag("??")]);
    });
});
