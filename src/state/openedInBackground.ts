import { atom, type getDefaultStore } from "jotai";

/** How long the tab strip shows that a tab was opened in the background. */
export const OPENED_IN_BACKGROUND_MARK_MS = 1600;

/** The board tabs that were just opened in the background; the tab strip lights them up. */
export const openedInBackgroundAtom = atom<ReadonlySet<string>>(new Set<string>());

/** The timer that ends each mark. A tab marked again keeps its mark for the full time. */
const timers = new Map<string, ReturnType<typeof setTimeout>>();

/** Marks `tabId` as just opened in the background; the mark ends by itself. */
export function markOpenedInBackground(
    store: Pick<ReturnType<typeof getDefaultStore>, "set">,
    tabId: string,
): void {
    clearTimeout(timers.get(tabId));
    store.set(openedInBackgroundAtom, (marked) => new Set(marked).add(tabId));
    timers.set(
        tabId,
        setTimeout(() => {
            timers.delete(tabId);
            store.set(openedInBackgroundAtom, (marked) => {
                const left = new Set(marked);
                left.delete(tabId);
                return left;
            });
        }, OPENED_IN_BACKGROUND_MARK_MS),
    );
}
