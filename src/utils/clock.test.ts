import { Chess, parseUci } from "chessops";
import { makeFen, parseFen } from "chessops/fen";
import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import { catalogueI18n, shippedCatalogues } from "@/tests/catalogues";
import {
    clockEntryTarget,
    formatClockInput,
    getClockInfo,
    hasTreeClock,
    instantMovesClock,
    MAX_CLOCK_SECONDS,
    parseClockInput,
    resolveTimeControl,
} from "./clock";
import { PRODUCT_NAME } from "./product.json";
import { formatTimeControl, parseTimeControl } from "./timeControl";
import { createNode, defaultTree, type GameHeaders, type TreeNode } from "./treeReducer";

function clockAfterE4(
    headers: Partial<GameHeaders>,
    liveTimes: { whiteTime?: number; blackTime?: number } = {},
    nodeClock = 60_000,
) {
    const tree = defaultTree();
    const pos = Chess.default();
    const move = parseUci("e2e4")!;
    pos.play(move);
    const node = createNode({
        fen: makeFen(pos.toSetup()),
        move,
        san: "e4",
        halfMoves: 1,
        clock: nodeClock,
    });
    tree.root.children.push(node);
    return getClockInfo({
        headers: { ...tree.headers, ...headers },
        root: tree.root,
        currentClock: node.clock,
        pos,
        position: [0],
        ...liveTimes,
    });
}

describe("getClockInfo", () => {
    test("uses side-specific controls instead of the shared control", () => {
        const info = clockAfterE4({
            time_control: "600+5",
            white_time_control: "120+1",
            black_time_control: "300+2",
        });
        expect(info.white).toEqual({ value: 60, spent: 61 });
        expect(info.black).toEqual({ value: 300 });
    });

    test.each([
        { timeControl: undefined, expected: { value: undefined } },
        { timeControl: "600+5", expected: { value: 600 } },
        { timeControl: "0+1", expected: { value: 0 } },
    ])("returns start-position defaults for $timeControl", ({ timeControl, expected }) => {
        const tree = defaultTree();
        const info = getClockInfo({
            headers: { ...tree.headers, time_control: timeControl },
            root: tree.root,
            currentClock: undefined,
            pos: Chess.default(),
            position: [],
        });
        expect(info.white).toEqual(expected);
        expect(info.black).toEqual(expected);
    });

    test.each([
        { name: "shared and side-specific", timeControl: "600" },
        { name: "side-specific only", timeControl: undefined },
    ])("uses $name controls at the start", ({ timeControl }) => {
        const tree = defaultTree();
        const info = getClockInfo({
            headers: {
                ...tree.headers,
                time_control: timeControl,
                white_time_control: "300",
                black_time_control: "900",
            },
            root: tree.root,
            currentClock: undefined,
            pos: Chess.default(),
            position: [],
        });
        expect(info.white).toEqual({ value: 300 });
        expect(info.black).toEqual({ value: 900 });
    });

    test("live millisecond values override node clocks and initial defaults for both sides", () => {
        const info = clockAfterE4(
            {
                time_control: "600+5",
                white_time_control: "120+1",
                black_time_control: "300+2",
            },
            { whiteTime: 45_000, blackTime: 90_000 },
        );
        // The move time comes from the recorded clocks, not the running live clock.
        expect(info.white).toEqual({ value: 45, spent: 61 });
        expect(info.black).toEqual({ value: 90 });
    });

    test.each(["-", "*", "untimed"])("handles TimeControl %s without throwing", (timeControl) => {
        const info = clockAfterE4({ time_control: timeControl });
        expect(info.white).toEqual({ value: 60 });
        expect(info.black).toEqual({ value: undefined });
    });

    test.each([
        ["600+5", 600, 5],
        ["40/9000+30", 9000, 30],
    ] as const)("reads the start time from TimeControl %s", (timeControl, seconds, increment) => {
        const info = clockAfterE4({ time_control: timeControl });
        expect(info.white).toEqual({ value: 60, spent: seconds + increment - 60 });
        expect(info.black).toEqual({ value: seconds });
    });

    test("falls back to the shared control for empty side-specific controls", () => {
        const info = clockAfterE4({
            time_control: "600+5",
            white_time_control: "-",
            black_time_control: "*",
        });
        expect(info.white).toEqual({ value: 60, spent: 545 });
        expect(info.black).toEqual({ value: 600 });
    });

    test.each(["*", "-"])(
        "uses the shared control at the start for BlackTimeControl %s",
        (blackTimeControl) => {
            const tree = defaultTree();
            const info = getClockInfo({
                headers: {
                    ...tree.headers,
                    time_control: "600+5",
                    black_time_control: blackTimeControl,
                },
                root: tree.root,
                currentClock: undefined,
                pos: Chess.default(),
                position: [],
            });
            expect(info.black).toEqual({ value: 600 });
        },
    );

    test.each([0, 1_000])(
        "lets a live clock override the node clock after e4 for 0+1: %s",
        (whiteTime) => {
            const info = clockAfterE4({ time_control: "0+1" }, { whiteTime });
            expect(info.white).toEqual({ value: whiteTime / 1000 });
            expect(info.black).toEqual({ value: 0 });
        },
    );

    test("returns zero white clock when the first-move clock is 0 and there is no TimeControl", () => {
        const info = clockAfterE4({}, {}, 0);
        expect(info.white).toEqual({ value: 0 });
    });
});

type BuiltLine = { tree: ReturnType<typeof defaultTree>; nodes: { node: TreeNode; pos: Chess }[] };

function infoAt(
    built: BuiltLine,
    ply: number,
    headers: Partial<GameHeaders> = { time_control: "120+1" },
    liveTimes: { whiteTime?: number; blackTime?: number } = {},
) {
    const { node, pos } = built.nodes[ply - 1];
    return getClockInfo({
        headers: { ...built.tree.headers, ...headers },
        root: built.tree.root,
        currentClock: node.clock,
        pos,
        position: Array(ply).fill(0),
        ...liveTimes,
    });
}

function playStandardMoves(count: number, clocks: (number | undefined)[], startFen?: string) {
    const tree = defaultTree(startFen);
    const pos = startFen ? Chess.fromSetup(parseFen(startFen).unwrap()).unwrap() : Chess.default();
    let parent = tree.root;
    const nodes: BuiltLine["nodes"] = [];
    for (let i = 0; i < count; i++) {
        const dests = pos.allDests();
        let chosen: ReturnType<typeof parseUci> | undefined;
        for (const [from, targets] of dests) {
            for (const to of targets) {
                chosen = { from, to };
                break;
            }
            if (chosen) break;
        }
        if (!chosen) break;
        // Repeat knight moves to avoid stalemate/checkmate across 80+ plies.
        const knight =
            pos.turn === "white" ? (i % 4 === 0 ? "g1f3" : "f3g1") : i % 4 === 1 ? "g8f6" : "f6g8";
        const move = parseUci(knight)!;
        const legalMove = pos.isLegal(move) ? move : chosen;
        const san = knight;
        pos.play(legalMove);
        const node = createNode({
            fen: makeFen(pos.toSetup()),
            move: legalMove,
            san,
            halfMoves: parent.halfMoves + 1,
            clock: clocks[i],
        });
        parent.children.push(node);
        parent = node;
        nodes.push({ node, pos: pos.clone() });
    }
    return { tree, nodes };
}

describe("move time spent", () => {
    // The first plies of a real 2+1 chess.com game: b3 1:59.9, d5 1:59.2, Bb2 2:00.8, Nf6 1:59.4.
    const plies: [string, number][] = [
        ["b2b3", 119_900],
        ["d7d5", 119_200],
        ["c1b2", 120_800],
        ["g8f6", 119_400],
    ];

    function line(clocks: (number | undefined)[]) {
        const tree = defaultTree();
        const pos = Chess.default();
        let parent = tree.root;
        const nodes = clocks.map((clock, i) => {
            const move = parseUci(plies[i][0])!;
            pos.play(move);
            const node = createNode({
                fen: makeFen(pos.toSetup()),
                move,
                san: plies[i][0],
                halfMoves: i + 1,
                clock,
            });
            parent.children.push(node);
            parent = node;
            return { node, pos: pos.clone() };
        });
        return { tree, nodes };
    }

    test.each([
        [1, "white", 1.1],
        [2, "black", 1.8],
        [3, "white", 0.1],
        [4, "black", 0.8],
    ] as const)("after ply %i only %s has a move time, %f s", (ply, mover, spent) => {
        const info = infoAt(line(plies.map(([, clock]) => clock)), ply);
        const other = mover === "white" ? "black" : "white";
        expect(info[mover].spent).toBe(spent);
        expect(info[other]).not.toHaveProperty("spent");
    });

    test("has no move time when a clock in the pair is missing", () => {
        const built = line([119_900, 119_200, 120_800, undefined]);
        expect(infoAt(built, 4).black.spent).toBeUndefined();
        // White's untimed first move reads its opening fill, 120 + 1 s: 121 + 1 - 120.8.
        const gap = line([undefined, 119_200, 120_800]);
        expect(infoAt(gap, 3).white.spent).toBe(1.2);
    });

    test("has no first-move time without a time control", () => {
        expect(infoAt(line([119_900]), 1, {}).white.spent).toBeUndefined();
    });

    test("keeps a move that took no time, such as a premove", () => {
        expect(infoAt(line([119_900, 119_200, 120_900]), 3).white.spent).toBe(0);
    });

    test("reports a live clock's sub-tenth rise as 0, never -0", () => {
        expect(Object.is(infoAt(line([119_900, 119_200, 120_940]), 3).white.spent, 0)).toBe(true);
    });

    test("has no move time when the clock rose by more than the increment", () => {
        expect(infoAt(line([119_900, 119_200, 125_000]), 3).white.spent).toBeUndefined();
    });

    test("uses the starting time for each side's first move from a Black-to-move start", () => {
        const fen = "rnbqkbnr/pppppppp/8/8/8/1P6/P1PPPPPP/RNBQKBNR b KQkq - 0 1";
        const tree = defaultTree(fen);
        const pos = Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
        const moves: [string, number][] = [
            ["d7d5", 118_000],
            ["c1b2", 119_500],
            ["g8f6", 117_000],
        ];
        let parent = tree.root;
        const states = moves.map(([uci, clock], i) => {
            const move = parseUci(uci)!;
            pos.play(move);
            const node = createNode({
                fen: makeFen(pos.toSetup()),
                move,
                san: uci,
                halfMoves: i + 1,
                clock,
            });
            parent.children.push(node);
            parent = node;
            return { node, pos: pos.clone() };
        });
        const at = (ply: number) =>
            getClockInfo({
                headers: { ...tree.headers, time_control: "120+1" },
                root: tree.root,
                currentClock: states[ply - 1].node.clock,
                pos: states[ply - 1].pos,
                position: Array(ply).fill(0),
            });
        expect(at(1).black.spent).toBe(3);
        expect(at(2).white.spent).toBe(1.5);
        expect(at(3).black.spent).toBe(2);
    });

    test("adds the next-period bonus on completing move 40 and uses period 2 afterwards", () => {
        const clocks = Array<number | undefined>(82).fill(undefined);
        // White move 39 (ply 77), White move 40 (ply 79), White move 41 (ply 81).
        clocks[76] = 1_200_000;
        clocks[78] = 2_900_000; // 1200 + 30 + 1800 - 2900 = 130 s spent
        clocks[80] = 2_880_000; // 2900 + 10 - 2880 = 30 s spent (period 2 increment 10 s)
        const built = playStandardMoves(81, clocks);
        const headers = { time_control: "40/5400+30:1800+10" };

        expect(infoAt(built, 79, headers).white.spent).toBe(130);
        expect(infoAt(built, 81, headers).white.spent).toBe(30);
    });

    test("anchors multi-period move numbering to a non-standard start FEN", () => {
        // Start at Black's move 39 (root halfMoves = 77).
        const startFen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 39";
        const clocks = [
            1_000_000, // ply 1: Black 39... (halfMoves = 78 -> move 39)
            2_980_000, // ply 2: White 40. (halfMoves = 79 -> move 40: 5400 + 30 + 1800 - 2980 = 4250 s)
            2_750_000, // ply 3: Black 40... (halfMoves = 80 -> move 40: 1000 + 30 + 1800 - 2750 = 80 s)
            2_950_000, // ply 4: White 41. (halfMoves = 81 -> move 41: 2980 + 10 - 2950 = 40 s)
        ];
        const built = playStandardMoves(4, clocks, startFen);
        const headers = { time_control: "40/5400+30:1800+10" };

        expect(infoAt(built, 1, headers).black.spent).toBe(5400 + 30 - 1000);
        expect(infoAt(built, 2, headers).white.spent).toBe(5400 + 30 + 1800 - 2980);
        expect(infoAt(built, 3, headers).black.spent).toBe(1000 + 30 + 1800 - 2750);
        expect(infoAt(built, 4, headers).white.spent).toBe(2980 + 10 - 2950);
    });
});

describe("carried-forward clocks", () => {
    const scoresheetControl = { time_control: "5400+30" };
    // A scoresheet where only some moves carry a time (milliseconds, like createNode takes them).
    const sheet = (clocks: (number | undefined)[]) => playStandardMoves(clocks.length, clocks);
    const at = (built: BuiltLine, ply: number, headers: Partial<GameHeaders> = scoresheetControl) =>
        infoAt(built, ply, headers);

    test("carries each side's last recorded clock across untimed moves, marked estimated", () => {
        // White 85, Black 84, then both sides untimed for two moves.
        const built = sheet([5_100_000, 5_040_000, undefined, undefined, undefined, undefined]);
        expect(at(built, 3).white).toEqual({ value: 5100, estimated: true });
        expect(at(built, 3).black).toEqual({ value: 5040 });
        expect(at(built, 6).white).toEqual({ value: 5100, estimated: true });
        expect(at(built, 6).black).toEqual({ value: 5040, estimated: true });
    });

    test("fills the opening before a side's first recorded clock: start plus one increment a move", () => {
        // Felix's MMM sheet: 90 min + 30 s, nothing written until 5... d6 89 and 6. Sc3 92.
        const clocks = Array<number | undefined>(11).fill(undefined);
        clocks[9] = 89 * 60_000; // ply 10: 5... d6
        clocks[10] = 92 * 60_000; // ply 11: 6. Sc3
        const built = sheet(clocks);
        // White has moved untimed: the start plus 30 s, estimated. Black has not moved: the start.
        expect(at(built, 1).white).toEqual({ value: 5430, estimated: true });
        expect(at(built, 1).black).toEqual({ value: 5400 });
        expect(at(built, 9).white).toEqual({ value: 5400 + 5 * 30, estimated: true });
        expect(at(built, 9).black).toEqual({ value: 5400 + 4 * 30, estimated: true });
        // The first recorded moves get a time spent from the fill: 90 + 2.5 - 89 min, 92.5 + 0.5 - 92.
        expect(at(built, 10).black).toEqual({ value: 5340, spent: 210 });
        expect(at(built, 11).white).toEqual({ value: 5520, spent: 60 });
    });

    test("adds the period bonus on move 40 to the opening fill", () => {
        const tc = parseTimeControl("40/5400+30:1800+30")!;
        expect(instantMovesClock(tc, 1, 39)).toBe(5400 + 39 * 30);
        expect(instantMovesClock(tc, 1, 40)).toBe(5400 + 40 * 30 + 1800);
        expect(instantMovesClock(tc, 39, 39)).toBe(5430);
    });

    test("fills nothing for a side that never records a clock", () => {
        // Only White writes times: Black's untimed moves stay empty instead of growing all game.
        const built = sheet([undefined, undefined, 5_000_000, undefined]);
        expect(at(built, 2).black).toEqual({ value: undefined });
        expect(at(built, 2).white).toEqual({ value: 5430, estimated: true });
    });

    test("fills from the side's first move number and adds the period bonus", () => {
        // Black to move at move 39 under 40/90+30, then 30 min + 10 s; first times on plies 3 and 4.
        const fen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 39";
        const built = playStandardMoves(4, [undefined, undefined, 2_750_000, 2_950_000], fen);
        const control = { time_control: "40/5400+30:1800+10" };
        expect(at(built, 1, control).black).toEqual({ value: 5430, estimated: true });
        expect(at(built, 2, control).white).toEqual({ value: 7230, estimated: true });
        // Time spent from the fill: 5430 + 30 + 1800 - 2750, and 7230 + 10 - 2950.
        expect(at(built, 3, control).black).toEqual({ value: 2750, spent: 4510 });
        expect(at(built, 4, control).white).toEqual({ value: 2950, spent: 4290 });
    });

    test("measures no time spent from the opening fill inside a side line", () => {
        // White's ply 1 is untimed and its ply 3 is timed on the main line; a timed alternative to
        // ply 3 must not read the main line's fill for ply 1.
        const built = sheet([undefined, undefined, 5_000_000]);
        const pos = built.nodes[1].pos.clone();
        const move = parseUci("b1c3")!;
        pos.play(move);
        const side = createNode({
            fen: makeFen(pos.toSetup()),
            move,
            san: "Nc3",
            halfMoves: 3,
            clock: 5_300_000,
        });
        built.nodes[1].node.children.push(side);
        const info = getClockInfo({
            headers: { ...built.tree.headers, ...scoresheetControl },
            root: built.tree.root,
            currentClock: side.clock,
            pos,
            position: [0, 0, 1],
        });
        expect(info.white).toEqual({ value: 5300 });
    });

    test("never measures a time spent across a carried gap", () => {
        const built = sheet([5_100_000, 5_040_000, undefined, 5_030_000, 5_000_000]);
        expect(at(built, 5).white).toEqual({ value: 5000 });
    });

    test("shows nothing before the first recorded clock without a time control", () => {
        const built = sheet([undefined, undefined, 5_000_000, undefined, undefined]);
        expect(at(built, 2, {}).white).toEqual({ value: undefined });
        expect(at(built, 2, {}).black).toEqual({ value: undefined });
        expect(at(built, 4, {}).white).toEqual({ value: 5000 });
        expect(at(built, 4, {}).black).toEqual({ value: undefined });
        expect(at(built, 5, {}).white).toEqual({ value: 5000, estimated: true });
    });

    test("estimates nothing in a game that names its control but records no clock", () => {
        const built = sheet([undefined, undefined, undefined]);
        expect(at(built, 3).white).toEqual({ value: undefined });
        expect(at(built, 3).black).toEqual({ value: undefined });
        // After ply 1 both still show the starting time, as before estimates existed.
        expect(at(built, 1).black).toEqual({ value: 5400 });
        expect(at(built, 1).white).toEqual({ value: 5400 });
        expect(at(built, 2).white).toEqual({ value: undefined });
    });

    test("never reports a time spent on a carried-forward move", () => {
        const built = sheet([5_100_000, 5_040_000, undefined, 5_000_000]);
        expect(at(built, 3).white).not.toHaveProperty("spent");
        // Black's 5000 is recorded, so its move time stays: 5040 + 30 - 5000.
        expect(at(built, 4).black).toEqual({ value: 5000, spent: 70 });
        expect(at(built, 4).white).toEqual({ value: 5100, estimated: true });
    });

    test("carries nothing into a side line, at its first move or later in it", () => {
        // White 85 and Black 84 on move 1, White 83:20 on move 2; then an untimed variation
        // 2. Nc3 Nc6 instead of 2. Ng1, which would otherwise carry White's 85 and Black's 84.
        const built = sheet([5_100_000, 5_040_000, 5_000_000]);
        const pos = built.nodes[1].pos.clone();
        const variation = ["b1c3", "b8c6"].map((uci, i) => {
            const move = parseUci(uci)!;
            pos.play(move);
            return {
                pos: pos.clone(),
                node: createNode({ fen: makeFen(pos.toSetup()), move, san: uci, halfMoves: 3 + i }),
            };
        });
        built.nodes[1].node.children.push(variation[0].node);
        variation[0].node.children.push(variation[1].node);
        const info = (index: number, position: number[]) =>
            getClockInfo({
                headers: { ...built.tree.headers, ...scoresheetControl },
                root: built.tree.root,
                currentClock: undefined,
                pos: variation[index].pos,
                position,
            });

        const first = info(0, [0, 0, 1]);
        expect(first.white).toEqual({ value: undefined });
        // Black's clock is the recorded reading on the branch point, not an estimate.
        expect(first.black).toEqual({ value: 5040 });
        const later = info(1, [0, 0, 1, 0]);
        expect(later.white).toEqual({ value: undefined });
        expect(later.black).toEqual({ value: undefined });
    });

    test("carries the latest recorded clock, not the first", () => {
        const built = sheet([5_100_000, 5_040_000, 5_000_000, 4_900_000, undefined]);
        expect(at(built, 5).white).toEqual({ value: 5000, estimated: true });
    });

    test("a clock recorded only in a side line enables no main-line estimate", () => {
        const built = sheet([undefined, undefined, undefined]);
        // A timed copy of Black's reply, as a variation (node clocks are in seconds).
        built.nodes[0].node.children.push({ ...built.nodes[1].node, clock: 5000, children: [] });
        expect(at(built, 3).white).toEqual({ value: undefined });
    });

    test("a live clock replaces an estimate and is never marked estimated", () => {
        const built = sheet([5_100_000, 5_040_000, undefined]);
        const info = infoAt(built, 3, scoresheetControl, { whiteTime: 4_000_000 });
        expect(info.white).toEqual({ value: 4000 });
    });

    test.each([
        { position: [], expected: 5400 },
        { position: [0], expected: 5400 },
        { position: [0, 0], expected: undefined },
    ])(
        "without a readable position shows the start only up to ply 1: $position",
        ({ position, expected }) => {
            const built = sheet([5_100_000, 5_040_000]);
            const info = getClockInfo({
                headers: { ...built.tree.headers, ...scoresheetControl },
                root: built.tree.root,
                currentClock: undefined,
                pos: null,
                position,
            });
            expect(info.white).toEqual({ value: expected });
            expect(info.black).toEqual({ value: expected });
        },
    );

    test("without a readable position a live clock still shows, in seconds", () => {
        const built = sheet([]);
        const info = getClockInfo({
            headers: built.tree.headers,
            root: built.tree.root,
            currentClock: undefined,
            pos: null,
            position: [],
            whiteTime: 60_000,
            blackTime: 90_000,
        });
        expect(info.white).toEqual({ value: 60 });
        expect(info.black).toEqual({ value: 90 });
    });
});

describe("clockEntryTarget", () => {
    test.each([
        { position: [0, 0], turn: "white", side: "black", target: [0, 0] },
        { position: [0, 0], turn: "white", side: "white", target: [0] },
        { position: [0, 1, 0], turn: "black", side: "white", target: [0, 1, 0] },
        { position: [0, 1, 0], turn: "black", side: "black", target: [0, 1] },
        { position: [0], turn: "black", side: "black", target: null },
        { position: [], turn: "white", side: "white", target: null },
        { position: [], turn: "white", side: "black", target: null },
    ] as const)(
        "at $position with $turn to move, $side's clock opens $target",
        ({ position, turn, side, target }) => {
            expect(clockEntryTarget([...position], turn, side)).toEqual(target);
        },
    );
});

describe("parseClockInput and formatClockInput", () => {
    test("formats stored seconds like the board clock: m:ss under an hour, h:mm:ss from an hour on", () => {
        expect(formatClockInput(3553)).toBe("59:13");
        expect(formatClockInput(300)).toBe("5:00");
        expect(formatClockInput(7)).toBe("0:07");
        expect(formatClockInput(0)).toBe("0:00");
        expect(formatClockInput(3599.9)).toBe("59:59");
        expect(formatClockInput(3600)).toBe("1:00:00");
        expect(formatClockInput(5160)).toBe("1:26:00");
        expect(formatClockInput(3900)).toBe("1:05:00");
        expect(formatClockInput(5190)).toBe("1:26:30");
        expect(formatClockInput(MAX_CLOCK_SECONDS)).toBe("10:00:00");
        expect(formatClockInput(-1)).toBe("");
        expect(formatClockInput(Number.NaN)).toBe("");
    });

    test("every whole clock value round-trips through parseClockInput", () => {
        const mismatches: string[] = [];
        for (let seconds = 0; seconds <= MAX_CLOCK_SECONDS; seconds++) {
            const parsed = parseClockInput(formatClockInput(seconds));
            if (parsed.kind !== "valid" || parsed.seconds !== seconds) {
                mismatches.push(
                    `${seconds} s -> ${formatClockInput(seconds)} -> ${JSON.stringify(parsed)}`,
                );
            }
        }
        expect(mismatches).toEqual([]);
    });

    test.each([
        ["86", 5160],
        [" 86 ", 5160],
        ["59", 3540],
        ["59:13", 3553],
        ["5:00", 300],
        ["0:07", 7],
        ["86:30", 5190],
        ["1:26", 86],
        ["1:26:30", 5190],
        ["0:59:13", 3553],
        ["600", 36_000],
        ["600:00", 36_000],
        ["10:00:00", 36_000],
    ] as const)("parses %j to %i seconds", (input, seconds) => {
        expect(parseClockInput(input)).toEqual({ kind: "valid", seconds });
    });

    test.each(["", "   ", "\t\n"])("treats %j as empty", (input) => {
        expect(parseClockInput(input)).toEqual({ kind: "empty" });
    });

    test.each([
        "601",
        "600:01",
        "10:00:01",
        "59:60",
        "1:60",
        "1:00:60",
        "1:5",
        "1:005",
        "abc",
        "-5",
        "1.5",
        ":30",
        "1:20:30:40",
        "1 : 26",
        "9".repeat(400),
        "0".repeat(400),
    ])("rejects invalid clock input %j", (input) => {
        expect(parseClockInput(input)).toEqual({ kind: "invalid" });
    });
});

describe("parseTimeControl and resolveTimeControl", () => {
    test.each([
        "90 min",
        "5400+30:garbage",
        "0/5400",
        "501/5400",
        "?",
        "-",
        "*1800",
        "0",
        "0+0",
        "31536001",
        "123456789",
        "5400+86401",
        "",
        "9".repeat(400),
        "0".repeat(400),
    ])("strict parseTimeControl rejects %j as null", (tag) => {
        expect(parseTimeControl(tag)).toBeNull();
    });

    test("keeps valid tags and 0+1 working", () => {
        expect(parseTimeControl("0+1")).toEqual([{ seconds: 0, increment: 1000 }]);
        expect(parseTimeControl("600+5")).toEqual([{ seconds: 600_000, increment: 5000 }]);
        expect(parseTimeControl("40/5400+30:1800+30")).toEqual([
            { moves: 40, seconds: 5_400_000, increment: 30_000 },
            { seconds: 1_800_000, increment: 30_000 },
        ]);
        expect(parseTimeControl("1/1209600")).toEqual([{ moves: 1, seconds: 1_209_600_000 }]);
        expect(parseTimeControl("31536000")).toEqual([{ seconds: 31_536_000_000 }]);
    });

    test("resolveTimeControl takes the side tag when it names a time, else the shared tag", () => {
        const headers = {
            site: "?",
            time_control: "600+5",
            white_time_control: "90 min",
            black_time_control: "300+2",
        };
        expect(resolveTimeControl(headers, "white")).toEqual([
            { seconds: 5_400_000, increment: 0 },
        ]);
        expect(
            resolveTimeControl(
                { site: "?", time_control: "600+5", white_time_control: "garbage" },
                "white",
            ),
        ).toEqual([{ seconds: 600_000, increment: 5000 }]);
        expect(resolveTimeControl(headers, "black")).toEqual([
            { seconds: 300_000, increment: 2000 },
        ]);
        expect(
            resolveTimeControl(
                { site: "?", time_control: "?", white_time_control: "garbage" },
                "white",
            ),
        ).toBeNull();
    });
});

describe("a base time written in minutes", () => {
    const base = (control: string, clocks: (number | undefined)[], site = "Berlin GER") => {
        const built = playStandardMoves(clocks.length, clocks);
        return resolveTimeControl({ time_control: control, site }, "white", built.tree.root)![0]
            .seconds;
    };

    test.each(["90+30", "90 + 30", "90 min + 30 sec"])(
        "%s without clocks starts both clocks at 90 minutes",
        (time_control) => {
            const { tree } = playStandardMoves(0, []);
            const info = getClockInfo({
                headers: { ...tree.headers, time_control },
                root: tree.root,
                currentClock: undefined,
                pos: Chess.default(),
                position: [],
            });
            expect(info).toEqual({ white: { value: 5400 }, black: { value: 5400 } });
        },
    );

    test("stays in seconds when every recorded clock of the side fits them", () => {
        // An online 60+5: 1:03 after the first move, up to 1:10 after the second.
        expect(base("60+5", [63_000, 61_000, 70_000])).toBe(60_000);
        expect(base("60+5", [63_000, 61_000, 70_100])).toBe(3_600_000);
        expect(base("90+30", [5_420_000, 5_400_000])).toBe(5_400_000);
        // Only the side's own clocks count, and without one the list's reading stays.
        expect(base("60+5", [undefined, 61_000])).toBe(3_600_000);
        expect(base("60+5", [Number.NaN, 61_000])).toBe(3_600_000);
    });

    test("reads Black's clocks for Black, a gap after its first one included", () => {
        const built = playStandardMoves(6, [
            undefined,
            63_000,
            undefined,
            undefined,
            undefined,
            74_000,
        ]);
        const headers = { site: "?", time_control: "60+5" };
        const seconds = (side: "white" | "black") =>
            resolveTimeControl(headers, side, built.tree.root)![0].seconds;
        // 1:14 on Black's third move fits 60 s only with the increment of the untimed second one.
        expect(seconds("black")).toBe(60_000);
        expect(seconds("white")).toBe(3_600_000);
    });

    test("clocks that start later, in time trouble, prove no base in seconds", () => {
        // 1:45 on move 8 would also fit 90 s + 8 x 30 s.
        const clocks = Array<number | undefined>(14).fill(undefined);
        expect(base("90+30", [...clocks, 105_000])).toBe(5_400_000);
    });

    test("stays in seconds in a game played in Studio before any clock is recorded", () => {
        expect(base("60+5", [], PRODUCT_NAME)).toBe(60_000);
    });

    test.each([
        ["5400+30", 5_400_000],
        ["180+2", 180_000],
        ["40/7200:3600", 7_200_000],
    ])("%s keeps its seconds", (control, seconds) => {
        expect(base(control, [])).toBe(seconds);
        expect(base(control, [9_000_000])).toBe(seconds);
    });
});

describe("time spent under the rules of a site", () => {
    const at = (
        built: ReturnType<typeof playStandardMoves>,
        ply: number,
        headers: Partial<GameHeaders>,
    ) =>
        getClockInfo({
            headers: { ...built.tree.headers, ...headers },
            root: built.tree.root,
            currentClock: built.nodes[ply - 1].node.clock,
            pos: built.nodes[ply - 1].pos,
            position: Array(ply).fill(0),
        });

    test("a daily game of Chess.com records a tenth of the time each move took", () => {
        const built = playStandardMoves(3, [8_700, 266_400, 204_500]);
        const daily = { time_control: "1/259200", site: "Chess.com" };
        expect(at(built, 1, daily).white).toEqual({ value: 259_113, spent: 87 });
        expect(at(built, 2, daily).black).toEqual({ value: 256_536, spent: 2664 });
        expect(at(built, 3, daily).white).toEqual({ value: 257_155, spent: 2045 });
        expect(at(built, 3, daily).black).toEqual({ value: 256_536 });
        const gap = playStandardMoves(3, [8_700, 266_400, undefined]);
        expect(at(gap, 3, daily).white).toEqual({ value: 259_113, estimated: true });
    });

    test("another daily game records the time left, full again on every move", () => {
        const built = playStandardMoves(3, [82_800_000, 80_000_000, 72_000_000]);
        const daily = { time_control: "1/86400" };
        expect(at(built, 1, daily).white).toEqual({ value: 82_800, spent: 3600 });
        expect(at(built, 3, daily).white).toEqual({ value: 72_000, spent: 14_400 });
    });

    test("on Lichess a side's first move costs nothing, in a broadcast it does", () => {
        const built = playStandardMoves(3, [900_000, 900_000, 905_000]);
        const lichess = { time_control: "900+10", site: "https://lichess.org/AbCdEfGh" };
        expect(at(built, 1, lichess).white.spent).toBe(0);
        expect(at(built, 2, lichess).black.spent).toBe(0);
        expect(at(built, 3, lichess).white.spent).toBe(5);
        const broadcast = {
            time_control: "5400+30",
            site: "https://lichess.org/broadcast/open/round-1/AbCdEfGh",
        };
        expect(at(playStandardMoves(1, [5_400_000]), 1, broadcast).white.spent).toBe(30);
    });
});

describe("hasTreeClock", () => {
    test("detects clocks on main line and in variations only", () => {
        const empty = defaultTree();
        expect(hasTreeClock(empty.root)).toBe(false);

        const move1 = createNode({
            fen: empty.root.fen,
            move: parseUci("e2e4")!,
            san: "e4",
            halfMoves: 1,
        });
        const variation = createNode({
            fen: empty.root.fen,
            move: parseUci("d2d4")!,
            san: "d4",
            halfMoves: 1,
            clock: 0,
        });
        empty.root.children.push(move1, variation);
        expect(hasTreeClock(empty.root)).toBe(true);
    });
});

describe("formatTimeControl", () => {
    test("formats every time-control shape in English and returns raw text when unparseable", async () => {
        const i18n = await catalogueI18n("en-US");
        const t = i18n.t.bind(i18n) as TFunction;

        expect(formatTimeControl("5400+30", t)).toBe("90 min + 30 s per move");
        expect(formatTimeControl("40/5400+30:1800+30", t)).toBe(
            "40 moves in 90 min, then 30 min, + 30 s per move",
        );
        expect(formatTimeControl("40/5400+30:900+30", t)).toBe(
            "40 moves in 90 min, then 15 min, + 30 s per move",
        );
        expect(formatTimeControl("3600+30", t)).toBe("60 min + 30 s per move");
        expect(formatTimeControl("600", t)).toBe("10 min");
        expect(formatTimeControl("0+1", t)).toBe("0 s + 1 s per move");
        expect(formatTimeControl("45", t)).toBe("45 s");
        expect(formatTimeControl("90", t)).toBe("1 min 30 s");
        expect(formatTimeControl("40/5400+30", t)).toBe("40 moves in 90 min + 30 s per move");
        expect(formatTimeControl("1/60", t)).toBe("1 move in 1 min");
        expect(formatTimeControl("40/5400+30:1800+10", t)).toBe(
            "40 moves in 90 min + 30 s per move, then 30 min + 10 s per move",
        );
        expect(formatTimeControl("40/7200:20/3600:900+30", t)).toBe(
            "40 moves in 120 min, then 20 moves in 60 min, then 15 min + 30 s per move",
        );
        const zeroIncMultiPeriod = formatTimeControl("40/7200:1800", t);
        expect(zeroIncMultiPeriod).toBe("40 moves in 120 min, then 30 min");
        expect(zeroIncMultiPeriod).not.toContain("+ 0 s per move");
        expect(formatTimeControl("?", t)).toBe("?");
        expect(formatTimeControl("90 min", t)).toBe("90 min");
    });

    test("formats every shape against every shipped catalogue with fallback disabled", async () => {
        const samples = [
            "5400+30",
            "40/5400+30:1800+30",
            "40/5400+30:900+30",
            "3600+30",
            "600",
            "0+1",
            "45",
            "90",
            "1/60",
            "40/5400+30:1800+10",
            "40/7200:20/3600:900+30",
        ];

        for (const { locale } of shippedCatalogues()) {
            const instance = await catalogueI18n(locale as Parameters<typeof catalogueI18n>[0]);
            const t = instance.t.bind(instance) as TFunction;
            for (const sample of samples) {
                const text = formatTimeControl(sample, t);
                expect({
                    locale,
                    sample,
                    text,
                    nonEmpty: text.length > 0,
                    noRawKey: !text.includes("TimeControl.") && !text.includes("Common."),
                    noUnresolvedPlaceholder: !/\{\{|\}\}/.test(text),
                }).toMatchObject({
                    nonEmpty: true,
                    noRawKey: true,
                    noUnresolvedPlaceholder: true,
                });
            }
        }
    });
});
