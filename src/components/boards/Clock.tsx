import { Group, Paper, Text } from "@mantine/core";
import { useContext } from "react";
import { useTranslation } from "react-i18next";
import { match } from "ts-pattern";
import { useStore } from "zustand";
import { shownTree } from "@/state/store/shownTree";
import { positionFromFen } from "@/utils/chessops";
import { getClockInfo, resolveTimeControl } from "@/utils/clock";
import { formatDecimal } from "@/utils/format";
import { formatTimeControl } from "@/utils/timeControl";
import { TreeStateContext } from "../common/TreeStateContext";
import classes from "./Clock.module.css";

function Clock({
  color,
  turn,
  whiteTime,
  blackTime,
  onDoubleClick,
}: {
  color: "white" | "black";
  turn: "white" | "black";
  whiteTime?: number;
  blackTime?: number;
  /** Opens the clock field of the move this clock shows (see `clockEntryTarget`). */
  onDoubleClick?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const store = useContext(TreeStateContext)!;
  // The clocks of the position on the board, a move played in Read beside a repertoire included.
  const root = useStore(store, (s) => shownTree(s).root);
  const position = useStore(store, (s) => shownTree(s).position);
  const headers = useStore(store, (s) => s.headers);
  const currentNode = useStore(store, (s) => s.currentNode());
  const [pos] = positionFromFen(currentNode.fen);

  const { white, black } = getClockInfo({
    headers,
    root,
    currentClock: currentNode.clock,
    position,
    pos,
    whiteTime,
    blackTime,
  });

  const {
    value: clock,
    spent,
    estimated,
  } = match(color)
    .with("white", () => white)
    .with("black", () => black)
    .exhaustive();
  const moveTime = (value: number) =>
    formatMoveTime(value, i18n.language, (seconds) => t("Common.SecondsShort", { value: seconds }));
  const spentText = spent === undefined ? undefined : moveTime(spent);
  const clockText = clock === undefined ? "0:00" : formatClock(clock);
  const resolvedControl = resolveTimeControl(headers, color, root);
  const controlText = resolvedControl ? formatTimeControl(resolvedControl, t) : undefined;
  const clockHint = estimated
    ? [t("Board.Clock.Estimated"), controlText].filter(Boolean).join("\n")
    : controlText;

  return (
    <Group gap={6} wrap="nowrap" align="center">
      {/* The slot keeps the width of the widest everyday move time even while empty, so stepping
          through moves never shifts the board buttons to its left. Its sizers are the two widest
          formats, tenths ("9.9 s") and minutes ("59:59"). */}
      <Text
        size="sm"
        c="dimmed"
        className={classes.slot}
        data-sizer-a={moveTime(9.9)}
        data-sizer-b={moveTime(59 * 60 + 59)}
      >
        {spentText !== undefined && (
          <span
            data-tooltip={t("Board.Clock.MoveTime")}
            aria-label={`${t("Board.Clock.MoveTime")}: ${spentText}`}
          >
            {spentText}
          </span>
        )}
      </Text>
      <Paper
        className={`${classes.clock} ${color === "black" ? classes.blackClock : classes.whiteClock}`}
        data-tooltip={clockHint}
        aria-description={clockHint}
        data-active={turn === color || undefined}
        data-estimated={estimated || undefined}
        data-editable={onDoubleClick ? true : undefined}
        onDoubleClick={onDoubleClick}
        styles={{
          root: {
            visibility: clock === undefined ? "hidden" : "visible",
          },
        }}
      >
        {/* The pill keeps the width of the widest everyday formats: tenths under a minute
            ("00:59.9") and hours ("9:59:59"). */}
        <Text
          fz="lg"
          fw="bold"
          lh={1}
          className={`${classes.slot} ${classes.centered}`}
          data-sizer-a={formatClock(59.9)}
          data-sizer-b={formatClock(9 * 3600 + 59 * 60 + 59)}
        >
          <span>{clockText}</span>
        </Text>
      </Paper>
    </Group>
  );
}

/**
 * A move's duration: tenths under ten seconds, whole seconds under a minute, then the clock format.
 * `seconds` wraps a locale-formatted number in the catalogue's short seconds unit.
 */
export function formatMoveTime(
  spent: number,
  locale: string,
  seconds: (value: string) => string,
): string {
  if (spent < 10) return seconds(formatDecimal(spent, locale));
  if (spent < 60) return seconds(String(Math.floor(spent)));
  return formatClock(spent);
}

export function formatClock(seconds: number) {
  const ms = Math.round(Math.max(0, seconds) * 1000);
  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.floor((ms % 3_600_000) / 60_000);

  let timeString = `${minutes.toString().padStart(2, "0")}`;
  if (hours > 0) {
    timeString = `${hours}:${timeString}`;
  }
  if (ms < 60_000) {
    const tenths = Math.floor(ms / 100);
    timeString += `:${(tenths / 10).toFixed(1).padStart(4, "0")}`;
  } else {
    const wholeSeconds = Math.floor((ms % 60_000) / 1000);
    timeString += `:${wholeSeconds.toString().padStart(2, "0")}`;
  }
  return timeString;
}

export default Clock;
