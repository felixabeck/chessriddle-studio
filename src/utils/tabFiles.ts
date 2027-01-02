/**
 * Which file a tab's game belongs to, and how that file's name is shown. A leaf module: state atoms read these helpers, and
 * `@/utils/tabs` (which imports the atoms) re-exports them, so importing them never closes a cycle.
 */
import type { FileMetadata } from "@/components/files/file";
import type { GameOrigin, Tab } from "@/state/workspaceTypes";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";

export type FileBackedTab = Tab & {
    gameOrigin: Extract<GameOrigin, { kind: "file" }>;
};

export function isFileBackedTab(tab?: Tab | null): tab is FileBackedTab {
    return tab?.gameOrigin.kind === "file";
}

export type TreeTab = Tab & { gameOrigin: Extract<GameOrigin, { kind: "repertoireTree" }> };

/** The tree tab of a repertoire file: the merge of its games, saved back into them. */
export function isTreeTab(tab?: Tab | null): tab is TreeTab {
    return tab?.gameOrigin?.kind === "repertoireTree";
}

/** The file of one stored game. A tree tab holds no single game, so it has none here. */
export function getTabFile(tab?: Tab | null): FileMetadata | undefined {
    return isFileBackedTab(tab) ? tab.gameOrigin.file : undefined;
}

/** The stored file a tab shows: a game tab's or a tree tab's (any file type). */
export function getTabStoredFile(tab?: Tab | null): FileMetadata | undefined {
    return isTreeTab(tab) ? tab.gameOrigin.file : getTabFile(tab);
}

/** The file a tab saves into: its game's, a new game's, or its tree's. */
export function getTabDestinationFile(tab?: Tab | null): FileMetadata | undefined {
    if (tab?.gameOrigin.kind === "fileDraft") return tab.gameOrigin.file;
    return getTabStoredFile(tab);
}

export function isRepertoireTab(tab?: Tab | null): boolean {
    return getTabDestinationFile(tab)?.metadata.type === "repertoire";
}

export function getTabGameNumber(tab?: Tab | null): number {
    return isFileBackedTab(tab) ? tab.gameOrigin.gameNumber : 0;
}

/** `tab` with the game count of the file `fileKey`, when it is a game tab or the tree tab of it. */
export function withFileGameCount(tab: Tab, fileKey: string, numGames: number): Tab {
    const origin = tab.gameOrigin;
    if (
        (origin.kind !== "file" && origin.kind !== "repertoireTree") ||
        fileWorkspaceKey(origin.file.handle) !== fileKey ||
        origin.file.numGames === numGames
    )
        return tab;
    return { ...tab, gameOrigin: { ...origin, file: { ...origin.file, numGames } } };
}

/** A PGN file's name as it is shown: without its `.pgn` extension. */
export function stripPgnExtension(name: string): string {
    return name.replace(/\.pgn$/i, "");
}

/** What `openFile` opens for `file`: a repertoire's tree without `gameNumber`, else that game. */
export function fileOpenOrigin(file: FileMetadata, gameNumber?: number): GameOrigin {
    return gameNumber === undefined && file.metadata.type === "repertoire"
        ? { kind: "repertoireTree", file }
        : { kind: "file", file, gameNumber: gameNumber ?? 0 };
}
