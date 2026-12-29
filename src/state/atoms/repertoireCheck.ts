/** The ChessDB check of the repertoire: the stored check, the notice, and what is shown of it. */
import { atom } from "jotai";
import { z } from "zod";
import {
    CHESSDB_NOTICE_STORAGE_KEY,
    REPERTOIRE_CHECK_STORAGE_KEY,
    type RepertoireCheck,
    type RepertoireCheckProgress,
    repertoireCheckSchema,
} from "../repertoireCheck";
import { createZodStorage } from "../utils";
import { documentPreferences } from "./rendererState";

/** Written only once the notice is accepted. Its runner is `RepertoireCheckHost`. */
export const repertoireCheckAtom = documentPreferences.atomWithStorage<RepertoireCheck | null>(
    REPERTOIRE_CHECK_STORAGE_KEY,
    null,
    createZodStorage(repertoireCheckSchema, localStorage),
);

/**
 * Whether the player accepted that a check sends repertoire positions to ChessDB. Set by the notice
 * alone, never by a tool; anything unreadable counts as not accepted.
 */
export const chessDbNoticeAcceptedAtom = documentPreferences.atomWithStorage<boolean>(
    CHESSDB_NOTICE_STORAGE_KEY,
    false,
    createZodStorage(z.boolean().catch(false), localStorage),
);

/** The check that waits for the notice's answer; memory only, so closing Studio forgets it. */
export const wantedRepertoireCheckAtom = atom<RepertoireCheck | null>(null);

export const repertoireCheckProgressAtom = atom<RepertoireCheckProgress | null>(null);

/** Bumped to start a stopped check again. */
export const repertoireCheckResumeAtom = atom(0);
