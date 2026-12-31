import type {
    AccountError,
    PracticeAnnounced,
    PracticeAttemptInput,
    PracticeAttemptNote,
    RunExercise,
    TrainingMode,
    TrainingPuzzle,
    TrainingPuzzleType,
    TrainingSettings,
    TrainingSource,
    TrainingSubmission,
    TrainingVerdict,
} from "@/bindings";
import { ChessRiddleCommandError, requiresChessRiddleConnection } from "@/platform/chessriddle";
import { warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import i18n from "@/i18n";
import { registerTabDisposer } from "./atoms/tabFamilies";
import { trainingSettings } from "./chessRiddleTrainingSettings";
import { trainingRating, trainingSummary } from "./chessRiddleTrainingSummary";
import { createTreeStore, nextContinuation, type TreeStore } from "./store/tree";
import { defaultTree } from "@/utils/treeReducer";
import { produce } from "immer";
import { parseUci } from "chessops";
import { lastMoveSquares, type MoveSquares } from "@/utils/chessops";
import type { SolutionMarks } from "@/utils/solutionMarks";
import {
    MAX_RECORDED_MOVES,
    MAX_RECORDED_SHOWN_PLIES,
    isAnotherDaysTraining,
    practiceSessionRecorder,
    type PracticeSessionRecorder,
} from "@/utils/coach/practiceSessionRecorder";
import type { TreeNode } from "@/utils/treeReducer";
import { playMoveSound } from "@/utils/moveSound";
import { snapEvaluation } from "@/utils/trainingEvaluation";
import { walkUciLine } from "@/utils/uciLine";
import {
    MAX_TRAINING_SUBMISSION_PLIES,
    MAX_TRAINING_DURATION_MS,
    MAX_TRAINING_EXCLUSIONS,
    canSubmitTraining,
    isOneDecision,
    openingVerdictTree,
    trainingDecision,
    trainingEntranceSquares,
    trainingLine,
    trainingMoveNotice,
    trainingSubmissionTree,
    trainingVerdictTree,
    verdictWrongMovePath,
} from "@/utils/chessRiddleTraining";
import {
    type TrainingGameStep,
    announcedFrom,
    announcedMoves,
    emptyBoardFen,
    openingLimit,
    trainingGameSteps,
    visualizationType,
} from "@/utils/trainingVisualization";

type TrainingApi = Pick<
    typeof tauri,
    | "chessriddleTrainingAvailable"
    | "chessriddleTrainingNext"
    | "chessriddleMistakeCount"
    | "chessriddleTrainingSubmit"
    | "chessriddleTrainingHint"
    | "chessriddleTrainingSolvingAid"
    | "chessriddleTrainingClassify"
    | "chessriddleOpenPage"
>;
type Operation = "availability" | "next" | "submit";

/**
 * The account's settings with the filters of a training session's exercise laid over them. The
 * exercise decides its difficulty and motif alone; what else it leaves open stays the account's.
 */
export function exerciseSettings(
    values: TrainingSettings,
    exercise: RunExercise | null,
): TrainingSettings {
    if (!exercise) return values;
    return {
        ...values,
        difficulty: exercise.difficulty,
        motif: exercise.motif,
        positionalPercentage: exercise.positionalPercentage ?? values.positionalPercentage,
        preMoves: exercise.preMoves ?? values.preMoves,
        pieces: exercise.pieces ?? values.pieces,
        openingMoves: exercise.openingMoves ?? values.openingMoves,
    };
}

/** The mode a fetch uses: mistakes always ask in tactic mode, whatever mode the tab remembers. */
export function trainingFetchMode(source: TrainingSource, mode: TrainingMode): TrainingMode {
    return source === "tactics" ? mode : "tactic";
}

/**
 * What the board keeps showing while the moves are entered beside it, or null where it follows
 * them; nothing moves on a still board, so the entered moves make no sound either. With the
 * website's Show moves off that is the puzzle position, and before the entrance move the start
 * position. Pre-moves keeps the position before the
 * announced moves, Pieceless an empty board until the pieces are shown, and an opening blunder the
 * initial position or, with its opening shown, the browsed one. An evaluation puzzle takes no moves,
 * so its board is the position itself.
 */
export function trainingStillBoard(
    state: TrainingSession,
    settings: Pick<
        TrainingSettings,
        "showMoves" | "showEntranceMove" | "preMoves" | "showOpeningMoves"
    >,
): { fen: string; lastMove?: MoveSquares } | null {
    const { puzzle, phase, game, opening } = state;
    if (!puzzle || puzzle.kind === "evaluation") return null;
    const type = visualizationType(puzzle.kind);
    if (!type) {
        if ((phase !== "solving" && phase !== "submitting") || settings.showMoves) return null;
        if (state.atStart) return { fen: puzzle.preEntranceFen };
        return {
            fen: puzzle.decisionFen,
            lastMove: trainingHidesEntrance(puzzle, phase, settings.showEntranceMove)
                ? undefined
                : trainingEntranceSquares(puzzle),
        };
    }
    if (phase === "verdict") return null;
    const step = (ply: number) => {
        const reached = game![ply];
        return { fen: reached.fen, lastMove: lastMoveSquares(reached) };
    };
    switch (type) {
        case "preMoves":
            return step(announcedFrom(game!, settings.preMoves));
        case "pieceless":
            if (!state.piecesShown) return { fen: emptyBoardFen(puzzle.decisionFen) };
            return settings.showMoves ? null : { fen: puzzle.decisionFen };
        case "openingBlunder":
            if (settings.showMoves) return null;
            return step(settings.showOpeningMoves ? opening!.selected : 0);
    }
}

/** A tree for the solver's line from `fen`, seen from the solver's side. */
function solvingTree(fen: string, side: TrainingPuzzle["sideToMove"]) {
    const tree = defaultTree(fen);
    tree.headers.orientation = side;
    return tree;
}

/** What a submission answers: its moves and, for an opening blunder, where they start. */
function submissionKey(tree: TrainingSubmission["tree"], selectedPly: number | null): string {
    return JSON.stringify([tree, selectedPly]);
}

/**
 * Whether the solver sees no entrance move: the account setting "Show Opponent's Last Move" is off
 * and the attempt is not final, or the puzzle has none. A line that was only too short is not final.
 */
export function trainingHidesEntrance(
    puzzle: TrainingPuzzle | null,
    phase: TrainingSession["phase"],
    showEntranceMove: boolean,
): boolean {
    return puzzle?.entranceMove === null || (!showEntranceMove && phase !== "verdict");
}

/** Away from the start position; an entrance move still due is then no longer played. */
const LEFT_START = { atStart: false, entrancePending: false } as const;

/** The server's answer to a mixed puzzle's type guess; its first guess wins. */
export type TrainingClassificationResult = {
    classifiedAs: TrainingPuzzleType;
    resolvedType: TrainingPuzzleType;
    correct: boolean;
};
export type TrainingSession = {
    source: TrainingSource;
    /** The website's mode of the ChessRiddle source; mistakes ignore it. */
    mode: TrainingMode;
    /** The exercise of a training session this puzzle is asked for; null in the Puzzles tab. */
    exercise: RunExercise | null;
    available: boolean | null;
    mistakeCount: number | null;
    mistakeCountError: AccountError | null;
    upgradeError: AccountError | null;
    puzzle: TrainingPuzzle | null;
    treeStore: TreeStore | null;
    /** The positions of the puzzle's game, index 0 the initial one; null where it has no game. */
    game: TrainingGameStep[] | null;
    /**
     * Solving an opening blunder: the half-move shown, the one the line starts after (the tree is
     * rooted there), and the last one that can be chosen. Both are 0 at Start. Once a line is
     * entered, only its own half-move is answered, and only another line can replace it.
     */
    opening: { selected: number; origin: number; limit: number } | null;
    /** A move entered after another half-move than the line's, until the user confirms it. */
    replacement: string | null;
    /** The estimate of an evaluation puzzle in pawns from White's side; the scale starts at 0. */
    evaluationGuess: number;
    /** The pieces of a pieceless puzzle are on the board now. */
    piecesShown: boolean;
    /** What the puzzle hides was shown on the board at some time while solving it. */
    revealed: boolean;
    /**
     * This attempt cannot be rated any more: the account's Show moves was on, what
     * the puzzle hides was shown, or a hint was given. Never set while the website has fixed the
     * puzzle as rated (`ratedPin`).
     */
    unratedOnly: boolean;
    /**
     * Whether the website rates this puzzle, once it has fixed that: with the first submission, also
     * a line that was only too short. From then on `rated` is this value. Help makes such a puzzle
     * unrated only once the server knows of it: it gave the hint itself, or it has confirmed
     * Studio's report (`SolvingAid`). Null until it is fixed.
     */
    ratedPin: boolean | null;
    inputNotice:
        | "oneSolverMove"
        | "inputLimit"
        | "oneDecision"
        | "classifyFirst"
        | "selectOpeningMove"
        | null;
    rejectedTree: string | null;
    phase: "idle" | "loading" | "solving" | "submitting" | "verdict" | "error" | "empty";
    elapsedStart: number | null;
    verdict: TrainingVerdict | null;
    /** Solution marks of the verdict's notation, keyed by tree path; null before a verdict. */
    solutionMarks: SolutionMarks | null;
    error: AccountError | null;
    failedOperation: Operation | null;
    frozenSubmission: TrainingSubmission | null;
    timedOutMistakeIds: number[];
    motif: string | null;
    /** The difficulty offset the puzzle was asked for with; null for mistakes, which have none. */
    difficulty: number | null;
    /** The board shows the position before the opponent's entrance move; the tree is at its root. */
    atStart: boolean;
    /**
     * The puzzle has just loaded at the start position and its entrance move is still to be played
     * (`playEntrance`). Never set without `atStart`.
     */
    entrancePending: boolean;
    /** The server's hint for the position `fen`; `square` is null when it had none. */
    hint: { fen: string; square: string | null } | null;
    hintPending: boolean;
    hintError: AccountError | null;
    /** A hint was shown for this puzzle, so the server rates the attempt as unrated. */
    hintUsed: boolean;
    /** The Rated/Unrated choice for this puzzle; always false for mistake retries. */
    rated: boolean;
    /** The engine card started the tab's engines once; later the card's own toggle decides. */
    engineAutoStarted: boolean;
    /** The committed type guess of a mixed puzzle; null before it and for other puzzles. */
    classification: TrainingClassificationResult | null;
    classifyPending: boolean;
    classifyError: AccountError | null;
    /**
     * The tab's open run of attempts kept for the Coach (f-20261212-03), with how many attempts it
     * holds; null before the first one and after the run ended.
     */
    coachSession: { id: string; attempts: number } | null;
    /**
     * The stored attempt behind the shown verdict: what the player may write a note about. Null
     * until it is stored, and for good when it could not be.
     */
    coachAttempt: CoachAttempt | null;
    /** The shown verdict's attempt is still being stored; `coachAttempt` follows if that works. */
    coachAttemptPending: boolean;
};

/** One stored attempt of a session and the player's note about it. */
export type CoachAttempt = {
    session: string;
    number: number;
    solved: boolean;
    note: PracticeAttemptNote | null;
};

/** The SAN line of UCI `tokens` from `fen`, at most `limit` plies; empty when a token does not convert. */
function sanLine(fen: string, tokens: readonly string[], limit: number): string[] {
    try {
        // The first step is the start position itself, reached by no move.
        return walkUciLine(fen, tokens.slice(0, limit))
            .slice(1)
            .map((step) => step.san);
    } catch {
        return [];
    }
}

/** The SAN of UCI `token` played after `path` of `root`, the path resolved as the verdict tree does. */
function sanAt(root: TreeNode, path: readonly number[], token: string | null): string | null {
    if (!token) return null;
    let node: TreeNode | undefined = root;
    for (const index of path) node = node?.children[index];
    if (!node) return null;
    return sanLine(node.fen, [token], 1)[0] ?? null;
}

/** The path along the first child at every move: the line the solver entered first. */
function mainlinePath(root: TreeNode): number[] {
    const path: number[] = [];
    for (let node = root; node.children.length > 0; node = node.children[0]) path.push(0);
    return path;
}

/** What belongs into one record for the Coach: a source and mode, or a whole training session. */
type CoachRun = { key: string; subject: string };
/** `lastAt` is when its last attempt was finished, `null` before the first. */
type CoachRecord = CoachRun & { id: string; attempts: number; lastAt: number | null };
/** A training session's record has an id of its own, so that it can go on after a pause. */
type SessionRun = CoachRun & { id: string };

/**
 * One ChessRiddle Training attempt as the Coach keeps it, read only from what was submitted and the
 * verdict: the tab's tree changes after the verdict and is never read here.
 */
function trainingAttempt(
    submitted: CoachCopy,
    verdict: TrainingVerdict,
    at: number,
): PracticeAttemptInput {
    const { request, line, root } = submitted;
    // The wrong move is converted on the position it was played in, as the verdict tree finds it.
    const parent = verdict.incorrectMovePath
        ? verdictWrongMovePath(verdict.incorrectMovePath).slice(0, -1)
        : null;
    return {
        exercise: `${request.source}#${request.puzzleId}`,
        fen: request.decisionFen,
        result: verdict.tooShort ? "tooShort" : verdict.isCorrect ? "right" : "wrong",
        expected: null,
        moves: sanLine(request.decisionFen, line, MAX_RECORDED_MOVES),
        retries: 0,
        hint: submitted.hintUsed,
        solutionShown: request.solutionShown,
        responseMs: request.elapsedMs,
        at,
        puzzle: {
            kind: request.kind,
            classifiedAs: request.classifiedAs,
            difficulty: submitted.difficulty,
            // A settled rated verdict carries the rating after the attempt.
            playerRatingBefore:
                verdict.rated && !verdict.ratingPending && verdict.playerRating !== null
                    ? verdict.playerRating - verdict.ratingChange
                    : submitted.playerRating,
            tree: request.tree,
            preMoves: submitted.announced?.moves.length ?? null,
            announced: submitted.announced,
            revealed: submitted.revealed,
            opening:
                submitted.game && request.opening
                    ? { game: submitted.game, selectedPly: request.opening.selectedPly }
                    : null,
            verdict: {
                ...verdict,
                correctVariation: verdict.correctVariation.slice(0, MAX_RECORDED_SHOWN_PLIES),
                // Long prose the record has no use for; the store refuses it.
                explanation: null,
            },
        },
        // A submission that was only too short has no verdict yet.
        verdict: verdict.tooShort
            ? null
            : {
                  correct: verdict.isCorrect,
                  // The server's change may carry a fraction; the store keeps whole points, as shown.
                  ratingChange: verdict.rated ? Math.round(verdict.ratingChange) : null,
                  shownLine: sanLine(
                      request.opening?.solutionFen ?? request.decisionFen,
                      verdict.correctVariation,
                      MAX_RECORDED_SHOWN_PLIES,
                  ),
                  incorrectMove:
                      parent !== null ? sanAt(root, parent, verdict.incorrectMove) : null,
                  correctMove: parent !== null ? sanAt(root, parent, verdict.correctMove) : null,
              },
    };
}

/**
 * What a submission was made from, frozen with it: its line, tree and hint, the difficulty the
 * puzzle was asked for with, and the player's rating as Studio knew it.
 */
type CoachCopy = {
    request: TrainingSubmission;
    line: string[];
    root: TreeNode;
    hintUsed: boolean;
    difficulty: number | null;
    playerRating: number | null;
    /** The half-moves a pre-moves puzzle announced, from the position the board showed. */
    announced: PracticeAnnounced | null;
    revealed: boolean;
    game: TrainingPuzzle["game"];
};

/** What the Coach's record says was practised in a run. */
function trainingSubject(source: TrainingSource, mode: TrainingMode): string {
    return source === "tactics"
        ? `ChessRiddle Training, tactics, ${mode} mode`
        : "ChessRiddle Training, mistakes";
}

function trainingRun(source: TrainingSource, mode: TrainingMode): CoachRun {
    return { key: `${source} ${mode}`, subject: trainingSubject(source, mode) };
}

/**
 * Help Studio itself showed on the entry's puzzle: its pieces, its moves, or an opening blunder's
 * hint. The website learns of it from the submitted choice while that is open, and from one report
 * once it has fixed the puzzle as rated.
 */
type SolvingAid = {
    /** The report was sent in the background already; a submission still repeats a failed one. */
    announced: boolean;
    /** This website takes no report from Studio, so the puzzle stays rated there. */
    refused: boolean;
    /** The report in flight, shared by the background and the submission. */
    request: Promise<void> | null;
};

type Entry = {
    state: TrainingSession;
    solvingAid: SolvingAid | null;
    request: symbol | null;
    availabilityRequest: symbol | null;
    availabilityPromise: Promise<boolean | null> | null;
    countRequest: symbol | null;
    upgradeRequest: symbol | null;
    hintRequest: symbol | null;
    classifyRequest: symbol | null;
    listeners: Set<() => void>;
    unsubscribeTree?: () => void;
    /** The website's id of the account the latest submission was made for; null when not known. */
    submittedBy: string | null;
    /**
     * The Coach's copy of the latest submission; `frozenSubmission` in the state is the server
     * request a retry sends again.
     */
    coachCopy: CoachCopy | null;
    /** The submission in flight; it settles whatever its outcome and never rejects. */
    inflight: Promise<void> | null;
    /**
     * The tab's open Coach record: taken by a submission when it starts, so a verdict that comes
     * back after the run ended still lands in the run it belongs to.
     */
    record: CoachRecord | null;
    /** The training session whose exercises this tab solves; null in the Puzzles tab. */
    run: SessionRun | null;
    /**
     * When the website first answered that it still analyses the shown submission; null while
     * nothing is waited for. The submission is sent again until its verdict is there.
     */
    waitingSince: number | null;
    /** The next resend of that submission; every other request of the tab replaces it. */
    waitTimer: ReturnType<typeof setTimeout> | null;
    /** The submission in flight may be waited for: Training was not left since it was sent. */
    mayWait: boolean;
};
/**
 * How often the website asks for a line it still analyses to be sent again, and how long it may
 * take: its own `EVALUATION_PENDING_RETRY_AFTER_SECONDS` and `EVALUATION_PENDING_MAX_WAIT_SECONDS`.
 */
export const EVALUATION_RETRY_MS = 15_000;
export const EVALUATION_MAX_WAIT_MS = 2_540_000;

const retryable = new Set<AccountError>([
    "network",
    "server",
    "busy",
    "rateLimited",
    "submissionInProgress",
    "engineBusy",
    "engineUnavailable",
    // An upgrade or the next day lifts the limit, and an unlocked keyring answers again.
    "dailyLimit",
    "storage",
]);

/** The website gave no verdict on the submitted line and does not reserve the puzzle any more. */
const withoutVerdict = new Set<AccountError>([
    "engineTimeout",
    "evaluationPending",
    "evaluationUnverifiable",
]);

const freshAnswer = {
    game: null,
    opening: null,
    replacement: null,
    piecesShown: false,
    revealed: false,
    unratedOnly: false,
    ratedPin: null,
    evaluationGuess: 0,
} satisfies Partial<TrainingSession>;

/**
 * The website's fixed choice, null while it is open. It wins over whatever Studio showed before,
 * until the website has recorded that help too.
 * A mistake retry is never rated.
 */
const fixedChoice = (
    ratedPin: boolean | null,
    source: TrainingSource,
): Partial<TrainingSession> => {
    if (ratedPin === null) return {};
    const rated = ratedPin && source === "tactics";
    return { ratedPin: rated, rated, ...(rated && { unratedOnly: false }) };
};

/** Memory is owned by tabs, independently of their mounted views. No puzzle reaches storage. */
export function createChessRiddleTrainingSessions(
    api: TrainingApi,
    now: () => number = () => performance.now(),
    uuid: () => string = () => crypto.randomUUID(),
    settings = trainingSettings,
    summary = trainingSummary,
    recorder: Pick<PracticeSessionRecorder, "append" | "end"> = practiceSessionRecorder,
    wallClock: () => number = () => Date.now(),
    // Without loaded translations i18next names no language; the interface is English then.
    language: () => string = () => i18n.resolvedLanguage || i18n.language || "en-US",
) {
    const entries = new Map<string, Entry>();
    const get = (tabId: string) => entries.get(tabId)?.state;
    const ensure = (tabId: string, source: TrainingSource = "tactics") => {
        if (!entries.has(tabId))
            entries.set(tabId, {
                state: {
                    source,
                    available: null,
                    mistakeCount: null,
                    mistakeCountError: null,
                    upgradeError: null,
                    puzzle: null,
                    treeStore: null,
                    ...freshAnswer,
                    inputNotice: null,
                    rejectedTree: null,
                    phase: "idle",
                    elapsedStart: null,
                    verdict: null,
                    solutionMarks: null,
                    error: null,
                    failedOperation: null,
                    frozenSubmission: null,
                    timedOutMistakeIds: [],
                    motif: null,
                    difficulty: null,
                    ...LEFT_START,
                    hint: null,
                    hintPending: false,
                    hintError: null,
                    hintUsed: false,
                    rated: false,
                    engineAutoStarted: false,
                    mode: "tactic",
                    exercise: null,
                    classification: null,
                    classifyPending: false,
                    classifyError: null,
                    coachSession: null,
                    coachAttempt: null,
                    coachAttemptPending: false,
                },
                solvingAid: null,
                request: null,
                availabilityRequest: null,
                availabilityPromise: null,
                countRequest: null,
                upgradeRequest: null,
                hintRequest: null,
                classifyRequest: null,
                listeners: new Set(),
                submittedBy: null,
                coachCopy: null,
                inflight: null,
                record: null,
                run: null,
                waitingSince: null,
                waitTimer: null,
                mayWait: false,
            });
        return entries.get(tabId)!;
    };
    const publish = (entry: Entry, patch: Partial<TrainingSession>) => {
        entry.state = { ...entry.state, ...patch };
        for (const listener of entry.listeners) listener();
    };
    const valuesOf = (entry: Entry) =>
        exerciseSettings(settings.get().values, entry.state.exercise);
    const inputRules = (state: TrainingSession) => {
        // A one-decision puzzle takes exactly one move, whatever the move counter shows.
        if (isOneDecision(state.puzzle?.kind)) return { cap: 1, threshold: 1 };
        const showLength = settings.effective().showMoveCounter && state.rejectedTree === null;
        const length = state.puzzle?.solutionPlyCount ?? 0;
        return {
            cap: showLength
                ? Math.min(length, MAX_TRAINING_SUBMISSION_PLIES)
                : MAX_TRAINING_SUBMISSION_PLIES,
            threshold: showLength ? length : 1,
        };
    };
    const disposeTree = (entry: Entry) => {
        entry.unsubscribeTree?.();
        entry.unsubscribeTree = undefined;
    };
    /**
     * Closes the tab's open Coach record at once (the next submission opens another); its end is
     * written once the submission in flight has settled and queued its attempt, if one came back.
     */
    const endRecord = (entry: Entry) => {
        const record = entry.record;
        if (!record) return;
        entry.record = null;
        if (entry.state.coachSession) publish(entry, { coachSession: null });
        void (entry.inflight ?? Promise.resolve()).then(() => recorder.end(record.id));
    };
    /**
     * Keeps one attempt in `record`; the tab shows it while the record is still its open one.
     * Answers whether the attempt is being stored for `coachAttempt`, which ends the pending state.
     */
    const recordAttempt = (
        tabId: string,
        entry: Entry,
        record: CoachRecord,
        submitted: CoachCopy,
        verdict: TrainingVerdict,
    ): boolean => {
        let storing = false;
        try {
            const at = wallClock();
            record.lastAt = at;
            const stored = recorder.append(
                {
                    id: record.id,
                    surface: "chessriddle",
                    subject: record.subject,
                },
                trainingAttempt(submitted, verdict, at),
            );
            if (!verdict.tooShort) {
                storing = true;
                void stored.then((number) => {
                    // Only while this very verdict is shown: a later puzzle takes no late answer.
                    if (entries.get(tabId) === entry && entry.state.verdict === verdict)
                        publish(entry, {
                            coachAttemptPending: false,
                            coachAttempt:
                                number === null
                                    ? null
                                    : {
                                          session: record.id,
                                          number,
                                          solved: verdict.isCorrect,
                                          note: null,
                                      },
                        });
                });
            }
            record.attempts += 1;
            if (entry.record === record)
                publish(entry, { coachSession: { id: record.id, attempts: record.attempts } });
        } catch (cause) {
            // Nothing here is expected to throw: a move that does not convert leaves its field
            // empty, and the recorder only queues. The guard keeps a surprise from turning the
            // server's stored verdict into a submit failure; only the Coach's copy is lost.
            warnSafely(
                `ChessRiddle Training attempt ${submitted.request.source}#${submitted.request.puzzleId} not kept for the Coach's session ${record.id}: ${cause instanceof Error ? cause.message : "unknown error"}`,
            );
        }
        return storing;
    };
    /**
     * Has the website record the help shown on a puzzle it has fixed as rated; the label follows
     * once it has. Rejects when that failed. A website that does not take the report from Studio
     * leaves the puzzle rated.
     */
    const confirmAid = (entry: Entry): Promise<void> => {
        const { solvingAid: aid, state } = entry;
        if (!aid || aid.refused || !state.puzzle || state.ratedPin !== true)
            return Promise.resolve();
        aid.announced = true;
        if (aid.request) return aid.request;
        const request = api
            .chessriddleTrainingSolvingAid(state.puzzle.id)
            .then(
                () => {
                    // Another puzzle has its own help.
                    if (entry.solvingAid === aid)
                        publish(entry, { ratedPin: false, rated: false, unratedOnly: true });
                },
                (cause: unknown) => {
                    if (new ChessRiddleCommandError(cause).code !== "updateRequired") throw cause;
                    aid.refused = true;
                },
            )
            .finally(() => {
                aid.request = null;
            });
        aid.request = request;
        return request;
    };
    /** Reports help once in the background; the next submission repeats a failed report and shows why. */
    const announceAid = (entry: Entry) => {
        if (!entry.solvingAid || entry.solvingAid.announced) return;
        const { puzzle } = entry.state;
        confirmAid(entry).catch((cause: unknown) =>
            warnSafely(
                `ChessRiddle Training could not report the help shown on puzzle ${puzzle?.id} yet: ${new ChessRiddleCommandError(cause).code}`,
            ),
        );
    };
    /** Notes help Studio shows: it makes the attempt unrated, at once while the choice is open. */
    const giveAid = (entry: Entry, patch: Partial<TrainingSession>) => {
        entry.solvingAid ??= { announced: false, refused: false, request: null };
        publish(entry, {
            ...patch,
            ...(entry.state.ratedPin === null && { rated: false, unratedOnly: true }),
        });
        announceAid(entry);
    };
    /**
     * What the account's settings show on the board costs the rating, also when it is switched off
     * again: Show moves for every puzzle that is answered with moves, as on the website, and the
     * opening's positions for an opening blunder.
     */
    const applyShownMoves = (entry: Entry) => {
        const { puzzle, phase, revealed } = entry.state;
        if (!puzzle || puzzle.kind === "evaluation" || phase !== "solving") return;
        const { showMoves, showOpeningMoves } = settings.get().values;
        const shown = puzzle.kind === "openingBlunder" && (showMoves || showOpeningMoves);
        if (!shown && !showMoves) return;
        giveAid(entry, { revealed: revealed || shown });
    };
    settings.subscribe(() => entries.forEach(applyShownMoves));
    /**
     * Shows half-move `ply` of the opening. Without a line the solver's tree starts there; an
     * entered line keeps its own start.
     */
    const browse = (entry: Entry, ply: number) => {
        const { opening, game, treeStore, puzzle } = entry.state;
        const tree = treeStore?.getState();
        if (!opening || !game || !puzzle || !tree || ply < 0 || ply > opening.limit) return;
        const empty = tree.root.children.length === 0;
        if (empty) tree.setState(solvingTree(game[ply].fen, puzzle.sideToMove));
        else tree.goToStart();
        publish(entry, {
            opening: { ...opening, selected: ply, origin: empty ? ply : opening.origin },
            replacement: null,
            inputNotice: null,
        });
    };
    /** Takes the solver's line away; an opening blunder then starts where the opening stands. */
    const clearLine = (entry: Entry) => {
        const { treeStore, puzzle, opening } = entry.state;
        const tree = treeStore?.getState();
        if (!tree || !puzzle) return;
        tree.setState(solvingTree(tree.root.fen, puzzle.sideToMove));
        if (opening) browse(entry, opening.selected);
    };
    /** The line navigation of an opening blunder: the opening and, from its start on, the line. */
    const stepOpening = (entry: Entry, action: "first" | "previous" | "next" | "last") => {
        const { opening, treeStore } = entry.state;
        const tree = treeStore?.getState();
        if (!opening || !tree) return;
        const hasLine = tree.root.children.length > 0;
        if (action === "first") browse(entry, 0);
        else if (action === "previous") {
            if (tree.position.length) tree.goToPrevious();
            else browse(entry, opening.selected - 1);
        } else if (hasLine && (action === "last" || opening.selected === opening.origin)) {
            if (action === "last") tree.goToBranchEnd();
            else tree.goToNext();
        } else browse(entry, action === "last" ? opening.limit : opening.selected + 1);
    };
    const current = (tabId: string, entry: Entry, identity: symbol) =>
        entries.get(tabId) === entry && entry.request === identity;
    const clearWaitTimer = (entry: Entry) => {
        if (entry.waitTimer !== null) clearTimeout(entry.waitTimer);
        entry.waitTimer = null;
    };
    const begin = (entry: Entry) => {
        clearWaitTimer(entry);
        const identity = Symbol("training request");
        entry.request = identity;
        return identity;
    };
    /** Returns the closed error code, and on a lost connection forgets the account's settings and summary. */
    const handleAccountError = (cause: unknown) => {
        const error = new ChessRiddleCommandError(cause).code;
        if (requiresChessRiddleConnection(error)) {
            settings.reset();
            summary.reset();
        }
        return error;
    };
    const failure = (entry: Entry, operation: Operation, cause: unknown) => {
        publishFailure(entry, operation, handleAccountError(cause));
    };
    const publishFailure = (entry: Entry, operation: Operation, error: AccountError) => {
        let timedOutMistakeIds = entry.state.timedOutMistakeIds;
        if (withoutVerdict.has(error) && entry.state.puzzle?.source === "mistakes") {
            timedOutMistakeIds = [
                ...timedOutMistakeIds.filter((id) => id !== entry.state.puzzle!.id),
                entry.state.puzzle.id,
            ].slice(-MAX_TRAINING_EXCLUSIONS);
        }
        publish(entry, { phase: "error", error, failedOperation: operation, timedOutMistakeIds });
    };
    const readAvailability = async (tabId: string) => {
        const entry = ensure(tabId);
        const identity = Symbol("training availability");
        entry.availabilityRequest = identity;
        try {
            const value = await api.chessriddleTrainingAvailable();
            if (entries.get(tabId) === entry && entry.availabilityRequest === identity)
                publish(
                    entry,
                    entry.state.failedOperation === "availability"
                        ? { available: value, phase: "idle", error: null, failedOperation: null }
                        : { available: value },
                );
            return value;
        } catch (cause) {
            if (
                entries.get(tabId) === entry &&
                entry.availabilityRequest === identity &&
                (entry.state.phase === "idle" || entry.state.failedOperation === "availability")
            )
                failure(entry, "availability", cause);
            return null;
        } finally {
            if (entry.availabilityRequest === identity) entry.availabilityRequest = null;
        }
    };
    const available = (tabId: string): Promise<boolean | null> => {
        const entry = ensure(tabId);
        if (entry.availabilityPromise) return entry.availabilityPromise;
        const promise = readAvailability(tabId).finally(() => {
            if (entry.availabilityPromise === promise) entry.availabilityPromise = null;
        });
        entry.availabilityPromise = promise;
        return promise;
    };
    /** Loads a puzzle. Without a source or mode the tab's current ones stay, as for a retry. */
    const next = async (tabId: string, source?: TrainingSource, mode?: TrainingMode) => {
        const entry = entries.get(tabId);
        if (!entry || entry.state.phase === "submitting") return;
        const identity = begin(entry);
        entry.waitingSince = null;
        const selectedSource = source ?? entry.state.source;
        const selectedMode = mode ?? entry.state.mode;
        const fetchMode = trainingFetchMode(selectedSource, selectedMode);
        // Another source, mode or training session starts another run for the Coach.
        const run = entry.run ?? trainingRun(selectedSource, fetchMode);
        if (entry.record && entry.record.key !== run.key) endRecord(entry);
        disposeTree(entry);
        entry.solvingAid = null;
        entry.hintRequest = null;
        entry.classifyRequest = null;
        publish(entry, {
            source: selectedSource,
            mode: selectedMode,
            phase: "loading",
            puzzle: null,
            treeStore: null,
            ...freshAnswer,
            inputNotice: null,
            rejectedTree: null,
            verdict: null,
            solutionMarks: null,
            coachAttempt: null,
            coachAttemptPending: false,
            elapsedStart: null,
            error: null,
            failedOperation: null,
            frozenSubmission: null,
            ...LEFT_START,
            hint: null,
            hintPending: false,
            hintError: null,
            hintUsed: false,
            classification: null,
            classifyPending: false,
            classifyError: null,
        });
        try {
            await Promise.all([settings.load(), summary.load()]);
            await settings.settled();
            if (!current(tabId, entry, identity)) return;
            // Never a puzzle at a difficulty or rated choice the account may not have.
            const readError = settings.readError();
            if (readError) throw new ChessRiddleCommandError(readError);
            const { exercise } = entry.state;
            // The source decides first: mistakes always ask in tactic mode and without filters.
            const effective = exerciseSettings(settings.effective(), exercise);
            const motif =
                selectedSource === "tactics" && fetchMode === "tactic" ? effective.motif : null;
            const difficulty = selectedSource === "tactics" ? effective.difficulty : null;
            const puzzle = await api.chessriddleTrainingNext({
                source: selectedSource,
                mode: fetchMode,
                excludeIds:
                    selectedSource === "mistakes" ? [...entry.state.timedOutMistakeIds] : [],
                difficulty,
                motif,
                positionalPercentage: fetchMode === "mixed" ? effective.positionalPercentage : null,
                pieces: fetchMode === "pieceless" ? effective.pieces : null,
                openingMoves: fetchMode === "openingBlunder" ? effective.openingMoves : null,
                // A training session's exercise takes puzzles of every opening.
                opening:
                    fetchMode === "openingBlunder" && !exercise ? settings.get().opening : null,
                maxSolution: exercise?.maxSolution ?? null,
            });
            if (!current(tabId, entry, identity)) return;
            if (puzzle) trainingDecision(puzzle);
            const game = puzzle?.game ? trainingGameSteps(puzzle.game.moves) : null;
            const opening =
                puzzle?.kind === "openingBlunder" && puzzle.game
                    ? {
                          selected: 0,
                          origin: 0,
                          limit: openingLimit(puzzle.game, effective.openingMoves),
                      }
                    : null;
            let treeStore: TreeStore | null = null;
            if (puzzle) {
                const store = createTreeStore(
                    undefined,
                    solvingTree(
                        opening && game ? game[0].fen : puzzle.decisionFen,
                        puzzle.sideToMove,
                    ),
                    undefined,
                    () => trainingStillBoard(entry.state, valuesOf(entry)) === null,
                );
                treeStore = store;
                entry.unsubscribeTree = store.subscribe(() => {
                    const inLine = store.getState().position.length > 0;
                    const { atStart, opening } = entry.state;
                    publish(entry, {
                        // Any move away from the decision position leaves the start position.
                        ...(atStart && inLine && LEFT_START),
                        // A move of the line is shown, so the opening stands where the line starts.
                        ...(opening &&
                            inLine && {
                                opening: { ...opening, selected: opening.origin },
                                replacement: null,
                            }),
                    });
                });
            }
            publish(entry, {
                puzzle,
                motif,
                difficulty,
                rated: selectedSource === "tactics" && effective.ratedDefault,
                ...(puzzle && fixedChoice(puzzle.ratedPin, selectedSource)),
                treeStore,
                game,
                opening,
                phase: puzzle ? "solving" : "empty",
                elapsedStart: puzzle ? now() : null,
                // The puzzle opens before the opponent's move, as on the website, unless the
                // account hides that move. A visualization puzzle's board shows no move into it.
                ...(puzzle?.entranceMove &&
                effective.showEntranceMove &&
                !visualizationType(puzzle.kind)
                    ? { atStart: true, entrancePending: true }
                    : LEFT_START),
            });
            applyShownMoves(entry);
        } catch (cause) {
            if (current(tabId, entry, identity)) failure(entry, "next", cause);
        } finally {
            if (entry.request === identity) entry.request = null;
        }
    };
    // Only a known other account rules the submission out: a new sign-in goes through `resume`,
    // and a profile that could not be read must not cost the player the answer.
    const sameAccount = (entry: Entry) => {
        const { userId } = summary.get();
        return !userId || !entry.submittedBy || userId === entry.submittedBy;
    };
    /** Ends the wait for a verdict; the player can still send the line again. */
    const stopWaiting = (entry: Entry) => {
        clearWaitTimer(entry);
        if (entry.waitingSince === null) return;
        entry.waitingSince = null;
        publishFailure(entry, "submit", "engineTimeout");
    };
    /**
     * The website still analyses the submitted line: sends it again after its delay, under the same
     * key, so that it counts once. After the longest wait it is a timeout like any other.
     */
    const waitForEvaluation = (tabId: string, entry: Entry) => {
        entry.waitingSince ??= now();
        if (now() - entry.waitingSince + EVALUATION_RETRY_MS > EVALUATION_MAX_WAIT_MS) {
            stopWaiting(entry);
            return;
        }
        publishFailure(entry, "submit", "evaluationPending");
        entry.waitTimer = setTimeout(() => {
            entry.waitTimer = null;
            const { frozenSubmission } = entry.state;
            if (frozenSubmission && sameAccount(entry)) void send(tabId, entry, frozenSubmission);
            else stopWaiting(entry);
        }, EVALUATION_RETRY_MS);
    };
    const send = (tabId: string, entry: Entry, request: TrainingSubmission) => {
        const settled = sendOnce(tabId, entry, request);
        entry.inflight = settled;
        return settled.finally(() => {
            if (entry.inflight === settled) entry.inflight = null;
        });
    };
    const sendOnce = async (tabId: string, entry: Entry, request: TrainingSubmission) => {
        const identity = begin(entry);
        const submitted = entry.coachCopy?.request === request ? entry.coachCopy : null;
        // The record of a website training session (`entry.run`) goes on over days; the tab's own
        // record is split by day.
        if (!entry.run && entry.record && isAnotherDaysTraining(entry.record.lastAt, wallClock()))
            endRecord(entry);
        entry.record ??= {
            id: uuid(),
            ...(entry.run ??
                trainingRun(
                    entry.state.source,
                    trainingFetchMode(entry.state.source, entry.state.mode),
                )),
            attempts: 0,
            lastAt: null,
        };
        const record = entry.record;
        const accountIdentity = summary.identity();
        entry.mayWait = true;
        // No classify request can be pending: an unclassified puzzle is never submitted.
        entry.hintRequest = null;
        // A line that is waited for keeps its message, its board and Next while it is sent again.
        if (entry.waitingSince === null)
            publish(entry, {
                phase: "submitting",
                error: null,
                failedOperation: null,
                frozenSubmission: request,
                // It spoke about a move before this answer, and a too-short line lifts the move limit.
                inputNotice: null,
                ...LEFT_START,
                hint: null,
                hintPending: false,
                hintError: null,
                replacement: null,
            });
        try {
            // Otherwise the website would still rate this answer. The player has given it, so it is
            // sent also when the tab is left while the report is on its way.
            await confirmAid(entry);
            const verdict = await api.chessriddleTrainingSubmit(request);
            // The server already recorded the attempt, and the summary is global across tabs.
            summary.record(verdict, request.kind, accountIdentity);
            // Kept even when the tab left meanwhile; its end waits for this submission.
            const coachAttemptPending =
                submitted !== null && recordAttempt(tabId, entry, record, submitted, verdict);
            if (!current(tabId, entry, identity)) return;
            entry.waitingSince = null;
            let solutionMarks: SolutionMarks | null = null;
            if (!verdict.tooShort && entry.state.puzzle && entry.state.treeStore) {
                const { puzzle, treeStore } = entry.state;
                const { root } = treeStore.getState();
                const result =
                    puzzle.game && request.opening
                        ? openingVerdictTree(
                              { game: puzzle.game, selectedPly: request.opening.selectedPly },
                              root,
                              verdict,
                              request.solutionShown,
                          )
                        : trainingVerdictTree(puzzle, root, verdict, request.solutionShown);
                solutionMarks = result.marks;
                treeStore.getState().setState(result.tree);
            }
            publish(entry, {
                verdict,
                coachAttemptPending,
                solutionMarks,
                rejectedTree: verdict.tooShort
                    ? submissionKey(request.tree, request.opening?.selectedPly ?? null)
                    : null,
                phase: verdict.tooShort ? "solving" : "verdict",
                // The verdict's tree holds the opening itself.
                opening: verdict.tooShort ? entry.state.opening : null,
                // The website keeps this puzzle's choice from the first submission on.
                ...(verdict.tooShort && fixedChoice(verdict.rated, entry.state.source)),
                error: null,
                failedOperation: null,
                // The player may have stepped back while the line was waited for.
                ...LEFT_START,
                frozenSubmission: null,
                // Checked after all: a mistake that timed out before may be asked again.
                timedOutMistakeIds: entry.state.timedOutMistakeIds.filter(
                    (id) => id !== request.puzzleId,
                ),
            });
            if (verdict.tooShort) {
                // Help shown before the choice was known, or moves switched on meanwhile.
                announceAid(entry);
                applyShownMoves(entry);
            }
        } catch (cause) {
            if (!current(tabId, entry, identity)) return;
            const pending = new ChessRiddleCommandError(cause).code === "evaluationPending";
            if (pending && entry.mayWait) waitForEvaluation(tabId, entry);
            else {
                entry.waitingSince = null;
                failure(entry, "submit", pending ? "engineTimeout" : cause);
            }
        } finally {
            if (entry.request === identity) entry.request = null;
        }
    };
    const submit = async (tabId: string, solutionShown = false) => {
        const entry = entries.get(tabId);
        if (!entry || entry.state.phase !== "solving" || !entry.state.puzzle) return;
        const { puzzle, treeStore, elapsedStart } = entry.state;
        // A mixed puzzle is solved, and its solution shown, only after the type guess.
        if (!treeStore || !puzzle.kind || (!solutionShown && !canSubmit(tabId))) return;
        const { root } = treeStore.getState();
        const tree = trainingSubmissionTree(root);
        const { game, opening } = entry.state;
        // The solution can be asked for before any answer: then no half-move was named.
        const selectedPly = opening && root.children.length ? opening.origin : null;
        const request: TrainingSubmission = Object.freeze({
            puzzleId: puzzle.id,
            source: puzzle.source,
            decisionFen: game && selectedPly !== null ? game[selectedPly].fen : puzzle.decisionFen,
            tree,
            elapsedMs: Math.min(
                MAX_TRAINING_DURATION_MS,
                Math.max(0, Math.floor(now() - (elapsedStart ?? now()))),
            ),
            solutionShown,
            rated: entry.state.rated,
            idempotencyKey: uuid(),
            motif: entry.state.motif,
            kind: puzzle.kind,
            classifiedAs: entry.state.classification?.classifiedAs ?? null,
            opening: opening ? { selectedPly, solutionFen: puzzle.decisionFen } : null,
            evaluationGuess: puzzle.kind === "evaluation" ? entry.state.evaluationGuess : null,
            language: language(),
        });
        entry.coachCopy = {
            request,
            line: trainingLine({ root, position: mainlinePath(root) }),
            root,
            hintUsed: entry.state.hintUsed,
            difficulty: entry.state.difficulty,
            playerRating: summary.get().ratings[trainingRating(puzzle.kind)].rating,
            announced:
                puzzle.kind === "preMoves" && game
                    ? announcedMoves(game, valuesOf(entry).preMoves)
                    : null,
            revealed: entry.state.revealed,
            game: puzzle.game,
        };
        entry.submittedBy = summary.get().userId;
        await send(tabId, entry, request);
    };
    const hidesEntrance = (entry: Entry) =>
        trainingHidesEntrance(
            entry.state.puzzle,
            entry.state.phase,
            settings.get().values.showEntranceMove,
        );
    /** Takes the board off the start position; an entrance move still due is played with its sound. */
    const leaveStart = (entry: Entry) => {
        const { atStart, entrancePending, puzzle } = entry.state;
        if (!atStart) return;
        if (entrancePending && puzzle?.entranceMove && !hidesEntrance(entry))
            playMoveSound(walkUciLine(puzzle.preEntranceFen, [puzzle.entranceMove])[1].san);
        publish(entry, LEFT_START);
    };
    const canSubmit = (tabId: string) => {
        const state = get(tabId);
        const tree = state?.treeStore?.getState();
        // An estimate can always be sent, the untouched 0.0 too, as on the website.
        if (state?.puzzle?.kind === "evaluation") return state.phase === "solving";
        return (
            !!state &&
            state.phase === "solving" &&
            !!state.puzzle?.kind &&
            !!tree &&
            canSubmitTraining(tree, inputRules(state).threshold) &&
            submissionKey(trainingSubmissionTree(tree.root), state.opening?.origin ?? null) !==
                state.rejectedTree
        );
    };
    /**
     * The toggle only applies before the first move and before a hint, as on the website, and never
     * once the website has fixed the choice.
     */
    const canChangeRated = (tabId: string, snapshot = get(tabId)) => {
        const state = snapshot;
        return (
            !!state &&
            state.phase === "solving" &&
            state.source === "tactics" &&
            !!state.puzzle?.kind &&
            !state.hintUsed &&
            !state.unratedOnly &&
            state.ratedPin === null &&
            !state.treeStore?.getState().root.children.length
        );
    };
    const append = (tabId: string, token: string) => {
        const entry = entries.get(tabId);
        // The start position is before the opponent's entrance move: nothing is played there.
        if (!entry || entry.state.phase !== "solving" || !entry.state.puzzle || entry.state.atStart)
            return;
        const tree = entry.state.treeStore?.getState();
        // An evaluation puzzle is answered with a number; its board is free after the verdict.
        if (!tree || entry.state.puzzle.kind === "evaluation") return;
        if (!entry.state.puzzle.kind) {
            publish(entry, { inputNotice: "classifyFirst" });
            return;
        }
        const { opening } = entry.state;
        if (opening?.selected === 0) {
            publish(entry, { inputNotice: "selectOpeningMove" });
            return;
        }
        if (opening && opening.selected !== opening.origin) {
            publish(entry, { replacement: token });
            return;
        }
        const gate = trainingMoveNotice(tree, token, inputRules(entry.state).cap);
        if (gate.notice) {
            publish(entry, {
                // Every refused move of a one-decision puzzle gets the website's one notice.
                inputNotice: isOneDecision(entry.state.puzzle.kind) ? "oneDecision" : gate.notice,
            });
            return;
        }
        // A move already in the tree is entered again: it sounds as a new move would.
        if (gate.existing !== undefined) tree.goToMoveWithSound([...tree.position, gate.existing]);
        else if (gate.move) tree.makeMove({ payload: gate.move, changeHeaders: false });
        if (entry.state.inputNotice) publish(entry, { inputNotice: null });
    };
    const retry = async (tabId: string) => {
        const entry = entries.get(tabId);
        if (!entry || !actions(tabId).includes("retry")) return;
        if (entry.state.failedOperation === "submit" && entry.state.frozenSubmission) {
            if (!sameAccount(entry)) await next(tabId);
            else if (entry.inflight) {
                // Still on its way from before Training was left. A second one would be answered with
                // the same verdict, and the attempt would count twice here.
                entry.mayWait = true;
                publish(entry, { phase: "submitting", error: null, failedOperation: null });
                await entry.inflight;
            } else await send(tabId, entry, entry.state.frozenSubmission);
        } else if (entry.state.failedOperation === "next") await next(tabId);
        else if (entry.state.failedOperation === "availability") await available(tabId);
    };
    /**
     * Goes on after the account was connected again. A submission refused meanwhile is sent again
     * under its own key, so the server counts it once, but only for the account it was made for;
     * otherwise, also when either account is unknown, the next puzzle is loaded.
     */
    const resume = async (tabId: string) => {
        const entry = entries.get(tabId);
        if (!entry || entry.state.phase === "submitting") return;
        const identity = begin(entry);
        await Promise.all([settings.load(true), summary.load()]);
        if (!current(tabId, entry, identity)) return;
        const { failedOperation, frozenSubmission } = entry.state;
        const { userId } = summary.get();
        if (
            failedOperation === "submit" &&
            frozenSubmission &&
            userId !== null &&
            userId === entry.submittedBy
        )
            await send(tabId, entry, frozenSubmission);
        else await next(tabId);
    };
    const actions = (tabId: string, snapshot = get(tabId)): ("retry" | "next")[] => {
        const state = snapshot;
        if (!state) return [];
        if (state.phase === "error") {
            if (state.failedOperation === "availability") return ["retry"];
            // The website released the line, so it can be sent again under its own key.
            if (state.error === "engineTimeout" && state.failedOperation === "submit")
                return ["retry", "next"];
            if (state.error && withoutVerdict.has(state.error)) return ["next"];
            if (state.error === "invalidRequest" && state.failedOperation === "submit")
                return ["next"];
            return state.error && retryable.has(state.error) ? ["retry"] : [];
        }
        return state.phase === "verdict" || state.phase === "empty" ? ["next"] : [];
    };
    return {
        get,
        ensure: (tabId: string, source?: TrainingSource) => ensure(tabId, source).state,
        available,
        next,
        /**
         * Asks for the puzzle of a training session's exercise, with the exercise's own filters. The
         * attempts of one `run` are one record for the Coach. Until `leave`, every further puzzle of
         * the tab, a retry for example, is asked for the same way.
         */
        async serve(tabId: string, exercise: RunExercise, run: SessionRun) {
            const entry = ensure(tabId);
            // A submission still in flight belongs to a puzzle the session has left behind.
            begin(entry);
            entry.run = run;
            publish(entry, { exercise, phase: "idle" });
            await next(tabId, exercise.source, exercise.mode);
        },
        submit,
        /** Plays the entrance move of a puzzle that has just loaded, unless it was played already. */
        playEntrance(tabId: string) {
            const entry = entries.get(tabId);
            if (entry?.state.entrancePending) leaveStart(entry);
        },
        canSubmit,
        canChangeRated,
        /** Sets this puzzle's rating choice and remembers it as the account's default. */
        setRated(tabId: string, rated: boolean) {
            const entry = entries.get(tabId);
            if (!entry || !canChangeRated(tabId) || entry.state.rated === rated) return;
            publish(entry, { rated });
            settings.change({ ratedDefault: rated });
        },
        /** The engine card's one automatic start per tab. */
        markEngineAutoStarted(tabId: string) {
            const entry = entries.get(tabId);
            if (entry && !entry.state.engineAutoStarted)
                publish(entry, { engineAutoStarted: true });
        },
        retry,
        resume,
        actions,
        subscribe(tabId: string, listener: () => void) {
            const entry = ensure(tabId);
            entry.listeners.add(listener);
            return () => {
                entry.listeners.delete(listener);
            };
        },
        /** Shows the note stored about `attempt`, unless the tab has moved on to another one. */
        noted(
            tabId: string,
            attempt: Pick<CoachAttempt, "session" | "number">,
            note: PracticeAttemptNote | null,
        ) {
            const entry = entries.get(tabId);
            const shown = entry?.state.coachAttempt;
            if (entry && shown?.session === attempt.session && shown.number === attempt.number)
                publish(entry, { coachAttempt: { ...shown, note } });
        },
        /** The tab left ChessRiddle Training or its training session: the run for the Coach ends. */
        leave(tabId: string) {
            const entry = entries.get(tabId);
            if (!entry) return;
            endRecord(entry);
            entry.run = null;
            entry.mayWait = false;
            stopWaiting(entry);
        },
        remove(tabId: string) {
            const entry = entries.get(tabId);
            if (entry) {
                endRecord(entry);
                disposeTree(entry);
                clearWaitTimer(entry);
            }
            entries.delete(tabId);
            entry?.listeners.clear();
        },
        append,
        /** Shows half-move `ply` of an opening blunder's opening, 0 for its start. */
        browseOpening(tabId: string, ply: number) {
            const entry = entries.get(tabId);
            if (entry?.state.phase === "solving") browse(entry, ply);
        },
        /** Answers whether the entered line gives way to the move entered after another half-move. */
        settleReplacement(tabId: string, accept: boolean) {
            const entry = entries.get(tabId);
            const { replacement, opening, phase } = entry?.state ?? {};
            if (!entry || !opening || !replacement || phase !== "solving") return;
            publish(entry, { replacement: null });
            if (!accept) return;
            clearLine(entry);
            append(tabId, replacement);
        },
        /** Sets the estimate of an evaluation puzzle, on its scale. */
        estimate(tabId: string, value: number) {
            const entry = entries.get(tabId);
            if (entry?.state.phase !== "solving" || entry.state.puzzle?.kind !== "evaluation")
                return;
            const evaluationGuess = snapEvaluation(value);
            if (evaluationGuess !== entry.state.evaluationGuess)
                publish(entry, { evaluationGuess });
        },
        /** Shows or hides the pieces of a pieceless puzzle; having seen them costs the rating. */
        showPieces(tabId: string, piecesShown: boolean) {
            const entry = entries.get(tabId);
            if (
                !entry ||
                entry.state.phase !== "solving" ||
                entry.state.puzzle?.kind !== "pieceless"
            )
                return;
            if (piecesShown) giveAid(entry, { piecesShown, revealed: true });
            else publish(entry, { piecesShown });
        },
        /** After the verdict the board is free for analysis; moves join the same tree as variations. */
        explore(tabId: string, token: string) {
            const entry = entries.get(tabId);
            if (!entry || entry.state.phase !== "verdict" || entry.state.atStart) return;
            const tree = entry.state.treeStore?.getState();
            const move = parseUci(token);
            if (!tree || !move) return;
            tree.makeMove({ payload: move, changeHeaders: false });
        },
        /** Shows the explained move on the board, as a variation where it was not entered. */
        showExplainedMove(tabId: string) {
            const entry = entries.get(tabId);
            const token = entry?.state.verdict?.explanation?.referenceMove;
            const move = token && parseUci(token);
            const tree = entry?.state.treeStore?.getState();
            if (!entry || !tree || !move || entry.state.phase !== "verdict") return;
            tree.goToStart();
            leaveStart(entry);
            tree.makeMove({ payload: move, changeHeaders: false });
        },
        undo(tabId: string, path?: number[]) {
            const entry = entries.get(tabId);
            if (!entry || entry.state.phase !== "solving") return;
            const tree = entry.state.treeStore?.getState();
            if (!tree) return;
            const target = path ?? tree.position;
            // Before the first move there is nothing to take back; the entered line stays.
            if (!target.length) return;
            tree.deleteMove(target);
            if (!entry.state.treeStore?.getState().root.children.length) clearLine(entry);
            publish(entry, { inputNotice: null });
        },
        promote(tabId: string, path: number[]) {
            const entry = entries.get(tabId);
            if (!entry || entry.state.phase !== "solving" || !path.length) return;
            const store = entry.state.treeStore;
            if (!store) return;
            // The website swaps siblings rather than shifting all intervening indices.
            store.setState(
                produce(store.getState(), (tree) => {
                    const parentPath = path.slice(0, -1);
                    let parent = tree.root;
                    for (const index of parentPath) {
                        if (!parent.children[index]) return;
                        parent = parent.children[index];
                    }
                    const index = path.at(-1)!;
                    if (!parent.children[index] || index === 0) return;
                    [parent.children[0], parent.children[index]] = [
                        parent.children[index],
                        parent.children[0],
                    ];
                    if (
                        tree.position.length > parentPath.length &&
                        parentPath.every((value, i) => tree.position[i] === value)
                    ) {
                        const selected = tree.position[parentPath.length];
                        if (selected === 0) tree.position[parentPath.length] = index;
                        else if (selected === index) tree.position[parentPath.length] = 0;
                    }
                }),
            );
            publish(entry, { inputNotice: null });
        },
        /**
         * The line navigation. "first", and "previous" at the decision position, show the position
         * before the entrance move; an opening blunder has none and walks its opening instead.
         */
        step(tabId: string, action: "first" | "previous" | "next" | "last") {
            const entry = entries.get(tabId);
            const tree = entry?.state.treeStore?.getState();
            if (!entry || !tree) return;
            if (entry.state.opening) {
                // A failed submission keeps the answer as it was sent.
                if (entry.state.phase === "solving") stepOpening(entry, action);
                return;
            }
            // An opening blunder's tree starts with the game itself.
            if (entry.state.puzzle?.kind === "openingBlunder") {
                if (action === "first") tree.goToStart();
                else if (action === "previous") tree.goToPrevious();
                else if (action === "next") tree.goToNext();
                else tree.goToBranchEnd();
                return;
            }
            if (entry.state.atStart) {
                if (action === "next" || action === "last") leaveStart(entry);
                if (action === "last") tree.goToBranchEnd();
                return;
            }
            if (action === "first" || (action === "previous" && tree.position.length === 0)) {
                tree.goToStart();
                if (!hidesEntrance(entry)) publish(entry, { atStart: true });
            } else if (action === "previous") tree.goToPrevious();
            else if (action === "next") tree.goToNext();
            else tree.goToBranchEnd();
        },
        /**
         * The moves "next" chooses from. None where `step` does not go along the entered line: at
         * the start position, and while an opening blunder's opening is shown.
         */
        nextMoves(tabId: string): TreeNode[] {
            const state = entries.get(tabId)?.state;
            const tree = state?.treeStore?.getState();
            if (!state || !tree || state.atStart) return [];
            const { opening, phase } = state;
            if (opening && (phase !== "solving" || opening.selected !== opening.origin)) return [];
            return nextContinuation(tree)?.children ?? [];
        },
        /** The decision position, from the start position or from anywhere in the entered line. */
        toDecision(tabId: string) {
            const entry = entries.get(tabId);
            if (!entry) return;
            entry.state.treeStore?.getState().goToStart();
            leaveStart(entry);
        },
        /**
         * Asks the server for the source square of the best move in the current position. An opening
         * blunder's hint is the blunder itself, which Studio knows.
         */
        async hint(tabId: string) {
            const entry = entries.get(tabId);
            const { puzzle, treeStore, phase, atStart, hintPending } = entry?.state ?? {};
            const tree = treeStore?.getState();
            if (!entry || !puzzle?.kind || !tree || phase !== "solving" || atStart || hintPending)
                return;
            // There is no move to point at, and the website offers no hint either.
            if (puzzle.kind === "evaluation") return;
            if (puzzle.kind === "openingBlunder") {
                // Studio names the blunder itself, so the website learns of it only from Studio.
                giveAid(entry, { hintUsed: true });
                return;
            }
            const fen = tree.currentNode().fen;
            const identity = Symbol("training hint");
            entry.hintRequest = identity;
            // A submit or a new puzzle drops the request; its answer belongs to no current position.
            const live = () =>
                entries.get(tabId) === entry &&
                entry.hintRequest === identity &&
                entry.state.puzzle === puzzle &&
                entry.state.phase === "solving";
            // A new request replaces the previous answer, whatever this one brings.
            publish(entry, { hint: null, hintPending: true, hintError: null });
            try {
                const square = await api.chessriddleTrainingHint({
                    puzzleId: puzzle.id,
                    decisionFen: puzzle.decisionFen,
                    moves: trainingLine(tree),
                });
                if (live())
                    publish(entry, {
                        hint: { fen, square },
                        hintPending: false,
                        hintUsed: entry.state.hintUsed || square !== null,
                        // The server does not rate it either; the choice shows so at once.
                        ...(square !== null &&
                            (entry.state.ratedPin !== null
                                ? { ratedPin: false, rated: false }
                                : visualizationType(puzzle.kind) && {
                                      rated: false,
                                      unratedOnly: true,
                                  })),
                    });
            } catch (cause) {
                if (live())
                    publish(entry, { hintPending: false, hintError: handleAccountError(cause) });
            } finally {
                if (entry.hintRequest === identity) entry.hintRequest = null;
            }
        },
        /**
         * Commits the type guess of a mixed puzzle. The answer carries the server's first guess,
         * which wins over this one, and the puzzle itself, which replaces the masked one.
         */
        async classify(tabId: string, guess: TrainingPuzzleType) {
            const entry = entries.get(tabId);
            const { puzzle, phase, classifyPending } = entry?.state ?? {};
            if (!entry || !puzzle || puzzle.kind || phase !== "solving" || classifyPending) return;
            const identity = Symbol("training classify");
            entry.classifyRequest = identity;
            // A new puzzle or a closed tab drops the request.
            const live = () =>
                entries.get(tabId) === entry &&
                entry.classifyRequest === identity &&
                entry.state.puzzle === puzzle &&
                entry.state.phase === "solving";
            publish(entry, { classifyPending: true, classifyError: null, inputNotice: null });
            try {
                const result = await api.chessriddleTrainingClassify({
                    puzzleId: puzzle.id,
                    decisionFen: puzzle.decisionFen,
                    guess,
                });
                if (!live()) return;
                // The decision position is the same, so the tree, still empty, stays.
                publish(entry, {
                    puzzle: result.puzzle,
                    ...fixedChoice(result.puzzle.ratedPin, entry.state.source),
                    classification: {
                        classifiedAs: result.classifiedAs,
                        resolvedType: result.resolvedType,
                        correct: result.correct,
                    },
                    classifyPending: false,
                });
                announceAid(entry);
            } catch (cause) {
                if (live())
                    publish(entry, {
                        classifyPending: false,
                        classifyError: handleAccountError(cause),
                    });
            } finally {
                if (entry.classifyRequest === identity) entry.classifyRequest = null;
            }
        },
        async refreshMistakeCount(tabId: string) {
            const entry = entries.get(tabId);
            if (!entry) return;
            const identity = Symbol("training count");
            entry.countRequest = identity;
            try {
                const mistakeCount = await api.chessriddleMistakeCount();
                if (entries.get(tabId) === entry && entry.countRequest === identity)
                    publish(entry, { mistakeCount, mistakeCountError: null });
            } catch (cause) {
                if (entries.get(tabId) === entry && entry.countRequest === identity)
                    publish(entry, { mistakeCountError: handleAccountError(cause) });
            } finally {
                if (entry.countRequest === identity) entry.countRequest = null;
            }
        },
        async openUpgrade(tabId: string) {
            const entry = entries.get(tabId);
            if (!entry || entry.upgradeRequest) return;
            const identity = Symbol("training upgrade");
            entry.upgradeRequest = identity;
            try {
                await api.chessriddleOpenPage({ page: "upgrade" });
                if (entries.get(tabId) === entry && entry.upgradeRequest === identity)
                    publish(entry, { upgradeError: null });
            } catch (cause) {
                if (entries.get(tabId) === entry && entry.upgradeRequest === identity)
                    publish(entry, { upgradeError: new ChessRiddleCommandError(cause).code });
            } finally {
                if (entry.upgradeRequest === identity) entry.upgradeRequest = null;
            }
        },
    };
}

export const chessRiddleTrainingSessions = createChessRiddleTrainingSessions({
    chessriddleTrainingAvailable: () => tauri.chessriddleTrainingAvailable(),
    chessriddleTrainingNext: (request) => tauri.chessriddleTrainingNext(request),
    chessriddleMistakeCount: () => tauri.chessriddleMistakeCount(),
    chessriddleTrainingSubmit: (request) => tauri.chessriddleTrainingSubmit(request),
    chessriddleTrainingHint: (request) => tauri.chessriddleTrainingHint(request),
    chessriddleTrainingSolvingAid: (puzzleId) => tauri.chessriddleTrainingSolvingAid(puzzleId),
    chessriddleTrainingClassify: (request) => tauri.chessriddleTrainingClassify(request),
    chessriddleOpenPage: (page) => tauri.chessriddleOpenPage(page),
});

registerTabDisposer((tabId) => chessRiddleTrainingSessions.remove(tabId));
