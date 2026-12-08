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
  coachReadBookMoves: vi.fn(),
  parsePGN: vi.fn(),
  dialog: { current: null as null | Record<string, (...args: never[]) => unknown> },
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
