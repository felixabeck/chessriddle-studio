import { useTabAtom, useOwnerTab } from "@/state/tabScope";
import {
  Box,
  Alert,
  Button,
  Divider,
  Group,
  Kbd,
  Paper,
  Progress,
  Stack,
  Text,
  ThemeIcon,
} from "@mantine/core";
import { useToggle } from "@mantine/hooks";
import { Undo2, Check, CirclePause, Info, Target, X } from "lucide-react";
import { RepertoireIcon } from "@/components/common/iconCatalog";
import { useAtom, useAtomValue, useStore as useAtomStore } from "jotai";
import { useContext, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { useFormatSan } from "@/hooks/useFormatSan";
import { MoveTokens } from "@/components/common/MoveTokens";
import {
  formatMoveNumber,
  formatNumber,
  formatNumberedLine,
  MOVE_NUMBER_NO_BREAK,
} from "@/utils/format";
import { useStore } from "zustand";
import { useSettledPair, useTreeViewDeferred } from "@/state/deferredTreeView";
import ConfirmModal from "@/components/common/ConfirmModal";
import { FocusPartRow } from "@/components/common/FocusPartRow";
import { MoveComments } from "@/components/common/Comment";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { IconAction } from "@/components/common/IconAction";
import { buildFromSources, firstPracticeCards, getStats } from "@/components/files/opening";
import { useFocusLabel, useNotationFocus } from "@/components/boards/useNotationFocus";
import { resolveFocusPath } from "@/components/common/notationRows";
import { labelledLibraryFiles } from "@/components/library/libraryData";
import { useWorkspaceListing } from "@/components/library/useWorkspaceListing";
import { partCardKeys } from "@/utils/repertoireCounts";
import { folderCardKeys } from "@/utils/repertoireFolders";
import { formatKeymap } from "@/utils/formatKeymap";
import { getBoardState, isPausedLine } from "@/utils/treeReducer";
import {
  fileWorkspaceAtom,
  notationFocusFamily,
  practiceRunSummaryFamily,
  practiceStartRequestFamily,
  tabsAtom,
  timedRunAtom,
  type NotationFocus,
  type PracticeFolderRequest,
  type PracticeWholeRequest,
} from "@/state/atoms";
import { useFileFreshness } from "@/state/fileFreshness";
import { practiceColorOf } from "@/state/repertoireDocument";
import { selectStripTab } from "@/state/stripTab";
import { BoardArrangementContext } from "@/components/tabs/BoardTabLayout";
import { getTabDestinationFile, getTabStoredFile, isTreeTab } from "@/utils/tabs";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { filePauseState, isTrainingPaused } from "@/utils/trainingPause";
import commentClasses from "./PracticeAnswerComment.module.css";
import { ChapterColorNotice } from "./ChapterColorNotice";
import { collectOpenTabTrees, currentTabTree, fileDeckSources } from "./fileDeckSources";
import { LogsModal, PositionsModal } from "./PracticeModals";
import { QualityRatingPanel } from "./QualityRatingPanel";
import { useDueFigures } from "./useDueFigures";
import { deckDueResetKey, deckHasPositions, tabDeckIdentity, useDeckSync } from "./useDeckSync";
import { useDeckWeights } from "./useDeckWeights";
import { useTabRepertoireDocument } from "./useRepertoireDocument";
import { useMergedTreeStatistics } from "./usePracticeStatistics";
import { usePracticeSession } from "./usePracticeSession";
import { PRACTICE_RUN_COUNTDOWN_TICK_MS } from "./session";
import { PracticeFeedbackOffer } from "./PracticeFeedbackOffer";
import TrainWholeRepertoire from "./TrainWholeRepertoire";

const PRACTICE_START_BUTTON_STYLE = { scrollMarginBlock: "var(--mantine-spacing-xs)" };
// The three counts as a static grid, laid out as Mantine's SimpleGrid with cols 3 and spacing xs.
// SimpleGrid writes its columns through a generated <style> element on every render, which made
// each edit of a large repertoire restyle the whole window in WebKit (about 30 ms, f-20261201-06).
const TRAIN_COUNTS_GRID_STYLE = {
  display: "grid",
  gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
  gap: "var(--mantine-spacing-xs)",
};

function formatRunClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

/** How many cards a start button trains, in the button's own text colour. */
function StartCount({ count }: { count: number }) {
  return (
    <Text component="span" fz="xs" fw={600} style={{ fontVariantNumeric: "tabular-nums" }}>
      {formatNumber(count)}
    </Text>
  );
}

function sameFocus(left: NotationFocus | null, right: NotationFocus): boolean {
  return (
    left !== null &&
    left.documentId === right.documentId &&
    left.tokens.length === right.tokens.length &&
    left.tokens.every((token, index) => token === right.tokens[index])
  );
}

/**
 * No scroll anchoring: when the "New move" box above a comment goes away, WebKit would scroll the
 * panel back after `revealInPanel` found Continue in view, and hide it again.
 */
const PRACTICE_SCROLL_STYLE: CSSProperties = {
  height: "100%",
  minHeight: 0,
  overflowY: "auto",
  overflowX: "hidden",
  overflowAnchor: "none",
};

/** Space kept between the panel's edge and what it scrolls to: the `sm` spacing at 100% text. */
const REVEAL_MARGIN_PX = 12;

/**
 * Scrolls the panel as little as shows `element`, or its start when it is taller than the panel.
 * Only the panel itself scrolls: for an element taller than the panel, `scrollIntoView` also moves
 * the frame around it and hides the tab row.
 */
function revealInPanel(element: HTMLElement | null) {
  const panel = element?.closest<HTMLElement>("[data-practice-scroll]");
  if (!element || !panel) return;
  const panelBox = panel.getBoundingClientRect();
  const box = element.getBoundingClientRect();
  const topOffset = box.top - REVEAL_MARGIN_PX - panelBox.top;
  const bottomOffset = box.bottom + REVEAL_MARGIN_PX - panelBox.bottom;
  if (topOffset < 0) panel.scrollTop += topOffset;
  else if (bottomOffset > 0) panel.scrollTop += Math.min(topOffset, bottomOffset);
}

/**
 * Shows the comment with the rating below it, then Continue when it is there: below the panel's
 * edge, the pause looks like a hang. Continue also reveals itself, because after a guided move it
 * joins a comment that is already shown.
 */
function revealAnswer(answer: HTMLDivElement | null) {
  revealInPanel(answer);
  revealInPanel(answer?.querySelector<HTMLElement>("[data-practice-continue]") ?? null);
}

function PracticePanel() {
  const { t, i18n } = useTranslation();
  const formatSan = useFormatSan();
  const atoms = useAtomStore();
  const { shownPanelAreas, windowAreas } = useContext(BoardArrangementContext);
  const repertoireOnScreen = shownPanelAreas.has("repertoire") || windowAreas.has("repertoire");

  const store = useContext(TreeStateContext)!;
  // The practice session follows the store; the deck sync and the counts follow the settled tree,
  // so an edit paints before the whole tree is walked. The reach weights follow the file's merged
  // tree on disk.
  const liveRoot = useStore(store, (s) => s.root);
  const liveHeaders = useStore(store, (s) => s.headers);
  const settled = useSettledPair(liveRoot, liveHeaders);
  const { root, headers } = settled;
  const currentFen = useStore(store, (s) => s.currentNode().fen);
  // While the settled tree is behind the store, no deck is written from it: the deck identity is
  // live, and a chapter switch to an already-loaded deck must not receive the previous tree.
  const treeViewDeferred = useTreeViewDeferred(store);
  const deckTreeNotReady = treeViewDeferred || settled.pending;

  const [currentTab] = useOwnerTab();
  const tabFile = getTabStoredFile(currentTab);
  const { data: libraryEntries } = useWorkspaceListing(useAtomValue(fileWorkspaceAtom));
  const libraryLabels = useMemo(
    () =>
      new Map(
        labelledLibraryFiles(libraryEntries ?? [], t).map(({ file, label }) => [
          fileWorkspaceKey(file.handle),
          label,
        ]),
      ),
    [libraryEntries, t],
  );
  // The file's name, with its folder when another Library file has the same name; absent while the
  // Library is not listed.
  const fileLabel = tabFile && libraryLabels.get(fileWorkspaceKey(tabFile.handle));
  const shownFileName = fileLabel ?? tabFile?.name;
  const [resetModal, toggleResetModal] = useToggle();
  const [repairModal, toggleRepairModal] = useToggle();
  const [positionsOpen, setPositionsOpen] = useToggle();
  const [logsOpen, setLogsOpen] = useToggle();
  const timedRun = useAtomValue(timedRunAtom);
  const runSummary = useAtomValue(useTabAtom(practiceRunSummaryFamily));
  const deckIdentity = tabDeckIdentity(currentTab);
  // The tab trains its file's deck, built from every game of the file (its document), read again
  // when another chapter changed on disk.
  const { verifiedRevision } = useFileFreshness(currentTab?.value ?? "");
  const repertoireDocument = useTabRepertoireDocument(
    tabFile?.handle,
    store,
    root,
    verifiedRevision,
  );
  const repertoireColor = practiceColorOf(undefined, repertoireDocument);
  // A paused chapter or repertoire still trains here; the note says where it is left out.
  const filePause = filePauseState(repertoireDocument);
  const pauseNote = !tabFile
    ? null
    : isTreeTab(currentTab)
      ? filePause === "all"
        ? "repertoire"
        : filePause === "partly"
          ? "some"
          : null
      : isTrainingPaused(headers)
        ? "chapter"
        : null;

  const {
    deck,
    setDeck,
    syncMessage,
    setSyncMessage,
    clearSyncMessageTimer,
    syncedWithTreeAndScope,
  } = useDeckSync({
    root,
    headers,
    treeNotReady: deckTreeNotReady,
    deckIdentity,
    document: repertoireDocument,
    currentTabId: currentTab?.value,
  });
  // The weights read the merged tree's statistics, a query of its own (A9).
  const mergedTree =
    repertoireDocument?.status === "ready" ? (repertoireDocument.tree?.root ?? null) : null;
  const mergedStatistics = useMergedTreeStatistics(
    mergedTree,
    repertoireDocument?.status === "ready" ? `merged:${repertoireDocument.revision}` : null,
  );
  useDeckWeights({
    document: repertoireDocument,
    deck,
    setDeck,
    statistics: mergedStatistics,
  });

  const deckCanWrite = deck.status === "ready";
  // With a focus set, the Practice panel trains the cards of that part of the tree (O4's cards: the
  // first occurrence of each position in tree order) and counts only them.
  const { path: focusPath, clearFocus } = useNotationFocus(root);
  const practiceColor = headers.orientation ?? repertoireColor;
  const practiceStart = useMemo(() => headers.start || [], [headers.start]);
  // The file deck holds every game's cards; this tab trains and counts only its own (A9).
  const tabKeys = useMemo(
    () =>
      new Set(
        Array.from(
          firstPracticeCards(root, practiceColor, practiceStart),
          (card) => card.boardState,
        ),
      ),
    [root, practiceColor, practiceStart],
  );
  const partKeys = useMemo(
    () =>
      focusPath.length > 0 && !treeViewDeferred
        ? partCardKeys(root, practiceColor, practiceStart, focusPath)
        : null,
    [focusPath, practiceColor, practiceStart, root, treeViewDeferred],
  );
  const trainKeys = partKeys ?? tabKeys;
  const partLabel = useFocusLabel(root, focusPath);
  const partPaused = isPausedLine(root, focusPath);
  // Which cards are due, in the deck and in the focused part, read again once the next falls due.
  const { stats, trainStats } = useDueFigures(
    () => {
      const all = getStats(
        deck.positions.filter((position) => tabKeys.has(getBoardState(position.fen))),
      );
      return {
        stats: all,
        trainStats: partKeys
          ? getStats(deck.positions.filter((position) => partKeys.has(getBoardState(position.fen))))
          : all,
      };
    },
    (figures) => figures.stats.nextDue,
    deckDueResetKey(deckIdentity, currentTab),
  );

  const {
    practiceState,
    sessionStats,
    completedSummary,
    newPerSession,
    unrated,
    mistake,
    currentCard,
    liveCard,
    answerFrame,
    answerComment,
    answerCoachComment,
    manualPrompt,
    startPractice,
    startFullPractice,
    showMove,
    advancePresentation,
    handleQualityRating,
    endPracticeSession,
    goBackToPosition,
  } = usePracticeSession({
    store,
    root: liveRoot,
    headers: liveHeaders,
    currentFen,
    deck,
    setDeck,
    deckIdentity,
    currentTabId: currentTab?.value,
    currentTabTreeKey: currentTab?.treeKey,
    clearSyncMessageTimer,
    syncedWithTreeAndScope,
    fileName: tabFile?.name,
    fileLabel,
    repertoireDocument,
  });
  const commentShown =
    (answerComment !== "" || answerCoachComment !== "") &&
    (practiceState.phase === "learning" ||
      practiceState.phase === "correct" ||
      practiceState.phase === "advancing");

  // A deck the Repertoire panel keeps mounted is not re-read when Practice is left: a write-blocked
  // deck found at mount is re-read here, as leaving and reopening Practice always did.
  const rereadingAtMount = useRef(deck.status === "write-blocked");
  // Only the deck found at mount; one blocked later keeps its notice until Practice is reopened.
  useEffect(() => {
    if (rereadingAtMount.current) void setDeck({ type: "retry" });
  }, [setDeck]);
  if (rereadingAtMount.current && deck.status !== "write-blocked") rereadingAtMount.current = false;

  // "Train this part" or "Train" on a folder from the Repertoire panel, or the Coach's start of the
  // whole file: taken over at once, started when the deck is ready and synced and the board still
  // shows that part or document; dropped otherwise (never persisted).
  const [startRequest, setStartRequest] = useAtom(useTabAtom(practiceStartRequestFamily));
  const [pendingStart, setPendingStart] = useState<
    NotationFocus | PracticeFolderRequest | PracticeWholeRequest | null
  >(null);
  useEffect(() => {
    if (startRequest === null) return;
    setPendingStart(startRequest);
    setStartRequest(null);
  }, [startRequest, setStartRequest]);
  const focus = useAtomValue(useTabAtom(notationFocusFamily));
  const documentId = useStore(store, (s) => s.documentId);
  useEffect(() => {
    if (pendingStart === null) return;
    const whole = "whole" in pendingStart;
    const folder = "folder" in pendingStart;
    // Every request is read against the board as it is when Practice starts: a folder's cards
    // come from the tree, colour and Start of then (an edit, a reload or another colour can not
    // leave stale cards), a part's while the board still shows that part, the whole file's from
    // the tab's own deck.
    const stillShown =
      whole ||
      (documentId === pendingStart.documentId &&
        (folder || (sameFocus(focus, pendingStart) && focusPath.length > 0)));
    const unwritable =
      deck.status === "read-failed" ||
      (deck.status === "write-blocked" && !rereadingAtMount.current);
    if (!stillShown || unwritable || practiceState.phase !== "idle") {
      setPendingStart(null);
      return;
    }
    if (deck.status !== "ready" || !syncedWithTreeAndScope || deckTreeNotReady) return;
    setPendingStart(null);
    if (whole) {
      // The whole file's due and new cards, as Start takes them with no part in focus.
      startPractice(tabKeys, false);
      return;
    }
    let keys: ReadonlySet<string>;
    if (folder) {
      // The listed position must still be in the tree, every move of it.
      const path = resolveFocusPath(root, pendingStart.tokens);
      if (path.length !== pendingStart.tokens.length) return;
      keys = folderCardKeys(root, practiceColor, practiceStart, path, pendingStart.folder);
      // A folder without a card position there any more has nothing to start.
      if (keys.size === 0) return;
    } else {
      keys = partCardKeys(root, practiceColor, practiceStart, focusPath);
    }
    startPractice(keys, true);
  }, [
    pendingStart,
    focus,
    documentId,
    deck.status,
    practiceState.phase,
    focusPath,
    syncedWithTreeAndScope,
    deckTreeNotReady,
    startPractice,
    root,
    practiceColor,
    practiceStart,
    tabKeys,
  ]);

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (timedRun?.phase !== "running") return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), PRACTICE_RUN_COUNTDOWN_TICK_MS);
    return () => window.clearInterval(timer);
  }, [timedRun?.phase, timedRun?.id]);
  const remainingMs = timedRun?.phase === "running" ? Math.max(0, timedRun.deadline - now) : 0;
  // An opponent preparation asks a position his games reach in another order: the card names it.
  const transpositions =
    timedRun?.phase === "running" &&
    currentTab !== undefined &&
    timedRun.currentSegment?.status === "active" &&
    timedRun.currentSegment.tabId === currentTab.value
      ? timedRun.transpositions
      : undefined;
  const transposed = practiceState.positionKey
    ? transpositions?.orders.get(practiceState.positionKey)
    : undefined;

  const startCount = trainStats.due + Math.min(trainStats.unseen, newPerSession);
  const nothingToStart = deckCanWrite && startCount === 0;
  // A chapter's tab trains that chapter; its repertoire is offered while other chapters exist and
  // training is not paused in all of them.
  const wholeRepertoireFile =
    tabFile?.metadata.type === "repertoire" &&
    !isTreeTab(currentTab) &&
    timedRun?.phase !== "running" &&
    repertoireDocument?.status === "ready" &&
    repertoireDocument.games.length > 1 &&
    filePause !== "all"
      ? tabFile
      : null;
  const displayedSessionStats = completedSummary ?? sessionStats;
  const showPracticeContent = deckHasPositions(deck);

  return (
    <>
      <div style={PRACTICE_SCROLL_STYLE} data-practice-scroll>
        <Stack p="sm" gap="md">
          <ChapterColorNotice store={store} file={getTabDestinationFile(currentTab)} />
          {pauseNote && (
            <Group gap="xs" wrap="nowrap" align="flex-start" data-practice-paused={pauseNote}>
              <CirclePause size={16} aria-hidden style={{ flex: "none", marginTop: 2 }} />
              <Text fz="sm" c="dimmed">
                {pauseNote === "chapter"
                  ? t("Board.Practice.PausedChapter", {
                      defaultValue:
                        "This chapter's training is paused: Train openings and opponent preparation leave it out. You can still practice it here.",
                    })
                  : pauseNote === "repertoire"
                    ? t("Board.Practice.PausedRepertoire", {
                        defaultValue:
                          "This repertoire's training is paused: Train openings and opponent preparation leave it out. You can still practice it here.",
                      })
                    : t("Board.Practice.PausedSome", {
                        defaultValue:
                          "Some chapters of this repertoire are paused: Train openings and opponent preparation leave them out. You can still practice them here.",
                      })}
              </Text>
            </Group>
          )}
          {timedRun?.phase === "running" && (
            <Text fz="sm" fw={500} style={{ fontVariantNumeric: "tabular-nums" }}>
              {t("Board.Practice.RunCountdown", { time: formatRunClock(remainingMs) })}
            </Text>
          )}
          {runSummary && (
            <Text fz="sm">
              {t("Board.Practice.RunSummary", {
                positions: runSummary.positions,
                correct: runSummary.correct,
                incorrect: runSummary.incorrect,
                accuracy: Math.round(
                  (100 * runSummary.correct) /
                    Math.max(1, runSummary.correct + runSummary.incorrect),
                ),
                elapsed: formatRunClock(runSummary.elapsedMs),
              })}
            </Text>
          )}
          {runSummary && <PracticeFeedbackOffer sessionId={runSummary.sessionId} />}
          {deck.status === "loading" && (
            <Alert icon={<Info />}>{t("Board.Practice.Loading")}</Alert>
          )}
          {deck.status === "read-failed" && (
            <Alert
              icon={<Info />}
              color="danger"
              title={t("Board.Practice.ReadFailed", { cause: deck.error?.message })}
            >
              <Stack gap="xs">
                <Group gap="xs">
                  <Button
                    variant="light"
                    color="danger"
                    size="xs"
                    onClick={() => setDeck({ type: "retry" })}
                  >
                    {t("Board.Practice.Retry")}
                  </Button>
                  {deck.repairable !== false && (
                    <Button
                      variant="light"
                      color="danger"
                      size="xs"
                      onClick={() => toggleRepairModal()}
                    >
                      {t("Board.Practice.Repair")}
                    </Button>
                  )}
                </Group>
              </Stack>
            </Alert>
          )}
          {deck.status === "write-blocked" && (
            <Alert
              icon={<Info />}
              color="danger"
              title={t("Board.Practice.WriteBlocked", { cause: deck.error?.message })}
            />
          )}
          {showPracticeContent && (
            <>
              {stats.total === 0 && (
                <Alert icon={<Info />}>
                  <Stack gap="xs">
                    <Text fz="sm">{t("Board.Practice.NoPositionForTrain1")}</Text>
                    {/* The Repertoire panel shown outside the strip is already on screen. */}
                    {!repertoireOnScreen && currentTab && (
                      <Button
                        variant="light"
                        size="xs"
                        onClick={() => selectStripTab(atoms, currentTab.value, "repertoire")}
                      >
                        {t("Board.Practice.GoToRepertoire")}
                      </Button>
                    )}
                  </Stack>
                </Alert>
              )}
              {syncMessage && (
                <Alert
                  title={t("Board.Practice.DeckSynced")}
                  withCloseButton
                  onClose={() => setSyncMessage(null)}
                >
                  {syncMessage.added > 0 &&
                    t("Board.Practice.SyncAdded", {
                      count: syncMessage.added ?? 0,
                      number: formatNumber(syncMessage.added ?? 0),
                    })}
                  {syncMessage.added > 0 && syncMessage.removed > 0 && " · "}
                  {syncMessage.removed > 0 &&
                    t("Board.Practice.SyncRemoved", {
                      count: syncMessage.removed ?? 0,
                      number: formatNumber(syncMessage.removed ?? 0),
                    })}
                </Alert>
              )}
              {deck.unappliedReviews > 0 && !deck.orphansAcknowledged && (
                <Alert color="warning">
                  <Group justify="space-between">
                    <Text fz="sm" flex="1 1 10rem">
                      {t("Board.Practice.UnappliedReviews", {
                        count: deck.unappliedReviews,
                      })}
                    </Text>
                    <Button
                      variant="subtle"
                      size="compact-xs"
                      flex="none"
                      onClick={() => setDeck({ type: "acknowledge" })}
                    >
                      {t("Board.Practice.DismissUnappliedReviews")}
                    </Button>
                  </Group>
                </Alert>
              )}
              {stats.total > 0 && (
                <>
                  {practiceState.phase === "idle" ? (
                    // The counts are busy while the deck is not yet synced with the tree.
                    <Stack
                      gap="sm"
                      aria-busy={(deckCanWrite && !syncedWithTreeAndScope) || undefined}
                    >
                      <Text fz="sm" c="dimmed">
                        {t("Board.Practice.Explanation")}
                      </Text>
                      {partKeys && (
                        <Box data-practice-part>
                          <FocusPartRow
                            line={partLabel.line}
                            onShowWhole={clearFocus}
                            textProps={{ size: "sm", fw: 500 }}
                          >
                            {t("Board.Practice.TrainingPart", { position: partLabel.position })}
                          </FocusPartRow>
                        </Box>
                      )}
                      {nothingToStart && (
                        <Paper p="sm" withBorder>
                          <Stack gap="xs" align="center">
                            <ThemeIcon
                              size="xl"
                              radius="xl"
                              color={partPaused ? "gray" : "success"}
                              variant="light"
                            >
                              {partPaused ? <CirclePause size={24} /> : <Check size={24} />}
                            </ThemeIcon>
                            <Text ta="center" fw={500}>
                              {partPaused
                                ? t("Files.TrainingPause.Paused")
                                : t("Board.Practice.PracticedAll1")}
                            </Text>
                            <Text ta="center" fz="sm" c="dimmed">
                              {trainStats.nextDue &&
                                t("Board.Practice.NextDue", {
                                  date: new Intl.DateTimeFormat(i18n.language, {
                                    month: "short",
                                    day: "numeric",
                                    hour: "2-digit",
                                    minute: "2-digit",
                                  }).format(trainStats.nextDue),
                                })}
                            </Text>
                          </Stack>
                        </Paper>
                      )}
                      <Group gap="xs" wrap="wrap" data-practice-start>
                        {!nothingToStart && (
                          <Button
                            size="sm"
                            onClick={() => startPractice(trainKeys, partKeys !== null)}
                            style={PRACTICE_START_BUTTON_STYLE}
                            disabled={!deckCanWrite}
                            leftSection={<Target size={16} aria-hidden />}
                            rightSection={<StartCount count={startCount} />}
                          >
                            {t("Board.Practice.StartPractice")}
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="default"
                          onClick={() => startFullPractice(trainKeys, partKeys !== null)}
                          style={PRACTICE_START_BUTTON_STYLE}
                          disabled={!deckCanWrite || trainStats.total === 0}
                          leftSection={<RepertoireIcon size={16} aria-hidden />}
                          rightSection={<StartCount count={trainStats.total} />}
                        >
                          {partKeys
                            ? t("Board.Practice.PracticeWholePart")
                            : isTreeTab(currentTab)
                              ? t("Board.Practice.PracticeFullRepertoire")
                              : t("Board.Practice.PracticeWholeChapter")}
                        </Button>
                        {wholeRepertoireFile && currentTab && (
                          <TrainWholeRepertoire
                            tabId={currentTab.value}
                            file={wholeRepertoireFile}
                          />
                        )}
                      </Group>

                      <Text fz="xs">
                        {t("Board.Practice.LearnedProgress", {
                          learned: trainStats.learned,
                          total: trainStats.total,
                        })}
                      </Text>
                      <Progress.Root size="sm">
                        <Progress.Section
                          value={
                            trainStats.total > 0 ? (trainStats.learned / trainStats.total) * 100 : 0
                          }
                          aria-label={t("Board.Practice.LearnedProgress", {
                            learned: trainStats.learned,
                            total: trainStats.total,
                          })}
                        />
                      </Progress.Root>
                      <div style={TRAIN_COUNTS_GRID_STYLE} data-practice-counts>
                        <Paper p="xs" withBorder radius="sm">
                          <Text fz="xs" c="dimmed">
                            {t("Board.Practice.Due")}
                          </Text>
                          <Text fw={700}>{trainStats.due}</Text>
                        </Paper>
                        <Paper p="xs" withBorder radius="sm">
                          <Text fz="xs" c="dimmed">
                            {t("Board.Practice.New")}
                          </Text>
                          <Text fw={700}>{trainStats.unseen}</Text>
                        </Paper>
                        <Paper p="xs" withBorder radius="sm">
                          <Text fz="xs" c="dimmed">
                            {t("Board.Practice.Learned")}
                          </Text>
                          <Text fw={700}>{trainStats.learned}</Text>
                        </Paper>
                      </div>
                      {displayedSessionStats.correct + displayedSessionStats.incorrect > 0 && (
                        <Text fz="sm">
                          {t("Board.Practice.SessionSummary", {
                            correct: displayedSessionStats.correct,
                            incorrect: displayedSessionStats.incorrect,
                            accuracy: Math.round(
                              (100 * displayedSessionStats.correct) /
                                (displayedSessionStats.correct + displayedSessionStats.incorrect),
                            ),
                            bestStreak: displayedSessionStats.bestStreak,
                          })}
                        </Text>
                      )}
                      {completedSummary?.sessionId && (
                        <PracticeFeedbackOffer sessionId={completedSummary.sessionId} />
                      )}
                    </Stack>
                  ) : (
                    <Group justify="space-between" wrap="nowrap">
                      <Text fz="sm">
                        {t("Board.Practice.SessionLine", {
                          remaining: sessionStats.remainingPositionKeys.length,
                          correct: sessionStats.correct,
                          incorrect: sessionStats.incorrect,
                        })}
                      </Text>
                      <IconAction
                        label={t("Common.Stop")}
                        onClick={() => endPracticeSession("stop")}
                      >
                        <X size={16} />
                      </IconAction>
                    </Group>
                  )}

                  {practiceState.phase === "replaying" && (
                    <Text fz="sm" c="dimmed">
                      {t("Board.Practice.Replaying")}
                    </Text>
                  )}
                  {(practiceState.phase === "waiting" ||
                    practiceState.phase === "retry" ||
                    practiceState.phase === "learning" ||
                    practiceState.phase === "revealed") && (
                    <Paper p="sm" withBorder>
                      <Stack gap="xs">
                        {transpositions && transposed && (
                          <Text fz="sm" c="dimmed" data-practice-transposed>
                            {t("Board.Practice.TheirOrder", {
                              name:
                                transpositions.opponent ||
                                t("Databases.OpeningTree.Player", { defaultValue: "Player" }),
                              defaultValue: "{{name}} reaches this position in another order:",
                            })}{" "}
                            <MoveTokens
                              text={formatNumberedLine(
                                transposed.moves,
                                transposed.startHalfMoves,
                                formatSan,
                                MOVE_NUMBER_NO_BREAK,
                              )}
                            />
                          </Text>
                        )}
                        {currentFen !== practiceState.currentFen ? (
                          <>
                            <Text fz="sm">{t("Board.Practice.NotOnPosition")}</Text>
                            <Button
                              variant="light"
                              size="xs"
                              leftSection={<Undo2 size={14} />}
                              onClick={goBackToPosition}
                            >
                              {t("Board.Practice.GoBackToPosition")}
                            </Button>
                          </>
                        ) : (
                          <>
                            {practiceState.phase === "waiting" && (
                              <Text fz="sm">{t("Board.Practice.MakeYourMove")}</Text>
                            )}
                            {practiceState.phase === "retry" && (
                              <Text fz="sm">
                                {mistake
                                  ? t("Board.Practice.MistakeMove")
                                  : t("Board.Practice.TryAgain")}
                              </Text>
                            )}
                            {practiceState.phase === "learning" && (
                              <Text fz="sm">
                                {t("Board.Practice.LearnMove", {
                                  move: answerFrame
                                    ? formatMoveNumber(answerFrame.node.halfMoves + 1) +
                                      " " +
                                      formatSan(liveCard?.answer ?? "")
                                    : formatSan(liveCard?.answer ?? ""),
                                })}
                              </Text>
                            )}
                            {practiceState.phase === "revealed" && (
                              <Text fz="sm">
                                {t("Board.Practice.PlayRevealedMove", {
                                  move: formatSan(liveCard?.answer ?? ""),
                                })}
                              </Text>
                            )}
                            {unrated && (
                              <Text fz="sm">
                                {unrated === "paused"
                                  ? t("Board.Practice.PausedMove")
                                  : t("Board.Practice.Alternative")}
                              </Text>
                            )}
                            {practiceState.phase === "retry" && (
                              <Button variant="light" size="xs" onClick={showMove}>
                                {t("Board.Practice.ShowMove")}
                              </Button>
                            )}
                          </>
                        )}
                      </Stack>
                    </Paper>
                  )}
                  {(commentShown || manualPrompt) && (
                    <Stack ref={revealAnswer}>
                      {commentShown && (
                        <Paper variant="inset" p="md" withBorder data-practice-comment>
                          <div className={commentClasses.text}>
                            <MoveComments
                              comment={answerComment}
                              coachComment={answerCoachComment}
                            />
                          </div>
                        </Paper>
                      )}
                      {manualPrompt && (
                        <QualityRatingPanel
                          onRate={handleQualityRating}
                          card={currentCard?.card}
                          weight={currentCard?.weight}
                          timeTaken={practiceState.timeTaken}
                        />
                      )}
                      {commentShown && !manualPrompt && practiceState.phase !== "learning" && (
                        <Group gap="sm" ref={revealInPanel} data-practice-continue>
                          <Button
                            variant="default"
                            onClick={advancePresentation}
                            aria-keyshortcuts="Space"
                            rightSection={<Kbd aria-hidden>{formatKeymap("Space")}</Kbd>}
                          >
                            {t("Board.Practice.Continue")}
                          </Button>
                          <Text fz="xs" c="dimmed">
                            {t("Board.Practice.ContinueHint")}
                          </Text>
                        </Group>
                      )}
                    </Stack>
                  )}

                  <Divider />

                  <Group gap="xs">
                    <Button variant="subtle" size="xs" onClick={() => setPositionsOpen(true)}>
                      {t("Board.Practice.ShowAll")}
                    </Button>
                    <Button variant="subtle" size="xs" onClick={() => setLogsOpen(true)}>
                      {t("Board.Practice.ShowLogs")}
                    </Button>
                    <Button
                      variant="subtle"
                      size="xs"
                      color="danger"
                      // Reset rebuilds the deck from every game of the file: it waits for the file.
                      disabled={!deckCanWrite || repertoireDocument?.status !== "ready"}
                      onClick={() => toggleResetModal()}
                    >
                      {t("Common.Reset")}
                    </Button>
                  </Group>
                </>
              )}
            </>
          )}
        </Stack>
      </div>

      <ConfirmModal
        title={t("Board.Practice.Reset.Title")}
        description={t("Board.Practice.Reset.FileDescription", {
          name: shownFileName,
        })}
        opened={resetModal}
        onClose={toggleResetModal}
        onConfirm={async () => {
          // The deck is the file's: Reset starts every game of the file again (A9).
          const current = store.getState();
          const { sources } = fileDeckSources({
            document: repertoireDocument,
            current: currentTabTree(deckIdentity.game, current),
            others: collectOpenTabTrees({
              tabs: atoms.get(tabsAtom),
              currentTabId: currentTab?.value,
              file: deckIdentity.file,
            }),
          });
          await setDeck({ type: "reset", positions: buildFromSources(sources) });
          endPracticeSession();
        }}
        confirmLabel={t("Common.Reset")}
      />
      <ConfirmModal
        title={t("Board.Practice.Repair.Title")}
        description={t("Board.Practice.Repair.Description", { name: shownFileName })}
        opened={repairModal}
        onClose={toggleRepairModal}
        onConfirm={async () => {
          await setDeck({ type: "repair" });
        }}
        confirmLabel={t("Board.Practice.Repair")}
      />
      <PositionsModal
        open={positionsOpen}
        setOpen={setPositionsOpen}
        deck={deck}
        repertoireColor={repertoireColor}
      />
      <LogsModal
        open={logsOpen}
        setOpen={setLogsOpen}
        file={deckIdentity.file}
        generation={deck.generation}
        epoch={deck.epoch}
        repertoireColor={repertoireColor}
      />
    </>
  );
}

export default PracticePanel;
