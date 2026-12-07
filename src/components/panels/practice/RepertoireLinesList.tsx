import { Box, Button, Checkbox, Group, Stack, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useAtomValue, useSetAtom } from "jotai";
import { Merge, Trash2 } from "lucide-react";
import { useCallback, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import ConfirmModal from "@/components/common/ConfirmModal";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { useFormatSan } from "@/hooks/useFormatSan";
import { tabsAtom } from "@/state/atoms";
import { keyMapAtom } from "@/state/keybinds";
import type { TreeStore } from "@/state/store/tree";
import { formatNumberedMove, MOVE_NUMBER_NO_BREAK, numberMoves } from "@/utils/format";
import { formatKeymap } from "@/utils/formatKeymap";
import { isPrefix } from "@/utils/misc";
import {
  lineDeletion,
  lineMovesFromHere,
  linesFrom,
  type LineDeletion,
  type RepertoireLine,
} from "@/utils/repertoireLines";
import { createTab, runTabCreation } from "@/utils/tabs";
import { annotatedLineToTree, type GameHeaders, type TreeNode } from "@/utils/treeReducer";
import { ListHeader } from "./RepertoireListHeader";
import classes from "./RepertoireLists.module.css";

/** Rows drawn beyond the visible ones while scrolling. */
const OVERSCAN_ROWS = 10;
/** First guess of a row's height before it is measured, in pixels. */
const ESTIMATED_ROW_HEIGHT = 34;

/** The rows chosen, for the list (tree, position and Start) they were chosen in. */
type Selection = { lines: readonly RepertoireLine[]; keys: ReadonlySet<string>; anchor: number };

/**
 * "Lines from here": every line below the current position as one row (`linesFrom`), virtualised.
 * Rows are chosen with a click, Shift+click or Space and deleted together in one undoable edit;
 * a double-click or Enter opens a line in a new analysis board. The selection and an open
 * confirmation belong to one list (one tree, position and Start), so any edit or move clears them.
 */
export function RepertoireLinesList({
  store,
  root,
  position,
  currentNode,
  startPath,
  headers,
  tabName,
  isSettledCurrent,
  onBack,
}: {
  store: TreeStore;
  /** The settled tree the list shows; `isSettledCurrent` says whether it is still the store's. */
  root: TreeNode;
  position: number[];
  currentNode: TreeNode;
  startPath: number[];
  headers: Pick<GameHeaders, "orientation" | "variant">;
  /** The repertoire tab's name: a new board's name when the line has no name. */
  tabName: string;
  isSettledCurrent: () => boolean;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const undoKeys = useAtomValue(keyMapAtom).UNDO.keys;
  const formatSan = useFormatSan();
  const setTabs = useSetAtom(tabsAtom);
  const lines = useMemo(() => linesFrom(root, position, startPath), [root, position, startPath]);

  const [selection, setSelection] = useState<Selection | null>(null);
  const current = selection?.lines === lines ? selection : null;
  const selected = useMemo<ReadonlySet<string>>(() => current?.keys ?? new Set(), [current]);
  const select = (keys: ReadonlySet<string>, anchor: number) =>
    setSelection({ lines, keys, anchor });

  // The list's tree and cursor are still the store's: only then does an action act on them.
  const isCurrent = useCallback(() => {
    if (!isSettledCurrent()) return false;
    const cursor = store.getState().position;
    return cursor.length === position.length && isPrefix(cursor, position);
  }, [isSettledCurrent, store, position]);

  const toggle = (index: number, range: boolean) => {
    const keys = new Set(selected);
    const anchor = current?.anchor ?? -1;
    if (range && anchor >= 0) {
      const [from, to] = anchor < index ? [anchor, index] : [index, anchor];
      for (let at = from; at <= to; at += 1) keys.add(lines[at].key);
    } else if (keys.has(lines[index].key)) {
      keys.delete(lines[index].key);
    } else {
      keys.add(lines[index].key);
    }
    select(keys, index);
  };

  const allSelected = lines.length > 0 && selected.size === lines.length;
  const toggleAll = () =>
    select(allSelected ? new Set() : new Set(lines.map((line) => line.key)), -1);

  const open = (line: RepertoireLine) => {
    if (!isCurrent()) return;
    // The cursor lands on this position, in the move order the tree holds the line in.
    const tree = annotatedLineToTree(root, headers, line.leafPath, line.first.path.length - 1);
    if (!tree) return;
    void runTabCreation({
      create: () =>
        createTab({
          tab: { name: line.name ?? tabName, type: "analysis" },
          setTabs,
          initialTree: tree,
        }),
      onError: (error) => notifyUnlessCancelled(t("Common.Error"), error),
    });
  };

  // An open confirmation belongs to the list it was asked in: any edit or move closes it.
  const [pending, setPending] = useState<{
    lines: readonly RepertoireLine[];
    deletion: LineDeletion;
  } | null>(null);
  const pendingDeletion = pending?.lines === lines ? pending.deletion : null;
  const confirmDeletion = () => {
    const deletion = pendingDeletion;
    setSelection(null);
    if (!deletion || !isCurrent()) return;
    const removed = store.getState().deleteMoves(deletion.paths);
    if (removed === 0) return;
    notifications.show({
      message: t("Board.Repertoire.Lines.Deleted", {
        count: deletion.lines,
        moves: t("Board.Repertoire.Lines.MoveCount", { count: removed }),
      }),
    });
  };

  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: lines.length,
    estimateSize: () => ESTIMATED_ROW_HEIGHT,
    getScrollElement: () => scrollRef.current,
    overscan: OVERSCAN_ROWS,
  });

  const lineText = (line: RepertoireLine) =>
    numberMoves(
      lineMovesFromHere(root, line, currentNode.halfMoves).map((move) => move.san),
      currentNode.halfMoves,
    )
      .map((move) => formatNumberedMove(move, formatSan, MOVE_NUMBER_NO_BREAK))
      .join(" ");

  const onRowKeyDown = (event: KeyboardEvent, index: number) => {
    if (event.key === " ") {
      event.preventDefault();
      toggle(index, event.shiftKey);
    } else if (event.key === "Enter") {
      event.preventDefault();
      open(lines[index]);
    }
  };

  return (
    <Stack gap="xs" h="100%" data-repertoire-lines>
      <ListHeader title={t("Board.Repertoire.Lines.Title")} onBack={onBack}>
        <Text fz="xs" c="dimmed" data-lines-count>
          {t("Board.Repertoire.Lines.Count", { count: lines.length })}
        </Text>
      </ListHeader>
      {lines.length === 0 ? (
        <Text fz="sm" c="dimmed" px="xs" py="sm" data-lines-empty>
          {t("Board.Repertoire.Lines.Empty")}
        </Text>
      ) : (
        <>
          <Group justify="space-between" wrap="nowrap" px="xs">
            <Checkbox
              size="xs"
              label={t("Board.Repertoire.Lines.SelectAll")}
              checked={allSelected}
              indeterminate={selected.size > 0 && !allSelected}
              onChange={toggleAll}
              data-lines-select-all
            />
            <Button
              size="xs"
              variant="light"
              color="danger"
              leftSection={<Trash2 size="0.875rem" />}
              disabled={selected.size === 0}
              onClick={() => {
                if (isCurrent())
                  setPending({ lines, deletion: lineDeletion(root, lines, selected) });
                else setSelection(null);
              }}
              data-lines-delete
            >
              {t("Board.Repertoire.Lines.Delete", { count: selected.size })}
            </Button>
          </Group>
          <Box
            ref={scrollRef}
            className={classes.scroll}
            role="listbox"
            aria-multiselectable
            aria-label={t("Board.Repertoire.Lines.Title")}
            data-lines-scroll
          >
            <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
              {virtualizer.getVirtualItems().map((item) => {
                const line = lines[item.index];
                const chosen = selected.has(line.key);
                const text = lineText(line);
                return (
                  <div
                    key={line.key}
                    ref={virtualizer.measureElement}
                    data-index={item.index}
                    role="option"
                    aria-selected={chosen}
                    tabIndex={0}
                    className={classes.row}
                    style={{ transform: `translateY(${item.start}px)` }}
                    onClick={(event: MouseEvent) => toggle(item.index, event.shiftKey)}
                    onDoubleClick={() => open(line)}
                    onKeyDown={(event) => onRowKeyDown(event, item.index)}
                    data-line-row={line.key}
                    data-selected={chosen || undefined}
                  >
                    <Checkbox
                      size="xs"
                      tabIndex={-1}
                      checked={chosen}
                      readOnly
                      aria-hidden
                      className={classes.check}
                    />
                    <Text fz="sm" className={classes.text} title={text} data-line-moves>
                      {text}
                    </Text>
                    {line.first.transposed && (
                      <span
                        className={classes.icon}
                        title={t("Board.Repertoire.Lines.HeldElsewhere")}
                        data-line-held-elsewhere
                      >
                        <Merge
                          size="0.75rem"
                          aria-label={t("Board.Repertoire.Lines.HeldElsewhere")}
                        />
                      </span>
                    )}
                    {line.continues && (
                      <span
                        className={classes.icon}
                        title={t("Board.Repertoire.Lines.Continues")}
                        data-line-continues
                      >
                        <Merge size="0.75rem" aria-label={t("Board.Repertoire.Lines.Continues")} />
                      </span>
                    )}
                    {line.name !== undefined && (
                      <Text fz="xs" c="dimmed" className={classes.name} title={line.name}>
                        {line.name}
                      </Text>
                    )}
                    <Text fz="xs" c="dimmed" className={classes.count}>
                      {line.moves}
                    </Text>
                  </div>
                );
              })}
            </div>
          </Box>
          <Text fz="xs" c="dimmed" px="xs">
            {t("Board.Repertoire.Lines.Hint")}
          </Text>
        </>
      )}
      <ConfirmModal
        opened={pendingDeletion !== null}
        onClose={() => setPending(null)}
        onConfirm={confirmDeletion}
        irreversible={false}
        title={t("Board.Repertoire.Lines.DeleteTitle")}
        description={pendingDeletion ? deletionText(t, pendingDeletion, undoKeys) : ""}
      />
    </Stack>
  );
}

function deletionText(
  t: (key: string, options?: Record<string, unknown>) => string,
  deletion: LineDeletion,
  undoKeys: string,
) {
  const parts = [
    t("Board.Repertoire.Lines.DeleteConfirm", {
      count: deletion.lines,
      moves: t("Board.Repertoire.Lines.MoveCount", { count: deletion.moves }),
    }),
  ];
  if (deletion.transposed > 0) {
    parts.push(t("Board.Repertoire.Lines.DeleteTransposed", { count: deletion.transposed }));
  }
  // The tree's undo is the UNDO keybinding (BoardAnalysis); no menu item undoes a tree edit.
  parts.push(t("Board.Repertoire.Lines.DeleteUndo", { key: formatKeymap(undoKeys) }));
  return parts.join(" ");
}

export default RepertoireLinesList;
