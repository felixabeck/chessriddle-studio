import { useTabAtom } from "@/state/tabScope";
import { tauri } from "@/platform/tauri";
import { Badge, Button, Divider, Group, Paper, Portal, Stack, Text } from "@mantine/core";
import { Plus, X, ScanSearch } from "lucide-react";
import { notifications } from "@mantine/notifications";
import { useAtom, useAtomValue, useStore as useAtomStore } from "jotai";
import { useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import type {
  Puzzle as NativePuzzle,
  PathRef,
  PracticeAttemptInput,
  PuzzleDatabaseListing,
  PuzzlePick,
} from "@/bindings";
import { IconAction } from "@/components/common/IconAction";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import {
  type PuzzleTimer,
  puzzleTimerFamily,
  hidePuzzleRatingAtom,
  jumpToNextPuzzleAtom,
  progressivePuzzlesAtom,
  puzzleRatingRangeAtom,
  puzzleThemeAtom,
  puzzleWorkspaceGenerationAtom,
  selectedPuzzleDbAtom,
  tabsAtom,
  trackPuzzleTimeAtom,
} from "@/state/atoms";
import { getMainLine } from "@/utils/chess";
import { moveSquares, positionFromFen } from "@/utils/chessops";
import { makeMove as makeDraftMove, validateMoveSequence } from "@/state/store/tree";
import {
  emptyPuzzleSession,
  legacyPuzzleKey,
  puzzleSchema,
  removeLegacyPuzzleKey,
  restorePuzzleSession,
  selectedPuzzleIndex,
} from "@/state/puzzleSession";
import { PUZZLE_RATING_MAX, PUZZLE_RATING_MIN } from "@/state/preferenceSchemas";
import { persistStorageWriteError } from "@/state/storageWriteError";
import { reportPersistError } from "@/state/persistError";
import { motifContextLabel, motifDescription } from "@/components/chessriddle/trainingLabels";
import { capabilityKey } from "@/utils/pathCapabilities";
import {
  logFailureSafely,
  normalizeError,
  runDestructiveWithRefresh,
  safeFailureContext,
} from "@/platform/errors";
import { RetryableLazyPanel } from "@/components/common/PanelErrorBoundary";
import {
  captureTreePositionOwner,
  getPuzzleProgress,
  pendingReply,
  type Completion,
  getPuzzleDatabases,
  type Puzzle,
} from "@/utils/puzzles";
import { createTab, runTabCreation, useTabActions } from "@/utils/tabs";
import { uciLineTree } from "@/utils/uciLine";
import ChessRiddleTraining from "../chessriddle/ChessRiddleTraining";
import { useTrainingSession } from "../chessriddle/useTrainingSession";
import { chessRiddleTrainingSessions } from "@/state/chessRiddleTraining";
import {
  offlinePuzzleAttempt,
  offlinePuzzleSessions,
  offlinePuzzleSubject,
  type PuzzleEnd,
} from "@/state/offlinePuzzleRecords";
import PuzzleSourceControl, { type PuzzleSource } from "./PuzzleSourceControl";
import { playMoveSound } from "@/utils/moveSound";
import {
  defaultTree,
  getBoardState,
  getNodeAtPath,
  getResolvedPathLength,
} from "@/utils/treeReducer";
import { TreeStateContext } from "../common/TreeStateContext";
import AddPuzzle from "./AddPuzzle";
import PuzzleBoard from "./PuzzleBoard";
import PuzzleDatabaseToolbar from "./PuzzleDatabaseToolbar";
import PuzzleSessionHistory from "./PuzzleSessionHistory";
import PuzzleSessionStats from "./PuzzleSessionStats";
import PuzzleSettingsPanel from "./PuzzleSettingsPanel";

function timerElapsed(timer: PuzzleTimer): number {
  return timer.startedAt === undefined ? timer.elapsed : Date.now() - timer.startedAt;
}

function activeTimer(attemptId: string, elapsed: number, now: number): PuzzleTimer {
  return { attemptId, startedAt: now - elapsed };
}

function pausedTimer(timer: PuzzleTimer, elapsed: number): PuzzleTimer {
  return timer.startedAt === undefined ? timer : { attemptId: timer.attemptId, elapsed };
}

const emptySession = emptyPuzzleSession();
const emptyListing: PuzzleDatabaseListing = { databases: [], unusable: [] };

const isNoPuzzlesError = (error: unknown) => normalizeError(error).backendCategory === "no-puzzles";

/**
 * How far from the last puzzle a harder or easier one of Progressive lies. Up to `min` away a puzzle
 * still has the same level.
 */
const PROGRESSIVE_STEP = { min: 50, max: 100 } as const;

type PuzzleDraw = [min: number, max: number, pick: PuzzlePick];

/**
 * What Progressive asks for after a puzzle, until one request finds another puzzle: a step up after
 * a solved one, a step down after a missed one, the same level after a skipped one. When the step
 * holds none, the nearest puzzle in that direction follows. A miss at the easiest puzzle finds
 * nothing below, so it stays at that level, and only then goes up. A skipped puzzle without another
 * one at its level takes the nearest above, then the nearest below.
 */
function progressiveDraws({ rating, completion }: Puzzle): PuzzleDraw[] {
  const { min, max } = PROGRESSIVE_STEP;
  const above: PuzzleDraw = [rating + 1, PUZZLE_RATING_MAX, "easiest"];
  const below: PuzzleDraw = [PUZZLE_RATING_MIN, rating - 1, "hardest"];
  const level: PuzzleDraw = [rating - min, rating + min, "single"];
  const draws: Record<Completion, PuzzleDraw[]> = {
    correct: [[rating + min, rating + max, "single"], above],
    incorrect: [[rating - max, rating - min, "single"], below, level, above],
    incomplete: [level, above, below],
  };
  return draws[completion]
    .filter(([from, to]) => from <= PUZZLE_RATING_MAX && to >= PUZZLE_RATING_MIN)
    .map(([from, to, pick]) => [
      Math.max(from, PUZZLE_RATING_MIN),
      Math.min(to, PUZZLE_RATING_MAX),
      pick,
    ]);
}

// Lesson training (and its scheduler) loads only when the tab opens it.
const loadLessonTraining = () => import("./LessonTraining");
/**
 * Ends a tab's lesson training session once its module answers, unless the tab went back to
 * lesson training meanwhile (`stillAway`), whose session that is now.
 */
export const leaveLessonTraining = (tabId: string, stillAway: () => boolean) =>
  void import("@/state/lessonTraining")
    .then(({ lessonTrainingSessions }) => {
      if (stillAway()) lessonTrainingSessions.remove(tabId);
    })
    .catch((cause: unknown) =>
      logFailureSafely(
        "Lesson training could not be released",
        { operation: "lesson-training-leave", primaryFailure: safeFailureContext(cause) },
        "lesson-training-leave",
      ),
    );

function Puzzles({ id }: { id: string }) {
  const { t } = useTranslation();
  const tab = useAtomValue(tabsAtom).find((candidate) => candidate.value === id);
  const training = useTrainingSession(id, tab?.puzzleSource !== "chessriddle");
  const { updateTab, getTab } = useTabActions();
  const [lessonSaving, setLessonSaving] = useState(false);
  const source: PuzzleSource =
    tab?.puzzleSource === "lessons"
      ? "lessons"
      : tab?.puzzleSource === "chessriddle" && training.available !== false
        ? "chessriddle"
        : "offline";
  // A submission or a lesson rating in flight keeps the source until it has an answer.
  const sourceLocked = training.phase === "submitting" || lessonSaving;
  const changeSource = (puzzleSource: PuzzleSource) => {
    if (sourceLocked || puzzleSource === source) return;
    const leaving = source;
    if (!updateTab(id, (previous) => ({ ...previous, puzzleSource }))) return;
    // Leaving ChessRiddle Training ends the tab's run of attempts kept for the Coach, leaving the
    // offline puzzles their practice session; leaving lesson training ends its session.
    if (leaving === "chessriddle") chessRiddleTrainingSessions.leave(id);
    if (leaving === "offline") offlinePuzzleSessions.end(id);
    if (leaving === "lessons")
      leaveLessonTraining(id, () => getTab(id)?.puzzleSource !== "lessons");
  };
  const sourceControl = (
    <PuzzleSourceControl
      source={source}
      disabled={sourceLocked}
      chessRiddle={training.available === true}
      onChange={changeSource}
    />
  );
  return source === "chessriddle" ? (
    <ChessRiddleTraining id={id} lead={sourceControl} onOffline={() => changeSource("offline")} />
  ) : source === "lessons" ? (
    // The view fills the board layout through its own portals, so this one stays empty; only a
    // failed load shows here, top right, with the source switch above its message and Retry.
    <Portal target="#topRight">
      <RetryableLazyPanel
        key={id}
        load={loadLessonTraining}
        panelProps={{ id, sourceControl, onSavingChange: setLessonSaving }}
        operation="lesson-training-load"
        logLabel="Lesson training failed to load"
        loadFailedText={t("LessonTraining.LoadFailed")}
        retryLabel={t("Training.Retry")}
        lead={sourceControl}
      />
    </Portal>
  ) : (
    <OfflinePuzzles id={id} sourceControl={sourceControl} />
  );
}

function OfflinePuzzles({ id, sourceControl }: { id: string; sourceControl: ReactNode }) {
  const store = useContext(TreeStateContext)!;
  const { t } = useTranslation();
  const [ready, setReady] = useState(false);
  function restore() {
    try {
      const state = store.getState();
      const session = restorePuzzleSession(id, state);
      if (
        session !== state.puzzleSession &&
        !state.transitionPuzzleSession((draft) => {
          draft.puzzleSession = session;
        }).success
      )
        return;
      removeLegacyPuzzleKey(legacyPuzzleKey(id));
      setReady(true);
    } catch (error) {
      reportPersistError(persistStorageWriteError(error));
    }
  }
  useEffect(restore, [store, id]);
  return ready ? (
    <PuzzleSessionView tabId={id} sourceControl={sourceControl} />
  ) : sourceControl ? (
    <Portal target="#topRight">
      <Stack>
        {sourceControl}
        <Button onClick={restore}>{t("TreeRecovery.Retry")}</Button>
      </Stack>
    </Portal>
  ) : (
    <Button onClick={restore}>{t("TreeRecovery.Retry")}</Button>
  );
}

function PuzzleSessionView({ tabId, sourceControl }: { tabId: string; sourceControl: ReactNode }) {
  const { t } = useTranslation();
  const commonErrorRef = useRef(t("Common.Error"));
  commonErrorRef.current = t("Common.Error");
  const store = useContext(TreeStateContext)!;
  const goToStart = useStore(store, (s) => s.goToStart);
  const makeMove = useStore(store, (s) => s.makeMove);
  const setShapes = useStore(store, (s) => s.setShapes);
  const root = useStore(store, (s) => s.root);
  const position = useStore(store, (s) => s.position);
  const session = useStore(store, (s) => s.puzzleSession) ?? emptySession;
  const puzzles = session.attempts.map((attempt) => attempt.puzzle);
  const currentPuzzle = selectedPuzzleIndex(session);
  const attemptId = session.selectedAttemptId;
  const transition = store.getState().transitionPuzzleSession;
  const firstResult = useRef<{
    attemptId: string | null;
    completion: Completion;
    timeSpent: number | undefined;
    /** The Coach's record of this first result, stored once the result is saved. */
    record?: { subject: string; attempt: PracticeAttemptInput };
  } | null>(null);
  const [completionRetry, setCompletionRetry] = useState<{
    attemptId: string | null;
    owns: () => boolean;
    retry: () => void;
  } | null>(null);
  const mounted = useRef(true);

  const [listing, setListing] = useState(emptyListing);
  const puzzleDbs = listing.databases;
  const [selectedDb, setSelectedDb] = useAtom(selectedPuzzleDbAtom);
  const [workspaceGeneration, setWorkspaceGeneration] = useAtom(puzzleWorkspaceGenerationAtom);
  const [listedWorkspaceGeneration, setListedWorkspaceGeneration] = useState<number | null>(null);

  const [settingsOpened, setSettingsOpened] = useState(false);
  const requestGeneration = useRef(0);
  const puzzleRequest = useRef<AbortController | null>(null);
  const solutionAbortRef = useRef<AbortController | null>(null);
  const listingController = useRef<AbortController | null>(null);
  const themeController = useRef<AbortController | null>(null);
  const completedThemeController = useRef<AbortController | null>(null);
  const resetWorkspaceRef = useRef<() => void>(() => {});
  const workspaceRef = useRef<string | null>(null);
  const workspaceRequest = useRef(0);
  const selectedDbRef = useRef(selectedDb);
  selectedDbRef.current = selectedDb;
  const workspaceGenerationRef = useRef(workspaceGeneration);
  workspaceGenerationRef.current = workspaceGeneration;

  async function refreshPuzzleDbs(signal?: AbortSignal): Promise<void> {
    const generation = workspaceGenerationRef.current;
    const listed = await getPuzzleDatabases(signal);
    // A listing started under an older workspace generation must not be published (f-20261106-43).
    if (signal?.aborted || !mounted.current || workspaceGenerationRef.current !== generation)
      return;
    setListing(listed);
  }

  const effectiveSelectedDb =
    listedWorkspaceGeneration === workspaceGeneration &&
    selectedDb &&
    puzzleDbs.some((database) => capabilityKey(database.path) === capabilityKey(selectedDb))
      ? selectedDb
      : null;
  const effectiveSelectedDbRef = useRef(effectiveSelectedDb);
  effectiveSelectedDbRef.current = effectiveSelectedDb;
  const effectiveSelectedDbKey = effectiveSelectedDb ? capabilityKey(effectiveSelectedDb) : null;

  function ownsDatabaseRequest(database: PathRef, signal: AbortSignal): boolean {
    const currentDatabase = effectiveSelectedDbRef.current;
    return (
      !signal.aborted &&
      currentDatabase !== null &&
      capabilityKey(currentDatabase) === capabilityKey(database)
    );
  }

  useEffect(() => {
    requestGeneration.current++;
    puzzleRequest.current?.abort();
    solutionAbortRef.current?.abort();
    solutionAbortRef.current = null;
    setIsPlayingSolution(false);
    completedThemeController.current?.abort();
    completedThemeController.current = null;
  }, [effectiveSelectedDbKey]);

  useEffect(() => {
    completedThemeController.current?.abort();
    completedThemeController.current = null;
  }, [attemptId]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      puzzleRequest.current?.abort();
      solutionAbortRef.current?.abort();
      solutionAbortRef.current = null;
      listingController.current?.abort();
      themeController.current?.abort();
      completedThemeController.current?.abort();
    };
  }, []);

  useEffect(() => {
    let active = true;
    const listingRequest = ++workspaceRequest.current;
    listingController.current?.abort();
    const controller = new AbortController();
    listingController.current = controller;
    requestGeneration.current++;
    puzzleRequest.current?.abort();
    void Promise.all([tauri.getPuzzleWorkspace(), getPuzzleDatabases(controller.signal)])
      .then(([workspace, listed]) => {
        if (!active || listingRequest !== workspaceRequest.current) return;
        const workspaceKey = capabilityKey(workspace.root);
        const workspaceChanged =
          workspaceRef.current !== null && workspaceRef.current !== workspaceKey;
        workspaceRef.current = workspaceKey;
        setListing(listed);
        setListedWorkspaceGeneration(workspaceGeneration);
        const currentSelection = selectedDbRef.current;
        if (
          workspaceChanged ||
          // One of the unusable files may be the selection (busy, or not readable right now): its
          // puzzle stays on the board.
          (currentSelection &&
            listed.unusable.length === 0 &&
            !listed.databases.some(
              (database) => capabilityKey(database.path) === capabilityKey(currentSelection),
            ))
        ) {
          requestGeneration.current++;
          puzzleRequest.current?.abort();
          resetWorkspaceRef.current();
        }
      })
      .catch((error) => {
        if (active && listingRequest === workspaceRequest.current) {
          setListing(emptyListing);
          setListedWorkspaceGeneration(null);
          notifyUnlessCancelled(commonErrorRef.current, error, "puzzle");
        }
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [workspaceGeneration]);

  const ratingRange = useAtomValue(puzzleRatingRangeAtom);

  const [selectedTheme, setSelectedTheme] = useAtom(puzzleThemeAtom);
  const [availableThemes, setAvailableThemes] = useState<string[]>([]);
  const [themesTableMissing, setThemesTableMissing] = useState(false);
  const effectiveSelectedTheme =
    selectedTheme && availableThemes.includes(selectedTheme) ? selectedTheme : null;

  useEffect(() => {
    let cancelled = false;
    themeController.current?.abort();
    const controller = new AbortController();
    themeController.current = controller;
    setThemesTableMissing(false);

    if (!effectiveSelectedDb) {
      setAvailableThemes([]);
      return;
    }
    const database = effectiveSelectedDb;
    const isCurrent = () => !cancelled && ownsDatabaseRequest(database, controller.signal);

    void tauri
      .getPuzzleThemes(effectiveSelectedDb, { signal: controller.signal })
      .then((themes) => {
        if (!isCurrent()) return;
        setAvailableThemes(themes);
      })
      .catch((error: Error) => {
        if (!isCurrent()) return;
        const normalized = normalizeError(error);
        setAvailableThemes([]);
        const themesUnavailable = normalized.backendCategory === "puzzle-themes-unavailable";
        setThemesTableMissing(themesUnavailable);
        if (!themesUnavailable) {
          notifyUnlessCancelled(commonErrorRef.current, error);
        }
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [effectiveSelectedDb]);

  const jumpToNextPuzzleImmediately = useAtomValue(jumpToNextPuzzleAtom);

  function admitPuzzle(
    puzzle: Puzzle,
    existingAttemptId: string | null,
    {
      isCurrent = () => true,
      database,
    }: {
      isCurrent?: () => boolean;
      /** Source database of an appended row; an existing attempt keeps its recorded one. */
      database?: PathRef;
    } = {},
  ) {
    try {
      if (!isCurrent()) return;
      const append = existingAttemptId === null;
      if (!append) {
        const existing = store
          .getState()
          .puzzleSession?.attempts.find((attempt) => attempt.attemptId === existingAttemptId);
        if (!existing) return;
        puzzle = existing.puzzle;
      }
      const result = validateMoveSequence(puzzle.fen, puzzle.moves);
      if (!result.success) throw result.error;
      puzzleSchema.parse(puzzle);
      if (!isCurrent()) return;
      const opening = defaultTree(puzzle.fen);
      const move = result.moves[0];
      if (!move) return;
      makeDraftMove({ state: opening, move, last: false, sound: false, changeHeaders: false });
      const san = getNodeAtPath(opening.root, opening.position).san!;
      const selected = existingAttemptId ?? crypto.randomUUID();
      const previousTimer = atomStore.get(timerAtom);
      const tracking = atomStore.get(trackPuzzleTimeAtom);
      const previousSession = store.getState().puzzleSession;
      let refused = false;
      try {
        const admitted = transition((draft) => {
          const history = draft.puzzleSession ?? emptyPuzzleSession();
          if (previousTimer && (tracking || previousTimer.startedAt === undefined)) {
            const prior = history.attempts.find(
              (attempt) =>
                attempt.attemptId === previousTimer.attemptId &&
                attempt.attemptId === history.selectedAttemptId,
            );
            if (prior?.puzzle.completion === "incomplete")
              prior.puzzle.timeSpent = timerElapsed(previousTimer);
          }
          if (append)
            history.attempts.push(
              database
                ? { attemptId: selected, puzzle, database }
                : { attemptId: selected, puzzle },
            );
          history.selectedAttemptId = selected;
          Object.assign(draft, opening, { puzzleSession: history });
        });
        refused = !admitted.success;
        if (refused) return;
      } finally {
        // Installation can notify subscribers before returning, including a subscriber throw.
        const live = store.getState();
        const admitted =
          live.puzzleSession?.selectedAttemptId === selected
            ? live.puzzleSession.attempts.find((attempt) => attempt.attemptId === selected)
            : undefined;
        const ownsSession = live.capturePuzzleSessionOwner();
        if (!refused && live.puzzleSession !== previousSession && admitted) {
          const nextTimer =
            atomStore.get(trackPuzzleTimeAtom) && admitted.puzzle.completion === "incomplete"
              ? activeTimer(selected, admitted.puzzle.timeSpent || 0, Date.now())
              : null;
          setTimer((current) =>
            mounted.current && ownsSession() && current === previousTimer ? nextTimer : current,
          );
        }
      }
      playMoveSound(san);
      if (!append) {
        requestGeneration.current++;
        puzzleRequest.current?.abort();
      }
      solutionAbortRef.current?.abort();
      setIsPlayingSolution(false);
    } catch (error) {
      if (isCurrent()) notifyUnlessCancelled(commonErrorRef.current, error);
    }
  }

  async function generatePuzzle(
    db: PathRef,
    force: boolean = false,
    isOwned: () => boolean = () => true,
  ) {
    if (!isOwned()) return;
    const liveSession = store.getState().puzzleSession ?? emptySession;
    const selectedIndex = selectedPuzzleIndex(liveSession);
    const attempts = liveSession.attempts;
    let nextIndex = attempts.findIndex(
      ({ puzzle }, i) => i > selectedIndex && puzzle.completion === "incomplete",
    );
    if (nextIndex === -1) {
      nextIndex = attempts.findIndex(
        ({ puzzle }, i) => i < selectedIndex && puzzle.completion === "incomplete",
      );
    }

    if (nextIndex !== -1 && !force) {
      const next = attempts[nextIndex];
      admitPuzzle(next.puzzle, next.attemptId, { isCurrent: isOwned });
      return;
    }

    solutionAbortRef.current?.abort();
    setIsPlayingSolution(false);

    // Progressive goes on from the puzzle on the board; the player's own range stays as it is.
    const lastAttempt = progressive ? attempts[selectedIndex] : undefined;
    const last = lastAttempt?.puzzle;
    // Row ids repeat across databases: leave out the last puzzle only in its own database.
    const exclude =
      last && lastAttempt.database && capabilityKey(lastAttempt.database) === capabilityKey(db)
        ? last.id
        : null;
    const draws: PuzzleDraw[] = last ? progressiveDraws(last) : [[...ratingRange, "pooled"]];
    const generation = ++requestGeneration.current;
    puzzleRequest.current?.abort();
    const request = new AbortController();
    puzzleRequest.current = request;
    const ownsSession = store.getState().capturePuzzleSessionOwner();
    const ownsPosition = captureTreePositionOwner(store);
    const isCurrent = () =>
      isOwned() &&
      ownsSession() &&
      ownsPosition() &&
      mounted.current &&
      generation === requestGeneration.current &&
      ownsDatabaseRequest(db, request.signal);
    let puzzle: NativePuzzle | undefined;
    for (const [min, max, pick] of draws) {
      try {
        puzzle = await tauri.getPuzzle(db, min, max, effectiveSelectedTheme, pick, exclude, {
          signal: request.signal,
        });
      } catch (error) {
        if (!isCurrent()) return;
        if (!isNoPuzzlesError(error)) {
          notifyUnlessCancelled(commonErrorRef.current, error);
          return;
        }
      }
      if (!isCurrent()) return;
      if (puzzle) break;
    }
    if (!puzzle) {
      notifications.show({
        color: "warning",
        message:
          last?.completion === "correct" ? t("Puzzle.NoHarderPuzzle") : t("Puzzle.NoPuzzles"),
      });
      return;
    }
    const newPuzzle: Puzzle = {
      ...puzzle,
      moves: puzzle.moves.split(" "),
      completion: "incomplete",
    };
    admitPuzzle(newPuzzle, null, { isCurrent, database: db });
  }

  async function changeCompletion(
    completion: Completion,
    isCurrent: () => boolean = () => true,
    refreshOwner: () => void = () => {},
    end?: PuzzleEnd,
  ) {
    if (!isCurrent()) return false;
    const attempt = store
      .getState()
      .puzzleSession?.attempts.find((candidate) => candidate.attemptId === attemptId);
    const puzzle = attempt?.puzzle;
    if (!puzzle) return false;
    if (puzzle.completion !== "incomplete") return true;
    if (firstResult.current?.attemptId !== attemptId) {
      const timeSpent = selectedTimer ? timerElapsed(selectedTimer) : puzzle.timeSpent;
      firstResult.current = { attemptId, completion, timeSpent };
      // The first result is the Coach's too: one stored attempt per puzzle (d-20261220-20), with
      // the moves on the board now, whatever the cursor shows.
      const { root } = store.getState();
      if (end) {
        const database = attempt.database
          ? puzzleDbs.find(
              (candidate) => capabilityKey(candidate.path) === capabilityKey(attempt.database!),
            )?.title
          : undefined;
        const record = offlinePuzzleAttempt(
          puzzle,
          end,
          getMainLine(root).slice(1),
          timeSpent,
          Date.now(),
        );
        if (record)
          firstResult.current.record = {
            subject: offlinePuzzleSubject(database),
            attempt: record,
          };
      }
    }
    const first = firstResult.current;
    // The Coach's record is stored only with the result Studio saved, and once.
    const storeRecord = () => {
      if (!first.record) return;
      offlinePuzzleSessions.append(tabId, first.record.subject, first.record.attempt);
      first.record = undefined;
    };
    function queueRetry(save: () => boolean | Promise<boolean>, owns = isCurrent) {
      setCompletionRetry({
        attemptId,
        owns,
        retry: () => {
          if (!owns()) return;
          void Promise.resolve()
            .then(save)
            .then((saved) => {
              if (
                saved &&
                owns() &&
                first.completion === "correct" &&
                effectiveSelectedDb &&
                jumpToNextPuzzleImmediately
              )
                return generatePuzzle(effectiveSelectedDb, false, isCurrent);
              return undefined;
            })
            .catch((error) => {
              if (owns()) notifyUnlessCancelled(commonErrorRef.current, error);
            });
        },
      });
    }
    let ownsSession = store.getState().capturePuzzleSessionOwner();
    let saved;
    try {
      saved = transition((draft) => {
        const selected = draft.puzzleSession!.attempts.find(
          (attempt) => attempt.attemptId === attemptId,
        )!;
        selected.puzzle = {
          ...selected.puzzle,
          completion: first.completion,
          timeSpent: first.timeSpent,
        };
      });
    } catch (error) {
      // Installation can throw from a subscriber after the complete candidate was saved.
      refreshOwner();
      // Saved when the attempt is still there with its result.
      const result = store
        .getState()
        .puzzleSession?.attempts.find((candidate) => candidate.attemptId === attemptId)
        ?.puzzle.completion;
      if (result !== undefined && result !== "incomplete") storeRecord();
      if (mounted.current && isCurrent()) notifyUnlessCancelled(commonErrorRef.current, error);
      return false;
    }
    if (!saved.success) {
      queueRetry(() => changeCompletion(completion, isCurrent, refreshOwner, end));
      return false;
    }
    setCompletionRetry(null);
    storeRecord();
    ownsSession = store.getState().capturePuzzleSessionOwner();
    refreshOwner();
    clearTimer(timer);

    // Row ids repeat across databases: look up themes only in the attempt's own database.
    if (
      effectiveSelectedDb &&
      attempt?.database &&
      capabilityKey(attempt.database) === capabilityKey(effectiveSelectedDb) &&
      puzzle?.id &&
      !themesTableMissing
    ) {
      const database = effectiveSelectedDb;
      const generation = requestGeneration.current;
      completedThemeController.current?.abort();
      const controller = new AbortController();
      completedThemeController.current = controller;
      const ownsCompletion = () =>
        isCurrent() &&
        ownsSession() &&
        mounted.current &&
        generation === requestGeneration.current &&
        ownsDatabaseRequest(database, controller.signal);
      try {
        const themes = await tauri.getThemesForPuzzle(database, puzzle.id, {
          signal: controller.signal,
        });
        const saveThemes = (): boolean => {
          if (!ownsCompletion()) return false;
          if (
            !transition((draft) => {
              draft.puzzleSession!.attempts.find(
                (attempt) => attempt.attemptId === attemptId,
              )!.puzzle.themes = themes;
            }).success
          ) {
            queueRetry(saveThemes, ownsCompletion);
            return false;
          }
          ownsSession = store.getState().capturePuzzleSessionOwner();
          refreshOwner();
          setCompletionRetry(null);
          return true;
        };
        if (!saveThemes()) return false;
      } catch (error) {
        if (
          ownsCompletion() &&
          normalizeError(error).backendCategory !== "puzzle-themes-unavailable"
        )
          notifyUnlessCancelled(t("Common.Error"), error, "puzzle");
      }
    }
    return true;
  }

  const [addOpened, setAddOpened] = useState(false);
  const [isPlayingSolution, setIsPlayingSolution] = useState(false);

  const progressive = useAtomValue(progressivePuzzlesAtom);
  const hideRating = useAtomValue(hidePuzzleRatingAtom);
  const trackTime = useAtomValue(trackPuzzleTimeAtom);

  const atomStore = useAtomStore();
  const timerAtom = useTabAtom(puzzleTimerFamily);
  const [timer, setTimer] = useAtom(timerAtom);
  const selectedTimer = timer?.attemptId === attemptId ? timer : null;
  const timerStart = selectedTimer?.startedAt ?? null;
  const clearTimer = useCallback(
    (expected: typeof timer) => {
      setTimer((current) => (current === expected ? null : current));
    },
    [setTimer],
  );
  const [, setTick] = useState(0);
  resetWorkspaceRef.current = () => {
    // The workspace changed or the database is gone already: its practice session ends whether or
    // not the board can be cleared.
    offlinePuzzleSessions.end(tabId);
    if (
      !transition((draft) =>
        Object.assign(draft, defaultTree(), { puzzleSession: emptyPuzzleSession() }),
      ).success
    )
      return;
    solutionAbortRef.current?.abort();
    setAvailableThemes([]);
    setThemesTableMissing(false);
    setSelectedTheme(null);
    clearTimer(timer);
    setIsPlayingSolution(false);
  };
  const isPuzzleIncomplete = puzzles[currentPuzzle]?.completion === "incomplete";
  const savedElapsed = puzzles[currentPuzzle]?.timeSpent ?? 0;
  const elapsedTime =
    selectedTimer && isPuzzleIncomplete
      ? timerElapsed(selectedTimer)
      : puzzles[currentPuzzle]?.timeSpent || 0;

  useEffect(() => {
    const live = store.getState();
    const ownsSession = live.capturePuzzleSessionOwner();
    if (
      trackTime &&
      isPuzzleIncomplete &&
      timerStart === null &&
      attemptId &&
      live.puzzleSession === session
    ) {
      setTimer((current) =>
        ownsSession() && current === timer && atomStore.get(trackPuzzleTimeAtom)
          ? activeTimer(
              attemptId,
              selectedTimer ? timerElapsed(selectedTimer) : savedElapsed,
              Date.now(),
            )
          : current,
      );
    }
  }, [
    trackTime,
    isPuzzleIncomplete,
    timerStart,
    savedElapsed,
    attemptId,
    session,
    store,
    timer,
    setTimer,
    selectedTimer,
    atomStore,
  ]);

  useEffect(() => {
    if (!trackTime || !isPuzzleIncomplete || timerStart === null) return;

    const displayInterval = setInterval(() => {
      setTick((t) => t + 1);
    }, 100);

    return () => clearInterval(displayInterval);
  }, [trackTime, isPuzzleIncomplete, timerStart]);

  useEffect(() => {
    const ownsSession = store.getState().capturePuzzleSessionOwner();
    const saveElapsed = (freeze = false) => {
      const puzzle = store
        .getState()
        .puzzleSession?.attempts.find((attempt) => attempt.attemptId === attemptId)?.puzzle;
      if (
        ownsSession() &&
        atomStore.get(timerAtom) === timer &&
        selectedTimer &&
        puzzle?.completion === "incomplete"
      ) {
        const expected = freeze
          ? pausedTimer(selectedTimer, timerElapsed(selectedTimer))
          : selectedTimer;
        const finalElapsed = timerElapsed(expected);
        if (expected !== selectedTimer) {
          setTimer((current) => (current === timer && ownsSession() ? expected : current));
        }
        if (!ownsSession() || atomStore.get(timerAtom) !== expected) return;
        const saved = transition((draft) => {
          draft.puzzleSession!.attempts.find(
            (attempt) => attempt.attemptId === attemptId,
          )!.puzzle.timeSpent = finalElapsed;
        });
        if (saved.success) clearTimer(expected);
      }
    };
    const unload = () => saveElapsed();
    if (selectedTimer?.startedAt === undefined) saveElapsed();
    window.addEventListener("beforeunload", unload);
    window.addEventListener("pagehide", unload);
    return () => {
      window.removeEventListener("beforeunload", unload);
      window.removeEventListener("pagehide", unload);
      saveElapsed(!mounted.current);
    };
  }, [
    trackTime,
    timerStart,
    timer,
    timerAtom,
    atomStore,
    attemptId,
    isPuzzleIncomplete,
    session,
    store,
    transition,
    clearTimer,
    selectedTimer,
    setTimer,
  ]);

  const [, setTabs] = useAtom(tabsAtom);

  const turnToMove =
    puzzles[currentPuzzle] !== undefined
      ? positionFromFen(puzzles[currentPuzzle]?.fen)[0]?.turn
      : null;
  // The analysis board holds the solution, so it stays shut while the puzzle is open.
  const analyzeLocked =
    effectiveSelectedDb && turnToMove && isPuzzleIncomplete
      ? t("Puzzle.AnalyzePosition.Locked")
      : undefined;

  // While the opponent's reply waits out the reply speed, the next stored move is not the trainee's.
  const hintMove = pendingReply(puzzles[currentPuzzle], root, position)
    ? null
    : getPuzzleProgress(puzzles[currentPuzzle], root, position).nextMove;

  async function deleteDatabase(deletedDb: PathRef, close: () => void) {
    try {
      await runDestructiveWithRefresh(
        () => tauri.deletePuzzleDatabase(deletedDb),
        () => {
          setListing((listed) => ({
            ...listed,
            databases: listed.databases.filter(
              (db) => capabilityKey(db.path) !== capabilityKey(deletedDb),
            ),
          }));
          if (
            selectedDbRef.current &&
            capabilityKey(selectedDbRef.current) === capabilityKey(deletedDb)
          ) {
            requestGeneration.current++;
            puzzleRequest.current?.abort();
            setSelectedDb(null);
            resetWorkspaceRef.current();
          }
          close();
        },
      );
    } catch (error) {
      notifyUnlessCancelled(t("Common.Error"), error, "puzzle");
    }
  }

  function pauseSelectedTimer() {
    const live = store.getState();
    const ownsSession = live.capturePuzzleSessionOwner();
    const current = atomStore.get(timerAtom);
    if (current && current.attemptId === live.puzzleSession?.selectedAttemptId) {
      const paused = pausedTimer(current, timerElapsed(current));
      setTimer((value) => (ownsSession() && value === current ? paused : value));
    }
  }

  return (
    <>
      <Portal target="#left" style={{ height: "100%" }}>
        <PuzzleBoard
          key={attemptId}
          puzzles={puzzles}
          currentPuzzle={currentPuzzle}
          changeCompletion={changeCompletion}
          generatePuzzle={(database, isCurrent) => generatePuzzle(database, false, isCurrent)}
          db={effectiveSelectedDb}
          blocked={completionRetry?.attemptId === attemptId && completionRetry.owns()}
          playingSolution={isPlayingSolution}
        />
      </Portal>
      <Portal target="#topRight" style={{ height: "100%" }}>
        {/* Scrolls rather than clips: the source switch above the database toolbar can take
            several rows in a narrow or scaled column. */}
        <Paper
          h="100%"
          withBorder
          p="md"
          style={{
            overflowX: "hidden",
            overflowY: "auto",
          }}
        >
          {sourceControl && <Stack pb="sm">{sourceControl}</Stack>}
          <AddPuzzle
            puzzleDbs={puzzleDbs}
            opened={addOpened}
            setOpened={setAddOpened}
            refreshPuzzleDbs={refreshPuzzleDbs}
            onWorkspaceChanged={() => {
              // The picker starts its preview before the atom update renders, so advance its owner now.
              workspaceGenerationRef.current += 1;
              setWorkspaceGeneration((generation) => generation + 1);
            }}
          />
          <PuzzleDatabaseToolbar
            puzzleDbs={puzzleDbs}
            unusableDbs={listing.unusable}
            selectedDb={effectiveSelectedDb}
            onSelectDb={(database) => {
              // Another database is another practice session.
              offlinePuzzleSessions.end(tabId);
              requestGeneration.current++;
              puzzleRequest.current?.abort();
              setSelectedDb(database);
            }}
            onAdd={() => setAddOpened(true)}
            settingsOpened={settingsOpened}
            onToggleSettings={() => setSettingsOpened((o) => !o)}
            onDeleteConfirmed={deleteDatabase}
          />
          <PuzzleSettingsPanel
            opened={settingsOpened}
            onOpenedChange={setSettingsOpened}
            themesTableMissing={themesTableMissing}
            availableThemes={availableThemes}
            selectedTheme={effectiveSelectedTheme}
            onSelectedThemeChange={setSelectedTheme}
            onTrackTimeDisabled={pauseSelectedTimer}
          />
          <PuzzleSessionStats
            puzzles={puzzles}
            currentPuzzle={currentPuzzle}
            isPuzzleIncomplete={isPuzzleIncomplete}
            hideRating={hideRating}
            trackTime={trackTime}
            elapsedTime={elapsedTime}
          />
          <Divider my="sm" />
          {completionRetry?.attemptId === attemptId && completionRetry.owns() && (
            <Button onClick={completionRetry.retry}>{t("Board.Practice.Retry")}</Button>
          )}
          {!isPuzzleIncomplete && (puzzles[currentPuzzle]?.themes?.length ?? 0) > 0 && (
            <Group gap="xs" mb="sm">
              {puzzles[currentPuzzle]?.themes?.map((theme) => {
                const description = motifDescription(theme, t);
                return (
                  <Badge
                    key={theme}
                    variant="light"
                    size="sm"
                    data-tooltip={description ?? undefined}
                    aria-description={description ?? undefined}
                  >
                    {motifContextLabel(theme, t)}
                  </Badge>
                );
              })}
            </Group>
          )}
          <Group justify="space-between">
            <Text fz="1.75rem" fw={500}>
              {!turnToMove
                ? ""
                : turnToMove === "white"
                  ? t("Fen.BlackToMove")
                  : t("Fen.WhiteToMove")}
            </Text>
            <Group gap="xs">
              <IconAction
                label={t("Puzzle.NewPuzzle")}
                disabled={!effectiveSelectedDb}
                onClick={() => generatePuzzle(effectiveSelectedDb!, true)}
              >
                <Plus />
              </IconAction>
              <IconAction
                label={t("Puzzle.AnalyzePosition")}
                detail={analyzeLocked}
                aria-description={analyzeLocked}
                disabled={!effectiveSelectedDb || !turnToMove || isPuzzleIncomplete}
                onClick={() => {
                  const { fen, moves } = puzzles[currentPuzzle];
                  void runTabCreation({
                    create: () =>
                      createTab({
                        tab: { name: t("Puzzle.AnalysisTitle"), type: "analysis" },
                        setTabs,
                        initialTree: uciLineTree(
                          fen,
                          moves,
                          turnToMove === "white" ? "black" : "white",
                        ),
                      }),
                    onError: (error) => notifyUnlessCancelled(t("Common.Error"), error),
                  });
                }}
              >
                <ScanSearch />
              </IconAction>
              <IconAction
                label={t("Puzzle.ClearSession")}
                onClick={() => {
                  if (
                    !transition((draft) =>
                      Object.assign(draft, defaultTree(), { puzzleSession: emptyPuzzleSession() }),
                    ).success
                  )
                    return;
                  offlinePuzzleSessions.end(tabId);
                  requestGeneration.current++;
                  puzzleRequest.current?.abort();
                  solutionAbortRef.current?.abort();
                  clearTimer(timer);
                  setIsPlayingSolution(false);
                }}
              >
                <X />
              </IconAction>
            </Group>
          </Group>
          <Group
            grow
            preventGrowOverflow={!sourceControl}
            style={
              sourceControl
                ? {
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 10rem), 1fr))",
                  }
                : undefined
            }
          >
            <Button
              className={sourceControl ? "wrap-button" : undefined}
              mt="sm"
              variant="light"
              fullWidth
              onClick={async () => {
                solutionAbortRef.current?.abort();
                setIsPlayingSolution(false);
                const abortController = new AbortController();
                solutionAbortRef.current = abortController;
                const curPuzzle = puzzles[currentPuzzle];
                const result = validateMoveSequence(curPuzzle.fen, curPuzzle.moves);
                if (!result.success) {
                  notifyUnlessCancelled(commonErrorRef.current, result.error);
                  return;
                }

                const state = store.getState();
                const nextMove = getPuzzleProgress(curPuzzle, state.root, state.position).nextMove;
                if (!nextMove) return;
                if (curPuzzle.completion === "incomplete") {
                  void changeCompletion("incorrect", undefined, undefined, { kind: "hint" });
                  if (
                    store
                      .getState()
                      .puzzleSession?.attempts.find((attempt) => attempt.attemptId === attemptId)
                      ?.puzzle.completion === "incomplete"
                  )
                    return;
                }

                const node = store.getState().currentNode();
                const [before] = positionFromFen(node.fen);
                if (!before) return;
                const [from, to] = moveSquares(before, nextMove);
                const currentShapes = node.shapes;

                // Progressive hints: circle > arrow > clear
                const hasCircle = currentShapes.some((s) => s.orig === from && !s.dest);
                const hasArrow = currentShapes.some((s) => s.orig === from && s.dest === to);

                if (hasArrow) {
                  // Third click: Remove all hint shapes for this move
                  setShapes(
                    currentShapes.filter((s) => !(s.orig === from && (!s.dest || s.dest === to))),
                  );
                } else if (hasCircle) {
                  // Second click: Replace circle with arrow
                  setShapes([
                    ...currentShapes.filter((s) => !(s.orig === from && !s.dest)),
                    { orig: from, dest: to, brush: "green" },
                  ]);
                } else {
                  // First click: Add circle
                  setShapes([...currentShapes, { orig: from, dest: undefined, brush: "green" }]);
                }
              }}
              disabled={puzzles.length === 0 || !hintMove || isPlayingSolution}
            >
              {t("Puzzle.GetAHint")}
            </Button>
            <Button
              mt="sm"
              variant="light"
              fullWidth
              className={sourceControl ? "wrap-button" : undefined}
              onClick={async () => {
                solutionAbortRef.current?.abort();
                const abortController = new AbortController();
                solutionAbortRef.current = abortController;
                const curPuzzle = puzzles[currentPuzzle];
                const databaseKey = effectiveSelectedDbKey;
                let ownsSession = store.getState().capturePuzzleSessionOwner();
                const isOwner = () =>
                  mounted.current &&
                  ownsSession() &&
                  solutionAbortRef.current === abortController &&
                  !abortController.signal.aborted &&
                  store.getState().puzzleSession?.selectedAttemptId === attemptId &&
                  (effectiveSelectedDbRef.current
                    ? capabilityKey(effectiveSelectedDbRef.current)
                    : null) === databaseKey;
                let ownsPosition = captureTreePositionOwner(store);
                const isCurrent = () => isOwner() && ownsPosition();
                let awaitingCompletionRetry = false;
                setIsPlayingSolution(true);
                try {
                  const result = validateMoveSequence(curPuzzle.fen, curPuzzle.moves);
                  if (!result.success) throw result.error;
                  if (!isCurrent()) return;
                  let state = store.getState();
                  const start = state.headers.start ?? [];
                  if (
                    getBoardState(state.root.fen) !== getBoardState(curPuzzle.fen) ||
                    getResolvedPathLength(state.root, start) !== start.length ||
                    getBoardState(getNodeAtPath(state.root, start).fen) !==
                      getBoardState(curPuzzle.fen)
                  )
                    return;
                  if (curPuzzle.completion === "incomplete") {
                    void changeCompletion(
                      "incorrect",
                      isCurrent,
                      () => {
                        ownsSession = store.getState().capturePuzzleSessionOwner();
                        ownsPosition = captureTreePositionOwner(store);
                        state = store.getState();
                      },
                      { kind: "solution" },
                    );
                    if (
                      store
                        .getState()
                        .puzzleSession?.attempts.find((attempt) => attempt.attemptId === attemptId)
                        ?.puzzle.completion === "incomplete"
                    ) {
                      awaitingCompletionRetry = true;
                      return;
                    }
                  }
                  if (!isCurrent()) return;
                  goToStart();
                  const started = store.getState();
                  if (
                    !isOwner() ||
                    started.root !== state.root ||
                    started.position.length !== start.length ||
                    !started.position.every((index, i) => index === start[i])
                  )
                    return;
                  ownsPosition = captureTreePositionOwner(store, started);
                  for (const move of result.moves) {
                    if (!isCurrent()) return;
                    try {
                      makeMove({ payload: move, mainline: true });
                    } finally {
                      if (isOwner()) ownsPosition = captureTreePositionOwner(store);
                    }
                    await new Promise((r) => setTimeout(r, 500));
                    if (!isCurrent()) return;
                  }
                } catch (error) {
                  if (isCurrent()) notifyUnlessCancelled(commonErrorRef.current, error);
                } finally {
                  if (solutionAbortRef.current === abortController) {
                    if (!awaitingCompletionRetry) solutionAbortRef.current = null;
                    setIsPlayingSolution(false);
                  }
                }
              }}
              disabled={currentPuzzle < 0}
            >
              {t("Puzzle.ViewSolution")}
            </Button>
          </Group>
        </Paper>
      </Portal>
      <Portal target="#bottomRight" style={{ height: "100%" }}>
        <PuzzleSessionHistory
          puzzles={puzzles}
          currentPuzzle={currentPuzzle}
          onSelect={(i) => admitPuzzle(puzzles[i], session.attempts[i].attemptId)}
        />
      </Portal>
    </>
  );
}

export default Puzzles;
