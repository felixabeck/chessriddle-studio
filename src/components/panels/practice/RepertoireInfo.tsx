import { useOwnerTab, useTabAtom } from "@/state/tabScope";
import {
  Alert,
  Box,
  Button,
  Divider,
  Group,
  Loader,
  Paper,
  Progress,
  Stack,
  Text,
  SegmentedControl,
  ThemeIcon,
  Tooltip,
  UnstyledButton,
} from "@mantine/core";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  Flag,
  Info,
  ListTree,
  Merge,
  Play,
  SlidersHorizontal,
  Tag,
} from "lucide-react";
import { useAtom, useAtomValue, useSetAtom, useStore as useAtomStore } from "jotai";
import {
  lazy,
  Suspense,
  useCallback,
  useContext,
  useDeferredValue,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { useFormatSan } from "@/hooks/useFormatSan";
import { useStore } from "zustand";
import {
  isTreeViewDeferred,
  useSettledTree,
  useTreeView,
  useTreeViewDeferred,
} from "@/state/deferredTreeView";
import { ResultBar } from "@/components/common/ResultBar";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { shownNode } from "@/state/store/shownTree";
import { TreeStatsLine, useTreeFigures } from "@/components/common/TreeStatsBar";
import { releasePointerFocus } from "@/components/common/MoveCell";
import AppPopover from "@/components/common/AppPopover";
import IconAction from "@/components/common/IconAction";
import { PracticeIcon } from "@/components/common/iconCatalog";
import { focusTokens } from "@/components/common/notationRows";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { getStats } from "@/components/files/opening";
import RepertoireMinGamesSetting from "@/components/settings/RepertoireMinGamesSetting";
import { SettingLabelContext } from "@/components/settings/SettingsLayout";
import {
  confirmedRepliesAtom,
  coverageMinGamesAtom,
  deckAtomFamily,
  invisibleFamily,
  practiceStartRequestFamily,
  repertoireOtherMovesOpenAtom,
  repertoireViewFamily,
  tabsAtom,
  type RepertoireView as RepertoireViewName,
} from "@/state/atoms";
import { selectStripTab } from "@/state/stripTab";
import { formatMoveNumber, formatNumber, roundKeepSum } from "@/utils/format";
import { isPrefix } from "@/utils/misc";
import {
  findBiggestGap,
  findNextGap,
  type PositionMove,
  type TreeCoverage,
} from "@/utils/repertoire";
import { collectNamedPositions, siblingGroupPaths } from "@/utils/namedPositionNesting";
import {
  cardStatuses,
  countRepertoireParts,
  lineAlong,
  placePracticeCards,
  type PartCount,
} from "@/utils/repertoireCounts";
import { lineCardPositions } from "@/utils/repertoireFolders";
import { nodesOfPausedChapters, type PauseChange } from "@/utils/oneReplyTraining";
import {
  isOpenEntry,
  severalReplies,
  tableMovesAt,
  transposingMovesAt,
} from "@/utils/repertoireLines";
import { usePositionNameDialog } from "@/components/boards/PositionNameModal";
import { useNotationFocus } from "@/components/boards/useNotationFocus";
import { NamedPositionList, type NamedPositionEntry } from "./NamedPositionList";
import type { TreeStore } from "@/state/store/tree";
import { getBoardState, getNodeAtPath, type TreeNode } from "@/utils/treeReducer";
import {
  usePositionStatistics,
  usePracticeStatistics,
  type CoverageStatus,
  type PositionStatisticsStatus,
} from "./usePracticeStatistics";
import { useDueFigures } from "./useDueFigures";
import {
  getTabDestinationFile,
  getTabStoredFile,
  isFileBackedTab,
  isTreeTab,
  runTabCreation,
} from "@/utils/tabs";
import { openFile } from "@/utils/openFile";
import { stripPgnExtension } from "@/utils/tabFiles";
import { useFileFreshness } from "@/state/fileFreshness";
import type { FileMetadata } from "@/components/files/file";
import { fileDeckKey } from "@/state/practiceStorage";
import { practiceColorOf } from "@/state/repertoireDocument";
import { deckDueResetKey, deckHasPositions, tabDeckIdentity } from "./useDeckSync";
import { useTabRepertoireDocument } from "./useRepertoireDocument";
import { RetryableLazyPanel } from "@/components/common/PanelErrorBoundary";
import { ChapterColorNotice } from "./ChapterColorNotice";
import { ImportIntoRepertoireModal } from "./ImportIntoRepertoireModal";
import classes from "./RepertoireInfo.module.css";
import paneClasses from "@/components/common/PaneTabs.module.css";
import { useSearchIndexText } from "@/components/panels/database/SearchIndexNotice";

function numberedMoveText(
  halfMoves: number,
  san: string,
  formatSan: (san: string) => string,
): string {
  return `${formatMoveNumber(halfMoves)} ${formatSan(san)}`;
}

/** What the panel shows: the table (the default) or one of the lists opened from it. */
type PanelView = "table" | "lines" | "replies";

// The Games view loads with the file's game list, outside the board route.
const RepertoireGamesView = lazy(() =>
  import("./RepertoireGamesView").then((module) => ({ default: module.RepertoireGamesView })),
);

/** A row of the Repertoire panel's table. */
type TableRow = PositionMove & {
  /** The tree's node of a move the repertoire holds; absent for a database move. */
  node?: TreeNode;
  /** Held where the position is reached by another move order. */
  transposed: boolean;
  /** Inside Start: coverage and practice count it. */
  inStart: boolean;
};

/**
 * The Repertoire panel of a repertoire board: the opening tree at the current position with the
 * reference database's statistics, the coverage, the gaps, the named positions and the checks. While the
 * board's moves are hidden or a drill runs it shows a neutral placeholder.
 */
function RepertoireInfo() {
  const { t } = useTranslation();
  const [currentTab] = useOwnerTab();
  const [chosenView, setView] = useAtom(useTabAtom(repertoireViewFamily));
  // A repertoire's tree tab switches between its tree, its chapters (the games of its file,
  // f-20261212-08, O9) and its lines in their groups (the folder marks, f-20261212-06, O10).
  // The tab of one of several chapters keeps the list of them, to go through them in one tab, and
  // the way back to the repertoire.
  const treeTab = isTreeTab(currentTab);
  const chapterTab = isFileBackedTab(currentTab) && currentTab.gameOrigin.file.numGames > 1;
  if (!treeTab && !chapterTab) return <RepertoireTreeInfo />;
  const view = treeTab || chosenView === "games" ? chosenView : "tree";
  return (
    <Stack h="100%" gap={0}>
      <Group px="sm" pt="sm" gap="xs">
        {chapterTab && <BackToRepertoire file={currentTab.gameOrigin.file} />}
        <SegmentedControl
          size="xs"
          value={view}
          onChange={(value) => setView(isRepertoireView(value) ? value : "tree")}
          data={[
            {
              value: "tree",
              label: treeTab ? t("Repertoire.View.Tree") : t("Repertoire.View.ThisChapter"),
            },
            { value: "games", label: t("Repertoire.View.Games") },
            ...(treeTab ? [{ value: "folders", label: t("Repertoire.View.Folders") }] : []),
          ]}
          data-repertoire-view={view}
        />
      </Group>
      <Box flex="1 1 0" mih={0}>
        {view === "games" ? (
          <BoardGames
            file={currentTab.gameOrigin.file}
            tabId={currentTab.value}
            openGame={chapterTab ? currentTab.gameOrigin.gameNumber : undefined}
          />
        ) : (
          <RepertoireTreeInfo />
        )}
      </Box>
    </Stack>
  );
}

/** In a chapter's tab: shows the repertoire's own tab, opened again when it was closed. */
function BackToRepertoire({ file }: { file: FileMetadata }) {
  const { t } = useTranslation();
  const setTabs = useSetAtom(tabsAtom);
  const name = stripPgnExtension(file.name);
  return (
    <Button
      size="xs"
      variant="subtle"
      maw="100%"
      leftSection={<ArrowLeft size="0.875rem" />}
      aria-label={t("Repertoire.View.BackTo", { name })}
      data-tooltip={t("Repertoire.View.BackTo", { name })}
      onClick={() =>
        void runTabCreation({
          create: () => openFile(file, setTabs),
          onError: (error) => notifyUnlessCancelled(t("Common.Error"), error),
        })
      }
      data-back-to-repertoire
    >
      {name}
    </Button>
  );
}

function isRepertoireView(value: string): value is RepertoireViewName {
  return value === "tree" || value === "games" || value === "folders";
}

/** The Games view beside a board: with the file's document and the position on the board. */
function BoardGames({
  file,
  tabId,
  openGame,
}: {
  file: FileMetadata;
  tabId: string;
  openGame?: number;
}) {
  const store = useContext(TreeStateContext)!;
  const root = useStore(store, (s) => s.root);
  // In Read a move the repertoire does not hold counts too: the list follows the board shown.
  const boardFen = useStore(store, (s) => shownNode(s).fen);
  const { verifiedRevision } = useFileFreshness(tabId);
  const document = useTabRepertoireDocument(file.handle, store, root, verifiedRevision);
  return (
    <Suspense fallback={null}>
      <RepertoireGamesView
        file={file}
        document={document}
        tabId={tabId}
        boardFen={boardFen}
        openGame={openGame}
      />
    </Suspense>
  );
}

function RepertoireTreeInfo() {
  const { t } = useTranslation();
  const store = useContext(TreeStateContext)!;
  const hidden = useAtomValue(useTabAtom(invisibleFamily));
  const drilling = useStore(store, (s) => s.practicePath !== null);
  if (hidden || drilling) {
    return (
      <Stack h="100%" p="sm" justify="center" align="center" data-repertoire-placeholder>
        <Text fz="sm" c="dimmed" ta="center">
          {t("Board.Repertoire.Hidden")}
        </Text>
      </Stack>
    );
  }
  return <RepertoireView />;
}

/** The move table's columns: room for a numbered move at any text size, then fixed widths. */
const MOVE_COLUMN_MIN_WIDTH = "6em";
const SHARE_COLUMN_WIDTH = 50;
const GAMES_COLUMN_WIDTH = 70;
const RESULTS_COLUMN_WIDTH = 100;
const LINES_COLUMN_WIDTH = 50;
const COVERAGE_COLUMN_WIDTH = 120;
/** Room for "100%" at any text size. */
const COVERAGE_TEXT_WIDTH = "2.75em";

function RepertoireView() {
  const { t, i18n } = useTranslation();
  const atoms = useAtomStore();
  const store = useContext(TreeStateContext)!;
  // The whole-tree figures follow the settled tree, so an edit paints first. The cursor and its
  // node are deferred with it: React returns every deferred value of one render from the same
  // committed render, so they always belong to `root`, and an edit or a move to another position
  // leaves this view's urgent render with nothing new to draw.
  const { root, headers, pending: treePending } = useSettledTree(store);
  // The cursor from the same view as the tree (the retained one while a file install defers it).
  const liveRoot = useTreeView(store, (s) => s.root);
  const livePosition = useTreeView(store, (s) => s.position);
  const readLine = useTreeView(store, (s) => s.readLine);
  // The node on the board: a move played in Read beside the repertoire is no node of the tree
  // (row 75). The tree's own and transposing moves are then none, and the table lists only the
  // reference moves of the shown position.
  const liveNode = useMemo(
    () => shownNode({ root: liveRoot, position: livePosition, readLine }),
    [liveRoot, livePosition, readLine],
  );
  const liveDocumentNode = useMemo(
    () => getNodeAtPath(liveRoot, livePosition),
    [liveRoot, livePosition],
  );
  const position = useDeferredValue(livePosition);
  const currentNode = useDeferredValue(liveNode);
  // The tree's node at the cursor, for what is numbered from the cursor's path (the lines list).
  const documentNode = useDeferredValue(liveDocumentNode);
  const onTrialMove = useDeferredValue(readLine !== null && readLine.ply > 0);
  const pending = treePending || position !== livePosition || currentNode !== liveNode;
  // Acts on a settled figure only while its tree and headers are the store's.
  const isSettledCurrent = useCallback(() => {
    const state = store.getState();
    return state.root === root && state.headers === headers;
  }, [store, root, headers]);
  const goToMove = useCallback(
    (path: number[]) => {
      if (isSettledCurrent()) store.getState().goToMove(path);
    },
    [store, isSettledCurrent],
  );
  // A clicked move plays its sound; jumps to a position (gaps, entries) stay silent.
  const goToMoveWithSound = useCallback(
    (path: number[]) => {
      if (isSettledCurrent()) store.getState().goToMoveWithSound(path);
    },
    [store, isSettledCurrent],
  );
  const makeMove = useStore(store, (s) => s.makeMove);
  const makeMoves = useStore(store, (s) => s.makeMoves);
  const setStart = useStore(store, (s) => s.setStart);

  const [currentTab] = useOwnerTab();
  const minGames = useAtomValue(coverageMinGamesAtom);
  const repertoireView = useAtomValue(useTabAtom(repertoireViewFamily));

  // The file's practice deck, read only (the Practice panel is its only writer): the due counts.
  const deckIdentity = tabDeckIdentity(currentTab);
  const deck = useAtomValue(deckAtomFamily(fileDeckKey(deckIdentity.file)));
  // A game without its own colour is the repertoire's colour (O2), read from the file's document.
  const repertoireDocument = useTabRepertoireDocument(
    getTabStoredFile(currentTab)?.handle,
    store,
    root,
  );
  // While the deck loads or cannot be read the due figures are absent; the line figures show.
  const deckPositions = deckHasPositions(deck) ? deck.positions : undefined;
  // The deck's next due time, read again once it has passed: the due counts then include that card.
  const nextDue = useDueFigures(
    () => (deckPositions ? getStats([...deckPositions]).nextDue : null),
    (due) => due,
    deckDueResetKey(deckIdentity, currentTab),
  );
  const nextDueTime = nextDue?.getTime() ?? null;
  const showDue = deckPositions !== undefined;

  const orientation = practiceColorOf(headers.orientation, repertoireDocument);
  const {
    statisticsResult: coverageResult,
    statisticsStatus: coverageStatus,
    coverageMap,
    retryStatistics: retryCoverage,
    loadingProgress,
    indexing,
    referenceDb,
    selectedReference,
    statisticsIdentity,
  } = usePracticeStatistics(orientation);

  // The cursor's statistics: from the store, or a one-position read of their own that never waits
  // for the whole tree's request.
  const {
    entry: positionEntry,
    status: positionStatus,
    retry: retryPosition,
  } = usePositionStatistics(currentNode.fen, statisticsIdentity, referenceDb);

  // The cursor's figures, for a Read tab's right arrow (the move played most often). Keyed by the
  // position, so figures of another position never decide; absent figures are cleared.
  useEffect(() => {
    const games = positionEntry
      ? Object.fromEntries(
          positionEntry.moves.map((move) => [move.move, move.white + move.draw + move.black]),
        )
      : null;
    store
      .getState()
      .setNextMoveFigures(games ? { boardState: getBoardState(currentNode.fen), games } : null);
    return () => store.getState().setNextMoveFigures(null);
  }, [currentNode.fen, positionEntry, store]);

  const startPath = useMemo(() => headers.start || [], [headers.start]);
  const hasStart = headers.start != null && headers.start.length > 0;
  // A tree tab holds the whole repertoire: a Start would take every other part out of
  // practice, and "Train this part" trains one part. Its board therefore gets no Start hint
  // and no "Mark as start" in the move menu.
  const treeTab = currentTab?.type === "analysis" && isTreeTab(currentTab);
  const isBeforeStart =
    hasStart && position.length < startPath.length && isPrefix(position, startPath);
  const isEmptyTree = root.children.length === 0;

  // Where the cards belong changes with the tree only; the deck's states are summed over it.
  const placedCards = useMemo(
    () => (isTreeViewDeferred(store) ? null : placePracticeCards(root, orientation, startPath)),
    [orientation, root, startPath, store],
  );
  // Lines, cards and due cards below every node, recomputed when the tree or the deck changes and
  // when a card falls due. No card falls due before the deck's next due time, so counting just
  // before it gives the states of now; when it passes, the hook above re-renders this view.
  const partCounts = useMemo(() => {
    if (!placedCards) return null;
    return countRepertoireParts(root, placedCards, {
      positions: deckPositions ?? [],
      now: nextDueTime !== null ? new Date(nextDueTime - 1) : new Date(),
    });
  }, [deckPositions, nextDueTime, placedCards, root]);

  // Every move the tree holds at the cursor's position (`tableMovesAt`, d-20261202-87).
  const repertoireMoves = useMemo(
    () => (isTreeViewDeferred(store) || onTrialMove ? [] : tableMovesAt(root, position, startPath)),
    [position, root, startPath, store, onTrialMove],
  );

  const { heldRows, otherRows } = useMemo(() => {
    const movesFromDb = positionEntry?.moves ?? [];
    const total = positionEntry?.total ?? 0;
    const dbMoveMap = new Map(movesFromDb.map((m) => [m.move, m]));
    const statisticsOf = (san: string) => {
      const dbMove = dbMoveMap.get(san);
      const games = dbMove ? dbMove.white + dbMove.draw + dbMove.black : 0;
      return {
        games,
        totalGames: total,
        frequency: total > 0 ? games / total : 0,
        white: dbMove && games > 0 ? dbMove.white / games : 0,
        draw: dbMove && games > 0 ? dbMove.draw / games : 0,
        black: dbMove && games > 0 ? dbMove.black / games : 0,
      };
    };
    // At the opponent's turn a recorded move into a position the tree holds after another move order
    // is held there, as the coverage counts it (f-20261212-13).
    const transposing =
      isTreeViewDeferred(store) || onTrialMove
        ? []
        : transposingMovesAt(
            root,
            position,
            startPath,
            orientation,
            movesFromDb.map((dbMove) => dbMove.move),
          );
    const held: TableRow[] = [...repertoireMoves, ...transposing].map((move) => ({
      san: move.san,
      ...statisticsOf(move.san),
      inRepertoire: true,
      coverage: coverageMap?.get(move.path.join(",")),
      path: move.path,
      node: move.node,
      transposed: move.transposed,
      inStart: isPrefix(startPath, move.path),
    }));
    // Most played first; moves without games after them, in tree order (the sort is stable).
    held.sort((a, b) => (b.games > 0 ? b.games : -1) - (a.games > 0 ? a.games : -1));
    const heldSans = new Set(held.map((row) => row.san));
    const positionInStart = isPrefix(startPath, position);
    const other: TableRow[] = movesFromDb
      .filter((dbMove) => !heldSans.has(dbMove.move))
      .map((dbMove) => ({
        san: dbMove.move,
        ...statisticsOf(dbMove.move),
        inRepertoire: false,
        coverage: 0,
        path: [],
        transposed: false,
        inStart: positionInStart,
      }))
      .sort((a, b) => b.games - a.games);
    return { heldRows: held, otherRows: other };
  }, [
    positionEntry,
    repertoireMoves,
    coverageMap,
    startPath,
    position,
    orientation,
    root,
    store,
    onTrialMove,
  ]);

  const handleMoveClick = useCallback(
    (move: TableRow) => {
      // The row belongs to the settled cursor; a move is added at the store's cursor.
      const cursor = store.getState().position;
      const sameCursor =
        cursor.length === position.length &&
        isPrefix(cursor, position) &&
        store.getState().currentNode() === currentNode;
      if (!isSettledCurrent() || !sameCursor) return;
      if (!move.inRepertoire) {
        makeMove({ payload: move.san });
      } else if (move.node?.san === move.san) {
        goToMoveWithSound(move.path);
      } else {
        // A move into a position held after another move order (the root too, path []): its node
        // is that order's move, so the jump stays silent rather than sound another move.
        goToMove(move.path);
      }
    },
    [goToMove, goToMoveWithSound, makeMove, isSettledCurrent, store, position, currentNode],
  );

  const nextGap = useMemo(
    () =>
      coverageResult
        ? findNextGap(
            root,
            position,
            orientation,
            coverageResult.coverageMap,
            coverageResult.gamesMap,
            coverageResult.missingGamesMap,
            minGames,
          )
        : null,
    [root, position, orientation, coverageResult, minGames],
  );

  const biggestGap = useMemo(
    () =>
      coverageResult
        ? findBiggestGap(
            root,
            orientation,
            coverageResult.coverageMap,
            coverageResult.gamesMap,
            coverageResult.missingGamesMap,
            minGames,
            startPath,
          )
        : null,
    [root, orientation, coverageResult, startPath, minGames],
  );

  // The gap finders leave out the start position, so an opponent's move without an answer right there
  // has a row of its own. An empty tree has no answer to anything and shows none.
  const startGap =
    !isEmptyTree && coverageResult?.missingMovesMap.has(startPath.join(",")) ? startPath : null;

  const { focusAt, clearFocus } = useNotationFocus();
  // "Train this part": focus the part, open Practice and hand it the focus to start once its deck
  // is ready (a one-shot request that the Practice panel takes over).
  const trainPart = useCallback(
    (path: number[]) => {
      if (!currentTab) return;
      focusAt(path);
      const state = store.getState();
      const tokens = focusTokens(state.root, path);
      if (tokens.length === 0) return;
      atoms.set(practiceStartRequestFamily(currentTab.value), {
        documentId: state.documentId,
        tokens,
      });
      selectStripTab(atoms, currentTab.value, "practice");
    },
    [atoms, currentTab, focusAt, store],
  );

  const [importOpen, setImportOpen] = useState(false);
  // Not stored: the panel opens on the table, and a list shows only while the user asked for it.
  const [shownView, setShownView] = useState<PanelView>("table");
  // A tree tab's Folders view is the lines list grouped by folder (f-20261212-06): it takes
  // precedence over a list the Tree view had open, and switching the view goes back to the table.
  const folders = treeTab && repertoireView === "folders";
  const [shownFor, setShownFor] = useState(folders);
  if (shownFor !== folders) {
    setShownFor(folders);
    setShownView("table");
  }
  const linesShown = folders || shownView === "lines";
  // Each line's card positions follow the tree, its colour and Start and the card placement only, so moving
  // the cursor in the list reuses them; nothing is computed while the lines list is not shown.
  const lineCards = useMemo(
    () =>
      linesShown && placedCards
        ? lineCardPositions(root, orientation, placedCards, startPath)
        : null,
    [linesShown, placedCards, root, orientation, startPath],
  );
  // The deck's card states, read again when the deck changes and when a card falls due; absent
  // while the deck loads or cannot be read (the folders then show no learned or due figures).
  const statuses = useMemo(
    () =>
      linesShown && deckPositions
        ? cardStatuses(deckPositions, nextDueTime !== null ? new Date(nextDueTime - 1) : new Date())
        : null,
    [linesShown, deckPositions, nextDueTime],
  );
  const commandSaving = useStore(store, (s) => s.readCommandSave !== null);
  // "Train" on a folder: open Practice and hand it the folder and the position its lines are
  // listed at; Practice reads the folder's cards when its deck is ready (a one-shot request).
  const trainFolder = useCallback(
    (folder: string) => {
      if (!currentTab) return;
      const state = store.getState();
      atoms.set(practiceStartRequestFamily(currentTab.value), {
        documentId: state.documentId,
        tokens: focusTokens(state.root, position),
        folder,
      });
      selectStripTab(atoms, currentTab.value, "practice");
    },
    [atoms, currentTab, position, store],
  );

  // The merged tree does not show which chapters are paused, and so which moves no active chapter
  // trains; the file's document does.
  const mergedDocument =
    treeTab && repertoireDocument?.status === "ready" && repertoireDocument.tree !== null
      ? repertoireDocument
      : null;
  const inactive = useMemo(
    () => (mergedDocument ? nodesOfPausedChapters(root, mergedDocument) : undefined),
    [mergedDocument, root],
  );
  const chapterOnly =
    !treeTab && isFileBackedTab(currentTab) && currentTab.gameOrigin.file.numGames > 1;
  // Only a stored repertoire is trained. In a tree tab the paused chapters must be known first.
  const canPause =
    getTabStoredFile(currentTab) !== undefined &&
    !commandSaving &&
    (!treeTab || mergedDocument !== null);
  const pauseUnavailable = treeTab && repertoireDocument !== null && mergedDocument === null;
  const pauseTraining = useCallback(
    (changes: PauseChange[]) => {
      if (isSettledCurrent()) store.getState().setTrainingPauses(changes);
    },
    [store, isSettledCurrent],
  );

  if (!currentTab) return null;

  if (folders || shownView !== "table") {
    const back = () => setShownView("table");
    return (
      <Box
        h="100%"
        p="sm"
        className={`${paneClasses.root} ${paneClasses.content}`}
        style={{ overflow: "auto" }}
        aria-busy={pending || undefined}
        data-repertoire-pane
      >
        {/* The lists load when the user opens one; a failed load offers Retry in place. */}
        {linesShown ? (
          <RetryableLazyPanel
            key="lines"
            load={() => import("./RepertoireLinesList")}
            panelProps={{
              store,
              root,
              position,
              currentNode: documentNode,
              startPath,
              headers: { orientation, variant: headers.variant },
              tabName: currentTab.name,
              isSettledCurrent,
              // In Folders the view switch is the way back.
              onBack: folders ? undefined : back,
              lineCards,
              statuses,
              commandSaving,
              onTrainFolder: trainFolder,
            }}
            operation="repertoire-lines-load"
            logLabel="Repertoire lines list failed to load"
            loadFailedText={t("Board.Repertoire.ListLoadFailed")}
            retryLabel={t("Common.Retry")}
          />
        ) : (
          <RetryableLazyPanel
            key="replies"
            load={() => import("./SeveralRepliesList")}
            panelProps={{
              root,
              orientation,
              startPath,
              inactive,
              document: mergedDocument,
              chapterOnly,
              pauseUnavailable,
              goToMove,
              goToMoveWithSound,
              onPause: canPause ? pauseTraining : undefined,
              onBack: back,
            }}
            operation="repertoire-several-replies-load"
            logLabel="Several replies list failed to load"
            loadFailedText={t("Board.Repertoire.ListLoadFailed")}
            retryLabel={t("Common.Retry")}
          />
        )}
      </Box>
    );
  }

  // The panel counts the whole tab's cards, so Practice opens without a focused part.
  const dueCards = showDue ? (partCounts?.get(root)?.due ?? 0) : 0;
  const openPractice = () => {
    clearFocus();
    selectStripTab(atoms, currentTab.value, "practice");
  };

  const importPgnButton = (
    <Button
      variant="default"
      style={{ alignSelf: "flex-start" }}
      size="xs"
      leftSection={<FileText size={16} />}
      onClick={() => setImportOpen(true)}
    >
      {t("Board.Practice.Build.ImportPgn")}
    </Button>
  );

  const namedPositions = (
    <NamedPositionsSection
      root={root}
      isSettledCurrent={isSettledCurrent}
      partCounts={partCounts}
      showDue={showDue}
      onTrainPart={trainPart}
      boardNode={documentNode}
      atStart={position.length === 0}
      onTrialMove={onTrialMove}
    />
  );
  const colorNotice = <ChapterColorNotice store={store} file={getTabDestinationFile(currentTab)} />;

  const absent = coverageStatus === "absent";
  // One pane that scrolls as a whole: the table first, so a short panel never squeezes it out of
  // view, then the setup cards, the named positions and the tree's figures. The scrolling box is
  // not the flex column, so no card shrinks to fit the height; a narrow pane scrolls sideways.
  return (
    <>
      <Box
        h="100%"
        p="sm"
        className={`${paneClasses.root} ${paneClasses.content}`}
        style={{ overflow: "auto" }}
        aria-busy={pending || coverageStatus === "pending" || undefined}
        data-repertoire-pane
      >
        <Stack>
          {/* An empty tree starts from a preset or an import. */}
          {isEmptyTree && position.length === 0 && !onTrialMove && (
            <Paper p="sm" withBorder>
              <Stack gap="xs">
                <Text fz="sm" fw={600}>
                  {t("Board.Practice.Build.Presets")}
                </Text>
                <Text fz="xs" c="dimmed">
                  {t("Board.Practice.Build.PresetsDesc")}
                </Text>
                <Stack gap={4}>
                  {(orientation === "white"
                    ? [
                        {
                          name: "Italian Game",
                          moves: ["e4", "e5", "Nf3", "Nc6", "Bc4"],
                        },
                        {
                          name: "Ruy Lopez",
                          moves: ["e4", "e5", "Nf3", "Nc6", "Bb5"],
                        },
                        { name: "Catalan", moves: ["d4", "Nf6", "c4", "e6", "g3"] },
                      ]
                    : [
                        { name: "French Defense", moves: ["e4", "e6", "d4", "d5"] },
                        { name: "King's Indian", moves: ["d4", "Nf6", "c4", "g6"] },
                        {
                          name: "Najdorf",
                          moves: [
                            "e4",
                            "c5",
                            "Nf3",
                            "d6",
                            "d4",
                            "cxd4",
                            "Nxd4",
                            "Nf6",
                            "Nc3",
                            "a6",
                          ],
                        },
                      ]
                  ).map((preset) => (
                    <Button
                      key={preset.name}
                      variant="default"
                      size="xs"
                      justify="start"
                      onClick={() => {
                        // The card belongs to the settled empty tree.
                        if (!isSettledCurrent()) return;
                        // Starting the repertoire is editing it: a Read tab switches to Edit.
                        const live = store.getState();
                        if (live.editMode === "read" && !live.setEditMode("edit")) return;
                        const result = makeMoves({ payload: preset.moves });
                        if (!result.success) {
                          notifyUnlessCancelled(t("Common.Error"), result.error);
                          return;
                        }
                        // A tree tab has no Start of its own: its games keep theirs.
                        if (!isTreeTab(currentTab)) setStart(store.getState().position);
                      }}
                    >
                      {preset.name}
                    </Button>
                  ))}
                </Stack>
              </Stack>
            </Paper>
          )}
          {isEmptyTree && importPgnButton}
          {dueCards > 0 && (
            <Group gap="sm" px="xs" justify="space-between" data-repertoire-due={dueCards}>
              <Text fz="sm" fw={600}>
                {t("Board.Repertoire.Due", { number: formatNumber(dueCards, i18n.language) })}
              </Text>
              <Button
                variant="light"
                size="xs"
                leftSection={<PracticeIcon size={16} />}
                onClick={openPractice}
                data-open-practice
              >
                {t("Board.Tabs.Practice")}
              </Button>
            </Group>
          )}
          {isBeforeStart && (
            <Paper p="sm" withBorder>
              <Stack gap="xs">
                <Text fz="xs" c="dimmed">
                  {t("Board.Practice.Build.BeforeStart")}
                </Text>
                <Button
                  leftSection={<Play size={16} />}
                  variant="light"
                  size="xs"
                  onClick={() => goToMove(startPath)}
                >
                  {t("Board.Practice.Build.GoToStart")}
                </Button>
              </Stack>
            </Paper>
          )}
          <MovesTable
            halfMoves={currentNode.halfMoves + 1}
            heldRows={heldRows}
            otherRows={absent ? [] : otherRows}
            showStatistics={!absent}
            coverageStatus={coverageStatus}
            // While the reference is resolved the position's figures are on their way too.
            positionStatus={coverageStatus === "pending" ? "loading" : positionStatus}
            onRetryPosition={retryPosition}
            onMoveClick={handleMoveClick}
            minGames={minGames}
            partCounts={partCounts}
            showDue={showDue}
          />
          {/* A tree tab has its lines behind the view switch above. */}
          {!isEmptyTree && !treeTab && (
            <Button
              variant="default"
              size="xs"
              style={{ alignSelf: "flex-start" }}
              leftSection={<ListTree size={16} />}
              onClick={() => setShownView("lines")}
              data-tooltip={t("Board.Repertoire.Lines.OpenHint")}
              aria-description={t("Board.Repertoire.Lines.OpenHint")}
              data-open-lines
            >
              {t("Board.Repertoire.Lines.Open")}
            </Button>
          )}
          {absent ? (
            <Alert icon={<Info />} color={selectedReference ? "warning" : undefined}>
              {selectedReference
                ? t("Collections.Unavailable", {
                    defaultValue:
                      "The search index is unavailable. Retry, or select the collection's source file again.",
                  })
                : t("Board.Practice.Build.NoRefDb")}
            </Alert>
          ) : (
            <CoverageFeedback
              status={coverageStatus}
              progress={loadingProgress}
              indexing={indexing}
              onRetry={retryCoverage}
              nextGap={nextGap}
              biggestGap={biggestGap}
              startGap={startGap}
              boardAtStart={!onTrialMove && position.join(",") === startPath.join(",")}
              coverage={coverageResult}
              root={root}
              hasMoves={heldRows.length > 0 || otherRows.length > 0}
              complete={coverageStatus === "success" && coverageMap?.get(startPath.join(",")) === 1}
              goToMove={goToMove}
            />
          )}
          {colorNotice}
          {!hasStart && !isEmptyTree && !treeTab && (
            <Paper p="sm" withBorder>
              <Stack gap="xs">
                <Text fz="xs" c="dimmed">
                  {t("Board.Practice.MarkStart")}
                </Text>
                <Button
                  leftSection={<Flag size={16} />}
                  variant="light"
                  size="xs"
                  onClick={() => {
                    // The card belongs to the settled tree without a Start.
                    if (isSettledCurrent()) setStart(store.getState().position);
                  }}
                >
                  {t("Board.Practice.Build.SetAsStart")}
                </Button>
              </Stack>
            </Paper>
          )}
          {namedPositions}
          <RepertoireFooter
            store={store}
            root={root}
            orientation={orientation}
            inactive={inactive}
            onOpenReplies={() => setShownView("replies")}
            importButton={isEmptyTree ? null : importPgnButton}
          />
        </Stack>
      </Box>
      <ImportIntoRepertoireModal opened={importOpen} onClose={() => setImportOpen(false)} />
    </>
  );
}

/** The coverage threshold, where the coverage is shown (also in Settings → Repertoire). */
function ThresholdControl() {
  const { t } = useTranslation();
  const label = t("Board.Repertoire.Threshold");
  return (
    <AppPopover position="bottom-end" withArrow shadow="md" withinPortal>
      <AppPopover.Target>
        <IconAction label={label} size="xs" variant="subtle" data-coverage-threshold>
          <SlidersHorizontal size="0.875rem" />
        </IconAction>
      </AppPopover.Target>
      <AppPopover.Dropdown maw="20rem">
        <Stack gap="xs">
          <Text fz="sm" fw={600}>
            {label}
          </Text>
          <Text fz="xs" c="dimmed">
            {t("Board.Repertoire.ThresholdHelp")}
          </Text>
          <SettingLabelContext.Provider value={label}>
            <RepertoireMinGamesSetting inPopover />
          </SettingLabelContext.Provider>
        </Stack>
      </AppPopover.Dropdown>
    </AppPopover>
  );
}

/**
 * The move table: the tree's moves at the position first, the database's other moves behind one
 * expander (open while the tree holds no move here). Without a reference database only the tree's
 * moves with their names, lines and due cards.
 */
function MovesTable({
  halfMoves,
  heldRows,
  otherRows,
  showStatistics,
  coverageStatus,
  positionStatus,
  onRetryPosition,
  onMoveClick,
  minGames,
  partCounts,
  showDue,
}: {
  /** The ply of a move from the current position, whatever ply its node has elsewhere. */
  halfMoves: number;
  heldRows: readonly TableRow[];
  otherRows: readonly TableRow[];
  showStatistics: boolean;
  coverageStatus: CoverageStatus;
  /** The cursor position's own statistics: busy columns while loading, Retry when failed. */
  positionStatus: PositionStatisticsStatus;
  onRetryPosition: () => void;
  onMoveClick: (move: TableRow) => void;
  minGames: number;
  partCounts: Map<TreeNode, PartCount> | null;
  showDue: boolean;
}) {
  const { t } = useTranslation();
  const [otherOpen, setOtherOpen] = useAtom(repertoireOtherMovesOpenAtom);
  // Nothing to hide while the tree holds no move here.
  const othersShown = otherOpen || heldRows.length === 0;
  const coverageRefreshing = coverageStatus === "refreshing";
  const coverageLoading =
    coverageStatus === "loading" || coverageStatus === "pending" || coverageRefreshing;
  const loadingPosition = showStatistics && positionStatus === "loading";
  // Older figures while new positions load are shown, marked busy; a row's games come from the
  // cursor's own read, so its coverage waits for that read to succeed too.
  const coverageKnown =
    (coverageStatus === "success" || coverageRefreshing) && positionStatus === "success";

  const row = (move: TableRow, dimmed: boolean) => {
    const count = move.node ? partCounts?.get(move.node) : undefined;
    return (
      <MoveRow
        key={move.inRepertoire ? `held:${move.path.join(".")}` : `db:${move.san}`}
        move={move}
        halfMoves={halfMoves}
        onClick={() => onMoveClick(move)}
        dimmed={dimmed}
        showStatistics={showStatistics}
        coverageKnown={coverageKnown}
        coverageRefreshing={coverageRefreshing}
        minGames={minGames}
        lines={count?.lines}
        due={showDue ? count?.due : undefined}
      />
    );
  };

  return (
    <Stack gap="xs">
      {showStatistics && positionStatus === "error" && (
        <RetryAlert
          title={t("Board.Practice.Build.PositionFailed")}
          onRetry={onRetryPosition}
          data-position-statistics-error
        />
      )}
      <Stack gap={0} aria-busy={loadingPosition || undefined} data-repertoire-table>
        <Group justify="space-between" mb={4} px="xs" wrap="nowrap">
          <Text fz="xs" fw={600} style={{ flex: 1, minWidth: MOVE_COLUMN_MIN_WIDTH }}>
            {t("Board.Repertoire.InRepertoire")}
          </Text>
          <Group gap="xs" wrap="nowrap">
            {showStatistics && (
              <>
                <ColumnHead width={SHARE_COLUMN_WIDTH} hint={t("Board.Repertoire.Columns.Share")}>
                  %
                </ColumnHead>
                <ColumnHead width={GAMES_COLUMN_WIDTH} hint={t("Board.Repertoire.Columns.Games")}>
                  {t("Common.Games")}
                </ColumnHead>
                <ColumnHead
                  width={RESULTS_COLUMN_WIDTH}
                  hint={t("Board.Repertoire.Columns.Results")}
                >
                  {t("Board.Practice.Build.Results")}
                </ColumnHead>
              </>
            )}
            <ColumnHead width={LINES_COLUMN_WIDTH} hint={t("Board.Repertoire.Columns.Lines")}>
              {t("Board.Practice.Build.Lines")}
            </ColumnHead>
            {showStatistics && (
              <Group gap={4} w={COVERAGE_COLUMN_WIDTH} justify="center" wrap="nowrap">
                <ColumnHead hint={t("Board.Repertoire.Columns.Coverage")}>
                  {t("Board.Practice.Build.YourCoverage")}
                </ColumnHead>
                {coverageLoading && <Loader size={10} />}
                <ThresholdControl />
              </Group>
            )}
          </Group>
        </Group>

        {heldRows.length === 0 ? (
          <Text fz="sm" c="dimmed" px="xs" py="sm" data-repertoire-no-moves>
            {loadingPosition ? <Loader size={14} /> : t("Board.Repertoire.NoMoves")}
          </Text>
        ) : (
          heldRows.map((move) => row(move, false))
        )}

        {showStatistics && otherRows.length > 0 && heldRows.length > 0 && (
          <UnstyledButton
            onClick={() => setOtherOpen(!otherOpen)}
            px="xs"
            py={6}
            style={{ width: "100%" }}
            aria-expanded={othersShown}
            data-repertoire-other-moves
          >
            <Group gap="xs" justify="center" wrap="nowrap">
              <Divider style={{ flex: 1 }} />
              <Group gap={4} wrap="nowrap">
                {othersShown ? (
                  <ChevronDown size={12} color="var(--mantine-color-dimmed)" />
                ) : (
                  <ChevronRight size={12} color="var(--mantine-color-dimmed)" />
                )}
                <Text fz="xs" c="dimmed">
                  {t("Board.Repertoire.OtherMoves", { number: otherRows.length })}
                </Text>
              </Group>
              <Divider style={{ flex: 1 }} />
            </Group>
          </UnstyledButton>
        )}
        {showStatistics && heldRows.length === 0 && otherRows.length > 0 && (
          <Text fz="xs" fw={600} px="xs" pt="sm" pb={4}>
            {t("Board.Repertoire.OtherMoves", { number: otherRows.length })}
          </Text>
        )}
        {othersShown && otherRows.map((move) => row(move, move.games < minGames))}
        {showStatistics &&
          heldRows.length === 0 &&
          otherRows.length === 0 &&
          positionStatus === "success" && (
            <Text fz="sm" c="dimmed" px="xs" py="sm">
              {t("Board.Practice.Build.NoMovesFound")}
            </Text>
          )}
      </Stack>
    </Stack>
  );
}

/** A column's heading, explained on hover. */
function ColumnHead({
  width,
  hint,
  children,
}: {
  width?: number;
  hint: string;
  children: ReactNode;
}) {
  return (
    <Text
      fz="xs"
      c="dimmed"
      w={width}
      ta="center"
      className={classes.columnHead}
      data-tooltip={hint}
      aria-description={hint}
    >
      {children}
    </Text>
  );
}

/** A section of the panel: its heading and, for a concept of its own, one explaining sentence. */
function SectionHead({ title, description }: { title: string; description?: string }) {
  return (
    <Stack gap={2} px="xs">
      <Text fz="sm" fw={600}>
        {title}
      </Text>
      {description && (
        <Text fz="xs" c="dimmed">
          {description}
        </Text>
      )}
    </Stack>
  );
}

function CoverageFeedback({
  status,
  progress,
  indexing,
  onRetry,
  nextGap,
  biggestGap,
  startGap,
  boardAtStart,
  coverage,
  root,
  hasMoves,
  complete,
  goToMove,
}: {
  status: CoverageStatus;
  progress: number | null;
  indexing: boolean;
  onRetry: () => void;
  nextGap: number[] | null;
  biggestGap: number[] | null;
  /** The start position, when a common opponent move has no answer right there. */
  startGap: number[] | null;
  /** The board shows the start position (`startPath`): its row has nowhere to go. */
  boardAtStart: boolean;
  coverage: TreeCoverage | null;
  root: TreeNode;
  hasMoves: boolean;
  complete: boolean;
  goToMove: (path: number[]) => void;
}) {
  const { t, i18n } = useTranslation();
  const formatSan = useFormatSan();
  const searchIndexText = useSearchIndexText();
  const gamesText = (gap: number[]) => {
    const games = coverage?.missingGamesMap.get(gap.join(",")) ?? 0;
    return `${t("Common.Games")}: ${formatNumber(games, i18n.language)}`;
  };
  /** The most played opponent move without an answer at a position, numbered (`missingMovesMap`). */
  const missingMoveText = (gap: number[]) => {
    const missing = coverage?.missingMovesMap.get(gap.join(","));
    return missing === undefined
      ? undefined
      : numberedMoveText(getNodeAtPath(root, gap).halfMoves + 1, missing, formatSan);
  };
  // Names the opponent move without an answer: the one missing after the gap's own move, or, where a
  // line ends at the user's turn, its last move.
  const gapText = (gap: number[]) => {
    const node = getNodeAtPath(root, gap);
    const last = node.san ? numberedMoveText(node.halfMoves, node.san, formatSan) : "";
    const missing = missingMoveText(gap);
    const text =
      missing !== undefined
        ? t("Board.Repertoire.Gaps.NoAnswerAfter", {
            move: missing,
            after: last,
          })
        : t("Board.Repertoire.Gaps.NoAnswer", { move: last });
    return `${text} · ${gamesText(gap)}`;
  };
  if (status === "absent" || status === "pending") return null;
  if (status === "loading") {
    return (
      <>
        <Divider />
        <ProgressLine marker={{ "data-coverage-loading": true }}>
          {indexing
            ? searchIndexText
            : progress !== null
              ? t("Board.Practice.Build.LoadingProgress", { percent: Math.floor(progress) })
              : t("Board.Practice.Build.Loading")}
        </ProgressLine>
      </>
    );
  }
  if (status === "error") return <RetryAlert title={t("Common.Error")} onRetry={onRetry} />;
  const refreshing = status === "refreshing";
  // The figures stay; a visible line says they are being updated for the latest moves.
  const updating = refreshing && (
    <ProgressLine marker={{ "data-coverage-refreshing": true }}>
      {indexing
        ? searchIndexText
        : progress !== null
          ? t("Board.Practice.Build.UpdatingProgress", { percent: Math.floor(progress) })
          : t("Board.Practice.Build.Updating")}
    </ProgressLine>
  );
  if (startGap || nextGap || biggestGap) {
    return (
      <>
        <Divider />
        {updating}
        <Stack gap={4} aria-busy={refreshing || undefined} data-repertoire-gaps>
          <SectionHead
            title={t("Board.Repertoire.Gaps.Title")}
            description={t("Board.Repertoire.Gaps.Desc")}
          />
          <Stack gap={0}>
            {startGap && (
              <PanelRow
                label={t("Board.Repertoire.Gaps.NoAnswer", { move: missingMoveText(startGap) })}
                detail={gamesText(startGap)}
                onClick={boardAtStart ? undefined : () => goToMove(startGap)}
                data-start-gap
              />
            )}
            {biggestGap && (
              <PanelRow
                label={t("Board.Practice.Build.BiggestGap")}
                detail={gapText(biggestGap)}
                onClick={() => goToMove(biggestGap)}
              />
            )}
            {/* At the start of the tree the next gap often is the biggest one: one row then. */}
            {nextGap && nextGap.join(",") !== biggestGap?.join(",") && (
              <PanelRow
                label={t("Board.Practice.Build.NextGap")}
                detail={gapText(nextGap)}
                onClick={() => goToMove(nextGap)}
              />
            )}
          </Stack>
        </Stack>
      </>
    );
  }
  if (updating) {
    return (
      <>
        <Divider />
        {updating}
      </>
    );
  }
  if (!hasMoves || !complete) return null;
  return (
    <>
      <Divider />
      <Paper p="sm" withBorder>
        <Group gap="xs" justify="center">
          <ThemeIcon size="sm" color="success" variant="light" radius="xl">
            <Check size={14} />
          </ThemeIcon>
          <Text fz="sm" c="success" fw={500}>
            {t("Board.Practice.Build.NoGapsFound")}
          </Text>
        </Group>
      </Paper>
    </>
  );
}

/** The coverage's loading or updating line: a small loader and its text. */
function ProgressLine({
  marker,
  children,
}: {
  marker: { "data-coverage-loading": true } | { "data-coverage-refreshing": true };
  children: string;
}) {
  return (
    <Group justify="center" py="sm" gap="xs" {...marker}>
      <Loader size={12} />
      <Text fz="xs" c="dimmed">
        {children}
      </Text>
    </Group>
  );
}

/** A failed read with its Retry, in the pane's feedback style. */
function RetryAlert({
  title,
  onRetry,
  ...data
}: {
  title: string;
  onRetry: () => void;
  "data-position-statistics-error"?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <Alert
      className={paneClasses.feedback}
      classNames={{ body: paneClasses.feedbackBody }}
      color="danger"
      title={title}
      {...data}
    >
      <Button
        className={paneClasses.feedbackButton}
        classNames={{ label: paneClasses.feedbackLabel }}
        variant="light"
        size="xs"
        onClick={onRetry}
      >
        {t("Common.Retry")}
      </Button>
    </Alert>
  );
}

function getCoverageColor(coverage: number): string {
  if (coverage <= 0) return "gray";
  if (coverage < 0.33) return "danger";
  if (coverage < 0.67) return "warning";
  return "success";
}

/** "33%"; never "0%" for a part that is covered, nor "100%" for one that is not fully. */
function coverageText(coverage: number): string {
  const percent = Math.floor(coverage * 100);
  return coverage > 0 && percent === 0 ? "<1%" : `${percent}%`;
}

const MOVE_ROW_LABEL_MIN_PERCENT = 20;

function MoveRow({
  move,
  halfMoves,
  onClick,
  dimmed,
  showStatistics,
  coverageKnown,
  coverageRefreshing,
  minGames,
  lines,
  due,
}: {
  move: TableRow;
  halfMoves: number;
  onClick: () => void;
  dimmed: boolean;
  /** The reference database's columns: share, games, results, coverage. */
  showStatistics: boolean;
  coverageKnown: boolean;
  /** The coverage shown is older and being updated. */
  coverageRefreshing: boolean;
  minGames: number;
  /** Lines below a move in the repertoire. */
  lines?: number;
  /** Due cards below a move in the repertoire. */
  due?: number;
}) {
  const { t, i18n } = useTranslation();
  const formatSan = useFormatSan();
  const notation = numberedMoveText(halfMoves, move.san, formatSan);
  const coverageColor = getCoverageColor(move.coverage ?? 0);
  const pct = move.frequency > 0 ? `${(move.frequency * 100).toFixed(0)}%` : "—";
  const [wPct, dPct, bPct] = roundKeepSum([move.white * 100, move.draw * 100, move.black * 100]);
  const segmentLabel = (share: number) =>
    share > MOVE_ROW_LABEL_MIN_PERCENT ? String(share) : undefined;

  return (
    <UnstyledButton
      onClick={onClick}
      py="sm"
      px="xs"
      className={`${classes.panelRow} ${classes.clickable}`}
      data-repertoire-row={move.san}
      data-in-repertoire={move.inRepertoire || undefined}
      data-tooltip={move.transposed ? t("Notation.Transposition") : undefined}
    >
      <Group justify="space-between" wrap="nowrap">
        {/* Room for a numbered move at any text size; the name truncates in what is left. */}
        <Group gap="xs" wrap="nowrap" style={{ flex: 1, minWidth: MOVE_COLUMN_MIN_WIDTH }}>
          <Text fw={700} fz="sm" c={dimmed ? "dimmed" : undefined} style={{ flexShrink: 0 }}>
            {notation}
          </Text>
          {move.transposed && (
            <Merge
              size="0.75rem"
              aria-label={t("Notation.Transposition")}
              style={{ flexShrink: 0 }}
            />
          )}
          {move.node?.positionName && (
            <Text fz="xs" c="dimmed" truncate="end" data-move-row-name>
              {move.node.positionName}
            </Text>
          )}
          {due !== undefined && due > 0 && (
            <Text fz="xs" fw={600} data-move-row-due>
              {t("Board.Practice.Build.DueCount", { count: due })}
            </Text>
          )}
        </Group>

        <Group gap="xs" wrap="nowrap">
          {showStatistics && (
            <>
              <Text fz="sm" c="dimmed" w={SHARE_COLUMN_WIDTH} ta="center">
                {pct}
              </Text>
              <Text fz="sm" c="dimmed" w={GAMES_COLUMN_WIDTH} ta="center">
                {move.games > 0 ? formatNumber(move.games, i18n.language) : "—"}
              </Text>
              <Tooltip
                label={t("Board.Practice.ResultDistribution", {
                  white: wPct,
                  draw: dPct,
                  black: bPct,
                })}
                position="top"
                withArrow
              >
                <ResultBar
                  size="xl"
                  w={RESULTS_COLUMN_WIDTH}
                  segments={[
                    {
                      value: wPct,
                      color: "var(--cf-eval-bar-light)",
                      label: segmentLabel(wPct),
                      labelColor: "var(--cf-eval-bar-dark)",
                      ariaLabel: t("Board.Analysis.Tablebase.WhiteWins"),
                    },
                    {
                      value: dPct,
                      color: "var(--cf-chart-4)",
                      label: segmentLabel(dPct),
                      labelColor: "var(--mantine-color-black)",
                      ariaLabel: t("Board.Analysis.Tablebase.Draw"),
                    },
                    {
                      value: bPct,
                      color: "var(--cf-eval-bar-dark)",
                      label: segmentLabel(bPct),
                      ariaLabel: t("Board.Analysis.Tablebase.BlackWins"),
                    },
                  ]}
                />
              </Tooltip>
            </>
          )}
          <Text fz="sm" c="dimmed" w={LINES_COLUMN_WIDTH} ta="center" data-move-row-lines>
            {lines !== undefined ? formatNumber(lines, i18n.language) : "—"}
          </Text>
          {showStatistics && (
            <Box w={COVERAGE_COLUMN_WIDTH} aria-busy={coverageRefreshing || undefined}>
              {!coverageKnown || !move.inStart || move.coverage === undefined ? (
                <Text fz="xs" c="dimmed" ta="center">
                  —
                </Text>
              ) : move.games < minGames ? (
                <Tooltip label={t("Board.Practice.Build.RareTooltip")} withArrow>
                  <Text fz="xs" c="dimmed" ta="center">
                    {t("Common.NotAvailable")}
                  </Text>
                </Tooltip>
              ) : (
                <Group gap={6} wrap="nowrap">
                  <Progress
                    flex={1}
                    aria-label={t("Board.Practice.Build.YourCoverage")}
                    value={move.inRepertoire ? Math.max(move.coverage * 100, 3) : 0}
                    color={coverageColor}
                    size="sm"
                    radius="xl"
                  />
                  <Text
                    fz="xs"
                    c="dimmed"
                    w={COVERAGE_TEXT_WIDTH}
                    ta="right"
                    data-move-row-coverage
                  >
                    {coverageText(move.coverage)}
                  </Text>
                </Group>
              )}
            </Box>
          )}
        </Group>
      </Group>
    </UnstyledButton>
  );
}

/** A row that leads somewhere: what it is, what it means here, and a count where it has one. */
function PanelRow({
  label,
  detail,
  count,
  onClick,
  ...data
}: {
  label: string;
  detail: string;
  count?: number;
  /** Absent while there is nothing to go to: the row is then plain text. */
  onClick?: () => void;
  "data-open-several-replies"?: boolean;
  "data-next-open-variation"?: boolean;
  "data-start-gap"?: boolean;
}) {
  const { i18n } = useTranslation();
  const content = (
    <Group justify="space-between" wrap="nowrap">
      <Stack gap={2} miw={0}>
        <Text fz="sm" fw={500}>
          {label}
        </Text>
        <Text fz="xs" c="dimmed">
          {detail}
        </Text>
      </Stack>
      <Group gap="xs" wrap="nowrap">
        {count !== undefined && (
          <Text fz="sm" fw={count > 0 ? 600 : undefined} c={count > 0 ? undefined : "dimmed"}>
            {formatNumber(count, i18n.language)}
          </Text>
        )}
        {onClick && <ChevronRight size={16} color="var(--mantine-color-dimmed)" />}
      </Group>
    </Group>
  );
  if (!onClick) {
    return (
      <Box py="xs" px="xs" className={classes.panelRow} {...data}>
        {content}
      </Box>
    );
  }
  return (
    <UnstyledButton
      onClick={(event) => {
        // The click can move the board; a later key press must not ring this row.
        releasePointerFocus(event);
        onClick();
      }}
      py="xs"
      px="xs"
      className={`${classes.panelRow} ${classes.clickable}`}
      {...data}
    >
      {content}
    </UnstyledButton>
  );
}

/**
 * The end of the panel: what the user may want to look over in the repertoire (positions with
 * several own moves in training that are not confirmed, and open variations), then the tree's counts beside
 * the import button.
 */
function RepertoireFooter({
  store,
  root,
  orientation,
  inactive,
  onOpenReplies,
  importButton,
}: {
  store: TreeStore;
  root: TreeNode;
  orientation: "white" | "black";
  /** The nodes no active chapter trains (`nodesOfPausedChapters`). */
  inactive: ReadonlySet<TreeNode> | undefined;
  onOpenReplies: () => void;
  importButton: ReactNode;
}) {
  const { t } = useTranslation();
  const figures = useTreeFigures(store);
  const deferred = useTreeViewDeferred(store);
  const confirmed = useAtomValue(confirmedRepliesAtom);
  const replies = useMemo(
    () => (deferred ? [] : severalReplies(root, orientation, inactive)),
    [deferred, orientation, root, inactive],
  );
  const openReplies = useMemo(() => {
    const keys = new Set(confirmed);
    return replies.filter((entry) => isOpenEntry(entry, keys)).length;
  }, [confirmed, replies]);
  const { openVariations } = figures.stats;
  return (
    <>
      {root.children.length > 0 && (
        <Stack gap={4} aria-busy={figures.pending || undefined} data-repertoire-checks>
          <SectionHead title={t("Board.Repertoire.Check.Title")} />
          <Stack gap={0}>
            <PanelRow
              label={t("Board.Repertoire.Replies.Open")}
              detail={t("Board.Repertoire.Check.RepliesDesc")}
              count={openReplies}
              // With every entry settled the list still offers to show them.
              onClick={replies.length > 0 ? onOpenReplies : undefined}
              data-open-several-replies
            />
            {figures.repertoire && (
              <PanelRow
                label={t("TreeStats.OpenVariations")}
                detail={t("Board.Repertoire.Check.OpenVariationsDesc")}
                count={openVariations}
                onClick={openVariations > 0 ? figures.goToNextOpenVariation : undefined}
                data-next-open-variation
              />
            )}
          </Stack>
        </Stack>
      )}
      <Group justify="space-between" gap="sm" px="xs">
        <TreeStatsLine figures={figures} />
        {importButton}
      </Group>
    </>
  );
}

/**
 * The named positions of the tree with their line and due counts. Activating one moves the cursor
 * there and focuses the notation on it.
 */
function NamedPositionsSection({
  root,
  isSettledCurrent,
  partCounts,
  showDue,
  onTrainPart,
  boardNode,
  atStart,
  onTrialMove,
}: {
  root: TreeNode;
  /** True while `root` and the headers the counts used are the store's. */
  isSettledCurrent: () => boolean;
  partCounts: Map<TreeNode, PartCount> | null;
  showDue: boolean;
  onTrainPart: (path: number[]) => void;
  /** The tree's node at the cursor. */
  boardNode: TreeNode;
  /** The cursor is on the starting position, which takes no name. */
  atStart: boolean;
  /** The board shows a move played beside the repertoire, which no name can be saved on. */
  onTrialMove: boolean;
}) {
  const { t } = useTranslation();
  const store = useContext(TreeStateContext)!;
  const { focusAt } = useNotationFocus();
  const naming = usePositionNameDialog();
  // A command made in Read is being saved: a further one would be refused, so dragging waits.
  const saving = useStore(store, (s) => s.readCommandSave !== null);
  const named = useMemo(() => collectNamedPositions(root), [root]);
  const byKey = useMemo(
    () => new Map(named.map((position) => [position.path.join("."), position])),
    [named],
  );
  const entries = useMemo<NamedPositionEntry[]>(
    () =>
      named.map((position) => {
        const count = partCounts?.get(position.node);
        return {
          key: position.path.join("."),
          name: position.name,
          line: () => lineAlong(root, position.path),
          depth: position.depth,
          lines: count?.lines ?? 0,
          due: showDue ? (count?.due ?? 0) : undefined,
        };
      }),
    [named, partCounts, root, showDue],
  );
  // Acts only on the tree the list was built from.
  const resolve = (entry: NamedPositionEntry) =>
    isSettledCurrent() ? byKey.get(entry.key) : undefined;

  return (
    <Stack gap={4} py="xs" data-named-positions-section>
      <SectionHead title={t("Board.Practice.Build.NamedPositions")} />
      <NamedPositionList
        entries={entries}
        onActivate={(entry) => {
          const position = resolve(entry);
          if (position) focusAt(position.path);
        }}
        onRename={(entry) => {
          const position = resolve(entry);
          if (position) naming.open(position.path);
        }}
        onRemove={(entry) => {
          const position = resolve(entry);
          if (position) store.getState().setPositionName(position.path, "");
        }}
        onTrain={(entry) => {
          const position = resolve(entry);
          if (position) onTrainPart(position.path);
        }}
        onReorder={(keys) => {
          if (!isSettledCurrent()) return;
          const paths = siblingGroupPaths(store.getState().root, keys);
          if (paths) store.getState().setPositionOrder(paths);
        }}
        reorderDisabled={saving}
      />
      {!atStart && !onTrialMove && (
        <Button
          variant="default"
          size="xs"
          mx="xs"
          style={{ alignSelf: "flex-start" }}
          leftSection={<Tag size={16} />}
          onClick={() => {
            // The button belongs to the settled cursor.
            const state = store.getState();
            if (isSettledCurrent() && shownNode(state) === boardNode) naming.open(state.position);
          }}
          data-name-position
        >
          {boardNode.positionName ? t("Notation.Name.RenameTitle") : t("Notation.Name.Title")}
        </Button>
      )}
      {naming.dialog}
    </Stack>
  );
}

export default RepertoireInfo;
