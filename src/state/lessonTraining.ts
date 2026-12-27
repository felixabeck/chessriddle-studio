import { parseUci, type Chess, type Move } from "chessops";
import { parseSan } from "chessops/san";
import { createEmptyCard, Rating, State, type Card, type Grade } from "ts-fsrs";
import type {
    EditBase,
    LessonReview,
    LessonReviewState,
    LessonTrainingItem,
    LessonTrainingItems,
    NotebookError,
    RecordLessonReviewInput,
} from "@/bindings";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { repeatCard } from "@/components/files/opening";
import { isSameMove } from "@/utils/chessops";
import { dueFrom } from "@/utils/trainingDay";
import {
    buildLessonAnalysisTree,
    replayLessonLine,
    validateLessonPosition,
} from "@/utils/coach/notebook";
import { createTreeStore, type TreeStore } from "./store/tree";
import { registerTabDisposer } from "./atoms/tabFamilies";

/**
 * Lesson training: the Notebook's lessons as self-rated flashcards on the Training tab. The
 * player sees the position, commits to one move, reveals the lesson and rates themselves; the
 * schedule is ts-fsrs, stored per lesson in the notebook (schema 16).
 */

/** A lesson rated Again comes back this many lessons later in the same session. */
export const LESSON_AGAIN_GAP = 3;

export type LessonTrainingPhase =
    | "loading"
    | "failed"
    /** No lesson has a position (in the chosen group). */
    | "empty"
    /** Lessons exist, none is due. */
    | "caughtUp"
    | "thinking"
    /** The one move is entered; the board is locked until Reveal. */
    | "committed"
    | "revealed";

export type LessonTrainingNotice = "lessonGone";

export type LessonTrainingSession = {
    phase: LessonTrainingPhase;
    loadError: NotebookError | null;
    items: LessonTrainingItem[];
    groups: string[];
    /** Lessons left out because their position cannot be read. */
    unreadable: number;
    /** The group the tab asked for; it applies only while it is among `groups`. */
    requestedGroup: string | null;
    /** Entry ids still to train this session, the current one first. */
    queue: string[];
    /** Lessons rated in this session. */
    rated: number;
    /** The move the player committed to, as UCI. */
    entered: string | null;
    /** The revealed lesson's board: the stored line, the player's move as a variation. */
    treeStore: TreeStore | null;
    saving: boolean;
    saveError: NotebookError | null;
    notice: LessonTrainingNotice | null;
    /** Earliest due time of the group's lessons when none is due. */
    nextDue: number | null;
    engineAutoStarted: boolean;
};

export function initialLessonSession(): LessonTrainingSession {
    return {
        phase: "loading",
        loadError: null,
        items: [],
        groups: [],
        unreadable: 0,
        requestedGroup: null,
        queue: [],
        rated: 0,
        entered: null,
        treeStore: null,
        saving: false,
        saveError: null,
        notice: null,
        nextDue: null,
        engineAutoStarted: false,
    };
}

/** The group that applies: the requested one while lessons still carry it, otherwise all. */
export function effectiveLessonGroup(
    session: Pick<LessonTrainingSession, "requestedGroup" | "groups">,
): string | null {
    const { requestedGroup, groups } = session;
    return requestedGroup !== null && groups.includes(requestedGroup) ? requestedGroup : null;
}

const STATE_TO_FSRS: Record<LessonReviewState, State> = {
    new: State.New,
    learning: State.Learning,
    review: State.Review,
    relearning: State.Relearning,
};

const FSRS_TO_STATE: Record<State, LessonReviewState> = {
    [State.New]: "new",
    [State.Learning]: "learning",
    [State.Review]: "review",
    [State.Relearning]: "relearning",
};

/** The stored schedule as a ts-fsrs card; a lesson never rated starts as a new card. */
export function lessonCard(review: LessonReview | null, now: Date): Card {
    if (!review) return createEmptyCard(now);
    return {
        due: new Date(review.due),
        stability: review.stability,
        difficulty: review.difficulty,
        elapsed_days: review.elapsedDays,
        scheduled_days: review.scheduledDays,
        reps: review.reps,
        lapses: review.lapses,
        state: STATE_TO_FSRS[review.state],
        ...(review.lastReview === null ? {} : { last_review: new Date(review.lastReview) }),
    };
}

/** From when a rated lesson counts as due (epoch milliseconds): the practice cards' rule. */
function lessonDueFrom(review: LessonReview): number {
    return dueFrom({
        due: new Date(review.due),
        scheduled_days: review.scheduledDays,
        ...(review.lastReview === null ? {} : { last_review: new Date(review.lastReview) }),
    }).getTime();
}

/** A ts-fsrs card as the schedule the notebook stores for `entryId`. */
export function lessonReviewInput(entryId: string, card: Card): RecordLessonReviewInput {
    return {
        entryId,
        due: card.due.getTime(),
        stability: card.stability,
        difficulty: card.difficulty,
        elapsedDays: card.elapsed_days,
        scheduledDays: card.scheduled_days,
        reps: card.reps,
        lapses: card.lapses,
        state: FSRS_TO_STATE[card.state],
        lastReview: card.last_review ? card.last_review.getTime() : null,
    };
}

export type LessonPrompt = {
    position: Chess;
    fen: string;
    /** The stored line's first move, when the line replays from the position. */
    answer: Move | null;
};

/** The position and expected first move of a lesson, or `null` when its position is unreadable. */
export function lessonPrompt(item: LessonTrainingItem): LessonPrompt | null {
    const { positionFen, lineSan } = item.entry;
    if (!positionFen) return null;
    const validated = validateLessonPosition(positionFen);
    if (validated.status !== "ok") return null;
    const replay = replayLessonLine(validated.position, lineSan);
    const first =
        replay.ok && lineSan.length > 0 ? parseSan(validated.position, lineSan[0]) : undefined;
    return { position: validated.position, fen: validated.fen, answer: first ?? null };
}

/** Whether the committed move is the lesson's first move (castling normalised). */
export function sameAsLesson(prompt: LessonPrompt, entered: string | null): boolean | null {
    if (!prompt.answer || entered === null) return null;
    const move = parseUci(entered);
    return move ? isSameMove(prompt.position, move, prompt.answer) : false;
}

/** The lessons of `group` (all with `null`) whose position can be shown. */
function trainableLessons(
    items: readonly LessonTrainingItem[],
    group: string | null,
): LessonTrainingItem[] {
    return items.filter(
        (item) => (group === null || item.entry.group === group) && lessonPrompt(item) !== null,
    );
}

/**
 * The session queue for one group: lessons due now, the rated ones overdue first (earliest due
 * first), then the never-rated ones by creation. With `ahead`, every lesson in the same order.
 */
export function buildLessonQueue(
    items: readonly LessonTrainingItem[],
    group: string | null,
    now: number,
    ahead = false,
): string[] {
    const trainable = trainableLessons(items, group);
    const chosen = ahead
        ? trainable
        : trainable.filter((item) => item.review === null || lessonDueFrom(item.review) <= now);
    const rated = chosen
        .filter((item) => item.review !== null)
        .sort((a, b) => a.review!.due - b.review!.due || a.entry.id.localeCompare(b.entry.id));
    const unrated = chosen
        .filter((item) => item.review === null)
        .sort(
            (a, b) => a.entry.createdAt - b.entry.createdAt || a.entry.id.localeCompare(b.entry.id),
        );
    return [...rated, ...unrated].map((item) => item.entry.id);
}

/** The earliest due time among the rated lessons, of those later than `after` when it is given. */
export function earliestLessonDue(
    items: readonly LessonTrainingItem[],
    after = Number.NEGATIVE_INFINITY,
): number | null {
    let earliest: number | null = null;
    for (const { review } of items) {
        if (!review) continue;
        const due = lessonDueFrom(review);
        if (due <= after) continue;
        if (earliest === null || due < earliest) earliest = due;
    }
    return earliest;
}

export type LessonTrainingApi = {
    items: () => Promise<LessonTrainingItems>;
    record: (input: RecordLessonReviewInput, base: EditBase) => Promise<LessonReview>;
};

type Entry = {
    state: LessonTrainingSession;
    listeners: Set<() => void>;
    /** Identity of the newest load; an older load's answer is dropped. */
    load: symbol | null;
    /** Identity of the newest refresh; dropped when a rating changed the lessons meanwhile. */
    refresh: symbol | null;
    /** A refresh was put off, overtaken by a rating or failed; `present` makes up for it. */
    stale: boolean;
    /** Identity of the rating being saved. */
    save: symbol | null;
};

export function createLessonTrainingSessions(
    api: LessonTrainingApi,
    clock: () => number = Date.now,
) {
    const entries = new Map<string, Entry>();
    const ensure = (tabId: string) => {
        let entry = entries.get(tabId);
        if (!entry) {
            entry = {
                state: initialLessonSession(),
                listeners: new Set(),
                load: null,
                refresh: null,
                stale: false,
                save: null,
            };
            entries.set(tabId, entry);
        }
        return entry;
    };
    const publish = (entry: Entry, patch: Partial<LessonTrainingSession>) => {
        entry.state = { ...entry.state, ...patch };
        for (const listener of entry.listeners) listener();
    };
    const itemOf = (state: LessonTrainingSession, id: string | undefined) =>
        id === undefined ? undefined : state.items.find((item) => item.entry.id === id);
    const unreadable = (items: readonly LessonTrainingItem[]) =>
        items.filter((item) => lessonPrompt(item) === null).length;
    /**
     * Shows the queue's first lesson, or the state that explains why there is none, and starts the
     * refresh a stale session still owes.
     */
    const present = (
        tabId: string,
        entry: Entry,
        queue: string[],
        patch: Partial<LessonTrainingSession> = {},
    ) => {
        const state = { ...entry.state, ...patch };
        const group = effectiveLessonGroup(state);
        const trainable = trainableLessons(state.items, group);
        const phase: LessonTrainingPhase =
            queue.length > 0 ? "thinking" : trainable.length === 0 ? "empty" : "caughtUp";
        publish(entry, {
            ...patch,
            queue,
            phase,
            entered: null,
            treeStore: null,
            saving: false,
            saveError: null,
            nextDue: phase === "caughtUp" ? earliestLessonDue(trainable) : null,
        });
        if (entry.stale) void sessions.refresh(tabId, entry.state.requestedGroup);
    };

    const sessions = {
        get: (tabId: string) => entries.get(tabId)?.state,
        subscribe(tabId: string, listener: () => void) {
            const entry = ensure(tabId);
            entry.listeners.add(listener);
            return () => entry.listeners.delete(listener);
        },
        /** Releases the tab's session (tab closed, or it left lesson training). */
        remove(tabId: string) {
            entries.delete(tabId);
        },
        /** Loads every trainable lesson and starts the session for `group`. */
        async load(tabId: string, group: string | null) {
            const entry = ensure(tabId);
            const identity = Symbol("lesson training load");
            entry.load = identity;
            entry.refresh = null;
            entry.stale = false;
            entry.save = null;
            publish(entry, { ...initialLessonSession(), requestedGroup: group });
            try {
                const loaded = await api.items();
                if (entries.get(tabId) !== entry || entry.load !== identity) return;
                const base: Partial<LessonTrainingSession> = {
                    items: loaded.items,
                    groups: loaded.groups,
                    unreadable: unreadable(loaded.items),
                    requestedGroup: group,
                    rated: 0,
                    notice: null,
                };
                const effective = effectiveLessonGroup({
                    requestedGroup: group,
                    groups: loaded.groups,
                });
                present(tabId, entry, buildLessonQueue(loaded.items, effective, clock()), base);
            } catch (cause) {
                if (entries.get(tabId) !== entry || entry.load !== identity) return;
                publish(entry, { phase: "failed", loadError: notebookErrorCode(cause) });
            }
        },
        /**
         * Brings the session up to date with the notebook, the clock and the tab's group: the view
         * was entered again, a lesson became due, or the notebook changed. Lessons already queued
         * stay queued (one rated Again waits before it is due) and newly due ones join them. A
         * lesson with a committed move, revealed or being saved is left alone; the refresh follows
         * once the session moves on. The group choice itself applies at once.
         */
        async refresh(tabId: string, group: string | null) {
            const entry = ensure(tabId);
            if (entry.state.phase === "loading" || entry.state.phase === "failed")
                return sessions.load(tabId, group);
            if (entry.state.requestedGroup !== group) publish(entry, { requestedGroup: group });
            const answering = () =>
                entry.state.phase === "committed" || entry.state.phase === "revealed";
            if (answering()) {
                entry.stale = true;
                return;
            }
            const identity = Symbol("lesson training refresh");
            entry.refresh = identity;
            entry.stale = false;
            const live = () => entries.get(tabId) === entry && entry.refresh === identity;
            try {
                const { items, groups } = await api.items();
                if (!live()) return;
                entry.refresh = null;
                if (answering()) {
                    entry.stale = true;
                    return;
                }
                const effective = effectiveLessonGroup({
                    requestedGroup: entry.state.requestedGroup,
                    groups,
                });
                const trainable = new Set(
                    trainableLessons(items, effective).map((item) => item.entry.id),
                );
                const queue = new Set([
                    ...entry.state.queue.filter((id) => trainable.has(id)),
                    ...buildLessonQueue(items, effective, clock()),
                ]);
                present(tabId, entry, [...queue], {
                    items,
                    groups,
                    unreadable: unreadable(items),
                });
            } catch (cause) {
                if (!live()) return;
                entry.refresh = null;
                // A lesson on the board stays; the next one shown reads the notebook again.
                if (entry.state.queue.length > 0) entry.stale = true;
                else
                    publish(entry, {
                        phase: "failed",
                        loadError: notebookErrorCode(cause),
                        nextDue: null,
                    });
            }
        },
        /** Starts over with another group from the lessons already loaded. */
        chooseGroup(tabId: string, group: string | null) {
            const entry = entries.get(tabId);
            const { phase } = entry?.state ?? {};
            if (!entry || entry.state.saving || phase === "loading" || phase === "failed") return;
            entry.save = null;
            const effective = effectiveLessonGroup({
                requestedGroup: group,
                groups: entry.state.groups,
            });
            present(tabId, entry, buildLessonQueue(entry.state.items, effective, clock()), {
                requestedGroup: group,
                rated: 0,
                notice: null,
            });
        },
        /** Nothing is due: trains every lesson of the group, earliest due first. */
        trainAhead(tabId: string) {
            const entry = entries.get(tabId);
            if (!entry || entry.state.phase !== "caughtUp") return;
            present(
                tabId,
                entry,
                buildLessonQueue(
                    entry.state.items,
                    effectiveLessonGroup(entry.state),
                    clock(),
                    true,
                ),
                { notice: null },
            );
        },
        /** The one move the player commits to; refused once a move is entered. */
        enter(tabId: string, uci: string) {
            const entry = entries.get(tabId);
            if (!entry || entry.state.phase !== "thinking") return false;
            const item = itemOf(entry.state, entry.state.queue[0]);
            const prompt = item && lessonPrompt(item);
            const move = parseUci(uci);
            if (!prompt?.answer || !move || !prompt.position.isLegal(move)) return false;
            publish(entry, { phase: "committed", entered: uci, notice: null });
            return true;
        },
        /** Whether Reveal is available: after the move, or at once for a lesson without a line. */
        canReveal(state: LessonTrainingSession | undefined) {
            if (!state) return false;
            if (state.phase === "committed") return true;
            if (state.phase !== "thinking") return false;
            const item = itemOf(state, state.queue[0]);
            const prompt = item && lessonPrompt(item);
            return !!prompt && prompt.answer === null;
        },
        reveal(tabId: string) {
            const entry = entries.get(tabId);
            if (!entry || !sessions.canReveal(entry.state)) return;
            const item = itemOf(entry.state, entry.state.queue[0]);
            if (!item) return;
            const tree = buildLessonAnalysisTree(item.entry);
            let treeStore: TreeStore | null = null;
            if (tree) {
                treeStore = createTreeStore(undefined, tree);
                const prompt = lessonPrompt(item);
                const entered = entry.state.entered;
                if (prompt && entered !== null && sameAsLesson(prompt, entered) === false) {
                    const move = parseUci(entered);
                    if (move)
                        treeStore.getState().makeMove({ payload: move, changePosition: false });
                }
            }
            publish(entry, { phase: "revealed", treeStore, notice: null });
        },
        /**
         * Rates the revealed lesson and moves on. The new schedule is computed from the stored
         * one and saved with it as base; a conflict reloads the stored schedule and applies the
         * grade once more. Again puts the lesson back into this session.
         */
        async rate(tabId: string, grade: Grade) {
            const entry = entries.get(tabId);
            if (!entry || entry.state.phase !== "revealed" || entry.state.saving) return;
            const id = entry.state.queue[0];
            const item = itemOf(entry.state, id);
            if (id === undefined || !item) return;
            const identity = Symbol("lesson rating");
            entry.save = identity;
            publish(entry, { saving: true, saveError: null });
            const live = () => entries.get(tabId) === entry && entry.save === identity;
            const save = (review: LessonReview | null) => {
                // A clock stepped back behind the last rating would give ts-fsrs negative
                // elapsed days, which the notebook refuses; schedule from the later time.
                const now = new Date(Math.max(clock(), review?.lastReview ?? 0));
                const card = repeatCard(lessonCard(review, now), undefined, { now })[grade].card;
                const base: EditBase = review
                    ? { kind: "loaded", updatedAt: review.updatedAt }
                    : { kind: "nothing" };
                return api.record(lessonReviewInput(id, card), base);
            };
            const finish = (stored: LessonReview | null, notice: LessonTrainingNotice | null) => {
                entry.save = null;
                // A refresh still reading may answer with the schedule before this rating.
                if (entry.refresh !== null) entry.stale = true;
                entry.refresh = null;
                const items = stored
                    ? entry.state.items.map((candidate) =>
                          candidate.entry.id === id ? { ...candidate, review: stored } : candidate,
                      )
                    : entry.state.items.filter((candidate) => candidate.entry.id !== id);
                const rest = stored
                    ? entry.state.queue.slice(1)
                    : entry.state.queue.filter((candidate) => candidate !== id);
                const queue =
                    stored && grade === Rating.Again
                        ? [...rest.slice(0, LESSON_AGAIN_GAP), id, ...rest.slice(LESSON_AGAIN_GAP)]
                        : rest;
                present(tabId, entry, queue, {
                    items,
                    rated: entry.state.rated + (stored ? 1 : 0),
                    notice,
                });
            };
            try {
                let stored: LessonReview;
                try {
                    stored = await save(item.review);
                } catch (cause) {
                    if (notebookErrorCode(cause) !== "conflict" || !live()) throw cause;
                    const fresh = (await api.items()).items.find(
                        (candidate) => candidate.entry.id === id,
                    );
                    if (!live()) return;
                    if (!fresh) {
                        finish(null, "lessonGone");
                        return;
                    }
                    stored = await save(fresh.review);
                }
                if (!live()) return;
                finish(stored, null);
            } catch (cause) {
                if (!live()) return;
                const code = notebookErrorCode(cause);
                if (code === "notFound") {
                    finish(null, "lessonGone");
                    return;
                }
                entry.save = null;
                publish(entry, { saving: false, saveError: code });
            }
        },
        markEngineAutoStarted(tabId: string) {
            const entry = entries.get(tabId);
            if (entry) publish(entry, { engineAutoStarted: true });
        },
    };
    return sessions;
}

export const lessonTrainingSessions = createLessonTrainingSessions({
    items: () => tauri.notebookLessonTrainingItems(),
    record: (input, base) => tauri.notebookRecordLessonReview(input, base),
});

registerTabDisposer((tabId) => lessonTrainingSessions.remove(tabId));
