import { Button, Group, Loader, Paper, Stack, Text, TextInput } from "@mantine/core";
import { X } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { BoardOrientation, CoachError, DocumentPicture } from "@/bindings";
import { MiniBoard } from "@/components/common/MiniBoard";
import { useImportPictureErrorMessages } from "@/components/settings/coach/useCoachErrorMessages";
import {
  acceptedPictureRead,
  type ImportProposal,
  type ImportRun,
  picturesToRead,
  type ReadAll,
  readablePicture,
  type ReadAllStop,
} from "@/state/noteImport";
import { validateLessonPosition } from "@/utils/coach/notebook";
import classes from "./CoachPage.module.css";
import { LessonBoardPreview } from "./LessonBoardPreview";
import { formatNotebookFieldError } from "./NotebookEntryDialog";
import { PictureThumbnail } from "./PictureThumbnail";
import { sideToMoveOf } from "./SideToMoveControl";

/**
 * What the review needs to read the positions of the document's pictures (plan 5c, V3). The dialog
 * owns the reads: one at a time per window, a read counting as running until its command has
 * settled, also after Stop.
 */
export type ReviewPictureReads = {
  /** The provider of the import's connection, named on every button that sends a picture. */
  provider: string;
  /** The proposal whose picture is being read, until its command has settled. */
  reading: { id: number; stopping: boolean } | null;
  /** True while any read of this window has not settled, or the review is saving. */
  held: boolean;
  readAll: ReadAll | null;
  readAllEnd: ReadAllStop | null;
  onRead: (id: number) => void;
  onReadAll: () => void;
  onStop: () => void;
  onEdit: (id: number, patch: { fen?: string; orientation?: BoardOrientation }) => void;
  onUse: (id: number) => void;
  onUseAll: () => void;
  onNoPosition: (id: number) => void;
  onRemovePosition: (id: number) => void;
};

/** The review's line for the pictures: "Read all" with its progress and how it ended, "Use all". */
export function PicturesBar({ run, reads }: { run: ImportRun; reads: ReviewPictureReads }) {
  const { t } = useTranslation();
  const errors = useImportPictureErrorMessages();
  const toRead = picturesToRead(run).length;
  const shown = run.proposals.filter((proposal) => proposal.read?.status === "read");
  const accepted = shown.filter((proposal) => acceptedPictureRead(proposal) !== null).length;
  const pictured = run.proposals.some((proposal) => readablePicture(run, proposal) !== null);
  if (!pictured) return null;
  const { readAll, readAllEnd } = reads;
  return (
    <Paper variant="inset" withBorder radius="lg" p="sm" data-testid="note-import-pictures-bar">
      <Stack gap="xs">
        <Text size="sm">{t("Coach.Import.Picture.Intro")}</Text>
        {readAll ? (
          <Group gap="xs" wrap="wrap" role="status" data-testid="note-import-read-all-progress">
            <Loader size="xs" aria-hidden />
            <Text size="sm">
              {t("Coach.Import.Picture.ReadAllProgress", {
                number: Math.min(readAll.attempted.length + 1, readAll.total),
                total: readAll.total,
              })}
            </Text>
            <Button
              size="compact-sm"
              variant="default"
              onClick={reads.onStop}
              disabled={reads.reading?.stopping ?? false}
              data-testid="note-import-read-all-stop"
            >
              {t("Common.Stop")}
            </Button>
          </Group>
        ) : (
          (toRead > 0 || shown.length > 0) && (
            <Group gap="xs" wrap="wrap">
              {toRead > 0 && (
                <Button
                  size="xs"
                  variant="default"
                  disabled={reads.held}
                  onClick={reads.onReadAll}
                  data-testid="note-import-read-all"
                >
                  {t("Coach.Import.Picture.ReadAll", { number: toRead, provider: reads.provider })}
                </Button>
              )}
              {shown.length > 0 && (
                <Button
                  size="xs"
                  variant="default"
                  disabled={accepted === 0}
                  onClick={reads.onUseAll}
                  data-testid="note-import-use-all"
                >
                  {t("Coach.Import.Picture.UseAll")}
                </Button>
              )}
            </Group>
          )
        )}
        {readAllEnd && (
          <Text
            size="sm"
            c={readAllEnd.reason === "stopped" ? "dimmed" : "danger"}
            role={readAllEnd.reason === "stopped" ? "status" : "alert"}
            data-testid="note-import-read-all-end"
          >
            {readAllEndText(t, errors, readAllEnd)}
          </Text>
        )}
      </Stack>
    </Paper>
  );
}

function readAllEndText(
  t: ReturnType<typeof useTranslation>["t"],
  errors: Record<CoachError, string>,
  end: ReadAllStop,
): string {
  switch (end.reason) {
    case "stopped":
      return t("Coach.Import.Picture.ReadAllStopped");
    case "failures":
      return t("Coach.Import.Picture.ReadAllFailures", { error: errors[end.error] });
    case "error":
      return t("Coach.Import.Picture.ReadAllError", { error: errors[end.error] });
  }
}

/**
 * The document's picture a proposal speaks about (plan 5c, V2, V3): small, to open larger, with
 * "Read the position with <provider>"; a read position beside it on a small board with its field,
 * orientation and side to move; or the confirmed position. A picture that is not readable says so.
 */
export function ProposalPicture({
  proposal,
  number,
  picture,
  reads,
}: {
  proposal: ImportProposal;
  number: number;
  picture: DocumentPicture;
  reads: ReviewPictureReads;
}) {
  const { t } = useTranslation();
  const errors = useImportPictureErrorMessages();
  const [large, setLarge] = useState(false);
  const alt = t("Coach.Import.Picture.Alt", { number });
  if (picture.status !== "readable") {
    return (
      <Text size="sm" c="dimmed" data-testid="note-import-picture-not-readable">
        {t("Coach.Import.Picture.NotReadable", { number })}
      </Text>
    );
  }
  const thumbnail = (
    <PictureThumbnail
      src={picture.dataUrl}
      alt={alt}
      showLargerLabel={t("Coach.Notebook.Picture.ShowLarger")}
      open={large}
      onOpenChange={setLarge}
      thumbnailTestId="note-import-picture-thumbnail"
      largeTestId="note-import-picture-large"
    />
  );
  const { read, position } = proposal;
  const readingThis = reads.reading?.id === proposal.id;

  if (position) {
    if (proposal.kind !== "lesson") {
      return (
        <Stack gap="xs" data-testid="note-import-picture">
          <div className={classes.notebookDialogPreviewRow}>{thumbnail}</div>
          <Text size="sm" c="dimmed" data-testid="note-import-position-needs-lesson">
            {t("Coach.Import.Picture.PositionNeedsLesson")}
          </Text>
        </Stack>
      );
    }
    const validation = validateLessonPosition(position.fen);
    return (
      <Stack gap="xs" data-testid="note-import-picture">
        <div className={classes.notebookDialogPreviewRow}>
          {validation.status === "ok" && (
            <div
              className={classes.notebookDialogPreviewBoard}
              data-testid="note-import-position-board"
            >
              <MiniBoard
                fen={validation.fen}
                orientation={position.orientation}
                turnColor={validation.position.turn}
                check={validation.position.isCheck()}
              />
            </div>
          )}
          {thumbnail}
        </div>
        <Group gap="xs" wrap="wrap">
          <Text size="sm" data-testid="note-import-position-confirmed">
            {t("Coach.Import.Picture.Confirmed")}
          </Text>
          <Button
            size="compact-sm"
            variant="subtle"
            color="gray"
            leftSection={<X size="0.875rem" aria-hidden />}
            onClick={() => reads.onRemovePosition(proposal.id)}
            data-testid="note-import-position-remove"
          >
            {t("Coach.Import.Picture.RemovePosition")}
          </Button>
        </Group>
      </Stack>
    );
  }

  if (read?.status === "read") {
    const validation = validateLessonPosition(read.fen);
    // The orientation, like the side to move, can be changed while the field holds a FEN at all.
    const parsed = sideToMoveOf(read.fen) !== null;
    return (
      <Stack gap="xs" data-testid="note-import-picture">
        <div className={classes.notebookDialogPreviewRow}>
          <LessonBoardPreview
            fen={read.fen}
            validation={validation}
            orientation={read.orientation}
            onFenChange={(fen) => reads.onEdit(proposal.id, { fen })}
            flip={{
              onFlip: () =>
                reads.onEdit(proposal.id, {
                  orientation: read.orientation === "white" ? "black" : "white",
                }),
              disabled: !parsed,
            }}
            sideToMoveDisabled={false}
            testIdPrefix="note-import-read"
          />
          {thumbnail}
        </div>
        <TextInput
          label={t("Coach.Notebook.Dialog.PositionLabel")}
          value={read.fen}
          onChange={(event) => reads.onEdit(proposal.id, { fen: event.currentTarget.value })}
          error={
            validation.status === "error"
              ? formatNotebookFieldError(t, validation.error)
              : undefined
          }
          data-testid="note-import-read-fen"
        />
        <Group gap="xs" wrap="wrap">
          <Button
            size="xs"
            disabled={validation.status !== "ok"}
            onClick={() => reads.onUse(proposal.id)}
            data-testid="note-import-read-use"
          >
            {t("Coach.Import.Picture.Use")}
          </Button>
          <Button
            size="xs"
            variant="subtle"
            color="gray"
            onClick={() => reads.onNoPosition(proposal.id)}
            data-testid="note-import-read-no-position"
          >
            {t("Coach.Import.Picture.NoPosition")}
          </Button>
        </Group>
      </Stack>
    );
  }

  return (
    <Stack gap="xs" data-testid="note-import-picture">
      <div className={classes.notebookDialogPreviewRow}>{thumbnail}</div>
      {readingThis ? (
        <Group gap="xs" wrap="wrap" role="status" data-testid="note-import-picture-reading">
          <Loader size="xs" aria-hidden />
          <Text size="sm">{t("Coach.Notebook.Picture.Reading")}</Text>
          {!reads.readAll && (
            <Button
              size="compact-sm"
              variant="default"
              onClick={reads.onStop}
              disabled={reads.reading?.stopping ?? false}
              data-testid="note-import-picture-stop"
            >
              {t("Common.Stop")}
            </Button>
          )}
        </Group>
      ) : read?.status === "failed" ? (
        <Group gap="xs" wrap="wrap" data-testid="note-import-picture-failed">
          <Text size="sm" c="danger" role="alert">
            {errors[read.error]}
          </Text>
          <Button
            size="compact-sm"
            variant="subtle"
            disabled={reads.held}
            onClick={() => reads.onRead(proposal.id)}
            data-testid="note-import-picture-retry"
          >
            {t("Coach.Notebook.Picture.TryAgain")}
          </Button>
        </Group>
      ) : (
        <Group gap="xs" wrap="wrap">
          {read?.status === "noBoard" && (
            <Text size="sm" role="status" data-testid="note-import-picture-no-board">
              {t("Coach.Notebook.Picture.NoBoard")}
            </Text>
          )}
          <Button
            size="xs"
            variant="default"
            disabled={reads.held}
            onClick={() => reads.onRead(proposal.id)}
            data-testid="note-import-picture-read"
          >
            {t("Coach.Import.Picture.Read", { provider: reads.provider })}
          </Button>
        </Group>
      )}
    </Stack>
  );
}
