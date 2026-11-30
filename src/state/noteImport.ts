import { atom } from "jotai";

/**
 * Whether this window's notes import dialog is open (Coach step 5a). In memory only: the import
 * lives as long as the window, and a reload or a restart loses it. The Notebook's menu opens it;
 * the Coach page mounts the dialog, so switching the Coach's section keeps an import open.
 */
export const noteImportOpenAtom = atom(false);
