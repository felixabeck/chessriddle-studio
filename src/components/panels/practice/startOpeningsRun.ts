import type { createStore } from "jotai";
import type { FileMetadata } from "@/components/files/file";
import { deckCountable } from "@/components/library/useLibraryDueCounts";
import {
    deckAtomFamily,
    practiceNewPerSessionAtom,
    practiceTrainMinutesAtom,
    referenceDbAtom,
    timedRunLaunchAtom,
    timedRunWeightsAtom,
    type TimedRunChapter,
    type TimedRunWeightFile,
} from "@/state/atoms";
import { fileDeckKey, type PracticeDeckValue } from "@/state/practiceStorage";
import { currentRepertoireDocument } from "@/state/repertoireDocument";
import { subscribeUntil } from "@/state/subscribeUntil";
import { cardTrainingGames, trainablePositions } from "./fileDeckSources";
import {
    collectRunCandidates,
    trainingGameChapters,
    type TimedRunChapterPositions,
} from "./runPlanner";
import { fileNeedsWeights, updateWeighing } from "./weighTimedRun";

type JotaiStore = ReturnType<typeof createStore>;

/**
 * Where a started run is trained: `inNewTab`, in the New Tab the start stands in; `openTab` (from
 * the training day, #21, and the Library), in a board tab opened for it once there is something to
 * train and shown after the run is handed over; `fromBoard`, in the repertoire's own tabs, leaving
 * the board tab it was started in open. A tab that cannot be shown, or whose start was given up,
 * takes the run back and is discarded.
 */
export type TrainOpeningsLaunch =
    | { kind: "inNewTab"; newTabId: string }
    | {
          kind: "openTab";
          openTab: (signal: AbortSignal) => Promise<string | null>;
          show: () => Promise<void>;
          /** Removes the tab `openTab` opened, putting back the tab that was active before. */
          discard: (tabId: string) => void;
      }
    | {
          kind: "fromBoard";
          /** Shows Practice in the board tab: a run ends when its tab shows another panel. */
          prepare: () => void;
      };

/** A repertoire file a run trains, by its workspace key. */
export type OpeningsRunFile = { key: string; metadata: FileMetadata };

/**
 * How a start ended; `nothing`: no card is due or new; `unreadable`: no file could be read;
 * `refused`: the board tab could not be opened.
 */
export type OpeningsRunOutcome = "started" | "nothing" | "unreadable" | "refused" | "cancelled";

/** The file's deck once it was read (whatever came of it). */
function settledDeck(
    store: JotaiStore,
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

/**
 * Starts a timed run over the due and new cards of `files`: all repertoires, a folder's or one.
 * Paused chapters are left out. A file whose deck or document cannot be read in full offers
 * nothing and is counted for `onSkipped`. `onLaunched` runs once the run is handed over, before
 * its tab is shown. A failed read, tab or navigation is thrown.
 */
export async function startOpeningsRun({
    store,
    files,
    launch,
    signal,
    onSkipped,
    onLaunched,
}: {
    store: JotaiStore;
    files: readonly OpeningsRunFile[];
    launch: TrainOpeningsLaunch;
    signal: AbortSignal;
    onSkipped?: (count: number) => void;
    onLaunched?: () => void;
}): Promise<OpeningsRunOutcome> {
    // A10: every file's cards are routed to their training game, read from the file's document.
    const chapters: TimedRunChapter[] = [];
    const sources: TimedRunChapterPositions[] = [];
    const unweighed: TimedRunWeightFile[] = [];
    let skipped = 0;
    try {
        for (const { key: file, metadata } of files) {
            const document = await currentRepertoireDocument(metadata.handle);
            signal.throwIfAborted();
            const deck = await settledDeck(store, file, signal);
            if (!deckCountable(deck) || document.status !== "ready" || !document.complete) {
                skipped += 1;
                continue;
            }
            // Cards only paused chapters train are left out; a wholly paused file offers nothing.
            const positions = trainablePositions(document, deck.positions);
            if (positions.length === 0) continue;
            if (fileNeedsWeights(document, positions)) unweighed.push({ file, document });
            for (const chapter of trainingGameChapters(
                file,
                positions,
                cardTrainingGames(document),
            )) {
                sources.push(chapter);
                chapters.push({ file: chapter.file, game: chapter.game, metadata });
            }
        }
        if (skipped > 0) onSkipped?.(skipped);
        const run = collectRunCandidates(sources, new Date(), store.get(practiceNewPerSessionAtom));
        if (run.candidates.length === 0) {
            return skipped > 0 && skipped === files.length ? "unreadable" : "nothing";
        }

        // Opened only once there is something to train, so no empty tab is left behind.
        let newTabId: string | null = null;
        if (launch.kind === "inNewTab") newTabId = launch.newTabId;
        else if (launch.kind === "openTab") {
            newTabId = await launch.openTab(signal);
            if (signal.aborted) {
                if (newTabId !== null) launch.discard(newTabId);
                return "cancelled";
            }
            if (newTabId === null) return "refused";
        } else launch.prepare();

        const id = crypto.randomUUID();
        // A count can take minutes: the run starts in its order without it and takes it over
        // between segments. The count checks the reference database itself (TimedRunWeights).
        if (store.get(referenceDbAtom) !== null && unweighed.length > 0) {
            store.set(timedRunWeightsAtom, { launchId: id, files: unweighed, weights: null });
        }
        const startedAt = Date.now();
        store.set(timedRunLaunchAtom, {
            id,
            deadline: startedAt + store.get(practiceTrainMinutesAtom) * 60 * 1000,
            startedAt,
            newTabId,
            ...run,
            chapters,
        });
        onLaunched?.();
        if (launch.kind === "openTab" && newTabId !== null) {
            try {
                await launch.show();
            } catch (error) {
                if (store.get(timedRunLaunchAtom)?.id === id) store.set(timedRunLaunchAtom, null);
                updateWeighing(store, id, null);
                launch.discard(newTabId);
                throw error;
            }
        }
        return "started";
    } catch (error) {
        if (signal.aborted) return "cancelled";
        throw error;
    }
}
