import { Button, Group, Stack, Switch, Text, UnstyledButton } from "@mantine/core";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useAtom } from "jotai";
import { Check } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useFormatSan } from "@/hooks/useFormatSan";
import { confirmedRepliesAtom } from "@/state/atoms";
import { withConfirmed, withoutConfirmed } from "@/state/repertoireConfirmations";
import { formatNumberedMove, MOVE_NUMBER_NO_BREAK, numberMoves } from "@/utils/format";
import { lineAlong } from "@/utils/repertoireCounts";
import { severalReplies, type SeveralRepliesEntry } from "@/utils/repertoireLines";
import type { TreeNode } from "@/utils/treeReducer";
import { ListHeader } from "./RepertoireListHeader";
import classes from "./RepertoireLists.module.css";

/** Entries drawn beyond the visible ones while scrolling. */
const OVERSCAN_ENTRIES = 6;
/** First guess of an entry's height before it is measured, in pixels. */
const ESTIMATED_ENTRY_HEIGHT = 64;

/**
 * The positions with several own moves: the positions where the repertoire holds more than one own reply
 * (`severalReplies`), shown only while the user has this list open. A click on an entry or on one
 * of its replies moves the board there and the list stays, so the user can edit in the notation
 * and go on. "Confirm" only hides an entry (a stored key outside the PGN) and takes it out
 * of the count on the Repertoire panel; practice never reads it.
 */
export function SeveralRepliesList({
  root,
  orientation,
  goToMove,
  goToMoveWithSound,
  onBack,
}: {
  root: TreeNode;
  orientation: "white" | "black";
  /** Moves the board to a path of `root`; does nothing once `root` is no longer the store's. */
  goToMove: (path: number[]) => void;
  /** goToMove for a reply the user clicked: also plays that move's sound. */
  goToMoveWithSound: (path: number[]) => void;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const formatSan = useFormatSan();
  const entries = useMemo(() => severalReplies(root, orientation), [root, orientation]);
  const [confirmed, setConfirmed] = useAtom(confirmedRepliesAtom);
  const confirmedKeys = useMemo(() => new Set(confirmed), [confirmed]);
  const [showConfirmed, setShowConfirmed] = useState(false);
  const confirmedCount = entries.filter((entry) => confirmedKeys.has(entry.key)).length;
  // With no confirmed entry left (unconfirmed, or its moves changed) the switch goes, and turns
  // off, so a later confirmation hides its entry again.
  if (showConfirmed && confirmedCount === 0) setShowConfirmed(false);
  const shown = showConfirmed ? entries : entries.filter((entry) => !confirmedKeys.has(entry.key));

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
        ? t("Board.Repertoire.Replies.AllConfirmed")
        : null;

  return (
    <Stack gap="xs" h="100%" data-several-replies>
      <ListHeader title={t("Board.Repertoire.Replies.Title")} onBack={onBack} />
      {confirmedCount > 0 && (
        <Switch
          size="xs"
          px="xs"
          label={t("Board.Repertoire.Replies.ShowConfirmed", { count: confirmedCount })}
          checked={showConfirmed}
          onChange={(event) => setShowConfirmed(event.currentTarget.checked)}
          data-replies-show-confirmed
        />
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
                  <Group gap={4} justify="space-between" wrap="nowrap">
                    <Group gap={4}>
                      {entry.replies.map((reply) => (
                        <Button
                          key={reply.path.join(".")}
                          size="compact-xs"
                          variant="default"
                          onClick={() => goToMoveWithSound(reply.path)}
                          data-replies-reply={reply.san}
                        >
                          {replyText(entry, reply.san)}
                        </Button>
                      ))}
                    </Group>
                    {isConfirmed ? (
                      <Button
                        size="compact-xs"
                        variant="subtle"
                        onClick={() => setConfirmed((keys) => withoutConfirmed(keys, entry.key))}
                        data-replies-unconfirm
                      >
                        {t("Board.Repertoire.Replies.Unconfirm")}
                      </Button>
                    ) : (
                      <Button
                        size="compact-xs"
                        variant="subtle"
                        leftSection={<Check size="0.75rem" />}
                        onClick={() => setConfirmed((keys) => withConfirmed(keys, entry.key))}
                        data-replies-confirm
                      >
                        {t("Board.Repertoire.Replies.Confirm")}
                      </Button>
                    )}
                  </Group>
                </div>
              );
            })}
          </div>
        </div>
      )}
      {/* Below the list, so a short panel shows the first entries first. */}
      <Text fz="xs" c="dimmed" px="xs">
        {t("Board.Repertoire.Replies.Desc")}
      </Text>
    </Stack>
  );
}

export default SeveralRepliesList;
