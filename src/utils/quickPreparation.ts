import type { createStore } from "jotai";
import type { FileWorkspaceHandle } from "@/bindings";
import type { ReferenceCountsSource } from "@/components/panels/practice/useReferenceResolution";
import {
    opponentLinksAtom,
    opponentPreparationAtom,
    type PreparationReference,
} from "@/state/atoms";
import type { PreparationOwner, PreparationSettings } from "@/state/savedPreparations";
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

/** How long a quick start waits for the general frequencies before it goes without them. */
export const REFERENCE_WAIT_MS = 3_000;

export type QuickPreparationResult =
    | (PreparationStart & { onlineFailed?: boolean })
    | { kind: "database-missing" }
    | { kind: "player-missing" }
    | { kind: "empty-repertoire"; reason: EmptyRepertoireReason }
    | { kind: "repertoire-failed" }
    /** The database or the opponent's games could not be read. */
    | { kind: "failed"; error: unknown };

/** Counts within the wait, else none; a late or failed count never holds a training back. */
async function referenceWithin(
    files: readonly IndexedRepertoireFile[],
    opponentColor: PreparationColor,
    reference: ReferenceCountsSource | null,
    signal: AbortSignal,
): Promise<PreparationReference> {
    if (!reference) return { status: "none" };
    const timeout = AbortSignal.timeout(REFERENCE_WAIT_MS);
    try {
        return await countPreparationReference(
            files,
            opponentColor,
            reference,
            AbortSignal.any([signal, timeout]),
        );
    } catch {
        signal.throwIfAborted();
        return { status: "pending" };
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
            },
            opponentName: opponentShortName(owner.playerName),
            settings,
        });
        const preparation = withPreparationModel(found, {
            reference: await referenceWithin(found.files, found.opponentColor, reference, signal),
        });
        store.set(opponentPreparationAtom, preparation);
        const view = preparationViewForSource(preparation.views, preparation.source);
        const start = await startPreparationRun({
            store,
            owner,
            settings,
            targets: preparationTargets(
                view,
                preparationSelection(view, preparation.ticks),
                preparation.scope,
            ),
            signal,
            openTab: () => newTabId,
        });
        return { ...start, onlineFailed: onlineFailed || result.onlineFailed };
    } catch (error) {
        if (signal.aborted) return { kind: "cancelled" };
        throw error;
    }
}
