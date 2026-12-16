import { Button, Group, Loader, Paper, Portal, Stack, Text } from "@mantine/core";
import { type Move, opposite, parseUci } from "chessops";
import { useAtom, useAtomValue, useStore as useAtomStore } from "jotai";
import { ArrowLeft, ArrowRight, CircleCheck, CircleX, Eye, RotateCcw } from "lucide-react";
import { useContext, useEffect, useMemo, useRef } from "react";
import { useHotkeys } from "react-hotkeys-hook";
import { useTranslation } from "react-i18next";
import { continuationBrushes, reviewFocusArrows } from "@/components/boards/continuationArrows";
import trainingClasses from "@/components/chessriddle/ChessRiddleTraining.module.css";
import dockClasses from "@/components/chessriddle/TrainingActionDock.module.css";
import TrainingCardHeader from "@/components/chessriddle/TrainingCardHeader";
import { trainingHotkeyOptions } from "@/components/chessriddle/trainingHotkeys";
import { SideToMovePill } from "@/components/chessriddle/TrainingTreeParts";
import treeClasses from "@/components/chessriddle/VariationTreeCard.module.css";
import { emojiOf } from "@/components/common/iconCatalog";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import PuzzleBoardSurface from "@/components/puzzles/PuzzleBoardSurface";
import { BoardNotationVisibilityContext } from "@/components/tabs/boardNotationVisibility";
import { useFormatSan } from "@/hooks/useFormatSan";
import {
  activeUserReportsAtom,
  enginesAtom,
  type MistakePracticePhase,
  type MistakePracticeSession,
  mistakePracticeFamily,
  reportSettingsAtom,
} from "@/state/atoms";
import { pickReportEngine } from "@/state/reportSettings";
import { normalizeError } from "@/platform/errors";
import { useOwnerTabId, useTabAtom } from "@/state/tabScope";
import { positionFromFen } from "@/utils/chessops";
import { reportEngineFailure } from "./engineFailure";
import { formatBetterLine } from "./KeyMoments";
import {
  checkAttempt,
  describeAttempt,
  knownVerdict,
  nextExercise,
  startMistakePractice,
  takesAttempt,
} from "./mistakeExercises";

/**
 * "Practice mistakes": one mistake of the reviewed game at a time, on the position before it. The
 * player looks for a better move; any move the report would not mark as a mistake counts. It
 * stands in place of the analysis board, so no notation, engine line or panel gives the answer
 * away and nothing writes to the game.
 */
export default function MistakePractice({ session }: { session: MistakePracticeSession }) {
  const { t } = useTranslation();
  const formatSan = useFormatSan();
  const tabId = useOwnerTabId();
  const atoms = useAtomStore();
  const [, setSession] = useAtom(useTabAtom(mistakePracticeFamily));
  const engines = useAtomValue(enginesAtom);
  const reportSettings = useAtomValue(reportSettingsAtom);
  const setNotationHidden = useContext(BoardNotationVisibilityContext);

  // The exercise needs the board and one panel; the notation would show the game's moves.
  useEffect(() => {
    setNotationHidden(true);
    return () => setNotationHidden(false);
  }, [setNotationHidden]);

  const check = useRef<AbortController | null>(null);
  // A check belongs to this mount. Leaving the tab or the exercise cancels it and gives the try
  // back, so the board is never found locked on return.
  useEffect(
    () => () => {
      check.current?.abort();
      setSession((current) =>
        current?.phase.kind === "checking" ? { ...current, phase: { kind: "solving" } } : current,
      );
    },
    [setSession],
  );

  const { phase, side } = session;
  const exercises = session.exercises[side];
  const exercise = exercises[session.index];
  const finished = phase.kind === "finished";
  const resolved = phase.kind === "found" || phase.kind === "shown";

  const board = useMemo(() => {
    const [position] = positionFromFen(exercise.fen);
    if (!position) return null;
    const tried =
      phase.kind === "checking" || phase.kind === "found" ? parseUci(phase.attempt.uci) : undefined;
    if (tried) {
      const reached = position.clone();
      reached.play(tried);
      return { position: reached, lastMove: tried, arrows: [] };
    }
    return {
      position,
      lastMove: exercise.previousMove ?? undefined,
      arrows: reviewFocusArrows(
        position,
        exercise.playedSan,
        phase.kind === "shown" ? exercise.betterLine[0] : null,
      ),
    };
  }, [exercise, phase]);

  const setPhase = (next: MistakePracticePhase) =>
    setSession({
      ...session,
      phase: next,
      found: session.found + (next.kind === "found" ? 1 : 0),
    });

  const tryMove = async (move: Move) => {
    if (!takesAttempt(phase)) return;
    const attempt = describeAttempt(exercise.fen, move);
    if (!attempt) return;
    const known = knownVerdict(exercise, attempt);
    if (known) {
      setPhase({ kind: known === "good" ? "found" : "wrong", attempt });
      return;
    }
    const engine = pickReportEngine(reportSettings.engine, engines);
    if (!engine) {
      setPhase({ kind: "unchecked", attempt });
      return;
    }
    const controller = new AbortController();
    check.current = controller;
    const checking: MistakePracticePhase = { kind: "checking", attempt };
    setPhase(checking);
    // The verdict belongs to this try only: a shown solution, the next exercise or another game
    // replaced the phase object meanwhile.
    const settle = (kind: "found" | "wrong" | "unchecked") =>
      setSession((current) =>
        current?.phase === checking
          ? {
              ...current,
              phase: { kind, attempt },
              found: current.found + (kind === "found" ? 1 : 0),
            }
          : current,
      );
    // The background review yields its engine to the player, as it does for a report.
    atoms.set(activeUserReportsAtom, (count) => count + 1);
    try {
      const verdict = await checkAttempt({
        tab: tabId,
        engine,
        goMode: session.goMode,
        exercise,
        move,
        attempt,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      settle(verdict === "good" ? "found" : verdict === "mistake" ? "wrong" : "unchecked");
    } catch (error) {
      if (controller.signal.aborted) return;
      // A cancel from outside, such as closing the tab or the app, is no failure to report.
      if (normalizeError(error).category === "cancelled") {
        setSession((current) =>
          current?.phase === checking ? { ...current, phase: { kind: "solving" } } : current,
        );
        return;
      }
      settle("unchecked");
      notifyUnlessCancelled(t("Common.Error"), reportEngineFailure(t, error));
    } finally {
      atoms.set(activeUserReportsAtom, (count) => Math.max(0, count - 1));
    }
  };

  const showSolution = () => {
    check.current?.abort();
    setPhase({ kind: "shown" });
  };
  const next = () => setSession(nextExercise(session));
  const close = () => setSession(null);
  useHotkeys("enter", next, { ...trainingHotkeyOptions(), enabled: resolved });

  const otherSide = opposite(side);
  const otherCount = session.exercises[otherSide].length;

  return (
    <>
      <Portal target="#left" style={{ height: "100%" }}>
        {board && (
          <PuzzleBoardSurface
            position={board.position}
            orientation={side}
            lastMove={board.lastMove}
            canPlay={takesAttempt(phase)}
            onMove={(move) => void tryMove(move)}
            drawable={{ autoShapes: board.arrows, brushes: continuationBrushes }}
          />
        )}
      </Portal>
      <Portal target="#topRight" className={trainingClasses.panelContainer}>
        <div className={trainingClasses.column} data-testid="mistake-practice">
          <Paper withBorder className={treeClasses.card}>
            <TrainingCardHeader glyph={emojiOf("due")} title={t("MistakePractice.Title")}>
              {!finished && <SideToMovePill side={side} />}
            </TrainingCardHeader>
            <Stack gap="sm" className={treeClasses.body} role="status">
              {finished ? (
                <Text data-testid="mistake-practice-summary">
                  {t("MistakePractice.Summary", { found: session.found, total: exercises.length })}
                </Text>
              ) : (
                <>
                  <Text size="xs" c="dimmed">
                    {t("MistakePractice.Progress", {
                      current: session.index + 1,
                      total: exercises.length,
                    })}
                  </Text>
                  <Text size="sm">
                    {t("MistakePractice.Prompt", { move: formatSan(exercise.playedSan) })}
                  </Text>
                </>
              )}
              {phase.kind === "checking" && (
                <Group gap="xs">
                  <Loader size="xs" />
                  <Text size="sm">
                    {t("MistakePractice.Checking", { move: formatSan(phase.attempt.san) })}
                  </Text>
                </Group>
              )}
              {phase.kind === "unchecked" && (
                <Text size="sm" c="warning">
                  {t("MistakePractice.Unchecked", { move: formatSan(phase.attempt.san) })}
                </Text>
              )}
              {(phase.kind === "wrong" || phase.kind === "found") && (
                <Verdict good={phase.kind === "found"}>
                  {phase.kind === "found"
                    ? t("MistakePractice.Found", { move: formatSan(phase.attempt.san) })
                    : t("MistakePractice.Wrong", { move: formatSan(phase.attempt.san) })}
                </Verdict>
              )}
              {resolved && (
                <Text size="sm" data-testid="mistake-practice-solution">
                  {t("MistakePractice.EngineChoice", {
                    move: formatBetterLine(exercise.betterLine, exercise.halfMoves, formatSan),
                  })}
                </Text>
              )}
            </Stack>
          </Paper>
          <Paper withBorder className={dockClasses.dock}>
            <Button
              variant="default"
              leftSection={<ArrowLeft size="1rem" />}
              onClick={close}
              data-testid="mistake-practice-close"
            >
              {t("MistakePractice.BackToGame")}
            </Button>
            {finished ? (
              <>
                <Button
                  variant="default"
                  leftSection={<RotateCcw size="1rem" />}
                  onClick={() => setSession(startMistakePractice(session, side))}
                >
                  {t("MistakePractice.Again")}
                </Button>
                {otherCount > 0 && (
                  <Button onClick={() => setSession(startMistakePractice(session, otherSide))}>
                    {otherSide === "white"
                      ? t("MistakePractice.WhiteMistakes", { moves: otherCount })
                      : t("MistakePractice.BlackMistakes", { moves: otherCount })}
                  </Button>
                )}
              </>
            ) : resolved ? (
              <Button
                className={dockClasses.primary}
                rightSection={<ArrowRight size="1rem" />}
                onClick={next}
              >
                {t("MistakePractice.Next")}
              </Button>
            ) : (
              <Button variant="default" leftSection={<Eye size="1rem" />} onClick={showSolution}>
                {t("Training.ShowSolution")}
              </Button>
            )}
          </Paper>
        </div>
      </Portal>
    </>
  );
}

function Verdict({ good, children }: { good: boolean; children: string }) {
  const Icon = good ? CircleCheck : CircleX;
  return (
    <div className={treeClasses.verdict} data-correct={good} data-testid="mistake-practice-verdict">
      <span className={treeClasses.verdictIcon}>
        <Icon size="1.25rem" aria-hidden />
      </span>
      <Text size="sm" fw={600} className={treeClasses.verdictTitle}>
        {children}
      </Text>
    </div>
  );
}
