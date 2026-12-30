import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  notationFocusFamily,
  opponentPreparationAtom,
  tabPreparationViewFamily,
  type StoredOpponentPreparation,
} from "@/state/atoms";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import { WorkspaceTabScope } from "@/state/tabScope";
import { press } from "@/tests/keyboard";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { buildPreparationGraph } from "@/utils/preparationGraph";
import { getBoardState, getNodeAtPath } from "@/utils/treeReducer";
import GameNotation from "./GameNotation";
import MoveControls from "./MoveControls";
import { focusTokens } from "./notationRows";
import { TreeStateProvider } from "./TreeStateContext";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ i18n: { language: "en-US" }, t: (key: string) => key }),
}));
vi.mock("@/utils/sound", () => ({ playSound: vi.fn() }));
vi.mock("@/platform/native", () => ({
  platform: () => "linux",
  warn: async () => undefined,
  error: async () => undefined,
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();

const TAB = "focus-in-read";
// 1. e4 e5 (1... c5 2. Nf3 d6 (2... e6 3. d4)): the part shown starts at 2... e6, a side line of a
// side line, so Read's own next move, here the first one, leads away from it.
const FOCUS = [0, 1, 0, 1];

let host: HTMLDivElement;
let root: Root;
let store: TreeStore;
let atoms: ReturnType<typeof createStore>;

function preparation(played: string[]): StoredOpponentPreparation {
  return {
    id: "prep",
    identityKey: "identity",
    inputs: { repertoireSignature: null, databases: null },
    cardDatabaseKey: "database",
    playerId: 1,
    opponentName: "Karpov",
    opponentColor: "white",
    period: 3,
    source: "otb",
    minGames: 1,
    scope: "all",
    requestedPeriod: 3,
    minutes: 30,
    choices: {},
    ticks: { groups: {}, lines: {} },
    reference: { status: "none" },
    stats: { otb: new Map(), online: null },
    games: { otb: [], online: null },
    views: {
      otb: {
        lines: [],
        gaps: [],
        total: 10,
        playedPositions: new Set(played),
        graph: { ...buildPreparationGraph([], "white"), removedMoves: new Set() },
        reach: new Map(),
        groups: [],
        oldGroups: new Set(),
        transposed: new Map(),
      },
      online: null,
      both: null,
    },
    files: [],
    partial: false,
    onlineFailed: false,
  };
}

/** Prepares against an opponent whose games reach 1. e4, a move of this repertoire, or do not. */
function prepare({ covers = true } = {}) {
  const { root: tree } = store.getState();
  const played = covers ? [getBoardState(getNodeAtPath(tree, [0]).fen)] : [];
  atoms.set(opponentPreparationAtom, preparation(played));
  atoms.set(tabPreparationViewFamily(TAB), {
    preparationId: "prep",
    landing: null,
    showAllLines: false,
  });
}

function focusPart() {
  const { documentId, root: tree } = store.getState();
  atoms.set(notationFocusFamily(TAB), { documentId, tokens: focusTokens(tree, FOCUS) });
}

function render(notation = true) {
  act(() =>
    root.render(
      <Provider store={atoms}>
        <MantineProvider env="test">
          <TreeStateProvider store={store}>
            <WorkspaceTabScope tabId={TAB}>
              {notation && <GameNotation topBar repertoireView />}
              <MoveControls />
            </WorkspaceTabScope>
          </TreeStateProvider>
        </MantineProvider>
      </Provider>,
    ),
  );
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  atoms = createStore();
  store = createTreeStore();
  const { makeMoves, goToMove, setHeaders, goToStart, setEditMode } = store.getState();
  makeMoves({ payload: ["e4", "e5"] });
  goToMove([0]);
  makeMoves({ payload: ["c5", "Nf3", "d6"] });
  goToMove([0, 1, 0]);
  makeMoves({ payload: ["e6", "d4"] });
  setHeaders({ ...store.getState().headers, orientation: "black" });
  goToStart();
  setEditMode("read");
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  notationFocusFamily.remove(TAB);
  tabPreparationViewFamily.remove(TAB);
});

test("in Read under an opponent preparation the right arrow stays on the line of the part shown", () => {
  expect(getNodeAtPath(store.getState().root, FOCUS).san).toBe("e6");
  expect(store.getState().editMode).toBe("read");
  prepare();
  focusPart();
  render();
  expect(host.querySelector("[data-notation-preparation-header]")).not.toBeNull();

  for (let depth = 1; depth <= FOCUS.length; depth += 1) {
    press("ArrowRight");
    expect(store.getState().position).toEqual(FOCUS.slice(0, depth));
  }
  // The part was never left, so the notation did not widen it.
  expect(atoms.get(notationFocusFamily(TAB))?.tokens).toHaveLength(FOCUS.length);
  press("ArrowRight");
  expect(store.getState().position).toEqual([...FOCUS, 0]);
});

test("in Read under an opponent preparation the keys that jump forward end in the part shown", () => {
  prepare();
  focusPart();
  render();
  press("ArrowDown", { shiftKey: true });
  expect(store.getState().position).toEqual([...FOCUS, 0]);

  act(() => store.getState().goToStart());
  press("ArrowDown");
  expect(store.getState().position).toEqual([...FOCUS, 0]);

  act(() => store.getState().goToStart());
  press("ArrowRight", { shiftKey: true });
  expect(store.getState().position).toEqual([...FOCUS, 0]);
});

test("a move tried beside the repertoire keeps its own steps on the way to the part shown", () => {
  prepare();
  focusPart();
  render();
  press("ArrowRight");
  act(() => store.getState().makeMove({ payload: "a6" }));
  expect(store.getState().currentNode().san).toBe("a6");
  press("ArrowLeft");
  expect(store.getState().currentNode().san).toBe("e4");
  press("ArrowRight");
  expect(store.getState().currentNode().san).toBe("a6");
  // At the line's end there is nothing further, and the cursor stays.
  press("ArrowRight");
  expect(store.getState().currentNode().san).toBe("a6");
  // Go to end leaves the tried moves, as in all of Read, for the end of what is shown.
  press("ArrowDown", { shiftKey: true });
  expect(store.getState().readLine).toBeNull();
  expect(store.getState().position).toEqual([...FOCUS, 0]);
});

test("a preparation that does not cover the chapter leaves Read on its own line", () => {
  prepare({ covers: false });
  focusPart();
  render();
  expect(host.querySelector("[data-notation-preparation-header]")).toBeNull();
  press("ArrowRight");
  press("ArrowRight");
  expect(store.getState().position).toEqual([0, 0]);
});

test("Read follows its own line again once the preparation ends or the notation is gone", () => {
  prepare();
  focusPart();
  render();
  act(() => atoms.set(opponentPreparationAtom, null));
  act(() => store.getState().goToMove([0]));
  press("ArrowRight");
  expect(store.getState().position).toEqual([0, 0]);

  act(() => {
    prepare();
    focusPart();
    store.getState().goToMove([0]);
  });
  render(false);
  press("ArrowRight");
  expect(store.getState().position).toEqual([0, 0]);
});
