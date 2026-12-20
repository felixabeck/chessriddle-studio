import { Button, Group, Stack, Text } from "@mantine/core";
import type { TFunction } from "i18next";
import { useNavigate } from "@tanstack/react-router";
import { useSetAtom } from "jotai";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useGameOpen } from "@/components/common/gameOpen";
import type { LibraryRow } from "@/components/library/libraryData";
import { libraryButtonProps } from "@/components/library/presentation";
import {
  duePracticeChapterOf,
  dueTotalLabel,
  useLibraryDueCounts,
} from "@/components/library/useLibraryDueCounts";
import { TrainingPauseText } from "@/components/library/TrainingPauseText";
import { tabsAtom } from "@/state/atoms";
import { openFile } from "@/utils/openFile";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { runTabCreation } from "@/utils/tabs";
import CombineRepertoireModal from "../tabs/CombineRepertoireModal";
import type { Directory, Entry, FileMetadata } from "./file";
import { notifyUnlessCancelled } from "./notifyError";

/** Combining one file would only copy it, so Combine is offered from two repertoire files on. */
const MIN_COMBINE_FILES = 2;
/** Below this width a practice row's name and count take the line, and Train goes below. */
const ROW_TEXT_MIN_WIDTH = "8rem";

/**
 * The readable repertoire files directly in a folder (not in its subfolders), in Library order:
 * the ones that can be practised or combined. A file that could not be read is left out.
 */
function readableRepertoireFilesIn(entries: readonly Entry[]): FileMetadata[] {
  return entries.filter(
    (entry): entry is FileMetadata =>
      entry.type === "file" && entry.metadata.type === "repertoire" && !entry.readError,
  );
}

/**
 * "Combine into one repertoire…" for the repertoire files directly in a folder, or in the Library
 * root (`parent` null), with a line saying what it makes and its dialog; nothing with fewer than
 * two readable repertoire files.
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
  const repertoires = readableRepertoireFilesIn(entries);
  return (
    <>
      {repertoires.length >= MIN_COMBINE_FILES && (
        <Stack gap={4} align="center" miw={0}>
          <Button
            size="xs"
            {...libraryButtonProps}
            variant="default"
            onClick={() => setFiles(repertoires)}
          >
            {t("Repertoire.Combine.Action")}
          </Button>
          <Text c="dimmed" size="xs" ta="center" maw="28rem">
            {t("Repertoire.Combine.Hint")}
          </Text>
        </Stack>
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

/**
 * What lies directly in a folder: its repertoire files (readable or not) with their chapters, the
 * other files with their games, subfolders, and entries that could not be read at all.
 */
function folderSummary(t: TFunction, children: readonly Entry[]) {
  const files = children.filter((entry): entry is FileMetadata => entry.type === "file");
  const unreadable = children.filter((entry) => entry.type === "unreadable").length;
  const repertoires = files.filter((file) => file.metadata.type === "repertoire");
  const others = files.filter((file) => file.metadata.type !== "repertoire");
  const folders = children.filter((entry) => entry.type === "directory").length;
  const chapters = repertoires.reduce((sum, file) => sum + file.numGames, 0);
  const games = others.reduce((sum, file) => sum + file.numGames, 0);
  const parts: string[] = [];
  if (repertoires.length > 0)
    parts.push(
      t("Files.Folder.Repertoires", { count: repertoires.length }),
      t("Files.Folder.Chapters", { count: chapters }),
    );
  if (others.length > 0)
    parts.push(
      repertoires.length > 0
        ? t("Files.Folder.OtherFiles", { count: others.length })
        : t("Files.Folder.Files", { count: others.length }),
      t("Files.Folder.Games", { count: games }),
    );
  if (folders > 0) parts.push(t("Files.Folder.Folders", { count: folders }));
  if (unreadable > 0) parts.push(t("Files.Folder.Unreadable", { count: unreadable }));
  return parts.length > 0 ? parts.join(" · ") : t("Files.Folder.Empty");
}

/** Due practice of the folder's own repertoire files, each with a way to train it. */
function FolderPractice({ repertoires }: { repertoires: readonly FileMetadata[] }) {
  const { t } = useTranslation();
  const setTabs = useSetAtom(tabsAtom);
  const navigate = useNavigate();
  const rows: Extract<LibraryRow, { kind: "file" }>[] = repertoires.map((file) => ({
    kind: "file",
    key: fileWorkspaceKey(file.handle),
    name: file.name,
    // Library rows count milliseconds, file metadata native Unix seconds.
    modified: file.lastModified * 1000,
    file,
  }));
  const due = useLibraryDueCounts(rows);
  const fileOf = new Map(repertoires.map((file) => [fileWorkspaceKey(file.handle), file]));
  const reportError = (error: unknown) => notifyUnlessCancelled(t("Common.Error"), error);
  // Like Home's due row: the chapter where the due cards are, else the tree tab, practice shown.
  const practiceOpen = useGameOpen(async (file: FileMetadata) => {
    const chapter = await duePracticeChapterOf(file, due.decks.get(fileWorkspaceKey(file.handle)));
    await runTabCreation({
      create: () =>
        openFile(file, setTabs, {
          ...(chapter !== undefined ? { gameNumber: chapter } : {}),
          panel: "practice",
        }),
      onSuccess: () => navigate({ to: "/" }),
      onError: reportError,
    });
  }, reportError);
  const dueRepertoires = due.rows.filter((row) => row.count !== null && row.count > 0).length;
  // Loading only while decks are still being read: a deck that failed is final, and the total
  // then says it is incomplete instead (as Home's due list does).
  const loading = due.total === 0 && due.discoveryPending;
  return (
    <Stack gap="xs" w="100%" maw="32rem" miw={0}>
      <Group gap="xs" justify="space-between" wrap="wrap" miw={0}>
        <Text fw={600} size="sm">
          {t("Files.Folder.Practice")}
        </Text>
        <Text c="dimmed" size="sm" role="status">
          {loading
            ? t("Common.Loading")
            : due.total > 0
              ? dueTotalLabel(t, due.total, dueRepertoires)
              : t("Home.DuePractice.NothingDue")}
          {!loading && due.incomplete && <> · {t("Home.DuePractice.Incomplete")}</>}
        </Text>
      </Group>
      {due.rows.map((row) => {
        const file = fileOf.get(row.file.key);
        if (!file) return null;
        return (
          <Group key={row.file.key} gap="xs" wrap="wrap" miw={0}>
            {/* Name over count; where they and Train do not fit on one line (a narrow pane or a
                large font), Train moves below them, and the name wraps rather than being cut. */}
            <Stack gap={0} miw={0} style={{ flex: `1 1 ${ROW_TEXT_MIN_WIDTH}` }}>
              <Group gap="xs" wrap="wrap" miw={0}>
                <Text size="sm" miw={0} className="wrap-anywhere">
                  {row.file.name}
                </Text>
                <TrainingPauseText state={row.pauseState} />
              </Group>
              {/* A wholly paused repertoire says Paused beside its name, never Nothing due. */}
              {row.pauseState !== "all" && (
                <Text c="dimmed" size="xs">
                  {row.failed
                    ? t("Home.DuePractice.LoadFailed")
                    : row.count === null
                      ? t("Common.Loading")
                      : row.count > 0
                        ? t("Home.DuePractice.Positions", { count: row.count })
                        : t("Home.DuePractice.NothingDue")}
                </Text>
              )}
            </Stack>
            <Button
              size="xs"
              {...libraryButtonProps}
              variant="light"
              disabled={practiceOpen.pending}
              aria-label={t("Files.Folder.TrainFile", { name: row.file.name })}
              onClick={() => void practiceOpen.activate(file)}
              style={{ flexShrink: 0 }}
            >
              {t("Files.Folder.Train")}
            </Button>
          </Group>
        );
      })}
    </Stack>
  );
}

/** The Library's detail pane for a folder: what it holds, due practice and Combine. */
export function FolderOverview({ folder }: { folder: Directory }) {
  const { t } = useTranslation();
  const repertoires = readableRepertoireFilesIn(folder.children);
  return (
    <Stack align="center" gap="lg" py="xl" px="md" miw={0} data-folder-detail>
      <Stack align="center" gap={4} miw={0}>
        <Text fw={600} size="lg" ta="center" miw={0} className="wrap-anywhere">
          {folder.name}
        </Text>
        <Text c="dimmed" size="sm" ta="center">
          {folderSummary(t, folder.children)}
        </Text>
      </Stack>
      {repertoires.length > 0 && <FolderPractice repertoires={repertoires} />}
      <CombineRepertoireButton
        entries={folder.children}
        parent={folder.handle}
        folderName={folder.name}
      />
    </Stack>
  );
}
