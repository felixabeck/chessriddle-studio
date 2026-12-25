import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import type { FileWorkspaceHandle } from "@/bindings";
import { normalizeError } from "@/platform/errors";
import {
    acquireRepertoireDocument,
    buildDocument,
    type RepertoireDocument,
    type RepertoireDocumentLease,
} from "@/state/repertoireDocument";
import type { TreeStore } from "@/state/store/tree";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import type { TreeNode } from "@/utils/treeReducer";

/** A tab without a file has no games on disk: only its own tree counts. */
const NO_FILE_DOCUMENT: RepertoireDocument = buildDocument("", [], null);

/**
 * The document of the tab's file, held while the tab shows it. `refreshKey` asks again whenever it
 * changes (the tab's tree): the registry reads the file again only when its revision changed.
 * `null` until the first answer for this file.
 */
export function useRepertoireDocument(
    handle: FileWorkspaceHandle | undefined,
    refreshKey: unknown,
): RepertoireDocument | null {
    const key = handle ? fileWorkspaceKey(handle) : "";
    const handleRef = useRef(handle);
    handleRef.current = handle;
    const leaseRef = useRef<{ key: string; lease: RepertoireDocumentLease } | null>(null);
    const [answer, setAnswer] = useState<{ key: string; document: RepertoireDocument } | null>(
        null,
    );

    useEffect(() => {
        const current = handleRef.current;
        if (key === "" || !current) return;
        const held = { key, lease: acquireRepertoireDocument(current) };
        leaseRef.current = held;
        return () => {
            held.lease.release();
            if (leaseRef.current === held) leaseRef.current = null;
        };
    }, [key]);

    useEffect(() => {
        const held = leaseRef.current;
        if (!held || held.key !== key) return;
        let live = true;
        void held.lease
            .refresh()
            .catch(
                (error: unknown): RepertoireDocument => ({
                    status: "unavailable",
                    error: normalizeError(error),
                }),
            )
            .then((document) => {
                if (live) setAnswer({ key, document });
            });
        return () => {
            live = false;
        };
    }, [key, refreshKey]);

    if (key === "") return NO_FILE_DOCUMENT;
    return answer?.key === key ? answer.document : null;
}

/**
 * The document of a board tab's file, asked again after every edit of the tab's tree (`root`) and
 * after every save (the tab's source stamp), when the file on disk may have changed. A caller that
 * needs the file's other games as they are now passes the tab's `verifiedRevision`: a change of
 * another game moves it on while this tab's own tree and stamp stay the same.
 */
export function useTabRepertoireDocument(
    handle: FileWorkspaceHandle | undefined,
    store: TreeStore,
    root: TreeNode,
    verifiedRevision?: string | null,
): RepertoireDocument | null {
    const sourceStamp = useStore(store, (state) => state.sourceStamp);
    // A new key when the tree, the saved copy or the checked revision changes, and only then.
    const refreshKey = useMemo(
        () => ({ root, sourceStamp, verifiedRevision }),
        [root, sourceStamp, verifiedRevision],
    );
    return useRepertoireDocument(handle, refreshKey);
}
