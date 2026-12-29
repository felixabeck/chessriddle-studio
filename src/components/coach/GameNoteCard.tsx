import { Badge, Button, Card, Group, Stack, Text, Title } from "@mantine/core";
import { ChevronDown, ChevronUp, Eye, EyeOff, Pencil, ScanSearch, Trash2 } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { openControlProps } from "@/utils/openGesture";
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
  onOpenTakeaway: (note: GameNote, takeaway: GameNoteTakeaway, background: boolean) => void;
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
              {...openControlProps(
                () => onOpenTakeaway(note, takeaway, false),
                () => onOpenTakeaway(note, takeaway, true),
              )}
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

/** The element id of a game note's card, so the tally can bring it into view. */
export function gameNoteCardId(analysisKey: string): string {
  return `game-note-${analysisKey}`;
}

/** The conclusion lines a collapsed note shows; `.gameNoteConclusion[data-clamped]` matches. */
const COLLAPSED_CONCLUSION_LINES = 2;

/**
 * Whether the conclusion runs longer than a collapsed note shows, measured open or collapsed and
 * kept current as the card's width changes. Where no line height can be read (no layout), it
 * falls back to whether the box cuts its content.
 */
function useLongerThanCollapsed(content: string, expanded: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const [longer, setLonger] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) {
      // No conclusion is shown.
      setLonger(false);
      return;
    }
    const measure = () => {
      const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight);
      setLonger(
        Number.isFinite(lineHeight) && lineHeight > 0
          ? element.scrollHeight > COLLAPSED_CONCLUSION_LINES * lineHeight + 1
          : element.scrollHeight > element.clientHeight + 1,
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [content, expanded]);
  return { ref, longer };
}

/** The takeaways of a note counted by kind of mistake, in the order the kinds first appear. */
function countTakeawayKinds(
  note: GameNote,
  categoriesById: ReadonlyMap<string, string>,
  noKindLabel: string,
): { key: string; name: string; count: number }[] {
  const counts = new Map<string, { key: string; name: string; count: number }>();
  for (const takeaway of note.takeaways) {
    const name = takeaway.categoryId ? categoriesById.get(takeaway.categoryId) : undefined;
    const key = name !== undefined && takeaway.categoryId ? takeaway.categoryId : "";
    const entry = counts.get(key);
    if (entry) {
      entry.count += 1;
    } else {
      counts.set(key, { key, name: name ?? noKindLabel, count: 1 });
    }
  }
  return [...counts.values()];
}

export function GameNoteCard({
  note,
  categoriesById,
  pending,
  expanded,
  onToggleExpanded,
  onOpenGame,
  onOpenTakeaway,
  onEdit,
  onRequestDelete,
}: {
  note: GameNote;
  categoriesById: ReadonlyMap<string, string>;
  pending: boolean;
  /** Collapsed, the card shows the conclusion's first lines and its takeaways counted by kind. */
  expanded: boolean;
  onToggleExpanded: (note: GameNote) => void;
  /** `background`: in a tab behind the shown one. */
  onOpenGame: (note: GameNote, background: boolean) => void;
  onOpenTakeaway: (note: GameNote, takeaway: GameNoteTakeaway, background: boolean) => void;
  onEdit: (note: GameNote) => void;
  onRequestDelete: (note: GameNote) => void;
}) {
  const { t } = useTranslation();

  const canOpenGame = useMemo(() => buildGameNoteAnalysisTree(note) !== null, [note]);

  const metaLine = [note.date, note.result, note.event].filter(Boolean).join(" · ");
  const hasConclusion = note.conclusion.trim().length > 0;
  const conclusionLength = useLongerThanCollapsed(note.conclusion, expanded);
  const kindCounts = useMemo(
    () => countTakeawayKinds(note, categoriesById, t("Coach.Notebook.GameNote.NoCategory")),
    [categoriesById, note, t],
  );
  const canExpand = note.takeaways.length > 0 || conclusionLength.longer;

  return (
    <Card
      withBorder
      radius="lg"
      padding="md"
      className={classes.card}
      id={gameNoteCardId(note.analysisKey)}
      tabIndex={-1}
      data-expanded={expanded || undefined}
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
                {...openControlProps(
                  () => onOpenGame(note, false),
                  () => onOpenGame(note, true),
                )}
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

        {hasConclusion && (
          <div
            ref={conclusionLength.ref}
            className={classes.gameNoteConclusion}
            data-clamped={expanded ? undefined : true}
            data-testid={`game-note-conclusion-${note.analysisKey}`}
          >
            <PlainMarkupBody body={note.conclusion} className={classes.notebookCardBody} />
          </div>
        )}

        {note.principleMarks.length > 0 && (
          <Group gap="xs" wrap="wrap" data-testid={`game-note-marks-${note.analysisKey}`}>
            {note.principleMarks.map((mark) => (
              // The principle's title, then Kept or Broken as its own coloured mark.
              <span
                key={mark.principleId}
                className={classes.noteChip}
                data-testid={`game-note-mark-${note.analysisKey}-${mark.principleId}`}
              >
                <span className={classes.noteChipLabel}>{mark.principleTitle}</span>
                <span className={classes.noteChipValue} data-kept={mark.kept}>
                  {mark.kept
                    ? t("Coach.Notebook.GameNote.Kept")
                    : t("Coach.Notebook.GameNote.Broken")}
                </span>
              </span>
            ))}
          </Group>
        )}

        {(!expanded && kindCounts.length > 0) || canExpand ? (
          <div className={classes.gameNoteFooter}>
            {!expanded && kindCounts.length > 0 && (
              <Group gap="xs" wrap="wrap" data-testid={`game-note-kinds-${note.analysisKey}`}>
                {kindCounts.map((kind) => (
                  <span key={kind.key} className={classes.noteChip}>
                    <span className={classes.noteChipLabel}>{kind.name}</span>
                    <span className={classes.noteChipValue} data-count>
                      {kind.count}
                    </span>
                  </span>
                ))}
              </Group>
            )}
            {canExpand && (
              <Button
                size="compact-sm"
                variant="subtle"
                className={classes.pushEnd}
                rightSection={
                  expanded ? (
                    <ChevronUp size="0.875rem" strokeWidth={2} aria-hidden />
                  ) : (
                    <ChevronDown size="0.875rem" strokeWidth={2} aria-hidden />
                  )
                }
                aria-expanded={expanded}
                aria-controls={gameNoteCardId(note.analysisKey)}
                onClick={() => onToggleExpanded(note)}
                data-testid={`game-note-toggle-${note.analysisKey}`}
              >
                {expanded
                  ? t("Coach.Notebook.GameNote.ShowLess")
                  : note.takeaways.length > 0
                    ? t("Coach.Notebook.GameNote.ShowTakeaways", { count: note.takeaways.length })
                    : t("Coach.Notebook.GameNote.ShowMore")}
              </Button>
            )}
          </div>
        ) : null}

        {expanded && note.takeaways.length > 0 && (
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
