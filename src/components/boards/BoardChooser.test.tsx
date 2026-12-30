import { WorkspaceTabScope } from "@/state/tabScope";
import type { Config } from "@lichess-org/chessground/config";
import { MantineProvider } from "@mantine/core";
import { Provider, createStore as createAtomStore } from "jotai";
import { act, useContext, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  TreeStateContext,
  TreeStateProvider,
  VariationChooserContext,
} from "@/components/common/TreeStateContext";
import MoveControls from "@/components/common/MoveControls";
import PuzzleBoard from "@/components/puzzles/PuzzleBoard";
import {
  activeTabAtom,
  tabsAtom,
  evalOpenFamily,
  enginesAtom,
  tabEngineSettingsFamily,
  showArrowsAtom,
  showVariationArrowsAtom,
  invisibleFamily,
  enableBoardScrollAtom,
  focusShownInReadFamily,
  notationFocusFamily,
} from "@/state/atoms";
import { focusTokens } from "@/components/common/notationRows";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import type { VariationChooserStore } from "@/state/store/variationChooser";
import { press } from "@/tests/keyboard";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { fixtureNode } from "@/tests/treeFixtures";
import { defaultTree, type TreeState } from "@/utils/treeReducer";
import Board from "@/components/boards/Board";
import { childMoveArrow, continuationBrushes } from "@/components/boards/continuationArrows";
import { defaults } from "@lichess-org/chessground/state";
import { splitPgnComment } from "@/utils/pgnComment";
import { toDrawShape } from "@/utils/drawings";
import type { Engine } from "@/utils/engines";

const engine = vi.hoisted(() => ({ enabled: false, indices: [0] }));
vi.mock("@/state/atoms", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/atoms")>();
  const { atom } = await import("jotai");
  const bestMoves = (tab: string) =>
    atom((get) => {
      // Re-read the hoisted cache flag when the test toggles this tab's engine.
      get(original.tabEngineSettingsFamily({ tab, engineId: loadedEngine.id }));
      return engine.enabled
        ? new Map(
            engine.indices.map((index) => [
              index,
              [
                { pv: ["e2e4"], winChance: 50 },
                { pv: ["g1f3"], winChance: 50 },
              ],
            ]),
          )
        : new Map();
    });
  return { ...original, enginesAtom: atom<Engine[]>([]), createBestMovesAtom: bestMoves };
});
let boardConfig: Config;
vi.mock("@/chessground/Chessground", () => ({
  Chessground: (props: Config) => {
    boardConfig = props;
    return <div data-chessground />;
  },
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ i18n: { language: "en-US" }, t: (key: string) => key }),
}));
vi.mock("@/utils/sound", () => ({ playSound: vi.fn() }));
vi.mock("@/platform/native", () => ({ platform: () => "linux", warn: vi.fn(), error: vi.fn() }));
vi.mock("@/components/common/ShowMaterial", () => ({ default: () => null }));
vi.mock("@/components/common/FideInfo", () => ({ default: () => null }));
vi.mock("@/components/boards/BoardBar", () => ({
  BoardBar: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/boards/EvalBar", () => ({ default: () => null }));
vi.mock("@/components/boards/MoveInput", () => ({ default: () => null }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();
let host: HTMLDivElement;
let root: Root;
let tree: TreeStore;
let chooser: VariationChooserStore;
const loadedEngine: Engine = {
  type: "lichess",
  id: "board-engine",
  name: "Board engine",
  url: "https://lichess.org",
  loaded: true,
};
const engineSettings = (engineId = loadedEngine.id, tab = "chooser-test") =>
  tabEngineSettingsFamily({ tab, engineId });

function Capture() {
  tree = useContext(TreeStateContext)!;
  chooser = useContext(VariationChooserContext)!;
  return null;
}
function initialTree() {
  const store = createTreeStore();
  for (const san of ["e4", "d4", "c4"]) {
    store.getState().makeMove({ payload: san });
    store.getState().goToPrevious();
  }
  return store.getState();
}
function render(initial: TreeState = initialTree(), puzzle = false) {
  const atoms = createAtomStore();
  atoms.set(tabsAtom, [
    { name: "Chooser", value: "chooser-test", type: "analysis", gameOrigin: { kind: "none" } },
  ]);
  atoms.set(activeTabAtom, "chooser-test");
  atoms.set(showVariationArrowsAtom, true);
  atoms.set(showArrowsAtom, true);
  atoms.set(evalOpenFamily("chooser-test"), true);
  atoms.set(enginesAtom, [loadedEngine]);
  atoms.set(engineSettings(), (settings) => ({ ...settings, enabled: engine.enabled }));
  act(() =>
    root.render(
      <Provider store={atoms}>
        <MantineProvider env="test">
          <WorkspaceTabScope tabId="chooser-test">
            <TreeStateProvider initial={initial}>
              <Capture />
              {puzzle ? (
                <PuzzleBoard
                  puzzles={[]}
                  currentPuzzle={0}
                  changeCompletion={vi.fn()}
                  generatePuzzle={vi.fn()}
                  db={null}
                />
              ) : (
                <Board editingMode={false} boardRef={{ current: null }} />
              )}
              <MoveControls />
            </TreeStateProvider>
          </WorkspaceTabScope>
        </MantineProvider>
      </Provider>,
    ),
  );
  return atoms;
}
beforeEach(() => {
  engine.enabled = false;
  engine.indices = [0];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

test("disabling an engine removes cached autoShapes and preserves the user's stored arrow", () => {
  engine.enabled = false;
  const atoms = render(defaultTree());
  expect(atoms.get(engineSettings()).enabled).toBe(false);
  const stored = { orig: "a1", dest: "a3", brush: "green" } as const;
  act(() => boardConfig.drawable!.onChange!([stored]));
  const storedShapes = tree.getState().currentNode().shapes;
  expect(storedShapes).toEqual([stored]);
  expect(boardConfig.drawable!.shapes).toBe(storedShapes);
  expect(boardConfig.drawable!.autoShapes).toEqual([]);

  act(() => {
    engine.enabled = true;
    atoms.set(engineSettings(), (settings) => ({ ...settings, enabled: true }));
  });

  expect(tree.getState().currentNode().shapes).toBe(storedShapes);
  expect(tree.getState().currentNode().shapes).toEqual([stored]);
  expect(boardConfig.drawable!.shapes).toBe(storedShapes);
  expect(boardConfig.drawable!.autoShapes!.map((shape) => shape.brush)).toEqual([
    "blue",
    "paleBlue",
  ]);

  act(() => atoms.set(engineSettings(), (settings) => ({ ...settings, enabled: false })));

  expect(engine.enabled).toBe(true);
  expect(tree.getState().currentNode().shapes).toBe(storedShapes);
  expect(tree.getState().currentNode().shapes).toEqual([stored]);
  expect(boardConfig.drawable!.shapes).toBe(storedShapes);
  expect(boardConfig.drawable!.autoShapes).toEqual([]);
});

test("engine arrows require this tab's enabled loaded engine at the cached index, including engines without lines", () => {
  engine.enabled = true;
  engine.indices = [1, 2];
  const atoms = render(defaultTree());
  const empty = { ...loadedEngine, id: "empty" };
  const first = { ...loadedEngine, id: "first" };
  const second = { ...loadedEngine, id: "second" };
  act(() => {
    atoms.set(enginesAtom, [{ ...loadedEngine, loaded: false }, empty, first, second]);
    atoms.set(engineSettings(empty.id), (settings) => ({ ...settings, enabled: true }));
    atoms.set(engineSettings(second.id, "other-tab"), (settings) => ({
      ...settings,
      enabled: true,
    }));
  });
  expect(boardConfig.drawable!.autoShapes).toEqual([]);

  act(() => atoms.set(engineSettings(first.id), (settings) => ({ ...settings, enabled: true })));
  expect(boardConfig.drawable!.autoShapes!.map((shape) => shape.brush)).toEqual([
    "yellow",
    "paleYellow",
  ]);

  act(() => {
    atoms.set(engineSettings(first.id), (settings) => ({ ...settings, enabled: false }));
    atoms.set(engineSettings(second.id), (settings) => ({ ...settings, enabled: true }));
  });
  expect(boardConfig.drawable!.autoShapes!.map((shape) => shape.brush)).toEqual([
    "cyan",
    "paleCyan",
  ]);
});

test("engine arrows take the engine's own colour, also for the fifth and later engines", () => {
  engine.enabled = true;
  engine.indices = [0, 5];
  const atoms = render(defaultTree());
  const engines = Array.from({ length: 6 }, (_, index) => ({
    ...loadedEngine,
    id: `engine-${index}`,
    ...(index === 0 && { color: "pink" as const }),
    ...(index === 5 && { color: "orange" as const }),
  }));
  act(() => {
    atoms.set(enginesAtom, engines);
    atoms.set(engineSettings("engine-0"), (settings) => ({ ...settings, enabled: true }));
  });
  const brushes = () => boardConfig.drawable!.autoShapes!.map((shape) => shape.brush);
  expect(brushes()).toEqual(["enginePink", "paleEnginePink"]);
  act(() => {
    atoms.set(engineSettings("engine-0"), (settings) => ({ ...settings, enabled: false }));
    atoms.set(engineSettings("engine-5"), (settings) => ({ ...settings, enabled: true }));
  });
  expect(brushes()).toEqual(["orange", "paleOrange"]);
});

test("hidden notation suppresses variation arrows", () => {
  const atoms = render();
  const variation = () =>
    (boardConfig.drawable!.autoShapes ?? []).filter((shape) => shape.brush === "variation");
  expect(variation().length).toBeGreaterThan(1);
  act(() => atoms.set(invisibleFamily("chooser-test"), true));
  expect(variation()).toEqual([]);
  act(() => atoms.set(invisibleFamily("chooser-test"), false));
  expect(variation().length).toBeGreaterThan(1);
});

test("rendered arrows give chooser candidates priority over engines and suppress ordinary variations only while open", () => {
  engine.enabled = true;
  render();
  const stored = { orig: "a1", dest: "a3", brush: "green" } as const;
  act(() => tree.getState().setShapes([stored]));
  const closed = boardConfig.drawable!.autoShapes!;
  expect(closed.map((shape) => shape.brush)).toEqual([
    "blue",
    "paleBlue",
    "variation",
    "variation",
  ]);
  expect(boardConfig.drawable!.shapes).toEqual([stored]);
  press("ArrowRight");
  expect(boardConfig.drawable!.autoShapes).toEqual([
    { orig: "e2", dest: "e4", brush: "continuationSelected" },
    { orig: "d2", dest: "d4", brush: "continuationOther" },
    { orig: "c2", dest: "c4", brush: "continuationOther" },
    closed[1],
  ]);
  expect(boardConfig.drawable!.shapes).toEqual([stored]);
  expect(boardConfig.drawable!.brushes).toBe(continuationBrushes);
  expect(continuationBrushes.continuationSelected.opacity).toBe(1);
  expect(continuationBrushes.continuationOther.opacity).toBeLessThan(
    continuationBrushes.continuationSelected.opacity,
  );
  expect(continuationBrushes.continuationOther.lineWidth).toBeLessThan(
    continuationBrushes.continuationSelected.lineWidth,
  );
  press("ArrowDown");
  expect(
    boardConfig.drawable!.autoShapes!.find((shape) => shape.brush === "continuationSelected"),
  ).toEqual({ orig: "d2", dest: "d4", brush: "continuationSelected" });
  press("ArrowUp");
  expect(boardConfig.drawable!.autoShapes![0].brush).toBe("continuationSelected");
  press("Escape");
  expect(boardConfig.drawable!.autoShapes).toEqual(closed);
  act(() => boardConfig.drawable!.onChange!([]));
  expect(tree.getState().currentNode().shapes).toEqual([]);
  expect(boardConfig.drawable!.autoShapes).toEqual(closed);
});

test("arrows use a transposed node's candidate moves rather than the leaf's direct children", () => {
  const initial = initialTree();
  const targetStore = createTreeStore();
  targetStore.getState().makeMove({ payload: "e4" });
  for (const san of ["e5", "c5", "e6"]) {
    targetStore.getState().makeMove({ payload: san });
    targetStore.getState().goToPrevious();
  }
  const target = targetStore.getState().currentNode();
  const rootNode = {
    ...initial.root,
    children: [target, fixtureNode("leaf", { fen: target.fen })],
  };
  render({ ...initial, root: rootNode, position: [1] });
  press("ArrowRight");
  expect(boardConfig.drawable!.autoShapes).toHaveLength(3);
  expect(boardConfig.drawable!.autoShapes![1]).toEqual({
    orig: "c7",
    dest: "c5",
    brush: "continuationOther",
  });
});

test("card is a sibling of the board, hover selects and click plays without showing follow-ups", () => {
  const initial = initialTree();
  render({
    ...initial,
    root: {
      ...initial.root,
      children: initial.root.children.map((child, index) =>
        index === 0 ? { ...child, children: [fixtureNode("e5", { halfMoves: 2 })] } : child,
      ),
    },
  });
  press("ArrowRight");
  const list = host.querySelector('[role="listbox"]')!;
  expect(list.closest("[data-board-focus-target]")).toBeNull();
  expect(list.parentElement!.parentElement).toBe(
    host.querySelector("[data-board-focus-target]")!.parentElement,
  );
  const options = list.querySelectorAll<HTMLElement>('[role="option"]');
  expect([...options].map((row) => row.textContent)).toEqual(["1. e4", "1. d4", "1. c4"]);
  expect(options[0].querySelector("span")!.getAttribute("style")).toContain("font-weight: 600");
  act(() => options[2].dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
  expect(chooser.getState().choice?.selected).toBe(2);
  expect(options[2].getAttribute("aria-selected")).toBe("true");
  act(() => options[2].click());
  expect(tree.getState().position).toEqual([2]);
  expect(host.querySelector('[role="listbox"]')).toBeNull();
});

test("puzzle board uses the same frame, card and brushes", () => {
  render(initialTree(), true);
  const stored = { orig: "a1", dest: "a3", brush: "green" } as const;
  act(() => boardConfig.drawable!.onChange!([stored]));
  expect(tree.getState().currentNode().shapes).toEqual([stored]);
  press("ArrowRight");
  const board = host.querySelector('[class*="chessboard"]')!;
  const list = host.querySelector('[role="listbox"]')!;
  expect(list.parentElement!.parentElement).toBe(board.parentElement);
  expect(boardConfig.drawable!.autoShapes).toHaveLength(3);
  expect(boardConfig.drawable!.shapes).toEqual([stored]);
  expect(boardConfig.drawable!.brushes).toBe(continuationBrushes);
  press("Escape");
  expect(boardConfig.drawable!.autoShapes).toEqual([]);
  act(() => boardConfig.drawable!.onChange!([]));
  expect(tree.getState().currentNode().shapes).toEqual([]);
  expect(boardConfig.drawable!.shapes).toEqual([]);
  expect(boardConfig.drawable!.autoShapes).toEqual([]);
});

test("a child without a move has no arrow", () => {
  expect(childMoveArrow(defaultTree().root, "variation")).toBeNull();
});

test("imported six-color arrows and squares reach the board with distinct brushes and their appearances", () => {
  const parsed = splitPgnComment(
    "[%cal Ra1a3,Gb1b3,Yc1c3,Bd1d3,Oe1e3,Cf1f3,Xg1g3] [%csl Ra4,Gb4,Yc4,Bd4,Oe4,Cf4]",
  );
  const initial = defaultTree();
  initial.root.shapes = parsed.shapes.map(toDrawShape);
  render(initial);
  expect(boardConfig.drawable!.autoShapes).toEqual([]);
  expect(boardConfig.drawable!.shapes).toEqual(initial.root.shapes);
  expect(initial.root.shapes.map((shape) => shape.brush)).toEqual([
    "red",
    "green",
    "yellow",
    "blue",
    "orange",
    "cyan",
    "red",
    "green",
    "yellow",
    "blue",
    "orange",
    "cyan",
  ]);
  const brushes = boardConfig.drawable!.brushes!;
  expect(
    new Set(["red", "green", "yellow", "blue", "orange", "cyan"].map((name) => brushes[name].color))
      .size,
  ).toBe(6);
  // Yellow is deliberately a clear yellow so it stays distinct from orange; the rest keep
  // chessground's appearance.
  expect(brushes.yellow).toEqual({ key: "y", color: "#e8c500", opacity: 1, lineWidth: 10 });
  const { yellow: _replaced, ...unchanged } = defaults().drawable.brushes;
  for (const [name, brush] of Object.entries(unchanged)) {
    expect(brushes[name]).toEqual(brush);
  }
});

test("above the notation's focus the board shows no arrows for hidden moves and the wheel keeps to the line", () => {
  // 1.e4, 1.d4 d5 (1...f5) and 1.c4: the focus is on 1.d4.
  const store = createTreeStore(undefined, initialTree());
  for (const payload of ["d5", "f5"]) {
    store.getState().goToMove([1]);
    store.getState().makeMove({ payload });
  }
  store.getState().goToStart();
  const atoms = render(store.getState());
  const arrows = () =>
    boardConfig.drawable!.autoShapes!.filter((shape) => shape.brush === "variation");
  expect(arrows()).toHaveLength(3);

  act(() => {
    atoms.set(enableBoardScrollAtom, true);
    const { documentId, root: moves } = tree.getState();
    atoms.set(notationFocusFamily("chooser-test"), {
      documentId,
      tokens: focusTokens(moves, [1]),
    });
  });
  expect(arrows()).toEqual([]);

  // Read shows its own line and every arrow, unless its notation shows the focus there too.
  act(() => void tree.getState().setEditMode("read"));
  expect(arrows()).toHaveLength(3);
  act(() => atoms.set(focusShownInReadFamily("chooser-test"), true));
  expect(arrows()).toEqual([]);
  act(() => void tree.getState().setEditMode("edit"));

  act(() => {
    host
      .querySelector("[data-chessground]")!
      .dispatchEvent(new WheelEvent("wheel", { deltaY: 100, bubbles: true }));
  });
  expect(tree.getState().position).toEqual([1]);
  // From the focus on, the alternatives are visible and have their arrows.
  expect(arrows()).toHaveLength(2);
});
