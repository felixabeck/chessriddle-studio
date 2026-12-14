import { createTheme, MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DatabaseHandle } from "@/bindings";
import { installMatchMediaStub } from "@/tests/matchMedia";
import type { SuccessDatabaseInfo } from "@/utils/db";
import { getDefaultStore } from "jotai";
import { databaseGameCopiesAtom } from "./copyGameToDatabase";
import { DatabaseMenu } from "./DatabaseMenu";
import { createMemoryDatabaseViewStore } from "@/state/store/database";
import { DatabaseTargetList } from "./DatabaseTargetList";

const mocks = vi.hoisted(() => ({
  list: { databases: [] as unknown[], folders: [] as unknown[] } as
    | { databases: unknown[]; folders: unknown[] }
    | undefined,
  listError: undefined as unknown,
  publish: vi.fn(),
  renumber: vi.fn(),
  show: vi.fn(),
  notify: vi.fn(),
  sort: { sort: "date", direction: "desc" } as { sort: string; direction: string },
  addGames: vi.fn(),
}));
vi.mock("./useAddGamesToDatabase", () => ({ useAddGamesToDatabase: () => mocks.addGames }));
vi.mock("@/hooks/useDatabaseList", () => ({
  useDatabaseList: () => ({ data: mocks.list, error: mocks.listError }),
  publishDatabaseList: mocks.publish,
}));
vi.mock("@/platform/tauri", async (original) => {
  const mod = await original<typeof import("@/platform/tauri")>();
  return { ...mod, tauri: { ...mod.tauri, renumberGames: mocks.renumber } };
});
vi.mock("@mantine/notifications", () => ({ notifications: { show: mocks.show } }));
vi.mock("@/components/files/notifyError", async (original) => ({
  ...(await original<typeof import("@/components/files/notifyError")>()),
  notifyUnlessCancelled: mocks.notify,
}));
vi.mock("@/state/store/database", async (original) => {
  const mod = await original<typeof import("@/state/store/database")>();
  return {
    ...mod,
    useDatabaseViewStore: (_store: unknown, select: (state: unknown) => unknown) =>
      select({ games: { query: { options: mocks.sort } } }),
  };
});
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options && Object.keys(options).length > 0 ? `${key}(${JSON.stringify(options)})` : key,
  }),
}));
installMatchMediaStub();
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
const theme = createTheme({
  components: {
    Modal: {
      defaultProps: {
        transitionProps: { duration: 0 },
        overlayProps: { transitionProps: { duration: 0 } },
      },
    },
    Menu: { defaultProps: { transitionProps: { duration: 0 } } },
  },
});

const handle = (id: string) => ({ id: { id }, kind: "database" }) as DatabaseHandle;
const folder = { handle: { id: { id: "f1" }, kind: "databaseFolder" }, name: "Club", parent: null };
const success = (id: string, title: string, parent: unknown = null) => ({
  type: "success",
  file: handle(id),
  title,
  parent,
  game_count: 3,
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  mocks.renumber.mockReset();
  mocks.publish.mockReset();
  mocks.publish.mockResolvedValue(undefined);
  mocks.listError = undefined;
  getDefaultStore().set(databaseGameCopiesAtom, []);
  mocks.show.mockReset();
  mocks.notify.mockReset();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = "";
});

const render = (node: React.ReactNode) =>
  act(() => root.render(<MantineProvider theme={theme}>{node}</MantineProvider>));

test("the copy targets leave out the source, list databases of a collapsed Library folder, and are buttons", () => {
  mocks.list = {
    databases: [
      success("source", "Source"),
      success("a", "Alpha"),
      success("b", "Bravo", folder.handle),
    ],
    folders: [folder],
  };
  const onPick = vi.fn();
  render(<DatabaseTargetList source={handle("source")} onPick={onPick} />);
  const buttons = [...host.querySelectorAll("button")].map((button) => button.textContent);
  expect(buttons).toEqual(["Bravo", "Alpha"]);
  expect(host.textContent).toContain("Club");
  act(() => host.querySelectorAll("button")[1]!.click());
  expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ title: "Alpha" }));
});

async function confirmRenumber(database: SuccessDatabaseInfo) {
  render(<DatabaseMenu database={database} store={createMemoryDatabaseViewStore("menu-view")} />);
  await act(async () => host.querySelector("button")!.click());
  const item = [...document.querySelectorAll('[role="menuitem"]')].find((element) =>
    element.textContent?.includes("Databases.Renumber.Action"),
  ) as HTMLElement;
  await act(async () => item.click());
  const description = document.querySelector(".mantine-Modal-body")!.textContent!;
  const confirm = [...document.querySelectorAll("button")].find(
    (button) => button.textContent === "Databases.Renumber.Confirm",
  )!;
  await act(async () => confirm.click());
  return description;
}

test("the renumber confirmation names the whole database's count and the list's order", async () => {
  mocks.renumber.mockResolvedValue({ games: 3, renumbered: [] });
  const description = await confirmRenumber(
    success("db", "Club") as unknown as SuccessDatabaseInfo,
  );
  expect(description).toContain('"count":3');
  expect(description).toContain('"column":"Common.Date"');
  expect(description).toContain('"direction":"Databases.Renumber.Descending"');
  expect(mocks.renumber).toHaveBeenCalledWith(
    handle("db"),
    { sort: "date", direction: "desc" },
    [],
  );
  expect(mocks.show).toHaveBeenCalledWith(
    expect.objectContaining({ color: "success", message: 'Databases.Renumber.Done({"count":3})' }),
  );
});

test("a refused renumber is reported with the backend's reason", async () => {
  const failure = {
    tag: "backend-error",
    category: "stale-game",
    message: "The game changed on disk",
  };
  mocks.renumber.mockRejectedValue(failure);
  await confirmRenumber(success("db", "Club") as unknown as SuccessDatabaseInfo);
  expect(mocks.notify).toHaveBeenCalledWith("Databases.Renumber.Failed", failure, "database");
});

test("a database being copied into cannot be picked, and an unreadable database is not listed", () => {
  mocks.list = {
    databases: [
      success("a", "Alpha"),
      success("b", "Bravo"),
      { type: "error", file: handle("c"), title: "Broken", parent: null },
    ],
    folders: [],
  };
  getDefaultStore().set(databaseGameCopiesAtom, ["b"]);
  render(<DatabaseTargetList source={handle("source")} />);
  const buttons = [...host.querySelectorAll("button")];
  expect(buttons.map((button) => [button.textContent, button.disabled])).toEqual([
    ["Alpha", false],
    ["Bravo", true],
  ]);
});

test("a failed read of the Library's databases is shown, not an empty list", () => {
  mocks.list = undefined;
  mocks.listError = { tag: "backend-error", category: "io", message: "unreadable root" };
  render(<DatabaseTargetList source={handle("source")} />);
  expect(host.textContent).not.toContain("Databases.Selection.NoOtherDatabase");
  expect(host.querySelector("button")).toBeNull();
});

test("a renumber whose Library re-read fails is still a success and closes the confirmation", async () => {
  mocks.renumber.mockResolvedValue({ games: 3, renumbered: [] });
  const failure = { tag: "backend-error", category: "io", message: "listing failed" };
  mocks.publish.mockRejectedValue(failure);
  await confirmRenumber(success("db", "Club") as unknown as SuccessDatabaseInfo);
  expect(mocks.show).toHaveBeenCalledWith(expect.objectContaining({ color: "success" }));
  expect(mocks.notify).toHaveBeenCalledWith(
    "Databases.Renumber.RefreshFailed",
    failure,
    "database",
  );
  expect(document.querySelector('[role="alert"]')).toBeNull();
});

test("the database menu starts with the ways to add games, then Renumber", async () => {
  const database = success("db", "Club") as unknown as SuccessDatabaseInfo;
  render(<DatabaseMenu database={database} store={createMemoryDatabaseViewStore("menu-view")} />);
  await act(async () => host.querySelector("button")!.click());
  // The Coach is not confirmed here, so the photo entry stays hidden.
  expect(
    [...document.querySelectorAll('[role="menuitem"]')].map((e) => e.textContent?.split("(")[0]),
  ).toEqual(["Databases.NewGame", "Databases.AddGame.FromFile", "Databases.Renumber.Action"]);
  const fromFile = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')][1];
  await act(async () => fromFile.click());
  expect(mocks.addGames).toHaveBeenCalledWith(database);
});

test("a linked collection's menu offers New game but no file import", async () => {
  const database = {
    ...success("db", "Club"),
    collection: { id: "c" },
  } as unknown as SuccessDatabaseInfo;
  render(<DatabaseMenu database={database} store={createMemoryDatabaseViewStore("menu-view")} />);
  await act(async () => host.querySelector("button")!.click());
  expect(
    [...document.querySelectorAll('[role="menuitem"]')].map((e) => e.textContent?.split("(")[0]),
  ).toEqual(["Databases.NewGame", "Databases.Renumber.Action"]);
});
