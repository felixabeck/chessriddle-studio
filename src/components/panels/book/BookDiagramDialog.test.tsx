import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { PositionReading } from "@/bindings";
import { CoachCommandError } from "@/platform/coach";
import { installMatchMediaStub } from "@/tests/matchMedia";

const CONNECTION = { handle: "conn-1", label: "Vision" };
const PICTURE = "data:image/jpeg;base64,AAAA";

const mocks = vi.hoisted(() => ({
  coachAvailable: vi.fn(),
  coachConnectionHandles: vi.fn(),
  coachReadPosition: vi.fn(),
  chosenConnection: { current: null as { handle: string; label: string } | null },
}));

vi.mock("@/platform/native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/native")>()),
  warn: vi.fn(async () => {}),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
    i18n: { language: "en-US" },
  }),
}));

vi.mock("@/components/panels/coach/AiModelSelection", () => ({
  useAiModelSelection: () => ({
    chosen: {
      connection: mocks.chosenConnection.current,
      model: mocks.chosenConnection.current ? { id: "vision-1", name: "Vision" } : null,
      effort: null,
    },
    reconnect: undefined,
  }),
  aiSelectionHint: () => null,
  AiModelButton: () => <div data-testid="mock-model-button" />,
}));

vi.mock("@/platform/tauri", () => ({
  tauri: {
    coachAvailable: mocks.coachAvailable,
    coachConnectionHandles: mocks.coachConnectionHandles,
    coachReadPosition: mocks.coachReadPosition,
  },
}));

vi.mock("@/components/boards/FreeBoardEditor", () => ({
  FreeBoardEditor: ({
    fen,
    onChange,
    belowBoard,
  }: {
    fen: string;
    onChange: (fen: string) => void;
    belowBoard?: React.ReactNode;
  }) => (
    <div data-testid="mock-free-board" data-fen={fen}>
      <input
        data-testid="mock-free-board-fen"
        value={fen}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
      {belowBoard}
    </div>
  ),
}));

const { BookDiagramDialog, BookReadError } = await import("./BookDiagramDialog");
const { bookPictureNoticeAcceptedAtom, pictureNoticeAcceptedAtom } = await import("@/state/coach");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

let host: HTMLDivElement;
let root: Root;
let store: ReturnType<typeof createStore>;
let reads: { resolve: (reading: PositionReading) => void; reject: (cause: unknown) => void }[];
const onAnalyse = vi.fn();
const onAnalyseMoves = vi.fn();
const readMoves = vi.fn();

async function show(placement: string, confidence = 0.99, analysing = false) {
  await act(async () =>
    root.render(
      <Provider store={store}>
        <MantineProvider env="test">
          <BookDiagramDialog
            diagram={{ placement, confidence, picture: PICTURE }}
            onClose={() => {}}
            onAnalyse={onAnalyse}
            readMoves={readMoves}
            onAnalyseMoves={onAnalyseMoves}
            analysing={analysing}
          />
        </MantineProvider>
      </Provider>,
    ),
  );
  await act(async () => {});
  await act(async () => {});
}

const query = (testId: string) => document.querySelector(`[data-testid="${testId}"]`);
const editorFen = () => query("mock-free-board")!.getAttribute("data-fen")!;
const analyse = () => query("book-diagram-analyse") as HTMLButtonElement;

async function click(element: Element | null) {
  expect(element).not.toBeNull();
  await act(async () => (element as HTMLElement).click());
  await act(async () => {});
}

async function chooseSide(color: "white" | "black") {
  await click(query("book-diagram-side")!.querySelector(`input[value="${color}"]`));
}

beforeEach(() => {
  localStorage.clear();
  store = createStore();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  reads = [];
  onAnalyse.mockReset();
  onAnalyseMoves.mockReset();
  readMoves.mockReset();
  mocks.coachAvailable.mockReset().mockResolvedValue(false);
  mocks.coachConnectionHandles.mockReset().mockResolvedValue([]);
  mocks.coachReadPosition.mockReset().mockImplementation(
    () =>
      new Promise<PositionReading>((resolve, reject) => {
        reads.push({ resolve, reject });
      }),
  );
  mocks.chosenConnection.current = null;
});

afterEach(async () => {
  for (const read of reads) read.reject(new CoachCommandError("cancelled"));
  await act(async () => {});
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = "";
});

describe("the book's diagram dialog", () => {
  test("no side is guessed: Analyse waits for one, then hands over the chosen FEN", async () => {
    await show("4k3/8/8/8/8/8/4P3/4K3");
    expect(query("book-diagram-choose-side")).not.toBeNull();
    expect(analyse().disabled).toBe(true);
    await chooseSide("black");
    expect(query("book-diagram-choose-side")).toBeNull();
    expect(analyse().disabled).toBe(false);
    await click(analyse());
    expect(onAnalyse).toHaveBeenCalledWith("4k3/8/8/8/8/8/4P3/4K3 b - - 0 1");
  });

  test("the missing side is marked, named beside the action and hinted on every action it holds back", async () => {
    mocks.coachAvailable.mockResolvedValue(true);
    mocks.coachConnectionHandles.mockResolvedValue([CONNECTION.handle]);
    mocks.chosenConnection.current = CONNECTION;
    await show("4k3/8/8/8/8/8/4P3/4K3");
    const actions = ["book-diagram-analyse", "book-diagram-analyse-moves"].map((id) => query(id)!);
    const side = query("book-diagram-side")!;
    expect(side.hasAttribute("data-missing")).toBe(true);
    expect(document.getElementById(side.getAttribute("aria-labelledby")!)!.textContent).toBe(
      "Book.Dialog.WhoMoves",
    );
    expect(query("book-diagram-choose-side")!.textContent).toBe("Book.Dialog.ChooseSide");
    for (const action of actions) {
      // The hint hangs on the enabled wrapper: a disabled button may get no pointer events.
      expect(action.parentElement!.getAttribute("data-tooltip")).toBe("Book.Dialog.ChooseSide");
      expect(action.getAttribute("aria-description")).toBe("Book.Dialog.ChooseSide");
    }
    await chooseSide("white");
    expect(query("book-diagram-side")!.hasAttribute("data-missing")).toBe(false);
    for (const action of actions) {
      expect(action.parentElement!.hasAttribute("data-tooltip")).toBe(false);
      expect(action.hasAttribute("aria-description")).toBe(false);
    }
  });

  test("a problem takes the reason's place in the line and in the hint", async () => {
    await show("8/8/8/8/8/8/8/4K3");
    expect(query("book-diagram-choose-side")).toBeNull();
    expect(analyse().getAttribute("aria-description")).toBe("Book.Dialog.Problem.Kings");
    expect(analyse().parentElement!.getAttribute("data-tooltip")).toBe("Book.Dialog.Problem.Kings");
  });

  test("castling shows only where the kings and rooks allow it", async () => {
    await show("4k3/8/8/8/8/8/8/4K2R");
    expect(document.querySelectorAll('input[type="checkbox"]')).toHaveLength(1);
    act(() => root.unmount());
    root = createRoot(host);
    await show("2k5/8/8/8/4K3/8/8/8");
    expect(document.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
  });

  test("the AI reading is a quiet action, and the moves say who reads them", async () => {
    mocks.coachAvailable.mockResolvedValue(true);
    mocks.coachConnectionHandles.mockResolvedValue([CONNECTION.handle]);
    mocks.chosenConnection.current = CONNECTION;
    await show("4k3/8/8/8/8/8/4P3/4K3");
    expect(query("book-diagram-read-ai")!.getAttribute("data-variant")).toBe("subtle");
    expect(query("book-diagram-moves")!.textContent).toContain(
      'Book.Dialog.MovesReadBy:{"connection":"Vision"}',
    );
  });

  test("a problem for either side shows at once, a side-dependent one only after the choice", async () => {
    await show("8/8/8/8/8/8/8/4K3");
    expect(query("book-diagram-problem")?.textContent).toBe("Book.Dialog.Problem.Kings");
    act(() => root.unmount());
    root = createRoot(host);
    // Black is in check: fine for Black to move, wrong for White.
    await show("4k3/4Q3/4K3/8/8/8/8/8");
    expect(query("book-diagram-problem")).toBeNull();
    await chooseSide("white");
    expect(query("book-diagram-problem")?.textContent).toBe("Book.Dialog.Problem.OppositeCheck");
    expect(analyse().disabled).toBe(true);
    await chooseSide("black");
    expect(query("book-diagram-problem")).toBeNull();
    expect(analyse().disabled).toBe(false);
  });

  test("castling is preset from the home squares and turning the board presets it again", async () => {
    // Printed from Black's side: the turned placement has kings and rooks at home.
    await show("R2K3R/8/8/8/8/8/8/r2k3r");
    expect(editorFen().split(" ")[2]).toBe("-");
    await click(query("book-diagram-turn"));
    expect(editorFen().split(" ")[0]).toBe("r3k2r/8/8/8/8/8/8/R3K2R");
    expect(editorFen().split(" ")[2]).toBe("KQkq");
  });

  test("a hard-to-read diagram asks for a check", async () => {
    await show("4k3/8/8/8/8/8/8/4K3", 0.4);
    expect(query("book-diagram-low-confidence")).not.toBeNull();
  });

  test("without the Coach the AI reading is not offered", async () => {
    await show("4k3/8/8/8/8/8/8/4K3");
    expect(query("book-diagram-ai")).toBeNull();
  });

  test("the AI reading asks the book's own notice first, sends no side while none is chosen, and its turn chooses one", async () => {
    mocks.coachAvailable.mockResolvedValue(true);
    mocks.coachConnectionHandles.mockResolvedValue([CONNECTION.handle]);
    mocks.chosenConnection.current = CONNECTION;
    // An acceptance of the lesson picture's notice does not count for the book.
    store.set(pictureNoticeAcceptedAtom, [CONNECTION.handle]);
    await show("8/8/8/8/8/8/8/8");
    await click(query("book-diagram-read-ai"));
    expect(mocks.coachReadPosition).not.toHaveBeenCalled();
    const accept = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Book.Notice.Accept",
    );
    await click(accept ?? null);
    expect(store.get(bookPictureNoticeAcceptedAtom)).toContain(CONNECTION.handle);
    expect(mocks.coachReadPosition).toHaveBeenCalledTimes(1);
    expect(mocks.coachReadPosition.mock.calls[0]![0]).not.toHaveProperty("sideToMove");
    await act(async () =>
      reads[0]!.resolve({
        status: "position",
        fen: "6k1/8/8/8/8/8/8/1K6 b - - 0 1",
        orientation: "black",
      }),
    );
    await act(async () => {});
    // The AI's FEN is already on its true squares: nothing is turned.
    expect(editorFen().split(" ")[0]).toBe("6k1/8/8/8/8/8/8/1K6");
    expect(analyse().disabled).toBe(false);
    await click(analyse());
    expect(onAnalyse.mock.calls[0]![0]).toContain(" b ");
  });

  test("a side chosen during the AI reading stays, and an impossible result is named", async () => {
    mocks.coachAvailable.mockResolvedValue(true);
    mocks.coachConnectionHandles.mockResolvedValue([CONNECTION.handle]);
    mocks.chosenConnection.current = CONNECTION;
    store.set(bookPictureNoticeAcceptedAtom, [CONNECTION.handle]);
    await show("4k3/8/8/8/8/8/4P3/4K3");
    await click(query("book-diagram-read-ai"));
    await chooseSide("white");
    // Black is in check, so White cannot be to move.
    await act(async () =>
      reads[0]!.resolve({
        status: "position",
        fen: "4k3/4Q3/4K3/8/8/8/8/8 b - - 0 1",
        orientation: "white",
      }),
    );
    await act(async () => {});
    expect(editorFen()).toBe("4k3/4Q3/4K3/8/8/8/8/8 w - - 0 1");
    expect(query("book-diagram-problem")?.textContent).toBe("Book.Dialog.Problem.OppositeCheck");
    expect(analyse().disabled).toBe(true);
  });

  test("the AI reading of the diagram stops when Analyze takes the position, and speaks of the book on a refused input", async () => {
    mocks.coachAvailable.mockResolvedValue(true);
    mocks.coachConnectionHandles.mockResolvedValue([CONNECTION.handle]);
    mocks.chosenConnection.current = CONNECTION;
    store.set(bookPictureNoticeAcceptedAtom, [CONNECTION.handle]);
    await show("4k3/8/8/8/8/8/4P3/4K3");
    await click(query("book-diagram-read-ai"));
    const [, options] = mocks.coachReadPosition.mock.calls[0]! as [
      unknown,
      { signal: AbortSignal },
    ];
    expect(options.signal.aborted).toBe(false);
    await show("4k3/8/8/8/8/8/4P3/4K3", 0.99, true);
    expect(options.signal.aborted).toBe(true);
    reads[0]!.reject(new CoachCommandError("cancelled"));
    await act(async () => {});
    act(() => root.unmount());
    root = createRoot(host);

    await show("4k3/8/8/8/8/8/4P3/4K3");
    await click(query("book-diagram-read-ai"));
    await act(async () => reads[1]!.reject(new CoachCommandError("invalidInput")));
    await act(async () => {});
    expect(query("book-diagram-read-error")?.textContent).toBe("Book.Error.InvalidInput");
  });

  describe("the book's moves", () => {
    const BOOK_MOVES = {
      fen: "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1",
      unclearAtStart: [],
      line: [{ san: "e4", unclear: [], variations: [] }],
    };

    async function withConnection() {
      mocks.coachAvailable.mockResolvedValue(true);
      mocks.coachConnectionHandles.mockResolvedValue([CONNECTION.handle]);
      mocks.chosenConnection.current = CONNECTION;
      await show("4k3/8/8/8/8/8/4P3/4K3");
    }
    const analyseMoves = () => query("book-diagram-analyse-moves") as HTMLButtonElement;

    test("are offered only with the Coach", async () => {
      await show("4k3/8/8/8/8/8/4P3/4K3");
      expect(query("book-diagram-moves")).toBeNull();
    });

    test("stay off for a position Analyze would not take, with a side chosen", async () => {
      // Black is in check with White to move.
      mocks.coachAvailable.mockResolvedValue(true);
      mocks.coachConnectionHandles.mockResolvedValue([CONNECTION.handle]);
      mocks.chosenConnection.current = CONNECTION;
      await show("4k3/4Q3/4K3/8/8/8/8/8");
      await chooseSide("white");
      expect(analyse().disabled).toBe(true);
      expect(analyseMoves().disabled).toBe(true);
      await chooseSide("black");
      expect(analyseMoves().disabled).toBe(false);
    });

    test("wait for Analyze's conditions, ask the book's notice once, and hand the moves over", async () => {
      await withConnection();
      expect(analyseMoves().disabled).toBe(true);
      await chooseSide("white");
      expect(analyseMoves().disabled).toBe(false);
      let resolve!: (moves: typeof BOOK_MOVES) => void;
      readMoves.mockImplementation(() => new Promise((done) => (resolve = done)));
      await click(analyseMoves());
      expect(readMoves).not.toHaveBeenCalled();
      const accept = [...document.querySelectorAll("button")].find(
        (button) => button.textContent === "Book.Notice.Accept",
      );
      await click(accept ?? null);
      expect(store.get(bookPictureNoticeAcceptedAtom)).toContain(CONNECTION.handle);
      expect(readMoves).toHaveBeenCalledTimes(1);
      const [target, fen, signal] = readMoves.mock.calls[0]!;
      expect(target).toMatchObject({ connection: CONNECTION.handle, model: "vision-1" });
      expect(fen).toBe("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1");
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(query("book-diagram-moves-stop")).not.toBeNull();
      await act(async () => resolve(BOOK_MOVES));
      await act(async () => {});
      expect(onAnalyseMoves).toHaveBeenCalledWith(BOOK_MOVES);
      expect(onAnalyse).not.toHaveBeenCalled();
    });

    test("a failure stays in the dialog with its message and keeps the position; Stop is silent", async () => {
      store.set(bookPictureNoticeAcceptedAtom, [CONNECTION.handle]);
      await withConnection();
      await chooseSide("black");
      const fenBefore = editorFen();
      readMoves.mockRejectedValueOnce(new CoachCommandError("bookMovesUnreadable"));
      await click(analyseMoves());
      await act(async () => {});
      expect(query("book-diagram-moves-error")?.textContent).toBe("Book.Error.MovesUnreadable");
      expect(editorFen()).toBe(fenBefore);
      expect(onAnalyseMoves).not.toHaveBeenCalled();

      readMoves.mockRejectedValueOnce(new BookReadError("Book.Unavailable"));
      await click(analyseMoves());
      await act(async () => {});
      expect(query("book-diagram-moves-error")?.textContent).toBe("Book.Unavailable");

      // A book reading that ends without a message (the page's load was stopped) stays silent.
      readMoves.mockRejectedValueOnce(new BookReadError(""));
      await click(analyseMoves());
      await act(async () => {});
      expect(query("book-diagram-moves-error")).toBeNull();

      // An input the native side refuses speaks of the book, not of pasting a picture.
      readMoves.mockRejectedValueOnce(new CoachCommandError("invalidInput"));
      await click(analyseMoves());
      await act(async () => {});
      expect(query("book-diagram-moves-error")?.textContent).toBe("Book.Error.InvalidInput");

      let signal!: AbortSignal;
      readMoves.mockImplementationOnce(
        (_target: unknown, _fen: string, given: AbortSignal) =>
          new Promise((_resolve, reject) => {
            signal = given;
            given.addEventListener("abort", () => reject(new CoachCommandError("cancelled")));
          }),
      );
      await click(analyseMoves());
      await click(query("book-diagram-moves-stop"));
      expect(signal.aborted).toBe(true);
      await act(async () => {});
      expect(query("book-diagram-moves-error")).toBeNull();
      expect(onAnalyseMoves).not.toHaveBeenCalled();
    });

    test("Analyze taking the position ends a running reading of the moves", async () => {
      store.set(bookPictureNoticeAcceptedAtom, [CONNECTION.handle]);
      await withConnection();
      await chooseSide("white");
      let signal!: AbortSignal;
      readMoves.mockImplementationOnce((_target: unknown, _fen: string, given: AbortSignal) => {
        signal = given;
        return new Promise((_resolve, reject) =>
          given.addEventListener("abort", () => reject(new CoachCommandError("cancelled"))),
        );
      });
      await click(analyseMoves());
      await show("4k3/8/8/8/8/8/4P3/4K3", 0.99, true);
      expect(signal.aborted).toBe(true);
    });

    test("changing the position ends a running reading", async () => {
      store.set(bookPictureNoticeAcceptedAtom, [CONNECTION.handle]);
      await withConnection();
      await chooseSide("white");
      let signal!: AbortSignal;
      readMoves.mockImplementationOnce((_target: unknown, _fen: string, given: AbortSignal) => {
        signal = given;
        return new Promise((_resolve, reject) =>
          given.addEventListener("abort", () => reject(new CoachCommandError("cancelled"))),
        );
      });
      await click(analyseMoves());
      await chooseSide("black");
      expect(signal.aborted).toBe(true);
    });
  });
});
