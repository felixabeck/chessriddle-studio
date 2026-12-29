/**
 * A tab's current tree without mounting a store. A leaf module: state atoms read this helper, and
 * `@/utils/tabs` (which imports the atoms) does not, so importing it never closes a cycle.
 */
import { tabStorage } from "@/state/store/tabStorage";
import { getCachedTreeStore } from "@/state/store/tree";
import { getTabTreeKey, type Tab } from "@/state/workspaceTypes";
import type { TreeNode, TreeState } from "@/utils/treeReducer";

/**
 * The tab's current tree state: the mounted store, or a read-only peek of the persisted tree
 * BoardsPage hydrates from. `null` when there is no cached store and the persisted tree is missing
 * or unreadable.
 */
export function currentTabTreeState(
    tab: Tab,
): { root?: TreeNode; sourceStamp: TreeState["sourceStamp"]; dirty: boolean } | null {
    const cached = getCachedTreeStore(tab.value);
    if (cached) {
        const state = cached.getState();
        return { root: state.root, sourceStamp: state.sourceStamp, dirty: state.dirty };
    }
    const key = getTabTreeKey(tab);
    const stored = tabStorage.inspectTree(key, key !== tab.value);
    if (stored.kind !== "available") return null;
    const state = stored.value.state as {
        root?: TreeNode;
        sourceStamp?: unknown;
        dirty?: unknown;
    };
    return {
        root: state.root,
        sourceStamp: typeof state.sourceStamp === "string" ? state.sourceStamp : null,
        dirty: state.dirty === true,
    };
}
