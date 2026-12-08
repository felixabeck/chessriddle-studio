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
import { type AiReadTarget, useAiRead } from "@/components/coach/useAiRead";
import { usePictureRead } from "@/components/coach/usePictureRead";
import { AiModelButton, aiSelectionHint } from "@/components/panels/coach/AiModelSelection";
import { AiNoticeModal } from "@/components/panels/coach/AiNoticeModal";
import { AiSelectionHint } from "@/components/panels/coach/AiSelectionHint";
import { useBookPictureErrorMessages } from "@/components/settings/coach/useCoachErrorMessages";
import type { BookMoves } from "@/bindings";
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

/**
 * A failure of the book itself while its moves are read (a page that could not be rendered), with
 * the message the dialog shows. A model's failure is a Coach error and has the Coach's messages.
 */
export class BookReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BookReadError";
  }
}

/** Reads the book's moves after the diagram from the confirmed position (the panel's pages). */
export type ReadBookMoves = (
  target: AiReadTarget,
  fen: string,
  signal: AbortSignal,
) => Promise<BookMoves>;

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
 * board; "Analyse with the book's moves" first has the AI read the book's moves from that position
 * and hands them over instead. The dialog stays open, with its edits, until the panel is done.
 */
export function BookDiagramDialog({
  diagram,
  onClose,
  onAnalyse,
  readMoves,
  onAnalyseMoves,
  analysing,
}: {
  diagram: PickedDiagram;
  onClose: () => void;
  onAnalyse: (fen: string) => void;
  readMoves: ReadBookMoves;
  onAnalyseMoves: (moves: BookMoves) => void;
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
  const checked = validateLessonPosition(fen);
  const valid = turn !== null && checked.status === "ok" && problem === null;
  const confirmedFen = valid && checked.status === "ok" ? checked.fen : null;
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
            analysing={analysing}
            onRead={(readFen) => {
              const readTurn = turnFromFen(readFen) ?? "white";
              setTurn(readTurn);
              setFen(dialogFen(placementOf(readFen), readTurn, readFen.split(/\s+/)[2] ?? "-"));
            }}
          />
        )}
        {canUseAi && (
          <BookMovesReading
            confirmedFen={confirmedFen}
            analysing={analysing}
            readMoves={readMoves}
            onRead={onAnalyseMoves}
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
              if (confirmedFen !== null) onAnalyse(confirmedFen);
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

type BookReader = ReturnType<typeof useAiRead<unknown>>;

/** A running reading: what it does, with Stop. */
function ReadingProgress({
  reader,
  label,
  stopTestId,
}: {
  reader: BookReader;
  label: string;
  stopTestId: string;
}) {
  const { t } = useTranslation();
  return (
    <Group gap="xs" role="status">
      <Loader size="xs" aria-hidden />
      <Text size="sm">{label}</Text>
      <Button
        size="compact-sm"
        variant="default"
        onClick={reader.stopRead}
        disabled={reader.stopping}
        data-testid={stopTestId}
      >
        {t("Common.Stop")}
      </Button>
    </Group>
  );
}

/** A reading's failure and the book's notice before the first one on a connection. */
function ReadingOutcome({ reader, errorTestId }: { reader: BookReader; errorTestId: string }) {
  const { t } = useTranslation();
  const { connection } = reader.modelSelection.chosen;
  return (
    <>
      {reader.readError && (
        <Alert color="danger" variant="light" p="xs" data-testid={errorTestId}>
          <Text size="sm">{reader.readError}</Text>
        </Alert>
      )}
      {reader.noticeOpen && connection && (
        <AiNoticeModal
          title={t("Book.Notice.Title")}
          body={t("Book.Notice.Body", { provider: connection.label })}
          acceptLabel={t("Book.Notice.Accept")}
          onCancel={() => reader.setNoticeOpen(false)}
          onAccept={reader.acceptNotice}
        />
      )}
    </>
  );
}

/** "Read with AI instead": the lesson picture's reading on the cropped diagram. */
function BookAiReading({
  picture,
  sideToMove,
  analysing,
  onRead,
}: {
  picture: string;
  sideToMove?: Color;
  analysing: boolean;
  onRead: (fen: string) => void;
}) {
  const { t } = useTranslation();
  const messages = useBookPictureErrorMessages();
  const read = usePictureRead({
    picture,
    sideToMove,
    noticeAcceptedAtom: bookPictureNoticeAcceptedAtom,
    onRead: (fen) => onRead(fen),
    messages,
  });
  // The position goes to the board: a reading still running would change it afterwards.
  const { stopRead } = read;
  useEffect(() => {
    if (analysing) stopRead();
  }, [analysing, stopRead]);
  const { chosen } = read.modelSelection;
  const hint = useMemo(
    () => aiSelectionHint(read.modelSelection, read.errorMessages, t),
    [read.modelSelection, read.errorMessages, t],
  );
  const held = read.reading || read.windowReadUnsettled;
  const canRead = Boolean(chosen.connection && chosen.model) && !held && !analysing;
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
          <ReadingProgress
            reader={read}
            label={t("Book.Dialog.Reading")}
            stopTestId="book-diagram-read-stop"
          />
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
      <ReadingOutcome reader={read} errorTestId="book-diagram-read-error" />
    </Stack>
  );
}

/**
 * "Analyse with the book's moves": the AI reads the moves the book gives after the diagram from the
 * confirmed position, behind the book's notice, on the window's reading slot, with Stop. Only a
 * reading that succeeds goes on to the board; a failure stays here with its message, and the
 * position stays as it is. Changing the position, or "Analyse" taking it, ends a running reading.
 */
function BookMovesReading({
  confirmedFen,
  analysing,
  readMoves,
  onRead,
}: {
  /** The position as "Analyse" would take it; null while it is not acceptable. */
  confirmedFen: string | null;
  analysing: boolean;
  readMoves: ReadBookMoves;
  onRead: (moves: BookMoves) => void;
}) {
  const { t } = useTranslation();
  const messages = useBookPictureErrorMessages();
  const read = useCallback(
    (target: AiReadTarget, signal: AbortSignal) => {
      if (confirmedFen === null) return Promise.reject(new BookReadError(""));
      return readMoves(target, confirmedFen, signal);
    },
    [confirmedFen, readMoves],
  );
  const describeError = useCallback(
    (cause: unknown) => (cause instanceof BookReadError ? cause.message || null : undefined),
    [],
  );
  const reader = useAiRead({
    resetKey: confirmedFen,
    noticeAcceptedAtom: bookPictureNoticeAcceptedAtom,
    read,
    onResult: onRead,
    describeError,
    messages,
  });
  const { stopRead } = reader;
  useEffect(() => {
    if (analysing) stopRead();
  }, [analysing, stopRead]);
  const { chosen } = reader.modelSelection;
  const held = reader.reading || reader.windowReadUnsettled;
  const canRead =
    confirmedFen !== null && !analysing && Boolean(chosen.connection && chosen.model) && !held;
  return (
    <Stack gap="xs" data-testid="book-diagram-moves">
      {reader.reading ? (
        <ReadingProgress
          reader={reader}
          label={t("Book.Dialog.ReadingMoves")}
          stopTestId="book-diagram-moves-stop"
        />
      ) : (
        <Group>
          <Button
            size="xs"
            variant="default"
            disabled={!canRead}
            onClick={reader.requestRead}
            data-testid="book-diagram-analyse-moves"
          >
            {t("Book.Dialog.AnalyseWithMoves")}
          </Button>
        </Group>
      )}
      <ReadingOutcome reader={reader} errorTestId="book-diagram-moves-error" />
    </Stack>
  );
}
