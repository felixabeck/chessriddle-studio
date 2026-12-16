import type { AiRunningTurnIdentity } from "@/state/aiTurnController";

/** What the turn controller keeps on every running turn, for tests that set one themselves. */
export const RUNNING_TURN_IDENTITY: AiRunningTurnIdentity = {
    questionId: "running-question",
    answerId: "running-answer",
    asked: 1,
    earlier: [],
};
