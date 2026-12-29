import { Menu, Text, UnstyledButton } from "@mantine/core";
import { BookOpen } from "lucide-react";
import { useTranslation } from "react-i18next";
import { openControlProps } from "@/utils/openGesture";
import { fitMenuToWindow } from "@/components/common/menuFit";
import { useFormatSan } from "@/hooks/useFormatSan";
import type { DepartureGame, RepertoireDeparture } from "@/utils/coach/insights";
import marks from "./InsightsCard.module.css";

/** A row lists every game that left there, so the menu stays short even where there is room. */
const FIT_TO_WINDOW = fitMenuToWindow("24rem");

export interface RepertoireDepartureActions {
  /** `reviewedGameKey` of the game being opened, or `null`; every row waits for it. */
  openingKey: string | null;
  /** Opens the game on the board at the position before the move that left the repertoire. */
  onOpenGame: (game: DepartureGame, background: boolean) => void;
  /** Opens the repertoire at that position, read from `game`. */
  onOpenInRepertoire: (
    departure: RepertoireDeparture,
    game: DepartureGame,
    background: boolean,
  ) => void;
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
        {/* Empty when the repertoire only holds the played move, marked as a mistake. */}
        {departure.expected.length > 0 &&
          t("Coach.Insights.RepertoireInsteadOf", {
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
            {...openControlProps(
              () => onOpenInRepertoire(departure, newest, false),
              () => onOpenInRepertoire(departure, newest, true),
            )}
            data-testid="coach-repertoire-departure-repertoire"
          >
            {t("Coach.Insights.RepertoireShowInRepertoire")}
          </Menu.Item>
          <Menu.Divider />
          <Menu.Label>{t("Coach.Insights.RepertoireDepartureGames")}</Menu.Label>
          {departure.games.map((game) => (
            <Menu.Item
              key={`${game.sourceId}:${game.contentId}`}
              {...openControlProps(
                () => onOpenGame(game, false),
                () => onOpenGame(game, true),
              )}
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
