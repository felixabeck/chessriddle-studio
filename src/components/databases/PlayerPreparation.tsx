import {
  Alert,
  Button,
  Group,
  Select,
  SegmentedControl,
  Skeleton,
  Stack,
  Text,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useNavigate } from "@tanstack/react-router";
import { useAtomValue, useSetAtom, useStore } from "jotai";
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
import { cardTrainingGames } from "@/components/panels/practice/fileDeckSources";
import type { TrainingTarget } from "@/components/panels/practice/runPlanner";
import { isAbortError } from "@/state/subscribeUntil";
import { currentRepertoireDocument } from "@/state/repertoireDocument";
import TrainMinutesControl from "@/components/panels/practice/TrainMinutesControl";
import {
  activeTabAtom,
  closingTabsAtom,
  opponentPreparationAtom,
  practiceTrainMinutesAtom,
  tabPreparationViewFamily,
  tabsAtom,
  timedRunLaunchAtom,
  preparationDefencesAtom,
} from "@/state/atoms";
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
  preparationSelection,
  type PreparationLine,
  type PreparationSource,
  type PreparationView,
  parsePreparationMinGames,
  preparationStartDate,
  AUTO_FIRST_PERIOD,
  DEFAULT_PREPARATION_PERIOD,
  type PreparationPeriod,
  type PreparationGroup,
} from "@/utils/opponentPreparation";
import {
  buildPreparationRunCandidates,
  preparationTargets,
  readPreparationDecks,
  sessionSize,
  type PreparationScope,
} from "@/utils/preparationRun";
import { createTab, findChapterTab, findTreeTab, runTabCreation } from "@/utils/tabs";
import {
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
import PreparationLines, { DefenceSelect } from "./PreparationLines";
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
  const stored = useAtomValue(opponentPreparationAtom);
  const minutes = useAtomValue(practiceTrainMinutesAtom);
  const formatSan = useFormatSan();
  const cardDatabaseKey = databaseHandleKey(file);

  const shortName =
    player.name?.split(",")[0].trim() ||
    t("Databases.OpeningTree.Player", { defaultValue: "Player" });

  // Restore the player's last selection when returning to this tab with a stored preparation.
  const matchesPlayer =
    stored !== null && stored.cardDatabaseKey === cardDatabaseKey && stored.playerId === player.id;

  const [opponentColor, setOpponentColor] = useState<PreparationColor>(() =>
    matchesPlayer ? stored.opponentColor : "white",
  );
  const [period, setPeriod] = useState<PreparationPeriod>(() =>
    matchesPlayer ? stored.requestedPeriod : DEFAULT_PREPARATION_PERIOD,
  );
  const [opening, setOpening] = useState(false);
  const openAbortRef = useRef<AbortController | null>(null);
  const [startingRun, setStartingRun] = useState(false);
  const [trainError, setTrainError] = useState<"practice-unreadable" | null>(null);
  const trainAbortRef = useRef<AbortController | null>(null);

  const online = useOnlineGames(player, file);
  const { preparing, prepare: prepareOnBoard } = usePrepareOpponentOnBoard();
  const { state, restart, settings, change } = useOpponentPreparation({
    player,
    file,
    opponentName: shortName,
    online,
    opponentColor,
    period,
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
    state.kind === "ready" && onlineAvailable ? state.preparation.source : "otb";

  const { minGames, scope, choices, ticks } = settings;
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
    state.kind === "ready" ? state.preparation.id : null,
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
      const files = new Map(
        targets.flatMap(({ sources }) =>
          sources.map(({ workspaceKey, file }) => [workspaceKey, file] as const),
        ),
      );
      const decks = await readPreparationDecks(atoms, [...files.keys()], controller.signal);
      if (controller.signal.aborted) return;
      // Each file's training games (A10), from a document read in full; without one the file's
      // chapters are left out and counted.
      const trainingGames = new Map<string, Map<string, TrainingTarget>>();
      for (const [workspaceKey, file] of files) {
        const document = await currentRepertoireDocument(file.handle);
        if (controller.signal.aborted) return;
        if (document.status === "ready" && document.complete) {
          trainingGames.set(workspaceKey, cardTrainingGames(document));
        }
      }

      const { candidates, chapters, skippedChapters } = buildPreparationRunCandidates(
        targets,
        decks,
        trainingGames,
      );
      if (candidates.length === 0) {
        setTrainError("practice-unreadable");
        return;
      }

      await runTabCreation({
        create: () =>
          createTab({
            tab: { name: t("Tab.NewTab"), type: "new" },
            setTabs,
            signal: controller.signal,
          }),
        onSuccess: async (newTabId) => {
          if (controller.signal.aborted) return;
          if (skippedChapters > 0) {
            notifications.show({
              color: "warning",
              message: t("Databases.Preparation.ChaptersSkipped", {
                count: skippedChapters,
                defaultValue:
                  "{{count}} chapters were left out because their practice data could not be read.",
              }),
            });
          }
          const launchId = crypto.randomUUID();
          const startedAt = Date.now();
          atoms.set(timedRunLaunchAtom, {
            id: launchId,
            deadline: startedAt + minutes * 60 * 1000,
            startedAt,
            newTabId,
            candidates,
            chapters,
          });
          try {
            await navigate({ to: "/" });
          } catch (error) {
            if (atoms.get(timedRunLaunchAtom)?.id === launchId) {
              atoms.set(timedRunLaunchAtom, null);
            }
            throw error;
          }
        },
        onError: (error) => {
          if (!controller.signal.aborted) {
            notifyUnlessCancelled(t("Common.Error"), error);
          }
        },
      });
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
  }, [atoms, minutes, navigate, setTabs, state.kind, t, targets]);

  const otbLabel = t("Databases.OpeningTree.OverTheBoard", {
    defaultValue: "Over the board",
  });
  const onlineLabel = t("Databases.OpeningTree.Online", { defaultValue: "Online" });
  const bothLabel = t("Databases.Preparation.Both", { defaultValue: "Both" });
  const periodOptions = PERIOD_OPTIONS.map((option) => ({
    value: preparationPeriodToValue(option),
    label: preparationPeriodLabel(option, t),
  }));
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
        halfMoves: positions.get(boardState)?.halfMoves ?? 0,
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
            setPeriod(valueToPreparationPeriod(value));
          }}
          data={periodOptions}
          {...fitSelectProps(periodOptions)}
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
              defaultValue: "{{name}} as {{color}} ({{period}}) · {{count}} games",
              name: shortName,
              color: opponentColorName,
              period: opponentPeriodLabel(searchedPeriod, t),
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
                    renderMoves={(gap) => (
                      <>
                        {gap.moves.length > 0 ? (
                          <span className={classes.moves}>
                            {formatNumberedLine(
                              gap.moves,
                              gap.startHalfMoves,
                              formatSan,
                              MOVE_NUMBER_NO_BREAK,
                            )}{" "}
                          </span>
                        ) : null}
                        <span className={classes.gapMove}>
                          {formatNumberedMove(
                            {
                              moveNumber: formatMoveNumber(
                                gap.startHalfMoves + gap.moves.length + 1,
                              ),
                              san: gap.move,
                            },
                            formatSan,
                            MOVE_NUMBER_NO_BREAK,
                          )}
                        </span>
                      </>
                    )}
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
