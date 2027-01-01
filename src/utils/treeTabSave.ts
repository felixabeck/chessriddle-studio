/**
 * Saving a repertoire tree tab (f-20261212-08, C4): the document of the file is read again, the
 * edit is planned into the games that hold each changed move (`planTreeSave`) and written as one
 * batch. `resolveTreeTabEdit` applies the same rules to a whole tree typed as PGN. Loaded on the
 * first use of either (`loadTreeTabSave`), outside the entry bundle.
 */
import { getDefaultStore } from "jotai";
import type { StoreApi } from "zustand";
import i18n from "@/i18n";
import { pgnBatchRefusalMessage } from "@/components/files/workspaceError";
import { normalizeError, type AppError } from "@/platform/errors";
import { failureSentence } from "@/components/files/notifyError";
import { tabsAtom } from "@/state/atoms";
import { setFileFreshness } from "@/state/fileFreshness";
import {
    acquireRepertoireDocument,
    stampOfGameStamps,
    documentStamp,
} from "@/state/repertoireDocument";
import type { TreeStoreState } from "@/state/store/tree";
import {
    firstBlockingTabOfFileGames,
    FileStructureWriteUncertain,
    runFileStructureWrite,
} from "@/utils/fileGameWrite";
import { applyFileBatch } from "@/utils/files";
import {
    asSavedTree,
    compareRepertoireTrees,
    planTreeSave,
    type TreeSaveRefusalReason,
} from "@/utils/repertoireTreeSave";
import { getBoardState, type TreeState } from "@/utils/treeReducer";
import type { SaveResult, SetTabs, TreeTab } from "@/utils/tabs";

/** Why a tree save wrote nothing, as the tab shows it. */
function refusalMessage(reason: TreeSaveRefusalReason | "blocked" | "busy", tab?: string): string {
    switch (reason) {
        case "busy":
            return i18n.t("Repertoire.Tree.SaveBusy", {
                defaultValue:
                    "Not saved yet: the file is being opened. The change is saved with your next edit or save.",
            });
        case "blocked":
            return i18n.t("Repertoire.Tree.SaveBlocked", {
                defaultValue:
                    "Not saved: {{tab}} holds unsaved changes to a game this change touches. Save or close it first.",
                tab,
            });
        case "order":
            return i18n.t("Repertoire.Tree.SaveOrder", {
                defaultValue:
                    "Not saved: these moves come from different games, and their order follows the order of the games.",
            });
        case "bound":
            return i18n.t("Repertoire.Tree.SaveBound", {
                defaultValue: "Not saved: a game would become larger than a file can hold.",
            });
        case "merge":
        case "no-tree":
            return i18n.t("Repertoire.Tree.SaveMerge", {
                defaultValue: "Not saved: the games of this repertoire cannot hold this change.",
            });
    }
}

function validationError(message: string): AppError {
    return { category: "validation", message };
}

function failed(message: string): SaveResult {
    return { status: "failed", error: validationError(message) };
}

/**
 * `edited`, a whole tree typed as PGN, as a tree tab takes it in place of `current`: only what a
 * save writes, so nothing is called saved and then lost, under the tab's own tags. `null` when
 * that changes nothing. Throws a validation error with the reason when the file could not hold it:
 * a game too large, or another start position, which belongs to the games.
 */
export function resolveTreeTabEdit<T extends TreeState>(
    edited: T,
    current: Pick<TreeState, "root" | "headers">,
): T | null {
    if (getBoardState(edited.root.fen) !== getBoardState(current.root.fen)) {
        throw validationError(refusalMessage("merge"));
    }
    const saved = asSavedTree(edited.root, current.root);
    if (!saved.ok) throw validationError(refusalMessage("bound"));
    const { root } = saved.tree;
    if (compareRepertoireTrees(root, current.root) === "equal") return null;
    return { ...edited, root, headers: { ...current.headers, fen: root.fen } };
}

/**
 * Saves `tab`'s tree into its file's games. `owns` tells whether the tab still owns this save;
 * `onUncertainWrite` runs when a write was issued whose outcome is unknown.
 */
export async function saveTreeTab({
    tab,
    store,
    owns,
    onUncertainWrite,
}: {
    tab: TreeTab;
    store: StoreApi<TreeStoreState>;
    owns: () => boolean;
    onUncertainWrite?: () => void;
}): Promise<SaveResult> {
    const tabId = tab.value;
    const file = tab.gameOrigin.file;
    const sourceStamp = store.getState().sourceStamp;
    if (sourceStamp === null) {
        setFileFreshness(tabId, "conflict", { conflictReason: "save-refused" });
        return "conflict";
    }
    const lease = acquireRepertoireDocument(file.handle);
    try {
        const document = await lease.refresh();
        if (!owns()) return "superseded";
        if (document.status !== "ready") {
            setFileFreshness(tabId, "unavailable", {
                errorMessage: failureSentence(document.error) ?? null,
            });
            return "conflict";
        }
        const stamp = await documentStamp(document);
        if (!owns()) return "superseded";
        if (stamp === null || stamp !== sourceStamp || !document.tree) {
            setFileFreshness(tabId, "conflict", { conflictReason: "changed" });
            return "conflict";
        }
        const edited = store.getState();
        const snapshot = { root: edited.root, headers: edited.headers };
        /** Whether the tab was edited after the snapshot this save writes. */
        const editedSince = () => {
            const current = store.getState();
            return current.root !== snapshot.root || current.headers !== snapshot.headers;
        };
        const plan = await planTreeSave(document, edited);
        if (!owns()) return "superseded";
        if (plan.status === "refused") return failed(refusalMessage(plan.reason));
        if (!plan.replace.length && !plan.delete.length && !plan.append.length) {
            // Nothing to write; an edit made while planning is still unsaved.
            if (editedSince()) return "superseded";
            store.getState().save(sourceStamp, document.revision);
            setFileFreshness(tabId, "verified", { verifiedRevision: document.revision });
            return "saved";
        }
        const atoms = getDefaultStore();
        const tabs = atoms.get(tabsAtom);
        const touched = new Set([...plan.replace, ...plan.delete].map((entry) => entry.index));
        const blocking = firstBlockingTabOfFileGames(
            tabs,
            file.handle,
            (game) => touched.has(game),
            tabId,
        );
        if (blocking) return failed(refusalMessage("blocked", blocking.name));

        const originalCount = document.games.length;
        let result: Awaited<ReturnType<typeof applyFileBatch>> | null = null;
        try {
            const outcome = await runFileStructureWrite({
                handle: file.handle,
                setTabs: ((update, activeTab, onSaved) =>
                    atoms.set(tabsAtom, update, activeTab, onSaved)) as SetTabs,
                getTabs: () => atoms.get(tabsAtom),
                originalCount,
                numGames: originalCount - plan.delete.length + plan.append.length,
                deleted: plan.delete.map((entry) => entry.index),
                write: async () => {
                    result = await applyFileBatch(file.handle, document.revision, {
                        replace: plan.replace.map(({ index, stamp: gameStamp, pgn }) => ({
                            n: index,
                            stamp: gameStamp,
                            pgn,
                        })),
                        delete: plan.delete.map(({ index, stamp: gameStamp }) => ({
                            n: index,
                            stamp: gameStamp,
                        })),
                        append: plan.append,
                    });
                },
                unavailableMessage: i18n.t("FileFreshness.GameNoLongerInFile", {
                    context: "chapter",
                }),
                writer: tabId,
            });
            // A file open in flight: nothing was written, the next edit or save tries again.
            if (outcome === "busy") return failed(refusalMessage("busy"));
            if (outcome !== "written") {
                setFileFreshness(tabId, "unverified");
                return "conflict";
            }
        } catch (error) {
            if (!owns()) return "superseded";
            if (error instanceof FileStructureWriteUncertain) {
                // The tree may be on disk: check it by content, never retry blindly.
                store.getState().setSourceStamp(null);
                setFileFreshness(tabId, "unverified");
                onUncertainWrite?.();
                return { status: "failed", error: normalizeError(error.cause) };
            }
            const normalized = normalizeError(error);
            if (normalized.backendCategory === "stale-game") {
                setFileFreshness(tabId, "conflict", { conflictReason: "changed" });
                return "conflict";
            }
            // A game the batch refused is named, as Combine and Create from PGN name it.
            if (normalized.pgnBatch) {
                return failed(
                    pgnBatchRefusalMessage(normalized.pgnBatch, i18n.t, { repertoire: true }),
                );
            }
            return { status: "failed", error: normalized };
        }
        if (!owns()) return "superseded";
        const written = result as Awaited<ReturnType<typeof applyFileBatch>> | null;
        if (!written?.stamps || !written.revision) {
            store.getState().setSourceStamp(null);
            setFileFreshness(tabId, "unverified");
            onUncertainWrite?.();
            return "conflict";
        }
        // The tab's own write is the file's new revision now: a poll that answers while the
        // stamp below is computed must not send the tab back to be checked.
        setFileFreshness(tabId, "verified", { verifiedRevision: written.revision });
        let newStamp: string;
        try {
            newStamp = await stampOfGameStamps(written.stamps);
        } catch (error) {
            if (!owns()) return "superseded";
            // Written, but its stamp is unknown: checked by content like an uncertain write.
            store.getState().setSourceStamp(null);
            setFileFreshness(tabId, "unverified");
            onUncertainWrite?.();
            return { status: "failed", error: normalizeError(error) };
        }
        if (!owns()) return "superseded";
        const current = store.getState();
        if (editedSince()) {
            // Edited while the write ran: the new edit is still unsaved.
            current.setSourceStamp(newStamp, written.revision);
            setFileFreshness(tabId, "verified", { verifiedRevision: written.revision });
            return "superseded";
        }
        current.save(newStamp, written.revision);
        setFileFreshness(tabId, "verified", { verifiedRevision: written.revision });
        return "saved";
    } finally {
        lease.release();
    }
}
