import { Text, UnstyledButton } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { RatingSystem } from "./index";
import { ratingForGame } from "./ratingAtGame";
import { useLinkedRatingId, useRatingHistory } from "./useRatings";

type GameFacts = { date: string | null | undefined; timeControl: string | null | undefined };

/**
 * One line under a player's Elo field, such as "FIDE 1987 (2026-03) · Use". "Use" hands the rating
 * to the form, which writes it like typing would, so the board's undo and an unsaved dialog draft
 * behave as usual.
 */
export function RatingSuggestion({
  system,
  playerName,
  colorLabel,
  game,
  currentElo,
  onUse,
  className,
}: {
  system: RatingSystem;
  playerName: string;
  /** "White" or "Black", for the button's accessible name. */
  colorLabel: string;
  game: GameFacts;
  currentElo: number | null | undefined;
  onUse: (rating: number) => void;
  /** Places the line; the caller's class decides its alignment. */
  className?: string;
}) {
  const { t } = useTranslation();
  const id = useLinkedRatingId(system, playerName);
  const { data: history } = useRatingHistory(system, id);
  // Nothing while the history loads, after a failed lookup, without a link, or when the rating
  // entered (an empty one included) already matches.
  const suggestion = id !== undefined && history ? ratingForGame(system, history, game) : null;
  if (!suggestion || suggestion.rating === currentElo) return null;
  return (
    <div
      className={className}
      style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", columnGap: 4 }}
      data-rating-suggestion={system.id}
    >
      <Text size="xs" c="dimmed">
        {/* No words to translate: the system, the rating and the list's month. */}
        {`${system.label} ${suggestion.rating} (${suggestion.month})`}
      </Text>
      <UnstyledButton
        onClick={() => onUse(suggestion.rating)}
        aria-label={t("Databases.FIDE.UseRatingFor", {
          system: system.label,
          rating: suggestion.rating,
          color: colorLabel,
        })}
      >
        <Text size="xs" c="var(--mantine-primary-color-filled)" fw={500}>
          {t("Databases.FIDE.UseRating")}
        </Text>
      </UnstyledButton>
    </div>
  );
}
