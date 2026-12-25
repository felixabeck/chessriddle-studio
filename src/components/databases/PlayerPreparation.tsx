import {
  Alert,
  Button,
  CheckIcon,
  Combobox,
  Group,
  Select,
  SegmentedControl,
  Skeleton,
  Stack,
  Text,
} from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";
import { useSetAtom, useStore } from "jotai";
import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DatabaseHandle, Player } from "@/bindings";
import { fitSelectProps } from "@/components/common/fitSelectProps";
import { IconAction } from "@/components/common/IconAction";
import { inlineFailureMessage, notifyUnlessCancelled } from "@/components/files/notifyError";
import {
  RepertoireColorNotice,
  uncoloredRepertoires,
} from "@/components/files/RepertoireColorNotice";
import DatabaseLoader from "@/components/panels/database/DatabaseLoader";
import { isAbortError } from "@/state/subscribeUntil";
import TrainMinutesControl from "@/components/panels/practice/TrainMinutesControl";
import {
  activeTabAtom,
  closingTabsAtom,
  opponentPreparationAtom,
  tabPreparationViewFamily,
  tabsAtom,
  preparationColorRequestAtom,
} from "@/state/atoms";
import { preparationDefencesAtom } from "@/state/preparationPreferences";
import { OPPONENT_PERIODS } from "@/state/opponentLinks";
import { useFormatSan } from "@/hooks/useFormatSan";
import { databaseHandleKey } from "@/utils/db";
import {
  formatMoveNumber,
  formatNumberedMove,
  formatNumberedLine,
  MOVE_NUMBER_NO_BREAK,
} from "@/utils/format";
import { openFile } from "@/utils/openFile";
import { INITIAL_BOARD_STATE, tickKey } from "@/utils/preparationGraph";
import {
  PREPARATION_MIN_GAMES_OPTIONS,
  opponentShortName,
  preparationSelection,
  type PreparationLine,
  type PreparationSource,
  type PreparationView,
  parsePreparationMinGames,
  preparationStartDate,
  AUTO_FIRST_PERIOD,
  AUTO_PERIOD_MIN_GAMES,
  AUTO_PERIODS,
  type PreparationPeriod,
  type PreparationGroup,
} from "@/utils/opponentPreparation";
import { preparationTargets, sessionSize, type PreparationScope } from "@/utils/preparationRun";
import { startPreparationRun } from "@/utils/startPreparationRun";
import { createTab, findChapterTab, findTreeTab, runTabCreation } from "@/utils/tabs";
import {
  automaticPeriodLabel,
  opponentPeriodLabel,
  preparationPeriodLabel,
  preparationPeriodToValue,
  valueToPreparationPeriod,
} from "./opponentPeriod";
import { usePrepareOpponentOnBoard } from "./prepareOpponentOnBoard";
import { useOnlineGames } from "./useOnlineGames";
import { useOpponentPreparation } from "./useOpponentPreparation";
import classes from "./PlayerPreparation.module.css";
import { PrepareOnBoardButton } from "./PrepareOnBoardButton";
import {
  type PreparationColor,
  preparationViewForSource,
  userColorForOpponent,
} from "@/utils/preparationNotation";
import {
  MAX_PREPARATION_DEFENCES,
  MAX_REMEMBERED_DEFENCES,
  withDefence,
} from "@/state/defenceChoices";
import { usePreparationReference } from "./usePreparationReference";
import { usePreparationSettings } from "./usePreparationSettings";
import { notifySkippedChapters } from "./notifySkippedChapters";
import PreparationLines, { DefenceSelect } from "./PreparationLines";
import { MoveTokens } from "@/components/common/MoveTokens";
import { PreparationTable } from "./PreparationTable";

/** Period options in display order: Automatic, All games, 5 years, 3 years, 1 year. */
const PERIOD_OPTIONS: readonly PreparationPeriod[] = ["auto", ...[...OPPONENT_PERIODS].reverse()];

type PreparationRow = Pick<
  PreparationLine,
  | "workspaceKey"
  | "file"
  | "chapter"
  | "chapterTitle"
  | "path"
  | "boardState"
  | "games"
  | "lastPlayed"
>;

export default function PlayerPreparation({
  player,
  file,
}: {
  player: Player;
  file: DatabaseHandle;
}) {
  const { t } = useTranslation();
  const atoms = useStore();
  const navigate = useNavigate();
  const setTabs = useSetAtom(tabsAtom);
  const formatSan = useFormatSan();
  const cardDatabaseKey = databaseHandleKey(file);

  const shortName =
    opponentShortName(player.name) || t("Databases.OpeningTree.Player", { defaultValue: "Player" });

  // A card opened for one colour starts on it, else the player's last selection comes back.
  const [opponentColor, setOpponentColor] = useState<PreparationColor>(() => {
    const isThisPlayer = (other: { cardDatabaseKey: string; playerId: number } | null) =>
      other?.cardDatabaseKey === cardDatabaseKey && other.playerId === player.id;
    const requested = atoms.get(preparationColorRequestAtom);
    if (requested && isThisPlayer(requested)) return requested.opponentColor;
    const shown = atoms.get(opponentPreparationAtom);
    return shown && isThisPlayer(shown) ? shown.opponentColor : "white";
  });
  useEffect(() => atoms.set(preparationColorRequestAtom, null), [atoms]);
  const { settings, change, owner } = usePreparationSettings(player, file, opponentColor);
  const { period, minGames, scope, minutes, choices, ticks } = settings;
  const [opening, setOpening] = useState(false);
  const openAbortRef = useRef<AbortController | null>(null);
  const [startingRun, setStartingRun] = useState(false);
  const [trainError, setTrainError] = useState<"practice-unreadable" | "paused" | null>(null);
  const trainAbortRef = useRef<AbortController | null>(null);

  const online = useOnlineGames(player, file);
  const { preparing, prepare: prepareOnBoard } = usePrepareOpponentOnBoard();
  const { state, restart } = useOpponentPreparation({
    player,
    file,
    opponentName: shortName,
    online,
    opponentColor,
    settings,
  });

  const onlineUnavailable =
    online !== undefined &&
    (online.lookup.kind === "unavailable" ||
      (state.kind === "ready" && state.preparation.onlineFailed));
  const onlineAvailable =
    online !== undefined &&
    online.lookup.kind === "found" &&
    state.kind === "ready" &&
    !state.preparation.onlineFailed &&
    state.preparation.views.online !== null &&
    state.preparation.views.both !== null;

  const effectiveSource: PreparationSource =
    state.kind === "ready" && onlineAvailable ? settings.source : "otb";

  const setRemembered = useSetAtom(preparationDefencesAtom);
  const choose = (boardState: string, san: string | null) => {
    setRemembered((previous) => withDefence(previous, boardState, san, MAX_REMEMBERED_DEFENCES));
    change({ choices: withDefence(choices, boardState, san, MAX_PREPARATION_DEFENCES) });
  };
  const toggleGroup = (group: PreparationGroup, ticked: boolean) => {
    // The group decides for its lines again.
    const own = new Set(group.lines.map((line) => tickKey(line.boardState)));
    const lines = Object.entries(ticks.lines).filter(([key]) => !own.has(key));
    change({
      ticks: {
        groups: { ...ticks.groups, [tickKey(group.key)]: ticked },
        lines: Object.fromEntries(lines),
      },
    });
  };
  const toggleLine = (line: PreparationLine, ticked: boolean) =>
    change({
      ticks: { ...ticks, lines: { ...ticks.lines, [tickKey(line.boardState)]: ticked } },
    });
  const retryReference = usePreparationReference(
    state.kind === "ready" ? state.preparation.files : null,
  );

  const openRow = useCallback(
    async (row: PreparationRow) => {
      if (openAbortRef.current !== null || state.kind !== "ready") return;
      const controller = new AbortController();
      openAbortRef.current = controller;
      setOpening(true);
      const preparationId = state.preparation.id;
      const isStillValid = () =>
        !controller.signal.aborted && atoms.get(opponentPreparationAtom)?.id === preparationId;
      try {
        // A position of the merged tree under the repertoire's colour is shown in the file's tree
        // tab (C6); any other, in the game that holds it.
        // A failed load of the tree code shows the game, as an unreadable document does.
        const treeLanding = await import("@/utils/openTreeTab")
          .then(({ treeLandingOf }) =>
            treeLandingOf(row.file, row.boardState, userColorForOpponent(opponentColor)),
          )
          .catch(() => null);
        if (!isStillValid()) return;
        const landing = treeLanding ?? { path: [...row.path], boardState: row.boardState };
        const tabs = atoms.get(tabsAtom);
        const existing = treeLanding
          ? findTreeTab(tabs, row.workspaceKey, atoms.get(closingTabsAtom))
          : findChapterTab(tabs, row.workspaceKey, row.chapter);
        if (existing) {
          if (!isStillValid()) return;
          if (!atoms.set(activeTabAtom, existing.value)) return;
          atoms.set(tabPreparationViewFamily(existing.value), {
            preparationId,
            landing,
            showAllLines: false,
          });
          try {
            await navigate({ to: "/" });
          } catch (error) {
            if (!controller.signal.aborted) {
              notifyUnlessCancelled(t("Common.Error"), error);
            }
          }
          return;
        }
        await runTabCreation({
          create: () =>
            openFile(row.file, setTabs, {
              ...(treeLanding ? {} : { gameNumber: row.chapter }),
              store: atoms,
              signal: controller.signal,
            }),
          onSuccess: (tabId) => {
            if (!isStillValid()) return;
            atoms.set(tabPreparationViewFamily(tabId), {
              preparationId,
              landing,
              showAllLines: false,
            });
            return navigate({ to: "/" });
          },
          onError: (error) => {
            if (isStillValid()) {
              notifyUnlessCancelled(t("Common.Error"), error, "files");
            }
          },
        });
      } finally {
        if (openAbortRef.current === controller) {
          openAbortRef.current = null;
          setOpening(false);
        }
      }
    },
    [atoms, navigate, opponentColor, setTabs, state, t],
  );

  const colorLabel = t("Databases.OpeningTree.PlayerPlays", {
    defaultValue: "{{name}} plays:",
    name: shortName,
  });
  const opponentColorName = opponentColor === "white" ? t("Fen.White") : t("Fen.Black");
  const userColorName =
    userColorForOpponent(opponentColor) === "white" ? t("Fen.White") : t("Fen.Black");

  const readyViews = state.kind === "ready" ? state.preparation.views : null;
  const preparationId = state.kind === "ready" ? state.preparation.id : null;
  const preparationFiles = state.kind === "ready" ? state.preparation.files : undefined;
  const emptyFiles = state.kind === "empty-repertoire" ? state.files : undefined;
  const indexedFiles = preparationFiles ?? emptyFiles;
  const uncolored = useMemo(
    () => (indexedFiles ? uncoloredRepertoires(indexedFiles) : []),
    [indexedFiles],
  );
  const activeView: PreparationView | null = readyViews
    ? preparationViewForSource(readyViews, effectiveSource)
    : null;

  useEffect(() => {
    return () => {
      openAbortRef.current?.abort();
      openAbortRef.current = null;
      setOpening(false);
    };
  }, [preparationId]);

  useEffect(() => {
    setTrainError(null);
    return () => {
      trainAbortRef.current?.abort();
      trainAbortRef.current = null;
      setStartingRun(false);
    };
    // General frequencies arriving do not count: a training keeps the order it started with.
  }, [preparationId, effectiveSource, minGames, scope, choices, ticks]);

  const selection = useMemo(
    () => (activeView ? preparationSelection(activeView, ticks) : null),
    [activeView, ticks],
  );
  const targets = useMemo(
    () => (activeView && selection ? preparationTargets(activeView, selection, scope) : []),
    [activeView, scope, selection],
  );
  const session = sessionSize(targets, minutes);

  const startTrainingRun = useCallback(async () => {
    if (trainAbortRef.current !== null || state.kind !== "ready" || targets.length === 0) {
      return;
    }
    const controller = new AbortController();
    trainAbortRef.current = controller;
    setStartingRun(true);
    setTrainError(null);
    try {
      const result = await startPreparationRun({
        store: atoms,
        owner,
        opponent: shortName,
        settings,
        targets,
        signal: controller.signal,
        openTab: () =>
          createTab({
            tab: { name: t("Tab.NewTab"), type: "new" },
            setTabs,
            signal: controller.signal,
          }),
        show: () => navigate({ to: "/" }),
      });
      if (result.kind === "practice-unreadable" || result.kind === "paused") {
        setTrainError(result.kind);
      } else if (result.kind === "started") {
        notifySkippedChapters(result.skippedChapters, t);
      }
    } catch (error) {
      if (!controller.signal.aborted && !isAbortError(error)) {
        notifyUnlessCancelled(t("Common.Error"), error);
      }
    } finally {
      if (trainAbortRef.current === controller) {
        trainAbortRef.current = null;
        setStartingRun(false);
      }
    }
  }, [atoms, navigate, owner, setTabs, settings, shortName, state.kind, t, targets]);

  const otbLabel = t("Databases.OpeningTree.OverTheBoard", {
    defaultValue: "Over the board",
  });
  const onlineLabel = t("Databases.OpeningTree.Online", { defaultValue: "Online" });
  const bothLabel = t("Databases.Preparation.Both", { defaultValue: "Both" });
  const periodOptions = PERIOD_OPTIONS.map((option) => ({
    value: preparationPeriodToValue(option),
    label:
      option === "auto" && period === "auto" && state.kind === "ready"
        ? automaticPeriodLabel(state.preparation.period, t)
        : preparationPeriodLabel(option, t),
  }));
  // Wide enough for every window "Automatic" may take, so the controls stay in place once it has.
  const periodFit = fitSelectProps([
    ...periodOptions,
    ...AUTO_PERIODS.map((taken) => automaticPeriodLabel(taken, t)),
  ]);
  const searchedPeriod =
    state.kind === "ready"
      ? state.preparation.period
      : period === "auto"
        ? AUTO_FIRST_PERIOD
        : period;
  const minGamesOptions = PREPARATION_MIN_GAMES_OPTIONS.map((option) => String(option));
  const scopeOptions: { value: PreparationScope; label: string }[] = [
    { value: "fill", label: t("Databases.Preparation.ScopeFill", { name: shortName }) },
    { value: "strict", label: t("Databases.Preparation.ScopeStrict", { name: shortName }) },
    { value: "all", label: t("Databases.Preparation.ScopeAll") },
  ];
  // The user's choices before the opponent moved; one after his first move stands with its group.
  const startChoices = useMemo(() => {
    if (!activeView) return [];
    const { options, groupMoves, positions } = activeView.graph;
    const afterHisMove = new Set([...groupMoves.values()].map(({ child }) => child));
    return [...options]
      .filter(([boardState]) => !afterHisMove.has(boardState))
      .map(([boardState, moves]) => ({
        boardState,
        moves,
        halfMoves: positions.get(boardState)!.halfMoves,
      }));
  }, [activeView]);

  return (
    <Stack className={classes.root} gap="sm" data-player-preparation>
      <div className={classes.toolbar} data-preparation-toolbar>
        <Text size="sm" className="wrap-anywhere">
          {colorLabel}
        </Text>
        <SegmentedControl
          aria-label={colorLabel}
          value={opponentColor}
          onChange={(value) => setOpponentColor(value as PreparationColor)}
          data={[
            { value: "white", label: t("Fen.White") },
            { value: "black", label: t("Fen.Black") },
          ]}
        />
        <Select
          className={classes.toolbarSelect}
          size="xs"
          allowDeselect={false}
          label={t("Databases.OpeningTree.Since", { defaultValue: "Since" })}
          value={preparationPeriodToValue(period)}
          onChange={(value) => {
            if (value == null) return;
            change({ period: valueToPreparationPeriod(value) });
          }}
          data={periodOptions}
          {...periodFit}
          renderOption={({ option, checked }) => (
            <>
              {checked && <CheckIcon className={Combobox.classes.optionsDropdownCheckIcon} />}
              <div>
                {option.label}
                {option.value === "auto" && (
                  <Text size="xs" c="dimmed" className={classes.periodHint}>
                    {t("Databases.Preparation.PeriodAutoHint", {
                      years: AUTO_FIRST_PERIOD,
                      games: AUTO_PERIOD_MIN_GAMES,
                    })}
                  </Text>
                )}
              </div>
            </>
          )}
          data-preparation-period
        />
        <Select
          className={classes.toolbarSelect}
          size="xs"
          allowDeselect={false}
          label={t("Databases.Preparation.MinGames", { defaultValue: "Minimum games" })}
          value={String(minGames)}
          onChange={(value) => {
            if (value == null) return;
            change({ minGames: parsePreparationMinGames(value) });
          }}
          data={minGamesOptions}
          {...fitSelectProps(minGamesOptions)}
          data-preparation-min-games
        />
        <div className={classes.actions}>
          <IconAction
            label={t("Databases.Preparation.Refresh", { defaultValue: "Refresh" })}
            onClick={restart}
            data-preparation-refresh
          >
            <RefreshCw size={16} />
          </IconAction>
          <PrepareOnBoardButton
            loading={preparing}
            onClick={() =>
              void prepareOnBoard({
                pin: {
                  file,
                  player: player.id,
                  color: opponentColor,
                  startDate: preparationStartDate(searchedPeriod),
                },
                online,
                includeReference: true,
                tabName: player.name ?? "",
              })
            }
          />
        </div>
      </div>

      {online && (
        <SegmentedControl
          fullWidth
          data-preparation-source
          value={effectiveSource}
          onChange={(next) => change({ source: next as PreparationSource })}
          data={[
            {
              value: "otb",
              label: readyViews ? `${otbLabel} · ${readyViews.otb.total}` : otbLabel,
            },
            {
              value: "online",
              label:
                readyViews?.online !== undefined && readyViews.online !== null
                  ? `${onlineLabel} · ${readyViews.online.total}`
                  : onlineLabel,
              disabled: !onlineAvailable,
            },
            {
              value: "both",
              label:
                readyViews?.both !== undefined && readyViews.both !== null
                  ? `${bothLabel} · ${readyViews.both.total}`
                  : bothLabel,
              disabled: !onlineAvailable,
            },
          ]}
        />
      )}

      {onlineUnavailable && (
        <Alert color="warning" data-preparation-online-unavailable>
          <Text size="sm">
            {t("Databases.OpeningTree.OnlineUnavailable", {
              defaultValue: "The online games could not be read.",
            })}
          </Text>
        </Alert>
      )}

      {state.kind === "loading" && (
        <div className={classes.inset} data-preparation-loading={state.stage}>
          <DatabaseLoader
            progressId={state.progressId}
            label={
              state.stage === "repertoire"
                ? t("Databases.Preparation.ReadingRepertoire", {
                    defaultValue: "Reading your repertoire…",
                  })
                : t("Databases.OpeningTree.Searching", {
                    defaultValue: "Searching {{name}}'s games…",
                    name: shortName,
                  })
            }
          />
          <Stack gap="xs" mt="sm" aria-hidden="true">
            {Array.from({ length: 4 }, (_, index) => (
              <Skeleton key={index} height="1.5rem" />
            ))}
          </Stack>
        </div>
      )}

      {state.kind === "repertoire-failed" && (
        <Alert color="danger" role="alert" data-preparation-repertoire-error>
          <Stack gap="xs" align="flex-start">
            <Text size="sm">
              {t("Databases.Preparation.RepertoireReadFailed", {
                defaultValue: "Your repertoire could not be read.",
              })}
            </Text>
            <Button size="xs" variant="default" onClick={restart}>
              {t("Common.Retry")}
            </Button>
          </Stack>
        </Alert>
      )}

      {state.kind === "empty-repertoire" && (
        <div className={classes.inset} data-preparation-empty-repertoire={state.reason}>
          <Text size="sm" c="dimmed">
            {state.reason === "no-workspace"
              ? t("Databases.Preparation.NoWorkspace", {
                  defaultValue:
                    "Select a library folder with repertoire files to prepare against this opponent.",
                })
              : state.reason === "no-files"
                ? t("Databases.Preparation.NoRepertoireFiles", {
                    defaultValue: "You have no repertoire files yet.",
                  })
                : state.reason === "paused"
                  ? t("Databases.Preparation.ChaptersPaused", {
                      defaultValue:
                        "Your {{color}} repertoire chapters are paused for training. Resume them in the Library to prepare with them.",
                      color: userColorName,
                    })
                  : t("Databases.Preparation.NoColorChapters", {
                      defaultValue: "You have no {{color}} repertoire chapters yet.",
                      color: userColorName,
                    })}
          </Text>
          {state.reason === "no-color-chapters" && uncolored.length > 0 && (
            <Stack mt="xs">
              <RepertoireColorNotice repertoires={uncolored} onColored={restart} />
            </Stack>
          )}
        </div>
      )}

      {state.kind === "search-failed" && (
        <Alert color="danger" role="alert" data-preparation-search-error>
          <Stack gap="xs" align="flex-start">
            <Text size="sm" className="wrap-anywhere">
              {inlineFailureMessage(state.error, "database", t("Databases.LoadError.Title")) ??
                t("Databases.LoadError.Title")}
            </Text>
            <Button size="xs" variant="default" onClick={restart}>
              {t("Common.Retry")}
            </Button>
          </Stack>
        </Alert>
      )}

      {state.kind === "ready" && activeView && (
        <>
          {state.preparation.partial && (
            <Alert color="warning" data-preparation-partial>
              <Text size="sm">
                {t("Databases.Preparation.PartialRepertoire", {
                  defaultValue: "Your repertoire was read only in part. Some lines may be missing.",
                })}
              </Text>
            </Alert>
          )}

          <RepertoireColorNotice repertoires={uncolored} onColored={restart} />

          <Text size="sm" c="dimmed" className="wrap-anywhere" data-preparation-summary>
            {t("Databases.Preparation.Summary", {
              defaultValue: "{{name}} as {{color}} · {{count}} games",
              name: shortName,
              color: opponentColorName,
              count: activeView.total,
            })}
            {period === "auto" && searchedPeriod !== AUTO_FIRST_PERIOD && (
              <> · {t("Databases.Preparation.Widened")}</>
            )}
          </Text>
          {state.preparation.reference.status !== "ready" && (
            <ReferenceNotice status={state.preparation.reference.status} onRetry={retryReference} />
          )}

          <div className={classes.inset} data-preparation-train>
            <Stack gap="xs">
              <Select
                className={classes.toolbarSelect}
                size="xs"
                allowDeselect={false}
                label={t("Databases.Preparation.Scope")}
                value={scope}
                onChange={(value) => {
                  if (value !== null) change({ scope: value as PreparationScope });
                }}
                data={scopeOptions}
                {...fitSelectProps(scopeOptions)}
                data-preparation-scope
              />
              <div className={classes.trainFooter}>
                <TrainMinutesControl
                  value={minutes}
                  onChange={(next) => change({ minutes: next })}
                  disabled={startingRun}
                  ariaLabel={t("Databases.Preparation.TrainDuration", {
                    defaultValue: "Training duration",
                  })}
                />
                <Button
                  size="xs"
                  loading={startingRun}
                  disabled={targets.length === 0 || startingRun}
                  onClick={() => void startTrainingRun()}
                  data-preparation-train-start
                >
                  {t("Databases.Preparation.TrainPositions", {
                    count: session.positions,
                    minutes: session.minutes,
                  })}
                </Button>
              </div>
              {session.replies > 0 && (
                <Text size="xs" c="dimmed" data-preparation-session>
                  {t("Databases.Preparation.SessionParts", {
                    own: session.positions - session.replies,
                    replies: session.replies,
                    name: shortName,
                  })}
                </Text>
              )}
              {targets.length === 0 && (
                <Text size="sm" c="dimmed" data-preparation-train-disabled-reason>
                  {t("Databases.Preparation.NoTrainableLines", {
                    defaultValue: "No repertoire lines to train in this selection.",
                  })}
                </Text>
              )}
              {trainError === "practice-unreadable" && (
                <Alert color="danger" role="alert" data-preparation-train-error>
                  <Text size="sm">
                    {t("Databases.Preparation.PracticeDataUnreadable", {
                      defaultValue: "Practice data could not be read.",
                    })}
                  </Text>
                </Alert>
              )}
              {trainError === "paused" && (
                <Text size="sm" c="dimmed" data-preparation-train-error="paused">
                  {t("Databases.Preparation.TrainPaused", {
                    defaultValue:
                      "The chapters with these lines are paused for training. Resume them in the Library to train them.",
                  })}
                </Text>
              )}
            </Stack>
          </div>

          {activeView.total === 0 &&
          activeView.lines.length === 0 &&
          activeView.gaps.length === 0 ? (
            <div className={classes.inset} data-preparation-no-games>
              <Text size="sm" c="dimmed">
                {t("Databases.Preparation.NoGames", {
                  defaultValue: "No games found for {{name}} as {{color}} ({{period}}).",
                  name: shortName,
                  color: opponentColorName,
                  period: opponentPeriodLabel(searchedPeriod, t),
                })}
              </Text>
            </div>
          ) : (
            <>
              {startChoices.map(({ boardState, moves, halfMoves }) => (
                <DefenceSelect
                  key={boardState}
                  options={moves}
                  startHalfMoves={halfMoves}
                  value={choices[boardState]}
                  onChange={(san) => choose(boardState, san)}
                />
              ))}
              <PreparationLines
                title={t("Databases.Preparation.LinesTitle", { name: shortName })}
                groups={activeView.groups}
                total={activeView.total}
                selection={selection!}
                optionsAt={(boardState) => activeView.graph.options.get(boardState)}
                choices={choices}
                disabled={opening}
                emptyText={
                  minGames > 1
                    ? t("Databases.Preparation.LinesBelowMinimum")
                    : t("Databases.Preparation.LinesEmpty")
                }
                onToggleGroup={toggleGroup}
                onToggleLine={toggleLine}
                onChoose={choose}
                onOpen={(line) => void openRow(line)}
              />
              <div className={classes.inset} data-preparation-gaps>
                <Text size="sm" fw={600} mb="xs">
                  {t("Databases.Preparation.GapsTitle")}
                </Text>
                {activeView.gaps.length === 0 ? (
                  <Text size="sm" c="dimmed">
                    {minGames > 1
                      ? t("Databases.Preparation.GapsBelowMinimum")
                      : t("Databases.Preparation.GapsEmpty")}
                  </Text>
                ) : (
                  <PreparationTable
                    // Another selection shows the list from its first rows again.
                    key={`${preparationId}:${effectiveSource}:${minGames}`}
                    rows={activeView.gaps}
                    total={activeView.total}
                    disabled={opening}
                    onOpen={(gap) => void openRow(gap)}
                    moveColumnHeader={t("Databases.Preparation.ColumnMove")}
                    renderMoves={(gap) => {
                      const move = formatNumberedMove(
                        {
                          moveNumber: formatMoveNumber(gap.startHalfMoves + gap.moves.length + 1),
                          san: gap.move,
                        },
                        formatSan,
                        MOVE_NUMBER_NO_BREAK,
                      );
                      return (
                        <>
                          {gap.moves.length > 0 ? (
                            <span className={classes.moves}>
                              <MoveTokens
                                text={formatNumberedLine(
                                  gap.moves,
                                  gap.startHalfMoves,
                                  formatSan,
                                  MOVE_NUMBER_NO_BREAK,
                                )}
                              />{" "}
                            </span>
                          ) : null}
                          <span className={classes.gapMove}>{move}</span>
                          {gap.kind === "noReply" && (
                            <div className={classes.gapNote}>
                              {t("Board.Repertoire.Gaps.NoAnswer", { move })}
                            </div>
                          )}
                        </>
                      );
                    }}
                    chapterLabelOf={(gap) =>
                      gap.boardState === INITIAL_BOARD_STATE
                        ? t("Databases.OpeningTree.Start")
                        : null
                    }
                    rowKey={(gap) => `${gap.boardState}:${gap.move}`}
                    rowAttr="data-preparation-gap-row"
                    showAllAttr="data-preparation-show-all-gaps"
                  />
                )}
              </div>
            </>
          )}
        </>
      )}
    </Stack>
  );
}

/** How a missing general frequency is told: none set, still counting, or failed with a retry. */
function ReferenceNotice({
  status,
  onRetry,
}: {
  status: "none" | "pending" | "failed";
  /** Absent while the reference database itself cannot be read: its check repeats by itself. */
  onRetry: (() => void) | undefined;
}) {
  const { t } = useTranslation();
  return (
    <Group gap="xs" data-preparation-reference={status}>
      <Text size="xs" c="dimmed">
        {status === "none"
          ? t("Databases.Preparation.ReferenceNone")
          : status === "pending"
            ? t("Databases.Preparation.ReferencePending")
            : t("Databases.Preparation.ReferenceFailed")}
      </Text>
      {status === "failed" && onRetry && (
        <Button size="compact-xs" variant="subtle" onClick={onRetry}>
          {t("Common.Retry")}
        </Button>
      )}
    </Group>
  );
}
