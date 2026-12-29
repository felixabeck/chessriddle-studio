import { Alert, Button, Card, Group, Loader, Stack, Text, Title } from "@mantine/core";
import { useAtomValue, useStore } from "jotai";
import { AlertCircle } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CoachChangeRecord, NotebookError } from "@/bindings";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { refreshAfterCoachUndo } from "@/state/personalCoachTurns";
import { type CalendarDate, localTodayCalendarDate } from "@/utils/coach/week";
import { CoachChangeLine } from "./CoachChangeLine";
import classes from "./CoachPage.module.css";
import {
  coachNotebookRevisionAtom,
  formatCalendarDate,
  isNotebookStoreFatalError,
  type NotebookStoreFatalState,
} from "./coachPageState";
import { formatNotebookErrorMessage } from "./notebookErrorText";

type ChangeDay = { day: CalendarDate; changes: CoachChangeRecord[] };

/**
 * The changes by local calendar day, in the order the store lists them. A change whose day is
 * another than the one before it starts a new group, so a clock jump never reorders the list.
 */
function groupChangesByDay(changes: readonly CoachChangeRecord[]): ChangeDay[] {
  const days: ChangeDay[] = [];
  for (const change of changes) {
    const day = localTodayCalendarDate(new Date(change.changedAt));
    const last = days.at(-1);
    if (last?.day === day) {
      last.changes.push(change);
    } else {
      days.push({ day, changes: [change] });
    }
  }
  return days;
}

function formatChangeTime(timestampMs: number, locale: string | undefined): string {
  const date = new Date(timestampMs);
  try {
    return new Intl.DateTimeFormat(locale || undefined, { timeStyle: "short" }).format(date);
  } catch {
    return "";
  }
}

/**
 * The Coach's newest changes across every answer, by day, each with Undo. The store lists every
 * kind of change here, so this is a tab of its own on the Profile section.
 */
export function CoachChangesView({
  onStoreFatal,
}: {
  onStoreFatal: (state: NotebookStoreFatalState) => void;
}) {
  const { t, i18n } = useTranslation();
  const atoms = useStore();
  const notebookRevision = useAtomValue(coachNotebookRevisionAtom);
  // `null` until the log has been read once: a reload keeps what it showed, its empty line
  // included.
  const [changes, setChanges] = useState<CoachChangeRecord[] | null>(null);
  const [error, setError] = useState<NotebookError | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const loadedRef = useRef(false);
  const onStoreFatalRef = useRef(onStoreFatal);
  useEffect(() => {
    onStoreFatalRef.current = onStoreFatal;
  }, [onStoreFatal]);

  useEffect(() => {
    let stale = false;
    setError(null);
    tauri.notebookListCoachChanges(null).then(
      (result) => {
        if (stale) return;
        loadedRef.current = true;
        setChanges(result);
        setError(null);
      },
      (failure: unknown) => {
        if (stale) return;
        const code = notebookErrorCode(failure);
        if (code === "cancelled" && loadedRef.current) return;
        if (isNotebookStoreFatalError(code)) {
          onStoreFatalRef.current(code);
        } else {
          setError(code);
        }
      },
    );
    return () => {
      stale = true;
    };
  }, [notebookRevision, retryNonce]);

  const days = useMemo(() => groupChangesByDay(changes ?? []), [changes]);

  return (
    <Card
      withBorder
      radius="lg"
      padding="lg"
      className={classes.card}
      data-testid="notebook-coach-changes-card"
    >
      {error ? (
        <Alert
          color="danger"
          variant="light"
          icon={<AlertCircle size="1rem" />}
          data-testid="notebook-coach-changes-error"
        >
          <Group justify="space-between" align="center" gap="sm" wrap="wrap">
            <Text size="sm">{formatNotebookErrorMessage(t, error)}</Text>
            <Button
              size="xs"
              variant="default"
              onClick={() => setRetryNonce((n) => n + 1)}
              data-testid="notebook-coach-changes-retry"
            >
              {t("Common.Retry")}
            </Button>
          </Group>
        </Alert>
      ) : changes === null ? (
        <Group justify="center" py="sm" data-testid="notebook-coach-changes-loading">
          <Loader size="sm" />
        </Group>
      ) : changes.length === 0 ? (
        <Text size="sm" c="dimmed" data-testid="notebook-coach-changes-empty">
          {t("Coach.Notebook.Changes.Empty")}
        </Text>
      ) : (
        <Stack gap="lg" data-testid="notebook-coach-changes-list">
          {days.map((group) => (
            // The first change names the group: a day can come twice after a clock jump.
            <Stack key={group.changes[0].id} gap="xs" data-testid="coach-changes-day">
              <Title order={2} size="h5">
                {formatCalendarDate(group.day, i18n?.language)}
              </Title>
              <div>
                {group.changes.map((change) => (
                  <CoachChangeLine
                    key={change.id}
                    change={change}
                    timestamp={formatChangeTime(change.changedAt, i18n?.language)}
                    onUndone={() => refreshAfterCoachUndo(atoms)}
                    onStoreFatal={onStoreFatal}
                  />
                ))}
              </div>
            </Stack>
          ))}
        </Stack>
      )}
    </Card>
  );
}
