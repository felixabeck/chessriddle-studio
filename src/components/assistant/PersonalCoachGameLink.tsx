import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { PersonalGameLink } from "@/bindings";
import { formatCalendarDate } from "@/components/coach/coachPageState";
import { PersonalCoachLink } from "./PersonalCoachLink";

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
 * (step 9): a link's look in an answer, in the flow of the text.
 */
export function PersonalCoachGameLink({
  game,
  opening,
  onOpen,
}: {
  game: PersonalGameLink;
  /** This game is being opened. */
  opening: boolean;
  /** `background`: in a tab behind the shown one. */
  onOpen: (game: PersonalGameLink, background: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const label = personalGameLinkLabel(t, game, i18n.language);
  return (
    <PersonalCoachLink
      label={label}
      ariaLabel={t("PersonalCoach.GameLink.Open", { label })}
      testId="personal-coach-game-link"
      opening={opening}
      onOpen={() => onOpen(game, false)}
      onOpenInBackground={() => onOpen(game, true)}
    />
  );
}
