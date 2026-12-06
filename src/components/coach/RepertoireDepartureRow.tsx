import { Menu, type MenuProps, Text, UnstyledButton } from "@mantine/core";
import { BookOpen } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useFormatSan } from "@/hooks/useFormatSan";
import type { DepartureGame, RepertoireDeparture } from "@/utils/coach/insights";
import marks from "./InsightsCard.module.css";

/** Tallest the menu grows when the window has room; a row lists every game that left there. */
const MENU_MAX_HEIGHT = "24rem";

/**
 * Keeps the whole menu inside the window: it opens on the side with more room and is no taller than
 * that room, scrolling its games, so its first item stays in view at any width or font size.
 */
const FIT_TO_WINDOW: NonNullable<MenuProps["middlewares"]> = {
  flip: true,
  shift: true,
  size: {
    padding: 8,
    apply: ({ availableHeight, elements }) => {
      elements.floating.style.maxHeight = `min(${MENU_MAX_HEIGHT}, ${Math.max(0, availableHeight)}px)`;
    },
  },
};

export interface RepertoireDepartureActions {
  /** `reviewedGameKey` of the game being opened, or `null`; every row waits for it. */
  openingKey: string | null;
  /** Opens the game on the board at the position before the move that left the repertoire. */
  onOpenGame: (game: DepartureGame) => void;
  /** Opens the repertoire at that position, read from `game`. */
  onOpenInRepertoire: (departure: RepertoireDeparture, game: DepartureGame) => void;
}

/**
 * One repertoire departure point. The row opens a menu: the repertoire at the point (read from the
 * newest game that left it there), and each game that left it there, newest first. A row without
 * its games (insights computed from summaries alone) is plain text.
 */
export function RepertoireDepartureRow({
  departure,
  openingKey,
  onOpenGame,
  onOpenInRepertoire,
}: { departure: RepertoireDeparture } & RepertoireDepartureActions) {
  const { t } = useTranslation();
  const formatSan = useFormatSan();
  const newest = departure.games[0];

  const content = (
    <>
      <span className={marks.departureMove}>
        {t("Coach.Insights.RepertoireMove", { moveNumber: departure.moveNumber })}
      </span>
      <span className={marks.departurePlayed}>{formatSan(departure.played)}</span>
      <span className={marks.departureExpected}>
        {t("Coach.Insights.RepertoireInsteadOf", {
          expected: departure.expected.map(formatSan).join(", "),
        })}
      </span>
      <span className={marks.departureFile}>{departure.fileName}</span>
      <span className={marks.departureCount}>
        {t("Coach.Insights.RepertoireDepartureCount", { count: departure.count })}
      </span>
    </>
  );

  if (!newest) {
    return (
      <li className={`${marks.departure} wrap-anywhere`} data-testid="coach-repertoire-departure">
        <div className={marks.departureRow}>{content}</div>
      </li>
    );
  }

  return (
    <li className={`${marks.departure} wrap-anywhere`} data-testid="coach-repertoire-departure">
      <Menu position="bottom-start" withinPortal middlewares={FIT_TO_WINDOW}>
        <Menu.Target>
          <UnstyledButton
            className={`${marks.departureRow} ${marks.departureButton}`}
            disabled={openingKey !== null}
            data-testid="coach-repertoire-departure-button"
          >
            {content}
          </UnstyledButton>
        </Menu.Target>
        <Menu.Dropdown
          className={marks.departureMenu}
          data-testid="coach-repertoire-departure-menu"
        >
          <Menu.Item
            leftSection={<BookOpen size="0.875rem" strokeWidth={2} aria-hidden />}
            onClick={() => onOpenInRepertoire(departure, newest)}
            data-testid="coach-repertoire-departure-repertoire"
          >
            {t("Coach.Insights.RepertoireShowInRepertoire")}
          </Menu.Item>
          <Menu.Divider />
          <Menu.Label>{t("Coach.Insights.RepertoireDepartureGames")}</Menu.Label>
          {departure.games.map((game) => (
            <Menu.Item
              key={`${game.sourceId}:${game.contentId}`}
              onClick={() => onOpenGame(game)}
              rightSection={
                <Text size="xs" c="dimmed" className={marks.departureGameDate}>
                  {game.date ?? "—"}
                </Text>
              }
              data-testid="coach-repertoire-departure-game"
            >
              {`${game.white} – ${game.black}`}
            </Menu.Item>
          ))}
        </Menu.Dropdown>
      </Menu>
    </li>
  );
}
