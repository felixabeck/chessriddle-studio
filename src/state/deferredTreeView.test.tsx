import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import { useSettledTree, useTreeView } from "./deferredTreeView";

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

type Commit = { root: unknown; start: number[] | undefined; pending: boolean };

async function renderProbe() {
  const commits: Commit[] = [];
  function Probe() {
    const settled = useSettledTree(store);
    useLayoutEffect(() => {
      commits.push({ root: settled.root, start: settled.headers.start, pending: settled.pending });
    });
    return null;
  }
  await act(async () => root.render(<Probe />));
  return commits;
}

test("an edit commits first with the previous tree marked pending, then with the edited tree", async () => {
  const commits = await renderProbe();
  const before = store.getState().root;
  expect(commits).toEqual([{ root: before, start: undefined, pending: false }]);

  await act(async () => store.getState().makeMoves({ payload: ["e4"] }));
  const after = store.getState().root;
  expect(after).not.toBe(before);
  expect(commits.slice(1)).toEqual([
    { root: before, start: undefined, pending: true },
    { root: after, start: undefined, pending: false },
  ]);
});

test("the tree and its headers settle together", async () => {
  store.getState().makeMoves({ payload: ["e4", "e5"] });
  const commits = await renderProbe();
  const tree = store.getState().root;
  await act(async () => store.getState().setStart([0]));
  // A headers-only change is pending with the previous headers, never a mixed pair.
  expect(commits.slice(1)).toEqual([
    { root: tree, start: undefined, pending: true },
    { root: tree, start: [0], pending: false },
  ]);
});

test("a navigation alone does not make the tree pending", async () => {
  store.getState().makeMoves({ payload: ["e4", "e5"] });
  const commits = await renderProbe();
  await act(async () => store.getState().goToStart());
  expect(commits.every((commit) => !commit.pending)).toBe(true);
});

test("an engine's score renders no reader of the tree, only the reader of the scores", async () => {
  const renders = { root: 0, settled: 0, scores: 0 };
  function useCount(name: keyof typeof renders) {
    useLayoutEffect(() => {
      renders[name] += 1;
    });
  }
  function RootReader() {
    useTreeView(store, (s) => s.root);
    useCount("root");
    return null;
  }
  function SettledReader() {
    useSettledTree(store);
    useCount("settled");
    return null;
  }
  function ScoreReader() {
    useTreeView(store, (s) => s.engineScores);
    useCount("scores");
    return null;
  }
  await act(async () =>
    root.render(
      <>
        <RootReader />
        <SettledReader />
        <ScoreReader />
      </>,
    ),
  );
  const before = { ...renders };
  await act(async () =>
    store.getState().setEngineScore({ value: { type: "cp", value: 31 }, wdl: null }),
  );
  expect(renders).toEqual({ ...before, scores: before.scores + 1 });
});
