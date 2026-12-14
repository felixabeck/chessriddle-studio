import { MantineProvider } from "@mantine/core";
import { atom, createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CollectionDescriptor } from "@/bindings";
import { photoGameDialogAtom } from "@/state/photoGame";
import { installMatchMediaStub } from "@/tests/matchMedia";
import type { SuccessDatabaseInfo } from "@/utils/db";
import { DatabaseAddGameButton } from "./DatabaseAddGameButton";

const mocks = vi.hoisted(() => ({
  createTab: vi.fn(async (): Promise<string> => "tab"),
  addGames: vi.fn(),
  navigate: vi.fn(async () => undefined),
  notifyUnlessCancelled: vi.fn(),
  coachEnabled: true,
}));

vi.mock("@/utils/tabs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/tabs")>()),
  createTab: mocks.createTab,
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("@/components/files/notifyError", () => ({
  notifyUnlessCancelled: mocks.notifyUnlessCancelled,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/state/coachAvailability", () => ({
  coachEnabledAtom: atom(() => mocks.coachEnabled),
}));
vi.mock("./useAddGamesToDatabase", () => ({ useAddGamesToDatabase: () => mocks.addGames }));

installMatchMediaStub();

const database: SuccessDatabaseInfo = {
  type: "success",
  file: { id: { id: "db-1" }, kind: "database" },
  filename: "games.db3",
  title: "Meine Partien",
  description: "",
  player_count: 0,
  event_count: 0,
  game_count: 0,
  storage_size: "0",
  indexed: false,
};

const collection: CollectionDescriptor = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "games.pgn",
  file: { id: { id: "games-pgn" }, kind: "fileWorkspace" },
  database: database.file,
  account: null,
  status: "ready",
  generation: "1",
  omitted: 0,
  retiredDatabase: null,
  fetchSinceMs: null,
};

let container: HTMLDivElement;
let root: Root;
let store: ReturnType<typeof createStore>;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.coachEnabled = true;
  store = createStore();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function render(target: SuccessDatabaseInfo) {
  await act(async () => {
    root.render(
      <Provider store={store}>
        <MantineProvider>
          <DatabaseAddGameButton database={target} />
        </MantineProvider>
      </Provider>,
    );
  });
}

const button = (label: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) =>
      candidate.textContent === label || candidate.getAttribute("aria-label") === label,
  );
const menuItems = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];

async function openMenu() {
  await act(async () => button("Databases.AddGame.More")!.click());
  await vi.waitFor(() => expect(menuItems().length).toBeGreaterThan(0));
}

test("New game opens a new game that saves into this database", async () => {
  await render(database);
  await act(async () => button("Databases.NewGame")!.click());
  await vi.waitFor(() => expect(mocks.createTab).toHaveBeenCalledTimes(1));
  expect(mocks.createTab).toHaveBeenCalledWith(
    expect.objectContaining({ gameOrigin: { kind: "databaseDraft", database: database.file } }),
  );
  await vi.waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith({ to: "/" }));
});

test("a new game that cannot be opened is reported and stays on the database", async () => {
  const failure = new Error("no tab");
  mocks.createTab.mockRejectedValueOnce(failure);
  await render(database);
  await act(async () => button("Databases.NewGame")!.click());
  await vi.waitFor(() =>
    expect(mocks.notifyUnlessCancelled).toHaveBeenCalledWith("Common.Error", failure),
  );
  expect(mocks.navigate).not.toHaveBeenCalled();
});

test("the arrow offers a game from a photo and games from a file for this database", async () => {
  await render(database);
  await openMenu();
  expect(menuItems().map((item) => item.textContent)).toEqual([
    "Databases.AddGame.FromPhoto",
    "Databases.AddGame.FromFile",
  ]);

  await act(async () => menuItems()[0].click());
  expect(store.get(photoGameDialogAtom)).toEqual({
    origin: { kind: "databaseDraft", database: database.file },
  });

  await openMenu();
  await act(async () => menuItems()[1].click());
  expect(mocks.addGames).toHaveBeenCalledWith(database);
});

test("without the Coach the arrow offers only games from a file", async () => {
  mocks.coachEnabled = false;
  await render(database);
  await openMenu();
  expect(menuItems().map((item) => item.textContent)).toEqual(["Databases.AddGame.FromFile"]);
});

test("a linked collection offers only New game, with no arrow", async () => {
  await render({ ...database, collection });
  expect(button("Databases.NewGame")).toBeDefined();
  expect(button("Databases.AddGame.More")).toBeUndefined();
});
