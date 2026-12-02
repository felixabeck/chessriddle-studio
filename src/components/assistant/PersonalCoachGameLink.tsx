import { ArrowUpRight } from "lucide-react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { PersonalGameLink } from "@/bindings";
import { formatCalendarDate } from "@/components/coach/coachPageState";
import classes from "./AssistantTranscript.module.css";

/**
 * A game link's label (step 9, D2): the players and the date the review cache holds, never words
 * of the model. Without names it says "game"; without a date it has none.
 */
export function personalGameLinkLabel(
  t: TFunction,
  game: PersonalGameLink,
  locale: string | undefined,
): string {
  const name = game.players || t("PersonalCoach.GameLink.Game");
  return game.dateKey ? `${name}, ${formatCalendarDate(game.dateKey, locale)}` : name;
}

/**
 * A button in a personal Coach answer that opens one of the player's games with its review
 * (step 9): the Assistant link's look, in the flow of the text.
 */
export function PersonalCoachGameLink({
  game,
  opening,
  onOpen,
}: {
  game: PersonalGameLink;
  /** This game is being opened. */
  opening: boolean;
  onOpen: (game: PersonalGameLink) => void;
}) {
  const { t, i18n } = useTranslation();
  const label = personalGameLinkLabel(t, game, i18n.language);
  return (
    <button
      type="button"
      className={classes.link}
      data-testid="personal-coach-game-link"
      aria-label={t("PersonalCoach.GameLink.Open", { label })}
      aria-busy={opening || undefined}
      onClick={() => onOpen(game)}
    >
      <span>{label}</span>
      <ArrowUpRight size="0.8em" aria-hidden />
    </button>
  );
}
