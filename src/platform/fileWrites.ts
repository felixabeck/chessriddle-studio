import type { FileWorkspaceHandle } from "@/bindings";
import { createWriteRevisions } from "./writeRevisions";

const { record, revision, useRevision, useSumOfRevisions, useTotalRevision } =
    createWriteRevisions<FileWorkspaceHandle>();

/**
 * Tells the open views of a PGN file (the Library's card, pause labels, due counts, the Review's
 * repertoire note) that Studio changed its games, so they read them again. Call it when the write
 * has ended, also after a failure that may have been applied, and after the Library listing was
 * refreshed when games can be gone: a view reads by game number (`refreshWrittenFiles`). Flips,
 * renames, section writes and a tab's own saves do not call it. `fileWrites.test.tsx` lists every
 * native command that takes a file or a collection, and says which ones do.
 */
export function recordFileWrite(handle: FileWorkspaceHandle): void {
    record([handle]);
}

/** How often `recordFileWrite` named this file. */
export const fileWriteRevision = revision;

/** Moves whenever `recordFileWrite` names this file. */
export const useFileWriteRevision = useRevision;

/** Moves whenever `recordFileWrite` names one of these files. */
export const useFileWritesRevision = useSumOfRevisions;

/** Moves whenever `recordFileWrite` names any file, also one made since the reader last looked. */
export const useAnyFileWriteRevision = useTotalRevision;
