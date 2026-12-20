import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { dragRangeSlider, rangeSliderThumbs } from "@/tests/rangeSliderDrag";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { timezoneStubTakesEffect } from "@/tests/timezone";
import TimeRangeSlider, { type Period } from "./TimeRangeSlider";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

installMatchMediaStub();
installResizeObserverStub();
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const date = (year: number, month: number, day: number) => new Date(year, month - 1, day).getTime();
const formatDate = (value: number) => {
  const day = new Date(value);
  return `${day.getFullYear()}-${day.getMonth() + 1}-${day.getDate()}`;
};

const canStubTimezone = timezoneStubTakesEffect();

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function renderSlider(timeline: Period, period: Period = timeline) {
  const onPeriodChange = vi.fn<(period: Period) => void>();
  await act(async () => {
    root.render(
      <MantineProvider env="test">
        <TimeRangeSlider
          timeline={timeline}
          period={period}
          onPeriodChange={onPeriodChange}
          formatDate={formatDate}
        />
      </MantineProvider>,
    );
  });
  return onPeriodChange;
}
const slider = () => host.querySelector<HTMLElement>(".mantine-RangeSlider-root")!;
const thumbs = () => Array.from(rangeSliderThumbs(host));
const press = (thumb: HTMLElement, key: string) =>
  act(async () => {
    thumb.focus();
    thumb.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });

test.runIf(canStubTimezone).each([
  // One side of each clock change is a day of 23 or 25 hours.
  { name: "winter to summer", start: [2024, 1, 1], end: [2024, 7, 1], days: 182 },
  { name: "summer to winter", start: [2024, 7, 1], end: [2025, 1, 1], days: 184 },
])("whole days from $name in Berlin", async ({ start, end, days }) => {
  vi.stubEnv("TZ", "Europe/Berlin");
  try {
    const timeline = {
      start: date(start[0], start[1], start[2]),
      end: date(end[0], end[1], end[2]),
    };
    expect((timeline.end - timeline.start) % (24 * 60 * 60 * 1000)).not.toBe(0);
    const onPeriodChange = await renderSlider(timeline);
    expect(thumbs()[1].getAttribute("aria-valuenow")).toBe(String(days));

    // Moving one handle leaves the other on its very day, so the full width is found again.
    await press(thumbs()[0], "ArrowRight");
    expect(onPeriodChange).toHaveBeenLastCalledWith({
      start: date(start[0], start[1], start[2] + 1),
      end: timeline.end,
    });
  } finally {
    vi.unstubAllEnvs();
  }
});

test("the track is even in time: half of it is half of the days", async () => {
  const timeline = { start: date(2020, 1, 1), end: date(2025, 6, 23) };
  const onPeriodChange = await renderSlider(timeline);

  await dragRangeSlider(slider(), { from: 0, to: 150 });

  expect(onPeriodChange).toHaveBeenLastCalledWith({
    start: date(2022, 9, 27),
    end: timeline.end,
  });
});

test("the handles lie at the period's days, with its dates below", async () => {
  const timeline = { start: date(2020, 1, 1), end: date(2020, 1, 11) };
  await renderSlider(timeline, { start: date(2020, 1, 3), end: date(2020, 1, 9) });

  expect(thumbs().map((thumb) => thumb.getAttribute("aria-valuenow"))).toEqual(["2", "8"]);
  expect(thumbs().map((thumb) => thumb.getAttribute("aria-label"))).toEqual([
    "Common.StartDate",
    "Common.EndDate",
  ]);
  const dates = host.querySelector("[data-period-dates]")!;
  expect(Array.from(dates.children).map((child) => child.textContent)).toEqual([
    "2020-1-3",
    "2020-1-9",
  ]);
});

test("a handle dragged to the end of a long timeline reaches its last day exactly", async () => {
  const timeline = { start: date(2006, 8, 26), end: date(2026, 12, 20) };
  const start = date(2010, 1, 1);
  const onPeriodChange = await renderSlider(timeline, { start, end: date(2015, 1, 1) });

  await dragRangeSlider(slider(), { from: 290, to: 300 });

  expect(onPeriodChange).toHaveBeenLastCalledWith({ start, end: timeline.end });
});

test("an arrow key moves a day on a short timeline and about a month on 20 years", async () => {
  const short = { start: date(2024, 1, 1), end: date(2024, 3, 1) };
  const onShortChange = await renderSlider(short);
  await press(thumbs()[0], "ArrowRight");
  expect(onShortChange).toHaveBeenLastCalledWith({ start: date(2024, 1, 2), end: short.end });

  const long = { start: date(2006, 1, 1), end: date(2026, 1, 1) };
  const onLongChange = await renderSlider(long);
  await press(thumbs()[0], "ArrowRight");
  expect(onLongChange).toHaveBeenLastCalledWith({ start: date(2006, 1, 31), end: long.end });
});
