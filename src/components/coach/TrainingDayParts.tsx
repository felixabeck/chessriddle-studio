import type { TFunction } from "i18next";
import type { CSSProperties } from "react";
import type { TrainingArea } from "@/bindings";
import { type DayPart, dayParts, type DayTraining } from "@/utils/coach/calendar";
import { areaLook } from "@/utils/coach/trainingActivity";
import type { CalendarDate } from "@/utils/coach/week";
import classes from "./CoachPage.module.css";
import { formatCalendarDate } from "./coachPageState";

type DayPartArea = { id: string; name: string; colour: string };

/** The plan's areas in its order, each with the colour of its rows; none until the plan is read. */
export function dayPartAreas(areas: readonly TrainingArea[] | null): DayPartArea[] {
  return (areas ?? []).map((area, index) => ({
    id: area.id,
    name: area.name,
    colour: areaLook(area, index).colour,
  }));
}

/** The scale the days shown together share: minutes, never a share of each day's plan. */
export function dayScale(days: Iterable<DayTraining>): number {
  let scale = 1;
  for (const { plannedMinutes, trainedMinutes } of days)
    scale = Math.max(scale, plannedMinutes, trainedMinutes);
  return scale;
}

/** What was trained on a day, stacked from the bottom in the areas' colours. */
export function DayPartsStack({ parts }: { parts: DayPart<DayPartArea>[] }) {
  return parts.map(({ area, minutes, additional }) => (
    <span
      key={`${area?.id ?? ""}-${additional}`}
      className={classes.dayPart}
      data-additional={additional || undefined}
      style={{ flexGrow: minutes, "--day-part-colour": area?.colour } as CSSProperties}
      data-testid="training-day-part"
    />
  ));
}

/** The minutes trained against the ones planned, such as "69 / 55 min"; `null` without either. */
export function dayMinutesText(
  t: TFunction,
  { plannedMinutes, trainedMinutes }: DayTraining,
): string | null {
  if (plannedMinutes > 0)
    return t("Coach.Training.Week.Minutes", { minutes: `${trainedMinutes} / ${plannedMinutes}` });
  return trainedMinutes > 0 ? t("Coach.Training.Week.Minutes", { minutes: trainedMinutes }) : null;
}

/**
 * A day's button in words: its numbers as its name, and the minutes per area also as its hint.
 * Without the plan (`areas` is `null`) nothing is said about areas.
 */
export function dayButtonText(
  t: TFunction,
  language: string | undefined,
  day: CalendarDate,
  training: DayTraining,
  areas: readonly TrainingArea[] | null,
): { "aria-label": string; "data-tooltip": string | undefined } {
  const parts = areas ? dayParts(training.trained, areas) : [];
  const named = (additional: boolean) =>
    parts
      .filter((part) => part.additional === additional)
      .map(({ area, minutes }) => {
        const name = area?.name ?? t("Coach.Training.Week.WithoutArea");
        return `${name} ${t("Coach.Training.Week.Minutes", { minutes })}`;
      })
      .join(", ");
  const additional = named(true);
  const perArea = [
    named(false),
    additional && `${t("Coach.Training.Day.Additional")}: ${additional}`,
  ]
    .filter(Boolean)
    .join(" · ");
  const summary = t("Coach.Training.Week.DaySummary", {
    day: formatCalendarDate(day, language),
    trained: training.trainedMinutes,
    planned: training.plannedMinutes,
    done: training.done,
    total: training.total,
  });
  return {
    "aria-label": perArea ? `${summary}. ${perArea}` : summary,
    "data-tooltip": perArea || undefined,
  };
}
