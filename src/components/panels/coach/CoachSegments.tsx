import { Text } from "@mantine/core";
import type { TFunction } from "i18next";
import { type ReactNode, useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useFormatSan } from "@/hooks/useFormatSan";
import { useStore } from "zustand";
import type { PersonalGameLink, PersonalPuzzleLink, PersonalSegment } from "@/bindings";
import type { TreeStore } from "@/state/store/tree";
import { formatMoveNumber, formatNumberedMove, numberMoves } from "@/utils/format";
import type { TreeNode } from "@/utils/treeReducer";
import { getBoardState, locateBoardState, rootHalfMoves } from "@/utils/treeReducer";
import { LINE_START, useEngineLinePreview } from "../analysis/EngineLinePreview";
import { onKeyboardFocus } from "../analysis/previewFocus";
import { CoachLine } from "./CoachLine";
import { CoachText, segmentStructure } from "./CoachText";
import classes from "./CoachPanel.module.css";

/** A checked move of the board's game, as a personal answer carries it. */
export type CoachGameMove = Extract<PersonalSegment, { type: "gameMove" }>;

/** A checked line of an answer, with the position it starts from when that is not the board's. */
export type CoachAnswerLine = Extract<PersonalSegment, { type: "line" }>;

/** A link of an answer: a game of the player, or a recorded puzzle. */
export type CoachAnswerLink =
  | { type: "game"; game: PersonalGameLink }
  | { type: "puzzle"; puzzle: PersonalPuzzleLink };

const NO_MOVES: string[] = [];

/**
 * A move of the board's game that an answer names, numbered and in the reader's piece letters.
 * Hovering it or reaching it by keyboard shows the position after it on the preview board a line's
 * moves use. With `onGoTo` a click puts the board on the move; without (in the dock, or when the
 * board's game no longer has the move) it pins the preview, as on a line's move.
 */
function CoachGameMoveButton({
  move,
  orientation,
  onGoTo,
}: {
  move: CoachGameMove;
  orientation: "white" | "black";
  onGoTo?: () => void;
}) {
  const { t } = useTranslation();
  const formatSan = useFormatSan();
  const ref = useRef<HTMLSpanElement>(null);
  // The game's move is a line of one move. An answer stored before its start was kept has only the
  // position after it, shown without the move's highlight.
  const preview = useEngineLinePreview({
    fen: move.startFen ?? move.fen,
    moves: move.startFen ? [move.san] : NO_MOVES,
    visibleCount: Infinity,
    orientation,
    anchor: ref,
    inert: false,
    previewOnly: true,
  });
  const afterMove = move.startFen ? 0 : LINE_START;
  const show = () => preview.hover(afterMove);
  const label = `${formatMoveNumber(move.halfMoves)}${formatSan(move.san)}`;
  return (
    <span
      ref={ref}
      onMouseEnter={show}
      onMouseLeave={preview.close}
      onFocus={onKeyboardFocus(show)}
      onBlur={preview.close}
    >
      <button
        type="button"
        className={classes.gameMove}
        aria-label={onGoTo && t("PersonalCoach.GameMove.GoTo", { move: label })}
        data-previewed={preview.previewedIndex !== null || undefined}
        onClick={() => {
          if (!onGoTo) {
            preview.pin?.(afterMove);
            return;
          }
          // The board shows the move now, and the move keys belong to it again.
          preview.close();
          onGoTo();
        }}
        data-testid="coach-game-move"
      >
        {label}
      </button>
      {preview.board}
    </span>
  );
}

/**
 * An answer's prose and checked lines. Each line and each move of the board's game previews. Beside
 * a game a line is offered for insertion where `insertTarget` gives it a target and shown with an
 * unavailable button otherwise; `standalone` (no game around) shows no button. An answer links to
 * the player's games (step 9) and recorded puzzles: `renderLink` shows such a link. A move of the board's game goes to
 * the target `moveTarget` gives it.
 */
export function CoachSegments({
  segments,
  fen,
  orientation,
  standalone = false,
  insertTarget,
  renderLink,
  moveTarget,
}: {
  segments: readonly PersonalSegment[];
  /** The position the question was asked about: a line without its own start begins there. */
  fen: string;
  orientation: "white" | "black";
  /** Shown where no game is around: lines preview without a tab's board and cannot be inserted. */
  standalone?: boolean;
  /**
   * The click handler that inserts a line; `undefined` when its starting position is not in the
   * game. A lookup, called while rendering.
   */
  insertTarget?: (line: CoachAnswerLine) => (() => void) | undefined;
  renderLink: (link: CoachAnswerLink, key: number) => ReactNode;
  /**
   * The click handler that takes the board to a move of its game; `undefined` when the game does
   * not hold the move. A lookup, called while rendering.
   */
  moveTarget?: (move: CoachGameMove) => (() => void) | undefined;
}) {
  return (
    <div className={classes.answer}>
      {segments.map((segment, index) => {
        switch (segment.type) {
          case "text":
            return (
              <CoachText
                key={index}
                text={segment.text}
                structure={segmentStructure(segments, index)}
              />
            );
          case "line":
            return (
              <CoachLine
                key={index}
                fen={segment.startFen ?? fen}
                san={segment.san}
                orientation={orientation}
                standalone={standalone}
                onInsert={insertTarget?.(segment)}
              />
            );
          case "game":
          case "puzzle":
            return renderLink(segment, index);
          case "gameMove":
            return (
              <CoachGameMoveButton
                key={index}
                move={segment}
                orientation={orientation}
                onGoTo={moveTarget?.(segment)}
              />
            );
        }
      })}
    </div>
  );
}

/**
 * Where a position of the board's game is in `root` now: the path of the node with the position
 * `fen` and that half-move count. The answer may be shown beside another tab's game or after the
 * game changed, so the main line is only the first guess and the whole tree is searched next; a
 * position before the tree's root cannot be in it.
 */
function locateGamePosition(root: TreeNode, fen: string, halfMoves: number): number[] | null {
  const depth = halfMoves - rootHalfMoves(root.fen);
  if (depth < 0) return null;
  const mainPath: number[] = [];
  for (let node = root; mainPath.length < depth && node.children.length > 0; ) {
    mainPath.push(0);
    node = node.children[0];
  }
  return (
    locateBoardState(root, mainPath, getBoardState(fen), (node) => node.halfMoves === halfMoves)
      ?.position ?? null
  );
}

/** Where the node after `move` is in `root` now; the root itself is after no move. */
export function locateGameMove(root: TreeNode, move: CoachGameMove): number[] | null {
  if (move.halfMoves <= rootHalfMoves(root.fen)) return null;
  return locateGamePosition(root, move.fen, move.halfMoves);
}

/**
 * Where an answer's lines can go in the game of `store`: a line starts from the position the
 * question was asked about (`fen`, at `path` then) or from its own position of the game, and the
 * game may have changed since. Without that position there is nowhere to insert. The click
 * resolves it again: the path must index the tree as it is then.
 */
export function useCoachLineInsert(store: TreeStore, fen: string, path: readonly number[]) {
  const root = useStore(store, (state) => state.root);
  const orientation = useStore(store, (state) => state.headers.orientation) ?? "white";
  const insertTarget = useCallback(
    (line: CoachAnswerLine) => {
      const locate = (root: TreeNode) =>
        line.startFen
          ? locateGamePosition(root, line.startFen, rootHalfMoves(line.startFen))
          : (locateBoardState(root, path, getBoardState(fen))?.position ?? null);
      if (!locate(root)) return undefined;
      return () => {
        const state = store.getState();
        const position = locate(state.root);
        if (!position) return;
        state.goToMove(position);
        state.makeMoves({ payload: line.san });
      };
    },
    [root, store, path, fen],
  );
  return { orientation, insertTarget };
}

/**
 * The moves of the board's game an answer names, as buttons that put the tab's board on them:
 * a move gets a target only while `store`'s tree holds its position, and the click resolves it
 * again, since the tree may have changed in between.
 */
export function useCoachGameMoves(store: TreeStore) {
  const root = useStore(store, (state) => state.root);
  return useCallback(
    (move: CoachGameMove) => {
      if (!locateGameMove(root, move)) return undefined;
      return () => {
        const state = store.getState();
        const position = locateGameMove(state.root, move);
        if (position) state.goToMove(position);
      };
    },
    [root, store],
  );
}

/** The note under an answer that some of its lines could not be verified. */
export function CoachFailedLinesNote() {
  const { t } = useTranslation();
  return (
    <Text size="xs" c="dimmed" className={classes.status}>
      {t("Coach.FailedLines")}
    </Text>
  );
}

/** The most half-moves of a checked line the activity line shows; "…" stands for the rest. */
export const MAX_SHOWN_CHECKED_PLIES = 8;

/**
 * The activity line while the engine checks, or the reference database is asked about, the
 * position or a line (empty: the position itself). A line that starts from a move of the game
 * (`startHalfMoves`, step 11b) is numbered from there; a position of the game names the game's
 * move played from it (`beforeMove`). Only the first eight half-moves of a line are shown.
 */
export function coachCheckingText(
  t: TFunction,
  formatSan: (san: string) => string,
  checking: {
    source: "engine" | "database";
    line: readonly string[];
    startHalfMoves?: number;
    beforeMove?: string;
  },
): string {
  const shown = checking.line.slice(0, MAX_SHOWN_CHECKED_PLIES);
  const moves =
    checking.startHalfMoves === undefined
      ? shown.map(formatSan)
      : numberMoves(shown, checking.startHalfMoves).map((move) =>
          formatNumberedMove(move, formatSan, ""),
        );
  const line = moves.join(" ") + (checking.line.length > MAX_SHOWN_CHECKED_PLIES ? " …" : "");
  const before =
    !line && checking.beforeMove && checking.startHalfMoves !== undefined
      ? `${formatMoveNumber(checking.startHalfMoves + 1)}${formatSan(checking.beforeMove)}`
      : null;
  if (checking.source === "database") {
    if (line) return t("Coach.LookingUpLine", { line });
    return before ? t("Coach.LookingUpBeforeMove", { move: before }) : t("Coach.LookingUpPosition");
  }
  if (line) return t("Coach.CheckingLine", { line });
  return before ? t("Coach.CheckingBeforeMove", { move: before }) : t("Coach.CheckingPosition");
}
