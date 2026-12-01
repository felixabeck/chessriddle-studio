import { Provider, createStore } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import { WorkspaceTabScope } from "@/state/tabScope";
import type { TreeNode } from "@/utils/treeReducer";
import { useNotationFocus, type NotationFocusControl } from "./useNotationFocus";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;
let store: TreeStore;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  store = createTreeStore();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test("the focus resolves against the tree it is given, else against the store's tree", async () => {
  // 1. d4 d5 (1. e4 c5): the focus is on the side line 1. e4 c5.
  store.getState().makeMoves({ payload: ["d4", "d5"] });
  store.getState().goToStart();
  store.getState().makeMoves({ payload: ["e4", "c5"] });
  const before = store.getState().root;
  let live!: NotationFocusControl;
  let settled!: NotationFocusControl;
  function Probe({ resolveIn }: { resolveIn: TreeNode }) {
    live = useNotationFocus();
    settled = useNotationFocus(resolveIn);
    return null;
  }
  const atoms = createStore();
  const render = (resolveIn: TreeNode) =>
    act(async () =>
      root.render(
        <Provider store={atoms}>
          <TreeStateContext.Provider value={store}>
            <WorkspaceTabScope tabId="focus-tab">
              <Probe resolveIn={resolveIn} />
            </WorkspaceTabScope>
          </TreeStateContext.Provider>
        </Provider>,
      ),
    );
  await render(before);
  await act(async () => live.setFocusPath([1, 0]));
  expect(live.path).toEqual([1, 0]);
  expect(settled.path).toEqual([1, 0]);

  // Deleting 1. d4 makes 1. e4 c5 the path [0, 0] in the store's tree only.
  await act(async () => store.getState().deleteMove([0]));
  await render(before);
  expect(live.path).toEqual([0, 0]);
  expect(settled.path).toEqual([1, 0]);
});
