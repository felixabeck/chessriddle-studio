import { useAtomValue, useStore } from "jotai";
import { useEffect } from "react";
import { normalizeError, warnSafely } from "@/platform/errors";
import { tauriSubscriptions } from "@/platform/tauri";
import {
  type CoachJobActivity,
  coachJobActivityAtom,
  coachJobAtom,
  coachJobResumeAtom,
  coachJobUndoAtom,
  refreshCoachJob,
} from "@/state/coachJobs";
import { coachNotebookRevisionAtom } from "./coachPageState";

type RunJob = (typeof import("@/utils/coach/jobSteps"))["runCoachJobHere"];
type LoadRunner = () => Promise<{ runCoachJobHere: RunJob }>;
const loadProductionRunner: LoadRunner = () => import("@/utils/coach/jobSteps");

/**
 * Reads the Coach's job when Studio starts and whenever it changes, and runs it while it is
 * `running`. Mounted once in the root layout: a pause, a stop and closing the window end the run,
 * and the job goes on with the next start of Studio.
 */
export function CoachJobHost({ loadRunner = loadProductionRunner }: { loadRunner?: LoadRunner }) {
  const atoms = useStore();
  const job = useAtomValue(coachJobAtom);
  const resumed = useAtomValue(coachJobResumeAtom);
  const runningId = job?.status === "running" ? job.id : null;

  useEffect(() => {
    let mounted = true;
    let unlisten: (() => void) | undefined;
    const read = () => void refreshCoachJob(atoms);
    void tauriSubscriptions
      .coachJobChanged(read)
      .then((stop) => {
        if (!mounted) {
          stop();
          return;
        }
        unlisten = stop;
        // Read once nothing can be missed any more.
        read();
      })
      .catch((cause: unknown) => {
        warnSafely(`Coach job: its changes cannot be followed: ${normalizeError(cause).message}`);
        if (mounted) read();
      });
    return () => {
      mounted = false;
      unlisten?.();
    };
  }, [atoms]);

  useEffect(() => {
    if (runningId === null) return;
    // What an earlier undo left is no longer what the job comes to.
    atoms.set(coachJobUndoAtom, null);
    const controller = new AbortController();
    const { signal } = controller;
    const show = (activity: CoachJobActivity) => {
      if (!signal.aborted) atoms.set(coachJobActivityAtom, { job: runningId, activity });
    };
    void loadRunner()
      .then(({ runCoachJobHere }) =>
        signal.aborted ? undefined : runCoachJobHere(atoms, runningId, show, signal),
      )
      .catch((cause: unknown) => {
        if (signal.aborted) return;
        warnSafely(`Coach job: the run ended: ${normalizeError(cause).message}`);
        show("failed");
      });
    return () => {
      controller.abort();
      atoms.set(coachJobActivityAtom, null);
      // The Coach page reads the notebook again once a run is over.
      atoms.set(coachNotebookRevisionAtom, (revision) => revision + 1);
    };
  }, [atoms, loadRunner, resumed, runningId]);

  return null;
}
