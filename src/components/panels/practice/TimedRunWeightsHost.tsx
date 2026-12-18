import { useAtomValue } from "jotai";
import { lazy, Suspense } from "react";
import { timedRunWeightsAtom } from "@/state/atoms";

const TimedRunWeights = lazy(() => import("./TimedRunWeights"));

/**
 * Mounted once in the root layout, so the count goes on when the run ends early or the boards page
 * is left; its chunk loads with the first run that lacks weights.
 */
export default function TimedRunWeightsHost() {
  const weighing = useAtomValue(timedRunWeightsAtom);
  if (!weighing || weighing.files.length === 0) return null;
  return (
    <Suspense fallback={null}>
      <TimedRunWeights weighing={weighing} />
    </Suspense>
  );
}
