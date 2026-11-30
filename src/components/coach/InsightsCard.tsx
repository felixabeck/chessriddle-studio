import {
  Alert,
  Button,
  Card,
  CheckIcon,
  Combobox,
  Group,
  InputBase,
  Paper,
  Stack,
  Text,
  Title,
  useCombobox,
} from "@mantine/core";
import type { TFunction } from "i18next";
import { useAtomValue, useStore } from "jotai";
import { AlertCircle } from "lucide-react";
import { type ReactNode, useId } from "react";
import { useTranslation } from "react-i18next";
import { useFormatSan } from "@/hooks/useFormatSan";
import { AiChatIcon } from "@/components/common/iconCatalog";
import { personalCoachOnAtom } from "@/state/coachAvailability";
import { startPersonalCoachWork } from "@/state/dockMode";
import SettingsSelect from "@/components/settings/SettingsSelect";
import inputClasses from "@/styles/Input.module.css";
import type { GamePhase } from "@/utils/chess";
import {
  type CoachInsightsResult,
  computeMetricDelta,
  type InsightsFilters,
  type InsightsSideFilter,
  type InsightsWindow,
  type InsightsWindowMetrics,
} from "@/utils/coach/insights";
import { MISTAKE_KINDS } from "@/utils/gameReview";
import type { ReviewTimeClass } from "@/utils/timeControl";
import { CoachMeter } from "./CoachMarks";
import classes from "./CoachPage.module.css";
import { formatCoachMistakeKind } from "./coachPageState";
import marks from "./InsightsCard.module.css";
import { AccuracyTrendPlot, ChangeMark } from "./InsightsMarks";

interface InsightsCardProps {
  filters: InsightsFilters;
  onChangeFilters: (next: InsightsFilters) => void;
  insights: CoachInsightsResult | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}

const NO_VALUE = "—";

const PHASES = ["opening", "middlegame", "endgame"] as const satisfies readonly GamePhase[];

function formatAccuracyPercent(value: number | null): string {
  if (value === null) return NO_VALUE;
  return `${value.toFixed(1)}%`;
}

function formatSharePercent(share: number | null): string {
  if (share === null) return NO_VALUE;
  return `${(share * 100).toFixed(1)}%`;
}

function formatRate(value: number): string {
  return value.toFixed(2);
}

function formatPhase(t: TFunction, phase: GamePhase): string {
  switch (phase) {
    case "opening":
      return t("Coach.Insights.PhaseOpening");
    case "middlegame":
      return t("Coach.Insights.PhaseMiddlegame");
    case "endgame":
      return t("Coach.Insights.PhaseEndgame");
  }
}

/**
 * Index of the one row a block points at: the lowest or the highest value. Rows are compared as
 * they are printed, so two rows showing the same number never single one of them out, and a
 * block with fewer than two values or nothing but zeros points at none.
 */
function findSingledOutRow(
  values: readonly (number | null)[],
  pick: "lowest" | "highest",
  format: (value: number) => string,
): number | null {
  let extreme: { index: number; value: number } | null = null;
  let shownCount = 0;
  for (const [index, value] of values.entries()) {
    if (value === null) continue;
    shownCount += 1;
    if (extreme === null || (pick === "lowest" ? value < extreme.value : value > extreme.value)) {
      extreme = { index, value };
    }
  }
  if (extreme === null || shownCount < 2) return null;
  const { index: extremeIndex, value: extremeValue } = extreme;
  const printed = format(extremeValue);
  if (pick === "highest" && Number.parseFloat(printed) === 0) return null;
  const sharesPrintedValue = values.some(
    (value, index) => index !== extremeIndex && value !== null && format(value) === printed,
  );
  return sharesPrintedValue ? null : extremeIndex;
}

function SectionHeading({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <Text component="h3" id={id} size="sm" fw={500}>
      {children}
    </Text>
  );
}

function InsightsMetrics({
  insights,
  current,
}: {
  insights: CoachInsightsResult;
  current: InsightsWindowMetrics;
}) {
  const { t } = useTranslation();
  const formatSan = useFormatSan();
  const kindsHeadingId = useId();
  const previous = insights.previous;
  const showComparison = insights.showComparison;
  const deltaOf = (value: number | null, before: number | null | undefined) =>
    computeMetricDelta(value, before ?? null, showComparison);

  const phaseAccuracies = PHASES.map((phase) => current.phaseAccuracy[phase]);
  const phaseMistakes = PHASES.map((phase) => current.mistakesPerGameByPhase[phase]);
  const lowestAccuracyRow = findSingledOutRow(phaseAccuracies, "lowest", formatAccuracyPercent);
  const mostMistakesRow = findSingledOutRow(phaseMistakes, "highest", formatRate);
  const phaseMistakesScale = Math.max(...phaseMistakes);
  const overallReference = current.accuracy === null ? null : current.accuracy / 100;

  // Most frequent kind first; kinds with the same rate keep their fixed order.
  const rankedKinds = MISTAKE_KINDS.map((kind) => ({
    kind,
    rate: current.mistakesPerGameByKind[kind],
  })).sort((a, b) => b.rate - a.rate);
  const kindsScale = Math.max(...rankedKinds.map((entry) => entry.rate));

  const clockedChange = (
    <ChangeMark
      delta={deltaOf(current.clockedGamesShare, previous?.clockedGamesShare)}
      format={formatSharePercent}
      goal="none"
    />
  );

  return (
    <div
      className={marks.root}
      data-testid="coach-insights-metrics"
      data-comparison={showComparison && previous ? "" : undefined}
    >
      <div className={marks.basis}>
        <Text size="sm" c="dimmed" className={classes.tabular}>
          {t("Coach.Insights.GamesInWindow", { count: current.gameCount })}
        </Text>
        {showComparison && previous && (
          <div className={marks.comparison}>
            <Text size="xs" c="dimmed">
              {t("Coach.Insights.ComparedToPrevious", { count: previous.gameCount })}
            </Text>
            <span className={marks.legend}>
              <span className={marks.legendItem}>
                <span className={marks.swatch} data-valence="better" aria-hidden="true" />
                {t("Coach.Insights.ChangeBetter")}
              </span>
              <span className={marks.legendItem}>
                <span className={marks.swatch} data-valence="worse" aria-hidden="true" />
                {t("Coach.Insights.ChangeWorse")}
              </span>
            </span>
          </div>
        )}
        {insights.cut && (
          <Text size="xs" c="dimmed">
            {t("Coach.Insights.WindowCutNotice")}
          </Text>
        )}
      </div>

      <section className={marks.section}>
        <div className={marks.hero}>
          <div className={marks.heroFigure}>
            <SectionHeading>{t("Coach.Insights.AccuracyOverall")}</SectionHeading>
            <div className={marks.heroValueRow}>
              <span className={marks.heroValue}>{formatAccuracyPercent(current.accuracy)}</span>
              <ChangeMark
                delta={deltaOf(current.accuracy, previous?.accuracy)}
                format={formatAccuracyPercent}
                goal="higher"
              />
            </div>
          </div>
          <AccuracyTrendPlot trend={current.accuracyTrend} format={formatAccuracyPercent} />
        </div>

        <table
          className={`${marks.table} ${marks.phases}`}
          role="table"
          data-testid="coach-insights-phases"
        >
          <thead role="rowgroup">
            <tr role="row">
              <td role="cell" />
              <th role="columnheader" scope="col">
                {t("Coach.Insights.AccuracyHeading")}
              </th>
              <th role="columnheader" scope="col">
                {t("Coach.Insights.MistakesPerGame")}
              </th>
            </tr>
          </thead>
          <tbody role="rowgroup">
            {PHASES.map((phase, index) => {
              const accuracy = current.phaseAccuracy[phase];
              const mistakes = current.mistakesPerGameByPhase[phase];
              return (
                <tr role="row" key={phase}>
                  <th
                    role="rowheader"
                    scope="row"
                    className={marks.rowLabel}
                    data-strong={
                      index === lowestAccuracyRow || index === mostMistakesRow || undefined
                    }
                  >
                    {formatPhase(t, phase)}
                  </th>
                  <td
                    role="cell"
                    className={marks.measure}
                    data-measure={t("Coach.Insights.AccuracyHeading")}
                  >
                    <CoachMeter
                      track
                      tone="accuracy"
                      fraction={accuracy === null ? null : accuracy / 100}
                      soft={lowestAccuracyRow !== null && index !== lowestAccuracyRow}
                      reference={overallReference}
                      value={formatAccuracyPercent(accuracy)}
                      change={
                        <ChangeMark
                          delta={deltaOf(accuracy, previous?.phaseAccuracy[phase])}
                          format={formatAccuracyPercent}
                          goal="higher"
                        />
                      }
                    />
                  </td>
                  <td
                    role="cell"
                    className={marks.measure}
                    data-measure={t("Coach.Insights.MistakesPerGame")}
                  >
                    <CoachMeter
                      tone="mistakes"
                      fraction={phaseMistakesScale > 0 ? mistakes / phaseMistakesScale : null}
                      soft={mostMistakesRow !== null && index !== mostMistakesRow}
                      value={formatRate(mistakes)}
                      change={
                        <ChangeMark
                          delta={deltaOf(mistakes, previous?.mistakesPerGameByPhase[phase])}
                          format={formatRate}
                          goal="lower"
                        />
                      }
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {overallReference !== null && (
          <span className={marks.referenceKey} data-testid="coach-insights-reference-key">
            <span className={marks.referenceKeyMark} aria-hidden="true" />
            {t("Coach.Insights.AccuracyOverall")}
          </span>
        )}
      </section>

      <div className={marks.columns}>
        <section className={marks.section}>
          <SectionHeading id={kindsHeadingId}>
            {t("Coach.Insights.MistakesByKindHeading")}
          </SectionHeading>
          <table
            className={marks.table}
            role="table"
            aria-labelledby={kindsHeadingId}
            data-testid="coach-insights-kinds"
          >
            <tbody role="rowgroup">
              {rankedKinds.map(({ kind, rate }) => (
                <tr role="row" key={kind}>
                  <th role="rowheader" scope="row" className={marks.rowLabel}>
                    {formatCoachMistakeKind(t, kind)}
                  </th>
                  <td role="cell">
                    <CoachMeter
                      tone="mistakes"
                      fraction={kindsScale > 0 ? rate / kindsScale : null}
                      value={formatRate(rate)}
                      change={
                        <ChangeMark
                          delta={deltaOf(rate, previous?.mistakesPerGameByKind[kind])}
                          format={formatRate}
                          goal="lower"
                        />
                      }
                    />
                  </td>
                </tr>
              ))}
            </tbody>
            {/* Typically several times larger than any named kind, so it gets no bar on their scale. */}
            <tfoot role="rowgroup">
              <tr role="row">
                <th role="rowheader" scope="row" className={marks.rowLabel}>
                  {formatCoachMistakeKind(t, "other")}
                </th>
                <td role="cell">
                  <CoachMeter
                    tone="mistakes"
                    fraction={null}
                    value={formatRate(current.mistakesPerGameByKind.other)}
                    valueClassName={marks.tfootValue}
                    change={
                      <ChangeMark
                        delta={deltaOf(
                          current.mistakesPerGameByKind.other,
                          previous?.mistakesPerGameByKind.other,
                        )}
                        format={formatRate}
                        goal="lower"
                      />
                    }
                  />
                </td>
              </tr>
            </tfoot>
          </table>
        </section>

        <section className={marks.section}>
          <SectionHeading>{t("Coach.Insights.TimeUsageHeading")}</SectionHeading>
          {current.clockedGameCount === 0 ? (
            <div className={marks.caption} data-testid="coach-insights-no-clock">
              <Text size="sm" c="dimmed">
                {t("Coach.Insights.NoClockData")}
              </Text>
              {clockedChange}
            </div>
          ) : (
            <>
              <div className={marks.caption}>
                <Text size="xs" c="dimmed" className={classes.tabular}>
                  {t("Coach.Insights.ClockedGamesBasis", {
                    count: current.clockedGameCount,
                    share: formatSharePercent(current.clockedGamesShare),
                  })}
                </Text>
                {clockedChange}
              </div>
              <ul className={marks.meterList} data-testid="coach-insights-time">
                <li className={marks.meterItem}>
                  {t("Coach.Insights.TimeTroubleGamesShare")}
                  <CoachMeter
                    track
                    tone="mistakes"
                    fraction={current.timeTroubleGamesShare}
                    value={formatSharePercent(current.timeTroubleGamesShare)}
                    change={
                      <ChangeMark
                        delta={deltaOf(
                          current.timeTroubleGamesShare,
                          previous?.timeTroubleGamesShare,
                        )}
                        format={formatSharePercent}
                        goal="lower"
                      />
                    }
                  />
                </li>
                <li className={marks.meterItem}>
                  {t("Coach.Insights.TimeTroubleMistakesShare")}
                  <CoachMeter
                    track
                    tone="mistakes"
                    fraction={current.timeTroubleMistakesShare}
                    value={formatSharePercent(current.timeTroubleMistakesShare)}
                    change={
                      <ChangeMark
                        delta={deltaOf(
                          current.timeTroubleMistakesShare,
                          previous?.timeTroubleMistakesShare,
                        )}
                        format={formatSharePercent}
                        goal="lower"
                      />
                    }
                  />
                </li>
              </ul>
            </>
          )}
        </section>
      </div>

      <section className={marks.section}>
        <SectionHeading>{t("Coach.Insights.RepertoireHeading")}</SectionHeading>
        <Text size="sm" c="dimmed" className={classes.tabular}>
          {t("Coach.Insights.RepertoireLeftFirstCount", {
            count: current.repertoireLeftFirstCount,
          })}
        </Text>
        {current.topRepertoireDepartures.length > 0 && (
          <Paper component="ul" variant="inset" p="sm" radius="md" className={marks.departures}>
            {current.topRepertoireDepartures.map((dep) => (
              <li
                key={`${dep.fileName}-${dep.moveNumber}-${dep.played}-${dep.expected.join(",")}`}
                className={`${marks.departure} wrap-anywhere`}
              >
                <span className={marks.departureMove}>
                  {t("Coach.Insights.RepertoireMove", { moveNumber: dep.moveNumber })}
                </span>
                <span className={marks.departurePlayed}>{formatSan(dep.played)}</span>
                <span className={marks.departureExpected}>
                  {t("Coach.Insights.RepertoireInsteadOf", {
                    expected: dep.expected.map(formatSan).join(", "),
                  })}
                </span>
                <span className={marks.departureFile}>{dep.fileName}</span>
                <span className={marks.departureCount}>
                  {t("Coach.Insights.RepertoireDepartureCount", { count: dep.count })}
                </span>
              </li>
            ))}
          </Paper>
        )}
      </section>
    </div>
  );
}

/** Value of the list's first option, "All", which clears the ticked time controls. */
const ALL_TIME_CLASSES = "\0all";

/**
 * The Time control filter: any combination of time controls, none ticked meaning all. It is built
 * the way Mantine Select builds itself (a read-only input trigger with button keys), so it looks,
 * opens and answers keys like the Window and Color drop-downs beside it, but its list stays open
 * while options are ticked and starts with "All". Ticked options carry `aria-checked`, because
 * Mantine moves `aria-selected` along with the keyboard highlight.
 */
function TimeClassFilter({
  label,
  allLabel,
  options,
  value,
  onChange,
}: {
  label: string;
  allLabel: string;
  /** In display order. */
  options: readonly { value: ReviewTimeClass; label: string }[];
  value: readonly ReviewTimeClass[];
  onChange: (next: ReviewTimeClass[]) => void;
}) {
  const combobox = useCombobox({
    onDropdownClose: () => combobox.resetSelectedOption(),
    onDropdownOpen: () => combobox.updateSelectedOptionIndex("active"),
  });

  // Ticked options are named and reported in display order, whatever order they were ticked in.
  const ticked = options.filter((option) => value.includes(option.value));
  const summary = ticked.length === 0 ? allLabel : ticked.map((option) => option.label).join(", ");
  const isTimeClass = (submitted: string): submitted is ReviewTimeClass =>
    options.some((option) => option.value === submitted);

  return (
    <Combobox
      store={combobox}
      onOptionSubmit={(submitted) => {
        if (!isTimeClass(submitted)) {
          onChange([]);
          return;
        }
        const next = value.includes(submitted)
          ? value.filter((entry) => entry !== submitted)
          : [...value, submitted];
        onChange(
          options.filter((option) => next.includes(option.value)).map((option) => option.value),
        );
      }}
    >
      <Combobox.Target targetType="button" autoComplete="off">
        <InputBase
          readOnly
          pointer
          aria-label={label}
          title={summary}
          value={summary}
          classNames={{ input: inputClasses.trigger }}
          rightSection={<Combobox.Chevron />}
          rightSectionPointerEvents="none"
          onClick={() => combobox.toggleDropdown()}
          // Options keep the focus on the input while clicked, so blurring means leaving the filter.
          onBlur={() => combobox.closeDropdown()}
        />
      </Combobox.Target>
      <Combobox.Dropdown>
        <Combobox.Options aria-label={label} aria-multiselectable>
          {[{ value: ALL_TIME_CLASSES, label: allLabel }, ...options].map((option) => {
            const checked = isTimeClass(option.value)
              ? value.includes(option.value)
              : ticked.length === 0;
            return (
              <Combobox.Option
                key={option.value}
                value={option.value}
                active={checked}
                aria-checked={checked}
                className={Combobox.classes.optionsDropdownOption}
              >
                {checked && <CheckIcon className={Combobox.classes.optionsDropdownCheckIcon} />}
                <span>{option.label}</span>
              </Combobox.Option>
            );
          })}
        </Combobox.Options>
      </Combobox.Dropdown>
    </Combobox>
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

  const timeClassOptions: { value: ReviewTimeClass; label: string }[] = [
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

  // A pattern review over what the section shows (step 4, K5), only once the personal coach is
  // on and the section shows numbers.
  const atoms = useStore();
  const personalCoachOn = useAtomValue(personalCoachOnAtom);
  const showsNumbers = !error && Boolean(insights?.hasEnoughGames && insights.current);
  const askCoach = () => {
    const window = windowOptions.find((option) => option.value === filters.window)?.label ?? "";
    const timeControl =
      filters.timeClasses.length === 0
        ? t("Coach.Filters.TimeClass.All")
        : timeClassOptions
            .filter((option) => filters.timeClasses.includes(option.value))
            .map((option) => option.label)
            .join(", ");
    const color = sideOptions.find((option) => option.value === filters.side)?.label ?? "";
    startPersonalCoachWork(atoms, {
      kind: "patternReview",
      filters,
      question: t("PersonalCoach.PatternReview.FirstMessage", { window, timeControl, color }),
    });
  };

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
          {personalCoachOn && showsNumbers && (
            <Button
              size="xs"
              variant="default"
              leftSection={<AiChatIcon size="0.875rem" aria-hidden />}
              onClick={askCoach}
              data-testid="coach-insights-ask-coach"
            >
              {t("Coach.Insights.AskCoach")}
            </Button>
          )}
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
            <TimeClassFilter
              label={t("Coach.Filters.TimeClassLabel")}
              allLabel={t("Coach.Filters.TimeClass.All")}
              options={timeClassOptions}
              value={filters.timeClasses}
              onChange={(timeClasses) => onChangeFilters({ ...filters, timeClasses })}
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
          <InsightsMetrics insights={insights} current={insights.current} />
        )}
      </Stack>
    </Card>
  );
}
