import {
  Alert,
  Badge,
  Button,
  Paper,
  Portal,
  Progress,
  SegmentedControl,
  Stack,
  Switch,
  Text,
  Title,
} from "@mantine/core";
import { Link } from "@tanstack/react-router";
import { useAtom } from "jotai";
import { type ReactNode, useCallback, useEffect, useSyncExternalStore } from "react";
import { useHotkeys } from "@/hooks/useHotkeys";
import { useTranslation } from "react-i18next";
import type { PracticeSessionStart } from "@/bindings";
import ChoiceRow from "@/components/common/ChoiceRow";
import { EmojiLabel } from "@/components/common/Emoji";
import { emojiOf } from "@/components/common/iconCatalog";
import SideLabel from "@/components/common/SideLabel";
import { trainingErrorMessage } from "@/components/chessriddle/TrainingError";
import { trainingHotkeyOptions } from "@/components/chessriddle/trainingHotkeys";
import { useHiddenNotationArea } from "@/components/tabs/boardNotationVisibility";
import {
  type CoordinatesRoundConfig,
  type CoordinatesSettings,
  STANDARD_ROUND_SECONDS,
  coordinatesSessions as sessions,
  coordinatesSettingsAtom,
  initialCoordinatesSession,
  roundConfig,
} from "@/state/coordinatesTraining";
import { formatClockInput } from "@/utils/clock";
import CoordinatesBoard from "./CoordinatesBoard";
import classes from "./CoordinatesTraining.module.css";

/** The last seconds of a round are shown in the warning colour, as on the website. */
const ENDING_SECONDS = 10;

const NO_SESSION = initialCoordinatesSession();

/** A pure read: a render of a tab that is closing never recreates its session. */
function useCoordinatesSession(id: string) {
  const subscribe = useCallback((listener: () => void) => sessions.subscribe(id, listener), [id]);
  const snapshot = useCallback(() => sessions.get(id) ?? NO_SESSION, [id]);
  return useSyncExternalStore(subscribe, snapshot);
}

/** A round as an exercise of a training session, which decides everything but the side. */
export type RunRound = {
  config: Omit<CoordinatesRoundConfig, "side">;
  /** The session's record for the Coach, which the round becomes part of. */
  record: PracticeSessionStart;
  /** The session's progress, above the panel. */
  lead: ReactNode;
  nextDisabled: boolean;
  onNext: () => void;
};

/** The website's coordinates trainer. It needs no account; with one, 30-second rounds are saved. */
export default function CoordinatesTraining({ id, run }: { id: string; run?: RunRound }) {
  const { t } = useTranslation();
  const session = useCoordinatesSession(id);
  const [settings, setSettings] = useAtom(coordinatesSettingsAtom);
  const { round, result, disconnected, saving, unsaved, saveError } = session;
  const playing = round !== null;
  // A training session's round of another length is no record, so nothing is said about one.
  const counts = !run || run.config.seconds === STANDARD_ROUND_SECONDS;
  const chosen = run ? { ...run.config, side: settings.side } : roundConfig(settings);
  const config = round?.config ?? chosen;
  const best = session.best[config.mode];
  const update = (patch: Partial<CoordinatesSettings>) => setSettings({ ...settings, ...patch });
  const start = () => sessions.start(id, chosen, run?.record);
  // In a training session the first round counts; the next exercise follows it.
  const finished = run !== undefined && result !== null;
  const proceed = () => {
    if (!finished) start();
    else if (!run.nextDisabled) run.onNext();
  };

  // Nothing of a round is notation, so the panel takes the whole column.
  useHiddenNotationArea(true);
  useEffect(() => {
    void sessions.refresh(id);
    return () => sessions.leave(id);
  }, [id]);
  useHotkeys("enter", proceed, {
    ...trainingHotkeyOptions(),
    enabled: !playing,
  });

  return (
    <>
      <Portal target="#left" style={{ height: "100%" }}>
        <CoordinatesBoard
          config={config}
          round={round}
          onClick={(square) => sessions.click(id, square)}
          onChoose={(choice) => sessions.choose(id, choice)}
        />
      </Portal>
      <Portal target="#topRight">
        <div className={classes.column}>
          {run?.lead}
          <Paper
            withBorder
            className={classes.panel}
            data-coordinates-panel
            data-coordinates-phase={playing ? "playing" : result ? "finished" : "idle"}
          >
            <Stack gap="sm">
              <div>
                <Title order={3}>
                  <EmojiLabel glyph={emojiOf("coordinates")} label={t("Coordinates.Title")} />
                </Title>
                <Text size="sm" c="dimmed">
                  {config.mode === "findSquare"
                    ? t("Coordinates.FindHelp")
                    : t("Coordinates.NameHelp")}
                </Text>
              </div>

              {round && (
                <>
                  <dl className={classes.figures}>
                    <div>
                      <dt>{t("Coordinates.Score")}</dt>
                      <dd data-coordinates-score>{round.score}</dd>
                    </div>
                    <div>
                      <dt>{t("Coordinates.Time")}</dt>
                      <dd
                        data-coordinates-clock
                        data-ending={
                          (round.config.seconds !== null && round.clock <= ENDING_SECONDS) ||
                          undefined
                        }
                      >
                        {formatClockInput(round.clock)}
                      </dd>
                    </div>
                  </dl>
                  {round.config.seconds === null ? (
                    <Button variant="default" onClick={() => sessions.stop(id)}>
                      {t("Common.Stop")}
                    </Button>
                  ) : (
                    <>
                      <Progress
                        value={(round.clock / round.config.seconds) * 100}
                        color={round.clock <= ENDING_SECONDS ? "danger" : undefined}
                        aria-hidden
                      />
                      <Button variant="default" onClick={() => sessions.abort(id)}>
                        {t("Coordinates.Abort")}
                      </Button>
                    </>
                  )}
                </>
              )}

              {result && (
                <div className={classes.result} role="status" data-coordinates-result>
                  <Text c="dimmed">
                    {result.timed ? t("Coordinates.TimeUp") : t("Coordinates.YourScore")}
                  </Text>
                  <span className={classes.score} data-coordinates-final-score>
                    {result.score}
                  </span>
                  {result.newRecord && (
                    <Badge color="success" size="lg" data-coordinates-record>
                      {t("Coordinates.NewRecord")}
                    </Badge>
                  )}
                  <Text size="sm">
                    {t("Coordinates.WrongAnswers", { answers: result.mistakes })}
                  </Text>
                </div>
              )}

              {!playing && (
                <Button
                  onClick={proceed}
                  disabled={finished && run.nextDisabled}
                  data-coordinates-start
                >
                  {finished
                    ? t("TrainingRun.Next")
                    : result
                      ? t("Coordinates.TrainAgain")
                      : t("Coordinates.Start")}
                </Button>
              )}

              {unsaved.length > 0 && saveError && (
                <Alert color="warning" role="alert" data-coordinates-unsaved>
                  <Stack gap="xs" align="flex-start">
                    <Text size="sm">{t("Coordinates.Unsaved", { rounds: unsaved.length })}</Text>
                    <Text size="sm">
                      {saveError === "ownerNotConnected"
                        ? t("Coordinates.OwnerNotConnected")
                        : trainingErrorMessage(saveError, t)}
                    </Text>
                    <Button size="xs" loading={saving} onClick={() => void sessions.retry(id)}>
                      {t("Common.Retry")}
                    </Button>
                  </Stack>
                </Alert>
              )}

              {/* During a round every choice waits for its end. */}
              {!run && (
                <div className={classes.settings} data-coordinates-settings>
                  <ChoiceRow label={t("Coordinates.Mode")}>
                    <SegmentedControl
                      fullWidth
                      disabled={playing}
                      value={config.mode}
                      onChange={(mode) => update({ mode: mode as CoordinatesSettings["mode"] })}
                      data={[
                        {
                          value: "findSquare",
                          label: (
                            <EmojiLabel
                              glyph={emojiOf("coordinatesFind")}
                              label={t("Coordinates.Find")}
                            />
                          ),
                        },
                        {
                          value: "nameSquare",
                          label: (
                            <EmojiLabel
                              glyph={emojiOf("coordinatesName")}
                              label={t("Coordinates.Name")}
                            />
                          ),
                        },
                      ]}
                    />
                  </ChoiceRow>
                  <ChoiceRow label={t("Coordinates.Time")}>
                    <SegmentedControl
                      fullWidth
                      disabled={playing}
                      value={config.seconds === null ? "unlimited" : "timed"}
                      onChange={(time) => update({ timed: time === "timed" })}
                      data={[
                        {
                          value: "timed",
                          label: (
                            <EmojiLabel glyph={emojiOf("timed")} label={t("Coordinates.Timed")} />
                          ),
                        },
                        {
                          value: "unlimited",
                          label: (
                            <EmojiLabel
                              glyph={emojiOf("unlimited")}
                              label={t("Coordinates.Unlimited")}
                            />
                          ),
                        },
                      ]}
                    />
                  </ChoiceRow>
                  <ChoiceRow label={t("Endgames.ColourLabel")}>
                    <SegmentedControl
                      fullWidth
                      disabled={playing}
                      value={config.side}
                      onChange={(side) => update({ side: side as CoordinatesSettings["side"] })}
                      data={[
                        {
                          value: "white",
                          label: <SideLabel color="white" label={t("Endgames.White")} />,
                        },
                        {
                          value: "black",
                          label: <SideLabel color="black" label={t("Endgames.Black")} />,
                        },
                      ]}
                    />
                  </ChoiceRow>
                  <Switch
                    label={t("Coordinates.ShowCoordinates")}
                    disabled={playing}
                    checked={config.showCoordinates}
                    onChange={(event) => update({ showCoordinates: event.currentTarget.checked })}
                  />
                  <Switch
                    label={t("Coordinates.ShowPieces")}
                    disabled={playing}
                    checked={config.showPieces}
                    onChange={(event) => update({ showPieces: event.currentTarget.checked })}
                  />
                </div>
              )}

              {counts && best !== null && (
                <Text size="sm" data-coordinates-best>
                  {t("Coordinates.Best", { score: best })}
                </Text>
              )}
              {counts && (
                <Text size="sm" c="dimmed">
                  {t("Coordinates.RecordHelp")}
                  {disconnected && (
                    <>
                      {" "}
                      <Link to="/accounts">{t("Coordinates.Connect")}</Link>
                    </>
                  )}
                </Text>
              )}
            </Stack>
          </Paper>
        </div>
      </Portal>
    </>
  );
}
