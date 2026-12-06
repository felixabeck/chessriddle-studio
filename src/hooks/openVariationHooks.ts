import { useSetAtom } from "jotai";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useFileChapterSwitch } from "@/components/boards/gameSwitchContext";
import { showVariationsFamily } from "@/state/atoms";
import { useFileFreshness } from "@/state/fileFreshness";
import {
    getFileChapterOccurrences,
    getFilePositionIndex,
    subscribeFilePositionIndex,
} from "@/state/filePositionIndex";
import type { TreeStore } from "@/state/store/tree";
import { useOwnerTab, useTabAtom } from "@/state/tabScope";
import { createOpenVariationCheck, type OpenVariationCheck } from "@/state/openVariations";
import type { FileOccurrenceLookup } from "@/state/transpositionTarget";
import { getTabFile, getTabGameNumber } from "@/utils/tabs";
import type { TreeNode } from "@/utils/treeReducer";

/**
 * The open file's other chapters, for the transposition marker and the open-variation rule: null
 * outside a file-backed analysis tab that can switch chapters, while the tab's revision is
 * unverified, and while the file has no index (still building, ineligible or over its limits).
 */
export function useFileOccurrences(): FileOccurrenceLookup | null {
    const [currentTab] = useOwnerTab();
    const switchChapter = useFileChapterSwitch();
    const tabFile =
        switchChapter && currentTab?.type === "analysis" ? getTabFile(currentTab) : undefined;
    const openChapter = tabFile ? getTabGameNumber(currentTab) : undefined;
    const { verifiedRevision } = useFileFreshness(currentTab?.value ?? "");
    const activeRevision = tabFile ? verifiedRevision : null;
    const fileIndex = useSyncExternalStore(
        subscribeFilePositionIndex,
        () => (tabFile ? getFilePositionIndex(tabFile.handle, activeRevision) : null),
        () => null,
    );
    return useMemo(
        () =>
            fileIndex && openChapter !== undefined
                ? {
                      chapter: openChapter,
                      occurrences: (boardState: string) =>
                          getFileChapterOccurrences(fileIndex, boardState, openChapter),
                  }
                : null,
        [fileIndex, openChapter],
    );
}

/**
 * The open-variation rule for `root` in this tab, with the file's other chapters when they are
 * known. The frame and the count take it from here; `useVariationJump` builds the same rule from the
 * same file context for the store's tree at the moment of the jump, so all three agree.
 */
export function useOpenVariationCheck(root: TreeNode): OpenVariationCheck {
    const fileOccurrences = useFileOccurrences();
    return useMemo(() => createOpenVariationCheck(root, fileOccurrences), [root, fileOccurrences]);
}

/**
 * Jumps to the next open variation, by the same rule as the notation's frame and the stats count
 * (the file's other chapters included when they are known), and, when the cursor moved, turns the
 * tab's variations on: the target may lie in a side line, which "hide variations" would keep out
 * of the notation.
 */
export function useVariationJump(store: TreeStore): () => void {
    const setShowVariations = useSetAtom(useTabAtom(showVariationsFamily));
    const fileOccurrences = useFileOccurrences();
    return useCallback(() => {
        const before = store.getState().position;
        store
            .getState()
            .goToNextOpenVariation((root) => createOpenVariationCheck(root, fileOccurrences));
        if (store.getState().position !== before) setShowVariations(true);
    }, [store, setShowVariations, fileOccurrences]);
}
