import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import type { StoreApi } from "zustand";
import type { Entry, FileMetadata } from "@/components/files/file";
import { initializeI18n } from "@/i18n";
import { fileWorkspaceAtom, tabsAtom } from "@/state/atoms";
import { buildDocument, type RepertoireDocument } from "@/state/repertoireDocument";
import { createTreeStore, type TreeStoreState } from "@/state/store/tree";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { stubScrollIntoView } from "@/tests/scrollIntoView";
import { chooseSelectOption } from "@/tests/select";
import type { Tab } from "@/utils/tabs";
import { defaultTree, type TreeState } from "@/utils/treeReducer";

const mocks = vi.hoisted(() => ({
  listing: vi.fn(),
  notify: vi.fn(),
  applyFileBatch: vi.fn(),
  scanBlockingTabs: vi.fn(),
  documents: new Map<string, unknown>(),
}));
vi.mock("@/components/library/useWorkspaceListing", () => ({
  useWorkspaceListing: mocks.listing,
}));
vi.mock("@/state/quitGate", () => ({ scanBlockingTabs: mocks.scanBlockingTabs }));
vi.mock("@/state/repertoireDocument", async (original) => ({
  ...(await original<typeof import("@/state/repertoireDocument")>()),
  acquireRepertoireDocument: (handle: { id: { id: string } }) => ({
    document: async () => mocks.documents.get(handle.id.id),
    refresh: async () => mocks.documents.get(handle.id.id),
    release: () => undefined,
  }),
}));
vi.mock("@/utils/files", async (original) => ({
  ...(await original<typeof import("@/utils/files")>()),
  applyFileBatch: mocks.applyFileBatch,
}));
vi.mock("@mantine/notifications", () => ({ notifications: { show: mocks.notify } }));

import AddLinesToRepertoireModal from "./AddLinesToRepertoireModal";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();
let restoreScrollIntoView: () => void;
beforeAll(() => {
  restoreScrollIntoView = stubScrollIntoView();
});
afterAll(() => restoreScrollIntoView());

function file(id: string, numGames: number, type = "repertoire"): FileMetadata {
  return {
    type: "file",
    handle: { id: { id }, kind: "fileWorkspace" },
    name: id,
    numGames,
    metadata: { type: type as FileMetadata["metadata"]["type"], tags: [] },
    lastModified: 1,
  };
}
const chapters = file("Black chapters", 3);
const tree = file("White tree", 1);
const own = file("Own tree", 1);
const game = file("A game", 4, "game");
const unreadable = { ...file("Unreadable", 2), readError: "io" } as FileMetadata;
const empty = file("Empty", 0);
const workspace = { id: { id: "workspace" }, kind: "fileWorkspace" } as const;
// The board is game 2 of "Black chapters".
const chapterTab = {
  value: "board",
  name: "Board",
  type: "analysis",
  gameOrigin: { kind: "file", file: chapters, gameNumber: 1 },
} as unknown as Tab;

/** The board: 1. Nf3 d5 played as White, with a section of its own file and its own Start. */
function board(orientation?: "white" | "black"): TreeState {
  const built = createTreeStore();
  built.getState().makeMoves({ payload: ["Nf3", "d5"] });
  const state = built.getState();
  return {
    ...defaultTree(),
    root: state.root,
    headers: {
      ...state.headers,
      event: "Analysis",
      start: [0],
      other: { Section: "Old section", Annotator: "Me" },
      ...(orientation ? { orientation } : {}),
    },
  };
}
let source = board("white");
const store = { getState: () => source } as unknown as StoreApi<TreeStoreState>;

function fileOf(trees: TreeState[]): RepertoireDocument {
  return buildDocument(
    "r1",
    trees.map((tree, index) => ({ index, stamp: `s${index}`, parsed: { tree, losses: [] } })),
    null,
    trees.length,
    100,
  );
}
function blackGame(): TreeState {
  const tree = defaultTree();
  tree.headers = { ...tree.headers, orientation: "black" };
  return tree;
}

let container: HTMLDivElement;
let root: Root;
const onClose = vi.fn();

async function render(tab: Tab, tabs: Tab[] = [tab]) {
  const atoms = createStore();
  atoms.set(fileWorkspaceAtom, workspace);
  atoms.set(tabsAtom, tabs);
  await act(async () => {
    root.render(
      <Provider store={atoms}>
        <MantineProvider>
          <AddLinesToRepertoireModal onClose={onClose} tab={tab} store={store} />
        </MantineProvider>
      </Provider>,
    );
  });
}

beforeEach(async () => {
  await initializeI18n();
  vi.clearAllMocks();
  mocks.listing.mockReturnValue({
    data: [chapters, tree, own, game, unreadable, empty],
    error: undefined,
    isLoading: false,
  });
  mocks.scanBlockingTabs.mockReturnValue([]);
  mocks.applyFileBatch.mockResolvedValue({ revision: "r2", stamps: [] });
  mocks.documents.clear();
  mocks.documents.set("White tree", fileOf([blackGame()]));
  mocks.documents.set("Empty", fileOf([]));
  source = board("white");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
function selectInput(label: string) {
  return Array.from(dialog().querySelectorAll<HTMLInputElement>("input")).find(
    (candidate) => candidate.labels?.[0]?.textContent === label,
  )!;
}

/** The options of the select labelled `label`, read from the listbox it controls. */
function optionsOf(label: string) {
  const listbox = document.getElementById(selectInput(label).getAttribute("aria-controls")!);
  return Array.from(listbox?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);
}

async function openSelect(label: string) {
  await act(async () => selectInput(label).click());
}

const options = (label: string) => optionsOf(label).map((option) => option.textContent);

async function pick(label: string, option: string) {
  await chooseSelectOption(selectInput(label), option);
  await act(async () => {});
}

const submit = () =>
  Array.from(dialog().querySelectorAll<HTMLButtonElement>("button")).find(
    (button) => button.textContent === "Add lines",
  )!;

const appended = () => mocks.applyFileBatch.mock.calls[0]?.[2]?.append?.[0] as string | undefined;

test("offers every readable repertoire file but the board's own, empty ones included; no game picker", async () => {
  await render(chapterTab);
  await openSelect("Repertoire");
  expect(options("Repertoire")).toEqual(["White tree", "Own tree", "Empty"]);
  expect(dialog().textContent).not.toContain("Chapter");
});

test("a repertoire's tree tab never offers its own file", async () => {
  const treeTab = {
    ...chapterTab,
    gameOrigin: { kind: "repertoireTree", file: chapters },
  } as unknown as Tab;
  await render(treeTab);
  await openSelect("Repertoire");
  expect(options("Repertoire")).toEqual(["White tree", "Own tree", "Empty"]);
});

test("the board is added as a new game in the repertoire's colour, without its section or Start (CR-3)", async () => {
  await render(chapterTab);
  expect(submit().disabled).toBe(true);
  await pick("Repertoire", "White tree");
  await act(async () => submit().click());
  expect(mocks.applyFileBatch).toHaveBeenCalledOnce();
  const [handle, revision, batch] = mocks.applyFileBatch.mock.calls[0];
  expect(handle).toEqual(tree.handle);
  expect(revision).toBe("r1");
  expect(batch.delete).toEqual([]);
  expect(batch.replace).toEqual([]);
  expect(batch.append).toHaveLength(1);
  expect(appended()).toContain('[Orientation "black"]');
  expect(appended()).toContain('[Annotator "Me"]');
  expect(appended()).not.toContain("Section");
  expect(appended()).not.toContain("[Start");
  expect(appended()).toContain("1. Nf3 d5");
  expect(mocks.notify).toHaveBeenCalledWith(
    expect.objectContaining({
      title: "Lines added",
      message: expect.stringContaining("Added to “White tree” as chapter 2."),
    }),
  );
  expect(onClose).toHaveBeenCalledOnce();
});

test("a target that shares its name with another file is offered and announced with its folder", async () => {
  const folder = (name: string, children: FileMetadata[]): Entry => ({
    type: "directory",
    handle: { id: { id: name }, kind: "fileWorkspace" },
    name,
    children,
    lastModified: 1,
  });
  // The other file of that name is the board's own, which is not offered.
  const ownChapters = { ...chapters, name: "White tree" };
  mocks.listing.mockReturnValue({
    data: [folder("Black", [ownChapters]), folder("White", [tree, empty])],
    error: undefined,
    isLoading: false,
  });
  await render(chapterTab);
  await openSelect("Repertoire");
  expect(options("Repertoire")).toEqual(["White / White tree", "Empty"]);
  await pick("Repertoire", "White / White tree");
  await act(async () => submit().click());
  expect(mocks.applyFileBatch.mock.calls[0][0]).toEqual(tree.handle);
  expect(mocks.notify).toHaveBeenCalledWith(
    expect.objectContaining({
      message: expect.stringContaining("Added to “White / White tree” as chapter 2."),
    }),
  );
});

test("a target without a coloured game takes the board's colour", async () => {
  source = board("black");
  await render(chapterTab);
  await pick("Repertoire", "Empty");
  await act(async () => submit().click());
  expect(appended()).toContain('[Orientation "black"]');
});

test("a target whose tree tab holds unsaved changes refuses in the dialog, naming it", async () => {
  const targetTree = {
    value: "target-tree",
    name: "White tree (tree)",
    type: "analysis",
    gameOrigin: { kind: "repertoireTree", file: tree },
  } as unknown as Tab;
  mocks.scanBlockingTabs.mockImplementation((tabs: Tab[]) =>
    tabs
      .filter((candidate) => candidate.value === "target-tree")
      .map((candidate) => ({ value: candidate.value, name: candidate.name })),
  );
  await render(chapterTab, [chapterTab, targetTree]);
  await pick("Repertoire", "White tree");
  await act(async () => submit().click());
  expect(mocks.applyFileBatch).not.toHaveBeenCalled();
  expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("White tree (tree)");
  expect(onClose).not.toHaveBeenCalled();
});

test("a game the native command refuses is named in the dialog", async () => {
  mocks.applyFileBatch.mockRejectedValueOnce({
    tag: "backend-error",
    category: "resource-limit",
    message: "too large",
    pgnBatch: { game: 1, reason: "tooLarge" },
  });
  await render(chapterTab);
  await pick("Repertoire", "White tree");
  await act(async () => submit().click());
  expect(dialog().querySelector('[role="alert"]')?.textContent).toBe(
    "Chapter 2 is larger than a chapter may be. Nothing was written.",
  );
});

test("a failed write is reported even after Cancel", async () => {
  let fail!: (cause: unknown) => void;
  mocks.applyFileBatch.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = reject;
      }),
  );
  await render(chapterTab);
  await pick("Repertoire", "White tree");
  await act(async () => submit().click());
  const cancel = Array.from(dialog().querySelectorAll<HTMLButtonElement>("button")).find(
    (button) => button.textContent === "Cancel",
  )!;
  await act(async () => cancel.click());
  await act(async () => fail({ tag: "backend-error", category: "io", message: "disk full" }));
  expect(mocks.notify).toHaveBeenCalledWith(
    expect.objectContaining({
      title: "Error",
      message: expect.stringContaining("The action could not be completed."),
    }),
  );
});

test("an uncertain outcome that arrives after the dialog is gone is still shown", async () => {
  let settle!: (cause: unknown) => void;
  mocks.applyFileBatch.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        settle = reject;
      }),
  );
  await render(chapterTab);
  await pick("Repertoire", "White tree");
  await act(async () => submit().click());
  await act(async () => root.render(null));
  await act(async () => settle({ tag: "backend-error", category: "durability", message: "fsync" }));
  expect(mocks.notify).toHaveBeenCalledWith(
    expect.objectContaining({
      color: "warning",
      message: "The change was saved, but the save could not be fully confirmed. Do not retry.",
    }),
  );
});

test("a target whose games carry no colour of their own takes the board's colour", async () => {
  // One usable game without a colour: the repertoire reads as white, but nothing says so.
  mocks.documents.set("White tree", fileOf([defaultTree()]));
  source = board("black");
  await render(chapterTab);
  await pick("Repertoire", "White tree");
  await act(async () => submit().click());
  expect(appended()).toContain('[Orientation "black"]');
});

test("an uncertain write closes the dialog, so it is not tried again", async () => {
  mocks.applyFileBatch.mockRejectedValueOnce({
    tag: "backend-error",
    category: "durability",
    message: "fsync",
  });
  await render(chapterTab);
  await pick("Repertoire", "White tree");
  await act(async () => submit().click());
  expect(onClose).toHaveBeenCalledOnce();
  expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ color: "warning" }));
});

test("a coloured game the repertoire cannot use gives no colour to follow", async () => {
  const lossy = blackGame();
  mocks.documents.set(
    "White tree",
    buildDocument(
      "r1",
      [{ index: 0, stamp: "s0", parsed: { tree: lossy, losses: ["x"] } }],
      null,
      1,
      10,
    ),
  );
  source = board("black");
  await render(chapterTab);
  await pick("Repertoire", "White tree");
  await act(async () => submit().click());
  expect(appended()).toContain('[Orientation "black"]');
});

test("a new game outside the tree is reported with a warning that stays", async () => {
  // The board starts after 1. e4; the target's tree starts from the standard position.
  const later = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
  const built = createTreeStore(undefined, defaultTree(later));
  built.getState().makeMoves({ payload: ["e5"] });
  source = {
    ...defaultTree(later),
    root: built.getState().root,
    headers: built.getState().headers,
  };
  const standard = createTreeStore();
  standard.getState().makeMoves({ payload: ["d4"] });
  mocks.documents.set(
    "White tree",
    fileOf([
      {
        ...defaultTree(),
        root: standard.getState().root,
        headers: { ...standard.getState().headers, orientation: "white" },
      },
    ]),
  );
  await render(chapterTab);
  await pick("Repertoire", "White tree");
  await act(async () => submit().click());
  expect(mocks.notify).toHaveBeenCalledWith(
    expect.objectContaining({
      color: "warning",
      autoClose: false,
      title: "Lines added",
      message: expect.stringContaining("1 chapter starts from another position"),
    }),
  );
});
