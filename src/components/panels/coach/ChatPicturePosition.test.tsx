import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { PositionReading } from "@/bindings";
import { CoachCommandError } from "@/platform/coach";
import { dispatchEscape } from "@/tests/keyboard";
import { installMatchMediaStub } from "@/tests/matchMedia";
import enUS from "@/translation/en-US.json";

const CONNECTION = { handle: "conn-1", label: "Vision" };
const PICTURE = "data:image/jpeg;base64,AAAA";
const EP_FEN = "rnbqkbnr/ppp2ppp/4p3/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 1";

const mocks = vi.hoisted(() => ({
  coachAvailable: vi.fn(),
  coachConnectionHandles: vi.fn(),
  coachReadPosition: vi.fn(),
  createTab: vi.fn(),
  navigate: vi.fn(),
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
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("@/utils/tabs", () => ({ createTab: mocks.createTab }));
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
  tauriSubscriptions: {},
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

const { ChatPicturePositionDialog } = await import("./ChatPicturePosition");
const { ChatQuestionPictures } = await import("./ChatPictures");
const { bookPictureNoticeAcceptedAtom, chatPictureNoticeAcceptedAtom } =
  await import("@/state/coach");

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
const onClose = vi.fn();

async function render(node: React.ReactNode) {
  await act(async () =>
    root.render(
      <Provider store={store}>
        <MantineProvider env="test">{node}</MantineProvider>
      </Provider>,
    ),
  );
  await act(async () => {});
  await act(async () => {});
}

const showDialog = () => render(<ChatPicturePositionDialog picture={PICTURE} onClose={onClose} />);
const query = (testId: string) => document.querySelector(`[data-testid="${testId}"]`);
const editorFen = () => query("mock-free-board")!.getAttribute("data-fen")!;
const analyse = () => query("chat-picture-position-analyse") as HTMLButtonElement;

async function click(element: Element | null) {
  expect(element).not.toBeNull();
  await act(async () => (element as HTMLElement).click());
  await act(async () => {});
}

async function chooseSide(color: "white" | "black") {
  await click(query("chat-picture-position-side")!.querySelector(`input[value="${color}"]`));
}

async function readWithAi(reading: PositionReading, whileReading?: () => Promise<void>) {
  // The board starts empty here, so the reading is the main route and keeps its weight.
  expect(query("chat-picture-position-read-ai")!.getAttribute("data-variant")).toBe("default");
  await click(query("chat-picture-position-read-ai"));
  const accept = [...document.querySelectorAll("button")].find(
    (button) => button.textContent === "Coach.ChatPictures.Notice.Accept",
  );
  if (accept) await click(accept);
  await whileReading?.();
  await act(async () => reads.at(-1)!.resolve(reading));
  await act(async () => {});
}

beforeEach(() => {
  localStorage.clear();
  store = createStore();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  reads = [];
  onClose.mockReset();
  mocks.createTab.mockReset().mockResolvedValue("tab-1");
  mocks.navigate.mockReset().mockResolvedValue(undefined);
  mocks.coachAvailable.mockReset().mockResolvedValue(true);
  mocks.coachConnectionHandles.mockReset().mockResolvedValue([CONNECTION.handle]);
  mocks.coachReadPosition.mockReset().mockImplementation(
    () =>
      new Promise<PositionReading>((resolve, reject) => {
        reads.push({ resolve, reject });
      }),
  );
  mocks.chosenConnection.current = CONNECTION;
});

afterEach(async () => {
  for (const read of reads) read.reject(new CoachCommandError("cancelled"));
  await act(async () => {});
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = "";
});

describe("the position of a chat picture", () => {
  test("says what the board still lacks: first its pieces, then who is to move", async () => {
    await showDialog();
    const open = query("chat-picture-position-analyse")!.parentElement!;
    expect(query("chat-picture-position-side")!.hasAttribute("data-missing")).toBe(true);
    expect(query("chat-picture-position-problem")).not.toBeNull();
    expect(open.getAttribute("data-tooltip")).toBe(
      query("chat-picture-position-problem")!.textContent,
    );
  });

  test("starts from an empty board and asks the chat picture's own notice, which says the picture is not kept", async () => {
    // An acceptance of the book's notice does not count for a chat picture.
    store.set(bookPictureNoticeAcceptedAtom, [CONNECTION.handle]);
    await showDialog();
    expect(editorFen().split(" ")[0]).toBe("8/8/8/8/8/8/8/8");
    await click(query("chat-picture-position-read-ai"));
    expect(mocks.coachReadPosition).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain(
      'Coach.ChatPictures.Notice.Body:{"provider":"Vision"}',
    );
    expect(enUS.translation["Coach.ChatPictures.Notice.Body"]).toContain(
      "Studio does not keep the picture.",
    );
    const accept = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Coach.ChatPictures.Notice.Accept",
    );
    await click(accept ?? null);
    expect(store.get(chatPictureNoticeAcceptedAtom)).toContain(CONNECTION.handle);
    expect(mocks.coachReadPosition).toHaveBeenCalledTimes(1);
  });

  test("Analyze opens a new analysis board built from the confirmed position, Black to move", async () => {
    await showDialog();
    await act(async () => {
      const input = query("mock-free-board-fen") as HTMLInputElement;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "4k3/8/8/8/8/8/8/4K3 w - - 0 1");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await chooseSide("black");
    await click(analyse());
    const [options] = mocks.createTab.mock.calls[0]!;
    expect(options.tab.type).toBe("analysis");
    expect(options.initialTree.root.fen).toBe("4k3/8/8/8/8/8/8/4K3 b - - 0 1");
    expect(options.initialTree.root.halfMoves).toBe(1);
    expect(onClose).toHaveBeenCalled();
    expect(mocks.navigate).toHaveBeenCalledWith({ to: "/" });
  });

  test("a reading with a legal en-passant square keeps it on the board; choosing the other side drops it", async () => {
    store.set(chatPictureNoticeAcceptedAtom, [CONNECTION.handle]);
    await showDialog();
    await readWithAi({ status: "position", fen: EP_FEN, orientation: "white" });
    expect(editorFen()).toBe(EP_FEN);
    await click(analyse());
    expect(mocks.createTab.mock.calls[0]![0].initialTree.root.fen).toBe(EP_FEN);

    await chooseSide("black");
    expect(editorFen().split(" ")[3]).toBe("-");
  });

  test("a side chosen while the picture is read stays, and drops the answer's en-passant square", async () => {
    store.set(chatPictureNoticeAcceptedAtom, [CONNECTION.handle]);
    await showDialog();
    await readWithAi({ status: "position", fen: EP_FEN, orientation: "white" }, () =>
      chooseSide("black"),
    );
    expect(mocks.coachReadPosition.mock.calls[0]![0]).not.toHaveProperty("sideToMove");
    const kept = EP_FEN.replace(" w KQkq d6 ", " b KQkq - ");
    expect(editorFen()).toBe(kept);
    await click(analyse());
    expect(mocks.createTab.mock.calls[0]![0].initialTree.root.fen).toBe(kept);
  });

  test("a side chosen before the reading is sent with it, and the answer's side counts", async () => {
    store.set(chatPictureNoticeAcceptedAtom, [CONNECTION.handle]);
    await showDialog();
    await chooseSide("black");
    await readWithAi({ status: "position", fen: EP_FEN, orientation: "white" });
    expect(mocks.coachReadPosition.mock.calls[0]![0]).toHaveProperty("sideToMove", "black");
    expect(editorFen()).toBe(EP_FEN);
  });

  test("a failed reading shows the picture's own error text, not the book's", async () => {
    store.set(chatPictureNoticeAcceptedAtom, [CONNECTION.handle]);
    await showDialog();
    await click(query("chat-picture-position-read-ai"));
    await act(async () => reads.at(-1)!.reject(new CoachCommandError("invalidInput")));
    await act(async () => {});
    expect(document.body.textContent).toContain("Picture.Error.InvalidInput");
    expect(document.body.textContent).not.toContain("Book.Error.InvalidInput");
  });

  test("a corrected position is asked about before it is dropped, an untouched one is not", async () => {
    await showDialog();
    await act(async () => dispatchEscape(document.body));
    expect(onClose).toHaveBeenCalledOnce();
    await chooseSide("white");
    await act(async () => dispatchEscape(document.body));
    expect(query("chat-picture-position-discard-keep")).not.toBeNull();
    expect(onClose).toHaveBeenCalledOnce();
    await click(query("chat-picture-position-discard-confirm"));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  test("while the new board opens, the dialog cannot be cancelled", async () => {
    let finish: (id: string) => void = () => {};
    mocks.createTab.mockReset().mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );
    await showDialog();
    await act(async () => {
      const input = query("mock-free-board-fen") as HTMLInputElement;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "4k3/8/8/8/8/8/8/4K3 w - - 0 1");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await chooseSide("white");
    await click(analyse());
    const cancel = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Common.Cancel",
    ) as HTMLButtonElement;
    expect(cancel.disabled).toBe(true);
    await act(async () => dispatchEscape(cancel));
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => finish("tab-1"));
    await act(async () => {});
    expect(onClose).toHaveBeenCalled();
  });
});

describe("a question's pictures in the transcript", () => {
  test("a kept picture offers Read the position; a dropped one does not", async () => {
    await render(<ChatQuestionPictures pictures={[PICTURE, null]} />);
    expect(document.querySelectorAll('[data-testid="chat-question-picture-read"]')).toHaveLength(1);
    expect(query("chat-question-picture-gone")).not.toBeNull();
  });
});
