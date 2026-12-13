import { Box, Stack } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useSetAtom, useStore as useJotaiStore } from "jotai";
import { useState } from "react";
import { useTranslation } from "react-i18next";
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
import { tabsAtom } from "@/state/atoms";
import { setFileFreshness, useFileFreshness } from "@/state/fileFreshness";
import { markFileTabsFreshness } from "@/state/fileStructureEffects";
import type { DocumentGame, RepertoireDocument } from "@/state/repertoireDocument";
import { deleteFileGames } from "@/utils/fileGameWrite";
import { openFile } from "@/utils/openFile";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";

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
 * one step, and each game that is not part of the tree marked with the reason.
 */
export function RepertoireGamesView({
  file,
  document,
  tabId,
}: {
  file: FileMetadata;
  document: RepertoireDocument | null;
  /** The tree tab showing the view: its checked revision decides which rows are current. */
  tabId: string;
}) {
  const { t } = useTranslation();
  const workspace = useJotaiStore();
  const setTabs = useSetAtom(tabsAtom);
  const [games, setGames] = useState<Map<number, GameSelectorRow>>(new Map());
  const [page, setPage] = useState(0);
  const [reloadGeneration, setReloadGeneration] = useState(0);
  const { verifiedRevision } = useFileFreshness(tabId);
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
        unavailableMessage: t("FileFreshness.GameNoLongerInFile"),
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
        fail(t("Files.RemoveGameStale"));
        return;
      case "refused":
        fail(pgnBatchRefusalMessage(outcome.refusal, t));
        return;
      case "uncertain":
        setGames(new Map());
        fail(durabilityUncertainMessage(t));
        return;
    }
  };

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
          verifiedRevision={verifiedRevision ?? undefined}
          deleteGames={deleteGames}
          selectable
          rowNote={rowNote}
          // A section write, or a file found changed, moves it on: the tab is checked again, as
          // after a reorder.
          onFileChanged={() =>
            markFileTabsFreshness(
              workspace.get(tabsAtom),
              fileWorkspaceKey(file.handle),
              "unverified",
            )
          }
        />
      </Box>
    </Stack>
  );
}
