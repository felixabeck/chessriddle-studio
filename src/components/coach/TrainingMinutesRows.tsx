import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Emoji } from "@/components/common/Emoji";
import { emojiOf } from "@/components/common/iconCatalog";
import type { AreaLook } from "@/utils/coach/trainingActivity";
import { CoachMeter } from "./CoachMarks";
import classes from "./CoachPage.module.css";

export type TrainingMinutesAreaRow = {
  key: string;
  name: string;
  logged: number;
  target: number | null;
  /** The area's icon and colour; a past review's facts keep none and stay neutral. */
  look?: AreaLook;
  testId?: string;
};

/**
 * Shared training-minutes visual rows used by `TrainingThisWeekView` and the review's
 * Training fact block (Contract check difference 1).
 *
 * - Area rows and the optional "without an area" row share one scale: the largest value among
 *   all logged minutes and area targets.
 * - An area with a target draws a track and a reference tick at its target; an area without a
 *   target and the without-area row draw bars without a tick.
 * - The total row uses its own scale (the larger of total minutes and the sum of targets),
 *   with a reference tick at the target sum when at least one area has a target.
 * - A scale of 0 draws no fill and no tick. An area with a look has its icon and colour; every
 *   other mark uses the neutral tone.
 */
export function TrainingMinutesRows({
  areas,
  withoutAreaMinutes,
  totalMinutes,
  areaRowsTestId,
  withoutAreaTestId,
  totalTestId,
}: {
  areas: readonly TrainingMinutesAreaRow[];
  withoutAreaMinutes: number;
  totalMinutes: number;
  areaRowsTestId?: string;
  withoutAreaTestId?: string;
  totalTestId?: string;
}) {
  const { t } = useTranslation();

  const { rowScale, targetSum, totalScale } = useMemo(() => {
    let maxRow = withoutAreaMinutes;
    let sumTargets = 0;
    let anyTarget = false;
    for (const row of areas) {
      if (row.logged > maxRow) maxRow = row.logged;
      if (row.target !== null) {
        anyTarget = true;
        sumTargets += row.target;
        if (row.target > maxRow) maxRow = row.target;
      }
    }
    const computedTargetSum = anyTarget ? sumTargets : null;
    return {
      rowScale: maxRow,
      targetSum: computedTargetSum,
      totalScale: Math.max(totalMinutes, computedTargetSum ?? 0),
    };
  }, [areas, withoutAreaMinutes, totalMinutes]);

  return (
    <>
      {(areas.length > 0 || withoutAreaMinutes > 0) && (
        <div className={classes.weekMeters} data-testid={areaRowsTestId}>
          {areas.map((row) => {
            const hasTarget = row.target !== null;
            const fraction = rowScale > 0 && row.logged > 0 ? row.logged / rowScale : null;
            const reference = row.target !== null && rowScale > 0 ? row.target / rowScale : null;
            const valueText = hasTarget
              ? t("Coach.Training.Week.Minutes", {
                  minutes: `${row.logged} / ${row.target}`,
                })
              : t("Coach.Training.Week.Minutes", { minutes: row.logged });
            return (
              <div key={row.key} className={classes.weekMeterRow} data-testid={row.testId}>
                <span className={classes.weekMeterLabel}>
                  {row.look && (
                    <span className={classes.weekMeterIcon}>
                      <Emoji glyph={emojiOf(row.look.icon)} />
                    </span>
                  )}
                  {row.name}
                </span>
                <CoachMeter
                  tone="neutral"
                  colour={row.look?.colour}
                  track={hasTarget}
                  fraction={fraction}
                  reference={reference}
                  value={valueText}
                  muted={row.logged === 0}
                />
              </div>
            );
          })}

          {withoutAreaMinutes > 0 && (
            <div className={classes.weekMeterRow} data-testid={withoutAreaTestId}>
              <span className={classes.weekMeterLabel}>{t("Coach.Training.Week.WithoutArea")}</span>
              <CoachMeter
                tone="neutral"
                fraction={rowScale > 0 ? withoutAreaMinutes / rowScale : null}
                value={t("Coach.Training.Week.Minutes", { minutes: withoutAreaMinutes })}
              />
            </div>
          )}
        </div>
      )}

      <div className={classes.weekTotalRow} data-testid={totalTestId}>
        <span className={classes.weekMeterLabel}>{t("Board.Database.StatsTable.Total")}</span>
        <CoachMeter
          tone="neutral"
          track={targetSum !== null}
          fraction={totalScale > 0 && totalMinutes > 0 ? totalMinutes / totalScale : null}
          reference={targetSum !== null && totalScale > 0 ? targetSum / totalScale : null}
          value={
            targetSum !== null
              ? t("Coach.Training.Week.Minutes", {
                  minutes: `${totalMinutes} / ${targetSum}`,
                })
              : t("Coach.Training.Week.Minutes", { minutes: totalMinutes })
          }
          muted={totalMinutes === 0}
        />
      </div>
    </>
  );
}
