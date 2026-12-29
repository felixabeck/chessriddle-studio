import { wheelClick } from "@/tests/pointer";
import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type {
  CollectionDescriptor,
  DatabaseHandle,
  NormalizedGame,
  ReviewedWindowResult,
} from "@/bindings";
import { NotebookCommandError, ReviewCacheCommandError } from "@/platform/coach";
import type {
  CoachNotebookKind,
  CoachSearch,
  CoachSection,
  CoachTrainingView,
} from "@/routes/coach";
import {
  activeUserReportsAtom,
  backgroundReviewPausedAtom,
  backgroundReviewResumeAtom,
  backgroundReviewSettingsAtom,
  type BackgroundReviewState,
  backgroundReviewStateAtom,
  backgroundReviewTriggerAtom,
  derivePreStartBackgroundReviewPhase,
  enginesAtom,
  INITIAL_BACKGROUND_REVIEW_STATE,
  coachLookupAtom,
  ownGamesIdentityAtom,
  sessionsAtom,
} from "@/state/atoms";
import { MAX_OWN_NAMES } from "@/state/ownGamesIdentity";
import { readPageContext } from "@/state/pageContext";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { resolveGameSourceCatalog } from "@/utils/coach/gameSources";
import {
  computeAnalysisKey,
  computeGameContentId,
  computeReviewDateKey,
  type ReviewedGameSummaryDocument,
} from "@/utils/coach/reviewDocuments";
import {
  coachGamesViewAtom,
  coachInsightsFiltersAtom,
  coachNotebookKindAtom,
  coachNotebookSnapshotAtom,
  coachProfileViewAtom,
  coachSectionAtom,
  coachTrainingViewAtom,
} from "./coachPageState";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  routeSearch: vi.fn((): CoachSearch => ({})),
  showPageTab: vi.fn(),
  notificationsShow: vi.fn(),
  warnSafely: vi.fn(),
  linkedCollectionsSupported: vi.fn(),
  getDatabases: vi.fn(),
  reviewCacheQueryReviewedWindow: vi.fn(),
  reviewCacheReportInvalid: vi.fn(),
  notebookListEntries: vi.fn(),
  notebookGetTrainingPlan: vi.fn(),
  notebookListMaterials: vi.fn(),
  notebookTrainingReviewOfferFacts: vi.fn(),
  coachAvailable: vi.fn(),
  notebookGetPlayerProfile: vi.fn(),
  notebookCreateTrainingReview: vi.fn(),
  notebookSkipTrainingReview: vi.fn(),
  notebookListTrainingReviews: vi.fn(),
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
  notebookGameNoteFactsSummary: vi.fn(),
  notebookEarlierMonthlyRatings: vi.fn(),
  getDbGame: vi.fn(),
  getGames: vi.fn(),
  lexPgn: vi.fn(),
  openDatabaseGame: vi.fn(),
  reconcileEngineAttachments: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
}));

vi.mock("@/routes/coach", () => ({
  COACH_NOTEBOOK_KINDS: ["principle", "lesson", "note", "gameNote", "coachNote"] as const,
  COACH_TRAINING_VIEWS: ["week", "plan", "materials", "reviews"] as const,
  DEFAULT_COACH_TRAINING_VIEW: "week" as const,
  coachRouteSearch: (
    section: CoachSection,
    kind?: CoachNotebookKind,
    view?: CoachTrainingView,
  ) => ({
    section: section === "games" ? undefined : section,
    kind: section === "notebook" ? kind : undefined,
    view: section === "training" ? view : undefined,
  }),
  Route: {
    useSearch: () => mocks.routeSearch(),
  },
}));

vi.mock("@/components/tabs/TabCommands", () => ({
  useTabCommands: () => ({ showPageTab: mocks.showPageTab }),
}));

vi.mock("@mantine/notifications", () => ({
  notifications: { show: mocks.notificationsShow },
}));

vi.mock("@/platform/errors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/platform/errors")>();
  return {
    ...actual,
    warnSafely: mocks.warnSafely,
  };
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
    i18n: { language: "en-US" },
  }),
}));

// Today's due rows read the Library; TrainingCalendar.test covers them (#21).
vi.mock("@/state/playedGamesLog", () => ({
  logPlayedGames: async () => ({ written: 0, complete: true }),
}));
vi.mock("./TrainingDueRows", () => ({
  TodayTrainingProvider: ({ children }: { children: React.ReactNode }) => children,
  TrainingDueRows: () => null,
  TaskStartButton: () => null,
  useTodayTraining: () => null,
}));

vi.mock("@/platform/tauri", () => ({
  tauri: {
    linkedCollectionsSupported: mocks.linkedCollectionsSupported,
    reviewCacheQueryReviewedWindow: mocks.reviewCacheQueryReviewedWindow,
    reviewCacheReportInvalid: mocks.reviewCacheReportInvalid,
    notebookListEntries: mocks.notebookListEntries,
    notebookGetTrainingPlan: mocks.notebookGetTrainingPlan,
    notebookListMaterials: mocks.notebookListMaterials,
    notebookTrainingReviewOfferFacts: mocks.notebookTrainingReviewOfferFacts,
    coachAvailable: mocks.coachAvailable,
    notebookGetPlayerProfile: mocks.notebookGetPlayerProfile,
    notebookCreateTrainingReview: mocks.notebookCreateTrainingReview,
    notebookSkipTrainingReview: mocks.notebookSkipTrainingReview,
    notebookListTrainingReviews: mocks.notebookListTrainingReviews,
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
    notebookGameNoteFactsSummary: mocks.notebookGameNoteFactsSummary,
    notebookEarlierMonthlyRatings: mocks.notebookEarlierMonthlyRatings,
    getDbGame: mocks.getDbGame,
    getGames: mocks.getGames,
    lexPgn: mocks.lexPgn,
    reconcileEngineAttachments: mocks.reconcileEngineAttachments,
  },
}));

vi.mock("@/utils/db", async (importOriginal) => ({
  databaseHandleKey: (await importOriginal<typeof import("@/utils/db")>()).databaseHandleKey,
  getDatabases: mocks.getDatabases,
}));

vi.mock("@/utils/databaseGame", () => ({
  openDatabaseGame: mocks.openDatabaseGame,
}));

const { default: CoachPage } = await import("./CoachPage");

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

const fakeDb = { id: "db-1" } as unknown as DatabaseHandle;
const fakeColDb = { id: "col-db-1" } as unknown as DatabaseHandle;

function makeSummary(
  overrides: Partial<ReviewedGameSummaryDocument> = {},
): ReviewedGameSummaryDocument {
  return {
    state: "reviewed",
    rulesVersion: 1,
    analysisKey: "a".repeat(64),
    date: "2026.11.20",
    dateKey: "20261120",
    time: "12:00:00",
    white: "Felix",
    black: "Opponent",
    userSide: "white",
    result: "1-0",
    timeControl: "300+0",
    timeClass: "blitz",
    plyCount: 40,
    accuracy: 83.5,
    phaseAccuracy: { opening: 90, middlegame: 80, endgame: 75 },
    mistakesByKind: {
      allowsMate: 0,
      missesMate: 0,
      losesMaterial: 1,
      missesMaterial: 0,
      missesWin: 0,
      decisive: 0,
      other: 0,
    },
    mistakesByPhase: { opening: 0, middlegame: 1, endgame: 0 },
    clockedMoves: 20,
    timeTroubleMoves: 2,
    timeTroubleMistakes: 1,
    repertoire: { status: "followed", lastPly: 10 },
    ...overrides,
  };
}

function makeNormalizedGame(overrides: Partial<NormalizedGame> = {}): NormalizedGame {
  return {
    id: 5,
    fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    event: "Casual",
    event_id: 1,
    site: "Local",
    site_id: 1,
    date: "2026.11.20",
    time: "12:00:00",
    round: "1",
    white: "Felix",
    white_id: 1,
    white_elo: null,
    black: "Opponent",
    black_id: 2,
    black_elo: null,
    result: "1-0",
    time_control: "300+0",
    eco: "C20",
    ply_count: 10,
    moves: "1. e4 e5 2. Nf3 Nc6 1-0",
    ...overrides,
  };
}

let host: HTMLDivElement;
let root: Root;

function createTestStore() {
  const store = createStore();
  store.set(sessionsAtom, []);
  store.set(ownGamesIdentityAtom, { excluded: [], names: [], sources: [] });
  store.set(backgroundReviewSettingsAtom, {
    enabled: true,
    includeOlderGames: false,
    strength: "quick",
  });
  store.set(backgroundReviewPausedAtom, false);
  store.set(activeUserReportsAtom, 0);
  store.set(backgroundReviewStateAtom, INITIAL_BACKGROUND_REVIEW_STATE);
  // A record the engine owner accepts, so setting it persists cleanly instead of reporting a
  // refused write that lands as a stray danger notification in whichever test runs next.
  store.set(enginesAtom, [
    {
      type: "local",
      id: "sf",
      name: "Stockfish",
      version: "17",
      handle: { id: { id: "eng-1" }, kind: "engine" },
      filename: "stockfish",
      loaded: true,
    },
  ]);
  return store;
}

async function renderCoach(store: ReturnType<typeof createStore>) {
  await act(async () => {
    root.render(
      <Provider store={store}>
        <MantineProvider env="test">
          <CoachPage />
        </MantineProvider>
      </Provider>,
    );
  });
  await act(async () => {});
}

const gamesTab = (view: "insights" | "games" | "setup") =>
  host.querySelector<HTMLButtonElement>(`[data-testid="coach-games-tab-${view}"]`)!;

/** The panel of the "My games" tab that is open; the others are hidden. */
function shownGamesPanel(): string | undefined {
  const shown = ["insights", "games", "setup"].filter((view) => {
    const tab = gamesTab(view as "insights");
    const panel = document.getElementById(tab.getAttribute("aria-controls")!)!;
    return panel.style.display !== "none";
  });
  expect(shown).toHaveLength(1);
  return shown[0];
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  mocks.linkedCollectionsSupported.mockResolvedValue(false);
  mocks.getDatabases.mockResolvedValue({ databases: [], unread: [], collections: [] });
  mocks.reviewCacheQueryReviewedWindow.mockResolvedValue({
    rows: [],
    cut: false,
  } satisfies ReviewedWindowResult);
  mocks.reviewCacheReportInvalid.mockResolvedValue(undefined);
  mocks.routeSearch.mockReturnValue({});
  mocks.notebookListEntries.mockResolvedValue({
    entries: [],
    total: 0,
    counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 0, procedures: 0 },
    focusCount: 0,
    groups: [],
    latestBackupDate: null,
  });
  mocks.notebookTrainingReviewOfferFacts.mockResolvedValue({
    planExists: false,
    firstWeekday: 1,
    newestWeeklyEndDate: null,
    newestMonthlyEndDate: null,
    hasWeekSessionNote: false,
    hasMonthSessionNote: false,
  });
  mocks.notebookSkipTrainingReview.mockResolvedValue(undefined);
  mocks.notebookListTrainingReviews.mockResolvedValue({ reviews: [], total: 0 });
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
    totalMinutes: 0,
    sessionCount: 0,
    doneTaskCount: 0,
  });
  mocks.notebookGameNoteFactsSummary.mockResolvedValue({
    noteCount: 0,
    takeawaysByCategory: [],
    principlesKept: 0,
    principlesBroken: 0,
  });
  mocks.notebookEarlierMonthlyRatings.mockResolvedValue([]);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("CoachPage states (O9)", () => {
  test("renders notStarted phase honestly (never 'idle' before first pass), the first step, and triggers pass on mount", async () => {
    const store = createTestStore();
    const initialTrigger = store.get(backgroundReviewTriggerAtom);

    await renderCoach(store);

    expect(store.get(backgroundReviewTriggerAtom)).toBe(initialTrigger + 1);
    expect(host.querySelector('[data-testid="coach-review-status-text"]')?.textContent).toBe(
      "Coach.Status.Phase.NotStarted",
    );
    const start = host.querySelector('[data-testid="coach-own-games-start"]');
    // Above both columns and the tabs, so it comes first on every page width.
    const setup = host.querySelector('[data-testid="coach-games-setup"]')!;
    expect(
      start?.closest('[data-testid="coach-games-setup"], [data-testid="coach-games-main"]'),
    ).toBeNull();
    expect(start!.compareDocumentPosition(setup) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(start?.textContent).toContain("Coach.Start.Body");
    expect(start?.textContent).toContain("Coach.Start.FirstStep");
    expect(host.querySelector('[data-testid="coach-insights-not-enough"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="coach-reviewed-games-empty"]')).not.toBeNull();
  });

  test("derivePreStartBackgroundReviewPhase derives off, noEngine, paused, and notStarted accurately", () => {
    expect(
      derivePreStartBackgroundReviewPhase({
        enabled: false,
        hasRequests: false,
        paused: false,
        hasLocalEngine: false,
        activeUserReports: 0,
      }),
    ).toBe("off");
    expect(
      derivePreStartBackgroundReviewPhase({
        enabled: true,
        hasRequests: false,
        paused: true,
        hasLocalEngine: true,
        activeUserReports: 0,
      }),
    ).toBe("paused");
    expect(
      derivePreStartBackgroundReviewPhase({
        enabled: true,
        hasRequests: false,
        paused: false,
        hasLocalEngine: false,
        activeUserReports: 0,
      }),
    ).toBe("noEngine");
    expect(
      derivePreStartBackgroundReviewPhase({
        enabled: true,
        hasRequests: false,
        paused: false,
        hasLocalEngine: true,
        activeUserReports: 1,
      }),
    ).toBe("waitingForUserReport");
    expect(
      derivePreStartBackgroundReviewPhase({
        enabled: true,
        hasRequests: false,
        paused: false,
        hasLocalEngine: true,
        activeUserReports: 0,
      }),
    ).toBe("notStarted");
  });

  test("renders no-engine status text, hides Pause button, and opens Engines page", async () => {
    const store = createTestStore();
    store.set(enginesAtom, []);
    store.set(backgroundReviewStateAtom, {
      ...INITIAL_BACKGROUND_REVIEW_STATE,
      phase: "noEngine",
    });

    await renderCoach(store);

    expect(host.querySelector('[data-testid="coach-review-status-text"]')?.textContent).toBe(
      "Coach.Status.Phase.NoEngine",
    );
    expect(host.textContent).toContain("Coach.Status.NoEngineNotice");
    const pauseBtn = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Coach.Status.Pause"),
    );
    expect(pauseBtn).toBeUndefined();

    const openBtn = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Coach.Status.OpenEngines"),
    );
    expect(openBtn).toBeDefined();
    await act(async () => {
      openBtn!.click();
    });
    expect(mocks.showPageTab).toHaveBeenCalledWith("engines");
  });

  test("renders off and startFailed phases without Pause button", async () => {
    const store = createTestStore();
    store.set(backgroundReviewSettingsAtom, {
      enabled: false,
      includeOlderGames: false,
      strength: "quick",
    });
    store.set(backgroundReviewStateAtom, { ...INITIAL_BACKGROUND_REVIEW_STATE, phase: "off" });

    await renderCoach(store);
    expect(host.querySelector('[data-testid="coach-review-status-text"]')?.textContent).toBe(
      "Coach.Status.Phase.Off",
    );
    expect(
      [...host.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("Coach.Status.Pause"),
      ),
    ).toBeUndefined();

    await act(async () => {
      store.set(backgroundReviewSettingsAtom, {
        enabled: true,
        includeOlderGames: false,
        strength: "quick",
      });
      store.set(backgroundReviewStateAtom, {
        ...INITIAL_BACKGROUND_REVIEW_STATE,
        phase: "startFailed",
      });
    });
    expect(host.querySelector('[data-testid="coach-review-status-text"]')?.textContent).toBe(
      "Coach.Status.Phase.StartFailed",
    );
    expect(
      [...host.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("Coach.Status.Pause"),
      ),
    ).toBeUndefined();
  });

  test("renders cache unavailable banner when store is unavailable", async () => {
    const store = createTestStore();
    store.set(backgroundReviewStateAtom, {
      ...INITIAL_BACKGROUND_REVIEW_STATE,
      phase: "storeUnavailable",
    });
    mocks.reviewCacheQueryReviewedWindow.mockRejectedValue(
      new ReviewCacheCommandError("unavailable"),
    );

    await renderCoach(store);

    expect(host.querySelector('[data-testid="coach-cache-unavailable"]')).not.toBeNull();
    expect(host.textContent).toContain("Coach.Status.Phase.StoreUnavailable");
  });

  test("offers Pause while a requested review runs with automatic review off", async () => {
    const store = createTestStore();
    store.set(backgroundReviewSettingsAtom, {
      enabled: false,
      includeOlderGames: false,
      strength: "quick",
    });
    store.set(backgroundReviewStateAtom, {
      ...INITIAL_BACKGROUND_REVIEW_STATE,
      phase: "reviewing",
    });
    await renderCoach(store);
    const pause = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Coach.Status.Pause"),
    );
    expect(pause).toBeDefined();
    await act(async () => pause?.click());
    expect(store.get(backgroundReviewPausedAtom)).toBe(true);
  });

  test("renders first pass running (reviewing) and engine failed with Resume action", async () => {
    const store = createTestStore();
    store.set(backgroundReviewStateAtom, {
      phase: "reviewing",
      reviewedCount: 3,
      failedCount: 1,
      currentGame: {
        white: "Felix",
        black: "Magnus",
        date: "2026.11.27",
        completedInPass: 1,
        totalInPass: 5,
      },
      sources: {},
    });

    await renderCoach(store);

    const statusText = host.querySelector('[data-testid="coach-review-status-text"]')?.textContent;
    expect(statusText).toContain("Coach.Status.Phase.ReviewingGameDated");
    expect(statusText).toContain("Felix – Magnus");
    expect(statusText).toContain("2/5");

    const prevResume = store.get(backgroundReviewResumeAtom);
    await act(async () => {
      store.set(backgroundReviewStateAtom, {
        ...INITIAL_BACKGROUND_REVIEW_STATE,
        phase: "engineFailed",
      });
    });
    expect(host.textContent).toContain("Coach.Status.EngineFailedNotice");
    const resumeBtn = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Coach.Status.Resume"),
    );
    expect(resumeBtn).toBeDefined();
    await act(async () => {
      resumeBtn!.click();
    });
    expect(store.get(backgroundReviewResumeAtom)).toBe(prevResume + 1);
  });

  test("YourGamesCard adds, validates, removes names; handles manual, automatic, notReady, missing sources and source load retry", async () => {
    const store = createTestStore();
    store.set(ownGamesIdentityAtom, {
      excluded: [],
      names: ["Felix"],
      sources: [{ kind: "database", fileName: "gone.db3" }],
    });

    const collections: CollectionDescriptor[] = [
      {
        id: "auto-col",
        name: "Lichess Games",
        status: "ready",
        account: { site: "lichess", username: "felix_l" },
        database: fakeColDb,
      } as unknown as CollectionDescriptor,
      {
        id: "indexing-col",
        name: "Indexing Collection",
        status: "indexing",
        account: null,
        database: null,
      } as unknown as CollectionDescriptor,
    ];

    mocks.linkedCollectionsSupported.mockResolvedValue(true);
    mocks.getDatabases.mockRejectedValueOnce(new Error("disk busy")).mockResolvedValue({
      databases: [{ type: "success", filename: "local.db3", title: "Local DB", file: fakeDb }],
      unread: [],
      collections,
    });

    await renderCoach(store);

    // Source load error with Retry button
    expect(host.textContent).toContain("Coach.YourGames.SourcesLoadFailed");
    const retryBtn = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Common.Retry"),
    )!;
    await act(async () => {
      retryBtn.click();
    });
    await act(async () => {});

    // A connected account's collection is on by default, and the user can switch it off and on
    const autoSwitch = () =>
      host.querySelector<HTMLInputElement>('input[type="checkbox"][aria-label*="Lichess Games"]')!;
    expect(autoSwitch().checked).toBe(true);
    expect(autoSwitch().disabled).toBe(false);
    await act(async () => {
      autoSwitch().click();
    });
    expect(autoSwitch().checked).toBe(false);
    expect(store.get(ownGamesIdentityAtom).excluded).toHaveLength(1);
    expect(store.get(ownGamesIdentityAtom).sources).toEqual([
      { kind: "database", fileName: "gone.db3" },
    ]);
    await act(async () => {
      autoSwitch().click();
    });
    expect(autoSwitch().checked).toBe(true);
    expect(store.get(ownGamesIdentityAtom).excluded).toEqual([]);

    // Not-ready collection shows Not ready badge and NO Remove button
    const sourceRows = [...host.querySelectorAll<HTMLElement>('[data-testid="coach-source-row"]')];
    const notReadyRow = sourceRows.find((row) => row.textContent?.includes("Indexing Collection"));
    expect(notReadyRow).toBeDefined();
    expect(notReadyRow!.textContent).toContain("Coach.YourGames.SourceNotReady");
    const notReadyRemoveBtns = [...notReadyRow!.querySelectorAll("button")].filter((b) =>
      b.textContent?.includes("Coach.YourGames.RemoveMissingSource"),
    );
    expect(notReadyRemoveBtns).toHaveLength(0);

    // Manual database switch toggles identity.sources, off again as well, and excludes nothing
    const manualSwitch = () =>
      host.querySelector<HTMLInputElement>('input[type="checkbox"][aria-label*="Local DB"]')!;
    const localDatabase = { kind: "database", fileName: "local.db3" };
    expect(manualSwitch().checked).toBe(false);
    await act(async () => {
      manualSwitch().click();
    });
    expect(manualSwitch().checked).toBe(true);
    expect(store.get(ownGamesIdentityAtom).sources).toContainEqual(localDatabase);
    await act(async () => {
      manualSwitch().click();
    });
    expect(manualSwitch().checked).toBe(false);
    expect(store.get(ownGamesIdentityAtom).sources).not.toContainEqual(localDatabase);
    expect(store.get(ownGamesIdentityAtom).excluded).toEqual([]);
    await act(async () => {
      manualSwitch().click();
    });
    expect(store.get(ownGamesIdentityAtom).sources).toContainEqual(localDatabase);

    // Missing remembered source shows Missing badge and Remove button (and is the only row with Remove)
    const missingRow = sourceRows.find((row) => row.textContent?.includes("gone.db3"));
    expect(missingRow).toBeDefined();
    expect(missingRow!.textContent).toContain("Coach.YourGames.SourceMissing");
    const removeMissingBtn = [...missingRow!.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Coach.YourGames.RemoveMissingSource"),
    )!;
    expect(removeMissingBtn).toBeDefined();
    await act(async () => {
      removeMissingBtn.click();
    });
    expect(store.get(ownGamesIdentityAtom).sources).not.toContainEqual({
      kind: "database",
      fileName: "gone.db3",
    });

    // Add duplicate name -> error; add valid name -> added; remove name -> removed
    const nameInput = host.querySelector<HTMLInputElement>(
      'input[aria-label="Coach.YourGames.AddNamePlaceholder"]',
    )!;
    const addBtn = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Coach.YourGames.AddName"),
    )!;

    await act(async () => {
      setInputValue(nameInput, "Felix");
    });
    await act(async () => {
      addBtn.click();
    });
    expect(host.textContent).toContain("Coach.YourGames.NameDuplicate");

    await act(async () => {
      setInputValue(nameInput, "Beck");
    });
    await act(async () => {
      addBtn.click();
    });
    expect(store.get(ownGamesIdentityAtom).names).toEqual(["Felix", "Beck"]);

    const removeBeckBtn = host.querySelector<HTMLButtonElement>('button[aria-label*="Beck"]')!;
    await act(async () => {
      removeBeckBtn.click();
    });
    expect(store.get(ownGamesIdentityAtom).names).toEqual(["Felix"]);
  });

  test("an account source switched off no longer counts as a source of own games", async () => {
    const store = createTestStore();
    mocks.linkedCollectionsSupported.mockResolvedValue(true);
    mocks.getDatabases.mockResolvedValue({
      databases: [],
      unread: [],
      collections: [
        {
          id: "auto-col",
          name: "Lichess Games",
          status: "ready",
          account: { site: "lichess", username: "felix_l" },
          database: fakeColDb,
        } as unknown as CollectionDescriptor,
      ],
    });

    await renderCoach(store);

    // No name is known, and the account's collection is the only source.
    expect(host.querySelector('[data-testid="coach-own-games-start"]')).toBeNull();
    await act(async () => {
      host
        .querySelector<HTMLInputElement>('input[type="checkbox"][aria-label*="Lichess Games"]')!
        .click();
    });
    expect(host.querySelector('[data-testid="coach-own-games-start"]')).not.toBeNull();
  });

  test("the first step opens Accounts and focuses the player-name field, and goes away once a name is added", async () => {
    const store = createTestStore();
    await renderCoach(store);

    const start = host.querySelector<HTMLElement>('[data-testid="coach-own-games-start"]')!;
    expect(start.textContent).toContain("Coach.Start.Title");
    const buttons = Array.from(start.querySelectorAll("button"));
    const connect = buttons.find((b) => b.textContent === "Coach.Start.ConnectAccount")!;
    const addName = buttons.find((b) => b.textContent === "Coach.Start.AddName")!;

    await act(async () => connect.click());
    expect(mocks.showPageTab).toHaveBeenCalledWith("accounts");

    const nameInput = host.querySelector<HTMLInputElement>(
      'input[aria-label="Coach.YourGames.AddNamePlaceholder"]',
    )!;
    const scrollIntoView = vi.fn();
    nameInput.scrollIntoView = scrollIntoView;
    // On a narrow page the field is on the Setup tab, which the button opens first.
    await act(async () => gamesTab("insights").click());
    expect(shownGamesPanel()).toBe("insights");
    await act(async () => addName.click());
    expect(shownGamesPanel()).toBe("setup");
    expect(document.activeElement).toBe(nameInput);
    expect(scrollIntoView).toHaveBeenCalledOnce();

    await act(async () => setInputValue(nameInput, "Felix Beck"));
    await act(async () => {
      nameInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(host.querySelector('[data-testid="coach-own-games-start"]')).toBeNull();
    // The first name does not take the player away from the field.
    expect(shownGamesPanel()).toBe("setup");
  });

  test("My games starts on Setup without any setup, on Insights with one, and keeps the chosen tab", async () => {
    const empty = createTestStore();
    await renderCoach(empty);
    expect(shownGamesPanel()).toBe("setup");
    expect(empty.get(coachGamesViewAtom)).toBe("setup");

    const store = createTestStore();
    store.set(ownGamesIdentityAtom, { excluded: [], names: ["Felix"], sources: [] });
    await renderCoach(store);
    expect(shownGamesPanel()).toBe("insights");

    await act(async () => gamesTab("games").click());
    expect(shownGamesPanel()).toBe("games");
    await act(async () => store.set(coachSectionAtom, "notebook"));
    await act(async () => store.set(coachSectionAtom, "games"));
    expect(shownGamesPanel()).toBe("games");
  });

  test("the Coach is told the open tab of My games, and none where the page shows every card", async () => {
    const store = createTestStore();
    store.set(ownGamesIdentityAtom, { excluded: [], names: ["Felix"], sources: [] });
    await renderCoach(store);
    expect(readPageContext("coach")).toContain("Section: My games\nFilters:");
    await act(async () => gamesTab("setup").click());
    expect(readPageContext("coach")).toContain("Tab: Setup");
    // The stylesheet hides the tab bar on a wide page.
    host.querySelector<HTMLElement>('[data-coach-pinned="tabs"]')!.style.display = "none";
    expect(readPageContext("coach")).toContain("Section: My games\nFilters:");
  });

  test("the Coach is told the kind of mistake Game notes are filtered by", async () => {
    const store = createTestStore();
    mocks.routeSearch.mockReturnValue({ section: "notebook", kind: "gameNote" });
    await renderCoach(store);
    expect(readPageContext("coach")).toContain("Tab: Game notes");
    expect(readPageContext("coach")).not.toContain("Only notes with the mistake");
    await act(async () =>
      store.set(coachNotebookSnapshotAtom, (shown) => ({ ...shown, mistakeKind: "Time trouble" })),
    );
    expect(readPageContext("coach")).toContain("Only notes with the mistake: Time trouble");
  });

  test("the start tab of My games is chosen when My games shows, not while another section does", async () => {
    const store = createTestStore();
    store.set(coachSectionAtom, "notebook");
    await renderCoach(store);
    expect(store.get(coachGamesViewAtom)).toBeNull();

    store.set(ownGamesIdentityAtom, { excluded: [], names: ["Felix"], sources: [] });
    await act(async () => store.set(coachSectionAtom, "games"));
    expect(shownGamesPanel()).toBe("insights");
    expect(store.get(coachGamesViewAtom)).toBe("insights");
  });

  test("a chosen game source alone makes My games start on Insights once the sources are listed", async () => {
    let list: (value: unknown) => void = () => {};
    mocks.getDatabases.mockReturnValue(new Promise((resolve) => (list = resolve)));
    const store = createTestStore();
    store.set(ownGamesIdentityAtom, {
      excluded: [],
      names: [],
      sources: [{ kind: "database", fileName: "my-games.db3" }],
    });
    await renderCoach(store);
    expect(store.get(coachGamesViewAtom)).toBeNull();

    await act(async () =>
      list({
        databases: [{ type: "success", filename: "my-games.db3", title: "My games", file: fakeDb }],
        unread: [],
        collections: [],
      }),
    );
    expect(shownGamesPanel()).toBe("insights");
    expect(store.get(coachGamesViewAtom)).toBe("insights");
  });

  test.each([
    ["noEngine", true],
    ["engineFailed", true],
    ["storeUnavailable", true],
    ["startFailed", true],
    ["notStarted", false],
    ["off", false],
    ["idle", false],
    ["paused", false],
    ["waitingForUserReport", false],
    ["lookingForGames", false],
    ["reviewing", false],
  ] as const)("the Setup tab warns while the review is %s: %s", async (phase, warns) => {
    const store = createTestStore();
    store.set(backgroundReviewStateAtom, { ...INITIAL_BACKGROUND_REVIEW_STATE, phase });
    await renderCoach(store);
    const alert = gamesTab("setup").querySelector('[data-testid="coach-games-tab-setup-alert"]');
    expect(alert?.textContent ?? null).toBe(warns ? "Coach.Games.SetupTabAlert" : null);
  });

  test("the first step shows when listing the game sources failed", async () => {
    const store = createTestStore();
    mocks.getDatabases.mockRejectedValue(new Error("disk busy"));
    await renderCoach(store);
    expect(host.textContent).toContain("Coach.YourGames.SourcesLoadFailed");
    expect(host.querySelector('[data-testid="coach-own-games-start"]')).not.toBeNull();
  });

  test("a connected account or alias alone hides the first step", async () => {
    for (const session of [
      { updatedAt: 1, lichess: { username: "Alice", account: {} as never } },
      { updatedAt: 1, chessCom: { username: "Bob", stats: {} } },
      { updatedAt: 1, alias: "ClubPlayer" },
    ]) {
      const store = createTestStore();
      store.set(sessionsAtom, [session]);
      await renderCoach(store);
      expect(host.querySelector('[data-testid="coach-own-games-start"]')).toBeNull();
    }
  });

  test("a remembered source whose file is missing does not count as set up", async () => {
    const store = createTestStore();
    store.set(ownGamesIdentityAtom, {
      excluded: [],
      names: [],
      sources: [{ kind: "database", fileName: "gone.db3" }],
    });
    await renderCoach(store);
    expect(host.textContent).toContain("gone.db3");
    expect(host.querySelector('[data-testid="coach-own-games-start"]')).not.toBeNull();
  });

  test("the first step waits until the game sources are listed", async () => {
    const store = createTestStore();
    mocks.getDatabases.mockReturnValue(new Promise(() => {}));
    await renderCoach(store);
    expect(host.querySelector('[data-testid="coach-own-games-start"]')).toBeNull();
  });

  test("every switch row on the page flips from anywhere on the row, and Remove only removes", async () => {
    const store = createTestStore();
    store.set(ownGamesIdentityAtom, {
      excluded: [],
      names: ["Felix"],
      sources: [{ kind: "database", fileName: "gone.db3" }],
    });
    mocks.getDatabases.mockResolvedValue({
      databases: [{ type: "success", filename: "local.db3", title: "Local DB", file: fakeDb }],
      unread: [],
      collections: [],
    });

    await renderCoach(store);

    const textNode = (text: string) =>
      [...host.querySelectorAll("p")].find((node) => node.textContent === text)!;
    const localDatabase = { kind: "database", fileName: "local.db3" };

    // The sources, the three Write access switches and both Review status switches are switch rows with
    // the one shared size.
    const switchRows = [...host.querySelectorAll<HTMLElement>("[data-switch-row]")];
    expect(switchRows.map((row) => row.querySelector("input")!.getAttribute("aria-label"))).toEqual(
      [
        'Coach.YourGames.ToggleSource:{"name":"Local DB"}',
        'Coach.Lookups.Toggle:{"name":"Local DB"}',
        "Coach.WriteAccess.GameNotes",
        "Coach.WriteAccess.GameComments",
        "Coach.WriteAccess.Training",
        "Settings.BackgroundReview.Enabled",
        "Settings.BackgroundReview.IncludeOlder",
      ],
    );
    const sizes = switchRows.map((row) =>
      row.querySelector(".mantine-Switch-root")!.getAttribute("data-size"),
    );
    expect(new Set(sizes)).toEqual(new Set(["lg"]));

    // A click on a source's title switches it on and off.
    await act(async () => textNode("Local DB").click());
    expect(store.get(ownGamesIdentityAtom).sources).toContainEqual(localDatabase);
    await act(async () => textNode("Local DB").click());
    expect(store.get(ownGamesIdentityAtom).sources).not.toContainEqual(localDatabase);

    // The Look-ups card switches the same database off for the Coach's look-ups only (step 18, E).
    const lookupTitle = [
      ...host.querySelectorAll<HTMLElement>('[data-testid="coach-lookups-card"] p'),
    ].find((node) => node.textContent === "Local DB")!;
    await act(async () => lookupTitle.click());
    expect(store.get(coachLookupAtom)).toEqual({ off: [localDatabase] });
    expect(store.get(ownGamesIdentityAtom).sources).not.toContainEqual(localDatabase);
    await act(async () => lookupTitle.click());
    expect(store.get(coachLookupAtom)).toEqual({ off: [] });

    // A missing source has no switch: its row is no switch row, and Remove only removes it.
    const missingRow = [
      ...host.querySelectorAll<HTMLElement>('[data-testid="coach-source-row"]'),
    ].find((row) => row.textContent?.includes("gone.db3"))!;
    expect(missingRow.hasAttribute("data-switch-row")).toBe(false);
    const removeButton = [...missingRow.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Coach.YourGames.RemoveMissingSource"),
    )!;
    await act(async () => removeButton.click());
    expect(store.get(ownGamesIdentityAtom).sources).toEqual([]);

    // A click on a Review status description flips its setting.
    await act(async () => textNode("Settings.BackgroundReview.Enabled.Desc").click());
    expect(store.get(backgroundReviewSettingsAtom).enabled).toBe(false);
    await act(async () => textNode("Settings.BackgroundReview.IncludeOlder").click());
    expect(store.get(backgroundReviewSettingsAtom).includeOlderGames).toBe(true);
  });

  test("resolveGameSourceCatalog resolves account database fallback when collections are unsupported", () => {
    const catalog = resolveGameSourceCatalog({
      collectionsSupported: false,
      collections: [],
      databases: [
        {
          type: "success",
          filename: "felix_lichess.db3",
          title: "felix Lichess",
          file: fakeDb,
        } as never,
      ],
      unread: [],
      sessions: [{ lichess: { username: "felix" } as never, updatedAt: 1 }],
      identity: { excluded: [], names: [], sources: [] },
    });
    expect(catalog).toHaveLength(1);
    expect(catalog[0]).toMatchObject({
      sourceId: "database:felix_lichess.db3",
      automatic: true,
      status: "ready",
    });
  });

  test("reports invalid and outdated summary documents, logs once per fetch with count and code, and stops after unavailable", async () => {
    const store = createTestStore();
    const valid = makeSummary();
    const outdated = makeSummary({ rulesVersion: 999 });

    mocks.reviewCacheQueryReviewedWindow.mockResolvedValue({
      rows: [
        {
          sourceId: "database:my.db3",
          contentId: "1".repeat(64),
          rowNumberHint: 1,
          document: JSON.stringify(valid),
        },
        {
          sourceId: "database:my.db3",
          contentId: "2".repeat(64),
          rowNumberHint: 2,
          document: "{not valid json",
        },
        {
          sourceId: "database:my.db3",
          contentId: "3".repeat(64),
          rowNumberHint: 3,
          document: JSON.stringify(outdated),
        },
      ],
      cut: false,
    });
    // Both invalid rows fail with "storage" on each of the two fetches (Insights + Reviewed games):
    // warnSafely should be called once per fetch with count 2 and code "storage".
    mocks.reviewCacheReportInvalid.mockRejectedValue(new ReviewCacheCommandError("storage"));

    await renderCoach(store);

    expect(mocks.reviewCacheReportInvalid).toHaveBeenCalledWith(
      "gameSummary",
      "2".repeat(64),
      "database:my.db3",
    );
    expect(mocks.reviewCacheReportInvalid).toHaveBeenCalledWith(
      "gameSummary",
      "3".repeat(64),
      "database:my.db3",
    );
    expect(mocks.warnSafely).toHaveBeenCalledTimes(2);
    expect(mocks.warnSafely).toHaveBeenCalledWith(
      expect.stringContaining("2 invalid game summaries (storage)"),
    );
    expect(host.textContent).toContain("Coach.Insights.LoadFailed");

    // When the first invalid row fails with "unavailable", subsequent invalid rows are not reported
    // in that fetch, warnSafely logs once per fetch with count 1 and code "unavailable", and the
    // valid row is still rendered.
    await act(async () => root.unmount());
    root = createRoot(host);
    mocks.reviewCacheReportInvalid.mockReset();
    mocks.warnSafely.mockReset();
    mocks.reviewCacheReportInvalid.mockRejectedValue(new ReviewCacheCommandError("unavailable"));

    await renderCoach(store);

    expect(mocks.reviewCacheReportInvalid).toHaveBeenCalledTimes(2);
    expect(mocks.reviewCacheReportInvalid).not.toHaveBeenCalledWith(
      "gameSummary",
      "3".repeat(64),
      "database:my.db3",
    );
    expect(mocks.warnSafely).toHaveBeenCalledTimes(2);
    expect(mocks.warnSafely).toHaveBeenCalledWith(
      expect.stringContaining("1 invalid game summary (unavailable)"),
    );
    expect(host.querySelector('[data-testid="coach-cache-unavailable"]')).not.toBeNull();
    expect(host.textContent).toContain("Coach.Games.LoadFailed");
  });

  test("renders missing and failing sources plus unmatched hint with unreadable-row count", async () => {
    const store = createTestStore();
    store.set(ownGamesIdentityAtom, {
      excluded: [],
      names: ["Felix"],
      sources: [
        { kind: "database", fileName: "broken.db3" },
        { kind: "database", fileName: "partial.db3" },
        { kind: "database", fileName: "gone.db3" },
      ],
    });
    store.set(backgroundReviewStateAtom, {
      ...INITIAL_BACKGROUND_REVIEW_STATE,
      phase: "idle",
      sources: {
        "database:broken.db3": { kind: "failed", code: "storage", unreadableRows: 0 },
        "database:partial.db3": { kind: "ok", unmatchedGames: 5, unreadableRows: 4 },
      },
    });
    mocks.getDatabases.mockResolvedValue({
      databases: [
        { type: "success", filename: "broken.db3", title: "Broken DB", file: fakeDb },
        { type: "success", filename: "partial.db3", title: "Partial DB", file: fakeDb },
      ],
      unread: [],
      collections: [],
    });

    await renderCoach(store);

    expect(host.textContent).toContain("Coach.YourGames.SourceFailed");
    expect(host.textContent).toContain("Coach.YourGames.SourceFailedDesc");
    expect(host.textContent).toContain("Coach.YourGames.SourceMissing");
    expect(host.textContent).toContain('Coach.YourGames.SourceUnreadableRows:{"count":4}');
    expect(host.textContent).toContain("Coach.YourGames.UnmatchedHint");
  });

  test("the unmatched hint names the most frequent player and adds that name with one click", async () => {
    const store = createTestStore();
    store.set(ownGamesIdentityAtom, {
      excluded: [],
      names: ["FelixB"],
      sources: [
        { kind: "database", fileName: "mine.db3" },
        { kind: "database", fileName: "club.db3" },
        { kind: "database", fileName: "other.db3" },
      ],
    });
    const listed = (sources: BackgroundReviewState["sources"]): BackgroundReviewState => ({
      ...INITIAL_BACKGROUND_REVIEW_STATE,
      phase: "idle",
      sources,
    });
    store.set(
      backgroundReviewStateAtom,
      listed({
        "database:mine.db3": {
          kind: "ok",
          unmatchedGames: 120,
          unreadableRows: 0,
          nameSuggestion: { name: "Beck, Felix", games: 120 },
        },
        "database:club.db3": {
          kind: "ok",
          unmatchedGames: 10,
          unreadableRows: 0,
          nameSuggestion: { name: "Mayer, Anna", games: 6 },
        },
        "database:other.db3": {
          kind: "ok",
          unmatchedGames: 4,
          unreadableRows: 0,
          nameSuggestion: { name: "Huber, Jonas", games: 3 },
        },
      }),
    );
    mocks.getDatabases.mockResolvedValue({
      databases: [
        { type: "success", filename: "mine.db3", title: "Meine Partien", file: fakeDb },
        { type: "success", filename: "club.db3", title: "Club", file: fakeDb },
        { type: "success", filename: "other.db3", title: "Other", file: fakeDb },
      ],
      unread: [],
      collections: [],
    });

    await renderCoach(store);

    const buttons = (label: string) =>
      [...host.querySelectorAll("button")].filter((b) => b.textContent?.includes(label));
    expect(host.textContent).toContain('Coach.YourGames.UnmatchedHint:{"count":134}');
    expect(host.textContent).toContain(
      'Coach.YourGames.UnmatchedSuggestion:{"name":"Beck, Felix"}',
    );
    // The two most frequent names are offered; the general action gives way to them.
    expect(buttons("Coach.YourGames.AddSuggestedName").map((b) => b.textContent)).toEqual([
      'Coach.YourGames.AddSuggestedName:{"name":"Beck, Felix"}',
      'Coach.YourGames.AddSuggestedName:{"name":"Mayer, Anna"}',
    ]);
    expect(buttons("Coach.YourGames.AddNameAction")).toHaveLength(0);

    await act(async () => {
      buttons('"name":"Beck, Felix"')[0].click();
    });
    expect(store.get(ownGamesIdentityAtom).names).toEqual(["FelixB", "Beck, Felix"]);
    // The added name is no longer offered; the next one moves up, without the sentence, because
    // it plays in few of the games still counted.
    expect(host.textContent).not.toContain("Coach.YourGames.UnmatchedSuggestion");
    expect(buttons("Coach.YourGames.AddSuggestedName").map((b) => b.textContent)).toEqual([
      'Coach.YourGames.AddSuggestedName:{"name":"Mayer, Anna"}',
      'Coach.YourGames.AddSuggestedName:{"name":"Huber, Jonas"}',
    ]);

    // The next listing finds the games of the added name.
    await act(async () => {
      store.set(
        backgroundReviewStateAtom,
        listed({
          "database:mine.db3": { kind: "ok", unmatchedGames: 0, unreadableRows: 0 },
          "database:club.db3": { kind: "ok", unmatchedGames: 10, unreadableRows: 0 },
          "database:other.db3": { kind: "ok", unmatchedGames: 0, unreadableRows: 0 },
        }),
      );
    });
    expect(host.textContent).toContain('Coach.YourGames.UnmatchedHint:{"count":10}');
    expect(buttons("Coach.YourGames.AddSuggestedName")).toHaveLength(0);
    expect(buttons("Coach.YourGames.AddNameAction")).toHaveLength(1);

    await act(async () => {
      store.set(
        backgroundReviewStateAtom,
        listed({ "database:club.db3": { kind: "ok", unmatchedGames: 0, unreadableRows: 0 } }),
      );
    });
    expect(host.textContent).not.toContain("Coach.YourGames.UnmatchedHint");
  });

  test("the hint names nobody when two players lead equally", async () => {
    const store = createTestStore();
    store.set(ownGamesIdentityAtom, {
      excluded: [],
      names: [],
      sources: [
        { kind: "database", fileName: "a.db3" },
        { kind: "database", fileName: "b.db3" },
      ],
    });
    store.set(backgroundReviewStateAtom, {
      ...INITIAL_BACKGROUND_REVIEW_STATE,
      phase: "idle",
      sources: {
        "database:a.db3": {
          kind: "ok",
          unmatchedGames: 5,
          unreadableRows: 0,
          nameSuggestion: { name: "Mayer, Anna", games: 5 },
        },
        "database:b.db3": {
          kind: "ok",
          unmatchedGames: 5,
          unreadableRows: 0,
          nameSuggestion: { name: "Huber, Jonas", games: 5 },
        },
      },
    });

    await renderCoach(store);

    // Each plays in half of the ten games: both are offered, neither is called the most frequent.
    expect(host.textContent).toContain('Coach.YourGames.UnmatchedHint:{"count":10}');
    expect(host.textContent).not.toContain("Coach.YourGames.UnmatchedSuggestion");
    expect(
      [...host.querySelectorAll("button")]
        .filter((b) => b.textContent?.includes("Coach.YourGames.AddSuggestedName"))
        .map((b) => b.textContent),
    ).toEqual([
      'Coach.YourGames.AddSuggestedName:{"name":"Mayer, Anna"}',
      'Coach.YourGames.AddSuggestedName:{"name":"Huber, Jonas"}',
    ]);
  });

  test("a connected account's name is never offered", async () => {
    const store = createTestStore();
    store.set(ownGamesIdentityAtom, {
      excluded: [],
      names: [],
      sources: [{ kind: "database", fileName: "c.db3" }],
    });
    store.set(sessionsAtom, [{ updatedAt: 1, alias: "FelixOnline" }]);
    // Listed before the account was connected: its name is the user's by now.
    store.set(backgroundReviewStateAtom, {
      ...INITIAL_BACKGROUND_REVIEW_STATE,
      phase: "idle",
      sources: {
        "database:c.db3": {
          kind: "ok",
          unmatchedGames: 40,
          unreadableRows: 0,
          nameSuggestion: { name: "felixonline", games: 40 },
        },
      },
    });

    await renderCoach(store);

    expect(host.textContent).toContain('Coach.YourGames.UnmatchedHint:{"count":40}');
    expect(host.textContent).not.toContain("Coach.YourGames.UnmatchedSuggestion");
    expect(host.textContent).not.toContain("Coach.YourGames.AddSuggestedName");
    expect(host.textContent).toContain("Coach.YourGames.AddNameAction");
  });

  test("a suggested name is refused like a typed one when the list of names is full", async () => {
    const store = createTestStore();
    store.set(ownGamesIdentityAtom, {
      excluded: [],
      names: Array.from({ length: MAX_OWN_NAMES }, (_, index) => `Name ${index}`),
      sources: [{ kind: "database", fileName: "mine.db3" }],
    });
    store.set(backgroundReviewStateAtom, {
      ...INITIAL_BACKGROUND_REVIEW_STATE,
      phase: "idle",
      sources: {
        "database:mine.db3": {
          kind: "ok",
          unmatchedGames: 5,
          unreadableRows: 0,
          nameSuggestion: { name: "Beck, Felix", games: 5 },
        },
      },
    });

    await renderCoach(store);

    await act(async () => {
      [...host.querySelectorAll("button")]
        .find((b) => b.textContent?.includes("Coach.YourGames.AddSuggestedName"))!
        .click();
    });
    expect(store.get(ownGamesIdentityAtom).names).toHaveLength(MAX_OWN_NAMES);
    expect(host.textContent).toContain("Coach.YourGames.NameLimitReached");
  });

  test("shows inline error with Retry inside Insights and Reviewed games cards on query failure and recovers on retry", async () => {
    const store = createTestStore();
    const summary = makeSummary();
    const okResult: ReviewedWindowResult = {
      rows: [
        {
          sourceId: "database:my.db3",
          contentId: "a".repeat(64),
          rowNumberHint: 1,
          document: JSON.stringify(summary),
        },
      ],
      cut: false,
    };

    mocks.reviewCacheQueryReviewedWindow
      .mockRejectedValueOnce(new ReviewCacheCommandError("storage"))
      .mockRejectedValueOnce(new ReviewCacheCommandError("storage"))
      .mockResolvedValue(okResult);

    await renderCoach(store);

    expect(host.textContent).toContain("Coach.Insights.LoadFailed");
    expect(host.textContent).toContain("Coach.Games.LoadFailed");

    const retryButtons = [...host.querySelectorAll("button")].filter((b) =>
      b.textContent?.includes("Common.Retry"),
    );
    expect(retryButtons).toHaveLength(2);

    await act(async () => {
      retryButtons[0].click();
      retryButtons[1].click();
    });
    await act(async () => {});

    expect(host.textContent).not.toContain("Coach.Insights.LoadFailed");
    expect(host.textContent).not.toContain("Coach.Games.LoadFailed");
    expect(host.querySelectorAll('[data-testid="coach-reviewed-game-row"]')).toHaveLength(1);
  });

  test("the status line, the reviewed count, Insights and the reviewed games follow the reviewer without a reload", async () => {
    const store = createTestStore();
    const rows = Array.from({ length: 12 }, (_, i) => ({
      sourceId: "database:my.db3",
      contentId: String(i).padStart(64, "0"),
      rowNumberHint: i + 1,
      document: JSON.stringify(makeSummary()),
    }));
    mocks.reviewCacheQueryReviewedWindow.mockResolvedValue({ rows, cut: false });
    store.set(backgroundReviewStateAtom, {
      phase: "reviewing",
      reviewedCount: 12,
      failedCount: 0,
      currentGame: {
        white: "Felix",
        black: "Magnus",
        date: "2026.11.27",
        completedInPass: 1,
        totalInPass: 166,
      },
      sources: {},
    });

    await renderCoach(store);

    const statusText = () =>
      host.querySelector('[data-testid="coach-review-status-text"]')?.textContent;
    expect(statusText()).toContain("2/166");
    expect(host.textContent).toContain('Coach.Status.ReviewedCount:{"count":12}');
    expect(host.querySelector('[data-testid="coach-insights-metrics"]')).not.toBeNull();
    expect(host.querySelectorAll('[data-testid="coach-reviewed-game-row"]')).toHaveLength(12);

    // A source was switched off: the restarted pass removed its games from the cache and
    // reported the new count. Nothing else tells the page.
    mocks.reviewCacheQueryReviewedWindow.mockResolvedValue({ rows: [], cut: false });
    await act(async () => {
      store.set(backgroundReviewStateAtom, {
        ...INITIAL_BACKGROUND_REVIEW_STATE,
        phase: "lookingForGames",
        reviewedCount: 0,
      });
    });
    await act(async () => {});

    expect(statusText()).not.toContain("2/166");
    expect(host.textContent).toContain('Coach.Status.ReviewedCount:{"count":0}');
    expect(host.querySelector('[data-testid="coach-insights-metrics"]')).toBeNull();
    expect(host.querySelectorAll('[data-testid="coach-reviewed-game-row"]')).toHaveLength(0);
  });

  test("renders populated Insights with deltas, cut notice, repertoire departures, and drives filter selects across navigation", async () => {
    const store = createTestStore();
    const rows = Array.from({ length: 40 }, (_, i) => {
      const s = makeSummary({
        accuracy: i < 30 ? 86 : 80,
        repertoire:
          i === 0
            ? {
                status: "left",
                ply: 10,
                moveNumber: 5,
                played: "Be7",
                expected: ["Nc6"],
                fileName: "Sicilian.pgn",
              }
            : { status: "followed", lastPly: 10 },
      });
      return {
        sourceId: "database:my.db3",
        contentId: String(i).padStart(64, "0"),
        rowNumberHint: i + 1,
        document: JSON.stringify(s),
      };
    });
    mocks.reviewCacheQueryReviewedWindow.mockResolvedValue({ rows, cut: false });

    await renderCoach(store);

    const metrics = host.querySelector('[data-testid="coach-insights-metrics"]');
    expect(metrics).not.toBeNull();
    expect(metrics!.textContent).toContain("86.0%");
    // Overall accuracy rose from 80 to 86: the change names its direction and its judgement.
    expect(metrics!.textContent).toContain(
      'Coach.Insights.ChangeUp:{"amount":"6.0%"}, Coach.Insights.ChangeBetter',
    );
    expect(metrics!.textContent).toContain("Sicilian.pgn");

    // Drive the Side filter select via DOM click
    const sideInput = host.querySelector<HTMLInputElement>(
      'input[aria-label="Coach.Filters.SideLabel"]',
    )!;
    await act(async () => {
      sideInput.click();
    });
    const blackOption = [...document.querySelectorAll('[role="option"]')].find((el) =>
      el.textContent?.includes("Coach.Filters.Side.Black"),
    ) as HTMLElement;
    expect(blackOption).toBeDefined();
    await act(async () => {
      blackOption.click();
    });
    await act(async () => {});

    expect(store.get(coachInsightsFiltersAtom).side).toBe("black");

    // Tick Classical and Rapid in the Time control filter: the list stays open between ticks,
    // the trigger names both, and the native query receives the combination.
    const timeTrigger = host.querySelector<HTMLInputElement>(
      'input[aria-label="Coach.Filters.TimeClassLabel"]',
    )!;
    expect(timeTrigger.value).toBe("Coach.Filters.TimeClass.All");
    await act(async () => {
      timeTrigger.click();
    });
    const timeOption = (label: string) =>
      [...document.querySelectorAll('[role="option"]')].find(
        (el) => el.textContent === label,
      ) as HTMLElement;
    mocks.reviewCacheQueryReviewedWindow.mockClear();
    await act(async () => {
      timeOption("Coach.Filters.TimeClass.Rapid").click();
    });
    await act(async () => {
      timeOption("Coach.Filters.TimeClass.Classical").click();
    });
    await act(async () => {});
    expect(store.get(coachInsightsFiltersAtom).timeClasses).toEqual(["classical", "rapid"]);
    expect(timeTrigger.value).toBe(
      "Coach.Filters.TimeClass.Classical, Coach.Filters.TimeClass.Rapid",
    );
    expect(mocks.reviewCacheQueryReviewedWindow).toHaveBeenLastCalledWith(
      expect.objectContaining({ timeClasses: ["classical", "rapid"], userSide: "black" }),
    );
    expect(timeOption("Coach.Filters.TimeClass.Rapid").getAttribute("aria-checked")).toBe("true");
    expect(timeOption("Coach.Filters.TimeClass.All").getAttribute("aria-checked")).toBe("false");

    // Survives unmount/remount without persisting to storage
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");
    await act(async () => root.unmount());
    root = createRoot(host);
    mocks.reviewCacheQueryReviewedWindow.mockClear();

    await renderCoach(store);
    expect(mocks.reviewCacheQueryReviewedWindow).toHaveBeenCalledWith(
      expect.objectContaining({ userSide: "black", timeClasses: ["classical", "rapid"] }),
    );
    expect(setItemSpy).not.toHaveBeenCalled();
    setItemSpy.mockRestore();
  });

  test("clicking a reviewed game row after source loading failed shows failure notice and does not claim game changed", async () => {
    const store = createTestStore();
    const game = makeNormalizedGame({ id: 5 });
    const contentId = await computeGameContentId(game);
    const summary = makeSummary();

    mocks.getDatabases.mockRejectedValue(new Error("database folder unreadable"));
    mocks.reviewCacheQueryReviewedWindow.mockResolvedValue({
      rows: [
        {
          sourceId: "database:my.db3",
          contentId,
          rowNumberHint: 5,
          document: JSON.stringify(summary),
        },
      ],
      cut: false,
    });

    await renderCoach(store);
    const triggerBefore = store.get(backgroundReviewTriggerAtom);

    const rowBtn = host.querySelector<HTMLButtonElement>('[data-testid="coach-reviewed-game-row"]');
    expect(rowBtn).not.toBeNull();
    await act(async () => {
      rowBtn!.click();
    });
    await act(async () => {});

    expect(mocks.notificationsShow).toHaveBeenCalledWith(
      expect.objectContaining({ color: "danger", title: "Coach.Games.OpenFailed" }),
    );
    expect(mocks.notificationsShow).not.toHaveBeenCalledWith(
      expect.objectContaining({ message: "Coach.Games.GameChanged" }),
    );
    expect(store.get(backgroundReviewTriggerAtom)).toBe(triggerBefore);
  });

  test("a repertoire departure lists the window's games, and a game opens on the board (sheet row 58)", async () => {
    const store = createTestStore();
    const game = makeNormalizedGame({ id: 5 });
    const contentId = await computeGameContentId(game);
    const left: ReviewedGameSummaryDocument["repertoire"] = {
      status: "left",
      ply: 1,
      moveNumber: 1,
      played: "d4",
      expected: ["e4"],
      fileName: "e4.pgn",
    };
    const rows = Array.from({ length: 6 }, (_, i) => ({
      sourceId: "database:my.db3",
      contentId: i === 0 ? contentId : String(i).padStart(64, "0"),
      rowNumberHint: i === 0 ? 5 : 100 + i,
      document: JSON.stringify(
        makeSummary({ repertoire: i < 2 ? left : { status: "followed", lastPly: 10 } }),
      ),
    }));
    mocks.reviewCacheQueryReviewedWindow.mockResolvedValue({ rows, cut: false });
    mocks.getDatabases.mockResolvedValue({
      databases: [{ type: "success", filename: "my.db3", title: "My DB", file: fakeDb }],
      unread: [],
      collections: [],
    });
    mocks.getDbGame.mockResolvedValue({ kind: "found", game });
    mocks.lexPgn.mockResolvedValue([
      { type: "San", value: "d4" },
      { type: "Outcome", value: "*" },
    ]);
    mocks.openDatabaseGame.mockResolvedValue("tab-1");

    await renderCoach(store);

    const departure = host.querySelector<HTMLButtonElement>(
      '[data-testid="coach-repertoire-departure-button"]',
    );
    expect(departure).not.toBeNull();
    await act(async () => departure!.click());
    const games = document.body.querySelectorAll<HTMLElement>(
      '[data-testid="coach-repertoire-departure-game"]',
    );
    expect(games).toHaveLength(2);

    await act(async () => games[0].click());
    await vi.waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith({ to: "/" }));
    expect(mocks.openDatabaseGame).toHaveBeenCalledWith(expect.objectContaining({ game }));

    // Show in repertoire reads the same game; without a library folder there is no repertoire
    // to show it in, and the page says so.
    await act(async () => departure!.click());
    const showInRepertoire = document.body.querySelector<HTMLElement>(
      '[data-testid="coach-repertoire-departure-repertoire"]',
    );
    expect(showInRepertoire).not.toBeNull();
    await act(async () => showInRepertoire!.click());
    await vi.waitFor(() =>
      expect(mocks.notificationsShow).toHaveBeenCalledWith({
        color: "warning",
        message: "Coach.Insights.RepertoirePositionGone",
      }),
    );
    expect(mocks.notificationsShow).not.toHaveBeenCalledWith(
      expect.objectContaining({ color: "danger" }),
    );
  });

  test("a game whose comments were edited since its review opens from the list, a departure and its repertoire entry", async () => {
    const store = createTestStore();
    const edited = makeNormalizedGame({ id: 5, moves: "1. d4 { a new comment } *" });
    const row = {
      sourceId: "database:my.db3",
      contentId: "e".repeat(64),
      rowNumberHint: 5,
      document: JSON.stringify(
        makeSummary({
          white: edited.white,
          black: edited.black,
          date: edited.date ?? null,
          dateKey: computeReviewDateKey(edited.date),
          analysisKey: await computeAnalysisKey(edited.fen, ["d2d4"]),
          repertoire: {
            status: "left",
            ply: 1,
            moveNumber: 1,
            played: "d4",
            expected: ["e4"],
            fileName: "e4.pgn",
          },
        }),
      ),
    };
    const rows = Array.from({ length: 6 }, (_, i) =>
      i === 0 ? row : { ...row, contentId: String(i).padStart(64, "0"), rowNumberHint: 100 + i },
    );
    mocks.reviewCacheQueryReviewedWindow.mockResolvedValue({ rows, cut: false });
    mocks.getDatabases.mockResolvedValue({
      databases: [{ type: "success", filename: "my.db3", title: "My DB", file: fakeDb }],
      unread: [],
      collections: [],
    });
    mocks.getDbGame.mockResolvedValue({ kind: "found", game: edited });
    mocks.lexPgn.mockResolvedValue([
      { type: "San", value: "d4" },
      { type: "Outcome", value: "*" },
    ]);
    mocks.openDatabaseGame.mockResolvedValue("tab-1");
    await renderCoach(store);

    const listed = host.querySelector<HTMLButtonElement>('[data-testid="coach-reviewed-game-row"]');
    await act(async () => listed!.click());
    await vi.waitFor(() => expect(mocks.openDatabaseGame).toHaveBeenCalledTimes(1));
    mocks.openDatabaseGame.mockClear();
    mocks.navigate.mockClear();
    await wheelClick(listed!);
    await vi.waitFor(() => expect(mocks.openDatabaseGame).toHaveBeenCalledTimes(1));
    expect(mocks.openDatabaseGame.mock.calls[0][0]).toMatchObject({ background: true });
    expect(mocks.navigate).not.toHaveBeenCalled();

    const departure = host.querySelector<HTMLButtonElement>(
      '[data-testid="coach-repertoire-departure-button"]',
    );
    await act(async () => departure!.click());
    const departed = document.body.querySelector<HTMLElement>(
      '[data-testid="coach-repertoire-departure-game"]',
    );
    await act(async () => departed!.click());
    await vi.waitFor(() => expect(mocks.openDatabaseGame).toHaveBeenCalledTimes(2));
    expect(mocks.openDatabaseGame).toHaveBeenLastCalledWith(
      expect.objectContaining({ game: edited }),
    );

    // The game is found; only the repertoire to show it in is missing here.
    await act(async () => departure!.click());
    const inRepertoire = document.body.querySelector<HTMLElement>(
      '[data-testid="coach-repertoire-departure-repertoire"]',
    );
    await act(async () => inRepertoire!.click());
    await vi.waitFor(() => expect(mocks.notificationsShow).toHaveBeenCalled());
    expect(mocks.notificationsShow.mock.calls.map(([shown]) => shown.message)).toEqual([
      "Coach.Insights.RepertoirePositionGone",
    ]);
  });

  test("clicking a reviewed game row while getDatabases() is still pending waits for it and opens the game without requesting a pass", async () => {
    const store = createTestStore();
    const game = makeNormalizedGame({ id: 5 });
    const contentId = await computeGameContentId(game);
    const summary = makeSummary();

    let resolveDatabases!: (value: {
      databases: unknown[];
      unread: unknown[];
      collections: CollectionDescriptor[];
    }) => void;
    mocks.getDatabases.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveDatabases = resolve;
        }),
    );
    mocks.reviewCacheQueryReviewedWindow.mockResolvedValue({
      rows: [
        {
          sourceId: "database:my.db3",
          contentId,
          rowNumberHint: 5,
          document: JSON.stringify(summary),
        },
      ],
      cut: false,
    });
    mocks.getDbGame.mockResolvedValue({ kind: "found", game });
    mocks.openDatabaseGame.mockResolvedValue("tab-1");

    await renderCoach(store);
    const triggerBefore = store.get(backgroundReviewTriggerAtom);

    const rowBtn = host.querySelector<HTMLButtonElement>('[data-testid="coach-reviewed-game-row"]');
    expect(rowBtn).not.toBeNull();

    // Click while getDatabases() is still pending
    await act(async () => {
      rowBtn!.click();
    });

    // Resolve getDatabases() after the click
    await act(async () => {
      resolveDatabases({
        databases: [{ type: "success", filename: "my.db3", title: "My DB", file: fakeDb }],
        unread: [],
        collections: [],
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(mocks.openDatabaseGame).toHaveBeenCalledOnce();
    expect(mocks.navigate).toHaveBeenCalledWith({ to: "/" });
    expect(mocks.notificationsShow).not.toHaveBeenCalledWith(
      expect.objectContaining({ message: "Coach.Games.GameChanged" }),
    );
    expect(store.get(backgroundReviewTriggerAtom)).toBe(triggerBefore);
  });

  test("clicking a reviewed game row handles gone game (notice, trigger pass, deletes nothing) and failing load", async () => {
    const store = createTestStore();
    const game = makeNormalizedGame({ id: 5 });
    const contentId = await computeGameContentId(game);
    const summary = makeSummary();

    mocks.getDatabases.mockResolvedValue({
      databases: [{ type: "success", filename: "my.db3", title: "My Games", file: fakeDb }],
      unread: [],
      collections: [],
    });
    mocks.reviewCacheQueryReviewedWindow.mockResolvedValue({
      rows: [
        {
          sourceId: "database:my.db3",
          contentId,
          rowNumberHint: 5,
          document: JSON.stringify(summary),
        },
      ],
      cut: false,
    });

    mocks.getDbGame.mockResolvedValue({ kind: "missing" });
    mocks.getGames.mockResolvedValue({ data: [], count: null });

    await renderCoach(store);
    const triggerBefore = store.get(backgroundReviewTriggerAtom);

    const rowBtn = host.querySelector<HTMLButtonElement>('[data-testid="coach-reviewed-game-row"]');
    await act(async () => {
      rowBtn!.click();
    });
    await act(async () => {});

    expect(mocks.notificationsShow).toHaveBeenCalledWith(
      expect.objectContaining({ color: "warning", message: "Coach.Games.GameChanged" }),
    );
    expect(store.get(backgroundReviewTriggerAtom)).toBe(triggerBefore + 1);
    expect(mocks.reviewCacheReportInvalid).not.toHaveBeenCalled();

    mocks.notificationsShow.mockClear();
    mocks.getDbGame.mockRejectedValue(new Error("read failed"));
    const triggerBeforeFail = store.get(backgroundReviewTriggerAtom);

    await act(async () => {
      rowBtn!.click();
    });
    await act(async () => {});

    expect(mocks.notificationsShow).toHaveBeenCalledWith(
      expect.objectContaining({ color: "danger", title: "Coach.Games.OpenFailed" }),
    );
    expect(store.get(backgroundReviewTriggerAtom)).toBe(triggerBeforeFail);
  });

  test("deduplicates repeated account and alias labels in YourGamesCard without duplicate React keys", async () => {
    const store = createTestStore();
    store.set(sessionsAtom, [
      { updatedAt: 1, lichess: { username: "Alice", account: {} as never } },
      { updatedAt: 2, lichess: { username: "Alice", account: {} as never } },
      { updatedAt: 3, alias: "ClubPlayer" },
      { updatedAt: 4, alias: "ClubPlayer" },
    ]);

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await renderCoach(store);
      const lichessMatches = (host.textContent ?? "").match(/Alice \(Lichess\)/g) ?? [];
      const aliasMatches = (host.textContent ?? "").match(/ClubPlayer/g) ?? [];
      expect(lichessMatches).toHaveLength(1);
      expect(aliasMatches).toHaveLength(1);
      expect(errorSpy.mock.calls.some((call) => String(call[0]).includes("same key"))).toBe(false);
    } finally {
      errorSpy.mockRestore();
    }
  });

  test("honors section search parameter, does not clobber My games before async navigate settles, and remembers active section", async () => {
    const store = createTestStore();
    await renderCoach(store);

    // Click Notebook, then simulate URL updating to ?section=notebook.
    const notebookOption = [...host.querySelectorAll("label")].find((label) =>
      label.textContent?.includes("Coach.Section.Notebook"),
    );
    expect(notebookOption).toBeDefined();
    await act(async () => notebookOption!.click());
    expect(store.get(coachSectionAtom)).toBe("notebook");
    mocks.routeSearch.mockReturnValue({ section: "notebook" });
    await renderCoach(store);
    expect(host.querySelector('[data-testid="coach-notebook-section"]')).not.toBeNull();

    // Click My games WHILE the URL still carries ?section=notebook (before async navigate lands).
    const gamesOption = [...host.querySelectorAll("label")].find((label) =>
      label.textContent?.includes("Coach.Section.MyGames"),
    );
    expect(gamesOption).toBeDefined();
    await act(async () => gamesOption!.click());
    expect(store.get(coachSectionAtom)).toBe("games");
    expect(mocks.navigate).toHaveBeenLastCalledWith({
      to: "/coach",
      search: { section: undefined },
      replace: true,
    });

    // Once navigate settles and clears urlSection to undefined, My games stays selected and remembered.
    mocks.routeSearch.mockReturnValue({});
    await renderCoach(store);
    expect(store.get(coachSectionAtom)).toBe("games");
    expect(host.querySelector('[data-testid="coach-notebook-section"]')).toBeNull();
    expect(host.querySelector('[data-testid="coach-review-status-text"]')).not.toBeNull();
  });

  test("honors notebook kind search parameter, updates URL and remembered kind on tab switch, and falls back when kind is absent", async () => {
    const store = createTestStore();
    store.set(coachNotebookKindAtom, "principle");
    mocks.routeSearch.mockReturnValue({ section: "notebook", kind: "lesson" });

    await renderCoach(store);

    expect(host.querySelector('[data-testid="coach-notebook-section"]')).not.toBeNull();
    expect(
      host.querySelector('[data-testid="notebook-tab-lesson"]')?.getAttribute("aria-selected"),
    ).toBe("true");
    expect(store.get(coachNotebookKindAtom)).toBe("lesson");
    expect(mocks.notebookListEntries).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "lesson" }),
    );

    // Switching tabs updates the remembered kind and replaces the URL search param.
    await act(async () => {
      (host.querySelector('[data-testid="notebook-tab-note"]') as HTMLButtonElement).click();
    });
    expect(store.get(coachNotebookKindAtom)).toBe("note");
    expect(mocks.navigate).toHaveBeenLastCalledWith({
      to: "/coach",
      search: { section: "notebook", kind: "note" },
      replace: true,
    });

    // When kind is omitted (e.g. invalid query param stripped by coachSearchSchema), falls back to remembered kind.
    mocks.routeSearch.mockReturnValue({ section: "notebook", kind: undefined });
    await renderCoach(store);
    expect(
      host.querySelector('[data-testid="notebook-tab-note"]')?.getAttribute("aria-selected"),
    ).toBe("true");
  });

  test("a newly chosen section or tab starts at the top of the page", async () => {
    const store = createTestStore();
    await renderCoach(store);
    const frame = host.querySelector<HTMLElement>('[data-testid="coach-page-frame"]')!;
    const steps = [
      () => store.set(coachSectionAtom, "notebook"),
      () => store.set(coachNotebookKindAtom, "gameNote"),
      () => store.set(coachSectionAtom, "training"),
      () => store.set(coachTrainingViewAtom, "plan"),
      () => store.set(coachSectionAtom, "profile"),
      () => store.set(coachProfileViewAtom, "background"),
      () => store.set(coachSectionAtom, "games"),
      () => store.set(coachGamesViewAtom, "games"),
    ];
    for (const step of steps) {
      frame.scrollTop = 500;
      await act(async () => step());
      expect(frame.scrollTop).toBe(0);
    }

    // Anything else on the page leaves the place alone, also a tab of a section not shown.
    frame.scrollTop = 500;
    await act(async () => store.set(coachTrainingViewAtom, "materials"));
    expect(frame.scrollTop).toBe(500);
  });

  test("mounts Training section and honors training view search parameter", async () => {
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: null, setupDismissed: true });
    mocks.notebookListMaterials.mockResolvedValue({
      materials: [],
      total: 0,
      kinds: [],
      areas: [],
      files: [],
      filesUnavailable: false,
    });

    const store = createTestStore();
    store.set(coachTrainingViewAtom, "plan");
    mocks.routeSearch.mockReturnValue({ section: "training", view: "materials" });

    await renderCoach(store);

    expect(host.querySelector('[data-testid="coach-training-section"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="training-materials-view"]')).not.toBeNull();
    expect(store.get(coachTrainingViewAtom)).toBe("materials");

    await act(async () => {
      (host.querySelector('[data-testid="training-tab-plan"]') as HTMLButtonElement).click();
    });
    expect(store.get(coachTrainingViewAtom)).toBe("plan");
    expect(mocks.navigate).toHaveBeenLastCalledWith({
      to: "/coach",
      search: { section: "training", kind: undefined, view: "plan" },
      replace: true,
    });
  });

  test("shows quiet review offer line on the Coach page, handles skip and failed skip, and hides on offer load error", async () => {
    mocks.notebookTrainingReviewOfferFacts.mockResolvedValueOnce({
      planExists: true,
      firstWeekday: 1,
      newestWeeklyEndDate: null,
      newestMonthlyEndDate: "2026-10-31",
      hasWeekSessionNote: false,
      hasMonthSessionNote: false,
    });

    const store = createTestStore();
    await act(async () => {
      root.render(
        <MantineProvider>
          <Provider store={store}>
            <CoachPage today="2026-11-29" />
          </Provider>
        </MantineProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(host.querySelector('[data-testid="coach-review-offer-bar"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="coach-review-offer-week"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="coach-review-offer-month"]')).toBeNull();

    // Failed skip shows a notice and keeps the offer.
    mocks.notebookSkipTrainingReview.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await act(async () => {
      (
        host.querySelector('[data-testid="coach-review-offer-skip-week"]') as HTMLButtonElement
      ).click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.querySelector('[data-testid="coach-review-offer-skip-error"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="coach-review-offer-week"]')).not.toBeNull();

    // Successful skip re-queries offers and clears the offer line.
    mocks.notebookSkipTrainingReview.mockResolvedValueOnce(undefined);
    mocks.notebookTrainingReviewOfferFacts.mockResolvedValueOnce({
      planExists: true,
      firstWeekday: 1,
      newestWeeklyEndDate: "2026-11-22",
      newestMonthlyEndDate: "2026-10-31",
      hasWeekSessionNote: false,
      hasMonthSessionNote: false,
    });
    await act(async () => {
      (
        host.querySelector('[data-testid="coach-review-offer-skip-week"]') as HTMLButtonElement
      ).click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.querySelector('[data-testid="coach-review-offer-bar"]')).toBeNull();
  });

  test("skipping a period the Coach reviewed meanwhile drops the offer without an error", async () => {
    const facts = (newestWeeklyEndDate: string | null) => ({
      planExists: true,
      firstWeekday: 1,
      newestWeeklyEndDate,
      newestMonthlyEndDate: "2026-10-31",
      hasWeekSessionNote: false,
      hasMonthSessionNote: false,
    });
    mocks.notebookTrainingReviewOfferFacts.mockResolvedValueOnce(facts(null));
    await act(async () => {
      root.render(
        <MantineProvider>
          <Provider store={createTestStore()}>
            <CoachPage today="2026-11-29" />
          </Provider>
        </MantineProvider>,
      );
    });
    await act(async () => {});
    const skip = host.querySelector<HTMLButtonElement>(
      '[data-testid="coach-review-offer-skip-week"]',
    );
    expect(skip).not.toBeNull();
    mocks.notebookSkipTrainingReview.mockRejectedValueOnce(new NotebookCommandError("conflict"));
    mocks.notebookTrainingReviewOfferFacts.mockResolvedValueOnce(facts("2026-11-22"));
    await act(async () => {
      skip?.click();
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    expect(host.querySelector('[data-testid="coach-review-offer-skip-error"]')).toBeNull();
    expect(host.querySelector('[data-testid="coach-review-offer-bar"]')).toBeNull();
  });

  test("failed review offer request logs a warning, shows no offer, and leaves the page unaffected", async () => {
    mocks.notebookTrainingReviewOfferFacts.mockRejectedValueOnce(
      new NotebookCommandError("storage"),
    );
    const store = createTestStore();
    await renderCoach(store);

    expect(mocks.warnSafely).toHaveBeenCalled();
    expect(host.querySelector('[data-testid="coach-review-offer-bar"]')).toBeNull();
    expect(host.querySelector('[data-testid="coach-review-status-text"]')).not.toBeNull();
  });

  test("ignores an older offer response that resolves after a newer skip refresh (item 16)", async () => {
    let resolveFirst!: (value: {
      planExists: boolean;
      firstWeekday: number;
      newestWeeklyEndDate: string | null;
      newestMonthlyEndDate: string | null;
      hasWeekSessionNote: boolean;
      hasMonthSessionNote: boolean;
    }) => void;
    const firstPromise = new Promise<{
      planExists: boolean;
      firstWeekday: number;
      newestWeeklyEndDate: string | null;
      newestMonthlyEndDate: string | null;
      hasWeekSessionNote: boolean;
      hasMonthSessionNote: boolean;
    }>((res) => {
      resolveFirst = res;
    });

    // Initial load resolves with a weekly offer; then user clicks Skip which triggers a second
    // loadReviewOffers; simulate an earlier overlapping offer request resolving last.
    mocks.notebookTrainingReviewOfferFacts
      .mockResolvedValueOnce({
        planExists: true,
        firstWeekday: 1,
        newestWeeklyEndDate: null,
        newestMonthlyEndDate: "2026-10-31",
        hasWeekSessionNote: false,
        hasMonthSessionNote: false,
      })
      .mockReturnValueOnce(firstPromise)
      .mockResolvedValueOnce({
        planExists: true,
        firstWeekday: 1,
        newestWeeklyEndDate: "2026-11-22",
        newestMonthlyEndDate: "2026-10-31",
        hasWeekSessionNote: false,
        hasMonthSessionNote: false,
      });

    const store = createTestStore();
    await act(async () => {
      root.render(
        <MantineProvider>
          <Provider store={store}>
            <CoachPage today="2026-11-29" />
          </Provider>
        </MantineProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.querySelector('[data-testid="coach-review-offer-week"]')).not.toBeNull();

    // First skip kicks off offer request #2 (pending in firstPromise).
    mocks.notebookSkipTrainingReview.mockResolvedValueOnce(undefined);
    await act(async () => {
      (
        host.querySelector('[data-testid="coach-review-offer-skip-week"]') as HTMLButtonElement
      ).click();
      await Promise.resolve();
    });

    // Re-render with a new `today` triggers offer request #3 which resolves immediately with no offer.
    await act(async () => {
      root.render(
        <MantineProvider>
          <Provider store={store}>
            <CoachPage today="2026-11-28" />
          </Provider>
        </MantineProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.querySelector('[data-testid="coach-review-offer-bar"]')).toBeNull();

    // Now the older offer request #2 resolves with the stale un-skipped offer — it MUST be ignored.
    await act(async () => {
      resolveFirst({
        planExists: true,
        firstWeekday: 1,
        newestWeeklyEndDate: null,
        newestMonthlyEndDate: "2026-10-31",
        hasWeekSessionNote: false,
        hasMonthSessionNote: false,
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.querySelector('[data-testid="coach-review-offer-bar"]')).toBeNull();
  });

  test("hides the top quiet offer line while the Training Reviews view is active (item 11)", async () => {
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: null, setupDismissed: true });
    mocks.notebookTrainingReviewOfferFacts.mockResolvedValue({
      planExists: true,
      firstWeekday: 1,
      newestWeeklyEndDate: null,
      newestMonthlyEndDate: "2026-10-31",
      hasWeekSessionNote: false,
      hasMonthSessionNote: false,
    });
    mocks.routeSearch.mockReturnValue({ section: "training", view: "reviews" });

    const store = createTestStore();
    await act(async () => {
      root.render(
        <MantineProvider>
          <Provider store={store}>
            <CoachPage today="2026-11-29" />
          </Provider>
        </MantineProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(host.querySelector('[data-testid="coach-review-offer-bar"]')).toBeNull();
    expect(host.querySelector('[data-testid="training-reviews-offers"]')).not.toBeNull();
  });

  test("a page left open past midnight asks for the offers of the week that has just ended (f-20261215-01)", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      // Sunday evening: the last ended week is the one before.
      vi.setSystemTime(new Date(2026, 11, 13, 23, 59, 0));
      const store = createTestStore();
      await renderCoach(store);
      expect(mocks.notebookTrainingReviewOfferFacts).toHaveBeenLastCalledWith({
        weekStartDate: "2026-11-30",
        weekEndDate: "2026-12-06",
        monthStartDate: "2026-11-01",
        monthEndDate: "2026-11-30",
      });

      await act(async () => {
        vi.advanceTimersByTime(2 * 60_000);
      });
      await act(async () => {});

      expect(mocks.notebookTrainingReviewOfferFacts).toHaveBeenLastCalledWith({
        weekStartDate: "2026-12-07",
        weekEndDate: "2026-12-13",
        monthStartDate: "2026-11-01",
        monthEndDate: "2026-11-30",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  test("clicking top offer bar 'Review last week' opens dialog, and saving closes it, reloads Reviews list and refreshes offers (item 6b)", async () => {
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: null, setupDismissed: true });
    mocks.notebookTrainingReviewOfferFacts
      .mockResolvedValueOnce({
        planExists: true,
        firstWeekday: 1,
        newestWeeklyEndDate: null,
        newestMonthlyEndDate: null,
        hasWeekSessionNote: false,
        hasMonthSessionNote: false,
      })
      .mockResolvedValueOnce({
        planExists: true,
        firstWeekday: 1,
        newestWeeklyEndDate: "2026-11-22",
        newestMonthlyEndDate: null,
        hasWeekSessionNote: false,
        hasMonthSessionNote: false,
      })
      .mockResolvedValue({
        planExists: true,
        firstWeekday: 1,
        newestWeeklyEndDate: "2026-11-22",
        newestMonthlyEndDate: "2026-10-31",
        hasWeekSessionNote: false,
        hasMonthSessionNote: false,
      });
    mocks.notebookCreateTrainingReview.mockResolvedValue({
      id: "rev-saved-1",
      periodKind: "week",
      startDate: "2026-11-16",
      endDate: "2026-11-22",
      answers: [],
      ratings: [],
      factsJson: null,
      createdAt: 1,
      updatedAt: 1,
    });
    mocks.notebookListTrainingReviews.mockResolvedValue({ reviews: [], total: 0 });

    const flushAll = async () => {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
    };

    const store = createTestStore();
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <Provider store={store}>
            <CoachPage today="2026-11-29" />
          </Provider>
        </MantineProvider>,
      );
    });
    await flushAll();

    // 1. Click top offer bar's "Review last week" -> dialog opens.
    expect(mocks.notebookTrainingReviewOfferFacts).toHaveBeenCalledTimes(1);
    await act(async () => {
      (
        host.querySelector('[data-testid="coach-review-offer-start-week"]') as HTMLButtonElement
      ).click();
    });
    await flushAll();
    expect(document.querySelector('[data-testid="training-review-dialog"]')).not.toBeNull();

    // Save -> closes dialog and asks for offers again.
    await act(async () => {
      (
        document.querySelector('[data-testid="training-review-save-button"]') as HTMLButtonElement
      ).click();
    });
    await flushAll();
    expect(mocks.notebookCreateTrainingReview).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-testid="training-review-dialog"]')).toBeNull();
    expect(mocks.notebookTrainingReviewOfferFacts).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[data-testid="coach-review-offer-week"]')).toBeNull();

    // 2. Switch to Training -> Reviews (list loads once), open monthly review, save -> reloads list AND refreshes offers.
    mocks.routeSearch.mockReturnValue({ section: "training", view: "reviews" });
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <Provider store={store}>
            <CoachPage today="2026-11-29" />
          </Provider>
        </MantineProvider>,
      );
    });
    await flushAll();
    expect(mocks.notebookListTrainingReviews).toHaveBeenCalledTimes(1);

    await act(async () => {
      (
        host.querySelector(
          '[data-testid="training-reviews-offer-start-month"]',
        ) as HTMLButtonElement
      ).click();
    });
    await flushAll();
    expect(document.querySelector('[data-testid="training-review-dialog"]')).not.toBeNull();

    await act(async () => {
      (
        document.querySelector('[data-testid="training-review-save-button"]') as HTMLButtonElement
      ).click();
    });
    await flushAll();
    expect(document.querySelector('[data-testid="training-review-dialog"]')).toBeNull();
    expect(mocks.notebookListTrainingReviews).toHaveBeenCalledTimes(2);
    expect(mocks.notebookTrainingReviewOfferFacts).toHaveBeenCalledTimes(3);
  });

  test("a link to kind=coachNote lands on the Profile section, where the Coach's notes are (step 21)", async () => {
    mocks.routeSearch.mockReturnValue({ section: "notebook", kind: "coachNote" });
    const store = createTestStore();

    await renderCoach(store);
    await act(async () => {});
    await act(async () => {});

    expect(host.querySelector('[data-testid="coach-notebook-section"]')).toBeNull();
    expect(store.get(coachSectionAtom)).toBe("profile");
    expect(store.get(coachProfileViewAtom)).toBe("notes");
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: "/coach",
      search: { section: "profile", kind: undefined, view: undefined },
      replace: true,
    });
  });

  test.each([
    { available: true, shown: "coach-profile-tab-notes" },
    { available: false, shown: "coach-profile-tab-about" },
  ])(
    "a remembered notes tab shows only while the Coach is available ($available)",
    async ({ available, shown }) => {
      mocks.routeSearch.mockReturnValue({ section: "profile" });
      mocks.coachAvailable.mockResolvedValue(available);
      mocks.notebookGetPlayerProfile.mockResolvedValue({ fields: [] });
      const store = createTestStore();
      store.set(coachProfileViewAtom, "notes");

      await renderCoach(store);
      await act(async () => {});
      await act(async () => {});

      expect(
        [...host.querySelectorAll('[data-testid^="coach-profile-tab-"][aria-selected="true"]')].map(
          (tab) => tab.getAttribute("data-testid"),
        ),
      ).toEqual([shown]);
      expect(host.querySelector('[data-testid="coach-profile"]') !== null).toBe(!available);
      // The choice itself stays, for when the Coach is available again.
      expect(store.get(coachProfileViewAtom)).toBe("notes");
    },
  );

  test("a remembered Coach-notes kind opens the Notebook on Principles", async () => {
    mocks.routeSearch.mockReturnValue({ section: "notebook" });
    const store = createTestStore();
    store.set(coachNotebookKindAtom, "coachNote");

    await renderCoach(store);
    await act(async () => {});
    await act(async () => {});

    expect(host.querySelector('[data-testid="notebook-tab-coachNote"]')).toBeNull();
    expect(
      host.querySelector('[data-testid="notebook-tab-principle"]')?.getAttribute("aria-selected"),
    ).toBe("true");
  });
});

describe("the import dialogs outlive the page", () => {
  test("leaving the Coach page closes no import dialog: the root layout's host decides (f-20261229-24)", async () => {
    const { noteImportOpenAtom } = await import("@/state/importDialogs");
    const store = createTestStore();
    await renderCoach(store);
    store.set(noteImportOpenAtom, true);
    await act(async () => root.unmount());
    root = createRoot(host);
    expect(store.get(noteImportOpenAtom)).toBe(true);
  });
});
