import type { ComboboxData } from "@mantine/core";
import type { TFunction } from "i18next";
import { createEmptyCard } from "ts-fsrs";
import { buildFromSources, firstPracticeCards } from "@/components/files/opening";
import { lineSectionOf } from "@/components/files/lineSection";
import { lineTitleOf } from "@/utils/lineTitle";
import { isPrefix } from "@/utils/misc";
import type { Position } from "@/utils/practicePosition";
import { isInPracticeScope } from "@/utils/practiceScope";
import { getBoardState, repertoireNodes, type TreeNode } from "@/utils/treeReducer";
import { cardTrainingGames, type ReadyDocument } from "./fileDeckSources";
import {
    trainingGameChapters,
    type TimedRunChapterPositions,
    type TrainingTarget,
} from "./runPlanner";

/**
 * The part of a repertoire file a player picked to train: one chapter, or the section that starts
 * at a chapter. `stamp` is the chapter's as the list showed it, so another chapter that took its
 * place is never trained instead.
 */
export type ChapterScope = { kind: "chapter" | "section"; index: number; stamp: string };

/**
 * The cards of a picked part, by the tab that trains them. `null` when the part is no longer
 * where the player picked it.
 */
export type PickedCards = (
    file: string,
    document: ReadyDocument,
    positions: readonly Position[],
) => TimedRunChapterPositions[] | null;

/** The chapters of the section that starts at `index`: up to the next chapter that starts one. */
function sectionGames(document: ReadyDocument, index: number): number[] {
    const next = document.games.findIndex(
        (game, at) =>
            at > index && game.tree !== undefined && lineSectionOf(game.tree.headers) !== undefined,
    );
    return document.games.slice(index, next === -1 ? undefined : next).map((game) => game.index);
}

/**
 * `cards`, new as a tree gives them, with the deck's schedules. A card the deck does not hold yet (a
 * line just added, a file never practised) stays new; the deck has it once the tab that trains it
 * is synced.
 */
function withSchedules(cards: readonly Position[], deck: readonly Position[]): Position[] {
    const held = new Map(deck.map((position) => [getBoardState(position.fen), position]));
    return cards.map((fresh) => {
        const known = held.get(getBoardState(fresh.fen));
        return known ? { ...fresh, card: known.card, weight: known.weight } : fresh;
    });
}

/** The cards of one chapter or section, each in its own chapter's tab; paused chapters give none. */
export function chapterCards({ kind, index, stamp }: ChapterScope): PickedCards {
    return (file, document, positions) => {
        if (document.games[index]?.stamp !== stamp) return null;
        const picked = new Set(kind === "chapter" ? [index] : sectionGames(document, index));
        const cards = buildFromSources(
            document.games.flatMap(({ index: game, tree, color, start }) =>
                picked.has(game) && tree ? [{ root: tree.root, color, start, stable: true }] : [],
            ),
        );
        return trainingGameChapters(
            file,
            withSchedules(cards, positions),
            cardTrainingGames(document, picked),
        );
    };
}

/**
 * The cards of the positions at and below the move at `path` of a board tab, in tree order,
 * trained in that tab (`target`), also when its chapter is paused. A position that comes earlier in
 * the tree too has its card there and is asked there (d-20261201-15), as for a group
 * (`lineCardPositions`).
 */
export function partCards({
    root,
    orientation,
    start,
    path,
    target,
}: {
    root: TreeNode;
    /** The tab's own colour; the repertoire's when it has none. */
    orientation: "white" | "black" | undefined;
    start: number[];
    path: number[];
    target: TrainingTarget;
}): PickedCards {
    return (file, document, positions) => {
        const color = orientation ?? document.color;
        const partStates = new Set<string>();
        for (const { node, position } of repertoireNodes(root, color)) {
            if (isPrefix(path, position) && isInPracticeScope(position, start))
                partStates.add(getBoardState(node.fen));
        }
        const cards: Position[] = [];
        for (const { fen, answer, boardState } of firstPracticeCards(root, color, start)) {
            if (partStates.has(boardState)) cards.push({ fen, answer, card: createEmptyCard() });
        }
        return [{ file, game: target, positions: withSchedules(cards, positions) }];
    };
}

/** Every chapter of the picked file. */
export const ALL_CHAPTERS = "all";

/** A select value for a scope; the stamp drops a choice whose chapter was edited or moved. */
const scopeValue = ({ kind, index, stamp }: ChapterScope) => `${kind}:${index}:${stamp}`;

/**
 * What a run over one repertoire can be limited to: its named sections and its chapters, numbered
 * as the Library lists them. Paused and unusable chapters are not offered. Null with fewer than
 * two chapters to choose from.
 */
export function chapterScopeData(
    t: TFunction,
    document: ReadyDocument,
): { data: ComboboxData; scopes: ReadonlyMap<string, ChapterScope> } | null {
    const scopes = new Map<string, ChapterScope>();
    const sections: { value: string; label: string }[] = [];
    const chapters: { value: string; label: string }[] = [];
    const add = (list: typeof sections, scope: ChapterScope, label: string) => {
        const value = scopeValue(scope);
        scopes.set(value, scope);
        list.push({ value, label });
    };
    const trains = (index: number) => {
        const game = document.games[index];
        return game.usable && !game.trainingPaused;
    };
    for (const { index, stamp, tree } of document.games) {
        if (!tree) continue;
        const section = lineSectionOf(tree.headers);
        if (section && sectionGames(document, index).some(trains)) {
            add(sections, { kind: "section", index, stamp }, section);
        }
        if (!trains(index)) continue;
        const { name, idea } = lineTitleOf(tree.headers);
        const title = [name ?? t("GameInfo.UntitledLine"), idea].filter(Boolean).join(" – ");
        add(chapters, { kind: "chapter", index, stamp }, `${index + 1}. ${title}`);
    }
    if (chapters.length < 2) return null;
    return {
        scopes,
        data: [
            { value: ALL_CHAPTERS, label: t("Home.TrainOpenings.AllChapters") },
            ...(sections.length > 0
                ? [{ group: t("Home.TrainOpenings.Sections"), items: sections }]
                : []),
            { group: t("Repertoire.View.Games"), items: chapters },
        ],
    };
}
