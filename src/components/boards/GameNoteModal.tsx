import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  GameNoteDialog,
  type GameNoteSnapshotError,
  type InitialTakeawayNotice,
} from "@/components/coach/GameNoteDialog";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { safeFailureContext, warnSafely } from "@/platform/errors";
import type { GameNoteOpenRequest, GameNotePendingTakeaway } from "@/state/atoms/boardPanels";
import { type GameNoteProposalOverlay, resolveProposal } from "@/utils/coach/gameNoteProposal";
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
      proposal?: GameNoteProposalOverlay;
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
  const [snapshotState, setSnapshotState] = useState<SnapshotState>({ status: "loading" });
  const tokenRef = useRef(0);
  const tRef = useRef(t);
  tRef.current = t;
  const takeawayReqRef = useRef(request.takeaway);
  takeawayReqRef.current = request.takeaway;
  const proposalReqRef = useRef(request.proposal);
  proposalReqRef.current = request.proposal;

  const loadSnapshot = useCallback(() => {
    const token = ++tokenRef.current;
    setSnapshotState({ status: "loading" });
    const state = store.getState();
    const takeawayReq = takeawayReqRef.current;
    const proposalReq = proposalReqRef.current;

    void buildGameNoteSnapshotFromTree({
      root: state.root,
      headers: state.headers,
    })
      .then((built) => {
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
        // A proposal is laid over the note only while the game still has the moves it was made
        // for (K4); otherwise the dialog opens with the note as it is.
        const proposal =
          proposalReq && proposalReq.analysisKey === built.analysisKey
            ? resolveProposal(proposalReq.note, built.startFen, built.mainlineMoves)
            : undefined;
        setSnapshotState({
          status: "ready",
          snapshot: built,
          initialTakeaway,
          initialTakeawayNotice,
          proposal,
        });
      })
      .catch((error) => {
        if (tokenRef.current !== token) return;
        warnSafely(
          `GameNoteModal: failed to build game note snapshot (${safeFailureContext(error).message})`,
        );
        setSnapshotState({ status: "error", reason: "snapshotFailed" });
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
      snapshotError={snapshotState.status === "error" ? snapshotState.reason : null}
      onRetrySnapshot={loadSnapshot}
      initialTakeaway={snapshotState.status === "ready" ? snapshotState.initialTakeaway : undefined}
      initialTakeawayNotice={
        snapshotState.status === "ready" ? snapshotState.initialTakeawayNotice : undefined
      }
      proposal={snapshotState.status === "ready" ? snapshotState.proposal : undefined}
      onClose={onClose}
    />
  );
}
