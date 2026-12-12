import { MantineProvider } from "@mantine/core";
import { parseSan } from "chessops/san";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createStore } from "zustand";
import type { NotebookEntry } from "@/bindings";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { NotebookCommandError } from "@/platform/coach";
import type { TreeStoreState } from "@/state/store/tree";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { replayLessonLine, validateLessonPosition } from "@/utils/coach/notebook";
import { defaultTree, type TreeNode } from "@/utils/treeReducer";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  notificationsShow: vi.fn(),
  notificationsHide: vi.fn(),
  notebookListEntries: vi.fn(),
  notebookCreateEntry: vi.fn(),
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
  },
}));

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

function makeTreeStore() {
  const tree = defaultTree();
  tree.headers.white = "Felix";
  tree.headers.black = "Elena";
  tree.headers.event = "Club Rapid";
  tree.headers.date = "2026.11.28";
  tree.headers.orientation = "black";
  appendMoves(tree.root, ["e4", "e5", "Nf3", "Nc6"]);
  // Side line after 1. e4: 1... c5 2. Nf3 d6
  appendMoves(tree.root.children[0], ["c5", "Nf3", "d6"]);
  tree.position = [0, 1]; // cursor on 1... c5 inside the side line
  tree.dirty = false;

  return createStore<TreeStoreState>(() => tree as unknown as TreeStoreState);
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
            <SavePositionToNotebookModal opened onClose={onClose} />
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
});
