import { tauri } from "@/platform/tauri";
import { normalizeError, type AppError } from "@/platform/errors";
import i18n from "i18next";
import { getDefaultStore, useSetAtom, useStore } from "jotai";
import type { StoreApi } from "zustand";
import { createContext, useCallback } from "react";
import type { FileMetadata } from "@/components/files/file";
import { persistStorageWriteError } from "@/state/storageWriteError";
import { MAX_STORE_ATTEMPTS, tabStorage } from "@/state/store/tabStorage";
import { reportPersistError } from "@/state/persistError";
import {
    getTabTreeKey,
    newWorkspaceId,
    tabOwnsTree,
    tabSchema,
    type GameOrigin,
    type Tab,
} from "@/state/workspaceTypes";
import {
    activeTabAtom,
    closingTabsAtom,
    initializeWorkspace,
    reclaimTabLocalState,
    tabsAtom,
    updateTabById,
} from "@/state/atoms";
import {
    closeTreeStore,
    getCachedTreeStore,
    prepareTreeStoreRetarget,
    type TreeStore,
    type TreeStoreState,
} from "@/state/store/tree";
import { defaultPGN, parsePGN, parsePGNWithLossReport, serializeTree } from "./chess";
import { getFileGameName, pickPgnFile, readFileGame, writeFileGame } from "./files";
import { findMainlinePath, type GameHeaders, type TreeState } from "./treeReducer";
import {
    fillRepertoireColor,
    isRepertoireFile,
    needsRepertoireColor,
    repertoireFileColor,
    singleTreeChapterOf,
    singleTreeSecondGameRefusal,
} from "@/components/files/repertoireColor";
import { fileWorkspaceKey } from "./pathCapabilities";
import type {
    CollectionDescriptor,
    DatabaseHandle,
    FileWorkspaceHandle,
    NormalizedGame,
    OpenedLinkedGame,
} from "@/bindings";
import { databaseGameToTree, seedDatabaseOrientation } from "./databaseGameTree";
import { databaseHandleKey } from "./db";
import { getFileFreshness, setFileFreshness } from "@/state/fileFreshness";
import type { Workspace } from "@/state/workspace";
import { gameSignature } from "@/state/gameSignature";
export { getTabTreeKey, tabSchema, type GameOrigin, type Tab };
import {
    getTabDestinationFile,
    getTabFile,
    getTabGameNumber,
    getTabStoredFile,
    isFileBackedTab,
    isRepertoireTab,
    isTreeTab,
    type FileBackedTab,
    type TreeTab,
} from "./tabFiles";
export {
    getTabDestinationFile,
    getTabFile,
    getTabGameNumber,
    getTabStoredFile,
    isFileBackedTab,
    isRepertoireTab,
    isTreeTab,
    type FileBackedTab,
    type TreeTab,
};

export function matchesFileGameTab(
    tab: Tab | undefined,
    origin: FileBackedTab["gameOrigin"],
): tab is FileBackedTab {
    return isFileBackedTab(tab) && sameFileGameOrigin(tab.gameOrigin, origin);
}

/** The open tree tab of the file with workspace key `file`, if any (one per file). */
export function findTreeTab(tabs: readonly Tab[], file: string): TreeTab | undefined {
    return tabs.find(
        (tab): tab is TreeTab =>
            isTreeTab(tab) && fileWorkspaceKey(tab.gameOrigin.file.handle) === file,
    );
}

/** Finds an open tab already showing the given file chapter. */
export function findChapterTab(tabs: readonly Tab[], file: string, game: number): Tab | undefined {
    return tabs.find((tab) => {
        const metadata = getTabFile(tab);
        return (
            !!metadata &&
            fileWorkspaceKey(metadata.handle) === file &&
            getTabGameNumber(tab) === game
        );
    });
}

export function isPersistentGameOrigin(tab?: Tab | null): boolean {
    if (!tab) return false;
    return tab.gameOrigin.kind !== "none";
}

/** A tab that names a store destination but has no stored game yet. */
export function isDraftGameOrigin(
    origin: GameOrigin,
): origin is Extract<GameOrigin, { kind: "databaseDraft" | "fileDraft" }> {
    return origin.kind === "databaseDraft" || origin.kind === "fileDraft";
}

/** A tab's display name, prefixed by its file so same-named games stay distinguishable. */
export function tabLabelWithFile(tab: Tab | null | undefined, name: string): string {
    const file = getTabFile(tab);
    return file ? `${file.name.replace(/\.pgn$/i, "")} › ${name}` : name;
}

/** Coverage only: persistent origin, or an analysis tab of any origin. Does not read dirty. */
export function asksBeforeDiscardingChanges(tab?: Tab | null): boolean {
    if (!tab || !tabOwnsTree(tab)) return false;
    return isPersistentGameOrigin(tab) || tab.type === "analysis";
}

export const genID = newWorkspaceId;

export type SetTabs = (
    update: Tab[] | ((tabs: Tab[]) => Tab[]),
    activeTab?: string,
    onSaved?: (saved: Workspace) => void,
) => boolean;

export type FileTabPrecondition = {
    numGames: number;
    gameNumber: number;
};

export function rebindFileTabsAfterStructureChange({
    setTabs,
    fileKey,
    captured,
    count,
    ordinals,
}: {
    setTabs: SetTabs;
    fileKey: string;
    captured: ReadonlyMap<string, FileTabPrecondition>;
    count:
        | { kind: "unchanged" }
        | { kind: "changed"; originalCount: number; numGames: number; optimisticOwner?: string };
    ordinals: ReadonlyMap<number, number>;
}): { matched: boolean; saved: boolean } {
    let matched = false;
    const saved = setTabs((tabs) =>
        tabs.map((tab) => {
            // A tree tab holds no game number; it follows the file's new count.
            if (isTreeTab(tab)) {
                if (
                    count.kind === "unchanged" ||
                    fileWorkspaceKey(tab.gameOrigin.file.handle) !== fileKey ||
                    tab.gameOrigin.file.numGames === count.numGames
                )
                    return tab;
                matched = true;
                return {
                    ...tab,
                    gameOrigin: {
                        ...tab.gameOrigin,
                        file: { ...tab.gameOrigin.file, numGames: count.numGames },
                    },
                };
            }
            if (!isFileBackedTab(tab) || fileWorkspaceKey(tab.gameOrigin.file.handle) !== fileKey)
                return tab;
            const before = captured.get(tab.value);
            const current = tab.gameOrigin;
            if (
                !before ||
                current.gameNumber !== before.gameNumber ||
                (count.kind === "changed" &&
                    (before.numGames !== count.originalCount ||
                        current.file.numGames !==
                            (tab.value === count.optimisticOwner
                                ? count.numGames
                                : before.numGames)))
            )
                return tab;
            matched = true;
            const gameNumber = ordinals.get(current.gameNumber) ?? current.gameNumber;
            const numGames = count.kind === "unchanged" ? current.file.numGames : count.numGames;
            if (current.file.numGames === numGames && current.gameNumber === gameNumber) return tab;
            return {
                ...tab,
                gameOrigin: {
                    ...current,
                    gameNumber,
                    file: count.kind === "unchanged" ? current.file : { ...current.file, numGames },
                },
            };
        }),
    );
    return { matched, saved };
}

/** After a Library sidecar type or name write, keep open tabs on the same handle in sync. */
export function patchFileTabsSidecar({
    setTabs,
    fileKey,
    name,
    metadata,
}: {
    setTabs: SetTabs;
    fileKey: string;
    name: string;
    metadata: FileMetadata["metadata"];
}): boolean {
    return setTabs((tabs) =>
        tabs.map((tab) => {
            const origin = tab.gameOrigin;
            if (
                origin.kind !== "file" &&
                origin.kind !== "temp_file" &&
                origin.kind !== "fileDraft" &&
                origin.kind !== "repertoireTree"
            )
                return tab;
            if (fileWorkspaceKey(origin.file.handle) !== fileKey) return tab;
            const file = origin.file;
            if (
                file.name === name &&
                file.metadata.type === metadata.type &&
                file.metadata.tags.length === metadata.tags.length &&
                file.metadata.tags.every((tag, index) => tag === metadata.tags[index])
            )
                return tab;
            return {
                ...tab,
                gameOrigin: {
                    ...origin,
                    file: { ...file, name, metadata },
                },
            };
        }),
    );
}

/** Acknowledges the canonical persisted successor before workspace observers run. */
export type UpdateTab = (
    tabId: string,
    update: React.SetStateAction<Tab>,
    onAdmitted?: (successor: Tab) => void,
) => boolean;

/** Live access stays inside the caller's workspace provider, including durable refusal. */
export function useTabActions() {
    const workspace = useStore();
    const setTabs = useSetAtom(tabsAtom);
    const getTab = useCallback(
        (id: string) => workspace.get(tabsAtom).find((tab) => tab.value === id),
        [workspace],
    );
    const updateTab = useCallback(
        (id: string, update: React.SetStateAction<Tab>, onAdmitted?: (successor: Tab) => void) =>
            updateTabById(setTabs, id, update, onAdmitted),
        [setTabs],
    );
    return { workspace, getTab, updateTab };
}

export function sameTabOwner(current: Tab | undefined, captured: Tab): current is Tab {
    return (
        !!current &&
        current.value === captured.value &&
        getTabTreeKey(current) === getTabTreeKey(captured)
    );
}

export const AddGameContext = createContext<((owner: Tab | undefined) => Promise<void>) | null>(
    null,
);

type AddGameLease = { owner: FileBackedTab };
type AddGameAdmission = { lease: AddGameLease | null; listeners: Set<() => void> };
// One pending Add Game per live store/generation. Weak keys retain no retired store, and an
// empty admission is removed after its last view unsubscribes. Recovery append has its own owner.
const addGameAdmissions = new WeakMap<TreeStore, AddGameAdmission>();

function addGameAdmission(store: TreeStore): AddGameAdmission {
    let admission = addGameAdmissions.get(store);
    if (!admission) {
        admission = { lease: null, listeners: new Set() };
        addGameAdmissions.set(store, admission);
    }
    return admission;
}

function publishAddGameAdmission(store: TreeStore, admission: AddGameAdmission) {
    for (const listener of admission.listeners) listener();
    if (!admission.lease && !admission.listeners.size) addGameAdmissions.delete(store);
}

export function getAddGameLease(store: TreeStore) {
    return addGameAdmissions.get(store)?.lease ?? null;
}

export function subscribeAddGame(store: TreeStore, listener: () => void) {
    const admission = addGameAdmission(store);
    admission.listeners.add(listener);
    return () => {
        admission.listeners.delete(listener);
        publishAddGameAdmission(store, admission);
    };
}

/** Add Game completion belongs to the captured workspace and cached store, not a view. */
export async function appendBlankGame({
    captured,
    store,
    workspace,
    getTab,
    updateTab,
    onError,
    uncertainMessage,
    changedMessage,
}: {
    captured: Tab | undefined;
    store: TreeStore;
    workspace: ReturnType<typeof getDefaultStore>;
    getTab: (id: string) => Tab | undefined;
    updateTab: UpdateTab;
    onError: (error: unknown) => void;
    uncertainMessage: string;
    changedMessage: string;
}): Promise<void> {
    if (!isFileBackedTab(captured)) return;
    const ownerId = captured.value;
    let completionOwner = captured;
    const owns = () => {
        const current = getTab(ownerId);
        return (
            sameTabOwner(current, completionOwner) &&
            matchesFileGameTab(current, completionOwner.gameOrigin) &&
            getCachedTreeStore(ownerId) === store
        );
    };
    if (!owns()) return;
    const admission = addGameAdmission(store);
    if (
        admission.lease &&
        sameTabOwner(captured, admission.lease.owner) &&
        matchesFileGameTab(captured, admission.lease.owner.gameOrigin)
    )
        return;
    const lease = { owner: captured };
    admission.lease = lease;
    publishAddGameAdmission(store, admission);
    const before = getFileFreshness(ownerId);
    const claimed = setFileFreshness(ownerId, "appending");
    const notifyError = (error: unknown) => {
        if (owns()) onError(error);
    };
    const unverified = () =>
        setFileFreshness(ownerId, "unverified", {
            errorMessage: getFileFreshness(ownerId).errorMessage,
        });
    let writeAttempted = false;
    let replacementAttempted = false;
    const refreshFileCount = async () => {
        try {
            const count = await tauri.countPgnGames(captured.gameOrigin.file.handle);
            if (!owns()) return { ok: true as const };
            const committed = updateTab(ownerId, (previous) => {
                return {
                    ...previous,
                    gameOrigin: {
                        ...(previous as FileBackedTab).gameOrigin,
                        file: { ...(previous as FileBackedTab).gameOrigin.file, numGames: count },
                    },
                };
            });
            // Refusal carries no error because the workspace boundary reports the storage diagnostic.
            return { ok: committed };
        } catch (error) {
            return { ok: false as const, error };
        }
    };
    try {
        const newGame = await parsePGN(defaultPGN());
        if (!owns()) return;
        // A blank game added to a repertoire takes the file's color, or it would count as White.
        const file = (getTab(ownerId) as FileBackedTab).gameOrigin.file;
        const color = isRepertoireFile(file) ? await repertoireFileColor(file) : null;
        if (!owns()) return;
        if (color) newGame.headers.orientation = color;
        const pgn = color ? serializeTree(newGame) : defaultPGN();
        const latest = getTab(ownerId)! as FileBackedTab;
        const origin = latest.gameOrigin;
        const gameNumber = origin.file.numGames;
        writeAttempted = true;
        const written = await writeFileGame(origin.file.handle, gameNumber, pgn, {
            kind: "append",
        });
        if (!owns()) return;
        if (written.stamp === null || written.revision === null) {
            const countRefresh = await refreshFileCount();
            if (!owns()) return;
            unverified();
            notifyError({
                category: "applied-despite-error",
                message: uncertainMessage,
            });
            if (!countRefresh.ok && "error" in countRefresh) notifyError(countRefresh.error);
            return;
        }
        // Once replacement starts, an exception can follow durable workspace admission.
        // Count repair would publish the old owner over that admitted candidate.
        replacementAttempted = true;
        const replacement = replaceFileGame({
            store: workspace,
            owner: captured,
            treeStore: store,
            snapshot: store.getState(),
            tree: {
                ...newGame,
                sourceStamp: written.stamp,
                ...(written.linked ? { linkedSource: written.linked } : {}),
            },
            page: gameNumber,
            appendCount: gameNumber + 1,
            isCurrent: owns,
            onAdmitted: (successor) => {
                completionOwner = successor;
            },
        });
        if (replacement.kind === "committed") {
            if (owns())
                setFileFreshness(ownerId, "verified", { verifiedRevision: written.revision });
        } else if (owns()) unverified();
    } catch (error) {
        if (!owns()) return;
        const normalized = normalizeError(error);
        const countRefresh =
            writeAttempted && !replacementAttempted
                ? await refreshFileCount()
                : { ok: true as const };
        if (!owns()) return;
        if (writeAttempted) unverified();
        let visibleError: unknown = normalized;
        if (writeAttempted && normalized.backendCategory === "stale-game") {
            // Durable refusal already reports storage failure. It cannot claim a refreshed count.
            if (!countRefresh.ok && !("error" in countRefresh)) return;
            visibleError = countRefresh.ok
                ? { category: "validation", message: changedMessage }
                : countRefresh.error;
        } else if (writeAttempted) {
            visibleError = {
                ...normalized,
                message: `${uncertainMessage} ${normalized.message}`,
            };
        }
        notifyError(visibleError);
    } finally {
        // A parse failure may restore only its own presentation claim, never a newer Save result.
        if (owns() && getFileFreshness(ownerId) === claimed) {
            setFileFreshness(ownerId, before.state, before);
        }
        if (admission.lease === lease) {
            admission.lease = null;
            publishAddGameAdmission(store, admission);
        }
    }
}

type StagedAdmissionResult =
    | { kind: "committed"; id: string }
    | { kind: "refused"; stage: "tree" | "workspace" };

export type StagedTab = { kind: "staged"; id: string; seeded: boolean };

/**
 * Writes a new tab's tree under a fresh id without admitting the tab. Admit it with
 * `commitStagedTab` or remove it with `rollbackStagedTab`; until then the stored tree belongs to
 * the caller. A refused seed has already been rolled back and reported.
 */
export function stageTab({
    seed,
    existingTabIds,
    requestedId,
}: {
    seed?: (id: string) => void;
    existingTabIds?: Iterable<string>;
    /** A known id (a restored unsaved game keeps its own); refused when already stored. */
    requestedId?: string;
}): StagedTab | { kind: "refused"; stage: "tree" | "workspace" } {
    initializeWorkspace();
    if (requestedId !== undefined && !isFreeTabId(requestedId)) {
        return { kind: "refused", stage: "workspace" };
    }
    const id = requestedId ?? genID(existingTabIds);
    if (seed) {
        try {
            seed(id);
        } catch (error) {
            reportPersistError(persistStorageWriteError(error));
            rollbackCreatedTree(id);
            return { kind: "refused", stage: "tree" };
        }
    }
    return { kind: "staged", id, seeded: seed !== undefined };
}

/**
 * Admits a staged tab through `commit`; a returned refusal removes its staged tree.
 * A thrown commit is an application exception, never definite admission refusal, so the
 * staged tree is left for the caller.
 */
export function commitStagedTab(
    staged: StagedTab,
    commit: (id: string) => boolean,
): StagedAdmissionResult {
    // Admission publishes urgently, never in a transition: a caller that navigates to the
    // board after this returns must render the new active tab on that first board render,
    // or a panel click lands on the previous tab and is lost (f-20261125-23, d-20261126-26).
    if (commit(staged.id)) return { kind: "committed", id: staged.id };
    rollbackStagedTab(staged);
    return { kind: "refused", stage: "workspace" };
}

/** Removes a staged tab's tree that will never be admitted. */
export function rollbackStagedTab(staged: StagedTab) {
    if (staged.seeded) rollbackCreatedTree(staged.id);
}

function stageAndCommitTab({
    seed,
    existingTabIds,
    commit,
    requestedId,
}: {
    seed?: (id: string) => void;
    existingTabIds?: Iterable<string>;
    commit: (freshId: string) => boolean;
    /** A known id (a restored unsaved game keeps its own); refused when already stored. */
    requestedId?: string;
}): StagedAdmissionResult {
    const staged = stageTab({ seed, existingTabIds, requestedId });
    if (staged.kind === "refused") return staged;
    return commitStagedTab(staged, commit);
}

function isFreeTabId(id: string): boolean {
    try {
        return sessionStorage.getItem(id) === null;
    } catch {
        return false;
    }
}

export function commitNewTab({
    tab,
    setTabs,
    seed,
    existingTabIds,
    id,
}: {
    tab: Omit<Tab, "value">;
    setTabs: SetTabs;
    seed?: (id: string) => void;
    existingTabIds?: Iterable<string>;
    id?: string;
}): string | null {
    const result = stageAndCommitTab({
        seed,
        existingTabIds,
        requestedId: id,
        commit: (id) =>
            setTabs((prev) => {
                const nextTab = { ...tab, value: id, treeKey: undefined };
                return prev.length === 0 ||
                    (prev.length === 1 && prev[0].type === "new" && tab.type !== "new")
                    ? [nextTab]
                    : [...prev, nextTab];
            }, id),
    });
    return result.kind === "committed" ? result.id : null;
}

function rollbackCreatedTree(id: string) {
    // Only seed failure or a returned refusal proves that deleting the staged tree is safe.
    if (!tabStorage.removeTreeSafely(id)) {
        tabStorage.recordFailedAdmission(id);
    }
}

export type ReplaceNewTabResult =
    | { kind: "committed"; id: string }
    | { kind: "superseded" }
    | { kind: "refused"; stage: "tree" | "workspace" };

export type ReplaceTabGameResult =
    | { kind: "committed"; treeKey: string }
    | { kind: "superseded" }
    | { kind: "refused"; stage: "tree" | "workspace" };

export type ReplaceFileGameResult = ReplaceTabGameResult;

export function replaceNewTab({
    store,
    ownerId,
    tab,
    tree,
}: {
    store: ReturnType<typeof getDefaultStore>;
    ownerId: string;
    tab: Omit<Tab, "value">;
    tree?: TreeState;
}): ReplaceNewTabResult {
    const tabs = store.get(tabsAtom);
    const ownerIndex = tabs.findIndex((current) => current.value === ownerId);
    if (
        ownerIndex === -1 ||
        tabs[ownerIndex]?.type !== "new" ||
        store.get(closingTabsAtom).has(ownerId)
    ) {
        return { kind: "superseded" };
    }

    const result = stageAndCommitTab({
        seed: tree ? (freshId) => tabStorage.seed(freshId, tree) : undefined,
        existingTabIds: tabs.flatMap((current) => [current.value, getTabTreeKey(current)]),
        commit: (freshId) => {
            const activeTab = store.get(activeTabAtom);
            const committed = store.set(
                tabsAtom,
                (currentTabs) =>
                    currentTabs.map((current, index) =>
                        index === ownerIndex
                            ? { ...tab, value: freshId, treeKey: undefined }
                            : current,
                    ),
                activeTab === ownerId ? freshId : undefined,
            );
            if (committed) {
                reclaimTabLocalState(ownerId, getTabTreeKey(tabs[ownerIndex]));
                closeTreeStore(ownerId);
            }
            return committed;
        },
    });
    return result;
}

/** File tabs follow their file game across file/temp-file kinds; other origins must match exactly. */
function sameGameOrigin(left: GameOrigin, right: GameOrigin): boolean {
    return left.kind === "file" || left.kind === "temp_file"
        ? sameFileGameOrigin(left, right)
        : sameOrigin(left, right);
}

/**
 * Stage a fresh durable generation of a tab's game without changing the logical tab or its runtime
 * owners. `successor` names the tab's new name and origin from the committed tab; the replacement
 * is refused as superseded unless the tab, its origin, its cached tree store and the tree snapshot
 * are all still the owner's.
 */
export function replaceTabGame<T extends Tab>({
    store,
    owner,
    treeStore,
    snapshot,
    tree,
    successor,
    isCurrent,
    onAdmitted,
}: {
    store: ReturnType<typeof getDefaultStore>;
    owner: T;
    treeStore: TreeStore;
    snapshot: Pick<TreeState, "root" | "headers">;
    tree: TreeState;
    successor: (current: T) => Pick<Tab, "name" | "gameOrigin">;
    isCurrent: () => boolean;
    onAdmitted?: (successor: T) => void;
}): ReplaceTabGameResult {
    const oldKey = getTabTreeKey(owner);
    const owns = () => {
        const current = store.get(tabsAtom).find((tab) => tab.value === owner.value);
        const live = treeStore.getState();
        return (
            isCurrent() &&
            sameTabOwner(current, owner) &&
            !store.get(closingTabsAtom).has(owner.value) &&
            sameGameOrigin(current.gameOrigin, owner.gameOrigin) &&
            getCachedTreeStore(owner.value) === treeStore &&
            live.root === snapshot.root &&
            live.headers === snapshot.headers
        );
    };
    if (!owns()) return { kind: "superseded" };
    let superseded = false;
    let install!: () => void;
    const result = stageAndCommitTab({
        seed: (id) => {
            const replacement = prepareTreeStoreRetarget(owner.value, id, tree);
            install = replacement;
            tabStorage.seed(id, replacement.state);
        },
        existingTabIds: store.get(tabsAtom).flatMap((tab) => [tab.value, getTabTreeKey(tab)]),
        commit: (id) => {
            if (!owns()) {
                superseded = true;
                return false;
            }
            return store.set(
                tabsAtom,
                (tabs) =>
                    tabs.map((tab) =>
                        tab.value === owner.value
                            ? { ...tab, ...successor(tab as T), treeKey: id }
                            : tab,
                    ),
                undefined,
                (saved) => {
                    try {
                        onAdmitted?.(saved.tabs.find((tab) => tab.value === owner.value)! as T);
                    } finally {
                        install();
                    }
                },
            );
        },
    });
    if (superseded) return { kind: "superseded" };
    if (result.kind === "committed") {
        tabStorage.removeTreeSafely(oldKey);
        return { kind: "committed", treeKey: result.id };
    }
    return result;
}

/** Replace a file tab's game with game `page` of its file (or a just appended game). */
export function replaceFileGame({
    page,
    appendCount,
    tree,
    ...rest
}: {
    store: ReturnType<typeof getDefaultStore>;
    owner: FileBackedTab;
    treeStore: TreeStore;
    snapshot: Pick<TreeState, "root" | "headers">;
    tree: TreeState;
    page: number;
    appendCount?: number;
    isCurrent: () => boolean;
    onAdmitted?: (successor: FileBackedTab) => void;
}): ReplaceFileGameResult {
    return replaceTabGame({
        ...rest,
        tree,
        successor: (tab) => ({
            name: getFileGameName(tree.headers, tab.gameOrigin.file),
            gameOrigin:
                appendCount === undefined
                    ? { ...tab.gameOrigin, gameNumber: page }
                    : {
                          kind: "file" as const,
                          gameNumber: page,
                          file: { ...tab.gameOrigin.file, numGames: appendCount },
                      },
        }),
    });
}

export async function runTabCreation({
    create,
    onSuccess,
    onError,
}: {
    create: () => Promise<string | null> | string | null;
    onSuccess?: (id: string) => void | Promise<void>;
    onError: (error: unknown) => void;
}): Promise<string | null> {
    try {
        const id = await create();
        if (id === null) return null;
        await onSuccess?.(id);
        return id;
    } catch (error) {
        onError(error);
        return null;
    }
}

export type DatabaseGameOrigin = Extract<GameOrigin, { kind: "database" }>;

/** A database game prepared for admission, exactly as a fresh database open builds it. */
export type SeededDatabaseGame = {
    /** The row as stored now. */
    game: NormalizedGame;
    name: string;
    tree: TreeState;
    /** The database origin, or the file game's origin when the row indexes a linked file game. */
    origin: GameOrigin;
};

/**
 * The origin a tab opened fresh for a stored database game gets, with the linked file game the row
 * indexes: the file chapter when the row is a game of a linked collection, otherwise the database
 * game itself. One step for a fresh open (`seedDatabaseGame`) and for finding a tab that already
 * holds the game (`openReviewedGame`, plan 13 T3). `stored` is the row as stored now.
 */
export async function storedGameOrigin(
    origin: DatabaseGameOrigin,
    stored: NormalizedGame,
    signal?: AbortSignal,
): Promise<{ origin: GameOrigin; linked: OpenedLinkedGame | null }> {
    const databaseOrigin: DatabaseGameOrigin = {
        ...origin,
        gameId: stored.id,
        linked: stored.linked ?? undefined,
    };
    const linked = await tauri.resolveLinkedGame(
        databaseOrigin.database,
        databaseOrigin.gameId,
        databaseOrigin.linked ?? null,
        ...(signal ? ([{ signal }] as const) : ([] as const)),
    );
    if (!linked) return { origin: databaseOrigin, linked: null };
    return {
        origin: {
            kind: "file",
            gameNumber: linked.ordinal,
            file: {
                type: "file",
                handle: linked.file,
                name: linked.name,
                numGames: linked.numGames,
                metadata: { type: linked.purpose, tags: [] },
                lastModified: Date.now(),
            },
        },
        linked,
    };
}

/**
 * Everything a database game tab needs before admission: the row as stored now, the linked file
 * game it may index, the tree with its row stamp, and the seeded board orientation. `presetTree`
 * replaces the row's own tree unless the row resolves to a linked file game.
 */
export async function seedDatabaseGame({
    origin,
    game,
    presetTree,
    position,
    signal,
}: {
    origin: DatabaseGameOrigin;
    game?: NormalizedGame;
    presetTree?: TreeState;
    position?: number[];
    signal?: AbortSignal;
}): Promise<SeededDatabaseGame> {
    const readOptions = signal ? ([{ signal }] as const) : ([] as const);
    const current = await tauri.getDbGame(
        origin.database,
        origin.gameId,
        game?.linked ? { locator: game.linked, signature: gameSignature(game) } : null,
        ...readOptions,
    );
    if (current.kind === "missing") {
        throw {
            category: "not-found",
            message: i18n.t("Databases.Game.NoLongerExists"),
        } satisfies AppError;
    }
    const stored = current.game;
    const { origin: seededOrigin, linked } = await storedGameOrigin(origin, stored, signal);
    let tree = presetTree;
    if (linked) {
        const parsed = await parsePGN(linked.game.pgn);
        tree = {
            ...parsed,
            sourceStamp: linked.game.stamp,
            linkedSource: linked.locator,
        } as TreeState;
    }
    if (!tree) {
        tree = await databaseGameToTree(stored);
        if (position) tree.position = position;
    }
    await seedDatabaseOrientation(tree, origin.database, stored.id);
    return {
        game: stored,
        name: `${stored.white} - ${stored.black}`,
        tree,
        origin: seededOrigin,
    };
}

export async function createTab({
    tab,
    setTabs,
    pgn,
    headers,
    gameOrigin,
    position,
    targetFens,
    initialTree,
    databaseGame,
    existingTabIds,
    ownerId,
    store,
    signal,
}: {
    tab: Omit<Tab, "value" | "gameOrigin">;
    setTabs: SetTabs;
    pgn?: string;
    headers?: GameHeaders;
    gameOrigin?: GameOrigin;
    position?: number[];
    /**
     * FENs to land on, in order of preference: after the tree is built, the cursor moves to the
     * first mainline node with the earliest-listed position the mainline reaches, replacing
     * `position`. Without a match the cursor stays where it was seeded.
     */
    targetFens?: readonly string[];
    initialTree?: TreeState;
    databaseGame?: NormalizedGame;
    existingTabIds?: Iterable<string>;
    ownerId?: string;
    store?: ReturnType<typeof getDefaultStore>;
    signal?: AbortSignal;
}): Promise<string | null> {
    let treeToSeed: TreeState | undefined = initialTree;
    if (gameOrigin?.kind === "database") {
        const seeded = await seedDatabaseGame({
            origin: gameOrigin,
            game: databaseGame,
            presetTree: treeToSeed,
            position,
            signal,
        });
        treeToSeed = seeded.tree;
        gameOrigin = seeded.origin;
        tab = { ...tab, name: seeded.name };
    }

    if (!treeToSeed && databaseGame) {
        treeToSeed = await databaseGameToTree(databaseGame);
        treeToSeed.sourceStamp = null;
        if (position) treeToSeed.position = position;
    }

    if (!treeToSeed && pgn !== undefined) {
        const tree = await parsePGN(pgn, headers?.fen);
        if (headers) {
            tree.headers = headers;
            if (position) {
                tree.position = position;
            }
        }
        treeToSeed = tree;
    }

    // The tree is final here, so the path cannot outlive a mutation.
    if (treeToSeed && targetFens !== undefined) {
        const path = findMainlinePath(treeToSeed.root, targetFens);
        if (path) treeToSeed.position = path;
    }

    const preparedTab = { ...tab, gameOrigin: gameOrigin ?? { kind: "none" as const } };
    if (signal?.aborted) return null;
    if (ownerId !== undefined) {
        const result = replaceNewTab({
            store: store ?? getDefaultStore(),
            ownerId,
            tab: preparedTab,
            tree: treeToSeed,
        });
        return result.kind === "committed" ? result.id : null;
    }

    return commitNewTab({
        tab: preparedTab,
        setTabs,
        seed: treeToSeed ? (id) => tabStorage.seed(id, treeToSeed) : undefined,
        existingTabIds,
    });
}

export type SaveResult =
    | "saved"
    | "cancelled"
    | "conflict"
    | "superseded"
    | { status: "failed"; error: AppError };

export function serializeStoreTree(store: StoreApi<TreeStoreState>): string {
    return serializeTree(store.getState());
}

export { serializeTree };

function isSameFileGame(
    origin: FileBackedTab["gameOrigin"],
    handle: FileWorkspaceHandle,
    gameNumber: number,
): boolean {
    return (
        fileWorkspaceKey(origin.file.handle) === fileWorkspaceKey(handle) &&
        origin.gameNumber === gameNumber
    );
}

export function sameFileGameOrigin(left: GameOrigin, right: GameOrigin): boolean {
    if (left.kind === "file" || left.kind === "temp_file") {
        return (
            (right.kind === "file" || right.kind === "temp_file") &&
            isSameFileGame(left, right.file.handle, right.gameNumber)
        );
    }
    return false;
}

export function isTabOfFileGame(
    tab: Tab | undefined,
    handle: FileWorkspaceHandle,
    gameNumber: number,
): tab is FileBackedTab {
    return isFileBackedTab(tab) && isSameFileGame(tab.gameOrigin, handle, gameNumber);
}

export function sameOrigin(left: GameOrigin, right: GameOrigin): boolean {
    if (left.kind !== right.kind) return false;
    if (left.kind === "file" || left.kind === "temp_file") {
        return sameFileGameOrigin(left, right);
    }
    if (left.kind === "fileDraft" || left.kind === "repertoireTree") {
        return (
            right.kind === left.kind &&
            fileWorkspaceKey(left.file.handle) === fileWorkspaceKey(right.file.handle)
        );
    }
    if (left.kind === "database") {
        return (
            right.kind === "database" &&
            left.gameId === right.gameId &&
            databaseHandleKey(left.database) === databaseHandleKey(right.database)
        );
    }
    if (left.kind === "databaseDraft") {
        return (
            right.kind === "databaseDraft" &&
            databaseHandleKey(left.database) === databaseHandleKey(right.database)
        );
    }
    return true;
}

export type SaveDestination =
    | { kind: "database"; database: DatabaseHandle }
    | { kind: "file"; file: FileWorkspaceHandle };

export function isCurrentOriginDestination(
    tab: Tab | null | undefined,
    destination: SaveDestination,
): boolean {
    if (!tab) return false;
    if (destination.kind === "database") {
        return (
            tab.gameOrigin.kind === "database" &&
            databaseHandleKey(tab.gameOrigin.database) === databaseHandleKey(destination.database)
        );
    }
    return (
        (tab.gameOrigin.kind === "file" || tab.gameOrigin.kind === "repertoireTree") &&
        fileWorkspaceKey(tab.gameOrigin.file.handle) === fileWorkspaceKey(destination.file)
    );
}

function sourceChanged(tabId: string): SaveResult {
    setFileFreshness(tabId, "conflict", { conflictReason: "save-refused" });
    return "conflict";
}

function failed(error: unknown): Extract<SaveResult, { status: "failed" }> {
    return { status: "failed", error: normalizeError(error) };
}

type StoreKeyRequest =
    | { kind: "file"; file: FileMetadata }
    | { kind: "database"; database: DatabaseHandle };

type ResolvedStoreTarget =
    | { kind: "file"; key: string; file: FileMetadata }
    | { kind: "database"; key: string; database: DatabaseHandle };

type StoreKeyResolution =
    | { status: "resolved"; target: ResolvedStoreTarget }
    | { status: "failed"; error: Extract<SaveResult, { status: "failed" }> };

type StoreReservation = {
    request: StoreKeyRequest;
    key: Promise<StoreKeyResolution>;
    result: Promise<SaveResult>;
};

type SaveFlight = {
    saves: Set<Promise<SaveResult>>;
    storing?: StoreReservation;
};
// A live tab has one cached tree. Weak ownership lets a retired generation settle independently.
const saveFlights = new WeakMap<StoreApi<TreeStoreState>, SaveFlight>();
function saveFlight(store: StoreApi<TreeStoreState>): SaveFlight {
    let flight = saveFlights.get(store);
    if (!flight) {
        flight = { saves: new Set() };
        saveFlights.set(store, flight);
    }
    return flight;
}
function settleSave(store: StoreApi<TreeStoreState>, flight: SaveFlight) {
    if (!flight.saves.size && !flight.storing) saveFlights.delete(store);
}

function fileStoreKey(handle: FileWorkspaceHandle): string {
    return `file:${fileWorkspaceKey(handle)}`;
}

function collectionFileMetadata(collection: CollectionDescriptor): FileMetadata {
    return {
        type: "file",
        handle: collection.file,
        name: collection.name,
        numGames: 0,
        metadata: { type: "game", tags: [] },
        lastModified: Date.now(),
    };
}

function sameStoreRequest(left: StoreKeyRequest, right: StoreKeyRequest): boolean {
    if (left.kind === "file" && right.kind === "file") {
        return fileWorkspaceKey(left.file.handle) === fileWorkspaceKey(right.file.handle);
    }
    if (left.kind === "database" && right.kind === "database") {
        return databaseHandleKey(left.database) === databaseHandleKey(right.database);
    }
    return false;
}

function resolveStoreKey(request: StoreKeyRequest): Promise<StoreKeyResolution> {
    if (request.kind === "file") {
        return Promise.resolve({
            status: "resolved",
            target: {
                kind: "file",
                key: fileStoreKey(request.file.handle),
                file: request.file,
            },
        });
    }
    return tauri.collectionForDatabase(request.database).then(
        (collection) => {
            if (collection && collection.status !== "ready") {
                return {
                    status: "failed" as const,
                    error: failed({
                        category: "validation",
                        message: i18n.t("Collections.Unavailable"),
                    }),
                };
            }
            if (collection) {
                return {
                    status: "resolved" as const,
                    target: {
                        kind: "file",
                        key: fileStoreKey(collection.file),
                        file: collectionFileMetadata(collection),
                    },
                };
            }
            return {
                status: "resolved" as const,
                target: {
                    kind: "database",
                    key: `database:${databaseHandleKey(request.database)}`,
                    database: request.database,
                },
            };
        },
        (error) => ({ status: "failed" as const, error: failed(error) }),
    );
}

function withStoreFlight(
    args: SaveArguments,
    request: StoreKeyRequest,
    action: (tab: Tab, target: ResolvedStoreTarget) => Promise<SaveResult>,
): Promise<SaveResult> {
    const owner = args.tab;
    if (!owner) return Promise.resolve(failed(new Error("There is no active tab to save.")));
    const flight = saveFlight(args.store);
    // A repeated submission to the same request belongs to the pending attempt.
    if (flight.storing && sameStoreRequest(flight.storing.request, request)) {
        return flight.storing.result;
    }
    const previous = flight.storing;
    const pendingSaves = [...flight.saves];
    const key = resolveStoreKey(request);
    const start = async (): Promise<SaveResult> => {
        const [resolved, previousResolved] = previous
            ? await Promise.all([key, previous.key])
            : [await key, undefined];
        if (resolved.status === "failed") return resolved.error;
        if (previous) {
            if (
                previousResolved?.status === "resolved" &&
                previousResolved.target.key === resolved.target.key
            ) {
                return previous.result;
            }
            await Promise.allSettled([previous.result]);
        }
        if (pendingSaves.length) await Promise.allSettled(pendingSaves);
        const current = args.getTab(owner.value);
        if (
            !sameTabOwner(current, owner) ||
            (!previous && !pendingSaves.length && !sameOrigin(current.gameOrigin, owner.gameOrigin))
        ) {
            return "superseded";
        }
        return action(current, resolved.target);
    };
    const result = start();
    const reservation: StoreReservation = { request, key, result };
    flight.storing = reservation;
    const cleanup = () => {
        if (flight.storing === reservation) flight.storing = undefined;
        settleSave(args.store, flight);
    };
    void result.then(cleanup, cleanup);
    return result;
}

function uncertainStore(): SaveResult {
    return failed({
        category: "applied-despite-error",
        message: i18n.t("Board.Database.MayHaveBeenAdded"),
    });
}

type SaveArguments = {
    tab: Tab | undefined;
    updateTab: UpdateTab;
    getTab: (tabId: string) => Tab | undefined;
    store: StoreApi<TreeStoreState>;
    isUserSave?: boolean;
    /** An autosave queued behind another save skips when that save already left the tree clean. */
    skipIfClean?: boolean;
    /**
     * Called when a write was issued and its outcome is unknown (the tab becomes unverified):
     * the read-back has no stamp, or the backend reports the write applied despite an error.
     * Every other failure happened before anything was replaced.
     */
    onUncertainWrite?: () => void;
};

export function saveToDatabase(
    args: SaveArguments & { database: DatabaseHandle },
): Promise<SaveResult> {
    return withStoreFlight(args, { kind: "database", database: args.database }, (tab, target) =>
        applyResolvedStore({ ...args, tab, target }),
    );
}

/** Store the current game into a Library PGN file (append at the re-counted index). */
export function saveToLibraryFile(
    args: SaveArguments & { file: FileMetadata },
): Promise<SaveResult> {
    return withStoreFlight(args, { kind: "file", file: args.file }, (tab, target) =>
        applyResolvedStore({ ...args, tab, target }),
    );
}

function applyResolvedStore({
    tab,
    store,
    getTab,
    updateTab,
    target,
}: SaveArguments & { tab: Tab; target: ResolvedStoreTarget }): Promise<SaveResult> {
    if (target.kind === "file") {
        return storeIntoPgnFile({ tab, store, getTab, updateTab, file: target.file });
    }
    return insertIntoDatabase({ tab, store, getTab, updateTab, database: target.database });
}

type StoreWriteContext = {
    tab: Tab;
    store: StoreApi<TreeStoreState>;
    getTab: (tabId: string) => Tab | undefined;
    updateTab: UpdateTab;
    destination: string;
};

async function runStoreAttempt(
    ctx: StoreWriteContext,
    write: (helpers: {
        owns: () => boolean;
        pgn: string;
        clearAttempt: () => void;
        setCompletionOwner: (successor: Tab) => void;
        markAttempted: () => void;
    }) => Promise<SaveResult>,
    options?: { insertConflictIsNoWrite?: boolean },
): Promise<SaveResult> {
    let completionOwner = ctx.tab;
    const owns = () => {
        const current = ctx.getTab(ctx.tab.value);
        return (
            sameTabOwner(current, completionOwner) &&
            sameOrigin(current.gameOrigin, completionOwner.gameOrigin) &&
            (!getCachedTreeStore(ctx.tab.value) || getCachedTreeStore(ctx.tab.value) === ctx.store)
        );
    };
    let destination: string | undefined;
    let attempted = false;
    let inserting = false;
    const clearAttempt = () => {
        ctx.store
            .getState()
            .setStoreAttempts(
                (ctx.store.getState().storeAttempts ?? []).filter((key) => key !== destination),
            );
        tabStorage.flush();
    };
    try {
        if (!owns()) return "superseded";
        if (ctx.store.getState().root.children.length === 0) {
            return failed({ category: "validation", message: i18n.t("Board.Save.NoMoves") });
        }
        destination = ctx.destination;
        const attempts = ctx.store.getState().storeAttempts ?? [];
        if (attempts.includes(destination) || attempts.length >= MAX_STORE_ATTEMPTS) {
            return uncertainStore();
        }
        const pgn = serializeStoreTree(ctx.store);
        ctx.store.getState().setStoreAttempts([...attempts, destination]);
        const key = getTabTreeKey(ctx.tab);
        const failedTabs = tabStorage.flush();
        if (
            failedTabs.includes(key) ||
            !tabStorage.read<TreeState>(key)?.state.storeAttempts?.includes(destination)
        ) {
            clearAttempt();
            return failed({
                category: "unexpected",
                message: i18n.t("FileFreshness.CouldNotPrepareAppend"),
            });
        }
        if (!owns()) return "superseded";
        return await write({
            owns,
            pgn,
            clearAttempt,
            setCompletionOwner: (successor) => {
                completionOwner = successor;
            },
            markAttempted: () => {
                attempted = true;
                if (options?.insertConflictIsNoWrite) inserting = true;
            },
        });
    } catch (error) {
        const failure = failed(error);
        // These typed rejections precede a write or roll the transaction back. A transport or
        // durability failure provides no such evidence and must retain its destination marker.
        const noWrite =
            ["chess-data", "parsing", "invalid-input", "permission", "stale-game"].includes(
                failure.error.backendCategory ?? "",
            ) ||
            (inserting && failure.error.backendCategory === "conflict");
        if (destination && (!attempted || noWrite)) clearAttempt();
        if (!owns()) return "superseded";
        if (destination && ctx.store.getState().storeAttempts?.includes(destination)) {
            failure.error.message = `${i18n.t("Board.Database.MayHaveBeenAdded")} ${failure.error.message}`;
        }
        return failure;
    }
}

async function storeIntoPgnFile({
    tab,
    store,
    getTab,
    updateTab,
    file,
}: SaveArguments & { tab: Tab; file: FileMetadata }): Promise<SaveResult> {
    return runStoreAttempt(
        { tab, store, getTab, updateTab, destination: fileStoreKey(file.handle) },
        async ({ owns, pgn, clearAttempt, setCompletionOwner, markAttempted }) => {
            // A single-tree repertoire takes no second game. Thrown before the write is marked
            // attempted, so the failure path clears the store attempt: nothing was written.
            if (await singleTreeChapterOf(file)) throw singleTreeSecondGameRefusal();
            if (!owns()) return "superseded";
            const numGames = await tauri.countPgnGames(file.handle);
            if (!owns()) return "superseded";
            markAttempted();
            const result = await appendStoreGame({
                tab,
                store,
                pgn,
                getTab,
                updateTab,
                isCurrent: owns,
                selected: { ...file, numGames },
                prepareMessage: i18n.t("FileFreshness.CouldNotPrepareAppend"),
                storeAttempt: { clear: clearAttempt },
                onAdmitted: setCompletionOwner,
            });
            if (result === "uncertain" || result === "refused") return uncertainStore();
            return result === "edited" ? "superseded" : result;
        },
    );
}

async function insertIntoDatabase({
    tab,
    store,
    getTab,
    updateTab,
    database,
}: SaveArguments & { tab: Tab; database: DatabaseHandle }): Promise<SaveResult> {
    return runStoreAttempt(
        {
            tab,
            store,
            getTab,
            updateTab,
            destination: `database:${databaseHandleKey(database)}`,
        },
        async ({ owns, pgn, clearAttempt, setCompletionOwner, markAttempted }) => {
            markAttempted();
            const inserted = await tauri.insertDbGame(database, pgn);
            if (!owns()) return "superseded";
            const admitted = admitStoredGame({
                tab,
                getTab,
                updateTab,
                origin: { kind: "database", database, gameId: inserted.id },
                onAdmitted: setCompletionOwner,
                finish: (ownsSuccessor) => {
                    store.getState().setLinkedSource(null);
                    if (!ownsSuccessor()) return;
                    store.getState().setSourceStamp(inserted.stamp);
                    if (!ownsSuccessor()) return;
                    clearAttempt();
                    if (!ownsSuccessor()) return;
                    if (serializeStoreTree(store) === pgn) store.getState().save(inserted.stamp);
                    if (!ownsSuccessor()) return;
                    setFileFreshness(tab.value, "verified", { verifiedRevision: null });
                },
            });
            if (admitted !== "admitted")
                return admitted === "refused" ? uncertainStore() : admitted;
            return !store.getState().dirty && serializeStoreTree(store) === pgn
                ? "saved"
                : "superseded";
        },
        { insertConflictIsNoWrite: true },
    );
}

/** Only the canonical acknowledgement can finalize a write, even when observers throw. */
function admitStoredGame({
    tab,
    getTab,
    updateTab,
    origin,
    onAdmitted,
    finish,
}: {
    tab: Tab;
    getTab: (id: string) => Tab | undefined;
    updateTab: UpdateTab;
    origin: GameOrigin;
    onAdmitted?: (successor: Tab) => void;
    finish: (ownsSuccessor: () => boolean) => void;
}): "admitted" | "refused" | "superseded" {
    let successor: Tab | undefined;
    const ownsSuccessor = () => {
        const current = getTab(tab.value);
        return (
            !!successor &&
            sameTabOwner(current, successor) &&
            sameOrigin(current.gameOrigin, successor.gameOrigin)
        );
    };
    try {
        const admitted = updateTab(
            tab.value,
            (previous) => ({ ...previous, gameOrigin: origin }),
            (saved) => {
                successor = saved;
                onAdmitted?.(saved);
                if (ownsSuccessor()) finish(ownsSuccessor);
            },
        );
        if (!admitted) return "refused";
    } catch (error) {
        if (successor && !ownsSuccessor()) return "superseded";
        throw error;
    }
    return ownsSuccessor() ? "admitted" : "superseded";
}

/** The durable marker is also the synchronous admission guard for concurrent submissions.
 * Keep it until an observed append has an admitted origin, or a known stale refusal proves
 * nothing was written. A cold store must refuse the same uncertain append too. */
export async function appendStoreGame({
    tab,
    store,
    selected,
    pgn,
    isCurrent,
    updateTab,
    getTab,
    prepareMessage,
    onAdmitted,
    storeAttempt,
}: {
    tab: Tab;
    store: StoreApi<TreeStoreState>;
    selected: FileMetadata;
    pgn: string;
    isCurrent: () => boolean;
    updateTab: UpdateTab;
    getTab: (tabId: string) => Tab | undefined;
    prepareMessage: string;
    onAdmitted?: (successor: Tab) => void;
    storeAttempt?: { clear: () => void };
}): Promise<"saved" | "edited" | "superseded" | "uncertain" | "refused"> {
    if (!isCurrent()) return "superseded";
    // A game added to a repertoire takes the file's color, or it would count as White.
    if (needsRepertoireColor(store, selected)) {
        const color = await repertoireFileColor(selected);
        if (!isCurrent()) {
            // Nothing was written: a store attempt must not stay marked as possibly added.
            storeAttempt?.clear();
            return "superseded";
        }
        if (fillRepertoireColor(store, color)) pgn = serializeStoreTree(store);
    }
    if (!storeAttempt) {
        if (store.getState().appendAttempted) return "uncertain";
        store.getState().setAppendAttempted(true);
        const treeKey = getTabTreeKey(tab);
        const failedTabs = tabStorage.flush();
        if (
            failedTabs.includes(treeKey) ||
            !tabStorage.read<TreeState>(treeKey)?.state.appendAttempted
        ) {
            store.getState().setAppendAttempted(false);
            tabStorage.flush({ notify: true });
            throw { category: "unexpected", message: prepareMessage };
        }
    }
    let written;
    try {
        written = await writeFileGame(selected.handle, selected.numGames, pgn, { kind: "append" });
    } catch (error) {
        if (!isCurrent()) return "superseded";
        if (!storeAttempt && normalizeError(error).backendCategory === "stale-game") {
            store.getState().setAppendAttempted(false);
            tabStorage.flush();
        }
        throw error;
    }
    if (!isCurrent()) return "superseded";
    if (written.stamp === null || written.revision === null) return "uncertain";
    const { stamp, revision } = written;
    const successorOrigin: GameOrigin = {
        kind: "file",
        gameNumber: selected.numGames,
        file: { ...selected, numGames: selected.numGames + 1 },
    };
    const admitted = admitStoredGame({
        tab,
        getTab,
        updateTab,
        origin: successorOrigin,
        onAdmitted,
        finish: (ownsSuccessor) => {
            const unchanged = serializeStoreTree(store) === pgn;
            store.getState().setLinkedSource(written.linked ?? null);
            if (!ownsSuccessor()) return;
            storeAttempt?.clear();
            if (!ownsSuccessor()) return;
            if (unchanged) store.getState().save(stamp);
            else {
                store.getState().setSourceStamp(stamp);
                if (!ownsSuccessor()) return;
                store.getState().setAppendAttempted(false);
            }
            if (ownsSuccessor())
                setFileFreshness(tab.value, "verified", { verifiedRevision: revision });
        },
    });
    if (admitted !== "admitted") return admitted;
    // Workspace observers can edit after acknowledgement finalized the written snapshot.
    return !store.getState().dirty && serializeStoreTree(store) === pgn ? "saved" : "edited";
}

export function saveToFile(args: SaveArguments): Promise<SaveResult> {
    const owner = args.tab;
    if (!owner) return Promise.resolve(failed(new Error("There is no active tab to save.")));
    if (isDraftGameOrigin(owner.gameOrigin)) {
        if (args.isUserSave) {
            const request: StoreKeyRequest =
                owner.gameOrigin.kind === "fileDraft"
                    ? { kind: "file", file: owner.gameOrigin.file }
                    : { kind: "database", database: owner.gameOrigin.database };
            // A queued draft save follows the current origin after an earlier store rebinds it.
            return withStoreFlight(args, request, (tab, target) =>
                saveToFileNow({ ...args, tab, target }),
            );
        }
        if (!saveFlights.get(args.store)?.storing) return Promise.resolve("cancelled");
    }
    const flight = saveFlight(args.store);
    const pendingStore = flight.storing;
    const start = () => {
        const current = args.getTab(owner.value);
        if (
            !sameTabOwner(current, owner) ||
            (!pendingStore && !sameOrigin(current.gameOrigin, owner.gameOrigin))
        )
            return Promise.resolve<SaveResult>("superseded");
        if (args.skipIfClean && !args.store.getState().dirty)
            return Promise.resolve<SaveResult>("cancelled");
        return saveToFileNow({ ...args, tab: pendingStore ? current : owner });
    };
    const earlierSaves = [...flight.saves];
    if (pendingStore) earlierSaves.push(pendingStore.result);
    const result = earlierSaves.length ? Promise.allSettled(earlierSaves).then(start) : start();
    flight.saves.add(result);
    const cleanup = () => {
        flight.saves.delete(result);
        settleSave(args.store, flight);
    };
    void result.then(cleanup, cleanup);
    return result;
}

async function saveToFileNow({
    tab,
    updateTab,
    getTab,
    store,
    isUserSave,
    target,
    onUncertainWrite,
}: {
    tab: Tab | undefined;
    updateTab: UpdateTab;
    getTab: (tabId: string) => Tab | undefined;
    store: StoreApi<TreeStoreState>;
    isUserSave?: boolean;
    target?: ResolvedStoreTarget;
    onUncertainWrite?: () => void;
}): Promise<SaveResult> {
    if (!tab) return failed(new Error("There is no active tab to save."));
    const tabId = tab.value;
    const currentOrigin = tab.gameOrigin;
    let completionOwner = tab;
    const owns = () => {
        const current = getTab(tabId);
        return (
            sameTabOwner(current, completionOwner) &&
            sameOrigin(current.gameOrigin, completionOwner.gameOrigin)
        );
    };
    let currentFileOperation = false;
    let writingCurrentOrigin = false;
    let writingSaveAsDestination = false;
    try {
        if (!owns()) return "superseded";
        if (isDraftGameOrigin(currentOrigin)) {
            if (!isUserSave || !target) return "cancelled";
            return applyResolvedStore({
                tab,
                store,
                getTab,
                updateTab,
                target,
            });
        }
        if (isTreeTab(tab)) {
            // A tree tab saves into the games of its file (f-20261212-08, C4).
            const { saveTreeTab } = await import("./treeTabSave");
            return await saveTreeTab({ tab, store, owns, onUncertainWrite });
        }
        const fileOrigin = isFileBackedTab(tab) ? tab.gameOrigin : undefined;
        const databaseOrigin = currentOrigin?.kind === "database" ? currentOrigin : undefined;
        const isTempFile = currentOrigin?.kind === "temp_file";
        const sourceStamp = store.getState().sourceStamp;
        // An edited chapter of a repertoire that has no color yet takes the file's color.
        // Save As from a temporary file writes elsewhere, so its origin's color does not apply.
        if (
            fileOrigin &&
            !(isTempFile && isUserSave) &&
            needsRepertoireColor(store, fileOrigin.file)
        ) {
            const color = await repertoireFileColor(fileOrigin.file);
            if (!owns()) return "superseded";
            fillRepertoireColor(store, color);
        }
        const pgn = serializeStoreTree(store);
        if (currentOrigin.kind === "none") {
            const uncertain = () =>
                failed({
                    category: "applied-despite-error",
                    message: i18n.t("FileFreshness.AppendMayHaveBeenAdded"),
                });
            if (store.getState().appendAttempted) return uncertain();
            const selected = await pickPgnFile("export");
            if (!owns()) return "superseded";
            if (!selected) return "cancelled";
            try {
                const result = await appendStoreGame({
                    tab,
                    store,
                    selected,
                    pgn,
                    isCurrent: owns,
                    updateTab,
                    getTab,
                    prepareMessage: i18n.t("FileFreshness.CouldNotPrepareAppend"),
                    onAdmitted: (successor) => {
                        completionOwner = successor;
                    },
                });
                if (result === "uncertain" || result === "refused") return uncertain();
                return result === "edited" ? "superseded" : result;
            } catch (error) {
                if (!owns()) return "superseded";
                const failure = failed(error);
                if (store.getState().appendAttempted) {
                    failure.error.message = `${i18n.t("FileFreshness.AppendMayHaveBeenAdded")} ${failure.error.message}`;
                }
                return failure;
            }
        }
        const gameNumber = fileOrigin?.gameNumber ?? 0;
        const write = (file: FileMetadata, stamp: string) => {
            const linked = store.getState().linkedSource;
            return writeFileGame(
                file.handle,
                gameNumber,
                pgn,
                linked
                    ? { kind: "linkedGame", stamp, revision: linked.generation }
                    : { kind: "game", stamp },
            );
        };
        const validateSource = async (
            origin: NonNullable<typeof fileOrigin>,
            checkLoss = false,
        ) => {
            currentFileOperation = true;
            const source = await readFileGame(origin.file.handle, origin.gameNumber);
            if (!owns()) return "superseded";
            if (source.stamp !== sourceStamp) return sourceChanged(tabId);
            if (checkLoss) {
                const parsed = await parsePGNWithLossReport(source.pgn);
                if (!owns()) return "superseded";
                if (parsed.losses.length > 0) {
                    setFileFreshness(tabId, "conflict", { conflictReason: "lossy-source" });
                    return "conflict";
                }
            }
            currentFileOperation = false;
            return undefined;
        };
        const finishWrite = (
            written?: Awaited<ReturnType<typeof writeFileGame>>,
            commitOrigin?: () => boolean,
        ): SaveResult => {
            if (!owns()) return "superseded";
            if (written && (written.stamp === null || written.revision === null)) {
                if (written.stamp === null) store.getState().setSourceStamp(null);
                setFileFreshness(tabId, "unverified");
                onUncertainWrite?.();
                return "conflict";
            }
            if (commitOrigin && !commitOrigin()) return "superseded";
            const unchanged = serializeStoreTree(store) === pgn;
            if (unchanged)
                store.getState().save(written?.stamp ?? undefined, written?.revision ?? undefined);
            else if (written)
                store.getState().setSourceStamp(written.stamp, written.revision ?? undefined);
            if (written)
                setFileFreshness(tabId, "verified", {
                    verifiedRevision: written.revision ?? undefined,
                });
            return unchanged ? "saved" : "superseded";
        };

        if (databaseOrigin) {
            const collection = await tauri.collectionForDatabase(databaseOrigin.database);
            if (!owns()) return "superseded";
            if (collection) {
                // A pre-link tree cannot acquire an editable source merely from an old row ID.
                // Keep its complete dirty tree available for Save As and recovery.
                return failed({
                    category: "validation",
                    message: i18n.t("Collections.RetiredTab", {
                        defaultValue:
                            "This database now indexes a PGN collection. Save this game as a new file to preserve your edits.",
                    }),
                });
            }
            writingCurrentOrigin = true;
            if (sourceStamp === null) return sourceChanged(tabId);
            const stamp = await tauri.writeDbGame(
                databaseOrigin.database,
                databaseOrigin.gameId,
                pgn,
                sourceStamp,
            );
            if (!owns()) return "superseded";
            const unchanged = serializeStoreTree(store) === pgn;
            if (unchanged) store.getState().save(stamp);
            else store.getState().setSourceStamp(stamp);
            setFileFreshness(tabId, "verified", { verifiedRevision: null });
            return unchanged ? "saved" : "superseded";
        }

        if (fileOrigin && !(isTempFile && isUserSave)) {
            currentFileOperation = true;
            writingCurrentOrigin = true;
            if (sourceStamp === null) return sourceChanged(tabId);
            const result = await validateSource(fileOrigin, true);
            if (result) return result;
            currentFileOperation = true;
            const written = await write(fileOrigin.file, sourceStamp);
            return finishWrite(written);
        }

        if (isTempFile && fileOrigin) {
            if (sourceStamp === null) return sourceChanged(tabId);
            const result = await validateSource(fileOrigin);
            if (result) return result;
        }

        const selected = await pickPgnFile();
        if (!owns()) return "superseded";
        if (!selected) return "cancelled";

        if (isTempFile && fileOrigin) {
            const result = await validateSource(fileOrigin);
            if (result) return result;
        }

        const destination = await readFileGame(selected.handle, gameNumber);
        if (!owns()) return "superseded";
        currentFileOperation = true;
        writingSaveAsDestination = true;
        const written = await write(selected, destination.stamp);
        return finishWrite(written, () =>
            updateTab(tabId, (previous) => ({
                ...previous,
                gameOrigin: {
                    kind: "file",
                    gameNumber,
                    file: {
                        ...selected,
                        numGames: Math.max(selected.numGames, gameNumber + 1),
                        metadata: { tags: [], type: "game" as const },
                    },
                },
            })),
        );
    } catch (error) {
        if (!owns()) return "superseded";
        const failure = failed(error);
        const normalized = failure.error;
        if (normalized.backendCategory === "stale-game") {
            return writingCurrentOrigin ? sourceChanged(tabId) : failure;
        }
        if (
            writingCurrentOrigin &&
            currentOrigin.kind === "database" &&
            normalized.backendCategory === "missing-resource"
        ) {
            setFileFreshness(tabId, "unavailable");
            return "conflict";
        }
        if (writingCurrentOrigin && normalized.category === "applied-despite-error") {
            // The game reached the file but its stamp is unknown: verify it by text, as after a
            // write whose read-back failed.
            store.getState().setSourceStamp(null);
            setFileFreshness(tabId, "unverified");
            onUncertainWrite?.();
            return failure;
        }
        if (currentFileOperation && normalized.backendCategory === "conflict") {
            setFileFreshness(tabId, "unverified", { errorMessage: normalized.message });
            return failure;
        }
        // A Save-As destination that vanished or refused the slot was never written, and it is not
        // the tab's game: that is an ordinary failure, not an unavailable source.
        if (
            currentFileOperation &&
            !writingSaveAsDestination &&
            (normalized.backendCategory === "missing-resource" ||
                normalized.backendCategory === "invalid-input")
        ) {
            setFileFreshness(tabId, "unavailable");
            return "conflict";
        }
        return failure;
    }
}
