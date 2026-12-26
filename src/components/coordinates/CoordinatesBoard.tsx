import { Box, Button, VisuallyHidden } from "@mantine/core";
import type { Key } from "@lichess-org/chessground/types";
import { useAtomValue } from "jotai";
import { type PointerEvent, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Chessground } from "@/chessground/Chessground";
import BoardFrame from "@/components/boards/BoardFrame";
import BoardSurround from "@/components/boards/BoardSurround";
import { useBoardFocusTarget } from "@/components/boards/useBoardFocusTarget";
import { showCoordinatesAtom } from "@/state/atoms";
import { type CoordinateMode, coordinatesOnBoard } from "@/state/boardSurround";
import { type CoordinateSquare, squareAt } from "@/state/coordinateSquares";
import {
  type CoordinatesRound,
  type CoordinatesRoundConfig,
  coordinatesBoardFen,
} from "@/state/coordinatesTraining";
import chessboardClasses from "@/styles/Chessboard.module.css";
import classes from "./CoordinatesBoard.module.css";

/**
 * Where the names of files and ranks stand here. The trainer's own switch decides whether they are
 * shown; a board that names every square would give each answer away.
 */
function trainerCoordinates(shown: boolean, preference: CoordinateMode): CoordinateMode {
  if (!shown) return "no";
  return preference === "outside" ? "outside" : "edge";
}

/** The squares the board colours: the one asked for in Name, the answers in Find. */
function squareClasses(round: CoordinatesRound | null): Map<Key, string> {
  const colours = new Map<Key, string>();
  if (!round) return colours;
  if (round.config.mode === "nameSquare") {
    colours.set(round.target, "coordinate-asked");
    return colours;
  }
  if (round.revealed) colours.set(round.target, "coordinate-solution");
  if (round.flash)
    colours.set(round.flash.square, round.flash.correct ? "coordinate-right" : "coordinate-wrong");
  return colours;
}

export default function CoordinatesBoard({
  config,
  round,
  onClick,
  onChoose,
}: {
  config: CoordinatesRoundConfig;
  round: CoordinatesRound | null;
  onClick: (square: CoordinateSquare) => void;
  onChoose: (choice: CoordinateSquare) => void;
}) {
  const { t } = useTranslation();
  const focusTarget = useBoardFocusTarget(config.side);
  const preference = useAtomValue(showCoordinatesAtom);
  const coordinates = trainerCoordinates(config.showCoordinates, preference);
  const naming = config.mode === "nameSquare";
  const finding = round !== null && !naming;
  const firstChoice = useRef<HTMLButtonElement>(null);
  const started = round !== null;
  // The keyboard goes on where the round goes on.
  useEffect(() => {
    if (started && naming) firstChoice.current?.focus({ preventScroll: true });
  }, [started, naming]);

  const click = (event: PointerEvent<HTMLElement>) => {
    if (!finding || event.button !== 0) return;
    // The painted board is a little smaller than its box, so the box cannot tell the square.
    const painted = event.currentTarget.querySelector("cg-board")?.getBoundingClientRect();
    if (!painted) return;
    const square = squareAt(
      event.clientX - painted.left,
      event.clientY - painted.top,
      painted.width,
      config.side,
    );
    if (square) onClick(square);
  };

  return (
    // The names to choose from are inside, so a chosen one keeps the keyboard.
    <div {...focusTarget} className={`${classes.area} ${focusTarget.className}`}>
      <div className={classes.stack} data-naming={naming || undefined}>
        <div className={classes.board}>
          <BoardFrame withVariationChooser={false}>
            <Box
              className={`${chessboardClasses.chessboard} ${classes.squares}`}
              data-coordinates-board
              data-clickable={finding || undefined}
              onPointerDown={click}
            >
              <BoardSurround orientation={config.side} coordinates={coordinates} />
              <Chessground
                {...coordinatesOnBoard(coordinates)}
                fen={coordinatesBoardFen(config.showPieces)}
                orientation={config.side}
                viewOnly
                highlight={{ lastMove: false, check: false, custom: squareClasses(round) }}
              />
              {finding && (
                <div className={classes.name} data-wrong={round.wrong || undefined}>
                  <span data-coordinates-target>{round.target}</span>
                </div>
              )}
            </Box>
          </BoardFrame>
        </div>
        {naming && (
          <div className={classes.choices}>
            {round?.choices.map((choice, index) => {
              const solution = round.revealed && choice === round.target;
              const picked = choice === round.picked;
              return (
                <Button
                  // A place keeps its button, and with it the focus, from square to square.
                  key={index}
                  ref={index === 0 ? firstChoice : undefined}
                  variant={solution || picked ? "filled" : "default"}
                  color={solution ? "success" : picked ? "danger" : undefined}
                  h="100%"
                  aria-disabled={round.revealed || undefined}
                  onClick={() => onChoose(choice)}
                  data-coordinates-choice={choice}
                >
                  {choice}
                </Button>
              );
            })}
          </div>
        )}
      </div>
      {round && (
        <VisuallyHidden role="status">
          {round.answer && (
            <span key={round.answer.count}>
              {round.answer.correct
                ? t("Coordinates.Right")
                : round.answer.solution
                  ? t("Coordinates.WrongSolution", { square: round.answer.solution })
                  : t("Coordinates.Wrong")}
            </span>
          )}
        </VisuallyHidden>
      )}
    </div>
  );
}
