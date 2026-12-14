import { Box, Button, Center, Group, Loader, Stack, Tabs, Text, Title } from "@mantine/core";
import { ArrowLeft } from "lucide-react";
import { GameIcon, TournamentIcon, PersonIcon } from "@/components/common/iconCatalog";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { useCollectionCurrency } from "@/state/linkedCollections";
import { useEffect, useMemo, useState } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { recordLastOpenedAtom } from "@/state/atoms";
import { useTranslation } from "react-i18next";
import GameTable from "@/components/databases/GameTable";
import { IconAction } from "@/components/common/IconAction";
import PlayerTable from "@/components/databases/PlayerTable";
import {
  databaseTabStore,
  type DatabaseViewStore,
  type DatabaseViewStoreApi,
  useDatabaseViewStore,
} from "@/state/store/database";
import { databaseTabsAtom } from "@/state/pageTabs";
import { DatabaseAddGameButton } from "./DatabaseAddGameButton";
import { DatabaseConversionProgress } from "./DatabaseLibraryStatus";
import { DatabaseMenu } from "./DatabaseMenu";
import { DatabaseViewStateContext } from "./DatabaseViewStateContext";
import TournamentTable from "./TournamentTable";
import { useDatabaseList } from "@/hooks/useDatabaseList";
import { resolveDatabaseRoute } from "./databaseRoute";
import { listingFailure } from "@/components/files/listingFailure";
import { databaseLoadFailureMessage } from "./databaseLoadFailure";
import { databaseHandleKey } from "@/utils/db";
import { useRootFontPx } from "@/hooks/useRootFontPx";
import { databasePaneGeometry, DatabaseLayoutContext } from "@/state/databaseLayout";
import classes from "./GridLayout.module.css";

function useViewWidth() {
  const [node, ref] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    if (!node) return;
    let active = true;
    const observer = new ResizeObserver((entries) => {
      if (!active) return;
      const entry = entries.find((entry) => entry.target === node);
      if (entry) {
        setWidth(
          entry.borderBoxSize?.[0]?.inlineSize ??
            entry.contentBoxSize?.[0]?.inlineSize ??
            entry.contentRect.width,
        );
      }
    });
    observer.observe(node);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [node]);

  return { ref, width };
}

/**
 * One database tab. A tab whose record is gone (closed, or dropped as unreadable at restore)
 * renders nothing; `TabCommandsProvider` leaves its route.
 */
function DatabaseView() {
  const { tabId } = useParams({ from: "/database-tabs/$tabId" });
  const record = useAtomValue(databaseTabsAtom).find((candidate) => candidate.id === tabId);
  const store = record ? databaseTabStore(tabId) : null;
  if (!record || !store) return null;
  return (
    <DatabaseTabView key={tabId} store={store} databaseId={databaseHandleKey(record.database)} />
  );
}

function DatabaseTabView({
  store,
  databaseId,
}: {
  store: DatabaseViewStoreApi;
  databaseId: string;
}) {
  const { t } = useTranslation();
  const { ref, width } = useViewWidth();
  const rootFont = useRootFontPx();
  const geometry = { ...databasePaneGeometry(width, rootFont), rootFont };
  const { compact } = geometry;
  const database = useDatabaseViewStore(store, (s) => s.database);
  const openPending = useDatabaseViewStore(store, (s) => s.openPending);
  const mode = useDatabaseViewStore(store, (s) => s.activeTab);
  const setActiveTab = useDatabaseViewStore(store, (s) => s.setActiveTab);
  const { data: databases, error, mutate } = useDatabaseList();
  const navigate = useNavigate();
  const currency = useCollectionCurrency(database?.file, database?.collection);
  useEffect(() => {
    const linked = databases?.collections?.find(
      (collection) =>
        collection.retiredDatabase && databaseHandleKey(collection.retiredDatabase) === databaseId,
    );
    // The tab follows its collection to the rebuilt index; the record's new handle clears the
    // condition, so this runs once per rebuild.
    if (linked?.status === "ready" && linked.database)
      store.getState().retargetDatabase(linked.database);
  }, [databaseId, databases, store]);

  const resolution = useMemo(
    () => resolveDatabaseRoute(databases?.databases, databaseId, database),
    [databases, databaseId, database],
  );
  const unreadMatches = useMemo(
    () =>
      resolution.status === "not_found" &&
      database &&
      databaseHandleKey(database.file) === databaseId
        ? (databases?.unread.filter((row) => row.filename === database.filename) ?? [])
        : [],
    [resolution, database, databaseId, databases],
  );
  const preserveUnread = unreadMatches.length > 0;
  const recordLastOpened = useSetAtom(recordLastOpenedAtom);
  const shownDatabaseKey =
    resolution.status === "ready" &&
    (!resolution.database.collection ||
      (!currency.error && currency.collection?.status === "ready"))
      ? databaseHandleKey(resolution.database.file)
      : null;
  useEffect(() => {
    if (shownDatabaseKey !== null) recordLastOpened([shownDatabaseKey]);
  }, [shownDatabaseKey, recordLastOpened]);

  useEffect(() => {
    if (resolution.status === "synchronizing") {
      // A tab opened from a bare handle opens now; a restored or retargeted tab keeps its view.
      if (openPending) store.getState().setDatabase(resolution.database);
      else store.getState().hydrateDatabase(resolution.database);
    } else if (
      resolution.status === "ready" &&
      resolution.database.collection?.generation !== database?.collection?.generation
    ) {
      // A linked collection resynced under the open view: same database, same view state.
      store.getState().setDatabaseRevision(resolution.database);
    }
  }, [database, resolution, openPending, store]);

  if (resolution.status === "loading" || resolution.status === "synchronizing") {
    return (
      <Box p="sm" h="100%">
        <Center ref={ref} h="100%">
          {resolution.status === "loading" && listingFailure(error) !== "silent" ? (
            <Stack role="alert" align="center">
              <Text c="danger" className="wrap-anywhere">
                {databaseLoadFailureMessage(error, t)}
              </Text>
              <Button onClick={() => void mutate()}>
                {t("Databases.LoadRetry", { defaultValue: "Retry" })}
              </Button>
              <Link to="/library">{t("Library.Title", { defaultValue: "Library" })}</Link>
            </Stack>
          ) : (
            <Loader aria-label={t("Common.Loading")} />
          )}
        </Center>
      </Box>
    );
  }

  if (resolution.status === "unavailable") {
    return (
      <Box p="sm" h="100%">
        <Center ref={ref} h="100%">
          <Stack align="center" role="status">
            {resolution.database.upgradeFailed && (
              <Text className="wrap-anywhere">{t("Databases.UpgradeFailed.Description")}</Text>
            )}
            <Text className="wrap-anywhere">{resolution.database.error}</Text>
            <Link to="/library">{t("Library.Title")}</Link>
          </Stack>
        </Center>
      </Box>
    );
  }

  if (resolution.status === "not_found") {
    return (
      <Box p="sm" h="100%">
        <Center ref={ref} h="100%">
          <Stack align="center" role={preserveUnread ? "alert" : undefined}>
            <Text c={preserveUnread ? "danger" : "dimmed"} className="wrap-anywhere">
              {preserveUnread
                ? unreadMatches.length === 1
                  ? unreadMatches[0].error
                  : t("Databases.LoadError.Title")
                : t("Databases.NoSelection")}
            </Text>
            <Link to="/library">{t("Library.Title", { defaultValue: "Library" })}</Link>
          </Stack>
        </Center>
      </Box>
    );
  }

  const databaseForRoute = resolution.database;
  if (databaseForRoute.collection && (currency.error || currency.collection?.status !== "ready"))
    return (
      <Stack role="alert" p="md">
        <Text>
          {t("Collections.Unavailable", {
            defaultValue:
              "The search index is unavailable. Retry, or select the collection's source file again.",
          })}
        </Text>
        <Button onClick={() => void mutate()}>
          {t("Common.Retry", { defaultValue: "Retry" })}
        </Button>
        <Link to="/library">{t("Library.Title")}</Link>
      </Stack>
    );

  return (
    <Box
      p="sm"
      h="100%"
      className={classes.view}
      data-database-view
      data-compact={compact || undefined}
    >
      <DatabaseLayoutContext.Provider value={geometry}>
        <DatabaseViewStateContext.Provider value={store}>
          <Stack ref={ref} className={classes.viewStack}>
            <Group align="center" style={{ flexShrink: 0 }} data-database-header>
              <IconAction
                label={t("Common.Back")}
                variant="default"
                onClick={() => void navigate({ to: "/library" })}
              >
                <ArrowLeft size="1rem" />
              </IconAction>
              <Title miw={0} className="wrap-anywhere" style={{ flex: 1 }}>
                {databaseForRoute.title}
              </Title>
              <DatabaseAddGameButton database={databaseForRoute} />
              <DatabaseMenu database={databaseForRoute} store={store} />
            </Group>
            <DatabaseConversionProgress database={databaseForRoute.file} />
            <Tabs
              value={mode}
              onChange={(value) =>
                setActiveTab((value ?? "games") as DatabaseViewStore["activeTab"])
              }
              className={classes.tabs}
              // A label wraps instead of running past a narrow view at large text sizes.
              styles={{
                tab: { minWidth: 0, maxWidth: "100%" },
                tabLabel: { whiteSpace: "normal", overflowWrap: "anywhere" },
              }}
            >
              <Tabs.List style={{ flexShrink: 0 }}>
                <Tabs.Tab leftSection={<GameIcon size="1rem" />} value="games">
                  {t("Common.Games")}
                </Tabs.Tab>
                <Tabs.Tab leftSection={<PersonIcon size="1rem" />} value="players">
                  {t("Databases.Card.Players")}
                </Tabs.Tab>
                <Tabs.Tab leftSection={<TournamentIcon size="1rem" />} value="tournaments">
                  {t("Databases.Settings.Events")}
                </Tabs.Tab>
              </Tabs.List>
              <Tabs.Panel value="games" className={classes.panel} pt="md">
                <GameTable />
              </Tabs.Panel>
              <Tabs.Panel value="players" className={classes.panel} pt="md">
                <PlayerTable />
              </Tabs.Panel>
              <Tabs.Panel value="tournaments" className={classes.panel} pt="md">
                <TournamentTable />
              </Tabs.Panel>
            </Tabs>
          </Stack>
        </DatabaseViewStateContext.Provider>
      </DatabaseLayoutContext.Provider>
    </Box>
  );
}

export default DatabaseView;
