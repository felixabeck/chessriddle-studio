import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { trackPositionRead, usePositionReadUnsettled } from "./positionReads";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

async function mount() {
  const seen: boolean[] = [];
  function Probe() {
    seen.push(usePositionReadUnsettled());
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  return { seen, unmount: () => act(() => root.unmount()) };
}

test("a read started before the mount holds until it has settled, whichever way", async () => {
  let reject!: (cause: unknown) => void;
  trackPositionRead(new Promise((_, fail) => (reject = fail)));
  const probe = await mount();
  expect(probe.seen.at(-1)).toBe(true);
  await act(async () => reject(new Error("cancelled")));
  expect(probe.seen.at(-1)).toBe(false);
  probe.unmount();
});

test("a read started after the mount is seen at once, and its settling too", async () => {
  const probe = await mount();
  expect(probe.seen.at(-1)).toBe(false);
  let resolve!: () => void;
  await act(async () => {
    trackPositionRead(new Promise<void>((done) => (resolve = done)));
  });
  expect(probe.seen.at(-1)).toBe(true);
  await act(async () => resolve());
  expect(probe.seen.at(-1)).toBe(false);
  probe.unmount();
});

test("only the newest read counts: an older one settling leaves a newer one held", async () => {
  let first!: () => void;
  let second!: () => void;
  trackPositionRead(new Promise<void>((done) => (first = done)));
  trackPositionRead(new Promise<void>((done) => (second = done)));
  const probe = await mount();
  await act(async () => first());
  expect(probe.seen.at(-1)).toBe(true);
  await act(async () => second());
  expect(probe.seen.at(-1)).toBe(false);
  probe.unmount();
});
