import {
  Alert,
  Badge,
  Button,
  Group,
  Loader,
  Paper,
  Portal,
  SegmentedControl,
  Select,
  Stack,
  Text,
  Title,
} from "@mantine/core";
import type { DrawShape } from "@lichess-org/chessground/draw";
import type { Key } from "@lichess-org/chessground/types";
import { makeSquare, makeUci, parseUci } from "chessops";
import { EMPTY_BOARD_FEN } from "chessops/fen";
import { getDefaultStore, useAtom, useSetAtom } from "jotai";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import ChoiceRow from "@/components/common/ChoiceRow";
import { EmojiLabel } from "@/components/common/Emoji";
import { emojiOf } from "@/components/common/iconCatalog";
import GameNotation from "@/components/common/GameNotation";
import NotationColumn from "@/components/common/NotationColumn";
import SideLabel from "@/components/common/SideLabel";
import ReplyPaceControl from "@/components/puzzles/ReplyPaceControl";
import { TreeStateProvider } from "@/components/common/TreeStateContext";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import PuzzleBoardSurface from "@/components/puzzles/PuzzleBoardSurface";
import { tabsAtom } from "@/state/atoms";
import {
  effectiveSelection,
  endgameSelectionAtom,
  endgameSessions as sessions,
  initialSession,
  levelCounts,
  asksToSwitch,
  traineeToMove,
  type StoredEndgameSelection,
} from "@/state/endgameTraining";
import { lastMoveSquares, positionFromFen } from "@/utils/chessops";
import { createTab, runTabCreation } from "@/utils/tabs";
import { uciLineTree } from "@/utils/uciLine";
import type { EndgameCatalog, EndgameSelection, EndgameTechnique } from "@/bindings";
import classes from "./EndgameTraining.module.css";
import EndgameFamilyPicker from "./EndgameFamilyPicker";
import TableSetCard from "./TableSetCard";
import {
  failureMessage,
  levelNames,
  securedMessage,
  techniqueLabel,
  thrownMessage,
} from "./endgameLabels";

const NO_SESSION = initialSession();

/** A pure read: a render of a tab that is closing never recreates its session. */
function useEndgameSession(id: string) {
  const subscribe = useCallback((listener: () => void) => sessions.subscribe(id, listener), [id]);
  const snapshot = useCallback(() => sessions.get(id) ?? NO_SESSION, [id]);
  return useSyncExternalStore(subscribe, snapshot);
}

export default function EndgameTraining({ id }: { id: string }) {
  const { t } = useTranslation();
  const session = useEndgameSession(id);
  const [stored, setStored] = useAtom(endgameSelectionAtom);
  const setTabs = useSetAtom(tabsAtom);
  const { catalog, phase, exercise, moves, thrown, secured, failure, results, treeStore } = session;
  const selection = catalog ? effectiveSelection(stored, catalog) : null;

  useEffect(() => {
    const state = sessions.get(id) ?? NO_SESSION;
    if (!state.catalog && !state.catalogPending && !state.catalogFailure)
      void sessions.loadCatalog(id);
  }, [id]);

  // A tab that has never asked for a position sets one up as soon as its tables allow it.
  const ready = catalog && selection ? familyReady(catalog, selection) : false;
  useEffect(() => {
    if (selection) void sessions.open(id, selection, ready);
  }, [id, ready, selection]);

  const tree = useSyncExternalStore(
    useCallback((listener) => treeStore?.subscribe(listener) ?? (() => {}), [treeStore]),
    () => treeStore?.getState(),
  );
  const node = tree?.currentNode();
  const position = node ? positionFromFen(node.fen)[0] : null;
  const atEnd = tree ? tree.position.length === moves.length : false;
  const canPlay = phase === "playing" && traineeToMove(moves) && atEnd;
  const lastMove = node && lastMoveSquares(node);
  const arrowShapes =
    session.arrow && exercise && atEnd ? shownMoveShapes(session.arrow, exercise.trainee) : [];

  const family = catalog?.families.find((entry) => entry.family === selection?.family);
  const roleTechniques = family?.techniques.filter((entry) => entry.role === selection?.role) ?? [];
  const chosenTechniques = selection?.technique
    ? roleTechniques.filter((entry) => entry.technique === selection.technique)
    : roleTechniques;
  const levels = levelCounts(chosenTechniques);
  const names = levelNames(levels.length, t);
  const unavailable = family?.tables === "unavailable";
  /** The family's table set is a download that is not installed: its card replaces the button. */
  const missing = family?.tables === "missing" ? family : null;
  const missingSet = missing?.tableSet ?? null;
  /** Whether a new position can be asked for in the current selection. */
  const canStart = Boolean(selection) && !unavailable && !missingSet;
  /**
   * A changed selection loads a matching position at once unless the trainee has started playing
   * the one on the board; then the panel asks first (Felix, 2026-12-08).
   */
  const update = (patch: Partial<StoredEndgameSelection>) => {
    const changed = { ...stored, ...patch };
    setStored(changed);
    const next = catalog ? effectiveSelection(changed, catalog) : null;
    if (next) void sessions.select(id, next, familyReady(catalog, next));
  };
  const start = () => {
    if (selection && canStart) void sessions.next(id, selection);
  };
  const offerSwitch = canStart && asksToSwitch(session, selection);
  const attacker = exercise?.role === "attacker";
  const busy = phase === "loading" || phase === "judging";

  const analyse = () => {
    if (!exercise) return;
    void runTabCreation({
      create: () =>
        createTab({
          tab: { name: t("Endgames.AnalysisTitle"), type: "analysis" },
          setTabs,
          initialTree: uciLineTree(exercise.fen, moves, exercise.trainee),
        }),
      onError: (error) => notifyUnlessCancelled(t("Common.Error"), error),
    });
  };

  return (
    <>
      <Portal target="#left" style={{ height: "100%" }}>
        {/* Until a position is set up the board stands empty, never the start position. */}
        <PuzzleBoardSurface
          position={position}
          fen={position ? undefined : EMPTY_BOARD_FEN}
          orientation={exercise?.trainee ?? (stored.colour === "black" ? "black" : "white")}
          lastMove={lastMove}
          canPlay={canPlay}
          onMove={(move) => sessions.play(id, makeUci(move))}
          drawable={{ autoShapes: arrowShapes }}
        />
      </Portal>
      <Portal target="#topRight">
        <Paper
          withBorder
          className={classes.panel}
          data-endgame-panel
          data-endgame-phase={phase}
          data-endgame-fen={exercise?.fen}
          data-endgame-moves={moves.join(" ")}
          data-endgame-arrow={session.arrow ?? undefined}
        >
          <Stack gap="xs">
            <div className={classes.headingRow}>
              <Title order={3}>
                <EmojiLabel glyph={emojiOf("endgames")} label={t("Endgames.Title")} />
              </Title>
              <dl className={classes.results} data-endgame-results>
                <div>
                  <dt>{t("Endgames.Results.FirstTry")}</dt>
                  <dd>{results.firstTry}</dd>
                </div>
                <div>
                  <dt>{t("Endgames.Results.WithTakeBacks")}</dt>
                  <dd>{results.withTakeBacks}</dd>
                </div>
                <div>
                  <dt>{t("Endgames.Results.NotSolved")}</dt>
                  <dd>{results.notSolved}</dd>
                </div>
              </dl>
            </div>

            {session.catalogPending && !catalog && (
              <Group role="status" gap="xs">
                <Loader size="sm" />
                <Text>{t("Endgames.Loading")}</Text>
              </Group>
            )}

            {exercise && (
              <div className={classes.exercise} data-endgame-exercise>
                <Group gap="xs" wrap="wrap" justify="space-between">
                  <Text fw={600}>
                    {exercise.trainee === "white"
                      ? t("Endgames.YouPlayWhite")
                      : t("Endgames.YouPlayBlack")}{" "}
                    {attacker ? t("Endgames.Goal.Win") : t("Endgames.Goal.Hold")}
                  </Text>
                  <Badge variant="light" data-endgame-level>
                    {levelNames(techniqueLevelCount(catalog, exercise.technique), t)[
                      exercise.level
                    ] ?? ""}
                  </Badge>
                </Group>
                <Text size="sm" c="dimmed">
                  {techniqueLabel(exercise.technique, t)}
                </Text>
              </div>
            )}

            {phase === "loading" && (
              <Group role="status" gap="xs">
                <Loader size="sm" />
                <Text>{t("Endgames.SettingUp")}</Text>
              </Group>
            )}
            {phase === "judging" && (
              <Group role="status" gap="xs">
                <Loader size="sm" />
                <Text>{t("Endgames.Judging")}</Text>
              </Group>
            )}
            {phase === "playing" && session.arrow && (
              <Text size="sm" role="status" data-endgame-shown-move>
                {t("Endgames.ShownMoveNote")}
              </Text>
            )}

            {phase === "thrown" && thrown && (
              <div
                className={classes.verdict}
                data-verdict="thrown"
                role="alert"
                ref={revealInPanel}
              >
                <Text fw={600}>{thrownMessage(thrown.reason, t)}</Text>
                <div className={classes.verdictActions}>
                  <Button onClick={() => sessions.takeBack(id)} data-endgame-take-back>
                    {t("Endgames.TakeBack")}
                  </Button>
                  {thrown.correctMove && (
                    <Button
                      variant="default"
                      onClick={() => sessions.showMove(id)}
                      data-endgame-show-move
                    >
                      {t("Endgames.ShowMove")}
                    </Button>
                  )}
                  <Button variant="default" onClick={start} disabled={!canStart}>
                    {t("Endgames.NewPosition")}
                  </Button>
                </div>
              </div>
            )}

            {phase === "secured" && secured && (
              <div
                className={classes.verdict}
                data-verdict="secured"
                role="status"
                ref={revealInPanel}
              >
                <Text fw={600}>{t("Endgames.Solved")}</Text>
                <Text size="sm">{securedMessage(secured, attacker, t)}</Text>
                <div className={classes.verdictActions}>
                  <Button onClick={start} disabled={!canStart} data-endgame-next>
                    {t("Endgames.NextPosition")}
                  </Button>
                  <Button variant="default" onClick={analyse}>
                    {t("Endgames.Analyse")}
                  </Button>
                </div>
              </div>
            )}

            {session.catalogFailure && (
              <Alert color="warning" role="alert" data-endgame-failure="catalog">
                <Stack gap="xs" align="flex-start">
                  <Text>{failureMessage(session.catalogFailure, t)}</Text>
                  <Button onClick={() => void sessions.loadCatalog(id)}>
                    {t("Endgames.Retry")}
                  </Button>
                </Stack>
              </Alert>
            )}

            {phase === "failed" && failure && (
              <Alert color="warning" role="alert" data-endgame-failure={failure.operation}>
                <Stack gap="xs">
                  <Text>{failureMessage(failure.category, t)}</Text>
                  <Group gap="xs">
                    <Button onClick={() => void sessions.retry(id)}>{t("Endgames.Retry")}</Button>
                    {failure.operation === "judge" && (
                      <Button variant="default" onClick={() => sessions.takeBack(id)}>
                        {t("Endgames.TakeBack")}
                      </Button>
                    )}
                    {selection && (
                      <Button variant="default" onClick={start} disabled={!canStart}>
                        {t("Endgames.NewPosition")}
                      </Button>
                    )}
                  </Group>
                </Stack>
              </Alert>
            )}

            {catalog && selection && (
              <div className={classes.selection} data-endgame-selection>
                <EndgameFamilyPicker
                  families={catalog.families.map((entry) => entry.family)}
                  value={selection.family}
                  onChange={(value) => update({ family: value, technique: null, level: null })}
                />
                <ChoiceRow label={t("Endgames.RoleLabel")}>
                  <SegmentedControl
                    fullWidth
                    value={selection.role}
                    onChange={(value) => update({ role: value, technique: null, level: null })}
                    data={(["attacker", "defender"] as const).map((role) => ({
                      value: role,
                      // The website's glyphs for the same two jobs: converting an advantage, resisting one.
                      label:
                        role === "attacker" ? (
                          <EmojiLabel
                            glyph={emojiOf("conversion")}
                            label={t("Endgames.Attacker")}
                          />
                        ) : (
                          <EmojiLabel
                            glyph={emojiOf("resistance")}
                            label={t("Endgames.Defender")}
                          />
                        ),
                      disabled: !family?.techniques.some((entry) => entry.role === role),
                    }))}
                  />
                </ChoiceRow>
                {roleTechniques.length > 1 && (
                  <Select
                    label={t("Endgames.TechniqueLabel")}
                    allowDeselect={false}
                    value={selection.technique ?? "any"}
                    data={[
                      { value: "any", label: t("Endgames.AnyTechnique") },
                      ...roleTechniques.map((entry) => ({
                        value: entry.technique,
                        label: techniqueLabel(entry.technique, t),
                      })),
                    ]}
                    onChange={(value) =>
                      update({ technique: value === "any" ? null : value, level: null })
                    }
                  />
                )}
                {levels.length > 1 && (
                  <ChoiceRow label={t("Endgames.LevelLabel")}>
                    <SegmentedControl
                      fullWidth
                      value={selection.level === null ? "any" : String(selection.level)}
                      onChange={(value) =>
                        update({ level: value === "any" ? null : Number(value) })
                      }
                      data={[
                        { value: "any", label: t("Endgames.Level.Any") },
                        ...names.map((name, level) => ({
                          value: String(level),
                          label: name,
                          disabled: (levels[level] ?? 0) === 0,
                        })),
                      ]}
                    />
                  </ChoiceRow>
                )}
                <div className={classes.pairedChoices}>
                  <ChoiceRow label={t("Endgames.ColourLabel")}>
                    <SegmentedControl
                      fullWidth
                      value={selection.colour}
                      onChange={(value) =>
                        update({ colour: value as StoredEndgameSelection["colour"] })
                      }
                      data={[
                        {
                          value: "white",
                          label: <SideLabel color="white" label={t("Endgames.White")} />,
                        },
                        {
                          value: "black",
                          label: <SideLabel color="black" label={t("Endgames.Black")} />,
                        },
                        {
                          value: "random",
                          label: (
                            <EmojiLabel glyph={emojiOf("random")} label={t("Endgames.Random")} />
                          ),
                        },
                      ]}
                    />
                  </ChoiceRow>
                  <ChoiceRow label={t("Training.ReplyLabel")}>
                    <ReplyPaceControl />
                  </ChoiceRow>
                </div>
                {offerSwitch ? (
                  <div
                    className={classes.switchOffer}
                    role="status"
                    data-endgame-switch
                    ref={revealInPanel}
                  >
                    <Text size="sm">{t("Endgames.SwitchQuestion")}</Text>
                    <div className={classes.verdictActions}>
                      <Button onClick={start} data-endgame-switch-new>
                        {t("Endgames.NewPosition")}
                      </Button>
                      <Button variant="default" onClick={() => sessions.keepPlaying(id)}>
                        {t("Endgames.KeepPlaying")}
                      </Button>
                    </div>
                  </div>
                ) : missing ? (
                  <TableSetCard
                    tableSet={missing.tableSet}
                    onInstalled={() =>
                      sessions.afterInstall(id, missing.family, (current) =>
                        effectiveSelection(getDefaultStore().get(endgameSelectionAtom), current),
                      )
                    }
                  />
                ) : (
                  <Button
                    onClick={start}
                    disabled={unavailable || busy}
                    variant={exercise && phase !== "secured" ? "default" : "filled"}
                    data-endgame-new
                  >
                    {t("Endgames.NewPosition")}
                  </Button>
                )}
                {unavailable && (
                  <Alert color="warning" role="alert" data-endgame-unavailable>
                    <Stack gap="xs" align="flex-start">
                      <Text>{t("Endgames.Error.Tables")}</Text>
                      <Button
                        onClick={() => void sessions.loadCatalog(id)}
                        loading={session.catalogPending}
                      >
                        {t("Endgames.Retry")}
                      </Button>
                    </Stack>
                  </Alert>
                )}
              </div>
            )}

            {!exercise && phase === "idle" && catalog && (
              <Text size="sm" c="dimmed">
                {t("Endgames.Intro")}
              </Text>
            )}
          </Stack>
        </Paper>
      </Portal>
      {/* The engine game's notation, top bar included; the trainer owns its line, so no edit actions. */}
      <Portal target="#bottomRight" style={{ height: "100%" }}>
        {treeStore && (
          <TreeStateProvider store={treeStore}>
            <NotationColumn>
              <GameNotation topBar moveActions={false} />
            </NotationColumn>
          </TreeStateProvider>
        )}
      </Portal>
    </>
  );
}

/**
 * The arrow of a shown correct move. A promotion also draws its piece on the target square: the
 * arrow alone looks the same for the queen that was just refused (f-20261225-35).
 */
function shownMoveShapes(uci: string, trainee: "white" | "black"): DrawShape[] {
  const move = parseUci(uci);
  if (!move || !("from" in move)) return [];
  const dest = makeSquare(move.to) as Key;
  const arrow = { orig: makeSquare(move.from) as Key, dest, brush: "green" };
  if (!move.promotion) return [arrow];
  return [arrow, { orig: dest, piece: { role: move.promotion, color: trainee } }];
}

/** Whether the selection's family can set up a position now: its tables are on this machine. */
function familyReady(catalog: EndgameCatalog | null, selection: EndgameSelection): boolean {
  const family = catalog?.families.find((entry) => entry.family === selection.family);
  return family?.tables === "ready";
}

/**
 * A verdict or a switch question that appears is scrolled into the panel's view: on a short
 * window it is the one thing to see.
 */
function revealInPanel(node: HTMLDivElement | null) {
  node?.scrollIntoView?.({ block: "nearest" });
}

/** How many levels the exercise's own technique has, for its level's name. */
function techniqueLevelCount(catalog: EndgameCatalog | null, technique: EndgameTechnique): number {
  for (const family of catalog?.families ?? [])
    for (const entry of family.techniques)
      if (entry.technique === technique) return entry.levels.length;
  return 0;
}
