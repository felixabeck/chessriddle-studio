import { Button, Group, Kbd, Loader, Paper, Portal, Stack, Text } from "@mantine/core";
import { makeUci } from "chessops";
import type { Key } from "@lichess-org/chessground/types";
import { lastMoveSquares, positionFromFen } from "@/utils/chessops";
import { type ReactNode, useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useAtomValue, useSetAtom, useStore as useAtomStore } from "jotai";
import { useHotkeys } from "@/hooks/useHotkeys";
import { useTranslation } from "react-i18next";
import AppModal from "@/components/common/AppModal";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { chooserArrows, continuationBrushes } from "@/components/boards/continuationArrows";
import { TreeStateContext, VariationChooserContext } from "@/components/common/TreeStateContext";
import PuzzleBoardSurface from "@/components/puzzles/PuzzleBoardSurface";
import { useFormatSan } from "@/hooks/useFormatSan";
import { useHiddenNotationArea } from "@/components/tabs/boardNotationVisibility";
import { ChessRiddleAccountCard } from "@/components/home/ChessRiddleAccountCard";
import {
  chessRiddleTrainingSessions as sessions,
  exerciseSettings,
  trainingFetchMode,
  trainingHidesEntrance,
  trainingStillBoard,
} from "@/state/chessRiddleTraining";
import { trainingSettings } from "@/state/chessRiddleTrainingSettings";
import { trainingSummary } from "@/state/chessRiddleTrainingSummary";
import { askPuzzleNoteAtom, tabsAtom } from "@/state/atoms";
import { assistantAvailableAtom } from "@/state/coachAvailability";
import { startPersonalCoachWork } from "@/state/dockMode";
import { keyMapAtom } from "@/state/keybinds";
import { requiresChessRiddleConnection } from "@/platform/chessriddle";
import {
  explainedAnswer,
  trainingEntranceSquares,
  trainingNeedsConfirmation,
} from "@/utils/chessRiddleTraining";
import { numberedMove, visualizationType } from "@/utils/trainingVisualization";
import { uciLineTree } from "@/utils/uciLine";
import { createTab, runTabCreation } from "@/utils/tabs";
import { formatKeymap } from "@/utils/formatKeymap";
import TrainingActionDock from "./TrainingActionDock";
import EvaluationBar from "./EvaluationBar";
import TrainingEngineCard from "./TrainingEngineCard";
import TrainingEvaluationCard from "./TrainingEvaluationCard";
import TrainingExplanationCard from "./TrainingExplanationCard";
import TrainingNote, {
  TRAINING_NOTE_KEY,
  TRAINING_NOTE_SAVE_KEYS,
  TrainingNoteDialog,
} from "./TrainingNote";
import TrainingSettings from "./TrainingSettings";
import TrainingTopBar from "./TrainingTopBar";
import { trainingHotkeyOptions } from "./trainingHotkeys";
import TrainingVisualizationCard from "./TrainingVisualizationCard";
import VariationTreeCard from "./VariationTreeCard";
import { difficultyOptions, motifLabel } from "./trainingLabels";
import TrainingError, { trainingErrorMessage } from "./TrainingError";
import { useTrainingSession, useTrainingTree } from "./useTrainingSession";
import { useTrainingVariationChooser } from "./useTrainingVariationChooser";
import { useTrainingVoice } from "./useTrainingVoice";
import { useWebsitePage } from "./useWebsitePage";
import classes from "./ChessRiddleTraining.module.css";

/** The website's pause at the start position before the entrance move is played. */
const ENTRANCE_DELAY_MS = 1000;

/** What a training session decides instead of the puzzle view: where Next leads, and skipping. */
export type RunStep = {
  /** There is no result to go on with, or it is being saved. */
  nextDisabled: boolean;
  /** The exercise is skipped already; only saving that is left, so no puzzle may replace it. */
  skipped: boolean;
  onNext: () => void;
  /** Goes on without an exercise that has no puzzle. */
  onSkip: () => void;
};

export default function ChessRiddleTraining({
  id,
  lead,
  onOffline,
  run,
}: {
  id: string;
  /** Stands above the panel: the source switch, or a training session's progress. */
  lead: ReactNode;
  onOffline?: () => void;
  run?: RunStep;
}) {
  const { t, i18n } = useTranslation();
  const formatSan = useFormatSan();
  const state = useTrainingSession(id);
  const settings = useSyncExternalStore(trainingSettings.subscribe, trainingSettings.get);
  const summary = useSyncExternalStore(trainingSummary.subscribe, trainingSummary.get);
  // An exercise of a training session brings its own filters; nothing of it is saved.
  const effective = exerciseSettings(trainingSettings.effective(settings), state.exercise);
  const values = exerciseSettings(settings.values, state.exercise);
  const difficultyLabel =
    difficultyOptions(t).find((option) => option.value === String(effective.difficulty))?.label ??
    "";
  // The filters of the fetch's mode: a motif for Tactics, the positional share for Mixed.
  // Mistakes keep the summary they had before the modes existed.
  const filterMode = trainingFetchMode(state.source, state.mode);
  const modeFilter =
    filterMode === "tactic"
      ? effective.motif
        ? motifLabel(effective.motif, t)
        : t("Training.Settings.AllMotifs")
      : filterMode === "mixed"
        ? t("Training.Settings.PositionalShare", {
            percentage: new Intl.NumberFormat(i18n.language, { style: "percent" }).format(
              effective.positionalPercentage / 100,
            ),
          })
        : null;
  const activeFilters =
    run && state.source === "mistakes"
      ? ""
      : modeFilter
        ? `${difficultyLabel} · ${modeFilter}`
        : difficultyLabel;
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [confirmSubmitOpen, setConfirmSubmitOpen] = useState(false);
  // The attempt whose note Next asked for (`attemptKey`), so that no later attempt opens it.
  const [askedNote, setAskedNote] = useState<string | null>(null);
  const website = useWebsitePage();
  const setTabs = useSetAtom(tabsAtom);
  const atoms = useAtomStore();
  const coachUsable = useAtomValue(assistantAvailableAtom);
  const askPuzzleNote = useAtomValue(askPuzzleNoteAtom);
  const keys = useAtomValue(keyMapAtom);
  const { puzzle, phase, verdict, treeStore, atStart, entrancePending, hint, game, opening } =
    state;
  const tree = useTrainingTree(treeStore);
  const node = tree?.currentNode();
  const voice = useTrainingVoice(id, state, values);
  const needsAccount =
    state.failedOperation !== "availability" && requiresChessRiddleConnection(state.error);
  // The area under the training column, as on the website: the engine with the verdict, before it
  // what a visualization puzzle gives instead of its position, or what the next one is asked for
  // with, or an evaluation puzzle's answer. Where none has anything to show, the Variation Tree
  // takes the height.
  const engineTree = phase === "verdict" ? treeStore : null;
  const panelKind =
    phase === "verdict" || phase === "empty" || needsAccount || (!run && !state.available)
      ? null
      : puzzle
        ? puzzle.kind
        : filterMode;
  const visualization = visualizationType(panelKind);
  const showsEvaluationCard = panelKind === "evaluation";
  const isEvaluation = puzzle?.kind === "evaluation";
  useHiddenNotationArea(!engineTree && !visualization && !showsEvaluationCard);
  // A training session asks for its own puzzles and shows no count of the mistakes.
  const inRun = run !== undefined;
  useEffect(() => {
    if (!inRun && state.available && state.phase === "idle") {
      void sessions.next(id);
      void sessions.refreshMistakeCount(id);
    }
  }, [id, inRun, state.available, state.phase]);
  useEffect(() => {
    if (!inRun && phase === "verdict") void sessions.refreshMistakeCount(id);
  }, [id, inRun, phase]);
  // The settings belong to the account: a change made on the website shows up when the user
  // comes back to Studio.
  useEffect(() => {
    const refresh = () => void trainingSettings.refresh();
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);
  const solving = phase === "solving";
  // Leaving the tab stops this pause; coming back shows the start position for a full pause again.
  useEffect(() => {
    if (!entrancePending) return;
    const timer = setTimeout(() => sessions.playEntrance(id), ENTRANCE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [id, entrancePending]);
  const hidesEntrance = trainingHidesEntrance(puzzle, phase, settings.values.showEntranceMove);
  // Turned off on the website while the start position is shown: on to the puzzle position.
  useEffect(() => {
    if (hidesEntrance && atStart) sessions.toDecision(id);
  }, [id, hidesEntrance, atStart]);
  // The half-move of an opening blunder's opening the board stands after while the line, if any,
  // starts after another one or has no move yet.
  const openingStep =
    opening && game && !tree?.position.length ? game[opening.selected] : undefined;
  const positionFen = atStart ? puzzle?.preEntranceFen : (openingStep ?? node)?.fen;
  const position = positionFen && positionFromFen(positionFen)[0];
  // The moves are entered in the Variation Tree while the board keeps what the puzzle shows. The
  // same board shows the start position, so that the entrance move slides on it.
  const still = trainingStillBoard(state, values);
  const entranceSquares =
    puzzle && puzzle.kind !== "openingBlunder" && !hidesEntrance
      ? trainingEntranceSquares(puzzle)
      : undefined;
  const shownStep = openingStep ?? node;
  const lastMove = atStart
    ? undefined
    : ((shownStep && lastMoveSquares(shownStep)) ?? entranceSquares);
  // After the verdict the board is free for analysis, as on the website.
  const canPlay = ((solving && !isEvaluation) || phase === "verdict") && !atStart;
  // The hint belongs to the position it was asked for and is gone once the position changes.
  const hintHere = solving && !atStart && hint !== null && hint.fen === node?.fen ? hint : null;
  const submit = () => {
    if (!sessions.canSubmit(id) || !tree) return;
    if (trainingNeedsConfirmation(tree.root)) setConfirmSubmitOpen(true);
    else void sessions.submit(id);
  };
  const waiting = phase === "idle" || phase === "loading" || phase === "submitting";
  const actions = sessions.actions(id, state);
  // Only a training session has an exercise that can stay without a puzzle.
  const noPuzzle = state.error === "noMatch" || phase === "empty";
  const skip = noPuzzle ? run?.onSkip : undefined;
  const anotherPuzzle = () => void sessions.next(id);
  const goOn = phase === "verdict" && run ? run.onNext : anotherPuzzle;
  const { coachAttempt } = state;
  const attemptKey = coachAttempt && `${coachAttempt.session}#${coachAttempt.number}`;
  // Asked at Next and not with the verdict: the dialog would cover the solution, and what went
  // wrong is often clear only after looking at it.
  const notePromptOn = askPuzzleNote && coachUsable;
  const asksNote = notePromptOn && coachAttempt && !coachAttempt.solved && !coachAttempt.note;
  const next = asksNote ? () => setAskedNote(attemptKey) : goOn;
  // A note needs its stored attempt, so Next waits for it instead of going on without asking.
  const storesAskedAttempt = notePromptOn && state.coachAttemptPending && !verdict?.isCorrect;
  const nextDisabled =
    phase === "verdict" && (storesAskedAttempt || (run !== undefined && run.nextDisabled));
  const markEngineAutoStarted = useCallback(() => sessions.markEngineAutoStarted(id), [id]);
  const resume = () => {
    void sessions.resume(id).then(() => sessions.refreshMistakeCount(id));
  };
  const dialogOpen = () => settingsOpen || shortcutsOpen;
  const shortcutOptions = trainingHotkeyOptions(dialogOpen);
  const { chooser, choice, onStep, play } = useTrainingVariationChooser({
    treeStore,
    scope: `${phase} ${atStart} ${opening?.selected}`,
    nextMoves: () => sessions.nextMoves(id),
    step: (action) => sessions.step(id, action),
    shortcutOptions,
    enabled: !voice?.ownsMoveKeys,
  });
  // An open chooser takes the keys, as on the website: Enter plays its move and never submits.
  useHotkeys(
    "enter,a",
    (event) => {
      if (choice) {
        if (event.key === "Enter") play();
      } else if (skip) skip();
      else if (actions.includes("next")) {
        if (!nextDisabled) next();
      } else submit();
    },
    trainingHotkeyOptions(dialogOpen, choice !== null),
  );
  useHotkeys("delete", () => !choice && sessions.undo(id), shortcutOptions);
  useHotkeys("?", () => !choice && setShortcutsOpen(true), {
    ...shortcutOptions,
    ignoreModifiers: true,
  });
  // The voice has the move keys until the first move is entered; before it there is no line to step.
  const voiceKeys = { ...shortcutOptions, enabled: voice?.ownsMoveKeys ?? false };
  useHotkeys(keys.PREVIOUS_MOVE.keys, () => voice?.goTo(voice.index - 1), voiceKeys);
  useHotkeys(keys.NEXT_MOVE.keys, () => voice?.goTo(voice.index + 1), voiceKeys);
  useHotkeys("space", () => !choice && voice?.togglePlaying(), {
    ...shortcutOptions,
    enabled: voice?.enabled ?? false,
  });
  const offlineAction = onOffline && (
    <Button variant="subtle" className={classes.offlineAction} onClick={onOffline}>
      {t("Puzzle.Source.UseOffline")}
    </Button>
  );
  const openSession = () =>
    void runTabCreation({
      // A tab of its own, so the puzzle on the board stays as it is.
      create: () => createTab({ tab: { name: t("TrainingRun.Title"), type: "training" }, setTabs }),
      onError: (error) => notifyUnlessCancelled(t("Common.Error"), error),
    });
  const openAnalysis =
    phase === "verdict" && puzzle && verdict
      ? () =>
          void runTabCreation({
            create: () =>
              createTab({
                tab: { name: t("Puzzle.AnalysisTitle"), type: "analysis" },
                setTabs,
                initialTree: uciLineTree(
                  puzzle.decisionFen,
                  verdict.correctVariation,
                  puzzle.sideToMove,
                ),
              }),
            onError: (error) => notifyUnlessCancelled(t("Common.Error"), error),
          })
      : null;
  const status = (
    <>
      {waiting && state.available !== false && (
        <Group role="status">
          <Loader size="sm" />
          <Text>{phase === "submitting" ? t("Training.Submitting") : t("Training.Loading")}</Text>
        </Group>
      )}
      {summary.error && (
        <Group gap={4} className={classes.summaryError}>
          <Text size="sm" c="warning" role="alert">
            {trainingErrorMessage(summary.error, t)}
          </Text>
          <Button
            variant="subtle"
            size="compact-xs"
            disabled={summary.loading}
            onClick={() => void trainingSummary.load()}
          >
            {t("Training.Retry")}
          </Button>
        </Group>
      )}
      {/* A failed save (the Rated choice, or a filter after the dialog closed) is shown here too. */}
      {settings.saveError && !settingsOpen && <TrainingError id={id} error={settings.saveError} />}
      {/* A puzzle that was not loaded for this reason shows it already, and its Retry reads again. */}
      {settings.error && !(settings.error === state.error && actions.includes("retry")) && (
        <Group gap={4}>
          <TrainingError id={id} error={settings.error} />
          <Button variant="subtle" onClick={() => void trainingSettings.load(true)}>
            {t("Training.Retry")}
          </Button>
        </Group>
      )}
      {state.mistakeCountError && state.mistakeCountError !== state.error && (
        <>
          <TrainingError id={id} error={state.mistakeCountError} />
          <Button variant="default" onClick={() => void sessions.refreshMistakeCount(id)}>
            {t("Training.Retry")}
          </Button>
        </>
      )}
      {state.available === false && <TrainingError id={id} error="unavailable" />}
      {state.error && !skip && <TrainingError id={id} error={state.error} />}
      {skip && <Text role="status">{t("TrainingRun.NoPuzzle")}</Text>}
      {!run && state.error === "noMatch" && settings.status === "ready" && (
        <Button onClick={() => setSettingsOpen(true)}>{t("Training.Settings.Title")}</Button>
      )}
      {state.failedOperation === "availability" && offlineAction}
      {state.upgradeError && <TrainingError id={id} error={state.upgradeError} />}
      {phase === "empty" && !skip && <Text role="status">{t("Training.NoMistakes")}</Text>}
      {solving && verdict?.tooShort && (
        <Text role="status" c="warning">
          {t("Training.TooShort")}
        </Text>
      )}
      {solving && state.inputNotice && (
        <Text role="status" c="warning">
          {
            {
              oneSolverMove: t("Training.OnlyOneMoveAllowed"),
              inputLimit: t("Training.InputLimit"),
              oneDecision: t("Training.OneDecisionMove"),
              classifyFirst: t("Training.ClassifyFirst"),
              selectOpeningMove: t("Training.SelectOpeningMove"),
            }[state.inputNotice]
          }
        </Text>
      )}
      {/* Only an opening blunder's hint, which the website never sees, leaves a fixed rating. */}
      {solving && state.hintUsed && state.ratedPin !== true && (
        <Text size="sm" c="dimmed" role="status" data-training-hint-used>
          {t("Training.HintUsed")}
        </Text>
      )}
      {solving && state.hintUsed && puzzle?.kind === "openingBlunder" && puzzle.game && (
        <Text size="sm" role="status" data-training-blunder-hint>
          {t("Training.OpeningBlunderHint", {
            move: numberedMove(puzzle.game.ply, formatSan(puzzle.game.moves[puzzle.game.ply - 1])),
          })}
        </Text>
      )}
      {/* The green square says little on a board that does not show the position. */}
      {hintHere?.square && visualization && still && still.fen !== puzzle?.decisionFen && (
        <Text size="sm" role="status" data-training-hint-square>
          {t("Training.HintSquare", { square: hintHere.square })}
        </Text>
      )}
      {hintHere && hintHere.square === null && (
        <Text size="sm" c="dimmed" role="status" data-training-no-hint>
          {t("Training.NoHint")}
        </Text>
      )}
      {solving && state.hintError && <TrainingError id={id} error={state.hintError} />}
      {solving && state.classifyError && <TrainingError id={id} error={state.classifyError} />}
    </>
  );
  return (
    <>
      <Portal target="#left" style={{ height: "100%" }}>
        <TreeStateContext.Provider value={treeStore}>
          <VariationChooserContext.Provider value={chooser}>
            {position && puzzle && (
              <PuzzleBoardSurface
                position={position}
                orientation={puzzle.sideToMove}
                lastMove={lastMove}
                still={still}
                aside={
                  isEvaluation && (
                    <EvaluationBar
                      value={state.evaluationGuess}
                      orientation={puzzle.sideToMove}
                      disabled={!solving}
                      verdict={verdict?.evaluation ?? null}
                      onChange={(value) => sessions.estimate(id, value)}
                    />
                  )
                }
                canPlay={canPlay}
                onMove={(move) =>
                  solving ? sessions.append(id, makeUci(move)) : sessions.explore(id, makeUci(move))
                }
                drawable={{
                  // A board that keeps the puzzle position shows nothing of the entered moves.
                  autoShapes: [
                    ...(hintHere?.square ? [{ orig: hintHere.square as Key, brush: "green" }] : []),
                    ...(still ? [] : chooserArrows(choice)),
                  ],
                  brushes: continuationBrushes,
                }}
                withVariationChooser
                takesKeyboard
              />
            )}
          </VariationChooserContext.Provider>
        </TreeStateContext.Provider>
      </Portal>
      <Portal target="#topRight">
        <div className={classes.column} data-training-panel>
          {lead}
          {needsAccount ? (
            <Paper withBorder className={classes.panel}>
              <Stack gap="sm" data-training-connect>
                <Text className={classes.connectPrompt}>
                  <span>{t("Training.ConnectPrompt")}</span> {t("Training.ConnectBenefits")}
                </Text>
                <ChessRiddleAccountCard onConnected={resume} />
                <div className={classes.secondaryActions} data-training-secondary-actions>
                  <Button variant="default" onClick={resume}>
                    {t("Training.TryAgain")}
                  </Button>
                  {offlineAction}
                </div>
              </Stack>
              {website.error && <TrainingError id={id} error={website.error} />}
            </Paper>
          ) : (
            <>
              <TrainingTopBar
                id={id}
                state={state}
                summary={summary}
                effective={effective}
                settingsReady={settings.status === "ready"}
                activeFilters={activeFilters}
                websitePending={website.pending}
                onOpenSettings={() => setSettingsOpen(true)}
                onOpenShortcuts={() => setShortcutsOpen(true)}
                onOpenWebsite={() => website.open({ page: "home" })}
                onOpenSession={run ? undefined : openSession}
              />
              {website.error && <TrainingError id={id} error={website.error} />}
              <VariationTreeCard
                id={id}
                state={state}
                hidesEntrance={hidesEntrance}
                status={status}
                onStep={onStep}
              />
              <TrainingActionDock
                solving={solving && !!puzzle}
                offersHint={!isEvaluation}
                canHint={!atStart}
                hintPending={state.hintPending}
                canSubmit={sessions.canSubmit(id)}
                submitLabel={
                  isEvaluation ? t("Training.Evaluation.Submit") : t("Training.SubmitSolution")
                }
                next={!skip && actions.includes("next")}
                nextLabel={run ? t("TrainingRun.Next") : t("Training.Next")}
                nextDisabled={nextDisabled}
                retry={skip !== undefined || actions.includes("retry")}
                onSkip={skip}
                skipped={run?.skipped}
                onHint={() => void sessions.hint(id)}
                onShowSolution={() => void sessions.submit(id, true)}
                onSubmit={submit}
                onNext={next}
                onRetry={skip ? anotherPuzzle : () => void sessions.retry(id)}
                classify={
                  puzzle && !puzzle.kind
                    ? {
                        pending: state.classifyPending,
                        onGuess: (type) => void sessions.classify(id, type),
                      }
                    : undefined
                }
              />
              {coachUsable && (
                // One row: the column has no height to spare for another line under the verdict.
                <Group gap="xs" grow align="stretch">
                  {state.coachAttempt && <TrainingNote id={id} attempt={state.coachAttempt} />}
                  <Button
                    variant="light"
                    size="xs"
                    data-training-coach-feedback
                    disabled={!state.coachSession?.attempts}
                    onClick={() => {
                      // The run stays open; the Coach gets its attempts so far.
                      const session = state.coachSession;
                      if (session)
                        startPersonalCoachWork(atoms, {
                          kind: "practiceFeedback",
                          practiceSession: session.id,
                          question: t("PersonalCoach.PracticeFeedback.FirstMessage"),
                        });
                    }}
                  >
                    {t("Training.CoachFeedback")}
                  </Button>
                </Group>
              )}
            </>
          )}
        </div>
      </Portal>
      <TrainingSettings id={id} opened={settingsOpen} onClose={() => setSettingsOpen(false)} />
      {coachUsable && coachAttempt && askedNote === attemptKey && (
        <TrainingNoteDialog
          id={id}
          attempt={coachAttempt}
          onClose={() => setAskedNote(null)}
          onGoOn={goOn}
        />
      )}
      <AppModal
        opened={confirmSubmitOpen}
        onClose={() => setConfirmSubmitOpen(false)}
        title={t("Training.IncompleteVariationTitle")}
      >
        <Stack>
          <Text>{t("Training.IncompleteVariationMessage")}</Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setConfirmSubmitOpen(false)}>
              {t("Common.Cancel")}
            </Button>
            <Button
              onClick={() => {
                setConfirmSubmitOpen(false);
                void sessions.submit(id);
              }}
            >
              {t("Training.Submit")}
            </Button>
          </Group>
        </Stack>
      </AppModal>
      <AppModal
        opened={state.replacement !== null}
        onClose={() => sessions.settleReplacement(id, false)}
        title={t("Training.ReplaceLineTitle")}
      >
        <Stack>
          <Text>{t("Training.ReplaceLineMessage")}</Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => sessions.settleReplacement(id, false)}>
              {t("Common.Cancel")}
            </Button>
            <Button onClick={() => sessions.settleReplacement(id, true)}>
              {t("Training.ReplaceLineAction")}
            </Button>
          </Group>
        </Stack>
      </AppModal>
      <AppModal
        opened={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
        title={t("Training.Shortcuts.Title")}
      >
        <dl className={classes.shortcuts}>
          <dt>
            <Group gap={4}>
              <Kbd>{formatKeymap("Enter")}</Kbd>
              <Kbd>{formatKeymap("A")}</Kbd>
            </Group>
          </dt>
          <dd>{t("Training.Shortcuts.SubmitAction")}</dd>
          {voice?.enabled && (
            <>
              <dt>
                <Kbd>{formatKeymap("Space")}</Kbd>
              </dt>
              <dd>{t("Training.Shortcuts.VoiceAction")}</dd>
            </>
          )}
          <dt>
            <Kbd>{formatKeymap(keys.PREVIOUS_MOVE.keys)}</Kbd>
          </dt>
          <dd>{t("Training.PreviousPosition")}</dd>
          <dt>
            <Kbd>{formatKeymap(keys.NEXT_MOVE.keys)}</Kbd>
          </dt>
          <dd>{t("Training.NextPosition")}</dd>
          <dt>
            <Kbd>{formatKeymap("Delete")}</Kbd>
          </dt>
          <dd>{t("Menu.DeleteMove")}</dd>
          {engineTree && (
            <>
              <dt>
                <Kbd>{formatKeymap(keys.PLAY_BEST_ENGINE_MOVE.keys)}</Kbd>
              </dt>
              <dd>{t("Settings.Keybinds.Actions.PLAY_BEST_ENGINE_MOVE")}</dd>
              <dt>
                <Kbd>{formatKeymap(keys.TOGGLE_THREAT_MODE.keys)}</Kbd>
              </dt>
              <dd>{t("Settings.Keybinds.Actions.TOGGLE_THREAT_MODE")}</dd>
            </>
          )}
          {coachUsable && (
            <>
              <dt>
                <Kbd>{formatKeymap(TRAINING_NOTE_KEY.toUpperCase())}</Kbd>
              </dt>
              <dd>
                {t("Training.Shortcuts.NoteAction", {
                  keys: formatKeymap(TRAINING_NOTE_SAVE_KEYS),
                })}
              </dd>
            </>
          )}
          <dt>
            <Kbd>{formatKeymap("?")}</Kbd>
          </dt>
          <dd>{t("Training.Shortcuts.HelpAction")}</dd>
        </dl>
      </AppModal>
      {visualization && (
        <Portal target="#bottomRight" style={{ height: "100%" }}>
          <TrainingVisualizationCard
            id={id}
            type={visualization}
            state={state}
            values={values}
            settingsReady={settings.status === "ready"}
            voice={voice}
          />
        </Portal>
      )}
      {showsEvaluationCard && (
        <Portal target="#bottomRight" style={{ height: "100%" }}>
          <TrainingEvaluationCard
            value={state.evaluationGuess}
            disabled={!solving}
            onChange={(value) => sessions.estimate(id, value)}
          />
        </Portal>
      )}
      {engineTree && (
        <Portal target="#bottomRight" style={{ height: "100%" }}>
          <div className={classes.solved}>
            {puzzle && verdict?.explanation && (
              <TrainingExplanationCard
                explanation={verdict.explanation}
                decisionFen={puzzle.decisionFen}
                answer={explainedAnswer(verdict, engineTree.getState().root)}
                onShowMove={() => sessions.showExplainedMove(id)}
              />
            )}
            <div className={classes.engine}>
              <TrainingEngineCard
                id={id}
                treeStore={engineTree}
                // At Start the board shows the position before the entrance move, which the tree
                // does not hold.
                analysing={!atStart}
                autoStarted={state.engineAutoStarted}
                onAutoStarted={markEngineAutoStarted}
                onOpenAnalysis={openAnalysis}
              />
            </div>
          </div>
        </Portal>
      )}
    </>
  );
}
