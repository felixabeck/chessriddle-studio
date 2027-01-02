import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { GameListQuery, NormalizedGame, PersonalGameNoteProposal } from "@/bindings";
import { CoachCommandError, NotebookCommandError } from "@/platform/coach";
import { lex } from "@/state/tests/lexPgn";
import { installMatchMediaStub } from "@/tests/matchMedia";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const COMMENT = "I wanted to attack the king but forgot my development.";

const mocks = vi.hoisted(() => ({
  categories: vi.fn(),
  getGames: vi.fn(),
  getDbGame: vi.fn(),
  notesExist: vi.fn(),
  readGame: vi.fn(),
  saveNotes: vi.fn(),
  loadGameSources: vi.fn(),
  navigate: vi.fn(),
  showPageTab: vi.fn(),
  gate: { current: "ready" as "ready" | "none" },
  chosen: {
    current: { handle: "conn-1", label: "OpenAI" } as { handle: string; label: string } | null,
  },
}));

vi.mock("@/platform/native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/native")>()),
  warn: vi.fn(async () => {}),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
    i18n: { language: "en-US" },
  }),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => mocks.navigate,
}));

vi.mock("@/components/tabs/TabCommands", () => ({
  useTabCommands: () => ({ showPageTab: mocks.showPageTab }),
}));

vi.mock("@/utils/coach/gameSources", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/coach/gameSources")>()),
  loadGameSources: mocks.loadGameSources,
}));

vi.mock("@/components/panels/coach/AiModelSelection", () => ({
  useAiModelSelection: () => ({
    connectionsState: { status: "ready", connections: [] },
    connections: [{ handle: "conn-1" }],
    reloadConnections: vi.fn(),
    chosen: {
      connection: mocks.chosen.current,
      model: mocks.chosen.current ? { id: "gpt-test", name: "GPT Test" } : null,
      effort: null,
    },
    reconnect: undefined,
  }),
  aiSelectionHint: () => null,
  AiModelButton: () => <div data-testid="mock-model-button" />,
  AiConnectionGate: ({
    children,
    noConnectionText,
  }: {
    children: ReactNode;
    noConnectionText: string;
  }) =>
    mocks.gate.current === "none" ? (
      <div data-testid="mock-gate-none">{noConnectionText}</div>
    ) : (
      <>{children}</>
    ),
}));

// Every command the dialog calls is recorded, so a test can prove nothing else was sent.
const called: string[] = [];
vi.mock("@/platform/tauri", () => ({
  tauri: new Proxy(
    {},
    {
      get: (_target, command: string) => {
        if (command === "then") return undefined;
        return (...args: unknown[]) => {
          called.push(command);
          if (command === "notebookListMistakeCategories") return mocks.categories(...args);
          if (command === "getGames") return mocks.getGames(...args);
          if (command === "getDbGame") return mocks.getDbGame(...args);
          if (command === "lexPgn") return Promise.resolve(lex(args[0] as string));
          if (command === "notebookGameNotesExist") return mocks.notesExist(...args);
          if (command === "coachReadGameNote") return mocks.readGame(...args);
          if (command === "notebookSaveGameNotes") return mocks.saveNotes(...args);
          throw new Error(`unexpected command ${command}`);
        };
      },
    },
  ),
}));

const { GameNoteImportDialog } = await import("./GameNoteImportDialog");
const { gameImportLastSourceAtom } = await import("@/state/gameNoteImport");
const { gameNoteImportOpenAtom } = await import("@/state/importDialogs");
const { askChangedForm, hasChangedForm } = await import("@/state/openForms");
const { PERSONAL_COACH_NOTICE_ACCEPTED_KEY, personalCoachNoticeAcceptedAtom } =
  await import("@/state/personalCoach");
const { ownGamesIdentityAtom, sessionsAtom } = await import("@/state/atoms");
const { coachGamesViewAtom, coachNotebookRevisionAtom, coachSectionAtom } =
  await import("./coachPageState");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
// jsdom has no layout: the source select scrolls its chosen option into view when it opens.
Element.prototype.scrollIntoView ??= function scrollIntoView() {};
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

let host: HTMLDivElement;
let root: Root;
let store: ReturnType<typeof createStore>;

const DATABASE = { kind: "file", path: "/games/mine.db3" };

/** One game of the source: the user's (White, "Me"), its comment and its distinct moves. */
function row(id: number, { white = "Me", comment = COMMENT } = {}): NormalizedGame {
  const shuffle = "Nf3 Nf6 Ng1 Ng8 ".repeat(id);
  return {
    id,
    fen: START,
    event: "Club",
    event_id: 1,
    site: "",
    site_id: 1,
    date: `2026.10.${String(10 + id).padStart(2, "0")}`,
    white,
    white_id: 1,
    black: `Rival ${id}`,
    black_id: 2,
    result: "1-0",
    moves: `${shuffle}e4 {${comment}} e5`,
  } as NormalizedGame;
}

function serveRows(rows: NormalizedGame[]) {
  mocks.getGames.mockImplementation(async (_db: unknown, query: GameListQuery) => {
    const page = query.options?.page ?? 1;
    const pageSize = query.options?.pageSize ?? 100;
    return { data: rows.slice((page - 1) * pageSize, page * pageSize), count: null };
  });
  mocks.getDbGame.mockImplementation(async (_db: unknown, id: number) => ({
    kind: "found",
    game: rows.find((item) => item.id === id),
  }));
}

/** A marked source and the name "Me" added by hand. */
function markedSource() {
  store.set(ownGamesIdentityAtom, {
    names: ["Me"],
    sources: [{ kind: "collection", id: "col-1" }],
    excluded: [],
  });
  mocks.loadGameSources.mockResolvedValue({
    collectionsSupported: true,
    collections: [collection("col-1", null)],
    databases: [],
    unread: [],
  });
}

function collection(id: string, account: unknown) {
  return {
    id,
    name: "My games file",
    file: { id: "f" },
    database: DATABASE,
    account,
    status: "ready",
    generation: "1",
    omitted: 0,
    retiredDatabase: null,
    fetchSinceMs: null,
  };
}

const SECOND = { kind: "file", path: "/games/club.db3" };

/** Two marked sources: "My games file" (col-1) first, "Club games" (col-2) second. */
function twoSources() {
  store.set(ownGamesIdentityAtom, {
    names: ["Me"],
    sources: [
      { kind: "collection", id: "col-1" },
      { kind: "collection", id: "col-2" },
    ],
    excluded: [],
  });
  mocks.loadGameSources.mockResolvedValue({
    collectionsSupported: true,
    collections: [
      collection("col-1", null),
      { ...collection("col-2", null), name: "Club games", database: SECOND },
    ],
    databases: [],
    unread: [],
  });
}

/** A native call that runs until its reservation is cancelled, then rejects as cancelled. */
function untilCancelled(signal: AbortSignal | undefined): Promise<never> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(new CoachCommandError("cancelled")));
  });
}

const proposal = (text: string): PersonalGameNoteProposal => ({
  conclusion: `Conclusion: ${text}`,
  takeaways: [{ moveNumber: 99, side: "white", category: "Missed tactic", text }],
  shortened: false,
});

/** Opens the Coach page. */
const onShow = vi.fn();

/** Renders the dialog as the root layout does: `shown` is whether the Coach page is shown. */
async function render(shown: boolean) {
  await act(async () =>
    root.render(
      <Provider store={store}>
        <MantineProvider env="test">
          <GameNoteImportDialog shown={shown} onShow={onShow} />
        </MantineProvider>
      </Provider>,
    ),
  );
  await settle();
}

async function show() {
  store.set(gameNoteImportOpenAtom, true);
  await render(true);
}

/** Another page is shown, as a game link or the Coach does it. */
const leaveCoachPage = () => render(false);
const returnToCoachPage = () => render(true);
/** Whether any dialog is on screen: a closed Mantine modal leaves its empty root behind. */
const dialogShown = () => document.querySelector('[role="dialog"]') !== null;

async function settle() {
  for (let index = 0; index < 20; index++) await act(async () => {});
}

/** Lets the listing's and the calls' promises run until `testId` is shown (or 3 s pass). */
async function waitFor(testId: string) {
  for (let index = 0; index < 300 && !query(testId); index++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  if (!query(testId)) throw new Error(`${testId} was not shown`);
}

const query = (testId: string) => document.querySelector(`[data-testid="${testId}"]`);
const queryAll = (testId: string) => [...document.querySelectorAll(`[data-testid="${testId}"]`)];

async function click(testId: string, index = 0) {
  const element = queryAll(testId)[index] as HTMLElement | undefined;
  if (!element) throw new Error(`${testId} is not shown`);
  await act(async () => element!.click());
  await settle();
}

async function type(testId: string, value: string, index = 0) {
  const field = queryAll(testId)[index] as HTMLTextAreaElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function closeDialog() {
  const close = document.querySelector(
    '[data-testid="game-import-dialog"] .mantine-Modal-close',
  ) as HTMLElement | null;
  expect(close).not.toBeNull();
  await act(async () => close!.click());
  await settle();
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  store = createStore();
  localStorage.removeItem("coach-game-import-last-source");
  localStorage.removeItem("coach-game-import-read-games-v1");
  store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
  store.set(sessionsAtom, []);
  mocks.gate.current = "ready";
  mocks.chosen.current = { handle: "conn-1", label: "OpenAI" };
  mocks.categories.mockReset().mockResolvedValue([
    { id: "cat-1", name: "Missed tactic", sortOrder: 0 },
    { id: "cat-2", name: "Time trouble", sortOrder: 1 },
  ]);
  mocks.getGames.mockReset();
  mocks.getDbGame.mockReset();
  mocks.notesExist.mockReset().mockImplementation(async (keys: string[]) => keys.map(() => false));
  mocks.readGame.mockReset();
  mocks.saveNotes.mockReset();
  mocks.loadGameSources.mockReset();
  mocks.navigate.mockReset();
  called.length = 0;
  markedSource();
  serveRows([row(1), row(2), row(3, { white: "Someone" })]);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = "";
});

describe("choosing the games (H1)", () => {
  test("without a connection it shows the gate's text and reads nothing", async () => {
    mocks.gate.current = "none";
    await show();
    expect(query("mock-gate-none")?.textContent).toBe("Coach.GameImport.NoConnection");
    expect(called).toEqual([]);
  });

  test("a connection accepted only under the earlier notice text keeps the personal coach off", async () => {
    // A fresh store reads the acceptances from storage: only the earlier key holds this one.
    localStorage.removeItem(PERSONAL_COACH_NOTICE_ACCEPTED_KEY);
    localStorage.setItem("personal-coach-notice-accepted-v8", JSON.stringify(["conn-1"]));
    store = createStore();
    markedSource();
    try {
      await show();
      expect(query("game-import-coach-off")?.textContent).toContain(
        'Coach.GameImport.CoachOff:{"provider":"OpenAI"}',
      );
      expect(called).toEqual([]);
    } finally {
      localStorage.removeItem("personal-coach-notice-accepted-v8");
    }
  });

  test("the kinds of mistake failing to load show a retry and no reading; a damaged store has none", async () => {
    mocks.categories.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await show();
    expect(query("game-import-categories-failed")).not.toBeNull();
    expect(called).toEqual(["notebookListMistakeCategories"]);
    await click("game-import-categories-retry");
    await waitFor("game-import-ready");

    act(() => root.unmount());
    root = createRoot(host);
    store.set(gameNoteImportOpenAtom, false);
    mocks.categories.mockRejectedValueOnce(new NotebookCommandError("damaged"));
    called.length = 0;
    await show();
    expect(query("game-import-categories-failed")).not.toBeNull();
    expect(query("game-import-categories-retry")).toBeNull();
    expect(called).toEqual(["notebookListMistakeCategories"]);
  });

  test("without a name or a source it says so and links to My games", async () => {
    store.set(ownGamesIdentityAtom, { names: [], sources: [], excluded: [] });
    mocks.loadGameSources.mockResolvedValue({
      collectionsSupported: true,
      collections: [],
      databases: [],
      unread: [],
    });
    await show();
    await waitFor("game-import-no-games");
    expect(query("game-import-no-games")?.textContent).toContain("Coach.GameImport.NoNames");
    await click("game-import-open-my-games");
    expect(store.get(coachSectionAtom)).toBe("games");
    expect(store.get(coachGamesViewAtom)).toBe("setup");
    // "My games" is the Coach page's first section, the route without a section.
    expect(mocks.navigate).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "/coach",
        search: expect.objectContaining({ section: undefined }),
      }),
    );
    expect(store.get(gameNoteImportOpenAtom)).toBe(false);
    expect(called).not.toContain("getGames");
  });

  test("a connected account without anything added by hand counts as a name and a source", async () => {
    store.set(ownGamesIdentityAtom, { names: [], sources: [], excluded: [] });
    store.set(sessionsAtom, [
      {
        lichess: { handle: "token-1", username: "Me", account: { id: "me" } as never },
        updatedAt: 1,
      },
    ]);
    mocks.loadGameSources.mockResolvedValue({
      collectionsSupported: true,
      collections: [collection("col-account", { site: "lichess", username: "Me" })],
      databases: [],
      unread: [],
    });
    await show();
    await waitFor("game-import-qualify");
    expect(query("game-import-no-games")).toBeNull();
    expect(query("game-import-qualify")?.textContent).toBe('Coach.GameImport.Qualify:{"count":2}');
  });

  test("the counts and the button that names the provider; nothing is sent before it", async () => {
    await show();
    await waitFor("game-import-qualify");
    expect(query("game-import-qualify")?.textContent).toBe('Coach.GameImport.Qualify:{"count":2}');
    expect(query("game-import-looked-at")?.textContent).toContain(
      'Coach.GameImport.LookedAt:{"count":3}',
    );
    expect(query("game-import-left-notOwn")).not.toBeNull();
    expect(query("game-import-read")?.textContent).toBe(
      'Coach.GameImport.Read:{"count":2,"provider":"OpenAI"}',
    );
    expect(called).not.toContain("coachReadGameNote");
    expect(mocks.readGame).not.toHaveBeenCalled();
  });

  test("a failed listing shows its error with a retry", async () => {
    mocks.getGames.mockRejectedValue({
      tag: "backend-error",
      category: "io",
      message: "I/O failure",
    });
    await show();
    await waitFor("game-import-scan-failed");
    expect(query("game-import-scan-failed")?.textContent).toContain(
      "Coach.GameImport.ListingFailed Common.ConfirmationError.unexpected",
    );
    serveRows([row(1)]);
    await click("game-import-scan-retry");
    await waitFor("game-import-qualify");
    expect(query("game-import-qualify")?.textContent).toBe('Coach.GameImport.Qualify:{"count":1}');
  });

  test("a damaged store while checking for notes is named without a retry", async () => {
    mocks.notesExist.mockRejectedValue(new NotebookCommandError("damaged"));
    await show();
    await waitFor("game-import-scan-failed");
    expect(query("game-import-scan-failed")?.textContent).toContain("Coach.GameImport.NotesFailed");
    expect(query("game-import-scan-retry")).toBeNull();
    expect(query("game-import-read")).toBeNull();
  });

  test("Cancel during the listing closes the dialog and ends the running read", async () => {
    let signal: AbortSignal | undefined;
    mocks.getDbGame.mockImplementation(
      (_db: unknown, _id: number, _linked: null, options: { signal?: AbortSignal }) => {
        signal = options.signal;
        return untilCancelled(options.signal);
      },
    );
    await show();
    await waitFor("game-import-scanning");
    for (let index = 0; index < 100 && !signal; index++) await settle();
    await click("game-import-cancel");
    expect(signal?.aborted).toBe(true);
    expect(store.get(gameNoteImportOpenAtom)).toBe(false);
    expect(mocks.notesExist).not.toHaveBeenCalled();
  });
});

describe("leaving the Coach page before a run", () => {
  test("the dialog closes, its listing ends, and coming back reads no source", async () => {
    let signal: AbortSignal | undefined;
    mocks.getDbGame.mockImplementation(
      (_db: unknown, _id: number, _linked: null, options: { signal?: AbortSignal }) => {
        signal = options.signal;
        return untilCancelled(options.signal);
      },
    );
    await show();
    await waitFor("game-import-scanning");
    for (let index = 0; index < 100 && !signal; index++) await settle();
    await leaveCoachPage();
    expect(signal?.aborted).toBe(true);
    expect(store.get(gameNoteImportOpenAtom)).toBe(false);
    called.length = 0;
    await returnToCoachPage();
    expect(dialogShown()).toBe(false);
    expect(called).toEqual([]);
  });
});

describe("choosing the games (H1), failures and switching", () => {
  test("a refused note query shows the dialog's sentence without the form's field text", async () => {
    mocks.notesExist.mockRejectedValue(new NotebookCommandError("invalidInput"));
    await show();
    await waitFor("game-import-scan-failed");
    expect(query("game-import-scan-failed")?.textContent).toContain("Coach.GameImport.NotesFailed");
    expect(query("game-import-scan-failed")?.textContent).not.toContain(
      "Coach.Notebook.Error.InvalidInput",
    );
    expect(query("game-import-scan-retry")).not.toBeNull();
  });

  test("choosing another source ends the running listing, and its late results change nothing", async () => {
    const second = { kind: "file", path: "/games/club.db3" };
    store.set(ownGamesIdentityAtom, {
      names: ["Me"],
      sources: [
        { kind: "collection", id: "col-1" },
        { kind: "collection", id: "col-2" },
      ],
      excluded: [],
    });
    mocks.loadGameSources.mockResolvedValue({
      collectionsSupported: true,
      collections: [
        collection("col-1", null),
        { ...collection("col-2", null), name: "Club games", database: second },
      ],
      databases: [],
      unread: [],
    });
    let firstSignal: AbortSignal | undefined;
    mocks.getDbGame.mockImplementation(
      (db: unknown, id: number, _linked: null, options: { signal?: AbortSignal }) => {
        if (db === DATABASE) {
          firstSignal = options.signal;
          return untilCancelled(options.signal);
        }
        return Promise.resolve({ kind: "found", game: row(id) });
      },
    );
    await show();
    await waitFor("game-import-scanning");
    for (let index = 0; index < 100 && !firstSignal; index++) await settle();
    const input = query("game-import-source-select") as HTMLInputElement;
    await act(async () => input.click());
    await settle();
    const option = [...document.querySelectorAll('[role="option"]')].find(
      (element) => element.textContent === "Club games",
    ) as HTMLElement | undefined;
    if (!option) throw new Error("the second source is not offered");
    await act(async () => option.click());
    await waitFor("game-import-qualify");
    expect(firstSignal?.aborted).toBe(true);
    expect(query("game-import-qualify")?.textContent).toBe('Coach.GameImport.Qualify:{"count":2}');
  });
});

describe("the source the dialog opens on (step 8, R2.4)", () => {
  const shownSource = () => (query("game-import-source-select") as HTMLInputElement).value;

  test("it opens on the source the player last read from, and no hint shows beside games to read", async () => {
    twoSources();
    store.set(gameImportLastSourceAtom, "collection:col-2");
    await show();
    await waitFor("game-import-qualify");
    expect(shownSource()).toBe("Club games");
    expect(mocks.getGames.mock.calls[0][0]).toBe(SECOND);
    // Another source is listed, but this one has games to read: no hint.
    expect(query("game-import-qualify")?.textContent).not.toBe("Coach.GameImport.NoneQualify");
    expect(query("game-import-choose-other")).toBeNull();
  });

  test("an unknown or no longer listed source falls back to the first, and the stored value stays", async () => {
    twoSources();
    store.set(gameImportLastSourceAtom, "collection:gone");
    await show();
    await waitFor("game-import-qualify");
    expect(shownSource()).toBe("My games file");
    expect(store.get(gameImportLastSourceAtom)).toBe("collection:gone");
  });

  test("starting the reading remembers the source read from", async () => {
    mocks.readGame.mockImplementation((_input: unknown, options: { signal?: AbortSignal }) =>
      untilCancelled(options.signal),
    );
    await show();
    await waitFor("game-import-read");
    expect(store.get(gameImportLastSourceAtom)).toBeNull();
    await click("game-import-read");
    expect(store.get(gameImportLastSourceAtom)).toBe("collection:col-1");
  });

  test("a source without a game to read adds a hint only when another source is listed", async () => {
    serveRows([]);
    twoSources();
    await show();
    await waitFor("game-import-qualify");
    expect(query("game-import-qualify")?.textContent).toBe("Coach.GameImport.NoneQualify");
    expect(query("game-import-choose-other")?.textContent).toBe("Coach.GameImport.ChooseOther");
  });

  test("with a single source the empty line has no hint", async () => {
    serveRows([]);
    await show();
    await waitFor("game-import-qualify");
    expect(query("game-import-qualify")?.textContent).toBe("Coach.GameImport.NoneQualify");
    expect(query("game-import-choose-other")).toBeNull();
  });
});

describe("reading the games (H2)", () => {
  test("each game is sent with its text, side and the kinds of mistake; Stop ends the running call and opens the review", async () => {
    let second: AbortSignal | undefined;
    mocks.readGame
      .mockResolvedValueOnce(proposal("first"))
      .mockImplementationOnce((_input: unknown, options: { signal: AbortSignal }) => {
        second = options.signal;
        return untilCancelled(options.signal);
      });
    await show();
    await waitFor("game-import-read");
    await click("game-import-read");
    await waitFor("game-import-progress");
    for (let index = 0; index < 50 && mocks.readGame.mock.calls.length < 2; index++) await settle();
    expect(mocks.readGame).toHaveBeenCalledTimes(2);
    const [input] = mocks.readGame.mock.calls[0];
    expect(input).toMatchObject({
      connection: "conn-1",
      model: "gpt-test",
      language: "en-US",
      userSide: "white",
      categories: ["Missed tactic", "Time trouble"],
    });
    expect(input.game).toContain(COMMENT);
    expect(query("game-import-progress")?.textContent).toBe(
      'Coach.GameImport.Progress:{"number":2,"total":2}',
    );
    await click("game-import-stop");
    expect(second?.aborted).toBe(true);
    expect(query("game-import-review")).not.toBeNull();
    expect(query("game-import-stopped")?.textContent).toContain("Coach.GameImport.Review.Stopped");
    expect(queryAll("game-import-proposal")).toHaveLength(1);
  });

  test("closing during a run asks once; on yes the call ends, no further game is asked and a late answer is ignored", async () => {
    let resolveFirst: (value: PersonalGameNoteProposal) => void = () => {};
    let signal: AbortSignal | undefined;
    mocks.readGame.mockImplementationOnce(
      (_input: unknown, options: { signal: AbortSignal }) =>
        new Promise((resolve) => {
          signal = options.signal;
          // The native command answers late, after its reservation was cancelled.
          resolveFirst = resolve;
        }),
    );
    await show();
    await waitFor("game-import-read");
    await click("game-import-read");
    await closeDialog();
    expect(query("game-import-discard-confirm")).not.toBeNull();
    expect(store.get(gameNoteImportOpenAtom)).toBe(true);
    await click("game-import-discard-confirm");
    expect(signal?.aborted).toBe(true);
    expect(store.get(gameNoteImportOpenAtom)).toBe(false);
    await act(async () => resolveFirst(proposal("late")));
    await settle();
    expect(mocks.readGame).toHaveBeenCalledTimes(1);
  });

  test("leaving the Coach page hides the run, which reads on; coming back shows its review (f-20261229-24)", async () => {
    const pending: Array<{ signal: AbortSignal; answer: (text: string) => void }> = [];
    mocks.readGame.mockImplementation(
      (_input: unknown, options: { signal: AbortSignal }) =>
        new Promise((resolve) => {
          pending.push({ signal: options.signal, answer: (text) => resolve(proposal(text)) });
        }),
    );
    await show();
    await waitFor("game-import-read");
    await click("game-import-read");
    await leaveCoachPage();
    expect(dialogShown()).toBe(false);
    expect(pending[0].signal.aborted).toBe(false);
    await act(async () => pending[0].answer("first"));
    await settle();
    expect(pending).toHaveLength(2);
    await act(async () => pending[1].answer("second"));
    await settle();
    await returnToCoachPage();
    expect(queryAll("game-import-conclusion").map((conclusion) => conclusion.textContent)).toEqual([
      "Conclusion: first",
      "Conclusion: second",
    ]);
    expect(pending).toHaveLength(2);
    await click("game-import-edit");
    await type("game-import-editor-conclusion", "Half typed");
    await leaveCoachPage();
    await returnToCoachPage();
    expect((query("game-import-editor-conclusion") as HTMLTextAreaElement).value).toBe(
      "Half typed",
    );
  });

  test("while Discard? is open no game is sent; Go back asks the interrupted game again and reads on", async () => {
    const pending: Array<{ signal: AbortSignal; answer: (text: string) => void }> = [];
    // The native command settles late, whatever its reservation says.
    mocks.readGame.mockImplementation(
      (_input: unknown, options: { signal: AbortSignal }) =>
        new Promise((resolve) => {
          pending.push({
            signal: options.signal,
            answer: (text) => resolve(proposal(text)),
          });
        }),
    );
    await show();
    await waitFor("game-import-read");
    await click("game-import-read");
    expect(pending).toHaveLength(1);
    await closeDialog();
    expect(pending[0].signal.aborted).toBe(true);
    await act(async () => pending[0].answer("ended"));
    await settle();
    expect(pending).toHaveLength(1);
    await click("game-import-discard-keep");
    expect(pending).toHaveLength(2);
    expect(mocks.readGame.mock.calls[1][0]).toEqual(mocks.readGame.mock.calls[0][0]);
    await act(async () => pending[1].answer("first"));
    await settle();
    expect(pending).toHaveLength(3);
    await act(async () => pending[2].answer("second"));
    await settle();
    expect(queryAll("game-import-conclusion").map((conclusion) => conclusion.textContent)).toEqual([
      "Conclusion: first",
      "Conclusion: second",
    ]);
  });

  test("a game that fails alone is listed with the dialog's own text; another code stops the run with its line", async () => {
    serveRows([row(1), row(2), row(3), row(4)]);
    mocks.readGame
      .mockRejectedValueOnce(new CoachCommandError("proposalsUnreadable"))
      .mockResolvedValueOnce(proposal("second"))
      .mockRejectedValueOnce(new CoachCommandError("rateLimited"));
    await show();
    await waitFor("game-import-read");
    await click("game-import-read");
    await waitFor("game-import-review");
    expect(mocks.readGame).toHaveBeenCalledTimes(3);
    expect(query("game-import-not-read")?.textContent).toContain(
      "Coach.GameImport.Error.ProposalsUnreadable",
    );
    expect(query("game-import-stopped")?.textContent).toContain(
      "Coach.GameImport.Review.StoppedByError",
    );
    expect(query("game-import-stopped")?.textContent).toContain(
      'Coach.GameImport.Review.Unread:{"count":2}',
    );
  });
});

describe("the review (H3)", () => {
  async function review() {
    mocks.readGame
      .mockResolvedValueOnce(proposal("first"))
      .mockResolvedValueOnce({ conclusion: "", takeaways: [], shortened: false });
    await show();
    await waitFor("game-import-read");
    await click("game-import-read");
    await waitFor("game-import-review");
  }

  test("a takeaway whose move the main line lacks is for the whole game; the lists below are shown", async () => {
    await review();
    expect(queryAll("game-import-proposal")).toHaveLength(1);
    expect(query("game-import-takeaway-move")?.textContent).toBe(
      "Coach.Notebook.GameNote.WholeGame",
    );
    expect(query("game-import-takeaway-category")?.textContent).toBe("Missed tactic");
    expect(query("game-import-nothing")?.textContent).toContain(
      'Coach.GameImport.Review.Nothing:{"count":1}',
    );
    expect(query("game-import-counts")).not.toBeNull();
  });

  test("a proposal that lost text to a bound says so, a whole one does not (f-20261224-75)", async () => {
    mocks.readGame
      .mockResolvedValueOnce({ ...proposal("first"), shortened: true })
      .mockResolvedValueOnce(proposal("second"));
    await show();
    await waitFor("game-import-read");
    await click("game-import-read");
    await waitFor("game-import-review");
    expect(
      queryAll("game-import-proposal").map(
        (card) => card.querySelector('[data-testid="game-import-shortened"]')?.textContent,
      ),
    ).toEqual(["Coach.GameImport.Review.Shortened", undefined]);
  });

  test("the editor refuses a text over its bound with the reason beside the field", async () => {
    await review();
    await click("game-import-edit");
    await type("game-import-editor-takeaway-text", "x".repeat(1025));
    expect((query("game-import-editor-done") as HTMLButtonElement).disabled).toBe(true);
    expect(query("game-import-editor")?.textContent).toContain(
      "Coach.Notebook.GameNote.Validation.TakeawayTooLarge",
    );
    await type("game-import-editor-takeaway-text", "");
    expect(query("game-import-editor")?.textContent).toContain(
      "Coach.Notebook.GameNote.Validation.TakeawayRequired",
    );
    await type("game-import-editor-conclusion", "c".repeat(4097));
    expect(query("game-import-editor")?.textContent).toContain(
      "Coach.Notebook.GameNote.Validation.ConclusionTooLarge",
    );
  });

  test("a proposal edited down to nothing is switched off and its switch cannot turn it on", async () => {
    await review();
    const include = () => query("game-import-include") as HTMLInputElement;
    expect(include().checked).toBe(true);
    await act(async () => include().click());
    expect(include().checked).toBe(false);
    await act(async () => include().click());
    expect(include().checked).toBe(true);
    await click("game-import-edit");
    await type("game-import-editor-conclusion", "");
    await click("game-import-editor-remove");
    await click("game-import-editor-done");
    expect(include().checked).toBe(false);
    expect(include().disabled).toBe(true);
    expect(query("game-import-proposal-empty")).not.toBeNull();
  });

  test("leaving the Coach page hides the question about discarding too", async () => {
    await review();
    await closeDialog();
    expect(query("game-import-discard-confirm")).not.toBeNull();
    await leaveCoachPage();
    expect(dialogShown()).toBe(false);
    await returnToCoachPage();
    expect(query("game-import-discard-confirm")).not.toBeNull();
  });

  test("a quit away from the Coach page opens it with the question and goes on after Discard", async () => {
    await review();
    await leaveCoachPage();
    onShow.mockClear();
    const quit = vi.fn();
    await act(async () => void askChangedForm(quit));
    expect(onShow).toHaveBeenCalledOnce();
    await returnToCoachPage();
    await click("game-import-discard-confirm");
    expect(quit).toHaveBeenCalledOnce();
    expect(hasChangedForm()).toBe(false);
    expect(store.get(gameNoteImportOpenAtom)).toBe(false);
  });

  test("closing with proposals in the review asks once", async () => {
    await review();
    onShow.mockClear();
    await closeDialog();
    expect(onShow).not.toHaveBeenCalled();
    expect(query("game-import-discard-keep")).not.toBeNull();
    await click("game-import-discard-keep");
    expect(store.get(gameNoteImportOpenAtom)).toBe(true);
    expect(query("game-import-review")).not.toBeNull();
  });
});

describe("saving (H3)", () => {
  async function reviewTwo() {
    mocks.readGame
      .mockResolvedValueOnce(proposal("first"))
      .mockResolvedValueOnce(proposal("second"));
    await show();
    await waitFor("game-import-read");
    await click("game-import-read");
    await waitFor("game-import-review");
  }

  test("saves the switched-on notes in one call, holds the button and the dialog meanwhile, then reloads the Game notes tab", async () => {
    let finish: (value: { saved: number; leftOut: number }) => void = () => {};
    mocks.saveNotes.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await reviewTwo();
    const switches = queryAll("game-import-include") as HTMLInputElement[];
    await act(async () => switches[1].click());
    expect(query("game-import-save")?.textContent).toBe('Coach.GameImport.Save:{"count":1}');
    const revision = store.get(coachNotebookRevisionAtom);
    await click("game-import-save");
    expect(mocks.saveNotes).toHaveBeenCalledTimes(1);
    const [notes] = mocks.saveNotes.mock.calls[0];
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      white: "Me",
      black: "Rival 1",
      conclusion: "Conclusion: first",
      principleMarks: [],
      takeaways: [
        {
          movesBefore: null,
          positionFen: null,
          moveSan: null,
          moveLabel: null,
          categoryId: "cat-1",
          text: "first",
        },
      ],
    });
    expect(notes[0].analysisKey).toMatch(/^[0-9a-f]{64}$/);
    // While the save runs, the button is held and the dialog offers no way to close it.
    expect((query("game-import-save") as HTMLButtonElement).disabled).toBe(true);
    expect(
      document.querySelector('[data-testid="game-import-dialog"] .mantine-Modal-close'),
    ).toBeNull();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(query("game-import-discard-keep")).toBeNull();
    expect(store.get(gameNoteImportOpenAtom)).toBe(true);
    await act(async () => finish({ saved: 1, leftOut: 0 }));
    await settle();
    expect(store.get(coachNotebookRevisionAtom)).toBe(revision + 1);
    expect(store.get(gameNoteImportOpenAtom)).toBe(false);
  });

  const savedConclusions = () =>
    (mocks.saveNotes.mock.calls[0][0] as { conclusion: string }[]).map((note) => note.conclusion);

  test("the text of an open editor is saved without Done", async () => {
    mocks.saveNotes.mockResolvedValue({ saved: 2, leftOut: 0 });
    await reviewTwo();
    await click("game-import-edit");
    await type("game-import-editor-conclusion", "Corrected");
    await type("game-import-editor-takeaway-text", "Look twice");
    await click("game-import-save");
    expect(savedConclusions()).toEqual(["Corrected", "Conclusion: second"]);
    expect(mocks.saveNotes.mock.calls[0][0][0].takeaways[0].text).toBe("Look twice");
    expect(store.get(gameNoteImportOpenAtom)).toBe(false);
  });

  test("Cancel in the editor drops its text before a save", async () => {
    mocks.saveNotes.mockResolvedValue({ saved: 2, leftOut: 0 });
    await reviewTwo();
    await click("game-import-edit");
    await type("game-import-editor-conclusion", "Dropped");
    const cancel = [...query("game-import-editor")!.querySelectorAll("button")].find(
      (button) => button.textContent === "Common.Cancel",
    )!;
    await act(async () => cancel.click());
    await click("game-import-save");
    expect(savedConclusions()).toEqual(["Conclusion: first", "Conclusion: second"]);
  });

  test("an open editor that breaks a bound holds the save and its field gets the focus", async () => {
    await reviewTwo();
    await click("game-import-edit", 1);
    await type("game-import-editor-takeaway-text", "");
    await click("game-import-save");
    expect(mocks.saveNotes).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(query("game-import-editor-takeaway-text"));
    expect(query("game-import-editor")?.textContent).toContain(
      "Coach.Notebook.GameNote.Validation.TakeawayRequired",
    );
  });

  test("open editors that empty every note save nothing and show the notes switched off", async () => {
    await reviewTwo();
    await act(async () => (queryAll("game-import-include")[1] as HTMLInputElement).click());
    await click("game-import-edit");
    await type("game-import-editor-conclusion", "");
    await click("game-import-editor-remove");
    await click("game-import-save");
    expect(mocks.saveNotes).not.toHaveBeenCalled();
    expect(query("game-import-save-error")).toBeNull();
    expect(query("game-import-proposal-empty")).not.toBeNull();
    expect((query("game-import-save") as HTMLButtonElement).disabled).toBe(true);
  });

  test("an answer with notes left out says so and closes without asking", async () => {
    mocks.saveNotes.mockResolvedValue({ saved: 1, leftOut: 1 });
    await reviewTwo();
    await click("game-import-save");
    expect(query("game-import-saved")?.textContent).toContain(
      'Coach.GameImport.Saved:{"saved":1,"leftOut":1}',
    );
    await click("game-import-close");
    expect(store.get(gameNoteImportOpenAtom)).toBe(false);
  });

  test("after a save, Escape closes the dialog without the question about unsaved notes", async () => {
    mocks.saveNotes.mockResolvedValue({ saved: 1, leftOut: 1 });
    await reviewTwo();
    await click("game-import-save");
    expect(query("game-import-saved")).not.toBeNull();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(query("game-import-discard-keep")).toBeNull();
    expect(store.get(gameNoteImportOpenAtom)).toBe(false);
  });

  test("a review without a proposal has no save bar", async () => {
    const nothing = { conclusion: "", takeaways: [], shortened: false };
    mocks.readGame.mockResolvedValueOnce(nothing).mockResolvedValueOnce(nothing);
    await show();
    await waitFor("game-import-read");
    await click("game-import-read");
    await waitFor("game-import-review");
    expect(query("game-import-nothing")).not.toBeNull();
    expect(query("game-import-save")).toBeNull();
  });

  test("with every proposal switched off there is nothing to save", async () => {
    await reviewTwo();
    const switches = queryAll("game-import-include") as HTMLInputElement[];
    await act(async () => switches[0].click());
    await act(async () => switches[1].click());
    expect((query("game-import-save") as HTMLButtonElement).disabled).toBe(true);
    expect(mocks.saveNotes).not.toHaveBeenCalled();
  });

  test("an answer with every note left out says that none was saved", async () => {
    mocks.saveNotes.mockResolvedValue({ saved: 0, leftOut: 2 });
    await reviewTwo();
    const revision = store.get(coachNotebookRevisionAtom);
    await click("game-import-save");
    expect(query("game-import-saved")?.textContent).toContain(
      'Coach.GameImport.AllLeftOut:{"count":2}',
    );
    expect(store.get(coachNotebookRevisionAtom)).toBe(revision + 1);
  });

  test.each(["damaged", "tooNew", "full", "storage"] as const)(
    "a refusal (%s) is shown with the store's text and the review stays",
    async (code) => {
      mocks.saveNotes.mockRejectedValue(new NotebookCommandError(code));
      await reviewTwo();
      const revision = store.get(coachNotebookRevisionAtom);
      await click("game-import-save");
      const error = query("game-import-save-error")?.textContent ?? "";
      expect(error).toContain("Coach.GameImport.SaveFailed");
      const key = { damaged: "Damaged", tooNew: "TooNew", full: "Full", storage: "Storage" }[code];
      expect(error).toContain(`Coach.Notebook.Error.${key}`);
      expect(queryAll("game-import-proposal")).toHaveLength(2);
      expect(store.get(coachNotebookRevisionAtom)).toBe(revision);
      expect(store.get(gameNoteImportOpenAtom)).toBe(true);
    },
  );
});

describe("games read before without a stored note (f-20261229-26)", () => {
  const nothing = { conclusion: "", takeaways: [], shortened: false };

  /** Opens the dialog and reads both games with these answers. */
  async function readBoth(...answers: PersonalGameNoteProposal[]) {
    for (const answer of answers) mocks.readGame.mockResolvedValueOnce(answer);
    await show();
    await waitFor("game-import-read");
    await click("game-import-read");
    await waitFor("game-import-review");
  }

  async function openAgain() {
    expect(store.get(gameNoteImportOpenAtom)).toBe(false);
    await render(true);
    await show();
    await waitFor("game-import-ready");
  }

  const qualify = () => query("game-import-qualify")?.textContent;
  const readBefore = () => query("game-import-left-readBefore")?.textContent;
  const leftOut = (count: number) => `Coach.GameImport.Left.ReadBefore:{"count":${count}}`;

  test("a review without a proposal is finished by closing; its games are named and can be included", async () => {
    await readBoth(nothing, nothing);
    await closeDialog();
    expect(query("game-import-discard-confirm")).toBeNull();
    await openAgain();
    expect(readBefore()).toBe(leftOut(2));
    expect(qualify()).toBe("Coach.GameImport.NoneQualify");
    expect((query("game-import-read") as HTMLButtonElement).disabled).toBe(true);
    await click("game-import-include-read");
    await waitFor("game-import-ready");
    expect(readBefore()).toBeUndefined();
    expect(qualify()).toBe('Coach.GameImport.Qualify:{"count":2}');
    // The choice stays in view and can be taken back.
    await click("game-import-include-read");
    await waitFor("game-import-ready");
    expect(readBefore()).toBe(leftOut(2));
  });

  test("without a game read before there is no checkbox; another source starts without the choice", async () => {
    twoSources();
    await show();
    await waitFor("game-import-ready");
    expect(query("game-import-include-read")).toBeNull();
    await readBoth(nothing, nothing);
    await closeDialog();
    await openAgain();
    await click("game-import-include-read");
    await waitFor("game-import-ready");
    expect(qualify()).toBe('Coach.GameImport.Qualify:{"count":2}');
    await click("game-import-source-select");
    const other = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (option) => option.textContent === "Club games",
    )!;
    await act(async () => other.click());
    await settle();
    await waitFor("game-import-ready");
    expect(readBefore()).toBe(leftOut(2));
    expect((query("game-import-include-read") as HTMLInputElement).checked).toBe(false);
  });

  test("an open editor of a switched-off note still asks before closing", async () => {
    await readBoth(proposal("first"), nothing);
    await act(async () => (query("game-import-include") as HTMLInputElement).click());
    await click("game-import-edit");
    await closeDialog();
    expect(query("game-import-discard-confirm")).not.toBeNull();
  });

  test("a save keeps the declined game out of the next run", async () => {
    mocks.saveNotes.mockResolvedValue({ saved: 1, leftOut: 0 });
    await readBoth(proposal("first"), proposal("second"));
    await act(async () => (queryAll("game-import-include")[1] as HTMLInputElement).click());
    await click("game-import-save");
    await openAgain();
    // The scripted store reports no note, so the saved game qualifies: only the declined one is out.
    expect(readBefore()).toBe(leftOut(1));
    expect(qualify()).toBe('Coach.GameImport.Qualify:{"count":1}');
  });

  test("closing with every note switched off asks nothing and keeps the games out", async () => {
    await readBoth(proposal("first"), nothing);
    await act(async () => (query("game-import-include") as HTMLInputElement).click());
    await closeDialog();
    expect(query("game-import-discard-confirm")).toBeNull();
    await openAgain();
    expect(readBefore()).toBe(leftOut(2));
  });

  test("a discarded review and a refused save leave every game to the next run", async () => {
    mocks.saveNotes.mockRejectedValue(new NotebookCommandError("storage"));
    await readBoth(proposal("first"), nothing);
    await click("game-import-save");
    expect(query("game-import-save-error")).not.toBeNull();
    await closeDialog();
    await click("game-import-discard-confirm");
    await openAgain();
    expect(readBefore()).toBeUndefined();
    expect(qualify()).toBe('Coach.GameImport.Qualify:{"count":2}');
  });
});
