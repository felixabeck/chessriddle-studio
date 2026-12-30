import { Alert, Button, Group, Loader, Stack, Text } from "@mantine/core";
import type { Color } from "chessops";
import type { PrimitiveAtom } from "jotai";
import { useAtomValue, useSetAtom } from "jotai";
import { RotateCw } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CoachError } from "@/bindings";
import AppModal from "@/components/common/AppModal";
import { useDiscardGuard, useFilledDraft } from "@/components/common/useDiscardGuard";
import { CastlingRightsControl } from "@/components/common/CastlingRightsControl";
import { FreeBoardEditor } from "@/components/boards/FreeBoardEditor";
import { UnavailableHint } from "@/components/common/UnavailableHint";
import { SideToMoveControl } from "@/components/coach/SideToMoveControl";
import type { useAiRead } from "@/components/coach/useAiRead";
import { type SideChoice, usePictureRead } from "@/components/coach/usePictureRead";
import { AiModelButton, aiSelectionHint } from "@/components/panels/coach/AiModelSelection";
import { AiNoticeModal } from "@/components/panels/coach/AiNoticeModal";
import { AiSelectionHint } from "@/components/panels/coach/AiSelectionHint";
import {
  assistantAvailableAtom,
  coachEnabledAtom,
  refreshAssistantAvailabilityAtom,
} from "@/state/coachAvailability";
import {
  dialogFen,
  placementOf,
  positionProblem,
  presetCastling,
  turnedDialogFen,
  type PositionProblem,
} from "@/utils/book";
import { turnFromFen } from "@/utils/chessops";
import { validateLessonPosition } from "@/utils/coach/notebook";
import classes from "./PicturePositionDialog.module.css";

/** The notice a reading asks for on a connection's first use, with its texts. */
export type PictureReadingNotice = {
  acceptedAtom: PrimitiveAtom<string[]>;
  title: string;
  body: (provider: string) => string;
  accept: string;
};

/** What the dialog's AI reading says and which messages it shows; the caller's surface. */
export type PicturePositionReading = {
  notice: PictureReadingNotice;
  /** The reading's error messages; the picture messages when absent. */
  messages?: Record<CoachError, string>;
  readLabel: (connection: string) => string;
  readingLabel: string;
  noBoardText: string;
  /** The reading only corrects a position that is already there, so its action stays quiet. */
  quiet?: boolean;
};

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

/** The FEN's en-passant field ("-" when absent). */
function enPassantOf(fen: string): string {
  return fen.trim().split(/\s+/)[3] ?? "-";
}

/** The dialog's position with a reading's en-passant square kept; clocks stay `0 1`. */
function withEnPassant(fen: string, enPassant: string): string {
  const parts = fen.trim().split(/\s+/);
  parts[3] = enPassant;
  return parts.join(" ");
}

/**
 * A board picture's position, confirmed by the player: the free board editor with the picture
 * beside it, where the player corrects squares, chooses the side to move (none is guessed), sets
 * castling rights, turns the board around when the picture shows it from Black's side, and, with
 * an AI connection, can have the picture read with AI. A reading keeps an en-passant square only
 * while it is legal (the confirmed position is checked) and choosing the other side to move
 * clears it. The main action hands the confirmed FEN to the caller; while it is off, what is missing
 * stands beside it and in its hover hint. Shared by a chess book's diagram and the pictures of a
 * Coach or Assistant question; `extra` adds the caller's own part (the book's moves reading) with
 * the confirmed position, or the reason there is none.
 */
export function PicturePositionDialog({
  title,
  testIdPrefix,
  picture,
  pictureAlt,
  startPlacement,
  belowPicture,
  chooseSideText,
  reading,
  analyseLabel,
  analysing,
  onAnalyse,
  onClose,
  extra,
}: {
  title: string;
  /** Prefixes every test id of the dialog (`book-diagram` for the book). */
  testIdPrefix: string;
  picture: string;
  pictureAlt: string;
  /** The placement the editor starts with, White at the bottom. */
  startPlacement: string;
  /** A line under the board, such as the book's "check the squares". */
  belowPicture?: ReactNode;
  /** The line asking for the side to move while none is chosen. */
  chooseSideText: string;
  reading: PicturePositionReading;
  analyseLabel: string;
  /** The caller is putting the position on a board: a reading still running is ended. */
  analysing: boolean;
  onAnalyse: (fen: string) => void;
  onClose: () => void;
  extra?: (confirmedFen: string | null, unavailable: string | null) => ReactNode;
}) {
  const { t } = useTranslation();
  const problemText = useProblemText();
  const [sideChoice, setSideChoice] = useState<SideChoice | null>(null);
  const turn = sideChoice?.side ?? null;
  const [fen, setFen] = useState(() =>
    dialogFen(startPlacement, null, presetCastling(startPlacement)),
  );

  const { changed } = useFilledDraft(JSON.stringify([turn, fen]));
  const { requestClose, question } = useDiscardGuard({
    opened: true,
    changed,
    onClose,
    testId: `${testIdPrefix}-discard`,
  });

  const coachEnabled = useAtomValue(coachEnabledAtom);
  const hasConnection = useAtomValue(assistantAvailableAtom);
  const refreshAvailability = useSetAtom(refreshAssistantAvailabilityAtom);
  useEffect(() => {
    if (coachEnabled) void refreshAvailability();
  }, [coachEnabled, refreshAvailability]);
  const canUseAi = coachEnabled && hasConnection;

  const chooseTurn = useCallback((side: Color) => {
    setSideChoice({ side });
    setFen((current) => {
      const parts = current.trim().split(/\s+/);
      parts[1] = side === "black" ? "b" : "w";
      // An en-passant square belongs to the side that moved last: another side to move drops it.
      parts[3] = "-";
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
  // A position no side can have comes first: choosing a side would not help it.
  const unavailable =
    problem !== null ? problemText(problem) : turn === null ? chooseSideText : null;

  return (
    <>
      <AppModal
        opened
        pending={analysing}
        onClose={requestClose}
        size="auto"
        title={title}
        data-testid={`${testIdPrefix}-dialog`}
      >
        <Stack gap="sm">
          <Group align="flex-start" gap="lg">
            <FreeBoardEditor
              fen={fen}
              onChange={onEdited}
              boardTestId={`${testIdPrefix}-board`}
              belowBoard={
                // The board takes its column's width, which this row sets. Its height makes the
                // column as tall as the six rows of pieces beside it, so board and pieces start level.
                <Group gap="xs" w="20rem" mih="2.75rem" align="flex-start">
                  <Button
                    size="xs"
                    variant="default"
                    leftSection={<RotateCw size="0.875rem" aria-hidden />}
                    onClick={() => setFen((current) => turnedDialogFen(current, turn))}
                    data-testid={`${testIdPrefix}-turn`}
                  >
                    {t("Book.Dialog.TurnBoard")}
                  </Button>
                </Group>
              }
            />
            <Stack gap="sm" className={classes.pictureColumn}>
              <img
                src={picture}
                alt={pictureAlt}
                className={classes.picture}
                data-testid={`${testIdPrefix}-picture`}
              />
              {canUseAi && (
                <PictureAiReading
                  testIdPrefix={testIdPrefix}
                  picture={picture}
                  sideChoice={sideChoice ?? undefined}
                  analysing={analysing}
                  reading={reading}
                  onRead={(readFen) => {
                    const readTurn = turnFromFen(readFen) ?? "white";
                    setSideChoice({ side: readTurn });
                    setFen(
                      withEnPassant(
                        dialogFen(placementOf(readFen), readTurn, readFen.split(/\s+/)[2] ?? "-"),
                        enPassantOf(readFen),
                      ),
                    );
                  }}
                />
              )}
            </Stack>
          </Group>
          {belowPicture}
          <Group align="flex-start" gap="xl">
            <SideToMoveControl
              fen={fen}
              onChange={setFen}
              selection={{ side: turn, onSelect: chooseTurn, label: t("Book.Dialog.WhoMoves") }}
              testId={`${testIdPrefix}-side`}
            />
            <CastlingRightsControl fen={fen} onChange={setFen} onlyPossible />
          </Group>
          {canUseAi && extra?.(confirmedFen, unavailable)}
          <Group justify="flex-end" gap="xs">
            {problem !== null ? (
              <Text
                size="sm"
                c="danger"
                role="alert"
                className={classes.reason}
                data-testid={`${testIdPrefix}-problem`}
              >
                {unavailable}
              </Text>
            ) : (
              unavailable !== null && (
                <Text
                  size="sm"
                  fw={500}
                  className={classes.reason}
                  data-testid={`${testIdPrefix}-choose-side`}
                >
                  {unavailable}
                </Text>
              )
            )}
            <Button variant="default" onClick={requestClose} disabled={analysing}>
              {t("Common.Cancel")}
            </Button>
            <UnavailableHint reason={unavailable}>
              <Button
                disabled={!valid || analysing}
                loading={analysing}
                aria-description={unavailable ?? undefined}
                onClick={() => {
                  if (confirmedFen !== null) onAnalyse(confirmedFen);
                }}
                data-testid={`${testIdPrefix}-analyse`}
              >
                {analyseLabel}
              </Button>
            </UnavailableHint>
          </Group>
        </Stack>
      </AppModal>
      {question}
    </>
  );
}

export type AiReader = ReturnType<typeof useAiRead<unknown>>;

/** A running reading: what it does, with Stop. */
export function ReadingProgress({
  reader,
  label,
  stopTestId,
}: {
  reader: AiReader;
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

/** A reading's failure and the surface's notice before the first one on a connection. */
export function ReadingOutcome({
  reader,
  notice,
  errorTestId,
}: {
  reader: AiReader;
  notice: PictureReadingNotice;
  errorTestId: string;
}) {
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
          title={notice.title}
          body={notice.body(connection.label)}
          acceptLabel={notice.accept}
          onCancel={() => reader.setNoticeOpen(false)}
          onAccept={reader.acceptNotice}
        />
      )}
    </>
  );
}

/** "Read with AI": the picture's position read with the chosen connection. */
function PictureAiReading({
  testIdPrefix,
  picture,
  sideChoice,
  analysing,
  reading,
  onRead,
}: {
  testIdPrefix: string;
  picture: string;
  sideChoice?: SideChoice;
  analysing: boolean;
  reading: PicturePositionReading;
  onRead: (fen: string) => void;
}) {
  const { t } = useTranslation();
  const read = usePictureRead({
    picture,
    sideToMove: sideChoice?.side,
    sideChoice,
    noticeAcceptedAtom: reading.notice.acceptedAtom,
    onRead: (fen) => onRead(fen),
    messages: reading.messages,
  });
  // The position goes to a board: a reading still running would change it afterwards.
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
    <Stack gap="xs" data-testid={`${testIdPrefix}-ai`}>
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
            label={reading.readingLabel}
            stopTestId={`${testIdPrefix}-read-stop`}
          />
        ) : (
          <Button
            size="xs"
            variant={reading.quiet ? "subtle" : "default"}
            disabled={!canRead}
            onClick={read.requestRead}
            data-testid={`${testIdPrefix}-read-ai`}
          >
            {reading.readLabel(chosen.connection?.label ?? "")}
          </Button>
        )}
      </Group>
      {hint && <AiSelectionHint text={hint} onRetry={read.modelSelection.reconnect} />}
      {read.noBoard && (
        <Text size="sm" role="status">
          {reading.noBoardText}
        </Text>
      )}
      <ReadingOutcome
        reader={read}
        notice={reading.notice}
        errorTestId={`${testIdPrefix}-read-error`}
      />
    </Stack>
  );
}
