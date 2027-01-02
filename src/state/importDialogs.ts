import { atom } from "jotai";

/**
 * Which of the Coach's import dialogs are open in this window. In memory only: a run lives as long
 * as its dialog, and a reload or a restart loses it. The Notebook opens them; the root layout
 * mounts them (`ImportDialogsHost`), so a run outlives a visit to another page. They stand apart
 * from the imports' own state, which must not weigh on the start.
 */
export const noteImportOpenAtom = atom(false);
export const gameNoteImportOpenAtom = atom(false);
export const trackingSheetImportOpenAtom = atom(false);

/** Whether the root layout mounts the import dialogs. */
export const anyImportOpenAtom = atom(
    (get) =>
        get(noteImportOpenAtom) || get(gameNoteImportOpenAtom) || get(trackingSheetImportOpenAtom),
);

export type ImportDialogProps = {
    /** Whether the Coach page is shown: an import is drawn only there. */
    shown: boolean;
    /** Opens the Coach page, for the question an import out of sight asks before a quit. */
    onShow: () => void;
};
