import { useAtomValue } from "jotai";
import type { FileWorkspaceHandle } from "@/bindings";
import { useRepertoireDocument } from "@/components/panels/practice/useRepertoireDocument";
import { trainingPauseRevisionAtom } from "@/state/atoms";
import { filePauseState, type FilePauseState } from "@/utils/trainingPause";
import { TrainingPauseText } from "./TrainingPauseText";

/**
 * Whether a repertoire file's training is paused, read from its document and again after every
 * pause or resume written in this session. `unknown` until the document is read, or for a file
 * whose chapters could not all be read.
 */
export function useFilePauseState(handle: FileWorkspaceHandle | undefined): FilePauseState {
  const revision = useAtomValue(trainingPauseRevisionAtom);
  return filePauseState(useRepertoireDocument(handle, revision));
}

/** The pause label of one repertoire file, read from its document. */
export default function TrainingPauseLabel({ handle }: { handle: FileWorkspaceHandle }) {
  return <TrainingPauseText state={useFilePauseState(handle)} />;
}
