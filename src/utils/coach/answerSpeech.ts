import type { PersonalSegment, SpeechChunk } from "@/bindings";
import { ENGLISH_PIECE_LETTERS, type PieceLetters } from "@/utils/moveNotation";
import { sanToWords, speechLocale, speechVocabulary, type Vocabulary } from "@/utils/moveSpeech";

/**
 * How a completed Coach answer is spoken (coach voice, O7): its segments become chunks of plain
 * text for the voice, so figurines, chips and marks never reach it as glyphs. A line's every move
 * is a chunk of its own with a marker (`<segment>:<move>`), so the chip can mark the move being
 * read. Numbers stay digits: the voice's own text rules read them in its language. Every chunk of
 * prose knows the places of the answer it says, so the answer can mark the sentence being read.
 */

/** The words a voice needs beyond the numbers, in the answer's language. */
export type AnswerSpeechWords = {
    /** Moves and pieces. */
    vocabulary: Vocabulary;
    /** The piece letters the language writes where they are not the English ones, else `null`. */
    localLetters: PieceLetters | null;
    /** For the decimal separator: a BCP 47 tag of the answer's language. */
    numberLocale: string;
    minus: string;
    plus: string;
    /** Between two evaluations: "−9.18 → −7.19". */
    then: string;
    mates: (side: "white" | "black", moves: number) => string;
    clock: (hours: number, minutes: number, seconds: number) => string;
    /** Said instead of reading the list of changes the answer applied. */
    changes: string;
    /** Said instead of reading a proposal card. */
    proposal: string;
};

/** The pauses after chunks, in milliseconds. */
export const SPEECH_PAUSES = {
    sentence: 250,
    move: 150,
    lineEnd: 400,
    bullet: 400,
    paragraph: 600,
    heading: 800,
} as const;

/** The longest chunk: short chunks start sooner and let a skip land sooner. */
const MAX_CHUNK_CHARS = 400;
/** The native side refuses more. */
export const MAX_SPEECH_CHUNKS = 2000;

/**
 * Move words for the voices of languages the website's recorded voice does not speak; the website's
 * own vocabularies are reused unchanged for the others.
 */
const COACH_VOCABULARIES: Record<string, Vocabulary> = {
    nb: {
        pieces: { K: "konge", Q: "dronning", R: "tårn", B: "løper", N: "springer", P: "bonde" },
        colors: { white: "Hvit", black: "Svart" },
        takes: "slår",
        castlesKingside: "kort rokade",
        castlesQueenside: "lang rokade",
        check: "sjakk",
        checkmate: "sjakkmatt",
        promotesTo: "forvandles til",
    },
    uk: {
        pieces: { K: "король", Q: "ферзь", R: "тура", B: "слон", N: "кінь", P: "пішак" },
        colors: { white: "Білі", black: "Чорні" },
        takes: "б'є",
        castlesKingside: "коротка рокіровка",
        castlesQueenside: "довга рокіровка",
        check: "шах",
        checkmate: "мат",
        promotesTo: "перетворення на",
    },
    zh: {
        pieces: { K: "王", Q: "后", R: "车", B: "象", N: "马", P: "兵" },
        colors: { white: "白方", black: "黑方" },
        takes: "吃",
        castlesKingside: "短易位",
        castlesQueenside: "长易位",
        check: "将军",
        checkmate: "将杀",
        promotesTo: "升变为",
    },
};

/** The move words for a language (ISO 639-1), or `null` when there are none. */
export function moveVocabulary(language: string): Vocabulary | null {
    const code = language.split("-")[0].toLowerCase();
    const recorded = speechLocale(code);
    if (recorded) return speechVocabulary(recorded);
    return COACH_VOCABULARIES[code] ?? null;
}

const FIGURINES: Record<string, string> = {
    "♔": "K",
    "♚": "K",
    "♕": "Q",
    "♛": "Q",
    "♖": "R",
    "♜": "R",
    "♗": "B",
    "♝": "B",
    "♘": "N",
    "♞": "N",
    "♙": "",
    "♟": "",
};

const SAN_BODY = String.raw`(?:O-O-O|O-O|0-0-0|0-0|[a-h]x[a-h][1-8](?:=?[QRBN])?|[a-h][1-8](?:=?[QRBN])?)`;

/** A move number, "30." or "30...", before a move. */
const MOVE_NUMBER = String.raw`(?:(\d{1,3})(\.\.\.|…|\.)\s?)?`;

function sanPattern(localLetters: PieceLetters | null): RegExp {
    // A local letter that is also an English piece letter (French R, the king) reads as the English
    // piece: the Coach writes English SAN unless told otherwise.
    const local = localLetters
        ? Object.values(localLetters).filter(
              (letter) => /^[A-Z]$/.test(letter) && !"KQRBN".includes(letter),
          )
        : [];
    const letters = `KQRBN${local.join("")}`;
    const piece = String.raw`[${letters}][a-h]?[1-8]?x?[a-h][1-8]`;
    return new RegExp(
        String.raw`(?<![\p{L}\p{N}])${MOVE_NUMBER}((?:${piece}|${SAN_BODY})[+#]?)(?![\p{L}\p{N}])`,
        "gu",
    );
}

/** The English letter for a local piece letter, as `pieceLetters` maps them. */
function englishLetter(letter: string, localLetters: PieceLetters | null): string {
    if ("KQRBN".includes(letter) || !localLetters) return letter;
    const entry = Object.entries(localLetters).find(([, local]) => local === letter);
    return entry ? entry[0] : letter;
}

/** "30." / "30..." and a move, as the voice says them. */
function numberedMove(
    number: string | undefined,
    dots: string | undefined,
    san: string,
    words: AnswerSpeechWords,
): string {
    const move = sanToWords(san, words.vocabulary);
    if (!number) return move;
    return dots === "."
        ? `${number}, ${move}`
        : `${number}, ${words.vocabulary.colors.black}, ${move}`;
}

function formatNumber(value: number, words: AnswerSpeechWords): string {
    return new Intl.NumberFormat(words.numberLocale, {
        maximumFractionDigits: 1,
        minimumFractionDigits: Number.isInteger(value) ? 0 : 1,
        useGrouping: false,
    }).format(value);
}

/**
 * One line of prose as the voice should hear it: emphasis and links read as text, figurines and
 * SAN as words, mate scores with their side, evaluations rounded to one decimal with the language's
 * separator, clock times in hours, minutes and seconds, arrows as "then".
 */
export function speakableProse(text: string, words: AnswerSpeechWords): string {
    let spoken = text
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/\*([^*\s][^*]*)\*/g, "$1")
        .replace(/`([^`]*)`/g, "$1")
        .replace(/[♔♕♖♗♘♙♚♛♜♝♞♟]/gu, (glyph) => FIGURINES[glyph] ?? "");
    spoken = spoken.replace(
        /(?<![\p{L}\p{N}:])(\d{1,2}):([0-5]\d)(?::([0-5]\d))?(?![\p{L}\p{N}:])/gu,
        (_, first: string, second: string, third: string | undefined) =>
            third === undefined
                ? words.clock(0, Number(first), Number(second))
                : words.clock(Number(first), Number(second), Number(third)),
    );
    spoken = spoken.replace(
        /(?<![\p{L}\p{N}])(?:#|M)([+\-−]?)(\d{1,3})(?![\p{L}\p{N}])/gu,
        (_, sign: string, moves: string) =>
            words.mates(sign === "-" || sign === "−" ? "black" : "white", Number(moves)),
    );
    spoken = spoken.replace(
        sanPattern(words.localLetters),
        (_, number: string | undefined, dots: string | undefined, san: string) => {
            const english = san.replace(/^[A-Z]/, (letter) =>
                englishLetter(letter, words.localLetters),
            );
            // Castling written with zeros reads as castling.
            const castling = english.replace(/^0-0(-0)?/, (zeros) => zeros.replaceAll("0", "O"));
            return numberedMove(number, dots, castling, words);
        },
    );
    spoken = spoken.replace(
        /(^|[\s([:=/])([+\-−±]?)(\d+(?:\.\d+|,\d{1,2})?)(?![\p{L}\p{N}.,:]\d|[\p{L}])/gu,
        (whole, before: string, sign: string, digits: string) => {
            const decimal = /[.,]/.test(digits);
            if (!sign && !decimal) return whole;
            const value = Number(digits.replace(",", "."));
            const number = formatNumber(Math.round(value * 10) / 10, words);
            const signWord =
                sign === "-" || sign === "−"
                    ? `${words.minus} `
                    : sign === "+"
                      ? `${words.plus} `
                      : "";
            return `${before}${signWord}${number}`;
        },
    );
    return spoken
        .replace(/\s*(?:→|->|⇒)\s*/g, `, ${words.then} `)
        .replace(/\s*[—–]\s*/g, ", ")
        .replace(/^(\d{1,3})\.\s+/, "$1, ")
        .replace(/\s+/g, " ")
        .trim();
}

/** Splits a passage into sentences, and long sentences at commas or spaces. */
function sentences(text: string): string[] {
    const parts = text.split(/(?<=[.!?…。！？])\s+/u).filter((part) => part.trim().length > 0);
    return parts.flatMap((part) => {
        const pieces: string[] = [];
        let rest = part;
        while (rest.length > MAX_CHUNK_CHARS) {
            const window = rest.slice(0, MAX_CHUNK_CHARS);
            const cut = Math.max(window.lastIndexOf(", "), window.lastIndexOf(" "));
            const at = cut > MAX_CHUNK_CHARS / 2 ? cut + 1 : MAX_CHUNK_CHARS;
            pieces.push(rest.slice(0, at).trim());
            rest = rest.slice(at);
        }
        if (rest.trim()) pieces.push(rest.trim());
        return pieces;
    });
}

const HEADING = /^#{1,3} (.*)$/;
const BULLET = /^\s*[-*•] (.*)$/;

/** A place of an answer: part of a text segment, or a whole link or move (`text` is `null`). */
export type SpokenRange = { segment: number; text: { start: number; end: number } | null };

/** A chunk and the places of the answer it says; none for a line's move and for the extras. */
export type AnswerSpeechChunk = SpeechChunk & { source: readonly SpokenRange[] };

/** A stretch of a line as written: from `segment`, at `offset` of its text or a whole link. */
type LinePiece = { segment: number; text: string; offset: number | null };

/** Spoken text without what differs between a passage and its beginning: spaces and marks. */
const comparable = (spoken: string) => spoken.replace(/[\s*`]+/g, "");

/**
 * Where each of a line's spoken `parts` ends in the line as `written`. The spoken text is another
 * one (moves and numbers become words), so an end is the space up to which the line reads as the
 * parts so far. `null` where there is none: such a part shares its place with the next.
 */
function partEnds(
    written: string,
    parts: readonly string[],
    words: AnswerSpeechWords,
): (number | null)[] {
    const ends: (number | null)[] = parts.map(() => null);
    let spoken = "";
    const targets = parts.map((part) => (spoken += comparable(part)));
    let at = 0;
    for (const { index } of written.matchAll(/\s+/g)) {
        if (at >= parts.length - 1) break;
        const beginning = comparable(speakableProse(written.slice(0, index), words));
        while (at < parts.length - 1 && beginning.length > targets[at].length) at += 1;
        if (at < parts.length - 1 && beginning === targets[at]) {
            ends[at] = index;
            at += 1;
        }
    }
    ends[parts.length - 1] = written.length;
    return ends;
}

/** The places of the answer that `written.slice(start, end)` of a line made of `pieces` shows. */
function rangesOf(pieces: readonly LinePiece[], start: number, end: number): SpokenRange[] {
    const ranges: SpokenRange[] = [];
    let at = 0;
    for (const { segment, text, offset } of pieces) {
        const from = Math.max(start - at, 0);
        const to = Math.min(end - at, text.length);
        if (from < to) {
            ranges.push({
                segment,
                text: offset === null ? null : { start: offset + from, end: offset + to },
            });
        }
        at += text.length;
    }
    return ranges;
}

/** The places each of a line's spoken `parts` stands at. */
function partSources(
    pieces: readonly LinePiece[],
    parts: readonly string[],
    words: AnswerSpeechWords,
): SpokenRange[][] {
    const written = pieces.map((piece) => piece.text).join("");
    const ends = partEnds(written, parts, words);
    let start = 0;
    return ends.map((end, index) => {
        const until = end ?? ends.slice(index).find((later) => later !== null) ?? written.length;
        const shown = written.slice(start, until);
        const from = start + (shown.length - shown.trimStart().length);
        const ranges = rangesOf(pieces, from, start + shown.trimEnd().length);
        if (end !== null) start = end;
        return ranges;
    });
}

/** What an answer has besides its segments, read as one sentence each. */
export type AnswerExtras = { changes: boolean; proposal: boolean };

/**
 * The chunks a voice reads for an answer. `fen` is the position the question was asked at (a line
 * without its own start begins there); `linkLabel` names a game, puzzle or repertoire link as the
 * answer shows it.
 */
export function answerSpeechChunks(
    segments: readonly PersonalSegment[],
    fen: string,
    words: AnswerSpeechWords,
    linkLabel: (
        segment: Extract<PersonalSegment, { type: "game" | "puzzle" | "repertoire" }>,
    ) => string,
    extras: AnswerExtras,
    halfMovesAt: (fen: string) => number,
): AnswerSpeechChunk[] {
    const chunks: AnswerSpeechChunk[] = [];
    let paragraph = 0;
    let paragraphUsed = false;
    let line: LinePiece[] = [];

    const push = (
        text: string,
        pauseAfterMs: number,
        { marker = null, source = [] }: { marker?: string | null; source?: SpokenRange[] } = {},
    ) => {
        if (!text.trim()) return;
        chunks.push({ text: text.trim(), pauseAfterMs, paragraph, marker, source });
        paragraphUsed = true;
    };
    const newParagraph = () => {
        if (paragraphUsed) paragraph += 1;
        paragraphUsed = false;
    };
    /** Speaks the line so far; `pause` follows its last sentence. */
    const flush = (pause: number) => {
        const pieces = line;
        line = [];
        const parts = sentences(speakableProse(pieces.map((piece) => piece.text).join(""), words));
        const sources = partSources(pieces, parts, words);
        parts.forEach((part, index) =>
            push(part, index === parts.length - 1 ? pause : SPEECH_PAUSES.sentence, {
                source: sources[index],
            }),
        );
    };

    segments.forEach((segment, segmentIndex) => {
        switch (segment.type) {
            case "text": {
                // A text starts a line when it is the first segment or follows a text that ended
                // its line; otherwise its first line continues a chip's or a link's line.
                const previous = segments[segmentIndex - 1];
                const startsLine =
                    segmentIndex === 0 ||
                    (previous?.type === "text" && previous.text.endsWith("\n"));
                let lineOffset = 0;
                segment.text.split("\n").forEach((written, lineIndex) => {
                    const offset = lineOffset;
                    lineOffset += written.length + 1;
                    /** The end of the line from `text` on, without the mark before it. */
                    const take = (text: string) =>
                        line.push({
                            segment: segmentIndex,
                            text,
                            offset: offset + written.length - text.length,
                        });
                    if (lineIndex > 0) {
                        if (written.trim() === "") {
                            flush(SPEECH_PAUSES.paragraph);
                            newParagraph();
                            return;
                        }
                        flush(SPEECH_PAUSES.sentence);
                    }
                    const lineStart = lineIndex > 0 || startsLine;
                    const heading = lineStart ? HEADING.exec(written) : null;
                    if (heading) {
                        newParagraph();
                        take(heading[1]);
                        flush(SPEECH_PAUSES.heading);
                        return;
                    }
                    const bullet = lineStart ? BULLET.exec(written) : null;
                    if (bullet) {
                        take(bullet[1]);
                        flush(SPEECH_PAUSES.bullet);
                        return;
                    }
                    take(written);
                });
                break;
            }
            case "line": {
                flush(SPEECH_PAUSES.sentence);
                // Skipping a paragraph skips the rest of a line, and lands after it.
                newParagraph();
                const start = halfMovesAt(segment.startFen ?? fen);
                segment.san.forEach((san, index) => {
                    const total = start + index + 1;
                    const white = total % 2 === 1;
                    const number = String(Math.ceil(total / 2));
                    const numbered = index === 0 || white;
                    push(
                        numbered
                            ? numberedMove(number, white ? "." : "...", san, words)
                            : sanToWords(san, words.vocabulary),
                        index === segment.san.length - 1
                            ? SPEECH_PAUSES.lineEnd
                            : SPEECH_PAUSES.move,
                        { marker: `${segmentIndex}:${index}` },
                    );
                });
                newParagraph();
                break;
            }
            case "gameMove": {
                const white = segment.halfMoves % 2 === 1;
                line.push({
                    segment: segmentIndex,
                    text: ` ${numberedMove(String(Math.ceil(segment.halfMoves / 2)), white ? "." : "...", segment.san, words)} `,
                    offset: null,
                });
                break;
            }
            case "game":
            case "puzzle":
            case "repertoire":
                line.push({
                    segment: segmentIndex,
                    text: ` ${linkLabel(segment)} `,
                    offset: null,
                });
                break;
        }
    });
    flush(SPEECH_PAUSES.paragraph);
    if (extras.changes || extras.proposal) newParagraph();
    if (extras.changes) push(words.changes, SPEECH_PAUSES.sentence);
    if (extras.proposal) push(words.proposal, SPEECH_PAUSES.sentence);
    return chunks.slice(0, MAX_SPEECH_CHUNKS);
}

/** The local piece letters of a language when they differ from the English ones, else `null`. */
export function differingLetters(letters: PieceLetters): PieceLetters | null {
    return (Object.keys(ENGLISH_PIECE_LETTERS) as (keyof PieceLetters)[]).every(
        (piece) => letters[piece] === ENGLISH_PIECE_LETTERS[piece],
    )
        ? null
        : letters;
}
