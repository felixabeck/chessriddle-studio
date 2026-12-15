import type { createStore } from "jotai";
import { coachExplainRequestFamily, practiceCoachFeedbackAlwaysAtom } from "@/state/atoms";
import { assistantAvailableAtom } from "@/state/coachAvailability";
import { selectStripTab } from "@/state/stripTab";
import {
    type PracticeSessionRecorder,
    practiceSessionRecorder,
} from "@/utils/coach/practiceSessionRecorder";

type Atoms = ReturnType<typeof createStore>;

/** What the board shows when the request is placed; a practice feedback request does not check it. */
export type BoardAt = { documentId: number; fen: string };

let nextRequest = 0;

/**
 * The stored "always" setting. A stored atom reads its storage when it is first mounted, and at a
 * session's end the checkbox may never have been shown in this run, so it is mounted for the read.
 */
function alwaysAsk(atoms: Atoms): boolean {
    const unmount = atoms.sub(practiceCoachFeedbackAlwaysAtom, () => {});
    try {
        return atoms.get(practiceCoachFeedbackAlwaysAtom);
    } finally {
        unmount();
    }
}

/**
 * "Feedback from the Coach" for a stored practice session on an analysis board (f-20261212-03):
 * the board's Coach dock is hidden there, so the request goes through the board's request path,
 * as the debrief does, and the board's Coach is shown.
 */
export function requestBoardPracticeFeedback(
    atoms: Atoms,
    tabId: string,
    session: string,
    board: BoardAt,
): void {
    nextRequest += 1;
    atoms.set(coachExplainRequestFamily(tabId), {
        id: `practice-feedback-${nextRequest}`,
        kind: "practiceFeedback",
        practiceSession: session,
        documentId: board.documentId,
        fen: board.fen,
        clickedAt: Date.now(),
        // The consumer writes the first message in the interface language.
        question: "",
    });
    selectStripTab(atoms, tabId, "coach");
}

/**
 * The "always" setting after a finite Practice session ended: starts the feedback once every write
 * of the session has settled, with at least one attempt stored and no write failed (a session cut
 * at its bound still counts). Answers whether it started.
 */
export async function autoBoardPracticeFeedback(
    atoms: Atoms,
    tabId: string,
    session: string,
    board: () => BoardAt | null,
    recorder: PracticeSessionRecorder = practiceSessionRecorder,
): Promise<boolean> {
    if (!alwaysAsk(atoms) || !atoms.get(assistantAvailableAtom)) return false;
    const outcome = await recorder.settled(session);
    const at = board();
    if (!outcome || outcome.stored === 0 || outcome.failed || at === null) return false;
    requestBoardPracticeFeedback(atoms, tabId, session, at);
    return true;
}

/**
 * Before a feedback start sends: waits for the session's writes. A session of which nothing was
 * stored cannot be read by the Coach; a session this window no longer knows is left to the native
 * check, which refuses the turn before the provider is asked when it is not stored.
 */
export async function preparePracticeFeedback(
    session: string,
    recorder: PracticeSessionRecorder = practiceSessionRecorder,
): Promise<"ready" | "failed"> {
    const outcome = await recorder.settled(session);
    return outcome !== null && outcome.stored === 0 ? "failed" : "ready";
}
