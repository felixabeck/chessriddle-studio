import { tauri } from "@/platform/tauri";
import { Box, Button, Checkbox, Group, ScrollArea, Text } from "@mantine/core";
import { useToggle } from "@mantine/hooks";
import { SeparatorHorizontal, Trash2 } from "lucide-react";
import { useVirtualizer } from "@tanstack/react-virtual";
import cx from "clsx";
import { useAtomValue } from "jotai";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { FileWorkspaceHandle, StampedGame, WriteStamp } from "@/bindings";
import ConfirmModal from "@/components/common/ConfirmModal";
import type { DatabaseDropTarget } from "@/components/library/dropTargets";
import { IconAction } from "@/components/common/IconAction";
import { isBackgroundClick } from "@/utils/openGesture";
import { gameRowActivation, rowWheelOpen } from "@/components/common/gameOpen";
import { moveKeyReleasesFocus } from "@/components/common/MoveCell";
import { displayedDate, displayedResult } from "@/components/databases/databaseColumns";
import { GameTitle } from "@/components/files/GameTitle";
import { lineSectionOf } from "@/components/files/lineSection";
import { lineTitleOf, type LineTitle } from "@/utils/lineTitle";
import type { ChapterScope } from "@/components/panels/practice/trainingScope";
import type { MoveLines } from "@/components/files/reorderLines";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { useVirtualPageLoader } from "@/hooks/useVirtualPageLoader";
import { errorUnlessCancelled } from "@/platform/errors";
import { fontSizeAtom } from "@/state/atoms";
import { parsePGN } from "@/utils/chess";
import { createConcurrencyLimit } from "@/utils/concurrency";
import {
  advanceRowsAfterTagWrite,
  certainWriteIdentity,
  type FileGameSnapshot,
} from "@/utils/fileGameWrite";
import { formatNumber } from "@/utils/format";
import { timeControlLabel } from "@/utils/timeControl";
import { type GameHeaders, getGameName } from "@/utils/treeReducer";
import classes from "./GameSelector.module.css";
import LineRenameModal from "./LineRenameModal";
import LineSectionEditor, { type LineMenuTarget } from "./LineSectionEditor";
import { attachLineDragController, type DraggedLine } from "./lineDragController";
import { TrainingPauseText } from "@/components/library/TrainingPauseText";
import { isTrainingPaused } from "@/utils/trainingPause";

// Opening load count; the requested end index is inclusive.
const INITIAL_LOAD_ROWS = 11;
// Maximum rows per read. The request's end index is inclusive.
const READ_PAGE_SIZE_ROWS = 1000;
// Native reads one list runs at once, across all its loading ranges: every page read and every
// row-title parse is one. The native side refuses reads past a fixed limit shared by the whole
// window (`MAX_NATIVE_READS`), and ranges scrolled past keep loading, so neither a page of
// hundreds of rows nor a fast drag across many ranges may start its reads all at once.
const NATIVE_READ_CONCURRENCY = 4;
// Row height at 100 % font size.
const ROW_HEIGHT_PX = 30;
// Space a section adds above its first line at 100 % font size.
const SECTION_GAP_PX = 12;
const SECTION_HEADING_PX = 26;

export type GameSelectorRow = {
  name: string;
  idea?: string;
  /** Absent for a line inside a section, empty for a section without a name. */
  section?: string;
  omission?: StampedGame["omission"] | "unreadable";
  identity?: Pick<StampedGame, "stamp" | "revision">;
  /** Its `[Training "paused"]` tag leaves the chapter out of automatic training. */
  trainingPaused?: true;
  /** What tells games of the same players apart; a repertoire's chapters have none. */
  details?: Pick<GameHeaders, "date" | "result" | "time_control">;
};

export type DeleteGameSnapshot = FileGameSnapshot;

/**
 * Deletes the given games in one step (f-20261212-07, G1). A rejection is shown in the
 * confirmation, which stays open for another try.
 */
type DeleteGames = (snapshots: DeleteGameSnapshot[]) => void | Promise<void>;

/**
 * The identity a row is deleted by. A game over the native read limit is read without a stamp
 * and cannot be deleted.
 */
function deletableSnapshot(
  index: number,
  row: GameSelectorRow | undefined,
): DeleteGameSnapshot | null {
  const identity = row?.identity;
  if (!identity?.stamp || !identity.revision || row?.omission === "tooLarge") return null;
  return { index, stamp: identity.stamp, revision: identity.revision };
}

function sectionSpacePx(section: string | undefined, index: number) {
  if (section === undefined) return 0;
  // The first line needs no gap above it, and an unnamed section there has nothing to show.
  return (index === 0 ? 0 : SECTION_GAP_PX) + (section === "" ? 0 : SECTION_HEADING_PX);
}

/** The runs of consecutive numbers in `indices`, each as its first and last number. */
function contiguousRanges(indices: readonly number[]): [number, number][] {
  const ranges: [number, number][] = [];
  for (const index of indices.toSorted((a, b) => a - b)) {
    const last = ranges.at(-1);
    if (last && last[1] + 1 === index) last[1] = index;
    else ranges.push([index, index]);
  }
  return ranges;
}

export default function GameSelector({
  games,
  setGames,
  setPage,
  total,
  shown,
  path,
  activePage,
  deleteGames,
  selectable = false,
  rowNote,
  onFileChanged,
  onActivate,
  onOpenInBackground,
  editableSections = false,
  renamable = false,
  revealActivePage = false,
  reloadGeneration = 0,
  onMoveLines,
  onCopyGame,
  onTrain,
  maxHeight,
  repertoire = false,
  showDetails = false,
  activeTitle,
  verifiedRevision,
}: {
  games: Map<number, GameSelectorRow>;
  setGames: React.Dispatch<React.SetStateAction<Map<number, GameSelectorRow>>>;
  setPage: (v: number) => void;
  total: number;
  /**
   * Only these games are listed (file indices), in this order; all `total` games in file order when
   * absent. Such a list has no section headings, because a section's first line may be missing or
   * stand elsewhere.
   */
  shown?: readonly number[];
  path: FileWorkspaceHandle;
  activePage: number;
  deleteGames?: DeleteGames;
  /** Rows can be selected (checkbox, Ctrl/Cmd+click, Shift+click) and deleted together. */
  selectable?: boolean;
  /** A short note shown in a row: why a repertoire's game is not part of its tree. */
  rowNote?: (index: number) => string | undefined;
  /** Runs when the section editor wrote the file, or found that it changed. */
  onFileChanged?: () => void;
  onActivate?: (index: number) => void | Promise<void>;
  /** Opens a game in a tab behind the shown one: wheel click, or Ctrl/Cmd+click without selection. */
  onOpenInBackground?: (index: number) => void | Promise<void>;
  editableSections?: boolean;
  /** A repertoire's chapters can be renamed from a row's context menu. */
  renamable?: boolean;
  revealActivePage?: boolean;
  onMoveLines?: MoveLines;
  /** Copies a dragged line into the database it was released on (the Library only). */
  onCopyGame?: (line: DraggedLine, database: DatabaseDropTarget) => void;
  /** Trains a chapter, or the section it starts, from the row's context menu. */
  onTrain?: (scope: ChapterScope) => void;
  reloadGeneration?: number;
  maxHeight?: string | number;
  repertoire?: boolean;
  /** Each row also shows the game's result, time control and date, as far as the width allows. */
  showDetails?: boolean;
  activeTitle?: LineTitle;
  verifiedRevision?: string;
}) {
  const { t } = useTranslation();
  const [menuTarget, setMenuTarget] = useState<LineMenuTarget | null>(null);
  const [renameTarget, setRenameTarget] = useState<FileGameSnapshot | null>(null);
  const canRename = renamable && repertoire;
  // Selected rows by index, and the row a Shift+click extends from.
  const [selected, setSelected] = useState<ReadonlySet<number>>(() => new Set());
  const selectionAnchor = useRef<number | null>(null);
  // The games the open confirmation deletes, taken when it opened; kept for another try.
  const [pendingDelete, setPendingDelete] = useState<DeleteGameSnapshot[] | null>(null);
  const clearSelection = useCallback(() => {
    selectionAnchor.current = null;
    setSelected((previous) => (previous.size === 0 ? previous : new Set()));
  }, []);
  // A reload, another revision or another file names other games under the same numbers.
  // Another `shown` may hide selected rows, and a hidden game must not be deleted with the others.
  useEffect(clearSelection, [
    clearSelection,
    reloadGeneration,
    verifiedRevision,
    path.id.id,
    shown,
  ]);
  const currentRow = useCallback(
    (row: GameSelectorRow | undefined) =>
      verifiedRevision === undefined || row?.identity?.revision === verifiedRevision
        ? row
        : undefined,
    [verifiedRevision],
  );
  const listGeneration = useRef(reloadGeneration);
  listGeneration.current = reloadGeneration;
  const reloading = useRef(false);
  const [nativeReadLimit] = useState(() => createConcurrencyLimit(NATIVE_READ_CONCURRENCY));
  const loadPage = useCallback(
    async (startIndex: number, stopIndex: number, options?: { signal?: AbortSignal }) => {
      const generation = listGeneration.current;
      try {
        const entries: (readonly [number, GameSelectorRow])[] = [];
        let next = startIndex;
        while (next <= stopIndex && !options?.signal?.aborted) {
          const first = next;
          const data = await nativeReadLimit(() =>
            tauri.readGames(
              path,
              first,
              Math.min(stopIndex, first + READ_PAGE_SIZE_ROWS - 1),
              options,
            ),
          );
          if (data.length === 0) break;
          const page = await Promise.all(
            data.map((game, index) =>
              nativeReadLimit(async () => {
                const identity = { stamp: game.stamp, revision: game.revision };
                if (game.omission === "tooLarge") {
                  return [
                    next + index,
                    {
                      name: t("Files.GameTooLarge"),
                      omission: game.omission,
                      identity,
                    },
                  ] as const;
                }
                try {
                  const { headers } = await parsePGN(game.pgn, undefined, options);
                  const title = repertoire ? lineTitleOf(headers) : { name: getGameName(headers) };
                  return [
                    next + index,
                    {
                      ...title,
                      name: title.name ?? "",
                      section: lineSectionOf(headers),
                      ...(repertoire
                        ? isTrainingPaused(headers) && { trainingPaused: true as const }
                        : {
                            details: {
                              date: headers.date,
                              result: headers.result,
                              time_control: headers.time_control,
                            },
                          }),
                      identity: game.present ? identity : undefined,
                    },
                  ] as const;
                } catch (error) {
                  if (options?.signal?.aborted || errorUnlessCancelled(error) === null) {
                    throw error;
                  }
                  return [
                    next + index,
                    {
                      name: t("Files.GameUnreadable"),
                      omission: "unreadable",
                      identity,
                    },
                  ] as const;
                }
              }),
            ),
          );
          entries.push(...page);
          next += page.length;
        }
        return generation === listGeneration.current ? entries : [];
      } catch (error) {
        if (!options?.signal?.aborted) notifyUnlessCancelled(t("Common.Error"), error);
        return [];
      }
    },
    [path, t, repertoire, nativeReadLimit],
  );
  const loadMoreRows = useVirtualPageLoader(
    `${path.id.id}:${reloadGeneration}:${repertoire}:${verifiedRevision ?? ""}`,
    loadPage,
    (_startIndex, entries) => {
      if (reloading.current) return;
      setGames((previous) => {
        if (entries.length === 0) return previous;
        const next = new Map(previous);
        let changed = false;
        for (const [index, row] of entries) {
          if (!currentRow(row)) continue;
          next.set(index, row);
          changed = true;
        }
        return changed ? next : previous;
      });
    },
  );

  const previousRepertoire = useRef(repertoire);
  useEffect(() => {
    if (previousRepertoire.current === repertoire) return;
    previousRepertoire.current = repertoire;
    setGames(new Map());
  }, [repertoire, setGames]);

  // Rows dropped for a fresh read may come back as other games.
  useEffect(() => {
    if (games.size === 0) clearSelection();
  }, [games, clearSelection]);

  const fontSize = useAtomValue(fontSizeAtom);

  const parentRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const draggableGames = useMemo(
    () => new Map(Array.from(games).filter(([, row]) => !row.omission)),
    [games],
  );
  const dragSnapshot = useRef({ games: draggableGames, total, onMoveLines, onCopyGame });
  dragSnapshot.current = { games: draggableGames, total, onMoveLines, onCopyGame };
  const hasRows = games.size > 0;
  const canMove = !!onMoveLines;
  const canCopy = !!onCopyGame;
  useEffect(() => {
    if (!(canMove || canCopy) || !hasRows || !listRef.current || !parentRef.current) return;
    return attachLineDragController({
      list: listRef.current,
      viewport: parentRef.current,
      snapshot: () => ({
        rows: dragSnapshot.current.games,
        total: dragSnapshot.current.total,
        available: !reloading.current,
      }),
      reorder: canMove
        ? (movement, revision) => {
            void dragSnapshot.current
              .onMoveLines?.(movement, revision)
              .catch((error) => notifyUnlessCancelled(t("Common.Error"), error));
          }
        : undefined,
      copy: canCopy
        ? (line, database) => dragSnapshot.current.onCopyGame?.(line, database)
        : undefined,
    });
  }, [canMove, canCopy, hasRows, path.id.id, reloadGeneration, total, t]);
  const rowCount = shown ? shown.length : total;
  // The virtualizer counts list rows; a row's game is named by its index in the file.
  const gameOfRow = useCallback((row: number) => (shown ? shown[row] : row), [shown]);
  const estimateSize = (row: number) =>
    (ROW_HEIGHT_PX + (shown ? 0 : sectionSpacePx(games.get(row)?.section, row))) * (fontSize / 100);
  const rowVirtualizer = useVirtualizer({
    count: rowCount,
    estimateSize,
    getScrollElement: () => parentRef.current!,
  });
  const sectionSpaces = new Map(
    Array.from(shown ? [] : games)
      .filter(([, game]) => game.section !== undefined)
      .map(([index, game]) => [index, sectionSpacePx(game.section, index)]),
  );
  const sectionLayout = Array.from(sectionSpaces, ([index, space]) => `${index}:${space}`).join();
  const reveal = useRef(revealActivePage);
  if (reloadGeneration > 0) reveal.current = false;
  const previousLayout = useRef({ sectionSpaces, fontSize, rowCount });
  const currentSizes = useRef({ sectionSpaces, estimateSize });
  currentSizes.current = { sectionSpaces, estimateSize };
  const pendingCorrection = useRef<{ offset: number; sectionLayout: string } | null>(null);
  // Apply only after measure() has rendered the new height, before the browser paints.
  useLayoutEffect(() => {
    const pending = pendingCorrection.current;
    pendingCorrection.current = null;
    if (
      pending &&
      pending.sectionLayout === sectionLayout &&
      previousLayout.current.fontSize === fontSize &&
      previousLayout.current.rowCount === rowCount &&
      !reveal.current
    ) {
      rowVirtualizer.scrollToOffset(pending.offset);
    }
  });
  // The virtualizer caches row sizes, so a row that gains or loses a section must be measured again.
  // A layout effect makes measure()'s rerender a sync update that commits before any queued page
  // can join it: a passive effect let a later page render with the remeasure, which dropped this
  // correction and left the next diff comparing against already-remeasured rows (f-20261206-03).
  useLayoutEffect(() => {
    const { sectionSpaces, estimateSize } = currentSizes.current;
    const previous = previousLayout.current;
    previousLayout.current = { sectionSpaces, fontSize, rowCount };
    pendingCorrection.current = null;
    if (previous.fontSize === fontSize && previous.rowCount === rowCount && !reveal.current) {
      const offset = parentRef.current?.scrollTop ?? 0;
      let shift = 0;
      const indices = new Set([...previous.sectionSpaces.keys(), ...sectionSpaces.keys()]);
      for (const index of indices) {
        if ((previous.sectionSpaces.get(index) ?? 0) === (sectionSpaces.get(index) ?? 0)) continue;
        const item = rowVirtualizer.measurementsCache[index];
        if (item && item.start < offset) shift += estimateSize(index) - item.size;
      }
      if (shift !== 0) pendingCorrection.current = { offset: offset + shift, sectionLayout };
    }
    rowVirtualizer.measure();
  }, [fontSize, rowVirtualizer, sectionLayout, rowCount]);
  const virtualItems = rowVirtualizer.getVirtualItems();
  const totalSize = rowVirtualizer.getTotalSize();
  // React Virtual returns a fresh array on each read.  Effects depend only on
  // this stable primitive range, not on the ephemeral array/getter result.
  const visibleStart = virtualItems[0]?.index ?? -1;
  const visibleEnd = virtualItems.at(-1)?.index ?? -1;
  const reloadRows = useRef({ games, visibleStart, visibleEnd, gameOfRow, rowCount });
  reloadRows.current = { games, visibleStart, visibleEnd, gameOfRow, rowCount };
  useEffect(() => {
    if (reloadGeneration === 0) return;
    const controller = new AbortController();
    const generation = reloadGeneration;
    const snapshot = reloadRows.current;
    const indices = new Set(snapshot.games.keys());
    for (
      let row = Math.max(0, snapshot.visibleStart);
      row <= Math.min(snapshot.rowCount - 1, Math.max(0, snapshot.visibleEnd));
      row += 1
    )
      indices.add(snapshot.gameOfRow(row));
    const current = Array.from(indices).filter((index) => index < total);
    reloading.current = true;
    const reload = async () => {
      const rows = new Map<number, GameSelectorRow>();
      for (const [start, end] of contiguousRanges(current)) {
        if (controller.signal.aborted) break;
        for (const [index, row] of await loadPage(start, end, { signal: controller.signal }))
          rows.set(index, row);
      }
      return rows;
    };
    void reload().then((rows) => {
      if (controller.signal.aborted || listGeneration.current !== generation) return;
      reloading.current = false;
      setGames(rows);
    });
    return () => {
      controller.abort();
      reloading.current = false;
    };
  }, [reloadGeneration, path.id.id, total, loadPage, setGames]);

  // Use a single offset write, without scrollToIndex's queued retries, so user scrolling wins.
  useEffect(() => {
    if (!revealActivePage || !reveal.current) return;
    const activeRow = shown ? shown.indexOf(activePage) : activePage;
    if (activeRow < 0) return;
    const offset = rowVirtualizer.getOffsetForIndex(activeRow, "auto");
    if (offset) rowVirtualizer.scrollToOffset(offset[0]);
  }, [
    revealActivePage,
    activePage,
    shown,
    sectionLayout,
    fontSize,
    rowVirtualizer,
    visibleStart,
    visibleEnd,
    totalSize,
  ]);
  const stopReveal = () => {
    reveal.current = false;
    pendingCorrection.current = null;
  };

  useEffect(() => {
    if (games.size === 0) {
      const first = Array.from({ length: Math.min(INITIAL_LOAD_ROWS, rowCount) }, (_, row) =>
        gameOfRow(row),
      );
      for (const [start, end] of contiguousRanges(first)) void loadMoreRows(start, end);
    }
    if (visibleStart >= 0 && visibleEnd >= visibleStart) {
      const visible: number[] = [];
      for (let row = visibleStart; row <= Math.min(visibleEnd, rowCount - 1); row += 1)
        visible.push(gameOfRow(row));
      // Neighbours in `shown` may be far apart in the file: each run is its own read.
      for (const [start, end] of contiguousRanges(visible)) {
        const unloaded = visible.some(
          (index) => index >= start && index <= end && !currentRow(games.get(index)),
        );
        if (unloaded) void loadMoreRows(start, end);
      }
    }
  }, [games, loadMoreRows, rowCount, gameOfRow, visibleStart, visibleEnd, currentRow]);

  const selectRow = selectable
    ? (index: number, range: boolean) => {
        const anchor = selectionAnchor.current;
        const deletable = deletableSnapshot(index, currentRow(games.get(index))) !== null;
        setSelected((previous) => {
          const next = new Set(previous);
          if (range && anchor !== null) {
            // The range is what stands between the two rows, whatever the order.
            const ends = shown ? [shown.indexOf(anchor), shown.indexOf(index)] : [anchor, index];
            for (let row = Math.min(...ends); row <= Math.max(...ends); row += 1) {
              const at = gameOfRow(row);
              if (deletableSnapshot(at, currentRow(games.get(at)))) next.add(at);
            }
            return next;
          }
          // Only a game that can be deleted is selected; it may still start a range.
          if (previous.has(index)) next.delete(index);
          else if (deletable) next.add(index);
          return next;
        });
        // A first Shift+click starts the range it cannot extend yet.
        if (!range || anchor === null) selectionAnchor.current = index;
      }
    : undefined;
  const selectedSnapshots = () =>
    [...selected]
      .sort((a, b) => a - b)
      .map((index) => deletableSnapshot(index, currentRow(games.get(index))))
      .filter((snapshot): snapshot is DeleteGameSnapshot => snapshot !== null);
  // The list no longer matches the file.
  const refreshAfterTagWrite = () => {
    onFileChanged?.();
    setGames(new Map());
  };
  // A section or name written to one line, shown at once.
  const showTagWrite = (
    index: number,
    written: WriteStamp,
    readRevision: string,
    edit: (row: GameSelectorRow) => GameSelectorRow,
  ) => {
    onFileChanged?.();
    const confirmed = certainWriteIdentity(written);
    if (!confirmed) {
      setGames(new Map());
      return;
    }
    // This write moved the file on by one revision and changed only this line, so rows read at
    // the edited revision are still current. An older row must stay refused.
    setGames((previous) =>
      advanceRowsAfterTagWrite(previous, index, confirmed, readRevision, edit),
    );
  };
  const list = (
    <ScrollArea
      viewportRef={parentRef}
      h={maxHeight === undefined ? "100%" : totalSize}
      mah={maxHeight}
      onWheelCapture={stopReveal}
      onTouchMoveCapture={stopReveal}
      onPointerDownCapture={stopReveal}
      onKeyDownCapture={stopReveal}
      onFocusCapture={stopReveal}
    >
      <Box
        ref={listRef}
        role="list"
        className={showDetails ? classes.detailed : undefined}
        aria-label={t("Common.Games", { context: repertoire ? "chapter" : undefined })}
        style={{
          height: totalSize,
          width: "100%",
          position: "relative",
        }}
      >
        {rowVirtualizer.getVirtualItems().map((virtualRow) => {
          const index = gameOfRow(virtualRow.index);
          const game = currentRow(games.get(index));
          return (
            <GameRow
              key={index}
              index={index}
              game={game}
              section={shown ? undefined : game?.section}
              repertoire={repertoire}
              showDetails={showDetails}
              title={index === activePage ? activeTitle : undefined}
              setPage={setPage}
              deleteGames={deleteGames}
              selected={selectable ? selected.has(index) : undefined}
              onSelect={selectRow}
              note={rowNote?.(index)}
              activePage={activePage}
              onActivate={onActivate}
              onOpenInBackground={onOpenInBackground}
              rowHeight={ROW_HEIGHT_PX * (fontSize / 100)}
              onRowMenu={editableSections || canRename ? setMenuTarget : undefined}
              editableSections={editableSections}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                width: "100%",
                height: virtualRow.size,
                transform: `translateY(${virtualRow.start}px)`,
              }}
            />
          );
        })}
      </Box>
      {menuTarget && (
        <LineSectionEditor
          file={path}
          target={menuTarget}
          onClose={() => setMenuTarget(null)}
          onRename={
            canRename
              ? () => {
                  const { index, stamp, revision } = menuTarget;
                  setMenuTarget(null);
                  setRenameTarget({ index, stamp, revision });
                }
              : undefined
          }
          onTrain={
            onTrain
              ? (kind) => {
                  const { index, stamp } = menuTarget;
                  setMenuTarget(null);
                  onTrain({ kind, index, stamp });
                }
              : undefined
          }
          onRefresh={refreshAfterTagWrite}
          onSaved={(index, section, written) =>
            showTagWrite(index, written, menuTarget.revision, (row) => ({ ...row, section }))
          }
          onTrainingSaved={(index, paused, written) =>
            showTagWrite(index, written, menuTarget.revision, (row) => {
              const { trainingPaused: _, ...rest } = row;
              return paused ? { ...rest, trainingPaused: true } : rest;
            })
          }
        />
      )}
      {renameTarget && (
        <LineRenameModal
          file={path}
          target={renameTarget}
          onClose={() => setRenameTarget(null)}
          onRefresh={refreshAfterTagWrite}
          onSaved={(index, headers, written) => {
            const title = lineTitleOf(headers);
            showTagWrite(index, written, renameTarget.revision, (row) => ({
              ...row,
              name: title.name ?? "",
              idea: title.idea,
            }));
          }}
        />
      )}
    </ScrollArea>
  );
  if (!selectable) return list;
  const count = selected.size;
  return (
    <Box h="100%" style={{ display: "flex", flexDirection: "column" }}>
      {count > 0 && deleteGames && (
        <Group
          gap="xs"
          px="xs"
          py={4}
          wrap="nowrap"
          justify="space-between"
          className={classes.selectionBar}
          data-games-selection={count}
        >
          <Text fz="sm" truncate>
            {t("Files.SelectedGames", { count, context: repertoire ? "chapter" : undefined })}
          </Text>
          <Group gap="xs" wrap="nowrap">
            <Button size="compact-xs" variant="subtle" onClick={clearSelection}>
              {t("Files.ClearSelection")}
            </Button>
            <Button
              size="compact-xs"
              color="danger"
              variant="light"
              leftSection={<Trash2 size={12} />}
              onClick={() => setPendingDelete(selectedSnapshots())}
            >
              {t("Files.RemoveSelected")}
            </Button>
          </Group>
        </Group>
      )}
      {deleteGames && (
        <ConfirmModal
          title={t("Files.RemoveGames", {
            count: pendingDelete?.length ?? 0,
            context: repertoire ? "chapter" : undefined,
          })}
          description={t("Files.RemoveGamesConfirm", {
            count: pendingDelete?.length ?? 0,
            context: repertoire ? "chapter" : undefined,
          })}
          opened={pendingDelete !== null}
          onClose={() => setPendingDelete(null)}
          onConfirm={async () => {
            if (!pendingDelete || pendingDelete.length === 0) return;
            await deleteGames(pendingDelete);
            clearSelection();
          }}
        />
      )}
      <Box flex="1 1 0" mih={0}>
        {list}
      </Box>
    </Box>
  );
}

function GameRow({
  style,
  index,
  game,
  section,
  setPage,
  activePage,
  deleteGames,
  selected,
  onSelect,
  note,
  onActivate,
  onOpenInBackground,
  rowHeight,
  onRowMenu,
  editableSections,
  repertoire,
  showDetails,
  title,
}: {
  style?: React.CSSProperties;
  index: number;
  game: GameSelectorRow | undefined;
  /** The section shown above the row, when the list shows sections. */
  section: string | undefined;
  setPage: (v: number) => void;
  activePage: number;
  deleteGames?: DeleteGames;
  /** Whether the row is selected; absent when the list has no selection. */
  selected?: boolean;
  /** Toggles the row, or with `range` extends the selection to it. */
  onSelect?: (index: number, range: boolean) => void;
  note?: string;
  onActivate?: (index: number) => void | Promise<void>;
  /** Opens a game in a tab behind the shown one: wheel click, or Ctrl/Cmd+click without selection. */
  onOpenInBackground?: (index: number) => void | Promise<void>;
  rowHeight: number;
  /** Opens the row's context menu: renaming and, where editable, its section. */
  onRowMenu?: (target: LineMenuTarget) => void;
  editableSections: boolean;
  repertoire: boolean;
  showDetails: boolean;
  title?: LineTitle;
}) {
  const { t, i18n } = useTranslation();
  const [deleteModal, toggleDelete] = useToggle();
  const [deleteSnapshot, setDeleteSnapshot] = useState<DeleteGameSnapshot | null>(null);
  const deletable = deletableSnapshot(index, game);
  const omitted = game?.omission === "tooLarge";
  const identity = game?.identity;
  const openRowMenu =
    onRowMenu && identity && !game?.omission
      ? (x: number, y: number, nameFirst: boolean) =>
          onRowMenu({
            index,
            section,
            stamp: identity.stamp,
            revision: identity.revision,
            x,
            y,
            nameFirst,
            sections: editableSections,
            ...(repertoire ? { trainingPaused: game?.trainingPaused === true } : {}),
          })
      : undefined;
  const activation = gameRowActivation(index, onActivate ?? setPage);
  const rowControl = {
    ...activation,
    ...(onOpenInBackground && rowWheelOpen(() => void onOpenInBackground(index))),
    onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
      activation.onKeyDown(event);
      // A button selects on Space as a click does; Enter keeps opening the game.
      if (event.key !== " " || event.repeat || event.target !== event.currentTarget) return;
      event.preventDefault();
      setPage(index);
    },
  };

  return (
    <div
      role="listitem"
      className={classes.slot}
      data-line-index={index}
      style={style}
      onContextMenu={
        openRowMenu
          ? (event) => {
              event.preventDefault();
              const bounds = event.currentTarget.getBoundingClientRect();
              const keyboard = event.clientX === 0 && event.clientY === 0;
              openRowMenu(
                keyboard ? bounds.left : event.clientX,
                keyboard ? bounds.bottom : event.clientY,
                false,
              );
            }
          : undefined
      }
    >
      {deleteGames && (
        <ConfirmModal
          title={t("Files.RemoveGame", { context: repertoire ? "chapter" : undefined })}
          description={t("Files.RemoveGameConfirm", {
            context: repertoire ? "chapter" : undefined,
          })}
          opened={deleteModal}
          onClose={() => {
            toggleDelete(false);
            setDeleteSnapshot(null);
          }}
          onConfirm={() => {
            if (!deleteSnapshot) throw new Error("Deletion confirmation has no game snapshot");
            return deleteGames([deleteSnapshot]);
          }}
        />
      )}
      {section !== undefined && (
        <div className={classes.section} data-line-part="section">
          {section && (
            <Text fz="sm" fw={600} truncate>
              {section}
            </Text>
          )}
        </div>
      )}
      {/* The row control and its actions are siblings, so no button sits inside another control. */}
      <Group
        data-line-part="line"
        style={{ height: rowHeight, flex: "none" }}
        wrap="nowrap"
        gap="xs"
        className={cx(classes.row, {
          [classes.active]: index === activePage,
        })}
      >
        {selected !== undefined && (
          <Checkbox
            size="xs"
            ml="xs"
            checked={selected}
            disabled={!deletable}
            aria-label={t("Files.SelectGame", {
              number: index + 1,
              context: repertoire ? "chapter" : undefined,
            })}
            onChange={() => onSelect?.(index, false)}
          />
        )}
        <Group
          role="button"
          aria-current={index === activePage ? "true" : undefined}
          aria-disabled={omitted || undefined}
          aria-description={section || undefined}
          {...(omitted ? {} : rowControl)}
          {...moveKeyReleasesFocus}
          wrap="nowrap"
          gap="xs"
          className={classes.rowControl}
          onClick={(event) => {
            if (onSelect && (event.shiftKey || event.ctrlKey || event.metaKey)) {
              onSelect(index, event.shiftKey);
              return;
            }
            if (omitted) return;
            if (onOpenInBackground && isBackgroundClick(event)) {
              void onOpenInBackground(index);
              return;
            }
            setPage(index);
          }}
        >
          <Text fz="xs" c="dimmed" className={classes.index}>
            {formatNumber(index + 1, i18n.language)}
          </Text>
          <Text fz="sm" truncate flex={1} lh="sm">
            {title || game ? <GameTitle title={title ?? game!} repertoire={repertoire} /> : "..."}
          </Text>
          {showDetails && game?.details && <GameDetails details={game.details} />}
          {game?.trainingPaused && <TrainingPauseText state="all" />}
          {note && (
            <Text
              fz="xs"
              c="dimmed"
              truncate
              maw="50%"
              // Without the delete button nothing else keeps the note off the list's edge.
              mr={deleteGames ? undefined : "xs"}
              data-outside-game={index}
              data-tooltip={note}
            >
              {note}
            </Text>
          )}
        </Group>
        {deleteGames && (
          <IconAction
            label={t("Files.RemoveGame", { context: repertoire ? "chapter" : undefined })}
            disabled={!deletable}
            onClick={() => {
              if (!deletable) return;
              setDeleteSnapshot(deletable);
              toggleDelete(true);
            }}
            variant="subtle"
            color="danger"
            size="xs"
            mr="xs"
            className={classes.rowAction}
          >
            <Trash2 size={12} />
          </IconAction>
        )}
        {openRowMenu && editableSections && (
          <IconAction
            label={
              section === undefined
                ? t("Files.LineSection.Start", { defaultValue: "Start section here" })
                : t("Files.LineSection.Title", { defaultValue: "Section" })
            }
            onClick={(event) => {
              const bounds = event.currentTarget.getBoundingClientRect();
              openRowMenu(bounds.left, bounds.bottom, section === undefined);
            }}
            variant="subtle"
            size="sm"
            mr="xs"
            className={classes.rowAction}
          >
            <SeparatorHorizontal size={14} />
          </IconAction>
        )}
      </Group>
    </div>
  );
}

/** A cell stays in place when its value is missing, so the columns line up from row to row. */
function GameDetails({ details }: { details: NonNullable<GameSelectorRow["details"]> }) {
  const { t } = useTranslation();
  const timeControl = timeControlLabel(details.time_control, t);
  return (
    <Group gap="sm" wrap="nowrap" pr="sm" c="dimmed" fz="xs" className={classes.details}>
      <span className={classes.result}>
        {/* "*" stands for no result, which an empty cell says as well. */}
        {details.result === "*" ? "" : displayedResult(details.result)}
      </span>
      <span className={classes.timeControl} data-tooltip={timeControl?.full}>
        {timeControl?.short}
      </span>
      <span className={classes.date}>{displayedDate(details.date)}</span>
    </Group>
  );
}
