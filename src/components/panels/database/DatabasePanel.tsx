import { Box } from "@mantine/core";
import { useAtom } from "jotai";
import { memo } from "react";
import type { DatabaseHandle } from "@/bindings";
import { explorerGamesCollapsedAtom, explorerRevealAtom } from "@/state/atoms";
import { databaseHandleKey } from "@/utils/db";
import classes from "./DatabasePanel.module.css";
import ExplorerBody, { explorerUnavailable } from "./ExplorerBody";
import ExplorerHeader from "./ExplorerHeader";
import { useCollectionDatabase, useExplorerColumns } from "./useExplorerColumns";

export type { LocalOptions } from "@/utils/db";

/** Follows the collection of one player tab's database; renders nothing. */
function FollowCollection({
  database,
  replaced,
}: {
  database: DatabaseHandle;
  replaced: (from: DatabaseHandle, to: DatabaseHandle) => void;
}) {
  useCollectionDatabase(database, replaced);
  return null;
}

/**
 * The board's explorer: `useExplorerColumns` resolves the sources and their answers,
 * `ExplorerHeader` renders their controls and `ExplorerBody` their statistics and games. This
 * component owns only what both halves read: which of the two is folded away.
 */
function DatabasePanel() {
  const columns = useExplorerColumns();
  const { tab, statsSources, statsUnavailable, hasNoGames } = columns;

  const [reveal, setReveal] = useAtom(explorerRevealAtom);
  const revealed = reveal !== null && tab !== undefined && reveal.tab === tab.value ? reveal : null;
  const [gamesCollapsed, setGamesCollapsed] = useAtom(explorerGamesCollapsedAtom);

  const showSingleUnavailable = !statsSources && explorerUnavailable(columns) !== null;
  const showSplitStats = !showSingleUnavailable && !statsUnavailable;
  const gamesHidden = showSplitStats && (hasNoGames || (gamesCollapsed && !revealed?.games));
  const showsGamesToggle = showSplitStats && !hasNoGames;
  const gamesVisible = !gamesHidden;

  return (
    <Box
      className={classes.panel}
      h="100%"
      px="sm"
      py="xs"
      display="flex"
      style={{ flexDirection: "column", overflow: "hidden" }}
    >
      {columns.followedPlayerDatabases.map((database) => (
        <FollowCollection
          key={databaseHandleKey(database)}
          database={database}
          replaced={columns.replaceStored}
        />
      ))}
      <ExplorerHeader
        columns={columns}
        revealed={revealed}
        setReveal={setReveal}
        gamesToggle={
          showsGamesToggle
            ? {
                visible: gamesVisible,
                toggle: () => {
                  if (revealed?.games) setReveal({ ...revealed, games: false });
                  setGamesCollapsed(gamesVisible);
                },
              }
            : null
        }
      />
      <ExplorerBody
        columns={columns}
        showSingleUnavailable={showSingleUnavailable}
        showSplitStats={showSplitStats}
        gamesHidden={gamesHidden}
      />
    </Box>
  );
}

export default memo(DatabasePanel);
