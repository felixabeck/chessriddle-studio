import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { AiTranscriptFrame, type SpokenReading } from "./AiTranscriptFrame";
import { MESSAGE_ATTRIBUTE } from "./transcriptPosition";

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
let conversation = 0;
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
  // The window remembers reading positions by conversation.
  conversation += 1;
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

function render(
  newestMessageId: string | undefined,
  running: boolean,
  lines: string[],
  asked = running ? 1 : undefined,
  reading: SpokenReading | null = null,
) {
  act(() =>
    root.render(
      <MantineProvider>
        <div style={{ overflowY: "auto" }} ref={measuredPanel}>
          <AiTranscriptFrame
            conversationId={`c${conversation}`}
            isEmpty={lines.length === 0}
            emptyContent="empty"
            newestMessageId={newestMessageId}
            asked={asked}
            reading={reading}
          >
            {lines.map((line, index) => (
              <p
                key={line}
                {...{ [MESSAGE_ATTRIBUTE]: line }}
                data-spoken={reading?.chunk === index || undefined}
              >
                {line}
              </p>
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
  render("a1", false, ["question 1", "answer 1"]);
  // While the next turn streams, only the frame's own scrolling follows the text.
  render("a1", true, ["question 1", "answer 1", "Black"]);
  render("a1", true, ["question 1", "answer 1", "Black usually answers e5"]);
  expect(scrollTop).toBe(300);

  // The turn ends: the panel scrolls up until the question's top meets its own.
  render("a2", false, ["question 1", "answer 1", "question 2", "answer 2"]);
  expect(scrollTop).toBe(300 + 40 - PANEL.top);
});

test("an exchange taller than the panel shows its end, as the frame does", () => {
  // At 200 % text the 10rem frame (320 px) is taller than the panel.
  frameBox = { top: -100, bottom: 220 };
  boxes = { "question 2": { top: -150, bottom: -120 }, "answer 2": { top: -120, bottom: 220 } };
  render("a1", false, ["question 1", "answer 1"]);
  render("a2", false, ["question 1", "answer 1", "question 2", "answer 2"]);
  // Its lower edge meets the panel's; what the frame clips away above does not count.
  expect(scrollTop).toBe(300 + 220 - PANEL.bottom);
});

test("a turn that ends at the conversation's size bound is shown although the count stays", () => {
  boxes = { older: { top: 20, bottom: 60 }, "newest answer": { top: 60, bottom: 120 } };
  render("a30", false, ["oldest", "newest"]);
  const before = innerScrolls;
  // A refusal streams nothing and replaces as much as it adds: only the newest message changes.
  render("a31", false, ["older", "newest answer"]);
  expect(innerScrolls).toBe(before + 1);
  expect(scrollTop).toBe(300 + 20 - PANEL.top);
});

test("a new conversation moves nothing", () => {
  render("a1", false, ["question 1", "answer 1"]);
  render(undefined, false, []);
  expect(scrollTop).toBe(300);
});

// The frame's own viewport, measured: it shows 200 px of `content` px and lands where `scrollTo`
// sends it. Resizes are delivered by hand, as the browser's ResizeObserver would after layout.
describe("sticking to the end", () => {
  let content: number;
  let viewTop: number;
  let viewHeight: number;
  let observers: { notify: () => void; targets: Set<Element> }[];

  function viewport(): HTMLElement {
    const element = container.querySelector<HTMLElement>(".mantine-ScrollArea-viewport");
    if (!element) throw new Error("no viewport");
    return element;
  }

  /** The reader scrolls the transcript to `top`. */
  function readerScrolls(top: number) {
    viewTop = top;
    act(() => {
      viewport().dispatchEvent(new Event("scroll"));
    });
  }

  /** Delivers a resize of `target` to the observers that observe it. */
  function resized(target: Element) {
    act(() => {
      for (const { notify, targets } of observers) if (targets.has(target)) notify();
    });
  }

  /** The message list, inside the viewport's content wrapper. */
  function messageList(): Element {
    const list = viewport().firstElementChild?.firstElementChild;
    if (!list) throw new Error("no message list");
    return list;
  }

  /** The transcript's content grows to `height` px without anything else re-rendering. */
  function contentGrows(height: number) {
    content = height;
    resized(messageList());
  }

  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((element) => element.textContent === label);
  const latest = () => button("Coach.ToLatest") ?? null;

  beforeEach(() => {
    content = 600;
    viewHeight = 200;
    viewTop = 0;
    observers = [];
    Object.defineProperty(window, "ResizeObserver", {
      writable: true,
      value: class {
        private entry: { notify: () => void; targets: Set<Element> };
        constructor(notify: () => void) {
          this.entry = { notify, targets: new Set() };
          observers.push(this.entry);
        }
        observe(target: Element) {
          this.entry.targets.add(target);
        }
        unobserve(target: Element) {
          this.entry.targets.delete(target);
        }
        disconnect() {}
      },
    });
    restore.push(installResizeObserverStub);
    const measured = (element: Element) =>
      element.classList.contains("mantine-ScrollArea-viewport");
    for (const [name, get] of [
      ["scrollHeight", () => content],
      ["clientHeight", () => viewHeight],
    ] as const) {
      const original = Object.getOwnPropertyDescriptor(Element.prototype, name);
      Object.defineProperty(HTMLElement.prototype, name, {
        configurable: true,
        get(this: HTMLElement) {
          return measured(this) ? get() : (original?.get?.call(this) ?? 0);
        },
      });
      restore.push(() => Reflect.deleteProperty(HTMLElement.prototype, name));
    }
    const originalTop = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
    Object.defineProperty(HTMLElement.prototype, "scrollTop", {
      configurable: true,
      get(this: HTMLElement) {
        return measured(this) ? viewTop : (originalTop?.get?.call(this) ?? 0);
      },
      set(this: HTMLElement, value: number) {
        if (measured(this)) viewTop = value;
        else originalTop?.set?.call(this, value);
      },
    });
    restore.push(() => Reflect.deleteProperty(HTMLElement.prototype, "scrollTop"));
    stub("scrollTo", function (this: Element, options?: ScrollToOptions | number) {
      innerScrolls += 1;
      if (measured(this) && typeof options === "object")
        viewTop = Math.min(options.top ?? viewTop, content - viewHeight);
    });
  });

  describe("while an answer is read aloud", () => {
    // Ten sentences of 60 px: the view shows 200 of 600.
    const sentences = Array.from({ length: 10 }, (_, index) => `sentence ${index}`);

    beforeEach(() => {
      stub("getBoundingClientRect", function (this: Element) {
        const index = sentences.indexOf(this.textContent ?? "");
        if (index < 0 || this.tagName !== "P")
          return DOMRect.fromRect({ width: 100, height: viewHeight });
        return DOMRect.fromRect({ y: index * 60 - viewTop, width: 100, height: 60 });
      });
    });

    const read = (chunk: number | null, { jobId = "job", byItself = false } = {}) =>
      render("a1", false, sentences, undefined, { jobId, chunk, byItself });

    test("the sentence being spoken is brought into view and stays while it shows", () => {
      render("a1", false, sentences);
      expect(viewTop).toBe(400);
      read(0);
      // Its upper edge a quarter below the view's, as far as there is something above it.
      expect(viewTop).toBeLessThanOrEqual(0);
      viewTop = 0;
      read(1);
      expect(viewTop).toBe(0);
      // Its lower edge would lie under the floating buttons.
      read(3);
      expect(viewTop).toBe(130);
      // Growing content no longer pulls the transcript to its end.
      contentGrows(700);
      expect(viewTop).toBe(130);
    });

    test("a reader who scrolls it out of view is left alone until the voice is there again", () => {
      render("a1", false, sentences);
      read(5);
      expect(viewTop).toBe(250);
      readerScrolls(0);
      read(6);
      expect(viewTop).toBe(0);
      act(() => latest()?.click());
      expect(viewTop).toBe(400);
      read(7);
      readerScrolls(380);
      read(9);
      expect(viewTop).toBe(490);
    });

    test("a reading that began by itself goes along for a reader at the end", () => {
      render("a1", false, sentences);
      read(5, { byItself: true });
      expect(viewTop).toBe(250);
    });

    test("a reader back at the end before the first sentence is taken along", () => {
      render("a1", false, sentences);
      readerScrolls(100);
      read(null, { byItself: true });
      act(() => latest()?.click());
      read(0, { byItself: true });
      expect(viewTop).toBeLessThanOrEqual(0);
    });

    test("a reader who comes back to the end and leaves again before the first sentence stays put", () => {
      render("a1", false, sentences);
      readerScrolls(100);
      read(null, { byItself: true });
      act(() => latest()?.click());
      readerScrolls(150);
      read(0, { byItself: true });
      expect(viewTop).toBe(150);
    });

    test("a reading that began by itself moves nobody who had scrolled up", () => {
      render("a1", false, sentences);
      readerScrolls(100);
      read(8, { byItself: true });
      expect(viewTop).toBe(100);
      // Also when the voice comes to where the reader is: sentence 4 shows, half under the buttons.
      read(4, { byItself: true });
      readerScrolls(110);
      read(3, { byItself: true });
      read(4, { byItself: true });
      expect(viewTop).toBe(110);
      // Back at the end the reader follows the answer again, and so the voice.
      read(1, { byItself: true });
      act(() => latest()?.click());
      expect(viewTop).toBe(400);
      // The browser reports the button's own scrolling a frame later: nobody moved then.
      readerScrolls(400);
      read(0, { byItself: true });
      read(1, { byItself: true });
      expect(viewTop).toBeLessThanOrEqual(10);
      // The same answer, read on the player's click, does.
      read(8, { jobId: "clicked" });
      expect(viewTop).toBe(400);
    });
  });

  test("an opened conversation shows its end", () => {
    render("a1", false, ["question 1", "answer 1"]);
    expect(viewTop).toBe(400);
  });

  test("what an answer gains after it ended, such as its notebook changes, is followed", () => {
    render("a1", false, ["question 1", "answer 1"]);
    contentGrows(680);
    expect(viewTop).toBe(480);
    expect(latest()).toBeNull();
  });

  test("a reader who scrolled up stays put, is offered the latest, and follows again from there", () => {
    render("a1", false, ["question 1", "answer 1"]);
    readerScrolls(100);
    contentGrows(700);
    expect(viewTop).toBe(100);
    expect(latest()?.textContent).toBe("Coach.ToLatest");

    act(() => latest()?.click());
    expect(viewTop).toBe(500);
    expect(latest()).toBeNull();
    contentGrows(760);
    expect(viewTop).toBe(560);
  });

  test("scrolling back to the end by hand resumes the following, a few pixels short included", () => {
    render("a1", false, ["question 1", "answer 1"]);
    readerScrolls(100);
    // 10 px short of the end (400) counts as the end: within AT_END_SLACK_PX.
    readerScrolls(390);
    expect(latest()).toBeNull();
    contentGrows(650);
    expect(viewTop).toBe(450);
  });

  test("a frame that shrinks, as when the composer grows, keeps a following transcript at its end", () => {
    render("a1", false, ["question 1", "answer 1"]);
    viewHeight = 150;
    resized(viewport());
    expect(viewTop).toBe(450);
  });

  test("a turn that ends while the reader is scrolled up moves neither the transcript nor the panel around it", () => {
    render("a1", false, ["question 1", "answer 1"]);
    readerScrolls(100);
    content = 700;
    render("a2", false, ["question 1", "answer 1", "question 2", "answer 2"]);
    expect(viewTop).toBe(100);
    expect(scrollTop).toBe(300);
    expect(latest()).not.toBeNull();
  });

  test("asking shows the question at once, before anything is streamed", () => {
    render("a1", false, ["question 1", "answer 1"]);
    readerScrolls(50);
    content = 660;
    render("a1", true, ["question 1", "answer 1", "question 2"]);
    expect(viewTop).toBe(460);
    expect(latest()).toBeNull();
  });

  test("a question that waits for the running answer is shown at once too (2026-12-10)", () => {
    render("a1", true, ["question 1", "answer 1", "question 2"]);
    readerScrolls(50);
    content = 700;
    render("a1", true, ["question 1", "answer 1", "question 2", "waiting"], 2);
    expect(viewTop).toBe(500);
    expect(latest()).toBeNull();
  });

  test("content that becomes too short and grows again does not turn the following on (f-20261215-16)", () => {
    render("a1", false, ["question 1", "answer 1"]);
    readerScrolls(300);
    // The browser clamps the scroll position to the shorter content and reports it as a scroll.
    content = 400;
    readerScrolls(200);
    resized(messageList());
    contentGrows(900);
    expect(viewTop).toBe(200);
    expect(latest()).not.toBeNull();
  });

  test("a scroll whose event has not arrived when a chunk does is kept", () => {
    render("a1", true, ["question 1", "answer 1"]);
    viewTop = 100;
    content = 640;
    render("a1", true, ["question 1", "answer 1", "more"]);
    expect(viewTop).toBe(100);
    expect(latest()).not.toBeNull();
  });

  test("a transcript shown again at its end follows, and one left scrolled up does not", () => {
    const again = () => {
      act(() => root.unmount());
      root = createRoot(container);
      viewTop = 0;
      render("a1", true, ["question 1", "answer 1"]);
    };
    render("a1", true, ["question 1", "answer 1"]);
    again();
    expect(viewTop).toBe(400);
    readerScrolls(100);
    again();
    expect(latest()).not.toBeNull();
    contentGrows(700);
    expect(viewTop).toBe(0);
  });

  test("another conversation starts at its end, and the first one is found where it was left", () => {
    render("a1", false, ["question 1", "answer 1"]);
    readerScrolls(100);
    conversation += 1;
    render("b1", false, ["question b", "answer b"]);
    expect(viewTop).toBe(400);
    expect(latest()).toBeNull();
    conversation -= 1;
    render("a1", false, ["question 1", "answer 1"]);
    contentGrows(700);
    // Not taken to the end again.
    expect(viewTop).toBe(400);
    expect(latest()).not.toBeNull();
  });
});
