import { act } from "react";
import { WorkspaceTabScope } from "@/state/tabScope";
import { createRoot, type Root } from "react-dom/client";
import { Provider, createStore } from "jotai";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { closeTreeStore, createTreeStore, type TreeStore } from "@/state/store/tree";
import { deferTreeView, releaseTreeView } from "@/state/deferredTreeView";
import { tabStorage, TabStorageRepository } from "@/state/store/tabStorage";
import {
  closeWorkspaceTabAtom,
  closingTabsAtom,
  pgnOptionsFamily,
  tabsAtom,
  updateTabById,
} from "@/state/atoms";
import { loadWorkspace, WORKSPACE_STORAGE_KEY } from "@/state/workspace";
import {
  getTabTreeKey,
  loadTreeTabSave,
  replaceFileGame,
  saveToFile,
  type FileBackedTab,
} from "@/utils/tabs";
import type { Tab } from "@/state/workspaceTypes";
import type { Token } from "@/bindings";
import ConfirmChangesModal from "@/components/tabs/ConfirmChangesModal";
import { TabCommandsProvider } from "@/components/tabs/TabCommands";
import { defaultTree, type TreeState } from "@/utils/treeReducer";
import { cancellationError } from "@/platform/tauri";
import { MAX_PGN_SCANNER_LINE_BYTES } from "@/utils/chess";
import { lex } from "@/state/tests/lexPgn";
import { initializeI18n } from "@/i18n";
import PgnInput from "./PgnInput";

const mocks = vi.hoisted(() => ({
  parsePGN: vi.fn(),
  writeGame: vi.fn(),
  readGame: vi.fn(),
  lexPgn: vi.fn(async (_pgn: string): Promise<Token[]> => [{ type: "Outcome", value: "*" }]),
  showNotification: vi.fn(),
}));

// A test that sets `parsePGN` decides the parsed tree and its moment; the others parse for real.
vi.mock("@/utils/chess", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/utils/chess")>();
  const parsePGNWithLossReport: typeof actual.parsePGNWithLossReport = async (...args) => {
    const tree = mocks.parsePGN(...args);
    if (tree === undefined) return actual.parsePGNWithLossReport(...args);
    return { tree: await tree, losses: [], moveLegalityFailures: [] };
  };
  return { ...actual, parsePGNWithLossReport };
});
vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({
    t: (key: string, values?: { move?: string }) =>
      values?.move === undefined ? key : `${key} ${values.move}`,
  }),
}));
vi.mock("@/platform/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/platform/tauri")>();
  return {
    ...actual,
    tauri: {
      ...actual.tauri,
      writeGame: mocks.writeGame,
      readGame: mocks.readGame,
      lexPgn: mocks.lexPgn,
    },
  };
});
vi.mock("@/platform/native", () => ({
  platform: () => "linux",
  warn: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useRouterState: ({
    select,
  }: {
    select: (state: { location: { pathname: string } }) => unknown;
  }) => select({ location: { pathname: "/" } }),
}));
vi.mock("@mantine/notifications", () => ({ notifications: { show: mocks.showNotification } }));
vi.mock("@/utils/sound", () => ({ playSound: vi.fn() }));
vi.mock("@/components/common/AppModal", () => ({
  default: ({ children, opened }: { children: React.ReactNode; opened: boolean }) =>
    opened ? <div role="dialog">{children}</div> : null,
}));
vi.mock("@mantine/core", () => ({
  Box: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
    <div {...props}>{children}</div>
  ),
  Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...props}>{children}</button>
  ),
  Checkbox: ({
    label,
    checked,
    onChange,
  }: {
    label?: React.ReactNode;
    checked?: boolean;
    onChange?: React.ChangeEventHandler<HTMLInputElement>;
  }) => (
    <label>
      <input
        type="checkbox"
        aria-label={typeof label === "string" ? label : undefined}
        checked={checked}
        onChange={onChange}
      />
      {label}
    </label>
  ),
  Group: ({ children }: React.HTMLAttributes<HTMLDivElement>) => <div>{children}</div>,
  TextInput: ({
    label,
    autoFocus: _autoFocus,
    ...props
  }: React.InputHTMLAttributes<HTMLInputElement> & { label?: string }) => (
    <input aria-label={label} {...props} />
  ),
  rem: (value: number) => `${value}rem`,
  Stack: ({ children }: React.HTMLAttributes<HTMLDivElement>) => <div>{children}</div>,
  Text: ({ children, ...props }: React.HTMLAttributes<HTMLElement>) => (
    <label {...props}>{children}</label>
  ),
  Textarea: ({
    autosize: _autosize,
    error,
    description,
    ...props
  }: React.TextareaHTMLAttributes<HTMLTextAreaElement> & {
    autosize?: boolean;
    error?: boolean;
    description?: React.ReactNode;
  }) => (
    <>
      <textarea aria-invalid={error || undefined} {...props} />
      {description && <div data-description>{description}</div>}
    </>
  ),
}));
vi.mock("@/components/common/IconAction", () => ({
  IconAction: ({
    children,
    label,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) => (
    <button {...props} aria-label={label}>
      {children}
    </button>
  ),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;
const fixtures: Array<{ id: string; physical: string }> = [];

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  for (const { id, physical } of fixtures.splice(0)) {
    closeTreeStore(id);
    tabStorage.remove(id);
    tabStorage.remove(physical);
  }
  tabStorage.flush();
  sessionStorage.clear();
  mocks.parsePGN.mockReset();
  mocks.writeGame.mockReset();
  mocks.showNotification.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const stampA = "a".repeat(64);
const stampB = "b".repeat(64);
const stampC = "c".repeat(64);
const locator = {
  collection: "22222222-2222-4222-8222-222222222222",
  generation: "linked-before-edit",
  ordinal: 2,
  stamp: stampA,
};

function parsedTree(event: string) {
  const tree = createTreeStore();
  tree.getState().makeMoves({ payload: ["e4", "e5"] });
  return {
    ...defaultTree(),
    // The parser hands out a tree of its own, never the store's frozen one.
    root: structuredClone(tree.getState().root),
    headers: { ...tree.getState().headers, event },
  };
}

function annotatedTree(event: string) {
  const tree = createTreeStore();
  tree.getState().makeMove({ payload: "e4" });
  tree.getState().setComment("Key idea");
  tree.getState().makeMove({ payload: "e5" });
  tree.getState().goToPrevious();
  tree.getState().makeMove({ payload: "c5" });
  return {
    ...defaultTree(),
    root: structuredClone(tree.getState().root),
    headers: { ...tree.getState().headers, event },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

async function setup({
  linked = true,
  appendAttempted = false,
  extraMarkups = true,
  tree = parsedTree("Initial game"),
} = {}) {
  sessionStorage.clear();
  const id = crypto.randomUUID();
  const physical = crypto.randomUUID();
  fixtures.push({ id, physical });
  const owner: FileBackedTab = {
    value: id,
    treeKey: physical,
    name: "PGN document",
    type: "analysis",
    gameOrigin: {
      kind: "file",
      gameNumber: 2,
      file: {
        type: "file",
        handle: { kind: "fileWorkspace", id: { id: "pgn-edit-source" } },
        name: "source.pgn",
        numGames: 4,
        metadata: { type: "game", tags: [] },
        lastModified: 1,
      },
    },
  };
  const workspace = createStore();
  tabStorage.seed(physical, {
    ...tree,
    linkedSource: linked ? locator : null,
    sourceStamp: stampA,
    appendAttempted,
  });
  expect(workspace.set(tabsAtom, [owner], id)).toBe(true);
  const options = workspace.get(pgnOptionsFamily(id));
  workspace.set(pgnOptionsFamily(id), { ...options, extraMarkups });
  const store = createTreeStore(id, undefined, physical);
  const getTab = (tabId: string) => workspace.get(tabsAtom).find((tab) => tab.value === tabId);
  const updateTab: import("@/utils/tabs").UpdateTab = (tabId, update, onAdmitted) =>
    updateTabById(
      (next, active, saved) => workspace.set(tabsAtom, next, active, saved),
      tabId,
      update,
      onAdmitted,
    );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);

  const render = async (editors = 1, tree: TreeStore = store) =>
    act(async () =>
      root.render(
        <Provider store={workspace}>
          <TreeStateContext.Provider value={tree}>
            <WorkspaceTabScope tabId={id}>
              {Array.from({ length: editors }, (_, index) => (
                <div key={index} data-editor={index}>
                  <PgnInput />
                </div>
              ))}
            </WorkspaceTabScope>
          </TreeStateContext.Provider>
        </Provider>,
      ),
    );
  await render();
  return { id, physical, owner, workspace, store, getTab, updateTab, render };
}

function editor(index = 0) {
  return host.querySelector<HTMLDivElement>(`[data-editor="${index}"]`)!;
}

async function draft(text: string, index = 0) {
  const textarea = editor(index).querySelector("textarea")!;
  const valueSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  await act(async () => {
    valueSetter.call(textarea, text);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    textarea.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function updateButton(index = 0) {
  return Array.from(editor(index).querySelectorAll("button")).find(
    (candidate) => candidate.textContent === "Common.Update",
  );
}

async function update(index = 0) {
  const button = updateButton(index);
  expect(button).toBeDefined();
  await act(async () => button!.click());
}

function optionCheckbox(label: string, index = 0) {
  return editor(index).querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
}

async function toggleOption(label: string, index = 0) {
  const input = optionCheckbox(label, index);
  await act(async () => input.click());
}

function expectAnnotatedRoot(store: TreeStore) {
  const e4 = store.getState().root.children[0];
  expect(e4?.san).toBe("e4");
  expect(e4?.comment).toBe("Key idea");
  expect(e4?.children.map((child) => child.san)).toEqual(["e5", "c5"]);
}

function parseSignal(call = 0): AbortSignal {
  return mocks.parsePGN.mock.calls[call][2].signal;
}

test("the named PGN editor reports a rejected clipboard write from its Copy action", async () => {
  const writeText = vi.fn().mockRejectedValue(new Error("clipboard denied"));
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  await setup();
  const textarea = editor().querySelector("textarea")!;
  expect(textarea.getAttribute("aria-label")).toBe("Common.PGNGame");
  await act(async () =>
    editor().querySelector<HTMLButtonElement>('[aria-label="Menu.Edit.Copy"]')!.click(),
  );
  expect(writeText).toHaveBeenCalledExactlyOnceWith(textarea.value);
  expect(mocks.showNotification).toHaveBeenCalledExactlyOnceWith({
    message: "Board.CopyFailed",
    color: "danger",
  });
  expect(editor().querySelector('[aria-label="Common.Copied"]')).toBeNull();
});

test("a successful clipboard write copies the PGN draft and shows copied feedback without a notification", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  await setup();
  const text = '[Event "Copied draft"]\n\n1. d4 *';
  await draft(text);
  await act(async () =>
    editor().querySelector<HTMLButtonElement>('[aria-label="Menu.Edit.Copy"]')!.click(),
  );
  expect(writeText).toHaveBeenCalledExactlyOnceWith(text);
  expect(editor().querySelector('[aria-label="Common.Copied"]')).not.toBeNull();
  expect(mocks.showNotification).not.toHaveBeenCalled();
});

test("showing a stored review keeps an unsaved PGN draft when the serialization does not change", async () => {
  const { store } = await setup({ extraMarkups: false });
  const draftText = "1. e4 e5 {unsaved} *";
  await draft(draftText);
  const rootBefore = store.getState().root;
  await act(async () => {
    store.setState((state) => ({ root: { ...state.root } }));
  });
  expect(store.getState().root).not.toBe(rootBefore);
  expect(editor().querySelector("textarea")!.value).toBe(draftText);
});

describe("typed text not yet taken with Update", () => {
  const typed = '[Event "Typed"]\n\n1. d4 *';
  const shown = () => editor().querySelector("textarea")!.value;

  test("is there again with Update after leaving the panel, and Update takes it once", async () => {
    const { store, render } = await setup();
    const before = shown();
    await draft(typed);
    await render(0);
    await render();
    expect(shown()).toBe(typed);
    mocks.parsePGN.mockResolvedValueOnce(parsedTree("Taken after the return"));
    await update();
    expect(mocks.parsePGN.mock.calls[0][0]).toBe(typed);
    expect(store.getState().headers.event).toBe("Taken after the return");

    // Undo brings the old game back, not the text that was already taken.
    await render(0);
    await act(async () => store.getState().undo());
    await render();
    expect(shown()).toBe(before);
    expect(updateButton()).toBeUndefined();
  });

  test.each([true, false])(
    "gives way to a changed game and returns with its undo (panel open: %s)",
    async (open) => {
      const { store, render } = await setup();
      await draft(typed);
      await render(open ? 1 : 0);
      await act(async () => store.getState().setComment("Board comment"));
      expect(host.querySelector("textarea")?.value).not.toBe(typed);
      await act(async () => store.getState().undo());
      await render();
      expect(shown()).toBe(typed);
      expect(updateButton()).toBeDefined();
    },
  );

  test("shows the present game after a change made while the panel was closed", async () => {
    const { store, render } = await setup();
    await draft(typed);
    await render(0);
    await act(async () => store.getState().setComment("Board comment"));
    await render();
    expect(shown()).toContain("Board comment");
    expect(updateButton()).toBeUndefined();
  });

  test("never shows in another game that reads the same in the same tab", async () => {
    const { store, render } = await setup();
    const before = shown();
    await draft(typed);
    await render(0);
    const { root, headers } = store.getState();
    await act(async () => store.getState().setState({ ...defaultTree(), root, headers }));
    await render();
    expect(shown()).toBe(before);
    expect(updateButton()).toBeUndefined();
  });

  test("never shows in another document with the same game", async () => {
    const { store, render } = await setup();
    const before = shown();
    await draft(typed);
    const other = createTreeStore();
    other.setState({ root: store.getState().root, headers: store.getState().headers });
    await render(1, other);
    expect(shown()).toBe(before);
    expect(updateButton()).toBeUndefined();
    await render(1, store);
    expect(shown()).toBe(typed);
  });

  test("survives a panel opened while a file install still defers the view", async () => {
    const { store, render } = await setup();
    await draft(typed);
    await render(0);
    deferTreeView(store);
    await render();
    expect(shown()).toBe("");
    await act(async () => {
      store.setState((state) => ({ root: { ...state.root } }));
      releaseTreeView(store);
    });
    expect(shown()).toBe(typed);
  });

  test("an Update overtaken by Read says so and keeps the text for Edit", async () => {
    const { store } = await setup();
    const before = shown();
    const pending = deferred<ReturnType<typeof parsedTree>>();
    mocks.parsePGN.mockReturnValueOnce(pending.promise);
    await draft(typed);
    await update();
    await act(async () => store.getState().setEditMode("read"));
    expect(shown()).toBe(before);
    await act(async () => pending.resolve(parsedTree("Refused in Read")));
    expect(store.getState().headers.event).toBe("Initial game");
    expect(shown()).toBe(before);
    const message = "Repertoire.Mode.SwitchToEdit PgnInput.NotUpdated";
    expect(mocks.showNotification).toHaveBeenCalledExactlyOnceWith({
      color: "danger",
      title: "Common.Error",
      message,
    });
    await act(async () => store.getState().setEditMode("edit"));
    expect(shown()).toBe(typed);
    expect(alertText()).toBe(message);
  });

  test("typed back to the game's own text offers no Update", async () => {
    const { render } = await setup();
    const before = shown();
    await draft(typed);
    expect(updateButton()).toBeDefined();
    await draft(before);
    expect(updateButton()).toBeUndefined();
    await render(0);
    await render();
    expect(shown()).toBe(before);
  });
});

test("PGN editor replacement keeps the same game's source stamp and append marker", async () => {
  const { store } = await setup({ appendAttempted: true });
  mocks.parsePGN.mockResolvedValueOnce(parsedTree("Updated PGN"));
  await draft('[Event "Edited"]\n\n1. d4 *');
  await update();
  expect(store.getState()).toMatchObject({
    dirty: true,
    linkedSource: locator,
    sourceStamp: stampA,
    appendAttempted: true,
    headers: { event: "Updated PGN" },
  });
});

test.each([true, false])(
  "same-game apply retains linked=%s provenance through physical reload, Save and actual close-save",
  async (linked) => {
    const fixture = await setup({ linked });
    mocks.parsePGN.mockResolvedValueOnce(parsedTree("Edited source game"));
    await draft('[Event "Edited source game"]\n\n1. e4 e5 *');
    await update();
    const expectedSource = linked ? locator : null;
    expect(fixture.store.getState()).toMatchObject({
      linkedSource: expectedSource,
      sourceStamp: stampA,
      appendAttempted: false,
      dirty: true,
      headers: { event: "Edited source game" },
    });
    expect(tabStorage.flush()).toEqual([]);
    const stored = new TabStorageRepository().read(fixture.physical, true)?.state;
    expect(stored).toMatchObject({
      linkedSource: expectedSource,
      sourceStamp: stampA,
      dirty: true,
    });
    closeTreeStore(fixture.id);
    const admitted = loadWorkspace(sessionStorage, WORKSPACE_STORAGE_KEY).tabs[0]!;
    const cold = createTreeStore(fixture.id, undefined, getTabTreeKey(admitted));
    mocks.readGame
      .mockReset()
      .mockResolvedValueOnce({ pgn: "*", stamp: stampA, present: true })
      .mockResolvedValueOnce({ pgn: "*", stamp: stampB, present: true });
    expect(cold.getState()).toMatchObject({
      linkedSource: expectedSource,
      sourceStamp: stampA,
      appendAttempted: false,
      headers: { event: "Edited source game" },
    });
    mocks.writeGame.mockImplementationOnce(async (_handle, _ordinal, _pgn, expectation) => {
      if ((expectation.kind === "linkedGame") !== linked)
        throw { tag: "backend-error", category: "stale-game", message: "Wrong source expectation" };
      return { stamp: stampB, revision: "saved-edit" };
    });
    await expect(
      saveToFile({
        tab: fixture.getTab(fixture.id),
        store: cold,
        getTab: fixture.getTab,
        updateTab: fixture.updateTab,
        isUserSave: true,
      }),
    ).resolves.toBe("saved");
    expect(mocks.writeGame).toHaveBeenLastCalledWith(
      fixture.owner.gameOrigin.file.handle,
      2,
      expect.stringContaining('[Event "Edited source game"]'),
      linked
        ? { kind: "linkedGame", stamp: stampA, revision: locator.generation }
        : { kind: "game", stamp: stampA },
    );
    cold.getState().setComment("Close-save edited source");
    mocks.writeGame.mockResolvedValueOnce({ stamp: stampC, revision: "close-saved-edit" });
    const onSaved = vi.fn(() => fixture.workspace.set(closeWorkspaceTabAtom, fixture.id));
    await act(async () =>
      root.render(
        <Provider store={fixture.workspace}>
          <TabCommandsProvider>
            <ConfirmChangesModal
              pendingClose={{ tabId: fixture.id, store: cold, intent: "close" }}
              tab={fixture.getTab(fixture.id)}
              updateTab={fixture.updateTab}
              onCancel={vi.fn()}
              onDiscard={vi.fn()}
              onSaved={onSaved}
            />
          </TabCommandsProvider>
        </Provider>,
      ),
    );
    const saveAndClose = Array.from(host.querySelectorAll("button")).find(
      (candidate) => candidate.textContent === "Tab.SaveAndClose",
    );
    expect(saveAndClose).toBeDefined();
    await act(async () => saveAndClose!.click());
    expect(onSaved).toHaveBeenCalledOnce();
    expect(mocks.writeGame).toHaveBeenLastCalledWith(
      fixture.owner.gameOrigin.file.handle,
      2,
      expect.stringContaining("Close-save edited source"),
      linked
        ? { kind: "linkedGame", stamp: stampB, revision: "saved-edit" }
        : { kind: "game", stamp: stampB },
    );
    expect(cold.getState()).toMatchObject({ dirty: false, sourceStamp: stampC });
    expect(mocks.readGame.mock.calls).toEqual([
      [fixture.owner.gameOrigin.file.handle, 2, undefined],
      [fixture.owner.gameOrigin.file.handle, 2, undefined],
    ]);
    expect(fixture.getTab(fixture.id)).toBeUndefined();
    expect(mocks.showNotification).not.toHaveBeenCalled();
  },
);

test("genuine complete replacement still clears absent linked provenance", async () => {
  const { store, physical } = await setup();
  await act(async () => store.getState().setState(parsedTree("Different game")));
  expect(store.getState().linkedSource).toBeNull();
  expect(tabStorage.flush()).toEqual([]);
  expect(new TabStorageRepository().read(physical, true)?.state).toMatchObject({
    linkedSource: null,
    sourceStamp: null,
    headers: { event: "Different game" },
  });
});

test.each(["unmounted", "remounted", "cursor"] as const)(
  "accepted edit completes for an unchanged document after %s",
  async (navigation) => {
    const fixture = await setup();
    const pending = deferred<ReturnType<typeof parsedTree>>();
    mocks.parsePGN.mockReturnValueOnce(pending.promise);
    await draft("Accepted edit survives navigation");
    await update();
    const signal = parseSignal();
    if (navigation !== "cursor") await fixture.render(0);
    if (navigation === "remounted") await fixture.render();
    if (navigation === "cursor") await act(async () => fixture.store.getState().goToNext());
    expect(signal.aborted).toBe(false);
    await act(async () => pending.resolve(parsedTree("Accepted after navigation")));
    expect(fixture.store.getState()).toMatchObject({
      headers: { event: "Accepted after navigation" },
      dirty: true,
      linkedSource: locator,
      sourceStamp: stampA,
    });
    expect(tabStorage.flush()).toEqual([]);
    expect(new TabStorageRepository().read(fixture.physical, true)?.state).toMatchObject({
      headers: { event: "Accepted after navigation" },
      linkedSource: locator,
    });
    expect(signal.aborted).toBe(true);
    expect(mocks.showNotification).not.toHaveBeenCalled();
  },
);

test.each([
  "draft",
  "new Update",
  "remounted draft",
  "remounted Update",
  "another editor",
] as const)(
  "%s supersedes an older accepted edit even when parsing ignores abort",
  async (intent) => {
    const fixture = await setup();
    const older = deferred<ReturnType<typeof parsedTree>>();
    const newer = deferred<ReturnType<typeof parsedTree>>();
    mocks.parsePGN.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    await draft("Older accepted text");
    await update();
    const oldSignal = parseSignal();
    if (intent.startsWith("remounted")) {
      await fixture.render(0);
      await fixture.render();
    }
    if (intent === "another editor") await fixture.render(2);
    const index = intent === "another editor" ? 1 : 0;
    await draft("Newest draft text", index);
    const acceptsNewer = intent !== "draft" && intent !== "remounted draft";
    if (acceptsNewer) await update(index);
    expect(oldSignal.aborted).toBe(true);
    await act(async () => older.resolve(parsedTree("Obsolete parsed result")));
    expect(fixture.store.getState().headers.event).toBe("Initial game");
    expect(editor(index).querySelector("textarea")!.value).toBe("Newest draft text");
    expect(mocks.showNotification).not.toHaveBeenCalled();
    if (acceptsNewer) await act(async () => newer.resolve(parsedTree("Newest parsed result")));
    expect(fixture.store.getState().headers.event).toBe(
      acceptsNewer ? "Newest parsed result" : "Initial game",
    );
    expect(tabStorage.flush()).toEqual([]);
    expect(
      new TabStorageRepository().read<TreeState>(fixture.physical, true)?.state.headers.event,
    ).toBe(acceptsNewer ? "Newest parsed result" : "Initial game");
  },
);

test("a late older finally cannot delete a pending successor operation", async () => {
  const fixture = await setup();
  const older = deferred<ReturnType<typeof parsedTree>>();
  const newer = deferred<ReturnType<typeof parsedTree>>();
  mocks.parsePGN.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
  await draft("Older accepted text");
  await update();
  await draft("Newer accepted text");
  await update();
  await act(async () => older.reject(new Error("Old lexer refuses after abort")));
  expect(parseSignal(1).aborted).toBe(false);
  expect(mocks.showNotification).not.toHaveBeenCalled();
  await act(async () => newer.resolve(parsedTree("Surviving successor")));
  expect(fixture.store.getState().headers.event).toBe("Surviving successor");
});

test("a repeated Update without a new draft keeps the newer accepted result", async () => {
  const fixture = await setup();
  const older = deferred<ReturnType<typeof parsedTree>>();
  const newer = deferred<ReturnType<typeof parsedTree>>();
  mocks.parsePGN.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
  await draft("Same draft accepted twice");
  await update();
  await update();
  expect(parseSignal().aborted).toBe(true);
  await act(async () => newer.resolve(parsedTree("Newest accepted result")));
  const state = fixture.store.getState();
  await act(async () => older.resolve(parsedTree("Late older result")));
  expect(fixture.store.getState()).toBe(state);
  expect(fixture.store.getState().headers.event).toBe("Newest accepted result");
  expect(mocks.showNotification).not.toHaveBeenCalled();
});

test.each(["success", "error", "draft", "source", "close"] as const)(
  "%s releases document subscriptions at retirement even if native parsing stays pending",
  async (terminal) => {
    const fixture = await setup();
    const subscribe = fixture.workspace.sub;
    const active = new Set<object>();
    vi.spyOn(fixture.workspace, "sub").mockImplementation((atom, listener) => {
      const token = {};
      active.add(token);
      const stop = subscribe(atom, listener);
      return () => {
        active.delete(token);
        stop();
      };
    });
    const pending = deferred<ReturnType<typeof parsedTree>>();
    mocks.parsePGN.mockReturnValueOnce(pending.promise);
    await draft("Accepted resource owner");
    await update();
    expect(active.size).toBe(2);
    await fixture.render(0);
    expect(active.size).toBe(2);
    if (terminal === "draft") {
      await fixture.render();
      await draft("Superseding draft");
      await fixture.render(0);
    }
    if (terminal === "source")
      await act(async () => fixture.store.getState().setSourceStamp(stampB));
    if (terminal === "close")
      await act(async () => fixture.workspace.set(closeWorkspaceTabAtom, fixture.id));
    if (terminal === "success")
      await act(async () => pending.resolve(parsedTree("Accepted resource result")));
    if (terminal === "error")
      await act(async () => pending.reject(new Error("Current lexer failure")));
    expect(active.size).toBe(0);
    expect(parseSignal().aborted).toBe(true);
    await act(async () => pending.resolve(parsedTree("Ignored after retirement")));
    expect(active.size).toBe(0);
  },
);

test.each(
  (
    [
      "generation",
      "close",
      "closing",
      "content",
      "headers",
      "stamp",
      "locator",
      "append",
      "origin",
    ] as const
  ).flatMap((change) => ["success", "error"].map((outcome) => ({ change, outcome }))),
)(
  "$change retires the captured document and silences stale $outcome despite cooperative abort",
  async ({ change, outcome }) => {
    const fixture = await setup();
    const pending = deferred<ReturnType<typeof parsedTree>>();
    mocks.parsePGN.mockReturnValueOnce(pending.promise);
    await draft("Parse before document replacement");
    await update();
    const signal = parseSignal();
    await act(async () => {
      if (change === "generation") {
        const result = replaceFileGame({
          store: fixture.workspace,
          owner: fixture.owner,
          treeStore: fixture.store,
          snapshot: fixture.store.getState(),
          tree: { ...parsedTree("Replacement document"), sourceStamp: stampB },
          page: 1,
          isCurrent: () => true,
        });
        if (result.kind !== "committed") throw new Error("Expected real replacement admission");
        fixtures.push({ id: fixture.id, physical: result.treeKey });
      }
      if (change === "close") fixture.workspace.set(closeWorkspaceTabAtom, fixture.id);
      if (change === "closing") fixture.workspace.set(closingTabsAtom, new Set([fixture.id]));
      if (change === "content") fixture.store.getState().setComment("Newer board content");
      if (change === "headers")
        fixture.store
          .getState()
          .setHeaders({ ...fixture.store.getState().headers, event: "New header" });
      if (change === "stamp") fixture.store.getState().setSourceStamp(stampB);
      if (change === "locator")
        fixture.store.getState().setLinkedSource({ ...locator, generation: "new-generation" });
      if (change === "append") fixture.store.getState().setAppendAttempted(true);
      if (change === "origin")
        fixture.updateTab(fixture.id, (tab) => ({
          ...tab,
          gameOrigin: { ...fixture.owner.gameOrigin, gameNumber: 1 },
        }));
    });
    expect(signal.aborted).toBe(true);
    const state = fixture.store.getState();
    const tabs = fixture.workspace.get(tabsAtom);
    expect(tabStorage.flush()).toEqual([]);
    const physical = getTabTreeKey(fixture.getTab(fixture.id) ?? fixture.owner);
    const bytes = sessionStorage.getItem(physical);
    await fixture.render(0);
    await act(async () => {
      if (outcome === "success") pending.resolve(parsedTree("Obsolete document parse"));
      else
        pending.reject({
          tag: "backend-error",
          category: "invalid-input",
          message: "Old lexer error",
        });
    });
    expect(fixture.store.getState()).toBe(state);
    expect(fixture.workspace.get(tabsAtom)).toBe(tabs);
    expect(tabStorage.flush()).toEqual([]);
    expect(sessionStorage.getItem(physical)).toBe(bytes);
    expect(mocks.showNotification).not.toHaveBeenCalled();
  },
);

test.each(["mounted", "unmounted", "remounted", "cancelled", "abort-message"] as const)(
  "current parser refusal is mapped once for %s and cancellation stays silent",
  async (view) => {
    const fixture = await setup();
    const pending = deferred<ReturnType<typeof parsedTree>>();
    mocks.parsePGN.mockReturnValueOnce(pending.promise);
    await draft("Current invalid PGN");
    await update();
    const before = fixture.store.getState();
    if (view === "unmounted" || view === "remounted") await fixture.render(0);
    if (view === "remounted") await fixture.render();
    await act(async () =>
      pending.reject(
        view === "cancelled"
          ? cancellationError()
          : view === "abort-message"
            ? new DOMException("Canceled", "AbortError")
            : {
                tag: "backend-error",
                category: "invalid-input",
                message: "Current lexer refused PGN",
              },
      ),
    );
    expect(fixture.store.getState()).toBe(before);
    expect(mocks.showNotification.mock.calls).toEqual(
      view === "cancelled"
        ? []
        : [
            [
              {
                color: "danger",
                title: "Common.Error",
                message: view === "abort-message" ? "Canceled" : "Current lexer refused PGN",
              },
            ],
          ],
    );
    expect(parseSignal().aborted).toBe(true);
    const next = parsedTree("Edit after refusal");
    mocks.parsePGN.mockResolvedValueOnce(next);
    await fixture.render();
    await draft("Valid later edit");
    await update();
    expect(fixture.store.getState().headers.event).toBe("Edit after refusal");
  },
);

test.each(["PgnInput.Variations", "PgnInput.Comments"] as const)(
  "filtering %s on a game with hidden content does not offer Update or parse the filtered PGN",
  async (option) => {
    const fixture = await setup({ tree: annotatedTree("Initial game") });
    const dirty = fixture.store.getState().dirty;
    expect(updateButton()).toBeUndefined();
    expect(editor().querySelector("textarea")!.readOnly).toBe(false);
    expect(editor().textContent).not.toContain("PgnInput.FilteredReadOnly");
    await toggleOption(option);
    expect(updateButton()).toBeUndefined();
    expect(editor().querySelector("textarea")!.hasAttribute("readonly")).toBe(true);
    expect(editor().textContent).toContain("PgnInput.FilteredReadOnly");
    expect(mocks.parsePGN).not.toHaveBeenCalled();
    expectAnnotatedRoot(fixture.store);
    expect(fixture.store.getState().dirty).toBe(dirty);
  },
);

test("ticking Variations back on keeps comments and variations in the text sent to Update", async () => {
  const fixture = await setup({ tree: annotatedTree("Initial game") });
  mocks.parsePGN.mockResolvedValueOnce(parsedTree("Edited event"));
  await toggleOption("PgnInput.Variations");
  expect(editor().querySelector("textarea")!.hasAttribute("readonly")).toBe(true);
  await toggleOption("PgnInput.Variations");
  const textarea = editor().querySelector("textarea")!;
  expect(textarea.hasAttribute("readonly")).toBe(false);
  const edited = textarea.value.replace('[Event "Initial game"]', '[Event "Edited event"]');
  expect(edited).toContain("(1... c5");
  expect(edited).toContain("Key idea");
  await draft(edited);
  await update();
  expect(mocks.parsePGN).toHaveBeenCalledOnce();
  const sent = mocks.parsePGN.mock.calls[0][0] as string;
  expect(sent).toContain("(1... c5");
  expect(sent).toContain("Key idea");
  expect(sent).toContain('[Event "Edited event"]');
  expect(fixture.store.getState().headers.event).toBe("Edited event");
});

test("re-ticking Variations does not offer Update on the stale filtered draft", async () => {
  await setup({ tree: annotatedTree("Initial game") });
  await toggleOption("PgnInput.Variations");
  expect(updateButton()).toBeUndefined();
  expect(editor().querySelector("textarea")!.value).not.toContain("(1... c5");

  await act(async () => {
    optionCheckbox("PgnInput.Variations").click();
    expect(updateButton()).toBeUndefined();
    expect(
      mocks.parsePGN.mock.calls.filter(([text]) => !String(text).includes("(1... c5")),
    ).toEqual([]);
  });
  expect(updateButton()).toBeUndefined();
  expect(editor().querySelector("textarea")!.value).toContain("(1... c5");
  expect(mocks.parsePGN).not.toHaveBeenCalled();
});

test("unticking Variations on a game with nothing to hide leaves the editor editable", async () => {
  await setup();
  await toggleOption("PgnInput.Variations");
  expect(editor().querySelector("textarea")!.hasAttribute("readonly")).toBe(false);
  expect(editor().textContent).not.toContain("PgnInput.FilteredReadOnly");
  expect(updateButton()).toBeUndefined();
});

test("editing the raw PGN keeps the ScoresheetPhotos tag in the serialized text and parsed headers", async () => {
  const photoId = "a".repeat(64);
  const initial = defaultTree();
  initial.headers.event = "Club Open";
  initial.headers.other = { ScoresheetPhotos: photoId };

  const fixture = await setup({ tree: initial });
  const textarea = editor().querySelector("textarea")!;
  expect(textarea.value).toContain(`[ScoresheetPhotos "${photoId}"]`);

  const updatedTree = parsedTree("Updated Event");
  updatedTree.headers.other = { ScoresheetPhotos: photoId };
  mocks.parsePGN.mockResolvedValueOnce(updatedTree);

  const edited = textarea.value.replace('[Event "Club Open"]', '[Event "Updated Event"]');
  expect(edited).toContain(`[ScoresheetPhotos "${photoId}"]`);
  await draft(edited);
  await update();

  expect(mocks.parsePGN).toHaveBeenCalledOnce();
  expect(mocks.parsePGN.mock.calls[0][0]).toContain(`[ScoresheetPhotos "${photoId}"]`);
  expect(fixture.store.getState().headers.event).toBe("Updated Event");
  expect(fixture.store.getState().headers.other?.ScoresheetPhotos).toBe(photoId);
});

test("in Read the PGN textarea is read-only with the reason, shows no Update button, and leaves the root unchanged", async () => {
  const fixture = await setup();
  const rootBefore = fixture.store.getState().root;
  await act(async () => {
    fixture.store.getState().setEditMode("read");
  });

  const textarea = editor().querySelector("textarea")!;
  expect(textarea.readOnly).toBe(true);
  expect(textarea.hasAttribute("readonly")).toBe(true);
  expect(editor().textContent).toContain("Repertoire.Mode.SwitchToEdit");
  expect(updateButton()).toBeUndefined();

  await draft('[Event "Refused draft"]\n\n1. d4 *');
  expect(updateButton()).toBeUndefined();
  expect(mocks.parsePGN).not.toHaveBeenCalled();
  expect(fixture.store.getState().root).toBe(rootBefore);
});

test("in Edit updating the PGN routes the replacement through applyPgnEdit rather than setState", async () => {
  const fixture = await setup();
  const rootBefore = fixture.store.getState().root;
  await act(async () => {
    fixture.store.getState().setEditMode("edit");
  });

  const applyPgnEditSpy = vi.spyOn(fixture.store.getState(), "applyPgnEdit");
  await act(async () => {
    fixture.store.setState({
      applyPgnEdit: fixture.store.getState().applyPgnEdit,
      setState: fixture.store.getState().setState,
    });
  });
  const setStateSpy = vi.spyOn(fixture.store.getState(), "setState");
  await act(async () => {
    fixture.store.setState({ setState: fixture.store.getState().setState });
  });

  mocks.parsePGN.mockResolvedValueOnce(parsedTree("Edited via applyPgnEdit"));
  await draft('[Event "Edited via applyPgnEdit"]\n\n1. d4 *');
  await update();

  expect(applyPgnEditSpy).toHaveBeenCalledOnce();
  expect(setStateSpy).not.toHaveBeenCalled();
  expect(fixture.store.getState().root).not.toBe(rootBefore);
  expect(fixture.store.getState().headers.event).toBe("Edited via applyPgnEdit");
});

// The tree tab's Update loads the save's code lazily; its first load must not count as waiting.
beforeAll(async () => {
  await initializeI18n();
  await loadTreeTabSave();
});

async function setupTreeTab(tree = parsedTree("Initial game")) {
  const fixture = await setup({ linked: false, tree });
  const { file } = fixture.owner.gameOrigin;
  const treeTab: Tab = { ...fixture.owner, gameOrigin: { kind: "repertoireTree", file } };
  await act(async () => fixture.workspace.set(tabsAtom, [treeTab], fixture.id));
  return fixture;
}

/** Marks the last main-line move as the end of a game that lost on time, with a clock on 1. e4. */
function withSingleGameFields(tree: ReturnType<typeof parsedTree>) {
  tree.root.children[0].clock = 300;
  tree.root.children[0].children[0].gameEnd = { termination: "Time forfeit" };
  return tree;
}

/** Waits for a tree tab's Update, which passes a lazy import before it installs anything. */
const settled = (check: () => void) => act(async () => vi.waitFor(check));

test.each([
  ["a changed tag", () => parsedTree("Changed tag")],
  // A result tag puts the game's end on the last move when the text is read.
  ["a clock time and a result", () => withSingleGameFields(parsedTree("Initial game"))],
  [
    "new move counters in the FEN tag",
    () => {
      const tree = parsedTree("Initial game");
      tree.root.fen = tree.root.fen.replace("0 1", "3 7");
      return { ...tree, headers: { ...tree.headers, fen: tree.root.fen } };
    },
  ],
])(
  "in a repertoire's tree tab %s alone changes nothing, and the editor shows the old text again",
  async (_label, edited) => {
    const fixture = await setupTreeTab();
    const before = fixture.store.getState();
    const text = editor().querySelector("textarea")!.value;
    mocks.parsePGN.mockResolvedValueOnce(edited());

    await draft(`${text} edited`);
    await update();

    await settled(() => expect(editor().querySelector("textarea")!.value).toBe(text));
    expect(fixture.store.getState().headers).toBe(before.headers);
    expect(fixture.store.getState().root).toBe(before.root);
    expect(fixture.store.getState().dirty).toBe(false);
  },
);

test("in a repertoire's tree tab a new move is taken without what no save writes beside it", async () => {
  const fixture = await setupTreeTab();
  const fen = fixture.store.getState().root.fen;
  const edited = withSingleGameFields(annotatedTree("Changed tag"));
  // The side line 1... c5, with new move counters in the FEN tag: 7. e4 instead of 1. e4.
  const [e4] = edited.root.children;
  Object.assign(e4.children[1], { clock: 60, gameEnd: {}, coachLine: true });
  edited.root.fen = edited.root.fen.replace("0 1", "3 7");
  edited.headers.fen = edited.root.fen;
  for (const node of [edited.root, e4, ...e4.children]) node.halfMoves += 12;
  mocks.parsePGN.mockResolvedValueOnce(edited);

  await draft("a new move with a clock time");
  await update();
  await settled(() => expect(fixture.store.getState().dirty).toBe(true));

  const { root: after, headers } = fixture.store.getState();
  const moves = [after.children[0], ...after.children[0].children];
  expect(moves.map((node) => [node.san, node.halfMoves])).toEqual([
    ["e4", 1],
    ["e5", 2],
    ["c5", 2],
  ]);
  expect(after.children[0].comment).toBe("Key idea");
  for (const node of moves) {
    expect(node.clock).toBeUndefined();
    expect(node.gameEnd).toBeUndefined();
    expect(node.coachLine).toBeUndefined();
  }
  expect([after.fen, headers.fen, headers.event]).toEqual([fen, fen, "Initial game"]);
});

test("in a repertoire's tree tab a changed order of the lines alone is an edit", async () => {
  const fixture = await setupTreeTab(annotatedTree("Initial game"));
  const edited = annotatedTree("Initial game");
  edited.root.children[0].children.reverse();
  mocks.parsePGN.mockResolvedValueOnce(edited);

  await draft("the side line first");
  await update();
  await settled(() => expect(fixture.store.getState().dirty).toBe(true));

  const { root: after } = fixture.store.getState();
  expect(after.children[0].children.map((child) => child.san)).toEqual(["c5", "e5"]);
});

test("in a repertoire's tree tab a text the file cannot hold is refused with the reason and kept", async () => {
  const fixture = await setupTreeTab();
  const before = fixture.store.getState();
  const edited = annotatedTree("Initial game");
  edited.root.children[0].comment = "x".repeat(MAX_PGN_SCANNER_LINE_BYTES);
  mocks.parsePGN.mockResolvedValueOnce(edited);

  await draft("a comment too long for one line");
  await update();

  await settled(() => expect(mocks.showNotification).toHaveBeenCalledOnce());
  expect(mocks.showNotification.mock.calls[0][0].message).toBe(
    "Not saved: a chapter would become larger than a file can hold.",
  );
  expect(fixture.store.getState().root).toBe(before.root);
  expect(fixture.store.getState().dirty).toBe(false);
  expect(editor().querySelector("textarea")!.value).toBe("a comment too long for one line");
});

test("a game tab still takes tags, clock times and the game's end", async () => {
  const fixture = await setup({ linked: false });
  mocks.parsePGN.mockResolvedValueOnce(withSingleGameFields(parsedTree("Changed tag")));

  await draft("a clock time in a game");
  await update();

  const { root: after, headers } = fixture.store.getState();
  expect(after.children[0].clock).toBe(300);
  expect(after.children[0].children[0].gameEnd).toEqual({ termination: "Time forfeit" });
  expect(headers.event).toBe("Changed tag");
});

test("in a repertoire's tree tab a new start position is refused with the reason and kept as text", async () => {
  const fixture = await setupTreeTab();
  const before = fixture.store.getState();
  mocks.parsePGN.mockResolvedValueOnce(defaultTree("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"));

  await draft("a custom start");
  await update();

  await settled(() => expect(mocks.showNotification).toHaveBeenCalledOnce());
  expect(mocks.showNotification.mock.calls[0][0].message).toBe(
    "Not saved: the chapters of this repertoire cannot hold this change.",
  );
  expect(fixture.store.getState().root).toBe(before.root);
  expect(fixture.store.getState().dirty).toBe(false);
  expect(editor().querySelector("textarea")!.value).toBe("a custom start");
});

const alertText = () => editor().querySelector('[role="alert"]')?.textContent;

describe("a text the game cannot hold", () => {
  beforeEach(() => {
    mocks.lexPgn.mockImplementation(async (pgn) => lex(pgn));
  });
  afterEach(() => {
    mocks.lexPgn.mockReset().mockResolvedValue([{ type: "Outcome", value: "*" }]);
  });

  const illegalMove = "PgnInput.IllegalMove";
  test.each([
    ["an illegal move in the main line", "1. e4 {Key idea} 1... Ne5 *", `${illegalMove} 1... Ne5`],
    [
      "an illegal move in a variation",
      "1. e4 {Key idea} 1... e5 (1... c5 2. Nf5) *",
      `${illegalMove} 2. Nf5`,
    ],
    [
      "an illegal start position",
      '[FEN "8/8/8/8/8/8/8/8 w - - 0 1"]\n\n*',
      "PgnInput.IllegalStart",
    ],
    [
      "an illegal start position with moves",
      '[FEN "8/8/8/8/8/8/8/8 w - - 0 1"]\n\n1. e4 *',
      "PgnInput.IllegalStart",
    ],
    ["a variation that is never closed", "1. e4 e5 (1... c5 2. Nf3 1-0", "PgnInput.ContentLost"],
  ])("%s installs nothing, keeps the text and says why", async (_label, text, reason) => {
    const { store } = await setup({ tree: annotatedTree("Initial game") });
    const before = store.getState();
    await draft(text);
    await update();

    expect(store.getState()).toBe(before);
    expect(before.dirty).toBe(false);
    expect(alertText()).toBe(`${reason} PgnInput.NotUpdated`);
    const textarea = editor().querySelector("textarea")!;
    expect(textarea.value).toBe(text);
    expect(textarea.getAttribute("aria-invalid")).toBe("true");
    expect(mocks.showNotification).not.toHaveBeenCalled();
  });

  test("a word the lexer cannot read is named with its place", async () => {
    const { store } = await setup();
    const before = store.getState();
    mocks.lexPgn.mockResolvedValueOnce([
      { type: "San", value: "e4" },
      { type: "Unparsed", value: "Nf9" },
      { type: "Outcome", value: "*" },
    ]);
    await draft("1. e4 Nf9 *");
    await update();
    expect(alertText()).toBe(`${illegalMove} 1... Nf9 PgnInput.NotUpdated`);
    expect(store.getState()).toBe(before);
  });

  test("a refusal that arrives after the text was replaced is not shown beside the new text", async () => {
    await setup({ tree: annotatedTree("Initial game") });
    const tokens = deferred<Token[]>();
    mocks.lexPgn.mockReturnValueOnce(tokens.promise);
    await draft("1. e4 Ne5 *");
    await update();
    await toggleOption("PgnInput.Comments");
    await act(async () => tokens.resolve(lex("1. e4 Ne5 *")));
    expect(editor().querySelector("textarea")!.value).not.toContain("Ne5");
    expect(alertText()).toBeUndefined();
  });

  test("an edit on the board replaces the refused text and its reason", async () => {
    const { store } = await setup();
    await draft("1. e4 Ne5 *");
    await update();
    expect(alertText()).toContain("1... Ne5");
    await act(async () => store.getState().setComment("Board comment"));
    expect(editor().querySelector("textarea")!.value).toContain("Board comment");
    expect(alertText()).toBeUndefined();
  });

  test("the reason stays while the engine writes a score and goes with the next keystroke", async () => {
    const { store } = await setup({ extraMarkups: false });
    await draft("1. e4 Ne5 *");
    await update();
    await act(async () =>
      store.getState().setEngineScore({ value: { type: "cp", value: 30 }, wdl: null }),
    );
    expect(alertText()).toContain("1... Ne5");
    await draft("1. e4 c5 *");
    expect(alertText()).toBeUndefined();
    await update();
    expect(store.getState().root.children[0].children[0].san).toBe("c5");
  });

  test("an editor closed before the answer reports it as a notification", async () => {
    const { store, render } = await setup();
    const { root: before } = store.getState();
    const tokens = deferred<Token[]>();
    mocks.lexPgn.mockReturnValueOnce(tokens.promise);
    await draft("1. e4 Ne5 *");
    await update();
    await render(0);
    await act(async () => tokens.resolve(lex("1. e4 Ne5 *")));
    expect(store.getState().root).toBe(before);
    expect(mocks.showNotification).toHaveBeenCalledExactlyOnceWith({
      color: "danger",
      title: "Common.Error",
      message: `${illegalMove} 1... Ne5 PgnInput.NotUpdated`,
    });
    await render();
    expect(editor().querySelector("textarea")!.value).toBe("1. e4 Ne5 *");
    expect(alertText()).toBe(`${illegalMove} 1... Ne5 PgnInput.NotUpdated`);
  });

  test("in a repertoire's tree tab an illegal move installs nothing", async () => {
    const { store } = await setupTreeTab(annotatedTree("Initial game"));
    const before = store.getState().root;
    await draft("1. e4 Ne5 *");
    await update();
    await settled(() => expect(alertText()).toContain("1... Ne5"));
    expect(store.getState().root).toBe(before);
    expect(store.getState().dirty).toBe(false);
  });

  test("a game whose own start position is illegal still takes another edit", async () => {
    const fen = "8/8/8/8/8/8/8/8 w - - 0 1";
    const { store } = await setup({ tree: defaultTree(fen) });
    await draft(`[FEN "${fen}"]\n[White "Alice"]\n\n*`);
    await update();
    expect(alertText()).toBeUndefined();
    expect(store.getState().headers.white).toBe("Alice");

    await draft(`[FEN "${fen}"]\n\n1. e4 *`);
    await update();
    expect(alertText()).toBe("PgnInput.IllegalStart PgnInput.NotUpdated");
    expect(store.getState().headers.white).toBe("Alice");
  });

  test("the game's own text with one changed tag is taken without a loss", async () => {
    const { store } = await setup({ tree: annotatedTree("Initial game") });
    const text = editor().querySelector("textarea")!.value;
    await draft(text.replace('"Initial game"', '"Renamed"'));
    await update();
    expect(alertText()).toBeUndefined();
    expect(store.getState()).toMatchObject({ headers: { event: "Renamed" }, sourceStamp: stampA });
    expectAnnotatedRoot(store);
  });
});
