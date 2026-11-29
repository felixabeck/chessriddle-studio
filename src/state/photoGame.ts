import { atom } from "jotai";
import type { GameOrigin } from "@/state/workspaceTypes";

/** The collection a game read from a photo is saved into; `null` starts an unsaved game. */
export type PhotoGameOrigin = Extract<GameOrigin, { kind: "databaseDraft" | "fileDraft" }> | null;

/** What the open "Game from photo" dialog saves into, frozen when it opened. */
export type PhotoGameDialogState = { origin: PhotoGameOrigin };

/**
 * The open "Game from photo" dialog, or `null` while it is closed. Never persisted: the dialog
 * does not survive a reload, and a reading in flight is aborted with it.
 */
export const photoGameDialogAtom = atom<PhotoGameDialogState | null>(null);

/**
 * Opens the dialog. A request while the dialog is open is ignored, so a running reading is never
 * retargeted to another collection and no second reader starts.
 */
export const openPhotoGameDialogAtom = atom(null, (get, set, request: PhotoGameDialogState) => {
    if (get(photoGameDialogAtom) !== null) return;
    set(photoGameDialogAtom, request);
});
