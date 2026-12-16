import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { NotebookError, TrainingArea, TrainingMaterial } from "@/bindings";
import { notebookErrorCode } from "@/platform/coach";
import { useTranslation } from "react-i18next";
import { type MaterialOptionGroup, materialOptionGroups } from "@/utils/coach/materialGroups";
import { readTrainingMaterials } from "./readTrainingMaterials";

export type TrainingMaterialOptions = {
    areaOptions: { value: string; label: string }[];
    /** Active materials first, then the others by source and series. */
    materialOptions: MaterialOptionGroup[];
    loading: boolean;
    loaded: boolean;
    error: NotebookError | null;
    reload: () => void;
};

/**
 * The plan's areas and the materials that are not completed (plus `keepMaterialId`, the material an
 * edited item already names, even when completed) for the Training dialogs' selects. Loads every page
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
    const { t } = useTranslation();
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
            const result = await readTrainingMaterials(
                keepMaterialId !== null,
                () => openedRef.current && tokenRef.current === token,
            );
            if (!result) return;
            setAreas(result.areas);
            setMaterials(result.materials);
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
        () =>
            materialOptionGroups(
                materials,
                {
                    active: t("Coach.Training.MaterialStatus.Active"),
                    unsorted: t("Coach.Training.Materials.NotSorted"),
                },
                keepMaterialId,
            ),
        [keepMaterialId, materials, t],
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
