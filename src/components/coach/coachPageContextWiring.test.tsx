import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { NotebookCommandError } from "@/platform/coach";
import { installMatchMediaStub } from "@/tests/matchMedia";
import {
  coachNotebookSnapshotAtom,
  coachTrainingSnapshotAtom,
  coachTrainingWeekOffsetAtom,
} from "./coachPageState";

const mocks = vi.hoisted(() => ({
  notificationsShow: vi.fn(),
  openExternalUrl: vi.fn(),
  notebookListEntries: vi.fn(),
  notebookListGameNotes: vi.fn(),
  notebookPrincipleCounts: vi.fn(),
  notebookMistakeTally: vi.fn(),
  notebookListCoachChanges: vi.fn(),
  notebookDamagedStatus: vi.fn(),
  notebookGetTrainingPlan: vi.fn(),
  notebookListMaterials: vi.fn(),
  notebookListSessionNotes: vi.fn(),
  notebookTrainingMinutesSummary: vi.fn(),
  notebookListCalendar: vi.fn(),
  notebookLogPendingSessions: vi.fn(),
  notebookLogAccountTraining: vi.fn(),
  notebookGetAutoLog: vi.fn(),
  notebookSetAutoLog: vi.fn(),
  notebookCreateTasks: vi.fn(),
  notebookUpdateTask: vi.fn(),
  notebookSetTaskDone: vi.fn(),
  notebookSetTaskComment: vi.fn(),
  notebookDeleteTask: vi.fn(),
  notebookCreateEvent: vi.fn(),
  notebookUpdateEvent: vi.fn(),
  notebookDeleteEvent: vi.fn(),
  notebookExportCalendar: vi.fn(),
  notebookListTrainingReviews: vi.fn(),
}));

vi.mock("@mantine/notifications", () => ({
  notifications: { show: mocks.notificationsShow },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en-US" },
  }),
}));

// The lesson dialog's picture part links to the AI settings through the tab commands.
vi.mock("@/components/tabs/TabCommands", () => ({
  useTabCommands: () => ({ showPageTab: vi.fn() }),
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
    notebookListEntries: mocks.notebookListEntries,
    notebookListGameNotes: mocks.notebookListGameNotes,
    notebookPrincipleCounts: mocks.notebookPrincipleCounts,
    notebookMistakeTally: mocks.notebookMistakeTally,
    notebookListCoachChanges: mocks.notebookListCoachChanges,
    notebookDamagedStatus: mocks.notebookDamagedStatus,
    notebookGetTrainingPlan: mocks.notebookGetTrainingPlan,
    notebookListMaterials: mocks.notebookListMaterials,
    notebookListSessionNotes: mocks.notebookListSessionNotes,
    notebookTrainingMinutesSummary: mocks.notebookTrainingMinutesSummary,
    notebookListCalendar: mocks.notebookListCalendar,
    notebookLogPendingSessions: mocks.notebookLogPendingSessions,
    notebookLogAccountTraining: mocks.notebookLogAccountTraining,
    notebookGetAutoLog: mocks.notebookGetAutoLog,
    notebookSetAutoLog: mocks.notebookSetAutoLog,
    notebookCreateTasks: mocks.notebookCreateTasks,
    notebookUpdateTask: mocks.notebookUpdateTask,
    notebookSetTaskDone: mocks.notebookSetTaskDone,
    notebookSetTaskComment: mocks.notebookSetTaskComment,
    notebookDeleteTask: mocks.notebookDeleteTask,
    notebookCreateEvent: mocks.notebookCreateEvent,
    notebookUpdateEvent: mocks.notebookUpdateEvent,
    notebookDeleteEvent: mocks.notebookDeleteEvent,
    notebookExportCalendar: mocks.notebookExportCalendar,
    notebookListTrainingReviews: mocks.notebookListTrainingReviews,
  },
}));

const { NotebookSection } = await import("./NotebookSection");
const { TrainingSection } = await import("./TrainingSection");

let container: HTMLDivElement;
let root: Root;

class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = StubResizeObserver as unknown as typeof ResizeObserver;
  }
  installMatchMediaStub();
  vi.resetAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);

  mocks.notebookPrincipleCounts.mockResolvedValue([]);
  mocks.notebookMistakeTally.mockResolvedValue({
    window: "last10",
    timeClasses: [],
    totalNotesInWindow: 0,
    categories: [],
    categoryTotals: [],
    uncategorizedTotal: 0,
    rows: [],
  });
  mocks.notebookListCoachChanges.mockResolvedValue([]);
  mocks.notebookDamagedStatus.mockResolvedValue({ restorableBackupDate: null });
  mocks.notebookGetTrainingPlan.mockResolvedValue({
    plan: {
      goal: "Reach 1900",
      note: "",
      firstWeekday: 1,
      areas: [],
      weeklyQuestions: [],
      monthlyQuestions: [],
      createdAt: 1,
      updatedAt: 1,
    },
    setupDismissed: false,
  });
  mocks.notebookLogPendingSessions.mockResolvedValue({ written: 0, complete: true });
  mocks.notebookLogAccountTraining.mockResolvedValue({ written: 0, complete: true });
  mocks.notebookGetAutoLog.mockResolvedValue(true);
  mocks.notebookSetAutoLog.mockImplementation(async (on: boolean) => on);
  mocks.notebookListCalendar.mockResolvedValue({
    events: [],
    occurrences: [],
    tasks: [],
    trained: [],
    truncated: false,
  });
  mocks.notebookTrainingMinutesSummary.mockResolvedValue({
    byArea: [],
    withoutAreaMinutes: 0,
    totalMinutes: 45,
    sessionCount: 1,
    doneTaskCount: 0,
  });
  mocks.notebookListSessionNotes.mockResolvedValue({ notes: [], total: 0 });
  mocks.notebookListMaterials.mockResolvedValue({
    materials: [],
    total: 0,
    kinds: [],
    areas: [],
    files: [],
    filesUnavailable: false,
  });
  mocks.notebookListTrainingReviews.mockResolvedValue({ reviews: [], total: 0 });
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
});

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("Coach page-context snapshot wiring (C3b)", () => {
  test("NotebookSection syncs entries, total, game notes, and fatal store state into coachNotebookSnapshotAtom", async () => {
    const store = createStore();
    mocks.notebookListEntries.mockResolvedValueOnce({
      entries: [
        {
          id: "p-1",
          kind: "principle",
          title: "Calculate forcing moves",
          body: "Checks first",
          group: null,
          source: null,
          inFocus: false,
          archived: false,
          positionFen: null,
          orientation: null,
          lineSan: [],
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      total: 25,
      counts: { principles: 25, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 1, procedures: 0 },
      focusCount: 0,
      groups: [],
      latestBackupDate: null,
    });

    await act(async () => {
      root.render(
        <Provider store={store}>
          <MantineProvider>
            <NotebookSection activeKind="principle" onKindChange={() => {}} />
          </MantineProvider>
        </Provider>,
      );
    });
    await flushMicrotasks();

    expect(store.get(coachNotebookSnapshotAtom)).toMatchObject({
      search: "",
      total: 25,
      loading: false,
      error: null,
      storeFatal: null,
      items: [{ id: "p-1", kind: "principle", title: "Calculate forcing moves" }],
    });

    // Switch to Game notes tab: maps analysisKey and "White – Black".
    const analysisKey = "b".repeat(64);
    mocks.notebookListGameNotes.mockResolvedValueOnce({
      notes: [
        {
          analysisKey,
          white: "Felix",
          black: "Elena",
          date: "2026.11.28",
          dateKey: "20261128",
          result: "1-0",
          event: "Club",
          mainlinePlies: 2,
          startFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
          orientation: "white",
          mainlineSan: ["e4", "e5"],
          conclusion: "Clean conversion",
          principleMarks: [],
          takeaways: [],
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      total: 1,
      counts: { principles: 25, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 1, procedures: 0 },
      categories: [],
      latestBackupDate: null,
    });

    await act(async () => {
      root.render(
        <Provider store={store}>
          <MantineProvider>
            <NotebookSection activeKind="gameNote" onKindChange={() => {}} />
          </MantineProvider>
        </Provider>,
      );
    });
    await flushMicrotasks();

    expect(store.get(coachNotebookSnapshotAtom)).toMatchObject({
      total: 1,
      loading: false,
      error: null,
      storeFatal: null,
      items: [{ id: analysisKey, kind: "gameNote", title: "Felix – Elena" }],
    });

    // Fatal store state propagates into coachNotebookSnapshotAtom.
    mocks.notebookListEntries.mockRejectedValueOnce(new NotebookCommandError("damaged"));
    await act(async () => {
      root.render(
        <Provider store={store}>
          <MantineProvider>
            <NotebookSection activeKind="note" onKindChange={() => {}} />
          </MantineProvider>
        </Provider>,
      );
    });
    await flushMicrotasks();

    expect(store.get(coachNotebookSnapshotAtom).storeFatal).toBe("damaged");
  });

  test("TrainingSection, TrainingThisWeekView, TrainingMaterialsView, and TrainingReviewsView sync coachTrainingSnapshotAtom", async () => {
    const store = createStore();
    const today = "2026-11-29";

    // 1. This week view: syncs week period, week offset, and ready state.
    await act(async () => {
      root.render(
        <Provider store={store}>
          <MantineProvider>
            <TrainingSection activeView="week" onViewChange={() => {}} today={today} />
          </MantineProvider>
        </Provider>,
      );
    });
    await flushMicrotasks();

    expect(store.get(coachTrainingWeekOffsetAtom)).toBe(0);
    expect(store.get(coachTrainingSnapshotAtom)).toEqual({
      period: { startDate: "2026-11-23", endDate: "2026-11-29" },
      periodKind: "week",
      day: today,
      loading: false,
      error: null,
      storeFatal: null,
    });

    // Clicking previous week updates coachTrainingWeekOffsetAtom and period.
    const prevButton = container.querySelector<HTMLButtonElement>(
      '[data-testid="training-week-prev"]',
    );
    expect(prevButton).not.toBeNull();
    await act(async () => {
      prevButton!.click();
    });
    await flushMicrotasks();

    expect(store.get(coachTrainingWeekOffsetAtom)).toBe(-1);
    expect(store.get(coachTrainingSnapshotAtom).period).toEqual({
      startDate: "2026-11-16",
      endDate: "2026-11-22",
    });

    // 2. Plan view (in TrainingSection): clears period and syncs ready state.
    await act(async () => {
      root.render(
        <Provider store={store}>
          <MantineProvider>
            <TrainingSection activeView="plan" onViewChange={() => {}} today={today} />
          </MantineProvider>
        </Provider>,
      );
    });
    await flushMicrotasks();

    expect(store.get(coachTrainingSnapshotAtom)).toEqual({
      period: null,
      loading: false,
      error: null,
      storeFatal: null,
    });

    // 3. Materials view: syncs error state from TrainingMaterialsView.
    mocks.notebookListMaterials.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await act(async () => {
      root.render(
        <Provider store={store}>
          <MantineProvider>
            <TrainingSection activeView="materials" onViewChange={() => {}} today={today} />
          </MantineProvider>
        </Provider>,
      );
    });
    await flushMicrotasks();

    expect(store.get(coachTrainingSnapshotAtom)).toEqual({
      period: null,
      loading: false,
      error: "storage",
      storeFatal: null,
    });

    // 4. Reviews view: fresh store so TrainingReviewsView's own sync is required to clear loading and report error.
    const reviewsStore = createStore();
    mocks.notebookListTrainingReviews.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await act(async () => {
      root.render(
        <Provider store={reviewsStore}>
          <MantineProvider>
            <TrainingSection activeView="reviews" onViewChange={() => {}} today={today} />
          </MantineProvider>
        </Provider>,
      );
    });
    await flushMicrotasks();

    expect(reviewsStore.get(coachTrainingSnapshotAtom)).toEqual({
      period: null,
      loading: false,
      error: "storage",
      storeFatal: null,
    });
  });

  test("without a plan and before the setup was answered, every view publishes its own page context (step 8b)", async () => {
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: null, setupDismissed: false });
    const today = "2026-11-29";
    let mount = 0;
    async function show(activeView: "week" | "plan" | "materials" | "reviews") {
      const store = createStore();
      // A fresh section each time, so it loads the plan again.
      mount += 1;
      await act(async () => {
        root.render(
          <Provider key={mount} store={store}>
            <MantineProvider>
              <TrainingSection activeView={activeView} onViewChange={() => {}} today={today} />
            </MantineProvider>
          </Provider>,
        );
      });
      await flushMicrotasks();
      expect(container.querySelector('[data-testid="training-tab-week"]')).not.toBeNull();
      return store;
    }

    // This week: the week view under the setup card publishes the week.
    const week = await show("week");
    expect(container.querySelector('[data-testid="training-setup-card"]')).not.toBeNull();
    expect(week.get(coachTrainingSnapshotAtom)).toEqual({
      period: { startDate: "2026-11-23", endDate: "2026-11-29" },
      periodKind: "week",
      day: today,
      loading: false,
      error: null,
      storeFatal: null,
    });

    // Plan: the setup card in place of the plan view; the section publishes the plan's state.
    const plan = await show("plan");
    expect(plan.get(coachTrainingSnapshotAtom)).toEqual({
      period: null,
      loading: false,
      error: null,
      storeFatal: null,
    });

    // Materials and Reviews: their own views publish, including their errors, and the plan's
    // answer arriving afterwards does not overwrite them.
    for (const view of ["materials", "reviews"] as const) {
      let answerPlan: (state: { plan: null; setupDismissed: false }) => void = () => {};
      mocks.notebookGetTrainingPlan.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answerPlan = resolve;
          }),
      );
      if (view === "materials") {
        mocks.notebookListMaterials.mockRejectedValueOnce(new NotebookCommandError("storage"));
      } else {
        mocks.notebookListTrainingReviews.mockRejectedValueOnce(
          new NotebookCommandError("storage"),
        );
      }
      const store = await show(view);
      const published = {
        period: null,
        loading: false,
        error: "storage",
        storeFatal: null,
      };
      expect(store.get(coachTrainingSnapshotAtom)).toEqual(published);
      await act(async () => {
        answerPlan({ plan: null, setupDismissed: false });
      });
      await flushMicrotasks();
      expect(container.querySelector(`[data-testid="training-${view}-view"]`)).not.toBeNull();
      expect(store.get(coachTrainingSnapshotAtom)).toEqual(published);
    }
  });
});
