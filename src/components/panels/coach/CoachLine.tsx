import { ArrowUpRight, ListPlus } from "lucide-react";
import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { IconAction } from "@/components/common/IconAction";
import { useFormatSan } from "@/hooks/useFormatSan";
import { rootHalfMoves } from "@/utils/treeReducer";
import { EngineLinePreviewMoves, useEngineLinePreview } from "../analysis/EngineLinePreview";
import { engineLineMoveNumber } from "../analysis/EngineLineMove";
import { onKeyboardFocus } from "../analysis/previewFocus";
import classes from "./CoachPanel.module.css";

/**
 * A line's moves where no game is around (the personal Coach in the side panel): each move
 * previews the line up to it on the small board, and nothing else happens.
 */
function StandaloneMoves({
  preview,
  halfMoves,
  spokenIndex,
}: {
  preview: ReturnType<typeof useEngineLinePreview>;
  halfMoves: number;
  spokenIndex?: number;
}) {
  const formatSan = useFormatSan();
  return preview.positions.map(({ san }, index) => {
    const { isWhite, moveNumber } = engineLineMoveNumber(halfMoves, index, false);
    return (
      <span
        key={index}
        className={spokenIndex === index ? classes.spokenMove : undefined}
        data-spoken={spokenIndex === index || undefined}
        onMouseEnter={() => preview.hover(index)}
        onFocus={onKeyboardFocus(() => preview.hover(index))}
      >
        {(index === 0 || isWhite) && (
          <span className={classes.moveNumber}>{`${moveNumber}${isWhite ? "." : "..."}`}</span>
        )}
        <button
          type="button"
          className={classes.standaloneMove}
          data-previewed={preview.previewedIndex === index || undefined}
          onClick={() => preview.pin?.(index)}
        >
          {formatSan(san)}
        </button>
      </span>
    );
  });
}

/**
 * One checked line of an answer. Its moves only preview: hovering, keyboard focus or clicking shows
 * the position on a small board and never touches the game. The button at its end is the single way
 * a line gets into the game, as a variation at the position it starts from. A line of a game the
 * board does not show has a button that opens that game there instead.
 */
export function CoachLine({
  fen,
  san,
  orientation,
  standalone = false,
  spokenIndex,
  onInsert,
  openGame,
}: {
  /** The position the line starts from. */
  fen: string;
  san: string[];
  orientation: "white" | "black";
  /**
   * Shown where no game is around (the personal Coach in the side panel): the moves preview
   * without a tab's board and no insert button is shown.
   */
  standalone?: boolean;
  /**
   * The move being read aloud: marked apart from the preview, which stays as it is, and the board
   * does not move.
   */
  spokenIndex?: number;
  /** Inserts the line; absent when its starting position is not in the game. */
  onInsert?: () => void;
  /** Opens the line's own game where the line starts, when the board does not show that game. */
  openGame?: { label: string; open: () => void };
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLSpanElement>(null);
  const preview = useEngineLinePreview({
    fen,
    moves: san,
    visibleCount: Infinity,
    orientation,
    anchor: ref,
    inert: false,
    previewOnly: true,
  });
  return (
    <span
      ref={ref}
      className={classes.line}
      data-testid="coach-line"
      onMouseLeave={preview.close}
      onBlur={preview.close}
    >
      {standalone ? (
        <StandaloneMoves
          preview={preview}
          halfMoves={rootHalfMoves(fen)}
          spokenIndex={spokenIndex}
        />
      ) : (
        <EngineLinePreviewMoves
          preview={preview}
          halfMoves={rootHalfMoves(fen)}
          threat={false}
          inert={false}
          spokenIndex={spokenIndex}
          spokenClassName={classes.spokenMove}
        />
      )}
      {openGame && (
        <IconAction size="sm" variant="subtle" label={openGame.label} onClick={openGame.open}>
          <ArrowUpRight size="0.9rem" />
        </IconAction>
      )}
      {!standalone && !openGame && (
        <IconAction
          size="sm"
          variant="subtle"
          label={onInsert ? t("Coach.InsertLine") : t("Coach.InsertUnavailable")}
          disabled={!onInsert}
          onClick={onInsert}
        >
          <ListPlus size="0.9rem" />
        </IconAction>
      )}
      {preview.board}
    </span>
  );
}
