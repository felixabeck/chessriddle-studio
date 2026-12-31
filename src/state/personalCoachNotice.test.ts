import { createStore } from "jotai";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { StudioSettingKey } from "@/bindings/generated";
import { supportedLocales } from "@/i18n";
import { shippedCatalogues } from "@/tests/catalogues";
import enGB from "@/translation/en-GB.json";
import enUS from "@/translation/en-US.json";

vi.mock("@/platform/tauri", () => ({ tauri: {} }));

const OLD_KEY = "personal-coach-notice-accepted";
const V2_KEY = "personal-coach-notice-accepted-v2";
const V3_KEY = "personal-coach-notice-accepted-v3";
const V4_KEY = "personal-coach-notice-accepted-v4";
const V5_KEY = "personal-coach-notice-accepted-v5";
const V6_KEY = "personal-coach-notice-accepted-v6";
const V7_KEY = "personal-coach-notice-accepted-v7";
const V8_KEY = "personal-coach-notice-accepted-v8";
const V9_KEY = "personal-coach-notice-accepted-v9";
const V10_KEY = "personal-coach-notice-accepted-v10";
const V11_KEY = "personal-coach-notice-accepted-v11";
const V12_KEY = "personal-coach-notice-accepted-v12";
const V13_KEY = "personal-coach-notice-accepted-v13";
const V14_KEY = "personal-coach-notice-accepted-v14";
const V15_KEY = "personal-coach-notice-accepted-v15";
const V16_KEY = "personal-coach-notice-accepted-v16";
const V17_KEY = "personal-coach-notice-accepted-v17";
const V18_KEY = "personal-coach-notice-accepted-v18";
const V19_KEY = "personal-coach-notice-accepted-v19";
const V20_KEY = "personal-coach-notice-accepted-v20";
const V21_KEY = "personal-coach-notice-accepted-v21";
const V22_KEY = "personal-coach-notice-accepted-v22";
const V23_KEY = "personal-coach-notice-accepted-v23";
const V24_KEY = "personal-coach-notice-accepted-v24";
const V25_KEY = "personal-coach-notice-accepted-v25";
const V26_KEY = "personal-coach-notice-accepted-v26";
const V27_KEY = "personal-coach-notice-accepted-v27";
const V28_KEY = "personal-coach-notice-accepted-v28";
const V29_KEY = "personal-coach-notice-accepted-v29";
const V30_KEY = "personal-coach-notice-accepted-v30";
const NEW_KEY = "personal-coach-notice-accepted-v31";

/** Loads `./personalCoach` again, as a restart does, so its atom reads storage on init. */
async function loadPersonalCoachAfterRestart() {
    vi.resetModules();
    return import("./personalCoach");
}

beforeEach(() => {
    localStorage.clear();
});

describe("personal coach notice acceptance (steps 3c, 4, 4b, 5a, 5b, 5c, 6, 8, 18, 19, 20 and 21)", () => {
    test("an acceptance stored under an earlier key is not read", async () => {
        localStorage.setItem(OLD_KEY, JSON.stringify(["conn-1"]));
        localStorage.setItem(V2_KEY, JSON.stringify(["conn-1"]));
        localStorage.setItem(V3_KEY, JSON.stringify(["conn-1"]));
        localStorage.setItem(V4_KEY, JSON.stringify(["conn-1"]));
        localStorage.setItem(V5_KEY, JSON.stringify(["conn-1"]));
        localStorage.setItem(V6_KEY, JSON.stringify(["conn-1"]));
        localStorage.setItem(V7_KEY, JSON.stringify(["conn-1"]));
        // Accepted under step 6's text: asked once more for the notebook entries the notes
        // import's comparison sends (step 8).
        localStorage.setItem(V8_KEY, JSON.stringify(["conn-1"]));
        // Accepted under step 8's text: asked once more for the profile, the overview and the
        // repertoire, practice and database look-ups (step 18).
        localStorage.setItem(V9_KEY, JSON.stringify(["conn-1"]));
        // Accepted under step 18's text: asked once more for the chess background (step 19).
        localStorage.setItem(V10_KEY, JSON.stringify(["conn-1"]));
        // Accepted under step 20's text: asked once more for calendar dates and tasks (step 20).
        localStorage.setItem(V12_KEY, JSON.stringify(["conn-1"]));
        // Accepted under step 21's text: asked once more for the tracking-sheet import.
        localStorage.setItem(V13_KEY, JSON.stringify(["conn-1"]));
        // Accepted under the tracking-sheet text: asked once more for the pictures of a question.
        localStorage.setItem(V14_KEY, JSON.stringify(["conn-1"]));
        // Accepted under the pictures text: asked once more for the procedures index.
        localStorage.setItem(V15_KEY, JSON.stringify(["conn-1"]));
        // Accepted under the procedures text: asked once more for the practice sessions.
        localStorage.setItem(V16_KEY, JSON.stringify(["conn-1"]));
        // Accepted under the practice-sessions text: asked once more for a document's pictures.
        localStorage.setItem(V17_KEY, JSON.stringify(["conn-1"]));
        // Accepted under the diagrams text: asked once more for the puzzle records and notes.
        localStorage.setItem(V18_KEY, JSON.stringify(["conn-1"]));
        // Accepted under the puzzle-records text: asked once more for the account's connection.
        localStorage.setItem(V19_KEY, JSON.stringify(["conn-1"]));
        // Accepted under the training-options text: asked once more for the coordinates rounds.
        localStorage.setItem(V20_KEY, JSON.stringify(["conn-1"]));
        // Accepted under the coordinates text: asked once more for a training session's results.
        localStorage.setItem(V21_KEY, JSON.stringify(["conn-1"]));
        // Accepted under the opening-books text: asked once more for ChessDB's evaluations.
        localStorage.setItem(V28_KEY, JSON.stringify(["conn-1"]));
        // Accepted before the Coach explained Studio: asked once more for the setup facts it reads.
        localStorage.setItem(V29_KEY, JSON.stringify(["conn-1"]));
        // Accepted before jobs: asked once more, as a job sends chapter after chapter by itself.
        localStorage.setItem(V30_KEY, JSON.stringify(["conn-1"]));
        const { personalCoachNoticeAcceptedAtom, PERSONAL_COACH_NOTICE_ACCEPTED_KEY } =
            await loadPersonalCoachAfterRestart();
        expect(PERSONAL_COACH_NOTICE_ACCEPTED_KEY).toBe(NEW_KEY);
        expect(createStore().get(personalCoachNoticeAcceptedAtom)).toEqual([]);
    });

    test("an acceptance under the new key is read, and a new acceptance is stored under it", async () => {
        localStorage.setItem(NEW_KEY, JSON.stringify(["conn-1"]));
        const { personalCoachNoticeAcceptedAtom, withPersonalCoachNoticeAccepted } =
            await loadPersonalCoachAfterRestart();
        const store = createStore();
        expect(store.get(personalCoachNoticeAcceptedAtom)).toEqual(["conn-1"]);
        store.set(
            personalCoachNoticeAcceptedAtom,
            withPersonalCoachNoticeAccepted(store.get(personalCoachNoticeAcceptedAtom), "conn-2"),
        );
        expect(JSON.parse(localStorage.getItem(NEW_KEY)!)).toEqual(["conn-1", "conn-2"]);
        expect(localStorage.getItem(OLD_KEY)).toBeNull();
        expect(localStorage.getItem(V2_KEY)).toBeNull();
        expect(localStorage.getItem(V3_KEY)).toBeNull();
        expect(localStorage.getItem(V4_KEY)).toBeNull();
        expect(localStorage.getItem(V5_KEY)).toBeNull();
        expect(localStorage.getItem(V6_KEY)).toBeNull();
        expect(localStorage.getItem(V7_KEY)).toBeNull();
        expect(localStorage.getItem(V8_KEY)).toBeNull();
        expect(localStorage.getItem(V9_KEY)).toBeNull();
        expect(localStorage.getItem(V10_KEY)).toBeNull();
        expect(localStorage.getItem(V12_KEY)).toBeNull();
        expect(localStorage.getItem(V13_KEY)).toBeNull();
        expect(localStorage.getItem(V14_KEY)).toBeNull();
        expect(localStorage.getItem(V15_KEY)).toBeNull();
        expect(localStorage.getItem(V16_KEY)).toBeNull();
    });

    /** Every English text of the notice (opening, headings, items, closing), in key order. */
    function noticeText(): string {
        const catalogue = enUS.translation as Record<string, string>;
        return Object.entries(catalogue)
            .filter(([key]) => key.startsWith("PersonalCoach.Notice."))
            .map(([, value]) => value)
            .join("\n");
    }

    test("the notice is set in sections and the earlier one-paragraph text is gone", () => {
        const catalogue = enUS.translation as Record<string, string>;
        expect(catalogue["PersonalCoach.Notice.Body"]).toBeUndefined();
        for (const heading of [
            "PersonalCoach.Notice.EveryQuestion.Title",
            "PersonalCoach.Notice.LookUp.Title",
            "PersonalCoach.Notice.Board.Title",
            "PersonalCoach.Notice.OnStart.Title",
        ]) {
            expect(catalogue[heading]).toBeTruthy();
        }
        expect(catalogue["PersonalCoach.Notice.Intro"]).toContain("{{provider}}");
    });

    test("the notice names the profile, the overview and the repertoire, practice and database look-ups (step 18)", () => {
        const t = enUS.translation;
        expect(t["PersonalCoach.Notice.EveryQuestion.Profile"]).toContain(
            "Your profile in your own words",
        );
        // Step 21: the chess background is a look-up; every question names only whether one is
        // saved, how long it is and when it last changed, and the notebook map.
        expect(t["PersonalCoach.Notice.EveryQuestion.Profile"]).toContain(
            "whether you saved a chess background, how long it is and when it last changed",
        );
        expect(t["PersonalCoach.Notice.LookUp.Background"]).toBe("Your chess background");
        expect(t["PersonalCoach.Notice.EveryQuestion.Notes"]).toContain("a map of your notebook");
        expect(t["PersonalCoach.Notice.EveryQuestion.Notes"]).toContain(
            "an index of your procedures with title and when to use",
        );
        expect(t["PersonalCoach.Notice.Closing"]).toBe(
            "The Coach keeps its own memory of you in your profile and its notes. It can also change your notebook, your games and repertoires, your training, Studio's settings and which player names count as yours. You can undo its changes, except a new repertoire file, settings and which games count as yours, which you change back yourself.",
        );
        // Step 20: the calendar's dates and the training tasks.
        expect(t["PersonalCoach.Notice.EveryQuestion.Calendar"]).toContain(
            "Your calendar dates with title, kind, dates, times and place",
        );
        expect(t["PersonalCoach.Notice.EveryQuestion.Calendar"]).toContain(
            "your training tasks with day, title, minutes, area, training material, whether done and your comment",
        );
        expect(t["PersonalCoach.Notice.EveryQuestion.Overview"]).toContain(
            "your practice state, and the names of your databases",
        );
        expect(t["PersonalCoach.Notice.Board.Position"]).toBe(
            "The position and the game with your comments, arrows and marked squares",
        );
        expect(t["PersonalCoach.Notice.LookUp.Repertoire"]).toBe(
            "Lines of your repertoire with your comments, arrows and marked squares, and your practice results",
        );
        expect(t["PersonalCoach.Notice.LookUp.Databases"]).toContain(
            "except those you switched off, and the opponent preparation built from them",
        );
    });

    test("the notice names ChessDB's evaluations of the repertoire", () => {
        expect(enUS.translation["PersonalCoach.Notice.LookUp.RepertoireCheck"]).toBe(
            "When you ask for a ChessDB check of your repertoire: ChessDB's evaluations of your moves and of its best moves, and the moves you keep on purpose",
        );
    });

    test("the notice names the engine's answers and what a job sends by itself", () => {
        const t = enUS.translation;
        expect(t["PersonalCoach.Notice.LookUp.Engine"]).toContain("the engine on this computer");
        expect(t["PersonalCoach.Notice.OnStart.Job"]).toContain(
            "the text of each chapter or game in it, one after the other, without asking again",
        );
    });

    test("the notice names the notebook entries the notes import compares with (step 8)", () => {
        expect(enUS.translation["PersonalCoach.Notice.OnStart.ImportNotes"]).toContain(
            "the titles and beginnings of the principles, lessons and notes already in your notebook",
        );
    });

    test("the notice names the practice sessions looked up and the one sent for feedback", () => {
        expect(enUS.translation["PersonalCoach.Notice.LookUp.PracticeSessions"]).toBe(
            "Your practice sessions in repertoire Practice, ChessRiddle Training, the offline puzzles and the endgame trainer: the positions, your answers, retries, hints, shown solutions and response times. For puzzles also the ratings, every line you submitted and your own notes. For coordinates rounds the score, the missed squares and the settings. For a training session also its plan, the results of each part and your rating changes",
        );
        expect(enUS.translation["PersonalCoach.Notice.OnStart.PracticeFeedback"]).toBe(
            'Feedback from the Coach: the practice session you send, with its positions, answers, retries, hints, shown solutions and response times. For puzzles also the ratings, every line you submitted and your own notes. For coordinates rounds the score, the missed squares and the settings. For a training session also its plan, the results of each part and your rating changes. With "Always ask the Coach after a session" on, every repertoire Practice session is sent when it ends',
        );
        expect(noticeText()).toContain("Your practice sessions in repertoire Practice");
    });

    test("the practice item names the setting that sends every session, by its label, in every language", () => {
        const without = shippedCatalogues().filter(({ translation }) => {
            const label = translation["Board.Practice.CoachFeedbackAlways"];
            return (
                !label ||
                !translation["PersonalCoach.Notice.OnStart.PracticeFeedback"]?.includes(label)
            );
        });
        expect(without.map(({ locale }) => locale)).toEqual([]);
    });

    test("the book's notice names the next page in every language", () => {
        expect(enUS.translation["Book.Notice.Body"]).toContain(
            "the book's page, and the next one when the text may go on there, to read its moves",
        );
        const next =
            /next|nächste|siguiente|suivante|successiva|berikutnya|neste|volgende|następna|seguinte|sonraki|наступная|наступна|следующая|अगला|次の|다음|下一/;
        const without = shippedCatalogues().filter(
            ({ translation }) => !next.test(translation["Book.Notice.Body"] ?? ""),
        );
        expect(without.map(({ locale }) => locale)).toEqual([]);
    });

    test("the notice names the offline puzzles, the endgame trainer and Studio's settings in every language", () => {
        const sessions = "PersonalCoach.Notice.LookUp.PracticeSessions";
        const settings = "PersonalCoach.Notice.LookUp.Settings";
        expect(enUS.translation[settings]).toBe(
            "Studio's settings for display, language, spell checking, tabs, board, engine start, sound, reading aloud, saving, notation, repertoire depth, practice, puzzles, game report and automatic review, when your question is about them or you ask to change one",
        );
        const texts = shippedCatalogues().map(({ locale, translation }) => ({
            english: locale.startsWith("en-"),
            sessions: translation[sessions] ?? "",
            settings: translation[settings] ?? "",
        }));
        expect(texts.filter(({ settings }) => !settings.includes("Studio"))).toEqual([]);
        // Every language but the two English ones has texts of its own.
        for (const key of ["sessions", "settings"] as const) {
            const translated = texts.filter(({ english }) => !english).map((text) => text[key]);
            const english =
                key === "sessions" ? enUS.translation[sessions] : enUS.translation[settings];
            expect(new Set([english, ...translated]).size).toBe(supportedLocales.length - 1);
        }
        expect(noticeText()).toContain("the offline puzzles and the endgame trainer");
        expect(noticeText()).toContain("Studio's settings for display, language, spell checking");
    });

    test("the notice names the group of every setting the Coach reads (f-20261230-113)", () => {
        const key = "PersonalCoach.Notice.LookUp.Settings";
        // Typed by the setting keys: a new setting does not compile here before its group is named.
        const groups: Record<StudioSettingKey, string> = {
            fontSize: "display",
            pieceSize: "display",
            pieceSet: "board",
            boardImage: "board",
            boardWoodTexture: "board",
            boardBorder: "board",
            boardBorderColor: "board",
            showCoordinates: "board",
            boardAnimationSpeed: "board",
            theme: "display",
            language: "language",
            nativeTitleBar: "display",
            restoreOpenTabs: "tabs",
            spellCheck: "spell checking",
            moveMethod: "board",
            moveInput: "board",
            autoPromote: "board",
            flipBoardAfterMove: "board",
            showDests: "board",
            moveHighlight: "board",
            lastMoveHighlightColor: "board",
            lastMoveHighlightOpacity: "board",
            showArrows: "board",
            showVariationArrows: "board",
            snapArrows: "board",
            showConsecutiveArrows: "board",
            eraseDrawablesOnClick: "board",
            enableBoardScroll: "board",
            chooseVariation: "board",
            previewBoardOnHover: "board",
            hidePreviewMoves: "board",
            autoSave: "saving",
            materialDisplay: "board",
            defaultPanelTab: "board",
            defaultRepertoirePanelTab: "board",
            engineStart: "engine start",
            soundVolume: "sound",
            soundCollection: "sound",
            moveNotation: "notation",
            practiceGrading: "practice",
            practiceNewPerSession: "practice",
            practiceTrainMinutes: "practice",
            practiceCoachFeedback: "practice",
            repertoireDepth: "repertoire depth",
            hidePuzzleRating: "puzzles",
            progressivePuzzles: "puzzles",
            puzzleRatingRange: "puzzles",
            replyPace: "puzzles",
            jumpToNextPuzzle: "puzzles",
            trackPuzzleTime: "puzzles",
            askPuzzleNote: "puzzles",
            coachReadAloud: "reading aloud",
            coachVoiceSpeed: "reading aloud",
            automaticReview: "automatic review",
            automaticReviewOlderGames: "automatic review",
            automaticReviewStrength: "automatic review",
            betterLines: "game report",
            reportMarks: "game report",
        };
        const named = [...new Set(Object.values(groups))];
        const listed = enUS.translation[key]
            .replace("Studio's settings for ", "")
            .replace(/, when your question.*$/, "")
            .split(/, | and /);
        expect([...listed].sort()).toEqual([...named].sort());
        expect(enGB.translation[key]).toBe(enUS.translation[key]);
        // The other languages list exactly as many groups. "And" joins the last two without a
        // comma; most languages have one comma more, before "when your question".
        const extraCommas: Record<string, number> = {
            "ko-KR": 0,
            "tr-TR": 0,
            "zh-CN": 0,
            "zh-TW": 0,
            "id-ID": 2,
            "ja-JP": 3,
        };
        const wrong = shippedCatalogues()
            .map(({ locale, translation }) => ({
                locale,
                groups:
                    (translation[key] ?? "").split(/[,、・]/).length +
                    1 -
                    (extraCommas[locale] ?? 1),
            }))
            .filter(({ groups }) => groups !== listed.length);
        expect(wrong).toEqual([]);
    });

    test.each([
        [
            "PersonalCoach.Notice.LookUp.OwnGames",
            "Your own player names, the names of your connected accounts and which databases count as your games, when your question is about them or you ask to change them",
        ],
        [
            "PersonalCoach.Notice.LookUp.OpeningBooks",
            "The names of the ChessBase opening books in your opening explorer and what they hold for a position: the moves with their results, average ratings and marks",
        ],
    ] as const)("the notice names %s in every language", (key, english) => {
        expect(enUS.translation[key]).toBe(english);
        const texts = shippedCatalogues().map(({ locale, translation }) => ({
            english: locale.startsWith("en-"),
            text: translation[key] ?? "",
        }));
        expect(texts.filter(({ text }) => text.length === 0)).toEqual([]);
        // Every language but the two English ones has a text of its own.
        const translated = texts.filter(({ english }) => !english).map(({ text }) => text);
        expect(new Set([enUS.translation[key], ...translated]).size).toBe(
            supportedLocales.length - 1,
        );
        expect(noticeText()).toContain(english);
    });

    test("the notice names the account's puzzles in every language", () => {
        const key = "PersonalCoach.Notice.LookUp.AccountPuzzles";
        expect(enUS.translation[key]).toBe(
            "With a connected ChessRiddle account, your puzzle attempts from the website, the app and Studio on other computers, including rated Duels and finished Arenas: results, ratings, times and why a puzzle failed, and for a puzzle the Coach looks at closely also the position, every line or estimate you submitted and the solution",
        );
        const texts = shippedCatalogues().map(({ locale, translation }) => ({
            english: locale.startsWith("en-"),
            text: translation[key] ?? "",
        }));
        expect(
            texts.filter(({ text }) => !text.includes("ChessRiddle") || !text.includes("Studio")),
        ).toEqual([]);
        // -v25: each one names the Duels and the Arenas.
        const duel = /duel|düello|pojedyn|дуэл|дуел|द्वंद्व|対決|대결|对决|對決/i;
        const arena = /aren|arèn|арен|арэн|अरीना|アリーナ|아레나|竞技场|競技場/i;
        expect(texts.filter(({ text }) => !duel.test(text) || !arena.test(text))).toEqual([]);
        // Every language but the two English ones has a text of its own.
        const translated = texts.filter(({ english }) => !english).map(({ text }) => text);
        expect(new Set([enUS.translation[key], ...translated]).size).toBe(
            supportedLocales.length - 1,
        );
        expect(noticeText()).toContain("your puzzle attempts from the website");
    });

    test("the notice names the look-up of the ChessRiddle account's connection", () => {
        expect(enUS.translation["PersonalCoach.Notice.LookUp.TrainingOptions"]).toBe(
            "Whether a ChessRiddle account is connected, when your question is about how to train",
        );
    });

    test("the notice names the pictures attached to a question, sent with it only", () => {
        expect(enUS.translation["PersonalCoach.Notice.EveryQuestion.Pictures"]).toBe(
            "Pictures you attach to a question, with that question only",
        );
    });

    test("the notice names the conversation with the earlier look-ups (step 7)", () => {
        expect(enUS.translation["PersonalCoach.Notice.EveryQuestion.Conversation"]).toContain(
            "including what the Coach looked up for your previous question",
        );
    });

    test("the notice names an attached file's name, its parts' titles and the parts read (step 6)", () => {
        const file = enUS.translation["PersonalCoach.Notice.LookUp.File"];
        expect(file).toContain("its name");
        expect(file).toContain("the titles of its parts");
        expect(file).toContain("the parts the Coach reads");
        expect(enUS.translation["PersonalCoach.Notice.EveryQuestion.Materials"]).toContain(
            "whether a file is attached",
        );
    });

    test("the notice names the pictures, the annotated games and the notes a reading sends", () => {
        expect(enUS.translation["PersonalCoach.Notice.OnStart.Picture"]).toContain("that picture");
        expect(enUS.translation["PersonalCoach.Notice.OnStart.GameNotes"]).toContain(
            "each game you choose, with your comments, one at a time",
        );
        expect(enUS.translation["PersonalCoach.Notice.OnStart.ImportNotes"]).toContain(
            "the text of your notes, part by part",
        );
        expect(enUS.translation["PersonalCoach.Notice.OnStart.TrackingSheet"]).toContain(
            "the text of your tracking sheet, part by part",
        );
        expect(enUS.translation["PersonalCoach.Notice.OnStart.TrackingSheet"]).toContain(
            "your games are not sent",
        );
    });

    test("the notice names the kinds of mistake sent from a board and with each annotated game, in every language", () => {
        expect(enUS.translation["PersonalCoach.Notice.Board.Review"]).toContain(
            "the names of your kinds of mistake",
        );
        expect(enUS.translation["PersonalCoach.Notice.OnStart.GameNotes"]).toContain(
            "the names of your kinds of mistake",
        );
        const words =
            /kinds of mistake|fehlerarten|tipos de erro|types d'erreur|tipi di errore|गलतियों के प्रकार|jenis kesalahan|ミスの種類|실수 유형|feiltype|soorten fouten|rodzajów błędów|віда[ўв] памылак|видов ошибок|видів помилок|hata tür|错误类型|錯誤類型/i;
        for (const { locale, translation } of shippedCatalogues()) {
            for (const key of [
                "PersonalCoach.Notice.Board.Review",
                "PersonalCoach.Notice.OnStart.GameNotes",
            ]) {
                expect(`${locale} ${translation[key]}`).toMatch(words);
            }
        }
    });

    test("every text on undoing the Coach's changes names what has no undo, in every language", () => {
        const { translation } = enUS;
        expect(translation["PersonalCoach.Notice.Closing"]).toContain(
            "except a new repertoire file, settings and which games count as yours",
        );
        expect(translation["Coach.WriteAccess.Intro"]).toContain(
            "except a new repertoire file and switching the automatic log",
        );
        expect(translation["Coach.WriteAccess.TrainingHint"]).toContain(
            "except switching the automatic log",
        );
        const except =
            /except|außer|salvo|sauf|सिवाय|kecuali|tranne|除き|예외|unntatt|behalve|poza|exceto|кроме|крім|акрамя|hariç|除外/;
        for (const { locale, translation: texts } of shippedCatalogues()) {
            for (const key of [
                "PersonalCoach.Notice.Closing",
                "Coach.WriteAccess.Intro",
                "Coach.WriteAccess.TrainingHint",
            ]) {
                expect(`${locale} ${key} ${texts[key]}`).toMatch(except);
            }
        }
    });

    test("the notice names the games the Coach looks up and everything at an analysis board", () => {
        const notice = noticeText();
        expect(notice).toContain(
            "their moves, your comments in them, their review and your game note",
        );
        expect(notice).toContain("the game with your comments");
        expect(notice).toContain("What your repertoire files play from that position");
        expect(notice).toContain(
            "The review of the game, your game note for it and the names of your kinds of mistake",
        );
        expect(notice).toContain(
            "What the engine and your reference database on this computer say about the position",
        );
    });

    test("the notice names the ratings and the training materials it sends, and the introduction names both", () => {
        const notice = noticeText();
        expect(notice).toContain("Your training materials with their notes");
        expect(notice).toContain("source, series and status, the time logged with each");
        expect(notice).toContain("with the material of each session");
        expect(notice).toContain("both players' ratings");
        expect(notice).toContain("your newest rating for each site and time control");
        const intro = enUS.translation["PersonalCoach.Intro.Body"];
        expect(intro).toContain("training plan and materials");
        expect(intro).toContain("with their ratings");
    });
});

describe("personal coach after a notice change (step 8b)", () => {
    const EARLIER_KEYS = [
        OLD_KEY,
        V2_KEY,
        V3_KEY,
        V4_KEY,
        V5_KEY,
        V6_KEY,
        V7_KEY,
        V8_KEY,
        V9_KEY,
        V10_KEY,
        V11_KEY,
        V12_KEY,
        V13_KEY,
        V14_KEY,
        V15_KEY,
        V16_KEY,
        V17_KEY,
        V18_KEY,
        V19_KEY,
        V20_KEY,
        V21_KEY,
        V22_KEY,
        V23_KEY,
        V24_KEY,
        V25_KEY,
        V26_KEY,
        V27_KEY,
        V28_KEY,
        V29_KEY,
        V30_KEY,
    ];

    /** Every earlier key's stored string, to prove the helpers never write or remove one. */
    function earlierKeysSnapshot(): (string | null)[] {
        return EARLIER_KEYS.map((key) => localStorage.getItem(key));
    }

    async function changedFor(connection: string): Promise<boolean> {
        const { isPersonalCoachNoticeChangedAtom } = await loadPersonalCoachAfterRestart();
        return createStore().get(isPersonalCoachNoticeChangedAtom)(connection);
    }

    test("the key list ends with the current key and names every earlier key, oldest first", async () => {
        const {
            PERSONAL_COACH_NOTICE_KEYS,
            PERSONAL_COACH_NOTICE_ACCEPTED_KEY,
            PERSONAL_COACH_NOTICE_VERSION,
        } = await loadPersonalCoachAfterRestart();
        expect(PERSONAL_COACH_NOTICE_KEYS).toEqual([...EARLIER_KEYS, NEW_KEY]);
        expect(PERSONAL_COACH_NOTICE_ACCEPTED_KEY).toBe(PERSONAL_COACH_NOTICE_KEYS.at(-1));
        expect(PERSONAL_COACH_NOTICE_VERSION).toBe(31);
    });

    test("without any earlier key nothing has changed", async () => {
        const { newestEarlierNoticeAcceptance } = await loadPersonalCoachAfterRestart();
        expect(newestEarlierNoticeAcceptance()).toBeNull();
        expect(await changedFor("conn-1")).toBe(false);
        expect(earlierKeysSnapshot()).toEqual(EARLIER_KEYS.map(() => null));
    });

    test("on under -v16 and not under the current key: changed", async () => {
        localStorage.setItem(V16_KEY, JSON.stringify(["conn-1"]));
        const before = earlierKeysSnapshot();
        expect(await changedFor("conn-1")).toBe(true);
        expect(await changedFor("conn-2")).toBe(false);
        expect(earlierKeysSnapshot()).toEqual(before);
    });

    test("the newest earlier key decides: absent from -v16 but in -v8 is not changed", async () => {
        localStorage.setItem(V16_KEY, JSON.stringify(["conn-2"]));
        localStorage.setItem(V8_KEY, JSON.stringify(["conn-1"]));
        const before = earlierKeysSnapshot();
        expect(await changedFor("conn-1")).toBe(false);
        expect(earlierKeysSnapshot()).toEqual(before);
    });

    test("an empty -v16 (turned off then) decides over -v8: not changed", async () => {
        localStorage.setItem(V16_KEY, JSON.stringify([]));
        localStorage.setItem(V8_KEY, JSON.stringify(["conn-1"]));
        const before = earlierKeysSnapshot();
        const { newestEarlierNoticeAcceptance } = await loadPersonalCoachAfterRestart();
        expect(newestEarlierNoticeAcceptance()).toEqual([]);
        expect(await changedFor("conn-1")).toBe(false);
        expect(earlierKeysSnapshot()).toEqual(before);
    });

    test("a key that cannot be read is passed over, down to the oldest unversioned key", async () => {
        localStorage.setItem(V16_KEY, JSON.stringify(["conn-2"]));
        localStorage.setItem(OLD_KEY, JSON.stringify(["conn-1"]));
        const getItem = Storage.prototype.getItem;
        const spy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
            this: Storage,
            key: string,
        ) {
            if (key === V16_KEY) throw new Error("storage refused");
            return getItem.call(this, key);
        });
        try {
            const { newestEarlierNoticeAcceptance } = await loadPersonalCoachAfterRestart();
            expect(newestEarlierNoticeAcceptance()).toEqual(["conn-1"]);
        } finally {
            spy.mockRestore();
        }
    });

    test("an invalid -v16 is passed over, unrepaired, for -v8", async () => {
        for (const invalid of [
            "not json",
            JSON.stringify({ handles: ["conn-2"] }),
            JSON.stringify(["x".repeat(65)]),
        ]) {
            localStorage.clear();
            localStorage.setItem(V16_KEY, invalid);
            localStorage.setItem(V8_KEY, JSON.stringify(["conn-1"]));
            const before = earlierKeysSnapshot();
            const { newestEarlierNoticeAcceptance } = await loadPersonalCoachAfterRestart();
            expect(newestEarlierNoticeAcceptance()).toEqual(["conn-1"]);
            expect(await changedFor("conn-1")).toBe(true);
            expect(earlierKeysSnapshot()).toEqual(before);
            expect(localStorage.getItem(V16_KEY)).toBe(invalid);
        }
    });

    test("accepted under the current key: not changed", async () => {
        localStorage.setItem(V16_KEY, JSON.stringify(["conn-1"]));
        localStorage.setItem(NEW_KEY, JSON.stringify(["conn-1"]));
        const before = earlierKeysSnapshot();
        expect(await changedFor("conn-1")).toBe(false);
        expect(earlierKeysSnapshot()).toEqual(before);
    });
});
