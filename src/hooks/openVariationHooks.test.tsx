import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { FilePositionIndex } from "@/state/filePositionIndex";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import { WorkspaceTabScope } from "@/state/tabScope";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { getTreeStats } from "@/utils/repertoire";
import { getBoardState, getNodeAtPath } from "@/utils/treeReducer";
import { TreeStatsBar } from "@/components/common/TreeStatsBar";

// The tab is chapter 0 of a file whose index is published later, as the real registry does once
// its background build settles.
const fileIndex = vi.hoisted(() => ({
  value: null as FilePositionIndex | null,
  listeners: new Set<() => void>(),
  publish(next: FilePositionIndex | null) {
    this.value = next;
    for (const listener of this.listeners) listener();
  },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/components/boards/gameSwitchContext", () => ({
  useFileChapterSwitch: () => async () => {},
}));
vi.mock("@/state/tabScope", async (original) => ({
  ...(await original<typeof import("@/state/tabScope")>()),
  useOwnerTab: () => [{ value: "file-tab", type: "analysis" }, () => true],
}));
vi.mock("@/utils/tabs", async (original) => ({
  ...(await original<typeof import("@/utils/tabs")>()),
  getTabFile: () => ({ handle: "file-handle" }),
  getTabGameNumber: () => 0,
}));
vi.mock("@/state/fileFreshness", async (original) => ({
  ...(await original<typeof import("@/state/fileFreshness")>()),
  useFileFreshness: () => ({ verifiedRevision: "revision-1" }),
}));
vi.mock("@/utils/repertoire", async (original) => {
  const actual = await original<typeof import("@/utils/repertoire")>();
  return { ...actual, getTreeStats: vi.fn(actual.getTreeStats) };
});
vi.mock("@/state/filePositionIndex", async (original) => ({
  ...(await original<typeof import("@/state/filePositionIndex")>()),
  getFilePositionIndex: () => fileIndex.value,
  subscribeFilePositionIndex: (listener: () => void) => {
    fileIndex.listeners.add(listener);
    return () => fileIndex.listeners.delete(listener);
  },
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;
let store: TreeStore;
let atoms: ReturnType<typeof createStore>;

beforeEach(() => {
  installMatchMediaStub();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  store = createTreeStore();
  atoms = createStore();
  fileIndex.publish(null);
  // 1.e4 e5 (1...c5) and 1.d4: two side lines one move long.
  store.getState().makeMoves({ payload: ["e4", "e5"] });
  store.getState().goToMove([0]);
  store.getState().makeMove({ payload: "c5" });
  store.getState().goToStart();
  store.getState().makeMove({ payload: "d4" });
  store.getState().goToStart();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

/** An index whose chapter 1 reaches the position after 1.e4 c5 by 1.c4 c5 2.e4. */
function indexWithSicilian(hasContinuation: boolean): FilePositionIndex {
  const start = store.getState().root;
  const sicilian = getBoardState(getNodeAtPath(start, [0, 1]).fen);
  return {
    revision: "revision-1",
    chapters: new Map([[1, { name: "English", rootKey: getBoardState(start.fen) }]]),
    positions: new Map([
      [sicilian, [{ chapter: 1, path: [0, 0, 0], hasContinuation, moveOrder: "c4 c5 e4" }]],
    ]),
  };
}

const render = () =>
  act(async () =>
    root.render(
      <Provider store={atoms}>
        <MantineProvider>
          <WorkspaceTabScope tabId="file-tab">
            <TreeStatsBar store={store} />
          </WorkspaceTabScope>
        </MantineProvider>
      </Provider>,
    ),
  );

const control = () => host.querySelector("button");

test("a side line that goes on in another chapter stops counting once the file's index is in", async () => {
  await render();
  expect(control()?.textContent).toBe("TreeStats.OpenVariations: 2");

  await act(async () => fileIndex.publish(indexWithSicilian(true)));

  expect(control()?.textContent).toBe("TreeStats.OpenVariations: 1");
  // The jump takes the same rule: 1.d4 is next, and from there it wraps to itself.
  await act(async () => control()!.click());
  expect(store.getState().position).toEqual([1]);
  await act(async () => control()!.click());
  expect(store.getState().position).toEqual([1]);
});

test("a side line whose position also ends in the other chapter stays open", async () => {
  await render();
  await act(async () => fileIndex.publish(indexWithSicilian(false)));

  expect(control()?.textContent).toBe("TreeStats.OpenVariations: 2");
  await act(async () => control()!.click());
  await act(async () => control()!.click());
  expect(store.getState().position).toEqual([0, 1]);
});

test("a re-render with the same tree and index walks the tree no further", async () => {
  await render();
  await act(async () => fileIndex.publish(indexWithSicilian(true)));
  const walks = vi.mocked(getTreeStats).mock.calls.length;

  // The file lookup and the check keep their identity, so the count is not walked again.
  await render();
  await render();

  expect(vi.mocked(getTreeStats).mock.calls.length).toBe(walks);
  expect(control()?.textContent).toBe("TreeStats.OpenVariations: 1");
});
