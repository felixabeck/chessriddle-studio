import { Badge, Group, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { CalendarArrowUp, Pencil, Repeat } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { CalendarEvent, CalendarEventKind } from "@/bindings";
import { IconAction } from "@/components/common/IconAction";
import { safeFailureContext, warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { googleCalendarUrl, systemTimeZone } from "@/utils/coach/calendar";
import type { CalendarDate } from "@/utils/coach/week";
import classes from "./CoachPage.module.css";
import { CoachWrittenMark } from "./CoachWrittenMark";
import { formatCalendarDateRange } from "./coachPageState";

/**
 * A date's badge: the muted badge, whose text reads at 4.5:1 on every surface of the calendar,
 * with a dot in the kind's colour (a tinted badge falls below 4.5:1 on the inset rows).
 */
export function EventKindBadge({
  kind,
  size = "sm",
  className,
  children,
  testId,
}: {
  kind: CalendarEventKind;
  size?: "xs" | "sm";
  className?: string;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <Badge
      size={size}
      variant="light"
      color="gray"
      className={className}
      leftSection={<span className={classes.eventDot} data-kind={kind} aria-hidden />}
      data-testid={testId}
    >
      {children}
    </Badge>
  );
}

export function useEventKindLabel(): (kind: CalendarEventKind) => string {
  const { t } = useTranslation();
  return (kind) => {
    switch (kind) {
      case "tournament":
        return t("Coach.Training.Event.Kind.Tournament");
      case "club":
        return t("Coach.Training.Event.Kind.Club");
      case "other":
        return t("Coach.Training.Event.Kind.Other");
    }
  };
}

/** One date on a day: kind, time, title, place, a weekly mark, and its two actions. */
export function TrainingEventLine({
  event,
  firstDay,
  lastDay,
  onEdit,
}: {
  event: CalendarEvent;
  firstDay: CalendarDate;
  lastDay: CalendarDate;
  onEdit: () => void;
}) {
  const { t, i18n } = useTranslation();
  const kindLabel = useEventKindLabel();
  // Google's add-event page opens in the system browser; the date goes to Google only from
  // there. A failure to open says so.
  const addToGoogle = () => {
    void tauri
      .openExternalUrl(googleCalendarUrl(event, systemTimeZone()))
      .then(() => {
        if (event.skippedDays.length > 0) {
          notifications.show({ message: t("Coach.Training.Event.GoogleEveryWeek") });
        }
      })
      .catch((cause: unknown) => {
        warnSafely(`Failed to open Google Calendar: ${safeFailureContext(cause).message}`);
        notifications.show({ color: "danger", message: t("Coach.Training.Event.GoogleFailed") });
      });
  };
  // The time as entered; a date without an end time shows its start only.
  const time = event.startTime
    ? event.endTime
      ? `${event.startTime}–${event.endTime}`
      : event.startTime
    : null;

  return (
    <div className={classes.dayEventRow} data-testid="training-event-line" data-kind={event.kind}>
      <Group gap={6} wrap="wrap" className={classes.dayTaskBody}>
        <EventKindBadge kind={event.kind}>{kindLabel(event.kind)}</EventKindBadge>
        {time && (
          <Text size="sm" className={classes.tabular}>
            {time}
          </Text>
        )}
        <Text size="sm" fw={600}>
          {event.coachWritten && <CoachWrittenMark testId="training-event-coach" />}
          {event.title}
        </Text>
        {firstDay !== lastDay && (
          <Text size="xs" c="dimmed" className={classes.tabular}>
            {formatCalendarDateRange(firstDay, lastDay, i18n?.language)}
          </Text>
        )}
        {event.location && (
          <Text size="sm" c="dimmed">
            {event.location}
          </Text>
        )}
        {event.repeatWeekly && (
          <Repeat
            size="0.875rem"
            strokeWidth={2}
            aria-label={t("Coach.Training.Event.RepeatsWeekly")}
          />
        )}
      </Group>
      <div className={classes.notebookCardActions}>
        <IconAction
          variant="subtle"
          size="sm"
          label={t("Coach.Training.Event.AddToGoogle")}
          onClick={addToGoogle}
          data-testid="training-event-google"
        >
          <CalendarArrowUp size="0.875rem" strokeWidth={2} aria-hidden />
        </IconAction>
        <IconAction
          variant="subtle"
          size="sm"
          label={t("Coach.Notebook.Action.Edit")}
          onClick={onEdit}
          data-testid="training-event-edit"
        >
          <Pencil size="0.875rem" strokeWidth={2} aria-hidden />
        </IconAction>
      </div>
    </div>
  );
}
