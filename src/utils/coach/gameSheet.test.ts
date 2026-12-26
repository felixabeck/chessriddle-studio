import type { Color } from "chessops";
import { INITIAL_FEN, makeFen } from "chessops/fen";
import { parseSan } from "chessops/san";
import { describe, expect, test, vi } from "vitest";
import personalCoachSource from "../../../src-tauri/src/coach/personal.rs?raw";
import type { NormalizedGame } from "@/bindings";
import type {
    IndexedRepertoireChapter,
    IndexedRepertoireFile,
    RepertoireChapterNode,
    RepertoireSnapshot,
} from "@/state/repertoireIndex";
import { createTreeStore } from "@/state/store/tree";
import { ANNOTATION_INFO } from "@/utils/annotation";
import { getMainLine, reportRootFingerprint } from "@/utils/chess";
import { positionFromFen } from "@/utils/chessops";
import { coachGameContext } from "@/utils/coachContext";
import type { DerivedReport } from "@/utils/gameReview";
import { createNode, defaultTree, getBoardState, type TreeNode } from "@/utils/treeReducer";
import { gameClockTimes } from "./clockTimes";
import {
    buildGameSheet,
    formatSheetPlayers,
    GAME_SHEET_VERSION,
    GameSheetTooLargeError,
    type GameSheetSource,
    MAX_GAME_SHEET_BYTES,
    MAX_SHEET_GAME_TEXT_BYTES,
    MAX_SHEET_HEAD_BYTES,
    MAX_SHEET_LINE_BYTES,
    MAX_SHEET_OPENING_CHARS,
    MAX_SHEET_FINDINGS_BYTES,
    SHEET_CLOCK_HEADING,
    SHEET_REVIEW_HEADING,
    MAX_SHEET_PLAYERS_BYTES,
    sheetEco,
    sheetOpeningName,
    sheetUserResult,
} from "./gameSheet";
import { formatDigestGameLine, GAME_LINE_MARKER } from "./gamesDigest";
import {
    buildReviewedGameSummary,
    cloneMainlineWithDerivedReport,
    type ReviewedGameSummaryDocument,
} from "./reviewDocuments";
import { MAX_REVIEW_EVALUATIONS_BYTES } from "./reviewEvaluations";
import { MAX_REVIEW_PACKET_BYTES, reviewPacketFromGame } from "./reviewPacket";

/** The next text `coachGameContext` answers instead of its own (once), for the bound's edges. */
const contextMock = vi.hoisted(() => ({ next: null as string | null }));

vi.mock("@/utils/coachContext", async (importOriginal) => {
    const original = await importOriginal<typeof import("@/utils/coachContext")>();
    return {
        ...original,
        coachGameContext: (...args: Parameters<typeof original.coachGameContext>) => {
            const next = contextMock.next;
            contextMock.next = null;
            return next ?? original.coachGameContext(...args);
        },
    };
});

/** The next review packet instead of the real one (once), for the bound's edges. */
const packetMock = vi.hoisted(() => ({ next: null as string | null }));

vi.mock("./reviewPacket", async (importOriginal) => {
    const original = await importOriginal<typeof import("./reviewPacket")>();
    return {
        ...original,
        reviewPacketFromGame: (...args: Parameters<typeof original.reviewPacketFromGame>) => {
            const next = packetMock.next;
            packetMock.next = null;
            return next ?? original.reviewPacketFromGame(...args);
        },
    };
});

const MAIN = ["e4", "c5", "Nf3", "d6", "d4", "cxd4", "Nxd4", "Nf6", "Nc3", "a6", "Be2", "e5"];
const bytes = (text: string) => new TextEncoder().encode(text).length;

/** A main line of `sans`; the player's comment and `?!` on 5. Be2 and a side line 6. Bg5 on move 6. */
function buildTree(sans: readonly string[], options: { annotate?: boolean } = {}): TreeNode {
    const tree = defaultTree(INITIAL_FEN);
    const [pos] = positionFromFen(INITIAL_FEN);
    if (!pos) throw new Error("start position");
    let current = tree.root;
    sans.forEach((san) => {
        const move = parseSan(pos, san)!;
        pos.play(move);
        const child = createNode({
            fen: makeFen(pos.toSetup()),
            move,
            san,
            halfMoves: current.halfMoves + 1,
        });
        current.children.push(child);
        current = child;
    });
    if (options.annotate) {
        // 6. Be2 (ply 11): a comment and mark in the game, and a side line 6. Bg5 instead.
        let node = tree.root;
        for (let i = 0; i < 10; i++) node = node.children[0];
        const [side] = positionFromFen(node.fen);
        const bg5 = parseSan(side!, "Bg5")!;
        side!.play(bg5);
        node.children.push(
            createNode({ fen: makeFen(side!.toSetup()), move: bg5, san: "Bg5", halfMoves: 11 }),
        );
        const be2 = node.children[0];
        be2.comment = "MY-OWN-THOUGHT: too slow here";
        be2.nags = [ANNOTATION_INFO["?!"].nag];
    }
    return tree.root;
}

/** A white repertoire file with one chapter holding `lines`, as the repertoire index reads it. */
function snapshotOf(lines: string[][]): RepertoireSnapshot {
    const store = createTreeStore(undefined, undefined);
    for (const moves of lines) {
        store.getState().goToStart();
        store.getState().makeMoves({ payload: moves });
    }
    const nodes: RepertoireChapterNode[] = [];
    const visit = (node: TreeNode, parent: number, path: number[]) => {
        const index = nodes.length;
        nodes.push({
            boardState: getBoardState(node.fen),
            parent,
            san: node.san,
            path,
            halfMoves: node.halfMoves,
            hasContinuation: node.children.length > 0,
        });
        node.children.forEach((child, i) => visit(child, index, [...path, i]));
    };
    visit(store.getState().root, -1, []);
    const chapter: IndexedRepertoireChapter = {
        chapter: 0,
        headers: { orientation: "white", start: undefined, white: "", black: "", event: "" },
        nodes,
    };
    const file: IndexedRepertoireFile = {
        workspaceKey: "ws-1",
        label: "Sicilian.pgn",
        path: "Sicilian.pgn",
        file: {
            type: "file",
            name: "Sicilian.pgn",
            numGames: 1,
            lastModified: 0,
            handle: { id: { id: "ws-1" }, kind: "fileWorkspace" },
            metadata: { type: "repertoire", tags: [] },
        },
        chapters: [chapter],
        partial: false,
    };
    return { files: [file], partial: false, partialReason: null, signature: "read-1" };
}

function game(over: Partial<NormalizedGame> = {}): NormalizedGame {
    return {
        id: 7,
        fen: INITIAL_FEN,
        event: "Club Championship",
        event_id: 1,
        site: "https://lichess.org/abc",
        site_id: 1,
        date: "2026.09.14",
        time: null,
        round: "3",
        white: "Felix",
        white_id: 1,
        black: "Müller, Hans",
        black_id: 2,
        white_elo: 1850,
        black_elo: 1900,
        result: "1-0",
        time_control: "300+3",
        eco: "B90",
        ply_count: MAIN.length,
        moves: "",
        ...over,
    };
}

function derivedFor(plies: number, marks: Record<number, "?" | "??" | "?!"> = {}): DerivedReport {
    return {
        evaluations: Array.from({ length: plies + 1 }, (_, i) => ({
            score: { value: { type: "cp", value: i === 11 ? -150 : 20 }, wdl: null },
            depth: 12,
        })),
        marks: Array.from({ length: plies + 1 }, (_, i) => marks[i] ?? null),
        facts: [],
        missingEvaluations: 0,
    };
}

function source(over: Partial<GameSheetSource> = {}): GameSheetSource {
    const root = over.root ?? buildTree(MAIN, { annotate: true });
    const g = over.game ?? game();
    const userSide: Color = over.userSide ?? "white";
    const derived = over.derived ?? derivedFor(MAIN.length, { 11: "?" });
    const summary: ReviewedGameSummaryDocument =
        over.summary ??
        buildReviewedGameSummary({
            game: g,
            root,
            headers: { site: g.site, time_control: g.time_control },
            userSide,
            analysisKey: "a".repeat(64),
            derived,
            repertoireSnapshot: over.repertoireSnapshot ?? null,
        });
    return {
        game: g,
        root,
        timeControls: { white_time_control: null, black_time_control: null },
        userSide,
        summary,
        facts: { userRating: 1850, opponentRating: 1900, platform: "lichess" },
        derived,
        analysis: { engine: "Stockfish", goMode: { t: "Time", c: 500 }, analyzedAt: 1 },
        analysisKey: "a".repeat(64),
        repertoireSnapshot: null,
        openingName: "Sicilian Defense: Najdorf Variation",
        ...over,
    };
}

describe("the review packet's bound", () => {
    /** A 400-ply game whose review marks every move and whose evaluations are seven characters. */
    function longReview(engine: string, maxFindingsBytes?: number): string {
        const cycle = ["Nf3", "Nf6", "Ng1", "Ng8"];
        const root = buildTree(Array.from({ length: 400 }, (_, ply) => cycle[ply % 4]));
        for (let node: TreeNode | undefined = root; node; node = node.children[0]) {
            node.score = { value: { type: "cp", value: -11_000 }, wdl: null };
            node.depth = 20;
        }
        return reviewPacketFromGame({
            root,
            headers: { white: "Felix", black: "Müller", result: "1-0" } as never,
            summary: {
                engine,
                goMode: { t: "Time", c: 500 },
                createdAt: 1,
                missingEvaluations: 0,
                novelty: "notRequested",
                fingerprint: reportRootFingerprint(root.fen, getMainLine(root)),
                judgement: Array.from({ length: 400 }, (_, ply) => ({
                    mainlineIndex: ply + 1,
                    mark: "?" as const,
                })),
            },
            userSide: "white",
            repertoire: null,
            maxFindingsBytes,
        })!;
    }

    test("findings and evaluations at their bounds stay within what the native side takes", () => {
        const packet = longReview("Stockfish");
        expect(packet).toContain("more key moments were left out");
        expect(packet).toMatch(/evaluations of the last \d+ moves were left out/);
        expect(bytes(packet)).toBeLessThanOrEqual(MAX_REVIEW_PACKET_BYTES);
        expect(MAX_REVIEW_PACKET_BYTES).toBe(12 * 1024);
    });

    test("the separator counts into the evaluations' bound", () => {
        // Findings cut to exactly 40 bytes; the engine names' lengths fill the last move's gap.
        const sizes = Array.from({ length: 30 }, (_, n) =>
            bytes(longReview("E".repeat(n + 1), 40)),
        );
        expect(Math.max(...sizes)).toBe(40 + MAX_REVIEW_EVALUATIONS_BYTES);
    });
});

describe("buildGameSheet (step 4b L1)", () => {
    test("writes the head from the loaded game, the game with the player's comments and side lines, and the review", () => {
        const sheet = buildGameSheet(source());
        expect(sheet.text).toContain("Game: Felix vs Müller, Hans");
        expect(sheet.text).toContain("Date: 2026.09.14");
        expect(sheet.text).toContain("Event: Club Championship");
        expect(sheet.text).toContain("Time control: 300+3");
        expect(sheet.text).toContain("The player had White.");
        expect(sheet.text).toContain("Opening: Sicilian Defense: Najdorf Variation (B90)");
        // The game's text: the loaded game's headers, the player's comment, mark and side line.
        expect(sheet.text).toContain('[White "Felix"]');
        expect(sheet.text).toContain('[Event "Club Championship"]');
        expect(sheet.text).not.toContain('[White "?"]');
        expect(sheet.text).toContain("MY-OWN-THOUGHT: too slow here");
        expect(sheet.text).toContain("Be2?!");
        expect(sheet.text).toContain("(6. Bg5");
        expect(sheet.text).toContain("What the review found:");
        expect(sheet.text).toContain("The player's side: White.");
        expect(bytes(sheet.text)).toBeLessThanOrEqual(MAX_GAME_SHEET_BYTES);
        expect(sheet.analysisKey).toBe("a".repeat(64));
        expect(sheet.players).toBe("Felix – Müller, Hans");
        expect(sheet.opponent).toBe("Müller, Hans");
        expect(sheet.userResult).toBe("win");
        expect(sheet.opening).toBe("Sicilian Defense: Najdorf Variation");
        expect(sheet.eco).toBe("B90");
        // 2: the Coach's comments and line marks are left out of the game text. 3: clock times.
        // 4: the evaluation after every move and what made the review. 5: a mark in the game names
        // the player only where its author is known. 6: material lost whatever was played is no
        // longer a sacrifice. 7: time controls in minutes, daily games and Lichess's first moves are
        // read right, which the summary written beside the sheet counts time trouble by.
        expect(GAME_SHEET_VERSION).toBe(7);
        // A game without clocks says nothing about them.
        expect(sheet.text).not.toContain("Clock times");
    });

    test("the game text keeps the player's comments and leaves the Coach's out", () => {
        const root = structuredClone(buildTree(MAIN, { annotate: true }));
        const e4 = root.children[0];
        e4.comment = "My plan.";
        e4.coachComment = "The Coach's view.";
        e4.children[0].coachLine = true;
        const sheet = buildGameSheet(source({ root }));
        expect(sheet.text).toContain("My plan.");
        expect(sheet.text).not.toMatch(/Coach's view|crcoach/);
    });

    test("its game text and packet are what step 4's functions write for the same game and bound", () => {
        const src = source();
        const sheet = buildGameSheet(src);
        const headers = {
            id: 7,
            fen: INITIAL_FEN,
            event: "Club Championship",
            site: "https://lichess.org/abc",
            date: "2026.09.14",
            time: null,
            round: "3",
            white: "Felix",
            white_elo: 1850,
            black: "Müller, Hans",
            black_elo: 1900,
            result: "1-0" as const,
            time_control: "300+3",
            white_time_control: null,
            black_time_control: null,
            eco: "B90",
        };
        expect(sheet.text).toContain(
            coachGameContext(src.root, headers, [], MAX_SHEET_GAME_TEXT_BYTES, "omit"),
        );
        const scored = cloneMainlineWithDerivedReport(src.root, src.derived, { writeMarks: false });
        const packet = reviewPacketFromGame({
            root: scored,
            headers,
            summary: {
                engine: "Stockfish",
                goMode: { t: "Time", c: 500 },
                createdAt: 1,
                missingEvaluations: 0,
                novelty: "notRequested",
                fingerprint: reportRootFingerprint(scored.fen, getMainLine(scored)),
                judgement: [{ mainlineIndex: 11, mark: "?" }],
            },
            userSide: "white",
            repertoire: null,
            maxFindingsBytes: MAX_SHEET_FINDINGS_BYTES,
        });
        expect(packet).not.toBeNull();
        expect(sheet.text.endsWith(packet!)).toBe(true);
        // The evaluation after every move and what made the review, also for the unmarked moves.
        expect(packet).toContain("The review was made by Stockfish, 0.5 s per position");
        expect(packet).toMatch(/Evaluation after each move .*\n1\. \S+ \S+ 2\. /);
        // The review's mark and the game's own mark both reach the packet; a mark read from a
        // stored game has no known author.
        expect(packet).toContain("6. Be2");
        expect(packet).toContain("engine ?; the game's mark ?! (origin unknown)");
        expect(packet).not.toContain("the player's own mark");
    });

    test("the game's line is the digest's line for the same summary, with the opening", () => {
        const src = source();
        const sheet = buildGameSheet(src);
        expect(sheet.line).toBe(
            `${formatDigestGameLine(src.summary, src.facts).slice(GAME_LINE_MARKER.length)} | opening Sicilian Defense: Najdorf Variation (B90)`,
        );
        const withoutOpening = buildGameSheet(
            source({ openingName: null, game: game({ eco: null }) }),
        );
        expect(withoutOpening.line).toBe(
            formatDigestGameLine(src.summary, src.facts).slice(GAME_LINE_MARKER.length),
        );
        expect(withoutOpening.opening).toBeNull();
        expect(withoutOpening.eco).toBeNull();
        expect(withoutOpening.text).toContain("Opening: unknown");
    });

    test("an opening known by name only or by ECO only", () => {
        const nameOnly = buildGameSheet(source({ game: game({ eco: "?" }) }));
        expect(nameOnly.eco).toBeNull();
        expect(nameOnly.text).toContain("Opening: Sicilian Defense: Najdorf Variation\n");
        const ecoOnly = buildGameSheet(source({ openingName: null, game: game({ eco: "b90" }) }));
        expect(ecoOnly.opening).toBeNull();
        expect(ecoOnly.eco).toBe("B90");
        expect(ecoOnly.line.endsWith("| opening B90")).toBe(true);
    });

    test("the repertoire followed and left reach the review", () => {
        const left = buildGameSheet(
            source({ repertoireSnapshot: snapshotOf([["e4", "c5", "Nc3"]]) }),
        );
        expect(left.text).toContain(
            "Repertoire: the game left the player's repertoire with 2. Nf3",
        );
        const followed = buildGameSheet(
            source({ repertoireSnapshot: snapshotOf([MAIN.slice(0, 11)]) }),
        );
        expect(followed.text).toContain("Repertoire: the game followed the player's repertoire");
    });

    test.each([
        ["1-0", "white", "win"],
        ["1-0", "black", "loss"],
        ["0-1", "white", "loss"],
        ["0-1", "black", "win"],
        ["1/2-1/2", "white", "draw"],
        ["1/2-1/2", "black", "draw"],
        ["*", "white", "unknown"],
        ["*", "black", "unknown"],
    ] as const)("result %s for %s is %s", (result, side, expected) => {
        expect(sheetUserResult(result, side)).toBe(expected);
        const sheet = buildGameSheet(
            source({
                userSide: side,
                game: game({ result }),
            }),
        );
        expect(sheet.userResult).toBe(expected);
        expect(sheet.opponent).toBe(side === "white" ? "Müller, Hans" : "Felix");
    });

    test("the game text falls back to the main line with comments, then without, then leaves it out", () => {
        // A game whose side lines alone push it over 5.5 KiB keeps the main line with comments.
        const root = buildTree(MAIN, { annotate: true });
        let node = root;
        for (let i = 0; i < 10; i++) node = node.children[0];
        node.children[1].comment = "x".repeat(6000);
        const commented = buildGameSheet(source({ root }));
        expect(commented.text).toContain("MY-OWN-THOUGHT");
        expect(commented.text).not.toContain("Bg5");
        // A main-line comment over the bound leaves the bare main line.
        node.children[0].comment = "y".repeat(6000);
        const bare = buildGameSheet(source({ root }));
        expect(bare.text).not.toContain("yyyy");
        expect(bare.text).toContain("Be2");
        expect(bytes(bare.text)).toBeLessThanOrEqual(MAX_GAME_SHEET_BYTES);
    });

    test("every part at its bound stays within 16 KiB and the fields within theirs", () => {
        const long = "Ü".repeat(400);
        const sheet = buildGameSheet(
            source({
                game: game({
                    white: long,
                    black: long,
                    event: long,
                    date: long,
                    time_control: long,
                }),
                openingName: "N".repeat(400),
            }),
        );
        expect(bytes(sheet.text)).toBeLessThanOrEqual(MAX_GAME_SHEET_BYTES);
        expect(bytes(sheet.players)).toBeLessThanOrEqual(MAX_SHEET_PLAYERS_BYTES);
        expect(bytes(sheet.line)).toBeLessThanOrEqual(MAX_SHEET_LINE_BYTES);
        expect(Array.from(sheet.opening ?? "").length).toBe(MAX_SHEET_OPENING_CHARS);
        // The head (with its headings) stays within its bound.
        const head = sheet.text.split("\n\nThe game with")[0];
        expect(bytes(head)).toBeLessThan(MAX_SHEET_HEAD_BYTES);
    });

    /** `MAIN` with a reading of 4:00 minus ten seconds a ply on every move. */
    function clockedTree(): TreeNode {
        const root = buildTree(MAIN, { annotate: true });
        let clock = 240;
        for (let node = root.children[0]; node; node = node.children[0]) {
            node.clock = clock;
            clock -= 10;
        }
        return root;
    }

    test("the clock times stand between the game and the review", () => {
        const root = clockedTree();
        const { text } = buildGameSheet(source({ root }));
        const times = gameClockTimes(root, {
            time_control: "300+3",
            site: "https://lichess.org/abc",
        })!;
        expect(times).toContain("1. e4 4:00/0:00 c5 3:50/0:00");
        expect(text).toContain(`\n\nClock times:\n${times}\n\nWhat the review found:\n`);
        expect(text.indexOf("Clock times:")).toBeGreaterThan(text.indexOf("[White "));
    });

    test("a sheet near its limit shortens the clock times and nothing else, and says so", () => {
        const root = clockedTree();
        const filler = 1000;
        contextMock.next = "g".repeat(filler);
        const whole = buildGameSheet(source({ root })).text;
        const packet = whole.split("What the review found:")[1];
        // A game text that takes one byte more than the whole clock times leave.
        const gameText = "g".repeat(filler + MAX_GAME_SHEET_BYTES - bytes(whole) + 1);
        contextMock.next = gameText;
        const some = buildGameSheet(source({ root })).text;
        expect(bytes(some)).toBeLessThanOrEqual(MAX_GAME_SHEET_BYTES);
        expect(some).toMatch(/Shortened: \d of 6 move numbers/);
        expect(some.endsWith(packet)).toBe(true);
        expect(some).toContain(gameText);
    });

    test("with every other part at its bound the clock times are one line and the sheet still fits", () => {
        const long = "Ü".repeat(400);
        contextMock.next = "g".repeat(MAX_SHEET_GAME_TEXT_BYTES);
        packetMock.next = "p".repeat(MAX_SHEET_FINDINGS_BYTES + MAX_REVIEW_EVALUATIONS_BYTES);
        const { text } = buildGameSheet(
            source({
                root: clockedTree(),
                game: game({ white: long, black: long, event: long, date: long }),
                openingName: "N".repeat(400),
            }),
        );
        expect(bytes(text)).toBeLessThanOrEqual(MAX_GAME_SHEET_BYTES);
        expect(text).toContain("Clock times:\nThe clock times were left out to keep this short.");
        expect(text).toContain("p".repeat(MAX_SHEET_FINDINGS_BYTES + MAX_REVIEW_EVALUATIONS_BYTES));
    });

    test("a text over the bound throws so the reviewer writes the mark", () => {
        contextMock.next = "x".repeat(MAX_GAME_SHEET_BYTES);
        expect(() => buildGameSheet(source())).toThrow(GameSheetTooLargeError);
    });

    test("a game whose bare main line does not fit says so instead of its moves", () => {
        contextMock.next = "";
        const sheet = buildGameSheet(source());
        expect(sheet.text).toContain("The game is too long to include.");
        expect(sheet.text).toContain("What the review found:");
    });

    test("ECO and opening helpers", () => {
        expect(sheetEco(" c84 ")).toBe("C84");
        expect(sheetEco("F00")).toBeNull();
        expect(sheetEco("B90a")).toBeNull();
        expect(sheetEco(null)).toBeNull();
        expect(sheetOpeningName("   ")).toBeNull();
        expect(sheetOpeningName(null)).toBeNull();
    });
});

// The same cases as `players_are_cut_as_a_game_sheet_cuts_them` in
// `src-tauri/src/coach/personal_databases/tests.rs`: links and the board's players come from there.
test("the players' line cuts each name to 96 bytes between two characters", () => {
    expect(formatSheetPlayers(" Doe, Jane ", "")).toBe("Doe, Jane – ?");
    expect(formatSheetPlayers(`${"a".repeat(95)}üx`, "Roe")).toBe(`${"a".repeat(95)} – Roe`);
    expect(formatSheetPlayers("b".repeat(200), "c".repeat(200))).toBe(
        `${"b".repeat(96)} – ${"c".repeat(96)}`,
    );
});

test("the native side splits a stored sheet at the headings the sheet is written with", () => {
    expect(personalCoachSource).toContain(
        `pub(crate) const SHEET_CLOCK_HEADING: &str = ${JSON.stringify(SHEET_CLOCK_HEADING)};`,
    );
    expect(personalCoachSource).toContain(
        `pub(crate) const SHEET_REVIEW_HEADING: &str = ${JSON.stringify(SHEET_REVIEW_HEADING)};`,
    );
});
