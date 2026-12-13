import { Provider, createStore } from "jotai";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import type { FileMetadata } from "@/components/files/file";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { tabsAtom } from "@/state/atoms";
import { createTreeStore } from "@/state/store/tree";
import { WorkspaceTabScope } from "@/state/tabScope";
import type { Tab } from "@/utils/tabs";
import { defaultTree } from "@/utils/treeReducer";
import { useBoardOrientation, useToggleOrientation } from "./useToggleOrientation";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const file: FileMetadata = {
  type: "file",
  handle: { id: { id: "flip" }, kind: "fileWorkspace" },
  name: "Flip.pgn",
  numGames: 2,
  metadata: { type: "repertoire", tags: [] },
  lastModified: 1,
};

/** Turns the board of a tab with `gameOrigin` once and returns its tree store. */
async function flip(gameOrigin: Tab["gameOrigin"]) {
  const store = createTreeStore(undefined, defaultTree());
  const workspace = createStore();
  workspace.set(tabsAtom, [{ value: "tab", name: "Tab", type: "analysis", gameOrigin }]);
  let toggle: () => void = () => undefined;
  let shown = "";
  function Probe() {
    toggle = useToggleOrientation();
    shown = useBoardOrientation("white");
    return null;
  }
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <Provider store={workspace}>
        <TreeStateContext.Provider value={store}>
          <WorkspaceTabScope tabId="tab">
            <Probe />
          </WorkspaceTabScope>
        </TreeStateContext.Provider>
      </Provider>,
    ),
  );
  await act(async () => toggle());
  const board = shown;
  await act(async () => root.unmount());
  return { store, board };
}

test("turning a repertoire tree tab's board changes the view and leaves nothing to save (f-20261212-08)", async () => {
  const { store, board } = await flip({ kind: "repertoireTree", file });
  // The board shows Black at the bottom; the tree keeps the repertoire's colour.
  expect(board).toBe("black");
  expect(store.getState().headers.orientation).toBeUndefined();
  expect(store.getState().dirty).toBe(false);
});

test("turning a game's board changes its colour, which is saved with it", async () => {
  const { store, board } = await flip({ kind: "file", file, gameNumber: 0 });
  expect(store.getState().headers.orientation).toBe("black");
  expect(store.getState().dirty).toBe(true);
  // The board follows the game's colour (the caller passes it), never turned on its own.
  expect(board).toBe("white");
});
