import { MantineProvider } from "@mantine/core";
import { getDefaultStore } from "jotai";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { PlayerGameInfo } from "@/bindings";
import { sessionsAtom } from "@/state/atoms";
import { createMemoryDatabaseViewStore } from "@/state/store/database";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { stubScrollIntoView } from "@/tests/scrollIntoView";
import type { LichessAccount } from "@/utils/lichess/api";
import { DatabaseViewStateContext } from "../databases/DatabaseViewStateContext";
import PlayerCard from "../databases/PlayerCard";
import type { OnlineGames } from "../databases/useOnlineGames";
import PersonalPlayerCard from "./PersonalCard";

// The card with its real tabs and filters: what is chosen in one tab is still there in the next.
const mocks = vi.hoisted(() => ({
  infos: {} as Record<string, unknown>,
  online: undefined as unknown,
  searches: [] as { player: number; site_time_controls?: unknown }[],
}));
vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en-US" } }),
}));
vi.mock("@/platform/native", () => ({
  warn: vi.fn(),
  error: vi.fn(),
  platform: () => "linux",
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count,
    getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, start: index })),
  }),
}));
vi.mock("../common/FideInfo", () => ({ default: () => null }));
vi.mock("./ratingSystems/LinkedRatingsLine", () => ({ LinkedRatingsLine: () => null }));
vi.mock("./PersonalCardPanels/LastGamesList", () => ({ default: () => null }));
vi.mock("../databases/PlayerPreparation", () => ({ default: () => null }));
vi.mock("../databases/PlayerTournamentsTable", () => ({ PlayerTournamentsTable: () => null }));
vi.mock("../databases/OpponentAccounts", () => ({
  default: () => null,
  OpponentAccountAdd: () => null,
  useOpponentAccounts: () => ({}),
}));
vi.mock("../databases/useOnlineGames", () => ({ useOnlineGames: () => mocks.online }));
vi.mock("../databases/usePlayerGameInfo", () => ({
  usePlayerGameInfo: (_file: unknown, player: number | null) => ({
    info: player === null ? undefined : mocks.infos[player],
  }),
}));
vi.mock("@/components/puzzles/PuzzleBoardSurface", () => ({ default: () => null }));
vi.mock("@/components/panels/database/useLocalExplorer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/panels/database/useLocalExplorer")>()),
  useLocalExplorer: (options: { player: number; site_time_controls?: unknown }) => {
    mocks.searches.push(options);
    return { loading: false, openings: [], games: [], progressId: "" };
  },
}));
vi.mock("recharts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("recharts")>()),
  ResponsiveContainer: () => null,
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();

const BLITZ = "180+0";
const RAPID = "600+0";
const BULLET = "60+0";
type SiteName = "Chess.com" | "Lichess" | "Club";
/** Games won with White per site, account and time control, in every statistic of the card. */
const games = (
  ...lines: { site: SiteName; player?: string; timeControl: string; won: number }[]
): PlayerGameInfo => ({
  fide_id: null,
  site_stats_data: lines.map(({ site, player = "account", timeControl, won }) => {
    const row = { time_control: timeControl, won, drawn: 0, lost: 0 };
    const online = site !== "Club";
    return {
      site,
      player,
      latest: [],
      openings: [{ ...row, is_player_white: true, opening: `${site} ${timeControl}` }],
      daily: [{ ...row, date: "2026.11.01", event_classes: [], online, max_player_elo: 1900 }],
      colors: [
        {
          ...row,
          is_player_white: true,
          rated_won: 0,
          rated_drawn: 0,
          rated_lost: 0,
          opponent_elo_sum: 0,
          event_classes: [],
          online,
        },
      ],
    };
  }),
});

const jotai = getDefaultStore();
const viewStore = createMemoryDatabaseViewStore("card-filters");
let container: HTMLDivElement;
let root: Root;
let restoreScrollIntoView: () => void;

beforeEach(() => {
  restoreScrollIntoView = stubScrollIntoView();
  mocks.infos = {};
  mocks.online = undefined;
  mocks.searches = [];
  viewStore.getState().setPlayersActiveTab("overview");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  jotai.set(sessionsAtom, []);
  restoreScrollIntoView();
});

const render = (card: ReactNode) =>
  act(async () =>
    root.render(
      <MantineProvider>
        <DatabaseViewStateContext.Provider value={viewStore}>
          {card}
        </DatabaseViewStateContext.Provider>
      </MantineProvider>,
    ),
  );
const openTab = (name: "Overview" | "Ratings" | "Openings") =>
  act(async () =>
    [...container.querySelectorAll<HTMLElement>('[role="tab"]')]
      .find((tab) => tab.textContent === `Home.Personal.${name}`)!
      .click(),
  );
const filter = (label: string) => {
  const name = [...container.querySelectorAll("label")].find(
    (element) => element.textContent === label,
  );
  return name?.parentElement!.querySelector("input");
};
const WEBSITE = "Home.Accounts.Website";
const ACCOUNT = "Home.Accounts.Account";
const TIME_CONTROL = "Board.Database.TimeControl";
/** Opens the filter and clicks its option; the option of the list opened last counts. */
const choose = async (label: string, option: string) => {
  await act(async () => filter(label)!.click());
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')]
      .filter((element) => element.textContent === option)
      .at(-1)!
      .click(),
  );
};
const shown = () => ({
  website: filter(WEBSITE)?.value,
  account: filter(ACCOUNT)?.value,
  timeControl: filter(TIME_CONTROL)!.value,
});
const overviewGames = () =>
  container.querySelector("[data-testid='overview-headline']")!.firstElementChild!.textContent;
const openings = () =>
  [...container.querySelectorAll("[data-opening-figures]")].map(
    (figures) => figures.previousElementSibling!.textContent,
  );

test("the own card keeps website, account and time controls between Overview and Openings", async () => {
  const lichess = (username: string) => ({
    alias: "Ada",
    lichess: { username, account: { id: username, username } as LichessAccount },
    updatedAt: 0,
  });
  jotai.set(sessionsAtom, [
    lichess("ada"),
    lichess("ada-2"),
    { alias: "Ada", chessCom: { username: "ada-c", stats: {} }, updatedAt: 0 },
  ]);
  await render(
    <PersonalPlayerCard
      name="Ada"
      playerKey="alias:Ada"
      setPlayerKey={vi.fn()}
      info={games(
        { site: "Lichess", player: "ada", timeControl: BLITZ, won: 1 },
        { site: "Lichess", player: "ada-2", timeControl: BLITZ, won: 2 },
        { site: "Lichess", player: "ada-2", timeControl: RAPID, won: 4 },
        { site: "Chess.com", player: "ada-c", timeControl: RAPID, won: 8 },
      )}
    />,
  );
  expect(overviewGames()).toBe("15 Common.Games");
  await choose(WEBSITE, "Lichess");
  await choose(ACCOUNT, "ada-2");
  await choose(TIME_CONTROL, "TimeControl.Rapid");
  expect(overviewGames()).toBe("4 Common.Games");
  const chosen = shown();
  expect(chosen).toMatchObject({ website: "Lichess", account: "ada-2" });
  expect(chosen.timeControl).toContain("TimeControl.Rapid");

  await openTab("Openings");
  expect(shown()).toEqual(chosen);
  expect(openings()).toEqual([`Lichess ${RAPID}`]);

  // Ratings has a choice of its own, which starts on the line with the most rated games.
  await openTab("Ratings");
  expect(shown()).toMatchObject({ website: "Chess.com", timeControl: "TimeControl.Rapid" });
  await choose(WEBSITE, "Lichess");
  await choose(TIME_CONTROL, "TimeControl.Blitz");
  expect(container.textContent).toContain("3 Common.Games");

  await openTab("Overview");
  expect(shown()).toEqual(chosen);
  expect(overviewGames()).toBe("4 Common.Games");

  await openTab("Ratings");
  expect(shown()).toMatchObject({ website: "Lichess", timeControl: "TimeControl.Blitz" });
  expect(container.textContent).toContain("3 Common.Games");
});

const file = { kind: "database" as const, id: { id: "base" } };
const opponent = (id: number) => (
  <PlayerCard player={{ id, name: `Player ${id}`, elo: null, game_count: 1 }} file={file} />
);

test("a database player's time controls also filter the opening tree, and another player starts without", async () => {
  mocks.infos = {
    1: games(
      { site: "Club", timeControl: BLITZ, won: 1 },
      { site: "Club", timeControl: RAPID, won: 2 },
    ),
    2: games(
      { site: "Club", timeControl: BLITZ, won: 3 },
      { site: "Club", timeControl: RAPID, won: 4 },
      { site: "Club", timeControl: BULLET, won: 5 },
    ),
  };
  await render(opponent(1));
  await choose(TIME_CONTROL, "TimeControl.Rapid");
  expect(overviewGames()).toBe("2 Common.Games");
  const chosen = shown();

  await openTab("Openings");
  expect(shown()).toEqual(chosen);
  expect(mocks.searches.at(-1)).toMatchObject({
    player: 1,
    site_time_controls: { other: [RAPID] },
  });

  await choose(TIME_CONTROL, "TimeControl.Blitz");
  await openTab("Overview");
  expect(overviewGames()).toBe("3 Common.Games");

  await render(opponent(2));
  expect(overviewGames()).toBe("12 Common.Games");
  await openTab("Openings");
  expect(mocks.searches.at(-1)).toMatchObject({ player: 2 });
  expect(mocks.searches.at(-1)!.site_time_controls).toBeUndefined();
});

test("a website chosen for an opponent's online games filters neither the board games nor the tree", async () => {
  mocks.infos = {
    1: games({ site: "Club", timeControl: RAPID, won: 1 }),
    9: games(
      { site: "Lichess", timeControl: BLITZ, won: 2 },
      { site: "Lichess", timeControl: RAPID, won: 8 },
      { site: "Chess.com", timeControl: RAPID, won: 4 },
    ),
  };
  const online: OnlineGames = {
    file: { kind: "database", id: { id: "online" } },
    lookup: { kind: "found", player: 9 },
  } as OnlineGames;
  mocks.online = online;
  await render(opponent(1));
  const source = (value: string) =>
    act(async () =>
      container
        .querySelector<HTMLInputElement>(`[data-statistics-source] input[value="${value}"]`)!
        .click(),
    );
  await source("online");
  await choose(WEBSITE, "Lichess");
  expect(overviewGames()).toBe("10 Common.Games");

  await source("overTheBoard");
  expect(overviewGames()).toBe("1 Common.Games");
  await openTab("Openings");
  await choose(TIME_CONTROL, "TimeControl.Rapid");
  const lastSearch = (player: number) =>
    mocks.searches.filter((search) => search.player === player).at(-1)!.site_time_controls;
  expect(lastSearch(1)).toEqual({ lichess: [], chessCom: [], other: [RAPID] });
  expect(lastSearch(9)).toEqual({ lichess: [RAPID], chessCom: [RAPID], other: [] });

  await openTab("Overview");
  await source("online");
  expect(shown().website).toBe("Lichess");
  expect(overviewGames()).toBe("8 Common.Games");
});
