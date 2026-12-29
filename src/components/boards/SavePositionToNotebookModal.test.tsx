import { MantineProvider } from "@mantine/core";
import { parseSan } from "chessops/san";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createStore } from "zustand";
import type { DatabaseHandle, NotebookEntry, NormalizedGame } from "@/bindings";
import type { GameOrigin } from "@/utils/tabs";
import { createTreeStore } from "@/state/store/tree";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { NotebookCommandError } from "@/platform/coach";
import type { TreeStoreState } from "@/state/store/tree";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { computeGameContentId } from "@/utils/coach/reviewDocuments";
import { replayLessonLine, validateLessonPosition } from "@/utils/coach/notebook";
import { defaultTree, type TreeNode, type TreeState } from "@/utils/treeReducer";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  notificationsShow: vi.fn(),
  notificationsHide: vi.fn(),
  notebookListEntries: vi.fn(),
  notebookCreateEntry: vi.fn(),
  getDatabases: vi.fn(),
  getDbGame: vi.fn(),
  lexPgn: vi.fn(),
  warnSafely: vi.fn(),
  originFromLoadedGame: vi.fn(),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useNavigate: () => mocks.navigate,
  };
});

vi.mock("@mantine/notifications", () => ({
  notifications: {
    show: mocks.notificationsShow,
    hide: mocks.notificationsHide,
  },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
  }),
}));

// The lesson dialog's picture part links to the AI settings through the tab commands.
vi.mock("@/components/tabs/TabCommands", () => ({
  useTabCommands: () => ({ showPageTab: vi.fn() }),
}));

vi.mock("@/platform/tauri", () => ({
  tauri: {
    notebookListEntries: mocks.notebookListEntries,
    notebookCreateEntry: mocks.notebookCreateEntry,
    getDbGame: mocks.getDbGame,
    lexPgn: mocks.lexPgn,
  },
}));

vi.mock("@/utils/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/db")>()),
  getDatabases: mocks.getDatabases,
}));

vi.mock("@/platform/errors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/errors")>()),
  warnSafely: mocks.warnSafely,
}));

vi.mock("@/utils/coach/notebook", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/utils/coach/notebook")>();
  mocks.originFromLoadedGame.mockImplementation(actual.originFromLoadedGame);
  return {
    ...actual,
    originFromLoadedGame: mocks.originFromLoadedGame,
  };
});

vi.mock("@/components/common/MiniBoard", () => ({
  MiniBoard: ({ fen, orientation }: { fen: string; orientation: string }) => (
    <div data-testid="mock-mini-board" data-fen={fen} data-orientation={orientation} />
  ),
}));

const { default: SavePositionToNotebookModal } = await import("./SavePositionToNotebookModal");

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

function appendMoves(parent: TreeNode, sans: string[]) {
  let cur = parent;
  for (const san of sans) {
    const checked = validateLessonPosition(cur.fen);
    if (checked.status !== "ok") throw new Error("invalid fen");
    const move = parseSan(checked.position, san)!;
    const replay = replayLessonLine(checked.position, [san]);
    if (!replay.ok) throw new Error("illegal move");
    const child: TreeNode = {
      fen: replay.steps[0].fenAfter,
      move,
      san,
      children: [],
      score: null,
      depth: null,
      halfMoves: cur.halfMoves + 1,
      shapes: [],
      nags: [],
      comment: "",
    };
    cur.children.push(child);
    cur = child;
  }
}

function makeTreeStore(position: number[] = [0, 1]) {
  const tree = defaultTree();
  tree.headers.white = "Felix";
  tree.headers.black = "Elena";
  tree.headers.event = "Club Rapid";
  tree.headers.date = "2026.11.28";
  tree.headers.orientation = "black";
  appendMoves(tree.root, ["e4", "e5", "Nf3", "Nc6"]);
  // Side line after 1. e4: 1... c5 2. Nf3 d6
  appendMoves(tree.root.children[0], ["c5", "Nf3", "d6"]);
  tree.position = position;
  tree.dirty = false;

  return createStore<TreeStoreState>(() => tree as unknown as TreeStoreState);
}

const GAME_TOKENS = [
  { type: "San", value: "e4" },
  { type: "San", value: "e5" },
  { type: "San", value: "Nf3" },
  { type: "San", value: "Nc6" },
  { type: "Outcome", value: "1-0" },
];

const DATABASE = { id: { id: "db-1" }, kind: "database" } as DatabaseHandle;
const GAME_ORIGIN: GameOrigin = {
  kind: "database",
  database: DATABASE,
  gameId: 12,
};

function storedGame(overrides: Partial<NormalizedGame> = {}): NormalizedGame {
  return {
    id: 12,
    fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    event: "Karlsbad",
    event_id: 1,
    site: "Karlsbad",
    site_id: 1,
    date: "1929.08.08",
    time: "",
    round: "1",
    white: "Capablanca",
    white_id: 1,
    white_elo: null,
    black: "Treybal",
    black_id: 2,
    black_elo: null,
    result: "1-0",
    time_control: "",
    eco: "",
    ply_count: 4,
    moves: "1. e4 e5 2. Nf3 Nc6 1-0",
    ...overrides,
  };
}

function listingFor(handle: DatabaseHandle) {
  return {
    databases: [
      {
        type: "success" as const,
        filename: "mine.db3",
        title: "Mine",
        file: handle,
      },
    ],
    unread: [],
    workspaceFilenames: ["mine.db3"],
    root: { id: "root" },
  };
}

function setNativeValue(element: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.lexPgn.mockResolvedValue(GAME_TOKENS);
  mocks.getDatabases.mockResolvedValue(listingFor(DATABASE));
  mocks.notebookListEntries.mockResolvedValue({ groups: [], entries: [], total: 0 });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("SavePositionToNotebookModal (N4, D7)", () => {
  test("prefills from selected move in side line, handles failed groups load, shows save error, saves and links to lessons without touching tree dirty state", async () => {
    const treeStore = makeTreeStore();
    const beforeSnapshot = JSON.stringify({
      dirty: treeStore.getState().dirty,
      position: treeStore.getState().position,
      headers: treeStore.getState().headers,
      rootFen: treeStore.getState().root.fen,
    });

    // Groups request fails -> dialog still opens cleanly without suggestions
    mocks.notebookListEntries.mockRejectedValueOnce(new NotebookCommandError("storage"));
    const onClose = vi.fn();

    await act(async () => {
      root.render(
        <TreeStateContext.Provider value={treeStore}>
          <MantineProvider env="test">
            <SavePositionToNotebookModal onClose={onClose} />
          </MantineProvider>
        </TreeStateContext.Provider>,
      );
    });
    await act(async () => {});

    const expectedFen = treeStore.getState().root.children[0].children[1].fen;
    expect(
      (document.querySelector('[data-testid="notebook-dialog-position"]') as HTMLInputElement)
        .value,
    ).toBe(expectedFen);
    expect(
      (document.querySelector('[data-testid="notebook-dialog-line"]') as HTMLInputElement).value,
    ).toBe("2. Nf3 d6");
    expect(
      (document.querySelector('[data-testid="notebook-dialog-source"]') as HTMLInputElement).value,
    ).toBe("Felix – Elena, Club Rapid 2026");
    expect(
      document
        .querySelector(
          '[data-testid="notebook-dialog-board-preview"] [data-testid="mock-mini-board"]',
        )
        ?.getAttribute("data-orientation"),
    ).toBe("black");
    // No datalist rendered when groups failed to load
    expect(document.querySelector("datalist")).toBeNull();

    // Fill title and trigger a refused/failed save -> error shown in dialog, dialog stays open
    const titleInput = document.querySelector(
      '[data-testid="notebook-dialog-title"]',
    ) as HTMLInputElement;
    const saveBtn = document.querySelector(
      '[data-testid="notebook-dialog-save"]',
    ) as HTMLButtonElement;

    mocks.notebookCreateEntry.mockRejectedValueOnce(new NotebookCommandError("full"));
    await act(async () => {
      setNativeValue(titleInput, "Sicilian side line");
    });
    await act(async () => {
      saveBtn.click();
    });
    await act(async () => {});
    expect(document.querySelector('[data-testid="notebook-dialog-error"]')?.textContent).toContain(
      "Coach.Notebook.Error.Full",
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(titleInput.value).toBe("Sicilian side line");

    // Successful save closes dialog and shows notification with link to lessons
    const created: NotebookEntry = {
      id: "l-saved",
      kind: "lesson",
      writer: "user",
      title: "Sicilian side line",
      body: "",
      group: null,
      source: "Felix – Elena, Club Rapid 2026",
      inFocus: false,
      archived: false,
      positionFen: expectedFen,
      orientation: "black",
      lineSan: ["Nf3", "d6"],
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
      pictureId: null,
      whenToUse: null,
      coachChanged: false,
      sourceId: null,
      contentId: null,
      rowNumberHint: null,
      originLabel: null,
      originWhite: null,
    };
    mocks.notebookCreateEntry.mockResolvedValueOnce(created);
    await act(async () => {
      saveBtn.click();
    });
    await act(async () => {});

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mocks.notificationsShow).toHaveBeenCalledTimes(1);

    // Render the notification message and click its link -> navigates to /coach?section=notebook&kind=lesson
    const noticeArg = mocks.notificationsShow.mock.calls[0][0];
    const noticeHost = document.createElement("div");
    document.body.append(noticeHost);
    const noticeRoot = createRoot(noticeHost);
    await act(async () => {
      noticeRoot.render(<MantineProvider env="test">{noticeArg.message}</MantineProvider>);
    });
    const openLink = noticeHost.querySelector(
      '[data-testid="notebook-saved-open-link"]',
    ) as HTMLButtonElement;
    expect(openLink).not.toBeNull();
    await act(async () => {
      openLink.click();
    });
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: "/coach",
      search: { section: "notebook", kind: "lesson" },
    });
    await act(async () => noticeRoot.unmount());
    noticeHost.remove();

    // D7: tree store state and dirty flag did NOT change
    const afterSnapshot = JSON.stringify({
      dirty: treeStore.getState().dirty,
      position: treeStore.getState().position,
      headers: treeStore.getState().headers,
      rootFen: treeStore.getState().root.fen,
    });
    expect(afterSnapshot).toBe(beforeSnapshot);
  });

  test("a move played beside a repertoire in Read is the position saved (row 75)", async () => {
    const treeStore = createTreeStore();
    treeStore.getState().makeMoves({ payload: ["e4", "e5", "Nf3"] });
    treeStore.getState().goToMove([0, 0]);
    treeStore.getState().save();
    treeStore.getState().setEditMode("read");
    // 2. Qh5 is not in the repertoire: played beside it.
    treeStore.getState().makeMove({ payload: "Qh5" });
    await act(async () => {
      root.render(
        <TreeStateContext.Provider value={treeStore}>
          <MantineProvider env="test">
            <SavePositionToNotebookModal onClose={vi.fn()} />
          </MantineProvider>
        </TreeStateContext.Provider>,
      );
    });
    await act(async () => {});
    expect(
      (document.querySelector('[data-testid="notebook-dialog-position"]') as HTMLInputElement)
        .value,
    ).toBe(treeStore.getState().currentNode().fen);
    // Nothing follows the trial move: the repertoire's 2. Nf3 is not its line.
    expect(
      (document.querySelector('[data-testid="notebook-dialog-line"]') as HTMLInputElement).value,
    ).toBe("");
  });

  test("attaches origin when the saved position is in the stored game", async () => {
    const game = storedGame();
    mocks.getDbGame.mockResolvedValue({ kind: "found", game });
    const treeStore = makeTreeStore([0, 0]);
    mocks.notebookCreateEntry.mockImplementation(async (input: Partial<NotebookEntry>) => ({
      id: "l-origin",
      kind: "lesson",
      writer: "user",
      title: input.title ?? "",
      body: "",
      group: null,
      source: input.source ?? null,
      inFocus: false,
      archived: false,
      positionFen: input.positionFen ?? null,
      orientation: input.orientation ?? "white",
      lineSan: input.lineSan ?? [],
      createdAt: 1,
      updatedAt: 1,
      pictureId: null,
      whenToUse: null,
      coachChanged: false,
      sourceId: input.sourceId ?? null,
      contentId: input.contentId ?? null,
      rowNumberHint: input.rowNumberHint ?? null,
      originLabel: input.originLabel ?? null,
      originWhite: input.originWhite ?? null,
    }));

    await act(async () => {
      root.render(
        <TreeStateContext.Provider value={treeStore}>
          <MantineProvider env="test">
            <SavePositionToNotebookModal onClose={vi.fn()} gameOrigin={GAME_ORIGIN} />
          </MantineProvider>
        </TreeStateContext.Provider>,
      );
    });
    await act(async () => {});

    const titleInput = document.querySelector(
      '[data-testid="notebook-dialog-title"]',
    ) as HTMLInputElement;
    await act(async () => {
      setNativeValue(titleInput, "After e5");
    });
    await act(async () => {
      (document.querySelector('[data-testid="notebook-dialog-save"]') as HTMLButtonElement).click();
    });
    await vi.waitFor(() => {
      expect(mocks.notebookCreateEntry).toHaveBeenCalled();
    });

    expect(mocks.notebookCreateEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceId: "database:mine.db3",
        originLabel: "Capablanca – Treybal, Karlsbad 1929",
        originWhite: "Capablanca",
        rowNumberHint: 12,
      }),
    );
    expect(mocks.notebookCreateEntry.mock.calls[0][0].contentId).toMatch(/^[0-9a-f]{64}$/);
  });

  test("saves without origin when the position is not in the stored game", async () => {
    mocks.getDbGame.mockResolvedValue({ kind: "found", game: storedGame() });
    const treeStore = makeTreeStore();
    mocks.notebookCreateEntry.mockResolvedValue({
      id: "l-no-origin",
      kind: "lesson",
      writer: "user",
      title: "Sicilian",
      body: "",
      group: null,
      source: null,
      inFocus: false,
      archived: false,
      positionFen: null,
      orientation: "black",
      lineSan: [],
      createdAt: 1,
      updatedAt: 1,
      pictureId: null,
      whenToUse: null,
      coachChanged: false,
      sourceId: null,
      contentId: null,
      rowNumberHint: null,
      originLabel: null,
      originWhite: null,
    });

    await act(async () => {
      root.render(
        <TreeStateContext.Provider value={treeStore}>
          <MantineProvider env="test">
            <SavePositionToNotebookModal onClose={vi.fn()} gameOrigin={GAME_ORIGIN} />
          </MantineProvider>
        </TreeStateContext.Provider>,
      );
    });
    await act(async () => {});

    const titleInput = document.querySelector(
      '[data-testid="notebook-dialog-title"]',
    ) as HTMLInputElement;
    await act(async () => {
      setNativeValue(titleInput, "Sicilian");
    });
    await act(async () => {
      (document.querySelector('[data-testid="notebook-dialog-save"]') as HTMLButtonElement).click();
    });
    await act(async () => {});

    expect(mocks.warnSafely).toHaveBeenCalled();
    expect(mocks.notebookCreateEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceId: null,
        contentId: null,
        rowNumberHint: null,
        originLabel: null,
        originWhite: null,
      }),
    );
  });

  async function saveWith(treeStore: ReturnType<typeof makeTreeStore>, gameOrigin?: GameOrigin) {
    mocks.notebookCreateEntry.mockResolvedValue({
      id: "l-empty-origin",
      kind: "lesson",
      writer: "user",
      title: "Sicilian",
      body: "",
      group: null,
      source: null,
      inFocus: false,
      archived: false,
      positionFen: null,
      orientation: "black",
      lineSan: [],
      createdAt: 1,
      updatedAt: 1,
      pictureId: null,
      whenToUse: null,
      coachChanged: false,
      sourceId: null,
      contentId: null,
      rowNumberHint: null,
      originLabel: null,
      originWhite: null,
    });
    await act(async () => {
      root.render(
        <TreeStateContext.Provider value={treeStore}>
          <MantineProvider env="test">
            <SavePositionToNotebookModal onClose={vi.fn()} gameOrigin={gameOrigin} />
          </MantineProvider>
        </TreeStateContext.Provider>,
      );
    });
    await act(async () => {});
    const titleInput = document.querySelector(
      '[data-testid="notebook-dialog-title"]',
    ) as HTMLInputElement;
    await act(async () => {
      setNativeValue(titleInput, "Sicilian");
    });
    await act(async () => {
      (document.querySelector('[data-testid="notebook-dialog-save"]') as HTMLButtonElement).click();
    });
    await vi.waitFor(() => {
      expect(mocks.notebookCreateEntry).toHaveBeenCalled();
    });
  }

  test("no stored origin, listing miss, and load failure create with an empty origin", async () => {
    const emptyOrigin = {
      sourceId: null,
      contentId: null,
      rowNumberHint: null,
      originLabel: null,
      originWhite: null,
    };

    await saveWith(makeTreeStore());
    expect(
      mocks.warnSafely.mock.calls.some((call) => String(call[0]).includes("no stored game origin")),
    ).toBe(true);
    expect(mocks.notebookCreateEntry).toHaveBeenCalledWith(expect.objectContaining(emptyOrigin));

    mocks.warnSafely.mockClear();
    mocks.notebookCreateEntry.mockClear();
    mocks.getDatabases.mockResolvedValueOnce({
      databases: [],
      unread: [],
      workspaceFilenames: [],
      root: { id: "root" },
    });
    await saveWith(makeTreeStore(), GAME_ORIGIN);
    expect(
      mocks.warnSafely.mock.calls.some((call) =>
        String(call[0]).includes("listing has no unique match"),
      ),
    ).toBe(true);
    expect(mocks.notebookCreateEntry).toHaveBeenCalledWith(expect.objectContaining(emptyOrigin));

    mocks.warnSafely.mockClear();
    mocks.notebookCreateEntry.mockClear();
    mocks.getDatabases.mockResolvedValueOnce(listingFor(DATABASE));
    mocks.getDbGame.mockRejectedValueOnce(new Error("load down"));
    await saveWith(makeTreeStore(), GAME_ORIGIN);
    expect(
      mocks.warnSafely.mock.calls.some((call) => String(call[0]).includes("load failed")),
    ).toBe(true);
    expect(mocks.notebookCreateEntry).toHaveBeenCalledWith(expect.objectContaining(emptyOrigin));
  });

  test("a hash failure creates with an empty origin", async () => {
    mocks.getDbGame.mockResolvedValue({ kind: "found", game: storedGame() });
    mocks.originFromLoadedGame.mockResolvedValueOnce(null);
    await saveWith(makeTreeStore([0, 0]), GAME_ORIGIN);
    expect(
      mocks.warnSafely.mock.calls.some((call) => String(call[0]).includes("hash failed")),
    ).toBe(true);
    expect(mocks.notebookCreateEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceId: null,
        contentId: null,
        rowNumberHint: null,
        originLabel: null,
        originWhite: null,
      }),
    );
  });

  const emptyOrigin = {
    sourceId: null,
    contentId: null,
    rowNumberHint: null,
    originLabel: null,
    originWhite: null,
  };

  function sideRadio(color: "white" | "black") {
    return document.querySelector(
      `[data-testid="notebook-dialog-side-to-move"] input[value="${color}"]`,
    ) as HTMLInputElement;
  }

  async function clearLineAndSave() {
    const lineInput = document.querySelector(
      '[data-testid="notebook-dialog-line"]',
    ) as HTMLInputElement;
    await act(async () => {
      setNativeValue(lineInput, "");
    });
    const titleInput = document.querySelector(
      '[data-testid="notebook-dialog-title"]',
    ) as HTMLInputElement;
    await act(async () => {
      setNativeValue(titleInput, "Sicilian");
    });
    await act(async () => {
      (document.querySelector('[data-testid="notebook-dialog-save"]') as HTMLButtonElement).click();
    });
    await vi.waitFor(() => {
      expect(mocks.notebookCreateEntry).toHaveBeenCalled();
    });
  }

  test("changing Side to move after opening saves without origin", async () => {
    mocks.getDbGame.mockResolvedValue({ kind: "found", game: storedGame() });
    mocks.notebookCreateEntry.mockResolvedValue({
      id: "l-side",
      kind: "lesson",
      writer: "user",
      title: "Sicilian",
      body: "",
      group: null,
      source: null,
      inFocus: false,
      archived: false,
      positionFen: null,
      orientation: "black",
      lineSan: [],
      createdAt: 1,
      updatedAt: 1,
      pictureId: null,
      whenToUse: null,
      coachChanged: false,
      ...emptyOrigin,
    });
    const treeStore = makeTreeStore([0]);
    await act(async () => {
      root.render(
        <TreeStateContext.Provider value={treeStore}>
          <MantineProvider env="test">
            <SavePositionToNotebookModal onClose={vi.fn()} gameOrigin={GAME_ORIGIN} />
          </MantineProvider>
        </TreeStateContext.Provider>,
      );
    });
    await act(async () => {});
    expect(sideRadio("black").checked).toBe(true);
    await act(async () => {
      sideRadio("white").click();
    });
    await act(async () => {});
    await clearLineAndSave();
    expect(
      mocks.warnSafely.mock.calls.some((call) =>
        String(call[0]).includes("position not in stored game"),
      ),
    ).toBe(true);
    expect(mocks.notebookCreateEntry).toHaveBeenCalledWith(expect.objectContaining(emptyOrigin));
  });

  test("an earlier main-line position is saved with origin", async () => {
    const game = storedGame();
    mocks.getDbGame.mockResolvedValue({ kind: "found", game });
    mocks.notebookCreateEntry.mockImplementation(async (input: Partial<NotebookEntry>) => ({
      id: "l-earlier",
      kind: "lesson",
      writer: "user",
      title: input.title ?? "",
      body: "",
      group: null,
      source: input.source ?? null,
      inFocus: false,
      archived: false,
      positionFen: input.positionFen ?? null,
      orientation: input.orientation ?? "white",
      lineSan: input.lineSan ?? [],
      createdAt: 1,
      updatedAt: 1,
      pictureId: null,
      whenToUse: null,
      coachChanged: false,
      sourceId: input.sourceId ?? null,
      contentId: input.contentId ?? null,
      rowNumberHint: input.rowNumberHint ?? null,
      originLabel: input.originLabel ?? null,
      originWhite: input.originWhite ?? null,
    }));
    const treeStore = makeTreeStore([0, 0]);
    const startFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    await act(async () => {
      root.render(
        <TreeStateContext.Provider value={treeStore}>
          <MantineProvider env="test">
            <SavePositionToNotebookModal onClose={vi.fn()} gameOrigin={GAME_ORIGIN} />
          </MantineProvider>
        </TreeStateContext.Provider>,
      );
    });
    await act(async () => {});
    const lineInput = document.querySelector(
      '[data-testid="notebook-dialog-line"]',
    ) as HTMLInputElement;
    await act(async () => {
      setNativeValue(lineInput, "");
    });
    await act(async () => {});
    const positionInput = document.querySelector(
      '[data-testid="notebook-dialog-position"]',
    ) as HTMLInputElement;
    await act(async () => {
      setNativeValue(positionInput, startFen);
    });
    await act(async () => {});
    const titleInput = document.querySelector(
      '[data-testid="notebook-dialog-title"]',
    ) as HTMLInputElement;
    await act(async () => {
      setNativeValue(titleInput, "Sicilian");
    });
    await act(async () => {
      (document.querySelector('[data-testid="notebook-dialog-save"]') as HTMLButtonElement).click();
    });
    await vi.waitFor(() => {
      expect(mocks.notebookCreateEntry).toHaveBeenCalled();
    });
    expect(mocks.notebookCreateEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceId: "database:mine.db3",
        originLabel: "Capablanca – Treybal, Karlsbad 1929",
        originWhite: "Capablanca",
        rowNumberHint: 12,
        positionFen: startFen,
      }),
    );
  });

  test("a cancelled origin resolve logs and creates with an empty origin", async () => {
    mocks.getDbGame.mockImplementation(
      (_database, _gameId, _linked, options?: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          const fail = () => reject(new DOMException("aborted", "AbortError"));
          if (options?.signal?.aborted) fail();
          else options?.signal?.addEventListener("abort", fail);
        }),
    );
    mocks.notebookCreateEntry.mockResolvedValue({
      id: "l-cancelled",
      kind: "lesson",
      writer: "user",
      title: "Sicilian",
      body: "",
      group: null,
      source: null,
      inFocus: false,
      archived: false,
      positionFen: null,
      orientation: "black",
      lineSan: [],
      createdAt: 1,
      updatedAt: 1,
      pictureId: null,
      whenToUse: null,
      coachChanged: false,
      ...emptyOrigin,
    });
    const treeStore = makeTreeStore([0, 0]);
    const onClose = vi.fn();
    await act(async () => {
      root.render(
        <TreeStateContext.Provider value={treeStore}>
          <MantineProvider env="test">
            <SavePositionToNotebookModal onClose={onClose} gameOrigin={GAME_ORIGIN} />
          </MantineProvider>
        </TreeStateContext.Provider>,
      );
    });
    await act(async () => {});
    const titleInput = document.querySelector(
      '[data-testid="notebook-dialog-title"]',
    ) as HTMLInputElement;
    await act(async () => {
      setNativeValue(titleInput, "Sicilian");
    });
    await act(async () => {
      (document.querySelector('[data-testid="notebook-dialog-save"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
    await act(async () => {
      root.render(
        <TreeStateContext.Provider value={treeStore}>
          <MantineProvider env="test">{null}</MantineProvider>
        </TreeStateContext.Provider>,
      );
    });
    await vi.waitFor(() => {
      expect(mocks.notebookCreateEntry).toHaveBeenCalled();
    });
    expect(mocks.warnSafely.mock.calls.some((call) => String(call[0]).includes("cancelled"))).toBe(
      true,
    );
    expect(mocks.notebookCreateEntry).toHaveBeenCalledWith(expect.objectContaining(emptyOrigin));
  });

  describe("while the stored game is read again", () => {
    const COMMENTED_MOVES = "1. e4 e5 {A Coach comment} 2. Nf3 Nc6 1-0";

    function field(name: string) {
      return document.querySelector(`[data-testid="notebook-dialog-${name}"]`) as HTMLInputElement;
    }

    function saveButton() {
      return document.querySelector('[data-testid="notebook-dialog-save"]') as HTMLButtonElement;
    }

    async function renderModal(
      treeStore: ReturnType<typeof createTreeStore>,
      opened = true,
      gameOrigin = GAME_ORIGIN,
    ) {
      await act(async () => {
        root.render(
          <TreeStateContext.Provider value={treeStore}>
            <MantineProvider env="test">
              {opened && <SavePositionToNotebookModal onClose={vi.fn()} gameOrigin={gameOrigin} />}
            </MantineProvider>
          </TreeStateContext.Provider>,
        );
      });
    }

    function boardAt(position: number[]) {
      const treeStore = createTreeStore();
      treeStore.getState().makeMoves({ payload: ["e4", "e5", "Nf3", "Nc6"] });
      treeStore.getState().goToMove(position);
      treeStore.getState().save();
      return treeStore;
    }

    /** The open game is read again after the Coach commented on it, and changed `details` too. */
    async function installChangedGame(
      treeStore: ReturnType<typeof createTreeStore>,
      details: Partial<TreeState["headers"]> = {},
    ) {
      const { root: storedRoot, headers } = treeStore.getState();
      const tree = {
        ...defaultTree(),
        root: structuredClone(storedRoot),
        headers: { ...headers, ...details },
      };
      tree.root.children[0].children[0].comment = "A Coach comment";
      await act(async () => treeStore.getState().installStoredGame(tree));
    }

    async function typeTitleAndSave() {
      await act(async () => setNativeValue(field("title"), "After e5"));
      await act(async () => saveButton().click());
    }

    beforeEach(() => {
      mocks.notebookCreateEntry.mockResolvedValue({ id: "l-reload" } as NotebookEntry);
    });

    test("keeps what the player typed, and takes the new position on the next opening", async () => {
      mocks.getDbGame.mockResolvedValue({ kind: "found", game: storedGame() });
      const treeStore = boardAt([0, 0]);
      const firstFen = treeStore.getState().currentNode().fen;
      await renderModal(treeStore);
      await act(async () => setNativeValue(field("title"), "My lesson"));

      await installChangedGame(treeStore, {
        white: "Felix",
        black: "Elena",
        event: "Karlsbad",
      });
      expect(field("title").value).toBe("My lesson");
      expect(field("position").value).toBe(firstFen);
      expect(field("source").value).not.toContain("Karlsbad");

      await renderModal(treeStore, false);
      treeStore.getState().goToMove([0, 0, 0]);
      await renderModal(treeStore);
      expect(field("title").value).toBe("");
      expect(field("position").value).toBe(treeStore.getState().currentNode().fen);
      expect(field("position").value).not.toBe(firstFen);
      expect(field("source").value).toContain("Karlsbad");
    });

    test("links the lesson to the game as it is stored after the reload", async () => {
      const commented = storedGame({ moves: COMMENTED_MOVES });
      mocks.getDbGame.mockResolvedValueOnce({ kind: "found", game: storedGame() });
      mocks.getDbGame.mockResolvedValue({ kind: "found", game: commented });
      const treeStore = boardAt([0, 0]);
      await renderModal(treeStore);
      await installChangedGame(treeStore);
      await typeTitleAndSave();
      await vi.waitFor(() => expect(mocks.notebookCreateEntry).toHaveBeenCalled());
      expect(mocks.notebookCreateEntry).toHaveBeenCalledWith(
        expect.objectContaining({ contentId: await computeGameContentId(commented) }),
      );
    });

    test("a save that waits for the look-up links to the game as it is stored now", async () => {
      const commented = storedGame({ moves: COMMENTED_MOVES });
      let answer!: (loaded: { kind: "found"; game: NormalizedGame }) => void;
      mocks.getDbGame.mockImplementationOnce(
        (_database, _gameId, _linked, options?: { signal?: AbortSignal }) =>
          new Promise((resolve, reject) => {
            answer = resolve;
            options?.signal?.addEventListener("abort", () =>
              reject(new DOMException("aborted", "AbortError")),
            );
          }),
      );
      mocks.getDbGame.mockResolvedValue({ kind: "found", game: commented });
      const treeStore = boardAt([0, 0]);
      await renderModal(treeStore);
      await typeTitleAndSave();
      expect(mocks.notebookCreateEntry).not.toHaveBeenCalled();

      await installChangedGame(treeStore);
      await act(async () => answer({ kind: "found", game: storedGame() }));
      await vi.waitFor(() => expect(mocks.notebookCreateEntry).toHaveBeenCalled());
      expect(mocks.notebookCreateEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          sourceId: "database:mine.db3",
          rowNumberHint: 12,
          contentId: await computeGameContentId(commented),
        }),
      );
    });

    test("looks a file's game up again by its new place in the linked collection", async () => {
      const listing = listingFor(DATABASE);
      mocks.getDatabases.mockResolvedValue({
        ...listing,
        databases: [{ ...listing.databases[0], collection: { id: "col-1", status: "ready" } }],
      });
      mocks.getDbGame.mockResolvedValue({ kind: "found", game: storedGame() });
      const locator = { collection: "col-1", generation: "g1", ordinal: 3, stamp: "s1" };
      const treeStore = boardAt([0, 0]);
      treeStore.getState().setLinkedSource(locator);
      await renderModal(treeStore, true, { kind: "file", gameNumber: 3 } as GameOrigin);
      expect(mocks.getDbGame.mock.lastCall?.[2]).toMatchObject({ locator });

      const moved = { ...locator, generation: "g2", stamp: "s2" };
      await act(async () => treeStore.getState().setLinkedSource(moved));
      expect(mocks.getDbGame.mock.lastCall?.[2]).toMatchObject({ locator: moved });
    });
  });
});
