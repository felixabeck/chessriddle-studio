import { atomWithStorage } from "jotai/utils";
import { z } from "zod";
import { createZodStorage } from "./utils";

/** Storage key for whether the user has put away the Coach page's personal-coach introduction card. */
export const PERSONAL_COACH_INTRO_DISMISSED_KEY = "personal-coach-intro-dismissed";

/**
 * Whether the personal-coach introduction card on the Coach page has been put away (C6, D17).
 * Schema-validated boolean in local storage; absent or invalid values count as `false`.
 */
export const personalCoachIntroDismissedAtom = atomWithStorage<boolean>(
    PERSONAL_COACH_INTRO_DISMISSED_KEY,
    false,
    createZodStorage(z.boolean(), localStorage),
    { getOnInit: true },
);
