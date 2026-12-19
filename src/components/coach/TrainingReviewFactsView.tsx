import { timeClassesSuffix } from "@/state/atoms";
import { Loader, Paper, Stack, Text } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type {
  ReviewFactsGameNotesBlock,
  ReviewFactsOwnGamesBlock,
  ReviewFactsTrainingBlock,
} from "@/utils/coach/trainingReview";
import { MISTAKE_KINDS, type MistakeKind } from "@/utils/gameReview";
import { CoachMeter } from "./CoachMarks";
import classes from "./CoachPage.module.css";
import { formatCoachMistakeKind } from "./coachPageState";
import { TrainingMinutesRows } from "./TrainingMinutesRows";

export type FactBlockState<T> = { status: "loading" } | { status: "ready"; block: T };

const ALL_MISTAKE_KINDS: readonly (MistakeKind | "other")[] = [...MISTAKE_KINDS, "other"];

/**
 * Renders the three review fact blocks (Training, Own games, Game notes) using the shared
 * Coach marks (Contract check difference 1). Used in both `TrainingReviewDialog` and stored
 * review cards in `TrainingReviewsView`.
 */
export function TrainingReviewFactsView({
  training,
  ownGames,
  gameNotes,
  testIdPrefix = "training-review-facts",
}: {
  training: FactBlockState<ReviewFactsTrainingBlock>;
  ownGames: FactBlockState<ReviewFactsOwnGamesBlock>;
  gameNotes: FactBlockState<ReviewFactsGameNotesBlock>;
  testIdPrefix?: string;
}) {
  const { t } = useTranslation();

  return (
    <Stack gap="sm" className={classes.factsRoot} data-testid={testIdPrefix}>
      {/* Block 1: Training minutes */}
      <Paper
        withBorder
        radius="md"
        p="sm"
        className={classes.card}
        data-testid={`${testIdPrefix}-training`}
      >
        <Stack gap="xs">
          <div className={classes.sectionHeading}>
            <Text size="sm" fw={600}>
              {t("Coach.Training.Review.Facts.Training")}
            </Text>
            {training.status === "ready" && training.block.status === "ok" && (
              <Text size="xs" c="dimmed" className={classes.tabular}>
                {t("Coach.Training.Week.SessionCount", { count: training.block.sessionCount })}
              </Text>
            )}
          </div>

          {training.status === "loading" ? (
            <Loader size="xs" data-testid={`${testIdPrefix}-training-loading`} />
          ) : training.block.status === "unavailable" ? (
            <Text size="sm" c="dimmed" data-testid={`${testIdPrefix}-training-unavailable`}>
              {t("Coach.Training.Review.Facts.Unavailable")}
            </Text>
          ) : (
            <TrainingMinutesRows
              areas={training.block.areas.map((area, index) => ({
                key: `${index}-${area.name}`,
                name: area.name,
                logged: area.minutes,
                target: area.targetMinutes,
                testId: `${testIdPrefix}-training-area-${index}`,
              }))}
              withoutAreaMinutes={training.block.withoutAreaMinutes}
              totalMinutes={training.block.totalMinutes}
              areaRowsTestId={`${testIdPrefix}-training-areas`}
              withoutAreaTestId={`${testIdPrefix}-training-without-area`}
              totalTestId={`${testIdPrefix}-training-total`}
            />
          )}
        </Stack>
      </Paper>

      {/* Block 2: Own games */}
      <Paper
        withBorder
        radius="md"
        p="sm"
        className={classes.card}
        data-testid={`${testIdPrefix}-own-games`}
      >
        <Stack gap="xs">
          <div className={classes.sectionHeading}>
            <Text size="sm" fw={600}>
              {t("Coach.Training.Review.Facts.OwnGames")}
            </Text>
            {ownGames.status === "ready" &&
              ownGames.block.status === "ok" &&
              ownGames.block.gameCount > 0 && (
                <Text
                  size="xs"
                  c="dimmed"
                  className={classes.tabular}
                  data-testid={`${testIdPrefix}-own-games-count`}
                >
                  {t("Coach.Training.Review.Facts.ReviewedGames", {
                    count: ownGames.block.gameCount,
                  })}
                </Text>
              )}
          </div>

          {ownGames.status === "loading" ? (
            <Loader size="xs" data-testid={`${testIdPrefix}-own-games-loading`} />
          ) : ownGames.block.status === "unavailable" ? (
            <Text size="sm" c="dimmed" data-testid={`${testIdPrefix}-own-games-unavailable`}>
              {t("Coach.Training.Review.Facts.Unavailable")}
            </Text>
          ) : ownGames.block.gameCount === 0 ? (
            <Text size="sm" c="dimmed" data-testid={`${testIdPrefix}-own-games-empty`}>
              {t("Coach.Training.Review.Facts.NoReviewedGames")}
            </Text>
          ) : (
            <>
              {ownGames.block.cut && (
                <Text size="xs" c="dimmed" data-testid={`${testIdPrefix}-own-games-cut`}>
                  {t("Coach.Training.Review.Facts.GamesCut")}
                </Text>
              )}
              {(() => {
                const counts = ownGames.block.mistakesByKind;
                const rows = ALL_MISTAKE_KINDS.map((kind) => ({
                  kind,
                  count: counts[kind],
                })).filter((row) => row.count > 0);
                if (rows.length === 0) {
                  return (
                    <Text size="sm" c="dimmed">
                      {t("Coach.Training.Review.Facts.NoMistakes")}
                    </Text>
                  );
                }
                const maxCount = Math.max(...rows.map((r) => r.count));
                return (
                  <div className={classes.factMeters} data-testid={`${testIdPrefix}-mistakes`}>
                    {rows.map((row) => (
                      <div
                        key={row.kind}
                        className={classes.weekMeterRow}
                        data-testid={`${testIdPrefix}-mistake-${row.kind}`}
                      >
                        <span className={classes.weekMeterLabel}>
                          {formatCoachMistakeKind(t, row.kind)}
                        </span>
                        <CoachMeter
                          tone="mistakes"
                          fraction={maxCount > 0 ? row.count / maxCount : null}
                          value={String(row.count)}
                        />
                      </div>
                    ))}
                  </div>
                );
              })()}
            </>
          )}
        </Stack>
      </Paper>

      {/* Block 3: Game notes */}
      <Paper
        withBorder
        radius="md"
        p="sm"
        className={classes.card}
        data-testid={`${testIdPrefix}-game-notes`}
      >
        <Stack gap="xs">
          <div className={classes.sectionHeading}>
            <Text size="sm" fw={600}>
              {t("Coach.Training.Review.Facts.GameNotes")}
            </Text>
            {gameNotes.status === "ready" && gameNotes.block.status === "ok" && (
              <Text
                size="xs"
                c="dimmed"
                className={classes.tabular}
                data-testid={`${testIdPrefix}-game-notes-count`}
              >
                {t("Coach.Training.Review.Facts.GameNotesCount", {
                  count: gameNotes.block.noteCount,
                })}
                {timeClassesSuffix(t, gameNotes.block.timeClasses)}
              </Text>
            )}
          </div>

          {gameNotes.status === "loading" ? (
            <Loader size="xs" data-testid={`${testIdPrefix}-game-notes-loading`} />
          ) : gameNotes.block.status === "unavailable" ? (
            <Text size="sm" c="dimmed" data-testid={`${testIdPrefix}-game-notes-unavailable`}>
              {t("Coach.Training.Review.Facts.Unavailable")}
            </Text>
          ) : (
            <Stack gap="xs">
              {gameNotes.block.takeawaysByCategory.length > 0 &&
                (() => {
                  const maxCat = Math.max(
                    ...gameNotes.block.takeawaysByCategory.map((item) => item.count),
                  );
                  return (
                    <div className={classes.factMeters} data-testid={`${testIdPrefix}-categories`}>
                      {gameNotes.block.takeawaysByCategory.map((item, index) => (
                        <div
                          key={`${index}-${item.categoryName ?? "none"}`}
                          className={classes.weekMeterRow}
                          data-testid={`${testIdPrefix}-category-${index}`}
                        >
                          <span className={classes.weekMeterLabel}>
                            {item.categoryName ?? t("Coach.Notebook.GameNote.NoCategory")}
                          </span>
                          <CoachMeter
                            tone="neutral"
                            fraction={maxCat > 0 && item.count > 0 ? item.count / maxCat : null}
                            value={String(item.count)}
                            muted={item.count === 0}
                          />
                        </div>
                      ))}
                    </div>
                  );
                })()}

              {(gameNotes.block.principlesKept > 0 || gameNotes.block.principlesBroken > 0) &&
                (() => {
                  const kept = gameNotes.block.principlesKept;
                  const broken = gameNotes.block.principlesBroken;
                  const scale = Math.max(kept, broken);
                  return (
                    <div className={classes.factMeters} data-testid={`${testIdPrefix}-principles`}>
                      <div className={classes.weekMeterRow} data-testid={`${testIdPrefix}-kept`}>
                        <span className={classes.weekMeterLabel}>
                          {t("Coach.Training.Review.Facts.PrinciplesKept")}
                        </span>
                        <CoachMeter
                          tone="accuracy"
                          fraction={scale > 0 && kept > 0 ? kept / scale : null}
                          value={String(kept)}
                          muted={kept === 0}
                        />
                      </div>
                      <div className={classes.weekMeterRow} data-testid={`${testIdPrefix}-broken`}>
                        <span className={classes.weekMeterLabel}>
                          {t("Coach.Training.Review.Facts.PrinciplesBroken")}
                        </span>
                        <CoachMeter
                          tone="mistakes"
                          fraction={scale > 0 && broken > 0 ? broken / scale : null}
                          value={String(broken)}
                          muted={broken === 0}
                        />
                      </div>
                    </div>
                  );
                })()}

              {gameNotes.block.noteCount === 0 &&
                gameNotes.block.takeawaysByCategory.length === 0 &&
                gameNotes.block.principlesKept === 0 &&
                gameNotes.block.principlesBroken === 0 && (
                  <Text size="sm" c="dimmed">
                    {t("Coach.Training.Review.Facts.NoGameNotes")}
                  </Text>
                )}
            </Stack>
          )}
        </Stack>
      </Paper>
    </Stack>
  );
}
