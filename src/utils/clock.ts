import type { Chess } from "chessops";
import type { TFunction } from "i18next";
import { type GameHeaders, treeIterator, type TreeNode } from "./treeReducer";

export const MAX_CLOCK_SECONDS = 36_000;

export type TimeControlField = {
    seconds: number;
    increment?: number;
    moves?: number;
};

export type TimeControl = TimeControlField[];

export type ClockInputParseResult =
    | { kind: "empty" }
    | { kind: "valid"; seconds: number }
    | { kind: "invalid" };

type ClockInfo = {
    /** Remaining time in seconds. */
    value: number | undefined;
    /**
     * Seconds the side that just moved spent on the move into the current position: its previous
     * clock plus the increment (and any completed-period bonus) minus its clock now. Set only for
     * that side, only when both clocks are known, and never negative.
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
const TIME_CONTROL_FIELD_PATTERN = /^(?:(\d{1,6})\/)?(\d{1,8})(?:\+(\d{1,6}))?$/;
const MAX_TIME_CONTROL_MOVES = 500;
/**
 * A period's base time may run to a year: Chess.com writes its daily games as `1/<seconds per
 * move>`, up to `1/1209600` (14 days), and correspondence controls run longer still.
 */
const MAX_TIME_CONTROL_PERIOD_SECONDS = 31_536_000;
/** An increment above a day is not a clock any site writes. */
const MAX_TIME_CONTROL_INCREMENT_SECONDS = 86_400;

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

/**
 * Parses a PGN `TimeControl` tag strictly. Every `:`-separated period must match
 * `[moves/]seconds[+increment]` within range; any invalid period invalidates the whole control.
 */
export function parseTimeControl(timeControl: string): TimeControl | null {
    const fields = timeControl.split(":");
    const timeControlFields: TimeControl = [];
    for (const field of fields) {
        const matched = field.match(TIME_CONTROL_FIELD_PATTERN);
        if (!matched) return null;

        let moves: number | undefined;
        if (matched[1] !== undefined) {
            moves = Number(matched[1]);
            if (!Number.isInteger(moves) || moves < 1 || moves > MAX_TIME_CONTROL_MOVES) {
                return null;
            }
        }

        const seconds = Number(matched[2]);
        if (
            !Number.isInteger(seconds) ||
            seconds < 0 ||
            seconds > MAX_TIME_CONTROL_PERIOD_SECONDS
        ) {
            return null;
        }

        let increment: number | undefined;
        if (matched[3] !== undefined) {
            increment = Number(matched[3]);
            if (
                !Number.isInteger(increment) ||
                increment < 0 ||
                increment > MAX_TIME_CONTROL_INCREMENT_SECONDS
            ) {
                return null;
            }
        }

        if (seconds < 1 && (increment ?? 0) < 1) return null;

        const timeControlField: TimeControlField = {
            seconds: seconds * 1000,
        };
        if (increment !== undefined) {
            timeControlField.increment = increment * 1000;
        }
        if (moves !== undefined) {
            timeControlField.moves = moves;
        }
        timeControlFields.push(timeControlField);
    }
    return timeControlFields.length > 0 ? timeControlFields : null;
}

type TimeControlHeaders = Pick<
    GameHeaders,
    "time_control" | "white_time_control" | "black_time_control"
>;

/** The time control tag that applies to one side: its own tag if it parses, else the shared tag. */
export function resolveTimeControlTag(
    headers: TimeControlHeaders,
    side: "white" | "black",
): string | null | undefined {
    const sideTag = side === "white" ? headers.white_time_control : headers.black_time_control;
    return sideTag && parseTimeControl(sideTag) ? sideTag : headers.time_control;
}

/** PGN's `TimeControl` value for a side that plays without a clock. */
export const NO_TIME_CONTROL_TAG = "-";

/** Resolves the parsed time control for one side: side-specific tag if valid, else shared tag. */
export function resolveTimeControl(
    headers: TimeControlHeaders,
    side: "white" | "black",
): TimeControl | null {
    const tag = resolveTimeControlTag(headers, side);
    return tag ? parseTimeControl(tag) : null;
}

/** True when any node in the tree (main line or variation) carries a clock value. */
export function hasTreeClock(root: TreeNode): boolean {
    for (const { node } of treeIterator(root)) {
        if (node.clock !== undefined) return true;
    }
    return false;
}

/** Whole seconds as "45 s", "3 min" or "3 min 20 s". */
export function formatDuration(seconds: number, t: TFunction): string {
    if (seconds < 60) return t("Common.SecondsShort", { value: seconds });
    const minutes = Math.floor(seconds / 60);
    const remainingSeconds = seconds % 60;
    const minutesText = t("TimeControl.MinutesShort", { minutes });
    if (remainingSeconds === 0) return minutesText;
    return `${minutesText} ${t("Common.SecondsShort", { value: remainingSeconds })}`;
}

function formatPeriodBase(field: TimeControlField, index: number, t: TFunction): string {
    const time = formatDuration(field.seconds / 1000, t);
    if (index === 0) {
        return field.moves !== undefined
            ? t("TimeControl.MovesInTime", { count: field.moves, time })
            : time;
    }
    return field.moves !== undefined
        ? t("TimeControl.ThenMovesInTime", { count: field.moves, time })
        : t("TimeControl.ThenTime", { time });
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

/** Formats a parsed or raw PGN time-control tag in plain localized words; unparseable tags stay raw. */
export function formatTimeControl(timeControl: string | TimeControl, t: TFunction): string {
    const fields = typeof timeControl === "string" ? parseTimeControl(timeControl) : timeControl;
    if (!fields || fields.length === 0) {
        return typeof timeControl === "string" ? timeControl : "";
    }

    const increments = fields.map((field) => (field.increment ?? 0) / 1000);
    const allSameIncrement = increments.every((inc) => inc === increments[0]);

    if (fields.length > 1 && allSameIncrement) {
        const periods = fields.map((field, index) => formatPeriodBase(field, index, t)).join(", ");
        if (increments[0] > 0) {
            return t("TimeControl.PeriodsWithIncrement", {
                periods,
                increment: t("Common.SecondsShort", { value: increments[0] }),
            });
        }
        return periods;
    }

    return fields
        .map((field, index) => {
            const base = formatPeriodBase(field, index, t);
            const inc = increments[index];
            return inc > 0
                ? t("TimeControl.WithIncrement", {
                      base,
                      increment: t("Common.SecondsShort", { value: inc }),
                  })
                : base;
        })
        .join(", ");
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
    const whiteTc = resolveTimeControl(headers, "white");
    const blackTc = resolveTimeControl(headers, "black");

    if (pos?.turn === undefined) {
        // Without a readable position only the starting time up to ply 1, or a live clock, shows.
        const start = (tc: TimeControl | null, liveMs: number | undefined) => ({
            value:
                liveMs !== undefined
                    ? liveMs / 1000
                    : position.length <= 1 && tc
                      ? tc[0].seconds / 1000
                      : undefined,
        });
        return { white: start(whiteTc, whiteTime), black: start(blackTc, blackTime) };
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
    const movedTc = pos.turn === "white" ? blackTc : whiteTc;
    const moved = sideClock({
        nodes,
        latest: len,
        recorded: currentClock,
        tc: movedTc,
        onMainLine,
    });
    const toMove = sideClock({
        nodes,
        latest: len - 1,
        // At the start position both sides read the root's clock, as the moved side does.
        recorded: nodes[Math.max(len - 1, 0)].clock,
        tc: pos.turn === "white" ? whiteTc : blackTc,
        onMainLine,
    });
    const spent = moveTimeSpent({ nodes, currentClock, tc: movedTc, onMainLine });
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
    tc,
    onMainLine,
}: {
    nodes: TreeNode[];
    latest: number;
    recorded: number | undefined;
    tc: TimeControl | null;
    onMainLine: boolean;
}): ClockInfo {
    if (recorded !== undefined) return { value: recorded };
    const start = tc ? tc[0].seconds / 1000 : undefined;
    if (latest < 1) return { value: start };
    if (onMainLine) {
        for (let index = latest - 2; index >= 1; index -= 2) {
            const clock = nodes[index].clock;
            if (clock !== undefined) return { value: clock, estimated: true };
        }
        const fill = openingFill(nodes, latest, tc);
        if (fill !== undefined) return { value: fill, estimated: true };
    }
    // Unchanged from before estimates: right after the game's first ply its mover still shows the
    // starting time, unmarked, also in a game that records no clock (a game against the engine).
    return { value: latest === 1 && nodes.length === 2 ? start : undefined };
}

/**
 * The mover's time on the move into `nodes[len]`. Its previous clock sits two plies up the path; for
 * each side's first move (the first two plies from any start FEN, whichever colour moves first) it is
 * the control's starting time instead, and on the main line an untimed previous ply in the opening
 * reads its opening fill. A previous clock carried across a gap is never used.
 */
function moveTimeSpent({
    nodes,
    currentClock,
    tc,
    onMainLine,
}: {
    nodes: TreeNode[];
    currentClock: number | undefined;
    tc: TimeControl | null;
    onMainLine: boolean;
}): number | undefined {
    const len = nodes.length - 1;
    if (len === 0 || currentClock === undefined) return undefined;
    const previous =
        len > 2
            ? (nodes[len - 2].clock ?? (onMainLine ? openingFill(nodes, len - 2, tc) : undefined))
            : tc
              ? tc[0].seconds / 1000
              : undefined;
    if (previous === undefined) return undefined;

    const spent =
        previous + clockGainOnMove(tc, clockMoveNumber(nodes[len].halfMoves)) - currentClock;
    // Clocks carry tenths; round away floating-point residue such as 1.0999999. Adding 0 turns a
    // -0 from a live clock's sub-tenth rounding into 0, which would otherwise print as "-0.0".
    const rounded = Math.round(spent * 10) / 10 + 0;
    return rounded >= 0 ? rounded : undefined;
}
