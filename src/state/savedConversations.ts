import { atom } from "jotai";
import { z } from "zod";
import i18n from "@/i18n";
import type {
    PersonalSegment,
    SavedConversationEntry,
    SavedConversationError,
    SavedConversationSummary,
} from "@/bindings";
import {
    FEEDBACK_MAX_MESSAGE,
    FEEDBACK_MIN_MESSAGE,
} from "@/components/feedback/openFeedbackContext";
import { isCoachError, savedConversationErrorCode } from "@/platform/coach";
import { logFailureSafely, safeFailureContext } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { charCount } from "@/utils/coach/charCount";
import { TRAINING_ACTIVITIES } from "@/utils/coach/trainingActivity";
import { type Atoms, MAX_CHAT_PICTURES } from "./aiTurnController";
import {
    type PersonalAnswerMessage,
    type PersonalConversation,
    type PersonalMessage,
    personalConversationAtom,
    personalRunningTurnAtom,
} from "./personalCoach";
import {
    loadPersonalTurnChanges,
    personalConversationIfLeft,
    startNewPersonalConversation,
} from "./personalCoachTurns";

/**
 * Saved Coach conversations (2026-12-15): the window's conversation is kept in the native store
 * `coach/conversations.db3` (`src-tauri/src/coach/saved_conversations.rs`) whenever what it holds
 * changes, and earlier conversations can be resumed, named or deleted.
 *
 * What is stored is a projection of the conversation: picture data is left out (a question keeps
 * its count), an answer's notebook changes are left out (resuming reads them again by its turn id)
 * and so is the transient "adding" mark of a task proposal. A save runs only when that projection
 * differs from the last one saved or read for the conversation, so reading, resuming and reloading
 * changes never write and never move a conversation's time. A conversation left while an answer
 * runs keeps the question and the text so far. A save that fails stays in memory and is tried again
 * with the next save, when a conversation is left and before quitting. Every save, rename, delete
 * and list read of the window runs through one queue, in order.
 */

/** Characters a title keeps of the first question, and a name of the user's own may have. */
export const MAX_TITLE_CHARS = 120;
/** The native body bound (`MAX_BODY_BYTES`), less room for the envelope. */
export const MAX_STORED_BODY_BYTES = 1024 * 1024 - 1024;
/** Conversations kept in memory at most while they cannot be saved; the oldest goes first. */
export const MAX_WAITING_SAVES = 20;
const TRUNCATION_MARK = " […]";

const gameLinkSchema = z.object({
    sourceId: z.string(),
    contentId: z.string(),
    rowNumberHint: z.number(),
    players: z.string(),
    dateKey: z.string().nullable(),
    // Absent in conversations saved before links carried it.
    analysisKey: z.string().nullable().default(null),
});

// Absent in conversations saved before 2026-12-19, when moves and lines were the board's only.
const answerGameSchema = z
    .object({ game: gameLinkSchema, orientation: z.enum(["white", "black"]) })
    .nullable()
    .optional();

const feedbackSchema = z.object({
    feedbackType: z.enum(["bug", "suggestion", "praise", "other"]),
    text: z.string(),
    message: z.string().refine((message) => {
        const chars = charCount(message);
        return chars >= FEEDBACK_MIN_MESSAGE && chars <= FEEDBACK_MAX_MESSAGE;
    }),
    answer: z.enum(["sent", "declined"]).optional(),
});

const segmentSchema = z.discriminatedUnion("type", [
    z.object({ type: z.literal("text"), text: z.string() }),
    z.object({
        type: z.literal("line"),
        san: z.array(z.string()),
        uci: z.array(z.string()),
        // Absent before 2026-12-16, when every line started from the answer's own position.
        startFen: z.string().nullable().default(null),
        game: answerGameSchema,
        atFen: z.string().nullable().optional(),
    }),
    z.object({ type: z.literal("game"), game: gameLinkSchema }),
    z.object({
        type: z.literal("puzzle"),
        puzzle: z.object({ session: z.string(), attempt: z.number(), puzzleId: z.number() }),
    }),
    z.object({
        type: z.literal("repertoire"),
        link: z.object({
            fileKey: z.string(),
            fileName: z.string(),
            chapter: z
                .object({
                    number: z.number(),
                    title: z.string(),
                    line: z.array(z.string()),
                    path: z.array(z.number().int().nonnegative()),
                    halfMoves: z.number(),
                    fen: z.string(),
                    orientation: z.enum(["white", "black"]),
                })
                .nullable(),
        }),
    }),
    z.object({
        type: z.literal("studio"),
        link: z.object({ target: z.string(), label: z.string() }),
    }),
    z.object({
        type: z.literal("gameMove"),
        halfMoves: z.number(),
        san: z.string(),
        // Absent before 2026-12-16: the move previews without its highlight.
        startFen: z.string().nullable().default(null),
        fen: z.string(),
        game: answerGameSchema,
    }),
]);

/** Every kind of segment has its schema: one without would make its conversation unreadable. */
type UnstoredSegment = Exclude<PersonalSegment["type"], z.infer<typeof segmentSchema>["type"]>;
const _everySegmentIsStored: [UnstoredSegment] extends [never] ? true : UnstoredSegment = true;

const planProposalSchema = z.object({
    goal: z.string(),
    note: z.string(),
    areas: z.array(
        z.object({
            name: z.string(),
            weeklyTargetMinutes: z.number().nullable(),
            // Absent before 2026-12-27.
            activities: z.array(z.enum(TRAINING_ACTIVITIES)).default([]),
        }),
    ),
    weeklyQuestions: z.array(z.string()),
    monthlyQuestions: z.array(z.string()),
});

const tasksProposalSchema = z.object({
    reason: z.string(),
    tasks: z.array(
        z.object({
            date: z.string(),
            title: z.string(),
            minutes: z.number().nullable(),
            areaId: z.string().nullable(),
            areaName: z.string().nullable(),
            materialId: z.string().nullable(),
            materialTitle: z.string().nullable(),
            // #21: the trainer a proposed task names; a conversation saved before has none.
            activity: z.enum(TRAINING_ACTIVITIES).nullable().default(null),
            // Absent in conversations saved before a task could ask for a number of games.
            games: z.number().int().positive().nullable().default(null),
        }),
    ),
    // Absent while every task is kept, and in conversations saved before 2026-12-29.
    unticked: z.array(z.number().int().nonnegative()).optional(),
    added: z.object({ count: z.number(), firstDay: z.string() }).optional(),
});

const userSchema = z.object({
    id: z.string().min(1),
    role: z.literal("user"),
    text: z.string(),
    /** How many pictures came with the question; their data is never stored. */
    pictures: z.number().int().min(0).max(MAX_CHAT_PICTURES).optional(),
});

const answerSchema = z.object({
    id: z.string().min(1),
    role: z.literal("assistant"),
    text: z.string(),
    state: z.enum(["completed", "cancelled", "failed"]),
    error: z.custom<NonNullable<PersonalAnswerMessage["error"]>>(isCoachError).optional(),
    model: z.string().optional(),
    turnId: z.string().optional(),
    planProposal: planProposalSchema.nullable().optional(),
    segments: z.array(segmentSchema).optional(),
    board: z
        .object({
            failedLines: z.number().optional(),
            fen: z.string(),
            path: z.array(z.number().int().nonnegative()),
            tab: z.string().optional(),
            origin: z.string().optional(),
            game: answerGameSchema,
        })
        .optional(),
    tasksProposal: tasksProposalSchema.optional(),
    feedback: feedbackSchema.optional(),
});

const storedSchema = z.object({
    version: z.literal(1),
    id: z.string().uuid(),
    messages: z.array(z.discriminatedUnion("role", [userSchema, answerSchema])),
});

type StoredConversation = z.infer<typeof storedSchema>;
type StoredMessage = StoredConversation["messages"][number];

function storedMessage(message: PersonalMessage): StoredMessage {
    if (message.role === "user") {
        const pictures = message.pictures?.length ?? 0;
        return {
            id: message.id,
            role: "user",
            text: message.text,
            ...(pictures > 0 ? { pictures } : {}),
        };
    }
    const { changes: _changes, tasksProposal, ...rest } = message;
    if (!tasksProposal) return rest;
    const { adding: _adding, ...proposal } = tasksProposal;
    return { ...rest, tasksProposal: proposal };
}

function utf8Bytes(text: string): number {
    return new TextEncoder().encode(text).length;
}

/** At most `length` UTF-16 units of `text`, never ending inside a surrogate pair. */
function start(text: string, length: number): string {
    return text.slice(0, length).replace(/[\uD800-\uDBFF]$/, "");
}

function cut(text: string, length: number): string {
    return text.length <= length ? text : start(text, length) + TRUNCATION_MARK;
}

/** A message reduced to its words, cut to `length` characters (an answer loses its parts). */
function shortened(message: StoredMessage, length: number): StoredMessage {
    if (message.role === "user") return { ...message, text: cut(message.text, length) };
    return {
        id: message.id,
        role: "assistant",
        state: message.state,
        text: cut(message.text, length),
        ...(message.segments
            ? { segments: [{ type: "text", text: cut(message.text, length) }] }
            : {}),
    };
}

/**
 * The body saved for `conversation`, within the native bound: the oldest messages go first, and a
 * newest message too large on its own is cut, with a mark. `null` without messages.
 */
export function storedBody(conversation: PersonalConversation): string | null {
    let messages = conversation.messages.map(storedMessage);
    if (messages.length === 0) return null;
    const body = () => JSON.stringify({ version: 1, id: conversation.id, messages });
    while (messages.length > 1 && utf8Bytes(body()) > MAX_STORED_BODY_BYTES) {
        messages = messages.slice(1);
    }
    let length = MAX_STORED_BODY_BYTES;
    while (utf8Bytes(body()) > MAX_STORED_BODY_BYTES && length > 0) {
        length = Math.floor(length / 2);
        messages = [shortened(messages[0], length)];
    }
    return body();
}

/** Text on one line: control characters become spaces, as the native store refuses them. */
function oneLine(text: string): string {
    return text.replace(/[\s\p{Cc}]+/gu, " ").trim();
}

/** What the list calls a conversation: the name the user gave it, else its title. */
export function conversationLabel(conversation: SavedConversationEntry): string {
    return conversation.name ?? conversation.title;
}

/**
 * The title of a saved conversation: its first question with words, on one line, shortened; while
 * every question is pictures alone, a fixed name. `null` without a question.
 */
export function conversationTitle(conversation: PersonalConversation): string | null {
    let picturesAlone = false;
    for (const message of conversation.messages) {
        if (message.role !== "user") continue;
        const text = oneLine(message.text);
        if (text) {
            return text.length <= MAX_TITLE_CHARS ? text : `${start(text, MAX_TITLE_CHARS - 1)}…`;
        }
        picturesAlone ||= (message.pictures?.length ?? 0) > 0;
    }
    return picturesAlone ? i18n.t("Coach.Conversations.PictureTitle") : null;
}

/** A stored body read back, or `null` when it is not a conversation this version can show. */
export function readStoredConversation(body: string): PersonalConversation | null {
    let parsed: unknown;
    try {
        parsed = JSON.parse(body);
    } catch {
        return null;
    }
    const stored = storedSchema.safeParse(parsed);
    if (!stored.success) return null;
    const messages = stored.data.messages.map((message): PersonalMessage => {
        if (message.role === "assistant") return message as PersonalAnswerMessage;
        const { pictures, ...user } = message;
        return pictures ? { ...user, pictures: Array<null>(pictures).fill(null) } : user;
    });
    return { id: stored.data.id, messages };
}

// ---------------------------------------------------------------------------------------------
// The window's queue and saver
// ---------------------------------------------------------------------------------------------

/** The last body saved or read per conversation id: a save runs only when the body differs. */
const lastBodies = new Map<string, string>();
/** The first time each conversation of this window was saved, for its summary. */
const createdAt = new Map<string, number>();
/** Conversations deleted in this window: no later save of the window brings one back. */
const deleted = new Set<string>();
/** Conversations whose newest body is not stored yet: queued, or refused and tried again. */
const waiting = new Map<string, { summary: SavedConversationSummary; body: string }>();
/** The conversation the saver saw last, to notice that it was left. */
let watchedId: string | null = null;
let queue: Promise<unknown> = Promise.resolve();
/** A pass over `waiting` is queued and has not begun: it takes whatever joins until then. */
let storeQueued = false;
/** Bumped by every resume: a newer resume makes an older read change nothing. */
let generation = 0;
let startupResumeTried = false;

function enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = queue.then(work, work);
    queue = run.catch(() => undefined);
    return run;
}

/** Why a conversation is not saved, shown as one line in the panel until every one is. */
export const savedConversationSaveErrorAtom = atom<SavedConversationError | null>(null);

export type SavedConversationList =
    | { status: "idle" }
    | { status: "loading" }
    | { status: "loaded"; conversations: SavedConversationEntry[] }
    | { status: "failed"; code: SavedConversationError };

export const savedConversationListAtom = atom<SavedConversationList>({ status: "idle" });

/** Why the last resume failed, shown as a line in the list. */
export const savedConversationResumeErrorAtom = atom<SavedConversationError | "unreadable" | null>(
    null,
);

/** Ids of saved conversations whose body this version cannot show: offered for deletion only. */
export const unreadableConversationsAtom = atom<ReadonlySet<string>>(new Set<string>());

function logFailure(operation: string, cause: unknown, id?: string) {
    const primaryFailure = safeFailureContext(cause);
    void logFailureSafely(
        `Saved Coach conversations: ${operation}${id ? ` of ${id}` : ""} failed: ${primaryFailure.message}`,
        { operation: `saved-conversations-${operation}`, primaryFailure },
        "saved-conversations",
    );
}

/** Stores every waiting conversation, oldest first; the warning stays while one is refused. */
async function storeWaiting(atoms: Atoms): Promise<void> {
    let failure: SavedConversationError | null = null;
    for (const save of [...waiting.values()]) {
        const { summary, body } = save;
        // Deleted, or replaced by a newer body with its own turn in the queue.
        if (waiting.get(summary.id) !== save) continue;
        try {
            await tauri.coachConversationSave(summary, body);
            if (waiting.get(summary.id) === save) waiting.delete(summary.id);
        } catch (cause) {
            // Also saved again with the next change: the body that failed is not "last saved".
            if (lastBodies.get(summary.id) === body) lastBodies.delete(summary.id);
            failure = savedConversationErrorCode(cause);
            if (failure !== "unavailable") logFailure("save", cause, summary.id);
        }
    }
    atoms.set(savedConversationSaveErrorAtom, failure);
}

/** Queues one pass over the waiting conversations, unless one is queued already. */
function queueStore(atoms: Atoms): void {
    if (storeQueued) return;
    storeQueued = true;
    void enqueue(() => {
        storeQueued = false;
        return storeWaiting(atoms);
    });
}

/** Queues a save of `conversation` when its stored projection changed. */
function queueSave(atoms: Atoms, conversation: PersonalConversation): void {
    if (deleted.has(conversation.id)) return;
    const body = storedBody(conversation);
    const title = conversationTitle(conversation);
    if (body === null || title === null || lastBodies.get(conversation.id) === body) return;
    lastBodies.set(conversation.id, body);
    const now = Date.now();
    if (!createdAt.has(conversation.id)) createdAt.set(conversation.id, now);
    const summary: SavedConversationSummary = {
        id: conversation.id,
        title,
        createdAt: createdAt.get(conversation.id) ?? now,
        updatedAt: Math.max(now, createdAt.get(conversation.id) ?? now),
        messages: conversation.messages.length,
    };
    // Taken out first, so the newest is last and the bound drops the oldest.
    waiting.delete(conversation.id);
    waiting.set(conversation.id, { summary, body });
    if (waiting.size > MAX_WAITING_SAVES) waiting.delete([...waiting.keys()][0]);
    queueStore(atoms);
}

function saveIfChanged(atoms: Atoms): void {
    const running = atoms.get(personalRunningTurnAtom);
    const conversation = atoms.get(personalConversationAtom);
    const left = watchedId !== null && watchedId !== conversation.id;
    watchedId = conversation.id;
    // Leaving a conversation tries again what could not be saved.
    if (left && atoms.get(savedConversationSaveErrorAtom) !== null) queueStore(atoms);
    // While its answer is still coming, the open conversation is saved once that has settled.
    if (running && !running.orphaned) return;
    queueSave(atoms, conversation);
}

/**
 * Starts the window's saver: it watches the conversation and the running turn, and saves when the
 * stored projection changed. Returns the unsubscribe.
 */
export function startSavedConversationSaver(atoms: Atoms): () => void {
    const offConversation = atoms.sub(personalConversationAtom, () => saveIfChanged(atoms));
    const offRunning = atoms.sub(personalRunningTurnAtom, () => saveIfChanged(atoms));
    saveIfChanged(atoms);
    return () => {
        offConversation();
        offRunning();
    };
}

/**
 * Saves what quitting would lose: a question that is still being answered, with the text so far,
 * and what could not be saved before. The quit gate bounds the wait.
 */
export async function drainSavedConversations(atoms: Atoms): Promise<void> {
    const unfinished = personalConversationIfLeft(atoms);
    if (unfinished) queueSave(atoms, unfinished);
    if (atoms.get(savedConversationSaveErrorAtom) !== null) queueStore(atoms);
    await queue;
}

/** Reads the list of saved conversations, after the queued saves. */
export function refreshSavedConversations(atoms: Atoms): Promise<void> {
    if (atoms.get(savedConversationListAtom).status !== "loaded") {
        atoms.set(savedConversationListAtom, { status: "loading" });
    }
    return enqueue(async () => {
        try {
            const conversations = await tauri.coachConversationsList();
            atoms.set(savedConversationListAtom, { status: "loaded", conversations });
        } catch (cause) {
            const code = savedConversationErrorCode(cause);
            atoms.set(savedConversationListAtom, { status: "failed", code });
            if (code !== "unavailable") logFailure("list", cause);
        }
    });
}

/** Reads and checks a saved conversation after the queued saves; the error code or `unreadable`. */
async function readConversation(
    id: string,
): Promise<PersonalConversation | SavedConversationError | "unreadable"> {
    return enqueue(async () => {
        try {
            // A body that could not be saved is newer than the stored one.
            const body = waiting.get(id)?.body ?? (await tauri.coachConversationRead(id));
            const conversation = readStoredConversation(body);
            if (conversation?.id === id) return conversation;
        } catch (cause) {
            const code = savedConversationErrorCode(cause);
            if (code !== "unavailable" && code !== "notFound") logFailure("read", cause, id);
            return code;
        }
        logFailure("read", new Error("the stored body is not a conversation"), id);
        return "unreadable";
    });
}

/** Makes a read conversation the window's one, reloading the notebook changes of its answers. */
function install(atoms: Atoms, conversation: PersonalConversation): void {
    // What the saver would write now, not the text read: checking it reorders an answer's fields.
    const body = storedBody(conversation);
    if (body !== null) lastBodies.set(conversation.id, body);
    startNewPersonalConversation(atoms);
    atoms.set(personalConversationAtom, conversation);
    for (const message of conversation.messages) {
        if (message.role === "assistant" && message.turnId) {
            void loadPersonalTurnChanges(atoms, message.id, message.turnId);
        }
    }
}

/**
 * Resumes saved conversation `id`. The body is read and checked first; only then does the window
 * leave its current conversation (as New conversation does). A failed or unreadable read leaves
 * the current conversation as it is and says so in the list. A later resume, or another
 * conversation in the window by the time the read ends, makes the read change nothing.
 */
export async function resumeSavedConversation(atoms: Atoms, id: string): Promise<void> {
    const mine = ++generation;
    const before = atoms.get(personalConversationAtom).id;
    atoms.set(savedConversationResumeErrorAtom, null);
    // Choosing the open conversation stays on it; an earlier resume still reading is dropped.
    if (id === before) return;
    const read = await readConversation(id);
    // Another resume or New conversation since: this read changes nothing.
    if (mine !== generation || atoms.get(personalConversationAtom).id !== before) return;
    if (typeof read === "string") {
        atoms.set(savedConversationResumeErrorAtom, read);
        if (read === "unreadable") {
            atoms.set(unreadableConversationsAtom, (ids) => new Set([...ids, id]));
        }
        return;
    }
    install(atoms, read);
}

/**
 * Names saved conversation `id`, after the queued saves; an empty name, or the title itself, gives
 * it its title back. The list changes only when the store confirms; a failure rejects with it.
 */
export function renameSavedConversation(
    atoms: Atoms,
    { id, title }: SavedConversationEntry,
    input: string,
): Promise<void> {
    const text = oneLine(input);
    const name = text === "" || text === title ? null : text;
    return enqueue(async () => {
        try {
            await tauri.coachConversationRename(id, name);
        } catch (cause) {
            const code = savedConversationErrorCode(cause);
            if (code !== "unavailable" && code !== "notFound") logFailure("rename", cause, id);
            throw cause;
        }
        const list = atoms.get(savedConversationListAtom);
        if (list.status === "loaded") {
            atoms.set(savedConversationListAtom, {
                status: "loaded",
                conversations: list.conversations.map((item) =>
                    item.id === id ? { ...item, name } : item,
                ),
            });
        }
    });
}

/**
 * Deletes saved conversation `id`, after the queued saves. Only when the store confirms is it
 * marked deleted in this window (dropping its later saves) and, when it is the current one, a new
 * conversation started. A failed delete keeps the row and the conversation and rejects, so the
 * confirmation that asked stays open and says so.
 */
export function deleteSavedConversation(atoms: Atoms, id: string): Promise<void> {
    return enqueue(async () => {
        try {
            await tauri.coachConversationDelete(id);
        } catch (cause) {
            if (savedConversationErrorCode(cause) !== "unavailable")
                logFailure("delete", cause, id);
            throw cause;
        }
        deleted.add(id);
        lastBodies.delete(id);
        waiting.delete(id);
        if (waiting.size === 0) atoms.set(savedConversationSaveErrorAtom, null);
        atoms.set(unreadableConversationsAtom, (ids) => {
            if (!ids.has(id)) return ids;
            const next = new Set(ids);
            next.delete(id);
            return next;
        });
        const list = atoms.get(savedConversationListAtom);
        if (list.status === "loaded") {
            atoms.set(savedConversationListAtom, {
                status: "loaded",
                conversations: list.conversations.filter((item) => item.id !== id),
            });
        }
        if (atoms.get(personalConversationAtom).id === id) startNewPersonalConversation(atoms);
    });
}

/**
 * At the start of a window, once: the most recently changed saved conversation becomes the
 * window's conversation, if the window still holds the empty one it started with, no turn ran and
 * nothing was resumed meanwhile. A failed list or read, an unreadable body or an unavailable store
 * leave the empty conversation.
 */
export async function resumeNewestAtStart(atoms: Atoms): Promise<void> {
    if (startupResumeTried) return;
    startupResumeTried = true;
    const initial = atoms.get(personalConversationAtom);
    const mine = generation;
    // Nothing resumed, sent or started since the window began.
    const untouched = () =>
        mine === generation &&
        atoms.get(personalConversationAtom) === initial &&
        initial.messages.length === 0 &&
        atoms.get(personalRunningTurnAtom) === null;
    if (!untouched()) return;
    let newest: SavedConversationEntry | undefined;
    try {
        newest = (await enqueue(() => tauri.coachConversationsList()))[0];
    } catch (cause) {
        const code = savedConversationErrorCode(cause);
        if (code !== "unavailable") logFailure("list at start", cause);
        return;
    }
    if (!newest || !untouched()) return;
    const read = await readConversation(newest.id);
    if (typeof read === "string" || !untouched()) return;
    install(atoms, read);
}

/** Test seam: forgets the window's queue, bodies and marks. */
export function resetSavedConversationsForTests(): void {
    lastBodies.clear();
    createdAt.clear();
    deleted.clear();
    waiting.clear();
    watchedId = null;
    queue = Promise.resolve();
    storeQueued = false;
    generation = 0;
    startupResumeTried = false;
}
