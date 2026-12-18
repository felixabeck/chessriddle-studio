import { createStore } from "jotai";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { coachExplainRequestFamily, practiceCoachFeedbackAlwaysAtom } from "@/state/atoms";
import type { PracticeSessionOutcome, PracticeSessionRecorder } from "./practiceSessionRecorder";

const coach = vi.hoisted(() => ({ on: true }));
vi.mock("@/state/coachAvailability", async () => {
    const { atom } = await import("jotai");
    return { assistantAvailableAtom: atom(() => coach.on) };
});
const strip = vi.hoisted(() => ({ select: vi.fn() }));
vi.mock("@/state/stripTab", () => ({ selectStripTab: strip.select }));
// A corrupt stored setting is logged through the native log, which a test window does not have.
const log = vi.hoisted(() => ({
    warn: vi.fn(() => Promise.resolve()),
    error: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/platform/native", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    warn: log.warn,
    error: log.error,
}));

import {
    autoBoardPracticeFeedback,
    preparePracticeFeedback,
    requestBoardPracticeFeedback,
} from "./practiceFeedback";

function recorderSettling(outcome: PracticeSessionOutcome | null): PracticeSessionRecorder {
    return {
        append: vi.fn(),
        end: vi.fn(),
        describe: vi.fn(),
        holdPending: vi.fn(() => () => undefined),
        settled: vi.fn(async () => outcome),
    };
}

const BOARD = { documentId: 7, fen: "fen" };

beforeEach(() => {
    coach.on = true;
    strip.select.mockReset();
    localStorage.clear();
});

describe("feedback from the Coach after a Practice session (f-20261212-03)", () => {
    test("a click places the board's request for the session and shows the board's Coach", () => {
        const atoms = createStore();
        requestBoardPracticeFeedback(atoms, "tab-1", "s1", BOARD);
        expect(atoms.get(coachExplainRequestFamily("tab-1"))).toMatchObject({
            kind: "practiceFeedback",
            practiceSession: "s1",
            documentId: 7,
            fen: "fen",
        });
        expect(strip.select).toHaveBeenCalledWith(atoms, "tab-1", "coach");
    });

    test.each([
        ["stored and nothing failed", { stored: 3, cut: false, failed: false }, true],
        ["cut at its bound", { stored: 500, cut: true, failed: false }, true],
        ["a write failed", { stored: 2, cut: false, failed: true }, false],
        ["nothing stored", { stored: 0, cut: false, failed: false }, false],
        ["unknown here", null, false],
    ] as const)(
        "always starts the feedback for a session %s: %s",
        async (_name, outcome, started) => {
            const atoms = createStore();
            atoms.set(practiceCoachFeedbackAlwaysAtom, true);
            const result = await autoBoardPracticeFeedback(
                atoms,
                "tab-1",
                "s1",
                () => BOARD,
                recorderSettling(outcome),
            );
            expect(result).toBe(started);
            expect(atoms.get(coachExplainRequestFamily("tab-1")) !== null).toBe(started);
        },
    );

    test("without the setting, or with the personal Coach off, nothing starts and nothing waits", async () => {
        const atoms = createStore();
        const recorder = recorderSettling({ stored: 3, cut: false, failed: false });
        expect(await autoBoardPracticeFeedback(atoms, "tab-1", "s1", () => BOARD, recorder)).toBe(
            false,
        );
        atoms.set(practiceCoachFeedbackAlwaysAtom, true);
        coach.on = false;
        expect(await autoBoardPracticeFeedback(atoms, "tab-1", "s1", () => BOARD, recorder)).toBe(
            false,
        );
        expect(recorder.settled).not.toHaveBeenCalled();
        expect(atoms.get(coachExplainRequestFamily("tab-1"))).toBeNull();
    });

    test("a start waits for the writes; nothing stored fails, an unknown session is left to the native check", async () => {
        expect(
            await preparePracticeFeedback(
                "s1",
                recorderSettling({ stored: 0, cut: false, failed: true }),
            ),
        ).toBe("failed");
        expect(
            await preparePracticeFeedback(
                "s1",
                recorderSettling({ stored: 1, cut: false, failed: true }),
            ),
        ).toBe("ready");
        expect(await preparePracticeFeedback("s1", recorderSettling(null))).toBe("ready");
    });

    test("the always setting saved in an earlier run is honoured before the checkbox was ever shown", async () => {
        localStorage.setItem("practice-coach-feedback-always", "true");
        // A fresh store, as after a restart: nothing has mounted the setting.
        const atoms = createStore();
        const started = await autoBoardPracticeFeedback(
            atoms,
            "tab-1",
            "s1",
            () => BOARD,
            recorderSettling({ stored: 1, cut: false, failed: false }),
        );
        expect(started).toBe(true);
        localStorage.setItem("practice-coach-feedback-always", "{broken");
        const broken = createStore();
        expect(
            await autoBoardPracticeFeedback(
                broken,
                "tab-1",
                "s1",
                () => BOARD,
                recorderSettling({ stored: 1, cut: false, failed: false }),
            ),
        ).toBe(false);
        expect(log.warn).toHaveBeenCalledWith(
            "Invalid persisted value for practice-coach-feedback-always",
        );
    });
});
