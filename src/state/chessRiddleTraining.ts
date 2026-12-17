import type {
    AccountError,
    PracticeAttemptInput,
    PracticeAttemptNote,
    TrainingMode,
    TrainingPuzzle,
    TrainingPuzzleType,
    TrainingSource,
    TrainingSubmission,
    TrainingVerdict,
} from "@/bindings";
import { ChessRiddleCommandError, requiresChessRiddleConnection } from "@/platform/chessriddle";
import { warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { trainingSettings } from "./chessRiddleTrainingSettings";
import { trainingSummary } from "./chessRiddleTrainingSummary";
import { createTreeStore, type TreeStore } from "./store/tree";
import { defaultTree } from "@/utils/treeReducer";
import { produce } from "immer";
import { parseUci } from "chessops";
import type { SolutionMarks } from "@/utils/solutionMarks";
import {
    MAX_RECORDED_MOVES,
    MAX_RECORDED_SHOWN_PLIES,
    practiceSessionRecorder,
    type PracticeSessionRecorder,
} from "@/utils/coach/practiceSessionRecorder";
import type { TreeNode } from "@/utils/treeReducer";
import { playMoveSound } from "@/utils/moveSound";
import { walkUciLine } from "@/utils/uciLine";
import {
    MAX_TRAINING_SUBMISSION_PLIES,
    MAX_TRAINING_DURATION_MS,
    MAX_TRAINING_EXCLUSIONS,
    canSubmitTraining,
    trainingDecision,
    trainingLine,
    trainingMoveNotice,
    trainingSubmissionTree,
    trainingVerdictTree,
    verdictWrongMovePath,
} from "@/utils/chessRiddleTraining";

type TrainingApi = Pick<
    typeof tauri,
    | "chessriddleTrainingAvailable"
    | "chessriddleTrainingNext"
    | "chessriddleMistakeCount"
    | "chessriddleTrainingSubmit"
    | "chessriddleTrainingHint"
    | "chessriddleTrainingClassify"
    | "chessriddleOpenUpgrade"
>;
type Operation = "availability" | "next" | "submit";
/** The mode a fetch uses: mistakes always ask in tactic mode, whatever mode the tab remembers. */
export function trainingFetchMode(source: TrainingSource, mode: TrainingMode): TrainingMode {
    return source === "tactics" ? mode : "tactic";
}

/**
 * With the website's Show moves off, the board keeps the puzzle position while the line is being
 * entered and submitted: nothing moves on it, so the entered moves make no sound either.
 */
export function trainingHidesLine(phase: TrainingSession["phase"], showMoves: boolean): boolean {
    return (phase === "solving" || phase === "submitting") && !showMoves;
}

/**
 * Whether the entrance move is hidden from the solver: the account setting "Show Opponent's Last
 * Move" is off and the attempt is not final. A line that was only too short is not final.
 */
export function trainingHidesEntrance(
    phase: TrainingSession["phase"],
    showEntranceMove: boolean,
): boolean {
    return !showEntranceMove && phase !== "verdict";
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
    available: boolean | null;
    mistakeCount: number | null;
    mistakeCountError: AccountError | null;
    upgradeError: AccountError | null;
    puzzle: TrainingPuzzle | null;
    treeStore: TreeStore | null;
    inputNotice: "oneSolverMove" | "inputLimit" | "oneDecision" | "classifyFirst" | null;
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
     * The stored attempt behind the shown verdict, when the puzzle was not solved: what the player
     * may write a note about. Null until it is stored, and for good when it could not be.
     */
    coachAttempt: CoachAttempt | null;
};

/** One stored attempt of a session and the player's note about it. */
export type CoachAttempt = { session: string; number: number; note: PracticeAttemptNote | null };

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

type CoachRecord = { id: string; source: TrainingSource; mode: TrainingMode; attempts: number };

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
            verdict: {
                ...verdict,
                correctVariation: verdict.correctVariation.slice(0, MAX_RECORDED_SHOWN_PLIES),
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
                      request.decisionFen,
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
};

/** What the Coach's record says was practised in a run. */
function trainingSubject(source: TrainingSource, mode: TrainingMode): string {
    return source === "tactics"
        ? `ChessRiddle Training, tactics, ${mode} mode`
        : "ChessRiddle Training, mistakes";
}

type Entry = {
    state: TrainingSession;
    request: symbol | null;
    availabilityRequest: symbol | null;
    availabilityPromise: Promise<boolean | null> | null;
    countRequest: symbol | null;
    upgradeRequest: symbol | null;
    hintRequest: symbol | null;
    classifyRequest: symbol | null;
    listeners: Set<() => void>;
    unsubscribeTree?: () => void;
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
};
const retryable = new Set<AccountError>([
    "network",
    "server",
    "busy",
    "rateLimited",
    "submissionInProgress",
    "engineBusy",
    "engineUnavailable",
]);

/** Memory is owned by tabs, independently of their mounted views. No puzzle reaches storage. */
export function createChessRiddleTrainingSessions(
    api: TrainingApi,
    now: () => number = () => performance.now(),
    uuid: () => string = () => crypto.randomUUID(),
    settings = trainingSettings,
    summary = trainingSummary,
    recorder: Pick<PracticeSessionRecorder, "append" | "end"> = practiceSessionRecorder,
    wallClock: () => number = () => Date.now(),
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
                    classification: null,
                    classifyPending: false,
                    classifyError: null,
                    coachSession: null,
                    coachAttempt: null,
                },
                request: null,
                availabilityRequest: null,
                availabilityPromise: null,
                countRequest: null,
                upgradeRequest: null,
                hintRequest: null,
                classifyRequest: null,
                listeners: new Set(),
                coachCopy: null,
                inflight: null,
                record: null,
            });
        return entries.get(tabId)!;
    };
    const publish = (entry: Entry, patch: Partial<TrainingSession>) => {
        entry.state = { ...entry.state, ...patch };
        for (const listener of entry.listeners) listener();
    };
    const inputRules = (state: TrainingSession) => {
        // A one-decision puzzle takes exactly one move, whatever the move counter shows
        // (ChessRiddle product decision p-20260817-01).
        if (state.puzzle?.kind === "positional") return { cap: 1, threshold: 1 };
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
    /** Keeps one attempt in `record`; the tab shows it while the record is still its open one. */
    const recordAttempt = (
        tabId: string,
        entry: Entry,
        record: CoachRecord,
        submitted: CoachCopy,
        verdict: TrainingVerdict,
    ) => {
        try {
            const stored = recorder.append(
                {
                    id: record.id,
                    surface: "chessriddle",
                    subject: trainingSubject(record.source, record.mode),
                },
                trainingAttempt(submitted, verdict, wallClock()),
            );
            if (!verdict.isCorrect && !verdict.tooShort)
                void stored.then((number) => {
                    // Only while this very verdict is shown: a later puzzle takes no late answer.
                    if (
                        number !== null &&
                        entries.get(tabId) === entry &&
                        entry.state.verdict === verdict
                    )
                        publish(entry, {
                            coachAttempt: { session: record.id, number, note: null },
                        });
                });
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
    };
    const current = (tabId: string, entry: Entry, identity: symbol) =>
        entries.get(tabId) === entry && entry.request === identity;
    const begin = (entry: Entry) => {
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
        const error = handleAccountError(cause);
        let timedOutMistakeIds = entry.state.timedOutMistakeIds;
        if (error === "engineTimeout" && entry.state.puzzle?.source === "mistakes") {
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
        const selectedSource = source ?? entry.state.source;
        const selectedMode = mode ?? entry.state.mode;
        const record = entry.record;
        // Another source or mode starts another run for the Coach.
        if (
            record &&
            (record.source !== selectedSource ||
                record.mode !== trainingFetchMode(selectedSource, selectedMode))
        )
            endRecord(entry);
        disposeTree(entry);
        entry.hintRequest = null;
        entry.classifyRequest = null;
        publish(entry, {
            source: selectedSource,
            mode: selectedMode,
            phase: "loading",
            puzzle: null,
            treeStore: null,
            inputNotice: null,
            rejectedTree: null,
            verdict: null,
            solutionMarks: null,
            coachAttempt: null,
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
            const effective = settings.effective();
            // The source decides first: mistakes always ask in tactic mode and without filters.
            const fetchMode = trainingFetchMode(selectedSource, selectedMode);
            const motif =
                selectedSource === "tactics" && fetchMode === "tactic" ? effective.motif : null;
            const difficulty = selectedSource === "tactics" ? effective.difficulty : null;
            const puzzle = await api.chessriddleTrainingNext(
                selectedSource,
                fetchMode,
                selectedSource === "mistakes" ? [...entry.state.timedOutMistakeIds] : [],
                difficulty,
                motif,
                fetchMode === "mixed" ? effective.positionalPercentage : null,
            );
            if (!current(tabId, entry, identity)) return;
            if (puzzle) trainingDecision(puzzle);
            let treeStore: TreeStore | null = null;
            if (puzzle) {
                const tree = defaultTree(puzzle.decisionFen);
                tree.headers.orientation = puzzle.sideToMove;
                const store = createTreeStore(
                    undefined,
                    tree,
                    undefined,
                    () => !trainingHidesLine(entry.state.phase, settings.get().values.showMoves),
                );
                treeStore = store;
                // Any move away from the decision position leaves the start position.
                entry.unsubscribeTree = store.subscribe(() =>
                    publish(
                        entry,
                        entry.state.atStart && store.getState().position.length ? LEFT_START : {},
                    ),
                );
            }
            publish(entry, {
                puzzle,
                motif,
                difficulty,
                rated: selectedSource === "tactics" && effective.ratedDefault,
                treeStore,
                phase: puzzle ? "solving" : "empty",
                elapsedStart: puzzle ? now() : null,
                // The puzzle opens before the opponent's move, as on the website, unless the
                // account hides that move.
                ...(puzzle && effective.showEntranceMove
                    ? { atStart: true, entrancePending: true }
                    : LEFT_START),
            });
        } catch (cause) {
            if (current(tabId, entry, identity)) failure(entry, "next", cause);
        } finally {
            if (entry.request === identity) entry.request = null;
        }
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
        entry.record ??= {
            id: uuid(),
            source: entry.state.source,
            mode: trainingFetchMode(entry.state.source, entry.state.mode),
            attempts: 0,
        };
        const record = entry.record;
        const accountIdentity = summary.identity();
        // No classify request can be pending: an unclassified puzzle is never submitted.
        entry.hintRequest = null;
        publish(entry, {
            phase: "submitting",
            error: null,
            failedOperation: null,
            frozenSubmission: request,
            ...LEFT_START,
            hint: null,
            hintPending: false,
            hintError: null,
        });
        try {
            const verdict = await api.chessriddleTrainingSubmit(request);
            // The server already recorded the attempt, and the summary is global across tabs.
            summary.record(verdict, request.kind, accountIdentity);
            // Kept even when the tab left meanwhile; its end waits for this submission.
            if (submitted) recordAttempt(tabId, entry, record, submitted, verdict);
            if (!current(tabId, entry, identity)) return;
            let solutionMarks: SolutionMarks | null = null;
            if (!verdict.tooShort && entry.state.puzzle && entry.state.treeStore) {
                const result = trainingVerdictTree(
                    entry.state.puzzle,
                    entry.state.treeStore.getState().root,
                    verdict,
                    request.solutionShown,
                );
                solutionMarks = result.marks;
                entry.state.treeStore.getState().setState(result.tree);
            }
            publish(entry, {
                verdict,
                solutionMarks,
                rejectedTree: verdict.tooShort ? JSON.stringify(request.tree) : null,
                phase: verdict.tooShort ? "solving" : "verdict",
                frozenSubmission: null,
            });
        } catch (cause) {
            if (current(tabId, entry, identity)) failure(entry, "submit", cause);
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
        const tree = trainingSubmissionTree(treeStore.getState().root);
        const request: TrainingSubmission = Object.freeze({
            puzzleId: puzzle.id,
            source: puzzle.source,
            decisionFen: puzzle.decisionFen,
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
        });
        entry.coachCopy = {
            request,
            line: trainingLine({
                root: treeStore.getState().root,
                position: mainlinePath(treeStore.getState().root),
            }),
            root: treeStore.getState().root,
            hintUsed: entry.state.hintUsed,
            difficulty: entry.state.difficulty,
            playerRating: summary.get().ratings[puzzle.kind].rating,
        };
        await send(tabId, entry, request);
    };
    const hidesEntrance = (entry: Entry) =>
        trainingHidesEntrance(entry.state.phase, settings.get().values.showEntranceMove);
    /** Takes the board off the start position; an entrance move still due is played with its sound. */
    const leaveStart = (entry: Entry) => {
        const { atStart, entrancePending, puzzle } = entry.state;
        if (!atStart) return;
        if (entrancePending && puzzle && !hidesEntrance(entry))
            playMoveSound(walkUciLine(puzzle.preEntranceFen, [puzzle.entranceMove])[1].san);
        publish(entry, LEFT_START);
    };
    const canSubmit = (tabId: string) => {
        const state = get(tabId);
        const tree = state?.treeStore?.getState();
        return (
            !!state &&
            state.phase === "solving" &&
            !!state.puzzle?.kind &&
            !!tree &&
            canSubmitTraining(tree, inputRules(state).threshold) &&
            JSON.stringify(trainingSubmissionTree(tree.root)) !== state.rejectedTree
        );
    };
    /** The toggle only applies before the first move and before a hint, as on the website. */
    const canChangeRated = (tabId: string, snapshot = get(tabId)) => {
        const state = snapshot;
        return (
            !!state &&
            state.phase === "solving" &&
            state.source === "tactics" &&
            !!state.puzzle?.kind &&
            !state.hintUsed &&
            !state.treeStore?.getState().root.children.length
        );
    };
    const retry = async (tabId: string) => {
        const entry = entries.get(tabId);
        if (
            !entry ||
            entry.state.phase !== "error" ||
            !entry.state.error ||
            (entry.state.failedOperation !== "availability" && !retryable.has(entry.state.error))
        )
            return;
        if (entry.state.failedOperation === "submit" && entry.state.frozenSubmission)
            await send(tabId, entry, entry.state.frozenSubmission);
        else if (entry.state.failedOperation === "next") await next(tabId);
        else if (entry.state.failedOperation === "availability") await available(tabId);
    };
    const actions = (tabId: string, snapshot = get(tabId)): ("retry" | "next" | "continue")[] => {
        const state = snapshot;
        if (!state) return [];
        if (state.phase === "error") {
            if (state.failedOperation === "availability") return ["retry"];
            if (state.error === "engineTimeout") return ["next"];
            if (state.error === "invalidRequest" && state.failedOperation === "submit")
                return ["next"];
            return state.error && retryable.has(state.error) ? ["retry"] : [];
        }
        if (state.phase === "verdict" || state.phase === "empty") return ["next"];
        return state.phase === "solving" && state.verdict?.tooShort ? ["continue"] : [];
    };
    return {
        get,
        ensure: (tabId: string, source?: TrainingSource) => ensure(tabId, source).state,
        available,
        next,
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
        actions,
        subscribe(tabId: string, listener: () => void) {
            const entry = ensure(tabId);
            entry.listeners.add(listener);
            return () => {
                entry.listeners.delete(listener);
            };
        },
        /** Shows the note stored about `attempt`, unless the tab has moved on to another one. */
        noted(tabId: string, attempt: CoachAttempt, note: PracticeAttemptNote | null) {
            const entry = entries.get(tabId);
            const shown = entry?.state.coachAttempt;
            if (entry && shown?.session === attempt.session && shown.number === attempt.number)
                publish(entry, { coachAttempt: { ...shown, note } });
        },
        /** The tab left ChessRiddle Training: its run for the Coach ends. */
        leave(tabId: string) {
            const entry = entries.get(tabId);
            if (entry) endRecord(entry);
        },
        remove(tabId: string) {
            const entry = entries.get(tabId);
            if (entry) {
                endRecord(entry);
                disposeTree(entry);
            }
            entries.delete(tabId);
            entry?.listeners.clear();
        },
        append(tabId: string, token: string) {
            const entry = entries.get(tabId);
            // The start position is before the opponent's entrance move: nothing is played there.
            if (
                !entry ||
                entry.state.phase !== "solving" ||
                !entry.state.puzzle ||
                entry.state.atStart
            )
                return;
            const tree = entry.state.treeStore?.getState();
            if (!tree) return;
            if (!entry.state.puzzle.kind) {
                publish(entry, { inputNotice: "classifyFirst" });
                return;
            }
            const gate = trainingMoveNotice(tree, token, inputRules(entry.state).cap);
            if (gate.notice) {
                publish(entry, {
                    // Every refused move of a one-decision puzzle gets the website's one notice.
                    inputNotice:
                        entry.state.puzzle.kind === "positional" ? "oneDecision" : gate.notice,
                });
                return;
            }
            // A move already in the tree is entered again: it sounds as a new move would.
            if (gate.existing !== undefined)
                tree.goToMoveWithSound([...tree.position, gate.existing]);
            else if (gate.move) tree.makeMove({ payload: gate.move, changeHeaders: false });
            if (entry.state.inputNotice) publish(entry, { inputNotice: null });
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
        undo(tabId: string, path?: number[]) {
            const entry = entries.get(tabId);
            if (!entry || entry.state.phase !== "solving") return;
            const tree = entry.state.treeStore?.getState();
            if (!tree) return;
            const target = path ?? tree.position;
            if (target.length) tree.deleteMove(target);
            else {
                const empty = defaultTree(entry.state.puzzle!.decisionFen);
                empty.headers.orientation = entry.state.puzzle!.sideToMove;
                tree.setState(empty);
            }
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
        /** "first", and "previous" at the decision position, show the position before the entrance move. */
        step(tabId: string, action: "first" | "previous" | "next" | "last") {
            const entry = entries.get(tabId);
            const tree = entry?.state.treeStore?.getState();
            if (!entry || !tree) return;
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
        /** The decision position, from the start position or from anywhere in the entered line. */
        toDecision(tabId: string) {
            const entry = entries.get(tabId);
            if (!entry) return;
            entry.state.treeStore?.getState().goToStart();
            leaveStart(entry);
        },
        /** Asks the server for the source square of the best move in the current position. */
        async hint(tabId: string) {
            const entry = entries.get(tabId);
            const { puzzle, treeStore, phase, atStart, hintPending } = entry?.state ?? {};
            const tree = treeStore?.getState();
            if (!entry || !puzzle?.kind || !tree || phase !== "solving" || atStart || hintPending)
                return;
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
                    classification: {
                        classifiedAs: result.classifiedAs,
                        resolvedType: result.resolvedType,
                        correct: result.correct,
                    },
                    classifyPending: false,
                });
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
                await api.chessriddleOpenUpgrade();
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
    chessriddleTrainingNext: (source, mode, excludeIds, difficulty, motif, positionalPercentage) =>
        tauri.chessriddleTrainingNext(
            source,
            mode,
            excludeIds,
            difficulty,
            motif,
            positionalPercentage,
        ),
    chessriddleMistakeCount: () => tauri.chessriddleMistakeCount(),
    chessriddleTrainingSubmit: (request) => tauri.chessriddleTrainingSubmit(request),
    chessriddleTrainingHint: (request) => tauri.chessriddleTrainingHint(request),
    chessriddleTrainingClassify: (request) => tauri.chessriddleTrainingClassify(request),
    chessriddleOpenUpgrade: () => tauri.chessriddleOpenUpgrade(),
});
