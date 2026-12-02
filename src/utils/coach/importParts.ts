import { utf8ByteLength } from "./notebook";

/**
 * The parts a notes import is read in (Coach step 5a, I3): pure, so the dialog can say into how
 * many parts a text will be read before anything is sent.
 *
 * A part holds whole lines (a line is a paragraph of the document) up to `MAX_IMPORT_PART_BYTES`
 * UTF-8 bytes; a line longer than a part is cut at the end of a sentence, else at a space, else
 * between two characters, so no part is ever longer. Each part carries the last heading before
 * it (a `#` line), cut to `MAX_IMPORT_PART_HEADING_CHARS` characters.
 */

/** The bound of one part (UTF-8 bytes), the native bound of a part sent to the model. */
export const MAX_IMPORT_PART_BYTES = 12 * 1024;
/** Entries the native side takes from one part's answer (`MAX_PART_ENTRIES`, step 8, R1.1). */
export const MAX_PART_ENTRIES = 150;
/** The native bound of a part's heading (characters). */
export const MAX_IMPORT_PART_HEADING_CHARS = 300;
/** The most text an import works on (UTF-8 bytes), as the native reader cuts a file. */
export const MAX_IMPORT_TEXT_BYTES = 512 * 1024;

export type ImportPart = {
    text: string;
    /** The last heading before the part, without its `#` marks; `null` when there is none. */
    heading: string | null;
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
    return Array.from(heading).slice(0, MAX_IMPORT_PART_HEADING_CHARS).join("");
}

/** Splits `text` into parts (see the module comment). Empty or blank text has no parts. */
export function splitIntoParts(text: string, maxBytes = MAX_IMPORT_PART_BYTES): ImportPart[] {
    const parts: ImportPart[] = [];
    let lines: string[] = [];
    let bytes = 0;
    let partHeading: string | null = null;
    let lastHeading: string | null = null;

    const flush = () => {
        const joined = lines.join("\n").trim();
        if (joined !== "") parts.push({ text: joined, heading: partHeading });
        lines = [];
        bytes = 0;
    };

    for (const line of text.split("\n")) {
        const size = utf8ByteLength(line);
        if (size > maxBytes) {
            flush();
            for (const piece of cutLine(line, maxBytes)) {
                parts.push({ text: piece, heading: lastHeading });
            }
        } else {
            const added = lines.length === 0 ? size : size + 1;
            if (bytes + added > maxBytes) flush();
            if (lines.length === 0) partHeading = lastHeading;
            bytes += lines.length === 0 ? size : size + 1;
            lines.push(line);
        }
        lastHeading = headingOf(line) ?? lastHeading;
    }
    flush();
    return parts;
}
