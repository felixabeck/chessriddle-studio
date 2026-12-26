import { MantineProvider } from "@mantine/core";
import { playersComparisonOf } from "@/state/explorerPlayers";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { DatabaseHandle, FileWorkspaceHandle, Player, PositionStats } from "@/bindings";
import type { FileMetadata } from "@/components/files/file";
import { recordDatabaseWrite } from "@/platform/databaseWrites";
import { INITIAL_FEN } from "chessops/fen";
import {
  closingTabsAtom,
  activeTabAtom,
  fileWorkspaceAtom,
  moveNotationTypeAtom,
  opponentPreparationAtom,
  pinnedExplorerComparisonFamily,
  pinnedExplorerDatabaseFamily,
  pinnedExplorerFurtherColumnsFamily,
  tabFamily,
  tabPreparationViewFamily,
  tabsAtom,
  trainingPauseRevisionAtom,
} from "@/state/atoms";
import { createMemoryDatabaseViewStore } from "@/state/store/database";
import { createTreeStore } from "@/state/store/tree";
import type { RepertoireSnapshot } from "@/state/repertoireIndex";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { chooseSelectOption } from "@/tests/select";
import { stubScrollIntoView } from "@/tests/scrollIntoView";
import { databaseHandleKey } from "@/utils/db";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import type { Tab } from "@/utils/tabs";
import PersonalPlayerCard from "../home/PersonalCard";
import { DatabaseViewStateContext } from "./DatabaseViewStateContext";
import type { OnlineGames } from "./useOnlineGames";
import { preparationStartDate } from "@/utils/opponentPreparation";
import PlayerPreparation from "./PlayerPreparation";
import classes from "./PlayerPreparation.module.css";
import { INITIAL_BOARD_STATE } from "@/utils/preparationGraph";

/** This test's database tab view, kept in memory. */
const viewStore = createMemoryDatabaseViewStore("test-view");

const mocks = vi.hoisted(() => ({
  refreshRepertoireIndex: vi.fn(),
  collectionForDatabase: vi.fn(),
  readRepertoireIndex: vi.fn(),
  fetchBatchStatistics: vi.fn(),
  useOnlineGames: vi.fn(),
  openFile: vi.fn(),
  navigate: vi.fn(),
  notifyUnlessCancelled: vi.fn(),
  writeGamesOrientation: vi.fn(async (): Promise<void> => undefined),
}));

vi.mock("@/platform/tauri", async (importOriginal) => {
  const { tauri } = await importOriginal<typeof import("@/platform/tauri")>();
  const answers = { collectionForDatabase: mocks.collectionForDatabase };
  return {
    tauri: new Proxy(tauri, {
      get: (target, name) => Reflect.get(name in answers ? answers : target, name),
    }),
  };
});
vi.mock("@/utils/fileGameWrite", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/fileGameWrite")>()),
  writeGamesOrientation: mocks.writeGamesOrientation,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "en-US" },
    t: (key: string, opts?: Record<string, unknown>) => {
      if (!opts) return key;
      const parts = Object.entries(opts)
        .filter(([k]) => k !== "defaultValue")
        .map(([k, v]) => `${k}=${String(v)}`);
      return parts.length > 0 ? `${key}(${parts.join(",")})` : key;
    },
  }),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("@/components/panels/database/DatabaseLoader", () => ({
  default: ({ label, progressId }: { label: string; progressId: string }) => (
    <div data-database-loader data-progress-id={progressId}>
      {label}
    </div>
  ),
}));
vi.mock("@/state/repertoireIndex", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/state/repertoireIndex")>()),
  refreshRepertoireIndex: mocks.refreshRepertoireIndex,
  readRepertoireIndex: mocks.readRepertoireIndex,
}));
// His own games are read beside the statistics; none here.
vi.mock("@/utils/preparationGames", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/preparationGames")>()),
  fetchOpponentGames: async () => [],
}));
vi.mock("@/utils/repertoire", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/repertoire")>()),
  fetchBatchStatistics: mocks.fetchBatchStatistics,
}));
vi.mock("./useOnlineGames", () => ({
  useOnlineGames: mocks.useOnlineGames,
}));
vi.mock("@/utils/openFile", () => ({
  openFile: mocks.openFile,
}));
const treeTab = vi.hoisted(() => ({ treeLandingOf: vi.fn() }));
vi.mock("@/utils/openTreeTab", () => treeTab);
vi.mock("@/components/files/notifyError", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/files/notifyError")>()),
  notifyUnlessCancelled: mocks.notifyUnlessCancelled,
}));
vi.mock("../common/FideInfo", () => ({ default: () => null }));
vi.mock("./PlayerOpeningTree", () => ({ default: () => null }));
vi.mock("../home/PersonalCardPanels/OverviewPanel", () => ({ default: () => null }));
vi.mock("../home/PersonalCardPanels/RatingsPanel", () => ({ default: () => null }));
vi.mock("../home/PersonalCardPanels/OpeningsPanel", () => ({ default: () => null }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();
const restoreScrollIntoView = stubScrollIntoView();
afterAll(() => restoreScrollIntoView());

const workspace: FileWorkspaceHandle = { id: { id: "ws-1" }, kind: "fileWorkspace" };
const cardDb: DatabaseHandle = { id: { id: "db-otb" }, kind: "database" };
const onlineDb: DatabaseHandle = { id: { id: "db-online" }, kind: "database" };
const player: Player = { id: 7, name: "Carlsen, Magnus", elo: 2830, game_count: 50 };

const repFile: FileMetadata = {
  type: "file",
  name: "Black vs e4",
  handle: { id: { id: "file-black" }, kind: "fileWorkspace" },
  numGames: 1,
  metadata: { type: "repertoire", tags: [] },
  lastModified: 1,
};

const AFTER_E4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -";
const AFTER_D4 = "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq -";
const AFTER_D4_D5 = "rnbqkbnr/ppp1pppp/8/3p4/3P4/8/PPP1PPPP/RNBQKBNR w KQkq -";
const AFTER_E4_C5 = "rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq -";

function makeSnapshot(overrides?: Partial<RepertoireSnapshot>): RepertoireSnapshot {
  return {
    signature: "read-1",
    files: [
      {
        workspaceKey: fileWorkspaceKey(repFile.handle),
        label: repFile.name,
        path: repFile.name,
        file: repFile,
        partial: false,
        chapters: [
          {
            chapter: 0,
            headers: {
              orientation: "black",
              white: "Sicilian",
              black: "Mainline",
              event: "?",
            },
            nodes: [
              {
                boardState: INITIAL_BOARD_STATE,
                parent: -1,
                san: null,
                path: [],
                halfMoves: 0,
                hasContinuation: true,
              },
              {
                boardState: AFTER_E4,
                parent: 0,
                san: "e4",
                path: [0],
                halfMoves: 1,
                hasContinuation: true,
              },
              {
                boardState: AFTER_E4_C5,
                parent: 1,
                san: "c5",
                path: [0, 0],
                halfMoves: 2,
                hasContinuation: false,
              },
            ],
          },
        ],
      },
    ],
    partial: false,
    partialReason: null,
    ...overrides,
  };
}

function statRow(move: string, white: number, last_played = "2026.05.10"): PositionStats {
  return {
    move,
    white,
    draw: 0,
    black: 0,
    unknown: 0,
    last_played,
    rating_bands: [],
    year_counts: [],
    recent: [],
  };
}

function makeStatsMap(): Map<string, PositionStats[]> {
  return new Map([
    // Enough games for the automatic period to stay with the last three years.
    [INITIAL_BOARD_STATE, [statRow("e4", 10), statRow("d4", 14)]],
    [AFTER_E4, [statRow("c5", 6)]],
    [AFTER_E4_C5, [statRow("Nf3", 6, "2026.08.01")]],
  ]);
}

/** 35 lines below 1. e4 c5: one first move with more lines than a list opens by itself. */
function manyLineNodes() {
  const [start, e4, c5] = makeSnapshot().files[0].chapters[0].nodes;
  return [
    start,
    e4,
    { ...c5, hasContinuation: true },
    ...Array.from({ length: 35 }, (_, i) => ({
      boardState: `fen-line-${i} b - -`,
      parent: 2,
      san: `M${i}`,
      path: [0, 0, i],
      halfMoves: 3,
      hasContinuation: false,
    })),
  ];
}

function manyLineStats(): [string, PositionStats[]][] {
  return [
    [AFTER_E4, [statRow("c5", 40)]],
    [AFTER_E4_C5, [statRow("M0", 40)]],
    ...Array.from({ length: 35 }, (_, i): [string, PositionStats[]] => [
      `fen-line-${i} b - -`,
      [statRow("*", 40 - i)],
    ]),
  ];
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

describe("PlayerPreparation", () => {
  let container: HTMLDivElement;
  let root: Root;
  let store: ReturnType<typeof createStore>;

  beforeEach(() => {
    vi.clearAllMocks();
    // By default the merged tree does not hold the line: the game that holds it opens.
    treeTab.treeLandingOf.mockReset().mockResolvedValue(null);
    store = createStore();
    // Persisted in localStorage, so a test that switches to letters would leak into the next.
    store.set(moveNotationTypeAtom, "symbols");
    store.set(fileWorkspaceAtom, workspace);
    store.set(opponentPreparationAtom, null);
    store.set(tabsAtom, []);
    store.set(activeTabAtom, null);
    mocks.useOnlineGames.mockReturnValue(undefined);
    mocks.collectionForDatabase.mockResolvedValue(null);
    mocks.refreshRepertoireIndex.mockResolvedValue(undefined);
    mocks.readRepertoireIndex.mockReturnValue(makeSnapshot());
    mocks.fetchBatchStatistics.mockResolvedValue(makeStatsMap());
    mocks.navigate.mockResolvedValue(undefined);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  const renderTab = async (online?: OnlineGames, targetPlayer: Player = player) => {
    mocks.useOnlineGames.mockReturnValue(online);
    await act(async () => {
      root.render(
        <Provider store={store}>
          <MantineProvider>
            <PlayerPreparation player={targetPlayer} file={cardDb} />
          </MantineProvider>
        </Provider>,
      );
    });
  };

  function periodInput() {
    const label = [
      ...container.querySelectorAll<HTMLLabelElement>("[data-preparation-toolbar] label"),
    ].find((item) => item.textContent?.trim() === "Databases.OpeningTree.Since");
    const input = label?.htmlFor
      ? (document.getElementById(label.htmlFor) as HTMLInputElement | null)
      : null;
    if (!input) throw new Error("Since select is not rendered");
    return input;
  }

  const openGroup = async () => {
    const toggle = await vi.waitFor(() => {
      const found = container.querySelector<HTMLButtonElement>(
        '[data-preparation-group] button[aria-expanded="false"]',
      );
      expect(found).not.toBeNull();
      return found!;
    });
    await act(async () => toggle.click());
  };

  function minGamesInput() {
    const input = container.querySelector<HTMLInputElement>("[data-preparation-min-games]");
    if (!input) throw new Error("Minimum games select is not rendered");
    return input;
  }

  test("unreadable repertoire shows failure state with Retry and never 'no repertoire'", async () => {
    mocks.readRepertoireIndex.mockReturnValue(
      makeSnapshot({ files: [], partial: true, partialReason: "listing-failed" }),
    );
    await renderTab();

    await vi.waitFor(() => {
      expect(container.querySelector("[data-preparation-repertoire-error]")).not.toBeNull();
    });
    expect(container.querySelector("[data-preparation-empty-repertoire]")).toBeNull();
    expect(mocks.fetchBatchStatistics).not.toHaveBeenCalled();

    // Retry recovers when repertoire becomes readable.
    mocks.readRepertoireIndex.mockReturnValue(makeSnapshot());
    const retryBtn = container.querySelector<HTMLButtonElement>(
      "[data-preparation-repertoire-error] button",
    )!;
    await act(async () => retryBtn.click());

    await vi.waitFor(() => {
      expect(container.querySelector("[data-preparation-lines]")).not.toBeNull();
    });
    expect(mocks.fetchBatchStatistics).toHaveBeenCalledTimes(1);
  });

  test("a preparation is computed again once a chapter is paused or resumed, and says when all are paused", async () => {
    mocks.readRepertoireIndex.mockReturnValue(makeSnapshot());
    await renderTab();
    await vi.waitFor(() => {
      expect(container.querySelector("[data-preparation-lines]")).not.toBeNull();
    });
    expect(mocks.fetchBatchStatistics).toHaveBeenCalledTimes(1);

    // The only chapter of the user's colour is paused.
    const [file] = makeSnapshot().files;
    mocks.readRepertoireIndex.mockReturnValue(
      makeSnapshot({
        files: [{ ...file, chapters: [{ ...file.chapters[0], trainingPaused: true }] }],
      }),
    );
    await act(async () => store.set(trainingPauseRevisionAtom, (count) => count + 1));
    await vi.waitFor(() => {
      expect(
        container.querySelector('[data-preparation-empty-repertoire="paused"]'),
      ).not.toBeNull();
    });
    expect(
      container.querySelector('[data-preparation-empty-repertoire="paused"]')?.textContent,
    ).toContain("Databases.Preparation.ChaptersPaused");
    expect(container.querySelector("[data-preparation-lines]")).toBeNull();
    expect(mocks.fetchBatchStatistics).toHaveBeenCalledTimes(1);
  });

  test("partial index with no chapters of user's colour is reported as repertoire failure", async () => {
    mocks.readRepertoireIndex.mockReturnValue(
      makeSnapshot({ files: [], partial: true, partialReason: "read-failed" }),
    );
    await renderTab();

    await vi.waitFor(() => {
      expect(container.querySelector("[data-preparation-repertoire-error]")).not.toBeNull();
    });
    expect(container.querySelector("[data-preparation-empty-repertoire]")).toBeNull();
    expect(mocks.fetchBatchStatistics).not.toHaveBeenCalled();
  });

  test("empty repertoire states (no workspace, no files, no matching colour) start no search", async () => {
    // 1. No workspace
    store.set(fileWorkspaceAtom, null);
    await renderTab();
    expect(
      container.querySelector('[data-preparation-empty-repertoire="no-workspace"]'),
    ).not.toBeNull();
    expect(mocks.fetchBatchStatistics).not.toHaveBeenCalled();

    // 2. No files
    store.set(fileWorkspaceAtom, workspace);
    mocks.readRepertoireIndex.mockReturnValue({
      files: [],
      partial: false,
      partialReason: null,
    });
    await renderTab();
    await vi.waitFor(() => {
      expect(
        container.querySelector('[data-preparation-empty-repertoire="no-files"]'),
      ).not.toBeNull();
    });
    expect(mocks.fetchBatchStatistics).not.toHaveBeenCalled();

    // 3. No chapters of user's colour (opponent plays White -> user needs Black, only White exists)
    mocks.readRepertoireIndex.mockReturnValue(
      makeSnapshot({
        files: [
          {
            ...makeSnapshot().files[0],
            chapters: [
              {
                ...makeSnapshot().files[0].chapters[0],
                headers: { orientation: "white", white: "White rep", black: "?", event: "?" },
              },
            ],
          },
        ],
      }),
    );
    const refreshBtn = container.querySelector<HTMLButtonElement>("[data-preparation-refresh]")!;
    await act(async () => refreshBtn.click());
    await vi.waitFor(() => {
      expect(
        container.querySelector('[data-preparation-empty-repertoire="no-color-chapters"]'),
      ).not.toBeNull();
    });
    expect(mocks.fetchBatchStatistics).not.toHaveBeenCalled();
    // White chapters only: nothing is missing a colour, so no colour notice.
    expect(container.querySelector("[data-repertoire-color-notice]")).toBeNull();

    // 4. A Black file whose chapters have no colour counts as White and is named, so the
    // player can set its colour from here.
    mocks.readRepertoireIndex.mockReturnValue(
      makeSnapshot({
        files: [
          {
            ...makeSnapshot().files[0],
            chapters: [
              {
                ...makeSnapshot().files[0].chapters[0],
                headers: { white: "Sicilian", black: "Mainline", event: "?" },
              },
            ],
          },
        ],
      }),
    );
    await act(async () => refreshBtn.click());
    await vi.waitFor(() => {
      expect(container.querySelector("[data-repertoire-color-notice]")).not.toBeNull();
    });
    expect(
      container.querySelector('[data-preparation-empty-repertoire="no-color-chapters"]'),
    ).not.toBeNull();
    expect(container.querySelectorAll("[data-repertoire-color-file]")).toHaveLength(1);
  });

  test("an uncolored repertoire beside the results is named, and setting its color reruns", async () => {
    const uncoloredFile: FileMetadata = {
      ...repFile,
      name: "Dutch",
      handle: { id: { id: "file-dutch" }, kind: "fileWorkspace" },
    };
    const base = makeSnapshot();
    mocks.readRepertoireIndex.mockReturnValue(
      makeSnapshot({
        files: [
          ...base.files,
          {
            workspaceKey: fileWorkspaceKey(uncoloredFile.handle),
            label: uncoloredFile.name,
            path: uncoloredFile.name,
            file: uncoloredFile,
            partial: false,
            chapters: [
              {
                ...base.files[0].chapters[0],
                headers: { orientation: "black", white: "Dutch", black: "Main", event: "?" },
              },
              {
                ...base.files[0].chapters[0],
                chapter: 1,
                headers: { white: "Dutch", black: "1.c4", event: "?" },
              },
            ],
          },
        ],
      }),
    );
    await renderTab();
    await vi.waitFor(() => {
      expect(container.querySelector("[data-preparation-lines]")).not.toBeNull();
    });
    const notice = container.querySelector("[data-repertoire-color-notice]");
    expect(notice?.querySelectorAll("[data-repertoire-color-file]")).toHaveLength(1);
    expect(mocks.fetchBatchStatistics).toHaveBeenCalledTimes(1);

    await act(async () =>
      container.querySelector<HTMLButtonElement>("[data-repertoire-color-file] button")!.click(),
    );
    const save = await vi.waitFor(() => {
      const found = document.querySelector<HTMLButtonElement>("[data-repertoire-color-save]");
      expect(found).not.toBeNull();
      return found!;
    });
    await act(async () => save.click());

    expect(mocks.writeGamesOrientation).toHaveBeenCalledWith(uncoloredFile.handle, [1], "black");
    await vi.waitFor(() => expect(mocks.fetchBatchStatistics).toHaveBeenCalledTimes(2));
  });

  test("partial repertoire with chapters shows results alongside a partial notice", async () => {
    mocks.readRepertoireIndex.mockReturnValue(
      makeSnapshot({ partial: true, partialReason: "bound-reached" }),
    );
    await renderTab();

    await vi.waitFor(() => {
      expect(container.querySelector("[data-preparation-partial]")).not.toBeNull();
      expect(container.querySelector("[data-preparation-lines]")).not.toBeNull();
      expect(container.querySelector("[data-preparation-gaps]")).not.toBeNull();
    });
  });

  test("opponent with no games shows empty state naming the selection", async () => {
    mocks.fetchBatchStatistics.mockResolvedValue(new Map());
    await renderTab();

    await vi.waitFor(() => {
      const noGames = container.querySelector("[data-preparation-no-games]");
      expect(noGames).not.toBeNull();
      expect(noGames?.textContent).toContain("Carlsen");
    });
  });

  test("card search failure shows inline error with Retry and aborts the same run's online search", async () => {
    const otbDeferred = deferred<Map<string, PositionStats[]>>();
    const onlineDeferred = deferred<Map<string, PositionStats[]>>();
    let onlineSignal: AbortSignal | undefined;

    mocks.fetchBatchStatistics.mockImplementation(
      (_fens: string[], db: DatabaseHandle, _filter: unknown, signal?: AbortSignal) => {
        if (db.id.id === onlineDb.id.id) {
          onlineSignal = signal;
          return onlineDeferred.promise;
        }
        return otbDeferred.promise;
      },
    );

    await renderTab({
      file: onlineDb,
      accounts: [{ provider: "lichess", username: "DrNykterstein" }],
      lookup: { kind: "found", player: 99 },
    });

    await vi.waitFor(() => {
      expect(mocks.fetchBatchStatistics).toHaveBeenCalledTimes(2);
    });
    expect(onlineSignal?.aborted).toBe(false);

    await act(async () => {
      otbDeferred.reject(new Error("database corrupt"));
    });

    await vi.waitFor(() => {
      expect(container.querySelector("[data-preparation-search-error]")).not.toBeNull();
    });
    expect(onlineSignal?.aborted).toBe(true);

    // Retry works.
    mocks.fetchBatchStatistics.mockResolvedValue(makeStatsMap());
    const retryBtn = container.querySelector<HTMLButtonElement>(
      "[data-preparation-search-error] button",
    )!;
    await act(async () => retryBtn.click());
    await vi.waitFor(() => {
      expect(container.querySelector("[data-preparation-lines]")).not.toBeNull();
    });
  });

  test("online unavailable or failed keeps OTB results, disables Online & Both, and shows notice", async () => {
    // Case 1: lookup unavailable
    await renderTab({
      file: onlineDb,
      accounts: [{ provider: "lichess", username: "DrNykterstein" }],
      lookup: { kind: "unavailable" },
    });

    await vi.waitFor(() => {
      expect(container.querySelector("[data-preparation-lines]")).not.toBeNull();
    });
    expect(container.querySelector("[data-preparation-online-unavailable]")).not.toBeNull();
    expect(
      container.querySelector<HTMLInputElement>('[data-preparation-source] input[value="online"]')
        ?.disabled,
    ).toBe(true);
    expect(
      container.querySelector<HTMLInputElement>('[data-preparation-source] input[value="both"]')
        ?.disabled,
    ).toBe(true);

    // Case 2: lookup found, online search fails
    store.set(opponentPreparationAtom, null);
    mocks.fetchBatchStatistics.mockImplementation((_fens: string[], db: DatabaseHandle) => {
      if (db.id.id === onlineDb.id.id) {
        return Promise.reject(new Error("online db error"));
      }
      return Promise.resolve(makeStatsMap());
    });
    await renderTab({
      file: onlineDb,
      accounts: [{ provider: "lichess", username: "DrNykterstein" }],
      lookup: { kind: "found", player: 99 },
    });

    await vi.waitFor(() => {
      expect(container.querySelector("[data-preparation-online-unavailable]")).not.toBeNull();
      expect(container.querySelector("[data-preparation-lines]")).not.toBeNull();
    });
    expect(
      container.querySelector<HTMLInputElement>('[data-preparation-source] input[value="online"]')
        ?.disabled,
    ).toBe(true);
  });

  test("stale result after identity change is dropped", async () => {
    const whiteRun = deferred<Map<string, PositionStats[]>>();
    const blackRun = deferred<Map<string, PositionStats[]>>();
    let whiteSignal: AbortSignal | undefined;

    mocks.readRepertoireIndex.mockReturnValue(
      makeSnapshot({
        files: [
          {
            ...makeSnapshot().files[0],
            chapters: [
              makeSnapshot().files[0].chapters[0],
              {
                chapter: 1,
                headers: { orientation: "white", white: "White vs c5", black: "?", event: "?" },
                nodes: [
                  {
                    boardState: INITIAL_BOARD_STATE,
                    parent: -1,
                    san: null,
                    path: [],
                    halfMoves: 0,
                    hasContinuation: false,
                  },
                ],
              },
            ],
          },
        ],
      }),
    );

    mocks.fetchBatchStatistics.mockImplementation(
      (
        _fens: string[],
        _db: DatabaseHandle,
        filter: { player1?: number | null; player2?: number | null },
        signal?: AbortSignal,
      ) => {
        if (filter.player1 != null) {
          whiteSignal = signal;
          return whiteRun.promise;
        }
        return blackRun.promise;
      },
    );

    await renderTab();
    await vi.waitFor(() => expect(mocks.fetchBatchStatistics).toHaveBeenCalledTimes(1));

    // Switch opponent colour to Black before White run finishes.
    const blackRadio = container.querySelector<HTMLInputElement>(
      '[data-preparation-toolbar] input[value="black"]',
    )!;
    await act(async () => blackRadio.click());
    await vi.waitFor(() => expect(mocks.fetchBatchStatistics).toHaveBeenCalledTimes(2));
    expect(whiteSignal?.aborted).toBe(true);

    // Late arrival from first run is ignored.
    await act(async () => {
      whiteRun.resolve(makeStatsMap());
    });
    expect(store.get(opponentPreparationAtom)).toBeNull();

    // Current run settles and applies.
    await act(async () => {
      blackRun.resolve(new Map([[INITIAL_BOARD_STATE, [statRow("e4", 3)]]]));
    });
    await vi.waitFor(() => {
      expect(store.get(opponentPreparationAtom)?.opponentColor).toBe("black");
    });
  });

  test("Refresh aborts earlier run and drops its late result", async () => {
    const firstRun = deferred<Map<string, PositionStats[]>>();
    const secondRun = deferred<Map<string, PositionStats[]>>();
    let firstSignal: AbortSignal | undefined;
    let callCount = 0;

    mocks.fetchBatchStatistics.mockImplementation(
      (_fens: string[], _db: DatabaseHandle, _filter: unknown, signal?: AbortSignal) => {
        callCount += 1;
        if (callCount === 1) {
          firstSignal = signal;
          return firstRun.promise;
        }
        return secondRun.promise;
      },
    );

    await renderTab();
    await vi.waitFor(() => expect(callCount).toBe(1));

    const refreshBtn = container.querySelector<HTMLButtonElement>("[data-preparation-refresh]")!;
    await act(async () => refreshBtn.click());
    await vi.waitFor(() => expect(callCount).toBe(2));
    expect(firstSignal?.aborted).toBe(true);

    // First run resolves late -> ignored.
    await act(async () => {
      firstRun.resolve(new Map([[INITIAL_BOARD_STATE, [statRow("e4", 99)]]]));
    });
    expect(store.get(opponentPreparationAtom)).toBeNull();

    // Second run resolves -> applied.
    await act(async () => {
      secondRun.resolve(makeStatsMap());
    });
    await vi.waitFor(() => {
      expect(store.get(opponentPreparationAtom)?.views.otb.total).toBe(24);
    });
  });

  test("unmounting aborts the in-flight search", async () => {
    const run = deferred<Map<string, PositionStats[]>>();
    let capturedSignal: AbortSignal | undefined;
    mocks.fetchBatchStatistics.mockImplementation(
      (_fens: string[], _db: DatabaseHandle, _filter: unknown, signal?: AbortSignal) => {
        capturedSignal = signal;
        return run.promise;
      },
    );

    await renderTab();
    await vi.waitFor(() => expect(capturedSignal).toBeDefined());
    expect(capturedSignal?.aborted).toBe(false);

    await act(async () => root.unmount());
    expect(capturedSignal?.aborted).toBe(true);
    // Re-create root for afterEach cleanup.
    root = createRoot(container);
  });

  test("opening a line reuses an existing chapter tab and sets its preparation view", async () => {
    const existingTab: Tab = {
      name: "Sicilian",
      value: "existing-tab-1",
      type: "analysis",
      gameOrigin: { kind: "file", file: repFile, gameNumber: 0 },
    };
    store.set(tabsAtom, [existingTab]);
    await renderTab();

    await vi.waitFor(() => {
      expect(container.querySelector("[data-preparation-line-row]")).not.toBeNull();
    });

    const row = container.querySelector<HTMLTableRowElement>("[data-preparation-line-row]")!;
    await act(async () => row.click());

    await vi.waitFor(() => expect(store.get(activeTabAtom)).toBe("existing-tab-1"));
    expect(mocks.openFile).not.toHaveBeenCalled();
    expect(mocks.navigate).toHaveBeenCalledWith({ to: "/" });
    const view = store.get(tabPreparationViewFamily("existing-tab-1"));
    expect(view).toEqual({
      preparationId: store.get(opponentPreparationAtom)!.id,
      landing: { path: [0, 0], boardState: AFTER_E4_C5 },
      showAllLines: false,
    });
  });

  test("a line of the merged tree opens the file's tree tab at the tree's path (C6)", async () => {
    const landing = { path: [0, 0, 0], boardState: AFTER_E4_C5 };
    treeTab.treeLandingOf.mockResolvedValue(landing);
    mocks.openFile.mockResolvedValue("tree-tab");
    await renderTab();
    await vi.waitFor(() => {
      expect(container.querySelector("[data-preparation-line-row]")).not.toBeNull();
    });
    const row = container.querySelector<HTMLTableRowElement>("[data-preparation-line-row]")!;
    await act(async () => row.click());
    await vi.waitFor(() => expect(mocks.openFile).toHaveBeenCalledOnce());
    // The user plays the side the opponent does not: Black against this White opponent.
    expect(treeTab.treeLandingOf).toHaveBeenCalledWith(repFile, AFTER_E4_C5, "black");
    expect(mocks.openFile.mock.calls[0][2]).not.toHaveProperty("gameNumber");
    await vi.waitFor(() =>
      expect(store.get(tabPreparationViewFamily("tree-tab"))).toMatchObject({ landing }),
    );

    // Opened again, the tree tab is activated, not the game tab of the same file.
    const gameTab: Tab = {
      name: "Sicilian",
      value: "game-tab",
      type: "analysis",
      gameOrigin: { kind: "file", file: repFile, gameNumber: 0 },
    };
    const tree: Tab = {
      name: "Repertoire",
      value: "tree-tab",
      type: "analysis",
      gameOrigin: { kind: "repertoireTree", file: repFile },
    };
    store.set(tabsAtom, [gameTab, tree]);
    mocks.openFile.mockClear();
    await act(async () => row.click());
    await vi.waitFor(() => expect(store.get(activeTabAtom)).toBe("tree-tab"));
    expect(mocks.openFile).not.toHaveBeenCalled();

    // A tree tab being closed is not reused: the file opens again.
    store.set(activeTabAtom, "game-tab");
    store.set(closingTabsAtom, new Set(["tree-tab"]));
    await act(async () => row.click());
    await vi.waitFor(() => expect(mocks.openFile).toHaveBeenCalledOnce());
    expect(mocks.openFile.mock.calls[0][2]).not.toHaveProperty("gameNumber");
    expect(store.get(activeTabAtom)).toBe("game-tab");
  });

  test("a tree that cannot be looked up shows the line in the game that holds it", async () => {
    treeTab.treeLandingOf.mockRejectedValue(new Error("chunk failed"));
    mocks.openFile.mockResolvedValue("game-tab");
    await renderTab();
    await vi.waitFor(() => {
      expect(container.querySelector("[data-preparation-line-row]")).not.toBeNull();
    });
    const row = container.querySelector<HTMLTableRowElement>("[data-preparation-line-row]")!;
    await act(async () => row.click());
    await vi.waitFor(() => expect(mocks.openFile).toHaveBeenCalledOnce());
    expect(mocks.openFile.mock.calls[0][2]).toMatchObject({ gameNumber: 0 });
  });

  test("opening a line opens a new tab, ignores overlapping activation, and reports failures without navigating", async () => {
    const openDeferred = deferred<string | null>();
    mocks.openFile.mockReturnValue(openDeferred.promise);
    await renderTab();

    await vi.waitFor(() => {
      expect(container.querySelector("[data-preparation-line-row]")).not.toBeNull();
    });

    const row = container.querySelector<HTMLTableRowElement>("[data-preparation-line-row]")!;
    // First click starts opening; second click while opening is ignored.
    await act(async () => {
      row.click();
      row.click();
    });
    expect(mocks.openFile).toHaveBeenCalledTimes(1);

    await act(async () => {
      openDeferred.resolve("new-tab-2");
    });
    expect(mocks.navigate).toHaveBeenCalledWith({ to: "/" });
    expect(store.get(tabPreparationViewFamily("new-tab-2"))).toEqual({
      preparationId: store.get(opponentPreparationAtom)!.id,
      landing: { path: [0, 0], boardState: AFTER_E4_C5 },
      showAllLines: false,
    });

    // Failure: stays on Preparation tab, sets no preparation view, reports failure via files domain.
    mocks.navigate.mockClear();
    const failure = new Error("file missing");
    mocks.openFile.mockRejectedValueOnce(failure);
    await act(async () => row.click());
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.notifyUnlessCancelled).toHaveBeenCalledWith("Common.Error", failure, "files");

    // Refused/cancelled tab creation (resolves null): reports nothing and does not navigate.
    mocks.notifyUnlessCancelled.mockClear();
    mocks.openFile.mockResolvedValueOnce(null);
    await act(async () => row.click());
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.notifyUnlessCancelled).not.toHaveBeenCalled();
  });

  test("selected Online source survives a period change and remount as the single owner in opponentPreparationAtom", async () => {
    const otbStats = new Map([
      [INITIAL_BOARD_STATE, [statRow("e4", 10)]],
      [AFTER_E4, [statRow("c5", 6)]],
      [AFTER_E4_C5, [statRow("Nf3", 6, "2026.08.01")]],
    ]);
    const onlineStats = new Map([
      [INITIAL_BOARD_STATE, [statRow("e4", 20), statRow("d4", 5)]],
      [AFTER_E4, [statRow("c5", 15)]],
      [AFTER_E4_C5, [statRow("Nc3", 15, "2026.10.01")]],
    ]);
    mocks.fetchBatchStatistics.mockImplementation((_fens: string[], db: DatabaseHandle) =>
      Promise.resolve(db.id.id === onlineDb.id.id ? onlineStats : otbStats),
    );
    const online: OnlineGames = {
      file: onlineDb,
      accounts: [{ provider: "lichess", username: "DrNykterstein" }],
      lookup: { kind: "found", player: 99 },
    };

    await renderTab(online);
    await vi.waitFor(() => {
      expect(container.querySelector("[data-preparation-lines]")).not.toBeNull();
    });

    // Switch to Online.
    const onlineRadio = container.querySelector<HTMLInputElement>(
      '[data-preparation-source] input[value="online"]',
    )!;
    await act(async () => onlineRadio.click());
    expect(store.get(opponentPreparationAtom)?.source).toBe("online");

    // Change period -> new run finishes -> Online stays stored and selected.
    await chooseSelectOption(periodInput(), "1");
    await vi.waitFor(() => {
      expect(store.get(opponentPreparationAtom)?.period).toBe(1);
    });
    expect(store.get(opponentPreparationAtom)?.source).toBe("online");
    expect(
      container.querySelector<HTMLInputElement>('[data-preparation-source] input[value="online"]')
        ?.checked,
    ).toBe(true);

    // Remount -> Online stays shown and stored.
    await act(async () => root.unmount());
    root = createRoot(container);
    await renderTab(online);
    expect(store.get(opponentPreparationAtom)?.source).toBe("online");
    expect(
      container.querySelector<HTMLInputElement>('[data-preparation-source] input[value="online"]')
        ?.checked,
    ).toBe(true);
  });

  test("refused existing-tab activation stays on Preparation tab and sets no preparation view", async () => {
    const existingTab: Tab = {
      name: "Sicilian",
      value: "existing-tab-refused",
      type: "analysis",
      gameOrigin: { kind: "file", file: repFile, gameNumber: 0 },
    };
    store.set(tabsAtom, [existingTab]);
    await renderTab();
    await vi.waitFor(() => {
      expect(container.querySelector("[data-preparation-line-row]")).not.toBeNull();
    });

    // Simulate sessionStorage refusing the active-tab commit so `atoms.set(activeTabAtom, ...)` returns false.
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Quota exceeded", "QuotaExceededError");
    });
    try {
      const row = container.querySelector<HTMLTableRowElement>("[data-preparation-line-row]")!;
      await act(async () => row.click());
      expect(mocks.navigate).not.toHaveBeenCalled();
      expect(store.get(tabPreparationViewFamily("existing-tab-refused"))).toBeNull();
    } finally {
      setItemSpy.mockRestore();
    }
  });

  test("backend-initiated cancellation while run is current surfaces failure for card and online searches", async () => {
    // Card search backend-initiated cancellation (isCurrent() is still true) -> shows search failure with Retry.
    mocks.fetchBatchStatistics.mockRejectedValueOnce(
      new DOMException("Cancellation", "AbortError"),
    );
    await renderTab();
    await vi.waitFor(() => {
      expect(container.querySelector("[data-preparation-search-error]")).not.toBeNull();
    });
    expect(container.querySelector("[data-preparation-loading]")).toBeNull();
    expect(container.querySelector("[data-preparation-search-error]")?.textContent).toContain(
      "Databases.LoadError.Title",
    );
    expect(
      container.querySelector("[data-preparation-search-error] button")?.textContent,
    ).toContain("Common.Retry");

    // Online search backend-initiated cancellation while card search succeeds -> treated as online failure.
    store.set(opponentPreparationAtom, null);
    mocks.fetchBatchStatistics.mockImplementation((_fens: string[], db: DatabaseHandle) => {
      if (db.id.id === onlineDb.id.id) {
        return Promise.reject(new DOMException("Cancellation", "AbortError"));
      }
      return Promise.resolve(makeStatsMap());
    });
    await renderTab({
      file: onlineDb,
      accounts: [{ provider: "lichess", username: "DrNykterstein" }],
      lookup: { kind: "found", player: 99 },
    });
    await vi.waitFor(() => {
      expect(container.querySelector("[data-preparation-online-unavailable]")).not.toBeNull();
      expect(container.querySelector("[data-preparation-lines]")).not.toBeNull();
    });
    expect(
      container.querySelector<HTMLInputElement>('[data-preparation-source] input[value="online"]')
        ?.disabled,
    ).toBe(true);
  });

  test("OTB + Online shows counts on switch, switches views without refetching, and pending disables Online/Both without unavailable alert", async () => {
    // Pending online lookup disables Online/Both without showing the unavailable alert.
    await renderTab({
      file: onlineDb,
      accounts: [{ provider: "lichess", username: "DrNykterstein" }],
      lookup: { kind: "pending" },
    });
    await vi.waitFor(() => {
      expect(container.querySelector("[data-preparation-lines]")).not.toBeNull();
    });
    expect(container.querySelector("[data-preparation-online-unavailable]")).toBeNull();
    expect(
      container.querySelector<HTMLInputElement>('[data-preparation-source] input[value="online"]')
        ?.disabled,
    ).toBe(true);
    expect(
      container.querySelector<HTMLInputElement>('[data-preparation-source] input[value="both"]')
        ?.disabled,
    ).toBe(true);

    // Found online player: OTB + Online run populates all three views; switching triggers zero fetches.
    const otbStats = new Map([
      [INITIAL_BOARD_STATE, [statRow("e4", 10)]],
      [AFTER_E4, [statRow("c5", 6)]],
      [AFTER_E4_C5, [statRow("Nf3", 6)]],
    ]);
    const onlineStats = new Map([
      [INITIAL_BOARD_STATE, [statRow("e4", 20), statRow("d4", 5)]],
      [AFTER_E4, [statRow("c5", 15)]],
      [AFTER_E4_C5, [statRow("Nc3", 15)]],
    ]);
    mocks.fetchBatchStatistics.mockReset();
    mocks.fetchBatchStatistics.mockImplementation((_fens: string[], db: DatabaseHandle) =>
      Promise.resolve(db.id.id === onlineDb.id.id ? onlineStats : otbStats),
    );
    await renderTab({
      file: onlineDb,
      accounts: [{ provider: "lichess", username: "DrNykterstein" }],
      lookup: { kind: "found", player: 99 },
    });
    await vi.waitFor(() => {
      expect(container.querySelector("[data-preparation-source]")?.textContent).toContain("· 10");
      expect(container.querySelector("[data-preparation-source]")?.textContent).toContain("· 25");
      expect(container.querySelector("[data-preparation-source]")?.textContent).toContain("· 35");
    });
    expect(mocks.fetchBatchStatistics).toHaveBeenCalledTimes(2);

    // Switch to Online and Both without triggering any additional fetch.
    const onlineRadio = container.querySelector<HTMLInputElement>(
      '[data-preparation-source] input[value="online"]',
    )!;
    await act(async () => onlineRadio.click());
    expect(container.querySelector("[data-preparation-gaps]")?.textContent).toContain("♘c3");
    expect(container.querySelector("[data-preparation-gaps]")?.textContent).not.toContain("♘f3");

    const bothRadio = container.querySelector<HTMLInputElement>(
      '[data-preparation-source] input[value="both"]',
    )!;
    await act(async () => bothRadio.click());
    expect(container.querySelector("[data-preparation-gaps]")?.textContent).toContain("♘c3");
    expect(container.querySelector("[data-preparation-gaps]")?.textContent).toContain("♘f3");
    expect(mocks.fetchBatchStatistics).toHaveBeenCalledTimes(2);
  });

  test("numbers moves from a custom chapter root, numbers a Black gap move and follows letter notation", async () => {
    store.set(moveNotationTypeAtom, "letters");
    const afterE4E5 = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq -";
    const afterE4E5Nf3 = "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq -";
    // A White chapter that starts after 1.e4 (Black to move, half-move 1).
    const whiteFile: FileMetadata = { ...repFile, name: "White after e4" };
    mocks.readRepertoireIndex.mockReturnValue(
      makeSnapshot({
        files: [
          {
            workspaceKey: fileWorkspaceKey(whiteFile.handle),
            label: whiteFile.name,
            path: whiteFile.name,
            file: whiteFile,
            partial: false,
            chapters: [
              {
                chapter: 0,
                headers: { orientation: "white", white: "Open games", black: "", event: "?" },
                nodes: [
                  {
                    boardState: AFTER_E4,
                    parent: -1,
                    san: null,
                    path: [],
                    halfMoves: 1,
                    hasContinuation: true,
                  },
                  {
                    boardState: afterE4E5,
                    parent: 0,
                    san: "e5",
                    path: [0],
                    halfMoves: 2,
                    hasContinuation: true,
                  },
                  {
                    boardState: afterE4E5Nf3,
                    parent: 1,
                    san: "Nf3",
                    path: [0, 0],
                    halfMoves: 3,
                    hasContinuation: false,
                  },
                ],
              },
            ],
          },
        ],
      }),
    );
    mocks.fetchBatchStatistics.mockResolvedValue(
      new Map([
        [INITIAL_BOARD_STATE, [statRow("e4", 10)]],
        [AFTER_E4, [statRow("e5", 6), statRow("Nc6", 4)]],
        [afterE4E5, [statRow("Nf3", 6)]],
        [afterE4E5Nf3, [statRow("*", 6)]],
      ]),
    );

    await renderTab();
    const blackRadio = container.querySelector<HTMLInputElement>(
      '[data-preparation-toolbar] input[value="black"]',
    )!;
    await act(async () => blackRadio.click());
    await vi.waitFor(() => {
      expect(container.querySelector("[data-preparation-gap-row]")).not.toBeNull();
    });

    expect(
      container.querySelector("[data-preparation-line-row] td:nth-child(3)")?.textContent?.trim(),
    ).toBe("1...\u00a0e5 2.\u00a0Nf3");
    const gapRow = container.querySelector("[data-preparation-gap-row]")!;
    expect(gapRow.querySelector("td:nth-child(2)")?.textContent?.trim()).toBe("1...\u00a0Nc6");
    // The chapter's own root is not the starting position, so its title stays.
    expect(gapRow.querySelector("td:first-child > div:last-child")?.textContent?.trim()).toBe(
      "Open games",
    );

    // Symbol notation reaches the moves leading to a row too, not only the bold gap move.
    await act(async () => store.set(moveNotationTypeAtom, "symbols"));
    expect(
      container.querySelector("[data-preparation-line-row] td:nth-child(3)")?.textContent?.trim(),
    ).toBe("1...\u00a0e5 2.\u00a0♘f3");
  });

  test("a line that ends on his move is a gap that says the reply is missing (f-20261225-13)", async () => {
    const snapshot = makeSnapshot();
    const [chapter] = snapshot.files[0].chapters;
    const [start, e4] = chapter.nodes;
    mocks.readRepertoireIndex.mockReturnValue(
      makeSnapshot({
        files: [
          {
            ...snapshot.files[0],
            chapters: [{ ...chapter, nodes: [start, { ...e4, hasContinuation: false }] }],
          },
        ],
      }),
    );
    await renderTab();
    await vi.waitFor(() => {
      expect(container.querySelectorAll("[data-preparation-gap-row]")).toHaveLength(2);
    });
    const cells = [...container.querySelectorAll("[data-preparation-gap-row] td:nth-child(2)")];
    const cellOf = (move: string) =>
      cells.find((cell) => cell.querySelector(`.${classes.gapMove}`)?.textContent === move)!;
    expect(cellOf("1.\u00a0e4").querySelector(`.${classes.gapNote}`)?.textContent).toBe(
      "Board.Repertoire.Gaps.NoAnswer(move=1.\u00a0e4)",
    );
    // A move the file lacks has no such note.
    expect(cellOf("1.\u00a0d4").querySelector(`.${classes.gapNote}`)).toBeNull();
  });

  test("raising the minimum games filters lines and gaps without a new search and carries into the next run", async () => {
    await renderTab();
    await vi.waitFor(() => {
      expect(container.querySelector("[data-preparation-lines]")).not.toBeNull();
    });
    const gapMoves = () =>
      Array.from(container.querySelectorAll("[data-preparation-gap-row] td:nth-child(2)")).map(
        (cell) => cell.textContent?.trim(),
      );
    expect(gapMoves()).toEqual(["1.\u00a0d4", "1.\u00a0e4 c5 2.\u00a0♘f3"]);
    const gapLabels = Array.from(
      container.querySelectorAll("[data-preparation-gap-row] td:first-child > div:last-child"),
    ).map((cell) => cell.textContent?.trim());
    // A gap at the starting position belongs to no chapter, so it names the position instead.
    expect(gapLabels).toEqual(["Databases.OpeningTree.Start", "Sicilian — Mainline"]);
    const lineMoves = container.querySelector("[data-preparation-line-row] td:nth-child(3)")!;
    expect(lineMoves.textContent?.trim()).toBe("1.\u00a0e4 c5");
    expect(lineMoves.classList.contains(classes.moves)).toBe(false);
    expect(lineMoves.querySelector(`.${classes.moves}`)?.textContent?.trim()).toBe("1.\u00a0e4 c5");
    const gapCells = [...container.querySelectorAll("[data-preparation-gap-row] td:nth-child(2)")];
    expect(gapCells[1].classList.contains(classes.moves)).toBe(false);
    expect(gapCells[1].querySelector(`.${classes.moves}`)?.textContent?.trim()).toBe(
      "1.\u00a0e4 c5",
    );
    expect(gapCells[1].querySelector(`.${classes.gapMove}`)?.textContent?.trim()).toBe(
      "2.\u00a0♘f3",
    );
    expect(gapCells[0].classList.contains(classes.moves)).toBe(false);
    expect(gapCells[0].querySelector(`.${classes.moves}`)).toBeNull();
    expect(gapCells[0].querySelector(`.${classes.gapMove}`)?.textContent?.trim()).toBe(
      "1.\u00a0d4",
    );
    expect(mocks.fetchBatchStatistics).toHaveBeenCalledTimes(1);

    expect(minGamesInput().closest(".mantine-Select-root")).not.toBeNull();
    expect(container.querySelector("select")).toBeNull();
    expect(minGamesInput().value).toBe("1");
    const searchesBeforeReselect = mocks.fetchBatchStatistics.mock.calls.length;
    await chooseSelectOption(minGamesInput(), "1");
    expect(minGamesInput().value).toBe("1");
    expect(mocks.fetchBatchStatistics).toHaveBeenCalledTimes(searchesBeforeReselect);
    const preparationId = store.get(opponentPreparationAtom)?.id;
    await chooseSelectOption(minGamesInput(), "5");

    expect(gapMoves()).toEqual(["1.\u00a0d4", "1.\u00a0e4 c5 2.\u00a0♘f3"]);
    expect(container.querySelectorAll("[data-preparation-line-row]")).toHaveLength(1);
    expect(mocks.fetchBatchStatistics).toHaveBeenCalledTimes(1);
    const stored = store.get(opponentPreparationAtom)!;
    expect(stored.minGames).toBe(5);
    // Open notation tabs follow the same preparation.
    expect(stored.id).toBe(preparationId);
    expect(stored.views.otb.total).toBe(24);

    // A minimum above every count empties the lists with the minimum's own wording.
    mocks.fetchBatchStatistics.mockResolvedValue(
      new Map([
        [INITIAL_BOARD_STATE, [statRow("e4", 3)]],
        [AFTER_E4, [statRow("c5", 3)]],
      ]),
    );
    await chooseSelectOption(periodInput(), "1");
    await vi.waitFor(() => {
      expect(mocks.fetchBatchStatistics).toHaveBeenCalledTimes(2);
      expect(store.get(opponentPreparationAtom)?.period).toBe(1);
    });
    expect(store.get(opponentPreparationAtom)?.minGames).toBe(5);
    expect(container.querySelector("[data-preparation-lines]")?.textContent).toContain(
      "Databases.Preparation.LinesBelowMinimum",
    );
    expect(container.querySelector("[data-preparation-gaps]")?.textContent).toContain(
      "Databases.Preparation.GapsBelowMinimum",
    );
    expect(
      container.querySelector("[data-preparation-train-start]")?.hasAttribute("disabled"),
    ).toBe(true);
  });

  test("a line at the start position uses the UI font for Start position, not the notation font", async () => {
    const snapshot = makeSnapshot();
    mocks.readRepertoireIndex.mockReturnValue(
      makeSnapshot({
        files: [
          {
            ...snapshot.files[0],
            chapters: [
              {
                ...snapshot.files[0].chapters[0],
                nodes: [
                  {
                    boardState: INITIAL_BOARD_STATE,
                    parent: -1,
                    san: null,
                    path: [],
                    halfMoves: 0,
                    hasContinuation: false,
                  },
                ],
              },
            ],
          },
        ],
      }),
    );
    mocks.fetchBatchStatistics.mockResolvedValue(
      new Map([[INITIAL_BOARD_STATE, [statRow("e4", 10)]]]),
    );
    await renderTab();
    await vi.waitFor(() => {
      expect(container.querySelector("[data-preparation-line-row]")).not.toBeNull();
    });
    const cell = container.querySelector("[data-preparation-line-row] td:nth-child(3)")!;
    expect(cell.textContent?.trim()).toBe("Databases.OpeningTree.Start");
    expect(cell.classList.contains(classes.moves)).toBe(false);
    expect(cell.querySelector(`.${classes.moves}`)).toBeNull();
    expect(
      container.querySelector("[data-preparation-line-row] input")?.getAttribute("aria-label"),
    ).toContain("Databases.OpeningTree.Start");
  });

  const selectMinGames = async (value: string) => {
    await chooseSelectOption(minGamesInput(), value);
  };

  test("a minimum changed in place reaches the training, the online view and a remount", async () => {
    const otbStats = new Map([
      [INITIAL_BOARD_STATE, [statRow("e4", 3)]],
      [AFTER_E4, [statRow("c5", 3)]],
    ]);
    const onlineStats = new Map([
      [INITIAL_BOARD_STATE, [statRow("e4", 6)]],
      [AFTER_E4, [statRow("c5", 6)]],
    ]);
    mocks.fetchBatchStatistics.mockImplementation((_fens: string[], db: DatabaseHandle) =>
      Promise.resolve(db.id.id === onlineDb.id.id ? onlineStats : otbStats),
    );
    const online: OnlineGames = {
      file: onlineDb,
      accounts: [{ provider: "lichess", username: "DrNykterstein" }],
      lookup: { kind: "found", player: 99 },
    };
    await renderTab(online);
    await vi.waitFor(() => {
      expect(container.querySelector("[data-preparation-lines]")).not.toBeNull();
    });
    const trainStart = () => container.querySelector("[data-preparation-train-start]");
    // At the default minimum an empty list keeps its ordinary wording.
    expect(container.querySelector("[data-preparation-gaps]")?.textContent).toContain(
      "Databases.Preparation.GapsEmpty",
    );
    expect(trainStart()?.hasAttribute("disabled")).toBe(false);
    const preparationId = store.get(opponentPreparationAtom)?.id;

    await selectMinGames("5");

    const stored = store.get(opponentPreparationAtom)!;
    expect(stored.id).toBe(preparationId);
    expect(stored.views.otb.lines).toHaveLength(0);
    expect(stored.views.online?.lines).toHaveLength(1);
    expect(stored.views.both?.lines).toHaveLength(1);
    expect(container.querySelector("[data-preparation-lines]")?.textContent).toContain(
      "Databases.Preparation.LinesBelowMinimum",
    );
    expect(trainStart()?.hasAttribute("disabled")).toBe(true);
    expect(container.querySelector("[data-preparation-train-disabled-reason]")).not.toBeNull();

    // Back on the tab, the stored preparation and its minimum come back without a search.
    await act(async () => root.unmount());
    root = createRoot(container);
    await renderTab(online);
    expect(minGamesInput().value).toBe("5");
    expect(container.querySelector("[data-preparation-lines]")?.textContent).toContain(
      "Databases.Preparation.LinesBelowMinimum",
    );
    // With 9 games in all, the automatic period searched both sources in all three windows.
    expect(mocks.fetchBatchStatistics).toHaveBeenCalledTimes(6);
  });

  test("a minimum chosen for one colour leaves the other colour's alone", async () => {
    await renderTab();
    await vi.waitFor(() => {
      expect(container.querySelectorAll("[data-preparation-gap-row]")).toHaveLength(2);
    });
    const colour = (value: "white" | "black") =>
      container.querySelector<HTMLInputElement>(
        `[data-preparation-toolbar] input[value="${value}"]`,
      )!;

    // The repertoire has no White chapters, so Black as opponent ends without a search.
    await act(async () => colour("black").click());
    await vi.waitFor(() => {
      expect(container.querySelector("[data-preparation-empty-repertoire]")).not.toBeNull();
    });
    await selectMinGames("5");

    await act(async () => colour("white").click());
    expect(minGamesInput().value).toBe("1");
    expect(store.get(opponentPreparationAtom)?.minGames).toBe(1);
    await act(async () => colour("black").click());
    expect(minGamesInput().value).toBe("5");
    expect(mocks.fetchBatchStatistics).toHaveBeenCalledTimes(1);
  });

  test("stored preparation matching identity is reused on remount without refetching and restores selection", async () => {
    await renderTab();
    await vi.waitFor(() => {
      expect(container.querySelector("[data-preparation-lines]")).not.toBeNull();
    });
    // Change period to 5 years and wait for it to finish.
    await chooseSelectOption(periodInput(), "5");
    await vi.waitFor(() => {
      expect(store.get(opponentPreparationAtom)?.period).toBe(5);
    });
    const callsBeforeRemount = mocks.fetchBatchStatistics.mock.calls.length;

    // Unmount and remount -> no new fetch, 5-year selection restored.
    await act(async () => root.unmount());
    root = createRoot(container);
    await renderTab();
    expect(mocks.fetchBatchStatistics).toHaveBeenCalledTimes(callsBeforeRemount);
    expect(periodInput().value).toBe("Databases.OpeningTree.FiveYears");
    expect(container.querySelector("[data-preparation-lines]")).not.toBeNull();
  });

  describe("back on the tab after an edit", () => {
    const GAPS = "[data-preparation-gap-row]";
    const gaps = () => container.querySelectorAll(GAPS).length;
    const remount = async () => {
      await act(async () => root.unmount());
      root = createRoot(container);
      await renderTab();
    };
    /** The repertoire with an answer to 1. d4, the gap of `makeStatsMap`. */
    const answered = (signature: string | null = "read-2") => {
      const [file] = makeSnapshot().files;
      const [chapter] = file.chapters;
      const [start] = chapter.nodes;
      const nodes = [
        ...chapter.nodes,
        { ...start, boardState: AFTER_D4, parent: 0, san: "d4", path: [1], halfMoves: 1 },
        {
          ...start,
          boardState: AFTER_D4_D5,
          parent: 3,
          san: "d5",
          path: [1, 0],
          halfMoves: 2,
          hasContinuation: false,
        },
      ];
      return makeSnapshot({
        signature,
        files: [{ ...file, chapters: [{ ...chapter, nodes }] }],
      });
    };
    const firstRun = async () => {
      await renderTab();
      await vi.waitFor(() => expect(gaps()).toBe(2));
      return store.get(opponentPreparationAtom)!;
    };
    test("an answered gap is gone; the old result shows until then and keeps its id", async () => {
      const before = await firstRun();
      const search = deferred<Map<string, PositionStats[]>>();
      mocks.fetchBatchStatistics.mockReturnValue(search.promise);
      mocks.readRepertoireIndex.mockReturnValue(answered());

      await remount();
      await vi.waitFor(() => expect(mocks.fetchBatchStatistics).toHaveBeenCalledTimes(2));
      expect(gaps()).toBe(2);
      expect(container.querySelector("[data-preparation-loading]")).toBeNull();

      await act(async () => search.resolve(makeStatsMap()));
      await vi.waitFor(() => expect(gaps()).toBe(1));
      const after = store.get(opponentPreparationAtom)!;
      expect(after.id).toBe(before.id);
      expect(after.files).not.toBe(before.files);

      // The new result is kept like the first one.
      await remount();
      expect(mocks.fetchBatchStatistics).toHaveBeenCalledTimes(2);
    });

    test("games written to the database are searched, also while the tab is open", async () => {
      await firstRun();
      const more = makeStatsMap();
      more.set(INITIAL_BOARD_STATE, [statRow("e4", 10), statRow("d4", 14), statRow("c4", 3)]);
      mocks.fetchBatchStatistics.mockResolvedValue(more);
      await act(async () => root.unmount());
      recordDatabaseWrite([cardDb]);
      root = createRoot(container);
      await renderTab();
      await vi.waitFor(() => expect(gaps()).toBe(3));

      mocks.fetchBatchStatistics.mockResolvedValue(makeStatsMap());
      await act(async () => recordDatabaseWrite([cardDb]));
      await vi.waitFor(() => expect(gaps()).toBe(2));
      expect(mocks.fetchBatchStatistics).toHaveBeenCalledTimes(3);
    });

    test("a partial file with a paused chapter and no change is not searched again", async () => {
      const [file] = makeSnapshot().files;
      const [chapter] = file.chapters;
      mocks.readRepertoireIndex.mockImplementation(() =>
        makeSnapshot({
          partial: true,
          partialReason: "read-failed",
          files: [
            {
              ...file,
              partial: true,
              chapters: [chapter, { ...chapter, chapter: 1, trainingPaused: true }],
            },
          ],
        }),
      );
      const before = await firstRun();
      mocks.refreshRepertoireIndex.mockClear();
      await remount();
      expect(mocks.refreshRepertoireIndex).toHaveBeenCalledTimes(1);
      expect(mocks.fetchBatchStatistics).toHaveBeenCalledTimes(1);
      expect(store.get(opponentPreparationAtom)?.files).toBe(before.files);
    });

    test("an unknown revision is searched again; an index that is not settled is not", async () => {
      await firstRun();
      mocks.readRepertoireIndex.mockReturnValue(null);
      await remount();
      expect(mocks.fetchBatchStatistics).toHaveBeenCalledTimes(1);
      expect(gaps()).toBe(2);

      mocks.readRepertoireIndex.mockReturnValue(answered(null));
      await remount();
      await vi.waitFor(() => expect(gaps()).toBe(1));
      expect(mocks.fetchBatchStatistics).toHaveBeenCalledTimes(2);

      // Still unknown: nothing tells that the files stayed the same.
      await remount();
      await vi.waitFor(() => expect(mocks.fetchBatchStatistics).toHaveBeenCalledTimes(3));
    });

    test("a changed linked collection and online games are searched; one that cannot be asked is not", async () => {
      const online: OnlineGames = {
        file: onlineDb,
        accounts: [{ provider: "lichess", username: "DrNykterstein" }],
        lookup: { kind: "found", player: 99 },
      };
      const back = async () => {
        await act(async () => root.unmount());
        root = createRoot(container);
        await renderTab(online);
      };
      const collection = (generation: string) => ({ status: "ready", generation });
      // Each search asks the card's database and the online one.
      const searches = () => mocks.fetchBatchStatistics.mock.calls.length / 2;
      mocks.collectionForDatabase.mockImplementation(async (db: DatabaseHandle) =>
        db.id.id === cardDb.id.id ? collection("g1") : null,
      );
      await renderTab(online);
      await vi.waitFor(() => expect(gaps()).toBe(2));
      expect(searches()).toBe(1);

      mocks.collectionForDatabase.mockRejectedValue(new Error("busy"));
      mocks.refreshRepertoireIndex.mockClear();
      await back();
      await vi.waitFor(() => expect(mocks.refreshRepertoireIndex).toHaveBeenCalled());
      expect(searches()).toBe(1);

      mocks.collectionForDatabase.mockImplementation(async (db: DatabaseHandle) =>
        db.id.id === cardDb.id.id ? collection("g2") : null,
      );
      await back();
      await vi.waitFor(() => expect(searches()).toBe(2));

      await act(async () => root.unmount());
      recordDatabaseWrite([onlineDb]);
      root = createRoot(container);
      await renderTab(online);
      await vi.waitFor(() => expect(searches()).toBe(3));
    });

    test("a failed new search leaves a newer result of a quick start", async () => {
      const before = await firstRun();
      const search = deferred<Map<string, PositionStats[]>>();
      mocks.fetchBatchStatistics.mockReturnValue(search.promise);
      mocks.readRepertoireIndex.mockReturnValue(answered());
      await remount();
      await vi.waitFor(() => expect(mocks.fetchBatchStatistics).toHaveBeenCalledTimes(2));
      const newer = { ...before, id: "newer", files: [...before.files] };
      await act(async () => store.set(opponentPreparationAtom, newer));
      await act(async () => search.reject(new Error("disk")));
      expect(store.get(opponentPreparationAtom)).toMatchObject({ id: "newer" });
      expect(gaps()).toBe(2);
    });

    test("a failed new search says so instead of leaving the outdated result", async () => {
      await firstRun();
      mocks.readRepertoireIndex.mockReturnValue(answered());
      mocks.fetchBatchStatistics.mockRejectedValue(new Error("disk"));
      await remount();
      await vi.waitFor(() =>
        expect(container.querySelector("[data-preparation-search-error]")).not.toBeNull(),
      );
      expect(gaps()).toBe(0);
    });
  });

  test("filter carries 3-year startDate by default, includeUnknownResults true, and updates with period selector", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-08T12:00:00Z"));
    try {
      await renderTab();
      await vi.waitFor(() => {
        expect(mocks.fetchBatchStatistics).toHaveBeenCalledTimes(1);
      });
      expect(mocks.fetchBatchStatistics.mock.calls[0]?.[2]).toEqual({
        player1: player.id,
        player2: null,
        startDate: "2023.11.08",
        includeUnknownResults: true,
      });

      await chooseSelectOption(periodInput(), "1");
      await vi.waitFor(() => {
        expect(mocks.fetchBatchStatistics).toHaveBeenCalledTimes(2);
      });
      expect(mocks.fetchBatchStatistics.mock.calls[1]?.[2]).toEqual({
        player1: player.id,
        player2: null,
        startDate: "2025.11.08",
        includeUnknownResults: true,
      });

      await chooseSelectOption(periodInput(), "all");
      await vi.waitFor(() => {
        expect(mocks.fetchBatchStatistics).toHaveBeenCalledTimes(3);
      });
      expect(mocks.fetchBatchStatistics.mock.calls[2]?.[2]).toEqual({
        player1: player.id,
        player2: null,
        startDate: null,
        includeUnknownResults: true,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  test("more than 30 lines/gaps render 30 rows with Show all, and caller-initiated abort is not shown as a failure", async () => {
    const manyNodes = manyLineNodes();
    mocks.readRepertoireIndex.mockReturnValue(
      makeSnapshot({
        files: [
          {
            workspaceKey: fileWorkspaceKey(repFile.handle),
            label: repFile.name,
            path: repFile.name,
            file: repFile,
            partial: false,
            chapters: [
              {
                chapter: 0,
                headers: { orientation: "black", white: "Many", black: "?", event: "?" },
                nodes: manyNodes,
              },
            ],
          },
        ],
      }),
    );
    const manyStats = new Map<string, PositionStats[]>([
      [INITIAL_BOARD_STATE, Array.from({ length: 35 }, (_, i) => statRow(`Gap${i}`, 40 - i))],
      ...manyLineStats(),
    ]);
    mocks.fetchBatchStatistics.mockResolvedValue(manyStats);

    await renderTab();
    await openGroup();
    await vi.waitFor(() => {
      expect(container.querySelectorAll("[data-preparation-line-row]").length).toBe(30);
      expect(container.querySelectorAll("[data-preparation-gap-row]").length).toBe(30);
    });

    const showAllLinesBtn = container.querySelector<HTMLButtonElement>(
      "[data-preparation-show-all-lines]",
    )!;
    await act(async () => showAllLinesBtn.click());
    expect(container.querySelectorAll("[data-preparation-line-row]").length).toBe(35);

    const showAllGapsBtn = container.querySelector<HTMLButtonElement>(
      "[data-preparation-show-all-gaps]",
    )!;
    await act(async () => showAllGapsBtn.click());
    // 35 moves the file lacks, and its 35 lines end without a reply.
    expect(container.querySelectorAll("[data-preparation-gap-row]").length).toBe(70);

    // Caller-initiated abort (Refresh while first run is in flight) never shows a search failure.
    const abortedRun = deferred<Map<string, PositionStats[]>>();
    const nextRun = deferred<Map<string, PositionStats[]>>();
    let call = 0;
    mocks.fetchBatchStatistics.mockImplementation(() => {
      call += 1;
      return call === 1 ? abortedRun.promise : nextRun.promise;
    });
    const refreshBtn = container.querySelector<HTMLButtonElement>("[data-preparation-refresh]")!;
    await act(async () => refreshBtn.click());
    await vi.waitFor(() => expect(call).toBe(1));
    await act(async () => refreshBtn.click());
    await vi.waitFor(() => expect(call).toBe(2));
    await act(async () => {
      abortedRun.reject(new DOMException("Aborted", "AbortError"));
    });
    expect(container.querySelector("[data-preparation-search-error]")).toBeNull();
  });

  test("switching player on a mounted PersonalCard resets colour, period, source and Show all state", async () => {
    const manyNodes = manyLineNodes();
    mocks.readRepertoireIndex.mockReturnValue(
      makeSnapshot({
        files: [
          {
            workspaceKey: fileWorkspaceKey(repFile.handle),
            label: repFile.name,
            path: repFile.name,
            file: repFile,
            partial: false,
            chapters: [
              {
                chapter: 0,
                headers: { orientation: "black", white: "Black rep", black: "?", event: "?" },
                nodes: manyNodes,
              },
              {
                chapter: 1,
                headers: { orientation: "white", white: "White rep", black: "?", event: "?" },
                nodes: manyNodes,
              },
            ],
          },
        ],
      }),
    );
    const manyStats = new Map<string, PositionStats[]>([
      [INITIAL_BOARD_STATE, [statRow("e4", 40)]],
      ...manyLineStats(),
    ]);
    mocks.fetchBatchStatistics.mockResolvedValue(manyStats);

    const playerB: Player = { id: 42, name: "Nakamura, Hikaru", elo: 2800, game_count: 60 };
    const onlineA: OnlineGames = {
      file: onlineDb,
      accounts: [{ provider: "lichess", username: "DrNykterstein" }],
      lookup: { kind: "found", player: 99 },
    };
    const onlineB: OnlineGames = {
      file: onlineDb,
      accounts: [{ provider: "chesscom", username: "Hikaru" }],
      lookup: { kind: "found", player: 100 },
    };

    viewStore.getState().setPlayersActiveTab("preparation");
    const renderCard = async (targetPlayer: Player, online: OnlineGames) => {
      mocks.useOnlineGames.mockReturnValue(online);
      await act(async () => {
        root.render(
          <Provider store={store}>
            <MantineProvider>
              <DatabaseViewStateContext.Provider value={viewStore}>
                <PersonalPlayerCard
                  name={targetPlayer.name ?? ""}
                  info={{ fide_id: null, site_stats_data: [] }}
                  isDatabase
                  databasePlayer={{ player: targetPlayer, file: cardDb }}
                />
              </DatabaseViewStateContext.Provider>
            </MantineProvider>
          </Provider>,
        );
      });
    };

    try {
      await renderCard(player, onlineA);
      await openGroup();
      await vi.waitFor(() => {
        expect(container.querySelectorAll("[data-preparation-line-row]").length).toBe(30);
      });

      // Change colour to Black, period to 1 year, source to Online, and expand Show all.
      const blackRadio = container.querySelector<HTMLInputElement>(
        '[data-preparation-toolbar] input[value="black"]',
      )!;
      await act(async () => blackRadio.click());
      await chooseSelectOption(periodInput(), "1");
      await vi.waitFor(() => {
        expect(store.get(opponentPreparationAtom)?.opponentColor).toBe("black");
        expect(store.get(opponentPreparationAtom)?.period).toBe(1);
      });
      const onlineRadio = container.querySelector<HTMLInputElement>(
        '[data-preparation-source] input[value="online"]',
      )!;
      await act(async () => onlineRadio.click());
      await openGroup();
      expect(store.get(opponentPreparationAtom)?.source).toBe("online");
      const showAllBtn = container.querySelector<HTMLButtonElement>(
        "[data-preparation-show-all-lines]",
      )!;
      await act(async () => showAllBtn.click());
      expect(container.querySelectorAll("[data-preparation-line-row]").length).toBe(35);

      // Switch to player B on the same mounted card -> White, automatic period, Over the board, groups closed.
      await renderCard(playerB, onlineB);
      await vi.waitFor(() => {
        expect(store.get(opponentPreparationAtom)?.playerId).toBe(playerB.id);
      });
      expect(
        container.querySelector<HTMLInputElement>('[data-preparation-toolbar] input[value="white"]')
          ?.checked,
      ).toBe(true);
      expect(periodInput().value).toBe("Databases.Preparation.PeriodAutoYears(count=3)");
      expect(
        container.querySelector<HTMLInputElement>('[data-preparation-source] input[value="otb"]')
          ?.checked,
      ).toBe(true);
      expect(store.get(opponentPreparationAtom)?.source).toBe("otb");
      expect(container.querySelectorAll("[data-preparation-line-row]").length).toBe(0);
      await openGroup();
      expect(container.querySelectorAll("[data-preparation-line-row]").length).toBe(30);
    } finally {
      viewStore.getState().setPlayersActiveTab("overview");
    }
  });

  test("unmounting during openFile aborts it and suppresses preparation view, navigation and notification", async () => {
    const openDeferred = deferred<string | null>();
    let capturedSignal: AbortSignal | undefined;
    mocks.openFile.mockImplementation(
      (_file: unknown, _setTabs: unknown, opts?: { signal?: AbortSignal }) => {
        capturedSignal = opts?.signal;
        return openDeferred.promise;
      },
    );
    await renderTab();
    await vi.waitFor(() => {
      expect(container.querySelector("[data-preparation-line-row]")).not.toBeNull();
    });

    const row = container.querySelector<HTMLTableRowElement>("[data-preparation-line-row]")!;
    await act(async () => row.click());
    expect(capturedSignal).toBeDefined();
    expect(capturedSignal?.aborted).toBe(false);

    // Unmount while openFile is still pending -> signal is aborted.
    await act(async () => root.unmount());
    expect(capturedSignal?.aborted).toBe(true);

    // Resolving after unmount writes no preparation view, does not navigate, and notifies nothing.
    await act(async () => {
      openDeferred.resolve("late-tab-after-unmount");
    });
    expect(store.get(tabPreparationViewFamily("late-tab-after-unmount"))).toBeNull();
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.notifyUnlessCancelled).not.toHaveBeenCalled();

    // Re-create root for afterEach cleanup.
    root = createRoot(container);
  });

  test("replacing the stored preparation during openFile aborts it and suppresses view, navigation and notification", async () => {
    const openDeferred = deferred<string | null>();
    let capturedSignal: AbortSignal | undefined;
    mocks.openFile.mockImplementation(
      (_file: unknown, _setTabs: unknown, opts?: { signal?: AbortSignal }) => {
        capturedSignal = opts?.signal;
        return openDeferred.promise;
      },
    );
    await renderTab();
    await vi.waitFor(() => {
      expect(container.querySelector("[data-preparation-line-row]")).not.toBeNull();
    });

    const row = container.querySelector<HTMLTableRowElement>("[data-preparation-line-row]")!;
    await act(async () => row.click());
    expect(capturedSignal?.aborted).toBe(false);

    // Replace stored preparation (e.g. Refresh or another preparation) while openFile is pending.
    const current = store.get(opponentPreparationAtom)!;
    await act(async () => {
      store.set(opponentPreparationAtom, { ...current, id: "replaced-prep-id" });
    });
    expect(capturedSignal?.aborted).toBe(true);

    await act(async () => {
      openDeferred.resolve("late-tab-after-replace");
    });
    expect(store.get(tabPreparationViewFamily("late-tab-after-replace"))).toBeNull();
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.notifyUnlessCancelled).not.toHaveBeenCalled();
  });

  test("existing-tab branch reports a rejected navigation via notifyUnlessCancelled", async () => {
    const existingTab: Tab = {
      name: "Sicilian",
      value: "existing-tab-nav-fail",
      type: "analysis",
      gameOrigin: { kind: "file", file: repFile, gameNumber: 0 },
    };
    store.set(tabsAtom, [existingTab]);
    const navError = new Error("route failed");
    mocks.navigate.mockRejectedValueOnce(navError);

    await renderTab();
    await vi.waitFor(() => {
      expect(container.querySelector("[data-preparation-line-row]")).not.toBeNull();
    });

    const row = container.querySelector<HTMLTableRowElement>("[data-preparation-line-row]")!;
    await act(async () => row.click());
    expect(mocks.notifyUnlessCancelled).toHaveBeenCalledWith("Common.Error", navError);
  });

  test("unmounting during openFile suppresses error notification when openFile rejects", async () => {
    const openDeferred = deferred<string | null>();
    mocks.openFile.mockReturnValue(openDeferred.promise);
    await renderTab();
    await vi.waitFor(() => {
      expect(container.querySelector("[data-preparation-line-row]")).not.toBeNull();
    });

    const row = container.querySelector<HTMLTableRowElement>("[data-preparation-line-row]")!;
    await act(async () => row.click());
    await act(async () => root.unmount());

    await act(async () => {
      openDeferred.reject(new Error("disk read failed"));
    });
    expect(mocks.notifyUnlessCancelled).not.toHaveBeenCalled();
    root = createRoot(container);
  });

  test("replacing the stored preparation during openFile suppresses error notification when openFile rejects", async () => {
    const openDeferred = deferred<string | null>();
    mocks.openFile.mockReturnValue(openDeferred.promise);
    await renderTab();
    await vi.waitFor(() => {
      expect(container.querySelector("[data-preparation-line-row]")).not.toBeNull();
    });

    const row = container.querySelector<HTMLTableRowElement>("[data-preparation-line-row]")!;
    await act(async () => row.click());
    const current = store.get(opponentPreparationAtom)!;
    await act(async () => {
      store.set(opponentPreparationAtom, { ...current, id: "replaced-prep-id" });
    });

    await act(async () => {
      openDeferred.reject(new Error("disk read failed"));
    });
    expect(mocks.notifyUnlessCancelled).not.toHaveBeenCalled();
  });

  test("existing-tab branch suppresses error notification when navigate rejects after unmount", async () => {
    const existingTab: Tab = {
      name: "Sicilian",
      value: "existing-tab-nav-unmount",
      type: "analysis",
      gameOrigin: { kind: "file", file: repFile, gameNumber: 0 },
    };
    store.set(tabsAtom, [existingTab]);
    const navDeferred = deferred<void>();
    mocks.navigate.mockReturnValueOnce(navDeferred.promise);

    await renderTab();
    await vi.waitFor(() => {
      expect(container.querySelector("[data-preparation-line-row]")).not.toBeNull();
    });

    const row = container.querySelector<HTMLTableRowElement>("[data-preparation-line-row]")!;
    await act(async () => row.click());
    await act(async () => root.unmount());

    await act(async () => {
      navDeferred.reject(new Error("route failed"));
    });
    expect(mocks.notifyUnlessCancelled).not.toHaveBeenCalled();
    root = createRoot(container);
  });

  test("toolbar Prepare on board opens start position with current colour, Since, comparison, and reference (and omits start_date for All games)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-08T12:00:00Z"));
    localStorage.clear();
    sessionStorage.clear();
    try {
      const online: OnlineGames = {
        file: onlineDb,
        accounts: [{ provider: "lichess", username: "DrNykterstein" }],
        lookup: { kind: "found", player: 99 },
      };
      await renderTab(online);

      const toolbarButtons = [
        ...container.querySelectorAll<HTMLButtonElement>("[data-preparation-toolbar] button"),
      ];
      const prepareBtn = container.querySelector<HTMLButtonElement>("[data-prepare-on-board]")!;
      const refreshBtn = container.querySelector<HTMLButtonElement>("[data-preparation-refresh]")!;
      expect(prepareBtn).not.toBeNull();
      expect(prepareBtn.textContent).toBe("Databases.OpeningTree.Prepare");
      // The gold Prepare on board is the toolbar's last button; Refresh is an icon right before it.
      expect(toolbarButtons.at(-1)).toBe(prepareBtn);
      expect(toolbarButtons.indexOf(refreshBtn)).toBe(toolbarButtons.indexOf(prepareBtn) - 1);
      expect(refreshBtn.getAttribute("aria-label")).toBe("Databases.Preparation.Refresh");
      expect(refreshBtn.textContent).toBe("");

      // Before the automatic period is found, the board gets its first window.
      expect(container.querySelector("[data-preparation-train-start]")).toBeNull();
      await act(async () => prepareBtn.click());
      expect(store.get(tabsAtom).at(-1)!.explorer?.options?.start_date).toBe(
        preparationStartDate(3),
      );

      // Select Black and 1 year.
      const blackRadio = container.querySelector<HTMLInputElement>(
        '[data-preparation-toolbar] input[value="black"]',
      )!;
      await act(async () => blackRadio.click());
      await chooseSelectOption(periodInput(), "1");

      await act(async () => prepareBtn.click());
      expect(mocks.navigate).toHaveBeenCalledWith({ to: "/" });

      const tab = store.get(tabsAtom).at(-1)!;
      expect(tab.name).toBe(player.name);
      expect(tab.explorer).toEqual({
        pinned: cardDb,
        comparison: playersComparisonOf({
          database: onlineDb,
          player: 99,
          color: "black",
          result: "any",
        }),
        further: ["reference"],
        options: {
          player: player.id,
          player_database: databaseHandleKey(cardDb),
          color: "black",
          start_date: preparationStartDate(1),
          result: "any",
        },
      });
      expect(store.get(pinnedExplorerDatabaseFamily(tab.value))).toEqual(cardDb);
      expect(store.get(pinnedExplorerComparisonFamily(tab.value))).toEqual(
        playersComparisonOf({ database: onlineDb, player: 99, color: "black", result: "any" }),
      );
      expect(store.get(pinnedExplorerFurtherColumnsFamily(tab.value))).toEqual(["reference"]);
      expect(store.get(tabFamily(tab.value))).toBe("database");
      const tree = createTreeStore(tab.value).getState();
      expect(tree.root.fen).toBe(INITIAL_FEN);
      expect(tree.root.children).toHaveLength(0);
      expect(tree.headers.orientation).toBe("black");

      // Switch Since to All games (period === null) -> start_date is omitted.
      mocks.navigate.mockClear();
      await chooseSelectOption(periodInput(), "all");
      await act(async () => prepareBtn.click());
      const allGamesTab = store.get(tabsAtom).at(-1)!;
      expect(allGamesTab.explorer).toEqual({
        pinned: cardDb,
        comparison: playersComparisonOf({
          database: onlineDb,
          player: 99,
          color: "black",
          result: "any",
        }),
        further: ["reference"],
        options: {
          player: player.id,
          player_database: databaseHandleKey(cardDb),
          color: "black",
          result: "any",
        },
      });
      expect(allGamesTab.explorer?.options).not.toHaveProperty("start_date");
    } finally {
      vi.useRealTimers();
    }
  });
});
