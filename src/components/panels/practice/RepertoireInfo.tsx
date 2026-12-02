import { useOwnerTab } from "@/state/tabScope";
import {
  Alert,
  Box,
  Button,
  Divider,
  Group,
  Loader,
  Paper,
  Progress,
  ScrollArea,
  Stack,
  Text,
  ThemeIcon,
  Tooltip,
  UnstyledButton,
} from "@mantine/core";
import { Check, ChevronDown, ChevronRight, FileText, Flag, Info, Play } from "lucide-react";
import { useAtomValue } from "jotai";
import {
  type ReactNode,
  useCallback,
  useContext,
  useDeferredValue,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { useFormatSan } from "@/hooks/useFormatSan";
import { useStore } from "zustand";
import { isTreeViewDeferred, useSettledTree, useTreeView } from "@/state/deferredTreeView";
import { ResultBar } from "@/components/common/ResultBar";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { TreeStatsBar } from "@/components/common/TreeStatsBar";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { coverageMinGamesAtom } from "@/state/atoms";
import { formatMoveNumber, roundKeepSum } from "@/utils/format";
import { isPrefix } from "@/utils/misc";
import { isUserToMove } from "@/utils/practiceScope";
import { findBiggestGap, findNextGap, type PositionMove } from "@/utils/repertoire";
import {
  collectNamedPositions,
  countRepertoireParts,
  lineAlong,
  placePracticeCards,
  type PartCount,
} from "@/utils/repertoireCounts";
import type { Position } from "@/utils/practicePosition";
import { usePositionNameDialog } from "@/components/boards/PositionNameModal";
import { useNotationFocus } from "@/components/boards/useNotationFocus";
import { useSingleTreeTab } from "@/components/boards/useSingleTreeTab";
import { NamedPositionList, type NamedPositionEntry } from "./NamedPositionList";
import {
  getBoardState,
  getMemoizedBoardStateMap,
  getNodeAtPath,
  type TreeNode,
} from "@/utils/treeReducer";
import { useReferenceMoves } from "./useReferenceMoves";
import {
  PracticeStatisticsProvider,
  usePracticeStatisticsContext,
  type CoverageStatus,
} from "./usePracticeStatistics";
import { getTabDestinationFile } from "@/utils/tabs";
import { ChapterColorNotice } from "./ChapterColorNotice";
import { ImportIntoRepertoireModal } from "./ImportIntoRepertoireModal";
import classes from "./RepertoireInfo.module.css";
import paneClasses from "@/components/common/PaneTabs.module.css";

function numberedMoveText(
  halfMoves: number,
  san: string,
  formatSan: (san: string) => string,
): string {
  return `${formatMoveNumber(halfMoves)} ${formatSan(san)}`;
}

type RepertoireInfoProps = {
  /** The tab's practice deck, for the due counts; without it only line counts are shown. */
  deckPositions?: readonly Position[];
  /**
   * When the deck's next card falls due (ms), or null. The panel above re-renders when it passes
   * and then reports the following one, which recomputes the due counts at that moment.
   */
  nextDue?: number | null;
  /** "Train this part" on a named position; absent where no session can start. */
  onTrainPart?: (path: number[]) => void;
};

function RepertoireInfo(props: RepertoireInfoProps) {
  const statistics = usePracticeStatisticsContext();
  if (!statistics) {
    // Standalone mount (no Practice panel above) owns the statistics fetch here.
    return (
      <PracticeStatisticsProvider>
        <RepertoireInfoView {...props} />
      </PracticeStatisticsProvider>
    );
  }
  return <RepertoireInfoView {...props} />;
}

function RepertoireInfoView({ deckPositions, nextDue, onTrainPart }: RepertoireInfoProps) {
  const { t } = useTranslation();
  const errorTitle = t("Common.Error");
  const commonErrorRef = useRef(errorTitle);
  commonErrorRef.current = errorTitle;
  const store = useContext(TreeStateContext)!;
  // The whole-tree figures follow the settled tree, so an edit paints first. The cursor and its
  // node are deferred with it: React returns every deferred value of one render from the same
  // committed render, so they always belong to `root`, and an edit or a move to another position
  // leaves this view's urgent render with nothing new to draw.
  const { root, headers, pending: treePending } = useSettledTree(store);
  // The cursor from the same view as the tree (the retained one while a file install defers it).
  const view = useTreeView(store);
  const livePosition = view.position;
  const liveNode = useMemo(() => getNodeAtPath(view.root, livePosition), [view.root, livePosition]);
  const position = useDeferredValue(livePosition);
  const currentNode = useDeferredValue(liveNode);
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
  const makeMove = useStore(store, (s) => s.makeMove);
  const makeMoves = useStore(store, (s) => s.makeMoves);
  const setStart = useStore(store, (s) => s.setStart);

  const statistics = usePracticeStatisticsContext()!;
  const {
    statisticsResult: coverageResult,
    statisticsStatus: coverageStatus,
    coverageMap,
    retryStatistics: retryCoverage,
    referenceDb,
    selectedReference,
    selectedReferenceKey,
    referenceKey,
    currencyGeneration,
    currencyStatus,
    currencyError,
    currencyPending,
  } = statistics;
  const [currentTab] = useOwnerTab();
  const minGames = useAtomValue(coverageMinGamesAtom);

  const orientation = useMemo(() => headers.orientation || "white", [headers.orientation]);

  const { dbMovesMap, replaceMoves } = useReferenceMoves({
    currentFen: currentNode.fen,
    referenceDb,
    selectedReferenceKey,
    referenceKey,
    currencyGeneration,
    currencyStatus,
    currencyError,
    currencyPending,
    errorTitle,
  });
  const seededCoverageResult = useRef<typeof coverageResult>(null);
  if (coverageResult && seededCoverageResult.current !== coverageResult) {
    seededCoverageResult.current = coverageResult;
    replaceMoves(coverageResult.dbMovesMap);
  }

  const startPath = useMemo(() => headers.start || [], [headers.start]);
  const boardStateMap = useMemo(() => {
    if (isTreeViewDeferred(store)) return {};
    return getMemoizedBoardStateMap(root, startPath);
  }, [root, startPath, store]);
  const hasStart = headers.start != null && headers.start.length > 0;
  // A single tree holds the whole repertoire: a Start would take every other part out of
  // practice, and "Train this part" trains one part. Its board therefore gets no Start hint;
  // "Mark as start" in the move menu and the before-Start notice stay.
  const singleTree = useSingleTreeTab(store);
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
  // before it gives the states of now; when it passes, the panel above reports the next one.
  const partCounts = useMemo(() => {
    if (!placedCards) return null;
    return countRepertoireParts(root, placedCards, {
      positions: deckPositions ?? [],
      now: nextDue != null ? new Date(nextDue - 1) : new Date(),
    });
  }, [deckPositions, nextDue, placedCards, root]);
  const partCountAt = useCallback(
    (path: number[]) => {
      if (!partCounts || path.length === 0) return undefined;
      const node = isSettledCurrent() ? getNodeAtPath(root, path) : undefined;
      return node ? partCounts.get(node) : undefined;
    },
    [partCounts, root, isSettledCurrent],
  );

  const nodeToPath = useMemo(() => {
    const map = new Map<TreeNode, number[]>();
    for (const entries of Object.values(boardStateMap)) {
      for (const { node, path } of entries) {
        map.set(node, path);
      }
    }
    return map;
  }, [boardStateMap]);

  const transpositionMoves = useMemo(() => {
    const boardFen = getBoardState(currentNode.fen);
    const entries = boardStateMap[boardFen] || [];
    const moveMap = new Map<string, number[]>();
    for (const { node, path } of entries) {
      if (!isPrefix(startPath, path)) continue;
      for (const child of node.children) {
        if (child.san && !moveMap.has(child.san)) {
          const childPath = nodeToPath.get(child);
          if (childPath && isPrefix(startPath, childPath)) {
            moveMap.set(child.san, childPath);
          }
        }
      }
    }
    return moveMap;
  }, [currentNode.fen, boardStateMap, nodeToPath, startPath]);

  const positionMoves = useMemo(() => {
    const boardFen = getBoardState(currentNode.fen);
    const dbData = dbMovesMap.get(boardFen);
    const movesFromDb = dbData?.moves ?? [];
    const total = dbData?.total ?? 0;

    const dbMoveMap = new Map(movesFromDb.map((m) => [m.move, m]));

    const allMoves: PositionMove[] = [];
    const seenSans = new Set<string>();

    // Prepared moves (always available)
    for (const [san, targetPath] of transpositionMoves) {
      const dbMove = dbMoveMap.get(san);
      const games = dbMove ? dbMove.white + dbMove.draw + dbMove.black : 0;
      const coveragePath = targetPath.join(",");
      const coverage = coverageMap?.get(coveragePath) ?? 0;
      seenSans.add(san);
      allMoves.push({
        san,
        games,
        totalGames: total,
        frequency: total > 0 ? games / total : 0,
        white: dbMove ? (games > 0 ? dbMove.white / games : 0) : 0,
        draw: dbMove ? (games > 0 ? dbMove.draw / games : 0) : 0,
        black: dbMove ? (games > 0 ? dbMove.black / games : 0) : 0,
        inRepertoire: true,
        coverage,
        path: targetPath,
      });
    }

    // DB moves not in repertoire
    for (const dbMove of movesFromDb) {
      if (!seenSans.has(dbMove.move)) {
        const games = dbMove.white + dbMove.draw + dbMove.black;
        allMoves.push({
          san: dbMove.move,
          games,
          totalGames: total,
          frequency: total > 0 ? games / total : 0,
          white: games > 0 ? dbMove.white / games : 0,
          draw: games > 0 ? dbMove.draw / games : 0,
          black: games > 0 ? dbMove.black / games : 0,
          inRepertoire: false,
          coverage: 0,
          path: [],
        });
      }
    }

    return allMoves.sort((a, b) => b.frequency - a.frequency);
  }, [currentNode.fen, dbMovesMap, transpositionMoves, coverageMap]);

  const isUserTurn = isUserToMove(currentNode.halfMoves, orientation);

  const handleMoveClick = useCallback(
    (move: PositionMove) => {
      // The row belongs to the settled cursor; a move is added at the store's cursor.
      const cursor = store.getState().position;
      const sameCursor = cursor.length === position.length && isPrefix(cursor, position);
      if (!isSettledCurrent() || !sameCursor) return;
      if (move.inRepertoire && move.path.length > 0) {
        goToMove(move.path);
      } else {
        makeMove({ payload: move.san });
      }
    },
    [goToMove, makeMove, isSettledCurrent, store, position],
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

  const [importOpen, setImportOpen] = useState(false);

  if (!currentTab) return null;

  const importPgnButton = (
    <Button
      variant="default"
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
      showDue={deckPositions !== undefined}
      onTrainPart={onTrainPart}
    />
  );
  const colorNotice = <ChapterColorNotice store={store} file={getTabDestinationFile(currentTab)} />;

  return (
    <>
      {!referenceDb ? (
        // Without a reference database nothing fills the pane: it scrolls as a whole, so a long
        // named-position list neither squeezes nor is squeezed by its neighbours.
        <Stack
          h="100%"
          p="sm"
          className={`${paneClasses.root} ${paneClasses.content}`}
          style={{ overflowY: "auto" }}
          aria-busy={pending || undefined}
        >
          {colorNotice}
          <TreeStatsBar store={store} repertoire />
          <Alert icon={<Info />} color={selectedReference ? "warning" : undefined}>
            {selectedReference
              ? t("Collections.Unavailable", {
                  defaultValue:
                    "The search index is unavailable. Retry, or select the collection's source file again.",
                })
              : t("Board.Practice.Build.NoRefDb")}
          </Alert>
          {namedPositions}
          {importPgnButton}
        </Stack>
      ) : (
        <Stack
          h="100%"
          p="sm"
          gap={0}
          className={`${paneClasses.root} ${paneClasses.content}`}
          aria-busy={pending || undefined}
        >
          {colorNotice}
          {isBeforeStart && (
            <Paper p="sm" my="sm" withBorder>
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

          {!hasStart && !isEmptyTree && !singleTree && (
            <Paper p="sm" my="sm" withBorder>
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

          {isEmptyTree && position.length === 0 && (
            <Paper p="sm" my="sm" withBorder>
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
                        const result = makeMoves({ payload: preset.moves });
                        if (!result.success) {
                          notifyUnlessCancelled(commonErrorRef.current, result.error);
                          return;
                        }
                        setStart(store.getState().position);
                      }}
                    >
                      {preset.name}
                    </Button>
                  ))}
                </Stack>
              </Stack>
            </Paper>
          )}

          {isEmptyTree && <Box my="xs">{importPgnButton}</Box>}

          <MovesView
            isUserTurn={isUserTurn}
            currentNode={currentNode}
            positionMoves={positionMoves}
            coverageMap={coverageMap}
            coverageStatus={coverageStatus}
            onRetryCoverage={retryCoverage}
            root={root}
            nextGap={nextGap}
            biggestGap={biggestGap}
            goToMove={goToMove}
            onMoveClick={handleMoveClick}
            t={t}
            minGames={minGames}
            boardStateMap={boardStateMap}
            nodeToPath={nodeToPath}
            startPath={startPath}
            partCountAt={partCountAt}
            showDue={deckPositions !== undefined}
            footer={namedPositions}
          />

          <Divider pb="sm" />
          <TreeStatsBar store={store} repertoire />
          {!isEmptyTree && <Box mt="xs">{importPgnButton}</Box>}
        </Stack>
      )}
      <ImportIntoRepertoireModal opened={importOpen} onClose={() => setImportOpen(false)} />
    </>
  );
}

type TResponse = {
  san: string;
  halfMoves: number;
  childPath: number[];
  coverage: number;
  dbGames: number;
  dbFrequency: number;
  white: number;
  draw: number;
  black: number;
};

function MovesView({
  isUserTurn,
  currentNode,
  positionMoves,
  coverageMap,
  coverageStatus,
  onRetryCoverage,
  root,
  nextGap,
  biggestGap,
  goToMove,
  onMoveClick,
  t,
  minGames,
  boardStateMap,
  nodeToPath,
  startPath,
  partCountAt,
  showDue,
  footer,
}: {
  isUserTurn: boolean;
  currentNode: TreeNode;
  positionMoves: PositionMove[];
  coverageMap: Map<string, number> | undefined;
  coverageStatus: CoverageStatus;
  onRetryCoverage: () => void;
  root: TreeNode;
  nextGap: number[] | null;
  biggestGap: number[] | null;
  goToMove: (path: number[]) => void;
  onMoveClick: (move: PositionMove) => void;
  t: ReturnType<typeof useTranslation>["t"];
  minGames: number;
  boardStateMap: Record<string, { node: TreeNode; path: number[] }[]>;
  nodeToPath: Map<TreeNode, number[]>;
  startPath: number[];
  /** Counts of the part below the move at a path; absent for a move outside the repertoire. */
  partCountAt: (path: number[]) => PartCount | undefined;
  showDue: boolean;
  /** Shown after the moves inside the same scroll area: the named-position list. */
  footer?: ReactNode;
}) {
  const formatSan = useFormatSan();
  const countsFor = (move: PositionMove) => {
    const count = move.inRepertoire ? partCountAt(move.path) : undefined;
    return { lines: count?.lines, due: showDue ? count?.due : undefined };
  };
  const unifiedUserResponses: TResponse[] = useMemo(() => {
    if (!isUserTurn) return [];
    const boardFen = getBoardState(currentNode.fen);
    const entries = boardStateMap[boardFen] || [];
    const seenSans = new Set<string>();
    const responses: TResponse[] = [];

    for (const { node, path } of entries) {
      if (!isPrefix(startPath, path)) continue;
      for (const child of node.children) {
        if (child.san && !seenSans.has(child.san)) {
          const childPath = nodeToPath.get(child);
          if (childPath && isPrefix(startPath, childPath)) {
            seenSans.add(child.san);
            const coveragePath = childPath.join(",");
            const coverage = coverageMap?.get(coveragePath) ?? 0;
            const dbEntry = positionMoves.find((pm) => pm.san === child.san);
            responses.push({
              san: child.san,
              halfMoves: child.halfMoves,
              childPath,
              coverage,
              dbGames: dbEntry?.games ?? 0,
              dbFrequency: dbEntry?.frequency ?? 0,
              white: dbEntry?.white ?? 0,
              draw: dbEntry?.draw ?? 0,
              black: dbEntry?.black ?? 0,
            });
          }
        }
      }
    }
    return responses;
  }, [
    isUserTurn,
    currentNode.fen,
    boardStateMap,
    nodeToPath,
    coverageMap,
    positionMoves,
    startPath,
  ]);

  const hasResponses = unifiedUserResponses.length > 0;
  const [showRare, setShowRare] = useState(false);

  const relevantMoves = useMemo(
    () => (isUserTurn ? [] : positionMoves.filter((m) => m.games >= minGames)),
    [isUserTurn, positionMoves, minGames],
  );

  const rareMoves = useMemo(
    () => (isUserTurn ? [] : positionMoves.filter((m) => m.games < minGames)),
    [isUserTurn, positionMoves, minGames],
  );

  const nextGapLabel = useMemo(() => {
    if (!nextGap) return null;
    const node = getNodeAtPath(root, nextGap);
    return node.san ? numberedMoveText(node.halfMoves, node.san, formatSan) : null;
  }, [nextGap, root, formatSan]);

  const biggestGapLabel = useMemo(() => {
    if (!biggestGap) return null;
    const node = getNodeAtPath(root, biggestGap);
    return node.san ? numberedMoveText(node.halfMoves, node.san, formatSan) : null;
  }, [biggestGap, root, formatSan]);

  const title = isUserTurn
    ? t("Board.Practice.Build.YourResponse")
    : t("Board.Practice.Build.OpponentMoves");
  const coverageLoading = coverageStatus === "loading";
  const coverageKnown = coverageStatus === "success";
  const feedback = (
    <CoverageFeedback
      status={coverageStatus}
      onRetry={onRetryCoverage}
      nextGap={nextGap}
      biggestGap={biggestGap}
      nextGapLabel={nextGapLabel}
      biggestGapLabel={biggestGapLabel}
      hasMoves={isUserTurn ? hasResponses : positionMoves.length > 0}
      complete={coverageKnown && coverageMap?.get(startPath.join(",")) === 1}
      goToMove={goToMove}
      t={t}
    />
  );

  if (positionMoves.length === 0 && !hasResponses) {
    return (
      <ScrollArea
        className={paneClasses.scroll}
        classNames={{ content: paneClasses.scrollContent }}
        pt="sm"
      >
        <Stack gap="md">
          <Stack align="center" py="xl">
            <Text c="dimmed" fz="sm">
              {t("Board.Practice.Build.NoMovesFound")}
            </Text>
          </Stack>
          {feedback}
          {footer}
        </Stack>
      </ScrollArea>
    );
  }

  return (
    <ScrollArea
      className={paneClasses.scroll}
      classNames={{ content: paneClasses.scrollContent }}
      pt="sm"
    >
      <Stack gap="md">
        <Stack gap={0}>
          <Group justify="space-between" mb={4} px="xs">
            <Text fz="xs" fw={600} style={{ flex: 1 }}>
              {title}
            </Text>
            <Group gap="xs" wrap="nowrap">
              <Text fz="xs" c="dimmed" w={50} ta="center">
                %
              </Text>
              <Text fz="xs" c="dimmed" w={70} ta="center">
                {t("Common.Games")}
              </Text>
              <Text fz="xs" c="dimmed" w={100} ta="center">
                {t("Board.Practice.Build.Results")}
              </Text>
              <Text fz="xs" c="dimmed" w={LINES_COLUMN_WIDTH} ta="center">
                {t("Board.Practice.Build.Lines")}
              </Text>
              {(!isUserTurn || hasResponses || coverageLoading) && (
                <Group gap={4} w={100} justify="center" wrap="nowrap">
                  <Text fz="xs" c="dimmed" ta="center">
                    {t("Board.Practice.Build.YourCoverage")}
                  </Text>
                  {coverageLoading && <Loader size={10} />}
                </Group>
              )}
            </Group>
          </Group>

          {isUserTurn &&
            hasResponses &&
            unifiedUserResponses.map((response) => (
              <MoveRow
                key={response.san}
                move={{
                  san: response.san,
                  games: response.dbGames,
                  totalGames: 0,
                  frequency: response.dbFrequency,
                  white: response.white,
                  draw: response.draw,
                  black: response.black,
                  inRepertoire: true,
                  coverage: response.coverage,
                  path: response.childPath,
                }}
                halfMoves={response.halfMoves}
                onClick={() => goToMove(response.childPath)}
                dimmed={false}
                showCoverage
                coverageKnown={coverageKnown}
                minGames={minGames}
                lines={partCountAt(response.childPath)?.lines}
                due={showDue ? partCountAt(response.childPath)?.due : undefined}
              />
            ))}

          {isUserTurn &&
            !hasResponses &&
            positionMoves.map((move) => (
              <MoveRow
                key={move.san}
                move={move}
                halfMoves={currentNode.halfMoves + 1}
                onClick={() => onMoveClick(move)}
                dimmed={false}
                showCoverage={false}
                minGames={minGames}
                {...countsFor(move)}
              />
            ))}

          {!isUserTurn &&
            relevantMoves.map((move) => (
              <MoveRow
                key={move.san}
                move={move}
                halfMoves={currentNode.halfMoves + 1}
                onClick={() => onMoveClick(move)}
                dimmed={false}
                coverageKnown={coverageKnown}
                minGames={minGames}
                {...countsFor(move)}
              />
            ))}

          {!isUserTurn && rareMoves.length > 0 && relevantMoves.length > 0 && (
            <UnstyledButton
              onClick={() => setShowRare((v) => !v)}
              px="xs"
              py={6}
              style={{ width: "100%" }}
            >
              <Group gap="xs" justify="center">
                <Divider style={{ flex: 1 }} />
                <Group gap={4} wrap="nowrap">
                  {showRare ? (
                    <ChevronDown size={12} color="var(--mantine-color-dimmed)" />
                  ) : (
                    <ChevronRight size={12} color="var(--mantine-color-dimmed)" />
                  )}
                  <Text fz="xs" c="dimmed">
                    {t("Board.Practice.Build.RareMoves")}
                  </Text>
                </Group>
                <Divider style={{ flex: 1 }} />
              </Group>
            </UnstyledButton>
          )}

          {!isUserTurn &&
            (showRare || relevantMoves.length === 0) &&
            rareMoves.map((move) => (
              <MoveRow
                key={move.san}
                move={move}
                halfMoves={currentNode.halfMoves + 1}
                onClick={() => onMoveClick(move)}
                dimmed
                coverageKnown={coverageKnown}
                minGames={minGames}
                {...countsFor(move)}
              />
            ))}
        </Stack>

        {feedback}
        {footer}
      </Stack>
    </ScrollArea>
  );
}

function CoverageFeedback({
  status,
  onRetry,
  nextGap,
  biggestGap,
  nextGapLabel,
  biggestGapLabel,
  hasMoves,
  complete,
  goToMove,
  t,
}: {
  status: CoverageStatus;
  onRetry: () => void;
  nextGap: number[] | null;
  biggestGap: number[] | null;
  nextGapLabel: string | null;
  biggestGapLabel: string | null;
  hasMoves: boolean;
  complete: boolean;
  goToMove: (path: number[]) => void;
  t: ReturnType<typeof useTranslation>["t"];
}) {
  if (status === "absent") return null;
  if (status === "loading") {
    return (
      <>
        <Divider />
        <Group justify="center" py="sm" gap="xs">
          <Loader size={12} />
          <Text fz="xs" c="dimmed">
            {t("Board.Practice.Build.Loading")}
          </Text>
        </Group>
      </>
    );
  }
  if (status === "error") {
    return (
      <Alert
        className={paneClasses.feedback}
        classNames={{ body: paneClasses.feedbackBody }}
        color="danger"
        title={t("Common.Error")}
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
  if (nextGap || biggestGap) {
    return (
      <>
        <Divider />
        <Stack gap={0}>
          {nextGap && (
            <GapButton
              label={t("Board.Practice.Build.NextGap")}
              detail={nextGapLabel}
              onClick={() => goToMove(nextGap)}
            />
          )}
          {biggestGap && (
            <GapButton
              label={t("Board.Practice.Build.BiggestGap")}
              detail={biggestGapLabel}
              onClick={() => goToMove(biggestGap)}
            />
          )}
        </Stack>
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

function getCoverageColor(coverage: number): string {
  if (coverage <= 0) return "gray";
  if (coverage < 0.33) return "danger";
  if (coverage < 0.67) return "warning";
  return "success";
}

const MOVE_ROW_LABEL_MIN_PERCENT = 20;
const LINES_COLUMN_WIDTH = 50;

function MoveRow({
  move,
  halfMoves,
  onClick,
  dimmed,
  showCoverage = true,
  coverageKnown,
  minGames,
  lines,
  due,
}: {
  move: PositionMove;
  halfMoves: number;
  onClick: () => void;
  dimmed: boolean;
  showCoverage?: boolean;
  coverageKnown?: boolean;
  minGames: number;
  /** Lines below a move in the repertoire. */
  lines?: number;
  /** Due cards below a move in the repertoire. */
  due?: number;
}) {
  const { t } = useTranslation();
  const formatSan = useFormatSan();
  const notation = numberedMoveText(halfMoves, move.san, formatSan);
  const coverageColor = getCoverageColor(move.coverage);
  const pct = move.frequency > 0 ? `${(move.frequency * 100).toFixed(0)}%` : "—";
  const [wPct, dPct, bPct] = roundKeepSum([move.white * 100, move.draw * 100, move.black * 100]);
  const segmentLabel = (share: number) =>
    share > MOVE_ROW_LABEL_MIN_PERCENT ? String(share) : undefined;

  return (
    <UnstyledButton
      onClick={onClick}
      py="sm"
      px="xs"
      className={classes.moveRow}
      style={{
        borderBottom: "1px solid var(--cf-border)",
        borderRadius: 0,
      }}
    >
      <Group justify="space-between" wrap="nowrap">
        <Group gap="sm" style={{ flex: 1, minWidth: 0 }}>
          <Text fw={700} fz="sm" c={dimmed ? "dimmed" : undefined}>
            {notation}
          </Text>
          {move.inRepertoire && (
            <ThemeIcon size="xs" color="success" variant="transparent">
              <Check size={12} />
            </ThemeIcon>
          )}
          {due !== undefined && due > 0 && (
            <Text fz="xs" fw={600} data-move-row-due>
              {t("Board.Practice.Build.DueCount", { count: due })}
            </Text>
          )}
        </Group>

        <Group gap="xs" wrap="nowrap">
          <Text fz="sm" c="dimmed" w={50} ta="center">
            {pct}
          </Text>
          <Text fz="sm" c="dimmed" w={70} ta="center">
            {move.games > 0 ? move.games.toLocaleString() : "—"}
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
              w={100}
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
          <Text fz="sm" c="dimmed" w={LINES_COLUMN_WIDTH} ta="center" data-move-row-lines>
            {lines !== undefined ? lines.toLocaleString() : "—"}
          </Text>
          {showCoverage && (
            <Box w={100}>
              {!coverageKnown ? (
                <Text fz="xs" c="dimmed" ta="center">
                  —
                </Text>
              ) : dimmed || move.games < minGames ? (
                <Tooltip label={t("Board.Practice.Build.RareTooltip")} withArrow>
                  <Text fz="xs" c="dimmed" ta="center">
                    {t("Common.NotAvailable")}
                  </Text>
                </Tooltip>
              ) : (
                <Progress
                  aria-label={t("Board.Practice.Build.YourCoverage")}
                  value={move.inRepertoire ? Math.max(move.coverage * 100, 3) : 0}
                  color={coverageColor}
                  size="sm"
                  radius="xl"
                />
              )}
            </Box>
          )}
        </Group>
      </Group>
    </UnstyledButton>
  );
}

function GapButton({
  label,
  detail,
  onClick,
}: {
  label: string;
  detail: string | null;
  onClick: () => void;
}) {
  return (
    <UnstyledButton
      onClick={onClick}
      py="sm"
      px="xs"
      style={{
        borderBottom: "1px solid var(--cf-border)",
        borderRadius: 0,
      }}
    >
      <Group justify="space-between" wrap="nowrap">
        <Text fz="sm" fw={500}>
          {label}
        </Text>
        <Group gap="xs" wrap="nowrap">
          {detail && (
            <Text fz="sm" c="dimmed">
              {detail}
            </Text>
          )}
          <ChevronRight size={16} color="var(--mantine-color-dimmed)" />
        </Group>
      </Group>
    </UnstyledButton>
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
}: {
  root: TreeNode;
  /** True while `root` and the headers the counts used are the store's. */
  isSettledCurrent: () => boolean;
  partCounts: Map<TreeNode, PartCount> | null;
  showDue: boolean;
  onTrainPart?: (path: number[]) => void;
}) {
  const { t } = useTranslation();
  const store = useContext(TreeStateContext)!;
  const { focusAt } = useNotationFocus();
  const naming = usePositionNameDialog();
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
      <Text fz="xs" fw={600} px="xs">
        {t("Board.Practice.Build.NamedPositions")}
      </Text>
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
        onTrain={
          onTrainPart
            ? (entry) => {
                const position = resolve(entry);
                if (position) onTrainPart(position.path);
              }
            : undefined
        }
      />
      {naming.dialog}
    </Stack>
  );
}

export default RepertoireInfo;
