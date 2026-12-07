import { Text } from "@mantine/core";
import type { TFunction } from "i18next";
import { memo, type ReactNode, useCallback, useContext, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useFormatSan } from "@/hooks/useFormatSan";
import { useStore } from "zustand";
import type { PersonalGameLink, PersonalSegment } from "@/bindings";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { useCoachErrorMessages } from "@/components/settings/coach/useCoachErrorMessages";
import type { CoachAnswerMessage, CoachMessage, CoachRunningTurn } from "@/state/coachSession";
import type { TreeStore } from "@/state/store/tree";
import { formatMoveNumber, formatNumberedMove, numberMoves } from "@/utils/format";
import type { TreeNode } from "@/utils/treeReducer";
import { getBoardState, locateBoardState, rootHalfMoves } from "@/utils/treeReducer";
import { AiAnswerStatus, AiRunningTurnView } from "./AiTranscriptFrame";
import { CoachLine } from "./CoachLine";
import { CoachText, segmentStructure } from "./CoachText";
import classes from "./CoachPanel.module.css";

/** A checked move of the board's game, as a personal answer carries it. */
export type CoachGameMove = Extract<PersonalSegment, { type: "gameMove" }>;

/**
 * A move of the board's game that an answer names, numbered and in the reader's piece letters.
 * With `onGoTo` it is a button that puts the board on the move; without (in the dock, or when the
 * board's game no longer has the move) it is the move as text.
 */
function CoachGameMoveLabel({ move, onGoTo }: { move: CoachGameMove; onGoTo?: () => void }) {
  const { t } = useTranslation();
  const formatSan = useFormatSan();
  const label = `${formatMoveNumber(move.halfMoves)}${formatSan(move.san)}`;
  if (!onGoTo) return <strong>{label}</strong>;
  return (
    <button
      type="button"
      className={classes.gameMove}
      aria-label={t("PersonalCoach.GameMove.GoTo", { move: label })}
      onClick={onGoTo}
      data-testid="coach-game-move"
    >
      {label}
    </button>
  );
}

/**
 * An answer's prose and checked lines. Each line previews. Beside a game a line is offered for
 * insertion where `onInsert` is given and shown with an unavailable button otherwise; `standalone`
 * (no game around) shows no button. Shared by the board's Coach and the personal Coach (step 4),
 * whose answers also link to the player's games (step 9): `renderGame` shows such a link, and
 * without it a link shows nothing. A move of the board's game is a button where `moveTarget` gives
 * it a target, and text otherwise. The board's Coach passes its own segments, which have neither.
 */
export function CoachSegments({
  segments,
  fen,
  orientation,
  standalone = false,
  onInsert,
  renderGame,
  moveTarget,
}: {
  segments: readonly PersonalSegment[];
  /** The position the lines start from. */
  fen: string;
  orientation: "white" | "black";
  /** Shown where no game is around: lines preview without a tab's board and cannot be inserted. */
  standalone?: boolean;
  /** Inserts a line; absent when its starting position is no longer in the game. */
  onInsert?: (san: string[]) => void;
  renderGame?: (game: PersonalGameLink, key: number) => ReactNode;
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
                fen={fen}
                san={segment.san}
                orientation={orientation}
                standalone={standalone}
                onInsert={onInsert ? () => onInsert(segment.san) : undefined}
              />
            );
          case "game":
            return renderGame?.(segment.game, index) ?? null;
          case "gameMove":
            return <CoachGameMoveLabel key={index} move={segment} onGoTo={moveTarget?.(segment)} />;
        }
      })}
    </div>
  );
}

/**
 * Where an answer's lines can go in the game of `store`: they start from the position the
 * question was asked about, and the game may have changed since. Without that position there is
 * nowhere to insert.
 */
export function useCoachLineInsert(store: TreeStore, fen: string, path: readonly number[]) {
  const root = useStore(store, (state) => state.root);
  const orientation = useStore(store, (state) => state.headers.orientation) ?? "white";
  const target = useMemo(
    () => locateBoardState(root, [...path], getBoardState(fen))?.position ?? null,
    [root, path, fen],
  );
  const insert = (san: string[]) => {
    const state = store.getState();
    // Resolved again at the click: the path must index the tree as it is now.
    const position = locateBoardState(state.root, [...path], getBoardState(fen))?.position;
    if (!position) return;
    state.goToMove(position);
    state.makeMoves({ payload: san });
  };
  return { orientation, insert: target ? insert : undefined };
}

/**
 * Where a move of the board's game is in `root` now: the path of the node after the move, the one
 * with the move's position and half-move count. The answer may be shown beside another tab's game
 * or after the game changed, so the main line is only the first guess and the whole tree is
 * searched next; a move before the tree's root cannot be in it.
 */
export function locateGameMove(root: TreeNode, move: CoachGameMove): number[] | null {
  const depth = move.halfMoves - rootHalfMoves(root.fen);
  if (depth <= 0) return null;
  const mainPath: number[] = [];
  for (let node = root; mainPath.length < depth && node.children.length > 0; ) {
    mainPath.push(0);
    node = node.children[0];
  }
  return (
    locateBoardState(
      root,
      mainPath,
      getBoardState(move.fen),
      (node) => node.halfMoves === move.halfMoves,
    )?.position ?? null
  );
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

const Answer = memo(function Answer({
  message,
  newest,
}: {
  message: CoachAnswerMessage;
  newest: boolean;
}) {
  const errors = useCoachErrorMessages();
  const store = useContext(TreeStateContext)!;
  const { orientation, insert } = useCoachLineInsert(store, message.fen, message.path);
  return (
    <div data-testid="coach-answer">
      {message.segments.length > 0 && (
        <CoachSegments
          segments={message.segments}
          fen={message.fen}
          orientation={orientation}
          onInsert={insert}
        />
      )}
      <AiAnswerStatus
        state={message.state}
        error={message.error}
        errorText={message.error ? errors[message.error] : undefined}
        failedModel={message.model}
        newest={newest}
      />
      {message.failedLines !== undefined && <CoachFailedLinesNote />}
    </div>
  );
});

function Running({ turn }: { turn: CoachRunningTurn }) {
  const { t } = useTranslation();
  const formatSan = useFormatSan();
  const checking = turn.checking;
  const activity = turn.stopping
    ? t("Coach.Stopping")
    : !checking
      ? t("Coach.Thinking")
      : coachCheckingText(t, formatSan, checking);
  return (
    <AiRunningTurnView
      structured
      question={turn.question}
      text={turn.text}
      activity={activity}
      testId="coach-running"
    />
  );
}

/** The conversation of the tab: each question with its answer, then the turn that runs now. */
export function CoachTranscript({
  messages,
  running,
}: {
  messages: readonly CoachMessage[];
  running: CoachRunningTurn | null;
}) {
  return (
    <>
      {messages.map((message, index) =>
        message.role === "user" ? (
          <div key={message.id} className={classes.question} data-testid="coach-question">
            {message.text}
          </div>
        ) : (
          <Answer
            key={message.id}
            message={message}
            newest={index === messages.length - 1 && !running}
          />
        ),
      )}
      {running && !running.orphaned && <Running turn={running} />}
    </>
  );
}
