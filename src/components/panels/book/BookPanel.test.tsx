import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { BookInfo, BookPage, PdfBookHandle } from "@/bindings";
import { installMatchMediaStub } from "@/tests/matchMedia";
import type { BookView } from "@/state/bookView";
import type { Tab } from "@/utils/tabs";

const mocks = vi.hoisted(() => ({
  bookInfo: vi.fn(),
  bookOpen: vi.fn(),
  bookRenderPage: vi.fn(),
  bookRenderSharpPage: vi.fn(),
  bookRecognizeRegion: vi.fn(),
  bookContents: vi.fn(),
  bookSearch: vi.fn(),
  coachReadBookMoves: vi.fn(),
  parsePGN: vi.fn(),
  dialog: { current: null as null | Record<string, (...args: never[]) => unknown> },
  box: { width: 402, height: 600 },
  tab: { current: null as Tab | null },
  setTab: vi.fn(),
  replaceTabGame: vi.fn(),
  confirm: {
    current: null as null | {
      pendingClose: unknown;
      onCancel?: () => void;
      onDiscard?: () => void;
    },
  },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
    i18n: { language: "en-US" },
  }),
}));

vi.mock("@/platform/tauri", () => ({
  tauri: {
    bookInfo: mocks.bookInfo,
    bookOpen: mocks.bookOpen,
    bookRenderPage: mocks.bookRenderPage,
    bookRenderSharpPage: mocks.bookRenderSharpPage,
    bookRecognizeRegion: mocks.bookRecognizeRegion,
    bookContents: mocks.bookContents,
    bookSearch: mocks.bookSearch,
    coachReadBookMoves: mocks.coachReadBookMoves,
  },
}));

vi.mock("@/utils/chess", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/chess")>()),
  parsePGN: mocks.parsePGN,
}));

vi.mock("@/state/tabScope", () => ({
  useOwnerTab: () => [mocks.tab.current, mocks.setTab],
}));

vi.mock("@mantine/hooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mantine/hooks")>()),
  useElementSize: () => ({ ref: { current: null }, ...mocks.box }),
}));

vi.mock("@/components/tabs/ConfirmChangesModal", () => ({
  default: (props: { pendingClose: unknown; onCancel?: () => void; onDiscard?: () => void }) => {
    mocks.confirm.current = props.pendingClose ? props : null;
    return props.pendingClose ? <div data-testid="mock-confirm" /> : null;
  },
}));

vi.mock("@/utils/tabs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/tabs")>()),
  replaceTabGame: mocks.replaceTabGame,
}));

vi.mock("./cropPicture", () => ({ cropDiagramPicture: async () => "data:image/jpeg;base64,CROP" }));

vi.mock("./BookDiagramDialog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./BookDiagramDialog")>()),
  BookDiagramDialog: (props: {
    onAnalyse: (fen: string) => void;
    onClose: () => void;
    readMoves: (...args: never[]) => unknown;
    onAnalyseMoves: (...args: never[]) => unknown;
  }) => {
    mocks.dialog.current = { readMoves: props.readMoves, onAnalyseMoves: props.onAnalyseMoves };
    return (
      <div data-testid="mock-dialog">
        <button
          type="button"
          data-testid="mock-analyse"
          onClick={() => props.onAnalyse("4k3/8/8/8/8/8/8/4K3 b - - 0 1")}
        />
        <button type="button" data-testid="mock-close" onClick={props.onClose} />
      </div>
    );
  },
}));

const { default: BookPanel } = await import("./BookPanel");
const { BookReadError } = await import("./BookDiagramDialog");
const { clearBookPagesForTests } = await import("@/state/bookPages");
const { TreeStateContext } = await import("@/components/common/TreeStateContext");
const { bookViewAtom, recentBooksAtom, tabsAtom } = await import("@/state/atoms");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const handle: PdfBookHandle = { id: { id: "book-1" }, kind: "pdfBook" };
const info = (pages: number): BookInfo => ({
  handle,
  title: "Manual",
  pageRatios: Array.from({ length: pages }, () => 0.5),
});
const missing = { tag: "backend-error", category: "missing-resource", message: "gone" };
const page = (n: number): BookPage => ({
  picture: `data:image/jpeg;base64,${n}`,
  diagrams: [
    { area: { x0: 100, y0: 100, x1: 600, y1: 400 }, placement: "8/8/8/8/8/8/8/8", confidence: 1 },
  ],
});

let host: HTMLDivElement;
let root: Root;
let store: ReturnType<typeof createStore>;
let dirty = false;
const treeStore = {
  getState: () => ({ dirty, root: { fen: "root" }, headers: {} }),
  subscribe: () => () => {},
};

/** The list, which most of these tests look at; "one whole page" has its own below. */
const LIST: BookView = { fit: "width", zoom: 1 };

async function show(stored = 1, view: BookView | null = LIST) {
  mocks.tab.current = {
    name: "Manual",
    value: "tab-1",
    type: "analysis",
    gameOrigin: { kind: "none" },
    book: { handle, page: stored, ...(view ? { view } : {}) },
  };
  store.set(tabsAtom, [mocks.tab.current]);
  await draw();
}

async function draw() {
  await act(async () =>
    root.render(
      <Provider store={store}>
        <MantineProvider env="test">
          <TreeStateContext.Provider value={treeStore as never}>
            <BookPanel />
          </TreeStateContext.Provider>
        </MantineProvider>
      </Provider>,
    ),
  );
  await act(async () => {});
  await act(async () => {});
}

const query = (testId: string) => document.querySelector(`[data-testid="${testId}"]`);

beforeEach(() => {
  localStorage.clear();
  store = createStore();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  clearBookPagesForTests();
  mocks.bookInfo.mockReset();
  mocks.bookOpen.mockReset();
  mocks.bookRenderPage
    .mockReset()
    .mockImplementation(async (_handle: unknown, n: number) => page(n));
  mocks.bookRenderSharpPage.mockReset().mockResolvedValue("data:image/jpeg;base64,SHARP");
  mocks.bookRecognizeRegion.mockReset();
  mocks.setTab.mockReset().mockReturnValue(true);
  mocks.replaceTabGame.mockReset().mockReturnValue({ kind: "committed", treeKey: "k" });
  mocks.confirm.current = null;
  mocks.dialog.current = null;
  mocks.coachReadBookMoves.mockReset().mockResolvedValue("moves");
  mocks.parsePGN.mockReset();
  dirty = false;
});

async function openDialog(pages = 1) {
  mocks.bookInfo.mockResolvedValue(info(pages));
  await show();
  await act(async () => (query("book-diagram") as HTMLButtonElement).click());
  await act(async () => {});
  expect(query("mock-dialog")).not.toBeNull();
}

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = "";
});

describe("the Book panel", () => {
  test("a book that is gone offers Open again, which rebinds the tab and keeps the page within the new book", async () => {
    mocks.bookInfo.mockRejectedValue(missing);
    store.set(recentBooksAtom, [
      { handle, title: "Manual", page: 40, pageCount: 60, view: LIST, lastOpened: 1 },
    ]);
    await show(40);
    expect(query("book-unavailable")).not.toBeNull();
    mocks.bookOpen.mockResolvedValue({
      ...info(12),
      handle: { id: { id: "book-2" }, kind: "pdfBook" },
    });
    const button = [...document.querySelectorAll("button")].find(
      (b) => b.textContent === "Book.OpenAgain",
    )!;
    await act(async () => button.click());
    await act(async () => {});
    // The file picked now takes the place of the one that went away.
    expect(store.get(recentBooksAtom).map((book) => book.handle.id.id)).toEqual(["book-2"]);
    const update = mocks.setTab.mock.calls[0]![0] as (tab: Tab) => Tab;
    expect(update(mocks.tab.current!).book).toEqual({
      handle: { id: { id: "book-2" }, kind: "pdfBook" },
      page: 12,
      view: LIST,
    });
  });

  test("Open again on the same file shows the book at once, without the failed pages of before", async () => {
    mocks.bookInfo.mockResolvedValue(info(1));
    mocks.bookRenderPage.mockRejectedValueOnce(missing);
    await show();
    expect(query("book-unavailable")).not.toBeNull();
    // The same file keeps its handle.
    mocks.bookOpen.mockResolvedValue(info(1));
    const button = [...document.querySelectorAll("button")].find(
      (b) => b.textContent === "Book.OpenAgain",
    )!;
    await act(async () => button.click());
    await act(async () => {});
    await act(async () => {});
    expect(query("book-unavailable")).toBeNull();
    expect(query("book-panel")).not.toBeNull();
    expect(mocks.bookRenderPage).toHaveBeenCalledTimes(2);
    expect(mocks.bookOpen.mock.calls[0]![0].signal).toBeInstanceOf(AbortSignal);
  });

  test("a book that went away is not shown from memory when the panel comes back", async () => {
    mocks.bookInfo.mockResolvedValue(info(1));
    mocks.bookRenderPage.mockRejectedValueOnce(missing);
    await show();
    expect(query("book-unavailable")).not.toBeNull();
    act(() => root.unmount());
    root = createRoot(host);
    mocks.bookInfo.mockReset().mockRejectedValue(missing);
    await show();
    expect(query("book-unavailable")).not.toBeNull();
  });

  test("a book that is back is shown again when the panel comes back", async () => {
    mocks.bookInfo.mockResolvedValue(info(1));
    mocks.bookRenderPage.mockRejectedValueOnce(missing);
    await show();
    expect(query("book-unavailable")).not.toBeNull();
    act(() => root.unmount());
    root = createRoot(host);
    await show();
    expect(query("book-unavailable")).toBeNull();
    expect(document.querySelector('[data-book-page="1"] img')).not.toBeNull();
  });

  test("a page loaded ahead while the file was away is asked for again when the player gets there", async () => {
    mocks.bookInfo.mockResolvedValue(info(3));
    let away = true;
    mocks.bookRenderPage.mockImplementation(async (_handle: unknown, n: number) => {
      if (away && n === 2) throw missing;
      return page(n);
    });
    await show(1, { fit: "page", zoom: 1 });
    expect(query("book-panel")).not.toBeNull();
    const asked = () => mocks.bookRenderPage.mock.calls.filter((call) => call[1] === 2).length;
    expect(asked()).toBe(1);
    away = false;
    mocks.tab.current = { ...mocks.tab.current!, book: { ...mocks.tab.current!.book!, page: 2 } };
    await draw();
    expect(asked()).toBe(2);
    expect(query("book-unavailable")).toBeNull();
    expect(document.querySelector('[data-book-page="2"] img')).not.toBeNull();
  });

  test("other failures show the message with Try again", async () => {
    mocks.bookInfo.mockRejectedValueOnce(new Error("damaged")).mockResolvedValueOnce(info(2));
    await show();
    expect(query("book-failed")?.textContent).toContain("Book.Unreadable");
    const button = [...document.querySelectorAll("button")].find(
      (b) => b.textContent === "Book.TryAgain",
    )!;
    await act(async () => button.click());
    await act(async () => {});
    await act(async () => {});
    expect(mocks.bookInfo).toHaveBeenCalledTimes(2);
    expect(query("book-panel")).not.toBeNull();
  });

  test("pages in view load and show their diagrams as buttons", async () => {
    mocks.bookInfo.mockResolvedValue(info(5));
    await show();
    expect(query("book-panel")).not.toBeNull();
    expect(mocks.bookRenderPage).toHaveBeenCalled();
    expect(mocks.bookRenderPage.mock.calls[0]![1]).toBe(1);
    expect(document.querySelectorAll('[data-testid="book-diagram"]').length).toBeGreaterThan(0);
  });

  test("a page that fails retries only on Try again; a page of a book that is gone leads to Open again", async () => {
    mocks.bookInfo.mockResolvedValue(info(1));
    mocks.bookRenderPage.mockRejectedValueOnce(new Error("damaged"));
    await show();
    expect(mocks.bookRenderPage).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("Book.Unreadable");
    const retry = [...document.querySelectorAll("button")].find(
      (b) => b.textContent === "Book.TryAgain",
    )!;
    mocks.bookRenderPage.mockRejectedValueOnce(missing);
    await act(async () => retry.click());
    await act(async () => {});
    await act(async () => {});
    expect(mocks.bookRenderPage).toHaveBeenCalledTimes(2);
    expect(query("book-unavailable")).not.toBeNull();
  });

  test("the page in view goes to the tab as soon as it changes", async () => {
    mocks.bookInfo.mockResolvedValue(info(5));
    await show();
    expect(mocks.setTab).not.toHaveBeenCalled();
    const scroller = query("book-pages") as HTMLDivElement;
    // Each page is 402 / 0.5 = 804 px high with an 8 px gap.
    await act(async () => {
      scroller.scrollTop = 2 * 812 + 10;
      scroller.dispatchEvent(new Event("scroll"));
    });
    const update = mocks.setTab.mock.calls.at(-1)![0] as (tab: Tab) => Tab;
    expect(update(mocks.tab.current!).book?.page).toBe(3);
  });

  test("a restored page is shown and kept, also one past the end of a shorter book", async () => {
    mocks.bookInfo.mockResolvedValue(info(5));
    await show(4);
    // Pages are 400 px wide (the panel less its border): 800 px high with an 8 px gap.
    expect((query("book-pages") as HTMLDivElement).scrollTop).toBe(3 * 808);
    expect(mocks.setTab).not.toHaveBeenCalled();
    act(() => root.unmount());
    root = createRoot(host);
    clearBookPagesForTests();
    await show(20);
    expect((query("book-pages") as HTMLDivElement).scrollTop).toBe(4 * 808);
    expect(mocks.setTab).not.toHaveBeenCalled();
  });

  test("a drawn box that cannot be read says why; a book gone meanwhile leads to Open again", async () => {
    mocks.bookInfo.mockResolvedValue(info(1));
    await show();
    await act(async () => (query("book-select-diagram") as HTMLButtonElement).click());
    const layer = query("book-select-layer") as HTMLDivElement;
    layer.setPointerCapture = () => {};
    const drag = async () => {
      await act(async () => {
        layer.dispatchEvent(
          new PointerEvent("pointerdown", { bubbles: true, clientX: 10, clientY: 10 }),
        );
      });
      await act(async () => {
        layer.dispatchEvent(
          new PointerEvent("pointerup", { bubbles: true, clientX: 300, clientY: 300 }),
        );
      });
      await act(async () => {});
    };
    mocks.bookRecognizeRegion.mockRejectedValueOnce(new Error("damaged"));
    await drag();
    expect(mocks.bookRecognizeRegion).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain("Book.Unreadable");
    mocks.bookRecognizeRegion.mockRejectedValueOnce(missing);
    await drag();
    expect(query("book-unavailable")).not.toBeNull();
  });

  test("a running box reading stops when the selection mode ends and when the panel goes away", async () => {
    mocks.bookInfo.mockResolvedValue(info(1));
    const signals: AbortSignal[] = [];
    mocks.bookRecognizeRegion.mockImplementation(
      (_handle: unknown, _page: number, _area: unknown, options: { signal: AbortSignal }) => {
        signals.push(options.signal);
        return new Promise(() => {});
      },
    );
    await show();
    const select = query("book-select-diagram") as HTMLButtonElement;
    const drawBox = async () => {
      const layer = query("book-select-layer") as HTMLDivElement;
      layer.setPointerCapture = () => {};
      await act(async () => {
        layer.dispatchEvent(
          new PointerEvent("pointerdown", { bubbles: true, clientX: 10, clientY: 10 }),
        );
      });
      await act(async () => {
        layer.dispatchEvent(
          new PointerEvent("pointerup", { bubbles: true, clientX: 300, clientY: 300 }),
        );
      });
    };
    await act(async () => select.click());
    await drawBox();
    expect(signals[0]!.aborted).toBe(false);
    await act(async () => select.click());
    expect(signals[0]!.aborted).toBe(true);
    await act(async () => select.click());
    await drawBox();
    expect(signals[1]!.aborted).toBe(false);
    act(() => root.unmount());
    root = createRoot(host);
    expect(signals[1]!.aborted).toBe(true);
  });

  test("Select diagram shows its hint and turns the outlines into a drawing layer", async () => {
    mocks.bookInfo.mockResolvedValue(info(1));
    await show();
    await act(async () => (query("book-select-diagram") as HTMLButtonElement).click());
    expect(query("book-select-hint")?.textContent).toBe("Book.SelectDiagramHint");
    expect(query("book-select-layer")).not.toBeNull();
    expect(query("book-diagram")).toBeNull();
  });

  test("Analyse puts a new unsaved game from the position on this tab, keeping its book", async () => {
    await openDialog();
    await act(async () => (query("mock-analyse") as HTMLButtonElement).click());
    expect(mocks.replaceTabGame).toHaveBeenCalledTimes(1);
    const call = mocks.replaceTabGame.mock.calls[0]![0];
    expect(call.owner.value).toBe("tab-1");
    expect(call.tree.root.fen).toBe("4k3/8/8/8/8/8/8/4K3 b - - 0 1");
    expect(call.successor(mocks.tab.current)).toEqual({
      name: "Manual",
      gameOrigin: { kind: "none" },
    });
    await act(async () => {});
    expect(query("mock-dialog")).toBeNull();
  });

  test("unsaved changes are asked about first; cancelling keeps the dialog, discarding replaces", async () => {
    dirty = true;
    await openDialog();
    await act(async () => (query("mock-analyse") as HTMLButtonElement).click());
    expect(mocks.replaceTabGame).not.toHaveBeenCalled();
    expect(query("mock-confirm")).not.toBeNull();
    // The question speaks of a new analysis: the tab stays open.
    expect(mocks.confirm.current!.pendingClose).toMatchObject({ intent: "newAnalysis" });
    await act(async () => mocks.confirm.current!.onCancel!());
    expect(query("mock-confirm")).toBeNull();
    expect(query("mock-dialog")).not.toBeNull();
    await act(async () => (query("mock-analyse") as HTMLButtonElement).click());
    await act(async () => mocks.confirm.current!.onDiscard!());
    expect(mocks.replaceTabGame).toHaveBeenCalledTimes(1);
  });

  describe("how the pages are shown", () => {
    // The panel's room is 402 × 600 and a page twice as high as wide, so a whole page is 292 × 584.
    const WHOLE = { width: 292, height: 584 };
    const pages = () => [...document.querySelectorAll<HTMLElement>("[data-book-page]")];
    const scroller = () => query("book-pages") as HTMLDivElement;
    const button = (label: string) =>
      document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    const book = () => mocks.tab.current!.book!;

    /** The tab as the workspace would keep it, so a turned page and a chosen view come back. */
    function keepTab() {
      mocks.setTab.mockImplementation((update: (tab: Tab) => Tab) => {
        mocks.tab.current = update(mocks.tab.current!);
        return true;
      });
    }
    /** A scroll as the browser makes it: the position, then its event. */
    async function scrollTo({ left, top }: { left?: number; top?: number }) {
      await act(async () => {
        if (left !== undefined) scroller().scrollLeft = left;
        if (top !== undefined) scroller().scrollTop = top;
        scroller().dispatchEvent(new Event("scroll"));
      });
      await draw();
    }
    let now = 10_000;
    async function wheel(deltaY: number, init: WheelEventInit = {}, pause = 1000) {
      now += pause;
      const event = new WheelEvent("wheel", { deltaY, cancelable: true, bubbles: true, ...init });
      Object.defineProperty(event, "timeStamp", { value: now });
      await act(async () => void scroller().dispatchEvent(event));
      await draw();
      return event;
    }

    afterEach(() => {
      mocks.box = { width: 402, height: 600 };
    });
    beforeEach(() => {
      keepTab();
      mocks.bookInfo.mockResolvedValue(info(5));
      Object.defineProperty(window, "devicePixelRatio", { value: 1, configurable: true });
    });

    test("a book without a view of its own opens as one whole page and keeps that view", async () => {
      await show(3, null);
      expect(pages().map((element) => element.dataset.bookPage)).toEqual(["3"]);
      expect(pages()[0]!.style).toMatchObject({
        width: `${WHOLE.width}px`,
        height: `${WHOLE.height}px`,
      });
      expect(scroller().style.overflow).toBe("hidden");
      expect(book()).toEqual({ handle, page: 3, view: { fit: "page", zoom: 1 } });
    });

    test("a new book starts in the view the player used last", async () => {
      store.set(bookViewAtom, { fit: "width", zoom: 1.5 });
      await show(1, null);
      expect(scroller().dataset.fit).toBe("width");
      expect(book().view).toEqual({ fit: "width", zoom: 1.5 });
    });

    test("a notch of the wheel turns one whole page, never past the ends", async () => {
      await show(4, { fit: "page", zoom: 1 });
      await wheel(120);
      expect(book().page).toBe(5);
      expect(pages().map((element) => element.dataset.bookPage)).toEqual(["5"]);
      await wheel(120);
      expect(book().page).toBe(5);
      await wheel(-120);
      expect(book().page).toBe(4);
    });

    test("a page larger than the panel scrolls first and turns at its edge", async () => {
      await show(2, { fit: "page", zoom: 2 });
      const element = scroller();
      expect(element.style.overflow).toBe("auto");
      Object.defineProperty(element, "clientHeight", { value: 600, configurable: true });
      Object.defineProperty(element, "scrollHeight", { value: 1184, configurable: true });
      element.scrollTop = 100;
      expect((await wheel(120)).defaultPrevented).toBe(false);
      expect(book().page).toBe(2);
      element.scrollTop = 584;
      await wheel(120, {}, 50);
      expect(book().page).toBe(2);
      await wheel(120);
      expect(book().page).toBe(3);
      expect(element.scrollTop).toBe(0);
      await wheel(-120);
      expect(book().page).toBe(2);
      // Turned back, the page is entered at its end.
      expect(element.scrollTop).toBe(1184);
    });

    test("Ctrl or Cmd with the wheel zooms around the pointer and holds the webview's own zoom back", async () => {
      await show(1, { fit: "page", zoom: 1 });
      // The page's middle: 55 px of room on the left, 8 px above.
      const event = await wheel(-120, { ctrlKey: true, clientX: 201, clientY: 300 });
      expect(event.defaultPrevented).toBe(true);
      const width = Number.parseFloat(pages()[0]!.style.width);
      expect(width / WHOLE.width).toBeCloseTo(1.197, 2);
      // The middle of the larger page is still under the pointer.
      expect(scroller().scrollTop).toBeCloseTo(8 + width - 300, 0);
      expect(book().page).toBe(1);
      await wheel(120, { metaKey: true });
      expect(pages()[0]!.style.width).toBe(`${WHOLE.width}px`);
    });

    test("another width of the panel keeps the list at its place in the book", async () => {
      await show(3);
      mocks.box = { width: 602, height: 600 };
      mocks.tab.current = { ...mocks.tab.current! };
      await draw();
      // Pages are 600 px wide now, so 1200 px high.
      expect(scroller().scrollTop).toBe(2 * 1208);
      expect(book().page).toBe(3);
    });

    test("a panel made wider does not shift the next zoom off the middle", async () => {
      await show(1, { fit: "page", zoom: 2 });
      mocks.box = { width: 1002, height: 600 };
      mocks.tab.current = { ...mocks.tab.current! };
      await draw();
      // The page fits sideways now, so the browser itself goes back to 0.
      await scrollTo({ left: 0 });
      await act(async () => button("Book.ZoomIn").click());
      expect(scroller().scrollLeft).toBe(0);
    });

    test("a narrower panel keeps the middle of a zoomed page in the middle", async () => {
      await show(1, { fit: "page", zoom: 2 });
      const middle = () =>
        scroller().scrollLeft +
        mocks.box.width / 2 -
        8 -
        Number.parseFloat(pages()[0]!.style.width) / 2;
      expect(middle()).toBeCloseTo(0, 5);
      mocks.box = { width: 250, height: 600 };
      mocks.tab.current = { ...mocks.tab.current! };
      await draw();
      expect(pages()[0]!.style.width).toBe("468px");
      expect(middle()).toBeCloseTo(0, 5);
    });

    test("+ keeps the middle of the page in the middle", async () => {
      await show(1, { fit: "page", zoom: 1.5 });
      await act(async () => button("Book.ZoomIn").click());
      // 584 px wide with 8 px around it, in a room of 402 px.
      expect(scroller().scrollLeft).toBe(8 + 292 - 201);
    });

    test("a wheel past the largest zoom leaves nothing behind for the next change", async () => {
      await show(1, { fit: "page", zoom: 4 });
      await wheel(-120, { ctrlKey: true, clientX: 0, clientY: 0 });
      await scrollTo({ left: 500 });
      await act(async () => button("Book.ZoomOut").click());
      // The middle of the view's top, not the pointer's corner, is what stays.
      const middle = (500 + 201 - 8) / (4 * WHOLE.width);
      expect(scroller().scrollLeft).toBeCloseTo(8 + middle * 3 * WHOLE.width - 201, 0);
    });

    test("smaller zooms keep the place the browser has already scrolled away from", async () => {
      await show(1, { fit: "page", zoom: 4 });
      const element = scroller();
      // As far as the page with its 8 px around it can be scrolled in the panel of 402 x 600.
      const end = (side: "width" | "height") =>
        Math.max(0, Number.parseFloat(pages()[0]!.style[side]) + 16 - mocks.box[side]);
      for (const [name, side] of [
        ["scrollLeft", "width"],
        ["scrollTop", "height"],
      ] as const) {
        let value = element[name];
        Object.defineProperty(element, name, {
          configurable: true,
          get: () => (value = Math.min(value, end(side))),
          set: (next: number) => (value = Math.min(Math.max(0, next), end(side))),
        });
      }
      const toCorner = () => [end("width") - element.scrollLeft, end("height") - element.scrollTop];
      await scrollTo({ left: 10_000, top: 10_000 });
      expect(toCorner()).toEqual([0, 0]);
      // Twice without a scroll event between them: the second starts where the first one led.
      for (const width of ["876px", "730px"]) {
        await act(async () => button("Book.ZoomOut").click());
        expect(pages()[0]!.style.width).toBe(width);
        expect(toCorner()).toEqual([0, 0]);
      }
    });

    test("a zoom keeps the place of the zoom before it, and the start of a page just turned to", async () => {
      await show(1, { fit: "page", zoom: 1.5 });
      const element = scroller();
      await scrollTo({ top: 8 + 438 });
      await act(async () => button("Book.ZoomIn").click());
      expect(element.scrollTop).toBeCloseTo(8 + 584, 5);
      await act(async () => button("Book.ZoomIn").click());
      expect(element.scrollTop).toBeCloseTo(8 + 730, 5);
      await act(async () => button("Book.NextPage").click());
      await draw();
      expect(book().page).toBe(2);
      expect(element.scrollTop).toBe(0);
      await act(async () => button("Book.ZoomIn").click());
      expect(element.scrollTop).toBe(0);
    });

    describe("low pages in the list", () => {
      // Double pages: 400 px wide, 283.7 px high with an 8 px gap, so two and a bit are in view.
      const RATIO = 1.41;
      const step = 400 / RATIO + 8;
      const numberField = () => query("book-page-number") as HTMLInputElement;

      /** Lets the list scroll as far as its content goes, in whole pixels, as a browser does. */
      function scrollLikeABrowser() {
        const tops = new WeakMap<Element, number>();
        const inReach = (element: Element, value: number) => {
          let content = 0;
          for (const child of element.children) {
            const { height, marginBottom } = (child as HTMLElement).style;
            content += Number.parseFloat(height) + (Number.parseFloat(marginBottom) || 0);
          }
          const end = Math.max(0, content - mocks.box.height);
          return Math.floor(Math.min(Math.max(0, value), end));
        };
        const write = vi.spyOn(Element.prototype, "scrollTop", "set");
        const read = vi.spyOn(Element.prototype, "scrollTop", "get");
        write.mockImplementation(function (this: Element, value: number) {
          tops.set(this, inReach(this, value));
        });
        read.mockImplementation(function (this: Element) {
          return inReach(this, tops.get(this) ?? 0);
        });
        return () => {
          write.mockRestore();
          read.mockRestore();
        };
      }
      let restore = () => {};
      beforeEach(() => {
        mocks.bookInfo.mockResolvedValue({ ...info(0), pageRatios: Array(30).fill(RATIO) });
        mocks.box = { width: 402, height: 1000 };
        restore = scrollLikeABrowser();
      });
      afterEach(() => restore());

      /** The event the browser sends after the list moved itself. */
      const settle = () => scrollTo({});
      const reopen = async (stored: number) => {
        act(() => root.unmount());
        root = createRoot(host);
        await show(stored);
        await settle();
      };

      test("opening at a page, the last ones too, shows its number and stores no other", async () => {
        for (const stored of [3, 29, 30]) {
          mocks.setTab.mockClear();
          await reopen(stored);
          expect(numberField().value).toBe(String(stored));
          expect(mocks.setTab).not.toHaveBeenCalled();
        }
      });

      test("Next and Previous go one page each, up to the last", async () => {
        await show(26);
        await settle();
        const seen = [];
        for (const label of [...Array(4).fill("Book.NextPage"), "Book.PreviousPage"]) {
          await act(async () => button(label).click());
          await settle();
          seen.push(book().page);
        }
        expect(seen).toEqual([27, 28, 29, 30, 29]);
      });

      test("scrolling moves on by what is in view, and to the last page at the end", async () => {
        await show(5);
        await settle();
        await scrollTo({ top: 4 * step + 30 });
        expect(book().page).toBe(6);
        await scrollTo({ top: 30 * step });
        expect(book().page).toBe(30);
      });

      test("another zoom, width or height of the panel is no scrolling and keeps the page", async () => {
        await show(5);
        await settle();
        const kept = async () => {
          mocks.tab.current = { ...mocks.tab.current! };
          await draw();
          await settle();
          expect(numberField().value).toBe("5");
        };
        mocks.setTab.mockClear();
        for (const label of ["Book.ZoomOut", "Book.ZoomOut", "Book.ZoomIn"]) {
          await act(async () => button(label).click());
          await kept();
        }
        mocks.box = { width: 302, height: 1000 };
        await kept();
        mocks.box = { width: 302, height: 1400 };
        await kept();
        expect(book().page).toBe(5);
      });

      test("a panel made higher near the end, where it must scroll back, keeps the page", async () => {
        await show(28);
        await settle();
        const before = scroller().scrollTop;
        mocks.box = { width: 402, height: 1400 };
        mocks.tab.current = { ...mocks.tab.current! };
        await draw();
        await settle();
        expect(scroller().scrollTop).toBeLessThan(before);
        expect(numberField().value).toBe("28");
      });

      test("every page in view loads, however many there are", async () => {
        const stopped: number[] = [];
        mocks.bookRenderPage.mockImplementation(
          (_handle: unknown, n: number, { signal }: { signal: AbortSignal }) =>
            new Promise(() => signal.addEventListener("abort", () => stopped.push(n))),
        );
        await show(10, { fit: "width", zoom: 0.5 });
        await settle();
        // 200 px wide and 149.8 px high with the gap, so pages 10 to 16 are in view.
        const asked = mocks.bookRenderPage.mock.calls.map((call) => call[1] as number);
        expect(asked).toEqual(expect.arrayContaining([10, 11, 12, 13, 14, 15, 16]));
        expect(stopped).toEqual([]);
      });
    });

    test("the list keeps the zoomed point under the pointer", async () => {
      await show(3);
      const top = 2 * 808;
      expect(scroller().scrollTop).toBe(top);
      await wheel(-120, { ctrlKey: true, clientX: 0, clientY: 400 });
      const height = Number.parseFloat(pages()[0]!.style.height);
      expect(height).toBeGreaterThan(900);
      // Half of page 3 was at the pointer, and still is.
      expect(scroller().scrollTop).toBeCloseTo(2 * (height + 8) + height / 2 - 400, 0);
      expect(scroller().style.overflowX).toBe("auto");
    });

    test("− and + walk the levels and are off at the ends; a fit brings its own size back", async () => {
      await show(1, { fit: "page", zoom: 3 });
      await act(async () => button("Book.ZoomIn").click());
      expect(button("Book.ZoomIn").disabled).toBe(true);
      await act(async () => button("Book.FitPage").click());
      expect(pages()[0]!.style.width).toBe(`${WHOLE.width}px`);
      expect(button("Book.FitPage").getAttribute("aria-pressed")).toBe("true");
      await act(async () => button("Book.ZoomOut").click());
      expect(Number.parseFloat(pages()[0]!.style.width)).toBeCloseTo(WHOLE.width * 0.8, 3);
    });

    test("the page stays the same when the view changes", async () => {
      await show(3, { fit: "page", zoom: 1 });
      await act(async () => button("Book.FitWidth").click());
      await draw();
      expect(scroller().dataset.fit).toBe("width");
      expect(scroller().scrollTop).toBe(2 * 808);
      await act(async () => button("Book.FitPage").click());
      await draw();
      expect(pages().map((element) => element.dataset.bookPage)).toEqual(["3"]);
    });

    test("a zoom is stored when it settles, and at once when the page or the panel goes away", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        await show(1, { fit: "page", zoom: 1 });
        await act(async () => button("Book.ZoomIn").click());
        expect(book().view?.zoom).toBe(1);
        await act(async () => void vi.advanceTimersByTime(300));
        expect(book().view?.zoom).toBe(1.25);
        expect(store.get(bookViewAtom)).toEqual({ fit: "page", zoom: 1.25 });
        await act(async () => button("Book.ZoomIn").click());
        await act(async () => void window.dispatchEvent(new Event("pagehide")));
        expect(book().view?.zoom).toBe(1.5);
        expect(store.get(recentBooksAtom)).toMatchObject([{ view: { fit: "page", zoom: 1.5 } }]);
        await act(async () => button("Book.ZoomIn").click());
        // `settleBeforeExit` sends this one, before the last write to the durable store at exit.
        await act(async () => void window.dispatchEvent(new Event("beforeunload")));
        expect(book().view?.zoom).toBe(2);
        await act(async () => button("Book.ZoomOut").click());
        act(() => root.unmount());
        root = createRoot(host);
        expect(book().view?.zoom).toBe(1.5);
        // The recent list too, although the panel never rendered again.
        expect(store.get(recentBooksAtom)).toMatchObject([{ view: { fit: "page", zoom: 1.5 } }]);
      } finally {
        vi.useRealTimers();
      }
    });

    test("only a page drawn larger than its picture gets a sharp one, over the ordinary", async () => {
      await show(1, { fit: "page", zoom: 1 });
      expect(mocks.bookRenderSharpPage).not.toHaveBeenCalled();
      act(() => root.unmount());
      root = createRoot(host);
      await show(1, { fit: "page", zoom: 4 });
      expect(mocks.bookRenderSharpPage).toHaveBeenCalledTimes(1);
      expect(mocks.bookRenderSharpPage.mock.calls[0]!.slice(0, 2)).toEqual([handle, 1]);
      expect(pages()[0]!.querySelectorAll("img")).toHaveLength(2);
      expect(query("book-sharp-page")!.getAttribute("src")).toContain("SHARP");
      // Two pages on, the first page's large picture is let go and asked for again on return.
      for (const page of [3, 1]) {
        mocks.tab.current = { ...mocks.tab.current!, book: { ...book(), page } };
        await draw();
      }
      expect(mocks.bookRenderSharpPage.mock.calls.map((call) => call[1])).toEqual([1, 3, 1]);
    });

    test("a page whose sharp picture fails stays readable and is not asked for again", async () => {
      mocks.bookRenderSharpPage.mockRejectedValue(missing);
      await show(1, { fit: "page", zoom: 4 });
      await draw();
      expect(mocks.bookRenderSharpPage).toHaveBeenCalledTimes(1);
      expect(query("book-unavailable")).toBeNull();
      expect(pages()[0]!.querySelectorAll("img")).toHaveLength(1);
    });
  });

  describe("finding the way in the book", () => {
    const button = (label: string) =>
      document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    const type = async (text: string) => {
      const field = query("book-search-field") as HTMLInputElement;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          field,
          text,
        );
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    const settle = async () => {
      await act(async () => void vi.advanceTimersByTime(300));
      await act(async () => {});
      await draw();
    };
    const hit = (page: number) => ({ page, areas: [{ x0: 100, y0: 500, x1: 300, y1: 520 }] });
    const shownPage = () => document.querySelector<HTMLElement>("[data-book-page]")!.dataset;
    const status = () => query("book-search-status")?.textContent;

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      mocks.bookInfo.mockResolvedValue(info(9));
      mocks.bookContents.mockReset();
      mocks.bookSearch.mockReset();
      mocks.setTab.mockImplementation((update: (tab: Tab) => Tab) => {
        mocks.tab.current = update(mocks.tab.current!);
        return true;
      });
    });
    afterEach(() => vi.useRealTimers());

    test("the open book is remembered with its page and view", async () => {
      await show(3, { fit: "page", zoom: 1 });
      expect(store.get(recentBooksAtom)).toMatchObject([
        { handle, title: "Manual", page: 3, pageCount: 9, view: { fit: "page", zoom: 1 } },
      ]);
      await act(async () => button("Book.NextPage").click());
      await draw();
      expect(store.get(recentBooksAtom)).toMatchObject([{ page: 4 }]);
    });

    test("a search starts at the page in view, steps through the hits and marks them", async () => {
      await show(4, { fit: "page", zoom: 1 });
      await act(async () => button("Book.Search.Open").click());
      mocks.bookSearch.mockResolvedValue({
        hits: [hit(2), hit(6), hit(6)],
        more: false,
        hasText: true,
        unsearchedPages: 0,
      });
      await type("rook");
      expect(mocks.bookSearch).not.toHaveBeenCalled();
      await settle();
      expect(mocks.bookSearch.mock.calls[0]!.slice(0, 3)).toEqual([handle, "rook", 4]);
      expect(shownPage().bookPage).toBe("6");
      expect(status()).toBe('Book.Search.Position:{"current":2,"total":3}');
      const marks = [...document.querySelectorAll<HTMLElement>('[data-testid="book-mark"]')];
      expect(marks.map((mark) => mark.dataset.current)).toEqual(["true", undefined]);
      expect(marks[0]!.style.left).toBe("10%");
      await act(async () => button("Book.Search.Next").click());
      await act(async () => button("Book.Search.Next").click());
      await draw();
      expect(shownPage().bookPage).toBe("2");
      await act(async () => button("Book.Search.Previous").click());
      await draw();
      expect(shownPage().bookPage).toBe("6");
      const press = (key: string, init: KeyboardEventInit = {}) =>
        act(async () => {
          query("book-search-field")!.dispatchEvent(
            new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
          );
        });
      await press("Enter", { shiftKey: true });
      await draw();
      expect(status()).toBe('Book.Search.Position:{"current":2,"total":3}');
      await press("Enter");
      expect(status()).toBe('Book.Search.Position:{"current":3,"total":3}');
      await press("Escape");
      await draw();
      expect(query("book-search-field")).toBeNull();
      expect(query("book-mark")).toBeNull();
    });

    test("a longer text starts from where the player read, not from where the shorter one led", async () => {
      mocks.bookInfo.mockResolvedValue(info(400));
      await show(300, { fit: "page", zoom: 1 });
      await act(async () => button("Book.Search.Open").click());
      const answer = (...pages: number[]) =>
        mocks.bookSearch.mockResolvedValueOnce({
          hits: pages.map(hit),
          more: false,
          hasText: true,
          unsearchedPages: 0,
        });
      const askedFrom = () => mocks.bookSearch.mock.calls.at(-1)![2];
      answer(2);
      await type("lu");
      await settle();
      expect(shownPage().bookPage).toBe("2");
      answer(5, 310);
      await type("lucena");
      await settle();
      expect(askedFrom()).toBe(300);
      expect(shownPage().bookPage).toBe("310");
      // A page the player turns to is where they read, and so is a match they step to.
      await act(async () => button("Book.NextPage").click());
      await draw();
      answer(5, 320);
      await type("rook");
      await settle();
      expect(askedFrom()).toBe(311);
      await act(async () => button("Book.Search.Next").click());
      await draw();
      expect(shownPage().bookPage).toBe("5");
      answer(7);
      await type("rooks");
      await settle();
      expect(askedFrom()).toBe(5);
      expect(shownPage().bookPage).toBe("7");
      // Opened again, the search starts at the page in view.
      await act(async () => button("Book.Search.Close").click());
      await act(async () => button("Book.Search.Open").click());
      answer(8);
      await type("pawn");
      await settle();
      expect(askedFrom()).toBe(7);
    });

    test("in the list too, a longer text starts from where the player read", async () => {
      mocks.bookInfo.mockResolvedValue(info(400));
      await show(300, LIST);
      await act(async () => button("Book.Search.Open").click());
      const search = async (text: string, page: number) => {
        mocks.bookSearch.mockResolvedValueOnce({
          hits: [hit(page)],
          more: false,
          hasText: true,
          unsearchedPages: 0,
        });
        await type(text);
        await settle();
        expect(mocks.tab.current!.book!.page).toBe(page);
        return mocks.bookSearch.mock.calls.at(-1)![2];
      };
      expect(await search("lu", 2)).toBe(300);
      expect(await search("lucena", 310)).toBe(300);
      await act(async () => button("Book.NextPage").click());
      await draw();
      expect(await search("rook", 320)).toBe(311);
    });

    test.each([
      { turn: "Book.PreviousPage", led: 5, current: 4 },
      // No match lies ahead: on from the front of the book.
      { turn: "Book.NextPage", led: 2, current: 3 },
    ])("$turn during a cut search leads to the nearest match", async ({ turn, led, current }) => {
      await show(6, { fit: "page", zoom: 1 });
      await act(async () => button("Book.Search.Open").click());
      let answer!: (found: unknown) => void;
      mocks.bookSearch.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      await type("rook");
      await settle();
      for (let turns = 0; turns < 3; turns++) {
        await act(async () => button(turn).click());
        await draw();
      }
      answer({
        hits: [hit(7), hit(8), hit(2), hit(5)],
        more: true,
        hasText: true,
        unsearchedPages: 0,
      });
      await settle();
      expect(shownPage().bookPage).toBe(String(led));
      expect(status()).toBe(`Book.Search.PositionOfMore:{"current":${current},"total":4}`);
    });

    test("names the pages that hold no text beside the result", async () => {
      await show(1, { fit: "page", zoom: 1 });
      await act(async () => button("Book.Search.Open").click());
      const notice = () => query("book-search-unsearched")?.textContent;
      const search = async (text: string, found: object) => {
        mocks.bookSearch.mockResolvedValueOnce({ hits: [], more: false, ...found });
        await type(text);
        await settle();
      };
      await search("aaa", { hasText: true, unsearchedPages: 9 });
      expect(status()).toBe("Book.Search.NoHits");
      expect(notice()).toBe('Book.Search.Unsearched:{"count":9}');
      await search("bbb", { hasText: true, unsearchedPages: 0 });
      expect(notice()).toBeUndefined();
      // A scan says so for the whole book.
      await search("ccc", { hasText: false, unsearchedPages: 9 });
      expect(status()).toBe("Book.Search.NoText");
      expect(notice()).toBeUndefined();
    });

    test("a newer text ends the search before it, whose answer is dropped", async () => {
      await show(1, { fit: "page", zoom: 1 });
      await act(async () => button("Book.Search.Open").click());
      const asked: { signal: AbortSignal; resolve: (found: unknown) => void }[] = [];
      mocks.bookSearch.mockImplementation(
        (_handle: unknown, _query: string, _from: number, { signal }: { signal: AbortSignal }) =>
          new Promise((resolve) => asked.push({ signal, resolve })),
      );
      await type("ro");
      await type("roo");
      await settle();
      expect(asked).toHaveLength(1);
      await type("rook");
      expect(asked[0]!.signal.aborted).toBe(true);
      asked[0]!.resolve({ hits: [hit(9)], more: false, hasText: true, unsearchedPages: 0 });
      await settle();
      expect(shownPage().bookPage).toBe("1");
      expect(status()).toBeUndefined();
      act(() => root.unmount());
      root = createRoot(host);
      expect(asked[1]!.signal.aborted).toBe(true);
    });

    test("says when nothing is found, when the book is a scan, when there is more, and why it failed", async () => {
      await show(1, { fit: "page", zoom: 1 });
      await act(async () => button("Book.Search.Open").click());
      mocks.bookSearch.mockResolvedValueOnce({
        hits: [],
        more: false,
        hasText: true,
        unsearchedPages: 0,
      });
      await type("aaa");
      await settle();
      expect(status()).toBe("Book.Search.NoHits");
      mocks.bookSearch.mockResolvedValueOnce({
        hits: [],
        more: false,
        hasText: false,
        unsearchedPages: 0,
      });
      await type("bbb");
      await settle();
      expect(status()).toBe("Book.Search.NoText");
      mocks.bookSearch.mockResolvedValueOnce({
        hits: [hit(1)],
        more: true,
        hasText: true,
        unsearchedPages: 0,
      });
      await type("ccc");
      await settle();
      expect(status()).toContain("Book.Search.PositionOfMore");
      mocks.bookSearch.mockRejectedValueOnce(new Error("damaged"));
      await type("ddd");
      await settle();
      expect(document.querySelector('[role="search"] [role="alert"]')!.textContent).toContain(
        "Book.Unreadable",
      );
      mocks.bookSearch.mockRejectedValueOnce(missing);
      await type("eee");
      await settle();
      expect(query("book-unavailable")).not.toBeNull();
    });

    test("the contents are read once, mark the chapter in view and lead to a page", async () => {
      await show(4, { fit: "page", zoom: 1 });
      mocks.bookContents.mockResolvedValue([
        { level: 1, page: 2, title: "Rook endings" },
        { level: 2, page: 3, title: "Lucena" },
        { level: 1, page: 7, title: "Queen endings" },
      ]);
      const open = async () => {
        await act(async () => button("Book.Contents.Title").click());
        await act(async () => {});
      };
      const entries = () => [
        ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
      ];
      await open();
      expect(entries().map((entry) => entry.textContent)).toEqual([
        "Rook endings2",
        "Lucena3",
        "Queen endings7",
      ]);
      expect(entries().map((entry) => entry.getAttribute("aria-current"))).toEqual([
        null,
        "true",
        null,
      ]);
      await act(async () => entries()[2]!.click());
      await draw();
      expect(shownPage().bookPage).toBe("7");
      await open();
      expect(mocks.bookContents).toHaveBeenCalledTimes(1);
    });

    test("contents of a book that went away lead to Open again, and closing ends their reading", async () => {
      await show(1, { fit: "page", zoom: 1 });
      let signal!: AbortSignal;
      mocks.bookContents.mockImplementationOnce(
        (_handle: unknown, options: { signal: AbortSignal }) => {
          signal = options.signal;
          return new Promise(() => {});
        },
      );
      await act(async () => button("Book.Contents.Title").click());
      expect(signal.aborted).toBe(false);
      await act(async () => button("Book.Contents.Title").click());
      expect(signal.aborted).toBe(true);
      mocks.bookContents.mockRejectedValueOnce(missing);
      await act(async () => button("Book.Contents.Title").click());
      await act(async () => {});
      expect(query("book-unavailable")).not.toBeNull();
    });

    test("a book without contents says so; a failed reading can be repeated", async () => {
      await show(1, { fit: "page", zoom: 1 });
      mocks.bookContents.mockRejectedValueOnce(new Error("damaged")).mockResolvedValueOnce([]);
      await act(async () => button("Book.Contents.Title").click());
      await act(async () => {});
      const dialog = () => document.querySelector('[role="dialog"]')!;
      expect(dialog().textContent).toContain("Book.Unreadable");
      await act(async () => dialog().querySelector("button")!.click());
      await act(async () => {});
      expect(dialog().textContent).toContain("Book.Contents.Empty");
    });
  });

  describe("the book's moves", () => {
    const target = { connection: "conn-1", model: "vision-1" };
    const lowPage = (n: number): BookPage => ({
      picture: `data:image/jpeg;base64,${n}`,
      diagrams: [
        {
          area: { x0: 100, y0: 500, x1: 600, y1: 900 },
          placement: "8/8/8/8/8/8/8/8",
          confidence: 1,
        },
      ],
    });
    const readMoves = (signal = new AbortController().signal) =>
      (mocks.dialog.current!.readMoves as (...args: unknown[]) => Promise<unknown>)(
        target,
        "4k3/8/8/8/8/8/8/4K3 w - - 0 1",
        signal,
      );

    test("a diagram high on its page is read with that page alone", async () => {
      await openDialog(2);
      await expect(readMoves()).resolves.toBe("moves");
      expect(mocks.coachReadBookMoves).toHaveBeenCalledWith(
        {
          ...target,
          pages: ["data:image/jpeg;base64,1"],
          diagram: { x0: 100, y0: 100, x1: 600, y1: 400 },
          fen: "4k3/8/8/8/8/8/8/4K3 w - - 0 1",
        },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    });

    test("a diagram low on its page also sends the next page, from the pages already loaded", async () => {
      mocks.bookRenderPage.mockImplementation(async (_handle: unknown, n: number) => lowPage(n));
      await openDialog(3);
      mocks.bookRenderPage.mockClear();
      await readMoves();
      expect(mocks.coachReadBookMoves.mock.calls[0]![0].pages).toEqual([
        "data:image/jpeg;base64,1",
        "data:image/jpeg;base64,2",
      ]);
      expect(mocks.bookRenderPage).not.toHaveBeenCalled();
    });

    test("a next page that fails leaves one page; a book gone meanwhile leads to Open again", async () => {
      mocks.bookRenderPage.mockImplementation(async (_handle: unknown, n: number) => {
        if (n === 2) throw new Error("damaged");
        return lowPage(n);
      });
      await openDialog(2);
      await readMoves();
      expect(mocks.coachReadBookMoves.mock.calls[0]![0].pages).toHaveLength(1);
      mocks.bookRenderPage.mockImplementation(async (_handle: unknown, n: number) => {
        if (n === 2) throw missing;
        return lowPage(n);
      });
      let rejected: unknown;
      await act(async () => {
        rejected = await readMoves().catch((error: unknown) => error);
      });
      expect(rejected).toBeInstanceOf(BookReadError);
      expect((rejected as Error).message).toBe("Book.Unavailable");
      expect(mocks.coachReadBookMoves).toHaveBeenCalledTimes(1);
      expect(query("book-unavailable")).not.toBeNull();
    });

    test("a next page not loaded yet is rendered for the reading", async () => {
      mocks.bookRenderPage.mockImplementation(async (_handle: unknown, n: number) => lowPage(n));
      await openDialog(3);
      clearBookPagesForTests();
      const signal = new AbortController().signal;
      await readMoves(signal);
      expect(mocks.bookRenderPage).toHaveBeenLastCalledWith(handle, 2, { signal });
      expect(mocks.coachReadBookMoves.mock.calls[0]![0].pages).toEqual([
        "data:image/jpeg;base64,1",
        "data:image/jpeg;base64,2",
      ]);
    });

    test("Stop while the next page renders sends nothing and ends without a message", async () => {
      mocks.bookRenderPage.mockImplementation(async (_handle: unknown, n: number) => lowPage(n));
      await openDialog(2);
      clearBookPagesForTests();
      const controller = new AbortController();
      mocks.bookRenderPage.mockImplementation(
        (_handle: unknown, _n: number, options: { signal: AbortSignal }) =>
          new Promise((_resolve, reject) =>
            options.signal.addEventListener("abort", () =>
              reject({ tag: "backend-error", category: "cancelled", message: "cancelled" }),
            ),
          ),
      );
      const reading = readMoves(controller.signal).catch((error: unknown) => error);
      controller.abort();
      const rejected = await reading;
      expect(rejected).toBeInstanceOf(BookReadError);
      expect((rejected as Error).message).toBe("");
      expect(mocks.coachReadBookMoves).not.toHaveBeenCalled();
    });

    test("the moves read become the tab's new game, with unclear moves as comments", async () => {
      await openDialog();
      const tree = { root: { fen: "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1" } };
      mocks.parsePGN.mockResolvedValue(tree);
      await act(async () =>
        (mocks.dialog.current!.onAnalyseMoves as (moves: unknown) => void)({
          fen: "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1",
          unclearAtStart: [],
          line: [{ san: "e4", unclear: ["Qh9"], variations: [] }],
        }),
      );
      await act(async () => {});
      expect(mocks.parsePGN.mock.calls[0]![0]).toContain(
        '1. e4 {Book.UnclearMoves:"moves":"Qh9"} *',
      );
      expect(mocks.replaceTabGame).toHaveBeenCalledTimes(1);
      expect(mocks.replaceTabGame.mock.calls[0]![0].tree).toBe(tree);
    });

    test("closing the panel while the moves are parsed stops the parse and replaces nothing", async () => {
      await openDialog();
      let signal!: AbortSignal;
      let finish!: (tree: unknown) => void;
      mocks.parsePGN.mockImplementation(
        (_pgn: string, _fen: unknown, options: { signal: AbortSignal }) =>
          new Promise((resolve) => {
            signal = options.signal;
            finish = resolve;
          }),
      );
      await act(async () =>
        (mocks.dialog.current!.onAnalyseMoves as (moves: unknown) => void)({
          fen: "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1",
          unclearAtStart: [],
          line: [{ san: "e4", unclear: [], variations: [] }],
        }),
      );
      act(() => root.unmount());
      root = createRoot(host);
      expect(signal.aborted).toBe(true);
      await act(async () => finish({ root: { fen: "x" } }));
      expect(mocks.replaceTabGame).not.toHaveBeenCalled();
    });
  });
});
