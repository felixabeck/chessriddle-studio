import clsx from "clsx";
import { Fragment, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { releasePointerFocus } from "@/components/common/MoveCell";
import moveCellClasses from "@/components/common/MoveCell.module.css";
import { useFormatSan } from "@/hooks/useFormatSan";
import classes from "./TrainingMoveList.module.css";

/**
 * A scoresheet of plain moves: part of a game that belongs to no tree. `from` is the half-move the
 * list starts after, which numbers it. With `onSelect` the moves are buttons that answer with their
 * half-move in the game; `withStart` also offers "Start" before them.
 */
export default function TrainingMoveList({
  moves,
  from,
  current,
  withStart = false,
  onSelect,
}: {
  moves: readonly string[];
  from: number;
  current?: number;
  withStart?: boolean;
  onSelect?: (ply: number) => void;
}) {
  const { t } = useTranslation();
  const formatSan = useFormatSan();
  const currentRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    currentRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [current]);
  const cell = (ply: number, text: string) => {
    if (!onSelect) return <span className={classes.move}>{text}</span>;
    const selected = ply === current;
    return (
      <button
        ref={selected ? currentRef : undefined}
        type="button"
        className={clsx(moveCellClasses.cell, classes.move, selected && classes.current)}
        aria-current={selected ? "true" : undefined}
        data-training-move={ply}
        onClick={(event) => {
          releasePointerFocus(event);
          onSelect(ply);
        }}
      >
        {text}
      </button>
    );
  };
  const last = from + moves.length;
  const firstNumber = Math.floor(from / 2) + 1;
  const rows = Array.from(
    { length: moves.length ? Math.ceil(last / 2) - firstNumber + 1 : 0 },
    (_, index) => firstNumber + index,
  );
  const san = (ply: number) => formatSan(moves[ply - from - 1]);
  return (
    <div className={classes.list} data-training-move-list>
      {withStart && <div className={classes.start}>{cell(0, t("Training.Start"))}</div>}
      {rows.map((number) => {
        const white = number * 2 - 1;
        return (
          <Fragment key={number}>
            <span className={classes.number}>{number}.</span>
            {white > from ? cell(white, san(white)) : <span className={classes.move}>…</span>}
            {white + 1 <= last ? cell(white + 1, san(white + 1)) : <span />}
          </Fragment>
        );
      })}
    </div>
  );
}
