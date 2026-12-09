import { Badge, Button, Card, Group, Stack, Text, Title } from "@mantine/core";
import { Eye, EyeOff, Pencil, ScanSearch, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useFormatSan } from "@/hooks/useFormatSan";
import { formatMoveLabel } from "@/utils/moveNotation";
import type { GameNote, GameNoteTakeaway } from "@/bindings";
import { PlainMarkupBody } from "@/components/assistant/guide/GuideTopicBody";
import { IconAction } from "@/components/common/IconAction";
import { MiniBoard } from "@/components/common/MiniBoard";
import { buildGameNoteAnalysisTree, validateLessonPosition } from "@/utils/coach/notebook";
import { CoachAuthorBadges } from "./CoachAuthorBadges";
import classes from "./CoachPage.module.css";

function TakeawayRow({
  note,
  takeaway,
  categoryName,
  pending,
  onOpenTakeaway,
}: {
  note: GameNote;
  takeaway: GameNoteTakeaway;
  categoryName: string | undefined;
  pending: boolean;
  onOpenTakeaway: (note: GameNote, takeaway: GameNoteTakeaway) => void;
}) {
  const { t } = useTranslation();
  const formatSan = useFormatSan();
  const [boardOpen, setBoardOpen] = useState(false);

  const positionCheck = useMemo(
    () => (takeaway.positionFen ? validateLessonPosition(takeaway.positionFen) : null),
    [takeaway.positionFen],
  );
  const hasValidPosition = positionCheck?.status === "ok";

  return (
    <div
      className={classes.gameNoteTakeaway}
      data-testid={`game-note-card-takeaway-${takeaway.id}`}
    >
      <div className={classes.gameNoteTakeawayTop}>
        <Group gap="xs" align="center" wrap="wrap">
          <Badge size="sm" variant="light" color="gray" tt="none" className={classes.tabular}>
            {takeaway.moveLabel
              ? formatMoveLabel(takeaway.moveLabel, formatSan)
              : t("Coach.Notebook.GameNote.WholeGame")}
          </Badge>
          {categoryName && (
            <Badge size="sm" variant="default" tt="none">
              {categoryName}
            </Badge>
          )}
        </Group>

        {hasValidPosition && (
          <Group gap={4} wrap="wrap">
            <Button
              size="compact-xs"
              variant="subtle"
              leftSection={
                boardOpen ? (
                  <EyeOff size="0.8rem" strokeWidth={2} aria-hidden />
                ) : (
                  <Eye size="0.8rem" strokeWidth={2} aria-hidden />
                )
              }
              onClick={() => setBoardOpen((prev) => !prev)}
              data-testid={`game-note-takeaway-toggle-board-${takeaway.id}`}
            >
              {boardOpen
                ? t("Coach.Notebook.GameNote.HideBoard")
                : t("Coach.Notebook.GameNote.ShowBoard")}
            </Button>
            <Button
              size="compact-xs"
              variant="subtle"
              leftSection={<ScanSearch size="0.8rem" strokeWidth={2} aria-hidden />}
              disabled={pending}
              onClick={() => onOpenTakeaway(note, takeaway)}
              data-testid={`game-note-takeaway-open-${takeaway.id}`}
            >
              {t("Coach.Notebook.Action.OpenInAnalysis")}
            </Button>
          </Group>
        )}
      </div>

      <Text size="sm" className={classes.gameNoteTakeawayText}>
        {takeaway.text}
      </Text>

      {hasValidPosition && boardOpen && positionCheck.status === "ok" && (
        <div
          className={classes.gameNoteTakeawayBoard}
          data-testid={`game-note-takeaway-board-${takeaway.id}`}
        >
          <MiniBoard
            fen={positionCheck.fen}
            orientation={note.orientation}
            turnColor={positionCheck.position.turn}
            check={positionCheck.position.isCheck()}
          />
        </div>
      )}
    </div>
  );
}

export function GameNoteCard({
  note,
  categoriesById,
  pending,
  onOpenGame,
  onOpenTakeaway,
  onEdit,
  onRequestDelete,
}: {
  note: GameNote;
  categoriesById: ReadonlyMap<string, string>;
  pending: boolean;
  onOpenGame: (note: GameNote) => void;
  onOpenTakeaway: (note: GameNote, takeaway: GameNoteTakeaway) => void;
  onEdit: (note: GameNote) => void;
  onRequestDelete: (note: GameNote) => void;
}) {
  const { t } = useTranslation();

  const canOpenGame = useMemo(() => buildGameNoteAnalysisTree(note) !== null, [note]);

  const metaLine = [note.date, note.result, note.event].filter(Boolean).join(" · ");

  return (
    <Card
      withBorder
      radius="lg"
      padding="md"
      className={classes.card}
      data-testid={`game-note-card-${note.analysisKey}`}
    >
      <Stack gap="xs">
        <div className={classes.notebookCardHeader}>
          <Stack gap={4} className={classes.notebookCardTitleBlock}>
            <Group gap="xs" align="center" wrap="wrap">
              <Title order={3} size="h5" className={classes.notebookCardTitle}>
                {note.white || "?"} – {note.black || "?"}
              </Title>
              <CoachAuthorBadges
                writer={note.writer}
                coachChanged={note.coachChanged}
                testIdPrefix="game-note"
                id={note.analysisKey}
              />
            </Group>
            {metaLine && (
              <Text size="xs" c="dimmed" className={classes.tabular}>
                {metaLine}
              </Text>
            )}
          </Stack>

          <div className={classes.notebookCardActions}>
            {canOpenGame && (
              <Button
                size="xs"
                variant="default"
                leftSection={<ScanSearch size="0.875rem" strokeWidth={2} aria-hidden />}
                disabled={pending}
                onClick={() => onOpenGame(note)}
                data-testid={`game-note-open-${note.analysisKey}`}
              >
                {t("Common.OpenGame")}
              </Button>
            )}
            <IconAction
              variant="subtle"
              color="gray"
              size="md"
              label={t("Coach.Notebook.Action.Edit")}
              disabled={pending}
              onClick={() => onEdit(note)}
              data-testid={`game-note-edit-${note.analysisKey}`}
            >
              <Pencil size="1rem" strokeWidth={2} aria-hidden />
            </IconAction>
            <IconAction
              variant="subtle"
              color="danger"
              size="md"
              label={t("Coach.Notebook.Action.Delete")}
              disabled={pending}
              onClick={() => onRequestDelete(note)}
              data-testid={`game-note-delete-${note.analysisKey}`}
            >
              <Trash2 size="1rem" strokeWidth={2} aria-hidden />
            </IconAction>
          </div>
        </div>

        {note.conclusion.trim().length > 0 && (
          <PlainMarkupBody body={note.conclusion} className={classes.notebookCardBody} />
        )}

        {note.principleMarks.length > 0 && (
          <Group gap="xs" wrap="wrap" data-testid={`game-note-marks-${note.analysisKey}`}>
            {note.principleMarks.map((mark) => (
              // The principle's title, then Kept or Broken as its own coloured mark.
              <span
                key={mark.principleId}
                className={classes.principleMarkChip}
                data-testid={`game-note-mark-${note.analysisKey}-${mark.principleId}`}
              >
                <span className={classes.principleMarkTitle}>{mark.principleTitle}</span>
                <span className={classes.principleMarkValue} data-kept={mark.kept}>
                  {mark.kept
                    ? t("Coach.Notebook.GameNote.Kept")
                    : t("Coach.Notebook.GameNote.Broken")}
                </span>
              </span>
            ))}
          </Group>
        )}

        {note.takeaways.length > 0 && (
          <Stack gap="xs" data-testid={`game-note-takeaways-list-${note.analysisKey}`}>
            {note.takeaways.map((takeaway) => (
              <TakeawayRow
                key={takeaway.id}
                note={note}
                takeaway={takeaway}
                categoryName={
                  takeaway.categoryId ? categoriesById.get(takeaway.categoryId) : undefined
                }
                pending={pending}
                onOpenTakeaway={onOpenTakeaway}
              />
            ))}
          </Stack>
        )}
      </Stack>
    </Card>
  );
}
