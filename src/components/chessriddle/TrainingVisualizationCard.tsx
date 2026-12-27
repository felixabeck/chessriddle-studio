import { Paper, Select, Switch } from "@mantine/core";
import { makeSquare } from "chessops";
import { roleToChar } from "chessops/util";
import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import type { TrainingPuzzle, TrainingSettings } from "@/bindings";
import { useFormatSan } from "@/hooks/useFormatSan";
import {
  type TrainingSession,
  chessRiddleTrainingSessions as sessions,
} from "@/state/chessRiddleTraining";
import {
  OFFERED_OPENING_MOVES,
  PIECES,
  PRE_MOVES,
  trainingSettings,
} from "@/state/chessRiddleTrainingSettings";
import { announcedFrom, pieceList, type VisualizationType } from "@/utils/trainingVisualization";
import TrainingCardHeader from "./TrainingCardHeader";
import OpeningPicker from "./OpeningPicker";
import TrainingMoveList from "./TrainingMoveList";
import TrainingVoiceControls, { TrainingVoiceSwitch } from "./TrainingVoiceControls";
import type { TrainingVoice } from "./useTrainingVoice";
import { TYPE_GLYPHS } from "./trainingLabels";
import classes from "./TrainingVisualizationCard.module.css";

/**
 * What a visualization puzzle gives instead of its position, in the area the engine takes after the
 * verdict: the announced moves, the pieces, or the opening with the blunder in it. Its header holds
 * the mode's own settings, so a search that found nothing can be changed here too.
 */
export default function TrainingVisualizationCard({
  id,
  type,
  state,
  values,
  settingsReady,
  voice,
}: {
  id: string;
  type: VisualizationType;
  state: TrainingSession;
  values: TrainingSettings;
  settingsReady: boolean;
  /** Reads the card aloud; null while there is nothing to read. */
  voice: TrainingVoice | null;
}) {
  const { t } = useTranslation();
  const { puzzle, game, opening, phase } = state;
  const solving = phase === "solving";
  const fixed = !settingsReady || phase === "submitting";
  /** A setting the server picks the puzzle by: a mistake or an exercise was picked already. */
  const loadsNext = (patch: Partial<TrainingSettings>) => {
    trainingSettings.change(patch);
    void sessions.next(id);
  };
  const picksPuzzle = state.source === "tactics" && !state.exercise;
  const title = {
    preMoves: t("Training.PreMoves"),
    pieceless: t("Training.Pieces"),
    openingBlunder: t("Training.OpeningMoves"),
  }[type];
  const announced = game ? game.length - 1 : PRE_MOVES.max;
  // The half-move the announced moves start after.
  const announcedAfter = game ? announcedFrom(game, values.preMoves) : 0;
  return (
    <Paper withBorder className={classes.card} data-training-visualization={type}>
      <TrainingCardHeader glyph={TYPE_GLYPHS[type]} title={title}>
        {voice && <TrainingVoiceSwitch voice={voice} disabled={!settingsReady} />}
        {type === "pieceless" && (
          <Switch
            label={t("Training.ShowPieces")}
            checked={state.piecesShown}
            disabled={!solving}
            onChange={(event) => sessions.showPieces(id, event.currentTarget.checked)}
          />
        )}
        {/* With the account's Show moves on, the board follows the opening anyway. */}
        {type === "openingBlunder" && !values.showMoves && (
          <Switch
            label={t("Training.ShowOpeningMoves")}
            checked={values.showOpeningMoves}
            disabled={fixed}
            onChange={(event) =>
              trainingSettings.change({ showOpeningMoves: event.currentTarget.checked })
            }
          />
        )}
        {type === "preMoves" && !state.exercise && (
          <CountSelect
            label={t("Training.PreMovesCount")}
            value={Math.min(values.preMoves, announced)}
            min={PRE_MOVES.min}
            max={Math.min(PRE_MOVES.max, announced)}
            disabled={fixed}
            onChange={(preMoves) => trainingSettings.change({ preMoves })}
          />
        )}
        {type === "pieceless" && picksPuzzle && (
          <CountSelect
            label={t("Training.PiecesCount")}
            value={values.pieces}
            min={PIECES.min}
            max={PIECES.max}
            disabled={fixed}
            onChange={(pieces) => loadsNext({ pieces })}
          />
        )}
        {type === "openingBlunder" && picksPuzzle && (
          <CountSelect
            label={t("Training.OpeningLength")}
            value={values.openingMoves}
            min={OFFERED_OPENING_MOVES.min}
            max={OFFERED_OPENING_MOVES.max}
            disabled={fixed}
            onChange={(openingMoves) => loadsNext({ openingMoves })}
          />
        )}
      </TrainingCardHeader>
      {type === "openingBlunder" && picksPuzzle && (
        <div className={classes.opening}>
          <OpeningPicker
            disabled={fixed}
            onChange={(opening) => {
              trainingSettings.chooseOpening(opening);
              void sessions.next(id);
            }}
          />
        </div>
      )}
      {voice?.enabled && <TrainingVoiceControls voice={voice} />}
      <div className={classes.body}>
        {type === "preMoves" && game && (
          <TrainingMoveList
            from={announcedAfter}
            moves={game.slice(announcedAfter + 1).map((step) => step.san)}
            current={voice?.enabled && voice.index > 0 ? announcedAfter + voice.index : undefined}
            onSelect={voice?.enabled ? (ply) => voice.goTo(ply - announcedAfter) : undefined}
          />
        )}
        {type === "pieceless" && puzzle && (
          <PieceList puzzle={puzzle} spoken={voice?.enabled ? voice.index : 0} />
        )}
        {type === "openingBlunder" && game && opening && (
          <TrainingMoveList
            from={0}
            moves={game.slice(1, opening.limit + 1).map((step) => step.san)}
            withStart
            current={opening.selected}
            onSelect={(ply) => (voice?.enabled ? voice.goTo(ply) : sessions.browseOpening(id, ply))}
          />
        )}
      </div>
    </Paper>
  );
}

/** A whole number from `min` to `max`; a saved `value` outside them stays on offer. */
function CountSelect({
  label,
  value,
  min,
  max,
  disabled,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  const offered = Array.from({ length: max - min + 1 }, (_, index) => min + index);
  if (!offered.includes(value)) offered.unshift(value);
  return (
    <Select
      size="xs"
      className={classes.count}
      aria-label={label}
      allowDeselect={false}
      disabled={disabled}
      value={String(value)}
      data={offered.map(String)}
      onChange={(next) => next !== null && next !== String(value) && onChange(Number(next))}
    />
  );
}

/**
 * Both sides' pieces in the reader's notation; a pawn is its square, as in a written move. `spoken`
 * counts the voice's announcements, in which each side's colour comes before its pieces.
 */
function PieceList({ puzzle, spoken }: { puzzle: TrainingPuzzle; spoken: number }) {
  const { t } = useTranslation();
  const formatSan = useFormatSan();
  const pieces = pieceList(puzzle.decisionFen);
  return (["white", "black"] as const).map((side) => {
    const heading = side === "white" ? 1 : pieces.white.length + 2;
    return (
      <p key={side} className={classes.pieces} data-training-pieces={side}>
        <span
          className={classes.side}
          data-side={side}
          data-spoken={spoken === heading || undefined}
          role="img"
          aria-label={side === "white" ? t("Fen.White") : t("Fen.Black")}
        />
        <span>
          {pieces[side].map(({ role, square }, index) => (
            <Fragment key={square}>
              {index > 0 && ", "}
              <span
                className={classes.piece}
                data-spoken={spoken === heading + index + 1 || undefined}
              >
                {formatSan(
                  `${role === "pawn" ? "" : roleToChar(role).toUpperCase()}${makeSquare(square)}`,
                )}
              </span>
            </Fragment>
          ))}
        </span>
      </p>
    );
  });
}
