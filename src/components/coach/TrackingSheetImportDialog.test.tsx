import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type {
  GameListQuery,
  NormalizedGame,
  SaveGameNoteInput,
  TrackingSheetEntry,
  TrackingSheetPart,
} from "@/bindings";
import { CoachCommandError, NotebookCommandError } from "@/platform/coach";
import { lex } from "@/state/tests/lexPgn";
import { installMatchMediaStub } from "@/tests/matchMedia";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

const mocks = vi.hoisted(() => ({
  getGames: vi.fn(),
  getDbGame: vi.fn(),
  notesExist: vi.fn(),
  getNote: vi.fn(),
  readPart: vi.fn(),
  importNotes: vi.fn(),
  loadGameSources: vi.fn(),
  navigate: vi.fn(),
  showPageTab: vi.fn(),
}));

vi.mock("@/platform/native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/native")>()),
  warn: vi.fn(async () => {}),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
    i18n: { language: "de-DE" },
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
      connection: { handle: "conn-1", label: "OpenAI" },
      model: { id: "gpt-test", name: "GPT Test" },
      effort: null,
    },
    reconnect: undefined,
  }),
  aiSelectionHint: () => null,
  AiModelButton: () => <div data-testid="mock-model-button" />,
  AiConnectionGate: ({ children }: { children: ReactNode }) => <>{children}</>,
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
          if (command === "getGames") return mocks.getGames(...args);
          if (command === "getDbGame") return mocks.getDbGame(...args);
          if (command === "lexPgn") return Promise.resolve(lex(args[0] as string));
          if (command === "notebookGameNotesExist") return mocks.notesExist(...args);
          if (command === "notebookGetGameNote") return mocks.getNote(...args);
          if (command === "coachReadTrackingSheetPart") return mocks.readPart(...args);
          if (command === "notebookImportGameNotes") return mocks.importNotes(...args);
          throw new Error(`unexpected command ${command}`);
        };
      },
    },
  ),
}));

const { TrackingSheetImportDialog } = await import("./TrackingSheetImportDialog");
const { trackingSheetImportOpenAtom } = await import("@/state/importDialogs");
const { askChangedForm, hasChangedForm } = await import("@/state/openForms");
const { gameImportLastSourceAtom } = await import("@/state/gameNoteImport");
const { personalCoachNoticeAcceptedAtom } = await import("@/state/personalCoach");
const { ownGamesIdentityAtom, sessionsAtom } = await import("@/state/atoms");
const { coachNotebookRevisionAtom } = await import("./coachPageState");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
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

/** The mandate game: Black against Prassas, won, without a single comment in the PGN. */
function row(id: number, fields: Partial<NormalizedGame> = {}): NormalizedGame {
  return {
    id,
    fen: START,
    event: "Vereinsmeisterschaft",
    event_id: 1,
    site: "",
    site_id: 1,
    date: "2026.10.29",
    white: "Prassas, Nikolaos",
    white_id: 1,
    black: "Beck, Felix",
    black_id: 2,
    result: "0-1",
    moves: "e4 c6 d4 d5 Nc3 dxe4",
    ...fields,
  } as NormalizedGame;
}

function serveRows(rows: NormalizedGame[]) {
  mocks.getGames.mockImplementation(async (_db: unknown, query: GameListQuery) => {
    const page = query.options?.page ?? 1;
    const pageSize = query.options?.pageSize ?? 100;
    const inRange = rows.filter(
      ({ date }) =>
        (!query.startDate || (date ?? "") >= query.startDate) &&
        (!query.endDate || (date ?? "") <= query.endDate),
    );
    return { data: inRange.slice((page - 1) * pageSize, page * pageSize), count: null };
  });
  mocks.getDbGame.mockImplementation(async (_db: unknown, id: number) => ({
    kind: "found",
    game: rows.find((item) => item.id === id),
  }));
}

function entry(fields: Partial<TrackingSheetEntry> = {}): TrackingSheetEntry {
  return {
    day: "2026-10-29",
    dateText: "29.10.26",
    opponent: "Prassas 2005",
    color: "black",
    result: "win",
    event: "Vereinsm FOR",
    conclusion: "Zeiteinteilung mittel.",
    takeaways: [{ moveNumber: 3, side: "black", category: null, text: "dxe4 sofort spielen" }],
    shortened: false,
    ...fields,
  };
}

const part = (entries: TrackingSheetEntry[]): TrackingSheetPart => ({
  entries,
  dropped: 0,
  unusable: 0,
});

/** A native call that runs until its reservation is cancelled, then rejects as cancelled. */
function untilCancelled(signal: AbortSignal | undefined): Promise<never> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(new CoachCommandError("cancelled")));
  });
}

/** Opens the Coach page. */
const onShow = vi.fn();

/** Renders the dialog as the root layout does: `shown` is whether the Coach page is shown. */
async function render(shown: boolean) {
  await act(async () =>
    root.render(
      <Provider store={store}>
        <MantineProvider env="test">
          <TrackingSheetImportDialog shown={shown} onShow={onShow} />
        </MantineProvider>
      </Provider>,
    ),
  );
  await settle();
}

async function show() {
  store.set(trackingSheetImportOpenAtom, true);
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

const query = (testId: string) => document.querySelector(`[data-testid="${testId}"]`);
const queryAll = (testId: string) => [...document.querySelectorAll(`[data-testid="${testId}"]`)];

async function waitFor(testId: string) {
  for (let index = 0; index < 300 && !query(testId); index++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  if (!query(testId)) throw new Error(`${testId} was not shown`);
}

async function click(testId: string, index = 0) {
  const element = queryAll(testId)[index] as HTMLElement | undefined;
  if (!element) throw new Error(`${testId} is not shown`);
  await act(async () => element.click());
  await settle();
}

async function type(testId: string, value: string, index = 0) {
  const field = queryAll(testId)[index] as HTMLTextAreaElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
}

/** Pastes a sheet and starts the reading. */
async function readSheet(text = "29.10.26 | Prassas 2005 | S | 1 | Zeiteinteilung mittel.") {
  await show();
  await waitFor("sheet-import-paste-text");
  await click("sheet-import-paste-text");
  await type("sheet-import-paste-field", text);
  await click("sheet-import-read");
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  store = createStore();
  localStorage.removeItem("coach-game-import-last-source");
  store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
  store.set(sessionsAtom, []);
  store.set(ownGamesIdentityAtom, {
    names: ["Felix Beck"],
    sources: [{ kind: "collection", id: "col-1" }],
    excluded: [],
  });
  mocks.loadGameSources.mockReset().mockResolvedValue({
    collectionsSupported: true,
    collections: [
      {
        id: "col-1",
        name: "Meine Partien",
        file: { id: "f" },
        database: DATABASE,
        account: null,
        status: "ready",
        generation: "1",
        omitted: 0,
        retiredDatabase: null,
        fetchSinceMs: null,
      },
    ],
    databases: [],
    unread: [],
  });
  mocks.getGames.mockReset();
  mocks.getDbGame.mockReset();
  mocks.notesExist.mockReset().mockImplementation(async (keys: string[]) => keys.map(() => false));
  mocks.getNote.mockReset().mockResolvedValue(null);
  mocks.readPart.mockReset().mockResolvedValue(part([entry()]));
  mocks.importNotes.mockReset().mockResolvedValue({ created: 1, merged: 0, unchanged: 0 });
  called.length = 0;
  serveRows([row(1)]);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = "";
});

describe("starting the import", () => {
  test("the source of the games and the button that names the provider; nothing is sent before it", async () => {
    await show();
    await waitFor("sheet-import-paste-text");
    await click("sheet-import-paste-text");
    await type("sheet-import-paste-field", "29.10.26 | Prassas | 1");
    expect(query("sheet-import-source-select")).not.toBeNull();
    expect(query("sheet-import-read")?.textContent).toBe(
      'Coach.SheetImport.Read:{"provider":"OpenAI"}',
    );
    expect(called).not.toContain("coachReadTrackingSheetPart");
    expect(called).not.toContain("getGames");
    expect(store.get(gameImportLastSourceAtom)).toBeNull();
  });

  test("starting the reading sends the part and remembers the source (CR-1)", async () => {
    mocks.readPart.mockImplementation((_input: unknown, options: { signal?: AbortSignal }) =>
      untilCancelled(options.signal),
    );
    await readSheet();
    await waitFor("sheet-import-reading");
    expect(store.get(gameImportLastSourceAtom)).toBe("collection:col-1");
    const [input] = mocks.readPart.mock.calls[0] as [Record<string, unknown>];
    expect(input).toMatchObject({
      connection: "conn-1",
      model: "gpt-test",
      language: "de-DE",
      number: 1,
      total: 1,
    });
    expect(input.part).toContain("Prassas 2005");
  });
});

describe("closing while the sheet is read", () => {
  test("no part is sent while Discard? is open; Go back asks the interrupted part again and reads on", async () => {
    const pending: Array<{ signal?: AbortSignal; answer: () => void }> = [];
    // The native command settles late, whatever its reservation says.
    mocks.readPart.mockImplementation(
      (_input: unknown, options: { signal?: AbortSignal }) =>
        new Promise((resolve) => {
          pending.push({ signal: options.signal, answer: () => resolve(part([])) });
        }),
    );
    const numbers = () =>
      mocks.readPart.mock.calls.map(([input]) => (input as { number: number }).number);
    await readSheet(`${"a".repeat(12_000)}\n${"b".repeat(12_000)}`);
    await waitFor("sheet-import-reading");
    expect(numbers()).toEqual([1]);
    const close = document.querySelector(
      '[data-testid="sheet-import-dialog"] .mantine-Modal-close',
    ) as HTMLElement;
    await act(async () => close.click());
    await settle();
    expect(pending[0].signal?.aborted).toBe(true);
    await act(async () => pending[0].answer());
    await settle();
    expect(numbers()).toEqual([1]);
    await click("sheet-import-discard-keep");
    expect(numbers()).toEqual([1, 1]);
    await act(async () => pending[1].answer());
    await settle();
    expect(numbers()).toEqual([1, 1, 2]);
    // The queue outlives the dialog: a call left running would hold back the next test's.
    await act(async () => pending[2].answer());
    await settle();
  });
});

describe("leaving the Coach page (f-20261229-24)", () => {
  test("the reading goes on out of sight, and the review keeps its edits", async () => {
    let answer = () => {};
    let signal: AbortSignal | undefined;
    mocks.readPart.mockImplementation(
      (_input: unknown, options: { signal?: AbortSignal }) =>
        new Promise((resolve) => {
          signal = options.signal;
          answer = () => resolve(part([entry()]));
        }),
    );
    await readSheet();
    await waitFor("sheet-import-reading");
    await leaveCoachPage();
    expect(dialogShown()).toBe(false);
    expect(signal?.aborted).toBe(false);
    await act(async () => answer());
    await settle();
    await returnToCoachPage();
    await waitFor("sheet-import-review");
    await type("sheet-import-item-conclusion", "Half typed");
    await leaveCoachPage();
    await returnToCoachPage();
    expect((query("sheet-import-item-conclusion") as HTMLTextAreaElement).value).toBe("Half typed");
    expect(mocks.readPart).toHaveBeenCalledTimes(1);
  });

  test("the question about discarding is hidden with the review", async () => {
    await readSheet();
    await waitFor("sheet-import-review");
    const close = document.querySelector<HTMLElement>(
      '[data-testid="sheet-import-dialog"] .mantine-Modal-close',
    )!;
    onShow.mockClear();
    await act(async () => close.click());
    expect(query("sheet-import-discard-confirm")).not.toBeNull();
    expect(onShow).not.toHaveBeenCalled();
    await leaveCoachPage();
    expect(dialogShown()).toBe(false);
    await returnToCoachPage();
    expect(query("sheet-import-discard-confirm")).not.toBeNull();
  });

  test("a quit away from the Coach page opens it with the question and goes on after Discard", async () => {
    await readSheet();
    await waitFor("sheet-import-review");
    await leaveCoachPage();
    onShow.mockClear();
    const quit = vi.fn();
    await act(async () => void askChangedForm(quit));
    expect(onShow).toHaveBeenCalledOnce();
    await returnToCoachPage();
    await click("sheet-import-discard-confirm");
    expect(quit).toHaveBeenCalledOnce();
    expect(hasChangedForm()).toBe(false);
    expect(store.get(trackingSheetImportOpenAtom)).toBe(false);
  });

  test("a dialog without a run closes", async () => {
    await show();
    await leaveCoachPage();
    expect(store.get(trackingSheetImportOpenAtom)).toBe(false);
  });
});

describe("the review and the save", () => {
  test("an uncommented game is found, opened from Black's side, and its edited note is saved", async () => {
    await readSheet();
    await waitFor("sheet-import-review");
    expect(query("sheet-import-summary")?.textContent).toBe(
      'Coach.SheetImport.Summary:{"games":1,"matched":1}',
    );
    expect(query("sheet-import-item-game")?.textContent).toContain("Prassas, Nikolaos");
    await type("sheet-import-item-conclusion", "Zeiteinteilung mittel. (geprüft)");
    await click("sheet-import-save");
    expect(mocks.importNotes).toHaveBeenCalledTimes(1);
    const [notes] = mocks.importNotes.mock.calls[0] as [SaveGameNoteInput[]];
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      conclusion: "Zeiteinteilung mittel. (geprüft)",
      orientation: "black",
      principleMarks: [],
      white: "Prassas, Nikolaos",
    });
    expect(notes[0].takeaways).toEqual([
      expect.objectContaining({ moveSan: "dxe4", text: "dxe4 sofort spielen", categoryId: null }),
    ]);
    expect(store.get(coachNotebookRevisionAtom)).toBe(1);
    expect(query("sheet-import-item-saved")).not.toBeNull();
    expect(query("sheet-import-saved")?.textContent).toContain('"created":1');
  });

  test("shortened entries and entries left out are named in the review (f-20261224-75)", async () => {
    mocks.readPart.mockResolvedValue({
      ...part([entry({ shortened: true }), entry({ opponent: "Niemand" })]),
      unusable: 2,
    });
    await readSheet();
    await waitFor("sheet-import-review");
    expect(query("sheet-import-unusable")?.textContent).toBe(
      'Coach.SheetImport.Unusable:{"unusable":2}',
    );
    const items = [...document.querySelectorAll('[data-testid="sheet-import-item"]')];
    expect(
      items.map(
        (item) => item.querySelector('[data-testid="sheet-import-item-shortened"]')?.textContent,
      ),
    ).toEqual(["Coach.GameImport.Review.Shortened", undefined]);
  });

  test("a sheet read whole names nothing left out", async () => {
    await readSheet();
    await waitFor("sheet-import-review");
    expect(query("sheet-import-unusable")).toBeNull();
    expect(query("sheet-import-item-shortened")).toBeNull();
  });

  test("a game that has a note shows the merge; the save sends only the sheet's content", async () => {
    mocks.notesExist.mockImplementation(async (keys: string[]) => keys.map(() => true));
    mocks.getNote.mockResolvedValue({
      conclusion: "Played too fast.",
      takeaways: [],
      principleMarks: [{ principleId: "p", principleTitle: "P", kept: true }],
    });
    await readSheet();
    await waitFor("sheet-import-review");
    expect(query("sheet-import-item-adds")).not.toBeNull();
    expect(query("sheet-import-item-cut")).toBeNull();
    expect(query("sheet-import-item-preview")?.textContent).toContain(
      "Played too fast.\n\nZeiteinteilung mittel.",
    );
    await click("sheet-import-save");
    const [notes] = mocks.importNotes.mock.calls[0] as [SaveGameNoteInput[]];
    expect(notes[0].conclusion).toBe("Zeiteinteilung mittel.");
    expect(notes[0].principleMarks).toEqual([]);
  });

  test("text that does not fit into the game's note is announced until it is shortened", async () => {
    mocks.notesExist.mockImplementation(async (keys: string[]) => keys.map(() => true));
    mocks.getNote.mockResolvedValue({
      conclusion: "s".repeat(4_000),
      takeaways: [],
      principleMarks: [],
    });
    await readSheet();
    await waitFor("sheet-import-review");
    await type("sheet-import-item-conclusion", "z".repeat(200));
    expect(query("sheet-import-item-cut")?.textContent).toBe("Coach.SheetImport.NoteCut");
    await type("sheet-import-item-conclusion", "Short.");
    expect(query("sheet-import-item-cut")).toBeNull();
  });

  test("no game found and a game that cannot be opened are told apart", async () => {
    serveRows([row(1, { moves: "" })]);
    mocks.readPart.mockResolvedValue(part([entry(), entry({ opponent: "Niemand" })]));
    await readSheet();
    await waitFor("sheet-import-review");
    expect(query("sheet-import-item-unopenable")).not.toBeNull();
    expect(query("sheet-import-item-none")).not.toBeNull();
    expect(query("sheet-import-save")?.hasAttribute("disabled")).toBe(true);
  });

  test("a failed part is listed, the review opens, and read again reads it", async () => {
    mocks.readPart.mockRejectedValueOnce(new CoachCommandError("network"));
    await readSheet();
    await waitFor("sheet-import-review");
    expect(query("sheet-import-not-read")?.textContent).toContain("Coach.SheetImport.NotRead");
    expect(called).not.toContain("notebookImportGameNotes");
    await click("sheet-import-read-again");
    await waitFor("sheet-import-item");
    expect(mocks.readPart).toHaveBeenCalledTimes(2);
    expect(query("sheet-import-read-again")).toBeNull();
  });

  test("a failing listing is a failure with a retry, never no game found", async () => {
    mocks.getGames.mockRejectedValue({
      tag: "backend-error",
      category: "io",
      message: "I/O failure",
    });
    await readSheet();
    await waitFor("sheet-import-match-failed");
    expect(query("sheet-import-match-failed")?.textContent).toContain(
      "Coach.GameImport.ListingFailed Common.ConfirmationError.unexpected",
    );
    expect(query("sheet-import-item-none")).toBeNull();
    serveRows([row(1)]);
    await click("sheet-import-match-retry");
    await waitFor("sheet-import-review");
    expect(query("sheet-import-item-game")).not.toBeNull();
  });

  test("a refusal after notes were saved says so, and the next save sends only the rest", async () => {
    serveRows([row(1), row(2, { date: "2026.11.15", white: "Boos, Michael", result: "1-0" })]);
    mocks.readPart.mockResolvedValue(
      part([entry(), entry({ day: "2026-11-15", opponent: "Boos", result: "loss" })]),
    );
    await readSheet();
    await waitFor("sheet-import-review");
    expect(queryAll("sheet-import-item-game")).toHaveLength(2);
    // Save the first note alone, then the second one fails.
    await click("sheet-import-item-include", 1);
    await click("sheet-import-save");
    expect(
      (mocks.importNotes.mock.calls[0][0] as SaveGameNoteInput[]).map((note) => note.white),
    ).toEqual(["Prassas, Nikolaos"]);
    mocks.importNotes.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await click("sheet-import-item-include", 0);
    await click("sheet-import-save");
    expect(
      (mocks.importNotes.mock.calls[1][0] as SaveGameNoteInput[]).map((note) => note.white),
    ).toEqual(["Boos, Michael"]);
    expect(query("sheet-import-save-error")?.textContent).toContain(
      "Coach.SheetImport.SaveFailedAfter",
    );
    expect(query("sheet-import-saved")?.textContent).toContain('"created":1');
  });

  test("several fitting games are a choice; a failing note query for the chosen one is named", async () => {
    serveRows([row(2, { moves: "d4 d5" }), row(1)]);
    mocks.notesExist.mockRejectedValue(new NotebookCommandError("storage"));
    mocks.readPart.mockResolvedValue(part([entry({ color: null, result: null })]));
    await readSheet();
    await waitFor("sheet-import-item-choose");
    const input = query("sheet-import-item-choose") as HTMLInputElement;
    await act(async () => input.click());
    await settle();
    const option = document.querySelector('[role="option"]') as HTMLElement | null;
    if (!option) throw new Error("no game is offered");
    await act(async () => option.click());
    await waitFor("sheet-import-item-notes-failed");
    expect(query("sheet-import-item-notes-failed")?.textContent).toContain(
      "Coach.GameImport.NotesFailed",
    );
    expect(query("sheet-import-item-choose-failed")).toBeNull();
    expect((query("sheet-import-item-choose") as HTMLInputElement).disabled).toBe(false);
  });

  test("a chosen game whose load ends asks to choose again and keeps the choice open", async () => {
    serveRows([row(2, { moves: "d4 d5" }), row(1)]);
    // A load that ends as cancelled must not leave the choice loading.
    mocks.getDbGame.mockRejectedValue(new DOMException("aborted", "AbortError"));
    mocks.readPart.mockResolvedValue(part([entry({ color: null, result: null })]));
    await readSheet();
    await waitFor("sheet-import-item-choose");
    await act(async () => (query("sheet-import-item-choose") as HTMLInputElement).click());
    await settle();
    const option = document.querySelector('[role="option"]') as HTMLElement | null;
    if (!option) throw new Error("no game is offered");
    await act(async () => option.click());
    await waitFor("sheet-import-item-choose-failed");
    expect((query("sheet-import-item-choose") as HTMLInputElement).disabled).toBe(false);
  });

  test("a refused save keeps the review and names the error", async () => {
    mocks.importNotes.mockRejectedValue(new NotebookCommandError("full"));
    await readSheet();
    await waitFor("sheet-import-review");
    await click("sheet-import-save");
    expect(query("sheet-import-save-error")?.textContent).toContain("Coach.GameImport.SaveFailed");
    expect(query("sheet-import-review")).not.toBeNull();
    expect(query("sheet-import-item-saved")).toBeNull();
  });

  /** Opens the choice and answers its labels. */
  async function openChoice() {
    await waitFor("sheet-import-item-choose");
    await act(async () => (query("sheet-import-item-choose") as HTMLInputElement).click());
    await settle();
    return [...document.querySelectorAll<HTMLElement>('[role="option"]')];
  }
  const unclear = () => part([entry({ color: null, result: null, takeaways: [] })]);

  test("games of one day against one opponent have labels that tell them apart", async () => {
    serveRows([
      row(3, { result: "1-0", round: "2", time: "18:10:00", eco: "B12", ply_count: 61 }),
      row(2, { result: "1/2-1/2", round: "1", ply_count: 40 }),
      row(1, { round: "?", ply_count: 40 }),
    ]);
    mocks.readPart.mockResolvedValue(unclear());
    await readSheet();
    const labels = (await openChoice()).map((option) => option.textContent);
    expect(labels).toEqual([
      'Prassas, Nikolaos – Beck, Felix, 2026.10.29, 1-0, Library.Sync.File.Round:{"round":"2"}, 18:10:00, B12, Board.Repertoire.Lines.MoveCount:{"count":31}, Vereinsmeisterschaft',
      'Prassas, Nikolaos – Beck, Felix, 2026.10.29, ½-½, Library.Sync.File.Round:{"round":"1"}, Board.Repertoire.Lines.MoveCount:{"count":20}, Vereinsmeisterschaft',
      'Prassas, Nikolaos – Beck, Felix, 2026.10.29, 0-1, Board.Repertoire.Lines.MoveCount:{"count":20}, Vereinsmeisterschaft',
    ]);
    expect(query("sheet-import-item-more")).toBeNull();
  });

  test("the choice stays after a pick, and the note goes to the game picked last", async () => {
    serveRows([row(2, { moves: "d4 d5" }), row(1)]);
    mocks.readPart.mockResolvedValue(unclear());
    await readSheet();
    const [first] = await openChoice();
    await act(async () => first.click());
    await waitFor("sheet-import-item-game");
    const [, second] = await openChoice();
    await act(async () => second.click());
    await waitFor("sheet-import-item-game");
    await click("sheet-import-save");
    const [notes] = mocks.importNotes.mock.calls[0] as [SaveGameNoteInput[]];
    expect(notes.map((note) => note.rowNumberHint)).toEqual([1]);
    expect(query("sheet-import-item-choose")).toBeNull();
  });

  test("a sole match offers no choice", async () => {
    await readSheet();
    await waitFor("sheet-import-item-game");
    expect(query("sheet-import-item-choose")).toBeNull();
  });

  test("a chosen game that loads during a save is kept, and nothing can be edited meanwhile", async () => {
    serveRows([row(3, { date: "2026.11.15" }), row(2, { moves: "d4 d5" }), row(1)]);
    // The second part fails, so "read again" is offered beside the review.
    mocks.readPart
      .mockResolvedValueOnce(part([entry({ day: "2026-11-15" }), ...unclear().entries]))
      .mockRejectedValue(new CoachCommandError("network"));
    await readSheet(`${"a".repeat(12_000)}\n${"b".repeat(12_000)}`);
    const [option] = await openChoice();
    let answerGame = () => {};
    mocks.getDbGame.mockImplementationOnce(
      (_db: unknown, id: number) =>
        new Promise((resolve) => {
          answerGame = () => resolve({ kind: "found", game: row(id, { moves: "d4 d5" }) });
        }),
    );
    await act(async () => option.click());
    await settle();
    let answerSave = () => {};
    mocks.importNotes.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answerSave = () => resolve({ created: 1, merged: 0, unchanged: 0 });
        }),
    );
    await click("sheet-import-save");
    await act(async () => answerGame());
    await vi.waitFor(async () => {
      await settle();
      expect(queryAll("sheet-import-item-game")).toHaveLength(2);
    });
    const conclusions = () => queryAll("sheet-import-item-conclusion") as HTMLTextAreaElement[];
    expect(conclusions().map((field) => field.readOnly)).toEqual([true, true]);
    expect((query("sheet-import-item-choose") as HTMLInputElement).disabled).toBe(true);
    const disabled = (testId: string) =>
      (queryAll(testId) as HTMLInputElement[]).map((control) => control.disabled);
    expect(disabled("sheet-import-item-include")).toEqual([true, true]);
    expect(disabled("sheet-import-read-again")).toEqual([true]);
    const remove = () =>
      document.querySelector<HTMLButtonElement>('[aria-label="Coach.SheetImport.RemoveTakeaway"]');
    expect(remove()?.disabled).toBe(true);
    await act(async () => answerSave());
    await settle();
    expect(queryAll("sheet-import-item-saved")).toHaveLength(1);
    expect(queryAll("sheet-import-item-game")).toHaveLength(2);
    expect(conclusions().map((field) => field.readOnly)).toEqual([true, false]);
    expect((query("sheet-import-item-choose") as HTMLInputElement).disabled).toBe(false);
  });

  test("closing asks while a choice is open; an entry without a game asks nothing", async () => {
    const close = async () => {
      const button = document.querySelector<HTMLElement>(
        '[data-testid="sheet-import-dialog"] .mantine-Modal-close',
      )!;
      await act(async () => button.click());
      await settle();
    };
    serveRows([row(2), row(1)]);
    mocks.readPart.mockResolvedValue(unclear());
    await readSheet();
    await waitFor("sheet-import-item-choose");
    await close();
    expect(query("sheet-import-discard-confirm")).not.toBeNull();
    await click("sheet-import-discard-confirm");
    expect(store.get(trackingSheetImportOpenAtom)).toBe(false);

    mocks.readPart.mockResolvedValue(part([entry({ opponent: "Niemand" })]));
    await readSheet();
    await waitFor("sheet-import-item-none");
    await close();
    expect(store.get(trackingSheetImportOpenAtom)).toBe(false);
  });

  test("later parts of a long table are sent with its first row", async () => {
    mocks.readPart.mockResolvedValue(part([]));
    const titles = "Datum | Gegner | Notizen";
    await readSheet([titles, "a".repeat(12_000), "b".repeat(12_000)].join("\n"));
    await waitFor("sheet-import-review");
    expect(
      mocks.readPart.mock.calls.map(([input]) => (input as { columns?: string }).columns),
    ).toEqual([undefined, titles]);
  });

  test("an entry without a game says why, and a choice says when more games fit", async () => {
    const others = Array.from({ length: 2_000 }, (_, index) =>
      row(index + 100, { date: "2026.12.01", white: "Other, Player", black: "Third, Player" }),
    );
    const sameDay = Array.from({ length: 21 }, (_, index) => row(index + 1));
    serveRows([...sameDay, ...others]);
    const undated = entry({ day: null });
    mocks.readPart.mockResolvedValue(
      part([
        entry(),
        undated,
        entry({ day: null, opponent: "Boos" }),
        entry({ day: "2026-10-01" }),
      ]),
    );
    await readSheet();
    expect(await openChoice()).toHaveLength(20);
    expect(query("sheet-import-item-more")?.textContent).toBe(
      'Coach.SheetImport.MoreFit:{"max":20}',
    );
    expect(queryAll("sheet-import-item-none").map((item) => item.textContent)).toEqual([
      "Coach.SheetImport.SeveralUndated",
      'Coach.SheetImport.NoGameAmongSearched:{"games":2000}',
      "Coach.SheetImport.NoGame",
    ]);
  });

  test("a day whose only game cannot be read is not called a day without a game", async () => {
    mocks.getGames.mockImplementation(async (_db: unknown, listed: GameListQuery) => {
      if (listed.options?.page === 1) throw new Error("unreadable row");
      return { data: [], count: null };
    });
    await readSheet();
    await waitFor("sheet-import-item-none");
    expect(query("sheet-import-item-none")?.textContent).toBe("Coach.SheetImport.GamesUnreadable");
  });

  test("the Close button asks too while parts were not read", async () => {
    mocks.readPart.mockRejectedValue(new CoachCommandError("network"));
    await readSheet();
    await waitFor("sheet-import-close");
    await click("sheet-import-close");
    expect(query("sheet-import-discard-confirm")).not.toBeNull();
    expect(store.get(trackingSheetImportOpenAtom)).toBe(true);
  });
});
