import { Menu, Text } from "@mantine/core";
import type { ReactElement } from "react";
import { useTranslation } from "react-i18next";
import type { GameWithPosition, TranspositionChoices } from "@/state/transpositionChoices";
import { fitMenuToWindow } from "./menuFit";

const FIT_TO_WINDOW = fitMenuToWindow("24rem");

/** A PGN date without its unknown parts: "2024.05.??" reads "2024.05". */
function withoutUnknownParts(date: string): string {
  return date.replace(/\.\?.*$/, "");
}

/** The games of the open file with a move's position, opened from its transposition marker. */
export function TranspositionMenu({
  choices,
  repertoire,
  onOpenPath,
  onGame,
  children,
}: {
  choices: TranspositionChoices;
  /** The file is a repertoire: its games are called chapters. */
  repertoire: boolean;
  onOpenPath: (path: number[]) => void;
  onGame: (game: GameWithPosition) => void;
  /** The marker's button. */
  children: ReactElement;
}) {
  const { t } = useTranslation();
  const context = repertoire ? "chapter" : undefined;
  const { openPath, otherOrder, sameMoves } = choices;
  const row = (game: GameWithPosition) => {
    const detail = [game.date && withoutUnknownParts(game.date), game.result]
      .filter(Boolean)
      .join(" · ");
    return (
      <Menu.Item key={game.chapter} onClick={() => onGame(game)}>
        {game.chapterName}
        {detail && (
          <Text component="span" display="block" size="xs" c="dimmed">
            {detail}
          </Text>
        )}
      </Menu.Item>
    );
  };
  return (
    <Menu
      // Room for two player names on one line.
      width={280}
      withinPortal
      middlewares={FIT_TO_WINDOW}
      styles={{ dropdown: { overflowY: "auto" } }}
    >
      <Menu.Target>{children}</Menu.Target>
      <Menu.Dropdown>
        {openPath && (
          <Menu.Item onClick={() => onOpenPath(openPath)}>
            {t("Notation.PositionGames.ThisGame", { context })}
          </Menu.Item>
        )}
        <Menu.Label>{t("Notation.PositionGames.OtherOrder")}</Menu.Label>
        {otherOrder.map(row)}
        {sameMoves.length > 0 && (
          <>
            <Menu.Label>{t("Notation.PositionGames.SameMoves")}</Menu.Label>
            {sameMoves.map(row)}
          </>
        )}
      </Menu.Dropdown>
    </Menu>
  );
}
