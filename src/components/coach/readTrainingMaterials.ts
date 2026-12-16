import type { MaterialFileInfo, TrainingMaterialListResult } from "@/bindings";
import { tauri } from "@/platform/tauri";
import { readNotebookRows } from "@/utils/coach/notebook";
import { TRAINING_LIST_PAGE_SIZE } from "@/utils/coach/training";

/**
 * Every training material with the files of all pages, read page by page. A failing page fails the
 * whole read, so a partial list never passes for the whole one; `null` when `isCurrent` turned
 * false. A material a write moved between two pages is listed once.
 */
export async function readTrainingMaterials(
    includeCompleted: boolean,
    isCurrent: () => boolean,
): Promise<TrainingMaterialListResult | null> {
    const files: MaterialFileInfo[] = [];
    let filesUnavailable = false;
    const read = await readNotebookRows(
        async (offset) => {
            const page = await tauri.notebookListMaterials({
                includeCompleted,
                limit: TRAINING_LIST_PAGE_SIZE,
                offset,
            });
            files.push(...page.files);
            filesUnavailable ||= page.filesUnavailable;
            return page;
        },
        (page) => page.materials,
        TRAINING_LIST_PAGE_SIZE,
        0,
        (page) => page.total,
        isCurrent,
    );
    if (!read) return null;
    const materials = [...new Map(read.rows.map((material) => [material.id, material])).values()];
    return { ...read.result, materials, total: materials.length, files, filesUnavailable };
}
