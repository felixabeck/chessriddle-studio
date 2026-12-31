import type { createStore } from "jotai";
import type { PersonalEngineInput } from "@/bindings";
import { normalizeEngineOptions } from "@/components/engines/engineOptions";
import { enginesAtom } from "./atoms/engineOwners";
import { coachEngineAtom, effectiveCoachEngine } from "./coach";

/**
 * The engine of a question without a board, once the list of engines has been read; `undefined`
 * without one the Coach can run, also when the list cannot be read.
 */
export async function turnEngine(
    atoms: Pick<ReturnType<typeof createStore>, "get">,
): Promise<PersonalEngineInput | undefined> {
    const engines = await atoms.get(enginesAtom.settled);
    const engine = effectiveCoachEngine(engines, atoms.get(coachEngineAtom));
    return engine
        ? {
              engine: engine.handle,
              engineId: engine.id,
              uciOptions: normalizeEngineOptions(engine.settings ?? []),
          }
        : undefined;
}
