import type { FileWorkspaceHandle } from "@/bindings";
import { useRepertoireDocument } from "@/components/panels/practice/useRepertoireDocument";
import { useFileWriteRevision } from "@/platform/fileWrites";
import { filePauseState, type FilePauseState } from "@/utils/trainingPause";
import { TrainingPauseText } from "./TrainingPauseText";

/**
 * Whether a repertoire file's training is paused, read from its document and again after every
 * write of the file that `recordFileWrite` names (a pause, a colour change, a restored version). `unknown` until the document is read, or for a file
 * whose chapters could not all be read.
 */
export function useFilePauseState(handle: FileWorkspaceHandle | undefined): FilePauseState {
  return filePauseState(useRepertoireDocument(handle, useFileWriteRevision(handle)));
}

/** The pause label of one repertoire file, read from its document. */
export default function TrainingPauseLabel({ handle }: { handle: FileWorkspaceHandle }) {
  return <TrainingPauseText state={useFilePauseState(handle)} />;
}
