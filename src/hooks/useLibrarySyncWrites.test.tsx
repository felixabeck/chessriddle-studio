import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import useSWR, { SWRConfig } from "swr";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DatabaseHandle, FileWorkspaceHandle, LibrarySyncChanged } from "@/bindings";

const mocks = vi.hoisted(() => ({
  listen: vi.fn(),
  recordDatabaseWrite: vi.fn(),
  reconcileWorkspaceListing: vi.fn(async () => {}),
  readList: vi.fn(async () => "list"),
  readGames: vi.fn(async () => "games"),
  notifyListenerError: vi.fn(),
}));

vi.mock("@/components/files/notifyError", async (original) => ({
  ...(await original<typeof import("@/components/files/notifyError")>()),
  notifyListenerError: mocks.notifyListenerError,
}));

vi.mock("@/bindings/generated", () => ({
  commands: {},
  events: { librarySyncChanged: { listen: mocks.listen } },
}));
vi.mock("@/platform/databaseWrites", () => ({ recordDatabaseWrite: mocks.recordDatabaseWrite }));
vi.mock("@/utils/workspaceListing", () => ({
  reconcileWorkspaceListing: mocks.reconcileWorkspaceListing,
}));

import { DATABASE_LIST_KEY } from "@/hooks/useDatabaseList";
import { fileWriteRevision } from "@/platform/fileWrites";
import { createDatabaseTab } from "@/components/databases/openDatabaseTab";
import { databaseTabStore } from "@/state/store/database";
import { resetDatabaseTabs } from "@/tests/databaseTabs";
import type { SuccessDatabaseInfo } from "@/utils/db";
import { useLibrarySyncWrites } from "./useLibrarySyncWrites";

const database: DatabaseHandle = { id: { id: "club-db" }, kind: "database" };
const otherDatabase: DatabaseHandle = { id: { id: "other-db" }, kind: "database" };
const file: FileWorkspaceHandle = { id: { id: "repertoire" }, kind: "fileWorkspace" };
const secondFile: FileWorkspaceHandle = { id: { id: "second" }, kind: "fileWorkspace" };
const otherFile: FileWorkspaceHandle = { id: { id: "other" }, kind: "fileWorkspace" };
const workspace = { id: { id: "library" } } as unknown as FileWorkspaceHandle;

let handler: ((event: { payload: LibrarySyncChanged }) => void) | undefined;
let root: Root;
let container: HTMLDivElement;

function Probe() {
  useLibrarySyncWrites();
  useSWR(DATABASE_LIST_KEY, mocks.readList);
  useSWR(["games", database, {}], mocks.readGames);
  return null;
}

beforeEach(async () => {
  handler = undefined;
  mocks.notifyListenerError.mockClear();
  mocks.recordDatabaseWrite.mockClear();
  mocks.reconcileWorkspaceListing.mockClear();
  mocks.listen.mockImplementation((next: (event: { payload: LibrarySyncChanged }) => void) => {
    handler = next;
    return Promise.resolve(() => {});
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <Probe />
      </SWRConfig>,
    );
  });
  mocks.readList.mockClear();
  mocks.readGames.mockClear();
});

afterEach(async () => {
  resetDatabaseTabs();
  await act(async () => root.unmount());
  container.remove();
});

test("a background download refreshes the written database and workspace", async () => {
  await act(async () =>
    handler?.({
      payload: {
        revision: 2,
        writtenDatabases: [database],
        writtenWorkspace: workspace,
        writtenFiles: [],
      },
    }),
  );
  expect(mocks.recordDatabaseWrite).toHaveBeenCalledWith([database]);
  await vi.waitFor(() => expect(mocks.readGames).toHaveBeenCalledTimes(1));
  expect(mocks.readList).toHaveBeenCalledTimes(1);
  expect(mocks.reconcileWorkspaceListing).toHaveBeenCalledWith(workspace, expect.anything());
});

test("a change without writes refreshes nothing", async () => {
  await act(async () =>
    handler?.({
      payload: { revision: 3, writtenDatabases: [], writtenWorkspace: null, writtenFiles: [] },
    }),
  );
  expect(mocks.recordDatabaseWrite).not.toHaveBeenCalled();
  expect(mocks.readList).not.toHaveBeenCalled();
  expect(mocks.readGames).not.toHaveBeenCalled();
  expect(mocks.reconcileWorkspaceListing).not.toHaveBeenCalled();
});

test("a download drops the selected game in the tabs of the written database only", async () => {
  const tabs = [database, otherDatabase].map((file) => {
    const id = createDatabaseTab({ database: { type: "success", file } as SuccessDatabaseInfo })!;
    databaseTabStore(id)!.getState().setGamesSelectedGameId(5);
    return id;
  });
  await act(async () =>
    handler?.({
      payload: {
        revision: 5,
        writtenDatabases: [database],
        writtenWorkspace: null,
        writtenFiles: [],
      },
    }),
  );
  await vi.waitFor(() =>
    expect(tabs.map((id) => databaseTabStore(id)!.getState().games.selectedGameId)).toEqual([
      undefined,
      5,
    ]),
  );
});

test("a failed refresh reaches the listener's error notice", async () => {
  mocks.reconcileWorkspaceListing.mockRejectedValueOnce(new Error("listing failed"));
  await act(async () =>
    handler?.({
      payload: { revision: 4, writtenDatabases: [], writtenWorkspace: workspace, writtenFiles: [] },
    }),
  );
  expect(mocks.notifyListenerError).toHaveBeenCalledTimes(1);
});

test("the downloaded files' views read them again, after the listing was refreshed", async () => {
  const before = [file, secondFile, otherFile].map(fileWriteRevision);
  const listing = Promise.withResolvers<void>();
  mocks.reconcileWorkspaceListing.mockReturnValueOnce(listing.promise);
  await act(async () =>
    handler?.({
      payload: {
        revision: 6,
        writtenDatabases: [],
        writtenWorkspace: workspace,
        writtenFiles: [file, secondFile],
      },
    }),
  );
  expect(mocks.reconcileWorkspaceListing).toHaveBeenCalledTimes(1);
  expect([file, secondFile, otherFile].map(fileWriteRevision)).toEqual(before);
  await act(async () => listing.resolve());
  expect([file, secondFile, otherFile].map(fileWriteRevision)).toEqual([
    before[0] + 1,
    before[1] + 1,
    before[2],
  ]);
});

test("a downloaded file's views read it again also when the listing failed", async () => {
  const before = fileWriteRevision(file);
  mocks.reconcileWorkspaceListing.mockRejectedValueOnce(new Error("listing failed"));
  await act(async () =>
    handler?.({
      payload: {
        revision: 7,
        writtenDatabases: [],
        writtenWorkspace: workspace,
        writtenFiles: [file],
      },
    }),
  );
  expect(fileWriteRevision(file)).toBe(before + 1);
  expect(mocks.notifyListenerError).toHaveBeenCalledTimes(1);
});
