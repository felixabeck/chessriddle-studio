import { Button, Menu } from "@mantine/core";
import type { Color } from "chessops";
import { RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { MistakeExercise } from "@/state/atoms";

/**
 * Starts "Practice mistakes" for the player's side. When the game has no known player, or the
 * player made no mistake, a menu offers both sides. Absent when neither side has an exercise.
 */
export function PracticeMistakesButton({
  exercises,
  userSide,
  onStart,
}: {
  exercises: Record<Color, MistakeExercise[]>;
  userSide: Color | null;
  onStart: (side: Color) => void;
}) {
  const { t } = useTranslation();
  const white = exercises.white.length;
  const black = exercises.black.length;
  if (white + black === 0) return null;
  const own = userSide && exercises[userSide].length > 0 ? userSide : null;
  const button = (
    <Button
      size="xs"
      leftSection={<RefreshCw size="0.875rem" />}
      onClick={own ? () => onStart(own) : undefined}
      data-testid="report-practice-mistakes"
    >
      {own
        ? t("MistakePractice.Start", { moves: exercises[own].length })
        : t("MistakePractice.Title")}
    </Button>
  );
  if (own) return button;
  return (
    <Menu position="bottom-end" shadow="md" withinPortal>
      <Menu.Target>{button}</Menu.Target>
      <Menu.Dropdown>
        <Menu.Item disabled={white === 0} onClick={() => onStart("white")}>
          {t("MistakePractice.WhiteMistakes", { moves: white })}
        </Menu.Item>
        <Menu.Item disabled={black === 0} onClick={() => onStart("black")}>
          {t("MistakePractice.BlackMistakes", { moves: black })}
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}
