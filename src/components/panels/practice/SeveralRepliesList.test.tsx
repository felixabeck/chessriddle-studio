import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act, type ComponentProps } from "react";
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

async function renderList(
  store: TreeStore,
  atoms = createStore(),
  props: Partial<ComponentProps<typeof SeveralRepliesList>> = {},
) {
  atoms.set(moveNotationTypeAtom, "english");
  const goToMove = vi.fn((path: number[]) => store.getState().goToMove(path));
  const goToMoveWithSound = vi.fn((path: number[]) => store.getState().goToMoveWithSound(path));
  const draw = async () =>
    act(async () =>
      root.render(
        <MantineProvider env="test">
          <Provider store={atoms}>
            <SeveralRepliesList
              root={store.getState().root}
              orientation="white"
              startPath={[]}
              chapterOnly={false}
              pauseUnavailable={false}
              onPause={(changes) => store.getState().setTrainingPauses(changes)}
              goToMove={goToMove}
              goToMoveWithSound={goToMoveWithSound}
              onBack={() => {}}
              {...props}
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

test("confirming hides an entry, Show settled lists it again, Unconfirm restores it", async () => {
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
  const toggle = host.querySelector<HTMLInputElement>("input[data-replies-show-settled]");
  expect(host.textContent).toContain('Board.Repertoire.Replies.ShowSettled {"count":1}');
  await click(toggle);
  expect(entries()).toEqual(["", "0.0"]);
  await click(entry("0.0").querySelector("[data-replies-unconfirm]"));
  expect(atoms.get(confirmedRepliesAtom)).toEqual([]);
  expect(host.querySelector("[data-replies-show-settled]")).toBeNull();
  expect(host.textContent).not.toContain("Board.Repertoire.Replies.ShowSettled");
  expect(entries()).toEqual(["", "0.0"]);
  // A later confirmation hides its entry again: the switch starts off.
  await click(entry("").querySelector("[data-replies-confirm]"));
  expect(entries()).toEqual(["0.0"]);
});

test("Show settled stays on while another confirmed entry is left", async () => {
  const store = storeOf(repertoire());
  await renderList(store);
  await click(entry("").querySelector("[data-replies-confirm]"));
  await click(entry("0.0").querySelector("[data-replies-confirm]"));
  await click(host.querySelector("input[data-replies-show-settled]"));
  expect(entries()).toEqual(["", "0.0"]);
  await click(entry("").querySelector("[data-replies-unconfirm]"));
  expect(host.querySelector<HTMLInputElement>("input[data-replies-show-settled]")?.checked).toBe(
    true,
  );
  expect(entries()).toEqual(["", "0.0"]);
});

test("the switch turns off when an edit leaves no settled entry", async () => {
  const store = storeOf(repertoire());
  const { draw } = await renderList(store);
  await click(entry("0.0").querySelector("[data-replies-confirm]"));
  await click(host.querySelector("input[data-replies-show-settled]"));
  // 2. Bc4 goes: the position has one reply left and its entry, the confirmed one, is gone.
  await act(async () => {
    store.getState().deleteMove([0, 0, 1]);
  });
  await draw();
  expect(host.querySelector("[data-replies-show-settled]")).toBeNull();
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

test("says so when there is nothing to list or everything is settled", async () => {
  const single = storeOf(treeFromLines([["e4", "e5", "Nf3"]]));
  await renderList(single);
  expect(host.querySelector("[data-replies-empty]")?.textContent).toBe(
    "Board.Repertoire.Replies.Empty",
  );

  const store = storeOf(treeFromLines([["e4"], ["d4"]]));
  await renderList(store);
  await click(entry("").querySelector("[data-replies-confirm]"));
  expect(host.querySelector("[data-replies-empty]")?.textContent).toBe(
    "Board.Repertoire.Replies.AllSettled",
  );
});

/** The paused moves of the tree, each as its line. */
function pausedLines(store: TreeStore): string[] {
  const lines: string[] = [];
  const walk = (node: TreeNode, moves: string[]) => {
    const line = node.san === null ? moves : [...moves, node.san];
    if (node.trainingPaused) lines.push(line.join(" "));
    for (const child of node.children) walk(child, line);
  };
  walk(store.getState().root, []);
  return lines;
}
const keep = (san: string) =>
  document.querySelector<HTMLButtonElement>(`[data-replies-keep="${san}"]`);
const reply = (path: string, san: string) =>
  entry(path).querySelector<HTMLElement>(`[data-replies-reply="${san}"]`)!;
const tickOf = (path: string) =>
  entry(path).querySelector<HTMLInputElement>("input[data-replies-tick]")!;
const openMenu = (path: string) => click(entry(path).querySelector("[data-replies-train-only]"));

test("Train only one move keeps the chosen move and settles the entry; the choice can be changed", async () => {
  const store = storeOf(repertoire());
  const { draw } = await renderList(store);
  await openMenu("0.0");
  await click(keep("Bc4"));
  await draw();
  expect(pausedLines(store)).toEqual(["e4 e5 Nf3"]);
  expect(entries()).toEqual([""]);

  // Settled entries say which move is not trained, need no confirmation, and can be changed.
  await click(host.querySelector("input[data-replies-show-settled]"));
  expect(entries()).toEqual(["", "0.0"]);
  expect(reply("0.0", "Nf3").dataset.repliesPaused).toBe("true");
  expect(reply("0.0", "Bc4").dataset.repliesPaused).toBeUndefined();
  expect(entry("0.0").querySelector("[data-replies-confirm]")).toBeNull();
  await openMenu("0.0");
  expect(keep("Bc4")?.disabled).toBe(true);
  await click(keep("Nf3"));
  await draw();
  expect(pausedLines(store)).toEqual(["e4 e5 Bc4"]);
  expect(store.getState().history.past).toHaveLength(2);
});

test("a move that would leave training with the choice cannot be chosen", async () => {
  // After 1. Nf3 Nf6 2. Ng1 Ng8 the start position is back: 3. d4 stands only below 1. Nf3.
  const store = storeOf(treeFromLines([["Nf3", "Nf6", "Ng1", "Ng8", "d4"], ["e4"]]));
  await renderList(store);
  await openMenu("");
  expect(["Nf3", "e4", "d4"].map((san) => keep(san)?.disabled)).toEqual([false, false, true]);
});

test("Train only the main moves previews every position, leaves the first move out and is one undo step", async () => {
  const store = storeOf(repertoire());
  const { draw, goToMoveWithSound } = await renderList(store);
  await click(host.querySelector("[data-replies-train-main]"));
  expect(entries()).toEqual(["", "0.0"]);
  expect([tickOf("").checked, tickOf("0.0").checked]).toEqual([false, true]);
  expect(reply("0.0", "Nf3").getAttribute("aria-pressed")).toBe("true");
  const apply = () => host.querySelector<HTMLButtonElement>("[data-replies-apply]")!;
  expect(apply().textContent).toBe('Board.Repertoire.Replies.PauseMoves {"count":1}');

  // A click on a move keeps that one instead of moving the board.
  await click(reply("0.0", "Bc4"));
  expect(goToMoveWithSound).not.toHaveBeenCalled();
  expect(reply("0.0", "Bc4").getAttribute("aria-pressed")).toBe("true");
  expect(pausedLines(store)).toEqual([]);

  // With 1. d4 kept, the positions after 1. e4 leave training and the preview.
  await click(reply("", "d4"));
  expect(entries()).toEqual([""]);
  await click(tickOf(""));
  expect(entries()).toEqual(["", "0.0"]);

  await click(apply());
  await draw();
  expect(pausedLines(store)).toEqual(["e4 e5 Nf3"]);
  expect(store.getState().history.past).toHaveLength(1);
  expect(host.querySelector("[data-replies-preview]")).toBeNull();
  expect(entries()).toEqual([""]);
  await act(async () => store.getState().undo());
  expect(pausedLines(store)).toEqual([]);
});

test("the preview leaves confirmed positions out, and with nothing ticked there is nothing to apply", async () => {
  const store = storeOf(repertoire());
  await renderList(store);
  await click(entry("0.0").querySelector("[data-replies-confirm]"));
  await click(host.querySelector("[data-replies-train-main]"));
  expect(entries()).toEqual([""]);
  expect(host.querySelector<HTMLButtonElement>("[data-replies-apply]")?.disabled).toBe(true);
});

test("without a way to pause the list only shows, and says when the file is the reason", async () => {
  const store = storeOf(repertoire());
  await renderList(store, undefined, {
    onPause: undefined,
    pauseUnavailable: true,
    chapterOnly: true,
  });
  expect(entries()).toEqual(["", "0.0"]);
  expect(host.querySelector("[data-replies-train-main], [data-replies-train-only]")).toBeNull();
  expect(host.textContent).toContain("Board.Repertoire.Replies.PauseUnavailable");
  expect(host.textContent).toContain("Board.Repertoire.Replies.ChapterOnly");
});
