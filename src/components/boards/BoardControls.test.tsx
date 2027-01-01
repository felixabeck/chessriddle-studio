import { WorkspaceTabScope } from "@/state/tabScope";
import { MantineProvider } from "@mantine/core";
import domtoimage from "dom-to-image";
import { act, type SVGProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Provider as JotaiProvider, createStore as createJotaiStore } from "jotai";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { FileMetadata } from "@/components/files/file";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import {
  activeTabAtom,
  boardTurnedFamily,
  currentTabAtom,
  pendingGameStartFamily,
  enginesAtom,
  gameInputColorAtom,
  playFromHereColorFamily,
  gameStateFamily,
  tabsAtom,
} from "@/state/atoms";
import { defaultBoardArrangement } from "@/state/boardArrangement";
import { keyMapAtom } from "@/state/keybinds";
import { defaultKindLayouts } from "@/state/layoutPresets";
import { BOARD_LAYOUTS_VERSION, boardLayoutsAtom } from "@/state/layoutStorage";
import {
  closeTreeStore,
  createTreeStore,
  getCachedTreeStore,
  type TreeStore,
} from "@/state/store/tree";
import type { Tab } from "@/state/workspaceTypes";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { focusedDialogButton, press } from "@/tests/keyboard";
import { formatKeymap } from "@/utils/formatKeymap";
import BoardControls from "./BoardControls";

installResizeObserverStub();

const mocks = vi.hoisted(() => ({
  persistError: vi.fn(),
  saveBoardSnapshot: vi.fn(),
  notifyUnlessCancelled: vi.fn(),
  newAnalysis: vi.fn(),
  pasteGame: vi.fn(),
  writeText: vi.fn(),
}));

vi.mock("@/components/tabs/TabCommands", () => ({
  useTabCommands: () => ({ newAnalysis: mocks.newAnalysis, pasteGame: mocks.pasteGame }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("lucide-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lucide-react")>()),
  Undo2: () => null,
  Bookmark: () => <svg data-icon="Bookmark" />,
  BookmarkPlus: () => null,
  Camera: () => null,
  Check: (props: SVGProps<SVGSVGElement>) => <svg data-icon="Check" {...props} />,
  Save: () => null,
  Database: () => null,
  Ellipsis: () => null,
  LayoutGrid: () => null,
  LayoutTemplate: () => <svg data-icon="LayoutTemplate" />,
  Pencil: () => null,
  PencilOff: () => null,
  ArrowUpDown: () => null,
  Target: () => null,
  ScanSearch: () => null,
  SquarePlus: () => null,
}));

vi.mock("@/components/common/IconAction", () => ({
  default: ({
    label,
    onClick,
    pending,
    disabled,
    ...props
  }: {
    label: string;
    onClick?: () => void;
    pending?: boolean;
    disabled?: boolean;
  } & Record<string, unknown>) => (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      data-pending={pending ? "true" : "false"}
      {...props}
    >
      {label}
    </button>
  ),
}));

vi.mock("@/components/files/notifyError", () => ({
  notifyListenerError: mocks.persistError,
  notifyUnlessCancelled: mocks.notifyUnlessCancelled,
}));

vi.mock("@/utils/sound", () => ({ playSound: vi.fn() }));

vi.mock("@/platform/native", () => ({
  platform: () => "linux",
  error: vi.fn(),
  warn: vi.fn(),
  info: vi.fn(),
  debug: vi.fn(),
  trace: vi.fn(),
}));

vi.mock("@/platform/tauri", async () => {
  const actual = await vi.importActual<typeof import("@/platform/tauri")>("@/platform/tauri");
  return {
    ...actual,
    tauri: { ...actual.tauri, saveBoardSnapshot: mocks.saveBoardSnapshot },
  };
});

vi.mock("dom-to-image", () => ({
  default: { toBlob: vi.fn() },
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

describe("BoardControls", () => {
  const tabId = "22222222-2222-4222-8222-222222222222";
  const tab: Tab = {
    name: "Analysis",
    value: tabId,
    type: "analysis",
    gameOrigin: { kind: "none" },
  };

  let container: HTMLDivElement;
  let root: Root;
  let jotaiStore: ReturnType<typeof createJotaiStore>;
  let treeStore: TreeStore;
  let boardRef: React.RefObject<HTMLDivElement | null>;

  beforeEach(async () => {
    installMatchMediaStub();
    sessionStorage.clear();
    localStorage.clear();
    mocks.persistError.mockReset();
    mocks.saveBoardSnapshot.mockReset();
    mocks.notifyUnlessCancelled.mockReset();
    mocks.newAnalysis.mockReset();
    mocks.pasteGame.mockReset();
    mocks.writeText.mockReset().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: mocks.writeText },
    });
    vi.mocked(domtoimage.toBlob).mockReset();

    jotaiStore = createJotaiStore();
    jotaiStore.set(tabsAtom, [tab], tabId);
    jotaiStore.set(activeTabAtom, tabId);
    jotaiStore.set(gameStateFamily(tabId), "playing");
    treeStore = createTreeStore(tabId);

    container = document.createElement("div");
    document.body.append(container);
    boardRef = { current: container };
    root = createRoot(container);
    await renderControls({});
  });

  afterEach(async () => {
    const openTabs = jotaiStore.get(tabsAtom);
    await act(async () => root.unmount());
    container.remove();
    closeTreeStore(tabId);
    for (const open of openTabs) closeTreeStore(open.value);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function refuseWorkspaceWrites() {
    const originalSetItem = Storage.prototype.setItem;
    return vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key, value) {
        if (key === "workspace") throw new DOMException("quota", "QuotaExceededError");
        return originalSetItem.call(this, key, value);
      });
  }

  async function renderControls(props: Partial<React.ComponentProps<typeof BoardControls>>) {
    await act(async () => {
      root.render(
        <MantineProvider>
          <JotaiProvider store={jotaiStore}>
            <TreeStateContext.Provider value={treeStore}>
              <WorkspaceTabScope tabId={tabId}>
                <BoardControls
                  boardRef={boardRef}
                  editingMode={false}
                  toggleEditingMode={vi.fn()}
                  dirty={false}
                  {...props}
                />
              </WorkspaceTabScope>
            </TreeStateContext.Provider>
          </JotaiProvider>
        </MantineProvider>,
      );
    });
  }

  const actionButton = (label: string) =>
    container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
  const takeBackButton = () => actionButton("Board.Action.TakeBack");
  const moreButton = () => actionButton("Board.Action.More");
  const menuItems = () => [
    ...document.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemcheckbox"]'),
  ];
  const menuItem = (label: string) =>
    menuItems().find((item) => item.textContent?.includes(label)) ?? null;

  async function openMoreMenu() {
    await act(async () => moreButton()!.click());
    await vi.waitFor(() => expect(menuItems().length).toBeGreaterThan(0));
  }

  async function triggerSnapshotFromMenu() {
    await openMoreMenu();
    await act(async () => menuItem("Board.Action.TakeSnapshot")!.click());
  }

  test("analysis screen shows Play from here, Flip board, and More menu without Undo/Redo/Clear drawings", async () => {
    await renderControls({ saveFile: vi.fn(), saveTo: vi.fn() });

    expect(actionButton("Board.Action.PlayFromHere")).not.toBeNull();
    expect(actionButton("Board.Action.FlipBoard")).not.toBeNull();
    expect(moreButton()).not.toBeNull();
    expect(actionButton("Board.Action.SavePGN")).toBeNull();
    expect(actionButton("Board.Action.Undo")).toBeNull();
    expect(actionButton("Board.Action.Redo")).toBeNull();
    expect(actionButton("Board.Action.ClearDrawings")).toBeNull();

    await openMoreMenu();
    expect(menuItems().map((el) => el.textContent)).toEqual([
      expect.stringContaining("Board.Action.NewAnalysis"),
      expect.stringContaining("Board.Action.CopyPgn"),
      expect.stringContaining("Board.Action.PasteGame"),
      expect.stringContaining("Board.Database.Save"),
      expect.stringContaining("Board.Action.TakeSnapshot"),
      expect.stringContaining("Board.Action.EditPosition"),
    ]);
    // Only the toggle is a checkbox item, and it reports its state.
    expect(
      menuItems()
        .filter((item) => item.getAttribute("role") === "menuitemcheckbox")
        .map((item) => [item.textContent, item.getAttribute("aria-checked")]),
    ).toEqual([[expect.stringContaining("Board.Action.EditPosition"), "false"]]);
  });

  test("Print… sits after Save a copy on analysis boards, with its shortcut, and opens Print", async () => {
    const onPrint = vi.fn();
    await renderControls({ saveFile: vi.fn(), saveTo: vi.fn(), onPrint });
    await openMoreMenu();
    const labels = menuItems().map((el) => el.textContent ?? "");
    const print = labels.findIndex((label) => label.includes("Print.MenuItem"));
    expect(print).toBe(labels.findIndex((label) => label.includes("Board.Database.Save")) + 1);
    const item = menuItem("Print.MenuItem")!;
    expect(item.textContent?.toLowerCase()).toContain("ctrl+p");
    await act(async () => item.click());
    expect(onPrint).toHaveBeenCalledOnce();
  });

  test("New analysis in the More menu shows its shortcut and starts a new analysis", async () => {
    await openMoreMenu();
    const item = menuItem("Board.Action.NewAnalysis")!;
    expect(item.textContent?.toLowerCase()).toContain("ctrl+n");

    await act(async () => item.click());

    expect(mocks.newAnalysis).toHaveBeenCalledOnce();
  });

  test("Copy PGN in the More menu shows its shortcut and copies the game", async () => {
    await openMoreMenu();
    const item = menuItem("Board.Action.CopyPgn")!;
    expect(item.textContent?.toLowerCase()).toContain("ctrl+k");

    await act(async () => item.click());

    await vi.waitFor(() => expect(mocks.writeText).toHaveBeenCalledOnce());
    expect(mocks.writeText.mock.calls[0]?.[0]).toContain("[Event");
  });

  test("Paste PGN or FEN in the More menu shows its shortcut and pastes", async () => {
    await openMoreMenu();
    const item = menuItem("Board.Action.PasteGame")!;
    expect(item.textContent?.toLowerCase()).toContain("ctrl+v");

    await act(async () => item.click());

    expect(mocks.pasteGame).toHaveBeenCalledOnce();
  });

  test.each([
    ["running", "playing", false, true],
    ["starting", "settingUp", true, true],
    ["not started", "settingUp", false, false],
    ["over", "gameOver", false, false],
  ] as const)(
    "on a play board whose game is %s, Copy PGN stays and Paste is disabled only during a game",
    async (_label, state, pendingStart, blocked) => {
      await act(async () => {
        jotaiStore.set(tabsAtom, [{ ...tab, type: "play" }], tabId);
        jotaiStore.set(gameStateFamily(tabId), state);
        jotaiStore.set(
          pendingGameStartFamily(tabId),
          pendingStart ? new Promise<void>(() => {}) : null,
        );
      });
      await renderControls({ disableVariations: true, allowEditing: false });

      await openMoreMenu();
      expect(menuItem("Board.Action.CopyPgn")).not.toBeNull();
      const paste = menuItem("Board.Action.PasteGame")!;
      expect(paste.hasAttribute("data-disabled") || paste.hasAttribute("disabled")).toBe(blocked);

      press("v", { ctrlKey: true });
      expect(mocks.pasteGame).toHaveBeenCalledTimes(blocked ? 0 : 1);
    },
  );

  test("Copy and Paste shortcuts fire once per press, never when held, and never in a text field", async () => {
    press("k", { ctrlKey: true });
    await vi.waitFor(() => expect(mocks.writeText).toHaveBeenCalledOnce());
    press("v", { ctrlKey: true });
    expect(mocks.pasteGame).toHaveBeenCalledOnce();

    act(() => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "v",
          code: "KeyV",
          ctrlKey: true,
          repeat: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(mocks.pasteGame).toHaveBeenCalledOnce();

    for (const field of [
      document.createElement("input"),
      document.createElement("textarea"),
      Object.assign(document.createElement("div"), { contentEditable: "true" }),
      Object.assign(document.createElement("div"), { role: "combobox" }),
    ]) {
      if (field.getAttribute("role") === null && field instanceof HTMLDivElement) {
        field.setAttribute("role", "textbox");
      }
      field.tabIndex = 0;
      container.append(field);
      act(() => field.focus());
      press("k", { ctrlKey: true, target: field });
      press("v", { ctrlKey: true, target: field });
      field.remove();
    }
    expect(mocks.writeText).toHaveBeenCalledOnce();
    expect(mocks.pasteGame).toHaveBeenCalledOnce();

    const { dialog, button } = focusedDialogButton(container);
    press("v", { ctrlKey: true, target: button });
    expect(mocks.pasteGame).toHaveBeenCalledOnce();
    dialog.remove();
  });

  test("game screen shows Take back (when allowed), Analyze game, Flip board, and More menu", async () => {
    await act(async () => {
      jotaiStore.set(tabsAtom, [{ ...tab, type: "play" }], tabId);
    });
    await renderControls({
      canTakeBack: true,
      onTakeBack: vi.fn(),
      disableVariations: true,
      allowEditing: false,
      // Offered by the caller, still never shown on a game board.
      onPrint: vi.fn(),
    });

    expect(takeBackButton()).not.toBeNull();
    expect(actionButton("Board.Action.AnalyzeGame")).not.toBeNull();
    expect(actionButton("Board.Action.FlipBoard")).not.toBeNull();
    expect(actionButton("Board.Action.SavePGN")).toBeNull();
    expect(moreButton()).not.toBeNull();

    await openMoreMenu();
    expect(menuItem("Board.Action.NewAnalysis")).toBeNull();
    expect(menuItem("Board.Database.Save")).toBeNull();
    expect(menuItem("Print.MenuItem")).toBeNull();
    expect(menuItem("Board.Action.TakeSnapshot")).not.toBeNull();
    expect(menuItem("Board.Action.EditPosition")).toBeNull();
  });

  test("game screen More menu offers Edit position only while setting up, and shows its on state", async () => {
    await act(async () => {
      jotaiStore.set(tabsAtom, [{ ...tab, type: "play" }], tabId);
    });
    await renderControls({
      disableVariations: true,
      allowEditing: true,
      editingMode: true,
    });

    await openMoreMenu();
    const editItem = menuItem("Board.Action.EditPosition");
    expect(editItem).not.toBeNull();
    expect(editItem!.getAttribute("aria-checked")).toBe("true");
  });

  test("Save button visibility follows dirty, autoSaveActive, and autoSaveFailed", async () => {
    const saveFile = vi.fn();

    // Clean tree with autoSaveActive off: hidden.
    await renderControls({ dirty: false, saveFile, autoSaveActive: false });
    expect(actionButton("Board.Action.SavePGN")).toBeNull();

    // Dirty tree with autoSaveActive off: visible.
    await renderControls({ dirty: true, saveFile, autoSaveActive: false });
    expect(actionButton("Board.Action.SavePGN")).not.toBeNull();

    // Dirty tree with autoSaveActive on and no failure: hidden.
    await renderControls({ dirty: true, saveFile, autoSaveActive: true, autoSaveFailed: false });
    expect(actionButton("Board.Action.SavePGN")).toBeNull();

    // Dirty tree with autoSaveActive on and autoSaveFailed: visible.
    await renderControls({ dirty: true, saveFile, autoSaveActive: true, autoSaveFailed: true });
    expect(actionButton("Board.Action.SavePGN")).not.toBeNull();

    // Missing saveFile handler: hidden even when dirty and failing.
    await renderControls({ dirty: true, saveFile: undefined, autoSaveFailed: true });
    expect(actionButton("Board.Action.SavePGN")).toBeNull();
  });

  test("quiet autosave indicator shows Saved or Saving in a polite live region, and hides on failure or autosave off", async () => {
    const saveFile = vi.fn();
    const liveStatus = () =>
      container.querySelector<HTMLElement>('[role="status"][aria-live="polite"]');
    // Icon only, in one fixed box for both states, so the buttons beside it never move.
    const expectStatusBox = (status: HTMLElement) => {
      expect(status.style.width).toBe("calc(1.375rem * var(--mantine-scale))");
      expect(status.style.height).toBe("calc(1.375rem * var(--mantine-scale))");
    };

    // Clean + autoSaveActive: non-interactive Saved status, no Save button.
    await renderControls({ dirty: false, saveFile, autoSaveActive: true, autoSaveFailed: false });
    const saved = liveStatus();
    expect(saved).not.toBeNull();
    expect(saved!.textContent).toBe("Board.SaveStatus.Saved");
    expect(saved!.tagName).not.toBe("BUTTON");
    expect(saved!.closest("button")).toBeNull();
    expect(saved!.querySelector("button")).toBeNull();
    expect(actionButton("Board.Action.SavePGN")).toBeNull();
    expect(saved!.querySelector('[data-icon="Check"]')).not.toBeNull();
    expect(saved!.querySelector('[data-icon="Check"]')!.getAttribute("aria-hidden")).toBe("true");
    expect(saved!.querySelector(".mantine-Loader-root")).toBeNull();
    expectStatusBox(saved!);

    // Dirty + autoSaveActive: Saving status in the same polite live region, no Save button.
    await renderControls({ dirty: true, saveFile, autoSaveActive: true, autoSaveFailed: false });
    const saving = liveStatus();
    expect(saving).not.toBeNull();
    expect(saving!.textContent).toBe("Board.SaveStatus.Saving");
    expect(saving!.closest("button")).toBeNull();
    expect(actionButton("Board.Action.SavePGN")).toBeNull();
    expect(saving!.querySelector('[data-icon="Check"]')).toBeNull();
    expect(saving!.querySelector(".mantine-Loader-root")).not.toBeNull();
    expectStatusBox(saving!);

    // autoSaveFailed: no status text; Save button shown when dirty.
    await renderControls({ dirty: true, saveFile, autoSaveActive: true, autoSaveFailed: true });
    expect(liveStatus()).toBeNull();
    expect(container.textContent).not.toContain("Board.SaveStatus.Saved");
    expect(container.textContent).not.toContain("Board.SaveStatus.Saving");
    expect(actionButton("Board.Action.SavePGN")).not.toBeNull();

    await renderControls({ dirty: false, saveFile, autoSaveActive: true, autoSaveFailed: true });
    expect(liveStatus()).toBeNull();
    expect(container.textContent).not.toContain("Board.SaveStatus.Saved");
    expect(container.textContent).not.toContain("Board.SaveStatus.Saving");

    // Autosave off: no status text; Save button shown when dirty.
    await renderControls({ dirty: true, saveFile, autoSaveActive: false, autoSaveFailed: false });
    expect(liveStatus()).toBeNull();
    expect(container.textContent).not.toContain("Board.SaveStatus.Saved");
    expect(container.textContent).not.toContain("Board.SaveStatus.Saving");
    expect(actionButton("Board.Action.SavePGN")).not.toBeNull();

    await renderControls({ dirty: false, saveFile, autoSaveActive: false, autoSaveFailed: false });
    expect(liveStatus()).toBeNull();
    expect(container.textContent).not.toContain("Board.SaveStatus.Saved");
    expect(container.textContent).not.toContain("Board.SaveStatus.Saving");
    expect(actionButton("Board.Action.SavePGN")).toBeNull();
  });

  test("toolbar and menu clicks flip orientation with root.fen, save, save to database, toggle edit position, and take snapshot", async () => {
    const saveFile = vi.fn();
    const saveTo = vi.fn();
    const toggleEditingMode = vi.fn();
    const snapshotTarget = document.createElement("div");
    snapshotTarget.className = "cg-wrap";
    container.append(snapshotTarget);
    vi.mocked(domtoimage.toBlob).mockResolvedValueOnce({
      arrayBuffer: async () => new Uint8Array([9, 8]).buffer,
    } as Blob);
    mocks.saveBoardSnapshot.mockResolvedValueOnce(null);

    await act(async () => {
      treeStore.getState().setHeaders({
        ...treeStore.getState().headers,
        orientation: "white",
      });
    });
    const setHeadersSpy = vi.spyOn(treeStore.getState(), "setHeaders");

    await renderControls({
      dirty: true,
      saveFile,
      saveTo,
      toggleEditingMode,
    });

    await act(async () => actionButton("Board.Action.FlipBoard")!.click());
    expect(setHeadersSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        orientation: "black",
        fen: treeStore.getState().root.fen,
      }),
    );

    await act(async () => actionButton("Board.Action.SavePGN")!.click());
    expect(saveFile).toHaveBeenCalledOnce();

    await openMoreMenu();
    await act(async () => menuItem("Board.Database.Save")!.click());
    expect(saveTo).toHaveBeenCalledOnce();

    await openMoreMenu();
    await act(async () => menuItem("Board.Action.EditPosition")!.click());
    expect(toggleEditingMode).toHaveBeenCalledOnce();

    await triggerSnapshotFromMenu();
    expect(domtoimage.toBlob).toHaveBeenCalledWith(snapshotTarget);
    expect(mocks.saveBoardSnapshot).toHaveBeenCalledWith([9, 8]);
  });

  test("actions container and menu trigger carry data-no-drag", () => {
    const trigger = moreButton()!;
    expect(trigger.getAttribute("data-no-drag")).toBe("true");
    expect(trigger.closest('[data-no-drag="true"]')).not.toBeNull();
  });

  test("a game that can take back renders the control and runs the takeback on click", async () => {
    const onTakeBack = vi.fn();
    await renderControls({ canTakeBack: true, onTakeBack, takeBackPending: false });

    expect(takeBackButton()).not.toBeNull();
    expect(takeBackButton()!.dataset.pending).toBe("false");
    await act(async () => takeBackButton()!.click());

    expect(onTakeBack).toHaveBeenCalledOnce();
  });

  test("a pending takeback reaches the control", async () => {
    await renderControls({ canTakeBack: true, onTakeBack: vi.fn(), takeBackPending: true });

    expect(takeBackButton()!.dataset.pending).toBe("true");
  });

  test.each([
    { canTakeBack: false, onTakeBack: vi.fn() },
    { canTakeBack: true, onTakeBack: undefined },
    {},
  ])("without both a takeback permission and handler there is no control (%o)", async (props) => {
    await renderControls(props);

    expect(takeBackButton()).toBeNull();
  });

  test("snapshots the owned board when an unrelated board appears first", async () => {
    const unrelatedBoard = document.createElement("div");
    unrelatedBoard.className = "cg-wrap";
    document.body.insertBefore(unrelatedBoard, container);
    const snapshotTarget = document.createElement("div");
    snapshotTarget.className = "cg-wrap";
    container.append(snapshotTarget);

    try {
      await triggerSnapshotFromMenu();

      expect(domtoimage.toBlob).toHaveBeenCalledOnce();
      expect(vi.mocked(domtoimage.toBlob).mock.calls[0][0]).toBe(snapshotTarget);
    } finally {
      unrelatedBoard.remove();
    }
  });

  test("ignores a second snapshot trigger while an export is in flight, and allows one after it settles", async () => {
    const snapshotTarget = document.createElement("div");
    snapshotTarget.className = "cg-wrap";
    container.append(snapshotTarget);
    const blobDeferred = Promise.withResolvers<Blob>();
    vi.mocked(domtoimage.toBlob).mockReturnValueOnce(blobDeferred.promise);

    // First trigger via shortcut starts export.
    press("s", { ctrlKey: true, shiftKey: true });
    expect(domtoimage.toBlob).toHaveBeenCalledTimes(1);

    // Second trigger while in flight is ignored.
    press("s", { ctrlKey: true, shiftKey: true });
    expect(domtoimage.toBlob).toHaveBeenCalledTimes(1);

    // Resolve export and save dialog.
    const saveDeferred = Promise.withResolvers<null>();
    mocks.saveBoardSnapshot.mockReturnValueOnce(saveDeferred.promise);
    await act(async () => {
      blobDeferred.resolve({
        arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
      } as Blob);
    });
    // Still in flight while saveBoardSnapshot is pending.
    press("s", { ctrlKey: true, shiftKey: true });
    expect(domtoimage.toBlob).toHaveBeenCalledTimes(1);

    await act(async () => {
      saveDeferred.resolve(null);
    });

    // After completion, a new trigger runs normally.
    vi.mocked(domtoimage.toBlob).mockResolvedValueOnce({
      arrayBuffer: async () => new Uint8Array([4, 5]).buffer,
    } as Blob);
    mocks.saveBoardSnapshot.mockResolvedValueOnce(null);
    await act(async () => {
      press("s", { ctrlKey: true, shiftKey: true });
    });
    expect(domtoimage.toBlob).toHaveBeenCalledTimes(2);
  });

  test("does not snapshot when the owning board ref is null", async () => {
    const unrelatedBoard = document.createElement("div");
    unrelatedBoard.className = "cg-wrap";
    container.append(unrelatedBoard);
    boardRef.current = null;

    await triggerSnapshotFromMenu();

    expect(domtoimage.toBlob).not.toHaveBeenCalled();
    expect(mocks.saveBoardSnapshot).not.toHaveBeenCalled();
  });

  test("surfaces snapshot save failures without an unhandled rejection", async () => {
    const failure = new Error("snapshot save failed");
    const snapshotTarget = document.createElement("div");
    snapshotTarget.className = "cg-wrap";
    container.append(snapshotTarget);
    vi.mocked(domtoimage.toBlob).mockResolvedValue({
      arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
    } as Blob);
    mocks.saveBoardSnapshot.mockRejectedValue(failure);

    await triggerSnapshotFromMenu();

    expect(domtoimage.toBlob).toHaveBeenCalledWith(snapshotTarget);
    expect(mocks.saveBoardSnapshot).toHaveBeenCalledWith([1, 2, 3]);
    expect(mocks.notifyUnlessCancelled).toHaveBeenCalledWith("Common.Error", failure);
  });

  test("surfaces snapshot rendering failures without an unhandled rejection", async () => {
    const failure = new Error("snapshot rendering failed");
    const snapshotTarget = document.createElement("div");
    snapshotTarget.className = "cg-wrap";
    container.append(snapshotTarget);
    vi.mocked(domtoimage.toBlob).mockRejectedValue(failure);

    await triggerSnapshotFromMenu();

    expect(domtoimage.toBlob).toHaveBeenCalledWith(snapshotTarget);
    expect(mocks.saveBoardSnapshot).not.toHaveBeenCalled();
    expect(mocks.notifyUnlessCancelled).toHaveBeenCalledWith("Common.Error", failure);
  });

  test("surfaces snapshot conversion failures without an unhandled rejection", async () => {
    const failure = new Error("snapshot conversion failed");
    const snapshotTarget = document.createElement("div");
    snapshotTarget.className = "cg-wrap";
    container.append(snapshotTarget);
    const arrayBuffer = vi.fn().mockRejectedValue(failure);
    vi.mocked(domtoimage.toBlob).mockResolvedValue({ arrayBuffer } as unknown as Blob);

    await triggerSnapshotFromMenu();

    expect(domtoimage.toBlob).toHaveBeenCalledWith(snapshotTarget);
    expect(arrayBuffer).toHaveBeenCalled();
    expect(mocks.saveBoardSnapshot).not.toHaveBeenCalled();
    expect(mocks.notifyUnlessCancelled).toHaveBeenCalledWith("Common.Error", failure);
  });

  test("new shortcuts invoke their actions, respect game-screen setup gating, and leave inputs and dialogs their keys", async () => {
    const toggleEditingMode = vi.fn();
    const saveTo = vi.fn();
    const snapshotTarget = document.createElement("div");
    snapshotTarget.className = "cg-wrap";
    container.append(snapshotTarget);
    vi.mocked(domtoimage.toBlob).mockResolvedValue({
      arrayBuffer: async () => new Uint8Array([1]).buffer,
    } as Blob);
    mocks.saveBoardSnapshot.mockResolvedValue(null);

    await renderControls({ toggleEditingMode, saveTo });

    press("e");
    expect(toggleEditingMode).toHaveBeenCalledTimes(1);

    press("d", { ctrlKey: true, shiftKey: true });
    expect(saveTo).toHaveBeenCalledTimes(1);

    await act(async () => {
      press("s", { ctrlKey: true, shiftKey: true });
    });
    expect(domtoimage.toBlob).toHaveBeenCalledTimes(1);

    // A focused input keeps the plain key and Take snapshot, but Save a copy cannot be typing.
    const input = document.createElement("input");
    container.append(input);
    act(() => input.focus());
    press("e", { target: input });
    press("d", { ctrlKey: true, shiftKey: true, target: input });
    press("s", { ctrlKey: true, shiftKey: true, target: input });
    expect(toggleEditingMode).toHaveBeenCalledTimes(1);
    expect(saveTo).toHaveBeenCalledTimes(2);
    expect(domtoimage.toBlob).toHaveBeenCalledTimes(1);

    // Focused blocking dialog ignores all three shortcuts.
    const { dialog, button } = focusedDialogButton(container);
    press("e", { target: button });
    press("d", { ctrlKey: true, shiftKey: true, target: button });
    press("s", { ctrlKey: true, shiftKey: true, target: button });
    expect(toggleEditingMode).toHaveBeenCalledTimes(1);
    expect(saveTo).toHaveBeenCalledTimes(2);
    expect(domtoimage.toBlob).toHaveBeenCalledTimes(1);
    dialog.remove();
    input.remove();

    // On the game screen outside setup, Edit position and Save to database do nothing; Snapshot still works.
    await renderControls({
      toggleEditingMode,
      saveTo: undefined,
      disableVariations: true,
      allowEditing: false,
    });
    press("e");
    press("d", { ctrlKey: true, shiftKey: true });
    expect(toggleEditingMode).toHaveBeenCalledTimes(1);
    expect(saveTo).toHaveBeenCalledTimes(2);
    await act(async () => {
      press("s", { ctrlKey: true, shiftKey: true });
    });
    expect(domtoimage.toBlob).toHaveBeenCalledTimes(2);

    // On the game screen during setup, Edit position works again.
    await renderControls({
      toggleEditingMode,
      saveTo: undefined,
      disableVariations: true,
      allowEditing: true,
    });
    press("e");
    expect(toggleEditingMode).toHaveBeenCalledTimes(2);
  });

  test("opens a play tab only after the new-tab workspace write is durable", async () => {
    const durableWorkspace = sessionStorage.getItem("workspace");
    const storageFailure = refuseWorkspaceWrites();

    await act(async () => {
      actionButton("Board.Action.PlayFromHere")!.click();
    });

    expect(jotaiStore.get(tabsAtom)).toEqual([tab]);
    expect(jotaiStore.get(currentTabAtom)?.type).toBe("analysis");
    expect(jotaiStore.get(gameStateFamily(tabId))).toBe("playing");
    expect(sessionStorage.getItem("workspace")).toBe(durableWorkspace);

    storageFailure.mockRestore();
    await act(async () => {
      actionButton("Board.Action.PlayFromHere")!.click();
    });

    const tabs = jotaiStore.get(tabsAtom);
    expect(tabs.find((open) => open.value === tabId)?.type).toBe("analysis");
    const playTab = tabs.find((open) => open.type === "play");
    expect(playTab).toMatchObject({
      name: "Home.NewGame",
      type: "play",
      gameOrigin: { kind: "none" },
    });
    expect(jotaiStore.get(gameStateFamily(tabId))).toBe("playing");
    expect(jotaiStore.get(gameStateFamily(playTab!.value))).toBe("settingUp");
  });

  test("Play from here seeds a new play tab from the current line and leaves analysis intact", async () => {
    await act(async () => {
      jotaiStore.set(gameInputColorAtom, "random");
      treeStore.getState().makeMoves({ payload: ["e4", "e5", "Nf3"] });
      treeStore.getState().goToMove([0]);
      treeStore.getState().makeMove({ payload: "c5" });
      treeStore.getState().setComment("sicilian");
      treeStore.getState().setHeaders({
        ...treeStore.getState().headers,
        fen: treeStore.getState().root.fen,
        orientation: "black",
      });
    });
    const analysisRoot = treeStore.getState().root;

    await act(async () => {
      actionButton("Board.Action.PlayFromHere")!.click();
    });

    const tabs = jotaiStore.get(tabsAtom);
    expect(tabs.find((open) => open.value === tabId)?.type).toBe("analysis");
    expect(treeStore.getState().root).toBe(analysisRoot);
    expect(analysisRoot.children.map((node) => node.san)).toEqual(["e4"]);
    expect(analysisRoot.children[0].children.map((node) => node.san)).toEqual(["e5", "c5"]);
    expect(analysisRoot.children[0].children[1].comment).toBe("sicilian");
    expect(analysisRoot.children[0].children[0].children.map((node) => node.san)).toEqual(["Nf3"]);

    const playTab = tabs.find((open) => open.type === "play");
    expect(playTab).toMatchObject({
      name: "Home.NewGame",
      type: "play",
      gameOrigin: { kind: "none" },
    });
    const playStore = getCachedTreeStore(playTab!.value) ?? createTreeStore(playTab!.value);
    const playState = playStore.getState();
    expect(playState.headers.orientation).toBe("black");
    expect(playState.position).toEqual([0, 0]);
    expect(playState.root.children.map((node) => node.san)).toEqual(["e4"]);
    expect(playState.root.children[0].children.map((node) => node.san)).toEqual(["c5"]);
    expect(playState.root.children[0].children[0].comment).toBe("");
    expect(playState.root.children[0].children[0].children).toEqual([]);
    expect(jotaiStore.get(activeTabAtom)).toBe(playTab!.value);
    expect(jotaiStore.get(playFromHereColorFamily(playTab!.value))).toEqual({
      chosen: null,
      player1TakesSideToMove: null,
    });
    expect(jotaiStore.get(gameInputColorAtom)).toBe("random");
  });

  test("Play from here on a move played beside a repertoire in Read seeds the line the board shows (row 75)", async () => {
    await act(async () => {
      treeStore.getState().makeMoves({ payload: ["e4", "e5"] });
      treeStore.getState().save();
      treeStore.getState().setEditMode("read");
      // 2. Qh5 is not in the repertoire: played beside it.
      treeStore.getState().makeMove({ payload: "Qh5" });
    });
    expect(treeStore.getState().readLine?.ply).toBe(1);
    await act(async () => {
      actionButton("Board.Action.PlayFromHere")!.click();
    });
    const playTab = jotaiStore.get(tabsAtom).find((open) => open.type === "play");
    const playStore = getCachedTreeStore(playTab!.value) ?? createTreeStore(playTab!.value);
    const playState = playStore.getState();
    expect(playState.position).toEqual([0, 0, 0]);
    expect(playState.currentNode().san).toBe("Qh5");
    // The repertoire is untouched.
    expect(treeStore.getState().root.children[0].children[0].children).toEqual([]);
  });

  test.each(["white", "black", "random"] as const)(
    "Play from here after 1.e4 writes a seed and leaves global colour %s",
    async (prior) => {
      await act(async () => {
        jotaiStore.set(gameInputColorAtom, prior);
        treeStore.getState().makeMove({ payload: "e4" });
      });

      await act(async () => {
        actionButton("Board.Action.PlayFromHere")!.click();
      });

      const playTab = jotaiStore.get(tabsAtom).find((open) => open.type === "play");
      expect(jotaiStore.get(playFromHereColorFamily(playTab!.value))).toEqual({
        chosen: null,
        player1TakesSideToMove: null,
      });
      expect(jotaiStore.get(gameInputColorAtom)).toBe(prior);
    },
  );

  test("Play from here at a black-to-move root FEN writes a seed and leaves global colour", async () => {
    await act(async () => {
      jotaiStore.set(gameInputColorAtom, "white");
      treeStore.getState().setFen("8/8/8/4k3/8/8/4P3/4K3 b - - 0 1");
    });
    expect(treeStore.getState().position).toEqual([]);

    await act(async () => {
      actionButton("Board.Action.PlayFromHere")!.click();
    });

    const playTab = jotaiStore.get(tabsAtom).find((open) => open.type === "play");
    expect(jotaiStore.get(playFromHereColorFamily(playTab!.value))).toEqual({
      chosen: null,
      player1TakesSideToMove: null,
    });
    expect(jotaiStore.get(gameInputColorAtom)).toBe("white");
  });

  test("converts a play tab to analysis in place without opening another tab", async () => {
    await act(async () => {
      jotaiStore.set(tabsAtom, [{ ...tab, type: "play" }], tabId);
    });

    await act(async () => {
      actionButton("Board.Action.AnalyzeGame")!.click();
    });

    expect(jotaiStore.get(tabsAtom)).toEqual([{ ...tab, type: "analysis" }]);
    expect(jotaiStore.get(gameStateFamily(tabId))).toBe("playing");
  });

  test("More menu shows the Layouts section with icons, shortcuts on the first three entries and a check on the layout in use, and omits it on the play board", async () => {
    const onApplyLayout = vi.fn();
    const onSaveLayoutAs = vi.fn();
    const onManageLayouts = vi.fn();
    jotaiStore.set(boardLayoutsAtom, {
      version: BOARD_LAYOUTS_VERSION,
      kinds: defaultKindLayouts(),
      saved: [
        {
          id: "saved-custom",
          name: "My Study",
          arrangement: defaultBoardArrangement(),
          tabsHidden: false,
        },
      ],
    });
    // The engine list is loaded (none installed), so the game tab's untouched live layout matches
    // the Game review preset it starts from.
    jotaiStore.set(enginesAtom, []);
    // A shortcut recorded on a German keyboard: the menu shows its sign, not the US name of the key.
    jotaiStore.set(keyMapAtom, (prev) => ({
      ...prev,
      APPLY_LAYOUT_1: { ...prev.APPLY_LAYOUT_1, keys: "ctrl+slash", label: "-" },
    }));

    await renderControls({
      saveTo: vi.fn(),
      onApplyLayout,
      onSaveLayoutAs,
      onManageLayouts,
    });
    await openMoreMenu();

    expect(document.body.textContent).toContain("Board.Layout.Section");
    const repertoireItem = menuItem("Board.Layout.Preset.Repertoire");
    const gameReviewItem = menuItem("Board.Layout.Preset.GameReview");
    const preparationItem = menuItem("Board.Layout.Preset.Preparation");
    const savedItem = menuItem("My Study");
    const saveAsItem = menuItem("Board.Layout.SaveAs");
    const manageItem = menuItem("Board.Layout.Manage");
    expect(repertoireItem).not.toBeNull();
    expect(gameReviewItem).not.toBeNull();
    expect(preparationItem).not.toBeNull();
    expect(savedItem).not.toBeNull();
    expect(saveAsItem).not.toBeNull();
    expect(manageItem).not.toBeNull();

    // Only the layout in use is marked current and shows the check.
    const layoutItems = [repertoireItem!, gameReviewItem!, preparationItem!, savedItem!];
    expect(layoutItems.map((item) => item.getAttribute("aria-current"))).toEqual([
      null,
      "true",
      null,
      null,
    ]);
    expect(layoutItems.map((item) => item.querySelector('[data-icon="Check"]') !== null)).toEqual([
      false,
      true,
      false,
      false,
    ]);
    // Presets and saved layouts carry their own left icon.
    for (const item of [repertoireItem!, gameReviewItem!, preparationItem!]) {
      expect(item.querySelector('[data-icon="LayoutTemplate"]')).not.toBeNull();
    }
    expect(savedItem!.querySelector('[data-icon="Bookmark"]')).not.toBeNull();
    // The first three entries show their apply shortcut; the fourth has none.
    const keyMap = jotaiStore.get(keyMapAtom);
    expect(repertoireItem!.textContent).toMatch(/Ctrl\+-$/);
    expect(gameReviewItem!.textContent).toContain(formatKeymap(keyMap.APPLY_LAYOUT_2));
    expect(preparationItem!.textContent).toContain(formatKeymap(keyMap.APPLY_LAYOUT_3));
    expect(savedItem!.textContent).toBe("My Study");

    await act(async () => savedItem!.click());
    expect(onApplyLayout).toHaveBeenCalledWith("saved-custom");

    await openMoreMenu();
    await act(async () => menuItem("Board.Layout.SaveAs")!.click());
    expect(onSaveLayoutAs).toHaveBeenCalledOnce();

    await openMoreMenu();
    await act(async () => menuItem("Board.Layout.Manage")!.click());
    expect(onManageLayouts).toHaveBeenCalledOnce();
    // "Show the tabs" appears only while the board passes onShowTabs (its tab strip is hidden).
    await openMoreMenu();
    expect(menuItem("Board.Arrange.ShowTabs")).toBeNull();

    const onShowTabs = vi.fn();
    await renderControls({
      saveTo: vi.fn(),
      onApplyLayout,
      onSaveLayoutAs,
      onManageLayouts,
      onShowTabs,
    });
    await openMoreMenu();
    await act(async () => menuItem("Board.Arrange.ShowTabs")!.click());
    expect(onShowTabs).toHaveBeenCalledOnce();

    // Play board never shows the Layout section.
    await act(async () => {
      jotaiStore.set(tabsAtom, [{ ...tab, type: "play" }], tabId);
    });
    await renderControls({
      disableVariations: true,
      allowEditing: false,
      onApplyLayout,
      onSaveLayoutAs,
      onManageLayouts,
    });
    await openMoreMenu();
    expect(menuItem("Board.Layout.Preset.Repertoire")).toBeNull();
    expect(menuItem("My Study")).toBeNull();
    expect(menuItem("Board.Layout.SaveAs")).toBeNull();
    expect(menuItem("Board.Layout.Manage")).toBeNull();
  });

  test("Game note menu item is disabled without mainline moves, enabled with moves, and absent on play boards", async () => {
    const onOpenGameNote = vi.fn();

    // Analysis board with no moves: present and disabled
    await renderControls({ onOpenGameNote });
    await openMoreMenu();
    const disabledItem = menuItem("Board.Action.GameNote") as HTMLButtonElement | null;
    expect(disabledItem).not.toBeNull();
    expect(disabledItem!.disabled || disabledItem!.getAttribute("data-disabled") === "true").toBe(
      true,
    );

    // Close menu, play a mainline move, reopen: enabled and fires callback
    await act(async () => moreButton()!.click());
    await act(async () => {
      treeStore.getState().makeMove({ payload: "e4" });
    });
    await openMoreMenu();
    const enabledItem = menuItem("Board.Action.GameNote") as HTMLButtonElement | null;
    expect(enabledItem).not.toBeNull();
    expect(enabledItem!.disabled).toBe(false);
    await act(async () => enabledItem!.click());
    expect(onOpenGameNote).toHaveBeenCalledOnce();

    // Play board: no Game note item
    await act(async () => {
      jotaiStore.set(tabsAtom, [{ ...tab, type: "play" }], tabId);
    });
    await renderControls({ onOpenGameNote, disableVariations: true, allowEditing: false });
    await openMoreMenu();
    expect(menuItem("Board.Action.GameNote")).toBeNull();
  });

  test("Add lines to a repertoire is disabled without moves, opens its dialog with moves, and is absent on play boards", async () => {
    const onAddLines = vi.fn();

    await renderControls({ onAddLines });
    await openMoreMenu();
    const disabledItem = menuItem("Repertoire.AddLines.Action") as HTMLButtonElement | null;
    expect(disabledItem).not.toBeNull();
    expect(disabledItem!.disabled || disabledItem!.getAttribute("data-disabled") === "true").toBe(
      true,
    );

    await act(async () => moreButton()!.click());
    await act(async () => {
      treeStore.getState().makeMove({ payload: "e4" });
    });
    await openMoreMenu();
    const enabledItem = menuItem("Repertoire.AddLines.Action") as HTMLButtonElement | null;
    expect(enabledItem!.disabled).toBe(false);
    await act(async () => enabledItem!.click());
    expect(onAddLines).toHaveBeenCalledOnce();

    await act(async () => {
      jotaiStore.set(tabsAtom, [{ ...tab, type: "play" }], tabId);
    });
    await renderControls({ onAddLines, disableVariations: true, allowEditing: false });
    await openMoreMenu();
    expect(menuItem("Repertoire.AddLines.Action")).toBeNull();
  });

  test("neither the key nor the More menu opens the position editor during a practice drill", async () => {
    const toggleEditingMode = vi.fn();
    await renderControls({ toggleEditingMode });
    await act(async () => treeStore.getState().setPracticePath([]));

    press("e");
    expect(toggleEditingMode).not.toHaveBeenCalled();
    await openMoreMenu();
    expect(menuItem("Board.Action.TakeSnapshot")).not.toBeNull();
    expect(menuItem("Board.Action.EditPosition")).toBeNull();

    // Both are back once the drill has ended.
    await act(async () => treeStore.getState().setPracticePath(null));
    expect(menuItem("Board.Action.EditPosition")).not.toBeNull();
    press("e", { target: document.body });
    expect(toggleEditingMode).toHaveBeenCalledOnce();
  });

  test("a repertoire's tree tab turns its board in Read and never offers the position editor", async () => {
    const file: FileMetadata = {
      type: "file",
      handle: { id: { id: "tree-tab" }, kind: "fileWorkspace" },
      name: "Repertoire.pgn",
      numGames: 2,
      metadata: { type: "repertoire", tags: [] },
      lastModified: 1,
    };
    const toggleEditingMode = vi.fn();
    await act(async () => {
      jotaiStore.set(tabsAtom, [{ ...tab, gameOrigin: { kind: "repertoireTree", file } }], tabId);
    });
    await renderControls({ toggleEditingMode });
    const { headers } = treeStore.getState();

    for (const [mode, turned] of [
      ["read", true],
      ["edit", false],
    ] as const) {
      await act(async () => treeStore.getState().setEditMode(mode));
      const flip = actionButton("Board.Action.FlipBoard")!;
      expect(flip.disabled).toBe(false);
      await act(async () => flip.click());
      expect(jotaiStore.get(boardTurnedFamily(tabId))).toBe(turned);
      expect(treeStore.getState().headers).toBe(headers);
      expect(treeStore.getState().dirty).toBe(false);

      press("e", { target: document.body });
      await openMoreMenu();
      expect(menuItem("Board.Action.TakeSnapshot")).not.toBeNull();
      expect(menuItem("Board.Action.EditPosition")).toBeNull();
      await act(async () => moreButton()!.click());
    }
    expect(toggleEditingMode).not.toHaveBeenCalled();

    // A single game of the same file keeps the editor.
    await act(async () => {
      treeStore.getState().setEditMode(null);
      jotaiStore.set(
        tabsAtom,
        [{ ...tab, gameOrigin: { kind: "file", file, gameNumber: 0 } }],
        tabId,
      );
    });
    press("e", { target: document.body });
    expect(toggleEditingMode).toHaveBeenCalledOnce();
    await openMoreMenu();
    expect(menuItem("Board.Action.EditPosition")).not.toBeNull();
  });
});
