import { Box, Group, Menu, Stack, Text, UnstyledButton } from "@mantine/core";
import { Eraser, MoreHorizontal, Tag, Target } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import IconAction from "@/components/common/IconAction";
import { useFormatSan } from "@/hooks/useFormatSan";
import { formatNumberedMove, MOVE_NUMBER_NO_BREAK, numberMoves } from "@/utils/format";
import {
  distinguishingLines,
  type DistinguishingLine,
  type LineMove,
} from "@/utils/namedPositionLines";
import classes from "./NamedPositionList.module.css";

/** One named position as the list shows it. */
export type NamedPositionEntry = {
  /** Stable while the list is shown: the position's path, joined. */
  key: string;
  name: string;
  /**
   * Its moves from the tree's start, the last one the move the name sits on, each with the ply it
   * completes counted from the start position (its FEN's move number and side to move). Asked only
   * when another entry has the same name.
   */
  line: () => readonly LineMove[];
  /** Named positions above it: its indent. */
  depth: number;
  lines: number;
  /** Due cards below it; absent where no deck is known. */
  due?: number;
};

export type NamedPositionActions = {
  onActivate: (entry: NamedPositionEntry) => void;
  onRename?: (entry: NamedPositionEntry) => void;
  onRemove?: (entry: NamedPositionEntry) => void;
  /** "Train this part": focus the position, open the Train view and start its due and new cards. */
  onTrain?: (entry: NamedPositionEntry) => void;
};

/**
 * Named positions in tree order, indented by nesting, each with its line and due counts. A name
 * that occurs more than once in the list also shows, beside it, the shortest end of its line no
 * other entry of that name shares (usually just the move it sits on), so equal names can be told
 * apart; a name that occurs once shows no moves. The places that know the tree (the Build
 * view) supply the actions; activating an entry is the only one every place has.
 */
export function NamedPositionList({
  entries,
  onActivate,
  onRename,
  onRemove,
  onTrain,
}: { entries: readonly NamedPositionEntry[] } & NamedPositionActions) {
  const { t } = useTranslation();
  const formatSan = useFormatSan();
  const hasMenu = Boolean(onRename || onRemove || onTrain);
  const distinguishing = useMemo(() => distinguishingLines(entries), [entries]);
  return (
    <Stack gap={0} data-named-positions>
      {entries.map((entry, index) => {
        const line = distinguishing[index];
        const moves = line ? formatLine(line, formatSan) : undefined;
        return (
          <Group
            key={entry.key}
            gap={4}
            wrap="nowrap"
            className={classes.row}
            style={{ paddingInlineStart: `calc(${entry.depth} * var(--mantine-spacing-md))` }}
            data-named-position={entry.name}
            data-lines={entry.lines}
            data-due={entry.due}
            data-moves={moves}
          >
            <UnstyledButton className={classes.entry} onClick={() => onActivate(entry)}>
              <span className={classes.label}>
                <Text component="span" fz="sm" fw={600} className={classes.name}>
                  {entry.name}
                </Text>
                {moves !== undefined && (
                  <Text
                    component="span"
                    fz="xs"
                    c="dimmed"
                    className={classes.moves}
                    data-named-position-moves
                  >
                    {moves}
                  </Text>
                )}
              </span>
              <Text component="span" fz="xs" c="dimmed" className={classes.counts}>
                {t("Notation.Focus.Lines", { count: entry.lines })}
                {entry.due !== undefined && entry.due > 0 && (
                  <>
                    {" · "}
                    <span className={classes.due}>
                      {t("Board.Practice.Build.DueCount", { count: entry.due })}
                    </span>
                  </>
                )}
              </Text>
            </UnstyledButton>
            {hasMenu && (
              <Menu position="bottom-end" withinPortal shadow="md">
                <Menu.Target>
                  <IconAction label={t("Common.MoreOptions")} size="sm" variant="subtle">
                    <MoreHorizontal size="0.875rem" />
                  </IconAction>
                </Menu.Target>
                <Menu.Dropdown>
                  {onTrain && (
                    <Menu.Item
                      leftSection={<Target size="0.875rem" />}
                      onClick={() => onTrain(entry)}
                    >
                      {t("Board.Practice.Build.TrainPart")}
                    </Menu.Item>
                  )}
                  {onRename && (
                    <Menu.Item
                      leftSection={<Tag size="0.875rem" />}
                      onClick={() => onRename(entry)}
                    >
                      {t("Notation.Name.Rename")}
                    </Menu.Item>
                  )}
                  {onRemove && (
                    <Menu.Item
                      leftSection={<Eraser size="0.875rem" />}
                      onClick={() => onRemove(entry)}
                    >
                      {t("Notation.Name.Remove")}
                    </Menu.Item>
                  )}
                </Menu.Dropdown>
              </Menu>
            )}
          </Group>
        );
      })}
      {entries.length === 0 && (
        <Box px="xs" py={6}>
          <Text fz="xs" c="dimmed">
            {t("Board.Practice.Build.NoNamedPositions")}
          </Text>
        </Box>
      )}
    </Stack>
  );
}

/** "3...\u00a0Nf6", "2.\u00a0d4 d5 3.\u00a0exd5", or "1.\u00a0d4 … 7...\u00a0Nf6" for a long line. */
function formatLine(line: DistinguishingLine, formatSan: (san: string) => string): string {
  const numbered = (moves: readonly LineMove[]) =>
    numberMoves(
      moves.map((move) => move.san),
      moves[0].halfMoves - 1,
    ).map((move) => formatNumberedMove(move, formatSan, MOVE_NUMBER_NO_BREAK));
  if (!line.elided) return numbered(line.moves).join(" ");
  const [first, last] = line.moves;
  return `${numbered([first]).join("")} … ${numbered([last]).join("")}`;
}
