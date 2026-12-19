import { normalizeError, warnSafely } from "@/platform/errors";
import type { PersonalToolOutcome } from "@/bindings";
import { tauri, tauriSubscriptions } from "@/platform/tauri";
import { answerPersonalTool } from "@/utils/coach/personalToolHandlers";
import type { Atoms } from "./aiTurnController";

/** The renderer-served tools of one running personal turn, until `stop`. */
export type PersonalToolOwner = { stop: () => void };

/**
 * Serves the Coach's repertoire, preparation, practice and review tools for `turnId` (step 18, G):
 * subscribes before the turn starts, answers each request of this turn with
 * `personal_tool_answer`, aborts a handler when native code cancels its call, and on `stop` (any
 * exit of the turn) aborts every handler still running and unsubscribes, so cleanup never
 * depends on the cancel event arriving.
 */
export async function servePersonalTools(
    atoms: Pick<Atoms, "get" | "set">,
    turnId: string,
): Promise<PersonalToolOwner> {
    const running = new Map<string, AbortController>();
    let stopped = false;
    const stopRequest = await tauriSubscriptions.personalToolRequest(({ payload }) => {
        if (stopped || payload.turn !== turnId || running.has(payload.call)) return;
        const controller = new AbortController();
        running.set(payload.call, controller);
        void answerPersonalTool(atoms, payload.request, controller.signal)
            .catch((cause: unknown): PersonalToolOutcome => {
                // A handler that throws still answers, so native code does not wait its deadline.
                warnSafely(
                    `personal Coach: the ${payload.request.kind} handler of call ${payload.call} (turn ${turnId}) failed: ${normalizeError(cause).message}`,
                );
                return { kind: "error", code: "unavailable" };
            })
            .then((outcome) =>
                controller.signal.aborted
                    ? undefined
                    : tauri.personalToolAnswer(turnId, payload.call, outcome),
            )
            .catch((cause: unknown) =>
                warnSafely(
                    `personal Coach: the ${payload.request.kind} answer of call ${payload.call} (turn ${turnId}) was refused: ${normalizeError(cause).message}`,
                ),
            )
            .finally(() => running.delete(payload.call));
    });
    let stopCancel: () => void;
    try {
        stopCancel = await tauriSubscriptions.personalToolCancel(({ payload }) => {
            if (payload.turn === turnId) running.get(payload.call)?.abort();
        });
    } catch (cause) {
        stopRequest();
        throw cause;
    }
    return {
        stop: () => {
            if (stopped) return;
            stopped = true;
            for (const controller of running.values()) controller.abort();
            running.clear();
            stopRequest();
            stopCancel();
        },
    };
}
