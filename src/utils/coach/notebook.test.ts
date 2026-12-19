import type { TFunction } from "i18next";
import { parseSan } from "chessops/san";
import { describe, expect, test } from "vitest";
import type { NotebookEntry } from "@/bindings";
import { getMainLine } from "@/utils/chess";
import { positionFromFen } from "@/utils/chessops";
import { computeAnalysisKey, computeAnalysisKeyFromRoot } from "@/utils/coach/reviewDocuments";
import { createNode, defaultTree, type TreeNode } from "@/utils/treeReducer";
import {
    buildGameNoteAnalysisTree,
    buildGameNoteSnapshotFromNote,
    buildGameNoteSnapshotFromTree,
    buildLessonAnalysisTree,
    buildLessonDefaultsFromTree,
    buildLessonSourceFromHeaders,
    lessonOriginLabel,
    lessonOriginWhite,
    buildTakeawayAnalysisTree,
    cutGameMetaField,
    formatLessonLine,
    appendLessonLineMove,
    takeBackLessonLine,
    legalLessonLinePrefix,
    readNotebookRows,
    GAME_NOTE_MAX_CATEGORY_NAME_CHARS,
    GAME_NOTE_MAX_CONCLUSION_BYTES,
    GAME_NOTE_MAX_MAINLINE_MOVES,
    GAME_NOTE_MAX_META_CHARS,
    GAME_NOTE_MAX_TAKEAWAY_TEXT_BYTES,
    GAME_NOTE_MAX_TAKEAWAYS,
    gameNoteHeadersDiffer,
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
    NOTEBOOK_MAX_WHEN_TO_USE_CHARS,
    prepareNotebookDraft,
    replayLessonLine,
    resolveTakeawayRequest,
    sameGamePosition,
    sanitizeGameNoteResult,
    validateGameNoteDraft,
    validateLessonLine,
    wellFormedNoteOrigin,
    validateLessonPosition,
    validateMistakeCategoryName,
    validateNotebookSearch,
} from "./notebook";

function makeEntry(overrides: Partial<NotebookEntry> = {}): NotebookEntry {
    return {
        id: "entry-1",
        kind: "principle",
        writer: "user",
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
        pictureId: null,
        whenToUse: null,
        coachChanged: false,
        sourceId: null,
        contentId: null,
        rowNumberHint: null,
        originLabel: null,
        originWhite: null,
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

    test("requires a when-to-use line of 1 to 200 characters for a procedure", () => {
        expect(
            prepareNotebookDraft({
                kind: "procedure",
                title: "Ask before a long line",
                body: "Stop and ask.",
                group: "",
                source: "",
            }).errors.whenToUse,
        ).toBe("whenToUseRequired");
        expect(
            prepareNotebookDraft({
                kind: "procedure",
                title: "Ask before a long line",
                body: "Stop and ask.",
                group: "",
                source: "",
                whenToUse: "   ",
            }).errors.whenToUse,
        ).toBe("whenToUseRequired");
        expect(
            prepareNotebookDraft({
                kind: "procedure",
                title: "Ask before a long line",
                body: "Stop and ask.",
                group: "",
                source: "",
                whenToUse: "w".repeat(NOTEBOOK_MAX_WHEN_TO_USE_CHARS + 1),
            }).errors.whenToUse,
        ).toBe("whenToUseTooLong");
        expect(
            prepareNotebookDraft({
                kind: "procedure",
                title: "Ask before a long line",
                body: "Stop and ask.",
                group: "",
                source: "",
                whenToUse: "before a long\nline",
            }).errors.whenToUse,
        ).toBe("whenToUseControlChars");
        const { errors } = prepareNotebookDraft({
            kind: "procedure",
            title: "Ask before a long line",
            body: "Stop and ask.",
            group: "",
            source: "",
            whenToUse: "w".repeat(NOTEBOOK_MAX_WHEN_TO_USE_CHARS),
        });
        expect(errors.whenToUse).toBeUndefined();
        expect(hasNotebookDraftErrors(errors)).toBe(false);
        expect(
            prepareNotebookDraft({
                kind: "note",
                title: "A note",
                body: "",
                group: "",
                source: "",
            }).errors.whenToUse,
        ).toBeUndefined();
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
    test("keeps a principle in focus in its own group and places ungrouped entries before named groups", () => {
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
        expect(grouped.groups.map((g) => [g.label, g.entries.map((e) => e.id)])).toEqual([
            [null, ["u1"]],
            ["Endgame", ["f1", "b1"]],
            ["Calculation", ["a1", "ar1"]],
        ]);
    });

    test("toggling focus leaves the grouping unchanged", () => {
        const entries = [
            makeEntry({ id: "p1", group: null }),
            makeEntry({ id: "p2", group: null }),
            makeEntry({ id: "p3", group: "Endgame" }),
        ];
        const toggled = entries.map((e) => (e.id === "p2" ? { ...e, inFocus: true } : e));
        const ids = (list: typeof entries) =>
            groupNotebookEntries(list).groups.map((g) => [g.label, g.entries.map((e) => e.id)]);
        expect(ids(toggled)).toEqual(ids(entries));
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

describe("shared FEN parity with the native Coach lesson path (CR-1)", () => {
    test("stored FEN matches validateLessonPosition for the accepted cases", () => {
        const accepted: Array<{ raw: string; stored: string }> = [
            {
                raw: "brkbqrnn/pppppppp/8/8/8/8/PPPPPPPP/BRKBQRNN w FBfb - 0 1",
                stored: "brkbqrnn/pppppppp/8/8/8/8/PPPPPPPP/BRKBQRNN w KQkq - 0 1",
            },
            {
                raw: "4k3/8/8/8/8/8/8/4K3 w K - 0 1",
                stored: "4k3/8/8/8/8/8/8/4K3 w - - 0 1",
            },
            {
                raw: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e6 0 1",
                stored: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
            },
            {
                raw: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
                stored: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
            },
            {
                raw: "2Nq4/2K5/1b6/8/7R/3k4/7P/8 w - - 0 1",
                stored: "2Nq4/2K5/1b6/8/7R/3k4/7P/8 w - - 0 1",
            },
            {
                raw: "4k3/8/8/8/8/8/8/R3KR1R w F - 0 1",
                stored: "4k3/8/8/8/8/8/8/R3KR1R w F - 0 1",
            },
            {
                raw: "4k3/8/8/8/8/8/8/4K3 w - - 200 1",
                stored: "4k3/8/8/8/8/8/8/4K3 w - - 150 1",
            },
            {
                raw: "4k3/8/8/8/8/8/8/4K3 w - - 0 10000",
                stored: "4k3/8/8/8/8/8/8/4K3 w - - 0 9999",
            },
            {
                raw: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1",
                stored: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
            },
        ];
        for (const { raw, stored } of accepted) {
            const result = validateLessonPosition(raw);
            expect(result).toMatchObject({ status: "ok", fen: stored });
        }
        for (const refused of [
            "8/8/8/8/8/8/8/8 w - - 0 1",
            "8/8/8/8/8/8/8/4K3 w - - 0 1",
            "4k3/8/8/8/8/8/4R3/4K3 w - - 0 1",
            "4k2P/8/8/8/8/8/8/4K3 w - - 0 1",
            "",
        ]) {
            const result = validateLessonPosition(refused);
            expect(result.status === "empty" || result.status === "error").toBe(true);
        }
    });
});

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

    test("progresses a typed line to the last legal move and keeps an illegal token as an error", () => {
        const start = validateLessonPosition(
            "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        );
        if (start.status !== "ok") throw new Error("expected valid start");

        const illegal = legalLessonLinePrefix(start.position, "e4 e5 Qxe4");
        expect(illegal.moves).toEqual(["e4", "e5"]);
        expect(illegal.error).toEqual({ error: "lineIllegalMove", invalidMove: "Qxe4" });
        expect(illegal.steps).toHaveLength(2);

        const capped = legalLessonLinePrefix(start.position, "e4 e5 Nf3", 2);
        expect(capped.moves).toEqual(["e4", "e5"]);
        expect(capped.error).toEqual({ error: "lineTooManyMoves" });
    });

    test("appends and takes back a recorded line from a Black-to-move position", () => {
        const blackAt15 = "r1bq1rk1/pp2bppp/2n1pn2/3p4/3P4/2NBPN2/PP3PPP/R1BQ1RK1 b - - 4 15";
        const checked = validateLessonPosition(blackAt15);
        if (checked.status !== "ok") throw new Error("expected valid position");
        const bd7 = parseSan(checked.position, "Bd7");
        if (!bd7) throw new Error("expected Bd7");
        expect(appendLessonLineMove(checked.fen, checked.position, "", bd7)).toBe("15... Bd7");

        const afterBd7 = checked.position.clone();
        afterBd7.play(bd7);
        const a3 = parseSan(afterBd7, "a3");
        if (!a3) throw new Error("expected a3");
        expect(appendLessonLineMove(checked.fen, checked.position, "15... Bd7", a3)).toBe(
            "15... Bd7 16. a3",
        );
        expect(takeBackLessonLine(checked.fen, checked.position, "15... Bd7 16. a3")).toBe(
            "15... Bd7",
        );
        expect(takeBackLessonLine(checked.fen, checked.position, "15... Bd7")).toBe("");
    });

    test("records castling and en passant through the same SAN path as the analysis board", () => {
        const castleFen = "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1";
        const castle = validateLessonPosition(castleFen);
        if (castle.status !== "ok") throw new Error("expected castle position");
        const kingSide = parseSan(castle.position, "O-O");
        if (!kingSide) throw new Error("expected O-O");
        expect(appendLessonLineMove(castle.fen, castle.position, "", kingSide)).toBe("1. O-O");

        const epFen = "4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1";
        const ep = validateLessonPosition(epFen);
        if (ep.status !== "ok") throw new Error("expected en passant position");
        const capture = parseSan(ep.position, "exd6");
        if (!capture) throw new Error("expected exd6");
        expect(appendLessonLineMove(ep.fen, ep.position, "", capture)).toBe("1. exd6");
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

    test("applies the reader's notation to every move, also when the FEN is unreadable", () => {
        const toGerman = (san: string) => san.replace(/^N/, "S").replace(/^B/, "L");
        const whiteAt1 = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
        expect(formatLessonLine(whiteAt1, ["e4", "e5", "Nf3", "Nc6", "Bb5"], toGerman)).toBe(
            "1. e4 e5 2. Sf3 Sc6 3. Lb5",
        );
        expect(formatLessonLine("not a fen", ["Nf3", "Bb5"], toGerman)).toBe("Sf3 Lb5");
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

    test("lessonOriginLabel mirrors the native snapshot, and Open on board uses title and origin site", () => {
        expect(
            lessonOriginLabel({
                white: "Capablanca",
                black: "Treybal",
                event: "Karlsbad",
                date: "1929.08.08",
            }),
        ).toBe("Capablanca – Treybal, Karlsbad 1929");
        expect(
            lessonOriginLabel({
                white: "  ",
                black: "Treybal",
                event: "",
                date: null,
            }),
        ).toBe("? – Treybal");
        expect(lessonOriginWhite({ white: " Capablanca " })).toBe("Capablanca");
        expect(lessonOriginWhite({ white: "  " })).toBeNull();

        const start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
        const withOrigin = buildLessonAnalysisTree({
            title: "Isolani",
            positionFen: start,
            orientation: "white",
            lineSan: [],
            source: "Silman",
            sourceId: "database:ref.db3",
            contentId: "a".repeat(64),
            rowNumberHint: 57216,
            originLabel: "Capablanca – Treybal, K., Karlsbad 1929",
        });
        expect(withOrigin).not.toBeNull();
        expect(withOrigin!.headers.event).toBe("Isolani");
        expect(withOrigin!.headers.site).toBe("Capablanca – Treybal, K., Karlsbad 1929");
        expect(withOrigin!.headers.white).toBe("");
        expect(withOrigin!.headers.black).toBe("");
        expect(withOrigin!.headers.fen).toBe(start);

        const fromBook = buildLessonAnalysisTree({
            title: "From a book",
            positionFen: start,
            orientation: "white",
            lineSan: [],
            source: "Silman",
        });
        expect(fromBook!.headers.event).toBe("From a book");
        expect(fromBook!.headers.site).toBe("Silman");
        expect(fromBook!.headers.white).toBe("");
        expect(fromBook!.headers.black).toBe("");
        expect(fromBook!.headers.fen).toBe(start);

        const tripleWithoutLabel = buildLessonAnalysisTree({
            title: "Isolani",
            positionFen: start,
            orientation: "white",
            lineSan: [],
            source: "Silman",
            sourceId: "database:ref.db3",
            contentId: "a".repeat(64),
            rowNumberHint: 57216,
            originLabel: "  ",
        });
        expect(tripleWithoutLabel!.headers.site).toBe("Silman");
    });

    test("a note's payload carries the class of the game's time control, if it states one", async () => {
        const tree = buildLessonAnalysisTree({
            positionFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
            orientation: "white",
            lineSan: ["e4"],
        })!;
        const payload = async (time_control?: string) => {
            const headers = { ...tree.headers, time_control };
            const snapshot = (await buildGameNoteSnapshotFromTree({ root: tree.root, headers }))!;
            return validateGameNoteDraft({
                snapshot,
                conclusion: "Too fast.",
                principleMarks: [],
                takeaways: [],
            }).payload!;
        };
        expect(await payload("900+10")).toMatchObject({ timeClass: "rapid" });
        expect(await payload()).not.toHaveProperty("timeClass");
    });

    test("resolveTakeawayRequest handles first move, Black to move, non-standard start FEN, Review/menu text, and rejects root/side/out-of-range paths", async () => {
        const blackAt15 = "r1bq1rk1/pp2bppp/2n1pn2/2pp4/3P4/2PBPN2/PP1N1PPP/R1BQ1RK1 b - - 3 15";
        const tree = buildLessonAnalysisTree({
            positionFen: blackAt15,
            orientation: "black",
            lineSan: ["Bd7", "a3"],
        })!;
        const snapshot = (await buildGameNoteSnapshotFromTree(tree))!;
        const t = ((key: string, params?: Record<string, unknown>) =>
            params ? `${key}:${JSON.stringify(params)}` : key) as unknown as TFunction;

        const fenBeforeSecond = tree.root.children[0].fen;

        // First move of the game (15... Bd7, movesBefore === 0) from move menu -> empty text.
        expect(
            resolveTakeawayRequest(
                snapshot.mainlineMoves,
                { path: [0], moveSan: "Bd7", beforeFen: blackAt15 },
                t,
            ),
        ).toEqual({
            movesBefore: 0,
            positionFen: blackAt15,
            moveSan: "Bd7",
            moveLabel: "15... Bd7",
            text: "",
        });

        // Review panel with better move on second move (16. a3, movesBefore === 1).
        const second = resolveTakeawayRequest(
            snapshot.mainlineMoves,
            { path: [0, 0], moveSan: "a3", beforeFen: fenBeforeSecond, reviewBetterSan: "dxc5" },
            t,
        );
        expect(second).toEqual({
            movesBefore: 1,
            positionFen: fenBeforeSecond,
            moveSan: "a3",
            moveLabel: "16. a3",
            text: 'Board.Analysis.Report.NoteText:{"move":"16. a3","better":"dxc5"}',
        });

        // Review panel with null better move -> played-move-only text.
        expect(
            resolveTakeawayRequest(
                snapshot.mainlineMoves,
                { path: [0], moveSan: "Bd7", beforeFen: blackAt15, reviewBetterSan: null },
                t,
            ),
        ).toMatchObject({
            movesBefore: 0,
            moveLabel: "15... Bd7",
            text: 'Board.Analysis.Report.NoteTextPlayed:{"move":"15... Bd7"}',
        });

        // Root, side lines, and out-of-range paths return null.
        expect(
            resolveTakeawayRequest(
                snapshot.mainlineMoves,
                { path: [], moveSan: "Bd7", beforeFen: blackAt15 },
                t,
            ),
        ).toBeNull();
        expect(
            resolveTakeawayRequest(
                snapshot.mainlineMoves,
                { path: [1], moveSan: "Bd7", beforeFen: blackAt15 },
                t,
            ),
        ).toBeNull();
        expect(
            resolveTakeawayRequest(
                snapshot.mainlineMoves,
                { path: [0, 1], moveSan: "a3", beforeFen: fenBeforeSecond },
                t,
            ),
        ).toBeNull();
        expect(
            resolveTakeawayRequest(
                snapshot.mainlineMoves,
                { path: [0, 0, 0], moveSan: "Rc8", beforeFen: fenBeforeSecond },
                t,
            ),
        ).toBeNull();

        // Changed SAN or changed position before the move at the same path returns null (L2).
        expect(
            resolveTakeawayRequest(
                snapshot.mainlineMoves,
                { path: [0], moveSan: "b6", beforeFen: blackAt15 },
                t,
            ),
        ).toBeNull();
        expect(
            resolveTakeawayRequest(
                snapshot.mainlineMoves,
                {
                    path: [0],
                    moveSan: "Bd7",
                    beforeFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
                },
                t,
            ),
        ).toBeNull();
    });

    test.each([
        ["superfluous castling rights", "4k3/8/8/8/8/8/4P3/4K3 w K - 0 1"],
        ["4-field FEN", "4k3/8/8/8/8/8/4P3/4K3 w - -"],
    ])(
        "non-canonical start FEN (%s) round-trips through snapshot, save payload, and reopened analysis tab with the same analysis key (L1)",
        async (_label, nonCanonicalStartFen) => {
            const tree = defaultTree(nonCanonicalStartFen);
            const validated = validateLessonPosition(nonCanonicalStartFen);
            expect(validated.status).toBe("ok");
            const replayed = replayLessonLine(
                validated.status === "ok" ? validated.position : undefined!,
                ["e4", "Ke7"],
            );
            expect(replayed.ok).toBe(true);
            if (!replayed.ok) return;
            let parent = tree.root;
            for (const step of replayed.steps) {
                const child = createNode({
                    fen: step.fenAfter,
                    move: step.move,
                    san: step.san,
                    halfMoves: parent.halfMoves + 1,
                });
                parent.children.push(child);
                parent = child;
            }

            const snapshot = await buildGameNoteSnapshotFromTree(tree);
            expect(snapshot).not.toBeNull();
            expect(snapshot!.startFen).toBe(nonCanonicalStartFen);

            const draft = validateGameNoteDraft({
                snapshot: snapshot!,
                conclusion: "Endgame study",
                principleMarks: [],
                takeaways: [],
            });
            expect(draft.payload).toBeDefined();
            expect(draft.payload!.startFen).toBe(nonCanonicalStartFen);

            const reopened = buildGameNoteAnalysisTree(draft.payload!);
            expect(reopened).not.toBeNull();
            expect(reopened!.root.fen).toBe(nonCanonicalStartFen);
            const reopenedKey = await computeAnalysisKeyFromRoot(reopened!.root);
            expect(reopenedKey).toBe(snapshot!.analysisKey);
        },
    );

    test.each([
        ["superfluous castling rights", "4k3/8/8/8/8/8/4P3/4K3 w K - 0 1", ["e4", "Ke7"]],
        [
            "Shredder-FEN Chess960",
            "brkbqrnn/pppppppp/8/8/8/8/PPPPPPPP/BRKBQRNN w FBfb - 0 1",
            ["e4", "e5"],
        ],
    ] as const)(
        "sameGamePosition, buildTakeawayAnalysisTree, and resolveTakeawayRequest handle non-canonical start (%s) at movesBefore 0 and 1 (M1)",
        async (_label, rawStartFen, moves) => {
            const tree = defaultTree(rawStartFen);
            const validated = validateLessonPosition(rawStartFen);
            expect(validated.status).toBe("ok");
            if (validated.status !== "ok") return;
            const replayed = replayLessonLine(validated.position, moves);
            expect(replayed.ok).toBe(true);
            if (!replayed.ok) return;
            let parent = tree.root;
            for (const step of replayed.steps) {
                const child = createNode({
                    fen: step.fenAfter,
                    move: step.move,
                    san: step.san,
                    halfMoves: parent.halfMoves + 1,
                });
                parent.children.push(child);
                parent = child;
            }

            const snapshot = (await buildGameNoteSnapshotFromTree(tree))!;
            expect(snapshot).not.toBeNull();
            const draft = validateGameNoteDraft({
                snapshot,
                conclusion: "Study",
                principleMarks: [],
                takeaways: [
                    {
                        localId: "t0",
                        movesBefore: 0,
                        positionFen: snapshot.mainlineMoves[0].positionFen,
                        moveSan: snapshot.mainlineMoves[0].moveSan,
                        moveLabel: snapshot.mainlineMoves[0].moveLabel,
                        categoryId: null,
                        text: "First move takeaway",
                    },
                    {
                        localId: "t1",
                        movesBefore: 1,
                        positionFen: snapshot.mainlineMoves[1].positionFen,
                        moveSan: snapshot.mainlineMoves[1].moveSan,
                        moveLabel: snapshot.mainlineMoves[1].moveLabel,
                        categoryId: null,
                        text: "Second move takeaway",
                    },
                ],
            });
            expect(draft.payload).toBeDefined();
            const storedNote = draft.payload!;

            // Takeaway at movesBefore 0 opens the full game at root (position [])
            const expectedUciLine = getMainLine(tree.root);
            const opened0 = buildTakeawayAnalysisTree(storedNote, storedNote.takeaways[0]);
            expect(opened0).not.toBeNull();
            expect(opened0!.position).toEqual([]);
            expect(getMainLine(opened0!.root)).toEqual(expectedUciLine);

            // Takeaway at movesBefore 1 opens the full game at [0]
            const opened1 = buildTakeawayAnalysisTree(storedNote, storedNote.takeaways[1]);
            expect(opened1).not.toBeNull();
            expect(opened1!.position).toEqual([0]);
            expect(getMainLine(opened1!.root)).toEqual(expectedUciLine);

            // A genuinely different position at movesBefore 0 falls back to the solo position
            const otherFen = "8/8/8/4k3/8/8/4K3/8 w - - 0 1";
            const fallback = buildTakeawayAnalysisTree(storedNote, {
                movesBefore: 0,
                positionFen: otherFen,
            });
            expect(fallback).not.toBeNull();
            expect(fallback!.position).toEqual([]);
            expect(getMainLine(fallback!.root)).toEqual([]);
            expect(sameGamePosition(fallback!.root.fen, otherFen)).toBe(true);

            // resolveTakeawayRequest accepts a raw non-canonical beforeFen when canonical snapshot moves are compared
            const t = ((key: string) => key) as unknown as TFunction;
            const resolved = resolveTakeawayRequest(
                snapshot.mainlineMoves,
                {
                    path: [0],
                    moveSan: moves[0],
                    beforeFen: rawStartFen,
                },
                t,
            );
            expect(resolved).not.toBeNull();
            expect(resolved!.movesBefore).toBe(0);
            expect(resolved!.moveSan).toBe(moves[0]);

            // And still refuses a genuinely different beforeFen or unparseable FEN
            expect(
                resolveTakeawayRequest(
                    snapshot.mainlineMoves,
                    { path: [0], moveSan: moves[0], beforeFen: otherFen },
                    t,
                ),
            ).toBeNull();
            expect(sameGamePosition(rawStartFen, "not a fen")).toBe(false);
            expect(sameGamePosition("not a fen", rawStartFen)).toBe(false);
        },
    );

    test("buildGameNoteSnapshotFromTree matches step 1 analysis key and omits mainline above 600 moves", async () => {
        const empty = defaultTree();
        expect(await buildGameNoteSnapshotFromTree(empty)).toBeNull();

        const tree = buildLessonAnalysisTree({
            positionFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
            orientation: "white",
            lineSan: ["e4", "e5", "Nf3", "Nc6"],
        })!;
        tree.headers.white = "Carlsen";
        tree.headers.black = "Caruana";
        tree.headers.date = "2026.11.28";
        tree.headers.result = "1-0";

        const snapshot = await buildGameNoteSnapshotFromTree(tree);
        expect(snapshot).not.toBeNull();
        const expectedKey = await computeAnalysisKey(tree.root.fen, getMainLine(tree.root));
        expect(snapshot!.analysisKey).toBe(expectedKey);
        expect(snapshot!.dateKey).toBe("20261128");
        expect(snapshot!.mainlinePlies).toBe(4);
        expect(snapshot!.mainlineSan).toEqual(["e4", "e5", "Nf3", "Nc6"]);
        expect(snapshot!.mainlineMoves[0]).toMatchObject({
            movesBefore: 0,
            moveSan: "e4",
            moveLabel: "1. e4",
        });

        // Build a synthetic > 600 move mainline (repeating Nf3 Nf6 Ng1 Ng8)
        const longMoves: string[] = [];
        const cycle = ["Nf3", "Nf6", "Ng1", "Ng8"];
        for (let i = 0; i < GAME_NOTE_MAX_MAINLINE_MOVES + 1; i += 1) {
            longMoves.push(cycle[i % cycle.length]);
        }
        const longTree = defaultTree();
        let parent = longTree.root;
        for (const san of longMoves) {
            const child = createNode({
                fen: parent.fen,
                move: { from: 0, to: 1 },
                san,
                halfMoves: parent.halfMoves + 1,
            });
            parent.children.push(child);
            parent = child;
        }
        const longSnapshot = await buildGameNoteSnapshotFromTree(longTree);
        expect(longSnapshot).not.toBeNull();
        expect(longSnapshot!.mainlinePlies).toBe(GAME_NOTE_MAX_MAINLINE_MOVES + 1);
        expect(longSnapshot!.mainlineSan).toEqual([]);
    });

    test("gameNoteHeadersDiffer compares after cutting to 200 characters", () => {
        const prefix = "A".repeat(GAME_NOTE_MAX_META_CHARS);
        expect(
            gameNoteHeadersDiffer(
                { white: `${prefix}1`, black: "Black", date: "2026.11.28" },
                { white: `${prefix}2`, black: "Black", date: "2026.11.28" },
            ),
        ).toBe(false);
        expect(cutGameMetaField(`${prefix}1`)).toHaveLength(GAME_NOTE_MAX_META_CHARS);

        expect(
            gameNoteHeadersDiffer(
                { white: "Alice", black: "Bob", date: "2026.11.28" },
                { white: "Alice", black: "Carol", date: "2026.11.28" },
            ),
        ).toBe(true);
        expect(
            gameNoteHeadersDiffer(
                { white: "Alice", black: "Bob", date: "2026.11.27" },
                { white: "Alice", black: "Bob", date: "2026.11.28" },
            ),
        ).toBe(true);
    });

    test("validateGameNoteDraft refuses illegal positions, illegal moves, bad lines and bound violations", () => {
        const startFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
        const baseSnapshot = {
            analysisKey: "a".repeat(64),
            white: "White",
            black: "Black",
            date: "2026.11.28",
            dateKey: "20261128",
            result: "1-0",
            event: "Match",
            mainlinePlies: 2,
            startFen,
            orientation: "white" as const,
            mainlineSan: ["e4", "e5"],
        };

        // Empty note
        expect(
            validateGameNoteDraft({
                snapshot: baseSnapshot,
                conclusion: "   ",
                principleMarks: [],
                takeaways: [],
            }).isEmpty,
        ).toBe(true);

        // Illegal game start position
        expect(
            validateGameNoteDraft({
                snapshot: { ...baseSnapshot, startFen: "8/8/8/8/8/8/8/8 w - - 0 1" },
                conclusion: "Good",
                principleMarks: [],
                takeaways: [],
            }).formError,
        ).toBe("gamePositionInvalid");

        // Illegal game mainline move
        expect(
            validateGameNoteDraft({
                snapshot: { ...baseSnapshot, mainlineSan: ["e4", "Qxh8"] },
                conclusion: "Good",
                principleMarks: [],
                takeaways: [],
            }).formError,
        ).toBe("gameLineInvalid");

        // Illegal takeaway position and illegal takeaway move
        const badTakeaways = validateGameNoteDraft({
            snapshot: baseSnapshot,
            conclusion: "",
            principleMarks: [],
            takeaways: [
                {
                    localId: "t1",
                    movesBefore: 0,
                    positionFen: "8/8/8/8/8/8/8/8 w - - 0 1",
                    moveSan: "e4",
                    moveLabel: "1. e4",
                    categoryId: null,
                    text: "Bad pos",
                },
                {
                    localId: "t2",
                    movesBefore: 0,
                    positionFen: startFen,
                    moveSan: "Qxh8",
                    moveLabel: "1. Qxh8",
                    categoryId: null,
                    text: "Illegal move",
                },
                {
                    localId: "t3",
                    movesBefore: null,
                    positionFen: null,
                    moveSan: null,
                    moveLabel: null,
                    categoryId: "gone",
                    text: "Missing cat",
                },
                {
                    localId: "t4",
                    movesBefore: null,
                    positionFen: null,
                    moveSan: null,
                    moveLabel: null,
                    categoryId: null,
                    text: "x".repeat(GAME_NOTE_MAX_TAKEAWAY_TEXT_BYTES + 1),
                },
            ],
            validCategoryIds: new Set(["c1"]),
        });
        expect(badTakeaways.takeawayErrors.t1).toBe("takeawayPositionInvalid");
        expect(badTakeaways.takeawayErrors.t2).toBe("takeawayMoveInvalid");
        expect(badTakeaways.takeawayErrors.t3).toBe("takeawayCategoryInvalid");
        expect(badTakeaways.takeawayErrors.t4).toBe("takeawayTextTooLarge");
        expect(badTakeaways.payload).toBeUndefined();

        // Conclusion > 4 KiB and > 30 takeaways
        const tooBig = validateGameNoteDraft({
            snapshot: baseSnapshot,
            conclusion: "x".repeat(GAME_NOTE_MAX_CONCLUSION_BYTES + 1),
            principleMarks: [],
            takeaways: Array.from({ length: GAME_NOTE_MAX_TAKEAWAYS + 1 }, (_, i) => ({
                localId: `t-${i}`,
                movesBefore: null,
                positionFen: null,
                moveSan: null,
                moveLabel: null,
                categoryId: null,
                text: "Note",
            })),
        });
        expect(tooBig.conclusionError).toBe("conclusionTooLarge");
        expect(tooBig.takeawaysError).toBe("tooManyTakeaways");
    });

    test("validateGameNoteDraft sorts move takeaways in ascending move order and places whole-game (null) takeaways last in original order", async () => {
        const tree = buildLessonAnalysisTree({
            positionFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
            orientation: "white",
            lineSan: ["e4", "e5", "Nf3", "Nc6"],
        })!;
        const snapshot = (await buildGameNoteSnapshotFromTree(tree))!;
        const [m0, m1, , m3] = snapshot.mainlineMoves;

        const checked = validateGameNoteDraft({
            snapshot,
            conclusion: "",
            principleMarks: [],
            takeaways: [
                {
                    localId: "whole-1",
                    movesBefore: null,
                    positionFen: null,
                    moveSan: null,
                    moveLabel: null,
                    categoryId: null,
                    text: "Whole game first",
                },
                {
                    localId: "move-3",
                    movesBefore: m3.movesBefore,
                    positionFen: m3.positionFen,
                    moveSan: m3.moveSan,
                    moveLabel: m3.moveLabel,
                    categoryId: null,
                    text: "Move 3",
                },
                {
                    localId: "move-0",
                    movesBefore: m0.movesBefore,
                    positionFen: m0.positionFen,
                    moveSan: m0.moveSan,
                    moveLabel: m0.moveLabel,
                    categoryId: null,
                    text: "Move 0",
                },
                {
                    localId: "whole-2",
                    movesBefore: null,
                    positionFen: null,
                    moveSan: null,
                    moveLabel: null,
                    categoryId: null,
                    text: "Whole game second",
                },
                {
                    localId: "move-1",
                    movesBefore: m1.movesBefore,
                    positionFen: m1.positionFen,
                    moveSan: m1.moveSan,
                    moveLabel: m1.moveLabel,
                    categoryId: null,
                    text: "Move 1",
                },
            ],
        });

        expect(checked.payload).toBeDefined();
        expect(
            checked.payload!.takeaways.map((item) => ({
                movesBefore: item.movesBefore,
                text: item.text,
            })),
        ).toEqual([
            { movesBefore: 0, text: "Move 0" },
            { movesBefore: 1, text: "Move 1" },
            { movesBefore: 3, text: "Move 3" },
            { movesBefore: null, text: "Whole game first" },
            { movesBefore: null, text: "Whole game second" },
        ]);
    });

    test("validateGameNoteDraft copies a well-formed snapshot origin and drops a partial one", async () => {
        const tree = buildLessonAnalysisTree({
            positionFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
            orientation: "white",
            lineSan: ["e4", "e5"],
        })!;
        const snapshot = (await buildGameNoteSnapshotFromTree(tree))!;
        const origin = {
            sourceId: "database:mine.db3",
            contentId: "a".repeat(64),
            rowNumberHint: 4,
        };
        const withOrigin = validateGameNoteDraft({
            snapshot: { ...snapshot, ...origin },
            conclusion: "Noted",
            principleMarks: [],
            takeaways: [],
        });
        expect(withOrigin.payload).toMatchObject(origin);
        const partial = validateGameNoteDraft({
            snapshot: {
                ...snapshot,
                sourceId: "database:mine.db3",
                contentId: null,
                rowNumberHint: 4,
            },
            conclusion: "Noted",
            principleMarks: [],
            takeaways: [],
        });
        expect(partial.payload).toMatchObject({
            sourceId: null,
            contentId: null,
            rowNumberHint: null,
        });
        expect(wellFormedNoteOrigin({ sourceId: "database:mine.db3" })).toBeNull();
    });

    test("validateMistakeCategoryName enforces bounds and case-insensitive uniqueness", () => {
        const existing = [{ id: "c1", name: "Calculation error" }];
        expect(validateMistakeCategoryName("  ", existing)).toBe("nameRequired");
        expect(
            validateMistakeCategoryName(
                "a".repeat(GAME_NOTE_MAX_CATEGORY_NAME_CHARS + 1),
                existing,
            ),
        ).toBe("nameTooLong");
        expect(validateMistakeCategoryName("Line\nbreak", existing)).toBe("nameControlChars");
        expect(validateMistakeCategoryName("calculation ERROR", existing)).toBe("nameDuplicate");
        expect(validateMistakeCategoryName("CALCULATION ERROR", existing, "c1")).toBeNull();
        expect(validateMistakeCategoryName("Time trouble", existing)).toBeNull();
    });

    test("sanitizeGameNoteResult keeps only the four valid game results and falls back to *", () => {
        expect(sanitizeGameNoteResult("1-0")).toBe("1-0");
        expect(sanitizeGameNoteResult("0-1")).toBe("0-1");
        expect(sanitizeGameNoteResult("1/2-1/2")).toBe("1/2-1/2");
        expect(sanitizeGameNoteResult("*")).toBe("*");
        expect(sanitizeGameNoteResult("Win")).toBe("*");
        expect(sanitizeGameNoteResult("")).toBe("*");
        expect(sanitizeGameNoteResult(null)).toBe("*");
    });

    test("buildGameNoteAnalysisTree replays mainline with sanitized result and headers", () => {
        const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
        const tree = buildGameNoteAnalysisTree({
            white: "Felix",
            black: "Elena",
            date: "2026.11.28",
            result: "forfeit",
            event: "Club Rapid",
            startFen: START_FEN,
            orientation: "black",
            mainlineSan: ["e4", "e5", "Nf3"],
        });
        expect(tree).not.toBeNull();
        expect(tree!.headers.white).toBe("Felix");
        expect(tree!.headers.black).toBe("Elena");
        expect(tree!.headers.date).toBe("2026.11.28");
        expect(tree!.headers.result).toBe("*");
        expect(tree!.headers.event).toBe("Club Rapid");
        expect(tree!.headers.orientation).toBe("black");
        expect(tree!.position).toEqual([]);
        expect(tree!.root.children[0]?.san).toBe("e4");
        expect(tree!.root.children[0]?.children[0]?.san).toBe("e5");
        expect(tree!.root.children[0]?.children[0]?.children[0]?.san).toBe("Nf3");

        // No stored mainline -> null
        expect(
            buildGameNoteAnalysisTree({
                white: "Felix",
                black: "Elena",
                date: "",
                result: "1-0",
                event: "",
                startFen: START_FEN,
                orientation: "white",
                mainlineSan: [],
            }),
        ).toBeNull();

        // J11: illegal main line -> null
        expect(
            buildGameNoteAnalysisTree({
                white: "Felix",
                black: "Elena",
                date: "",
                result: "1-0",
                event: "",
                startFen: START_FEN,
                orientation: "white",
                mainlineSan: ["e4", "Qh8"],
            }),
        ).toBeNull();

        // J11: invalid start FEN -> null
        expect(
            buildGameNoteAnalysisTree({
                white: "Felix",
                black: "Elena",
                date: "",
                result: "1-0",
                event: "",
                startFen: "invalid-fen",
                orientation: "white",
                mainlineSan: ["e4"],
            }),
        ).toBeNull();
    });

    test("buildTakeawayAnalysisTree opens at first move, later move, second occurrence of a repeated position, or falls back to position alone", () => {
        const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
        // Line that repeats the starting position after 4 plies (1. Nf3 Nf6 2. Ng1 Ng8 3. e4)
        const baseNote = {
            white: "Felix",
            black: "Elena",
            date: "2026.11.28",
            result: "1/2-1/2",
            event: "Match",
            startFen: START_FEN,
            orientation: "white" as const,
            mainlineSan: ["Nf3", "Nf6", "Ng1", "Ng8", "e4"],
        };

        // 1. Before first move (movesBefore = 0)
        const atFirst = buildTakeawayAnalysisTree(baseNote, {
            movesBefore: 0,
            positionFen: START_FEN,
        });
        expect(atFirst).not.toBeNull();
        expect(atFirst!.position).toEqual([]);
        expect(atFirst!.root.children[0]?.san).toBe("Nf3");

        // 2. Before a later move (movesBefore = 1, after 1. Nf3)
        const afterNf3 = "rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq - 1 1";
        const atLater = buildTakeawayAnalysisTree(baseNote, {
            movesBefore: 1,
            positionFen: afterNf3,
        });
        expect(atLater).not.toBeNull();
        expect(atLater!.position).toEqual([0]);
        expect(atLater!.root.children[0]?.san).toBe("Nf3");

        // 3. Second occurrence of the repeated start position (movesBefore = 4, before 3. e4)
        const repeatedStartFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 4 3";
        const atRepeat = buildTakeawayAnalysisTree(baseNote, {
            movesBefore: 4,
            positionFen: repeatedStartFen,
        });
        expect(atRepeat).not.toBeNull();
        expect(atRepeat!.position).toEqual([0, 0, 0, 0]);

        // 4. Fallback to position alone when position doesn't match the line at movesBefore
        const mismatchFen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
        const fallbackMismatch = buildTakeawayAnalysisTree(baseNote, {
            movesBefore: 1,
            positionFen: mismatchFen,
        });
        expect(fallbackMismatch).not.toBeNull();
        expect(fallbackMismatch!.position).toEqual([]);
        expect(fallbackMismatch!.root.children).toHaveLength(0);
        expect(fallbackMismatch!.root.fen).toContain("4P3");

        // 5. Fallback to position alone when note has no stored mainline
        const fallbackNoLine = buildTakeawayAnalysisTree(
            { ...baseNote, mainlineSan: [] },
            { movesBefore: 1, positionFen: afterNf3 },
        );
        expect(fallbackNoLine).not.toBeNull();
        expect(fallbackNoLine!.root.children).toHaveLength(0);

        // 5b. J11: Fallback to position alone when non-empty mainline no longer replays
        const fallbackBrokenLine = buildTakeawayAnalysisTree(
            { ...baseNote, mainlineSan: ["Nf3", "Qh8"] },
            { movesBefore: 1, positionFen: afterNf3 },
        );
        expect(fallbackBrokenLine).not.toBeNull();
        expect(fallbackBrokenLine!.position).toEqual([]);
        expect(fallbackBrokenLine!.root.children).toHaveLength(0);
        expect(fallbackBrokenLine!.root.fen).toContain("5N2");

        // 6. Invalid stored position -> null
        expect(
            buildTakeawayAnalysisTree(baseNote, {
                movesBefore: 0,
                positionFen: "not-a-valid-fen",
            }),
        ).toBeNull();
    });

    test("buildGameNoteSnapshotFromNote reconstructs mainline move options without a board tree", () => {
        const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
        const snapshot = buildGameNoteSnapshotFromNote({
            writer: "user",
            coachChanged: false,
            analysisKey: "a".repeat(64),
            white: "Felix",
            black: "Elena",
            date: "2026.11.28",
            dateKey: "20261128",
            result: "1-0",
            event: "Rapid",
            mainlinePlies: 2,
            startFen: START_FEN,
            orientation: "white",
            mainlineSan: ["e4", "e5"],
            conclusion: "Good",
            principleMarks: [],
            takeaways: [],
            createdAt: 1,
            updatedAt: 2,
            sourceId: "database:mine.db3",
            contentId: "a".repeat(64),
            rowNumberHint: 9,
        });
        expect(snapshot.mainlineMoves).toHaveLength(2);
        expect(snapshot.mainlineMoves[0].movesBefore).toBe(0);
        expect(snapshot.mainlineMoves[0].moveLabel).toBe("1. e4");
        expect(snapshot.mainlineMoves[1].movesBefore).toBe(1);
        expect(snapshot.mainlineMoves[1].moveLabel).toBe("1... e5");
        expect(snapshot.sourceId).toBe("database:mine.db3");
        expect(snapshot.contentId).toBe("a".repeat(64));
        expect(snapshot.rowNumberHint).toBe(9);
    });
});

describe("readNotebookRows (2026-12-10)", () => {
    const list = Array.from({ length: 7 }, (_, i) => i);
    const pages: number[] = [];
    const readPage = async (offset: number) => {
        pages.push(offset);
        return { rows: list.slice(offset, offset + 3), total: list.length };
    };

    test("reads one page for a first load or a Load more", async () => {
        pages.length = 0;
        const read = await readNotebookRows(
            readPage,
            (r) => r.rows,
            3,
            3,
            0,
            () => true,
        );
        expect(read?.rows).toEqual([3, 4, 5]);
        expect(pages).toEqual([3]);
    });

    test("a reload reads as many rows as are shown, and stops at the end of the list", async () => {
        pages.length = 0;
        const read = await readNotebookRows(
            readPage,
            (r) => r.rows,
            3,
            0,
            5,
            () => true,
        );
        expect(read?.rows).toEqual([0, 1, 2, 3, 4, 5]);
        expect(read?.result.total).toBe(7);
        expect(pages).toEqual([0, 3]);

        pages.length = 0;
        const all = await readNotebookRows(
            readPage,
            (r) => r.rows,
            3,
            0,
            50,
            () => true,
        );
        expect(all?.rows).toEqual(list);
        expect(pages).toEqual([0, 3, 6]);
    });

    test("gives up as soon as the request is no longer current", async () => {
        pages.length = 0;
        let current = true;
        const read = await readNotebookRows(
            async (offset) => {
                const page = await readPage(offset);
                current = false;
                return page;
            },
            (r) => r.rows,
            3,
            0,
            6,
            () => current,
        );
        expect(read).toBeNull();
        expect(pages).toEqual([0]);
    });
});
