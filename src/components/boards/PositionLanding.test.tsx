import { getDefaultStore } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { focusLandingFamily, notationFocusFamily } from "@/state/atoms";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import { WorkspaceTabScope } from "@/state/tabScope";
import { createNode, defaultTree, getBoardState } from "@/utils/treeReducer";
import { TreeStateContext } from "../common/TreeStateContext";
import { FocusLandingConsumer } from "./PositionLanding";

const notify = vi.hoisted(() => vi.fn());
vi.mock("@mantine/notifications", () => ({ notifications: { show: notify } }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const TAB = "landing-tab";
let host: HTMLDivElement;
let root: Root;
let store: TreeStore;

function tree() {
  const state = defaultTree();
  const e4 = createNode({
    fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
    move: { from: 12, to: 28 },
    san: "e4",
    halfMoves: 1,
  });
  const e5 = createNode({
    fen: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
    move: { from: 52, to: 36 },
    san: "e5",
    halfMoves: 2,
  });
  e4.children = [e5];
  state.root.children = [e4];
  return state;
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  store = createTreeStore(undefined, tree());
  notify.mockClear();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  focusLandingFamily.remove(TAB);
  notationFocusFamily.remove(TAB);
});

async function mount() {
  await act(async () =>
    root.render(
      <TreeStateContext.Provider value={store}>
        <WorkspaceTabScope tabId={TAB}>
          <FocusLandingConsumer />
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    ),
  );
}

test("a landing requested before the board mounts moves the cursor, then focuses there", async () => {
  const jotai = getDefaultStore();
  const e5 = store.getState().root.children[0].children[0];
  jotai.set(focusLandingFamily(TAB), { path: [0, 0], boardState: getBoardState(e5.fen) });
  expect(store.getState().position).toEqual([]);
  // The cursor is already on the position when the focus is set.
  const cursorWhenFocused: number[][] = [];
  const unsubscribe = jotai.sub(notationFocusFamily(TAB), () =>
    cursorWhenFocused.push([...store.getState().position]),
  );

  await mount();
  unsubscribe();
  expect(cursorWhenFocused).toEqual([[0, 0]]);

  expect(store.getState().position).toEqual([0, 0]);
  expect(jotai.get(notationFocusFamily(TAB))).toEqual({
    documentId: store.getState().documentId,
    tokens: ["e4", "e5"],
  });
  expect(jotai.get(focusLandingFamily(TAB))).toBeNull();
  expect(notify).not.toHaveBeenCalled();
});

test("a landing whose position left the tree notifies and changes neither cursor nor focus", async () => {
  const jotai = getDefaultStore();
  jotai.set(focusLandingFamily(TAB), {
    path: [0, 0],
    boardState: "8/8/8/8/8/8/8/K6k w - -",
  });

  await mount();

  expect(store.getState().position).toEqual([]);
  expect(jotai.get(notationFocusFamily(TAB))).toBeNull();
  expect(jotai.get(focusLandingFamily(TAB))).toBeNull();
  expect(notify).toHaveBeenCalledOnce();
});
