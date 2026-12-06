/**
 * Which file a tab's game belongs to. A leaf module: state atoms read these helpers, and
 * `@/utils/tabs` (which imports the atoms) re-exports them, so importing them never closes a cycle.
 */
import type { FileMetadata } from "@/components/files/file";
import type { GameOrigin, Tab } from "@/state/workspaceTypes";

export type FileBackedTab = Tab & {
    gameOrigin: Extract<GameOrigin, { kind: "file" | "temp_file" }>;
};

export function isFileBackedTab(tab?: Tab | null): tab is FileBackedTab {
    return !!tab && (tab.gameOrigin.kind === "file" || tab.gameOrigin.kind === "temp_file");
}

export function getTabFile(tab?: Tab | null): FileMetadata | undefined {
    return isFileBackedTab(tab) ? tab.gameOrigin.file : undefined;
}

/** The file a tab's game belongs to, including a new game not yet stored in it. */
export function getTabDestinationFile(tab?: Tab | null): FileMetadata | undefined {
    if (tab?.gameOrigin.kind === "fileDraft") return tab.gameOrigin.file;
    return getTabFile(tab);
}

export function isRepertoireTab(tab?: Tab | null): boolean {
    return getTabDestinationFile(tab)?.metadata.type === "repertoire";
}

export function getTabGameNumber(tab?: Tab | null): number {
    return isFileBackedTab(tab) ? tab.gameOrigin.gameNumber : 0;
}
