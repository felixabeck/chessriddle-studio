import { Alert, Badge, Button, Card, Divider, Group, SimpleGrid, Stack, Text } from "@mantine/core";
import AppModal from "@/components/common/AppModal";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowRight } from "lucide-react";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useFormatSan } from "@/hooks/useFormatSan";
import { formatDate, Rating, type ReviewLog } from "ts-fsrs";
import { failureSentence } from "@/components/files/notifyError";
import { normalizeError, type AppError } from "@/platform/errors";
import { formatMoveNumber } from "@/utils/format";
import { useStore } from "zustand";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { IconAction } from "@/components/common/IconAction";
import {
  firstPracticeCards,
  getCardStatus,
  inScopeCards,
  resolvePracticeCard,
} from "@/components/files/opening";
import {
  loadPracticeReviews,
  PRACTICE_LOG_PAGE_SIZE,
  type PracticeDeckValue,
  fileDeckKey,
} from "@/state/practiceStorage";
import type { RepertoireColor } from "@/state/repertoireDocument";
import { dueFrom } from "@/utils/trainingDay";
import { getBoardState, type TreeState } from "@/utils/treeReducer";

/** The positions list draws rows of this many cards. */
const POSITIONS_PER_ROW = 2;
/** Rows drawn beyond the visible ones while scrolling. */
const OVERSCAN_ROWS = 4;
/** First guess of a row's height before it is measured, in pixels. */
const ESTIMATED_ROW_HEIGHT = 170;

function resolveCardInTree(
  root: TreeState["root"],
  headers: TreeState["headers"],
  fen: string,
  repertoireColor: RepertoireColor,
) {
  return resolvePracticeCard(
    root,
    getBoardState(fen),
    headers.orientation ?? repertoireColor,
    headers.start || [],
  );
}

/** The cards of the tab's tree by board state, from one walk: a dialog looks up many of them. */
function useTreeCards(repertoireColor: RepertoireColor) {
  const store = useContext(TreeStateContext)!;
  const root = useStore(store, (s) => s.root);
  const orientation = useStore(store, (s) => s.headers.orientation);
  const start = useStore(store, (s) => s.headers.start);
  return useMemo(
    () =>
      new Map(
        Array.from(
          firstPracticeCards(root, orientation ?? repertoireColor, start || []),
          (card) => [card.boardState, card] as const,
        ),
      ),
    [root, orientation, start, repertoireColor],
  );
}

function GoToPracticePositionAction({
  fen,
  repertoireColor,
  onNavigated,
}: {
  fen: string;
  repertoireColor: RepertoireColor;
  onNavigated: () => void;
}) {
  const { t } = useTranslation();
  const store = useContext(TreeStateContext)!;
  const goToMove = useStore(store, (s) => s.goToMove);

  return (
    <IconAction
      label={t("Board.Practice.GoBackToPosition")}
      variant="subtle"
      onClick={() => {
        const state = store.getState();
        const current = resolveCardInTree(state.root, state.headers, fen, repertoireColor);
        if (!current) return;
        goToMove(current.frame.position);
        onNavigated();
      }}
    >
      <ArrowRight />
    </IconAction>
  );
}

/** One entry of a practice dialog: its move, a badge, a date and the way to its position. */
function PracticeEntryCard({
  title,
  badge,
  date,
  fen,
  repertoireColor,
  onNavigated,
  entryId,
}: {
  title: string;
  badge: { heading: string; color: string; label: string };
  date: { heading: string; at: Date };
  /** The position the arrow leads to; absent: the tree does not hold it. */
  fen: string | undefined;
  repertoireColor: RepertoireColor;
  onNavigated: () => void;
  entryId?: string;
}) {
  return (
    <Card data-practice-entry-id={entryId}>
      <Text>{title}</Text>
      <Divider my="xs" />
      <Group justify="space-between">
        <Stack>
          <Text tt="uppercase" fw="bold" fz="sm">
            {badge.heading}
          </Text>
          <Badge color={badge.color}>{badge.label}</Badge>
        </Stack>
        <Stack>
          <Text tt="uppercase" fw="bold" fz="sm">
            {date.heading}
          </Text>
          <Text>{formatDate(date.at)}</Text>
        </Stack>
        {fen !== undefined && (
          <GoToPracticePositionAction
            fen={fen}
            repertoireColor={repertoireColor}
            onNavigated={onNavigated}
          />
        )}
      </Group>
    </Card>
  );
}

export function PositionsModal({
  open,
  setOpen,
  deck,
  repertoireColor,
}: {
  open: boolean;
  setOpen: (open: boolean) => void;
  deck: PracticeDeckValue;
  repertoireColor: RepertoireColor;
}) {
  const { t } = useTranslation();
  return (
    <AppModal
      opened={open}
      onClose={() => setOpen(false)}
      size="xl"
      title={<b>{t("Board.Practice.Positions")}</b>}
    >
      <PositionsList
        deck={deck}
        repertoireColor={repertoireColor}
        onNavigated={() => setOpen(false)}
      />
    </AppModal>
  );
}

/** The modal mounts its content only while it is open, so a closed one never walks the tree. */
function PositionsList({
  deck,
  repertoireColor,
  onNavigated,
}: {
  deck: PracticeDeckValue;
  repertoireColor: RepertoireColor;
  onNavigated: () => void;
}) {
  const { t } = useTranslation();
  const formatSan = useFormatSan();
  const treeCards = useTreeCards(repertoireColor);
  const cards = useMemo(
    () =>
      inScopeCards(deck.positions).flatMap((position) => {
        const live = treeCards.get(getBoardState(position.fen));
        return live ? [{ position, live }] : [];
      }),
    [deck.positions, treeCards],
  );
  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: Math.ceil(cards.length / POSITIONS_PER_ROW),
    estimateSize: () => ESTIMATED_ROW_HEIGHT,
    getScrollElement: () => scrollRef.current,
    overscan: OVERSCAN_ROWS,
  });

  const statusBadge = {
    unseen: { color: "gray", label: t("Board.Practice.Unseen") },
    due: { color: "warning", label: t("Board.Practice.Due") },
    practiced: { color: "gold", label: t("Board.Practice.Practiced") },
  };

  if (cards.length === 0) return <Text>{t("Board.Practice.NoPositionsYet")}</Text>;
  return (
    <div ref={scrollRef} style={{ maxHeight: "70vh", overflowY: "auto" }} data-positions-scroll>
      <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
        {virtualizer.getVirtualItems().map((row) => (
          <div
            key={row.key}
            ref={virtualizer.measureElement}
            data-index={row.index}
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              width: "100%",
              paddingBottom: "var(--mantine-spacing-md)",
              transform: `translateY(${row.start}px)`,
            }}
          >
            <SimpleGrid cols={POSITIONS_PER_ROW}>
              {cards
                .slice(row.index * POSITIONS_PER_ROW, (row.index + 1) * POSITIONS_PER_ROW)
                .map(({ position, live }) => {
                  const status = getCardStatus(position.card);
                  return (
                    <PracticeEntryCard
                      key={position.fen}
                      title={`${formatMoveNumber(live.frame.node.halfMoves + 1)} ${formatSan(live.answer)}`}
                      badge={{ heading: t("Board.Practice.Status"), ...statusBadge[status] }}
                      date={{ heading: t("Board.Practice.Due"), at: dueFrom(position.card) }}
                      fen={position.fen}
                      repertoireColor={repertoireColor}
                      onNavigated={onNavigated}
                    />
                  );
                })}
            </SimpleGrid>
          </div>
        ))}
      </div>
    </div>
  );
}

export function LogsModal({
  open,
  setOpen,
  file,
  generation,
  epoch,
  repertoireColor,
}: {
  open: boolean;
  setOpen: (open: boolean) => void;
  /** The file (workspace key) whose deck's reviews are listed. */
  file: string;
  repertoireColor: RepertoireColor;
  generation: number;
  epoch?: string;
}) {
  const { t } = useTranslation();
  return (
    <AppModal
      opened={open}
      onClose={() => setOpen(false)}
      size="xl"
      title={<b>{t("Board.Practice.Logs")}</b>}
    >
      <LogsList
        file={file}
        generation={generation}
        epoch={epoch}
        repertoireColor={repertoireColor}
        onNavigated={() => setOpen(false)}
      />
    </AppModal>
  );
}

/** Mounted anew at each opening, as `PositionsList` is: it reads the reviews again. */
function LogsList({
  file,
  generation,
  epoch,
  repertoireColor,
  onNavigated,
}: {
  file: string;
  generation: number;
  epoch?: string;
  repertoireColor: RepertoireColor;
  onNavigated: () => void;
}) {
  const { t } = useTranslation();
  const formatSan = useFormatSan();
  const treeCards = useTreeCards(repertoireColor);
  const [logs, setLogs] = useState<Array<ReviewLog & { fen: string; id: string }>>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [pageError, setPageError] = useState<AppError | null>(null);
  const requestSequence = useRef(0);

  const loadPage = useCallback(
    async (cursor: string | null, replace: boolean) => {
      if (file === "" || !epoch) return;
      const sequence = ++requestSequence.current;
      setLoading(true);
      setPageError(null);
      try {
        const page = await loadPracticeReviews(
          fileDeckKey(file),
          cursor,
          PRACTICE_LOG_PAGE_SIZE,
          epoch,
        );
        if (sequence !== requestSequence.current) return;
        const parsed = page.entries.map((entry) => ({
          ...(JSON.parse(entry.entry) as ReviewLog & { fen: string }),
          id: entry.id,
        }));
        setLogs((previous) => (replace ? parsed : [...previous, ...parsed]));
        setNextCursor(page.nextCursor);
      } catch (cause) {
        if (sequence === requestSequence.current) setPageError(normalizeError(cause));
      } finally {
        if (sequence === requestSequence.current) setLoading(false);
      }
    },
    [file, epoch],
  );

  useEffect(() => {
    setLogs([]);
    setNextCursor(null);
    setPageError(null);
    void loadPage(null, true);
    return () => {
      requestSequence.current += 1;
    };
  }, [generation, loadPage]);

  const ratingBadge = (rating: Rating) =>
    rating === Rating.Again
      ? { color: "danger", label: t("Board.Practice.Again") }
      : rating === Rating.Hard
        ? { color: "warning", label: t("Board.Practice.Hard") }
        : rating === Rating.Good
          ? { color: "gold", label: t("Board.Practice.Good") }
          : { color: "success", label: t("Board.Practice.Easy") };

  return (
    <>
      <SimpleGrid cols={2}>
        {logs.length === 0 && !loading && !pageError && (
          <Text>{t("Board.Practice.NoLogsYet")}</Text>
        )}
        {logs.map((log) => {
          const resolved = treeCards.get(getBoardState(log.fen));
          const node = resolved?.frame.node ?? null;

          return (
            <PracticeEntryCard
              key={log.id}
              entryId={log.id}
              title={
                node?.san ? `${formatMoveNumber(node.halfMoves)} ${formatSan(node.san)}` : log.fen
              }
              badge={{ heading: t("Board.Practice.Rating"), ...ratingBadge(log.rating) }}
              date={{ heading: t("Common.Date"), at: log.review }}
              fen={resolved && log.fen}
              repertoireColor={repertoireColor}
              onNavigated={onNavigated}
            />
          );
        })}
      </SimpleGrid>
      {pageError && (
        <Alert color="danger" mt="sm">
          {t("Board.Practice.LogsLoadFailed", { cause: failureSentence(pageError, t) })}
        </Alert>
      )}
      {nextCursor && (
        <Button
          mt="sm"
          variant="light"
          loading={loading}
          onClick={() => void loadPage(nextCursor, false)}
        >
          {t("Board.Practice.LoadMore")}
        </Button>
      )}
    </>
  );
}
