import type { TFunction } from "i18next";
import { useAtomValue, useStore } from "jotai";
import { useEffect, useMemo, useRef, useState } from "react";
import { useFileWritesRevision } from "@/platform/fileWrites";
import { deckAtomFamily, fileWorkspaceAtom, practiceNewPerSessionAtom } from "@/state/atoms";
import { fileDeckKey, type PracticeDeckValue } from "@/state/practiceStorage";
import { currentRepertoireDocument, type RepertoireDocument } from "@/state/repertoireDocument";
import { capabilityKey } from "@/utils/pathCapabilities";
import { filePauseState, type FilePauseState } from "@/utils/trainingPause";
import type { FileMetadata } from "@/components/files/file";
import { cardsToTrain, getStats, introducesNewCards } from "@/components/files/opening";
import { trainablePositions } from "@/components/panels/practice/fileDeckSources";
import { useDueFigures } from "@/components/panels/practice/useDueFigures";
import { libraryFileMetadata, type LibraryRow } from "./libraryData";

// Per mounted hook instance, at most four file-deck subscriptions hydrate at once across the
// listed repertoires; each hydration runs the file's deck step (A8), so a never-opened
// repertoire counts its file deck too. Hydration finishes when a deck leaves "loading"; those
// subscriptions stay live, so each file's count appears when its own step and load ended. A
// failed file shows its problem state and the others continue. The effect's identity includes
// the file workspace: a workspace change aborts the run and nothing it started is published.
export const LIBRARY_DECK_CONCURRENCY = 4;
// Each repertoire's document is read too, at most two at once, for the cards its unpaused chapters
// ask (`trainablePositions`); a document that cannot be read leaves its deck counted whole.
const LIBRARY_DOCUMENT_CONCURRENCY = 2;
type FileRow = Extract<LibraryRow, { kind: "file" }>;
type FileDecks = Map<string, PracticeDeckValue>;
/** Each file's document as read, `null` when it could not be read. */
type FileDocuments = Map<string, RepertoireDocument | null>;
const EMPTY_FILE_DECKS: FileDecks = new Map();
const EMPTY_FILE_DOCUMENTS: FileDocuments = new Map();

function deckFailed(deck: PracticeDeckValue): boolean {
    return deck.status === "read-failed" || deck.status === "write-blocked" || !!deck.error;
}

export function deckCountable(deck: PracticeDeckValue): boolean {
    return deck.status === "ready" || deck.status === "write-pending";
}

export function libraryRepertoires(rows: readonly LibraryRow[]): FileRow[] {
    return rows.filter(
        (row): row is FileRow =>
            row.kind === "file" &&
            ("metadata" in row.file ? row.file.metadata.type : row.file.type) === "repertoire",
    );
}

/**
 * The deck as automatic training sees it: the cards the file's unpaused chapters ask now, with the
 * deck's schedules (`trainablePositions`). The same deck while its document is unread.
 */
function trainableDeck(
    deck: PracticeDeckValue,
    document: RepertoireDocument | null | undefined,
): PracticeDeckValue {
    if (!document || !deckCountable(deck)) return deck;
    const positions = trainablePositions(document, deck.positions);
    return positions === deck.positions ? deck : { ...deck, positions };
}

/**
 * How many positions each repertoire has to train (`cardsToTrain`), from decks as automatic training
 * sees them (`trainableDeck`), and how many of them are reviews (`reviews`). With `pauses` a file
 * whose pause state is not known yet has no count; without, every deck counts.
 */
export function projectLibraryDueCounts(
    repertoires: readonly FileRow[],
    decks: ReadonlyMap<string, PracticeDeckValue>,
    pending: boolean,
    introduceNew: boolean,
    pauses?: ReadonlyMap<string, FilePauseState>,
) {
    const rows = repertoires.map((file) => {
        const deck = decks.get(file.key);
        const failed = deck !== undefined && deckFailed(deck);
        const pauseState: FilePauseState | undefined = pauses?.get(file.key);
        const documentSettled = !pauses || pauseState !== undefined;
        const stats =
            deck && documentSettled && !failed && deckCountable(deck)
                ? getStats(deck.positions)
                : null;
        return {
            file,
            count: stats ? cardsToTrain(stats, introduceNew) : null,
            reviews: stats?.due ?? 0,
            nextDue: stats?.nextDue ?? null,
            failed,
            pauseState: pauseState ?? ("unknown" as const),
        };
    });
    return {
        rows,
        dueRows: rows.filter((row) => row.failed || (row.count ?? 0) > 0),
        total: rows.reduce((sum, row) => sum + (row.count ?? 0), 0),
        incomplete: pending || rows.some((row) => row.count === null),
        nextDue: rows.reduce<Date | null>(
            (earliest, row) =>
                row.nextDue && (!earliest || row.nextDue < earliest) ? row.nextDue : earliest,
            null,
        ),
    };
}

/**
 * The chapter a repertoire's due practice opens in (C6, `dueTrainingTarget`), or `undefined` for
 * its tree tab: also when its deck is not counted (yet) or its document cannot be read whole, so
 * the tree tab's gate says why.
 */
export async function duePracticeChapterOf(
    file: FileMetadata,
    deck: PracticeDeckValue | undefined,
): Promise<number | undefined> {
    if (!deck || !deckCountable(deck)) return undefined;
    const { dueTrainingTargetOf } = await import("@/utils/openTreeTab");
    const target = await dueTrainingTargetOf(file, deck.positions).catch(() => "tree" as const);
    return target === "tree" ? undefined : target;
}

/** The repertoires a due summary names: those read, and not wholly paused. */
export function dueRepertoireCount(
    rows: readonly { count: number | null; pauseState?: string }[],
): number {
    return rows.filter((row) => row.count !== null && row.pauseState !== "all").length;
}

/** The due summary line; each count picks its own plural form. */
export function dueTotalLabel(t: TFunction, positions: number, repertoires: number): string {
    return t("Home.DuePractice.Total", {
        positions: t("Home.DuePractice.Positions", { count: positions }),
        repertoires: t("Home.DuePractice.Repertoires", { count: repertoires }),
    });
}

/** Each effect owns its queue, subscriptions and deliveries, including StrictMode replay. */
export function useLibraryDueCounts(libraryRows: readonly LibraryRow[]) {
    const store = useStore();
    const workspace = useAtomValue(fileWorkspaceAtom);
    const introduceNew = introducesNewCards(useAtomValue(practiceNewPerSessionAtom));
    const repertoires = libraryRepertoires(libraryRows);
    const writeRevision = useFileWritesRevision(repertoires.map((row) => row.file.handle));
    const identity = JSON.stringify([
        workspace ? capabilityKey(workspace) : "",
        repertoires.map((row) => row.key).sort(),
        writeRevision,
    ]);
    const inputs = useRef(repertoires);
    inputs.current = repertoires;
    const [state, setState] = useState<{
        identity: string;
        decks: FileDecks;
        documents: FileDocuments;
        pending: boolean;
    }>();
    useEffect(() => {
        const controller = new AbortController();
        const queue = [...new Set(inputs.current.map((row) => row.key))];
        const documentQueue = [...new Map(inputs.current.map((row) => [row.key, row])).values()];
        const decks: FileDecks = new Map();
        const documents: FileDocuments = new Map();
        const cleanups: (() => void)[] = [];
        let hydrating = 0;
        let reading = 0;
        const publish = () => {
            if (controller.signal.aborted) return;
            setState({
                identity,
                decks: new Map(decks),
                documents: new Map(documents),
                pending:
                    queue.length > 0 || hydrating > 0 || documentQueue.length > 0 || reading > 0,
            });
        };
        const readDocuments = () => {
            while (
                !controller.signal.aborted &&
                reading < LIBRARY_DOCUMENT_CONCURRENCY &&
                documentQueue.length
            ) {
                const row = documentQueue.shift()!;
                reading++;
                void currentRepertoireDocument(libraryFileMetadata(row.file).handle)
                    .catch(() => null)
                    .then((document) => {
                        if (controller.signal.aborted) return;
                        reading--;
                        documents.set(row.key, document);
                        publish();
                        readDocuments();
                    });
            }
        };
        const pump = () => {
            while (
                !controller.signal.aborted &&
                hydrating < LIBRARY_DECK_CONCURRENCY &&
                queue.length
            ) {
                const file = queue.shift()!;
                const deck = deckAtomFamily(fileDeckKey(file));
                let hydratingThis = true;
                hydrating++;
                const read = () => {
                    if (controller.signal.aborted) return;
                    const value = store.get(deck);
                    decks.set(file, value);
                    if (hydratingThis && value.status !== "loading") {
                        hydratingThis = false;
                        hydrating--;
                        queueMicrotask(pump);
                    }
                    publish();
                };
                cleanups.push(store.sub(deck, read));
                read();
            }
        };
        pump();
        readDocuments();
        publish();
        return () => {
            controller.abort();
            queue.length = 0;
            cleanups.forEach((cleanup) => cleanup());
        };
    }, [store, identity]);
    const current = state?.identity === identity ? state : undefined;
    const rawDecks = current?.decks ?? EMPTY_FILE_DECKS;
    const documents = current?.documents ?? EMPTY_FILE_DOCUMENTS;
    const pending = current?.pending ?? true;
    const { decks, pauses } = useMemo(() => {
        const trainable: FileDecks = new Map();
        for (const [key, deck] of rawDecks)
            trainable.set(key, trainableDeck(deck, documents.get(key)));
        const states = new Map<string, FilePauseState>();
        for (const [key, document] of documents) states.set(key, filePauseState(document));
        return { decks: trainable, pauses: states };
    }, [rawDecks, documents]);
    // Counted again once the next practised card falls due.
    const result = useDueFigures(
        () => projectLibraryDueCounts(repertoires, decks, pending, introduceNew, pauses),
        (counts) => counts.nextDue,
        identity,
    );
    return { ...result, decks, documents, discoveryPending: pending };
}
