import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { dragRangeSlider, rangeSliderThumbs } from "@/tests/rangeSliderDrag";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { ELO_FILTER_MAX } from "@/utils/db";
import { EloRangeSlider } from "./EloRangeSlider";

installMatchMediaStub();
installResizeObserverStub();
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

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

function renderSlider(
  value: [number, number] | null | undefined,
  onCommit: (v: [number, number]) => void,
) {
  return act(async () => {
    root.render(
      <MantineProvider env="test">
        <EloRangeSlider
          value={value}
          onCommit={onCommit}
          thumbFromLabel="Minimum Elo"
          thumbToLabel="Maximum Elo"
        />
      </MantineProvider>,
    );
  });
}

test("updates the dragged thumb live during drag, commits once on release, and clears draft for new parent values", async () => {
  const onCommit = vi.fn<(value: [number, number]) => void>();

  await renderSlider([0, ELO_FILTER_MAX], onCommit);
  expect(rangeSliderThumbs(host)[1].getAttribute("aria-valuenow")).toBe(String(ELO_FILTER_MAX));

  const slider = host.querySelector<HTMLElement>(".mantine-RangeSlider-root")!;
  await dragRangeSlider(
    slider,
    { from: 290, to: 200 },
    {
      beforeRelease: () => {
        expect(rangeSliderThumbs(slider)[1].getAttribute("aria-valuenow")).toBe("2000");
        expect(onCommit).not.toHaveBeenCalled();
      },
    },
  );

  expect(onCommit).toHaveBeenCalledExactlyOnceWith([0, 2000]);

  await renderSlider([1000, 2500], onCommit);
  const [minThumb, maxThumb] = rangeSliderThumbs(slider);
  expect(minThumb.getAttribute("aria-valuenow")).toBe("1000");
  expect(maxThumb.getAttribute("aria-valuenow")).toBe("2500");
});

test.each([
  ["mouse", "mousedown", "mousemove", "mouseup"],
  ["finger", "touchstart", "touchmove", "touchend"],
])(
  "a handle moved and released by %s over the track within one frame keeps that last movement",
  async (_, down, move, up) => {
    const onCommit = vi.fn<(value: [number, number]) => void>();
    await renderSlider([0, ELO_FILTER_MAX], onCommit);
    const track = host.querySelector<HTMLElement>(".mantine-RangeSlider-trackContainer")!;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 300, 20),
    );
    const pointer = (type: string, clientX: number) => {
      const point = { clientX, clientY: 10 };
      if (!type.startsWith("touch")) {
        track.dispatchEvent(new MouseEvent(type, { bubbles: true, ...point }));
        return;
      }
      const event = new TouchEvent(type, { bubbles: true });
      for (const list of ["touches", "changedTouches"]) {
        Object.defineProperty(event, list, { value: [point] });
      }
      track.dispatchEvent(event);
    };

    await act(async () => {
      pointer(down, 290);
      await vi.advanceTimersByTimeAsync(20);
    });
    // No frame passes between the movement and the release.
    await act(async () => {
      pointer(move, 200);
      pointer(up, 200);
      await vi.runAllTimersAsync();
    });
    expect(onCommit).toHaveBeenCalledExactlyOnceWith([0, 2000]);
  },
);

test("defaults thumbs to [0, ELO_FILTER_MAX] when value is null", async () => {
  await renderSlider(null, vi.fn());
  const [minThumb, maxThumb] = rangeSliderThumbs(host);
  expect(minThumb.getAttribute("aria-valuenow")).toBe("0");
  expect(maxThumb.getAttribute("aria-valuenow")).toBe(String(ELO_FILTER_MAX));
});

test("reserves room below and beside the track for the mark labels", async () => {
  await renderSlider([0, ELO_FILTER_MAX], vi.fn());
  const slider = host.querySelector<HTMLElement>(".mantine-RangeSlider-root")!;
  expect(slider.style.marginBottom).toBe("var(--mantine-spacing-xl)");
  expect(slider.style.paddingInline).toBe("var(--mantine-spacing-lg)");
});
