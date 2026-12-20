import type { FileWorkspaceHandle } from "@/bindings";
import {
    readRepertoireIndex,
    refreshRepertoireIndex,
    type RepertoireSnapshot,
} from "./repertoireIndex";

/**
 * The repertoire of `workspace`, brought up to date. `null` when another refresh started meanwhile:
 * the index is not settled, so "not found" is not known. Never rejects; a failed listing marks the
 * snapshot partial.
 */
export async function settledRepertoire(
    workspace: FileWorkspaceHandle,
): Promise<RepertoireSnapshot | null> {
    await refreshRepertoireIndex(workspace);
    return readRepertoireIndex(workspace);
}
