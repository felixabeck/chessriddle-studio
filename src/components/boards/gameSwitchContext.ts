import { createContext, use } from "react";
import type { AdjacentDirection } from "@/bindings";

/**
 * Optional position to land on after loading a target chapter.
 * `boardState` is a `getBoardState` key; `path` is checked first via `locateBoardState` before
 * falling back to the first matching node in the loaded chapter.
 */
export type ChapterLandingTarget = {
    path: readonly number[];
    boardState: string;
};

/**
 * Switches the current file-backed analysis tab to another chapter of its file.
 *
 * `chapter` is the 0-based game index in the file — the same numbering used by
 * `getTabGameNumber`, `loadFileGame` / `tauri.readGames` start index, and
 * `filePositionIndex`'s `chapter` field.
 *
 * When `landing` is provided, the loaded chapter must be present on disk and contain
 * `landing.boardState` (matched via `locateBoardState`). If not, nothing is installed, the open
 * chapter stays untouched, and an error notification is shown.
 */
export type SwitchFileChapter = (chapter: number, landing?: ChapterLandingTarget) => Promise<void>;

/**
 * Follows a transposition into another game of the current tab's file, at `landing`. A repertoire's
 * chapter opens in the same tab, as `SwitchFileChapter` does, and the way back is remembered. Any
 * other file's game opens in a tab of its own, or in the one that already shows it, so the open game
 * stays as it is.
 */
export type FollowTransposition = (chapter: number, landing: ChapterLandingTarget) => Promise<void>;

/** The way back from the chapter a transposition jump arrived at. */
export type ChapterReturnControl = {
    /** The name of the chapter the jump left. */
    name: string;
    goBack: () => void;
    dismiss: () => void;
};

/** Steps the current file or database game tab to the next or previous game, in the same tab. */
export type StepGame = (direction: AdjacentDirection) => Promise<void>;

export const FileChapterSwitchContext = createContext<SwitchFileChapter | null>(null);
export const FollowTranspositionContext = createContext<FollowTransposition | null>(null);
export const ChapterReturnContext = createContext<ChapterReturnControl | null>(null);
export const StepGameContext = createContext<StepGame | null>(null);

/** Returns the tab-scoped chapter switcher when inside `GameSwitchProvider`, else `null`. */
export function useFileChapterSwitch(): SwitchFileChapter | null {
    return use(FileChapterSwitchContext);
}

/** Returns the tab-scoped transposition jump when inside `GameSwitchProvider`, else `null`. */
export function useFollowTransposition(): FollowTransposition | null {
    return use(FollowTranspositionContext);
}

/** Returns the way back while the tab shows the chapter a transposition jump arrived at. */
export function useChapterReturn(): ChapterReturnControl | null {
    return use(ChapterReturnContext);
}

/** Returns the tab-scoped next/previous game step when inside `GameSwitchProvider`, else `null`. */
export function useStepGame(): StepGame | null {
    return use(StepGameContext);
}
