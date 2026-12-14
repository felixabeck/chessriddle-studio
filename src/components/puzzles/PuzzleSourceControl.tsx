import { SegmentedControl } from "@mantine/core";
import { useElementSize } from "@mantine/hooks";
import { useTranslation } from "react-i18next";
import type { Tab } from "@/state/workspaceTypes";
import { useRootFontPx } from "@/hooks/useRootFontPx";
import { Emoji } from "@/components/common/Emoji";
import { emojiOf } from "@/components/common/iconCatalog";
import classes from "./PuzzleSourceControl.module.css";

export type PuzzleSource = NonNullable<Tab["puzzleSource"]>;

/** Narrowest column that keeps the sources side by side: two of them, or all three. */
const SOURCE_CONTROL_MIN_WIDTH_REM = 28;
const SOURCE_CONTROL_MIN_WIDTH_REM_WITH_CHESSRIDDLE = 40;

export default function PuzzleSourceControl({
  source,
  disabled,
  chessRiddle,
  onChange,
}: {
  source: PuzzleSource;
  disabled: boolean;
  /** ChessRiddle training is available and offered as a source. */
  chessRiddle: boolean;
  onChange: (source: PuzzleSource) => void;
}) {
  const { t } = useTranslation();
  const { ref, width } = useElementSize();
  const rootFont = useRootFontPx();
  return (
    <div ref={ref} className={classes.container}>
      <SegmentedControl
        fullWidth
        size="xs"
        orientation={
          width >=
          (chessRiddle
            ? SOURCE_CONTROL_MIN_WIDTH_REM_WITH_CHESSRIDDLE
            : SOURCE_CONTROL_MIN_WIDTH_REM) *
            rootFont
            ? "horizontal"
            : "vertical"
        }
        className={classes.control}
        aria-label={t("Puzzle.Source.Label")}
        value={source}
        disabled={disabled}
        onChange={(value) => onChange(value as PuzzleSource)}
        data={[
          ...(chessRiddle
            ? [
                {
                  value: "chessriddle",
                  label: (
                    <span className={classes.label}>
                      <img src="/logo.png" alt="" className={classes.logo} />{" "}
                      {t("Puzzle.Source.ChessRiddle")}
                    </span>
                  ),
                },
              ]
            : []),
          {
            value: "offline",
            label: (
              <span className={classes.label}>
                <Emoji glyph={emojiOf("database")} /> {t("Puzzle.Source.Offline")}
              </span>
            ),
          },
          {
            value: "lessons",
            label: (
              <span className={classes.label}>
                <Emoji glyph={emojiOf("coachNotebook")} /> {t("Puzzle.Source.Lessons")}
              </span>
            ),
          },
        ]}
      />
    </div>
  );
}
