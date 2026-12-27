import {
    type Card,
    createEmptyCard,
    type FSRS,
    fsrs,
    type Grade,
    type ReviewLog,
    generatorParameters,
    Grades,
} from "ts-fsrs";
import type { Position } from "@/utils/practicePosition";
import { validWeight } from "@/utils/practicePosition";
import { dueFrom, MS_PER_DAY, trainingDaysBetween } from "@/utils/trainingDay";
import { isInPracticeScope, isUserToMove } from "@/utils/practiceScope";
import { hasMistakeNag } from "@/utils/annotation";
import {
    getBoardState,
    isPausedLine,
    isPracticeReply,
    practiceCardNodes,
    repertoireNodes,
    trainedNodes,
    type TreeNode,
    treeIterator,
} from "@/utils/treeReducer";

const DEFAULT_RETENTION = 0.9;
const MIN_RETENTION = 0.85;
const MAX_RETENTION = 0.95;
const RETENTION_SLOPE = 0.05;
const RETENTION_LOG10_OFFSET = 2;
const RETENTION_DECIMALS = 2;

/** 0.90 + 0.05 * (log10(weight) + 2), clamped to 0.85..0.95, rounded to two decimals; absent/invalid -> 0.90 (d-20261124-09). */
export function retentionForWeight(weight: unknown): number {
    const stored = validWeight(weight);
    if (stored === undefined) return DEFAULT_RETENTION;
    const mapped =
        DEFAULT_RETENTION + RETENTION_SLOPE * (Math.log10(stored) + RETENTION_LOG10_OFFSET);
    const clamped = Math.min(MAX_RETENTION, Math.max(MIN_RETENTION, mapped));
    const scale = 10 ** RETENTION_DECIMALS;
    return Math.round(clamped * scale) / scale;
}

/** Cache of production fuzz-on instances, one per retention target (0.85..0.95). Fuzz-off schedulers are test-only and uncached. */
const schedulers = new Map<number, FSRS>();

export type ScheduleOptions = {
    now?: Date;
    enableFuzz?: boolean;
};

function schedulerFor(retention: number, enableFuzz: boolean): FSRS {
    if (!enableFuzz) {
        return fsrs(generatorParameters({ enable_fuzz: false, request_retention: retention }));
    }
    const cached = schedulers.get(retention);
    if (cached) return cached;
    const created = fsrs(generatorParameters({ enable_fuzz: true, request_retention: retention }));
    schedulers.set(retention, created);
    return created;
}

/**
 * The four possible next schedules of `card`, by grade (the practice scheduler, fuzz on). The time
 * since the last review counts in training days, as `dueFrom` does: the scheduler itself counts
 * full 24 hours, so a one-day card answered minutes earlier than yesterday would not grow stronger.
 */
export function repeatCard(card: Card, weight: unknown, options?: ScheduleOptions) {
    const now = options?.now ?? new Date();
    const scheduler = schedulerFor(retentionForWeight(weight), options?.enableFuzz ?? true);
    if (!card.last_review) return scheduler.repeat(card, now);
    const lastReview = new Date(card.last_review);
    const elapsed = trainingDaysBetween(lastReview, now) * MS_PER_DAY;
    const schedules = scheduler.repeat(
        { ...card, last_review: new Date(now.getTime() - elapsed) },
        now,
    );
    // The scheduler logs the last review as the entry's `due`; the log keeps the real time.
    for (const grade of Grades) schedules[grade].log.due = lastReview;
    return schedules;
}

export function inScopeCards(positions: readonly Position[]): Position[] {
    return positions.filter((position) => !position.outOfScope);
}

/** A card at the node of the tree it is asked at. */
export type LivePracticeCard = {
    frame: { node: TreeNode; position: number[] };
    fen: string;
    answer: string;
    boardState: string;
    /** The only replies a preparation asks here; absent: every reply held here counts. */
    answers?: readonly string[];
};

/**
 * The live representative uses exactly the same selection and tree order as deck construction.
 * With `answers` (a preparation's replies at the position) it is the first place that holds one of
 * them, and the first such reply in the order of the tree is the answer; a tree that holds none
 * asks its usual card.
 */
export function resolvePracticeCard(
    tree: TreeNode,
    positionKey: string,
    color: "white" | "black",
    start: number[],
    answers?: readonly string[],
): LivePracticeCard | undefined {
    // No position matches an empty key; callers without a session pass one on every render.
    if (!positionKey) return undefined;
    if (answers) {
        for (const { node, position } of trainedNodes(tree, color)) {
            if (
                !isInPracticeScope(position, start) ||
                !isUserToMove(node.halfMoves, color) ||
                getBoardState(node.fen) !== positionKey
            ) {
                continue;
            }
            const answer = node.children.find(
                (child) => isPracticeReply(child) && answers.includes(child.san!),
            )?.san;
            if (!answer) continue;
            const frame = { node, position };
            return { frame, fen: node.fen, answer, boardState: positionKey, answers };
        }
    }
    for (const card of firstPracticeCards(tree, color, start)) {
        if (card.boardState === positionKey) return card;
    }
    return undefined;
}

/**
 * Every card of the tree once, at the node that owns it: the first occurrence of its position in
 * tree order, the node deck construction and the session use. The one definition of where a card
 * belongs (counts per part and training a part read it too).
 */
export function* firstPracticeCards(tree: TreeNode, color: "white" | "black", start: number[]) {
    for (const { node, position, boardState, answer } of practiceCardNodes(tree, color, start)) {
        yield { frame: { node, position }, fen: node.fen, answer, boardState };
    }
}

export function buildFromTree(tree: TreeNode, color: "white" | "black", start: number[]) {
    const cards: Position[] = [];
    for (const { fen, answer } of firstPracticeCards(tree, color, start)) {
        cards.push({ fen, answer, card: createEmptyCard() });
    }
    return cards;
}

/** One tree a file deck takes cards from: a game of the file or an open tab, under its colour and Start. */
export type PracticeSource = {
    root: TreeNode;
    color: "white" | "black";
    start: readonly number[];
    /** A document game's parsed tree: never changed, so its cards are computed once and kept. */
    stable?: boolean;
    /** Board states this source gives no card for (a tree tab's moves already on disk). */
    exclude?: ReadonlySet<string>;
};

const stableSourceCards = new WeakMap<TreeNode, Map<string, { fen: string; answer: string }[]>>();

function cardsOfSource({ root, color, start, stable }: PracticeSource) {
    if (!stable) return [...firstPracticeCards(root, color, [...start])];
    const key = JSON.stringify([color, start]);
    let byScope = stableSourceCards.get(root);
    if (!byScope) {
        byScope = new Map();
        stableSourceCards.set(root, byScope);
    }
    let cards = byScope.get(key);
    if (!cards) {
        cards = [];
        for (const { fen, answer } of firstPracticeCards(root, color, [...start])) {
            cards.push({ fen, answer });
        }
        byScope.set(key, cards);
    }
    return cards;
}

/**
 * The cards of every source, one per board state, in source order: the first source holding a
 * position as a card gives its answer (A7).
 */
export function buildFromSources(sources: readonly PracticeSource[]): Position[] {
    const cards: Position[] = [];
    const seen = new Set<string>();
    for (const source of sources) {
        for (const { fen, answer } of cardsOfSource(source)) {
            const boardState = getBoardState(fen);
            if (seen.has(boardState) || source.exclude?.has(boardState)) continue;
            seen.add(boardState);
            cards.push({ fen, answer, card: createEmptyCard() });
        }
    }
    return cards;
}

const stableBoardStates = new WeakMap<TreeNode, ReadonlySet<string>>();

/**
 * Every board state of the tree that has a continuation, whatever its marks: the positions it can
 * still practise under some colour, Start or mark. The root is never a card. A card whose reply or
 * line is marked as a mistake or paused for now is still one of them, so it keeps its schedule. `stable` as in
 * `PracticeSource`.
 */
function anyScopeBoardStates(tree: TreeNode, stable = false): ReadonlySet<string> {
    const known = stable ? stableBoardStates.get(tree) : undefined;
    if (known) return known;
    const boardStates = new Set<string>();
    for (const { node } of treeIterator(tree)) {
        if (node !== tree && node.children.length > 0) boardStates.add(getBoardState(node.fen));
    }
    if (stable) stableBoardStates.set(tree, boardStates);
    return boardStates;
}

type Stats = {
    unseen: number;
    due: number;
    learned: number;
    nextDue: Date | null;
    total: number;
};

export type CardStatus = "unseen" | "due" | "practiced";

export function getCardStatus(card: Card, now: Date = new Date()): CardStatus {
    if (card.reps === 0) return "unseen";
    return dueFrom(card) <= now ? "due" : "practiced";
}

export function getStats(positions: Position[], now: Date = new Date()) {
    const scoped = inScopeCards(positions);
    const stats: Stats = {
        unseen: 0,
        due: 0,
        learned: 0,
        nextDue: null,
        total: scoped.length,
    };
    for (const card of scoped) {
        const status = getCardStatus(card.card, now);
        if (status === "unseen" || status === "due") stats[status]++;
        if (card.card.reps > 0) stats.learned++;
        if (status === "practiced") {
            const dueDate = dueFrom(card.card);
            if (!stats.nextDue || dueDate < stats.nextDue) {
                stats.nextDue = dueDate;
            }
        }
    }
    return stats;
}

/**
 * How many of the counted cards training asks now: the ones up for review and the ones never
 * trained, without the latter for a player who only reviews (`introducesNewCards`).
 */
export function cardsToTrain(
    { due, unseen }: Pick<Stats, "due" | "unseen">,
    introduceNew: boolean,
): number {
    return due + (introduceNew ? unseen : 0);
}

/** Whether training introduces new cards: "New moves per session" at 0 asks for reviews only. */
export function introducesNewCards(newPerSession: number): boolean {
    return newPerSession > 0;
}

/**
 * How a move played at a card's position counts. At the card's own node: the card's answer; any
 * other reply of the player held there (`"own"`), which counts like the answer; or a reply marked
 * as a mistake (`?`, `??`, `?!`), which counts as wrong. Elsewhere at the same position in the
 * practice scope (another branch, d-20261201-16, or one of `others`, the file's games outside this
 * tree, each under its own colour and Start: the card is the whole file's): a reply held there that
 * is not a mistake is an `"alternative"` the session cannot continue from; one held only as a
 * mistake is a `"mistake"`. Anything else is wrong, also a reply that only stands below an own move
 * marked as a mistake (`repertoireNodes`). A reply whose training is paused is `"paused"`: it asks
 * for the other move and is not wrong; elsewhere a trained line that holds the reply comes first.
 * Where a preparation asks only the card's `answers`, any
 * other one held at the card's node is an `"alternative"` too.
 */
export type PracticeAnswer = "answer" | "own" | "mistake" | "alternative" | "paused" | "wrong";

export function classifyPracticeAnswer(
    card: Pick<Position, "fen" | "answer"> & { node: TreeNode } & Pick<LivePracticeCard, "answers">,
    san: string,
    root: TreeNode,
    start: number[],
    others: readonly PracticeSource[] = [],
): PracticeAnswer {
    if (san === card.answer) return "answer";
    const played = card.node.children.find((child) => child.san === san);
    if (played) {
        if (hasMistakeNag(played.nags)) return "mistake";
        if (played.trainingPaused) return "paused";
        return !card.answers || card.answers.includes(san) ? "own" : "alternative";
    }
    const boardState = getBoardState(card.fen);
    // A card stands where its own side is to move.
    const color = isUserToMove(card.node.halfMoves, "white") ? "white" : "black";
    let mistake = false;
    let paused = false;
    for (const source of [{ root, color, start }, ...others]) {
        if (source.color !== color) continue;
        const startPath = [...source.start];
        for (const frame of repertoireNodes(source.root, color)) {
            if (
                !isInPracticeScope(frame.position, startPath) ||
                getBoardState(frame.node.fen) !== boardState
            )
                continue;
            const held = frame.node.children.find((child) => child.san === san);
            if (!held) continue;
            if (hasMistakeNag(held.nags)) mistake = true;
            else if (held.trainingPaused || isPausedLine(source.root, frame.position))
                paused = true;
            else return "alternative";
        }
    }
    if (paused) return "paused";
    return mistake ? "mistake" : "wrong";
}

export function updateCardPerformance(
    positions: Position[],
    i: number,
    card: Card,
    grade: 1 | 2 | 3 | 4,
    options?: ScheduleOptions,
): {
    positions: Position[];
    entry: ReviewLog & { fen: string };
    entryId: string;
} | null {
    const position = positions[i];
    if (!position) return null;
    const schedulingCards = repeatCard(card, position.weight, options);
    const { card: newCard, log } = schedulingCards[grade];
    return {
        positions: positions.map((candidate, index) =>
            index === i ? { ...candidate, card: newCard } : candidate,
        ),
        entry: { ...log, fen: position.fen },
        entryId: crypto.randomUUID(),
    };
}

/**
 * Brings the `held` cards of a deck up to date with its sources: their cards, in source order, keep the existing
 * schedules by board state; a card in no source's card set but in some source's tree (any scope)
 * stays `outOfScope`; one in no tree is removed. A card `retained` holds and no source asks is
 * kept unchanged. `remembered` holds cards earlier syncs removed: one whose position is in a tree
 * again (an undone deletion) comes back with its schedule and counts as added. `dropped` lists the
 * cards whose position left the deck.
 */
export function syncDeck(
    held: readonly Position[],
    sources: readonly PracticeSource[],
    retained: ReadonlySet<string> = new Set(),
    remembered: readonly Position[] = [],
): {
    positions: Position[];
    added: number;
    removed: number;
    updated: number;
    reordered: boolean;
    dropped: Position[];
} {
    const freshPositions = buildFromSources(sources);
    const inTree = new Set<string>();
    for (const source of sources) {
        for (const boardState of anyScopeBoardStates(source.root, source.stable)) {
            inTree.add(boardState);
        }
    }

    const existingByFen = new Map<string, Position>();
    for (const pos of held) {
        existingByFen.set(getBoardState(pos.fen), pos);
    }
    const returned: Position[] = [];
    for (const pos of remembered) {
        const boardState = getBoardState(pos.fen);
        if (existingByFen.has(boardState) || !inTree.has(boardState)) continue;
        existingByFen.set(boardState, pos);
        returned.push(pos);
    }
    const existing = [...held, ...returned];

    let created = 0;
    // A retained card whose answer moved (a promoted variation) or whose full FEN changed (the same
    // board state reached at another move number) is a change to persist even though no position
    // was added or removed. The rebuilt FEN is carried forward so the persisted card stays equal
    // to the tree's current FEN; lookups go through `getBoardState` (f-20260922-02). Restoring a
    // card into the current (orientation, Start) scope drops `outOfScope` the same way (f-20261115-21).
    let updated = 0;
    const merged: Position[] = [];
    const mergedBoardStates = new Set<string>();
    for (const pos of freshPositions) {
        const boardState = getBoardState(pos.fen);
        const prev = existingByFen.get(boardState);
        if (prev) {
            const { outOfScope, ...rest } = prev;
            if (outOfScope || prev.answer !== pos.answer || prev.fen !== pos.fen) updated++;
            merged.push({ ...rest, fen: pos.fen, answer: pos.answer });
        } else {
            merged.push(pos);
            created++;
        }
        mergedBoardStates.add(boardState);
    }

    // A retained card (its source could not be read) stays exactly as it is: it is neither
    // flagged out of scope nor removed on the evidence of the sources that could be read.
    const retainedBoardStates = retained;

    // Cards still in the tree for another orientation or Start stay in the deck, flagged, with
    // their schedule. Deduplicate by board state (first remaining card wins).
    for (const pos of existing) {
        const boardState = getBoardState(pos.fen);
        if (
            mergedBoardStates.has(boardState) ||
            !inTree.has(boardState) ||
            retainedBoardStates.has(boardState)
        )
            continue;
        merged.push({ ...pos, outOfScope: true });
        mergedBoardStates.add(boardState);
        if (!pos.outOfScope) updated++;
    }

    // Each merged board state keeps one existing card, discarding equivalent duplicates.
    // `removed` counts only cards absent from the tree for every scope (and not retained).
    let removed = existing.length - (merged.length - created);
    if (removed > 0) {
        for (const pos of existing) {
            const boardState = getBoardState(pos.fen);
            if (!mergedBoardStates.has(boardState) && retainedBoardStates.has(boardState)) {
                merged.push(pos);
                mergedBoardStates.add(boardState);
                removed--;
            }
        }
    }

    // Out-of-scope and retained cards follow the tree-ordered in-scope cards in existing order.
    // Reordering the same cards is also a change to persist (full-repertoire order, due-date ties).
    const added = created + returned.length;
    const reordered =
        added === 0 &&
        removed === 0 &&
        merged.some((pos, index) => getBoardState(pos.fen) !== getBoardState(existing[index].fen));
    const dropped = existing.filter((pos) => !mergedBoardStates.has(getBoardState(pos.fen)));
    return { positions: merged, added, removed, updated, reordered, dropped };
}

export function getNextReviewTimes(
    card: Card,
    weight?: unknown,
    options?: ScheduleOptions,
): Record<Grade, Date> {
    const schedulingCards = repeatCard(card, weight, options);
    return {
        1: schedulingCards[1].card.due,
        2: schedulingCards[2].card.due,
        3: schedulingCards[3].card.due,
        4: schedulingCards[4].card.due,
    };
}
