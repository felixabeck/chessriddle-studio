import { Text, UnstyledButton } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { RatingSystem } from "./index";
import { useLinkedRatingId, useRatedPlayer } from "./useRatings";

/**
 * The linked player's current official ratings under the card's name, such as
 * "FIDE 2823 · Rapid 2801 · Blitz 2860". It stays visible while loading and after a failed
 * lookup, so the dialog with Change and Unlink is always one click away. Nothing is shown for a
 * player without a link.
 */
export function LinkedRatingsLine({
  system,
  playerName,
  onOpen,
}: {
  system: RatingSystem;
  playerName: string;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const id = useLinkedRatingId(system, playerName);
  const { data: player, error } = useRatedPlayer(system, id);
  if (id === undefined) return null;

  let text: string;
  if (player) {
    // The main kind is named by the system ("FIDE 2823"), the others by their kind.
    const [main, ...others] = system.kinds;
    const mainRating = main ? player.ratings[main.id] : null;
    const otherParts = others
      .filter((kind) => player.ratings[kind.id])
      .map((kind) => `${kind.label(t)} ${player.ratings[kind.id]}`);
    text =
      !mainRating && otherParts.length === 0
        ? `${system.label}: ${t("Databases.FIDE.NotRated")}`
        : [mainRating ? `${system.label} ${mainRating}` : system.label, ...otherParts].join(" · ");
  } else if (error) {
    text = `${system.label} ${id} · ${t("Databases.FIDE.Unavailable")}`;
  } else {
    text = `${system.label} ${id}`;
  }

  return (
    <UnstyledButton
      onClick={onOpen}
      data-linked-ratings={system.id}
      style={{ alignSelf: "center" }}
    >
      <Text size="sm" c="dimmed" ta="center">
        {text}
      </Text>
    </UnstyledButton>
  );
}
