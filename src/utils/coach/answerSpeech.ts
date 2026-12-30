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

const languageCode = (tag: string) => tag.split("-")[0].toLowerCase();

/** The move words for a language (ISO 639-1), or `null` when there are none. */
export function moveVocabulary(language: string): Vocabulary | null {
    const code = languageCode(language);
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

/** Stands in a line for a link or move, whose own words the rules for prose must not touch. */
const INSERT = "\uFFFC";

/** The abbreviations with a full stop that a sentence goes on after, besides single letters. */
const ABBREVIATIONS: Record<string, readonly string[]> = {
    en: ["dr", "mr", "mrs", "ms", "prof", "st", "vs", "approx"],
    de: ["dr", "prof", "nr", "ca", "bzw", "ggf", "evtl", "vgl", "inkl", "st", "hr", "fr"],
    es: ["dr", "dra", "sr", "sra", "prof", "aprox", "ej", "núm", "vs"],
    fr: ["dr", "prof", "env", "vs"],
    it: ["dr", "dott", "prof", "sig", "ca", "vs"],
    nl: ["dr", "prof", "dhr", "mevr", "ca", "bijv", "nr", "vs"],
    nb: ["dr", "prof", "ca", "eks", "nr", "kl", "vs"],
    pl: ["dr", "np", "nr", "godz", "prof", "vs"],
    pt: ["dr", "dra", "sr", "sra", "prof", "aprox", "núm", "vs"],
    ru: ["см", "напр", "проф"],
    tr: ["dr", "prof", "örn", "vs"],
    uk: ["див", "напр", "проф"],
};

/** What makes "18:30" a time of day: a word before it, a word after it, and "from … to". */
const TIME_WORDS: Record<string, { before?: string; after?: string; to: string }> = {
    en: { before: "at", after: String.raw`[ap]\.?m\b|o['’]clock`, to: "to|and|until" },
    de: { before: "um", after: "uhr", to: "bis|und" },
    es: { before: "las?", after: "h|horas", to: "a las|y las|a|y" },
    fr: { before: String.raw`à|de(?=\s\d\d?:\d\d\sà)`, after: "h|heures", to: "à|et" },
    it: { before: "d?alle|ore", to: "alle|e" },
    nl: { before: "om", after: "uur", to: "tot|en" },
    nb: { before: String.raw`kl\.?|klokken`, to: "til|og" },
    pl: { before: String.raw`o|godz\.|godzinie`, to: "do|i" },
    pt: { before: "às|das", after: "h|horas", to: "às|e|a" },
    ru: { before: "в", to: "до|и" },
    tr: { before: "saat", to: "ile|ve" },
    uk: { before: "о|об", to: "до|і|та" },
    zh: { before: "在|上午|下午|晚上", to: "到|至" },
};

/** "21.12." */
const DAY_AND_MONTH = String.raw`(?:0?[1-9]|[12]\d|3[01])\.(?:0?[1-9]|1[0-2])\.`;

/**
 * Times of day, alone or as a range. With a dot ("9.30 Uhr") only a word after them tells them from
 * an evaluation: "um 0.35 besser".
 */
function timeOfDay(language: string): string {
    const known: { before?: string; after?: string; to: string } | undefined = TIME_WORDS[language];
    // Without a language's words nothing is a time of day.
    if (!known) return "(?!)";
    const { before, after, to } = known;
    const clock = String.raw`\d{1,2}:[0-5]\d`;
    const range = (time: string) => String.raw`${time}(?:\s?(?:[-–]|${to})\s?${time})*`;
    const forms = [
        // Chinese has no space before the word.
        before && String.raw`(?<=(?<!(?!\p{Script=Han})\p{L})(?:${before})\s?)${range(clock)}`,
        after && String.raw`${range(String.raw`\d{1,2}[:.][0-5]\d`)}\s?(?:${after})(?!\p{L})`,
    ].filter(Boolean);
    return String.raw`(?<![\p{N}.,:])(?:${forms.join("|")})(?![\p{N}:])`;
}

/** The mark a language groups thousands with. */
function thousandsMark(words: AnswerSpeechWords): string | undefined {
    return new Intl.NumberFormat(words.numberLocale)
        .formatToParts(1_234_567)
        .find((part) => part.type === "group")?.value;
}

/** "Dezember" and the others, as a date with a day has them. */
function monthNames(words: AnswerSpeechWords): string[] {
    const format = new Intl.DateTimeFormat(words.numberLocale, {
        day: "numeric",
        month: "long",
        timeZone: "UTC",
    });
    return Array.from(
        { length: 12 },
        (_, month) =>
            format.formatToParts(Date.UTC(2026, month, 1)).find((part) => part.type === "month")
                ?.value ?? "",
    ).filter(Boolean);
}

/**
 * What a run of digits, dots and commas is worth, or `null` where it is not one number: a date, a
 * version. A single mark before three digits groups thousands where the language groups with it.
 */
function numberValue(digits: string, thousands: string | undefined): number | null {
    const marks = digits.match(/[.,]/g) ?? [];
    const [first, last] = [marks[0], marks[marks.length - 1]];
    if (!first) return Number(digits);
    const grouped = /^[1-9]\d{0,2}(?:([.,])\d{3})(?:\1\d{3})*(?:(?!\1)[.,]\d+)?$/.test(digits);
    if (grouped && (marks.length > 1 || first === thousands)) {
        return first === last
            ? Number(digits.replaceAll(first, ""))
            : Number(digits.replaceAll(first, "").replace(last, "."));
    }
    // A number has no zero in front ("03.04" is a day), except the one before its mark.
    if (marks.length > 1 || /^0\d/.test(digits)) return null;
    return Number(digits.replace(first, "."));
}

/** What a line says, with the offset in the line as written that each character comes from. */
type Spoken = { text: string; origins: readonly number[] };

const asWritten = (text: string): Spoken => ({
    text,
    origins: Array.from({ length: text.length }, (_, index) => index),
});

const part = ({ text, origins }: Spoken, start: number, end: number): Spoken => ({
    text: text.slice(start, end),
    origins: origins.slice(start, end),
});

function joined(parts: readonly Spoken[]): Spoken {
    return {
        text: parts.map(({ text }) => text).join(""),
        origins: parts.flatMap(({ origins }) => origins),
    };
}

/** `spoken` with every match said as `say` has it: other words, or a stretch of the match. */
function rewrite(
    spoken: Spoken,
    pattern: RegExp,
    say: (match: RegExpMatchArray, whole: Spoken) => string | Spoken,
): Spoken {
    const parts: Spoken[] = [];
    let at = 0;
    for (const match of spoken.text.matchAll(pattern)) {
        const end = match.index + match[0].length;
        const said = say(match, part(spoken, match.index, end));
        parts.push(part(spoken, at, match.index));
        parts.push(
            typeof said === "string"
                ? {
                      text: said,
                      origins: Array.from(
                          { length: said.length },
                          () => spoken.origins[match.index],
                      ),
                  }
                : said,
        );
        at = end;
    }
    return joined([...parts, part(spoken, at, spoken.text.length)]);
}

/** `spoken` with every match reduced to its first group. */
const unwrap = (spoken: Spoken, pattern: RegExp) =>
    rewrite(spoken, pattern, ([whole, inner], match) => {
        const start = whole.indexOf(inner);
        return part(match, start, start + inner.length);
    });

/** SAN as move words. */
const sayMoves = (spoken: Spoken, words: AnswerSpeechWords) =>
    rewrite(spoken, sanPattern(words.localLetters), ([, number, dots, san]) => {
        const english = san.replace(/^[A-Z]/, (letter) =>
            englishLetter(letter, words.localLetters),
        );
        // Castling written with zeros reads as castling.
        const castling = english.replace(/^0-0(-0)?/, (zeros) => zeros.replaceAll("0", "O"));
        return numberedMove(number, dots, castling, words);
    });

/** Arrows as "then", dashes as a pause, single spaces. */
const sayMarks = (spoken: Spoken, words: AnswerSpeechWords) =>
    [
        [/\s*(?:→|->|⇒)\s*/g, `, ${words.then} `],
        [/\s*[—–]\s*/g, ", "],
        [/\s+/g, " "],
    ].reduce(
        (said, [pattern, text]) => rewrite(said, pattern as RegExp, () => text as string),
        spoken,
    );

/**
 * One line of prose as the voice should hear it: emphasis and links read as text, figurines and
 * SAN as words, mate scores with their side, evaluations rounded to one decimal with the language's
 * separator, thousands without theirs, clock times in hours, minutes and seconds, arrows as "then".
 * Dates and times of day stay as written.
 */
export function speakableProse(written: string, words: AnswerSpeechWords): Spoken {
    const time = timeOfDay(languageCode(words.numberLocale));
    const thousands = thousandsMark(words);
    let spoken = asWritten(written);
    for (const pattern of [
        /\[([^\]]+)\]\([^)]*\)/g,
        /\*\*([^*]+)\*\*/g,
        /\*([^*\s][^*]*)\*/g,
        /`([^`]*)`/g,
    ]) {
        spoken = unwrap(spoken, pattern);
    }
    spoken = rewrite(spoken, /[♔♕♖♗♘♙♚♛♜♝♞♟]/gu, ([glyph]) => FIGURINES[glyph] ?? "");
    spoken = rewrite(
        spoken,
        new RegExp(
            String.raw`${time}|(?<![\p{L}\p{N}:])(\d{1,2}):([0-5]\d)(?::([0-5]\d))?(?![\p{L}\p{N}:])`,
            "giu",
        ),
        ([whole, first, second, third]) => {
            if (first === undefined) return whole;
            return third === undefined
                ? words.clock(0, Number(first), Number(second))
                : words.clock(Number(first), Number(second), Number(third));
        },
    );
    spoken = rewrite(
        spoken,
        /(?<![\p{L}\p{N}])(?:#|M)([+\-−]?)(\d{1,3})(?![\p{L}\p{N}])/gu,
        ([, sign, moves]) =>
            words.mates(sign === "-" || sign === "−" ? "black" : "white", Number(moves)),
    );
    spoken = sayMoves(spoken, words);
    // Times of day are not evaluations, nor is "21.12." where a decimal has a comma.
    const kept = [
        new RegExp(time, "giu"),
        ...(formatNumber(0.5, words).includes(",")
            ? [new RegExp(String.raw`${DAY_AND_MONTH}(?!\d)`, "gu")]
            : []),
    ]
        .flatMap((pattern) => [...spoken.text.matchAll(pattern)])
        .map(({ index, 0: text }) => ({ start: index, end: index + text.length }));
    // A sign after a number joins two of them ("1,200-1,500") and is not said; after a colon it is
    // one ("e4:+0.35"). Digits after a number and a colon are the rest of a time.
    spoken = rewrite(
        spoken,
        /(?:(?<!\p{L}|\p{N}[.,]?)([+\-−±]))?(?<!\p{L}|\p{N}[.,:]?)(\d+(?:[.,]\d+)*)(?![.,:]?\d|\p{L})/gu,
        ({ 0: whole, 1: sign, 2: digits, index = 0 }) => {
            if (!sign && !/[.,]/.test(digits)) return whole;
            if (kept.some(({ start, end }) => start <= index && index < end)) return whole;
            const value = numberValue(digits, thousands);
            if (value === null) return whole;
            const number = formatNumber(Math.round(value * 10) / 10, words);
            const signWord =
                sign === "-" || sign === "−"
                    ? `${words.minus} `
                    : sign === "+"
                      ? `${words.plus} `
                      : "";
            return `${signWord}${number}`;
        },
    );
    spoken = sayMarks(spoken, words);
    // A numbered line: "1. Develop", but not the date "21. Dezember".
    spoken = rewrite(
        spoken,
        new RegExp(
            String.raw`^\s*(\d{1,3})\.\s+(?!(?:${monthNames(words).join("|")})(?!\p{L}))`,
            "gu",
        ),
        ([, number]) => `${number}, `,
    );
    const start = spoken.text.length - spoken.text.trimStart().length;
    return part(spoken, start, Math.max(start, spoken.text.trimEnd().length));
}

/**
 * Whether the sentence goes on after a full stop: `before` ends with it, `after` follows the space.
 * `Intl.Segmenter` does not tell: it cuts German after "21." and English after "Dr.".
 */
function goesOn(before: string, after: string, language: string): boolean {
    if (language === "en" && /(?<!\p{L})[ap]\.m\.$/iu.test(before)) return /^\p{Ll}/u.test(after);
    // A single letter is an abbreviation or an initial: "z. B.", "e.g.", "B. Spassky".
    const abbreviations = ["\\p{L}", ...(ABBREVIATIONS[language] ?? [])].join("|");
    if (new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${abbreviations})\.$`, "iu").test(before)) {
        return true;
    }
    // "No." is also a whole answer.
    if (language === "en" && /(?<![\p{L}\p{N}])no\.$/iu.test(before)) return /^\d/.test(after);
    // An ordinal or a day and a month: "38. Zug", "21.12. gespielt". Only German goes on with a
    // capital letter; elsewhere that starts a sentence ("You won 12. Your opponents …").
    return (
        /(?<![\p{L}\p{N}.,:])(?:\d{1,2}\.)?\d{1,2}\.$/u.test(before) &&
        (language === "de" ? new RegExp(String.raw`^[\p{L}${INSERT}]`, "u") : /^\p{Ll}/u).test(
            after,
        )
    );
}

/** Splits a passage into sentences. */
function sentences(spoken: Spoken, language: string): Spoken[] {
    const parts: Spoken[] = [];
    let start = 0;
    for (const { index, 0: space } of spoken.text.matchAll(/(?<=[.!?…。！？])\s+/gu)) {
        const next = index + space.length;
        if (goesOn(spoken.text.slice(start, index), spoken.text.slice(next), language)) continue;
        parts.push(part(spoken, start, index));
        start = next;
    }
    return [...parts, part(spoken, start, spoken.text.length)];
}

/** Cuts a sentence too long for one chunk at spaces. */
function shortened(sentence: Spoken): Spoken[] {
    const { text } = sentence;
    const pieces: Spoken[] = [];
    let start = 0;
    while (text.length - start > MAX_CHUNK_CHARS) {
        const window = text.slice(start, start + MAX_CHUNK_CHARS);
        const cut = window.lastIndexOf(" ");
        const end = start + (cut > MAX_CHUNK_CHARS / 2 ? cut + 1 : MAX_CHUNK_CHARS);
        pieces.push(part(sentence, start, end));
        start = end;
    }
    return [...pieces, part(sentence, start, text.length)];
}

const HEADING = /^#{1,3} (.*)$/;
const BULLET = /^\s*[-*•] (.*)$/;

/** A place of an answer: part of a text segment, or a whole link or move (`text` is `null`). */
export type SpokenRange = { segment: number; text: { start: number; end: number } | null };

/** A chunk and the places of the answer it says; none for a line's move and for the extras. */
export type AnswerSpeechChunk = SpeechChunk & { source: readonly SpokenRange[] };

/** A stretch of a line: the text of `segment` at `offset`, or a whole link or move and its words. */
type LinePiece = { segment: number; text: string } & (
    | { offset: number }
    | { offset: null; said: string }
);

/** The sentences of a line, with the words of its links and moves. */
function lineSentences(pieces: readonly LinePiece[], words: AnswerSpeechWords): Spoken[] {
    const said = new Map<number, string>();
    let written = "";
    for (const piece of pieces) {
        if (piece.offset === null)
            said.set(written.length + piece.text.indexOf(INSERT), piece.said);
        written += piece.text;
    }
    return sentences(speakableProse(written, words), languageCode(words.numberLocale))
        .map((sentence) =>
            rewrite(
                sentence,
                new RegExp(INSERT, "g"),
                (_, { text, origins }) => said.get(origins[0]) ?? text,
            ),
        )
        .flatMap(shortened)
        .filter(({ text }) => text.trim().length > 0);
}

/**
 * Where each of a line's spoken `parts` ends in the line as `written`: at the space before the next
 * one. `null` where that leaves it nothing, as in a long run without spaces: it shares its place with
 * the next.
 */
function partEnds(written: string, parts: readonly Spoken[]): (number | null)[] {
    let start = 0;
    return parts.map((_, index) => {
        if (index === parts.length - 1) return written.length;
        const { text, origins } = parts[index + 1];
        const next = origins[text.search(/\S/)];
        const end = written.slice(0, next + 1).search(/\s\S*$/);
        if (written.slice(start, Math.max(start, end)).trim() === "") return null;
        start = end;
        return end;
    });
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
function partSources(pieces: readonly LinePiece[], parts: readonly Spoken[]): SpokenRange[][] {
    const written = pieces.map((piece) => piece.text).join("");
    const ends = partEnds(written, parts);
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
 * without its own start begins there); `linkLabel` names a game, puzzle, repertoire or Studio link as the
 * answer shows it.
 */
export function answerSpeechChunks(
    segments: readonly PersonalSegment[],
    fen: string,
    words: AnswerSpeechWords,
    linkLabel: (
        segment: Extract<PersonalSegment, { type: "game" | "puzzle" | "repertoire" | "studio" }>,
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
        const parts = lineSentences(pieces, words);
        const sources = partSources(pieces, parts);
        parts.forEach(({ text }, index) =>
            push(text, index === parts.length - 1 ? pause : SPEECH_PAUSES.sentence, {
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
                    text: ` ${INSERT} `,
                    offset: null,
                    said: numberedMove(
                        String(Math.ceil(segment.halfMoves / 2)),
                        white ? "." : "...",
                        segment.san,
                        words,
                    ),
                });
                break;
            }
            case "game":
            case "puzzle":
            case "repertoire":
            case "studio":
                line.push({
                    segment: segmentIndex,
                    text: ` ${INSERT} `,
                    offset: null,
                    // A repertoire's label has the move it leads to.
                    said: sayMarks(sayMoves(asWritten(linkLabel(segment)), words), words).text,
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
