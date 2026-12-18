import {
  Badge,
  Button,
  Group,
  Loader,
  Paper,
  Portal,
  SegmentedControl,
  Slider,
  Stack,
  Text,
  Title,
} from "@mantine/core";
import { ExternalLink } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import type { Quickstart, RunPlan, TrainingRun } from "@/bindings";
import MotifPicker from "@/components/chessriddle/MotifPicker";
import TrainingError from "@/components/chessriddle/TrainingError";
import { useWebsitePage } from "@/components/chessriddle/useWebsitePage";
import AppModal from "@/components/common/AppModal";
import ChoiceRow from "@/components/common/ChoiceRow";
import { EmojiLabel } from "@/components/common/Emoji";
import { emojiOf } from "@/components/common/iconCatalog";
import { ChessRiddleAccountCard } from "@/components/home/ChessRiddleAccountCard";
import PuzzleBoardSurface from "@/components/puzzles/PuzzleBoardSurface";
import { useHiddenNotationArea } from "@/components/tabs/boardNotationVisibility";
import { requiresChessRiddleConnection } from "@/platform/chessriddle";
import { trainingSettings } from "@/state/chessRiddleTrainingSettings";
import { trainingRuns as runs, type TrainingRunTab } from "@/state/trainingRun";
import { formatRelativeTime } from "@/utils/format";
import { INITIAL_FEN } from "chessops/fen";
import RunProblem, { StartProblem } from "./RunProblem";
import {
  FOCUS_GLYPHS,
  focusLabel,
  originLabel,
  RUN_DIFFICULTY_GLYPHS,
  runDifficultyLabel,
} from "./runLabels";
import classes from "./TrainingRun.module.css";

/** The server's range for the length of a session, in minutes. */
const MINUTES = { min: 20, max: 90, step: 5 } as const;
const DEFAULT_QUICKSTART: Quickstart = {
  minutes: 30,
  focus: "tactics",
  difficulty: "easy",
  motif: null,
};
const FOCUSES = ["tactics", "visualization"] as const;
const DIFFICULTIES = ["easy", "normal", "difficult"] as const;

/** A board without a game and the panel beside it, for the setup and the summary. */
export function RunPanel({ children, view }: { children: React.ReactNode; view: string }) {
  // Nothing here is notation, so the panel takes the whole column.
  useHiddenNotationArea(true);
  return (
    <>
      <Portal target="#left" style={{ height: "100%" }}>
        <PuzzleBoardSurface
          position={null}
          fen={INITIAL_FEN}
          orientation="white"
          canPlay={false}
          onMove={() => {}}
        />
      </Portal>
      <Portal target="#topRight">
        <Paper withBorder className={classes.panel} data-training-run={view}>
          <Stack gap="sm">{children}</Stack>
        </Paper>
      </Portal>
    </>
  );
}

export default function RunSetup({ id, state }: { id: string; state: TrainingRunTab }) {
  const { t } = useTranslation();
  const { active, plans, starting, startError } = state;
  const [mode, setMode] = useState<"quickstart" | "plans">("quickstart");
  const website = useWebsitePage();
  const read = () => void runs.refresh(id);
  const errors = [active.error, plans.error, startError];
  const needsAccount = errors.some(requiresChessRiddleConnection);
  const needsGold = errors.includes("goldRequired");
  return (
    <RunPanel view="setup">
      <div>
        <Title order={3}>
          <EmojiLabel glyph={emojiOf("trainingSession")} label={t("TrainingRun.Title")} />
        </Title>
        <Text size="sm" c="dimmed">
          {t("TrainingRun.Intro")}
        </Text>
      </div>
      {needsAccount ? (
        <div data-training-run-connect>
          <Text size="sm">{t("TrainingRun.Connect")}</Text>
          <ChessRiddleAccountCard onConnected={read} />
          <Button variant="default" onClick={read}>
            {t("Training.TryAgain")}
          </Button>
        </div>
      ) : needsGold ? (
        <Stack gap="xs" align="flex-start" data-training-run-gold>
          <Text size="sm">{t("TrainingRun.Gold")}</Text>
          <Group gap="xs">
            <Button
              rightSection={<ExternalLink size={14} />}
              loading={website.pending}
              onClick={() => website.open({ page: "upgrade" })}
            >
              {t("TrainingRun.GoldLink")}
            </Button>
            <Button variant="default" onClick={read}>
              {t("Training.TryAgain")}
            </Button>
          </Group>
        </Stack>
      ) : (
        <>
          <ActiveRun id={id} state={state} />
          <SegmentedControl
            fullWidth
            aria-label={t("TrainingRun.Title")}
            value={mode}
            onChange={(next) => setMode(next as typeof mode)}
            data={[
              { value: "quickstart", label: t("TrainingRun.Quickstart") },
              { value: "plans", label: t("TrainingRun.MyPlans") },
            ]}
          />
          <StartProblem state={state} />
          {mode === "quickstart" ? (
            <QuickstartForm id={id} starting={starting} />
          ) : (
            <Plans id={id} state={state} website={website} />
          )}
        </>
      )}
      {website.error && <TrainingError id={id} error={website.error} />}
    </RunPanel>
  );
}

/** The session the account has open, wherever it was started. */
function ActiveRun({ id, state }: { id: string; state: TrainingRunTab }) {
  const { t } = useTranslation();
  const { active, starting } = state;
  if (active.status === "idle" || active.status === "loading")
    return (
      <Group role="status" gap="xs">
        <Loader size="sm" />
        <Text size="sm">{t("Common.Loading")}</Text>
      </Group>
    );
  if (active.error)
    return (
      <RunProblem
        title={t("TrainingRun.ActiveUnread")}
        error={active.error}
        onRetry={() => void runs.readActive(id)}
      />
    );
  if (!active.value) return null;
  return <ResumeCard id={id} run={active.value} starting={starting} />;
}

function ResumeCard({ id, run, starting }: { id: string; run: TrainingRun; starting: boolean }) {
  const { t } = useTranslation();
  return (
    <div className={classes.resume} data-training-run-resume>
      <div>
        <Text size="sm" fw={600}>
          {t("TrainingRun.Active")}
        </Text>
        <Text size="sm" c="dimmed">
          {originLabel(run.origin, t)}
        </Text>
      </div>
      <Button loading={starting} onClick={() => void runs.resume(id)}>
        {t("TrainingRun.Resume")}
      </Button>
    </div>
  );
}

function MinutesSlider({
  value,
  min,
  onChange,
}: {
  value: number;
  min: number;
  onChange: (minutes: number) => void;
}) {
  const { t } = useTranslation();
  const label = t("Training.Settings.Duration");
  return (
    <div>
      <Group justify="space-between">
        <Text size="sm" fw={500}>
          {label}
        </Text>
        <Text size="sm" fw={600} data-training-run-minutes>
          {t("Training.Settings.Minutes", { minutes: value })}
        </Text>
      </Group>
      <Slider
        thumbLabel={label}
        min={min}
        max={MINUTES.max}
        step={MINUTES.step}
        label={null}
        value={value}
        onChange={onChange}
      />
    </div>
  );
}

function QuickstartForm({ id, starting }: { id: string; starting: boolean }) {
  const { t } = useTranslation();
  const settings = useSyncExternalStore(trainingSettings.subscribe, trainingSettings.get);
  useEffect(() => {
    void trainingSettings.load();
  }, []);
  // The account's last choice until the player changes something here.
  const [draft, setDraft] = useState<Quickstart | null>(null);
  const choice = draft ?? settings.values.lastQuickstart ?? DEFAULT_QUICKSTART;
  const update = (patch: Partial<Quickstart>) => setDraft({ ...choice, ...patch });
  // The website offers a motif for easy tactics only, and adds it to the main part.
  const takesMotif = choice.focus === "tactics" && choice.difficulty === "easy";
  // The last choice may name a motif the website no longer has, or the list did not load.
  const motif =
    takesMotif && choice.motif && settings.motifs.includes(choice.motif) ? choice.motif : null;
  return (
    <Stack gap="sm" data-training-run-quickstart>
      {settings.error && (
        <RunProblem error={settings.error} onRetry={() => void trainingSettings.load(true)} />
      )}
      <MinutesSlider
        value={choice.minutes}
        min={MINUTES.min}
        onChange={(minutes) => update({ minutes })}
      />
      <ChoiceRow label={t("TrainingRun.Focus")}>
        <SegmentedControl
          fullWidth
          value={choice.focus}
          onChange={(focus) => update({ focus: focus as Quickstart["focus"] })}
          data={FOCUSES.map((value) => ({
            value,
            label: <EmojiLabel glyph={FOCUS_GLYPHS[value]} label={focusLabel(value, t)} />,
          }))}
        />
      </ChoiceRow>
      <ChoiceRow label={t("Training.Settings.Difficulty")}>
        <SegmentedControl
          fullWidth
          value={choice.difficulty}
          onChange={(difficulty) => update({ difficulty: difficulty as Quickstart["difficulty"] })}
          data={DIFFICULTIES.map((value) => ({
            value,
            label: (
              <EmojiLabel
                glyph={RUN_DIFFICULTY_GLYPHS[value]}
                label={runDifficultyLabel(value, t)}
              />
            ),
          }))}
        />
        <Text size="xs" c="dimmed">
          {t("TrainingRun.DifficultyHelp")}
        </Text>
      </ChoiceRow>
      {takesMotif && (
        <div>
          <MotifPicker
            motifs={settings.motifs}
            value={motif}
            disabled={settings.status !== "ready" || !!settings.motifError}
            onChange={(chosen) => update({ motif: chosen })}
          />
          {settings.motifError && (
            <RunProblem
              error={settings.motifError}
              onRetry={() => void trainingSettings.retryMotifs()}
            />
          )}
          <Text size="xs" c="dimmed">
            {t("TrainingRun.MotifHelp")}
          </Text>
        </div>
      )}
      <Button
        size="md"
        loading={starting}
        onClick={() =>
          void runs.start(id, {
            kind: "quickstart",
            choice: { ...choice, motif },
          })
        }
        data-training-run-start
      >
        {t("Coordinates.Start")}
      </Button>
    </Stack>
  );
}

function Plans({
  id,
  state,
  website,
}: {
  id: string;
  state: TrainingRunTab;
  website: ReturnType<typeof useWebsitePage>;
}) {
  const { t } = useTranslation();
  const { plans, starting } = state;
  const [chosen, setChosen] = useState<{ plan: RunPlan; minutes: number } | null>(null);
  const list = plans.value ?? [];
  return (
    <Stack gap="xs" data-training-run-plans>
      {(plans.status === "idle" || plans.status === "loading") && (
        <Group role="status" gap="xs">
          <Loader size="sm" />
          <Text size="sm">{t("Common.Loading")}</Text>
        </Group>
      )}
      {plans.error && (
        <RunProblem
          title={t("TrainingRun.PlansUnread")}
          error={plans.error}
          onRetry={() => void runs.readPlans(id)}
        />
      )}
      {plans.status === "ready" && list.length === 0 && (
        <Text size="sm">{t("TrainingRun.NoPlans")}</Text>
      )}
      {list.length > 0 && (
        <ul className={classes.plans}>
          {list.map((plan) => (
            <PlanRow
              key={plan.id}
              plan={plan}
              busy={starting}
              linkPending={website.pending}
              onStart={() => setChosen({ plan, minutes: startMinutes(plan) })}
              onEdit={() => website.open({ page: "trainingPlan", planId: plan.id })}
            />
          ))}
        </ul>
      )}
      <Group gap="xs">
        <Button
          variant="subtle"
          size="xs"
          rightSection={<ExternalLink size={14} />}
          loading={website.pending}
          onClick={() => website.open({ page: "trainingPlans" })}
        >
          {t("TrainingRun.ManagePlans")}
        </Button>
        {/* A plan changed in the browser shows up here without a restart. */}
        <Button
          variant="subtle"
          size="xs"
          disabled={plans.status === "loading"}
          onClick={() => void runs.readPlans(id)}
        >
          {t("Common.Reload")}
        </Button>
      </Group>
      <AppModal
        opened={chosen !== null}
        onClose={() => setChosen(null)}
        title={t("TrainingRun.StartPlan")}
      >
        {chosen && (
          <Stack>
            <Text fw={600}>{chosen.plan.name}</Text>
            <MinutesSlider
              value={chosen.minutes}
              min={startMinutes(chosen.plan)}
              onChange={(minutes) => setChosen({ ...chosen, minutes })}
            />
            <Group justify="flex-end">
              <Button variant="default" onClick={() => setChosen(null)}>
                {t("Common.Cancel")}
              </Button>
              <Button
                onClick={() => {
                  setChosen(null);
                  void runs.start(id, {
                    kind: "plan",
                    planId: chosen.plan.id,
                    minutes: chosen.minutes,
                  });
                }}
              >
                {t("Coordinates.Start")}
              </Button>
            </Group>
          </Stack>
        )}
      </AppModal>
    </Stack>
  );
}

/** The shortest session a plan can be started with, on the website's five-minute steps. */
function startMinutes({ minimumMinutes }: RunPlan): number {
  return Math.max(MINUTES.min, Math.ceil(minimumMinutes / MINUTES.step) * MINUTES.step);
}

function PlanRow({
  plan,
  busy,
  linkPending,
  onStart,
  onEdit,
}: {
  plan: RunPlan;
  busy: boolean;
  linkPending: boolean;
  onStart: () => void;
  onEdit: () => void;
}) {
  const { t, i18n } = useTranslation();
  const tooLong = startMinutes(plan) > MINUTES.max;
  const details = [
    t("TrainingRun.Minimum", { minutes: plan.minimumMinutes }),
    plan.lastUsedAt
      ? t("TrainingRun.LastUsed", {
          time: formatRelativeTime(Date.parse(plan.lastUsedAt), Date.now(), i18n.language),
        })
      : t("TrainingRun.NeverUsed"),
    ...(plan.accuracy === null ? [] : [t("TrainingRun.PlanAccuracy", { accuracy: plan.accuracy })]),
  ];
  return (
    <li className={classes.plan} data-training-run-plan={plan.id}>
      <div className={classes.planText}>
        <Group gap="xs">
          <Text fw={600} className={classes.planName}>
            {plan.name}
          </Text>
          {!plan.isComplete && <Badge color="warning">{t("TrainingRun.Incomplete")}</Badge>}
        </Group>
        <Text size="xs" c="dimmed">
          {details.join(" · ")}
        </Text>
        {(!plan.isComplete || tooLong) && (
          <Text size="xs">
            {plan.isComplete ? t("TrainingRun.PlanTooLong") : t("TrainingRun.IncompleteHelp")}
          </Text>
        )}
      </div>
      <Group gap="xs" className={classes.planActions}>
        <Button
          size="xs"
          variant="default"
          rightSection={<ExternalLink size={14} />}
          disabled={linkPending}
          onClick={onEdit}
        >
          {t("TrainingRun.EditPlan")}
        </Button>
        <Button
          size="xs"
          disabled={!plan.isComplete || tooLong}
          loading={busy}
          aria-label={t("TrainingRun.StartNamed", { name: plan.name })}
          onClick={onStart}
        >
          {t("Coordinates.Start")}
        </Button>
      </Group>
    </li>
  );
}
