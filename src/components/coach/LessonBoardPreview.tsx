import { Button, Stack } from "@mantine/core";
import type { Color } from "chessops";
import { ArrowUpDown, LayoutGrid } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { BoardOrientation } from "@/bindings";
import { MiniBoard } from "@/components/common/MiniBoard";
import type { LessonPositionValidation } from "@/utils/coach/notebook";
import classes from "./CoachPage.module.css";
import { SideToMoveControl } from "./SideToMoveControl";

/**
 * A lesson position's small board while the position is accepted, with "Side to move" and "Flip
 * board": the lesson dialog's (step 2a, P1) and a read position's on the import's review (plan
 * 5c, V3). The side-to-move control is disabled only while the text is no FEN at all, unless the
 * holder keeps a chosen side (`sideChoice`). The lesson dialog adds "Set up position" (`setUp`).
 */
export function LessonBoardPreview({
  fen,
  validation,
  orientation,
  onFenChange,
  flip,
  sideToMoveDisabled,
  sideChoice,
  setUp,
  testIdPrefix,
}: {
  /** The position field's text. */
  fen: string;
  validation: LessonPositionValidation | null;
  orientation: BoardOrientation;
  onFenChange: (fen: string) => void;
  /** "Flip board", when it is offered, and whether it is disabled. */
  flip: { onFlip: () => void; disabled: boolean } | null;
  sideToMoveDisabled: boolean;
  /** The holder's own chosen side, kept while the text is no FEN (see `SideToMoveControl`). */
  sideChoice?: { side: Color; onChange: (side: Color) => void; withoutFen: boolean };
  /** "Set up position", when it is offered, and whether it is disabled. */
  setUp?: { onOpen: () => void; disabled: boolean };
  /** `<prefix>-board-preview`, `<prefix>-side-to-move`, `<prefix>-flip-board` and
   * `<prefix>-set-up` for tests. */
  testIdPrefix: string;
}) {
  const { t } = useTranslation();
  return (
    <div className={classes.notebookDialogPreviewRow}>
      {validation?.status === "ok" && (
        <div
          className={classes.notebookDialogPreviewBoard}
          data-testid={`${testIdPrefix}-board-preview`}
        >
          <MiniBoard
            fen={validation.fen}
            orientation={orientation}
            turnColor={validation.position.turn}
            check={validation.position.isCheck()}
          />
        </div>
      )}
      <Stack gap="xs" align="flex-start">
        <SideToMoveControl
          fen={fen}
          onChange={onFenChange}
          disabled={sideToMoveDisabled}
          chosenSide={sideChoice?.side}
          onChosenSideChange={sideChoice?.onChange}
          choiceWithoutFen={sideChoice?.withoutFen}
          testId={`${testIdPrefix}-side-to-move`}
        />
        {setUp && (
          <Button
            size="xs"
            variant="default"
            leftSection={<LayoutGrid size="0.875rem" strokeWidth={2} aria-hidden />}
            onClick={setUp.onOpen}
            disabled={setUp.disabled}
            data-testid={`${testIdPrefix}-set-up`}
          >
            {t("Coach.Notebook.Dialog.SetUpPosition")}
          </Button>
        )}
        {flip && (
          <Button
            size="xs"
            variant="default"
            leftSection={<ArrowUpDown size="0.875rem" strokeWidth={2} aria-hidden />}
            onClick={flip.onFlip}
            disabled={flip.disabled}
            data-testid={`${testIdPrefix}-flip-board`}
          >
            {t("Coach.Notebook.Dialog.FlipBoard")}
          </Button>
        )}
      </Stack>
    </div>
  );
}
