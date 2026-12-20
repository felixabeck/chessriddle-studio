import { expect, test } from "vitest";
import rustVoice from "../../src-tauri/src/voice.rs?raw";
import { supportedLocales } from "@/i18n";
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
    expect(sanToSpeech("exd8=Q#", "nl")).toBe("e slaat d8, promoveert tot dame, schaakmat");
    // Turkish inflects the new piece, so the phrase is not composed.
    expect(sanToSpeech("e8=N", "tr")).toBe("e8, ata terfi eder");
});

test("Dutch announces every piece, color and kind of move", () => {
    expect(
        (["king", "queen", "rook", "bishop", "knight", "pawn"] as const).map((role) =>
            pieceToSpeech({ role, square: 0 }, "nl"),
        ),
    ).toEqual(["koning a1", "dame a1", "toren a1", "loper a1", "paard a1", "pion a1"]);
    expect([colorToSpeech("white", "nl"), colorToSpeech("black", "nl")]).toEqual(["Wit", "Zwart"]);
    expect(sanToSpeech("O-O", "nl")).toBe("korte rokade");
    expect(sanToSpeech("O-O-O+", "nl")).toBe("lange rokade, schaak");
});

test("Indonesian announces every piece, color and kind of move", () => {
    expect(
        (["king", "queen", "rook", "bishop", "knight", "pawn"] as const).map((role) =>
            pieceToSpeech({ role, square: 0 }, "id"),
        ),
    ).toEqual(["raja a1", "menteri a1", "benteng a1", "gajah a1", "kuda a1", "bidak a1"]);
    expect([colorToSpeech("white", "id"), colorToSpeech("black", "id")]).toEqual([
        "Putih",
        "Hitam",
    ]);
    expect(sanToSpeech("O-O", "id")).toBe("rokade pendek");
    expect(sanToSpeech("O-O-O+", "id")).toBe("rokade panjang, sekak");
    expect(sanToSpeech("exd8=Q#", "id")).toBe("e memakan d8, promosi menjadi menteri, sekakmat");
});

test("the languages with words are the languages the native side has a voice for", () => {
    const voices = rustVoice.match(/const VOICES[^=]*= \[([^;]*)\];/)![1];
    const recorded = [...voices.matchAll(/\("([a-z]+)", "(?:fe)?male"\)/g)].map(([, code]) => code);
    const spoken = supportedLocales.map(speechLocale).filter((code) => code !== null);
    expect([...new Set(spoken)].sort()).toEqual(recorded.sort());
    // The website has recorded Indonesian in the male voice only.
    expect(voices).toContain('("id", "male")');
});

test("a listed piece is named with its square, a pawn too", () => {
    expect(pieceToSpeech({ role: "king", square: 31 }, "en")).toBe("king h4");
    expect(pieceToSpeech({ role: "pawn", square: 8 }, "de")).toBe("Bauer a2");
    expect(colorToSpeech("black", "fr")).toBe("Noirs");
});

test("a Studio language without recordings has no speech locale", () => {
    expect(speechLocale("de-DE")).toBe("de");
    expect(speechLocale("pt-PT")).toBe("pt");
    expect(speechLocale("nl-NL")).toBe("nl");
    expect(speechLocale("id-ID")).toBe("id");
    expect(speechLocale("ko-KR")).toBeNull();
    expect(speechLocale("constructor")).toBeNull();
});
