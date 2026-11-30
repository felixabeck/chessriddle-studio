import { useAtomValue } from "jotai";
import { personalCoachOnAtom } from "@/state/coachAvailability";
import BoardCoachPanel from "./BoardCoachPanel";
import CoachPanel from "./CoachPanel";

/**
 * The board layout's Coach panel, in the strip and as its own area alike (step 4, K1): the one
 * Coach of the window while the personal coach is on for at least one existing connection, and
 * otherwise the board's own Coach with the tab's stored conversation, unchanged. A conversation
 * stored with the tab is neither shown nor changed while the personal coach is on.
 */
export default function BoardCoachPanelSwitch() {
  return useAtomValue(personalCoachOnAtom) ? <BoardCoachPanel /> : <CoachPanel />;
}
