import i18n from "i18next";
import { getDefaultStore } from "jotai";
import type { StoreApi } from "zustand";
import type { FileMetadata } from "@/components/files/file";
import { fileWorkspaceAtom } from "@/state/atoms";
import {
    type IndexedRepertoireChapter,
    type IndexedRepertoireFile,
    indexedRepertoireColor,
    readRepertoireIndex,
    refreshRepertoireIndex,
} from "@/state/repertoireIndex";
import type { TreeStoreState } from "@/state/store/tree";
import { lineTitleOf } from "@/utils/lineTitle";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { isSingleTreeRepertoire } from "@/utils/repertoireLayout";

export type RepertoireColor = "white" | "black";

type ColoredChapter = { headers: { orientation?: RepertoireColor | null } };

/**
 * The color every chapter that has one agrees on, or `null` when no chapter has a color or two
 * chapters disagree. Chapters without a color do not vote: they are what this color fills in.
 */
export function sharedChapterColor(chapters: readonly ColoredChapter[]): RepertoireColor | null {
    let shared: RepertoireColor | null = null;
    for (const { headers } of chapters) {
        const color = headers.orientation;
        if (!color) continue;
        if (shared !== null && shared !== color) return null;
        shared = color;
    }
    return shared;
}

/** Whether `file` is a repertoire, the only kind of file whose games carry a color. */
export function isRepertoireFile(file: FileMetadata): boolean {
    return file.metadata.type === "repertoire";
}

/**
 * The colour of repertoire `file` (O2 of the three-views plan): the colour most of its usable
 * indexed chapters carry, as its tree has it (`indexedRepertoireColor`). `null` when the file is no
 * repertoire or is not in the index (outside the index bounds or unreadable), so nothing is
 * stamped from a guess.
 */
export async function repertoireFileColor(file: FileMetadata): Promise<RepertoireColor | null> {
    const indexed = await indexedRepertoireFile(file);
    return indexed ? indexedRepertoireColor(indexed) : null;
}

/**
 * The colour every indexed chapter of repertoire `file` that has one agrees on
 * (`sharedChapterColor`), or `null`: whether a chapter's missing colour is in doubt.
 */
export async function repertoireSharedColor(file: FileMetadata): Promise<RepertoireColor | null> {
    const indexed = await indexedRepertoireFile(file);
    return indexed ? sharedChapterColor(indexed.chapters) : null;
}

/**
 * The colour of a repertoire made of `files` (Combine's default): O2's rule over all their indexed
 * chapters, or `null` when none of them is indexed.
 */
export async function repertoireFilesColor(
    files: readonly FileMetadata[],
): Promise<RepertoireColor | null> {
    const indexed = (await Promise.all(files.map(indexedRepertoireFile))).filter(
        (file) => file !== null,
    );
    if (indexed.length === 0) return null;
    return indexedRepertoireColor({ chapters: indexed.flatMap((file) => file.chapters) });
}

/** Repertoire `file` as the brought-up-to-date index holds it, or `null` (see above). */
async function indexedRepertoireFile(file: FileMetadata): Promise<IndexedRepertoireFile | null> {
    if (!isRepertoireFile(file)) return null;
    const workspace = getDefaultStore().get(fileWorkspaceAtom);
    await refreshRepertoireIndex(workspace);
    const key = fileWorkspaceKey(file.handle);
    return readRepertoireIndex(workspace)?.files.find((f) => f.workspaceKey === key) ?? null;
}

/**
 * The refusal of a second game for a single-tree repertoire: a validation error that names the way
 * lines get into the tree instead. Nothing has been written when it is raised.
 */
export function singleTreeSecondGameRefusal(): { category: "validation"; message: string } {
    return {
        category: "validation",
        message: i18n.t("Files.SingleTree.NoSecondGame", {
            defaultValue:
                "This repertoire is kept as one tree, so it takes no second game. Open it and add the moves on its board, or use “Add lines to a repertoire…” from another board.",
        }),
    };
}

/**
 * The one game of `file` when the index says it is a single-tree repertoire (`isSingleTreeRepertoire`
 * over the game count the index read and the game's tag), else `null`. A file outside the index
 * bounds or not fully read is answered as a chapter repertoire.
 */
export async function singleTreeChapterOf(
    file: FileMetadata,
): Promise<IndexedRepertoireChapter | null> {
    return singleTreeChapterIn(await indexedRepertoireFile(file));
}

function singleTreeChapterIn(
    indexed: IndexedRepertoireFile | null,
): IndexedRepertoireChapter | null {
    const chapter = indexed?.chapters[0];
    if (!indexed || indexed.partial || indexed.chapters.length !== 1 || !chapter) return null;
    return isSingleTreeRepertoire({
        type: indexed.file.metadata.type,
        games: indexed.file.numGames,
        layout: chapter.layout,
    })
        ? chapter
        : null;
}

/** Where lines added to a repertoire file go: its one tree, or one of its chapters. */
export type RepertoireLinesTarget =
    | { kind: "tree" }
    | { kind: "chapters"; chapters: { game: number; title: string | undefined }[] };

/**
 * Repertoire `file` as a target for "Add lines to a repertoire…": its one tree when it is a
 * single-tree repertoire (`singleTreeChapterOf`), else every game as a chapter, titled from the
 * chapter headers the index holds. A chapter outside the index has no title.
 */
export async function repertoireLinesTarget(file: FileMetadata): Promise<RepertoireLinesTarget> {
    const indexed = await indexedRepertoireFile(file);
    if (singleTreeChapterIn(indexed)) return { kind: "tree" };
    const titles = new Map(
        (indexed?.chapters ?? []).map((chapter) => [
            chapter.chapter,
            lineTitleOf(chapter.headers).name,
        ]),
    );
    return {
        kind: "chapters",
        chapters: Array.from({ length: file.numGames }, (_, game) => ({
            game,
            title: titles.get(game),
        })),
    };
}

/**
 * Whether the game in `store`, saved into `file`, needs a color filled in: `file` is a repertoire
 * and the game has none. Synchronous, so callers that do not need one keep their timing.
 */
export function needsRepertoireColor(store: StoreApi<TreeStoreState>, file: FileMetadata): boolean {
    return isRepertoireFile(file) && !store.getState().headers.orientation;
}

/**
 * Gives the game in `store` `color` when it still has none, so a chapter added to or edited in a
 * Black repertoire is saved — and shown — as Black. The caller looks the color up with
 * `repertoireFileColor` and checks it still owns the game before calling this. Returns whether the
 * headers changed.
 */
export function fillRepertoireColor(
    store: StoreApi<TreeStoreState>,
    color: RepertoireColor | null,
): boolean {
    const { headers, setHeaders } = store.getState();
    if (color === null || headers.orientation) return false;
    setHeaders({ ...headers, orientation: color });
    return true;
}
