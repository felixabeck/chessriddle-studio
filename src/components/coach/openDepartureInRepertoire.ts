import type { Color } from "chessops";
import { type FocusLanding, fileWorkspaceAtom } from "@/state/atoms";
import {
    type IndexedRepertoireFile,
    type RepertoireSnapshot,
    readRepertoireIndex,
    refreshRepertoireIndex,
    indexedRepertoireColor,
} from "@/state/repertoireIndex";
import { openFile } from "@/utils/openFile";
import {
    activateOrOpenTab,
    type FindReviewedGameDeps,
    findReviewedGame,
    isCancelled,
    type OpenReviewedGameDeps,
    type OpenReviewedGameResult,
    positionBeforeMove,
    type ReviewedGameTarget,
} from "./openReviewedGame";
import { chapterOrientation } from "@/utils/preparationNotation";

/** A position of the repertoire: the file, its chapter, and where the chapter has it. */
export type RepertoirePosition = {
    file: IndexedRepertoireFile;
    chapter: number;
    landing: FocusLanding;
};

/**
 * Where the repertoire has `boardState` for `side`, as the review compared it: only chapters
 * played with `side` (the chapter's board orientation). A place in the file named `fileName` (the
 * file the review named) wins over another file, and a place the chapter continues from wins over
 * the end of a line, so the board shows the repertoire's move. `null` when no chapter has it.
 */
export function findRepertoirePosition(
    snapshot: RepertoireSnapshot,
    boardState: string,
    side: Color,
    fileName: string,
): RepertoirePosition | null {
    let best: { position: RepertoirePosition; rank: number } | null = null;
    for (const file of snapshot.files) {
        for (const chapter of file.chapters) {
            if (
                chapterOrientation(chapter.headers.orientation, indexedRepertoireColor(file)) !==
                side
            )
                continue;
            for (const node of chapter.nodes) {
                if (node.boardState !== boardState) continue;
                const rank = (file.file.name === fileName ? 2 : 0) + (node.hasContinuation ? 1 : 0);
                if (best === null || rank > best.rank) {
                    best = {
                        position: {
                            file,
                            chapter: chapter.chapter,
                            landing: { path: [...node.path], boardState },
                        },
                        rank,
                    };
                }
            }
        }
    }
    return best?.position ?? null;
}

export type OpenDepartureInRepertoireDeps = FindReviewedGameDeps &
    Pick<OpenReviewedGameDeps, "setTabs" | "store" | "navigateToBoard"> & {
        openFile?: typeof openFile;
    };

export type OpenDepartureInRepertoireResult =
    | OpenReviewedGameResult
    /** The repertoire does not have the position; `partial` when it could not be read whole. */
    | { status: "not-in-repertoire"; partial: boolean };

/**
 * Opens the repertoire at the position where a reviewed game left it, so the board shows the
 * repertoire's move there. The position is read from the game as it is stored now, and looked up
 * in the repertoire as it is now, so an edited repertoire file is found where it has the position
 * today. A position of the merged tree under the repertoire's colour is shown in the file's tree
 * tab, any other in the game that holds it. A tab already open, not one that is closing, is
 * activated; otherwise it opens (`activateOrOpenTab`). The board lands on the position with the
 * notation focused.
 */
export async function openDepartureInRepertoire(
    target: { game: ReviewedGameTarget & { ply: number }; fileName: string },
    deps: OpenDepartureInRepertoireDeps,
): Promise<OpenDepartureInRepertoireResult> {
    const { signal } = deps;
    const found = await findReviewedGame(target.game, deps);
    if (found.status !== "found") return found;

    let before;
    try {
        before = await positionBeforeMove(found.game, target.game.ply, signal);
    } catch (error) {
        if (isCancelled(error, signal)) return { status: "cancelled" };
        return { status: "failed", error };
    }
    if (signal?.aborted) return { status: "cancelled" };
    if (!before) return { status: "not-in-repertoire", partial: false };

    const workspace = deps.store.get(fileWorkspaceAtom);
    if (workspace === null) return { status: "not-in-repertoire", partial: false };
    // Never rejects; a failed listing marks the index partial.
    await refreshRepertoireIndex(workspace);
    if (signal?.aborted) return { status: "cancelled" };
    const snapshot = readRepertoireIndex(workspace);
    // Another refresh started meanwhile: the index is not settled, so not-found is not known.
    if (snapshot === null) return { status: "not-in-repertoire", partial: true };

    const position = findRepertoirePosition(
        snapshot,
        before.boardState,
        before.side,
        target.fileName,
    );
    if (!position) {
        return {
            status: "not-in-repertoire",
            partial: snapshot.partial || snapshot.files.some((file) => file.partial),
        };
    }

    // A position of the merged tree under the repertoire's colour is shown in the file's tree tab
    // (C6); any other, in the game that holds it.
    const file = position.file.file;
    let treeLanding = null;
    if (indexedRepertoireColor(position.file) === before.side) {
        // A failed load of the tree code shows the game, as an unreadable document does.
        treeLanding = await import("@/utils/openTreeTab")
            .then(({ treeLandingOf }) => treeLandingOf(file, before.boardState, before.side))
            .catch(() => null);
        if (signal?.aborted) return { status: "cancelled" };
    }
    const open = deps.openFile ?? openFile;
    return activateOrOpenTab({
        store: deps.store,
        origin: treeLanding
            ? { kind: "repertoireTree", file }
            : { kind: "file", file, gameNumber: position.chapter },
        landing: treeLanding ?? position.landing,
        open: () =>
            open(file, deps.setTabs, {
                ...(treeLanding ? {} : { gameNumber: position.chapter }),
                store: deps.store,
                signal,
            }),
        navigateToBoard: deps.navigateToBoard,
        signal,
    });
}
