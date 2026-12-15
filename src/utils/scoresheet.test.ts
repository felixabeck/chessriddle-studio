import { beforeEach, describe, expect, test, vi } from "vitest";
import { parseUci } from "chessops";
import { INITIAL_FEN, makeFen } from "chessops/fen";
import { makeSan, parseSan } from "chessops/san";
import type { ScoresheetGame } from "@/bindings";
import { headersToPGN } from "@/utils/chess";
import { positionFromFen } from "@/utils/chessops";
import {
    buildScoresheetTree,
    copyBlankClocks,
    findScoresheetCell,
    findScoresheetStuckMove,
    formatScoresheetPhotosTag,
    getScoresheetPhotoIds,
    hasScoresheetPhotoPanel,
    isPlainScoresheetLine,
    matchTypedCorrection,
    parseScoresheetPhotosTag,
    planScoresheetContinuation,
    rankScoresheetCorrections,
    replayScoresheetMoves,
    SCORESHEET_PHOTOS_TAG,
    scoresheetGameToPgn,
    scoresheetLayoutMatchesPhotos,
    type ScoresheetCell,
    withScoresheetPhotoIds,
} from "./scoresheet";

const mocks = vi.hoisted(() => ({
    parsePGN: vi.fn(),
}));

vi.mock("@/utils/chess", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/utils/chess")>();
    return {
        ...actual,
        parsePGN: (...args: unknown[]) => mocks.parsePGN(...args),
    };
});

import {
    createNode,
    defaultTree,
    type ScoresheetReviewLayout,
    type TreeNode,
    type TreeState,
} from "./treeReducer";

function makeParsedTree(sans: string[], result: "1-0" | "0-1" | "1/2-1/2" | "*"): TreeState {
    const tree = defaultTree();
    tree.headers.result = result;
    let cursor: TreeNode = tree.root;
    for (let i = 0; i < sans.length; i += 1) {
        const next: TreeNode = {
            fen: tree.root.fen,
            move: null,
            san: sans[i],
            children: [],
            score: null,
            depth: null,
            halfMoves: i + 1,
            shapes: [],
            nags: [],
            comment: "",
        };
        cursor.children.push(next);
        cursor = next;
    }
    // Mirror `applyGameEndLoadDefault`: non-* result attaches `gameEnd` to the last main-line move.
    if (result !== "*" && cursor !== tree.root) {
        cursor.gameEnd = {};
    }
    return tree;
}

function sampleGame(overrides: Partial<ScoresheetGame> = {}): ScoresheetGame {
    return {
        headers: {
            white: "Alice",
            black: "Bob",
            event: "Club Open",
            site: "Berlin",
            date: "2026.11.24",
            round: "3",
            result: "1-0",
            whiteElo: "1850",
            blackElo: "1790",
        },
        moves: [
            { san: "e4", unsure: false },
            { san: "e5", unsure: true },
            { san: "Nf3", unsure: false },
        ],
        stopped: null,
        ...overrides,
    };
}

beforeEach(() => {
    vi.clearAllMocks();
});

describe("scoresheet tree building", () => {
    test("composes PGN with headers, numbered SAN moves, and optional clock comments", () => {
        const pgn = scoresheetGameToPgn(sampleGame());
        expect(pgn).toContain('[Event "Club Open"]');
        expect(pgn).toContain('[White "Alice"]');
        expect(pgn).toContain('[Black "Bob"]');
        expect(pgn).toContain('[Date "2026.11.24"]');
        expect(pgn).toContain('[WhiteElo "1850"]');
        expect(pgn).toContain('[BlackElo "1790"]');
        expect(pgn).toContain('[Result "1-0"]');
        expect(pgn).toContain("1. e4 e5 2. Nf3 1-0");

        const withClocks = scoresheetGameToPgn(
            sampleGame({
                moves: [
                    { san: "e4", unsure: false, clock: 5160 },
                    { san: "e5", unsure: true },
                    { san: "Nf3", unsure: false, clock: 5190 },
                ],
            }),
        );
        expect(withClocks).toContain("1. e4 {[%clk 1:26:00]} e5 2. Nf3 {[%clk 1:26:30]} 1-0");
    });

    test("takes the sheet's time control, else the remembered pick, and only usable ones", () => {
        const withSheet = (timeControl?: string | null) =>
            sampleGame({ headers: { ...sampleGame().headers, timeControl } });
        expect(scoresheetGameToPgn(withSheet("5400+30"), "3600+30")).toContain(
            '[TimeControl "5400+30"]',
        );
        expect(scoresheetGameToPgn(withSheet(undefined), "3600+30")).toContain(
            '[TimeControl "3600+30"]',
        );
        expect(scoresheetGameToPgn(withSheet(null), "40/5400+30:1800+30")).toContain(
            '[TimeControl "40/5400+30:1800+30"]',
        );
        // An unusable sheet value falls back to the pick; an unusable pick is dropped.
        expect(scoresheetGameToPgn(withSheet("90 min + 30 s"), "3600+30")).toContain(
            '[TimeControl "3600+30"]',
        );
        expect(scoresheetGameToPgn(withSheet(undefined), "ninety")).not.toContain("TimeControl");
        expect(scoresheetGameToPgn(withSheet(undefined))).not.toContain("TimeControl");
        expect(scoresheetGameToPgn(withSheet(" 5400+30 "))).toContain('[TimeControl "5400+30"]');
    });

    test("completely read game keeps game-end default, marks unsure nodes, sets review state and dirty", async () => {
        const game = sampleGame();
        const controller = new AbortController();
        mocks.parsePGN.mockResolvedValueOnce(makeParsedTree(["e4", "e5", "Nf3"], "1-0"));

        const tree = await buildScoresheetTree(game, { signal: controller.signal });

        expect(mocks.parsePGN).toHaveBeenCalledWith(scoresheetGameToPgn(game), undefined, {
            signal: controller.signal,
        });
        const [passedPgn] = mocks.parsePGN.mock.calls[0];
        expect(passedPgn).toContain('[Event "Club Open"]');
        expect(passedPgn).toContain('[White "Alice"]');
        expect(passedPgn).toContain('[Black "Bob"]');
        expect(passedPgn).toContain("1. e4 e5 2. Nf3 1-0");

        const n1 = tree.root.children[0];
        const n2 = n1.children[0];
        const n3 = n2.children[0];
        expect(n1.unsure).toBeUndefined();
        expect(n2.unsure).toBe(true);
        expect(n3.unsure).toBeUndefined();
        // Complete game keeps the default game-end marker.
        expect(n3.gameEnd).toEqual({});
        expect(tree.scoresheetReview).toEqual({});
        expect(tree.dirty).toBe(true);
    });

    test("stopped game strips game-end marker and records stopped ply and tokens", async () => {
        const game = sampleGame({
            stopped: { ply: 3, tokens: ["?", "Bb5", "a6"] },
        });
        mocks.parsePGN.mockResolvedValueOnce(makeParsedTree(["e4", "e5", "Nf3"], "1-0"));

        const tree = await buildScoresheetTree(game);

        const n1 = tree.root.children[0];
        const n2 = n1.children[0];
        const n3 = n2.children[0];
        expect(n3.gameEnd).toBeUndefined();
        expect(tree.scoresheetReview).toEqual({
            stopped: { ply: 3, tokens: ["?", "Bb5", "a6"] },
        });
        expect(tree.dirty).toBe(true);
    });

    test("throws when parsed main-line length differs from returned moves", async () => {
        const game = sampleGame();
        mocks.parsePGN.mockResolvedValueOnce(makeParsedTree(["e4", "e5"], "1-0"));

        await expect(buildScoresheetTree(game)).rejects.toThrow("Scoresheet move count mismatch");
    });
});

function appendSan(parent: TreeNode, san: string): TreeNode {
    const [pos] = positionFromFen(parent.fen);
    if (!pos) throw new Error(`Invalid FEN: ${parent.fen}`);
    const move = parseSan(pos, san);
    if (!move) throw new Error(`Illegal SAN ${san} in ${parent.fen}`);
    const canonical = makeSan(pos, move);
    pos.play(move);
    const child = createNode({
        fen: makeFen(pos.toSetup()),
        move,
        san: canonical,
        halfMoves: parent.halfMoves + 1,
    });
    parent.children.push(child);
    return child;
}

describe("scoresheet continuation helpers", () => {
    test("planScoresheetContinuation after-stop requires review, last main-line move, L > ply, and remaining tokens", () => {
        const tree = defaultTree();
        const e4 = appendSan(tree.root, "e4");
        const e5 = appendSan(e4, "e5");
        const nf3 = appendSan(e5, "Nf3");
        appendSan(nf3, "Nc6"); // L = 4

        const stoppedAt4 = { stopped: { ply: 4, tokens: ["Bb5", "a6"] } };
        const stoppedAt3 = { stopped: { ply: 3, tokens: ["?", "Bb5", "a6"] } };
        const stoppedAt2Exhausted = { stopped: { ply: 2, tokens: ["Nf3", "Nc6"] } };

        // Outside a review -> null.
        expect(planScoresheetContinuation(tree.root, [0, 0, 0, 0], undefined)).toBeNull();
        // L === ply -> null.
        expect(planScoresheetContinuation(tree.root, [0, 0, 0, 0], stoppedAt4)).toBeNull();
        // L < ply -> null.
        expect(
            planScoresheetContinuation(tree.root, [0, 0, 0, 0], {
                stopped: { ply: 6, tokens: ["Ba4"] },
            }),
        ).toBeNull();
        // Not at the last move of the main line -> null.
        expect(planScoresheetContinuation(tree.root, [0, 0, 0], stoppedAt3)).toBeNull();
        // Exhausted (L - ply >= tokens.length) -> null.
        expect(planScoresheetContinuation(tree.root, [0, 0, 0, 0], stoppedAt2Exhausted)).toBeNull();
        // L > ply (4 > 3) at last main-line move -> tokens[4 - 3] = tokens[1] onward.
        expect(planScoresheetContinuation(tree.root, [0, 0, 0, 0], stoppedAt3)).toEqual({
            kind: "after-stop",
            moves: [
                { san: "Bb5", unsure: false },
                { san: "a6", unsure: false },
            ],
        });
    });

    test("planScoresheetContinuation replace-middle combines old main line and sheet tokens only when L >= ply", () => {
        const tree = defaultTree();
        const e4 = appendSan(tree.root, "e4");
        const e5 = appendSan(e4, "e5");
        const nf3 = appendSan(e5, "Nf3");
        nf3.unsure = true;
        appendSan(nf3, "Nc6"); // L = 4
        // User replaces 1...e5 with 1...c5 at [0, 1].
        const c5 = appendSan(e4, "c5");

        // L === ply (4 === 4): includes tokens[0] right after old main-line moves.
        expect(
            planScoresheetContinuation(tree.root, [0, 1], {
                stopped: { ply: 4, tokens: ["Bb5", "a6"] },
            }),
        ).toEqual({
            kind: "replace-middle",
            parentPath: [0],
            oldMainLineMoveCount: 2,
            moves: [
                { san: "Nf3", unsure: true },
                { san: "Nc6", unsure: false },
                { san: "Bb5", unsure: false },
                { san: "a6", unsure: false },
            ],
        });

        // L > ply (4 > 3): appends sheet tokens from old line's length on (tokens[4 - 3] = tokens[1]).
        expect(
            planScoresheetContinuation(tree.root, [0, 1], {
                stopped: { ply: 3, tokens: ["?", "Bb5", "a6"] },
            }),
        ).toEqual({
            kind: "replace-middle",
            parentPath: [0],
            oldMainLineMoveCount: 2,
            moves: [
                { san: "Nf3", unsure: true },
                { san: "Nc6", unsure: false },
                { san: "Bb5", unsure: false },
                { san: "a6", unsure: false },
            ],
        });

        // L < ply (4 < 6): omits stopped tokens so no ply is skipped and no colour shifts.
        expect(
            planScoresheetContinuation(tree.root, [0, 1], {
                stopped: { ply: 6, tokens: ["Ba4"] },
            }),
        ).toEqual({
            kind: "replace-middle",
            parentPath: [0],
            oldMainLineMoveCount: 2,
            moves: [
                { san: "Nf3", unsure: true },
                { san: "Nc6", unsure: false },
            ],
        });

        // Variation of more than one move -> null.
        appendSan(c5, "Nf3");
        expect(planScoresheetContinuation(tree.root, [0, 1], {})).toBeNull();
        expect(planScoresheetContinuation(tree.root, [0, 1, 0], {})).toBeNull();

        // One-move variation beside the LAST main-line move with no remaining sheet tokens -> null.
        appendSan(nf3, "Nf6"); // [0, 0, 0, 1] beside last main-line move Nc6 at [0, 0, 0, 0]
        expect(planScoresheetContinuation(tree.root, [0, 0, 0, 1], {})).toBeNull();
    });

    test("isPlainScoresheetLine allows unsure marks and final gameEnd, and rejects variations, comments (the Coach's too), NAGs, shapes, diagram, and non-final gameEnd", () => {
        const makeLine = () => {
            const t = defaultTree();
            const e4 = appendSan(t.root, "e4");
            const e5 = appendSan(e4, "e5");
            return { e4, e5 };
        };

        const plain = makeLine();
        plain.e4.unsure = true;
        plain.e5.unsure = true;
        plain.e5.gameEnd = {};
        expect(isPlainScoresheetLine(plain.e4)).toBe(true);

        const withNonFinalGameEnd = makeLine();
        withNonFinalGameEnd.e4.gameEnd = {};
        expect(isPlainScoresheetLine(withNonFinalGameEnd.e4)).toBe(false);

        const withComment = makeLine();
        withComment.e5.comment = "note";
        expect(isPlainScoresheetLine(withComment.e4)).toBe(false);

        const withCoachComment = makeLine();
        withCoachComment.e5.coachComment = "The Coach's.";
        expect(isPlainScoresheetLine(withCoachComment.e4)).toBe(false);

        const withCoachLine = makeLine();
        withCoachLine.e4.coachLine = true;
        expect(isPlainScoresheetLine(withCoachLine.e4)).toBe(false);

        const withNag = makeLine();
        withNag.e4.nags = [1];
        expect(isPlainScoresheetLine(withNag.e4)).toBe(false);

        const withShape = makeLine();
        withShape.e5.shapes = [{ orig: "e2", dest: "e4", brush: "green" }];
        expect(isPlainScoresheetLine(withShape.e4)).toBe(false);

        const withDiagram = makeLine();
        withDiagram.e4.diagram = true;
        expect(isPlainScoresheetLine(withDiagram.e4)).toBe(false);

        const withSubVariation = makeLine();
        appendSan(withSubVariation.e4, "c5");
        expect(isPlainScoresheetLine(withSubVariation.e4)).toBe(false);
    });

    test("replayScoresheetMoves resolves strictly, stops at ? or illegal token, and assigns sequential halfMoves", () => {
        const tree = defaultTree();
        const e4 = appendSan(tree.root, "e4");
        const count = replayScoresheetMoves(e4, [
            { san: "e5", unsure: true },
            { san: "Nf3", unsure: false },
            { san: "?", unsure: false },
            { san: "Nc6", unsure: false },
        ]);
        expect(count).toBe(2);
        const e5 = e4.children[0];
        const nf3 = e5.children[0];
        expect(e5.san).toBe("e5");
        expect(e5.halfMoves).toBe(2);
        expect(e5.unsure).toBe(true);
        expect(nf3.san).toBe("Nf3");
        expect(nf3.halfMoves).toBe(3);
        expect(nf3.children).toHaveLength(0);
    });

    test("continuation plans and replayScoresheetMoves carry clocks in seconds across after-stop and replace-middle", () => {
        const tree = defaultTree();
        const e4 = appendSan(tree.root, "e4");
        e4.clock = 5400;
        const e5 = appendSan(e4, "e5");
        e5.clock = 5340;
        const nf3 = appendSan(e5, "Nf3");
        nf3.clock = 5280;
        const nc6 = appendSan(nf3, "Nc6"); // L = 4
        nc6.clock = 5220;

        // after-stop slices stopped.clocks at L - ply (4 - 3 = 1) and exposes stoppedPlyClock when L === ply + 1.
        expect(
            planScoresheetContinuation(tree.root, [0, 0, 0, 0], {
                stopped: { ply: 3, tokens: ["?", "Bb5", "a6"], clocks: [5220, 5160, null] },
            }),
        ).toEqual({
            kind: "after-stop",
            stoppedPlyClock: 5220,
            moves: [
                { san: "Bb5", unsure: false, clock: 5160 },
                { san: "a6", unsure: false },
            ],
        });
        expect(
            planScoresheetContinuation(tree.root, [0, 0, 0, 0], {
                stopped: { ply: 3, tokens: ["?", "Bb5", "a6"], clocks: [null, 5160, null] },
            }),
        ).toEqual({
            kind: "after-stop",
            moves: [
                { san: "Bb5", unsure: false, clock: 5160 },
                { san: "a6", unsure: false },
            ],
        });
        // L > ply + 1 (4 > 2 + 1): user played two moves past the stop, so no stoppedPlyClock.
        expect(
            planScoresheetContinuation(tree.root, [0, 0, 0, 0], {
                stopped: {
                    ply: 2,
                    tokens: ["?", "?", "Bb5", "a6"],
                    clocks: [5280, 5220, 5160, 5100],
                },
            }),
        ).toEqual({
            kind: "after-stop",
            moves: [
                { san: "Bb5", unsure: false, clock: 5160 },
                { san: "a6", unsure: false, clock: 5100 },
            ],
        });

        // replace-middle carries clocks from old main-line nodes AND remaining stopped tokens.
        appendSan(e4, "c5"); // [0, 1]
        const replacePlan = planScoresheetContinuation(tree.root, [0, 1], {
            stopped: { ply: 4, tokens: ["Bb5", "a6"], clocks: [null, 5100] },
        });
        expect(replacePlan).toEqual({
            kind: "replace-middle",
            parentPath: [0],
            oldMainLineMoveCount: 2,
            moves: [
                { san: "Nf3", unsure: false, clock: 5280 },
                { san: "Nc6", unsure: false, clock: 5220 },
                { san: "Bb5", unsure: false },
                { san: "a6", unsure: false, clock: 5100 },
            ],
        });

        // replayScoresheetMoves sets node.clock directly in seconds (not ms).
        const replayed = replayScoresheetMoves(nc6, [
            { san: "Bb5", unsure: false, clock: 5160 },
            { san: "a6", unsure: false },
        ]);
        expect(replayed).toBe(2);
        expect(nc6.children[0].clock).toBe(5160);
        expect(nc6.children[0].children[0].clock).toBeUndefined();
    });
});

describe("ScoresheetPhotos PGN tag helpers", () => {
    const id1 = "a".repeat(64);
    const id2 = "0123456789abcdef".repeat(4);
    const id3 = "b".repeat(64);
    const id4 = "c".repeat(64);
    const id5 = "d".repeat(64);

    test("parseScoresheetPhotosTag accepts 1–4 lowercase 64-hex ids and rejects malformed or oversized values", () => {
        expect(parseScoresheetPhotosTag(id1)).toEqual([id1]);
        expect(parseScoresheetPhotosTag(`${id1},${id2}`)).toEqual([id1, id2]);
        expect(parseScoresheetPhotosTag([id1, id2, id3, id4].join(","))).toEqual([
            id1,
            id2,
            id3,
            id4,
        ]);

        // Rejects empty, >4 ids, uppercase, non-hex, wrong length, whitespace, path traversal.
        for (const bad of [
            undefined,
            "",
            "   ",
            "a".repeat(63),
            "a".repeat(65),
            `A${"a".repeat(63)}`,
            `g${"a".repeat(63)}`,
            `${id1}, ${id2}`,
            ` ${id1}`,
            `${id1},`,
            `,${id1}`,
            "../etc/passwd",
            `${"a".repeat(31)}/${"b".repeat(32)}`,
            `${"a".repeat(31)}\\${"b".repeat(32)}`,
            [id1, id2, id3, id4, id5].join(","),
        ]) {
            expect(parseScoresheetPhotosTag(bad)).toBeNull();
        }
    });

    test("hasScoresheetPhotoPanel is true for active review or well-formed tag, false for malformed tag", () => {
        const plain = defaultTree();
        expect(hasScoresheetPhotoPanel(plain)).toBe(false);

        const withReview = { ...defaultTree(), scoresheetReview: {} };
        expect(hasScoresheetPhotoPanel(withReview)).toBe(true);

        const withValidTag = defaultTree();
        withValidTag.headers = withScoresheetPhotoIds(withValidTag.headers, [id1, id2]);
        expect(getScoresheetPhotoIds(withValidTag.headers)).toEqual([id1, id2]);
        expect(hasScoresheetPhotoPanel(withValidTag)).toBe(true);

        // Malformed tag gives no reference and no Photo panel, and headersToPGN preserves it untouched.
        const withMalformedTag = defaultTree();
        withMalformedTag.headers = {
            ...withMalformedTag.headers,
            other: { [SCORESHEET_PHOTOS_TAG]: "../malformed" },
        };
        expect(getScoresheetPhotoIds(withMalformedTag.headers)).toBeNull();
        expect(hasScoresheetPhotoPanel(withMalformedTag)).toBe(false);
        expect(headersToPGN(withMalformedTag.headers)).toContain(
            `[${SCORESHEET_PHOTOS_TAG} "../malformed"]`,
        );
    });

    test("buildScoresheetTree attaches ScoresheetPhotos when photoIds are provided", async () => {
        const game = sampleGame();
        mocks.parsePGN.mockResolvedValueOnce(makeParsedTree(["e4", "e5", "Nf3"], "1-0"));
        const tree = await buildScoresheetTree(game, { photoIds: [id1, id2] });
        expect(tree.headers.other?.[SCORESHEET_PHOTOS_TAG]).toBe(`${id1},${id2}`);
        expect(formatScoresheetPhotosTag([id1, id2])).toBe(`${id1},${id2}`);
        expect(formatScoresheetPhotosTag([])).toBeNull();
        expect(formatScoresheetPhotosTag(["not-hex"])).toBeNull();
    });
});

const LAYOUT_ID_1 = "a".repeat(64);
const LAYOUT_ID_2 = "b".repeat(64);

function twoPageLayout(
    photoIds: string[] | null = [LAYOUT_ID_1, LAYOUT_ID_2],
): ScoresheetReviewLayout {
    return {
        photoIds,
        blocks: [
            {
                page: 0,
                firstMove: 1,
                rows: 20,
                topLeft: [100, 200],
                topRight: [300, 200],
                bottomLeft: [100, 800],
                bottomRight: [300, 800],
            },
            {
                page: 1,
                firstMove: 21,
                rows: 20,
                topLeft: [400, 100],
                topRight: [600, 100],
                bottomLeft: [400, 900],
                bottomRight: [600, 900],
            },
        ],
    };
}

function expectCell(cell: ScoresheetCell | null, page: number, quad: [number, number][]): void {
    expect(cell).not.toBeNull();
    expect(cell!.page).toBe(page);
    cell!.quad.forEach(([x, y], index) => {
        expect(x).toBeCloseTo(quad[index][0], 6);
        expect(y).toBeCloseTo(quad[index][1], 6);
    });
}

function mainLinePath(plies: number): number[] {
    return Array.from({ length: plies }, () => 0);
}

describe("scoresheet layout cells", () => {
    const tree = makeParsedTree(
        Array.from({ length: 41 }, (_, index) => `m${index + 1}`),
        "*",
    );
    const layout = twoPageLayout();

    test("maps White and Black of a move to the left and right half of its block row, widened by the marker margin", () => {
        // Move 1: row 0 of 20 → v from -0.01 to 0.06; White u from -0.03 to 0.53, Black 0.47 to 1.03.
        expectCell(findScoresheetCell(layout, tree.root, mainLinePath(1)), 0, [
            [94, 194],
            [206, 194],
            [206, 236],
            [94, 236],
        ]);
        expectCell(findScoresheetCell(layout, tree.root, mainLinePath(2)), 0, [
            [194, 194],
            [306, 194],
            [306, 236],
            [194, 236],
        ]);
        // Move 20 Black: the block's last row.
        expectCell(findScoresheetCell(layout, tree.root, mainLinePath(40)), 0, [
            [194, 764],
            [306, 764],
            [306, 806],
            [194, 806],
        ]);
        // Move 21 White: the first row of the second block, on the second photo.
        expectCell(findScoresheetCell(layout, tree.root, mainLinePath(41)), 1, [
            [394, 92],
            [506, 92],
            [506, 148],
            [394, 148],
        ]);
    });

    test("interpolates between all four corners of a tilted, perspective-distorted block", () => {
        const corners = {
            topLeft: [100, 100] as [number, number],
            topRight: [300, 120] as [number, number],
            bottomLeft: [120, 500] as [number, number],
            bottomRight: [340, 560] as [number, number],
        };
        const tilted: ScoresheetReviewLayout = {
            photoIds: null,
            blocks: [{ page: 0, firstMove: 1, rows: 2, ...corners }],
        };
        const bilinear = (u: number, v: number): [number, number] => {
            const top = [
                corners.topLeft[0] + (corners.topRight[0] - corners.topLeft[0]) * u,
                corners.topLeft[1] + (corners.topRight[1] - corners.topLeft[1]) * u,
            ];
            const bottom = [
                corners.bottomLeft[0] + (corners.bottomRight[0] - corners.bottomLeft[0]) * u,
                corners.bottomLeft[1] + (corners.bottomRight[1] - corners.bottomLeft[1]) * u,
            ];
            return [top[0] + (bottom[0] - top[0]) * v, top[1] + (bottom[1] - top[1]) * v];
        };
        // Move 2 Black: the bottom-right cell, u from 0.47 to 1.03, v from 0.4 to 1.1.
        expectCell(findScoresheetCell(tilted, tree.root, mainLinePath(4)), 0, [
            bilinear(0.47, 0.4),
            bilinear(1.03, 0.4),
            bilinear(1.03, 1.1),
            bilinear(0.47, 1.1),
        ]);
    });

    test("a variation move takes the cell of its ply", () => {
        const withVariation = makeParsedTree(["e4", "e5", "Nf3"], "*");
        const e4 = withVariation.root.children[0];
        e4.children.push({ ...e4.children[0], san: "c5", children: [], halfMoves: 2 });
        expect(findScoresheetCell(layout, withVariation.root, [0, 1])).toEqual(
            findScoresheetCell(layout, withVariation.root, [0, 0]),
        );
    });

    test("returns no cell without a layout, at the start, for an uncovered move, an unresolvable path or a non-standard start", () => {
        expect(findScoresheetCell(undefined, tree.root, mainLinePath(1))).toBeNull();
        expect(findScoresheetCell(layout, tree.root, [])).toBeNull();
        expect(findScoresheetCell(layout, tree.root, [0, 5])).toBeNull();
        const firstBlockOnly: ScoresheetReviewLayout = { ...layout, blocks: [layout.blocks[0]] };
        expect(findScoresheetCell(firstBlockOnly, tree.root, mainLinePath(41))).toBeNull();

        const fromPosition = makeParsedTree(["e4"], "*");
        fromPosition.root.fen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
        expect(findScoresheetCell(layout, fromPosition.root, [0])).toBeNull();
        const shifted = makeParsedTree(["e4"], "*");
        shifted.root.halfMoves = 1;
        expect(findScoresheetCell(layout, shifted.root, [0])).toBeNull();
    });

    test("a layout matches only the photos it was read from", () => {
        expect(scoresheetLayoutMatchesPhotos(layout, [LAYOUT_ID_1, LAYOUT_ID_2])).toBe(true);
        expect(scoresheetLayoutMatchesPhotos(layout, [LAYOUT_ID_2, LAYOUT_ID_1])).toBe(false);
        expect(scoresheetLayoutMatchesPhotos(layout, [LAYOUT_ID_1])).toBe(false);
        expect(scoresheetLayoutMatchesPhotos(layout, null)).toBe(false);
        expect(scoresheetLayoutMatchesPhotos(twoPageLayout(null), null)).toBe(true);
        expect(scoresheetLayoutMatchesPhotos(twoPageLayout(null), [LAYOUT_ID_1])).toBe(false);
    });

    test("buildScoresheetTree keeps the reading's layout bound to the attached photo ids, or to none", async () => {
        const blocks = twoPageLayout().blocks;
        mocks.parsePGN.mockResolvedValueOnce(makeParsedTree(["e4", "e5", "Nf3"], "1-0"));
        const stored = await buildScoresheetTree(
            sampleGame({ layout: blocks, stopped: { ply: 3, tokens: ["?"] } }),
            { photoIds: [LAYOUT_ID_1, LAYOUT_ID_2] },
        );
        expect(stored.scoresheetReview).toEqual({
            stopped: { ply: 3, tokens: ["?"] },
            layout: { photoIds: [LAYOUT_ID_1, LAYOUT_ID_2], blocks },
        });
        expect(stored.scoresheetReview!.layout!.blocks[0]).not.toBe(blocks[0]);

        mocks.parsePGN.mockResolvedValueOnce(makeParsedTree(["e4", "e5", "Nf3"], "1-0"));
        const unsaved = await buildScoresheetTree(sampleGame({ layout: blocks }));
        expect(unsaved.scoresheetReview).toEqual({ layout: { photoIds: null, blocks } });

        mocks.parsePGN.mockResolvedValueOnce(makeParsedTree(["e4", "e5", "Nf3"], "1-0"));
        const none = await buildScoresheetTree(sampleGame({ layout: [] }));
        expect(none.scoresheetReview).toEqual({});
    });
});

describe("fixing a stuck sheet move", () => {
    // White: Kg1, Rd1, pawns f2 g2 h2; Black: Kg8, pawns f7 g7 h7. White to move.
    const ROOK_FEN = "6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1";

    test("ranks the moves most like the misread one first", () => {
        expect(rankScoresheetCorrections(ROOK_FEN, "Rd8")[0]).toBe("Rd8#");
        // A dropped piece letter: the rook move to the same square beats other edits.
        const ranked = rankScoresheetCorrections("K7/8/8/8/8/6k1/8/R7 w - - 0 1", "g1");
        expect(ranked[0]).toBe("Rg1+");
        expect(rankScoresheetCorrections(INITIAL_FEN, "e4")[0]).toBe("e4");
        // At equal edits the same target square comes first, then the same piece, then board order.
        const italian = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3";
        const nc4 = rankScoresheetCorrections(italian, "Nc4");
        expect(nc4.slice(0, 2).sort()).toEqual(["Bc4", "c4"]);
        expect(nc4[2]).toBe("Nc3");
        const twoKnights = rankScoresheetCorrections("7k/8/8/8/8/1N3N2/8/2B4K w - - 0 1", "Nd2");
        expect(twoKnights.slice(0, 3)).toEqual(["Nbd2", "Nfd2", "Bd2"]);
        // A square written from the other side of the board, by the same piece or pawn: a5 as h5
        // (files), c6 as c3 (ranks), f6 as c3 (both); each beats every one-character change.
        // From White's start "h5" reads as a4 (both mirrored) or h4 (rank mirrored), before h3.
        expect(rankScoresheetCorrections(INITIAL_FEN, "h5").slice(0, 3)).toEqual([
            "a4",
            "h4",
            "h3",
        ]);
        const afterE4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
        // Black's a-pawn is blocked, so "a5" was h5 written from White's side; b5 is one
        // character off too and comes earlier on the board, yet ranks behind.
        const blockedA = "4k3/1p5p/p7/P7/8/8/8/4K3 b - - 0 1";
        expect(rankScoresheetCorrections(blockedA, "a5").slice(0, 2)).toEqual(["h5", "b5"]);
        expect(rankScoresheetCorrections(afterE4, "c3").slice(0, 3)).toEqual(["c6", "f6", "c5"]);
        // Both mirrored knight readings of "Nc3" lead.
        expect(rankScoresheetCorrections(afterE4, "Nc3").slice(0, 2)).toEqual(["Nc6", "Nf6"]);
        // Another piece on a mirrored square is no mirrored reading: Be2 for "Nd2" stays behind
        // the knight's one-character changes Nd4 and Nd6.
        const knightAndBishop = rankScoresheetCorrections(
            "4k3/8/8/1N6/8/8/8/5B1K w - - 0 1",
            "Nd2",
        );
        expect(knightAndBishop.slice(0, 2)).toEqual(["Nd4", "Nd6+"]);
        expect(knightAndBishop.indexOf("Be2")).toBeGreaterThan(1);
        // A mirrored move that needs a disambiguating file still counts as the mirrored reading.
        expect(
            rankScoresheetCorrections("4k3/8/8/8/8/2N3N1/8/2B4K w - - 0 1", "Nd2").slice(0, 3),
        ).toEqual(["Nce2", "Nge2", "Bd2"]);
        // The token itself, when legal, still comes first.
        expect(rankScoresheetCorrections(afterE4, "a5")[0]).toBe("a5");
        // A move without a square (castling) has no mirrored reading.
        expect(
            rankScoresheetCorrections("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", "O-O-O+").slice(0, 2),
        ).toEqual(["O-O-O", "O-O"]);
        // Without a mirrored reading the order is untouched: one-character changes in board
        // order, then the two-character ones in board order.
        expect(rankScoresheetCorrections("K7/8/8/8/8/6k1/8/R7 w - - 0 1", "Rd4")).toEqual([
            "Rd1",
            "Ra4",
            "Rb1",
            "Rc1",
            "Re1",
            "Rf1",
            "Rg1+",
            "Rh1",
            "Ra2",
            "Ra3+",
            "Ra5",
            "Ra6",
            "Ra7",
            "Ka7",
            "Kb7",
            "Kb8",
        ]);
    });

    test("lists every legal move once, castling and each promotion included", () => {
        const castling = rankScoresheetCorrections("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", "?");
        expect(castling.filter((san) => san === "O-O")).toHaveLength(1);
        expect(castling.filter((san) => san === "O-O-O")).toHaveLength(1);
        expect(new Set(castling).size).toBe(castling.length);
        expect(rankScoresheetCorrections(INITIAL_FEN, "?")).toHaveLength(20);

        const promotions = rankScoresheetCorrections("8/P7/8/8/8/8/8/k6K w - - 0 1", "a8");
        expect(promotions.slice(0, 4).sort()).toEqual(["a8=B", "a8=N", "a8=Q+", "a8=R+"]);
    });

    test("matches typed text in English or the reader's letters, exact matches first", () => {
        const sans = ["Rg5", "Kg5", "g5", "Rxg7"];
        const german = { K: "K", Q: "D", R: "T", B: "L", N: "S" } as const;
        expect(matchTypedCorrection(sans, "Tg5", german)).toEqual({
            matches: ["Rg5"],
            exact: 1,
            typed: true,
        });
        expect(matchTypedCorrection(sans, "g5", german)).toEqual({
            matches: ["g5", "Rg5", "Kg5"],
            exact: 1,
            typed: true,
        });
        // Without the reader's letters only English letters match.
        expect(matchTypedCorrection(sans, "Tg5").matches).toEqual([]);
        expect(matchTypedCorrection(sans, "Rg7")).toEqual({
            matches: ["Rxg7"],
            exact: 1,
            typed: true,
        });
        // Spanish "R" is the king, English "R" the rook: two exact matches, none chosen alone.
        const spanish = { K: "R", Q: "D", R: "T", B: "A", N: "C" } as const;
        expect(matchTypedCorrection(sans, "Rg5", spanish).exact).toBe(2);
        expect(matchTypedCorrection(["O-O", "Kf1"], "0-0").matches).toEqual(["O-O"]);
        // Only ignored characters count as nothing typed.
        expect(matchTypedCorrection(sans, "  ")).toEqual({ matches: sans, exact: 0, typed: false });
        expect(matchTypedCorrection(sans, "+?")).toEqual({ matches: sans, exact: 0, typed: false });
    });

    function line(sans: string[]): TreeNode {
        const root = defaultTree().root;
        let tail = root;
        for (const san of sans) tail = appendSan(tail, san);
        return root;
    }

    test("finds the stuck move at the stop and past it only when the next sheet move does not fit", () => {
        const atStop = line(["e4", "e5", "Nf3"]);
        const stopped = { ply: 3, tokens: ["Nc5", "Bb5", "Qxf7"], clocks: [60, null, 50] };
        expect(findScoresheetStuckMove(atStop, { stopped })).toEqual({
            token: "Nc5",
            fen: atStop.children[0].children[0].children[0].fen,
            moveNumber: 2,
            color: "black",
            clock: 60,
            rest: [
                { san: "Bb5", unsure: false },
                { san: "Qxf7", unsure: false, clock: 50 },
            ],
        });
        // At the stop even a legal sheet move is offered for fixing (nothing else would replay it).
        expect(
            findScoresheetStuckMove(atStop, { stopped: { ply: 3, tokens: ["Nc6"] } })?.token,
        ).toBe("Nc6");

        const past = line(["e4", "e5", "Nf3", "Nc6"]);
        expect(findScoresheetStuckMove(past, { stopped })).toBeNull();
        expect(planScoresheetContinuation(past, [0, 0, 0, 0], { stopped })?.kind).toBe(
            "after-stop",
        );

        const pastBb5 = line(["e4", "e5", "Nf3", "Nc6", "Bb5"]);
        expect(findScoresheetStuckMove(pastBb5, { stopped })).toMatchObject({
            token: "Qxf7",
            moveNumber: 3,
            color: "black",
            clock: 50,
            rest: [],
        });

        expect(findScoresheetStuckMove(line(["e4"]), { stopped })).toBeNull();
        expect(findScoresheetStuckMove(atStop, {})).toBeNull();
        expect(findScoresheetStuckMove(atStop, undefined)).toBeNull();
    });
});

describe("blank times copied from the time above", () => {
    /** A main line whose moves carry `clocks` in game order; `null` is a move without a time. */
    function clockedTree(clocks: (number | null)[], timeControl?: string): TreeState {
        const tree = makeParsedTree(
            clocks.map((_, index) => `m${index}`),
            "*",
        );
        tree.headers.time_control = timeControl;
        let node = tree.root;
        for (const clock of clocks) {
            node = node.children[0];
            if (clock !== null) node.clock = clock;
        }
        return tree;
    }

    function mainLine(root: TreeNode): TreeNode[] {
        const nodes: TreeNode[] = [];
        for (let node = root.children[0]; node; node = node.children[0]) nodes.push(node);
        return nodes;
    }

    /** White's clocks in move order, a copied one as a string. */
    const whiteClocks = (root: TreeNode) =>
        mainLine(root)
            .filter((node) => node.halfMoves % 2 === 1)
            .map((node) => (node.clockCopied ? `copy ${node.clock}` : node.clock));

    /** White's clocks `clocks` with Black's moves untimed between them. */
    const whiteOnly = (clocks: (number | null)[], timeControl?: string) =>
        clockedTree(
            clocks.flatMap((clock) => [clock, null]),
            timeControl,
        );

    test("fills only the gaps between a side's own written times", () => {
        const { root, headers } = whiteOnly([null, 5400, null, 5340, null, null, 5280, null]);
        const filled = copyBlankClocks(root, headers, true);
        // 3 of 7 moves from the first written time on: under half, so nothing is copied.
        expect(filled).toBe(root);

        const dense = whiteOnly([null, 5400, null, 5340, null, 5280, 5220, null]);
        const copied = copyBlankClocks(dense.root, dense.headers, true);
        expect(whiteClocks(copied)).toEqual([
            undefined,
            5400,
            "copy 5400",
            5340,
            "copy 5340",
            5280,
            5220,
            undefined,
        ]);
        const black = mainLine(copied).filter((node) => node.halfMoves % 2 === 0);
        expect(black.every((node) => node.clock === undefined)).toBe(true);
        // The tree it was given is untouched.
        expect(whiteClocks(dense.root)[2]).toBeUndefined();
    });

    test("exactly half of the moves written is enough", () => {
        const { root, headers } = whiteOnly([5400, null, 5340, null]);
        expect(whiteClocks(copyBlankClocks(root, headers, true))).toEqual([
            5400,
            "copy 5400",
            5340,
            undefined,
        ]);
    });

    test("blank opening moves before the first written time do not count against the side", () => {
        // 2 of 3 moves from the first written time on, but only 2 of 6 in the whole game.
        const { root, headers } = whiteOnly([null, null, null, 5400, null, 5340]);
        expect(whiteClocks(copyBlankClocks(root, headers, true))).toEqual([
            undefined,
            undefined,
            undefined,
            5400,
            "copy 5400",
            5340,
        ]);
    });

    test("the sides are judged apart", () => {
        // White writes every time but one, Black two of five.
        const { root, headers } = clockedTree([
            5400,
            5400,
            null,
            null,
            5340,
            null,
            5280,
            5000,
            5220,
            null,
        ]);
        const copied = copyBlankClocks(root, headers, true);
        expect(whiteClocks(copied)).toEqual([5400, "copy 5400", 5340, 5280, 5220]);
        expect(
            mainLine(copied)
                .filter((node) => node.halfMoves % 2 === 0)
                .map((node) => node.clock),
        ).toEqual([5400, undefined, undefined, 5000, undefined]);
    });

    test("copies nothing from the move that earns the next period's time on", () => {
        const clocks = [600, null, 300, null, null, 2000, 1900, 1800];
        // Two-period control with the bonus on White's move 4.
        const { root, headers } = whiteOnly(clocks, "4/900+30:1800+30");
        expect(whiteClocks(copyBlankClocks(root, headers, true))).toEqual([
            600,
            "copy 600",
            300,
            undefined,
            undefined,
            2000,
            1900,
            1800,
        ]);
        const single = whiteOnly(clocks, "900+30");
        expect(whiteClocks(copyBlankClocks(single.root, single.headers, true)).slice(3, 5)).toEqual(
            ["copy 300", "copy 300"],
        );
    });

    test("follows a corrected time, keeps an unchanged tree, and is removed again when off", () => {
        const { root, headers } = whiteOnly([5400, null, 5340]);
        const copied = copyBlankClocks(root, headers, true);
        expect(copyBlankClocks(copied, headers, true)).toBe(copied);

        const corrected = structuredClone(copied);
        corrected.children[0].clock = 5460;
        expect(whiteClocks(copyBlankClocks(corrected, headers, true))).toEqual([
            5460,
            "copy 5460",
            5340,
        ]);

        const off = copyBlankClocks(copied, headers, false);
        expect(off).toEqual(root);
        expect(copyBlankClocks(off, headers, false)).toBe(off);
    });

    test("a copied clock in a variation is removed, a written one stays", () => {
        const { root, headers } = whiteOnly([5400, null, 5340]);
        const side = createNode({ fen: root.fen, move: parseUci("e2e4")!, san: "x", halfMoves: 1 });
        side.clock = 5000;
        side.clockCopied = true;
        const written = createNode({
            fen: root.fen,
            move: parseUci("d2d4")!,
            san: "y",
            halfMoves: 1,
        });
        written.clock = 4000;
        root.children.push(side, written);
        const settled = copyBlankClocks(root, headers, true);
        expect(settled.children[1].clock).toBeUndefined();
        expect(settled.children[1].clockCopied).toBeUndefined();
        expect(settled.children[2].clock).toBe(4000);
    });

    test("an imported sheet opens with its blank times copied only when asked", async () => {
        const game = sampleGame({
            moves: [
                { san: "e4", unsure: false, clock: 5400 },
                { san: "e5", unsure: false },
                { san: "Nf3", unsure: false },
                { san: "Nc6", unsure: false },
                { san: "Bb5", unsure: false, clock: 5340 },
            ],
        });
        const parsed = () => whiteOnly([5400, null, 5340].slice(0, 3));
        const trimmed = () => {
            const tree = parsed();
            mainLine(tree.root)[4].children = [];
            return tree;
        };
        mocks.parsePGN.mockResolvedValueOnce(trimmed());
        const on = await buildScoresheetTree(game, { copyBlankTimes: true });
        expect(whiteClocks(on.root)).toEqual([5400, "copy 5400", 5340]);
        expect(on.scoresheetReview?.copyBlankTimes).toBe(true);

        mocks.parsePGN.mockResolvedValueOnce(trimmed());
        const off = await buildScoresheetTree(game, { copyBlankTimes: false });
        expect(whiteClocks(off.root)).toEqual([5400, undefined, 5340]);
        expect(off.scoresheetReview).toEqual({});
    });
});
