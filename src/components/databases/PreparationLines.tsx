import { Checkbox, Select, Text, UnstyledButton } from "@mantine/core";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { fitSelectProps } from "@/components/common/fitSelectProps";
import { useFormatSan } from "@/hooks/useFormatSan";
import {
  formatNumberedLine,
  formatNumberedMove,
  MOVE_NUMBER_NO_BREAK,
  numberMoves,
} from "@/utils/format";
import type { PreparationGroup, PreparationLine } from "@/utils/opponentPreparation";
import type { DefenceOption, PreparationSelection } from "@/utils/preparationGraph";
import { formatPgnYearMonth } from "@/utils/pgnDate";
import classes from "./PlayerPreparation.module.css";
import { MoveTokens } from "@/components/common/MoveTokens";
import { formatChance, PreparationTable } from "./PreparationTable";

/** With no more lines than this every group starts open. */
const OPEN_ALL_LINES = 10;
const ALL_DEFENCES = "";

/** "You play": all of the user's moves at a position, or one of them. */
export function DefenceSelect({
  options,
  startHalfMoves,
  value,
  onChange,
}: {
  options: readonly DefenceOption[];
  /** Half-moves played before the choice, for the move number. */
  startHalfMoves: number;
  value: string | undefined;
  onChange: (san: string | null) => void;
}) {
  const { t } = useTranslation();
  const formatSan = useFormatSan();
  const data = [
    { value: ALL_DEFENCES, label: t("Databases.Preparation.AllDefences") },
    ...options.map(({ san, files }) => {
      const [move] = numberMoves([san], startHalfMoves);
      return {
        value: san,
        label: `${formatNumberedMove(move, formatSan, MOVE_NUMBER_NO_BREAK)} (${files.join(", ")})`,
      };
    }),
  ];
  const chosen = options.some((option) => option.san === value) ? value! : ALL_DEFENCES;
  return (
    <Select
      className={classes.defence}
      size="xs"
      allowDeselect={false}
      label={t("Databases.Preparation.YourMove")}
      value={chosen}
      onChange={(next) => {
        if (next === null || next === chosen) return;
        onChange(next === ALL_DEFENCES ? null : next);
      }}
      data={data}
      {...fitSelectProps(data)}
      data-preparation-defence
    />
  );
}

/** The lines the opponent plays under his first moves, each with what it trains and a tick. */
export default function PreparationLines({
  title,
  groups,
  total,
  selection,
  optionsAt,
  choices,
  disabled,
  emptyText,
  onToggleGroup,
  onToggleLine,
  onChoose,
  onOpen,
}: {
  title: string;
  groups: readonly PreparationGroup[];
  total: number;
  selection: Pick<PreparationSelection, "isGroupTicked" | "isLineTicked">;
  optionsAt: (boardState: string) => readonly DefenceOption[] | undefined;
  choices: Readonly<Record<string, string>>;
  disabled: boolean;
  emptyText: string;
  onToggleGroup: (group: PreparationGroup, ticked: boolean) => void;
  onToggleLine: (line: PreparationLine, ticked: boolean) => void;
  onChoose: (boardState: string, san: string | null) => void;
  onOpen: (line: PreparationLine) => void;
}) {
  const { t } = useTranslation();
  const formatSan = useFormatSan();
  const baseId = useId();
  const [toggled, setToggled] = useState<Readonly<Record<string, boolean>>>({});
  const lineCount = groups.reduce((sum, group) => sum + group.lines.length, 0);

  const movesText = (moves: readonly string[], startHalfMoves: number) =>
    moves.length === 0
      ? t("Databases.OpeningTree.Start")
      : formatNumberedLine(moves, startHalfMoves, formatSan, MOVE_NUMBER_NO_BREAK);

  return (
    <div className={classes.inset} data-preparation-lines>
      <Text size="sm" fw={600} mb="xs">
        {title}
      </Text>
      {groups.length === 0 ? (
        <Text size="sm" c="dimmed">
          {emptyText}
        </Text>
      ) : (
        groups.map((group, index) => {
          const id = group.key ?? "";
          const open = toggled[id] ?? lineCount <= OPEN_ALL_LINES;
          const contentId = `${baseId}-${index}`;
          const name = movesText(group.moves, group.startHalfMoves);
          const lineTicks = group.lines.map((line) => selection.isLineTicked(line.boardState));
          const ticked = selection.isGroupTicked(group.key);
          const { boardState } = group;
          const options = boardState === null ? undefined : optionsAt(boardState);
          return (
            <section key={id} className={classes.group} data-preparation-group={name}>
              <div className={classes.groupHeader}>
                <Checkbox
                  size="xs"
                  aria-label={t("Databases.Preparation.TrainGroup", { moves: name })}
                  checked={ticked && lineTicks.every(Boolean)}
                  indeterminate={lineTicks.some((tick) => tick !== ticked)}
                  onChange={(event) => onToggleGroup(group, event.currentTarget.checked)}
                />
                <UnstyledButton
                  className={classes.groupToggle}
                  aria-expanded={open}
                  aria-controls={contentId}
                  onClick={() => setToggled((previous) => ({ ...previous, [id]: !open }))}
                >
                  {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  <span className={group.key === null ? undefined : classes.gapMove}>{name}</span>
                  <span className={classes.groupFacts}>
                    {[
                      t("Databases.Preparation.GroupGames", { count: group.games }),
                      ...(group.lastPlayed
                        ? [
                            t("Databases.Preparation.LastPlayedOn", {
                              date: formatPgnYearMonth(group.lastPlayed),
                            }),
                          ]
                        : []),
                      t("Databases.Preparation.Positions", { count: group.positions }),
                    ].join(" · ")}
                  </span>
                  <span className={classes.groupChance}>{formatChance(group.chance)}</span>
                </UnstyledButton>
              </div>
              {options && boardState !== null && (
                <div className={classes.groupDefence}>
                  <DefenceSelect
                    options={options}
                    startHalfMoves={group.startHalfMoves + group.moves.length}
                    value={choices[boardState]}
                    onChange={(san) => onChoose(boardState, san)}
                  />
                </div>
              )}
              <div id={contentId} hidden={!open}>
                {open &&
                  (group.lines.length === 0 ? (
                    <Text size="xs" c="dimmed" className={classes.groupNote}>
                      {t("Databases.Preparation.LinesElsewhere")}
                    </Text>
                  ) : (
                    <PreparationTable
                      rows={group.lines}
                      total={total}
                      disabled={disabled}
                      onOpen={onOpen}
                      moveColumnHeader={t("Databases.Preparation.ColumnMoves")}
                      renderMoves={(line) => (
                        <>
                          <span className={line.moves.length > 0 ? classes.moves : undefined}>
                            <MoveTokens text={movesText(line.moves, line.startHalfMoves)} />
                          </span>
                          {line.transposes && (
                            <Text size="xs" c="dimmed" data-preparation-transposes>
                              {t("Databases.Preparation.Transposes")}
                            </Text>
                          )}
                        </>
                      )}
                      rowKey={(line) => line.boardState}
                      rowAttr="data-preparation-line-row"
                      showAllAttr="data-preparation-show-all-lines"
                      tick={{
                        isTicked: (line) => selection.isLineTicked(line.boardState),
                        label: (line) =>
                          t("Databases.Preparation.TrainGroup", {
                            moves: movesText(line.moves, line.startHalfMoves),
                          }),
                        onToggle: onToggleLine,
                      }}
                    />
                  ))}
              </div>
            </section>
          );
        })
      )}
    </div>
  );
}
