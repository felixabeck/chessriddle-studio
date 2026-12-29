import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getDefaultStore } from "jotai";
import { parseTrainingReviewFacts } from "@/utils/coach/trainingReview";
import { noteTimeClassesAtom } from "@/state/atoms";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type {
  GameNoteFactsSummary,
  ReviewedWindowResult,
  TrainingLogged,
  TrainingMinutesSummary,
  TrainingPlan,
  TrainingReview,
} from "@/bindings";
import { NotebookCommandError, ReviewCacheCommandError } from "@/platform/coach";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { REVIEW_RULES_VERSION } from "@/utils/gameReview";
import { formatCalendarDateRange } from "./coachPageState";
import { TrainingReviewDialog, type TrainingReviewDialogTarget } from "./TrainingReviewDialog";
import { IDLE_SKIPPING_OFFERS } from "./TrainingReviewOfferList";
import { TrainingReviewsView } from "./TrainingReviewsView";

const mocks = vi.hoisted(() => ({
  notificationsShow: vi.fn(),
  notebookGetTrainingPlan: vi.fn(),
  notebookTrainingMinutesSummary: vi.fn(),
  notebookLogPendingSessions: vi.fn(),
  notebookLogAccountTraining: vi.fn(),
  notebookListCalendar: vi.fn(),
  notebookCreateTasks: vi.fn(),
  notebookUpdateTask: vi.fn(),
  notebookSetTaskDone: vi.fn(),
  notebookSetTaskComment: vi.fn(),
  notebookDeleteTask: vi.fn(),
  notebookCreateEvent: vi.fn(),
  notebookUpdateEvent: vi.fn(),
  notebookDeleteEvent: vi.fn(),
  notebookExportCalendar: vi.fn(),
  notebookGameNoteFactsSummary: vi.fn(),
  notebookEarlierMonthlyRatings: vi.fn(),
  notebookCreateTrainingReview: vi.fn(),
  notebookUpdateTrainingReview: vi.fn(),
  notebookDeleteTrainingReview: vi.fn(),
  notebookListTrainingReviews: vi.fn(),
  notebookGetTrainingReview: vi.fn(),
  notebookFillTrainingReviewFacts: vi.fn(),
  reviewCacheQueryReviewedWindow: vi.fn(),
}));

const coachOn = vi.hoisted(() => ({ atom: null as unknown }));
vi.mock("@/state/coachAvailability", async (importOriginal) => {
  const { atom } = await import("jotai");
  coachOn.atom = atom(false);
  return { ...(await importOriginal<object>()), assistantAvailableAtom: coachOn.atom };
});
vi.mock("@mantine/notifications", () => ({
  notifications: { show: mocks.notificationsShow },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
  }),
}));

vi.mock("@/state/playedGamesLog", () => ({
  logPlayedGames: async () => ({ written: 0, complete: true }),
}));
vi.mock("@/platform/tauri", () => ({
  tauri: {
    notebookGetTrainingPlan: mocks.notebookGetTrainingPlan,
    notebookTrainingMinutesSummary: mocks.notebookTrainingMinutesSummary,
    notebookLogPendingSessions: mocks.notebookLogPendingSessions,
    notebookLogAccountTraining: mocks.notebookLogAccountTraining,
    notebookListCalendar: mocks.notebookListCalendar,
    notebookCreateTasks: mocks.notebookCreateTasks,
    notebookUpdateTask: mocks.notebookUpdateTask,
    notebookSetTaskDone: mocks.notebookSetTaskDone,
    notebookSetTaskComment: mocks.notebookSetTaskComment,
    notebookDeleteTask: mocks.notebookDeleteTask,
    notebookCreateEvent: mocks.notebookCreateEvent,
    notebookUpdateEvent: mocks.notebookUpdateEvent,
    notebookDeleteEvent: mocks.notebookDeleteEvent,
    notebookExportCalendar: mocks.notebookExportCalendar,
    notebookGameNoteFactsSummary: mocks.notebookGameNoteFactsSummary,
    notebookEarlierMonthlyRatings: mocks.notebookEarlierMonthlyRatings,
    notebookCreateTrainingReview: mocks.notebookCreateTrainingReview,
    notebookUpdateTrainingReview: mocks.notebookUpdateTrainingReview,
    notebookDeleteTrainingReview: mocks.notebookDeleteTrainingReview,
    notebookListTrainingReviews: mocks.notebookListTrainingReviews,
    notebookGetTrainingReview: mocks.notebookGetTrainingReview,
    notebookFillTrainingReviewFacts: mocks.notebookFillTrainingReviewFacts,
    reviewCacheQueryReviewedWindow: mocks.reviewCacheQueryReviewedWindow,
  },
}));

installMatchMediaStub();
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const noop = () => {};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

function makePlan(overrides?: Partial<TrainingPlan>): TrainingPlan {
  return {
    goal: "Reach 1800",
    note: "",
    firstWeekday: 1,
    areas: [
      { id: "a1", name: "Tactics", weeklyTargetMinutes: 120, activities: [], sortOrder: 0 },
      { id: "a2", name: "Endgames", weeklyTargetMinutes: 60, activities: [], sortOrder: 1 },
    ],
    weeklyQuestions: [
      { id: "wq1", text: "What went well?", sortOrder: 0 },
      { id: "wq2", text: "What was hard?", sortOrder: 1 },
    ],
    monthlyQuestions: [{ id: "mq1", text: "What improved?", sortOrder: 0 }],
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
    ...overrides,
  };
}

function makeReviewedRow(allowsMate: number, losesMaterial: number) {
  return {
    sourceId: "src-1",
    contentId: "c-1",
    rowNumberHint: 1,
    document: JSON.stringify({
      state: "reviewed",
      rulesVersion: REVIEW_RULES_VERSION,
      analysisKey: "a".repeat(64),
      date: "2026.11.18",
      dateKey: "20261118",
      time: null,
      white: "Alice",
      black: "Bob",
      userSide: "white",
      result: "1-0",
      timeControl: "600+0",
      timeClass: "rapid",
      plyCount: 40,
      accuracy: 84,
      phaseAccuracy: { opening: 90, middlegame: 82, endgame: 80 },
      mistakesByKind: {
        allowsMate,
        missesMate: 0,
        losesMaterial,
        missesMaterial: 0,
        missesWin: 0,
        decisive: 0,
        other: 0,
      },
      mistakesByPhase: { opening: 0, middlegame: 1, endgame: 0 },
      clockedMoves: 0,
      timeTroubleMoves: 0,
      timeTroubleMistakes: 0,
      repertoire: { status: "unknown" },
    }),
  };
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  getDefaultStore().set(noteTimeClassesAtom, []);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);

  mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
  mocks.notebookListCalendar.mockResolvedValue({
    events: [],
    occurrences: [],
    tasks: [],
    trained: [],
    truncated: false,
  });
  mocks.notebookTrainingMinutesSummary.mockResolvedValue({
    byArea: [
      { areaId: "a1", minutes: 90 },
      { areaId: "a2", minutes: 60 },
    ],
    withoutAreaMinutes: 15,
    totalMinutes: 165,
    sessionCount: 4,
    doneTaskCount: 0,
  } satisfies TrainingMinutesSummary);
  mocks.reviewCacheQueryReviewedWindow.mockResolvedValue({
    rows: [makeReviewedRow(2, 4)],
    cut: false,
  } satisfies ReviewedWindowResult);
  mocks.notebookGameNoteFactsSummary.mockResolvedValue({
    noteCount: 3,
    takeawaysByCategory: [
      { categoryId: "c1", categoryName: "Time trouble", count: 4 },
      { categoryId: null, categoryName: null, count: 2 },
    ],
    principlesKept: 6,
    principlesBroken: 3,
  } satisfies GameNoteFactsSummary);
  mocks.notebookEarlierMonthlyRatings.mockResolvedValue([]);
  mocks.notebookLogPendingSessions.mockResolvedValue({ written: 0, complete: true });
  mocks.notebookLogAccountTraining.mockResolvedValue({ written: 0, complete: true });
  mocks.notebookListTrainingReviews.mockResolvedValue({ reviews: [], total: 0 });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function flush() {
  // The passes that update the training log load a module, which takes more than microtasks.
  await act(async () => {
    for (let i = 0; i < 3; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("TrainingReviewDialog", () => {
  test("failed header load shows retry and offers no save button", async () => {
    mocks.notebookGetTrainingPlan.mockRejectedValueOnce(new NotebookCommandError("storage"));

    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <TrainingReviewDialog
            target={{
              mode: "create",
              offer: { periodKind: "week", startDate: "2026-11-16", endDate: "2026-11-22" },
            }}
            onClose={vi.fn()}
            onSaved={vi.fn()}
          />
        </MantineProvider>,
      );
    });
    await flush();

    expect(
      document.querySelector('[data-testid="training-review-dialog-load-error"]'),
    ).not.toBeNull();
    expect(document.querySelector('[data-testid="training-review-dialog-retry"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="training-review-save-button"]')).toBeNull();
  });

  test("holds back save until all three fact blocks end, renders proportional bars, and stores facts", async () => {
    const minutesDef = deferred<TrainingMinutesSummary>();
    const gamesDef = deferred<ReviewedWindowResult>();
    const notesDef = deferred<GameNoteFactsSummary>();
    mocks.notebookTrainingMinutesSummary.mockReturnValueOnce(minutesDef.promise);
    mocks.reviewCacheQueryReviewedWindow.mockReturnValueOnce(gamesDef.promise);
    mocks.notebookGameNoteFactsSummary.mockReturnValueOnce(notesDef.promise);
    mocks.notebookCreateTrainingReview.mockResolvedValueOnce({
      id: "rev-1",
      periodKind: "week",
      startDate: "2026-11-16",
      endDate: "2026-11-22",
      answers: [],
      ratings: [],
      factsJson: null,
      createdAt: 1,
      updatedAt: 1,
    });

    const onSaved = vi.fn();
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <TrainingReviewDialog
            target={{
              mode: "create",
              offer: { periodKind: "week", startDate: "2026-11-16", endDate: "2026-11-22" },
            }}
            onClose={vi.fn()}
            onSaved={onSaved}
          />
        </MantineProvider>,
      );
    });
    await flush();

    const saveBtn = document.querySelector(
      '[data-testid="training-review-save-button"]',
    ) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);

    // Resolve blocks one by one; save stays disabled until all three end.
    await act(async () => {
      minutesDef.resolve({
        byArea: [
          { areaId: "a1", minutes: 90 },
          { areaId: "a2", minutes: 60 },
        ],
        withoutAreaMinutes: 0,
        totalMinutes: 150,
        sessionCount: 3,
        doneTaskCount: 0,
      });
    });
    await flush();
    expect(saveBtn.disabled).toBe(true);

    await act(async () => {
      gamesDef.resolve({ rows: [makeReviewedRow(2, 4)], cut: true });
    });
    await flush();
    expect(saveBtn.disabled).toBe(true);

    await act(async () => {
      notesDef.resolve({
        noteCount: 2,
        takeawaysByCategory: [
          { categoryId: "c1", categoryName: "Time trouble", count: 4 },
          { categoryId: null, categoryName: null, count: 2 },
        ],
        principlesKept: 6,
        principlesBroken: 3,
      });
    });
    await flush();
    expect(saveBtn.disabled).toBe(false);

    // Verify proportional bars & cut notice & text values.
    expect(
      document.querySelector('[data-testid="training-review-facts-own-games-cut"]'),
    ).not.toBeNull();
    const allowsFill = document.querySelector(
      '[data-testid="training-review-facts-mistake-allowsMate"] [data-bar-fill]',
    ) as HTMLElement;
    const losesFill = document.querySelector(
      '[data-testid="training-review-facts-mistake-losesMaterial"] [data-bar-fill]',
    ) as HTMLElement;
    expect(allowsFill.style.width).toBe("50%");
    expect(losesFill.style.width).toBe("100%");

    const keptFill = document.querySelector(
      '[data-testid="training-review-facts-kept"] [data-bar-fill]',
    ) as HTMLElement;
    const brokenFill = document.querySelector(
      '[data-testid="training-review-facts-broken"] [data-bar-fill]',
    ) as HTMLElement;
    expect(keptFill.style.width).toBe("100%");
    expect(brokenFill.style.width).toBe("50%");

    // Save with empty answers allowed.
    await act(async () => {
      saveBtn.click();
    });
    await flush();
    expect(mocks.notebookCreateTrainingReview).toHaveBeenCalledTimes(1);
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  test("marks each failed fact block as unavailable and stores it as such", async () => {
    mocks.notebookTrainingMinutesSummary.mockRejectedValueOnce(new NotebookCommandError("storage"));
    mocks.reviewCacheQueryReviewedWindow.mockRejectedValueOnce(
      new ReviewCacheCommandError("unavailable"),
    );
    mocks.notebookGameNoteFactsSummary.mockRejectedValueOnce(new NotebookCommandError("storage"));
    mocks.notebookCreateTrainingReview.mockResolvedValueOnce({
      id: "rev-2",
      periodKind: "week",
      startDate: "2026-11-16",
      endDate: "2026-11-22",
      answers: [],
      ratings: [],
      factsJson: null,
      createdAt: 1,
      updatedAt: 1,
    });

    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <TrainingReviewDialog
            target={{
              mode: "create",
              offer: { periodKind: "week", startDate: "2026-11-16", endDate: "2026-11-22" },
            }}
            onClose={vi.fn()}
            onSaved={vi.fn()}
          />
        </MantineProvider>,
      );
    });
    await flush();

    expect(
      document.querySelector('[data-testid="training-review-facts-training-unavailable"]'),
    ).not.toBeNull();
    expect(
      document.querySelector('[data-testid="training-review-facts-own-games-unavailable"]'),
    ).not.toBeNull();
    expect(
      document.querySelector('[data-testid="training-review-facts-game-notes-unavailable"]'),
    ).not.toBeNull();

    const saveBtn = document.querySelector(
      '[data-testid="training-review-save-button"]',
    ) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(false);
    await act(async () => {
      saveBtn.click();
    });
    await flush();

    const payload = mocks.notebookCreateTrainingReview.mock.calls[0][0];
    const stored = JSON.parse(payload.factsJson);
    expect(stored).toEqual({
      version: 1,
      training: { status: "unavailable" },
      ownGames: { status: "unavailable" },
      gameNotes: { status: "unavailable" },
    });
  });

  test("monthly review offers earlier rating labels with trend plot, keeps duplicate labels apart, and omits empty lines", async () => {
    mocks.notebookEarlierMonthlyRatings.mockResolvedValueOnce([
      {
        startDate: "2026-09-01",
        endDate: "2026-09-30",
        ratings: [
          { label: "Rapid", value: 1620 },
          { label: "OTB", value: 1700 },
        ],
      },
      {
        startDate: "2026-08-01",
        endDate: "2026-08-31",
        ratings: [{ label: "Rapid", value: 1580 }],
      },
    ]);
    mocks.notebookCreateTrainingReview.mockResolvedValueOnce({
      id: "rev-m1",
      periodKind: "month",
      startDate: "2026-10-01",
      endDate: "2026-10-31",
      answers: [],
      ratings: [],
      factsJson: null,
      createdAt: 1,
      updatedAt: 1,
    });

    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <TrainingReviewDialog
            target={{
              mode: "create",
              offer: { periodKind: "month", startDate: "2026-10-01", endDate: "2026-10-31" },
            }}
            onClose={vi.fn()}
            onSaved={vi.fn()}
          />
        </MantineProvider>,
      );
    });
    await flush();

    // Rapid has 2 earlier values -> trend plot rendered + text values.
    expect(document.querySelector('[data-testid="training-review-rating-trend-0"]')).not.toBeNull();
    expect(
      document.querySelector('[data-testid="training-review-rating-history-0"]')?.textContent,
    ).toContain("1580 · 1620");

    // Add a duplicate "Rapid" row and edit them independently (rows keyed by own key, not label).
    await act(async () => {
      (
        document.querySelector('[data-testid="training-review-add-rating"]') as HTMLButtonElement
      ).click();
    });
    const label2 = document.querySelector(
      '[data-testid="training-review-rating-label-2"]',
    ) as HTMLInputElement;
    const val0 = document.querySelector(
      '[data-testid="training-review-rating-value-0"]',
    ) as HTMLInputElement;
    const val2 = document.querySelector(
      '[data-testid="training-review-rating-value-2"]',
    ) as HTMLInputElement;
    // Leave row 1 ("OTB") value empty -> omitted on save.
    await act(async () => {
      setInputValue(val0, "1640");
      setInputValue(label2, "Rapid");
      setInputValue(val2, "1655");
    });

    await act(async () => {
      (
        document.querySelector('[data-testid="training-review-save-button"]') as HTMLButtonElement
      ).click();
    });
    await flush();

    const payload = mocks.notebookCreateTrainingReview.mock.calls[0][0];
    expect(payload.ratings).toEqual([
      { label: "Rapid", value: 1640, writer: "user" },
      { label: "Rapid", value: 1655, writer: "user" },
    ]);
  });

  test("plan without questions renders a single Notes field", async () => {
    mocks.notebookGetTrainingPlan.mockResolvedValueOnce({
      plan: makePlan({ weeklyQuestions: [] }),
      setupDismissed: false,
    });

    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <TrainingReviewDialog
            target={{
              mode: "create",
              offer: { periodKind: "week", startDate: "2026-11-16", endDate: "2026-11-22" },
            }}
            onClose={vi.fn()}
            onSaved={vi.fn()}
          />
        </MantineProvider>,
      );
    });
    await flush();

    const answersSection = document.querySelector(
      '[data-testid="training-review-answers-section"]',
    );
    expect(answersSection?.textContent).toContain("Coach.Training.PlanDialog.NoteLabel");
    expect(document.querySelector('[data-testid="training-review-answer-0"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="training-review-answer-1"]')).toBeNull();
  });

  test("ignores a late response after reopening for another period", async () => {
    const firstPlan = deferred<{ plan: TrainingPlan | null; setupDismissed: boolean }>();
    const secondPlan = deferred<{ plan: TrainingPlan | null; setupDismissed: boolean }>();
    mocks.notebookGetTrainingPlan
      .mockReturnValueOnce(firstPlan.promise)
      .mockReturnValueOnce(secondPlan.promise);

    const renderWithTarget = async (target: TrainingReviewDialogTarget | null) => {
      await act(async () => {
        root.render(
          <MantineProvider env="test">
            <TrainingReviewDialog target={target} onClose={vi.fn()} onSaved={vi.fn()} />
          </MantineProvider>,
        );
      });
    };

    await renderWithTarget({
      mode: "create",
      offer: { periodKind: "week", startDate: "2026-11-16", endDate: "2026-11-22" },
    });
    await renderWithTarget({
      mode: "create",
      offer: { periodKind: "month", startDate: "2026-10-01", endDate: "2026-10-31" },
    });

    await act(async () => {
      secondPlan.resolve({ plan: makePlan(), setupDismissed: false });
    });
    await flush();
    expect(
      document.querySelector('[data-testid="training-review-answers-section"]')?.textContent,
    ).toContain("What improved?");

    // Late answer from first opening must NOT overwrite the monthly question.
    await act(async () => {
      firstPlan.resolve({ plan: makePlan(), setupDismissed: false });
    });
    await flush();
    expect(
      document.querySelector('[data-testid="training-review-answers-section"]')?.textContent,
    ).toContain("What improved?");
    expect(
      document.querySelector('[data-testid="training-review-answers-section"]')?.textContent,
    ).not.toContain("What went well?");
  });

  test("shows native invalidInput, full (1,000 limit), and notFound at the top without clearing text (difference 2)", async () => {
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <TrainingReviewDialog
            target={{
              mode: "create",
              offer: { periodKind: "week", startDate: "2026-11-16", endDate: "2026-11-22" },
            }}
            onClose={vi.fn()}
            onSaved={vi.fn()}
          />
        </MantineProvider>,
      );
    });
    await flush();

    const answer0 = document.querySelector(
      '[data-testid="training-review-answer-0"]',
    ) as HTMLTextAreaElement;
    await act(async () => {
      setInputValue(answer0, "Keep this text");
    });

    for (const [code, expected] of [
      ["invalidInput", "Coach.Training.Error.InvalidInput"],
      ["full", 'Coach.Training.Error.ReviewsFull:{"max":1000}'],
      ["notFound", "Coach.Training.Error.NotFound"],
    ] as const) {
      mocks.notebookCreateTrainingReview.mockRejectedValueOnce(new NotebookCommandError(code));
      await act(async () => {
        (
          document.querySelector('[data-testid="training-review-save-button"]') as HTMLButtonElement
        ).click();
      });
      await flush();
      expect(
        document.querySelector('[data-testid="training-review-dialog-error"]')?.textContent,
      ).toBe(expected);
      expect(document.querySelector('[aria-invalid="true"]')).toBeNull();
      expect(answer0.value).toBe("Keep this text");
    }
  });

  test("a review stored for the period meanwhile is replaced only by the second save", async () => {
    const onSaved = vi.fn();
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <TrainingReviewDialog
            target={{
              mode: "create",
              offer: { periodKind: "week", startDate: "2026-11-16", endDate: "2026-11-22" },
            }}
            onClose={vi.fn()}
            onSaved={onSaved}
          />
        </MantineProvider>,
      );
    });
    await flush();
    const answer = document.querySelector(
      '[data-testid="training-review-answer-0"]',
    ) as HTMLTextAreaElement;
    await act(async () => setInputValue(answer, "Keep this text"));
    const save = async () => {
      await act(async () => {
        document
          .querySelector<HTMLButtonElement>('[data-testid="training-review-save-button"]')
          ?.click();
      });
      await flush();
    };

    mocks.notebookCreateTrainingReview.mockRejectedValueOnce(new NotebookCommandError("conflict"));
    await save();
    expect(
      document.querySelector('[data-testid="training-review-dialog-error"]')?.textContent,
    ).toBe("Coach.Notebook.Error.Conflict");
    expect(answer.value).toBe("Keep this text");
    expect(onSaved).not.toHaveBeenCalled();

    mocks.notebookCreateTrainingReview.mockResolvedValueOnce({ id: "rev-coach" });
    await save();
    const calls = mocks.notebookCreateTrainingReview.mock.calls;
    expect(calls.map(([, base]) => base)).toEqual([{ kind: "nothing" }, { kind: "replace" }]);
    expect(calls[1][0]).toEqual(calls[0][0]);
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  test("a new review waits with its training minutes and Save for puzzles solved elsewhere", async () => {
    const account = deferred<TrainingLogged>();
    mocks.notebookLogAccountTraining.mockReturnValueOnce(account.promise);
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <TrainingReviewDialog
            target={{
              mode: "create",
              offer: { periodKind: "week", startDate: "2026-11-16", endDate: "2026-11-22" },
            }}
            onClose={vi.fn()}
            onSaved={vi.fn()}
          />
        </MantineProvider>,
      );
    });
    await flush();
    const save = document.querySelector<HTMLButtonElement>(
      '[data-testid="training-review-save-button"]',
    );
    expect(save?.disabled).toBe(true);
    expect(mocks.notebookTrainingMinutesSummary).not.toHaveBeenCalled();
    expect(
      document.querySelector('[data-testid="training-review-facts-mistake-allowsMate"]'),
    ).not.toBeNull();
    // An account that could not be read holds nothing back: the shown figures are saved.
    await act(async () => account.resolve({ written: 0, complete: false }));
    await flush();
    expect(mocks.notebookTrainingMinutesSummary).toHaveBeenCalledTimes(1);
    expect(save?.disabled).toBe(false);
    mocks.notebookCreateTrainingReview.mockResolvedValueOnce({ id: "rev-new" });
    await act(async () => save?.click());
    await flush();
    const { factsJson } = mocks.notebookCreateTrainingReview.mock.calls[0][0];
    expect(parseTrainingReviewFacts(factsJson)?.training).toMatchObject({
      status: "ok",
      totalMinutes: 165,
    });
  });

  test("renderer field refusals appear beside their fields and send nothing (item 20)", async () => {
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <TrainingReviewDialog
            target={{
              mode: "create",
              offer: { periodKind: "month", startDate: "2026-10-01", endDate: "2026-10-31" },
            }}
            onClose={vi.fn()}
            onSaved={vi.fn()}
          />
        </MantineProvider>,
      );
    });
    await flush();

    // Answer over 4 KiB
    const answer0 = document.querySelector(
      '[data-testid="training-review-answer-0"]',
    ) as HTMLTextAreaElement;
    await act(async () => {
      setInputValue(answer0, "a".repeat(4 * 1024 + 1));
    });

    // Add 4 rating lines with distinct invalid cases: empty label, >64 char label, >4000 value, non-number value
    const addBtn = document.querySelector(
      '[data-testid="training-review-add-rating"]',
    ) as HTMLButtonElement;
    for (let i = 0; i < 4; i += 1) {
      await act(async () => {
        addBtn.click();
      });
    }
    await act(async () => {
      setInputValue(
        document.querySelector(
          '[data-testid="training-review-rating-label-0"]',
        ) as HTMLInputElement,
        "",
      );
      setInputValue(
        document.querySelector(
          '[data-testid="training-review-rating-value-0"]',
        ) as HTMLInputElement,
        "1500",
      );
      setInputValue(
        document.querySelector(
          '[data-testid="training-review-rating-label-1"]',
        ) as HTMLInputElement,
        "x".repeat(65),
      );
      setInputValue(
        document.querySelector(
          '[data-testid="training-review-rating-value-1"]',
        ) as HTMLInputElement,
        "1500",
      );
      setInputValue(
        document.querySelector(
          '[data-testid="training-review-rating-label-2"]',
        ) as HTMLInputElement,
        "Rapid",
      );
      setInputValue(
        document.querySelector(
          '[data-testid="training-review-rating-value-2"]',
        ) as HTMLInputElement,
        "4001",
      );
      setInputValue(
        document.querySelector(
          '[data-testid="training-review-rating-label-3"]',
        ) as HTMLInputElement,
        "Blitz",
      );
      setInputValue(
        document.querySelector(
          '[data-testid="training-review-rating-value-3"]',
        ) as HTMLInputElement,
        "abc",
      );
    });

    await act(async () => {
      (
        document.querySelector('[data-testid="training-review-save-button"]') as HTMLButtonElement
      ).click();
    });
    await flush();

    expect(mocks.notebookCreateTrainingReview).not.toHaveBeenCalled();
    expect(answer0.getAttribute("aria-invalid")).toBe("true");
    expect(
      document
        .querySelector('[data-testid="training-review-rating-label-0"]')
        ?.getAttribute("aria-invalid"),
    ).toBe("true");
    expect(
      document
        .querySelector('[data-testid="training-review-rating-label-1"]')
        ?.getAttribute("aria-invalid"),
    ).toBe("true");
    expect(
      document
        .querySelector('[data-testid="training-review-rating-value-2"]')
        ?.getAttribute("aria-invalid"),
    ).toBe("true");
    expect(
      document
        .querySelector('[data-testid="training-review-rating-value-3"]')
        ?.getAttribute("aria-invalid"),
    ).toBe("true");
  });

  test("edit mode loads stored review, shows stored or unreadable facts, updates answers & ratings only, and handles failed get (item 15)", async () => {
    const validFacts = JSON.stringify({
      version: 1,
      training: {
        status: "ok",
        areas: [{ name: "Tactics", minutes: 90, targetMinutes: 120 }],
        withoutAreaMinutes: 0,
        totalMinutes: 90,
        sessionCount: 2,
      },
      ownGames: {
        status: "ok",
        gameCount: 0,
        mistakesByKind: {
          allowsMate: 0,
          missesMate: 0,
          losesMaterial: 0,
          missesMaterial: 0,
          missesWin: 0,
          decisive: 0,
          other: 0,
        },
        cut: false,
      },
      gameNotes: {
        status: "ok",
        noteCount: 2,
        takeawaysByCategory: [
          { categoryName: "Time trouble", count: 4 },
          { categoryName: null, count: 2 },
        ],
        principlesKept: 2,
        principlesBroken: 1,
      },
    });
    const stored: TrainingReview = {
      id: "rev-edit-1",
      periodKind: "month",
      startDate: "2026-10-01",
      endDate: "2026-10-31",
      answers: [{ question: "Stored question?", answer: "Original answer" }],
      ratings: [{ label: "Rapid", value: 1620 }],
      factsJson: validFacts,
      createdAt: 1,
      updatedAt: 1,
    };

    mocks.notebookGetTrainingReview.mockResolvedValueOnce(stored);
    mocks.notebookUpdateTrainingReview.mockResolvedValueOnce({
      ...stored,
      answers: [{ question: "Stored question?", answer: "Edited answer" }],
      ratings: [{ label: "Rapid", value: 1650 }],
    });

    const onSaved = vi.fn();
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <TrainingReviewDialog
            target={{ mode: "edit", reviewId: "rev-edit-1" }}
            onClose={vi.fn()}
            onSaved={onSaved}
          />
        </MantineProvider>,
      );
    });
    await flush();

    // Verify period, Block 1 bar/target tick, Block 2 zero-games sentence, Block 3 note count & category bars (item 19).
    expect(document.querySelector('[data-testid="training-review-period"]')?.textContent).toBe(
      formatCalendarDateRange("2026-10-01", "2026-10-31", undefined),
    );
    const area0Fill = document.querySelector(
      '[data-testid="training-review-facts-training-area-0"] [data-bar-fill]',
    ) as HTMLElement;
    const area0Ref = document.querySelector(
      '[data-testid="training-review-facts-training-area-0"] [data-reference]',
    ) as HTMLElement;
    expect(area0Fill.style.width).toBe("75%");
    expect(area0Ref.style.left).toBe("100%");
    expect(
      document.querySelector('[data-testid="training-review-facts-own-games-empty"]'),
    ).not.toBeNull();
    expect(
      document.querySelector('[data-testid="training-review-facts-game-notes-count"]')?.textContent,
    ).toContain('"count":2');
    const cat0Fill = document.querySelector(
      '[data-testid="training-review-facts-category-0"] [data-bar-fill]',
    ) as HTMLElement;
    const cat1Fill = document.querySelector(
      '[data-testid="training-review-facts-category-1"] [data-bar-fill]',
    ) as HTMLElement;
    expect(cat0Fill.style.width).toBe("100%");
    expect(cat1Fill.style.width).toBe("50%");

    // Edit answer and rating and save via notebookUpdateTrainingReview (answers + ratings only).
    await act(async () => {
      setInputValue(
        document.querySelector('[data-testid="training-review-answer-0"]') as HTMLTextAreaElement,
        "Edited answer",
      );
      setInputValue(
        document.querySelector(
          '[data-testid="training-review-rating-value-0"]',
        ) as HTMLInputElement,
        "1650",
      );
    });
    await act(async () => {
      (
        document.querySelector('[data-testid="training-review-save-button"]') as HTMLButtonElement
      ).click();
    });
    await flush();
    expect(mocks.notebookUpdateTrainingReview).toHaveBeenCalledWith(
      {
        id: "rev-edit-1",
        answers: [{ question: "Stored question?", answer: "Edited answer", writer: "user" }],
        ratings: [{ label: "Rapid", value: 1650, writer: "user" }],
      },
      { kind: "loaded", updatedAt: 1 },
    );
    expect(onSaved).toHaveBeenCalledTimes(1);

    // Unreadable facts in edit mode shows the one line + answers.
    mocks.notebookGetTrainingReview.mockResolvedValueOnce({
      ...stored,
      id: "rev-edit-2",
      factsJson: JSON.stringify({ version: 99 }),
    });
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <TrainingReviewDialog
            target={{ mode: "edit", reviewId: "rev-edit-2" }}
            onClose={vi.fn()}
            onSaved={onSaved}
          />
        </MantineProvider>,
      );
    });
    await flush();
    expect(
      document.querySelector('[data-testid="training-review-facts-unreadable"]'),
    ).not.toBeNull();
    expect(
      (document.querySelector('[data-testid="training-review-answer-0"]') as HTMLTextAreaElement)
        .value,
    ).toBe("Original answer");

    // Failed get (including cancelled) resets previous period, shows retry, and offers NO save.
    mocks.notebookGetTrainingReview.mockRejectedValueOnce(new NotebookCommandError("cancelled"));
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <TrainingReviewDialog
            target={{ mode: "edit", reviewId: "rev-edit-3" }}
            onClose={vi.fn()}
            onSaved={onSaved}
          />
        </MantineProvider>,
      );
    });
    await flush();
    expect(document.querySelector('[data-testid="training-review-period"]')).toBeNull();
    expect(
      document.querySelector('[data-testid="training-review-dialog-load-error"]'),
    ).not.toBeNull();
    expect(document.querySelector('[data-testid="training-review-save-button"]')).toBeNull();
  });

  test("a review the Coach saved without facts loads them on edit and stores them once (area 3)", async () => {
    const stored: TrainingReview = {
      id: "rev-coach-edit",
      periodKind: "week",
      startDate: "2026-12-07",
      endDate: "2026-12-13",
      answers: [{ question: "What went well?", answer: "Clock management.", writer: "coach" }],
      ratings: [],
      factsJson: null,
      createdAt: 1,
      updatedAt: 1,
    };
    mocks.notebookGetTrainingReview.mockResolvedValueOnce(stored);
    mocks.notebookGetTrainingPlan.mockResolvedValueOnce({ plan: null, setupDismissed: false });
    mocks.notebookTrainingMinutesSummary.mockResolvedValueOnce({
      byArea: [],
      withoutAreaMinutes: 0,
      totalMinutes: 0,
      sessionCount: 0,
      doneTaskCount: 0,
    });
    mocks.reviewCacheQueryReviewedWindow.mockResolvedValueOnce({ rows: [], cut: false });
    mocks.notebookGameNoteFactsSummary.mockResolvedValueOnce({
      noteCount: 0,
      takeawaysByCategory: [],
      principlesKept: 0,
      principlesBroken: 0,
    });
    const account = deferred<TrainingLogged>();
    mocks.notebookLogAccountTraining.mockReturnValueOnce(account.promise);
    mocks.notebookFillTrainingReviewFacts.mockResolvedValueOnce(true);
    mocks.notebookUpdateTrainingReview.mockResolvedValueOnce(stored);
    getDefaultStore().set(noteTimeClassesAtom, ["classical"]);
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <TrainingReviewDialog
            target={{ mode: "edit", reviewId: "rev-coach-edit" }}
            onClose={vi.fn()}
            onSaved={vi.fn()}
          />
        </MantineProvider>,
      );
    });
    await flush();
    expect(mocks.notebookTrainingMinutesSummary).not.toHaveBeenCalled();
    await act(async () => account.resolve({ written: 0, complete: true }));
    await flush();
    expect(document.body.textContent).not.toContain("Coach.Training.Review.Facts.StoredUnreadable");
    expect(mocks.notebookFillTrainingReviewFacts).toHaveBeenCalledTimes(1);
    expect(mocks.notebookFillTrainingReviewFacts.mock.calls[0][0]).toBe("rev-coach-edit");
    // Saved unchanged, the Coach's answer stays the Coach's.
    await act(async () => {
      (
        document.querySelector('[data-testid="training-review-save-button"]') as HTMLButtonElement
      ).click();
    });
    await flush();
    expect(mocks.notebookUpdateTrainingReview.mock.calls[0][0].answers[0].writer).toBe("coach");
    expect(mocks.notebookGameNoteFactsSummary.mock.calls[0][0].timeClasses).toEqual(["classical"]);
  });

  test("editing a Coach review shows its loaded facts and makes only the changed lines the player's (area 3)", async () => {
    const stored: TrainingReview = {
      id: "rev-coach-month",
      periodKind: "month",
      startDate: "2026-11-01",
      endDate: "2026-11-30",
      answers: [
        { question: "What went well?", answer: "Clock management.", writer: "coach" },
        { question: "What next?", answer: "Endgames.", writer: "coach" },
      ],
      ratings: [
        { label: "FIDE", value: 1840, writer: "coach" },
        { label: "DWZ", value: 1790, writer: "coach" },
        { label: "Rapid", value: 1650, writer: "coach" },
      ],
      factsJson: null,
      createdAt: 1,
      updatedAt: 1,
    };
    mocks.notebookGetTrainingReview.mockResolvedValueOnce(stored);
    mocks.notebookFillTrainingReviewFacts.mockResolvedValueOnce(true);
    mocks.notebookUpdateTrainingReview.mockResolvedValueOnce(stored);
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <TrainingReviewDialog
            target={{ mode: "edit", reviewId: "rev-coach-month" }}
            onClose={vi.fn()}
            onSaved={vi.fn()}
          />
        </MantineProvider>,
      );
    });
    await flush();
    await flush();
    // The facts load as for a new review and show in the dialog.
    expect(
      document.querySelector('[data-testid="training-review-facts-training-area-0"]'),
    ).not.toBeNull();
    expect(
      document.querySelector('[data-testid="training-review-facts-game-notes-count"]'),
    ).not.toBeNull();

    await act(async () => {
      setInputValue(
        document.querySelector('[data-testid="training-review-answer-1"]') as HTMLTextAreaElement,
        "Endgames and calculation.",
      );
      setInputValue(
        document.querySelector(
          '[data-testid="training-review-rating-value-1"]',
        ) as HTMLInputElement,
        "1800",
      );
      setInputValue(
        document.querySelector(
          '[data-testid="training-review-rating-label-2"]',
        ) as HTMLInputElement,
        "Blitz",
      );
    });
    await act(async () => {
      (
        document.querySelector('[data-testid="training-review-save-button"]') as HTMLButtonElement
      ).click();
    });
    await flush();
    const payload = mocks.notebookUpdateTrainingReview.mock.calls[0][0];
    expect(payload.answers.map((a: { writer: string }) => a.writer)).toEqual(["coach", "user"]);
    expect(payload.ratings).toEqual([
      { label: "FIDE", value: 1840, writer: "coach" },
      { label: "DWZ", value: 1800, writer: "user" },
      { label: "Blitz", value: 1650, writer: "user" },
    ]);
  });

  test("ignores stale fact-block responses from an earlier period opening (item 17)", async () => {
    const oldMinutes = deferred<TrainingMinutesSummary>();
    const oldGames = deferred<ReviewedWindowResult>();
    const oldNotes = deferred<GameNoteFactsSummary>();

    mocks.notebookTrainingMinutesSummary
      .mockReturnValueOnce(oldMinutes.promise)
      .mockResolvedValueOnce({
        byArea: [{ areaId: "a1", minutes: 45 }],
        withoutAreaMinutes: 0,
        totalMinutes: 45,
        sessionCount: 1,
        doneTaskCount: 0,
      });
    mocks.reviewCacheQueryReviewedWindow
      .mockReturnValueOnce(oldGames.promise)
      .mockResolvedValueOnce({ rows: [makeReviewedRow(0, 1)], cut: false });
    mocks.notebookGameNoteFactsSummary.mockReturnValueOnce(oldNotes.promise).mockResolvedValueOnce({
      noteCount: 1,
      takeawaysByCategory: [{ categoryId: "c1", categoryName: "New Cat", count: 1 }],
      principlesKept: 1,
      principlesBroken: 0,
    });
    mocks.notebookCreateTrainingReview.mockResolvedValueOnce({
      id: "rev-new",
      periodKind: "week",
      startDate: "2026-11-23",
      endDate: "2026-11-29",
      answers: [],
      ratings: [],
      factsJson: null,
      createdAt: 1,
      updatedAt: 1,
    });

    const renderTarget = async (target: TrainingReviewDialogTarget) => {
      await act(async () => {
        root.render(
          <MantineProvider env="test">
            <TrainingReviewDialog target={target} onClose={vi.fn()} onSaved={vi.fn()} />
          </MantineProvider>,
        );
      });
    };

    // Open for period 1 (fact requests stay pending).
    await renderTarget({
      mode: "create",
      offer: { periodKind: "week", startDate: "2026-11-16", endDate: "2026-11-22" },
    });
    await flush();

    // Reopen for period 2 (fact requests resolve immediately).
    await renderTarget({
      mode: "create",
      offer: { periodKind: "week", startDate: "2026-11-23", endDate: "2026-11-29" },
    });
    await flush();

    // Now resolve period 1's stale fact requests with completely different numbers.
    await act(async () => {
      oldMinutes.resolve({
        byArea: [{ areaId: "a1", minutes: 999 }],
        withoutAreaMinutes: 0,
        totalMinutes: 999,
        sessionCount: 99,
        doneTaskCount: 0,
      });
      oldGames.resolve({ rows: [makeReviewedRow(9, 9)], cut: true });
      oldNotes.resolve({
        noteCount: 99,
        takeawaysByCategory: [{ categoryId: "c9", categoryName: "Old Stale Cat", count: 99 }],
        principlesKept: 99,
        principlesBroken: 99,
      });
    });
    await flush();

    // Save must store period 2's facts, NOT period 1's stale numbers.
    await act(async () => {
      (
        document.querySelector('[data-testid="training-review-save-button"]') as HTMLButtonElement
      ).click();
    });
    await flush();
    const payload = mocks.notebookCreateTrainingReview.mock.calls[0][0];
    const stored = JSON.parse(payload.factsJson);
    expect(stored.training.totalMinutes).toBe(45);
    expect(stored.ownGames.mistakesByKind.losesMaterial).toBe(1);
    expect(stored.gameNotes.noteCount).toBe(1);
  });

  test("counts the game notes of the chosen time control, shows it and stores it", async () => {
    getDefaultStore().set(noteTimeClassesAtom, ["classical"]);
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <TrainingReviewDialog
            target={{
              mode: "create",
              offer: { periodKind: "week", startDate: "2026-11-16", endDate: "2026-11-22" },
            }}
            onClose={vi.fn()}
            onSaved={vi.fn()}
          />
        </MantineProvider>,
      );
    });
    await flush();
    // The stored choice is read again at the mount; that loads nothing twice.
    expect(mocks.notebookGameNoteFactsSummary).toHaveBeenCalledTimes(1);
    expect(mocks.notebookGameNoteFactsSummary).toHaveBeenLastCalledWith({
      startDateKey: "20261116",
      endDateKey: "20261122",
      timeClasses: ["classical"],
    });
    expect(document.querySelector('[data-testid$="-game-notes-count"]')!.textContent).toContain(
      " · TimeControl.Classical",
    );
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('[data-testid="training-review-save-button"]')!
        .click();
    });
    await flush();
    const { factsJson } = mocks.notebookCreateTrainingReview.mock.calls[0][0];
    expect(parseTrainingReviewFacts(factsJson)?.gameNotes).toMatchObject({
      status: "ok",
      timeClasses: ["classical"],
    });
  });

  test("requests the three fact blocks with exact arguments for both a week and a month (item 6a)", async () => {
    const renderCreate = async (offer: {
      periodKind: "week" | "month";
      startDate: string;
      endDate: string;
    }) => {
      await act(async () => {
        root.render(
          <MantineProvider env="test">
            <TrainingReviewDialog
              target={{ mode: "create", offer }}
              onClose={vi.fn()}
              onSaved={vi.fn()}
            />
          </MantineProvider>,
        );
      });
      await flush();
    };

    // Weekly review
    await renderCreate({
      periodKind: "week",
      startDate: "2026-11-16",
      endDate: "2026-11-22",
    });
    expect(mocks.notebookTrainingMinutesSummary).toHaveBeenLastCalledWith({
      startDate: "2026-11-16",
      endDate: "2026-11-22",
    });
    expect(mocks.reviewCacheQueryReviewedWindow).toHaveBeenLastCalledWith({
      rulesVersion: REVIEW_RULES_VERSION,
      mode: { kind: "dateRange", startDateKey: "20261116", endDateKey: "20261122" },
      timeClasses: [],
      userSide: null,
    });
    expect(mocks.notebookGameNoteFactsSummary).toHaveBeenLastCalledWith({
      startDateKey: "20261116",
      endDateKey: "20261122",
      timeClasses: [],
    });

    // Monthly review
    await renderCreate({
      periodKind: "month",
      startDate: "2026-10-01",
      endDate: "2026-10-31",
    });
    expect(mocks.notebookTrainingMinutesSummary).toHaveBeenLastCalledWith({
      startDate: "2026-10-01",
      endDate: "2026-10-31",
    });
    expect(mocks.reviewCacheQueryReviewedWindow).toHaveBeenLastCalledWith({
      rulesVersion: REVIEW_RULES_VERSION,
      mode: { kind: "dateRange", startDateKey: "20261001", endDateKey: "20261031" },
      timeClasses: [],
      userSide: null,
    });
    expect(mocks.notebookGameNoteFactsSummary).toHaveBeenLastCalledWith({
      startDateKey: "20261001",
      endDateKey: "20261031",
      timeClasses: [],
    });
  });
});

describe("TrainingReviewsView", () => {
  test("a review the Coach saved shows its answers as the Coach's and gets its facts filled once (area 3)", async () => {
    const coachReview: TrainingReview = {
      id: "rev-coach",
      periodKind: "month",
      startDate: "2026-11-01",
      endDate: "2026-11-30",
      answers: [
        { question: "What went well?", answer: "Clock management.", writer: "coach" },
        { question: "What next?", answer: "Endgames, mine.", writer: "user" },
      ],
      ratings: [{ label: "FIDE", value: 1840, writer: "coach" }],
      factsJson: null,
      createdAt: 1,
      updatedAt: 1,
    };
    mocks.notebookGetTrainingPlan.mockResolvedValueOnce({ plan: null, setupDismissed: false });
    mocks.notebookTrainingMinutesSummary.mockResolvedValueOnce({
      byArea: [],
      withoutAreaMinutes: 0,
      totalMinutes: 0,
      sessionCount: 0,
      doneTaskCount: 0,
    });
    mocks.reviewCacheQueryReviewedWindow.mockResolvedValueOnce({ rows: [], cut: false });
    mocks.notebookGameNoteFactsSummary.mockResolvedValueOnce({
      noteCount: 0,
      takeawaysByCategory: [],
      principlesKept: 0,
      principlesBroken: 0,
    });
    mocks.notebookFillTrainingReviewFacts.mockResolvedValueOnce(true);
    mocks.notebookListTrainingReviews.mockResolvedValueOnce({ reviews: [coachReview], total: 1 });
    getDefaultStore().set(noteTimeClassesAtom, ["classical"]);
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <TrainingReviewsView
            offers={{ weekly: null, monthly: null }}
            skippingByKind={IDLE_SKIPPING_OFFERS}
            skipError={null}
            onStartReview={vi.fn()}
            onSkipOffer={vi.fn()}
            onEditReview={vi.fn()}
            onReviewDeleted={vi.fn()}
            reloadKey={0}
            onStoreFatal={vi.fn()}
          />
        </MantineProvider>,
      );
    });
    await flush();
    await flush();
    const coachAnswer = host.querySelector('[data-testid="training-review-answer-coach"]');
    expect(coachAnswer?.textContent).toContain("Clock management.");
    expect(coachAnswer?.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe(
      "Coach.Notebook.Badge.WrittenByCoach",
    );
    const ownAnswer = host.querySelector('[data-testid="training-review-answer"]');
    expect(ownAnswer?.textContent).toBe("Endgames, mine.");
    expect(ownAnswer?.querySelector('[role="img"]')).toBeNull();
    expect(host.querySelector('[data-testid="training-review-rating-coach"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="training-review-card-facts-unreadable"]')).toBeNull();
    // The facts are computed as for a new review, stored once and shown on the card without
    // reading the list again.
    expect(mocks.notebookFillTrainingReviewFacts).toHaveBeenCalledTimes(1);
    expect(mocks.notebookFillTrainingReviewFacts.mock.calls[0][0]).toBe("rev-coach");
    // It counts the notes of the chosen time control, as a new review does.
    expect(mocks.notebookGameNoteFactsSummary.mock.calls[0][0].timeClasses).toEqual(["classical"]);
    expect(
      parseTrainingReviewFacts(mocks.notebookFillTrainingReviewFacts.mock.calls[0][1])?.gameNotes,
    ).toMatchObject({ timeClasses: ["classical"] });
    expect(mocks.notebookListTrainingReviews).toHaveBeenCalledTimes(1);
    const facts = "training-review-card-facts-rev-coach";
    expect(host.querySelector(`[data-testid="${facts}-training-total"]`)).not.toBeNull();
    expect(host.querySelector(`[data-testid="${facts}-own-games-empty"]`)).not.toBeNull();
    expect(host.querySelector('[data-testid$="-loading"]')).toBeNull();
  });

  const coachWeek = (id: string, startDate: string, endDate: string): TrainingReview => ({
    id,
    periodKind: "week",
    startDate,
    endDate,
    answers: [{ question: "Q?", answer: "A.", writer: "coach" }],
    ratings: [],
    factsJson: null,
    createdAt: 1,
    updatedAt: 1,
  });
  const renderReviews = async (reloadKey = 0) => {
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <TrainingReviewsView
            offers={{ weekly: null, monthly: null }}
            skippingByKind={IDLE_SKIPPING_OFFERS}
            skipError={null}
            onStartReview={vi.fn()}
            onSkipOffer={vi.fn()}
            onEditReview={vi.fn()}
            onReviewDeleted={vi.fn()}
            reloadKey={reloadKey}
            onStoreFatal={noop}
          />
        </MantineProvider>,
      );
    });
    await flush();
  };

  test("reviews without facts wait for one update of the training log", async () => {
    const account = deferred<TrainingLogged>();
    mocks.notebookLogAccountTraining.mockReturnValueOnce(account.promise);
    mocks.notebookFillTrainingReviewFacts.mockResolvedValue(true);
    mocks.notebookListTrainingReviews.mockResolvedValueOnce({
      reviews: [
        coachWeek("rev-b", "2026-12-14", "2026-12-20"),
        coachWeek("rev-a", "2026-12-07", "2026-12-13"),
      ],
      total: 2,
    });
    await renderReviews();
    expect(mocks.notebookTrainingMinutesSummary).not.toHaveBeenCalled();
    expect(mocks.notebookFillTrainingReviewFacts).not.toHaveBeenCalled();
    await act(async () => account.resolve({ written: 0, complete: true }));
    await flush();
    expect(mocks.notebookFillTrainingReviewFacts).toHaveBeenCalledTimes(2);
    expect(mocks.notebookLogPendingSessions).toHaveBeenCalledTimes(1);
    expect(mocks.notebookLogAccountTraining).toHaveBeenCalledTimes(1);
  });

  test("facts read from an incomplete log are shown, and read again with the list", async () => {
    mocks.notebookLogAccountTraining.mockResolvedValueOnce({ written: 0, complete: false });
    mocks.notebookFillTrainingReviewFacts.mockResolvedValue(true);
    // Every read answers with a list of its own, as the command does.
    mocks.notebookListTrainingReviews.mockImplementation(async () => ({
      reviews: [coachWeek("rev-a", "2026-12-07", "2026-12-13")],
      total: 1,
    }));
    await renderReviews();
    expect(
      host.querySelector('[data-testid="training-review-card-facts-rev-a-training-total"]'),
    ).not.toBeNull();
    expect(mocks.notebookFillTrainingReviewFacts).not.toHaveBeenCalled();
    await renderReviews(1);
    expect(mocks.notebookFillTrainingReviewFacts).toHaveBeenCalledTimes(1);
  });

  test("a Coach review's facts are shown but not stored when a block or the plan is unavailable, and a failed store still ends loading (area 3)", async () => {
    const review = (id: string): TrainingReview => ({
      id,
      periodKind: "week",
      startDate: "2026-12-07",
      endDate: "2026-12-13",
      answers: [{ question: "Q?", answer: "A.", writer: "coach" }],
      ratings: [],
      factsJson: null,
      createdAt: 1,
      updatedAt: 1,
    });
    // The plan cannot be read: the training block is unavailable rather than counted without
    // areas, and nothing is stored.
    mocks.notebookGetTrainingPlan.mockRejectedValueOnce(new Error("busy"));
    mocks.reviewCacheQueryReviewedWindow.mockResolvedValue({ rows: [], cut: false });
    mocks.notebookGameNoteFactsSummary.mockResolvedValue({
      noteCount: 0,
      takeawaysByCategory: [],
      principlesKept: 0,
      principlesBroken: 0,
    });
    mocks.notebookListTrainingReviews.mockResolvedValueOnce({
      reviews: [review("rev-noplan")],
      total: 1,
    });
    const view = (
      <MantineProvider env="test">
        <TrainingReviewsView
          offers={{ weekly: null, monthly: null }}
          skippingByKind={IDLE_SKIPPING_OFFERS}
          skipError={null}
          onStartReview={vi.fn()}
          onSkipOffer={vi.fn()}
          onEditReview={vi.fn()}
          onReviewDeleted={vi.fn()}
          reloadKey={0}
          onStoreFatal={vi.fn()}
        />
      </MantineProvider>
    );
    await act(async () => {
      root.render(view);
    });
    await flush();
    await flush();
    expect(mocks.notebookTrainingMinutesSummary).not.toHaveBeenCalled();
    expect(mocks.notebookFillTrainingReviewFacts).not.toHaveBeenCalled();
    expect(
      host.querySelector(
        '[data-testid="training-review-card-facts-rev-noplan-training-unavailable"]',
      ),
    ).not.toBeNull();
    expect(host.querySelector('[data-testid$="-loading"]')).toBeNull();

    // With the plan read but the store refusing, the card still shows its facts.
    await act(async () => {
      root.unmount();
    });
    root = createRoot(host);
    mocks.notebookGetTrainingPlan.mockResolvedValueOnce({ plan: null, setupDismissed: false });
    mocks.notebookTrainingMinutesSummary.mockResolvedValueOnce({
      byArea: [],
      withoutAreaMinutes: 0,
      totalMinutes: 0,
      sessionCount: 0,
      doneTaskCount: 0,
    });
    mocks.notebookFillTrainingReviewFacts.mockRejectedValueOnce(new Error("busy"));
    mocks.notebookListTrainingReviews.mockResolvedValueOnce({
      reviews: [review("rev-refused")],
      total: 1,
    });
    await act(async () => {
      root.render(view);
    });
    await flush();
    await flush();
    expect(mocks.notebookFillTrainingReviewFacts).toHaveBeenCalledTimes(1);
    expect(
      host.querySelector('[data-testid="training-review-card-facts-rev-refused-training-total"]'),
    ).not.toBeNull();
    expect(host.querySelector('[data-testid$="-loading"]')).toBeNull();
  });

  test("renders stored review with unreadable facts, supports edit & delete, and handles failed load + store fatal states", async () => {
    const unreadableReview: TrainingReview = {
      id: "rev-old",
      periodKind: "week",
      startDate: "2026-11-09",
      endDate: "2026-11-15",
      answers: [{ question: "What went well?", answer: "Steady study" }],
      ratings: [],
      factsJson: JSON.stringify({ version: 99 }),
      createdAt: 1,
      updatedAt: 1,
    };

    // First load fails -> retry succeeds.
    mocks.notebookListTrainingReviews
      .mockRejectedValueOnce(new NotebookCommandError("storage"))
      .mockResolvedValueOnce({ reviews: [unreadableReview], total: 1 });

    const onEdit = vi.fn();
    const onStoreFatal = vi.fn();
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <TrainingReviewsView
            offers={{ weekly: null, monthly: null }}
            skippingByKind={IDLE_SKIPPING_OFFERS}
            skipError={null}
            onStartReview={vi.fn()}
            onSkipOffer={vi.fn()}
            onEditReview={onEdit}
            onReviewDeleted={vi.fn()}
            reloadKey={0}
            onStoreFatal={onStoreFatal}
          />
        </MantineProvider>,
      );
    });
    await flush();

    expect(host.querySelector('[data-testid="training-reviews-error"]')).not.toBeNull();
    await act(async () => {
      (host.querySelector('[data-testid="training-reviews-retry"]') as HTMLButtonElement).click();
    });
    await flush();

    expect(
      host.querySelector('[data-testid="training-review-card-facts-unreadable"]'),
    ).not.toBeNull();
    expect(host.textContent).toContain("Steady study");

    // Edit triggers callback.
    await act(async () => {
      (host.querySelector('[data-testid="training-review-edit"]') as HTMLButtonElement).click();
    });
    expect(onEdit).toHaveBeenCalledWith(unreadableReview);

    // Delete asks once and deletes.
    mocks.notebookDeleteTrainingReview.mockResolvedValueOnce(undefined);
    mocks.notebookListTrainingReviews.mockResolvedValueOnce({ reviews: [], total: 0 });
    await act(async () => {
      (host.querySelector('[data-testid="training-review-delete"]') as HTMLButtonElement).click();
    });
    await flush();
    expect(document.querySelector('[data-testid="training-review-delete-dialog"]')).not.toBeNull();
    await act(async () => {
      (
        document.querySelector(
          '[data-testid="training-review-confirm-delete"]',
        ) as HTMLButtonElement
      ).click();
    });
    await flush();
    expect(mocks.notebookDeleteTrainingReview).toHaveBeenCalledWith("rev-old");

    // Store fatal state propagates.
    for (const fatal of ["unavailable", "damaged", "tooNew"] as const) {
      mocks.notebookListTrainingReviews.mockRejectedValueOnce(new NotebookCommandError(fatal));
      await act(async () => {
        root.render(
          <MantineProvider env="test">
            <TrainingReviewsView
              offers={{ weekly: null, monthly: null }}
              skippingByKind={IDLE_SKIPPING_OFFERS}
              skipError={null}
              onStartReview={vi.fn()}
              onSkipOffer={vi.fn()}
              onEditReview={onEdit}
              onReviewDeleted={vi.fn()}
              reloadKey={fatal === "unavailable" ? 1 : fatal === "damaged" ? 2 : 3}
              onStoreFatal={onStoreFatal}
            />
          </MantineProvider>,
        );
      });
      await flush();
      expect(onStoreFatal).toHaveBeenCalledWith(fatal);
    }
  });

  test("ignores an older list response and handles Load more + failed Load more keeping loaded rows (items 12, 18)", async () => {
    const rev1: TrainingReview = {
      id: "rev-1",
      periodKind: "week",
      startDate: "2026-11-16",
      endDate: "2026-11-22",
      answers: [{ question: "Q", answer: "Newest" }],
      ratings: [],
      factsJson: null,
      createdAt: 2,
      updatedAt: 2,
    };
    const rev2: TrainingReview = {
      id: "rev-2",
      periodKind: "week",
      startDate: "2026-11-09",
      endDate: "2026-11-15",
      answers: [{ question: "Q", answer: "Older page 2" }],
      ratings: [],
      factsJson: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const staleFirst = deferred<{ reviews: TrainingReview[]; total: number }>();

    mocks.notebookListTrainingReviews
      .mockReturnValueOnce(staleFirst.promise)
      .mockResolvedValueOnce({ reviews: [rev1], total: 2 });

    const renderView = async (reloadKey: number) => {
      await act(async () => {
        root.render(
          <MantineProvider env="test">
            <TrainingReviewsView
              offers={{ weekly: null, monthly: null }}
              skippingByKind={IDLE_SKIPPING_OFFERS}
              skipError={null}
              onStartReview={vi.fn()}
              onSkipOffer={vi.fn()}
              onEditReview={vi.fn()}
              onReviewDeleted={vi.fn()}
              reloadKey={reloadKey}
              onStoreFatal={vi.fn()}
            />
          </MantineProvider>,
        );
      });
    };

    await renderView(0);
    await renderView(1);
    await flush();

    // Resolve stale first response -> must be ignored.
    await act(async () => {
      staleFirst.resolve({
        reviews: [{ ...rev2, answers: [{ question: "Q", answer: "Stale answer" }] }],
        total: 1,
      });
    });
    await flush();
    expect(host.textContent).toContain("Newest");
    expect(host.textContent).not.toContain("Stale answer");

    // Failed Load more keeps rev1 visible and shows Retry.
    mocks.notebookListTrainingReviews.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await act(async () => {
      (
        host.querySelector('[data-testid="training-reviews-load-more"]') as HTMLButtonElement
      ).click();
    });
    await flush();
    expect(host.textContent).toContain("Newest");
    expect(host.querySelector('[data-testid="training-reviews-error"]')).not.toBeNull();

    // Retry appends rev2.
    mocks.notebookListTrainingReviews.mockResolvedValueOnce({ reviews: [rev2], total: 2 });
    await act(async () => {
      (host.querySelector('[data-testid="training-reviews-retry"]') as HTMLButtonElement).click();
    });
    await flush();
    expect(host.textContent).toContain("Newest");
    expect(host.textContent).toContain("Older page 2");
    expect(host.querySelectorAll('[data-testid="training-review-card"]')).toHaveLength(2);
  });
});

describe("Discuss with the Coach (step 4, K5)", () => {
  type Writable = Parameters<ReturnType<typeof getDefaultStore>["set"]>[0];
  const setOn = (on: boolean) => getDefaultStore().set(coachOn.atom as Writable, on as never);
  const review = (id: string, periodKind: "week" | "month", start: string, end: string) =>
    ({
      id,
      periodKind,
      startDate: start,
      endDate: end,
      answers: [],
      ratings: [],
      factsJson: null,
      createdAt: 1,
      updatedAt: 1,
    }) satisfies TrainingReview;

  afterEach(async () => {
    setOn(false);
    const { personalStartRequestAtom } = await import("@/state/personalCoach");
    getDefaultStore().set(personalStartRequestAtom, null);
  });

  async function renderView() {
    // Newest first, as the native list orders them.
    mocks.notebookListTrainingReviews.mockResolvedValue({
      reviews: [
        review("w2", "week", "2026-11-23", "2026-11-29"),
        review("m1", "month", "2026-10-01", "2026-10-31"),
        review("w1", "week", "2026-11-16", "2026-11-22"),
      ],
      total: 3,
    });
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <TrainingReviewsView
            offers={{ weekly: null, monthly: null }}
            skippingByKind={IDLE_SKIPPING_OFFERS}
            skipError={null}
            onStartReview={vi.fn()}
            onSkipOffer={vi.fn()}
            onEditReview={vi.fn()}
            onReviewDeleted={vi.fn()}
            reloadKey={0}
            onStoreFatal={vi.fn()}
          />
        </MantineProvider>,
      );
    });
    await flush();
  }

  test("is offered on the newest review of each kind only, and only with the personal coach on", async () => {
    await renderView();
    expect(host.querySelectorAll('[data-testid="training-review-discuss"]')).toHaveLength(0);
    await act(async () => setOn(true));
    const cards = [...host.querySelectorAll('[data-testid="training-review-card"]')];
    const withButton = cards.map(
      (card) => card.querySelector('[data-testid="training-review-discuss"]') !== null,
    );
    expect(withButton).toEqual([true, true, false]);
  });

  test("starts talking the review through with its kind and period and shows the Coach in the dock", async () => {
    setOn(true);
    await renderView();
    await act(async () =>
      (host.querySelectorAll('[data-testid="training-review-discuss"]')[0] as HTMLElement).click(),
    );
    const { personalStartRequestAtom } = await import("@/state/personalCoach");
    const { assistantPanelOpenAtom } = await import("@/state/coachAvailability");
    const request = getDefaultStore().get(personalStartRequestAtom);
    expect(request?.kind).toBe("reviewTalk");
    expect(request?.question).toBe(
      `PersonalCoach.ReviewTalk.FirstMessage.Week:${JSON.stringify({
        period: formatCalendarDateRange("2026-11-23", "2026-11-29", undefined),
      })}`,
    );
    expect(getDefaultStore().get(assistantPanelOpenAtom)).toBe(true);
  });

  test("the newest monthly review starts with its monthly first message", async () => {
    setOn(true);
    await renderView();
    await act(async () =>
      (host.querySelectorAll('[data-testid="training-review-discuss"]')[1] as HTMLElement).click(),
    );
    const { personalStartRequestAtom } = await import("@/state/personalCoach");
    expect(getDefaultStore().get(personalStartRequestAtom)?.question).toBe(
      `PersonalCoach.ReviewTalk.FirstMessage.Month:${JSON.stringify({
        period: formatCalendarDateRange("2026-10-01", "2026-10-31", undefined),
      })}`,
    );
  });
});
