import { parseSan } from "chessops/san";
import { describe, expect, test } from "vitest";
import type { NotebookEntry } from "@/bindings";
import { positionFromFen } from "@/utils/chessops";
import { defaultTree, type TreeNode } from "@/utils/treeReducer";
import {
    buildLessonAnalysisTree,
    buildLessonDefaultsFromTree,
    buildLessonSourceFromHeaders,
    formatLessonLine,
    groupNotebookEntries,
    hasNotebookDraftErrors,
    NOTEBOOK_DEFAULT_LINE_MOVES,
    NOTEBOOK_MAX_BODY_BYTES,
    NOTEBOOK_MAX_GROUP_CHARS,
    NOTEBOOK_MAX_LINE_MOVE_CHARS,
    NOTEBOOK_MAX_LINE_MOVES,
    NOTEBOOK_MAX_POSITION_FEN_CHARS,
    NOTEBOOK_MAX_SEARCH_CHARS,
    NOTEBOOK_MAX_SOURCE_CHARS,
    NOTEBOOK_MAX_TITLE_CHARS,
    prepareNotebookDraft,
    replayLessonLine,
    validateLessonLine,
    validateLessonPosition,
    validateNotebookSearch,
} from "./notebook";

function makeEntry(overrides: Partial<NotebookEntry> = {}): NotebookEntry {
    return {
        id: "entry-1",
        kind: "principle",
        title: "Develop pieces",
        body: "Bring out knights before bishops.",
        group: null,
        source: null,
        inFocus: false,
        archived: false,
        positionFen: null,
        orientation: null,
        lineSan: [],
        createdAt: 1000,
        updatedAt: 1000,
        ...overrides,
    };
}

describe("prepareNotebookDraft", () => {
    test("accepts a valid draft at exact bounds", () => {
        const { errors } = prepareNotebookDraft({
            title: "a".repeat(NOTEBOOK_MAX_TITLE_CHARS),
            body: "b".repeat(NOTEBOOK_MAX_BODY_BYTES),
            group: "g".repeat(NOTEBOOK_MAX_GROUP_CHARS),
            source: "s".repeat(NOTEBOOK_MAX_SOURCE_CHARS),
        });
        expect(hasNotebookDraftErrors(errors)).toBe(false);
    });

    test("rejects empty, overlong, and control-character titles", () => {
        expect(
            prepareNotebookDraft({ title: "   ", body: "", group: "", source: "" }).errors.title,
        ).toBe("titleRequired");
        expect(
            prepareNotebookDraft({
                title: "a".repeat(NOTEBOOK_MAX_TITLE_CHARS + 1),
                body: "",
                group: "",
                source: "",
            }).errors.title,
        ).toBe("titleTooLong");
        expect(
            prepareNotebookDraft({ title: "Line 1\nLine 2", body: "", group: "", source: "" })
                .errors.title,
        ).toBe("titleControlChars");
    });

    test("checks body byte length (UTF-8) and NUL bytes", () => {
        // 3-byte UTF-8 character repeated so char count < 16384 but bytes > 16384
        const multibyte = "棋".repeat(Math.floor(NOTEBOOK_MAX_BODY_BYTES / 3) + 1);
        expect(
            prepareNotebookDraft({ title: "Valid", body: multibyte, group: "", source: "" }).errors
                .body,
        ).toBe("bodyTooLarge");
        expect(
            prepareNotebookDraft({ title: "Valid", body: "abc\0def", group: "", source: "" }).errors
                .body,
        ).toBe("bodyControlChars");
    });

    test("rejects overlong or control-character group and source", () => {
        const { errors } = prepareNotebookDraft({
            title: "Valid",
            body: "",
            group: "g".repeat(NOTEBOOK_MAX_GROUP_CHARS + 1),
            source: "s".repeat(NOTEBOOK_MAX_SOURCE_CHARS + 1),
        });
        expect(errors.group).toBe("groupTooLong");
        expect(errors.source).toBe("sourceTooLong");

        const { errors: ctrl } = prepareNotebookDraft({
            title: "Valid",
            body: "",
            group: "bad\tgroup",
            source: "bad\nsource",
        });
        expect(ctrl.group).toBe("groupControlChars");
        expect(ctrl.source).toBe("sourceControlChars");
    });
    test("checks search query bounds matching native normalize_search", () => {
        expect(validateNotebookSearch("")).toBeNull();
        expect(validateNotebookSearch("   ")).toBeNull();
        expect(validateNotebookSearch("q".repeat(NOTEBOOK_MAX_SEARCH_CHARS))).toBeNull();
        expect(validateNotebookSearch("q".repeat(NOTEBOOK_MAX_SEARCH_CHARS + 1))).toBe(
            "searchTooLong",
        );
        expect(validateNotebookSearch("abc\0def")).toBe("searchInvalid");
    });
});

describe("groupNotebookEntries", () => {
    test("separates focused active principles and places ungrouped entries before named groups", () => {
        const pFocus = makeEntry({ id: "f1", inFocus: true, group: "Endgame" });
        const pUngrouped = makeEntry({ id: "u1", group: null });
        const pGroupA = makeEntry({ id: "a1", group: "Calculation" });
        const pGroupB = makeEntry({ id: "b1", group: "Endgame" });
        const pArchived = makeEntry({
            id: "ar1",
            archived: true,
            inFocus: false,
            group: "Calculation",
        });

        const grouped = groupNotebookEntries([pFocus, pUngrouped, pGroupA, pGroupB, pArchived]);
        expect(grouped.focused.map((e) => e.id)).toEqual(["f1"]);
        expect(grouped.groups.map((g) => [g.label, g.entries.map((e) => e.id)])).toEqual([
            [null, ["u1"]],
            ["Calculation", ["a1", "ar1"]],
            ["Endgame", ["b1"]],
        ]);
    });
});

function appendSanChain(parent: TreeNode, sans: string[]): TreeNode {
    const [pos] = positionFromFen(parent.fen);
    if (!pos) throw new Error(`Invalid FEN in test: ${parent.fen}`);
    let cur = parent;
    for (const san of sans) {
        const move = parseSan(pos, san);
        if (!move) throw new Error(`Illegal test move ${san} from ${cur.fen}`);
        pos.play(move);
        const child: TreeNode = {
            fen: buildFenAfter(cur.fen, san),
            move,
            san,
            children: [],
            score: null,
            depth: null,
            halfMoves: cur.halfMoves + 1,
            shapes: [],
            nags: [],
            comment: "",
        };
        cur.children.push(child);
        cur = child;
    }
    return cur;
}

function buildFenAfter(fen: string, san: string): string {
    const checked = validateLessonPosition(fen);
    if (checked.status !== "ok") throw new Error(`Invalid FEN: ${fen}`);
    const replay = replayLessonLine(checked.position, [san]);
    if (!replay.ok || replay.steps.length !== 1) throw new Error(`Illegal move: ${san}`);
    return replay.steps[0].fenAfter;
}

describe("lesson position and line validation (N2, N7)", () => {
    test("rejects positions the analysis board rejects: no kings, side not to move in check, pawn on back rank", () => {
        // Empty board / no kings
        expect(validateLessonPosition("8/8/8/8/8/8/8/8 w - - 0 1")).toEqual({
            status: "error",
            error: "positionInvalid",
        });
        // Missing black king
        expect(validateLessonPosition("8/8/8/8/8/8/8/4K3 w - - 0 1")).toEqual({
            status: "error",
            error: "positionInvalid",
        });
        // Side not to move (Black) is already in check with White to move
        expect(validateLessonPosition("4k3/8/8/8/8/8/4R3/4K3 w - - 0 1")).toEqual({
            status: "error",
            error: "positionInvalid",
        });
        // Pawn on the 8th rank (back rank)
        expect(validateLessonPosition("4k2P/8/8/8/8/8/8/4K3 w - - 0 1")).toEqual({
            status: "error",
            error: "positionInvalid",
        });
        // Overlong FEN
        expect(validateLessonPosition("a".repeat(NOTEBOOK_MAX_POSITION_FEN_CHARS + 1))).toEqual({
            status: "error",
            error: "positionTooLong",
        });
        // Control characters
        expect(
            validateLessonPosition("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1\n"),
        ).toEqual({
            status: "error",
            error: "positionInvalid",
        });
    });

    test("normalises impossible en-passant squares away while preserving valid ones", () => {
        // Impossible ep square: Black to move with e6 (should be 3rd rank e3)
        const impossibleEp = validateLessonPosition(
            "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e6 0 1",
        );
        expect(impossibleEp).toMatchObject({
            status: "ok",
            fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
        });

        // Valid legal ep square: e3 with Black pawn on d4 able to capture en passant
        const validEp = validateLessonPosition(
            "rnbqkbnr/ppp1pppp/8/8/3pP3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 2",
        );
        expect(validEp).toMatchObject({
            status: "ok",
            fen: "rnbqkbnr/ppp1pppp/8/8/3pP3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 2",
        });
    });

    test("validates legal SAN lines, strips move numbers, and rejects illegal/overlong lines", () => {
        const start = validateLessonPosition(
            "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        );
        if (start.status !== "ok") throw new Error("expected valid start");

        expect(validateLessonLine(start.position, "1. e4 e5 2. Nf3 Nc6")).toEqual({
            status: "ok",
            moves: ["e4", "e5", "Nf3", "Nc6"],
        });

        expect(validateLessonLine(start.position, "e4 e5 Qh5 Ke7 Qxe5")).toEqual({
            status: "ok",
            moves: ["e4", "e5", "Qh5", "Ke7", "Qxe5#"],
        });

        expect(validateLessonLine(start.position, "e4 e6 Bb5")).toEqual({
            status: "ok",
            moves: ["e4", "e6", "Bb5"],
        });

        expect(validateLessonLine(start.position, "e4 Nf6 Qxe4")).toEqual({
            status: "error",
            error: "lineIllegalMove",
            invalidMove: "Qxe4",
        });

        const tooMany = Array.from({ length: NOTEBOOK_MAX_LINE_MOVES + 1 }, () => "e4");
        expect(validateLessonLine(start.position, tooMany)).toEqual({
            status: "error",
            error: "lineTooManyMoves",
        });

        expect(
            validateLessonLine(start.position, ["a".repeat(NOTEBOOK_MAX_LINE_MOVE_CHARS + 1)]),
        ).toEqual({
            status: "error",
            error: "lineMoveTooLong",
            invalidMove: "a".repeat(NOTEBOOK_MAX_LINE_MOVE_CHARS + 1),
        });
    });

    test("formats move numbers anchored to the position's FEN (including Black to move at move 15)", () => {
        const blackAt15 = "r1bq1rk1/pp2bppp/2n1pn2/3p4/3P4/2NBPN2/PP3PPP/R1BQ1RK1 b - - 4 15";
        expect(formatLessonLine(blackAt15, ["Bd7", "a3", "Rc8", "b4"])).toBe(
            "15... Bd7 16. a3 Rc8 17. b4",
        );
        expect(formatLessonLine(blackAt15, ["Bd7"])).toBe("15... Bd7");

        const whiteAt1 = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
        expect(formatLessonLine(whiteAt1, ["e4", "e5", "Nf3"])).toBe("1. e4 e5 2. Nf3");
        expect(formatLessonLine(whiteAt1, [])).toBe("");
    });

    test("validates lesson drafts (line requires position, illegal move, invalid position)", () => {
        const { errors: noPos } = prepareNotebookDraft({
            kind: "lesson",
            title: "Tactic",
            body: "",
            group: "",
            source: "",
            positionFen: "",
            lineText: "e4 e5",
        });
        expect(noPos.line).toBe("lineRequiresPosition");

        const { errors: badMove } = prepareNotebookDraft({
            kind: "lesson",
            title: "Tactic",
            body: "",
            group: "",
            source: "",
            positionFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
            lineText: "e4 e5 Bg5",
        });
        expect(badMove.line).toBe("lineIllegalMove");
        expect(badMove.invalidMove).toBe("Bg5");
    });
});

describe("lesson defaults from board tree and opening analysis tree (N3, N4, N7)", () => {
    test("extracts defaults on main line (capped at 10 moves) and inside a side line", () => {
        const tree = defaultTree();
        tree.headers.white = "Felix";
        tree.headers.black = "Elena";
        tree.headers.event = "Club Rapid";
        tree.headers.date = "2026.11.28";
        tree.headers.orientation = "black";

        // Main line: 12 plies from start
        appendSanChain(tree.root, [
            "e4",
            "e5",
            "Nf3",
            "Nc6",
            "Bb5",
            "a6",
            "Ba4",
            "Nf6",
            "O-O",
            "Be7",
            "Re1",
            "b5",
        ]);
        // Side line after 1. e4: 1... c5 2. Nf3 d6 3. d4
        const afterE4 = tree.root.children[0];
        appendSanChain(afterE4, ["c5", "Nf3", "d6", "d4"]);

        // Cursor at root: main line capped at 10 moves
        const atRoot = buildLessonDefaultsFromTree({
            root: tree.root,
            position: [],
            headers: tree.headers,
        });
        expect(atRoot.orientation).toBe("black");
        expect(atRoot.lineSan).toHaveLength(NOTEBOOK_DEFAULT_LINE_MOVES);
        expect(atRoot.lineSan.slice(0, 3)).toEqual(["e4", "e5", "Nf3"]);
        expect(atRoot.source).toBe("Felix – Elena, Club Rapid 2026");

        // Cursor inside side line at 1... c5 (path [0, 1]): follows the side line's continuation!
        const inSideLine = buildLessonDefaultsFromTree({
            root: tree.root,
            position: [0, 1],
            headers: tree.headers,
        });
        expect(inSideLine.positionFen).toBe(afterE4.children[1].fen);
        expect(inSideLine.lineSan).toEqual(["Nf3", "d6", "d4"]);
        expect(inSideLine.lineText).toBe("2. Nf3 d6 3. d4");
    });

    test("builds source from headers only when player names exist, omits missing parts, and cuts to 200 chars", () => {
        expect(
            buildLessonSourceFromHeaders({
                white: "",
                black: "?",
                event: "Club Rapid",
                date: "2026.11.28",
            }),
        ).toBe("");

        expect(
            buildLessonSourceFromHeaders({
                white: "Felix",
                black: "Elena",
                event: "",
                date: "",
            }),
        ).toBe("Felix – Elena");

        expect(
            buildLessonSourceFromHeaders({
                white: "Felix",
                black: "Elena",
                event: "Club Rapid",
                date: "????.??.??",
            }),
        ).toBe("Felix – Elena, Club Rapid");

        expect(
            buildLessonSourceFromHeaders({
                white: "Felix",
                black: "Elena",
                event: "?",
                date: "2026.11.28",
            }),
        ).toBe("Felix – Elena, 2026");

        const longEvent = "Tournament ".repeat(30);
        const cut = buildLessonSourceFromHeaders({
            white: "Felix",
            black: "Elena",
            event: longEvent,
            date: "2026.11.28",
        });
        expect(cut.length).toBeLessThanOrEqual(NOTEBOOK_MAX_SOURCE_CHARS);
        expect(cut.startsWith("Felix – Elena, Tournament")).toBe(true);
    });

    test("buildLessonAnalysisTree builds oriented tree with main line and omits broken lines", () => {
        const blackAt15 = "r1bq1rk1/pp2bppp/2n1pn2/3p4/3P4/2NBPN2/PP3PPP/R1BQ1RK1 b - - 4 15";
        const tree = buildLessonAnalysisTree({
            positionFen: blackAt15,
            orientation: "black",
            lineSan: ["Bd7", "a3"],
        });
        expect(tree).not.toBeNull();
        expect(tree!.headers.orientation).toBe("black");
        expect(tree!.root.fen).toBe(blackAt15);
        expect(tree!.root.halfMoves).toBe(29); // (15 - 1) * 2 + 1
        expect(tree!.root.children[0].san).toBe("Bd7");
        expect(tree!.root.children[0].halfMoves).toBe(30);
        expect(tree!.root.children[0].children[0].san).toBe("a3");

        // Illegal stored line is omitted when opening
        const withoutBrokenLine = buildLessonAnalysisTree({
            positionFen: blackAt15,
            orientation: "white",
            lineSan: ["Qxh8"],
        });
        expect(withoutBrokenLine).not.toBeNull();
        expect(withoutBrokenLine!.root.children).toEqual([]);

        // Invalid stored position returns null
        expect(
            buildLessonAnalysisTree({
                positionFen: "8/8/8/8/8/8/8/8 w - - 0 1",
                orientation: "white",
                lineSan: [],
            }),
        ).toBeNull();
    });
});
