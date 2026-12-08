import { Alert, Button, Group, Loader, Stack, Text } from "@mantine/core";
import type { Color } from "chessops";
import { useAtomValue, useSetAtom } from "jotai";
import { RotateCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import AppModal from "@/components/common/AppModal";
import { CastlingRightsControl } from "@/components/common/CastlingRightsControl";
import { FreeBoardEditor } from "@/components/boards/FreeBoardEditor";
import { SideToMoveControl } from "@/components/coach/SideToMoveControl";
import { usePictureRead } from "@/components/coach/usePictureRead";
import { AiModelButton, aiSelectionHint } from "@/components/panels/coach/AiModelSelection";
import { AiNoticeModal } from "@/components/panels/coach/AiNoticeModal";
import { AiSelectionHint } from "@/components/panels/coach/AiSelectionHint";
import { bookPictureNoticeAcceptedAtom } from "@/state/coach";
import {
  assistantAvailableAtom,
  coachEnabledAtom,
  refreshAssistantAvailabilityAtom,
} from "@/state/coachAvailability";
import {
  dialogFen,
  LOW_CONFIDENCE,
  placementOf,
  positionProblem,
  presetCastling,
  turnedDialogFen,
  type PositionProblem,
} from "@/utils/book";
import { validateLessonPosition } from "@/utils/coach/notebook";
import classes from "./BookPanel.module.css";
import { turnFromFen } from "@/utils/chessops";

/** A diagram the player picked on a page, with what the device read on it. */
export interface PickedDiagram {
  /** The placement as printed, White at the bottom. */
  placement: string;
  /** The lowest square certainty, 0..=1. */
  confidence: number;
  /** The diagram cut out of the page as a JPEG data URL, for an AI reading. */
  picture: string;
}

/** The message for a position problem, each with its literal key so extraction keeps it. */
function useProblemText(): (problem: PositionProblem) => string {
  const { t } = useTranslation();
  return (problem) => {
    switch (problem) {
      case "kings":
        return t("Book.Dialog.Problem.Kings");
      case "backRankPawns":
        return t("Book.Dialog.Problem.BackRankPawns");
      case "empty":
        return t("Book.Dialog.Problem.Empty");
      case "oppositeCheck":
        return t("Book.Dialog.Problem.OppositeCheck");
      case "impossibleCheck":
        return t("Book.Dialog.Problem.ImpossibleCheck");
    }
  };
}

/**
 * "Position from the book": the recognised diagram in the free board editor, where the player
 * corrects squares, chooses the side to move (none is guessed), sets castling rights, turns the
 * board around when the book printed it from Black's side, and, with an AI connection, can read the
 * diagram with AI instead. "Analyse" hands the confirmed FEN to the panel, which puts it on the
 * board; the dialog stays open, with its edits, until the panel has done so.
 */
export function BookDiagramDialog({
  diagram,
  onClose,
  onAnalyse,
  analysing,
}: {
  diagram: PickedDiagram;
  onClose: () => void;
  onAnalyse: (fen: string) => void;
  /** The panel is putting the position on the board (or asking about unsaved changes). */
  analysing: boolean;
}) {
  const { t } = useTranslation();
  const problemText = useProblemText();
  const [turn, setTurn] = useState<Color | null>(null);
  const [fen, setFen] = useState(() =>
    dialogFen(diagram.placement, null, presetCastling(diagram.placement)),
  );

  const coachEnabled = useAtomValue(coachEnabledAtom);
  const hasConnection = useAtomValue(assistantAvailableAtom);
  const refreshAvailability = useSetAtom(refreshAssistantAvailabilityAtom);
  useEffect(() => {
    if (coachEnabled) void refreshAvailability();
  }, [coachEnabled, refreshAvailability]);
  const canUseAi = coachEnabled && hasConnection;

  const chooseTurn = useCallback((side: Color) => {
    setTurn(side);
    setFen((current) => {
      const parts = current.trim().split(/\s+/);
      parts[1] = side === "black" ? "b" : "w";
      return parts.join(" ");
    });
  }, []);

  const onEdited = useCallback(
    (edited: string) => {
      // The editor keeps the turn and castling of the FEN it was given; keep ours.
      const parts = edited.trim().split(/\s+/);
      setFen(dialogFen(parts[0] ?? "", turn, parts[2] ?? "-"));
    },
    [turn],
  );

  const problem = positionProblem(fen, turn);
  const valid = turn !== null && validateLessonPosition(fen).status === "ok" && problem === null;
  const lowConfidence = diagram.confidence < LOW_CONFIDENCE;

  return (
    <AppModal
      opened
      onClose={onClose}
      size="auto"
      title={t("Book.Dialog.Title")}
      data-testid="book-diagram-dialog"
    >
      <Stack gap="sm">
        <Group align="flex-start" gap="lg">
          <FreeBoardEditor
            fen={fen}
            onChange={onEdited}
            piecesHeight="20rem"
            boardTestId="book-diagram-board"
            belowBoard={
              // The board takes its column's width, which this row sets.
              <Group gap="xs" w="20rem">
                <Button
                  size="xs"
                  variant="default"
                  leftSection={<RotateCw size="0.875rem" aria-hidden />}
                  onClick={() => setFen((current) => turnedDialogFen(current, turn))}
                  data-testid="book-diagram-turn"
                >
                  {t("Book.Dialog.TurnBoard")}
                </Button>
              </Group>
            }
          />
          <img
            src={diagram.picture}
            alt={t("Coach.Notebook.Picture.Alt")}
            className={classes.diagramPicture}
            data-testid="book-diagram-picture"
          />
        </Group>
        {lowConfidence && (
          <Text size="sm" c="dimmed" data-testid="book-diagram-low-confidence">
            {t("Book.Dialog.CheckSquares")}
          </Text>
        )}
        <Group align="flex-start" gap="xl">
          <SideToMoveControl
            fen={fen}
            onChange={setFen}
            selection={{ side: turn, onSelect: chooseTurn }}
            testId="book-diagram-side"
          />
          <CastlingRightsControl fen={fen} onChange={setFen} />
        </Group>
        {turn === null && (
          <Text size="sm" c="dimmed" data-testid="book-diagram-choose-side">
            {t("Book.Dialog.ChooseSide")}
          </Text>
        )}
        {problem !== null && (
          <Text size="sm" c="danger" role="alert" data-testid="book-diagram-problem">
            {problemText(problem)}
          </Text>
        )}
        {canUseAi && (
          <BookAiReading
            picture={diagram.picture}
            sideToMove={turn ?? undefined}
            onRead={(readFen) => {
              const readTurn = turnFromFen(readFen) ?? "white";
              setTurn(readTurn);
              setFen(dialogFen(placementOf(readFen), readTurn, readFen.split(/\s+/)[2] ?? "-"));
            }}
          />
        )}
        <Group justify="flex-end" gap="xs">
          <Button variant="default" onClick={onClose}>
            {t("Common.Cancel")}
          </Button>
          <Button
            disabled={!valid || analysing}
            loading={analysing}
            onClick={() => {
              const checked = validateLessonPosition(fen);
              if (turn !== null && checked.status === "ok") onAnalyse(checked.fen);
            }}
            data-testid="book-diagram-analyse"
          >
            {t("Book.Dialog.Analyse")}
          </Button>
        </Group>
      </Stack>
    </AppModal>
  );
}

/** "Read with AI instead": the lesson picture's reading on the cropped diagram. */
function BookAiReading({
  picture,
  sideToMove,
  onRead,
}: {
  picture: string;
  sideToMove?: Color;
  onRead: (fen: string) => void;
}) {
  const { t } = useTranslation();
  const read = usePictureRead({
    picture,
    sideToMove,
    noticeAcceptedAtom: bookPictureNoticeAcceptedAtom,
    onRead: (fen) => onRead(fen),
  });
  const { chosen } = read.modelSelection;
  const hint = useMemo(
    () => aiSelectionHint(read.modelSelection, read.errorMessages, t),
    [read.modelSelection, read.errorMessages, t],
  );
  const held = read.reading || read.windowReadUnsettled;
  const canRead = Boolean(chosen.connection && chosen.model) && !held;
  return (
    <Stack gap="xs" data-testid="book-diagram-ai">
      <Group gap="xs" wrap="wrap">
        <AiModelButton
          state={read.modelSelection}
          errors={read.errorMessages}
          position="top-start"
          disabled={held}
        />
        {read.reading ? (
          <Group gap="xs" role="status">
            <Loader size="xs" aria-hidden />
            <Text size="sm">{t("Book.Dialog.Reading")}</Text>
            <Button
              size="compact-sm"
              variant="default"
              onClick={read.stopRead}
              disabled={read.stopping}
            >
              {t("Common.Stop")}
            </Button>
          </Group>
        ) : (
          <Button
            size="xs"
            variant="default"
            disabled={!canRead}
            onClick={read.requestRead}
            data-testid="book-diagram-read-ai"
          >
            {t("Book.Dialog.ReadWithAi", { connection: chosen.connection?.label ?? "" })}
          </Button>
        )}
      </Group>
      {hint && <AiSelectionHint text={hint} onRetry={read.modelSelection.retryModels} />}
      {read.noBoard && (
        <Text size="sm" role="status">
          {t("Book.Dialog.NoBoard")}
        </Text>
      )}
      {read.readError && (
        <Alert color="danger" variant="light" p="xs">
          <Text size="sm">{read.readError}</Text>
        </Alert>
      )}
      {read.noticeOpen && chosen.connection && (
        <AiNoticeModal
          title={t("Book.Notice.Title")}
          body={t("Book.Notice.Body", { provider: chosen.connection.label })}
          acceptLabel={t("Book.Notice.Accept")}
          onCancel={() => read.setNoticeOpen(false)}
          onAccept={read.acceptNotice}
        />
      )}
    </Stack>
  );
}
