import { useAtomValue, useStore } from "jotai";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DatabaseHandle, FileWorkspaceHandle, Player } from "@/bindings";
import {
    fileWorkspaceAtom,
    opponentPreparationAtom,
    preparationDatabasesKey,
    type PreparationIdentity,
    preparationIdentityKey,
    type StoredOpponentPreparation,
    trainingPauseRevisionAtom,
} from "@/state/atoms";
import { useDatabaseContentRevision } from "@/state/linkedCollections";
import type { IndexedRepertoireFile } from "@/state/repertoireIndex";
import type { PreparationSettings } from "@/state/savedPreparations";
import { settledRepertoire } from "@/state/settledRepertoire";
import { databaseHandleKey } from "@/utils/db";
import {
    type EmptyRepertoireReason,
    runOpponentPreparation,
    storedPreparation,
    withPreparationModel,
} from "@/utils/opponentPreparation";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import type { OnlineGames } from "./useOnlineGames";
import type { PreparationColor } from "@/utils/preparationNotation";

export type { EmptyRepertoireReason };

export type PreparationJobState =
    | { kind: "loading"; stage: "repertoire" | "searching"; progressId: string }
    | {
          kind: "empty-repertoire";
          reason: EmptyRepertoireReason;
          /** The indexed repertoire files, so chapters without a color can still be named. */
          files?: readonly IndexedRepertoireFile[];
      }
    | { kind: "repertoire-failed" }
    | { kind: "search-failed"; error: unknown }
    | { kind: "ready"; preparation: StoredOpponentPreparation };

type InternalJobState = Exclude<PreparationJobState, { kind: "ready" }> | { kind: "idle" };

/**
 * Whether the repertoire files or the searched databases hold something else than when the
 * preparation was computed. An input that cannot be asked now counts as unchanged; a file whose
 * revision is unknown counts as changed.
 */
async function inputsChanged(
    { inputs }: StoredOpponentPreparation,
    workspace: FileWorkspaceHandle,
    databases: string | null,
): Promise<boolean> {
    if (databases !== null && databases !== inputs.databases) return true;
    const snapshot = await settledRepertoire(workspace);
    if (snapshot === null) return false;
    return snapshot.signature === null || snapshot.signature !== inputs.repertoireSignature;
}

/** Puts the settings on the kept preparation if it is still this one; its period was searched. */
function applySettings(
    atoms: ReturnType<typeof useStore>,
    identityKey: string,
    { period: _searched, ...model }: PreparationSettings,
) {
    const current = atoms.get(opponentPreparationAtom);
    if (current?.identityKey === identityKey) {
        atoms.set(opponentPreparationAtom, withPreparationModel(current, model));
    }
}

/**
 * Owns the opponent preparation job for the Preparation tab.
 *
 * Every run carries a monotonic run id and its own AbortController. Results and failures apply
 * only when the run id is still current. Changing the identity, unmounting, or clicking
 * Refresh/Retry aborts the active run; a card-database search failure aborts the same run's
 * online search. A stored preparation matching the current identity is shown at once. It is searched
 * again behind that, under the same id, when the repertoire files or the databases changed since;
 * without a change nothing is searched.
 */
export function useOpponentPreparation({
    player,
    file,
    opponentName,
    online,
    opponentColor,
    settings,
}: {
    player: Player;
    file: DatabaseHandle;
    opponentName: string;
    online: OnlineGames | undefined;
    opponentColor: PreparationColor;
    /** A new period searches again; the others are applied to what was found. */
    settings: PreparationSettings;
}): {
    state: PreparationJobState;
    restart: () => void;
} {
    const { period } = settings;
    const atoms = useStore();
    const workspace = useAtomValue(fileWorkspaceAtom);
    const stored = useAtomValue(opponentPreparationAtom);
    const pauseRevision = useAtomValue(trainingPauseRevisionAtom);

    const workspaceKey = workspace ? fileWorkspaceKey(workspace) : "";
    const cardDatabaseKey = databaseHandleKey(file);
    const onlineFile = online?.lookup.kind === "found" ? online.file : null;
    const onlinePlayerId = online?.lookup.kind === "found" ? online.lookup.player : null;
    const onlineFileKey = onlineFile ? databaseHandleKey(onlineFile) : null;

    const identity = useMemo<PreparationIdentity>(
        () => ({
            workspaceKey,
            cardDatabaseKey,
            playerId: player.id,
            onlineSource:
                onlineFileKey !== null && onlinePlayerId !== null
                    ? { fileKey: onlineFileKey, playerId: onlinePlayerId }
                    : null,
            opponentColor,
            period,
            pauseRevision,
        }),
        [
            workspaceKey,
            cardDatabaseKey,
            player.id,
            onlineFileKey,
            onlinePlayerId,
            opponentColor,
            period,
            pauseRevision,
        ],
    );

    const identityKey = preparationIdentityKey(identity);

    const otbContent = useDatabaseContentRevision(file);
    const onlineContent = useDatabaseContentRevision(onlineFile);
    // Without online games their revision is known at once.
    const databasesPending = otbContent.revision === null || onlineContent.revision === null;
    const databases = preparationDatabasesKey(
        otbContent.unavailable ? null : otbContent.revision,
        onlineFile === null ? undefined : onlineContent.unavailable ? null : onlineContent.revision,
    );

    const [internalState, setInternalState] = useState<InternalJobState>(() => {
        if (stored && stored.identityKey === identityKey) return { kind: "idle" };
        if (workspace === null) return { kind: "empty-repertoire", reason: "no-workspace" };
        return { kind: "loading", stage: "repertoire", progressId: "" };
    });
    const [runNonce, setRunNonce] = useState(0);

    const runIdRef = useRef(0);
    const abortControllerRef = useRef<AbortController | null>(null);
    const settingsRef = useRef(settings);
    settingsRef.current = settings;

    const fileRef = useRef(file);
    fileRef.current = file;
    const onlineFileRef = useRef(onlineFile);
    onlineFileRef.current = onlineFile;
    const workspaceRef = useRef(workspace);
    workspaceRef.current = workspace;
    const opponentNameRef = useRef(opponentName);
    opponentNameRef.current = opponentName;

    useEffect(() => {
        const keptPreparation = () => {
            const existing = atoms.get(opponentPreparationAtom);
            return existing?.identityKey === identityKey ? existing : null;
        };
        const kept = keptPreparation();
        // A setting may have changed while another identity was shown.
        if (kept) applySettings(atoms, identityKey, settingsRef.current);

        const currentWorkspace = workspaceRef.current;
        if (currentWorkspace === null) {
            setInternalState({ kind: "empty-repertoire", reason: "no-workspace" });
            return;
        }

        setInternalState(
            kept ? { kind: "idle" } : { kind: "loading", stage: "repertoire", progressId: "" },
        );
        // The search is told apart by the content it started from, so it waits for that.
        if (databasesPending) return;

        const runId = ++runIdRef.current;
        const runController = new AbortController();
        abortControllerRef.current = runController;

        const isCurrent = () => runIdRef.current === runId && !runController.signal.aborted;

        void (async () => {
            if (kept && !(await inputsChanged(kept, currentWorkspace, databases))) return;
            if (!isCurrent()) return;
            const currentOnlineFile = onlineFileRef.current;
            const asked = settingsRef.current;
            const result = await runOpponentPreparation({
                workspace: currentWorkspace,
                otb: { file: fileRef.current, playerId: player.id },
                online:
                    currentOnlineFile !== null && onlinePlayerId !== null
                        ? { file: currentOnlineFile, playerId: onlinePlayerId }
                        : null,
                opponentColor,
                period,
                minGames: asked.minGames,
                choices: asked.choices,
                signal: runController.signal,
                onSearching: (progressId) => {
                    if (isCurrent()) {
                        setInternalState({ kind: "loading", stage: "searching", progressId });
                    }
                },
            });
            // Caller-initiated aborts leave `isCurrent()` false and stay silent.
            if (result === null || !isCurrent()) return;
            const current = keptPreparation();
            if (result.kind !== "ready") {
                // The kept result is known to be out of date: say why there is no new one. A quick
                // start may have stored a newer one meanwhile, which stays.
                if (kept && current?.files === kept.files) atoms.set(opponentPreparationAtom, null);
                setInternalState(result);
                return;
            }
            atoms.set(
                opponentPreparationAtom,
                storedPreparation({
                    result,
                    identity,
                    databases,
                    opponentName: opponentNameRef.current,
                    settings: asked,
                    id: current?.id,
                }),
            );
            // A setting may have changed while the searches ran.
            applySettings(atoms, identityKey, settingsRef.current);
            setInternalState({ kind: "idle" });
        })();

        return () => {
            runIdRef.current += 1;
            runController.abort();
            if (abortControllerRef.current === runController) {
                abortControllerRef.current = null;
            }
        };
    }, [
        atoms,
        databases,
        databasesPending,
        identity,
        identityKey,
        player.id,
        onlinePlayerId,
        opponentColor,
        period,
        runNonce,
    ]);

    useEffect(() => applySettings(atoms, identityKey, settings), [atoms, identityKey, settings]);

    const restart = useCallback(() => {
        runIdRef.current += 1;
        abortControllerRef.current?.abort();
        abortControllerRef.current = null;
        const current = atoms.get(opponentPreparationAtom);
        if (current?.identityKey === identityKey) {
            atoms.set(opponentPreparationAtom, null);
        }
        setRunNonce((n) => n + 1);
    }, [atoms, identityKey]);

    const state: PreparationJobState =
        stored && stored.identityKey === identityKey
            ? { kind: "ready", preparation: stored }
            : internalState.kind === "idle"
              ? { kind: "loading", stage: "repertoire", progressId: "" }
              : internalState;

    return {
        state,
        restart,
    };
}
