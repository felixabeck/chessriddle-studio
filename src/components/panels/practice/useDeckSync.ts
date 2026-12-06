import { useAtom, useStore as useAtomStore } from "jotai";
import { useCallback, useEffect, useRef, useState } from "react";
import { buildFromTree, syncDeck } from "@/components/files/opening";
import { deckAtomFamily, practiceSegmentGateFamily, tabsAtom } from "@/state/atoms";
import type { GameHeaders, TreeNode } from "@/utils/treeReducer";
import type { PracticeDeckValue } from "@/state/practiceStorage";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { getTabFile, getTabGameNumber } from "@/utils/tabs";
import type { Tab } from "@/utils/tabs";
import { collectRetainedPracticePositions } from "./retainedPositions";

export const SYNC_MESSAGE_DISMISS_MS = 5000;

export type DeckIdentity = {
    file: string;
    game: number;
};

/** The practice deck a board tab trains: its file's workspace key and game number. */
export function tabDeckIdentity(tab: Tab | undefined): DeckIdentity {
    const file = getTabFile(tab);
    return { file: file ? fileWorkspaceKey(file.handle) : "", game: getTabGameNumber(tab) };
}

/** Whether a deck's positions can be read: ready, or held while a write is pending or blocked. */
export function deckHasPositions(deck: PracticeDeckValue): boolean {
    return (
        deck.status === "ready" ||
        deck.status === "write-pending" ||
        deck.status === "write-blocked"
    );
}

/** Resets the due-boundary rerender when the board shows another deck or tab. */
export function deckDueResetKey(identity: DeckIdentity, tab: Tab | undefined): string {
    return JSON.stringify([identity.file, identity.game, tab?.value]);
}

export type SyncMessage = {
    added: number;
    removed: number;
};

export type UseDeckSyncParams = {
    root: TreeNode;
    headers: GameHeaders;
    /** A deferred file install, or a settled tree behind the store: nothing is synced from it. */
    treeNotReady: boolean;
    deckIdentity: DeckIdentity;
    currentTabId: string | undefined;
};

type SyncRecord = { root: TreeNode; scope: string };

function syncScope(file: string, game: number, orientation: string, start: readonly number[]) {
    return JSON.stringify([file, game, orientation, start]);
}

export function useDeckSync({
    root,
    headers,
    treeNotReady,
    deckIdentity,
    currentTabId,
}: UseDeckSyncParams) {
    const atomStore = useAtomStore();
    const [deck, setDeck] = useAtom(deckAtomFamily(deckIdentity));

    const [syncMessage, setSyncMessage] = useState<SyncMessage | null>(null);
    // The (root, scope) the deck was last confirmed synced with, recorded by the effect below. The
    // flag is derived from it at render, so a render whose tree, scope or deck differs from the
    // record, or whose tree is not ready (a deferred install, or a settled tree behind the store),
    // already reads "not synced" before the effect runs.
    const [syncedRecord, setSyncedRecord] = useState<SyncRecord | null>(null);
    const recordSynced = useCallback(
        (record: SyncRecord | null) =>
            setSyncedRecord((previous) =>
                previous?.root === record?.root && previous?.scope === record?.scope
                    ? previous
                    : record,
            ),
        [],
    );
    const renderScope = syncScope(
        deckIdentity.file,
        deckIdentity.game,
        headers.orientation || "white",
        headers.start || [],
    );
    const syncedWithTreeAndScope =
        !treeNotReady &&
        deckIdentity.file !== "" &&
        deck.status !== "loading" &&
        deck.status !== "read-failed" &&
        syncedRecord?.root === root &&
        syncedRecord.scope === renderScope;
    const deckPositionsRef = useRef(deck.positions);
    deckPositionsRef.current = deck.positions;
    // The tree, deck scope (orientation, start) and deck identity last diffed into the deck. A
    // remount renders the atom's previous "ready" snapshot before hydration starts, and a sync
    // diffed from it is dropped while the deck loads, so a new hydration (loading or read-failed)
    // forgets it and the hydrated deck is diffed again. Another deck of the same tree and scope
    // (another file or game already loaded) is diffed too. Ratings do not reset it: re-diffing the
    // whole tree after every rating would cost O(tree).
    const lastSyncedRef = useRef<SyncRecord | null>(null);
    const syncMessageTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const clearSyncMessageTimer = useCallback(() => {
        if (syncMessageTimerRef.current) clearTimeout(syncMessageTimerRef.current);
        syncMessageTimerRef.current = null;
    }, []);

    useEffect(() => {
        if (deck.status === "loading" || deck.status === "read-failed") {
            lastSyncedRef.current = null;
            recordSynced(null);
            return;
        }
        if (treeNotReady || deckIdentity.file === "") {
            recordSynced(null);
            return;
        }
        const scope = renderScope;
        if (deck.status !== "ready") {
            const lastSynced = lastSyncedRef.current;
            recordSynced(
                lastSynced?.root === root && lastSynced.scope === scope ? lastSynced : null,
            );
            return;
        }

        const orientation = headers.orientation || "white";
        const start = headers.start || [];
        const lastSynced = lastSyncedRef.current;
        if (lastSynced?.root === root && lastSynced.scope === scope) {
            recordSynced(lastSynced);
            return;
        }

        if (deckPositionsRef.current.length === 0) {
            const newDeck = buildFromTree(root, orientation, start);
            if (newDeck.length > 0) setDeck({ type: "sync", positions: newDeck });
        } else {
            // Sync existing deck with tree changes
            const { positions, added, removed, updated, reordered } = syncDeck(
                deckPositionsRef.current,
                root,
                orientation,
                start,
                () =>
                    collectRetainedPracticePositions({
                        tabs: atomStore.get(tabsAtom),
                        currentTabId,
                        identity: { file: deckIdentity.file, game: deckIdentity.game },
                        existing: deckPositionsRef.current,
                    }),
            );
            if (added > 0 || removed > 0 || updated > 0 || reordered) {
                setDeck((prev) => ({ ...prev, positions }));
            }
            if (added > 0 || removed > 0) {
                setSyncMessage({ added, removed });
                if (syncMessageTimerRef.current) clearTimeout(syncMessageTimerRef.current);
                syncMessageTimerRef.current = setTimeout(() => {
                    syncMessageTimerRef.current = null;
                    setSyncMessage(null);
                }, SYNC_MESSAGE_DISMISS_MS);
            }
        }
        lastSyncedRef.current = { root, scope };
        recordSynced(lastSyncedRef.current);
    }, [
        root,
        headers,
        renderScope,
        setDeck,
        deck.status,
        deckIdentity.file,
        deckIdentity.game,
        treeNotReady,
        atomStore,
        currentTabId,
        recordSynced,
    ]);

    useEffect(() => {
        if (!currentTabId) return;
        return () => {
            atomStore.set(practiceSegmentGateFamily(currentTabId), null);
        };
    }, [atomStore, currentTabId]);

    useEffect(() => {
        if (!currentTabId) return;
        atomStore.set(practiceSegmentGateFamily(currentTabId), {
            synced: syncedWithTreeAndScope,
            status: deck.status,
        });
    }, [atomStore, currentTabId, syncedWithTreeAndScope, deck.status]);

    return {
        deck,
        setDeck,
        syncMessage,
        setSyncMessage,
        clearSyncMessageTimer,
        syncedWithTreeAndScope,
    };
}

export type UseDeckSyncResult = ReturnType<typeof useDeckSync>;
