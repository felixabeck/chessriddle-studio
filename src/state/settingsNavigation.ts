import { atom, getDefaultStore } from "jotai";
import type { SettingCategory, SettingId } from "@/components/settings/settingsDescription";
import { createScrollMemory } from "./scrollMemory";

export type SettingsNavigationTarget =
    | { kind: "category"; category: SettingCategory }
    | { kind: "setting"; settingId: SettingId };

export interface SettingsNavigationRequest {
    readonly id: number;
    readonly target: SettingsNavigationTarget;
}

type JotaiStore = ReturnType<typeof getDefaultStore>;

let nextRequestId = 1;

/**
 * In-memory one-shot request for Settings to select a category or reveal a setting row.
 * Not persisted; consumed once when Settings is shown and then written into the route search.
 */
export const settingsNavigationRequestAtom = atom<SettingsNavigationRequest | null>(null);

/**
 * Records a one-shot request to open Settings at a category or setting.
 * Any unconsumed earlier request is replaced.
 */
export function requestSettingsNavigation(
    target: SettingsNavigationTarget,
    store: JotaiStore = getDefaultStore(),
): SettingsNavigationRequest {
    const request: SettingsNavigationRequest = { id: nextRequestId++, target };
    store.set(settingsNavigationRequestAtom, request);
    return request;
}

export type SettingsScrollKey =
    | { mode: "category"; category: SettingCategory }
    | { mode: "search"; q: string };

export function settingsScrollKeyId(key: SettingsScrollKey): string {
    return key.mode === "search" ? `search:${key.q}` : `category:${key.category}`;
}

/** Settings' offsets, keyed by `settingsScrollKeyId`. Cleared when the Settings tab closes. */
export const settingsScroll = createScrollMemory();
