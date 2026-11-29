import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { GameNoteDialog } from "@/components/coach/GameNoteDialog";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import type { GameNoteOpenRequest } from "@/state/atoms/boardPanels";
import { buildGameNoteSnapshotFromTree, type GameNoteBoardSnapshot } from "@/utils/coach/notebook";

type SnapshotState =
  | { status: "loading" }
  | { status: "ready"; snapshot: GameNoteBoardSnapshot }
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
  const store = useContext(TreeStateContext)!;
  const [snapshotState, setSnapshotState] = useState<SnapshotState>({ status: "loading" });
  const tokenRef = useRef(0);

  const loadSnapshot = useCallback(() => {
    const token = ++tokenRef.current;
    setSnapshotState({ status: "loading" });
    const state = store.getState();
    void buildGameNoteSnapshotFromTree({
      root: state.root,
      headers: state.headers,
    })
      .then((built) => {
        if (tokenRef.current !== token) return;
        if (built === null) {
          setSnapshotState({ status: "error" });
        } else {
          setSnapshotState({ status: "ready", snapshot: built });
        }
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
      initialTakeaway={request.takeaway}
      onClose={onClose}
    />
  );
}
