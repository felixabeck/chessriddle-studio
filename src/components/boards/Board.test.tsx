import { MantineProvider } from "@mantine/core";
import { Provider as JotaiProvider, createStore as createJotaiStore } from "jotai";
import { act, createRef, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { TreeStateContext, VariationChooserContext } from "../common/TreeStateContext";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import { createVariationChooserStore } from "@/state/store/variationChooser";
import {
  enableBoardScrollAtom,
  evalOpenFamily,
  materialDisplayAtom,
  type MaterialDisplay,
  moveHighlightAtom,
  moveInputAtom,
  showCommentsFamily,
  showEngineLinesAtom,
  showEngineMarksAtom,
  showVariationArrowsAtom,
} from "@/state/atoms";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { focusedDialogButton, press as pressKey } from "@/tests/keyboard";
import { BOARD_FOCUS_TARGET_SELECTOR } from "@/utils/keyboardOwnership";
import Board from "./Board";
import type { Chessground } from "@/chessground/Chessground";
import type { Config } from "@lichess-org/chessground/config";
import type { BoardBar } from "./BoardBar";
import type FideInfo from "../common/FideInfo";
import type PromotionModal from "./PromotionModal";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock("@/state/tabScope", () => ({
  useOwnerTabId: () => "board-test",
  useOwnerTab: () => [undefined, () => undefined],
  useTabAtom: (family: (id: string) => unknown) => family("board-test"),
}));
vi.mock("@/state/atoms", async () => {
  const { atom } = await import("jotai");
  const { matchesReviewFocus } = await import("@/state/atoms/boardPanels");
  const evalOpen = atom(false);
  const threat = atom(false);
  const boardTurned = atom(false);
  const showComments = atom(false);
  const notationHidden = atom(false);
  const reviewFocus = atom(null);
  const notationFocus = atom(null);
  const focusShownInRead = atom(false);
  return {
    autoPromoteAtom: atom(false),
    createBestMovesAtom: () => atom(new Map()),
    enginesAtom: atom([]),
    tabEngineSettingsFamily: () => atom({ enabled: false }),
    evalOpenFamily: () => evalOpen,
    threatFamily: () => threat,
    boardTurnedFamily: () => boardTurned,
    showCommentsFamily: () => showComments,
    invisibleFamily: () => notationHidden,
    matchesReviewFocus,
    reviewFocusFamily: () => reviewFocus,
    notationFocusFamily: () => notationFocus,
    focusShownInReadFamily: () => focusShownInRead,
    enableBoardScrollAtom: atom(false),
    materialDisplayAtom: atom("diff"),
    moveHighlightAtom: atom(false),
    moveInputAtom: atom(false),
    moveNotationTypeAtom: atom("symbols"),
    showArrowsAtom: atom(false),
    showConsecutiveArrowsAtom: atom(false),
    showCoordinatesAtom: atom("no"),
    showDestsAtom: atom(true),
    showVariationArrowsAtom: atom(false),
    showEngineLinesAtom: atom(true),
    showEngineMarksAtom: atom(true),
    snapArrowsAtom: atom(false),
    eraseDrawablesOnClickAtom: atom(false),
    BOARD_ANIMATION_DURATION_MS: { normal: 250 },
    boardAnimationSpeedAtom: atom("normal"),
    boardImageAtom: atom("chessriddle.svg"),
    boardWoodTextureAtom: atom(false),
    boardBorderAtom: atom(false),
    boardBorderColorAtom: atom("#5d4037"),
    lastMoveHighlightColorAtom: atom("#ffff00"),
    lastMoveHighlightOpacityAtom: atom(40),
    moveMethodAtom: atom("both"),
  };
});
vi.mock("@/state/keybinds", async () => {
  const { atom } = await import("jotai");
  return {
    keyMapAtom: atom({
      SWAP_ORIENTATION: { keys: "f" },
      TOGGLE_EVAL_BAR: { keys: "b" },
      CLEAR_SHAPES: { keys: "ctrl+l" },
    }),
  };
});
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    // A square's description keeps whether a piece stands on it; every other text is its key.
    t: (key: string, options?: { square: string; piece: string }) =>
      key === "Board.Aria.Square" ? `${options!.square} ${options!.piece}` : key,
    i18n: { language: "en-US" },
  }),
}));
const boardFocus = vi.hoisted(() => ({ scheduleBoardFocusCheck: vi.fn() }));
vi.mock("@/utils/boardFocus", () => boardFocus);
const boardConfig = vi.hoisted(() => ({ current: {} as any }));
const nativeBoard = vi.hoisted(() => ({
  enabled: false,
  api: { set: vi.fn(), destroy: vi.fn(), state: { dom: { bounds: { clear: vi.fn() } } } },
}));
vi.mock("@lichess-org/chessground", () => ({ Chessground: vi.fn(() => nativeBoard.api) }));
vi.mock("@/chessground/Chessground", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/chessground/Chessground")>();
  return {
    Chessground: (props: ComponentProps<typeof Chessground>) => {
      boardConfig.current = props;
      return nativeBoard.enabled ? <actual.Chessground {...props} /> : null;
    },
  };
});
vi.mock("@/chessground/useNodeDrawables", () => ({ useNodeDrawables: () => ({}) }));
vi.mock("@/utils/sound", () => ({ playSound: vi.fn() }));
vi.mock("./BoardFrame", () => ({ default: ({ children }: { children: ReactNode }) => children }));
const boardBar = vi.hoisted(() =>
  vi.fn(({ children, material, actions, clock, placement }: ComponentProps<typeof BoardBar>) => (
    <div data-bar={placement}>
      <div data-slot="material">{material}</div>
      {children}
      {actions}
      <div data-slot="clock">{clock}</div>
    </div>
  )),
);
vi.mock("./BoardBar", () => ({ BoardBar: boardBar }));
vi.mock("./Clock", () => ({
  default: ({ color, onDoubleClick }: { color: string; onDoubleClick?: () => void }) => (
    <span
      data-clock={color}
      data-editable={onDoubleClick ? "" : undefined}
      onDoubleClick={onDoubleClick}
    />
  ),
}));
vi.mock("./EvalBar", () => ({ default: () => null }));
const evalBarScore = vi.hoisted(() =>
  vi.fn(({ score }: { score: unknown; moves: string[] }) =>
    score ? { score, engineName: null } : null,
  ),
);
vi.mock("./useEvalBarScore", () => ({ useEvalBarScore: evalBarScore }));
const promotionModal = vi.hoisted(() =>
  vi.fn((_props: ComponentProps<typeof PromotionModal>) => null),
);
vi.mock("./PromotionModal", () => ({ default: promotionModal }));
vi.mock("./AnnotationHint", () => ({ default: () => null }));
const realMaterial = vi.hoisted(() => ({ enabled: false }));
vi.mock("../common/ShowMaterial", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../common/ShowMaterial")>();
  return {
    default: (props: ComponentProps<typeof actual.default>) =>
      realMaterial.enabled ? (
        <actual.default {...props} />
      ) : (
        <span data-show-material={props.color ?? "both"} />
      ),
  };
});
vi.mock("../common/IconAction", () => ({ default: () => null }));
const fideInfo = vi.hoisted(() => vi.fn((_props: ComponentProps<typeof FideInfo>) => null));
vi.mock("../common/FideInfo", () => ({ default: fideInfo }));

let host: HTMLDivElement;
let root: Root;
let tree: TreeStore;

beforeEach(() => {
  nativeBoard.enabled = false;
  realMaterial.enabled = false;
  vi.clearAllMocks();
  installMatchMediaStub();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  tree = createTreeStore();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** An opening line renders only the bar above the board; returns its latest props. */
function repertoireBar() {
  const bars = boardBar.mock.calls.map(([props]) => props);
  expect(bars.length).toBeGreaterThan(0);
  expect(bars.every((props) => props.placement === "above")).toBe(true);
  return bars.at(-1)!;
}

async function render(
  props: Partial<ComponentProps<typeof Board>> = {},
  moveInput = false,
  boardScroll = false,
  materialDisplay: MaterialDisplay = "diff",
) {
  const atoms = createJotaiStore();
  atoms.set(materialDisplayAtom, materialDisplay);
  atoms.set(moveInputAtom, moveInput);
  atoms.set(enableBoardScrollAtom, boardScroll);
  atoms.set(moveHighlightAtom, true);
  atoms.set(showVariationArrowsAtom, true);
  const onMove = vi.fn(async () => true);
  const storeMove = vi.spyOn(tree.getState(), "makeMove");
  const variationChooser = createVariationChooserStore();
  const boardRef = createRef<HTMLDivElement>();
  const rerender = async (nextProps: Partial<ComponentProps<typeof Board>>) =>
    act(async () =>
      root.render(
        <JotaiProvider store={atoms}>
          <MantineProvider>
            <TreeStateContext.Provider value={tree}>
              <VariationChooserContext.Provider value={variationChooser}>
                <Board editingMode={false} boardRef={boardRef} onMove={onMove} {...nextProps} />
              </VariationChooserContext.Provider>
            </TreeStateContext.Provider>
          </MantineProvider>
        </JotaiProvider>,
      ),
    );
  await rerender(props);
  const board = host.querySelector<HTMLDivElement>(BOARD_FOCUS_TARGET_SELECTOR)!;
  board.focus();
  expect(document.activeElement).toBe(board);
  return { atoms, onMove, storeMove, board, rerender };
}

test("an engine's score reaches the evaluation bar without rendering the board again", async () => {
  const { atoms } = await render();
  await act(async () => atoms.set(evalOpenFamily("board-test"), true));
  const before = boardConfig.current;
  const score = { value: { type: "cp" as const, value: 31 }, wdl: null };
  await act(async () => tree.getState().setEngineScore(score));
  expect(evalBarScore.mock.lastCall?.[0].score).toEqual(score);
  // Every render of the board hands Chessground new props.
  expect(boardConfig.current).toBe(before);
});

test("changing only whiteTime does not set native Chessground config", async () => {
  nativeBoard.enabled = true;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 400, 400),
  );
  const { rerender } = await render({ whiteTime: 60000 });
  const before: Config = boardConfig.current;
  nativeBoard.api.set.mockClear();
  nativeBoard.api.state.dom.bounds.clear.mockClear();
  await rerender({ whiteTime: 59900 });
  // Board still publishes fresh destinations and closures. The generic wrapper decides to skip.
  expect(boardConfig.current).not.toBe(before);
  expect(boardConfig.current.movable.dests).not.toBe(before.movable?.dests);
  expect(nativeBoard.api.set).not.toHaveBeenCalled();
  expect(nativeBoard.api.state.dom.bounds.clear).not.toHaveBeenCalled();
});

test.each(["white", "black"] as const)(
  "the repertoire title sits above the board, non-clickable without a rename handler, in %s orientation",
  async (orientation) => {
    tree.getState().setHeaders({
      ...tree.getState().headers,
      white: "Italian Game",
      black: "Quiet plan",
      white_elo: 2400,
      black_elo: 2300,
      orientation,
    });
    await render({ repertoire: true });
    const bar = repertoireBar();
    expect(bar.name).toBe("Italian Game");
    expect(bar.detail).toBe("Quiet plan");
    expect(bar.onNameClick).toBeUndefined();
    expect(bar.rating).toBeUndefined();
    expect(fideInfo).not.toHaveBeenCalled();
  },
);

test("a repertoire title hands its click to onRenameLine, with Untitled line for an unnamed line", async () => {
  const onRenameLine = vi.fn();
  tree.getState().setHeaders({ ...tree.getState().headers, white: "", event: "", black: "" });
  await render({ repertoire: true, onRenameLine });
  const bar = repertoireBar();
  expect(bar.name).toBe("");
  expect(bar.placeholder).toBe("GameInfo.UntitledLine");
  expect(bar.onNameClick).toBe(onRenameLine);
});

test("a view-only repertoire board does not rename its line", async () => {
  await render({ repertoire: true, onRenameLine: vi.fn(), viewOnly: true });
  expect(repertoireBar().onNameClick).toBeUndefined();
});

test("a repertoire in Read does not rename its line; in Edit it does", async () => {
  const onRenameLine = vi.fn();
  tree.getState().setEditMode("read");
  await render({ repertoire: true, onRenameLine });
  expect(repertoireBar().onNameClick).toBeUndefined();
  await act(async () => tree.getState().setEditMode("edit"));
  expect(repertoireBar().onNameClick).toBe(onRenameLine);
});

test("repertoire bars use trimmed line titles with the event fallback for an unknown White header", async () => {
  tree.getState().setHeaders({
    ...tree.getState().headers,
    white: "  ? ",
    event: "  Najdorf main line  ",
    black: "  English attack  ",
  });
  await render({ repertoire: true });
  const bar = repertoireBar();
  expect(bar.name).toBe("Najdorf main line");
  expect(bar.detail).toBe("English attack");
  expect(bar.onNameClick).toBeUndefined();
});

test("an idea-only repertoire line shows its idea as the title", async () => {
  tree.getState().setHeaders({
    ...tree.getState().headers,
    white: "?",
    event: "?",
    black: "6...Dc7",
  });
  await render({ repertoire: true });
  const bar = repertoireBar();
  expect(bar.name).toBe("6...Dc7");
  expect(bar.detail).toBeUndefined();
});

test("an opening line puts the move input, the position error and both sides' material in its one bar", async () => {
  tree.getState().setFen("8/8/8/8/8/8/8/8 w - - 0 1");
  await render({ repertoire: true }, true);
  expect(host.querySelectorAll("[data-bar]")).toHaveLength(1);
  const bar = host.querySelector('[data-bar="above"]')!;
  expect(bar.querySelector('[aria-label="MoveInput.EnterMove"]')).not.toBeNull();
  expect(bar.textContent).toContain("Errors.EmptyBoard");
  expect(
    Array.from(bar.querySelectorAll("[data-show-material]")).map((node) =>
      node.getAttribute("data-show-material"),
    ),
  ).toEqual(["both"]);
});

test("a game keeps the move input, the position error and each side's material in its player bars", async () => {
  tree.getState().setFen("8/8/8/8/8/8/8/8 w - - 0 1");
  await render({}, true);
  const above = host.querySelector('[data-bar="above"]')!;
  const below = host.querySelector('[data-bar="below"]')!;
  // Material goes to the material slot after the name, so it never moves the buttons or clock.
  const material = '[data-slot="material"] [data-show-material]';
  expect(above.querySelector(material)?.getAttribute("data-show-material")).toBe("black");
  expect(below.querySelector(material)?.getAttribute("data-show-material")).toBe("white");
  expect(below.querySelector('[aria-label="MoveInput.EnterMove"]')).not.toBeNull();
  expect(above.querySelector('[aria-label="MoveInput.EnterMove"]')).toBeNull();
  expect(below.textContent).toContain("Errors.EmptyBoard");
  expect(above.textContent).not.toContain("Errors.EmptyBoard");
});

test.each([
  { name: "a game", repertoire: false, bars: ["above", "below"] },
  { name: "an opening line", repertoire: true, bars: ["above"] },
])("$name shows no material in any bar when the display is off", async ({ repertoire, bars }) => {
  realMaterial.enabled = true;
  // White has a bishop for Black's knight and pawn, so both sides have something to show.
  tree.getState().setFen("r2q1rk1/1p2ppbp/1n1p4/p2P1p2/P1n5/2N4P/1P2BPP1/R1BQ1RK1 w - - 0 15");
  const barsWithMaterial = () =>
    Array.from(host.querySelectorAll<HTMLElement>("[data-bar]"))
      .filter((bar) => bar.querySelector("[data-material]"))
      .map((bar) => bar.dataset.bar);
  await render({ repertoire }, false, false, "diff");
  expect(barsWithMaterial()).toEqual(bars);
  await act(async () => root.unmount());
  root = createRoot(host);
  await render({ repertoire }, false, false, "none");
  expect(
    Array.from(host.querySelectorAll<HTMLElement>("[data-bar]"), (bar) => bar.dataset.bar),
  ).toEqual(bars);
  expect(barsWithMaterial()).toEqual([]);
  expect(host.querySelector("[data-material-piece]")).toBeNull();
});

test("a flipped game shows Black's material below and White's above", async () => {
  tree.getState().setHeaders({ ...tree.getState().headers, orientation: "black" });
  await render();
  const material = (placement: string) =>
    host
      .querySelector(`[data-bar="${placement}"] [data-show-material]`)
      ?.getAttribute("data-show-material");
  expect(material("above")).toBe("white");
  expect(material("below")).toBe("black");
});

test("player bars remain clickable and open FideInfo for that player", async () => {
  tree.getState().setHeaders({
    ...tree.getState().headers,
    white: "White Player",
    black: "Black Player",
    white_elo: 2400,
    black_elo: 2300,
  });
  await render();
  const bars = boardBar.mock.calls.slice(-2).map(([props]) => props);
  expect(bars.map((props) => props.name)).toEqual(["Black Player", "White Player"]);
  expect(bars.map((props) => props.rating)).toEqual([2300, 2400]);
  expect(bars[0].onNameClick).toBeTypeOf("function");
  expect(bars[1].onNameClick).toBeTypeOf("function");
  await act(async () => bars[1].onNameClick?.());
  expect(
    fideInfo.mock.calls.slice(-2).map(([props]) => ({ name: props.name, opened: props.opened })),
  ).toEqual([
    { name: "White Player", opened: true },
    { name: "Black Player", opened: false },
  ]);
  await act(async () => bars[0].onNameClick?.());
  expect(
    fideInfo.mock.calls.slice(-2).map(([props]) => ({ name: props.name, opened: props.opened })),
  ).toEqual([
    { name: "White Player", opened: false },
    { name: "Black Player", opened: true },
  ]);
  await act(async () => fideInfo.mock.calls.at(-1)?.[0].setOpened(false));
  expect(fideInfo.mock.calls.slice(-2).map(([props]) => props.opened)).toEqual([false, false]);
});

test.each(["white", "black"] as const)(
  "with %s orientation the bottom clock is that side's and the top clock the other's",
  async (orientation) => {
    tree.getState().setHeaders({
      ...tree.getState().headers,
      orientation,
      time_control: "300+0",
    });
    await render();
    // Each clock goes to its bar's clock slot (always the last item), never the children.
    const clock = (placement: string) =>
      host
        .querySelector(`[data-bar="${placement}"] [data-slot="clock"] [data-clock]`)
        ?.getAttribute("data-clock");
    expect(clock("below")).toBe(orientation);
    expect(clock("above")).toBe(orientation === "white" ? "black" : "white");
  },
);

test("a clock double-click reports its side, but never while a live clock runs", async () => {
  tree.getState().setHeaders({ ...tree.getState().headers, time_control: "300+0" });
  const onClockDoubleClick = vi.fn();
  const { rerender } = await render({ onClockDoubleClick });
  const clock = (color: string) => host.querySelector<HTMLElement>(`[data-clock="${color}"]`)!;
  await act(async () => {
    clock("black").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    clock("white").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
  expect(onClockDoubleClick.mock.calls).toEqual([["black"], ["white"]]);

  for (const live of [{ whiteTime: 60_000 }, { blackTime: 60_000 }]) {
    await rerender({ onClockDoubleClick, ...live });
    expect(clock("white").hasAttribute("data-editable")).toBe(false);
    expect(clock("black").hasAttribute("data-editable")).toBe(false);
  }
});

test("a flipped board puts white on the top bar and its name opens white's FideInfo", async () => {
  tree.getState().setHeaders({
    ...tree.getState().headers,
    white: "White Player",
    black: "Black Player",
    white_elo: 2400,
    black_elo: 2300,
    orientation: "black",
  });
  await render();
  const bars = boardBar.mock.calls.slice(-2).map(([props]) => props);
  expect(bars.map((props) => props.name)).toEqual(["White Player", "Black Player"]);
  expect(bars.map((props) => props.rating)).toEqual([2400, 2300]);
  await act(async () => bars[0].onNameClick?.());
  expect(
    fideInfo.mock.calls.slice(-2).map(([props]) => ({ name: props.name, opened: props.opened })),
  ).toEqual([
    { name: "White Player", opened: true },
    { name: "Black Player", opened: false },
  ]);
  await act(async () => fideInfo.mock.calls.at(-2)?.[0].setOpened(false));
  expect(fideInfo.mock.calls.slice(-2).map(([props]) => props.opened)).toEqual([false, false]);
});

test("a mounting board asks once to take keyboard focus from a clicked control", async () => {
  boardFocus.scheduleBoardFocusCheck.mockClear();
  const { rerender } = await render();
  expect(boardFocus.scheduleBoardFocusCheck).toHaveBeenCalledOnce();
  await rerender({ viewOnly: true });
  expect(boardFocus.scheduleBoardFocusCheck).toHaveBeenCalledOnce();
});

test("the board is a named group focusable only from code, and handles no key itself", async () => {
  const { board, onMove, storeMove } = await render();
  expect(board.getAttribute("role")).toBe("group");
  expect(board.getAttribute("aria-label")).toBe("Board.AccessibleName");
  expect(board.tabIndex).toBe(-1);
  expect(host.querySelector('[role="grid"], [role="gridcell"], [aria-selected]')).toBeNull();
  const table = board.querySelector('[role="table"]')!;
  expect(table.querySelectorAll('[role="row"]')).toHaveLength(8);
  expect(table.querySelectorAll('[role="row"] > [role="cell"]')).toHaveLength(64);
  for (const key of ["Enter", " ", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Escape"]) {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    await act(async () => board.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(false);
  }
  expect(onMove).not.toHaveBeenCalled();
  expect(storeMove).not.toHaveBeenCalled();
});

test("swap orientation ignores a focused modal button and still flips outside the dialog", async () => {
  const { board } = await render();
  const { button } = focusedDialogButton(host);
  expect(document.activeElement).toBe(button);
  const before = tree.getState();
  expect(before.dirty).toBe(false);

  const event = pressKey("f", { target: button });

  expect(tree.getState().headers.orientation).toBe(before.headers.orientation);
  expect(tree.getState().dirty).toBe(false);
  expect(event.defaultPrevented).toBe(false);
  board.focus();
  pressKey("f", { target: board });
  expect(tree.getState().headers.orientation).toBe("black");
  expect(tree.getState().dirty).toBe(true);
});

async function wheel(board: HTMLDivElement, deltaY: number, init: WheelEventInit = {}) {
  await act(async () => {
    board.dispatchEvent(new WheelEvent("wheel", { deltaY, bubbles: true, ...init }));
  });
}

test("the wheel steps once per notch, and a touchpad's swipe does not run through the game", async () => {
  tree.getState().makeMoves({
    payload: ["e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "Ba4", "Nf6", "O-O", "Be7"],
  });
  tree.getState().goToStart();
  const { board } = await render({}, false, true);
  const ply = () => tree.getState().position.length;
  await wheel(board, 100);
  expect(ply()).toBe(1);
  for (let i = 0; i < 5; i += 1) await wheel(board, 100);
  expect(ply()).toBe(6);

  // A sideways swipe, and a zoom, step nothing.
  await wheel(board, 0, { deltaX: 40 });
  await wheel(board, 100, { ctrlKey: true });
  await wheel(board, 100, { metaKey: true });
  expect(ply()).toBe(6);

  for (let i = 0; i < 20; i += 1) await wheel(board, -4);
  expect(ply()).toBe(5);
});

test("a chosen palette piece rests the board's own pieces while a position is edited", async () => {
  const { rerender } = await render({ editingMode: true });
  expect(boardConfig.current.movable).toMatchObject({ free: true, color: "both" });
  await rerender({ editingMode: true, selectedPiece: { role: "queen", color: "white" } });
  expect(boardConfig.current.movable).toMatchObject({ free: true, color: undefined });
  // Outside the editor the chosen piece has no say.
  await rerender({ selectedPiece: { role: "queen", color: "white" } });
  expect(boardConfig.current.movable).toMatchObject({ free: false, color: "white" });
});

test("castling is drawn as the king's move: variation arrows, practice hint, submitted move", async () => {
  const fen = "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1";
  tree.getState().setFen(fen);
  for (const san of ["O-O", "O-O-O", "Ra2"]) {
    tree.getState().makeMove({ payload: san });
    tree.getState().goToStart();
  }
  const squares = () =>
    boardConfig.current.drawable.autoShapes.map((shape: { orig: string; dest: string }) => [
      shape.orig,
      shape.dest,
    ]);
  const { rerender } = await render({ onMove: () => new Promise<boolean>(() => {}) });
  expect(squares()).toEqual([
    ["e1", "g1"],
    ["e1", "c1"],
    ["a1", "a2"],
  ]);
  await rerender({ practiceMove: { canMove: true, hintSan: "O-O-O", submitMove: vi.fn() } });
  expect(squares()).toEqual([["e1", "c1"]]);
  await rerender({ onMove: () => new Promise<boolean>(() => {}) });
  await act(async () => void boardConfig.current.movable.events.after("e1", "h1", {}));
  expect(boardConfig.current.lastMove).toEqual(["e1", "g1"]);
});

function promotionProps() {
  return promotionModal.mock.calls.at(-1)![0];
}

test("wheel navigation closes the promotion picker and a later choice plays nothing", async () => {
  tree.getState().setFen("k7/4P3/8/8/8/8/8/4K3 w - - 0 1");
  tree.getState().makeMoves({ payload: ["Kd1", "Kb8"] });
  const { board, onMove, storeMove } = await render({}, false, true);
  await act(async () => boardConfig.current.movable.events.after("e7", "e8", {}));
  expect(promotionProps().pendingMove).toEqual({ from: 52, to: 60 });

  await wheel(board, -100);
  expect(tree.getState().position).toEqual([0]);
  expect(promotionProps().pendingMove).toBeNull();

  // Returning to the original position does not resurrect the abandoned choice.
  await wheel(board, 100);
  expect(tree.getState().position).toEqual([0, 0]);
  expect(promotionProps().pendingMove).toBeNull();
  await act(async () => promotionProps().confirmMove("queen"));
  expect(onMove).not.toHaveBeenCalled();
  expect(storeMove).not.toHaveBeenCalled();
});

async function typeMove(move: string) {
  const input = host.querySelector<HTMLInputElement>('input[placeholder="MoveInput.EnterMove"]')!;
  expect(input).not.toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, move);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  return input;
}

test("history with variations disabled refuses a legal text move", async () => {
  tree.getState().makeMoves({ payload: ["e4", "e5", "Nf3", "Nc6"] });
  tree.getState().goToMove([0, 0]);
  const { onMove, storeMove } = await render({ disableVariations: true }, true);
  const input = await typeMove("Bc4");
  expect(onMove).not.toHaveBeenCalled();
  expect(storeMove).not.toHaveBeenCalled();
  expect(tree.getState().position).toEqual([0, 0]);
  expect(input.value).toBe("Bc4");
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(input.getAttribute("aria-label")).toBe("MoveInput.EnterMove");
  const errorId = input.getAttribute("aria-describedby");
  expect(errorId).toBeTruthy();
  const error = document.getElementById(errorId!);
  expect(error?.textContent).toBe("MoveInput.InvalidMove");
  expect(error?.getAttribute("aria-live")).toBe("polite");

  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Bc");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(document.getElementById(errorId!)).toBeNull();
  expect(host.textContent).not.toContain("MoveInput.InvalidMove");
  expect(input.hasAttribute("aria-describedby")).toBe(false);
  expect(input.getAttribute("aria-invalid")).toBe("false");
});

test.each([
  { viewOnly: true },
  { editingMode: true },
  { movable: "none" as const },
  { movable: "black" as const },
  { practiceMove: { canMove: false, submitMove: vi.fn() } },
])("restricted board refuses text e4: %j", async (props) => {
  const { onMove, storeMove } = await render(props, true);
  const input = await typeMove("e4");
  expect(onMove).not.toHaveBeenCalled();
  expect(storeMove).not.toHaveBeenCalled();
  expect(tree.getState().position).toEqual([]);
  expect(input.value).toBe("e4");
  expect(input.getAttribute("aria-invalid")).toBe("true");
});

test("a legal live text move reaches onMove and clears the input", async () => {
  const { onMove, storeMove } = await render({ disableVariations: true }, true);
  const input = await typeMove(" e4 ");
  expect(onMove).toHaveBeenCalledExactlyOnceWith("e2e4");
  expect(storeMove).not.toHaveBeenCalled();
  expect(input.value).toBe("");
});

test("an invalid text move is refused", async () => {
  const { onMove, storeMove } = await render({}, true);
  const input = await typeMove("e5");
  expect(onMove).not.toHaveBeenCalled();
  expect(storeMove).not.toHaveBeenCalled();
  expect(input.value).toBe("e5");
  expect(input.getAttribute("aria-invalid")).toBe("true");
});

test("a successful unchanged text move clears the previous error after the position changes", async () => {
  const { onMove } = await render({}, true);
  const input = await typeMove("e5");
  expect(onMove).not.toHaveBeenCalled();
  expect(host.textContent).toContain("MoveInput.InvalidMove");
  expect(input.getAttribute("aria-invalid")).toBe("true");

  await act(async () => {
    tree.getState().makeMove({ payload: "e4" });
  });
  expect(input.value).toBe("e5");
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });

  expect(onMove).toHaveBeenCalledExactlyOnceWith("e7e5");
  expect(input.value).toBe("");
  expect(host.textContent).not.toContain("MoveInput.InvalidMove");
  expect(input.getAttribute("aria-invalid")).toBe("false");
});

test("a text move in practice submits SAN without advancing the tree", async () => {
  const submitMove = vi.fn();
  const { onMove, storeMove } = await render({ practiceMove: { canMove: true, submitMove } }, true);
  const input = await typeMove("e2e4");
  expect(submitMove).toHaveBeenCalledExactlyOnceWith("e4");
  expect(onMove).not.toHaveBeenCalled();
  expect(storeMove).not.toHaveBeenCalled();
  expect(input.value).toBe("");
});

test("hidden engine lines and marks leave the board, the player's own stay", async () => {
  tree.getState().makeMoves({ payload: ["e4", "e5"] });
  tree.getState().goToStart();
  tree.getState().makeMove({ payload: "d4" });
  tree.getState().goToStart();
  tree.getState().makeMove({ payload: "c4" });
  tree.getState().goToStart();
  tree.setState((state) => {
    const [e4, d4, c4] = state.root.children;
    const marked = { ...e4, nags: [2], reportMark: 2 };
    return { root: { ...state.root, children: [marked, { ...d4, reportLine: true }, c4] } };
  });
  const { atoms } = await render();
  const arrows = () =>
    boardConfig.current.drawable.autoShapes.map((shape: { orig: string }) => shape.orig);
  expect(arrows()).toEqual(["e2", "d2", "c2"]);
  await act(async () => atoms.set(showEngineLinesAtom, false));
  expect(arrows()).toEqual(["e2", "c2"]);

  await act(async () => atoms.set(showCommentsFamily("board-test"), true));
  const hint = () => boardConfig.current.overlay && boardConfig.current.overlay.props.annotation;
  await act(async () => tree.getState().goToMove([0]));
  expect(hint()).toBe("?");
  await act(async () => atoms.set(showEngineMarksAtom, false));
  expect(hint()).toBe(false);
  await act(async () => tree.getState().setAnnotation("!"));
  expect(hint()).toBe("!");
});

test("practice hides variation arrows and draws only a legal hint arrow", async () => {
  tree.getState().makeMove({ payload: "e4" });
  tree.getState().goToStart();
  tree.getState().makeMove({ payload: "d4" });
  tree.getState().goToStart();
  await render();
  expect(boardConfig.current.drawable.autoShapes).toHaveLength(2);
  await render({ practiceMove: { canMove: true, hintSan: "Nf3", submitMove: vi.fn() } });
  expect(boardConfig.current.drawable.autoShapes).toEqual([
    { orig: "g1", dest: "f3", brush: "green" },
  ]);
  await render({ practiceMove: { canMove: true, hintSan: "invalid", submitMove: vi.fn() } });
  expect(boardConfig.current.drawable.autoShapes).toEqual([]);
});

test("a rejected practice move reapplies the position and legal destinations", async () => {
  await render({ practiceMove: { canMove: true, submitMove: vi.fn() } });
  const before = boardConfig.current;
  await act(async () => boardConfig.current.movable.events.after("e2", "e4", {}));
  expect(boardConfig.current).not.toBe(before);
  expect(boardConfig.current.fen).toBe(before.fen);
  expect(boardConfig.current.movable.dests.get("e2")).toContain("e4");
});

test.each([
  ["5k2/8/8/8/8/8/8/4K2R w K - 0 1", "O-O", "O-O+", ["e1", "g1"]],
  ["3k4/8/8/8/8/8/8/R3K3 w Q - 0 1", "O-O-O", "O-O-O+", ["e1", "c1"]],
  ["5k2/8/4Q2P/8/8/8/8/4K2R w K - 0 1", "O-O", "O-O#", ["e1", "g1"]],
  ["3k4/8/1P2Q3/8/8/8/8/R3K3 w Q - 0 1", "O-O-O", "O-O-O#", ["e1", "c1"]],
  ["4k2r/8/8/8/8/8/8/5K2 b k - 0 1", "O-O", "O-O+", ["e8", "g8"]],
  ["4k3/8/8/8/8/8/8/4K2R w K - 0 1", "O-O", "O-O", ["e1", "g1"]],
] as const)(
  "castling highlights the king destination from %s",
  async (fen, move, san, lastMove) => {
    tree.getState().setFen(fen);
    tree.getState().makeMove({ payload: move });
    expect(tree.getState().currentNode().san).toBe(san);
    await render();
    expect(boardConfig.current.lastMove).toEqual(lastMove);
  },
);

test.each([
  ["O-O", "e1h1"],
  ["e1h1", "e1h1"],
  ["e1g1", "e1g1"],
  ["O-O-O", "e1a1"],
  ["e1c1", "e1c1"],
])("legal text castling %s reaches onMove as %s", async (text, uci) => {
  tree.getState().setFen("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1");
  const { onMove, storeMove } = await render({}, true);
  const input = await typeMove(text);
  expect(onMove).toHaveBeenCalledExactlyOnceWith(uci);
  expect(storeMove).not.toHaveBeenCalled();
  expect(input.value).toBe("");
});

test.each([
  ["a8=Q+", "a7a8q"],
  ["a7a8n", "a7a8n"],
])("legal text promotion %s reaches onMove as %s", async (text, uci) => {
  tree.getState().setFen("7k/P7/8/8/8/8/8/7K w - - 0 1");
  const { onMove, storeMove } = await render({}, true);
  const input = await typeMove(text);
  expect(onMove).toHaveBeenCalledExactlyOnceWith(uci);
  expect(storeMove).not.toHaveBeenCalled();
  expect(input.value).toBe("");
});

test("board width cap uses --board-area-height with viewport fallback", async () => {
  await render();
  const surface = host.querySelector<HTMLElement>("[data-board-surface]")!;
  const maxWidth = surface.parentElement!.style.maxWidth;
  expect(maxWidth).toContain(
    "var(--board-area-height, calc(100vh - 2.625rem - var(--mantine-spacing-sm)))",
  );
  expect(maxWidth).not.toContain("--board-below-height");
  const barInset = surface.parentElement!.style.getPropertyValue("--board-bar-inset");
  expect(barInset).toContain("var(--board-eval-width, 25px)");
  expect(barInset).toContain("var(--board-gap, var(--mantine-spacing-sm))");
});

test("forwards actions into the top BoardBar only", async () => {
  await render({ actions: <button type="button">Action</button> });
  const bars = boardBar.mock.calls.slice(-2).map(([props]) => props);
  expect(bars.find((props) => props.placement === "above")?.actions).toBeDefined();
  expect(bars.find((props) => props.placement === "below")?.actions).toBeUndefined();
  expect(host.querySelector('[data-bar="above"] button')?.textContent).toBe("Action");
  expect(host.querySelector('[data-bar="below"] button')).toBeNull();
});

test.each([false, true])(
  "Clear Shapes clears shapes (game mode disableVariations=%s) and ignores a focused blocking dialog",
  async (disableVariations) => {
    const shapes = [{ orig: "a1", dest: "a3", brush: "green" }] as const;
    await act(async () => {
      tree.getState().setShapes([...shapes]);
      tree.setState({ dirty: false });
    });
    const { board } = await render({ disableVariations, viewOnly: disableVariations });

    const { button } = focusedDialogButton(host);
    expect(document.activeElement).toBe(button);
    const blocked = pressKey("l", { ctrlKey: true, target: button });
    expect(tree.getState().currentNode().shapes).toEqual(shapes);
    expect(tree.getState().dirty).toBe(false);
    expect(blocked.defaultPrevented).toBe(false);

    board.focus();
    const event = pressKey("l", { ctrlKey: true, target: board });
    expect(event.defaultPrevented).toBe(true);
    expect(tree.getState().currentNode().shapes).toEqual([]);
  },
);

test("renders board clocks when any node (including a variation-only move) carries a clock without a TimeControl tag", async () => {
  await render();
  expect(host.querySelectorAll("[data-clock]")).toHaveLength(0);

  await act(async () => {
    tree.getState().makeMove({ payload: "e4" });
    tree.getState().goToStart();
    tree.getState().makeMove({ payload: "d4" });
    tree.getState().setClock(5160);
    tree.getState().goToStart();
  });

  expect(host.querySelectorAll("[data-clock]")).toHaveLength(2);
});

test("editing mode puts the selected piece on any selected square, a1 included", async () => {
  await render({ editingMode: true, selectedPiece: { role: "queen", color: "white" } });
  await act(async () => boardConfig.current.events.select("a1"));
  expect(tree.getState().currentNode().fen).toBe(
    "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/QNBQKBNR w Kkq - 0 1",
  );
});

test("editing mode ignores a selected square while the position does not parse", async () => {
  tree.setState({ root: { ...tree.getState().root, fen: "not a fen" } });
  await render({ editingMode: true, selectedPiece: { role: "queen", color: "white" } });
  await act(async () => boardConfig.current.events.select("e4"));
  expect(tree.getState().currentNode().fen).toBe("not a fen");
});

test("editing mode moves a piece also in a position given by its pieces only", async () => {
  tree.setState({ root: { ...tree.getState().root, fen: "4k3/8/8/8/8/8/8/4K3" } });
  await render({ editingMode: true });
  await act(async () => boardConfig.current.setBoardFen("4k3/8/8/8/8/8/8/3K4"));
  expect(tree.getState().currentNode().fen).toBe("4k3/8/8/8/8/8/8/3K4 w - - 0 1");
});

const describedSquare = (square: string) =>
  host.querySelector(`[role="cell"][aria-label^="${square} "]`)!.getAttribute("aria-label");

test("a set-up position that is not legal keeps its description and side to move", async () => {
  // Black to move with White in check.
  const fen = "4k3/8/8/8/8/8/5q2/4K3 b - - 0 1";
  tree.setState({ root: { ...tree.getState().root, fen } });
  await render({ editingMode: true });
  expect(boardConfig.current.turnColor).toBe("black");
  expect(describedSquare("f2")).toBe("f2 Board.Aria.Piece");
  expect(describedSquare("e1")).toBe("e1 Board.Aria.Piece");
  expect(describedSquare("e2")).toBe("e2 Board.Aria.EmptySquare");
});

const AFTER_E4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";

test("a dropped move waiting for onMove stays on its square and is not replayed", async () => {
  const answer = Promise.withResolvers<boolean>();
  const { onMove } = await render();
  onMove.mockReturnValueOnce(answer.promise);
  const startFen = tree.getState().currentNode().fen;
  await act(async () => void boardConfig.current.movable.events.after("e2", "e4", {}));

  // Any re-render while native decides keeps the piece where it was dropped.
  expect(onMove).toHaveBeenCalledExactlyOnceWith("e2e4");
  expect(tree.getState().currentNode().fen).toBe(startFen);
  expect(boardConfig.current.fen).toBe(AFTER_E4);
  expect(boardConfig.current.lastMove).toEqual(["e2", "e4"]);
  expect(boardConfig.current.turnColor).toBe("black");
  expect(boardConfig.current.movable.dests.size).toBe(0);
  expect(describedSquare("e4")).toBe("e4 Board.Aria.Piece");
  expect(describedSquare("e2")).toBe("e2 Board.Aria.EmptySquare");

  // Native accepts and the tree takes the move: the board already shows that position.
  await act(async () => {
    tree.getState().makeMove({ payload: { from: 12, to: 28 } });
    answer.resolve(true);
  });
  expect(boardConfig.current.fen).toBe(AFTER_E4);
  expect(boardConfig.current.lastMove).toEqual(["e2", "e4"]);
});

test("a refused move returns the board to the tree's position", async () => {
  const answer = Promise.withResolvers<boolean>();
  const { onMove } = await render();
  onMove.mockReturnValueOnce(answer.promise);
  const startFen = tree.getState().currentNode().fen;
  await act(async () => void boardConfig.current.movable.events.after("e2", "e4", {}));
  expect(boardConfig.current.fen).toBe(AFTER_E4);

  await act(async () => answer.resolve(false));
  expect(boardConfig.current.fen).toBe(startFen);
  expect(boardConfig.current.lastMove).toBeUndefined();
  expect(boardConfig.current.turnColor).toBe("white");
  expect(boardConfig.current.movable.dests.size).toBeGreaterThan(0);
});

test("a waiting move shows only in the position it was made in", async () => {
  const answer = Promise.withResolvers<boolean>();
  const { onMove } = await render();
  onMove.mockReturnValueOnce(answer.promise);
  await act(async () => void boardConfig.current.movable.events.after("e2", "e4", {}));
  expect(boardConfig.current.fen).toBe(AFTER_E4);

  // The tree moves on to another position before native answers: the board follows the tree.
  await act(async () => tree.getState().makeMove({ payload: { from: 11, to: 27 } }));
  const treeFen = tree.getState().currentNode().fen;
  expect(treeFen).not.toBe(AFTER_E4);
  expect(boardConfig.current.fen).toBe(treeFen);
  await act(async () => answer.resolve(false));
  expect(boardConfig.current.fen).toBe(treeFen);
});

test("a typed move waits while a dropped move is still waiting", async () => {
  const answer = Promise.withResolvers<boolean>();
  // Against an engine the human's colour stays movable, whoever is to move.
  const { onMove } = await render({ movable: "white" }, true);
  onMove.mockReturnValueOnce(answer.promise);
  await act(async () => void boardConfig.current.movable.events.after("e2", "e4", {}));
  await typeMove("d4");
  expect(onMove).toHaveBeenCalledExactlyOnceWith("e2e4");
  expect(boardConfig.current.fen).toBe(AFTER_E4);
  await act(async () => answer.resolve(false));
});

test("in Read a move the repertoire does not hold stays on the board beside an unchanged tree", async () => {
  tree.getState().makeMove({ payload: "e4" });
  tree.getState().goToStart();
  tree.setState({ dirty: false });
  tree.getState().setEditMode("read");

  const { atoms } = await render({ onMove: undefined, repertoire: true });
  await act(async () => atoms.set(evalOpenFamily("board-test"), true));
  const before = boardConfig.current;
  const rootBefore = tree.getState().root;
  expect(before.drawable.enabled).toBe(false);

  await act(async () => boardConfig.current.movable.events.after("d2", "d4", {}));

  expect(tree.getState().root).toBe(rootBefore);
  expect(tree.getState().position).toEqual([]);
  expect(tree.getState().dirty).toBe(false);
  expect(tree.getState().readLine).toMatchObject({ anchor: [], ply: 1 });
  // The board shows the move, and the engine's line (eval bar, arrows) is the shown one.
  expect(boardConfig.current.fen).toBe(tree.getState().currentNode().fen);
  expect(boardConfig.current.fen).not.toBe(before.fen);
  expect(evalBarScore.mock.lastCall?.[0].moves).toEqual(["d2d4"]);
});
