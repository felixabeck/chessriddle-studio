import { MantineProvider } from "@mantine/core";
import { Provider, createStore } from "jotai";
import {
  coachLookupAtom,
  comparisonDbAtom,
  explorerDatabaseFiltersAtom,
  referenceDbAtom,
  setExplorerFiltersAtom,
  tabsAtom,
} from "@/state/atoms";
import { act } from "react";
import { createRoot } from "react-dom/client";
import useSWR, { SWRConfig } from "swr";
import { fileWriteRevision } from "@/platform/fileWrites";
import { startFileRevisionPoll } from "@/state/fileFreshness";
import { afterEach, assert, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import type { CollectionDescriptor } from "@/bindings";
import { chooseLibraryMenuItem, libraryMenuButton } from "@/tests/libraryMenu";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import enUS from "@/translation/en-US.json";
import {
  CollectionMigration,
  LinkedCollectionActions,
  MissingCollectionDetail,
  useLinkedCollection,
} from "./LinkedCollection";
import { openDatabaseTab } from "@/components/databases/openDatabaseTab";
import { readDatabaseTabs, resetDatabaseTabs } from "@/tests/databaseTabs";

const mocks = vi.hoisted(() => ({
  collectionForDatabase: vi.fn(),
  rebuildLinkedCollection: vi.fn(),
  appendCollectionGames: vi.fn(),
  editLinkedCollection: vi.fn(),
  getPlayers: vi.fn(),
  getPlayer: vi.fn(),
  getDatabaseWorkspace: vi.fn(),
  createWorkspaceDatabase: vi.fn(),
  restoreCollectionArchive: vi.fn(),
  reselectLinkedCollection: vi.fn(),
  removeMissingCollection: vi.fn(),
  clearGames: vi.fn(),
  migrateLinkedCollection: vi.fn(),
  pickPgnFile: vi.fn(),
  navigate: vi.fn(),
  notify: vi.fn(),
}));
vi.mock("@/platform/tauri", () => ({ tauri: mocks }));
vi.mock("@/utils/files", () => ({ pickPgnFile: mocks.pickPgnFile }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("@mantine/notifications", () => ({ notifications: { show: mocks.notify } }));
vi.mock("react-i18next", async () => {
  const english = (await import("@/translation/en-US.json")).default.translation as Record<
    string,
    string
  >;
  const t = (key: string, options?: { defaultValue?: string }) =>
    english[key] ?? options?.defaultValue ?? key;
  return { useTranslation: () => ({ t, i18n: { language: "en-US" } }) };
});
const source = {
  type: "file" as const,
  name: "Source",
  handle: { id: { id: "source" }, kind: "fileWorkspace" as const },
  numGames: 2,
  metadata: { type: "game" as const, tags: [] },
  lastModified: 0,
};
const sourceFile = { file: source, path: "Openings / Source" };
const workspace = { id: { id: "workspace" }, kind: "fileWorkspace" as const };
const collection: CollectionDescriptor = {
  id: "22222222-2222-4222-8222-222222222222",
  name: "Source",
  file: source.handle,
  database: { id: { id: "cache" }, kind: "database" },
  account: null,
  status: "ready",
  generation: "one",
  omitted: 0,
  retiredDatabase: { id: { id: "old" }, kind: "database" },
  fetchSinceMs: null,
};
let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
let jotai: ReturnType<typeof createStore>;
const originalScroll = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
const label = (key: string) => (enUS.translation as Record<string, string>)[key] ?? key;
const button = (key: string) =>
  [...document.querySelectorAll("button")].find((node) => node.textContent === label(key))!;
const choose = (key: string) => chooseLibraryMenuItem(label(key));
const dialogButton = (key: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
    (node) => node.textContent === label(key),
  )!;
const input = (key: string) =>
  document.getElementById(
    [...document.querySelectorAll("label")].find((node) => node.textContent === label(key))!
      .htmlFor,
  ) as HTMLInputElement;
async function fill(key: string, value: string) {
  // A dialog's content mounts with its opening transition.
  await vi.waitFor(() =>
    expect([...document.querySelectorAll("label")].map((node) => node.textContent)).toContain(
      label(key),
    ),
  );
  await act(async () => {
    const node = input(key);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function select(key: string, text: string) {
  await act(async () => input(key).click());
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((node) => node.textContent === text)!
      .click(),
  );
}
async function render(child: React.ReactNode) {
  await act(async () =>
    root.render(
      <MantineProvider>
        <Provider store={jotai}>
          <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
            {child}
          </SWRConfig>
        </Provider>
      </MantineProvider>,
    ),
  );
}
beforeEach(() => {
  jotai = createStore();
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  installMatchMediaStub();
  installResizeObserverStub();
  vi.clearAllMocks();
  mocks.collectionForDatabase.mockResolvedValue(collection);
  mocks.pickPgnFile.mockResolvedValue(source);
  mocks.appendCollectionGames.mockResolvedValue({
    appended: 1,
    committed: true,
    indexReady: false,
    durabilityConfirmed: true,
  });
  mocks.getDatabaseWorkspace.mockResolvedValue({
    root: { id: { id: "root" }, kind: "databaseRoot" },
    displayName: "Databases",
  });
  mocks.createWorkspaceDatabase.mockResolvedValue({ id: { id: "restored" }, kind: "database" });
  mocks.migrateLinkedCollection.mockResolvedValue(collection);
  mocks.getPlayers.mockResolvedValue({ data: [{ id: 7, name: "Carlsen, Magnus" }], count: null });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  if (originalScroll) Object.defineProperty(Element.prototype, "scrollIntoView", originalScroll);
  else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
});

test("linked controls dispatch file-domain append, confirmed bulk edits, rebuild and archive restore", async () => {
  await render(
    <MissingCollectionDetail
      collections={[]}
      collection={{ ...collection, omitted: 1 }}
      workspace={workspace}
      files={[sourceFile]}
    />,
  );
  await act(async () => button("Collections.SearchGames").click());
  const [tab] = readDatabaseTabs();
  expect(tab?.database.id.id).toBe("cache");
  expect(mocks.navigate).toHaveBeenCalledWith({
    to: "/database-tabs/$tabId",
    params: { tabId: tab!.id },
  });
  resetDatabaseTabs();
  await act(async () => button("Databases.Settings.AddGames").click());
  expect(mocks.appendCollectionGames).toHaveBeenCalledWith(collection.id, source.handle);
  expect(host.textContent).toContain(label("Collections.CommittedPending"));
  for (const key of ["Databases.Settings.RemoveEmpty", "Databases.Settings.RemoveDup"]) {
    const edits = mocks.editLinkedCollection.mock.calls.length;
    await choose(key);
    // Asks first.
    expect(mocks.editLinkedCollection).toHaveBeenCalledTimes(edits);
    await vi.waitFor(() => expect(dialogButton(key)).toBeDefined());
    await act(async () => dialogButton(key).click());
    expect(mocks.editLinkedCollection).toHaveBeenCalledTimes(edits + 1);
  }
  expect(mocks.editLinkedCollection).toHaveBeenCalledWith(collection.id, collection.generation, {
    kind: "cleanup",
    empty: true,
    duplicates: false,
  });
  expect(mocks.editLinkedCollection).toHaveBeenCalledWith(collection.id, collection.generation, {
    kind: "cleanup",
    empty: false,
    duplicates: true,
  });
  await choose("Collections.Rebuild");
  expect(mocks.rebuildLinkedCollection).toHaveBeenCalledWith(collection.id, true);
  await act(async () => button("Collections.Restore").click());
  expect(mocks.restoreCollectionArchive).toHaveBeenCalledWith(collection.id, {
    id: { id: "restored" },
    kind: "database",
  });
});

const suggestions = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')];

test("Replace player name takes only a player found in the file, in the file's own spelling", async () => {
  await render(
    <MissingCollectionDetail
      collections={[]}
      collection={collection}
      workspace={workspace}
      files={[sourceFile]}
    />,
  );
  await choose("Collections.ReplacePlayer");
  await fill("Collections.PlayerTo", "Carlsen, M.");
  await fill("Collections.PlayerFrom", "Magnus Carlsen");
  await vi.waitFor(() => expect(suggestions()).toHaveLength(1));
  expect(mocks.getPlayers).toHaveBeenLastCalledWith(
    collection.database,
    expect.objectContaining({ name: "Magnus Carlsen" }),
    expect.anything(),
  );
  // The typed name is in no game.
  expect(button("Collections.ReplacePlayer.Confirm").disabled).toBe(true);

  await act(async () => suggestions()[0]!.click());
  expect(input("Collections.PlayerFrom").value).toBe("Carlsen, Magnus");
  // Both names are needed.
  await fill("Collections.PlayerTo", "");
  expect(button("Collections.ReplacePlayer.Confirm").disabled).toBe(true);
  await fill("Collections.PlayerTo", "Carlsen, M.");
  mocks.editLinkedCollection.mockRejectedValueOnce(new Error("file changed"));
  await act(async () => button("Collections.ReplacePlayer.Confirm").click());
  // A refusal keeps the dialog and both names.
  expect(input("Collections.PlayerFrom").value).toBe("Carlsen, Magnus");
  expect(input("Collections.PlayerTo").value).toBe("Carlsen, M.");

  // Editing the chosen name takes the choice back.
  await fill("Collections.PlayerFrom", "Carlsen, Magnus ");
  expect(button("Collections.ReplacePlayer.Confirm").disabled).toBe(true);
  await vi.waitFor(() => expect(mocks.getPlayers).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(suggestions()).toHaveLength(1));
  await act(async () => suggestions()[0]!.click());

  await act(async () => button("Collections.ReplacePlayer.Confirm").click());
  expect(mocks.editLinkedCollection).toHaveBeenCalledTimes(2);
  expect(mocks.editLinkedCollection).toHaveBeenLastCalledWith(
    collection.id,
    collection.generation,
    { kind: "renamePlayer", from: "Carlsen, Magnus", to: "Carlsen, M." },
  );
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
});

async function openWithChosenPlayer() {
  await choose("Collections.ReplacePlayer");
  await fill("Collections.PlayerFrom", "Carlsen");
  await vi.waitFor(() => expect(suggestions()).toHaveLength(1));
  await act(async () => suggestions()[0]!.click());
  await fill("Collections.PlayerTo", "Carlsen, M.");
  expect(button("Collections.ReplacePlayer.Confirm").disabled).toBe(false);
}

test("a dismissed player replacement opens empty again", async () => {
  await render(
    <MissingCollectionDetail
      collections={[]}
      collection={collection}
      workspace={workspace}
      files={[sourceFile]}
    />,
  );
  await openWithChosenPlayer();
  await act(async () =>
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  await choose("Collections.ReplacePlayer");
  await vi.waitFor(() => expect(dialogButton("Collections.ReplacePlayer.Confirm")).toBeDefined());
  expect(input("Collections.PlayerFrom").value).toBe("");
  expect(input("Collections.PlayerTo").value).toBe("");
  // The old id could name another player in a rebuilt index.
  expect(mocks.getPlayer).not.toHaveBeenCalled();
});

/** Runs the app's file check on demand; the returned function has it read `next`. */
function pollCollections() {
  let focus = () => undefined as void;
  onTestFinished(
    startFileRevisionPoll({
      getTabs: () => [],
      fileRevision: vi.fn(),
      subscribeFocus: (callback) => {
        focus = callback;
        return () => undefined;
      },
    }),
  );
  return async (next: CollectionDescriptor) => {
    mocks.collectionForDatabase.mockResolvedValue(next);
    await act(async () => focus());
  };
}

test("a player replacement whose index goes away closes and does not come back by itself", async () => {
  const readCollection = pollCollections();
  await render(
    <MissingCollectionDetail
      collections={[]}
      collection={collection}
      workspace={workspace}
      files={[sourceFile]}
    />,
  );
  await openWithChosenPlayer();
  await readCollection({ ...collection, status: "retired", database: null });
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  await readCollection(collection);
  await vi.waitFor(() => expect(button("Collections.SearchGames").disabled).toBe(false));
  // A dialog that came back would mount with its opening transition, a few frames later.
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test("a file that changes behind the open player replacement takes the chosen player back", async () => {
  const readCollection = pollCollections();
  await render(
    <MissingCollectionDetail
      collections={[]}
      collection={collection}
      workspace={workspace}
      files={[sourceFile]}
    />,
  );
  await openWithChosenPlayer();
  await readCollection({ ...collection, generation: "two" });
  await vi.waitFor(() => expect(input("Collections.PlayerFrom").value).toBe(""));
  expect(input("Collections.PlayerTo").value).toBe("Carlsen, M.");
  expect(button("Collections.ReplacePlayer.Confirm").disabled).toBe(true);
  expect(mocks.editLinkedCollection).not.toHaveBeenCalled();
  // Text that is not chosen yet goes too, with the suggestions of the old index.
  await fill("Collections.PlayerFrom", "Carlsen");
  await vi.waitFor(() => expect(suggestions()).toHaveLength(1));
  await readCollection({ ...collection, generation: "three" });
  await vi.waitFor(() => expect(input("Collections.PlayerFrom").value).toBe(""));
  expect(suggestions()).toHaveLength(0);
});

test("an action that changes the file tells its views after the listing refresh, others do not", async () => {
  const refreshed: number[] = [];
  function Listing() {
    useSWR(["file-workspace", "root"], async () => {
      refreshed.push(fileWriteRevision(collection.file));
      return null;
    });
    return null;
  }
  await render(
    <>
      <Listing />
      <MissingCollectionDetail
        collections={[]}
        collection={collection}
        workspace={workspace}
        files={[sourceFile]}
      />
    </>,
  );
  const removeEmpty = async () => {
    await choose("Databases.Settings.RemoveEmpty");
    await vi.waitFor(() => expect(dialogButton("Databases.Settings.RemoveEmpty")).toBeDefined());
    await act(async () => dialogButton("Databases.Settings.RemoveEmpty").click());
  };
  const before = fileWriteRevision(collection.file);
  refreshed.length = 0;
  await removeEmpty();
  expect(fileWriteRevision(collection.file)).toBe(before + 1);
  expect(refreshed).toEqual([before]);

  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  await choose("Collections.Rebuild");
  expect(fileWriteRevision(collection.file)).toBe(before + 1);

  // Refused: nothing was written. Applied without confirmation: the file changed.
  mocks.editLinkedCollection.mockRejectedValueOnce({
    tag: "backend-error",
    category: "conflict",
    message: "changed",
  });
  await removeEmpty();
  expect(fileWriteRevision(collection.file)).toBe(before + 1);
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  mocks.editLinkedCollection.mockRejectedValueOnce({
    tag: "backend-error",
    category: "durability",
    message: "Committed but durability uncertain: file",
  });
  await removeEmpty();
  expect(fileWriteRevision(collection.file)).toBe(before + 2);
});

const detail = (
  <MissingCollectionDetail
    collections={[]}
    collection={collection}
    workspace={workspace}
    files={[sourceFile]}
  />
);

test.each([false, true])(
  "a failed action is reported once with its file's name, pane left: %s",
  async (left) => {
    const append = Promise.withResolvers<never>();
    mocks.appendCollectionGames.mockReturnValueOnce(append.promise);
    await render(detail);
    await act(async () => button("Databases.Settings.AddGames").click());
    expect(mocks.appendCollectionGames).toHaveBeenCalledOnce();
    if (left) await render(null);
    await act(async () => append.reject(new Error("disk full")));
    expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ color: "danger", title: "Source", message: "disk full" }),
    );
  },
);

test("a confirmed append warns nowhere", async () => {
  mocks.appendCollectionGames.mockResolvedValueOnce({
    appended: 1,
    committed: true,
    indexReady: true,
    durabilityConfirmed: true,
  });
  await render(detail);
  await act(async () => button("Databases.Settings.AddGames").click());
  expect(mocks.appendCollectionGames).toHaveBeenCalledOnce();
  expect(host.textContent).not.toContain(label("Collections.CommittedPending"));
  expect(mocks.notify).not.toHaveBeenCalled();
});

test("an unconfirmed append whose pane is left during the refresh still warns", async () => {
  const listing = Promise.withResolvers<null>();
  let reads = 0;
  function Listing() {
    useSWR(["file-workspace", "root"], () => (reads++ === 0 ? null : listing.promise));
    return null;
  }
  const page = (open: boolean) => (
    <>
      <Listing />
      {open && detail}
    </>
  );
  await render(page(true));
  await act(async () => button("Databases.Settings.AddGames").click());
  await vi.waitFor(() => expect(reads).toBe(2));
  expect(host.textContent).toContain(label("Collections.CommittedPending"));
  await render(page(false));
  await act(async () => listing.resolve(null));
  expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ title: "Source", message: label("Collections.CommittedPending") }),
  );
});

test("an unconfirmed append warns in the open pane, and as a message naming the file after it was left", async () => {
  await render(detail);
  await act(async () => button("Databases.Settings.AddGames").click());
  expect(host.textContent).toContain(label("Collections.CommittedPending"));
  expect(mocks.notify).not.toHaveBeenCalled();

  const append = Promise.withResolvers<object>();
  mocks.appendCollectionGames.mockReturnValueOnce(append.promise);
  await act(async () => button("Databases.Settings.AddGames").click());
  await render(null);
  await act(async () =>
    append.resolve({ appended: 1, committed: true, indexReady: true, durabilityConfirmed: false }),
  );
  expect(mocks.notify).toHaveBeenCalledExactlyOnceWith({
    color: "warning",
    title: "Source",
    message: label("Collections.CommittedPending"),
    autoClose: false,
  });
});

test.each([false, true])("a cancelled file choice says nothing, pane left: %s", async (left) => {
  const choice = Promise.withResolvers<null>();
  mocks.pickPgnFile.mockReturnValueOnce(choice.promise);
  await render(detail);
  await act(async () => button("Databases.Settings.AddGames").click());
  if (left) await render(null);
  await act(async () => choice.resolve(null));
  expect(mocks.appendCollectionGames).not.toHaveBeenCalled();
  expect(mocks.notify).not.toHaveBeenCalled();
});

test("an action cancelled natively says nothing", async () => {
  mocks.rebuildLinkedCollection.mockRejectedValueOnce(new Error("Cancellation"));
  await render(detail);
  await choose("Collections.Rebuild");
  expect(mocks.rebuildLinkedCollection).toHaveBeenCalledOnce();
  expect(mocks.notify).not.toHaveBeenCalled();
});

test("New game in ready linked detail creates the same database draft and does not append", async () => {
  await render(
    <MissingCollectionDetail
      collections={[]}
      collection={collection}
      workspace={workspace}
      files={[sourceFile]}
    />,
  );
  expect(button("Databases.NewGame").disabled).toBe(false);
  await act(async () => button("Databases.NewGame").click());
  expect(
    jotai
      .get(tabsAtom)
      .some(
        (tab) =>
          tab.type === "analysis" &&
          tab.gameOrigin.kind === "databaseDraft" &&
          tab.gameOrigin.database.id.id === collection.database!.id.id,
      ),
  ).toBe(true);
  expect(mocks.navigate).toHaveBeenCalledWith({ to: "/" });
  expect(mocks.appendCollectionGames).not.toHaveBeenCalled();
});

test.each(["unavailable", "retired"] as const)(
  "a %s linked collection offers recovery and none of its actions",
  async (status) => {
    mocks.collectionForDatabase.mockResolvedValue({ ...collection, status });
    await render(
      <MissingCollectionDetail
        collections={[]}
        collection={{ ...collection, status }}
        workspace={workspace}
        files={[sourceFile]}
      />,
    );
    for (const key of [
      "Databases.NewGame",
      "Collections.SearchGames",
      "Databases.Settings.AddGames",
    ])
      expect(button(key)).toBeUndefined();
    expect(button("Collections.Rebuild")).toBeDefined();
    expect(libraryMenuButton()).toBeNull();
  },
);

async function hover(key: string) {
  // React derives onMouseEnter from mouseover; a disabled button is reached through its wrapper.
  const target = button(key).disabled ? button(key).parentElement! : button(key);
  await act(async () => {
    target.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    target.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
  });
}
const tooltips = () =>
  [...document.querySelectorAll('[role="tooltip"]')].map((tip) => tip.textContent);

test("linked detail explains New game, Search games and Add Games on hover", async () => {
  await render(
    <MissingCollectionDetail
      collections={[]}
      collection={collection}
      workspace={workspace}
      files={[sourceFile]}
    />,
  );
  for (const key of [
    "Databases.NewGame",
    "Collections.SearchGames",
    "Databases.Settings.AddGames",
  ]) {
    await hover(key);
    await vi.waitFor(() => expect(tooltips()).toContain(label(`${key}.Desc`)));
  }
});

test("disabled actions of a linked collection still explain themselves on hover", async () => {
  mocks.collectionForDatabase.mockResolvedValue({ ...collection, status: "unavailable" });
  function LinkedActions() {
    return <LinkedCollectionActions linked={useLinkedCollection(collection)} />;
  }
  await render(<LinkedActions />);
  for (const key of [
    "Databases.NewGame",
    "Collections.SearchGames",
    "Databases.Settings.AddGames",
  ]) {
    expect(button(key).disabled).toBe(true);
    await hover(key);
    await vi.waitFor(() => expect(tooltips()).toContain(label(`${key}.Desc`)));
  }
});

test("Library recovery resumes the preserved native batch without selecting or substituting another input", async () => {
  const owned = { id: { id: "owned-pending-input" }, kind: "fileWorkspace" as const };
  const pending = { ...collection, pendingBatch: owned };
  mocks.collectionForDatabase.mockResolvedValue(pending);
  await render(
    <MissingCollectionDetail
      collections={[]}
      collection={pending}
      workspace={workspace}
      files={[sourceFile]}
    />,
  );
  expect(host.textContent).toContain(label("Collections.PendingAppend"));
  await act(async () => button("Common.Retry").click());
  expect(mocks.appendCollectionGames).toHaveBeenCalledExactlyOnceWith(collection.id, owned);
  expect(mocks.pickPgnFile).not.toHaveBeenCalled();
});

test("unavailable linked collection requires explicit source selection and keeps failed actions retryable", async () => {
  const unavailable = { ...collection, status: "unavailable" as const };
  mocks.collectionForDatabase.mockResolvedValue(unavailable);
  await render(
    <MissingCollectionDetail
      collections={[]}
      collection={unavailable}
      workspace={workspace}
      files={[sourceFile]}
    />,
  );
  await select("Collections.Source", sourceFile.path);
  await act(async () => button("Collections.Relink").click());
  expect(mocks.reselectLinkedCollection).toHaveBeenCalledWith(
    collection.id,
    workspace,
    source.handle,
  );
  mocks.rebuildLinkedCollection.mockRejectedValueOnce(new Error("index unavailable"));
  await act(async () => button("Collections.Rebuild").click());
  expect(mocks.notify).toHaveBeenCalled();
  expect(button("Collections.Rebuild").disabled).toBe(false);
});

const missing = {
  ...collection,
  file: { id: { id: "deleted" }, kind: "fileWorkspace" as const },
  status: "missing" as const,
  retiredDatabase: null,
};

test("the entry of a deleted file is removed after a question and forgotten as a database", async () => {
  mocks.collectionForDatabase.mockResolvedValue(missing);
  jotai.set(referenceDbAtom, collection.database);
  await render(
    <MissingCollectionDetail
      collection={missing}
      workspace={workspace}
      files={[sourceFile]}
      collections={[missing]}
    />,
  );
  expect(host.textContent).toContain(label("Collections.Missing"));
  expect(host.textContent).not.toContain(label("Collections.Unavailable"));
  expect(button("Collections.Rebuild")).toBeUndefined();
  // Without an account a new source would keep nothing.
  expect(button("Collections.Relink")).toBeUndefined();
  await act(async () => button("Collections.RemoveMissing").click());
  expect(mocks.removeMissingCollection).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(dialogButton("Common.Remove")).toBeDefined());
  const question = document.querySelector('[role="dialog"]')!.textContent;
  for (const key of ["Account", "Batch", "Archive"])
    expect(question).not.toContain(label(`Collections.RemoveMissing.${key}`));
  await act(async () => dialogButton("Common.Remove").click());
  expect(mocks.removeMissingCollection).toHaveBeenCalledExactlyOnceWith(collection.id);
  expect(jotai.get(referenceDbAtom)).toBeNull();
});

test("a refused removal keeps the entry's database choices", async () => {
  mocks.collectionForDatabase.mockResolvedValue(missing);
  mocks.removeMissingCollection.mockRejectedValueOnce(new Error("the file is back"));
  jotai.set(referenceDbAtom, collection.database);
  await render(
    <MissingCollectionDetail
      collection={missing}
      workspace={workspace}
      files={[]}
      collections={[missing]}
    />,
  );
  await act(async () => button("Collections.RemoveMissing").click());
  await vi.waitFor(() => expect(dialogButton("Common.Remove")).toBeDefined());
  await act(async () => dialogButton("Common.Remove").click());
  expect(mocks.notify).toHaveBeenCalled();
  expect(jotai.get(referenceDbAtom)).toEqual(collection.database);
});

test("an account's deleted file names what goes with it and offers only files it can take", async () => {
  const account = { provider: "lichess", account: "player" };
  const deleted = {
    ...missing,
    account,
    retiredDatabase: collection.retiredDatabase,
    pendingBatch: source.handle,
  };
  mocks.collectionForDatabase.mockResolvedValue(deleted);
  const replaced = { id: { id: "plain-cache" }, kind: "database" as const };
  mocks.reselectLinkedCollection.mockResolvedValue({ ...deleted, status: "ready" });
  const other = (id: string) => ({ ...source, handle: { ...source.handle, id: { id } } });
  const files = [
    sourceFile,
    { file: other("second"), path: "Endings / Second" },
    { file: other("taken"), path: "Taken" },
  ];
  await render(
    <MissingCollectionDetail
      collection={deleted}
      workspace={workspace}
      files={files}
      collections={[
        deleted,
        {
          ...collection,
          id: "plain",
          file: files[1].file.handle,
          database: replaced,
          retiredDatabase: null,
        },
        {
          ...collection,
          id: "taken",
          file: files[2].file.handle,
          account: { ...account, provider: "chesscom" },
        },
      ]}
    />,
  );
  // The batch cannot be written into a deleted file.
  expect(button("Common.Retry")).toBeUndefined();
  const options = () =>
    [...document.querySelectorAll('[role="option"]')].map((option) => option.textContent);
  await act(async () => input("Collections.Source").click());
  expect(options()).toEqual(["Openings / Source", "Endings / Second"]);
  await fill("Collections.Source", "endi");
  expect(options()).toEqual(["Endings / Second"]);
  await fill("Collections.Source", "nothing");
  expect(document.body.textContent).toContain(label("Common.NoResults"));
  await fill("Collections.Source", "endi");
  await select("Collections.Source", "Endings / Second");
  jotai.set(referenceDbAtom, replaced);
  openDatabaseTab({ database: replaced, navigate: mocks.navigate });
  await act(async () => button("Collections.Relink").click());
  expect(mocks.reselectLinkedCollection).toHaveBeenCalledWith(
    collection.id,
    workspace,
    files[1].file.handle,
  );
  // The index of the taken file is gone: its choices and tabs go on with the collection's own.
  expect(jotai.get(referenceDbAtom)).toEqual(deleted.database);
  expect(readDatabaseTabs().map((tab) => tab.database)).toEqual([deleted.database]);
  resetDatabaseTabs();
  await act(async () => button("Collections.RemoveMissing").click());
  await vi.waitFor(() => expect(dialogButton("Common.Remove")).toBeDefined());
  const question = document.querySelector('[role="dialog"]')!.textContent;
  for (const key of ["Account", "Batch", "Archive"])
    expect(question).toContain(label(`Collections.RemoveMissing.${key}`));
});

test("migration exports an entire database without a PGN, retains its request on refusal and supports explicit decline", async () => {
  const complete = vi.fn();
  const close = vi.fn();
  const answered = vi.fn();
  const database = {
    type: "success" as const,
    file: collection.retiredDatabase!,
    title: "Prior history",
    description: "",
    filename: "old.db3",
    game_count: 8,
    player_count: 2,
    event_count: 1,
    storage_size: "4096",
    indexed: false,
  };
  const other = { kind: "database" as const, fileName: "other.db3" };
  mocks.migrateLinkedCollection
    .mockRejectedValueOnce(new Error("archive unavailable"))
    .mockImplementationOnce(async () => {
      // Another database is switched off while the migration runs.
      jotai.set(coachLookupAtom, (now) => ({ off: [...now.off, other] }));
      return collection;
    });
  jotai.set(coachLookupAtom, { off: [{ kind: "database", fileName: "old.db3" }] });
  jotai.set(referenceDbAtom, database.file);
  jotai.set(comparisonDbAtom, database.file);
  jotai.set(setExplorerFiltersAtom, {
    database: database.file,
    update: { player: 3, color: "black", result: "draw" },
  });
  await render(
    <CollectionMigration
      database={database}
      workspace={workspace}
      files={[]}
      opened
      onClose={close}
      onComplete={complete}
      onAnswered={answered}
    />,
  );
  await act(async () => button("Collections.Migrate").click());
  expect(close).not.toHaveBeenCalled();
  expect(answered).not.toHaveBeenCalled();
  await act(async () => button("Collections.Migrate").click());
  const [first, second] = mocks.migrateLinkedCollection.mock.calls;
  expect(first[0]).toBe(second[0]);
  expect(second.slice(1, 7)).toEqual([
    workspace,
    database.file,
    null,
    "database",
    null,
    "Prior history-linked",
  ]);
  expect(complete).toHaveBeenCalledWith(collection);
  // The database's Coach look-up switch now belongs to the collection (step 18, E).
  expect(jotai.get(coachLookupAtom)).toEqual({
    off: [{ kind: "collection", id: collection.id }, other],
  });
  expect(jotai.get(referenceDbAtom)).toEqual(collection.database);
  expect(jotai.get(comparisonDbAtom)).toEqual(collection.database);
  // The explorer's saved filters follow the database the migration replaced.
  expect(jotai.get(explorerDatabaseFiltersAtom)).toEqual([
    {
      database: collection.database!.id.id,
      filters: { player: null, color: "white", result: "draw" },
    },
  ]);
  mocks.migrateLinkedCollection.mockResolvedValueOnce(null);
  await act(async () => button("Collections.Decline").click());
  expect(mocks.migrateLinkedCollection.mock.calls.at(-1)![4]).toBe("decline");
  expect(answered).toHaveBeenCalledTimes(2);
});

test("pair migration explicitly selects the PGN version and passes its native capability", async () => {
  const database = {
    type: "success" as const,
    file: collection.retiredDatabase!,
    title: "Prior",
    description: "",
    filename: "old.db3",
    game_count: 1,
    player_count: 2,
    event_count: 1,
    storage_size: "4096",
    indexed: false,
  };
  await render(
    <CollectionMigration
      database={database}
      workspace={workspace}
      files={[sourceFile]}
      opened
      onClose={vi.fn()}
      onComplete={vi.fn()}
    />,
  );
  await fill("Collections.Source", "nothing");
  expect(document.body.textContent).toContain(label("Common.NoResults"));
  await fill("Collections.Source", "openi");
  await select("Collections.Source", `${sourceFile.path} (${source.numGames})`);
  await select("Collections.FutureSource", label("Collections.PgnVersion"));
  expect(document.body.textContent).toContain("Original versions are preserved before linking");
  expect(document.body.textContent).not.toContain("Originals are archived");
  await act(async () => button("Collections.Migrate").click());
  expect(mocks.migrateLinkedCollection.mock.calls[0].slice(1, 5)).toEqual([
    workspace,
    database.file,
    source.handle,
    "pgn",
  ]);
});

test("migration database replacement resets its form and request while an obsolete refusal names its own database and cannot close the new owner", async () => {
  const database = {
    type: "success" as const,
    file: collection.retiredDatabase!,
    title: "First",
    description: "",
    filename: "same.db3",
    game_count: 1,
    player_count: 2,
    event_count: 1,
    storage_size: "4096",
    indexed: false,
  };
  const second = {
    ...database,
    file: { ...database.file, id: { id: "second-database" } },
    title: "Second",
  };
  const close = vi.fn();
  const complete = vi.fn();
  const pane = (value: typeof database) => (
    <CollectionMigration
      database={value}
      workspace={workspace}
      files={[sourceFile]}
      opened
      onClose={close}
      onComplete={complete}
    />
  );
  let refuse!: (error: unknown) => void;
  mocks.migrateLinkedCollection.mockReturnValueOnce(
    new Promise((_resolve, reject) => {
      refuse = reject;
    }),
  );
  await render(pane(database));
  await fill("Common.Name", "First custom name");
  await select("Collections.Source", `${sourceFile.path} (${source.numGames})`);
  await select("Collections.FutureSource", label("Collections.PgnVersion"));
  await act(async () => button("Collections.Migrate").click());
  const requestA = mocks.migrateLinkedCollection.mock.calls[0][0];
  await render(pane(second));
  const inheritedPending = button("Collections.Migrate").disabled;
  await act(async () => refuse(new Error("old archive refused")));
  assert.isNotNull(
    document.querySelector('input[value="Second-linked"]'),
    "the new database owns a fresh migration form",
  );
  expect(input("Collections.Source").value).toBe("");
  expect(inheritedPending).toBe(false);
  expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ color: "danger", title: "First", message: "old archive refused" }),
  );
  expect(close).not.toHaveBeenCalled();
  mocks.migrateLinkedCollection.mockRejectedValueOnce(new Error("new archive refused"));
  await act(async () => button("Collections.Migrate").click());
  expect(mocks.notify).toHaveBeenCalledTimes(2);
  expect(mocks.notify).toHaveBeenLastCalledWith(
    expect.objectContaining({ title: "Second", message: "new archive refused" }),
  );
  expect(mocks.migrateLinkedCollection.mock.calls[1][0]).not.toBe(requestA);
  mocks.migrateLinkedCollection.mockResolvedValueOnce(null);
  await act(async () => button("Collections.Migrate").click());
  expect(mocks.migrateLinkedCollection.mock.calls[2][0]).toBe(
    mocks.migrateLinkedCollection.mock.calls[1][0],
  );
  expect(mocks.migrateLinkedCollection.mock.calls[2].slice(1, 7)).toEqual([
    workspace,
    second.file,
    null,
    "database",
    null,
    "Second-linked",
  ]);
});

test("CollectionMigration name input submits on Enter and ignores blank or IME-composing Enter", async () => {
  mocks.migrateLinkedCollection.mockResolvedValue(null);
  const close = vi.fn();
  const db = {
    type: "success" as const,
    title: "Club",
    description: "",
    player_count: 2,
    event_count: 1,
    game_count: 3,
    filename: "club.db3",
    storage_size: "100",
    indexed: true,
    file: { id: { id: "db-club" }, kind: "database" as const },
  };
  await render(
    <CollectionMigration
      database={db}
      workspace={workspace}
      files={[]}
      opened
      onClose={close}
      onComplete={vi.fn()}
    />,
  );

  const nameInput = input("Common.Name");
  // IME-composing Enter does not migrate
  await act(async () => {
    nameInput.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }),
    );
  });
  expect(mocks.migrateLinkedCollection).not.toHaveBeenCalled();

  // Blank name Enter does not migrate
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(nameInput, "");
    nameInput.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    nameInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(mocks.migrateLinkedCollection).not.toHaveBeenCalled();

  // Non-blank Enter submits migration
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      nameInput,
      "Club-linked",
    );
    nameInput.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    nameInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(mocks.migrateLinkedCollection).toHaveBeenCalledTimes(1);
});

test("ReplacePlayerForm wires its confirm button as the form's first submit button", async () => {
  await render(
    <MissingCollectionDetail
      collections={[]}
      collection={collection}
      workspace={workspace}
      files={[sourceFile]}
    />,
  );
  await choose("Collections.ReplacePlayer");

  await vi.waitFor(() => expect(button("Collections.ReplacePlayer.Confirm")).toBeTruthy());
  const toInput = input("Collections.PlayerTo");
  const form = toInput.form!;
  const confirm = button("Collections.ReplacePlayer.Confirm");
  expect(confirm.type).toBe("submit");
  expect(confirm.form).toBe(form);
  expect(form.querySelector('button[type="submit"]')).toBe(confirm);

  // Disabled when empty: requestSubmit() does not call editLinkedCollection
  await act(async () => form.requestSubmit());
  expect(mocks.editLinkedCollection).not.toHaveBeenCalled();
});
