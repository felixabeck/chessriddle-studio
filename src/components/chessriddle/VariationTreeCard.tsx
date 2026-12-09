import { Group, Paper, Stack, Text } from "@mantine/core";
import {
  ArrowDownRight,
  ArrowUpRight,
  ChevronFirst,
  ChevronLast,
  ChevronLeft,
  ChevronRight,
  CircleCheckBig,
  CircleX,
  Undo2,
} from "lucide-react";
import { type CSSProperties, type ReactNode, useMemo } from "react";
import { useTranslation } from "react-i18next";
import GameNotation from "@/components/common/GameNotation";
import { NotationSolutionMarksContext } from "@/components/common/CompleteMoveCell";
import moveCellClasses from "@/components/common/MoveCell.module.css";
import { releasePointerFocus } from "@/components/common/MoveCell";
import notationClasses from "@/components/common/GameNotation.module.css";
import { TreeStateProvider } from "@/components/common/TreeStateContext";
import { Emoji } from "@/components/common/Emoji";
import IconAction from "@/components/common/IconAction";
import { emojiOf } from "@/components/common/iconCatalog";
import type { TrainingSession } from "@/state/chessRiddleTraining";
import { chessRiddleTrainingSessions as sessions } from "@/state/chessRiddleTraining";
import { walkUciLine } from "@/utils/uciLine";
import { useFormatSan } from "@/hooks/useFormatSan";
import TrainingCardHeader from "./TrainingCardHeader";
import { trainingFeedbackMessage, TYPE_GLYPHS } from "./trainingLabels";
import { useTrainingTree } from "./useTrainingSession";
import classes from "./VariationTreeCard.module.css";

/** The website's Variation Tree card: the entered line, its verdict, and the line navigation. */
export default function VariationTreeCard({
  id,
  state,
  status,
}: {
  id: string;
  state: TrainingSession;
  /** Loading, errors and solving notices, above the notation. */
  status: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const formatSan = useFormatSan();
  const { puzzle, phase, treeStore, atStart } = state;
  // The opponent's move into the puzzle, shown after "Start" as on the website.
  const entrance = useMemo(() => {
    if (!puzzle) return null;
    const [before, after] = walkUciLine(puzzle.preEntranceFen, [puzzle.entranceMove]);
    return {
      number: `${before.fullmoves}${before.turn === "white" ? "." : "..."}`,
      san: after.san,
    };
  }, [puzzle]);
  const tree = useTrainingTree(treeStore);
  const node = tree?.currentNode();
  const solving = phase === "solving";
  const solved = phase === "verdict" ? state.verdict : null;
  const empty = solving && tree !== undefined && tree.root.children.length === 0;
  return (
    <Paper
      withBorder
      className={classes.card}
      data-training-tree
      data-result={solved ? (solved.isCorrect ? "correct" : "incorrect") : undefined}
    >
      <TrainingCardHeader glyph={emojiOf("variationTree")} title={t("Training.VariationTree")}>
        {puzzle && (
          <span className={classes.side} data-training-side={puzzle.sideToMove}>
            <span className={classes.dot} aria-hidden />
            {puzzle.sideToMove === "white" ? t("Training.WhiteToMove") : t("Training.BlackToMove")}
          </span>
        )}
        {solved?.rated && !solved.ratingPending && (
          <span
            className={classes.change}
            data-negative={solved.ratingChange < 0 ? "true" : undefined}
            aria-label={t("Training.RatingChange", {
              change: solved.ratingChange > 0 ? `+${solved.ratingChange}` : solved.ratingChange,
            })}
            data-training-rating-change
          >
            {solved.ratingChange < 0 ? (
              <ArrowDownRight size={16} aria-hidden />
            ) : (
              <ArrowUpRight size={16} aria-hidden />
            )}
            {solved.ratingChange > 0 ? `+${solved.ratingChange}` : solved.ratingChange}
          </span>
        )}
      </TrainingCardHeader>
      {/* The result stays in view above the scrolling line, as on the website. */}
      {solved && puzzle && (
        <div className={classes.result}>
          <VerdictBanner correct={solved.isCorrect}>
            <Text fw={700} className={classes.verdictTitle}>
              {solved.isCorrect ? t("Training.Feedback.Correct") : t("Training.Incorrect")}
            </Text>
            {/* The backend's feedback code, worded as the website words it. */}
            {(() => {
              const feedback = trainingFeedbackMessage(
                solved.feedback,
                t,
                formatSan,
                i18n.resolvedLanguage || i18n.language,
              );
              return (
                feedback && (
                  <Text size="sm" data-training-feedback>
                    {feedback}
                  </Text>
                )
              );
            })()}
            <Text size="sm" c="dimmed" data-training-result-details>
              {[
                !solved.rated && t("Training.Unrated"),
                puzzle.puzzleRating !== null &&
                  t("Training.PuzzleRating", { rating: puzzle.puzzleRating }),
              ]
                .filter(Boolean)
                .join(" · ")}
            </Text>
            {solved.ratingPending && (
              <Text size="sm" c="dimmed">
                {t("Training.RatingPending")}
              </Text>
            )}
          </VerdictBanner>
        </div>
      )}
      <Stack gap="xs" className={classes.body}>
        {status}
        {puzzle && tree && treeStore && entrance && (
          <>
            {/* "Start" and the entrance move lead the line, as on the website. */}
            <div className={classes.entranceRow} data-training-entrance>
              <span className={notationClasses.moveNumber}>{entrance.number}</span>
              <EntranceCell current={atStart} onClick={() => sessions.step(id, "first")}>
                {t("Training.Start")}
              </EntranceCell>
              <EntranceCell
                current={!atStart && tree.position.length === 0}
                onClick={() => sessions.toDecision(id)}
              >
                {formatSan(entrance.san)}
              </EntranceCell>
            </div>
            {empty && !puzzle.kind ? (
              <ClassifyPrompt />
            ) : empty && state.classification ? (
              <ClassificationResult {...state.classification} />
            ) : empty ? (
              <div className={classes.empty} data-training-empty>
                <span className={classes.emptyIcon}>
                  <Emoji glyph={emojiOf("board")} size="1.1rem" />
                </span>
                <Text size="sm" fs="italic" c="dimmed">
                  {t("Training.MakeFirstMove")}
                </Text>
                <Text size="xs" c="dimmed" ta="center">
                  {t("Training.EnterBothSides")}
                </Text>
              </div>
            ) : (
              <div className={classes.notation}>
                <TreeStateProvider store={treeStore}>
                  <NotationSolutionMarksContext.Provider
                    value={phase === "verdict" ? (state.solutionMarks ?? undefined) : undefined}
                  >
                    <GameNotation
                      fixedView
                      moveActions={
                        solving
                          ? {
                              promote: (path) => sessions.promote(id, path),
                              delete: (path) => sessions.undo(id, path),
                            }
                          : false
                      }
                    />
                  </NotationSolutionMarksContext.Provider>
                </TreeStateProvider>
              </div>
            )}
          </>
        )}
      </Stack>
      {puzzle && tree && (
        <Group gap="xs" wrap="wrap" className={classes.navigation}>
          <IconAction
            label={t("Training.FirstPosition")}
            disabled={atStart}
            onClick={() => sessions.step(id, "first")}
          >
            <ChevronFirst />
          </IconAction>
          <IconAction
            label={t("Training.PreviousPosition")}
            disabled={atStart}
            onClick={() => sessions.step(id, "previous")}
          >
            <ChevronLeft />
          </IconAction>
          <IconAction
            label={t("Training.NextPosition")}
            disabled={!atStart && !node?.children.length}
            onClick={() => sessions.step(id, "next")}
          >
            <ChevronRight />
          </IconAction>
          <IconAction
            label={t("Training.LastPosition")}
            disabled={!atStart && !node?.children.length}
            onClick={() => sessions.step(id, "last")}
          >
            <ChevronLast />
          </IconAction>
          {solving && (
            <IconAction
              label={t("Training.Undo")}
              className={classes.undo}
              disabled={!tree.root.children.length}
              onClick={() => sessions.undo(id)}
            >
              <Undo2 />
            </IconAction>
          )}
        </Group>
      )}
    </Paper>
  );
}

/**
 * The website's type question for a mixed puzzle, answered before the first move. The answers
 * are the action dock's buttons; question and answer are one compact row, so they stay readable
 * in the training column's fixed height.
 */
function ClassifyPrompt() {
  const { t } = useTranslation();
  return (
    <div className={classes.typeRow} data-training-classify>
      <span className={classes.emptyIcon}>
        <Emoji glyph={emojiOf("thinking")} size="1.1rem" />
      </span>
      <div>
        <Text size="sm" fw={600}>
          {t("Training.Classify.Question")}
        </Text>
        <Text size="xs" c="dimmed">
          {t("Training.Classify.Prompt")}
        </Text>
      </div>
    </div>
  );
}

/** The answer to the type question, until the first move, as on the website. */
function ClassificationResult({
  classifiedAs,
  resolvedType,
  correct,
}: NonNullable<TrainingSession["classification"]>) {
  const { t } = useTranslation();
  const tactic = resolvedType === "tactic";
  return (
    <div
      className={classes.typeRow}
      role="status"
      data-training-classification={correct ? "correct" : "wrong"}
      data-training-classified-as={classifiedAs}
    >
      <span className={classes.classifyIcon} data-correct={correct ? "true" : "false"} aria-hidden>
        {correct ? <CircleCheckBig size={20} /> : <CircleX size={20} />}
      </span>
      <div>
        <Text size="sm" fw={600}>
          {correct ? (
            <>
              <Emoji glyph={TYPE_GLYPHS[resolvedType]} />{" "}
              {tactic ? t("Training.Classify.Tactical") : t("Training.Classify.Positional")}
            </>
          ) : tactic ? (
            t("Training.Classify.WrongTactic")
          ) : (
            t("Training.Classify.WrongPositional")
          )}
        </Text>
        <Text size="xs" fs="italic" c="dimmed">
          {!correct
            ? t("Training.Classify.SolveAnyway")
            : tactic
              ? t("Training.Classify.FindSequence")
              : t("Training.Classify.FindMove")}
        </Text>
      </div>
    </div>
  );
}

/** The website's verdict banner: a tinted, bordered row with the outcome and its feedback. */
function VerdictBanner({ correct, children }: { correct: boolean; children: ReactNode }) {
  return (
    <div
      className={classes.verdict}
      data-correct={correct ? "true" : "false"}
      role="status"
      data-training-verdict
    >
      <span className={classes.verdictIcon} aria-hidden>
        {correct ? <CircleCheckBig size={20} /> : <CircleX size={20} />}
      </span>
      <div className={classes.verdictText}>{children}</div>
      {correct && (
        <span className={classes.celebrate}>
          <Emoji glyph={emojiOf("celebrate")} size="1.5rem" />
        </span>
      )}
    </div>
  );
}

/** A notation cell before the entered line: "Start" or the opponent's entrance move. */
function EntranceCell({
  current,
  onClick,
  children,
}: {
  current: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <span data-notation-current={current ? "true" : undefined}>
      <button
        type="button"
        className={moveCellClasses.cell}
        aria-current={current ? "true" : undefined}
        style={
          {
            "--light-color": "var(--mantine-color-gray-8)",
            "--dark-color": "var(--mantine-color-gray-1)",
            "--move-bg": "transparent",
            "--move-hover": "var(--cf-move-hover)",
          } as CSSProperties
        }
        onClick={(event) => {
          releasePointerFocus(event);
          onClick();
        }}
      >
        {children}
      </button>
    </span>
  );
}
