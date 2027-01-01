import dayjs from "dayjs";
import customParseFormat from "dayjs/plugin/customParseFormat";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { PlayerGameInfo } from "@/bindings";

dayjs.extend(customParseFormat);

const locale = vi.hoisted(() => ({ language: "de-DE" }));
const date = new Date("2024-06-22T12:00:00Z").getTime();

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: locale.language } }),
}));
vi.mock("@mantine/core", () => ({
  Stack: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Text: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("recharts", () => ({
  Area: () => null,
  AreaChart: ({ children }: { children: ReactNode }) => <svg>{children}</svg>,
  CartesianGrid: () => null,
  ResponsiveContainer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  XAxis: ({ tickFormatter }: { tickFormatter: (value: number) => string }) => (
    <text data-testid="rating-tick">{tickFormatter(date)}</text>
  ),
  Tooltip: ({ labelFormatter }: { labelFormatter: (value: number) => string }) => (
    <text data-testid="rating-tooltip">{labelFormatter(date)}</text>
  ),
  YAxis: () => null,
  useChartWidth: () => undefined,
  usePlotArea: () => undefined,
}));
vi.mock("./DateRangeTabs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./DateRangeTabs")>()),
  default: () => null,
}));
vi.mock("./TimeRangeSlider", () => ({ default: () => null }));
vi.mock("./ResultsChart", () => ({ default: () => null }));
vi.mock("./TimeControlSelector", () => ({ default: () => null }));
vi.mock("./WebsiteAccountSelector", () => ({ default: () => null }));

import RatingsPanel from "./RatingsPanel";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const info: PlayerGameInfo = {
  fide_id: null,
  site_stats_data: [
    {
      site: "Lichess",
      player: "Ada",
      daily: [
        {
          date: "2024.06.22",
          time_control: "600+0",
          won: 1,
          drawn: 0,
          lost: 0,
          event_classes: [],
          online: false,
          max_player_elo: 1500,
        },
      ],
      colors: [],
      latest: [],
      openings: [],
    },
  ],
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  locale.language = "de-DE";
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

function expectLocalizedDate(testId: string, language: string, otherLanguage: string) {
  const text = container.querySelector(`[data-testid="${testId}"]`)?.textContent;
  expect(text).toBe(new Date(date).toLocaleDateString(language));
  expect(text).not.toBe(new Date(date).toLocaleDateString(otherLanguage));
}

test("rating ticks and tooltip labels use the interface language", async () => {
  await act(async () => {
    root.render(
      <RatingsPanel playerKey="Ada" info={info} isDatabase chosen={null} onChoose={vi.fn()} />,
    );
  });
  expectLocalizedDate("rating-tick", "de-DE", "en-US");
  expectLocalizedDate("rating-tooltip", "de-DE", "en-US");

  locale.language = "en-US";
  await act(async () => {
    root.render(
      <RatingsPanel playerKey="Ada" info={info} isDatabase chosen={null} onChoose={vi.fn()} />,
    );
  });
  expectLocalizedDate("rating-tick", "en-US", "de-DE");
  expectLocalizedDate("rating-tooltip", "en-US", "de-DE");
});
