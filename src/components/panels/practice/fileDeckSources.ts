import {
    buildFromSources,
    getCardStatus,
    inScopeCards,
    type PracticeSource,
} from "@/components/files/opening";
import type { Position } from "@/utils/practicePosition";
import {
    gamesWithPosition,
    practiceColorOf,
    type RepertoireDocument,
} from "@/state/repertoireDocument";
import { computeReachWeights, type TreeStatistics } from "@/utils/repertoire";
import type { TrainingTarget } from "./runPlanner";
import { tabStorage } from "@/state/store/tabStorage";
import { getCachedTreeStore } from "@/state/store/tree";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import {
    getTabGameNumber,
    getTabStoredFile,
    getTabTreeKey,
    isTreeTab,
    type Tab,
} from "@/utils/tabs";
import { getBoardState, type GameHeaders, type TreeNode } from "@/utils/treeReducer";

/**
 * A tree open in a tab of the file, possibly with edits not yet saved. `tree` marks the file's
 * tree tab, which holds no game of its own (f-20261212-08).
 */
export type OpenTabTree = {
    game: number;
    root: TreeNode;
    headers: GameHeaders;
    tree?: { dirty: boolean };
};

/** The game number a tree tab stands under: it holds no single game. */
export const TREE_TAB_GAME = -1;

/** An open tab's tree as a source of its file's deck; a tree tab says whether it is unsaved. */
export function currentTabTree(
    game: number,
    state: { root: TreeNode; headers: GameHeaders; dirty?: boolean },
): OpenTabTree {
    return {
        game,
        root: state.root,
        headers: state.headers,
        ...(game === TREE_TAB_GAME ? { tree: { dirty: state.dirty !== false } } : {}),
    };
}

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
        const tabFile = getTabStoredFile(tab);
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
            trees.push(
                currentTabTree(isTreeTab(tab) ? TREE_TAB_GAME : getTabGameNumber(tab), state),
            );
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
        if (tree.tree) {
            // A clean tree tab is the games on disk. A dirty one adds only its unsaved positions:
            // a card of the document's tree comes from the games, under each game's own colour and
            // Start. A move whose mistake mark was only taken off in the tab has no card on disk,
            // so the tab gives it.
            if (!tree.tree.dirty || document?.status !== "ready" || !document.tree) return;
            ranked.push({
                game: Number.MAX_SAFE_INTEGER,
                rank,
                source: {
                    root: tree.root,
                    color: document.color,
                    start: [],
                    exclude: mergedTreeCardKeys(document) ?? undefined,
                },
            });
            return;
        }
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

/**
 * The file's games that hold the position of `fen` and are not shown by the tab of `game`: where
 * practice looks for a reply the tab's tree does not hold, paused games included. The tab's own
 * game, for the tree tab every game of the merged tree, is left out: its copy on disk would still
 * hold a reply just deleted in the tab. None without a ready document, nor for the tree tab while
 * the document has no merged tree to tell which games it shows.
 */
export function otherGameSources(
    document: RepertoireDocument | null,
    game: number,
    fen: string,
): PracticeSource[] {
    if (document?.status !== "ready" || (game === TREE_TAB_GAME && !document.tree)) return [];
    const holding = new Set(gamesWithPosition(document, fen));
    return document.games.flatMap(({ index, usable, inTree, tree, color, start }) => {
        const shown = game === TREE_TAB_GAME ? inTree : index === game;
        return usable && tree && !shown && holding.has(index)
            ? [{ root: tree.root, color, start }]
            : [];
    });
}

/** The cards each usable, unpaused game of the file asks, in file order (only the `picked` games). */
function* trainedGameCards(document: ReadyDocument, picked?: ReadonlySet<number>) {
    for (const game of document.games) {
        if (!game.usable || !game.tree || game.trainingPaused) continue;
        if (picked && !picked.has(game.index)) continue;
        const cards = buildFromSources([
            { root: game.tree.root, color: game.color, start: game.start, stable: true },
        ]);
        for (const card of cards) yield { game, boardState: getBoardState(card.fen) };
    }
}

/** The cards trained in the tree tab: none while a game is paused, or without a merged tree. */
function treeTrainedCards(document: ReadyDocument): ReadonlySet<string> | null {
    return document.games.some((game) => game.trainingPaused) ? null : mergedTreeCardKeys(document);
}

export type ReadyDocument = Extract<RepertoireDocument, { status: "ready" }>;

/**
 * Each card's training target (A10, C6): `"tree"` for a card of the merged tree under the
 * repertoire's colour, trained in the tree tab; else the first usable game of the file, in file
 * order, in which the position is a card under that game's colour and Start. A card no game on
 * disk asks has none. A paused game (`[Training "paused"]`) is no target, and while any game is
 * paused no card goes to the merged tree, which would also ask the paused game's moves. With
 * `picked` only those games are targets, each card in the first of them that asks it.
 */
export function cardTrainingGames(
    document: ReadyDocument,
    picked?: ReadonlySet<number>,
): Map<string, TrainingTarget> {
    const games = new Map<string, TrainingTarget>();
    if (!picked) {
        for (const boardState of treeTrainedCards(document) ?? []) games.set(boardState, "tree");
    }
    for (const { game, boardState } of trainedGameCards(document, picked)) {
        if (!games.has(boardState)) games.set(boardState, game.index);
    }
    return games;
}

/** Per board state and game that asks it: where that game's card is trained. */
export type CardTargets = ReadonlyMap<string, ReadonlyMap<number, TrainingTarget>>;

/**
 * Where each game's own cards are trained, per position and game: in the tree tab when the merged
 * tree holds the game and asks the position, else in the game's tab. `cardTrainingGames` names one
 * place per position whatever its reply; a preparation needs a place that holds the reply it asks.
 */
export function cardTargetsByGame(document: ReadyDocument): CardTargets {
    const targets = new Map<string, Map<number, TrainingTarget>>();
    const treeCards = treeTrainedCards(document);
    for (const { game, boardState } of trainedGameCards(document)) {
        let ofPosition = targets.get(boardState);
        if (!ofPosition) targets.set(boardState, (ofPosition = new Map()));
        ofPosition.set(game.index, game.inTree && treeCards?.has(boardState) ? "tree" : game.index);
    }
    return targets;
}

/**
 * `cards`, new as a tree gives them, with the deck's schedules. A card the deck does not hold yet (a
 * line just added, a file never practised) stays new; the deck has it once the tab that trains it
 * is synced.
 */
export function withSchedules(cards: readonly Position[], deck: readonly Position[]): Position[] {
    const held = new Map(deck.map((position) => [getBoardState(position.fen), position]));
    return cards.map((fresh) => {
        const known = held.get(getBoardState(fresh.fen));
        return known ? { ...fresh, card: known.card, weight: known.weight } : fresh;
    });
}

/** The trees of the file's usable, unpaused games, in file order (only the `picked` ones). */
export function trainedSources(
    document: ReadyDocument,
    picked?: ReadonlySet<number>,
): PracticeSource[] {
    return document.games.flatMap(({ index, usable, tree, trainingPaused, color, start }) =>
        usable && tree && !trainingPaused && (!picked || picked.has(index))
            ? [{ root: tree.root, color, start, stable: true }]
            : [],
    );
}

/** The trainable cards of a document with a deck's schedules, kept while both are in use. */
const trainableCards = new WeakMap<ReadyDocument, WeakMap<readonly Position[], Position[]>>();

/**
 * The cards automatic training offers (Train openings, due counts, the Coach's overview): those
 * the file's usable, unpaused games ask, in file order, with the schedules of the stored deck
 * `positions`. The deck itself follows the file only while its Practice panel is shown, so a line
 * just added is offered as new and a deleted one is not offered, while the deck keeps its schedule.
 * The stored deck as it is while the document cannot be read in full. The same document and deck
 * give the same array.
 */
export function trainablePositions(
    document: RepertoireDocument | null | undefined,
    positions: Position[],
): Position[] {
    if (document?.status !== "ready" || !document.complete) return positions;
    let byDeck = trainableCards.get(document);
    if (!byDeck) trainableCards.set(document, (byDeck = new WeakMap()));
    let cards = byDeck.get(positions);
    if (!cards) {
        cards = withSchedules(buildFromSources(trainedSources(document)), positions);
        byDeck.set(positions, cards);
    }
    return cards;
}

/** The merged tree's own cards (user to move), by board state. Null without a merged tree. */
export function mergedTreeCardKeys(document: ReadyDocument): ReadonlySet<string> | null {
    if (!document.tree) return null;
    const { root } = document.tree;
    return new Set(
        buildFromSources([{ root, color: document.color, start: [], stable: true }]).map((card) =>
            getBoardState(card.fen),
        ),
    );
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
    const cards = mergedTreeCardKeys(document)!;
    for (const key of [...weights.keys()]) if (!cards.has(key)) weights.delete(key);
    return weights;
}

/**
 * Where Home's "To train" row trains the file (C6): the tree tab when any due card targets it, else
 * the game of the first due card, in deck order, that has a game. Without a due card that has one,
 * the never trained cards decide the same way; `null` when none of them has one either.
 */
export function dueTrainingTarget(
    document: ReadyDocument,
    positions: Position[],
    now: Date = new Date(),
): TrainingTarget | null {
    const targets = cardTrainingGames(document);
    for (const asked of ["due", "unseen"] as const) {
        let first: number | null = null;
        for (const position of inScopeCards(positions)) {
            if (getCardStatus(position.card, now) !== asked) continue;
            const target = targets.get(getBoardState(position.fen));
            if (target === "tree") return "tree";
            if (target !== undefined && first === null) first = target;
        }
        if (first !== null) return first;
    }
    return null;
}
