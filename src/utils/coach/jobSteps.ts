import type { CoachJob, JobPause, JobStepInput, JobStepReport } from "@/bindings";
import { CoachCommandError } from "@/platform/coach";
import { normalizeError, warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { type Atoms, NATIVE_READ_RESERVATION } from "@/state/aiTurnController";
import { fileWorkspaceAtom } from "@/state/atoms/directories";
import { coachWritesAtom } from "@/state/atoms/coachWrites";
import {
    changeCoachJob,
    type CoachJobActivity,
    readCoachJob,
    showCoachJob,
} from "@/state/coachJobs";
import { personalCoachNoticeAcceptedAtom } from "@/state/personalCoach";
import { servePersonalTools } from "@/state/personalToolOwner";
import { turnEngine } from "@/state/turnEngine";
import { REVIEW_RULES_VERSION } from "@/utils/gameReview";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { abortableWait } from "./retryWait";
import { loadTurnDatabases } from "./lookupDatabases";
import { type JobRunnerDeps, runCoachJob } from "./jobRunner";
import { coachRepertoireFiles } from "./personalToolHandlers";

function openWorkspace(atoms: Atoms): string | undefined {
    const workspace = atoms.get(fileWorkspaceAtom);
    return workspace ? fileWorkspaceKey(workspace) : undefined;
}

/** Why the player's settings do not let the job go on now. */
function mustPause(atoms: Atoms, job: CoachJob): JobPause | null {
    if (!atoms.get(personalCoachNoticeAcceptedAtom).includes(job.connection)) return "notice";
    if ((job.workspace ?? undefined) !== openWorkspace(atoms)) return "otherLibrary";
    return atoms.get(coachWritesAtom).gameComments ? null : "writesOff";
}

/**
 * Runs one step of `job` natively, serving the tools it asks this window for. `signal` gives the
 * step's reservation back, which ends the step.
 */
async function runStep(
    atoms: Atoms,
    job: CoachJob,
    position: number,
    signal: AbortSignal,
): Promise<JobStepReport> {
    const [{ lookup, reviewSources }, repertoireFiles, engine] = await Promise.all([
        loadTurnDatabases(atoms),
        coachRepertoireFiles(atoms.get(fileWorkspaceAtom)),
        turnEngine(atoms),
    ]);
    const stopped: JobStepReport = { outcome: { kind: "stopped" }, job };
    if (signal.aborted) return stopped;
    const turnId = crypto.randomUUID();
    const tools = await servePersonalTools(atoms, turnId);
    let giveBack: (() => void) | undefined;
    try {
        const ticket = await NATIVE_READ_RESERVATION.prepare();
        giveBack = () => void NATIVE_READ_RESERVATION.cancel(ticket).catch(() => undefined);
        // Aborted while it was reserved, or a setting changed during the preparation: nothing goes
        // out, and the runner sees the reason before the next step.
        if (signal.aborted || mustPause(atoms, job) !== null) {
            giveBack();
            return stopped;
        }
        signal.addEventListener("abort", giveBack, { once: true });
        const input: JobStepInput = {
            job: job.id,
            position,
            workspace: openWorkspace(atoms),
            writesGameComments: atoms.get(coachWritesAtom).gameComments,
            ...(engine ? { engine } : {}),
            rulesVersion: REVIEW_RULES_VERSION,
            ...(lookup ? { lookup } : {}),
            reviewSources,
            repertoireFiles,
        };
        const report = await tauri.coachJobStep(turnId, ticket, input);
        if (report.job) showCoachJob(atoms, report.job);
        return report;
    } catch (cause) {
        // Refused before the step took it over; giving back one it took is harmless.
        giveBack?.();
        throw cause;
    } finally {
        if (giveBack) signal.removeEventListener("abort", giveBack);
        tools.stop();
    }
}

/** Works through the job `id` in this window; see [`runCoachJob`](./jobRunner.ts). */
export function runCoachJobHere(
    atoms: Atoms,
    id: string,
    onActivity: (activity: CoachJobActivity) => void,
    signal: AbortSignal,
): Promise<void> {
    const deps: JobRunnerDeps = {
        readJob: () => readCoachJob(atoms),
        mustPause: (job) => mustPause(atoms, job),
        step: (job, position, stop) => runStep(atoms, job, position, stop),
        errorCode: (cause) => {
            if (cause instanceof CoachCommandError && cause.known) return cause.code;
            warnSafely(`Coach job: a step could not start: ${normalizeError(cause).message}`);
            return null;
        },
        pause: (job, reason) => changeCoachJob(atoms, job, { kind: "pause", reason }),
        onActivity,
        now: () => Date.now(),
        wait: abortableWait,
    };
    return runCoachJob(id, deps, signal);
}
