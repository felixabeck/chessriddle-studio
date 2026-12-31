import { List, Text } from "@mantine/core";
import { useAtomValue, useSetAtom, useStore } from "jotai";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { CoachJob, JobAction, JobException } from "@/bindings";
import { notebookErrorCode } from "@/platform/coach";
import { warnSafely } from "@/platform/errors";
import {
  changeCoachJob,
  type CoachJobActivity,
  coachJobActivityAtom,
  coachJobAtom,
  coachJobResumeAtom,
  coachJobUndoAtom,
  undoCoachJob,
} from "@/state/coachJobs";
import { CoachStatusAction, CoachStatusLine } from "./CoachStatusLine";

type Translate = ReturnType<typeof useTranslation>["t"];

function pauseText(t: Translate, pause: CoachJob["pause"]): string {
  switch (pause) {
    case "notice":
      return t("CoachJob.Pause.Notice");
    case "otherLibrary":
      return t("CoachJob.Pause.OtherLibrary");
    case "writesOff":
      return t("CoachJob.Pause.WritesOff");
    case "usageLimit":
      return t("CoachJob.Pause.UsageLimit");
    case "signIn":
      return t("CoachJob.Pause.SignIn");
    // The Coach's connections could not be opened, so the same words fit.
    case "coachOff":
    case "connection":
      return t("CoachJob.Pause.Connection");
    case "provider":
      return t("CoachJob.Pause.Provider");
    case "failures":
      return t("CoachJob.Pause.Failures");
    case "undoFull":
      return t("CoachJob.Pause.UndoFull");
    case "restored":
      return t("CoachJob.Pause.Restored");
    case "other":
      return t("CoachJob.Pause.Other");
    case "player":
    case null:
    case undefined:
      return t("RepertoireCheck.Paused");
  }
}

function activityText(t: Translate, activity: CoachJobActivity | null): string {
  switch (activity) {
    case null:
      return t("RepertoireCheck.Starting");
    case "working":
      return t("CoachJob.Working");
    case "retrying":
      return t("CoachJob.Retrying");
    case "waiting":
      return t("CoachJob.Waiting");
    case "otherWindow":
      return t("CoachJob.OtherWindow");
    case "failed":
      return t("CoachJob.NotStored");
  }
}

function exceptionText(t: Translate, { reason, note }: JobException): string {
  switch (reason) {
    case "coach":
      return note;
    case "gone":
      return t("CoachJob.Exception.Gone");
    case "changed":
      return t("CoachJob.Exception.Changed");
    case "notEditable":
      return t("CoachJob.Exception.NotEditable");
    case "gaveUp":
      return t("CoachJob.Exception.GaveUp");
  }
}

/**
 * The Coach's job in one line, while there is one: what it is, how far it is, why it waits, and
 * what can be done with it. A job that ended stays until it is hidden and names what it left out.
 */
export function CoachJobLine({ className }: { className?: string }) {
  const job = useAtomValue(coachJobAtom);
  // What a failed action or the open list left belongs to its job.
  return job && <JobLine key={job.id} job={job} className={className} />;
}

function JobLine({ job, className }: { job: CoachJob; className?: string }) {
  const { t } = useTranslation();
  const atoms = useStore();
  const shown = useAtomValue(coachJobActivityAtom);
  const undone = useAtomValue(coachJobUndoAtom);
  const runAgain = useSetAtom(coachJobResumeAtom);
  const [undoing, setUndoing] = useState(false);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);

  const activity = shown?.job === job.id ? shown.activity : null;
  const ended = job.status === "finished" || job.status === "stopped";
  const left = undone?.job === job.id ? undone : null;
  const run = async (kind: JobAction["kind"] | "undo", work: () => Promise<void>) => {
    setUndoing(kind === "undo");
    setFailed(false);
    try {
      await work();
    } catch (cause) {
      warnSafely(`Coach job: ${kind} failed (${notebookErrorCode(cause)})`);
      setFailed(true);
    } finally {
      setUndoing(false);
    }
  };
  const act = (action: JobAction) => () =>
    void run(action.kind, () => changeCoachJob(atoms, job.id, action));
  const states: Record<CoachJob["status"], () => string> = {
    running: () => activityText(t, activity),
    paused: () => pauseText(t, job.pause),
    finished: () => t("CoachJob.Finished"),
    stopped: () => t("CoachJob.Stopped"),
  };

  return (
    <CoachStatusLine
      className={className}
      testId="coach-job-line"
      title={t("CoachJob.Title", { name: job.title })}
      parts={[
        states[job.status](),
        t("CoachJob.Progress", { done: job.done, total: job.total }),
        left && left.skipped > 0
          ? t("Coach.Notebook.Changes.UndoAllSkipped", { skipped: left.skipped })
          : null,
        left && left.failed > 0
          ? t("Coach.Notebook.Changes.UndoAllGamesFailed", { failed: left.failed })
          : null,
        failed ? t("CoachJob.ActionFailed") : null,
      ]}
      below={
        open &&
        job.exceptions.length > 0 && (
          <List size="xs" w="100%" mah="12rem" className="overflow-auto">
            {job.exceptions.map((exception, index) => (
              // Labels can repeat; the order is the job's.
              // oxlint-disable-next-line react/no-array-index-key
              <List.Item key={index}>
                <Text span inherit fw={600}>
                  {exception.label}
                </Text>{" "}
                {exceptionText(t, exception)}
              </List.Item>
            ))}
          </List>
        )
      }
    >
      {job.exceptions.length > 0 && (
        <CoachStatusAction
          label={t("CoachJob.LeftOut", { number: job.exceptions.length })}
          onClick={() => setOpen((value) => !value)}
        />
      )}
      {ended && job.exceptions.length > 0 && (
        <CoachStatusAction
          label={t("CoachJob.TryAgain")}
          onClick={act({ kind: "retryExceptions" })}
        />
      )}
      {job.status === "running" &&
        (activity === "failed" ? (
          <CoachStatusAction
            label={t("Coach.Status.Resume")}
            onClick={() => runAgain((count) => count + 1)}
          />
        ) : (
          <CoachStatusAction
            label={t("Coach.Status.Pause")}
            onClick={act({ kind: "pause", reason: "player" })}
          />
        ))}
      {job.status === "paused" && (
        <CoachStatusAction label={t("Coach.Status.Resume")} onClick={act({ kind: "resume" })} />
      )}
      {job.status !== "running" && job.changes > 0 && (
        <CoachStatusAction
          label={t("Coach.Notebook.Changes.Action.UndoAll")}
          loading={undoing}
          onClick={() => void run("undo", () => undoCoachJob(atoms, job.id))}
        />
      )}
      {ended ? (
        <CoachStatusAction
          label={t("RepertoireCheck.Dismiss")}
          onClick={act({ kind: "dismiss" })}
        />
      ) : (
        <CoachStatusAction label={t("Common.Stop")} onClick={act({ kind: "stop" })} />
      )}
    </CoachStatusLine>
  );
}
