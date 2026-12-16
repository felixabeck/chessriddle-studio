import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { TOOLTIP_DELAY_MS, TooltipHost } from "./TooltipHost";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let page: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.useFakeTimers();
  installMatchMediaStub();
  installResizeObserverStub();
  page = document.createElement("div");
  page.innerHTML = `
    <div data-tooltip="Outer"><button data-tooltip="First"><b>a</b></button><i>b</i></div>
    <button data-tooltip="Second">c</button>
    <button data-tooltip="">d</button>`;
  host = document.createElement("div");
  document.body.append(page, host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <MantineProvider env="test">
        <TooltipHost />
      </MantineProvider>,
    ),
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  page.remove();
  vi.useRealTimers();
});

const shown = () => document.querySelector('[role="tooltip"]')?.textContent ?? null;
const find = (selector: string) => page.querySelector(selector)!;
const wait = (ms = TOOLTIP_DELAY_MS) => act(async () => vi.advanceTimersByTime(ms));
const over = (target: Element, init: PointerEventInit = {}) =>
  act(async () => {
    target.dispatchEvent(
      new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse", ...init }),
    );
  });

test("shows the nearest hint after the pointer has rested on it", async () => {
  await over(find("b"));
  await wait(TOOLTIP_DELAY_MS - 1);
  expect(shown()).toBeNull();
  await wait(1);
  expect(shown()).toBe("First");

  await over(find("i"));
  expect(shown()).toBeNull();
  await wait();
  expect(shown()).toBe("Outer");
});

test("a pointer passing over on its way shows only the last hint", async () => {
  await over(find("b"));
  await wait(TOOLTIP_DELAY_MS - 1);
  await over(find('[data-tooltip="Second"]'));
  await wait(TOOLTIP_DELAY_MS - 1);
  expect(shown()).toBeNull();
  await wait(1);
  expect(shown()).toBe("Second");
});

test.each([
  ["touch", { pointerType: "touch" }],
  ["a drag", { buttons: 1 }],
])("%s shows nothing", async (_name, init) => {
  await over(find("b"), init);
  await wait();
  expect(shown()).toBeNull();
});

test("an empty hint shows nothing", async () => {
  await over(find('[data-tooltip=""]'));
  await wait();
  expect(shown()).toBeNull();
});

test.each([
  ["pointerdown", () => new PointerEvent("pointerdown", { bubbles: true })],
  ["keydown", () => new KeyboardEvent("keydown", { bubbles: true, key: "Escape" })],
])("%s closes it until the pointer comes back", async (_name, event) => {
  await over(find("b"));
  await wait();
  await act(async () => void find("b").dispatchEvent(event()));
  expect(shown()).toBeNull();
  await over(find("b"));
  await wait();
  expect(shown()).toBeNull();

  await over(document.body);
  await over(find("b"));
  await wait();
  expect(shown()).toBe("First");
});

test("leaving the window closes it", async () => {
  await over(find("b"));
  await wait();
  await act(
    async () => void document.documentElement.dispatchEvent(new PointerEvent("pointerleave")),
  );
  expect(shown()).toBeNull();
});

test("it closes when its element goes away under a resting pointer", async () => {
  await over(find("b"));
  await wait();
  expect(shown()).toBe("First");
  await act(async () => {
    find('[data-tooltip="First"]').remove();
    await Promise.resolve();
  });
  expect(shown()).toBeNull();
});

test("it closes when the part it is anchored to goes away while the hinted element stays", async () => {
  // Without a layout no element has a box here, so the anchor is what the pointer is on.
  await over(find("b"));
  await wait();
  expect(shown()).toBe("First");
  await act(async () => {
    find("b").remove();
    await Promise.resolve();
  });
  expect(shown()).toBeNull();
});

test("under a resting pointer it follows the hint's text and closes when the hint goes", async () => {
  const second = find('[data-tooltip="Second"]');
  const change = (text: string | null) =>
    act(async () => {
      if (text === null) second.removeAttribute("data-tooltip");
      else second.setAttribute("data-tooltip", text);
      await Promise.resolve();
    });
  await over(second);
  await wait();
  expect(shown()).toBe("Second");
  await change("Other");
  expect(shown()).toBe("Other");
  await change("Second");
  expect(shown()).toBe("Second");
  await change(null);
  expect(shown()).toBeNull();
});

test("a hint that changes and changes back before the next render shows its present text", async () => {
  const second = find('[data-tooltip="Second"]');
  await over(second);
  await wait();
  await act(async () => {
    second.setAttribute("data-tooltip", "Other");
    await Promise.resolve();
    second.setAttribute("data-tooltip", "Second");
    await Promise.resolve();
  });
  expect(shown()).toBe("Second");
});

test("a hint on an SVG follows its own text, and closes when that is empty", async () => {
  find("i").innerHTML = '<svg data-tooltip="Icon"><path></path></svg>';
  await over(find("path"));
  await wait();
  expect(shown()).toBe("Icon");
  await act(async () => {
    find("svg").setAttribute("data-tooltip", "Sign");
    await Promise.resolve();
  });
  expect(shown()).toBe("Sign");
  // The anchor is the icon's HTML parent; the empty hint ends it, not the hint of the outer element.
  await act(async () => {
    find("svg").setAttribute("data-tooltip", "");
    await Promise.resolve();
  });
  expect(shown()).toBeNull();
});

test("a closed tooltip stays closed when its hint changes", async () => {
  const second = find('[data-tooltip="Second"]');
  await over(second);
  await wait();
  await act(
    async () => void second.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })),
  );
  await act(async () => {
    second.setAttribute("data-tooltip", "Other");
    await Promise.resolve();
  });
  expect(shown()).toBeNull();
});

test("an element removed before the delay is over shows nothing", async () => {
  await over(find("b"));
  find('[data-tooltip="First"]').remove();
  await wait();
  expect(shown()).toBeNull();
});

test.each([
  ["the hinted element", 1, "First"],
  ["what the pointer is on, for an element without a box", 0, "b"],
])("anchors to %s", async (_name, boxes, expected) => {
  const button = find('[data-tooltip="First"]');
  vi.spyOn(button, "getClientRects").mockReturnValue({ length: boxes } as DOMRectList);
  const measured: Element[] = [];
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (page.contains(this)) measured.push(this);
      return new DOMRect();
    },
  );
  await over(find("b"));
  await wait();
  expect(shown()).toBe("First");
  expect(new Set(measured)).toEqual(new Set([expected === "b" ? find("b") : button]));
});

test("a hint on an icon inside an element without a box anchors to the icon's HTML parent", async () => {
  find("i").innerHTML = "<svg><path></path></svg>";
  await over(find("path"));
  await wait();
  expect(shown()).toBe("Outer");
});
