import { libraryButtonProps, libraryDangerButtonProps } from "@/components/library/presentation";
import { versionNameStamp } from "@/components/library/versionTime";
import VersionHistoryModal from "@/components/library/VersionHistoryModal";

import { formatNumber } from "@/utils/format";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { Box, Button, Center, Group, Stack, Text } from "@mantine/core";
import { useStore } from "jotai";
import { useState } from "react";
import { tabsAtom } from "@/state/atoms";
import CombineRepertoireModal from "../tabs/CombineRepertoireModal";
import { useTranslation } from "react-i18next";
import { exportLibraryFile } from "./exportLibraryFile";
import { type Entry, type FileMetadata, parentFolderOf } from "./file";
import FileCard from "./FileCard";
import type { FileWorkspace } from "./useFileWorkspace";

const FILE_CARD_MIN_HEIGHT = "32rem";

/** The repertoire files directly in a folder (not in its subfolders), in Library order. */
function repertoireFilesIn(entries: readonly Entry[]): FileMetadata[] {
  return entries.filter(
    (entry): entry is FileMetadata =>
      entry.type === "file" && entry.metadata.type === "repertoire" && !entry.readError,
  );
}
const EMPTY_PANE_MIN_HEIGHT = "12rem";

/**
 * "Combine into one repertoire…" for the repertoire files directly in a folder, or in the Library
 * root (`parent` null), with its dialog; nothing when there is no repertoire file.
 */
export function CombineRepertoireButton({
  entries,
  parent,
  folderName,
}: {
  entries: readonly Entry[];
  parent: FileMetadata["handle"] | null;
  folderName: string;
}) {
  const { t } = useTranslation();
  const [files, setFiles] = useState<FileMetadata[] | null>(null);
  const repertoires = repertoireFilesIn(entries);
  return (
    <>
      {repertoires.length > 0 && (
        <Button size="xs" {...libraryButtonProps} onClick={() => setFiles(repertoires)}>
          {t("Repertoire.Combine.Action")}
        </Button>
      )}
      {files && (
        <CombineRepertoireModal
          onClose={() => setFiles(null)}
          files={files}
          parent={parent}
          folderName={folderName}
        />
      )}
    </>
  );
}

export function FileWorkspaceDetail({ files }: { files: FileWorkspace }) {
  const { t } = useTranslation();
  const { selected } = files;
  const [historyOpen, setHistoryOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const store = useStore();
  const workspace = files.workspace;
  return (
    <>
      {selected?.type === "file" ? (
        <Stack gap="xs" h="100%" miw={0}>
          <Group gap="xs" wrap="wrap" miw={0}>
            <Button
              size="xs"
              {...libraryButtonProps}
              onClick={() => {
                files.rename();
              }}
            >
              {t("Files.Rename", { defaultValue: "Rename" })}
            </Button>
            <Button
              size="xs"
              {...libraryButtonProps}
              onClick={() => {
                files.requestMove(selected);
              }}
            >
              {t("Files.Move", { defaultValue: "Move" })}
            </Button>
            {!files.linkedCollection && (
              <Button
                size="xs"
                {...libraryButtonProps}
                loading={exporting}
                onClick={() =>
                  void exportLibraryFile({
                    file: selected,
                    tabs: store.get(tabsAtom),
                    t,
                    setLoading: setExporting,
                  })
                }
              >
                {t("Databases.Settings.ExportPGN")}
              </Button>
            )}
            <Button size="xs" {...libraryButtonProps} onClick={() => setHistoryOpen(true)}>
              {t("VersionHistory.Open", { defaultValue: "Version history" })}
            </Button>
            <Button
              size="xs"
              {...libraryDangerButtonProps}
              onClick={() => files.setDeleteTarget(selected)}
            >
              {t("Files.Trash", { defaultValue: "Trash" })}
            </Button>
          </Group>
          {workspace && historyOpen && (
            <VersionHistoryModal
              key={`history:${fileWorkspaceKey(selected.handle)}`}
              opened={historyOpen}
              onClose={() => setHistoryOpen(false)}
              source={{ kind: "file", file: selected.handle }}
              name={selected.name}
              repertoire={selected.metadata.type === "repertoire"}
              copyDestination={(version) => ({
                kind: "file",
                workspace,
                parent: parentFolderOf(
                  files.data ?? [],
                  fileWorkspaceKey(selected.handle),
                  workspace,
                ),
                name: t("VersionHistory.CopyName", {
                  defaultValue: "{{name}} (version {{date}})",
                  name: selected.name,
                  date: versionNameStamp(version.createdAt),
                }),
                metadata: selected.metadata,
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
            <FileCard
              key={`file:${fileWorkspaceKey(selected.handle)}`}
              selected={selected}
              omitNewGame={files.linkedCollection}
              onEditMetadata={() => {
                files.editMetadata();
              }}
            />
          </Box>
        </Stack>
      ) : selected?.type === "directory" ? (
        <Center mih={EMPTY_PANE_MIN_HEIGHT}>
          <Stack align="center" gap="xs" miw={0}>
            <Text fw={600} size="lg" miw={0}>
              {selected.name}
            </Text>
            <Text c="dimmed" size="sm">
              {t("Files.FolderEntryCount", {
                defaultValue: "Entries: {{number}}",
                number: formatNumber(selected.children.length),
              })}
            </Text>
            <CombineRepertoireButton
              entries={selected.children}
              parent={selected.handle}
              folderName={selected.name}
            />
          </Stack>
        </Center>
      ) : (
        <Center mih={EMPTY_PANE_MIN_HEIGHT}>
          <Stack align="center" gap="xs" miw={0}>
            <Text c="dimmed" ta="center" miw={0} className="wrap-anywhere">
              {t("Files.NoSelection", { defaultValue: "No file selected" })}
            </Text>
          </Stack>
        </Center>
      )}
    </>
  );
}
