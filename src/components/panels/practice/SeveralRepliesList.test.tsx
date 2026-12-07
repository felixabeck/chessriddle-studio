import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { buildFromTree, firstPracticeCards } from "@/components/files/opening";
import { confirmedRepliesAtom, moveNotationTypeAtom } from "@/state/atoms";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { treeFromLines } from "@/tests/treeFixtures";
import { defaultTree, type TreeNode, type TreeState } from "@/utils/treeReducer";
import { SeveralRepliesList } from "./SeveralRepliesList";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "en-US" },
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key} ${JSON.stringify(options)}` : key,
  }),
}));
vi.mock("@/platform/tauri", () => ({ tauri: {} }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

let root: Root;
let host: HTMLDivElement;
// jsdom lays nothing out: the virtualiser reads `offsetHeight`, so the list gets a 400px viewport
// and every entry 60px.
const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return this.hasAttribute("data-replies-scroll") ? 400 : 60;
    },
  });
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  if (offsetHeight) Object.defineProperty(HTMLElement.prototype, "offsetHeight", offsetHeight);
  await act(async () => root.unmount());
  host.remove();
  localStorage.clear();
});

function storeOf(tree: TreeNode): TreeStore {
  const initial: TreeState = { ...defaultTree(), root: tree };
  initial.headers.orientation = "white";
  return createTreeStore(undefined, initial);
}

/** 1. e4 e5 with two own replies, 1. e4 c5 with one, and 1. d4 beside 1. e4 at the root. */
const repertoire = () =>
  treeFromLines([
    ["e4", "e5", "Nf3"],
    ["e4", "e5", "Bc4"],
    ["e4", "c5", "Nf3"],
    ["d4", "d5"],
  ]);

async function renderList(store: TreeStore, atoms = createStore()) {
  atoms.set(moveNotationTypeAtom, "english");
  const goToMove = vi.fn((path: number[]) => store.getState().goToMove(path));
  const goToMoveWithSound = vi.fn((path: number[]) => store.getState().goToMoveWithSound(path));
  const draw = async () =>
    act(async () =>
      root.render(
        <MantineProvider>
          <Provider store={atoms}>
            <SeveralRepliesList
              root={store.getState().root}
              orientation="white"
              goToMove={goToMove}
              goToMoveWithSound={goToMoveWithSound}
              onBack={() => {}}
            />
          </Provider>
        </MantineProvider>,
      ),
    );
  await draw();
  return { atoms, goToMove, goToMoveWithSound, draw };
}

const entries = () =>
  [...host.querySelectorAll<HTMLElement>("[data-replies-entry]")].map(
    (entry) => entry.dataset.repliesEntry,
  );
const entry = (path: string) => host.querySelector<HTMLElement>(`[data-replies-entry="${path}"]`)!;

async function click(element: Element | null) {
  await act(async () => {
    element!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

test("lists the positions with several own replies, the root as the starting position", async () => {
  const store = storeOf(repertoire());
  await renderList(store);
  expect(entries()).toEqual(["", "0.0"]);
  expect(entry("").textContent).toContain("Board.Repertoire.Replies.Start");
  expect(entry("0.0").querySelector("[data-replies-position]")?.textContent).toBe("1. e4 e5");
  expect(
    [...entry("0.0").querySelectorAll("[data-replies-reply]")].map((reply) => reply.textContent),
  ).toEqual(["2. Nf3", "2. Bc4"]);
});

test("an entry or a reply moves the board there and the list stays", async () => {
  const store = storeOf(repertoire());
  const { goToMove, goToMoveWithSound } = await renderList(store);
  await click(entry("0.0").querySelector("[data-replies-position]"));
  expect(goToMove).toHaveBeenLastCalledWith([0, 0]);
  expect(store.getState().position).toEqual([0, 0]);
  await click(entry("0.0").querySelector('[data-replies-reply="Bc4"]'));
  // A reply is a clicked move, so it takes the sounding route; the position jump does not.
  expect(goToMoveWithSound).toHaveBeenLastCalledWith([0, 0, 1]);
  expect(goToMoveWithSound).toHaveBeenCalledTimes(1);
  expect(store.getState().position).toEqual([0, 0, 1]);
  expect(host.querySelector("[data-several-replies]")).not.toBeNull();
  expect(entries()).toEqual(["", "0.0"]);
});

test("a reply held at another occurrence of the position goes there", async () => {
  const store = storeOf(
    treeFromLines([
      ["e4", "e5", "Nf3", "Nc6", "Bc4"],
      ["Nf3", "Nc6", "e4", "e5", "Bb5"],
    ]),
  );
  await renderList(store);
  await click(entry("0.0.0.0").querySelector('[data-replies-reply="Bb5"]'));
  expect(store.getState().position).toEqual([1, 0, 0, 0, 0]);
});

test("confirming hides an entry, Show confirmed lists it again, Unconfirm restores it", async () => {
  const store = storeOf(repertoire());
  const before = store.getState();
  const cards = firstPracticeCards(before.root, "white", []).map((card) => card.boardState);
  const deck = buildFromTree(before.root, "white", []).map((position) => position.fen);
  const { atoms } = await renderList(store);

  await click(entry("0.0").querySelector("[data-replies-confirm]"));
  expect(entries()).toEqual([""]);
  expect(atoms.get(confirmedRepliesAtom)).toHaveLength(1);
  // Confirming leaves the tree, its saved state and what practice asks untouched.
  expect(store.getState().root).toBe(before.root);
  expect(store.getState().dirty).toBe(before.dirty);
  expect(store.getState().history.past).toHaveLength(before.history.past.length);
  expect(
    firstPracticeCards(store.getState().root, "white", []).map((card) => card.boardState),
  ).toEqual(cards);
  expect(buildFromTree(store.getState().root, "white", []).map((position) => position.fen)).toEqual(
    deck,
  );

  // Mantine puts the data attribute on the switch's input.
  const toggle = host.querySelector<HTMLInputElement>("input[data-replies-show-confirmed]");
  expect(host.textContent).toContain('Board.Repertoire.Replies.ShowConfirmed {"count":1}');
  await click(toggle);
  expect(entries()).toEqual(["", "0.0"]);
  await click(entry("0.0").querySelector("[data-replies-unconfirm]"));
  expect(atoms.get(confirmedRepliesAtom)).toEqual([]);
  expect(host.querySelector("[data-replies-show-confirmed]")).toBeNull();
  expect(host.textContent).not.toContain("Board.Repertoire.Replies.ShowConfirmed");
  expect(entries()).toEqual(["", "0.0"]);
  // A later confirmation hides its entry again: the switch starts off.
  await click(entry("").querySelector("[data-replies-confirm]"));
  expect(entries()).toEqual(["0.0"]);
});

test("Show confirmed stays on while another confirmed entry is left", async () => {
  const store = storeOf(repertoire());
  await renderList(store);
  await click(entry("").querySelector("[data-replies-confirm]"));
  await click(entry("0.0").querySelector("[data-replies-confirm]"));
  await click(host.querySelector("input[data-replies-show-confirmed]"));
  expect(entries()).toEqual(["", "0.0"]);
  await click(entry("").querySelector("[data-replies-unconfirm]"));
  expect(host.querySelector<HTMLInputElement>("input[data-replies-show-confirmed]")?.checked).toBe(
    true,
  );
  expect(entries()).toEqual(["", "0.0"]);
});

test("the switch turns off when an edit leaves no confirmed entry", async () => {
  const store = storeOf(repertoire());
  const { draw } = await renderList(store);
  await click(entry("0.0").querySelector("[data-replies-confirm]"));
  await click(host.querySelector("input[data-replies-show-confirmed]"));
  // 2. Bc4 goes: the position has one reply left and its entry, the confirmed one, is gone.
  await act(async () => {
    store.getState().deleteMove([0, 0, 1]);
  });
  await draw();
  expect(host.querySelector("[data-replies-show-confirmed]")).toBeNull();
  await act(async () => {
    store.getState().undo();
  });
  await draw();
  // Back again it is confirmed and hidden: the switch did not stay on.
  expect(entries()).toEqual([""]);
});

test("a confirmed entry shows again when its replies change", async () => {
  const store = storeOf(repertoire());
  const { draw } = await renderList(store);
  await click(entry("0.0").querySelector("[data-replies-confirm]"));
  expect(entries()).toEqual([""]);

  await act(async () => {
    store.getState().goToMove([0, 0]);
    store.getState().makeMove({ payload: "d4" });
  });
  await draw();
  expect(entries()).toEqual(["", "0.0"]);
});

test("says so when there is nothing to list or everything is confirmed", async () => {
  const single = storeOf(treeFromLines([["e4", "e5", "Nf3"]]));
  await renderList(single);
  expect(host.querySelector("[data-replies-empty]")?.textContent).toBe(
    "Board.Repertoire.Replies.Empty",
  );

  const store = storeOf(treeFromLines([["e4"], ["d4"]]));
  await renderList(store);
  await click(entry("").querySelector("[data-replies-confirm]"));
  expect(host.querySelector("[data-replies-empty]")?.textContent).toBe(
    "Board.Repertoire.Replies.AllConfirmed",
  );
});
