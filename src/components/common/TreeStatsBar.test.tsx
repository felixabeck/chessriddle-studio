import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useStore } from "zustand";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { notationFocusFamily, showVariationsFamily } from "@/state/atoms";
import { deferTreeView, releaseTreeView } from "@/state/deferredTreeView";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import { WorkspaceTabScope } from "@/state/tabScope";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { getTreeStats } from "@/utils/repertoire";
import { focusTokens } from "./notationRows";
import { TreeStatsBar } from "./TreeStatsBar";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count?: number }) =>
      options?.count === undefined ? key : `${key}:${options.count}`,
  }),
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

const render = (repertoire = false) =>
  act(async () =>
    root.render(
      <Provider store={atoms}>
        <MantineProvider>
          <WorkspaceTabScope tabId={TAB}>
            <TreeStatsBar store={store} repertoire={repertoire} />
          </WorkspaceTabScope>
        </MantineProvider>
      </Provider>,
    ),
  );

test("shows the tree's counts under the shared keys and follows store updates", async () => {
  store.getState().makeMoves({ payload: ["e4", "e5"] });
  await render();
  expect(labels()).toEqual([
    "TreeStats.Variations: 1",
    "TreeStats.MaxDepth: 2",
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
    "TreeStats.Variations: 2",
    "TreeStats.MaxDepth: 2",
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
  expect(button.title).toBe("TreeStats.NextOpenVariation");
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

/** White's 1.e4 e5 2.Nf3 (2.Bc4) Nc6 and 1.d4 d5 2.c4 (2.Bf4): 2.Bc4 and 2.Bf4 are open replies. */
function whiteSecondReplies() {
  store.getState().makeMoves({ payload: ["e4", "e5", "Nf3", "Nc6"] });
  store.getState().goToMove([0, 0]);
  store.getState().makeMove({ payload: "Bc4" });
  store.getState().goToStart();
  store.getState().makeMoves({ payload: ["d4", "d5", "c4"] });
  store.getState().goToMove([1, 0]);
  store.getState().makeMove({ payload: "Bf4" });
  store.getState().setHeaders({ ...store.getState().headers, orientation: "white", start: [] });
  store.getState().goToStart();
}

const several = () => host.querySelector<HTMLElement>("[data-several-replies]");
const openEntry = () => host.querySelector<HTMLElement>("[data-open-replies]");
const buttonLabelled = (prefix: string) =>
  [...host.querySelectorAll("button")].find((button) => button.textContent?.startsWith(prefix));

test("a repertoire counts positions with several replies and jumps to the reply not accepted", async () => {
  whiteSecondReplies();
  const showVariations = showVariationsFamily(TAB);
  atoms.set(showVariations, false);
  await render(true);
  expect(several()!.textContent).toBe("TreeStats.SeveralReplies:2");
  const entry = openEntry()!;
  expect(entry.tagName).toBe("BUTTON");
  expect(entry.textContent).toBe("TreeStats.NotAccepted:2");
  expect(entry.title).toBe("TreeStats.NextNotAccepted");

  await act(async () => entry.click());
  // The reply itself, not the position before it (notation order: 1. e4 (1. d4 ...) first).
  expect(store.getState().position).toEqual([1, 0, 1]);
  expect(atoms.get(showVariations)).toBe(true);
});

test("Keep this move shows on a reply practice does not accept and keeps it", async () => {
  whiteSecondReplies();
  await render(true);
  expect(buttonLabelled("TreeStats.KeepThisMove")).toBeUndefined();
  await act(async () => store.getState().goToMove([0, 0, 0]));
  // On the main move: nothing to keep.
  expect(buttonLabelled("TreeStats.KeepThisMove")).toBeUndefined();
  await act(async () => store.getState().goToMove([0, 0, 1]));
  await act(async () => buttonLabelled("TreeStats.KeepThisMove")!.click());
  expect(store.getState().root.children[0].children[0].children[1].keepBoth).toBe(true);
  expect(buttonLabelled("TreeStats.KeepThisMove")).toBeUndefined();
  expect(openEntry()!.textContent).toBe("TreeStats.NotAccepted:1");
  expect(several()!.textContent).toBe("TreeStats.SeveralReplies:2");
});

test("Keep this move does nothing once the tree moved on before the click", async () => {
  whiteSecondReplies();
  await render(true);
  await act(async () => store.getState().goToMove([0, 0, 1]));
  const keep = buttonLabelled("TreeStats.KeepThisMove")!;
  await act(async () => {
    // An edit in the same tick replaces the tree before React renders the bar again.
    store.getState().setComment("edited");
    keep.click();
  });
  expect(store.getState().root.children[0].children[0].children[1].keepBoth).toBeUndefined();
});

test("Keep this move does nothing when the cursor or the colour changed in the same tick", async () => {
  whiteSecondReplies();
  await render(true);
  await act(async () => store.getState().goToMove([0, 0, 1]));
  let keep = buttonLabelled("TreeStats.KeepThisMove")!;
  await act(async () => {
    // The cursor moves to the main move 2. Nf3 before React renders: it is no reply to keep.
    store.getState().goToMove([0, 0, 0]);
    keep.click();
  });
  expect(store.getState().root.children[0].children[0].children[0].keepBoth).toBeUndefined();
  await act(async () => store.getState().goToMove([0, 0, 1]));
  keep = buttonLabelled("TreeStats.KeepThisMove")!;
  await act(async () => {
    // The repertoire turns Black's: 2. Bc4 is no longer the player's reply.
    store.getState().setHeaders({ ...store.getState().headers, orientation: "black" });
    keep.click();
  });
  expect(store.getState().root.children[0].children[0].children[1].keepBoth).toBeUndefined();
});

test("while the counts lag behind an edit the keep buttons are disabled", async () => {
  whiteSecondReplies();
  store.getState().goToMove([0, 0, 1]);
  const commits: { busy: boolean; keep?: boolean; all?: boolean }[] = [];
  function Probe() {
    const tree = useStore(store, (state) => state.root);
    useLayoutEffect(() => {
      commits.push({
        busy: host.querySelector('[aria-busy="true"]') !== null,
        keep: buttonLabelled("TreeStats.KeepThisMove")?.disabled,
        all: buttonLabelled("TreeStats.KeepAll")?.disabled,
      });
    }, [tree]);
    return null;
  }
  await act(async () =>
    root.render(
      <Provider store={atoms}>
        <MantineProvider>
          <WorkspaceTabScope tabId={TAB}>
            <TreeStatsBar store={store} repertoire />
            <Probe />
          </WorkspaceTabScope>
        </MantineProvider>
      </Provider>,
    ),
  );
  await act(async () => store.getState().setComment("edited"));
  expect(commits.at(-1)).toEqual({ busy: true, keep: true, all: true });
  expect(buttonLabelled("TreeStats.KeepThisMove")!.disabled).toBe(false);
});

test("a deferred file install shows no reply counts until release", async () => {
  deferTreeView(store);
  await render(true);
  await act(async () => whiteSecondReplies());
  expect(several()).toBeNull();
  expect(buttonLabelled("TreeStats.KeepAll")).toBeUndefined();
  await act(async () => releaseTreeView(store));
  expect(several()!.textContent).toBe("TreeStats.SeveralReplies:2");
});

test("Keep all keeps the part shown by the focus, and the whole tree without one", async () => {
  whiteSecondReplies();
  atoms.set(notationFocusFamily(TAB), {
    documentId: store.getState().documentId,
    tokens: focusTokens(store.getState().root, [1]),
  });
  await render(true);
  await act(async () => buttonLabelled("TreeStats.KeepAll:1")!.click());
  expect(store.getState().root.children[1].children[0].children[1].keepBoth).toBe(true);
  expect(store.getState().root.children[0].children[0].children[1].keepBoth).toBeUndefined();

  await act(async () => atoms.set(notationFocusFamily(TAB), null));
  await act(async () => buttonLabelled("TreeStats.KeepAll:1")!.click());
  expect(store.getState().root.children[0].children[0].children[1].keepBoth).toBe(true);
  expect(buttonLabelled("TreeStats.KeepAll")).toBeUndefined();
});

test("Keep all keeps the part it showed after a chapter switch or a deleted focused move", async () => {
  whiteSecondReplies();
  // A focus stored for another document: the bar counts the whole tree and keeps it all.
  atoms.set(notationFocusFamily(TAB), {
    documentId: store.getState().documentId + 1,
    tokens: focusTokens(store.getState().root, [1]),
  });
  await render(true);
  await act(async () => buttonLabelled("TreeStats.KeepAll:2")!.click());
  expect(store.getState().root.children[0].children[0].children[1].keepBoth).toBe(true);
  expect(store.getState().root.children[1].children[0].children[1].keepBoth).toBe(true);
});

test("a focus that only partly resolves keeps the remaining ancestor part", async () => {
  whiteSecondReplies();
  // Focused on 1. d4 d5 2. Bf4, which is then deleted: the part shown is the one below 1...d5.
  atoms.set(notationFocusFamily(TAB), {
    documentId: store.getState().documentId,
    tokens: [...focusTokens(store.getState().root, [1, 0]), "x9x9"],
  });
  await render(true);
  await act(async () => buttonLabelled("TreeStats.KeepAll:1")!.click());
  expect(store.getState().root.children[1].children[0].children[1].keepBoth).toBe(true);
  expect(store.getState().root.children[0].children[0].children[1].keepBoth).toBeUndefined();
});

test("Keep all does nothing when the focused line disappears before the click", async () => {
  whiteSecondReplies();
  atoms.set(notationFocusFamily(TAB), {
    documentId: store.getState().documentId,
    tokens: focusTokens(store.getState().root, [1]),
  });
  await render(true);
  const keepAll = buttonLabelled("TreeStats.KeepAll:1")!;
  await act(async () => {
    store.getState().deleteMove([1]);
    keepAll.click();
  });
  // No widening to the whole tree: 2.Bc4 under 1. e4 stays unkept.
  expect(store.getState().root.children[0].children[0].children[1].keepBoth).toBeUndefined();
});

test("Keep all does nothing when another document arrived before the click", async () => {
  whiteSecondReplies();
  await render(true);
  const keepAll = buttonLabelled("TreeStats.KeepAll:2")!;
  await act(async () => {
    // The tab's document is replaced in the same tick (a chapter switch, a reload).
    store.setState({ documentId: store.getState().documentId + 1 });
    keepAll.click();
  });
  expect(store.getState().root.children[0].children[0].children[1].keepBoth).toBeUndefined();
  expect(store.getState().root.children[1].children[0].children[1].keepBoth).toBeUndefined();
});

test("a jump the practice drill refuses leaves the cursor and the variations alone", async () => {
  whiteSecondReplies();
  store.getState().goToMove([0]);
  store.getState().setPracticePath([0]);
  const showVariations = showVariationsFamily(TAB);
  atoms.set(showVariations, false);
  await render(true);

  await act(async () => openEntry()!.click());

  expect(store.getState().position).toEqual([0]);
  expect(atoms.get(showVariations)).toBe(false);
});

test("outside a repertoire the line has no reply entries", async () => {
  whiteSecondReplies();
  await render();
  expect(host.querySelector("[data-several-replies]")).toBeNull();
  expect(openEntry()).toBeNull();
});

test("a deferred file install shows zero counts until release shows the installed tree", async () => {
  deferTreeView(store);
  vi.mocked(getTreeStats).mockClear();
  await render();
  await act(async () => store.getState().makeMoves({ payload: ["e4"] }));
  // The install path defers the view precisely so this render skips the tree walk.
  expect(getTreeStats).not.toHaveBeenCalled();
  expect(labels()).toEqual([
    "TreeStats.Variations: 0",
    "TreeStats.MaxDepth: 0",
    "TreeStats.TotalMoves: 0",
    "TreeStats.OpenVariations: 0",
  ]);

  await act(async () => releaseTreeView(store));
  expect(labels()).toEqual([
    "TreeStats.Variations: 1",
    "TreeStats.MaxDepth: 1",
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
