import { Alert, Button, Card, Group, Paper, Stack, Text, Title } from "@mantine/core";
import { AlertCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import SettingsSelect from "@/components/settings/SettingsSelect";
import {
  type CoachInsightsResult,
  computeMetricDelta,
  type InsightsFilters,
  type InsightsSideFilter,
  type InsightsTimeClassFilter,
  type InsightsWindow,
} from "@/utils/coach/insights";
import { MISTAKE_KINDS, type MistakeKind } from "@/utils/gameReview";
import classes from "./CoachPage.module.css";
import { formatCoachMistakeKind } from "./coachPageState";

interface InsightsCardProps {
  filters: InsightsFilters;
  onChangeFilters: (next: InsightsFilters) => void;
  insights: CoachInsightsResult | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}

const NO_VALUE = "—";

function formatAccuracyPercent(value: number | null): string {
  if (value === null) return NO_VALUE;
  return `${value.toFixed(1)}%`;
}

function formatAccuracyPercentDelta(delta: number | null): string | null {
  if (delta === null) return null;
  const sign = delta > 0 ? "+" : "";
  return `${sign}${delta.toFixed(1)}%`;
}

function formatSharePercent(share: number | null): string {
  if (share === null) return NO_VALUE;
  return `${(share * 100).toFixed(1)}%`;
}

function formatSharePercentDelta(delta: number | null): string | null {
  if (delta === null) return null;
  const pct = delta * 100;
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(1)}%`;
}

function formatRate(value: number): string {
  return value.toFixed(2);
}

function formatRateDelta(delta: number | null): string | null {
  if (delta === null) return null;
  const sign = delta > 0 ? "+" : "";
  return `${sign}${delta.toFixed(2)}`;
}

function MetricTile({
  label,
  value,
  delta,
}: {
  label: string;
  value: string;
  delta?: string | null;
}) {
  return (
    <Paper variant="inset" p="sm" radius="md" className={classes.metricTile}>
      <Text size="xs" c="dimmed">
        {label}
      </Text>
      <Group gap="xs" align="baseline" wrap="wrap">
        <Text size="md" fw={600} className={classes.tabular}>
          {value}
        </Text>
        {delta !== null && delta !== undefined && (
          <Text size="xs" c="dimmed" className={classes.tabular}>
            {delta}
          </Text>
        )}
      </Group>
    </Paper>
  );
}

export function InsightsCard({
  filters,
  onChangeFilters,
  insights,
  loading,
  error,
  onRetry,
}: InsightsCardProps) {
  const { t } = useTranslation();

  const windowOptions: { value: InsightsWindow; label: string }[] = [
    { value: "last30", label: t("Coach.Filters.Window.Last30") },
    { value: "last100", label: t("Coach.Filters.Window.Last100") },
    { value: "last12Months", label: t("Coach.Filters.Window.Last12Months") },
  ];

  const timeClassOptions: { value: InsightsTimeClassFilter; label: string }[] = [
    { value: "all", label: t("Coach.Filters.TimeClass.All") },
    { value: "classical", label: t("Coach.Filters.TimeClass.Classical") },
    { value: "rapid", label: t("Coach.Filters.TimeClass.Rapid") },
    { value: "blitz", label: t("Coach.Filters.TimeClass.Blitz") },
    { value: "bullet", label: t("Coach.Filters.TimeClass.Bullet") },
  ];

  const sideOptions: { value: InsightsSideFilter; label: string }[] = [
    { value: "all", label: t("Coach.Filters.Side.All") },
    { value: "white", label: t("Coach.Filters.Side.White") },
    { value: "black", label: t("Coach.Filters.Side.Black") },
  ];

  const allKinds: readonly (MistakeKind | "other")[] = [...MISTAKE_KINDS, "other"];

  return (
    <Card
      withBorder
      radius="lg"
      p="md"
      className={`${classes.card} wrap-anywhere`}
      data-testid="coach-insights-card"
    >
      <Stack gap="md">
        <div className={classes.sectionHeading}>
          <Title order={2} size="h4">
            {t("Coach.Insights.Title")}
          </Title>
        </div>

        <div className={classes.filterRow}>
          <Stack gap={4}>
            <Text size="xs" fw={500} c="dimmed">
              {t("Coach.Filters.WindowLabel")}
            </Text>
            <SettingsSelect
              aria-label={t("Coach.Filters.WindowLabel")}
              allowDeselect={false}
              data={windowOptions}
              value={filters.window}
              onChange={(val) => {
                if (val === "last30" || val === "last100" || val === "last12Months") {
                  onChangeFilters({ ...filters, window: val });
                }
              }}
            />
          </Stack>

          <Stack gap={4}>
            <Text size="xs" fw={500} c="dimmed">
              {t("Coach.Filters.TimeClassLabel")}
            </Text>
            <SettingsSelect
              aria-label={t("Coach.Filters.TimeClassLabel")}
              allowDeselect={false}
              data={timeClassOptions}
              value={filters.timeClass}
              onChange={(val) => {
                if (
                  val === "all" ||
                  val === "classical" ||
                  val === "rapid" ||
                  val === "blitz" ||
                  val === "bullet"
                ) {
                  onChangeFilters({ ...filters, timeClass: val });
                }
              }}
            />
          </Stack>

          <Stack gap={4}>
            <Text size="xs" fw={500} c="dimmed">
              {t("Coach.Filters.SideLabel")}
            </Text>
            <SettingsSelect
              aria-label={t("Coach.Filters.SideLabel")}
              allowDeselect={false}
              data={sideOptions}
              value={filters.side}
              onChange={(val) => {
                if (val === "all" || val === "white" || val === "black") {
                  onChangeFilters({ ...filters, side: val });
                }
              }}
            />
          </Stack>
        </div>

        {error ? (
          <Alert color="danger" variant="light" icon={<AlertCircle size="1rem" />}>
            <Group justify="space-between" gap="sm" wrap="wrap">
              <Text size="sm">{t("Coach.Insights.LoadFailed")}</Text>
              <Button size="xs" variant="default" onClick={onRetry}>
                {t("Common.Retry")}
              </Button>
            </Group>
          </Alert>
        ) : loading && !insights ? (
          <Text size="sm" c="dimmed">
            {t("Coach.Insights.Loading")}
          </Text>
        ) : !insights || !insights.hasEnoughGames || !insights.current ? (
          <Text size="sm" c="dimmed" data-testid="coach-insights-not-enough">
            {t("Coach.Insights.NotEnoughGames")}
          </Text>
        ) : (
          (() => {
            const current = insights.current;
            const previous = insights.previous;
            const showComparison = insights.showComparison;
            return (
              <Stack gap="md" data-testid="coach-insights-metrics">
                <Group justify="space-between" gap="sm" wrap="wrap">
                  <Text size="sm" c="dimmed" className={classes.tabular}>
                    {t("Coach.Insights.GamesInWindow", { count: current.gameCount })}
                  </Text>
                  {showComparison && previous && (
                    <Text size="xs" c="dimmed">
                      {t("Coach.Insights.ComparedToPrevious", {
                        count: previous.gameCount,
                      })}
                    </Text>
                  )}
                  {insights.cut && (
                    <Text size="xs" c="dimmed">
                      {t("Coach.Insights.WindowCutNotice")}
                    </Text>
                  )}
                </Group>

                <Stack gap="xs">
                  <Text size="sm" fw={500}>
                    {t("Coach.Insights.AccuracyHeading")}
                  </Text>
                  <div className={classes.metricGrid}>
                    <MetricTile
                      label={t("Coach.Insights.AccuracyOverall")}
                      value={formatAccuracyPercent(current.accuracy)}
                      delta={formatAccuracyPercentDelta(
                        computeMetricDelta(
                          current.accuracy,
                          previous?.accuracy ?? null,
                          showComparison,
                        ),
                      )}
                    />
                    <MetricTile
                      label={t("Coach.Insights.PhaseOpening")}
                      value={formatAccuracyPercent(current.phaseAccuracy.opening)}
                      delta={formatAccuracyPercentDelta(
                        computeMetricDelta(
                          current.phaseAccuracy.opening,
                          previous?.phaseAccuracy.opening ?? null,
                          showComparison,
                        ),
                      )}
                    />
                    <MetricTile
                      label={t("Coach.Insights.PhaseMiddlegame")}
                      value={formatAccuracyPercent(current.phaseAccuracy.middlegame)}
                      delta={formatAccuracyPercentDelta(
                        computeMetricDelta(
                          current.phaseAccuracy.middlegame,
                          previous?.phaseAccuracy.middlegame ?? null,
                          showComparison,
                        ),
                      )}
                    />
                    <MetricTile
                      label={t("Coach.Insights.PhaseEndgame")}
                      value={formatAccuracyPercent(current.phaseAccuracy.endgame)}
                      delta={formatAccuracyPercentDelta(
                        computeMetricDelta(
                          current.phaseAccuracy.endgame,
                          previous?.phaseAccuracy.endgame ?? null,
                          showComparison,
                        ),
                      )}
                    />
                  </div>
                </Stack>

                <Stack gap="xs">
                  <Text size="sm" fw={500}>
                    {t("Coach.Insights.MistakesByKindHeading")}
                  </Text>
                  <div className={classes.metricGrid}>
                    {allKinds.map((kind) => (
                      <MetricTile
                        key={kind}
                        label={formatCoachMistakeKind(t, kind)}
                        value={formatRate(current.mistakesPerGameByKind[kind])}
                        delta={formatRateDelta(
                          computeMetricDelta(
                            current.mistakesPerGameByKind[kind],
                            previous?.mistakesPerGameByKind[kind] ?? null,
                            showComparison,
                          ),
                        )}
                      />
                    ))}
                  </div>
                </Stack>

                <Stack gap="xs">
                  <Text size="sm" fw={500}>
                    {t("Coach.Insights.MistakesByPhaseHeading")}
                  </Text>
                  <div className={classes.metricGrid}>
                    <MetricTile
                      label={t("Coach.Insights.PhaseOpening")}
                      value={formatRate(current.mistakesPerGameByPhase.opening)}
                      delta={formatRateDelta(
                        computeMetricDelta(
                          current.mistakesPerGameByPhase.opening,
                          previous?.mistakesPerGameByPhase.opening ?? null,
                          showComparison,
                        ),
                      )}
                    />
                    <MetricTile
                      label={t("Coach.Insights.PhaseMiddlegame")}
                      value={formatRate(current.mistakesPerGameByPhase.middlegame)}
                      delta={formatRateDelta(
                        computeMetricDelta(
                          current.mistakesPerGameByPhase.middlegame,
                          previous?.mistakesPerGameByPhase.middlegame ?? null,
                          showComparison,
                        ),
                      )}
                    />
                    <MetricTile
                      label={t("Coach.Insights.PhaseEndgame")}
                      value={formatRate(current.mistakesPerGameByPhase.endgame)}
                      delta={formatRateDelta(
                        computeMetricDelta(
                          current.mistakesPerGameByPhase.endgame,
                          previous?.mistakesPerGameByPhase.endgame ?? null,
                          showComparison,
                        ),
                      )}
                    />
                  </div>
                </Stack>

                <Stack gap="xs">
                  <Text size="sm" fw={500}>
                    {t("Coach.Insights.TimeUsageHeading")}
                  </Text>
                  <div className={classes.metricGrid}>
                    <MetricTile
                      label={t("Coach.Insights.ClockedGamesShare")}
                      value={formatSharePercent(current.clockedGamesShare)}
                      delta={formatSharePercentDelta(
                        computeMetricDelta(
                          current.clockedGamesShare,
                          previous?.clockedGamesShare ?? null,
                          showComparison,
                        ),
                      )}
                    />
                    <MetricTile
                      label={t("Coach.Insights.TimeTroubleGamesShare")}
                      value={formatSharePercent(current.timeTroubleGamesShare)}
                      delta={formatSharePercentDelta(
                        computeMetricDelta(
                          current.timeTroubleGamesShare,
                          previous?.timeTroubleGamesShare ?? null,
                          showComparison,
                        ),
                      )}
                    />
                    <MetricTile
                      label={t("Coach.Insights.TimeTroubleMistakesShare")}
                      value={formatSharePercent(current.timeTroubleMistakesShare)}
                      delta={formatSharePercentDelta(
                        computeMetricDelta(
                          current.timeTroubleMistakesShare,
                          previous?.timeTroubleMistakesShare ?? null,
                          showComparison,
                        ),
                      )}
                    />
                  </div>
                </Stack>

                <Stack gap="xs">
                  <Text size="sm" fw={500}>
                    {t("Coach.Insights.RepertoireHeading")}
                  </Text>
                  <Text size="sm" c="dimmed" className={classes.tabular}>
                    {t("Coach.Insights.RepertoireLeftFirstCount", {
                      count: current.repertoireLeftFirstCount,
                    })}
                  </Text>
                  {current.topRepertoireDepartures.length > 0 && (
                    <Paper variant="inset" p="sm" radius="md">
                      <Stack gap={0}>
                        {current.topRepertoireDepartures.map((dep) => (
                          <div
                            key={`${dep.fileName}-${dep.moveNumber}-${dep.played}-${dep.expected.join(",")}`}
                            className={classes.departureRow}
                          >
                            <Text size="sm" className="wrap-anywhere">
                              {t("Coach.Insights.RepertoireDepartureItem", {
                                moveNumber: dep.moveNumber,
                                played: dep.played,
                                expected: dep.expected.join(", "),
                                fileName: dep.fileName,
                              })}
                            </Text>
                            <Text size="xs" c="dimmed" className={classes.tabular}>
                              {t("Coach.Insights.RepertoireDepartureCount", { count: dep.count })}
                            </Text>
                          </div>
                        ))}
                      </Stack>
                    </Paper>
                  )}
                </Stack>
              </Stack>
            );
          })()
        )}
      </Stack>
    </Card>
  );
}
