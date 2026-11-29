import {
  Button,
  Group,
  Paper,
  SegmentedControl,
  Stack,
  Switch,
  Text,
  UnstyledButton,
} from "@mantine/core";
import type { Color } from "chessops";
import { INITIAL_FEN } from "chessops/fen";
import cx from "clsx";
import equal from "fast-deep-equal";
import { useAtom } from "jotai";
import type { TFunction } from "i18next";
import { ChevronLeft, ChevronRight, FileText } from "lucide-react";
import { type CSSProperties, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useFormatSan } from "@/hooks/useFormatSan";
import type { Score } from "@/bindings";
import { AiChatIcon } from "@/components/common/iconCatalog";
import { canAddTakeawayForMove, showKeyMomentInaccuraciesAtom } from "@/state/atoms";
import {
  annotationTextColor,
  type BasicAnnotation,
  isMajorMistakeAnnotation,
  isMistakeAnnotation,
  type MomentAnnotation,
  momentAnnotationColor,
} from "@/utils/annotation";
import { formatMoveNumber } from "@/utils/format";
import {
  classifyOpponentReply,
  formatMistakeKind,
  type GameSummary,
  type GameTimeUsage,
  type MainlineJudgementsResult,
  type MistakeKind,
  type OpponentReplyOutcome,
  type ReviewFact,
} from "@/utils/gameReview";
import { formatScore, INITIAL_SCORE } from "@/utils/score";
import type { TreeNode } from "@/utils/treeReducer";
import classes from "./AnalysisPanel.module.css";
import { ExplainedLabel } from "./ExplainedLabel";

const NO_VALUE = "–";

export type SideFilter = "both" | "white" | "black";

export interface KeyMomentItem {
  /** Mainline path of the move's node (`[0, ...]`, length === `mainlineIndex`). */
  path: number[];
  /** 1-based mainline index (`mainline[mainlineIndex]`). */
  mainlineIndex: number;
  halfMoves: number;
  san: string;
  /** Mover colour derived from root-anchored `halfMoves` (never `path.length % 2`). */
  color: Color;
  /** Saved evaluations (White-relative) before and after the move. */
  before: Score | null;
  after: Score | null;
  /** Engine's mark from a current judgement, or from `reportMark` in stand-in mode. */
  engineMark: BasicAnnotation | null;
  /** Player's own move-quality mark or `□`, excluding a mark the report wrote. */
  playerMark: MomentAnnotation | null;
  /**
   * Whether the move carries the review's own mark untouched: the row shows that one mark, never
   * "You … Engine …".
   */
  reviewMarkStands: boolean;
  /** True when the user's side is known and this move was played by the opponent. */
  isOpponent: boolean;
  /** User's reply outcome after an opponent's mistake or blunder, or `null`. */
  replyOutcome: OpponentReplyOutcome | null;
  /** Path to the position before the move (D4). */
  beforePath: number[];
  /** Full FEN of the position before the move. */
  beforeFen: string;
  /** Mistake kind from a current summary's review fact, or `null`. */
  mistakeKind: MistakeKind | null;
  /** Better line in SAN (from review fact when usable, else tree's `reportLine` sibling). */
  betterLine: string[];
  /** Path to the child of `beforeNode` matching `betterLine[0]`, when present. */
  betterChildPath: number[] | null;
  /** Whether this move is `summarizeGame`'s turning point. */
  isTurningPoint: boolean;
  /** Whether this move was played in time trouble. */
  inTimeTrouble: boolean;
  /**
   * Whether every mark that makes this move a key moment is an inaccuracy (`?!`), so the list's
   * Inaccuracies switch hides it.
   */
  onlyThroughInaccuracy: boolean;
}

/**
 * Joins `resolveMainlineJudgements`'s key moments with the mainline nodes, current review facts
 * (F3), opponent reply statements (F4), turning point (O3) and time trouble (O4).
 */
export function buildKeyMomentItems({
  root,
  judgements,
  facts,
  gameSummary,
  timeUsage,
}: {
  root: TreeNode;
  judgements: MainlineJudgementsResult;
  facts: readonly ReviewFact[] | undefined;
  gameSummary: GameSummary | null;
  timeUsage: GameTimeUsage;
}): KeyMomentItem[] {
  const mainlineNodes: TreeNode[] = [root];
  let cursor = root;
  while (cursor.children.length > 0) {
    cursor = cursor.children[0];
    mainlineNodes.push(cursor);
  }

  const factsByIndex = new Map<number, ReviewFact>();
  if (judgements.summaryCurrent && facts) {
    for (const fact of facts) {
      factsByIndex.set(fact.mainlineIndex, fact);
    }
  }

  const timeTroubleByIndex = new Map<number, boolean>();
  for (const entry of timeUsage.moves) {
    timeTroubleByIndex.set(entry.mainlineIndex, entry.inTimeTrouble);
  }

  const rootScore = root.score ?? (root.fen === INITIAL_FEN ? INITIAL_SCORE : null);
  const items: KeyMomentItem[] = [];
  for (const move of judgements.moves) {
    if (!move.isKeyMoment) continue;

    const beforeNode = mainlineNodes[move.mainlineIndex - 1];
    const movedNode = mainlineNodes[move.mainlineIndex];
    if (!beforeNode || !movedNode) continue;

    const beforePath = move.path.slice(0, -1);
    const beforeScore = move.mainlineIndex === 1 ? rootScore : beforeNode.score;
    const lookupFact = judgements.hasCurrentJudgement
      ? isMistakeAnnotation(move.engineMark)
      : judgements.summaryCurrent && isMistakeAnnotation(move.engineMark ?? move.playerMark);
    const fact = lookupFact ? (factsByIndex.get(move.mainlineIndex) ?? null) : null;

    // A promoted report line keeps its marker at children[0]: it is the played move,
    // so the better move is a report line beside it.
    const reportSiblingBetterMove =
      beforeNode.children.slice(1).find((child) => child.reportLine)?.san ?? null;
    const betterLine =
      fact && fact.betterLine.length > 0
        ? fact.betterLine
        : reportSiblingBetterMove
          ? [reportSiblingBetterMove]
          : [];
    const firstBetter = betterLine[0] ?? null;
    const betterChildIndex = firstBetter
      ? beforeNode.children.findIndex((child) => child.san === firstBetter)
      : -1;

    const nextMove = judgements.moves[move.mainlineIndex];
    const afterReplyNode = mainlineNodes[move.mainlineIndex + 1] ?? null;
    const replyOutcome = classifyOpponentReply({
      hasCurrentJudgement: judgements.hasCurrentJudgement,
      isOpponent: move.isOpponent,
      engineMark: move.engineMark,
      beforeReply: movedNode,
      afterReply: afterReplyNode,
      replyEngineMark:
        nextMove && nextMove.mainlineIndex === move.mainlineIndex + 1 ? nextMove.engineMark : null,
    });

    items.push({
      path: move.path,
      mainlineIndex: move.mainlineIndex,
      halfMoves: move.halfMoves,
      san: movedNode.san ?? "",
      color: move.color,
      before: beforeScore,
      after: movedNode.score,
      engineMark: move.engineMark,
      playerMark: move.playerMark,
      reviewMarkStands: move.reviewMarkStands,
      isOpponent: move.isOpponent,
      replyOutcome,
      beforePath,
      beforeFen: beforeNode.fen,
      mistakeKind: fact?.kind ?? null,
      betterLine,
      betterChildPath: betterChildIndex >= 0 ? [...beforePath, betterChildIndex] : null,
      isTurningPoint: gameSummary?.turningPoint === move.mainlineIndex,
      inTimeTrouble: timeTroubleByIndex.get(move.mainlineIndex) ?? false,
      onlyThroughInaccuracy: move.keyMomentReasons.every((reason) => reason.mark === "?!"),
    });
  }
  return items;
}

/**
 * Numbers a better line. The on-screen list passes the reader's `formatSan`; the Coach question
 * omits it, so the identity default keeps the AI-bound text in English SAN.
 */
function formatBetterLine(
  betterLine: readonly string[],
  startHalfMoves: number,
  formatSan: (san: string) => string = (san) => san,
): string {
  if (betterLine.length === 0) return "";
  const parts = [formatSan(betterLine[0])];
  for (let i = 1; i < betterLine.length; i++) {
    const halfMoves = startHalfMoves + i;
    if (halfMoves % 2 === 1) {
      parts.push(`${Math.ceil(halfMoves / 2)}. ${formatSan(betterLine[i])}`);
    } else {
      parts.push(formatSan(betterLine[i]));
    }
  }
  return parts.join(" ");
}

/** Whether the Explain action is offered on `item` under the F4 rule. */
function canExplainKeyMoment(item: KeyMomentItem, hasCurrentJudgement: boolean): boolean {
  if (!hasCurrentJudgement) {
    return isMistakeAnnotation(item.engineMark ?? item.playerMark);
  }
  if (item.isOpponent) {
    return isMajorMistakeAnnotation(item.engineMark) || isMajorMistakeAnnotation(item.playerMark);
  }
  return isMistakeAnnotation(item.engineMark) || isMistakeAnnotation(item.playerMark);
}

/**
 * Builds the translated Coach explanation question for a key moment (F4, O7).
 * Uses literal keys so i18next extraction retains every sentence variant.
 */
export function buildExplainQuestion(
  t: TFunction,
  item: KeyMomentItem,
  hasCurrentJudgement = false,
): string {
  const plainMove = `${formatMoveNumber(item.halfMoves)} ${item.san}`;
  const before = item.before ? formatScore(item.before.value) : NO_VALUE;
  const after = item.after ? formatScore(item.after.value) : NO_VALUE;
  const better = formatBetterLine(item.betterLine, item.halfMoves);
  const ask = better
    ? t("Board.Analysis.Report.ExplainQuestion.AskWithBetter", { better })
    : t("Board.Analysis.Report.ExplainQuestion.Ask");

  if (hasCurrentJudgement) {
    // (1) Opponent row whose engine's mark is `?` or `??`, whatever the player's mark.
    if (item.isOpponent && isMajorMistakeAnnotation(item.engineMark)) {
      return t("Board.Analysis.Report.ExplainQuestion.OpponentEngineMistake", {
        move: plainMove,
        engineMark: item.engineMark,
        before,
        after,
      });
    }

    // (2) Opponent row whose engine's mark is not `?`/`??` while the player marked it `?`/`??`.
    if (
      item.isOpponent &&
      !isMajorMistakeAnnotation(item.engineMark) &&
      isMajorMistakeAnnotation(item.playerMark)
    ) {
      return t("Board.Analysis.Report.ExplainQuestion.OpponentPlayerMistake", {
        move: plainMove,
        playerMark: item.playerMark,
        engineMark: item.engineMark ?? t("Board.Analysis.Report.NoMark"),
        before,
        after,
      });
    }

    // (3) User's (or unknown-side) move where player set a mark differing from engine's mistake mark.
    if (
      !item.isOpponent &&
      item.playerMark !== null &&
      item.playerMark !== item.engineMark &&
      isMistakeAnnotation(item.engineMark)
    ) {
      const lead = t("Board.Analysis.Report.ExplainQuestion.DisagreedEngineMistake", {
        move: plainMove,
        playerMark: item.playerMark,
        engineMark: item.engineMark,
        before,
        after,
      });
      return `${lead} ${ask}`;
    }

    // (4) User's (or unknown-side) move where player marked a mistake and engine sees none.
    if (
      !item.isOpponent &&
      isMistakeAnnotation(item.playerMark) &&
      !isMistakeAnnotation(item.engineMark)
    ) {
      return t("Board.Analysis.Report.ExplainQuestion.PlayerOnlyMistake", {
        move: plainMove,
        playerMark: item.playerMark,
        engineMark: item.engineMark ?? t("Board.Analysis.Report.NoMark"),
        before,
        after,
      });
    }
  }

  const singleMark = item.engineMark ?? item.playerMark ?? "";
  const move = `${plainMove}${singleMark}`;
  const played = item.mistakeKind
    ? t("Board.Analysis.Report.ExplainQuestion.PlayedWithKind", {
        move,
        kind: formatMistakeKind(t, item.mistakeKind),
        before,
        after,
      })
    : t("Board.Analysis.Report.ExplainQuestion.Played", {
        move,
        before,
        after,
      });
  return `${played} ${ask}`;
}

interface KeyMomentsProps {
  items: readonly KeyMomentItem[];
  summaryCurrent: boolean;
  /**
   * Whether the player changed or removed a mark a review wrote on the main line (any
   * `resolveMainlineJudgements` entry with an `override`), so an empty list under a current
   * summary is the player's doing, not an empty review.
   */
  hasOverriddenFindings?: boolean;
  hasCurrentJudgement: boolean;
  showJudgementLabels: boolean;
  focusedBeforePath: number[] | null;
  chartHoveredPath: number[] | null;
  canExplain?: boolean;
  tabType?: string;
  onSelectMoment: (item: KeyMomentItem) => void;
  onSelectBetterLine: (path: number[]) => void;
  onExplainMoment?: (item: KeyMomentItem) => void;
  onNoteMoment?: (item: KeyMomentItem) => void;
  onHoverMoment: (movePath: number[] | null) => void;
}

/** Key mainline moves in game order with side filter, dual judgements and board walkthrough (F4, O5). */
export function KeyMoments({
  items,
  summaryCurrent,
  hasOverriddenFindings = false,
  hasCurrentJudgement,
  showJudgementLabels,
  focusedBeforePath,
  chartHoveredPath,
  canExplain = false,
  tabType,
  onSelectMoment,
  onSelectBetterLine,
  onExplainMoment,
  onNoteMoment,
  onHoverMoment,
}: KeyMomentsProps) {
  const { t } = useTranslation();
  const formatSan = useFormatSan();
  const [sideFilter, setSideFilter] = useState<SideFilter>("both");
  const [showInaccuracies, setShowInaccuracies] = useAtom(showKeyMomentInaccuraciesAtom);

  // The switch filters this list only: the notation, the chart and the counts keep every mark.
  const shownItems = useMemo(
    () => (showInaccuracies ? items : items.filter((item) => !item.onlyThroughInaccuracy)),
    [items, showInaccuracies],
  );
  const filteredItems = useMemo(
    () =>
      sideFilter === "both" ? shownItems : shownItems.filter((item) => item.color === sideFilter),
    [shownItems, sideFilter],
  );

  const currentIndex = focusedBeforePath
    ? filteredItems.findIndex((item) => equal(item.beforePath, focusedBeforePath))
    : -1;

  const canGoPrevious = filteredItems.length > 0 && currentIndex !== 0;
  const canGoNext = filteredItems.length > 0 && currentIndex !== filteredItems.length - 1;

  const handlePrevious = () => {
    if (filteredItems.length === 0) return;
    if (currentIndex === -1) {
      onSelectMoment(filteredItems[filteredItems.length - 1]);
    } else if (currentIndex > 0) {
      onSelectMoment(filteredItems[currentIndex - 1]);
    }
  };

  const handleNext = () => {
    if (filteredItems.length === 0) return;
    if (currentIndex === -1) {
      onSelectMoment(filteredItems[0]);
    } else if (currentIndex < filteredItems.length - 1) {
      onSelectMoment(filteredItems[currentIndex + 1]);
    }
  };

  const formatEval = (score: Score | null) => (score ? formatScore(score.value) : NO_VALUE);

  if (items.length === 0) {
    return (
      <Paper withBorder p="md">
        <Text fw={600} id="report-key-moments" mb="xs">
          {t("Board.Analysis.Report.KeyMoments")}
        </Text>
        <Text fz="sm" c="dimmed" data-testid="report-key-moments-empty">
          {!summaryCurrent
            ? t("Board.Analysis.Report.NoMomentsNoReview")
            : hasOverriddenFindings
              ? t("Board.Analysis.Report.NoMomentsAllOverridden")
              : t("Board.Analysis.Report.NoMomentsNoneFound")}
        </Text>
      </Paper>
    );
  }

  return (
    <Paper withBorder p="md">
      <Group justify="space-between" align="baseline" gap="xs" mb="xs" wrap="wrap">
        <Text fw={600} id="report-key-moments">
          {t("Board.Analysis.Report.KeyMoments")}
        </Text>
        <ExplainedLabel
          label={t("Board.Analysis.Report.EvalDirectionLabel")}
          explanation={t("Board.Analysis.Report.EvalDirectionDesc")}
          size="xs"
          dimmed
        />
      </Group>

      <div className={classes.keyMomentsToolbar}>
        <div className={classes.keyMomentsFilters}>
          <SegmentedControl
            aria-label={t("Board.Analysis.Report.FilterSide")}
            size="xs"
            value={sideFilter}
            onChange={(value) => setSideFilter(value as SideFilter)}
            data={[
              { value: "both", label: t("Board.Analysis.Report.FilterBoth") },
              { value: "white", label: t("Board.Analysis.Report.FilterWhite") },
              { value: "black", label: t("Board.Analysis.Report.FilterBlack") },
            ]}
          />
          <Switch
            size="xs"
            checked={showInaccuracies}
            onChange={(event) => setShowInaccuracies(event.currentTarget.checked)}
            label={t("Board.Analysis.Report.ShowInaccuracies")}
            data-testid="report-key-moments-inaccuracies"
          />
        </div>
        <div className={classes.walkthroughButtons}>
          <Button
            variant="default"
            size="xs"
            leftSection={<ChevronLeft size="0.875rem" />}
            onClick={handlePrevious}
            disabled={!canGoPrevious}
          >
            {t("Board.Analysis.Report.PreviousMoment")}
          </Button>
          <Button
            variant="default"
            size="xs"
            rightSection={<ChevronRight size="0.875rem" />}
            onClick={handleNext}
            disabled={!canGoNext}
          >
            {t("Board.Analysis.Report.NextMoment")}
          </Button>
        </div>
      </div>

      {shownItems.length === 0 ? (
        <Text fz="sm" c="dimmed" data-testid="report-key-moments-empty">
          {t("Board.Analysis.Report.NoMomentsInaccuraciesHidden", { count: items.length })}
        </Text>
      ) : filteredItems.length === 0 ? (
        <Text fz="sm" c="dimmed">
          {t("Board.Analysis.Report.NoMomentsForSide")}
        </Text>
      ) : (
        <Stack
          gap={4}
          component="ul"
          aria-labelledby="report-key-moments"
          className={classes.keyMoments}
        >
          {filteredItems.map((item) => {
            const isCurrent =
              focusedBeforePath !== null && equal(focusedBeforePath, item.beforePath);
            const isHighlighted = chartHoveredPath !== null && equal(chartHoveredPath, item.path);
            const primaryMark = item.engineMark ?? item.playerMark;
            const markHue = primaryMark ? momentAnnotationColor(primaryMark) : "gray";
            // A review mark the player left standing is accepted: one mark, no "You … Engine …"
            // (d-20261130-15).
            const showBothJudgements =
              showJudgementLabels && !item.reviewMarkStands && item.engineMark !== item.playerMark;
            const formattedBetter = formatBetterLine(item.betterLine, item.halfMoves, formatSan);
            const hasMeta =
              showBothJudgements ||
              item.isOpponent ||
              item.replyOutcome !== null ||
              item.mistakeKind !== null ||
              item.isTurningPoint ||
              item.inTimeTrouble;
            const showExplain =
              Boolean(canExplain && onExplainMoment) &&
              canExplainKeyMoment(item, hasCurrentJudgement);
            const showNote = Boolean(onNoteMoment) && canAddTakeawayForMove(tabType, item.path);

            return (
              <li
                key={item.halfMoves}
                className={cx(
                  classes.keyMomentRow,
                  isCurrent && classes.keyMomentCurrent,
                  isHighlighted && classes.keyMomentHighlighted,
                )}
                // The bar uses the raw NAG hue; the mark glyph uses annotationTextColor for contrast.
                style={
                  {
                    "--key-moment-color": `var(--mantine-color-${markHue}-6)`,
                  } as CSSProperties
                }
                data-testid="report-key-moment"
                data-current={isCurrent || undefined}
                data-highlighted={isHighlighted || undefined}
                onMouseEnter={() => onHoverMoment(item.path)}
                onMouseLeave={() => onHoverMoment(null)}
                onFocus={() => onHoverMoment(item.path)}
                onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                    onHoverMoment(null);
                  }
                }}
              >
                <UnstyledButton
                  type="button"
                  className={classes.keyMomentMain}
                  aria-current={isCurrent ? "true" : undefined}
                  onClick={() => onSelectMoment(item)}
                >
                  <span className={classes.keyMomentNumber}>
                    {formatMoveNumber(item.halfMoves)}{" "}
                  </span>
                  <span className={classes.keyMomentMove}>
                    {formatSan(item.san)}
                    {!showBothJudgements && primaryMark && (
                      <span style={{ color: annotationTextColor(markHue) }}>{primaryMark}</span>
                    )}
                  </span>
                  <span className={classes.evalChange}>
                    {formatEval(item.before)} → {formatEval(item.after)}
                  </span>
                  {hasMeta && (
                    <span className={classes.keyMomentMeta}>
                      {showBothJudgements && (
                        <span
                          className={classes.judgementPair}
                          data-testid="report-key-moment-judgements"
                        >
                          {(
                            [
                              {
                                key: "you",
                                label: t("Board.Analysis.Report.JudgementYou"),
                                mark: item.playerMark,
                              },
                              {
                                key: "engine",
                                label: t("Board.Analysis.Report.JudgementEngine"),
                                mark: item.engineMark,
                              },
                            ] as const
                          ).map(({ key, label, mark }) => (
                            <span key={key} className={classes.judgementEntry}>
                              <span className={classes.judgementLabel}>{label}</span>
                              {mark ? (
                                <span
                                  className={classes.judgementMark}
                                  style={{
                                    color: annotationTextColor(momentAnnotationColor(mark)),
                                  }}
                                >
                                  {mark}
                                </span>
                              ) : (
                                <span className={classes.judgementNone}>
                                  {t("Board.Analysis.Report.NoMark")}
                                </span>
                              )}
                            </span>
                          ))}
                        </span>
                      )}
                      {item.isOpponent && (
                        <span
                          className={classes.momentTag}
                          data-testid="report-key-moment-opponent"
                        >
                          {t("Board.Analysis.Report.Tag.Opponent")}
                        </span>
                      )}
                      {item.replyOutcome === "punished" && (
                        <span
                          className={classes.replyStatement}
                          data-testid="report-key-moment-reply"
                        >
                          {t("Board.Analysis.Report.ReplyPunished")}
                        </span>
                      )}
                      {item.replyOutcome === "missed" && (
                        <span
                          className={cx(classes.replyStatement, classes.replyMissed)}
                          data-testid="report-key-moment-reply"
                        >
                          {t("Board.Analysis.Report.ReplyMissed")}
                        </span>
                      )}
                      {item.mistakeKind && (
                        <span className={classes.mistakeKind}>
                          {formatMistakeKind(t, item.mistakeKind)}
                        </span>
                      )}
                      {item.isTurningPoint && (
                        <span className={classes.momentTag}>
                          {t("Board.Analysis.Report.Tag.TurningPoint")}
                        </span>
                      )}
                      {item.inTimeTrouble && (
                        <span className={cx(classes.momentTag, classes.momentTagTrouble)}>
                          {t("Board.Analysis.Report.Tag.TimeTrouble")}
                        </span>
                      )}
                    </span>
                  )}
                </UnstyledButton>
                {(formattedBetter || showExplain || showNote) && (
                  <div className={classes.keyMomentFooter}>
                    {formattedBetter && (
                      <div className={classes.betterLineRow}>
                        {item.betterChildPath ? (
                          <UnstyledButton
                            type="button"
                            className={classes.betterLineLink}
                            onClick={() => onSelectBetterLine(item.betterChildPath!)}
                          >
                            {t("Board.Analysis.Report.BetterMove", { move: formattedBetter })}
                          </UnstyledButton>
                        ) : (
                          <Text
                            component="span"
                            fz="xs"
                            c="dimmed"
                            className={classes.betterLineText}
                          >
                            {t("Board.Analysis.Report.BetterMove", { move: formattedBetter })}
                          </Text>
                        )}
                      </div>
                    )}
                    {(showNote || showExplain) && (
                      <div className={classes.keyMomentActions}>
                        {showNote && (
                          <Button
                            type="button"
                            variant="subtle"
                            size="compact-xs"
                            leftSection={<FileText size="0.875rem" aria-hidden />}
                            onClick={(event) => {
                              event.stopPropagation();
                              onNoteMoment?.(item);
                            }}
                            data-testid="report-key-moment-note"
                          >
                            {t("Board.Analysis.Report.Note")}
                          </Button>
                        )}
                        {showExplain && (
                          <Button
                            type="button"
                            variant="subtle"
                            size="compact-xs"
                            leftSection={<AiChatIcon size="0.875rem" aria-hidden />}
                            onClick={(event) => {
                              event.stopPropagation();
                              onExplainMoment?.(item);
                            }}
                          >
                            {t("Board.Analysis.Report.Explain")}
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </Stack>
      )}
    </Paper>
  );
}
