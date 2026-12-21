import type { Color, Role, Square } from "chessops";
import { makeSquare, roleToChar } from "chessops/util";

export type Vocabulary = {
    /** By the piece's letter in a SAN move. */
    pieces: Record<string, string>;
    colors: Record<Color, string>;
    takes: string;
    castlesKingside: string;
    castlesQueenside: string;
    check: string;
    checkmate: string;
    promotesTo: string;
    /** Whole promotion phrase per piece where the verb follows an inflected piece. */
    promotions?: Record<string, string>;
};

/**
 * The words ChessRiddle's voice was recorded with, exactly as the website spells them: an
 * announcement is looked up by its text. One entry per recorded language Studio also has.
 */
const VOCABULARIES = {
    de: {
        pieces: { K: "König", Q: "Dame", R: "Turm", B: "Läufer", N: "Springer", P: "Bauer" },
        colors: { white: "Weiß", black: "Schwarz" },
        takes: "schlägt",
        castlesKingside: "kurze Rochade",
        castlesQueenside: "lange Rochade",
        check: "Schach",
        checkmate: "Schachmatt",
        promotesTo: "Umwandlung in",
    },
    en: {
        pieces: { K: "king", Q: "queen", R: "rook", B: "bishop", N: "knight", P: "pawn" },
        colors: { white: "White", black: "Black" },
        takes: "takes",
        castlesKingside: "castles kingside",
        castlesQueenside: "castles queenside",
        check: "check",
        checkmate: "checkmate",
        promotesTo: "promotes to",
    },
    es: {
        pieces: { K: "Rey", Q: "Dama", R: "Torre", B: "Alfil", N: "Caballo", P: "peón" },
        colors: { white: "Blancas", black: "Negras" },
        takes: "captura",
        castlesKingside: "enroque corto",
        castlesQueenside: "enroque largo",
        check: "jaque",
        checkmate: "jaque mate",
        promotesTo: "promoción a",
    },
    fr: {
        pieces: { K: "Roi", Q: "Dame", R: "Tour", B: "Fou", N: "Cavalier", P: "pion" },
        colors: { white: "Blancs", black: "Noirs" },
        takes: "prend",
        castlesKingside: "petit roque",
        castlesQueenside: "grand roque",
        check: "échec",
        checkmate: "échec et mat",
        promotesTo: "promotion en",
    },
    id: {
        pieces: {
            K: "raja",
            Q: "menteri",
            R: "benteng",
            B: "gajah",
            N: "kuda",
            P: "bidak",
        },
        colors: { white: "Putih", black: "Hitam" },
        takes: "memakan",
        castlesKingside: "rokade pendek",
        castlesQueenside: "rokade panjang",
        check: "sekak",
        checkmate: "sekakmat",
        promotesTo: "promosi menjadi",
    },
    it: {
        pieces: { K: "Re", Q: "Donna", R: "Torre", B: "Alfiere", N: "Cavallo", P: "pedone" },
        colors: { white: "Bianco", black: "Nero" },
        takes: "cattura",
        castlesKingside: "arrocco corto",
        castlesQueenside: "arrocco lungo",
        check: "scacco",
        checkmate: "scacco matto",
        promotesTo: "promozione a",
    },
    nl: {
        pieces: { K: "koning", Q: "dame", R: "toren", B: "loper", N: "paard", P: "pion" },
        colors: { white: "Wit", black: "Zwart" },
        takes: "slaat",
        castlesKingside: "korte rokade",
        castlesQueenside: "lange rokade",
        check: "schaak",
        checkmate: "schaakmat",
        promotesTo: "promoveert tot",
    },
    pl: {
        pieces: { K: "król", Q: "hetman", R: "wieża", B: "goniec", N: "skoczek", P: "pion" },
        colors: { white: "Białe", black: "Czarne" },
        takes: "bije",
        castlesKingside: "krótka roszada",
        castlesQueenside: "długa roszada",
        check: "szach",
        checkmate: "mat",
        promotesTo: "promocja na",
    },
    pt: {
        pieces: { K: "Rei", Q: "Dama", R: "Torre", B: "Bispo", N: "Cavalo", P: "peão" },
        colors: { white: "Brancas", black: "Pretas" },
        takes: "captura",
        castlesKingside: "roque menor",
        castlesQueenside: "roque maior",
        check: "xeque",
        checkmate: "xeque-mate",
        promotesTo: "promoção a",
    },
    ru: {
        pieces: { K: "Король", Q: "Ферзь", R: "Ладья", B: "Слон", N: "Конь", P: "пешка" },
        colors: { white: "Белые", black: "Чёрные" },
        takes: "берёт",
        castlesKingside: "короткая рокировка",
        castlesQueenside: "длинная рокировка",
        check: "шах",
        checkmate: "мат",
        promotesTo: "превращение в",
    },
    tr: {
        pieces: { K: "şah", Q: "vezir", R: "kale", B: "fil", N: "at", P: "piyon" },
        colors: { white: "Beyaz", black: "Siyah" },
        takes: "alır",
        castlesKingside: "kısa rok",
        castlesQueenside: "uzun rok",
        check: "şah",
        checkmate: "şah mat",
        promotesTo: "terfi eder",
        promotions: {
            Q: "vezire terfi eder",
            R: "kaleye terfi eder",
            B: "file terfi eder",
            N: "ata terfi eder",
        },
    },
} satisfies Record<string, Vocabulary>;

export type SpeechLocale = keyof typeof VOCABULARIES;

/** The recorded language of a Studio language, or null where there is no recording. */
export function speechLocale(language: string): SpeechLocale | null {
    const code = language.split("-")[0];
    return Object.hasOwn(VOCABULARIES, code) ? (code as SpeechLocale) : null;
}

/** "Nbxd2+" as "knight b takes d2, check". */
export function sanToSpeech(san: string, locale: SpeechLocale): string {
    return sanToWords(san, VOCABULARIES[locale]);
}

/** The words a vocabulary of a recorded language has, for readers that add further languages. */
export function speechVocabulary(locale: SpeechLocale): Vocabulary {
    return VOCABULARIES[locale];
}

/** "Nbxd2+" in the words of `words`. */
export function sanToWords(san: string, words: Vocabulary): string {
    const suffix = san.endsWith("#")
        ? `, ${words.checkmate}`
        : san.endsWith("+")
          ? `, ${words.check}`
          : "";
    const move = san.replace(/[+#]$/, "");
    if (move === "O-O") return words.castlesKingside + suffix;
    if (move === "O-O-O") return words.castlesQueenside + suffix;
    const [core, promoted] = move.split("=");
    const promotion = promoted
        ? `, ${words.promotions?.[promoted] ?? `${words.promotesTo} ${words.pieces[promoted]}`}`
        : "";
    const piece = words.pieces[core[0]];
    // What stands between the piece and its target: the file or rank that tells two pieces, or a
    // capturing pawn's file.
    const origin = core.slice(piece ? 1 : 0, -2).replace("x", "");
    const spoken = [piece, ...origin, core.includes("x") ? words.takes : "", core.slice(-2)];
    return spoken.filter(Boolean).join(" ") + promotion + suffix;
}

/** "king h4"; unlike in a move, a pawn is named. */
export function pieceToSpeech(
    { role, square }: { role: Role; square: Square },
    locale: SpeechLocale,
): string {
    return `${(VOCABULARIES[locale] as Vocabulary).pieces[roleToChar(role).toUpperCase()]} ${makeSquare(square)}`;
}

export function colorToSpeech(color: Color, locale: SpeechLocale): string {
    return VOCABULARIES[locale].colors[color];
}
