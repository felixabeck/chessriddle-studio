import { INITIAL_FEN } from "chessops/fen";
import { describe, expect, test } from "vitest";
import { createNode, defaultTree, type TreeNode } from "@/utils/treeReducer";
import { gameClockTimes, MAX_CLOCK_TIMES_BYTES } from "./clockTimes";

const MOVE = { from: 12, to: 28 };
const bytes = (text: string) => new TextEncoder().encode(text).length;

/** A main line of moves `m1`, `m2`, … carrying `clocks` (null: no reading), from `startPly`. */
function line(clocks: (number | null)[], startPly = 0): TreeNode {
    const { root } = defaultTree(INITIAL_FEN);
    root.halfMoves = startPly;
    let current = root;
    clocks.forEach((clock, index) => {
        const node = createNode({
            fen: INITIAL_FEN,
            move: MOVE,
            san: `m${index + 1}`,
            halfMoves: current.halfMoves + 1,
        });
        if (clock !== null) node.clock = clock;
        current.children.push(node);
        current = node;
    });
    return root;
}

const shared = (time_control: string | null) => ({ site: "?", time_control });
/** The block's rows: everything after the time control and the legend. */
const rows = (text: string | null) => text!.split("\n").slice(2);

describe("gameClockTimes", () => {
    test("writes the time left and the time spent, counting the increment", () => {
        const text = gameClockTimes(line([5400, 5370, 5130, 5400]), shared("5400+30"));
        expect(text!.split("\n")[0]).toBe("Time control: 1:30:00 at the start, +0:30 per move.");
        expect(text!.split("\n")[1]).toContain("time left/time spent");
        expect(rows(text)).toEqual([
            "1. m1 1:30:00/0:30 m2 1:29:30/1:00",
            "2. m3 1:25:30/5:00 m4 1:30:00/0:00",
        ]);
    });

    test("names a base in minutes and a time per move as they are played", () => {
        const head = (control: string, clocks: number[]) =>
            gameClockTimes(line(clocks), shared(control))!.split("\n")[0];
        expect(head("90+30", [5420, 5400])).toBe(
            "Time control: 1:30:00 at the start, +0:30 per move.",
        );
        expect(head("60+5", [63, 61])).toBe("Time control: 1:00 at the start, +0:05 per move.");
        expect(head("1/259200", [259_000])).toBe(
            "Time control: 72:00:00 for each move, starting anew on every move.",
        );
    });

    test("names the added time of every period and shows it on the move that earned it", () => {
        const text = gameClockTimes(
            line([5400, 5400, 6600, 600, 6000, null]),
            shared("2/5400+30:1/1800+30:900"),
        );
        expect(text!.split("\n")[0]).toBe(
            "Time control: 1:30:00 at the start, +0:30 per move, +30:00 on move 2, +15:00 on move 3, then nothing added per move.",
        );
        expect(rows(text)).toEqual([
            "1. m1 1:30:00/0:30 m2 1:30:00/0:30",
            "2. m3 1:50:00/10:30 +30:00 m4 10:00/1:50:30 +30:00",
            "3. m5 1:40:00/25:30 +15:00 m6 - +15:00",
        ]);
    });

    test("a control without added time, one that ends at a move and one with many periods", () => {
        const head = (control: string) =>
            gameClockTimes(line([100]), shared(control))!.split("\n")[0];
        expect(head("300")).toBe("Time control: 5:00 at the start, nothing added per move.");
        expect(head("40/7200")).toBe(
            "Time control: 2:00:00 at the start, nothing added per move, what is added after move 40 is not known.",
        );
        expect(head("10/60:10/60:10/60:60")).toBe(
            "Time control: 1:00 at the start, nothing added per move, +1:00 on move 10, +1:00 on move 20, +1:00 on move 30.",
        );
        expect(head(Array(400).fill("1/60").join(":"))).toBe(
            "Time control: 1:00 at the start, nothing added per move, +1:00 on move 1, +1:00 on move 2, +1:00 on move 3, more periods follow.",
        );
    });

    test("a missing reading says so and leaves the next time spent unknown, never 0", () => {
        const text = gameClockTimes(line([290, 280, null, 270, 250, 260]), shared("300"));
        expect(rows(text)).toEqual([
            "1. m1 4:50/0:10 m2 4:40/0:20",
            "2. m3 - m4 4:30/0:10",
            "3. m5 4:10/? m6 4:20/0:10",
        ]);
    });

    test("an opening without readings is estimated, and so is the first time spent after it", () => {
        const text = gameClockTimes(line([null, 290, null, 280, 200, 270, 190]), shared("300+3"));
        expect(rows(text)).toEqual([
            "1. m1 ~5:03/? m2 4:50/0:13",
            "2. m3 ~5:06/? m4 4:40/0:13",
            "3. m5 3:20/~1:49 m6 4:30/0:13",
            "4. m7 3:10/0:13",
        ]);
    });

    test("different controls are named per side and each side counts its own", () => {
        const text = gameClockTimes(line([290, 590]), {
            site: "?",
            time_control: null,
            white_time_control: "300",
            black_time_control: "600+5",
        });
        expect(text!.split("\n")[0]).toBe(
            "Time control: White 5:00 at the start, nothing added per move; Black 10:00 at the start, +0:05 per move.",
        );
        expect(rows(text)).toEqual(["1. m1 4:50/0:10 m2 9:50/0:15"]);
    });

    test("an unknown time control leaves the first times unknown and says what is missing", () => {
        const text = gameClockTimes(line([290, 290, 280]), shared(null));
        expect(text!.split("\n")[0]).toBe(
            "Time control: not known, so a time spent leaves out any time added.",
        );
        expect(rows(text)).toEqual(["1. m1 4:50/? m2 4:50/?", "2. m3 4:40/0:10"]);
    });

    test("a game that Black starts, and a game without clocks", () => {
        expect(rows(gameClockTimes(line([290, 280], 9), shared("300")))).toEqual([
            "5... m1 4:50/0:10",
            "6. m2 4:40/0:20",
        ]);
        expect(gameClockTimes(line([null, null]), shared("300+3"))).toBeNull();
        expect(gameClockTimes(line([]), shared("300+3"))).toBeNull();
    });

    test("a long game keeps the longest thinking times in the order of the game and says so", () => {
        // 300 move numbers; White thinks 100 s on move 250 and 50 s on move 20, else 1 s.
        let white = 30_000;
        const clocks = Array.from({ length: 600 }, (_, ply) => {
            if (ply % 2 === 1) return 30_000;
            const move = ply / 2 + 1;
            white -= move === 250 ? 100 : move === 20 ? 50 : 1;
            return white;
        });
        const root = line(clocks);
        const text = gameClockTimes(root, shared("30000"))!;
        expect(bytes(text)).toBeLessThanOrEqual(MAX_CLOCK_TIMES_BYTES);
        expect(bytes(text)).toBeGreaterThan(MAX_CLOCK_TIMES_BYTES - 60);
        const kept = rows(text).slice(1);
        expect(rows(text)[0]).toBe(
            `Shortened: ${300 - kept.length} of 300 move numbers, those with the shortest thinking times, were left out.`,
        );
        const numbers = kept.map((row) => Number.parseInt(row, 10));
        expect(numbers).toContain(250);
        expect(numbers).toContain(20);
        expect(numbers).toEqual([...numbers].sort((a, b) => a - b));

        expect(gameClockTimes(root, shared("30000"), 100)).toBe(
            "The clock times were left out to keep this short.",
        );
        expect(gameClockTimes(root, shared("30000"), 48)).toBeNull();
    });

    test("a text exactly at the bound is whole, one byte less shortens it", () => {
        const root = line(Array.from({ length: 80 }, (_, ply) => 5000 - ply));
        const whole = gameClockTimes(root, shared("5400"))!;
        expect(whole).not.toContain("Shortened");
        expect(gameClockTimes(root, shared("5400"), bytes(whole))).toBe(whole);
        const cut = gameClockTimes(root, shared("5400"), bytes(whole) - 1)!;
        expect(cut).toContain("Shortened: ");
        expect(bytes(cut)).toBeLessThan(bytes(whole));
    });
});
