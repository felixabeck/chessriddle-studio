/** Hydrated preference: the time classes the game-note statistics count. */
import type { TFunction } from "i18next";
import { atom } from "jotai";
import { selectAtom } from "jotai/utils";
import { z } from "zod";
import {
    REVIEW_TIME_CLASSES,
    type ReviewTimeClass,
    TIME_CLASS_NAME_KEYS,
} from "@/utils/timeControl";
import { createZodStorage } from "../utils";
import { documentPreferences } from "./rendererState";

export const NOTE_TIME_CLASSES_STORAGE_KEY = "coach-note-time-classes";

const storedNoteTimeClassesAtom = documentPreferences.atomWithStorage<ReviewTimeClass[]>(
    NOTE_TIME_CLASSES_STORAGE_KEY,
    [],
    createZodStorage(
        z.array(z.enum(REVIEW_TIME_CLASSES)).max(REVIEW_TIME_CLASSES.length),
        localStorage,
    ),
);

/** The same array while the choice is the same: the storage parses a new one at every mount. */
const steadyNoteTimeClassesAtom = selectAtom(
    storedNoteTimeClassesAtom,
    (timeClasses) => timeClasses,
    (a, b) => a.length === b.length && a.every((timeClass, index) => timeClass === b[index]),
);

/**
 * The classes whose games the mistake tally, the principles' kept counts and a training review's
 * game notes count; empty is every game. One choice for all three, so their numbers agree.
 */
export const noteTimeClassesAtom = atom(
    (get) => get(steadyNoteTimeClassesAtom),
    (_get, set, timeClasses: ReviewTimeClass[]) => set(storedNoteTimeClassesAtom, timeClasses),
);

/** " · Rapid, Classical" behind a number that counts only these games; nothing for every game. */
export function timeClassesSuffix(
    t: TFunction,
    timeClasses: readonly ReviewTimeClass[] | undefined,
): string {
    return timeClasses?.length
        ? ` · ${timeClasses.map((timeClass) => t(TIME_CLASS_NAME_KEYS[timeClass])).join(", ")}`
        : "";
}
