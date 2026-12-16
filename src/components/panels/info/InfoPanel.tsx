import { useOwnerTab } from "@/state/tabScope";
import { Box, Divider, Group, ScrollArea, Stack, Text } from "@mantine/core";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { use, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { useStepGame } from "@/components/boards/gameSwitchContext";
import GameInfo from "@/components/common/GameInfo";
import { IconAction } from "@/components/common/IconAction";
import type { DatabaseGameOrigin } from "@/utils/tabs";
import { formatNumber } from "@/utils/format";
import { TreeStatsBar } from "@/components/common/TreeStatsBar";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import {
  getTabFile,
  isFileBackedTab,
  isRepertoireTab,
  isTreeTab,
  matchesFileGameTab,
  sameTabOwner,
} from "@/utils/tabs";
import FenSearch from "./FenSearch";
import FileInfo from "./FileInfo";
import GameSelectorAccordion from "./GameSelectorAccordion";
import classes from "./InfoPanel.module.css";
import PgnInput from "./PgnInput";
import { useDatabaseList } from "@/hooks/useDatabaseList";
import { sameDatabaseHandle } from "@/utils/db";
import { openDatabaseTab } from "@/components/databases/openDatabaseTab";
import { useNavigate } from "@tanstack/react-router";
import { getFileGameName } from "@/utils/files";
import type { GameSelectorRow } from "./GameSelector";

function InfoPanel({ addGame }: { addGame?: () => void }) {
  const { t } = useTranslation();
  const store = use(TreeStateContext)!;
  const headers = useStore(store, (s) => s.headers);
  // A repertoire in Read: its game data and position are shown, not edited.
  const reading = useStore(store, (s) => s.editMode === "read");
  const [games, setGames] = useState<Map<number, GameSelectorRow>>(new Map());
  const [currentTab, setCurrentTab] = useOwnerTab();
  const tabFile = getTabFile(currentTab);
  const isRepertoire = isRepertoireTab(currentTab);
  const treeTab = isTreeTab(currentTab);
  const derivedTabName = tabFile ? getFileGameName(headers, tabFile) : undefined;
  const previousTabTitle = useRef({ tab: currentTab, store, name: derivedTabName });

  useEffect(() => {
    const previous = previousTabTitle.current;
    previousTabTitle.current = { tab: currentTab, store, name: derivedTabName };
    // Mounting or changing owners establishes the baseline, preserving a manual tab name.
    if (
      derivedTabName === undefined ||
      previous.name === derivedTabName ||
      previous.store !== store ||
      !isFileBackedTab(currentTab) ||
      !previous.tab ||
      !sameTabOwner(currentTab, previous.tab) ||
      !matchesFileGameTab(previous.tab, currentTab.gameOrigin)
    )
      return;
    setCurrentTab((tab) =>
      sameTabOwner(tab, currentTab) && matchesFileGameTab(tab, currentTab.gameOrigin)
        ? { ...tab, name: derivedTabName }
        : tab,
    );
  }, [currentTab, derivedTabName, setCurrentTab, store]);

  return (
    <Stack h="100%" gap={0}>
      {currentTab?.gameOrigin.kind === "database" && (
        <DatabaseInfo origin={currentTab.gameOrigin} />
      )}
      {/* A tree tab holds no single game: its games are listed in the Repertoire panel. */}
      {!treeTab && <GameSelectorAccordion games={games} setGames={setGames} addGame={addGame} />}
      <ScrollArea pb="sm">
        <FileInfo setGames={setGames} />
        <Stack px="sm">
          {/* A fieldset only to disable its controls in Read; display: contents adds no box. */}
          <fieldset
            disabled={reading}
            data-tooltip={reading ? t("Repertoire.Mode.SwitchToEdit") : undefined}
            aria-description={reading ? t("Repertoire.Mode.SwitchToEdit") : undefined}
            data-read-locked={reading || undefined}
            style={{ display: "contents" }}
          >
            {!treeTab && <GameInfo headers={headers} simplified={isRepertoire} />}
            <FenSearch />
          </fieldset>
          <PgnInput />

          <TreeStatsBar store={store} />
        </Stack>
      </ScrollArea>
    </Stack>
  );
}

function DatabaseInfo({ origin }: { origin: DatabaseGameOrigin }) {
  const { t } = useTranslation();
  const { data: databases, isLoading } = useDatabaseList();

  const dbInfo = databases?.databases.find((db) => sameDatabaseHandle(db.file, origin.database));
  const navigate = useNavigate();
  const shown = !isLoading && dbInfo?.type === "success" ? dbInfo : null;

  return (
    <Stack gap={0}>
      {shown && (
        <Box
          className={classes.databaseCard}
          onClick={() => openDatabaseTab({ database: shown, navigate })}
        >
          <Text tt="uppercase" c="dimmed" fw={700} size="xs">
            {t("Board.Tabs.Database")}
          </Text>
          <Text fw="bold">{shown.title}</Text>
          <Text size="xs" c="dimmed">
            {shown.description}
          </Text>
        </Box>
      )}
      {/* A sibling of the card: a button inside the clickable card is nested-interactive. */}
      <DatabaseGameStepper origin={origin} />
      <Divider />
    </Stack>
  );
}

/** ‹ › through the list the game was opened from, with the game's place in it. */
function DatabaseGameStepper({ origin }: { origin: DatabaseGameOrigin }) {
  const { t } = useTranslation();
  const stepGame = useStepGame();
  const position = origin.list?.position;
  const count = origin.list?.count;
  const positioned = position !== undefined && count !== undefined;
  return (
    <Group gap="xs" wrap="nowrap" justify="space-between" px="xs" py={4}>
      <IconAction
        label={t("Board.GameNavigation.Previous")}
        size="sm"
        variant="subtle"
        disabled={!stepGame || (positioned && position === 0)}
        onClick={() => void stepGame?.("previous")}
      >
        <ChevronLeft size="1rem" />
      </IconAction>
      <Text size="sm" c="dimmed" truncate data-testid="database-game-place">
        {positioned
          ? t("Board.GameNavigation.Position", {
              position: formatNumber(position + 1),
              total: formatNumber(count),
            })
          : `#${origin.gameId}`}
      </Text>
      <IconAction
        label={t("Board.GameNavigation.Next")}
        size="sm"
        variant="subtle"
        disabled={!stepGame || (positioned && position === count - 1)}
        onClick={() => void stepGame?.("next")}
      >
        <ChevronRight size="1rem" />
      </IconAction>
    </Group>
  );
}

export default InfoPanel;
