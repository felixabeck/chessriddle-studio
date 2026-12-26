import { getDefaultStore } from "jotai";
import i18n from "@/i18n";
import { isErrorReported } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { withPickedProgram, type LocalEngine, type PickedEngineProgram } from "@/utils/engines";
import {
    engineRetryFamily,
    enginesAtom,
    engineTerminalFamily,
    gamePlayer1SettingsAtom,
    gamePlayer2SettingsAtom,
} from "./atoms";
import { upgradeOpponentEngine } from "./opponentSettings";

/**
 * Gives an engine a program the user picked. The record is saved first; only then does the old
 * program stop, so a refused save leaves the engine as it was. The copies in the Play settings
 * follow, whichever program they still name.
 *
 * Resolves to false when the engine was removed meanwhile or the save was refused. A refused save
 * is reported by the owner storage.
 */
export async function changeEngineProgram(
    engineId: string,
    picked: PickedEngineProgram,
    store = getDefaultStore(),
): Promise<boolean> {
    let previous: LocalEngine | undefined;
    let changed: LocalEngine | undefined;
    const receipt = await store.set(enginesAtom, async (engines) => {
        const target = engines.find((engine) => engine.id === engineId);
        if (target?.type !== "local") return engines;
        // An open analysis asks for the new program as soon as the record names it.
        await tauri.admitEngineBinary(engineId, picked.handle);
        const next = withPickedProgram(target, picked);
        previous = target;
        changed = next;
        return engines.map((engine) => (engine === target ? next : engine));
    });
    if (!receipt.saved || !previous || !changed) return false;
    const { name } = changed;
    // Neither step may keep the other from running: a program that does not stop is no reason to
    // leave Play with the old one.
    const steps = await Promise.allSettled([
        tauri.retireEngineBinary(engineId, previous.handle, picked.handle),
        ...[gamePlayer1SettingsAtom, gamePlayer2SettingsAtom].map(async (owner) => {
            const saved = await store.set(owner, (opponent) =>
                upgradeOpponentEngine(opponent, engineId, name, picked.config, (engine) =>
                    withPickedProgram(engine, picked),
                ),
            );
            if (!saved.saved)
                throw saved.error ?? new Error(i18n.t("Engines.Upgrade.SnapshotSaveError"));
        }),
    ]);
    retryFailedAnalyses(engineId, store);
    const failures = steps.flatMap((step) => (step.status === "rejected" ? [step.reason] : []));
    const unreported = failures.filter((failure) => !isErrorReported(failure));
    if (unreported.length > 1) throw new AggregateError(unreported);
    if (failures.length > 0) throw unreported[0] ?? failures[0];
    return true;
}

/**
 * An analysis restarts by itself when its engine gets another program, but not when the user picks
 * the same file again, for example after its drive was reconnected.
 */
function retryFailedAnalyses(engineId: string, store: ReturnType<typeof getDefaultStore>) {
    for (const param of [...engineTerminalFamily.getParams()]) {
        if (param.engine !== engineId) continue;
        if (store.get(engineTerminalFamily(param))?.type === "failed")
            store.set(engineRetryFamily(param), (retry) => retry + 1);
    }
}
