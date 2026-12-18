import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { TOOLTIP_DELAY_MS, TooltipHost } from "./TooltipHost";
import { UnavailableHint } from "./UnavailableHint";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

beforeEach(() => {
  vi.useFakeTimers();
  installMatchMediaStub();
  installResizeObserverStub();
});
afterEach(() => vi.useRealTimers());

/** What the app's tooltip says with the pointer resting on the wrapper. */
async function hint(reason: string | null) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <MantineProvider env="test">
        <TooltipHost />
        <UnavailableHint reason={reason} className="place">
          <button disabled={reason !== null}>Go</button>
        </UnavailableHint>
      </MantineProvider>,
    ),
  );
  const wrapper = host.querySelector(".place")!;
  await act(async () => {
    wrapper.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
  });
  await act(async () => vi.advanceTimersByTime(TOOLTIP_DELAY_MS));
  const shown = document.querySelector('[role="tooltip"]')?.textContent ?? null;
  await act(async () => root.unmount());
  host.remove();
  return shown;
}

test("the wrapper of a disabled action shows its reason, and nothing without one", async () => {
  expect(await hint("Choose a side.")).toBe("Choose a side.");
  expect(await hint(null)).toBeNull();
});
