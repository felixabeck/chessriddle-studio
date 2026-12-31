import { libraryButtonProps } from "./presentation";
import { ChessBaseGuideLink } from "./ChessBaseGuideLink";
import { libraryFilterAtom, librarySearchAtom, librarySelectionAtom } from "./memory";
import {
  Alert,
  Box,
  Button,
  Center,
  Group,
  Input,
  Paper,
  Select,
  SimpleGrid,
  Stack,
  Text,
  Title,
  useMatches,
  VisuallyHidden,
} from "@mantine/core";
import { TriangleAlert, ChevronRight, Download, Search, UserSearch } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useLayoutEffect, useState } from "react";
import { useAtom, useAtomValue, useStore } from "jotai";
import { expandedDatabaseFoldersAtom, fileWorkspaceDisplayNameAtom } from "@/state/atoms";
import useSWR, { useSWRConfig } from "swr";
import type { FileWorkspaceHandle } from "@/bindings";
import { tauri } from "@/platform/tauri";
import {
  CollectionMigration,
  MissingCollectionDetail,
  isCollectionConsumer,
} from "./LinkedCollection";
import { useTranslation } from "react-i18next";
import { openDatabaseTab } from "@/components/databases/openDatabaseTab";
import DirectoryTree, { type LibraryPeer } from "@/components/files/DirectoryTree";
import {
  FILE_TYPE_EMOJI,
  FILE_TYPES,
  type FileMetadata,
  type FileType,
  findEntry,
} from "@/components/files/file";
import { EmojiLabel } from "@/components/common/Emoji";
import { emojiOf } from "@/components/common/iconCatalog";
import { useFileWorkspace } from "@/components/files/useFileWorkspace";
import { useDatabaseLibrary } from "@/components/databases/useDatabaseLibrary";
import {
  DatabaseLibraryRow,
  DatabaseLibraryUnreadRow,
} from "@/components/databases/DatabaseLibraryRow";
import {
  DatabaseLibraryProgress,
  DatabaseLibraryStatus,
} from "@/components/databases/DatabaseLibraryStatus";
import { DatabaseLibraryDetail } from "@/components/databases/DatabaseLibraryDetail";
import { DatabaseLibraryDialogs } from "@/components/databases/DatabaseLibraryDialogs";
import AddOpponentAccount from "@/components/databases/AddOpponentAccount";
import { enterOnlineOpponent, onlineOpponentFilter } from "@/components/databases/onlineOpponent";
import OnlineOpponentDownload from "@/components/databases/OnlineOpponentDownload";
import { FileWorkspaceCreation, FileWorkspaceStatus } from "@/components/files/FileWorkspaceStatus";
import { FileTrashNotice, FileTrashView } from "@/components/files/FileTrash";
import { FileWorkspaceDetail } from "@/components/files/FileWorkspaceDetail";
import { CombineRepertoireButton } from "@/components/files/FolderOverview";
import { FileWorkspaceDialogs } from "@/components/files/FileWorkspaceDialogs";
import { databaseHandleKey } from "@/utils/db";
import { databaseDisplayName } from "@/components/databases/databaseLookup";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { useCollectionCurrencies } from "@/state/linkedCollections";
import { databaseGameCopiesAtom } from "@/components/databases/copyGameToDatabase";
import { registerDatabaseDropTargets, type DatabaseDropTarget } from "./dropTargets";
import { joinLibraryCollections, libraryFiles } from "./libraryData";
import { databaseFolderDisplayName, databaseFolderKey, databaseTreeRows } from "./databaseTree";
import {
  folderAndDescendantKeys,
  useDatabaseFolders,
  type DatabaseTreeItem,
} from "@/components/databases/useDatabaseFolders";
import { DatabaseFolderDialogs } from "@/components/databases/DatabaseFolderDialogs";

const LIBRARY_FILTER_EMOJI: Record<FileType | "database", string> = {
  ...FILE_TYPE_EMOJI,
  database: emojiOf("database"),
};

const LibrarySyncControl = lazy(() =>
  import("./LibrarySyncControl").then((module) => ({ default: module.LibrarySyncControl })),
);

export default function LibraryPage() {
  const { t } = useTranslation();
  const split = useMatches({ base: false, sm: true }, { getInitialValueInEffect: false });
  const [selection, setSelection] = useAtom(librarySelectionAtom);
  const [search, setSearch] = useAtom(librarySearchAtom);
  const [filter, setFilter] = useAtom(libraryFilterAtom);
  const [visibleCount, setVisibleCount] = useState(0);
  const [expandedDatabaseFolders, setExpandedDatabaseFolders] = useAtom(
    expandedDatabaseFoldersAtom,
  );
  const folderName = useAtomValue(fileWorkspaceDisplayNameAtom);
  const [migrationDatabase, setMigrationDatabase] = useState<string | null>(null);
  const [addingOpponent, setAddingOpponent] = useState(false);
  const store = useStore();
  const navigate = useNavigate();
  const { mutate } = useSWRConfig();
  const { data: linkSupported } = useSWR("linkedCollectionsSupported", () =>
    tauri.linkedCollectionsSupported(),
  );
  const databases = useDatabaseLibrary(
    selection?.kind === "database" ? selection.key : null,
    (next) => {
      setSelection((current) => {
        const key =
          typeof next === "function"
            ? next(current?.kind === "database" ? current.key : null)
            : next;
        return key ? { kind: "database", key } : current?.kind === "database" ? null : current;
      });
    },
  );
  const databaseFolders = useDatabaseFolders(databases);
  const files = useFileWorkspace(
    selection?.kind === "workspace" ? selection.entry : null,
    (entry) => {
      setSelection((current) =>
        entry && files.workspace
          ? { kind: "workspace", workspaceKey: fileWorkspaceKey(files.workspace), entry }
          : current?.kind === "workspace"
            ? null
            : current,
      );
    },
    selection?.kind === "workspace" ? selection.workspaceKey : undefined,
  );
  const workspaceKey = files.workspace ? fileWorkspaceKey(files.workspace) : null;
  useEffect(() => {
    if (linkSupported && files.data) void mutate("databases");
  }, [linkSupported, files.data, mutate]);
  const fileSelection =
    selection?.kind === "workspace" && selection.workspaceKey === workspaceKey
      ? files.selected
      : null;
  useEffect(() => {
    if (
      selection?.kind === "workspace" &&
      (selection.workspaceKey !== workspaceKey || (files.data && !files.selected))
    )
      setSelection(null);
    if (
      selection?.kind === "database" &&
      databases.databases &&
      !databases.convertingSelected &&
      !databases.databases.some((db) => databaseHandleKey(db.file) === selection.key)
    )
      setSelection(null);
  }, [
    selection,
    setSelection,
    workspaceKey,
    files.data,
    files.selected,
    databases.databases,
    databases.convertingSelected,
  ]);
  const normalizedSearch = search.trim().toLowerCase();
  useCollectionCurrencies(databases.collections);
  const { byFile, missing } = joinLibraryCollections(files.data ?? [], databases.collections);
  const sourceFiles = libraryFiles(files.data ?? [], t);
  const linked =
    fileSelection?.type === "file" ? byFile.get(fileWorkspaceKey(fileSelection.handle)) : undefined;
  // Opening a file with a search index is its "Search games". While the index is not ready the file
  // only stays selected, because its details show what is wrong and the way out.
  const openCollection = (file: FileMetadata) => {
    const collection = byFile.get(fileWorkspaceKey(file.handle));
    if (!collection || collection.status === "preservedOriginal") return false;
    if (collection.status === "ready" && collection.database)
      openDatabaseTab({ database: collection.database, navigate });
    return true;
  };
  const trashActionFor = (handle: FileWorkspaceHandle) => {
    const entry = findEntry(files.data ?? [], fileWorkspaceKey(handle), "file");
    return entry && (() => files.confirmTrash(entry));
  };
  const selectedMissing =
    selection?.kind === "missingCollection"
      ? missing.find((collection) => collection.id === selection.id)
      : undefined;
  const copyingDatabases = useAtomValue(databaseGameCopiesAtom);
  // Every visible database registers, without the search or type filter: a row the filter hides is
  // not in the page, so no drag can hit it.
  const dropTargets: DatabaseDropTarget[] = [
    ...databases.visibleDatabases.map((item) => {
      const key = databaseHandleKey(item.file);
      return {
        key,
        database: item.file,
        title: databaseDisplayName(item),
        eligible: item.type === "success" && !copyingDatabases.includes(key),
      };
    }),
    ...databases.conversionState.flatMap((entry) =>
      entry.targetDatabase
        ? [
            {
              key: databaseHandleKey(entry.targetDatabase),
              database: entry.targetDatabase,
              title: entry.targetDatabaseTitle ?? entry.sourceFileName ?? "",
              eligible: false,
            },
          ]
        : [],
    ),
  ];
  useLayoutEffect(() => registerDatabaseDropTargets(dropTargets));
  const showDatabases = !filter || filter === "database";
  const databaseRows = showDatabases
    ? databaseTreeRows({
        folders: databases.folders,
        databases: databases.visibleDatabases,
        unread: databases.unread,
        expanded: expandedDatabaseFolders,
        filtering: Boolean(normalizedSearch || filter),
        // Asking for the database type shows folders only around matching databases.
        foldersMatch: (folder) =>
          !filter && databaseFolderDisplayName(folder, t).toLowerCase().includes(normalizedSearch),
        databaseMatches: (item) =>
          !normalizedSearch ||
          [
            item.filename,
            item.type === "error" && !item.transient ? item.error : databaseDisplayName(item),
            item.type === "success" ? item.description : "",
          ].some((value) => value.toLowerCase().includes(normalizedSearch)),
        unreadMatches: (item) =>
          !normalizedSearch ||
          [item.filename, item.error].some((value) =>
            value.toLowerCase().includes(normalizedSearch),
          ),
      })
    : [];
  const peers: LibraryPeer[] = [
    ...missing
      .filter(
        (collection) =>
          (!filter || filter === "game" || filter === "tournament") &&
          (!normalizedSearch || collection.name.toLowerCase().includes(normalizedSearch)),
      )
      .map((collection) => ({
        type: "database" as const,
        section: "files" as const,
        key: `linked:${collection.id}`,
        name: collection.name,
        selected: selection?.kind === "missingCollection" && selection.id === collection.id,
        onSelect: () => setSelection({ kind: "missingCollection", id: collection.id }),
        content: (
          <Alert
            color="warning"
            variant="outline"
            role="presentation"
            title={collection.name}
            styles={{ title: { color: "var(--cf-card-foreground)" } }}
            icon={<TriangleAlert size="1.125rem" aria-hidden />}
            className="wrap-anywhere"
            miw={0}
            style={{ cursor: "pointer" }}
          >
            <Text size="xs" c="var(--cf-foreground)" className="wrap-anywhere">
              {collection.status === "missing"
                ? t("Collections.Missing")
                : t("Collections.Unavailable")}
            </Text>
            <Group justify="space-between" gap="xs" mt={4}>
              <Text size="xs" fw={500}>
                {t("Common.Select", { defaultValue: "Select" })}
              </Text>
              <ChevronRight size="1rem" aria-hidden />
            </Group>
          </Alert>
        ),
      })),
    ...databaseRows.map((row): LibraryPeer => {
      if (row.kind === "folder") {
        const folder = row.folder;
        const key = databaseFolderKey(folder.handle);
        return {
          type: "databaseFolder",
          key,
          name: databaseFolderDisplayName(folder, t),
          depth: row.depth,
          open: row.open,
          empty: row.empty,
          parentKey: folder.parent ? databaseFolderKey(folder.parent) : null,
          blockedKeys: [...folderAndDescendantKeys(databases.folders, folder.handle)],
          onToggle: () =>
            setExpandedDatabaseFolders((old) =>
              old.includes(key) ? old.filter((id) => id !== key) : [...old, key],
            ),
          onNewFolder: () => {
            setExpandedDatabaseFolders((old) => (old.includes(key) ? old : [...old, key]));
            databaseFolders.requestCreate(folder.handle);
          },
          onRename: () => databaseFolders.requestRename(folder),
          onMove: () => databaseFolders.requestMove({ kind: "folder", folder }),
          onDelete: () => databaseFolders.requestDelete(folder),
        };
      }
      if (row.kind === "database") {
        const item = row.item;
        const treeItem: DatabaseTreeItem = {
          kind: "database",
          handle: item.file,
          name: databaseDisplayName(item),
          parent: item.parent ?? null,
        };
        return {
          type: "database",
          key: databaseHandleKey(item.file),
          depth: row.depth,
          move: {
            parentKey: item.parent ? databaseFolderKey(item.parent) : null,
            onMove: () => databaseFolders.requestMove(treeItem),
          },
          name: databaseDisplayName(item),
          selected:
            selection?.kind === "database" && selection.key === databaseHandleKey(item.file),
          onSelect: () => setSelection({ kind: "database", key: databaseHandleKey(item.file) }),
          onOpen: () => databases.openDatabase(item),
          content: (
            <DatabaseLibraryRow
              key={databaseHandleKey(item.file)}
              library={databases}
              item={item}
              // Like the Move button in the details: a linked collection's index does not move.
              onMove={item.collection ? undefined : () => databaseFolders.requestMove(treeItem)}
            />
          ),
        };
      }
      const item = row.item;
      return {
        type: "database",
        key: item.key,
        depth: row.depth,
        name: item.filename,
        selected: false,
        content: <DatabaseLibraryUnreadRow key={item.key} item={item} />,
      };
    }),
  ];
  const loadedEmpty =
    files.workspace &&
    files.data?.length === 0 &&
    databases.databases?.length === 0 &&
    databases.unread.length === 0 &&
    databases.folders.length === 0 &&
    missing.length === 0 &&
    files.failure === "silent" &&
    databases.failure === "silent";
  const filteredEmpty = (normalizedSearch || filter) && visibleCount === 0;
  return (
    <Stack
      h="100%"
      mih={0}
      p={{ base: "xs", sm: "md" }}
      style={{ overflow: split ? "hidden" : "auto" }}
    >
      <Title
        miw={0}
        fz={{ base: "h3", sm: "h1" }}
        className="wrap-anywhere"
        style={{ flexShrink: split ? 0 : undefined }}
      >
        {t("Library.Title", { defaultValue: "Library" })}
      </Title>
      <Group
        role="group"
        aria-label={t("Common.AddNew")}
        gap="xs"
        wrap="wrap"
        style={{ flexShrink: split ? 0 : undefined }}
      >
        <FileWorkspaceCreation
          files={files}
          onNewDatabaseFolder={() => databaseFolders.requestCreate(null)}
        />
        <Button
          miw={0}
          disabled={databases.conversionInProgress}
          onClick={databases.add}
          {...libraryButtonProps}
          variant="default"
          leftSection={<Download size="1rem" aria-hidden />}
        >
          {t("Library.AddDatabase", { defaultValue: "Import or download database" })}
        </Button>
        <Button
          miw={0}
          onClick={() => setAddingOpponent(true)}
          {...libraryButtonProps}
          variant="default"
          leftSection={<UserSearch size="1rem" aria-hidden />}
        >
          {t("Library.OnlineOpponent", { defaultValue: "Online opponent" })}
        </Button>
        {/* Sync is about the whole Library, not something to add, so it sits apart at the end. */}
        <Box ml="auto" miw={0}>
          <Suspense fallback={null}>
            <LibrarySyncControl workspace={files.workspace} trashActionFor={trashActionFor} />
          </Suspense>
        </Box>
      </Group>
      <SimpleGrid
        cols={split ? 2 : 1}
        flex={split ? "1 1 0" : "1 0 auto"}
        miw={0}
        mih={split ? 0 : undefined}
        style={{
          gridTemplateRows: split ? "minmax(0, 1fr)" : undefined,
        }}
      >
        <Paper
          withBorder
          p={{ base: 6, sm: "sm" }}
          miw={0}
          mih={split ? 0 : undefined}
          style={{ overflow: split ? "auto" : undefined }}
        >
          <Stack gap="sm" miw={0} h={split ? "100%" : undefined}>
            <Group gap="xs" wrap="wrap">
              <Input
                flex="2 1 12rem"
                size="sm"
                miw={0}
                leftSection={<Search size="1rem" />}
                placeholder={t("Common.Search")}
                aria-label={t("Common.Search")}
                value={search}
                onChange={(event) => setSearch(event.currentTarget.value)}
              />
              <Select
                flex="1 1 9rem"
                size="sm"
                miw={0}
                clearable
                styles={{
                  option: { overflowWrap: "anywhere", minWidth: 0 },
                  label: { clip: "rect(0, 0, 0, 0)", width: "max-content" },
                }}
                clearButtonProps={{
                  "aria-label": t("Library.ClearTypeFilter", { defaultValue: "Clear type filter" }),
                  "aria-hidden": false,
                  tabIndex: 0,
                }}
                label={t("Files.FileType")}
                // Preserve the associated label for assistive technology and the native verifier.
                classNames={{ label: VisuallyHidden.classes.root }}
                placeholder={t("Library.AllTypes", { defaultValue: "All types" })}
                value={filter || null}
                onChange={(value) => setFilter(value ?? "")}
                data={[
                  ...FILE_TYPES.map(({ value, translationKey }) => ({
                    value,
                    label: t(translationKey),
                  })),
                  {
                    value: "database",
                    label: t("Library.GamesDatabase", { defaultValue: "Games database" }),
                  },
                ]}
                renderOption={({ option }) => {
                  const glyph = LIBRARY_FILTER_EMOJI[option.value as FileType | "database"];
                  return glyph ? <EmojiLabel glyph={glyph} label={option.label} /> : option.label;
                }}
              />
            </Group>
            <FileTrashNotice files={files} />
            <FileWorkspaceStatus files={files} />
            <DatabaseLibraryStatus library={databases} />
            {/* Above the scrolling list, so a running conversion stays visible at any scroll position. */}
            <DatabaseLibraryProgress library={databases} />
            <Box
              data-drag-scroll
              mah={split ? undefined : "60vh"}
              mih="8rem"
              flex={split ? "1 1 0" : undefined}
              // The reserved gutter keeps the scrollbar off the row actions.
              pr={split ? "xs" : undefined}
              style={{ overflow: "auto", scrollbarGutter: split ? "stable" : undefined }}
            >
              <DirectoryTree
                {...files.listProps}
                selectedFile={fileSelection}
                files={filter === "database" ? [] : files.listProps.files}
                search={search}
                filter={filter}
                peers={peers}
                isCollectionSource={(file) => byFile.has(fileWorkspaceKey(file.handle))}
                onOpenCollection={openCollection}
                onCopyFile={(file, target) =>
                  databases.addGames({ file: target.database, title: target.title }, async () => ({
                    handle: file.handle,
                    name: file.name,
                  }))
                }
                grouped
                label={t("Library.Title", { defaultValue: "Library" })}
                onMoveDatabaseEntry={(sourceKey, destination) => {
                  const folder = databases.folders.find(
                    (entry) => databaseFolderKey(entry.handle) === sourceKey,
                  );
                  const database = databases.visibleDatabases.find(
                    (entry) => databaseHandleKey(entry.file) === sourceKey,
                  );
                  if (folder)
                    void databaseFolders.dragMove({ kind: "folder", folder }, destination);
                  else if (database)
                    void databaseFolders.dragMove(
                      {
                        kind: "database",
                        handle: database.file,
                        name: database.filename,
                        parent: database.parent ?? null,
                      },
                      destination,
                    );
                }}
                onVisibleCount={setVisibleCount}
              />
              {(loadedEmpty || filteredEmpty) && (
                <>
                  {/* The tree draws its headings only around rows, so an empty folder is named here. */}
                  {loadedEmpty && !filteredEmpty && folderName && (
                    <Text c="dimmed" ta="center" size="sm" className="wrap-anywhere">
                      {`${t("Library.Folder", { defaultValue: "Folder" })}: ${folderName}`}
                    </Text>
                  )}
                  <Text c="dimmed" ta="center">
                    {filteredEmpty
                      ? t("Common.NoResults")
                      : t("Library.Empty", {
                          defaultValue:
                            "Your library is empty. Create a file or add a database to get started.",
                        })}
                  </Text>
                  {loadedEmpty && !filteredEmpty && (
                    <Center>
                      <ChessBaseGuideLink />
                    </Center>
                  )}
                </>
              )}
              <FileTrashView files={files} />
            </Box>
          </Stack>
        </Paper>
        <Paper
          withBorder
          p={{ base: 6, sm: "sm" }}
          miw={0}
          mih={split ? 0 : undefined}
          style={{ overflow: split ? "auto" : undefined }}
          data-library-detail
        >
          {fileSelection ? (
            <FileWorkspaceDetail
              files={files}
              collection={linked}
              sourceFiles={sourceFiles}
              collections={databases.collections}
            />
          ) : selectedMissing && files.workspace ? (
            <MissingCollectionDetail
              key={selectedMissing.id}
              collection={selectedMissing}
              workspace={files.workspace}
              files={sourceFiles}
              collections={databases.collections}
            />
          ) : databases.selectedDatabase ? (
            <Stack key={`database:${databaseHandleKey(databases.selectedDatabase.file)}`} miw={0}>
              <DatabaseLibraryDetail
                library={databases}
                onRequestMove={
                  databases.selectedDatabase.collection
                    ? undefined
                    : () => {
                        const selected = databases.selectedDatabase!;
                        databaseFolders.requestMove({
                          kind: "database",
                          handle: selected.file,
                          name: selected.filename,
                          parent: selected.parent ?? null,
                        });
                      }
                }
                onLinkCollection={
                  linkSupported && files.workspace
                    ? () =>
                        setMigrationDatabase(databaseHandleKey(databases.selectedDatabase!.file))
                    : undefined
                }
              />
            </Stack>
          ) : (
            <Center mih="12rem">
              <Stack align="center" gap="xs" miw={0}>
                <Text c="dimmed" ta="center">
                  {databases.convertingSelected
                    ? t("Library.Converting", {
                        defaultValue:
                          "This database is being converted. Its actions will return when conversion finishes.",
                      })
                    : t("Library.NoSelection", { defaultValue: "Select a library item" })}
                </Text>
                {/* With nothing selected, the Library root's repertoire files can be combined. */}
                {!databases.convertingSelected && (
                  <CombineRepertoireButton entries={files.data ?? []} parent={null} folderName="" />
                )}
              </Stack>
            </Center>
          )}
        </Paper>
      </SimpleGrid>
      <FileWorkspaceDialogs files={files} />
      <DatabaseLibraryDialogs library={databases} />
      <DatabaseFolderDialogs folders={databaseFolders} />
      <AddOpponentAccount
        opened={addingOpponent}
        onClose={() => setAddingOpponent(false)}
        linked={[]}
        filterFor={(account) => onlineOpponentFilter(store, databases.databases ?? [], account)}
        onLink={(account, filter) => {
          void enterOnlineOpponent({ store, navigate, mutateCache: mutate, t }, account, filter);
        }}
      />
      <OnlineOpponentDownload />
      {databases.selectedDatabase?.type === "success" && files.workspace && (
        <CollectionMigration
          opened={migrationDatabase === databaseHandleKey(databases.selectedDatabase.file)}
          onClose={() =>
            setMigrationDatabase((current) =>
              current === databaseHandleKey(databases.selectedDatabase!.file) ? null : current,
            )
          }
          database={databases.selectedDatabase}
          workspace={files.workspace}
          files={sourceFiles}
          onComplete={async () => {
            await mutate(isCollectionConsumer);
            setSelection((current) => (current === selection ? null : current));
          }}
        />
      )}
    </Stack>
  );
}
