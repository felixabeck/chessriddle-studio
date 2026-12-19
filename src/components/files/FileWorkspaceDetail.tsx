import { Box, Center, Stack, Text } from "@mantine/core";
import { useStore } from "jotai";
import { FileOutput, FolderSymlink, History, Pencil, Tag, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { CollectionDescriptor, FileWorkspaceHandle } from "@/bindings";
import {
  LibraryDetailHeader,
  MENU_ICON_SIZE,
  type LibraryMenuGroup,
} from "@/components/library/LibraryDetailHeader";
import {
  ArchivedDatabaseRestore,
  LinkedCollectionActions,
  LinkedCollectionNotices,
  useLinkedCollection,
  useLinkedCollectionMenu,
} from "@/components/library/LinkedCollection";
import { versionNameStamp } from "@/components/library/versionTime";
import VersionHistoryModal from "@/components/library/VersionHistoryModal";
import { tabsAtom } from "@/state/atoms";
import { capitalize, formatNumber } from "@/utils/format";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { exportLibraryFile } from "./exportLibraryFile";
import { parentFolderOf, type FileMetadata } from "./file";
import { FolderOverview } from "./FolderOverview";
import FileCard from "./FileCard";
import type { FileWorkspace } from "./useFileWorkspace";

const FILE_CARD_MIN_HEIGHT = "28rem";
const EMPTY_PANE_MIN_HEIGHT = "12rem";

/** The Library's detail pane for a file, a folder, or nothing selected. */
export function FileWorkspaceDetail({
  files,
  collection,
  sourceFiles = [],
}: {
  files: FileWorkspace;
  /** The linked collection whose source the selected file is. */
  collection?: CollectionDescriptor;
  /** The Library's files, offered as the collection's source when its own cannot be read. */
  sourceFiles?: FileMetadata[];
}) {
  const { t } = useTranslation();
  const { selected, workspace } = files;
  if (selected?.type === "directory") return <FolderOverview folder={selected} />;
  if (selected?.type !== "file")
    return (
      <Center mih={EMPTY_PANE_MIN_HEIGHT}>
        <Stack align="center" gap="xs" miw={0}>
          <Text c="dimmed" ta="center" miw={0} className="wrap-anywhere">
            {t("Files.NoSelection", { defaultValue: "No file selected" })}
          </Text>
        </Stack>
      </Center>
    );
  if (collection && workspace)
    return (
      <LinkedFileDetail
        // Another collection must not inherit this one's running action or open dialog.
        key={collection.id}
        files={files}
        file={selected}
        collection={collection}
        workspace={workspace}
        sourceFiles={sourceFiles}
      />
    );
  return <FileDetail key={fileWorkspaceKey(selected.handle)} files={files} file={selected} />;
}

function LinkedFileDetail({
  files,
  file,
  collection,
  workspace,
  sourceFiles,
}: {
  files: FileWorkspace;
  file: FileMetadata;
  collection: CollectionDescriptor;
  workspace: FileWorkspaceHandle;
  sourceFiles: FileMetadata[];
}) {
  const linked = useLinkedCollection(collection);
  const { groups, dialogs } = useLinkedCollectionMenu(linked, file.name);
  const preserved = linked.current.status === "preservedOriginal";
  return (
    <>
      <FileDetail
        files={files}
        file={file}
        linkedId={preserved ? undefined : collection.id}
        pending={linked.pending}
        groups={preserved ? [] : groups}
        notices={
          <>
            <LinkedCollectionNotices linked={linked} workspace={workspace} files={sourceFiles} />
            <ArchivedDatabaseRestore linked={linked} />
          </>
        }
        actions={(fullWidth) =>
          preserved ? null : <LinkedCollectionActions linked={linked} fullWidth={fullWidth} />
        }
      />
      {dialogs}
    </>
  );
}

function FileDetail({
  files,
  file,
  linkedId,
  pending,
  groups = [],
  notices,
  actions,
}: {
  files: FileWorkspace;
  file: FileMetadata;
  linkedId?: string;
  pending?: boolean;
  groups?: LibraryMenuGroup[];
  notices?: ReactNode;
  actions?: (fullWidth: boolean) => ReactNode;
}) {
  const { t } = useTranslation();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const store = useStore();
  const workspace = files.workspace;
  const fileActions: LibraryMenuGroup = {
    key: "file",
    label: t("Menu.File"),
    actions: [
      {
        key: "rename",
        label: t("Files.Rename", { defaultValue: "Rename" }),
        icon: <Pencil size={MENU_ICON_SIZE} aria-hidden />,
        opensDialog: true,
        onClick: () => files.rename(),
      },
      {
        key: "metadata",
        label: t("Files.EditMetadata"),
        icon: <Tag size={MENU_ICON_SIZE} aria-hidden />,
        opensDialog: true,
        onClick: () => files.editMetadata(),
      },
      {
        key: "move",
        label: t("Files.Move", { defaultValue: "Move" }),
        explanation: t("Files.Move.Desc"),
        icon: <FolderSymlink size={MENU_ICON_SIZE} aria-hidden />,
        opensDialog: true,
        onClick: () => files.requestMove(file),
      },
      {
        key: "export",
        label: t("Databases.Settings.ExportPGN"),
        explanation: t("Files.ExportPGN.Desc"),
        icon: <FileOutput size={MENU_ICON_SIZE} aria-hidden />,
        disabled: exporting,
        onClick: () =>
          void exportLibraryFile({ file, tabs: store.get(tabsAtom), t, setLoading: setExporting }),
      },
      {
        key: "history",
        label: t("VersionHistory.Open", { defaultValue: "Version history" }),
        explanation: t("VersionHistory.Open.FileDesc"),
        icon: <History size={MENU_ICON_SIZE} aria-hidden />,
        opensDialog: true,
        onClick: () => setHistoryOpen(true),
      },
    ],
  };
  const deletion: LibraryMenuGroup = {
    key: "delete",
    actions: [
      {
        key: "delete",
        label: t("Common.Delete"),
        explanation: t("Files.Delete.Desc"),
        icon: <Trash2 size={MENU_ICON_SIZE} aria-hidden />,
        opensDialog: true,
        onClick: () => files.setDeleteTarget(file),
      },
    ],
  };
  return (
    <Stack gap="sm" h="100%" miw={0} data-linked-collection={linkedId}>
      <LibraryDetailHeader
        title={file.name}
        type={t(`Files.FileType.${capitalize(file.metadata.type)}`)}
        meta={t("Files.GameCountSuffix", {
          count: file.numGames,
          number: formatNumber(file.numGames),
          context: file.metadata.type === "repertoire" ? "chapter" : undefined,
        })}
        groups={[fileActions, ...groups, deletion]}
        pending={pending || exporting}
      />
      {notices}
      {workspace && historyOpen && (
        <VersionHistoryModal
          key={`history:${fileWorkspaceKey(file.handle)}`}
          opened={historyOpen}
          onClose={() => setHistoryOpen(false)}
          source={{ kind: "file", file: file.handle }}
          name={file.name}
          repertoire={file.metadata.type === "repertoire"}
          copyDestination={(version) => ({
            kind: "file",
            workspace,
            parent: parentFolderOf(files.data ?? [], fileWorkspaceKey(file.handle), workspace),
            name: t("VersionHistory.CopyName", {
              defaultValue: "{{name}} (version {{date}})",
              name: file.name,
              date: versionNameStamp(version.createdAt),
            }),
            metadata: file.metadata,
          })}
          onChanged={async () => {
            await files.refresh();
          }}
        />
      )}
      {/* The card fills the column down to the window's bottom edge and splits that height
              between its game list and preview. A fixed height left a wide, short window's list
              two rows high; the floor keeps a 200% font scale usable, where the page scrolls. */}
      <Box flex={1} mih={FILE_CARD_MIN_HEIGHT} miw={0} maw="100%">
        <FileCard key={`file:${fileWorkspaceKey(file.handle)}`} selected={file} actions={actions} />
      </Box>
    </Stack>
  );
}
