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

/** Storage key for the notice version whose "changed" card the user has put away (step 8b). */
export const PERSONAL_COACH_CHANGED_CARD_DISMISSED_KEY = "personal-coach-changed-card-dismissed";

/**
 * The notice version (`PERSONAL_COACH_NOTICE_VERSION`) under which the Coach page's "What your
 * personal Coach sends has changed" card was put away, or `null`. A later notice version shows the
 * card again. Schema-validated in local storage; absent or invalid values count as `null`.
 */
export const personalCoachChangedCardDismissedAtom = atomWithStorage<number | null>(
    PERSONAL_COACH_CHANGED_CARD_DISMISSED_KEY,
    null,
    createZodStorage(z.number().int().positive().nullable(), localStorage),
    { getOnInit: true },
);

/** Storage key for whether the user has put away the dock's start card with "Not now" (step 10). */
export const PERSONAL_COACH_SETUP_CARD_DISMISSED_KEY = "personal-coach-setup-card-dismissed";

/**
 * Whether the start card in the dock's empty personal Coach conversation has been put away with
 * "Not now" (step 10, U2, D3). Never expires; the small "Set up the Coach" button stays the way
 * back. Schema-validated boolean in local storage; absent or invalid values count as `false`.
 */
export const personalCoachSetupCardDismissedAtom = atomWithStorage<boolean>(
    PERSONAL_COACH_SETUP_CARD_DISMISSED_KEY,
    false,
    createZodStorage(z.boolean(), localStorage),
    { getOnInit: true },
);
