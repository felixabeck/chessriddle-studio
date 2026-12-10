/** Hydrated preference: what the Coach may write on its own (area 1: game notes). */
import type { SyncStorage, SyncStringStorage } from "jotai/vanilla/utils/atomWithStorage";
import { z } from "zod";
import { createFailClosedStorage } from "../utils";
import { documentPreferences } from "./rendererState";

export const COACH_WRITES_STORAGE_KEY = "coach-writes";

/**
 * The areas the Coach writes in directly. `unreadable` marks a stored value that did not
 * validate: then the Coach writes nothing until the player resets it.
 */
export type CoachWritesPreference = { version: 1; gameNotes: boolean; unreadable?: true };

export const DEFAULT_COACH_WRITES: CoachWritesPreference = { version: 1, gameNotes: true };
export const UNREADABLE_COACH_WRITES: CoachWritesPreference = {
    version: 1,
    gameNotes: false,
    unreadable: true,
};

const storedSchema = z.object({ version: z.literal(1), gameNotes: z.boolean() }).strict();

/** Reads the stored preference and fails closed: anything but a valid version 1 is unreadable. */
export const coachWritesSchema: z.ZodType<CoachWritesPreference, z.ZodTypeDef, unknown> = z
    .unknown()
    .transform((raw): CoachWritesPreference => {
        const parsed = storedSchema.safeParse(raw);
        return parsed.success ? parsed.data : UNREADABLE_COACH_WRITES;
    });

export function createCoachWritesStorage(
    storage: SyncStringStorage,
): SyncStorage<CoachWritesPreference> {
    return createFailClosedStorage(coachWritesSchema, UNREADABLE_COACH_WRITES, storage);
}

/** Whether the Coach writes game notes: on unless the player switched it off. */
export const coachWritesAtom = documentPreferences.atomWithStorage<CoachWritesPreference>(
    COACH_WRITES_STORAGE_KEY,
    DEFAULT_COACH_WRITES,
    createCoachWritesStorage(localStorage),
);
