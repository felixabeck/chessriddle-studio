import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { DatabaseHandle, FileWorkspaceHandle, Player } from "@/bindings";
import type { IndexedRepertoireFile } from "@/state/repertoireIndex";
import {
  fileWorkspaceAtom,
  moveNotationTypeAtom,
  opponentPreparationAtom,
  practiceTrainMinutesAtom,
  preparationDefencesAtom,
} from "@/state/atoms";
import { INITIAL_BOARD_STATE } from "@/utils/preparationGraph";
import { installMatchMediaStub } from "@/tests/matchMedia";
import {
  boardAfter,
  buildChapter,
  line,
  makeFile,
  statsOfGames,
} from "@/tests/preparationFixtures";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { stubScrollIntoView } from "@/tests/scrollIntoView";
import { chooseSelectOption } from "@/tests/select";
import PlayerPreparation from "./PlayerPreparation";
import { formatChance } from "./PreparationTable";

type Deferred = {
  signal: AbortSignal;
  fens: string[];
  resolve: (value: Map<string, unknown>) => void;
  reject: (error: unknown) => void;
};
const mocks = vi.hoisted(() => ({
  readRepertoireIndex: vi.fn(),
  fetchBatchStatistics: vi.fn(),
  openFile: vi.fn(async () => null),
  readDecks: vi.fn(),
  warn: vi.fn(),
  counts: [] as Deferred[],
  reference: {} as Record<string, unknown>,
  notifyReference: new Set<() => void>(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "en-US" },
    t: (key: string, values?: Record<string, unknown>) =>
      values
        ? `${key}(${Object.entries(values)
            .map(([name, value]) => `${name}=${String(value)}`)
            .join(",")})`
        : key,
  }),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/state/repertoireIndex", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/state/repertoireIndex")>()),
  refreshRepertoireIndex: async () => undefined,
  readRepertoireIndex: mocks.readRepertoireIndex,
}));
vi.mock("@/utils/repertoire", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/repertoire")>()),
  fetchBatchStatistics: mocks.fetchBatchStatistics,
  fetchBatchCounts: (fens: string[], _db: unknown, signal: AbortSignal) =>
    new Promise((resolve, reject) => mocks.counts.push({ signal, fens, resolve, reject })),
}));
vi.mock("@/utils/preparationRun", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/preparationRun")>()),
  readPreparationDecks: mocks.readDecks,
}));
vi.mock("@/platform/errors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/errors")>()),
  warnSafely: mocks.warn,
}));
vi.mock("@/utils/openFile", () => ({ openFile: mocks.openFile }));
vi.mock("@/utils/openTreeTab", () => ({ treeLandingOf: async () => null }));
vi.mock("./useOnlineGames", () => ({ useOnlineGames: () => undefined }));
vi.mock("@/components/panels/practice/useReferenceResolution", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useReferenceResolution: () =>
      useSyncExternalStore(
        (notify) => {
          mocks.notifyReference.add(notify);
          return () => mocks.notifyReference.delete(notify);
        },
        () => mocks.reference,
      ),
  };
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();
const restoreScrollIntoView = stubScrollIntoView();
afterAll(() => restoreScrollIntoView());

const cardDb: DatabaseHandle = { id: { id: "db" }, kind: "database" };
const player: Player = { id: 7, name: "Pressler, Paul", elo: 2000, game_count: 50 };
const black = (...chapters: string[]) =>
  chapters.map(
    (moves, chapter) =>
      buildChapter({
        chapter,
        headers: { orientation: "black" },
        moves: line(...moves.split(" ")),
      }).chapter,
  );
const at = (moves: string) => boardAfter(moves.split(" "));

function referenceOf(key: string | null, change: Record<string, unknown> = {}) {
  const db = key === null ? null : { id: { id: key }, kind: "database" };
  return {
    selectedReference: db,
    referenceDb: db,
    referenceKey: key,
    currencyGeneration: undefined,
    currencyPending: false,
    ...change,
  };
}

test("a chance that rounds to nothing reads as below one per cent", () => {
  expect([0.004, 0.005, 0.426, 1].map(formatChance)).toEqual(["< 1 %", "1 %", "43 %", "100 %"]);
});

describe("the lines of a preparation", () => {
  let container: HTMLDivElement;
  let root: Root;
  let store: ReturnType<typeof createStore>;

  beforeEach(() => {
    localStorage.clear();
    mocks.openFile.mockClear();
    mocks.warn.mockClear();
    mocks.readDecks.mockReset().mockReturnValue(new Promise(() => undefined));
    mocks.counts.length = 0;
    mocks.reference = referenceOf(null);
    store = createStore();
    store.set(fileWorkspaceAtom, {
      id: { id: "ws" },
      kind: "fileWorkspace",
    } as FileWorkspaceHandle);
    store.set(opponentPreparationAtom, null);
    store.set(practiceTrainMinutesAtom, 10);
    store.set(moveNotationTypeAtom, "letters");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  const start = () => container.querySelector<HTMLButtonElement>("[data-preparation-train-start]")!;
  const startSignal = (call = 0) => mocks.readDecks.mock.calls[call][2] as AbortSignal;
  const scopeSelect = () => container.querySelector<HTMLInputElement>("[data-preparation-scope]")!;
  const defences = () => [
    ...container.querySelectorAll<HTMLInputElement>("input[data-preparation-defence]"),
  ];
  const show = async (files: IndexedRepertoireFile[], games: ReturnType<typeof statsOfGames>) => {
    mocks.readRepertoireIndex.mockReturnValue({ files, partial: false, partialReason: null });
    mocks.fetchBatchStatistics.mockResolvedValue(games);
    await act(async () => {
      root.render(
        <Provider store={store}>
          <MantineProvider>
            <PlayerPreparation player={player} file={cardDb} />
          </MantineProvider>
        </Provider>,
      );
    });
    await vi.waitFor(() =>
      expect(container.querySelector("[data-preparation-train-start]")).not.toBeNull(),
    );
  };
  const setReference = async (next: Record<string, unknown>) =>
    act(async () => {
      mocks.reference = next;
      for (const notify of mocks.notifyReference) notify();
    });

  const button = () => container.querySelector("[data-preparation-train-start]")!.textContent;
  const group = (moves: string) =>
    [...container.querySelectorAll<HTMLElement>("[data-preparation-group]")].find(
      (item) => item.dataset.preparationGroup?.replaceAll("\u00a0", " ") === moves,
    )!;
  const tick = async (box: Element | null) => act(async () => (box as HTMLInputElement).click());
  const groupBox = (moves: string) => group(moves).querySelector<HTMLInputElement>("input")!;
  const rowBoxes = (moves: string) => [
    ...group(moves).querySelectorAll<HTMLInputElement>("[data-preparation-line-row] input"),
  ];

  const files = [
    makeFile("Caro", black("e4 c6 d4 d5 Nc3 dxe4")),
    makeFile("Sicilian", black("e4 c5 Nf3 d6 d4 cxd4")),
    makeFile("Dutch", black("Nf3 f5 g3 Nf6", "Nf3 f5 d3 d6")),
  ];
  const games = statsOfGames([
    { moves: "e4 e5 d4", year: 2006, count: 5 },
    { moves: "Nf3 f5 g3 d6", year: 2020, count: 12 },
    { moves: "Nf3 f5 d3 d5", year: 2020, count: 4 },
  ]);

  test("ticks decide how many positions the training has, and an old first move starts unticked", async () => {
    await show(files, games);
    expect(groupBox("1. e4").checked).toBe(false);
    expect(groupBox("1. Nf3").checked).toBe(true);
    const size = (count: number) =>
      `Databases.Preparation.TrainPositions(count=${count},minutes=1)`;
    expect(button()).toBe(size(3));

    await tick(groupBox("1. e4"));
    // After 1. e4 both defences, and what they go on to as common replies.
    expect(button()).toBe("Databases.Preparation.TrainPositions(count=8,minutes=2)");
    expect(container.querySelector("[data-preparation-session]")?.textContent).toBe(
      "Databases.Preparation.SessionParts(own=4,replies=4,name=Pressler)",
    );
    await tick(groupBox("1. e4"));

    const [first] = rowBoxes("1. Nf3");
    await tick(first);
    expect(button()).toBe(size(2));
    expect(groupBox("1. Nf3").indeterminate).toBe(true);
    // Ticking the group again takes the line back in.
    await tick(groupBox("1. Nf3"));
    expect(rowBoxes("1. Nf3").every((box) => box.checked)).toBe(true);
    expect(button()).toBe(size(3));
  });

  test("a tick in a row does not open the line", async () => {
    await show(files, games);
    await tick(rowBoxes("1. Nf3")[0]);
    const row = group("1. Nf3").querySelector<HTMLElement>("[data-preparation-line-row]")!;
    await act(async () => {
      rowBoxes("1. Nf3")[0].dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", bubbles: true }),
      );
    });
    expect(mocks.openFile).not.toHaveBeenCalled();
    await act(async () => row.click());
    await vi.waitFor(() => expect(mocks.openFile).toHaveBeenCalledTimes(1));
  });

  test("the chosen defence takes the other file out and is remembered for the next opponent", async () => {
    await show(files, games);
    await tick(groupBox("1. e4"));
    const select = group("1. e4").querySelector<HTMLInputElement>("[data-preparation-defence]")!;
    await chooseSelectOption(select, "c5");
    expect(button()).toBe("Databases.Preparation.TrainPositions(count=6,minutes=2)");
    expect(store.get(opponentPreparationAtom)?.choices).toEqual({ [at("e4")]: "c5" });
    expect(store.get(preparationDefencesAtom)).toEqual({ [at("e4")]: "c5" });

    await act(async () => root.render(null));
    store.set(opponentPreparationAtom, null);
    await show(files, games);
    expect(store.get(opponentPreparationAtom)?.choices).toEqual({ [at("e4")]: "c5" });
  });

  test("the scope changes what is trained without a new search", async () => {
    await show(files, games);
    await tick(groupBox("1. e4"));
    const searches = mocks.fetchBatchStatistics.mock.calls.length;
    const scope = container.querySelector<HTMLInputElement>("[data-preparation-scope]")!;
    await chooseSelectOption(scope, "strict");
    expect(button()).toBe("Databases.Preparation.TrainPositions(count=4,minutes=1)");
    expect(container.querySelector("[data-preparation-session]")).toBeNull();
    expect(mocks.fetchBatchStatistics.mock.calls).toHaveLength(searches);
    // One ranking for everything still tells his positions from the common replies.
    await chooseSelectOption(scopeSelect(), "all");
    expect(container.querySelector("[data-preparation-session]")?.textContent).toBe(
      "Databases.Preparation.SessionParts(own=4,replies=4,name=Pressler)",
    );
  });

  test("a training being prepared stops when what it would train changes", async () => {
    mocks.reference = referenceOf("ref");
    await show(files, games);
    await act(async () => start().click());
    // Starting does not wait for the general frequencies, and their arrival does not stop it.
    expect(mocks.readDecks).toHaveBeenCalledTimes(1);
    await act(async () => mocks.counts[0].resolve(new Map()));
    expect(startSignal().aborted).toBe(false);
    await chooseSelectOption(scopeSelect(), "strict");
    expect(startSignal().aborted).toBe(true);

    await act(async () => start().click());
    await tick(rowBoxes("1. Nf3")[0]);
    expect(startSignal(1).aborted).toBe(true);

    await act(async () => start().click());
    await chooseSelectOption(
      group("1. e4").querySelector<HTMLInputElement>("[data-preparation-defence]")!,
      "c5",
    );
    expect(startSignal(2).aborted).toBe(true);
  });

  test("a remembered defence the files do not hold counts as all, and all can be chosen again", async () => {
    store.set(preparationDefencesAtom, { [at("e4")]: "e5" });
    await show(files, games);
    await tick(groupBox("1. e4"));
    const defence = () =>
      group("1. e4").querySelector<HTMLInputElement>("[data-preparation-defence]")!;
    expect(defence().value).toBe("Databases.Preparation.AllDefences");
    await chooseSelectOption(defence(), "c5");
    expect(defence().value).toContain("c5");
    await chooseSelectOption(defence(), "Databases.Preparation.AllDefences");
    expect(store.get(opponentPreparationAtom)?.choices).toEqual({});
    expect(store.get(preparationDefencesAtom)).toEqual({});
  });

  test("the user's own first move can be chosen against a Black opponent", async () => {
    const white = (moves: string) => [
      buildChapter({
        chapter: 0,
        headers: { orientation: "white" },
        moves: line(...moves.split(" ")),
      }).chapter,
    ];
    await show(
      [...files, makeFile("King", white("e4 e5 Nf3")), makeFile("Queen", white("d4 d5 c4"))],
      statsOfGames([{ moves: "e4 e5 Nc3", year: 2026, count: 30 }]),
    );
    await tick(container.querySelector('input[type="radio"][value="black"]'));
    await vi.waitFor(() => expect(defences()).toHaveLength(1));
    await chooseSelectOption(defences()[0], "d4");
    expect(store.get(opponentPreparationAtom)?.choices).toEqual({ [INITIAL_BOARD_STATE]: "d4" });
  });

  test("a choice where the chapters start in mid-game is shown with its move number", async () => {
    const after = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
    const from = (moves: string) => [
      buildChapter({
        chapter: 0,
        fen: after,
        headers: { orientation: "black" },
        moves: line(...moves.split(" ")),
      }).chapter,
    ];
    await show(
      [makeFile("Caro", from("c6 d4")), makeFile("Sicilian", from("c5 Nf3"))],
      statsOfGames([{ moves: "e4 c5 Nf3", year: 2026, count: 30 }]),
    );
    expect(defences()).toHaveLength(1);
    await chooseSelectOption(defences()[0], "c5");
    expect(defences()[0].value.replaceAll("\u00a0", " ")).toContain("1... c5 (Sicilian)");
    expect(store.get(opponentPreparationAtom)?.choices).toEqual({ [at("e4")]: "c5" });
  });

  test("too few recent games widen the period, and the tab says so", async () => {
    await show(files, games);
    const summary = () => container.querySelector("[data-preparation-summary]")!.textContent;
    // 21 games in every window: the first one is enough.
    expect(summary()).not.toContain("Widened");
    expect(summary()).toContain("period=Databases.Opponent.ThreeYears");

    await act(async () => root.render(null));
    store.set(opponentPreparationAtom, null);
    await show(files, statsOfGames([{ moves: "Nf3 f5 g3 d6", year: 2020, count: 12 }]));
    expect(summary()).toContain("Databases.Preparation.Widened");
    expect(summary()).toContain("period=Databases.OpeningTree.AllGames");
  });

  test("a minimum changed during the search counts for its result", async () => {
    let finish!: (value: unknown) => void;
    await show(files, games);
    mocks.fetchBatchStatistics.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await act(async () =>
      container.querySelector<HTMLButtonElement>("[data-preparation-refresh]")!.click(),
    );
    await chooseSelectOption(
      container.querySelector<HTMLInputElement>("[data-preparation-min-games]")!,
      "5",
    );
    await act(async () => finish(games));
    const preparation = store.get(opponentPreparationAtom)!;
    expect(preparation.minGames).toBe(5);
    // His four games with 2. d3 no longer make a line.
    expect(preparation.views.otb.playedPositions.has(at("Nf3 f5 d3"))).toBe(false);
  });

  describe("general frequencies", () => {
    const status = () =>
      container.querySelector<HTMLElement>("[data-preparation-reference]")?.dataset
        .preparationReference;
    const reach = (moves: string) =>
      store.get(opponentPreparationAtom)!.views.otb.reach.get(at(moves))!;
    const counts = new Map([
      [at("Nf3 f5"), { moves: [{ move: "g3", white: 1, draw: 0, black: 0 }], total: 1 }],
      [
        at("e4 c5"),
        {
          moves: [
            { move: "Nf3", white: 1, draw: 0, black: 0 },
            { move: "c3", white: 9, draw: 0, black: 0 },
          ],
          total: 10,
        },
      ],
    ]);

    test("without a reference database none is asked, and the tab says so", async () => {
      await show(files, games);
      expect(status()).toBe("none");
      expect(mocks.counts).toHaveLength(0);
    });

    test("a running count holds nothing back; when it arrives the likelihoods follow it", async () => {
      mocks.reference = referenceOf("ref");
      await show(files, games);
      expect(status()).toBe("pending");
      expect(container.querySelector("[data-preparation-train-start]")).toHaveProperty(
        "disabled",
        false,
      );
      expect(mocks.counts).toHaveLength(1);
      expect(mocks.counts[0].fens).toContain(at("e4 c6"));
      const id = store.get(opponentPreparationAtom)!.id;
      const before = reach("e4 c5 Nf3");
      await act(async () => mocks.counts[0].resolve(counts));
      expect(status()).toBeUndefined();
      expect(store.get(opponentPreparationAtom)!.id).toBe(id);
      expect(reach("e4 c5 Nf3")).toBeCloseTo(before / 10);

      // Another setting keeps them and asks for nothing.
      await chooseSelectOption(
        container.querySelector<HTMLInputElement>("[data-preparation-min-games]")!,
        "2",
      );
      expect(reach("e4 c5 Nf3")).toBeCloseTo(before / 10);
      expect(mocks.counts).toHaveLength(1);
    });

    test("a failed count can be asked again", async () => {
      mocks.reference = referenceOf("ref");
      await show(files, games);
      await act(async () => mocks.counts[0].reject(new Error("index is broken")));
      expect(status()).toBe("failed");
      expect(mocks.warn).toHaveBeenCalledWith(expect.stringContaining("could not be counted"));
      await tick(container.querySelector("[data-preparation-reference] button"));
      expect(status()).toBe("pending");
      expect(mocks.counts).toHaveLength(2);
    });

    test("counts once found are used again when the tab comes back", async () => {
      mocks.reference = referenceOf("ref");
      await show(files, games);
      await act(async () => mocks.counts[0].resolve(counts));
      await act(async () => root.render(null));
      // A linked reference database is checked again first; the counts stay meanwhile.
      mocks.reference = referenceOf("ref", { referenceDb: null, currencyPending: true });
      await show(files, games);
      expect(status()).toBeUndefined();
      await setReference(referenceOf("ref"));
      expect(status()).toBeUndefined();
      expect(mocks.counts).toHaveLength(1);
    });

    test("nothing is counted for a preparation that is not shown", async () => {
      mocks.reference = referenceOf("ref");
      await show(files, games);
      const shown = store.get(opponentPreparationAtom)!;
      await act(async () => root.render(null));
      mocks.counts.length = 0;
      mocks.fetchBatchStatistics.mockReturnValue(new Promise(() => undefined));
      await act(async () =>
        root.render(
          <Provider store={store}>
            <MantineProvider>
              <PlayerPreparation player={{ ...player, id: 8 }} file={cardDb} />
            </MantineProvider>
          </Provider>,
        ),
      );
      expect(container.querySelector("[data-preparation-loading]")).not.toBeNull();
      expect(mocks.counts).toHaveLength(0);
      expect(store.get(opponentPreparationAtom)).toBe(shown);
    });

    test("another or a changed reference database asks anew and drops the old answer", async () => {
      mocks.reference = referenceOf("ref");
      await show(files, games);
      await setReference(referenceOf("other"));
      expect(mocks.counts).toHaveLength(2);
      expect(mocks.counts[0].signal.aborted).toBe(true);
      await act(async () => mocks.counts[0].reject(new Error("cancelled")));
      expect(status()).toBe("pending");
      await act(async () => mocks.counts[1].resolve(counts));
      expect(status()).toBeUndefined();
      await setReference(referenceOf("other", { currencyGeneration: 2 }));
      expect(mocks.counts).toHaveLength(3);
      await setReference(referenceOf("other", { currencyGeneration: 3 }));
      await act(async () => mocks.counts[2].resolve(counts));
      expect(status()).toBe("pending");
      await setReference(referenceOf("other", { referenceDb: null, currencyPending: true }));
      expect(mocks.counts[3].signal.aborted).toBe(true);
      expect(status()).toBe("pending");
      // The failed check of the database repeats by itself, so there is nothing to press.
      await setReference(
        referenceOf("other", { referenceDb: null, currencyError: new Error("gone") }),
      );
      expect(status()).toBe("failed");
      expect(container.querySelector("[data-preparation-reference] button")).toBeNull();
      expect(mocks.warn).toHaveBeenCalledWith(expect.stringContaining("could not be checked"));
    });

    test("leaving the tab stops the count", async () => {
      mocks.reference = referenceOf("ref");
      await show(files, games);
      await act(async () => root.render(null));
      expect(mocks.counts[0].signal.aborted).toBe(true);
    });
  });
});
