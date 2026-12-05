import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { NotebookError, TrainingArea, TrainingMaterial } from "@/bindings";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { TRAINING_LIST_PAGE_SIZE } from "@/utils/coach/training";

export type TrainingMaterialOptions = {
    areaOptions: { value: string; label: string }[];
    materialOptions: { value: string; label: string }[];
    loading: boolean;
    loaded: boolean;
    error: NotebookError | null;
    reload: () => void;
};

/**
 * The plan's areas and the unfinished materials (plus `keepMaterialId`, the material an edited
 * item already names, even when finished) for the Training dialogs' selects. Loads every page
 * while `opened`; a newer load or closing the dialog drops an older answer, and a cancelled read
 * is ignored.
 */
export function useTrainingMaterialOptions({
    opened,
    keepMaterialId,
}: {
    opened: boolean;
    keepMaterialId: string | null;
}): TrainingMaterialOptions {
    const [areas, setAreas] = useState<TrainingArea[]>([]);
    const [materials, setMaterials] = useState<TrainingMaterial[]>([]);
    const [loading, setLoading] = useState(false);
    const [loaded, setLoaded] = useState(false);
    const [error, setError] = useState<NotebookError | null>(null);

    const tokenRef = useRef(0);
    const openedRef = useRef(opened);
    openedRef.current = opened;

    useEffect(() => {
        return () => {
            openedRef.current = false;
            tokenRef.current += 1;
        };
    }, []);

    const load = useCallback(async () => {
        const token = ++tokenRef.current;
        setLoading(true);
        setLoaded(false);
        setError(null);
        try {
            const includeFinished = keepMaterialId !== null;
            const collected: TrainingMaterial[] = [];
            let loadedAreas: TrainingArea[] = [];
            let offset = 0;
            for (;;) {
                const page = await tauri.notebookListMaterials({
                    includeFinished,
                    limit: TRAINING_LIST_PAGE_SIZE,
                    offset,
                });
                if (!openedRef.current || tokenRef.current !== token) return;
                loadedAreas = page.areas;
                collected.push(...page.materials);
                offset += page.materials.length;
                if (offset >= page.total || page.materials.length === 0) break;
            }
            setAreas(loadedAreas);
            setMaterials(
                collected.filter(
                    (item) =>
                        !item.finished || (keepMaterialId !== null && item.id === keepMaterialId),
                ),
            );
            setLoaded(true);
        } catch (cause) {
            if (!openedRef.current || tokenRef.current !== token) return;
            const code = notebookErrorCode(cause);
            if (code === "cancelled") return;
            setError(code);
            setLoaded(false);
        } finally {
            if (openedRef.current && tokenRef.current === token) {
                setLoading(false);
            }
        }
    }, [keepMaterialId]);

    useEffect(() => {
        if (!opened) {
            tokenRef.current += 1;
            return;
        }
        void load();
    }, [opened, load]);

    const areaOptions = useMemo(
        () => areas.map((area) => ({ value: area.id, label: area.name })),
        [areas],
    );
    const materialOptions = useMemo(
        () => materials.map((item) => ({ value: item.id, label: item.title })),
        [materials],
    );

    return {
        areaOptions,
        materialOptions,
        loading,
        loaded,
        error,
        reload: () => void load(),
    };
}
