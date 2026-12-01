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
const NEW_KEY = "personal-coach-notice-accepted-v8";

/** Loads `./personalCoach` again, as a restart does, so its atom reads storage on init. */
async function loadPersonalCoachAfterRestart() {
    vi.resetModules();
    return import("./personalCoach");
}

beforeEach(() => {
    localStorage.clear();
});

describe("personal coach notice acceptance (steps 3c, 4, 4b, 5a, 5b, 5c and 6)", () => {
    test("an acceptance stored under an earlier key is not read", async () => {
        localStorage.setItem(OLD_KEY, JSON.stringify(["conn-1"]));
        localStorage.setItem(V2_KEY, JSON.stringify(["conn-1"]));
        localStorage.setItem(V3_KEY, JSON.stringify(["conn-1"]));
        localStorage.setItem(V4_KEY, JSON.stringify(["conn-1"]));
        localStorage.setItem(V5_KEY, JSON.stringify(["conn-1"]));
        localStorage.setItem(V6_KEY, JSON.stringify(["conn-1"]));
        // Accepted under step 5c's text: asked once more for the files of materials (step 6).
        localStorage.setItem(V7_KEY, JSON.stringify(["conn-1"]));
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
    });

    test("the notice names the parts of an attached file a question sends, with its name", () => {
        const notice = enUS.translation["PersonalCoach.Notice.Body"];
        expect(notice).toContain(
            "When a question needs a file you attached to a training material, the Coach reads parts of it, and those parts are sent to {{provider}} together with the file's name.",
        );
    });

    test("the notice names the pictures of an imported document a reading sends", () => {
        const notice = enUS.translation["PersonalCoach.Notice.Body"];
        expect(notice).toContain(
            "When you ask for the position of a picture from an imported document, that picture is sent to {{provider}}.",
        );
    });

    test("the notice names the annotated games a reading sends", () => {
        const notice = enUS.translation["PersonalCoach.Notice.Body"];
        expect(notice).toContain("When you read your annotated games into game notes");
        expect(notice).toContain(
            "each game you choose is sent to {{provider}} with your comments, one game at a time, once you start the reading",
        );
    });

    test("the notice names the notes an import sends", () => {
        const notice = enUS.translation["PersonalCoach.Notice.Body"];
        expect(notice).toContain("When you import notes into your notebook");
        expect(notice).toContain("part by part, once you start the reading");
    });

    test("the notice names the games the Coach looks up and what it then sends", () => {
        const notice = enUS.translation["PersonalCoach.Notice.Body"];
        expect(notice).toContain("When you ask about games you played");
        expect(notice).toContain("looks them up among your reviewed games");
        expect(notice).toContain(
            "their moves, your comments in them, their review and your game note for them",
        );
    });

    test("the notice names everything the Coach receives at an analysis board", () => {
        const notice = enUS.translation["PersonalCoach.Notice.Body"];
        expect(notice).toContain("When you ask from an analysis board");
        expect(notice).toContain("the position");
        expect(notice).toContain("the game with your comments");
        expect(notice).toContain("what your repertoire files play from that position");
        expect(notice).toContain("the review of the game and your game note for it");
        expect(notice).toContain(
            "what the engine and your reference database on this computer say about the position",
        );
    });

    test("the notice names the ratings and the training materials it sends, and the introduction names both", () => {
        const notice = enUS.translation["PersonalCoach.Notice.Body"];
        expect(notice).toContain("your training materials with their notes");
        expect(notice).toContain("the time logged with it");
        expect(notice).toContain("with the material of each session");
        expect(notice).toContain("both players' ratings");
        expect(notice).toContain("on Lichess, on Chess.com or elsewhere");
        expect(notice).toContain("your newest rating for each site and time control");
        const intro = enUS.translation["PersonalCoach.Intro.Body"];
        expect(intro).toContain("training plan and materials");
        expect(intro).toContain("with their ratings");
    });
});
