import { MantineProvider } from "@mantine/core";
import { Provider, createStore } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { commitFocusedField } from "@/hooks/useFocusedFieldCommit";
import MoveControls from "@/components/common/MoveControls";
import { TreeStateContext, VariationChooserContext } from "@/components/common/TreeStateContext";
import {
  chooseVariationAtom,
  clockEntryFocusFamily,
  notationFocusFamily,
  tabsAtom,
} from "@/state/atoms";
import { focusTokens } from "@/components/common/notationRows";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import { createVariationChooserStore } from "@/state/store/variationChooser";
import { EphemeralTabScope, WorkspaceTabScope } from "@/state/tabScope";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import type { FileMetadata } from "@/components/files/file";
import type { Tab } from "@/state/workspaceTypes";
import AnnotationPanel from "./AnnotationPanel";

const mocks = vi.hoisted(() => ({ useActualEditor: false }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ i18n: { language: "en-US" }, t: (key: string) => key }),
}));
vi.mock("@/utils/sound", () => ({ playSound: vi.fn() }));
vi.mock("@/platform/native", () => ({ platform: vi.fn(() => "linux") }));
vi.mock("./AnnotationEditor", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./AnnotationEditor")>();
  return {
    default: () => (mocks.useActualEditor ? <actual.default /> : null),
  };
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();

let host: HTMLDivElement;
let root: Root;
let tree: TreeStore;
let atoms: ReturnType<typeof createStore>;
const PANEL_TAB = "annotation-panel-test";

afterEach(async () => {
  mocks.useActualEditor = false;
  await act(async () => root?.unmount());
  host?.remove();
});

async function renderPanel(withControls = false) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  atoms = createStore();
  atoms.set(chooseVariationAtom, false);
  const chooser = createVariationChooserStore();
  await act(async () => {
    root.render(
      <MantineProvider>
        <Provider store={atoms}>
          <TreeStateContext.Provider value={tree}>
            <VariationChooserContext.Provider value={chooser}>
              <WorkspaceTabScope tabId={PANEL_TAB}>
                <AnnotationPanel />
              </WorkspaceTabScope>
              {withControls && (
                <EphemeralTabScope>
                  <MoveControls />
                </EphemeralTabScope>
              )}
            </VariationChooserContext.Provider>
          </TreeStateContext.Provider>
        </Provider>
      </MantineProvider>,
    );
  });
}

function goodButton() {
  return host.querySelector<HTMLButtonElement>('button[aria-label="Annotate.Good"]')!;
}

function clockInput() {
  return Array.from(host.querySelectorAll<HTMLLabelElement>("label")).find(
    (label) => label.textContent === "Board.Annotate.Clock",
  )!.control as HTMLInputElement;
}

async function setDraft(input: HTMLInputElement, value: string) {
  const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    valueSetter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function pressKey(
  target: EventTarget,
  key: string,
  options: KeyboardEventInit = {},
): Promise<KeyboardEvent> {
  const event = new KeyboardEvent("keydown", {
    key,
    code: key,
    bubbles: true,
    cancelable: true,
    ...options,
  });
  await act(async () => {
    target.dispatchEvent(event);
  });
  return event;
}

test("the good-move symbol is disabled at the root and enabled after a move", async () => {
  tree = createTreeStore();
  await renderPanel();
  expect(tree.getState().position).toEqual([]);
  expect(goodButton().disabled).toBe(true);

  await act(async () => {
    tree.getState().makeMove({ payload: "e4" });
  });
  expect(tree.getState().position).toEqual([0]);
  expect(goodButton().disabled).toBe(false);
});

test("a Coach comment shows read-only with Move to my note and Delete", async () => {
  tree = createTreeStore();
  tree.getState().makeMove({ payload: "e4" });
  await renderPanel();
  expect(host.querySelector("[data-annotate-coach-comment]")).toBeNull();

  const state = tree.getState();
  const annotated = structuredClone(state.root);
  annotated.children[0].coachComment = "The Coach's.";
  await act(async () => state.setState({ ...state, root: annotated }));
  await act(async () => tree.getState().goToMove([0]));
  const block = host.querySelector<HTMLElement>("[data-annotate-coach-comment]")!;
  expect(block.textContent).toContain("The Coach's.");
  // Read-only: the block has no field to type into.
  expect(block.querySelector("input, textarea, [contenteditable]")).toBeNull();
  const button = (label: string) =>
    Array.from(block.querySelectorAll("button")).find((item) => item.textContent === label)!;
  await act(async () => button("Annotate.MoveCoachCommentToNote").click());
  expect(tree.getState().root.children[0].comment).toBe("The Coach's.");
  expect(tree.getState().root.children[0].coachComment).toBeUndefined();
  expect(host.querySelector("[data-annotate-coach-comment]")).toBeNull();

  await act(async () => tree.getState().undo());
  await act(async () =>
    host
      .querySelector<HTMLElement>("[data-annotate-coach-comment]")!
      .querySelectorAll("button")[1]
      .click(),
  );
  expect(tree.getState().root.children[0].comment).toBe("");
  expect(tree.getState().root.children[0].coachComment).toBeUndefined();
});

test("the show-more button sits outside every separator (no nested interactive control)", async () => {
  tree = createTreeStore();
  await renderPanel();
  const showMore = host.querySelector<HTMLButtonElement>('button[aria-label="Annotate.ShowMore"]')!;
  expect(showMore).not.toBeNull();
  expect(showMore.closest('[role="separator"]')).toBeNull();
  expect(host.querySelectorAll('[role="separator"] button')).toHaveLength(0);
});

test("clock field is disabled at the root, saves on Enter/Tab/Shift+Tab, removes on empty, and selects next value", async () => {
  tree = createTreeStore();
  await act(async () => {
    tree.getState().makeMove({ payload: "e4" });
    tree.getState().makeMove({ payload: "e5" });
    tree.getState().setClock(5100);
    tree.getState().makeMove({ payload: "Nf3" });
    tree.getState().goToStart();
  });
  await renderPanel(true);

  const input = clockInput();
  expect(input.disabled).toBe(true);
  expect(input.value).toBe("");

  await act(async () => {
    tree.getState().goToNext();
  });
  expect(input.disabled).toBe(false);
  expect(input.value).toBe("");

  // Tab on an empty move without clock skips without marking dirty.
  await act(async () => {
    tree.setState({ dirty: false });
    input.focus();
  });
  await pressKey(input, "Tab");
  expect(tree.getState().position).toEqual([0, 0]);
  expect(tree.getState().dirty).toBe(false);
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("1:25:00");
  expect(input.selectionStart).toBe(0);
  expect(input.selectionEnd).toBe(7);

  // Unchanged Tab advances without writing.
  const historyBeforeUnchanged = tree.getState().history.past.length;
  await pressKey(input, "Tab");
  expect(tree.getState().position).toEqual([0, 0, 0]);
  expect(tree.getState().history.past).toHaveLength(historyBeforeUnchanged);

  // Enter at the last move saves and stays, normalizing 86 -> 1:26:00.
  await setDraft(input, "86");
  await pressKey(input, "Enter");
  expect(tree.getState().position).toEqual([0, 0, 0]);
  expect(tree.getState().currentNode().clock).toBe(5160);
  expect(input.value).toBe("1:26:00");

  // Shift+Tab saves and moves back, keeping focus and selecting the previous move's value.
  await setDraft(input, "1:24:00");
  await pressKey(input, "Tab", { shiftKey: true });
  expect(tree.getState().position).toEqual([0, 0]);
  expect(tree.getState().getNode([0, 0, 0])?.clock).toBe(5040);
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("1:25:00");
  expect(input.selectionStart).toBe(0);
  expect(input.selectionEnd).toBe(7);

  // Clearing text removes the clock and moves to the first move.
  await setDraft(input, "");
  await pressKey(input, "Tab", { shiftKey: true });
  expect(tree.getState().position).toEqual([0]);
  expect(tree.getState().getNode([0, 0])?.clock).toBeUndefined();

  // Shift+Tab on the first move saves and stays (never lands on disabled root).
  await setDraft(input, "90");
  await pressKey(input, "Tab", { shiftKey: true });
  expect(tree.getState().position).toEqual([0]);
  expect(tree.getState().currentNode().clock).toBe(5400);
  expect(input.disabled).toBe(false);
});

test("emptying the field shows the time above again while a scoresheet review copies blank times", async () => {
  tree = createTreeStore();
  await act(async () => {
    for (const payload of ["e4", "e5", "Nf3", "Nc6", "Bb5"]) tree.getState().makeMove({ payload });
    tree.getState().setClock(5280);
    tree.getState().goToMove([0]);
    tree.getState().setClock(5400);
    tree.setState({ scoresheetReview: {} });
    tree.getState().setScoresheetCopyBlankTimes(true);
    tree.getState().goToMove([0, 0, 0]);
  });
  await renderPanel(true);
  const input = clockInput();
  expect(input.value).toBe("1:30:00");

  const emptyField = async () => {
    await act(async () => input.focus());
    await setDraft(input, "");
    await act(async () => input.blur());
  };
  // Emptying a copied time keeps it.
  await emptyField();
  expect(input.value).toBe("1:30:00");
  expect(tree.getState().currentNode().clock).toBe(5400);

  // Emptying a time written over it brings the copied one back.
  await act(async () => input.focus());
  await setDraft(input, "85");
  await act(async () => input.blur());
  expect(tree.getState().currentNode().clock).toBe(5100);
  await emptyField();
  expect(input.value).toBe("1:30:00");
  expect(tree.getState().currentNode().clock).toBe(5400);
});

test("Enter on a non-last move saves and advances to the next half-move with text selected", async () => {
  tree = createTreeStore();
  await act(async () => {
    tree.getState().makeMove({ payload: "e4" });
    tree.getState().makeMove({ payload: "e5" });
    tree.getState().setClock(5100);
    tree.getState().goToMove([0]);
  });
  await renderPanel(true);

  const input = clockInput();
  await act(async () => input.focus());
  await setDraft(input, "86");
  await pressKey(input, "Enter");

  expect(tree.getState().position).toEqual([0, 0]);
  expect(tree.getState().getNode([0])?.clock).toBe(5160);
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("1:25:00");
  expect(input.selectionStart).toBe(0);
  expect(input.selectionEnd).toBe(7);
});

test("invalid clock stays with error, Tab at final repeated position never jumps back, and hotkeys ignore typing", async () => {
  tree = createTreeStore();
  await act(async () => {
    for (const san of ["Nf3", "Nf6", "Ng1", "Ng8"]) {
      tree.getState().makeMove({ payload: san });
    }
    tree.getState().goToMove([0, 0]);
    tree.getState().setClock(4800);
    tree.getState().goToMove([0]);
  });
  await renderPanel(true);

  const input = clockInput();
  await act(async () => input.focus());

  // MoveControls hotkeys must not fire while typing in the Clock input.
  await pressKey(input, "ArrowRight");
  await pressKey(input, "ArrowLeft");
  await pressKey(input, "Delete");
  expect(tree.getState().position).toEqual([0]);

  // Invalid input shows error and prevents Tab navigation.
  await setDraft(input, "601");
  await pressKey(input, "Tab");
  expect(tree.getState().position).toEqual([0]);
  expect(tree.getState().currentNode().clock).toBeUndefined();
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(host.textContent).toContain("Board.Annotate.InvalidClock");

  // External navigation while focused resets the invalid draft to the new node's stored value and clears error.
  await act(async () => {
    tree.getState().goToMove([0, 0]);
  });
  expect(input.value).toBe("1:20:00");
  expect(input.getAttribute("aria-invalid")).not.toBe("true");

  // At the final repeated position (children.length === 0), Tab saves and stays.
  await act(async () => {
    tree.getState().goToMove([0, 0, 0, 0]);
    input.focus();
  });
  await setDraft(input, "85");
  await pressKey(input, "Tab");
  expect(tree.getState().position).toEqual([0, 0, 0, 0]);
  expect(tree.getState().currentNode().clock).toBe(5100);
  expect(input.value).toBe("1:25:00");
});

test("Escape reverts without saving and blurs, blur saves valid or reverts invalid, and undo resets draft", async () => {
  tree = createTreeStore();
  await act(async () => {
    tree.getState().makeMove({ payload: "e4" });
    tree.getState().setClock(5160);
    tree.getState().makeMove({ payload: "e5" });
    tree.getState().goToMove([0]);
  });
  await renderPanel(true);

  const input = clockInput();
  await act(async () => input.focus());
  await setDraft(input, "80");
  await pressKey(input, "Escape");
  expect(tree.getState().currentNode().clock).toBe(5160);
  expect(input.value).toBe("1:26:00");
  expect(document.activeElement).not.toBe(input);

  // MoveControls ArrowRight works immediately after Escape blurred the input.
  await pressKey(document.body, "ArrowRight");
  expect(tree.getState().position).toEqual([0, 0]);

  // Blur saves a valid changed draft without navigating.
  await act(async () => input.focus());
  await setDraft(input, "84");
  await act(async () => input.blur());
  expect(tree.getState().position).toEqual([0, 0]);
  expect(tree.getState().currentNode().clock).toBe(5040);
  expect(input.value).toBe("1:24:00");

  // Blur reverts an invalid draft without writing.
  await act(async () => input.focus());
  await setDraft(input, "abc");
  await pressKey(input, "Enter");
  expect(input.getAttribute("aria-invalid")).toBe("true");
  await act(async () => input.blur());
  expect(tree.getState().currentNode().clock).toBe(5040);
  expect(input.value).toBe("1:24:00");
  expect(input.getAttribute("aria-invalid")).not.toBe("true");

  // Undo reverts setClock and updates the field draft.
  await act(async () => {
    tree.getState().undo();
  });
  expect(tree.getState().currentNode().clock).toBeUndefined();
  expect(input.value).toBe("");
});

test("Save stores the time still being typed and leaves the cursor in the field", async () => {
  tree = createTreeStore();
  await act(async () => tree.getState().makeMove({ payload: "d4" }));
  await renderPanel();
  const input = clockInput();
  await act(async () => input.focus());
  await setDraft(input, "86");
  await act(async () => commitFocusedField());
  expect(tree.getState().currentNode().clock).toBe(5160);
  expect(input.value).toBe("1:26:00");
  expect(document.activeElement).toBe(input);

  // Text that is no time is not stored; it stays with its error for the player to correct.
  await setDraft(input, "soon");
  await act(async () => commitFocusedField());
  expect(tree.getState().currentNode().clock).toBe(5160);
  expect(input.value).toBe("soon");
  expect(input.getAttribute("aria-invalid")).toBe("true");
});

test("a time still being typed is saved to its move when the position changes without a blur", async () => {
  tree = createTreeStore();
  await act(async () => {
    tree.getState().makeMove({ payload: "d4" });
    tree.getState().setClock(5400);
    tree.getState().makeMove({ payload: "d5" });
  });
  await renderPanel();
  const input = clockInput();
  await act(async () => input.focus());

  // A move played on the board leaves the focus in the field.
  await setDraft(input, "1:29:30");
  await act(async () => tree.getState().makeMove({ payload: "c4" }));
  expect(document.activeElement).toBe(input);
  expect(tree.getState().position).toEqual([0, 0, 0]);
  expect(tree.getState().getNode([0, 0])?.clock).toBe(5370);
  expect(tree.getState().currentNode().clock).toBeUndefined();
  expect(input.value).toBe("");

  // The mouse wheel over the board steps back.
  await setDraft(input, "88");
  await act(async () => tree.getState().goToPrevious());
  expect(tree.getState().getNode([0, 0, 0])?.clock).toBe(5280);
  expect(input.value).toBe("1:29:30");

  // An emptied field removes the time, as a blur does.
  await setDraft(input, "");
  await act(async () => tree.getState().goToPrevious());
  expect(tree.getState().getNode([0, 0])?.clock).toBeUndefined();
  expect(input.value).toBe("1:30:00");

  // An invalid draft writes nothing.
  await setDraft(input, "601");
  await act(async () => tree.getState().goToNext());
  expect(tree.getState().getNode([0])?.clock).toBe(5400);
  expect(input.value).toBe("");

  // The panel itself going away leaves the field too.
  await setDraft(input, "87");
  await act(async () => root.unmount());
  expect(tree.getState().getNode([0, 0])?.clock).toBe(5220);
});

test("a time still being typed is dropped when it was discarded or its move is no longer there", async () => {
  tree = createTreeStore();
  await act(async () => {
    tree.getState().makeMove({ payload: "e4" });
    tree.getState().makeMove({ payload: "e5" });
  });
  await renderPanel();
  const input = clockInput();

  // Escape discards the draft for good.
  await act(async () => input.focus());
  await setDraft(input, "80");
  await pressKey(input, "Escape");
  await act(async () => tree.getState().goToPrevious());
  expect(tree.getState().getNode([0, 0])?.clock).toBeUndefined();

  // A blur saves once: moving on adds no second step to the undo history.
  await act(async () => input.focus());
  await setDraft(input, "81");
  await act(async () => input.blur());
  const steps = tree.getState().history.past.length;
  await act(async () => tree.getState().goToNext());
  expect(tree.getState().getNode([0])?.clock).toBe(4860);
  expect(tree.getState().history.past).toHaveLength(steps);
  await act(async () => tree.getState().undo());

  // An undo that removes the move.
  await act(async () => tree.getState().goToMove([0, 0]));
  await setDraft(input, "82");
  await act(async () => tree.getState().undo());
  expect(tree.getState().position).toEqual([0]);
  expect(tree.getState().root.children[0].children).toHaveLength(0);
  expect(tree.getState().root.children[0].clock).toBeUndefined();
  expect(tree.getState().history.future).toHaveLength(2);

  // An undo that takes back the move's time and steps elsewhere.
  await act(async () => {
    tree.getState().setClock(4980);
    tree.getState().makeMove({ payload: "c5" });
    tree.getState().setClock(4800, [0]);
    tree.getState().goToMove([0]);
  });
  await setDraft(input, "85");
  await act(async () => tree.getState().undo());
  expect(tree.getState().position).toEqual([0, 0]);
  expect(tree.getState().root.children[0].clock).toBe(4980);
  await act(async () => tree.getState().goToMove([0]));

  // Another move now stands at the same path, without a time like the one before it.
  await act(async () => tree.getState().setClock(undefined));
  await setDraft(input, "83");
  await act(async () => {
    tree.getState().deleteMove();
    tree.getState().makeMove({ payload: "d4" });
  });
  expect(tree.getState().position).toEqual([0]);
  expect(tree.getState().currentNode().clock).toBeUndefined();

  // Another game with the same move in the same tab.
  await setDraft(input, "84");
  await act(async () => {
    tree.getState().setFen(tree.getState().root.fen);
    tree.getState().makeMove({ payload: "d4" });
  });
  expect(tree.getState().position).toEqual([0]);
  expect(tree.getState().currentNode().clock).toBeUndefined();
  expect(input.value).toBe("");
});

test("a time still being typed stays with its move when lines that transpose change places", async () => {
  tree = createTreeStore();
  // Both lines reach the same position, full FEN included, at the same depth.
  await act(async () => {
    for (const payload of ["Nf3", "Nf6", "Nc3"]) tree.getState().makeMove({ payload });
    tree.getState().goToStart();
    for (const payload of ["Nc3", "Nf6", "Nf3"]) tree.getState().makeMove({ payload });
  });
  const sans = (path: number[]) =>
    path.map((_, index) => tree.getState().getNode(path.slice(0, index + 1))?.san);
  expect(tree.getState().getNode([1, 0, 0])?.fen).toBe(tree.getState().getNode([0, 0, 0])?.fen);
  await renderPanel();
  const input = clockInput();

  await setDraft(input, "80");
  await act(async () => tree.getState().promoteVariation([1, 0, 0]));
  expect(tree.getState().position).toEqual([0, 0, 0]);
  expect(sans([0, 0, 0])).toEqual(["Nc3", "Nf6", "Nf3"]);
  expect(tree.getState().getNode([0, 0, 0])?.clock).toBe(4800);
  expect(tree.getState().getNode([1, 0, 0])?.clock).toBeUndefined();
  expect(input.value).toBe("1:20:00");

  // The line it was typed in is deleted: the other one, now in its place, takes no time.
  await act(async () => tree.getState().setClock(undefined));
  await setDraft(input, "81");
  await act(async () => tree.getState().deleteMove([0]));
  expect(sans([0, 0, 0])).toEqual(["Nf3", "Nf6", "Nc3"]);
  expect(tree.getState().getNode([0, 0, 0])?.clock).toBeUndefined();

  // An undo puts the other line under a cursor that keeps its indices.
  await act(async () => {
    tree.getState().undo();
    tree.getState().goToMove([0, 0, 0]);
    tree.getState().promoteVariation([1, 0, 0]);
    tree.getState().goToMove([0, 0, 0]);
  });
  expect(sans([0, 0, 0])).toEqual(["Nf3", "Nf6", "Nc3"]);
  await setDraft(input, "82");
  await act(async () => tree.getState().undo());
  expect(tree.getState().position).toEqual([0, 0, 0]);
  expect(sans([0, 0, 0])).toEqual(["Nc3", "Nf6", "Nf3"]);
  expect(input.value).toBe("");
  expect(tree.getState().getNode([0, 0, 0])?.clock).toBeUndefined();
  expect(tree.getState().getNode([1, 0, 0])?.clock).toBe(4920);
});

test("a time still being typed goes to its own copy of a move the tree holds twice", async () => {
  // As a PGN reads: 1. e4 e5 (1. e4 c5).
  const other = createTreeStore();
  for (const payload of ["e4", "c5"]) other.getState().makeMove({ payload });
  tree = createTreeStore();
  for (const payload of ["e4", "e5"]) tree.getState().makeMove({ payload });
  const twice = structuredClone(tree.getState().root);
  twice.children.push(structuredClone(other.getState().root.children[0]));
  tree.setState({ root: twice, position: [1] });
  expect(tree.getState().root.children.map((node) => node.san)).toEqual(["e4", "e4"]);
  await renderPanel();
  const input = clockInput();

  await setDraft(input, "80");
  await act(async () => tree.getState().goToNext());
  expect(tree.getState().currentNode().san).toBe("c5");
  expect(tree.getState().getNode([1])?.clock).toBe(4800);
  expect(tree.getState().getNode([0])?.clock).toBeUndefined();

  await setDraft(input, "79");
  await act(async () => tree.getState().makeMove({ payload: "Nf3" }));
  expect(tree.getState().getNode([1, 0])?.clock).toBe(4740);
});

test("typing minutes:seconds stores that time and shows it back the same way", async () => {
  tree = createTreeStore();
  await act(async () => {
    tree.getState().makeMove({ payload: "e4" });
  });
  await renderPanel();

  const input = clockInput();
  await act(async () => input.focus());
  await setDraft(input, "59:13");
  await pressKey(input, "Enter");
  expect(tree.getState().currentNode().clock).toBe(3553);
  expect(input.value).toBe("59:13");
  expect(input.getAttribute("aria-invalid")).not.toBe("true");
});

test("a board clock's request focuses and selects the field at its move once; a stale one is dropped", async () => {
  tree = createTreeStore();
  await act(async () => {
    tree.getState().makeMove({ payload: "e4" });
    tree.getState().setClock(5160);
    tree.getState().makeMove({ payload: "e5" });
    tree.getState().goToMove([0]);
  });
  await renderPanel();
  const input = clockInput();
  expect(document.activeElement).not.toBe(input);

  await act(async () => {
    atoms.set(clockEntryFocusFamily(PANEL_TAB), [0]);
  });
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("1:26:00");
  expect(input.selectionStart).toBe(0);
  expect(input.selectionEnd).toBe(7);
  expect(atoms.get(clockEntryFocusFamily(PANEL_TAB))).toBeNull();

  // A request for another move than the shown one is cleared without taking focus.
  await act(async () => input.blur());
  await act(async () => {
    atoms.set(clockEntryFocusFamily(PANEL_TAB), [0, 0]);
  });
  expect(document.activeElement).not.toBe(input);
  expect(atoms.get(clockEntryFocusFamily(PANEL_TAB))).toBeNull();
});

test("a repertoire's tree tab shows no clock field, a game tab of the same file does", async () => {
  tree = createTreeStore();
  tree.getState().makeMove({ payload: "e4" });
  await renderPanel();
  const file: FileMetadata = {
    type: "file",
    handle: { kind: "fileWorkspace", id: { id: "annotated-repertoire" } },
    name: "repertoire.pgn",
    numGames: 1,
    metadata: { type: "repertoire", tags: [] },
    lastModified: 1,
  };
  const owner = (gameOrigin: Tab["gameOrigin"]): Tab => ({
    value: PANEL_TAB,
    name: "Repertoire",
    type: "analysis",
    gameOrigin,
  });
  const clockLabels = () =>
    [...host.querySelectorAll("label")].filter(
      (label) => label.textContent === "Board.Annotate.Clock",
    );

  await act(async () => atoms.set(tabsAtom, [owner({ kind: "repertoireTree", file })], PANEL_TAB));
  expect(clockLabels()).toHaveLength(0);
  expect(goodButton().disabled).toBe(false);

  await act(async () =>
    atoms.set(tabsAtom, [owner({ kind: "file", gameNumber: 0, file })], PANEL_TAB),
  );
  expect(clockLabels()).toHaveLength(1);
});

test("in Read the comment editor is not editable, symbols are disabled, and clicking Edit unlocks both", async () => {
  mocks.useActualEditor = true;
  tree = createTreeStore();
  tree.getState().makeMove({ payload: "e4" });
  tree.getState().setEditMode("read");
  await renderPanel();

  const tiptap = () => host.querySelector<HTMLElement>(".tiptap")!;
  expect(tiptap().getAttribute("contenteditable")).toBe("false");
  expect(goodButton().matches(":disabled")).toBe(true);
  // Its scroll area stays focusable by keyboard: the disabled fieldset sits inside it.
  const viewport = () => tiptap().closest<HTMLElement>(".mantine-ScrollArea-viewport")!;
  expect(viewport().getAttribute("tabindex")).toBe("0");
  expect(viewport().closest("fieldset:disabled")).toBeNull();

  const lockBanner = host.querySelector<HTMLElement>("[data-read-locked]");
  expect(lockBanner).not.toBeNull();
  expect(lockBanner!.textContent).toContain("Repertoire.Mode.SwitchToEdit");

  const editButton = Array.from(lockBanner!.querySelectorAll("button")).find(
    (button) => button.textContent === "Repertoire.Mode.Edit",
  );
  expect(editButton).toBeDefined();

  await act(async () => editButton!.click());
  expect(tree.getState().editMode).toBe("edit");
  expect(host.querySelector("[data-read-locked]")).toBeNull();
  expect(goodButton().matches(":disabled")).toBe(false);
  expect(tiptap().getAttribute("contenteditable")).toBe("true");
  expect(viewport().hasAttribute("tabindex")).toBe(false);
});

test("in Read on a move played beside the repertoire the panel shows no node's annotations (row 75)", async () => {
  tree = createTreeStore();
  tree.getState().makeMove({ payload: "e4" });
  tree.getState().setComment("The anchor's comment");
  tree.getState().save();
  tree.getState().setEditMode("read");
  await renderPanel();
  expect(host.querySelector("[data-annotation-trial-move]")).toBeNull();

  await act(async () => tree.getState().makeMove({ payload: "c5" }));
  expect(host.querySelector("[data-annotation-trial-move]")?.textContent).toBe(
    "Repertoire.Mode.NotInRepertoire",
  );
  expect(host.textContent).not.toContain("The anchor's comment");
  expect(host.querySelector("button")).toBeNull();

  await act(async () => tree.getState().goToPrevious());
  expect(host.querySelector("[data-annotation-trial-move]")).toBeNull();
});

test("Tab in the clock field follows the line above the notation's focus", async () => {
  tree = createTreeStore();
  // 1.e4 e5 (1...c5): the focus is on the side line.
  tree.getState().makeMoves({ payload: ["e4", "e5"] });
  tree.getState().goToMove([0]);
  tree.getState().makeMove({ payload: "c5" });
  tree.getState().goToMove([0]);
  await renderPanel();
  const { documentId, root: moves } = tree.getState();
  await act(async () =>
    atoms.set(notationFocusFamily(PANEL_TAB), { documentId, tokens: focusTokens(moves, [0, 1]) }),
  );
  await pressKey(clockInput(), "Tab");
  expect(tree.getState().position).toEqual([0, 1]);
});
