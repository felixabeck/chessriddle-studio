import { Button, Checkbox, Group } from "@mantine/core";
import { Fragment, type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { ExplainedLabel } from "@/components/common/ExplainedLabel";
import type { LineTitle } from "@/utils/lineTitle";
import type { PreparationGap, PreparationLine } from "@/utils/opponentPreparation";
import { formatPgnYearMonth } from "@/utils/pgnDate";
import classes from "./PlayerPreparation.module.css";

/** Rows shown before "Show all". */
const INITIAL_ROW_LIMIT = 30;

export type PreparationRow = PreparationLine | PreparationGap;

/**
 * A numbered line of moves that wraps only between moves: a move such as `O-O` never breaks at
 * its hyphen. The text stays the same.
 */
export function MoveTokens({ text }: { text: string }) {
  return text.split(" ").map((token, index) => (
    <Fragment key={index}>
      {index > 0 && " "}
      <span className={classes.moveToken}>{token}</span>
    </Fragment>
  ));
}

/** A chance as whole per cent; what rounds to nothing is below 1 %. */
export function formatChance(chance: number): string {
  const percent = Math.round(chance * 100);
  return percent < 1 ? "< 1 %" : `${percent} %`;
}

function formatChapterLabel(title: LineTitle, fallback: string): string {
  const parts = [title.name, title.idea].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(" — ") : fallback;
}

/** Lines or gaps with where they stand, their moves, games, last date and chance. */
export function PreparationTable<Row extends PreparationRow>({
  rows,
  total,
  disabled,
  onOpen,
  moveColumnHeader,
  renderMoves,
  chapterLabelOf,
  rowKey,
  rowAttr,
  showAllAttr,
  tick,
}: {
  rows: readonly Row[];
  total: number;
  disabled: boolean;
  onOpen: (row: Row) => void;
  moveColumnHeader: string;
  renderMoves: (row: Row) => ReactNode;
  /** Replaces the chapter title under the file name; `null` keeps the title. */
  chapterLabelOf?: (row: Row) => string | null;
  rowKey: (row: Row) => string;
  rowAttr: "data-preparation-line-row" | "data-preparation-gap-row";
  showAllAttr: "data-preparation-show-all-lines" | "data-preparation-show-all-gaps";
  /** A leading tick per row. */
  tick?: {
    isTicked: (row: Row) => boolean;
    label: (row: Row) => string;
    onToggle: (row: Row, ticked: boolean) => void;
  };
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? rows : rows.slice(0, INITIAL_ROW_LIMIT);
  return (
    <>
      <table className={classes.table} data-ticks={tick ? "" : undefined}>
        <thead>
          <tr>
            {tick && <th className={classes.tick} aria-hidden="true" />}
            <th>{t("Databases.Preparation.ColumnLine")}</th>
            <th>{moveColumnHeader}</th>
            <th className={classes.number}>{t("Common.Games")}</th>
            <th className={classes.number}>{t("Databases.OpeningTree.LastPlayed")}</th>
            <th className={classes.number}>
              <ExplainedLabel
                label={t("Databases.Preparation.ColumnChance")}
                explanation={t("Databases.Preparation.ChanceHint")}
                className={classes.chanceHeading}
              />
            </th>
          </tr>
        </thead>
        <tbody>
          {visible.map((row) => {
            const chapterLabel =
              chapterLabelOf?.(row) ??
              formatChapterLabel(
                row.chapterTitle,
                t("Databases.Preparation.ChapterFallback", { number: row.chapter + 1 }),
              );
            return (
              <tr
                key={rowKey(row)}
                className={classes.row}
                tabIndex={0}
                aria-disabled={disabled || undefined}
                {...{ [rowAttr]: "" }}
                onClick={() => onOpen(row)}
                onKeyDown={(event) => {
                  // A key on the row's tick belongs to the tick.
                  if (event.target !== event.currentTarget) return;
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onOpen(row);
                  }
                }}
              >
                {tick && (
                  <td className={classes.tick} onClick={(event) => event.stopPropagation()}>
                    <Checkbox
                      size="xs"
                      aria-label={tick.label(row)}
                      checked={tick.isTicked(row)}
                      onChange={(event) => tick.onToggle(row, event.currentTarget.checked)}
                    />
                  </td>
                )}
                <td>
                  <div>{row.file.name}</div>
                  <div className={classes.chapterTitle}>{chapterLabel}</div>
                </td>
                <td>{renderMoves(row)}</td>
                <td className={classes.number}>
                  {total > 0
                    ? t("Databases.Preparation.GamesOfTotal", { games: row.games, total })
                    : t("Databases.Preparation.GamesCount", { games: row.games })}
                </td>
                <td className={classes.number}>{formatPgnYearMonth(row.lastPlayed)}</td>
                <td className={classes.number}>{formatChance(row.chance)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {!expanded && rows.length > INITIAL_ROW_LIMIT && (
        <Group justify="center" mt="xs">
          <Button
            size="xs"
            variant="subtle"
            onClick={() => setExpanded(true)}
            {...{ [showAllAttr]: "" }}
          >
            {t("Databases.Preparation.ShowAll", { count: rows.length })}
          </Button>
        </Group>
      )}
    </>
  );
}
