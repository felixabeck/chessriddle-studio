import { MantineProvider } from "@mantine/core";
import { createInstance } from "i18next";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, expect, test, vi } from "vitest";
import type { PlayerGameInfo } from "@/bindings";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { stubScrollIntoView } from "@/tests/scrollIntoView";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import enUS from "@/translation/en-US.json";
import OverviewPanel from "./OverviewPanel";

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
