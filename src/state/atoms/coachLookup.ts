/** Hydrated preference: the databases the player switched off for the Coach's look-ups (step 18, E). */
import type { SyncStorage, SyncStringStorage } from "jotai/vanilla/utils/atomWithStorage";
import {
    COACH_LOOKUP_STORAGE_KEY,
    type CoachLookupPreference,
    coachLookupSchema,
    DEFAULT_COACH_LOOKUP,
    UNREADABLE_COACH_LOOKUP,
} from "../coachLookup";
import { createZodStorage } from "../utils";
import { documentPreferences } from "./rendererState";

/**
 * The preference's storage, failing closed: a stored value that cannot be read, parsed or
 * validated reads as unreadable (every look-up off) and is left as it is, never repaired to
 * "nothing switched off" nor overwritten by the unreadable sentinel. Only an absent value reads as
 * the default. Writes go through `createZodStorage`, which reports a failed save.
 */
export function createCoachLookupStorage(
    storage: SyncStringStorage,
): SyncStorage<CoachLookupPreference> {
    const writer = createZodStorage(coachLookupSchema, storage);
    return {
        getItem(key, initialValue) {
            let stored: string | null;
            try {
                stored = storage.getItem(key);
            } catch {
                return UNREADABLE_COACH_LOOKUP;
            }
            if (stored === null) return initialValue;
            try {
                return coachLookupSchema.parse(JSON.parse(stored));
            } catch {
                return UNREADABLE_COACH_LOOKUP;
            }
        },
        // The unreadable sentinel is never written: the stored bytes stay as they are until reset.
        setItem(key, value) {
            if (value.unreadable) return;
            writer.setItem(key, value);
        },
        removeItem: writer.removeItem,
    };
}

/** Every database of the Library is a look-up database unless it is in `off`. */
export const coachLookupAtom = documentPreferences.atomWithStorage<CoachLookupPreference>(
    COACH_LOOKUP_STORAGE_KEY,
    DEFAULT_COACH_LOOKUP,
    createCoachLookupStorage(localStorage),
);
