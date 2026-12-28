import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DatabaseFolderDescriptor, DatabaseFolderHandle, DatabaseHandle } from "@/bindings";
import { DATABASE_ROOT_KEY, useDatabaseFolders, type DatabaseFolders } from "./useDatabaseFolders";
import type { DatabaseLibrary } from "./useDatabaseLibrary";

const mocks = vi.hoisted(() => ({
  move: vi.fn(),
  create: vi.fn(),
  rename: vi.fn(),
  remove: vi.fn(),
  notify: vi.fn(),
  revalidate: vi.fn(),
}));
vi.mock("@/platform/tauri", () => ({
  tauri: {
    moveDatabaseEntry: mocks.move,
    createDatabaseFolder: mocks.create,
    renameDatabaseFolder: mocks.rename,
    deleteDatabaseFolder: mocks.remove,
  },
}));
vi.mock("@mantine/notifications", () => ({ notifications: { show: mocks.notify } }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) =>
      key === "Library.Folders.OnlineGames" ? "Online-Partien" : (options?.defaultValue ?? key),
  }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const folderHandle = (id: string): DatabaseFolderHandle => ({ id: { id }, kind: "databaseFolder" });
const folder = (id: string, name: string, parent: string | null): DatabaseFolderDescriptor => ({
  handle: folderHandle(id),
  name,
  parent: parent ? folderHandle(parent) : null,
});
const games: DatabaseHandle = { id: { id: "games" }, kind: "database" };
const folders = [
  folder("online", "Online games", null),
  folder("year", "2025", "online"),
  folder("opponents", "Opponents", null),
];

let root: Root;
let host: HTMLDivElement;
let current!: DatabaseFolders;
function Probe() {
  current = useDatabaseFolders({
    folders,
    revalidateDatabases: mocks.revalidate,
  } as unknown as DatabaseLibrary);
  return null;
}

beforeEach(async () => {
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<Probe />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

test("a folder's destinations leave out its own place, itself and everything below it", async () => {
  await act(async () => current.requestMove({ kind: "folder", folder: folders[0] }));
  expect(current.destinations.map((entry) => entry.label)).toEqual(["Opponents"]);

  await act(async () =>
    current.requestMove({
      kind: "database",
      handle: games,
      name: "Games",
      parent: folderHandle("year"),
    }),
  );
  expect(current.destinations.map((entry) => entry.label)).toEqual([
    "Databases",
    "Online-Partien",
    "Opponents",
  ]);
});

test("renaming a download folder starts from its name on disk", async () => {
  await act(async () => current.requestRename(folders[0]));
  expect(current.name).toBe("Online games");
  await act(async () => current.submitName());
  expect(mocks.rename).toHaveBeenCalledExactlyOnceWith(folders[0].handle, "Online games");
});

test("the Move dialog moves the database into the chosen folder, or the root", async () => {
  await act(async () =>
    current.requestMove({ kind: "database", handle: games, name: "Games", parent: null }),
  );
  const opponents = current.destinations.find((entry) => entry.label === "Opponents")!;
  await act(async () => current.setDestination(opponents.key));
  await act(async () => current.confirmMove());
  expect(mocks.move).toHaveBeenCalledExactlyOnceWith(games, folderHandle("opponents"));
  expect(mocks.revalidate).toHaveBeenCalled();
  expect(current.moveItem).toBeNull();

  await act(async () =>
    current.requestMove({
      kind: "database",
      handle: games,
      name: "Games",
      parent: folderHandle("opponents"),
    }),
  );
  await act(async () => current.setDestination(DATABASE_ROOT_KEY));
  await act(async () => current.confirmMove());
  expect(mocks.move).toHaveBeenLastCalledWith(games, null);
});

test("a refused move keeps the dialog open with the refusal, and a refused drag notifies", async () => {
  const refusal = {
    tag: "backend-error",
    category: "conflict",
    message: "refused",
    databaseBusy: true,
  };
  mocks.move.mockRejectedValue(refusal);
  await act(async () =>
    current.requestMove({ kind: "database", handle: games, name: "Games", parent: null }),
  );
  await act(async () => current.setDestination(current.destinations[0].key));
  await act(async () => current.confirmMove());
  expect(current.moveItem).not.toBeNull();
  expect(current.error).toContain("is in use");

  await act(async () =>
    current.dragMove({ kind: "folder", folder: folders[2] }, DATABASE_ROOT_KEY),
  );
  expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ color: "danger", message: expect.stringContaining("is in use") }),
  );
});

test("a destination that dropped out of the listing refuses the move instead of moving to the top", async () => {
  await act(async () =>
    current.requestMove({ kind: "database", handle: games, name: "Games", parent: null }),
  );
  await act(async () => current.setDestination("databaseFolder:gone"));
  await act(async () => current.confirmMove());
  expect(mocks.move).not.toHaveBeenCalled();
  expect(current.error).toContain("choose the item or destination again");
  expect(current.moveItem).not.toBeNull();

  await act(async () =>
    current.dragMove({ kind: "folder", folder: folders[2] }, "databaseFolder:gone"),
  );
  expect(mocks.move).not.toHaveBeenCalled();
  expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ message: expect.stringContaining("destination again") }),
  );
});

test("a move that may have been applied closes the dialog and warns instead of inviting a retry", async () => {
  mocks.move.mockRejectedValue({
    tag: "backend-error",
    category: "durability",
    message: "Committed but durability uncertain: registry replacement",
  });
  await act(async () =>
    current.requestMove({ kind: "database", handle: games, name: "Games", parent: null }),
  );
  await act(async () => current.setDestination(current.destinations[0].key));
  await act(async () => current.confirmMove());
  expect(current.moveItem).toBeNull();
  expect(current.error).toBe("");
  expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ color: "warning" }),
  );
  expect(mocks.revalidate).toHaveBeenCalled();
});

test("a refused delete still relists the tree", async () => {
  mocks.remove.mockRejectedValue({ tag: "backend-error", category: "conflict", message: "x" });
  await act(async () => current.requestDelete(folders[2]));
  await act(async () => expect(current.confirmDelete()).rejects.toBeDefined());
  expect(mocks.revalidate).toHaveBeenCalled();
});

test("a drag that may have been applied warns instead of saying it could not move", async () => {
  mocks.move.mockRejectedValue({
    tag: "backend-error",
    category: "durability",
    message: "Committed but durability uncertain: registry replacement",
  });
  await act(async () =>
    current.dragMove({ kind: "folder", folder: folders[2] }, DATABASE_ROOT_KEY),
  );
  expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ color: "warning" }),
  );
  expect(mocks.revalidate).toHaveBeenCalled();
});
