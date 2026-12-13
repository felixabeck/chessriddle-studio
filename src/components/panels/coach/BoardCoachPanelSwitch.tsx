import { useAtomValue, useStore } from "jotai";
import { useEffect } from "react";
import { coachExplainRequestFamily, isOneCoachRequest } from "@/state/atoms";
import { personalCoachOnAtom } from "@/state/coachAvailability";
import { useTabAtom } from "@/state/tabScope";
import BoardCoachPanel from "./BoardCoachPanel";
import CoachPanel from "./CoachPanel";

/**
 * The board layout's Coach panel, in the strip and as its own area alike (step 4, K1): the one
 * Coach of the window while the personal coach is on for at least one existing connection, and
 * otherwise the board's own Coach with the tab's stored conversation, unchanged. A conversation
 * stored with the tab is neither shown nor changed while the personal coach is on.
 *
 * A debrief request (K3) and a practice feedback request (f-20261212-03) belong to the one Coach:
 * when the personal coach was turned off while one still waited, it is dropped before the board's
 * own Coach is shown, so that panel never takes it as an Explain.
 */
export default function BoardCoachPanelSwitch() {
  const personalCoachOn = useAtomValue(personalCoachOnAtom);
  const requestAtom = useTabAtom(coachExplainRequestFamily);
  const request = useAtomValue(requestAtom);
  const atoms = useStore();
  const strayOneCoachRequest =
    !personalCoachOn && request && isOneCoachRequest(request) ? request : null;
  useEffect(() => {
    if (strayOneCoachRequest && atoms.get(requestAtom)?.id === strayOneCoachRequest.id) {
      atoms.set(requestAtom, null);
    }
  }, [atoms, requestAtom, strayOneCoachRequest]);
  if (personalCoachOn) return <BoardCoachPanel />;
  if (strayOneCoachRequest) return null;
  return <CoachPanel />;
}
