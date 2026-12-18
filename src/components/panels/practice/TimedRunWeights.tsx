import { useStore } from "jotai";
import { useEffect, useMemo } from "react";
import { isAbortError } from "@/state/subscribeUntil";
import { warnSafely } from "@/platform/errors";
import type { TimedRunWeighing } from "@/state/atoms";
import { retryStatistics } from "@/state/referenceStatistics";
import { completeTimedRunWeights, updateWeighing, weightStatisticsFens } from "./weighTimedRun";
import { useStatisticsOf } from "./usePracticeStatistics";

/**
 * Counts in the background how often a timed run's positions are reached, for the files whose deck
 * lacks weights. The positions are one demand of the shared statistics store, so the Practice
 * panel the run opens waits for the same scan instead of starting a second one.
 */
export default function TimedRunWeights({ weighing }: { weighing: TimedRunWeighing }) {
  const store = useStore();
  const { launchId, files } = weighing;

  // Train asks again for what an earlier count could not read. Before the demand below is declared.
  useEffect(() => retryStatistics(), [launchId]);

  const fens = useMemo(() => weightStatisticsFens(files), [files]);
  const { statistics, failed, absent } = useStatisticsOf(fens, `timed-run:${launchId}`);

  // A failure has been reported, or the reference is gone: the run goes on in its order and the
  // next Train asks again.
  const ended = failed || absent;
  useEffect(() => {
    if (ended) updateWeighing(store, launchId, null);
  }, [ended, launchId, store]);

  useEffect(() => {
    if (!statistics) return;
    const controller = new AbortController();
    completeTimedRunWeights(store, launchId, files, statistics, controller.signal).catch(
      (error: unknown) => {
        if (isAbortError(error) || controller.signal.aborted) return;
        warnSafely(
          `Timed run ${launchId} weights failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        updateWeighing(store, launchId, null);
      },
    );
    return () => controller.abort();
  }, [files, launchId, statistics, store]);

  return null;
}
