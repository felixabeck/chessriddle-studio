import { libraryButtonProps, libraryDangerButtonProps } from "@/components/library/presentation";
import ExplainedAction from "@/components/library/ExplainedAction";
import { versionNameStamp } from "@/components/library/versionTime";
import VersionHistoryModal from "@/components/library/VersionHistoryModal";

import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { Box, Button, Center, Group, Stack, Text } from "@mantine/core";
import { useStore } from "jotai";
import { FileOutput, FolderSymlink, History, Pencil, Trash2 } from "lucide-react";
import { useState } from "react";
import { tabsAtom } from "@/state/atoms";
import { useTranslation } from "react-i18next";
import { exportLibraryFile } from "./exportLibraryFile";
import { parentFolderOf } from "./file";
import { FolderOverview } from "./FolderOverview";
import FileCard from "./FileCard";
import type { FileWorkspace } from "./useFileWorkspace";

const FILE_CARD_MIN_HEIGHT = "32rem";
const ACTION_ICON_SIZE = "0.875rem";
const EMPTY_PANE_MIN_HEIGHT = "12rem";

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
              variant="default"
              leftSection={<Pencil size={ACTION_ICON_SIZE} aria-hidden />}
              onClick={() => {
                files.rename();
              }}
            >
              {t("Files.Rename", { defaultValue: "Rename" })}
            </Button>
            <ExplainedAction explanation={t("Files.Move.Desc")}>
              <Button
                size="xs"
                {...libraryButtonProps}
                variant="default"
                leftSection={<FolderSymlink size={ACTION_ICON_SIZE} aria-hidden />}
                onClick={() => {
                  files.requestMove(selected);
                }}
              >
                {t("Files.Move", { defaultValue: "Move" })}
              </Button>
            </ExplainedAction>
            {!files.linkedCollection && (
              <ExplainedAction explanation={t("Files.ExportPGN.Desc")}>
                <Button
                  size="xs"
                  {...libraryButtonProps}
                  variant="default"
                  leftSection={<FileOutput size={ACTION_ICON_SIZE} aria-hidden />}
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
              </ExplainedAction>
            )}
            <ExplainedAction explanation={t("VersionHistory.Open.FileDesc")}>
              <Button
                size="xs"
                {...libraryButtonProps}
                variant="default"
                leftSection={<History size={ACTION_ICON_SIZE} aria-hidden />}
                onClick={() => setHistoryOpen(true)}
              >
                {t("VersionHistory.Open", { defaultValue: "Version history" })}
              </Button>
            </ExplainedAction>
            {/* Always the last button of the row, at its right end. */}
            <ExplainedAction explanation={t("Files.Delete.Desc")}>
              <Button
                size="xs"
                {...libraryDangerButtonProps}
                ml="auto"
                leftSection={<Trash2 size={ACTION_ICON_SIZE} aria-hidden />}
                onClick={() => files.setDeleteTarget(selected)}
              >
                {t("Common.Delete")}
              </Button>
            </ExplainedAction>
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
        <FolderOverview folder={selected} />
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
