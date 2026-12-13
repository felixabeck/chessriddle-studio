/**
 * Opening a repertoire's tree tab (f-20261212-08, C6). Loaded on demand, so the entry bundle does
 * not carry the repertoire document.
 */
import type { Color } from "chessops";
import { getDefaultStore } from "jotai";
import type { FileMetadata } from "@/components/files/file";
import {
    activeTabAtom,
    addRecentFileAtom,
    closingTabsAtom,
    type FocusLanding,
    focusLandingFamily,
    tabsAtom,
} from "@/state/atoms";
import { cancellationError } from "@/platform/tauri";
import { setFileFreshness } from "@/state/fileFreshness";
import { beginFileOpen } from "@/state/fileStructureChange";
import { currentRepertoireDocument } from "@/state/repertoireDocument";
import { selectStripTab } from "@/state/stripTab";
import { dueTrainingTarget } from "@/components/panels/practice/fileDeckSources";
import type { TrainingTarget } from "@/components/panels/practice/runPlanner";
import type { Position } from "./practicePosition";
import { fileWorkspaceKey } from "./pathCapabilities";
import { createTab, findTreeTab, type SetTabs } from "./tabs";
import { treeTabState } from "./treeTabState";
import { locateBoardState } from "./treeReducer";

type OpenTreeTabOptions = {
    ownerId?: string;
    panel?: "practice";
    store?: ReturnType<typeof getDefaultStore>;
    signal?: AbortSignal;
    landing?: FocusLanding;
};

/**
 * Where the tree tab of `file` shows `boardState` for `side` (C6): the landing in the merged tree
 * when `side` is the repertoire's colour and the tree holds the position, else `null` — the
 * position is then shown in the game that holds it. A document that cannot be read is `null` too,
 * so the game is shown as before.
 */
export async function treeLandingOf(
    file: FileMetadata,
    boardState: string,
    side: Color,
): Promise<FocusLanding | null> {
    let document;
    try {
        document = await currentRepertoireDocument(file.handle);
    } catch {
        return null;
    }
    if (document.status !== "ready" || !document.tree || document.color !== side) return null;
    // A place the tree goes on from wins over the end of a line, so the board shows the
    // repertoire's move there (as `findRepertoirePosition` ranks a chapter's nodes).
    const root = document.tree.root;
    const found =
        locateBoardState(root, [], boardState, (node) => node.children.length > 0) ??
        locateBoardState(root, [], boardState);
    return found ? { path: found.position, boardState } : null;
}

/**
 * Where Home's due row trains `file` (C6, `dueTrainingTarget`): its tree tab (`"tree"`) or one of
 * its games. `"tree"` too when the document cannot be read whole, so the tree tab's gate says why.
 */
export async function dueTrainingTargetOf(
    file: FileMetadata,
    positions: Position[],
): Promise<TrainingTarget> {
    const document = await currentRepertoireDocument(file.handle);
    if (document.status !== "ready" || !document.complete) return "tree";
    return dueTrainingTarget(document, positions) ?? "tree";
}

/** The open of each file's tree tab that runs now: a second open of the file waits for it. */
const opening = new Map<string, Promise<string | null>>();

/**
 * Opens the tree tab of repertoire `file`, or activates the one already open (one per file, also
 * when two opens of the file run at once). Returns the tab id, or `null` when no tab was opened.
 */
export async function openTreeTab(
    file: FileMetadata,
    setTabs: SetTabs,
    options?: OpenTreeTabOptions,
): Promise<string | null> {
    const store = options?.store ?? getDefaultStore();
    const key = fileWorkspaceKey(file.handle);
    // A running open of the file is waited for; its tab is then the one to activate. Waited for
    // again when another open started meanwhile, so the check and the claim below run together.
    for (let running = opening.get(key); running; running = opening.get(key)) {
        await running.catch(() => null);
    }
    if (options?.signal?.aborted) throw cancellationError();
    const active = activateTreeTab(file, store, options);
    if (active !== undefined) return active;
    const open = createTreeTab(file, setTabs, store, options);
    opening.set(key, open);
    try {
        return await open;
    } finally {
        if (opening.get(key) === open) opening.delete(key);
    }
}

/** Activates the file's tree tab: its id, `null` when it could not be activated, else `undefined`. */
function activateTreeTab(
    file: FileMetadata,
    store: ReturnType<typeof getDefaultStore>,
    options?: OpenTreeTabOptions,
): string | null | undefined {
    // A tab being closed is no longer the file's tree tab.
    const existing = findTreeTab(
        store.get(tabsAtom),
        fileWorkspaceKey(file.handle),
        store.get(closingTabsAtom),
    );
    if (!existing) return undefined;
    if (!store.set(activeTabAtom, existing.value)) return null;
    focusTreeTab(file, existing.value, store, options);
    return existing.value;
}

function focusTreeTab(
    file: FileMetadata,
    id: string,
    store: ReturnType<typeof getDefaultStore>,
    options?: OpenTreeTabOptions,
): void {
    if (options?.landing) store.set(focusLandingFamily(id), options.landing);
    if (options?.panel === "practice") selectStripTab(store, id, "practice");
    store.set(addRecentFileAtom, {
        name: file.name,
        handle: file.handle,
        type: file.metadata.type,
    });
}

async function createTreeTab(
    file: FileMetadata,
    setTabs: SetTabs,
    store: ReturnType<typeof getDefaultStore>,
    options?: OpenTreeTabOptions,
): Promise<string | null> {
    const endOpen = beginFileOpen(fileWorkspaceKey(file.handle));
    try {
        const document = await currentRepertoireDocument(file.handle);
        if (options?.signal?.aborted) throw cancellationError();
        if (document.status !== "ready") throw document.error;
        const initialTree = await treeTabState(document, file);
        if (options?.signal?.aborted) throw cancellationError();
        // A tree tab another path opened meanwhile is the file's one tab.
        const active = activateTreeTab(file, store, options);
        if (active !== undefined) return active;
        const id = await createTab({
            tab: { name: file.name.replace(/\.pgn$/i, ""), type: "analysis" },
            setTabs,
            initialTree,
            ownerId: options?.ownerId,
            store,
            signal: options?.signal,
            gameOrigin: {
                kind: "repertoireTree",
                file: { ...file, numGames: document.gameCount },
            },
        });
        if (id === null) return null;
        // A file without a tree is checked by the gate, which says why.
        if (document.tree)
            setFileFreshness(id, "verified", { verifiedRevision: document.revision });
        else setFileFreshness(id, "unverified");
        focusTreeTab(file, id, store, options);
        return id;
    } finally {
        endOpen();
    }
}
