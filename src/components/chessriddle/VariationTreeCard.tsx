import { Button, Paper, Stack, Text } from "@mantine/core";
import { ArrowDownRight, ArrowUpRight, CircleCheckBig, CircleX, Undo2 } from "lucide-react";
import { type CSSProperties, type ReactNode, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { EvaluationVerdict } from "@/bindings";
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
import { formatEvaluation } from "@/utils/trainingEvaluation";
import { isOneDecision } from "@/utils/chessRiddleTraining";
import { visualizationType } from "@/utils/trainingVisualization";
import { walkUciLine } from "@/utils/uciLine";
import { useFormatSan } from "@/hooks/useFormatSan";
import TrainingCardHeader from "./TrainingCardHeader";
import { LineNavigation, type LineStep, SideToMovePill } from "./TrainingTreeParts";
import { actualEvaluation, trainingFeedbackMessage, TYPE_GLYPHS } from "./trainingLabels";
import { useTrainingTree } from "./useTrainingSession";
import classes from "./VariationTreeCard.module.css";

/** The website's Variation Tree card: the entered line, its verdict, and the line navigation. */
export default function VariationTreeCard({
  id,
  state,
  hidesEntrance,
  status,
  onStep,
}: {
  id: string;
  state: TrainingSession;
  /** The account hides the entrance move while solving: no row for it and no step before it. */
  hidesEntrance: boolean;
  /** Loading, errors and solving notices, above the notation. */
  status: ReactNode;
  onStep: (step: LineStep) => void;
}) {
  const { t, i18n } = useTranslation();
  const formatSan = useFormatSan();
  const { puzzle, phase, treeStore, atStart, opening } = state;
  // The opponent's move into the puzzle, shown after "Start" as on the website.
  const entrance = useMemo(() => {
    // An opening blunder has no entrance: which move led to its position is the question.
    if (!puzzle?.entranceMove || puzzle.kind === "openingBlunder") return null;
    const [before, after] = walkUciLine(puzzle.preEntranceFen, [puzzle.entranceMove]);
    // Numbered as the table's rows below are: the move number alone.
    return { number: before.fullmoves, san: after.san };
  }, [puzzle]);
  const tree = useTrainingTree(treeStore);
  const node = tree?.currentNode();
  const solving = phase === "solving";
  const solved = phase === "verdict" ? state.verdict : null;
  // An evaluation puzzle is answered without moves: only its verdict opens the notation.
  const awaitsEstimate = puzzle?.kind === "evaluation" && !solved;
  const empty = solving && tree !== undefined && tree.root.children.length === 0;
  return (
    <Paper
      withBorder
      className={classes.card}
      data-training-tree
      data-result={solved ? (solved.isCorrect ? "correct" : "incorrect") : undefined}
    >
      <TrainingCardHeader glyph={emojiOf("variationTree")} title={t("Training.VariationTree")}>
        {puzzle && <SideToMovePill side={puzzle.sideToMove} />}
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
            {solved.evaluation && <EvaluationResult verdict={solved.evaluation} />}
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
        {puzzle && tree && treeStore && (
          <>
            {/* "Start" and the entrance move lead the line, as on the website. */}
            {entrance && !hidesEntrance && (
              <div className={classes.entranceRow} data-training-entrance>
                <span className={notationClasses.moveTableMoveNumber}>{entrance.number}</span>
                <EntranceCell current={atStart} onClick={() => onStep("first")}>
                  {t("Training.Start")}
                </EntranceCell>
                <EntranceCell
                  current={!atStart && tree.position.length === 0}
                  onClick={() => sessions.toDecision(id)}
                >
                  {formatSan(entrance.san)}
                </EntranceCell>
              </div>
            )}
            {awaitsEstimate ? (
              <PromptRow title={t("Training.Evaluation.Question")} data-training-empty>
                {t("Training.Evaluation.Prompt")}
              </PromptRow>
            ) : empty && !puzzle.kind ? (
              <div data-training-classify>
                <PromptRow title={t("Training.Classify.Question")}>
                  {t("Training.Classify.Prompt")}
                </PromptRow>
                <div className={classes.typeAnswers}>
                  {(["tactic", "positional"] as const).map((type) => (
                    <Button
                      key={type}
                      variant="default"
                      radius="xl"
                      leftSection={<Emoji glyph={TYPE_GLYPHS[type]} />}
                      disabled={state.classifyPending}
                      onClick={() => void sessions.classify(id, type)}
                      data-training-classify-choice={type}
                    >
                      {type === "tactic"
                        ? t("Training.Classify.Tactical")
                        : t("Training.Classify.Positional")}
                    </Button>
                  ))}
                </div>
              </div>
            ) : empty && state.classification ? (
              <ClassificationResult {...state.classification} />
            ) : empty && visualizationType(puzzle.kind) ? (
              <PromptRow
                title={
                  opening?.selected === 0
                    ? t("Training.FindOpeningBlunder")
                    : t("Training.MakeFirstMove")
                }
                data-training-empty
              >
                {opening?.selected === 0
                  ? t("Training.ChooseOpeningBlunder")
                  : t("Training.EnterBothSides")}
              </PromptRow>
            ) : empty && isOneDecision(puzzle.kind) ? (
              <PromptRow
                title={
                  puzzle.kind === "conversion"
                    ? t("Training.Conversion.Objective")
                    : puzzle.kind === "resistance"
                      ? t("Training.Resistance.Objective")
                      : t("Training.MakeFirstMove")
                }
                data-training-empty
              >
                {t("Training.EnterOneMove")}
              </PromptRow>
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
                    {/* Two moves a row as on the website: the lines are short, and the card is
                        the frame. */}
                    <GameNotation
                      fixedView
                      alwaysTable
                      frameless
                      moveActions={
                        solving
                          ? {
                              promote: (path) => sessions.promote(id, path),
                              delete: (path) => sessions.undo(id, path),
                              lineEndBin: true,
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
      {puzzle && tree && !awaitsEstimate && (
        <LineNavigation
          atFirst={
            opening
              ? opening.selected === 0
              : atStart ||
                ((hidesEntrance || puzzle.kind === "openingBlunder") && tree.position.length === 0)
          }
          atLast={
            opening && (empty || opening.selected !== opening.origin)
              ? opening.selected === opening.limit
              : !atStart && !node?.children.length
          }
          onStep={onStep}
        >
          {solving && (
            <IconAction
              label={t("Training.Undo")}
              className={classes.undo}
              disabled={!tree.position.length}
              onClick={() => sessions.undo(id)}
            >
              <Undo2 />
            </IconAction>
          )}
        </LineNavigation>
      )}
    </Paper>
  );
}

/** The website's comparison of an estimate: both numbers, the accepted range and the engine's depth. */
function EvaluationResult({ verdict }: { verdict: EvaluationVerdict }) {
  const { t } = useTranslation();
  const actual = actualEvaluation(verdict, t);
  return (
    <div data-training-evaluation-result>
      <dl className={classes.comparison}>
        {verdict.guess !== null && (
          <div>
            <dt>{t("Training.Evaluation.YourGuess")}</dt>
            <dd>{formatEvaluation(verdict.guess)}</dd>
          </div>
        )}
        <div>
          <dt>{t("Training.Evaluation.Actual")}</dt>
          <dd>{actual.value}</dd>
        </div>
      </dl>
      <Text size="sm">
        {[
          actual.note,
          t("Training.Evaluation.AcceptedRange", {
            lower: formatEvaluation(verdict.lower),
            upper: formatEvaluation(verdict.upper),
          }),
          verdict.depth !== null && t("Training.Evaluation.Depth", { depth: verdict.depth }),
        ]
          .filter(Boolean)
          .join(" · ")}
      </Text>
    </div>
  );
}

/**
 * What to do before the first move, as one compact row: it stays readable where the training column
 * is short. Asks a mixed puzzle's type, whose answers stand below it, introduces a visualization
 * puzzle, whose panel takes the space below, and names the task of a puzzle that takes one move.
 */
function PromptRow({
  title,
  children,
  ...marker
}: {
  title: string;
  children: ReactNode;
  "data-training-empty"?: boolean;
}) {
  return (
    <div className={classes.typeRow} {...marker}>
      <span className={classes.emptyIcon}>
        <Emoji glyph={emojiOf("thinking")} size="1.1rem" />
      </span>
      <div>
        <Text size="sm" fw={600}>
          {title}
        </Text>
        <Text size="xs" c="dimmed">
          {children}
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
