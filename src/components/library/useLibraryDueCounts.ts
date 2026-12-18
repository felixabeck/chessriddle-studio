import type { TFunction } from "i18next";
import { useAtomValue, useStore } from "jotai";
import { useEffect, useRef, useState } from "react";
import { deckAtomFamily, fileWorkspaceAtom } from "@/state/atoms";
import { fileDeckKey, type PracticeDeckValue } from "@/state/practiceStorage";
import { capabilityKey } from "@/utils/pathCapabilities";
import type { FileMetadata } from "@/components/files/file";
import { getStats } from "@/components/files/opening";
import { useDueFigures } from "@/components/panels/practice/useDueFigures";
import type { LibraryRow } from "./libraryData";

// Per mounted hook instance, at most four file-deck subscriptions hydrate at once across the
// listed repertoires; each hydration runs the file's deck step (A8), so a never-opened
// repertoire counts its file deck too. Hydration finishes when a deck leaves "loading"; those
// subscriptions stay live, so each file's count appears when its own step and load ended. A
// failed file shows its problem state and the others continue. The effect's identity includes
// the file workspace: a workspace change aborts the run and nothing it started is published.
export const LIBRARY_DECK_CONCURRENCY = 4;
type FileRow = Extract<LibraryRow, { kind: "file" }>;
type FileDecks = Map<string, PracticeDeckValue>;
const EMPTY_FILE_DECKS: FileDecks = new Map();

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

export function projectLibraryDueCounts(
    repertoires: readonly FileRow[],
    decks: ReadonlyMap<string, PracticeDeckValue>,
    pending: boolean,
) {
    const rows = repertoires.map((file) => {
        const deck = decks.get(file.key);
        const failed = deck !== undefined && deckFailed(deck);
        const stats = deck && !failed && deckCountable(deck) ? getStats(deck.positions) : null;
        return { file, count: stats ? stats.due : null, nextDue: stats?.nextDue ?? null, failed };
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
    const repertoires = libraryRepertoires(libraryRows);
    const identity = JSON.stringify([
        workspace ? capabilityKey(workspace) : "",
        repertoires.map((row) => row.key).sort(),
    ]);
    const inputs = useRef(repertoires);
    inputs.current = repertoires;
    const [state, setState] = useState<{ identity: string; decks: FileDecks; pending: boolean }>();
    useEffect(() => {
        const controller = new AbortController();
        const queue = [...new Set(inputs.current.map((row) => row.key))];
        const decks: FileDecks = new Map();
        const cleanups: (() => void)[] = [];
        let hydrating = 0;
        const publish = () => {
            if (controller.signal.aborted) return;
            setState({
                identity,
                decks: new Map(decks),
                pending: queue.length > 0 || hydrating > 0,
            });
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
        publish();
        return () => {
            controller.abort();
            queue.length = 0;
            cleanups.forEach((cleanup) => cleanup());
        };
    }, [store, identity]);
    const decks = state?.identity === identity ? state.decks : EMPTY_FILE_DECKS;
    const pending = state?.identity === identity ? state.pending : true;
    // Which cards are due, counted again once the next one falls due.
    const result = useDueFigures(
        () => projectLibraryDueCounts(repertoires, decks, pending),
        (counts) => counts.nextDue,
        identity,
    );
    return { ...result, decks, discoveryPending: pending };
}
