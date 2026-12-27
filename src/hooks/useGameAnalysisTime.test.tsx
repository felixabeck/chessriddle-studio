import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({ record: vi.fn(), input: vi.fn(), end: vi.fn() }));
vi.mock("@/state/gameAnalysisTime", () => ({ recordGameAnalysis: mocks.record }));

import { TreeStateContext } from "@/components/common/TreeStateContext";
import { sessionsAtom } from "@/state/atoms";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import { useGameAnalysisTime } from "./useGameAnalysisTime";

function Probe() {
  useGameAnalysisTime();
  return null;
}

let root: Root;
let tree: TreeStore;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.record.mockReturnValue({ input: mocks.input, end: mocks.end });
  root = createRoot(document.createElement("div"));
  tree = createTreeStore();
});
afterEach(async () => act(async () => root.unmount()));

async function open(headers: { white: string; black: string; result: string }) {
  const store = createStore();
  store.set(sessionsAtom, [
    { lichess: { username: "Ann", account: {} as never, handle: "h" }, updatedAt: 1 },
  ]);
  tree.getState().setHeaders({ ...tree.getState().headers, ...headers } as never);
  await act(async () =>
    root.render(
      <Provider store={store}>
        <TreeStateContext.Provider value={tree}>
          <Probe />
        </TreeStateContext.Provider>
      </Provider>,
    ),
  );
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
}

test("records a finished own game by its input and ends with the board", async () => {
  await open({ white: "Rival", black: "Ann", result: "0-1" });
  expect(mocks.record).toHaveBeenCalledExactlyOnceWith({
    gameKey: expect.stringMatching(/\S/),
    white: "Rival",
    black: "Ann",
  });
  window.dispatchEvent(new Event("pointerdown"));
  window.dispatchEvent(new Event("keydown"));
  expect(mocks.input).toHaveBeenCalledTimes(2);

  // A move played on the board is no other game.
  await act(async () => tree.getState().makeMove({ payload: "e4" }));
  expect(mocks.input).toHaveBeenCalledTimes(3);
  expect(mocks.record).toHaveBeenCalledOnce();

  await act(async () => root.render(null));
  expect(mocks.end).toHaveBeenCalledOnce();
  window.dispatchEvent(new Event("keydown"));
  expect(mocks.input).toHaveBeenCalledTimes(3);
});

test("another game in the same tab ends the time of the one before", async () => {
  await open({ white: "Rival", black: "Ann", result: "0-1" });
  const next = createTreeStore().getState();
  await act(async () =>
    tree.getState().setState({
      root: next.root,
      headers: { ...next.headers, white: "Ann", black: "Other", result: "1-0" },
    } as never),
  );
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(mocks.end).toHaveBeenCalledOnce();
  expect(mocks.record).toHaveBeenLastCalledWith(
    expect.objectContaining({ white: "Ann", black: "Other" }),
  );
});

test.each([
  ["an unfinished game", { white: "Ann", black: "Rival", result: "*" }],
  ["someone else's game", { white: "Carlsen", black: "Rival", result: "1-0" }],
])("records nothing for %s", async (_name, headers) => {
  await open(headers);
  expect(mocks.record).not.toHaveBeenCalled();
});
