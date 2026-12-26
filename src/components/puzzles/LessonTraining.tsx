import { Button, Group, Loader, Paper, Portal, Select, Stack, Text } from "@mantine/core";
import { makeSan } from "chessops/san";
import { makeUci, parseUci } from "chessops";
import { useAtom, useAtomValue } from "jotai";
import { Eye } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { useHotkeys } from "@/hooks/useHotkeys";
import { onClockReached } from "@/hooks/windowReturn";
import { useTranslation } from "react-i18next";
import { PlainMarkupBody } from "@/components/assistant/guide/GuideTopicBody";
import GameNotation from "@/components/common/GameNotation";
import {
  TreeStateContext,
  TreeStateProvider,
  VariationChooserContext,
} from "@/components/common/TreeStateContext";
import { emojiOf } from "@/components/common/iconCatalog";
import { chooserArrows, continuationBrushes } from "@/components/boards/continuationArrows";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { QualityRatingPanel } from "@/components/panels/practice/QualityRatingPanel";
import PuzzleBoardSurface from "./PuzzleBoardSurface";
import { useHiddenNotationArea } from "@/components/tabs/boardNotationVisibility";
import TrainingCardHeader from "@/components/chessriddle/TrainingCardHeader";
import TrainingEngineCard from "@/components/chessriddle/TrainingEngineCard";
import { LineNavigation, SideToMovePill } from "@/components/chessriddle/TrainingTreeParts";
import { useTrainingTree } from "@/components/chessriddle/useTrainingSession";
import { useTrainingVariationChooser } from "@/components/chessriddle/useTrainingVariationChooser";
import trainingClasses from "@/components/chessriddle/ChessRiddleTraining.module.css";
import dockClasses from "@/components/chessriddle/TrainingActionDock.module.css";
import treeClasses from "@/components/chessriddle/VariationTreeCard.module.css";
import { useFormatSan } from "@/hooks/useFormatSan";
import { tabsAtom } from "@/state/atoms";
import { coachNotebookRevisionAtom } from "@/state/coachNotebookRevision";
import { formatNotebookErrorMessage } from "@/components/coach/notebookErrorText";
import { trainingHotkeyOptions } from "@/components/chessriddle/trainingHotkeys";
import { nextContinuation } from "@/state/store/tree";
import {
  effectiveLessonGroup,
  initialLessonSession,
  lessonCard,
  lessonPrompt,
  lessonTrainingSessions as sessions,
  sameAsLesson,
} from "@/state/lessonTraining";
import { lastMoveSquares, moveSquares, positionFromFen } from "@/utils/chessops";
import { buildLessonAnalysisTree } from "@/utils/coach/notebook";
import { createTab, runTabCreation, useTabActions } from "@/utils/tabs";
import classes from "./LessonTraining.module.css";

const ALL_GROUPS = "";
const fallbackSession = initialLessonSession();

/**
 * Lesson training on the Training tab: one lesson at a time, its title hidden. The player
 * commits to one move (or, for a lesson without a line, thinks it through), reveals the lesson,
 * compares, and rates themselves; the board is free only after Reveal.
 */
export default function LessonTraining({
  id,
  sourceControl,
  onSavingChange,
}: {
  id: string;
  sourceControl: ReactNode;
  /** A rating is being saved; the source switch waits for it. */
  onSavingChange: (saving: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const formatSan = useFormatSan();
  const { updateTab } = useTabActions();
  const [tabs, setTabs] = useAtom(tabsAtom);
  const storedGroup = tabs.find((tab) => tab.value === id)?.lessonGroup ?? null;
  const notebookRevision = useAtomValue(coachNotebookRevisionAtom);
  const subscribe = useCallback((listener: () => void) => sessions.subscribe(id, listener), [id]);
  const snapshot = useCallback(() => sessions.get(id), [id]);
  const state = useSyncExternalStore(subscribe, snapshot) ?? fallbackSession;
  // A session survives the view being remounted. The player's own notebook edits raise no
  // revision, but they happen away from this view, so entering it reads the lessons again too. So
  // does another group, chosen here (after `chooseGroup` started over) or by the training day.
  useEffect(() => {
    void sessions.refresh(id, storedGroup);
  }, [id, storedGroup, notebookRevision]);
  const { nextDue: nextDueTime } = state;
  useEffect(() => {
    if (nextDueTime === null) return;
    return onClockReached(nextDueTime, () => void sessions.refresh(id, storedGroup));
  }, [id, storedGroup, nextDueTime]);

  useEffect(() => onSavingChange(state.saving), [onSavingChange, state.saving]);
  useEffect(() => () => onSavingChange(false), [onSavingChange]);

  const current = state.items.find((item) => item.entry.id === state.queue[0]);
  const prompt = useMemo(() => (current ? lessonPrompt(current) : null), [current]);
  const tree = useTrainingTree(state.treeStore);
  const node = tree?.currentNode();
  const { phase } = state;
  const revealed = phase === "revealed";
  // The engine appears with the revealed lesson; before it the area would be empty.
  const engineTree = revealed ? state.treeStore : null;
  useHiddenNotationArea(!engineTree);
  const canReveal = sessions.canReveal(state);
  const group = effectiveLessonGroup(state);

  // Before Reveal the board holds the lesson position (after the committed move, once entered);
  // afterwards it follows the revealed line.
  const entered = state.entered ? parseUci(state.entered) : undefined;
  const board = useMemo(() => {
    if (revealed && node) {
      const [position] = positionFromFen(node.fen);
      return { position, lastMove: lastMoveSquares(node) };
    }
    if (!prompt) return null;
    const position = prompt.position.clone();
    if (entered && position.isLegal(entered)) {
      position.play(entered);
      return { position, lastMove: moveSquares(prompt.position, entered) };
    }
    return { position, lastMove: undefined };
  }, [revealed, node, prompt, entered]);
  const enteredSan = useMemo(
    () =>
      prompt && entered && prompt.position.isLegal(entered)
        ? makeSan(prompt.position, entered)
        : null,
    [prompt, entered],
  );
  const same = prompt ? sameAsLesson(prompt, state.entered) : null;
  const canPlay = (phase === "thinking" && !!prompt?.answer) || revealed;
  const orientation =
    current?.entry.orientation ?? (prompt?.position.turn === "black" ? "black" : "white");

  const chooseGroup = (value: string | null) => {
    const next = value === null || value === ALL_GROUPS ? null : value;
    if (updateTab(id, (previous) => ({ ...previous, lessonGroup: next })))
      sessions.chooseGroup(id, next);
  };
  const rate = (grade: 1 | 2 | 3 | 4) => void sessions.rate(id, grade);
  const markEngineAutoStarted = useCallback(() => sessions.markEngineAutoStarted(id), [id]);
  const openAnalysis =
    revealed && current
      ? () =>
          void runTabCreation({
            create: () =>
              createTab({
                tab: { name: current.entry.title, type: "analysis" },
                setTabs,
                initialTree: buildLessonAnalysisTree(current.entry) ?? undefined,
              }),
            onError: (error) => notifyUnlessCancelled(t("Common.Error"), error),
          })
      : null;

  const shortcutOptions = trainingHotkeyOptions();
  const { chooser, choice, onStep, play } = useTrainingVariationChooser({
    treeStore: state.treeStore,
    scope: phase,
    nextMoves: () =>
      (state.treeStore && nextContinuation(state.treeStore.getState())?.children) ?? [],
    step: (action) => {
      const store = state.treeStore?.getState();
      if (!store) return;
      if (action === "first") store.goToStart();
      else if (action === "previous") store.goToPrevious();
      else if (action === "next") store.goToNext();
      else store.goToBranchEnd();
    },
    shortcutOptions,
    enabled: revealed,
  });
  const rating = { ...shortcutOptions, enabled: revealed && !state.saving && choice === null };
  useHotkeys("enter", () => (choice ? play() : sessions.reveal(id)), {
    ...trainingHotkeyOptions(undefined, choice !== null),
    enabled: canReveal || choice !== null,
  });
  // One binding per grade: the key that fired names the grade, whatever character it types.
  useHotkeys("1", () => rate(1), rating);
  useHotkeys("2", () => rate(2), rating);
  useHotkeys("3", () => rate(3), rating);
  useHotkeys("4", () => rate(4), rating);

  const nextDue =
    nextDueTime === null
      ? null
      : new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" }).format(
          nextDueTime,
        );
  const left = state.queue.length;

  return (
    <>
      <Portal target="#left" style={{ height: "100%" }}>
        <TreeStateContext.Provider value={state.treeStore}>
          <VariationChooserContext.Provider value={chooser}>
            {board && (
              <PuzzleBoardSurface
                position={board.position}
                orientation={orientation}
                lastMove={board.lastMove}
                canPlay={canPlay}
                onMove={(move) => {
                  if (revealed) state.treeStore?.getState().makeMove({ payload: move });
                  else sessions.enter(id, makeUci(move));
                }}
                drawable={{ autoShapes: chooserArrows(choice), brushes: continuationBrushes }}
                withVariationChooser
                takesKeyboard
              />
            )}
          </VariationChooserContext.Provider>
        </TreeStateContext.Provider>
      </Portal>
      <Portal target="#topRight">
        <div className={trainingClasses.column} data-lesson-training>
          {sourceControl}
          <Paper withBorder className={classes.topBar} data-lesson-training-top>
            <Select
              size="xs"
              className={classes.group}
              aria-label={t("LessonTraining.Group")}
              value={group ?? ALL_GROUPS}
              data={[
                { value: ALL_GROUPS, label: t("LessonTraining.AllGroups") },
                ...state.groups.map((name) => ({ value: name, label: name })),
              ]}
              allowDeselect={false}
              disabled={state.saving || phase === "loading" || phase === "failed"}
              onChange={chooseGroup}
            />
            {(phase === "thinking" || phase === "committed" || revealed) && (
              <Text size="xs" c="dimmed" data-lesson-training-progress>
                {t("LessonTraining.Progress", { rated: state.rated, left })}
              </Text>
            )}
          </Paper>
          <Paper
            withBorder
            className={`${treeClasses.card} ${classes.card}`}
            data-lesson-training-card
          >
            <TrainingCardHeader
              glyph={emojiOf("coachNotebook")}
              title={revealed && current ? current.entry.title : t("LessonTraining.HiddenTitle")}
            >
              {prompt && phase !== "caughtUp" && phase !== "empty" && (
                <SideToMovePill side={prompt.position.turn} />
              )}
            </TrainingCardHeader>
            <Stack gap="xs" className={treeClasses.body}>
              {phase === "loading" && (
                <Group role="status">
                  <Loader size="sm" />
                  <Text>{t("LessonTraining.Loading")}</Text>
                </Group>
              )}
              {phase === "failed" && (
                <Group gap={4}>
                  <Text size="sm" c="danger" role="alert" data-lesson-training-load-error>
                    {t("LessonTraining.LoadFailed")}{" "}
                    {state.loadError && formatNotebookErrorMessage(t, state.loadError)}
                  </Text>
                  <Button variant="subtle" onClick={() => void sessions.load(id, storedGroup)}>
                    {t("Training.Retry")}
                  </Button>
                </Group>
              )}
              {phase === "empty" && (
                <Text size="sm" role="status" data-lesson-training-empty>
                  {t("LessonTraining.Empty")}
                </Text>
              )}
              {phase === "caughtUp" && (
                <Stack gap="xs" role="status" data-lesson-training-caught-up>
                  <Text size="sm">{t("LessonTraining.CaughtUp")}</Text>
                  {nextDue && (
                    <Text size="sm" c="dimmed">
                      {t("LessonTraining.NextDue", { date: nextDue })}
                    </Text>
                  )}
                  <Button variant="default" onClick={() => sessions.trainAhead(id)}>
                    {t("LessonTraining.TrainAnyway")}
                  </Button>
                </Stack>
              )}
              {state.notice === "lessonGone" && (
                <Text size="sm" c="warning" role="status">
                  {t("LessonTraining.LessonGone")}
                </Text>
              )}
              {state.unreadable > 0 && phase !== "loading" && phase !== "failed" && (
                <Text size="xs" c="dimmed" data-lesson-training-unreadable>
                  {t("LessonTraining.Unreadable", { count: state.unreadable })}
                </Text>
              )}
              {phase === "thinking" && prompt && (
                <div className={treeClasses.empty} data-lesson-training-thinking>
                  <Text size="sm" fs="italic" c="dimmed" ta="center">
                    {prompt.answer ? t("LessonTraining.ThinkMove") : t("LessonTraining.ThinkPlan")}
                  </Text>
                </div>
              )}
              {phase === "committed" && enteredSan && (
                <Stack gap={2} data-lesson-training-committed>
                  <Text size="sm">
                    {t("LessonTraining.YourMove", { move: formatSan(enteredSan) })}
                  </Text>
                  <Text size="xs" c="dimmed">
                    {t("LessonTraining.RevealHint")}
                  </Text>
                </Stack>
              )}
              {revealed && current && (
                <>
                  {same !== null && enteredSan && (
                    <Text
                      size="sm"
                      fw={600}
                      c={same ? "success" : "warning"}
                      data-lesson-training-same={same ? "true" : "false"}
                    >
                      {same
                        ? t("LessonTraining.SameMove", { move: formatSan(enteredSan) })
                        : t("LessonTraining.DifferentMove", { move: formatSan(enteredSan) })}
                    </Text>
                  )}
                  {current.entry.body.trim().length > 0 && (
                    <PlainMarkupBody body={current.entry.body} className={classes.note} />
                  )}
                  {state.treeStore && tree && tree.root.children.length > 0 && (
                    <div className={classes.notation}>
                      <TreeStateProvider store={state.treeStore}>
                        <GameNotation fixedView moveActions={false} />
                      </TreeStateProvider>
                    </div>
                  )}
                  {state.saveError && (
                    <Text size="sm" c="danger" role="alert" data-lesson-training-save-error>
                      {t("LessonTraining.SaveFailed")}{" "}
                      {formatNotebookErrorMessage(t, state.saveError)}
                    </Text>
                  )}
                </>
              )}
            </Stack>
            {revealed && state.treeStore && tree && (
              <LineNavigation
                atFirst={tree.position.length === 0}
                atLast={!node?.children.length}
                onStep={onStep}
              />
            )}
          </Paper>
          {(phase === "thinking" || phase === "committed") && (
            <Paper withBorder className={dockClasses.dock} data-lesson-training-actions>
              <Button
                className={dockClasses.primary}
                size="md"
                radius="xl"
                leftSection={<Eye size={16} />}
                disabled={!canReveal}
                onClick={() => sessions.reveal(id)}
              >
                {t("LessonTraining.Reveal")}
              </Button>
            </Paper>
          )}
          {revealed && current && (
            <div className={classes.ratingDock} data-lesson-training-rating>
              <QualityRatingPanel
                onRate={rate}
                card={lessonCard(current.review, new Date())}
                pending={state.saving}
                heading={
                  <Text fz="sm" fw={500}>
                    {t("LessonTraining.HowWell")}
                  </Text>
                }
              />
            </div>
          )}
        </div>
      </Portal>
      {engineTree && (
        <Portal target="#bottomRight" style={{ height: "100%" }}>
          <TrainingEngineCard
            id={id}
            treeStore={engineTree}
            analysing
            autoStarted={state.engineAutoStarted}
            onAutoStarted={markEngineAutoStarted}
            onOpenAnalysis={openAnalysis}
          />
        </Portal>
      )}
    </>
  );
}
