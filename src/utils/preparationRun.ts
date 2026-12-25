import type { createStore } from "jotai";
import { type Card, fsrs } from "ts-fsrs";
import type { FileMetadata } from "@/components/files/file";
import { deckCountable } from "@/components/library/useLibraryDueCounts";
import type { CardTargets } from "@/components/panels/practice/fileDeckSources";
import {
    TIMED_RUN_INITIAL_PACE_SECONDS,
    type TimedRunCandidate,
} from "@/components/panels/practice/runPlanner";
import { deckAtomFamily, type TimedRunChapter } from "@/state/atoms";
import { fileDeckKey, type PracticeDeckValue } from "@/state/practiceStorage";
import { abortError, subscribeUntil } from "@/state/subscribeUntil";
import { createConcurrencyLimit } from "@/utils/concurrency";
import type { MoveOrder, PreparationView } from "@/utils/opponentPreparation";
import type { Position } from "@/utils/practicePosition";
import type { GraphSource, PreparationGraph, PreparationSelection } from "@/utils/preparationGraph";
import { getBoardState } from "@/utils/treeReducer";

/** Maximum number of file decks hydrated concurrently before starting a preparation run. */
const PREPARATION_DECK_CONCURRENCY = 4;

type JotaiStore = ReturnType<typeof createStore>;

/** What a preparation trains after the opponent's own lines. */
export type PreparationScope =
    /** His lines, then the common replies his games do not have. */
    | "fill"
    /** Only his lines. */
    | "strict"
    /** Everything below his lines, in one ranking. */
    | "all";

/** One file that can ask a position. */
export type PreparationSourceFile = {
    workspaceKey: string;
    file: FileMetadata;
    /** The chapters of the file that hold the position. */
    chapters: readonly number[];
    /** The file's moves there, without repeats. */
    answers: readonly string[];
    order: number;
};

/** One position a preparation can train. */
export type PreparationTarget = {
    boardState: string;
    /** 0 for what is trained first, 1 for the common replies trained after the opponent's own. */
    tier: number;
    /** Stands in the opponent's games; else it is a common reply. */
    his: boolean;
    reach: number;
    sources: readonly PreparationSourceFile[];
    /** His move order, where his games reach the position only through a transposition. */
    transposed?: MoveOrder;
};

export type PreparationRunBuildResult = {
    candidates: TimedRunCandidate[];
    chapters: TimedRunChapter[];
    skippedChapters: number;
};

function sourceFiles(
    graph: PreparationGraph,
    sources: readonly GraphSource[],
): PreparationSourceFile[] {
    const byFile = new Map<number, GraphSource[]>();
    for (const source of sources) {
        const known = byFile.get(source.fileIndex);
        if (known) known.push(source);
        else byFile.set(source.fileIndex, [source]);
    }
    return [...byFile].map(([fileIndex, ofFile]) => ({
        workspaceKey: graph.files[fileIndex].workspaceKey,
        file: graph.files[fileIndex].file,
        chapters: [...new Set(ofFile.map((source) => source.chapter))],
        answers: [...new Set(ofFile.flatMap((source) => source.answers))],
        order: ofFile[0].order,
    }));
}

/** The positions a selection trains in `scope`, the opponent's own first, then by likelihood. */
export function preparationTargets(
    view: Pick<PreparationView, "graph" | "reach" | "transposed">,
    selection: Pick<PreparationSelection, "his" | "replies">,
    scope: PreparationScope,
): PreparationTarget[] {
    const target = (boardState: string, tier: number, his: boolean): PreparationTarget => {
        const transposed = view.transposed.get(boardState);
        return {
            boardState,
            tier,
            his,
            reach: view.reach.get(boardState)!,
            sources: sourceFiles(view.graph, view.graph.positions.get(boardState)!.sources),
            ...(transposed ? { transposed } : {}),
        };
    };
    const targets = [...selection.his].map((key) => target(key, 0, true));
    if (scope !== "strict") {
        const tier = scope === "all" ? 0 : 1;
        for (const key of selection.replies) targets.push(target(key, tier, false));
    }
    return targets.sort(
        (a, b) => a.tier - b.tier || b.reach - a.reach || a.sources[0].order - b.sources[0].order,
    );
}

/** What the first `minutes` of a training hold at the pace a run starts with. */
export function sessionSize(
    targets: readonly PreparationTarget[],
    minutes: number,
): { positions: number; replies: number; minutes: number } {
    const fitting = Math.floor((minutes * 60) / TIMED_RUN_INITIAL_PACE_SECONDS);
    const session = targets.slice(0, fitting);
    return {
        positions: session.length,
        replies: session.filter((target) => !target.his).length,
        minutes: Math.max(1, Math.ceil((session.length * TIMED_RUN_INITIAL_PACE_SECONDS) / 60)),
    };
}

/** A move that is surely remembered still counts this much of its likelihood. */
const MIN_FORGETTING = 0.05;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const scheduler = fsrs();

/** How likely the user has forgotten the card's move; a new card counts as forgotten. */
function forgetting(card: Card | undefined, now: Date): number {
    if (!card || card.reps === 0) return 1;
    const reviewed = card.last_review ? new Date(card.last_review).getTime() : Number.NaN;
    if (!Number.isFinite(reviewed) || !(card.stability > 0)) return 1;
    const days = Math.max(0, now.getTime() - reviewed) / MS_PER_DAY;
    return Math.max(MIN_FORGETTING, 1 - scheduler.forgetting_curve(days, card.stability));
}

/**
 * Builds timed-run candidates and chapters from a preparation's positions, their files' settled
 * decks (one per file) and where each file's games train their cards (`cardTargetsByGame`). A
 * position is asked where a chapter that holds one of its moves is trained, the tree tab before a
 * chapter's own, and only those moves are the answer. Within a tier
 * the positions that are likely to come up and likely forgotten come first. The same position with
 * the same moves in several files is asked once, by the first file that can. Chapters of a file
 * whose deck cannot be read or written, or whose document is not readable in full (no training
 * targets), are left out and counted. All unseen candidates stay (the "New moves per session" cap
 * does not apply).
 */
export function buildPreparationRunCandidates(
    targets: readonly PreparationTarget[],
    decks: ReadonlyMap<string, PracticeDeckValue>,
    trainingTargets: ReadonlyMap<string, CardTargets>,
    now: Date = new Date(),
): PreparationRunBuildResult {
    const candidates: TimedRunCandidate[] = [];
    const chapters = new Map<string, TimedRunChapter>();
    const skipped = new Set<string>();
    const cardsOf = new Map<string, Map<string, Position>>();

    for (const { boardState, tier, reach, sources } of targets) {
        const asked = new Set<string>();
        for (const { workspaceKey, file, chapters: held, answers, order } of sources) {
            const deck = decks.get(workspaceKey);
            const targetsOfFile = trainingTargets.get(workspaceKey);
            if (!deck || !deckCountable(deck) || !targetsOfFile) {
                for (const chapter of held) skipped.add(`${workspaceKey}\u0000${chapter}`);
                continue;
            }
            const byChapter = targetsOfFile.get(boardState);
            const places = held.flatMap((chapter) => byChapter?.get(chapter) ?? []);
            const game = places.includes("tree") ? "tree" : places[0];
            const answerKey = [...answers].sort().join(" ");
            if (game === undefined || asked.has(answerKey)) continue;
            asked.add(answerKey);

            let cards = cardsOf.get(workspaceKey);
            if (!cards) {
                cards = new Map();
                for (const position of deck.positions) {
                    const key = getBoardState(position.fen);
                    if (!cards.has(key)) cards.set(key, position);
                }
                cardsOf.set(workspaceKey, cards);
            }
            const card = cards.get(boardState)?.card;
            const dueAt = card ? new Date(card.due).getTime() : 0;
            candidates.push({
                file: workspaceKey,
                game,
                positionKey: boardState,
                kind: card && card.reps > 0 ? "due" : "unseen",
                weight: reach * forgetting(card, now),
                dueAt: Number.isFinite(dueAt) ? dueAt : 0,
                treeIndex: order,
                tier,
                answers,
            });
            const chapterKey = `${workspaceKey}\u0000${game}`;
            if (!chapters.has(chapterKey)) {
                chapters.set(chapterKey, { file: workspaceKey, game, metadata: file });
            }
        }
    }

    candidates.sort(
        (a, b) => a.tier! - b.tier! || b.weight! - a.weight! || a.treeIndex - b.treeIndex,
    );
    return { candidates, chapters: [...chapters.values()], skippedChapters: skipped.size };
}

function readSingleDeck(
    store: JotaiStore,
    file: string,
    signal: AbortSignal,
): Promise<PracticeDeckValue> {
    const deckAtom = deckAtomFamily(fileDeckKey(file));
    return subscribeUntil(
        signal,
        (check) => store.sub(deckAtom, check),
        () => {
            const value = store.get(deckAtom);
            return value.status === "loading" ? undefined : value;
        },
    );
}

/**
 * Reads the deck of each requested file through `deckAtomFamily` (the practice storage's own read
 * path, which runs the file's deck step), a few at a time, waiting while a deck is `loading` and
 * unsubscribing on settle or abort. Never writes to any deck.
 */
export async function readPreparationDecks(
    store: JotaiStore,
    files: readonly string[],
    signal: AbortSignal,
): Promise<Map<string, PracticeDeckValue>> {
    if (signal.aborted) throw abortError();
    const results = new Map<string, PracticeDeckValue>();
    const run = createConcurrencyLimit(PREPARATION_DECK_CONCURRENCY);
    await Promise.all(
        [...new Set(files)].map((file) =>
            run(async () => {
                if (signal.aborted) throw abortError();
                results.set(file, await readSingleDeck(store, file, signal));
            }),
        ),
    );
    return results;
}
