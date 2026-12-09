import type {
    AccountError,
    TrainingMode,
    TrainingPuzzle,
    TrainingPuzzleType,
    TrainingSource,
    TrainingSubmission,
    TrainingVerdict,
} from "@/bindings";
import { ChessRiddleCommandError, requiresChessRiddleConnection } from "@/platform/chessriddle";
import { tauri } from "@/platform/tauri";
import { trainingSettings } from "./chessRiddleTrainingSettings";
import { trainingSummary } from "./chessRiddleTrainingSummary";
import { createTreeStore, type TreeStore } from "./store/tree";
import { defaultTree } from "@/utils/treeReducer";
import { produce } from "immer";
import { parseUci } from "chessops";
import type { SolutionMarks } from "@/utils/solutionMarks";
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
    /** The board shows the position before the opponent's entrance move; the tree is at its root. */
    atStart: boolean;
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
};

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
                    atStart: false,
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
                },
                request: null,
                availabilityRequest: null,
                availabilityPromise: null,
                countRequest: null,
                upgradeRequest: null,
                hintRequest: null,
                classifyRequest: null,
                listeners: new Set(),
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
            elapsedStart: null,
            error: null,
            failedOperation: null,
            frozenSubmission: null,
            atStart: false,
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
            const puzzle = await api.chessriddleTrainingNext(
                selectedSource,
                fetchMode,
                selectedSource === "mistakes" ? [...entry.state.timedOutMistakeIds] : [],
                selectedSource === "tactics" ? effective.difficulty : null,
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
                        entry.state.atStart && store.getState().position.length
                            ? { atStart: false }
                            : {},
                    ),
                );
            }
            publish(entry, {
                puzzle,
                motif,
                rated: selectedSource === "tactics" && effective.ratedDefault,
                treeStore,
                phase: puzzle ? "solving" : "empty",
                elapsedStart: puzzle ? now() : null,
            });
        } catch (cause) {
            if (current(tabId, entry, identity)) failure(entry, "next", cause);
        } finally {
            if (entry.request === identity) entry.request = null;
        }
    };
    const send = async (tabId: string, entry: Entry, request: TrainingSubmission) => {
        const identity = begin(entry);
        const accountIdentity = summary.identity();
        // No classify request can be pending: an unclassified puzzle is never submitted.
        entry.hintRequest = null;
        publish(entry, {
            phase: "submitting",
            error: null,
            failedOperation: null,
            frozenSubmission: request,
            atStart: false,
            hint: null,
            hintPending: false,
            hintError: null,
        });
        try {
            const verdict = await api.chessriddleTrainingSubmit(request);
            // The server already recorded the attempt, and the summary is global across tabs.
            summary.record(verdict, request.kind, accountIdentity);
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
        await send(tabId, entry, request);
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
        remove(tabId: string) {
            const entry = entries.get(tabId);
            if (entry) disposeTree(entry);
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
                if (action === "next" || action === "last") publish(entry, { atStart: false });
                if (action === "last") tree.goToBranchEnd();
                return;
            }
            if (action === "first" || (action === "previous" && tree.position.length === 0)) {
                tree.goToStart();
                publish(entry, { atStart: true });
            } else if (action === "previous") tree.goToPrevious();
            else if (action === "next") tree.goToNext();
            else tree.goToBranchEnd();
        },
        /** The decision position, from the start position or from anywhere in the entered line. */
        toDecision(tabId: string) {
            const entry = entries.get(tabId);
            if (!entry) return;
            entry.state.treeStore?.getState().goToStart();
            if (entry.state.atStart) publish(entry, { atStart: false });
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
