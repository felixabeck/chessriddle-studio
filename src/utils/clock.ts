import type { Chess, Color } from "chessops";
import { type OnlinePlatform, onlinePlatformOfSite } from "./onlineSite";
import { PRODUCT_NAME } from "./product.json";
import {
    parseTimeControlTag,
    readTimeControl,
    type TimeControl,
    type TimeControlField,
} from "./timeControl";
import { type GameHeaders, treeIterator, type TreeNode } from "./treeReducer";

export const MAX_CLOCK_SECONDS = 36_000;

export type ClockInputParseResult =
    | { kind: "empty" }
    | { kind: "valid"; seconds: number }
    | { kind: "invalid" };

type ClockInfo = {
    /** Remaining time in seconds. */
    value: number | undefined;
    /**
     * Seconds the side that just moved spent on the move into the current position
     * (`moveTimeSpent`). Set only for that side, only when it is known, and never negative.
     */
    spent?: number;
    /**
     * Set (always `true`) when `value` is not a recorded reading but derived on the main line: the
     * side's last recorded clock carried forward, or its opening fill (`instantMovesClock`) before
     * its first recorded one.
     */
    estimated?: true;
};

const CLOCK_LEADING_PART_PATTERN = /^\d{1,6}$/;
const CLOCK_TWO_DIGIT_SEXAGESIMAL_PATTERN = /^[0-5]\d$/;

/**
 * Parses a typed clock input into seconds, in the format the board clock shows: a plain number is
 * minutes (`"86"` -> 5160), two parts are minutes and seconds (`"59:13"` -> 3553), three parts are
 * hours, minutes and seconds (`"1:26:30"` -> 5190). Blank input is `empty`; malformed or
 * out-of-range input is `invalid`.
 */
export function parseClockInput(raw: string): ClockInputParseResult {
    const trimmed = raw.trim();
    if (trimmed === "") return { kind: "empty" };

    const parts = trimmed.split(":");
    if (parts.length > 3 || !CLOCK_LEADING_PART_PATTERN.test(parts[0])) {
        return { kind: "invalid" };
    }
    if (!parts.slice(1).every((part) => CLOCK_TWO_DIGIT_SEXAGESIMAL_PATTERN.test(part))) {
        return { kind: "invalid" };
    }
    const [leading, ...rest] = parts.map(Number);
    const seconds =
        rest.length === 2
            ? leading * 3600 + rest[0] * 60 + rest[1]
            : leading * 60 + (rest.length === 1 ? rest[0] : 0);
    return seconds <= MAX_CLOCK_SECONDS ? { kind: "valid", seconds } : { kind: "invalid" };
}

/**
 * Formats a stored clock value (in seconds) the way `parseClockInput` reads it back and the board
 * clock shows it: `m:ss` under an hour, `h:mm:ss` from an hour on.
 */
export function formatClockInput(seconds: number): string {
    if (!Number.isFinite(seconds) || seconds < 0) return "";
    const whole = Math.floor(seconds);
    const hours = Math.floor(whole / 3600);
    const minutes = Math.floor((whole % 3600) / 60);
    const secs = String(whole % 60).padStart(2, "0");
    return hours === 0
        ? `${minutes}:${secs}`
        : `${hours}:${String(minutes).padStart(2, "0")}:${secs}`;
}

type TimeControlHeaders = Pick<
    GameHeaders,
    "time_control" | "white_time_control" | "black_time_control"
>;

/** The headers a game's clocks are read by; `site` names the server that wrote them. */
export type ClockHeaders = TimeControlHeaders & Pick<GameHeaders, "site">;

/** The time control tag that applies to one side: its own tag if it names a time, else the shared tag. */
export function resolveTimeControlTag(
    headers: TimeControlHeaders,
    side: Color,
): string | null | undefined {
    const sideTag = side === "white" ? headers.white_time_control : headers.black_time_control;
    return readTimeControl(sideTag)?.periods ? sideTag : headers.time_control;
}

/**
 * One side's time control, read as the game list reads the tag (`readTimeControl`). A base that
 * reads as minutes there ("90+30") stays in seconds when the clocks `side` recorded on the main
 * line below `root` show it (`clocksFit`), as in an online "60+5", and in a game played in Studio,
 * which always writes seconds.
 */
export function resolveTimeControl(
    headers: ClockHeaders,
    side: Color,
    root?: TreeNode,
): TimeControl | null {
    const tag = resolveTimeControlTag(headers, side);
    const read = readTimeControl(tag)?.periods;
    if (!tag || !read) return null;
    const written = parseTimeControlTag(tag);
    if (!written || written[0].seconds === read[0].seconds) return read;
    const inSeconds =
        headers.site === PRODUCT_NAME || (root !== undefined && clocksFit(written[0], root, side));
    return inSeconds ? written : read;
}

/**
 * Whether `side` recorded its clock on the main line from its first move on and no clock exceeds
 * what `period`, the only one of its control, allows on that move. A sheet whose times start later,
 * often in time trouble, proves nothing: by then the increments of a base in seconds allow them too.
 */
function clocksFit(period: TimeControlField, root: TreeNode, side: Color): boolean {
    let most = period.seconds / 1000;
    let recorded = false;
    for (let node = root.children[0]; node !== undefined; node = node.children[0]) {
        if (moverOf(node) !== side) continue;
        most += (period.increment ?? 0) / 1000;
        if (node.clock === undefined || !Number.isFinite(node.clock)) {
            if (!recorded) return false;
            continue;
        }
        if (node.clock > most) return false;
        recorded = true;
    }
    return recorded;
}

/** The side whose move led to `node`. */
export function moverOf(node: Pick<TreeNode, "halfMoves">): Color {
    return node.halfMoves % 2 === 1 ? "white" : "black";
}

/** What the clocks of one side of a game are read by. */
export type SideTiming = {
    control: TimeControl | null;
    platform: OnlinePlatform | null;
};

/** `root` is only needed to tell a base in seconds from one in minutes (`resolveTimeControl`). */
export function sideTiming(headers: ClockHeaders, side: Color, root?: TreeNode): SideTiming {
    return {
        control: resolveTimeControl(headers, side, root),
        platform: onlinePlatformOfSite(headers.site),
    };
}

/** The period every single move gets anew, as in a daily game ("1/259200"), else `null`. */
export function timePerMove(control: TimeControl | null): TimeControlField | null {
    return control?.length === 1 && control[0].moves === 1 ? control[0] : null;
}

/**
 * Chess.com writes no time left in a daily game but the time the move took, in tenths of its real
 * size: "0:04:26.4" is 2,664 s. Measured on 148 public games from 2019 to 2026, where ten times
 * the sum of these values is the length of the game up to its last move.
 */
const CHESSCOM_DAILY_CLOCK_FACTOR = 10;

/** A recorded clock as the time left; with a time per move it also tells the time used. */
export function readClock(
    recorded: number,
    { control, platform }: SideTiming,
): { left: number; used?: number } {
    const period = timePerMove(control);
    if (period === null) return { left: recorded };
    const perMove = period.seconds / 1000;
    if (platform === "chesscom") {
        const used = recorded * CHESSCOM_DAILY_CLOCK_FACTOR;
        return { left: Math.max(0, perMove - used), used };
    }
    return { left: recorded, used: perMove + (period.increment ?? 0) / 1000 - recorded };
}

/**
 * Seconds a side spent on its move `moveNumber`, which left it the recorded clock `recorded`:
 * `previous`, the time it had left before, plus what the move gained, minus what is left now.
 * A time per move starts anew on every move and needs no previous clock, and Lichess starts a
 * side's clock only after its first move. `undefined` when the time is unknown or was added.
 */
export function moveTimeSpent({
    timing,
    recorded,
    previous,
    moveNumber,
    isFirstMove,
}: {
    timing: SideTiming;
    recorded: number;
    previous: number | undefined;
    moveNumber: number;
    isFirstMove: boolean;
}): number | undefined {
    const { left, used } = readClock(recorded, timing);
    let spent = used;
    if (spent === undefined && isFirstMove && timing.platform === "lichess") spent = 0;
    if (spent === undefined && previous !== undefined) {
        spent = previous + clockGainOnMove(timing.control, moveNumber) - left;
    }
    if (spent === undefined) return undefined;
    // Clocks carry tenths; round away floating-point residue such as 1.0999999. Adding 0 turns a
    // -0 from a live clock's sub-tenth rounding into 0, which would otherwise print as "-0.0".
    const rounded = Math.round(spent * 10) / 10 + 0;
    return rounded >= 0 ? rounded : undefined;
}

/** True when any node in the tree (main line or variation) carries a clock value. */
export function hasTreeClock(root: TreeNode): boolean {
    for (const { node } of treeIterator(root)) {
        if (node.clock !== undefined) return true;
    }
    return false;
}

/**
 * The move whose clock a side's board clock shows at `position`: the current move for the side that
 * just moved, the move before it for the side to move. `null` when that side has not moved yet.
 */
export function clockEntryTarget(
    position: number[],
    turn: "white" | "black",
    side: "white" | "black",
): number[] | null {
    const target = side === turn ? position.slice(0, -1) : position;
    return target.length > 0 ? target : null;
}

export function getClockInfo({
    headers,
    root,
    currentClock,
    pos,
    position,
    whiteTime,
    blackTime,
}: {
    headers: GameHeaders;
    root: TreeNode;
    currentClock: number | undefined;
    pos: Chess | null;
    position: number[];
    whiteTime?: number;
    blackTime?: number;
}): {
    white: ClockInfo;
    black: ClockInfo;
} {
    const whiteTiming = sideTiming(headers, "white", root);
    const blackTiming = sideTiming(headers, "black", root);

    if (pos?.turn === undefined) {
        // Without a readable position only the starting time up to ply 1, or a live clock, shows.
        const start = ({ control }: SideTiming, liveMs: number | undefined) => ({
            value:
                liveMs !== undefined
                    ? liveMs / 1000
                    : position.length <= 1 && control
                      ? control[0].seconds / 1000
                      : undefined,
        });
        return { white: start(whiteTiming, whiteTime), black: start(blackTiming, blackTime) };
    }

    // nodes[i] is the node after the first i plies of the path; nodes[0] is the root. The side that
    // just moved made the ply into nodes[len], the side to move the ply into nodes[len - 1].
    const nodes = [root];
    for (const index of position) {
        const child = nodes[nodes.length - 1].children[index];
        if (child === undefined) break;
        nodes.push(child);
    }
    const len = nodes.length - 1;
    const onMainLine = position.every((index) => index === 0);
    const movedTiming = pos.turn === "white" ? blackTiming : whiteTiming;
    const moved = sideClock({
        nodes,
        latest: len,
        recorded: currentClock,
        timing: movedTiming,
        onMainLine,
    });
    const toMove = sideClock({
        nodes,
        latest: len - 1,
        // At the start position both sides read the root's clock, as the moved side does.
        recorded: nodes[Math.max(len - 1, 0)].clock,
        timing: pos.turn === "white" ? whiteTiming : blackTiming,
        onMainLine,
    });
    const spent = spentOnLatestMove(nodes, currentClock, movedTiming, onMainLine);
    const movedInfo: ClockInfo = { ...moved, ...(spent !== undefined ? { spent } : {}) };

    const white = pos.turn === "black" ? movedInfo : toMove;
    const black = pos.turn === "white" ? movedInfo : toMove;
    return {
        white: whiteTime !== undefined ? withLiveTime(white, whiteTime) : white,
        black: blackTime !== undefined ? withLiveTime(black, blackTime) : black,
    };
}

/** A running game's clock (milliseconds) replaces the shown value, which is then never estimated. */
function withLiveTime({ estimated: _estimated, ...info }: ClockInfo, liveMs: number): ClockInfo {
    return { ...info, value: liveMs / 1000 };
}

/** The move number a clock rule uses for a ply: `ceil(halfMoves / 2)`, at least 1. */
export function clockMoveNumber(halfMoves: number): number {
    return Math.max(1, Math.ceil(halfMoves / 2));
}

/**
 * A side's clock after untimed opening moves `fromMove`..`toMove` (its move numbers), assuming each
 * was played instantly: the starting time plus each move's increment and any period bonus earned on
 * it. Scoresheets leave these moves blank because the clock only gains the increment, so this is
 * the clock before a side's first recorded time, for the board and for time usage alike.
 */
export function instantMovesClock(tc: TimeControl, fromMove: number, toMove: number): number {
    let seconds = tc[0].seconds / 1000;
    for (let move = fromMove; move <= toMove; move++) seconds += clockGainOnMove(tc, move);
    return seconds;
}

/** What a side's clock gains on its move `moveNumber`, in seconds; nothing without a control. */
function clockGainParts(
    tc: TimeControl | null,
    moveNumber: number,
): { increment: number; periodBonus: number } {
    let cumulativeMoves = 0;
    for (let i = 0; tc !== null && i < tc.length; i++) {
        const period = tc[i];
        const increment = (period.increment ?? 0) / 1000;
        if (period.moves === undefined || i === tc.length - 1) return { increment, periodBonus: 0 };
        cumulativeMoves += period.moves;
        if (moveNumber <= cumulativeMoves) {
            const completesPeriod = moveNumber === cumulativeMoves;
            return { increment, periodBonus: completesPeriod ? tc[i + 1].seconds / 1000 : 0 };
        }
    }
    return { increment: 0, periodBonus: 0 };
}

/**
 * Seconds a side's clock gains on its move `moveNumber`: the period's increment, plus the next
 * period's time on the move that completes a period. Without a control nothing is gained.
 */
export function clockGainOnMove(tc: TimeControl | null, moveNumber: number): number {
    const { increment, periodBonus } = clockGainParts(tc, moveNumber);
    return increment + periodBonus;
}

/** Seconds of the next period a side's clock gains on the move that completes a period, else 0. */
export function periodBonusOnMove(tc: TimeControl | null, moveNumber: number): number {
    return clockGainParts(tc, moveNumber).periodBonus;
}

/** Whether a side's move `moveNumber` completes a period, so the next period's time is added on it. */
export function earnsPeriodBonus(tc: TimeControl | null, moveNumber: number): boolean {
    return periodBonusOnMove(tc, moveNumber) > 0;
}

/**
 * The opening fill for the side whose most recent ply is `nodes[latest]` (a main-line path): its
 * `instantMovesClock` while none of its plies up to `latest` carries a clock and a later main-line
 * ply of that side does. A side that never records a clock gets no fill, which would otherwise run
 * through the whole game.
 */
function openingFill(
    nodes: TreeNode[],
    latest: number,
    tc: TimeControl | null,
): number | undefined {
    if (tc === null || latest < 1) return undefined;
    const first = latest % 2 === 0 ? 2 : 1;
    for (let index = first; index <= latest; index += 2) {
        if (nodes[index].clock !== undefined) return undefined;
    }
    let index = 0;
    let recordsLater = false;
    for (let node = nodes[0].children[0]; node !== undefined; node = node.children[0]) {
        index += 1;
        if (index > latest && index % 2 === latest % 2 && node.clock !== undefined) {
            recordsLater = true;
            break;
        }
    }
    if (!recordsLater) return undefined;
    return instantMovesClock(
        tc,
        clockMoveNumber(nodes[first].halfMoves),
        clockMoveNumber(nodes[latest].halfMoves),
    );
}

/**
 * One side's clock at the current position. `latest` indexes `nodes` at that side's most recent
 * ply, `recorded` is the clock stored on it. Without a recorded clock: a side that has not moved
 * yet shows its starting time, which is exact. On the main line a side that has moved carries its
 * last recorded clock forward, or shows its opening fill before its first recorded one; either is
 * marked estimated. Nothing is carried into a side line, which has no clock history of its own.
 */
function sideClock({
    nodes,
    latest,
    recorded,
    timing,
    onMainLine,
}: {
    nodes: TreeNode[];
    latest: number;
    recorded: number | undefined;
    timing: SideTiming;
    onMainLine: boolean;
}): ClockInfo {
    if (recorded !== undefined) return { value: readClock(recorded, timing).left };
    const { control } = timing;
    const start = control ? control[0].seconds / 1000 : undefined;
    if (latest < 1) return { value: start };
    if (onMainLine) {
        for (let index = latest - 2; index >= 1; index -= 2) {
            const clock = nodes[index].clock;
            if (clock !== undefined)
                return { value: readClock(clock, timing).left, estimated: true };
        }
        const fill = openingFill(nodes, latest, control);
        if (fill !== undefined) return { value: fill, estimated: true };
    }
    // Unchanged from before estimates: right after the game's first ply its mover still shows the
    // starting time, unmarked, also in a game that records no clock (a game against the engine).
    return { value: latest === 1 && nodes.length === 2 ? start : undefined };
}

/**
 * The mover's time on the move into `nodes[len]` (`moveTimeSpent`). What it had left before stands
 * two plies up the path; for each side's first move (the first two plies from any start FEN,
 * whichever colour moves first) it is the control's starting time instead, and on the main line an
 * untimed previous ply in the opening reads its opening fill. A clock carried across a gap is never
 * used.
 */
function spentOnLatestMove(
    nodes: TreeNode[],
    currentClock: number | undefined,
    timing: SideTiming,
    onMainLine: boolean,
): number | undefined {
    const len = nodes.length - 1;
    if (len === 0 || currentClock === undefined) return undefined;
    const { control } = timing;
    const isFirstMove = len <= 2;
    let previous = isFirstMove && control ? control[0].seconds / 1000 : undefined;
    if (!isFirstMove) {
        const clock = nodes[len - 2].clock;
        if (clock !== undefined) previous = readClock(clock, timing).left;
        else if (onMainLine) previous = openingFill(nodes, len - 2, control);
    }
    return moveTimeSpent({
        timing,
        recorded: currentClock,
        previous,
        moveNumber: clockMoveNumber(nodes[len].halfMoves),
        isFirstMove,
    });
}
