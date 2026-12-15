import { expect, test } from "vitest";
import { polylinePoints } from "./MoveTrend";

const coordinates = (points: string) =>
  points.split(" ").map((point) => point.split(",").map(Number) as [number, number]);

test("a rising share draws a rising line across the whole width", () => {
  const line = coordinates(
    polylinePoints([
      { year: 2020, share: 0.2 },
      { year: 2022, share: 0.6 },
      { year: 2024, share: 0.8 },
    ]),
  );
  expect(line.map(([x]) => x)).toEqual([1, 9, 17]);
  // SVG y grows downwards: a larger share sits higher.
  expect(line[0][1]).toBe(11);
  expect(line[2][1]).toBe(1);
  expect(line[1][1]).toBeGreaterThan(line[2][1]);
  expect(line[1][1]).toBeLessThan(line[0][1]);
});

test("a flat or nearly flat share stays a flat line in the middle", () => {
  const flat = coordinates(
    polylinePoints([
      { year: 2020, share: 0.5 },
      { year: 2021, share: 0.5 },
      { year: 2022, share: 0.5 },
    ]),
  );
  expect(flat.every(([, y]) => y === 6)).toBe(true);
  const wobble = coordinates(
    polylinePoints([
      { year: 2020, share: 0.3 },
      { year: 2021, share: 0.32 },
    ]),
  );
  // Two points two percentage points apart span a fifth of the height, not all of it.
  expect(Math.abs(wobble[0][1] - wobble[1][1])).toBeCloseTo(2, 5);
});
