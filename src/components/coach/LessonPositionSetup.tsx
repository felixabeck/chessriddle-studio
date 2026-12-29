import { Button, Group, Stack, Text } from "@mantine/core";
import { ArrowUpDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { BoardOrientation } from "@/bindings";
import { FreeBoardEditor } from "@/components/boards/FreeBoardEditor";
import { AppModal } from "@/components/common/AppModal";
import { useDiscardGuard, useFilledDraft } from "@/components/common/useDiscardGuard";
import { turnFromFen } from "@/utils/chessops";
import { validateLessonPosition } from "@/utils/coach/notebook";
import { boardPresetFen } from "@/components/boards/freeBoardEdits";
import classes from "./CoachPage.module.css";
import { formatNotebookFieldError } from "./NotebookEntryDialog";
import { SideToMoveControl } from "./SideToMoveControl";

/**
 * "Set up position" of the lesson dialog: a free board editor, the lesson's picture beside it to
 * copy from, Side to move, Flip board, "Starting position" and "Empty board" (both keep the side to
 * move). "Use this position" is enabled only while the lesson validation accepts the edited
 * position and writes its canonical FEN and the orientation into the dialog.
 */
export function LessonPositionSetup({
  opened,
  initialFen,
  initialOrientation,
  picture,
  onApply,
  onClose,
}: {
  opened: boolean;
  /** A valid FEN to start from: the dialog's position, else the starting position. */
  initialFen: string;
  initialOrientation: BoardOrientation;
  /** The lesson's picture as a data URL, shown beside the board when there is one. */
  picture: string | null;
  onApply: (fen: string, orientation: BoardOrientation) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [fen, setFen] = useState(initialFen);
  const [orientation, setOrientation] = useState<BoardOrientation>(initialOrientation);
  const { changed, markFilled } = useFilledDraft(JSON.stringify([fen, orientation]));
  const { requestClose, question } = useDiscardGuard({
    opened,
    changed,
    onClose,
    testId: "notebook-setup-discard",
  });

  // Each opening starts from the dialog's position at that moment; a later change of it (a reading
  // that ends while the editor is open) leaves the edits in progress alone.
  const initialRef = useRef({ fen: initialFen, orientation: initialOrientation });
  initialRef.current = { fen: initialFen, orientation: initialOrientation };
  useEffect(() => {
    if (!opened) return;
    setFen(initialRef.current.fen);
    setOrientation(initialRef.current.orientation);
    markFilled();
  }, [opened, markFilled]);

  const validation = validateLessonPosition(fen);
  const turn = turnFromFen(fen) ?? "white";

  return (
    <>
      <AppModal
        opened={opened}
        onClose={requestClose}
        title={t("Coach.Notebook.Dialog.SetUpPosition")}
        size="auto"
        centered
      >
        <Stack gap="sm" data-testid="notebook-setup">
          <Group align="flex-start" gap="lg">
            <FreeBoardEditor
              fen={fen}
              onChange={setFen}
              orientation={orientation}
              piecesHeight="24rem"
              boardTestId="notebook-setup-board"
              belowBoard={
                <Group gap="xs">
                  <Button
                    size="xs"
                    variant="default"
                    onClick={() => setFen(boardPresetFen("start", turn))}
                    data-testid="notebook-setup-start"
                  >
                    {t("Coach.Notebook.SetUp.Start")}
                  </Button>
                  <Button
                    size="xs"
                    variant="default"
                    onClick={() => setFen(boardPresetFen("empty", turn))}
                    data-testid="notebook-setup-empty"
                  >
                    {t("Coach.Notebook.SetUp.Empty")}
                  </Button>
                  <Button
                    size="xs"
                    variant="default"
                    leftSection={<ArrowUpDown size="0.875rem" strokeWidth={2} aria-hidden />}
                    onClick={() => setOrientation((prev) => (prev === "white" ? "black" : "white"))}
                    data-testid="notebook-setup-flip"
                  >
                    {t("Coach.Notebook.Dialog.FlipBoard")}
                  </Button>
                </Group>
              }
            />
            {picture && (
              <img
                src={picture}
                alt={t("Coach.Notebook.Picture.Alt")}
                className={classes.notebookSetupPicture}
                data-testid="notebook-setup-picture"
              />
            )}
          </Group>
          {/* The group keeps the control at its own width instead of the stack's full width. */}
          <Group>
            <SideToMoveControl fen={fen} onChange={setFen} testId="notebook-setup-side-to-move" />
          </Group>
          {validation.status === "error" && (
            <Text size="sm" c="danger" role="alert" data-testid="notebook-setup-error">
              {formatNotebookFieldError(t, validation.error)}
            </Text>
          )}
          <Group justify="flex-end" gap="sm">
            <Button variant="default" onClick={requestClose}>
              {t("Common.Cancel")}
            </Button>
            <Button
              disabled={validation.status !== "ok"}
              onClick={() => {
                if (validation.status === "ok") onApply(validation.fen, orientation);
              }}
              data-testid="notebook-setup-apply"
            >
              {t("Coach.Notebook.SetUp.Apply")}
            </Button>
          </Group>
        </Stack>
      </AppModal>
      {question}
    </>
  );
}
