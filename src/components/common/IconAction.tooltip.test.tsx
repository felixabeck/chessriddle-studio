import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";

vi.mock("@/platform/tauri", () => ({ tauri: { openExternalUrl: vi.fn() } }));

import ExplainedAction from "@/components/library/ExplainedAction";
import { IconAction } from "./IconAction";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  installMatchMediaStub();
  installResizeObserverStub();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const actions = {
  IconAction: (unavailable: boolean) => (
    <IconAction label="Put in focus" pending={unavailable}>
      <span aria-hidden>Icon</span>
    </IconAction>
  ),
  ExplainedAction: (unavailable: boolean) => (
    <ExplainedAction explanation="Put in focus" disabled={unavailable}>
      <button disabled={unavailable}>Focus</button>
    </ExplainedAction>
  ),
};

async function renderAction(name: keyof typeof actions, unavailable: boolean) {
  await act(async () =>
    root.render(<MantineProvider env="test">{actions[name](unavailable)}</MantineProvider>),
  );
}

const tooltip = () => document.querySelector('[role="tooltip"]');

async function hover() {
  const button = container.querySelector("button")!;
  await act(async () => {
    button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    button.dispatchEvent(new MouseEvent("mouseenter"));
    button.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
  });
}

test.each(["IconAction", "ExplainedAction"] as const)(
  "the tooltip of an %s closes when it becomes unavailable, or available again, without a leave event",
  async (name) => {
    await renderAction(name, false);
    await hover();
    expect(tooltip()?.textContent).toBe("Put in focus");

    // The unavailable action is another element: a pointer already gone never leaves it.
    await renderAction(name, true);
    expect(tooltip()).toBeNull();
    await renderAction(name, false);
    expect(tooltip()).toBeNull();

    await hover();
    expect(tooltip()?.textContent).toBe("Put in focus");
  },
);
