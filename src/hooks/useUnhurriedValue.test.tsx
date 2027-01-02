import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { trackPieceMovement } from "@/chessground/pieceMovement";
import { useUnhurriedValue } from "./useUnhurriedValue";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const INTERVAL_MS = 1_000;
/** One frame at 60 Hz. */
const FRAME_MS = 1000 / 60;
/** A frame and the task behind it, after which a change that need not wait arrives. */
const ARRIVAL_MS = 2 * FRAME_MS + 1;
let root: Root;
let seen: number[];

function Reader({ value, scope }: { value: number; scope: string }) {
  const shown = useUnhurriedValue(value, scope, INTERVAL_MS);
  if (seen.at(-1) !== shown) seen.push(shown);
  return null;
}
const show = (value: number, scope = "game") =>
  act(async () => root.render(<Reader value={value} scope={scope} />));
const pass = (ms: number) => act(async () => vi.advanceTimersByTime(ms));

beforeEach(async () => {
  vi.useFakeTimers();
  seen = [];
  root = createRoot(document.createElement("div"));
  await show(0);
  await pass(INTERVAL_MS);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
});

test("the first change arrives at once, later ones once per interval with the newest value", async () => {
  await show(1);
  await pass(ARRIVAL_MS);
  expect(seen).toEqual([0, 1]);
  for (const value of [2, 3, 4]) {
    await show(value);
    await pass(200);
  }
  expect(seen).toEqual([0, 1]);
  await pass(INTERVAL_MS);
  expect(seen).toEqual([0, 1, 4]);
});

test("the pace holds from the first value on", async () => {
  await act(async () => root.render(<Reader key="fresh" value={7} scope="game" />));
  await act(async () => root.render(<Reader key="fresh" value={8} scope="game" />));
  await pass(INTERVAL_MS - 1);
  expect(seen.at(-1)).toBe(7);
  await pass(1 + ARRIVAL_MS);
  expect(seen.at(-1)).toBe(8);
});

test("changes without a pause still arrive every interval", async () => {
  for (let value = 1; value <= 20; value++) {
    await show(value);
    await pass(200);
  }
  expect(seen.length).toBeGreaterThanOrEqual(4);
  expect(seen.length).toBeLessThanOrEqual(6);
});

test("no change arrives while a piece is moving", async () => {
  const board = { state: { animation: { current: {} as never } } };
  const untrack = trackPieceMovement(board);
  await show(1);
  await pass(300);
  expect(seen).toEqual([0]);
  untrack();
  await pass(ARRIVAL_MS);
  expect(seen).toEqual([0, 1]);
});

test("a value that changes together with an arrival still arrives", async () => {
  await show(1);
  // The next value is rendered in the same batch in which the first one arrives.
  await act(async () => {
    vi.advanceTimersByTime(ARRIVAL_MS);
    root.render(<Reader value={2} scope="game" />);
  });
  expect(seen).toEqual([0, 1]);
  await pass(INTERVAL_MS + ARRIVAL_MS);
  expect(seen).toEqual([0, 1, 2]);
});

test("another scope shows its own value at once, never the old one", async () => {
  await show(1);
  await pass(ARRIVAL_MS);
  await show(2, "other game");
  expect(seen).toEqual([0, 1, 2]);
});

test.each([
  ["the same value", 1],
  ["another value", 2],
])("after a scope that brought %s the pace holds again", async (_what, first) => {
  const board = { state: { animation: { current: undefined as never } } };
  const untrack = trackPieceMovement(board);
  await show(1);
  await pass(500);
  await show(first, "other game");
  const before = [...seen];
  await show(5, "other game");
  await pass(INTERVAL_MS - 1);
  expect(seen).toEqual(before);
  board.state.animation.current = {} as never;
  await pass(200);
  expect(seen).toEqual(before);
  board.state.animation.current = undefined as never;
  await pass(ARRIVAL_MS);
  expect(seen).toEqual([...before, 5]);
  untrack();
});

test.each(["unmounts", "gets its old value back"])(
  "a reader that %s while a piece is moving leaves nothing waiting",
  async (end) => {
    const untrack = trackPieceMovement({ state: { animation: { current: {} as never } } });
    await show(1);
    await pass(100);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    if (end === "unmounts") await act(async () => root.unmount());
    else await show(0);
    expect(vi.getTimerCount()).toBe(0);
    untrack();
    await pass(2 * INTERVAL_MS);
    expect(seen).toEqual([0]);
  },
);
