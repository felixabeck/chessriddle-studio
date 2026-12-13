import { Card, CloseButton, Divider } from "@mantine/core";
import type { Piece } from "chessops";
import { useContext } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { TreeStateContext } from "../common/TreeStateContext";
import FenInput from "../panels/info/FenInput";
import classes from "./EditingCard.module.css";
import PiecesGrid from "./PiecesGrid";
import { useBoardOrientation } from "./useToggleOrientation";

function EditingCard({
  boardRef,
  setEditingMode,
  selectedPiece,
  setSelectedPiece,
}: {
  boardRef: React.MutableRefObject<HTMLDivElement | null>;
  setEditingMode: (editing: boolean) => void;
  selectedPiece: Piece | null;
  setSelectedPiece: (piece: Piece | null) => void;
}) {
  const { t } = useTranslation();
  const store = useContext(TreeStateContext)!;
  const fen = useStore(store, (s) => s.currentNode().fen);
  const headers = useStore(store, (s) => s.headers);
  // The squares pieces drop on are the ones the board shows, turned or not.
  const orientation = useBoardOrientation(headers.orientation || "white");
  const setFen = useStore(store, (s) => s.setFen);

  return (
    <Card
      shadow="md"
      style={{ position: "relative", overflow: "visible" }}
      className={classes.card}
      withBorder
    >
      <CloseButton
        aria-label={t("Board.EditPosition.Close")}
        style={{ position: "absolute", top: 10, right: 15 }}
        onClick={() => setEditingMode(false)}
      />
      <FenInput currentFen={fen} />
      <Divider my="md" />
      <PiecesGrid
        fen={fen}
        boardRef={boardRef}
        onPut={(newFen) => {
          setFen(newFen);
        }}
        selectedPiece={selectedPiece}
        onSelectPiece={setSelectedPiece}
        orientation={orientation}
      />
    </Card>
  );
}

export default EditingCard;
