import { Button, Stack } from "@mantine/core";
import { ArrowUpDown } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { BoardOrientation } from "@/bindings";
import { MiniBoard } from "@/components/common/MiniBoard";
import type { LessonPositionValidation } from "@/utils/coach/notebook";
import classes from "./CoachPage.module.css";
import { SideToMoveControl } from "./SideToMoveControl";

/**
 * A lesson position's small board while the position is accepted, with "Side to move" and "Flip
 * board": the lesson dialog's (step 2a, P1) and a read position's on the import's review (plan
 * 5c, V3). The side-to-move control is disabled only while the text is no FEN at all.
 */
export function LessonBoardPreview({
  fen,
  validation,
  orientation,
  onFenChange,
  flip,
  sideToMoveDisabled,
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
  /** `<prefix>-board-preview`, `<prefix>-side-to-move` and `<prefix>-flip-board` for tests. */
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
          testId={`${testIdPrefix}-side-to-move`}
        />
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
