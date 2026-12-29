import type { CoachError, EditBase, NotebookError } from "@/bindings";

/**
 * What a player's editor sends with its save (f-20261211-05), so the store can refuse it with
 * `conflict` when the Coach, an import or another window wrote the item after the editor loaded
 * it. `loadedUpdatedAt` is the loaded item's `updatedAt` (a material file's `addedAt`), `null` when
 * the editor found none (a game without a note, no plan yet, a period without a review). After a refused save the dialog shows
 * why, and the player's next save replaces the change on purpose (`replaceChange`).
 */
export function editBaseOf(loadedUpdatedAt: number | null, replaceChange: boolean): EditBase {
    if (replaceChange) return { kind: "replace" };
    return loadedUpdatedAt === null
        ? { kind: "nothing" }
        : { kind: "loaded", updatedAt: loadedUpdatedAt };
}

/** Whether a failed save was refused because the item changed after the editor loaded it. */
export function isEditConflict(code: NotebookError | CoachError): boolean {
    return code === "conflict";
}
