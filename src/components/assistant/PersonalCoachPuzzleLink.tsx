import { useTranslation } from "react-i18next";
import type { PersonalPuzzleLink } from "@/bindings";
import { PersonalCoachLink } from "./PersonalCoachLink";

/** A button in a Coach answer that opens a recorded ChessRiddle puzzle, as a game link a game. */
export function PersonalCoachPuzzleLink({
  puzzle,
  opening,
  onOpen,
}: {
  puzzle: PersonalPuzzleLink;
  /** This puzzle is being opened. */
  opening: boolean;
  onOpen: (puzzle: PersonalPuzzleLink) => void;
}) {
  const { t } = useTranslation();
  const label = t("PersonalCoach.PuzzleLink.Label", { id: puzzle.puzzleId });
  return (
    <PersonalCoachLink
      label={label}
      ariaLabel={t("PersonalCoach.PuzzleLink.Open", { label })}
      testId="personal-coach-puzzle-link"
      opening={opening}
      onOpen={() => onOpen(puzzle)}
    />
  );
}
