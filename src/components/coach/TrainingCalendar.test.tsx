import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ReactNode } from "react";
import type {
  AutoLogSettings,
  CalendarEvent,
  CalendarRange,
  NotebookError,
  TrainingArea,
  TrainingPlan,
  TrainingSessionNote,
  TrainingTask,
} from "@/bindings";
import { NotebookCommandError } from "@/platform/coach";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { stubScrollIntoView } from "@/tests/scrollIntoView";
import { activeTabAtom } from "@/state/atoms";
import { CALENDAR_MAX_COMMENT_BYTES } from "@/utils/coach/calendar";
import {
  coachTaskCommentEditsAtom,
  coachTrainingMonthOffsetAtom,
  coachTrainingPeriodKindAtom,
  coachTrainingSelectedDayAtom,
  coachTrainingSnapshotAtom,
  coachTrainingWeekOffsetAtom,
  MAX_TASK_COMMENT_EDITS,
  type TaskCommentEdit,
  type TaskCommentEdits,
  withTaskCommentEdit,
} from "./coachPageState";
import { HOLD_ANSWER_MS } from "./useRangeRead";

const mocks = vi.hoisted(() => ({
  notificationsShow: vi.fn(),
  openExternalUrl: vi.fn(),
  notebookListCalendar: vi.fn(),
  notebookCreateTasks: vi.fn(),
  notebookUpdateTask: vi.fn(),
  notebookSetTaskDone: vi.fn(),
  notebookSetTaskComment: vi.fn(),
  notebookDeleteTask: vi.fn(),
  notebookCreateEvent: vi.fn(),
  notebookUpdateEvent: vi.fn(),
  notebookSkipEventDay: vi.fn(),
  notebookDeleteEvent: vi.fn(),
  notebookExportCalendar: vi.fn(),
  notebookListMaterials: vi.fn(),
  notebookListSessionNotes: vi.fn(),
  notebookUpdateSessionNote: vi.fn(),
  notebookDeleteSessionNote: vi.fn(),
  notebookTrainingMinutesSummary: vi.fn(),
  notebookGetAutoLog: vi.fn(),
  notebookSetAutoLog: vi.fn(),
  notebookLessonTrainingItems: vi.fn(),
  navigate: vi.fn(),
  openTrainer: vi.fn(),
  takeBackTrainerOpen: vi.fn(),
  library: {
    rows: [],
    loading: false,
    listingError: null as unknown,
    databaseError: null as unknown,
    unread: [] as unknown[],
    failedFiles: [] as unknown[],
    unreadDatabases: [] as unknown[],
    repertoireFolders: [],
  },
  due: { rows: [], total: 0, incomplete: false, discoveryPending: false, decks: new Map() },
}));

// Today's card reads the Library's due positions and the lessons due (#21); the reads themselves
// have their own tests, here they answer what each test sets.
vi.mock("@/components/library/useLibraryData", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/library/useLibraryData")>()),
  useLibraryData: () => mocks.library,
}));
vi.mock("@/components/library/useLibraryDueCounts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/library/useLibraryDueCounts")>()),
  useLibraryDueCounts: () => mocks.due,
}));
vi.mock("@/state/lessonTraining", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/state/lessonTraining")>()),
  buildLessonQueue: (items: { review?: { due: number } | null }[], _group: null, now: number) =>
    items.filter(({ review }) => !review || review.due <= now),
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => mocks.navigate,
}));
vi.mock("@/utils/coach/openTrainer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/coach/openTrainer")>()),
  openTrainer: mocks.openTrainer,
  takeBackTrainerOpen: mocks.takeBackTrainerOpen,
}));

// The rows draw as they are; the month's test also reads the numbers they are given.
vi.mock("./TrainingMinutesRows", async (importOriginal) => {
  const original = await importOriginal<typeof import("./TrainingMinutesRows")>();
  return { ...original, TrainingMinutesRows: vi.fn(original.TrainingMinutesRows) };
});

vi.mock("@mantine/notifications", () => ({
  notifications: { show: mocks.notificationsShow },
}));

vi.mock("@/platform/tauri", () => ({ tauri: mocks }));

const { TrainingCalendarView } = await import("./TrainingCalendarView");
const { TrainingMonthGrid, TrainingWeekDays } = await import("./TrainingPeriodDays");
const { TrainingMinutesRows } = await import("./TrainingMinutesRows");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const { tabsAtom } = await import("@/state/atoms");
const { coachNotebookRevisionAtom } = await import("@/state/coachNotebookRevision");
const { addCalendarDays } = await import("@/utils/coach/week");

const TODAY = "2026-12-09"; // a Wednesday
/** What the day card and the week read for a day of TODAY's week: that week and the ones beside it. */
const AROUND_TODAY = { startDate: "2026-11-30", endDate: "2026-12-20" };
/** A day outside {@link AROUND_TODAY}, and what is read for it. */
const FAR_DAY = "2027-01-06";
const AROUND_FAR_DAY = { startDate: "2026-12-28", endDate: "2027-01-17" };

function makeTask(fields: Partial<TrainingTask>): TrainingTask {
  return {
    coachWritten: false,
    id: "t1",
    date: TODAY,
    title: "Tactics set A",
    minutes: 30,
    areaId: null,
    areaName: null,
    materialId: null,
    materialTitle: null,
    done: false,
    comment: "",
    seriesId: null,
    activity: null,
    games: null,
    loggedGames: 0,
    loggedMinutes: null,
    doneMinutes: null,
    createdAt: 0,
    updatedAt: 0,
    ...fields,
  };
}

function makeEvent(fields: Partial<CalendarEvent>): CalendarEvent {
  return {
    coachWritten: false,
    id: "club",
    kind: "club",
    title: "Club night",
    startDate: "2026-12-02",
    endDate: "2026-12-02",
    startTime: "19:30",
    endTime: null,
    location: "Clubhouse",
    note: "",
    repeatWeekly: true,
    repeatUntil: null,
    skippedDays: [],
    createdAt: 0,
    updatedAt: 0,
    ...fields,
  };
}

/** An entry Studio logged by itself on today's day. */
function makeEntry(fields: Partial<TrainingSessionNote>): TrainingSessionNote {
  return {
    id: "n1",
    date: TODAY,
    minutes: 31,
    areaId: null,
    areaName: null,
    materialId: null,
    materialTitle: null,
    text: "",
    source: "chessriddle",
    solvedElsewhere: false,
    exercises: 24,
    subject: null,
    taskId: null,
    taskTitle: null,
    coachWritten: false,
    createdAt: 0,
    updatedAt: 7,
    ...fields,
  };
}

/** The stored calendar: tasks and dates; reads answer the part of it in the asked range. */
let stored: {
  tasks: TrainingTask[];
  events: CalendarEvent[];
  trained?: CalendarRange["trained"];
};

function area(id: string, name: string, sortOrder: number): TrainingArea {
  return { id, name, weeklyTargetMinutes: 60, sortOrder, activities: [] };
}

function makePlan(fields: Partial<TrainingPlan>): TrainingPlan {
  return {
    goal: "",
    note: "",
    firstWeekday: 1,
    areas: [],
    weeklyQuestions: [],
    monthlyQuestions: [],
    createdAt: 0,
    updatedAt: 0,
    ...fields,
  };
}

function rangeOf(startDate: string, endDate: string): CalendarRange {
  const occurrences = [];
  for (const event of stored.events) {
    if (event.repeatWeekly) {
      let day = new Date(`${event.startDate}T00:00:00Z`);
      while (day.toISOString().slice(0, 10) <= endDate) {
        const iso = day.toISOString().slice(0, 10);
        if (iso >= startDate && !event.skippedDays.includes(iso))
          occurrences.push({ eventId: event.id, startDate: iso, endDate: iso });
        day = new Date(day.getTime() + 7 * 86_400_000);
      }
    } else if (event.startDate <= endDate && event.endDate >= startDate) {
      occurrences.push({ eventId: event.id, startDate: event.startDate, endDate: event.endDate });
    }
  }
  const ids = new Set(occurrences.map((o) => o.eventId));
  return {
    events: stored.events.filter((event) => ids.has(event.id)),
    occurrences,
    tasks: stored.tasks.filter((task) => task.date >= startDate && task.date <= endDate),
    trained: (stored.trained ?? []).filter(({ date }) => date >= startDate && date <= endDate),
    truncated: false,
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
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
}

describe("Training calendar view", () => {
  let container: HTMLDivElement;
  let root: Root;
  let onChanged: ReturnType<typeof vi.fn<() => void>>;
  let onStoreFatal: ReturnType<typeof vi.fn<(fatal: string) => void>>;

  beforeEach(() => {
    vi.clearAllMocks();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    onChanged = vi.fn<() => void>();
    onStoreFatal = vi.fn<(fatal: string) => void>();
    stored = {
      tasks: [
        makeTask({ id: "t1" }),
        makeTask({
          id: "t2",
          title: "Endgame drill",
          minutes: null,
          comment: "Lucena twice",
          seriesId: "s1",
        }),
      ],
      events: [makeEvent({})],
    };
    mocks.notebookListCalendar.mockImplementation(async ({ startDate, endDate }) =>
      rangeOf(startDate, endDate),
    );
    mocks.notebookTrainingMinutesSummary.mockResolvedValue({
      byArea: [],
      withoutAreaMinutes: 0,
      totalMinutes: 0,
      sessionCount: 0,
      doneTaskCount: 0,
    });
    mocks.notebookListSessionNotes.mockResolvedValue({ notes: [], total: 0 });
    mocks.notebookGetAutoLog.mockResolvedValue({ on: true, fastGames: false });
    mocks.notebookLessonTrainingItems.mockResolvedValue({ items: [], groups: [] });
    mocks.navigate.mockResolvedValue(undefined);
    mocks.openTrainer.mockResolvedValue({ kind: "shown", tabId: "tab-1", reused: false });
    mocks.due = {
      rows: [],
      total: 0,
      incomplete: false,
      discoveryPending: false,
      decks: new Map(),
    };
    mocks.library = {
      rows: [],
      loading: false,
      listingError: null,
      databaseError: null,
      unread: [],
      failedFiles: [],
      unreadDatabases: [],
      repertoireFolders: [],
    };
    mocks.notebookSetAutoLog.mockImplementation(async (settings: AutoLogSettings) => settings);
    mocks.notebookListMaterials.mockResolvedValue({
      materials: [],
      areas: [],
      files: [],
      filesUnavailable: false,
      kinds: [],
      total: 0,
    });
    mocks.openExternalUrl.mockResolvedValue(null);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    document.body.innerHTML = "";
  });

  async function render(
    store = createStore(),
    plan: TrainingPlan | null = null,
    reloadKey = 0,
    planRead: { planLoading?: boolean; planError?: NotebookError } = {},
  ) {
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <Provider store={store}>
            <TrainingCalendarView
              plan={plan}
              planLoading={planRead.planLoading ?? false}
              planError={planRead.planError ?? null}
              onRetryPlan={() => {}}
              today={TODAY}
              reloadKey={reloadKey}
              onChanged={onChanged}
              onStoreFatal={onStoreFatal}
              onEditSession={() => {}}
            />
          </Provider>
        </MantineProvider>,
      );
    });
    await flush();
    return store;
  }

  async function renderNode(node: ReactNode) {
    await act(async () => {
      root.render(<MantineProvider env="test">{node}</MantineProvider>);
    });
    await flush();
  }

  const byTestId = <T extends Element = HTMLElement>(id: string) =>
    document.querySelector<T>(`[data-testid="${id}"]`);
  const inputOf = (id: string) =>
    document.querySelector<HTMLInputElement>(
      `input[data-testid="${id}"], textarea[data-testid="${id}"], [data-testid="${id}"] input`,
    )!;
  async function click(el: Element | null | undefined) {
    expect(el).toBeTruthy();
    await act(async () => (el as HTMLElement).click());
    await flush();
    await flush();
  }
  async function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
    await act(async () => setInputValue(el, value));
  }
  const blur = (el: Element) =>
    act(async () => el.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
  const pressEnter = (el: Element) =>
    act(async () =>
      el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );

  /** Selects a day as a link from elsewhere does, without stepping there; `null` is today. */
  async function select(store: ReturnType<typeof createStore>, day: string | null) {
    await act(async () => store.set(coachTrainingSelectedDayAtom, day));
    await flush();
  }

  const rows = () => [
    ...container.querySelectorAll<HTMLElement>('[data-testid="training-task-row"]'),
  ];
  const tick = (row: HTMLElement) =>
    row.querySelector<HTMLInputElement>(
      '[data-testid="training-task-done"] input, input[data-testid="training-task-done"]',
    )!;

  test("the day lists its dates and tasks with ticks, comments and a summary", async () => {
    await render();
    expect(mocks.notebookListCalendar).toHaveBeenCalledWith(AROUND_TODAY);
    const event = container.querySelector('[data-testid="training-event-line"]');
    expect(event?.textContent).toContain("Club night");
    expect(event?.textContent).toContain("19:30");
    expect(rows()).toHaveLength(2);
    expect(rows()[1].textContent).toContain("Lucena twice");
    expect(container.querySelector('[data-testid="training-day-summary"]')?.textContent).toBe(
      "Coach.Training.Day.Summary · Coach.Training.Day.Trained · Coach.Training.Day.PlannedMinutes",
    );
  });

  test("a task and a date the Coach wrote carry the Coach icon, the player's none (area 3)", async () => {
    stored = {
      tasks: [makeTask({ id: "coach-task", coachWritten: true }), makeTask({ id: "mine" })],
      events: [
        makeEvent({ coachWritten: true }),
        makeEvent({ id: "own", title: "Own date", startTime: "10:00" }),
      ],
    };
    await render();
    expect(container.querySelectorAll('[data-testid="training-task-coach"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-testid="training-event-line"]')).toHaveLength(2);
    expect(container.querySelectorAll('[data-testid="training-event-coach"]')).toHaveLength(1);
  });

  test("a session that belongs to no task stands beside the plan and counts as trained", async () => {
    stored.tasks = [makeTask({ id: "t1", done: true, minutes: 30, doneMinutes: 20 })];
    stored.trained = [{ date: TODAY, areaId: null, minutes: 60, additionalMinutes: 40 }];
    mocks.notebookListSessionNotes.mockResolvedValue({
      notes: [
        makeEntry({ id: "n2", source: null, exercises: null, text: "Silman\nchapter 3" }),
        makeEntry({ id: "n3", taskId: "t1" }),
        makeEntry({ id: "n1", source: "onlineGames", subject: "Felix – Rival", exercises: null }),
      ],
      total: 3,
    });
    await render();
    const additional = [
      ...document.querySelectorAll<HTMLElement>('[data-testid="training-additional-row"]'),
    ].map((row) => row.textContent);
    expect(additional).toHaveLength(2);
    expect(additional[0]).toContain("Coach.Training.Activity.OnlineGames: Felix – Rival");
    expect(additional[1]).toContain("Silman");
    expect(additional[1]).not.toContain("chapter 3");
  });

  test("a day without tasks shows its training, never that nothing was there", async () => {
    stored.tasks = [];
    stored.events = [];
    stored.trained = [{ date: TODAY, areaId: null, minutes: 10, additionalMinutes: 10 }];
    mocks.notebookListSessionNotes.mockResolvedValue({ notes: [makeEntry({})], total: 1 });
    await render();
    expect(byTestId("training-day-empty")).toBeNull();
    expect(byTestId("training-additional-row")).not.toBeNull();
    expect(byTestId("training-day-summary")?.textContent).toBe("Coach.Training.Day.Trained");
  });

  test("the minutes of a task ticked by hand can be corrected; Studio's own cannot", async () => {
    stored.tasks = [
      makeTask({ id: "t1", done: true, minutes: 30 }),
      makeTask({ id: "t2", done: true, minutes: 30, loggedMinutes: 31 }),
      makeTask({ id: "t3", minutes: 30 }),
    ];
    await render();
    expect(document.querySelectorAll('[data-testid="training-task-minutes"]')).toHaveLength(1);
    await click(byTestId("training-task-minutes"));
    const field = () => inputOf("training-task-minutes-input");
    expect(field().value).toBe("30");

    // Out of range: nothing is sent and the stored minutes are back.
    await type(field(), "0");
    await pressEnter(field());
    expect(mocks.notebookSetTaskDone).not.toHaveBeenCalled();

    await click(byTestId("training-task-minutes"));
    await type(field(), "45");
    mocks.notebookSetTaskDone.mockResolvedValueOnce(
      makeTask({ id: "t1", done: true, minutes: 30, doneMinutes: 45 }),
    );
    await pressEnter(field());
    await flush();
    expect(mocks.notebookSetTaskDone).toHaveBeenCalledExactlyOnceWith("t1", true, 45);
    expect(byTestId("training-task-minutes")).not.toBeNull();
  });

  test("a task still open after its day reads not done, today's does not", async () => {
    stored.tasks = [makeTask({ id: "t1" }), makeTask({ id: "t0", date: "2026-12-08" })];
    await render();
    expect(byTestId("training-task-not-done")).toBeNull();
    await click(byTestId("training-day-prev"));
    expect(byTestId("training-task-not-done")).not.toBeNull();
  });

  test("a tick writes at once; a second click waits for the first; a failure puts back the stored state", async () => {
    await render();
    const first = deferred<TrainingTask>();
    mocks.notebookSetTaskDone.mockReturnValueOnce(first.promise);
    mocks.notebookSetTaskDone.mockResolvedValueOnce(makeTask({ id: "t1", done: false }));

    await act(async () => tick(rows()[0]).click());
    expect(tick(rows()[0]).checked).toBe(true);
    expect(mocks.notebookSetTaskDone).toHaveBeenCalledTimes(1);
    expect(mocks.notebookSetTaskDone).toHaveBeenLastCalledWith("t1", true, null);

    // Unticked again while the first write runs: nothing is sent yet.
    await act(async () => tick(rows()[0]).click());
    expect(tick(rows()[0]).checked).toBe(false);
    expect(mocks.notebookSetTaskDone).toHaveBeenCalledTimes(1);

    await act(async () => first.resolve(makeTask({ id: "t1", done: true })));
    await flush();
    expect(mocks.notebookSetTaskDone).toHaveBeenCalledTimes(2);
    expect(mocks.notebookSetTaskDone).toHaveBeenLastCalledWith("t1", false, null);
    expect(tick(rows()[0]).checked).toBe(false);

    mocks.notebookSetTaskDone.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await act(async () => tick(rows()[0]).click());
    await flush();
    expect(tick(rows()[0]).checked).toBe(false);
    expect(mocks.notificationsShow).toHaveBeenCalledWith(
      expect.objectContaining({ color: "danger" }),
    );
  });

  test("a tick sends once and shows what the store answered, even when it differs", async () => {
    await render();
    mocks.notebookSetTaskDone.mockResolvedValue(makeTask({ id: "t1", done: false }));
    await act(async () => tick(rows()[0]).click());
    await flush();
    expect(mocks.notebookSetTaskDone).toHaveBeenCalledTimes(1);
    expect(tick(rows()[0]).checked).toBe(false);
  });

  describe("ticking a task without a trainer (f-20261224-49)", () => {
    const task = (fields: Partial<TrainingTask> = {}) => makeTask({ id: "t1", ...fields });
    const dayHas = (notes: TrainingSessionNote[]) =>
      mocks.notebookListSessionNotes.mockResolvedValue({ notes, total: notes.length });
    async function tickFirst(ticked: TrainingTask = task({ done: true })) {
      mocks.notebookSetTaskDone.mockResolvedValueOnce(ticked);
      await act(async () => tick(rows()[0]).click());
      await flush();
      await flush();
    }
    const dialog = () => byTestId("training-count-session");
    const entryBoxes = () =>
      [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].filter((box) =>
        box.closest('[data-testid="training-count-session"]'),
      );

    test("asks about the day's unlinked automatic entry; Yes links it", async () => {
      dayHas([makeEntry({ text: "Forks" })]);
      mocks.notebookUpdateSessionNote.mockResolvedValue(makeEntry({ taskId: "t1" }));
      await render();
      await tickFirst();
      expect(mocks.notebookListSessionNotes).toHaveBeenCalledWith(
        expect.objectContaining({ startDate: TODAY, endDate: TODAY }),
      );
      expect(dialog()?.textContent).toContain("Coach.Training.Session.Automatic");
      expect(mocks.notebookUpdateSessionNote).not.toHaveBeenCalled();
      onChanged.mockClear();
      await click(byTestId("training-count-session-yes"));
      expect(mocks.notebookUpdateSessionNote).toHaveBeenCalledExactlyOnceWith(
        {
          id: "n1",
          date: TODAY,
          minutes: 31,
          areaId: null,
          materialId: null,
          text: "Forks",
          taskId: "t1",
        },
        { kind: "loaded", updatedAt: 7 },
      );
      expect(onChanged).toHaveBeenCalledOnce();
      expect(dialog()).toBeNull();
    });

    test("No leaves the task ticked and the entry alone", async () => {
      dayHas([makeEntry({})]);
      await render();
      await tickFirst();
      await click(byTestId("training-count-session-no"));
      expect(dialog()).toBeNull();
      expect(mocks.notebookUpdateSessionNote).not.toHaveBeenCalled();
      expect(tick(rows()[0]).checked).toBe(true);
    });

    test("of several entries the player names the ones that belong", async () => {
      dayHas([makeEntry({}), makeEntry({ id: "n2", source: "endgames", minutes: 12 })]);
      await render();
      await tickFirst();
      const yes = byTestId<HTMLButtonElement>("training-count-session-yes")!;
      expect(yes.disabled).toBe(true);
      await click(entryBoxes()[1]);
      await click(yes);
      expect(mocks.notebookUpdateSessionNote.mock.calls.map(([input]) => input.id)).toEqual(["n2"]);
    });

    test("two entries: the first is linked when the second changed, and only that one is asked again", async () => {
      const second = makeEntry({ id: "n2", source: "endgames", minutes: 12 });
      dayHas([makeEntry({}), second]);
      await render();
      await tickFirst();
      await click(entryBoxes()[0]);
      await click(entryBoxes()[1]);
      onChanged.mockClear();
      mocks.notebookUpdateSessionNote
        .mockResolvedValueOnce(makeEntry({ taskId: "t1" }))
        .mockRejectedValueOnce(new NotebookCommandError("conflict"));
      dayHas([{ ...second, minutes: 15, updatedAt: 9 }]);
      await click(byTestId("training-count-session-yes"));
      expect(mocks.notebookUpdateSessionNote.mock.calls.map(([input]) => input.id)).toEqual([
        "n1",
        "n2",
      ]);
      expect(onChanged).toHaveBeenCalledOnce();
      expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe(
        "Coach.Training.CountSession.Changed",
      );
      expect(entryBoxes()).toHaveLength(0);
      await click(byTestId("training-count-session-yes"));
      expect(mocks.notebookUpdateSessionNote).toHaveBeenLastCalledWith(
        expect.objectContaining({ id: "n2", minutes: 15 }),
        { kind: "loaded", updatedAt: 9 },
      );
      expect(dialog()).toBeNull();
    });

    test("asks nothing without such an entry, for a task with a trainer, or on an untick", async () => {
      dayHas([makeEntry({ source: null }), makeEntry({ id: "n2", taskId: "other" })]);
      await render();
      await tickFirst();
      expect(dialog()).toBeNull();

      dayHas([makeEntry({})]);
      mocks.notebookListSessionNotes.mockClear();
      await tickFirst(task({ done: false }));
      await tickFirst(task({ done: true, activity: "endgames" }));
      expect(mocks.notebookListSessionNotes).not.toHaveBeenCalled();
      expect(dialog()).toBeNull();
    });

    test("an entry that changed meanwhile is read again and asked about once more", async () => {
      dayHas([makeEntry({})]);
      await render();
      await tickFirst();
      dayHas([makeEntry({ minutes: 40, updatedAt: 9 })]);
      mocks.notebookUpdateSessionNote.mockRejectedValueOnce(new NotebookCommandError("conflict"));
      await click(byTestId("training-count-session-yes"));
      expect(dialog()?.querySelector('[role="alert"]')).toBeTruthy();
      await click(byTestId("training-count-session-yes"));
      expect(mocks.notebookUpdateSessionNote).toHaveBeenLastCalledWith(
        expect.objectContaining({ minutes: 40 }),
        { kind: "loaded", updatedAt: 9 },
      );
      expect(dialog()).toBeNull();
    });

    test("a failed read says so, a broken store is handed on, and another day drops the question", async () => {
      await render();
      mocks.notebookListSessionNotes.mockRejectedValueOnce(new NotebookCommandError("storage"));
      await tickFirst();
      expect(dialog()?.querySelector('[role="alert"]')).toBeTruthy();
      await click(byTestId("training-count-session-no"));
      expect(dialog()).toBeNull();

      mocks.notebookListSessionNotes.mockRejectedValueOnce(new NotebookCommandError("damaged"));
      await tickFirst(task({ done: false }));
      await tickFirst();
      expect(onStoreFatal).toHaveBeenCalledWith("damaged");
      expect(dialog()).toBeNull();

      const late = deferred<{ notes: TrainingSessionNote[]; total: number }>();
      await tickFirst(task({ done: false }));
      mocks.notebookListSessionNotes.mockReturnValueOnce(late.promise);
      await tickFirst();
      await click(byTestId("training-day-next"));
      await act(async () => late.resolve({ notes: [makeEntry({})], total: 1 }));
      await flush();
      expect(dialog()).toBeNull();
    });
  });

  test("a comment saves on blur, keeps the draft on failure, and Escape discards it", async () => {
    await render();
    const open = rows()[0].querySelector<HTMLButtonElement>(
      '[data-testid="training-task-comment-open"]',
    )!;
    await act(async () => open.click());
    let field = container.querySelector<HTMLTextAreaElement>(
      '[data-testid="training-task-comment-input"]',
    )!;
    mocks.notebookSetTaskComment.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await act(async () => setInputValue(field, "Missed a fork"));
    await act(async () => field.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    await flush();
    expect(mocks.notebookSetTaskComment).toHaveBeenCalledWith("t1", "Missed a fork", {
      kind: "loaded",
      updatedAt: 0,
    });
    field = container.querySelector<HTMLTextAreaElement>(
      '[data-testid="training-task-comment-input"]',
    )!;
    expect(field.value).toBe("Missed a fork");

    mocks.notebookSetTaskComment.mockResolvedValueOnce(
      makeTask({ id: "t1", comment: "Missed a fork" }),
    );
    await act(async () =>
      field.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }),
      ),
    );
    await flush();
    // A failure other than a conflict does not arm a replace.
    expect(mocks.notebookSetTaskComment).toHaveBeenLastCalledWith("t1", "Missed a fork", {
      kind: "loaded",
      updatedAt: 0,
    });
    expect(container.querySelector('[data-testid="training-task-comment-input"]')).toBeNull();
    expect(rows()[0].textContent).toContain("Missed a fork");

    const reopen = rows()[1].querySelector<HTMLButtonElement>(
      '[data-testid="training-task-comment-open"]',
    )!;
    await act(async () => reopen.click());
    field = container.querySelector<HTMLTextAreaElement>(
      '[data-testid="training-task-comment-input"]',
    )!;
    await act(async () => setInputValue(field, "changed"));
    await act(async () =>
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
    expect(container.querySelector('[data-testid="training-task-comment-input"]')).toBeNull();
    expect(rows()[1].textContent).toContain("Lucena twice");
    expect(mocks.notebookSetTaskComment).toHaveBeenCalledTimes(2);
  });

  test("a comment refused over a Coach addition keeps the draft, reloads, and the next save replaces", async () => {
    const store = await render();
    const openComment = async () => {
      const open = rows()[0].querySelector<HTMLButtonElement>(
        '[data-testid="training-task-comment-open"]',
      )!;
      await act(async () => open.click());
    };
    const input = () =>
      container.querySelector<HTMLTextAreaElement>('[data-testid="training-task-comment-input"]')!;
    await openComment();
    // The Coach adds to the comment while the player types, and the turn's reload arrives: the
    // draft stays, still based on the task as the field opened it, so the store refuses it.
    await act(async () => setInputValue(input(), "Missed a fork"));
    stored.tasks[0] = { ...stored.tasks[0], comment: "Coach: slow down.", updatedAt: 5 };
    await render(store, null, 1);
    expect(input().value).toBe("Missed a fork");
    mocks.notebookSetTaskComment.mockRejectedValueOnce(new NotebookCommandError("conflict"));
    await act(async () => input().dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    await flush();
    expect(mocks.notebookSetTaskComment).toHaveBeenLastCalledWith("t1", "Missed a fork", {
      kind: "loaded",
      updatedAt: 0,
    });
    expect(input().value).toBe("Missed a fork");
    expect(rows()[0].textContent).toContain("Coach.Notebook.Error.Conflict");
    // The row asks the views around it to read the day again.
    expect(onChanged).toHaveBeenCalled();

    // Escape keeps the Coach's comment, which the reload brought.
    await act(async () =>
      input().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
    expect(rows()[0].textContent).toContain("Coach: slow down.");

    // Reopened, the field is based on the stored task and no longer replaces.
    await openComment();
    mocks.notebookSetTaskComment.mockResolvedValueOnce(
      makeTask({ id: "t1", comment: "Coach: slow down. Mine", updatedAt: 6 }),
    );
    await act(async () => setInputValue(input(), "Coach: slow down. Mine"));
    await act(async () => input().dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    await flush();
    expect(mocks.notebookSetTaskComment).toHaveBeenLastCalledWith("t1", "Coach: slow down. Mine", {
      kind: "loaded",
      updatedAt: 5,
    });

    // After a refusal, the next save replaces on purpose.
    await openComment();
    mocks.notebookSetTaskComment
      .mockRejectedValueOnce(new NotebookCommandError("conflict"))
      .mockResolvedValueOnce(makeTask({ id: "t1", comment: "Mine only", updatedAt: 8 }));
    await act(async () => setInputValue(input(), "Mine only"));
    await act(async () => input().dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    await flush();
    await act(async () =>
      input().dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }),
      ),
    );
    await flush();
    expect(mocks.notebookSetTaskComment).toHaveBeenLastCalledWith("t1", "Mine only", {
      kind: "replace",
    });
    expect(container.querySelector('[data-testid="training-task-comment-input"]')).toBeNull();
  });

  describe("leaving an unsaved comment (f-20261229-54)", () => {
    const field = () => inputOf("training-task-comment-input");
    const TOO_LONG = "a".repeat(CALENDAR_MAX_COMMENT_BYTES + 1);
    /** Opens the first task's comment and types `text`. */
    async function write(text: string) {
      await click(rows()[0].querySelector('[data-testid="training-task-comment-open"]'));
      await type(field(), text);
    }
    /** The player opens another section. */
    async function leave() {
      await act(async () => root.unmount());
      root = createRoot(container);
    }
    const NOT_SAVED = "Coach.NotSavedYet";

    test("a too long comment is there after another section and after another day", async () => {
      const store = await render();
      await write(TOO_LONG);
      await blur(field());
      await leave();
      await render(store);
      expect(field().value).toBe(TOO_LONG);
      expect(rows()[0].textContent).toContain("Coach.Training.Validation.TextTooLong");
      // It does not take the focus from what the player came for.
      expect(document.activeElement).not.toBe(field());
      await click(byTestId("training-day-next"));
      expect(field()).toBeNull();
      await click(byTestId("training-day-prev"));
      expect(field().value).toBe(TOO_LONG);
      expect(mocks.notebookSetTaskComment).not.toHaveBeenCalled();

      // Shortened, it is marked until it is saved, over the task it started from.
      await type(field(), "Missed a fork");
      expect(rows()[0].textContent).toContain(NOT_SAVED);
      mocks.notebookSetTaskComment.mockResolvedValueOnce(
        makeTask({ id: "t1", comment: "Missed a fork" }),
      );
      await blur(field());
      await flush();
      expect(mocks.notebookSetTaskComment).toHaveBeenCalledWith("t1", "Missed a fork", {
        kind: "loaded",
        updatedAt: 0,
      });
      expect(field()).toBeNull();
      expect(store.get(coachTaskCommentEditsAtom)).toEqual({});
    });

    test("a save refused after leaving brings the text back and the next save replaces", async () => {
      const store = await render();
      await write("Mine");
      const answer = deferred<TrainingTask>();
      mocks.notebookSetTaskComment.mockReturnValueOnce(answer.promise);
      await blur(field());
      await leave();
      await render(store);
      // The save is still on its way.
      expect(field().disabled).toBe(true);
      expect(rows()[0].textContent).not.toContain(NOT_SAVED);
      await leave();
      const revision = store.get(coachNotebookRevisionAtom);
      await act(async () => answer.reject(new NotebookCommandError("conflict")));
      // A calendar opened since may have read the task before the Coach's change.
      expect(store.get(coachNotebookRevisionAtom)).toBe(revision + 1);
      stored.tasks[0] = makeTask({ id: "t1", comment: "Coach: slow down.", updatedAt: 5 });
      await render(store);
      expect(field().value).toBe("Mine");
      expect(field().disabled).toBe(false);
      expect(rows()[0].textContent).toContain("Coach.Notebook.Error.Conflict");
      mocks.notebookSetTaskComment.mockResolvedValueOnce(
        makeTask({ id: "t1", comment: "Mine", updatedAt: 6 }),
      );
      await blur(field());
      await flush();
      expect(mocks.notebookSetTaskComment).toHaveBeenLastCalledWith("t1", "Mine", {
        kind: "replace",
      });
      expect(field()).toBeNull();
    });

    test("a store that breaks after the day was left is handed on and the text stays", async () => {
      await render();
      await write("Mine");
      const answer = deferred<TrainingTask>();
      mocks.notebookSetTaskComment.mockReturnValueOnce(answer.promise);
      await blur(field());
      await click(byTestId("training-day-next"));
      await act(async () => answer.reject(new NotebookCommandError("damaged")));
      expect(onStoreFatal).toHaveBeenCalledWith("damaged");
      await click(byTestId("training-day-prev"));
      expect(field().value).toBe("Mine");
      expect(rows()[0].textContent).toContain("Coach.Notebook.Error.Damaged");
    });

    test("a save stored after leaving closes the field and has an open calendar read again", async () => {
      const store = await render();
      await write("Missed a fork");
      const answer = deferred<TrainingTask>();
      mocks.notebookSetTaskComment.mockReturnValueOnce(answer.promise);
      await blur(field());
      await leave();
      await render(store);
      const revision = store.get(coachNotebookRevisionAtom);
      await act(async () => answer.resolve(makeTask({ id: "t1", comment: "Missed a fork" })));
      expect(field()).toBeNull();
      expect(store.get(coachNotebookRevisionAtom)).toBe(revision + 1);
    });

    test("a field left without a change is closed on the return, also when the Coach wrote since", async () => {
      const store = await render();
      await click(rows()[1].querySelector('[data-testid="training-task-comment"]'));
      expect(field().value).toBe("Lucena twice");
      await leave();
      stored.tasks[1] = { ...stored.tasks[1], comment: "Coach: Lucena, then Philidor" };
      await render(store);
      expect(field()).toBeNull();
      expect(rows()[1].textContent).toContain("Coach: Lucena, then Philidor");
      expect(store.get(coachTaskCommentEditsAtom)).toEqual({});
    });

    test("text the store holds by the return is not shown as unsaved", async () => {
      const store = await render();
      await write("Missed a fork");
      await leave();
      stored.tasks[0] = makeTask({ id: "t1", comment: "Missed a fork", updatedAt: 5 });
      await render(store);
      expect(field()).toBeNull();
      expect(rows()[0].textContent).toContain("Missed a fork");
    });

    test("deleting the task drops its text, and a save on its way does not bring it back", async () => {
      const store = await render();
      await write("Mine");
      const answer = deferred<TrainingTask>();
      mocks.notebookSetTaskComment.mockReturnValueOnce(answer.promise);
      await blur(field());
      mocks.notebookDeleteTask.mockResolvedValueOnce(null);
      await click(rows()[0].querySelector('[data-testid="training-task-delete"]'));
      await click(byTestId("training-task-confirm-delete"));
      expect(store.get(coachTaskCommentEditsAtom)).toEqual({});
      await act(async () => answer.reject(new NotebookCommandError("notFound")));
      expect(store.get(coachTaskCommentEditsAtom)).toEqual({});
    });

    test("deleting this and the following repeats drops the text; a failed deletion keeps it", async () => {
      const store = await render();
      await click(rows()[1].querySelector('[data-testid="training-task-comment"]'));
      await type(field(), "Mine");
      // The dialog takes the focus, so the field saves; the answer never comes here.
      mocks.notebookSetTaskComment.mockReturnValueOnce(deferred<TrainingTask>().promise);
      mocks.notebookDeleteTask.mockRejectedValueOnce(new NotebookCommandError("storage"));
      await click(rows()[1].querySelector('[data-testid="training-task-delete"]'));
      await click(byTestId("training-task-confirm-delete-following"));
      expect(store.get(coachTaskCommentEditsAtom).t2?.text).toBe("Mine");
      mocks.notebookDeleteTask.mockResolvedValueOnce(null);
      await click(byTestId("training-task-confirm-delete-following"));
      expect(store.get(coachTaskCommentEditsAtom)).toEqual({});
    });

    test("a store that breaks after leaving the section is read again by the calendar opened since", async () => {
      const store = await render();
      await write("Mine");
      const answer = deferred<TrainingTask>();
      mocks.notebookSetTaskComment.mockReturnValueOnce(answer.promise);
      await blur(field());
      await leave();
      await render(store);
      const revision = store.get(coachNotebookRevisionAtom);
      await act(async () => answer.reject(new NotebookCommandError("damaged")));
      expect(store.get(coachNotebookRevisionAtom)).toBe(revision + 1);
    });

    test("a refusal stays named after the next save fails, and the opened text can still replace", async () => {
      const store = await render();
      const revision = store.get(coachNotebookRevisionAtom);
      await click(rows()[1].querySelector('[data-testid="training-task-comment"]'));
      await type(field(), "Mine");
      stored.tasks[1] = { ...stored.tasks[1], comment: "Coach: Philidor", updatedAt: 5 };
      mocks.notebookSetTaskComment
        .mockRejectedValueOnce(new NotebookCommandError("conflict"))
        .mockRejectedValueOnce(new NotebookCommandError("storage"))
        .mockRejectedValueOnce(new NotebookCommandError("cancelled"))
        .mockResolvedValueOnce(makeTask({ id: "t2", comment: "Lucena twice", updatedAt: 6 }));
      await blur(field());
      await flush();
      expect(rows()[1].textContent).toContain("Coach.Notebook.Error.Conflict");
      await blur(field());
      await flush();
      expect(rows()[1].textContent).toContain(
        "Coach.Notebook.Error.Conflict Coach.Notebook.Error.Storage",
      );
      await blur(field());
      await flush();
      expect(rows()[1].textContent).toContain("Coach.Notebook.Error.Conflict");
      expect(rows()[1].textContent).not.toContain("Coach.Notebook.Error.Cancelled");
      // The row was there for every answer, so nothing else had to read again.
      expect(store.get(coachNotebookRevisionAtom)).toBe(revision);

      await leave();
      await render(store);
      await type(field(), "Lucena twice");
      await blur(field());
      await flush();
      expect(mocks.notebookSetTaskComment).toHaveBeenLastCalledWith("t2", "Lucena twice", {
        kind: "replace",
      });
    });

    test("a save on its way is sent once and stays open on the return until it is answered", async () => {
      const store = await render();
      await write("Missed a fork");
      const answer = deferred<TrainingTask>();
      mocks.notebookSetTaskComment.mockReturnValueOnce(answer.promise);
      const input = field();
      await act(async () => {
        for (let n = 0; n < 2; n += 1) {
          input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
        }
      });
      expect(mocks.notebookSetTaskComment).toHaveBeenCalledTimes(1);
      await leave();
      // The store has the text already, only its answer is missing.
      stored.tasks[0] = makeTask({ id: "t1", comment: "Missed a fork", updatedAt: 5 });
      await render(store);
      expect(field().disabled).toBe(true);
      await act(async () => answer.resolve(stored.tasks[0]));
      expect(field()).toBeNull();
    });

    test("a discarded text opens again as a fresh field", async () => {
      const store = await render();
      await write("Mine");
      await leave();
      await render(store);
      expect(rows()[0].textContent).toContain(NOT_SAVED);
      await act(async () =>
        field().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
      );
      await click(rows()[0].querySelector('[data-testid="training-task-comment-open"]'));
      expect(field().value).toBe("");
      expect(rows()[0].textContent).not.toContain(NOT_SAVED);
      expect(document.activeElement).toBe(field());
    });

    test("the window keeps a bounded number of texts and drops the oldest", () => {
      const edit = (text: string): TaskCommentEdit => ({
        text,
        openedText: "",
        base: 0,
        conflict: false,
        error: null,
        saving: null,
      });
      let edits: TaskCommentEdits = {};
      for (let n = 0; n <= MAX_TASK_COMMENT_EDITS; n += 1) {
        edits = withTaskCommentEdit(edits, `task-${n}`, edit(`${n}`));
      }
      expect(Object.keys(edits)).toHaveLength(MAX_TASK_COMMENT_EDITS);
      expect(edits["task-0"]).toBeUndefined();
      // Text still being written is not the oldest.
      edits = withTaskCommentEdit(edits, "task-1", edit("typed"));
      edits = withTaskCommentEdit(edits, "one more", edit(""));
      expect(edits["task-1"]?.text).toBe("typed");
      expect(edits["task-2"]).toBeUndefined();
      expect(edits[`task-${MAX_TASK_COMMENT_EDITS}`]?.text).toBe(`${MAX_TASK_COMMENT_EDITS}`);
    });
  });

  test("Enter adds a task once, and a failed add keeps the title", async () => {
    await render();
    const input = container.querySelector<HTMLInputElement>(
      '[data-testid="training-day-add-input"]',
    )!;
    const pending = deferred<TrainingTask[]>();
    mocks.notebookCreateTasks.mockReturnValueOnce(pending.promise);
    await act(async () => setInputValue(input, "  Play through a classic  "));
    const enter = () =>
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await act(async () => enter());
    await act(async () => enter());
    expect(mocks.notebookCreateTasks).toHaveBeenCalledTimes(1);
    expect(mocks.notebookCreateTasks).toHaveBeenCalledWith({
      date: TODAY,
      title: "Play through a classic",
      minutes: null,
      areaId: null,
      materialId: null,
      repeat: null,
    });
    await act(async () => pending.resolve([makeTask({ id: "t3" })]));
    await flush();
    expect(input.value).toBe("");
    expect(onChanged).toHaveBeenCalled();

    mocks.notebookCreateTasks.mockRejectedValueOnce(new NotebookCommandError("full"));
    await act(async () => setInputValue(input, "One too many"));
    await act(async () => enter());
    await flush();
    expect(input.value).toBe("One too many");
    expect(container.textContent).toContain("Coach.Training.Error.TasksFull");
  });

  test("Add to Google Calendar opens Google's add-event page; a failure says so", async () => {
    await render();
    const google = container.querySelector<HTMLButtonElement>(
      '[data-testid="training-event-google"]',
    )!;
    await act(async () => google.click());
    const url = new URL(mocks.openExternalUrl.mock.calls[0][0] as string);
    expect(url.origin + url.pathname).toBe("https://calendar.google.com/calendar/render");
    expect(url.searchParams.get("text")).toBe("Club night");
    expect(url.searchParams.get("recur")).toBe("RRULE:FREQ=WEEKLY");
    await flush();
    expect(mocks.notificationsShow).not.toHaveBeenCalled();

    mocks.openExternalUrl.mockRejectedValueOnce(new Error("no browser"));
    await act(async () => google.click());
    await flush();
    expect(mocks.notificationsShow).toHaveBeenCalledWith(
      expect.objectContaining({ color: "danger" }),
    );
  });

  test("the month grid shows the dates; a click selects the day on top", async () => {
    const store = createStore();
    store.set(coachTrainingPeriodKindAtom, "month");
    await render(store);
    const cells = container.querySelectorAll('[data-testid="training-month-day"]');
    expect(cells.length).toBe(35);
    const club = container.querySelector(
      '[data-testid="training-month-day"][data-day="2026-12-16"]',
    );
    expect(club?.textContent).toContain("Club night");
    const mark = container.querySelector(
      `[data-testid="training-month-day"][data-day="${TODAY}"] [data-testid="training-period-task-mark"]`,
    );
    expect(mark?.textContent).toBe("0/2");

    await act(async () => (club as HTMLButtonElement).click());
    await flush();
    expect(byTestId("training-event-line")?.textContent).toContain("Club night");
    expect(club?.getAttribute("data-selected")).toBe("true");
  });

  test("deleting a repeated task offers this day or this and the following days", async () => {
    await render();
    mocks.notebookDeleteTask.mockResolvedValue(null);
    const del = rows()[1].querySelector<HTMLButtonElement>('[data-testid="training-task-delete"]')!;
    await act(async () => del.click());
    const following = document.querySelector<HTMLButtonElement>(
      '[data-testid="training-task-confirm-delete-following"]',
    )!;
    expect(following).not.toBeNull();
    await act(async () => following.click());
    await flush();
    expect(mocks.notebookDeleteTask).toHaveBeenCalledWith("t2", "thisAndLater");
    expect(onChanged).toHaveBeenCalled();

    const single = rows()[0].querySelector<HTMLButtonElement>(
      '[data-testid="training-task-delete"]',
    )!;
    await act(async () => single.click());
    expect(
      document.querySelector('[data-testid="training-task-confirm-delete-following"]'),
    ).toBeNull();
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('[data-testid="training-task-confirm-delete"]')!
        .click(),
    );
    await flush();
    expect(mocks.notebookDeleteTask).toHaveBeenLastCalledWith("t1", "one");
  });
  test("More opens the full dialog with the typed title and adds a weekly series", async () => {
    await render();
    await type(inputOf("training-day-add-input"), "Rook endings");
    await click(byTestId("training-day-add-more"));
    expect(inputOf("training-task-title-input").value).toBe("Rook endings");
    await click(inputOf("training-task-repeat-switch"));
    const chips = document.querySelectorAll<HTMLInputElement>(
      '[data-testid="training-task-weekdays"] input',
    );
    expect(chips).toHaveLength(7);
    expect(chips[2].checked).toBe(true); // the day's own weekday, a Wednesday
    await click(chips[0]);
    // Four weeks from the day, the day included.
    expect(inputOf("training-task-until-input").value).toBe("2027-01-05");
    await type(inputOf("training-task-minutes-input"), "20");
    mocks.notebookCreateTasks.mockResolvedValueOnce([makeTask({ id: "t9" })]);
    await click(byTestId("training-task-save-button"));
    expect(mocks.notebookCreateTasks).toHaveBeenCalledWith({
      date: TODAY,
      title: "Rook endings",
      minutes: 20,
      areaId: null,
      materialId: null,
      activity: null,
      games: null,
      repeat: { weekdays: [1, 3], until: "2027-01-05" },
    });
    expect(onChanged).toHaveBeenCalled();
    expect(byTestId("training-task-dialog")).toBeNull();
  });

  test("the task dialog checks its fields, shows a store error and hands a broken store on", async () => {
    await render();
    await click(byTestId("training-day-add-more"));
    await click(byTestId("training-task-save-button"));
    expect(inputOf("training-task-title-input").getAttribute("aria-invalid")).toBe("true");
    await type(inputOf("training-task-title-input"), "Tactics");
    await type(inputOf("training-task-minutes-input"), "abc");
    await click(byTestId("training-task-save-button"));
    expect(inputOf("training-task-minutes-input").getAttribute("aria-invalid")).toBe("true");
    expect(mocks.notebookCreateTasks).not.toHaveBeenCalled();

    await type(inputOf("training-task-minutes-input"), "");
    mocks.notebookCreateTasks.mockRejectedValueOnce(new NotebookCommandError("full"));
    await click(byTestId("training-task-save-button"));
    expect(byTestId("training-task-dialog-error")?.textContent).toContain(
      "Coach.Training.Error.TasksFull",
    );
    expect(byTestId("training-task-dialog")).not.toBeNull();

    mocks.notebookCreateTasks.mockRejectedValueOnce(new NotebookCommandError("damaged"));
    await click(byTestId("training-task-save-button"));
    expect(onStoreFatal).toHaveBeenCalledWith("damaged");
    expect(byTestId("training-task-dialog")).toBeNull();
  });

  test("editing a task writes the changed task and offers no repeat", async () => {
    // #21: the edit keeps the trainer the task names.
    stored.tasks[0] = makeTask({ id: "t1", activity: "chessriddle" });
    await render();
    await click(rows()[0].querySelector('[data-testid="training-task-edit"]'));
    expect(inputOf("training-task-title-input").value).toBe("Tactics set A");
    expect(inputOf("training-task-minutes-input").value).toBe("30");
    expect(byTestId("training-task-repeat-switch")).toBeNull();
    await type(inputOf("training-task-minutes-input"), "45");
    mocks.notebookUpdateTask.mockResolvedValueOnce(makeTask({ id: "t1", minutes: 45 }));
    await click(byTestId("training-task-save-button"));
    expect(mocks.notebookUpdateTask).toHaveBeenCalledWith(
      {
        id: "t1",
        date: TODAY,
        title: "Tactics set A",
        minutes: 45,
        areaId: null,
        materialId: null,
        activity: "chessriddle",
        games: null,
      },
      { kind: "loaded", updatedAt: 0 },
    );
    expect(mocks.notebookCreateTasks).not.toHaveBeenCalled();
  });

  /** Opens a Select by its test id and picks the option whose text is `label`. */
  async function choose(testId: string, label: string) {
    const restore = stubScrollIntoView();
    try {
      await click(inputOf(testId));
      const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (node) => node.textContent === label,
      );
      await click(option);
    } finally {
      restore();
    }
  }

  test("a task's trainer is chosen in the dialog and cleared on edit (#21)", async () => {
    await render();
    await type(inputOf("training-day-add-input"), "Endgame drill");
    await click(byTestId("training-day-add-more"));
    await choose("training-task-activity-select", "Coach.Training.Activity.Endgames");
    mocks.notebookCreateTasks.mockResolvedValueOnce([makeTask({ id: "t9" })]);
    await click(byTestId("training-task-save-button"));
    expect(mocks.notebookCreateTasks).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Endgame drill", activity: "endgames" }),
    );

    stored.tasks[0] = makeTask({ id: "t1", activity: "chessriddle" });
    await render(createStore(), null, 1);
    await click(rows()[0].querySelector('[data-testid="training-task-edit"]'));
    expect(inputOf("training-task-activity-select").value).toBe(
      "Coach.Training.Activity.Chessriddle",
    );
    const clear = byTestId("training-task-dialog")!.querySelector<HTMLButtonElement>(
      '[data-testid="training-task-activity-select"] ~ * button, .mantine-InputClearButton-root, button[aria-label][class*="CloseButton"]',
    );
    await click(clear);
    mocks.notebookUpdateTask.mockResolvedValueOnce(makeTask({ id: "t1" }));
    await click(byTestId("training-task-save-button"));
    expect(mocks.notebookUpdateTask).toHaveBeenCalledWith(
      expect.objectContaining({ id: "t1", activity: null }),
      { kind: "loaded", updatedAt: 0 },
    );
  });

  test("a task for online games takes a number of games, which goes with the activity", async () => {
    await render();
    await type(inputOf("training-day-add-input"), "Play one rapid game");
    await click(byTestId("training-day-add-more"));
    expect(byTestId("training-task-games-input")).toBeNull();
    await choose("training-task-activity-select", "Coach.Training.Activity.OnlineGames");
    for (const wrong of ["0", "two"]) {
      await type(inputOf("training-task-games-input"), wrong);
      await click(byTestId("training-task-save-button"));
      expect(mocks.notebookCreateTasks).not.toHaveBeenCalled();
      expect(byTestId("training-task-dialog")!.textContent).toContain(
        "Coach.Training.Task.Validation.GamesOutOfRange",
      );
    }
    await type(inputOf("training-task-games-input"), "1");
    mocks.notebookCreateTasks.mockResolvedValueOnce([makeTask({ id: "t9" })]);
    await click(byTestId("training-task-save-button"));
    expect(mocks.notebookCreateTasks).toHaveBeenCalledWith(
      expect.objectContaining({ activity: "onlineGames", games: 1 }),
    );

    stored.tasks[0] = makeTask({ id: "t1", activity: "onlineGames", games: 2, minutes: 45 });
    await render(createStore(), null, 1);
    await click(rows()[0].querySelector('[data-testid="training-task-edit"]'));
    expect(inputOf("training-task-games-input").value).toBe("2");
    await choose("training-task-activity-select", "Coach.Training.Activity.GameAnalysis");
    mocks.notebookUpdateTask.mockResolvedValueOnce(makeTask({ id: "t1" }));
    await click(byTestId("training-task-save-button"));
    expect(mocks.notebookUpdateTask).toHaveBeenCalledWith(
      expect.objectContaining({ id: "t1", activity: "gameAnalysis", games: null }),
      { kind: "loaded", updatedAt: 0 },
    );
  });

  test("a task for a number of games shows the games played, not a share of its minutes", async () => {
    stored.tasks = [
      makeTask({
        id: "t1",
        activity: "onlineGames",
        games: 1,
        loggedGames: 1,
        minutes: 45,
        loggedMinutes: 4,
        done: true,
      }),
      makeTask({ id: "t2", activity: "onlineGames", games: 2, minutes: 90 }),
    ];
    await render();
    const progress = rows().map(
      (row) => row.querySelector('[data-testid="training-task-progress"]')?.textContent,
    );
    expect(progress[0]).toContain("Coach.Training.Task.GamesProgress");
    expect(progress[0]).toContain("Coach.Training.Task.Logged");
    expect(progress[0]).not.toContain("Coach.Training.Task.Progress");
    expect(progress[1]).toContain("Coach.Training.Task.GamesProgress");
  });

  test("today's card lists what is due and starts each trainer; a task shows its logged minutes (#21)", async () => {
    mocks.due = {
      rows: [],
      total: 7,
      incomplete: false,
      discoveryPending: false,
      decks: new Map(),
    };
    mocks.notebookLessonTrainingItems.mockResolvedValue({ items: [{}, {}], groups: [] });
    stored.tasks = [
      makeTask({ id: "t1", activity: "endgames", minutes: 20, loggedMinutes: 8 }),
      makeTask({ id: "t2", title: "Done drill", activity: "coordinates", done: true }),
      makeTask({ id: "t3", title: "Read a chapter" }),
    ];
    const store = await render();
    expect(byTestId("training-today-due")).toBeTruthy();
    expect(byTestId("training-today-repertoire")).toBeTruthy();
    expect(byTestId("training-today-lessons")?.textContent).toContain(
      "Coach.Training.Today.Lessons",
    );

    expect(rows()[0].textContent).toContain("Coach.Training.Activity.Endgames");
    expect(rows()[0].textContent).toContain("Coach.Training.Task.Progress");
    // A done task and a task without a trainer offer no Start.
    expect(rows()[1].querySelector('[data-testid="training-task-start"]')).toBeNull();
    expect(rows()[2].querySelector('[data-testid="training-task-start"]')).toBeNull();

    await click(rows()[0].querySelector('[data-testid="training-task-start"]'));
    expect(mocks.openTrainer).toHaveBeenLastCalledWith(store, "endgames");
    expect(mocks.navigate).toHaveBeenLastCalledWith({ to: "/" });

    // The row counts every group's lessons, so its Start trains every group.
    store.set(
      tabsAtom,
      ["tab-1", "tab-2"].map((value) => ({
        value,
        name: "Lessons",
        type: "puzzles" as const,
        puzzleSource: "lessons" as const,
        lessonGroup: "Endgames",
        gameOrigin: { kind: "none" as const },
      })),
    );
    await click(byTestId("training-today-lessons-start"));
    expect(mocks.openTrainer).toHaveBeenLastCalledWith(store, "lessons");
    expect(store.get(tabsAtom).map((tab) => tab.lessonGroup)).toEqual([null, "Endgames"]);

    mocks.openTrainer.mockResolvedValueOnce({ kind: "refused" });
    mocks.navigate.mockClear();
    await click(rows()[0].querySelector('[data-testid="training-task-start"]'));
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.notificationsShow).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Coach.Training.Today.StartFailed" }),
    );

    // Another day shows neither the due block nor a Start.
    await click(byTestId("training-day-next"));
    expect(byTestId("training-today-due")).toBeNull();
    expect(document.querySelector('[data-testid="training-task-start"]')).toBeNull();

    // Coming back, what is due is there at once: it stayed read.
    await click(byTestId("training-day-prev"));
    expect(byTestId("training-today-due")).not.toBeNull();
    expect(mocks.notebookLessonTrainingItems).toHaveBeenCalledTimes(1);
  });

  test("today's lessons row follows the notebook and the clock", async () => {
    const store = await render();
    expect(byTestId("training-today-lessons")).toBeNull();
    // The Coach added a lesson that is due in a moment.
    mocks.notebookLessonTrainingItems.mockResolvedValue({
      items: [{ review: { due: Date.now() + 300 } }],
      groups: [],
    });
    await act(async () => store.set(coachNotebookRevisionAtom, (n) => n + 1));
    expect(mocks.notebookLessonTrainingItems).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(byTestId("training-today-lessons")).not.toBeNull());
    expect(mocks.notebookLessonTrainingItems).toHaveBeenCalledTimes(2);
  });

  test("nothing due leaves the block out; a failed lessons read says so and offers Try again (#21)", async () => {
    await render();
    expect(byTestId("training-today-due")).toBeNull();
    await act(async () => root.unmount());
    root = createRoot(container);

    mocks.notebookLessonTrainingItems.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await render();
    expect(byTestId("training-today-lessons-error")?.textContent).toContain(
      "Coach.Training.Today.LessonsFailed",
    );
    const retry = [...byTestId("training-today-lessons")!.querySelectorAll("button")].find(
      (button) => button.textContent === "Common.Retry",
    );
    mocks.notebookLessonTrainingItems.mockResolvedValueOnce({ items: [{}], groups: [] });
    await click(retry);
    expect(byTestId("training-today-lessons-error")).toBeNull();
    expect(byTestId("training-today-lessons")?.textContent).toContain(
      "Coach.Training.Today.Lessons",
    );

    mocks.notebookLessonTrainingItems.mockRejectedValueOnce(new NotebookCommandError("damaged"));
    await act(async () => root.unmount());
    root = createRoot(container);
    await render();
    expect(onStoreFatal).toHaveBeenCalledWith("damaged");
  });

  test("a Start whose boards cannot be shown takes the tab back and says so (#21)", async () => {
    stored.tasks = [makeTask({ id: "t1", activity: "endgames" })];
    const store = await render();
    mocks.navigate.mockRejectedValueOnce(new Error("navigation failed"));
    await click(rows()[0].querySelector('[data-testid="training-task-start"]'));
    expect(mocks.openTrainer).toHaveBeenLastCalledWith(store, "endgames");
    // The tab the Start opened is taken back, and the tab active before it shown again.
    expect(mocks.takeBackTrainerOpen).toHaveBeenCalledWith(
      store,
      { kind: "shown", tabId: "tab-1", reused: false },
      store.get(activeTabAtom),
      "Tab.NewTab",
    );
    expect(mocks.notificationsShow).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Coach.Training.Today.StartFailed" }),
    );
  });

  test("a task without planned minutes shows the minutes logged toward it (#21)", async () => {
    stored.tasks = [
      makeTask({ id: "t1", minutes: null, activity: "coordinates", loggedMinutes: 12 }),
    ];
    await render();
    expect(rows()[0].textContent).toContain("Coach.Training.Task.Logged");
    expect(rows()[0].textContent).not.toContain("Coach.Training.Task.Progress");
  });

  test("a Library that could not be read shows the repertoire row as incomplete, never as nothing due (#21)", async () => {
    mocks.library = { ...mocks.library, listingError: new Error("unreadable") };
    await render();
    const row = byTestId("training-today-repertoire");
    expect(row?.textContent).toContain("Home.DuePractice.Incomplete");
    expect(byTestId("training-today-repertoire-start")).toBeNull();
  });

  test("while the decks are still read, no repertoire row shows (#21)", async () => {
    mocks.due = { rows: [], total: 0, incomplete: true, discoveryPending: true, decks: new Map() };
    await render();
    expect(byTestId("training-today-repertoire")).toBeNull();
  });

  test("a lessons Retry keeps the failure on screen until the next answer (#21)", async () => {
    mocks.notebookLessonTrainingItems.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await render();
    const pending = deferred<{ items: unknown[]; groups: string[] }>();
    mocks.notebookLessonTrainingItems.mockReturnValueOnce(pending.promise);
    const retry = [...byTestId("training-today-lessons")!.querySelectorAll("button")].find(
      (button) => button.textContent === "Common.Retry",
    );
    await click(retry);
    expect(byTestId("training-today-lessons-error")).toBeTruthy();
    await act(async () => pending.resolve({ items: [{}], groups: [] }));
    await flush();
    expect(byTestId("training-today-lessons-error")).toBeNull();
  });

  test("the switch names a failed read, clears it on the next read, and a reload never strands a save (#21)", async () => {
    mocks.notebookGetAutoLog.mockRejectedValueOnce(new NotebookCommandError("storage"));
    const store = await render();
    expect(byTestId("training-auto-log-error")?.textContent).toBe("Coach.Notebook.Error.Storage");
    expect(inputOf("training-auto-log-switch").disabled).toBe(true);
    await render(store, null, 1);
    expect(byTestId("training-auto-log-error")).toBeNull();
    expect(inputOf("training-auto-log-switch").checked).toBe(true);

    const save = deferred<AutoLogSettings>();
    mocks.notebookSetAutoLog.mockReturnValueOnce(save.promise);
    await click(inputOf("training-auto-log-switch"));
    expect(inputOf("training-auto-log-switch").disabled).toBe(true);
    // A reload lands while the save is out; the save's answer still ends the wait.
    await render(store, null, 2);
    await act(async () => save.resolve({ on: false, fastGames: false }));
    await flush();
    expect(inputOf("training-auto-log-switch").disabled).toBe(false);
  });

  test("the automatic log switch reads, saves, puts back a failed change and hands a broken store on (#21)", async () => {
    const store = await render();
    const toggle = () => inputOf("training-auto-log-switch");
    expect(toggle().checked).toBe(true);
    await click(toggle());
    expect(mocks.notebookSetAutoLog).toHaveBeenLastCalledWith({ on: false, fastGames: false });
    expect(toggle().checked).toBe(false);
    expect(byTestId("training-auto-log-fast-games")).toBeNull();
    await click(toggle());
    await click(inputOf("training-auto-log-fast-games"));
    expect(mocks.notebookSetAutoLog).toHaveBeenLastCalledWith({ on: true, fastGames: true });
    await click(inputOf("training-auto-log-fast-games"));
    await click(toggle());

    mocks.notebookSetAutoLog.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await click(toggle());
    expect(toggle().checked).toBe(false);
    expect(byTestId("training-auto-log-error")?.textContent).toBe("Coach.Training.AutoLog.Failed");

    // A reload that started while a failing save was out keeps the save's message.
    const failing = deferred<AutoLogSettings>();
    const reading = deferred<AutoLogSettings>();
    mocks.notebookSetAutoLog.mockReturnValueOnce(failing.promise);
    mocks.notebookGetAutoLog.mockReturnValueOnce(reading.promise);
    await click(toggle());
    await render(store, null, 3);
    await act(async () => failing.reject(new NotebookCommandError("storage")));
    await flush();
    await act(async () => reading.resolve({ on: false, fastGames: false }));
    await flush();
    expect(toggle().checked).toBe(false);
    expect(byTestId("training-auto-log-error")?.textContent).toBe("Coach.Training.AutoLog.Failed");

    // A later save that works clears the message.
    await click(toggle());
    expect(toggle().checked).toBe(true);
    expect(byTestId("training-auto-log-error")).toBeNull();

    mocks.notebookSetAutoLog.mockRejectedValueOnce(new NotebookCommandError("damaged"));
    await click(toggle());
    expect(onStoreFatal).toHaveBeenCalledWith("damaged");
  });

  test("the task dialog offers Try again when its areas and materials do not load", async () => {
    await render();
    mocks.notebookListMaterials.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await click(byTestId("training-day-add-more"));
    expect(byTestId("training-task-save-button")).toBeNull();
    const retry = [...byTestId("training-task-dialog")!.querySelectorAll("button")].find(
      (button) => button.textContent === "Common.Retry",
    );
    await click(retry);
    expect(mocks.notebookListMaterials).toHaveBeenCalledTimes(2);
    expect(byTestId("training-task-save-button")).not.toBeNull();
  });

  test("a date of several days is saved without times or a weekly repeat", async () => {
    await render();
    await click(byTestId("training-day-add-event"));
    await type(inputOf("training-event-title-input"), "Hamburg Open");
    await type(inputOf("training-event-start-time"), "10:00");
    await type(inputOf("training-event-end-input"), "2026-12-12");
    expect(byTestId("training-event-start-time")).toBeNull();
    expect(byTestId("training-event-repeat-switch")).toBeNull();
    mocks.notebookCreateEvent.mockResolvedValueOnce(makeEvent({ id: "open" }));
    await click(byTestId("training-event-save-button"));
    expect(mocks.notebookCreateEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Hamburg Open",
        startDate: TODAY,
        endDate: "2026-12-12",
        startTime: null,
        endTime: null,
        repeatWeekly: false,
        repeatUntil: null,
        skippedDays: [],
      }),
    );
    expect(onChanged).toHaveBeenCalled();
  });

  test("typing into From moves To only once From is a real date", async () => {
    await render();
    await click(byTestId("training-day-add-event"));
    await type(inputOf("training-event-start-input"), "2026-12-1");
    expect(inputOf("training-event-end-input").value).toBe(TODAY);
    await type(inputOf("training-event-start-input"), "2026-12-15");
    expect(inputOf("training-event-end-input").value).toBe("2026-12-15");
    // An earlier day typed one character at a time still moves a one-day date's end.
    await type(inputOf("training-event-start-input"), "2026-12-0");
    await type(inputOf("training-event-start-input"), "2026-12-05");
    expect(inputOf("training-event-end-input").value).toBe("2026-12-05");
    // A date of several days keeps its end until "From" passes it.
    // (Checked in what is saved: To's picker stays open after typing, which keeps its text.)
    await type(inputOf("training-event-title-input"), "Open");
    await type(inputOf("training-event-end-input"), "2026-12-12");
    await type(inputOf("training-event-start-input"), "2026-12-10");
    mocks.notebookCreateEvent.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await click(byTestId("training-event-save-button"));
    expect(mocks.notebookCreateEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({ startDate: "2026-12-10", endDate: "2026-12-12" }),
    );
    await type(inputOf("training-event-start-input"), "2026-12-14");
    mocks.notebookCreateEvent.mockResolvedValueOnce(makeEvent({ id: "open" }));
    await click(byTestId("training-event-save-button"));
    expect(mocks.notebookCreateEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({ startDate: "2026-12-14", endDate: "2026-12-14" }),
    );
  });

  test("a weekly club evening with its end time and last day; a full store, a cancel and a broken store", async () => {
    await render();
    await click(byTestId("training-day-add-event"));
    await click(document.querySelector('[data-testid="training-event-kind"] input[value="club"]'));
    await type(inputOf("training-event-title-input"), "Club evening");
    await type(inputOf("training-event-start-time"), "19:00");
    await type(inputOf("training-event-end-time"), "21:30");
    await click(inputOf("training-event-repeat-switch"));
    await type(inputOf("training-event-until-input"), "2027-02-24");

    mocks.notebookCreateEvent.mockRejectedValueOnce(new NotebookCommandError("full"));
    await click(byTestId("training-event-save-button"));
    expect(byTestId("training-event-dialog-error")?.textContent).toContain(
      "Coach.Training.Error.EventsFull",
    );

    mocks.notebookCreateEvent.mockRejectedValueOnce(new NotebookCommandError("cancelled"));
    await click(byTestId("training-event-save-button"));
    expect(byTestId("training-event-dialog-error")).toBeNull();
    expect(byTestId("training-event-dialog")).not.toBeNull();

    mocks.notebookCreateEvent.mockResolvedValueOnce(makeEvent({ id: "club2" }));
    await click(byTestId("training-event-save-button"));
    expect(mocks.notebookCreateEvent).toHaveBeenLastCalledWith({
      kind: "club",
      title: "Club evening",
      startDate: TODAY,
      endDate: TODAY,
      startTime: "19:00",
      endTime: "21:30",
      location: "",
      note: "",
      repeatWeekly: true,
      repeatUntil: "2027-02-24",
      skippedDays: [],
    });
    expect(byTestId("training-event-dialog")).toBeNull();

    await click(byTestId("training-day-add-event"));
    await type(inputOf("training-event-title-input"), "Open");
    mocks.notebookCreateEvent.mockRejectedValueOnce(new NotebookCommandError("damaged"));
    await click(byTestId("training-event-save-button"));
    expect(onStoreFatal).toHaveBeenCalledWith("damaged");
    expect(byTestId("training-event-dialog")).toBeNull();
  });

  test("a date typed one key at a time keeps every key and is saved", async () => {
    await render();
    await click(byTestId("training-day-add-event"));
    await type(inputOf("training-event-title-input"), "Open");
    // Select all, then type key by key, as a keyboard does: partial text is no date yet.
    const end = inputOf("training-event-end-input");
    let typed = "";
    for (const key of "2026-12-12") {
      typed += key;
      await type(end, typed);
      expect(inputOf("training-event-end-input").value).toBe(typed);
    }
    mocks.notebookCreateEvent.mockResolvedValueOnce(makeEvent({ id: "open" }));
    await click(byTestId("training-event-save-button"));
    expect(mocks.notebookCreateEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({ startDate: TODAY, endDate: "2026-12-12" }),
    );
  });

  test("a time that is not hh:mm is named and nothing is saved", async () => {
    await render();
    await click(byTestId("training-day-add-event"));
    await type(inputOf("training-event-title-input"), "Club");
    await type(inputOf("training-event-start-time"), "7:00");
    await click(byTestId("training-event-save-button"));
    expect(mocks.notebookCreateEvent).not.toHaveBeenCalled();
    expect(byTestId("training-event-dialog")?.textContent).toContain(
      "Coach.Training.Event.Validation.TimeInvalid",
    );
  });

  test("editing a weekly date updates it, and deleting it asks about every week", async () => {
    await render();
    await click(byTestId("training-event-edit"));
    expect(inputOf("training-event-title-input").value).toBe("Club night");
    expect(inputOf("training-event-repeat-switch").checked).toBe(true);
    await type(inputOf("training-event-title-input"), "Club evening");
    mocks.notebookUpdateEvent.mockResolvedValueOnce(makeEvent({ title: "Club evening" }));
    await click(byTestId("training-event-save-button"));
    expect(mocks.notebookUpdateEvent).toHaveBeenCalledWith(
      "club",
      expect.objectContaining({
        title: "Club evening",
        startDate: "2026-12-02",
        startTime: "19:30",
        repeatWeekly: true,
      }),
      { kind: "loaded", updatedAt: 0 },
    );

    await click(byTestId("training-event-edit"));
    await click(byTestId("training-event-delete"));
    expect(document.body.textContent).toContain("Coach.Training.Event.DeleteRepeatConfirm");
    mocks.notebookDeleteEvent.mockResolvedValueOnce(null);
    await click(byTestId("training-event-confirm-delete"));
    expect(mocks.notebookDeleteEvent).toHaveBeenCalledWith("club");
    expect(mocks.notebookSkipEventDay).not.toHaveBeenCalled();
  });

  test("Google is said to get the weeks left out here too", async () => {
    stored.events = [makeEvent({ skippedDays: ["2026-12-16"] })];
    await render();
    await click(byTestId("training-event-google"));
    expect(mocks.notificationsShow).toHaveBeenCalledWith({
      message: "Coach.Training.Event.GoogleEveryWeek",
    });
  });

  test("only the week a weekly date was opened on is left out", async () => {
    stored.events = [makeEvent({ startDate: addCalendarDays(TODAY, -14) })];
    await render();
    await click(byTestId("training-event-edit"));
    await click(byTestId("training-event-delete"));
    expect(byTestId("training-event-confirm-skip-week")?.textContent).toBe(
      "Coach.Training.Event.DeleteOnlyThisWeek",
    );
    expect(byTestId("training-event-confirm-delete")?.textContent).toBe(
      "Coach.Training.Event.DeleteAllWeeks",
    );
    mocks.notebookSkipEventDay.mockResolvedValueOnce(null);
    await click(byTestId("training-event-confirm-skip-week"));
    expect(mocks.notebookSkipEventDay).toHaveBeenCalledWith("club", TODAY);
    expect(mocks.notebookDeleteEvent).not.toHaveBeenCalled();
    expect(byTestId("training-event-delete-dialog")).toBeNull();
  });

  test("a date without a repeat has no choice of weeks", async () => {
    stored.events = [makeEvent({ startDate: TODAY, endDate: TODAY, repeatWeekly: false })];
    await render();
    await click(byTestId("training-event-edit"));
    expect(byTestId("training-event-skipped-weeks")).toBeNull();
    await click(byTestId("training-event-delete"));
    expect(byTestId("training-event-confirm-skip-week")).toBeNull();
    expect(byTestId("training-event-confirm-delete")?.textContent).toBe("Common.Delete");
  });

  test("a last day that leaves only left-out weeks is named at its field", async () => {
    const [first, second] = [addCalendarDays(TODAY, -14), addCalendarDays(TODAY, -7)];
    stored.events = [makeEvent({ startDate: first, endDate: first, skippedDays: [first, second] })];
    await render();
    await click(byTestId("training-event-edit"));
    await type(inputOf("training-event-until-input"), second);
    await click(byTestId("training-event-save-button"));
    expect(byTestId("training-event-dialog")?.textContent).toContain(
      "Coach.Training.Event.Validation.NoWeekLeft",
    );
    expect(mocks.notebookUpdateEvent).not.toHaveBeenCalled();
  });

  test("the dialog lists the weeks left out, and removing one puts it back on save", async () => {
    const next = addCalendarDays(TODAY, 7);
    const later = addCalendarDays(TODAY, 14);
    const event = makeEvent({ startDate: TODAY, endDate: TODAY, skippedDays: [next, later] });
    stored.events = [event];
    await render();
    await click(byTestId("training-event-edit"));
    expect(byTestId("training-event-google-note")?.textContent).toContain(
      "Coach.Training.Event.GoogleEveryWeek",
    );
    const restore = byTestId("training-event-skipped-weeks")?.querySelectorAll("button") ?? [];
    expect(restore).toHaveLength(2);
    expect(restore[0].getAttribute("aria-hidden")).toBe("false");
    expect(restore[0].tabIndex).toBe(0);
    expect(restore[0].getAttribute("aria-label")).toContain("Coach.Training.Event.RestoreWeek");
    await click(restore[0]);
    mocks.notebookUpdateEvent.mockResolvedValueOnce(event);
    await click(byTestId("training-event-save-button"));
    expect(mocks.notebookUpdateEvent).toHaveBeenCalledWith(
      "club",
      expect.objectContaining({ repeatWeekly: true, skippedDays: [later] }),
      { kind: "loaded", updatedAt: 0 },
    );
  });

  test("Export .ics: a cancelled save is silent, a failure is shown, a broken store handed on", async () => {
    const store = createStore();
    store.set(coachTrainingPeriodKindAtom, "month");
    await render(store);
    mocks.notebookExportCalendar.mockResolvedValueOnce(null);
    await click(byTestId("training-calendar-export"));
    expect(mocks.notebookExportCalendar).toHaveBeenCalledTimes(1);

    mocks.notebookExportCalendar.mockRejectedValueOnce(new NotebookCommandError("cancelled"));
    await click(byTestId("training-calendar-export"));
    expect(mocks.notificationsShow).not.toHaveBeenCalled();

    mocks.notebookExportCalendar.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await click(byTestId("training-calendar-export"));
    expect(mocks.notificationsShow).toHaveBeenCalledWith(
      expect.objectContaining({ color: "danger" }),
    );

    mocks.notebookExportCalendar.mockRejectedValueOnce(new NotebookCommandError("unavailable"));
    await click(byTestId("training-calendar-export"));
    expect(onStoreFatal).toHaveBeenCalledWith("unavailable");
  });

  test("a failed day read offers Try again; a broken store is handed on", async () => {
    let failure: "storage" | "damaged" | null = "storage";
    mocks.notebookListCalendar.mockImplementation(async ({ startDate, endDate }) => {
      if (failure) throw new NotebookCommandError(failure);
      return rangeOf(startDate, endDate);
    });
    const store = await render();
    expect(byTestId("training-day-error")).not.toBeNull();
    expect(rows()).toHaveLength(0);
    failure = null;
    await click(byTestId("training-day-error")!.querySelector("button"));
    expect(byTestId("training-day-error")).toBeNull();
    expect(rows()).toHaveLength(2);

    failure = "damaged";
    await select(store, FAR_DAY);
    expect(onStoreFatal).toHaveBeenCalledWith("damaged");
  });

  test("a cancelled day read shows no error and hands nothing on", async () => {
    mocks.notebookListCalendar.mockRejectedValue(new NotebookCommandError("cancelled"));
    await render();
    expect(byTestId("training-day-error")).toBeNull();
    expect(onStoreFatal).not.toHaveBeenCalled();
  });

  test("when a later tick fails, the earlier stored tick is what the day and its views show", async () => {
    await render();
    const first = deferred<TrainingTask>();
    mocks.notebookSetTaskDone.mockReturnValueOnce(first.promise);
    mocks.notebookSetTaskDone.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await act(async () => tick(rows()[0]).click());
    await act(async () => tick(rows()[0]).click());
    await act(async () => first.resolve(makeTask({ id: "t1", done: true })));
    await flush();
    expect(mocks.notebookSetTaskDone).toHaveBeenCalledTimes(2);
    expect(tick(rows()[0]).checked).toBe(true);
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(mocks.notificationsShow).toHaveBeenCalledWith(
      expect.objectContaining({ color: "danger" }),
    );
  });

  test("a tick still reaches the views when its row is gone before the store answers", async () => {
    await render();
    const first = deferred<TrainingTask>();
    const second = deferred<TrainingTask>();
    mocks.notebookSetTaskDone.mockReturnValueOnce(first.promise);
    mocks.notebookSetTaskDone.mockReturnValueOnce(second.promise);
    await act(async () => tick(rows()[0]).click());
    await act(async () => tick(rows()[0]).click());
    await click(byTestId("training-day-next"));
    expect(rows()).toHaveLength(0);
    await act(async () => first.resolve(makeTask({ id: "t1", done: true })));
    await flush();
    await act(async () => second.reject(new NotebookCommandError("storage")));
    await flush();
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  test("a single tick still reaches the views when its row is gone before the store answers", async () => {
    await render();
    const only = deferred<TrainingTask>();
    mocks.notebookSetTaskDone.mockReturnValueOnce(only.promise);
    await act(async () => tick(rows()[0]).click());
    await click(byTestId("training-day-next"));
    expect(rows()).toHaveLength(0);
    await act(async () => only.resolve(makeTask({ id: "t1", done: true })));
    await flush();
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  test("a failed read for a day no longer shown is dropped", async () => {
    const store = await render();
    const slow = deferred<CalendarRange>();
    mocks.notebookListCalendar.mockImplementation(async ({ startDate, endDate }) =>
      startDate === AROUND_FAR_DAY.startDate ? slow.promise : rangeOf(startDate, endDate),
    );
    await select(store, FAR_DAY);
    expect(mocks.notebookListCalendar).toHaveBeenLastCalledWith(AROUND_FAR_DAY);
    await select(store, null);
    await act(async () => slow.reject(new NotebookCommandError("storage")));
    await flush();
    expect(byTestId("training-day-error")).toBeNull();
    expect(rows()).toHaveLength(2);
  });

  test("an answer for a day no longer shown is dropped", async () => {
    const store = await render();
    const slow = deferred<CalendarRange>();
    mocks.notebookListCalendar.mockImplementation(async ({ startDate, endDate }) =>
      startDate === AROUND_FAR_DAY.startDate ? slow.promise : rangeOf(startDate, endDate),
    );
    await select(store, FAR_DAY);
    expect(mocks.notebookListCalendar).toHaveBeenLastCalledWith(AROUND_FAR_DAY);
    await select(store, null);
    await act(async () =>
      slow.resolve({
        events: [],
        occurrences: [],
        tasks: [makeTask({ id: "late", title: "Stale" })],
        trained: [],
        truncated: false,
      }),
    );
    await flush();
    expect(rows()).toHaveLength(2);
    expect(container.textContent).not.toContain("Stale");
  });

  test("the day moves back and forth, Today returns, and an empty day says so", async () => {
    await render();
    expect(byTestId("training-day-today")).toBeNull();
    await click(byTestId("training-day-next"));
    expect(byTestId("training-day-title")?.textContent).toContain("10");
    expect(byTestId("training-day-empty")).not.toBeNull();
    expect(byTestId("training-day-summary")).toBeNull();
    await click(byTestId("training-day-today"));
    expect(byTestId("training-day-today")).toBeNull();
    expect(rows()).toHaveLength(2);
    await click(byTestId("training-day-prev"));
    expect(byTestId("training-day-title")?.textContent).toContain("8");
    expect(rows()).toHaveLength(0);
  });

  describe("changing the day or the period never blanks the page", () => {
    /** From now on no read answers. */
    const holdReads = () => {
      const never = () => new Promise<never>(() => {});
      mocks.notebookListCalendar.mockImplementation(never);
      mocks.notebookListSessionNotes.mockImplementation(never);
      mocks.notebookTrainingMinutesSummary.mockImplementation(never);
    };
    const title = () => byTestId("training-day-title")?.textContent;

    test("a step to a day beside it, also into the next week, needs no read", async () => {
      stored.tasks.push(
        makeTask({ id: "sun", date: "2026-12-13", title: "Sunday task" }),
        makeTask({ id: "mon", date: "2026-12-14", title: "Monday task" }),
      );
      stored.trained = [{ date: "2026-12-14", areaId: null, minutes: 31, additionalMinutes: 31 }];
      mocks.notebookListSessionNotes.mockResolvedValue({
        notes: [makeEntry({ date: "2026-12-14" }), makeEntry({ id: "n2", date: "2026-12-15" })],
        total: 2,
      });
      await render();
      holdReads();
      for (let i = 0; i < 4; i += 1) await click(byTestId("training-day-next"));
      expect(rows().map((row) => row.textContent)).toEqual([
        expect.stringContaining("Sunday task"),
      ]);
      expect(mocks.notebookListCalendar).toHaveBeenCalledTimes(2);
      await click(byTestId("training-day-next"));
      // The next week shows at once, while the weeks around it are read behind it.
      expect(mocks.notebookListCalendar).toHaveBeenLastCalledWith({
        startDate: "2026-12-07",
        endDate: "2026-12-27",
      });
      expect(byTestId("training-week-days")?.textContent).toContain("14");
      expect(byTestId("training-week-days")?.closest("[inert]")).toBeNull();
      expect(rows().map((row) => row.textContent)).toEqual([
        expect.stringContaining("Monday task"),
      ]);
      expect(document.querySelectorAll('[data-testid="training-additional-row"]')).toHaveLength(1);
      expect(byTestId("training-day-content")?.hasAttribute("inert")).toBe(false);
      expect(document.querySelector('[data-testid$="-loading"]')).toBeNull();
      expect(document.querySelector('[data-testid="training-week-summary"]')).not.toBeNull();
    });

    test("a day further away keeps the day before, inert and under its own date, until it is read", async () => {
      const store = await render();
      const before = title();
      const calendar = deferred<CalendarRange>();
      const sessions = deferred<{ notes: TrainingSessionNote[]; total: number }>();
      stored.tasks.push(makeTask({ id: "far", date: FAR_DAY, title: "Far task" }));
      mocks.notebookListCalendar.mockReturnValue(calendar.promise);
      mocks.notebookListSessionNotes.mockReturnValue(sessions.promise);
      await select(store, FAR_DAY);
      expect(title()).toBe(before);
      expect(rows()).toHaveLength(2);
      expect(byTestId("training-day-content")?.hasAttribute("inert")).toBe(true);
      expect(byTestId("training-day-loading")).toBeNull();

      // The day changes once, when its sessions are known too.
      await act(async () =>
        calendar.resolve(rangeOf(AROUND_FAR_DAY.startDate, AROUND_FAR_DAY.endDate)),
      );
      expect(title()).toBe(before);
      await act(async () => sessions.resolve({ notes: [], total: 0 }));
      await flush();
      expect(title()).not.toBe(before);
      expect(rows().map((row) => row.textContent)).toEqual([expect.stringContaining("Far task")]);
      expect(byTestId("training-day-content")?.hasAttribute("inert")).toBe(false);
    });

    test("a slow read shows the new day with a loader, and a failed one its error", async () => {
      const store = await render();
      const before = title();
      const calendar = deferred<CalendarRange>();
      mocks.notebookListCalendar.mockReturnValue(calendar.promise);
      vi.useFakeTimers();
      try {
        await select(store, FAR_DAY);
        await act(async () => vi.advanceTimersByTime(HOLD_ANSWER_MS - 1));
        expect(title()).toBe(before);
        await act(async () => vi.advanceTimersByTime(1));
      } finally {
        vi.useRealTimers();
      }
      expect(title()).not.toBe(before);
      expect(rows()).toHaveLength(0);
      expect(byTestId("training-day-loading")).not.toBeNull();
      await act(async () => calendar.reject(new NotebookCommandError("storage")));
      await flush();
      expect(byTestId("training-day-error")).not.toBeNull();
      expect(rows()).toHaveLength(0);
    });

    test("another month keeps the grid before it, inert, until it is read", async () => {
      const store = createStore();
      store.set(coachTrainingPeriodKindAtom, "month");
      await render(store);
      const next = deferred<CalendarRange>();
      mocks.notebookListCalendar.mockReturnValue(next.promise);
      const firstDay = () => byTestId("training-month-day")?.getAttribute("data-day");
      const grid = () => byTestId("training-month-grid");
      await click(byTestId("training-month-next"));
      expect(firstDay()).toBe("2026-11-30");
      expect(grid()?.closest("[inert]")).not.toBeNull();
      expect(byTestId("training-month-loading")).toBeNull();
      const outside = (day: string) =>
        container.querySelector(`[data-day="${day}"]`)?.getAttribute("data-outside");
      expect(outside("2026-12-15")).toBeNull();
      expect(byTestId("training-month-summary")?.textContent).toContain("December");
      expect(store.get(coachTrainingSnapshotAtom)).toMatchObject({
        period: { startDate: "2027-01-01", endDate: "2027-01-31" },
        loading: true,
      });
      await act(async () => next.resolve(rangeOf("2026-12-28", "2027-01-31")));
      await flush();
      expect(firstDay()).toBe("2026-12-28");
      expect(grid()?.closest("[inert]")).toBeNull();
    });

    test("a week further away keeps the days and figures before it, inert, until it is read", async () => {
      const store = await render(createStore(), makePlan({ areas: [area("study", "Study", 0)] }));
      const calendar = deferred<CalendarRange>();
      const minutes = deferred<unknown>();
      mocks.notebookListCalendar.mockReturnValue(calendar.promise);
      mocks.notebookTrainingMinutesSummary.mockReturnValue(minutes.promise);
      const days = () => byTestId("training-week-days");
      const figures = () => byTestId("training-week-summary");
      const daysBefore = days()?.textContent;
      const loadingSeen: unknown[] = [];
      const stop = store.sub(coachTrainingSnapshotAtom, () => {
        loadingSeen.push(store.get(coachTrainingSnapshotAtom)?.loading);
      });
      await act(async () => store.set(coachTrainingWeekOffsetAtom, -4));
      stop();
      expect(days()?.textContent).toBe(daysBefore);
      expect(days()?.closest("[inert]")).not.toBeNull();
      expect(figures()?.closest("[inert]")).not.toBeNull();
      // The sentence is still about the running week, not about one that is over.
      const sentence = () => byTestId("training-week-sentence")?.textContent;
      expect(sentence()).toContain("Sentence.Open");
      expect(byTestId("training-week-loading")).toBeNull();
      expect(byTestId("training-week-days-loading")).toBeNull();
      expect(loadingSeen).toEqual([true]);
      expect(store.get(coachTrainingSnapshotAtom)).toMatchObject({
        period: { startDate: "2026-11-09", endDate: "2026-11-15" },
        loading: true,
      });
      await act(async () => {
        calendar.resolve(rangeOf("2026-11-02", "2026-11-22"));
        minutes.resolve({
          byArea: [],
          withoutAreaMinutes: 0,
          totalMinutes: 0,
          sessionCount: 0,
          doneTaskCount: 0,
        });
      });
      await flush();
      expect(days()?.textContent).not.toBe(daysBefore);
      expect(days()?.closest("[inert]")).toBeNull();
      expect(figures()?.closest("[inert]")).toBeNull();
      expect(sentence()).toContain("Sentence.Short");
    });

    test("a week that could not be read leaves its error behind when another one is selected", async () => {
      const store = await render();
      mocks.notebookTrainingMinutesSummary.mockRejectedValueOnce(
        new NotebookCommandError("storage"),
      );
      await act(async () => store.set(coachTrainingWeekOffsetAtom, 4));
      await flush();
      expect(byTestId("training-week-error")).not.toBeNull();
      const errors: unknown[] = [];
      const stop = store.sub(coachTrainingSnapshotAtom, () => {
        errors.push(store.get(coachTrainingSnapshotAtom)?.error);
      });
      await act(async () => store.set(coachTrainingWeekOffsetAtom, 5));
      await flush();
      stop();
      expect(byTestId("training-week-error")).toBeNull();
      expect(new Set(errors)).toEqual(new Set([null]));
    });

    test("a failed read of the sessions beside the plan says so, locks nothing on Try again, and never touches the day before", async () => {
      stored.trained = [
        { date: TODAY, areaId: null, minutes: 31, additionalMinutes: 31 },
        { date: FAR_DAY, areaId: null, minutes: 31, additionalMinutes: 31 },
      ];
      const alert = () => byTestId("training-day-additional-error");
      const sessionRows = () =>
        document.querySelectorAll('[data-testid="training-additional-row"]').length;
      mocks.notebookListSessionNotes.mockImplementation(async ({ startDate, endDate }) => {
        // The week's own list reads one week, the day card three.
        if (startDate !== "2026-12-07") throw new NotebookCommandError("storage");
        const notes = [makeEntry({}), makeEntry({ id: "far", date: FAR_DAY })].filter(
          ({ date }) => date >= startDate && date <= endDate,
        );
        return { notes, total: notes.length };
      });
      const store = await render();
      expect(alert()).not.toBeNull();
      const again = deferred<{ notes: TrainingSessionNote[]; total: number }>();
      mocks.notebookListSessionNotes.mockReturnValueOnce(again.promise);
      await click(alert()!.querySelector("button"));
      expect(byTestId("training-day-content")?.hasAttribute("inert")).toBe(false);
      await act(async () => again.resolve({ notes: [makeEntry({})], total: 1 }));
      await flush();
      expect(alert()).toBeNull();
      expect(sessionRows()).toBe(1);

      // The far day's sessions fail before its tasks are read: today's stay as they were.
      const calendar = deferred<CalendarRange>();
      mocks.notebookListCalendar.mockReturnValue(calendar.promise);
      await select(store, FAR_DAY);
      expect(alert()).toBeNull();
      expect(sessionRows()).toBe(1);
      await act(async () =>
        calendar.resolve(rangeOf(AROUND_FAR_DAY.startDate, AROUND_FAR_DAY.endDate)),
      );
      await flush();
      expect(alert()).not.toBeNull();
    });

    test("a cancelled read of the sessions ends its loader; a broken store is handed on", async () => {
      stored.trained = [{ date: TODAY, areaId: null, minutes: 31, additionalMinutes: 31 }];
      mocks.notebookListSessionNotes.mockRejectedValue(new NotebookCommandError("cancelled"));
      await render();
      expect(byTestId("training-day-additional")).not.toBeNull();
      expect(byTestId("training-day-additional-loading")).toBeNull();
      expect(onStoreFatal).not.toHaveBeenCalled();

      mocks.notebookListSessionNotes.mockImplementation(async ({ startDate }) => {
        // Only the day card's read of three weeks finds the store broken.
        if (startDate === AROUND_TODAY.startDate) throw new NotebookCommandError("damaged");
        return { notes: [], total: 0 };
      });
      await render(createStore(), null, 1);
      expect(onStoreFatal).toHaveBeenCalledWith("damaged");
    });

    test("the day and the week read the same days for a plan whose week starts on Sunday", async () => {
      await render(createStore(), makePlan({ firstWeekday: 7 }));
      const asked = { startDate: "2026-11-29", endDate: "2026-12-19" };
      expect(mocks.notebookListCalendar.mock.calls).toEqual([[asked], [asked]]);
    });

    test("the Library and the lessons are first read when today is shown", async () => {
      const store = createStore();
      store.set(coachTrainingSelectedDayAtom, "2026-12-10");
      await render(store);
      expect(mocks.notebookLessonTrainingItems).not.toHaveBeenCalled();
      await click(byTestId("training-day-today"));
      expect(mocks.notebookLessonTrainingItems).toHaveBeenCalledTimes(1);
    });

    test("a comment and a task stored after the day was left are there on coming back", async () => {
      await render();
      const comment = deferred<TrainingTask>();
      mocks.notebookSetTaskComment.mockReturnValueOnce(comment.promise);
      await click(rows()[0].querySelector('[data-testid="training-task-comment-open"]'));
      await type(inputOf("training-task-comment-input"), "Missed a fork");
      await blur(inputOf("training-task-comment-input"));
      await click(byTestId("training-day-next"));
      await act(async () => comment.resolve(makeTask({ id: "t1", comment: "Missed a fork" })));
      await click(byTestId("training-day-prev"));
      expect(rows()[0].textContent).toContain("Missed a fork");

      const added = deferred<TrainingTask[]>();
      mocks.notebookCreateTasks.mockReturnValueOnce(added.promise);
      await type(inputOf("training-day-add-input"), "New drill");
      await pressEnter(inputOf("training-day-add-input"));
      await click(byTestId("training-day-next"));
      expect(onChanged).not.toHaveBeenCalled();
      // The title was typed for the day before.
      expect(inputOf("training-day-add-input").value).toBe("");
      await act(async () => added.resolve([]));
      expect(onChanged).toHaveBeenCalledTimes(1);
    });

    test("a change stored while the days are being read is read again", async () => {
      const store = await render();
      const early = deferred<CalendarRange>();
      const stale = rangeOf(AROUND_TODAY.startDate, AROUND_TODAY.endDate);
      mocks.notebookListCalendar.mockReturnValueOnce(early.promise);
      await render(store, null, 1);
      stored.tasks[0] = makeTask({ id: "t1", comment: "Missed a fork" });
      mocks.notebookSetTaskComment.mockResolvedValueOnce(stored.tasks[0]);
      await click(rows()[0].querySelector('[data-testid="training-task-comment-open"]'));
      await type(inputOf("training-task-comment-input"), "Missed a fork");
      await blur(inputOf("training-task-comment-input"));
      await flush();
      await act(async () => early.resolve(stale));
      await flush();
      expect(rows()[0].textContent).toContain("Missed a fork");
    });
  });

  test("a day whose tasks have no minutes counts only the tasks", async () => {
    stored.tasks = [
      makeTask({ id: "t1", minutes: null, done: true }),
      makeTask({ id: "t2", minutes: null }),
    ];
    await render();
    expect(byTestId("training-day-summary")?.textContent).toBe("Coach.Training.Day.Summary");
  });

  test("the quick add ignores an empty title and names a title that is too long", async () => {
    await render();
    const input = inputOf("training-day-add-input");
    await pressEnter(input);
    await type(input, "   ");
    await pressEnter(input);
    expect(mocks.notebookCreateTasks).not.toHaveBeenCalled();
    await type(input, "x".repeat(201));
    await pressEnter(input);
    await flush();
    expect(mocks.notebookCreateTasks).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Coach.Notebook.Validation.TitleTooLong");
  });

  test("a comment opens from its text, closes unchanged without a write, and a too long one is named", async () => {
    await render();
    await click(rows()[1].querySelector('[data-testid="training-task-comment"]'));
    let field = inputOf("training-task-comment-input");
    expect(field.value).toBe("Lucena twice");
    await blur(field);
    await flush();
    expect(byTestId("training-task-comment-input")).toBeNull();

    await click(rows()[0].querySelector('[data-testid="training-task-comment-open"]'));
    field = inputOf("training-task-comment-input");
    await type(field, "a".repeat(2_049));
    await blur(field);
    await flush();
    expect(mocks.notebookSetTaskComment).not.toHaveBeenCalled();
    expect(byTestId("training-task-comment-input")).not.toBeNull();
    expect(container.textContent).toContain("Coach.Training.Validation.TextTooLong");
  });

  test("the week rows show dates, ticked tasks and minutes; a click selects the day", async () => {
    stored.tasks = [
      makeTask({ id: "t1", done: true, minutes: 30 }),
      makeTask({ id: "t2", minutes: 15 }),
    ];
    stored.trained = [
      { date: TODAY, areaId: "fix", minutes: 30, additionalMinutes: 0 },
      { date: TODAY, areaId: "study", minutes: 60, additionalMinutes: 60 },
      { date: "2026-12-10", areaId: null, minutes: 45, additionalMinutes: 45 },
    ];
    const onSelectDay = vi.fn();
    await renderNode(
      <TrainingWeekDays
        week={{ startDate: "2026-12-07", endDate: "2026-12-13" }}
        areas={[area("study", "Study", 0), area("play", "Play", 1), area("fix", "Fix", 2)]}
        today={TODAY}
        selectedDay={TODAY}
        onSelectDay={onSelectDay}
        reloadKey={0}
        onStoreFatal={onStoreFatal}
      />,
    );
    const days = [...container.querySelectorAll<HTMLElement>('[data-testid="training-week-day"]')];
    expect(days).toHaveLength(7);
    expect(days[2].getAttribute("data-selected")).toBe("true");
    expect(days[2].getAttribute("data-today")).toBe("true");
    expect(byTestId("training-week-events")?.textContent).toContain("Wed 9 19:30 Club night");
    expect(days[2].textContent).toContain("Coach.Training.Week.Minutes");
    expect(days[2].querySelector('[data-testid="training-period-task-mark"]')?.textContent).toBe(
      "1/2",
    );
    expect(days[3].querySelector('[data-testid="training-period-task-mark"]')?.textContent).toBe(
      "",
    );
    // One scale for the week: 45 planned and 90 trained, 30 of them by the plan.
    const height = (id: string) =>
      days[2].querySelector<HTMLElement>(`[data-testid="training-week-${id}"]`)?.style.height;
    expect([height("planned"), height("trained")]).toEqual(["50%", "100%"]);
    const parts = (day: HTMLElement) =>
      [...day.querySelectorAll<HTMLElement>('[data-testid="training-day-part"]')].map((part) => [
        part.style.getPropertyValue("--day-part-colour"),
        part.style.flexGrow,
        part.hasAttribute("data-additional"),
      ]);
    // Fix is blue, the third area's colour; without an area the style sheet's grey stays.
    expect(parts(days[2])).toEqual([
      ["var(--cf-chart-6)", "30", false],
      ["var(--cf-chart-1)", "60", true],
    ]);
    expect(parts(days[3])).toEqual([["", "45", true]]);
    const hint = days[2].getAttribute("data-tooltip");
    expect(hint).toBe(
      "Fix Coach.Training.Week.Minutes · Coach.Training.Day.Additional: Study Coach.Training.Week.Minutes",
    );
    expect(days[2].getAttribute("aria-label")).toContain(hint);
    expect(days[3].getAttribute("data-tooltip")).toContain("Coach.Training.Week.WithoutArea");
    expect(days[4].hasAttribute("data-tooltip")).toBe(false);
    await click(days[4]);
    expect(onSelectDay).toHaveBeenCalledWith("2026-12-11");
  });

  test("the month fills each day by its minutes on one scale, with the plan as a level", async () => {
    stored.events = [];
    stored.tasks = [
      makeTask({ id: "t1", date: "2026-12-10", minutes: 120 }),
      makeTask({ id: "t2", date: "2026-12-11", minutes: 30 }),
    ];
    const row = (date: string, areaId: string | null, minutes: number, additionalMinutes = 0) => ({
      date,
      areaId,
      minutes,
      additionalMinutes,
    });
    stored.trained = [
      row("2026-11-30", "study", 240),
      row("2026-12-10", "fix", 40),
      row("2026-12-10", "study", 20, 20),
      row("2026-12-11", "study", 60),
      row("2026-12-12", null, 15, 15),
    ];
    await renderNode(
      <TrainingMonthGrid
        month={{ startDate: "2026-12-01", endDate: "2026-12-31" }}
        areas={[area("study", "Study", 0), area("play", "Play", 1), area("fix", "Fix", 2)]}
        firstWeekday={1}
        today={TODAY}
        selectedDay={TODAY}
        onSelectDay={() => {}}
        reloadKey={0}
        onStoreFatal={onStoreFatal}
      />,
    );
    const cell = (day: string) =>
      container.querySelector<HTMLElement>(
        `[data-testid="training-month-day"][data-day="${day}"]`,
      )!;
    const share = (day: string, id: string) =>
      cell(day)
        .querySelector<HTMLElement>(`[data-testid="training-month-${id}"]`)
        ?.style.getPropertyValue("--day-share");
    // An hour is as high on the day planned for two hours as on the one planned for half an hour,
    // and the neighbouring month's days in the grid share the scale.
    expect([share("2026-12-10", "trained"), share("2026-12-10", "planned")]).toEqual([
      "0.25",
      "0.5",
    ]);
    expect([share("2026-12-11", "trained"), share("2026-12-11", "planned")]).toEqual([
      "0.25",
      "0.125",
    ]);
    expect(share("2026-12-12", "planned")).toBeUndefined();
    expect(cell("2026-12-13").getAttribute("aria-label")).not.toContain("DaySummary");
    const parts = [
      ...cell("2026-12-10").querySelectorAll<HTMLElement>('[data-testid="training-day-part"]'),
    ].map((part) => [
      part.style.getPropertyValue("--day-part-colour"),
      part.style.flexGrow,
      part.hasAttribute("data-additional"),
    ]);
    expect(parts).toEqual([
      ["var(--cf-chart-1)", "20", false],
      ["var(--cf-chart-6)", "40", false],
    ]);
    expect(cell("2026-12-10").getAttribute("data-tooltip")).toContain(
      "Coach.Training.Day.Additional: Study",
    );

    // The rows below count the month alone, not the days of its neighbours in the grid.
    const rows = vi.mocked(TrainingMinutesRows).mock.lastCall![0];
    expect(
      rows.areas.map(({ name, logged, target, look }) => [name, logged, target, look?.colour]),
    ).toEqual([
      ["Study", 80, null, "var(--cf-chart-1)"],
      ["Play", 0, null, "var(--cf-chart-2)"],
      ["Fix", 40, null, "var(--cf-chart-6)"],
    ]);
    expect([rows.withoutAreaMinutes, rows.totalMinutes]).toEqual([15, 135]);
  });

  test("until the plan is read, a month names no area and shows no minutes per area", async () => {
    stored.events = [];
    stored.tasks = [];
    stored.trained = [
      { date: TODAY, areaId: "study", minutes: 30, additionalMinutes: 0 },
      { date: TODAY, areaId: "fix", minutes: 20, additionalMinutes: 0 },
    ];
    await renderNode(
      <TrainingMonthGrid
        month={{ startDate: "2026-12-01", endDate: "2026-12-31" }}
        areas={null}
        firstWeekday={1}
        today={TODAY}
        selectedDay={TODAY}
        onSelectDay={() => {}}
        reloadKey={0}
        onStoreFatal={onStoreFatal}
      />,
    );
    const parts = [...container.querySelectorAll<HTMLElement>('[data-testid="training-day-part"]')];
    expect(parts.map((part) => part.style.flexGrow)).toEqual(["50"]);
    expect(byTestId("training-month-summary")).toBeNull();
    expect(container.innerHTML).not.toContain("Coach.Training.Week.WithoutArea");
  });

  test("the calendar tells a plan that is not read from no plan", async () => {
    stored.events = [];
    stored.tasks = [];
    stored.trained = [{ date: TODAY, areaId: null, minutes: 30, additionalMinutes: 0 }];
    const store = createStore();
    store.set(coachTrainingPeriodKindAtom, "month");
    for (const planRead of [{ planLoading: true }, { planError: "storage" as const }]) {
      await render(store, null, 0, planRead);
      expect(byTestId("training-month-grid")).not.toBeNull();
      expect(byTestId("training-month-summary")).toBeNull();
    }
    await render(store);
    expect(byTestId("training-month-summary")).not.toBeNull();
  });

  test("a month cell names two dates and counts the rest", async () => {
    const single = (id: string, title: string) =>
      makeEvent({
        id,
        kind: "tournament",
        title,
        startDate: "2026-12-16",
        endDate: "2026-12-16",
        startTime: null,
        repeatWeekly: false,
      });
    stored.events = [makeEvent({}), single("a", "Rapid"), single("b", "Blitz")];
    await renderNode(
      <TrainingMonthGrid
        month={{ startDate: "2026-12-01", endDate: "2026-12-31" }}
        areas={[]}
        firstWeekday={1}
        today={TODAY}
        selectedDay={TODAY}
        onSelectDay={() => {}}
        reloadKey={0}
        onStoreFatal={onStoreFatal}
      />,
    );
    const busy = container.querySelector(
      '[data-testid="training-month-day"][data-day="2026-12-16"]',
    )!;
    expect(busy.querySelectorAll('[data-testid="training-month-event"]')).toHaveLength(2);
    expect(busy.textContent).toContain("Coach.Training.Month.More");
    const outside = container.querySelector(
      '[data-testid="training-month-day"][data-day="2026-11-30"]',
    );
    expect(outside?.getAttribute("data-outside")).toBe("true");
  });

  test("the month starts on the plan's first weekday", async () => {
    const store = createStore();
    store.set(coachTrainingPeriodKindAtom, "month");
    await render(store, makePlan({ firstWeekday: 7 }));
    const cells = container.querySelectorAll('[data-testid="training-month-day"]');
    expect(cells[0].getAttribute("data-day")).toBe("2026-11-29");
    expect(mocks.notebookListCalendar).toHaveBeenCalledWith({
      startDate: "2026-11-29",
      endDate: "2027-01-02",
    });
  });

  test("the month moves, tells the Coach what it shows, and a day in it moves week and month", async () => {
    const store = createStore();
    store.set(coachTrainingPeriodKindAtom, "month");
    await render(store);
    expect(store.get(coachTrainingSnapshotAtom)).toMatchObject({
      period: { startDate: "2026-12-01", endDate: "2026-12-31" },
      periodKind: "month",
      day: TODAY,
      loading: false,
      error: null,
    });

    await click(byTestId("training-month-next"));
    expect(store.get(coachTrainingMonthOffsetAtom)).toBe(1);
    expect(mocks.notebookListCalendar).toHaveBeenCalledWith({
      startDate: "2026-12-28",
      endDate: "2027-01-31",
    });
    expect(store.get(coachTrainingSnapshotAtom)).toMatchObject({
      period: { startDate: "2027-01-01", endDate: "2027-01-31" },
    });

    await click(
      container.querySelector('[data-testid="training-month-day"][data-day="2027-01-04"]'),
    );
    expect(store.get(coachTrainingSelectedDayAtom)).toBe("2027-01-04");
    expect(store.get(coachTrainingWeekOffsetAtom)).toBe(4);
    expect(store.get(coachTrainingMonthOffsetAtom)).toBe(1);
    expect(store.get(coachTrainingSnapshotAtom)).toMatchObject({ day: "2027-01-04" });

    mocks.notebookListCalendar.mockImplementation(async ({ startDate, endDate }) => {
      if (startDate === "2026-11-30") throw new NotebookCommandError("storage");
      return rangeOf(startDate, endDate);
    });
    await click(byTestId("training-month-prev"));
    expect(byTestId("training-month-error")).not.toBeNull();
    expect(store.get(coachTrainingSnapshotAtom)).toMatchObject({
      period: { startDate: "2026-12-01", endDate: "2026-12-31" },
      error: "storage",
    });
  });
});
