import { useStore } from "jotai";
import { useContext, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { BoardArrangementContext } from "@/components/tabs/BoardTabLayout";
import {
    enginesAtom,
    expandedEnginesFamily,
    rememberTabEnginesAtom,
    tabEngineSettingsFamily,
} from "@/state/atoms";
import { engineAreaId } from "@/state/boardArrangement";
import { enginesOutsideList } from "@/state/secondWindow";
import { useOwnerTabId } from "@/state/tabScope";

/**
 * Switches the engine of a pulled-out card in place, on the board or in the second window. An
 * engine shown in another card trades
 * places with this one and nothing else changes. Any other engine is loaded if needed and takes
 * over whether this window was running and expanded, while the previous engine stops and goes back
 * to the Engines panel.
 */
export function useEngineSwitch(engineId: string) {
    const { t } = useTranslation();
    const store = useStore();
    const tab = useOwnerTabId();
    const { shownEngineAreas, windowAreas, switchEngine } = useContext(BoardArrangementContext);
    const mounted = useRef(true);
    const switching = useRef(false);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);

    return async (nextId: string) => {
        if (nextId === engineId || switching.current) return;
        const from = engineAreaId(engineId);
        const to = engineAreaId(nextId);
        if (enginesOutsideList({ shownEngineAreas, windowAreas }).has(to)) {
            switchEngine(from, to, true);
            return;
        }
        const next = store.get(enginesAtom)?.find((engine) => engine.id === nextId);
        if (!next) return;
        switching.current = true;
        try {
            if (!next.loaded) {
                const receipt = await store.set(enginesAtom, (engines) =>
                    engines.map((engine) =>
                        engine.id === nextId ? { ...engine, loaded: true } : engine,
                    ),
                );
                // The window may be closed, or its tab gone, by the time the list is saved.
                if (!receipt.saved || !mounted.current) return;
            }
            const previous = tabEngineSettingsFamily({ tab, engineId });
            const { enabled } = store.get(previous);
            store.set(tabEngineSettingsFamily({ tab, engineId: nextId }), (settings) => ({
                ...settings,
                enabled,
            }));
            store.set(previous, (settings) => ({ ...settings, enabled: false }));
            store.set(rememberTabEnginesAtom, tab);
            store.set(expandedEnginesFamily(tab), (expanded) => {
                if (expanded === undefined) return expanded;
                const others = expanded.filter((id) => id !== nextId);
                return expanded.includes(engineId) ? [...others, nextId] : others;
            });
            switchEngine(from, to, false);
        } catch (error) {
            notifyUnlessCancelled(t("Common.Error"), error);
        } finally {
            switching.current = false;
        }
    };
}
