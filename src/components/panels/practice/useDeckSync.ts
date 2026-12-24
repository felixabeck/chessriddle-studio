import { useAtom, useStore as useAtomStore } from "jotai";
import { useCallback, useEffect, useRef, useState } from "react";
import { syncDeck } from "@/components/files/opening";
import {
    deckAtomFamily,
    practiceSegmentGateFamily,
    removedPracticeCardsAtom,
    tabsAtom,
} from "@/state/atoms";
import { getBoardState, type GameHeaders, type TreeNode } from "@/utils/treeReducer";
import { fileDeckKey, type PracticeDeckValue } from "@/state/practiceStorage";
import { practiceColorOf, type RepertoireDocument } from "@/state/repertoireDocument";
import { getCachedTreeStore } from "@/state/store/tree";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { getTabGameNumber, getTabStoredFile, isTreeTab } from "@/utils/tabs";
import type { Tab } from "@/utils/tabs";
import {
    collectOpenTabTrees,
    currentTabTree,
    fileDeckSources,
    TREE_TAB_GAME,
} from "./fileDeckSources";
import { removedCardsKey, removedCardsOf, withRemovedCards } from "./removedCards";

export const SYNC_MESSAGE_DISMISS_MS = 5000;

export type DeckIdentity = {
    file: string;
    game: number;
};

/** A board tab's file (workspace key) and game number; the tab trains its file's deck. */
export function tabDeckIdentity(tab: Tab | undefined): DeckIdentity {
    const file = getTabStoredFile(tab);
    return {
        file: file ? fileWorkspaceKey(file.handle) : "",
        game: isTreeTab(tab) ? TREE_TAB_GAME : getTabGameNumber(tab),
    };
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
    /** The file's document; `null` while it is read: nothing is synced before it is known. */
    document: RepertoireDocument | null;
    currentTabId: string | undefined;
};

type SyncRecord = { root: TreeNode; scope: string; document: RepertoireDocument };

function syncScope(file: string, game: number, orientation: string, start: readonly number[]) {
    return JSON.stringify([file, game, orientation, start]);
}

export function useDeckSync({
    root,
    headers,
    treeNotReady,
    deckIdentity,
    document,
    currentTabId,
}: UseDeckSyncParams) {
    const atomStore = useAtomStore();
    const [deck, setDeck] = useAtom(deckAtomFamily(fileDeckKey(deckIdentity.file)));

    const [syncMessage, setSyncMessage] = useState<SyncMessage | null>(null);
    // The (root, scope) the deck was last confirmed synced with, recorded by the effect below. The
    // flag is derived from it at render, so a render whose tree, scope or deck differs from the
    // record, or whose tree is not ready (a deferred install, or a settled tree behind the store),
    // already reads "not synced" before the effect runs.
    const [syncedRecord, setSyncedRecord] = useState<SyncRecord | null>(null);
    const recordSynced = useCallback(
        (record: SyncRecord | null) =>
            setSyncedRecord((previous) =>
                previous?.root === record?.root &&
                previous?.scope === record?.scope &&
                previous?.document === record?.document
                    ? previous
                    : record,
            ),
        [],
    );
    const practiceColor = practiceColorOf(headers.orientation, document);
    const renderScope = syncScope(
        deckIdentity.file,
        deckIdentity.game,
        practiceColor,
        headers.start || [],
    );
    const syncedWithTreeAndScope =
        !treeNotReady &&
        deckIdentity.file !== "" &&
        deck.status !== "loading" &&
        deck.status !== "read-failed" &&
        syncedRecord?.root === root &&
        syncedRecord.scope === renderScope &&
        syncedRecord.document === document;
    const deckRef = useRef(deck);
    deckRef.current = deck;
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
        // Without the file's games the repertoire's colour is unknown: a game without its own
        // colour is not synced, since its cards could be the other side's.
        if (
            treeNotReady ||
            deckIdentity.file === "" ||
            document === null ||
            (document.status !== "ready" && !headers.orientation)
        ) {
            recordSynced(null);
            return;
        }
        const scope = renderScope;
        const sameAsLast = (record: SyncRecord | null): record is SyncRecord =>
            record?.root === root && record.scope === scope && record.document === document;
        if (deck.status !== "ready") {
            const lastSynced = lastSyncedRef.current;
            recordSynced(sameAsLast(lastSynced) ? lastSynced : null);
            return;
        }

        const lastSynced = lastSyncedRef.current;
        if (sameAsLast(lastSynced)) {
            recordSynced(lastSynced);
            return;
        }

        // The deck is the file's: its cards come from every game of the file and every open tab
        // of it, this tab's settled tree standing for this tab.
        const { sources, complete } = fileDeckSources({
            document,
            current: currentTabTree(deckIdentity.game, {
                root,
                headers,
                dirty: getCachedTreeStore(currentTabId ?? "")?.getState().dirty,
            }),
            others: collectOpenTabTrees({
                tabs: atomStore.get(tabsAtom),
                currentTabId,
                file: deckIdentity.file,
            }),
        });
        const existing = deckRef.current.positions;
        const deckKey = removedCardsKey(deckIdentity.file, deckRef.current);
        const removedCards = atomStore.get(removedPracticeCardsAtom);
        const { positions, added, removed, updated, reordered, dropped } = syncDeck(
            existing,
            sources,
            // A card of a source that could not be read is neither flagged nor removed.
            new Set(complete ? [] : existing.map((position) => getBoardState(position.fen))),
            removedCardsOf(removedCards, deckKey),
        );
        if (dropped.length > 0) {
            atomStore.set(
                removedPracticeCardsAtom,
                withRemovedCards(removedCards, deckKey, dropped),
            );
        }
        if (added > 0 || removed > 0 || updated > 0 || reordered) {
            setDeck((prev) => ({ ...prev, positions }));
        }
        // Cards for an empty deck, its first or all undone, need no notice.
        if (existing.length > 0 && (added > 0 || removed > 0)) {
            setSyncMessage({ added, removed });
            clearSyncMessageTimer();
            syncMessageTimerRef.current = setTimeout(() => {
                syncMessageTimerRef.current = null;
                setSyncMessage(null);
            }, SYNC_MESSAGE_DISMISS_MS);
        }
        lastSyncedRef.current = { root, scope, document };
        recordSynced(lastSyncedRef.current);
    }, [
        root,
        headers,
        renderScope,
        setDeck,
        deck.status,
        deckIdentity.file,
        deckIdentity.game,
        document,
        treeNotReady,
        atomStore,
        currentTabId,
        recordSynced,
        clearSyncMessageTimer,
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
