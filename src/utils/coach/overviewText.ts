import { bytes } from "@/utils/coach/personalToolAnswer";

/** One repertoire file of the overview, for the colour it is listed under. */
export type OverviewFile = {
    line: string;
    /** `line` for an overview that must be shortened: paused chapters are counted, not named. */
    shortLine: string;
    /** The lines of its chapters or named positions. */
    chapterLines: readonly string[];
};

export type OverviewSection = { heading: string; files: readonly OverviewFile[] };

const moreFiles = (count: number) => `- ${count} more file(s) not listed here`;
const moreLines = (count: number) => `  · ${count} more line(s) of this file not shown`;

/** The bytes of `line` with its line end. */
const size = (line: string) => bytes(line) + 1;

/**
 * How many lines of each list are shown when the lists take turns, one line each, within `room`
 * bytes. A list ends at its first line without room. Each keeps room for its `more` line (what it
 * leaves out), or for its remaining lines where they take less.
 */
function shareRoom(
    lists: readonly { sizes: readonly number[]; more: (count: number) => string }[],
    room: number,
): { shown: number[]; left: number } {
    const states = lists.map(({ sizes, more }) => ({
        sizes,
        note: size(more(sizes.length)),
        rest: sizes.reduce((sum, line) => sum + line, 0),
        shown: 0,
    }));
    let left = room - states.reduce((sum, { note, rest }) => sum + Math.min(note, rest), 0);
    let open = states.filter(({ sizes }) => sizes.length > 0);
    while (open.length > 0) {
        open = open.filter((list) => {
            const line = list.sizes[list.shown];
            const kept = Math.min(list.note, list.rest);
            const cost = line + Math.min(list.note, list.rest - line) - kept;
            if (cost > left) return false;
            left -= cost;
            list.rest -= line;
            list.shown += 1;
            return list.shown < list.sizes.length;
        });
    }
    return { shown: states.map(({ shown }) => shown), left };
}

/**
 * The overview's text within `budget` bytes. When not everything fits (`cut`), the files' own
 * lines come first, both colours in turn, then the chapter lines, the files in turn; what is left
 * out is counted where it would stand.
 */
export function overviewText(
    sections: readonly OverviewSection[],
    budget: number,
): { text: string; cut: boolean } {
    const whole = sections
        .flatMap(({ heading, files }) => [
            heading,
            ...files.flatMap(({ line, chapterLines }) => [line, ...chapterLines]),
        ])
        .join("\n");
    if (bytes(whole) <= budget) return { text: whole, cut: false };

    // A file is listed only with room for its own `moreLines`.
    const noteSize = ({ chapterLines }: OverviewFile) =>
        chapterLines.length > 0 ? size(moreLines(chapterLines.length)) : 0;
    const fileShare = shareRoom(
        sections.map(({ files }) => ({
            sizes: files.map((file) => size(file.shortLine) + noteSize(file)),
            more: moreFiles,
        })),
        budget - sections.reduce((sum, { heading }) => sum + size(heading), 0),
    );
    const listed = sections.map(({ files }, index) => files.slice(0, fileShare.shown[index]));
    const lineShare = shareRoom(
        listed.flat().map(({ chapterLines }) => ({
            sizes: chapterLines.map(size),
            more: moreLines,
        })),
        fileShare.left + listed.flat().reduce((sum, file) => sum + noteSize(file), 0),
    );
    const shownLines = lineShare.shown.values();
    const lines = sections.flatMap(({ heading, files }, index) => {
        const leftOut = files.length - listed[index].length;
        return [
            heading,
            ...listed[index].flatMap(({ shortLine, chapterLines }) => {
                const shown = shownLines.next().value ?? 0;
                const more = chapterLines.length - shown;
                return [
                    shortLine,
                    ...chapterLines.slice(0, shown),
                    ...(more > 0 ? [moreLines(more)] : []),
                ];
            }),
            ...(leftOut > 0 ? [moreFiles(leftOut)] : []),
        ];
    });
    return { text: lines.join("\n"), cut: true };
}
