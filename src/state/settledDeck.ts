import type { createStore } from "jotai";
import { deckAtomFamily } from "@/state/atoms";
import { fileDeckKey, type PracticeDeckValue } from "@/state/practiceStorage";
import { subscribeUntil } from "@/state/subscribeUntil";

/**
 * The file's deck once it was read, whatever came of it. Goes through `deckAtomFamily`, the
 * practice storage's own read path, which runs the file's deck step; never writes to the deck and
 * unsubscribes on settle or abort.
 */
export function settledDeck(
    store: ReturnType<typeof createStore>,
    file: string,
    signal: AbortSignal,
): Promise<PracticeDeckValue> {
    const deck = deckAtomFamily(fileDeckKey(file));
    return subscribeUntil(
        signal,
        (check) => store.sub(deck, check),
        () => {
            const value = store.get(deck);
            return value.status === "loading" ? undefined : value;
        },
    );
}
