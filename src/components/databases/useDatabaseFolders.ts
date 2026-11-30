import type { DatabaseFolderDescriptor, DatabaseFolderHandle, DatabaseHandle } from "@/bindings";
import { notifications } from "@mantine/notifications";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { tauri } from "@/platform/tauri";
import { normalizeError } from "@/platform/errors";
import { filesMutationErrorMessage } from "@/components/files/workspaceError";
import {
    DATABASE_ROOT_KEY,
    databaseFolderDisplayName,
    databaseFolderKey,
} from "@/components/library/databaseTree";
import { durabilityUncertainMessage } from "@/components/common/ConfirmModal";
import type { DatabaseLibrary } from "./useDatabaseLibrary";

export { DATABASE_ROOT_KEY };

/** A database or a folder of the Databases tree, as a move names it. */
export type DatabaseTreeItem =
    | {
          kind: "database";
          handle: DatabaseHandle;
          name: string;
          parent: DatabaseFolderHandle | null;
      }
    | { kind: "folder"; folder: DatabaseFolderDescriptor };

type NameAction =
    | { kind: "create"; parent: DatabaseFolderHandle | null }
    | { kind: "rename"; folder: DatabaseFolderDescriptor };

function itemParent(item: DatabaseTreeItem): DatabaseFolderHandle | null {
    return item.kind === "database" ? item.parent : item.folder.parent;
}

/** The keys of `folder` and every folder below it. */
export function folderAndDescendantKeys(
    folders: readonly DatabaseFolderDescriptor[],
    folder: DatabaseFolderHandle,
): Set<string> {
    const keys = new Set([databaseFolderKey(folder)]);
    let grew = true;
    while (grew) {
        grew = false;
        for (const candidate of folders) {
            const key = databaseFolderKey(candidate.handle);
            if (
                !keys.has(key) &&
                candidate.parent &&
                keys.has(databaseFolderKey(candidate.parent))
            ) {
                keys.add(key);
                grew = true;
            }
        }
    }
    return keys;
}

/** "Online games / 2025": a folder's names from the root down. */
export function databaseFolderPath(
    folders: readonly DatabaseFolderDescriptor[],
    folder: DatabaseFolderDescriptor,
    nameOf: (folder: DatabaseFolderDescriptor) => string = (entry) => entry.name,
): string {
    const byKey = new Map(folders.map((entry) => [databaseFolderKey(entry.handle), entry]));
    const names = [nameOf(folder)];
    let parent = folder.parent;
    while (parent && names.length < folders.length + 1) {
        const next = byKey.get(databaseFolderKey(parent));
        if (!next) break;
        names.unshift(nameOf(next));
        parent = next.parent;
    }
    return names.join(" / ");
}

/**
 * The Databases tree's folder operations: create, rename and delete-when-empty through dialogs,
 * moving through the Move dialog or a drag. Every operation relists the Databases tree.
 */
export function useDatabaseFolders(library: DatabaseLibrary) {
    const { t } = useTranslation();
    const [nameAction, setNameAction] = useState<NameAction | null>(null);
    const [name, setName] = useState("");
    const [moveItem, setMoveItem] = useState<DatabaseTreeItem | null>(null);
    const [destination, setDestination] = useState<string | null>(null);
    const [deleteTarget, setDeleteTarget] = useState<DatabaseFolderDescriptor | null>(null);
    const [error, setError] = useState("");
    const [pending, setPending] = useState(false);
    const folders = library.folders;

    const message = (cause: unknown) =>
        filesMutationErrorMessage(cause, t("Common.Error", { defaultValue: "Error" }), t);

    /** A refusal of an operation that may still have been applied: relisted, never retried blindly. */
    const appliedDespiteError = (cause: unknown) => {
        if (normalizeError(cause).backendCategory !== "durability") return false;
        notifications.show({ color: "warning", message: durabilityUncertainMessage(t) });
        return true;
    };

    const run = async (operation: () => Promise<unknown>): Promise<boolean> => {
        setPending(true);
        setError("");
        try {
            await operation();
            return true;
        } catch (cause) {
            if (appliedDespiteError(cause)) return true;
            setError(message(cause));
            return false;
        } finally {
            setPending(false);
            // A refusal can still follow a partial change; the tree is relisted either way.
            void library.revalidateDatabases();
        }
    };

    const close = () => {
        setNameAction(null);
        setMoveItem(null);
        setDestination(null);
        setDeleteTarget(null);
        setError("");
    };

    /** `null` is the Databases root; `undefined` a folder that dropped out of the listing. */
    const destinationHandle = (key: string): DatabaseFolderHandle | null | undefined =>
        key === DATABASE_ROOT_KEY
            ? null
            : folders.find((folder) => databaseFolderKey(folder.handle) === key)?.handle;
    const destinationGone = () =>
        t("Files.Refusal.Changed", {
            defaultValue:
                "The operation could not use the current collection state. Review the current files and choose the item or destination again.",
        });

    const moveEntry = (item: DatabaseTreeItem, target: DatabaseFolderHandle | null) =>
        tauri.moveDatabaseEntry(
            item.kind === "database" ? item.handle : item.folder.handle,
            target,
        );

    // Destinations exclude the item's current place, and for a folder the folder itself and
    // everything below it.
    const blocked =
        moveItem?.kind === "folder"
            ? folderAndDescendantKeys(folders, moveItem.folder.handle)
            : null;
    const currentParent = moveItem ? itemParent(moveItem) : null;
    const currentKey = currentParent ? databaseFolderKey(currentParent) : DATABASE_ROOT_KEY;
    const destinations = moveItem
        ? [
              {
                  key: DATABASE_ROOT_KEY,
                  label: t("Databases.Title", { defaultValue: "Databases" }),
              },
              ...folders
                  .filter((folder) => !blocked?.has(databaseFolderKey(folder.handle)))
                  .map((folder) => ({
                      key: databaseFolderKey(folder.handle),
                      label: databaseFolderPath(folders, folder, (entry) =>
                          databaseFolderDisplayName(entry, t),
                      ),
                  }))
                  .sort((left, right) => left.label.localeCompare(right.label)),
          ].filter((entry) => entry.key !== currentKey)
        : [];

    return {
        folders,
        pending,
        error,
        nameAction,
        name,
        setName,
        requestCreate: (parent: DatabaseFolderHandle | null) => {
            close();
            setName("");
            setNameAction({ kind: "create", parent });
        },
        requestRename: (folder: DatabaseFolderDescriptor) => {
            close();
            setName(folder.name);
            setNameAction({ kind: "rename", folder });
        },
        submitName: async () => {
            const action = nameAction;
            if (!action) return;
            const done = await run(() =>
                action.kind === "create"
                    ? tauri.createDatabaseFolder(action.parent, name)
                    : tauri.renameDatabaseFolder(action.folder.handle, name),
            );
            if (done) close();
        },
        moveItem,
        destinations,
        destination,
        setDestination,
        requestMove: (item: DatabaseTreeItem) => {
            close();
            setMoveItem(item);
        },
        confirmMove: async () => {
            const item = moveItem;
            if (!item || !destination) return;
            const target = destinationHandle(destination);
            // Never a silent move to the root instead.
            if (target === undefined) {
                setError(destinationGone());
                void library.revalidateDatabases();
                return;
            }
            if (await run(() => moveEntry(item, target))) close();
        },
        /** A drag release: no dialog is open, so a refusal is shown as a notification. */
        dragMove: async (item: DatabaseTreeItem, destinationKey: string) => {
            const failed = (text: string) =>
                notifications.show({
                    color: "danger",
                    title: t("Library.Folders.MoveFailed", { defaultValue: "Could not move" }),
                    message: text,
                });
            try {
                const target = destinationHandle(destinationKey);
                if (target === undefined) failed(destinationGone());
                else await moveEntry(item, target);
            } catch (cause) {
                if (!appliedDespiteError(cause) && normalizeError(cause).category !== "cancelled")
                    failed(message(cause));
            } finally {
                void library.revalidateDatabases();
            }
        },
        deleteTarget,
        requestDelete: (folder: DatabaseFolderDescriptor) => {
            close();
            setDeleteTarget(folder);
        },
        confirmDelete: async () => {
            const folder = deleteTarget;
            if (!folder) return;
            try {
                await tauri.deleteDatabaseFolder(folder.handle);
            } finally {
                // A refusal can follow a partial change; the tree is relisted either way.
                void library.revalidateDatabases();
            }
        },
        close,
    };
}

export type DatabaseFolders = ReturnType<typeof useDatabaseFolders>;
