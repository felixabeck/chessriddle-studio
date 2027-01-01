import { wrappingButton } from "@/components/common/wrappingButton";
import { Badge, Button } from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";
import { useSetAtom } from "jotai";
import { Target } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { LibraryRow } from "@/components/library/libraryData";
import {
  duePracticeChapterOf,
  useLibraryDueCounts,
} from "@/components/library/useLibraryDueCounts";
import { useOpenTabLaunch, useOpeningsRun } from "@/components/panels/practice/useOpeningsRun";
import { chapterCards, type ChapterScope } from "@/components/panels/practice/trainingScope";
import { tabsAtom } from "@/state/atoms";
import { formatNumber } from "@/utils/format";
import { openFile } from "@/utils/openFile";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { runTabCreation } from "@/utils/tabs";
import type { FileMetadata } from "./file";
import { notifyUnlessCancelled } from "./notifyError";

function repertoireRow(file: FileMetadata): Extract<LibraryRow, { kind: "file" }> {
  return {
    kind: "file",
    key: fileWorkspaceKey(file.handle),
    name: file.name,
    // Library rows count milliseconds, file metadata native Unix seconds.
    modified: file.lastModified * 1000,
    file,
  };
}

/**
 * Opens a repertoire with its Practice panel shown, which says why a run had nothing to train: a
 * chapter's tab, or the tree tab without a chapter.
 */
function useOpenPractice() {
  const { t } = useTranslation();
  const setTabs = useSetAtom(tabsAtom);
  const navigate = useNavigate();
  return (file: FileMetadata, chapter: number | undefined, signal: AbortSignal) =>
    runTabCreation({
      create: () =>
        openFile(file, setTabs, {
          ...(chapter !== undefined ? { gameNumber: chapter } : {}),
          panel: "practice",
          signal,
        }),
      onSuccess: async () => {
        if (!signal.aborted) await navigate({ to: "/" });
      },
      onError: (error: unknown) => {
        if (!signal.aborted) notifyUnlessCancelled(t("Common.Error"), error);
      },
    });
}

/**
 * Starts a timed run over one chapter of a repertoire, or one section, for the minutes last chosen
 * under Train openings. With nothing to train (paused, or without moves of the player's) the
 * chapter opens with its Practice panel instead.
 */
export function useChapterTraining(file: FileMetadata) {
  const run = useOpeningsRun(useOpenTabLaunch());
  const openPractice = useOpenPractice();
  return (scope: ChapterScope) =>
    run.start(
      [{ key: fileWorkspaceKey(file.handle), metadata: file, picked: chapterCards(scope) }],
      { onNothing: async (signal) => void (await openPractice(file, scope.index, signal)) },
    );
}

/**
 * What Library repertoires have to train and the timed run that trains them, for the minutes last
 * chosen under Train openings. A single file with nothing to run (everything answered for now, wholly paused,
 * or unreadable) opens with its Practice panel instead, which says why.
 */
export function useRepertoireTraining(files: readonly FileMetadata[]) {
  const openTab = useOpenPractice();
  const due = useLibraryDueCounts(files.map(repertoireRow));
  const run = useOpeningsRun(useOpenTabLaunch());

  // Where the cards to train are (`duePracticeChapterOf`), with Practice shown.
  const openPractice = async (file: FileMetadata, signal: AbortSignal) => {
    const chapter = await duePracticeChapterOf(file, due.decks.get(fileWorkspaceKey(file.handle)));
    if (signal.aborted) return;
    await openTab(file, chapter, signal);
  };
  const runFiles = (trained: readonly FileMetadata[]) =>
    trained.map((file) => ({ key: fileWorkspaceKey(file.handle), metadata: file }));

  return {
    due,
    preparing: run.preparing,
    hint: run.hint,
    trainFile: (file: FileMetadata) =>
      run.start(runFiles([file]), { onNothing: (signal) => openPractice(file, signal) }),
    trainAll: () => run.start(runFiles(files)),
  };
}

/** "Train" beside Open chapter on a repertoire's page, with the positions to train now. */
export function TrainRepertoireButton({
  file,
  fullWidth,
}: {
  file: FileMetadata;
  fullWidth: boolean;
}) {
  const { t, i18n } = useTranslation();
  const training = useRepertoireTraining([file]);
  const { total } = training.due;
  return (
    <Button
      variant="light"
      leftSection={<Target size="1.2rem" aria-hidden />}
      rightSection={
        total > 0 ? (
          <Badge
            size="sm"
            color="gold"
            aria-label={t("Home.DuePractice.Positions", { count: total })}
          >
            {formatNumber(total, i18n.language)}
          </Badge>
        ) : undefined
      }
      disabled={training.preparing || file.numGames === 0}
      data-tooltip={training.hint}
      aria-busy={training.preparing}
      onClick={() => void training.trainFile(file)}
      miw={0}
      maw="100%"
      fullWidth={fullWidth}
      className={fullWidth ? "wrap-button" : undefined}
      styles={{ ...wrappingButton, root: { ...wrappingButton.root, flexShrink: 0 } }}
      data-train-repertoire
    >
      {t("Files.Folder.Train")}
    </Button>
  );
}
