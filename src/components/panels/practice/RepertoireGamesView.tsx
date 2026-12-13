import { Box, List, Stack, Text } from "@mantine/core";
import { useSetAtom, useStore as useJotaiStore } from "jotai";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useGameOpen } from "@/components/common/gameOpen";
import type { FileMetadata } from "@/components/files/file";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { reorderFileLines, type MoveLines } from "@/components/files/reorderLines";
import GameSelector, { type GameSelectorRow } from "@/components/panels/info/GameSelector";
import { tabsAtom } from "@/state/atoms";
import type { DocumentGame, RepertoireDocument } from "@/state/repertoireDocument";
import { openFile } from "@/utils/openFile";

/** The game list keeps room for a few rows however small the panel. */
const GAME_LIST_MIN_HEIGHT = "10rem";

/** Why a game takes no part in the tree, as the Games view says it. */
function outsideReason(game: DocumentGame, t: ReturnType<typeof useTranslation>["t"]): string {
  if (game.outside === "color") return t("Repertoire.Games.OtherColor");
  if (game.outside === "start") return t("Repertoire.Games.OtherStart");
  if (game.reason === "lossy") return t("Repertoire.Games.Lossy");
  if (game.reason === "invalid-start") return t("Repertoire.Games.InvalidStart");
  if (game.reason === "missing") return t("Repertoire.Games.Missing");
  if (game.reason === "omitted") return t("Repertoire.Games.TooLarge");
  return t("Repertoire.Games.Unreadable");
}

/**
 * The Games view of a repertoire (f-20261212-08, O9): the file's games as stored, opened in their
 * own tabs, with sections and drag reorder, and the games that are not part of the tree with the
 * reason.
 */
export function RepertoireGamesView({
  file,
  document,
}: {
  file: FileMetadata;
  document: RepertoireDocument | null;
}) {
  const { t } = useTranslation();
  const workspace = useJotaiStore();
  const setTabs = useSetAtom(tabsAtom);
  const [games, setGames] = useState<Map<number, GameSelectorRow>>(new Map());
  const [page, setPage] = useState(0);
  const [reloadGeneration, setReloadGeneration] = useState(0);
  const gameOpen = useGameOpen(
    (index: number) =>
      openFile(file, setTabs, { gameNumber: index, expected: games.get(index)?.identity }),
    (error) => notifyUnlessCancelled(t("Common.Error"), error),
  );
  const onMoveLines: MoveLines = async (movement, revision) => {
    try {
      return await reorderFileLines({
        file,
        movement,
        revision,
        rows: games,
        workspace,
        setTabs,
        getSelection: () => page,
        select: setPage,
        reload: () => setReloadGeneration((generation) => generation + 1),
      });
    } catch (error) {
      notifyUnlessCancelled(t("Common.Error"), error);
      return undefined;
    }
  };
  const outside = document?.status === "ready" ? document.games.filter((game) => !game.inTree) : [];
  const treeless = document?.status === "ready" && document.tree === null;

  return (
    <Stack gap="xs" h="100%" data-repertoire-games>
      <Box flex="1 1 0" mih={GAME_LIST_MIN_HEIGHT}>
        <GameSelector
          setGames={setGames}
          games={games}
          activePage={page}
          path={file.handle}
          setPage={setPage}
          onActivate={(index) => {
            setPage(index);
            return gameOpen.activate(index);
          }}
          total={file.numGames}
          repertoire
          editableSections
          onMoveLines={onMoveLines}
          reloadGeneration={reloadGeneration}
        />
      </Box>
      {outside.length > 0 && !treeless && (
        <Box px="xs" data-repertoire-games-outside>
          <Text size="sm" c="dimmed">
            {t("Repertoire.Games.Outside")}
          </Text>
          <List size="sm">
            {outside.map((game) => (
              <List.Item key={game.index} data-outside-game={game.index}>
                {t("Repertoire.Games.OutsideItem", {
                  number: game.index + 1,
                  reason: outsideReason(game, t),
                })}
              </List.Item>
            ))}
          </List>
        </Box>
      )}
    </Stack>
  );
}
