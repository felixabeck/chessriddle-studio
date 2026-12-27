import { describe, expect, test, vi } from "vitest";
import { Rating, State } from "ts-fsrs";
import type { LessonReview, LessonTrainingItem, NotebookEntry } from "@/bindings";
import { NotebookCommandError } from "@/platform/coach";
import {
    buildLessonQueue,
    createLessonTrainingSessions,
    earliestLessonDue,
    effectiveLessonGroup,
    LESSON_AGAIN_GAP,
    lessonCard,
    lessonPrompt,
    lessonReviewInput,
    sameAsLesson,
    type LessonTrainingApi,
} from "./lessonTraining";

const NOW = new Date(2023, 10, 15, 12).getTime();
const DAY = 86_400_000;
/** The start of the training day `days` after NOW's: from then on a lesson of that day is due. */
const dayStart = (days: number) => new Date(2023, 10, 15 + days, 4).getTime();
const SICILIAN = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
const CASTLE = "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1";

function entry(id: string, patch: Partial<NotebookEntry> = {}): NotebookEntry {
    return {
        id,
        kind: "lesson",
        writer: "user",
        title: `Lesson ${id}`,
        body: "Why the move works.",
        group: null,
        source: null,
        inFocus: false,
        archived: false,
        positionFen: SICILIAN,
        orientation: "black",
        lineSan: ["c5", "Nf3"],
        createdAt: 1000,
        updatedAt: 1000,
        pictureId: null,
        coachChanged: false,
        whenToUse: null,
        sourceId: null,
        contentId: null,
        rowNumberHint: null,
        originLabel: null,
        originWhite: null,
        ...patch,
    };
}

function review(due: number, patch: Partial<LessonReview> = {}): LessonReview {
    return {
        due,
        stability: 3,
        difficulty: 5,
        elapsedDays: 1,
        scheduledDays: 2,
        reps: 2,
        lapses: 0,
        state: "review",
        lastReview: due - 2 * DAY,
        updatedAt: 5000,
        ...patch,
    };
}

function item(id: string, patch: Partial<NotebookEntry> = {}, stored: LessonReview | null = null) {
    return { entry: entry(id, patch), review: stored } satisfies LessonTrainingItem;
}

function storedFrom(
    input: Parameters<LessonTrainingApi["record"]>[0],
    updatedAt = 9000,
): LessonReview {
    return {
        due: input.due,
        stability: input.stability,
        difficulty: input.difficulty,
        elapsedDays: input.elapsedDays,
        scheduledDays: input.scheduledDays,
        reps: input.reps,
        lapses: input.lapses,
        state: input.state,
        lastReview: input.lastReview,
        updatedAt,
    };
}

function sessionsWith(items: LessonTrainingItem[], groups: string[] = [], clock = () => NOW) {
    const api = {
        items: vi.fn(async () => ({ items, groups })),
        record: vi.fn(
            async (
                input: Parameters<LessonTrainingApi["record"]>[0],
                _base: Parameters<LessonTrainingApi["record"]>[1],
            ) => storedFrom(input),
        ),
    };
    return { api, sessions: createLessonTrainingSessions(api, clock) };
}

describe("lesson queue", () => {
    test("due lessons come overdue first, then new ones by creation; later ones wait", () => {
        const items = [
            item("new-late", { createdAt: 3000 }),
            item("due-recent", {}, review(NOW - DAY)),
            item("new-early", { createdAt: 2000 }),
            item("due-old", {}, review(NOW - 5 * DAY)),
            item("future", {}, review(NOW + DAY)),
        ];
        expect(buildLessonQueue(items, null, NOW)).toEqual([
            "due-old",
            "due-recent",
            "new-early",
            "new-late",
        ]);
        expect(buildLessonQueue(items, null, NOW, true)).toEqual([
            "due-old",
            "due-recent",
            "future",
            "new-early",
            "new-late",
        ]);
    });

    test("a lesson of today is due from the morning, one rated Again only at its minute", () => {
        const EVENING = NOW + 6 * 3_600_000;
        const items = [
            item("today", {}, review(EVENING)),
            item("tomorrow", {}, review(EVENING + DAY)),
            item("again", {}, review(NOW + 60_000, { scheduledDays: 0, lastReview: NOW })),
        ];
        expect(buildLessonQueue(items, null, NOW)).toEqual(["today"]);
        expect(earliestLessonDue(items, NOW)).toBe(NOW + 60_000);
        expect(earliestLessonDue(items.slice(0, 2), NOW)).toBe(dayStart(1));
        const withoutLast = [item("tomorrow", {}, review(EVENING + DAY, { lastReview: null }))];
        expect(buildLessonQueue(withoutLast, null, NOW)).toEqual([]);
        expect(earliestLessonDue(withoutLast, NOW)).toBe(dayStart(1));
    });

    test("a group filters and unreadable positions are left out", () => {
        const items = [
            item("a", { group: "Endgames" }),
            item("b", { group: "Openings" }),
            item("bad", { group: "Endgames", positionFen: "not a fen" }),
        ];
        expect(buildLessonQueue(items, "Endgames", NOW)).toEqual(["a"]);
    });

    test("the stored group applies only while lessons still carry it", () => {
        expect(effectiveLessonGroup({ requestedGroup: "Gone", groups: ["Kept"] })).toBeNull();
        expect(effectiveLessonGroup({ requestedGroup: "Kept", groups: ["Kept"] })).toBe("Kept");
    });
});

describe("schedule mapping", () => {
    test("a stored schedule maps to a ts-fsrs card and back unchanged", () => {
        const stored = review(NOW + DAY, { state: "relearning", lapses: 1 });
        const card = lessonCard(stored, new Date(NOW));
        expect(card.state).toBe(State.Relearning);
        expect(card.due.getTime()).toBe(NOW + DAY);
        const back = lessonReviewInput("x", card);
        expect(back).toEqual({
            entryId: "x",
            due: stored.due,
            stability: stored.stability,
            difficulty: stored.difficulty,
            elapsedDays: stored.elapsedDays,
            scheduledDays: stored.scheduledDays,
            reps: stored.reps,
            lapses: stored.lapses,
            state: "relearning",
            lastReview: stored.lastReview,
        });
        for (const state of ["new", "learning", "review"] as const) {
            expect(
                lessonReviewInput("x", lessonCard(review(NOW, { state }), new Date(NOW))).state,
            ).toBe(state);
        }
    });

    test("a lesson never rated starts as a new card without a last review", () => {
        const card = lessonCard(null, new Date(NOW));
        expect(card.state).toBe(State.New);
        expect(lessonReviewInput("x", card).lastReview).toBeNull();
    });
});

describe("same move", () => {
    test("castling as king-to-rook equals the stored O-O", () => {
        const prompt = lessonPrompt(item("c", { positionFen: CASTLE, lineSan: ["O-O"] }))!;
        expect(sameAsLesson(prompt, "e1g1")).toBe(true);
        expect(sameAsLesson(prompt, "e1h1")).toBe(true);
        expect(sameAsLesson(prompt, "e1c1")).toBe(false);
    });

    test("a lesson without a line has no answer to compare", () => {
        const prompt = lessonPrompt(item("p", { lineSan: [] }))!;
        expect(prompt.answer).toBeNull();
        expect(sameAsLesson(prompt, "c7c5")).toBeNull();
    });
});

describe("lesson training session", () => {
    test("one move commits and locks the board until Reveal", async () => {
        const { sessions } = sessionsWith([item("a")]);
        await sessions.load("tab", null);
        expect(sessions.get("tab")?.phase).toBe("thinking");
        expect(sessions.canReveal(sessions.get("tab"))).toBe(false);
        expect(sessions.enter("tab", "e2e4")).toBe(false); // White's move, Black to play
        expect(sessions.enter("tab", "d7d5")).toBe(true);
        expect(sessions.get("tab")?.phase).toBe("committed");
        expect(sessions.enter("tab", "c7c5")).toBe(false);
        expect(sessions.get("tab")?.entered).toBe("d7d5");
        sessions.reveal("tab");
        const revealed = sessions.get("tab")!;
        expect(revealed.phase).toBe("revealed");
        // The stored line is the mainline; the player's different move is a variation.
        const root = revealed.treeStore!.getState().root;
        expect(root.children.map((child) => child.san)).toEqual(["c5", "d5"]);
    });

    test("a lesson without a line reveals at once", async () => {
        const { sessions } = sessionsWith([item("a", { lineSan: [] })]);
        await sessions.load("tab", null);
        expect(sessions.canReveal(sessions.get("tab"))).toBe(true);
        expect(sessions.enter("tab", "c7c5")).toBe(false);
        sessions.reveal("tab");
        expect(sessions.get("tab")?.phase).toBe("revealed");
        expect(sessions.get("tab")?.treeStore?.getState().root.children).toEqual([]);
    });

    test("a stored line that no longer replays counts as no line", async () => {
        // The first move is legal, the stored continuation is not.
        const broken = item("a", { lineSan: ["c5", "Ke3"] });
        expect(lessonPrompt(broken)?.answer).toBeNull();
        const { sessions } = sessionsWith([broken]);
        await sessions.load("tab", null);
        expect(sessions.canReveal(sessions.get("tab"))).toBe(true);
    });

    test("a group choice starts over from the loaded lessons; it is ignored while saving, loading or failed", async () => {
        const { api, sessions } = sessionsWith(
            [item("a", { group: "Endgames" }), item("b", { group: "Openings", createdAt: 2000 })],
            ["Endgames", "Openings"],
        );
        await sessions.load("tab", null);
        sessions.chooseGroup("tab", "Openings");
        expect(sessions.get("tab")?.queue).toEqual(["b"]);
        expect(sessions.get("tab")?.requestedGroup).toBe("Openings");
        expect(api.items).toHaveBeenCalledTimes(1);
        // While a rating is saving the choice is ignored.
        let release!: (value: LessonReview) => void;
        api.record.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
        sessions.reveal("tab");
        sessions.enter("tab", "c7c5");
        sessions.reveal("tab");
        const rating = sessions.rate("tab", Rating.Good);
        sessions.chooseGroup("tab", "Endgames");
        expect(sessions.get("tab")?.requestedGroup).toBe("Openings");
        release(review(NOW + DAY));
        await rating;
        // While loading the choice is ignored.
        let finish!: (value: { items: LessonTrainingItem[]; groups: string[] }) => void;
        api.items.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
        const loading = sessions.load("tab", null);
        sessions.chooseGroup("tab", "Endgames");
        expect(sessions.get("tab")?.phase).toBe("loading");
        expect(sessions.get("tab")?.requestedGroup).toBeNull();
        finish({ items: [], groups: [] });
        await loading;
        api.items.mockRejectedValueOnce(new NotebookCommandError("damaged"));
        await sessions.load("tab", null);
        sessions.chooseGroup("tab", "Endgames");
        expect(sessions.get("tab")?.phase).toBe("failed");
    });

    test("train ahead serves every lesson once nothing is due", async () => {
        const { sessions } = sessionsWith([
            item("later", {}, review(NOW + 2 * DAY)),
            item("soon", {}, review(NOW + DAY)),
        ]);
        await sessions.load("tab", null);
        expect(sessions.get("tab")?.phase).toBe("caughtUp");
        expect(sessions.get("tab")?.nextDue).toBe(dayStart(1));
        sessions.trainAhead("tab");
        expect(sessions.get("tab")?.phase).toBe("thinking");
        expect(sessions.get("tab")?.queue).toEqual(["soon", "later"]);
        // Outside "caught up" it changes nothing, not even a committed move.
        sessions.enter("tab", "c7c5");
        sessions.trainAhead("tab");
        expect(sessions.get("tab")?.phase).toBe("committed");
        expect(sessions.get("tab")?.entered).toBe("c7c5");
    });

    test("the next due date ignores lessons whose position cannot be shown", async () => {
        const { sessions } = sessionsWith([
            item("readable", {}, review(NOW + 5 * DAY)),
            item("unreadable", { positionFen: "not a fen" }, review(NOW - DAY)),
        ]);
        await sessions.load("tab", null);
        expect(sessions.get("tab")?.phase).toBe("caughtUp");
        expect(sessions.get("tab")?.nextDue).toBe(dayStart(5));
    });

    test("listeners hear changes and the engine starts once", async () => {
        const { sessions } = sessionsWith([item("a")]);
        const listener = vi.fn();
        const unsubscribe = sessions.subscribe("tab", listener);
        await sessions.load("tab", null);
        expect(listener).toHaveBeenCalled();
        sessions.markEngineAutoStarted("tab");
        expect(sessions.get("tab")?.engineAutoStarted).toBe(true);
        listener.mockClear();
        unsubscribe();
        sessions.markEngineAutoStarted("tab");
        expect(listener).not.toHaveBeenCalled();
    });

    test("a rating is not sent twice while one is saving", async () => {
        const { api, sessions } = sessionsWith([item("a")]);
        let release!: (value: LessonReview) => void;
        api.record.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
        await sessions.load("tab", null);
        sessions.enter("tab", "c7c5");
        sessions.reveal("tab");
        const first = sessions.rate("tab", Rating.Good);
        expect(sessions.get("tab")?.saving).toBe(true);
        await sessions.rate("tab", Rating.Easy);
        expect(api.record).toHaveBeenCalledTimes(1);
        release(review(NOW + DAY));
        await first;
        expect(sessions.get("tab")?.rated).toBe(1);
    });

    test("a clock behind the last rating schedules from the last rating", async () => {
        const later = NOW + DAY;
        const { api, sessions } = sessionsWith([item("a", {}, review(later + 2 * DAY))]);
        await sessions.load("tab", null);
        sessions.trainAhead("tab");
        sessions.enter("tab", "c7c5");
        sessions.reveal("tab");
        await sessions.rate("tab", Rating.Good);
        const sent = api.record.mock.calls[0][0];
        expect(sent.elapsedDays).toBeGreaterThanOrEqual(0);
        expect(sent.lastReview).toBe(later);
    });

    test("Again puts the lesson back three lessons later and saves its schedule", async () => {
        const ids = ["a", "b", "c", "d", "e"];
        const { api, sessions } = sessionsWith(ids.map((id, i) => item(id, { createdAt: i })));
        await sessions.load("tab", null);
        sessions.enter("tab", "c7c5");
        sessions.reveal("tab");
        await sessions.rate("tab", Rating.Again);
        expect(api.record).toHaveBeenCalledWith(expect.objectContaining({ entryId: "a" }), {
            kind: "nothing",
        });
        const state = sessions.get("tab")!;
        expect(state.queue).toEqual(["b", "c", "d", "a", "e"]);
        expect(state.queue.indexOf("a")).toBe(LESSON_AGAIN_GAP);
        expect(state.rated).toBe(1);
        expect(state.items.find((candidate) => candidate.entry.id === "a")?.review).not.toBeNull();
    });

    test("Good moves on; the last lesson leaves the session caught up", async () => {
        const { sessions } = sessionsWith([item("a")]);
        await sessions.load("tab", null);
        sessions.enter("tab", "c7c5");
        sessions.reveal("tab");
        await sessions.rate("tab", Rating.Good);
        const state = sessions.get("tab")!;
        expect(state.phase).toBe("caughtUp");
        expect(state.nextDue).toBeGreaterThan(NOW);
    });

    test("a conflict reloads the stored schedule and applies the grade once more", async () => {
        const { api, sessions } = sessionsWith([item("a")]);
        const newer = review(NOW - DAY, { updatedAt: 7777 });
        api.record.mockRejectedValueOnce(new NotebookCommandError("conflict"));
        api.items.mockResolvedValueOnce({ items: [item("a")], groups: [] });
        await sessions.load("tab", null);
        api.items.mockResolvedValueOnce({ items: [item("a", {}, newer)], groups: [] });
        sessions.enter("tab", "c7c5");
        sessions.reveal("tab");
        await sessions.rate("tab", Rating.Good);
        expect(api.record).toHaveBeenCalledTimes(2);
        expect(api.record.mock.calls[1][1]).toEqual({ kind: "loaded", updatedAt: 7777 });
        expect(sessions.get("tab")?.saveError).toBeNull();
    });

    test("a second conflict is shown and keeps the lesson", async () => {
        const { api, sessions } = sessionsWith([item("a")]);
        api.record.mockRejectedValue(new NotebookCommandError("conflict"));
        await sessions.load("tab", null);
        sessions.enter("tab", "c7c5");
        sessions.reveal("tab");
        await sessions.rate("tab", Rating.Good);
        expect(api.record).toHaveBeenCalledTimes(2);
        expect(sessions.get("tab")?.phase).toBe("revealed");
        expect(sessions.get("tab")?.saveError).toBe("conflict");
    });

    test("a conflict on a lesson deleted meanwhile skips it", async () => {
        const { api, sessions } = sessionsWith([item("a"), item("b", { createdAt: 2000 })]);
        await sessions.load("tab", null);
        api.record.mockRejectedValueOnce(new NotebookCommandError("conflict"));
        api.items.mockResolvedValueOnce({ items: [item("b", { createdAt: 2000 })], groups: [] });
        sessions.enter("tab", "c7c5");
        sessions.reveal("tab");
        await sessions.rate("tab", Rating.Good);
        expect(api.record).toHaveBeenCalledTimes(1);
        expect(sessions.get("tab")?.notice).toBe("lessonGone");
        expect(sessions.get("tab")?.queue).toEqual(["b"]);
    });

    test("a lesson deleted meanwhile is skipped with a notice", async () => {
        const { api, sessions } = sessionsWith([item("a"), item("b", { createdAt: 2000 })]);
        api.record.mockRejectedValueOnce(new NotebookCommandError("notFound"));
        await sessions.load("tab", null);
        sessions.enter("tab", "c7c5");
        sessions.reveal("tab");
        await sessions.rate("tab", Rating.Good);
        const state = sessions.get("tab")!;
        expect(state.notice).toBe("lessonGone");
        expect(state.queue).toEqual(["b"]);
        expect(state.items.map((candidate) => candidate.entry.id)).toEqual(["b"]);
    });

    test("any other failure keeps the revealed lesson with an error", async () => {
        const { api, sessions } = sessionsWith([item("a")]);
        api.record.mockRejectedValueOnce(new NotebookCommandError("writeFailed"));
        await sessions.load("tab", null);
        sessions.enter("tab", "c7c5");
        sessions.reveal("tab");
        await sessions.rate("tab", Rating.Good);
        const state = sessions.get("tab")!;
        expect(state.phase).toBe("revealed");
        expect(state.saving).toBe(false);
        expect(state.saveError).toBe("writeFailed");
    });

    test("an older load's answer is dropped", async () => {
        const { api, sessions } = sessionsWith([]);
        let release!: (value: { items: LessonTrainingItem[]; groups: string[] }) => void;
        api.items.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
        api.items.mockResolvedValueOnce({ items: [item("fresh")], groups: [] });
        const first = sessions.load("tab", null);
        await sessions.load("tab", null);
        release({ items: [item("stale")], groups: [] });
        await first;
        expect(sessions.get("tab")?.queue).toEqual(["fresh"]);
    });

    test("an older load's failure is dropped", async () => {
        const { api, sessions } = sessionsWith([]);
        let fail!: (cause: unknown) => void;
        api.items.mockImplementationOnce(() => new Promise((_resolve, reject) => (fail = reject)));
        api.items.mockResolvedValueOnce({ items: [item("fresh")], groups: [] });
        const first = sessions.load("tab", null);
        await sessions.load("tab", null);
        fail(new NotebookCommandError("damaged"));
        await first;
        expect(sessions.get("tab")?.phase).toBe("thinking");
        expect(sessions.get("tab")?.loadError).toBeNull();
    });

    test("a missing stored group trains all lessons and keeps the request", async () => {
        const { sessions } = sessionsWith([item("a", { group: "Kept" })], ["Kept"]);
        await sessions.load("tab", "Renamed");
        const state = sessions.get("tab")!;
        expect(state.requestedGroup).toBe("Renamed");
        expect(effectiveLessonGroup(state)).toBeNull();
        expect(state.queue).toEqual(["a"]);
    });

    test("no lesson with a position is the empty state; a load failure is shown", async () => {
        const { api, sessions } = sessionsWith([item("bad", { positionFen: "x" })]);
        await sessions.load("tab", null);
        expect(sessions.get("tab")?.phase).toBe("empty");
        expect(sessions.get("tab")?.unreadable).toBe(1);
        api.items.mockRejectedValueOnce(new NotebookCommandError("damaged"));
        await sessions.load("tab", null);
        expect(sessions.get("tab")?.phase).toBe("failed");
        expect(sessions.get("tab")?.loadError).toBe("damaged");
    });

    test("a closed tab's rating finds no session and changes nothing", async () => {
        const { api, sessions } = sessionsWith([item("a")]);
        let release!: (value: LessonReview) => void;
        api.record.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
        await sessions.load("tab", null);
        sessions.enter("tab", "c7c5");
        sessions.reveal("tab");
        const rating = sessions.rate("tab", Rating.Good);
        sessions.remove("tab");
        release(review(NOW + DAY));
        await rating;
        expect(sessions.get("tab")).toBeUndefined();
    });
});

describe("entering lesson training again", () => {
    const MINUTE = 60_000;
    const queue = (sessions: ReturnType<typeof createLessonTrainingSessions>) =>
        sessions.get("tab")?.queue;

    test("a lesson added since the empty state is asked", async () => {
        const { api, sessions } = sessionsWith([]);
        await sessions.refresh("tab", null);
        expect(sessions.get("tab")?.phase).toBe("empty");
        api.items.mockResolvedValue({ items: [item("a")], groups: [] });
        await sessions.refresh("tab", null);
        expect(sessions.get("tab")?.phase).toBe("thinking");
        expect(queue(sessions)).toEqual(["a"]);
    });

    test("a lesson rated Good is asked again once it is due", async () => {
        let now = NOW;
        const { api, sessions } = sessionsWith([item("a")], [], () => now);
        await sessions.load("tab", null);
        sessions.enter("tab", "c7c5");
        sessions.reveal("tab");
        await sessions.rate("tab", Rating.Good);
        const stored = sessions.get("tab")!.items[0].review!;
        api.items.mockResolvedValue({ items: [item("a", {}, stored)], groups: [] });
        await sessions.refresh("tab", null);
        expect(sessions.get("tab")?.phase).toBe("caughtUp");
        now += 15 * MINUTE;
        await sessions.refresh("tab", null);
        expect(sessions.get("tab")?.phase).toBe("thinking");
        expect(queue(sessions)).toEqual(["a"]);
        expect(sessions.get("tab")?.rated).toBe(1);
    });

    test("a failed session loads again", async () => {
        const { api, sessions } = sessionsWith([item("a")]);
        api.items.mockRejectedValueOnce(new NotebookCommandError("damaged"));
        await sessions.load("tab", null);
        await sessions.refresh("tab", null);
        expect(sessions.get("tab")?.phase).toBe("thinking");
        expect(sessions.get("tab")?.loadError).toBeNull();
    });

    test("a lesson rated Again stays queued, new ones join behind, deleted ones go", async () => {
        const { api, sessions } = sessionsWith([item("a"), item("b", { createdAt: 2000 })]);
        await sessions.load("tab", null);
        sessions.enter("tab", "c7c5");
        sessions.reveal("tab");
        await sessions.rate("tab", Rating.Again);
        expect(queue(sessions)).toEqual(["b", "a"]);
        const again = sessions.get("tab")!.items.find(({ entry: { id } }) => id === "a")!;
        expect(again.review!.due).toBeGreaterThan(NOW);
        const edited = item("b", { createdAt: 2000, title: "Edited" });
        api.items.mockResolvedValue({ items: [again, edited, item("c")], groups: [] });
        await sessions.refresh("tab", null);
        expect(queue(sessions)).toEqual(["b", "a", "c"]);
        expect(sessions.get("tab")?.items).toContain(edited);
        api.items.mockResolvedValue({ items: [again, item("c")], groups: [] });
        await sessions.refresh("tab", null);
        expect(queue(sessions)).toEqual(["a", "c"]);
    });

    test("a committed or revealed lesson stays without a read; the next one reads the notebook", async () => {
        const { api, sessions } = sessionsWith([item("a")]);
        await sessions.load("tab", null);
        sessions.enter("tab", "c7c5");
        const committed = sessions.get("tab");
        await sessions.refresh("tab", null);
        expect(sessions.get("tab")).toBe(committed);
        sessions.reveal("tab");
        const revealed = sessions.get("tab");
        await sessions.refresh("tab", null);
        expect(sessions.get("tab")).toBe(revealed);
        expect(api.items).toHaveBeenCalledTimes(1);
        api.items.mockResolvedValue({
            items: [item("a", {}, review(NOW + DAY)), item("b")],
            groups: [],
        });
        await sessions.rate("tab", Rating.Good);
        await vi.waitFor(() => expect(queue(sessions)).toEqual(["b"]));
        expect(api.items).toHaveBeenCalledTimes(2);
    });

    test("an answer that arrives after the move was entered waits for the next lesson", async () => {
        const { api, sessions } = sessionsWith([item("a")]);
        await sessions.load("tab", null);
        let release!: (value: { items: LessonTrainingItem[]; groups: string[] }) => void;
        api.items.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
        const refreshing = sessions.refresh("tab", null);
        sessions.enter("tab", "c7c5");
        const committed = sessions.get("tab");
        release({ items: [], groups: [] });
        await refreshing;
        expect(sessions.get("tab")).toBe(committed);
        api.items.mockResolvedValue({ items: [item("b")], groups: [] });
        sessions.reveal("tab");
        await sessions.rate("tab", Rating.Good);
        await vi.waitFor(() => expect(queue(sessions)).toEqual(["b"]));
    });

    test("an answer read before a rating never brings the old schedule back", async () => {
        const { api, sessions } = sessionsWith([item("a")]);
        await sessions.load("tab", null);
        let release!: (value: { items: LessonTrainingItem[]; groups: string[] }) => void;
        api.items.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
        const refreshing = sessions.refresh("tab", null);
        sessions.enter("tab", "c7c5");
        sessions.reveal("tab");
        api.items.mockResolvedValue({
            items: [item("a", {}, review(NOW + DAY))],
            groups: [],
        });
        await sessions.rate("tab", Rating.Good);
        release({ items: [item("a")], groups: [] });
        await refreshing;
        await vi.waitFor(() => expect(sessions.get("tab")?.nextDue).toBe(dayStart(1)));
        expect(sessions.get("tab")?.phase).toBe("caughtUp");
    });

    test("a failed refresh keeps the lesson on the board and is shown when there is none", async () => {
        const { api, sessions } = sessionsWith([item("a")]);
        await sessions.load("tab", null);
        api.items.mockRejectedValue(new NotebookCommandError("damaged"));
        await sessions.refresh("tab", null);
        expect(sessions.get("tab")?.phase).toBe("thinking");
        sessions.enter("tab", "c7c5");
        sessions.reveal("tab");
        await sessions.rate("tab", Rating.Good);
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("failed"));
        expect(sessions.get("tab")?.loadError).toBe("damaged");
    });

    test("a refresh that fails after a rating overtook it changes nothing", async () => {
        const { api, sessions } = sessionsWith([item("a")]);
        await sessions.load("tab", null);
        let fail!: (cause: unknown) => void;
        api.items.mockImplementationOnce(() => new Promise((_resolve, reject) => (fail = reject)));
        const refreshing = sessions.refresh("tab", null);
        sessions.enter("tab", "c7c5");
        sessions.reveal("tab");
        api.items.mockResolvedValue({ items: [item("a", {}, review(NOW + DAY))], groups: [] });
        await sessions.rate("tab", Rating.Good);
        await vi.waitFor(() => expect(sessions.get("tab")?.nextDue).toBe(dayStart(1)));
        fail(new NotebookCommandError("damaged"));
        await refreshing;
        expect(sessions.get("tab")?.phase).toBe("caughtUp");
        // A refresh that fails while caught up leaves no due time behind.
        api.items.mockRejectedValue(new NotebookCommandError("damaged"));
        await sessions.refresh("tab", null);
        expect(sessions.get("tab")).toMatchObject({ phase: "failed", nextDue: null });
    });

    test("all groups again adds the other groups' due lessons behind the current one", async () => {
        const { sessions } = sessionsWith(
            [item("a", { group: "Openings" }), item("b", { group: "Endgames" })],
            ["Endgames", "Openings"],
        );
        await sessions.load("tab", "Openings");
        expect(queue(sessions)).toEqual(["a"]);
        await sessions.refresh("tab", null);
        expect(effectiveLessonGroup(sessions.get("tab")!)).toBeNull();
        expect(queue(sessions)).toEqual(["a", "b"]);
    });
});
