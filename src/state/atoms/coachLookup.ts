/** Hydrated preference: the databases the player switched off for the Coach's look-ups (step 18, E). */
import type { SyncStorage, SyncStringStorage } from "jotai/vanilla/utils/atomWithStorage";
import {
    COACH_LOOKUP_STORAGE_KEY,
    type CoachLookupPreference,
    coachLookupSchema,
    DEFAULT_COACH_LOOKUP,
    UNREADABLE_COACH_LOOKUP,
} from "../coachLookup";
import { createFailClosedStorage } from "../utils";
import { documentPreferences } from "./rendererState";

/**
 * The preference's storage, failing closed: a stored value that cannot be read, parsed or
 * validated reads as unreadable (every look-up off) and is left as it is.
 */
export function createCoachLookupStorage(
    storage: SyncStringStorage,
): SyncStorage<CoachLookupPreference> {
    return createFailClosedStorage(coachLookupSchema, UNREADABLE_COACH_LOOKUP, storage);
}

/** Every database of the Library is a look-up database unless it is in `off`. */
export const coachLookupAtom = documentPreferences.atomWithStorage<CoachLookupPreference>(
    COACH_LOOKUP_STORAGE_KEY,
    DEFAULT_COACH_LOOKUP,
    createCoachLookupStorage(localStorage),
);
