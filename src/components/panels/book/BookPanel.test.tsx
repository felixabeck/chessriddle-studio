import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { BookInfo, BookPage, PdfBookHandle } from "@/bindings";
import { installMatchMediaStub } from "@/tests/matchMedia";
import type { Tab } from "@/utils/tabs";

const mocks = vi.hoisted(() => ({
  bookInfo: vi.fn(),
  bookOpen: vi.fn(),
  bookRenderPage: vi.fn(),
  bookRecognizeRegion: vi.fn(),
  tab: { current: null as Tab | null },
  setTab: vi.fn(),
  replaceTabGame: vi.fn(),
  confirm: { current: null as null | { onCancel?: () => void; onDiscard?: () => void } },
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
    bookRecognizeRegion: mocks.bookRecognizeRegion,
  },
}));

vi.mock("@/state/tabScope", () => ({
  useOwnerTab: () => [mocks.tab.current, mocks.setTab],
}));

vi.mock("@mantine/hooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mantine/hooks")>()),
  useElementSize: () => ({ ref: { current: null }, width: 402, height: 600 }),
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

vi.mock("./BookDiagramDialog", () => ({
  BookDiagramDialog: ({
    onAnalyse,
    onClose,
  }: {
    onAnalyse: (fen: string) => void;
    onClose: () => void;
  }) => (
    <div data-testid="mock-dialog">
      <button
        type="button"
        data-testid="mock-analyse"
        onClick={() => onAnalyse("4k3/8/8/8/8/8/8/4K3 b - - 0 1")}
      />
      <button type="button" data-testid="mock-close" onClick={onClose} />
    </div>
  ),
}));

const { default: BookPanel } = await import("./BookPanel");
const { clearBookPagesForTests } = await import("@/state/bookPages");
const { TreeStateContext } = await import("@/components/common/TreeStateContext");
const { tabsAtom } = await import("@/state/atoms");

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

async function show(stored = 1) {
  mocks.tab.current = {
    name: "Manual",
    value: "tab-1",
    type: "analysis",
    gameOrigin: { kind: "none" },
    book: { handle, page: stored },
  };
  store.set(tabsAtom, [mocks.tab.current]);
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
  mocks.bookRecognizeRegion.mockReset();
  mocks.setTab.mockReset().mockReturnValue(true);
  mocks.replaceTabGame.mockReset().mockReturnValue({ kind: "committed", treeKey: "k" });
  mocks.confirm.current = null;
  dirty = false;
});

async function openDialog() {
  mocks.bookInfo.mockResolvedValue(info(1));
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
    const update = mocks.setTab.mock.calls[0]![0] as (tab: Tab) => Tab;
    expect(update(mocks.tab.current!).book).toEqual({
      handle: { id: { id: "book-2" }, kind: "pdfBook" },
      page: 12,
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

  test("other failures show the message with Try again", async () => {
    mocks.bookInfo.mockRejectedValueOnce(new Error("damaged")).mockResolvedValueOnce(info(2));
    await show();
    expect(query("book-failed")).not.toBeNull();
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
    expect(document.body.textContent).toContain("damaged");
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
    await act(async () => mocks.confirm.current!.onCancel!());
    expect(query("mock-confirm")).toBeNull();
    expect(query("mock-dialog")).not.toBeNull();
    await act(async () => (query("mock-analyse") as HTMLButtonElement).click());
    await act(async () => mocks.confirm.current!.onDiscard!());
    expect(mocks.replaceTabGame).toHaveBeenCalledTimes(1);
  });
});
