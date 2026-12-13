import { buildFromSources, type PracticeSource } from "@/components/files/opening";
import { practiceColorOf, type RepertoireDocument } from "@/state/repertoireDocument";
import { computeReachWeights, type TreeStatistics } from "@/utils/repertoire";
import { tabStorage } from "@/state/store/tabStorage";
import { getCachedTreeStore } from "@/state/store/tree";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { getTabFile, getTabGameNumber, getTabTreeKey, type Tab } from "@/utils/tabs";
import { getBoardState, type GameHeaders, type TreeNode } from "@/utils/treeReducer";

/** A tree open in a tab of the file, possibly with edits not yet saved. */
export type OpenTabTree = { game: number; root: TreeNode; headers: GameHeaders };

/**
 * The trees of the file's other open tabs (every game). `unreadable` when one of them cannot be
 * inspected: its unknown cards then protect every card of the deck; the readable ones still count.
 */
export function collectOpenTabTrees({
    tabs,
    currentTabId,
    file,
}: {
    tabs: readonly Tab[];
    currentTabId: string | undefined;
    file: string;
}): { trees: OpenTabTree[]; unreadable: boolean } {
    const trees: OpenTabTree[] = [];
    let unreadable = false;
    for (const tab of tabs) {
        if (tab.value === currentTabId) continue;
        const tabFile = getTabFile(tab);
        if (!tabFile || fileWorkspaceKey(tabFile.handle) !== file) continue;
        try {
            const cached = getCachedTreeStore(tab.value);
            if (cached) {
                const status = tabStorage.getStatus(getTabTreeKey(tab));
                if (status.kind !== "available" && status.kind !== "absent") {
                    unreadable = true;
                    continue;
                }
            }
            const state = cached
                ? cached.getState()
                : tabStorage.readForClone(getTabTreeKey(tab), tab.treeKey !== undefined);
            if (!state) continue;
            trees.push({ game: getTabGameNumber(tab), root: state.root, headers: state.headers });
        } catch {
            unreadable = true;
        }
    }
    return { trees, unreadable };
}

export type FileDeckSources = {
    sources: PracticeSource[];
    /** Every card source is known: a card in no source's tree may be removed. */
    complete: boolean;
};

/**
 * The file deck's sources (A7): every usable game of the file's document and every open tab of
 * the file, in file order; within one game its open tabs (the current one first) come before the
 * copy on disk, so an unsaved answer wins. Nothing may be removed while the document is not
 * ready, stopped at a bound or holds an unusable game, or an open tab cannot be inspected; and
 * without a ready document a tab of a game without its own colour gives no cards.
 */
export function fileDeckSources({
    document,
    current,
    others,
}: {
    document: RepertoireDocument | null;
    current: OpenTabTree;
    others: { trees: readonly OpenTabTree[]; unreadable: boolean };
}): FileDeckSources {
    const ranked: { game: number; rank: number; source: PracticeSource }[] = [];
    const ofTab = (tree: OpenTabTree, rank: number) => {
        // An uncoloured game's colour is the repertoire's, unknown without a ready document.
        if (document?.status !== "ready" && !tree.headers.orientation) return;
        ranked.push({
            game: tree.game,
            rank,
            source: {
                root: tree.root,
                color: practiceColorOf(tree.headers.orientation, document),
                start: tree.headers.start ?? [],
            },
        });
    };
    ofTab(current, 0);
    for (const tree of others.trees) ofTab(tree, 1);
    if (document?.status === "ready") {
        for (const game of document.games) {
            if (!game.usable || !game.tree) continue;
            ranked.push({
                game: game.index,
                rank: 2,
                source: {
                    root: game.tree.root,
                    color: game.color,
                    start: game.start,
                    stable: true,
                },
            });
        }
    }
    ranked.sort((left, right) => left.game - right.game || left.rank - right.rank);
    return {
        sources: ranked.map(({ source }) => source),
        complete:
            !others.unreadable &&
            document?.status === "ready" &&
            document.complete &&
            document.games.every((game) => game.usable),
    };
}

type ReadyDocument = Extract<RepertoireDocument, { status: "ready" }>;

/**
 * Each card's training game (A10): the first usable game of the file, in file order, in which the
 * position is a card under that game's colour and Start. A card no game on disk asks has none.
 */
export function cardTrainingGames(document: ReadyDocument): Map<string, number> {
    const games = new Map<string, number>();
    for (const game of document.games) {
        if (!game.usable || !game.tree) continue;
        const cards = buildFromSources([
            { root: game.tree.root, color: game.color, start: game.start, stable: true },
        ]);
        for (const card of cards) {
            const boardState = getBoardState(card.fen);
            if (!games.has(boardState)) games.set(boardState, game.index);
        }
    }
    return games;
}

/**
 * Reach weights of the file deck (A9): computed on the document's merged tree under the
 * repertoire's colour with no Start, kept only for that tree's own cards (user to move), so a
 * card of a game of the other colour or another start keeps its stored weight. Null without a
 * merged tree.
 */
export function mergedTreeReachWeights(
    document: RepertoireDocument | null,
    statistics: TreeStatistics,
): Map<string, number> | null {
    if (document?.status !== "ready" || !document.tree) return null;
    const root = document.tree.root;
    const weights = computeReachWeights(root, document.color, [], statistics);
    if (!weights) return null;
    const cards = new Set(
        buildFromSources([{ root, color: document.color, start: [], stable: true }]).map((card) =>
            getBoardState(card.fen),
        ),
    );
    for (const key of [...weights.keys()]) if (!cards.has(key)) weights.delete(key);
    return weights;
}
