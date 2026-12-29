import { Button, Checkbox, Group, Menu, Stack, Switch, Text, UnstyledButton } from "@mantine/core";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useAtom } from "jotai";
import { Check, ChevronDown, CirclePause } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useFormatSan } from "@/hooks/useFormatSan";
import { confirmedRepliesAtom } from "@/state/atoms";
import { withConfirmed, withoutConfirmed } from "@/state/repertoireConfirmations";
import type { RepertoireDocument } from "@/state/repertoireDocument";
import { titleText } from "@/utils/coach/repertoireLinks";
import { formatNumberedMove, MOVE_NUMBER_NO_BREAK, numberMoves } from "@/utils/format";
import { lineTitleOf } from "@/utils/lineTitle";
import {
  decideMainMoves,
  decideOneReply,
  firstMovePositions,
  type MainLineMoves,
  mainLineMoves,
  type OneReplyRequest,
  type PauseChange,
  pauseChangesFor,
} from "@/utils/oneReplyTraining";
import { lineAlong } from "@/utils/repertoireCounts";
import {
  type HeldReply,
  isOpenEntry,
  severalReplies,
  type SeveralRepliesEntry,
  trainsSeveral,
} from "@/utils/repertoireLines";
import { getBoardState, type TreeNode } from "@/utils/treeReducer";
import { ListHeader } from "./RepertoireListHeader";
import classes from "./RepertoireLists.module.css";

/** Entries drawn beyond the visible ones while scrolling. */
const OVERSCAN_ENTRIES = 6;
/** First guess of an entry's height before it is measured, in pixels. */
const ESTIMATED_ENTRY_HEIGHT = 64;
/** Chapters named beside a move on their main line; the hover hint names all. */
const NAMED_CHAPTERS = 2;
const NO_MAIN_LINES: MainLineMoves = new Map();

const positionOf = (entry: SeveralRepliesEntry) => getBoardState(entry.node.fen);

/** What the player changed in the preview, by position: the ticks and the moves to keep. */
type Preview = { ticks: ReadonlyMap<string, boolean>; choices: ReadonlyMap<string, string> };
const FRESH_PREVIEW: Preview = { ticks: new Map(), choices: new Map() };

/**
 * The positions with several own moves (`severalReplies`), shown only while the user has this list
 * open. A click on an entry or on one of its replies moves the board there and the list stays, so
 * the user can edit in the notation and go on. An entry is settled, and leaves the list and the
 * count on the Repertoire panel, once only one of its moves is in training ("Train only one move",
 * or "Train only the main moves" for all entries after a preview) or once it is confirmed, which
 * keeps all its moves in training (a stored key outside the PGN that practice never reads).
 */
export function SeveralRepliesList({
  root,
  orientation,
  startPath,
  inactive,
  document,
  chapterOnly,
  pauseUnavailable,
  goToMove,
  goToMoveWithSound,
  onPause,
  onBack,
}: {
  root: TreeNode;
  orientation: "white" | "black";
  startPath: readonly number[];
  /** The nodes no active chapter trains (`nodesOfPausedChapters`). */
  inactive?: ReadonlySet<TreeNode>;
  /** In a tree tab the file's document: the preview cuts no chapter's main line unasked. */
  document?: Extract<RepertoireDocument, { status: "ready" }> | null;
  /** The tab shows one of several chapters: the list does not cover the others. */
  chapterOnly: boolean;
  /** The repertoire's file could not be read as a tree, so nothing can be paused in it. */
  pauseUnavailable: boolean;
  /** Moves the board to a path of `root`; does nothing once `root` is no longer the store's. */
  goToMove: (path: number[]) => void;
  /** goToMove for a reply the user clicked: also plays that move's sound. */
  goToMoveWithSound: (path: number[]) => void;
  /** Writes pause marks into `root` as one edit; absent while training cannot be paused here. */
  onPause?: (changes: PauseChange[]) => void;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const formatSan = useFormatSan();
  const entries = useMemo(
    () => severalReplies(root, orientation, inactive),
    [root, orientation, inactive],
  );
  const [confirmed, setConfirmed] = useAtom(confirmedRepliesAtom);
  const confirmedKeys = useMemo(() => new Set(confirmed), [confirmed]);
  const open = useMemo(
    () => entries.filter((entry) => isOpenEntry(entry, confirmedKeys)),
    [entries, confirmedKeys],
  );
  const [showSettled, setShowSettled] = useState(false);
  const settledCount = entries.length - open.length;
  // With no settled entry left the switch goes, and turns off, so the next one settled is hidden.
  if (showSettled && settledCount === 0) setShowSettled(false);

  const [preview, setPreview] = useState<Preview | null>(null);
  const request = useMemo(
    (): OneReplyRequest => ({ color: orientation, start: startPath, inactive }),
    [orientation, startPath, inactive],
  );
  const mainLines = useMemo(() => (document ? mainLineMoves(document) : NO_MAIN_LINES), [document]);
  const firstMoves = useMemo(() => firstMovePositions(root, orientation), [root, orientation]);
  // The conflicts whatever the player ticks or unticks there, so that these entries keep their note.
  const conflicts = useMemo(() => {
    if (!preview) return null;
    const { ticks, choices } = preview;
    const positions = new Set(
      open
        .map(positionOf)
        .filter((position) => !firstMoves.has(position) || ticks.get(position) === true),
    );
    return decideMainMoves(root, {
      ...request,
      mainLines,
      choices: new Map([...choices].filter(([position]) => ticks.get(position) !== false)),
      decides: (position) => positions.has(position),
    }).conflicts;
  }, [preview, open, request, root, mainLines, firstMoves]);
  const plan = useMemo(() => {
    if (!preview) return null;
    const wanted = new Set(
      open
        .map(positionOf)
        .filter((position) => preview.ticks.get(position) ?? !firstMoves.has(position)),
    );
    const { decisions, conflicts: left } = decideMainMoves(root, {
      ...request,
      mainLines,
      choices: preview.choices,
      decides: (position) => wanted.has(position),
      accepts: (position) => preview.ticks.get(position) === true,
    });
    const ticked = new Set([...wanted].filter((position) => !left.has(position)));
    const kept = new Map(decisions.map((decision) => [decision.boardState, decision.kept.san]));
    return {
      kept,
      left,
      ticked,
      changes: pauseChangesFor(root, orientation, decisions, inactive).changes,
      // A ticked position without a decision is reached only by moves that leave training.
      entries: open.filter(
        (entry) => !ticked.has(positionOf(entry)) || kept.has(positionOf(entry)),
      ),
    };
  }, [preview, open, request, root, orientation, inactive, mainLines, firstMoves]);
  const pausedCount = plan?.changes.filter((change) => change.paused).length ?? 0;
  const shown = plan ? plan.entries : showSettled ? entries : open;

  const positionText = (entry: SeveralRepliesEntry) => {
    const moves = lineAlong(root, entry.path);
    if (moves.length === 0) return t("Board.Repertoire.Replies.Start");
    return numberMoves(
      moves.map((move) => move.san),
      root.halfMoves,
    )
      .map((move) => formatNumberedMove(move, formatSan, MOVE_NUMBER_NO_BREAK))
      .join(" ");
  };
  const replyText = (entry: SeveralRepliesEntry, san: string) =>
    formatNumberedMove(
      numberMoves([san], entry.node.halfMoves)[0],
      formatSan,
      MOVE_NUMBER_NO_BREAK,
    );

  const tick = (position: string, on: boolean) =>
    setPreview((now) => now && { ...now, ticks: new Map(now.ticks).set(position, on) });
  const choose = (position: string, san: string) =>
    setPreview(
      (now) =>
        now && {
          ticks: new Map(now.ticks).set(position, true),
          choices: new Map(now.choices).set(position, san),
        },
    );

  /** The moves on chapters' main lines, where `entry` is a conflict or its kept move pauses one. */
  const mainLinesOf = (entry: SeveralRepliesEntry) => {
    const position = positionOf(entry);
    const played = mainLines.get(position);
    const trained = entry.replies.filter((reply) => reply.trained);
    const kept = plan?.kept.get(position);
    const cuts = kept !== undefined && trained.some(({ san }) => san !== kept && played?.has(san));
    // A choice further up can leave a position to the player that was no conflict before.
    if (!cuts && !conflicts?.has(position) && !plan?.left.has(position)) return [];
    return trained.flatMap(({ san }) => {
      const chapters = played?.get(san);
      if (!chapters) return [];
      const names = chapters.map((index) => {
        const headers = document?.games.find((game) => game.index === index)?.tree?.headers ?? {};
        return titleText(
          lineTitleOf(headers),
          index,
          t("Databases.Preparation.ChapterFallback", { number: index + 1 }),
        );
      });
      const text = (shown: readonly string[], more: string) =>
        t("Board.Repertoire.Replies.MainLineOf", {
          move: replyText(entry, san),
          chapters: shown.join(", ") + more,
        });
      const hidden = names.length - NAMED_CHAPTERS;
      return [
        {
          san,
          text: text(names.slice(0, NAMED_CHAPTERS), hidden > 0 ? ` (+${hidden})` : ""),
          full: text(names, ""),
        },
      ];
    });
  };

  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: shown.length,
    estimateSize: () => ESTIMATED_ENTRY_HEIGHT,
    getScrollElement: () => scrollRef.current,
    overscan: OVERSCAN_ENTRIES,
  });

  const empty =
    entries.length === 0
      ? t("Board.Repertoire.Replies.Empty")
      : shown.length === 0
        ? t("Board.Repertoire.Replies.AllSettled")
        : null;

  const replyButton = (entry: SeveralRepliesEntry, reply: HeldReply) => {
    const position = positionOf(entry);
    const kept = plan?.kept.get(position) === reply.san;
    return (
      <Button
        key={reply.path.join(".")}
        size="compact-xs"
        variant={kept ? "filled" : "default"}
        c={reply.trained || kept ? undefined : "dimmed"}
        leftSection={reply.trained ? undefined : <CirclePause size="0.75rem" aria-hidden />}
        onClick={() => (plan ? choose(position, reply.san) : goToMoveWithSound(reply.path))}
        aria-pressed={plan ? kept : undefined}
        data-tooltip={reply.trained ? undefined : t("Board.Repertoire.Replies.NotTrained")}
        data-replies-reply={reply.san}
        data-replies-paused={!reply.trained || undefined}
      >
        {replyText(entry, reply.san)}
      </Button>
    );
  };

  return (
    <Stack gap="xs" h="100%" data-several-replies>
      <ListHeader title={t("Board.Repertoire.Replies.Title")} onBack={onBack} />
      {plan ? (
        <Stack gap="xs" px="xs" data-replies-preview>
          <Text fz="sm">{t("Board.Repertoire.Replies.PreviewDesc")}</Text>
          <Group gap="xs">
            <Button
              size="xs"
              disabled={!onPause || pausedCount === 0}
              onClick={() => {
                onPause?.(plan.changes);
                setPreview(null);
              }}
              data-replies-apply
            >
              {t("Board.Repertoire.Replies.PauseMoves", {
                count: pausedCount,
              })}
            </Button>
            <Button size="xs" variant="default" onClick={() => setPreview(null)}>
              {t("Common.Cancel")}
            </Button>
          </Group>
        </Stack>
      ) : (
        <Group px="xs" gap="xs" justify="space-between">
          {onPause && open.length > 0 && (
            <Button
              size="xs"
              variant="default"
              onClick={() => setPreview(FRESH_PREVIEW)}
              data-replies-train-main
            >
              {t("Board.Repertoire.Replies.TrainMainMoves")}
            </Button>
          )}
          {settledCount > 0 && (
            <Switch
              size="xs"
              label={t("Board.Repertoire.Replies.ShowSettled", { count: settledCount })}
              checked={showSettled}
              onChange={(event) => setShowSettled(event.currentTarget.checked)}
              data-replies-show-settled
            />
          )}
        </Group>
      )}
      {empty !== null ? (
        <Text fz="sm" c="dimmed" px="xs" py="sm" data-replies-empty>
          {empty}
        </Text>
      ) : (
        <div ref={scrollRef} className={classes.scroll} data-replies-scroll>
          <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
            {virtualizer.getVirtualItems().map((item) => {
              const entry = shown[item.index];
              const position = positionOf(entry);
              const isConfirmed = confirmedKeys.has(entry.key);
              const text = positionText(entry);
              return (
                <div
                  key={entry.key}
                  ref={virtualizer.measureElement}
                  data-index={item.index}
                  className={classes.entry}
                  style={{ transform: `translateY(${item.start}px)` }}
                  data-replies-entry={entry.path.join(".")}
                  data-confirmed={isConfirmed || undefined}
                >
                  <Group gap={4} wrap="nowrap">
                    {plan && (
                      <Checkbox
                        size="xs"
                        checked={plan.ticked.has(position)}
                        onChange={(event) => tick(position, event.currentTarget.checked)}
                        aria-label={text}
                        data-replies-tick
                      />
                    )}
                    <UnstyledButton
                      className={classes.entryHead}
                      onClick={() => goToMove(entry.path)}
                      data-tooltip={text}
                      data-replies-position
                    >
                      <Text fz="sm" fw={600} className={classes.text}>
                        {text}
                      </Text>
                      {entry.name !== undefined && (
                        <Text fz="xs" c="dimmed" className={classes.name} data-tooltip={entry.name}>
                          {entry.name}
                        </Text>
                      )}
                    </UnstyledButton>
                  </Group>
                  <Group gap={4} justify="space-between" wrap="nowrap">
                    <Group gap={4}>{entry.replies.map((reply) => replyButton(entry, reply))}</Group>
                    {!plan && (
                      <Group gap={4} wrap="nowrap">
                        {onPause && (
                          <TrainOnlyMenu
                            root={root}
                            entry={entry}
                            request={request}
                            replyText={(san) => replyText(entry, san)}
                            onPause={onPause}
                          />
                        )}
                        {isConfirmed ? (
                          <Button
                            size="compact-xs"
                            variant="subtle"
                            onClick={() =>
                              setConfirmed((keys) => withoutConfirmed(keys, entry.key))
                            }
                            data-replies-unconfirm
                          >
                            {t("Board.Repertoire.Replies.Unconfirm")}
                          </Button>
                        ) : (
                          trainsSeveral(entry) && (
                            <Button
                              size="compact-xs"
                              variant="subtle"
                              leftSection={<Check size="0.75rem" />}
                              onClick={() => setConfirmed((keys) => withConfirmed(keys, entry.key))}
                              data-replies-confirm
                            >
                              {t("Board.Repertoire.Replies.Confirm")}
                            </Button>
                          )
                        )}
                      </Group>
                    )}
                  </Group>
                  {plan &&
                    mainLinesOf(entry).map(({ san, text: shownText, full }) => (
                      <Text
                        key={san}
                        fz="xs"
                        c="dimmed"
                        truncate
                        data-tooltip={full}
                        data-replies-main-line={san}
                      >
                        {shownText}
                      </Text>
                    ))}
                </div>
              );
            })}
          </div>
        </div>
      )}
      {/* Below the list, so a short panel shows the first entries first. */}
      <Text fz="xs" c="dimmed" px="xs">
        {t("Board.Repertoire.Replies.Desc")}
        {chapterOnly && ` ${t("Board.Repertoire.Replies.ChapterOnly")}`}
        {pauseUnavailable && ` ${t("Board.Repertoire.Replies.PauseUnavailable")}`}
      </Text>
    </Stack>
  );
}

/** "Train only one move": keeps the chosen move of one entry in training and pauses the others. */
function TrainOnlyMenu({
  root,
  entry,
  request,
  replyText,
  onPause,
}: {
  root: TreeNode;
  entry: SeveralRepliesEntry;
  request: OneReplyRequest;
  replyText: (san: string) => string;
  onPause: (changes: PauseChange[]) => void;
}) {
  const { t } = useTranslation();
  const [opened, setOpened] = useState(false);
  // Read while the menu is open only: each move is decided over the whole tree.
  const options = useMemo(() => {
    if (!opened) return [];
    const position = positionOf(entry);
    return entry.replies.map(({ san }) => {
      const decisions = decideOneReply(root, {
        ...request,
        choices: new Map([[position, san]]),
        decides: (boardState) => boardState === position,
      });
      const { changes } = pauseChangesFor(root, request.color, decisions, request.inactive);
      // Below another pause a move cannot be trained from here: its line is resumed first.
      return { san, changes, available: decisions[0]?.kept.san === san && changes.length > 0 };
    });
  }, [opened, root, entry, request]);
  return (
    <Menu opened={opened} onChange={setOpened} position="bottom-end" withinPortal>
      <Menu.Target>
        <Button
          size="compact-xs"
          variant="subtle"
          rightSection={<ChevronDown size="0.75rem" />}
          data-replies-train-only
        >
          {t("Board.Repertoire.Replies.TrainOnly")}
        </Button>
      </Menu.Target>
      <Menu.Dropdown>
        {options.map(({ san, changes, available }) => (
          <Menu.Item
            key={san}
            disabled={!available}
            onClick={() => onPause(changes)}
            data-replies-keep={san}
          >
            {replyText(san)}
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}

export default SeveralRepliesList;
