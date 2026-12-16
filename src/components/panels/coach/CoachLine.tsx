import { ListPlus } from "lucide-react";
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
}: {
  preview: ReturnType<typeof useEngineLinePreview>;
  halfMoves: number;
}) {
  const formatSan = useFormatSan();
  return preview.positions.map(({ san }, index) => {
    const { isWhite, moveNumber } = engineLineMoveNumber(halfMoves, index, false);
    return (
      <span
        key={index}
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
 * a line gets into the game, as a variation at the position it starts from.
 */
export function CoachLine({
  fen,
  san,
  orientation,
  standalone = false,
  onInsert,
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
  /** Inserts the line; absent when its starting position is not in the game. */
  onInsert?: () => void;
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
        <StandaloneMoves preview={preview} halfMoves={rootHalfMoves(fen)} />
      ) : (
        <EngineLinePreviewMoves
          preview={preview}
          halfMoves={rootHalfMoves(fen)}
          threat={false}
          inert={false}
        />
      )}
      {!standalone && (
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
