import type { EngineLog, EngineTerminalEntry, EngineTerminalSnapshot } from "@/bindings";
import type { TFunction } from "i18next";
import { normalizeError } from "@/platform/errors";

/** What Studio itself saw: the command left unanswered, else the exit signal or code. */
function observedEnding(t: TFunction, snapshot: EngineTerminalSnapshot): string | null {
    // An exit after a timeout only follows Studio's own request to quit.
    if (snapshot.unansweredCommand)
        return t("Board.Analysis.EngineNoAnswer", { command: snapshot.unansweredCommand });
    if (snapshot.exitStatus?.signal != null)
        return t("Board.Analysis.EngineExitSignal", { signal: snapshot.exitStatus.signal });
    if (snapshot.exitStatus?.code != null)
        return t("Board.Analysis.EngineExitCode", { code: snapshot.exitStatus.code });
    return null;
}

/** The native snapshot is already safe. Render its text without interpreting markup. */
export function engineFailureMessage(
    t: TFunction,
    snapshot?: EngineTerminalSnapshot,
    message = "",
    cleanupFailed = false,
): string {
    if (cleanupFailed)
        return `${engineFailureMessage(t, snapshot, message)} ${t("Board.Analysis.EngineCleanupFailed")}`;
    if (!snapshot) return message.trim() ? message : t("Board.Analysis.EngineDisconnected");
    const ending = observedEnding(t, snapshot);
    if (snapshot.reason) return ending ? `${snapshot.reason} (${ending})` : snapshot.reason;
    if (ending) return ending;
    if (snapshot.kind === "protocol-failure") return t("Board.Analysis.EngineProtocolFailure");
    if (snapshot.kind === "process-exit") return t("Board.Analysis.EngineExited");
    return t("Board.Analysis.EngineDisconnected");
}

export function engineTerminalLogs(t: TFunction, entries: EngineTerminalEntry[]): EngineLog[] {
    return entries.map((entry) => ({
        type: "engine",
        value: entry.type === "truncated" ? t("Engines.Logs.TerminalTruncated") : entry.value,
    }));
}

export function reportEngineFailure(t: TFunction, cause: unknown): unknown {
    const failure = normalizeError(cause);
    return failure.engineFailure || failure.backendCategory === "engine-failure"
        ? {
              ...failure,
              message: engineFailureMessage(
                  t,
                  failure.engineFailure,
                  failure.message,
                  failure.backendCategory === "operation-and-cleanup",
              ),
          }
        : cause;
}
