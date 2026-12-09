import { MantineProvider } from "@mantine/core";
import i18n from "i18next";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import type { DatabaseHandle, Event, PlayerTournament } from "@/bindings";
import { createMemoryDatabaseViewStore } from "@/state/store/database";
import { installMatchMediaStub } from "@/tests/matchMedia";
import type { SuccessDatabaseInfo } from "@/utils/db";
import { DatabaseViewStateContext } from "./DatabaseViewStateContext";
import TournamentTable from "./TournamentTable";
import type { OwnTournamentSources } from "./useOwnTournamentSources";
import { resetViewStore } from "@/tests/databaseTabs";

/** This test's database tab view, kept in memory. */
const viewStore = createMemoryDatabaseViewStore("test-view");

const mocks = vi.hoisted(() => ({
  getTournaments: vi.fn(),
  getPlayerTournaments: vi.fn(),
  own: undefined as OwnTournamentSources | undefined,
  ownError: undefined as unknown,
}));
vi.mock("@/platform/tauri", () => ({
  tauri: { getTournaments: mocks.getTournaments, getPlayerTournaments: mocks.getPlayerTournaments },
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options && "message" in options ? `${key}:${options.message}` : key,
  }),
}));
vi.mock("@/hooks/useNativeRequestOwner", () => ({
  useNativeRequestOwner: (key: unknown) =>
    key === null
      ? null
      : {
          run: <T,>(request: (signal: AbortSignal) => Promise<T>) =>
            request(new AbortController().signal),
          supersede: async () => undefined,
        },
}));
vi.mock("@/state/linkedCollections", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/state/linkedCollections")>()),
  useDatabaseContentRevision: () => ({ revision: [null, 0] as const, unavailable: false }),
}));
vi.mock("./useOwnTournamentSources", () => ({
  useOwnTournamentSources: () => ({ data: mocks.own, error: mocks.ownError }),
}));
vi.mock("./TournamentCard", () => ({ default: () => null }));
vi.mock("./GridLayout", () => ({
  default: ({ search, table }: { search: ReactNode; table: ReactNode }) => (
    <div>
      {search}
      {table}
    </div>
  ),
}));

installMatchMediaStub({ matches: (query) => query === "" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const file = { id: { id: "own-results" }, kind: "database" } as unknown as DatabaseHandle;
const other = { id: { id: "other" }, kind: "database" } as unknown as DatabaseHandle;

function event(id: number, name: string): Event {
  return {
    id,
    name,
    start_date: "2025.01.01",
    end_date: "2025.01.01",
    site: null,
    player_count: 10,
    game_count: 45,
    avg_elo: 1900,
    year: 2026,
  };
}

function played(id: number): PlayerTournament {
  return {
    id,
    name: "Club Championship",
    start_date: "2025.01.01",
    end_date: "2025.01.01",
    site: null,
    games: 3,
    won: 2,
    drawn: 1,
    lost: 0,
    rated_won: 2,
    rated_drawn: 1,
    rated_lost: 0,
    player_elo: 1800,
    rated_opponent_elos: [1800, 1800, 1800],
  };
}

let host: HTMLDivElement;
let root: Root;

beforeAll(async () => {
  await i18n.init({
    lng: "en-US",
    resources: { "en-US": { translation: { "Databases.LoadError.RootPermission": "No access" } } },
  });
});

beforeEach(() => {
  mocks.getTournaments.mockReset().mockResolvedValue({
    data: [
      event(1, "Club Championship"),
      event(2, "City Open"),
      event(3, "Rated Blitz game"),
      event(4, "Club Championship"),
      event(5, "Unrated Cup"),
    ],
    count: 5,
  });
  mocks.getPlayerTournaments.mockReset().mockResolvedValue([
    played(1),
    // Played without a rated opponent: points but no performance.
    { ...played(5), rated_won: 0, rated_drawn: 0, rated_lost: 0, rated_opponent_elos: [] },
  ]);
  mocks.own = undefined;
  mocks.ownError = undefined;
  viewStore.getState().setDatabase({ file, title: "Mine" } as SuccessDatabaseInfo);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetViewStore(viewStore);
});

async function render() {
  await act(async () => {
    root.render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <MantineProvider>
          <DatabaseViewStateContext.Provider value={viewStore}>
            <TournamentTable />
          </DatabaseViewStateContext.Provider>
        </MantineProvider>
      </SWRConfig>,
    );
  });
  for (let index = 0; index < 3; index += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function headers(): string[] {
  return [...host.querySelectorAll("thead th")].map((cell) => cell.textContent ?? "");
}

function rowTexts(name: string): string[] {
  return [...host.querySelectorAll("tbody tr")]
    .filter((row) => row.textContent?.includes(name))
    .map((row) => row.textContent ?? "");
}

function rowText(name: string): string {
  return rowTexts(name)[0] ?? "";
}

test("an own database shows You and Perf joined by event id", async () => {
  mocks.own = { sources: [{ file, playerIds: [7] }], failed: [] };
  await render();
  expect(mocks.getPlayerTournaments).toHaveBeenCalledWith(file, [7], expect.anything());
  expect(headers()).toEqual(
    expect.arrayContaining([
      "Databases.PlayerTournaments.You",
      "Databases.PlayerTournaments.Performance",
    ]),
  );
  // 2.5 of 3 against 1800: p = 0.83 → dp 273.
  expect(rowText("Club Championship")).toContain("2½/3");
  expect(rowText("Club Championship")).toContain("2073");
  // Another event id — also one with the same name — and a generic pool were not played.
  const championships = rowTexts("Club Championship");
  expect(championships).toHaveLength(2);
  expect(championships.filter((text) => text.includes("2½/3"))).toHaveLength(1);
  expect(championships.filter((text) => text.includes("–"))).toHaveLength(1);
  expect(rowText("City Open")).toContain("–");
  expect(rowText("Rated Blitz game")).toContain("–");
  // A played event without rated games has points and no performance.
  expect(rowText("Unrated Cup")).toContain("2½/3");
  expect(rowText("Unrated Cup")).toContain("–");
  expect(rowText("Unrated Cup")).not.toMatch(/2½\/30/);
  expect(host.querySelector("[data-own-results-failed]")).toBeNull();
});

test("while the read runs, and after a cancelled one, the columns show a placeholder", async () => {
  mocks.own = { sources: [{ file, playerIds: [7] }], failed: [] };
  mocks.getPlayerTournaments.mockReturnValue(new Promise(() => undefined));
  await render();
  expect(headers()).toContain("Databases.PlayerTournaments.You");
  expect(rowText("Club Championship")).toContain("…");
  expect(host.querySelector("[data-own-results-failed]")).toBeNull();

  await act(async () => root.unmount());
  root = createRoot(host);
  mocks.getPlayerTournaments.mockRejectedValue(new Error("Cancellation"));
  await render();
  expect(headers()).toContain("Databases.PlayerTournaments.You");
  expect(rowText("Club Championship")).toContain("…");
  expect(host.querySelector("[data-own-results-failed]")).toBeNull();
});

test("a failed own-games listing shows the notice instead of hiding the failure", async () => {
  mocks.ownError = {
    tag: "backend-error",
    category: "io",
    message: "x",
    rootFailure: "permission",
  };
  await render();
  expect(headers()).not.toContain("Databases.PlayerTournaments.You");
  expect(host.querySelector("[data-own-results-failed]")?.textContent).toBe(
    "Databases.PlayerTournaments.OwnResultsFailed:No access",
  );
});

test("a refused read (an over-cap id set) omits the columns and shows the notice", async () => {
  mocks.own = { sources: [{ file, playerIds: [7] }], failed: [] };
  // The command refuses more than 256 distinct ids with `Error::InvalidInput`, which reaches the
  // renderer without a root-failure label, so the notice carries the generic load failure.
  mocks.getPlayerTournaments.mockRejectedValue({
    tag: "backend-error",
    category: "invalid-input",
    message: "Invalid input: get_player_tournaments needs 1 to 256 distinct player ids, got 300",
  });
  await render();
  expect(headers()).not.toContain("Databases.PlayerTournaments.You");
  expect(host.querySelector("[data-own-results-failed]")?.textContent).toBe(
    "Databases.PlayerTournaments.OwnResultsFailed:Databases.LoadError.Title",
  );
  expect(rowText("Club Championship")).not.toBe("");
});

test("a failed own-player lookup for this database omits the columns with its notice", async () => {
  mocks.own = {
    sources: [],
    failed: [
      {
        file,
        title: "Mine",
        error: { tag: "backend-error", category: "io", message: "x", rootFailure: "permission" },
      },
    ],
  };
  await render();
  expect(headers()).not.toContain("Databases.PlayerTournaments.You");
  expect(host.querySelector("[data-own-results-failed]")?.textContent).toBe(
    "Databases.PlayerTournaments.OwnResultsFailed:No access",
  );
  expect(mocks.getPlayerTournaments).not.toHaveBeenCalled();
});

test("without an own source the six columns stay as they are", async () => {
  mocks.own = { sources: [{ file: other, playerIds: [7] }], failed: [] };
  await render();
  expect(headers()).toHaveLength(6);
  expect(mocks.getPlayerTournaments).not.toHaveBeenCalled();
  expect(host.querySelector("[data-own-results-failed]")).toBeNull();
});
