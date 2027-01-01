import { act, forwardRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Provider, createStore } from "jotai";
import { afterEach, expect, test, vi } from "vitest";
import { activeTabAtom, expandedDirectoriesAtom, fileWorkspaceAtom, tabsAtom } from "@/state/atoms";
import { workspaceListingToEntries, type Entry, type FileMetadata, type UsableEntry } from "./file";
import DirectoryTree, { childUnreadableMessage, type LibraryPeer } from "./DirectoryTree";
import { isHotkeySuppressed } from "@/utils/keyboardOwnership";
import { DATABASE_ROOT_KEY } from "@/components/library/databaseTree";
import { registerDatabaseDropTargets } from "@/components/library/dropTargets";
import { stubScrollIntoView } from "@/tests/scrollIntoView";
import { ctrlClick, dragOnto, wheelClick } from "@/tests/pointer";
import type { ErrorCategory, WorkspaceEntry } from "@/bindings";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import german from "@/translation/de-DE.json";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  notify: vi.fn(),
  openFile: vi.fn(),
  drawRow: vi.fn<(name: string | undefined) => void>(),
  translate: vi.fn((key: string) => key),
}));

vi.mock("@mantine/core", () => ({
  Badge: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  Box: forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement> & { pl?: number }>(
    ({ children, pl: _pl, ...props }, ref) => {
      if (props.role === "treeitem") mocks.drawRow(props["aria-label"]);
      return (
        <div ref={ref} {...props}>
          {children}
        </div>
      );
    },
  ),
  Group: ({
    children,
    "data-tooltip": hint,
  }: {
    children: React.ReactNode;
    "data-tooltip"?: string;
  }) => <div data-tooltip={hint}>{children}</div>,
  Text: ({
    children,
    inherit: _inherit,
    fw: _fw,
    c: _c,
    ...props
  }: React.HTMLAttributes<HTMLSpanElement> & { inherit?: boolean; fw?: number; c?: string }) => (
    <span {...props}>{children}</span>
  ),
}));
vi.mock("lucide-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lucide-react")>()),
  Database: () => null,
  FileText: () => null,
  Folder: () => null,
  FolderOpen: () => null,
  FolderSymlink: (props: { "aria-hidden"?: boolean }) => <svg aria-hidden={props["aria-hidden"]} />,
  Trash2: () => null,
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: mocks.translate }) }));
vi.mock("@/components/common/IconAction", () => ({
  IconAction: ({
    label,
    children,
    color: _color,
    variant: _variant,
    size: _size,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & {
    label: string;
    color?: string;
    variant?: string;
    size?: string | number;
  }) => (
    <button aria-label={label} {...props}>
      {children}
    </button>
  ),
}));
vi.mock("@/utils/openFile", () => ({ openFile: mocks.openFile }));
vi.mock("@/components/files/notifyError", () => ({ notifyUnlessCancelled: mocks.notify }));
// The label reads the file's document; the tree only decides which rows carry it.
vi.mock("@/components/library/TrainingPauseLabel", () => ({
  default: ({ handle }: { handle: { id: { id: string } } }) => (
    <span data-pause-label={handle.id.id} />
  ),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

test("verified count failures lose their row handles while counted sidecar failures stay openable", () => {
  const workspace = handle("count-root");
  const entries = workspaceListingToEntries(
    {
      entries: [
        {
          handle: handle("prepared-parent"),
          name: "Folder",
          kind: "directory",
          metadata: null,
          gameCount: null,
          lastModified: 0n,
          readError: null,
          children: [
            {
              handle: handle("failed-count"),
              name: "Failed",
              kind: "file",
              children: [],
              metadata: { type: "other", tags: [] },
              gameCount: null,
              lastModified: 0n,
              readError: "io",
            },
            {
              handle: handle("counted"),
              name: "Counted",
              kind: "file",
              children: [],
              metadata: { type: "other", tags: [] },
              gameCount: 1,
              lastModified: 0n,
              readError: "invalid-input",
            },
          ],
        },
      ],
      unread: [
        {
          name: "Unverified",
          kind: "file",
          category: "permission",
          parent: handle("prepared-parent"),
        },
      ],
    },
    workspace,
  );
  expect(entries[0].type).toBe("directory");
  if (entries[0].type !== "directory") throw new Error("Expected directory");
  expect(entries[0].children).toEqual([
    { type: "unreadable", name: "Failed", category: "io", key: "prepared-parent:unread:0" },
    expect.objectContaining({
      type: "file",
      handle: handle("counted"),
      numGames: 1,
      readError: "invalid-input",
    }),
    {
      type: "unreadable",
      name: "Unverified",
      category: "permission",
      key: "prepared-parent:unread:1",
    },
  ]);
});

test("the top folder of own online games is shown and found by its German name, every other folder by its name on disk", async () => {
  mocks.translate.mockImplementation((key: string) =>
    key === "Library.Folders.OnlineGames" ? german.translation["Library.Folders.OnlineGames"] : key,
  );
  const nativeFolder = (id: string, name: string, children: WorkspaceEntry[] = []) => ({
    handle: handle(id),
    name,
    kind: "directory" as const,
    metadata: null,
    gameCount: null,
    lastModified: 0n,
    readError: null,
    children,
  });
  const files = workspaceListingToEntries(
    {
      entries: [
        nativeFolder("own", "Online games", [nativeFolder("nested", "Online games")]),
        nativeFolder("opponents", "Opponents"),
      ],
      unread: [
        { name: "Online games", kind: "directory", category: "permission", parent: null },
        { name: "Online games", kind: "file", category: "permission", parent: null },
        {
          name: "Online games",
          kind: "directory",
          category: "permission",
          parent: handle("opponents"),
        },
      ],
    },
    handle("german-root"),
  );
  const store = createStore();
  store.set(fileWorkspaceAtom, handle("german-root"));
  store.set(expandedDirectoriesAtom, [
    fileWorkspaceKey(handle("own")),
    fileWorkspaceKey(handle("opponents")),
  ]);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const shown = async (search: string) => {
    await act(async () =>
      root.render(
        <Provider store={store}>
          <DirectoryTree
            files={files}
            selectedFile={null}
            setSelectedFile={vi.fn()}
            onRequestDelete={vi.fn()}
            search={search}
            filter=""
          />
        </Provider>,
      ),
    );
    return treeitems().map((row) => row.getAttribute("aria-label"));
  };
  expect(await shown("")).toEqual([
    "Opponents",
    // An unreadable folder below the top, and a top file of that name.
    "Online games",
    "Online games",
    // The app's own folder comes last, one that could not be read too.
    "Online-Partien",
    "Online games",
    "Online-Partien",
  ]);
  expect(item("Online-Partien").textContent).toContain("Online-Partien");
  expect(item("Online-Partien").textContent).not.toContain("Online games");
  expect(await shown("partien")).toEqual(["Online-Partien", "Online-Partien"]);
});

test("unread siblings with colliding display names keep separate focus and no file actions", async () => {
  const workspace = handle("unread-root");
  const entries = workspaceListingToEntries(
    {
      entries: [],
      unread: [
        { name: "�.pgn", kind: "file", category: "permission", parent: null },
        { name: "�.pgn", kind: "file", category: "permission", parent: null },
      ],
    },
    workspace,
  );
  expect(entries.map((entry) => entry.type === "unreadable" && entry.key)).toEqual([
    "unread-root:unread:0",
    "unread-root:unread:1",
  ]);
  expect(entries.every((entry) => !("handle" in entry))).toBe(true);
  const store = createStore();
  store.set(expandedDirectoriesAtom, []);
  const selected = vi.fn();
  const moved = vi.fn();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <Provider store={store}>
        <DirectoryTree
          files={[...entries, rootFile]}
          selectedFile={null}
          setSelectedFile={selected}
          onRequestDelete={vi.fn()}
          onRequestMove={moved}
          search=""
          filter=""
        />
      </Provider>,
    ),
  );
  const rows = treeitems();
  expect(rows).toHaveLength(3);
  for (const row of rows.slice(0, 2)) {
    expect(row.textContent).toContain("�.pgn");
    expect(row.textContent).toContain("Files.ChildUnreadable.Permission");
    expect(row.textContent).not.toContain("Common.ConfirmationError.unexpected");
    await dragOnto(row, rows[2], () => expect(dragPreview()).toBeNull());
    expect(row.querySelector("button")).toBeNull();
    await key(row, "Enter");
    await key(row, "m");
    act(() => row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
  }
  expect(selected).not.toHaveBeenCalled();
  expect(moved).not.toHaveBeenCalled();
  expect(mocks.openFile).not.toHaveBeenCalled();
  act(() => rows[0].focus());
  await key(rows[0], "ArrowDown");
  expect(document.activeElement).toBe(rows[1]);
  await key(rows[1], "ArrowDown");
  expect(document.activeElement).toBe(rows[2]);
  await key(rows[2], "Enter");
  expect(mocks.openFile).toHaveBeenCalledWith(rootFile, expect.anything());
});

test.each<[ErrorCategory, string]>([
  ["permission", "Files.ChildUnreadable.Permission"],
  ["invalid-input", "Files.ChildUnreadable.Invalid"],
  ["parsing", "Files.ChildUnreadable.Invalid"],
  ["resource-limit", "Files.ChildUnreadable.TooLarge"],
  ["io", "Files.ChildUnreadable.Title"],
  ["durability", "Files.ChildUnreadable.Title"],
  ["missing-resource", "Files.ChildUnreadable.Title"],
])("file child category %s selects %s", (category, key) => {
  expect(childUnreadableMessage(category, (value) => value)).toBe(key);
});

test("an invalid sidecar shows the file-child sentence and keeps its file openable", async () => {
  const store = createStore();
  const file: Entry = { ...rootFile, readError: "invalid-input" };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <Provider store={store}>
        <DirectoryTree
          files={[file]}
          selectedFile={null}
          setSelectedFile={vi.fn()}
          onRequestDelete={vi.fn()}
          search=""
          filter=""
        />
      </Provider>,
    ),
  );
  const row = item("Root");
  expect(row.textContent).toContain("Files.ChildUnreadable.Invalid");
  expect(row.textContent).not.toContain("Common.ConfirmationError.unexpected");
  await dragOnto(row, null, () => expect(dragPreview()?.textContent).toContain("Root"));
  await key(row, "Enter");
  expect(mocks.openFile).toHaveBeenCalledWith(file, expect.anything());
});

const handle = (id: string) => ({ id: { id }, kind: "fileWorkspace" }) as UsableEntry["handle"];
const directory: Entry = {
  type: "directory",
  handle: handle("opaque-folder"),
  name: "Folder",
  lastModified: 1,
  children: [
    {
      type: "file",
      handle: handle("opaque-child"),
      name: "Child",
      numGames: 1,
      metadata: { type: "game", tags: [] },
      lastModified: 1,
    },
  ],
};
const rootFile: FileMetadata = {
  type: "file",
  handle: handle("opaque-root-file"),
  name: "Root",
  numGames: 3,
  metadata: { type: "game", tags: [] },
  lastModified: 1,
};

let root: Root;
let container: HTMLDivElement;

function treeitems() {
  return [...container.querySelectorAll<HTMLElement>('[role="treeitem"]')];
}
function item(name: string) {
  return treeitems().find((element) => element.getAttribute("aria-label") === name)!;
}
const dragPreview = () => document.body.querySelector<HTMLElement>("body > [inert]");
async function key(element: HTMLElement, value: string, modifiers: KeyboardEventInit = {}) {
  await act(async () => {
    element.dispatchEvent(
      new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true, ...modifiers }),
    );
  });
}

afterEach(async () => {
  vi.clearAllMocks();
  mocks.translate.mockImplementation((key: string) => key);
  await act(async () => root?.unmount());
  container?.remove();
});

test("supports ARIA-tree roving focus, keyboard expansion, selection, and opaque handles", async () => {
  const store = createStore();
  store.set(fileWorkspaceAtom, handle("tree-workspace-one"));
  store.set(expandedDirectoriesAtom, []);
  store.set(tabsAtom, []);
  store.set(activeTabAtom, null);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  const onRequestDelete = vi.fn();
  function Harness() {
    const [selected, setSelected] = useState<Entry | null>(null);
    return (
      <Provider store={store}>
        <DirectoryTree
          files={[directory, rootFile]}
          selectedFile={selected}
          setSelectedFile={setSelected}
          onRequestDelete={onRequestDelete}
          search=""
          filter=""
        />
      </Provider>
    );
  }
  await act(async () => root.render(<Harness />));

  expect(treeitems()).toHaveLength(2);
  expect(treeitems().map((element) => element.tabIndex)).toEqual([0, -1]);
  expect(container.querySelector('[role="tree"]')?.getAttribute("aria-label")).toBe("Files.Title");
  expect(container.querySelectorAll('button[aria-label="Common.Delete"]')).toHaveLength(2);
  act(() => {
    container.querySelectorAll<HTMLButtonElement>('button[aria-label="Common.Delete"]')[1].click();
  });
  expect(onRequestDelete).toHaveBeenCalledWith(rootFile);
  onRequestDelete.mockClear();
  const folderDelete = container.querySelectorAll<HTMLButtonElement>(
    'button[aria-label="Common.Delete"]',
  )[0];
  for (const keyName of ["Enter", " "]) {
    await key(folderDelete, keyName);
    act(() => folderDelete.click());
  }
  expect(onRequestDelete).toHaveBeenCalledTimes(2);
  expect(onRequestDelete).toHaveBeenLastCalledWith(directory);
  expect(item("Folder").getAttribute("aria-expanded")).toBe("false");
  expect(mocks.openFile).not.toHaveBeenCalled();
  expect(container.textContent).not.toContain("opaque-folder");
  expect(container.textContent).not.toContain("opaque-child");

  let folder = item("Folder");
  act(() => folder.focus());
  await key(folder, "ArrowRight");
  folder = item("Folder");
  expect(folder.getAttribute("aria-expanded")).toBe("true");
  expect(treeitems()).toHaveLength(3);
  await key(folder, "ArrowRight");
  expect(document.activeElement).toBe(item("Child"));
  await key(item("Child"), "ArrowDown");
  expect(treeitems().map((element) => element.tabIndex)).toEqual([-1, -1, 0]);
  expect(document.activeElement).toBe(item("Root"));
  await key(item("Root"), "ArrowUp");
  expect(document.activeElement).toBe(item("Child"));
  await key(item("Child"), "ArrowLeft");
  expect(document.activeElement).toBe(item("Folder"));
  await key(item("Folder"), "ArrowLeft");
  expect(folder.getAttribute("aria-expanded")).toBe("false");
  await key(folder, "End");
  expect(document.activeElement).toBe(item("Root"));
  await key(item("Root"), "Home");
  expect(document.activeElement).toBe(item("Folder"));
  await key(folder, "Enter");
  expect(folder.getAttribute("aria-selected")).toBe("true");
  expect(folder.getAttribute("aria-expanded")).toBe("true");
  await key(folder, " ");
  expect(folder.getAttribute("aria-expanded")).toBe("false");
  expect(folder.getAttribute("aria-selected")).toBe("false");
  act(() => folder.click());
  expect(folder.getAttribute("aria-selected")).toBe("true");
  act(() => folder.click());
  expect(folder.getAttribute("aria-expanded")).toBe("false");
  expect(folder.getAttribute("aria-selected")).toBe("false");
  act(() => folder.click());
  await key(folder, "ArrowLeft");
  expect(folder.getAttribute("aria-selected")).toBe("false");
  expect(treeitems().filter((element) => element.tabIndex === 0)).toHaveLength(1);
});

test("closing a folder gives up a nested folder's selection, even when a search hides it", async () => {
  const store = createStore();
  store.set(fileWorkspaceAtom, handle("tree-workspace-nested"));
  store.set(expandedDirectoriesAtom, []);
  store.set(tabsAtom, []);
  store.set(activeTabAtom, null);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const inner: Entry = {
    type: "directory",
    handle: handle("opaque-inner"),
    name: "Inner",
    lastModified: 1,
    children: [],
  };
  const outer: Entry = {
    type: "directory",
    handle: handle("opaque-outer"),
    name: "Outer",
    lastModified: 1,
    children: [inner],
  };
  const other: Entry = {
    type: "directory",
    handle: handle("opaque-other"),
    name: "Other",
    lastModified: 1,
    children: [],
  };
  const selections: (Entry | null)[] = [];
  function Harness({ search }: { search: string }) {
    const [selected, setSelected] = useState<Entry | null>(null);
    selections.push(selected);
    return (
      <Provider store={store}>
        <DirectoryTree
          files={[outer, other, rootFile]}
          selectedFile={selected}
          setSelectedFile={setSelected}
          onRequestDelete={vi.fn()}
          search={search}
          filter=""
        />
      </Provider>
    );
  }
  await act(async () => root.render(<Harness search="" />));
  act(() => item("Outer").click());
  act(() => item("Inner").click());
  expect(item("Inner").getAttribute("aria-selected")).toBe("true");
  act(() => item("Outer").click());
  expect(selections.at(-1)).toBeNull();

  // Inner kept its own expansion, so it takes one click to close and one to open and select.
  act(() => item("Outer").click());
  act(() => item("Inner").click());
  act(() => item("Inner").click());
  expect(selections.at(-1)?.name).toBe("Inner");
  await act(async () => root.render(<Harness search="Outer" />));
  expect(treeitems().map((element) => element.getAttribute("aria-label"))).toEqual(["Outer"]);
  act(() => item("Outer").click());
  expect(selections.at(-1)).toBeNull();

  // An open sibling folder's selection is not this folder's to give up.
  act(() => item("Outer").click());
  await act(async () => root.render(<Harness search="" />));
  act(() => item("Other").click());
  act(() => item("Outer").click());
  expect(item("Outer").getAttribute("aria-expanded")).toBe("false");
  expect(selections.at(-1)?.name).toBe("Other");
});

test("filters the visible navigation model and opens a filtered file with Enter", async () => {
  const store = createStore();
  store.set(fileWorkspaceAtom, handle("tree-workspace-two"));
  store.set(expandedDirectoriesAtom, []);
  store.set(tabsAtom, []);
  store.set(activeTabAtom, null);
  mocks.openFile.mockResolvedValue(undefined);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  function Harness() {
    const [selected, setSelected] = useState<Entry | null>(null);
    return (
      <Provider store={store}>
        <DirectoryTree
          files={[directory, rootFile]}
          selectedFile={selected}
          setSelectedFile={setSelected}
          onRequestDelete={vi.fn()}
          search="child"
          filter="game"
        />
      </Provider>
    );
  }
  await act(async () => root.render(<Harness />));

  const folder = item("Folder");
  act(() => folder.focus());
  await key(folder, "ArrowRight");
  expect(treeitems().map((element) => element.getAttribute("aria-label"))).toEqual([
    "Folder",
    "Child",
  ]);
  expect(document.activeElement).toBe(item("Child"));

  mocks.openFile.mockResolvedValueOnce("tab-id");
  await key(item("Child"), "Enter");
  expect(mocks.openFile).toHaveBeenCalledTimes(1);
  expect(mocks.openFile).toHaveBeenCalledWith(directory.children[0], expect.anything());
  expect(mocks.navigate).toHaveBeenCalledWith({ to: "/" });

  mocks.openFile.mockClear();
  mocks.navigate.mockClear();
  let resolveOpen: (value: string | null) => void = () => undefined;
  mocks.openFile.mockReturnValueOnce(new Promise((resolve) => (resolveOpen = resolve)));
  await act(async () => {
    item("Child").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
  expect(mocks.openFile).toHaveBeenCalledTimes(1);
  expect(mocks.openFile).toHaveBeenLastCalledWith(directory.children[0], expect.anything());
  expect(mocks.navigate).not.toHaveBeenCalled();
  await act(async () => resolveOpen(null));
  expect(mocks.navigate).not.toHaveBeenCalled();

  mocks.openFile.mockRejectedValueOnce(new Error("parse failed"));
  await act(async () => {
    item("Child").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await Promise.resolve();
  });
  expect(mocks.openFile).toHaveBeenCalledTimes(2);
  expect(mocks.navigate).not.toHaveBeenCalled();
  expect(mocks.notify).toHaveBeenCalledWith("Common.Error", expect.any(Error));
});

test("file click pairs retain their first identity, support successive pairs and explicit activation", async () => {
  const store = createStore();
  store.set(expandedDirectoriesAtom, []);
  const other: FileMetadata = { ...rootFile, handle: handle("other-file") };
  mocks.openFile.mockResolvedValue("tab-id");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  function Harness() {
    const [selected, setSelected] = useState<Entry | null>(null);
    return (
      <Provider store={store}>
        <DirectoryTree
          files={[rootFile, other]}
          selectedFile={selected}
          setSelectedFile={setSelected}
          onRequestDelete={vi.fn()}
          search=""
          filter=""
        />
      </Provider>
    );
  }
  await act(async () => root.render(<Harness />));
  const mouse = async (index: number, type: string, detail: number) => {
    await act(async () =>
      treeitems()[index].dispatchEvent(new MouseEvent(type, { bubbles: true, detail })),
    );
  };
  const selected = () => treeitems().map((row) => row.getAttribute("aria-selected"));

  // Equal display names must not stand in for file identity across a mismatched pair.
  await mouse(0, "click", 1);
  await mouse(1, "click", 2);
  await mouse(1, "dblclick", 2);
  expect(mocks.openFile).not.toHaveBeenCalled();
  expect(selected()).toEqual(["true", "false"]);

  // A fresh pair can select and open the other file after the refused gesture.
  await mouse(1, "click", 1);
  await mouse(1, "click", 2);
  await mouse(1, "dblclick", 2);
  expect(mocks.openFile).toHaveBeenCalledTimes(1);
  expect(mocks.openFile).toHaveBeenLastCalledWith(other, expect.anything());
  expect(mocks.navigate).toHaveBeenCalledWith({ to: "/" });

  // Native click counts can continue through successive pairs without resetting to one.
  await mouse(0, "click", 3);
  await mouse(0, "click", 4);
  await mouse(0, "dblclick", 4);
  expect(mocks.openFile).toHaveBeenCalledTimes(2);
  expect(mocks.openFile).toHaveBeenLastCalledWith(rootFile, expect.anything());
  expect(selected()).toEqual(["true", "false"]);

  await mouse(1, "click", 0);
  expect(selected()).toEqual(["false", "true"]);
  expect(mocks.openFile).toHaveBeenCalledTimes(2);
  await key(treeitems()[0], "Enter");
  expect(mocks.openFile).toHaveBeenCalledTimes(3);
  expect(mocks.openFile).toHaveBeenLastCalledWith(rootFile, expect.anything());
  expect(selected()).toEqual(["true", "false"]);
});

test("a matching folder name under a type filter requires a matching descendant", async () => {
  const store = createStore();
  store.set(fileWorkspaceAtom, handle("tree-workspace-filter"));
  store.set(expandedDirectoriesAtom, []);
  store.set(tabsAtom, []);
  store.set(activeTabAtom, null);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  const child: Entry = {
    ...rootFile,
    name: "Caro line",
    metadata: { type: "repertoire", tags: [] },
  };
  const folder: Entry = { ...directory, name: "Caro prep", children: [child] };
  function Harness({ files }: { files: Entry[] }) {
    const [selected, setSelected] = useState<Entry | null>(null);
    return (
      <Provider store={store}>
        <DirectoryTree
          files={files}
          selectedFile={selected}
          setSelectedFile={setSelected}
          onRequestDelete={vi.fn()}
          search="caro"
          filter="game"
        />
      </Provider>
    );
  }
  await act(async () => root.render(<Harness files={[folder]} />));

  expect(item("Caro prep")).toBeUndefined();
  expect(treeitems()).toHaveLength(0);

  const matchingFolder: Entry = {
    ...folder,
    children: [{ ...child, metadata: { type: "game", tags: [] } }],
  };
  await act(async () => root.render(<Harness files={[matchingFolder]} />));
  expect(treeitems().map((element) => element.getAttribute("aria-label"))).toEqual([
    "Caro prep",
    "Caro line",
  ]);
});

test("a search or type filter shows matches in closed folders and leaves the stored folders alone", async () => {
  const store = createStore();
  store.set(fileWorkspaceAtom, handle("tree-workspace-search-open"));
  store.set(expandedDirectoriesAtom, []);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const databaseToggle = vi.fn();
  const databaseFolder = (open: boolean): LibraryPeer => ({
    type: "databaseFolder",
    key: "db-folder",
    name: "Database folder",
    depth: 0,
    open,
    empty: false,
    parentKey: null,
    blockedKeys: ["db-folder"],
    onToggle: databaseToggle,
    onNewFolder: vi.fn(),
    onRename: vi.fn(),
    onMove: vi.fn(),
    onDelete: vi.fn(),
  });
  let selection: Entry | null = null;
  function Harness({
    search = "",
    filter = "",
    files = [directory, rootFile],
    peers,
  }: {
    search?: string;
    filter?: string;
    files?: Entry[];
    peers?: LibraryPeer[];
  }) {
    const [selected, setSelected] = useState<Entry | null>(null);
    selection = selected;
    return (
      <Provider store={store}>
        <DirectoryTree
          files={files}
          selectedFile={selected}
          setSelectedFile={setSelected}
          onRequestDelete={vi.fn()}
          search={search}
          filter={filter}
          peers={peers}
        />
      </Provider>
    );
  }
  const names = () => treeitems().map((element) => element.getAttribute("aria-label"));
  const stored = () => store.get(expandedDirectoriesAtom);

  await act(async () => root.render(<Harness filter="game" />));
  expect(names()).toEqual(["Folder", "Child", "Root"]);
  await act(async () => root.render(<Harness search="child" />));
  expect(names()).toEqual(["Folder", "Child"]);
  expect(item("Folder").getAttribute("aria-expanded")).toBe("true");

  // Activating the folder selects it; it neither closes, nor stores a state, nor deselects.
  for (let press = 0; press < 2; press += 1) {
    act(() => item("Folder").click());
    expect(selection).toMatchObject({ name: "Folder" });
    await key(item("Folder"), "Enter");
    expect(selection).toMatchObject({ name: "Folder" });
  }
  act(() => item("Folder").focus());
  await key(item("Folder"), "ArrowLeft");
  expect(selection).toMatchObject({ name: "Folder" });
  expect(names()).toEqual(["Folder", "Child"]);
  expect(stored()).toEqual([]);

  // Left cannot close a nested folder either, so it walks to the parent.
  const outer: Entry = {
    type: "directory",
    handle: handle("opaque-outer"),
    name: "Outer",
    lastModified: 1,
    children: [directory],
  };
  await act(async () => root.render(<Harness search="child" files={[outer]} />));
  expect(names()).toEqual(["Outer", "Folder", "Child"]);
  act(() => item("Folder").focus());
  await key(item("Folder"), "ArrowLeft");
  expect(document.activeElement).toBe(item("Outer"));
  expect(names()).toEqual(["Outer", "Folder", "Child"]);
  expect(stored()).toEqual([]);

  // A database folder is held open the same way; its page state is not toggled either.
  await act(async () => root.render(<Harness search="child" peers={[databaseFolder(true)]} />));
  act(() => item("Database folder").click());
  await key(item("Database folder"), "ArrowLeft");
  expect(databaseToggle).not.toHaveBeenCalled();

  await act(async () => root.render(<Harness peers={[databaseFolder(true)]} />));
  expect(names()).toEqual(["Folder", "Root", "Database folder"]);
  expect(item("Folder").getAttribute("aria-expanded")).toBe("false");
  expect(stored()).toEqual([]);
  act(() => item("Database folder").click());
  expect(databaseToggle).toHaveBeenCalledTimes(1);
});

test("a focused row leaves app shortcuts to their document listeners and keeps its own keys", async () => {
  const store = createStore();
  store.set(expandedDirectoriesAtom, []);
  const onRequestMove = vi.fn();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <Provider store={store}>
        <DirectoryTree
          files={[directory, rootFile]}
          selectedFile={null}
          setSelectedFile={vi.fn()}
          onRequestDelete={vi.fn()}
          onRequestMove={onRequestMove}
          search=""
          filter=""
        />
      </Provider>,
    ),
  );
  // As the app's hotkeys do: a key the focused widget handles itself is ignored.
  const reached: string[] = [];
  const listener = (event: KeyboardEvent) => {
    if (!isHotkeySuppressed(event, null)) reached.push(event.key);
  };
  document.addEventListener("keydown", listener);
  try {
    act(() => item("Folder").focus());
    await key(item("Folder"), "t", { ctrlKey: true });
    await key(item("Folder"), "F11");
    expect(reached).toEqual(["t", "F11"]);

    reached.length = 0;
    for (const modifier of ["ctrlKey", "altKey", "metaKey"])
      await key(item("Folder"), "m", { [modifier]: true });
    await key(item("Folder"), "ArrowDown", { ctrlKey: true });
    expect(onRequestMove).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(item("Folder"));
    expect(reached).toEqual(["m", "m", "m", "ArrowDown"]);

    reached.length = 0;
    await key(item("Folder"), "ArrowDown");
    expect(document.activeElement).toBe(item("Root"));
    await key(item("Root"), "m");
    expect(onRequestMove).toHaveBeenCalledWith(rootFile);
    // The M key of a Russian keyboard
    await key(item("Root"), "ь", { code: "KeyM" });
    expect(onRequestMove).toHaveBeenCalledTimes(2);
    expect(reached).toEqual([]);
  } finally {
    document.removeEventListener("keydown", listener);
  }
});

test("routes context, M, and pointer drag move intents with opaque entry handles", async () => {
  const store = createStore();
  store.set(expandedDirectoriesAtom, []);
  store.set(tabsAtom, []);
  store.set(activeTabAtom, null);
  const onRequestMove = vi.fn();
  const onMove = vi.fn();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  function Harness() {
    const [selected, setSelected] = useState<Entry | null>(null);
    return (
      <Provider store={store}>
        <DirectoryTree
          files={[directory, rootFile]}
          selectedFile={selected}
          setSelectedFile={setSelected}
          onRequestDelete={vi.fn()}
          onRequestMove={onRequestMove}
          onMove={onMove}
          search=""
          filter=""
        />
      </Provider>
    );
  }
  await act(async () => root.render(<Harness />));

  const rootMove = item("Root").querySelector<HTMLButtonElement>('button[aria-label="Files.Move"]');
  expect(rootMove).not.toBeNull();
  // An icon-sized button clips text; the name lives in the label, the child is a glyph.
  expect(rootMove?.textContent).toBe("");
  expect(rootMove?.querySelector("svg[aria-hidden]")).not.toBeNull();
  act(() => rootMove?.click());
  expect(onRequestMove).toHaveBeenCalledWith(rootFile);
  onRequestMove.mockClear();
  const source = item("Root");
  act(() => source.focus());
  await key(source, "m");
  expect(onRequestMove).toHaveBeenCalledWith(rootFile);

  await dragOnto(source, item("Folder"), () => {
    expect(dragPreview()?.textContent).toContain("Root");
    expect(item("Folder").hasAttribute("data-drop-highlight")).toBe(true);
  });
  expect(dragPreview()).toBeNull();
  expect(item("Folder").hasAttribute("data-drop-highlight")).toBe(false);
  expect(onMove).toHaveBeenCalledTimes(1);
  expect(onMove).toHaveBeenCalledWith(rootFile, directory);

  // Releasing over a file or nothing moves nothing.
  onMove.mockClear();
  await dragOnto(item("Root"), item("Root"));
  await dragOnto(item("Root"), null);
  expect(onMove).not.toHaveBeenCalled();
});

test("a folder drags onto another folder but not onto itself", async () => {
  const store = createStore();
  store.set(expandedDirectoriesAtom, []);
  const other: Entry = { ...directory, handle: handle("other-folder"), name: "Other" };
  const onMove = vi.fn();
  const selected = vi.fn();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <Provider store={store}>
        <DirectoryTree
          files={[directory, other]}
          selectedFile={null}
          setSelectedFile={selected}
          onRequestDelete={vi.fn()}
          onMove={onMove}
          search=""
          filter=""
        />
      </Provider>,
    ),
  );

  await dragOnto(item("Folder"), item("Folder"), () =>
    expect(item("Folder").hasAttribute("data-drop-highlight")).toBe(false),
  );
  expect(onMove).not.toHaveBeenCalled();
  // The click that ends a drag does not open or select the folder.
  act(() => {
    item("Folder").dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  });
  expect(selected).not.toHaveBeenCalled();

  await dragOnto(item("Folder"), item("Other"));
  expect(onMove).toHaveBeenCalledExactlyOnceWith(directory, other);

  onMove.mockClear();
  await dragOnto(item("Folder"), item("Other"), async () => {
    await key(item("Folder"), "Escape");
    expect(dragPreview()).toBeNull();
  });
  expect(onMove).not.toHaveBeenCalled();
});

test("a file drags onto an eligible database, unless it is a linked collection source", async () => {
  const store = createStore();
  store.set(expandedDirectoriesAtom, []);
  const linked: FileMetadata = { ...rootFile, handle: handle("linked-source"), name: "Linked" };
  const target = {
    key: "db",
    database: { id: { id: "db" }, kind: "database" as const },
    title: "Games",
    eligible: true,
  };
  const onCopyFile = vi.fn();
  const onMove = vi.fn();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <Provider store={store}>
        <DirectoryTree
          files={[directory, rootFile, linked]}
          selectedFile={null}
          setSelectedFile={vi.fn()}
          onRequestDelete={vi.fn()}
          onMove={onMove}
          onCopyFile={onCopyFile}
          isCollectionSource={(file) => file.name === "Linked"}
          peers={[
            {
              type: "database",
              key: "db",
              name: "Games",
              selected: false,
              content: <span>Games</span>,
            },
          ]}
          search=""
          filter=""
        />
      </Provider>,
    ),
  );
  const database = () => item("Games");
  let unregister = registerDatabaseDropTargets([target]);
  try {
    await dragOnto(item("Root"), database().firstElementChild, () =>
      expect(database().hasAttribute("data-drop-highlight")).toBe(true),
    );
    expect(database().hasAttribute("data-drop-highlight")).toBe(false);
    expect(onCopyFile).toHaveBeenCalledExactlyOnceWith(rootFile, target);

    onCopyFile.mockClear();
    for (const source of ["Linked", "Folder"]) {
      await dragOnto(item(source), database(), () =>
        expect(database().hasAttribute("data-drop-highlight")).toBe(false),
      );
    }
    unregister();
    unregister = registerDatabaseDropTargets([{ ...target, eligible: false }]);
    await dragOnto(item("Root"), database(), () =>
      expect(database().hasAttribute("data-drop-highlight")).toBe(false),
    );
    // A database row is a target only; it starts no drag.
    await dragOnto(database(), item("Folder"), () => expect(dragPreview()).toBeNull());
    expect(onCopyFile).not.toHaveBeenCalled();
    expect(onMove).not.toHaveBeenCalled();
  } finally {
    unregister();
  }
});

test("a row relisted away during its drag is neither moved nor imported", async () => {
  const store = createStore();
  store.set(expandedDirectoriesAtom, []);
  const onMove = vi.fn();
  const onCopyFile = vi.fn();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const render = (files: Entry[]) =>
    act(async () =>
      root.render(
        <Provider store={store}>
          <DirectoryTree
            files={files}
            selectedFile={null}
            setSelectedFile={vi.fn()}
            onRequestDelete={vi.fn()}
            onMove={onMove}
            onCopyFile={onCopyFile}
            peers={[
              {
                type: "database",
                key: "db",
                name: "Games",
                selected: false,
                content: <span>Games</span>,
              },
            ]}
            search=""
            filter=""
          />
        </Provider>,
      ),
    );
  const unregister = registerDatabaseDropTargets([
    {
      key: "db",
      database: { id: { id: "db" }, kind: "database" },
      title: "Games",
      eligible: true,
    },
  ]);
  try {
    for (const target of ["Folder", "Games"]) {
      await render([directory, rootFile]);
      await dragOnto(item("Root"), item(target), async () => {
        expect(item(target).hasAttribute("data-drop-highlight")).toBe(true);
        await render([directory]);
        expect(item("Root")).toBeUndefined();
      });
    }
    expect(onMove).not.toHaveBeenCalled();
    expect(onCopyFile).not.toHaveBeenCalled();
  } finally {
    unregister();
  }
});

test("a drag resting near the edge of the tree's scroll container scrolls it", async () => {
  const store = createStore();
  store.set(expandedDirectoriesAtom, []);
  let pending: FrameRequestCallback | undefined;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    pending = callback;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => (pending = undefined));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <Provider store={store}>
        <div data-drag-scroll>
          <DirectoryTree
            files={[directory, rootFile]}
            selectedFile={null}
            setSelectedFile={vi.fn()}
            onRequestDelete={vi.fn()}
            search=""
            filter=""
          />
        </div>
      </Provider>,
    ),
  );
  const scroller = container.querySelector<HTMLElement>("[data-drag-scroll]")!;
  // The drag rests at y = 10, inside the container's top edge zone.
  scroller.getBoundingClientRect = () => DOMRect.fromRect({ width: 300, height: 400 });
  scroller.scrollTop = 100;
  try {
    await dragOnto(item("Root"), null, () => {
      act(() => pending!(0));
      expect(scroller.scrollTop).toBeLessThan(100);
    });
    expect(pending).toBeUndefined();
  } finally {
    vi.unstubAllGlobals();
  }
});

test.each([
  [[rootFile], "Files.Title"],
  // A tree without rows renders no heading: role="tree" may not hold headings alone.
  [[], undefined],
])("the grouped Files heading listing %j names the section only", async (files, heading) => {
  const store = createStore();
  store.set(fileWorkspaceAtom, handle("tree-workspace-heading"));
  store.set(expandedDirectoriesAtom, []);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <Provider store={store}>
        <DirectoryTree
          files={files}
          selectedFile={null}
          setSelectedFile={() => {}}
          onRequestDelete={() => {}}
          search=""
          filter=""
          grouped
        />
      </Provider>,
    ),
  );
  const title = [...container.querySelectorAll('[data-section="files"] span')].find((element) =>
    element.textContent?.startsWith("Files.Title"),
  );
  expect(title?.textContent).toBe(heading);
  expect(container.querySelector('[data-section="files"] [data-tooltip]')).toBeNull();
});

test("database rows and database folders drag within the Databases tree only", async () => {
  const store = createStore();
  store.set(expandedDirectoriesAtom, []);
  const onMoveDatabaseEntry = vi.fn();
  const onMove = vi.fn();
  const folderPeer = (key: string, name: string, empty: boolean, parentKey: string | null) => ({
    type: "databaseFolder" as const,
    key,
    name,
    depth: parentKey ? 1 : 0,
    open: true,
    empty,
    parentKey,
    blockedKeys: key === "fa" ? ["fa", "fa-child"] : [key],
    onToggle: vi.fn(),
    onNewFolder: vi.fn(),
    onRename: vi.fn(),
    onMove: vi.fn(),
    onDelete: vi.fn(),
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <Provider store={store}>
        <DirectoryTree
          files={[directory, rootFile]}
          selectedFile={null}
          setSelectedFile={vi.fn()}
          onRequestDelete={vi.fn()}
          onMove={onMove}
          grouped
          onMoveDatabaseEntry={onMoveDatabaseEntry}
          peers={[
            folderPeer("fa", "Online games", false, null),
            folderPeer("fa-child", "2025", true, "fa"),
            folderPeer("fb", "Opponents", true, null),
            {
              type: "database",
              key: "db",
              name: "Games",
              selected: false,
              depth: 1,
              content: <span>Games</span>,
              move: { parentKey: "fa", onMove: vi.fn() },
            },
          ]}
          search=""
          filter=""
        />
      </Provider>,
    ),
  );

  // A database moves into another database folder and onto the Databases heading (the root),
  // but never onto its own folder or a PGN folder.
  await dragOnto(item("Games"), item("Opponents"));
  expect(onMoveDatabaseEntry).toHaveBeenLastCalledWith("db", "fb");
  const heading = container.querySelector("[data-database-root-drop]")!;
  await dragOnto(item("Games"), heading, () =>
    expect(heading.hasAttribute("data-drop-highlight")).toBe(true),
  );
  expect(onMoveDatabaseEntry).toHaveBeenLastCalledWith("db", DATABASE_ROOT_KEY);
  onMoveDatabaseEntry.mockClear();
  for (const target of [item("Online games"), item("Folder")])
    await dragOnto(item("Games"), target);
  expect(onMoveDatabaseEntry).not.toHaveBeenCalled();

  // A folder never moves into itself or below itself; a PGN row never lands in a database folder.
  for (const target of [item("Online games"), item("2025")])
    await dragOnto(item("Online games"), target);
  expect(onMoveDatabaseEntry).not.toHaveBeenCalled();
  await dragOnto(item("Online games"), item("Opponents"));
  expect(onMoveDatabaseEntry).toHaveBeenLastCalledWith("fa", "fb");
  for (const source of ["Folder", "Root"]) await dragOnto(item(source), item("Opponents"));
  expect(onMove).not.toHaveBeenCalled();

  // Only an empty folder offers Delete.
  const deleteOf = (name: string) =>
    item(name).querySelector<HTMLButtonElement>("button[aria-label^='Library.Folders.Delete']")!;
  expect(deleteOf("Online games").disabled).toBe(true);
  expect(deleteOf("Opponents").disabled).toBe(false);
});

test("only repertoire file rows carry the training pause label", async () => {
  const store = createStore();
  store.set(fileWorkspaceAtom, handle("pause-workspace"));
  store.set(expandedDirectoriesAtom, []);
  store.set(tabsAtom, []);
  store.set(activeTabAtom, null);
  const repertoire: FileMetadata = {
    ...rootFile,
    handle: handle("opaque-repertoire"),
    name: "Sicilian",
    metadata: { type: "repertoire", tags: [] },
  };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <Provider store={store}>
        <DirectoryTree
          files={[directory, rootFile, repertoire]}
          selectedFile={null}
          setSelectedFile={vi.fn()}
          onRequestDelete={vi.fn()}
          search=""
          filter=""
        />
      </Provider>,
    ),
  );
  expect(
    item("Sicilian").querySelector("[data-pause-label]")?.getAttribute("data-pause-label"),
  ).toBe("opaque-repertoire");
  expect(item("Root").querySelector("[data-pause-label]")).toBeNull();
  expect(item("Folder").querySelector("[data-pause-label]")).toBeNull();
});

test("a wheel click and Ctrl+click open a file in the background; one with a search index does not", async () => {
  const store = createStore();
  store.set(expandedDirectoriesAtom, []);
  const indexed: FileMetadata = { ...rootFile, handle: handle("indexed-file") };
  mocks.openFile.mockResolvedValue("tab-id");
  mocks.navigate.mockClear();
  const setSelectedFile = vi.fn();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <Provider store={store}>
        <DirectoryTree
          files={[rootFile, indexed]}
          selectedFile={null}
          setSelectedFile={setSelectedFile}
          onRequestDelete={vi.fn()}
          isCollectionSource={(file) => file === indexed}
          search=""
          filter=""
        />
      </Provider>,
    ),
  );
  expect((await wheelClick(treeitems()[0])).defaultPrevented).toBe(true);
  await ctrlClick(treeitems()[0]);
  expect(mocks.openFile).toHaveBeenCalledTimes(2);
  expect(mocks.openFile).toHaveBeenLastCalledWith(
    rootFile,
    expect.anything(),
    expect.objectContaining({ background: true }),
  );
  await wheelClick(treeitems()[1]);
  await ctrlClick(treeitems()[1]);
  expect(mocks.openFile).toHaveBeenCalledTimes(2);
  expect(setSelectedFile).not.toHaveBeenCalled();
  expect(mocks.navigate).not.toHaveBeenCalled();
});

test("own folders come before Online games, which alone has no pencil", async () => {
  const folder = (name: string, children: WorkspaceEntry[] = []): WorkspaceEntry => ({
    handle: handle(name),
    name,
    kind: "directory",
    metadata: null,
    gameCount: null,
    lastModified: 0n,
    readError: null,
    children,
  });
  const nested = { ...folder("Online games"), handle: handle("nested") };
  const listing = {
    entries: [folder("Black"), folder("Online games"), folder("White", [nested, folder("Z")])],
    unread: [],
  };
  const files = workspaceListingToEntries(listing, handle("root"));
  expect(files.map(({ name }) => name)).toEqual(["Black", "White", "Online games"]);
  // Only the folder directly in the workspace is the app's own.
  const white = files[1] as Extract<Entry, { type: "directory" }>;
  expect(white.children.map(({ name }) => name)).toEqual(["Online games", "Z"]);

  const onRenameFolder = vi.fn();
  const setSelectedFile = vi.fn();
  const store = createStore();
  store.set(fileWorkspaceAtom, handle("order-root"));
  store.set(expandedDirectoriesAtom, [fileWorkspaceKey(handle("White"))]);
  const host = document.createElement("div");
  document.body.append(host);
  const tree = createRoot(host);
  try {
    await act(async () =>
      tree.render(
        <Provider store={store}>
          <DirectoryTree
            files={files}
            selectedFile={null}
            setSelectedFile={setSelectedFile}
            onRequestDelete={vi.fn()}
            onRenameFolder={onRenameFolder}
            search=""
            filter=""
          />
        </Provider>,
      ),
    );
    const pencils = [...host.querySelectorAll('[role="treeitem"]')].map(
      (row) => row.querySelector('[aria-label="Library.Folders.Rename"]') !== null,
    );
    // Black, White, its nested Online games and Z, then the app's own Online games.
    expect(pencils).toEqual([true, true, true, true, false]);
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="Library.Folders.Rename"]')!.click(),
    );
    expect(onRenameFolder).toHaveBeenCalledExactlyOnceWith(files[0]);
    // The click stays on the pencil: the row is neither opened nor selected.
    expect(setSelectedFile).not.toHaveBeenCalled();
    expect(store.get(expandedDirectoriesAtom)).toEqual([fileWorkspaceKey(handle("White"))]);
  } finally {
    await act(async () => tree.unmount());
    host.remove();
  }
});

test("a selection, an arrow key and a search letter redraw only the rows they change, whose actions stay current", async () => {
  const folder: Entry = {
    ...directory,
    handle: handle("many-folder"),
    name: "Game folder",
    children: [{ ...rootFile, handle: handle("many-child"), name: "Game child" }],
  };
  const files: Entry[] = [
    folder,
    ...Array.from({ length: 300 }, (_, index) => ({
      ...rootFile,
      handle: handle(`many-${index}`),
      name: `Game ${index}`,
    })),
  ];
  const store = createStore();
  store.set(fileWorkspaceAtom, handle("many-root"));
  store.set(expandedDirectoriesAtom, [fileWorkspaceKey(folder.handle)]);
  const onRequestDelete = vi.fn();
  // Like the Library page: every render hands over new functions and a new list of peers.
  function Harness({ search }: { search: string }) {
    const [selected, setSelected] = useState<Entry | null>(null);
    return (
      <DirectoryTree
        files={files}
        selectedFile={selected}
        setSelectedFile={(entry) => setSelected(entry)}
        onRequestDelete={(entry) => onRequestDelete(entry, search, selected)}
        onRenameFolder={() => undefined}
        search={search}
        filter=""
        peers={[]}
      />
    );
  }
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const show = (search: string) =>
    act(async () =>
      root.render(
        <Provider store={store}>
          <Harness search={search} />
        </Provider>,
      ),
    );
  /** The names of the rows drawn since the last call. */
  const drawn = () => {
    const names = mocks.drawRow.mock.calls.map(([name]) => name);
    mocks.drawRow.mockClear();
    return names;
  };
  await show("");
  expect(drawn()).toHaveLength(302);

  // The tab stop goes with the selection until a row has had the focus.
  await act(async () => item("Game 100").click());
  expect(drawn()).toEqual(["Game folder", "Game 100"]);
  await act(async () => item("Game 200").click());
  expect(drawn()).toEqual(["Game 100", "Game 200"]);
  expect(item("Game 200").getAttribute("aria-selected")).toBe("true");
  expect(item("Game 100").getAttribute("aria-selected")).toBe("false");

  // The tab stop leaves the selected row for the focused one.
  await act(async () => item("Game 10").focus());
  expect(drawn()).toEqual(["Game 10", "Game 200"]);
  await key(item("Game 10"), "ArrowDown");
  expect(drawn()).toEqual(["Game 10", "Game 11"]);
  expect(document.activeElement).toBe(item("Game 11"));

  // A search holds the folder open, so its first letter draws that one row again.
  await show("g");
  expect(drawn()).toEqual(["Game folder"]);
  await show("ga");
  expect(drawn()).toEqual([]);
  expect(treeitems()).toHaveLength(302);

  // A row that was not drawn again still acts with the newest handlers and state.
  await act(async () =>
    item("Game 50").querySelector<HTMLButtonElement>('[aria-label="Common.Delete"]')!.click(),
  );
  expect(onRequestDelete).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ name: "Game 50" }),
    "ga",
    expect.objectContaining({ name: "Game 200" }),
  );
});

test("a list that opens with a selection shows its row once and lets Tab reach only that row", async () => {
  const files: Entry[] = [
    { ...directory, children: [] },
    ...Array.from({ length: 5 }, (_, index) => ({
      ...rootFile,
      handle: handle(`return-${index}`),
      name: `Game ${index}`,
    })),
  ];
  const databaseFolder = (name: string): LibraryPeer => ({
    type: "databaseFolder",
    key: name,
    name,
    depth: 0,
    open: false,
    empty: true,
    parentKey: null,
    blockedKeys: [name],
    onToggle: vi.fn(),
    onNewFolder: vi.fn(),
    onRename: vi.fn(),
    onMove: vi.fn(),
    onDelete: vi.fn(),
  });
  const store = createStore();
  store.set(fileWorkspaceAtom, handle("return-root"));
  store.set(expandedDirectoriesAtom, []);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const scrolled: (string | null)[] = [];
  const restoreScroll = stubScrollIntoView(function (this: Element, options) {
    scrolled.push(this.getAttribute("aria-label"));
    expect(options).toEqual({ block: "nearest" });
  });
  const show = (listed: Entry[], selected: Entry | null) =>
    act(async () =>
      root.render(
        <Provider store={store}>
          <DirectoryTree
            files={listed}
            selectedFile={selected}
            setSelectedFile={vi.fn()}
            onRequestDelete={vi.fn()}
            onRenameFolder={vi.fn()}
            search=""
            filter=""
            peers={listed.length ? [databaseFolder("Database folder")] : []}
          />
        </Provider>,
      ),
    );
  /** The rows Tab reaches, each with the buttons it reaches there. */
  const reachable = () =>
    treeitems()
      .map((row) => [
        ...(row.tabIndex === 0 ? [row.getAttribute("aria-label")] : []),
        ...[...row.querySelectorAll("button")]
          .filter((button) => button.tabIndex === 0)
          .map((button) => button.getAttribute("aria-label")),
      ])
      .filter((stops) => stops.length > 0);
  try {
    // The selection is remembered before the files are listed.
    await show([], files[4]);
    expect(scrolled).toEqual([]);
    await show(files, files[4]);
    expect(scrolled).toEqual(["Game 3"]);
    expect(reachable()).toEqual([["Game 3", "Common.Delete", "Files.Move"]]);

    // A later listing, or another selection, leaves the list where the player has scrolled it.
    await show([...files], files[4]);
    await show([...files], files[2]);
    expect(scrolled).toEqual(["Game 3"]);
    expect(reachable()).toEqual([["Game 1", "Common.Delete", "Files.Move"]]);

    // The focus takes the tab stop from the selection, and its row's buttons with it.
    await act(async () => item("Folder").focus());
    expect(reachable()).toEqual([
      ["Folder", "Library.Folders.Rename", "Common.Delete", "Files.Move"],
    ]);
    await act(async () => item("Database folder").focus());
    expect(reachable()).toEqual([
      [
        "Database folder",
        "Files.CreateFolder",
        "Library.Folders.Rename",
        "Files.Move",
        "Library.Folders.Delete",
      ],
    ]);
  } finally {
    restoreScroll();
  }
});
