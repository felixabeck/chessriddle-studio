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
  isMajorMistakeAnnotation,
  isMistakeAnnotation,
  momentAnnotationColor,
} from "@/utils/annotation";
import { formatMoveNumber } from "@/utils/format";
import { formatMistakeKind, isMarkDecidedByPlayer } from "@/utils/gameReview";
import { formatScore } from "@/utils/score";
import classes from "./AnalysisPanel.module.css";
import { ExplainedLabel } from "@/components/common/ExplainedLabel";

// The join moved to `src/utils/gameReview.ts` (step 4, K2); re-exported for this panel's callers.
export { buildKeyMomentItems, type KeyMomentItem } from "@/utils/gameReview";
import type { KeyMomentItem } from "@/utils/gameReview";

const NO_VALUE = "–";

export type SideFilter = "both" | "white" | "black";

/**
 * Numbers a better line. The on-screen list passes the reader's `formatSan`; the Coach question
 * omits it, so the identity default keeps the AI-bound text in English SAN.
 */
export function formatBetterLine(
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

    // Cases (2) to (4) quote the game's mark. The question says "I marked" only where the player
    // is known to have set it; otherwise the mark may come from an import or an earlier review,
    // and the question names it as the game's (d-20261221-08).
    const byPlayer = isMarkDecidedByPlayer(item);

    // (2) Opponent row whose engine's mark is not `?`/`??` while the game marks it `?`/`??`.
    if (
      item.isOpponent &&
      !isMajorMistakeAnnotation(item.engineMark) &&
      isMajorMistakeAnnotation(item.playerMark)
    ) {
      const values = {
        move: plainMove,
        playerMark: item.playerMark,
        engineMark: item.engineMark ?? t("Board.Analysis.Report.NoMark"),
        before,
        after,
      };
      return byPlayer
        ? t("Board.Analysis.Report.ExplainQuestion.OpponentPlayerMistake", values)
        : t("Board.Analysis.Report.ExplainQuestion.OpponentGameMistake", values);
    }

    // (3) User's (or unknown-side) move whose game mark differs from the engine's mistake mark.
    if (
      !item.isOpponent &&
      item.playerMark !== null &&
      item.playerMark !== item.engineMark &&
      isMistakeAnnotation(item.engineMark)
    ) {
      const values = {
        move: plainMove,
        playerMark: item.playerMark,
        engineMark: item.engineMark,
        before,
        after,
      };
      const lead = byPlayer
        ? t("Board.Analysis.Report.ExplainQuestion.DisagreedEngineMistake", values)
        : t("Board.Analysis.Report.ExplainQuestion.GameMarkEngineMistake", values);
      return `${lead} ${ask}`;
    }

    // (4) User's (or unknown-side) move that the game marks a mistake while the engine sees none.
    if (
      !item.isOpponent &&
      isMistakeAnnotation(item.playerMark) &&
      !isMistakeAnnotation(item.engineMark)
    ) {
      const values = {
        move: plainMove,
        playerMark: item.playerMark,
        engineMark: item.engineMark ?? t("Board.Analysis.Report.NoMark"),
        before,
        after,
      };
      return byPlayer
        ? t("Board.Analysis.Report.ExplainQuestion.PlayerOnlyMistake", values)
        : t("Board.Analysis.Report.ExplainQuestion.GameOnlyMistake", values);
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
                                key: "game",
                                // "You" only where the player is known to have set, changed or
                                // removed the mark (d-20261221-08).
                                label: isMarkDecidedByPlayer(item)
                                  ? t("Board.Analysis.Report.JudgementYou")
                                  : t("Board.Analysis.Report.JudgementGame"),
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
