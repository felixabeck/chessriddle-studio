import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { SWRConfig } from "swr";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { formatBytes } from "@/utils/format";
import HashSlider from "./HashSlider";

const native = vi.hoisted(() => ({ memorySize: 16384 }));
vi.mock("@/platform/tauri", () => ({
  tauri: {
    memorySize: () => Promise.resolve(native.memorySize),
  },
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  native.memorySize = 16384;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test("exposes the provided ariaLabel on the slider thumb", async () => {
  await act(async () => {
    root.render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <MantineProvider env="test">
          <HashSlider value={16} setValue={() => undefined} ariaLabel="Hash size" />
        </MantineProvider>
      </SWRConfig>,
    );
  });

  expect(host.querySelector('[role="slider"]')?.getAttribute("aria-label")).toBe("Hash size");
});

test("shows the chosen size beside the slider without hovering it", async () => {
  await act(async () => {
    root.render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <MantineProvider env="test">
          <HashSlider value={256} setValue={() => undefined} ariaLabel="Hash size" />
        </MantineProvider>
      </SWRConfig>,
    );
  });

  expect(host.textContent).toContain(formatBytes(256 * 1024 * 1024, "en-US"));
});

test.each([
  { memory: 15867, start: 4096, key: "End", expected: 7933 },
  { memory: 15867, start: 7933, key: "ArrowRight", expected: 7933 },
  { memory: 93936, start: 4096, key: "End", expected: 46968 },
  { memory: 15867, start: 1024, key: "ArrowRight", expected: 2048 },
])(
  "$key from $start MiB with $memory MiB of memory reports $expected",
  async ({ memory, start, key, expected }) => {
    native.memorySize = memory;
    const setValue = vi.fn();
    await act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => new Map() }}>
          <MantineProvider env="test">
            <HashSlider value={start} setValue={setValue} ariaLabel="Hash size" />
          </MantineProvider>
        </SWRConfig>,
      );
    });
    const thumb = host.querySelector('[role="slider"]')!;
    await act(async () => {
      thumb.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
    expect(setValue.mock.calls).toEqual([[expected]]);
    expect(host.textContent).toContain(formatBytes(expected * 1024 * 1024, "en-US"));
  },
);
