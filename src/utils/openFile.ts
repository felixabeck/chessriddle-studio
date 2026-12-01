import { getDefaultStore } from "jotai";
import type { FileMetadata } from "@/components/files/file";
import {
    activeTabAtom,
    addRecentFileAtom,
    applyPreviewMovesHidden,
    type FocusLanding,
    focusLandingFamily,
    tabsAtom,
} from "@/state/atoms";
import { selectStripTab } from "@/state/stripTab";
import { setFileFreshness } from "@/state/fileFreshness";
import { beginFileOpen, StaleFileGameError } from "@/state/fileStructureChange";
import { getFileGameName, loadFileGame } from "./files";
import { fileWorkspaceKey } from "./pathCapabilities";
import { isSingleTreeRepertoire, repertoireLayoutOf } from "./repertoireLayout";
import { createTab, findChapterTab, type SetTabs } from "./tabs";

export async function openFile(
    file: FileMetadata,
    setTabs: SetTabs,
    options?: {
        gameNumber?: number;
        tabName?: string;
        ownerId?: string;
        panel?: "practice";
        store?: ReturnType<typeof getDefaultStore>;
        signal?: AbortSignal;
        expected?: { stamp: string; revision: string };
        /** Opened from a game preview: the tab starts with its moves hidden when the hide-preview-moves preference is on. */
        fromPreview?: boolean;
        /** Open the board at this position with the notation focused there (a one-shot target). */
        landing?: FocusLanding;
    },
) {
    const store = options?.store ?? getDefaultStore();
    const gameNumber = options?.gameNumber ?? 0;
    const endOpen = beginFileOpen(fileWorkspaceKey(file.handle));
    try {
        const loaded = await loadFileGame(file.handle, gameNumber, options?.signal);
        const expected = options?.expected;
        if (
            expected &&
            (expected.stamp !== loaded.stamp || expected.revision !== loaded.revision)
        ) {
            throw new StaleFileGameError();
        }
        // A single-tree repertoire has one tab: opening it again activates that tab, and the tab
        // the request came from stays as it is. The game just loaded decides the kind.
        const singleTree = isSingleTreeRepertoire({
            type: file.metadata.type,
            games: file.numGames,
            layout: repertoireLayoutOf(loaded.tree.headers),
        });
        const existing = singleTree
            ? findChapterTab(store.get(tabsAtom), fileWorkspaceKey(file.handle), gameNumber)
            : undefined;
        if (existing) {
            if (!store.set(activeTabAtom, existing.value)) return null;
            if (options?.landing) store.set(focusLandingFamily(existing.value), options.landing);
            if (options?.panel === "practice") selectStripTab(store, existing.value, "practice");
            store.set(addRecentFileAtom, {
                name: file.name,
                handle: file.handle,
                type: file.metadata.type,
            });
            return existing.value;
        }

        const tabName = options?.tabName ?? getFileGameName(loaded.tree.headers, file);

        const id = await createTab({
            tab: {
                name: tabName,
                type: "analysis",
            },
            setTabs,
            initialTree: loaded.tree,
            ownerId: options?.ownerId,
            store,
            signal: options?.signal,
            gameOrigin: {
                kind: "file",
                file,
                gameNumber,
            },
        });
        if (id === null) return null;

        // The tree was just read from disk, so the gate need not read it a second time.
        if (!loaded.present && gameNumber < file.numGames) {
            setFileFreshness(id, "unavailable");
        } else {
            setFileFreshness(id, "verified", { verifiedRevision: loaded.revision });
        }

        if (options?.landing) store.set(focusLandingFamily(id), options.landing);

        if (options?.panel === "practice") {
            selectStripTab(store, id, "practice");
        }

        if (options?.fromPreview) {
            applyPreviewMovesHidden(store, id);
        }

        store.set(addRecentFileAtom, {
            name: file.name,
            handle: file.handle,
            type: file.metadata.type,
        });

        return id;
    } finally {
        endOpen();
    }
}
