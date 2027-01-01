import { wheelClick } from "@/tests/pointer";
import { MantineProvider } from "@mantine/core";
import i18n from "i18next";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { DatabaseHandle, NormalizedGame, PlayerTournament } from "@/bindings";
import { rootFailureMessage } from "@/components/files/listingFailure";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { formatPoints } from "./playerTournamentFormat";
import { PlayerTournamentsTable } from "./PlayerTournamentsTable";

const mocks = vi.hoisted(() => ({
  getPlayerTournaments: vi.fn(),
  getPlayerTournamentGames: vi.fn(),
  activate: vi.fn(),
  openInBackground: vi.fn(),
  unavailable: false,
  writes: 0,
  openTarget: null as null | ((game: NormalizedGame) => { database?: DatabaseHandle | null }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "en-US" },
    t: (key: string, options?: Record<string, unknown>) =>
      options && "expected" in options
        ? `${key}:${options.expected}/${options.games}`
        : options && "rated" in options
          ? `${key}:${options.rated}/${options.games}`
          : key,
  }),
}));
vi.mock("@/platform/tauri", () => ({
  tauri: { getPlayerTournaments: mocks.getPlayerTournaments },
}));
vi.mock("@/utils/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/db")>()),
  getPlayerTournamentGames: mocks.getPlayerTournamentGames,
}));
vi.mock("@/hooks/useNativeRequestOwner", () => ({
  useNativeRequestOwner: (key: unknown) =>
    key === null
      ? null
      : {
          run: <T,>(request: (signal: AbortSignal) => Promise<T>) =>
            request(new AbortController().signal),
        },
}));
vi.mock("@/state/linkedCollections", () => ({
  useDatabaseContentRevision: () => ({
    revision: [null, mocks.writes] as const,
    unavailable: mocks.unavailable,
  }),
}));
vi.mock("@/components/common/useOpenDatabaseGame", () => ({
  useOpenDatabaseGame: (target: (game: NormalizedGame) => { database?: DatabaseHandle | null }) => {
    mocks.openTarget = target;
    return { activate: mocks.activate, openInBackground: mocks.openInBackground };
  },
}));

installMatchMediaStub({ matches: (query) => query === "" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const fileA = { id: { id: "a" }, kind: "database" } as unknown as DatabaseHandle;
const fileB = { id: { id: "b" }, kind: "database" } as unknown as DatabaseHandle;

function tournament(overrides: Partial<PlayerTournament>): PlayerTournament {
  return {
    id: 1,
    name: "Open",
    start_date: "2025.03.01",
    end_date: "2025.03.05",
    site: null,
    games: 2,
    won: 1,
    drawn: 1,
    lost: 0,
    rated_won: 1,
    rated_drawn: 1,
    rated_lost: 0,
    player_elo: 1800,
    rated_opponent_elos: [1800, 1800],
    ...overrides,
  };
}

function game(overrides: Partial<NormalizedGame>): NormalizedGame {
  return {
    id: 1,
    fen: "",
    event: "Open",
    event_id: 1,
    site: "",
    site_id: 0,
    white: "Me",
    white_id: 7,
    black: "Rival",
    black_id: 9,
    black_elo: 1950,
    result: "1-0",
    round: "1",
    moves: "",
    ...overrides,
  } as NormalizedGame;
}

let host: HTMLDivElement;
let root: Root;

beforeAll(async () => {
  // The typed failure copy comes from the global i18next instance, not the mocked hook.
  await i18n.init({
    lng: "en-US",
    resources: { "en-US": { translation: { "Databases.LoadError.RootPermission": "No access" } } },
  });
});

beforeEach(() => {
  mocks.getPlayerTournaments.mockReset();
  mocks.getPlayerTournamentGames.mockReset();
  mocks.activate.mockReset();
  mocks.unavailable = false;
  mocks.writes = 0;
  mocks.openTarget = null;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function render(
  sources: { file: DatabaseHandle; playerIds: number[]; databaseTitle?: string }[],
  notices?: string[],
) {
  await act(async () => {
    root.render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <MantineProvider>
          <PlayerTournamentsTable sources={sources} notices={notices} />
        </MantineProvider>
      </SWRConfig>,
    );
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function bodyRows(): HTMLTableRowElement[] {
  return [...host.querySelectorAll<HTMLTableRowElement>("[data-player-tournaments] tbody > tr")];
}

describe("PlayerTournamentsTable", () => {
  test("formats points in chess notation", () => {
    expect(formatPoints(0)).toBe("0");
    expect(formatPoints(0.5)).toBe("½");
    expect(formatPoints(4.5)).toBe("4½");
    expect(formatPoints(3)).toBe("3");
  });

  test("the same event id in two databases stays two rows", async () => {
    mocks.getPlayerTournaments.mockImplementation(async (file: DatabaseHandle) =>
      file === fileA
        ? [tournament({ name: "Open A" })]
        : [tournament({ name: "Open B", start_date: "2026.01.01" })],
    );
    await render([
      { file: fileA, playerIds: [7, 7], databaseTitle: "A" },
      { file: fileB, playerIds: [3], databaseTitle: "B" },
    ]);
    expect(mocks.getPlayerTournaments).toHaveBeenCalledWith(fileA, [7], expect.anything());
    const text = bodyRows().map((row) => row.textContent);
    expect(text).toHaveLength(2);
    // Newest first.
    expect(text[0]).toContain("Open B");
    expect(text[1]).toContain("Open A");
    expect(text[1]).toContain("1½/2");
    expect(text[1]).toContain("1800");
  });

  test("a tournament without a known date sorts last", async () => {
    mocks.getPlayerTournaments.mockResolvedValue([
      tournament({ id: 1, name: "Undated", start_date: "????.??.??" }),
      tournament({ id: 2, name: "Old", start_date: "2020.1.5" }),
      tournament({ id: 3, name: "New", start_date: "2020.01.12" }),
    ]);
    await render([{ file: fileA, playerIds: [7] }]);
    const names = bodyRows().map((row) => row.textContent ?? "");
    // Newest first, with the unpadded "2020.1.5" ordered as 2020.01.05.
    expect(names[0]).toContain("New");
    expect(names[1]).toContain("Old");
    expect(names[2]).toContain("Undated");

    // Ascending keeps the unknown date last as well.
    const dateHeader = [...host.querySelectorAll<HTMLElement>("thead th")].find((cell) =>
      cell.textContent?.includes("Common.Date"),
    );
    const sortControl = dateHeader?.querySelector<HTMLElement>("[role='button']") ?? dateHeader;
    await act(async () => sortControl?.click());
    const ascending = bodyRows().map((row) => row.textContent ?? "");
    expect(ascending[0]).toContain("Old");
    expect(ascending[1]).toContain("New");
    expect(ascending[2]).toContain("Undated");
  });

  test("expanding a row lists that player's games", async () => {
    mocks.getPlayerTournaments.mockResolvedValue([tournament({})]);
    mocks.getPlayerTournamentGames.mockResolvedValue([
      game({ id: 1, white_id: 7, black: "Rival", black_elo: 1950, result: "1-0" }),
      game({ id: 2, white: "Other", white_id: 9, white_elo: 2010, black_id: 7, result: "1/2-1/2" }),
    ]);
    await render([{ file: fileA, playerIds: [7] }]);
    await act(async () => bodyRows()[0].click());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(mocks.getPlayerTournamentGames).toHaveBeenCalledWith(fileA, 1, [7], expect.anything());
    const games = host.querySelector("[data-player-tournament-games]");
    expect(games?.textContent).toContain("Rival (1950)");
    expect(games?.textContent).toContain("Other (2010)");
    expect(games?.textContent).toContain("½");

    const open = games?.querySelector<HTMLButtonElement>("button");
    await act(async () => open?.click());
    expect(mocks.activate).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }));
    expect(mocks.openTarget?.(game({ id: 1 })).database).toBe(fileA);
    await wheelClick(open!);
    expect(mocks.openInBackground).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }));
  });

  test("new games leave the rows and the expanded games in place until theirs arrive", async () => {
    mocks.getPlayerTournaments.mockResolvedValueOnce([tournament({})]);
    mocks.getPlayerTournamentGames.mockResolvedValueOnce([game({ black: "Rival" })]);
    const cache = new Map();
    const show = async () => {
      await act(async () =>
        root.render(
          <SWRConfig value={{ provider: () => cache, dedupingInterval: 0 }}>
            <MantineProvider>
              <PlayerTournamentsTable sources={[{ file: fileA, playerIds: [7] }]} />
            </MantineProvider>
          </SWRConfig>,
        ),
      );
      await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
    };
    await show();
    await act(async () => bodyRows()[0].click());
    await vi.waitFor(() =>
      expect(host.querySelector("[data-player-tournament-games]")?.textContent).toContain("Rival"),
    );
    const games = host.querySelector("[data-player-tournament-games]");

    mocks.getPlayerTournaments.mockReturnValue(new Promise(() => undefined));
    mocks.getPlayerTournamentGames.mockReturnValue(new Promise(() => undefined));
    mocks.writes = 1;
    await show();
    expect(mocks.getPlayerTournaments).toHaveBeenCalledTimes(2);
    expect(mocks.getPlayerTournamentGames).toHaveBeenCalledTimes(2);
    expect(bodyRows()[0].textContent).toContain("Open");
    expect(host.querySelector("[data-player-tournament-games]")).toBe(games);

    // A failure replaces what was shown: first the expanded games, then the rows.
    mocks.getPlayerTournamentGames.mockRejectedValue(new Error("database is locked"));
    mocks.writes = 2;
    await show();
    expect(host.querySelector("[data-player-tournament-games-error]")).not.toBeNull();
    expect(host.querySelector("[data-player-tournament-games]")).toBeNull();
    mocks.getPlayerTournaments.mockRejectedValue(new Error("database is locked"));
    mocks.writes = 3;
    await show();
    expect(host.querySelector("[data-player-tournaments-failed]")).not.toBeNull();
    expect(host.querySelector(".mantine-datatable")).toBeNull();

    // So does an index that can no longer be read.
    mocks.getPlayerTournaments.mockResolvedValue([tournament({})]);
    mocks.writes = 4;
    await show();
    expect(bodyRows()[0].textContent).toContain("Open");
    mocks.unavailable = true;
    await show();
    expect(host.querySelector("[data-player-tournaments-failed]")?.textContent).toBe(
      "Collections.Unavailable",
    );
    expect(host.querySelector(".mantine-datatable")).toBeNull();
  });

  test("a failed expansion shows the failure, not a partial list", async () => {
    mocks.getPlayerTournaments.mockResolvedValue([tournament({})]);
    mocks.getPlayerTournamentGames.mockRejectedValue(new Error("database is locked"));
    await render([{ file: fileA, playerIds: [7] }]);
    await act(async () => bodyRows()[0].click());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(host.querySelector("[data-player-tournament-games-error]")).not.toBeNull();
    expect(host.querySelector("[data-player-tournament-games]")).toBeNull();
  });

  test("every id of a source reaches the command, also above the native cap", async () => {
    mocks.getPlayerTournaments.mockResolvedValue([]);
    const ids = Array.from({ length: 300 }, (_, index) => index + 1);
    await render([{ file: fileA, playerIds: [...ids].reverse() }]);
    expect(mocks.getPlayerTournaments).toHaveBeenCalledWith(fileA, ids, expect.anything());
  });

  test("an unavailable search index shows its message instead of loading", async () => {
    mocks.unavailable = true;
    await render([{ file: fileA, playerIds: [7] }]);
    expect(host.querySelector("[data-player-tournaments-failed]")?.textContent).toBe(
      "Collections.Unavailable",
    );
    expect(mocks.getPlayerTournaments).not.toHaveBeenCalled();
  });

  test("a cancelled load is no error and stays loading", async () => {
    mocks.getPlayerTournaments.mockRejectedValue(new Error("Cancellation"));
    await render([{ file: fileA, playerIds: [7] }]);
    expect(host.querySelector("[data-player-tournaments-failed]")).toBeNull();
    expect(host.querySelector(".mantine-datatable-loader")?.childElementCount).toBeGreaterThan(0);
    expect(bodyRows().every((row) => row.textContent === "")).toBe(true);
  });

  test("when every source fails only the notices show, with the typed message", async () => {
    const permission = {
      tag: "backend-error",
      category: "io",
      message: "native diagnostic",
      rootFailure: "permission",
    };
    mocks.getPlayerTournaments.mockRejectedValue(permission);
    await render([{ file: fileA, playerIds: [7] }]);
    const notice = host.querySelector("[data-player-tournaments-failed]");
    expect(rootFailureMessage("database", permission)).toBe("No access");
    expect(notice?.textContent).toBe("No access");
    expect(host.querySelector(".mantine-datatable")).toBeNull();
  });

  test("a cancelled expansion shows neither games nor an error", async () => {
    mocks.getPlayerTournaments.mockResolvedValue([tournament({})]);
    mocks.getPlayerTournamentGames.mockRejectedValue(new Error("Cancellation"));
    await render([{ file: fileA, playerIds: [7] }]);
    await act(async () => bodyRows()[0].click());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(host.querySelector("[data-player-tournament-games-error]")).toBeNull();
    expect(host.querySelector("[data-player-tournament-games]")).toBeNull();
  });

  test("a failed source shows its notice beside the other source's rows", async () => {
    mocks.getPlayerTournaments.mockImplementation(async (file: DatabaseHandle) => {
      if (file === fileA) throw new Error("database is locked");
      return [tournament({ name: "Open B" })];
    });
    await render([
      { file: fileA, playerIds: [7], databaseTitle: "A" },
      { file: fileB, playerIds: [3], databaseTitle: "B" },
    ]);
    const notice = host.querySelector("[data-player-tournaments-failed]");
    expect(notice?.textContent).toMatch(/^A: /);
    expect(bodyRows().map((row) => row.textContent)).toEqual([expect.stringContaining("Open B")]);
  });

  test("notices show beside the rows, and alone when there is nothing to load", async () => {
    mocks.getPlayerTournaments.mockResolvedValue([tournament({ name: "Open A" })]);
    await render([{ file: fileA, playerIds: [7] }], ["Locked: busy"]);
    expect(host.querySelector("[data-player-tournaments-failed]")?.textContent).toBe(
      "Locked: busy",
    );
    expect(bodyRows().map((row) => row.textContent)).toEqual([expect.stringContaining("Open A")]);

    await render([], ["Locked: busy"]);
    expect(host.querySelector("[data-player-tournaments-failed]")?.textContent).toBe(
      "Locked: busy",
    );
    expect(host.querySelector(".mantine-datatable")).toBeNull();
  });

  test("the difference to the expected score uses the rated games", async () => {
    mocks.getPlayerTournaments.mockResolvedValue([
      tournament({
        games: 3,
        won: 2,
        drawn: 1,
        rated_won: 1,
        rated_drawn: 0,
        rated_lost: 0,
        rated_opponent_elos: [1800],
      }),
    ]);
    await render([{ file: fileA, playerIds: [7] }]);
    const row = bodyRows()[0].textContent;
    // One rated win at expectation 0.5; performance 1800 + 800.
    expect(row).toContain("+0.5");
    expect(row).toContain("2600");
    const tooltip = bodyRows()[0].querySelector("[aria-label]")?.getAttribute("aria-label");
    expect(tooltip).toContain("Databases.PlayerTournaments.ExpectedScore:0.5/1");
    expect(tooltip).toContain("Databases.PlayerTournaments.RatedGames:1/3");
  });
});
