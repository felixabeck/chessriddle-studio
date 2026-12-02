/** One move of the line to a named position: its English SAN and the ply it completes. */
export type LineMove = { san: string; halfMoves: number };

/** The moves that tell a named position apart from the others of its name. */
export type DistinguishingLine = {
    /** The moves to show, in order; the last one is the move the name sits on. */
    moves: readonly LineMove[];
    /** True when moves between the first and the last were left out. */
    elided: boolean;
};

/** A longer distinguishing line shows only its first and its last move, unless that is ambiguous. */
const MAX_SHOWN_MOVES = 3;

/**
 * For each entry of a list of named positions, the shortest end of its line (its moves from the
 * tree's start up to the named position) that no other entry of the same name ends with, or `null`
 * when no other entry has its name. One move is enough where equal names sit on different moves
 * ("3... Nf6", "3... d3"); where they sit on the same move the line reaches back to where they part
 * ("2. d4 d5 3. exd5", "2. Nf3 d5 3. exd5"). `line` is called only for entries whose name repeats.
 */
export function distinguishingLines(
    entries: readonly { name: string; line: () => readonly LineMove[] }[],
): (DistinguishingLine | null)[] {
    const result: (DistinguishingLine | null)[] = entries.map(() => null);
    const byName = new Map<string, number[]>();
    for (const [index, { name }] of entries.entries()) {
        const group = byName.get(name);
        if (group) group.push(index);
        else byName.set(name, [index]);
    }
    for (const group of byName.values()) {
        if (group.length < 2) continue;
        const lines = group.map((index) => entries[index].line());
        const shown = lines.map(() => 0);
        const longest = lines.reduce((most, line) => Math.max(most, line.length), 0);
        // Grow every unresolved line's end by one move until no other line of the name ends the
        // same way. An end's key holds the plies, so lines of different lengths, which end on
        // different plies, already differ by their last move.
        for (let length = 1; length <= longest && shown.includes(0); length += 1) {
            const ends = lines.map((line) => (line.length >= length ? endKey(line, length) : ""));
            const counts = new Map<string, number>();
            for (const end of ends) counts.set(end, (counts.get(end) ?? 0) + 1);
            for (const [at, line] of lines.entries()) {
                if (shown[at] === 0 && line.length >= length && counts.get(ends[at]) === 1) {
                    shown[at] = length;
                }
            }
        }
        // Two entries on one path cannot occur in a tree; shown whole should it ever happen.
        for (const [at, line] of lines.entries()) {
            if (shown[at] === 0) shown[at] = line.length;
        }
        const labels = lines.map((line, at): DistinguishingLine | null => {
            if (shown[at] === 0) return null;
            const end = line.slice(line.length - shown[at]);
            return end.length > MAX_SHOWN_MOVES
                ? { moves: [end[0], end[end.length - 1]], elided: true }
                : { moves: end, elided: false };
        });
        // Leaving out the middle can make two labels equal again (they part at the same move and
        // end on the same move but differ between); those show their whole end.
        const shownKeys = new Map<string, number>();
        const keyOf = (label: DistinguishingLine) =>
            `${label.elided}|${endKey(label.moves, label.moves.length)}`;
        for (const label of labels) {
            if (label) shownKeys.set(keyOf(label), (shownKeys.get(keyOf(label)) ?? 0) + 1);
        }
        for (const [at, label] of labels.entries()) {
            const line = lines[at];
            result[group[at]] =
                label?.elided && (shownKeys.get(keyOf(label)) ?? 0) > 1
                    ? { moves: line.slice(line.length - shown[at]), elided: false }
                    : label;
        }
    }
    return result;
}

function endKey(line: readonly LineMove[], length: number): string {
    return line
        .slice(line.length - length)
        .map((move) => `${move.halfMoves}:${move.san}`)
        .join(" ");
}
