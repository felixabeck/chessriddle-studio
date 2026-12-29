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

const spokenText = (text: string, spoken: AnswerSpeechWords) => speakableProse(text, spoken).text;

const noLink = () => "";
const noExtras = { changes: false, proposal: false };

describe("speakableProse", () => {
    it("reads the screenshot's moves, clock and evaluation in English", () => {
        const en = words("en");
        expect(spokenText("After 30.♖c2, you played 30...f3.", en)).toBe(
            "After 30, rook c2, you played 30, Black, f3.",
        );
        expect(spokenText("Remaining time: 2:28.", en)).toBe(
            "Remaining time: 2 minutes 28 seconds.",
        );
        expect(spokenText("Evaluation: −9.18 → −7.19.", en)).toBe(
            "Evaluation: minus 9.2, then minus 7.2.",
        );
        expect(spokenText("**10. Comparison with Game 8 — an important distinction**", en)).toBe(
            "10, Comparison with Game 8, an important distinction",
        );
    });

    it("reads the same in German, with German letters, words and decimal comma", () => {
        const de = words("de");
        expect(spokenText("Nach 30.Tc2 spieltest du 30...f3.", de)).toBe(
            "Nach 30, Turm c2 spieltest du 30, Schwarz, f3.",
        );
        expect(spokenText("Besser war Sxf3+ oder Nxf3.", de)).toBe(
            "Besser war Springer schlägt f3, Schach oder Springer schlägt f3.",
        );
        expect(spokenText("Bewertung: −9.18 → +0.35", de)).toBe(
            "Bewertung: minus 9,2, dann plus 0,4",
        );
        expect(spokenText("Restzeit 1:02:05", de)).toBe("Restzeit 1 hours 2 Minuten 5 Sekunden");
    });

    it("keeps the side of a mate score", () => {
        const en = words("en");
        expect(spokenText("The engine sees #-3 here, not #3 or M5.", en)).toBe(
            "The engine sees Black mates in 3 here, not White mates in 3 or White mates in 5.",
        );
        // A mating move is a move, not a score.
        expect(spokenText("Qh7# ends it.", en)).toBe("queen h7, checkmate ends it.");
    });

    it("reads castling, promotion and links by their label", () => {
        const en = words("en");
        expect(spokenText("Then O-O-O and e8=Q+.", en)).toBe(
            "Then castles queenside and e8, promotes to queen, check.",
        );
        expect(spokenText("Both 0-0 and 12.0-0-0 work.", en)).toBe(
            "Both castles kingside and 12, castles queenside work.",
        );
        expect(spokenText("See [the game](https://example.com) and *this* idea.", en)).toBe(
            "See the game and this idea.",
        );
    });

    it("leaves plain numbers and words alone", () => {
        const en = words("en");
        expect(spokenText("You won 30 games in 2024.", en)).toBe("You won 30 games in 2024.");
    });

    it.each([
        // Thousands lose their separator, one decimal mark is rounded.
        ["en", "12,450 games", "12450 games"],
        ["en", "1,204 of 1,234,567", "1204 of 1234567"],
        ["en", "rated 1,850.", "rated 1850."],
        ["en", "1,204.56 points", "1204.6 points"],
        ["en", "1.500 pawns", "1.5 pawns"],
        ["en", "0,125 or 0.125", "0.1 or 0.1"],
        ["de", "12.450 Partien", "12450 Partien"],
        ["de", "1.850 und 1.500", "1850 und 1500"],
        ["de", "1.204,56 Punkte", "1204,6 Punkte"],
        ["de", "0.125 oder −9.18", "0,1 oder minus 9,2"],
        // Dates and versions stay.
        ["de", "am 21.12.2026 und 03.04.2026", "am 21.12.2026 und 03.04.2026"],
        ["de", "am 03.04. und am 21.12. gespielt", "am 03.04. und am 21.12. gespielt"],
        ["de", "am 21.12., vom 1.12. bis 3.12.", "am 21.12., vom 1.12. bis 3.12."],
        ["de", "Finale (21.12.) am 03.04", "Finale (21.12.) am 03.04"],
        ["en", "It was 1.12.", "It was 1.1."],
        ["en", "Studio 1.12.3", "Studio 1.12.3"],
        ["en", "build 1.204.56", "build 1.204.56"],
        ["en", "2026-12-21", "2026-12-21"],
        // Behind an arrow, a dash or a quotation mark as well; a sign is said.
        ["en", "1,850→1,920 (+62)", "1850, then 1920 (plus 62)"],
        ["en", "1,200-1,500 or ~1,850", "1200-1500 or ~1850"],
        ["en", "~−9.18, 1.25−0.35", "~minus 9.2, 1.3−0.4"],
        ["en", "eval:+0.35, eval:−9.18", "eval:plus 0.4, eval:minus 9.2"],
        ["en", "1. e4:+0.35, Game 1:−0.5", "1, e4:plus 0.4, Game 1:minus 0.5"],
        ["de", "Partie 1:+1.5.", "Partie 1:plus 1,5."],
        ["de", "Stand:+1.5.", "Stand:plus 1,5."],
        ["de", "am 21.12.-22.12.", "am 21.12.-22.12."],
        ["de", "1.200–1.500, „1.850“", "1200, 1500, „1850“"],
        // A word makes a time of day; without one it is a clock.
        ["en", "at 18:30", "at 18:30"],
        ["en", "18:30 to 8:15 p.m.", "18:30 to 8:15 p.m."],
        ["en", "with 2:28 at 18:30", "with 2 minutes 28 seconds at 18:30"],
        ["en", "left 18:30", "left 18 minutes 30 seconds"],
        ["en", "at 1:02:05", "at 1 hours 2 minutes 5 seconds"],
        ["en", "What 2:28 means", "What 2 minutes 28 seconds means"],
        ["de", "um 18:30, dann 20:15 Uhr", "um 18:30, dann 20:15 Uhr"],
        ["de", "9.30 bis 10.15 Uhr", "9.30 bis 10.15 Uhr"],
        ["de", "um 0.35 besser", "um 0,4 besser"],
        // A numbered line pauses after its number, a date does not.
        ["de", "1. Entwickle", "1, Entwickle"],
        ["de", "21. Dezember 2026", "21. Dezember 2026"],
        // Right before as well.
        ["en", "12.Nf3 1...c5", "12, knight f3 1, Black, c5"],
        ["en", "32.Qh7#", "32, queen h7, checkmate"],
        ["en", "+0.35", "plus 0.4"],
        ["en", "3.5/7 and 54.3%", "3.5/7 and 54.3%"],
        ["en", "1-0, 1/2-1/2, 15+10, 1850, 3rd", "1-0, 1/2-1/2, 15+10, 1850, 3rd"],
    ] as const)("says numbers, dates and times (%s): %s", (language, written, spoken) => {
        expect(spokenText(written, words(language))).toBe(spoken);
    });

    it('takes a French time after a bare "de" for a clock', () => {
        const french = { ...words("en"), numberLocale: "fr" };
        expect(spokenText("plus de 2:28", french)).toBe("plus de 2 minutes 28 seconds");
    });

    it("finds its words for every language with a voice", () => {
        for (const [language, time] of [
            ["es", "a las 18:30"],
            ["fr", "de 18:30 à 20:15"],
            ["fr", "à 18:30"],
            ["it", "alle 18:30"],
            ["pt", "às 18:30"],
            ["it", "dalle 18:30 alle 20:15"],
            ["nl", "18:30 tot 20:15 uur"],
            ["nb", "kl. 18:30"],
            ["pl", "o 18:30"],
            ["pt", "das 18:30 às 20:15"],
            ["ru", "в 18:30"],
            ["tr", "saat 18:30"],
            ["uk", "о 18:30"],
            ["zh", "明天在 18:30 到 20:15"],
        ]) {
            expect(spokenText(time, { ...words("en"), numberLocale: language })).toBe(time);
        }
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

    describe("sentences", () => {
        const spoken = (text: string, language: "en" | "de") =>
            answerSpeechChunks(
                [{ type: "text", text }],
                START,
                words(language),
                noLink,
                noExtras,
                rootHalfMoves,
            ).map((chunk) => chunk.text);

        it.each([
            ["de", "Am 21. Dezember war es gut."],
            ["de", "Im 38. Zug der 3. Runde."],
            ["de", "Am 21.12. gespielt."],
            ["de", "Am 21.12. Turnier."],
            ["de", "Zum Beispiel z. B. Nr. 1 mit ca. 0,5 Bauern."],
            ["en", "It ended at 8:15 p.m. on the 3. day."],
            ["en", "Dr. Tarrasch vs. Lasker, e.g. B. Spassky in No. 1."],
        ] as const)("go on after ordinals and abbreviations (%s): %s", (language, text) => {
            expect(spoken(text, language)).toEqual([text]);
        });

        it("go on after the abbreviations of every other language", () => {
            for (const [language, text] of [
                ["es", "La Sra. Polgar, núm. 1, p. ej. Anna."],
                ["fr", "Le Dr. Tarrasch, env. 30."],
                ["it", "Il Dott. Rossi, ca. 30."],
                ["nl", "Bijv. Anna, nr. 1."],
                ["nb", "F. eks. Anna, kl. 9."],
                ["pl", "Np. Anna, godz. 9."],
                ["pt", "O Sr. Silva, aprox. 30."],
                ["ru", "Напр. Анна, см. 30."],
                ["tr", "Örn. Anna vs. Ben."],
                ["uk", "Напр. Анна, див. 30."],
            ]) {
                const chunks = answerSpeechChunks(
                    [{ type: "text", text }],
                    START,
                    { ...words("en"), numberLocale: language },
                    noLink,
                    noExtras,
                    rootHalfMoves,
                );
                expect(chunks.map((chunk) => chunk.text)).toEqual([text]);
            }
        });

        it("still end where they end", () => {
            expect(spoken("It ended at 8:15 p.m. 1. e4 is best.", "en")).toEqual([
                "It ended at 8:15 p.m.",
                "1, e4 is best.",
            ]);
            expect(spoken("It ended at 8:15 p.m. Then you won by 2.5. Good.", "en")).toEqual([
                "It ended at 8:15 p.m.",
                "Then you won by 2.5.",
                "Good.",
            ]);
            expect(spoken("It was bad. Why?", "en")).toEqual(["It was bad.", "Why?"]);
            expect(spoken("No. You won 12. Your clock had 2:28. Good.", "en")).toEqual([
                "No.",
                "You won 12.",
                "Your clock had 2 minutes 28 seconds.",
                "Good.",
            ]);
            expect(spoken("Es war 2026. Dann +0.35. Gut. 1. e4 ist besser.", "de")).toEqual([
                "Es war 2026.",
                "Dann plus 0,4.",
                "Gut.",
                "1, e4 ist besser.",
            ]);
        });

        it("keep a link's label whole and as it is, but for its moves", () => {
            const chunks = answerSpeechChunks(
                [
                    { type: "text", text: "See " },
                    {
                        type: "game",
                        game: {} as Extract<PersonalSegment, { type: "game" }>["game"],
                    },
                    { type: "text", text: ". Then 1.25." },
                ],
                START,
                words("en"),
                () => "Dr. No. 1.25 – Rep, 12.Nf3",
                noExtras,
                rootHalfMoves,
            );
            expect(chunks.map((chunk) => chunk.text)).toEqual([
                "See Dr. No. 1.25, Rep, 12, knight f3 .",
                "Then 1.3.",
            ]);
        });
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

        it("holds a German date, a time of day and a link", () => {
            const text =
                "Am 21. Dezember um 2:28 Uhr. **Gut, z. B. 12.450.** Um 9.30 bis 10.15 Uhr.";
            expect(places([{ type: "text", text }], "de")).toEqual([
                ["Am 21. Dezember um 2:28 Uhr."],
                ["**Gut, z. B. 12.450.**"],
                ["Um 9.30 bis 10.15 Uhr."],
                [],
            ]);
            const segments: PersonalSegment[] = [
                { type: "text", text: "Gut. Im 38. " },
                { type: "game", game: {} as Extract<PersonalSegment, { type: "game" }>["game"] },
                { type: "text", text: " war es. Ja." },
            ];
            expect(places(segments, "de")).toEqual([
                ["Gut."],
                ["Im 38. ", 1, " war es."],
                ["Ja."],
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
                // The link is said whole, whatever full stops its words have.
                ["See ", 5, " now."],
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

    it("marks a long run without spaces with each of its chunks", () => {
        const chunks = answerSpeechChunks(
            [{ type: "text", text: "x".repeat(500) }],
            START,
            words("en"),
            noLink,
            noExtras,
            rootHalfMoves,
        );
        const whole = [{ segment: 0, text: { start: 0, end: 500 } }];
        expect(chunks.map((chunk) => chunk.source)).toEqual([whole, whole]);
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
