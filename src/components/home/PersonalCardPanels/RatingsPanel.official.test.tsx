import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import dayjs from "dayjs";
import customParseFormat from "dayjs/plugin/customParseFormat";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DailyStatsData, PlayerGameInfo } from "@/bindings";
import type { RatingHistory } from "@/components/home/ratingSystems";
import { fideRatingSystem } from "@/components/home/ratingSystems/fide";
import { monthStart } from "@/components/home/ratingSystems/ratingsTimeline";

dayjs.extend(customParseFormat);
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type Lookup = {
  data?: RatingHistory;
  error?: unknown;
  isLoading: boolean;
  mutate: () => void;
};
const mocks = vi.hoisted(() => ({
  lookup: { isLoading: false, mutate: () => {} } as Lookup,
  linkedId: "123" as string | undefined,
  calls: [] as { system: unknown; playerName: string }[],
  historyRequests: [] as unknown[],
  historyIds: [] as string[],
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en-US" } }),
}));
// The link and the history request, as the real hooks answer them: no ID without a system or a
// link, and no request (no data) without an ID.
vi.mock("@/components/home/ratingSystems/useRatings", () => ({
  useLinkedRatingId: (system: unknown, playerName: string) => {
    mocks.calls.push({ system, playerName });
    return system ? mocks.linkedId : undefined;
  },
  useRatingHistory: (system: unknown, id: string | undefined) => {
    if (system && id) {
      mocks.historyRequests.push(system);
      mocks.historyIds.push(id);
    }
    return system && id ? mocks.lookup : { isLoading: false, mutate: () => {} };
  },
}));
vi.mock("@mantine/core", () => {
  const Container = ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
    <div {...props}>{children}</div>
  );
  return {
    Group: Container,
    Stack: Container,
    Text: ({ children, ...props }: React.HTMLAttributes<HTMLSpanElement>) => (
      <span {...props}>{children}</span>
    ),
    Button: ({
      children,
      onClick,
      "data-choose-official-player": choosePlayer,
    }: {
      children: React.ReactNode;
      onClick: () => void;
      "data-choose-official-player"?: boolean;
    }) => (
      <button
        data-testid={choosePlayer ? undefined : "retry"}
        data-choose-official-player={choosePlayer}
        onClick={onClick}
      >
        {children}
      </button>
    ),
    SegmentedControl: ({
      data,
      onChange,
    }: {
      data: { value: string; label: string }[];
      onChange: (value: string) => void;
    }) => (
      <div data-testid="kinds">
        {data.map((option) => (
          <button
            key={option.value}
            data-kind={option.value}
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
    ),
  };
});
vi.mock("recharts", () => {
  const Rows = ({ data, testid }: { data: unknown; testid: string }) => (
    <div data-testid={testid}>{JSON.stringify(data)}</div>
  );
  return {
    Area: ({ dataKey }: { dataKey: string }) => <span data-testid="area" data-key={dataKey} />,
    AreaChart: ({ data, children }: { data: unknown; children: React.ReactNode }) => (
      <>
        <Rows data={data} testid="game-chart" />
        {children}
      </>
    ),
    ComposedChart: ({ data, children }: { data: unknown; children: React.ReactNode }) => (
      <>
        <Rows data={data} testid="official-chart" />
        {children}
      </>
    ),
    Line: ({ dataKey }: { dataKey: string }) => <span data-testid="line" data-key={dataKey} />,
    Legend: () => null,
    CartesianGrid: () => null,
    ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    Tooltip: () => null,
    XAxis: () => null,
    YAxis: () => null,
  };
});
vi.mock("./ResultsChart", () => ({
  default: ({ won, draw, lost }: { won: number; draw: number; lost: number }) => (
    <div data-testid="result-counts">{`${won}:${draw}:${lost}`}</div>
  ),
}));
vi.mock("./DateRangeTabs", () => ({
  DateRange: {
    SevenDays: "7d",
    ThirtyDays: "30d",
    NinetyDays: "90d",
    OneYear: "1y",
    AllTime: "all",
  },
  default: ({ onTimeRangeChange }: { onTimeRangeChange: (value: string | null) => void }) => (
    <button data-testid="thirty-days" onClick={() => onTimeRangeChange("30d")} />
  ),
}));
vi.mock("./TimeRangeSlider", () => ({
  default: ({
    ratingDates,
    onDateRangeChange,
  }: {
    ratingDates: number[];
    onDateRangeChange: (range: { start: number; end: number }) => void;
  }) => (
    <>
      <div data-testid="rating-dates">{ratingDates.join("|")}</div>
      {/* The slider narrowed to two dates, given as epoch ms through data attributes. */}
      <button
        data-testid="narrow"
        onClick={(event) => {
          const { from, to } = event.currentTarget.dataset;
          onDateRangeChange({
            start: ratingDates.indexOf(Number(from)),
            end: ratingDates.indexOf(Number(to)),
          });
        }}
      />
    </>
  ),
}));

vi.mock("./WebsiteAccountSelector", () => ({
  default: ({
    onWebsiteChange,
    extraWebsites,
  }: {
    onWebsiteChange: (value: string) => void;
    extraWebsites?: { value: string; label: string }[];
  }) => (
    <>
      <button data-website="Lichess" onClick={() => onWebsiteChange("Lichess")} />
      {extraWebsites?.map((option) => (
        <button
          key={option.value}
          data-website={option.value}
          onClick={() => onWebsiteChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </>
  ),
}));
vi.mock("./TimeControlSelector", () => ({
  default: () => <div data-testid="time-control-selector" />,
}));

import { officialRatingWebsite } from "./overviewStatistics";
import RatingsPanel from "./RatingsPanel";

const info: PlayerGameInfo = {
  fide_id: null,
  site_stats_data: [
    {
      site: "Club",
      player: "Pressler, Paul",
      colors: [],
      latest: [],
      openings: [],
      daily: [
        // No time control: a standard game.
        {
          date: "2012.03.10",
          time_control: "",
          won: 1,
          drawn: 0,
          lost: 0,
          max_player_elo: 1700,
          event_classes: [],
          online: false,
        },
        {
          date: "2012.05.05",
          time_control: "5400+30",
          won: 0,
          drawn: 1,
          lost: 0,
          max_player_elo: 1720,
          event_classes: [],
          online: false,
        },
        // 3+2: blitz.
        {
          date: "2012.06.01",
          time_control: "180+2",
          won: 0,
          drawn: 0,
          lost: 1,
          max_player_elo: 1650,
          event_classes: [],
          online: false,
        },
      ],
    },
  ],
};

const history: RatingHistory = {
  standard: [
    { month: "2010-01", rating: 1500 },
    { month: "2012-04", rating: 1710 },
  ],
  rapid: [],
  blitz: [{ month: "2011-01", rating: 1600 }],
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  mocks.calls = [];
  mocks.historyRequests = [];
  mocks.historyIds = [];
  mocks.linkedId = "123";
  mocks.lookup = { data: history, isLoading: false, mutate: vi.fn() };
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

/** `null` renders the panel without an official rating system. */
type OfficialOptions = { gamesId?: string; onChoosePlayer?: () => void };
async function renderPlayer(player: PlayerGameInfo, options: OfficialOptions | null = {}) {
  await act(async () => {
    root.render(
      <RatingsPanel
        playerKey=""
        info={player}
        isDatabase
        officialRatings={
          options
            ? {
                system: fideRatingSystem,
                playerName: "Pressler, Paul",
                placement: "overTheBoard",
                ...options,
              }
            : undefined
        }
      />,
    );
  });
}
const kindIds = () =>
  Array.from(container.querySelectorAll("[data-kind]")).map((b) => b.getAttribute("data-kind"));
const chooseKind = (kind: string) =>
  act(async () => container.querySelector<HTMLButtonElement>(`[data-kind='${kind}']`)!.click());
const gameElos = () =>
  JSON.parse(byTestId("game-chart")!.textContent!).map(
    (row: { player_elo: number }) => row.player_elo,
  );

const byTestId = (id: string) => container.querySelector(`[data-testid='${id}']`);
const officialRows = () =>
  JSON.parse(byTestId("official-chart")!.textContent!) as {
    date: number;
    official?: number;
    game?: number;
  }[];

test("a linked player's Ratings tab draws the FIDE standard history with the standard games as dots", async () => {
  await renderPlayer(info);

  expect(mocks.calls.at(-1)).toEqual({ system: fideRatingSystem, playerName: "Pressler, Paul" });
  // Only kinds with a published history are offered, standard first.
  expect(
    Array.from(container.querySelectorAll("[data-kind]")).map((b) => b.getAttribute("data-kind")),
  ).toEqual(["standard", "blitz"]);
  expect(byTestId("game-chart")).toBeNull();
  const rows = officialRows();
  // All time starts at the first published month, before the first game.
  expect(rows[0]).toEqual({ date: monthStart("2010-01"), official: 1500 });
  expect(rows.filter((row) => row.game !== undefined).map((row) => row.game)).toEqual([1700, 1720]);
  expect(rows.at(-1)?.official).toBe(1710);
  // The blitz game is not counted next to the standard curve.
  expect(byTestId("result-counts")?.textContent).toBe("1:1:0");
  expect(byTestId("rating-dates")!.textContent!.split("|")[0]).toBe(String(monthStart("2010-01")));
});

test("switching to blitz shows the blitz history and only the blitz game", async () => {
  await renderPlayer(info);
  await act(async () => {
    container.querySelector<HTMLButtonElement>("[data-kind='blitz']")!.click();
  });

  const rows = officialRows();
  expect(rows[0]).toEqual({ date: monthStart("2011-01"), official: 1600 });
  expect(rows.filter((row) => row.game !== undefined).map((row) => row.game)).toEqual([1650]);
  expect(byTestId("result-counts")?.textContent).toBe("0:0:1");
});

test("without a FIDE link the tab plots every game's rating as before", async () => {
  await renderPlayer(info, null);

  expect(byTestId("official-chart")).toBeNull();
  expect(byTestId("kinds")).toBeNull();
  expect(
    JSON.parse(byTestId("game-chart")!.textContent!).map(
      (row: { player_elo: number }) => row.player_elo,
    ),
  ).toEqual([1700, 1720, 1650]);
  expect(byTestId("result-counts")?.textContent).toBe("1:1:1");
});

test("a database player without a FIDE link sees the games' ratings one kind at a time", async () => {
  mocks.linkedId = undefined;
  const onChoosePlayer = vi.fn();
  await renderPlayer(info, { onChoosePlayer });

  expect(mocks.calls.at(-1)).toEqual({ system: fideRatingSystem, playerName: "Pressler, Paul" });
  expect(byTestId("official-chart")).toBeNull();
  expect(kindIds()).toEqual(["standard", "blitz"]);
  expect(gameElos()).toEqual([1700, 1720]);
  expect(byTestId("result-counts")?.textContent).toBe("1:1:0");

  await act(async () =>
    container.querySelector<HTMLButtonElement>("[data-choose-official-player]")!.click(),
  );
  expect(onChoosePlayer).toHaveBeenCalledOnce();

  await chooseKind("blitz");
  expect(gameElos()).toEqual([1650]);
  expect(byTestId("result-counts")?.textContent).toBe("0:0:1");
});

const day = (date: string, elo: number, rest: Partial<DailyStatsData> = {}): DailyStatsData => ({
  date,
  time_control: "",
  won: 1,
  drawn: 0,
  lost: 0,
  max_player_elo: elo,
  event_classes: [],
  online: false,
  ...rest,
});
const playerWith = (daily: DailyStatsData[]): PlayerGameInfo => ({
  fide_id: null,
  site_stats_data: [
    { site: "Lichess", player: "Pressler, Paul", colors: [], latest: [], openings: [], daily },
  ],
});

test("the ID the games name draws the FIDE history without a link, and offers no choice", async () => {
  mocks.linkedId = undefined;
  await renderPlayer(info, { gamesId: "1503014", onChoosePlayer: vi.fn() });

  expect(mocks.historyIds.at(-1)).toBe("1503014");
  expect(byTestId("official-chart")).not.toBeNull();
  expect(container.querySelector("[data-choose-official-player]")).toBeNull();
});

test("a played kind FIDE publishes no history for shows the games' ratings", async () => {
  await renderPlayer(
    playerWith([day("2012.05.05", 1720), day("2012.06.01", 1690, { event_classes: ["rapid"] })]),
  );

  expect(kindIds()).toEqual(["standard", "rapid", "blitz"]);
  expect(byTestId("official-chart")).not.toBeNull();
  await chooseKind("rapid");
  expect(byTestId("official-chart")).toBeNull();
  expect(gameElos()).toEqual([1690]);
});

test("a link comes before the ID the games name", async () => {
  await renderPlayer(info, { gamesId: "1503014" });
  expect(mocks.historyIds.at(-1)).toBe("123");
});

test("online games leave the curve and its results and show results only", async () => {
  mocks.linkedId = undefined;
  await renderPlayer(
    playerWith([
      day("2020.10.05", 2863),
      day("2020.11.20", 3350, { time_control: "60+1", online: true }),
      day("2020.11.21", 3300, { online: true, won: 0, lost: 2 }),
    ]),
  );
  expect(kindIds()).toEqual(["standard", "online"]);
  expect(gameElos()).toEqual([2863]);
  expect(byTestId("result-counts")?.textContent).toBe("1:0:0");

  await chooseKind("online");
  expect(byTestId("game-chart")).toBeNull();
  expect(container.querySelector("[data-online-ratings-note]")).not.toBeNull();
  expect(byTestId("result-counts")?.textContent).toBe("1:0:2");
});

test("the event's name places a game without a time control", async () => {
  mocks.linkedId = undefined;
  await renderPlayer(
    playerWith([
      day("2021.12.29", 2892, { event_classes: ["blitz"] }),
      day("2022.05.01", 2850, { event_classes: ["blitz", "rapid"] }),
      day("2022.06.01", 2864),
    ]),
  );
  expect(kindIds()).toEqual(["standard", "rapid", "blitz"]);
  expect(gameElos()).toEqual([2864]);
  await chooseKind("rapid");
  expect(gameElos()).toEqual([2850]);
  await chooseKind("blitz");
  expect(gameElos()).toEqual([2892, 2850]);
});

test("a player with online games alone keeps them all on one curve", async () => {
  mocks.linkedId = undefined;
  await renderPlayer(
    playerWith([
      day("2020.11.20", 2100, { time_control: "60+1", online: true }),
      day("2020.11.21", 2110, { time_control: "600+0", online: true }),
    ]),
    { onChoosePlayer: vi.fn() },
  );
  expect(byTestId("kinds")).toBeNull();
  expect(container.querySelector("[data-choose-official-player]")).toBeNull();
  expect(gameElos()).toEqual([2100, 2110]);
});

test("All time starts at the first game when it comes before the first FIDE list", async () => {
  mocks.lookup = {
    data: { standard: [{ month: "2012-04", rating: 1710 }], rapid: [], blitz: [] },
    isLoading: false,
    mutate: vi.fn(),
  };
  await renderPlayer(info);

  const firstGame = new Date(2012, 2, 10).getTime();
  expect(byTestId("rating-dates")!.textContent!.split("|")[0]).toBe(String(firstGame));
  // No list was published yet at the first game: a dot without a line under it.
  expect(officialRows()[0]).toEqual({ date: firstGame, game: 1700 });
  expect(officialRows()[1]).toEqual({ date: monthStart("2012-04"), official: 1710 });
});

test("a preset is a calendar period: the line spans it with the rating then in effect", async () => {
  await renderPlayer(info);
  await act(async () => {
    container.querySelector<HTMLButtonElement>("[data-testid='thirty-days']")!.click();
  });

  const today = dayjs().startOf("day");
  expect(officialRows()).toEqual([
    { date: today.subtract(30, "day").valueOf(), official: 1710 },
    { date: today.valueOf(), official: 1710 },
  ]);
  expect(byTestId("result-counts")).toBeNull();
});

test("a failed history keeps the games' chart and offers Retry", async () => {
  const mutate = vi.fn();
  mocks.lookup = { error: new Error("offline"), isLoading: false, mutate };
  await renderPlayer(info);

  expect(byTestId("official-chart")).toBeNull();
  expect(byTestId("game-chart")).not.toBeNull();
  expect(container.textContent).toContain("Databases.FIDE.HistoryError");
  await act(async () => {
    container.querySelector<HTMLButtonElement>("[data-testid='retry']")!.click();
  });
  expect(mutate).toHaveBeenCalledTimes(1);
});

test("while the history loads the games' chart stays and a loading line shows", async () => {
  mocks.lookup = { isLoading: true, mutate: vi.fn() };
  await renderPlayer(info);

  expect(container.querySelector("[data-official-ratings-loading]")).not.toBeNull();
  expect(byTestId("game-chart")).not.toBeNull();
});

test("a narrowed slider clips the FIDE line, the dots and the counts to the window", async () => {
  await renderPlayer(info);
  const from = monthStart("2012-04");
  const to = new Date(2012, 4, 5).getTime();
  const narrow = container.querySelector<HTMLButtonElement>("[data-testid='narrow']")!;
  narrow.dataset.from = String(from);
  narrow.dataset.to = String(to);
  await act(async () => narrow.click());

  // The March game and the earlier lists are outside the window.
  expect(officialRows()).toEqual([
    { date: from, official: 1710 },
    { date: to, official: 1710, game: 1720 },
  ]);
  expect(byTestId("result-counts")?.textContent).toBe("0:1:0");
});

// The Personal card on Home: online games, another scale, so FIDE is a Website choice of its own.
const onlineInfo: PlayerGameInfo = {
  fide_id: null,
  site_stats_data: [
    {
      site: "Lichess",
      player: "Felix",
      colors: [],
      latest: [],
      openings: [],
      daily: [
        // 3+2 online: blitz for FIDE, but online games are never filtered by FIDE kind.
        {
          date: "2012.03.10",
          time_control: "180+2",
          won: 1,
          drawn: 0,
          lost: 0,
          max_player_elo: 2100,
          event_classes: [],
          online: true,
        },
      ],
    },
  ],
};

async function renderPersonal() {
  await act(async () => {
    root.render(
      <RatingsPanel
        playerKey="Felix"
        info={onlineInfo}
        officialRatings={{
          system: fideRatingSystem,
          playerName: "Felix",
          placement: "websiteFilter",
        }}
      />,
    );
  });
  await act(async () => {
    container.querySelector<HTMLButtonElement>("[data-website='Lichess']")!.click();
  });
}

test("on the Personal card FIDE is a Website choice, requested only when chosen", async () => {
  await renderPersonal();

  const fide = container.querySelector<HTMLButtonElement>(
    `[data-website='${officialRatingWebsite("fide")}']`,
  );
  expect(fide?.textContent).toBe("FIDE");
  // Lichess shows its own curve, every game counted, and FIDE is not requested.
  expect(mocks.historyRequests).toEqual([]);
  expect(byTestId("official-chart")).toBeNull();
  expect(
    JSON.parse(byTestId("game-chart")!.textContent!).map(
      (row: { player_elo: number }) => row.player_elo,
    ),
  ).toEqual([2100]);
  expect(byTestId("result-counts")?.textContent).toBe("1:0:0");

  await act(async () => fide!.click());

  expect(mocks.historyRequests.at(-1)).toBe(fideRatingSystem);
  const rows = officialRows();
  expect(rows[0]).toEqual({ date: monthStart("2010-01"), official: 1500 });
  // The history alone: no games series, no results, no time control filter.
  expect(rows.every((row) => row.game === undefined)).toBe(true);
  expect(byTestId("line")).toBeNull();
  expect(byTestId("result-counts")).toBeNull();
  expect(byTestId("time-control-selector")).toBeNull();
  expect(container.querySelector("[data-official-ratings-only]")?.textContent).toBe(
    "Home.Personal.Ratings.OfficialOnly",
  );
  expect(container.querySelectorAll("[data-kind]")).toHaveLength(2);
});

test("without a FIDE link the Personal card offers no FIDE choice", async () => {
  mocks.linkedId = undefined;
  await renderPersonal();

  expect(container.querySelector(`[data-website='${officialRatingWebsite("fide")}']`)).toBeNull();
  expect(byTestId("time-control-selector")).not.toBeNull();
  expect(mocks.historyRequests).toEqual([]);
});

test("on the Personal card a FIDE history still loading or failed shows its state instead", async () => {
  mocks.lookup = { isLoading: true, mutate: vi.fn() };
  await renderPersonal();
  const fide = `[data-website='${officialRatingWebsite("fide")}']`;
  await act(async () => container.querySelector<HTMLButtonElement>(fide)!.click());

  expect(container.querySelector("[data-official-ratings-loading]")).not.toBeNull();
  expect(byTestId("official-chart")).toBeNull();

  const mutate = vi.fn();
  mocks.lookup = { error: new Error("offline"), isLoading: false, mutate };
  await renderPersonal();
  await act(async () => container.querySelector<HTMLButtonElement>(fide)!.click());
  expect(container.querySelector("[data-official-ratings-error]")).not.toBeNull();
  await act(async () =>
    container.querySelector<HTMLButtonElement>("[data-testid='retry']")!.click(),
  );
  expect(mutate).toHaveBeenCalledTimes(1);
});
