import type { getDefaultStore } from "jotai";
import type { FileMetadata } from "@/components/files/file";
import { type FocusLanding, focusLandingFamily } from "@/state/atoms";
import { markOpenedInBackground } from "@/state/openedInBackground";
import { inTurn, type Turns } from "./inTurn";
import { openFile } from "./openFile";
import { fileOpenOrigin } from "./tabFiles";
import { type GameOrigin, gameOriginKey, openTabOf, type SetTabs } from "./tabs";
import { currentTabTreeState } from "./tabTree";
import { getBoardState, getNodeAtPath, locateBoardState, type TreeNode } from "./treeReducer";

type Store = ReturnType<typeof getDefaultStore>;

/** `created` is false for a tab that was open before. */
type FoundTab = { tabId: string; created: boolean };

const opening: Turns = new Map();

/**
 * The open tab, not one that is closing, that holds `origin`, or the tab `open` creates; `null`
 * when it creates none. An open of the same game that still runs is waited for, so a click and a
 * wheel click on one game make one tab. `origin` is `null` for a game no other tab can hold.
 */
export function findOrOpenTab(
    store: Store,
    origin: GameOrigin | null,
    open: () => Promise<string | null>,
): Promise<FoundTab | null> {
    const find = async (): Promise<FoundTab | null> => {
        const existing = origin && openTabOf(store, origin);
        if (existing) return { tabId: existing.value, created: false };
        const tabId = await open();
        return tabId === null ? null : { tabId, created: true };
    };
    return origin ? inTurn(opening, gameOriginKey(origin), find) : find();
}

/**
 * Opens a tab without showing it: the active tab and the page stay as they are, and the tab strip
 * lights the tab up. A tab that already holds `origin` is taken instead of a second one, with its
 * panels and unsaved changes as they are.
 *
 * `open` must create its tab with `background`, standing at the wanted position. `landing` moves
 * either tab there once it is shown. Without one, `locate` finds the position in the current tree
 * of a tab that was open before.
 */
export async function openTabInBackground({
    store,
    origin,
    landing,
    locate,
    open,
}: {
    store: Store;
    origin: GameOrigin | null;
    landing?: FocusLanding | null;
    locate?: (root: TreeNode) => number[] | null;
    open: () => Promise<string | null>;
}): Promise<FoundTab | null> {
    const found = await findOrOpenTab(store, origin, open);
    if (!found) return null;
    const { tabId, created } = found;
    const target =
        landing ??
        (created || !origin || !locate ? null : landingIn(openTabOf(store, origin), locate));
    if (target) store.set(focusLandingFamily(tabId), target);
    markOpenedInBackground(store, tabId);
    return found;
}

function landingIn(
    tab: ReturnType<typeof openTabOf>,
    locate: (root: TreeNode) => number[] | null,
): FocusLanding | null {
    const root = tab && currentTabTreeState(tab)?.root;
    const path = root && locate(root);
    return path ? { path, boardState: getBoardState(getNodeAtPath(root, path).fen) } : null;
}

/** `openFile` without showing the tab (`openTabInBackground`). */
export function openFileInBackground(
    file: FileMetadata,
    setTabs: SetTabs,
    options: Omit<NonNullable<Parameters<typeof openFile>[2]>, "ownerId" | "background"> & {
        store: Store;
    },
): Promise<FoundTab | null> {
    const { store, gameNumber, landing, cursorAt } = options;
    return openTabInBackground({
        store,
        origin: fileOpenOrigin(file, gameNumber),
        landing,
        locate:
            cursorAt === undefined
                ? undefined
                : (root) => locateBoardState(root, [], cursorAt)?.position ?? null,
        open: () => openFile(file, setTabs, { ...options, background: true }),
    });
}
