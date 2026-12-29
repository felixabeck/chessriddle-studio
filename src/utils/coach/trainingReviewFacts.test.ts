import { beforeEach, expect, test, vi } from "vitest";
import type { TrainingMinutesSummary } from "@/bindings";

const mocks = vi.hoisted(() => ({
    minutes: vi.fn(),
    games: vi.fn(),
    notes: vi.fn(),
    fill: vi.fn(),
}));
vi.mock("@/platform/tauri", () => ({
    tauri: {
        notebookTrainingMinutesSummary: mocks.minutes,
        reviewCacheQueryReviewedWindow: mocks.games,
        notebookGameNoteFactsSummary: mocks.notes,
        notebookFillTrainingReviewFacts: mocks.fill,
    },
}));

import { fillReviewFacts, loadTrainingReviewFactBlocks } from "./trainingReviewFacts";

const PERIOD = {
    periodKind: "week",
    startDate: "2026-12-21",
    endDate: "2026-12-27",
    areas: [],
    firstWeekday: 1,
    noteTimeClasses: [],
} as const;

let logged: number;

beforeEach(() => {
    vi.clearAllMocks();
    logged = 0;
    mocks.minutes.mockImplementation(
        async (): Promise<TrainingMinutesSummary> => ({
            byArea: [],
            withoutAreaMinutes: logged,
            totalMinutes: logged,
            sessionCount: logged > 0 ? 1 : 0,
            doneTaskCount: 0,
        }),
    );
    mocks.games.mockResolvedValue({ rows: [], cut: false });
    mocks.notes.mockResolvedValue({
        noteCount: 0,
        takeawaysByCategory: [],
        principlesKept: 0,
        principlesBroken: 0,
    });
    mocks.fill.mockResolvedValue(true);
});

test("the minutes are read after the log is up to date; the other blocks do not wait", async () => {
    let logDone!: (complete: boolean) => void;
    const blocks = loadTrainingReviewFactBlocks(
        PERIOD,
        new Promise((resolve) => (logDone = resolve)),
    );
    expect((await blocks.ownGames).status).toBe("ok");
    expect((await blocks.gameNotes).status).toBe("ok");
    expect(mocks.minutes).not.toHaveBeenCalled();
    logged = 40;
    logDone(true);
    expect(await blocks.training).toMatchObject({ status: "ok", totalMinutes: 40 });
});

test("a log that could not be updated still gives a block", async () => {
    const blocks = loadTrainingReviewFactBlocks(PERIOD, Promise.reject(new Error("busy")));
    expect((await blocks.training).status).toBe("ok");
    expect(await blocks.logComplete).toBe(false);
});

test("a Coach review's facts are stored only when the log was complete", async () => {
    const shown = await fillReviewFacts(
        "rev",
        loadTrainingReviewFactBlocks(PERIOD, Promise.resolve(false)),
    );
    expect(shown.facts.training.status).toBe("ok");
    expect(shown.storedJson).toBeNull();
    expect(mocks.fill).not.toHaveBeenCalled();

    const stored = await fillReviewFacts(
        "rev",
        loadTrainingReviewFactBlocks(PERIOD, Promise.resolve(true)),
    );
    expect(stored.storedJson).not.toBeNull();
    expect(mocks.fill).toHaveBeenCalledExactlyOnceWith("rev", stored.storedJson);
});
