import {
  Box,
  Button,
  Checkbox,
  Divider,
  Group,
  Stack,
  Text,
  TextInput,
  UnstyledButton,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useAtomValue, useSetAtom } from "jotai";
import { ChevronDown, ChevronRight, FolderInput, GraduationCap, Merge, Trash2 } from "lucide-react";
import { useCallback, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { UnavailableHint } from "@/components/common/UnavailableHint";
import AppModal from "@/components/common/AppModal";
import ConfirmModal from "@/components/common/ConfirmModal";
import { wrappingButton } from "@/components/common/wrappingButton";
import type { CardStatus } from "@/components/files/opening";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { useFormatSan } from "@/hooks/useFormatSan";
import { tabsAtom } from "@/state/atoms";
import { keyMapAtom } from "@/state/keybinds";
import type { TreeStore } from "@/state/store/tree";
import { formatNumberedMove, MOVE_NUMBER_NO_BREAK, numberMoves } from "@/utils/format";
import { formatKeymap } from "@/utils/formatKeymap";
import type { Shortcut } from "@/utils/hotkeys";
import { isPrefix } from "@/utils/misc";
import { normalizePositionName } from "@/utils/pgnComment";
import {
  folderFigures,
  folderMoveChanges,
  folderNames,
  groupLinesByFolder,
  type FolderFigures,
  type FolderGroup,
} from "@/utils/repertoireFolders";
import {
  lineDeletion,
  lineMovesFromHere,
  linesFrom,
  type LineDeletion,
  type RepertoireLine,
} from "@/utils/repertoireLines";
import { createTab, runTabCreation } from "@/utils/tabs";
import {
  annotatedLineToTree,
  MAIN_FOLDER,
  MAX_POSITION_NAME_LENGTH,
  POSITION_NAME_INPUT_MAX_UNITS,
  type GameHeaders,
  type TreeNode,
} from "@/utils/treeReducer";
import { ListHeader } from "./RepertoireListHeader";
import classes from "./RepertoireLists.module.css";

/** Rows drawn beyond the visible ones while scrolling. */
const OVERSCAN_ROWS = 10;
/** First guess of a row's height before it is measured, in pixels. */
const ESTIMATED_ROW_HEIGHT = 34;

/**
 * The rows chosen, for the list (tree, position and Start) they were chosen in, and the line a
 * Shift+click range starts from (by key: closing a folder moves the lines shown).
 */
type Selection = {
  lines: readonly RepertoireLine[];
  keys: ReadonlySet<string>;
  anchor: string | null;
};

/** A row of the list: a folder's head, or one of its lines while the folder is open. */
type ListRow =
  | { kind: "folder"; group: FolderGroup; figures: FolderFigures }
  | { kind: "line"; line: RepertoireLine; index: number };

const NO_CARDS: ReadonlyMap<TreeNode, readonly string[]> = new Map();

/**
 * "Lines from here" and a tree tab's Lines view (f-20261212-06; the interface calls the folders
 * "groups"): every line below the current
 * position as one row (`linesFrom`), grouped by folder (Main first), virtualised. Each folder
 * shows its lines, how many are learned and due, and trains its card positions. Rows are chosen
 * with a click, Shift+click or Space, moved to a folder or deleted together in one undoable edit;
 * a double-click or Enter opens a line in a new analysis board. The selection and an open dialog
 * belong to one list (one tree, position and Start), so any edit or move clears them.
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
  lineCards,
  statuses,
  commandSaving,
  onTrainFolder,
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
  /** Back to the table; absent in a tree tab's Folders view, where the view switch goes back. */
  onBack?: () => void;
  /** Each line's card positions (`lineCardPositions`); `null` while the cards are being placed. */
  lineCards: ReadonlyMap<TreeNode, readonly string[]> | null;
  /** The deck's card states; `null` while the deck loads or cannot be read. */
  statuses: ReadonlyMap<string, CardStatus> | null;
  /** A command made in Read is being saved: no further command until it ends. */
  commandSaving: boolean;
  /** "Train" on a folder: its lines are the ones listed at `position`. */
  onTrainFolder: (folder: string) => void;
}) {
  const { t } = useTranslation();
  const undoShortcut = useAtomValue(keyMapAtom).UNDO;
  const formatSan = useFormatSan();
  const setTabs = useSetAtom(tabsAtom);
  const lines = useMemo(() => linesFrom(root, position, startPath), [root, position, startPath]);
  const groups = useMemo(() => groupLinesByFolder(root, lines), [root, lines]);
  const figures = useMemo(
    // Until the cards are placed nothing is known about them: no learned, due or Train figure.
    () =>
      groups.map((group) =>
        folderFigures(group.lines, lineCards ?? NO_CARDS, lineCards ? statuses : null),
      ),
    [groups, lineCards, statuses],
  );
  // Closed folders, by name; not stored.
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const { rows, shownLines } = useMemo(() => {
    const listed: ListRow[] = [];
    const shown: RepertoireLine[] = [];
    groups.forEach((group, at) => {
      listed.push({ kind: "folder", group, figures: figures[at] });
      if (closed.has(group.folder)) return;
      for (const line of group.lines) {
        listed.push({ kind: "line", line, index: shown.length });
        shown.push(line);
      }
    });
    return { rows: listed, shownLines: shown };
  }, [groups, figures, closed]);

  const [selection, setSelection] = useState<Selection | null>(null);
  const current = selection?.lines === lines ? selection : null;
  const selected = useMemo<ReadonlySet<string>>(() => current?.keys ?? new Set(), [current]);
  const select = (keys: ReadonlySet<string>, anchor: string | null) =>
    setSelection({ lines, keys, anchor });

  // The list's tree and cursor are still the store's: only then does an action act on them.
  const isCurrent = useCallback(() => {
    if (!isSettledCurrent()) return false;
    const cursor = store.getState().position;
    return cursor.length === position.length && isPrefix(cursor, position);
  }, [isSettledCurrent, store, position]);

  // `index` counts the lines shown (closed folders hide theirs), so a range takes what is shown.
  const toggle = (index: number, range: boolean) => {
    const keys = new Set(selected);
    const anchor = shownLines.findIndex((line) => line.key === current?.anchor);
    if (range && anchor >= 0) {
      const [from, to] = anchor < index ? [anchor, index] : [index, anchor];
      for (let at = from; at <= to; at += 1) keys.add(shownLines[at].key);
    } else if (keys.has(shownLines[index].key)) {
      keys.delete(shownLines[index].key);
    } else {
      keys.add(shownLines[index].key);
    }
    select(keys, shownLines[index].key);
  };
  const toggleFolder = (group: FolderGroup) => {
    const keys = new Set(selected);
    const all = group.lines.every((line) => keys.has(line.key));
    for (const line of group.lines) {
      if (all) keys.delete(line.key);
      else keys.add(line.key);
    }
    select(keys, null);
  };
  const toggleClosed = (folder: string) =>
    setClosed((before) => {
      const next = new Set(before);
      if (!next.delete(folder)) next.add(folder);
      return next;
    });
  const folderLabel = (folder: string) =>
    folder === MAIN_FOLDER ? t("Board.Repertoire.Folders.Main") : folder;

  const allSelected = lines.length > 0 && selected.size === lines.length;
  const toggleAll = () =>
    select(allSelected ? new Set() : new Set(lines.map((line) => line.key)), null);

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
  // Likewise the move dialog: it belongs to the list it was opened for.
  const [moving, setMoving] = useState<readonly RepertoireLine[] | null>(null);
  const moveOpen = moving === lines && selected.size > 0;
  const moveTo = (folder: string) => {
    setMoving(null);
    if (!isCurrent()) {
      setSelection(null);
      return;
    }
    const changes = folderMoveChanges(root, lines, selected, folder);
    setSelection(null);
    // In Read the command saves at once; a failed save takes it back with its own notice.
    if (changes.length > 0) store.getState().setFolderMarks(changes);
  };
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
    count: rows.length,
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
      open(shownLines[index]);
    }
  };

  const trainBlocked = (folder: FolderFigures) => {
    if (folder.trainable === null) return t("Board.Repertoire.Folders.TrainNoDeck");
    if (folder.keys.size === 0) return t("Board.Repertoire.Folders.TrainNoCards");
    if (folder.trainable === 0) return t("Board.Repertoire.Folders.TrainNothingDue");
    return null;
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
          {folderNames(root).length === 0 && (
            <Text fz="xs" c="dimmed" px="xs" data-groups-hint>
              {t("Board.Repertoire.Folders.Hint")}
            </Text>
          )}
          <Group justify="space-between" wrap="nowrap" px="xs">
            <Checkbox
              size="xs"
              label={t("Board.Repertoire.Lines.SelectAll")}
              checked={allSelected}
              indeterminate={selected.size > 0 && !allSelected}
              onChange={toggleAll}
              data-lines-select-all
            />
            <Group gap="xs" wrap="nowrap">
              <Button
                size="xs"
                variant="default"
                leftSection={<FolderInput size="0.875rem" />}
                disabled={selected.size === 0 || commandSaving}
                onClick={() => {
                  if (isCurrent()) setMoving(lines);
                  else setSelection(null);
                }}
                data-lines-move
              >
                {t("Board.Repertoire.Folders.Move")}
              </Button>
              <Button
                size="xs"
                variant="light"
                color="danger"
                leftSection={<Trash2 size="0.875rem" />}
                disabled={selected.size === 0 || commandSaving}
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
                const row = rows[item.index];
                if (row.kind === "folder") {
                  const { group, figures: folder } = row;
                  const expanded = !closed.has(group.folder);
                  const chosen = group.lines.filter((line) => selected.has(line.key)).length;
                  const blocked = trainBlocked(folder);
                  const label = folderLabel(group.folder);
                  return (
                    <div
                      key={`folder:${group.folder}`}
                      ref={virtualizer.measureElement}
                      data-index={item.index}
                      role="presentation"
                      className={`${classes.row} ${classes.folder}`}
                      style={{ transform: `translateY(${item.start}px)` }}
                      data-folder-header={group.folder}
                    >
                      <UnstyledButton
                        className={classes.icon}
                        onClick={() => toggleClosed(group.folder)}
                        aria-expanded={expanded}
                        aria-label={
                          expanded
                            ? t("Board.Repertoire.Folders.Close", { folder: label })
                            : t("Board.Repertoire.Folders.Open", { folder: label })
                        }
                        data-folder-toggle
                      >
                        {expanded ? (
                          <ChevronDown size="0.875rem" />
                        ) : (
                          <ChevronRight size="0.875rem" />
                        )}
                      </UnstyledButton>
                      <Checkbox
                        size="xs"
                        checked={chosen > 0 && chosen === group.lines.length}
                        indeterminate={chosen > 0 && chosen < group.lines.length}
                        onChange={() => toggleFolder(group)}
                        aria-label={t("Board.Repertoire.Folders.SelectFolder", { folder: label })}
                        data-folder-select
                      />
                      <Text fz="sm" fw={600} className={classes.text} data-tooltip={label}>
                        {label}
                      </Text>
                      <Text fz="xs" c="dimmed" className={classes.figure} data-folder-lines>
                        {t("Board.Repertoire.Lines.Count", { count: folder.lines })}
                      </Text>
                      {folder.learned !== null && (
                        <Text fz="xs" c="dimmed" className={classes.figure} data-folder-learned>
                          {t("Board.Repertoire.Folders.Learned", { count: folder.learned })}
                        </Text>
                      )}
                      {folder.due !== null && (
                        <Text fz="xs" c="dimmed" className={classes.figure} data-folder-due>
                          {t("Board.Repertoire.Folders.Due", { count: folder.due })}
                        </Text>
                      )}
                      <UnavailableHint reason={blocked} className={classes.train}>
                        <Button
                          size="compact-xs"
                          variant="light"
                          leftSection={<GraduationCap size="0.75rem" />}
                          disabled={blocked !== null}
                          onClick={() => {
                            if (isCurrent()) onTrainFolder(group.folder);
                          }}
                          aria-label={t("Board.Repertoire.Folders.TrainFolder", { folder: label })}
                          aria-description={blocked ?? undefined}
                          data-folder-train
                        >
                          {t("Board.Repertoire.Folders.Train")}
                        </Button>
                      </UnavailableHint>
                    </div>
                  );
                }
                const { line, index } = row;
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
                    onClick={(event: MouseEvent) => toggle(index, event.shiftKey)}
                    onDoubleClick={() => open(line)}
                    onKeyDown={(event) => onRowKeyDown(event, index)}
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
                    <Text fz="sm" className={classes.text} data-tooltip={text} data-line-moves>
                      {text}
                    </Text>
                    {line.first.transposed && (
                      <span
                        className={classes.icon}
                        data-tooltip={t("Board.Repertoire.Lines.HeldElsewhere")}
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
                        data-tooltip={t("Board.Repertoire.Lines.Continues")}
                        data-line-continues
                      >
                        <Merge size="0.75rem" aria-label={t("Board.Repertoire.Lines.Continues")} />
                      </span>
                    )}
                    {line.name !== undefined && (
                      <Text fz="xs" c="dimmed" className={classes.name} data-tooltip={line.name}>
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
      {moveOpen && (
        <FolderMoveModal
          count={selected.size}
          folders={folderNames(root)}
          onMove={moveTo}
          onClose={() => setMoving(null)}
        />
      )}
      <ConfirmModal
        opened={pendingDeletion !== null}
        onClose={() => setPending(null)}
        onConfirm={confirmDeletion}
        irreversible={false}
        title={t("Board.Repertoire.Lines.DeleteTitle")}
        description={pendingDeletion ? deletionText(t, pendingDeletion, undoShortcut) : ""}
      />
    </Stack>
  );
}

function deletionText(
  t: (key: string, options?: Record<string, unknown>) => string,
  deletion: LineDeletion,
  undoShortcut: Shortcut,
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
  parts.push(t("Board.Repertoire.Lines.DeleteUndo", { key: formatKeymap(undoShortcut) }));
  return parts.join(" ");
}

/**
 * Moves the selected lines to a folder: Main, a folder that holds lines, or a new one named here.
 * A new name is normalised like a position name, 1 to 80 characters, and never Main (in any case,
 * or as the Main folder is called in the user's language).
 */
function FolderMoveModal({
  count,
  folders,
  onMove,
  onClose,
}: {
  count: number;
  folders: readonly string[];
  onMove: (folder: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const mainLabel = t("Board.Repertoire.Folders.Main");
  const [name, setName] = useState("");
  const normalized = normalizePositionName(name);
  const lower = normalized.toLowerCase();
  const error =
    [...normalized].length > MAX_POSITION_NAME_LENGTH
      ? t("Notation.Name.TooLong", { max: MAX_POSITION_NAME_LENGTH })
      : lower === "main" || lower === mainLabel.toLowerCase()
        ? t("Board.Repertoire.Folders.NameMain", { main: mainLabel })
        : null;
  const existing = folders.find((folder) => folder.toLowerCase() === lower);
  return (
    <AppModal opened onClose={onClose} title={t("Board.Repertoire.Folders.MoveTitle", { count })}>
      <Stack gap="xs" data-folder-dialog>
        <Text fz="sm">{t("Board.Repertoire.Folders.MoveTo")}</Text>
        {[MAIN_FOLDER, ...folders].map((folder) => (
          <Button
            key={`folder:${folder}`}
            variant="default"
            justify="start"
            styles={wrappingButton}
            onClick={() => onMove(folder)}
            data-folder-target={folder}
          >
            {folder === MAIN_FOLDER ? mainLabel : folder}
          </Button>
        ))}
        <Divider my="xs" />
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (normalized === "" || error) return;
            // A name that differs from an existing folder only in case joins that folder.
            onMove(existing ?? normalized);
          }}
        >
          <Group align="end" wrap="nowrap">
            <TextInput
              data-autofocus
              flex={1}
              label={t("Board.Repertoire.Folders.NewFolder")}
              value={name}
              maxLength={POSITION_NAME_INPUT_MAX_UNITS}
              error={error}
              onChange={(event) => setName(event.currentTarget.value)}
              data-folder-name
            />
            <Button type="submit" disabled={normalized === "" || error !== null} data-folder-create>
              {t("Board.Repertoire.Folders.MoveHere")}
            </Button>
          </Group>
        </form>
      </Stack>
    </AppModal>
  );
}

export default RepertoireLinesList;
