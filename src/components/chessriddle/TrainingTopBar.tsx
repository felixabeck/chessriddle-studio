import { Menu, Paper, SegmentedControl, Tooltip, UnstyledButton } from "@mantine/core";
import { Check, ChevronDown, ExternalLink, Keyboard, Settings, Star } from "lucide-react";
import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import type { TrainingSettings } from "@/bindings";
import { Emoji } from "@/components/common/Emoji";
import IconAction from "@/components/common/IconAction";
import { emojiOf } from "@/components/common/iconCatalog";
import type { TrainingSession } from "@/state/chessRiddleTraining";
import { chessRiddleTrainingSessions as sessions } from "@/state/chessRiddleTraining";
import { trainingRating, type trainingSummary } from "@/state/chessRiddleTrainingSummary";
import { trainingDepth } from "@/utils/chessRiddleTraining";
import { fitMenuToWindow } from "@/components/common/menuFit";
import { trainingModeSections } from "./trainingLabels";
import TrainingTimer from "./TrainingTimer";
import TrainingSessionButton from "./TrainingSessionButton";
import { useTrainingTree } from "./useTrainingSession";
import classes from "./TrainingTopBar.module.css";

const FIT_TO_WINDOW = fitMenuToWindow("100vh");

type Summary = ReturnType<typeof trainingSummary.get>;

/** The website's top bar: mode, move counter, Rated/Unrated, timer, the user's rating, settings. */
export default function TrainingTopBar({
  id,
  state,
  summary,
  effective,
  settingsReady,
  activeFilters,
  websitePending,
  onOpenSettings,
  onOpenShortcuts,
  onOpenWebsite,
  onOpenSession,
}: {
  id: string;
  state: TrainingSession;
  summary: Summary;
  effective: TrainingSettings;
  settingsReady: boolean;
  activeFilters: string;
  websitePending: boolean;
  onOpenSettings: () => void;
  onOpenShortcuts: () => void;
  onOpenWebsite: () => void;
  /** Opens a training session; missing inside one. */
  onOpenSession?: () => void;
}) {
  const { t } = useTranslation();
  const { puzzle, phase, treeStore, source, mode } = state;
  const tree = useTrainingTree(treeStore);
  const solving = phase === "solving";
  // The ChessRiddle source's modes, as the website offers them, then the user's mistakes.
  const sections = trainingModeSections(t);
  const current =
    source === "tactics"
      ? sections.flatMap((section) => section.modes).find((item) => item.mode === mode)
      : undefined;
  const modeLabel = current?.label ?? t("Training.Mistakes");
  const modeContent = (
    <>
      <Emoji glyph={current?.glyph ?? emojiOf("due")} />
      <span className={classes.modeLabel}>{modeLabel}</span>
    </>
  );
  const mistakesLabel =
    state.mistakeCount === null
      ? t("Training.Mistakes")
      : t("Training.MistakesCount", { mistakes: state.mistakeCount });
  const switchDisabled = phase === "submitting" || !state.available;
  const lockedReason = state.unratedOnly ? t("Training.UnratedByHelp") : t("Training.RatedLocked");
  const ratedLocked = !sessions.canChangeRated(id, state);
  // The website shows the rating the puzzle's type counts for; before a mixed puzzle is classified
  // that is the tactic rating.
  const typeRating = summary.ratings[trainingRating(puzzle?.kind ?? null)];
  const ratingChange =
    typeRating.ratedAttempts > 0
      ? ` (${typeRating.change >= 0 ? "+" : ""}${typeRating.change})`
      : "";
  const ratingDetails =
    summary.attempts > 0
      ? `${t("Training.Session.Solved")} ${summary.correct} / ${summary.attempts} · ${t("Training.Session.Success")} ${Math.round((summary.correct / summary.attempts) * 100)}%`
      : t("Training.Session.Title");
  return (
    <Paper withBorder className={classes.bar} data-training-topbar>
      {/* A training session decides the mode of its exercises. */}
      {state.exercise ? (
        <span className={classes.chip} data-training-mode>
          {modeContent}
        </span>
      ) : (
        <Menu
          position="bottom-start"
          shadow="md"
          withinPortal
          middlewares={FIT_TO_WINDOW}
          classNames={{ dropdown: classes.menu, itemLabel: classes.menuLabel }}
        >
          <Menu.Target>
            <UnstyledButton
              className={classes.mode}
              aria-label={`${t("Training.Mode")}: ${modeLabel}`}
              data-training-mode
            >
              {modeContent}
              <ChevronDown size={14} aria-hidden />
            </UnstyledButton>
          </Menu.Target>
          <Menu.Dropdown>
            {sections.map((section) => (
              <Fragment key={section.label}>
                <div role="group" aria-label={section.label}>
                  <Menu.Label fw={600}>{section.label}</Menu.Label>
                  {section.modes.map((item) => (
                    <Menu.Item
                      key={item.mode}
                      aria-current={current === item ? "true" : undefined}
                      leftSection={<Emoji glyph={item.glyph} />}
                      rightSection={current === item && <Check size={14} aria-hidden />}
                      disabled={switchDisabled}
                      onClick={() => void sessions.next(id, "tactics", item.mode)}
                      data-training-mode-item={item.mode}
                    >
                      {item.label}
                    </Menu.Item>
                  ))}
                </div>
                <Menu.Divider />
              </Fragment>
            ))}
            {/* A source of puzzles, not a mode: it brings back puzzles of every type. */}
            <Menu.Item
              aria-current={source === "mistakes" ? "true" : undefined}
              leftSection={<Emoji glyph={emojiOf("due")} />}
              rightSection={source === "mistakes" && <Check size={14} aria-hidden />}
              disabled={switchDisabled}
              onClick={() => void sessions.next(id, "mistakes")}
            >
              {mistakesLabel}
            </Menu.Item>
            <Menu.Divider />
            <Menu.Item
              leftSection={<ExternalLink size={14} />}
              disabled={websitePending}
              onClick={onOpenWebsite}
            >
              {t("Training.Website")}
            </Menu.Item>
          </Menu.Dropdown>
        </Menu>
      )}
      {/* A mixed puzzle's length is part of its type, so it shows only after the guess. */}
      {effective.showMoveCounter && puzzle?.kind && puzzle.kind !== "evaluation" && tree && (
        <span
          className={classes.chip}
          aria-label={t("Training.MoveCount", {
            entered: trainingDepth(tree.root),
            total: puzzle.solutionPlyCount,
          })}
          data-training-move-count
        >
          {trainingDepth(tree.root)} / {puzzle.solutionPlyCount}
        </span>
      )}
      {source === "tactics" && puzzle && (
        <Tooltip label={lockedReason} disabled={!ratedLocked || !solving}>
          <SegmentedControl
            size="xs"
            radius="xl"
            className={classes.rated}
            aria-label={t("Training.RatedChoice")}
            value={state.rated ? "rated" : "unrated"}
            disabled={ratedLocked}
            onChange={(value) => sessions.setRated(id, value === "rated")}
            data={[
              {
                value: "rated",
                label: (
                  <span className={classes.ratedLabel}>
                    <Star size={12} fill="currentColor" aria-hidden />
                    {t("Training.RatedOption")}
                  </span>
                ),
              },
              {
                value: "unrated",
                label: (
                  <span className={classes.ratedLabel}>
                    <Star size={12} aria-hidden />
                    {t("Training.UnratedOption")}
                  </span>
                ),
              },
            ]}
            data-training-rated
          />
        </Tooltip>
      )}
      {solving && effective.showTimer && state.elapsedStart !== null && (
        <span className={classes.timer}>
          <TrainingTimer start={state.elapsedStart} settings={effective} />
        </span>
      )}
      {settingsReady && (
        <span id={`training-filters-${id}`} className={classes.filters} data-training-filters>
          {activeFilters}
        </span>
      )}
      <div className={classes.end}>
        {onOpenSession && <TrainingSessionButton onOpen={onOpenSession} />}
        <Tooltip
          label={ratingDetails}
          multiline
          maw="calc(100vw - 2rem)"
          middlewares={{ flip: true, shift: true }}
        >
          <span
            className={classes.chip}
            data-training-rating
            aria-label={`${t("Training.Session.Rating")} ${typeRating.rating ?? "—"}${ratingChange}`}
          >
            <span className={classes.you}>{t("Training.You")}</span> {typeRating.rating ?? "—"}
            {ratingChange}
          </span>
        </Tooltip>
        {settingsReady && (
          <IconAction
            variant="subtle"
            label={t("Training.Settings.Title")}
            detail={activeFilters}
            aria-describedby={`training-filters-${id}`}
            onClick={onOpenSettings}
          >
            <Settings size={18} />
          </IconAction>
        )}
        <IconAction
          variant="subtle"
          label={t("Training.Shortcuts.Title")}
          onClick={onOpenShortcuts}
        >
          <Keyboard size={18} />
        </IconAction>
      </div>
    </Paper>
  );
}
