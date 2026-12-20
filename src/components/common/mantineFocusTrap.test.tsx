import { FocusTrap } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

// Covers the `useFocusTrap` part of patches/@mantine__hooks@8.3.14.patch.

let host: HTMLDivElement;
let outside: HTMLButtonElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement("div");
  outside = document.createElement("button");
  document.body.append(host, outside);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  outside.remove();
  vi.useRealTimers();
});

const render = (active: boolean) =>
  act(() =>
    root.render(
      <FocusTrap active={active}>
        <div>
          <button type="button">inside</button>
        </div>
      </FocusTrap>,
    ),
  );

test("an active trap focuses its content", () => {
  render(true);
  act(() => vi.runAllTimers());
  expect(document.activeElement).toBe(host.querySelector("button"));
});

test("a trap that ends before it has focused leaves focus alone", () => {
  render(true);
  render(false);
  outside.focus();
  act(() => vi.runAllTimers());
  expect(document.activeElement).toBe(outside);
});

test("a trap that starts again focuses its content", () => {
  render(true);
  render(false);
  outside.focus();
  render(true);
  act(() => vi.runAllTimers());
  expect(document.activeElement).toBe(host.querySelector("button"));
});
