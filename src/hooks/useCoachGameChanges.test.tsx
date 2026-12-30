import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type {
  CoachFolderRenamed,
  CoachGameChanged,
  DatabaseHandle,
  FileWorkspaceHandle,
} from "@/bindings";
import type { Tab } from "@/state/workspaceTypes";

const mocks = vi.hoisted(() => ({
  listen: vi.fn(),
  listenToFolders: vi.fn(),
  reconcileWorkspaceListing: vi.fn(async () => {}),
  recordDatabaseWrite: vi.fn(),
  refreshDatabaseGameQueriesOrNotify: vi.fn(async () => {}),
  refreshCoachGameTabs: vi.fn(async () => {}),
  notifyListenerError: vi.fn(),
  reconcileWorkspaceListing: vi.fn(async () => {}),
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/components/files/notifyError", () => ({
  notifyListenerError: mocks.notifyListenerError,
}));
vi.mock("@/bindings/generated", () => ({
  commands: {},
  events: {
    coachGameChanged: { listen: mocks.listen },
    coachFolderRenamed: { listen: mocks.listenToFolders },
  },
}));
vi.mock("@/utils/workspaceListing", () => ({
  reconcileWorkspaceListing: mocks.reconcileWorkspaceListing,
}));
vi.mock("@/platform/databaseWrites", () => ({ recordDatabaseWrite: mocks.recordDatabaseWrite }));
vi.mock("@/components/databases/databaseMutation", () => ({
  refreshDatabaseGameQueriesOrNotify: mocks.refreshDatabaseGameQueriesOrNotify,
}));
vi.mock("@/state/coachGameTabs", () => ({ refreshCoachGameTabs: mocks.refreshCoachGameTabs }));

vi.mock("@/utils/workspaceListing", () => ({
  reconcileWorkspaceListing: mocks.reconcileWorkspaceListing,
}));

import { fileWriteRevision } from "@/platform/fileWrites";
import { fileWorkspaceAtom, tabsAtom } from "@/state/atoms";
import { useCoachGameChanges } from "./useCoachGameChanges";

const database: DatabaseHandle = { id: { id: "games-db" }, kind: "database" };
const file = { id: { id: "games-pgn" }, kind: "fileWorkspace" } as FileWorkspaceHandle;
const workspace = { id: { id: "library" }, kind: "fileWorkspace" } as FileWorkspaceHandle;
const tab: Tab = {
  value: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  name: "Game",
  type: "analysis",
  gameOrigin: { kind: "database", database, gameId: 7 },
};

let handler: ((event: { payload: CoachGameChanged }) => void) | undefined;
let folderHandler: ((event: { payload: CoachFolderRenamed }) => void) | undefined;
let root: Root;
let container: HTMLDivElement;
let store: ReturnType<typeof createStore>;

function Probe() {
  useCoachGameChanges();
  return null;
}

beforeEach(async () => {
  handler = undefined;
  vi.clearAllMocks();
  mocks.listen.mockImplementation((next: (event: { payload: CoachGameChanged }) => void) => {
    handler = next;
    return Promise.resolve(() => {});
  });
  mocks.listenToFolders.mockImplementation((next: typeof folderHandler) => {
    folderHandler = next;
    return Promise.resolve(() => {});
  });
  store = createStore();
  store.set(tabsAtom, [tab], tab.value);
  store.set(fileWorkspaceAtom, workspace);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <Provider store={store}>
        <Probe />
      </Provider>,
    );
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

test("a plain database's game refreshes its views and the open tabs", async () => {
  const payload = { database, gameId: 7, file: null, gameNumber: null };
  const before = fileWriteRevision(file);
  await act(async () => handler?.({ payload }));
  expect(mocks.reconcileWorkspaceListing).not.toHaveBeenCalled();
  expect(fileWriteRevision(file)).toBe(before);
  expect(mocks.recordDatabaseWrite).toHaveBeenCalledWith([database]);
  expect(mocks.refreshDatabaseGameQueriesOrNotify).toHaveBeenCalledWith(
    expect.objectContaining({
      file: database,
      refreshFailedTitle: "Databases.Game.SavedRefreshFailed",
    }),
  );
  expect(mocks.refreshCoachGameTabs).toHaveBeenCalledWith(expect.anything(), payload);
  const [host] = mocks.refreshCoachGameTabs.mock.calls[0] as unknown as [
    { getTabs: () => Tab[]; setTabs: (update: (tabs: Tab[]) => Tab[]) => void },
  ];
  expect(host.getTabs()).toEqual([tab]);
  const unsaved: Tab = { ...tab, gameOrigin: { kind: "none" } };
  await act(async () => host.setTabs(() => [unsaved]));
  expect(store.get(tabsAtom)).toEqual([unsaved]);
});

test("a linked collection's game refreshes its game lists, its file's views and its tabs", async () => {
  const payload = { database, gameId: null, file, gameNumber: 2 };
  const before = fileWriteRevision(file);
  await act(async () => handler?.({ payload }));
  expect(mocks.reconcileWorkspaceListing).toHaveBeenCalledWith(workspace, expect.anything());
  expect(fileWriteRevision(file)).toBe(before + 1);
  expect(mocks.recordDatabaseWrite).toHaveBeenCalledWith([database]);
  expect(mocks.refreshDatabaseGameQueriesOrNotify).toHaveBeenCalledWith(
    expect.objectContaining({ file: database }),
  );
  expect(mocks.refreshCoachGameTabs).toHaveBeenCalledWith(expect.anything(), payload);
});

test("a repertoire chapter's change reads the listing, then the file's views, and asks its tabs to check", async () => {
  const payload = { database: null, gameId: null, file, gameNumber: 2 };
  const before = fileWriteRevision(file);
  const listing = Promise.withResolvers<void>();
  mocks.reconcileWorkspaceListing.mockReturnValueOnce(listing.promise);
  await act(async () => handler?.({ payload }));
  expect(mocks.reconcileWorkspaceListing).toHaveBeenCalledWith(workspace, expect.anything());
  expect(fileWriteRevision(file)).toBe(before);
  await act(async () => listing.resolve());
  expect(fileWriteRevision(file)).toBe(before + 1);
  expect(mocks.recordDatabaseWrite).not.toHaveBeenCalled();
  expect(mocks.refreshDatabaseGameQueriesOrNotify).not.toHaveBeenCalled();
  expect(mocks.refreshCoachGameTabs).toHaveBeenCalledWith(expect.anything(), payload);
});

test("the file's views read it again also when the listing failed, or without a Library", async () => {
  const payload = { database: null, gameId: null, file, gameNumber: 2 };
  const before = fileWriteRevision(file);
  mocks.reconcileWorkspaceListing.mockRejectedValueOnce(new Error("listing failed"));
  await act(async () => handler?.({ payload }));
  expect(fileWriteRevision(file)).toBe(before + 1);
  expect(mocks.notifyListenerError).toHaveBeenCalledTimes(1);
  mocks.reconcileWorkspaceListing.mockClear();
  await act(async () => store.set(fileWorkspaceAtom, null));
  await act(async () => handler?.({ payload }));
  expect(mocks.reconcileWorkspaceListing).not.toHaveBeenCalled();
  expect(fileWriteRevision(file)).toBe(before + 2);
});

test("a failed tab refresh reaches the listener's error notice", async () => {
  mocks.refreshCoachGameTabs.mockRejectedValueOnce(new Error("refresh failed"));
  await act(async () =>
    handler?.({ payload: { database: null, gameId: null, file, gameNumber: 2 } }),
  );
  expect(mocks.notifyListenerError).toHaveBeenCalledTimes(1);
});

test("a folder the Coach renamed is listed again", async () => {
  await act(async () => folderHandler?.({ payload: { workspace: file } }));
  expect(mocks.reconcileWorkspaceListing).toHaveBeenCalledExactlyOnceWith(
    file,
    expect.objectContaining({ mutate: expect.any(Function) }),
  );
  mocks.reconcileWorkspaceListing.mockRejectedValueOnce(new Error("not listed"));
  await act(async () => folderHandler?.({ payload: { workspace: file } }));
  expect(mocks.notifyListenerError).toHaveBeenCalledTimes(1);
});
