import { cutToChars, utf8ByteLength } from "./notebook";

/**
 * The parts a notes import is read in (Coach step 5a, I3): pure, so the dialog can say into how
 * many parts a text will be read before anything is sent.
 *
 * A part holds whole lines (a line is a paragraph of the document) up to `MAX_IMPORT_PART_BYTES`
 * UTF-8 bytes; a line longer than a part is cut at the end of a sentence, else at a space, else
 * between two characters, so no part is ever longer. Each part carries the last heading before
 * it (a `#` line), cut to `MAX_IMPORT_PART_HEADING_CHARS` characters.
 *
 * A tracking sheet is split by `splitSheetIntoParts`: the same parts, but cut at an empty line
 * when one is near, so a game written as a block stays whole, and with the first row of the table
 * a part goes on with.
 */

/** The bound of one part (UTF-8 bytes), the native bound of a part sent to the model. */
export const MAX_IMPORT_PART_BYTES = 12 * 1024;
/** Entries the native side takes from one part's answer (`MAX_PART_ENTRIES`, step 8, R1.1). */
export const MAX_PART_ENTRIES = 150;
/** The native bound of a part's heading (characters). */
export const MAX_IMPORT_PART_HEADING_CHARS = 300;
/** The native bound of a sheet part's column titles (characters). */
export const MAX_SHEET_COLUMNS_CHARS = 1_000;
/** The most text an import works on (UTF-8 bytes), as the native reader cuts a file. */
export const MAX_IMPORT_TEXT_BYTES = 512 * 1024;

export type ImportPart = {
    text: string;
    /** The last heading before the part, without its `#` marks; `null` when there is none. */
    heading: string | null;
    /** Tracking sheet only: the first row of the table the part goes on with. */
    columns?: string;
};

function codePointBytes(codePoint: number): number {
    if (codePoint < 0x80) return 1;
    if (codePoint < 0x800) return 2;
    if (codePoint < 0x10000) return 3;
    return 4;
}

const SENTENCE_END = new Set([".", "!", "?", "…"]);

/**
 * The length (in UTF-16 units) of the longest start of `line` within `maxBytes` that ends at a
 * sentence end, else before a space, else between two characters. Never 0 for a non-empty line
 * when `maxBytes` holds one character.
 */
function cutPoint(line: string, maxBytes: number): number {
    let bytes = 0;
    let sentenceEnd = 0;
    let space = 0;
    let index = 0;
    let previous = "";
    for (const char of line) {
        const size = codePointBytes(char.codePointAt(0) ?? 0);
        if (bytes + size > maxBytes) break;
        if (/\s/.test(char)) {
            if (SENTENCE_END.has(previous)) sentenceEnd = index;
            if (index > 0) space = index;
        }
        bytes += size;
        index += char.length;
        previous = char;
    }
    if (index >= line.length) return line.length;
    if (sentenceEnd > 0 && line.slice(0, sentenceEnd).trim() !== "") return sentenceEnd;
    if (space > 0 && line.slice(0, space).trim() !== "") return space;
    return index;
}

/** Cuts one line longer than a part into pieces of at most `maxBytes`, none empty. */
function cutLine(line: string, maxBytes: number): string[] {
    const pieces: string[] = [];
    let rest = line;
    while (utf8ByteLength(rest) > maxBytes) {
        const at = cutPoint(rest, maxBytes);
        const piece = rest.slice(0, at).trimEnd();
        // A piece of white space only is dropped: the native side refuses a blank part.
        if (piece !== "") pieces.push(piece);
        rest = rest.slice(at).trimStart();
    }
    if (rest.trim() !== "") pieces.push(rest);
    return pieces;
}

function headingOf(line: string): string | null {
    const match = /^#{1,6}\s+(.*)$/.exec(line.trim());
    if (!match) return null;
    const heading = match[1].trim();
    if (heading === "") return null;
    return cutToChars(heading, MAX_IMPORT_PART_HEADING_CHARS);
}

/** Splits `text` into parts (see the module comment). Empty or blank text has no parts. */
export function splitIntoParts(text: string, maxBytes = MAX_IMPORT_PART_BYTES): ImportPart[] {
    return split(text, maxBytes, false);
}

/** Splits a tracking sheet into parts (see the module comment). */
export function splitSheetIntoParts(text: string, maxBytes = MAX_IMPORT_PART_BYTES): ImportPart[] {
    return split(text, maxBytes, true);
}

/** How many column separators a line holds: tabs, else the `|` a Word or Markdown table has. */
function separatorsIn(line: string): number {
    const tabs = line.split("\t").length - 1;
    return tabs > 0 ? tabs : line.split("|").length - 1;
}

/**
 * The first row of the table each line goes on with, or `null`. A table lasts until the next
 * heading, or until an empty line and then two rows of another width; a row whose cell holds line
 * breaks does not end it.
 */
function tableTitles(lines: readonly string[]): (string | null)[] {
    let table: { title: string; separators: number } | null = null;
    let afterBlank = false;
    return lines.map((line, index) => {
        if (line.trim() === "") {
            afterBlank = true;
            return table?.title ?? null;
        }
        const follows = afterBlank ? separatorsIn(lines[index + 1] ?? "") : null;
        afterBlank = false;
        if (headingOf(line) !== null) {
            table = null;
            return null;
        }
        const separators = separatorsIn(line);
        const startsAnew = follows === separators && separators !== table?.separators;
        if (separators > 0 && (!table || startsAnew)) {
            table = { title: line, separators };
            return null;
        }
        return table?.title ?? null;
    });
}

function split(text: string, maxBytes: number, sheet: boolean): ImportPart[] {
    const parts: ImportPart[] = [];
    const all = text.split("\n");
    const titles = sheet ? tableTitles(all) : null;
    let lines: string[] = [];
    let bytes = 0;
    /** The place in `all` of the part's first line. */
    let start = 0;
    let partHeading: string | null = null;
    let lastHeading: string | null = null;

    const push = (partText: string, heading: string | null, line: number) => {
        const title = titles?.[line];
        parts.push({
            text: partText,
            heading,
            ...(title ? { columns: cutToChars(title.trim(), MAX_SHEET_COLUMNS_CHARS) } : {}),
        });
    };
    const flush = () => {
        const joined = lines.join("\n").trim();
        const firstText = lines.findIndex((line) => line.trim() !== "");
        if (joined !== "") push(joined, partHeading, start + firstText);
        lines = [];
        bytes = 0;
    };
    /** Ends the part, a sheet's at the last empty line of its second half when it has one. */
    const flushFull = () => {
        const blank = sheet ? lines.findLastIndex((line) => line.trim() === "") : -1;
        if (blank <= 0) return flush();
        const rest = lines.slice(blank + 1);
        const restBytes = utf8ByteLength(rest.join("\n"));
        if (rest.length === 0 || restBytes > maxBytes / 2) return flush();
        const kept = lines.slice(0, blank);
        lines = kept;
        flush();
        for (const line of kept) partHeading = headingOf(line) ?? partHeading;
        start += blank + 1;
        lines = rest;
        bytes = restBytes;
    };

    for (const [index, line] of all.entries()) {
        const size = utf8ByteLength(line);
        if (size > maxBytes) {
            flush();
            for (const piece of cutLine(line, maxBytes)) {
                push(piece, lastHeading, index);
            }
        } else {
            // What an empty line kept for the next part can be too long for this line too.
            while (lines.length > 0 && bytes + size + 1 > maxBytes) flushFull();
            if (lines.length === 0) {
                partHeading = lastHeading;
                start = index;
            }
            bytes += lines.length === 0 ? size : size + 1;
            lines.push(line);
        }
        lastHeading = headingOf(line) ?? lastHeading;
    }
    flush();
    return parts;
}
