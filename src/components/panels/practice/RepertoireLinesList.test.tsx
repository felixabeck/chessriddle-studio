import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import { moveNotationTypeAtom } from "@/state/atoms";
import { keyMapAtom } from "@/state/keybinds";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { fixtureNode, treeFromLines } from "@/tests/treeFixtures";
import {
  defaultTree,
  getBoardState,
  getNodeAtPath,
  type TreeNode,
  type TreeState,
} from "@/utils/treeReducer";
import type { CardStatus } from "@/components/files/opening";
import { watchReadCommands } from "@/components/boards/repertoireMode";
import { placePracticeCards } from "@/utils/repertoireCounts";
import { lineCardPositions } from "@/utils/repertoireFolders";
import { RepertoireLinesList } from "./RepertoireLinesList";

const mocks = vi.hoisted(() => ({
  createTab: vi.fn(async (_args: { initialTree?: unknown; tab: { name: string } }) => "new-tab"),
  notify: vi.fn(),
  saveToFile: vi.fn(async (_args: unknown) => "saved" as const),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "en-US" },
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key} ${JSON.stringify(options)}` : key,
  }),
}));
vi.mock("@/platform/native", async () => ({
  ...(await vi.importActual<typeof import("@/platform/native")>("@/platform/native")),
  platform: () => "linux",
}));
vi.mock("@mantine/notifications", () => ({ notifications: { show: mocks.notify } }));
// The confirmation's dialog without Mantine's portal and transitions.
vi.mock("@/components/common/AppModal", () => ({
  default: ({
    opened,
    title,
    children,
  }: {
    opened: boolean;
    title?: string;
    children?: ReactNode;
  }) =>
    opened ? (
      <div role="dialog">
        {title}
        {children}
      </div>
    ) : null,
}));
vi.mock("@/utils/tabs", () => ({
  createTab: mocks.createTab,
  runTabCreation: async ({ create }: { create: () => Promise<string | null> }) => create(),
  saveToFile: mocks.saveToFile,
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

let root: Root;
let host: HTMLDivElement;

// jsdom lays nothing out: the virtualiser reads `offsetHeight`, so the list gets a 300px viewport
// and every row 30px.
const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return this.hasAttribute("data-lines-scroll") ? 300 : 30;
    },
  });
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  if (offsetHeight) Object.defineProperty(HTMLElement.prototype, "offsetHeight", offsetHeight);
  await act(async () => root.unmount());
  host.remove();
});

function storeOf(tree: TreeNode, position: number[] = []): TreeStore {
  const initial: TreeState = { ...defaultTree(), root: tree, position };
  initial.headers.orientation = "white";
  return createTreeStore(undefined, initial);
}

async function renderList(
  store: TreeStore,
  {
    settled = () => true,
    position,
    startPath = [],
    undoKeys,
    statuses = null,
    commandSaving = false,
    onTrainFolder = () => {},
    folders = false,
    cards = true,
  }: {
    settled?: () => boolean;
    position?: number[];
    startPath?: number[];
    undoKeys?: string;
    /** The deck's card states by board state; `null` while the deck is unavailable. */
    statuses?: ReadonlyMap<string, CardStatus> | null;
    commandSaving?: boolean;
    onTrainFolder?: (folder: string) => void;
    /** As a tree tab's Folders view: no back button. */
    folders?: boolean;
    /** The cards are placed; `false` as while a file install defers the tree. */
    cards?: boolean;
  } = {},
) {
  const atoms = createStore();
  atoms.set(moveNotationTypeAtom, "english");
  if (undoKeys) {
    const keyMap = atoms.get(keyMapAtom);
    atoms.set(keyMapAtom, { ...keyMap, UNDO: { ...keyMap.UNDO, keys: undoKeys } });
  }
  const draw = async (start = startPath) => {
    const state = store.getState();
    const at = position ?? state.position;
    await act(async () =>
      root.render(
        <MantineProvider>
          <Provider store={atoms}>
            <RepertoireLinesList
              store={store}
              root={state.root}
              position={at}
              currentNode={getNodeAtPath(state.root, at)}
              startPath={start}
              headers={{ orientation: "white" }}
              tabName="My repertoire"
              isSettledCurrent={settled}
              onBack={folders ? undefined : () => {}}
              // The card positions as the Repertoire panel computes them for this tree.
              lineCards={
                cards
                  ? lineCardPositions(
                      state.root,
                      "white",
                      placePracticeCards(state.root, "white", start),
                      start,
                    )
                  : null
              }
              statuses={statuses}
              commandSaving={commandSaving}
              onTrainFolder={onTrainFolder}
            />
          </Provider>
        </MantineProvider>,
      ),
    );
  };
  await draw();
  return draw;
}

const rows = () => [...host.querySelectorAll<HTMLElement>("[data-line-row]")];
const row = (moves: string) => rows().find((element) => element.textContent?.includes(moves))!;
const selectedKeys = () =>
  rows()
    .filter((element) => element.getAttribute("aria-selected") === "true")
    .map((element) => element.dataset.lineRow);

async function click(element: Element, init: MouseEventInit = {}) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, ...init }));
  });
}

const fourLines = () =>
  treeFromLines([
    ["e4", "e5", "Nf3"],
    ["e4", "e5", "Bc4"],
    ["e4", "c5"],
    ["d4", "d5"],
  ]);

test("a list of thousands of lines renders only a bounded number of rows", async () => {
  const tree = defaultTree().root;
  tree.children = Array.from({ length: 3_000 }, (_, index) => fixtureNode(`m${index}`));
  const store = storeOf(tree);
  await renderList(store);
  expect(host.querySelector("[data-lines-count]")?.textContent).toContain('"count":3000');
  expect(rows().length).toBeGreaterThan(0);
  expect(rows().length).toBeLessThan(60);
});

test("rows are numbered from the position and show the line's name", async () => {
  const tree = fourLines();
  getNodeAtPath(tree, [0, 0]).positionName = "Open Game";
  const store = storeOf(tree, [0]);
  await renderList(store);
  expect(rows().map((element) => element.querySelector("[data-line-moves]")?.textContent)).toEqual([
    "1... e5 2. Nf3",
    "1... e5 2. Bc4",
    "1... c5",
  ]);
  expect(row("Nf3").textContent).toContain("Open Game");
});

test("a click, Shift+click, Space and Select all choose rows; another position clears them", async () => {
  const store = storeOf(fourLines());
  const draw = await renderList(store);
  await click(row("Nf3"));
  expect(selectedKeys()).toEqual(["0.0.0"]);
  await click(row("c5"), { shiftKey: true });
  expect(selectedKeys()).toEqual(["0.0.0", "0.0.1", "0.1"]);
  await click(row("Bc4"));
  expect(selectedKeys()).toEqual(["0.0.0", "0.1"]);
  await act(async () => {
    row("d5").dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
  });
  expect(selectedKeys()).toEqual(["0.0.0", "0.1", "1.0"]);
  await click(host.querySelector("[data-lines-select-all]")!);
  expect(selectedKeys()).toHaveLength(4);

  await act(async () => store.getState().goToMove([0]));
  await draw();
  expect(selectedKeys()).toEqual([]);
});

test("an edit at the same position and another Start clear the selection", async () => {
  const store = storeOf(fourLines());
  const start: number[] = [];
  const draw = await renderList(store, { startPath: start });
  await click(row("Nf3"));
  expect(selectedKeys()).toEqual(["0.0.0"]);
  await act(async () => {
    store.getState().makeMove({ payload: "c4", changePosition: false });
  });
  await draw(start);
  expect(store.getState().position).toEqual([]);
  expect(selectedKeys()).toEqual([]);

  await click(row("Nf3"));
  expect(selectedKeys()).toEqual(["0.0.0"]);
  await draw([0]);
  expect(selectedKeys()).toEqual([]);
  expect(host.querySelector<HTMLButtonElement>("[data-lines-delete]")?.disabled).toBe(true);
});

test("a double-click or Enter opens the line on the list's position in a new analysis board", async () => {
  const tree = fourLines();
  const store = storeOf(tree, [0]);
  await renderList(store);
  await act(async () => {
    row("Nf3").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
  expect(mocks.createTab).toHaveBeenCalledOnce();
  const args = mocks.createTab.mock.calls[0][0] as {
    initialTree: TreeState;
    tab: { name: string; type: string };
  };
  expect(args.tab).toEqual({ name: "My repertoire", type: "analysis" });
  expect(args.initialTree.position).toEqual([0]);
  const sans: (string | null)[] = [];
  for (let node = args.initialTree.root; node.children.length > 0; node = node.children[0]) {
    expect(node.children).toHaveLength(1);
    sans.push(node.children[0].san);
  }
  expect(sans).toEqual(["e4", "e5", "Nf3"]);

  await act(async () => {
    row("c5").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(mocks.createTab).toHaveBeenCalledTimes(2);
});

test("a named line opens under its name; a transposed one on this position in its own move order", async () => {
  // After 1. Nf3 Nf6 2. Ng1 Ng8 the start position is reached again; 1. e4 e5 is held at the root.
  const tree = treeFromLines([
    ["Nf3", "Nf6", "Ng1", "Ng8", "d4"],
    ["e4", "e5"],
  ]);
  getNodeAtPath(tree, [1, 0]).positionName = "Open Game";
  const store = storeOf(tree, [0, 0, 0, 0]);
  await renderList(store);
  expect(row("e5").querySelector("[data-line-held-elsewhere]")).not.toBeNull();
  await act(async () => {
    row("e5").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
  const args = mocks.createTab.mock.calls[0][0] as {
    initialTree: TreeState;
    tab: { name: string };
  };
  expect(args.tab.name).toBe("Open Game");
  // The stored line is 1. e4 e5; this position is its start.
  expect(args.initialTree.position).toEqual([]);
  expect(args.initialTree.root.children[0].san).toBe("e4");
});

test("nothing opens once the tree is no longer the store's", async () => {
  const store = storeOf(fourLines());
  await renderList(store, { settled: () => false });
  await act(async () => {
    row("Nf3").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
  expect(mocks.createTab).not.toHaveBeenCalled();
});

async function confirmDelete() {
  const button = [...document.querySelectorAll("button")].find(
    (element) => element.textContent === "Common.Delete",
  );
  if (!button) throw new Error("The confirmation is not open");
  await click(button);
}

test("deleting selected lines asks with their counts and removes them in one undo step", async () => {
  const store = storeOf(fourLines());
  const before = store.getState().root;
  const steps = store.getState().history.past.length;
  // A rebound Undo key: the hint names the key that undoes the deletion, never a menu path
  // (Windows and Linux have no Edit menu; macOS's Edit → Undo is a native text item).
  await renderList(store, { undoKeys: "meta+u" });
  await click(row("Nf3"));
  await click(row("Bc4"));
  await click(host.querySelector("[data-lines-delete]")!);

  const dialog = document.body.textContent ?? "";
  expect(dialog).toContain(
    'Board.Repertoire.Lines.DeleteConfirm {"count":2,"moves":"Board.Repertoire.Lines.MoveCount {\\"count\\":3}"}',
  );
  // Shown as the platform writes it: "meta" is Ctrl off macOS.
  expect(dialog).toContain('Board.Repertoire.Lines.DeleteUndo {"key":"ctrl+u"}');
  expect(dialog).not.toContain("Menu.Edit");
  expect(dialog).not.toContain("Board.Repertoire.Lines.DeleteTransposed");
  await confirmDelete();

  const state = store.getState();
  expect(state.root.children[0].children.map((child) => child.san)).toEqual(["c5"]);
  expect(state.history.past).toHaveLength(steps + 1);
  expect(mocks.notify).toHaveBeenCalledOnce();
  expect(String(mocks.notify.mock.calls[0][0].message)).toContain('"count":2');
  store.getState().undo();
  expect(store.getState().root).toEqual(before);
});

test("deleting a transposed line says it is held after another move order", async () => {
  const tree = treeFromLines([
    ["e4", "e5", "Nf3", "Nc6"],
    ["Nf3", "Nc6", "e4", "e5", "Bb5", "a6"],
  ]);
  const store = storeOf(tree, [0, 0, 0, 0]);
  await renderList(store);
  await click(row("Bb5"));
  await click(host.querySelector("[data-lines-delete]")!);
  expect(document.body.textContent).toContain(
    'Board.Repertoire.Lines.DeleteTransposed {"count":1}',
  );
  await confirmDelete();
  expect(getNodeAtPath(store.getState().root, [1, 0, 0, 0]).children).toEqual([]);
});

test("an edit while the confirmation is open closes it and deletes nothing", async () => {
  const store = storeOf(fourLines());
  const draw = await renderList(store);
  await click(row("d5"));
  await click(host.querySelector("[data-lines-delete]")!);
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  await act(async () => {
    store.getState().makeMove({ payload: "c4", changePosition: false });
  });
  await draw();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(store.getState().root.children.map((child) => child.san)).toEqual(["e4", "d4", "c4"]);
  expect(mocks.notify).not.toHaveBeenCalled();
});

test("a confirmation after the tree changed deletes nothing and reports nothing", async () => {
  let settled = true;
  const store = storeOf(fourLines());
  await renderList(store, { settled: () => settled });
  await click(row("d5"));
  await click(host.querySelector("[data-lines-delete]")!);
  settled = false;
  const before = store.getState().root;
  await confirmDelete();
  expect(store.getState().root).toBe(before);
  expect(mocks.notify).not.toHaveBeenCalled();
  expect(selectedKeys()).toEqual([]);
});

test("a confirmation after the cursor moved deletes nothing and reports nothing", async () => {
  const store = storeOf(fourLines());
  await renderList(store);
  await click(row("d5"));
  await click(host.querySelector("[data-lines-delete]")!);
  await act(async () => store.getState().goToMove([1]));
  const before = store.getState().root;
  await confirmDelete();
  expect(store.getState().root).toBe(before);
  expect(mocks.notify).not.toHaveBeenCalled();
});

test("a position without lines says so", async () => {
  const store = storeOf(fourLines(), [1, 0]);
  await renderList(store);
  expect(host.querySelector("[data-lines-empty]")).not.toBeNull();
  expect(rows()).toEqual([]);
});

// As fourLines, with a reply after 1... c5, so that line holds a position to train.
const foldersTree = () =>
  treeFromLines([
    ["e4", "e5", "Nf3"],
    ["e4", "e5", "Bc4"],
    ["e4", "c5", "Nf3"],
    ["d4", "d5"],
  ]);

const header = (folder: string) =>
  [...host.querySelectorAll<HTMLElement>("[data-folder-header]")].find(
    (element) => element.dataset.folderHeader === folder,
  )!;
const headers = () =>
  [...host.querySelectorAll<HTMLElement>("[data-folder-header]")].map(
    (element) => element.dataset.folderHeader,
  );

test("a Shift+click range starts at the line clicked, also after an earlier folder closed", async () => {
  const tree = treeFromLines([
    ["e4", "e5"],
    ["e4", "c5"],
    ["d4", "d5"],
    ["d4", "Nf6"],
    ["d4", "e6"],
  ]);
  getNodeAtPath(tree, [1]).folder = "Queen";
  const store = storeOf(tree);
  await renderList(store);
  await click(row("d5"));
  await click(header("").querySelector("[data-folder-toggle]")!);
  await click(row("e6"), { shiftKey: true });
  expect(selectedKeys()).toEqual(["1.0", "1.1", "1.2"]);
});

test("Train does nothing once the list's tree or position is no longer the store's", async () => {
  const tree = foldersTree();
  const store = storeOf(tree);
  const train = vi.fn();
  let current = true;
  const afterE5 = getBoardState(getNodeAtPath(tree, [0, 0]).fen);
  await renderList(store, {
    settled: () => current,
    onTrainFolder: train,
    statuses: new Map<string, CardStatus>([[afterE5, "due"]]),
  });
  current = false;
  await click(header("").querySelector("[data-folder-train]")!);
  expect(train).not.toHaveBeenCalled();
  // Nor after the store's cursor moved away from the list's position.
  current = true;
  await act(async () => store.getState().goToMove([1]));
  await click(header("").querySelector("[data-folder-train]")!);
  expect(train).not.toHaveBeenCalled();
});

/** Types `value` into the move dialog's new-folder field. */
async function typeFolderName(value: string) {
  const name = document.querySelector<HTMLInputElement>("[data-folder-name]")!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(name, value);
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const createButton = () => document.querySelector<HTMLButtonElement>("[data-folder-create]")!;

test("lines are grouped by folder, Main first, each folder with its figures", async () => {
  const tree = foldersTree();
  getNodeAtPath(tree, [0, 1]).folder = "Sicilian";
  const store = storeOf(tree);
  // The deck: the position after 1... e5 practised, after 1... c5 due.
  const afterE5 = getBoardState(getNodeAtPath(tree, [0, 0]).fen);
  const afterC5 = getBoardState(getNodeAtPath(tree, [0, 1]).fen);
  const statuses = new Map<string, CardStatus>([
    [afterE5, "practiced"],
    [afterC5, "due"],
  ]);
  await renderList(store, { statuses, folders: true });
  expect(headers()).toEqual(["", "Sicilian"]);
  expect(host.querySelector("[data-groups-hint]")).toBeNull();
  expect(host.querySelector("[data-repertoire-list-back]")).toBeNull();
  expect(header("").textContent).toContain("Board.Repertoire.Folders.Main");
  expect(header("").querySelector("[data-folder-lines]")?.textContent).toContain('"count":3');
  // Main: e5 Nf3, e5 Bc4 (their card practised) and d4 d5 (no card position): all learned.
  expect(header("").querySelector("[data-folder-learned]")?.textContent).toContain('"count":3');
  expect(header("").querySelector("[data-folder-due]")?.textContent).toContain('"count":0');
  expect(header("Sicilian").querySelector("[data-folder-due]")?.textContent).toContain('"count":1');
  // The rows follow their folder's head.
  const order = [
    ...host.querySelectorAll<HTMLElement>("[data-folder-header], [data-line-row]"),
  ].map((element) => element.dataset.folderHeader ?? element.dataset.lineRow);
  expect(order).toEqual(["", "0.0.0", "0.0.1", "1.0", "Sicilian", "0.1.0"]);

  // Without the deck no learned or due figure is shown, never 0.
  await renderList(store, { statuses: null, folders: true });
  expect(header("").querySelector("[data-folder-learned]")).toBeNull();
  expect(header("").querySelector("[data-folder-due]")).toBeNull();
  expect(header("").querySelector("[data-folder-lines]")).not.toBeNull();
});

test("moving two lines to a new folder is one command, saved once in Read, and the folder counts them", async () => {
  const store = storeOf(fourLines());
  store.getState().setEditMode("read");
  const steps = store.getState().history.past.length;
  const tab = { value: "tab-1" } as unknown as import("@/state/workspaceTypes").Tab;
  const unwatch = watchReadCommands(store, "tab-1", { getTab: () => tab, updateTab: vi.fn() });
  const setFolderMarks = vi.spyOn(store.getState(), "setFolderMarks");
  const draw = await renderList(store, { statuses: new Map(), folders: true });
  // Until the first group exists, the list says what lines and groups are.
  expect(host.querySelector("[data-groups-hint]")?.textContent).toBe(
    "Board.Repertoire.Folders.Hint",
  );
  await click(row("Nf3"));
  await click(row("Bc4"));
  await click(host.querySelector("[data-lines-move]")!);
  // "Main" is refused as a name.
  await typeFolderName("main");
  expect(document.querySelector<HTMLButtonElement>("[data-folder-create]")?.disabled).toBe(true);
  expect(document.body.textContent).toContain("Board.Repertoire.Folders.NameMain");
  await typeFolderName("  Smith   prep ");
  await click(document.querySelector("[data-folder-create]")!);
  await act(async () => {
    await Promise.resolve();
  });

  expect(setFolderMarks).toHaveBeenCalledOnce();
  expect(setFolderMarks).toHaveBeenCalledWith([{ path: [0, 0], folder: "Smith prep" }]);
  expect(mocks.saveToFile).toHaveBeenCalledOnce();
  expect(store.getState().history.past).toHaveLength(steps + 1);
  expect(document.querySelector("[data-folder-dialog]")).toBeNull();
  await draw();
  expect(headers()).toEqual(["", "Smith prep"]);
  expect(header("Smith prep").querySelector("[data-folder-lines]")?.textContent).toContain(
    '"count":2',
  );
  // Nothing practised yet: the folder's two lines are not learned, none is due.
  expect(header("Smith prep").querySelector("[data-folder-learned]")?.textContent).toContain(
    '"count":0',
  );
  expect(header("").querySelector("[data-folder-lines]")?.textContent).toContain('"count":2');
  unwatch();
});

test("an existing folder is a target of its own, and moving lines already there changes nothing", async () => {
  const tree = fourLines();
  getNodeAtPath(tree, [0, 1]).folder = "Sicilian";
  const store = storeOf(tree);
  const draw = await renderList(store);
  await click(row("d5"));
  await click(host.querySelector("[data-lines-move]")!);
  const targets = [...document.querySelectorAll<HTMLElement>("[data-folder-target]")].map(
    (element) => element.dataset.folderTarget,
  );
  expect(targets).toEqual(["", "Sicilian"]);
  await click(document.querySelector('[data-folder-target="Sicilian"]')!);
  expect(store.getState().getNode([1])?.folder).toBe("Sicilian");
  await draw();
  const steps = store.getState().history.past.length;
  await click(row("d5"));
  await click(host.querySelector("[data-lines-move]")!);
  await click(document.querySelector('[data-folder-target="Sicilian"]')!);
  expect(store.getState().history.past).toHaveLength(steps);
});

test("Move and Delete wait while a command is being saved", async () => {
  const store = storeOf(fourLines());
  await renderList(store, { commandSaving: true });
  await click(row("Nf3"));
  expect(host.querySelector<HTMLButtonElement>("[data-lines-move]")?.disabled).toBe(true);
  expect(host.querySelector<HTMLButtonElement>("[data-lines-delete]")?.disabled).toBe(true);
});

test("Train hands over a folder's card positions, and waits for a folder with nothing to train", async () => {
  const tree = foldersTree();
  getNodeAtPath(tree, [1]).folder = "Queen pawn";
  getNodeAtPath(tree, [0, 1]).folder = "Sicilian";
  const store = storeOf(tree);
  const train = vi.fn();
  const afterE5 = getBoardState(getNodeAtPath(tree, [0, 0]).fen);
  const afterC5 = getBoardState(getNodeAtPath(tree, [0, 1]).fen);
  await renderList(store, {
    onTrainFolder: train,
    statuses: new Map<string, CardStatus>([
      [afterE5, "due"],
      [afterC5, "practiced"],
    ]),
  });
  const trainOf = (folder: string) =>
    header(folder).querySelector<HTMLButtonElement>("[data-folder-train]")!;
  // 1. d4 d5 holds no position to train; the Sicilian's only card is practised and not due.
  expect(trainOf("Queen pawn").disabled).toBe(true);
  expect(trainOf("Queen pawn").getAttribute("aria-description")).toBe(
    "Board.Repertoire.Folders.TrainNoCards",
  );
  expect(trainOf("Queen pawn").parentElement?.dataset.tooltip).toBe(
    "Board.Repertoire.Folders.TrainNoCards",
  );
  expect(trainOf("Sicilian").disabled).toBe(true);
  expect(trainOf("Sicilian").parentElement?.dataset.tooltip).toBe(
    "Board.Repertoire.Folders.TrainNothingDue",
  );
  await click(trainOf(""));
  expect(train).toHaveBeenCalledExactlyOnceWith("");
  // Without the deck nothing can be trained.
  await renderList(store, { statuses: null, onTrainFolder: train });
  expect(trainOf("").disabled).toBe(true);
  expect(trainOf("").parentElement?.dataset.tooltip).toBe("Board.Repertoire.Folders.TrainNoDeck");
  // Nor before the cards are placed: no figure is shown as if the lines held none.
  await renderList(store, { cards: false, statuses: new Map(), onTrainFolder: train });
  expect(trainOf("Sicilian").disabled).toBe(true);
  expect(trainOf("Sicilian").parentElement?.dataset.tooltip).toBe(
    "Board.Repertoire.Folders.TrainNoDeck",
  );
  expect(header("Sicilian").querySelector("[data-folder-learned]")).toBeNull();
  expect(header("Sicilian").querySelector("[data-folder-due]")).toBeNull();
});

test("a closed folder hides its lines; selecting a folder chooses all of its lines", async () => {
  const tree = fourLines();
  getNodeAtPath(tree, [0, 1]).folder = "Sicilian";
  const store = storeOf(tree);
  await renderList(store);
  await click(header("").querySelector("[data-folder-toggle]")!);
  expect(rows().map((element) => element.dataset.lineRow)).toEqual(["0.1"]);
  await click(header("").querySelector("[data-folder-toggle]")!);
  expect(rows()).toHaveLength(4);
  const folderBox = () => header("").querySelector<HTMLInputElement>("[data-folder-select]")!;
  await click(row("Nf3"));
  expect(folderBox().indeterminate).toBe(true);
  await click(folderBox());
  expect(selectedKeys()).toEqual(["0.0.0", "0.0.1", "1.0"]);
  expect(folderBox().checked).toBe(true);
  // A second click on a fully chosen folder lets its lines go.
  await click(folderBox());
  expect(selectedKeys()).toEqual([]);
});

test("with a folder closed, Shift+click takes the lines shown and Enter opens the line shown", async () => {
  const tree = fourLines();
  getNodeAtPath(tree, [0, 0, 1]).folder = "Bishop";
  getNodeAtPath(tree, [1]).folder = "Queen";
  const store = storeOf(tree);
  await renderList(store);
  await click(header("Bishop").querySelector("[data-folder-toggle]")!);
  expect(rows().map((element) => element.dataset.lineRow)).toEqual(["0.0.0", "0.1", "1.0"]);
  await click(row("Nf3"));
  await click(row("d5"), { shiftKey: true });
  // The closed folder's line stays out of the range.
  expect(selectedKeys()).toEqual(["0.0.0", "0.1", "1.0"]);
  await click(header("Bishop").querySelector("[data-folder-toggle]")!);
  expect(selectedKeys()).toEqual(["0.0.0", "0.1", "1.0"]);
  await click(header("Bishop").querySelector("[data-folder-toggle]")!);
  await act(async () => {
    row("d5").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  const args = mocks.createTab.mock.calls[0][0] as { initialTree: TreeState };
  expect(args.initialTree.root.children[0].san).toBe("d4");
});

test("the move dialog refuses an empty, over-long or Main name and joins a folder named in another case", async () => {
  const tree = fourLines();
  getNodeAtPath(tree, [0, 1]).folder = "Sicilian";
  const store = storeOf(tree);
  await renderList(store);
  await click(row("d5"));
  await click(host.querySelector("[data-lines-move]")!);
  expect(createButton().disabled).toBe(true);
  await typeFolderName("   ");
  expect(createButton().disabled).toBe(true);
  await typeFolderName("x".repeat(81));
  expect(createButton().disabled).toBe(true);
  expect(document.body.textContent).toContain("Notation.Name.TooLong");
  // The Main folder's name in the user's language is refused too.
  await typeFolderName("board.repertoire.folders.main");
  expect(createButton().disabled).toBe(true);
  expect(document.body.textContent).toContain("Board.Repertoire.Folders.NameMain");
  await typeFolderName("sicilian");
  expect(createButton().disabled).toBe(false);
  await click(createButton());
  expect(store.getState().getNode([1])?.folder).toBe("Sicilian");
});

test("lines go back to Main from the dialog", async () => {
  const tree = fourLines();
  getNodeAtPath(tree, [1]).folder = "Queen";
  const store = storeOf(tree);
  await renderList(store);
  await click(row("d5"));
  await click(host.querySelector("[data-lines-move]")!);
  await click(document.querySelector('[data-folder-target=""]')!);
  expect(store.getState().getNode([1])?.folder).toBeUndefined();
});

test("an edit or a move while the move dialog is open closes it and moves nothing", async () => {
  for (const spoil of ["edit", "cursor"] as const) {
    const store = storeOf(fourLines());
    const draw = await renderList(store);
    await click(row("d5"));
    await click(host.querySelector("[data-lines-move]")!);
    expect(document.querySelector("[data-folder-dialog]")).not.toBeNull();
    await act(async () => {
      if (spoil === "edit") store.getState().makeMove({ payload: "c4", changePosition: false });
      else store.getState().goToMove([1]);
    });
    await draw();
    expect({ spoil, open: document.querySelector("[data-folder-dialog]") !== null }).toEqual({
      spoil,
      open: false,
    });
    expect(store.getState().getNode([1])?.folder).toBeUndefined();
  }
});

test("a move chosen after the tree stopped being the store's moves nothing", async () => {
  const store = storeOf(fourLines());
  let current = true;
  await renderList(store, { settled: () => current });
  await click(row("d5"));
  await click(host.querySelector("[data-lines-move]")!);
  await typeFolderName("Queen");
  current = false;
  const marks = vi.spyOn(store.getState(), "setFolderMarks");
  await click(createButton());
  expect(marks).not.toHaveBeenCalled();
  expect(store.getState().getNode([1])?.folder).toBeUndefined();
  expect(document.querySelector("[data-folder-dialog]")).toBeNull();
});
