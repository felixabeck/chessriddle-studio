import { atomWithStorage } from "jotai/utils";
import { z } from "zod";
import type {
    EndgameCatalog,
    EndgameFamily,
    EndgamePoolEntry,
    EndgameRole,
    EndgameSecuredReason,
    EndgameSelection,
    EndgameTechnique,
    EndgameThrownReason,
    PracticeMistake,
} from "@/bindings";
import { normalizeError, type AppErrorCategory } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import {
    createTabPracticeSessions,
    mistakeOf,
    ownMovesSan,
    type TabPracticeSessions,
} from "@/utils/coach/tabPracticeSessions";
import { MAX_RECORDED_MISTAKES } from "@/utils/coach/practiceSessionRecorder";
import { playMoveSound } from "@/utils/moveSound";
import { uciLineTree } from "@/utils/uciLine";
import { registerTabDisposer } from "./atoms/tabFamilies";
import { createTreeStore, type TreeStore } from "./store/tree";
import { createZodStorage } from "./utils";
import { currentReplyDelay } from "./replyPace";

/** A stored identifier: never a closed list of today's catalogue, so a later one cannot reset it. */
const identifierSchema = z.string().min(1).max(64);

export const endgameSelectionSchema = z
    .object({
        family: identifierSchema,
        role: identifierSchema,
        technique: identifierSchema.nullable(),
        level: z.number().int().min(0).max(9).nullable(),
        colour: z.enum(["white", "black", "random"]),
    })
    .strict();

export type StoredEndgameSelection = z.infer<typeof endgameSelectionSchema>;

const DEFAULT_SELECTION: StoredEndgameSelection = {
    family: "kingPawnKing",
    role: "attacker",
    technique: null,
    level: null,
    colour: "white",
};

/** The last selection in the Endgames tab; with the reply speed, the only endgame state that reaches storage. */
export const endgameSelectionAtom = atomWithStorage<StoredEndgameSelection>(
    "endgame-selection",
    DEFAULT_SELECTION,
    createZodStorage(endgameSelectionSchema, localStorage),
);

/**
 * The selection the catalogue offers, derived from the stored one: an entry the catalogue does not
 * offer falls back to the first family and role, a technique or level it lacks to "any". The
 * stored value itself is never changed here.
 */
export function effectiveSelection(
    stored: StoredEndgameSelection,
    catalog: EndgameCatalog,
): EndgameSelection | null {
    const first = catalog.families[0];
    if (!first) return null;
    const family = catalog.families.find((entry) => entry.family === stored.family) ?? first;
    const roles = (["attacker", "defender"] as const).filter((role) =>
        family.techniques.some((technique) => technique.role === role),
    );
    const role: EndgameRole = roles.find((candidate) => candidate === stored.role) ?? roles[0]!;
    const techniques = family.techniques.filter((technique) => technique.role === role);
    const technique = techniques.find((entry) => entry.technique === stored.technique) ?? null;
    const levels = levelCounts(technique ? [technique] : techniques);
    const level = stored.level !== null && (levels[stored.level] ?? 0) > 0 ? stored.level : null;
    return {
        family: family.family,
        role,
        technique: technique?.technique ?? null,
        level,
        colour: stored.colour,
    };
}

/** Positions per level over several techniques, easiest first. */
export function levelCounts(techniques: readonly { levels: readonly number[] }[]): number[] {
    const counts: number[] = [];
    for (const technique of techniques)
        technique.levels.forEach((count, level) => {
            counts[level] = (counts[level] ?? 0) + count;
        });
    return counts;
}

/** Whether two selections ask for the same positions. */
export function sameSelection(a: EndgameSelection, b: EndgameSelection): boolean {
    return (
        a.family === b.family &&
        a.role === b.role &&
        a.technique === b.technique &&
        a.level === b.level &&
        a.colour === b.colour
    );
}

export type EndgameExercise = {
    fen: string;
    trainee: "white" | "black";
    family: EndgameFamily;
    role: EndgameRole;
    technique: EndgameTechnique;
    level: number;
};

export type EndgamePhase =
    | "idle"
    | "loading"
    | "playing"
    | "judging"
    /** The move is judged and Studio's reply waits out the chosen pause. */
    | "replying"
    | "thrown"
    | "secured"
    | "failed";

/** A failed exercise request: the next position or a judgement. */
export type EndgameFailure = {
    operation: "next" | "judge";
    category: AppErrorCategory;
};

export type EndgameResults = { firstTry: number; withTakeBacks: number; notSolved: number };

export type EndgameSession = {
    catalog: EndgameCatalog | null;
    catalogPending: boolean;
    /** A failed catalogue request, kept apart from the exercise so neither clears the other. */
    catalogFailure: AppErrorCategory | null;
    phase: EndgamePhase;
    /** The selection the exercise on the board, or the one being set up, was asked for with. */
    requested: EndgameSelection | null;
    /**
     * A selection changed after the trainee started the exercise: the panel asks whether to
     * start a position with it. Only a change in this tab raises it; New position and Keep
     * playing clear it.
     */
    offer: EndgameSelection | null;
    exercise: EndgameExercise | null;
    /** Every move since the start in UCI, the opponent's replies included. */
    moves: readonly string[];
    thrown: { reason: EndgameThrownReason; correctMove: string | null } | null;
    secured: EndgameSecuredReason | null;
    /** A correct move drawn on the board after "Show a correct move". */
    arrow: string | null;
    tookBack: boolean;
    shownMove: boolean;
    /** How many moves threw the result away, and the first of them for the Coach's record. */
    wrongMoves: number;
    mistakes: readonly PracticeMistake[];
    failure: EndgameFailure | null;
    results: EndgameResults;
    /** The notation of `moves`, rebuilt whenever they change; never stored. */
    treeStore: TreeStore | null;
};

type EndgameApi = Pick<typeof tauri, "endgameCatalog" | "endgameNextExercise" | "endgameJudgeMove">;

type Entry = {
    state: EndgameSession;
    /** The request whose answer is still wanted; a newer request or a take-back replaces it. */
    request: symbol | null;
    catalogRequest: symbol | null;
    listeners: Set<() => void>;
    /** When the exercise on the board was shown (`timing.now`), for its stored time. */
    shownAt: number;
    /** The positions this tab showed last, oldest first; the next request leaves them out. */
    recent: readonly EndgamePoolEntry[];
};

/** The most positions a tab remembers (`MAX_RECENT` in `select.rs`, which refuses more). */
export const MAX_RECENT_POSITIONS = 32;

/** The practice session's subject: one session per tab, whatever endgames it holds. */
const ENDGAME_SUBJECT = "Endgame trainer";

export function initialSession(): EndgameSession {
    return {
        catalog: null,
        catalogPending: false,
        catalogFailure: null,
        phase: "idle",
        requested: null,
        offer: null,
        exercise: null,
        moves: [],
        thrown: null,
        secured: null,
        arrow: null,
        tookBack: false,
        shownMove: false,
        wrongMoves: 0,
        mistakes: [],
        failure: null,
        results: { firstTry: 0, withTakeBacks: 0, notSolved: 0 },
        treeStore: null,
    };
}

/**
 * Whether the trainee has started the exercise: a move on the board, or one taken back or
 * replaced by a shown move (which already costs the solve).
 */
function started(state: EndgameSession): boolean {
    return state.moves.length > 0 || state.tookBack || state.shownMove;
}

/** Whose turn it is after `moves`: the trainee moves on even counts. */
export function traineeToMove(moves: readonly string[]): boolean {
    return moves.length % 2 === 0;
}

/**
 * Whether a changed selection replaces the exercise at once (Felix, 2026-12-08): while one is
 * being set up or failed to load, when nothing of it was played yet, or when it is over. A
 * position the trainee has started playing is only replaced when they confirm it.
 */
export function replacesAtOnce(state: EndgameSession): boolean {
    if (state.phase === "loading") return true;
    if (state.phase === "failed" && state.failure?.operation === "next") return true;
    if (!state.exercise) return false;
    return !started(state) || state.phase === "secured" || state.phase === "thrown";
}

/**
 * Whether the panel asks to switch: a change in this tab raised the question, the selection is
 * still the changed one (another tab may change the shared stored selection), and the exercise
 * is started and still running; a solved, thrown or vanished one asks nothing.
 */
export function asksToSwitch(state: EndgameSession, selection: EndgameSelection | null): boolean {
    if (!state.offer || !selection || !sameSelection(state.offer, selection)) return false;
    return state.exercise !== null && !replacesAtOnce(state);
}

export type ReplyTiming = {
    /** The pause before Studio's reply, read when the reply arrives. */
    delay: () => number;
    wait: (milliseconds: number) => Promise<void>;
    now: () => number;
};

const INSTANT_REPLIES: ReplyTiming = {
    delay: () => 0,
    wait: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
    now: () => performance.now(),
};

/** Sounds a move from its SAN; production uses the boards' shared move sound. */
export type MoveSound = (san: string) => void;

/**
 * Sessions live in memory per tab, like ChessRiddle training. How each exercise went is kept for
 * the Coach as a practice session of the tab (`records`, d-20261220-20): one attempt when it is
 * solved, or when it is left unsolved after the trainee started it, as the results count it.
 */
export function createEndgameSessions(
    api: EndgameApi,
    timing: ReplyTiming = INSTANT_REPLIES,
    moveSound: MoveSound = () => {},
    records: Pick<TabPracticeSessions, "append" | "end"> = createTabPracticeSessions("endgames"),
) {
    const entries = new Map<string, Entry>();
    const ensure = (tabId: string) => {
        let entry = entries.get(tabId);
        if (!entry) {
            entry = {
                state: initialSession(),
                request: null,
                catalogRequest: null,
                listeners: new Set(),
                shownAt: 0,
                recent: [],
            };
            entries.set(tabId, entry);
        }
        return entry;
    };
    const publish = (entry: Entry, patch: Partial<EndgameSession>) => {
        entry.state = { ...entry.state, ...patch };
        for (const listener of entry.listeners) listener();
    };
    const notation = (exercise: EndgameExercise, moves: readonly string[]) => {
        const store = createTreeStore(
            undefined,
            uciLineTree(exercise.fen, moves, exercise.trainee),
        );
        store.getState().goToEnd();
        return store;
    };
    /**
     * A move that enters the line now, the trainee's or Studio's reply, sounds like a move on any
     * other board. A rebuilt line (take-back, shown move, a new position, a retried judgement)
     * adds no move and stays silent.
     */
    const sound = (store: TreeStore) => {
        const san = store.getState().currentNode().san;
        if (san) moveSound(san);
    };
    const live = (tabId: string, entry: Entry, identity: symbol) =>
        entries.get(tabId) === entry && entry.request === identity;
    const category = (cause: unknown) => normalizeError(cause).category;
    const failure = (operation: EndgameFailure["operation"], cause: unknown): EndgameFailure => ({
        operation,
        category: category(cause),
    });
    /**
     * Stores how the exercise on the board went, with the moves that threw its result away; `solved`
     * with no move shown counts as right.
     */
    const record = (tabId: string, entry: Entry, solved: boolean) => {
        const { exercise, moves, shownMove, wrongMoves, mistakes } = entry.state;
        if (!exercise) return;
        const technique = exercise.technique ? `, ${exercise.technique}` : "";
        const attempt = {
            exercise: `${exercise.family}, ${exercise.role}${technique}, level ${exercise.level}`,
            fen: exercise.fen,
            result: solved && !shownMove ? ("right" as const) : ("wrong" as const),
            moves: ownMovesSan(exercise.fen, moves),
            retries: wrongMoves,
            hint: false,
            solutionShown: shownMove,
            responseMs: timing.now() - entry.shownAt,
            at: Date.now(),
        };
        records.append(tabId, ENDGAME_SUBJECT, attempt, mistakes);
    };
    /** An exercise left before it was solved counts as not solved once the trainee had started it. */
    const abandon = (tabId: string, entry: Entry) => {
        const { exercise, phase, results } = entry.state;
        if (!exercise || phase === "secured" || !started(entry.state)) return results;
        record(tabId, entry, false);
        return { ...results, notSolved: results.notSolved + 1 };
    };
    const solved = (state: EndgameSession): EndgameResults => {
        const { results } = state;
        if (state.shownMove) return { ...results, notSolved: results.notSolved + 1 };
        if (state.tookBack) return { ...results, withTakeBacks: results.withTakeBacks + 1 };
        return { ...results, firstTry: results.firstTry + 1 };
    };

    /**
     * A family's set is not installed: back to the selection, whose catalogue shows its download.
     * The request stays, so a catalogue that still calls the set ready cannot open the tab again
     * and loop; a changed choice loads at once (`select`).
     */
    const tablesMissing = (tabId: string, entry: Entry) => {
        publish(entry, { phase: "idle", exercise: null, moves: [], treeStore: null });
        void loadCatalog(tabId);
    };

    const loadCatalog = async (tabId: string) => {
        const entry = ensure(tabId);
        const identity = Symbol("endgame catalogue");
        entry.catalogRequest = identity;
        const current = () => entries.get(tabId) === entry && entry.catalogRequest === identity;
        publish(entry, {
            catalogPending: true,
            catalogFailure: null,
        });
        try {
            const catalog = await api.endgameCatalog();
            if (current()) publish(entry, { catalog, catalogPending: false });
        } catch (cause) {
            if (current())
                publish(entry, { catalogPending: false, catalogFailure: category(cause) });
        }
    };

    /** `played`: the last move was just entered on the board, not repeated by Retry. */
    const judge = async (
        tabId: string,
        entry: Entry,
        moves: readonly string[],
        played: boolean,
    ) => {
        const exercise = entry.state.exercise;
        if (!exercise) return;
        const identity = Symbol("endgame judgement");
        entry.request = identity;
        const playedAt = timing.now();
        const judged = notation(exercise, moves);
        publish(entry, {
            phase: "judging",
            moves,
            failure: null,
            treeStore: judged,
        });
        if (played) sound(judged);
        try {
            const judgement = await api.endgameJudgeMove({
                startFen: exercise.fen,
                role: exercise.role,
                moves: [...moves],
            });
            if (!live(tabId, entry, identity)) return;
            if (judgement.kind === "tablesMissing") {
                tablesMissing(tabId, entry);
                return;
            }
            if (judgement.kind === "thrown") {
                const { wrongMoves, mistakes } = entry.state;
                const mistake =
                    mistakes.length < MAX_RECORDED_MISTAKES
                        ? mistakeOf(exercise.fen, moves, judgement.correctMove, judgement.reason)
                        : null;
                publish(entry, {
                    wrongMoves: wrongMoves + 1,
                    mistakes: mistake ? [...mistakes, mistake] : mistakes,
                    phase: "thrown",
                    thrown: { reason: judgement.reason, correctMove: judgement.correctMove },
                });
                return;
            }
            const next = judgement.reply ? [...moves, judgement.reply] : moves;
            // The pause counts from the trainee's move, so a slow judgement is not added on top.
            // A newer request or a closed tab during the pause drops the reply.
            const pause = judgement.reply ? timing.delay() - (timing.now() - playedAt) : 0;
            if (pause > 0) {
                publish(entry, { phase: "replying" });
                await timing.wait(pause);
                if (!live(tabId, entry, identity)) return;
            }
            const replied = judgement.reply ? notation(exercise, next) : entry.state.treeStore;
            if (judgement.kind === "continue") {
                publish(entry, { phase: "playing", moves: next, treeStore: replied });
            } else {
                publish(entry, {
                    phase: "secured",
                    secured: judgement.reason,
                    moves: next,
                    treeStore: replied,
                    results: solved(entry.state),
                });
                record(tabId, entry, true);
            }
            if (judgement.reply && replied) sound(replied);
        } catch (cause) {
            if (live(tabId, entry, identity))
                publish(entry, { phase: "failed", failure: failure("judge", cause) });
        }
    };

    return {
        get: (tabId: string) => entries.get(tabId)?.state,
        subscribe(tabId: string, listener: () => void) {
            const entry = ensure(tabId);
            entry.listeners.add(listener);
            return () => entry.listeners.delete(listener);
        },
        /**
         * Releases a closed tab's session; a pending answer then finds no entry and is dropped. A
         * started, unsolved exercise is stored as not solved and the tab's practice session ends.
         */
        remove(tabId: string) {
            const entry = entries.get(tabId);
            if (entry) abandon(tabId, entry);
            entries.delete(tabId);
            records.end(tabId);
        },
        loadCatalog,
        /** Asks for a new position; the one on the board, if unsolved and played, counts as not solved. */
        async next(tabId: string, selection: EndgameSelection) {
            const entry = ensure(tabId);
            const identity = Symbol("endgame exercise");
            entry.request = identity;
            publish(entry, {
                phase: "loading",
                requested: selection,
                offer: null,
                results: abandon(tabId, entry),
                exercise: null,
                moves: [],
                thrown: null,
                secured: null,
                arrow: null,
                tookBack: false,
                shownMove: false,
                wrongMoves: 0,
                mistakes: [],
                failure: null,
                treeStore: null,
            });
            try {
                const answer = await api.endgameNextExercise(selection, [...entry.recent]);
                if (!live(tabId, entry, identity)) return;
                if (answer.kind === "tablesMissing") {
                    tablesMissing(tabId, entry);
                    return;
                }
                const exercise: EndgameExercise = {
                    fen: answer.fen,
                    trainee: answer.trainee,
                    family: selection.family,
                    role: selection.role,
                    technique: answer.technique,
                    level: answer.level,
                };
                entry.shownAt = timing.now();
                const { technique, index } = answer;
                entry.recent = [...entry.recent, { technique, index }].slice(-MAX_RECENT_POSITIONS);
                publish(entry, {
                    phase: "playing",
                    exercise,
                    treeStore: notation(exercise, []),
                });
            } catch (cause) {
                if (live(tabId, entry, identity))
                    publish(entry, { phase: "failed", failure: failure("next", cause) });
            }
        },
        /**
         * The tab shows its catalogue for the first time: a tab that has never asked for a
         * position sets one up with the current selection, so the board is never left empty when
         * a position can be had (sheet row 61). Without the family's tables nothing is asked for
         * and the panel shows their download; the first ready selection after that loads.
         */
        async open(tabId: string, selection: EndgameSelection, ready: boolean) {
            const state = entries.get(tabId)?.state;
            if (!ready || !state || state.requested || state.exercise || state.phase !== "idle")
                return;
            await this.next(tabId, selection);
        },
        /**
         * A selection changed in this tab (Felix, 2026-12-08): a new position at once when the
         * exercise may be replaced, otherwise the question in the panel. `ready` says whether its
         * family's tables are on this machine; without them the panel shows their download.
         */
        async select(tabId: string, selection: EndgameSelection, ready: boolean) {
            const entry = entries.get(tabId);
            if (!entry) return;
            const { requested } = entry.state;
            if (!ready || (requested && sameSelection(requested, selection))) {
                publish(entry, { offer: null });
                return;
            }
            // With no position on the board (tables went missing) a changed choice loads at once too.
            const empty = entry.state.phase === "idle" && !entry.state.exercise;
            if (empty || replacesAtOnce(entry.state)) {
                await this.next(tabId, selection);
                return;
            }
            publish(entry, { offer: entry.state.exercise ? selection : null });
        },
        /** Keep playing: the question is dropped and the changed selection waits for New position. */
        keepPlaying(tabId: string) {
            const entry = entries.get(tabId);
            if (entry) publish(entry, { offer: null });
        },
        /** The trainee's move; accepted only on the trainee's turn while the exercise runs. */
        play(tabId: string, uci: string) {
            const entry = entries.get(tabId);
            const state = entry?.state;
            if (!entry || !state?.exercise || state.phase !== "playing") return;
            if (!traineeToMove(state.moves)) return;
            // Moves are entered only at the end of the line, never while browsing back in it.
            const tree = state.treeStore?.getState();
            if (tree && tree.position.length !== state.moves.length) return;
            publish(entry, { arrow: null });
            void judge(tabId, entry, [...state.moves, uci], true);
        },
        /** Removes the trainee's last move after a thrown move or a failed judgement. */
        takeBack(tabId: string) {
            const entry = entries.get(tabId);
            const state = entry?.state;
            if (!entry || !state?.exercise) return;
            const failedJudgement =
                state.phase === "failed" && state.failure?.operation === "judge";
            if (state.phase !== "thrown" && !failedJudgement) return;
            entry.request = null;
            const moves = state.moves.slice(0, -1);
            publish(entry, {
                phase: "playing",
                moves,
                thrown: null,
                failure: null,
                tookBack: true,
                treeStore: notation(state.exercise, moves),
            });
        },
        /** After a thrown move: removes it and draws the correct move; the exercise is then not solved. */
        showMove(tabId: string) {
            const entry = entries.get(tabId);
            const state = entry?.state;
            if (!entry || !state?.exercise || state.phase !== "thrown") return;
            const correctMove = state.thrown?.correctMove;
            if (!correctMove) return;
            entry.request = null;
            const moves = state.moves.slice(0, -1);
            publish(entry, {
                phase: "playing",
                moves,
                thrown: null,
                arrow: correctMove,
                shownMove: true,
                treeStore: notation(state.exercise, moves),
            });
        },
        /**
         * After a family's table set was installed: reloads the catalogue of every open tab (the
         * service finds the set on that call), because each tab asks only once whether the tables
         * are here and the installing one may be closed. Then, when the installing tab is still
         * open, its selection is on that family and the family is now ready, asks for a position
         * with the selection current at that moment, unless the trainee has started the exercise on
         * the board and it is still running. A tab closed during the download is not brought back.
         */
        async afterInstall(
            tabId: string,
            family: EndgameSelection["family"],
            currentSelection: (catalog: EndgameCatalog) => EndgameSelection | null,
        ) {
            await Promise.all([...entries.keys()].map(loadCatalog));
            const entry = entries.get(tabId);
            const catalog = entry?.state.catalog;
            if (!entry || !catalog || entry.state.catalogFailure) return;
            // A started exercise of another family is never replaced; one not started or over may be.
            if (entry.state.exercise && !replacesAtOnce(entry.state)) return;
            const ready = catalog.families.find((candidate) => candidate.family === family);
            const selection = currentSelection(catalog);
            if (ready?.tables !== "ready" || selection?.family !== family) return;
            // The new catalogue may already have opened the tab on this selection.
            const { phase, requested } = entry.state;
            if (phase === "loading" && requested && sameSelection(requested, selection)) return;
            await this.next(tabId, selection);
        },
        /** Repeats the failed exercise request: the same selection or the same move list. */
        async retry(tabId: string) {
            const entry = entries.get(tabId);
            const failed = entry?.state.failure;
            if (!entry || !failed) return;
            const requested = entry.state.requested;
            if (failed.operation === "next" && requested) await this.next(tabId, requested);
            else if (failed.operation === "judge")
                await judge(tabId, entry, entry.state.moves, false);
        },
    };
}

export type EndgameSessions = ReturnType<typeof createEndgameSessions>;

export const endgameSessions = createEndgameSessions(
    {
        endgameCatalog: () => tauri.endgameCatalog(),
        endgameNextExercise: (selection, recent) => tauri.endgameNextExercise(selection, recent),
        endgameJudgeMove: (request) => tauri.endgameJudgeMove(request),
    },
    { ...INSTANT_REPLIES, delay: currentReplyDelay },
    playMoveSound,
);

registerTabDisposer((tabId) => endgameSessions.remove(tabId));
