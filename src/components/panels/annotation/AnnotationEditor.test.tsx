import { MantineProvider } from "@mantine/core";
// oxlint-disable-next-line no-restricted-imports -- tests of the comment editor
import { Editor, type JSONContent } from "@tiptap/react";
// oxlint-disable-next-line no-restricted-imports -- tests of the comment editor
import * as tiptap from "@tiptap/react";
import { Provider, createStore } from "jotai";
import { marked } from "marked";
import { EMPTY_FEN } from "chessops/fen";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useStore } from "zustand";
import { platform } from "@/platform/native";
import { TreeStateContext, VariationChooserContext } from "@/components/common/TreeStateContext";
import MoveControls from "@/components/common/MoveControls";
import { createVariationChooserStore } from "@/state/store/variationChooser";
import Comment from "@/components/common/Comment";
import FenInput from "@/components/panels/info/FenInput";
import {
  commentDialectCases,
  commentDomText,
  commentMarkedText,
  forbiddenCommentElements,
} from "@/components/common/tests/commentDialectCases";
import { assertCommentFormatting } from "@/components/common/tests/assertCommentFormatting";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import { EphemeralTabScope, WorkspaceTabScope } from "@/state/tabScope";
import { focusTokens } from "@/components/common/notationRows";
import { keyMapAtom } from "@/state/keybinds";
import { chooseVariationAtom, notationFocusFamily } from "@/state/atoms";
import { nextContinuation } from "@/state/store/tree";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { defaultTree } from "@/utils/treeReducer";
import { createCommentMarkdown } from "@/utils/commentMarkdown";
import { flattenCommentDocument } from "@/utils/commentSerializer";
import AnnotationEditor, { includeHardBreakMarks, parseNotationComment } from "./AnnotationEditor";

const i18nState = vi.hoisted(() => ({ language: "en-US" }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: i18nState.language },
    t: (key: string, options?: { next: string; previous: string }) => {
      if (i18nState.language !== "en-US") return `${i18nState.language}:${key}`;
      return key === "Board.Annotate.NavigationHint" && options
        ? `${options.next}: next move · ${options.previous}: previous move · Esc: leave editor`
        : key;
    },
  }),
}));
vi.mock("@/utils/sound", () => ({ playSound: vi.fn() }));
vi.mock("@/platform/native", () => ({ platform: vi.fn(() => "linux") }));
vi.mock("@tiptap/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tiptap/react")>();
  return {
    ...actual,
    useEditor: vi.fn(actual.useEditor),
    useEditorState: vi.fn(actual.useEditorState),
  };
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;
let store: TreeStore;
let writeComment: ReturnType<typeof vi.fn<(comment: string) => void>>;
let atoms: ReturnType<typeof createStore>;
let chooser: ReturnType<typeof createVariationChooserStore>;
const contentEditableDescriptor = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  "isContentEditable",
);

beforeEach(() => {
  vi.mocked(platform).mockReturnValue("linux");
  Object.defineProperty(HTMLElement.prototype, "isContentEditable", {
    configurable: true,
    get(this: HTMLElement) {
      return this.closest("[contenteditable]")?.getAttribute("contenteditable") === "true";
    },
  });
  installMatchMediaStub();
  installResizeObserverStub();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  atoms = createStore();
  chooser = createVariationChooserStore();
  localStorage.removeItem("keybinds");
});

afterEach(async () => {
  i18nState.language = "en-US";
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  if (contentEditableDescriptor) {
    Object.defineProperty(HTMLElement.prototype, "isContentEditable", contentEditableDescriptor);
  } else {
    Reflect.deleteProperty(HTMLElement.prototype, "isContentEditable");
  }
});

const EDITOR_TAB = "annotation-editor-test";

function CurrentFenInput() {
  const fen = useStore(store, (s) => s.currentNode().fen);
  return <FenInput currentFen={fen} />;
}

function editorTree(controls = false, fenInput = false) {
  return (
    <MantineProvider>
      <Provider store={atoms}>
        <TreeStateContext.Provider value={store}>
          <VariationChooserContext.Provider value={chooser}>
            <WorkspaceTabScope tabId={EDITOR_TAB}>
              <AnnotationEditor />
            </WorkspaceTabScope>
            {controls && (
              // The board's move controls always live in a tab.
              <EphemeralTabScope>
                <MoveControls />
              </EphemeralTabScope>
            )}
            {fenInput && <CurrentFenInput />}
          </VariationChooserContext.Provider>
        </TreeStateContext.Provider>
      </Provider>
    </MantineProvider>
  );
}

async function mount(comment: string, controls = false, fenInput = false, onFirstMove = false) {
  const initial = defaultTree();
  if (!onFirstMove) {
    initial.root.comment = comment;
  }
  store = createTreeStore(undefined, initial);
  if (onFirstMove) {
    store.getState().makeMove({ payload: "e4" });
    store.getState().setComment(comment);
  }
  const originalSetComment = store.getState().setComment;
  writeComment = vi.fn(originalSetComment);
  store.setState({ setComment: writeComment });
  await act(async () => {
    root.render(editorTree(controls, fenInput));
  });
}

async function rerender(controls = false, fenInput = false) {
  await act(async () => {
    root.render(editorTree(controls, fenInput));
  });
}

function editorElement() {
  return host.querySelector<HTMLElement & { editor: Editor }>(".tiptap")!;
}

function editor() {
  return editorElement().editor;
}

test("FenInput Empty clears root commentary and isolates editor undo and redo", async () => {
  await mount("old position commentary", false, true);
  expect(store.getState().position).toEqual([]);
  expect(editor().getText()).toBe("old position commentary");
  await act(async () =>
    editor().commands.insertContentAt(editor().state.doc.content.size - 1, " draft"),
  );
  expect(store.getState().root.comment).toBe("old position commentary draft");
  const emptyButton = Array.from(host.querySelectorAll("button")).find(
    (button) => button.textContent === "Fen.Empty",
  );
  expect(emptyButton).toBeDefined();
  await act(async () => emptyButton!.click());

  function expectEmptyPosition() {
    expect(store.getState().position).toEqual([]);
    expect(store.getState().root.fen).toBe(EMPTY_FEN);
    expect(store.getState().root.comment).toBe("");
    expect(editor().getText()).toBe("");
  }

  expectEmptyPosition();
  await act(async () => {
    editor().commands.undo();
  });
  expectEmptyPosition();
  await act(async () => {
    editor().commands.redo();
  });
  expectEmptyPosition();
});

test.each(["different FEN", "same FEN", "setState"])(
  "replacing a document at root isolates undo and redo: %s",
  async (replacement) => {
    await mount("old position commentary");
    const oldEditor = editor();
    await act(async () =>
      oldEditor.commands.insertContentAt(oldEditor.state.doc.content.size - 1, " draft"),
    );
    expect(store.getState().root.comment).toBe("old position commentary draft");
    await act(async () => {
      if (replacement === "setState") {
        const tree = defaultTree(store.getState().root.fen);
        tree.root.comment = "new document commentary";
        store.getState().setState(tree);
      } else {
        store
          .getState()
          .setFen(
            replacement === "same FEN"
              ? store.getState().root.fen
              : "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
          );
      }
    });
    const expected = replacement === "setState" ? "new document commentary" : "";
    expect(editor().getText()).toBe(expected);
    expect(store.getState().root.comment).toBe(expected);
    const installed = store.getState();
    writeComment.mockClear();
    // The editor stays the same, so its history commands must reach no old commentary.
    await act(async () => {
      editor().commands.undo();
    });
    expect(store.getState().root.comment).toBe(expected);
    expect(store.getState()).toBe(installed);
    await act(async () => {
      editor().commands.redo();
    });
    expect(editor().getText()).toBe(expected);
    expect(store.getState()).toBe(installed);
    expect(writeComment).not.toHaveBeenCalled();
    expect(editor()).toBe(oldEditor);
  },
);

test.each(["NAG", "shapes"])("%s edits retain annotation typing history", async (edit) => {
  await mount("old position commentary", false, false, edit === "NAG");
  const node = () => (edit === "NAG" ? store.getState().currentNode() : store.getState().root);
  const originalEditor = editor();
  await act(async () =>
    editor().commands.insertContentAt(editor().state.doc.content.size - 1, " draft"),
  );
  await act(async () => {
    if (edit === "NAG") store.getState().setAnnotation("!");
    else store.getState().setShapes([{ orig: "e2", dest: "e4", brush: "green" }]);
  });
  expect(editor()).toBe(originalEditor);
  await act(async () => {
    expect(editor().commands.undo()).toBe(true);
  });
  expect(node().comment).toBe("old position commentary");
  expect(editor().getText()).toBe("old position commentary");
  expect(edit === "NAG" ? node().nags.length : node().shapes.length).toBe(1);
});

async function focusEditor() {
  await act(async () => editor().view.focus());
}

async function flushFocusFrames() {
  await act(async () => {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
  });
}

async function press(
  key: string,
  code: string,
  shiftKey = false,
  target: HTMLElement = editorElement(),
) {
  const previousPosition = store.getState().position.join();
  const event = new KeyboardEvent("keydown", {
    key,
    code,
    shiftKey,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => {
    target.dispatchEvent(event);
    target.dispatchEvent(new KeyboardEvent("keyup", { key, code, shiftKey, bubbles: true }));
  });
  if (store.getState().position.join() !== previousPosition) {
    await act(async () => {
      await vi.waitFor(() => {
        if (!editor().isFocused) throw new Error("editor focus is still pending");
      });
    });
  }
  return event;
}

async function addLine() {
  await act(async () => {
    expect(store.getState().makeMoves({ payload: ["e4"] }).success).toBe(true);
    store.getState().setComment("first");
    expect(store.getState().makeMoves({ payload: ["e5"] }).success).toBe(true);
    store.getState().setComment("second");
    store.getState().goToPrevious();
    expect(store.getState().makeMoves({ payload: ["c5"] }).success).toBe(true);
    store.getState().setComment("side line");
    store.getState().goToPrevious();
  });
}

test("editor navigation follows child zero, retains focus, appends and isolates undo", async () => {
  await mount("", true);
  await addLine();
  await act(async () => atoms.set(chooseVariationAtom, true));
  await focusEditor();
  await act(async () =>
    editor().commands.insertContentAt(editor().state.doc.content.size - 1, " draft"),
  );
  expect((await press("Tab", "Tab")).defaultPrevented).toBe(true);
  expect(store.getState().position).toEqual([0, 0]);
  expect(chooser.getState().choice).toBeNull();
  expect(document.activeElement).toBe(editorElement());
  expect(editor().state.selection.from).toBe(editor().state.doc.content.size - 1);
  expect(editor().commands.undo()).toBe(false);
  await act(async () => editor().commands.insertContent(" appended"));
  expect(store.getState().currentNode().comment).toBe("second appended");
  await press("Tab", "Tab", true);
  expect(store.getState().position).toEqual([0]);
  expect(document.activeElement).toBe(editorElement());
  expect(editor().getText()).toBe("first draft");
  expect(editor().state.selection.from).toBe(editor().state.doc.content.size - 1);
});

test("editor navigation follows the line above the notation's focus", async () => {
  await mount("", true);
  await act(async () => {
    for (const payload of ["e4", "d4"]) {
      store.getState().goToStart();
      store.getState().makeMove({ payload });
    }
    store.getState().goToStart();
    const { documentId, root: tree } = store.getState();
    atoms.set(notationFocusFamily(EDITOR_TAB), { documentId, tokens: focusTokens(tree, [1]) });
  });
  await focusEditor();
  await press("Tab", "Tab");
  expect(store.getState().position).toEqual([1]);
});

test("editor navigation stays at root and at a transposed leaf with a continuation elsewhere", async () => {
  await mount("");
  await focusEditor();
  await press("Tab", "Tab", true);
  expect(store.getState().position).toEqual([]);
  expect(document.activeElement).toBe(editorElement());
  await act(async () => {
    expect(store.getState().makeMoves({ payload: ["Nf3", "Nf6", "g3", "g6", "Bg2"] }).success).toBe(
      true,
    );
    store.getState().goToStart();
    expect(store.getState().makeMoves({ payload: ["g3", "g6", "Nf3", "Nf6"] }).success).toBe(true);
  });
  expect(store.getState().currentNode().children).toEqual([]);
  expect(nextContinuation(store.getState())).not.toBeNull();
  expect(nextContinuation(store.getState())?.path).toEqual([0, 0, 0, 0]);
  await focusEditor();
  await press("Tab", "Tab");
  expect(store.getState().position).toEqual([1, 0, 0, 0]);
  expect(document.activeElement).toBe(editorElement());
});

test("ordinary line-end navigation keeps focus", async () => {
  await mount("");
  expect(nextContinuation(store.getState())).toBeNull();
  await focusEditor();
  await press("Tab", "Tab");
  expect(store.getState().position).toEqual([]);
  expect(document.activeElement).toBe(editorElement());
});

test("live bindings and hint are scoped to the focused editor and Escape leaves it", async () => {
  await mount("");
  await addLine();
  const hint = () => document.getElementById(editorElement().getAttribute("aria-describedby")!);
  expect(hint()?.hidden).toBe(true);
  await focusEditor();
  expect(hint()?.hidden).toBe(false);
  expect(hint()?.textContent).toContain(
    "Tab: next move · Shift+Tab: previous move · Esc: leave editor",
  );
  await act(async () =>
    atoms.set(keyMapAtom, {
      ...atoms.get(keyMapAtom),
      ANNOTATION_NEXT_MOVE: { name: "Next", keys: "n" },
      ANNOTATION_PREVIOUS_MOVE: { name: "Previous", keys: "p" },
    }),
  );
  expect(hint()?.hidden).toBe(false);
  expect(hint()?.textContent).toContain("n: next move · p: previous move");
  await press("n", "KeyN");
  expect(store.getState().position).toEqual([0, 0]);
  await press("p", "KeyP");
  expect(store.getState().position).toEqual([0]);
  await press("Escape", "Escape");
  expect(document.activeElement).not.toBe(editorElement());
  expect(hint()?.hidden).toBe(true);
});

test("the comment editor has an accessible name and a described navigation hint", async () => {
  await mount("");
  expect(editorElement().getAttribute("aria-label")).toBe("Board.Annotate.Comment");
  // aria-label and aria-multiline are allowed on the contenteditable only with role="textbox".
  expect(editorElement().getAttribute("role")).toBe("textbox");
  expect(editorElement().getAttribute("aria-multiline")).toBe("true");
  const hint = document.getElementById(editorElement().getAttribute("aria-describedby")!);
  expect(hint).not.toBeNull();
  expect(hint?.textContent).toContain("next move");
});

test("changing the locale rebuilds the editor name and placeholder", async () => {
  await mount("");
  expect(editorElement().getAttribute("aria-label")).toBe("Board.Annotate.Comment");
  i18nState.language = "de-DE";
  await rerender();
  expect(editorElement().getAttribute("aria-label")).toBe("de-DE:Board.Annotate.Comment");
  expect(editorElement().querySelector("p")?.getAttribute("data-placeholder")).toBe(
    "de-DE:Board.Annotate.WriteHere",
  );
  i18nState.language = "en-US";
});

test("the focused hint formats live keymaps for macOS", async () => {
  vi.mocked(platform).mockReturnValue("macos");
  await mount("");
  await act(async () =>
    atoms.set(keyMapAtom, {
      ...atoms.get(keyMapAtom),
      ANNOTATION_NEXT_MOVE: { name: "Next", keys: "meta+alt+n" },
      ANNOTATION_PREVIOUS_MOVE: { name: "Previous", keys: "ctrl+shift+p" },
    }),
  );
  await focusEditor();
  expect(host.textContent).toContain("⌘+⌥+n: next move · ⌃+⇧+p: previous move · Esc: leave editor");
});

test("Escape enables the board hotkey on the very next key press", async () => {
  await mount("", true);
  await addLine();
  await act(async () => atoms.set(chooseVariationAtom, false));
  await focusEditor();
  await act(async () => {
    editorElement().dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        bubbles: true,
      }),
    );
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowRight",
        code: "ArrowRight",
        bubbles: true,
      }),
    );
    document.dispatchEvent(
      new KeyboardEvent("keyup", { key: "Escape", code: "Escape", bubbles: true }),
    );
    document.dispatchEvent(
      new KeyboardEvent("keyup", { key: "ArrowRight", code: "ArrowRight", bubbles: true }),
    );
  });
  expect(store.getState().position).toEqual([0, 0]);
  expect(document.activeElement).not.toBe(editorElement());
});

test("navigation keys outside the editor are inert and external navigation does not steal focus", async () => {
  await mount("");
  await addLine();
  const outside = host.querySelector("button")!;
  outside.focus();
  expect((await press("Tab", "Tab", false, outside)).defaultPrevented).toBe(false);
  expect((await press("Tab", "Tab", true, outside)).defaultPrevented).toBe(false);
  expect((await press("Escape", "Escape", false, outside)).defaultPrevented).toBe(false);
  expect(document.activeElement).toBe(outside);
  expect(store.getState().position).toEqual([0]);
  await act(async () => store.getState().goToNext());
  await flushFocusFrames();
  expect(document.activeElement).toBe(outside);
  expect(editor().isFocused).toBe(false);
});

test("refused practice navigation does not leave a pending editor focus", async () => {
  await mount("");
  await addLine();
  await act(async () => store.getState().setPracticePath([0]));
  await focusEditor();
  await press("Tab", "Tab");
  expect(store.getState().position).toEqual([0]);
  const outside = host.querySelector("button")!;
  outside.focus();
  await act(async () => store.getState().goToPrevious());
  await flushFocusFrames();
  expect(document.activeElement).toBe(outside);
  await act(async () => store.getState().goToNext());
  await flushFocusFrames();
  expect(store.getState().position).toEqual([0]);
  expect(document.activeElement).toBe(outside);
  expect(editor().isFocused).toBe(false);
});

function observeSetContent() {
  // Tiptap creates a command facade on each getter call. Observe the same facade
  // that the component will receive, so an unexpected sync is actually counted.
  const commands = editor().commands;
  const facade = vi.spyOn(editor(), "commands", "get").mockReturnValue(commands);
  const setContent = vi.spyOn(commands, "setContent");
  return {
    setContent,
    restore: () => {
      setContent.mockRestore();
      facade.mockRestore();
    },
  };
}

function observeInitialContent() {
  const getCommands = Object.getOwnPropertyDescriptor(Editor.prototype, "commands")!.get!;
  const setContent = vi.fn();
  vi.spyOn(Editor.prototype, "commands", "get").mockImplementation(function (this: Editor) {
    const commands: Editor["commands"] = getCommands.call(this);
    return {
      ...commands,
      setContent: (...args: Parameters<Editor["commands"]["setContent"]>) => {
        setContent(...args);
        return commands.setContent(...args);
      },
    };
  });
  return setContent;
}

test.each(["", "**x**", "&nbsp;", "a  \nb"])(
  "opening %j uses the editor load without a sync transaction",
  async (source) => {
    const setContent = observeInitialContent();
    await mount(source);
    expect(setContent).not.toHaveBeenCalled();
    expect(writeComment).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')).toBeNull();
  },
);

test("an empty editor shows its translated placeholder and excludes block extensions", async () => {
  await mount("");
  expect(editorElement().querySelector("p")?.getAttribute("data-placeholder")).toBe(
    "Board.Annotate.WriteHere",
  );
  expect(Object.keys(editor().schema.nodes).sort()).toEqual([
    "doc",
    "hardBreak",
    "paragraph",
    "text",
  ]);
  const names = editor().extensionManager.extensions.map((extension) => extension.name);
  expect(names).toContain("commentEscape");
  expect(names).not.toContain("listKeymap");
});

test("an editor made while the repertoire is in Read is read-only from the start", async () => {
  store = createTreeStore(undefined, defaultTree());
  store.getState().makeMove({ payload: "e4" });
  store.getState().setComment("A note");
  store.getState().setEditMode("read");
  vi.mocked(tiptap.useEditor).mockClear();
  await rerender();
  // Created read-only, not made read-only afterwards: a focus asked for on creation finds nothing
  // to edit.
  expect(vi.mocked(tiptap.useEditor).mock.calls[0][0]).toMatchObject({ editable: false });
  expect(editorElement().getAttribute("contenteditable")).toBe("false");
});

test("switching between Read and Edit writes no comment", async () => {
  await mount("A **stored** note", false, false, true);
  await act(async () => {
    store.getState().setEditMode("read");
  });
  expect(editorElement().getAttribute("contenteditable")).toBe("false");
  await act(async () => {
    store.getState().setEditMode("edit");
  });
  expect(editorElement().getAttribute("contenteditable")).toBe("true");
  expect(writeComment).not.toHaveBeenCalled();
});

test("the panel can render while the editor is unavailable", async () => {
  const useEditor = vi.mocked(tiptap.useEditor);
  const implementation = useEditor.getMockImplementation()!;
  useEditor.mockReturnValue(null as unknown as Editor);
  try {
    await mount("stored comment");
    expect(writeComment).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')).toBeNull();
  } finally {
    useEditor.mockImplementation(implementation);
  }
});

test("typing a URL autolinks it without opening it when clicked", async () => {
  await mount("");
  await act(async () => editor().commands.insertContent("https://x.y "));
  const anchor = editorElement().querySelector("a")!;
  expect(anchor.getAttribute("href")).toBe("https://x.y");
  const open = vi.spyOn(window, "open").mockImplementation(() => null);
  const event = new MouseEvent("click", { button: 0 });
  Object.defineProperty(event, "target", { value: anchor });
  await act(async () => {
    editor().view.someProp("handleClick", (handler) => handler(editor().view, 2, event));
  });
  expect(open).not.toHaveBeenCalled();
});

async function enterLink(address: string) {
  await mount("word");
  await act(async () => editor().commands.selectAll());
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="RichText.Link"]')!.click(),
  );
  const input = await vi.waitFor(() => {
    const found = document.querySelector<HTMLInputElement>('input[type="url"]');
    if (!found) throw new Error("the link dialog is not open yet");
    return found;
  });
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, address);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

test.each([
  ["www.chess.com", "https://www.chess.com"],
  ["lichess.org/study/abc", "https://lichess.org/study/abc"],
  ["lichess.org:443/study", "https://lichess.org:443/study"],
  ["lichess.org/@/user", "https://lichess.org/@/user"],
  ["x.y?mail=a@b", "https://x.y?mail=a@b"],
  ["user@x.y/a", "https://user@x.y/a"],
  ["x.y/a@b", "https://x.y/a@b"],
  // The browser removes only plain spaces around an address.
  ["\u00a0https://x.y\u00a0", "https://x.y"],
  ["x.y//a", "https://x.y//a"],
  ["//lichess.org", "https://lichess.org"],
  ["https://x.y/a b", "https://x.y/a%20b"],
  ["https://x.y/<a>\\b", "https://x.y/%3Ca%3E%5Cb"],
  ["info@chess.test", "mailto:info@chess.test"],
  ["https://x.y/a?b=1&copy=2#c", "https://x.y/a?b=1&copy=2#c"],
  ["http://x.y", "http://x.y"],
  ["mailto:x@y.test", "mailto:x@y.test"],
])("the link button stores %s as %s", async (entered, stored) => {
  await enterLink(entered);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(store.getState().currentNode().comment).toBe(`[word](${stored})`);
  await reloadSavedComment();
  expect(editorElement().querySelector("a")!.getAttribute("href")).toBe(stored);
});

test.each(["ftp://x.y", "javascript:alert(1)", "\u00a0", "/study", "///study", "?a", "#a"])(
  "the link button takes no address the notation would refuse: %j",
  async (entered) => {
    await enterLink(entered);
    expect(editorElement().querySelector("a")).toBeNull();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(store.getState().currentNode().comment).toBe("word");
  },
);

test.each([
  ["www.chess.com ", "https://www.chess.com", "[www.chess.com](https://www.chess.com) "],
  [
    "lichess.org/study/abc ",
    "https://lichess.org/study/abc",
    "[lichess.org/study/abc](https://lichess.org/study/abc) ",
  ],
  ["info@chess.com ", "mailto:info@chess.com", "[info@chess.com](mailto:info@chess.com) "],
  ["ftp://x.test ", undefined, "ftp\\://x.test "],
  ["https://x.test/a\\_b ", undefined, "https\\://x.test/a\\\\\\_b "],
  ["localhost ", undefined, "localhost "],
])("typing %j links it to %s and saves", async (typed, href, stored) => {
  await mount("");
  await act(async () => editor().commands.insertContent(typed));
  expect(editorElement().querySelector("a")?.getAttribute("href")).toBe(href);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(store.getState().currentNode().comment).toBe(stored);
});

test.each([
  ['<a href="ftp://x.y">there</a>', undefined],
  ['<a href="/study">there</a>', undefined],
  ['<a href="https://x.y/a b">there</a>', undefined],
  ['<a href="https://x.y">there</a>', "https://x.y"],
])("a pasted link arrives as one the comment can hold, or as text: %s", async (html, href) => {
  await mount("");
  await act(async () => {
    editor().view.pasteHTML(html, new Event("paste") as ClipboardEvent);
  });
  expect(editor().getText()).toBe("there");
  expect(editorElement().querySelector("a")?.getAttribute("href")).toBe(href);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(store.getState().currentNode().comment).toBe(href ? `[there](${href})` : "there");
});

test.each([
  ["https://x.test/a", "https://x.test/a", "[https://x.test/a](https://x.test/a)"],
  ["ftp://x.test/a", undefined, "ftp\\://x.test/a"],
  ["https://x.test/a\\_b", undefined, "https\\://x.test/a\\\\\\_b"],
])("pasting the text %s into a comment saves it", async (pasted, href, stored) => {
  await mount("");
  await act(async () => {
    editor().view.pasteText(pasted, new Event("paste") as ClipboardEvent);
    // The paste rules run after the paste itself.
    await new Promise((resolve) => setTimeout(resolve));
  });
  expect(editor().getText()).toBe(pasted);
  expect(editorElement().querySelector("a")?.getAttribute("href")).toBe(href);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(store.getState().currentNode().comment).toBe(stored);
});

test.each([
  ["https://x.test/a", "[word](https://x.test/a)"],
  ["ftp://x.test/a", "ftp\\://x.test/a"],
  ["https://x.test/a\\_b", "https\\://x.test/a\\\\\\_b"],
])("pasting %s over a word saves the comment", async (pasted, stored) => {
  await mount("word");
  await act(async () => editor().commands.selectAll());
  await act(async () => {
    editor().view.pasteText(pasted, new Event("paste") as ClipboardEvent);
  });
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(store.getState().currentNode().comment).toBe(stored);
});

test("sync requires agreement from the editor and notation adapters", async () => {
  const setContent = observeInitialContent();
  const source = "[draft](ftp://x.y)";
  await mount(source);
  expect(setContent).toHaveBeenCalledExactlyOnceWith(source, {
    contentType: "markdown",
    emitUpdate: false,
  });
  expect(writeComment).not.toHaveBeenCalled();
  expect(store.getState().currentNode().comment).toBe(source);
});

test("replacing the position's board clears its refused draft even with the same stored comment", async () => {
  await mount("stored comment");
  await act(async () =>
    editor().commands.setContent(
      draftDocument([{ text: "draft", marks: [link("https://x.y", "")] }]),
    ),
  );
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("Board.Annotate.SaveFailed");
  const { setContent } = observeSetContent();
  await act(async () => {
    const root = store.getState().root;
    store.setState({ root: { ...root, fen: root.fen.replace(" w ", " b ") } });
  });
  expect(setContent).toHaveBeenCalledExactlyOnceWith("stored comment", {
    contentType: "markdown",
    emitUpdate: false,
  });
  expect(editor().getText()).toBe("stored comment");
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(writeComment).not.toHaveBeenCalled();
});

test.each([
  { type: "text", text: "plain" },
  { type: "paragraph", content: [{ type: "hardBreak" }] },
  [{ type: "text", text: "plain" }],
])("the hard-break load helper leaves non-mark parse results intact: %j", (parsed) => {
  expect(includeHardBreakMarks(parsed)).toBe(parsed);
});

test.each([undefined, []])(
  "the hard-break load helper accepts empty mark content: %j",
  (content) => {
    expect(includeHardBreakMarks({ mark: "bold", content })).toEqual({ mark: "bold", content: [] });
  },
);

test("the hard-break load helper preserves existing marks and applies enclosing attributes recursively", () => {
  const parsed = {
    mark: "link",
    attrs: { href: "https://x.y", title: "title" },
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "a", marks: [{ type: "bold" }] },
          { type: "hardBreak", marks: [{ type: "strike" }] },
          { type: "hardBreak" },
        ],
      },
    ],
  };
  const before = structuredClone(parsed);
  expect(includeHardBreakMarks(parsed)).toEqual({
    ...parsed,
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "a", marks: [{ type: "bold" }] },
          { type: "hardBreak", marks: [{ type: "strike" }, link("https://x.y", "title")] },
          { type: "hardBreak", marks: [link("https://x.y", "title")] },
        ],
      },
    ],
  });
  expect(includeHardBreakMarks({ mark: "underline", content: [{ type: "hardBreak" }] })).toEqual({
    mark: "underline",
    content: [{ type: "hardBreak", marks: [{ type: "underline" }] }],
  });
  expect(parsed).toEqual(before);
});

test.each(["http://x.y", "https://x.y", "HTTPS://x.y", "mailto:x@y.test"])(
  "the notation adapter keeps allowed link text and attributes: %s",
  (href) => {
    const source = `[x](${href} "title")`;
    expect(flattenCommentDocument(parseNotationComment(source))).toEqual(
      expectedFormatting([{ text: "x", marks: [link(href, "title")] }]),
    );
  },
);

test.each(["ftp://x.y", "xhttps://x.y", "/relative", "javascript:alert(1)"])(
  "the notation adapter renders the entire source of a disallowed link: %s",
  (href) => {
    const source = `[**x**](${href})`;
    expect(flattenCommentDocument(parseNotationComment(`++${source}++`))).toEqual(
      expectedFormatting([{ text: source, marks: [underline] }]),
    );
  },
);

test("keeps inline controls and removes every block control", async () => {
  await mount("59. Olvidé mi preparación.");

  const labels = [...host.querySelectorAll("button")].map((button) =>
    button.getAttribute("aria-label"),
  );
  expect(labels).toEqual([
    "RichText.Bold",
    "RichText.Italic",
    "RichText.Underline",
    "RichText.Strike",
    "RichText.ClearFormatting",
    "RichText.Link",
    "RichText.RemoveLink",
    "Board.Annotate.Diagram",
  ]);
  expect(
    editor()
      .getJSON()
      .content?.map((node) => node.type),
  ).toEqual(["paragraph"]);
  expect(editorElement().querySelector(forbiddenCommentElements)).toBeNull();
  expect(writeComment).not.toHaveBeenCalled();
});

test.each(commentDialectCases)(
  "loads without writing and preserves text on edit while syntax may normalize: $name",
  async ({ input, edited, text, formatting, absent }) => {
    await mount(input);

    expect(writeComment).not.toHaveBeenCalled();
    expect(store.getState().currentNode().comment).toBe(input);
    expect(editor().markdown!.instance.lexer(input)).toEqual(createCommentMarkdown().lexer(input));
    expect(editorElement().querySelector(forbiddenCommentElements)).toBeNull();
    expect(commentDomText(editorElement())).toBe(text);
    const fixture = { text, formatting, absent };
    assertCommentFormatting(editorElement(), fixture, "editor");
    await act(async () => {
      const end = editor().state.doc.content.size - 1;
      // Append an unformatted edit, independently of the preceding text's marks.
      editor().view.dispatch(editor().state.tr.insert(end, editor().schema.text("!", [])));
    });
    const expected = edited ?? input + "!";
    expect(writeComment).toHaveBeenCalledExactlyOnceWith(expected);
    expect(store.getState().currentNode().comment).toBe(expected);
    await act(async () => {
      editor().commands.setContent(expected, { emitUpdate: false, contentType: "markdown" });
    });
    expect(commentDomText(editorElement())).toBe(text + "!");
    assertCommentFormatting(editorElement(), fixture, "editor");
    const readerHost = document.createElement("div");
    const readerRoot = createRoot(readerHost);
    try {
      await act(async () =>
        readerRoot.render(
          <MantineProvider>
            <div data-comment-reader>
              <Comment comment={expected} />
            </div>
          </MantineProvider>,
        ),
      );
      const readerContent = readerHost.querySelector("[data-comment-reader]")!;
      expect(commentDomText(readerContent)).toBe(text + "!");
      assertCommentFormatting(readerContent, fixture, "reader");
    } finally {
      await act(async () => readerRoot.unmount());
    }
  },
);

test.each([
  ["1. ", "1. "],
  ["# ", "# "],
  ["> ", "> "],
  ["- ", "- "],
  ["---", "---"],
  ["```", "```"],
  ["`x`", "`x`"],
])("typing %j stays paragraph text and saves the literal markers", async (marker, source) => {
  await mount("seed");
  await act(async () => {
    editor().commands.clearContent(false);
  });
  expect(writeComment).not.toHaveBeenCalled();
  // Exercise ProseMirror's text-input handlers so enabled input rules would transform markers.
  await act(async () => {
    const view = editor().view;
    for (const character of marker + "typed text") {
      const { from, to } = view.state.selection;
      let handled = false;
      view.someProp("handleTextInput", (handler) => {
        handled =
          handler(view, from, to, character, () =>
            view.state.tr.insertText(character, from, to),
          ) === true;
        return handled;
      });
      if (!handled) view.dispatch(view.state.tr.insertText(character, from, to));
    }
  });

  expect(
    editor()
      .getJSON()
      .content?.map((node) => node.type),
  ).toEqual(["paragraph"]);
  expect(editorElement().querySelector(forbiddenCommentElements)).toBeNull();
  expect(editorElement().textContent).toBe(marker + "typed text");
  expect(store.getState().currentNode().comment).toBe(source + "typed text");
});

function registeredCounts(instance: typeof marked) {
  return {
    inline: instance.defaults.extensions?.inline?.length ?? 0,
    block: instance.defaults.extensions?.block?.length ?? 0,
  };
}

async function reloadSavedComment() {
  const saved = store.getState().currentNode().comment;
  await act(async () =>
    editor().commands.setContent(saved, { emitUpdate: false, contentType: "markdown" }),
  );
  return saved;
}

test("A: Enter authors an empty paragraph without adding visible entity text", async () => {
  await mount("x");
  await act(async () => {
    editor().commands.setTextSelection(2);
    editor().commands.keyboardShortcut("Enter");
  });
  expect(editor().getJSON().content).toHaveLength(2);
  expect(store.getState().currentNode().comment).toBe("x");
  await reloadSavedComment();
  expect(commentDomText(editorElement())).toBe("x");
});

test("A: consecutive empty paragraphs normalize without writing a sentinel", async () => {
  await mount("x");
  await act(async () => {
    editor().commands.setTextSelection(2);
    editor().commands.keyboardShortcut("Enter");
    editor().commands.keyboardShortcut("Enter");
    editor().commands.insertContent("y");
  });
  expect(await reloadSavedComment()).toBe("x\n\ny");
  expect(commentDomText(editorElement())).toBe("x\n\ny");
  await act(async () => editor().commands.clearContent());
  expect(store.getState().currentNode().comment).toBe("");
});

test.each(["&nbsp;", "&nbsp;  \n&nbsp;", "&nbsp;\n\n&nbsp;", "&amp;  \n&#160;"])(
  "B: deleting the final edit preserves entity text and boundaries in %j",
  async (source) => {
    await mount(source + "!");
    await act(async () => {
      const end = editor().state.doc.content.size - 1;
      editor().view.dispatch(editor().state.tr.delete(end - 1, end));
    });
    expect(writeComment).toHaveBeenCalledExactlyOnceWith(source);
    await reloadSavedComment();
    expect(commentDomText(editorElement())).toBe(source.replace(/  \n/g, "\n"));
  },
);

test.each([`a "b"`, String.raw`a \ "b" 'c' (d)`, "line one\nline two"])(
  "C: editing a titled link preserves its title %j on reload",
  async (title) => {
    const escaped = title.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    await mount(`[x](https://x.y "${escaped}")`);
    expect(editorElement().querySelector("a")?.getAttribute("title")).toBe(title);
    await act(async () => {
      editor().view.dispatch(editor().state.tr.insert(2, editor().schema.text("!", [])));
    });
    expect(await reloadSavedComment()).toBe(`[x](https://x.y "${escaped}")!`);
    expect(commentDomText(editorElement())).toBe("x!");
    expect(editorElement().querySelector("a")?.getAttribute("title")).toBe(title);
  },
);

test("B: typed entity text survives saving and reloading beside a hard break", async () => {
  await mount("");
  await act(async () => {
    editor().commands.insertContent("&nbsp;");
    editor().commands.keyboardShortcut("Shift-Enter");
    editor().commands.insertContent("&amp;");
  });
  expect(await reloadSavedComment()).toBe("&nbsp;  \n&amp;");
  expect(commentDomText(editorElement())).toBe("&nbsp;\n&amp;");
});

test.each([
  {
    name: "list marker after a break",
    parts: ["Main idea", "\n", "1. e4 e5 2. Nf3"],
    saved: "Main idea  \n1\\. e4 e5 2. Nf3",
  },
  { name: "bullet after a break", parts: ["Main idea", "\n", "- a"], saved: "Main idea  \n\\- a" },
  {
    name: "heading marker after a break",
    parts: ["Main idea", "\n", "# h"],
    saved: "Main idea  \n\\# h",
  },
  {
    name: "thematic break after a break",
    parts: ["Main idea", "\n", "---"],
    saved: "Main idea  \n\\---",
  },
  { name: "e-mail address", parts: ["Write to foo@bar.com"], saved: "Write to foo\\@bar.com" },
  {
    name: "space before a break",
    parts: ["Main idea ", "\n", "1.e4 e5 is best"],
    saved: "Main idea \\\n1\\.e4 e5 is best",
  },
  {
    name: "blank line",
    parts: ["Main idea", "\n", "\n", "Second thought"],
    saved: "Main idea  \n\\\nSecond thought",
  },
  { name: "trailing break", parts: ["Line", "\n"], saved: "Line" },
])("C: typing a $name saves every keystroke and reloads it", async ({ parts, saved }) => {
  await mount("");
  for (const part of parts) {
    for (const character of Array.from(part)) {
      await act(async () => {
        if (character === "\n") editor().commands.keyboardShortcut("Shift-Enter");
        else editor().commands.insertContent(character);
      });
      expect(host.querySelector('[role="alert"]')).toBeNull();
    }
  }
  const typed = commentDomText(editorElement());
  expect(await reloadSavedComment()).toBe(saved);
  expect(commentDomText(editorElement())).toBe(typed.replace(/\n+$/u, ""));
  expect(editorElement().querySelector("a")).toBeNull();
});

test("C: a break typed before an existing comment saves later edits", async () => {
  await mount("Old text");
  await act(async () => {
    editor().commands.setTextSelection(1);
    editor().commands.keyboardShortcut("Shift-Enter");
  });
  await act(async () =>
    editor().commands.insertContentAt(editor().state.doc.content.size - 1, " more"),
  );
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(await reloadSavedComment()).toBe("\\\nOld text more");
  expect(commentDomText(editorElement())).toBe("\nOld text more");
});

test.each([
  { mark: "bold", selector: "strong", delimiter: "**" },
  { mark: "italic", selector: "em", delimiter: "*" },
  { mark: "strike", selector: "s", delimiter: "~~" },
])(
  "C: $mark over a word and the break after or before it keeps the mark and the break",
  async ({ mark, selector, delimiter }) => {
    for (const { from, to, saved } of [
      { from: 1, to: 4, saved: `${delimiter}ab${delimiter}  \ncd` },
      { from: 3, to: 6, saved: `ab  \n${delimiter}cd${delimiter}` },
    ]) {
      await mount("ab");
      await act(async () => {
        editor().commands.setTextSelection(3);
        editor().commands.keyboardShortcut("Shift-Enter");
        editor().commands.insertContent("cd");
        editor().commands.setTextSelection({ from, to });
        editor().commands.setMark(mark);
      });
      expect(host.querySelector('[role="alert"]')).toBeNull();
      expect(await reloadSavedComment()).toBe(saved);
      expect(commentMarkedText(editorElement(), selector)).toBe(from === 1 ? "ab" : "cd");
    }
  },
);

test.each([
  { from: 1, to: 4, saved: "[ab](https://x.y)  \ncd", linked: "ab" },
  { from: 3, to: 6, saved: "ab[  \ncd](https://x.y)", linked: "cd" },
])(
  "C: a link over a word and the break around it saves $saved",
  async ({ from, to, saved, linked }) => {
    await mount("ab");
    await act(async () => {
      editor().commands.setTextSelection(3);
      editor().commands.keyboardShortcut("Shift-Enter");
      editor().commands.insertContent("cd");
      editor().commands.setTextSelection({ from, to });
      editor().commands.setLink({ href: "https://x.y" });
    });
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(await reloadSavedComment()).toBe(saved);
    expect(commentMarkedText(editorElement(), "a")).toBe(linked);
  },
);

test("C: inserting an address in one chunk saves it as plain text", async () => {
  await mount("Main idea.");
  await act(async () =>
    editor().commands.insertContentAt(
      editor().state.doc.content.size - 1,
      " mail foo@bar.com then Nf3",
    ),
  );
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(await reloadSavedComment()).toBe("Main idea. mail foo\\@bar.com then Nf3");
  expect(editorElement().querySelector("a")).toBeNull();
});

test.each([
  { mark: "underline", selector: "u", delimiter: "++" },
  { mark: "bold", selector: "strong", delimiter: "**" },
  { mark: "italic", selector: "em", delimiter: "*" },
  { mark: "strike", selector: "s", delimiter: "~~" },
])(
  "D: authored $mark keeps text and coverage at whitespace edges",
  async ({ mark, selector, delimiter }) => {
    await mount(" x ");
    await act(async () => {
      editor().commands.setTextSelection({ from: 1, to: 4 });
      editor().commands.setMark(mark);
    });
    expect(await reloadSavedComment()).toBe(` ${delimiter}x${delimiter} `);
    expect(commentDomText(editorElement())).toBe(" x ");
    expect(commentMarkedText(editorElement(), selector)).toBe("x");
  },
);

test.each(["hard", "soft"])(
  "D: authored underline closes and reopens across a %s break",
  async (kind) => {
    await mount(kind === "soft" ? "a\nb" : "ab");
    if (kind === "hard") {
      await act(async () => {
        editor().commands.setTextSelection(2);
        editor().commands.keyboardShortcut("Shift-Enter");
      });
    }
    await act(async () => {
      editor().commands.selectAll();
      editor().commands.toggleUnderline();
    });
    const saved = await reloadSavedComment();
    expect(saved).toBe(`++a++${kind === "hard" ? "  " : ""}\n++b++`);
    expect(commentDomText(editorElement())).toBe("a\nb");
    expect(commentMarkedText(editorElement(), "u")).toBe("ab");
  },
);

test.each([
  { input: "**a\nb**", expected: "**++a++\n++b++**", selector: "u strong" },
  { input: "*a\nb*", expected: "*++a++\n++b++*", selector: "u em" },
  { input: "~~a\nb~~", expected: "~~++a++\n++b++~~", selector: "u s" },
  {
    input: "[a\nb](https://x.y)",
    expected: "[++a++\n++b++](https://x.y)",
    selector: "u a",
  },
])(
  "D: authored underline preserves nested formatting across lines in $input",
  async ({ input, expected, selector }) => {
    await mount(input);
    await act(async () => {
      editor().commands.selectAll();
      editor().commands.toggleUnderline();
    });
    expect(await reloadSavedComment()).toBe(expected);
    expect(commentDomText(editorElement())).toBe("a\nb");
    expect(commentMarkedText(editorElement(), selector)).toBe("ab");
  },
);

test.each(["a   b"])(
  "D: an unrepresentable authored underline preserves %j without generated delimiters",
  async (text) => {
    await mount(text);
    await act(async () => {
      editor().commands.setTextSelection({ from: 2, to: 5 });
      editor().commands.toggleUnderline();
    });
    expect(await reloadSavedComment()).toBe(text);
    expect(commentDomText(editorElement())).toBe(text);
    expect(editorElement().querySelector("u")).toBeNull();
  },
);

type Span = { text: string; marks?: NonNullable<JSONContent["marks"]>; hardBreak?: boolean };
const underline = { type: "underline" };
const link = (href: string, title: string | null = null) => ({
  type: "link",
  attrs: { href, title },
});

function draftDocument(spans: Span[]): JSONContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: spans.map(({ text, marks, hardBreak }) => ({
          type: hardBreak ? "hardBreak" : "text",
          ...(hardBreak ? {} : { text }),
          marks,
        })),
      },
    ],
  };
}

function expectedFormatting(spans: Span[]) {
  return {
    text: spans.map((span) => span.text).join(""),
    marks: spans.flatMap((span) =>
      Array.from(span.text, () =>
        (span.marks ?? [])
          .map((mark) =>
            mark.type === "link"
              ? JSON.stringify(["link", mark.attrs!.href, mark.attrs!.title ?? null])
              : mark.type,
          )
          .sort(),
      ),
    ),
  };
}

// Read the actual rendered Comment, including whitespace and marks on br nodes.
function readerFormatting(element: Element) {
  const spans: Span[] = [];
  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE || (node instanceof Element && node.tagName === "BR")) {
      const marks: NonNullable<JSONContent["marks"]> = [];
      for (
        let parent = node.parentElement;
        parent && element.contains(parent);
        parent = parent.parentElement
      ) {
        const type = { STRONG: "bold", EM: "italic", DEL: "strike", U: "underline" }[
          parent.tagName
        ];
        if (type) marks.push({ type });
        if (parent.tagName === "A")
          marks.push(link(parent.getAttribute("href")!, parent.getAttribute("data-tooltip")));
      }
      spans.push({ text: node.nodeType === Node.TEXT_NODE ? node.textContent! : "\n", marks });
    } else {
      node.childNodes.forEach(visit);
    }
  };
  const paragraphs = [...element.querySelectorAll("p")];
  if (paragraphs.length)
    paragraphs.forEach((paragraph, index) => {
      if (index) spans.push({ text: "\n\n" });
      visit(paragraph);
    });
  else visit(element);
  return expectedFormatting(spans);
}

async function assertSavedFormatting(spans: Span[]) {
  const wanted = expectedFormatting(spans);
  const source = await reloadSavedComment();
  expect(flattenCommentDocument(editor().getJSON())).toEqual(wanted);
  const readerHost = document.createElement("div");
  const readerRoot = createRoot(readerHost);
  try {
    await act(async () =>
      readerRoot.render(
        <MantineProvider>
          <div data-comment-reader>
            <Comment comment={source} />
          </div>
        </MantineProvider>,
      ),
    );
    expect(readerFormatting(readerHost.querySelector("[data-comment-reader]")!)).toEqual(wanted);
  } finally {
    await act(async () => readerRoot.unmount());
  }
}

const lossSeeds: { name: string; spans: Span[]; wanted?: Span[]; source: string }[] = [
  {
    name: "literal pluses beside underline",
    spans: [{ text: "a++b" }, { text: "c", marks: [underline] }],
    source: "a\\+\\+b++c++",
  },
  {
    name: "fully underlined pluses",
    spans: [{ text: "a++b", marks: [underline] }],
    source: "++a\\+\\+b++",
  },
  { name: "unmarked bold syntax", spans: [{ text: "**x**" }], source: "\\*\\*x\\*\\*" },
  ...["", "!"].map((edit) => ({
    name: `adjacent distinct links beside ${JSON.stringify(edit)}`,
    spans: [
      { text: "a", marks: [link("https://a.test")] },
      { text: "b", marks: [link("https://b.test")] },
      ...(edit ? [{ text: edit }] : []),
    ],
    source: `[a](https://a.test)[b](https://b.test)${edit}`,
  })),
  {
    name: "distinct titles",
    spans: [
      { text: "a", marks: [link("https://x.y", "first")] },
      { text: "b", marks: [link("https://x.y", "second")] },
    ],
    source: '[a](https://x.y "first")[b](https://x.y "second")',
  },
  { name: "unlinked URL", spans: [{ text: "https://a.test" }], source: "https\\://a.test" },
  {
    name: "linked underline edge spaces",
    spans: [{ text: " x ", marks: [underline, link("https://a.test")] }],
    source: "++[ x ](https://a.test)++",
  },
  {
    name: "only spaces underlined",
    spans: [{ text: "a" }, { text: "   ", marks: [underline] }, { text: "b" }],
    wanted: [{ text: "a   b" }],
    source: "a   b",
  },
  {
    name: "authored underline edge spaces",
    spans: [{ text: " x ", marks: [underline] }],
    wanted: [{ text: " " }, { text: "x", marks: [underline] }, { text: " " }],
    source: " ++x++ ",
  },
  ...[false, true].flatMap((hardBreak) => {
    const newline = hardBreak ? "  \n" : "\n";
    return [
      undefined,
      { type: "bold" },
      { type: "italic" },
      { type: "strike" },
      link("https://x.y"),
    ].map((mark) => {
      const letterMarks = [underline, ...(mark ? [mark] : [])];
      const spanningMarks = mark ? [mark] : [];
      const middle = `++a++${newline}++b++`;
      const delimiter = { bold: "**", italic: "*", strike: "~~" }[mark?.type ?? ""];
      return {
        name: `${mark?.type ?? "plain underline"} across ${hardBreak ? "hard" : "soft"} break`,
        spans: [
          { text: "a", marks: letterMarks },
          { text: "\n", marks: letterMarks, hardBreak },
          { text: "b", marks: letterMarks },
        ],
        wanted: [
          { text: "a", marks: letterMarks },
          { text: "\n", marks: spanningMarks },
          { text: "b", marks: letterMarks },
        ],
        source: !mark
          ? middle
          : mark.type === "link"
            ? `[${middle}](https://x.y)`
            : `${delimiter}${middle}${delimiter}`,
      };
    });
  }),
];

test.each(lossSeeds)(
  "saves and reloads exact text and marks: $name",
  async ({ spans, wanted, source }) => {
    await mount("previous comment");
    await act(async () => editor().commands.setContent(draftDocument(spans)));
    expect(writeComment).toHaveBeenCalledExactlyOnceWith(source);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    await assertSavedFormatting(wanted ?? spans);
  },
);

test("removing a URL link saves its label without recreating the link on reload", async () => {
  await mount("[https://a.test](https://a.test)");
  await act(async () => {
    editor().commands.selectAll();
    editor().commands.unsetLink();
  });
  expect(writeComment).toHaveBeenCalledExactlyOnceWith("https\\://a.test");
  await assertSavedFormatting([{ text: "https://a.test" }]);
});

test.each([
  { name: "whitespace-only underline", spans: [{ text: "   ", marks: [underline] }] },
  { name: "empty link title", spans: [{ text: "draft", marks: [link("https://x.y", "")] }] },
  {
    name: "notation rejects the link protocol",
    spans: [{ text: "draft", marks: [link("ftp://x.y")] }],
  },
])("refuses loss without writing or replacing the draft: $name", async ({ spans }) => {
  await mount("stored comment");
  const draft = editor().schema.nodeFromJSON(draftDocument(spans));
  const { setContent, restore } = observeSetContent();
  await act(async () =>
    editor().view.dispatch(
      editor().state.tr.replaceWith(0, editor().state.doc.content.size, draft.content),
    ),
  );
  expect(editor().getJSON()).toEqual(draft.toJSON());
  expect(writeComment).not.toHaveBeenCalled();
  expect(setContent).not.toHaveBeenCalled();
  expect(store.getState().currentNode().comment).toBe("stored comment");
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("Board.Annotate.SaveFailed");
  restore();
  await act(async () =>
    editor().commands.setContent(draftDocument([{ text: "fixed", marks: [underline] }])),
  );
  expect(writeComment).toHaveBeenCalledExactlyOnceWith("++fixed++");
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

test("a throwing editor adapter refuses the save without changing the draft", async () => {
  await mount("stored comment");
  const parse = vi.spyOn(editor().markdown!, "parse").mockImplementation(() => {
    throw new Error("parse failed");
  });
  const draft = editor().schema.nodeFromJSON(
    draftDocument([{ text: "draft", marks: [underline] }]),
  );
  const { setContent } = observeSetContent();
  await act(async () =>
    editor().view.dispatch(
      editor().state.tr.replaceWith(0, editor().state.doc.content.size, draft.content),
    ),
  );
  expect(editor().getJSON()).toEqual(draft.toJSON());
  expect(writeComment).not.toHaveBeenCalled();
  expect(setContent).not.toHaveBeenCalled();
  expect(store.getState().currentNode().comment).toBe("stored comment");
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("Board.Annotate.SaveFailed");
  parse.mockRestore();
});

test("sync preserves the selection for equivalent stored spelling and replaces different text", async () => {
  await mount("**x**");
  await act(async () => editor().commands.setTextSelection(2));
  const selection = editor().state.selection.toJSON();
  const document = editor().getJSON();
  const { setContent } = observeSetContent();
  await act(async () => store.getState().setComment("__x__"));
  expect(setContent).not.toHaveBeenCalled();
  expect(editor().getJSON()).toEqual(document);
  expect(editor().state.selection.toJSON()).toEqual(selection);
  expect(store.getState().currentNode().comment).toBe("__x__");
  await act(async () => store.getState().setComment("external text"));
  expect(setContent).toHaveBeenCalledExactlyOnceWith("external text", {
    contentType: "markdown",
    emitUpdate: false,
  });
  expect(editor().getText()).toBe("external text");
});

test.each([
  {
    source: "[a  \nb](https://x.y)",
    mark: expect.objectContaining({
      type: "link",
      attrs: expect.objectContaining({ href: "https://x.y", title: null }),
    }),
  },
  { source: "**a  \nb**", mark: { type: "bold" } },
  { source: "*a  \nb*", mark: { type: "italic" } },
  { source: "~~a  \nb~~", mark: { type: "strike" } },
])("loads the enclosing mark onto a hardBreak: $source", async ({ source, mark }) => {
  await mount(source);
  const hardBreak = editor()
    .getJSON()
    .content![0].content!.find((node) => node.type === "hardBreak");
  expect(hardBreak).toBeDefined();
  expect(hardBreak!.marks).toEqual([mark]);
  expect(writeComment).not.toHaveBeenCalled();
  expect(store.getState().currentNode().comment).toBe(source);
});

test.each([
  { source: "1\\.", text: "1.", saved: "1.!" },
  { source: "\\+\\+x\\+\\+", text: "++x++", saved: "\\+\\+x\\+\\+!" },
])("loads decoded escapes and saves an edit: $source", async ({ source, text, saved }) => {
  await mount(source);
  expect(editor().getText()).toBe(text);
  expect(writeComment).not.toHaveBeenCalled();
  await act(async () => {
    const end = editor().state.doc.content.size - 1;
    editor().view.dispatch(editor().state.tr.insert(end, editor().schema.text("!", [])));
  });
  expect(writeComment).toHaveBeenCalledExactlyOnceWith(saved);
  await assertSavedFormatting([{ text: text + "!" }]);
});

test("Mod-U keeps the underline mark and its Markdown serialization", async () => {
  await mount("x");
  await act(async () => {
    editor().commands.setTextSelection({ from: 1, to: 2 });
    editor().commands.keyboardShortcut("Mod-u");
  });
  expect(editorElement().querySelector("u")?.textContent).toBe("x");
  expect(writeComment).toHaveBeenCalledExactlyOnceWith("++x++");
  await act(async () => editor().commands.keyboardShortcut("Mod-U"));
  expect(editorElement().querySelector("u")).toBeNull();
  expect(store.getState().currentNode().comment).toBe("x");
});

test("node switches keep one editor, whose tokenizer registrations do not grow", async () => {
  const globalCounts = registeredCounts(marked);
  await mount("root comment");
  await act(async () => {
    store.getState().makeMoves({ payload: ["e4", "e5", "Nf3"] });
    store.getState().goToStart();
  });
  const first = editor();
  const element = editorElement();
  expect(registeredCounts(first.markdown!.instance)).toEqual({ inline: 2, block: 0 });

  for (const path of [[0], [0, 0], [0, 0, 0], [], [0], []]) {
    await act(async () => store.getState().goToMove(path));
    expect(editor()).toBe(first);
    expect(editorElement()).toBe(element);
    expect(editor().getText()).toBe(path.length === 0 ? "root comment" : "");
  }

  expect(registeredCounts(first.markdown!.instance)).toEqual({ inline: 2, block: 0 });
  expect(registeredCounts(marked)).toEqual(globalCounts);
  expect(writeComment).not.toHaveBeenCalled();
});

test("Escape right after a step from the editor leaves it for good", async () => {
  await mount("");
  await addLine();
  await focusEditor();
  await press("Tab", "Tab");
  expect(store.getState().position).toEqual([0, 0]);
  await press("Escape", "Escape");
  // A focus request still waiting for its frame would bring the caret back.
  await flushFocusFrames();
  expect(document.activeElement).not.toBe(editorElement());
});

test("a comment that loses the focus gives up the caret and takes it back with the focus", async () => {
  await mount("A long think");
  const caretInComment = () => editorElement().contains(document.getSelection()!.anchorNode);
  // jsdom empties the selection after every blur, WebKit does not: read it before that.
  let leftAt: Node | null | undefined;
  host.addEventListener("focusout", () => (leftAt = document.getSelection()!.anchorNode));
  await focusEditor();
  expect(caretInComment()).toBe(true);

  // The window losing the focus leaves the comment the active element: writing goes on there.
  await act(async () => editorElement().dispatchEvent(new FocusEvent("blur")));
  expect(document.activeElement).toBe(editorElement());
  expect(caretInComment()).toBe(true);

  await press("Escape", "Escape");
  expect(document.activeElement).not.toBe(editorElement());
  expect(leftAt).toBeNull();

  await focusEditor();
  expect(caretInComment()).toBe(true);

  // Text marked elsewhere on the page is not the comment's to clear.
  const elsewhere = document.createElement("p");
  elsewhere.textContent = "Marked";
  host.append(elsewhere);
  document.getSelection()!.selectAllChildren(elsewhere);
  await act(async () => editorElement().blur());
  expect(leftAt).toBe(elsewhere);
});

test("stepping by another way than the editor's own keys leaves the comment", async () => {
  await mount("");
  await addLine();
  await focusEditor();
  expect(document.activeElement).toBe(editorElement());
  await act(async () => store.getState().goToNext());
  await flushFocusFrames();
  expect(document.activeElement).not.toBe(editorElement());
  expect(editor().isFocused).toBe(false);
  expect(editor().getText()).toBe("second");
  expect(document.getElementById(editorElement().getAttribute("aria-describedby")!)?.hidden).toBe(
    true,
  );
});

test("after a step an edit is written to the move shown, and undo stops at its own comment", async () => {
  await mount("");
  await addLine();
  await act(async () =>
    editor().commands.insertContentAt(editor().state.doc.content.size - 1, " draft"),
  );
  await act(async () => store.getState().goToNext());
  await act(async () =>
    editor().commands.insertContentAt(editor().state.doc.content.size - 1, " more"),
  );
  expect(store.getState().currentNode().comment).toBe("second more");
  await act(async () => {
    editor().commands.undo();
  });
  await act(async () => {
    editor().commands.undo();
  });
  expect(editor().getText()).toBe("second");
  expect(store.getState().root.children[0].comment).toBe("first draft");
});

const markButton = (label: string) =>
  host.querySelector<HTMLButtonElement>(`[aria-label="RichText.${label}"]`)!;

test("the toolbar follows the comment of the move stepped to", async () => {
  await mount("**bold**");
  await act(async () => {
    store.getState().makeMoves({ payload: ["e4"] });
  });
  const bold = () => markButton("Bold").getAttribute("data-active");
  expect(bold()).toBeNull();
  await act(async () => store.getState().goToStart());
  expect(bold()).toBe("true");
  await act(async () => store.getState().goToNext());
  expect(bold()).toBeNull();
});

/** How often the action draws the panel and the mark buttons; each calls its hook once. */
async function drawsOf(action: () => void) {
  const panel = vi.mocked(tiptap.useEditor).mock.calls;
  const marks = vi.mocked(tiptap.useEditorState).mock.calls;
  const before = [panel.length, marks.length];
  await act(async () => action());
  return { panel: panel.length - before[0], marks: marks.length - before[1] };
}

test("a step draws the mark buttons once, and again only when their marks change", async () => {
  await mount("");
  await act(async () => {
    store.getState().makeMoves({ payload: ["e4", "e5", "Nf3", "Nc6"] });
    store.getState().setComment("**bold**");
    store.getState().goToPrevious();
    store.getState().setComment("plain");
    store.getState().goToStart();
  });
  // Every drawing of the panel draws them too. The panel's own calls can be one too many: React
  // may call it again without drawing it, before it drops the unchanged `saveFailed`.
  const marksDrawnByStep = async () => (await drawsOf(() => store.getState().goToNext())).marks;
  expect(await marksDrawnByStep()).toBe(1);
  expect(await marksDrawnByStep()).toBe(1);
  expect(await marksDrawnByStep()).toBe(1);
  expect(editor().getText()).toBe("plain");
  expect(await marksDrawnByStep()).toBe(2);
  expect(markButton("Bold").getAttribute("data-active")).toBe("true");
});

test.each([
  ["Bold", "**mark**"],
  ["Italic", "*mark*"],
  ["Underline", "++mark++"],
  ["Strike", "~~mark~~"],
  ["Link", "[mark](https://x.y)"],
])("%s is lit while the caret is in its mark", async (label, source) => {
  await mount(`plain ${source} plain`);
  expect(editor().getText()).toBe("plain mark plain");
  const lit = () =>
    ["Bold", "Italic", "Underline", "Strike", "Link"].filter(
      (name) => markButton(name).getAttribute("data-active") === "true",
    );
  expect(lit()).toEqual([]);
  expect(await drawsOf(() => editor().commands.setTextSelection(9))).toEqual({
    panel: 0,
    marks: 1,
  });
  expect(lit()).toEqual([label]);
  // Within the same mark nothing is drawn.
  expect(await drawsOf(() => editor().commands.setTextSelection(10))).toEqual({
    panel: 0,
    marks: 0,
  });
  await act(async () => editor().commands.setTextSelection(2));
  expect(lit()).toEqual([]);
  expect(writeComment).not.toHaveBeenCalled();
});

test("a mark's button is lit as soon as it is switched on for the text to come", async () => {
  await mount("plain");
  const bold = markButton("Bold");
  await act(async () => bold.click());
  expect(bold.getAttribute("data-active")).toBe("true");
  // The editor scrolls to the caret one frame after the click.
  await flushFocusFrames();
  await act(async () => bold.click());
  expect(bold.getAttribute("data-active")).toBeNull();
  expect(writeComment).not.toHaveBeenCalled();
});

test("the mark buttons follow the editor that a new locale builds", async () => {
  await mount("plain **mark** plain");
  await act(async () => editor().commands.setTextSelection(9));
  expect(markButton("Bold").getAttribute("data-active")).toBe("true");
  i18nState.language = "de-DE";
  await rerender();
  const bold = () => host.querySelector('[aria-label="de-DE:RichText.Bold"]')!;
  // The new editor's caret is at the start.
  expect(bold().getAttribute("data-active")).toBeNull();
  await act(async () => editor().commands.setTextSelection(9));
  expect(bold().getAttribute("data-active")).toBe("true");
  await act(async () => editor().commands.setTextSelection(2));
  expect(bold().getAttribute("data-active")).toBeNull();
});

test("a mark switched on in an empty comment does not stay on after a step", async () => {
  await mount("");
  await act(async () => {
    store.getState().makeMoves({ payload: ["e4"] });
    store.getState().goToStart();
  });
  const bold = () => markButton("Bold").getAttribute("data-active");
  await act(async () => editor().commands.toggleBold());
  expect(editor().state.storedMarks).toHaveLength(1);
  expect(bold()).toBe("true");
  await act(async () => store.getState().goToNext());
  expect(bold()).toBeNull();
});

test("a step drops the message of the draft that could not be saved", async () => {
  await mount("stored comment");
  await act(async () => {
    store.getState().makeMoves({ payload: ["e4"] });
    store.getState().goToStart();
  });
  await act(async () =>
    editor().commands.setContent(
      draftDocument([{ text: "draft", marks: [link("https://x.y", "")] }]),
    ),
  );
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  await act(async () => store.getState().goToNext());
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

test("a step that goes nowhere does not take the caret into the next document", async () => {
  await mount("first document");
  await focusEditor();
  await press("Tab", "Tab", true);
  expect(store.getState().position).toEqual([]);
  expect(document.activeElement).toBe(editorElement());
  await act(async () => store.getState().setState(defaultTree()));
  await flushFocusFrames();
  expect(editor().getText()).toBe("");
  expect(document.activeElement).not.toBe(editorElement());
});

test("the Diagram control marks and unmarks the current position, the start position included", async () => {
  await mount("");
  const control = () =>
    [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (candidate) => candidate.getAttribute("aria-label") === "Board.Annotate.Diagram",
    )!;
  expect(control().getAttribute("aria-pressed")).not.toBe("true");
  expect(control().textContent).toBe("Board.Annotate.Diagram");

  await act(async () => control().click());
  expect(store.getState().root.diagram).toBe(true);
  expect(control().getAttribute("aria-pressed")).toBe("true");
  expect(store.getState().dirty).toBe(true);

  await act(async () => {
    store.getState().makeMove({ payload: "e4" });
  });
  expect(control().getAttribute("aria-pressed")).not.toBe("true");
  await act(async () => control().click());
  expect(store.getState().root.children[0].diagram).toBe(true);
  await act(async () => control().click());
  expect(store.getState().root.children[0].diagram).toBeUndefined();
  expect(store.getState().root.diagram).toBe(true);
});

function slotControl() {
  return host.querySelector<HTMLElement>('[aria-label="Board.Annotate.CommentPosition"]');
}

type SlotLabel = "Board.Annotate.BeforeMove" | "Board.Annotate.AfterMove";

function slotInput(label: SlotLabel) {
  return [...slotControl()!.querySelectorAll<HTMLInputElement>("input")].find(
    (candidate) => host.querySelector(`label[for="${candidate.id}"]`)?.textContent === label,
  )!;
}

/** The radio of the slot the editor writes is the checked one. */
function expectCheckedSlot(label: SlotLabel) {
  expect(slotInput(label).checked).toBe(true);
  const other: SlotLabel =
    label === "Board.Annotate.BeforeMove"
      ? "Board.Annotate.AfterMove"
      : "Board.Annotate.BeforeMove";
  expect(slotInput(other).checked).toBe(false);
}

async function chooseSlot(label: SlotLabel) {
  await act(async () => slotInput(label).click());
  expectCheckedSlot(label);
}

async function typeAtEnd(text: string) {
  for (const character of text) {
    await act(async () => {
      const end = editor().state.doc.content.size - 1;
      editor().view.dispatch(editor().state.tr.insert(end, editor().schema.text(character, [])));
    });
  }
}

/** 1. e4 e5 (1... c5) — the editor sits on 1... c5, the first move of a variation. */
async function mountOnVariationStart(startingComment?: string) {
  await mount("");
  await act(async () => {
    store.getState().makeMoves({ payload: ["e4", "e5"] });
    store.getState().goToMove([0]);
    store.getState().makeMove({ payload: "c5" });
  });
  expect(store.getState().position).toEqual([0, 1]);
  if (startingComment !== undefined) {
    await act(async () => {
      store.setState((state) => {
        const root = structuredClone(state.root);
        root.children[0].children[1].startingComment = startingComment;
        return { root };
      });
    });
  }
}

test("the before/after switch appears on a variation's first move, not on main continuations", async () => {
  await mountOnVariationStart();
  expect(slotControl()).not.toBeNull();
  expectCheckedSlot("Board.Annotate.AfterMove");
  await act(async () => store.getState().goToMove([0, 0]));
  expect(slotControl()).toBeNull();
  await act(async () => store.getState().goToMove([0]));
  expect(slotControl()).toBeNull();
  await act(async () => store.getState().goToStart());
  expect(slotControl()).toBeNull();
});

test("the before slot writes the comment in front of the variation's first move", async () => {
  await mountOnVariationStart();
  await chooseSlot("Board.Annotate.BeforeMove");
  expect(editor().getText()).toBe("");
  // One character at a time: a typed trailing space must survive until the next word.
  await typeAtEnd("Also good:");
  await typeAtEnd(" c5");
  const node = store.getState().currentNode();
  // The editor's Markdown dialect, exactly as the after comment would store it.
  expect(node.startingComment).toBe("Also good: c5");
  expect(node.comment).toBe("");
  expect(editor().getText()).toBe("Also good: c5");
  expect(writeComment).not.toHaveBeenCalled();
  expect(store.getState().dirty).toBe(true);

  await chooseSlot("Board.Annotate.AfterMove");
  expect(editor().getText()).toBe("");
  await typeAtEnd("Sicilian");
  expect(store.getState().currentNode().comment).toBe("Sicilian");
  expect(store.getState().currentNode().startingComment).toBe("Also good: c5");
});

/** Replaces the text between two positions as typing does. Returns the caret after the deletion. */
async function retype(from: number, to: number, text: string) {
  await act(async () => editor().commands.setTextSelection({ from, to }));
  await act(async () => editor().view.dispatch(editor().state.tr.deleteSelection()));
  const caret = editor().state.selection.from;
  for (const character of text) {
    await act(async () => editor().view.dispatch(editor().state.tr.insertText(character)));
  }
  return caret;
}

test.each(["Board.Annotate.BeforeMove", "Board.Annotate.AfterMove"] as const)(
  "retyping the first or last word keeps the space beside it: %s",
  async (slot) => {
    await mountOnVariationStart();
    await chooseSlot(slot);
    const stored = () => {
      const node = store.getState().currentNode();
      return slot === "Board.Annotate.BeforeMove" ? node.startingComment : node.comment;
    };
    await typeAtEnd("good move");
    // The caret stays where the deleted word was, behind the space.
    expect(await retype(6, 10, "")).toBe(6);
    expect(editor().getText()).toBe("good ");
    await retype(6, 6, "idea");
    expect(stored()).toBe("good idea");
    expect(await retype(1, 5, "")).toBe(1);
    expect(editor().getText()).toBe(" idea");
    await retype(1, 1, "bad");
    expect(stored()).toBe("bad idea");
    expect(editor().state.selection.from).toBe(4);
  },
);

test("a before comment changed outside the editor replaces its text, unsaved spaces included", async () => {
  await mountOnVariationStart("good move");
  await chooseSlot("Board.Annotate.BeforeMove");
  await retype(6, 10, "");
  expect(store.getState().currentNode().startingComment).toBe("good");
  expect(editor().getText()).toBe("good ");
  await act(async () => store.getState().undo());
  const undone = store.getState().currentNode().startingComment;
  expect(undone).not.toBe("good");
  expect(editor().getText()).toBe(undone);
  await act(async () => store.getState().redo());
  expect(store.getState().currentNode().startingComment).toBe("good");
  expect(editor().getText()).toBe("good");
});

test("the before slot refuses a draft it cannot store and a new board drops it", async () => {
  await mountOnVariationStart();
  await chooseSlot("Board.Annotate.BeforeMove");
  await act(async () =>
    editor().commands.setContent(draftDocument([{ text: "draft", marks: [link("ftp://x.y")] }])),
  );
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  expect(store.getState().currentNode()).not.toHaveProperty("startingComment");
  await act(async () => {
    store.setState((state) => {
      const root = structuredClone(state.root);
      const node = root.children[0].children[1];
      node.fen = node.fen.replace(" w ", " b ");
      return { root };
    });
  });
  expect(editor().getText()).toBe("");
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

test("editing the before comment keeps its embedded commands and clearing it removes it", async () => {
  await mountOnVariationStart("[%cal Ge2e4] [%emt 0:00:05] old");
  await chooseSlot("Board.Annotate.BeforeMove");
  expect(editor().getText()).toBe("old");
  await typeAtEnd("!");
  expect(store.getState().currentNode().startingComment).toBe("[%cal Ge2e4] [%emt 0:00:05] old!");

  await act(async () => editor().commands.clearContent(true));
  expect(store.getState().currentNode().startingComment).toBe("[%cal Ge2e4] [%emt 0:00:05]");

  await mountOnVariationStart("only prose");
  await chooseSlot("Board.Annotate.BeforeMove");
  await act(async () => editor().commands.clearContent(true));
  expect(store.getState().currentNode()).not.toHaveProperty("startingComment");
});

test("the after slot is the default and a Before choice never writes on a mainline move", async () => {
  await mountOnVariationStart();
  await typeAtEnd("x");
  expect(store.getState().currentNode().comment).toBe("x");
  expect(store.getState().currentNode()).not.toHaveProperty("startingComment");

  await chooseSlot("Board.Annotate.BeforeMove");
  await act(async () => store.getState().goToMove([0, 0]));
  expect(slotControl()).toBeNull();
  await typeAtEnd("y");
  expect(store.getState().currentNode().comment).toBe("y");
  expect(store.getState().currentNode()).not.toHaveProperty("startingComment");
});

test("a promoted variation keeps its before comment editable until it is cleared", async () => {
  await mountOnVariationStart("Sicilian");
  await act(async () => store.getState().promoteVariation([0, 1]));
  await act(async () => store.getState().goToMove([0, 0]));
  expect(store.getState().currentNode().san).toBe("c5");
  await chooseSlot("Board.Annotate.BeforeMove");
  expect(editor().getText()).toBe("Sicilian");
  await act(async () => editor().commands.clearContent(true));
  expect(store.getState().currentNode()).not.toHaveProperty("startingComment");
  // Cleared, the move is an ordinary main continuation again with no slot in front of it.
  expect(slotControl()).toBeNull();
});
