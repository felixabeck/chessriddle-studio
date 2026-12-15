import { atom } from "jotai";
import type { FileWorkspaceDescriptor } from "@/bindings";

// This renderer owns one guide. Nothing is persisted between sessions.
export const chessBaseGuideAtom = atom<"closed" | "link" | "selected">("closed");

/**
 * A database file (ChessBase or SCID) dropped on the window and granted for an import, until the
 * Library's import dialog takes it. Not persisted: the grant behind it lives only in this session.
 */
export const pendingDatabaseImportAtom = atom<FileWorkspaceDescriptor | null>(null);
