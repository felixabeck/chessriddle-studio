import { describe, expect, it } from "vitest";
import type { PersonalSegment } from "@/bindings";
import { localePieceLetters } from "@/utils/moveNotation";
import { sanToWords } from "@/utils/moveSpeech";
import { rootHalfMoves } from "@/utils/treeReducer";
import {
    type AnswerSpeechWords,
    answerSpeechChunks,
    differingLetters,
    moveVocabulary,
    SPEECH_PAUSES,
    speakableProse,
} from "./answerSpeech";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
/** White to move at move 31. */
const MOVE_31 = "6k1/5ppp/8/8/8/8/5PPP/6K1 w - - 0 31";

function words(language: "en" | "de"): AnswerSpeechWords {
    const english = language === "en";
    return {
        vocabulary: moveVocabulary(language)!,
        localLetters: differingLetters(localePieceLetters(english ? "en-US" : "de-DE")),
        numberLocale: english ? "en-US" : "de-DE",
        minus: "minus",
        plus: "plus",
        then: english ? "then" : "dann",
        mates: (side, moves) =>
            english
                ? `${side === "white" ? "White" : "Black"} mates in ${moves}`
                : `${side === "white" ? "Weiß" : "Schwarz"} setzt in ${moves} matt`,
        clock: (hours, minutes, seconds) =>
            [
                hours ? `${hours} hours` : "",
                `${minutes} ${english ? "minutes" : "Minuten"}`,
                `${seconds} ${english ? "seconds" : "Sekunden"}`,
            ]
                .filter(Boolean)
                .join(" "),
        changes: english ? "The Coach made changes." : "Der Coach hat Änderungen vorgenommen.",
        proposal: english ? "The Coach suggests changes." : "Der Coach schlägt Änderungen vor.",
    };
}

const noLink = () => "";
const noExtras = { changes: false, proposal: false };

describe("speakableProse", () => {
    it("reads the screenshot's moves, clock and evaluation in English", () => {
        const en = words("en");
        expect(speakableProse("After 30.♖c2, you played 30...f3.", en)).toBe(
            "After 30, rook c2, you played 30, Black, f3.",
        );
        expect(speakableProse("Remaining time: 2:28.", en)).toBe(
            "Remaining time: 2 minutes 28 seconds.",
        );
        expect(speakableProse("Evaluation: −9.18 → −7.19.", en)).toBe(
            "Evaluation: minus 9.2, then minus 7.2.",
        );
        expect(
            speakableProse("**10. Comparison with Game 8 — an important distinction**", en),
        ).toBe("10, Comparison with Game 8, an important distinction");
    });

    it("reads the same in German, with German letters, words and decimal comma", () => {
        const de = words("de");
        expect(speakableProse("Nach 30.Tc2 spieltest du 30...f3.", de)).toBe(
            "Nach 30, Turm c2 spieltest du 30, Schwarz, f3.",
        );
        expect(speakableProse("Besser war Sxf3+ oder Nxf3.", de)).toBe(
            "Besser war Springer schlägt f3, Schach oder Springer schlägt f3.",
        );
        expect(speakableProse("Bewertung: −9.18 → +0.35", de)).toBe(
            "Bewertung: minus 9,2, dann plus 0,4",
        );
        expect(speakableProse("Restzeit 1:02:05", de)).toBe(
            "Restzeit 1 hours 2 Minuten 5 Sekunden",
        );
    });

    it("keeps the side of a mate score", () => {
        const en = words("en");
        expect(speakableProse("The engine sees #-3 here, not #3 or M5.", en)).toBe(
            "The engine sees Black mates in 3 here, not White mates in 3 or White mates in 5.",
        );
        // A mating move is a move, not a score.
        expect(speakableProse("Qh7# ends it.", en)).toBe("queen h7, checkmate ends it.");
    });

    it("reads castling, promotion and links by their label", () => {
        const en = words("en");
        expect(speakableProse("Then O-O-O and e8=Q+.", en)).toBe(
            "Then castles queenside and e8, promotes to queen, check.",
        );
        expect(speakableProse("Both 0-0 and 12.0-0-0 work.", en)).toBe(
            "Both castles kingside and 12, castles queenside work.",
        );
        expect(speakableProse("See [the game](https://example.com) and *this* idea.", en)).toBe(
            "See the game and this idea.",
        );
    });

    it("leaves plain numbers and words alone", () => {
        const en = words("en");
        expect(speakableProse("You won 30 games in 2024.", en)).toBe("You won 30 games in 2024.");
    });
});

describe("answerSpeechChunks", () => {
    it("reads a line move by move, each with its marker, and keeps it apart for skipping", () => {
        const segments: PersonalSegment[] = [
            { type: "text", text: "The line " },
            {
                type: "line",
                san: ["Nxf3", "Qxg4+", "Kf1", "Qxf3"],
                uci: ["g1f3", "d1g4", "g1f1", "g4f3"],
                startFen: MOVE_31,
            },
            { type: "text", text: " wins." },
        ];
        const chunks = answerSpeechChunks(
            segments,
            START,
            words("en"),
            noLink,
            noExtras,
            rootHalfMoves,
        );
        expect(chunks.map((chunk) => [chunk.text, chunk.marker, chunk.paragraph])).toEqual([
            ["The line", null, 0],
            ["31, knight takes f3", "1:0", 1],
            ["queen takes g4, check", "1:1", 1],
            ["32, king f1", "1:2", 1],
            ["queen takes f3", "1:3", 1],
            ["wins.", null, 2],
        ]);
        expect(chunks[4].pauseAfterMs).toBe(SPEECH_PAUSES.lineEnd);
        expect(chunks[1].pauseAfterMs).toBe(SPEECH_PAUSES.move);
    });

    it("reads headings and bullets with their pauses and starts paragraphs at blank lines", () => {
        const segments: PersonalSegment[] = [
            {
                type: "text",
                text: "## Your time\n- Thinking time: 34 seconds.\n- Remaining time: 2:28.\n\nNext part.",
            },
        ];
        const chunks = answerSpeechChunks(
            segments,
            START,
            words("en"),
            noLink,
            noExtras,
            rootHalfMoves,
        );
        expect(chunks.map((chunk) => [chunk.text, chunk.pauseAfterMs, chunk.paragraph])).toEqual([
            ["Your time", SPEECH_PAUSES.heading, 0],
            ["Thinking time: 34 seconds.", SPEECH_PAUSES.bullet, 0],
            ["Remaining time: 2 minutes 28 seconds.", SPEECH_PAUSES.bullet, 0],
            ["Next part.", SPEECH_PAUSES.paragraph, 1],
        ]);
    });

    it("reads a game move inline and a link by its label", () => {
        const segments: PersonalSegment[] = [
            { type: "text", text: "After " },
            {
                type: "gameMove",
                halfMoves: 59,
                san: "Rc2",
                startFen: null,
                fen: START,
            },
            { type: "text", text: " see " },
            {
                type: "game",
                game: {} as Extract<PersonalSegment, { type: "game" }>["game"],
            },
            { type: "text", text: "." },
        ];
        const chunks = answerSpeechChunks(
            segments,
            START,
            words("en"),
            () => "your game against Anna",
            noExtras,
            rootHalfMoves,
        );
        expect(chunks.map((chunk) => chunk.text)).toEqual([
            "After 30, rook c2 see your game against Anna .",
        ]);
    });

    it("says one sentence for changes and proposals instead of reading their cards", () => {
        const chunks = answerSpeechChunks(
            [{ type: "text", text: "Done." }],
            START,
            words("de"),
            noLink,
            { changes: true, proposal: true },
            rootHalfMoves,
        );
        expect(chunks.map((chunk) => [chunk.text, chunk.paragraph])).toEqual([
            ["Done.", 0],
            ["Der Coach hat Änderungen vorgenommen.", 1],
            ["Der Coach schlägt Änderungen vor.", 1],
        ]);
    });

    describe("the place of each chunk", () => {
        /** The answer's text each chunk marks; a link or move by its segment. */
        const places = (segments: PersonalSegment[], language: "en" | "de" = "en") =>
            answerSpeechChunks(
                segments,
                START,
                words(language),
                () => "your game. Against Anna",
                { changes: true, proposal: false },
                rootHalfMoves,
            ).map(({ source }) =>
                source.map(({ segment, text }) => {
                    const written = segments[segment];
                    return written.type === "text" && text
                        ? written.text.slice(text.start, text.end)
                        : segment;
                }),
            );

        it("is the sentence as written, whatever the voice makes of it", () => {
            const text =
                "# Your *time*\nAfter 30. Rc2 you had 2:28. **It was −9.18 → −7.19. Bad!** Why?\n\n- See [this](https://a.b/c). 1. e4 is best.";
            expect(places([{ type: "text", text }])).toEqual([
                ["Your *time*"],
                ["After 30. Rc2 you had 2:28."],
                ["**It was −9.18 → −7.19."],
                ["Bad!**"],
                ["Why?"],
                ["See [this](https://a.b/c)."],
                ["1. e4 is best."],
                [],
            ]);
        });

        it("runs over links and moves, and leaves a line to its own mark", () => {
            const segments: PersonalSegment[] = [
                { type: "text", text: "First. Then " },
                { type: "gameMove", halfMoves: 59, san: "Rc2", startFen: null, fen: START },
                { type: "text", text: " won. Or " },
                {
                    type: "line",
                    san: ["Nxf3"],
                    uci: ["g1f3"],
                    startFen: MOVE_31,
                },
                { type: "text", text: "\nSee " },
                { type: "game", game: {} as Extract<PersonalSegment, { type: "game" }>["game"] },
                { type: "text", text: " now." },
            ];
            expect(places(segments)).toEqual([
                ["First."],
                ["Then ", 1, " won."],
                ["Or"],
                [],
                // The link's own words hold two sentences: both are at the link.
                ["See ", 5],
                [5, " now."],
                [],
            ]);
        });

        it("covers every part of a sentence too long for one chunk", () => {
            const long = Array.from({ length: 120 }, (_, index) => `word${index}`).join(" ");
            const found = places([{ type: "text", text: long }]).slice(0, -1);
            expect(found.length).toBeGreaterThan(1);
            expect(found.flat().join(" ")).toBe(long);
        });
    });

    it("splits a long sentence so no chunk is long", () => {
        const long = Array.from({ length: 120 }, (_, index) => `word${index}`).join(" ");
        const chunks = answerSpeechChunks(
            [{ type: "text", text: long }],
            START,
            words("en"),
            noLink,
            noExtras,
            rootHalfMoves,
        );
        expect(chunks.length).toBeGreaterThan(1);
        expect(chunks.every((chunk) => chunk.text.length <= 400)).toBe(true);
        expect(chunks.map((chunk) => chunk.text).join(" ")).toBe(long);
    });
});

describe("moveVocabulary", () => {
    it("has words for every language with a voice and reuses the website's", () => {
        for (const language of [
            "de",
            "en",
            "es",
            "fr",
            "it",
            "nl",
            "nb",
            "pl",
            "pt",
            "ru",
            "tr",
            "uk",
            "zh",
        ]) {
            expect([language, moveVocabulary(language) !== null]).toEqual([language, true]);
        }
        expect(moveVocabulary("de")?.pieces.N).toBe("Springer");
        // The Coach's own words for the voices the website's recordings do not speak.
        expect(sanToWords("Nxf3+", moveVocabulary("nb")!)).toBe("springer slår f3, sjakk");
        expect(sanToWords("Qd8#", moveVocabulary("uk")!)).toBe("ферзь d8, мат");
        expect(sanToWords("O-O", moveVocabulary("zh")!)).toBe("短易位");
        expect(sanToWords("e8=Q", moveVocabulary("zh")!)).toBe("e8, 升变为 后");
        expect(moveVocabulary("ja")).toBeNull();
    });
});
