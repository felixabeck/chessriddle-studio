import type { createStore } from "jotai";
import { normalizeError, warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { secondWindowAreasAtom } from "@/state/secondWindow";

type Store = ReturnType<typeof createStore>;

// Apart from `lifecycle`: requests to open a panel come from the entry chunk.

export function focusSecondWindow(): void {
    tauri.focusSecondWindow().catch((error: unknown) => {
        warnSafely(`The second window could not be focused: ${normalizeError(error).message}`);
    });
}

/** Whether `area` is in the second window; if so, brings that window to the front. */
export function revealInSecondWindow(store: Store, area: string): boolean {
    if (!(store.get(secondWindowAreasAtom) as ReadonlySet<string>).has(area)) return false;
    focusSecondWindow();
    return true;
}
