/** The Coach's job as this window shows and runs it. The job itself is stored natively. */
import { atom, type createStore } from "jotai";
import type { CoachJob, JobAction, ReviewSourceInput } from "@/bindings";
import { notebookErrorCode } from "@/platform/coach";
import { normalizeError, warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { loadTurnDatabases } from "@/utils/coach/lookupDatabases";
import { refreshAfterCoachUndo } from "./personalCoachTurns";

type Atoms = ReturnType<typeof createStore>;

/** The newest job as last read; `null` when there is none or the player hid it. */
export const coachJobAtom = atom<CoachJob | null>(null);

/** What the runner of this window does with the running job; memory only. */
export type CoachJobActivity =
    | "working"
    /** The AI service limits, is overloaded or cannot be reached. */
    | "retrying"
    /** Every item left is open with unsaved changes or needs the engine the player uses. */
    | "waiting"
    /** Another window works on the job. */
    | "otherWindow"
    /** The job could not be read or stored: the run ended until Resume. */
    | "failed";
export const coachJobActivityAtom = atom<{ job: string; activity: CoachJobActivity } | null>(null);

/** Bumped to start a run again that ended by itself. */
export const coachJobResumeAtom = atom(0);

/** What the undo of a job left, until the job runs again; `null` before one. */
export const coachJobUndoAtom = atom<{ job: string; skipped: number; failed: number } | null>(null);

let readToken = 0;

/** Reads the job again; a late answer of an older read changes nothing. */
export async function readCoachJob(atoms: Pick<Atoms, "set">): Promise<CoachJob | null> {
    const token = ++readToken;
    const job = await tauri.coachJob();
    if (token === readToken) atoms.set(coachJobAtom, job);
    return job;
}

/** Reads the job again for the line; a failure leaves what is shown and is only logged. */
export async function refreshCoachJob(atoms: Pick<Atoms, "set">): Promise<void> {
    await readCoachJob(atoms).catch((cause: unknown) =>
        warnSafely(`Coach job: it could not be read: ${normalizeError(cause).message}`),
    );
}

/** Shows the job as a step answered it, which is newer than every read still under way. */
export function showCoachJob(atoms: Pick<Atoms, "set">, job: CoachJob): void {
    readToken += 1;
    atoms.set(coachJobAtom, job);
}

/** Takes `action` on the job. An action its state no longer allows shows the job as it is. */
export async function changeCoachJob(atoms: Atoms, job: string, action: JobAction): Promise<void> {
    try {
        await tauri.coachJobChange(job, action);
    } catch (cause) {
        if (notebookErrorCode(cause) !== "conflict") throw cause;
    }
    await readCoachJob(atoms);
}

/** Undoes everything the job changed except what was edited since, and tells what was left. */
export async function undoCoachJob(atoms: Atoms, job: string): Promise<void> {
    let sources: ReviewSourceInput[] = [];
    try {
        ({ reviewSources: sources } = await loadTurnDatabases(atoms));
    } catch (cause) {
        // Chapters are undone without them; games of a database are then reported as failed.
        warnSafely(
            `Coach job: the game sources could not be read: ${normalizeError(cause).message}`,
        );
    }
    try {
        const { skipped, failed } = await tauri.coachJobUndo(job, sources);
        atoms.set(coachJobUndoAtom, { job, skipped, failed });
    } finally {
        // What was undone before a failure shows as well.
        refreshAfterCoachUndo(atoms);
        // The undo's own result stands, also when the job cannot be read after it.
        await refreshCoachJob(atoms);
    }
}
