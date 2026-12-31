import {
  Box,
  Button,
  Collapse,
  Divider,
  Group,
  ScrollArea,
  Stack,
  Text,
  TextInput,
  useMantineTheme,
} from "@mantine/core";
import { ChevronDown, Pencil } from "lucide-react";
import { atom, useAtom } from "jotai";
import { memo, useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { useFocusedFieldCommit } from "@/hooks/useFocusedFieldCommit";
import Comment from "@/components/common/Comment";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { useFocusedNavigation } from "@/components/boards/useNotationFocus";
import { clockEntryFocusFamily } from "@/state/atoms";
import { useOwnerTab, useTabAtom } from "@/state/tabScope";
import { isTreeTab } from "@/utils/tabFiles";
import { IconAction } from "@/components/common/IconAction";
import { ANNOTATION_INFO, type Annotation, isBasicAnnotation, nagGlyphs } from "@/utils/annotation";
import { formatClockInput, parseClockInput } from "@/utils/clock";
import { isPlainEscape } from "@/utils/keyboardOwnership";
import { lineAlong } from "@/utils/repertoireCounts";
import { getNodeAtPath, pathOfSanLine } from "@/utils/treeReducer";
import AnnotationEditor from "./AnnotationEditor";
import classes from "./AnnotationPanel.module.css";

const SymbolButton = memo(function SymbolButton({
  curAnnotations,
  annotation,
}: {
  curAnnotations: Annotation[];
  annotation: Annotation;
}) {
  const { t } = useTranslation();

  const store = useContext(TreeStateContext)!;
  const setAnnotation = useStore(store, (s) => s.setAnnotation);
  const atRoot = useStore(store, (s) => s.position.length === 0);
  const { translationKey, name, color } = ANNOTATION_INFO[annotation];
  const isActive = curAnnotations.includes(annotation);
  const theme = useMantineTheme();
  return (
    <IconAction
      label={translationKey ? t(`Annotate.${translationKey}`) : name}
      onClick={() => setAnnotation(annotation)}
      variant={isActive ? "filled" : "default"}
      pressed={isActive}
      disabled={atRoot}
      color={isBasicAnnotation(annotation) ? color : theme.primaryColor}
    >
      <Text>{annotation}</Text>
    </IconAction>
  );
});

const showMoreSymbolsAtom = atom(false);

const BASIC = ["!!", "!", "!?", "?!", "?", "??"] as const;
/** Evaluations first, then the other marks, in one run so neither part leaves a half-empty row. */
const MORE_SYMBOLS = [
  ...(["+-", "±", "⩲", "=", "∞", "⩱", "∓", "-+"] as const),
  ...(["N", "↑↑", "↑", "→", "⇆", "=∞", "⊕", "∆", "□", "⨀", "⊗"] as const),
];

/** Puts the cursor in an enabled clock field with its text selected, ready to be typed over. */
function focusAndSelect(input: HTMLInputElement | null) {
  if (!input || input.disabled) return;
  input.focus();
  input.select();
}

/** A time typed but not saved yet, the time stored under it, and the move it was typed for. */
type OpenClockDraft = {
  text: string;
  storedClock: number | undefined;
  line: string[];
  position: number[];
};

function ClockInput() {
  const { t } = useTranslation();
  const store = useContext(TreeStateContext)!;
  const root = useStore(store, (s) => s.root);
  const position = useStore(store, (s) => s.position);
  const documentId = useStore(store, (s) => s.documentId);
  const setClock = useStore(store, (s) => s.setClock);
  const { goToNext } = useFocusedNavigation(store);

  const atRoot = position.length === 0;
  const currentNode = getNodeAtPath(root, position);
  const storedValue =
    atRoot || currentNode.clock === undefined ? "" : formatClockInput(currentNode.clock);
  const positionKey = position.join();
  // The moves that lead here are part of a move's identity: after an edit another line can stand at
  // the same indices, and lines that transpose even share the position.
  const line = lineAlong(root, position).map((move) => move.san);
  const moveKey = `${documentId}:${positionKey}:${line.join(" ")}`;
  const syncKey = `${moveKey}:${storedValue}`;

  const [prevSyncKey, setPrevSyncKey] = useState(syncKey);
  const [draft, setDraft] = useState(storedValue);
  const [error, setError] = useState(false);

  if (prevSyncKey !== syncKey) {
    setPrevSyncKey(syncKey);
    setDraft(storedValue);
    setError(false);
  }

  const inputRef = useRef<HTMLInputElement>(null);
  const focusDestinationRef = useRef<string | null>(null);
  const revertedByEscapeRef = useRef(false);

  // A board clock's double-click asks for this field at a move path. The request is taken once,
  // whether or not it still matches the position, so a stale one never fires later.
  const [focusRequest, setFocusRequest] = useAtom(useTabAtom(clockEntryFocusFamily));
  useEffect(() => {
    if (focusRequest === null) return;
    setFocusRequest(null);
    if (focusRequest.join() !== positionKey) return;
    focusAndSelect(inputRef.current);
  }, [focusRequest, positionKey, setFocusRequest]);

  useEffect(() => {
    if (focusDestinationRef.current !== positionKey) return;
    focusDestinationRef.current = null;
    focusAndSelect(inputRef.current);
  }, [positionKey]);

  // Leaving the move is leaving the field: a press or a wheel step on the board moves on without a
  // blur, so a time still being typed is saved to the move it was typed for.
  const openDraftRef = useRef<OpenClockDraft | null>(null);
  const storedClock = currentNode.clock;
  useEffect(() => {
    openDraftRef.current =
      draft === storedValue ? null : { text: draft, storedClock, line, position };
  }, [draft, storedValue, storedClock, line, position]);
  useEffect(
    () => () => {
      const openDraft = openDraftRef.current;
      const state = store.getState();
      if (openDraft === null || state.documentId !== documentId) return;
      // A promoted variation keeps its time; a move that is gone, or whose time was changed since,
      // takes none.
      const path = pathOfSanLine(state.root, openDraft.line, openDraft.position);
      if (path === null || getNodeAtPath(state.root, path).clock !== openDraft.storedClock) return;
      const parsed = parseClockInput(openDraft.text);
      if (parsed.kind === "invalid") return;
      state.setClock(parsed.kind === "empty" ? undefined : parsed.seconds, path);
    },
    [store, documentId, moveKey],
  );

  const commitDraft = (): boolean => {
    if (atRoot) return true;
    if (draft === storedValue) {
      setError(false);
      return true;
    }
    const parsed = parseClockInput(draft);
    if (parsed.kind === "invalid") {
      setError(true);
      return false;
    }
    if (parsed.kind === "empty") {
      if (currentNode.clock !== undefined) setClock(undefined);
      // A scoresheet review that copies blank times fills the move again with the time above.
      const { clock } = getNodeAtPath(store.getState().root, position);
      setDraft(clock === undefined ? "" : formatClockInput(clock));
      setError(false);
      return true;
    }
    setClock(parsed.seconds);
    setDraft(formatClockInput(parsed.seconds));
    setError(false);
    return true;
  };

  useFocusedFieldCommit(inputRef, () => void commitDraft());

  const commitAndNavigate = (direction: "forward" | "backward") => {
    if (!commitDraft()) return;
    const state = store.getState();
    // Guard against transposition fallback on a final repeated position and against stepping to root.
    if (direction === "forward" && state.currentNode().children.length === 0) return;
    if (direction === "backward" && state.position.length <= 1) return;
    const previous = state.position.join();
    if (direction === "forward") goToNext();
    else state.goToPrevious();
    const destination = store.getState().position.join();
    if (destination !== previous) {
      focusDestinationRef.current = destination;
    }
  };

  return (
    <Box px="sm" pb="xs">
      <TextInput
        ref={inputRef}
        size="xs"
        classNames={{
          root: classes.clock,
          label: classes.clockLabel,
          wrapper: classes.clockField,
          error: classes.clockError,
        }}
        label={t("Board.Annotate.Clock")}
        disabled={atRoot}
        value={draft}
        error={error ? t("Board.Annotate.InvalidClock") : undefined}
        errorProps={{ "data-tooltip": t("Board.Annotate.InvalidClock") }}
        onChange={(event) => {
          setDraft(event.currentTarget.value);
          if (error) setError(false);
        }}
        onBlur={() => {
          if (revertedByEscapeRef.current) {
            revertedByEscapeRef.current = false;
            return;
          }
          if (!commitDraft()) {
            setDraft(storedValue);
            setError(false);
          }
        }}
        onKeyDown={(event) => {
          if (isPlainEscape(event.nativeEvent)) {
            event.preventDefault();
            revertedByEscapeRef.current = true;
            setDraft(storedValue);
            setError(false);
            event.currentTarget.blur();
            return;
          }
          if (event.ctrlKey || event.altKey || event.metaKey || event.nativeEvent.isComposing) {
            return;
          }
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            commitAndNavigate("forward");
          } else if (event.key === "Tab") {
            event.preventDefault();
            commitAndNavigate(event.shiftKey ? "backward" : "forward");
          }
        }}
      />
    </Box>
  );
}

/**
 * The Coach's comment on the current move, read-only: the player keeps it, moves it into their own
 * comment, or deletes it. Both are one undoable step; the player never types into it.
 */
function CoachCommentBlock() {
  const { t } = useTranslation();
  const store = useContext(TreeStateContext)!;
  const coachComment = useStore(store, (s) => getNodeAtPath(s.root, s.position)?.coachComment);
  const deleteCoachComment = useStore(store, (s) => s.deleteCoachComment);
  const moveCoachCommentToNote = useStore(store, (s) => s.moveCoachCommentToNote);
  if (coachComment === undefined) return null;
  return (
    <Box data-annotate-coach-comment mt="sm" mr="sm">
      <Text size="xs" c="dimmed" fw={600}>
        {t("Notation.CoachCommentHint")}
      </Text>
      <Comment comment={coachComment} coach />
      <Group gap="xs" mt={4}>
        <Button size="compact-xs" variant="subtle" onClick={moveCoachCommentToNote}>
          {t("Annotate.MoveCoachCommentToNote")}
        </Button>
        <Button size="compact-xs" variant="subtle" onClick={deleteCoachComment}>
          {t("Annotate.DeleteCoachComment")}
        </Button>
      </Group>
    </Box>
  );
}

/** A fieldset only to disable every control at once: `display: contents` adds no box. */
const LOCKED_FIELDS = { display: "contents" } as const;

function AnnotationPanel() {
  const { t } = useTranslation();
  const store = useContext(TreeStateContext)!;
  const root = useStore(store, (s) => s.root);
  const position = useStore(store, (s) => s.position);
  const currentNode = getNodeAtPath(root, position);
  const annotations = nagGlyphs(currentNode.nags);
  const [showMoreSymbols, setShowMoreSymbols] = useAtom(showMoreSymbolsAtom);
  // A repertoire in Read is annotated only after switching to Edit (the store refuses it too).
  const reading = useStore(store, (s) => s.editMode === "read");
  // A move played in Read beside the repertoire (row 75) is no node of the tree: it has nothing
  // to show, and every control here addresses the tree's node at the cursor.
  const onTrialMove = useStore(store, (s) => s.readLine !== null && s.readLine.ply > 0);
  const [ownerTab] = useOwnerTab();
  const treeTab = isTreeTab(ownerTab);

  if (onTrialMove) {
    return (
      <Stack h="100%" p="sm" data-annotation-trial-move>
        <Text size="sm" c="dimmed">
          {t("Repertoire.Mode.NotInRepertoire")}
        </Text>
      </Stack>
    );
  }

  return (
    <Stack h="100%" gap={0} py="sm">
      {reading && (
        <Group justify="space-between" gap="xs" px="sm" pb="xs" wrap="nowrap" data-read-locked>
          <Text size="sm" c="dimmed">
            {t("Repertoire.Mode.SwitchToEdit")}
          </Text>
          <Button
            size="compact-xs"
            variant="subtle"
            leftSection={<Pencil size="0.875rem" />}
            onClick={() => store.getState().setEditMode("edit")}
          >
            {t("Repertoire.Mode.Edit")}
          </Button>
        </Group>
      )}
      <Box component="fieldset" disabled={reading} style={LOCKED_FIELDS}>
        <Stack gap={0}>
          <Group grow px="sm">
            {BASIC.map((annotation) => {
              return (
                <SymbolButton
                  key={annotation}
                  curAnnotations={annotations}
                  annotation={annotation}
                />
              );
            })}
          </Group>
          {/* The button sits between two rules, not inside a separator's label (nested-interactive). */}
          <Group gap="xs" wrap="nowrap" align="center">
            <Divider flex={1} />
            <IconAction
              label={showMoreSymbols ? t("Annotate.ShowLess") : t("Annotate.ShowMore")}
              pressed={showMoreSymbols}
              onClick={() => setShowMoreSymbols(!showMoreSymbols)}
              color="dimmed"
              style={{
                transition: "transform 0.2s",
                transform: showMoreSymbols ? "rotate(180deg)" : "rotate(0deg)",
              }}
            >
              <ChevronDown size="1rem" />
            </IconAction>
            <Divider flex={1} />
          </Group>
        </Stack>

        <Collapse in={showMoreSymbols} px="sm">
          <Box className={classes.symbols} mb="md">
            {MORE_SYMBOLS.map((annotation) => (
              <SymbolButton key={annotation} curAnnotations={annotations} annotation={annotation} />
            ))}
          </Box>
        </Collapse>

        {/* A time belongs to one game; saving a repertoire's tree writes none. */}
        {!treeTab && <ClockInput />}
      </Box>
      {/* In Read nothing in the comment can be focused, so its scrolled area is the tab stop; it
          stays outside the disabled fieldset, which would make it unfocusable. */}
      <ScrollArea offsetScrollbars pl="sm" viewportProps={reading ? { tabIndex: 0 } : undefined}>
        <Box component="fieldset" disabled={reading} style={LOCKED_FIELDS}>
          <AnnotationEditor />
          <CoachCommentBlock />
        </Box>
      </ScrollArea>
    </Stack>
  );
}

export default AnnotationPanel;
