import { act } from "react";
import { useStore } from "zustand";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { FileWorkspaceHandle } from "@/bindings";
import type { RepertoireDocument } from "@/state/repertoireDocument";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import { defaultTree } from "@/utils/treeReducer";

const registry = vi.hoisted(() => ({
  acquired: [] as string[],
  released: [] as string[],
  refreshes: [] as { file: string; resolve: (document: RepertoireDocument) => void }[],
}));

vi.mock("@/state/repertoireDocument", async (original) => ({
  ...(await original<typeof import("@/state/repertoireDocument")>()),
  acquireRepertoireDocument: (handle: FileWorkspaceHandle) => {
    const file = handle.id.id;
    registry.acquired.push(file);
    return {
      document: vi.fn(),
      refresh: () =>
        new Promise<RepertoireDocument>((resolve) => registry.refreshes.push({ file, resolve })),
      release: () => registry.released.push(file),
    };
  },
}));

import { useRepertoireDocument, useTabRepertoireDocument } from "./useRepertoireDocument";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const handle = (id: string) => ({ id: { id }, kind: "fileWorkspace" }) as FileWorkspaceHandle;
const ready = (revision: string): RepertoireDocument => ({
  status: "ready",
  revision,
  games: [],
  complete: true,
  gameCount: 0,
  bytes: 0,
  color: "white",
  tree: null,
});

let host: HTMLDivElement;
let root: Root;
let seen: (RepertoireDocument | null)[];

beforeEach(() => {
  registry.acquired = [];
  registry.released = [];
  registry.refreshes = [];
  seen = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

function Probe({
  file,
  refreshKey,
}: {
  file: FileWorkspaceHandle | undefined;
  refreshKey: unknown;
}) {
  seen.push(useRepertoireDocument(file, refreshKey));
  return null;
}

async function render(file: FileWorkspaceHandle | undefined, refreshKey: unknown) {
  await act(async () => root.render(<Probe file={file} refreshKey={refreshKey} />));
}

test("a tab without a file reads as a ready document without games, holding nothing", async () => {
  await render(undefined, 1);
  expect(seen.at(-1)).toMatchObject({ status: "ready", games: [], complete: true });
  expect(registry.acquired).toEqual([]);
});

test("the file's document is null until its first answer, then that answer", async () => {
  await render(handle("a"), 1);
  expect(seen.at(-1)).toBeNull();
  expect(registry.acquired).toEqual(["a"]);
  await act(async () => registry.refreshes[0].resolve(ready("r1")));
  expect(seen.at(-1)).toMatchObject({ revision: "r1" });
});

test("a new refresh key asks again; an answer for an earlier key is not shown after a newer one", async () => {
  await render(handle("a"), 1);
  await render(handle("a"), 2);
  expect(registry.refreshes).toHaveLength(2);
  await act(async () => registry.refreshes[1].resolve(ready("r2")));
  await act(async () => registry.refreshes[0].resolve(ready("r1")));
  expect(seen.at(-1)).toMatchObject({ revision: "r2" });
  // The same key asks nothing more.
  await render(handle("a"), 2);
  expect(registry.refreshes).toHaveLength(2);
});

test("another file releases the first and shows nothing of it", async () => {
  await render(handle("a"), 1);
  await act(async () => registry.refreshes[0].resolve(ready("r-a")));
  await render(handle("b"), 1);
  expect(registry.released).toEqual(["a"]);
  expect(seen.at(-1)).toBeNull();
  await act(async () => registry.refreshes[1].resolve(ready("r-b")));
  expect(seen.at(-1)).toMatchObject({ revision: "r-b" });
});

test("a refresh that fails reads as an unavailable document", async () => {
  await render(handle("a"), 1);
  await act(async () => {
    const pending = registry.refreshes[0];
    // The registry never rejects today; a rejection is still shown as unavailable.
    (pending.resolve as unknown as (value: Promise<never>) => void)(
      Promise.reject({ tag: "backend-error", category: "io", message: "gone" }),
    );
  });
  expect(seen.at(-1)).toMatchObject({ status: "unavailable" });
});

test("unmount releases the file's document", async () => {
  await render(handle("a"), 1);
  await act(async () => root.unmount());
  root = createRoot(host);
  expect(registry.released).toEqual(["a"]);
});

test("a board tab asks again after an edit and after a save, not after a move to another position", async () => {
  const store: TreeStore = createTreeStore(undefined, defaultTree());
  function TabProbe() {
    const tree = useStore(store, (state) => state.root);
    seen.push(useTabRepertoireDocument(handle("a"), store, tree));
    return null;
  }
  const renderTab = () => act(async () => root.render(<TabProbe />));
  await renderTab();
  expect(registry.refreshes).toHaveLength(1);
  const first = store.getState().root;
  await act(async () => {
    expect(store.getState().makeMoves({ payload: ["e4"] }).success).toBe(true);
  });
  expect(store.getState().root).not.toBe(first);
  await renderTab();
  expect(registry.refreshes).toHaveLength(2);
  await act(async () => {
    store.getState().goToStart();
  });
  await renderTab();
  expect(registry.refreshes).toHaveLength(2);
  await act(async () => {
    store.getState().save("b".repeat(64));
  });
  await renderTab();
  expect(registry.refreshes).toHaveLength(3);
});

test("a board tab asks again when its checked revision moves on without an edit or a save", async () => {
  const store: TreeStore = createTreeStore(undefined, defaultTree());
  const tree = store.getState().root;
  function TabProbe({ revision }: { revision: string | null }) {
    seen.push(useTabRepertoireDocument(handle("a"), store, tree, revision));
    return null;
  }
  for (const [revision, asked] of [
    ["r1", 1],
    ["r1", 1],
    ["r2", 2],
  ] as const) {
    await act(async () => root.render(<TabProbe revision={revision} />));
    expect(registry.refreshes).toHaveLength(asked);
  }
});
