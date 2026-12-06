import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { AiTranscriptFrame } from "./AiTranscriptFrame";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en-US" } }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();

// jsdom lays nothing out. The panel around the frame is given a fixed geometry: it shows 100–300
// on screen and scrolls; the frame shows 0–160 (a 10rem transcript at 100 % text) and the panel is
// scrolled to the composer below it.
// Each message's place on screen is set per test by its text.
type Box = { top: number; bottom: number };
const PANEL: Box = { top: 100, bottom: 300 };
let frameBox: Box;
let boxes: Record<string, Box>;
let container: HTMLDivElement;
let panel: HTMLDivElement | undefined;
let root: Root;
let scrollTop: number;
let innerScrolls: number;
const restore: (() => void)[] = [];

function stub<K extends "getBoundingClientRect" | "scrollTo">(name: K, value: Element[K]) {
  const original = Object.getOwnPropertyDescriptor(Element.prototype, name);
  Object.defineProperty(Element.prototype, name, { configurable: true, writable: true, value });
  restore.push(() => {
    if (original) Object.defineProperty(Element.prototype, name, original);
    else Reflect.deleteProperty(Element.prototype, name);
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  panel = undefined;
  boxes = {};
  frameBox = { top: 0, bottom: 160 };
  scrollTop = 300;
  // jsdom has no scrollTo. The frame's own scrolling is counted, not performed.
  innerScrolls = 0;
  stub("scrollTo", () => {
    innerScrolls += 1;
  });
  stub("getBoundingClientRect", function (this: Element) {
    const box =
      this === panel
        ? PANEL
        : this === panel?.firstElementChild
          ? frameBox
          : (boxes[this.textContent ?? ""] ?? { top: 0, bottom: 0 });
    return DOMRect.fromRect({ x: 0, y: box.top, width: 100, height: box.bottom - box.top });
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  for (const undo of restore.splice(0)) undo();
});

function measuredPanel(element: HTMLDivElement | null) {
  if (!element || element === panel) return;
  panel = element;
  Object.defineProperties(element, {
    scrollHeight: { value: 500 },
    clientHeight: { value: 200 },
    scrollTop: {
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
      },
    },
  });
}

function render(newestMessageId: string | undefined, scrollKey: string, lines: string[]) {
  act(() =>
    root.render(
      <MantineProvider>
        <div style={{ overflowY: "auto" }} ref={measuredPanel}>
          <AiTranscriptFrame
            isEmpty={lines.length === 0}
            emptyText="empty"
            scrollKey={scrollKey}
            newestMessageId={newestMessageId}
          >
            {lines.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </AiTranscriptFrame>
        </div>
      </MantineProvider>,
    ),
  );
}

test("a streamed chunk leaves the panel at the composer; the end of the turn shows its question and answer", () => {
  boxes = { "question 2": { top: 40, bottom: 70 }, "answer 2": { top: 70, bottom: 140 } };
  // Opening a conversation that already holds messages moves nothing.
  render("a1", "2:0", ["question 1", "answer 1"]);
  // While the next turn streams, only the frame's own scrolling follows the text.
  render("a1", "2:5", ["question 1", "answer 1", "Black"]);
  render("a1", "2:30", ["question 1", "answer 1", "Black usually answers e5"]);
  expect(scrollTop).toBe(300);

  // The turn ends: the panel scrolls up until the question's top meets its own.
  render("a2", "4:0", ["question 1", "answer 1", "question 2", "answer 2"]);
  expect(scrollTop).toBe(300 + 40 - PANEL.top);
});

test("an exchange taller than the panel shows its end, as the frame does", () => {
  // At 200 % text the 10rem frame (320 px) is taller than the panel.
  frameBox = { top: -100, bottom: 220 };
  boxes = { "question 2": { top: -150, bottom: -120 }, "answer 2": { top: -120, bottom: 220 } };
  render("a1", "2:0", ["question 1", "answer 1"]);
  render("a2", "4:0", ["question 1", "answer 1", "question 2", "answer 2"]);
  // Its lower edge meets the panel's; what the frame clips away above does not count.
  expect(scrollTop).toBe(300 + 220 - PANEL.bottom);
});

test("a turn that ends at the conversation's size bound is shown although the count stays", () => {
  boxes = { older: { top: 20, bottom: 60 }, "newest answer": { top: 60, bottom: 120 } };
  render("a30", "60:0", ["oldest", "newest"]);
  const before = innerScrolls;
  // A refusal streams nothing: the count and the scroll key stay the same.
  render("a31", "60:0", ["older", "newest answer"]);
  expect(innerScrolls).toBe(before + 1);
  expect(scrollTop).toBe(300 + 20 - PANEL.top);
});

test("a new conversation moves nothing", () => {
  render("a1", "2:0", ["question 1", "answer 1"]);
  render(undefined, "0:0", []);
  expect(scrollTop).toBe(300);
});
