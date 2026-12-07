import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DatabaseHandle, FileWorkspaceHandle, LibrarySyncChanged } from "@/bindings";

const mocks = vi.hoisted(() => ({
  listen: vi.fn(),
  recordDatabaseWrite: vi.fn(),
  reconcileWorkspaceListing: vi.fn(async () => {}),
  mutate: vi.fn(async () => undefined),
  notifyListenerError: vi.fn(),
}));

vi.mock("@/components/files/notifyError", () => ({
  notifyListenerError: mocks.notifyListenerError,
}));

vi.mock("swr", async (importOriginal) => ({
  ...(await importOriginal<typeof import("swr")>()),
  useSWRConfig: () => ({ cache: new Map(), mutate: mocks.mutate }),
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
import { useLibrarySyncWrites } from "./useLibrarySyncWrites";

const database: DatabaseHandle = { id: { id: "club-db" }, kind: "database" };
const workspace = { id: { id: "library" } } as unknown as FileWorkspaceHandle;

let handler: ((event: { payload: LibrarySyncChanged }) => void) | undefined;
let root: Root;
let container: HTMLDivElement;

function Probe() {
  useLibrarySyncWrites();
  return null;
}

beforeEach(async () => {
  handler = undefined;
  mocks.mutate.mockClear();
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
      <SWRConfig value={{ provider: () => new Map() }}>
        <Probe />
      </SWRConfig>,
    );
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

test("a background download refreshes the written database and workspace", async () => {
  await act(async () =>
    handler?.({
      payload: { revision: 2, writtenDatabases: [database], writtenWorkspace: workspace },
    }),
  );
  expect(mocks.recordDatabaseWrite).toHaveBeenCalledWith([database]);
  expect(mocks.mutate).toHaveBeenCalledWith(DATABASE_LIST_KEY);
  expect(mocks.reconcileWorkspaceListing).toHaveBeenCalledWith(workspace, expect.anything());
});

test("a change without writes refreshes nothing", async () => {
  await act(async () =>
    handler?.({ payload: { revision: 3, writtenDatabases: [], writtenWorkspace: null } }),
  );
  expect(mocks.recordDatabaseWrite).not.toHaveBeenCalled();
  expect(mocks.mutate).not.toHaveBeenCalled();
  expect(mocks.reconcileWorkspaceListing).not.toHaveBeenCalled();
});

test("a failed refresh reaches the listener's error notice", async () => {
  mocks.reconcileWorkspaceListing.mockRejectedValueOnce(new Error("listing failed"));
  await act(async () =>
    handler?.({ payload: { revision: 4, writtenDatabases: [], writtenWorkspace: workspace } }),
  );
  expect(mocks.notifyListenerError).toHaveBeenCalledTimes(1);
});
