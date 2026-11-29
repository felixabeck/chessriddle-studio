import { Button } from "@mantine/core";
import { useTranslation } from "react-i18next";
import classes from "./PrepareOnBoardButton.module.css";

/** The gold toolbar button on a player card's Openings and Preparation tabs that opens the board. */
export function PrepareOnBoardButton({
  loading,
  onClick,
  label,
}: {
  loading: boolean;
  onClick: () => void;
  /** Replaces "Prepare on board", e.g. "Analyze on board" for an online account's own games. */
  label?: string;
}) {
  const { t } = useTranslation();
  return (
    <Button
      size="xs"
      className={classes.button}
      loading={loading}
      data-prepare-on-board
      onClick={onClick}
    >
      {label ?? t("Databases.OpeningTree.Prepare", { defaultValue: "Prepare on board" })}
    </Button>
  );
}
