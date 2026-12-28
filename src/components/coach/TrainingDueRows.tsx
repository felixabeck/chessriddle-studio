import { Button, Group, Stack, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useNavigate } from "@tanstack/react-router";
import { useAtomValue, useStore as useAtomStore } from "jotai";
import { Play } from "lucide-react";
import {
  type ComponentPropsWithRef,
  createContext,
  type ReactElement,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import type {
  LessonTrainingItem,
  NotebookError,
  StudioTrainer,
  TrainingActivity,
} from "@/bindings";
import type { RepertoireFolder } from "@/components/library/libraryData";
import {
  dueRepertoireCount,
  dueTotalLabel,
  useLibraryDueCounts,
} from "@/components/library/useLibraryDueCounts";
import { libraryDiscoveryFailed, useLibraryData } from "@/components/library/useLibraryData";
import TrainOpeningsPopover, {
  type TrainOpeningsDue,
} from "@/components/panels/practice/TrainOpeningsPopover";
import type { TrainOpeningsLaunch } from "@/components/panels/practice/startOpeningsRun";
import { useDueFigures } from "@/components/panels/practice/useDueFigures";
import { useOpenTabLaunch } from "@/components/panels/practice/useOpeningsRun";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { activeTabAtom, tabsAtom } from "@/state/atoms";
import { coachNotebookRevisionAtom } from "@/state/coachNotebookRevision";
import { buildLessonQueue, earliestLessonDue } from "@/state/lessonTraining";
import { openTrainer, takeBackTrainerOpen, startOfActivity } from "@/utils/coach/openTrainer";
import classes from "./CoachPage.module.css";
import { isNotebookStoreFatalError, type NotebookStoreFatalState } from "./coachPageState";
import { formatTrainingErrorMessage } from "./trainingErrors";

/**
 * What today's training holds beside the day's tasks (#21): the repertoire positions and lessons
 * due now, and how to start each trainer. Shared by the due rows and the Start buttons of today's
 * tasks; `null` on any other day.
 */
type TodayTraining = {
  due: TrainOpeningsDue;
  folders: readonly RepertoireFolder[];
  listingInFlight: boolean;
  discoveryFailed: boolean;
  launch: TrainOpeningsLaunch;
  /** Lessons due now; `null` while they are read or when the read failed. */
  lessonsDue: number | null;
  lessonsError: NotebookError | null;
  reloadLessons: () => void;
  startTrainer: (trainer: StudioTrainer) => Promise<void>;
};

const TodayTrainingContext = createContext<TodayTraining | null>(null);

/** Today's training for a row that offers a Start; `null` on any other day. */
export function useTodayTraining(): TodayTraining | null {
  return useContext(TodayTrainingContext);
}

/** The lessons due now in every group, and when the next one becomes due. */
function lessonsDueFigures(items: readonly LessonTrainingItem[] | null) {
  if (items === null) return { count: null, nextDue: null };
  const now = Date.now();
  const next = earliestLessonDue(items, now);
  return {
    count: buildLessonQueue(items, null, now).length,
    nextDue: next === null ? null : new Date(next),
  };
}

/**
 * Reads what today's training needs in one place, for the rows inside it. Mounted from the first
 * time today is shown; while another day shows (`isToday` false) the rows inside get nothing.
 */
export function TodayTrainingProvider({
  isToday,
  onStoreFatal,
  children,
}: {
  isToday: boolean;
  onStoreFatal: (fatal: NotebookStoreFatalState) => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const atoms = useAtomStore();
  const navigate = useNavigate();
  const library = useLibraryData();
  const due = useLibraryDueCounts(library.rows);
  const discoveryFailed = libraryDiscoveryFailed(library);

  const notebookRevision = useAtomValue(coachNotebookRevisionAtom);
  const [lessons, setLessons] = useState<LessonTrainingItem[] | null>(null);
  const { count: lessonsDue } = useDueFigures(
    () => lessonsDueFigures(lessons),
    (figures) => figures.nextDue,
  );
  const [lessonsError, setLessonsError] = useState<NotebookError | null>(null);
  const [lessonsNonce, setLessonsNonce] = useState(0);
  useEffect(() => {
    let live = true;
    // A failed read keeps its message until the next answer, so a Retry never reads as nothing due.
    tauri
      .notebookLessonTrainingItems()
      .then((items) => {
        if (!live) return;
        setLessonsError(null);
        setLessons(items.items);
      })
      .catch((cause: unknown) => {
        if (!live) return;
        const code = notebookErrorCode(cause);
        if (code === "cancelled") return;
        if (isNotebookStoreFatalError(code)) {
          onStoreFatal(code);
          return;
        }
        setLessons(null);
        setLessonsError(code);
      });
    return () => {
      live = false;
    };
  }, [lessonsNonce, notebookRevision, onStoreFatal]);

  const launch = useOpenTabLaunch();

  const startTrainer = useCallback(
    async (trainer: StudioTrainer) => {
      const before = atoms.get(activeTabAtom);
      const opened = await openTrainer(atoms, trainer);
      if (opened.kind === "cancelled") return;
      if (opened.kind === "shown") {
        try {
          await navigate({ to: "/" });
          // The due row counts the lessons of every group, so the tab trains every group.
          if (trainer === "lessons")
            atoms.set(tabsAtom, (tabs) =>
              tabs.map((tab) => (tab.value === opened.tabId ? { ...tab, lessonGroup: null } : tab)),
            );
          return;
        } catch {
          // The boards could not be shown: the Start takes back what it did.
          takeBackTrainerOpen(atoms, opened, before, t("Tab.NewTab"));
        }
      }
      notifications.show({ color: "danger", message: t("Coach.Training.Today.StartFailed") });
    },
    [atoms, navigate, t],
  );

  const value: TodayTraining = {
    due,
    folders: library.repertoireFolders,
    listingInFlight: library.loading,
    discoveryFailed,
    launch,
    lessonsDue,
    lessonsError,
    reloadLessons: () => setLessonsNonce((n) => n + 1),
    startTrainer,
  };
  return (
    <TodayTrainingContext.Provider value={isToday ? value : null}>
      {children}
    </TodayTrainingContext.Provider>
  );
}

/** The repertoire Start: the Train openings popover, opening a board tab for the run. */
function RepertoireStart({ today, trigger }: { today: TodayTraining; trigger: ReactElement }) {
  return (
    <TrainOpeningsPopover
      launch={today.launch}
      due={today.due}
      folders={today.folders}
      listingInFlight={today.listingInFlight}
      discoveryFailed={today.discoveryFailed}
      trigger={trigger}
    />
  );
}

/**
 * The compact Start of a due row or a task. Extra props reach the button, so the repertoire Start
 * can serve as the Train openings popover's trigger.
 */
function StartButton({ testId, ...rest }: ComponentPropsWithRef<"button"> & { testId: string }) {
  const { t } = useTranslation();
  return (
    <Button
      size="compact-xs"
      variant="light"
      leftSection={<Play size="0.75rem" strokeWidth={2} aria-hidden />}
      data-testid={testId}
      {...rest}
    >
      {t("Coach.Training.Today.Start")}
    </Button>
  );
}

/** The Start of a task naming `activity`, on today's card only; nothing on another day. */
export function TaskStartButton({
  activity,
  title,
}: {
  activity: TrainingActivity;
  title: string;
}) {
  const { t } = useTranslation();
  const today = useTodayTraining();
  if (!today) return null;
  const trainer = startOfActivity(activity);
  if (trainer === null) return null;
  const button = (
    <StartButton
      testId="training-task-start"
      aria-label={t("Coach.Training.Today.StartTask", { title })}
      onClick={trainer === "duePositions" ? undefined : () => void today.startTrainer(trainer)}
    />
  );
  return trainer === "duePositions" ? <RepertoireStart today={today} trigger={button} /> : button;
}

/**
 * The due block on top of today's card: the repertoire positions and the lessons due now, each with
 * Start. A row with nothing due is left out, and so is the block when both are; a row that could
 * not be read says so, never "0 due".
 */
export function TrainingDueRows() {
  const { t } = useTranslation();
  const today = useTodayTraining();
  if (!today) return null;
  const { due, discoveryFailed } = today;
  const repertoires = dueRepertoireCount(due.rows);
  const incomplete = due.incomplete || discoveryFailed;
  // Decks still being read count as in flight, so no "0 due" shows before they are known.
  const inFlight = today.listingInFlight || due.discoveryPending;
  const showRepertoire = due.total > 0 || (incomplete && !inFlight);
  const showLessons = (today.lessonsDue ?? 0) > 0 || today.lessonsError !== null;
  if (!showRepertoire && !showLessons) return null;
  return (
    <Stack gap={4} data-testid="training-today-due">
      <Text size="xs" fw={600} c="dimmed" tt="uppercase">
        {t("Coach.Training.Today.Due")}
      </Text>
      {showRepertoire && (
        <Group
          gap="xs"
          wrap="nowrap"
          className={classes.dayTaskRow}
          data-testid="training-today-repertoire"
        >
          <Text size="sm" style={{ flex: 1 }}>
            {t("Coach.Training.Today.Repertoire")}: {dueTotalLabel(t, due.total, repertoires)}
            {incomplete && <> · {t("Home.DuePractice.Incomplete")}</>}
          </Text>
          {due.total > 0 && (
            <RepertoireStart
              today={today}
              trigger={<StartButton testId="training-today-repertoire-start" />}
            />
          )}
        </Group>
      )}
      {showLessons && (
        <Group
          gap="xs"
          wrap="nowrap"
          className={classes.dayTaskRow}
          data-testid="training-today-lessons"
        >
          {today.lessonsError ? (
            <>
              <Text
                size="sm"
                c="danger"
                style={{ flex: 1 }}
                data-testid="training-today-lessons-error"
              >
                {t("Coach.Training.Today.LessonsFailed")}{" "}
                {formatTrainingErrorMessage(t, today.lessonsError)}
              </Text>
              <Button size="compact-xs" variant="subtle" onClick={today.reloadLessons}>
                {t("Common.Retry")}
              </Button>
            </>
          ) : (
            <>
              <Text size="sm" style={{ flex: 1 }}>
                {t("Coach.Training.Today.Lessons", { count: today.lessonsDue ?? 0 })}
              </Text>
              <StartButton
                testId="training-today-lessons-start"
                onClick={() => void today.startTrainer("lessons")}
              />
            </>
          )}
        </Group>
      )}
    </Stack>
  );
}
