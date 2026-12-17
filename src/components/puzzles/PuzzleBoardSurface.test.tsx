import { MantineProvider } from "@mantine/core";
import { INITIAL_FEN } from "chessops/fen";
import { Provider, createStore } from "jotai";
import { configure, type Config } from "@lichess-org/chessground/config";
import { defaults } from "@lichess-org/chessground/state";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { showDestsAtom } from "@/state/atoms";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { positionFromFen } from "@/utils/chessops";
import PuzzleBoardSurface from "./PuzzleBoardSurface";

const board = vi.hoisted(() => ({
  config: null as Config | null,
  stillConfig: null as Config | null,
}));
vi.mock("@/chessground/Chessground", () => ({
  Chessground: (config: Config) => {
    if (config.viewOnly) board.stillConfig = config;
    else board.config = config;
    return <div />;
  },
}));
vi.mock("@/platform/native", () => ({ warn: vi.fn() }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub({ matches: () => true, media: (query) => query });
const resizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
vi.stubGlobal("ResizeObserver", resizeObserver);
let root: Root | undefined;
let container: HTMLDivElement | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
});

test("a surface without tree context refuses illegal moves and contains rejected callbacks", async () => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const onMove = vi.fn().mockRejectedValue(new Error("rejected"));
  const position = positionFromFen(INITIAL_FEN)[0]!;
  await act(async () =>
    root!.render(
      <MantineProvider>
        <Provider store={createStore()}>
          <PuzzleBoardSurface position={position} orientation="white" canPlay onMove={onMove} />
        </Provider>
      </MantineProvider>,
    ),
  );
  await act(async () => {
    board.config!.movable!.events!.after!("e2", "e5", { premove: false });
  });
  expect(onMove).not.toHaveBeenCalled();
  await act(async () => {
    board.config!.movable!.events!.after!("e2", "e4", { premove: false });
  });
  expect(onMove).toHaveBeenCalledOnce();
  expect(position.turn).toBe("white");
});

test.each([false, true])(
  "the show-destinations setting %s reaches the board",
  async (showDests) => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const store = createStore();
    store.set(showDestsAtom, showDests);
    await act(async () =>
      root!.render(
        <MantineProvider>
          <Provider store={store}>
            <PuzzleBoardSurface
              position={positionFromFen(INITIAL_FEN)[0]!}
              orientation="white"
              canPlay
              onMove={vi.fn()}
            />
          </Provider>
        </MantineProvider>,
      ),
    );
    expect(board.config!.movable!.showDests).toBe(showDests);
  },
);

async function pendingPromotion() {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const onMove = vi.fn();
  const store = createStore();
  const promotionFen = "7k/P7/8/8/8/8/8/7K w - - 0 1";
  const render = async (fen: string) => {
    await act(async () =>
      root!.render(
        <MantineProvider>
          <Provider store={store}>
            <PuzzleBoardSurface
              position={positionFromFen(fen)[0]!}
              orientation="white"
              canPlay
              onMove={onMove}
            />
          </Provider>
        </MantineProvider>,
      ),
    );
  };
  await render(promotionFen);
  await act(async () => {
    board.config!.movable!.events!.after!("a7", "a8", { premove: false });
  });
  expect(container.querySelector('[role="dialog"]')).not.toBeNull();
  await render(promotionFen);
  expect(container.querySelector('[role="dialog"]')).not.toBeNull();
  return { render, promotionFen, onMove, surface: container };
}

test("promotion survives equal FEN objects and confirms the pending move", async () => {
  const { onMove, surface } = await pendingPromotion();
  await act(async () => {
    surface
      .querySelector('[role="dialog"]')!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "2", bubbles: true }));
  });
  expect(onMove).toHaveBeenCalledExactlyOnceWith({ from: 48, to: 56, promotion: "knight" });
  expect(surface.querySelector('[role="dialog"]')).toBeNull();
});

test("promotion survives equal FEN objects but is discarded after a changed position", async () => {
  const { render, promotionFen, onMove, surface } = await pendingPromotion();
  await render(INITIAL_FEN);
  expect(surface.querySelector('[role="dialog"]')).toBeNull();
  await render(promotionFen);
  expect(surface.querySelector('[role="dialog"]')).toBeNull();
  expect(onMove).not.toHaveBeenCalled();
});

/** The square Chessground paints as in check for this configuration. */
function checkSquare(config: Config) {
  const state = defaults();
  configure(state, config);
  return state.check;
}

test.each([
  {
    side: "black",
    still: "8/7p/3R1kpP/p4p2/8/2b5/P2p1PP1/6K1 b - - 0 44",
    entered: "8/7p/3R2pP/p3kp2/8/2b5/P2p1PP1/6K1 w - - 1 45",
    king: "f6",
  },
  {
    side: "white",
    still: "6k1/8/8/8/8/8/8/r4K2 w - - 0 1",
    entered: "6k1/8/8/8/8/8/5K2/r7 b - - 1 1",
    king: "f1",
  },
])("the still board marks the checked $side king, also after a move", async (scenario) => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  for (const fen of [scenario.still, scenario.entered]) {
    await act(async () =>
      root!.render(
        <MantineProvider>
          <Provider store={createStore()}>
            <PuzzleBoardSurface
              position={positionFromFen(fen)[0]!}
              still={{ fen: scenario.still }}
              orientation="white"
              canPlay
              onMove={vi.fn()}
            />
          </Provider>
        </MantineProvider>,
      ),
    );
    expect(checkSquare(board.stillConfig!)).toBe(scenario.king);
    expect(checkSquare(board.config!)).toBeUndefined();
  }
});

test("a still board without pieces stays empty and takes a legal move", async () => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const onMove = vi.fn();
  const empty = "8/8/8/8/8/8/8/8 b KQkq - 0 1";
  await act(async () =>
    root!.render(
      <MantineProvider>
        <Provider store={createStore()}>
          <PuzzleBoardSurface
            position={positionFromFen(INITIAL_FEN)[0]!}
            still={{ fen: empty }}
            orientation="white"
            canPlay
            onMove={onMove}
          />
        </Provider>
      </MantineProvider>,
    ),
  );
  expect(board.stillConfig!.fen).toBe(empty);
  expect(board.stillConfig!.lastMove).toBeUndefined();
  expect(checkSquare(board.stillConfig!)).toBeUndefined();
  await act(async () => {
    board.config!.movable!.events!.after!("e2", "e4", { premove: false });
  });
  expect(onMove).toHaveBeenCalledOnce();
});
