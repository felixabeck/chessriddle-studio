import { useStore as useJotaiStore } from "jotai";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { resolveNoteOriginFromTab } from "@/components/coach/openGameNote";
import {
  GameNoteDialog,
  type GameNoteSnapshotError,
  type InitialTakeawayNotice,
} from "@/components/coach/GameNoteDialog";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { safeFailureContext, warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { currentTabAtom, ownGamesIdentityAtom, sessionsAtom } from "@/state/atoms";
import type { GameNoteOpenRequest, GameNotePendingTakeaway } from "@/state/atoms/boardPanels";
import { isCancelledError } from "@/utils/coach/backgroundReviewer";
import { loadGameSources, resolveGameSourceCatalog } from "@/utils/coach/gameSources";
import {
  buildGameNoteSnapshotFromTree,
  type GameNoteBoardSnapshot,
  resolveTakeawayRequest,
} from "@/utils/coach/notebook";

type SnapshotState =
  | { status: "loading" }
  | {
      status: "ready";
      snapshot: GameNoteBoardSnapshot;
      initialTakeaway?: GameNotePendingTakeaway;
      initialTakeawayNotice?: InitialTakeawayNotice;
    }
  | { status: "error"; reason: GameNoteSnapshotError };

export default function GameNoteModal({
  opened,
  request,
  onClose,
}: {
  opened: boolean;
  request: GameNoteOpenRequest;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const store = useContext(TreeStateContext)!;
  const jotaiStore = useJotaiStore();
  const [snapshotState, setSnapshotState] = useState<SnapshotState>({ status: "loading" });
  const tokenRef = useRef(0);
  const tRef = useRef(t);
  tRef.current = t;
  const takeawayReqRef = useRef(request.takeaway);
  takeawayReqRef.current = request.takeaway;

  const loadSnapshot = useCallback(() => {
    const token = ++tokenRef.current;
    setSnapshotState({ status: "loading" });
    const state = store.getState();
    const takeawayReq = takeawayReqRef.current;

    void (async () => {
      try {
        const built = await buildGameNoteSnapshotFromTree({
          root: state.root,
          headers: state.headers,
        });
        if (tokenRef.current !== token) return;
        if (built === null) {
          setSnapshotState({ status: "error", reason: "unsupportedBoard" });
          return;
        }
        let initialTakeaway: GameNotePendingTakeaway | undefined;
        let initialTakeawayNotice: InitialTakeawayNotice | undefined;
        if (takeawayReq) {
          const resolved = resolveTakeawayRequest(built.mainlineMoves, takeawayReq, tRef.current);
          if (resolved) {
            initialTakeaway = resolved;
          } else {
            initialTakeawayNotice = "moveUnavailable";
          }
        }
        const snapshot = await attachOriginFromOpenTab(built, state, token);
        if (tokenRef.current !== token) return;
        setSnapshotState({
          status: "ready",
          snapshot,
          initialTakeaway,
          initialTakeawayNotice,
        });
      } catch (error) {
        if (tokenRef.current !== token) return;
        warnSafely(
          `GameNoteModal: failed to build game note snapshot (${safeFailureContext(error).message})`,
        );
        setSnapshotState({ status: "error", reason: "snapshotFailed" });
      }
    })();

    async function attachOriginFromOpenTab(
      built: GameNoteBoardSnapshot,
      treeState: ReturnType<typeof store.getState>,
      loadToken: number,
    ): Promise<GameNoteBoardSnapshot> {
      const gameOrigin = jotaiStore.get(currentTabAtom)?.gameOrigin;
      if (!gameOrigin || (gameOrigin.kind !== "database" && gameOrigin.kind !== "file")) {
        return built;
      }
      try {
        const catalog = resolveGameSourceCatalog({
          ...(await loadGameSources()),
          sessions: jotaiStore.get(sessionsAtom),
          identity: jotaiStore.get(ownGamesIdentityAtom),
        });
        if (tokenRef.current !== loadToken) return built;
        const origin = await resolveNoteOriginFromTab({
          snapshot: built,
          gameOrigin,
          tree: treeState,
          deps: {
            catalog,
            getDbGame: (database, gameId, linked, options) =>
              tauri.getDbGame(database, gameId, linked, options),
          },
        });
        if (tokenRef.current !== loadToken) return built;
        return origin ? { ...built, ...origin } : built;
      } catch (error) {
        if (tokenRef.current !== loadToken || isCancelledError(error)) return built;
        warnSafely(`GameNoteModal: origin resolve failed (${safeFailureContext(error).message})`);
        return built;
      }
    }
  }, [jotaiStore, store]);

  // Snapshot the open game read-only on open (G4: never modifies the tree or tab dirty state).
  useEffect(() => {
    if (!opened) {
      tokenRef.current += 1;
      setSnapshotState({ status: "loading" });
      return;
    }
    loadSnapshot();
    return () => {
      tokenRef.current += 1;
    };
  }, [opened, request.id, loadSnapshot]);

  return (
    <GameNoteDialog
      opened={opened}
      snapshot={snapshotState.status === "ready" ? snapshotState.snapshot : null}
      snapshotLoading={snapshotState.status === "loading"}
      snapshotError={snapshotState.status === "error" ? snapshotState.reason : null}
      onRetrySnapshot={loadSnapshot}
      initialTakeaway={snapshotState.status === "ready" ? snapshotState.initialTakeaway : undefined}
      initialTakeawayNotice={
        snapshotState.status === "ready" ? snapshotState.initialTakeawayNotice : undefined
      }
      onClose={onClose}
    />
  );
}
