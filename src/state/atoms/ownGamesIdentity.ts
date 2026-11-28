/** Hydrated preference and derived atom for the user's own names and marked game sources (O1). */
import { atom } from "jotai";
import {
    EMPTY_OWN_GAMES_IDENTITY,
    effectiveOwnNames,
    OWN_GAMES_IDENTITY_STORAGE_KEY,
    type OwnGamesIdentity,
    ownGamesIdentitySchema,
} from "../ownGamesIdentity";
import { createZodStorage } from "../utils";
import { sessionsAtom } from "./preferences";
import { documentPreferences } from "./rendererState";

/**
 * Hydrated preference holding the user's hand-entered own names and marked game sources.
 * Write failures are reported through `createZodStorage`'s preference-error notice.
 */
export const ownGamesIdentityAtom = documentPreferences.atomWithStorage<OwnGamesIdentity>(
    OWN_GAMES_IDENTITY_STORAGE_KEY,
    EMPTY_OWN_GAMES_IDENTITY,
    createZodStorage(ownGamesIdentitySchema, localStorage),
);

/** Effective normalized own names combining stored names with all connected sessions. */
export const effectiveOwnNamesAtom = atom<ReadonlySet<string>>((get) =>
    effectiveOwnNames(get(ownGamesIdentityAtom).names, get(sessionsAtom)),
);
