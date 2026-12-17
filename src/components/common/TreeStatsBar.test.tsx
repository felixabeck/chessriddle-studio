import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useStore } from "zustand";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { showVariationsFamily } from "@/state/atoms";
import { deferTreeView, releaseTreeView } from "@/state/deferredTreeView";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import { WorkspaceTabScope } from "@/state/tabScope";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { getTreeStats } from "@/utils/repertoire";
import { TreeStatsBar } from "./TreeStatsBar";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count?: number }) =>
      options?.count === undefined ? key : `${key}:${options.count}`,
  }),
}));
// The tab is a repertoire unless a test says otherwise: only there are open variations counted.
const tab = vi.hoisted(() => ({ repertoire: true }));
vi.mock("@/utils/tabs", async (original) => ({
  ...(await original<typeof import("@/utils/tabs")>()),
  isRepertoireTab: () => tab.repertoire,
}));
vi.mock("@/utils/repertoire", async (original) => {
  const actual = await original<typeof import("@/utils/repertoire")>();
  return { ...actual, getTreeStats: vi.fn(actual.getTreeStats) };
});
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const TAB = "tree-stats-test";

let host: HTMLDivElement;
let root: Root;
let store: TreeStore;
let atoms: ReturnType<typeof createStore>;

beforeEach(() => {
  tab.repertoire = true;
  installMatchMediaStub();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  store = createTreeStore();
  atoms = createStore();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const labels = () => Array.from(host.querySelectorAll("p"), (p) => p.textContent);

const render = () =>
  act(async () =>
    root.render(
      <Provider store={atoms}>
        <MantineProvider>
          <WorkspaceTabScope tabId={TAB}>
            <TreeStatsBar store={store} />
          </WorkspaceTabScope>
        </MantineProvider>
      </Provider>,
    ),
  );

test("shows the tree's counts under the shared keys and follows store updates", async () => {
  store.getState().makeMoves({ payload: ["e4", "e5"] });
  await render();
  expect(labels()).toEqual([
    "Board.Practice.Build.Lines: 1",
    "TreeStats.LongestLine: 2",
    "TreeStats.TotalMoves: 2",
    "TreeStats.OpenVariations: 0",
  ]);
  expect(host.querySelector("button")).toBeNull();

  await act(async () => {
    store.getState().goToStart();
    store.getState().makeMove({ payload: "d4" });
  });
  // 1.d4 beside 1.e4 e5 is a side line one move long: its count is a control, not a label.
  expect(labels()).toEqual([
    "Board.Practice.Build.Lines: 2",
    "TreeStats.LongestLine: 2",
    "TreeStats.TotalMoves: 3",
  ]);
  expect(host.querySelector("button")?.textContent).toBe("TreeStats.OpenVariations: 1");
});

test("the open-variation count jumps to the next one and turns hidden variations on", async () => {
  // 1.e4 (1.d4) (1.c4) e5, cursor on 1...e5, variations hidden.
  store.getState().makeMoves({ payload: ["e4", "e5"] });
  for (const move of ["d4", "c4"]) {
    store.getState().goToStart();
    store.getState().makeMove({ payload: move });
  }
  store.getState().goToMove([0, 0]);
  const showVariations = showVariationsFamily(TAB);
  atoms.set(showVariations, false);
  await render();
  const button = host.querySelector("button")!;
  expect(button.textContent).toBe("TreeStats.OpenVariations: 2");
  expect(button.dataset.tooltip).toBe("TreeStats.NextOpenVariation");
  expect(button.getAttribute("aria-description")).toBe("TreeStats.NextOpenVariation");
  // The count is written in the mark's own colour, not the dimmed colour of its neighbours.
  expect(button.style.color).toBe("var(--cf-open-variation)");

  await act(async () => button.click());
  expect(store.getState().position).toEqual([1]);
  expect(atoms.get(showVariations)).toBe(true);

  await act(async () => host.querySelector("button")!.click());
  expect(store.getState().position).toEqual([2]);

  // The second move closes one of them; the last one closed turns the entry back into a label.
  await act(async () => store.getState().makeMove({ payload: "c5" }));
  expect(host.querySelector("button")?.textContent).toBe("TreeStats.OpenVariations: 1");
  await act(async () => {
    store.getState().goToMove([1]);
    store.getState().makeMove({ payload: "d5" });
  });
  expect(host.querySelector("button")).toBeNull();
  expect(labels()).toContain("TreeStats.OpenVariations: 0");
});

test("a side line that transposes into a line that goes on is neither counted nor jumped to", async () => {
  // 1.e4 e5 2.Nf3 Nc6 3.Bb5, 1.Nf3 Nc6 2.e4 d5 (2...e5) and 1.d4: 2...e5 reaches the position
  // after 2...Nc6 of the main line, which goes on; 1.d4 is the only open variation.
  store.getState().makeMoves({ payload: ["e4", "e5", "Nf3", "Nc6", "Bb5"] });
  store.getState().goToStart();
  store.getState().makeMoves({ payload: ["Nf3", "Nc6", "e4", "d5"] });
  store.getState().goToMove([1, 0, 0]);
  store.getState().makeMove({ payload: "e5" });
  store.getState().goToStart();
  store.getState().makeMove({ payload: "d4" });
  store.getState().goToStart();
  await render();

  const button = host.querySelector("button")!;
  expect(button.textContent).toBe("TreeStats.OpenVariations: 1");
  await act(async () => button.click());
  expect(store.getState().position).toEqual([2]);
  await act(async () => host.querySelector("button")!.click());
  expect(store.getState().position).toEqual([2]);

  // Without the continuation in the other move order, 2...e5 is open again.
  await act(async () => store.getState().deleteMove([0, 0, 0, 0, 0]));
  expect(host.querySelector("button")?.textContent).toBe("TreeStats.OpenVariations: 2");
});

test("a jump the practice drill refuses leaves the cursor and the hidden variations alone", async () => {
  store.getState().makeMoves({ payload: ["e4", "e5"] });
  store.getState().goToStart();
  store.getState().makeMove({ payload: "d4" });
  store.getState().goToMove([0]);
  store.getState().setPracticePath([0, 0]);
  const showVariations = showVariationsFamily(TAB);
  atoms.set(showVariations, false);
  await render();

  await act(async () => host.querySelector("button")!.click());

  expect(store.getState().position).toEqual([0]);
  expect(atoms.get(showVariations)).toBe(false);
});

test("a game's stats carry no open-variation count: its one-move side lines are finished remarks", async () => {
  tab.repertoire = false;
  store.getState().makeMoves({ payload: ["e4", "e5"] });
  store.getState().goToStart();
  store.getState().makeMove({ payload: "d4" });
  await render();
  expect(labels()).toEqual([
    "TreeStats.Variations: 2",
    "TreeStats.MaxDepth: 2",
    "TreeStats.TotalMoves: 3",
  ]);
  expect(host.querySelector("button")).toBeNull();
});

// Several own replies are normal and all count in practice (2026-12-02), so a repertoire's bar
// shows the same counts as any tree: no several-replies or not-accepted entries.
test("a repertoire with several own replies shows only the tree's counts", async () => {
  store.getState().makeMoves({ payload: ["e4", "e5", "Nf3"] });
  store.getState().goToMove([0, 0]);
  store.getState().makeMove({ payload: "Bc4" });
  store.getState().setHeaders({ ...store.getState().headers, orientation: "white", start: [] });
  await render();
  expect(labels()).toEqual([
    "Board.Practice.Build.Lines: 2",
    "TreeStats.LongestLine: 3",
    "TreeStats.TotalMoves: 4",
  ]);
  expect([...host.querySelectorAll("button")].map((button) => button.textContent)).toEqual([
    "TreeStats.OpenVariations: 1",
  ]);
});

test("a deferred file install shows zero counts until release shows the installed tree", async () => {
  deferTreeView(store);
  vi.mocked(getTreeStats).mockClear();
  await render();
  await act(async () => store.getState().makeMoves({ payload: ["e4"] }));
  // The install path defers the view precisely so this render skips the tree walk.
  expect(getTreeStats).not.toHaveBeenCalled();
  expect(labels()).toEqual([
    "Board.Practice.Build.Lines: 0",
    "TreeStats.LongestLine: 0",
    "TreeStats.TotalMoves: 0",
    "TreeStats.OpenVariations: 0",
  ]);

  await act(async () => releaseTreeView(store));
  expect(labels()).toEqual([
    "Board.Practice.Build.Lines: 1",
    "TreeStats.LongestLine: 1",
    "TreeStats.TotalMoves: 1",
    "TreeStats.OpenVariations: 0",
  ]);
});

test("the counts of the tree before an edit are marked busy until the edited tree's counts show", async () => {
  store.getState().makeMoves({ payload: ["e4"] });
  const commits: { busy: boolean; total: string | null | undefined }[] = [];
  function Probe() {
    const tree = useStore(store, (state) => state.root);
    useLayoutEffect(() => {
      commits.push({
        busy: host.querySelector('[aria-busy="true"]') !== null,
        total: labels().find((label) => label?.startsWith("TreeStats.TotalMoves")),
      });
    }, [tree]);
    return null;
  }
  await act(async () =>
    root.render(
      <Provider store={atoms}>
        <MantineProvider>
          <WorkspaceTabScope tabId={TAB}>
            <TreeStatsBar store={store} />
            <Probe />
          </WorkspaceTabScope>
        </MantineProvider>
      </Provider>,
    ),
  );
  await act(async () => store.getState().makeMove({ payload: "e5" }));
  // The edit's own commit still shows the count before it, marked busy; the settled render then
  // shows the edited tree's count without the mark.
  expect(commits.at(-1)).toEqual({ busy: true, total: "TreeStats.TotalMoves: 1" });
  expect(host.querySelector('[aria-busy="true"]')).toBeNull();
  expect(labels()).toContain("TreeStats.TotalMoves: 2");
});
