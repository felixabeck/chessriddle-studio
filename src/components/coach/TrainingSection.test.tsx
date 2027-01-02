import { MantineProvider } from "@mantine/core";
import { createStore, Provider, useAtom } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type {
  TrainingLogged,
  TrainingMaterial,
  TrainingMaterialListResult,
  TrainingMinutesSummary,
  TrainingPlan,
  TrainingPlanState,
  TrainingSessionNote,
  TrainingSessionNoteListResult,
  TrainingTask,
} from "@/bindings";
import { NotebookCommandError } from "@/platform/coach";
import type { CoachTrainingView } from "@/routes/coach";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { stubScrollIntoView } from "@/tests/scrollIntoView";
import {
  TRAINING_MAX_AREA_NAME_CHARS,
  TRAINING_MAX_MATERIAL_KIND_CHARS,
  TRAINING_MAX_MATERIAL_LOCATION_CHARS,
  TRAINING_MAX_MATERIAL_NOTE_BYTES,
  TRAINING_MAX_MATERIAL_TITLE_CHARS,
  TRAINING_MAX_MATERIALS,
  TRAINING_MAX_PLAN_GOAL_BYTES,
  TRAINING_MAX_PLAN_NOTE_BYTES,
  TRAINING_MAX_REVIEW_QUESTION_CHARS,
  TRAINING_MAX_SESSION_MINUTES,
  TRAINING_MAX_SESSION_NOTES,
  TRAINING_MAX_SESSION_TEXT_BYTES,
  TRAINING_LIST_PAGE_SIZE,
  TRAINING_MAX_WEEKLY_TARGET_MINUTES,
} from "@/utils/coach/training";
import {
  coachNotebookRevisionAtom,
  coachTrainingCalendarDayRequestAtom,
  coachTrainingMonthOffsetAtom,
  coachTrainingOffsetsTodayAtom,
  coachTrainingSelectedDayAtom,
  coachTrainingViewAtom,
  coachTrainingWeekOffsetAtom,
  formatCalendarDateRange,
  PLAN_PROPOSAL_REQUEST_MAX_AGE_MS,
  placePlanProposalReviewRequest,
  planProposalReviewRequestAtom,
  resetPlanProposalRequestTimerForTests,
} from "./coachPageState";

const mocks = vi.hoisted(() => ({
  notificationsShow: vi.fn(),
  openExternalUrl: vi.fn(),
  notebookGetTrainingPlan: vi.fn(),
  notebookDismissTrainingSetup: vi.fn(),
  notebookSaveTrainingPlan: vi.fn(),
  notebookListMaterials: vi.fn(),
  notebookCreateMaterial: vi.fn(),
  notebookUpdateMaterial: vi.fn(),
  notebookSetMaterialStatus: vi.fn(),
  notebookDeleteMaterial: vi.fn(),
  notebookListSessionNotes: vi.fn(),
  notebookCreateSessionNote: vi.fn(),
  notebookUpdateSessionNote: vi.fn(),
  notebookDeleteSessionNote: vi.fn(),
  notebookTrainingMinutesSummary: vi.fn(),
  notebookLogPendingSessions: vi.fn(),
  logPlayedGames: vi.fn(),
  notebookLogAccountTraining: vi.fn(),
  notebookGetAutoLog: vi.fn(),
  notebookSetAutoLog: vi.fn(),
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
  notebookDamagedStatus: vi.fn(),
  notebookRestoreBackup: vi.fn(),
  notebookStartEmpty: vi.fn(),
}));

vi.mock("@/state/playedGamesLog", () => ({ logPlayedGames: mocks.logPlayedGames }));
vi.mock("@mantine/notifications", () => ({
  notifications: { show: mocks.notificationsShow },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
    i18n: { language: "en-US" },
  }),
}));

// A small page keeps the paging tests to a handful of cards instead of a production page of 100
// real cards rendered twice, the cost that timed out NotebookSection's twin test on CI.
vi.mock("@/utils/coach/training", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/coach/training")>()),
  TRAINING_LIST_PAGE_SIZE: 2,
}));

// Today's due rows read the Library; TrainingCalendar.test covers them (#21).
vi.mock("./TrainingDueRows", () => ({
  TodayTrainingProvider: ({ children }: { children: React.ReactNode }) => children,
  TrainingDueRows: () => null,
  TaskStartButton: () => null,
  useTodayTraining: () => null,
}));

vi.mock("@/platform/tauri", () => ({
  tauri: {
    openExternalUrl: mocks.openExternalUrl,
    notebookGetTrainingPlan: mocks.notebookGetTrainingPlan,
    notebookDismissTrainingSetup: mocks.notebookDismissTrainingSetup,
    notebookSaveTrainingPlan: mocks.notebookSaveTrainingPlan,
    notebookListMaterials: mocks.notebookListMaterials,
    notebookCreateMaterial: mocks.notebookCreateMaterial,
    notebookUpdateMaterial: mocks.notebookUpdateMaterial,
    notebookSetMaterialStatus: mocks.notebookSetMaterialStatus,
    notebookDeleteMaterial: mocks.notebookDeleteMaterial,
    notebookListSessionNotes: mocks.notebookListSessionNotes,
    notebookCreateSessionNote: mocks.notebookCreateSessionNote,
    notebookUpdateSessionNote: mocks.notebookUpdateSessionNote,
    notebookDeleteSessionNote: mocks.notebookDeleteSessionNote,
    notebookTrainingMinutesSummary: mocks.notebookTrainingMinutesSummary,
    notebookLogPendingSessions: mocks.notebookLogPendingSessions,
    notebookLogAccountTraining: mocks.notebookLogAccountTraining,
    notebookGetAutoLog: mocks.notebookGetAutoLog,
    notebookSetAutoLog: mocks.notebookSetAutoLog,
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
    notebookDamagedStatus: mocks.notebookDamagedStatus,
    notebookRestoreBackup: mocks.notebookRestoreBackup,
    notebookStartEmpty: mocks.notebookStartEmpty,
  },
}));

const { TrainingSection } = await import("./TrainingSection");
const { TrainingSessionNoteDialog } = await import("./TrainingSessionNoteDialog");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
if (typeof Element !== "undefined" && !Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

function makePlan(overrides: Partial<TrainingPlan> = {}): TrainingPlan {
  return {
    goal: "Reach 1800",
    note: "Rest on Sundays",
    firstWeekday: 1,
    areas: [
      { id: "area-1", name: "Tactics", weeklyTargetMinutes: 90, activities: [], sortOrder: 0 },
      { id: "area-2", name: "Endgames", weeklyTargetMinutes: null, activities: [], sortOrder: 1 },
    ],
    weeklyQuestions: [{ id: "wq-1", text: "What went well?", sortOrder: 0 }],
    monthlyQuestions: [{ id: "mq-1", text: "What improved?", sortOrder: 0 }],
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  };
}

function makeMaterial(overrides: Partial<TrainingMaterial> = {}): TrainingMaterial {
  return {
    id: "mat-1",
    title: "Woodpecker Method",
    kind: "Book",
    areaId: "area-1",
    location: "https://example.com/woodpecker",
    note: "Cycle 1",
    source: null,
    series: null,
    status: null,
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  };
}

function makeMaterialsResult(
  overrides: Partial<TrainingMaterialListResult> = {},
): TrainingMaterialListResult {
  return {
    materials: [],
    total: 0,
    kinds: [],
    areas: [],
    files: [],
    filesUnavailable: false,
    ...overrides,
  };
}

function deferredList() {
  let resolve!: (value: TrainingMaterialListResult) => void;
  const promise = new Promise<TrainingMaterialListResult>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function makeSessionNote(overrides: Partial<TrainingSessionNote> = {}): TrainingSessionNote {
  return {
    coachWritten: false,
    id: "sn-1",
    date: "2026-11-28",
    minutes: 45,
    areaId: "area-1",
    areaName: "Tactics",
    materialId: "mat-1",
    materialTitle: "Woodpecker Method",
    text: "Cycle 1 set A",
    source: null,
    solvedElsewhere: false,
    exercises: null,
    subject: null,
    taskId: null,
    taskTitle: null,
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  };
}

function makeSessionNotesResult(
  overrides: Partial<TrainingSessionNoteListResult> = {},
): TrainingSessionNoteListResult {
  return {
    notes: [],
    total: 0,
    ...overrides,
  };
}

function makeMinutesSummary(
  overrides: Partial<TrainingMinutesSummary> = {},
): TrainingMinutesSummary {
  return {
    byArea: [],
    withoutAreaMinutes: 0,
    totalMinutes: 0,
    sessionCount: 0,
    doneTaskCount: 0,
    ...overrides,
  };
}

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

/** What the Coach page hears when the review offers' inputs changed. */
const offerInputsChanged = vi.fn<() => void>();

function TrainingHarness({ today = "2026-11-29" }: { today?: string }) {
  const [view, setView] = useAtom(coachTrainingViewAtom);
  return (
    <TrainingSection
      activeView={view}
      onViewChange={setView}
      today={today}
      onOfferInputsChanged={offerInputsChanged}
    />
  );
}

describe("TrainingSection", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    installMatchMediaStub();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    vi.clearAllMocks();
    mocks.notebookGetTrainingPlan.mockResolvedValue({
      plan: null,
      setupDismissed: false,
    } satisfies TrainingPlanState);
    // The store remembers the answer: the section reads it again after "Not now".
    mocks.notebookDismissTrainingSetup.mockImplementation(async () => {
      mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: null, setupDismissed: true });
      return null;
    });
    mocks.notebookSaveTrainingPlan.mockResolvedValue(makePlan());
    mocks.notebookListMaterials.mockResolvedValue(makeMaterialsResult());
    mocks.notebookCreateMaterial.mockResolvedValue(makeMaterial());
    mocks.notebookUpdateMaterial.mockResolvedValue(makeMaterial());
    mocks.notebookSetMaterialStatus.mockResolvedValue(makeMaterial({ status: "completed" }));
    mocks.notebookDeleteMaterial.mockResolvedValue(null);
    mocks.notebookListSessionNotes.mockResolvedValue(makeSessionNotesResult());
    mocks.notebookCreateSessionNote.mockResolvedValue(makeSessionNote());
    mocks.notebookUpdateSessionNote.mockResolvedValue(makeSessionNote());
    mocks.notebookDeleteSessionNote.mockResolvedValue(null);
    mocks.notebookListCalendar.mockResolvedValue({
      events: [],
      occurrences: [],
      tasks: [],
      trained: [],
      truncated: false,
    });
    mocks.notebookTrainingMinutesSummary.mockResolvedValue(makeMinutesSummary());
    mocks.notebookLogPendingSessions.mockResolvedValue({ written: 0, complete: true });
    mocks.logPlayedGames.mockResolvedValue({ written: 0, complete: true });
    mocks.notebookLogAccountTraining.mockResolvedValue({ written: 0, complete: true });
    mocks.notebookGetAutoLog.mockResolvedValue(true);
    mocks.notebookSetAutoLog.mockImplementation(async (on: boolean) => on);
    mocks.notebookDamagedStatus.mockResolvedValue({ restorableBackupDate: null });
    mocks.notebookRestoreBackup.mockResolvedValue(null);
    mocks.notebookStartEmpty.mockResolvedValue(null);
    mocks.openExternalUrl.mockResolvedValue(null);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    document.body.innerHTML = "";
  });

  /** Picks a status in a material card's select. */
  async function chooseStatus(
    card: HTMLElement,
    name: "Active" | "Library" | "Completed" | "None",
  ) {
    await act(async () => {
      card
        .querySelector<HTMLInputElement>('input[data-testid="training-material-status"]')
        ?.click();
    });
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (el) =>
        el.textContent === `Coach.Training.MaterialStatus.${name}` &&
        el.closest('[role="listbox"]')?.parentElement?.style.display !== "none",
    );
    expect(option).toBeTruthy();
    await act(async () => option?.click());
  }

  let mountKey = 0;
  async function renderTraining(initialView: CoachTrainingView = "plan") {
    const store = createStore();
    store.set(coachTrainingViewAtom, initialView);
    const key = ++mountKey;
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <Provider store={store}>
            <TrainingHarness key={key} />
          </Provider>
        </MantineProvider>,
      );
    });
    return store;
  }

  test("a date change under the open calendar keeps a selected day's week on screen (f-20261215-01)", async () => {
    const store = createStore();
    store.set(coachTrainingViewAtom, "week");
    const renderAt = async (today: string) => {
      await act(async () => {
        root.render(
          <MantineProvider env="test">
            <Provider store={store}>
              <TrainingHarness today={today} />
            </Provider>
          </MantineProvider>,
        );
      });
    };

    await renderAt("2026-11-29");
    await act(async () => {});
    expect(store.get(coachTrainingOffsetsTodayAtom)).toBe("2026-11-29");
    await act(async () => {
      store.set(coachTrainingSelectedDayAtom, "2026-11-26");
    });
    expect(store.get(coachTrainingWeekOffsetAtom)).toBe(0);

    // Sunday -> Monday: the selected Thursday is now in last week.
    await renderAt("2026-11-30");
    await act(async () => {});
    expect(store.get(coachTrainingOffsetsTodayAtom)).toBe("2026-11-30");
    expect(store.get(coachTrainingWeekOffsetAtom)).toBe(-1);
    expect(store.get(coachTrainingMonthOffsetAtom)).toBe(0);
    expect(store.get(coachTrainingSelectedDayAtom)).toBe("2026-11-26");
  });

  test("a date change while the session dialog is open keeps the draft; the next open takes the new date (f-20261215-01)", async () => {
    const store = createStore();
    store.set(coachTrainingViewAtom, "week");
    const renderAt = async (today: string) => {
      await act(async () => {
        root.render(
          <MantineProvider env="test">
            <Provider store={store}>
              <TrainingHarness today={today} />
            </Provider>
          </MantineProvider>,
        );
      });
    };
    const dateInput = () =>
      document.querySelector('[data-testid="training-session-date-input"]') as HTMLInputElement;
    const textInput = () =>
      document.querySelector('[data-testid="training-session-text-input"]') as HTMLTextAreaElement;

    await renderAt("2026-11-29");
    await act(async () => {
      (
        container.querySelector('[data-testid="training-log-session-button"]') as HTMLButtonElement
      ).click();
    });
    await act(async () => {
      setInputValue(textInput(), "Late-night endgame study");
    });

    // Midnight passes with the dialog open.
    await renderAt("2026-11-30");
    expect(textInput().value).toBe("Late-night endgame study");
    expect(dateInput().value).toBe("2026-11-29");

    await act(async () => {
      Array.from(
        document.querySelectorAll<HTMLButtonElement>(
          '[data-testid="training-session-dialog"] button',
        ),
      )
        .find((b) => b.textContent === "Common.Cancel")!
        .click();
    });
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('[data-testid="training-session-discard-confirm"]')!
        .click();
    });
    await act(async () => {
      (
        container.querySelector('[data-testid="training-log-session-button"]') as HTMLButtonElement
      ).click();
    });
    expect(dateInput().value).toBe("2026-11-30");
    expect(textInput().value).toBe("");
  });

  test("setup offers three answers; Not now dismisses and Start a plan reopens setup; failed Not now keeps question", async () => {
    mocks.notebookDismissTrainingSetup.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await renderTraining();

    expect(container.querySelector('[data-testid="training-setup-card"]')).not.toBeNull();
    const notNow = container.querySelector(
      '[data-testid="training-setup-not-now"]',
    ) as HTMLButtonElement;
    expect(notNow).not.toBeNull();

    // Failed "Not now" keeps the setup question and shows a notice.
    await act(async () => {
      notNow.click();
    });
    expect(container.querySelector('[data-testid="training-setup-card"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="training-setup-dismiss-error"]')).not.toBeNull();

    // Succeeding "Not now" moves to the views with quiet "Start a plan".
    await act(async () => {
      notNow.click();
    });
    expect(container.querySelector('[data-testid="training-plan-empty"]')).not.toBeNull();
    const startBtn = container.querySelector(
      '[data-testid="training-plan-start-button"]',
    ) as HTMLButtonElement;
    expect(startBtn).not.toBeNull();

    // Clicking "Start a plan" reopens the setup question.
    await act(async () => {
      startBtn.click();
    });
    expect(container.querySelector('[data-testid="training-setup-card"]')).not.toBeNull();
  });

  test("the materials read again when a Coach turn changes the notebook (step 21)", async () => {
    const store = await renderTraining("materials");
    await act(async () => {
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    const reads = () => mocks.notebookListMaterials.mock.calls.length;
    const before = reads();
    expect(before).toBeGreaterThan(0);
    await act(async () => store.set(coachNotebookRevisionAtom, (n) => n + 1));
    await vi.waitFor(() => expect(reads()).toBeGreaterThan(before));
  });

  test("an empty materials list stays as it is while a Coach answer reloads it (2026-12-10)", async () => {
    const store = await renderTraining("materials");
    await act(async () => {
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    const empty = () => container.querySelector('[data-testid="training-materials-empty"]');
    expect(empty()).not.toBeNull();
    mocks.notebookListMaterials.mockImplementationOnce(() => new Promise(() => {}));
    await act(async () => store.set(coachNotebookRevisionAtom, (n) => n + 1));
    expect(empty()).not.toBeNull();
    expect(container.querySelector('[data-testid="training-materials-loading"]')).toBeNull();
  });

  test("the calendar reads again after a task is added, after a Coach write, and shows a requested day", async () => {
    const store = await renderTraining("week");
    await act(async () => {
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    const reads = () => mocks.notebookListCalendar.mock.calls.length;
    const sessionReads = () => mocks.notebookListSessionNotes.mock.calls.length;
    const before = { calendar: reads(), sessions: sessionReads() };
    expect(before.calendar).toBeGreaterThan(0);

    mocks.notebookCreateTasks.mockResolvedValueOnce([]);
    const input = container.querySelector(
      '[data-testid="training-day-add-input"]',
    ) as HTMLInputElement;
    await act(async () => setInputValue(input, "Endgame drill"));
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await vi.waitFor(() => expect(reads()).toBeGreaterThan(before.calendar));
    expect(sessionReads()).toBeGreaterThan(before.sessions);
    expect(offerInputsChanged).toHaveBeenCalled();

    // Tasks added from a Coach answer bump the notebook revision.
    const afterAdd = reads();
    await act(async () => store.set(coachNotebookRevisionAtom, (n) => n + 1));
    await vi.waitFor(() => expect(reads()).toBeGreaterThan(afterAdd));

    // "Show in calendar": the day is taken once the plan is known, and the request is cleared.
    await act(async () => store.set(coachTrainingCalendarDayRequestAtom, "2026-12-14"));
    await vi.waitFor(() =>
      expect(mocks.notebookListCalendar).toHaveBeenCalledWith({
        startDate: "2026-12-07",
        endDate: "2026-12-27",
      }),
    );
    expect(store.get(coachTrainingCalendarDayRequestAtom)).toBeNull();
    expect(store.get(coachTrainingSelectedDayAtom)).toBe("2026-12-14");
  });

  test("a requested day waits for the plan, whose first weekday decides the week", async () => {
    let resolvePlan!: (state: TrainingPlanState) => void;
    mocks.notebookGetTrainingPlan.mockReturnValueOnce(
      new Promise<TrainingPlanState>((resolve) => {
        resolvePlan = resolve;
      }),
    );
    const store = createStore();
    store.set(coachTrainingViewAtom, "week");
    // Asked before the Training page has read its plan.
    store.set(coachTrainingCalendarDayRequestAtom, "2026-12-05");
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <Provider store={store}>
            <TrainingHarness key={++mountKey} />
          </Provider>
        </MantineProvider>,
      );
    });
    expect(store.get(coachTrainingCalendarDayRequestAtom)).toBe("2026-12-05");

    // Weeks start on Sunday: Saturday 2026-12-05 lies in the week of today, Sunday 2026-11-29.
    await act(async () =>
      resolvePlan({ plan: makePlan({ firstWeekday: 7 }), setupDismissed: false }),
    );
    await vi.waitFor(() => expect(store.get(coachTrainingCalendarDayRequestAtom)).toBeNull());
    expect(store.get(coachTrainingSelectedDayAtom)).toBe("2026-12-05");
    expect(store.get(coachTrainingWeekOffsetAtom)).toBe(0);
    expect(store.get(coachTrainingMonthOffsetAtom)).toBe(1);
  });

  test("a day shown on a section last opened yesterday is not shifted a second time (f-20261215-01)", async () => {
    const store = createStore();
    store.set(coachTrainingViewAtom, "week");
    // The section was last shown the day before; its offsets still count from then.
    store.set(coachTrainingOffsetsTodayAtom, "2026-11-28");
    store.set(coachTrainingCalendarDayRequestAtom, "2026-12-05");
    mocks.notebookGetTrainingPlan.mockResolvedValueOnce({
      plan: makePlan({ firstWeekday: 7 }),
      setupDismissed: false,
    });
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <Provider store={store}>
            <TrainingHarness key={++mountKey} />
          </Provider>
        </MantineProvider>,
      );
    });
    await vi.waitFor(() => expect(store.get(coachTrainingCalendarDayRequestAtom)).toBeNull());
    await act(async () => {});
    expect(store.get(coachTrainingOffsetsTodayAtom)).toBe("2026-11-29");
    expect(store.get(coachTrainingSelectedDayAtom)).toBe("2026-12-05");
    expect(store.get(coachTrainingWeekOffsetAtom)).toBe(0);
    expect(store.get(coachTrainingMonthOffsetAtom)).toBe(1);
  });

  describe("without a plan and before the setup was answered (step 8b, D6)", () => {
    const q = (testId: string) => container.querySelectorAll(`[data-testid="${testId}"]`);

    test("the tabs and Log a session stand beside the setup card, which sits above the week view", async () => {
      await renderTraining("week");
      for (const tab of ["week", "plan", "materials", "reviews"]) {
        expect(q(`training-tab-${tab}`)).toHaveLength(1);
      }
      expect(q("training-log-session-button")).toHaveLength(1);
      expect(q("training-setup-card")).toHaveLength(1);
      const card = q("training-setup-card")[0];
      const week = q("training-week-view")[0];
      expect(week).toBeDefined();
      expect(card.compareDocumentPosition(week) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    test("the Plan tab holds one setup card in place of the plan view", async () => {
      await renderTraining("plan");
      expect(q("training-setup-card")).toHaveLength(1);
      expect(q("training-setup-not-now")).toHaveLength(1);
      expect(q("training-plan-empty")).toHaveLength(0);
      expect(q("training-week-view")).toHaveLength(0);
    });

    test("Materials work without a plan: a material can be added", async () => {
      await renderTraining("materials");
      expect(q("training-setup-card")).toHaveLength(0);
      expect(q("training-materials-view")).toHaveLength(1);
      await act(async () => {
        (q("training-materials-add-button")[0] as HTMLButtonElement).click();
      });
      const titleInput = document.querySelector(
        '[data-testid="training-material-title-input"]',
      ) as HTMLInputElement;
      await act(async () => {
        setInputValue(titleInput, "Dvoretsky Endgame Manual");
      });
      await act(async () => {
        (
          document.querySelector(
            '[data-testid="training-material-save-button"]',
          ) as HTMLButtonElement
        ).click();
      });
      expect(mocks.notebookCreateMaterial).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Dvoretsky Endgame Manual" }),
      );
      expect(mocks.notebookDismissTrainingSetup).not.toHaveBeenCalled();
    });

    test("a session logged without a plan shows at once in This week, under the setup card", async () => {
      await renderTraining("week");
      await act(async () => {
        (q("training-log-session-button")[0] as HTMLButtonElement).click();
      });
      await act(async () => {
        setInputValue(
          document.querySelector('[data-testid="training-session-date-input"]') as HTMLInputElement,
          "2026-11-27",
        );
        setInputValue(
          document.querySelector(
            '[data-testid="training-session-minutes-input"]',
          ) as HTMLInputElement,
          "30",
        );
        setInputValue(
          document.querySelector(
            '[data-testid="training-session-text-input"]',
          ) as HTMLTextAreaElement,
          "Played through a rook ending",
        );
      });
      const created = makeSessionNote({ text: "Played through a rook ending", minutes: 30 });
      mocks.notebookCreateSessionNote.mockResolvedValueOnce(created);
      mocks.notebookListSessionNotes.mockResolvedValue(
        makeSessionNotesResult({ notes: [created], total: 1 }),
      );
      await act(async () => {
        (
          document.querySelector(
            '[data-testid="training-session-save-button"]',
          ) as HTMLButtonElement
        ).click();
      });
      expect(mocks.notebookCreateSessionNote).toHaveBeenCalled();
      await vi.waitFor(() =>
        expect(q("training-week-view")[0]?.textContent).toContain("Played through a rook ending"),
      );
      expect(q("training-setup-card")).toHaveLength(1);
      expect(mocks.notebookDismissTrainingSetup).not.toHaveBeenCalled();
    });

    test("Not now on the week tab keeps the tabs and leaves the week view", async () => {
      await renderTraining("week");
      await act(async () => {
        (q("training-setup-not-now")[0] as HTMLButtonElement).click();
      });
      expect(mocks.notebookDismissTrainingSetup).toHaveBeenCalledTimes(1);
      expect(q("training-setup-card")).toHaveLength(0);
      expect(q("training-week-view")).toHaveLength(1);
      expect(q("training-tab-plan")).toHaveLength(1);
      expect(q("training-log-session-button")).toHaveLength(1);
    });
  });

  test("suggestion is editable, marked as a suggestion, and not stored before saving", async () => {
    await renderTraining();

    const suggestBtn = container.querySelector(
      '[data-testid="training-setup-template"]',
    ) as HTMLButtonElement;
    await act(async () => {
      suggestBtn.click();
    });

    const hoursInput = container.querySelector(
      '[data-testid="training-setup-hours-input"]',
    ) as HTMLInputElement;
    await act(async () => {
      setInputValue(hoursInput, "5");
    });

    const buildBtn = container.querySelector(
      '[data-testid="training-setup-use-template"]',
    ) as HTMLButtonElement;
    await act(async () => {
      buildBtn.click();
    });

    // Suggestion dialog opened with banner, 4 areas, 3+3 questions; nothing saved yet!
    expect(
      document.querySelector('[data-testid="training-plan-suggestion-banner"]'),
    ).not.toBeNull();
    expect(mocks.notebookSaveTrainingPlan).not.toHaveBeenCalled();

    const areaNames = document.querySelectorAll<HTMLInputElement>(
      '[data-testid="training-plan-area-name"]',
    );
    expect(areaNames).toHaveLength(4);

    // Edit first area before saving.
    await act(async () => {
      setInputValue(areaNames[0], "Classical games");
    });

    const saveBtn = document.querySelector(
      '[data-testid="training-plan-save-button"]',
    ) as HTMLButtonElement;
    await act(async () => {
      saveBtn.click();
    });

    expect(mocks.notebookSaveTrainingPlan).toHaveBeenCalledTimes(1);
    const sent = mocks.notebookSaveTrainingPlan.mock.calls[0][0];
    expect(sent.areas[0].name).toBe("Classical games");
    expect(sent.note).toBe("Coach.Training.Suggestion.Note");
    expect(sent.areas.map((a: { weeklyTargetMinutes: number }) => a.weeklyTargetMinutes)).toEqual([
      75, 75, 75, 75,
    ]);
    expect(sent.weeklyQuestions).toHaveLength(3);
    expect(sent.monthlyQuestions).toHaveLength(3);
  });

  test("plan editor validates duplicate area names, edits two empty questions apart, and shows native invalidInput at top keeping text", async () => {
    await renderTraining();

    const ownBtn = container.querySelector(
      '[data-testid="training-setup-own"]',
    ) as HTMLButtonElement;
    await act(async () => {
      ownBtn.click();
    });

    // Add two empty weekly question rows and edit them independently (keyed apart from text).
    const addWeeklyQ = document.querySelector(
      '[data-testid="training-plan-add-weekly-question"]',
    ) as HTMLButtonElement;
    await act(async () => {
      addWeeklyQ.click();
      addWeeklyQ.click();
    });
    const wqInputs = document.querySelectorAll<HTMLInputElement>(
      '[data-testid="training-plan-weekly-question-input"]',
    );
    expect(wqInputs).toHaveLength(2);
    await act(async () => {
      setInputValue(wqInputs[0], "First question");
      setInputValue(wqInputs[1], "Second question");
    });
    expect(wqInputs[0].value).toBe("First question");
    expect(wqInputs[1].value).toBe("Second question");

    // Add two areas with duplicate names (case-insensitive) -> client refusal beside field.
    const addArea = document.querySelector(
      '[data-testid="training-plan-add-area"]',
    ) as HTMLButtonElement;
    await act(async () => {
      addArea.click();
      addArea.click();
    });
    const areaNames = document.querySelectorAll<HTMLInputElement>(
      '[data-testid="training-plan-area-name"]',
    );
    await act(async () => {
      setInputValue(areaNames[0], "Tactics");
      setInputValue(areaNames[1], "tactics");
    });

    const saveBtn = document.querySelector(
      '[data-testid="training-plan-save-button"]',
    ) as HTMLButtonElement;
    await act(async () => {
      saveBtn.click();
    });
    expect(mocks.notebookSaveTrainingPlan).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Coach.Training.Validation.AreaNameDuplicate");

    // Fix duplicate, then reject save with native invalidInput -> top-of-dialog error, text kept.
    await act(async () => {
      setInputValue(areaNames[1], "Endgames");
    });
    mocks.notebookSaveTrainingPlan.mockRejectedValueOnce(new NotebookCommandError("invalidInput"));
    await act(async () => {
      saveBtn.click();
    });

    const topErr = document.querySelector('[data-testid="training-plan-dialog-error"]');
    expect(topErr).not.toBeNull();
    expect(topErr?.textContent).toContain("Coach.Training.Error.InvalidInput");
    expect(
      document.querySelectorAll('[data-testid="training-plan-dialog"] [data-error="true"]'),
    ).toHaveLength(0);
    expect(areaNames[0].value).toBe("Tactics");
    expect(areaNames[1].value).toBe("Endgames");
  });

  test("editing an existing plan hydrates fields and preserves area ids across rename, swap, add, and remove", async () => {
    const existing = makePlan({
      goal: "Reach 1900",
      note: "Rest on Friday",
      firstWeekday: 7,
      areas: [
        {
          id: "area-1",
          name: "Tactics",
          weeklyTargetMinutes: 90,
          activities: ["practice"],
          sortOrder: 0,
        },
        {
          id: "area-2",
          name: "Endgames",
          weeklyTargetMinutes: 60,
          activities: ["endgames"],
          sortOrder: 1,
        },
        { id: "area-3", name: "Openings", weeklyTargetMinutes: null, activities: [], sortOrder: 2 },
      ],
      weeklyQuestions: [{ id: "wq-1", text: "What went well?", sortOrder: 0 }],
      monthlyQuestions: [{ id: "mq-1", text: "What improved?", sortOrder: 0 }],
    });
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: existing, setupDismissed: false });

    await renderTraining("plan");

    const editBtn = container.querySelector(
      '[data-testid="training-plan-edit-button"]',
    ) as HTMLButtonElement;
    await act(async () => {
      editBtn.click();
    });

    const goalInput = document.querySelector(
      '[data-testid="training-plan-goal-input"]',
    ) as HTMLTextAreaElement;
    const noteInput = document.querySelector(
      '[data-testid="training-plan-note-input"]',
    ) as HTMLTextAreaElement;
    expect(goalInput.value).toBe("Reach 1900");
    expect(noteInput.value).toBe("Rest on Friday");

    const areaRows = () =>
      document.querySelectorAll<HTMLDivElement>('[data-testid="training-plan-area-row"]');
    expect(areaRows()).toHaveLength(3);

    // Rename area-1 ("Tactics") to area-2's former name ("Endgames"), rename area-2 to "Tactics",
    // swap their order (move area-2 up), remove area-3, and add a new area.
    const initialNames = document.querySelectorAll<HTMLInputElement>(
      '[data-testid="training-plan-area-name"]',
    );
    await act(async () => {
      setInputValue(initialNames[0], "Endgames");
      setInputValue(initialNames[1], "Tactics");
    });

    // Move row 1 (area-2, now "Tactics") up to index 0.
    const moveUpRow1 = areaRows()[1].querySelector(
      'button[aria-label="Coach.Training.Action.MoveUp"]',
    ) as HTMLButtonElement;
    await act(async () => {
      moveUpRow1.click();
    });

    // Remove row 2 (area-3, "Openings").
    const removeRow2 = areaRows()[2].querySelector(
      'button[aria-label="Coach.Training.Action.RemoveArea"]',
    ) as HTMLButtonElement;
    await act(async () => {
      removeRow2.click();
    });

    // Add a new area row.
    const addArea = document.querySelector(
      '[data-testid="training-plan-add-area"]',
    ) as HTMLButtonElement;
    await act(async () => {
      addArea.click();
    });
    const updatedNames = document.querySelectorAll<HTMLInputElement>(
      '[data-testid="training-plan-area-name"]',
    );
    expect(updatedNames).toHaveLength(3);
    await act(async () => {
      setInputValue(updatedNames[2], "Strategy");
    });

    const saveBtn = document.querySelector(
      '[data-testid="training-plan-save-button"]',
    ) as HTMLButtonElement;
    await act(async () => {
      saveBtn.click();
    });

    expect(mocks.notebookSaveTrainingPlan).toHaveBeenCalledTimes(1);
    const payload = mocks.notebookSaveTrainingPlan.mock.calls[0][0];
    expect(payload.firstWeekday).toBe(7);
    expect(payload.areas).toEqual([
      { id: "area-2", name: "Tactics", weeklyTargetMinutes: 60, activities: ["endgames"] },
      { id: "area-1", name: "Endgames", weeklyTargetMinutes: 90, activities: ["practice"] },
      { id: null, name: "Strategy", weeklyTargetMinutes: null, activities: [] },
    ]);
  });

  describe("the plan editor while the plan is read again (f-20261229-15)", () => {
    const byTestId = <T extends HTMLElement>(testId: string) =>
      document.querySelector(`[data-testid="${testId}"]`) as T;
    const click = (testId: string) => act(async () => byTestId(testId).click());
    const type = (testId: string, value: string) =>
      act(async () => setInputValue(byTestId<HTMLInputElement>(testId), value));
    /** What the end of a Coach answer does. */
    const raiseRevision = (store: ReturnType<typeof createStore>) =>
      act(async () => store.set(coachNotebookRevisionAtom, (n) => n + 1));

    test("Edit keeps the draft and the version it was opened with", async () => {
      let updatedAt = 2000;
      // A new object per read, as the real command answers: one shared object hides the defect.
      mocks.notebookGetTrainingPlan.mockImplementation(async () => ({
        plan: makePlan({ updatedAt }),
        setupDismissed: false,
      }));
      const store = await renderTraining("plan");
      await click("training-plan-edit-button");
      await type("training-plan-goal-input", "My typed goal");

      await raiseRevision(store);
      expect(byTestId<HTMLTextAreaElement>("training-plan-goal-input").value).toBe("My typed goal");

      // The Coach changed the plan: the save names the version the player saw, so it is refused.
      updatedAt = 9999;
      const reads = mocks.notebookGetTrainingPlan.mock.calls.length;
      await raiseRevision(store);
      expect(mocks.notebookGetTrainingPlan.mock.calls.length).toBeGreaterThan(reads);
      await click("training-plan-save-button");
      expect(mocks.notebookSaveTrainingPlan).toHaveBeenCalledWith(
        expect.objectContaining({ goal: "My typed goal" }),
        { kind: "loaded", updatedAt: 2000 },
      );
    });

    test("an own plan stays a new plan when the Coach creates one meanwhile", async () => {
      const store = await renderTraining("plan");
      await click("training-setup-own");
      await type("training-plan-goal-input", "My typed goal");

      mocks.notebookGetTrainingPlan.mockImplementation(async () => ({
        plan: makePlan(),
        setupDismissed: false,
      }));
      await raiseRevision(store);
      expect(byTestId<HTMLTextAreaElement>("training-plan-goal-input").value).toBe("My typed goal");
      await click("training-plan-save-button");
      expect(mocks.notebookSaveTrainingPlan).toHaveBeenCalledWith(
        expect.objectContaining({ goal: "My typed goal", areas: [] }),
        { kind: "nothing" },
      );
    });

    test("the setup card keeps the typed hours, and an answered setup stays answered", async () => {
      const store = await renderTraining("plan");
      await click("training-setup-template");
      await type("training-setup-hours-input", "12");
      const read = deferred<TrainingPlanState>();
      mocks.notebookGetTrainingPlan.mockReturnValueOnce(read.promise);
      await raiseRevision(store);
      expect(byTestId<HTMLInputElement>("training-setup-hours-input").value).toBe("12");

      // "Not now" while that read runs: its older answer does not bring the card back.
      mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: null, setupDismissed: true });
      await click("training-setup-back");
      await click("training-setup-not-now");
      await act(async () => read.resolve({ plan: null, setupDismissed: false }));
      expect(byTestId("training-setup-card")).toBeNull();
    });

    test("the reopened setup card keeps the typed hours too", async () => {
      mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: null, setupDismissed: true });
      const store = await renderTraining("plan");
      await click("training-plan-start-button");
      await click("training-setup-template");
      await type("training-setup-hours-input", "12");
      await raiseRevision(store);
      expect(byTestId<HTMLInputElement>("training-setup-hours-input").value).toBe("12");
    });

    test("a recovered store shows no setup card before its plan was read", async () => {
      const store = await renderTraining("plan");
      expect(byTestId("training-setup-card")).not.toBeNull();
      mocks.notebookGetTrainingPlan.mockRejectedValueOnce(new NotebookCommandError("damaged"));
      await raiseRevision(store);
      const read = deferred<TrainingPlanState>();
      mocks.notebookGetTrainingPlan.mockReturnValue(read.promise);
      await click("notebook-recover-empty");
      expect(byTestId("notebook-store-damaged")).toBeNull();
      expect(byTestId("training-setup-card")).toBeNull();
      await act(async () => read.resolve({ plan: null, setupDismissed: false }));
      expect(byTestId("training-setup-card")).not.toBeNull();
    });

    test("a read that began before the save does not put the older plan back", async () => {
      mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
      mocks.notebookSaveTrainingPlan.mockResolvedValue(makePlan({ goal: "Saved goal" }));
      const store = await renderTraining("plan");
      await click("training-plan-edit-button");
      const read = deferred<TrainingPlanState>();
      mocks.notebookGetTrainingPlan.mockReturnValueOnce(read.promise);
      await raiseRevision(store);
      await click("training-plan-save-button");
      await act(async () => read.resolve({ plan: makePlan(), setupDismissed: false }));
      expect(byTestId("training-plan-card").textContent).toContain("Saved goal");
    });
  });

  test("removing a stored area says what happens to its training, and adding it again keeps it (f-20261229-20)", async () => {
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    await renderTraining("plan");
    const click = (el: Element | null) => act(async () => (el as HTMLElement).click());
    const notice = () => document.querySelector('[data-testid="training-plan-removed-areas"]');
    const names = () =>
      document.querySelectorAll<HTMLInputElement>('[data-testid="training-plan-area-name"]');
    const removeRow = (index: number) =>
      click(
        document.querySelectorAll('button[aria-label="Coach.Training.Action.RemoveArea"]')[index],
      );
    const addArea = () => click(document.querySelector('[data-testid="training-plan-add-area"]'));

    await click(container.querySelector('[data-testid="training-plan-edit-button"]'));
    expect(notice()).toBeNull();

    // Neither a rename nor a row that was never saved is a removal.
    await act(async () => setInputValue(names()[0], "Calculation"));
    await addArea();
    await removeRow(2);
    expect(notice()).toBeNull();

    await removeRow(1);
    expect(notice()?.textContent).toBe(
      'Coach.Training.PlanDialog.RemovedAreas:{"areas":"Endgames"}',
    );

    await addArea();
    await act(async () => setInputValue(names()[1], "endgames"));
    expect(notice()).toBeNull();
    await click(document.querySelector('[data-testid="training-plan-save-button"]'));
    expect(
      mocks.notebookSaveTrainingPlan.mock.calls[0][0].areas.map(
        (area: { id: string | null; name: string }) => [area.id, area.name],
      ),
    ).toEqual([
      ["area-1", "Calculation"],
      ["area-2", "endgames"],
    ]);
  });

  test("an activity chosen for one area leaves the other", async () => {
    mocks.notebookGetTrainingPlan.mockResolvedValue({
      plan: makePlan({
        areas: [
          {
            id: "area-1",
            name: "Study",
            weeklyTargetMinutes: 90,
            activities: ["practice", "endgames"],
            sortOrder: 0,
          },
          { id: "area-2", name: "Fix", weeklyTargetMinutes: 60, activities: [], sortOrder: 1 },
        ],
      }),
      setupDismissed: false,
    });
    await renderTraining("plan");
    const press = (el: Element | null | undefined) => {
      expect(el).toBeTruthy();
      return act(async () => (el as HTMLElement).click());
    };
    await press(container.querySelector('[data-testid="training-plan-edit-button"]'));
    const fields = document.querySelectorAll<HTMLElement>(
      'input[data-testid="training-plan-area-activities"]',
    );
    expect(fields).toHaveLength(2);
    await press(fields[1]);
    const list = document.getElementById(fields[1].getAttribute("aria-controls") ?? "");
    await press(
      [...(list?.querySelectorAll('[role="option"]') ?? [])].find((option) =>
        option.textContent?.includes("Coach.Training.Activity.Endgames"),
      ),
    );
    await press(document.querySelector('[data-testid="training-plan-save-button"]'));
    const [{ areas }] = mocks.notebookSaveTrainingPlan.mock.calls[0];
    expect(areas.map((area: { activities: string[] }) => area.activities)).toEqual([
      ["practice"],
      ["endgames"],
    ]);
  });

  test("plan editor shows every renderer field refusal beside its field without sending", async () => {
    await renderTraining();
    await act(async () => {
      (container.querySelector('[data-testid="training-setup-own"]') as HTMLButtonElement).click();
    });

    const goalInput = document.querySelector(
      '[data-testid="training-plan-goal-input"]',
    ) as HTMLTextAreaElement;
    const noteInput = document.querySelector(
      '[data-testid="training-plan-note-input"]',
    ) as HTMLTextAreaElement;
    const addArea = document.querySelector(
      '[data-testid="training-plan-add-area"]',
    ) as HTMLButtonElement;
    const addWq = document.querySelector(
      '[data-testid="training-plan-add-weekly-question"]',
    ) as HTMLButtonElement;
    const saveBtn = document.querySelector(
      '[data-testid="training-plan-save-button"]',
    ) as HTMLButtonElement;

    await act(async () => {
      addArea.click();
      addArea.click();
      addWq.click();
      addWq.click();
    });

    const areaNames = document.querySelectorAll<HTMLInputElement>(
      '[data-testid="training-plan-area-name"]',
    );
    const areaTargets = document.querySelectorAll<HTMLInputElement>(
      '[data-testid="training-plan-area-target"]',
    );
    const wqInputs = document.querySelectorAll<HTMLInputElement>(
      '[data-testid="training-plan-weekly-question-input"]',
    );

    await act(async () => {
      setInputValue(goalInput, "g".repeat(TRAINING_MAX_PLAN_GOAL_BYTES + 1));
      setInputValue(noteInput, "n".repeat(TRAINING_MAX_PLAN_NOTE_BYTES + 1));
      setInputValue(areaNames[0], "   ");
      setInputValue(areaTargets[0], "abc");
      setInputValue(areaNames[1], "x".repeat(TRAINING_MAX_AREA_NAME_CHARS + 1));
      setInputValue(areaTargets[1], String(TRAINING_MAX_WEEKLY_TARGET_MINUTES + 1));
      setInputValue(wqInputs[0], "   ");
      setInputValue(wqInputs[1], "q".repeat(TRAINING_MAX_REVIEW_QUESTION_CHARS + 1));
    });

    await act(async () => {
      saveBtn.click();
    });

    expect(mocks.notebookSaveTrainingPlan).not.toHaveBeenCalled();
    const dialogText = document.querySelector('[data-testid="training-plan-dialog"]')?.textContent;
    expect(dialogText).toContain("Coach.Training.Validation.GoalTooLarge");
    expect(dialogText).toContain("Coach.Training.Validation.NoteTooLarge");
    expect(dialogText).toContain("Coach.Training.Validation.AreaNameRequired");
    expect(dialogText).toContain("Coach.Training.Validation.AreaNameTooLong");
    expect(dialogText).toContain("Coach.Training.Validation.WholeNumber");
    expect(dialogText).toContain("Coach.Training.Validation.TargetOutOfRange");
    expect(dialogText).toContain("Coach.Training.Validation.QuestionRequired");
    expect(dialogText).toContain("Coach.Training.Validation.QuestionTooLong");
  });

  test("materials view renders valid http(s) location as link and plain/userinfo location as text and asks before a delete", async () => {
    mocks.notebookGetTrainingPlan.mockResolvedValue({
      plan: makePlan(),
      setupDismissed: false,
    });
    mocks.notebookListMaterials.mockResolvedValue(
      makeMaterialsResult({
        materials: [
          makeMaterial({
            id: "m-link",
            title: "Online Course",
            location: "https://example.com/course",
          }),
          makeMaterial({
            id: "m-plain",
            title: "Paper Book",
            location: "Shelf 3",
          }),
          makeMaterial({
            id: "m-userinfo",
            title: "Userinfo URL",
            location: "https://user:pass@example.com/private",
          }),
        ],
        total: 3,
        kinds: ["Book"],
        areas: makePlan().areas,
      }),
    );

    await renderTraining("materials");

    const links = container.querySelectorAll('[data-testid="training-material-link"]');
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute("href")).toBe("https://example.com/course");

    const plainLocations = container.querySelectorAll(
      '[data-testid="training-material-location-text"]',
    );
    expect(plainLocations).toHaveLength(2);
    expect(plainLocations[0].textContent).toBe("Shelf 3");
    expect(plainLocations[1].textContent).toBe("https://user:pass@example.com/private");

    // Delete asks once via confirmation modal.
    const deleteBtn = container.querySelector(
      '[data-testid="training-material-delete"]',
    ) as HTMLButtonElement;
    await act(async () => {
      deleteBtn.click();
    });
    expect(mocks.notebookDeleteMaterial).not.toHaveBeenCalled();
    expect(
      document.querySelector('[data-testid="training-material-delete-dialog"]'),
    ).not.toBeNull();

    const confirmDelete = document.querySelector(
      '[data-testid="training-material-confirm-delete"]',
    ) as HTMLButtonElement;
    await act(async () => {
      confirmDelete.click();
    });
    expect(mocks.notebookDeleteMaterial).toHaveBeenCalledWith("m-link");
  });

  test("a material's attached file shows with the helper line, and an unreadable store says so", async () => {
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    mocks.notebookListMaterials.mockResolvedValue(
      makeMaterialsResult({
        materials: [makeMaterial({ id: "with" }), makeMaterial({ id: "without" })],
        total: 2,
        files: [
          {
            materialId: "with",
            name: "book.txt",
            kind: "text",
            parts: 3,
            textBytes: 10,
            cut: false,
            unreadablePages: 0,
            pictures: 0,
            picturesMissing: false,
            addedAt: 100,
          },
        ],
      }),
    );
    await renderTraining("materials");
    const summaries = document.querySelectorAll('[data-testid="training-material-file-summary"]');
    expect(summaries).toHaveLength(1);
    expect(summaries[0]?.textContent).toContain('"name":"book.txt"');
    // The personal Coach is off in this store: no attach action, but the file and Remove stay.
    expect(document.querySelector('[data-testid="training-material-file-attach"]')).toBeNull();
    expect(document.querySelector('[data-testid="training-material-file-remove"]')).not.toBeNull();
    expect(
      document.querySelector('[data-testid="training-materials-file-helper"]')?.textContent,
    ).toBe("Coach.Training.Materials.File.Helper");
    expect(
      document.querySelector('[data-testid="training-materials-files-unavailable"]'),
    ).toBeNull();

    mocks.notebookListMaterials.mockResolvedValue(
      makeMaterialsResult({
        materials: [makeMaterial({ id: "with" })],
        total: 1,
        filesUnavailable: true,
      }),
    );
    act(() => root.unmount());
    root = createRoot(container);
    await renderTraining("materials");
    expect(
      document.querySelector('[data-testid="training-materials-files-unavailable"]')?.textContent,
    ).toBe("Coach.Training.Materials.File.Unavailable");
    expect(document.querySelector('[data-testid="training-material-file-summary"]')).toBeNull();
    expect(document.querySelector('[data-testid="training-materials-file-helper"]')).toBeNull();
  });

  test("a failing second page shows the error, never the first page as the whole list", async () => {
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    const all = Array.from({ length: 3 }, (_, i) => makeMaterial({ id: `m-${i}` }));
    const page = ({ offset }: { offset: number }) =>
      makeMaterialsResult({ materials: all.slice(offset, offset + 2), total: 3 });
    mocks.notebookListMaterials.mockImplementation(async (query: { offset: number }) => {
      if (query.offset > 0) throw new NotebookCommandError("storage");
      return page(query);
    });
    await renderTraining("materials");
    expect(container.querySelector('[data-testid="training-materials-error"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="training-material-card"]')).toBeNull();
    expect(container.querySelector('[data-testid="training-materials-filter"]')).toBeNull();
    expect(container.querySelector('[data-testid="training-materials-empty"]')).toBeNull();

    mocks.notebookListMaterials.mockImplementation(async (query: { offset: number }) =>
      page(query),
    );
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="training-materials-retry"]')
        ?.click();
    });
    expect(container.querySelectorAll('[data-testid="training-material-card"]')).toHaveLength(3);
  });

  test("a Coach answer's reload reads every page of materials with their files (2026-12-10)", async () => {
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    // TRAINING_LIST_PAGE_SIZE is 2 in this file: three materials make one full page and one short.
    const all = Array.from({ length: 3 }, (_, i) => makeMaterial({ id: `m-${i}` }));
    mocks.notebookListMaterials.mockImplementation(async ({ offset }: { offset: number }) =>
      makeMaterialsResult({
        materials: all.slice(offset, offset + 2),
        total: 3,
        // Only the first page could not read its files.
        filesUnavailable: offset === 0,
      }),
    );
    const store = await renderTraining("materials");
    const cards = () => container.querySelectorAll('[data-testid="training-material-card"]');
    expect(cards()).toHaveLength(3);

    mocks.notebookListMaterials.mockClear();
    await act(async () => store.set(coachNotebookRevisionAtom, (n) => n + 1));
    await act(async () => {});
    expect(
      mocks.notebookListMaterials.mock.calls.map((call) => (call[0] as { offset: number }).offset),
    ).toEqual([0, 2]);
    expect(cards()).toHaveLength(3);
    expect(
      container.querySelector('[data-testid="training-materials-files-unavailable"]'),
    ).not.toBeNull();
  });

  test("a reload after an action on one material keeps every card mounted, so a running read survives", async () => {
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    mocks.notebookListMaterials.mockResolvedValue(
      makeMaterialsResult({
        materials: [makeMaterial({ id: "a", title: "A" }), makeMaterial({ id: "b", title: "B" })],
        total: 2,
      }),
    );
    await renderTraining("materials");
    const cardsBefore = Array.from(
      container.querySelectorAll('[data-testid="training-material-card"]'),
    );
    expect(cardsBefore).toHaveLength(2);
    const reload = deferredList();
    mocks.notebookListMaterials.mockReturnValueOnce(reload.promise);
    await chooseStatus(cardsBefore[1] as HTMLElement, "Library");
    expect(mocks.notebookSetMaterialStatus).toHaveBeenCalledWith("b", "library");
    // While the reload is pending the cards stay, and afterwards they are the same nodes.
    expect(container.querySelectorAll('[data-testid="training-material-card"]')).toHaveLength(2);
    await act(async () => {
      reload.resolve(
        makeMaterialsResult({
          materials: [makeMaterial({ id: "a", title: "A" }), makeMaterial({ id: "b", title: "B" })],
          total: 2,
        }),
      );
      await reload.promise;
    });
    const cardsAfter = Array.from(
      container.querySelectorAll('[data-testid="training-material-card"]'),
    );
    expect(cardsAfter[0]).toBe(cardsBefore[0]);
  });

  test("material dialog shows native invalidInput, full (500 limit), and notFound at top keeping text", async () => {
    mocks.notebookGetTrainingPlan.mockResolvedValue({
      plan: makePlan(),
      setupDismissed: false,
    });
    mocks.notebookListMaterials.mockResolvedValue(makeMaterialsResult());

    await renderTraining("materials");

    const addBtn = container.querySelector(
      '[data-testid="training-materials-add-button"]',
    ) as HTMLButtonElement;
    await act(async () => {
      addBtn.click();
    });

    const titleInput = document.querySelector(
      '[data-testid="training-material-title-input"]',
    ) as HTMLInputElement;
    await act(async () => {
      setInputValue(titleInput, "Dvoretsky Endgame Manual");
    });
    const saveBtn = document.querySelector(
      '[data-testid="training-material-save-button"]',
    ) as HTMLButtonElement;

    for (const [code, expectedText] of [
      ["invalidInput", "Coach.Training.Error.InvalidInput"],
      [
        "full",
        `Coach.Training.Error.MaterialsFull:${JSON.stringify({ max: TRAINING_MAX_MATERIALS })}`,
      ],
      ["notFound", "Coach.Training.Error.NotFound"],
    ] as const) {
      mocks.notebookCreateMaterial.mockRejectedValueOnce(new NotebookCommandError(code));
      await act(async () => {
        saveBtn.click();
      });
      const topErr = document.querySelector('[data-testid="training-material-dialog-error"]');
      expect(topErr?.textContent).toContain(expectedText);
      expect(titleInput.value).toBe("Dvoretsky Endgame Manual");
    }
  });

  test("failed loads show retry in Plan and Materials views, and older list answers are ignored", async () => {
    // Plan view failed load + retry
    mocks.notebookGetTrainingPlan.mockRejectedValueOnce(new NotebookCommandError("storage"));
    const store = await renderTraining("plan");
    expect(container.querySelector('[data-testid="training-plan-error"]')).not.toBeNull();

    mocks.notebookGetTrainingPlan.mockResolvedValueOnce({
      plan: makePlan(),
      setupDismissed: false,
    });
    const retryPlan = container.querySelector(
      '[data-testid="training-plan-retry"]',
    ) as HTMLButtonElement;
    await act(async () => {
      retryPlan.click();
    });
    expect(container.querySelector('[data-testid="training-plan-card"]')).not.toBeNull();

    // Materials view: failed load + retry, then stale response ignored.
    const firstReq = deferred<TrainingMaterialListResult>();
    const secondReq = deferred<TrainingMaterialListResult>();
    mocks.notebookListMaterials.mockRejectedValueOnce(new NotebookCommandError("storage"));

    const materialsTab = container.querySelector(
      '[data-testid="training-tab-materials"]',
    ) as HTMLButtonElement;
    await act(async () => {
      materialsTab.click();
    });
    expect(container.querySelector('[data-testid="training-materials-error"]')).not.toBeNull();

    mocks.notebookListMaterials
      .mockReturnValueOnce(firstReq.promise)
      .mockReturnValueOnce(secondReq.promise);
    const retryMat = container.querySelector(
      '[data-testid="training-materials-retry"]',
    ) as HTMLButtonElement;
    await act(async () => {
      retryMat.click();
    });
    // A Coach answer triggers a newer request before firstReq settles.
    await act(async () => store.set(coachNotebookRevisionAtom, (n) => n + 1));

    await act(async () => {
      secondReq.resolve(
        makeMaterialsResult({
          materials: [makeMaterial({ id: "newer", title: "Newer Answer" })],
          total: 1,
        }),
      );
      await secondReq.promise;
    });
    await act(async () => {
      firstReq.resolve(
        makeMaterialsResult({
          materials: [makeMaterial({ id: "stale", title: "Stale Answer" })],
          total: 1,
        }),
      );
      await firstReq.promise;
    });

    expect(container.textContent).toContain("Newer Answer");
    expect(container.textContent).not.toContain("Stale Answer");
  });

  test.each([
    ["unavailable", "notebook-store-unavailable"],
    ["damaged", "notebook-store-damaged"],
    ["tooNew", "notebook-store-too-new"],
  ] as const)("renders fatal store state %s", async (code, testId) => {
    mocks.notebookGetTrainingPlan.mockRejectedValueOnce(new NotebookCommandError(code));
    await renderTraining("plan");
    expect(container.querySelector(`[data-testid="${testId}"]`)).not.toBeNull();
  });

  test("a material save refused as changed meanwhile keeps the text, says why, replaces on the next save, and starts over on reopen (f-20261211-05)", async () => {
    const existing = makeMaterial({
      id: "mat-conflict-1",
      title: "Original Book",
      updatedAt: 4321,
    });
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    mocks.notebookListMaterials.mockResolvedValue(
      makeMaterialsResult({
        materials: [existing],
        total: 1,
        kinds: [],
        areas: makePlan().areas,
      }),
    );
    await renderTraining("materials");

    const openEdit = async () => {
      await act(async () => {
        (
          container.querySelector('[data-testid="training-material-edit"]') as HTMLButtonElement
        ).click();
      });
    };
    const titleInput = () =>
      document.querySelector('[data-testid="training-material-title-input"]') as HTMLInputElement;
    const save = async () => {
      await act(async () => {
        (
          document.querySelector(
            '[data-testid="training-material-save-button"]',
          ) as HTMLButtonElement
        ).click();
      });
    };

    await openEdit();
    await act(async () => {
      setInputValue(titleInput(), "Mine");
    });
    mocks.notebookUpdateMaterial.mockRejectedValueOnce(new NotebookCommandError("conflict"));
    await save();
    expect(mocks.notebookUpdateMaterial).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "mat-conflict-1", title: "Mine" }),
      { kind: "loaded", updatedAt: 4321 },
    );
    expect(
      document.querySelector('[data-testid="training-material-dialog-error"]')?.textContent,
    ).toContain("Coach.Notebook.Error.Conflict");
    expect(titleInput().value).toBe("Mine");

    mocks.notebookUpdateMaterial.mockResolvedValueOnce(
      makeMaterial({ ...existing, title: "Mine" }),
    );
    await save();
    expect(mocks.notebookUpdateMaterial).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: "Mine" }),
      { kind: "replace" },
    );

    // A fresh edit is based on what it loads again, not on the earlier replace.
    await openEdit();
    mocks.notebookUpdateMaterial.mockResolvedValueOnce(existing);
    await save();
    expect(mocks.notebookUpdateMaterial).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "mat-conflict-1" }),
      { kind: "loaded", updatedAt: 4321 },
    );
  });

  test("material edit mode hydrates fields, updates via notebookUpdateMaterial, and keeps text with no field error on native invalidInput", async () => {
    const existing = makeMaterial({
      id: "mat-edit-1",
      title: "Original Book",
      kind: "Book",
      areaId: "area-1",
      location: "Shelf 1",
      note: "Chapter 1",
    });
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    mocks.notebookListMaterials.mockResolvedValue(
      makeMaterialsResult({
        materials: [existing],
        total: 1,
        kinds: ["Book"],
        areas: makePlan().areas,
      }),
    );

    await renderTraining("materials");

    await act(async () => {
      (
        container.querySelector('[data-testid="training-material-edit"]') as HTMLButtonElement
      ).click();
    });

    const titleInput = document.querySelector(
      '[data-testid="training-material-title-input"]',
    ) as HTMLInputElement;
    const kindInput = document.querySelector(
      '[data-testid="training-material-kind-input"]',
    ) as HTMLInputElement;
    // The Kind field is the app's own suggestion list, not a browser datalist.
    expect(kindInput.getAttribute("list")).toBeNull();
    expect(document.querySelector("datalist")).toBeNull();
    const locationInput = document.querySelector(
      '[data-testid="training-material-location-input"]',
    ) as HTMLInputElement;
    const noteInput = document.querySelector(
      '[data-testid="training-material-note-input"]',
    ) as HTMLTextAreaElement;
    expect(titleInput.value).toBe("Original Book");
    expect(kindInput.value).toBe("Book");
    expect(locationInput.value).toBe("Shelf 1");
    expect(noteInput.value).toBe("Chapter 1");

    await act(async () => {
      setInputValue(titleInput, "Revised Book");
    });

    // Native invalidInput on update shows top-of-dialog message, no field error, keeps text.
    mocks.notebookUpdateMaterial.mockRejectedValueOnce(new NotebookCommandError("invalidInput"));
    const saveBtn = document.querySelector(
      '[data-testid="training-material-save-button"]',
    ) as HTMLButtonElement;
    await act(async () => {
      saveBtn.click();
    });

    expect(mocks.notebookCreateMaterial).not.toHaveBeenCalled();
    expect(mocks.notebookUpdateMaterial).toHaveBeenCalledTimes(1);
    const topErr = document.querySelector('[data-testid="training-material-dialog-error"]');
    expect(topErr?.textContent).toContain("Coach.Training.Error.InvalidInput");
    expect(
      document.querySelectorAll('[data-testid="training-material-dialog"] [data-error="true"]'),
    ).toHaveLength(0);
    expect(titleInput.value).toBe("Revised Book");

    // Subsequent save succeeds via notebookUpdateMaterial.
    mocks.notebookUpdateMaterial.mockResolvedValueOnce(
      makeMaterial({ ...existing, title: "Revised Book" }),
    );
    await act(async () => {
      saveBtn.click();
    });
    expect(mocks.notebookUpdateMaterial).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "mat-edit-1", title: "Revised Book" }),
      { kind: "loaded", updatedAt: 2000 },
    );
  });

  test("material dialog shows every renderer field refusal beside its field without sending", async () => {
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    mocks.notebookListMaterials.mockResolvedValue(makeMaterialsResult());
    await renderTraining("materials");

    await act(async () => {
      (
        container.querySelector(
          '[data-testid="training-materials-add-button"]',
        ) as HTMLButtonElement
      ).click();
    });

    const titleInput = document.querySelector(
      '[data-testid="training-material-title-input"]',
    ) as HTMLInputElement;
    const kindInput = document.querySelector(
      '[data-testid="training-material-kind-input"]',
    ) as HTMLInputElement;
    const locationInput = document.querySelector(
      '[data-testid="training-material-location-input"]',
    ) as HTMLInputElement;
    const noteInput = document.querySelector(
      '[data-testid="training-material-note-input"]',
    ) as HTMLTextAreaElement;
    const saveBtn = document.querySelector(
      '[data-testid="training-material-save-button"]',
    ) as HTMLButtonElement;

    await act(async () => {
      setInputValue(titleInput, "   ");
      setInputValue(kindInput, "k".repeat(TRAINING_MAX_MATERIAL_KIND_CHARS + 1));
      setInputValue(locationInput, "l".repeat(TRAINING_MAX_MATERIAL_LOCATION_CHARS + 1));
      setInputValue(noteInput, "n".repeat(TRAINING_MAX_MATERIAL_NOTE_BYTES + 1));
    });
    await act(async () => {
      saveBtn.click();
    });
    expect(mocks.notebookCreateMaterial).not.toHaveBeenCalled();
    let dialogText = document.querySelector(
      '[data-testid="training-material-dialog"]',
    )?.textContent;
    expect(dialogText).toContain("Coach.Notebook.Validation.TitleRequired");
    expect(dialogText).toContain("Coach.Training.Validation.KindTooLong");
    expect(dialogText).toContain("Coach.Training.Validation.LocationTooLong");
    expect(dialogText).toContain("Coach.Training.Validation.TextTooLong");

    await act(async () => {
      setInputValue(titleInput, "t".repeat(TRAINING_MAX_MATERIAL_TITLE_CHARS + 1));
    });
    await act(async () => {
      saveBtn.click();
    });
    expect(mocks.notebookCreateMaterial).not.toHaveBeenCalled();
    dialogText = document.querySelector('[data-testid="training-material-dialog"]')?.textContent;
    expect(dialogText).toContain("Coach.Notebook.Validation.TitleTooLong");
  });

  test("a material's status select saves and reloads, and a failed change or delete shows a notification", async () => {
    const book = makeMaterial({ id: "m-1", title: "Book" });
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    mocks.notebookListMaterials
      .mockResolvedValueOnce(makeMaterialsResult({ materials: [book], total: 1 }))
      .mockResolvedValue(
        makeMaterialsResult({ materials: [{ ...book, status: "completed" }], total: 1 }),
      );
    await renderTraining("materials");
    const card = () =>
      container.querySelector<HTMLElement>('[data-testid="training-material-card"]')!;
    const shown = () =>
      card().querySelector<HTMLInputElement>('input[data-testid="training-material-status"]')!
        .value;
    expect(shown()).toBe("Coach.Training.MaterialStatus.None");

    await chooseStatus(card(), "Completed");
    expect(mocks.notebookSetMaterialStatus).toHaveBeenCalledWith("m-1", "completed");
    expect(mocks.notebookListMaterials).toHaveBeenCalledTimes(2);
    expect(shown()).toBe("Coach.Training.MaterialStatus.Completed");

    await chooseStatus(card(), "None");
    expect(mocks.notebookSetMaterialStatus).toHaveBeenLastCalledWith("m-1", null);

    mocks.notebookSetMaterialStatus.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await chooseStatus(card(), "Active");
    expect(mocks.notificationsShow).toHaveBeenCalledWith(
      expect.objectContaining({ color: "danger", message: "Coach.Notebook.Error.Storage" }),
    );
    expect(shown()).toBe("Coach.Training.MaterialStatus.Completed");

    // Failed delete shows notification.
    mocks.notebookDeleteMaterial.mockRejectedValueOnce(new NotebookCommandError("notFound"));
    await act(async () => {
      (
        container.querySelector('[data-testid="training-material-delete"]') as HTMLButtonElement
      ).click();
    });
    await act(async () => {
      (
        document.querySelector(
          '[data-testid="training-material-confirm-delete"]',
        ) as HTMLButtonElement
      ).click();
    });
    expect(mocks.notificationsShow).toHaveBeenCalledWith(
      expect.objectContaining({ color: "danger", message: "Coach.Training.Error.NotFound" }),
    );
  });

  test.each([
    ["unavailable", "notebook-store-unavailable"],
    ["damaged", "notebook-store-damaged"],
    ["tooNew", "notebook-store-too-new"],
  ] as const)(
    "materials view shows fatal card for %s from list load, status change, and delete action",
    async (code, testId) => {
      mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });

      // 1. From list load
      mocks.notebookListMaterials.mockRejectedValueOnce(new NotebookCommandError(code));
      await renderTraining("materials");
      expect(container.querySelector(`[data-testid="${testId}"]`)).not.toBeNull();

      // 2. From a status change
      mocks.notebookListMaterials.mockResolvedValueOnce(
        makeMaterialsResult({ materials: [makeMaterial()], total: 1 }),
      );
      await renderTraining("materials");
      mocks.notebookSetMaterialStatus.mockRejectedValueOnce(new NotebookCommandError(code));
      await chooseStatus(
        container.querySelector<HTMLElement>('[data-testid="training-material-card"]')!,
        "Active",
      );
      expect(container.querySelector(`[data-testid="${testId}"]`)).not.toBeNull();

      // 3. From delete action
      mocks.notebookListMaterials.mockResolvedValueOnce(
        makeMaterialsResult({ materials: [makeMaterial()], total: 1 }),
      );
      await renderTraining("materials");
      mocks.notebookDeleteMaterial.mockRejectedValueOnce(new NotebookCommandError(code));
      await act(async () => {
        (
          container.querySelector('[data-testid="training-material-delete"]') as HTMLButtonElement
        ).click();
      });
      await act(async () => {
        (
          document.querySelector(
            '[data-testid="training-material-confirm-delete"]',
          ) as HTMLButtonElement
        ).click();
      });
      expect(container.querySelector(`[data-testid="${testId}"]`)).not.toBeNull();
    },
  );

  test("This week draws shared-scale neutral marks for targeted, untargeted, overrun, zero, and no-area rows plus own-scale total", async () => {
    const plan = makePlan({
      firstWeekday: 1,
      areas: [
        { id: "a-target", name: "Tactics", weeklyTargetMinutes: 90, activities: [], sortOrder: 0 },
        { id: "a-over", name: "Own games", weeklyTargetMinutes: 60, activities: [], sortOrder: 1 },
        {
          id: "a-notarget",
          name: "Openings",
          weeklyTargetMinutes: null,
          activities: [],
          sortOrder: 2,
        },
        { id: "a-zero", name: "Endgames", weeklyTargetMinutes: 50, activities: [], sortOrder: 3 },
      ],
    });
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan, setupDismissed: false });
    // rowScale = max(90, 60, 120, 30, 0, 50, 45) = 120
    // targetSum = 90 + 60 + 50 = 200; totalMinutes = 60 + 120 + 30 + 0 + 45 = 255 -> totalScale = 255
    mocks.notebookTrainingMinutesSummary.mockResolvedValue(
      makeMinutesSummary({
        byArea: [
          { areaId: "a-target", minutes: 60 },
          { areaId: "a-over", minutes: 120 },
          { areaId: "a-notarget", minutes: 30 },
        ],
        withoutAreaMinutes: 45,
        totalMinutes: 255,
        sessionCount: 4,
        doneTaskCount: 0,
      }),
    );
    mocks.notebookListSessionNotes.mockResolvedValue(
      makeSessionNotesResult({
        notes: [
          makeSessionNote({ id: "sn-new", date: "2026-11-28", minutes: 60, text: "Newer note" }),
          makeSessionNote({ id: "sn-old", date: "2026-11-24", minutes: 45, text: "Older note" }),
        ],
        total: 2,
      }),
    );

    await renderTraining("week");

    expect(container.querySelector('[data-testid="training-week-range"]')?.textContent).toBe(
      formatCalendarDateRange("2026-11-23", "2026-11-29", undefined),
    );
    expect(container.querySelector('[data-testid="training-week-counts"]')?.textContent).toContain(
      'Coach.Training.Week.SessionCount:{"count":4}',
    );

    // 1. Targeted area: track, reference tick at 90/120 = 75%, neutral fill at 60/120 = 50%
    const targetRow = container.querySelector('[data-testid="training-week-area-a-target"]')!;
    expect(targetRow.querySelector("[data-track]")).not.toBeNull();
    const targetFill = targetRow.querySelector<HTMLElement>("[data-bar-fill]")!;
    expect(targetFill.dataset.tone).toBe("neutral");
    expect(targetFill.style.width).toBe("50%");
    const targetRef = targetRow.querySelector<HTMLElement>("[data-reference]")!;
    expect(targetRef.style.left).toBe("75%");
    expect(targetRow.textContent).toContain('Coach.Training.Week.Minutes:{"minutes":"60 / 90"}');

    // 2. Overrun area: fill 120/120 = 100%, reference 60/120 = 50%, STILL neutral tone!
    const overRow = container.querySelector('[data-testid="training-week-area-a-over"]')!;
    const overFill = overRow.querySelector<HTMLElement>("[data-bar-fill]")!;
    expect(overFill.dataset.tone).toBe("neutral");
    expect(overFill.style.width).toBe("100%");
    expect(overRow.querySelector<HTMLElement>("[data-reference]")!.style.left).toBe("50%");

    // 3. Untargeted area: no track, no reference, neutral fill 30/120 = 25%
    const noTargetRow = container.querySelector('[data-testid="training-week-area-a-notarget"]')!;
    expect(noTargetRow.querySelector("[data-track]")).toBeNull();
    expect(noTargetRow.querySelector("[data-reference]")).toBeNull();
    const noTargetFill = noTargetRow.querySelector<HTMLElement>("[data-bar-fill]")!;
    expect(noTargetFill.dataset.tone).toBe("neutral");
    expect(noTargetFill.style.width).toBe("25%");

    // 4. Zero-minutes area: no fill element at all, keeps track and reference tick
    const zeroRow = container.querySelector('[data-testid="training-week-area-a-zero"]')!;
    expect(zeroRow.querySelector("[data-bar-fill]")).toBeNull();
    expect(zeroRow.querySelector("[data-track]")).not.toBeNull();
    expect(zeroRow.querySelector("[data-reference]")).not.toBeNull();

    // 5. No-area row: same shared scale (45/120 = 37.5%), no track, no reference
    const withoutAreaRow = container.querySelector('[data-testid="training-week-without-area"]')!;
    expect(withoutAreaRow.querySelector("[data-track]")).toBeNull();
    expect(withoutAreaRow.querySelector("[data-reference]")).toBeNull();
    const withoutAreaFill = withoutAreaRow.querySelector<HTMLElement>("[data-bar-fill]")!;
    expect(withoutAreaFill.dataset.tone).toBe("neutral");
    expect(withoutAreaFill.style.width).toBe("37.5%");

    // 6. Total row: own scale (255), fill 100%, reference at 200/255
    const totalRow = container.querySelector('[data-testid="training-week-total"]')!;
    const totalFill = totalRow.querySelector<HTMLElement>("[data-bar-fill]")!;
    expect(totalFill.dataset.tone).toBe("neutral");
    expect(totalFill.style.width).toBe("100%");
    const totalRef = totalRow.querySelector<HTMLElement>("[data-reference]")!;
    expect(Number.parseFloat(totalRef.style.left)).toBeCloseTo((200 / 255) * 100, 3);
  });

  test("This week counts a ticked task apart from sessions, beside an empty session list", async () => {
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    mocks.notebookTrainingMinutesSummary.mockResolvedValue(
      makeMinutesSummary({ totalMinutes: 30, withoutAreaMinutes: 30, doneTaskCount: 1 }),
    );
    mocks.notebookListSessionNotes.mockResolvedValue(makeSessionNotesResult());

    await renderTraining("week");

    expect(container.querySelector('[data-testid="training-week-counts"]')?.textContent).toBe(
      'Coach.Training.Week.SessionCount:{"count":0} · Coach.Training.Week.DoneTaskCount:{"count":1}',
    );
    expect(container.querySelector('[data-testid="training-week-empty-notes"]')).not.toBeNull();
  });

  test("This week shows both counts when sessions and ticked tasks were logged", async () => {
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    mocks.notebookTrainingMinutesSummary.mockResolvedValue(
      makeMinutesSummary({ totalMinutes: 75, sessionCount: 2, doneTaskCount: 3 }),
    );
    mocks.notebookListSessionNotes.mockResolvedValue(
      makeSessionNotesResult({ notes: [makeSessionNote()], total: 2 }),
    );

    await renderTraining("week");

    expect(container.querySelector('[data-testid="training-week-counts"]')?.textContent).toBe(
      'Coach.Training.Week.SessionCount:{"count":2} · Coach.Training.Week.DoneTaskCount:{"count":3}',
    );
  });

  test("This week shows only the session count while no task is ticked", async () => {
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    mocks.notebookTrainingMinutesSummary.mockResolvedValue(
      makeMinutesSummary({ totalMinutes: 45, sessionCount: 1 }),
    );
    mocks.notebookListSessionNotes.mockResolvedValue(
      makeSessionNotesResult({ notes: [makeSessionNote()], total: 1 }),
    );

    await renderTraining("week");

    expect(container.querySelector('[data-testid="training-week-counts"]')?.textContent).toBe(
      'Coach.Training.Week.SessionCount:{"count":1}',
    );
  });

  test("This week target of 0 with 0 minutes draws neither fill nor tick, and empty week shows one sentence", async () => {
    const plan = makePlan({
      areas: [
        { id: "a-zero-target", name: "Rest", weeklyTargetMinutes: 0, activities: [], sortOrder: 0 },
      ],
    });
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan, setupDismissed: false });
    mocks.notebookTrainingMinutesSummary.mockResolvedValue(makeMinutesSummary());
    mocks.notebookListSessionNotes.mockResolvedValue(makeSessionNotesResult());

    await renderTraining("week");

    const row = container.querySelector('[data-testid="training-week-area-a-zero-target"]')!;
    expect(row.querySelector("[data-bar-fill]")).toBeNull();
    expect(row.querySelector("[data-reference]")).toBeNull();

    const totalRow = container.querySelector('[data-testid="training-week-total"]')!;
    expect(totalRow.querySelector("[data-bar-fill]")).toBeNull();
    expect(totalRow.querySelector("[data-reference]")).toBeNull();

    expect(container.querySelector('[data-testid="training-week-empty-notes"]')).not.toBeNull();
  });

  test("This week marks a session the Coach logged, even one without a note (area 3)", async () => {
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    mocks.notebookTrainingMinutesSummary.mockResolvedValue(
      makeMinutesSummary({ totalMinutes: 75, sessionCount: 2 }),
    );
    mocks.notebookListSessionNotes.mockResolvedValue(
      makeSessionNotesResult({
        notes: [
          makeSessionNote({ id: "sn-coach", coachWritten: true, text: "" }),
          makeSessionNote({ id: "sn-mine", minutes: 30 }),
        ],
        total: 2,
      }),
    );

    await renderTraining("week");

    const cards = container.querySelectorAll('[data-testid="training-session-note-card"]');
    expect(cards).toHaveLength(2);
    expect(cards[0].querySelector('[data-testid="training-session-note-coach"]')).not.toBeNull();
    expect(cards[1].querySelector('[data-testid="training-session-note-coach"]')).toBeNull();
  });

  test("This week arrows navigate weeks, ignores stale responses, handles failed load + retry, and confirms delete once", async () => {
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    mocks.notebookTrainingMinutesSummary.mockResolvedValue(
      makeMinutesSummary({ totalMinutes: 45, sessionCount: 1 }),
    );
    mocks.notebookListSessionNotes.mockResolvedValue(
      makeSessionNotesResult({ notes: [makeSessionNote({ id: "sn-del" })], total: 1 }),
    );

    await renderTraining("week");

    // Delete asks once before calling notebookDeleteSessionNote.
    await act(async () => {
      (
        container.querySelector('[data-testid="training-session-note-delete"]') as HTMLButtonElement
      ).click();
    });
    expect(mocks.notebookDeleteSessionNote).not.toHaveBeenCalled();
    expect(document.querySelector('[data-testid="training-session-delete-dialog"]')).not.toBeNull();
    await act(async () => {
      (
        document.querySelector(
          '[data-testid="training-session-confirm-delete"]',
        ) as HTMLButtonElement
      ).click();
    });
    expect(mocks.notebookDeleteSessionNote).toHaveBeenCalledWith("sn-del");

    // Navigate to previous week with deferred response, then next week before it settles.
    const prevSummary = deferred<TrainingMinutesSummary>();
    const prevNotes = deferred<TrainingSessionNoteListResult>();
    const nextSummary = deferred<TrainingMinutesSummary>();
    const nextNotes = deferred<TrainingSessionNoteListResult>();

    mocks.notebookTrainingMinutesSummary
      .mockReturnValueOnce(prevSummary.promise)
      .mockReturnValueOnce(nextSummary.promise);
    mocks.notebookListSessionNotes
      .mockReturnValueOnce(prevNotes.promise)
      .mockReturnValueOnce(nextNotes.promise);

    await act(async () => {
      (container.querySelector('[data-testid="training-week-prev"]') as HTMLButtonElement).click();
    });
    expect(container.querySelector('[data-testid="training-week-range"]')?.textContent).toBe(
      formatCalendarDateRange("2026-11-16", "2026-11-22", undefined),
    );

    await act(async () => {
      (container.querySelector('[data-testid="training-week-next"]') as HTMLButtonElement).click();
    });
    expect(container.querySelector('[data-testid="training-week-range"]')?.textContent).toBe(
      formatCalendarDateRange("2026-11-23", "2026-11-29", undefined),
    );

    await act(async () => {
      nextSummary.resolve(makeMinutesSummary({ totalMinutes: 30, sessionCount: 1 }));
      nextNotes.resolve(
        makeSessionNotesResult({
          notes: [makeSessionNote({ id: "newer", text: "Current week note" })],
          total: 1,
        }),
      );
      await nextNotes.promise;
    });
    await act(async () => {
      prevSummary.resolve(makeMinutesSummary({ totalMinutes: 90, sessionCount: 2 }));
      prevNotes.resolve(
        makeSessionNotesResult({
          notes: [makeSessionNote({ id: "stale", text: "Stale previous week note" })],
          total: 1,
        }),
      );
      await prevNotes.promise;
    });

    expect(container.textContent).toContain("Current week note");
    expect(container.textContent).not.toContain("Stale previous week note");

    // Failed load shows retry and recovers on click.
    mocks.notebookTrainingMinutesSummary.mockRejectedValueOnce(new NotebookCommandError("storage"));
    mocks.notebookListSessionNotes.mockResolvedValueOnce(makeSessionNotesResult());
    await act(async () => {
      (container.querySelector('[data-testid="training-week-next"]') as HTMLButtonElement).click();
    });
    expect(container.querySelector('[data-testid="training-week-error"]')).not.toBeNull();

    mocks.notebookTrainingMinutesSummary.mockResolvedValueOnce(makeMinutesSummary());
    mocks.notebookListSessionNotes.mockResolvedValueOnce(makeSessionNotesResult());
    await act(async () => {
      (container.querySelector('[data-testid="training-week-retry"]') as HTMLButtonElement).click();
    });
    expect(container.querySelector('[data-testid="training-week-error"]')).toBeNull();
    expect(container.querySelector('[data-testid="training-week-empty-notes"]')).not.toBeNull();

    // From next week back to the previous one: the card with that week's figures does not call it
    // "This week".
    for (let step = 0; step < 2; step += 1) {
      await act(async () => {
        (
          container.querySelector('[data-testid="training-week-prev"]') as HTMLButtonElement
        ).click();
      });
    }
    expect(container.querySelector('[data-testid="training-week-range"]')?.textContent).toBe(
      formatCalendarDateRange("2026-11-16", "2026-11-22", undefined),
    );
    const summaryCard = container.querySelector('[data-testid="training-week-summary"]');
    expect(summaryCard?.closest("[inert]")).toBeNull();
    expect(summaryCard?.querySelector("h2")?.textContent).toBe("Coach.Training.Period.Week");
  });

  test("session dialog defaults date to today, validates fields, handles failed load with retry and no save, ignores late load answers, and shows native errors at top", async () => {
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });

    await renderTraining("week");

    // 1. Failed load shows retry and NO save button.
    mocks.notebookListMaterials.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await act(async () => {
      (
        container.querySelector('[data-testid="training-log-session-button"]') as HTMLButtonElement
      ).click();
    });
    expect(
      document.querySelector('[data-testid="training-session-dialog-load-error"]'),
    ).not.toBeNull();
    expect(document.querySelector('[data-testid="training-session-save-button"]')).toBeNull();

    // 2. Retry with two overlapping loads: late first answer is ignored.
    const staleLoad = deferred<TrainingMaterialListResult>();
    const freshLoad = deferred<TrainingMaterialListResult>();
    mocks.notebookListMaterials
      .mockReturnValueOnce(staleLoad.promise)
      .mockReturnValueOnce(freshLoad.promise);

    await act(async () => {
      (
        document.querySelector('[data-testid="training-session-dialog-retry"]') as HTMLButtonElement
      ).click();
    });
    // Close and reopen while staleLoad is still in flight -> freshLoad starts with a newer token.
    await act(async () => {
      const cancelBtn = Array.from(
        document.querySelectorAll<HTMLButtonElement>(
          '[data-testid="training-session-dialog"] button',
        ),
      ).find((b) => b.textContent === "Common.Cancel")!;
      cancelBtn.click();
    });
    await act(async () => {
      (
        container.querySelector('[data-testid="training-log-session-button"]') as HTMLButtonElement
      ).click();
    });

    await act(async () => {
      staleLoad.resolve(
        makeMaterialsResult({
          materials: [makeMaterial({ id: "stale-mat", title: "Stale Book" })],
          total: 1,
          areas: [
            {
              id: "stale-area",
              name: "Stale Area",
              weeklyTargetMinutes: null,
              activities: [],
              sortOrder: 0,
            },
          ],
        }),
      );
      await staleLoad.promise;
    });
    // Still loading freshLoad -> save button still not offered!
    expect(document.querySelector('[data-testid="training-session-save-button"]')).toBeNull();

    await act(async () => {
      freshLoad.resolve(
        makeMaterialsResult({
          materials: [makeMaterial({ id: "fresh-mat", title: "Fresh Book" })],
          total: 1,
          areas: makePlan().areas,
        }),
      );
      await freshLoad.promise;
    });

    const dateInput = document.querySelector(
      '[data-testid="training-session-date-input"]',
    ) as HTMLInputElement;
    const minutesInput = document.querySelector(
      '[data-testid="training-session-minutes-input"]',
    ) as HTMLInputElement;
    const textInput = document.querySelector(
      '[data-testid="training-session-text-input"]',
    ) as HTMLTextAreaElement;
    const saveBtn = document.querySelector(
      '[data-testid="training-session-save-button"]',
    ) as HTMLButtonElement;

    expect(dateInput.value).toBe("2026-11-29");
    expect(saveBtn).not.toBeNull();

    // 3. Client-side field refusals do not call native command.
    await act(async () => {
      setInputValue(minutesInput, String(TRAINING_MAX_SESSION_MINUTES + 1));
      setInputValue(textInput, "x".repeat(TRAINING_MAX_SESSION_TEXT_BYTES + 1));
    });
    await act(async () => {
      saveBtn.click();
    });
    expect(mocks.notebookCreateSessionNote).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Coach.Training.Validation.MinutesOutOfRange");
    expect(document.body.textContent).toContain("Coach.Training.Validation.TextTooLong");

    // 4. Valid input -> native invalidInput, full (20,000), notFound all appear at top keeping text and no field errors.
    await act(async () => {
      setInputValue(minutesInput, "45");
      setInputValue(textInput, "Worked on calculation");
    });

    for (const [code, expectedText] of [
      ["invalidInput", "Coach.Training.Error.InvalidInput"],
      [
        "full",
        `Coach.Training.Error.SessionNotesFull:${JSON.stringify({ max: TRAINING_MAX_SESSION_NOTES })}`,
      ],
      ["notFound", "Coach.Training.Error.NotFound"],
    ] as const) {
      mocks.notebookCreateSessionNote.mockRejectedValueOnce(new NotebookCommandError(code));
      await act(async () => {
        saveBtn.click();
      });
      const topErr = document.querySelector('[data-testid="training-session-dialog-error"]');
      expect(topErr?.textContent).toContain(expectedText);
      expect(
        document.querySelectorAll('[data-testid="training-session-dialog"] [data-error="true"]'),
      ).toHaveLength(0);
      expect(textInput.value).toBe("Worked on calculation");
    }
  });

  test("an edit that moves a session to another day leaves its task (#21)", async () => {
    const note = makeSessionNote({
      id: "sn-move",
      date: "2026-11-25",
      minutes: 35,
      taskId: "task-1",
      taskTitle: "Tactics",
    });
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    mocks.notebookListSessionNotes.mockResolvedValue(
      makeSessionNotesResult({ notes: [note], total: 1 }),
    );
    await renderTraining("week");
    await act(async () => {
      (
        container.querySelector('[data-testid="training-session-note-edit"]') as HTMLButtonElement
      ).click();
    });
    await act(async () => {
      setInputValue(
        document.querySelector('[data-testid="training-session-date-input"]') as HTMLInputElement,
        "2026-11-26",
      );
    });
    await act(async () => {
      (
        document.querySelector('[data-testid="training-session-save-button"]') as HTMLButtonElement
      ).click();
    });
    expect(mocks.notebookUpdateSessionNote).toHaveBeenCalledWith(
      expect.objectContaining({ id: "sn-move", date: "2026-11-26", taskId: null }),
      expect.anything(),
    );
  });

  function dayTask(fields: Partial<TrainingTask>): TrainingTask {
    return {
      coachWritten: false,
      id: "task-9",
      date: "2026-11-29",
      title: "Endgame drill",
      minutes: 20,
      areaId: null,
      areaName: null,
      materialId: null,
      materialTitle: null,
      done: false,
      comment: "",
      seriesId: null,
      activity: "endgames",
      games: null,
      loggedGames: 0,
      loggedMinutes: null,
      doneMinutes: null,
      createdAt: 0,
      updatedAt: 0,
      ...fields,
    };
  }

  test("a logged session can count toward a task of its day; another date leaves it (#21)", async () => {
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    mocks.notebookListCalendar.mockImplementation(async ({ startDate }: { startDate: string }) => ({
      events: [],
      occurrences: [],
      tasks: startDate === "2026-11-29" ? [dayTask({})] : [],
      trained: [],
      truncated: false,
    }));
    await renderTraining("week");
    await act(async () => {
      (
        container.querySelector('[data-testid="training-log-session-button"]') as HTMLButtonElement
      ).click();
    });
    await act(async () => {
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    const restore = stubScrollIntoView();
    try {
      await act(async () => {
        document
          .querySelector<HTMLInputElement>('[data-testid="training-session-task-select"]')!
          .click();
      });
      const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (node) => node.textContent === "Endgame drill",
      );
      await act(async () => option!.click());
    } finally {
      restore();
    }
    await act(async () => {
      setInputValue(
        document.querySelector(
          '[data-testid="training-session-minutes-input"]',
        ) as HTMLInputElement,
        "25",
      );
    });
    await act(async () => {
      (
        document.querySelector('[data-testid="training-session-save-button"]') as HTMLButtonElement
      ).click();
    });
    expect(mocks.notebookCreateSessionNote).toHaveBeenLastCalledWith(
      expect.objectContaining({ date: "2026-11-29", minutes: 25, taskId: "task-9" }),
    );

    // A day without tasks offers none, and a session moved there counts toward none.
    await act(async () => {
      (
        container.querySelector('[data-testid="training-log-session-button"]') as HTMLButtonElement
      ).click();
    });
    await act(async () => {
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    expect(document.querySelector('[data-testid="training-session-task-select"]')).not.toBeNull();
    await act(async () => {
      setInputValue(
        document.querySelector('[data-testid="training-session-date-input"]') as HTMLInputElement,
        "2026-11-28",
      );
    });
    await act(async () => {
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    expect(document.querySelector('[data-testid="training-session-task-select"]')).toBeNull();
  });

  test("a day's task list that cannot be read says so in the session dialog and offers Try again (#21)", async () => {
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    await renderTraining("week");
    mocks.notebookListCalendar.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await act(async () => {
      (
        container.querySelector('[data-testid="training-log-session-button"]') as HTMLButtonElement
      ).click();
    });
    await act(async () => {
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    const error = document.querySelector('[data-testid="training-session-task-error"]');
    expect(error?.textContent).toContain("Coach.Training.SessionDialog.TasksFailed");
    expect(document.querySelector('[data-testid="training-session-task-select"]')).toBeNull();
    const retry = [...error!.parentElement!.querySelectorAll("button")].find(
      (button) => button.textContent === "Common.Retry",
    );
    let answer!: (range: unknown) => void;
    mocks.notebookListCalendar.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    await act(async () => {
      retry!.click();
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    // Until the next answer the failure stays, never reading as a day without tasks.
    expect(document.querySelector('[data-testid="training-session-task-error"]')).not.toBeNull();
    await act(async () => {
      answer({ events: [], occurrences: [], tasks: [], trained: [], truncated: false });
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    expect(document.querySelector('[data-testid="training-session-task-error"]')).toBeNull();
  });

  test("an entry Studio logged names its trainer in the edit dialog (#21)", async () => {
    const note = makeSessionNote({
      id: "sn-auto",
      date: "2026-11-25",
      minutes: 12,
      source: "endgames",
      exercises: 3,
    });
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    mocks.notebookListSessionNotes.mockResolvedValue(
      makeSessionNotesResult({ notes: [note], total: 1 }),
    );
    await renderTraining("week");
    expect(
      container.querySelector('[data-testid="training-session-note-source"]')?.textContent,
    ).toContain("Coach.Training.Session.Automatic");
    await act(async () => {
      (
        container.querySelector('[data-testid="training-session-note-edit"]') as HTMLButtonElement
      ).click();
    });
    expect(
      document.querySelector('[data-testid="training-session-dialog-source"]')?.textContent,
    ).toContain('"count":3');
  });

  test("opening the page logs pending sessions once and reads the week again when it wrote (#21)", async () => {
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    let answer!: (logged: TrainingLogged) => void;
    mocks.notebookLogPendingSessions.mockReturnValueOnce(
      new Promise<TrainingLogged>((resolve) => {
        answer = resolve;
      }),
    );
    await renderTraining("week");
    // The day card and the week's days read the same days, the week with the ones beside it.
    const dayReads = () =>
      mocks.notebookListCalendar.mock.calls.filter(
        ([query]) => query.startDate === "2026-11-16" && query.endDate === "2026-12-06",
      ).length;
    const before = mocks.notebookListSessionNotes.mock.calls.length;
    const dayBefore = dayReads();
    await act(async () => answer({ written: 2, complete: true }));
    expect(mocks.notebookLogPendingSessions).toHaveBeenCalledTimes(1);
    expect(mocks.notebookListSessionNotes.mock.calls.length).toBeGreaterThan(before);
    // The day card too: its tasks' logged minutes and ticks come from the new entries.
    expect(dayReads()).toBe(dayBefore + 2);
  });

  test("online games the page logs are read at once", async () => {
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    let answer!: (logged: TrainingLogged) => void;
    mocks.logPlayedGames.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await renderTraining("week");
    const before = mocks.notebookListSessionNotes.mock.calls.length;
    await act(async () => answer({ written: 1, complete: true }));
    expect(mocks.notebookListSessionNotes.mock.calls.length).toBeGreaterThan(before);
  });

  test("a store found broken by the online games shows its card", async () => {
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    mocks.logPlayedGames.mockRejectedValueOnce(new NotebookCommandError("damaged"));
    await renderTraining("week");
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(container.querySelector('[data-testid="notebook-store-damaged"]')).not.toBeNull();
  });

  test("puzzles solved on the website reach the week without holding up the local pass", async () => {
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    let answerLocal!: (logged: TrainingLogged) => void;
    let answerAccount!: (logged: TrainingLogged) => void;
    mocks.notebookLogPendingSessions.mockReturnValueOnce(
      new Promise<TrainingLogged>((resolve) => {
        answerLocal = resolve;
      }),
    );
    mocks.notebookLogAccountTraining.mockReturnValueOnce(
      new Promise<TrainingLogged>((resolve) => {
        answerAccount = resolve;
      }),
    );
    await renderTraining("week");
    const reads = () => mocks.notebookListSessionNotes.mock.calls.length;
    const opened = reads();
    await act(async () => answerLocal({ written: 1, complete: true }));
    const afterLocal = reads();
    expect(afterLocal).toBeGreaterThan(opened);
    await act(async () => answerAccount({ written: 1, complete: true }));
    expect(mocks.notebookLogAccountTraining).toHaveBeenCalledTimes(1);
    expect(reads()).toBeGreaterThan(afterLocal);
  });

  test("recovering a broken store runs the page's pass again (#21)", async () => {
    mocks.notebookLogPendingSessions.mockRejectedValueOnce(new NotebookCommandError("damaged"));
    mocks.notebookDamagedStatus.mockResolvedValue({ restorableBackupDate: null });
    mocks.notebookStartEmpty.mockResolvedValue(undefined);
    await renderTraining("week");
    await act(async () => {
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="notebook-store-damaged"]')).not.toBeNull();
    await act(async () => {
      (
        container.querySelector('[data-testid="notebook-recover-empty"]') as HTMLButtonElement
      ).click();
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    expect(mocks.notebookLogPendingSessions).toHaveBeenCalledTimes(2);
  });

  test("a pass that writes nothing reads nothing again; a failed one leaves the page, a broken store shows its card (#21)", async () => {
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    let answer!: (logged: TrainingLogged) => void;
    mocks.notebookLogPendingSessions.mockReturnValueOnce(
      new Promise<TrainingLogged>((resolve) => {
        answer = resolve;
      }),
    );
    await renderTraining("week");
    const before = mocks.notebookListSessionNotes.mock.calls.length;
    await act(async () => answer({ written: 0, complete: true }));
    expect(mocks.notebookListSessionNotes.mock.calls.length).toBe(before);

    mocks.notebookLogPendingSessions.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await renderTraining("week");
    await act(async () => {
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="coach-training-section"]')).not.toBeNull();

    mocks.notebookLogPendingSessions.mockRejectedValueOnce(new NotebookCommandError("damaged"));
    await renderTraining("week");
    await act(async () => {
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="notebook-store-damaged"]')).not.toBeNull();
  });

  test("session dialog edit mode loads finished material named by the note and updates via notebookUpdateSessionNote", async () => {
    const finishedMat = makeMaterial({
      id: "mat-finished",
      title: "Finished Book",
      status: "completed",
    });
    const note = makeSessionNote({
      id: "sn-edit",
      date: "2026-11-25",
      minutes: 35,
      areaId: "area-1",
      materialId: "mat-finished",
      materialTitle: "Finished Book",
      text: "Original session",
      // #21: an edit on the same day keeps the task the session counts toward.
      taskId: "task-1",
      taskTitle: "Tactics",
    });
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    mocks.notebookTrainingMinutesSummary.mockResolvedValue(
      makeMinutesSummary({ totalMinutes: 35, sessionCount: 1 }),
    );
    mocks.notebookListSessionNotes.mockResolvedValue(
      makeSessionNotesResult({ notes: [note], total: 1 }),
    );
    mocks.notebookListMaterials.mockResolvedValue(
      makeMaterialsResult({
        materials: [finishedMat, makeMaterial({ id: "mat-other-fin", status: "completed" })],
        total: 2,
        areas: makePlan().areas,
      }),
    );

    await renderTraining("week");

    await act(async () => {
      (
        container.querySelector('[data-testid="training-session-note-edit"]') as HTMLButtonElement
      ).click();
    });

    expect(mocks.notebookListMaterials).toHaveBeenCalledWith({
      includeCompleted: true,
      limit: TRAINING_LIST_PAGE_SIZE,
      offset: 0,
    });
    const minutesInput = document.querySelector(
      '[data-testid="training-session-minutes-input"]',
    ) as HTMLInputElement;
    expect(minutesInput.value).toBe("35");

    await act(async () => {
      setInputValue(minutesInput, "50");
    });
    await act(async () => {
      (
        document.querySelector('[data-testid="training-session-save-button"]') as HTMLButtonElement
      ).click();
    });
    expect(mocks.notebookUpdateSessionNote).toHaveBeenCalledWith(
      {
        id: "sn-edit",
        date: "2026-11-25",
        minutes: 50,
        areaId: "area-1",
        materialId: "mat-finished",
        text: "Original session",
        taskId: "task-1",
      },
      { kind: "loaded", updatedAt: 2000 },
    );
  });

  test.each([
    ["unavailable", "notebook-store-unavailable"],
    ["damaged", "notebook-store-damaged"],
    ["tooNew", "notebook-store-too-new"],
  ] as const)("This week view shows fatal card for %s", async (code, testId) => {
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    mocks.notebookTrainingMinutesSummary.mockRejectedValueOnce(new NotebookCommandError(code));
    await renderTraining("week");
    expect(container.querySelector(`[data-testid="${testId}"]`)).not.toBeNull();
  });

  test("session dialog strict DateInput rejects rolled-over/malformed dates and sends valid typed date unchanged", async () => {
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    mocks.notebookListMaterials.mockResolvedValue(
      makeMaterialsResult({ areas: makePlan().areas, materials: [] }),
    );
    await renderTraining("week");

    await act(async () => {
      (
        container.querySelector('[data-testid="training-log-session-button"]') as HTMLButtonElement
      ).click();
    });

    const dateInput = document.querySelector(
      '[data-testid="training-session-date-input"]',
    ) as HTMLInputElement;
    const minutesInput = document.querySelector(
      '[data-testid="training-session-minutes-input"]',
    ) as HTMLInputElement;
    const saveBtn = document.querySelector(
      '[data-testid="training-session-save-button"]',
    ) as HTMLButtonElement;

    await act(async () => {
      setInputValue(minutesInput, "30");
    });

    for (const invalidDate of ["2026-02-29", "2026-04-31", "2026-13-01", "2026-11-2"]) {
      await act(async () => {
        setInputValue(dateInput, invalidDate);
        dateInput.dispatchEvent(new Event("blur", { bubbles: true }));
      });
      await act(async () => {
        saveBtn.click();
      });
      expect(mocks.notebookCreateSessionNote).not.toHaveBeenCalled();
      expect(
        document.querySelector('[data-testid="training-session-dialog"]')?.textContent,
      ).toContain("Coach.Training.Validation.DateInvalid");
    }

    // Valid typed date is sent unchanged.
    await act(async () => {
      setInputValue(dateInput, "2026-11-24");
      dateInput.dispatchEvent(new Event("blur", { bubbles: true }));
    });
    await act(async () => {
      saveBtn.click();
    });
    expect(mocks.notebookCreateSessionNote).toHaveBeenCalledWith({
      date: "2026-11-24",
      minutes: 30,
      areaId: null,
      materialId: null,
      taskId: null,
      text: "",
    });
  });

  test("creating and editing a session note sends full payload, closes dialog, and reloads This week", async () => {
    const plan = makePlan();
    const activeMat = makeMaterial({ id: "mat-active", title: "Active Book", status: "active" });
    const createdNote = makeSessionNote({
      id: "sn-created",
      date: "2026-11-27",
      minutes: 55,
      areaId: "area-1",
      areaName: "Tactics",
      materialId: "mat-active",
      materialTitle: "Active Book",
      text: "Solved endgame studies",
    });
    const updatedNote = makeSessionNote({
      ...createdNote,
      minutes: 70,
      text: "Updated endgame studies",
    });

    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan, setupDismissed: false });
    mocks.notebookListMaterials.mockResolvedValue(
      makeMaterialsResult({ materials: [activeMat], total: 1, areas: plan.areas }),
    );
    mocks.notebookTrainingMinutesSummary.mockResolvedValueOnce(makeMinutesSummary());
    mocks.notebookListSessionNotes.mockResolvedValue(makeSessionNotesResult());

    await renderTraining("week");

    const summaryCallsBeforeCreate = mocks.notebookTrainingMinutesSummary.mock.calls.length;
    const listCallsBeforeCreate = mocks.notebookListSessionNotes.mock.calls.length;

    await act(async () => {
      (
        container.querySelector('[data-testid="training-log-session-button"]') as HTMLButtonElement
      ).click();
    });

    const dateInput = document.querySelector(
      '[data-testid="training-session-date-input"]',
    ) as HTMLInputElement;
    const minutesInput = document.querySelector(
      '[data-testid="training-session-minutes-input"]',
    ) as HTMLInputElement;
    const textInput = document.querySelector(
      '[data-testid="training-session-text-input"]',
    ) as HTMLTextAreaElement;

    await act(async () => {
      setInputValue(dateInput, "2026-11-27");
      setInputValue(minutesInput, "55");
      setInputValue(textInput, "Solved endgame studies");
    });

    // Select area and material via Mantine Select dropdowns.
    const areaSelect = document.querySelector(
      '[data-testid="training-session-area-select"]',
    ) as HTMLInputElement;
    await act(async () => {
      areaSelect.click();
    });
    const tacticsOption = Array.from(document.querySelectorAll('[role="option"]')).find(
      (el) => el.textContent === "Tactics",
    ) as HTMLElement;
    await act(async () => {
      tacticsOption.click();
    });

    const matSelect = document.querySelector(
      '[data-testid="training-session-material-select"]',
    ) as HTMLInputElement;
    await act(async () => {
      matSelect.click();
    });
    const matOption = Array.from(document.querySelectorAll('[role="option"]')).find(
      (el) => el.textContent === "Active Book",
    ) as HTMLElement;
    await act(async () => {
      matOption.click();
    });

    mocks.notebookCreateSessionNote.mockResolvedValueOnce(createdNote);
    mocks.notebookTrainingMinutesSummary.mockResolvedValueOnce(
      makeMinutesSummary({
        byArea: [{ areaId: "area-1", minutes: 55 }],
        totalMinutes: 55,
        sessionCount: 1,
      }),
    );
    mocks.notebookListSessionNotes.mockResolvedValue(
      makeSessionNotesResult({ notes: [createdNote], total: 1 }),
    );

    await act(async () => {
      (
        document.querySelector('[data-testid="training-session-save-button"]') as HTMLButtonElement
      ).click();
    });

    expect(mocks.notebookCreateSessionNote).toHaveBeenCalledWith({
      date: "2026-11-27",
      minutes: 55,
      areaId: "area-1",
      materialId: "mat-active",
      taskId: null,
      text: "Solved endgame studies",
    });
    // Dialog closes and This week reloads with the new note.
    expect(document.querySelector('[data-testid="training-session-dialog"]')).toBeNull();
    expect(mocks.notebookTrainingMinutesSummary.mock.calls.length).toBeGreaterThan(
      summaryCallsBeforeCreate,
    );
    expect(mocks.notebookListSessionNotes.mock.calls.length).toBeGreaterThan(listCallsBeforeCreate);
    expect(container.textContent).toContain("Solved endgame studies");

    // Now edit the created note -> dialog closes and This week reloads with updated text.
    const summaryCallsBeforeEdit = mocks.notebookTrainingMinutesSummary.mock.calls.length;
    const listCallsBeforeEdit = mocks.notebookListSessionNotes.mock.calls.length;

    await act(async () => {
      (
        container.querySelector('[data-testid="training-session-note-edit"]') as HTMLButtonElement
      ).click();
    });
    const editMinutes = document.querySelector(
      '[data-testid="training-session-minutes-input"]',
    ) as HTMLInputElement;
    const editText = document.querySelector(
      '[data-testid="training-session-text-input"]',
    ) as HTMLTextAreaElement;
    await act(async () => {
      setInputValue(editMinutes, "70");
      setInputValue(editText, "Updated endgame studies");
    });

    mocks.notebookUpdateSessionNote.mockResolvedValueOnce(updatedNote);
    mocks.notebookTrainingMinutesSummary.mockResolvedValueOnce(
      makeMinutesSummary({
        byArea: [{ areaId: "area-1", minutes: 70 }],
        totalMinutes: 70,
        sessionCount: 1,
      }),
    );
    mocks.notebookListSessionNotes.mockResolvedValue(
      makeSessionNotesResult({ notes: [updatedNote], total: 1 }),
    );

    await act(async () => {
      (
        document.querySelector('[data-testid="training-session-save-button"]') as HTMLButtonElement
      ).click();
    });

    expect(document.querySelector('[data-testid="training-session-dialog"]')).toBeNull();
    expect(mocks.notebookTrainingMinutesSummary.mock.calls.length).toBeGreaterThan(
      summaryCallsBeforeEdit,
    );
    expect(mocks.notebookListSessionNotes.mock.calls.length).toBeGreaterThan(listCallsBeforeEdit);
    expect(container.textContent).toContain("Updated endgame studies");
  });

  test("This week without any targets draws no track or reference tick on any row including total, and total reads as minutes only", async () => {
    const plan = makePlan({
      areas: [
        { id: "u-1", name: "Tactics", weeklyTargetMinutes: null, activities: [], sortOrder: 0 },
        { id: "u-2", name: "Endgames", weeklyTargetMinutes: null, activities: [], sortOrder: 1 },
      ],
    });
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan, setupDismissed: false });
    mocks.notebookTrainingMinutesSummary.mockResolvedValue(
      makeMinutesSummary({
        byArea: [
          { areaId: "u-1", minutes: 50 },
          { areaId: "u-2", minutes: 25 },
        ],
        totalMinutes: 75,
        sessionCount: 2,
      }),
    );
    mocks.notebookListSessionNotes.mockResolvedValue(makeSessionNotesResult());

    await renderTraining("week");

    const summary = container.querySelector('[data-testid="training-week-summary"]')!;
    expect(summary.querySelectorAll("[data-track]")).toHaveLength(0);
    expect(summary.querySelectorAll("[data-reference]")).toHaveLength(0);

    const totalRow = container.querySelector('[data-testid="training-week-total"]')!;
    expect(totalRow.querySelector<HTMLElement>("[data-bar-fill]")?.style.width).toBe("100%");
    expect(totalRow.textContent).toContain('Coach.Training.Week.Minutes:{"minutes":75}');
    expect(totalRow.textContent).not.toContain("/");
  });

  test("session dialog edit mode offers own finished material and unfinished materials, excluding other finished materials", async () => {
    const ownFinished = makeMaterial({
      id: "mat-own-fin",
      title: "Own Finished",
      status: "completed",
    });
    const otherFinished = makeMaterial({
      id: "mat-other-fin",
      title: "Other Finished",
      status: "completed",
    });
    const activeMat = makeMaterial({
      id: "mat-active",
      title: "Active Unfinished",
      status: "active",
    });
    const note = makeSessionNote({
      id: "sn-opt",
      materialId: "mat-own-fin",
      materialTitle: "Own Finished",
    });

    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    mocks.notebookTrainingMinutesSummary.mockResolvedValue(
      makeMinutesSummary({ totalMinutes: 45, sessionCount: 1 }),
    );
    mocks.notebookListSessionNotes.mockResolvedValue(
      makeSessionNotesResult({ notes: [note], total: 1 }),
    );
    mocks.notebookListMaterials.mockResolvedValue(
      makeMaterialsResult({
        materials: [ownFinished, otherFinished, activeMat],
        total: 3,
        areas: makePlan().areas,
      }),
    );

    await renderTraining("week");

    await act(async () => {
      (
        container.querySelector('[data-testid="training-session-note-edit"]') as HTMLButtonElement
      ).click();
    });

    const matSelect = document.querySelector(
      '[data-testid="training-session-material-select"]',
    ) as HTMLInputElement;
    await act(async () => {
      matSelect.click();
    });

    const optionTexts = Array.from(document.querySelectorAll('[role="option"]')).map(
      (el) => el.textContent,
    );
    expect(optionTexts).toContain("Own Finished");
    expect(optionTexts).toContain("Active Unfinished");
    expect(optionTexts).not.toContain("Other Finished");
  });

  test("This week Load more appends next page, failed session delete shows notice, and fatal delete shows fatal card", async () => {
    const note1 = makeSessionNote({ id: "sn-p1", text: "Page one note" });
    const note2 = makeSessionNote({ id: "sn-p2", text: "Page two note" });

    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    mocks.notebookTrainingMinutesSummary.mockResolvedValue(
      makeMinutesSummary({ totalMinutes: 90, sessionCount: 2 }),
    );
    mocks.notebookListSessionNotes.mockImplementation(async ({ offset }) =>
      makeSessionNotesResult({ notes: [offset === 0 ? note1 : note2], total: 2 }),
    );

    await renderTraining("week");
    expect(container.textContent).toContain("Page one note");
    expect(container.textContent).not.toContain("Page two note");

    // Load more appends page 2.
    const loadMoreBtn = container.querySelector(
      '[data-testid="training-week-load-more"]',
    ) as HTMLButtonElement;
    expect(loadMoreBtn).not.toBeNull();
    await act(async () => {
      loadMoreBtn.click();
    });
    expect(mocks.notebookListSessionNotes).toHaveBeenLastCalledWith({
      startDate: "2026-11-23",
      endDate: "2026-11-29",
      limit: TRAINING_LIST_PAGE_SIZE,
      offset: 1,
    });
    expect(container.textContent).toContain("Page one note");
    expect(container.textContent).toContain("Page two note");

    // Failed delete shows notification.
    mocks.notebookDeleteSessionNote.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await act(async () => {
      (
        container.querySelector('[data-testid="training-session-note-delete"]') as HTMLButtonElement
      ).click();
    });
    await act(async () => {
      (
        document.querySelector(
          '[data-testid="training-session-confirm-delete"]',
        ) as HTMLButtonElement
      ).click();
    });
    expect(mocks.notificationsShow).toHaveBeenCalledWith({
      color: "danger",
      message: "Coach.Notebook.Error.Storage",
    });

    // Store-fatal delete shows fatal card.
    mocks.notebookDeleteSessionNote.mockRejectedValueOnce(new NotebookCommandError("damaged"));
    await act(async () => {
      (
        document.querySelector(
          '[data-testid="training-session-confirm-delete"]',
        ) as HTMLButtonElement
      ).click();
    });
    expect(container.querySelector('[data-testid="notebook-store-damaged"]')).not.toBeNull();
  });

  test("This week keeps its figures and notes on screen while a Coach answer reloads them (2026-12-10)", async () => {
    const note1 = makeSessionNote({ id: "sn-p1", text: "Page one note" });
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    mocks.notebookTrainingMinutesSummary.mockResolvedValue(
      makeMinutesSummary({ totalMinutes: 90, sessionCount: 1 }),
    );
    mocks.notebookListSessionNotes.mockResolvedValue(
      makeSessionNotesResult({ notes: [note1], total: 1 }),
    );
    const store = await renderTraining("week");
    expect(container.textContent).toContain("Page one note");

    mocks.notebookTrainingMinutesSummary.mockImplementationOnce(() => new Promise(() => {}));
    await act(async () => store.set(coachNotebookRevisionAtom, (n) => n + 1));
    expect(container.textContent).toContain("Page one note");
    expect(container.querySelector('[data-testid="training-week-loading"]')).toBeNull();
  });

  test("TrainingSessionNoteDialog ignores load and save completions after unmount", async () => {
    const onSaved = vi.fn();
    const onClose = vi.fn();
    const pendingLoad = deferred<TrainingMaterialListResult>();
    mocks.notebookListMaterials.mockReturnValueOnce(pendingLoad.promise);

    // 1. Unmount while load is in flight, then resolve -> no error or callback.
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <TrainingSessionNoteDialog
            opened
            mode="create"
            note={null}
            today="2026-11-29"
            onClose={onClose}
            onSaved={onSaved}
          />
        </MantineProvider>,
      );
    });
    await act(async () => {
      root.render(<MantineProvider env="test">{null}</MantineProvider>);
    });
    await act(async () => {
      pendingLoad.resolve(makeMaterialsResult({ areas: makePlan().areas }));
      await pendingLoad.promise;
    });
    expect(onSaved).not.toHaveBeenCalled();

    // 2. Unmount while save is in flight, then resolve -> onSaved is never called.
    const pendingSave = deferred<TrainingSessionNote>();
    mocks.notebookListMaterials.mockResolvedValueOnce(
      makeMaterialsResult({ areas: makePlan().areas }),
    );
    mocks.notebookCreateSessionNote.mockReturnValueOnce(pendingSave.promise);

    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <TrainingSessionNoteDialog
            opened
            mode="create"
            note={null}
            today="2026-11-29"
            onClose={onClose}
            onSaved={onSaved}
          />
        </MantineProvider>,
      );
    });
    const minutesInput = document.querySelector(
      '[data-testid="training-session-minutes-input"]',
    ) as HTMLInputElement;
    await act(async () => {
      setInputValue(minutesInput, "30");
    });
    await act(async () => {
      (
        document.querySelector('[data-testid="training-session-save-button"]') as HTMLButtonElement
      ).click();
    });
    await act(async () => {
      root.render(<MantineProvider env="test">{null}</MantineProvider>);
    });
    await act(async () => {
      pendingSave.resolve(makeSessionNote());
      await pendingSave.promise;
    });
    expect(onSaved).not.toHaveBeenCalled();
  });

  test("deleting a session note in This week calls onOfferInputsChanged after confirmation", async () => {
    const note = makeSessionNote({ id: "sn-del-1", text: "Endgame study" });
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    mocks.notebookTrainingMinutesSummary.mockResolvedValue({
      byArea: [{ areaId: "area-1", minutes: 45 }],
      withoutAreaMinutes: 0,
      totalMinutes: 45,
      sessionCount: 1,
      doneTaskCount: 0,
    });
    mocks.notebookListSessionNotes.mockResolvedValue({ notes: [note], total: 1 });
    mocks.notebookDeleteSessionNote.mockResolvedValue(undefined);

    const onOfferInputsChanged = vi.fn();
    const store = createStore();
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <Provider store={store}>
            <TrainingSection
              activeView="week"
              onViewChange={vi.fn()}
              today="2026-11-29"
              onOfferInputsChanged={onOfferInputsChanged}
            />
          </Provider>
        </MantineProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      (
        document.querySelector('[data-testid="training-session-note-delete"]') as HTMLButtonElement
      ).click();
      await Promise.resolve();
    });

    await act(async () => {
      (
        document.querySelector(
          '[data-testid="training-session-confirm-delete"]',
        ) as HTMLButtonElement
      ).click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.notebookDeleteSessionNote).toHaveBeenCalledWith("sn-del-1");
    expect(onOfferInputsChanged).toHaveBeenCalledTimes(1);
  });

  test("deleting a session in This week reads the day card again, whose task minutes it changed (#21)", async () => {
    const note = makeSessionNote({ id: "sn-del-2", taskId: "task-1", taskTitle: "Tactics" });
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    mocks.notebookListSessionNotes.mockResolvedValue({ notes: [note], total: 1 });
    mocks.notebookDeleteSessionNote.mockResolvedValue(undefined);
    await renderTraining("week");
    await act(async () => {
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    // The day card and the week's days read the same days, the week with the ones beside it.
    const dayReads = () =>
      mocks.notebookListCalendar.mock.calls.filter(
        ([query]) => query.startDate === "2026-11-16" && query.endDate === "2026-12-06",
      ).length;
    const before = dayReads();
    await act(async () => {
      (
        document.querySelector('[data-testid="training-session-note-delete"]') as HTMLButtonElement
      ).click();
    });
    await act(async () => {
      (
        document.querySelector(
          '[data-testid="training-session-confirm-delete"]',
        ) as HTMLButtonElement
      ).click();
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    expect(mocks.notebookDeleteSessionNote).toHaveBeenCalledWith("sn-del-2");
    expect(dayReads()).toBe(before + 2);
  });

  test("recovering from a damaged store refreshes review offers (item 5, 6c)", async () => {
    mocks.notebookGetTrainingPlan
      .mockRejectedValueOnce(new NotebookCommandError("damaged"))
      .mockResolvedValue({ plan: null, setupDismissed: true });
    mocks.notebookDamagedStatus.mockResolvedValue({ restorableBackupDate: null });
    mocks.notebookStartEmpty.mockResolvedValue(undefined);
    mocks.notebookTrainingMinutesSummary.mockResolvedValue(makeMinutesSummary());
    mocks.notebookListSessionNotes.mockResolvedValue(makeSessionNotesResult());

    const onOfferInputsChanged = vi.fn();
    const store = createStore();
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <Provider store={store}>
            <TrainingSection
              activeView="week"
              onViewChange={vi.fn()}
              today="2026-11-29"
              onOfferInputsChanged={onOfferInputsChanged}
            />
          </Provider>
        </MantineProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.querySelector('[data-testid="notebook-store-damaged"]')).not.toBeNull();
    await act(async () => {
      (
        container.querySelector('[data-testid="notebook-recover-empty"]') as HTMLButtonElement
      ).click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.notebookStartEmpty).toHaveBeenCalledTimes(1);
    expect(onOfferInputsChanged).toHaveBeenCalledTimes(1);
  });

  test("consumes a plan proposal request once, opens editor with mapped ids, first weekday and left-out areas, and stores nothing until save", async () => {
    resetPlanProposalRequestTimerForTests();
    const existingPlan = makePlan({
      firstWeekday: 7,
      areas: [
        {
          id: "area-tactics",
          name: "Tactics",
          weeklyTargetMinutes: 90,
          activities: [],
          sortOrder: 0,
        },
        {
          id: "area-openings",
          name: "Openings",
          weeklyTargetMinutes: 60,
          activities: [],
          sortOrder: 1,
        },
      ],
    });
    mocks.notebookGetTrainingPlan.mockResolvedValue({
      plan: existingPlan,
      setupDismissed: false,
    } satisfies TrainingPlanState);

    const store = createStore();
    placePlanProposalReviewRequest(
      store,
      {
        goal: "Reach 1950 rapid",
        note: "Rest on Sundays.",
        areas: [
          { name: "tactics", weeklyTargetMinutes: 120, activities: [] },
          { name: "Endgames", weeklyTargetMinutes: 60, activities: [] },
        ],
        weeklyQuestions: ["What worked?"],
        monthlyQuestions: ["What improved?"],
      },
      existingPlan,
    );

    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <Provider store={store}>
            <TrainingSection activeView="plan" onViewChange={vi.fn()} today="2026-11-29" />
          </Provider>
        </MantineProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    // Request consumed once and cleared from atom.
    expect(store.get(planProposalReviewRequestAtom)).toBeNull();
    // Nothing saved yet.
    expect(mocks.notebookSaveTrainingPlan).not.toHaveBeenCalled();

    // Dialog opened with suggestion banner, left-out areas warning, and mapped values.
    expect(document.querySelector('[data-testid="training-plan-dialog"]')).not.toBeNull();
    expect(
      document.querySelector('[data-testid="training-plan-suggestion-banner"]')!.textContent,
    ).toContain("PersonalCoach.Proposal.EditorBanner");
    const leftOut = document.querySelector('[data-testid="training-plan-left-out-areas"]');
    expect(leftOut).not.toBeNull();
    expect(leftOut!.textContent).toContain("Openings");
    expect(document.querySelector('[data-testid="training-plan-removed-areas"]')).toBeNull();

    // Added again, the left-out area is not removed any more.
    const nameInputs = () =>
      document.querySelectorAll<HTMLInputElement>('[data-testid="training-plan-area-name"]');
    const endgames = nameInputs()[1];
    await act(async () => setInputValue(endgames, "Openings"));
    expect(document.querySelector('[data-testid="training-plan-left-out-areas"]')).toBeNull();
    await act(async () => setInputValue(endgames, "Endgames"));

    // Save -> preserves matched area id ("area-tactics") and existing firstWeekday (7).
    await act(async () => {
      (
        document.querySelector('[data-testid="training-plan-save-button"]') as HTMLButtonElement
      ).click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.notebookSaveTrainingPlan).toHaveBeenCalledWith(
      {
        goal: "Reach 1950 rapid",
        note: "Rest on Sundays.",
        firstWeekday: 7,
        areas: [
          { id: "area-tactics", name: "tactics", weeklyTargetMinutes: 120, activities: [] },
          { id: null, name: "Endgames", weeklyTargetMinutes: 60, activities: [] },
        ],
        weeklyQuestions: ["What worked?"],
        monthlyQuestions: ["What improved?"],
      },
      { kind: "loaded", updatedAt: 2000 },
    );
  });

  test("drops an expired plan proposal request, replaces an unmodified open editor without asking, and asks before replacing unsaved changes", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_000);
      resetPlanProposalRequestTimerForTests();
      const existingPlan = makePlan();
      mocks.notebookGetTrainingPlan.mockResolvedValue({
        plan: existingPlan,
        setupDismissed: false,
      } satisfies TrainingPlanState);

      const store = createStore();
      // 1. Expired request (> 30s old) is dropped without opening the dialog.
      placePlanProposalReviewRequest(
        store,
        {
          goal: "Expired proposal",
          note: "",
          areas: [{ name: "Tactics", weeklyTargetMinutes: 60, activities: [] }],
          weeklyQuestions: [],
          monthlyQuestions: [],
        },
        existingPlan,
      );
      vi.setSystemTime(1_000 + PLAN_PROPOSAL_REQUEST_MAX_AGE_MS);

      await act(async () => {
        root.render(
          <MantineProvider env="test">
            <Provider store={store}>
              <TrainingSection activeView="plan" onViewChange={vi.fn()} today="2026-11-29" />
            </Provider>
          </MantineProvider>,
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(store.get(planProposalReviewRequestAtom)).toBeNull();
      expect(document.querySelector('[data-testid="training-plan-dialog"]')).toBeNull();

      // 2. Open the editor without modifying anything, then deliver a proposal -> replaces directly without asking.
      await act(async () => {
        const editBtn = container.querySelector(
          '[data-testid="training-plan-edit-button"]',
        ) as HTMLButtonElement;
        editBtn.click();
        await Promise.resolve();
      });
      expect(document.querySelector('[data-testid="training-plan-dialog"]')).not.toBeNull();

      vi.setSystemTime(50_000);
      await act(async () => {
        placePlanProposalReviewRequest(
          store,
          {
            goal: "Unmodified replacement goal",
            note: "",
            areas: [{ name: "Tactics", weeklyTargetMinutes: 100, activities: [] }],
            weeklyQuestions: [],
            monthlyQuestions: [],
          },
          existingPlan,
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(document.querySelector('[data-testid="training-plan-replace-confirm"]')).toBeNull();
      expect(
        (document.querySelector('[data-testid="training-plan-goal-input"]') as HTMLTextAreaElement)
          .value,
      ).toBe("Unmodified replacement goal");

      // 3. Make an unsaved edit -> next proposal asks once before replacing.
      const goalInput = document.querySelector(
        '[data-testid="training-plan-goal-input"]',
      ) as HTMLTextAreaElement;
      await act(async () => {
        setInputValue(goalInput, "My unsaved goal");
        await Promise.resolve();
      });

      await act(async () => {
        placePlanProposalReviewRequest(
          store,
          {
            goal: "Proposed replacement goal",
            note: "",
            areas: [{ name: "Tactics", weeklyTargetMinutes: 150, activities: [] }],
            weeklyQuestions: [],
            monthlyQuestions: [],
          },
          existingPlan,
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(
        document.querySelector('[data-testid="training-plan-replace-confirm"]'),
      ).not.toBeNull();
      // Refusal drops the request and keeps the user's unsaved goal.
      await act(async () => {
        (
          document.querySelector(
            '[data-testid="training-plan-replace-cancel"]',
          ) as HTMLButtonElement
        ).click();
        await Promise.resolve();
      });
      expect(document.querySelector('[data-testid="training-plan-replace-confirm"]')).toBeNull();
      expect(
        (document.querySelector('[data-testid="training-plan-goal-input"]') as HTMLTextAreaElement)
          .value,
      ).toBe("My unsaved goal");

      // 4. Another proposal arrives and user confirms -> replaces the draft.
      await act(async () => {
        placePlanProposalReviewRequest(
          store,
          {
            goal: "Accepted replacement goal",
            note: "",
            areas: [{ name: "Tactics", weeklyTargetMinutes: 180, activities: [] }],
            weeklyQuestions: [],
            monthlyQuestions: [],
          },
          existingPlan,
        );
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(
        document.querySelector('[data-testid="training-plan-replace-confirm"]'),
      ).not.toBeNull();
      await act(async () => {
        (
          document.querySelector(
            '[data-testid="training-plan-replace-confirm-button"]',
          ) as HTMLButtonElement
        ).click();
        await Promise.resolve();
      });
      expect(
        (document.querySelector('[data-testid="training-plan-goal-input"]') as HTMLTextAreaElement)
          .value,
      ).toBe("Accepted replacement goal");
    } finally {
      vi.useRealTimers();
    }
  });
});
