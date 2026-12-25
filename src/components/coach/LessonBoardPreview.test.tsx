import { MantineProvider } from "@mantine/core";
import type { Config } from "@lichess-org/chessground/config";
import type { ComponentProps } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { validateLessonPosition } from "@/utils/coach/notebook";
import type PromotionModal from "@/components/boards/PromotionModal";
import { LessonBoardPreview } from "./LessonBoardPreview";

const board = vi.hoisted(() => ({ config: null as Config | null }));
vi.mock("@/chessground/Chessground", () => ({
  Chessground: (config: Config) => {
    board.config = config;
    return <div data-chessground />;
  },
}));

const promotionModal = vi.hoisted(() =>
  vi.fn((_props: ComponentProps<typeof PromotionModal>) => null),
);
vi.mock("@/components/boards/PromotionModal", () => ({ default: promotionModal }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  board.config = null;
  promotionModal.mockClear();
});

const BLACK_FEN = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

async function renderPreview(options: {
  fen: string;
  lineText?: string;
  /** When false, the preview is mounted without a recording object (the import path). */
  withRecording?: boolean;
  onLineTextChange?: (text: string) => void;
  onLineValidity?: (error?: { error: string; invalidMove?: string }) => void;
}) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const validation = validateLessonPosition(options.fen);
  const onLineTextChange = options.onLineTextChange ?? vi.fn();
  const onLineValidity = options.onLineValidity ?? vi.fn();
  await act(async () =>
    root!.render(
      <MantineProvider env="test">
        <LessonBoardPreview
          fen={options.fen}
          validation={validation}
          orientation="white"
          onFenChange={() => {}}
          flip={null}
          sideToMoveDisabled={false}
          recording={
            options.withRecording === false
              ? undefined
              : {
                  lineText: options.lineText ?? "",
                  onLineTextChange,
                  onLineValidity,
                  disabled: false,
                }
          }
          testIdPrefix="notebook-dialog"
        />
      </MantineProvider>,
    ),
  );
  return { onLineTextChange, onLineValidity };
}

test("the import preview stays read-only when recording is omitted", async () => {
  await renderPreview({ fen: START_FEN, withRecording: false });
  expect(board.config?.viewOnly).toBe(true);
  expect(board.config?.movable).toBeUndefined();
  expect(host!.querySelector('[data-testid="notebook-dialog-take-back"]')).toBeNull();
});

test("records a Black-to-move pawn move into the numbered line", async () => {
  const { onLineTextChange } = await renderPreview({ fen: BLACK_FEN, withRecording: true });
  expect(board.config?.viewOnly).toBe(false);
  await act(async () => {
    board.config!.movable!.events!.after!("e7", "e5", { premove: false });
  });
  expect(onLineTextChange).toHaveBeenCalledWith("1... e5");
});

test("Take back removes the last recorded move", async () => {
  const { onLineTextChange } = await renderPreview({
    fen: BLACK_FEN,
    lineText: "1... e5",
    withRecording: true,
  });
  const takeBack = host!.querySelector(
    '[data-testid="notebook-dialog-take-back"]',
  ) as HTMLButtonElement;
  expect(takeBack.disabled).toBe(false);
  await act(async () => takeBack.click());
  expect(onLineTextChange).toHaveBeenCalledWith("");
});

test("an illegal typed token keeps the last legal position and reports the line error", async () => {
  const { onLineValidity } = await renderPreview({
    fen: BLACK_FEN,
    lineText: "1... e5 e5",
    withRecording: true,
  });
  expect(onLineValidity).toHaveBeenCalledWith({
    error: "lineIllegalMove",
    invalidMove: "e5",
  });
  expect(board.config?.fen).toMatch(
    /^rnbqkbnr\/pppp1ppp\/8\/4p3\/4P3\/8\/PPPP1PPP\/RNBQKBNR w KQkq/,
  );
});

test("a promotion drop opens the existing promotion modal and appends the chosen piece", async () => {
  const fen = "4k3/P7/8/8/8/8/8/4K3 w - - 0 1";
  const { onLineTextChange } = await renderPreview({ fen, withRecording: true });
  await act(async () => {
    board.config!.movable!.events!.after!("a7", "a8", { premove: false });
  });
  expect(onLineTextChange).not.toHaveBeenCalled();
  const pending = promotionModal.mock.calls.at(-1)?.[0];
  if (!pending) throw new Error("expected the promotion modal");
  expect(pending.pendingMove).toMatchObject({ from: 48, to: 56 });
  await act(async () => pending.confirmMove("queen"));
  expect(onLineTextChange).toHaveBeenCalledWith("1. a8=Q+");
});

test("a Black pawn to the first rank opens the promotion picker and appends numbered SAN", async () => {
  const fen = "4k3/8/8/8/8/8/p7/4K3 b - - 0 1";
  const { onLineTextChange } = await renderPreview({ fen, withRecording: true });
  await act(async () => {
    board.config!.movable!.events!.after!("a2", "a1", { premove: false });
  });
  expect(onLineTextChange).not.toHaveBeenCalled();
  const pending = promotionModal.mock.calls.at(-1)?.[0];
  if (!pending) throw new Error("expected the promotion modal");
  expect(pending.pendingMove).toMatchObject({ from: 8, to: 0 });
  await act(async () => pending.confirmMove("queen"));
  expect(onLineTextChange).toHaveBeenCalledWith("1... a1=Q+");
});

test("an empty position with a typed line reports lineRequiresPosition", async () => {
  const { onLineValidity } = await renderPreview({
    fen: "",
    lineText: "e4",
    withRecording: true,
  });
  expect(onLineValidity).toHaveBeenCalledWith({ error: "lineRequiresPosition" });
});

test("a castling move at the end of the Line highlights the king's squares", async () => {
  await renderPreview({ fen: "4k3/8/8/8/8/8/8/R3K3 w Q - 0 1", lineText: "1. O-O-O" });
  expect(board.config?.lastMove).toEqual(["e1", "c1"]);
});
