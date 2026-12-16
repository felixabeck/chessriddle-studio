import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { CoachPinnedRow } from "./CoachPinnedRow";

// jsdom lays nothing out: the test gives the rows their height, and the observer is fired by hand.
const observers = new Set<{ callback: () => void; targets: Element[] }>();
const originalResizeObserver = globalThis.ResizeObserver;

let container: HTMLDivElement;
let root: Root;
let position: "sticky" | "static";

function Page({ tabs = true }: { tabs?: boolean }) {
  return (
    <div data-coach-scroller data-testid="scroller">
      <CoachPinnedRow row="header" className="extra" data-testid="header">
        Header
      </CoachPinnedRow>
      {tabs && <CoachPinnedRow row="tabs">Tabs</CoachPinnedRow>}
    </div>
  );
}

const render = (props: { tabs?: boolean } = {}) => act(() => root.render(<Page {...props} />));
const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
const pinnedHeight = (row: string) =>
  byTestId("scroller").style.getPropertyValue(`--coach-pinned-${row}`);

beforeEach(() => {
  position = "sticky";
  globalThis.ResizeObserver = class {
    private readonly entry: { callback: () => void; targets: Element[] };
    constructor(callback: ResizeObserverCallback) {
      this.entry = {
        callback: () => callback([], this as unknown as ResizeObserver),
        targets: [],
      };
      observers.add(this.entry);
    }
    observe(target: Element) {
      this.entry.targets.push(target);
    }
    unobserve() {}
    disconnect() {
      observers.delete(this.entry);
    }
  } as unknown as typeof ResizeObserver;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ height: 60 } as DOMRect);
  const realComputedStyle = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) =>
    element.hasAttribute("data-coach-pinned")
      ? ({ position } as CSSStyleDeclaration)
      : realComputedStyle(element, pseudo),
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  observers.clear();
  globalThis.ResizeObserver = originalResizeObserver;
  vi.restoreAllMocks();
});

describe("CoachPinnedRow", () => {
  test("publishes the height a pinned row covers, and none for one that is not pinned", () => {
    render();
    expect(pinnedHeight("header")).toBe("60px");
    expect(pinnedHeight("tabs")).toBe("60px");
    expect(byTestId("header").className).toMatch(/ extra$/);

    // A low window unpins the rows without resizing them, so the scroller is observed as well.
    position = "static";
    const scroller = byTestId("scroller");
    act(() => {
      for (const { callback, targets } of observers) if (targets.includes(scroller)) callback();
    });
    expect(pinnedHeight("header")).toBe("0px");
    expect(pinnedHeight("tabs")).toBe("0px");
  });

  test("takes its height back and stops observing when the row goes away", () => {
    render();
    expect(observers.size).toBe(2);
    render({ tabs: false });
    expect(pinnedHeight("tabs")).toBe("");
    expect(pinnedHeight("header")).toBe("60px");
    expect(observers.size).toBe(1);
  });
});
