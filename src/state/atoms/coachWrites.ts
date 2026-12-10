/**
 * Hydrated preference: what the Coach may write on its own (area 1: game notes, area 2: game
 * comments, area 3: the training side).
 */
import type { SyncStorage, SyncStringStorage } from "jotai/vanilla/utils/atomWithStorage";
import { z } from "zod";
import { createFailClosedStorage } from "../utils";
import { documentPreferences } from "./rendererState";

export const COACH_WRITES_STORAGE_KEY = "coach-writes";

/**
 * The areas the Coach writes in directly. `unreadable` marks a stored value that did not
 * validate: then the Coach writes nothing until the player resets it.
 */
export type CoachWritesPreference = {
    version: 3;
    gameNotes: boolean;
    gameComments: boolean;
    /** The plan, the calendar, the training log, reviews and material details (area 3). */
    training: boolean;
    unreadable?: true;
};

export const DEFAULT_COACH_WRITES: CoachWritesPreference = {
    version: 3,
    gameNotes: true,
    gameComments: true,
    training: true,
};
export const UNREADABLE_COACH_WRITES: CoachWritesPreference = {
    version: 3,
    gameNotes: false,
    gameComments: false,
    training: false,
    unreadable: true,
};

const storedSchema = z.union([
    z
        .object({
            version: z.literal(3),
            gameNotes: z.boolean(),
            gameComments: z.boolean(),
            training: z.boolean(),
        })
        .strict(),
    // Version 2 knew game notes and comments; the training side arrived switched on.
    z
        .object({ version: z.literal(2), gameNotes: z.boolean(), gameComments: z.boolean() })
        .strict()
        .transform(({ gameNotes, gameComments }) => ({
            version: 3 as const,
            gameNotes,
            gameComments,
            training: true,
        })),
    // Version 1 knew only game notes; game comments and the training side arrived switched on.
    z
        .object({ version: z.literal(1), gameNotes: z.boolean() })
        .strict()
        .transform(({ gameNotes }) => ({
            version: 3 as const,
            gameNotes,
            gameComments: true,
            training: true,
        })),
]);

/**
 * Reads the stored preference and fails closed: anything but a valid version 3, or a valid
 * version 1 or 2 read as version 3, is unreadable.
 */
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

/** Whether the Coach writes game notes, game comments and the training side: each on unless switched off. */
export const coachWritesAtom = documentPreferences.atomWithStorage<CoachWritesPreference>(
    COACH_WRITES_STORAGE_KEY,
    DEFAULT_COACH_WRITES,
    createCoachWritesStorage(localStorage),
);
