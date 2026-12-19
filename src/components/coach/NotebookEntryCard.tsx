import { useAtomValue } from "jotai";
import { noteTimeClassesAtom, timeClassesSuffix } from "@/state/atoms";
import { Anchor, Badge, Button, Card, Group, Stack, Text, Title } from "@mantine/core";
import { Archive, ArchiveRestore, Pencil, ScanSearch, Target, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useFormatSan } from "@/hooks/useFormatSan";
import type { NotebookEntry } from "@/bindings";
import { PlainMarkupBody } from "@/components/assistant/guide/GuideTopicBody";
import { IconAction } from "@/components/common/IconAction";
import { MiniBoard } from "@/components/common/MiniBoard";
import {
  formatLessonLine,
  replayLessonLine,
  validateLessonPosition,
  wellFormedNoteOrigin,
} from "@/utils/coach/notebook";
import type { OpenReviewedGameResult } from "./openReviewedGame";
import { CoachAuthorBadges } from "./CoachAuthorBadges";
import { ProportionBar } from "./CoachMarks";
import classes from "./CoachPage.module.css";
import { PictureThumbnail } from "./PictureThumbnail";
import { useStoredPicture } from "./useStoredPicture";

export function NotebookEntryCard({
  entry,
  pending,
  principleCount,
  onEdit,
  onToggleFocus,
  onToggleArchived,
  onRequestDelete,
  onOpenLesson,
  onOpenOrigin,
}: {
  entry: NotebookEntry;
  pending: boolean;
  principleCount?: { kept: number; rated: number };
  onEdit: (entry: NotebookEntry) => void;
  onToggleFocus: (entry: NotebookEntry) => void;
  onToggleArchived: (entry: NotebookEntry) => void;
  onRequestDelete: (entry: NotebookEntry) => void;
  onOpenLesson?: (entry: NotebookEntry) => void;
  onOpenOrigin?: (entry: NotebookEntry) => Promise<OpenReviewedGameResult | null>;
}) {
  const { t } = useTranslation();
  const noteTimeClasses = useAtomValue(noteTimeClassesAtom);
  const formatSan = useFormatSan();
  const [originNote, setOriginNote] = useState<"notFound" | "ambiguous" | "positionMissing" | null>(
    null,
  );
  const origin = wellFormedNoteOrigin(entry);
  const originLabel = entry.originLabel?.trim() || null;

  const positionCheck = useMemo(
    () =>
      entry.kind === "lesson" && entry.positionFen
        ? validateLessonPosition(entry.positionFen)
        : null,
    [entry.kind, entry.positionFen],
  );

  const lineDisplay = useMemo(() => {
    if (entry.kind !== "lesson" || entry.lineSan.length === 0) return "";
    if (positionCheck?.status === "ok") {
      const replay = replayLessonLine(positionCheck.position, entry.lineSan);
      if (replay.ok) {
        return formatLessonLine(positionCheck.fen, entry.lineSan, formatSan);
      }
    }
    return entry.lineSan.map(formatSan).join(" ");
  }, [entry.kind, entry.lineSan, positionCheck, formatSan]);

  const hasValidBoard = positionCheck?.status === "ok";
  const entryDetails = (
    <>
      {lineDisplay && (
        <Text
          className={classes.notebookLessonLine}
          data-testid={`notebook-lesson-line-${entry.id}`}
        >
          {lineDisplay}
        </Text>
      )}
      {entry.body.trim().length > 0 && (
        <PlainMarkupBody body={entry.body} className={classes.notebookCardBody} />
      )}
    </>
  );

  return (
    <Card
      withBorder
      radius="lg"
      padding="md"
      className={classes.card}
      data-testid={`notebook-entry-card-${entry.id}`}
    >
      <Stack gap="xs">
        <div className={classes.notebookCardHeader}>
          <Stack gap={4} className={classes.notebookCardTitleBlock}>
            <Group gap="xs" align="center" wrap="wrap">
              <Title order={4} size="h5" className={classes.notebookCardTitle}>
                {entry.title}
              </Title>
              <CoachAuthorBadges
                writer={entry.writer}
                coachChanged={entry.coachChanged}
                testIdPrefix="notebook"
                id={entry.id}
              />
              {entry.archived && (
                <Badge size="sm" variant="light" color="gray">
                  {t("Coach.Notebook.Badge.Archived")}
                </Badge>
              )}
              {entry.kind === "principle" && !entry.archived && (
                // Always laid out, hidden while out of focus, so toggling focus changes no size
                // and no position on the card.
                <Badge
                  size="sm"
                  variant="filled"
                  color="gold"
                  className={classes.principleFocusBadge}
                  data-in-focus={entry.inFocus || undefined}
                  aria-hidden={!entry.inFocus || undefined}
                  data-testid={`notebook-focus-badge-${entry.id}`}
                >
                  {t("Coach.Notebook.Badge.InFocus")}
                </Badge>
              )}
            </Group>
            {origin && originLabel && (
              <div className={classes.notebookOrigin}>
                {originNote === null && onOpenOrigin ? (
                  <Anchor
                    component="button"
                    type="button"
                    size="xs"
                    className={classes.notebookOriginLink}
                    disabled={pending}
                    onClick={() => {
                      void (async () => {
                        const result = await onOpenOrigin(entry);
                        if (
                          !result ||
                          result.status === "cancelled" ||
                          result.status === "declined"
                        ) {
                          return;
                        }
                        if (result.status === "changed") {
                          setOriginNote("notFound");
                          return;
                        }
                        if (result.status === "ambiguous" || result.status === "positionMissing") {
                          setOriginNote(result.status);
                        }
                      })();
                    }}
                    data-testid={`notebook-origin-link-${entry.id}`}
                    aria-label={t("Coach.Notebook.Card.OpenOrigin", { label: originLabel })}
                  >
                    {originLabel}
                  </Anchor>
                ) : (
                  <Text
                    size="xs"
                    c="dimmed"
                    className={classes.notebookCardSource}
                    data-testid={`notebook-origin-label-${entry.id}`}
                  >
                    {originLabel}
                  </Text>
                )}
                {originNote !== null && (
                  <Text
                    size="xs"
                    c="dimmed"
                    className={classes.notebookOriginNote}
                    data-testid={`notebook-origin-note-${entry.id}`}
                  >
                    {t(
                      originNote === "notFound"
                        ? "Coach.Notebook.Card.GameNotFound"
                        : originNote === "ambiguous"
                          ? "Coach.Games.GameAmbiguous"
                          : "Coach.Notebook.Card.PositionNotInGame",
                    )}
                  </Text>
                )}
              </div>
            )}
            {entry.source && (
              <Text size="xs" c="dimmed" className={classes.notebookCardSource}>
                {t("Coach.Notebook.Card.Source", { source: entry.source })}
              </Text>
            )}
            {entry.whenToUse && (
              <Text
                size="xs"
                c="dimmed"
                className={classes.notebookCardSource}
                data-testid={`notebook-when-to-use-${entry.id}`}
              >
                {t("Coach.Notebook.Card.WhenToUse", { when: entry.whenToUse })}
              </Text>
            )}
            {entry.kind === "principle" && principleCount && principleCount.rated > 0 && (
              <div
                className={classes.principleMeter}
                data-testid={`notebook-principle-count-${entry.id}`}
              >
                <ProportionBar
                  className={classes.principleMeterBar}
                  fraction={
                    principleCount.kept > 0 ? principleCount.kept / principleCount.rated : null
                  }
                  tone="accuracy"
                  track
                />
                <span className={classes.principleMeterText}>
                  {t("Coach.Notebook.Principle.KeptCount", {
                    kept: principleCount.kept,
                    rated: principleCount.rated,
                  })}
                  {timeClassesSuffix(t, noteTimeClasses)}
                </span>
              </div>
            )}
          </Stack>

          <div className={classes.notebookCardActions}>
            {entry.kind === "principle" && !entry.archived && (
              <IconAction
                variant={entry.inFocus ? "filled" : "subtle"}
                color={entry.inFocus ? "gold" : "gray"}
                size="md"
                label={
                  entry.inFocus
                    ? t("Coach.Notebook.Action.RemoveFocus")
                    : t("Coach.Notebook.Action.PutInFocus")
                }
                pressed={entry.inFocus}
                pending={pending}
                onClick={() => onToggleFocus(entry)}
                data-testid={`notebook-focus-${entry.id}`}
              >
                <Target size="1rem" strokeWidth={2} aria-hidden />
              </IconAction>
            )}

            <IconAction
              variant="subtle"
              color="gray"
              size="md"
              label={t("Coach.Notebook.Action.Edit")}
              disabled={pending}
              onClick={() => onEdit(entry)}
              data-testid={`notebook-edit-${entry.id}`}
            >
              <Pencil size="1rem" strokeWidth={2} aria-hidden />
            </IconAction>

            <IconAction
              variant="subtle"
              color="gray"
              size="md"
              label={
                entry.archived
                  ? t("Coach.Notebook.Action.Restore")
                  : t("Coach.Notebook.Action.Archive")
              }
              pending={pending}
              onClick={() => onToggleArchived(entry)}
              data-testid={`notebook-archive-${entry.id}`}
            >
              {entry.archived ? (
                <ArchiveRestore size="1rem" strokeWidth={2} aria-hidden />
              ) : (
                <Archive size="1rem" strokeWidth={2} aria-hidden />
              )}
            </IconAction>

            <IconAction
              variant="subtle"
              color="danger"
              size="md"
              label={t("Coach.Notebook.Action.Delete")}
              disabled={pending}
              onClick={() => onRequestDelete(entry)}
              data-testid={`notebook-delete-${entry.id}`}
            >
              <Trash2 size="1rem" strokeWidth={2} aria-hidden />
            </IconAction>
          </div>
        </div>

        {hasValidBoard && positionCheck.status === "ok" ? (
          <div className={classes.notebookLessonLayout}>
            <button
              type="button"
              className={classes.notebookLessonBoardButton}
              aria-label={t("Coach.Notebook.Action.OpenInAnalysis")}
              disabled={pending}
              onClick={() => onOpenLesson?.(entry)}
              data-testid={`notebook-open-lesson-${entry.id}`}
            >
              <MiniBoard
                fen={positionCheck.fen}
                orientation={entry.orientation ?? "white"}
                turnColor={positionCheck.position.turn}
                check={positionCheck.position.isCheck()}
              />
              <Group gap={4} align="center" wrap="nowrap">
                <ScanSearch size="0.875rem" strokeWidth={2} aria-hidden />
                <Text size="xs" fw={500}>
                  {t("Coach.Notebook.Action.OpenInAnalysis")}
                </Text>
              </Group>
            </button>

            <Stack gap="xs" className={classes.notebookLessonContent}>
              {entryDetails}
            </Stack>
          </div>
        ) : entry.kind === "lesson" && entry.pictureId ? (
          <div className={classes.notebookLessonLayout}>
            <LessonCardPicture entryId={entry.id} pictureId={entry.pictureId} />
            <Stack gap="xs" className={classes.notebookLessonContent}>
              {entryDetails}
            </Stack>
          </div>
        ) : (
          entryDetails
        )}
      </Stack>
    </Card>
  );
}

/**
 * The picture of a lesson without a position, where its board would stand. It is read only once
 * the card is in view (at mount where `IntersectionObserver` is missing), through the shared
 * single-photo read, and kept while the card is mounted.
 */
function LessonCardPicture({ entryId, pictureId }: { entryId: string; pictureId: string }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement | null>(null);
  // The picture id the card has been in view for: a changed id waits until it is in view again.
  const [visibleFor, setVisibleFor] = useState<string | null>(null);
  const [largeOpen, setLargeOpen] = useState(false);

  useEffect(() => {
    const element = ref.current;
    if (!element || typeof IntersectionObserver === "undefined") {
      setVisibleFor(pictureId);
      return;
    }
    const observer = new IntersectionObserver((records) => {
      if (records.some((record) => record.isIntersecting)) {
        setVisibleFor(pictureId);
        observer.disconnect();
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [pictureId]);

  const { state, retry } = useStoredPicture(pictureId, visibleFor === pictureId);

  return (
    <div ref={ref} data-testid={`notebook-lesson-picture-${entryId}`}>
      {state.status === "ok" ? (
        <PictureThumbnail
          src={state.dataUrl}
          alt={t("Coach.Notebook.Picture.Alt")}
          showLargerLabel={t("Coach.Notebook.Picture.ShowLarger")}
          open={largeOpen}
          onOpenChange={setLargeOpen}
          thumbnailTestId={`notebook-lesson-picture-thumbnail-${entryId}`}
          largeTestId={`notebook-lesson-picture-large-${entryId}`}
        />
      ) : state.status === "missing" ? (
        <Text size="sm" c="dimmed">
          {t("Coach.Notebook.Picture.Missing")}
        </Text>
      ) : state.status === "unreadable" || state.status === "failed" ? (
        <Group gap="xs" wrap="wrap">
          <Text size="sm" c="danger">
            {t("Coach.Notebook.Picture.LoadFailed")}
          </Text>
          <Button size="compact-sm" variant="subtle" onClick={retry}>
            {t("Coach.Notebook.Picture.TryAgain")}
          </Button>
        </Group>
      ) : (
        <div
          className={classes.notebookPicturePlaceholder}
          role="status"
          aria-label={t("Coach.Notebook.Picture.Loading")}
        />
      )}
    </div>
  );
}
