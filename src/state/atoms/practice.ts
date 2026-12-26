/** Repertoire practice decks, per-tab practice state and practice preferences. */
import { atom } from "jotai";
import { atomFamily, atomWithStorage } from "jotai/utils";
import { z } from "zod";
import { createZodStorage, initializeBeforeUse } from "../utils";
import { createPracticeDeckAtom, sameDeckIdentity } from "../practiceStorage";
import type { PracticeDeckStatus, PracticeFileDeckKey } from "../practiceStorage";
import { emptyPracticeStats, type PracticeSessionStats } from "../practiceSessionStats";
import { documentPreferences, initializeRendererState } from "./rendererState";
import { tabAtomFamily } from "./tabFamilies";
import type { FileMetadata } from "@/components/files/file";
import type { RepertoireDocument } from "@/state/repertoireDocument";
import type { DeckIdentity } from "@/components/panels/practice/useDeckSync";
import type { RemovedPracticeCard } from "@/components/panels/practice/removedCards";
import type { TimedRunCandidate, TrainingTarget } from "@/components/panels/practice/runPlanner";
import type { MoveOrder } from "@/utils/opponentPreparation";

export type { PracticeData } from "../practiceStorage";

/**
 * Counts this session's training pause and resume writes (`set_training_paused`). Opponent
 * preparations depend on it, so a write recomputes them; a pause written elsewhere (another
 * device, a text editor) shows at their next read. A file's own views follow `recordFileWrite`.
 */
export const trainingPauseRevisionAtom = atom(0);

export const deckAtomFamily = atomFamily(
    (identity: PracticeFileDeckKey) =>
        initializeBeforeUse(createPracticeDeckAtom(identity), initializeRendererState),

    sameDeckIdentity,
);

/**
 * The rated cards that syncs removed this session, newest last, so an undone deletion brings them
 * back with their schedules (f-20261224-05). Bounded by `withRemovedCards`, never persisted.
 */
export const removedPracticeCardsAtom = atom<readonly RemovedPracticeCard[]>([]);

export type PracticePhase =
    | "idle" // Not practicing
    | "replaying" // Playing the line into the card position
    | "learning" // Showing an unseen move before its first quiz
    | "waiting" // Waiting for user to make a move
    | "retry" // First attempt was wrong, waiting for another attempt
    | "revealed" // Showing the answer, waiting for it to be played
    | "correct" // Correct presentation waiting for a grade, Continue or the short delay
    | "advancing"; // Presentation finished, including an unrated learn step

export type PracticeState = {
    phase: PracticePhase;
    currentFen?: string;
    answer?: string;
    timeTaken?: number;
    positionKey?: string;
};

export const practiceStateFamily = tabAtomFamily((_tab: string) =>
    atom<PracticeState>({ phase: "idle" }),
);

/** Runtime-only bridge between the practice controller and the board. */
export type PracticeMoveController = {
    canMove: boolean;
    hintSan?: string;
    submitMove: (san: string) => void;
};

export const practiceMoveControllerFamily = tabAtomFamily((_tab: string) =>
    atom<PracticeMoveController | null>(null),
);

export type { PracticeSessionStats } from "../practiceSessionStats";

export const practiceSessionStatsFamily = tabAtomFamily((_tab: string) =>
    atom<PracticeSessionStats>(emptyPracticeStats()),
);

/**
 * A completed session's figures with its stored practice session (f-20261212-03), so its
 * "Feedback from the Coach" sends that session and no later one. The session is null for a timed
 * run's segment: the run's summary carries the run's session. `deck` is the chapter it trained:
 * the tab shows the summary only there.
 */
export type CompletedPracticeSummary = PracticeSessionStats & {
    sessionId: string | null;
    deck: DeckIdentity;
};

/** Completed runs remain visible without keeping an inactive session alive. */
export const practiceCompletedSummaryFamily = tabAtomFamily((_tab: string) =>
    atom<CompletedPracticeSummary | null>(null),
);

/**
 * Whether the Coach starts its feedback on its own after a finite Practice session ends
 * (f-20261212-03, d-20261212-02). Off unless the player turns it on.
 */
export const practiceCoachFeedbackAlwaysAtom = atomWithStorage<boolean>(
    "practice-coach-feedback-always",
    false,
    createZodStorage(z.boolean(), localStorage),
);

export const PRACTICE_GRADINGS = ["auto", "manual"] as const;
export const practiceGradingAtom = atomWithStorage<(typeof PRACTICE_GRADINGS)[number]>(
    "practice-grading",
    "auto",
    createZodStorage(z.enum(PRACTICE_GRADINGS), localStorage),
);

export const PRACTICE_NEW_PER_SESSION = { min: 0, max: 100, default: 10 } as const;

/** Eager: a run started from a board reads it without a mounted reader. */
export const practiceNewPerSessionAtom = documentPreferences.atomWithStorage<number>(
    "practice-new-per-session",
    PRACTICE_NEW_PER_SESSION.default,
    createZodStorage(
        z.number().int().min(PRACTICE_NEW_PER_SESSION.min).max(PRACTICE_NEW_PER_SESSION.max),
        localStorage,
    ),
);

export const PRACTICE_TRAIN_MINUTES = [10, 15, 20, 30, 45, 60] as const;
export type PracticeTrainMinutes = (typeof PRACTICE_TRAIN_MINUTES)[number];
export const PRACTICE_TRAIN_MINUTES_DEFAULT: PracticeTrainMinutes = 30;

/** Eager: a run started from a board reads it without a mounted reader. */
export const practiceTrainMinutesAtom = documentPreferences.atomWithStorage<PracticeTrainMinutes>(
    "practice-train-minutes",
    PRACTICE_TRAIN_MINUTES_DEFAULT,
    createZodStorage(
        z.union([
            z.literal(10),
            z.literal(15),
            z.literal(20),
            z.literal(30),
            z.literal(45),
            z.literal(60),
        ]),
        localStorage,
    ),
);

export type TimedRunChapter = {
    file: string;
    game: TrainingTarget;
    metadata: FileMetadata;
};

export type TimedRunLaunch = {
    id: string;
    deadline: number;
    startedAt: number;
    /** The New Tab the run takes over; `null` when it was started from a board, which stays open. */
    newTabId: string | null;
    candidates: TimedRunCandidate[];
    chapters: TimedRunChapter[];
    /** An opponent preparation's positions his games reach only in another order. */
    transpositions?: TimedRunTranspositions;
};

/** The opponent's move order per board state, for the card to name. */
export type TimedRunTranspositions = {
    /** His short name. */
    opponent: string;
    orders: ReadonlyMap<string, MoveOrder>;
};

export const timedRunLaunchAtom = atom<TimedRunLaunch | null>(null);

export type TimedRunSegmentStatus = "opening" | "waiting" | "active";

export type TimedRunSegment = {
    id: string;
    file: string;
    game: TrainingTarget;
    positionKeys: string[];
    tabId: string | null;
    status: TimedRunSegmentStatus;
};

export type TimedRun = {
    id: string;
    deadline: number;
    startedAt: number;
    newTabId: string | null;
    candidates: TimedRunCandidate[];
    chapters: TimedRunChapter[];
    presentedCount: number;
    correct: number;
    incorrect: number;
    currentSegment: TimedRunSegment | null;
    previous: { tabId: string; openedByRun: boolean } | null;
    openedTabIds: readonly string[];
    lastSegmentTabId: string | null;
    phase: "running" | "finished" | "cancelled";
    transpositions?: TimedRunTranspositions;
};

export const timedRunAtom = atom<TimedRun | null>(null);

/** A repertoire file whose deck lacks reach weights, with the document they are counted on. */
export type TimedRunWeightFile = {
    file: string;
    document: Extract<RepertoireDocument, { status: "ready" }>;
};

/** The background count of the reach weights a started run orders by. */
export type TimedRunWeighing = {
    /** The run it was started for; only that run takes its order from it. */
    launchId: string;
    /** The files still to count or write; empty once all is written. */
    files: readonly TimedRunWeightFile[];
    /** Per file and board state, once counted. */
    weights: ReadonlyMap<string, ReadonlyMap<string, number>> | null;
};

/** The last started count. It outlives its run, so the decks have the weights next time. */
export const timedRunWeightsAtom = atom<TimedRunWeighing | null>(null);

/**
 * "Train" on a folder of the Folders view: the folder and the position its lines were listed at.
 * The Practice panel reads the folder's card positions from its own tree, colour and Start when
 * it starts, as it does for a part.
 */
export type PracticeFolderRequest = {
    documentId: number;
    /**
     * The position the Folders view listed the lines at, as move tokens from the root
     * (`focusTokens`): a path of indices would point elsewhere after an edit.
     */
    tokens: string[];
    /** The folder (`MAIN_FOLDER` for Main). */
    folder: string;
};

/** The Coach starts a file's practice as the Start button does (d-20261220-20). */
export type PracticeWholeRequest = { whole: true };

/**
 * "Train this part" from the Repertoire panel (the focus it set), "Train" on a folder (its card
 * positions) or the Coach's start of the whole file, for the Practice panel to start those due and
 * new cards once its deck is ready. One-shot, kept for the tab, never persisted.
 */
export const practiceStartRequestFamily = tabAtomFamily((_tab: string) =>
    atom<
        import("./boardPanels").NotationFocus | PracticeFolderRequest | PracticeWholeRequest | null
    >(null),
);

export type PracticeRunRequest = {
    runId: string;
    segmentId: string;
    positionKeys: string[];
    deadline: number;
    /** The only replies a preparation asks, per position; absent: every reply counts. */
    answers?: ReadonlyMap<string, readonly string[]>;
};

export const practiceRunRequestFamily = tabAtomFamily((_tab: string) =>
    atom<PracticeRunRequest | null>(null),
);

export type PracticeSessionEndReason =
    | "queue-exhausted"
    | "deadline"
    | "stop"
    | "tab-left"
    | "unwritable"
    | "identity-change";

export type PracticeSessionEndReport = {
    runId: string;
    segmentId: string;
    reason: PracticeSessionEndReason;
    correct: number;
    incorrect: number;
};

export const practiceSessionEndAtom = atom<PracticeSessionEndReport | null>(null);

/**
 * The answers so far of the running segment, written at each answer. A run that ends before the
 * segment's end report (the player left) counts these; the run clears them once it counted a report.
 */
export type PracticeSegmentProgress = Pick<
    PracticeSessionEndReport,
    "runId" | "segmentId" | "correct" | "incorrect"
>;

export const practiceSegmentProgressAtom = atom<PracticeSegmentProgress | null>(null);

export type PracticeSegmentGate = {
    synced: boolean;
    status: PracticeDeckStatus;
};

export const practiceSegmentGateFamily = tabAtomFamily((_tab: string) =>
    atom<PracticeSegmentGate | null>(null),
);

export type TimedRunSummary = {
    positions: number;
    correct: number;
    incorrect: number;
    elapsedMs: number;
    /** The run's stored practice session: the run's id (f-20261212-03). */
    sessionId: string;
};

export const practiceRunSummaryFamily = tabAtomFamily((_tab: string) =>
    atom<TimedRunSummary | null>(null),
);
