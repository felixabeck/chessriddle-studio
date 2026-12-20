import { useAtomValue, useStore } from "jotai";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DatabaseHandle, Player } from "@/bindings";
import {
    fileWorkspaceAtom,
    opponentPreparationAtom,
    preparationDefencesAtom,
    preparationIdentityKey,
    type StoredOpponentPreparation,
} from "@/state/atoms";
import type { IndexedRepertoireFile } from "@/state/repertoireIndex";
import { databaseHandleKey } from "@/utils/db";
import {
    DEFAULT_PREPARATION_MIN_GAMES,
    type PreparationPeriod,
    type EmptyRepertoireReason,
    runOpponentPreparation,
    withPreparationModel,
} from "@/utils/opponentPreparation";
import { NO_TICKS } from "@/utils/preparationGraph";
import { DEFAULT_PREPARATION_SCOPE } from "@/utils/preparationRun";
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

/** What the user can change about a preparation without a new search. */
export type PreparationSettings = Pick<
    StoredOpponentPreparation,
    "source" | "minGames" | "scope" | "choices" | "ticks"
>;

/**
 * Owns the opponent preparation job for the Preparation tab.
 *
 * Every run carries a monotonic run id and its own AbortController. Results and failures apply
 * only when the run id is still current. Changing the identity, unmounting, or clicking
 * Refresh/Retry aborts the active run; a card-database search failure aborts the same run's
 * online search. A stored preparation matching the current identity is reused without a new run.
 */
export function useOpponentPreparation({
    player,
    file,
    opponentName,
    online,
    opponentColor,
    period,
}: {
    player: Player;
    file: DatabaseHandle;
    opponentName: string;
    online: OnlineGames | undefined;
    opponentColor: PreparationColor;
    period: PreparationPeriod;
}): {
    state: PreparationJobState;
    restart: () => void;
    settings: PreparationSettings;
    change: (change: Partial<PreparationSettings>) => void;
} {
    const atoms = useStore();
    const workspace = useAtomValue(fileWorkspaceAtom);
    const stored = useAtomValue(opponentPreparationAtom);

    const workspaceKey = workspace ? fileWorkspaceKey(workspace) : "";
    const cardDatabaseKey = databaseHandleKey(file);
    const onlineFile = online?.lookup.kind === "found" ? online.file : null;
    const onlinePlayerId = online?.lookup.kind === "found" ? online.lookup.player : null;
    const onlineFileKey = onlineFile ? databaseHandleKey(onlineFile) : null;

    const identityKey = useMemo(
        () =>
            preparationIdentityKey({
                workspaceKey,
                cardDatabaseKey,
                playerId: player.id,
                onlineSource:
                    onlineFileKey !== null && onlinePlayerId !== null
                        ? { fileKey: onlineFileKey, playerId: onlinePlayerId }
                        : null,
                opponentColor,
                period,
            }),
        [
            workspaceKey,
            cardDatabaseKey,
            player.id,
            onlineFileKey,
            onlinePlayerId,
            opponentColor,
            period,
        ],
    );

    const [internalState, setInternalState] = useState<InternalJobState>(() => {
        if (stored && stored.identityKey === identityKey) return { kind: "idle" };
        if (workspace === null) return { kind: "empty-repertoire", reason: "no-workspace" };
        return { kind: "loading", stage: "repertoire", progressId: "" };
    });
    const [runNonce, setRunNonce] = useState(0);

    const runIdRef = useRef(0);
    const abortControllerRef = useRef<AbortController | null>(null);
    const storedForPlayer =
        stored && stored.cardDatabaseKey === cardDatabaseKey && stored.playerId === player.id
            ? stored
            : null;
    const [settings, setSettings] = useState<PreparationSettings>(() => ({
        source: storedForPlayer?.source ?? "otb",
        minGames: storedForPlayer?.minGames ?? DEFAULT_PREPARATION_MIN_GAMES,
        scope: storedForPlayer?.scope ?? DEFAULT_PREPARATION_SCOPE,
        choices: storedForPlayer?.choices ?? atoms.get(preparationDefencesAtom),
        ticks: storedForPlayer?.ticks ?? NO_TICKS,
    }));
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
        const existing = atoms.get(opponentPreparationAtom);
        if (existing && existing.identityKey === identityKey) {
            // A setting may have changed while another identity was shown.
            const { source: _shown, ...wanted } = settingsRef.current;
            atoms.set(opponentPreparationAtom, withPreparationModel(existing, wanted));
            setInternalState({ kind: "idle" });
            return;
        }

        const currentWorkspace = workspaceRef.current;
        if (currentWorkspace === null) {
            setInternalState({ kind: "empty-repertoire", reason: "no-workspace" });
            return;
        }

        const runId = ++runIdRef.current;
        const runController = new AbortController();
        abortControllerRef.current = runController;

        const isCurrent = () => runIdRef.current === runId && !runController.signal.aborted;

        setInternalState({ kind: "loading", stage: "repertoire", progressId: "" });

        void (async () => {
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
            if (result.kind !== "ready") {
                setInternalState(result);
                return;
            }
            // A setting may have changed while the searches ran.
            const { source, ...wanted } = settingsRef.current;
            const found: StoredOpponentPreparation = {
                id: crypto.randomUUID(),
                identityKey,
                cardDatabaseKey,
                playerId: player.id,
                opponentName: opponentNameRef.current,
                opponentColor,
                period: result.period,
                requestedPeriod: period,
                ...asked,
                source: result.onlineStats !== null && !result.onlineFailed ? source : "otb",
                reference: { status: "none" },
                views: result.views,
                stats: { otb: result.otbStats, online: result.onlineStats },
                files: result.files,
                partial: result.partial,
                onlineFailed: result.onlineFailed,
            };
            atoms.set(opponentPreparationAtom, withPreparationModel(found, wanted));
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
        identityKey,
        workspaceKey,
        cardDatabaseKey,
        player.id,
        onlineFileKey,
        onlinePlayerId,
        opponentColor,
        period,
        runNonce,
    ]);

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

    const change = useCallback(
        (changed: Partial<PreparationSettings>) => {
            // A run that finishes before the next render reads the new settings.
            settingsRef.current = { ...settingsRef.current, ...changed };
            setSettings(settingsRef.current);
            const current = atoms.get(opponentPreparationAtom);
            if (current?.identityKey === identityKey) {
                atoms.set(opponentPreparationAtom, withPreparationModel(current, changed));
            }
        },
        [atoms, identityKey],
    );

    const state: PreparationJobState =
        stored && stored.identityKey === identityKey
            ? { kind: "ready", preparation: stored }
            : internalState.kind === "idle"
              ? { kind: "loading", stage: "repertoire", progressId: "" }
              : internalState;

    return {
        state,
        restart,
        settings,
        change,
    };
}
