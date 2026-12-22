import type { FileWorkspaceHandle } from "@/bindings";
import { createWriteRevisions } from "./writeRevisions";

const { record, revision, useRevision, useSumOfRevisions } =
    createWriteRevisions<FileWorkspaceHandle>();

/**
 * Tells the open views of a PGN file (the Library's card, pause labels, due counts) that Studio
 * changed its games, so they read them again. Call it when the write has ended, also after a failure
 * that may have been applied, and after the Library listing was refreshed when the number of games
 * can change: a view reads by game number. Flips, renames and section writes update their own rows
 * and do not call it.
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
