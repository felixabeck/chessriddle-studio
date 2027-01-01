import { MantineProvider } from "@mantine/core";
import { createInstance } from "i18next";
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, expect, test, vi } from "vitest";
import type { PlayerGameInfo } from "@/bindings";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { stubScrollIntoView } from "@/tests/scrollIntoView";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import enUS from "@/translation/en-US.json";
import OverviewPanelView from "./OverviewPanel";
import { type OverviewFiltersProps, useOverviewFilters } from "./statisticsFilters";

// The panel with its filters held outside it, as the card does.
const OverviewPanel = (
  props: Omit<ComponentProps<typeof OverviewPanelView>, keyof OverviewFiltersProps>,
) => <OverviewPanelView {...props} {...useOverviewFilters()} />;

const lastGames = vi.hoisted(() => ({ timeControls: undefined as unknown }));
vi.mock("./LastGamesList", () => ({
  default: ({ timeControls }: { timeControls: unknown }) => {
    lastGames.timeControls = timeControls;
    return null;
  },
}));
vi.mock("./WebsiteAccountSelector", () => ({ default: () => null }));
vi.mock("recharts", () => ({
  Bar: () => null,
  BarChart: () => null,
  CartesianGrid: () => null,
  ResponsiveContainer: () => null,
  Tooltip: () => null,
  XAxis: () => null,
  YAxis: () => null,
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();

let root: Root | undefined;
let container: HTMLDivElement | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
});

test("Overview headline real ResultsChart hover labels are Wins and Losses in en-US", async () => {
  const i18n = createInstance();
  await i18n.init({ lng: "en-US", resources: { "en-US": enUS }, keySeparator: false });
  const info: PlayerGameInfo = {
    fide_id: null,
    site_stats_data: [
      {
        site: "Lichess",
        player: "Magnus",
        daily: [],
        openings: [],
        latest: [],
        colors: [
          {
            time_control: "600+0",
            is_player_white: true,
            won: 2,
            drawn: 1,
            lost: 3,
            rated_won: 0,
            rated_drawn: 0,
            rated_lost: 0,
            opponent_elo_sum: 0,
            event_classes: [],
            online: false,
          },
        ],
      },
    ],
  };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      <I18nextProvider i18n={i18n}>
        <MantineProvider>
          <OverviewPanel playerKey="Magnus" info={info} isDatabase />
        </MantineProvider>
      </I18nextProvider>,
    ),
  );

  const sections = container.querySelectorAll(
    "[data-testid='overview-headline'] .mantine-Progress-section",
  );
  expect(sections).toHaveLength(3);
  expect(Array.from(sections, (section) => section.getAttribute("aria-label"))).toEqual([
    "2 Wins",
    "1 Draw",
    "3 Losses",
  ]);
  for (const [index, label] of [
    [0, "2 Wins"],
    [2, "3 Losses"],
  ] as const) {
    await act(async () => {
      sections[index].dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      sections[index].dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
    });
    await vi.waitFor(() => {
      const labels = Array.from(
        document.querySelectorAll('[role="tooltip"]'),
        (node) => node.textContent,
      );
      expect(labels).toContain(label);
      expect(labels.join(" ")).not.toMatch(/White won|Black won/i);
    });
    await act(async () => {
      sections[index].dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
      sections[index].dispatchEvent(new MouseEvent("mouseleave", { bubbles: true }));
    });
  }
});

test("the time control filter combines classical and rapid for the figures and the last games", async () => {
  const restoreScrollIntoView = stubScrollIntoView();
  const i18n = createInstance();
  await i18n.init({ lng: "en-US", resources: { "en-US": enUS }, keySeparator: false });
  const color = (time_control: string, won: number) => ({
    time_control,
    is_player_white: true,
    won,
    drawn: 0,
    lost: 0,
    rated_won: 0,
    rated_drawn: 0,
    rated_lost: 0,
    opponent_elo_sum: 0,
    event_classes: [],
    online: false,
  });
  const info: PlayerGameInfo = {
    fide_id: null,
    site_stats_data: [
      {
        site: "Berlin GER",
        player: "Pressler, Paul",
        daily: [],
        openings: [],
        latest: [],
        colors: [color("90+30", 1), color("15+10", 2), color("3+2", 4), color("", 8)],
      },
    ],
  };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      <I18nextProvider i18n={i18n}>
        <MantineProvider>
          <OverviewPanel
            playerKey=""
            info={info}
            isDatabase
            databasePlayer={{ player: { id: 7 }, file: { id: { id: "mega" }, kind: "database" } }}
          />
        </MantineProvider>
      </I18nextProvider>,
    ),
  );
  const headline = () =>
    container!.querySelector("[data-testid='overview-headline']")!.firstElementChild!.textContent;
  const trigger = container.querySelector<HTMLInputElement>("input[readonly]")!;
  const option = (label: string) =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (element) => element.textContent === label,
    )!;
  const tick = (label: string) => act(async () => option(label).click());

  expect(trigger.value).toBe("Any");
  expect(headline()).toBe("15 Games");
  expect(lastGames.timeControls).toBeUndefined();

  await act(async () => trigger.click());
  await tick("Rapid");
  await tick("Classical");
  expect(trigger.value).toBe("Rapid, Classical");
  expect(headline()).toBe("3 Games");
  expect(lastGames.timeControls).toEqual({ lichess: [], chessCom: [], other: ["15+10", "90+30"] });

  // The games without a stated time control are their own category.
  await tick("Not stated");
  expect(headline()).toBe("11 Games");

  await tick("Any");
  expect(trigger.value).toBe("Any");
  expect(headline()).toBe("15 Games");
  restoreScrollIntoView();
});

/** One tournament game and one later online game, rated on another scale. */
function mixedInfo(): PlayerGameInfo {
  const games = [
    { online: false, time_control: "5400+30", date: "2024.05.01", elo: 2700, opponent: 2600 },
    { online: true, time_control: "180+2", date: "2024.06.01", elo: 3150, opponent: 3000 },
  ];
  return {
    fide_id: null,
    site_stats_data: [
      {
        site: "Berlin GER",
        player: "Pressler, Paul",
        openings: [],
        daily: games.map(({ online, time_control, date, elo }) => ({
          date,
          time_control,
          won: 1,
          drawn: 0,
          lost: 0,
          max_player_elo: elo,
          event_classes: [],
          online,
        })),
        colors: games.map(({ online, time_control, opponent }) => ({
          time_control,
          is_player_white: true,
          won: 1,
          drawn: 0,
          lost: 0,
          rated_won: 1,
          rated_drawn: 0,
          rated_lost: 0,
          opponent_elo_sum: opponent,
          event_classes: [],
          online,
        })),
        latest: games.map(({ online, time_control, date, elo }, index) => ({
          time_control,
          date,
          time: null,
          game_id: index + 1,
          player_elo: elo,
          event_classes: [],
          online,
        })),
      },
    ],
  };
}

async function renderOverview(props: Partial<ComponentProps<typeof OverviewPanel>>) {
  const i18n = createInstance();
  await i18n.init({ lng: "en-US", resources: { "en-US": enUS }, keySeparator: false });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      <I18nextProvider i18n={i18n}>
        <MantineProvider>
          <OverviewPanel playerKey="" info={mixedInfo()} {...props} />
        </MantineProvider>
      </I18nextProvider>,
    ),
  );
  return (testId: string) => container!.querySelector(`[data-testid='${testId}']`)?.textContent;
}

test("a tournament database player's online games count, but in no rating figure", async () => {
  const restoreScrollIntoView = stubScrollIntoView();
  const text = await renderOverview({ isDatabase: true });
  expect(text("overview-headline")).toContain("2 Games");
  expect(text("overview-ratings")).toBe("Peak: 2700Latest: 2700");
  expect(text("overview-opponents")).toContain("2600");
  expect(text("overview-opponents")).not.toMatch(/2800|3000/);

  // Showing the online games alone does not bring their ratings back.
  await act(async () => container!.querySelector<HTMLInputElement>("input[readonly]")!.click());
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((element) => element.textContent === "Blitz")!
      .click(),
  );
  expect(text("overview-headline")).toContain("1 Games");
  expect(text("overview-ratings")).toBeUndefined();
  expect(text("overview-opponents")).toBeUndefined();
  restoreScrollIntoView();
});

test("a database player with online games alone keeps every rating figure", async () => {
  const info = mixedInfo();
  const [site] = info.site_stats_data;
  for (const key of ["daily", "colors", "latest"] as const) {
    Object.assign(site, { [key]: site[key].filter((row) => row.online) });
  }
  const text = await renderOverview({ isDatabase: true, info });
  expect(text("overview-ratings")).toBe("Peak: 3150Latest: 3150");
  expect(text("overview-opponents")).toContain("3000");
});

test.each([
  { card: "the user's own card", props: {} },
  {
    card: "a linked opponent's online games",
    props: { isDatabase: true, onlineSites: ["lichess" as const] },
  },
])("$card keeps the ratings of online games", async ({ props }) => {
  // Seen as the only site, so that its Website filter value matches the statistics' group.
  const info = mixedInfo();
  info.site_stats_data[0].site = "Lichess";
  const text = await renderOverview({ ...props, info });
  expect(text("overview-ratings")).toContain("Lichess · BlitzPeak: 3150Latest: 3150");
});

test("the own card names each website and time control until a filter leaves one", async () => {
  const restoreScrollIntoView = stubScrollIntoView();
  const info = mixedInfo();
  info.site_stats_data[0].site = "Lichess";
  const text = await renderOverview({ info });
  expect(
    [...container!.querySelector("[data-testid='overview-ratings']")!.children].map(
      (line) => line.textContent,
    ),
  ).toEqual(["Lichess · BlitzPeak: 3150Latest: 3150", "Lichess · ClassicalPeak: 2700Latest: 2700"]);
  expect(text("overview-opponents")).toBeUndefined();

  await act(async () => container!.querySelector<HTMLInputElement>("input[readonly]")!.click());
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((element) => element.textContent === "Blitz")!
      .click(),
  );
  expect(text("overview-ratings")).toBe("Peak: 3150Latest: 3150");
  expect(text("overview-opponents")).toContain("3000");
  restoreScrollIntoView();
});

test("a tournament player's standard and blitz ratings have a line each and no average", async () => {
  const info = mixedInfo();
  const [site] = info.site_stats_data;
  for (const rows of [site.daily, site.colors, site.latest]) {
    for (const row of rows) row.online = false;
  }
  const text = await renderOverview({ isDatabase: true, info });
  expect(
    [...container!.querySelector("[data-testid='overview-ratings']")!.children].map(
      (line) => line.textContent,
    ),
  ).toEqual(["StandardPeak: 2700Latest: 2700", "BlitzPeak: 3150Latest: 3150"]);
  expect(text("overview-opponents")).toBeUndefined();
});
