import { Badge, Button, Checkbox, Group, Loader, Paper, Stack, Text } from "@mantine/core";
import { useStore as useAtomStore } from "jotai";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { NotebookError, ProposedTask } from "@/bindings";
import coachClasses from "@/components/panels/coach/CoachPanel.module.css";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { personalConversationAtom, type PersonalTasksProposalMessage } from "@/state/personalCoach";
import {
  markTasksProposalAdded,
  setProposedTaskKept,
  setTasksProposalAdding,
} from "@/state/personalTasksProposal";
import { eventsByDay } from "@/utils/coach/calendar";
import type { CalendarDate } from "@/utils/coach/week";
import { coachNotebookRevisionAtom, formatCalendarDate } from "./coachPageState";
import { EventKindBadge } from "./TrainingEventLine";
import { formatTrainingErrorMessage } from "./trainingErrors";
import { useCalendarRange } from "./useCalendarRange";

type ProposedDay = { day: CalendarDate; tasks: { task: ProposedTask; index: number }[] };

function proposedDays(tasks: ProposedTask[]): ProposedDay[] {
  const byDay = new Map<CalendarDate, ProposedDay>();
  tasks.forEach((task, index) => {
    const entry = byDay.get(task.date) ?? { day: task.date, tasks: [] };
    entry.tasks.push({ task, index });
    byDay.set(task.date, entry);
  });
  return [...byDay.values()].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
}

/**
 * Tasks the Coach proposed for coming days (step 20, D), under its answer: grouped by day with the
 * dates already on each day, a checkbox per task (all on at first), and "Add to my training",
 * which adds the kept tasks once. The player's choice, the running add and the added state live on
 * the message, so they hold when the card unmounts and mounts again. When the days' dates cannot be read, the
 * card says so with Try again instead of showing days without them; a broken store says why.
 */
export function PersonalTasksProposalCard({
  proposal,
  conversationId,
  messageId,
  onShowCalendar,
}: {
  proposal: PersonalTasksProposalMessage;
  conversationId: string;
  messageId: string;
  onShowCalendar: (day: CalendarDate) => void;
}) {
  const { t, i18n } = useTranslation();
  const atoms = useAtomStore();
  const days = useMemo(() => proposedDays(proposal.tasks), [proposal.tasks]);
  const isKept = (index: number) => !proposal.unticked?.includes(index);
  const chosen = proposal.tasks.filter((_, index) => isKept(index));
  const adding = Boolean(proposal.adding);
  const [addError, setAddError] = useState<NotebookError | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // A broken store has no Coach page here to take it over: the card names it, without Try again.
  const [readFatal, setReadFatal] = useState<NotebookError | null>(null);
  const first = days[0]?.day ?? "";
  const last = days[days.length - 1]?.day ?? "";
  const { range, loading, error, retry } = useCalendarRange({
    start: first,
    end: last,
    reloadKey: 0,
    onStoreFatal: setReadFatal,
  });
  const readError = readFatal ?? error;
  const events = useMemo(
    () => (range ? eventsByDay(range, first, last) : null),
    [range, first, last],
  );

  const add = async () => {
    if (chosen.length === 0) return;
    // The claim on the message decides: a second click, or a card mounted again, gets none.
    let claimed = false;
    atoms.set(personalConversationAtom, (conversation) => {
      const next = setTasksProposalAdding(conversation, conversationId, messageId, true);
      claimed = next !== conversation;
      return next;
    });
    if (!claimed) return;
    setAddError(null);
    try {
      const added = await tauri.notebookAddProposedTasks(
        chosen.map(({ date, title, minutes, areaId, materialId, activity, games }) => ({
          date,
          title,
          minutes,
          areaId,
          materialId,
          activity,
          games,
        })),
      );
      const firstDay = added.reduce(
        (min, task) => (task.date < min ? task.date : min),
        added[0]?.date ?? chosen[0].date,
      );
      atoms.set(personalConversationAtom, (conversation) =>
        markTasksProposalAdded(conversation, conversationId, messageId, {
          count: added.length,
          firstDay,
        }),
      );
      atoms.set(coachNotebookRevisionAtom, (n) => n + 1);
    } catch (cause) {
      atoms.set(personalConversationAtom, (conversation) =>
        setTasksProposalAdding(conversation, conversationId, messageId, false),
      );
      const code = notebookErrorCode(cause);
      if (code !== "cancelled" && mountedRef.current) setAddError(code);
    }
  };

  const toggle = (index: number, on: boolean) => {
    atoms.set(personalConversationAtom, (conversation) =>
      setProposedTaskKept(conversation, conversationId, messageId, index, on),
    );
  };

  return (
    <Paper
      variant="inset"
      withBorder
      p="sm"
      radius="md"
      className={coachClasses.proposalCard}
      data-testid="personal-coach-tasks-proposal"
    >
      <Stack gap="xs">
        <Text size="sm" fw={600}>
          {t("PersonalCoach.TasksProposal.Title")}
        </Text>
        {proposal.reason.trim().length > 0 && (
          <Text size="xs" c="dimmed" style={{ overflowWrap: "anywhere" }}>
            {proposal.reason}
          </Text>
        )}

        {readError ? (
          <Group
            gap="xs"
            align="center"
            wrap="wrap"
            data-testid="personal-coach-tasks-proposal-read-error"
          >
            <Text size="xs" c="danger">
              {readFatal
                ? formatTrainingErrorMessage(t, readFatal, "tasks")
                : t("PersonalCoach.TasksProposal.DatesUnreadable")}
            </Text>
            {!readFatal && (
              <Button size="xs" variant="subtle" onClick={retry}>
                {t("Common.Retry")}
              </Button>
            )}
          </Group>
        ) : !events ? (
          loading && (
            <Group justify="center" py="xs">
              <Loader size="xs" />
            </Group>
          )
        ) : (
          <Stack gap="xs">
            {days.map(({ day, tasks }) => (
              <Stack key={day} gap={4} data-testid="personal-coach-tasks-proposal-day">
                <Group gap={6} wrap="wrap">
                  <Text size="xs" fw={600}>
                    {formatCalendarDate(day, i18n?.language)}
                  </Text>
                  {(events.get(day) ?? []).map(({ event, firstDay }) => (
                    <EventKindBadge
                      key={`${event.id}-${firstDay}`}
                      kind={event.kind}
                      size="xs"
                      testId="personal-coach-tasks-proposal-event"
                    >
                      {event.startTime ? `${event.startTime} ${event.title}` : event.title}
                    </EventKindBadge>
                  ))}
                </Group>
                {tasks.map(({ task, index }) => (
                  <Group key={index} gap={6} wrap="nowrap" align="flex-start">
                    <Checkbox
                      size="xs"
                      checked={isKept(index)}
                      onChange={(event) => toggle(index, event.currentTarget.checked)}
                      disabled={adding || Boolean(proposal.added)}
                      aria-label={task.title}
                      mt={2}
                      data-testid="personal-coach-tasks-proposal-task"
                    />
                    <Group gap={4} wrap="wrap">
                      <Text size="xs" style={{ overflowWrap: "anywhere" }}>
                        {task.title}
                      </Text>
                      {[
                        task.minutes !== null
                          ? t("Coach.Training.Week.Minutes", { minutes: task.minutes })
                          : null,
                        task.games !== null
                          ? t("Coach.Training.Task.GamesPlanned", { planned: task.games })
                          : null,
                        task.areaName,
                        task.materialTitle,
                      ]
                        .filter((item): item is string => Boolean(item))
                        .map((item, itemIndex) => (
                          <Badge key={itemIndex} size="xs" variant="light" color="gray">
                            {item}
                          </Badge>
                        ))}
                    </Group>
                  </Group>
                ))}
              </Stack>
            ))}
          </Stack>
        )}

        {addError && (
          <Text size="xs" c="danger" data-testid="personal-coach-tasks-proposal-error">
            {formatTrainingErrorMessage(t, addError, "tasks")}
          </Text>
        )}

        {proposal.added ? (
          <Group gap="xs" align="center" wrap="wrap">
            <Text size="xs" data-testid="personal-coach-tasks-proposal-added">
              {t("PersonalCoach.TasksProposal.Added", { count: proposal.added.count })}
            </Text>
            <Button
              size="xs"
              variant="default"
              onClick={() => onShowCalendar(proposal.added!.firstDay)}
              data-testid="personal-coach-tasks-proposal-show"
            >
              {t("PersonalCoach.TasksProposal.ShowInCalendar")}
            </Button>
          </Group>
        ) : (
          events &&
          !readError && (
            <Group justify="flex-start">
              <Button
                size="xs"
                variant="default"
                loading={adding}
                disabled={chosen.length === 0}
                onClick={() => void add()}
                data-testid="personal-coach-tasks-proposal-add"
              >
                {t("PersonalCoach.TasksProposal.Add")}
              </Button>
            </Group>
          )
        )}
      </Stack>
    </Paper>
  );
}
