import { Box, Stack, Switch, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useAtom, useSetAtom, useStore as useJotaiStore } from "jotai";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useFileChapterSwitch } from "@/components/boards/gameSwitchContext";
import { useGameOpen } from "@/components/common/gameOpen";
import type { FileMetadata } from "@/components/files/file";
import { durabilityUncertainMessage } from "@/components/common/ConfirmModal";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { pgnBatchRefusalMessage } from "@/components/files/workspaceError";
import { reorderFileLines, type MoveLines } from "@/components/files/reorderLines";
import GameSelector, {
  type DeleteGameSnapshot,
  type GameSelectorRow,
} from "@/components/panels/info/GameSelector";
import { repertoirePositionFilterFamily, repertoireViewFamily, tabsAtom } from "@/state/atoms";
import { setFileFreshness, useFileFreshness } from "@/state/fileFreshness";
import { markFileTabsFreshness } from "@/state/fileStructureEffects";
import {
  type DocumentGame,
  gamesWithPosition,
  type RepertoireDocument,
} from "@/state/repertoireDocument";
import { useTabAtom } from "@/state/tabScope";
import { deleteFileGames } from "@/utils/fileGameWrite";
import { openFileInBackground } from "@/utils/backgroundTab";
import { openFile } from "@/utils/openFile";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { getBoardState } from "@/utils/treeReducer";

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
 * The Games view of a repertoire (f-20261212-08, O9; f-20261212-07, G1): the file's games as
 * stored, opened in their own tabs, with sections and drag reorder, several selected and deleted in
 * one step, and each game that is not part of the tree marked with the reason. Beside a board the
 * list can be cut to the games that hold the board's position. In the tab of one of the games it
 * is the way through them: a click shows that game in the same tab, and changing the list is left
 * to the repertoire's own tab.
 */
export function RepertoireGamesView({
  file,
  document,
  tabId,
  boardFen,
  openGame,
}: {
  file: FileMetadata;
  document: RepertoireDocument | null;
  /** The tab showing the view: its checked revision decides which rows are current. */
  tabId: string;
  /** The position on the board beside the list; absent for a file that has no tree to show. */
  boardFen?: string;
  /** The game the tab holds, when it is a tab of one game. */
  openGame?: number;
}) {
  const { t } = useTranslation();
  const workspace = useJotaiStore();
  const setTabs = useSetAtom(tabsAtom);
  const [games, setGames] = useState<Map<number, GameSelectorRow>>(new Map());
  const [page, setPage] = useState(0);
  const [reloadGeneration, setReloadGeneration] = useState(0);
  const { verifiedRevision } = useFileFreshness(tabId);
  const switchGame = useFileChapterSwitch();
  const [filterOn, setFilterOn] = useAtom(useTabAtom(repertoirePositionFilterFamily));
  // A file past the bounds is not read to its end, so nothing can say which games hold a position.
  const filterable = boardFen !== undefined && (document?.status !== "ready" || document.complete);
  const filtering = filterOn && filterable;
  // The document names games by their index at its revision, which must be the one of the rows.
  const current =
    document?.status === "ready" &&
    (verifiedRevision === null || document.revision === verifiedRevision);
  const shown = filtering && current ? gamesWithPosition(document, boardFen) : undefined;
  const boardState = filtering ? getBoardState(boardFen) : undefined;
  const gameOpen = useGameOpen(
    async (index: number, background) => {
      const options = {
        gameNumber: index,
        expected: games.get(index)?.identity,
        cursorAt: boardState,
      };
      let id: string | null;
      if (background) {
        const opened = await openFileInBackground(file, setTabs, {
          ...options,
          store: workspace,
        });
        id = opened?.created ? opened.tabId : null;
      } else id = await openFile(file, setTabs, options);
      if (!id) return;
      // The new tab keeps the list the game was opened from.
      workspace.set(repertoireViewFamily(id), "games");
      workspace.set(repertoirePositionFilterFamily(id), filtering);
    },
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
  const showsReasons = document?.status === "ready" && document.tree !== null;
  const rowNote = showsReasons
    ? (index: number) => {
        const game = document.games[index];
        return game && !game.inTree
          ? t("Repertoire.Games.RowNote", { reason: outsideReason(game, t) })
          : undefined;
      }
    : undefined;
  /** The file changed under the list: its rows and the tab are read again. */
  const refreshStale = () => {
    setGames(new Map());
    setFileFreshness(tabId, "unverified");
  };
  const fail = (message: string) =>
    notifications.show({ color: "danger", title: t("Common.Error"), message });
  const deleteGames = async (snapshots: DeleteGameSnapshot[]) => {
    let outcome: Awaited<ReturnType<typeof deleteFileGames>>;
    try {
      outcome = await deleteFileGames({
        handle: file.handle,
        snapshots,
        originalCount: file.numGames,
        setTabs,
        getTabs: () => workspace.get(tabsAtom),
        unavailableMessage: t("FileFreshness.GameNoLongerInFile", { context: "chapter" }),
      });
    } catch (error) {
      // Nothing was replaced: the failure is named, as other file writes name theirs.
      notifyUnlessCancelled(t("Common.Error"), error);
      return;
    }
    switch (outcome.status) {
      case "deleted":
        setGames(new Map());
        return;
      case "blocked":
        fail(t("Files.RemoveGamesBlocked", { tab: outcome.tab.name }));
        return;
      case "stale":
      case "busy":
      case "abandoned":
        refreshStale();
        fail(t("Files.RemoveGameStale", { context: "chapter" }));
        return;
      case "refused":
        fail(pgnBatchRefusalMessage(outcome.refusal, t, { repertoire: true }));
        return;
      case "uncertain":
        setGames(new Map());
        fail(durabilityUncertainMessage(t));
        return;
    }
  };

  /** In a game's tab: shows another game there, at the same position while the list is cut to it. */
  const showGame = (index: number) => {
    if (index === openGame) return;
    void switchGame?.(index, boardState === undefined ? undefined : { path: [], boardState });
  };
  const list = {
    setGames,
    games,
    path: file.handle,
    total: file.numGames,
    shown,
    repertoire: true,
    verifiedRevision: verifiedRevision ?? undefined,
    rowNote,
  };

  return (
    <Stack gap="xs" h="100%" data-repertoire-games>
      {filterable && (
        <Switch
          size="xs"
          px="sm"
          pt="xs"
          label={t("Repertoire.Games.PositionOnly")}
          checked={filterOn}
          onChange={(event) => setFilterOn(event.currentTarget.checked)}
        />
      )}
      <Box flex="1 1 0" mih={GAME_LIST_MIN_HEIGHT}>
        {filtering && document?.status === "unavailable" ? (
          <Text fz="sm" c="danger" px="sm" role="alert">
            {t("Repertoire.Combine.Error.Unreadable")}
          </Text>
        ) : filtering && !shown ? (
          <Text fz="sm" c="dimmed" px="sm" role="status">
            {t("Common.LoadingGames", { context: "chapter" })}
          </Text>
        ) : shown?.length === 0 ? (
          <Text fz="sm" c="dimmed" px="sm" role="status" data-repertoire-games-empty>
            {t("Repertoire.Games.NoneWithPosition")}
          </Text>
        ) : openGame !== undefined ? (
          <GameSelector
            {...list}
            activePage={openGame}
            revealActivePage
            setPage={showGame}
            onActivate={showGame}
          />
        ) : (
          <GameSelector
            {...list}
            activePage={page}
            setPage={setPage}
            onActivate={(index) => {
              setPage(index);
              return gameOpen.activate(index);
            }}
            onOpenInBackground={gameOpen.openInBackground}
            // Order and sections belong to the whole list, not to a part of it.
            editableSections={!shown}
            renamable
            onMoveLines={shown ? undefined : onMoveLines}
            reloadGeneration={reloadGeneration}
            deleteGames={deleteGames}
            selectable
            // A section write, a rename, or a file found changed moves it on: the tab is checked
            // again, as after a reorder.
            onFileChanged={() =>
              markFileTabsFreshness(
                workspace.get(tabsAtom),
                fileWorkspaceKey(file.handle),
                "unverified",
              )
            }
          />
        )}
      </Box>
    </Stack>
  );
}
