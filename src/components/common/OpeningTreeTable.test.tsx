import { Provider, createStore } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { moveNotationTypeAtom } from "@/state/atoms";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import { subtreeCountsFor } from "@/utils/repertoireCounts";
import { defaultTree } from "@/utils/treeReducer";
import { OpeningTreeTable } from "./OpeningTreeTable";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en-US", resolvedLanguage: "en-US" },
  }),
}));
vi.mock("@/utils/sound", () => ({ playSound: vi.fn() }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

/** A tree store holding the given lines, the cursor at the start. */
function treeOf(lines: string[][], fen?: string): TreeStore {
  const store = createTreeStore(undefined, defaultTree(fen));
  for (const line of lines) {
    store.getState().goToMove([]);
    expect(store.getState().makeMoves({ payload: line }).success).toBe(true);
  }
  store.getState().goToMove([]);
  return store;
}

async function render(store: TreeStore, notation: "english" | "symbols" = "english") {
  const atoms = createStore();
  atoms.set(moveNotationTypeAtom, notation);
  await act(async () =>
    root.render(
      <Provider store={atoms}>
        <OpeningTreeTable store={store} />
      </Provider>,
    ),
  );
  return atoms;
}

const rows = () =>
  [...host.querySelectorAll<HTMLButtonElement>("[data-opening-tree-row]")].map((row) =>
    [...row.querySelectorAll("span")].map((cell) => cell.textContent),
  );
const row = (san: string) =>
  host.querySelector<HTMLButtonElement>(`[data-opening-tree-row="${san}"]`)!;

test("lists the moves for either side with names and the lines of their headings", async () => {
  const store = treeOf([
    ["e4", "c6", "d4", "d5"],
    ["e4", "c6", "c4"],
    ["e4", "e5", "Nf3"],
    ["d4", "d5"],
  ]);
  store.getState().setPositionName([0, 0], "Caro Kann");
  await render(store);
  // White to move at the start.
  expect(rows()).toEqual([
    ["1. e4", "", "3"],
    ["1. d4", "", "1"],
  ]);
  // Black to move after 1.e4: the named reply with its name and its heading's line count.
  await act(async () => store.getState().goToMove([0]));
  expect(rows()).toEqual([
    ["1... c6", "Caro Kann", "2"],
    ["1... e5", "", "1"],
  ]);
  const counts = subtreeCountsFor(store.getState().root);
  expect(Number(row("c6").lastElementChild!.textContent)).toBe(
    counts.get(store.getState().root.children[0].children[0])!.lines,
  );
  // Every row is a button, so the keyboard reaches and activates it.
  expect(row("c6").type).toBe("button");
});

test("numbers the moves from the current position, also from a Black-to-move start", async () => {
  const store = treeOf(
    [["e5", "Nf3", "Nc6"]],
    "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
  );
  await render(store, "symbols");
  expect(rows()).toEqual([["1... e5", "", "1"]]);
  await act(async () => store.getState().goToMove([0]));
  // Through the notation setting: figurines.
  expect(rows()).toEqual([["2. ♘f3", "", "1"]]);
});

test("a transposed move is marked, numbered from here, and goes to its own occurrence", async () => {
  // 1.d4 d5 2.Nf3 and 1.Nf3 d5 2.d4 reach one position; only the first holds 2...Nf6.
  const store = treeOf([
    ["d4", "d5", "Nf3", "Nf6"],
    ["Nf3", "d5", "d4", "e6"],
  ]);
  await render(store);
  await act(async () => store.getState().goToMove([1, 0, 0]));
  expect(rows()).toEqual([
    ["2... e6", "", "1"],
    ["2... Nf6", "", "1"],
  ]);
  expect(row("e6").dataset.transposed).toBeUndefined();
  expect(row("Nf6").dataset.transposed).toBe("true");
  expect(row("Nf6").title).toBe("Notation.Transposition");
  // The transposition sign itself, named for assistive technology.
  expect(row("Nf6").querySelector('svg[aria-label="Notation.Transposition"]')).not.toBeNull();
  expect(row("e6").querySelector("svg")).toBeNull();
  const before = store.getState().root;
  await act(async () => row("Nf6").click());
  expect(store.getState().position).toEqual([0, 0, 0, 0]);
  // A click goes to the move and adds nothing.
  expect(store.getState().root).toBe(before);
});

test("a click on a row of a position the cursor has left does nothing", async () => {
  const store = treeOf([
    ["e4", "e5"],
    ["d4", "d5"],
  ]);
  await render(store);
  const stale = row("e4");
  // The cursor moves before the table has rendered the new position.
  store.getState().goToMove([1]);
  stale.click();
  expect(store.getState().position).toEqual([1]);
  await act(async () => Promise.resolve());
  expect(rows()).toEqual([["1... d5", "", "1"]]);
  expect(host.querySelector("[data-opening-tree]")?.getAttribute("aria-busy")).toBeNull();
});

test("while the rows lag behind a step the table is busy and a click on them does nothing", async () => {
  const store = treeOf([
    ["e4", "e5"],
    ["d4", "d5"],
  ]);
  await render(store);
  // Outside act, so the render that still shows the old rows reaches the page.
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
  const states: string[] = [];
  try {
    const observer = new MutationObserver(() => {
      const table = host.querySelector("[data-opening-tree]")!;
      const busy = table.getAttribute("aria-busy") === "true";
      states.push(
        `${busy ? "busy" : "settled"}:${rows()
          .map((cells) => cells[0])
          .join(",")}`,
      );
      // A click on a row the cursor has already left.
      if (busy) row("e4")?.click();
    });
    observer.observe(host, { subtree: true, attributes: true, childList: true });
    store.getState().goToMove([1]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    observer.disconnect();
  } finally {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  }
  expect(states[0]).toBe("busy:1. e4,1. d4");
  expect(states.at(-1)).toBe("settled:1... d5");
  expect(store.getState().position).toEqual([1]);
});

test("while the rows lag behind a tree edit at the same cursor the table is busy", async () => {
  const store = treeOf([
    ["e4", "e5"],
    ["d4", "d5"],
  ]);
  await render(store);
  // Outside act, so the render that still shows the old tree reaches the page.
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
  const states: string[] = [];
  try {
    const observer = new MutationObserver(() => {
      const table = host.querySelector("[data-opening-tree]")!;
      const busy = table.getAttribute("aria-busy") === "true";
      states.push(
        `${busy ? "busy" : "settled"}:${row("d4")?.textContent?.includes("Queen's pawn")}`,
      );
    });
    observer.observe(host, { subtree: true, attributes: true, childList: true });
    store.getState().setPositionName([1], "Queen's pawn");
    await new Promise((resolve) => setTimeout(resolve, 50));
    observer.disconnect();
  } finally {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  }
  expect(store.getState().position).toEqual([]);
  expect(states[0]).toBe("busy:false");
  expect(states.at(-1)).toBe("settled:true");
});

test("a click on rows of a tree that has since changed does nothing", async () => {
  const store = treeOf([
    ["e4", "e5"],
    ["d4", "d5"],
  ]);
  await render(store);
  const stale = row("e4");
  // The tree changes (a name), the cursor stays, before the table has rendered it.
  store.getState().setPositionName([1], "Queen's pawn");
  stale.click();
  expect(store.getState().position).toEqual([]);
  await act(async () => Promise.resolve());
});

test("a position without moves says so", async () => {
  const store = treeOf([["e4"]]);
  await render(store);
  await act(async () => store.getState().goToMove([0]));
  expect(rows()).toEqual([]);
  expect(host.querySelector("[data-opening-tree-rows]")?.textContent).toBe("Notation.Tree.Empty");
});
