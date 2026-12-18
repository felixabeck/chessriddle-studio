import { UnavailableHint } from "@/components/common/UnavailableHint";
import { Button, Group, Stack, Text } from "@mantine/core";
import { useCallback, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { BookMoves } from "@/bindings";
import {
  type PictureReadingNotice,
  PicturePositionDialog,
  ReadingOutcome,
  ReadingProgress,
} from "@/components/coach/PicturePositionDialog";
import { type AiReadTarget, useAiRead } from "@/components/coach/useAiRead";
import { useBookPictureErrorMessages } from "@/components/settings/coach/useCoachErrorMessages";
import { bookPictureNoticeAcceptedAtom } from "@/state/coach";
import { LOW_CONFIDENCE } from "@/utils/book";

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

/**
 * "Position from the book": the recognised diagram in the shared picture position dialog, where
 * the player corrects squares, chooses the side to move (none is guessed), sets castling rights,
 * turns the board around when the book printed it from Black's side, and, with an AI connection,
 * can read the diagram with AI instead. The main action hands the confirmed FEN to the panel, which puts
 * it on the board; the same with the book's moves first has the AI read the book's moves from
 * that position and hands them over instead. The dialog stays open, with its edits, until the
 * panel is done.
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
  const messages = useBookPictureErrorMessages();
  const notice = useBookNotice();
  const reading = useMemo(
    () => ({
      notice,
      messages,
      readLabel: (connection: string) => t("Book.Dialog.ReadWithAi", { connection }),
      readingLabel: t("Book.Dialog.Reading"),
      noBoardText: t("Book.Dialog.NoBoard"),
      quiet: true,
    }),
    [messages, notice, t],
  );
  return (
    <PicturePositionDialog
      title={t("Book.Dialog.Title")}
      testIdPrefix="book-diagram"
      picture={diagram.picture}
      pictureAlt={t("Coach.Notebook.Picture.Alt")}
      startPlacement={diagram.placement}
      belowPicture={
        diagram.confidence < LOW_CONFIDENCE && (
          <Text size="sm" c="dimmed" data-testid="book-diagram-low-confidence">
            {t("Book.Dialog.CheckSquares")}
          </Text>
        )
      }
      chooseSideText={t("Book.Dialog.ChooseSide")}
      reading={reading}
      analyseLabel={t("Book.Dialog.Analyse")}
      analysing={analysing}
      onAnalyse={onAnalyse}
      onClose={onClose}
      extra={(confirmedFen, unavailable) => (
        <BookMovesReading
          confirmedFen={confirmedFen}
          unavailable={unavailable}
          analysing={analysing}
          readMoves={readMoves}
          onRead={onAnalyseMoves}
          notice={notice}
        />
      )}
    />
  );
}

/** The book's notice before its first reading on a connection. */
function useBookNotice(): PictureReadingNotice {
  const { t } = useTranslation();
  return useMemo(
    () => ({
      acceptedAtom: bookPictureNoticeAcceptedAtom,
      title: t("Book.Notice.Title"),
      body: (provider: string) => t("Book.Notice.Body", { provider }),
      accept: t("Book.Notice.Accept"),
    }),
    [t],
  );
}

/**
 * The main action with the book's moves: the AI reads the moves the book gives after the diagram from the
 * confirmed position, behind the book's notice, on the window's reading slot, with Stop. Only a
 * reading that succeeds goes on to the board; a failure stays here with its message, and the
 * position stays as it is. Changing the position, or the main action taking it, ends a running reading.
 */
function BookMovesReading({
  confirmedFen,
  unavailable,
  analysing,
  readMoves,
  onRead,
  notice,
}: {
  /** The position as the main action would take it; null while it is not acceptable. */
  confirmedFen: string | null;
  /** Why there is no confirmed position. */
  unavailable: string | null;
  analysing: boolean;
  readMoves: ReadBookMoves;
  onRead: (moves: BookMoves) => void;
  notice: PictureReadingNotice;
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
          <UnavailableHint reason={unavailable}>
            <Button
              size="xs"
              variant="default"
              disabled={!canRead}
              aria-description={unavailable ?? undefined}
              onClick={reader.requestRead}
              data-testid="book-diagram-analyse-moves"
            >
              {t("Book.Dialog.AnalyseWithMoves")}
            </Button>
          </UnavailableHint>
          {chosen.connection && (
            <Text size="sm" c="dimmed">
              {t("Book.Dialog.MovesReadBy", { connection: chosen.connection.label })}
            </Text>
          )}
        </Group>
      )}
      <ReadingOutcome reader={reader} notice={notice} errorTestId="book-diagram-moves-error" />
    </Stack>
  );
}
