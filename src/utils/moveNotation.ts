import { resolveSupportedLocale, type SupportedLocale } from "@/i18n";

/**
 * How piece names appear in displayed moves. "letters" follows the app language (German "Sf3"),
 * "english" keeps the PGN letters ("Nf3"), "symbols" draws figurines ("♘f3").
 *
 * Stored, exported, copied and engine- or AI-bound moves always stay English SAN. A typed move is
 * read in English and in the app language's letters, and this setting decides between the two.
 */
export const MOVE_NOTATION_TYPES = ["symbols", "letters", "english"] as const;
export type MoveNotationType = (typeof MOVE_NOTATION_TYPES)[number];

type SanPiece = "K" | "Q" | "R" | "B" | "N";
/** What each SAN piece letter is drawn as: a language's letters or, in symbols mode, figurines. */
export type PieceLetters = Readonly<Record<SanPiece, string>>;

export const ENGLISH_PIECE_LETTERS: PieceLetters = { K: "K", Q: "Q", R: "R", B: "B", N: "N" };
const PIECE_SYMBOLS: PieceLetters = { K: "♔", Q: "♕", R: "♖", B: "♗", N: "♘" };

/**
 * The piece letters chess players of each language write on their scoresheets. Chinese, Hindi,
 * Japanese and Korean players read the English letters, so those locales keep them.
 */
const LOCALE_PIECE_LETTERS: Readonly<Record<SupportedLocale, PieceLetters>> = {
    "be-BY": { K: "Кр", Q: "Ф", R: "Л", B: "С", N: "К" },
    "de-DE": { K: "K", Q: "D", R: "T", B: "L", N: "S" },
    "en-GB": ENGLISH_PIECE_LETTERS,
    "en-US": ENGLISH_PIECE_LETTERS,
    "es-ES": { K: "R", Q: "D", R: "T", B: "A", N: "C" },
    "fr-FR": { K: "R", Q: "D", R: "T", B: "F", N: "C" },
    "hi-IN": ENGLISH_PIECE_LETTERS,
    "id-ID": { K: "R", Q: "M", R: "B", B: "G", N: "K" },
    "it-IT": { K: "R", Q: "D", R: "T", B: "A", N: "C" },
    "ja-JP": ENGLISH_PIECE_LETTERS,
    "ko-KR": ENGLISH_PIECE_LETTERS,
    "nb-NO": { K: "K", Q: "D", R: "T", B: "L", N: "S" },
    "nl-NL": { K: "K", Q: "D", R: "T", B: "L", N: "P" },
    "pl-PL": { K: "K", Q: "H", R: "W", B: "G", N: "S" },
    "pt-PT": { K: "R", Q: "D", R: "T", B: "B", N: "C" },
    "ru-RU": { K: "Кр", Q: "Ф", R: "Л", B: "С", N: "К" },
    "tr-TR": { K: "Ş", Q: "V", R: "K", B: "F", N: "A" },
    "uk-UA": { K: "Кр", Q: "Ф", R: "Т", B: "С", N: "К" },
    "zh-CN": ENGLISH_PIECE_LETTERS,
    "zh-TW": ENGLISH_PIECE_LETTERS,
};

/** The piece letters of `language` (any i18next language tag), English for an unknown one. */
export function localePieceLetters(language?: string | null): PieceLetters {
    return LOCALE_PIECE_LETTERS[resolveSupportedLocale(language)];
}

export function pieceLettersFor(type: MoveNotationType, language?: string | null): PieceLetters {
    if (type === "symbols") return PIECE_SYMBOLS;
    if (type === "english") return ENGLISH_PIECE_LETTERS;
    return localePieceLetters(language);
}

/** "K Q R B N" in the given letters, for labels and for comparing two letter sets. */
export function formatPieceLetters(letters: PieceLetters): string {
    return [letters.K, letters.Q, letters.R, letters.B, letters.N].join(" ");
}

/**
 * Whether Settings offers English letters as a choice of their own: where the language writes
 * other letters, or while it is the current choice so the select still shows it.
 */
export function offersEnglishLetters(
    language: string | null | undefined,
    current: MoveNotationType,
): boolean {
    return (
        current === "english" ||
        formatPieceLetters(localePieceLetters(language)) !==
            formatPieceLetters(ENGLISH_PIECE_LETTERS)
    );
}

function isSanPiece(char: string | undefined): char is SanPiece {
    return char === "K" || char === "Q" || char === "R" || char === "B" || char === "N";
}

/**
 * Display text of one English SAN move: the leading piece letter and a promotion piece take
 * `letters`; squares, captures, checks and castling are unchanged. Anything else passes through.
 */
export function formatSanForDisplay(san: string, letters: PieceLetters): string {
    let text = san;
    const promotion = text.indexOf("=");
    const promoted = text[promotion + 1];
    if (promotion > 0 && isSanPiece(promoted)) {
        text = `${text.slice(0, promotion + 1)}${letters[promoted]}${text.slice(promotion + 2)}`;
    }
    return isSanPiece(text[0]) ? `${letters[text[0]]}${text.slice(1)}` : text;
}

/** The piece written at the start of `text` in `letters`, upper or lower case. */
function leadingPiece(
    text: string,
    letters: PieceLetters,
): { piece: SanPiece; rest: string } | undefined {
    let found: { piece: SanPiece; rest: string } | undefined;
    for (const [piece, letter] of Object.entries(letters) as [SanPiece, string][]) {
        const start = text.slice(0, letter.length);
        const rest = text.slice(letter.length);
        // The longest letter wins: the Russian king "Кр" starts with the knight "К".
        if (
            start.toLowerCase() === letter.toLowerCase() &&
            (!found || rest.length < found.rest.length)
        ) {
            found = { piece, rest };
        }
    }
    return found;
}

/**
 * Typed text as a pawn move for the SAN parser: a promotion piece written in `letters` becomes the
 * English one, other text stays as it is. Null when it does not start with a file, as pawn moves do.
 */
export function readPawnSan(text: string, letters: PieceLetters): string | null {
    if (!/^[a-h]/.test(text)) return null;
    const promotion = /^(.*[a-h][18])=?(\p{L}+[+#]?)$/u.exec(text);
    const promoted = promotion && leadingPiece(promotion[2], letters);
    return promoted ? `${promotion[1]}=${promoted.piece}${promoted.rest}` : text;
}

/** English SAN of a typed piece move whose piece is written in `letters`. */
export function readPieceSan(text: string, letters: PieceLetters): string | null {
    const lead = leadingPiece(text, letters);
    return lead ? `${lead.piece}${lead.rest}` : null;
}

/** A move in running text: castling, a piece move or a pawn move. A bare square counts as one. */
const SAN_IN_TEXT =
    /(?<![\p{L}\p{N}])(?:O-O(?:-O)?|[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|(?:[a-h]x)?[a-h][1-8](?:=[QRBN])?)(?![\p{L}\p{N}])/gu;

/** Display text of prose with English SAN moves in it: each move takes `formatSan`. */
export function formatSanInText(text: string, formatSan: (san: string) => string): string {
    return text.replace(SAN_IN_TEXT, (san) => formatSan(san));
}

/**
 * Display text of a stored one-move label such as "12... Nf3" or "Bb5": its last token, the move,
 * takes `formatSan`, so a label saved in English SAN reads in the reader's notation.
 */
export function formatMoveLabel(label: string, formatSan: (san: string) => string): string {
    return label.replace(/\S+$/, (san) => formatSan(san));
}
