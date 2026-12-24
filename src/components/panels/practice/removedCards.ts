import { getCardStatus } from "@/components/files/opening";
import type { PracticeDeckValue } from "@/state/practiceStorage";
import type { Position } from "@/utils/practicePosition";
import { getBoardState } from "@/utils/treeReducer";

export type RemovedPracticeCard = { deck: string; position: Position };

/** Cards kept over all decks of the session. The oldest are dropped beyond it. */
export const REMOVED_CARDS_LIMIT = 10_000;

/**
 * Names a file's deck as it stands now. A reset raises the generation, a repair or a restored
 * version gives a new epoch, so a card removed before one never returns to the deck after it.
 */
export function removedCardsKey(
    file: string,
    { epoch, generation }: Pick<PracticeDeckValue, "epoch" | "generation">,
): string {
    return JSON.stringify([file, epoch, generation]);
}

/** The cards remembered for `deck` (`removedCardsKey`). */
export function removedCardsOf(cards: readonly RemovedPracticeCard[], deck: string): Position[] {
    return cards.filter((card) => card.deck === deck).map(({ position }) => position);
}

/**
 * Remembers the rated ones of the cards a sync removed from `deck`; an unseen card has no schedule
 * to keep. A card's newer removal replaces its older one.
 */
export function withRemovedCards(
    cards: readonly RemovedPracticeCard[],
    deck: string,
    removed: readonly Position[],
): readonly RemovedPracticeCard[] {
    const rated = removed.filter(({ card }) => getCardStatus(card) !== "unseen");
    const replaced = new Set(rated.map(({ fen }) => getBoardState(fen)));
    return [
        ...cards.filter(
            (card) => card.deck !== deck || !replaced.has(getBoardState(card.position.fen)),
        ),
        ...rated.map((position) => ({ deck, position })),
    ].slice(-REMOVED_CARDS_LIMIT);
}
