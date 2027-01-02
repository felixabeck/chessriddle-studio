import type { ImportDialogProps } from "@/state/importDialogs";
import { GameNoteImportDialog } from "./GameNoteImportDialog";
import { NoteImportDialog } from "./NoteImportDialog";
import { TrackingSheetImportDialog } from "./TrackingSheetImportDialog";

/**
 * The Coach's three import dialogs, mounted in the root layout while one is open. `shown` is
 * whether the Coach page is shown: away from it a run goes on out of sight, so the page a game link
 * or the Coach opens is not covered, and coming back shows the run as it is.
 */
export function ImportDialogsHost(props: ImportDialogProps) {
  return (
    <>
      <NoteImportDialog {...props} />
      <GameNoteImportDialog {...props} />
      <TrackingSheetImportDialog {...props} />
    </>
  );
}
