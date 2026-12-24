import { useOwnerTab, useOwnerTabId, useTabAtom } from "@/state/tabScope";
import { warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { Button, Group, Paper, Stack, Text } from "@mantine/core";
import equal from "fast-deep-equal";
import type { TFunction } from "i18next";
import { RotateCcw, Save, ScanSearch } from "lucide-react";
import type { Color } from "chessops";
import { useAtom, useAtomValue, useSetAtom, useStore as useAtomStore } from "jotai";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useFormatSan } from "@/hooks/useFormatSan";
import { useStore } from "zustand";
import EvalChart from "@/components/common/EvalChart";
import { AiChatIcon } from "@/components/common/iconCatalog";
import ProgressButton from "@/components/common/ProgressButton";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { UnavailableHint } from "@/components/common/UnavailableHint";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { useProgress } from "@/hooks/useProgress";
import {
  coachExplainRequestFamily,
  effectiveOwnNamesAtom,
  gameNoteRequestFamily,
  matchesReviewFocus,
  mistakePracticeFamily,
  reportModalOpenFamily,
  reviewFocusFamily,
} from "@/state/atoms";
import { assistantAvailableAtom } from "@/state/coachAvailability";
import { matchUserSide } from "@/state/ownGamesIdentity";
import { selectStripTab } from "@/state/stripTab";
import type { BasicAnnotation, MomentAnnotation } from "@/utils/annotation";
import {
  emptyCounts,
  getGameStats,
  getPlayedLine,
  hasUnsavedReview,
  reportFingerprint,
  reportRootFingerprint,
} from "@/utils/chess";
import { computeAnalysisKeyFromRoot } from "@/utils/coach/reviewDocuments";
import { formatMoveNumber } from "@/utils/format";
import {
  type GameSummary,
  getMoveTimeUsage,
  resolveMainlineJudgements,
  type SummaryMoveRef,
  summarizeGame,
} from "@/utils/gameReview";
import { type ReportSummary, treeIteratorPlayedLine } from "@/utils/treeReducer";
import classes from "./AnalysisPanel.module.css";
import { ExplainedLabel } from "@/components/common/ExplainedLabel";
import { reportEngineFailure } from "./engineFailure";
import {
  buildExplainQuestion,
  buildKeyMomentItems,
  type KeyMomentItem,
  KeyMoments,
} from "./KeyMoments";
import { buildMistakeExercises, startMistakePractice } from "./mistakeExercises";
import { OpeningBlock, type ReviewFocusRequest } from "./OpeningBlock";
import { PracticeMistakesButton } from "./PracticeMistakesButton";
import ReportModal from "./ReportModal";
import { Scoreboard } from "./Scoreboard";
import { TimeStrip } from "./TimeStrip";

const MS_PER_SECOND = 1000;
let nextExplainRequestSeq = 0;

function ReportPanel() {
  const { t } = useTranslation();
  const formatSan = useFormatSan();

  const [currentTab] = useOwnerTab();
  const ownerTabId = useOwnerTabId();
  const atomStore = useAtomStore();
  // The debrief belongs to the Coach: offered once an AI connection exists (D13).
  const assistantAvailable = useAtomValue(assistantAvailableAtom);
  const ownNames = useAtomValue(effectiveOwnNamesAtom);

  const store = useContext(TreeStateContext)!;
  const root = useStore(store, (s) => s.root);
  const headers = useStore(store, (s) => s.headers);
  const position = useStore(store, (s) => s.position);
  const currentNode = useStore(store, (s) => s.currentNode());
  const documentId = useStore(store, (s) => s.documentId);
  const [reportingMode, setReportingMode] = useAtom(useTabAtom(reportModalOpenFamily));
  const [reviewFocus, setReviewFocus] = useAtom(useTabAtom(reviewFocusFamily));
  const explainRequestAtom = useTabAtom(coachExplainRequestFamily);
  const gameNoteRequestAtom = useTabAtom(gameNoteRequestFamily);
  const setMistakePractice = useSetAtom(useTabAtom(mistakePracticeFamily));
  const [hoveredMomentPath, setHoveredMomentPath] = useState<number[] | null>(null);
  const [chartHoveredPath, setChartHoveredPath] = useState<number[] | null>(null);

  // A repertoire in Read takes no report: the store refuses the edit when the run ends.
  const reading = useStore(store, (s) => s.editMode === "read");
  const readHint = reading ? t("Repertoire.Mode.SwitchToEdit") : null;
  const inProgress = useStore(store, (s) => s.report.inProgress);
  const operationId = useStore(store, (s) => s.report.operationId);
  const setInProgress = useStore(store, (s) => s.setReportInProgress);
  const setReportOperationId = useStore(store, (s) => s.setReportOperationId);

  // Inert placeholder that never matches an emitted event; useProgress requires a string.
  const IDLE_REPORT_PROGRESS_ID = `report_${ownerTabId}`;
  const progressId = operationId ?? IDLE_REPORT_PROGRESS_ID;
  const { finished } = useProgress(progressId);

  const isCurrentOperation = useCallback(
    (id: string, fingerprint: string) => {
      const current = store.getState();
      const currentFingerprint = reportFingerprint(current.root);
      return current.report.operationId === id && currentFingerprint === fingerprint;
    },
    [store],
  );

  useEffect(() => {
    if (finished) {
      setInProgress(false);
    }
  }, [finished, setInProgress]);

  useEffect(() => {
    if (!inProgress) return;

    if (!operationId) {
      setInProgress(false);
      return;
    }

    let active = true;
    const queriedId = operationId;
    const queriedRoot = store.getState().root;
    const queriedFingerprint = reportFingerprint(queriedRoot);
    tauri
      .getProgress(queriedId)
      .then((item) => {
        if (!active) return;
        if (store.getState().report.operationId !== queriedId) return;
        if (item?.finished) {
          setInProgress(false);
        }
      })
      .catch((error) => {
        if (active && isCurrentOperation(queriedId, queriedFingerprint))
          notifyUnlessCancelled(t("Common.Error"), reportEngineFailure(t, error));
      });

    return () => {
      active = false;
    };
  }, [inProgress, operationId, setInProgress, store, t, isCurrentOperation]);

  const stats = useMemo(() => getGameStats(root), [root]);
  const gameSummary = useMemo(() => summarizeGame(root), [root]);
  const timeUsage = useMemo(() => getMoveTimeUsage(root, headers), [root, headers]);
  const playedPaths = useMemo(
    () => Array.from(treeIteratorPlayedLine(root), ({ position }) => position).slice(1),
    [root],
  );

  const handleCancel = useCallback(async () => {
    const id = store.getState().report.operationId;
    if (!id) return;
    const queriedRoot = store.getState().root;
    const queriedFingerprint = reportFingerprint(queriedRoot);
    try {
      await tauri.cancelAnalysis(id);
    } catch (error) {
      if (isCurrentOperation(id, queriedFingerprint))
        notifyUnlessCancelled(t("Common.Error"), reportEngineFailure(t, error));
      throw error;
    }
    // An acknowledgement for an older operation cannot clear its replacement.
    if (store.getState().report.operationId === id) {
      setReportOperationId(null);
      setInProgress(false);
    }
  }, [setInProgress, setReportOperationId, store, t, isCurrentOperation]);

  const openReportingMode = useCallback(() => {
    setReportingMode(true);
  }, [setReportingMode]);

  const closeReportingMode = useCallback(() => {
    setReportingMode(false);
  }, [setReportingMode]);

  const summary = useStore(store, (s) => s.report.summary ?? null);
  const goToMove = useStore(store, (s) => s.goToMove);
  const goToAnnotation = useStore(store, (s) => s.goToAnnotation);
  const moves = useMemo(() => getPlayedLine(root), [root]);
  const fingerprint = useMemo(() => reportRootFingerprint(root.fen, moves), [root.fen, moves]);
  const summaryCurrent = !!summary && summary.fingerprint === fingerprint;
  const hasMoves = root.children.length > 0;
  const saveShownReview = useStore(store, (s) => s.saveShownReview);
  const unsavedReview = useMemo(
    () => summary?.shownOnly === true && hasUnsavedReview(root),
    [summary?.shownOnly, root],
  );

  const userSide = useMemo(
    () => matchUserSide(headers.white, headers.black, ownNames),
    [headers.white, headers.black, ownNames],
  );

  const judgements = useMemo(
    () => resolveMainlineJudgements({ root, summary, userSide }),
    [root, summary, userSide],
  );

  const momentItems = useMemo(
    () =>
      buildKeyMomentItems({
        root,
        judgements,
        facts: summary?.facts,
        gameSummary,
        timeUsage,
      }),
    [root, judgements, summary?.facts, gameSummary, timeUsage],
  );

  const mistakeExercises = useMemo(
    () => buildMistakeExercises(momentItems, root),
    [momentItems, root],
  );
  const practiceMistakes = (side: Color) => {
    if (!summary) return;
    setMistakePractice(
      startMistakePractice(
        {
          documentId: store.getState().documentId,
          goMode: summary.goMode,
          exercises: mistakeExercises,
        },
        side,
      ),
    );
  };

  const chartMomentMarks = useMemo(() => {
    const map = new Map<number, MomentAnnotation>();
    for (const item of momentItems) {
      const mark = item.engineMark ?? item.playerMark;
      if (mark) map.set(item.mainlineIndex, mark);
    }
    return map;
  }, [momentItems]);

  const engineCountsAndIndices = useMemo(() => {
    if (!judgements.hasCurrentJudgement) return null;
    const counts = { white: emptyCounts(), black: emptyCounts() };
    const indices = {
      white: new Map<BasicAnnotation, number[]>(),
      black: new Map<BasicAnnotation, number[]>(),
    };
    for (const move of judgements.moves) {
      if (!move.engineMark) continue;
      counts[move.color][move.engineMark] += 1;
      const sideMap = indices[move.color];
      const list = sideMap.get(move.engineMark);
      if (list) {
        list.push(move.mainlineIndex);
      } else {
        sideMap.set(move.engineMark, [move.mainlineIndex]);
      }
    }
    return { counts, indices };
  }, [judgements]);

  const scoreboardStats = useMemo(() => {
    if (!engineCountsAndIndices) return stats;
    return {
      ...stats,
      white: { ...stats.white, annotations: engineCountsAndIndices.counts.white },
      black: { ...stats.black, annotations: engineCountsAndIndices.counts.black },
    };
  }, [engineCountsAndIndices, stats]);

  const handleGoToAnnotation = useCallback(
    (annotation: BasicAnnotation, color: "white" | "black") => {
      if (engineCountsAndIndices) {
        goToAnnotation(
          annotation,
          color,
          engineCountsAndIndices.indices[color].get(annotation) ?? [],
        );
      } else {
        goToAnnotation(annotation, color);
      }
    },
    [engineCountsAndIndices, goToAnnotation],
  );

  const summaryCreatedAt = summary?.createdAt ?? null;
  const activeReviewFocus = matchesReviewFocus(reviewFocus, {
    documentId,
    path: position,
    fen: currentNode.fen,
    summaryCreatedAt,
  })
    ? reviewFocus
    : null;

  const focusedMomentPath = useMemo(() => {
    if (!activeReviewFocus) return null;
    return momentItems.find((item) => equal(item.beforePath, activeReviewFocus.path))?.path ?? null;
  }, [activeReviewFocus, momentItems]);

  const focusReviewPosition = useCallback(
    (target: ReviewFocusRequest) => {
      const current = store.getState();
      setReviewFocus({
        documentId: current.documentId,
        path: target.beforePath,
        fen: target.beforeFen,
        summaryCreatedAt: current.report.summary?.createdAt ?? null,
        playedSan: target.playedSan,
        betterSan: target.betterSan,
      });
      goToMove(target.beforePath);
    },
    [goToMove, setReviewFocus, store],
  );

  const focusMoment = useCallback(
    (item: KeyMomentItem) => {
      focusReviewPosition({
        beforePath: item.beforePath,
        beforeFen: item.beforeFen,
        playedSan: item.san,
        betterSan: item.betterLine[0] ?? null,
      });
    },
    [focusReviewPosition],
  );

  const explainMoment = useCallback(
    (item: KeyMomentItem) => {
      focusMoment(item);
      const current = store.getState();
      atomStore.set(explainRequestAtom, {
        id: `explain-${++nextExplainRequestSeq}`,
        documentId: current.documentId,
        fen: item.beforeFen,
        clickedAt: Date.now(),
        question: buildExplainQuestion(t, item, judgements.hasCurrentJudgement),
      });
      selectStripTab(atomStore, ownerTabId, "coach");
    },
    [
      atomStore,
      explainRequestAtom,
      focusMoment,
      judgements.hasCurrentJudgement,
      ownerTabId,
      store,
      t,
    ],
  );

  // Debrief with the Coach (step 4, K3): one request to the board's Coach panel, carrying the
  // analysis key of the moves the review was made for, so a later change of the moves drops it.
  const debriefSeq = useRef(0);
  const requestDebrief = useCallback(() => {
    const current = store.getState();
    const seq = ++debriefSeq.current;
    void computeAnalysisKeyFromRoot(current.root)
      .then((analysisKey) => {
        const now = store.getState();
        if (seq !== debriefSeq.current || now.documentId !== current.documentId) return;
        atomStore.set(explainRequestAtom, {
          id: `debrief-${++nextExplainRequestSeq}`,
          kind: "debrief",
          analysisKey,
          documentId: now.documentId,
          fen: now.currentNode().fen,
          clickedAt: Date.now(),
          question: t("PersonalCoach.Debrief.FirstMessage"),
        });
        selectStripTab(atomStore, ownerTabId, "coach");
      })
      .catch((cause: unknown) => {
        // Only the newest click on the same game speaks; an earlier failure stays quiet.
        if (seq !== debriefSeq.current || store.getState().documentId !== current.documentId) {
          return;
        }
        warnSafely(`Debrief request failed: ${String(cause)}`);
        notifyUnlessCancelled(t("Common.Error"), t("PersonalCoach.Debrief.GameUnreadable"));
      });
  }, [atomStore, explainRequestAtom, ownerTabId, store, t]);

  const noteMoment = useCallback(
    (item: KeyMomentItem) => {
      atomStore.set(gameNoteRequestAtom, {
        id: crypto.randomUUID(),
        takeaway: {
          path: [...item.path],
          moveSan: item.san,
          beforeFen: item.beforeFen,
          reviewBetterSan: item.betterLine[0] ?? null,
        },
      });
    },
    [atomStore, gameNoteRequestAtom],
  );

  const modal = (
    <ReportModal
      tab={ownerTabId}
      initialFen={root.fen}
      moves={moves}
      reportingMode={reportingMode}
      closeReportingMode={closeReportingMode}
      setInProgress={setInProgress}
      registerOperation={setReportOperationId}
    />
  );

  if (!hasMoves) {
    return (
      <div className={classes.panelContainer}>
        <div className={classes.panelScroll} data-testid="report-scroll">
          {modal}
          <Paper withBorder p="md" data-testid="report-needs-moves">
            <Text c="dimmed">{t("Board.Analysis.Report.NeedsMoves")}</Text>
          </Paper>
        </div>
      </div>
    );
  }

  return (
    <div className={classes.panelContainer}>
      <div className={classes.panelScroll} data-testid="report-scroll">
        {modal}
        <div className={classes.sections}>
          {summaryCurrent && !inProgress ? (
            <div className={classes.headerBar}>
              <ReportProvenance summary={summary} />
              <Group
                gap="xs"
                wrap="wrap"
                justify="flex-end"
                style={{ flexShrink: 0, maxWidth: "100%" }}
              >
                <PracticeMistakesButton
                  exercises={mistakeExercises}
                  userSide={userSide}
                  onStart={practiceMistakes}
                />
                {assistantAvailable && judgements.summaryCurrent && (
                  <Button
                    variant="default"
                    size="xs"
                    leftSection={<AiChatIcon size="0.875rem" />}
                    onClick={requestDebrief}
                    data-testid="report-debrief"
                  >
                    {t("Board.Analysis.Report.Debrief")}
                  </Button>
                )}
                {unsavedReview && (
                  <Button
                    variant="default"
                    size="xs"
                    leftSection={<Save size="0.875rem" />}
                    onClick={saveShownReview}
                    data-tooltip={t("Board.Analysis.Report.SaveToGameDesc")}
                    data-testid="report-save-to-game"
                  >
                    {t("Board.Analysis.Report.SaveToGame")}
                  </Button>
                )}
                <UnavailableHint reason={readHint}>
                  <Button
                    variant="default"
                    size="xs"
                    leftSection={<RotateCcw size="0.875rem" />}
                    disabled={reading}
                    aria-description={readHint ?? undefined}
                    onClick={openReportingMode}
                    data-tooltip={reading ? undefined : t("Board.Analysis.Report.RegenerateDesc")}
                  >
                    {t("Board.Analysis.Report.Regenerate")}
                  </Button>
                </UnavailableHint>
              </Group>
            </div>
          ) : (
            <div className={classes.headerBar}>
              {summary && !summaryCurrent && (
                <Text
                  fz="sm"
                  c="dimmed"
                  className={classes.provenanceText}
                  data-testid="report-outdated"
                >
                  {t("Board.Analysis.Report.Outdated")}
                </Text>
              )}
              <div className={classes.generateButton} data-running={inProgress || undefined}>
                {reading && !inProgress ? (
                  <UnavailableHint reason={readHint}>
                    <Button
                      size="xs"
                      leftSection={<ScanSearch size="0.875rem" />}
                      disabled
                      aria-description={readHint ?? undefined}
                    >
                      {t("Board.Analysis.GenerateReport")}
                    </Button>
                  </UnavailableHint>
                ) : (
                  <ProgressButton
                    id={progressId}
                    redoable
                    compact
                    leftIcon={<ScanSearch size="0.875rem" />}
                    onClick={openReportingMode}
                    onCancel={handleCancel}
                    completeOnProgressSuccess={false}
                    labels={{
                      action: t("Board.Analysis.GenerateReport"),
                      inProgress: t("Board.Analysis.GeneratingReport"),
                    }}
                    inProgress={inProgress}
                    setInProgress={setInProgress}
                  />
                )}
              </div>
            </div>
          )}

          {gameSummary && (
            <Text fz="sm" fw={500} className={classes.summaryText} data-testid="report-summary">
              {formatGameSummary(t, gameSummary, formatSan)}
            </Text>
          )}

          <div className={classes.overviewGrid}>
            <Scoreboard
              stats={scoreboardStats}
              headers={headers}
              goToAnnotation={handleGoToAnnotation}
            />

            <Paper withBorder p="md">
              {stats.scoredPositions === 0 && !inProgress ? (
                <Text c="dimmed" data-testid="report-not-analysed">
                  {t("Board.Analysis.Report.NotAnalysed")}
                </Text>
              ) : (
                <Stack gap="xs">
                  <ExplainedLabel
                    label={t("Board.Analysis.Report.Evaluation")}
                    explanation={t("Board.Analysis.Report.EvaluationDesc")}
                    size="xs"
                    dimmed
                    className={classes.chartHeading}
                  />
                  <EvalChart
                    isAnalysing={inProgress}
                    highlightedMovePath={hoveredMomentPath ?? focusedMomentPath}
                    onHoverMove={setChartHoveredPath}
                    momentMarks={chartMomentMarks}
                  />
                  <TimeStrip
                    usage={timeUsage}
                    paths={playedPaths}
                    currentPosition={position}
                    onSelectMove={goToMove}
                  />
                </Stack>
              )}
            </Paper>
          </div>

          <OpeningBlock
            root={root}
            headers={headers}
            fingerprint={fingerprint}
            facts={summary?.facts}
            summaryCurrent={summaryCurrent}
            onFocusPosition={focusReviewPosition}
          />

          <KeyMoments
            items={momentItems}
            summaryCurrent={judgements.summaryCurrent}
            hasOverriddenFindings={judgements.moves.some((move) => move.override !== null)}
            hasCurrentJudgement={judgements.hasCurrentJudgement}
            showJudgementLabels={judgements.hasPlayerMarks && judgements.hasCurrentJudgement}
            focusedBeforePath={activeReviewFocus?.path ?? null}
            chartHoveredPath={chartHoveredPath}
            canExplain={assistantAvailable}
            tabType={currentTab?.type}
            onSelectMoment={focusMoment}
            onSelectBetterLine={goToMove}
            onExplainMoment={explainMoment}
            onNoteMoment={noteMoment}
            onHoverMoment={setHoveredMomentPath}
          />
        </div>
      </div>
    </div>
  );
}

function formatGameSummary(
  t: TFunction,
  summary: GameSummary,
  formatSan: (san: string) => string,
): string {
  const formatSummaryMove = (move: SummaryMoveRef) =>
    `${formatMoveNumber(move.halfMoves)} ${formatSan(move.san)}`;
  switch (summary.kind) {
    case "stayedBalanced":
      return t("Board.Analysis.Report.Summary.StayedBalanced");
    case "tookLead": {
      const move = formatSummaryMove(summary.move);
      return summary.side === "white"
        ? t("Board.Analysis.Report.Summary.TookLeadWhite", { move })
        : t("Board.Analysis.Report.Summary.TookLeadBlack", { move });
    }
    case "turnedGame": {
      const move = formatSummaryMove(summary.move);
      return summary.side === "white"
        ? t("Board.Analysis.Report.Summary.TurnedGameWhite", { move })
        : t("Board.Analysis.Report.Summary.TurnedGameBlack", { move });
    }
    case "balancedAgain": {
      const aheadMove = formatSummaryMove(summary.aheadMove);
      const balancedMove = formatSummaryMove(summary.balancedMove);
      return summary.side === "white"
        ? t("Board.Analysis.Report.Summary.BalancedAgainWhite", { aheadMove, balancedMove })
        : t("Board.Analysis.Report.Summary.BalancedAgainBlack", { aheadMove, balancedMove });
    }
  }
}

function formatLimit(t: TFunction, goMode: ReportSummary["goMode"]): string {
  if (goMode.t === "Depth") return t("Board.Analysis.Report.Limit.Depth", { value: goMode.c });
  if (goMode.t === "Time")
    return t("Board.Analysis.Report.Limit.Time", { value: goMode.c / MS_PER_SECOND });
  return t("Board.Analysis.Report.Limit.Nodes", { value: goMode.c.toLocaleString() });
}

function formatReportDate(language: string, timestamp: number): string {
  if (!Number.isFinite(timestamp) || Number.isNaN(new Date(timestamp).getTime())) {
    return "";
  }
  try {
    return new Intl.DateTimeFormat(language, { dateStyle: "medium" }).format(timestamp);
  } catch {
    return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(timestamp);
  }
}

/** Which engine and limit produced the report on the board, and when. */
function ReportProvenance({ summary }: { summary: ReportSummary }) {
  const { t, i18n } = useTranslation();
  const date = formatReportDate(i18n.language, summary.createdAt);
  return (
    <Text fz="sm" c="dimmed" className={classes.provenanceText} data-testid="report-provenance">
      {t("Board.Analysis.Report.Provenance", {
        engine: summary.engine,
        limit: formatLimit(t, summary.goMode),
        date,
      })}
      {summary.missingEvaluations > 0 &&
        ` ${t("Board.Analysis.Report.MissingEvaluations", { positions: summary.missingEvaluations })}`}
    </Text>
  );
}

export default ReportPanel;
