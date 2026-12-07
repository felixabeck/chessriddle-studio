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
import { defaultTree, getNodeAtPath, type TreeNode, type TreeState } from "@/utils/treeReducer";
import { RepertoireLinesList } from "./RepertoireLinesList";

const mocks = vi.hoisted(() => ({
  createTab: vi.fn(async (_args: { initialTree?: unknown; tab: { name: string } }) => "new-tab"),
  notify: vi.fn(),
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
  }: {
    settled?: () => boolean;
    position?: number[];
    startPath?: number[];
    undoKeys?: string;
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
              onBack={() => {}}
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
