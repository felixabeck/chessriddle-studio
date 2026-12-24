import type { Color } from "chessops";
import {
    type ClockHeaders,
    clockMoveNumber,
    formatClockInput,
    periodBonusOnMove,
    resolveTimeControl,
    timePerMove,
} from "@/utils/clock";
import { formatMoveNumber } from "@/utils/format";
import { getMoveTimeUsage, type MoveTimeEntry } from "@/utils/gameReview";
import type { TimeControl } from "@/utils/timeControl";
import type { TreeNode } from "@/utils/treeReducer";

/** The bound of the clock times of a game; the native side refuses a larger text at the board. */
export const MAX_CLOCK_TIMES_BYTES = 4 * 1024;

/** The periods of a time control the head describes; longer controls are cut with a remark. */
const MAX_DESCRIBED_PERIODS = 4;

const LEGEND =
    "After each move: time left/time spent on it. +time = added on that move by the time control; - = no reading; ? = time spent not known; ~ = estimated: before a side's first reading its moves count as played at once, so a ~ time spent can cover those moves too.";
const LEFT_OUT = "The clock times were left out to keep this short.";

const encoder = new TextEncoder();
const bytes = (text: string) => encoder.encode(text).length;

function perMove(increment: number | undefined): string {
    return increment ? `+${formatClockInput(increment / 1000)} per move` : "nothing added per move";
}

/**
 * A side's time control as `clockGainOnMove` counts it: the starting time, what each move adds,
 * and the time added at the end of each period with the move it comes on; or the time every single
 * move has.
 */
function describeControl(control: TimeControl | null): string {
    if (!control) return "not known, so a time spent leaves out any time added";
    const period = timePerMove(control);
    if (period) {
        return `${formatClockInput(period.seconds / 1000)} for each move, starting anew on every move`;
    }
    const parts = [
        `${formatClockInput(control[0].seconds / 1000)} at the start`,
        perMove(control[0].increment),
    ];
    let lastMove = 0;
    for (const [index, period] of control.entries()) {
        if (period.moves === undefined) break;
        lastMove += period.moves;
        const next = control[index + 1];
        if (!next) {
            parts.push(`what is added after move ${lastMove} is not known`);
            break;
        }
        if (index + 1 === MAX_DESCRIBED_PERIODS) {
            parts.push("more periods follow");
            break;
        }
        parts.push(`+${formatClockInput(next.seconds / 1000)} on move ${lastMove}`);
        if ((next.increment ?? 0) !== (period.increment ?? 0)) {
            parts.push(`then ${perMove(next.increment)}`);
        }
    }
    return parts.join(", ");
}

function controlLine(controls: Record<Color, TimeControl | null>): string {
    const white = describeControl(controls.white);
    const black = describeControl(controls.black);
    return white === black
        ? `Time control: ${white}.`
        : `Time control: White ${white}; Black ${black}.`;
}

/** `Nf3 1:02:10/3:20`, with the time a completed period added. */
function moveText(
    move: MoveTimeEntry,
    previous: MoveTimeEntry | undefined,
    control: TimeControl | null,
): string {
    const bonus = periodBonusOnMove(control, clockMoveNumber(move.halfMoves));
    const added = bonus > 0 ? ` +${formatClockInput(bonus)}` : "";
    if (move.clock === null) return `${move.san} -${added}`;
    const left = formatClockInput(move.clock);
    if (move.estimated) return `${move.san} ~${left}/?${added}`;
    // The first reading after estimated ones also holds what those moves really took.
    const mark = previous?.estimated ? "~" : "";
    const spent = move.spent === null ? "?" : `${mark}${formatClockInput(Math.round(move.spent))}`;
    return `${move.san} ${left}/${spent}${added}`;
}

/** One line of the block: a move number with the moves of both sides. */
type Row = { text: string; longest: number };

/**
 * The clock times of a game's main line as the Coach reads them, at the board and in a game sheet
 * alike: the time control as Studio counts it, then the time left and the time spent per move
 * (`getMoveTimeUsage`). Within `maxBytes`; when it does not fit, the moves with the longest
 * thinking times are kept and a line says how many were left out; without room for any, one line
 * says that the times are missing. `null` for a game without a single recorded clock, or when not
 * even that line fits.
 */
export function gameClockTimes(
    root: TreeNode,
    headers: ClockHeaders,
    maxBytes: number = MAX_CLOCK_TIMES_BYTES,
): string | null {
    const { moves } = getMoveTimeUsage(root, headers);
    if (!moves.some((move) => move.clock !== null && !move.estimated)) return null;

    const controls = {
        white: resolveTimeControl(headers, "white", root),
        black: resolveTimeControl(headers, "black", root),
    };
    const rows: Row[] = [];
    moves.forEach((move, index) => {
        // The sides alternate, so the side's previous move is two plies back.
        const text = moveText(move, moves[index - 2], controls[move.color]);
        const longest = move.estimated ? -1 : (move.spent ?? -1);
        const row = rows.at(-1);
        if (move.color === "black" && row) {
            row.text += ` ${text}`;
            row.longest = Math.max(row.longest, longest);
        } else {
            rows.push({ text: `${formatMoveNumber(move.halfMoves)} ${text}`, longest });
        }
    });

    const head = [controlLine(controls), LEGEND];
    const whole = [...head, ...rows.map((row) => row.text)].join("\n");
    if (bytes(whole) <= maxBytes) return whole;

    const shortened = (leftOut: number) =>
        `Shortened: ${leftOut} of ${rows.length} move numbers, those with the shortest thinking times, were left out.`;
    // The remark for all rows is the longest one, so the kept rows always fit beside it.
    let room = maxBytes - bytes([...head, shortened(rows.length)].join("\n"));
    const kept = new Set<Row>();
    for (const row of [...rows].sort((a, b) => b.longest - a.longest)) {
        room -= bytes(`\n${row.text}`);
        if (room < 0) break;
        kept.add(row);
    }
    if (kept.size === 0) return bytes(LEFT_OUT) <= maxBytes ? LEFT_OUT : null;
    return [
        ...head,
        shortened(rows.length - kept.size),
        ...rows.filter((row) => kept.has(row)).map((row) => row.text),
    ].join("\n");
}
