import { MantineProvider } from "@mantine/core";
import { createEmptyCard } from "ts-fsrs";
import { Provider, createStore } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { LibraryRow } from "@/components/library/libraryData";
import {
  deckAtomFamily,
  practiceNewPerSessionAtom,
  practiceTrainMinutesAtom,
  referenceDbAtom,
  timedRunLaunchAtom,
  timedRunWeightsAtom,
} from "@/state/atoms";
import { fileDeckKey, type PracticeDeckValue } from "@/state/practiceStorage";
import type { Position } from "@/utils/practicePosition";
import { savedPreparationsAtom } from "@/state/preparationPreferences";
import { defaultPreparationSettings, withStartedPreparation } from "@/state/savedPreparations";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import TrainOpeningsPopover, {
  type TrainOpeningsDue,
  type TrainOpeningsLaunch,
} from "./TrainOpeningsPopover";
import { getBoardState } from "@/utils/treeReducer";

vi.mock("@/state/atoms", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/state/atoms")>();
  const { atom } = await import("jotai");
  const { atomFamily } = await import("jotai/utils");
  const emptyDeck = (): PracticeDeckValue => ({
    status: "ready",
    positions: [],
    revision: 1,
    generation: 0,
    unappliedReviews: 0,
    orphansAcknowledged: true,
  });
  const deckAtomFamily = atomFamily(
    (_identity: { file: string; deck: "file" }) => {
      const inner = atom(emptyDeck());
      return atom(
        (get) => get(inner),
        (get, set, update: PracticeDeckValue | { type: "sync"; positions: Position[] }) => {
          if (update && typeof update === "object" && "type" in update && update.type === "sync") {
            const current = get(inner);
            set(inner, { ...current, status: "ready", positions: update.positions });
          } else {
            set(inner, update as PracticeDeckValue);
          }
          return Promise.resolve();
        },
      );
    },
    (left, right) => left.file === right.file,
  );
  return { ...actual, deckAtomFamily };
});

const mocks = vi.hoisted(() => ({
  resolution: {
    selectedReference: null as { id: { id: string }; kind: "database" } | null,
    selectedReferenceKey: null as string | null,
    referenceDb: null as { id: { id: string }; kind: "database" } | null,
    referenceKey: null as string | null,
    currencyGeneration: undefined as number | undefined,
    currencyStatus: undefined as string | undefined,
    currencyError: undefined as unknown,
    currencyPending: false,
  },
  notify: vi.fn(),
  openSaved: vi.fn(async (_request: { owner: unknown; signal: AbortSignal }) => undefined),
  documents: new Map<string, unknown>(),
  realTraining: false,
}));

// Every file's document reads in full unless a test says otherwise; each card trains in game 0.
vi.mock("@/state/repertoireDocument", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/state/repertoireDocument")>()),
  currentRepertoireDocument: async (handle: { id: { id: string } }) =>
    mocks.documents.get(handle.id.id) ?? {
      status: "ready",
      revision: "r1",
      games: [],
      complete: true,
      color: "white",
      tree: null,
    },
}));
vi.mock("./fileDeckSources", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./fileDeckSources")>();
  return {
    ...actual,
    cardTrainingGames: (document: Parameters<typeof actual.cardTrainingGames>[0]) =>
      mocks.realTraining ? actual.cardTrainingGames(document) : { get: () => 0 },
  };
});
vi.mock("./useReferenceResolution", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./useReferenceResolution")>()),
  useReferenceResolution: () => mocks.resolution,
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("./openSavedPreparation", () => ({ openSavedPreparation: mocks.openSaved }));
vi.mock("./PrepareOpponentModal", () => ({
  default: ({
    entry,
    newTabId,
    onClose,
  }: {
    entry: { playerName: string } | null;
    newTabId: string;
    onClose: () => void;
  }) => (
    <button type="button" data-test-prepare onClick={onClose}>
      {`${newTabId} ${entry?.playerName ?? "new"}`}
    </button>
  ),
}));
vi.mock("@mantine/notifications", () => ({
  notifications: { show: mocks.notify },
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (
      key: string,
      options?: { minutes?: number; count?: number; positions?: string; repertoires?: string },
    ) =>
      options?.minutes != null
        ? `${key}:${options.minutes}`
        : options?.count != null
          ? `${key}#${options.count}`
          : options?.positions != null
            ? `${key}(${options.positions}|${options.repertoires})`
            : key,
    i18n: { language: "en-US" },
  }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();

let host: HTMLDivElement;
let root: Root;
let store: ReturnType<typeof createStore>;

function repertoireRow(key: string): Extract<LibraryRow, { kind: "file" }> {
  return {
    kind: "file",
    key,
    name: key,
    modified: 0,
    file: {
      type: "file",
      handle: { kind: "fileWorkspace", id: { id: key } },
      name: key,
      metadata: { type: "repertoire", tags: [] },
      lastModified: 0,
      numGames: 1,
    },
  };
}

function readyDeck(due: boolean): PracticeDeckValue {
  return {
    status: "ready",
    positions: [
      {
        fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
        answer: "e5",
        card: {
          ...createEmptyCard(new Date(due ? Date.now() - 1000 : Date.now() + 86_400_000)),
          reps: due ? 1 : 0,
        },
      },
    ],
    revision: 1,
    generation: 0,
    unappliedReviews: 0,
    orphansAcknowledged: true,
  };
}

function failedDeck(): PracticeDeckValue {
  return {
    status: "read-failed",
    positions: [],
    revision: 0,
    generation: 0,
    unappliedReviews: 0,
    orphansAcknowledged: false,
    error: { category: "unexpected", message: "failed" },
  };
}

function dueState(overrides: Partial<TrainOpeningsDue> = {}): TrainOpeningsDue {
  const row = repertoireRow("file-a");
  const decks = new Map([[row.key, readyDeck(true)]]);
  return {
    rows: [{ file: row, count: 1, failed: false }],
    total: 1,
    incomplete: false,
    discoveryPending: false,
    decks,
    ...overrides,
  };
}

/** A file of one white game, 1.e4 e5 2.Nf3 Nc6 3.Bc4, with its two new cards. */
async function whiteRepertoire(key: string) {
  const { buildDocument } = await import("@/state/repertoireDocument");
  const { createTreeStore } = await import("@/state/store/tree");
  const { buildFromTree } = await import("@/components/files/opening");
  const builder = createTreeStore();
  expect(builder.getState().makeMoves({ payload: ["e4", "e5", "Nf3", "Nc6", "Bc4"] }).success).toBe(
    true,
  );
  const state = builder.getState();
  const tree = { ...state, headers: { ...state.headers, orientation: "white" as const } };
  const document = buildDocument(
    "r1",
    [{ index: 0, stamp: "s0", parsed: { tree, losses: [] } }],
    null,
  );
  const deck: PracticeDeckValue = {
    ...readyDeck(false),
    positions: buildFromTree(tree.root, "white", []),
  };
  return { row: repertoireRow(key), document, deck };
}

async function renderPopover(
  due: TrainOpeningsDue,
  listingInFlight = false,
  discoveryFailed = false,
  launch: TrainOpeningsLaunch = { kind: "inNewTab", newTabId: "home" },
) {
  await act(async () =>
    root.render(
      <MantineProvider env="test">
        <Provider store={store}>
          <TrainOpeningsPopover
            launch={launch}
            due={due}
            listingInFlight={listingInFlight}
            discoveryFailed={discoveryFailed}
            trigger={
              <button type="button" data-train-openings-trigger>
                Home.Card.TrainOpenings.Title
              </button>
            }
          />
        </Provider>
      </MantineProvider>,
    ),
  );
}

function dropdown() {
  return document.body.querySelector("[data-train-openings]");
}

async function open() {
  await act(async () => {
    host.querySelector<HTMLButtonElement>("[data-train-openings-trigger]")!.click();
  });
}

async function clickStart() {
  const start = [...(dropdown()?.querySelectorAll("button") ?? [])].find(
    (button) => button.textContent === "Home.TrainOpenings.Start",
  )!;
  await act(async () => {
    start.click();
  });
  return start;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.documents.clear();
  mocks.realTraining = false;
  mocks.resolution.selectedReference = null;
  mocks.resolution.referenceDb = null;
  mocks.notify.mockReset();
  localStorage.clear();
  sessionStorage.clear();
  store = createStore();
  store.set(practiceTrainMinutesAtom, 30);
  store.set(practiceNewPerSessionAtom, 10);
  store.set(referenceDbAtom, null);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  localStorage.clear();
  sessionStorage.clear();
});

test("the minute choice persists", async () => {
  await renderPopover(dueState());
  await open();
  const fortyFive = [...(dropdown()?.querySelectorAll("label, button, input") ?? [])].find((node) =>
    node.textContent?.includes("Home.TrainOpenings.Minutes:45"),
  );
  expect(fortyFive).toBeTruthy();
  await act(async () => {
    (fortyFive as HTMLElement).click();
  });
  expect(store.get(practiceTrainMinutesAtom)).toBe(45);
  await act(async () => root.unmount());
  const next = createStore();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <MantineProvider env="test">
        <Provider store={next}>
          <TrainOpeningsPopover
            launch={{ kind: "inNewTab", newTabId: "home" }}
            due={dueState()}
            listingInFlight={false}
            discoveryFailed={false}
            trigger={
              <button type="button" data-train-openings-trigger>
                Home.Card.TrainOpenings.Title
              </button>
            }
          />
        </Provider>
      </MantineProvider>,
    ),
  );
  expect(next.get(practiceTrainMinutesAtom)).toBe(45);
});

test("Start is disabled while discovery is in flight", async () => {
  await renderPopover(dueState({ discoveryPending: true }));
  await open();
  const start = [...(dropdown()?.querySelectorAll("button") ?? [])].find(
    (button) => button.textContent === "Home.TrainOpenings.Start",
  )!;
  expect(start.disabled).toBe(true);
});

test("Start is disabled while the Library listing is in flight", async () => {
  await renderPopover(dueState({ discoveryPending: false }), true);
  await open();
  const start = [...(dropdown()?.querySelectorAll("button") ?? [])].find(
    (button) => button.textContent === "Home.TrainOpenings.Start",
  )!;
  expect(start.disabled).toBe(true);
});

test("Start is disabled when a failed file sits beside a file with no eligible card", async () => {
  const row = repertoireRow("file-a");
  const failed = repertoireRow("file-b");
  const unseen = readyDeck(false);
  store.set(practiceNewPerSessionAtom, 0);
  store.set(deckAtomFamily(fileDeckKey(row.key)), unseen);
  store.set(deckAtomFamily(fileDeckKey(failed.key)), failedDeck());
  await renderPopover(
    dueState({
      decks: new Map([
        [row.key, unseen],
        [failed.key, failedDeck()],
      ]),
      incomplete: true,
      total: 0,
      rows: [
        { file: row, count: 0, failed: false },
        { file: failed, count: null, failed: true },
      ],
    }),
  );
  await open();
  const start = [...(dropdown()?.querySelectorAll("button") ?? [])].find(
    (button) => button.textContent === "Home.TrainOpenings.Start",
  )!;
  expect(start.disabled).toBe(true);
  expect(dropdown()?.textContent).toContain("Home.DuePractice.Incomplete");
  expect(dropdown()?.textContent).toContain("Home.DuePractice.NothingDue");
});

test("Start stays enabled beside a failed file", async () => {
  const row = repertoireRow("file-a");
  const failed = repertoireRow("file-b");
  await renderPopover(
    dueState({
      decks: new Map([
        [row.key, readyDeck(true)],
        [failed.key, failedDeck()],
      ]),
      incomplete: true,
      rows: [
        { file: row, count: 1, failed: false },
        { file: failed, count: null, failed: true },
      ],
    }),
  );
  await open();
  const start = [...(dropdown()?.querySelectorAll("button") ?? [])].find(
    (button) => button.textContent === "Home.TrainOpenings.Start",
  )!;
  expect(start.disabled).toBe(false);
  expect(dropdown()?.textContent).toContain("Home.DuePractice.Incomplete");
  expect(dropdown()?.textContent).not.toContain("Home.DuePractice.NothingDue");
});

test("the due total pluralises positions and the repertoires that have a count", async () => {
  await renderPopover(
    dueState({
      rows: [
        { file: repertoireRow("file-a"), count: 5, failed: false },
        { file: repertoireRow("file-b"), count: 0, failed: false },
        { file: repertoireRow("file-c"), count: null, failed: true },
        // A wholly paused repertoire is no repertoire to train; a partly paused one is.
        { file: repertoireRow("file-d"), count: 0, failed: false, pauseState: "all" },
        { file: repertoireRow("file-e"), count: 0, failed: false, pauseState: "partly" },
      ],
      total: 5,
    }),
  );
  await open();
  expect(dropdown()?.textContent).toContain(
    "Home.DuePractice.Total(Home.DuePractice.Positions#5|Home.DuePractice.Repertoires#3)",
  );
});

test("the nothing-due message appears only when Start is disabled for an empty library", async () => {
  const row = repertoireRow("file-a");
  const empty: PracticeDeckValue = {
    status: "ready",
    positions: [],
    revision: 1,
    generation: 0,
    unappliedReviews: 0,
    orphansAcknowledged: true,
  };
  await renderPopover(
    dueState({
      decks: new Map([[row.key, empty]]),
      total: 0,
      rows: [{ file: row, count: 0, failed: false }],
    }),
  );
  await open();
  const start = [...(dropdown()?.querySelectorAll("button") ?? [])].find(
    (button) => button.textContent === "Home.TrainOpenings.Start",
  )!;
  expect(start.disabled).toBe(true);
  expect(dropdown()?.textContent).toContain("Home.DuePractice.NothingDue");
});

test("shows the reference hint when none is selected", async () => {
  await renderPopover(dueState());
  await open();
  expect(dropdown()?.textContent).toContain("Home.TrainOpenings.NoReference");
  expect(dropdown()?.textContent).not.toContain("Collections.Unavailable");
});

test("shows the unavailable line when a selected reference is unusable", async () => {
  mocks.resolution.selectedReference = { id: { id: "db" }, kind: "database" };
  mocks.resolution.referenceDb = null;
  await renderPopover(dueState());
  await open();
  expect(dropdown()?.textContent).toContain("Collections.Unavailable");
  expect(dropdown()?.textContent).not.toContain("Home.TrainOpenings.NoReference");
});

const reference = { id: { id: "db" }, kind: "database" as const };

test("Start launches at once and hands the files without weights to the background count", async () => {
  mocks.realTraining = true;
  const unweighted = await whiteRepertoire("file-a");
  const weighted = await whiteRepertoire("file-b");
  weighted.deck.positions = weighted.deck.positions.map((card) => ({ ...card, weight: 0.5 }));
  const files = [unweighted, weighted];
  for (const file of files) {
    mocks.documents.set(file.row.key, file.document);
    store.set(deckAtomFamily(fileDeckKey(file.row.key)), file.deck);
  }
  mocks.resolution.selectedReference = reference;
  mocks.resolution.referenceDb = reference;
  store.set(practiceNewPerSessionAtom, 3);
  await renderPopover(
    dueState({
      decks: new Map(files.map((file) => [file.row.key, file.deck])),
      rows: files.map((file) => ({ file: file.row, count: 0, failed: false })),
    }),
  );
  await open();
  await clickStart();
  const launched = store.get(timedRunLaunchAtom)!;
  expect(launched.newTabId).toBe("home");
  // Two new cards per file: three are in the run, one waits for the count.
  expect(launched.candidates).toHaveLength(3);
  expect(launched.reserve).toHaveLength(1);
  expect(store.get(timedRunWeightsAtom)).toEqual({
    launchId: launched.id,
    files: [{ file: unweighted.row.key, document: unweighted.document }],
    weights: null,
  });
});

/** A white file of the given games; `paused` games carry `[Training "paused"]`. */
async function pausedRepertoire(
  key: string,
  games: { moves: string[]; paused: boolean; weight?: number }[],
) {
  const { buildDocument } = await import("@/state/repertoireDocument");
  const { createTreeStore } = await import("@/state/store/tree");
  const { buildFromTree } = await import("@/components/files/opening");
  const trees = games.map(({ moves, paused }) => {
    const builder = createTreeStore();
    expect(builder.getState().makeMoves({ payload: moves }).success).toBe(true);
    const state = builder.getState();
    return {
      ...state,
      headers: {
        ...state.headers,
        orientation: "white" as const,
        other: (paused ? { Training: "paused" } : {}) as Record<string, string>,
      },
    };
  });
  const document = buildDocument(
    "r1",
    trees.map((tree, index) => ({ index, stamp: `s${index}`, parsed: { tree, losses: [] } })),
    null,
  );
  const cards = trees.map((tree, index) =>
    buildFromTree(tree.root, "white", []).map((card) =>
      games[index].weight === undefined ? card : { ...card, weight: games[index].weight },
    ),
  );
  const deck: PracticeDeckValue = { ...readyDeck(false), positions: cards.flat() };
  return { row: repertoireRow(key), document, deck, cards };
}

test("Start trains no card only a paused chapter holds and leaves out a wholly paused file", async () => {
  mocks.realTraining = true;
  // The paused chapter's cards have no weight: they must not ask for a count either.
  const partly = await pausedRepertoire("file-a", [
    { moves: ["e4", "e5", "Nf3", "Nc6", "Bc4"], paused: false, weight: 0.5 },
    { moves: ["d4", "d5", "c4"], paused: true },
  ]);
  const wholly = await pausedRepertoire("file-b", [{ moves: ["c4", "e5", "Nc3"], paused: true }]);
  const files = [partly, wholly];
  for (const file of files) {
    mocks.documents.set(file.row.key, file.document);
    store.set(deckAtomFamily(fileDeckKey(file.row.key)), file.deck);
  }
  mocks.resolution.selectedReference = reference;
  mocks.resolution.referenceDb = reference;
  store.set(practiceNewPerSessionAtom, 10);
  await renderPopover(
    dueState({
      decks: new Map(files.map((file) => [file.row.key, file.deck])),
      rows: files.map((file) => ({ file: file.row, count: 0, failed: false })),
    }),
  );
  await open();
  await clickStart();
  const launched = store.get(timedRunLaunchAtom)!;
  const keys = (cards: Position[]) => cards.map((card) => getBoardState(card.fen));
  expect(launched.candidates.map((candidate) => candidate.positionKey).sort()).toEqual(
    keys(partly.cards[0]).sort(),
  );
  expect(launched.chapters.map((chapter) => [chapter.file, chapter.game])).toEqual([["file-a", 0]]);
  expect(store.get(timedRunWeightsAtom)).toBeNull();
  expect(mocks.notify).not.toHaveBeenCalled();
});

test("Start launches nothing when every due card belongs to a paused chapter", async () => {
  mocks.realTraining = true;
  const wholly = await pausedRepertoire("file-b", [{ moves: ["c4", "e5", "Nc3"], paused: true }]);
  mocks.documents.set(wholly.row.key, wholly.document);
  store.set(deckAtomFamily(fileDeckKey(wholly.row.key)), wholly.deck);
  await renderPopover(
    dueState({
      decks: new Map([[wholly.row.key, wholly.deck]]),
      rows: [{ file: wholly.row, count: 1, failed: false }],
    }),
  );
  await open();
  await clickStart();
  expect(store.get(timedRunLaunchAtom)).toBeNull();
  expect(mocks.notify).toHaveBeenCalledExactlyOnceWith({ message: "Home.DuePractice.NothingDue" });
});

test("without a reference database nothing is counted and the run starts", async () => {
  mocks.realTraining = true;
  const { row, document, deck } = await whiteRepertoire("file-a");
  mocks.documents.set(row.key, document);
  store.set(deckAtomFamily(fileDeckKey(row.key)), deck);
  await renderPopover(dueState({ decks: new Map([[row.key, deck]]) }));
  await open();
  await clickStart();
  expect(store.get(timedRunLaunchAtom)?.candidates).toHaveLength(2);
  expect(store.get(timedRunWeightsAtom)).toBeNull();
});

test("from the training day, Start opens a tab, hands it the run and shows it (#21)", async () => {
  mocks.realTraining = true;
  const { row, document: repertoire, deck } = await whiteRepertoire("file-a");
  mocks.documents.set(row.key, repertoire);
  store.set(deckAtomFamily(fileDeckKey(row.key)), deck);
  const openTab = vi.fn(async () => "opened-tab");
  const show = vi.fn(async () => {});
  const discard = vi.fn();
  await renderPopover(dueState({ decks: new Map([[row.key, deck]]) }), false, false, {
    kind: "openTab",
    openTab,
    show,
    discard,
  });
  await open();
  // Only the run starts here: preparing for an opponent needs a New Tab of its own.
  expect(document.querySelector("[data-prepare-opponent-open]")).toBeNull();
  await clickStart();
  expect(openTab).toHaveBeenCalledTimes(1);
  expect(store.get(timedRunLaunchAtom)?.newTabId).toBe("opened-tab");
  expect(show).toHaveBeenCalledTimes(1);
  expect(discard).not.toHaveBeenCalled();
});

test("from the training day, a tab that cannot be shown takes the run back (#21)", async () => {
  mocks.realTraining = true;
  const { row, document: repertoire, deck } = await whiteRepertoire("file-a");
  mocks.documents.set(row.key, repertoire);
  store.set(deckAtomFamily(fileDeckKey(row.key)), deck);
  const discard = vi.fn();
  await renderPopover(dueState({ decks: new Map([[row.key, deck]]) }), false, false, {
    kind: "openTab",
    openTab: async () => "opened-tab",
    show: async () => {
      throw new Error("navigation failed");
    },
    discard,
  });
  await open();
  await clickStart();
  expect(store.get(timedRunLaunchAtom)).toBeNull();
  // The tab opened for the run goes again: a failed Start leaves nothing behind.
  expect(discard).toHaveBeenCalledWith("opened-tab");
  expect(mocks.notify).toHaveBeenCalled();
});

test("from the training day, a refused tab starts nothing (#21)", async () => {
  mocks.realTraining = true;
  const { row, document: repertoire, deck } = await whiteRepertoire("file-a");
  mocks.documents.set(row.key, repertoire);
  store.set(deckAtomFamily(fileDeckKey(row.key)), deck);
  await renderPopover(dueState({ decks: new Map([[row.key, deck]]) }), false, false, {
    kind: "openTab",
    openTab: async () => null,
    show: async () => {},
    discard: () => {},
  });
  await open();
  await clickStart();
  expect(store.get(timedRunLaunchAtom)).toBeNull();
  expect(mocks.notify).toHaveBeenCalledWith(
    expect.objectContaining({ message: "Coach.Training.Today.StartFailed" }),
  );
});

test("from the training day, a tab opened after the popover closed is discarded (#21)", async () => {
  mocks.realTraining = true;
  const { row, document: repertoire, deck } = await whiteRepertoire("file-a");
  mocks.documents.set(row.key, repertoire);
  store.set(deckAtomFamily(fileDeckKey(row.key)), deck);
  let opened!: (tabId: string) => void;
  let seenSignal: AbortSignal | null = null;
  const discard = vi.fn();
  await renderPopover(dueState({ decks: new Map([[row.key, deck]]) }), false, false, {
    kind: "openTab",
    openTab: (signal) => {
      seenSignal = signal;
      return new Promise<string>((resolve) => {
        opened = resolve;
      });
    },
    show: async () => {},
    discard,
  });
  await open();
  await clickStart();
  await act(async () => {
    host.querySelector<HTMLButtonElement>("[data-train-openings-trigger]")!.click();
  });
  expect(seenSignal!.aborted).toBe(true);
  await act(async () => {
    opened("late-tab");
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(discard).toHaveBeenCalledWith("late-tab");
  expect(store.get(timedRunLaunchAtom)).toBeNull();
});

test("closing the popover while the files are read starts nothing", async () => {
  const due = dueState();
  const row = due.rows[0]!.file;
  store.set(deckAtomFamily(fileDeckKey(row.key)), readyDeck(true));
  let release!: (document: unknown) => void;
  mocks.documents.set(
    row.key,
    new Promise((resolve) => {
      release = resolve;
    }),
  );
  await renderPopover(due);
  await open();
  await clickStart();
  await act(async () => {
    host.querySelector<HTMLButtonElement>("[data-train-openings-trigger]")!.click();
  });
  await act(async () => {
    release({
      status: "ready",
      revision: "r1",
      games: [],
      complete: true,
      color: "white",
      tree: null,
    });
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(store.get(timedRunLaunchAtom)).toBeNull();
  expect(store.get(timedRunWeightsAtom)).toBeNull();
});

test("Start stays enabled for unseen-only chapters and disabled when nothing is eligible", async () => {
  const row = repertoireRow("file-a");
  const unseen = readyDeck(false);
  store.set(deckAtomFamily(fileDeckKey(row.key)), unseen);
  await renderPopover(
    dueState({
      decks: new Map([[row.key, unseen]]),
      total: 0,
      rows: [{ file: row, count: 0, failed: false }],
    }),
  );
  await open();
  let start = [...(dropdown()?.querySelectorAll("button") ?? [])].find(
    (button) => button.textContent === "Home.TrainOpenings.Start",
  )!;
  expect(start.disabled).toBe(false);
  expect(dropdown()?.textContent).not.toContain("Home.DuePractice.NothingDue");
  await clickStart();
  expect(store.get(timedRunLaunchAtom)).toBeTruthy();

  await act(async () => root.unmount());
  store = createStore();
  store.set(practiceTrainMinutesAtom, 30);
  store.set(practiceNewPerSessionAtom, 0);
  store.set(referenceDbAtom, null);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await renderPopover(
    dueState({
      decks: new Map([[row.key, unseen]]),
      total: 0,
      rows: [{ file: row, count: 0, failed: false }],
    }),
  );
  await open();
  start = [...(dropdown()?.querySelectorAll("button") ?? [])].find(
    (button) => button.textContent === "Home.TrainOpenings.Start",
  )!;
  expect(start.disabled).toBe(true);
  expect(dropdown()?.textContent).toContain("Home.DuePractice.NothingDue");
});

const E4_FEN = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
const D4_FEN = "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1";

function duePosition(fen: string, answer: string, weight: number): Position {
  return {
    fen,
    answer,
    weight,
    card: {
      ...createEmptyCard(new Date(Date.now() - 1000)),
      reps: 1,
    },
  };
}

function readyWeighted(fen: string, answer: string, weight: number): PracticeDeckValue {
  return {
    status: "ready",
    positions: [duePosition(fen, answer, weight)],
    revision: 1,
    generation: 0,
    unappliedReviews: 0,
    orphansAcknowledged: true,
  };
}

function writeBlocked(positions: Position[]): PracticeDeckValue {
  return {
    status: "write-blocked",
    positions,
    revision: 1,
    generation: 0,
    unappliedReviews: 0,
    orphansAcknowledged: true,
    error: { category: "unexpected", message: "write failed" },
  };
}

/** Files a and b as the due counts last saw them: a the more played. */
function twoWeightedFiles() {
  return dueState({
    decks: new Map([
      ["file-a", readyWeighted(E4_FEN, "e5", 0.8)],
      ["file-b", readyWeighted(D4_FEN, "d5", 0.3)],
    ]),
    rows: ["file-a", "file-b"].map((key) => ({
      file: repertoireRow(key),
      count: 1,
      failed: false,
    })),
    total: 2,
  });
}

test("a deck whose writes are blocked is left out of the launch", async () => {
  const rowA = repertoireRow("file-a");
  const rowB = repertoireRow("file-b");
  store.set(deckAtomFamily(fileDeckKey(rowA.key)), writeBlocked([duePosition(E4_FEN, "e5", 0.5)]));
  store.set(deckAtomFamily(fileDeckKey(rowB.key)), readyWeighted(D4_FEN, "d5", 0.3));
  await renderPopover(twoWeightedFiles());
  await open();
  await clickStart();
  const launched = store.get(timedRunLaunchAtom);
  expect(launched?.chapters.map((chapter) => chapter.file)).toEqual([rowB.key]);
  expect(launched?.candidates.map((candidate) => candidate.file)).toEqual([rowB.key]);
  // The file left out is counted in the notice.
  expect(mocks.notify).toHaveBeenCalledWith(
    expect.objectContaining({ message: "Home.TrainOpenings.FilesSkipped#1" }),
  );
});

test("the launch order follows the decks' current weights", async () => {
  store.set(deckAtomFamily(fileDeckKey("file-a")), readyWeighted(E4_FEN, "e5", 0.2));
  store.set(deckAtomFamily(fileDeckKey("file-b")), readyWeighted(D4_FEN, "d5", 0.9));
  await renderPopover(twoWeightedFiles());
  await open();
  await clickStart();
  const launched = store.get(timedRunLaunchAtom);
  expect(launched?.candidates.map((candidate) => candidate.file)).toEqual(["file-b", "file-a"]);
  expect(launched?.candidates.map((candidate) => candidate.weight)).toEqual([0.9, 0.2]);
});

test.each([
  ["whose deck step failed", "step"],
  ["whose document is unavailable", "unavailable"],
  ["whose document stopped at a bound", "bound"],
] as const)(
  "a file %s offers no candidate and is counted in the notice",
  async (_name, problem) => {
    const rowA = repertoireRow("file-a");
    const rowB = repertoireRow("file-b");
    const deckB = problem === "step" ? failedDeck() : readyWeighted(D4_FEN, "d5", 0.3);
    store.set(deckAtomFamily(fileDeckKey(rowA.key)), readyWeighted(E4_FEN, "e5", 0.4));
    store.set(deckAtomFamily(fileDeckKey(rowB.key)), deckB);
    if (problem === "unavailable") {
      mocks.documents.set(rowB.key, {
        status: "unavailable",
        error: { category: "unexpected", message: "gone" },
      });
    } else if (problem === "bound") {
      mocks.documents.set(rowB.key, {
        status: "ready",
        revision: "r1",
        games: [],
        complete: false,
        color: "white",
        tree: null,
        noTree: { reason: "bound", bound: "games" },
      });
    }
    await renderPopover(
      dueState({
        decks: new Map([
          [rowA.key, readyWeighted(E4_FEN, "e5", 0.4)],
          [rowB.key, deckB],
        ]),
        rows: [
          { file: rowA, count: 1, failed: false },
          { file: rowB, count: problem === "step" ? null : 1, failed: problem === "step" },
        ],
        total: 2,
      }),
    );
    await open();
    await clickStart();
    const launched = store.get(timedRunLaunchAtom);
    expect(launched?.candidates.map((candidate) => candidate.file)).toEqual([rowA.key]);
    expect(launched?.chapters.map((chapter) => chapter.file)).toEqual([rowA.key]);
    expect(mocks.notify).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Home.TrainOpenings.FilesSkipped#1" }),
    );
  },
);

test("a timed run trains the merged tree's cards in the tree tab and a black game's cards in that game", async () => {
  mocks.realTraining = true;
  const { buildDocument } = await import("@/state/repertoireDocument");
  const { createTreeStore } = await import("@/state/store/tree");
  const { buildFromTree } = await import("@/components/files/opening");
  const { getBoardState } = await import("@/utils/treeReducer");
  const game = (moves: string[], orientation: "white" | "black") => {
    const tree = createTreeStore();
    expect(tree.getState().makeMoves({ payload: moves }).success).toBe(true);
    const state = tree.getState();
    return { ...state, headers: { ...state.headers, orientation } };
  };
  const white = game(["e4", "e5", "Nf3"], "white");
  const black = game(["e4", "e5", "Nf3", "Nc6"], "black");
  const row = repertoireRow("file-a");
  mocks.documents.set(
    row.key,
    buildDocument(
      "r1",
      [white, black].map((tree, index) => ({
        index,
        stamp: `s${index}`,
        parsed: { tree, losses: [] },
      })),
      null,
    ),
  );
  const dueCards = (cards: Position[]) =>
    cards.map((card) => ({
      ...card,
      card: { ...card.card, reps: 1, due: new Date(Date.now() - 1000) },
    }));
  const whiteCards = dueCards(buildFromTree(white.root, "white", []));
  const blackCards = dueCards(buildFromTree(black.root, "black", []));
  const deck: PracticeDeckValue = { ...readyDeck(true), positions: [...whiteCards, ...blackCards] };
  store.set(deckAtomFamily(fileDeckKey(row.key)), deck);
  await renderPopover(dueState({ decks: new Map([[row.key, deck]]) }));
  await open();
  await clickStart();
  const launched = store.get(timedRunLaunchAtom)!;
  const gameOf = new Map(
    launched.candidates.map((candidate) => [candidate.positionKey, candidate.game]),
  );
  // One white and one black game: the repertoire is White and the white game is its tree.
  for (const card of whiteCards) expect(gameOf.get(getBoardState(card.fen))).toBe("tree");
  for (const card of blackCards) expect(gameOf.get(getBoardState(card.fen))).toBe(1);
  expect(launched.chapters.map((chapter) => chapter.game)).toEqual(["tree", 1]);
});

test("offers to prepare for an opponent, and goes on with or opens a saved preparation", async () => {
  const [entry] = withStartedPreparation(
    [],
    {
      playerName: "Pressler, Paul",
      database: "mega.db3",
      opponentColor: "white",
      ...defaultPreparationSettings({}, 10),
      positions: [],
    },
    Date.now(),
    crypto.randomUUID(),
  );
  store.set(savedPreparationsAtom, []);
  // Start below launches a run, which closes the popover.
  store.set(deckAtomFamily(fileDeckKey("file-a")), readyDeck(true));
  await renderPopover(dueState());
  await open();
  const click = async (selector: string) => {
    const found = await vi.waitFor(() => {
      const element = document.querySelector<HTMLElement>(selector);
      expect(element).not.toBeNull();
      return element!;
    });
    await act(async () => found.click());
  };
  const dialog = () => document.querySelector("[data-test-prepare]")?.textContent;
  expect(document.querySelector("[data-saved-preparations]")).toBeNull();
  await click("[data-prepare-opponent-open]");
  await vi.waitFor(() => expect(dialog()).toBe("home new"));
  await click("[data-test-prepare]");
  expect(dialog()).toBeUndefined();

  await act(async () => store.set(savedPreparationsAtom, [entry]));
  await open();
  await click("[data-saved-preparation] button");
  await vi.waitFor(() => expect(dialog()).toBe("home Pressler, Paul"));
  await click("[data-test-prepare]");

  await open();
  await click('[data-saved-preparation] button[aria-label="Home.Prepare.Open"]');
  await vi.waitFor(() => expect(mocks.openSaved).toHaveBeenCalledTimes(1));
  expect(mocks.openSaved.mock.calls[0][0].owner).toBe(entry);

  // Another click, and leaving the page, stop what was being opened.
  const signal = (call: number) => mocks.openSaved.mock.calls[call][0].signal;
  await click('[data-saved-preparation] button[aria-label="Home.Prepare.Open"]');
  await vi.waitFor(() => expect(mocks.openSaved).toHaveBeenCalledTimes(2));
  expect([signal(0).aborted, signal(1).aborted]).toEqual([true, false]);
  await click("[data-prepare-opponent-open]");
  expect(signal(1).aborted).toBe(true);
  await click("[data-test-prepare]");
  await open();
  await click('[data-saved-preparation] button[aria-label="Home.Prepare.Open"]');
  await vi.waitFor(() => expect(mocks.openSaved).toHaveBeenCalledTimes(3));
  await clickStart();
  expect(signal(2).aborted).toBe(true);

  // A failure is told; one that comes after the page moved on is not.
  mocks.notify.mockClear();
  await open();
  mocks.openSaved.mockRejectedValueOnce(new Error("route"));
  await click('[data-saved-preparation] button[aria-label="Home.Prepare.Open"]');
  await vi.waitFor(() => expect(mocks.notify).toHaveBeenCalledTimes(1));
  let fail!: (error: Error) => void;
  mocks.openSaved.mockReturnValueOnce(new Promise((_resolve, reject) => (fail = reject)));
  await click('[data-saved-preparation] button[aria-label="Home.Prepare.Open"]');
  await vi.waitFor(() => expect(mocks.openSaved).toHaveBeenCalledTimes(5));
  await act(async () => root.render(null));
  expect(signal(4).aborted).toBe(true);
  await act(async () => fail(new Error("route")));
  expect(mocks.notify).toHaveBeenCalledTimes(1);
});

test("a saved preparation shows its progress only once every repertoire was read", async () => {
  const due = dueState();
  const [entry] = withStartedPreparation(
    [],
    {
      playerName: "Pressler, Paul",
      database: "mega.db3",
      opponentColor: "white",
      ...defaultPreparationSettings({}, 10),
      positions: ["0123456789abcdef"],
    },
    Date.now(),
    crypto.randomUUID(),
  );
  store.set(savedPreparationsAtom, [entry]);
  const text = async () => {
    const list = await vi.waitFor(() => {
      const found = document.querySelector("[data-saved-preparation]");
      expect(found).not.toBeNull();
      return found!;
    });
    return list.textContent;
  };
  await renderPopover(due);
  await open();
  expect(await text()).toContain("Home.Prepare.Progress");
  await renderPopover({ ...due, decks: new Map() }, true);
  expect(await text()).not.toContain("Home.Prepare.Progress");
  await renderPopover({ ...due, discoveryPending: true });
  expect(await text()).not.toContain("Home.Prepare.Progress");
  await renderPopover({ ...due, incomplete: true });
  expect(await text()).not.toContain("Home.Prepare.Progress");
  await renderPopover(due, false, true);
  expect(await text()).not.toContain("Home.Prepare.Progress");
});
