import { useAtomValue } from "jotai";
import { useEffect, useMemo, useRef, useState } from "react";
import { useAnyFileWriteRevision } from "@/platform/fileWrites";
import { effectiveOwnNamesAtom, fileWorkspaceAtom } from "@/state/atoms";
import {
    type RepertoireSnapshot,
    readRepertoireIndex,
    refreshRepertoireIndex,
    rereadRepertoireIndex,
} from "@/state/repertoireIndex";
import {
    compareGameToRepertoire,
    type RepertoireComparison,
    resolveUserSide,
} from "@/utils/gameReviewRepertoire";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import type { GameHeaders, TreeNode } from "@/utils/treeReducer";

type SettledSnapshot = {
    workspaceKey: string;
    fingerprint: string;
    snapshot: RepertoireSnapshot | null;
};

/**
 * Refreshes the repertoire index on mount, when `fileWorkspaceAtom` or `fingerprint` changes and
 * when Studio wrote a PGN file, returning the comparison for the user's side only once a settled
 * snapshot matches the current workspace, fingerprint and side. After a write the present
 * comparison stays until the new snapshot has settled.
 */
export function useRepertoireNote({
    root,
    headers,
    fingerprint,
}: {
    root: TreeNode;
    headers: GameHeaders;
    fingerprint: string;
}): RepertoireComparison | null {
    const workspace = useAtomValue(fileWorkspaceAtom);
    const ownNames = useAtomValue(effectiveOwnNamesAtom);
    const workspaceKey = workspace ? fileWorkspaceKey(workspace) : null;
    const userSide = useMemo(() => resolveUserSide(headers, ownNames), [headers, ownNames]);

    const writeRevision = useAnyFileWriteRevision();

    const workspaceRef = useRef(workspace);
    workspaceRef.current = workspace;
    const [settled, setSettled] = useState<SettledSnapshot | null>(null);

    useEffect(() => {
        setSettled((previous) =>
            previous?.workspaceKey === workspaceKey && previous.fingerprint === fingerprint
                ? previous
                : null,
        );

        const currentWorkspace = workspaceRef.current;
        if (currentWorkspace === null || workspaceKey === null) {
            void refreshRepertoireIndex(null);
            return;
        }

        let cancelled = false;
        void rereadRepertoireIndex(currentWorkspace)
            .then(() => {
                if (cancelled) return;
                const snapshot = readRepertoireIndex(currentWorkspace);
                setSettled({ workspaceKey, fingerprint, snapshot });
            })
            .catch(() => {
                // `rereadRepertoireIndex` never rejects; guard against mocked rejections anyway.
            });

        return () => {
            cancelled = true;
        };
    }, [workspaceKey, fingerprint, writeRevision]);

    return useMemo(() => {
        if (!settled || workspaceKey === null) return null;
        if (settled.workspaceKey !== workspaceKey || settled.fingerprint !== fingerprint)
            return null;
        if (!settled.snapshot) return null;
        return compareGameToRepertoire(root, settled.snapshot, userSide);
    }, [settled, workspaceKey, fingerprint, root, userSide]);
}
