import { createStore } from "jotai";
import { beforeEach, describe, expect, test, vi } from "vitest";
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
const NEW_KEY = "personal-coach-notice-accepted-v9";

/** Loads `./personalCoach` again, as a restart does, so its atom reads storage on init. */
async function loadPersonalCoachAfterRestart() {
    vi.resetModules();
    return import("./personalCoach");
}

beforeEach(() => {
    localStorage.clear();
});

describe("personal coach notice acceptance (steps 3c, 4, 4b, 5a, 5b, 5c, 6 and 8)", () => {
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

    test("the notice names the notebook entries the notes import compares with (step 8)", () => {
        expect(enUS.translation["PersonalCoach.Notice.OnStart.ImportNotes"]).toContain(
            "the titles and beginnings of the principles, lessons and notes already in your notebook",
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
    });

    test("the notice names the games the Coach looks up and everything at an analysis board", () => {
        const notice = noticeText();
        expect(notice).toContain(
            "their moves, your comments in them, their review and your game note",
        );
        expect(notice).toContain("the game with your comments");
        expect(notice).toContain("What your repertoire files play from that position");
        expect(notice).toContain("The review of the game and your game note for it");
        expect(notice).toContain(
            "What the engine and your reference database on this computer say about the position",
        );
    });

    test("the notice names the ratings and the training materials it sends, and the introduction names both", () => {
        const notice = noticeText();
        expect(notice).toContain("Your training materials with their notes");
        expect(notice).toContain("the time logged with it");
        expect(notice).toContain("with the material of each session");
        expect(notice).toContain("both players' ratings");
        expect(notice).toContain("your newest rating for each site and time control");
        const intro = enUS.translation["PersonalCoach.Intro.Body"];
        expect(intro).toContain("training plan and materials");
        expect(intro).toContain("with their ratings");
    });
});
