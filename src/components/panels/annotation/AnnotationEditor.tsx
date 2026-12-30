import { RichTextEditor } from "@mantine/tiptap";
import { Box, SegmentedControl, Text } from "@mantine/core";
import { Grid2x2 } from "lucide-react";
import { Link } from "@tiptap/extension-link";
import Placeholder from "@tiptap/extension-placeholder";
import Underline from "@tiptap/extension-underline";
import { Markdown } from "@tiptap/markdown";
import { EditorState, Selection } from "@tiptap/pm/state";
// oxlint-disable-next-line no-restricted-imports -- this is the comment editor
import {
  createDocument,
  type Editor,
  Extension,
  getExtensionField,
  type JSONContent,
  type MarkdownParseResult,
  useEditor,
  useEditorState,
} from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { useAtomValue } from "jotai";
import equal from "fast-deep-equal";
import type { marked } from "marked";
import { useContext, useEffect, useId, useRef, useState } from "react";
import { useHotkeys } from "@/hooks/useHotkeys";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { useFocusedNavigation } from "@/components/boards/useNotationFocus";
import { spellCheckAtom } from "@/state/atoms";
import { keyMapAtom } from "@/state/keybinds";
import { createCommentMarkdown } from "@/utils/commentMarkdown";
import { COMMENT_LINK_SCHEME, parseNotationComment } from "@/utils/commentNotation";
import {
  compareCommentDocument,
  flattenCommentDocument,
  normalizeCommentDocument,
} from "@/utils/commentSerializer";
import { splitPgnComment } from "@/utils/pgnComment";
import { acceptsStartingComment, getNodeAtPath } from "@/utils/treeReducer";
import { formatKeymap } from "@/utils/formatKeymap";

const CommentEscape = Extension.create({
  name: "commentEscape",
  markdownTokenName: "escape",
  parseMarkdown: (token, helpers) => helpers.createTextNode(token.text!),
});

export function includeHardBreakMarks(parsed: MarkdownParseResult): MarkdownParseResult {
  if (!("mark" in parsed)) return parsed;
  const mark = { type: parsed.mark, ...(parsed.attrs ? { attrs: parsed.attrs } : {}) };
  // Tiptap applies the enclosing mark to text only. Complete that same parse
  // result for breaks before the manager handles the text, without a transaction.
  const apply = (content: JSONContent[]): JSONContent[] =>
    content.map((node) => ({
      ...node,
      ...(node.type === "hardBreak" ? { marks: [...(node.marks ?? []), mark] } : {}),
      ...(node.content ? { content: apply(node.content) } : {}),
    }));
  return { ...parsed, content: apply(parsed.content ?? []) };
}

const CommentStarterKit = StarterKit.extend({
  addExtensions() {
    return this.parent!().map((extension) => {
      if (extension.name === "paragraph") {
        return extension.extend({
          // The manager's paragraph fallback keeps literal &nbsp; as comment text.
          parseMarkdown: () => undefined,
        });
      }
      const parseMarkdown = getExtensionField(extension, "parseMarkdown");
      return extension.extend({
        parseMarkdown:
          parseMarkdown &&
          ((token, helpers) => includeHardBreakMarks(parseMarkdown(token, helpers))),
      });
    });
  },
});

/**
 * The full address for one entered by hand: `https://` or `mailto:` in front when no scheme is
 * given, and the characters that would end a link in the comment's Markdown encoded. An address
 * without a host, as `/study`, stays as it is.
 */
function commentLinkAddress(entered: string): string {
  const address = entered.trim().replace(/[\s<>\\]/gu, encodeURIComponent);
  // No dot in the scheme: `lichess.org:443` is a host with its port.
  if (/^(?:$|[?#]|\/(?!\/[^/])|[a-z][a-z\d+-]*:)/i.test(address)) return address;
  if (/^[^@/?#]+@[^@/]+$/.test(address)) return `mailto:${address}`;
  return `https://${address.replace(/^\/\//, "")}`;
}

/**
 * Takes only the addresses the reader of comments accepts: one link it refuses would keep the
 * whole comment from being saved.
 */
const CommentLink = Link.extend({
  addOptions() {
    const options = this.parent!();
    // Typed and pasted text is checked as written. Its link gets only a scheme in front, so text
    // that `commentLinkAddress` would change in any other way gets none.
    const isAllowed = (text: string) => {
      const address = commentLinkAddress(text);
      return COMMENT_LINK_SCHEME.test(address) && address.endsWith(text);
    };
    return {
      ...options,
      openOnClick: false,
      defaultProtocol: "https",
      isAllowedUri: isAllowed,
      // Pasting an address over selected text asks only this one.
      shouldAutoLink: (text) => isAllowed(text) && options.shouldAutoLink(text),
    };
  },
  parseHTML() {
    return [
      {
        tag: "a[href]",
        // The address of a pasted link is taken as it is, so it must need no change.
        getAttrs: (element) => {
          const href = element.getAttribute("href")!;
          return COMMENT_LINK_SCHEME.test(href) && commentLinkAddress(href) === href ? null : false;
        },
      },
    ];
  },
  addCommands() {
    const commands = this.parent!();
    return {
      ...commands,
      setLink: (attributes) =>
        commands.setLink!({ ...attributes, href: commentLinkAddress(attributes.href) }),
    };
  },
  parseMarkdown(token, helpers) {
    return includeHardBreakMarks(getExtensionField(Link, "parseMarkdown")!(token, helpers));
  },
});

export { parseNotationComment } from "@/utils/commentNotation";

// The editor root draws the frame but has no padding; lines placed below the content
// take the content's inline inset so they never touch the border.
const FRAME_INSET = { px: "md", pb: "xs" } as const;

/**
 * Shows another comment in the same editor, with a fresh selection and undo history, as if the
 * editor were new. Building an editor for every move took most of a step through a game in
 * WebKitGTK. Emits no update, so nothing is written.
 */
function loadComment(editor: Editor, comment: string, caretAtEnd: boolean) {
  const doc = createDocument(comment ? editor.markdown!.parse(comment) : null, editor.schema);
  const after = EditorState.create({
    doc,
    selection: caretAtEnd ? Selection.atEnd(doc) : undefined,
    plugins: editor.state.plugins,
  });
  editor.view.updateState(after);
  // Replacing the state is no transaction. An empty one tells `MarkControls` about it.
  editor.view.dispatch(after.tr);
}

/**
 * Takes the caret, or marked text, out of a comment that lost the focus. WebKit leaves it there, and
 * every later key would still edit the comment: a shortcut's letter is typed into it, and an arrow
 * key that steps the moves also moves the caret, which brings the focus back. ProseMirror sets the
 * selection again on the next focus. When only the window loses the focus, the comment keeps its
 * focus and selection.
 */
function releaseCaret(editor: Editor) {
  const { dom } = editor.view;
  const page = dom.ownerDocument;
  if (page.activeElement === dom) return;
  const selection = page.getSelection();
  if (selection && dom.contains(selection.anchorNode)) selection.removeAllRanges();
}

/** The editor's text as a comment to save, if both readers give it back unchanged. */
function readEditorComment(editor: Editor) {
  return compareCommentDocument(editor.getJSON(), [
    (source) => editor.markdown!.parse(source),
    parseNotationComment,
  ]);
}

/**
 * The editor's document as the comment before a move holds it: `replacePgnCommentText` trims it.
 * A draft that cannot be saved is in no comment, so it stays as it is.
 */
function startingCommentDocument(editor: Editor): JSONContent {
  const result = readEditorComment(editor);
  return result.saved ? parseNotationComment(result.source.trim()) : editor.getJSON();
}

/**
 * The buttons for the marks at the caret or switched on for the text to come. A transaction
 * draws them again only when one of these marks changes, and never draws the whole panel.
 */
function MarkControls({ editor }: { editor: Editor }) {
  const active = useEditorState({
    editor,
    selector: () => ({
      bold: editor.isActive("bold"),
      italic: editor.isActive("italic"),
      underline: editor.isActive("underline"),
      strike: editor.isActive("strike"),
      link: editor.isActive("link"),
    }),
  });
  return (
    <>
      <RichTextEditor.ControlsGroup>
        <RichTextEditor.Bold active={active.bold} />
        <RichTextEditor.Italic active={active.italic} />
        <RichTextEditor.Underline active={active.underline} />
        <RichTextEditor.Strikethrough active={active.strike} />
        <RichTextEditor.ClearFormatting />
      </RichTextEditor.ControlsGroup>

      <RichTextEditor.ControlsGroup>
        {/* Mantine ignores this value and asks the editor. Without the changed prop, the React
            compiler would reuse the drawn button. */}
        <RichTextEditor.Link active={active.link} />
        <RichTextEditor.Unlink />
      </RichTextEditor.ControlsGroup>
    </>
  );
}

function AnnotationEditor() {
  "use no memo";
  // The React compiler would retain the mutable Marked instance across editor recreations.
  const { t, i18n } = useTranslation();
  const [saveFailed, setSaveFailed] = useState<boolean>();
  const [focused, setFocused] = useState(false);
  const focusDestination = useRef<string | null>(null);
  const loadedField = useRef<{ editor: Editor; field: string } | null>(null);
  const keyMap = useAtomValue(keyMapAtom);

  const store = useContext(TreeStateContext)!;
  const hasDiagram = useStore(store, (s) => s.currentNode().diagram === true);
  const toggleDiagram = useStore(store, (s) => s.toggleDiagram);
  const root = useStore(store, (s) => s.root);
  const position = useStore(store, (s) => s.position);
  const documentId = useStore(store, (s) => s.documentId);
  const setComment = useStore(store, (s) => s.setComment);
  const setStartingComment = useStore(store, (s) => s.setStartingComment);
  // A repertoire in Read shows its comments without taking an edit (the store refuses one too).
  const reading = useStore(store, (s) => s.editMode === "read");
  const [beforeChosen, setBeforeChosen] = useState(false);

  const currentNode = getNodeAtPath(root, position);
  // A move that opens a variation, or still carries a comment from one, has a slot before it.
  const canCommentBefore = acceptsStartingComment(root, position);
  // Which comment of the current move the editor writes: the one before it, or the one after it.
  const writesBefore = canCommentBefore && beforeChosen;
  // The before comment is stored verbatim; the editor shows and writes only its prose.
  const comment = writesBefore
    ? splitPgnComment(currentNode.startingComment ?? "").text
    : currentNode.comment;
  const spellCheck = useAtomValue(spellCheckAtom);
  const hintId = useId();
  const editor = useEditor(
    {
      extensions: [
        CommentStarterKit.configure({
          heading: false,
          blockquote: false,
          horizontalRule: false,
          bulletList: false,
          orderedList: false,
          listItem: false,
          listKeymap: false,
          codeBlock: false,
          code: false,
          underline: false,
          link: false,
        }),
        CommentLink,
        Underline.extend({
          parseMarkdown(token, helpers) {
            return includeHardBreakMarks(
              getExtensionField(Underline, "parseMarkdown")!(token, helpers),
            );
          },
          markdownTokenizer: {
            name: "underline",
            level: "inline",
            // Undefined inherits the parent's tokenizer. This defined no-op suppresses it.
            tokenize: () => undefined,
          },
        }),
        Markdown.configure({
          // Tiptap types this as the singleton, but uses only the instance's lexer/use API.
          marked: createCommentMarkdown() as unknown as typeof marked,
        }),
        CommentEscape,
        Placeholder.configure({ placeholder: t("Board.Annotate.WriteHere") }),
      ],
      content: comment || null,
      contentType: "markdown",
      editable: !reading,
      autofocus: false,
      onFocus: () => setFocused(true),
      onBlur: ({ editor }) => {
        setFocused(false);
        releaseCaret(editor);
      },
      onUpdate: ({ editor }) => {
        const result = readEditorComment(editor);
        if (result.saved) (writesBefore ? setStartingComment : setComment)(result.source);
        setSaveFailed(!result.saved);
      },
      editorProps: {
        attributes: {
          // A contenteditable div needs role="textbox" for its label and aria-multiline.
          role: "textbox",
          "aria-label": t("Board.Annotate.Comment"),
          "aria-multiline": "true",
          "aria-describedby": hintId,
        },
      },
    },
    // The editor's labels and placeholder are fixed when it is built.
    [i18n.language],
  );

  useEffect(() => {
    // Switching emits no update: the comment did not change, so nothing is written.
    if (editor) editor.setEditable(!reading, false);
  }, [editor, reading]);

  const positionKey = position.join();
  // The comment being written: another one gets its own document and undo history.
  const field = `${documentId}:${positionKey}:${writesBefore}`;
  useEffect(() => {
    if (!editor) return;
    const loaded = loadedField.current;
    loadedField.current = { editor, field };
    if (loaded?.editor === editor && loaded.field !== field) {
      const keepsFocus = focusDestination.current === positionKey;
      focusDestination.current = null;
      // Leaving the move any other way also leaves its comment, so typing never lands in the next.
      if (!keepsFocus) editor.view.dom.blur();
      loadComment(editor, comment, keepsFocus);
      setSaveFailed(false);
      return;
    }
    // A space typed at either end of a comment before a move is not stored, but stays in the
    // editor for the next word.
    const stored = writesBefore ? startingCommentDocument(editor) : editor.getJSON();
    const expected = flattenCommentDocument(normalizeCommentDocument(stored));
    // Equivalent source spellings must not replace the document or move its caret.
    const matches = [editor.markdown!.parse(comment), parseNotationComment(comment)].every(
      (document) => equal(flattenCommentDocument(document), expected),
    );
    if (!matches) {
      editor.commands.setContent(comment, { emitUpdate: false, contentType: "markdown" });
    }
    setSaveFailed(false);
    // A new board under the same comment (`fen`) drops a refused draft.
  }, [comment, editor, field, positionKey, writesBefore, currentNode.fen]);

  const { goToNext } = useFocusedNavigation(store);
  const navigate = (forward: boolean) => {
    const state = store.getState();
    if (forward && state.currentNode().children.length === 0) return;
    const previous = state.position.join();
    if (forward) goToNext();
    else state.goToPrevious();
    const destination = store.getState().position.join();
    if (destination !== previous) focusDestination.current = destination;
  };
  const options = { enableOnContentEditable: true, preventDefault: true };
  const nextRef = useHotkeys<HTMLDivElement>(
    keyMap.ANNOTATION_NEXT_MOVE.keys,
    () => navigate(true),
    options,
  );
  const previousRef = useHotkeys<HTMLDivElement>(
    keyMap.ANNOTATION_PREVIOUS_MOVE.keys,
    () => navigate(false),
    options,
  );
  const escapeRef = useHotkeys<HTMLDivElement>(
    "escape",
    (event) => (event.target as HTMLElement).blur(),
    options,
  );

  return (
    <RichTextEditor
      editor={editor}
      spellCheck={spellCheck}
      labels={{
        boldControlLabel: t("RichText.Bold"),
        italicControlLabel: t("RichText.Italic"),
        underlineControlLabel: t("RichText.Underline"),
        strikeControlLabel: t("RichText.Strike"),
        clearFormattingControlLabel: t("RichText.ClearFormatting"),
        linkControlLabel: t("RichText.Link"),
        unlinkControlLabel: t("RichText.RemoveLink"),
      }}
    >
      <RichTextEditor.Toolbar>
        {editor && <MarkControls editor={editor} />}

        {/* In the toolbar, so the editor keeps its height in a short panel. */}
        <RichTextEditor.ControlsGroup>
          <RichTextEditor.Control
            active={hasDiagram}
            aria-pressed={hasDiagram}
            aria-label={t("Board.Annotate.Diagram")}
            onClick={() => toggleDiagram()}
            w="auto"
            px={6}
          >
            <Grid2x2 size="1rem" />
            <Text span size="xs" ml={4}>
              {t("Board.Annotate.Diagram")}
            </Text>
          </RichTextEditor.Control>
        </RichTextEditor.ControlsGroup>

        {canCommentBefore && (
          <SegmentedControl
            size="xs"
            ml="auto"
            aria-label={t("Board.Annotate.CommentPosition")}
            value={writesBefore ? "before" : "after"}
            onChange={(value) => setBeforeChosen(value === "before")}
            data={[
              { value: "before", label: t("Board.Annotate.BeforeMove") },
              { value: "after", label: t("Board.Annotate.AfterMove") },
            ]}
          />
        )}
      </RichTextEditor.Toolbar>

      <div
        ref={(element) => {
          nextRef.current = element;
          previousRef.current = element;
          escapeRef.current = element;
        }}
      >
        <RichTextEditor.Content />
      </div>
      <Text id={hintId} c="dimmed" size="xs" {...FRAME_INSET} hidden={!focused}>
        {t("Board.Annotate.NavigationHint", {
          next: formatKeymap(keyMap.ANNOTATION_NEXT_MOVE.keys),
          previous: formatKeymap(keyMap.ANNOTATION_PREVIOUS_MOVE.keys),
        })}
      </Text>
      {saveFailed && (
        <Box role="alert" {...FRAME_INSET}>
          {t("Board.Annotate.SaveFailed")}
        </Box>
      )}
    </RichTextEditor>
  );
}

export default AnnotationEditor;
