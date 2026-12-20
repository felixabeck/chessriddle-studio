/**
 * What preparations leave behind for next time. Kept out of `@/state/atoms`, which every start of
 * the app loads: only the preparation's own parts, loaded when they are shown, need these.
 */
import type { DefenceChoices } from "@/utils/preparationGraph";
import { documentPreferences } from "./atoms/rendererState";
import { rememberedDefencesSchema } from "./defenceChoices";
import { type SavedPreparation, savedPreparationsSchema } from "./savedPreparations";
import { createZodStorage } from "./utils";

/** The defences last chosen for any opponent: the start of a new preparation. */
export const preparationDefencesAtom = documentPreferences.atomWithStorage<DefenceChoices>(
    "preparation-defences",
    {},
    createZodStorage(rememberedDefencesSchema, localStorage),
);

/** Preparations the user trained, the most recently changed last. */
export const savedPreparationsAtom = documentPreferences.atomWithStorage<SavedPreparation[]>(
    "saved-preparations",
    [],
    createZodStorage(savedPreparationsSchema, localStorage),
);
