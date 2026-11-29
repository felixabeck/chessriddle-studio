import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { GameNoteDialog, type InitialTakeawayNotice } from "@/components/coach/GameNoteDialog";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import type { GameNoteOpenRequest, GameNotePendingTakeaway } from "@/state/atoms/boardPanels";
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
  | { status: "error" };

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

    void buildGameNoteSnapshotFromTree({
      root: state.root,
      headers: state.headers,
    })
      .then((built) => {
        if (tokenRef.current !== token) return;
        if (built === null) {
          setSnapshotState({ status: "error" });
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
        setSnapshotState({
          status: "ready",
          snapshot: built,
          initialTakeaway,
          initialTakeawayNotice,
        });
      })
      .catch(() => {
        if (tokenRef.current !== token) return;
        setSnapshotState({ status: "error" });
      });
  }, [store]);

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
      snapshotError={snapshotState.status === "error"}
      onRetrySnapshot={loadSnapshot}
      initialTakeaway={snapshotState.status === "ready" ? snapshotState.initialTakeaway : undefined}
      initialTakeawayNotice={
        snapshotState.status === "ready" ? snapshotState.initialTakeawayNotice : undefined
      }
      onClose={onClose}
    />
  );
}
