import { expect, test } from "vitest";
import { colorToSpeech, pieceToSpeech, sanToSpeech, speechLocale } from "./moveSpeech";

test.each([
    ["e4", "e4"],
    ["Nf3", "knight f3"],
    ["Bxe5", "bishop takes e5"],
    ["exd5", "e takes d5"],
    ["Nbd2", "knight b d2"],
    ["R1xa3+", "rook 1 takes a3, check"],
    ["Qh4xe1", "queen h 4 takes e1"],
    ["O-O", "castles kingside"],
    ["O-O-O#", "castles queenside, checkmate"],
    ["bxa8=Q+", "b takes a8, promotes to queen, check"],
])("%s is announced as %s", (san, spoken) => {
    expect(sanToSpeech(san, "en")).toBe(spoken);
});

test("an announcement uses the words of its language", () => {
    expect(sanToSpeech("Nxf3+", "de")).toBe("Springer schlägt f3, Schach");
    // Turkish inflects the new piece, so the phrase is not composed.
    expect(sanToSpeech("e8=N", "tr")).toBe("e8, ata terfi eder");
});

test("a listed piece is named with its square, a pawn too", () => {
    expect(pieceToSpeech({ role: "king", square: 31 }, "en")).toBe("king h4");
    expect(pieceToSpeech({ role: "pawn", square: 8 }, "de")).toBe("Bauer a2");
    expect(colorToSpeech("black", "fr")).toBe("Noirs");
});

test("a Studio language without recordings has no speech locale", () => {
    expect(speechLocale("de-DE")).toBe("de");
    expect(speechLocale("pt-PT")).toBe("pt");
    expect(speechLocale("ko-KR")).toBeNull();
    expect(speechLocale("constructor")).toBeNull();
});
