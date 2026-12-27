import { getCardStatus, inScopeCards } from "@/components/files/opening";
import type { Position } from "@/utils/practicePosition";
import { validWeight } from "@/utils/practicePosition";
import { getBoardState } from "@/utils/treeReducer";
import { compareUnseenByWeight, PRACTICE_REASK_DISTANCE } from "./session";

export const TIMED_RUN_INITIAL_PACE_SECONDS = 15;
export const TIMED_RUN_PACE_SAMPLE_CARDS = 5;
/**
 * New cards one segment holds at most: two waves (`PRACTICE_REASK_DISTANCE`). Weights counted
 * meanwhile and the measured pace take effect between segments.
 */
export const TIMED_RUN_SEGMENT_NEW_CARDS = 2 * (PRACTICE_REASK_DISTANCE + 1);

export type TimedRunCandidateKind = "due" | "unseen";

/**
 * Where a card is trained (C6): `"tree"` in the file's tree tab, else the index of the game whose
 * tab trains it.
 */
export type TrainingTarget = number | "tree";

export type TimedRunCandidate = {
    file: string;
    game: TrainingTarget;
    positionKey: string;
    kind: TimedRunCandidateKind;
    weight?: number;
    dueAt: number;
    treeIndex: number;
    /** A lower tier is trained first. Absent: due cards (0) before new ones (1). */
    tier?: number;
    /** The replies a preparation asks here (`PracticeRunRequest.answers`). */
    answers?: readonly string[];
};

/** The tier a candidate is trained in. */
function candidateTier({ tier, kind }: Pick<TimedRunCandidate, "tier" | "kind">): number {
    return tier ?? (kind === "due" ? 0 : 1);
}

export type TimedRunChapterPositions = {
    file: string;
    game: TrainingTarget;
    positions: readonly Position[];
};

export type TimedRunSegmentPlan = {
    file: string;
    game: TrainingTarget;
    positionKeys: string[];
    /** The replies asked per position, where a candidate names them. */
    answers?: ReadonlyMap<string, readonly string[]>;
};

function chapterKey(file: string, game: TrainingTarget): string {
    return `${file}\u0000${game}`;
}

function candidateKey(candidate: Pick<TimedRunCandidate, "file" | "game" | "positionKey">): string {
    return `${chapterKey(candidate.file, candidate.game)}\u0000${candidate.positionKey}`;
}

function compareDue(left: TimedRunCandidate, right: TimedRunCandidate): number {
    const byWeight = compareUnseenByWeight({ weight: left.weight }, { weight: right.weight });
    if (byWeight !== 0) return byWeight;
    if (validWeight(left.weight) === undefined && validWeight(right.weight) === undefined) {
        const byDue = left.dueAt - right.dueAt;
        if (byDue !== 0) return byDue;
    }
    return left.treeIndex - right.treeIndex;
}

function compareUnseenCandidates(left: TimedRunCandidate, right: TimedRunCandidate): number {
    const byWeight = compareUnseenByWeight({ weight: left.weight }, { weight: right.weight });
    if (byWeight !== 0) return byWeight;
    return left.treeIndex - right.treeIndex;
}

export function sortRunCandidates(due: TimedRunCandidate[], unseen: TimedRunCandidate[]): void {
    due.sort(compareDue);
    unseen.sort(compareUnseenCandidates);
}

/**
 * The tiers a run over a part the player picked goes on with once its due and new cards are done:
 * the practised cards that are not due, then the new ones of a player who only reviews.
 */
const PRACTISED_REST_TIER = 2;
const NEW_REST_TIER = 3;

const inTier = (tier: number) => (candidate: TimedRunCandidate) => ({ ...candidate, tier });

/**
 * What a run trains, in its order: the due cards, then the new ones, the most played first. The
 * run's minutes bound it, not "New moves per session"; without `introduceNew` (reviews only) the
 * new cards are left out. With `everyCard` (a picked part) all its other cards follow.
 */
export function collectRunCandidates(
    chapters: readonly TimedRunChapterPositions[],
    now: Date,
    introduceNew: boolean,
    everyCard = false,
): TimedRunCandidate[] {
    const due: TimedRunCandidate[] = [];
    const unseen: TimedRunCandidate[] = [];
    const practised: TimedRunCandidate[] = [];
    for (const chapter of chapters) {
        const scoped = inScopeCards(chapter.positions);
        scoped.forEach((position, treeIndex) => {
            const candidate: TimedRunCandidate = {
                file: chapter.file,
                game: chapter.game,
                positionKey: getBoardState(position.fen),
                kind: position.card.reps > 0 ? "due" : "unseen",
                weight: validWeight(position.weight),
                dueAt: new Date(position.card.due).getTime(),
                treeIndex,
            };
            if (candidate.kind === "unseen") unseen.push(candidate);
            else if (getCardStatus(position.card, now) === "due") due.push(candidate);
            else practised.push(candidate);
        });
    }
    sortRunCandidates(due, unseen);
    return [
        ...due,
        ...(introduceNew ? unseen : []),
        ...(everyCard ? practised.sort(compareDue).map(inTier(PRACTISED_REST_TIER)) : []),
        ...(everyCard && !introduceNew ? unseen.map(inTier(NEW_REST_TIER)) : []),
    ];
}

/**
 * Orders what is left of a run again, each tier in itself, by weights counted after it started.
 * Only for a run of `collectRunCandidates`, whose tiers hold one kind of card each; a preparation
 * brings its own weights and is never counted.
 */
export function reweighRunCandidates(
    candidates: readonly TimedRunCandidate[],
    weights: ReadonlyMap<string, ReadonlyMap<string, number>>,
): TimedRunCandidate[] {
    const weighed = candidates.map((candidate) => ({
        ...candidate,
        weight:
            validWeight(weights.get(candidate.file)?.get(candidate.positionKey)) ??
            candidate.weight,
    }));
    return weighed.sort(
        (left, right) =>
            candidateTier(left) - candidateTier(right) ||
            (left.kind === "due" ? compareDue : compareUnseenCandidates)(left, right),
    );
}

/**
 * A file deck's cards split by training target (A10, `cardTrainingGames`): the tree tab's first,
 * then the games' in file order, each target's cards in deck order. The run's candidates are one
 * per (file, board state) and its segments one per (file, training target). A card no game on
 * disk asks is not offered.
 */
export function trainingGameChapters(
    file: string,
    positions: readonly Position[],
    trainingGames: ReadonlyMap<string, TrainingTarget>,
): TimedRunChapterPositions[] {
    const byGame = new Map<TrainingTarget, Position[]>();
    for (const position of positions) {
        const game = trainingGames.get(getBoardState(position.fen));
        if (game === undefined) continue;
        const cards = byGame.get(game);
        if (cards) cards.push(position);
        else byGame.set(game, [position]);
    }
    return [...byGame]
        .sort(([left], [right]) => (left === "tree" ? -1 : right === "tree" ? 1 : left - right))
        .map(([game, cards]) => ({ file, game, positions: cards }));
}

export function timedRunPaceSeconds(presentedCount: number, elapsedMs: number): number {
    if (presentedCount < TIMED_RUN_PACE_SAMPLE_CARDS) return TIMED_RUN_INITIAL_PACE_SECONDS;
    if (elapsedMs <= 0) return TIMED_RUN_INITIAL_PACE_SECONDS;
    return elapsedMs / 1000 / presentedCount;
}

export function planNextSegment(
    candidates: readonly TimedRunCandidate[],
    remainingSeconds: number,
    presentedCount: number,
    elapsedMs: number,
): TimedRunSegmentPlan | null {
    if (candidates.length === 0 || remainingSeconds <= 0) return null;
    const pace = timedRunPaceSeconds(presentedCount, elapsedMs);
    const k = Math.max(1, Math.floor(remainingSeconds / pace));
    const firstTier = Math.min(...candidates.map(candidateTier));
    const considered = candidates
        .filter((candidate) => candidateTier(candidate) === firstTier)
        .slice(0, k);
    if (considered.length === 0) return null;
    const top = considered[0];
    const ofChapter = considered.filter(
        (candidate) => candidate.file === top.file && candidate.game === top.game,
    );
    // Cut before the first new card too many, not around it: in a preparation's tier the cards
    // that follow it are less likely to come up, whatever their kind.
    const cut = ofChapter.filter(({ kind }) => kind === "unseen")[TIMED_RUN_SEGMENT_NEW_CARDS];
    const chapterCards = cut ? ofChapter.slice(0, ofChapter.indexOf(cut)) : ofChapter;
    chapterCards.sort((left, right) => left.treeIndex - right.treeIndex);
    const answers = new Map(
        chapterCards.flatMap((card) =>
            card.answers ? [[card.positionKey, card.answers] as const] : [],
        ),
    );
    return {
        file: top.file,
        game: top.game,
        positionKeys: chapterCards.map((candidate) => candidate.positionKey),
        ...(answers.size > 0 ? { answers } : {}),
    };
}

export function removeSegmentCandidates(
    candidates: readonly TimedRunCandidate[],
    segment: TimedRunSegmentPlan,
): TimedRunCandidate[] {
    const handed = new Set(
        segment.positionKeys.map((positionKey) => candidateKey({ ...segment, positionKey })),
    );
    return candidates.filter((candidate) => !handed.has(candidateKey(candidate)));
}

export function removeChapterCandidates(
    candidates: readonly TimedRunCandidate[],
    file: string,
    game: TrainingTarget,
): TimedRunCandidate[] {
    return candidates.filter((candidate) => candidate.file !== file || candidate.game !== game);
}
