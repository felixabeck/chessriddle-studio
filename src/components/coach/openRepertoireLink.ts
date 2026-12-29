import type { PersonalRepertoireLink, PersonalRepertoirePlace } from "@/bindings";
import { fileWorkspaceAtom } from "@/state/atoms";
import {
    type IndexedRepertoireChapter,
    type IndexedRepertoireFile,
    repertoireFilesNamed,
} from "@/state/repertoireIndex";
import { settledRepertoire } from "@/state/settledRepertoire";
import { chapterLabel, movesToNode } from "@/utils/coach/repertoireLinks";
import { openFile } from "@/utils/openFile";
import { type GameOrigin, openTabOf } from "@/utils/tabs";
import { getBoardState, getNodeAtPath, pathOfSanLine } from "@/utils/treeReducer";
import {
    activateOrOpenTab,
    currentTreeRootOf,
    type OpenReviewedGameDeps,
    type OpenReviewedGameResult,
} from "./openReviewedGame";

/** The key of a repertoire link while it is being opened. */
export function repertoireLinkKey({ fileKey, chapter }: PersonalRepertoireLink): string {
    const place = chapter ? `:${chapter.number}:${chapter.line.join(" ")}` : "";
    return `repertoire:${fileKey}${place}`;
}

type Missing =
    /** The repertoire no longer has the file, the chapter or the position. */
    | { status: "gone" }
    /** Several files or chapters fit, and nothing tells which was meant. */
    | { status: "ambiguous" }
    /** Not found, but the repertoire could not be read whole. */
    | { status: "incomplete" };

export type OpenRepertoireLinkResult = OpenReviewedGameResult | Missing;

/** The only one of `candidates`, or why there is none. */
function only<T>(candidates: readonly T[], partial: boolean): { found: T } | Missing {
    if (candidates.length === 1) return { found: candidates[0] };
    if (candidates.length > 1) return { status: "ambiguous" };
    return { status: partial ? "incomplete" : "gone" };
}

/** The file of `link`: the same one, also renamed or moved, else the only one its name can mean. */
function fileOf(
    files: readonly IndexedRepertoireFile[],
    link: PersonalRepertoireLink,
    partial: boolean,
): { found: IndexedRepertoireFile } | Missing {
    const same = files.find((file) => file.workspaceKey === link.fileKey);
    if (same) return { found: same };
    return only(repertoireFilesNamed(files, link.fileName), partial);
}

type ChapterPlace = { chapter: IndexedRepertoireChapter; path: number[] };

/**
 * The chapter of `place` in `file` now: one that still plays the moves from its start to the same
 * position. The chapter's title tells which, then its number among chapters of one title; a chapter
 * of another title is taken only when no other plays the moves, since it was then renamed.
 */
function chapterOf(
    file: IndexedRepertoireFile,
    place: PersonalRepertoirePlace,
    partial: boolean,
): { found: ChapterPlace } | Missing {
    const boardState = getBoardState(place.fen);
    const line = place.line.join(" ");
    const playing = file.chapters.flatMap((chapter): ChapterPlace[] => {
        const paths = chapter.nodes
            .filter(
                (node, index) =>
                    node.boardState === boardState &&
                    node.path.length === place.line.length &&
                    movesToNode(chapter.nodes, index).moves.join(" ") === line,
            )
            .map((node) => node.path);
        // A chapter can hold one line twice, each with its own comments: the one that was meant.
        const path = paths.find((path) => path.join() === place.path.join()) ?? paths[0];
        return path ? [{ chapter, path: [...path] }] : [];
    });
    const titled = playing.filter(({ chapter }) => chapterLabel(chapter) === place.title);
    if (titled.length === 0) return only(playing, partial);
    const numbered = titled.filter(({ chapter }) => chapter.chapter + 1 === place.number);
    return only(titled.length > 1 && numbered.length > 0 ? numbered : titled, partial);
}

export type OpenRepertoireLinkDeps = Pick<
    OpenReviewedGameDeps,
    "setTabs" | "store" | "navigateToBoard" | "signal" | "background"
> & { openFile?: typeof openFile };

/**
 * Opens the place of the repertoire a Coach answer links to, as the repertoire is now: a file in
 * its tree tab, a chapter or position in the chapter's own tab, where its arrows and comments are
 * the chapter's own. A tab that already shows it is activated; its tree may hold unsaved edits, so
 * the moves are followed in that tree. A place that is gone, or that could mean several, opens
 * nothing and leaves every tab as it is.
 */
export async function openRepertoireLink(
    link: PersonalRepertoireLink,
    deps: OpenRepertoireLinkDeps,
): Promise<OpenRepertoireLinkResult> {
    const { signal, store, background } = deps;
    const workspace = store.get(fileWorkspaceAtom);
    if (workspace === null) return { status: "gone" };
    const snapshot = await settledRepertoire(workspace);
    if (signal?.aborted) return { status: "cancelled" };
    if (snapshot === null) return { status: "incomplete" };

    const inFile = fileOf(snapshot.files, link, snapshot.partial);
    if (!("found" in inFile)) return inFile;
    const { file } = inFile.found;
    const open = deps.openFile ?? openFile;
    if (!link.chapter) {
        return activateOrOpenTab({
            store,
            origin: { kind: "repertoireTree", file },
            landing: null,
            open: () => open(file, deps.setTabs, { store, signal, background }),
            navigateToBoard: deps.navigateToBoard,
            signal,
            background,
        });
    }

    // A listing that failed leaves the files as they were known before.
    const partial = inFile.found.partial || snapshot.partialReason === "listing-failed";
    const inChapter = chapterOf(inFile.found, link.chapter, partial);
    if (!("found" in inChapter)) return inChapter;
    const gameNumber = inChapter.found.chapter.chapter;
    let { path } = inChapter.found;
    const boardState = getBoardState(link.chapter.fen);
    const origin: GameOrigin = { kind: "file", file, gameNumber };
    const openTab = openTabOf(store, origin);
    const shown = openTab && currentTreeRootOf(openTab);
    if (shown) {
        const live = pathOfSanLine(shown, link.chapter.line, path);
        // An edited start position can play the same moves to another position.
        if (!live || getBoardState(getNodeAtPath(shown, live).fen) !== boardState) {
            return { status: "gone" };
        }
        path = live;
    }
    const landing = { path, boardState };
    return activateOrOpenTab({
        store,
        origin,
        landing,
        open: () =>
            open(file, deps.setTabs, {
                gameNumber,
                store,
                signal,
                ...(background ? { background, landing } : {}),
            }),
        navigateToBoard: deps.navigateToBoard,
        signal,
        background,
    });
}
