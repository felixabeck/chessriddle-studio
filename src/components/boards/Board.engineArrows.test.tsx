import type { Config } from "@lichess-org/chessground/config";
import { MantineProvider } from "@mantine/core";
import { parseUci } from "chessops";
import { INITIAL_FEN } from "chessops/fen";
import { Provider as JotaiProvider, createStore } from "jotai";
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { BestMoves } from "@/bindings";
import { TreeStateProvider } from "@/components/common/TreeStateContext";
import { engineLineContext } from "@/components/panels/analysis/analysisLineContext";
import { AnalysisLineMemory } from "@/utils/analysisLineMemory";
import { analysisSearch } from "@/utils/analysisSearch";
import { tauri } from "@/platform/tauri";
import {
  disposeTabAtoms,
  engineMovesFamily,
  enginesAtom,
  evalOpenFamily,
  showArrowsAtom,
  showConsecutiveArrowsAtom,
  showVariationArrowsAtom,
  tabEngineSettingsFamily,
  threatFamily,
} from "@/state/atoms";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import { WorkspaceTabScope } from "@/state/tabScope";
import { installMatchMediaStub } from "@/tests/matchMedia";
import Board from "./Board";

// Keep the real Board, Chessground wrapper, and engine atoms.
const nativeBoard = vi.hoisted(() => ({
  set: vi.fn((_config: Config) => {}),
  destroy: vi.fn(),
  state: { dom: { bounds: { clear: vi.fn() } } },
}));
vi.mock("@lichess-org/chessground", () => ({ Chessground: vi.fn(() => nativeBoard) }));
// Keybind initialization reads the desktop platform before a test can install spies.
vi.mock("@/platform/native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/native")>()),
  platform: () => "linux",
}));
// Observe actual PV parsing without introducing a production test hook.
vi.mock("chessops", async (importOriginal) => {
  const actual = await importOriginal<typeof import("chessops")>();
  return { ...actual, parseUci: vi.fn(actual.parseUci) };
});

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const tab = "board-engine-arrows";
const engine = {
  type: "local" as const,
  id: "board-engine",
  name: "Stockfish",
  version: "17",
  filename: "stockfish",
  handle: { id: { id: "board-engine-handle" }, kind: "engine" as const },
  loaded: true,
};

function lines(uci: string, depth = 20): BestMoves[] {
  return [
    {
      depth,
      multipv: 1,
      score: { value: { type: "cp", value: 10 }, wdl: null },
      nodes: BigInt(depth),
      nps: 1n,
      uciMoves: [uci, "e7e5"],
      sanMoves: [],
    },
  ];
}

let host: HTMLDivElement;
let root: Root;
let tree: TreeStore;
let atoms: ReturnType<typeof createStore>;

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  // enginesAtom persists through this native boundary even in jsdom.
  vi.spyOn(tauri, "reconcileEngineAttachments").mockResolvedValue(null);
  installMatchMediaStub();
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
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  tree = createTreeStore();
  atoms = createStore();
});

afterEach(async () => {
  await act(async () => root.unmount());
  disposeTabAtoms(tab);
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

async function publish(payload: BestMoves[]) {
  const memory = new AnalysisLineMemory(
    new Map([[analysisSearch(INITIAL_FEN, [], false).key!, payload]]),
  );
  // As the listener records it: lines belong to the settings they were computed under.
  memory.context = engineLineContext(
    atoms.get(tabEngineSettingsFamily({ tab, engineId: engine.id })),
    engine,
  );
  await act(async () => {
    atoms.set(engineMovesFamily({ tab, engine: engine.id }), memory);
    tree.getState().setEngineScore({ ...payload[0].score, value: { ...payload[0].score.value } });
  });
}

async function mountBoard() {
  expect((await atoms.set(enginesAtom, [engine])).saved).toBe(true);
  atoms.set(showArrowsAtom, true);
  atoms.set(evalOpenFamily(tab), true);
  atoms.set(showConsecutiveArrowsAtom, false);
  atoms.set(showVariationArrowsAtom, false);
  const settings = tabEngineSettingsFamily({ tab, engineId: engine.id });
  atoms.set(settings, { ...atoms.get(settings), enabled: true });
  await act(async () =>
    root.render(
      <JotaiProvider store={atoms}>
        <MantineProvider>
          <WorkspaceTabScope tabId={tab}>
            <TreeStateProvider store={tree}>
              <Board editingMode={false} boardRef={createRef()} />
            </TreeStateProvider>
          </WorkspaceTabScope>
        </MantineProvider>
      </JotaiProvider>,
    ),
  );
  await publish(lines("e2e4"));
  expect(nativeBoard.set).toHaveBeenLastCalledWith(
    expect.objectContaining({
      drawable: expect.objectContaining({
        autoShapes: [expect.objectContaining({ orig: "e2", dest: "e4", brush: "blue" })],
      }),
    }),
  );
  expect(parseUci).toHaveBeenCalledWith("e2e4");
  nativeBoard.set.mockClear();
  vi.mocked(parseUci).mockClear();
}

test("a deeper identical engine payload and fresh equal score skip config and PV replay", async () => {
  await mountBoard();
  const before = tree.getState();
  await publish(lines("e2e4", 25));
  const after = tree.getState();
  expect(after.root).toBe(before.root);
  expect(after.engineScores![INITIAL_FEN]).not.toBe(before.engineScores![INITIAL_FEN]);
  expect(after.engineScores).toEqual(before.engineScores);
  expect(nativeBoard.set).not.toHaveBeenCalled();
  expect(parseUci).not.toHaveBeenCalled();
});

test("a changed engine PV sets its new arrow once and a later equal score skips replay", async () => {
  await mountBoard();
  await publish(lines("d2d4", 25));
  expect(nativeBoard.set).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      drawable: expect.objectContaining({
        autoShapes: [expect.objectContaining({ orig: "d2", dest: "d4", brush: "blue" })],
      }),
    }),
  );
  expect(vi.mocked(parseUci).mock.calls.map(([uci]) => uci)).toEqual(["d2d4", "e7e5"]);
  vi.mocked(parseUci).mockClear();
  await act(async () => {
    tree.getState().setEngineScore({ value: { type: "cp", value: 10 }, wdl: null });
  });
  expect(nativeBoard.set).toHaveBeenCalledOnce();
  expect(parseUci).not.toHaveBeenCalled();
});

test("the eval bar keeps the last score while the engine computes the next move", async () => {
  await mountBoard();
  expect(host.textContent).toContain("0.1");
  await act(async () => {
    tree.getState().makeMove({ payload: parseUci("e2e4")! });
  });
  expect(Object.keys(tree.getState().engineScores!)).toEqual([INITIAL_FEN]);
  // Without the hold the bar renders no score section here until the engine answers.
  expect(host.textContent).toContain("0.1");
  await act(async () => {
    tree.getState().setEngineScore({ value: { type: "cp", value: -40 }, wdl: null });
  });
  expect(host.textContent).toContain("0.4");
  expect(host.textContent).not.toContain("0.1");
});

test("the eval bar shows the live engine score ahead of the node's saved score", async () => {
  await mountBoard();
  await act(async () => {
    tree.setState((state) => ({
      root: { ...state.root, score: { value: { type: "cp", value: -300 }, wdl: null } },
    }));
  });
  // mountBoard published a live cp 10 for this node; it stays the shown score.
  expect(host.textContent).toContain("0.1");
  expect(host.textContent).not.toContain("3.0");
  const deeper = lines("e2e4", 25);
  deeper[0].score = { value: { type: "cp", value: 250 }, wdl: null };
  await publish(deeper);
  expect(host.textContent).toContain("2.5");
  expect(host.textContent).not.toContain("3.0");
  expect(tree.getState().root.score).toEqual({ value: { type: "cp", value: -300 }, wdl: null });
  expect(tree.getState().dirty).toBe(false);
});

test("the eval bar's tooltip names the engine its live score comes from", async () => {
  await mountBoard();
  const label = [...host.querySelectorAll("p")].find((text) => text.textContent === "0.1")!;
  // The score label sits in its bar section, which sits in the bar the tooltip is bound to.
  const bar = label.parentElement!.parentElement!;
  await act(async () => {
    bar.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    bar.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
  });
  await vi.waitFor(() =>
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("+0.10 · Stockfish"),
  );
});

test("a line that castles by king takes rook draws the king's arrow, beside a variation only once", async () => {
  const fen = "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1";
  await mountBoard();
  await act(async () => tree.getState().setFen(fen));
  const memory = new AnalysisLineMemory(
    new Map([[analysisSearch(fen, [], false).key!, lines("e1h1")]]),
  );
  memory.context = engineLineContext(
    atoms.get(tabEngineSettingsFamily({ tab, engineId: engine.id })),
    engine,
  );
  await act(async () => atoms.set(engineMovesFamily({ tab, engine: engine.id }), memory));
  const squares = () =>
    nativeBoard.set.mock.lastCall![0].drawable!.autoShapes!.map(({ orig, dest }) => [orig, dest]);
  expect(squares()).toEqual([["e1", "g1"]]);

  await act(async () => {
    for (const san of ["O-O", "Ra2"]) {
      tree.getState().makeMove({ payload: san });
      tree.getState().goToStart();
    }
    atoms.set(showVariationArrowsAtom, true);
  });
  expect(squares()).toEqual([
    ["e1", "g1"],
    ["a1", "a2"],
  ]);
});

test.each(["e8g8", "e8h8"])(
  "a threatened castling move %s is drawn on the other side's rank",
  async (uci) => {
    const fen = "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1";
    await mountBoard();
    await act(async () => {
      tree.getState().setFen(fen);
      atoms.set(threatFamily(tab), true);
    });
    const memory = new AnalysisLineMemory(
      new Map([[analysisSearch(fen, [], true).key!, lines(uci)]]),
    );
    memory.context = engineLineContext(
      atoms.get(tabEngineSettingsFamily({ tab, engineId: engine.id })),
      engine,
    );
    await act(async () => atoms.set(engineMovesFamily({ tab, engine: engine.id }), memory));
    expect(nativeBoard.set.mock.lastCall![0].drawable!.autoShapes).toEqual([
      expect.objectContaining({ orig: "e8", dest: "g8" }),
    ]);
  },
);
