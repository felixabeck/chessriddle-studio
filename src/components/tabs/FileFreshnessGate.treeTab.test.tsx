import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Provider, createStore as createJotaiStore, useAtomValue } from "jotai";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { FileMetadata } from "@/components/files/file";
import { lex } from "@/state/tests/lexPgn";

const mocks = vi.hoisted(() => ({
  lexPgn: vi.fn(),
  document: null as unknown,
  /** Runs once the tree to install is built, before the gate installs it. */
  treeBuilt: null as (() => void) | null,
}));

vi.mock("@/utils/treeTabState", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/utils/treeTabState")>();
  return {
    ...actual,
    treeTabState: async (...args: Parameters<typeof actual.treeTabState>) => {
      const tree = await actual.treeTabState(...args);
      mocks.treeBuilt?.();
      return tree;
    },
  };
});

vi.mock("@/platform/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/platform/tauri")>();
  return { ...actual, tauri: { ...actual.tauri, lexPgn: mocks.lexPgn } };
});
vi.mock("@/state/repertoireDocument", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/state/repertoireDocument")>()),
  acquireRepertoireDocument: () => ({
    document: async () => mocks.document,
    refresh: async () => mocks.document,
    release: () => undefined,
  }),
}));
vi.mock("@/components/panels/practice/RepertoireGamesView", () => ({
  RepertoireGamesView: ({ document }: { document: { revision?: string } | null }) => (
    <div data-testid="games-view" data-document={document?.revision ?? "none"}>
      games
    </div>
  ),
}));
vi.mock("@/hooks/useDatabaseList", () => ({
  useDatabaseList: () => ({ data: { collections: [] } }),
}));
vi.mock("@mantine/notifications", () => ({ notifications: { show: vi.fn() } }));
// One `t` for every render, as react-i18next gives within a language.
const translate = vi.fn((key: string) => key);
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: translate }) }));
vi.mock("@mantine/core", () => ({
  Alert: ({ children }: { children: React.ReactNode }) => <div role="alert">{children}</div>,
  Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...props}>{children}</button>
  ),
  Group: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Loader: () => <span>loader</span>,
  Stack: ({ children, ...props }: { children: React.ReactNode; className?: string }) => (
    <div {...props}>{children}</div>
  ),
  Text: ({ children, ...props }: { children: React.ReactNode; className?: string }) => (
    <p {...props}>{children}</p>
  ),
}));

import { TreeStateContext } from "@/components/common/TreeStateContext";
import { activeTabAtom, tabsAtom } from "@/state/atoms";
import { getFileFreshness, removeFileFreshness, setFileFreshness } from "@/state/fileFreshness";
import { buildDocument, documentStamp } from "@/state/repertoireDocument";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import { parsePGNWithLossReport } from "@/utils/chess";
import type { Tab } from "@/utils/tabs";
import type { TreeState } from "@/utils/treeReducer";
import FileFreshnessGate from "./FileFreshnessGate";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const tabId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const file: FileMetadata = {
  type: "file",
  handle: { id: { id: "tree-gate" }, kind: "fileWorkspace" },
  name: "Repertoire.pgn",
  numGames: 1,
  metadata: { type: "repertoire", tags: [] },
  lastModified: 1,
};
const treeTab = {
  value: tabId,
  name: "Repertoire",
  type: "analysis",
  gameOrigin: { kind: "repertoireTree", file },
} as Tab;

const W = (moves: string) => `[Event "?"]\n[Orientation "white"]\n\n${moves} *\n\n`;
const FROM = (fen: string, moves: string) =>
  `[Event "?"]\n[Orientation "white"]\n[SetUp "1"]\n[FEN "${fen}"]\n\n${moves} *\n\n`;
const AFTER_E4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
const AFTER_D4 = "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1";

let host: HTMLDivElement;
let root: Root;
let treeStore: TreeStore;
let jotaiStore: ReturnType<typeof createJotaiStore>;

async function documentOf(texts: readonly string[], prefix = "s") {
  const read = [];
  for (const [index, pgn] of texts.entries()) {
    read.push({ index, stamp: `${prefix}${index}`, parsed: await parsePGNWithLossReport(pgn) });
  }
  return buildDocument(`${prefix}-revision`, read, null);
}

function Harness() {
  const tabs = useAtomValue(tabsAtom);
  const tab = tabs.find((candidate) => candidate.value === tabId);
  return tab ? (
    <TreeStateContext.Provider value={treeStore}>
      <FileFreshnessGate tab={tab} closeTab={() => undefined}>
        <div data-testid="board">board</div>
      </FileFreshnessGate>
    </TreeStateContext.Provider>
  ) : null;
}

/** Mounts the tree tab holding `tree`, unverified, over the file whose document is `onDisk`. */
async function mount(tree: TreeState, onDisk: unknown, settle = true) {
  mocks.document = onDisk;
  treeStore = createTreeStore(undefined, tree);
  jotaiStore = createJotaiStore();
  jotaiStore.set(tabsAtom, [treeTab], tabId);
  jotaiStore.set(activeTabAtom, tabId);
  setFileFreshness(tabId, "unverified");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <Provider store={jotaiStore}>
        <Harness />
      </Provider>,
    ),
  );
  if (!settle) return;
  // The gate loads lazily; the reconcile then awaits the document and its digests.
  await vi.waitFor(async () => {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(getFileFreshness(tabId).state).not.toBe("unverified");
  });
}

/** The tree tab's state of `document`, as opening it builds it. */
async function treeOf(document: Awaited<ReturnType<typeof documentOf>>): Promise<TreeState> {
  return {
    ...structuredClone(document.tree!),
    dirty: false,
    sourceStamp: await documentStamp(document),
  };
}

beforeEach(() => {
  mocks.lexPgn.mockReset().mockImplementation(async (pgn: string) => lex(pgn));
});

afterEach(async () => {
  mocks.treeBuilt = null;
  await act(async () => root.unmount());
  host.remove();
  removeFileFreshness(tabId);
});

test("a clean tree tab takes the rebuilt tree and keeps its place by move sequence", async () => {
  const before = await documentOf([W("1. e4 e5 2. Nf3")]);
  const tree = await treeOf(before);
  tree.position = [0, 0];
  const after = await documentOf([W("1. d4 d5"), W("1. e4 e5 2. Nf3")], "t");
  await mount(tree, after);
  expect(getFileFreshness(tabId).state).toBe("verified");
  const state = treeStore.getState();
  expect(state.root.children.map((child) => child.san)).toEqual(["d4", "e4"]);
  expect(state.position).toEqual([1, 0]);
  expect(state.sourceStamp).toBe(await documentStamp(after));
  expect(host.querySelector('[data-testid="board"]')).not.toBeNull();
});

test("a rebuilt tree from another start position puts the cursor on its root", async () => {
  const before = await documentOf([W("1. e4 e5 2. Nf3")]);
  const tree = await treeOf(before);
  tree.position = [0, 0];
  const after = await documentOf([FROM(AFTER_E4, "1... e5 2. Nf3")], "t");
  await mount(tree, after);
  expect(getFileFreshness(tabId).state).toBe("verified");
  expect(treeStore.getState().position).toEqual([]);
});

test("a tree tab with unsaved changes enters the conflict state over a changed file and keeps its tree", async () => {
  const before = await documentOf([W("1. e4 e5")]);
  const tree = { ...(await treeOf(before)), dirty: true };
  const edited = tree.root;
  await mount(tree, await documentOf([W("1. d4 d5")], "t"));
  expect(getFileFreshness(tabId).state).toBe("conflict");
  expect(treeStore.getState().root).toBe(edited);
  expect(treeStore.getState().dirty).toBe(true);
  expect(host.querySelector('[data-testid="board"]')).not.toBeNull();
  expect(host.textContent).toContain("FileFreshness.ReloadFromDisk");
  expect(translate).toHaveBeenCalledWith("FileFreshness.Changed", { context: "tree" });
});

test("an uncertain write that landed verifies the tab and saves it under the file's stamp", async () => {
  const onDisk = await documentOf([W("1. e4 e5 2. Nf3")], "t");
  const tree = { ...(await treeOf(onDisk)), dirty: true, sourceStamp: null };
  await mount(tree, onDisk);
  expect(getFileFreshness(tabId).state).toBe("verified");
  expect(treeStore.getState().dirty).toBe(false);
  expect(treeStore.getState().sourceStamp).toBe(await documentStamp(onDisk));
});

test("an uncertain write that did not land is a conflict", async () => {
  const before = await documentOf([W("1. e4 e5")]);
  const tree = { ...(await treeOf(before)), dirty: true, sourceStamp: null };
  await mount(tree, await documentOf([W("1. e4 c5")], "t"));
  expect(getFileFreshness(tabId).state).toBe("conflict");
});

test("a clean tab over a file without a tree stays verified, says why and shows its games", async () => {
  const before = await documentOf([W("1. e4 e5")]);
  const onDisk = await documentOf([FROM(AFTER_D4, "1... d5"), FROM(AFTER_E4, "1... c5")], "t");
  expect(onDisk.tree).toBeNull();
  await mount(await treeOf(before), onDisk);
  // A readable file without a tree is no unavailable file: nothing is blocked by it.
  expect(getFileFreshness(tabId)).toMatchObject({ state: "verified", treeless: true });
  await act(async () => undefined);
  expect(host.querySelector("[data-tree-unavailable]")).not.toBeNull();
  expect(host.querySelector('[data-testid="games-view"]')).not.toBeNull();
  expect(host.querySelector('[data-testid="board"]')).toBeNull();
  expect(host.textContent).toContain("Repertoire.Tree.NoTreeStarts");
  expect(treeStore.getState()).toMatchObject({ dirty: false, sourceStamp: null });
  expect(jotaiStore.get(tabsAtom)[0].gameOrigin).toMatchObject({ file: { numGames: 2 } });
});

test("a tab with unsaved changes over a file without a tree is a conflict; Reload installs the file's state", async () => {
  const before = await documentOf([W("1. e4 e5")]);
  const onDisk = await documentOf([FROM(AFTER_D4, "1... d5"), FROM(AFTER_E4, "1... c5")], "t");
  await mount({ ...(await treeOf(before)), dirty: true }, onDisk);
  expect(getFileFreshness(tabId).state).toBe("conflict");
  expect(treeStore.getState().dirty).toBe(true);
  await act(async () => button("FileFreshness.ReloadFromDisk").click());
  await vi.waitFor(() => expect(getFileFreshness(tabId).treeless).toBe(true));
  expect(treeStore.getState().dirty).toBe(false);
});

test("the same document verifies without rebuilding, and the file's game count follows", async () => {
  const onDisk = await documentOf([W("1. e4 e5"), W("1. d4 d5")]);
  const tree = await treeOf(onDisk);
  await mount(tree, onDisk);
  expect(getFileFreshness(tabId).state).toBe("verified");
  expect(treeStore.getState().root).toBe(tree.root);
  expect(jotaiStore.get(tabsAtom)[0].gameOrigin).toMatchObject({ file: { numGames: 2 } });
});

test("a file grown past the games bound says why, shows its games and keeps its whole game count", async () => {
  const before = await documentOf([W("1. e4 e5")]);
  const bound = { ...buildDocument("t-revision", [], "games", 2001) };
  await mount(await treeOf(before), bound);
  expect(getFileFreshness(tabId)).toMatchObject({ state: "verified", treeless: true });
  await act(async () => undefined);
  expect(host.querySelector("[data-tree-unavailable]")).not.toBeNull();
  expect(host.querySelector('[data-testid="games-view"]')).not.toBeNull();
  expect(host.querySelector('[data-testid="board"]')).toBeNull();
  expect(host.textContent).toContain("Repertoire.Tree.NoTreeBound");
  // The Games view lists the file's games from the document the gate holds.
  await vi.waitFor(() =>
    expect(host.querySelector('[data-testid="games-view"]')!.getAttribute("data-document")).toBe(
      "t-revision",
    ),
  );
  expect(jotaiStore.get(tabsAtom)[0].gameOrigin).toMatchObject({ file: { numGames: 2001 } });
});

test("an unreadable file is unavailable", async () => {
  const before = await documentOf([W("1. e4 e5")]);
  await mount(await treeOf(before), {
    status: "unavailable",
    error: { category: "not-found", backendCategory: "missing-resource", message: "gone" },
  });
  expect(getFileFreshness(tabId)).toMatchObject({ state: "unavailable", errorMessage: "gone" });
});

test("a read that fails for another reason offers Retry, which checks the file again", async () => {
  const onDisk = await documentOf([W("1. e4 e5")]);
  await mount(
    await treeOf(onDisk),
    { status: "unavailable", error: { category: "unexpected", message: "busy disk" } },
    false,
  );
  await vi.waitFor(async () => {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(host.textContent).toContain("busy disk");
  });
  expect(getFileFreshness(tabId).state).toBe("unverified");
  mocks.document = onDisk;
  await act(async () => button("FileFreshness.Retry").click());
  await vi.waitFor(() => expect(getFileFreshness(tabId).state).toBe("verified"));
  expect(host.textContent).not.toContain("busy disk");
});

test("an uncertain Save as new game waits for the player even over an unchanged file", async () => {
  const onDisk = await documentOf([W("1. e4 e5")]);
  await mount({ ...(await treeOf(onDisk)), appendAttempted: true }, onDisk);
  expect(getFileFreshness(tabId).state).toBe("conflict");
  expect(host.textContent).toContain("FileFreshness.AppendMayHaveBeenAdded");
  // A clean repertoire tree is a version the file held, so it stays clean and in Read.
  expect(treeStore.getState().dirty).toBe(false);
});

function button(label: string): HTMLButtonElement {
  const found = [...host.querySelectorAll("button")].find((each) => each.textContent === label);
  if (!found) throw new Error(`no ${label}`);
  return found;
}

test("a tree tab checked again keeps its board mounted and takes the file's new tree", async () => {
  const before = await documentOf([W("1. e4 e5")]);
  await mount(await treeOf(before), before);
  expect(getFileFreshness(tabId).state).toBe("verified");
  const board = host.querySelector('[data-testid="board"]');
  expect(board).not.toBeNull();

  mocks.document = await documentOf([W("1. e4 e5 2. Nf3")], "t");
  await act(async () => setFileFreshness(tabId, "unverified"));
  expect(getFileFreshness(tabId)).toMatchObject({ state: "unverified", rechecking: true });
  expect(host.querySelector('[data-testid="board"]')).toBe(board);
  expect(host.textContent).not.toContain("FileFreshness.CheckingFile");

  await vi.waitFor(async () => {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(getFileFreshness(tabId).state).toBe("verified");
  });
  expect(treeStore.getState().root.children[0].children[0].children.map((c) => c.san)).toEqual([
    "Nf3",
  ]);
  expect(host.querySelector('[data-testid="board"]')).toBe(board);
});

test("a tree tab checked again installs over the engine's scores but not over an edit", async () => {
  const before = await documentOf([W("1. e4 e5")]);
  await mount(await treeOf(before), before);
  const board = host.querySelector('[data-testid="board"]');
  const settle = () =>
    vi.waitFor(async () => {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(getFileFreshness(tabId).state).not.toBe("unverified");
    });

  // The engine scores the mounted board while the file is read: no unsaved change.
  let release!: (value: unknown) => void;
  const changed = await documentOf([W("1. e4 e5 2. Nf3")], "t");
  mocks.document = new Promise((resolve) => {
    release = resolve;
  });
  await act(async () => setFileFreshness(tabId, "unverified"));
  await act(async () =>
    treeStore.getState().setEngineScore({ value: { type: "cp", value: 30 }, wdl: null }),
  );
  await act(async () => release(changed));
  await settle();
  expect(getFileFreshness(tabId).state).toBe("verified");
  expect(treeStore.getState().sourceStamp).toBe(await documentStamp(changed));
  expect(host.querySelector('[data-testid="board"]')).toBe(board);

  // An edit made while the file's tree is built is kept and ends in the conflict state.
  mocks.document = await documentOf([W("1. e4 e5 2. Nf3 Nc6")], "u");
  mocks.treeBuilt = () => treeStore.setState({ dirty: true });
  const edited = treeStore.getState().root;
  await act(async () => setFileFreshness(tabId, "unverified"));
  await settle();
  expect(getFileFreshness(tabId).state).toBe("conflict");
  expect(treeStore.getState()).toMatchObject({ dirty: true });
  expect(treeStore.getState().root).toBe(edited);
});
