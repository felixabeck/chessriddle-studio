/** The file workspace and download-destination capabilities. */
import { atom } from "jotai";
import { atomWithStorage } from "jotai/utils";
import { z } from "zod";
import type { FileWorkspaceHandle, PathRef } from "@/bindings";
import {
    fileWorkspaceHandleSchema,
    fileWorkspaceKey,
    pathRefSchema,
} from "../../utils/pathCapabilities";
import { createZodStorage } from "../utils";
import {
    EXPANDED_DATABASE_FOLDERS_STORAGE_KEY,
    createExpandedDirectoriesAtom,
} from "../expandedDirectories";
import { documentPreferences } from "./rendererState";

// Legacy builds stored a renderer-visible document directory. It is deliberately
// scrubbed instead of migrated: only the native-issued opaque workspace survives.
// A native-issued, DownloadFile-only path capability.  Unlike the legacy directory settings it
// is opaque and never serializes a physical filesystem location into renderer storage.
export const downloadDestinationAtom = documentPreferences.atomWithStorage<PathRef | null>(
    "download-destination-capability",
    null,
    createZodStorage(pathRefSchema.nullable(), localStorage),
);
export const fileWorkspaceAtom = documentPreferences.atomWithStorage<FileWorkspaceHandle | null>(
    "file-workspace",
    null,
    createZodStorage(fileWorkspaceHandleSchema.nullable(), localStorage),
);
export const expandedDirectoriesAtom = createExpandedDirectoriesAtom(
    atom((get) => {
        const workspace = get(fileWorkspaceAtom);
        return workspace ? fileWorkspaceKey(workspace) : null;
    }),
    sessionStorage,
);
/** The active Databases root's capability key, set from each database listing. Session only. */
export const databaseRootKeyAtom = atom<string | null>(null);
/** Open folders of the Library's Databases tree; reset when the Databases root changes. */
export const expandedDatabaseFoldersAtom = createExpandedDirectoriesAtom(
    databaseRootKeyAtom,
    sessionStorage,
    EXPANDED_DATABASE_FOLDERS_STORAGE_KEY,
);
/** Display metadata only; authority remains exclusively in fileWorkspaceAtom. */
export const fileWorkspaceDisplayNameAtom = atomWithStorage<string>(
    "file-workspace-display-name",
    "",
    createZodStorage(z.string().max(256), localStorage),
);
