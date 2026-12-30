import { Text } from "@mantine/core";
import { ArrowUpRight } from "lucide-react";
import type { TFunction } from "i18next";
import { memo, type ReactNode, useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useFormatSan } from "@/hooks/useFormatSan";
import { useStore } from "zustand";
import type {
  PersonalAnswerGame,
  PersonalGameLink,
  PersonalPuzzleLink,
  PersonalRepertoireLink,
  PersonalSegment,
  PersonalStudioLink,
} from "@/bindings";
import { personalGameLinkLabel } from "@/components/assistant/PersonalCoachGameLink";
import type { TreeStore } from "@/state/store/tree";
import { formatMoveNumber, formatNumberedMove, numberMoves } from "@/utils/format";
import type { TreeNode } from "@/utils/treeReducer";
import {
  getBoardState,
  locateBoardState,
  locatePositionAt,
  rootHalfMoves,
} from "@/utils/treeReducer";
import { LINE_START, useEngineLinePreview } from "../analysis/EngineLinePreview";
import { onKeyboardFocus } from "../analysis/previewFocus";
import { CoachLine } from "./CoachLine";
import { CoachText, segmentStructure } from "./CoachText";
import type { SpokenRange } from "@/utils/coach/answerSpeech";
import classes from "./CoachPanel.module.css";

/** A checked move of the board's game or of one it names, as a personal answer carries it. */
export type CoachGameMove = Extract<PersonalSegment, { type: "gameMove" }>;

/** A checked line of an answer, with the position it starts from when that is not the board's. */
export type CoachAnswerLine = Extract<PersonalSegment, { type: "line" }>;

/** A link of an answer: a game of the player, a recorded puzzle, a place of the repertoire or of Studio. */
export type CoachAnswerLink =
  | { type: "game"; game: PersonalGameLink }
  | { type: "puzzle"; puzzle: PersonalPuzzleLink }
  | { type: "repertoire"; link: PersonalRepertoireLink }
  | { type: "studio"; link: PersonalStudioLink };

const NO_MOVES: string[] = [];

/** The games an answer's moves and lines are from, as seen from the board beside it. */
export type CoachAnswerGames = {
  /** The stored game of the board the question was asked at; `null` when it is not known. */
  asked: PersonalAnswerGame | null;
  /** Whether the board beside the answer shows `game`; a lookup, called while rendering. */
  shows: (game: PersonalAnswerGame) => boolean;
  /** Opens `game` at the position `fen` of it. */
  open: (game: PersonalAnswerGame, fen: string) => void;
};

/**
 * A move of a game that an answer names, numbered and in the reader's piece letters. Hovering it or
 * reaching it by keyboard shows the position after it on the preview board a line's moves use. With
 * `onGoTo` a click puts the board on the move; with `openGame` it opens the move's own game there;
 * without either (the board's game no longer has the move, or is not stored) it pins the preview,
 * as on a line's move.
 */
function CoachGameMoveButton({
  move,
  orientation,
  spoken,
  onGoTo,
  openGame,
}: {
  move: CoachGameMove;
  /** The voice is reading the sentence the move is in. */
  spoken: boolean;
  orientation: "white" | "black";
  onGoTo?: () => void;
  openGame?: { label: string; open: () => void };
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
  const act = onGoTo ?? openGame?.open;
  return (
    <span
      ref={ref}
      className={spoken ? classes.spokenText : undefined}
      data-spoken={spoken || undefined}
      onMouseEnter={show}
      onMouseLeave={preview.close}
      onFocus={onKeyboardFocus(show)}
      onBlur={preview.close}
    >
      <button
        type="button"
        className={classes.gameMove}
        aria-label={
          onGoTo
            ? t("PersonalCoach.GameMove.GoTo", { move: label })
            : openGame && t("PersonalCoach.GameMove.OpenAt", { game: openGame.label, move: label })
        }
        data-previewed={preview.previewedIndex !== null || undefined}
        onClick={() => {
          if (!act) {
            preview.pin?.(afterMove);
            return;
          }
          // The board shows the move now, and the move keys belong to it again.
          preview.close();
          act();
        }}
        data-testid="coach-game-move"
      >
        {label}
        {!onGoTo && openGame && <ArrowUpRight size="0.8em" aria-hidden />}
      </button>
      {preview.board}
    </span>
  );
}

/** How `game` is opened at a position of it; `undefined` where nothing opens games. */
function useGameOpener(games: CoachAnswerGames | undefined) {
  const { t, i18n } = useTranslation();
  return (game: PersonalAnswerGame, fen: string) =>
    games && {
      label: personalGameLinkLabel(t, game.game, i18n.language),
      open: () => games.open(game, fen),
    };
}

/**
 * A checked line of an answer. Memoized like `AnswerMove`: an answer that is being written renders
 * many times a second, and each of them looks its position up in the board's whole game.
 */
const AnswerLine = memo(function AnswerLine({
  line,
  fen,
  orientation,
  standalone,
  spokenIndex,
  insertTarget,
  games,
}: {
  line: CoachAnswerLine;
  fen: string;
  orientation: "white" | "black";
  standalone: boolean;
  spokenIndex: number | undefined;
  insertTarget?: (line: CoachAnswerLine) => (() => void) | undefined;
  games?: CoachAnswerGames;
}) {
  const { t } = useTranslation();
  const openerOf = useGameOpener(games);
  const game = line.game ?? games?.asked ?? null;
  const elsewhere = game !== null && !games?.shows(game);
  const open = elsewhere && openerOf(game, line.atFen ?? line.startFen ?? fen);
  return (
    <CoachLine
      fen={line.startFen ?? fen}
      san={line.san}
      orientation={elsewhere ? game.orientation : orientation}
      standalone={standalone}
      spokenIndex={spokenIndex}
      onInsert={elsewhere ? undefined : insertTarget?.(line)}
      openGame={
        open
          ? { label: t("PersonalCoach.Line.OpenGame", { game: open.label }), open: open.open }
          : undefined
      }
    />
  );
});

/** A checked move of an answer, going to the board's game or opening its own. */
const AnswerMove = memo(function AnswerMove({
  move,
  spoken,
  orientation,
  moveTarget,
  games,
}: {
  move: CoachGameMove;
  spoken: boolean;
  orientation: "white" | "black";
  moveTarget?: (move: CoachGameMove) => (() => void) | undefined;
  games?: CoachAnswerGames;
}) {
  const openerOf = useGameOpener(games);
  const game = move.game ?? games?.asked ?? null;
  const onGoTo = game === null || games?.shows(game) ? moveTarget?.(move) : undefined;
  return (
    <CoachGameMoveButton
      move={move}
      spoken={spoken}
      orientation={onGoTo || !game ? orientation : game.orientation}
      onGoTo={onGoTo}
      openGame={game ? openerOf(game, move.fen) : undefined}
    />
  );
});

const NOTHING_SPOKEN: readonly SpokenRange[] = [];

/**
 * An answer's prose and checked lines. Each line and each move of the board's game previews. Beside
 * a game a line is offered for insertion where `insertTarget` gives it a target and shown with an
 * unavailable button otherwise; `standalone` (no game around) shows no button. An answer links to
 * the player's games (step 9), recorded puzzles, repertoire and places of Studio: `renderLink` shows such a link. A move of the
 * board's game goes to the target `moveTarget` gives it. A move or line of a game the board does
 * not show opens that game (`games`) and never acts on the board's.
 */
export function CoachSegments({
  segments,
  fen,
  orientation,
  standalone = false,
  insertTarget,
  renderLink,
  moveTarget,
  games,
  spokenMarker = null,
  spokenRanges = NOTHING_SPOKEN,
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
  games?: CoachAnswerGames;
  /** The line move being read aloud, as `<segment>:<move>`; its chip marks it. */
  spokenMarker?: string | null;
  /** The places of the sentence being read aloud. */
  spokenRanges?: readonly SpokenRange[];
}) {
  const [spokenSegment, spokenMove] = spokenMarker?.split(":").map(Number) ?? [];
  const spokenAt = (index: number) => spokenRanges.find((range) => range.segment === index);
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
                spoken={spokenAt(index)?.text}
              />
            );
          case "line":
            return (
              <AnswerLine
                key={index}
                line={segment}
                fen={fen}
                orientation={orientation}
                standalone={standalone}
                spokenIndex={spokenSegment === index ? spokenMove : undefined}
                insertTarget={insertTarget}
                games={games}
              />
            );
          case "game":
          case "puzzle":
          case "repertoire":
          case "studio":
            return (
              <span
                key={index}
                className={spokenAt(index) ? classes.spokenText : undefined}
                data-spoken={Boolean(spokenAt(index)) || undefined}
              >
                {renderLink(segment, index)}
              </span>
            );
          case "gameMove":
            return (
              <AnswerMove
                key={index}
                move={segment}
                spoken={Boolean(spokenAt(index))}
                orientation={orientation}
                moveTarget={moveTarget}
                games={games}
              />
            );
        }
      })}
    </div>
  );
}

/** Where the node after `move` is in `root` now; the root itself is after no move. */
export function locateGameMove(root: TreeNode, move: CoachGameMove): number[] | null {
  if (move.halfMoves <= rootHalfMoves(root.fen)) return null;
  return locatePositionAt(root, move.fen, move.halfMoves);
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
          ? locatePositionAt(root, line.startFen, rootHalfMoves(line.startFen))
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
