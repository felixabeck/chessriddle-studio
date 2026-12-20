import { describe, expect, test } from "vitest";
import { supportedLocales } from "@/i18n";
import {
    ENGLISH_PIECE_LETTERS,
    formatMoveLabel,
    formatPieceLetters,
    formatSanForDisplay,
    formatSanInText,
    localePieceLetters,
    offersEnglishLetters,
    pieceLettersFor,
} from "./moveNotation";

describe("formatSanForDisplay", () => {
    const german = localePieceLetters("de-DE");

    test("replaces the leading piece letter", () => {
        expect(formatSanForDisplay("Nf3", german)).toBe("Sf3");
        expect(formatSanForDisplay("Qxd8+", german)).toBe("Dxd8+");
        expect(formatSanForDisplay("Rae1", german)).toBe("Tae1");
        expect(formatSanForDisplay("Bb5#", german)).toBe("Lb5#");
        expect(formatSanForDisplay("Kg1", german)).toBe("Kg1");
    });

    test("replaces the promotion piece and keeps pawn moves", () => {
        expect(formatSanForDisplay("e8=Q+", german)).toBe("e8=D+");
        expect(formatSanForDisplay("bxa1=N", german)).toBe("bxa1=S");
        expect(formatSanForDisplay("exd5", german)).toBe("exd5");
        // A lower-case b is a file, never a bishop.
        expect(formatSanForDisplay("bxc3", german)).toBe("bxc3");
    });

    test("leaves castling and non-moves untouched", () => {
        expect(formatSanForDisplay("O-O", german)).toBe("O-O");
        expect(formatSanForDisplay("O-O-O+", german)).toBe("O-O-O+");
        expect(formatSanForDisplay("--", german)).toBe("--");
        expect(formatSanForDisplay("", german)).toBe("");
    });

    test("draws figurines in symbols mode, promotion included", () => {
        const symbols = pieceLettersFor("symbols", "de-DE");
        expect(formatSanForDisplay("Nf3", symbols)).toBe("♘f3");
        expect(formatSanForDisplay("e8=Q", symbols)).toBe("e8=♕");
    });

    test("writes the Dutch letters", () => {
        const dutch = localePieceLetters("nl-NL");
        expect(
            ["Ke2", "Qd1", "Re1", "Bc4", "Nf3"].map((san) => formatSanForDisplay(san, dutch)),
        ).toEqual(["Ke2", "Dd1", "Te1", "Lc4", "Pf3"]);
    });

    test("writes the Indonesian letters", () => {
        const indonesian = localePieceLetters("id-ID");
        expect(
            ["Ke2", "Qd1", "Re1", "Bc4", "Nf3"].map((san) => formatSanForDisplay(san, indonesian)),
        ).toEqual(["Re2", "Md1", "Be1", "Gc4", "Kf3"]);
    });

    test.each(["hi-IN", "ja-JP"])("keeps the English letters in %s", (locale) => {
        const moves = ["Ke2", "Qd1", "Re1", "Bc4", "Nf3"];
        const letters = localePieceLetters(locale);
        expect(moves.map((san) => formatSanForDisplay(san, letters))).toEqual(moves);
    });

    test("writes multi-letter pieces", () => {
        expect(formatSanForDisplay("Kxe2", localePieceLetters("ru-RU"))).toBe("Крxe2");
    });
});

describe("pieceLettersFor", () => {
    test("english ignores the language, letters follow it", () => {
        expect(pieceLettersFor("english", "de-DE")).toEqual(ENGLISH_PIECE_LETTERS);
        expect(formatPieceLetters(pieceLettersFor("letters", "de-DE"))).toBe("K D T L S");
        expect(formatPieceLetters(pieceLettersFor("letters", "fr"))).toBe("R D T F C");
    });

    test("an unknown language falls back to English", () => {
        expect(pieceLettersFor("letters", "xx-YY")).toEqual(ENGLISH_PIECE_LETTERS);
        expect(pieceLettersFor("letters", undefined)).toEqual(ENGLISH_PIECE_LETTERS);
    });

    test("every shipped locale has five distinct piece names", () => {
        for (const locale of supportedLocales) {
            const letters = localePieceLetters(locale);
            const names = [letters.K, letters.Q, letters.R, letters.B, letters.N];
            expect({ locale, distinct: new Set(names).size, empty: names.includes("") }).toEqual({
                locale,
                distinct: 5,
                empty: false,
            });
        }
    });

    test("Settings offers English letters only where the language writes other letters", () => {
        expect(offersEnglishLetters("de-DE", "letters")).toBe(true);
        expect(offersEnglishLetters("ru-RU", "symbols")).toBe(true);
        expect(offersEnglishLetters("en-US", "letters")).toBe(false);
        expect(offersEnglishLetters("zh-CN", "symbols")).toBe(false);
        // The current choice stays selectable after a switch to an English-letter language.
        expect(offersEnglishLetters("en-GB", "english")).toBe(true);
    });
});

describe("formatMoveLabel", () => {
    const toGerman = (san: string) => formatSanForDisplay(san, localePieceLetters("de-DE"));

    test("formats the move after a stored move number", () => {
        expect(formatMoveLabel("12... Nf3", toGerman)).toBe("12... Sf3");
        expect(formatMoveLabel("3. Qxf7#", toGerman)).toBe("3. Dxf7#");
        expect(formatMoveLabel("Bb5", toGerman)).toBe("Lb5");
        expect(formatMoveLabel("5. O-O", toGerman)).toBe("5. O-O");
    });
});

describe("formatSanInText", () => {
    const format = (text: string, language: string) =>
        formatSanInText(text, (san) => formatSanForDisplay(san, localePieceLetters(language)));

    test("localizes every move and leaves the prose alone", () => {
        expect(format("Nach Nxe5 fxe5 (Qh5+!) Ke7, N7f6 und e8=Q# gewinnt K und R.", "de-DE")).toBe(
            "Nach Sxe5 fxe5 (Dh5+!) Ke7, S7f6 und e8=D# gewinnt K und R.",
        );
        expect(format("12.Rad1, 12...Kh8; O-O-O", "es-ES")).toBe("12.Tad1, 12...Rh8; O-O-O");
    });

    test("converts each letter once and reads no move out of a word", () => {
        // Spanish writes the king as R and the rook as T.
        expect(format("Kg1 Rg1", "es-ES")).toBe("Rg1 Tg1");
        expect(format("ANf3 Nf34 ÄNf3", "de-DE")).toBe("ANf3 Nf34 ÄNf3");
        expect(format("走Nf3", "zh-CN")).toBe("走Nf3");
    });
});
