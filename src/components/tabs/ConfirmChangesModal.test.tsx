import { act } from "react";
import { useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { Provider, createStore, useAtomValue } from "jotai";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { activeTabAtom, currentTabAtom, tabsAtom } from "@/state/atoms";
import { closeTreeStore, createTreeStore, type TreeStore } from "@/state/store/tree";
import type { Tab } from "@/state/workspaceTypes";
import { TreeStateContext } from "../common/TreeStateContext";
import {
  registerFileConflictSave,
  removeFileFreshness,
  setFileFreshness,
} from "@/state/fileFreshness";
import { defaultTree } from "@/utils/treeReducer";
import { tabStorage, TabStorageRepository } from "@/state/store/tabStorage";
import * as tabs from "@/utils/tabs";
import ConfirmChangesModal from "./ConfirmChangesModal";
import FileFreshnessGate from "./FileFreshnessGate";
import { TabCommandsProvider } from "./TabCommands";

const mocks = vi.hoisted(() => ({
  pickPgnFile: vi.fn(),
  readFileGame: vi.fn(),
  writeGame: vi.fn(),
  lexPgn: vi.fn(),
  navigate: vi.fn(),
  modalProps: null as Record<string, unknown> | null,
  modalPropsLog: [] as any[],
}));

vi.mock("@/platform/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/platform/tauri")>();
  return {
    ...actual,
    tauri: { ...actual.tauri, writeGame: mocks.writeGame, lexPgn: mocks.lexPgn },
  };
});
vi.mock("@/utils/files", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/files")>()),
  pickPgnFile: mocks.pickPgnFile,
  readFileGame: mocks.readFileGame,
}));
vi.mock("@/platform/native", () => ({
  platform: () => "linux",
  warn: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
  useRouterState: ({
    select,
  }: {
    select: (state: { location: { pathname: string } }) => unknown;
  }) => select({ location: { pathname: "/" } }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { context?: string }) =>
      options?.context ? `${key}_${options.context}` : key,
  }),
}));
vi.mock("@mantine/core", () => ({
  Button: ({ children, ...props }: any) => <button {...props}>{children}</button>,
  Group: ({ children }: any) => <div>{children}</div>,
  Stack: ({ children }: any) => <div>{children}</div>,
  Text: ({ children, ...props }: any) => <p {...props}>{children}</p>,
  TextInput: ({ label, autoFocus: _autoFocus, ...props }: any) => (
    <input aria-label={label} {...props} />
  ),
}));
vi.mock("../common/AppModal", () => ({
  default: (props: any) => {
    const { opened, children, pending, onClose } = props;
    mocks.modalProps = props;
    mocks.modalPropsLog.push(props);
    return opened ? (
      <div role="dialog">
        <button
          data-testid="dismiss-dialog"
          onClick={() => {
            if (!pending) onClose();
          }}
        />
        {children}
      </div>
    ) : null;
  },
}));

vi.mock("../boards/GameNameModal", () => ({
  GameNameFields: ({
    names,
    onChange,
    repertoire,
  }: {
    names: import("../boards/gameNames").GameNames;
    onChange: (names: import("../boards/gameNames").GameNames) => void;
    repertoire: boolean;
  }) => (
    <input
      aria-label={repertoire ? "line name" : "white"}
      value={names[repertoire ? names.lineNameKey : "white"]}
      onChange={(e) =>
        onChange({ ...names, [repertoire ? names.lineNameKey : "white"]: e.currentTarget.value })
      }
    />
  ),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const currentTab: Tab = {
  name: "Current",
  value: "11111111-1111-4111-8111-111111111111",
  type: "analysis",
  gameOrigin: { kind: "none" },
};
const backgroundTab: Tab = {
  ...currentTab,
  name: "Background",
  value: "22222222-2222-4222-8222-222222222222",
};

function fileBackedTab(value: string, type: "game" | "repertoire" = "game"): Tab {
  return {
    ...currentTab,
    value,
    gameOrigin: {
      kind: "file",
      gameNumber: 0,
      file: {
        type: "file",
        name: "source.pgn",
        handle: { id: { id: `file-${value}` }, kind: "fileWorkspace" },
        numGames: 1,
        metadata: { type, tags: [] },
        lastModified: 1,
      },
    },
  };
}

let host: HTMLDivElement;
let root: Root;
let jotaiStore: ReturnType<typeof createStore>;
let treeStore: TreeStore;

beforeEach(() => {
  sessionStorage.clear();
  vi.clearAllMocks();
  mocks.modalPropsLog.length = 0;
  mocks.lexPgn.mockReset().mockResolvedValue([{ type: "Outcome", value: "*" }]);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  jotaiStore = createStore();
  jotaiStore.set(tabsAtom, [currentTab, backgroundTab], currentTab.value);
  treeStore = createTreeStore(backgroundTab.value);
  mocks.pickPgnFile.mockResolvedValue({
    type: "file",
    name: "saved.pgn",
    handle: { id: { id: "saved" }, kind: "fileWorkspace" },
    numGames: 1,
    metadata: { type: "game", tags: [] },
    lastModified: 1,
  });
  mocks.readFileGame.mockReset().mockImplementation(async () => ({
    pgn: "*",
    stamp: treeStore.getState().sourceStamp ?? "a".repeat(64),
    revision: "r1",
    present: true,
  }));
  mocks.writeGame
    .mockReset()
    .mockResolvedValue({ stamp: "b".repeat(64), revision: "new-revision" });
  mocks.navigate.mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  closeTreeStore(currentTab.value);
  closeTreeStore(backgroundTab.value);
  removeFileFreshness(currentTab.value);
  removeFileFreshness(backgroundTab.value);
  removeFileFreshness("unavailable-file-save");
  vi.restoreAllMocks();
});

function Owner({ children }: { children: React.ReactNode }) {
  return (
    <Provider store={jotaiStore}>
      <TabCommandsProvider>{children}</TabCommandsProvider>
    </Provider>
  );
}

async function saveAndClose() {
  await act(async () => {
    const buttons = host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button');
    buttons[buttons.length - 1]!.click();
    await Promise.resolve();
  });
}

async function dismissDialog() {
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[data-testid="dismiss-dialog"]')!.click();
  });
}

test("a successful background save forwards the receipt to the captured pending tab", async () => {
  const updateTab = vi.fn(
    (tabId: string, update: React.SetStateAction<Tab>, onAdmitted?: (successor: Tab) => void) =>
      jotaiStore.set(
        tabsAtom,
        (tabs) =>
          tabs.map((tab) =>
            tab.value === tabId ? (typeof update === "function" ? update(tab) : update) : tab,
          ),
        undefined,
        (saved) => onAdmitted?.(saved.tabs.find((tab) => tab.value === tabId)!),
      ),
  );
  const onSaved = vi.fn();
  await act(async () =>
    root.render(
      <Owner>
        <ConfirmChangesModal
          pendingClose={{ tabId: backgroundTab.value, store: treeStore, intent: "close" }}
          tab={backgroundTab}
          updateTab={updateTab}
          onCancel={vi.fn()}
          onDiscard={vi.fn()}
          onSaved={onSaved}
        />
      </Owner>,
    ),
  );

  await saveAndClose();

  expect(updateTab).toHaveBeenCalledWith(
    backgroundTab.value,
    expect.any(Function),
    expect.any(Function),
    expect.any(Function),
  );
  expect(
    jotaiStore.get(tabsAtom).find((tab) => tab.value === backgroundTab.value)?.gameOrigin.kind,
  ).toBe("file");
  expect(onSaved).toHaveBeenCalledOnce();
});

test("a save into a file from the dialog gives the file's other tab the new count", async () => {
  const saved = { id: { id: "saved" }, kind: "fileWorkspace" } as const;
  const sibling = fileBackedTab("44444444-4444-4444-8444-444444444444");
  if (sibling.gameOrigin.kind !== "file") throw new Error("Test tab must be file-backed");
  sibling.gameOrigin.file = { ...sibling.gameOrigin.file, handle: saved, numGames: 1 };
  jotaiStore.set(tabsAtom, (tabs) => [...tabs, sibling]);
  await act(async () =>
    root.render(
      <Owner>
        <ConfirmChangesModal
          pendingClose={{ tabId: backgroundTab.value, store: treeStore, intent: "close" }}
          tab={backgroundTab}
          onCancel={vi.fn()}
          onDiscard={vi.fn()}
          onSaved={vi.fn()}
        />
      </Owner>,
    ),
  );

  await saveAndClose();

  expect(
    jotaiStore.get(tabsAtom).find((tab) => tab.value === sibling.value)?.gameOrigin,
  ).toMatchObject({ file: { handle: saved, numGames: 2 } });
});

test("the dialog shows a close button and its title, and closing it cancels the close", async () => {
  const onCancel = vi.fn();
  const onDiscard = vi.fn();
  const onSaved = vi.fn();
  await act(async () =>
    root.render(
      <Owner>
        <ConfirmChangesModal
          pendingClose={{ tabId: backgroundTab.value, store: treeStore, intent: "close" }}
          tab={backgroundTab}
          onCancel={onCancel}
          onDiscard={onDiscard}
          onSaved={onSaved}
        />
      </Owner>,
    ),
  );

  expect(mocks.modalProps?.withCloseButton).not.toBe(false);
  expect(mocks.modalProps?.title).toBe("Tab.UnsavedChanges");

  await dismissDialog();

  expect(onCancel).toHaveBeenCalledOnce();
  expect(onDiscard).not.toHaveBeenCalled();
  expect(onSaved).not.toHaveBeenCalled();
});

test.each([
  ["close", "Tab.UnsavedChangesConfirm", "Tab.CloseWithoutSaving", "Tab.SaveAndClose"],
  [
    "newAnalysis",
    "Tab.UnsavedChangesConfirmNewAnalysis",
    "Tab.StartNewWithoutSaving",
    "Tab.SaveAndStartNew",
  ],
  ["paste", "Tab.UnsavedChangesConfirmPaste", "Tab.ReplaceWithoutSaving", "Tab.SaveAndReplace"],
  [
    "switchGame",
    "Tab.UnsavedChangesConfirmSwitchGame",
    "Tab.ContinueWithoutSaving",
    "Tab.SaveAndContinue",
  ],
] as const)(
  "a pending %s speaks of what follows the choice",
  async (intent, question, discardLabel, saveLabel) => {
    const onDiscard = vi.fn();
    await act(async () =>
      root.render(
        <Owner>
          <ConfirmChangesModal
            pendingClose={{ tabId: backgroundTab.value, store: treeStore, intent }}
            tab={backgroundTab}
            onCancel={vi.fn()}
            onDiscard={onDiscard}
            onSaved={vi.fn()}
          />
        </Owner>,
      ),
    );

    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain(question);
    const buttons = [...dialog.querySelectorAll("button")].map((button) => button.textContent);
    expect(buttons).toEqual(expect.arrayContaining([discardLabel, saveLabel]));
    await act(async () =>
      [...dialog.querySelectorAll("button")]
        .find((button) => button.textContent === discardLabel)!
        .click(),
    );
    expect(onDiscard).toHaveBeenCalledOnce();
  },
);

test.each([
  ["game", ""],
  ["repertoire", "_chapter"],
] as const)(
  "switching and adding in a %s file ask about the game or chapter, not about closing",
  async (type, suffix) => {
    const tab = fileBackedTab(backgroundTab.value, type);
    const onCancel = vi.fn();
    const common = { tab, onCancel, onSaved: vi.fn() };
    const pending = { tabId: tab.value, store: treeStore };
    const render = (modal: React.ReactNode) => act(async () => root.render(<Owner>{modal}</Owner>));
    const texts = () => {
      const dialog = document.querySelector('[role="dialog"]')!;
      return [
        dialog.querySelector("p")!.textContent,
        ...[...dialog.querySelectorAll("button:not([data-testid])")].map((b) => b.textContent),
      ];
    };

    await render(
      <ConfirmChangesModal
        {...common}
        pendingClose={{ ...pending, intent: "switchGame" }}
        onDiscard={vi.fn()}
      />,
    );
    expect(texts()).toEqual([
      `Tab.UnsavedChangesConfirmSwitchGame${suffix}`,
      "Tab.ContinueWithoutSaving",
      "Tab.SaveAndContinue",
    ]);

    await render(
      <ConfirmChangesModal {...common} pendingClose={{ ...pending, intent: "addGame" }} />,
    );
    expect(texts()).toEqual([
      `Tab.UnsavedChangesConfirmAddGame${suffix}`,
      "Common.Cancel",
      `Tab.SaveAndAddGame${suffix}`,
    ]);
    await act(async () =>
      [...document.querySelectorAll("button")]
        .find((button) => button.textContent === "Common.Cancel")!
        .click(),
    );
    expect(onCancel).toHaveBeenCalledOnce();
  },
);

test("a cleared newAnalysis request keeps its wording while the dialog fades out", async () => {
  const render = (intent: "newAnalysis" | null) =>
    act(async () =>
      root.render(
        <Owner>
          <ConfirmChangesModal
            pendingClose={intent ? { tabId: backgroundTab.value, store: treeStore, intent } : null}
            tab={backgroundTab}
            onCancel={vi.fn()}
            onDiscard={vi.fn()}
            onSaved={vi.fn()}
          />
        </Owner>,
      ),
    );
  await render("newAnalysis");
  mocks.modalPropsLog.length = 0;
  await render(null);

  // The provider's own (never opened) confirmation modal renders too and always shows the close
  // wording, so only this modal can contribute the newAnalysis wording.
  const closing = mocks.modalPropsLog
    .filter((props) => props.opened === false && props.title === "Tab.UnsavedChanges")
    .map((props) => renderToStaticMarkup(<>{props.children}</>));
  expect(closing).toContainEqual(expect.stringContaining("Tab.UnsavedChangesConfirmNewAnalysis"));
  expect(closing).toContainEqual(expect.stringContaining("Tab.StartNewWithoutSaving"));
});

test("a close request after a newAnalysis one switches the same dialog back to the close wording", async () => {
  const render = (intent: "close" | "newAnalysis" | null) =>
    act(async () =>
      root.render(
        <Owner>
          <ConfirmChangesModal
            pendingClose={intent ? { tabId: backgroundTab.value, store: treeStore, intent } : null}
            tab={backgroundTab}
            onCancel={vi.fn()}
            onDiscard={vi.fn()}
            onSaved={vi.fn()}
          />
        </Owner>,
      ),
    );
  await render("newAnalysis");
  await render(null);
  await render("close");
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("Tab.CloseWithoutSaving");
  expect(dialog.textContent).not.toContain("Tab.StartNewWithoutSaving");

  mocks.modalPropsLog.length = 0;
  await render(null);
  const closing = mocks.modalPropsLog
    .filter((props) => props.opened === false && props.title === "Tab.UnsavedChanges")
    .map((props) => renderToStaticMarkup(<>{props.children}</>));
  expect(closing.some((markup) => markup.includes("Tab.StartNewWithoutSaving"))).toBe(false);
});

test("first-save pending close retains a no-throw subscriber edit and saves it later with game CAS", async () => {
  treeStore.getState().setComment("Captured first save");
  const onSaved = vi.fn();
  const onCancel = vi.fn();
  function PendingCloseHarness() {
    const tabs = useAtomValue(tabsAtom);
    const liveTab = tabs.find((tab) => tab.value === backgroundTab.value)!;
    const [pending, setPending] = useState(true);
    return (
      <ConfirmChangesModal
        pendingClose={
          pending ? { tabId: backgroundTab.value, store: treeStore, intent: "close" } : null
        }
        tab={liveTab}
        onCancel={onCancel}
        onDiscard={vi.fn()}
        onSaved={() => {
          onSaved();
          setPending(false);
        }}
      />
    );
  }
  await act(async () =>
    root.render(
      <Owner>
        <PendingCloseHarness />
      </Owner>,
    ),
  );
  const unsubscribe = jotaiStore.sub(tabsAtom, () =>
    treeStore.getState().setComment("No-throw close subscriber edit"),
  );
  try {
    await saveAndClose();
  } finally {
    unsubscribe();
  }
  expect(onSaved).not.toHaveBeenCalled();
  expect(onCancel).not.toHaveBeenCalled();
  expect(host.querySelector('[role="dialog"]')?.textContent).toContain("Tab.SaveSuperseded");
  expect(treeStore.getState()).toMatchObject({
    dirty: true,
    sourceStamp: "b".repeat(64),
    appendAttempted: false,
    root: { comment: "No-throw close subscriber edit" },
  });
  tabStorage.flush();
  expect(new TabStorageRepository().read(backgroundTab.value)?.state).toMatchObject({
    dirty: true,
    root: { comment: "No-throw close subscriber edit" },
  });
  mocks.writeGame.mockResolvedValueOnce({
    stamp: "c".repeat(64),
    revision: "close-subscriber-cas",
  });
  await saveAndClose();
  expect(mocks.writeGame).toHaveBeenLastCalledWith(
    { id: { id: "saved" }, kind: "fileWorkspace" },
    1,
    expect.stringContaining("No-throw close subscriber edit"),
    { kind: "game", stamp: "b".repeat(64) },
  );
  expect(mocks.pickPgnFile).toHaveBeenCalledOnce();
  expect(onSaved).toHaveBeenCalledOnce();
  expect(host.querySelector('[role="dialog"]')).toBeNull();
});

test("a failed fresh background append keeps its captured pending close open", async () => {
  treeStore.getState().setComment("Captured background edits");
  const currentTree = createTreeStore(currentTab.value);
  currentTree.getState().setComment("Active tab edits");
  const currentState = currentTree.getState();
  let rejectAppend!: (error: Error) => void;
  mocks.writeGame.mockReturnValueOnce(
    new Promise((_resolve, reject) => {
      rejectAppend = reject;
    }),
  );
  const onSaved = vi.fn();
  const onCancel = vi.fn();
  const updateTab = vi.fn((tabId: string, update: React.SetStateAction<Tab>) =>
    jotaiStore.set(tabsAtom, (tabs) =>
      tabs.map((tab) =>
        tab.value === tabId ? (typeof update === "function" ? update(tab) : update) : tab,
      ),
    ),
  );
  await act(async () =>
    root.render(
      <Owner>
        <ConfirmChangesModal
          pendingClose={{ tabId: backgroundTab.value, store: treeStore, intent: "close" }}
          tab={backgroundTab}
          updateTab={updateTab}
          onCancel={onCancel}
          onDiscard={vi.fn()}
          onSaved={onSaved}
        />
      </Owner>,
    ),
  );

  await saveAndClose();
  expect(mocks.pickPgnFile).toHaveBeenCalledExactlyOnceWith("export");
  expect(mocks.readFileGame).not.toHaveBeenCalled();
  expect(mocks.writeGame).toHaveBeenCalledExactlyOnceWith(
    { id: { id: "saved" }, kind: "fileWorkspace" },
    1,
    expect.stringContaining("Captured background edits"),
    { kind: "append" },
  );
  expect(jotaiStore.get(currentTabAtom)).toEqual(currentTab);
  expect(currentTree.getState()).toBe(currentState);
  await act(async () => rejectAppend(new Error("destination unavailable")));

  expect(
    jotaiStore.get(tabsAtom).find((tab) => tab.value === backgroundTab.value)?.gameOrigin,
  ).toEqual({ kind: "none" });
  expect(treeStore.getState()).toMatchObject({
    dirty: true,
    appendAttempted: true,
    root: { comment: "Captured background edits" },
  });
  expect(currentTree.getState()).toBe(currentState);
  expect(updateTab).not.toHaveBeenCalled();
  expect(onSaved).not.toHaveBeenCalled();
  expect(onCancel).not.toHaveBeenCalled();
  expect(jotaiStore.get(currentTabAtom)).toEqual(currentTab);
  expect(host.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain(
    "destination unavailable",
  );
});

test("a typed current-tab save failure is shown and keeps the modal open", async () => {
  const currentTreeStore = createTreeStore(currentTab.value);
  const save = vi.spyOn(currentTreeStore.getState(), "save");
  mocks.writeGame.mockRejectedValueOnce(new Error("typed write failure"));
  const onSaved = vi.fn();
  const onCancel = vi.fn();
  const show = (open: boolean) =>
    act(async () =>
      root.render(
        <Owner>
          <ConfirmChangesModal
            pendingClose={
              open ? { tabId: currentTab.value, store: currentTreeStore, intent: "addGame" } : null
            }
            onCancel={onCancel}
            onSaved={onSaved}
          />
        </Owner>,
      ),
    );
  await show(true);

  await saveAndClose();

  expect(jotaiStore.get(currentTabAtom)?.gameOrigin).toEqual({ kind: "none" });
  expect(mocks.writeGame).toHaveBeenCalledOnce();
  expect(save).not.toHaveBeenCalled();
  expect(onSaved).not.toHaveBeenCalled();
  expect(onCancel).not.toHaveBeenCalled();
  expect(host.querySelector('[role="dialog"]')?.textContent).toContain("typed write failure");

  // Asked again later, the dialog starts without the earlier reason.
  await show(false);
  await show(true);
  expect(host.querySelector('[role="dialog"]')).not.toBeNull();
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

async function startUnavailableRecoveryClose() {
  const sourceTab = fileBackedTab(backgroundTab.value);
  jotaiStore.set(tabsAtom, [currentTab, sourceTab], currentTab.value);
  treeStore.getState().setState({ ...defaultTree(), dirty: true, sourceStamp: "a".repeat(64) });
  treeStore.getState().setComment("Captured recovery edits");
  setFileFreshness(sourceTab.value, "unavailable");
  let resolveAppend!: (written: { stamp: string; revision: string }) => void;
  mocks.writeGame.mockReturnValueOnce(
    new Promise((resolve) => {
      resolveAppend = resolve;
    }),
  );
  const onSaved = vi.fn();
  const onCancel = vi.fn();
  const closeTab = vi.fn();
  function RecoveryCloseHarness() {
    const tabs = useAtomValue(tabsAtom);
    const liveTab = tabs.find((tab) => tab.value === sourceTab.value)!;
    const [pending, setPending] = useState(true);
    return (
      <TreeStateContext.Provider value={treeStore}>
        <FileFreshnessGate tab={liveTab} closeTab={closeTab}>
          <div>board</div>
        </FileFreshnessGate>
        <ConfirmChangesModal
          pendingClose={
            pending ? { tabId: sourceTab.value, store: treeStore, intent: "close" } : null
          }
          tab={liveTab}
          onCancel={onCancel}
          onDiscard={vi.fn()}
          onSaved={() => {
            onSaved();
            setPending(false);
          }}
        />
      </TreeStateContext.Provider>
    );
  }
  await act(async () =>
    root.render(
      <Owner>
        <RecoveryCloseHarness />
      </Owner>,
    ),
  );
  await saveAndClose();
  await vi.waitFor(() => expect(mocks.writeGame).toHaveBeenCalledOnce());
  expect(mocks.writeGame).toHaveBeenCalledWith(
    { id: { id: "saved" }, kind: "fileWorkspace" },
    1,
    expect.stringContaining("Captured recovery edits"),
    { kind: "append" },
  );
  return { resolveAppend, onSaved, onCancel, closeTab, sourceTab };
}

test("unavailable recovery keeps a pending close open for later edits, then CAS saves them before closing", async () => {
  const { resolveAppend, onSaved, onCancel, closeTab, sourceTab } =
    await startUnavailableRecoveryClose();
  await act(async () => treeStore.getState().setComment("Later recovery edit"));
  await act(async () => resolveAppend({ stamp: "b".repeat(64), revision: "recovery-append" }));
  expect(onSaved).not.toHaveBeenCalled();
  expect(onCancel).not.toHaveBeenCalled();
  expect(closeTab).not.toHaveBeenCalled();
  expect(host.querySelector('[role="dialog"]')?.textContent).toContain("Tab.SaveSuperseded");
  expect(treeStore.getState()).toMatchObject({
    dirty: true,
    appendAttempted: false,
    sourceStamp: "b".repeat(64),
    root: { comment: "Later recovery edit" },
  });
  expect(
    jotaiStore.get(tabsAtom).find((tab) => tab.value === sourceTab.value)?.gameOrigin,
  ).toMatchObject({
    kind: "file",
    gameNumber: 1,
    file: { numGames: 2, handle: { id: { id: "saved" } } },
  });
  expect(jotaiStore.get(currentTabAtom)).toEqual(currentTab);
  mocks.writeGame.mockResolvedValueOnce({ stamp: "c".repeat(64), revision: "latest-edits" });
  await saveAndClose();
  expect(mocks.writeGame).toHaveBeenCalledTimes(2);
  expect(mocks.writeGame).toHaveBeenLastCalledWith(
    { id: { id: "saved" }, kind: "fileWorkspace" },
    1,
    expect.stringContaining("Later recovery edit"),
    { kind: "game", stamp: "b".repeat(64) },
  );
  expect(mocks.pickPgnFile).toHaveBeenCalledOnce();
  expect(onSaved).toHaveBeenCalledOnce();
  expect(treeStore.getState()).toMatchObject({ dirty: false, sourceStamp: "c".repeat(64) });
  expect(host.querySelector('[role="dialog"]')).toBeNull();
});

test("unavailable recovery keeps close pending after an admitted subscriber failure and later CAS saves newer edits", async () => {
  const { resolveAppend, onSaved, onCancel, closeTab, sourceTab } =
    await startUnavailableRecoveryClose();
  await act(async () => treeStore.getState().setComment("Later recovery observer edit"));
  const unsubscribe = jotaiStore.sub(tabsAtom, () => {
    throw new Error("Recovery close workspace subscriber failed");
  });
  try {
    await act(async () => resolveAppend({ stamp: "b".repeat(64), revision: "recovery-observer" }));
    expect(host.querySelector('[role="dialog"]')?.textContent).toContain(
      "Recovery close workspace subscriber failed",
    );
    expect(onSaved).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    expect(closeTab).not.toHaveBeenCalled();
    expect(treeStore.getState()).toMatchObject({
      dirty: true,
      appendAttempted: false,
      sourceStamp: "b".repeat(64),
      root: { comment: "Later recovery observer edit" },
    });
    expect(
      jotaiStore.get(tabsAtom).find((tab) => tab.value === sourceTab.value)?.gameOrigin,
    ).toMatchObject({ kind: "file", gameNumber: 1 });
  } finally {
    unsubscribe();
  }
  mocks.writeGame.mockResolvedValueOnce({
    stamp: "c".repeat(64),
    revision: "later-observer-edits",
  });
  await saveAndClose();
  expect(mocks.writeGame).toHaveBeenLastCalledWith(
    { id: { id: "saved" }, kind: "fileWorkspace" },
    1,
    expect.stringContaining("Later recovery observer edit"),
    { kind: "game", stamp: "b".repeat(64) },
  );
  expect(mocks.pickPgnFile).toHaveBeenCalledOnce();
  expect(onSaved).toHaveBeenCalledOnce();
});

test("unavailable recovery closes normally when the appended snapshot contains all current edits", async () => {
  const { resolveAppend, onSaved, onCancel } = await startUnavailableRecoveryClose();
  await act(async () => resolveAppend({ stamp: "b".repeat(64), revision: "clean-recovery" }));
  expect(onSaved).toHaveBeenCalledOnce();
  expect(onCancel).not.toHaveBeenCalled();
  expect(treeStore.getState()).toMatchObject({
    dirty: false,
    appendAttempted: false,
    sourceStamp: "b".repeat(64),
  });
  expect(mocks.writeGame).toHaveBeenCalledOnce();
  expect(host.querySelector('[role="dialog"]')).toBeNull();
});

test("close-tab conflict closes the dialog, keeps the tab, and activates it", async () => {
  const sourceTab = fileBackedTab(backgroundTab.value);
  jotaiStore.set(tabsAtom, [currentTab, sourceTab], currentTab.value);
  const sourceTree = defaultTree();
  sourceTree.sourceStamp = "a".repeat(64);
  sourceTree.dirty = true;
  treeStore.getState().setState(sourceTree);
  const onCancel = vi.fn();
  const onSaved = vi.fn();
  const updateTab = vi.fn();
  mocks.writeGame.mockRejectedValueOnce({
    tag: "backend-error",
    category: "stale-game",
    message: "The game changed on disk",
  });

  function PendingCloseHarness() {
    const [pendingClose, setPendingClose] = useState<{
      tabId: string;
      store: TreeStore;
      intent: "close";
    } | null>({ tabId: sourceTab.value, store: treeStore, intent: "close" });
    return (
      <Owner>
        <ConfirmChangesModal
          pendingClose={pendingClose}
          tab={sourceTab}
          updateTab={updateTab}
          onCancel={() => {
            onCancel();
            setPendingClose(null);
          }}
          onDiscard={vi.fn()}
          onSaved={onSaved}
        />
      </Owner>
    );
  }

  await act(async () => root.render(<PendingCloseHarness />));
  await saveAndClose();

  expect(onCancel).toHaveBeenCalledOnce();
  expect(onSaved).not.toHaveBeenCalled();
  expect(updateTab).not.toHaveBeenCalled();
  expect(jotaiStore.get(tabsAtom)).toContainEqual(sourceTab);
  expect(jotaiStore.get(activeTabAtom)).toBe(sourceTab.value);
  expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith({ to: "/" });
  expect(host.querySelector('[role="dialog"]')).toBeNull();
});

test("page-switch conflict leaves the tree and selected game in place", async () => {
  const sourceTab = fileBackedTab(currentTab.value);
  jotaiStore.set(tabsAtom, [sourceTab], sourceTab.value);
  const currentTree = createTreeStore(currentTab.value);
  const sourceTree = defaultTree();
  sourceTree.sourceStamp = "a".repeat(64);
  sourceTree.dirty = true;
  currentTree.getState().setState(sourceTree);
  mocks.writeGame.mockRejectedValueOnce({
    tag: "backend-error",
    category: "stale-game",
    message: "The game changed on disk",
  });
  const onCancel = vi.fn();
  const onSaved = vi.fn();

  await act(async () =>
    root.render(
      <Owner>
        <ConfirmChangesModal
          pendingClose={{ tabId: sourceTab.value, store: currentTree, intent: "switchGame" }}
          onCancel={onCancel}
          onDiscard={vi.fn()}
          onSaved={onSaved}
          tab={sourceTab}
          updateTab={(tabId, update) =>
            jotaiStore.set(tabsAtom, (tabs) =>
              tabs.map((tab) =>
                tab.value === tabId ? (typeof update === "function" ? update(tab) : update) : tab,
              ),
            )
          }
        />
      </Owner>,
    ),
  );
  await saveAndClose();

  expect(onCancel).toHaveBeenCalledOnce();
  expect(onSaved).not.toHaveBeenCalled();
  expect(currentTree.getState()).toMatchObject({ dirty: true, sourceStamp: "a".repeat(64) });
  expect(jotaiStore.get(currentTabAtom)?.gameOrigin).toMatchObject({ gameNumber: 0 });
});

test("Save on an unavailable tab runs the registered append action", async () => {
  const action = vi.fn(async () => true);
  const unregister = registerFileConflictSave(backgroundTab.value, action);
  setFileFreshness(backgroundTab.value, "unavailable");
  const onSaved = vi.fn();

  await act(async () =>
    root.render(
      <Owner>
        <ConfirmChangesModal
          pendingClose={{ tabId: backgroundTab.value, store: treeStore, intent: "close" }}
          tab={backgroundTab}
          onCancel={vi.fn()}
          onDiscard={vi.fn()}
          onSaved={onSaved}
        />
      </Owner>,
    ),
  );
  await saveAndClose();

  expect(action).toHaveBeenCalledOnce();
  expect(onSaved).toHaveBeenCalledOnce();
  expect(mocks.writeGame).not.toHaveBeenCalled();
  expect(mocks.navigate).not.toHaveBeenCalled();
  unregister();
});

test("Save for an unavailable tab with no registered action shows the tab and stops the close", async () => {
  setFileFreshness(backgroundTab.value, "unavailable");
  const onSaved = vi.fn();
  const onCancel = vi.fn();

  await act(async () =>
    root.render(
      <Owner>
        <ConfirmChangesModal
          pendingClose={{ tabId: backgroundTab.value, store: treeStore, intent: "close" }}
          tab={backgroundTab}
          onCancel={onCancel}
          onDiscard={vi.fn()}
          onSaved={onSaved}
        />
      </Owner>,
    ),
  );
  await saveAndClose();

  expect(onSaved).not.toHaveBeenCalled();
  expect(onCancel).toHaveBeenCalledOnce();
  expect(jotaiStore.get(activeTabAtom)).toBe(backgroundTab.value);
  expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith({ to: "/" });
  expect(host.querySelector('[role="dialog"]')?.textContent).not.toContain(
    "FileFreshness.SaveAsNewGameFailed",
  );
});

test("Save for an unavailable tab keeps today's failure when the registered action returns false", async () => {
  const action = vi.fn(async () => false);
  const unregister = registerFileConflictSave(backgroundTab.value, action);
  setFileFreshness(backgroundTab.value, "unavailable");
  const onSaved = vi.fn();
  const onCancel = vi.fn();

  await act(async () =>
    root.render(
      <Owner>
        <ConfirmChangesModal
          pendingClose={{ tabId: backgroundTab.value, store: treeStore, intent: "close" }}
          tab={backgroundTab}
          onCancel={onCancel}
          onDiscard={vi.fn()}
          onSaved={onSaved}
        />
      </Owner>,
    ),
  );
  await saveAndClose();

  expect(action).toHaveBeenCalledOnce();
  expect(onSaved).not.toHaveBeenCalled();
  expect(onCancel).not.toHaveBeenCalled();
  expect(mocks.navigate).not.toHaveBeenCalled();
  expect(host.querySelector('[role="dialog"]')?.textContent).toContain(
    "FileFreshness.SaveAsNewGameFailed",
  );
  unregister();
});

test("Save shows the real Gate append failure inside the unavailable-tab modal", async () => {
  const unavailableTab = fileBackedTab("unavailable-file-save");
  jotaiStore.set(tabsAtom, [currentTab, unavailableTab], currentTab.value);
  const unavailableStore = createTreeStore(unavailableTab.value);
  const updateTab = (tabId: string, update: React.SetStateAction<Tab>) =>
    jotaiStore.set(tabsAtom, (tabs) =>
      tabs.map((tab) =>
        tab.value === tabId ? (typeof update === "function" ? update(tab) : update) : tab,
      ),
    );
  setFileFreshness(unavailableTab.value, "unavailable");
  mocks.writeGame.mockRejectedValueOnce({
    tag: "backend-error",
    category: "permission",
    message: "The selected PGN cannot be written",
  });
  const onSaved = vi.fn();

  await act(async () =>
    root.render(
      <Owner>
        <TreeStateContext.Provider value={unavailableStore}>
          <FileFreshnessGate tab={unavailableTab} closeTab={vi.fn()}>
            <div>board</div>
          </FileFreshnessGate>
          <ConfirmChangesModal
            pendingClose={{ tabId: unavailableTab.value, store: unavailableStore, intent: "close" }}
            tab={unavailableTab}
            updateTab={updateTab}
            onCancel={vi.fn()}
            onDiscard={vi.fn()}
            onSaved={onSaved}
          />
        </TreeStateContext.Provider>
      </Owner>,
    ),
  );
  await saveAndClose();

  expect(onSaved).not.toHaveBeenCalled();
  expect(mocks.writeGame).toHaveBeenCalledWith(
    expect.objectContaining({ id: { id: "saved" } }),
    1,
    expect.any(String),
    { kind: "append" },
  );
  expect(host.querySelector('[role="dialog"]')?.textContent).toContain("Files.Refusal.Permission");
});

test("pending save ignores dialog dismiss and still completes onSaved", async () => {
  let resolveWrite!: (written: { stamp: string; revision: string }) => void;
  mocks.writeGame.mockReturnValueOnce(
    new Promise((resolve) => {
      resolveWrite = resolve;
    }),
  );
  const onSaved = vi.fn();
  const onCancel = vi.fn();

  function PendingCloseHarness() {
    const [pendingClose, setPendingClose] = useState<{
      tabId: string;
      store: TreeStore;
      intent: "close";
    } | null>({ tabId: backgroundTab.value, store: treeStore, intent: "close" });
    return (
      <Owner>
        <ConfirmChangesModal
          pendingClose={pendingClose}
          tab={backgroundTab}
          onCancel={() => {
            onCancel();
            setPendingClose(null);
          }}
          onDiscard={vi.fn()}
          onSaved={onSaved}
        />
      </Owner>
    );
  }

  await act(async () => root.render(<PendingCloseHarness />));
  await saveAndClose();
  await dismissDialog();

  expect(onCancel).not.toHaveBeenCalled();
  expect(host.querySelector('[role="dialog"]')).not.toBeNull();

  await act(async () => resolveWrite({ stamp: "b".repeat(64), revision: "new-revision" }));
  expect(onSaved).toHaveBeenCalledOnce();

  await dismissDialog();
  expect(onCancel).toHaveBeenCalledOnce();
  expect(host.querySelector('[role="dialog"]')).toBeNull();
});

test("closing a new line asks for its name and saves it under that name", async () => {
  const draftTab: Tab = {
    ...backgroundTab,
    name: "New game",
    gameOrigin: {
      kind: "fileDraft",
      file: {
        type: "file",
        name: "Weiß_Caro Kann.pgn",
        handle: { id: { id: "repertoire" }, kind: "fileWorkspace" },
        numGames: 8,
        metadata: { type: "repertoire", tags: [] },
        lastModified: 1,
      },
    },
  };
  jotaiStore.set(tabsAtom, [currentTab, draftTab], currentTab.value);
  const saved: { white: string; tabName?: string }[] = [];
  const save = vi.spyOn(tabs, "saveToFile").mockImplementation(async (args) => {
    saved.push({
      white: args.store.getState().headers.white,
      tabName: jotaiStore.get(tabsAtom).find((tab) => tab.value === draftTab.value)?.name,
    });
    return "saved";
  });
  const onSaved = vi.fn();
  await act(async () =>
    root.render(
      <Owner>
        <ConfirmChangesModal
          pendingClose={{ tabId: draftTab.value, store: treeStore, intent: "close" }}
          tab={draftTab}
          onCancel={vi.fn()}
          onDiscard={vi.fn()}
          onSaved={onSaved}
        />
      </Owner>,
    ),
  );
  const field = host.querySelector<HTMLInputElement>('input[aria-label="line name"]')!;
  expect(field.value).toBe("");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      field,
      "Two Knights",
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await saveAndClose();

  expect(save).toHaveBeenCalledOnce();
  expect(saved).toEqual([{ white: "Two Knights", tabName: "Two Knights" }]);
  expect(onSaved).toHaveBeenCalledOnce();
});

test("closing a stored game shows no name fields", async () => {
  await act(async () =>
    root.render(
      <Owner>
        <ConfirmChangesModal
          pendingClose={{ tabId: backgroundTab.value, store: treeStore, intent: "close" }}
          tab={backgroundTab}
          onCancel={vi.fn()}
          onDiscard={vi.fn()}
          onSaved={vi.fn()}
        />
      </Owner>,
    ),
  );
  expect(host.querySelector("input")).toBeNull();
});
