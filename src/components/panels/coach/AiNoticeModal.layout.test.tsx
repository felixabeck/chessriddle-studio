import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const { AiNoticeModal } = await import("./AiNoticeModal");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

/** The heights jsdom reports for the dialog's content box, which it never lays out. */
let contentHeights = { scrollHeight: 0, clientHeight: 0 };
const isContent = (element: Element) => element.classList.contains("mantine-Modal-content");

/** A ResizeObserver the test drives: it records what is observed and calls back on demand. */
class ControlledResizeObserver {
  static instances: ControlledResizeObserver[] = [];
  observed: Element[] = [];
  disconnected = false;
  constructor(private readonly callback: () => void) {
    ControlledResizeObserver.instances.push(this);
  }
  observe(element: Element) {
    this.observed.push(element);
  }
  unobserve() {}
  disconnect() {
    this.disconnected = true;
  }
  resize() {
    this.callback();
  }
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  contentHeights = { scrollHeight: 0, clientHeight: 0 };
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      return isContent(this) ? contentHeights.scrollHeight : 0;
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      return isContent(this) ? contentHeights.clientHeight : 0;
    },
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function renderNotice(handlers: { onCancel?: () => void; onAccept?: () => void } = {}) {
  await act(async () =>
    root.render(
      // The real provider: the dialog mounts its content through a portal after its own first
      // effect, which is what the footer's measuring has to survive.
      <MantineProvider>
        <AiNoticeModal
          title="Notice"
          size="lg"
          body={<section data-testid="notice-sections">With every question</section>}
          acceptLabel="Turn on"
          onCancel={handlers.onCancel ?? (() => {})}
          onAccept={handlers.onAccept ?? (() => {})}
        />
      </MantineProvider>,
    ),
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const footer = document.querySelector<HTMLElement>('[data-testid="ai-notice-footer"]');
  expect(footer).not.toBeNull();
  expect(host.contains(footer)).toBe(false);
  return footer!;
}

describe("AiNoticeModal footer (step 8b, U1)", () => {
  test("the buttons are a row of their own after the content, inside the dialog's scrolling box", async () => {
    const onCancel = vi.fn();
    const onAccept = vi.fn();
    const footer = await renderNotice({ onCancel, onAccept });

    const sections = document.querySelector('[data-testid="notice-sections"]')!;
    expect(sections.contains(footer)).toBe(false);
    expect(
      sections.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(footer.closest(".mantine-Modal-content")).not.toBeNull();

    const buttons = Array.from(footer.querySelectorAll("button")).map((b) => b.textContent);
    expect(buttons).toEqual(["Common.Cancel", "Turn on"]);
    const [cancel, accept] = Array.from(footer.querySelectorAll("button"));
    expect(accept.disabled).toBe(false);
    await act(async () => cancel.click());
    await act(async () => accept.click());
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onAccept).toHaveBeenCalledTimes(1);
  });

  test("the row is set apart only while the content is taller than the dialog", async () => {
    contentHeights = { scrollHeight: 400, clientHeight: 400 };
    const fitting = await renderNotice();
    expect(fitting.hasAttribute("data-scrollable")).toBe(false);

    await act(async () => root.unmount());
    root = createRoot(host);
    contentHeights = { scrollHeight: 1200, clientHeight: 400 };
    const scrolling = await renderNotice();
    expect(scrolling.getAttribute("data-scrollable")).toBe("true");
  });

  test("the separator follows the window and the content while the dialog stays open", async () => {
    ControlledResizeObserver.instances = [];
    vi.stubGlobal("ResizeObserver", ControlledResizeObserver);
    contentHeights = { scrollHeight: 400, clientHeight: 400 };
    const footer = await renderNotice();
    expect(footer.hasAttribute("data-scrollable")).toBe(false);

    const observer = ControlledResizeObserver.instances.at(-1)!;
    const content = footer.closest(".mantine-Modal-content")!;
    expect(observer.observed).toContain(content);
    for (const child of Array.from(content.children)) expect(observer.observed).toContain(child);

    // The window gets shorter: the content no longer fits.
    contentHeights = { scrollHeight: 1200, clientHeight: 400 };
    await act(async () => observer.resize());
    expect(footer.getAttribute("data-scrollable")).toBe("true");

    // The window gets taller again: it fits, and the separator goes.
    contentHeights = { scrollHeight: 1200, clientHeight: 1200 };
    await act(async () => observer.resize());
    expect(footer.hasAttribute("data-scrollable")).toBe(false);

    await act(async () => root.unmount());
    expect(observer.disconnected).toBe(true);
    root = createRoot(host);
  });
});
