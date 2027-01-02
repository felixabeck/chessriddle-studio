import { ctrlClick, wheelClick } from "@/tests/pointer";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cancellationError } from "@/platform/tauri";
import { tabStorage } from "@/state/store/tabStorage";
import type { GameMoveResult, StampedGame } from "@/bindings";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { createStore, getDefaultStore, Provider } from "jotai";
import { recordFileWrite } from "@/platform/fileWrites";
import { moveNotationTypeAtom, tabsAtom } from "@/state/atoms";
import { createTreeStore } from "@/state/store/tree";
import { libraryGameOrderAtom, libraryGamePositionAtom } from "@/components/library/memory";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import * as openFileModule from "@/utils/openFile";
import i18n, { initializeI18n } from "@/i18n";

const mocks = vi.hoisted(() => ({
  readGames: vi.fn(),
  readGame: vi.fn(),
  writeGame: vi.fn(),
  navigate: vi.fn(),
  notifyUnlessCancelled: vi.fn(),
  showNotification: vi.fn(),
  actualSelector: false,
  moveGames: vi.fn(),
  onMoveLines: undefined as import("./reorderLines").MoveLines | undefined,
  setGameOrientation: vi.fn(),
  fileGameHasBlockingOpenTab: vi.fn(),
  games: undefined as
    | Map<number, import("../panels/info/GameSelector").GameSelectorRow>
    | undefined,
  setGames: undefined as
    | React.Dispatch<
        React.SetStateAction<Map<number, import("../panels/info/GameSelector").GameSelectorRow>>
      >
    | undefined,
  flipResult: undefined as Promise<void> | undefined,
  currentRepertoireDocument: vi.fn(),
  selector: undefined as
    | Pick<
        React.ComponentProps<typeof import("../panels/info/GameSelector").default>,
        | "renamable"
        | "editableSections"
        | "onFileChanged"
        | "shown"
        | "revealActivePage"
        | "showDetails"
      >
    | undefined,
  markFileTabsFreshness: vi.fn(),
}));

vi.mock("@/state/fileStructureEffects", async (original) => ({
  ...(await original<typeof import("@/state/fileStructureEffects")>()),
  markFileTabsFreshness: mocks.markFileTabsFreshness,
}));

vi.mock("@/state/repertoireDocument", async (original) => ({
  ...(await original<typeof import("@/state/repertoireDocument")>()),
  currentRepertoireDocument: mocks.currentRepertoireDocument,
}));

vi.mock("@/platform/tauri", async () => {
  const actual = await vi.importActual<typeof import("@/platform/tauri")>("@/platform/tauri");
  return {
    ...actual,
    tauri: {
      ...actual.tauri,
      readGames: mocks.readGames,
      readGame: mocks.readGame,
      writeGame: mocks.writeGame,
      moveGames: mocks.moveGames,
      setGameOrientation: mocks.setGameOrientation,
    },
  };
});

vi.mock("@/utils/chess", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/utils/chess")>();
  return {
    ...actual,
    parsePGN: async (pgn: string) => {
      const { defaultTree } = await import("@/utils/treeReducer");
      const tree = defaultTree();
      tree.headers.event = pgn.includes("Fresh second")
        ? "Fresh second"
        : pgn.includes("Fresh from disk")
          ? "Fresh from disk"
          : "Preview";
      return tree;
    },
  };
});

vi.mock("@mantine/notifications", () => ({
  notifications: { show: mocks.showNotification },
}));

vi.mock("@/state/practiceStorage", async (original) => ({
  ...(await original<typeof import("@/state/practiceStorage")>()),
  ensurePracticeFileReorderReady: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/components/files/notifyError", async () => {
  const actual = await vi.importActual<typeof import("@/components/files/notifyError")>(
    "@/components/files/notifyError",
  );
  return {
    ...actual,
    notifyUnlessCancelled: mocks.notifyUnlessCancelled.mockImplementation(
      actual.notifyUnlessCancelled,
    ),
  };
});

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
}));

// A context names its variant, as in the catalogue.
const t = (key: string, options?: { context?: string }) =>
  options?.context ? `${key}_${options.context}` : key;
vi.mock("react-i18next", async (original) => ({
  ...(await original<typeof import("react-i18next")>()),
  useTranslation: () => ({ t, i18n: { language: "en" } }),
}));

vi.mock("@/utils/fileGameWrite", async (original) => ({
  ...(await original<typeof import("@/utils/fileGameWrite")>()),
  fileGameHasBlockingOpenTab: mocks.fileGameHasBlockingOpenTab,
}));

vi.mock("../databases/GamePreview", () => ({
  default: ({
    pgn,
    persistOrientation,
  }: {
    pgn: string;
    persistOrientation?: (side: "white" | "black") => Promise<void>;
  }) => (
    <div>
      <div data-testid="game-preview">{pgn}</div>
      {persistOrientation
        ? (["black", "white"] as const).map((side) => (
            <button
              key={side}
              type="button"
              data-testid="flip-preview"
              data-side={side}
              onClick={() => {
                const write = persistOrientation(side);
                mocks.flipResult = write;
                void write.catch(() => undefined);
              }}
            />
          ))
        : null}
    </div>
  ),
}));

vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: () => ({
    getTotalSize: () => 60,
    measure: () => undefined,
    getOffsetForIndex: () => [0, "auto"],
    scrollToOffset: () => undefined,
    getVirtualItems: () => [0, 1].map((index) => ({ index, size: 30, start: index * 30 })),
  }),
}));
vi.mock("../panels/info/GameSelector", async (original) => {
  const actual = await original<typeof import("../panels/info/GameSelector")>();
  return {
    default: (props: React.ComponentProps<typeof actual.default>) => {
      mocks.onMoveLines = props.onMoveLines;
      mocks.selector = props;
      mocks.games = props.games;
      mocks.setGames = props.setGames;
      return mocks.actualSelector ? (
        <actual.default {...props} />
      ) : (
        <button
          type="button"
          data-testid="game-selector"
          onClick={() => props.setPage(props.activePage + 1)}
        >
          Select next game
        </button>
      );
    },
  };
});

import { MantineProvider } from "@mantine/core";
import FileCard from "./FileCard";
import type { FileMetadata } from "./file";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

function renderWithMantine(ui: React.ReactNode, root: Root) {
  return act(async () => {
    root.render(<MantineProvider>{ui}</MantineProvider>);
  });
}

// jsdom has no ResizeObserver; the card measures itself to decide whether the preview has room for
// its move list. Unobserved, the width stays 0 and the preview renders without controls.
class MockResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver = MockResizeObserver;

describe("FileCard", () => {
  let container: HTMLDivElement;
  let root: Root;

  function stampedGame(pgn: string, revision = "revision"): StampedGame {
    return { pgn, stamp: `stamp-${revision}`, revision, present: true };
  }

  const sampleFileA: FileMetadata = {
    type: "file",
    handle: { id: { id: "token-a" }, kind: "fileWorkspace" },
    name: "fileA",
    numGames: 5,
    metadata: { type: "game", tags: [] },
    lastModified: 1,
  };

  const sampleFileB: FileMetadata = {
    type: "file",
    handle: { id: { id: "token-b" }, kind: "fileWorkspace" },
    name: "fileB",
    numGames: 3,
    metadata: { type: "game", tags: [] },
    lastModified: 2,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    localStorage.clear();
    getDefaultStore().set(tabsAtom, []);
    getDefaultStore().set(libraryGamePositionAtom, null);
    getDefaultStore().set(libraryGameOrderAtom, "newest");
    mocks.selector = undefined;
    mocks.actualSelector = false;
    mocks.onMoveLines = undefined;
    mocks.games = undefined;
    mocks.setGames = undefined;
    mocks.flipResult = undefined;
    mocks.moveGames.mockReset().mockResolvedValue({ changed: true, start: 0, order: [1, 0, 2] });
    mocks.fileGameHasBlockingOpenTab.mockReturnValue(false);
    mocks.setGameOrientation.mockResolvedValue({ stamp: "s2", revision: "r2" });
    mocks.currentRepertoireDocument.mockReset().mockResolvedValue({ status: "ready", tree: null });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  test("only a Repertoire's chapters can be renamed from the list", async () => {
    mocks.readGames.mockResolvedValue([stampedGame("Preview")]);
    await renderWithMantine(<FileCard selected={sampleFileA} />, root);
    expect(mocks.selector).toMatchObject({ renamable: false, editableSections: false });
    const repertoire = { ...sampleFileA, metadata: { type: "repertoire" as const, tags: [] } };
    await renderWithMantine(<FileCard selected={repertoire} />, root);
    expect(mocks.selector).toMatchObject({ renamable: true, editableSections: true });
  });

  test("a rename or section write from the list reads the preview again and rechecks the file's tabs", async () => {
    mocks.readGames.mockResolvedValue([stampedGame("Preview")]);
    const repertoire = { ...sampleFileA, metadata: { type: "repertoire" as const, tags: [] } };
    await renderWithMantine(<FileCard selected={repertoire} />, root);
    expect(mocks.readGames).toHaveBeenCalledTimes(1);
    const tabs = [
      {
        value: crypto.randomUUID(),
        name: "Chapter",
        type: "analysis" as const,
        gameOrigin: { kind: "file" as const, file: repertoire, gameNumber: 0 },
      },
    ];
    getDefaultStore().set(tabsAtom, tabs);
    await act(async () => mocks.selector!.onFileChanged!());
    expect(mocks.readGames).toHaveBeenCalledTimes(2);
    expect(mocks.markFileTabsFreshness).toHaveBeenCalledExactlyOnceWith(
      [expect.objectContaining({ value: tabs[0].value })],
      fileWorkspaceKey(repertoire.handle),
      "unverified",
    );
  });

  test("a write of this file reads its preview and rows again; a write of another reads nothing", async () => {
    const preview = () => container.querySelector('[data-testid="game-preview"]')?.textContent;
    mocks.actualSelector = true;
    mocks.readGames.mockImplementation(async (_handle, start: number, end: number) =>
      Array.from({ length: end - start + 1 }, () => stampedGame("Preview", "old")),
    );
    await renderWithMantine(<FileCard selected={sampleFileA} />, root);
    await vi.waitFor(() => expect(mocks.games?.get(0)?.identity?.revision).toBe("old"));
    expect(preview()).toBe("Preview");
    const reads = mocks.readGames.mock.calls.length;

    await act(async () => recordFileWrite(sampleFileB.handle));
    expect(mocks.readGames).toHaveBeenCalledTimes(reads);

    mocks.readGames.mockImplementation(async (_handle, start: number, end: number) =>
      Array.from({ length: end - start + 1 }, () => stampedGame("Fresh from disk", "new")),
    );
    await act(async () => recordFileWrite(sampleFileA.handle));
    await vi.waitFor(() => expect(mocks.games?.get(0)?.identity?.revision).toBe("new"));
    expect(preview()).toBe("Fresh from disk");
  });

  test("Train stands right after the open button", async () => {
    mocks.readGames.mockResolvedValue([stampedGame('[Event "Preview"]\n\n*')]);
    const repertoire = { ...sampleFileA, metadata: { type: "repertoire" as const, tags: [] } };
    await renderWithMantine(
      <FileCard selected={repertoire} training={() => <button type="button" data-train />} />,
      root,
    );
    const buttons = [...document.querySelectorAll("button")];
    const open = buttons.findIndex(
      (button) =>
        button.textContent === "Common.OpenGame_chapter" || button.textContent === "Open game",
    );
    expect(open).toBeGreaterThanOrEqual(0);
    expect(buttons[open + 1]?.hasAttribute("data-train")).toBe(true);
  });

  test("only Repertoire lists receive the production move flow and selection follows its line", async () => {
    mocks.readGames.mockResolvedValue([stampedGame('[Event "Preview"]\n\n*')]);
    await renderWithMantine(<FileCard selected={sampleFileA} />, root);
    expect(mocks.onMoveLines).toBeUndefined();
    const repertoire = { ...sampleFileA, metadata: { type: "repertoire" as const, tags: [] } };
    await renderWithMantine(<FileCard selected={repertoire} />, root);
    expect(mocks.onMoveLines).toBeTypeOf("function");
    await act(async () => {
      await mocks.onMoveLines!(
        { kind: "line", source: 0, before: 2, belowHeading: true },
        "list-revision",
      );
    });
    expect(mocks.moveGames).toHaveBeenCalledWith(
      repertoire.handle,
      { kind: "line", source: 0, before: 2, belowHeading: true },
      "list-revision",
    );
    expect(getDefaultStore().get(libraryGamePositionAtom)).toEqual({
      key: fileWorkspaceKey(repertoire.handle),
      index: 1,
    });
  });

  test("a chapter move that fails after its card was left is reported with the file's name", async () => {
    const repertoire = { ...sampleFileA, metadata: { type: "repertoire" as const, tags: [] } };
    mocks.readGames.mockResolvedValue([stampedGame("Preview")]);
    const move = Promise.withResolvers<GameMoveResult>();
    mocks.moveGames.mockReturnValueOnce(move.promise);
    await renderWithMantine(<FileCard selected={repertoire} />, root);
    let pending!: Promise<unknown>;
    await act(async () => {
      pending = mocks.onMoveLines!(
        { kind: "line", source: 0, before: 2, belowHeading: true },
        "list-revision",
      );
    });
    await renderWithMantine(null, root);
    await act(async () => {
      move.reject(new Error("move failed"));
      await pending;
    });
    expect(mocks.showNotification).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ color: "danger", title: "fileA", message: "move failed" }),
    );
  });

  test.each([false, true])(
    "reorder completion after unmount preserves selection ownership with another file selected=%s",
    async (selectOtherFile) => {
      const workspace = createStore();
      const repertoire = { ...sampleFileA, metadata: { type: "repertoire" as const, tags: [] } };
      const originalPosition = { key: fileWorkspaceKey(repertoire.handle), index: 0 };
      const otherPosition = { key: fileWorkspaceKey(sampleFileB.handle), index: 2 };
      workspace.set(libraryGamePositionAtom, originalPosition);
      mocks.readGames.mockResolvedValue([stampedGame("Preview")]);
      let resolveMove!: (result: GameMoveResult) => void;
      mocks.moveGames.mockReturnValueOnce(
        new Promise<GameMoveResult>((resolve) => {
          resolveMove = resolve;
        }),
      );
      const renderCard = () =>
        renderWithMantine(
          <Provider store={workspace}>
            <FileCard selected={repertoire} />
          </Provider>,
          root,
        );
      await renderCard();
      let pending!: Promise<unknown>;
      await act(async () => {
        pending = mocks.onMoveLines!(
          { kind: "line", source: 0, before: 2, belowHeading: true },
          "list-revision",
        );
      });
      expect(mocks.moveGames).toHaveBeenCalledOnce();
      await renderWithMantine(null, root);
      if (selectOtherFile) workspace.set(libraryGamePositionAtom, otherPosition);

      await act(async () => {
        resolveMove({ changed: true, start: 0, order: [1, 0, 2] });
        await pending;
      });

      expect(workspace.get(libraryGamePositionAtom)).toEqual(
        selectOtherFile ? otherPosition : { ...originalPosition, index: 1 },
      );
      await renderCard();
      const expectedIndex = selectOtherFile ? 0 : 1;
      expect(mocks.readGames).toHaveBeenLastCalledWith(
        repertoire.handle,
        expectedIndex,
        expectedIndex,
        expect.anything(),
      );
    },
  );

  test("rapid file replacement aborts previous signal and prevents stale publication", async () => {
    const signals: AbortSignal[] = [];
    const resolvers: Array<(val: StampedGame[]) => void> = [];

    mocks.readGames.mockImplementation(
      (_handle: unknown, _start: number, _end: number, options?: { signal?: AbortSignal }) => {
        if (options?.signal) signals.push(options.signal);
        return new Promise<StampedGame[]>((resolve) => {
          resolvers.push(resolve);
        });
      },
    );

    await renderWithMantine(<FileCard selected={sampleFileA} />, root);

    expect(mocks.readGames).toHaveBeenCalledTimes(1);
    expect(signals[0].aborted).toBe(false);

    // Rapid switch to file B
    await renderWithMantine(<FileCard selected={sampleFileB} />, root);

    expect(signals[0].aborted).toBe(true);
    expect(mocks.readGames).toHaveBeenCalledTimes(2);
    expect(signals[1].aborted).toBe(false);

    // Resolve stale request from file A
    await act(async () => {
      resolvers[0]([stampedGame("pgn-from-file-A", "a")]);
    });
    // Stale result should NOT be published
    expect(container.querySelector("[data-testid='game-preview']")).toBeNull();

    // Resolve request from file B
    await act(async () => {
      resolvers[1]([stampedGame("pgn-from-file-B", "b")]);
    });
    expect(container.querySelector("[data-testid='game-preview']")?.textContent).toBe(
      "pgn-from-file-B",
    );
  });

  test("unmount aborts in-flight readGames signal", async () => {
    let capturedSignal!: AbortSignal;
    mocks.readGames.mockImplementation(
      (_handle: unknown, _start: number, _end: number, options?: { signal?: AbortSignal }) => {
        if (options?.signal) capturedSignal = options.signal;
        return new Promise(() => {});
      },
    );

    await renderWithMantine(<FileCard selected={sampleFileA} />, root);

    expect(capturedSignal).toBeDefined();
    expect(capturedSignal.aborted).toBe(false);

    await act(async () => {
      root.unmount();
    });
    expect(capturedSignal.aborted).toBe(true);
  });

  test("cancelled readGames does not show failure notification", async () => {
    mocks.readGames.mockRejectedValue(cancellationError());

    await renderWithMantine(<FileCard selected={sampleFileA} />, root);

    expect(mocks.showNotification).not.toHaveBeenCalled();
    expect(container.querySelector("[data-testid='game-preview']")).toBeNull();
  });

  test.each([
    {
      failure: "ordinary error",
      error: new Error("Failed to read game B"),
      notifications: [{ color: "danger", title: "Common.Error", message: "Failed to read game B" }],
    },
    { failure: "cancellation", error: cancellationError(), notifications: [] },
  ])("clears A's preview after B's $failure", async ({ error, notifications }) => {
    mocks.readGames
      .mockResolvedValueOnce([stampedGame("pgn-from-game-A", "a")])
      .mockRejectedValueOnce(error);

    await renderWithMantine(<FileCard selected={sampleFileA} />, root);
    expect(container.querySelector("[data-testid='game-preview']")?.textContent).toBe(
      "pgn-from-game-A",
    );

    await act(async () => {
      container.querySelector<HTMLButtonElement>("[data-testid='game-selector']")!.click();
    });

    expect(mocks.readGames).toHaveBeenCalledTimes(2);
    expect(mocks.readGames).toHaveBeenLastCalledWith(sampleFileA.handle, 1, 1, {
      signal: expect.any(AbortSignal),
    });
    expect(mocks.readGames.mock.calls[1][3].signal.aborted).toBe(false);
    expect(container.querySelector("[data-testid='game-preview']")).toBeNull();
    expect(container.textContent).not.toContain("pgn-from-game-A");
    expect(mocks.showNotification.mock.calls).toEqual(
      notifications.map((notification) => [notification]),
    );

    const selector = container.querySelector<HTMLButtonElement>("[data-testid='game-selector']");
    expect(selector).not.toBeNull();
    expect(selector?.disabled).toBe(false);
    mocks.readGames.mockResolvedValueOnce([stampedGame("pgn-from-game-C", "c")]);
    await act(async () => {
      selector!.click();
    });

    expect(mocks.readGames).toHaveBeenCalledTimes(3);
    expect(mocks.readGames).toHaveBeenLastCalledWith(sampleFileA.handle, 2, 2, {
      signal: expect.any(AbortSignal),
    });
    expect(container.querySelector("[data-testid='game-preview']")?.textContent).toBe(
      "pgn-from-game-C",
    );
    expect(mocks.showNotification.mock.calls).toEqual(
      notifications.map((notification) => [notification]),
    );
  });

  test("renders neither the game selector nor the preview for an empty file", async () => {
    mocks.readGames.mockResolvedValueOnce([]);

    await renderWithMantine(<FileCard selected={{ ...sampleFileA, numGames: 0 }} />, root);

    expect(mocks.readGames).toHaveBeenCalledTimes(1);
    expect(container.querySelector("[data-testid='game-selector']")).toBeNull();
    expect(container.querySelector("[data-testid='game-preview']")).toBeNull();
  });

  test("renders the game selector while the first read is pending, then shows the preview", async () => {
    let resolveFirstRead!: (games: StampedGame[]) => void;
    mocks.readGames.mockImplementationOnce(
      () =>
        new Promise<StampedGame[]>((resolve) => {
          resolveFirstRead = resolve;
        }),
    );

    await renderWithMantine(<FileCard selected={sampleFileA} />, root);

    expect(mocks.readGames).toHaveBeenCalledTimes(1);
    expect(container.querySelector("[data-testid='game-selector']")).not.toBeNull();
    expect(container.querySelector("[data-testid='game-preview']")).toBeNull();

    await act(async () => {
      resolveFirstRead([stampedGame("pgn-from-game-A", "a")]);
    });

    expect(container.querySelector("[data-testid='game-selector']")).not.toBeNull();
    expect(container.querySelector("[data-testid='game-preview']")?.textContent).toBe(
      "pgn-from-game-A",
    );
  });

  test("keeps the game selector rendered when the first read fails", async () => {
    const error = new Error("Failed to read game A");
    mocks.readGames.mockRejectedValueOnce(error);

    await renderWithMantine(<FileCard selected={sampleFileA} />, root);

    expect(mocks.readGames).toHaveBeenCalledTimes(1);
    expect(mocks.readGames).toHaveBeenCalledWith(sampleFileA.handle, 0, 0, {
      signal: expect.any(AbortSignal),
    });
    expect(container.querySelector("[data-testid='game-preview']")).toBeNull();
    expect(container.querySelector("[data-testid='game-selector']")).not.toBeNull();
    expect(mocks.showNotification).toHaveBeenCalledTimes(1);
    expect(mocks.showNotification).toHaveBeenCalledWith({
      color: "danger",
      title: "Common.Error",
      message: error.message,
    });
  });

  test("an omitted preview shows its label, disables Open and does not notify", async () => {
    mocks.readGames.mockResolvedValue([
      { pgn: "", stamp: "", revision: "revision", present: true, omission: "tooLarge" },
    ]);
    await renderWithMantine(<FileCard selected={sampleFileA} />, root);

    expect(container.textContent).toContain("Files.GameTooLarge");
    expect(container.querySelector("[data-testid='game-preview']")).toBeNull();
    expect(container.querySelector("[data-testid='flip-preview']")).toBeNull();
    expect(openButton().disabled).toBe(true);
    await act(async () => openButton().click());
    expect(mocks.readGame).not.toHaveBeenCalled();
    expect(mocks.notifyUnlessCancelled).not.toHaveBeenCalled();
    expect(mocks.showNotification).not.toHaveBeenCalled();
  });

  test("preview flip writes orientation and pins later writes to the new identity", async () => {
    const preview = stampedGame("Preview");
    mocks.readGames.mockResolvedValue([preview]);
    mocks.readGame
      .mockResolvedValueOnce(preview)
      .mockResolvedValueOnce({ ...preview, stamp: "s2", revision: "r2" });
    await renderWithMantine(<FileCard selected={sampleFileA} />, root);
    const flip = container.querySelector<HTMLButtonElement>("[data-testid='flip-preview']");
    expect(flip).not.toBeNull();
    await act(async () => flip!.click());
    expect(mocks.readGame).toHaveBeenCalledExactlyOnceWith(sampleFileA.handle, 0, undefined);
    expect(mocks.setGameOrientation).toHaveBeenCalledExactlyOnceWith(
      sampleFileA.handle,
      0,
      "black",
      "stamp-revision",
      "revision",
    );
    await act(async () => flip!.click());
    expect(mocks.readGame).toHaveBeenLastCalledWith(sampleFileA.handle, 0, undefined);
    expect(mocks.setGameOrientation).toHaveBeenLastCalledWith(
      sampleFileA.handle,
      0,
      "black",
      "s2",
      "r2",
    );
  });

  test("a preview flip advances selector row identities", async () => {
    const preview = stampedGame("Preview");
    mocks.readGames.mockResolvedValue([preview]);
    mocks.readGame.mockResolvedValue(preview);
    await renderWithMantine(<FileCard selected={sampleFileA} />, root);
    await act(async () => {
      mocks.setGames!(
        new Map([
          [0, { name: "First", identity: { stamp: "stamp-revision", revision: "revision" } }],
          [1, { name: "Second", identity: { stamp: "s1", revision: "revision" } }],
          [2, { name: "Older", identity: { stamp: "s2", revision: "r0" } }],
        ]),
      );
    });
    await act(async () =>
      container.querySelector<HTMLButtonElement>("[data-testid='flip-preview']")!.click(),
    );
    await expect(mocks.flipResult).resolves.toBeUndefined();
    expect(mocks.games?.get(0)?.identity).toEqual({ stamp: "s2", revision: "r2" });
    expect(mocks.games?.get(1)?.identity).toEqual({ stamp: "s1", revision: "r2" });
    expect(mocks.games?.get(2)?.identity).toEqual({ stamp: "s2", revision: "r0" });
  });

  test("preview flip writes white", async () => {
    const preview = stampedGame("Preview");
    mocks.readGames.mockResolvedValue([preview]);
    mocks.readGame.mockResolvedValue(preview);
    await renderWithMantine(<FileCard selected={sampleFileA} />, root);
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>("[data-testid='flip-preview'][data-side='white']")!
        .click(),
    );
    expect(mocks.setGameOrientation).toHaveBeenCalledExactlyOnceWith(
      sampleFileA.handle,
      0,
      "white",
      "stamp-revision",
      "revision",
    );
  });

  test.each([
    { stamp: null, revision: "r2" },
    { stamp: "s2", revision: null },
  ])(
    "an incomplete WriteStamp (stamp=$stamp, revision=$revision) reloads without nulling identity",
    async (written) => {
      const preview = stampedGame("Preview");
      let resolveReload!: (value: StampedGame[]) => void;
      mocks.readGames.mockResolvedValueOnce([preview]).mockReturnValue(
        new Promise((resolve) => {
          resolveReload = resolve;
        }),
      );
      mocks.readGame.mockResolvedValue(preview);
      mocks.setGameOrientation.mockResolvedValueOnce(written);
      await renderWithMantine(<FileCard selected={sampleFileA} />, root);
      expect(mocks.readGames).toHaveBeenCalledTimes(1);
      const flip = container.querySelector<HTMLButtonElement>(
        "[data-testid='flip-preview'][data-side='black']",
      );
      await act(async () => flip!.click());
      expect(mocks.setGameOrientation).toHaveBeenCalledExactlyOnceWith(
        sampleFileA.handle,
        0,
        "black",
        "stamp-revision",
        "revision",
      );
      await vi.waitFor(() => expect(mocks.readGames).toHaveBeenCalledTimes(2));
      await act(async () => flip!.click());
      expect(mocks.showNotification).not.toHaveBeenCalled();
      expect(mocks.setGameOrientation).toHaveBeenLastCalledWith(
        sampleFileA.handle,
        0,
        "black",
        "stamp-revision",
        "revision",
      );
      await act(async () => resolveReload([preview]));
    },
  );

  test("a preview flip writes with a newer revision when the game stamp is unchanged", async () => {
    const preview = stampedGame("Preview");
    mocks.readGames.mockResolvedValue([preview]);
    mocks.readGame.mockResolvedValue({ ...preview, revision: "r-later" });
    await renderWithMantine(<FileCard selected={sampleFileA} />, root);
    await act(async () =>
      container.querySelector<HTMLButtonElement>("[data-testid='flip-preview']")!.click(),
    );
    expect(mocks.readGame).toHaveBeenCalledExactlyOnceWith(sampleFileA.handle, 0, undefined);
    expect(mocks.setGameOrientation).toHaveBeenCalledExactlyOnceWith(
      sampleFileA.handle,
      0,
      "black",
      "stamp-revision",
      "r-later",
    );
    expect(mocks.showNotification).not.toHaveBeenCalled();
  });

  test("a stale preview flip notifies and reloads without keeping the write", async () => {
    const preview = stampedGame("Preview");
    mocks.readGames.mockResolvedValue([preview]);
    mocks.readGame.mockResolvedValue(preview);
    mocks.setGameOrientation.mockRejectedValue({
      tag: "backend-error",
      category: "stale-game",
      message: "stale",
    });
    await renderWithMantine(<FileCard selected={sampleFileA} />, root);
    expect(mocks.readGames).toHaveBeenCalledTimes(1);
    await act(async () =>
      container.querySelector<HTMLButtonElement>("[data-testid='flip-preview']")!.click(),
    );
    expect(mocks.readGame).toHaveBeenCalledOnce();
    expect(mocks.setGameOrientation).toHaveBeenCalledOnce();
    expect(mocks.showNotification).toHaveBeenCalledWith({
      color: "danger",
      title: "fileA",
      message: "Files.LineSection.Stale",
    });
    await expect(mocks.flipResult).rejects.toMatchObject({
      tag: "backend-error",
      category: "stale-game",
    });
    await vi.waitFor(() => expect(mocks.readGames).toHaveBeenCalledTimes(2));
  });

  test("a preview flip whose game stamp moved on notifies and does not write", async () => {
    const preview = stampedGame("Preview");
    mocks.readGames.mockResolvedValue([preview]);
    mocks.readGame.mockResolvedValue({ ...preview, stamp: "other-stamp", revision: "r-later" });
    await renderWithMantine(<FileCard selected={sampleFileA} />, root);
    expect(mocks.readGames).toHaveBeenCalledTimes(1);
    await act(async () =>
      container.querySelector<HTMLButtonElement>("[data-testid='flip-preview']")!.click(),
    );
    expect(mocks.readGame).toHaveBeenCalledExactlyOnceWith(sampleFileA.handle, 0, undefined);
    expect(mocks.setGameOrientation).not.toHaveBeenCalled();
    expect(mocks.showNotification).toHaveBeenCalledWith({
      color: "danger",
      title: "fileA",
      message: "Files.LineSection.Stale",
    });
    await expect(mocks.flipResult).rejects.toThrow("stale preview");
    await vi.waitFor(() => expect(mocks.readGames).toHaveBeenCalledTimes(2));
  });

  test("an unsaved open tab refuses a preview flip without writing", async () => {
    const tabs = [
      {
        value: crypto.randomUUID(),
        name: "Preview",
        type: "analysis" as const,
        gameOrigin: {
          kind: "file" as const,
          file: sampleFileA,
          gameNumber: 0,
        },
      },
    ];
    getDefaultStore().set(tabsAtom, tabs);
    mocks.readGames.mockResolvedValue([stampedGame("Preview")]);
    mocks.fileGameHasBlockingOpenTab.mockReturnValue(true);
    await renderWithMantine(<FileCard selected={sampleFileA} />, root);
    await act(async () =>
      container.querySelector<HTMLButtonElement>("[data-testid='flip-preview']")!.click(),
    );
    expect(mocks.fileGameHasBlockingOpenTab).toHaveBeenCalledWith(
      getDefaultStore().get(tabsAtom),
      sampleFileA.handle,
      0,
    );
    expect(mocks.readGame).not.toHaveBeenCalled();
    expect(mocks.setGameOrientation).not.toHaveBeenCalled();
    expect(mocks.showNotification).toHaveBeenCalledWith({
      color: "danger",
      title: "fileA",
      message: "Files.LineSection.UnsavedTab",
    });
    await expect(mocks.flipResult).rejects.toThrow("unsaved tab");
  });

  test("a preview flip while another game is selected does not write the previous game", async () => {
    mocks.readGames
      .mockResolvedValueOnce([stampedGame("First")])
      .mockReturnValue(new Promise(() => {}));
    await renderWithMantine(<FileCard selected={sampleFileA} />, root);
    expect(container.querySelector("[data-testid='game-preview']")?.textContent).toBe("First");
    await act(async () =>
      container.querySelector<HTMLButtonElement>("[data-testid='game-selector']")!.click(),
    );
    expect(container.querySelector("[data-testid='game-preview']")?.textContent).toBe("First");
    await act(async () =>
      container.querySelector<HTMLButtonElement>("[data-testid='flip-preview']")!.click(),
    );
    expect(mocks.readGame).not.toHaveBeenCalled();
    expect(mocks.setGameOrientation).not.toHaveBeenCalled();
    expect(mocks.showNotification).toHaveBeenCalledWith({
      color: "danger",
      title: "fileA",
      message: "Files.LineSection.Stale",
    });
    await expect(mocks.flipResult).rejects.toThrow("stale preview");
  });

  test("a preview flip whose fresh read throws notifies and does not write", async () => {
    const preview = stampedGame("Preview");
    const error = new Error("read failed");
    mocks.readGames.mockResolvedValue([preview]);
    mocks.readGame.mockRejectedValue(error);
    await renderWithMantine(<FileCard selected={sampleFileA} />, root);
    await act(async () =>
      container.querySelector<HTMLButtonElement>("[data-testid='flip-preview']")!.click(),
    );
    expect(mocks.setGameOrientation).not.toHaveBeenCalled();
    expect(mocks.notifyUnlessCancelled).toHaveBeenCalledWith("fileA", error);
    await expect(mocks.flipResult).rejects.toBe(error);
  });

  test.each([
    { reason: "missing", game: { ...stampedGame("Preview"), present: false } },
    {
      reason: "omitted",
      game: { ...stampedGame("Preview"), omission: "tooLarge" as const },
    },
  ])("a preview flip whose fresh read is $reason notifies and does not write", async ({ game }) => {
    mocks.readGames.mockResolvedValue([stampedGame("Preview")]);
    mocks.readGame.mockResolvedValue(game);
    await renderWithMantine(<FileCard selected={sampleFileA} />, root);
    expect(mocks.readGames).toHaveBeenCalledTimes(1);
    await act(async () =>
      container.querySelector<HTMLButtonElement>("[data-testid='flip-preview']")!.click(),
    );
    expect(mocks.setGameOrientation).not.toHaveBeenCalled();
    expect(mocks.showNotification).toHaveBeenCalledWith({
      color: "danger",
      title: "fileA",
      message: "Files.LineSection.Stale",
    });
    await vi.waitFor(() => expect(mocks.readGames).toHaveBeenCalledTimes(2));
  });

  test("a preview flip that is applied despite error reloads the list", async () => {
    const preview = stampedGame("Preview");
    const error = {
      tag: "backend-error" as const,
      category: "durability" as const,
      message: "wrote",
    };
    mocks.readGames.mockResolvedValue([preview]);
    mocks.readGame.mockResolvedValue(preview);
    mocks.setGameOrientation.mockRejectedValue(error);
    await renderWithMantine(<FileCard selected={sampleFileA} />, root);
    expect(mocks.readGames).toHaveBeenCalledTimes(1);
    await act(async () =>
      container.querySelector<HTMLButtonElement>("[data-testid='flip-preview']")!.click(),
    );
    expect(mocks.setGameOrientation).toHaveBeenCalledOnce();
    expect(mocks.notifyUnlessCancelled).toHaveBeenCalledWith("fileA", error);
    await vi.waitFor(() => expect(mocks.readGames).toHaveBeenCalledTimes(2));
  });

  describe.each(["left for another file", "still there"] as const)(
    "a preview flip that fails with its card %s",
    (card) => {
      const preview = stampedGame("Preview");
      const stale = "Files.LineSection.Stale";

      /** Flips the board, leaves the card where the case asks for it, then ends the native call. */
      async function flipThen(finish: () => void) {
        mocks.readGames.mockResolvedValue([preview]);
        await renderWithMantine(<FileCard key="a" selected={sampleFileA} />, root);
        await act(async () =>
          container.querySelector<HTMLButtonElement>("[data-testid='flip-preview']")!.click(),
        );
        if (card === "left for another file")
          await renderWithMantine(<FileCard key="b" selected={sampleFileB} />, root);
        expect(mocks.showNotification).not.toHaveBeenCalled();
        mocks.readGames.mockClear();
        await act(async () => finish());
      }

      /** `reloads`: the failure also has the list read again. */
      async function expectOneNotice(message: string, { reloads }: { reloads: boolean }) {
        // The preview turns its board back only on a rejection.
        await expect(mocks.flipResult).rejects.toBeDefined();
        expect(mocks.showNotification).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ color: "danger", title: "fileA", message }),
        );
        // Only a card that is still there reads its games again.
        expect(mocks.readGames).toHaveBeenCalledTimes(reloads && card === "still there" ? 1 : 0);
      }

      test.each([
        { category: "io", message: "Common.ConfirmationError.unexpected", reloads: false },
        { category: "stale-game", message: stale, reloads: true },
        { category: "durability", message: "Common.DurabilityUncertain", reloads: true },
      ] as const)(
        "reports a $category write failure once, under the file's name",
        async ({ category, message, reloads }) => {
          vi.spyOn(i18n, "t").mockImplementation(((key: string) => key) as typeof i18n.t);
          const write = Promise.withResolvers<never>();
          mocks.readGame.mockResolvedValue(preview);
          mocks.setGameOrientation.mockReturnValueOnce(write.promise);
          await flipThen(() =>
            write.reject({ tag: "backend-error", category, message: "native text" }),
          );
          await expectOneNotice(message, { reloads });
        },
      );

      test("reports a failed fresh read once, under the file's name", async () => {
        const read = Promise.withResolvers<never>();
        mocks.readGame.mockReturnValueOnce(read.promise);
        await flipThen(() => read.reject(new Error("read failed")));
        await expectOneNotice("read failed", { reloads: false });
        expect(mocks.setGameOrientation).not.toHaveBeenCalled();
      });

      test("reports a game that changed meanwhile once, under the file's name", async () => {
        const read = Promise.withResolvers<StampedGame>();
        mocks.readGame.mockReturnValueOnce(read.promise);
        await flipThen(() => read.resolve({ ...preview, stamp: "other-stamp" }));
        await expectOneNotice(stale, { reloads: true });
        expect(mocks.setGameOrientation).not.toHaveBeenCalled();
      });

      test.each(["read", "write"] as const)("says nothing about a cancelled %s", async (step) => {
        const native = Promise.withResolvers<never>();
        mocks.readGame.mockResolvedValue(preview);
        (step === "read" ? mocks.readGame : mocks.setGameOrientation).mockReturnValueOnce(
          native.promise,
        );
        const cancelled = cancellationError();
        await flipThen(() => native.reject(cancelled));
        await expect(mocks.flipResult).rejects.toBe(cancelled);
        expect(mocks.setGameOrientation).toHaveBeenCalledTimes(step === "read" ? 0 : 1);
        expect(mocks.showNotification).not.toHaveBeenCalled();
      });
    },
  );

  test("switching from an omitted preview restores a readable game", async () => {
    mocks.readGames.mockResolvedValue([
      { pgn: "", stamp: "", revision: "revision", present: true, omission: "tooLarge" },
    ]);
    await renderWithMantine(<FileCard selected={sampleFileA} />, root);
    mocks.readGames.mockResolvedValue([stampedGame("Readable next")]);
    await act(async () =>
      container.querySelector<HTMLButtonElement>("[data-testid='game-selector']")!.click(),
    );
    expect(container.querySelector("[data-testid='game-preview']")?.textContent).toBe(
      "Readable next",
    );
    expect(container.textContent).not.toContain("Files.GameTooLarge");
    expect(openButton().disabled).toBe(false);
  });

  test("active readGames error triggers notification and clears a readable preview", async () => {
    mocks.readGames.mockResolvedValue([stampedGame("Readable preview")]);
    await renderWithMantine(<FileCard selected={sampleFileA} />, root);
    expect(container.querySelector("[data-testid='game-preview']")?.textContent).toBe(
      "Readable preview",
    );
    const error = new Error("Failed to read game");
    mocks.readGames.mockRejectedValue(error);

    await act(async () =>
      container.querySelector<HTMLButtonElement>("[data-testid='game-selector']")!.click(),
    );

    expect(mocks.notifyUnlessCancelled).toHaveBeenCalledWith("Common.Error", error);
    expect(container.querySelector("[data-testid='game-preview']")).toBeNull();
  });

  test("obsolete readGames failure after switch stays silent", async () => {
    let rejectA!: (err: unknown) => void;
    mocks.readGames.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectA = reject;
        }),
    );

    await renderWithMantine(<FileCard selected={sampleFileA} />, root);

    // Switch to file B before A fails
    mocks.readGames.mockResolvedValueOnce([stampedGame("pgn-b", "b")]);
    await renderWithMantine(<FileCard selected={sampleFileB} />, root);

    // Now A fails late
    await act(async () => {
      rejectA(new Error("Stale disk read error"));
    });

    expect(mocks.notifyUnlessCancelled).not.toHaveBeenCalled();
    expect(container.querySelector("[data-testid='game-preview']")?.textContent).toBe("pgn-b");
  });

  test("a relisted copy of the same file keeps the page and reads no games again", async () => {
    mocks.readGames.mockResolvedValue([stampedGame("pgn-a", "a")]);

    await renderWithMantine(<FileCard selected={sampleFileA} />, root);
    expect(mocks.readGames).toHaveBeenCalledTimes(1);
    await act(async () =>
      container.querySelector<HTMLButtonElement>("[data-testid='game-selector']")!.click(),
    );
    expect(mocks.readGames).toHaveBeenCalledTimes(2);

    await renderWithMantine(
      <FileCard
        selected={{ ...sampleFileA, name: "renamed", handle: { ...sampleFileA.handle } }}
      />,
      root,
    );

    expect(mocks.readGames).toHaveBeenCalledTimes(2);
    expect(container.querySelector("[data-testid='game-preview']")?.textContent).toBe("pgn-a");
  });

  test("remount restores the handle's position, clamps on read without rewriting, and keeps one slot", async () => {
    mocks.readGames.mockResolvedValue([stampedGame("preview")]);
    const renderFile = (selected: FileMetadata) =>
      renderWithMantine(<FileCard key={selected.handle.id.id} selected={selected} />, root);
    const next = () =>
      act(async () =>
        container.querySelector<HTMLButtonElement>("[data-testid='game-selector']")!.click(),
      );
    await renderFile(sampleFileA);
    await next();
    await next();
    await next();
    await renderWithMantine(null, root);
    await renderFile({ ...sampleFileA, numGames: 2, handle: { ...sampleFileA.handle } });
    expect(mocks.readGames).toHaveBeenLastCalledWith(sampleFileA.handle, 1, 1, expect.anything());
    expect(getDefaultStore().get(libraryGamePositionAtom)).toEqual({
      key: fileWorkspaceKey(sampleFileA.handle),
      index: 3,
    });
    await renderFile(sampleFileA);
    expect(mocks.readGames).toHaveBeenLastCalledWith(sampleFileA.handle, 3, 3, expect.anything());
    await renderFile(sampleFileB);
    expect(mocks.readGames).toHaveBeenLastCalledWith(sampleFileB.handle, 0, 0, expect.anything());
    // Merely visiting B does not replace the last positioned file.
    await renderFile(sampleFileA);
    expect(mocks.readGames).toHaveBeenLastCalledWith(sampleFileA.handle, 3, 3, expect.anything());
    await renderFile(sampleFileB);
    await next();
    await renderFile(sampleFileA);
    expect(mocks.readGames).toHaveBeenLastCalledWith(sampleFileA.handle, 0, 0, expect.anything());
  });

  test("a failed restored preview keeps the position, and a fresh store starts at the first game with storage retained", async () => {
    mocks.readGames.mockResolvedValue([stampedGame("preview")]);
    await renderWithMantine(<FileCard selected={sampleFileA} />, root);
    await act(async () =>
      container.querySelector<HTMLButtonElement>("[data-testid='game-selector']")!.click(),
    );
    const remembered = getDefaultStore().get(libraryGamePositionAtom);
    await renderWithMantine(null, root);
    mocks.readGames.mockRejectedValueOnce(new Error("restored read failed"));
    await renderWithMantine(<FileCard selected={sampleFileA} />, root);
    expect(mocks.readGames).toHaveBeenLastCalledWith(sampleFileA.handle, 1, 1, expect.anything());
    expect(getDefaultStore().get(libraryGamePositionAtom)).toBe(remembered);
    await renderWithMantine(null, root);
    await renderWithMantine(
      <Provider store={createStore()}>
        <FileCard selected={sampleFileA} />
      </Provider>,
      root,
    );
    expect(mocks.readGames).toHaveBeenLastCalledWith(sampleFileA.handle, 0, 0, expect.anything());
  });

  test("Open game is the card's one gold action", async () => {
    mocks.readGames.mockResolvedValue([stampedGame("pgn-a", "a")]);
    await renderWithMantine(<FileCard selected={sampleFileA} />, root);
    expect(openButton().dataset.variant).toBe("filled");
    expect(newGameButton()!.dataset.variant).toBe("default");
  });

  test("Open reads and seeds fresh game text instead of the preview", async () => {
    const stamp = "f".repeat(64);
    mocks.readGames.mockResolvedValue([stampedGame('[Event "Old preview"]\n\n1. e4 *')]);
    mocks.readGame.mockResolvedValue({
      pgn: '[Event "Fresh from disk"]\n\n1. d4 *',
      stamp,
      revision: "r-fresh",
      present: true,
    });
    const seed = vi.spyOn(tabStorage, "seed");

    await renderWithMantine(<FileCard selected={sampleFileA} />, root);
    await vi.waitFor(() => expect(container.textContent).toContain("Old preview"));
    await act(async () => {
      openButton().click();
    });
    await vi.waitFor(() => expect(seed).toHaveBeenCalledOnce());

    expect(mocks.readGame).toHaveBeenCalledWith(sampleFileA.handle, 0, undefined);
    expect(seed).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        sourceStamp: stamp,
        headers: expect.objectContaining({ event: "Fresh from disk" }),
      }),
    );
  });

  describe("newest first", () => {
    const reads = () => mocks.readGames.mock.calls.map(([, start, end]) => [start, end]);
    const orderSwitch = (value: string) =>
      container.querySelector<HTMLInputElement>(`input[type="radio"][value="${value}"]`);

    test("lists the games by date and previews the newest", async () => {
      mocks.readGames.mockResolvedValue([stampedGame("preview")]);
      await renderWithMantine(
        <FileCard selected={sampleFileA} newestFirst={[3, 4, 1, 0, 2]} />,
        root,
      );
      expect(mocks.selector?.shown).toEqual([3, 4, 1, 0, 2]);
      expect(reads()).toEqual([[3, 3]]);
      expect(orderSwitch("newest")!.checked).toBe(true);
    });

    test("waits for the order instead of showing the file's first game", async () => {
      mocks.readGames.mockResolvedValue([stampedGame("preview")]);
      await renderWithMantine(<FileCard selected={sampleFileA} newestFirst={null} />, root);
      expect(mocks.selector).toBeUndefined();
      expect(mocks.readGames).not.toHaveBeenCalled();
      expect(openButton().disabled).toBe(true);
      expect(container.querySelector('[role="status"]')?.textContent).toBe("Common.Loading");

      await renderWithMantine(
        <FileCard selected={sampleFileA} newestFirst={[4, 3, 2, 1, 0]} />,
        root,
      );
      expect(reads()).toEqual([[4, 4]]);
      expect(openButton().disabled).toBe(false);
    });

    test("File order keeps the previewed game, starts at the top and is remembered", async () => {
      mocks.readGames.mockResolvedValue([stampedGame("preview")]);
      await renderWithMantine(
        <FileCard selected={sampleFileA} newestFirst={[3, 4, 1, 0, 2]} />,
        root,
      );
      expect(mocks.selector?.revealActivePage).toBe(true);
      await act(async () => orderSwitch("file")!.click());
      expect(mocks.selector?.shown).toBeUndefined();
      expect(mocks.selector?.revealActivePage).toBe(false);
      expect(reads()).toEqual([[3, 3]]);
      expect(getDefaultStore().get(libraryGamePositionAtom)?.index).toBe(3);
      expect(localStorage.getItem("library-game-order")).toBe('"file"');

      // In file order there is nothing to wait for.
      await renderWithMantine(
        <FileCard key="again" selected={sampleFileA} newestFirst={null} />,
        root,
      );
      expect(container.querySelector('[role="status"]')).toBeNull();
    });

    test("a picked game is read while the order is still on its way", async () => {
      mocks.readGames.mockResolvedValue([stampedGame("preview")]);
      const key = fileWorkspaceKey(sampleFileA.handle);
      getDefaultStore().set(libraryGamePositionAtom, { key, index: 2 });
      await renderWithMantine(<FileCard selected={sampleFileA} newestFirst={null} />, root);
      expect(reads()).toEqual([[2, 2]]);
      expect(openButton().disabled).toBe(false);
    });

    test("File order chosen before the order arrived picks no game", async () => {
      mocks.readGames.mockResolvedValue([stampedGame("preview")]);
      await renderWithMantine(<FileCard selected={sampleFileA} newestFirst={null} />, root);
      await act(async () => orderSwitch("file")!.click());
      expect(getDefaultStore().get(libraryGamePositionAtom)).toBeNull();
      expect(reads()).toEqual([[0, 0]]);
    });

    test("one game needs no switch, and a repertoire's chapters show no details", async () => {
      mocks.readGames.mockResolvedValue([stampedGame("preview")]);
      await renderWithMantine(
        <FileCard selected={{ ...sampleFileA, numGames: 1 }} newestFirst={[0]} />,
        root,
      );
      expect(orderSwitch("newest")).toBeNull();
      expect(mocks.selector?.showDetails).toBe(true);
      const repertoire: FileMetadata = {
        ...sampleFileB,
        metadata: { type: "repertoire", tags: [] },
      };
      await renderWithMantine(<FileCard key="repertoire" selected={repertoire} />, root);
      expect(mocks.selector?.showDetails).toBe(false);
    });

    test("a file without an order keeps the file's and offers no switch", async () => {
      mocks.readGames.mockResolvedValue([stampedGame("preview")]);
      await renderWithMantine(<FileCard selected={sampleFileA} />, root);
      expect(mocks.selector?.shown).toBeUndefined();
      expect(orderSwitch("newest")).toBeNull();
      expect(reads()).toEqual([[0, 0]]);
    });
  });

  function openButton() {
    return [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Common.OpenGame",
    )!;
  }

  async function renderActualList() {
    mocks.actualSelector = true;
    mocks.readGames.mockImplementation(async (_handle: unknown, start: number, end: number) =>
      Array.from({ length: Math.min(end, 1) - start + 1 }, (_, index) =>
        stampedGame(`preview-${start + index}`),
      ),
    );
    await renderWithMantine(<FileCard selected={{ ...sampleFileA, numGames: 2 }} />, root);
  }

  test("labelled action is visible and enabled while preview loads, empty files cannot open", async () => {
    mocks.readGames.mockReturnValue(new Promise(() => {}));
    await renderWithMantine(<FileCard selected={sampleFileA} />, root);
    expect(openButton().textContent).toBe("Common.OpenGame");
    expect(openButton().disabled).toBe(false);
    await renderWithMantine(<FileCard selected={{ ...sampleFileB, numGames: 0 }} />, root);
    expect(openButton().disabled).toBe(true);
    await act(async () => openButton().click());
    expect(mocks.readGame).not.toHaveBeenCalled();
  });

  test("non-first row double-click reads its explicit index fresh, shares one lock with the button", async () => {
    let settle!: (game: StampedGame) => void;
    mocks.readGame.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settle = resolve;
        }),
    );
    const seed = vi.spyOn(tabStorage, "seed");
    await renderActualList();
    const second = container.querySelectorAll<HTMLElement>('[data-line-index] [role="button"]')[1];
    await act(async () => {
      second.click();
      second.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      second.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      openButton().click();
    });
    expect(mocks.readGame).toHaveBeenCalledExactlyOnceWith(sampleFileA.handle, 1, undefined);
    expect(openButton().disabled).toBe(true);
    // Selection changes while the fresh read still belongs to the second game.
    await act(async () =>
      container.querySelectorAll<HTMLElement>('[data-line-index] [role="button"]')[0].click(),
    );
    await act(async () => settle(stampedGame('[Event "Fresh second"]\n\n1. d4 *')));
    expect(seed).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ headers: expect.objectContaining({ event: "Fresh second" }) }),
    );
    expect(getDefaultStore().get(tabsAtom)).toEqual([
      expect.objectContaining({
        gameOrigin: expect.objectContaining({
          kind: "file",
          gameNumber: 1,
          file: expect.objectContaining({ handle: sampleFileA.handle }),
        }),
      }),
    ]);
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith({ to: "/" });
  });

  test("a wheel click on a row or on Open game opens the game once, behind the Library", async () => {
    mocks.readGame.mockResolvedValue(stampedGame('[Event "Fresh second"]\n\n1. d4 *'));
    await renderActualList();
    const list = container.querySelectorAll<HTMLElement>('[data-line-index] [role="button"]');
    const numbers = () =>
      getDefaultStore()
        .get(tabsAtom)
        .map((tab) => tab.gameOrigin.kind === "file" && tab.gameOrigin.gameNumber);
    await wheelClick(list[1]);
    await vi.waitFor(() => expect(numbers()).toEqual([1]));
    await ctrlClick(list[1]);
    await wheelClick(openButton());
    await vi.waitFor(() => expect(numbers()).toEqual([1, 0]));
    // The previewed game is still the first one, and the page has not changed.
    expect(list[0].getAttribute("aria-current")).toBe("true");
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  test("row-focused Enter opens and remembers the non-first file game without a preceding click", async () => {
    mocks.readGame.mockResolvedValue(stampedGame('[Event "Fresh second"]\n\n1. d4 *'));
    await renderActualList();
    const second = container.querySelectorAll<HTMLElement>('[data-line-index] [role="button"]')[1];
    expect(second.tabIndex).toBe(0);
    await act(async () => {
      second.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(mocks.readGame).toHaveBeenCalledExactlyOnceWith(sampleFileA.handle, 1, undefined);
    expect(getDefaultStore().get(tabsAtom)[0].gameOrigin).toEqual(
      expect.objectContaining({ kind: "file", gameNumber: 1 }),
    );
    expect(getDefaultStore().get(libraryGamePositionAtom)).toEqual({
      key: fileWorkspaceKey(sampleFileA.handle),
      index: 1,
    });
    await renderWithMantine(null, root);
    await renderWithMantine(<FileCard selected={sampleFileA} />, root);
    expect(
      container.querySelector('[data-line-index] [role="button"][aria-current="true"]')
        ?.textContent,
    ).toContain("2Preview");
  });

  test.each([
    {
      gesture: "double-click",
      activate: (row: HTMLElement) =>
        row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })),
    },
    {
      gesture: "Enter",
      activate: (row: HTMLElement) =>
        row.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    },
    { gesture: "Open game button", activate: (_row: HTMLElement) => openButton().click() },
  ])(
    "$gesture refuses a stale row and reloads the list for a successful retry",
    async ({ activate }) => {
      await initializeI18n();
      await renderActualList();
      const seed = vi.spyOn(tabStorage, "seed");
      const openFile = vi.spyOn(openFileModule, "openFile");
      const currentGame = stampedGame('[Event "Fresh second"]\n\n1. d4 *', "changed");
      mocks.readGame.mockResolvedValue(currentGame);
      const second = container.querySelectorAll<HTMLElement>(
        '[data-line-index] [role="button"]',
      )[1];
      await act(async () => second.click());
      expect(getDefaultStore().get(libraryGamePositionAtom)?.index).toBe(1);
      const originalText = second.textContent;
      const originalExpected = { stamp: "stamp-revision", revision: "revision" };
      let finishReload!: () => void;
      const reload = new Promise<void>((resolve) => {
        finishReload = resolve;
      });
      mocks.readGames
        .mockClear()
        .mockImplementation(async (_handle: unknown, start: number, end: number) => {
          await reload;
          return Array.from({ length: Math.min(end, 1) - start + 1 }, () => currentGame);
        });
      try {
        await act(async () => {
          activate(second);
        });
        await vi.waitFor(() => expect(mocks.showNotification).toHaveBeenCalledOnce());
        expect(mocks.showNotification).toHaveBeenCalledWith(
          expect.objectContaining({ message: i18n.t("Files.LineSection.Stale") }),
        );
        expect(mocks.readGames).toHaveBeenCalledWith(sampleFileA.handle, 0, 1, expect.anything());
        expect(
          container.querySelectorAll<HTMLElement>('[data-line-index] [role="button"]')[1]
            ?.textContent,
        ).toBe(originalText);
        expect(openFile).toHaveBeenNthCalledWith(1, expect.anything(), expect.anything(), {
          gameNumber: 1,
          expected: originalExpected,
          fromPreview: true,
        });
        expect(openButton().disabled).toBe(false);

        await act(async () => openButton().click());
        await vi.waitFor(() => expect(mocks.showNotification).toHaveBeenCalledTimes(2));
        expect(openFile).toHaveBeenNthCalledWith(2, expect.anything(), expect.anything(), {
          gameNumber: 1,
          expected: originalExpected,
          fromPreview: true,
        });
        expect(mocks.readGame).toHaveBeenCalledTimes(2);
        expect(mocks.readGame).toHaveBeenLastCalledWith(sampleFileA.handle, 1, undefined);
        expect(
          container.querySelectorAll<HTMLElement>('[data-line-index] [role="button"]')[1]
            ?.textContent,
        ).toBe(originalText);
        expect(seed).not.toHaveBeenCalled();
        expect(getDefaultStore().get(tabsAtom)).toEqual([]);
        expect(mocks.navigate).not.toHaveBeenCalled();
      } finally {
        await act(async () => finishReload());
      }
      await vi.waitFor(() =>
        expect(
          container.querySelectorAll<HTMLElement>('[data-line-index] [role="button"]')[1]
            ?.textContent,
        ).toContain("Fresh second"),
      );

      await act(async () => openButton().click());
      await vi.waitFor(() => expect(mocks.navigate).toHaveBeenCalledOnce());
      expect(openFile).toHaveBeenNthCalledWith(3, expect.anything(), expect.anything(), {
        gameNumber: 1,
        expected: { stamp: currentGame.stamp, revision: currentGame.revision },
        fromPreview: true,
      });
      expect(seed).toHaveBeenCalledOnce();
      expect(getDefaultStore().get(tabsAtom)).toEqual([
        expect.objectContaining({ gameOrigin: expect.objectContaining({ gameNumber: 1 }) }),
      ]);
    },
  );

  test("open rejection, cancellation and null admission release the lock without navigation", async () => {
    mocks.readGames.mockResolvedValue([]);
    mocks.readGame
      .mockRejectedValueOnce(new Error("fresh read failed"))
      .mockRejectedValueOnce(cancellationError());
    await renderWithMantine(<FileCard selected={sampleFileA} />, root);
    await act(async () => openButton().click());
    expect(mocks.showNotification).toHaveBeenCalledWith(
      expect.objectContaining({ message: "fresh read failed" }),
    );
    await act(async () => openButton().click());
    expect(mocks.showNotification).toHaveBeenCalledOnce();
    mocks.readGame.mockResolvedValue(stampedGame("Fresh from disk"));
    const seed = vi.spyOn(tabStorage, "seed").mockImplementationOnce(() => {
      throw new DOMException("quota", "QuotaExceededError");
    });
    await act(async () => openButton().click());
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(openButton().disabled).toBe(false);
    seed.mockRestore();
    await act(async () => openButton().click());
    expect(mocks.navigate).toHaveBeenCalledOnce();
  });

  function newGameButton() {
    return [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Databases.NewGame",
    );
  }

  test("New game is enabled for an empty file, opens a fileDraft, and does not write", async () => {
    mocks.readGames.mockResolvedValue([]);
    const empty = { ...sampleFileA, numGames: 0 };
    await renderWithMantine(<FileCard selected={empty} />, root);
    const button = newGameButton();
    expect(button).toBeDefined();
    expect(button!.disabled).toBe(false);
    await act(async () => button!.click());
    expect(getDefaultStore().get(tabsAtom)[0]?.gameOrigin).toEqual({
      kind: "fileDraft",
      file: empty,
    });
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith({ to: "/" });
    expect(mocks.writeGame).not.toHaveBeenCalled();
  });

  test.each([
    { type: "repertoire" as const, variant: "_chapter" },
    { type: "game" as const, variant: "" },
  ])("a $type file names its games with the catalogue variant '$variant'", async (file) => {
    mocks.readGames.mockResolvedValue([stampedGame("Preview")]);
    const selected = { ...sampleFileA, metadata: { ...sampleFileA.metadata, type: file.type } };
    await renderWithMantine(<FileCard selected={selected} />, root);
    const labels = [...container.querySelectorAll("button")].map((button) => button.textContent);
    expect(labels).toContain(`Common.OpenGame${file.variant}`);
    expect(labels).toContain(`Databases.NewGame${file.variant}`);
    const newGame = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === `Databases.NewGame${file.variant}`,
    );
    await act(async () => newGame!.click());
    expect(getDefaultStore().get(tabsAtom)[0]?.name).toBe(`Databases.NewGame${file.variant}`);
  });

  test("New game reports a creation failure without navigation or a write", async () => {
    mocks.readGames.mockResolvedValue([stampedGame("Preview")]);
    const tabs = await import("@/utils/tabs");
    const createTab = vi.spyOn(tabs, "createTab").mockRejectedValueOnce(new Error("quota"));
    await renderWithMantine(<FileCard selected={sampleFileA} />, root);
    await act(async () => newGameButton()!.click());
    expect(mocks.notifyUnlessCancelled).toHaveBeenCalledWith("Common.Error", expect.any(Error));
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.writeGame).not.toHaveBeenCalled();
    expect(getDefaultStore().get(tabsAtom)).toEqual([]);
    createTab.mockRestore();
  });

  test("a linked collection puts its own actions in the place of New game", async () => {
    mocks.readGames.mockResolvedValue([stampedGame("Preview")]);
    await renderWithMantine(
      <FileCard selected={sampleFileA} actions={() => <button type="button">Own action</button>} />,
      root,
    );
    expect(newGameButton()).toBeUndefined();
    expect(container.textContent).toContain("Own action");
  });

  describe("a repertoire's named positions", () => {
    const repertoireFile: FileMetadata = {
      ...sampleFileA,
      numGames: 1,
      metadata: { type: "repertoire", tags: [] },
    };
    /** The merged tree of the file's games, with `names` at their paths. */
    function documentOf(lines: string[][], names: [number[], string][]) {
      const store = createTreeStore();
      for (const line of lines) {
        store.getState().goToStart();
        expect(store.getState().makeMoves({ payload: line }).success).toBe(true);
      }
      for (const [path, name] of names) store.getState().setPositionName(path, name);
      return { status: "ready", revision: "r1", games: [], tree: store.getState() };
    }

    beforeEach(() => {
      mocks.currentRepertoireDocument.mockReset().mockResolvedValue(documentOf([], []));
    });

    test("lists the named positions of its tree with line counts above its games, and opens the tree tab at one", async () => {
      mocks.readGames.mockResolvedValue([stampedGame('[Event "Preview"]\n\n*')]);
      mocks.currentRepertoireDocument.mockResolvedValue(
        documentOf(
          [
            ["e4", "e5", "Nf3"],
            ["e4", "e5", "Nc3"],
            ["e4", "c5"],
          ],
          [
            [[0], "King pawn"],
            [[0, 0], "Open"],
          ],
        ),
      );
      const openFile = vi.spyOn(openFileModule, "openFile").mockResolvedValue("tree-tab");
      // Three games: every repertoire lists its tree's names, whatever its number of games.
      const threeGames = { ...repertoireFile, numGames: 3 };
      await renderWithMantine(<FileCard selected={threeGames} />, root);
      await vi.waitFor(() =>
        expect(container.querySelectorAll("[data-named-position]")).toHaveLength(2),
      );
      // The game list stays, below the names.
      const selector = container.querySelector("[data-testid='game-selector']")!;
      expect(
        container.querySelector("[data-named-position]")!.compareDocumentPosition(selector) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      const entries = Array.from(container.querySelectorAll<HTMLElement>("[data-named-position]"));
      expect(entries.map((entry) => [entry.dataset.namedPosition, entry.dataset.lines])).toEqual([
        ["King pawn", "3"],
        ["Open", "2"],
      ]);
      expect(entries[1].style.paddingInlineStart).toContain("1 *");

      await act(async () => entries[1].querySelector("button")!.click());
      expect(openFile).toHaveBeenCalledExactlyOnceWith(threeGames, expect.any(Function), {
        landing: { path: [0, 0], boardState: expect.any(String) },
      });
      expect(mocks.navigate).toHaveBeenCalledWith({ to: "/" });
    });

    test("equal names show the moves that tell them apart, a name listed once shows none", async () => {
      getDefaultStore().set(moveNotationTypeAtom, "english");
      mocks.readGames.mockResolvedValue([stampedGame('[Event "Preview"]\n\n*')]);
      // 1. e4 c5 [Sicilian] 2. Nf3 Nf6 [Accepted] (2... d6 [Accepted]) (2. d4 Nf6 [Accepted]),
      // 1. d4 [Accepted]: two of them sit on 2... Nf6.
      mocks.currentRepertoireDocument.mockResolvedValue(
        documentOf(
          [
            ["e4", "c5", "Nf3", "Nf6"],
            ["e4", "c5", "Nf3", "d6"],
            ["e4", "c5", "d4", "Nf6"],
            ["d4"],
          ],
          [
            [[0, 0], "Sicilian"],
            [[0, 0, 0, 0], "Accepted"],
            [[0, 0, 0, 1], "Accepted"],
            [[0, 0, 1, 0], "Accepted"],
            [[1], "Accepted"],
          ],
        ),
      );
      await renderWithMantine(<FileCard selected={repertoireFile} />, root);
      await vi.waitFor(() =>
        expect(container.querySelectorAll("[data-named-position]")).toHaveLength(5),
      );
      const entries = Array.from(container.querySelectorAll<HTMLElement>("[data-named-position]"));
      expect(entries.map((entry) => [entry.dataset.namedPosition, entry.dataset.moves])).toEqual([
        ["Sicilian", undefined],
        ["Accepted", "2.\u00a0Nf3 Nf6"],
        ["Accepted", "2...\u00a0d6"],
        ["Accepted", "2.\u00a0d4 Nf6"],
        ["Accepted", "1.\u00a0d4"],
      ]);
    });

    test("a tree without names, or a file whose document cannot be read, shows only its games", async () => {
      mocks.readGames.mockResolvedValue([stampedGame('[Event "Preview"]\n\n*')]);
      mocks.currentRepertoireDocument.mockResolvedValue(documentOf([["e4", "e5"]], []));
      await renderWithMantine(<FileCard selected={repertoireFile} />, root);
      await vi.waitFor(() => expect(mocks.currentRepertoireDocument).toHaveBeenCalled());
      expect(container.querySelector("[data-named-positions]")).toBeNull();
      expect(container.querySelector("[data-testid='game-selector']")).not.toBeNull();

      mocks.currentRepertoireDocument.mockRejectedValue(new Error("unreadable"));
      const other: FileMetadata = {
        ...repertoireFile,
        handle: { id: { id: "token-c" }, kind: "fileWorkspace" },
      };
      await renderWithMantine(<FileCard selected={other} />, root);
      await vi.waitFor(() => expect(mocks.currentRepertoireDocument).toHaveBeenCalledTimes(2));
      expect(container.querySelector("[data-named-positions]")).toBeNull();
    });

    test("switching files never shows another file's named positions", async () => {
      mocks.readGames.mockResolvedValue([stampedGame('[Event "Preview"]\n\n*')]);
      const named = documentOf([["e4"]], [[[0], "King pawn"]]);
      mocks.currentRepertoireDocument.mockResolvedValueOnce(named);
      await renderWithMantine(<FileCard selected={repertoireFile} />, root);
      await vi.waitFor(() =>
        expect(container.querySelectorAll("[data-named-position]")).toHaveLength(1),
      );
      await renderWithMantine(<FileCard selected={sampleFileB} />, root);
      expect(container.querySelector("[data-named-positions]")).toBeNull();

      // A slow answer for the first file lands after another repertoire is shown: ignored.
      let answer!: (document: typeof named) => void;
      mocks.currentRepertoireDocument.mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
      await renderWithMantine(<FileCard selected={repertoireFile} />, root);
      const otherRepertoire: FileMetadata = {
        ...repertoireFile,
        handle: { id: { id: "token-c" }, kind: "fileWorkspace" },
        name: "chapters",
      };
      mocks.currentRepertoireDocument.mockResolvedValueOnce(documentOf([], []));
      await renderWithMantine(<FileCard selected={otherRepertoire} />, root);
      await act(async () => answer(named));
      expect(container.querySelector("[data-named-positions]")).toBeNull();
      expect(container.querySelector("[data-testid='game-selector']")).not.toBeNull();
    });

    test("a game file is never asked", async () => {
      mocks.readGames.mockResolvedValue([stampedGame('[Event "Preview"]\n\n*')]);
      await renderWithMantine(<FileCard selected={{ ...sampleFileA, numGames: 1 }} />, root);
      expect(mocks.currentRepertoireDocument).not.toHaveBeenCalled();
    });
  });
});
