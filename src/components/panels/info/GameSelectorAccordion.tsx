import { tauri } from "@/platform/tauri";
import { notifications } from "@mantine/notifications";
import { Accordion, Box, Group, Text } from "@mantine/core";
import { Plus } from "lucide-react";
import { errorUnlessCancelled, normalizeError } from "@/platform/errors";
import { useSetAtom, useStore as useJotaiStore } from "jotai";
import { use, useCallback, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import type { FileWorkspaceHandle } from "@/bindings";
import { useFileTabOwner } from "@/components/boards/FileChapterSwitch";
import { useFileChapterSwitch } from "@/components/boards/gameSwitchContext";
import { GameTitle } from "@/components/files/GameTitle";
import { lineTitleOf, type LineTitle } from "@/utils/lineTitle";
import { getGameName } from "@/utils/treeReducer";
import { IconAction } from "@/components/common/IconAction";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { tabsAtom } from "@/state/atoms";
import { formatNumber } from "@/utils/format";
import { getTabGameNumber, isFileBackedTab, type FileBackedTab } from "@/utils/tabs";
import GameSelector, { type DeleteGameSnapshot, type GameSelectorRow } from "./GameSelector";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { useFileFreshness } from "@/state/fileFreshness";
import { deleteFileGames } from "@/utils/fileGameWrite";
import { pgnBatchRefusalMessage } from "@/components/files/workspaceError";
import type { Tab } from "@/state/workspaceTypes";

type FileTabUpdateResult = {
  saved: boolean;
  matched: boolean;
};

export default function GameSelectorAccordion({
  games,
  setGames,
  addGame,
}: {
  games: Map<number, GameSelectorRow>;
  setGames: React.Dispatch<React.SetStateAction<Map<number, GameSelectorRow>>>;
  addGame?: () => void;
}) {
  const store = use(TreeStateContext)!;
  const { currentTab, tabFile, tabId, fileKey, isCurrentOwner } = useFileTabOwner(store);
  const { verifiedRevision } = useFileFreshness(currentTab?.value ?? "");
  const setTabs = useSetAtom(tabsAtom);
  const jotaiStore = useJotaiStore();
  const switchChapter = useFileChapterSwitch();
  const setPage = useCallback(
    (page: number) => (switchChapter ? switchChapter(page) : Promise.resolve()),
    [switchChapter],
  );

  const gameNumber = getTabGameNumber(currentTab);
  const headers = useStore(store, (state) => state.headers);
  const repertoire = tabFile?.metadata.type === "repertoire";
  const currentTitle: LineTitle = repertoire
    ? lineTitleOf(headers)
    : { name: getGameName(headers) };

  const { t, i18n } = useTranslation();

  const countRefreshAbortRef = useRef<AbortController | null>(null);
  const countRefreshGenerationRef = useRef(0);

  useEffect(() => {
    return () => {
      countRefreshGenerationRef.current += 1;
      countRefreshAbortRef.current?.abort();
      countRefreshAbortRef.current = null;
    };
  }, [tabId, fileKey, store]);

  function belongsToFile(tab: Tab | undefined, key: string): tab is FileBackedTab {
    return isFileBackedTab(tab) && fileWorkspaceKey(tab.gameOrigin.file.handle) === key;
  }

  function withFileCount(
    tab: FileBackedTab,
    numGames: number,
    gameNumber = tab.gameOrigin.gameNumber,
  ): FileBackedTab {
    return {
      ...tab,
      gameOrigin: {
        ...tab.gameOrigin,
        gameNumber,
        file: { ...tab.gameOrigin.file, numGames },
      },
    };
  }

  function updateFileTabs(
    ownerFileKey: string,
    updateTab: (tab: FileBackedTab) => FileBackedTab | null,
    ownerCountPrecondition?: { id: string; count: number },
  ): FileTabUpdateResult {
    let matched = false;
    const saved = setTabs((tabs) => {
      if (ownerCountPrecondition) {
        const owner = tabs.find((tab) => tab.value === ownerCountPrecondition.id);
        const ownerMatched =
          belongsToFile(owner, ownerFileKey) &&
          owner.gameOrigin.file.numGames === ownerCountPrecondition.count;
        if (!ownerMatched) return tabs;
      }

      return tabs.map((tab) => {
        if (!belongsToFile(tab, ownerFileKey)) {
          return tab;
        }
        const updated = updateTab(tab);
        if (updated === null) return tab;
        matched = true;
        return updated;
      });
    });
    return { saved, matched };
  }

  function updateOwnerCount(
    ownerId: string,
    ownerFileKey: string,
    ownerCountPrecondition: number,
    numGames: number,
  ) {
    return updateFileTabs(
      ownerFileKey,
      (tab) => {
        if (tab.value !== ownerId || tab.gameOrigin.file.numGames !== ownerCountPrecondition) {
          return null;
        }
        return withFileCount(tab, numGames);
      },
      { id: ownerId, count: ownerCountPrecondition },
    );
  }

  function workspaceWriteRefusedError() {
    return new Error("Workspace file metadata could not be saved");
  }

  async function refreshOwnerCount(
    ownerId: string,
    handle: FileWorkspaceHandle,
    ownerFileKey: string,
    ownerStore: typeof store,
    ownerCountPrecondition: number,
  ): Promise<"updated" | "superseded" | "refused" | "failed"> {
    countRefreshAbortRef.current?.abort();
    const controller = new AbortController();
    countRefreshAbortRef.current = controller;
    const generation = ++countRefreshGenerationRef.current;
    const isObsolete = () =>
      controller.signal.aborted ||
      generation !== countRefreshGenerationRef.current ||
      !isCurrentOwner(ownerId, ownerFileKey, ownerStore);
    const initialTabs = jotaiStore.get(tabsAtom);
    const owner = initialTabs.find((tab) => tab.value === ownerId);
    if (
      !belongsToFile(owner, ownerFileKey) ||
      owner.gameOrigin.file.numGames !== ownerCountPrecondition ||
      !isCurrentOwner(ownerId, ownerFileKey, ownerStore)
    ) {
      if (countRefreshAbortRef.current === controller) countRefreshAbortRef.current = null;
      return "superseded";
    }
    const countPreconditions = new Map(
      initialTabs
        .filter((tab): tab is FileBackedTab => belongsToFile(tab, ownerFileKey))
        .map((tab) => [tab.value, tab.gameOrigin.file.numGames]),
    );

    try {
      const numGames = await tauri.countPgnGames(handle, { signal: controller.signal });
      if (isObsolete()) {
        return "superseded";
      }

      const update = updateFileTabs(
        ownerFileKey,
        (tab) => {
          const countPrecondition = countPreconditions.get(tab.value);
          if (
            !countPreconditions.has(tab.value) ||
            tab.gameOrigin.file.numGames !== countPrecondition
          ) {
            return null;
          }
          return withFileCount(tab, numGames);
        },
        { id: ownerId, count: ownerCountPrecondition },
      );
      if (!update.matched) return "superseded";
      return update.saved ? "updated" : "refused";
    } catch (error) {
      if (isObsolete() || errorUnlessCancelled(error) === null) {
        return "superseded";
      }
      notifyUnlessCancelled(t("Common.Error"), error);
      return "failed";
    } finally {
      if (countRefreshAbortRef.current === controller) countRefreshAbortRef.current = null;
    }
  }

  async function deleteGames(snapshots: readonly DeleteGameSnapshot[]) {
    if (!tabFile || !currentTab || snapshots.length !== 1) return;
    const [{ index, stamp, revision }] = snapshots;
    const ownerId = currentTab.value;
    const filePath = tabFile.handle;
    const fileKey = fileWorkspaceKey(filePath);
    const ownerStore = store;
    countRefreshGenerationRef.current += 1;
    countRefreshAbortRef.current?.abort();
    countRefreshAbortRef.current = null;
    const originalCount = tabFile.numGames;
    const predictedCount = originalCount - 1;
    const workspaceTabs = jotaiStore.get(tabsAtom);
    const owner = workspaceTabs.find((tab) => tab.value === ownerId);
    if (!isCurrentOwner(ownerId, fileKey, ownerStore) || !isFileBackedTab(owner)) return;

    const refreshCount = async (
      currentOwner = jotaiStore.get(tabsAtom).find((tab) => tab.value === ownerId),
    ) => {
      if (!isCurrentOwner(ownerId, fileKey, ownerStore) || !isFileBackedTab(currentOwner)) {
        return "superseded";
      }
      return refreshOwnerCount(
        ownerId,
        filePath,
        fileKey,
        ownerStore,
        currentOwner.gameOrigin.file.numGames,
      );
    };

    const showStaleRefusal = () => {
      if (!isCurrentOwner(ownerId, fileKey, ownerStore)) return;
      setGames(new Map());
      notifications.show({
        color: "danger",
        title: t("Common.Error"),
        message: t("Files.RemoveGameStale", {
          defaultValue:
            "The file changed, so no game was removed. Refresh the game list before deleting.",
          context: repertoire ? "chapter" : undefined,
        }),
      });
    };

    if (
      fileWorkspaceKey(owner.gameOrigin.file.handle) !== fileKey ||
      owner.gameOrigin.file.numGames !== originalCount ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= owner.gameOrigin.file.numGames
    ) {
      showStaleRefusal();
      const refresh = await refreshCount(owner);
      if (refresh === "refused") throw workspaceWriteRefusedError();
      return;
    }

    const outcome = await deleteFileGames({
      handle: filePath,
      snapshots: [{ index, stamp, revision }],
      originalCount,
      setTabs,
      getTabs: () => jotaiStore.get(tabsAtom),
      unavailableMessage: t("FileFreshness.GameNoLongerInFile", {
        context: repertoire ? "chapter" : undefined,
      }),
      optimisticOwner: ownerId,
      prepare: () => {
        const optimistic = updateOwnerCount(ownerId, fileKey, originalCount, predictedCount);
        if (!optimistic.matched) return false;
        if (!optimistic.saved) throw workspaceWriteRefusedError();
        return true;
      },
      // Inside the structure change, so waiters resume after the count is settled.
      onFailure: async (error, { uncertain, written }) => {
        if (uncertain) {
          if (isCurrentOwner(ownerId, fileKey, ownerStore)) setGames(new Map());
          if (!written) await refreshCount();
          return;
        }
        const rollback = updateOwnerCount(ownerId, fileKey, predictedCount, originalCount);
        const normalized = normalizeError(error);
        if (normalized.backendCategory === "stale-game") {
          showStaleRefusal();
          const refresh = await refreshCount();
          if ((rollback.matched && !rollback.saved) || refresh === "refused")
            throw workspaceWriteRefusedError();
          return;
        }
        if (rollback.matched && !rollback.saved) throw workspaceWriteRefusedError();
      },
    });
    switch (outcome.status) {
      case "deleted":
        if (isCurrentOwner(ownerId, fileKey, ownerStore)) setGames(new Map());
        return;
      // A game with unsaved work in a tab, or a file whose tree tab holds unsaved work, is not
      // deleted (f-20261212-08, O9).
      case "blocked":
        notifications.show({
          color: "danger",
          title: t("Common.Error"),
          message: t("Files.RemoveGameBlocked", {
            defaultValue: "Save or close {{tab}} first: it holds unsaved changes to this game.",
            tab: outcome.tab.name,
            context: repertoire ? "chapter" : undefined,
          }),
        });
        return;
      case "busy":
        showStaleRefusal();
        return;
      case "abandoned": {
        showStaleRefusal();
        const refresh = await refreshCount();
        if (refresh === "refused") throw workspaceWriteRefusedError();
        return;
      }
      // The stale refusal was shown and the count refreshed inside the write.
      case "stale":
        return;
      case "refused":
        notifications.show({
          color: "danger",
          title: t("Common.Error"),
          message: pgnBatchRefusalMessage(outcome.refusal, t, { repertoire }),
        });
        return;
      case "uncertain":
        // The confirmation shows what this failure means; it is never retried blindly.
        throw outcome.cause;
    }
  }

  if (!tabFile) return null;
  const filePath = tabFile.handle;

  return (
    <Accordion
      styles={{
        control: {
          flex: 1,
          width: "auto",
          minWidth: 0,
        },
        content: { padding: 0 },
      }}
    >
      <Accordion.Item value="game">
        {/* Add game is a sibling of the trigger: a button inside Accordion.Control is nested-interactive. */}
        <Group
          wrap="nowrap"
          gap={0}
          align="center"
          w="100%"
          style={{
            borderBottom: "1px solid var(--mantine-color-default-border)",
          }}
        >
          <Accordion.Control>
            <Text truncate>
              {formatNumber(gameNumber + 1, i18n.language)}.{" "}
              <GameTitle title={currentTitle} repertoire={repertoire} />
            </Text>
          </Accordion.Control>
          {addGame && (
            <IconAction
              label={t("Board.Action.AddGame", { context: repertoire ? "chapter" : undefined })}
              size="sm"
              variant="subtle"
              mr="xs"
              flex="none"
              onClick={addGame}
            >
              <Plus size="0.9rem" />
            </IconAction>
          )}
        </Group>
        <Accordion.Panel>
          <Box h="10rem">
            <GameSelector
              games={games}
              setGames={setGames}
              setPage={setPage}
              onActivate={setPage}
              deleteGames={deleteGames}
              path={filePath}
              activePage={gameNumber || 0}
              total={tabFile.numGames}
              repertoire={repertoire}
              activeTitle={currentTitle}
              verifiedRevision={verifiedRevision ?? undefined}
            />
          </Box>
        </Accordion.Panel>
      </Accordion.Item>
    </Accordion>
  );
}
