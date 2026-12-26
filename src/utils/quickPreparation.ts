import type { createStore } from "jotai";
import type { FileWorkspaceHandle } from "@/bindings";
import type { ReferenceCountsSource } from "@/components/panels/practice/useReferenceResolution";
import {
    opponentLinksAtom,
    opponentPreparationAtom,
    preparationDatabasesKey,
    type PreparationReference,
    trainingPauseRevisionAtom,
} from "@/state/atoms";
import type { PreparationOwner, PreparationSettings } from "@/state/savedPreparations";
import { readDatabaseContentRevision } from "@/state/linkedCollections";
import type { IndexedRepertoireFile } from "@/state/repertoireIndex";
import {
    type EmptyRepertoireReason,
    opponentShortName,
    preparationSelection,
    runOpponentPreparation,
    storedPreparation,
    withPreparationModel,
} from "@/utils/opponentPreparation";
import { databaseHandleKey } from "@/utils/db";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { resolveOpponent } from "@/utils/opponentSource";
import { type PreparationColor, preparationViewForSource } from "@/utils/preparationNotation";
import { countPreparationReference } from "@/utils/preparationReference";
import { preparationTargets } from "@/utils/preparationRun";
import { type PreparationStart, startPreparationRun } from "@/utils/startPreparationRun";

/**
 * How long a quick start waits for the general frequencies. Stored ones answer at once; counting a
 * repertoire anew in a database of 12 million games took 27 s.
 */
export const REFERENCE_WAIT_MS = 1_000;

export type QuickPreparationResult =
    | Exclude<PreparationStart, { kind: "started" }>
    | (Extract<PreparationStart, { kind: "started" }> & {
          /** The repertoire was read only in part, so lines may be missing. */
          partial: boolean;
          onlineFailed: boolean;
      })
    | { kind: "database-missing" }
    | { kind: "player-missing" }
    | { kind: "empty-repertoire"; reason: EmptyRepertoireReason }
    | { kind: "repertoire-failed" }
    /** The database or the opponent's games could not be read. */
    | { kind: "failed"; error: unknown };

/** The count of the last start, which may outlive it. At most one runs; the next start replaces it. */
let lateCount: AbortController | null = null;

/**
 * The general frequencies, if they come within the wait. A count that takes longer holds nothing
 * back, but goes on once the training has started: only a finished count is stored, so stopping it
 * would make every later start wait in vain. `onLate` gets its answer; `stop` ends it.
 */
async function referenceWithin(
    files: readonly IndexedRepertoireFile[],
    opponentColor: PreparationColor,
    reference: ReferenceCountsSource | null,
    signal: AbortSignal,
    onLate: (reference: PreparationReference) => void,
): Promise<{ reference: PreparationReference; stop: () => void }> {
    signal.throwIfAborted();
    lateCount?.abort();
    const counting = new AbortController();
    lateCount = counting;
    const stop = () => counting.abort();
    if (!reference) return { reference: { status: "none" }, stop };
    signal.addEventListener("abort", stop, { once: true });
    const count = countPreparationReference(files, opponentColor, reference, counting.signal);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const found = await Promise.race([
            // It rejects only when it was stopped: with this start, or by a newer one.
            count.catch(() => null),
            new Promise<null>((resolve) => {
                timer = setTimeout(() => resolve(null), REFERENCE_WAIT_MS);
            }),
        ]);
        signal.throwIfAborted();
        if (found) return { reference: found, stop };
        count.then(
            (late) => {
                if (!counting.signal.aborted) onLate(late);
            },
            () => undefined,
        );
        return { reference: { status: "pending", key: reference.key }, stop };
    } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", stop);
    }
}

/**
 * A preparation from a name to a started training: finds the opponent, searches his games, keeps
 * the preparation for his card, and trains it in the New Tab `newTabId`. Every failure is a
 * result; only a failed start of the run itself is thrown.
 */
export async function quickPreparation({
    store,
    workspace,
    owner,
    settings,
    reference,
    newTabId,
    signal,
    onSearching,
}: {
    store: ReturnType<typeof createStore>;
    workspace: FileWorkspaceHandle;
    owner: PreparationOwner;
    settings: PreparationSettings;
    reference: ReferenceCountsSource | null;
    newTabId: string;
    signal: AbortSignal;
    /** Called when the opponent's games are searched, with the progress id. */
    onSearching: (progressId: string) => void;
}): Promise<QuickPreparationResult> {
    try {
        const opponent = await resolveOpponent({
            databaseFile: owner.database,
            playerName: owner.playerName,
            links: store.get(opponentLinksAtom),
            signal,
        });
        if (opponent.kind !== "found") return opponent;
        const { database, player, online, onlineFailed } = opponent;
        // Read before the repertoire is: a pause during the search makes this result stale.
        const pauseRevision = store.get(trainingPauseRevisionAtom);
        // Read before the search too: games added during it make this result stale.
        const databases = preparationDatabasesKey(
            ...(await Promise.all([
                readDatabaseContentRevision(database.file, signal),
                online ? readDatabaseContentRevision(online.file, signal) : undefined,
            ])),
        );
        const result = await runOpponentPreparation({
            workspace,
            otb: { file: database.file, playerId: player.id },
            online,
            opponentColor: owner.opponentColor,
            period: settings.period,
            minGames: settings.minGames,
            choices: settings.choices,
            signal,
            onSearching,
        });
        if (result === null) return { kind: "cancelled" };
        if (result.kind === "search-failed") return { kind: "failed", error: result.error };
        if (result.kind !== "ready") return result;

        const found = storedPreparation({
            result,
            identity: {
                workspaceKey: fileWorkspaceKey(workspace),
                cardDatabaseKey: databaseHandleKey(database.file),
                playerId: player.id,
                onlineSource: online && {
                    fileKey: databaseHandleKey(online.file),
                    playerId: online.playerId,
                },
                opponentColor: owner.opponentColor,
                period: settings.period,
                pauseRevision,
            },
            databases,
            opponentName: opponentShortName(owner.playerName),
            settings,
        });
        const counted = await referenceWithin(
            found.files,
            found.opponentColor,
            reference,
            signal,
            (late) => {
                const current = store.get(opponentPreparationAtom);
                const waiting = current?.reference;
                // The card may have searched again or asked another reference database since.
                if (
                    current?.files !== found.files ||
                    waiting?.status !== "pending" ||
                    waiting.key !== reference?.key
                ) {
                    return;
                }
                store.set(
                    opponentPreparationAtom,
                    withPreparationModel(current, { reference: late }),
                );
            },
        );
        const preparation = withPreparationModel(found, { reference: counted.reference });
        store.set(opponentPreparationAtom, preparation);
        const view = preparationViewForSource(preparation.views, preparation.source);
        let started = false;
        try {
            const start = await startPreparationRun({
                store,
                owner,
                opponent: preparation.opponentName,
                settings,
                targets: preparationTargets(
                    view,
                    preparationSelection(view, preparation.ticks),
                    preparation.scope,
                ),
                signal,
                openTab: () => newTabId,
            });
            if (start.kind !== "started") return start;
            started = true;
            return {
                ...start,
                partial: preparation.partial,
                onlineFailed: onlineFailed || result.onlineFailed,
            };
        } finally {
            if (!started) counted.stop();
        }
    } catch (error) {
        if (signal.aborted) return { kind: "cancelled" };
        throw error;
    }
}
