import { atom, type createStore } from "jotai";
import type { VoiceInput, VoiceInputError } from "@/bindings";
import { warn } from "@/platform/native";
import { tauri } from "@/platform/tauri";
import { recognizerOf, type SpeechCatalogEntry } from "@/utils/coach/speechCatalog";
import { speechCatalog, speechReadiness, stopReading, voiceQuestionIdsAtom } from "./coachReading";

/**
 * Asking the Coach by voice (coach voice, O9): one recording at a time, recognized on this
 * computer. The renderer mints the session id and drops every event of another id; the
 * recognized text goes into the composer and is never sent by itself.
 */

type Store = ReturnType<typeof createStore>;

export type VoiceInputStatus =
    | { kind: "idle" }
    /** Checking the downloads and opening the microphone; the first sound makes it `recording`. */
    | { kind: "starting"; sessionId: string }
    | { kind: "recording"; sessionId: string; level: number; startedAt: number }
    | { kind: "recognizing"; sessionId: string };

export type VoiceInputProblem =
    /** What must be downloaded first: the speech program, the recognizer or both. */
    | { kind: "needsDownload"; entries: SpeechCatalogEntry[] }
    /** The catalog has no speech program for this system. */
    | { kind: "noHelper" }
    | { kind: "failed"; error: VoiceInputError }
    /** A stop or cancel did not reach the recording, which ends by itself at its bound. */
    | { kind: "stopFailed" }
    /** The recording could not start at all. */
    | { kind: "unavailable"; message: string };

export const voiceInputAtom = atom<VoiceInputStatus>({ kind: "idle" });
export const voiceInputProblemAtom = atom<VoiceInputProblem | null>(null);

function sessionOf(status: VoiceInputStatus): string | null {
    return status.kind === "idle" ? null : status.sessionId;
}

/** The native start of the latest session. Stop and cancel follow it, never overtake it. */
let nativeStart: { sessionId: string; begun: Promise<unknown> } | null = null;

/**
 * Sends `command` for a session the native side knows; one that never reached it needs none. A
 * command that fails is sent once more, because a lost one leaves the microphone open until the
 * recording's own bound; when that fails too, the player is told.
 */
function afterNativeStart(
    store: Store,
    sessionId: string,
    command: () => Promise<unknown>,
    name: string,
): void {
    if (nativeStart?.sessionId !== sessionId) return;
    nativeStart.begun
        // A start that failed left nothing to address; `startVoiceInput` reports it.
        .then(
            () => command().catch(command),
            () => undefined,
        )
        .catch((error: unknown) => {
            warn(`voice input ${name} for ${sessionId} failed: ${String(error)}`);
            if (isCurrent(store, sessionId)) store.set(voiceInputAtom, { kind: "idle" });
            // A later session replaced this one natively, which ended its recording.
            if (nativeStart?.sessionId !== sessionId) return;
            store.set(voiceInputProblemAtom, { kind: "stopFailed" });
        });
}

const isCurrent = (store: Store, sessionId: string) =>
    sessionOf(store.get(voiceInputAtom)) === sessionId;

/**
 * Starts a recording once `listening`, the subscription to its events, stands; a reading that
 * runs stops. Problems are left in `voiceInputProblemAtom`.
 */
export async function startVoiceInput(store: Store, listening: Promise<unknown>): Promise<void> {
    if (store.get(voiceInputAtom).kind !== "idle") return;
    const sessionId = crypto.randomUUID();
    store.set(voiceInputAtom, { kind: "starting", sessionId });
    store.set(voiceInputProblemAtom, null);
    stopReading(store);
    const fail = (problem: VoiceInputProblem) => {
        if (!isCurrent(store, sessionId)) return;
        store.set(voiceInputAtom, { kind: "idle" });
        store.set(voiceInputProblemAtom, problem);
    };
    try {
        const [entries, installed] = await Promise.all([speechCatalog(), tauri.speechInstalled()]);
        if (!isCurrent(store, sessionId)) return;
        const recognizer = recognizerOf(entries);
        if (!recognizer) throw new Error("the speech catalog has no speech recognition");
        const readiness = speechReadiness(entries, installed, recognizer);
        if (readiness.kind !== "ready") return fail(readiness);
        const { helper } = readiness;
        // Without its events a recording could not be shown or stopped: it does not start.
        await listening;
        if (!isCurrent(store, sessionId)) return;
        const begun = tauri.voiceInputStart({
            sessionId,
            helper: { id: helper.id, sha256: helper.sha256 },
            helperVersion: helper.version,
            recognizer: { id: recognizer.id, sha256: recognizer.sha256 },
        });
        nativeStart = { sessionId, begun };
        // The new session ends the old one natively, so a stop that got lost no longer matters.
        store.set(voiceInputProblemAtom, null);
        await begun;
    } catch (error) {
        fail({
            kind: "unavailable",
            message: error instanceof Error ? error.message : String(error),
        });
    }
}

/** Ends the recording and has it recognized. */
export function stopVoiceInput(store: Store): void {
    const status = store.get(voiceInputAtom);
    if (status.kind !== "recording") return;
    store.set(voiceInputAtom, { kind: "recognizing", sessionId: status.sessionId });
    afterNativeStart(store, status.sessionId, () => tauri.voiceInputStop(status.sessionId), "stop");
}

/** Drops the recording or the recognition that runs, if any. */
export function cancelVoiceInput(store: Store): void {
    const status = store.get(voiceInputAtom);
    if (status.kind === "idle") return;
    store.set(voiceInputAtom, { kind: "idle" });
    afterNativeStart(
        store,
        status.sessionId,
        () => tauri.voiceInputCancel(status.sessionId),
        "cancel",
    );
}

/**
 * Applies a voice input event to the current session; events of other sessions are dropped.
 * Returns the recognized text when the session ended with one.
 */
export function applyVoiceInputEvent(store: Store, event: VoiceInput): string | null {
    const status = store.get(voiceInputAtom);
    if (sessionOf(status) !== event.sessionId) return null;
    const { kind } = event;
    if (kind.type === "level") {
        const { level } = kind;
        if (status.kind === "recording") store.set(voiceInputAtom, { ...status, level });
        else if (status.kind === "starting") {
            const { sessionId } = event;
            store.set(voiceInputAtom, {
                kind: "recording",
                sessionId,
                level,
                startedAt: Date.now(),
            });
        }
        return null;
    }
    if (kind.type === "recognizing") {
        store.set(voiceInputAtom, { kind: "recognizing", sessionId: event.sessionId });
        return null;
    }
    store.set(voiceInputAtom, { kind: "idle" });
    const { outcome } = kind;
    if (outcome.type === "text") return outcome.text;
    if (outcome.type === "failed") {
        store.set(voiceInputProblemAtom, { kind: "failed", error: outcome.error });
    }
    return null;
}

/**
 * Where recognized `text` goes in `draft`: at the selection, replacing what is selected, with a
 * space on each side where the draft has none. Returns the new draft and the cursor after the text.
 */
export function insertRecognized(
    draft: string,
    text: string,
    selection: { start: number; end: number } | null,
): { draft: string; cursor: number } {
    const start = Math.min(selection?.start ?? draft.length, draft.length);
    const end = Math.min(Math.max(selection?.end ?? start, start), draft.length);
    const before = draft.slice(0, start);
    const after = draft.slice(end);
    const lead = before !== "" && !/\s$/.test(before) ? " " : "";
    const trail = after !== "" && !/^\s/.test(after) ? " " : "";
    const inserted = `${lead}${text}${trail}`;
    return { draft: before + inserted + after, cursor: before.length + lead.length + text.length };
}

/** Questions sent with recognized text, waiting for their turn to name its question id. */
export const pendingVoiceQuestionsAtom = atom<readonly string[]>([]);
/** A question is waited for at most this long in a row of voice questions. */
const PENDING_LIMIT = 5;

/** `question` was sent while its draft held recognized text: its turn counts as asked by voice. */
export function markAskedByVoice(store: Store, question: string): void {
    store.set(pendingVoiceQuestionsAtom, (pending) => [...pending, question].slice(-PENDING_LIMIT));
}

/** A turn started for `question`: when it was asked by voice, its question id is remembered. */
export function claimVoiceQuestion(store: Store, question: string, questionId: string): void {
    const pending = store.get(pendingVoiceQuestionsAtom);
    // Questions that waited together go out as one, a blank line between them.
    const holds = (part: string) => `\n\n${question}\n\n`.includes(`\n\n${part}\n\n`);
    const rest = pending.filter((asked) => !holds(asked));
    if (rest.length === pending.length) return;
    store.set(pendingVoiceQuestionsAtom, rest);
    store.set(voiceQuestionIdsAtom, (ids) => new Set([...ids, questionId]));
}
