import { SegmentedControl } from "@mantine/core";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { Tab } from "@/state/workspaceTypes";
import { Emoji } from "@/components/common/Emoji";
import { FitRuler, RulerText, useFits } from "@/components/common/FitRuler";
import { emojiOf } from "@/components/common/iconCatalog";
import controlClasses from "@/styles/SegmentedControl.module.css";
import classes from "./PuzzleSourceControl.module.css";

export type PuzzleSource = NonNullable<Tab["puzzleSource"]>;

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
  // Side by side as soon as every label fits on one line, whatever the language and font size.
  const { room, ruler, fits } = useFits();
  const sources: { value: PuzzleSource; icon: ReactNode; label: string }[] = [
    ...(chessRiddle
      ? [
          {
            value: "chessriddle" as const,
            icon: <img src="/logo.png" alt="" className={classes.logo} />,
            label: t("Puzzle.Source.ChessRiddle"),
          },
        ]
      : []),
    {
      value: "offline",
      icon: <Emoji glyph={emojiOf("database")} />,
      label: t("Puzzle.Source.Offline"),
    },
    {
      value: "lessons",
      icon: <Emoji glyph={emojiOf("coachNotebook")} />,
      label: t("Puzzle.Source.Lessons"),
    },
  ];
  return (
    <div ref={room} className={classes.container}>
      <SegmentedControl
        fullWidth
        size="xs"
        orientation={fits ? "horizontal" : "vertical"}
        className={classes.control}
        aria-label={t("Puzzle.Source.Label")}
        value={source}
        disabled={disabled}
        onChange={(value) => onChange(value as PuzzleSource)}
        data={sources.map(({ value, icon, label }) => ({
          value,
          label: (
            <span className={classes.label}>
              {icon} {label}
            </span>
          ),
        }))}
      />
      <FitRuler ref={ruler}>
        <div className={`${controlClasses.root} ${classes.ruler}`}>
          {sources.map(({ value, icon, label }) => (
            <span key={value} className={controlClasses.label}>
              {icon} <RulerText>{label}</RulerText>
            </span>
          ))}
        </div>
      </FitRuler>
    </div>
  );
}
