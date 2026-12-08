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
    retryModels: undefined,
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

const { BookDiagramDialog } = await import("./BookDiagramDialog");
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

async function show(placement: string, confidence = 0.99) {
  await act(async () =>
    root.render(
      <Provider store={store}>
        <MantineProvider env="test">
          <BookDiagramDialog
            diagram={{ placement, confidence, picture: PICTURE }}
            onClose={() => {}}
            onAnalyse={onAnalyse}
            analysing={false}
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
});
