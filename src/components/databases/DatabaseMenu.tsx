import { Menu } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useStore as useJotaiStore } from "jotai";
import { Ellipsis, ListOrdered } from "lucide-react";
import { useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { useSWRConfig } from "swr";
import type { GameSort, SortDirection } from "@/bindings";
import ConfirmModal from "@/components/common/ConfirmModal";
import { IconAction } from "@/components/common/IconAction";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { publishDatabaseList } from "@/hooks/useDatabaseList";
import { tauri } from "@/platform/tauri";
import {
  clearGameSelection,
  type DatabaseViewStoreApi,
  useDatabaseViewStore,
} from "@/state/store/database";
import type { SuccessDatabaseInfo } from "@/utils/db";
import { refreshDatabaseGameQueriesOrNotify } from "./databaseMutation";
import { useDatabaseAddGameActions } from "./DatabaseAddGameButton";
import { applyGameRenumbering, trackedDatabaseGames } from "./gameSelectionActions";

/** The column title of each game list sort, as the Games tab names it. */
function sortLabel(sort: GameSort, t: TFunction): string {
  switch (sort) {
    case "id":
      return t("Databases.Game.Number");
    case "white":
    case "whiteElo":
      return t("Fen.White");
    case "black":
    case "blackElo":
      return t("Fen.Black");
    case "date":
    case "newest":
      return t("Common.Date");
    case "result":
      return t("Board.Database.Local.Result");
    case "plyCount":
      return t("Databases.Game.Plies");
    case "event":
      return t("Databases.Game.Event");
    case "round":
      return t("GameInfo.Round");
    case "timeControl":
      return t("Databases.Game.Time");
    case "site":
      return t("Databases.Game.Site");
  }
}

/**
 * The database view's ⋯ menu. Renumber games gives every game of the database the number of its
 * place in the Games tab's current sort (its filters do not apply), after a confirmation; a linked
 * collection's PGN file is rewritten in that order. References to games by number (open tabs,
 * recent games, last-opened marks, the selected row) move with them.
 */
export function DatabaseMenu({
  database,
  store,
}: {
  database: SuccessDatabaseInfo;
  store: DatabaseViewStoreApi;
}) {
  const { t } = useTranslation();
  const jotaiStore = useJotaiStore();
  const { cache, mutate } = useSWRConfig();
  const [confirming, setConfirming] = useState(false);
  const addGameActions = useDatabaseAddGameActions(database);
  const options = useDatabaseViewStore(store, (state) => state.games.query.options);
  const sort: GameSort = options?.sort ?? "id";
  const direction: SortDirection = sort === "newest" ? "desc" : (options?.direction ?? "asc");
  const column = sortLabel(sort, t);
  const directionLabel =
    direction === "asc" ? t("Databases.Renumber.Ascending") : t("Databases.Renumber.Descending");

  const renumber = async () => {
    const file = database.file;
    const state = store.getState();
    const selected = state.games.selectedGameId;
    const tracked = trackedDatabaseGames(jotaiStore, file, selected);
    try {
      const result = await tauri.renumberGames(file, { sort, direction }, tracked);
      const moved = applyGameRenumbering(jotaiStore, file, tracked, result, selected);
      clearGameSelection(state.id);
      store.getState().setGamesSelectedGameId(moved);
      notifications.show({
        color: "success",
        message: t("Databases.Renumber.Done", { count: result.games }),
      });
    } catch (cause) {
      notifyUnlessCancelled(t("Databases.Renumber.Failed"), cause, "database");
    } finally {
      // A linked collection's rebuilt index has a new generation; the list and the rows re-read.
      // A failed re-read is reported on its own: it never turns a committed renumber into a
      // failure of the confirmation.
      await publishDatabaseList(mutate).catch((cause: unknown) =>
        notifyUnlessCancelled(t("Databases.Renumber.RefreshFailed"), cause, "database"),
      );
      await refreshDatabaseGameQueriesOrNotify({
        file,
        cache,
        mutate,
        refreshFailedTitle: t("Databases.Renumber.RefreshFailed"),
      });
    }
  };

  return (
    <>
      <Menu position="bottom-end" shadow="md" withinPortal>
        <Menu.Target>
          <IconAction label={t("Databases.Menu.Label")} variant="subtle">
            <Ellipsis size="1rem" />
          </IconAction>
        </Menu.Target>
        <Menu.Dropdown>
          {addGameActions.map((action) => (
            <Menu.Item key={action.key} leftSection={action.icon} onClick={action.run}>
              {action.label}
            </Menu.Item>
          ))}
          <Menu.Divider />
          <Menu.Item
            leftSection={<ListOrdered size="0.875rem" />}
            onClick={() => setConfirming(true)}
          >
            {t("Databases.Renumber.Action")}
          </Menu.Item>
        </Menu.Dropdown>
      </Menu>
      <ConfirmModal
        opened={confirming}
        onClose={() => setConfirming(false)}
        title={t("Databases.Renumber.Title")}
        description={[
          t("Databases.Renumber.Description", {
            count: database.game_count ?? 0,
            column,
            direction: directionLabel,
          }),
          database.collection ? t("Databases.Renumber.LinkedFile") : null,
          t("Databases.Renumber.VersionNote"),
        ]
          .filter(Boolean)
          .join(" ")}
        confirmLabel={t("Databases.Renumber.Confirm")}
        irreversible={false}
        onConfirm={renumber}
      />
    </>
  );
}
