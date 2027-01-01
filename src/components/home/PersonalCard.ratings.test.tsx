import { MantineProvider } from "@mantine/core";
import { getDefaultStore } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { PlayerGameInfo } from "@/bindings";
import { sessionsAtom } from "@/state/atoms";
import { playerRatingLinksAtom } from "@/state/playerRatingLinks";
import { createMemoryDatabaseViewStore } from "@/state/store/database";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import type { LichessAccount } from "@/utils/lichess/api";
import { playerGroups, type Session } from "@/utils/session";
import { DatabaseViewStateContext } from "../databases/DatabaseViewStateContext";
import PersonalPlayerCard from "./PersonalCard";

// The own card with its real Ratings panel and filters; only the chart is replaced.
vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en-US" } }),
}));
vi.mock("@/platform/native", () => ({ warn: vi.fn(), error: vi.fn() }));
vi.mock("../common/FideInfo", () => ({ default: () => null }));
vi.mock("./ratingSystems/LinkedRatingsLine", () => ({ LinkedRatingsLine: () => null }));
vi.mock("./PersonalCardPanels/OpeningsPanel", () => ({ default: () => null }));
vi.mock("../databases/PlayerOpeningTree", () => ({ default: () => null }));
vi.mock("../databases/PlayerPreparation", () => ({ default: () => null }));
vi.mock("../databases/PlayerTournamentsTable", () => ({ PlayerTournamentsTable: () => null }));
vi.mock("recharts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("recharts")>()),
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  AreaChart: ({ data }: { data: { player_elo: number }[] }) => (
    <div data-curve>{data.map(({ player_elo }) => player_elo).join(",")}</div>
  ),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();

const RAPID = "600+0";
const BLITZ = "180+0";
type SiteName = "Chess.com" | "Lichess";

/** Won games per site and time control; a rating of `null` makes them unrated. */
function games(
  ...lines: { site: SiteName; timeControl: string; won: number; elo: number | null }[]
): PlayerGameInfo {
  return {
    fide_id: null,
    site_stats_data: lines.map(({ site, timeControl, won, elo }) => ({
      site,
      player: "account",
      colors: [],
      latest: [],
      openings: [],
      daily: [
        {
          date: "2026.11.01",
          time_control: timeControl,
          won,
          drawn: 0,
          lost: 0,
          event_classes: [],
          online: true,
          max_player_elo: elo,
        },
      ],
    })),
  };
}

const lichess = (username: string) => ({
  username,
  account: { id: username, username } as LichessAccount,
});
const sessions: Session[] = [
  { alias: "Ada", chessCom: { username: "ada-c", stats: {} }, updatedAt: 0 },
  { alias: "Ada", lichess: lichess("ada-l"), updatedAt: 0 },
  { alias: "Bob", lichess: lichess("bob-l"), updatedAt: 0 },
];
const keyOf = (name: string) => playerGroups(sessions).find((group) => group.name === name)!.key;

const jotai = getDefaultStore();
const viewStore = createMemoryDatabaseViewStore("own-ratings");
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  jotai.set(sessionsAtom, sessions);
  viewStore.getState().setPlayersActiveTab("ratings");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  jotai.set(sessionsAtom, []);
  jotai.set(playerRatingLinksAtom, []);
});

const render = (card: React.ReactNode) =>
  act(async () =>
    root.render(
      <MantineProvider>
        <DatabaseViewStateContext.Provider value={viewStore}>
          {card}
        </DatabaseViewStateContext.Provider>
      </MantineProvider>,
    ),
  );
const renderOwnCard = (name: string, info: PlayerGameInfo) =>
  render(
    <PersonalPlayerCard name={name} playerKey={keyOf(name)} setPlayerKey={vi.fn()} info={info} />,
  );
const linkFide = (playerName: string) =>
  act(async () =>
    jotai.set(playerRatingLinksAtom, [{ playerName, ids: [{ system: "fide", id: "123" }] }]),
  );
// Every filter's options are in the document, also while its list is closed.
const option = (label: string) =>
  [...document.querySelectorAll<HTMLElement>("[role=option]")].find(
    (element) => element.textContent === label,
  );
const choose = (label: string) => act(async () => option(label)!.click());
const filter = (label: string) =>
  [...container.querySelectorAll("label")]
    .find((element) => element.textContent === label)!
    .parentElement!.querySelector("input")!;
const shown = () => ({
  website: filter("Home.Accounts.Website").value,
  timeControl: filter("Board.Database.TimeControl").value,
  curve: container.querySelector("[data-curve]")?.textContent,
});

test("the own Ratings start on the time control with the most rated games", async () => {
  await renderOwnCard("Bob", games({ site: "Lichess", timeControl: BLITZ, won: 21, elo: 1900 }));
  expect(shown()).toEqual({ website: "Lichess", timeControl: "TimeControl.Blitz", curve: "1900" });
  expect(container.textContent).toContain("21 Common.Games");
});

test("with two websites the own Ratings start on the one with more rated games", async () => {
  await renderOwnCard(
    "Ada",
    games(
      { site: "Chess.com", timeControl: RAPID, won: 2, elo: 1500 },
      { site: "Lichess", timeControl: BLITZ, won: 5, elo: 1900 },
    ),
  );
  expect(shown()).toEqual({ website: "Lichess", timeControl: "TimeControl.Blitz", curve: "1900" });
});

test("another player chosen on the mounted card starts on that player's own line", async () => {
  await renderOwnCard("Bob", games({ site: "Lichess", timeControl: BLITZ, won: 3, elo: 1900 }));
  await renderOwnCard("Ada", games({ site: "Chess.com", timeControl: RAPID, won: 4, elo: 1500 }));
  expect(shown()).toEqual({
    website: "Chess.com",
    timeControl: "TimeControl.Rapid",
    curve: "1500",
  });
});

test("newly downloaded games leave the chosen start of the same player alone", async () => {
  const blitz = { site: "Lichess", timeControl: BLITZ, won: 3, elo: 1900 } as const;
  await renderOwnCard("Ada", games(blitz));
  await renderOwnCard(
    "Ada",
    games(blitz, { site: "Chess.com", timeControl: RAPID, won: 9, elo: 1700 }),
  );
  expect(shown()).toEqual({ website: "Lichess", timeControl: "TimeControl.Blitz", curve: "1900" });
});

test("without rated games the own Ratings start on the first website and Rapid", async () => {
  await renderOwnCard("Ada", games({ site: "Lichess", timeControl: BLITZ, won: 3, elo: null }));
  expect(shown()).toMatchObject({ website: "Chess.com", timeControl: "TimeControl.Rapid" });
});

test("a linked FIDE rating stays a choice of the own Website filter", async () => {
  await linkFide("Ada");
  await renderOwnCard("Ada", games({ site: "Lichess", timeControl: BLITZ, won: 3, elo: 1900 }));
  expect(option("FIDE")).toBeDefined();
});

test("a time control chosen by hand survives a change of the website, also through FIDE", async () => {
  await linkFide("Ada");
  await renderOwnCard("Ada", games({ site: "Lichess", timeControl: BLITZ, won: 3, elo: 1900 }));
  await choose("TimeControl.Bullet");
  await choose("Chess.com");
  expect(shown()).toMatchObject({ website: "Chess.com", timeControl: "TimeControl.Bullet" });
  await choose("FIDE");
  await choose("Lichess");
  expect(shown()).toMatchObject({ website: "Lichess", timeControl: "TimeControl.Bullet" });
});

test("a time control the chosen website does not offer shows Rapid", async () => {
  await renderOwnCard("Ada", games({ site: "Chess.com", timeControl: RAPID, won: 3, elo: 1500 }));
  await choose("TimeControl.Daily");
  await choose("Lichess");
  expect(shown()).toMatchObject({ website: "Lichess", timeControl: "TimeControl.Rapid" });
});

test("another online player of an opponent starts on that player's own line", async () => {
  const boardInfo = games();
  const renderOpponent = (id: number, info: PlayerGameInfo) =>
    render(
      <PersonalPlayerCard
        name="Opponent"
        info={boardInfo}
        isDatabase
        online={{
          kind: "ready",
          info,
          databasePlayer: { player: { id }, file: { kind: "database", id: { id: "online" } } },
        }}
      />,
    );
  await renderOpponent(1, games({ site: "Lichess", timeControl: BLITZ, won: 3, elo: 1900 }));
  await act(async () =>
    container
      .querySelector<HTMLInputElement>('[data-statistics-source] input[value="online"]')!
      .click(),
  );
  expect(container.querySelector("[data-curve]")?.textContent).toBe("1900");
  await renderOpponent(2, games({ site: "Chess.com", timeControl: RAPID, won: 4, elo: 1500 }));
  expect(container.querySelector("[data-curve]")?.textContent).toBe("1500");
});
