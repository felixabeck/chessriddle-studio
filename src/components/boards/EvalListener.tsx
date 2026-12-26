import { useTabAtom, useOwnerTabId } from "@/state/tabScope";
import { tauriSubscriptions } from "@/platform/tauri";
import { errorUnlessCancelled } from "@/platform/errors";
import equal from "fast-deep-equal";
import { getDefaultStore, useAtom, useAtomValue } from "jotai";
import {
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
} from "react";
import { useTranslation } from "react-i18next";
import { match } from "ts-pattern";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { engineScoreKeyAt } from "@/utils/engineScores";
import type { BestMoves, BestMovesPayload, EngineOptions, GoMode } from "@/bindings";
import { engineFileFailureMessage } from "@/components/engines/engineFileFailure";
import { notifyListenerError, notifyUnlessCancelled } from "@/components/files/notifyError";
import { remoteFailureMessage } from "@/components/files/remoteHttpGuidance";
import {
  activeTabAtom,
  BOARD_ANIMATION_DURATION_MS,
  boardAnimationSpeedAtom,
  closingTabsAtom,
  threatFamily,
  engineMovesFamily,
  engineTerminalFamily,
  engineRetryFamily,
  engineProgressFamily,
  enginesAtom,
  tabEngineSettingsFamily,
  tabsAtom,
  type AnalysisTerminal,
} from "@/state/atoms";
import { shownLine } from "@/state/store/shownTree";
import { getBestMoves as chessdbGetBestMoves } from "@/utils/chessdb/api";
import { analysisSearch } from "@/utils/analysisSearch";
import { AnalysisLineMemory } from "@/utils/analysisLineMemory";
import {
  engineIdentity,
  engineLineContext,
} from "@/components/panels/analysis/analysisLineContext";
import { createLiveEngineScoreAtom } from "@/components/panels/analysis/engineLines";
import { normalizeEngineOptions } from "@/components/engines/engineOptions";
import {
  type Engine,
  type LocalEngine,
  getBestMoves as localGetBestMoves,
  prepareEngineSearch,
  releaseEngineSearch,
  stopEngine,
} from "@/utils/engines";
import { getBestMoves as lichessGetBestMoves } from "@/utils/lichess/api";
import { useTauriListener } from "@/platform/useTauriListener";
import { TreeStateContext } from "../common/TreeStateContext";

type SearchAttempt = {
  fingerprint: string;
  engineIdentity: string;
  tab: string;
  nativeOwner: NativeSearchOwner | null;
  predecessorOwner: NativeSearchOwner | null;
  cancelled: boolean;
  hasLines: boolean;
  failed: boolean;
  dispatched: boolean;
  /** While stepping quickly the search waits until this time (`performance.now()`). */
  searchFrom: number;
  /** Lines wait until this time, so no re-render interrupts the piece's movement. */
  publishFrom: number;
  /** The newest lines waiting for `publishFrom`. */
  held: { timer: number; publish: () => void } | null;
  /** Ends the wait for `searchFrom`: when it is over, or early for a stale attempt. */
  endWait: (() => void) | null;
};

/** Two steps closer together than this are quick stepping. */
const QUICK_STEP_MS = 500;
/** How long the position must stay on the board after a quick step before its search starts. */
const STEP_SETTLE_MS = 200;

/** Shows the lines still waiting for the piece: once it has landed, or before a failure. */
function publishHeld(attempt: SearchAttempt) {
  const { held } = attempt;
  if (!held) return;
  window.clearTimeout(held.timer);
  attempt.held = null;
  held.publish();
}

/** Drops what an attempt still has scheduled; the caller has made it stale. */
function clearSchedule(attempt: SearchAttempt | null) {
  if (!attempt) return;
  if (attempt.held) window.clearTimeout(attempt.held.timer);
  attempt.held = null;
  attempt.endWait?.();
}

function waitForSearchTime(attempt: SearchAttempt): Promise<void> | null {
  const delay = attempt.searchFrom - performance.now();
  if (attempt.cancelled || delay <= 0) return null;
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => attempt.endWait?.(), delay);
    attempt.endWait = () => {
      window.clearTimeout(timer);
      attempt.endWait = null;
      resolve();
    };
  });
}

type NativeSearchOwner = {
  engine: LocalEngine;
  tab: string;
  generation: string;
  stopPromise: Promise<boolean> | null;
  releasePromise: Promise<void> | null;
};

function stopNativeOwner(
  owner: NativeSearchOwner,
  onError: (error: unknown) => void,
): Promise<boolean> {
  owner.stopPromise ??= stopEngine(owner.engine, owner.tab, owner.generation).catch((error) => {
    // O1 guarantees the failed stop left no actor serving this generation.
    // Memoize a terminal non-retained outcome so it cannot poison successors.
    onError(error);
    return false;
  });
  return owner.stopPromise;
}

function releaseNativeOwner(
  owner: NativeSearchOwner,
  onError: (error: unknown) => void,
): Promise<void> {
  owner.releasePromise ??= releaseEngineSearch(owner.engine, owner.tab, owner.generation).catch(
    (error) => {
      onError(error);
    },
  );
  return owner.releasePromise;
}

function EvalListener() {
  const [engines] = useAtom(enginesAtom);
  const threat = useAtomValue(useTabAtom(threatFamily));
  const store = useContext(TreeStateContext)!;
  const fen = useStore(store, (s) => s.root.fen);

  const moves = useStore(
    store,
    useShallow((s) => shownLine(s)),
  );

  const { position, searchingFen, searchingMoves, key } = useMemo(
    () => analysisSearch(fen, moves, threat),
    [fen, moves, threat],
  );
  const isGameOver = position?.isEnd() ?? false;
  const stepKey = `${fen}:${moves.join()}`;

  const tabId = useOwnerTabId();
  // The one writer of the tree store's engine scores. It follows the engines' live score for this
  // position, so the score belongs to the first engine in list order that has lines, whatever
  // its type, and changes hands when that engine is reordered, disabled or outpaced. The write
  // is bound to the position the score was read for, never to when the effect happens to run.
  const liveScore = useAtomValue(
    useMemo(() => createLiveEngineScoreAtom(tabId, fen, moves), [tabId, fen, moves]),
  ).source?.score;
  useEffect(() => {
    if (!liveScore) return;
    const state = store.getState();
    if (state.root.fen !== fen || !equal(shownLine(state), moves)) return;
    const known = state.engineScores?.[engineScoreKeyAt(state.root, state.position)];
    if (equal(known, liveScore)) return;
    state.setEngineScore(liveScore);
  }, [liveScore, store, fen, moves]);

  return (engines ?? [])
    .filter((e) => e.loaded)
    .map((e) => (
      <EngineListener
        key={e.id}
        engine={e}
        isGameOver={isGameOver}
        searchingFen={searchingFen}
        searchingMoves={searchingMoves}
        searchedKey={key}
        stepKey={stepKey}
      />
    ));
}

function EngineListener({
  engine,
  isGameOver,
  searchingFen,
  searchingMoves,
  searchedKey,
  stepKey,
}: {
  engine: Engine;
  isGameOver: boolean;
  searchingFen: string | null;
  searchingMoves: string[] | null;
  searchedKey: string | null;
  /** The position on the board; unlike `searchedKey` it does not change with threat mode. */
  stepKey: string;
}) {
  const { t } = useTranslation();
  const ownerTabId = useOwnerTabId();

  const [, setProgress] = useAtom(engineProgressFamily({ engine: engine.id, tab: ownerTabId }));

  const [, setEngineVariation] = useAtom(engineMovesFamily({ engine: engine.id, tab: ownerTabId }));
  const [, setTerminal] = useAtom(engineTerminalFamily({ engine: engine.id, tab: ownerTabId }));
  const [retry, setRetry] = useAtom(engineRetryFamily({ engine: engine.id, tab: ownerTabId }));
  const [settings] = useAtom(
    tabEngineSettingsFamily({
      engineId: engine.id,
      tab: ownerTabId,
    }),
  );
  const settingsFingerprint = JSON.stringify(settings);
  const lineContext = engineLineContext(settings, engine);
  const activeAttempt = useRef<SearchAttempt | null>(null);
  const lastStep = useRef<{ key: string; at: number } | null>(null);
  // A preparation does not yet own the previous warm actor. Retain its exact
  // owner until a later stop confirms which search the actor actually served.
  const retainedOwner = useRef<NativeSearchOwner | null>(null);
  const transitionRunning = useRef(false);
  const pendingTransition = useRef<(() => Promise<void>) | null>(null);
  const translation = useRef(t);
  translation.current = t;
  const notifyFailure = useCallback(
    (error: unknown) => notifyUnlessCancelled(translation.current("Common.Error"), error),
    [],
  );
  const [closeRevision, advanceCloseRevision] = useReducer((revision: number) => revision + 1, 0);
  const mounted = useRef(false);
  const enabled = useRef(settings.enabled);
  const gameOver = useRef(isGameOver);
  enabled.current = settings.enabled;
  gameOver.current = isGameOver;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      setTerminal(null);
      setRetry(0);
      const attempt = activeAttempt.current;
      clearSchedule(attempt);
      for (const owner of new Set([
        attempt?.nativeOwner,
        attempt?.predecessorOwner,
        retainedOwner.current,
      ])) {
        if (!owner) continue;
        void releaseNativeOwner(owner, notifyFailure);
      }
    };
  }, [notifyFailure, setTerminal, setRetry]);
  useEffect(() => {
    const jotaiStore = getDefaultStore();
    const tab = ownerTabId;
    let wasClosing = jotaiStore.get(closingTabsAtom).has(tab);
    return jotaiStore.sub(closingTabsAtom, () => {
      const isClosing = jotaiStore.get(closingTabsAtom).has(tab);
      if (isClosing && !wasClosing) {
        const attempt = activeAttempt.current;
        if (attempt?.tab === tab) {
          attempt.cancelled = true;
          clearSchedule(attempt);
        }
        setProgress(0);
        setTerminal(null);
      } else if (!isClosing && wasClosing) {
        advanceCloseRevision();
      }
      wasClosing = isClosing;
    });
  }, [ownerTabId, setProgress, setTerminal]);
  const requestFingerprint = JSON.stringify({
    tab: ownerTabId,
    closeRevision,
    fen: searchingFen,
    moves: searchingMoves,
    settings: settingsFingerprint,
    engine: engineIdentity(engine),
    searchedKey,
    retry,
  });
  const currentFingerprint = useRef(requestFingerprint);
  currentFingerprint.current = requestFingerprint;
  const isCurrentAttempt = useCallback((attempt: SearchAttempt) => {
    const jotaiStore = getDefaultStore();
    return (
      mounted.current &&
      activeAttempt.current === attempt &&
      !attempt.cancelled &&
      !attempt.failed &&
      currentFingerprint.current === attempt.fingerprint &&
      enabled.current &&
      !gameOver.current &&
      !jotaiStore.get(closingTabsAtom).has(attempt.tab) &&
      jotaiStore.get(tabsAtom).some((candidate) => candidate.value === attempt.tab) &&
      // Read the engine list itself rather than trusting this component's
      // mount: an engine unloaded while its search was pending is committed
      // to the store before the passive unmount cleanup clears `mounted`.
      (jotaiStore.get(enginesAtom) ?? []).some(
        (candidate) => candidate.loaded && engineIdentity(candidate) === attempt.engineIdentity,
      )
    );
  }, []);
  /** Publishes at once, or when the piece has landed; newer lines replace the ones still waiting. */
  const publishLines = useCallback(
    (attempt: SearchAttempt, publish: () => void) => {
      attempt.hasLines = true;
      if (attempt.held) {
        attempt.held.publish = publish;
        return;
      }
      const delay = attempt.publishFrom - performance.now();
      if (delay <= 0) {
        publish();
        return;
      }
      const timer = window.setTimeout(() => {
        if (isCurrentAttempt(attempt)) publishHeld(attempt);
        // Stale: the lines belong to a search that no longer counts.
        else attempt.held = null;
      }, delay);
      attempt.held = { timer, publish };
    },
    [isCurrentAttempt],
  );
  const onBestMoves = useCallback(
    ({ payload }: { payload: BestMovesPayload }) => {
      const ev = payload.bestLines;
      if (
        searchedKey !== null &&
        payload.engine === engine.id &&
        payload.tab === ownerTabId &&
        payload.fen === searchingFen &&
        equal(payload.moves, searchingMoves) &&
        activeAttempt.current?.nativeOwner?.generation === payload.generation &&
        activeAttempt.current !== null &&
        isCurrentAttempt(activeAttempt.current) &&
        ev.length > 0 &&
        ev.every(
          (line) =>
            line && line.score && Array.isArray(line.uciMoves) && Array.isArray(line.sanMoves),
        )
      ) {
        const attempt = activeAttempt.current;
        publishLines(attempt, () => {
          setTerminal(null);
          startTransition(() => {
            setEngineVariation((prev) => {
              const newMap = new AnalysisLineMemory(prev);
              newMap.remember(searchedKey, ev, attempt);
              return newMap;
            });
            setProgress(payload.progress);
          });
        });
      }
    },
    [
      ownerTabId,
      searchingFen,
      searchingMoves,
      engine.id,
      setEngineVariation,
      setTerminal,
      setProgress,
      searchedKey,
      isCurrentAttempt,
      publishLines,
    ],
  );
  const subscribeBestMoves = useCallback(
    (listener: (event: { payload: BestMovesPayload }) => void) =>
      tauriSubscriptions.bestMoves(listener),
    [],
  );
  useTauriListener(subscribeBestMoves, onBestMoves, { onError: notifyListenerError });

  const getBestMoves = useMemo(
    () =>
      match(engine.type)
        .with(
          "local",
          () => (tab: string, goMode: GoMode, options: EngineOptions, generation: string) =>
            localGetBestMoves(engine as LocalEngine, tab, goMode, options, generation),
        )
        .with(
          "chessdb",
          () =>
            (
              tab: string,
              goMode: GoMode,
              options: EngineOptions,
              _generation: string,
              onRanked: (lines: BestMoves[]) => void,
            ) =>
              chessdbGetBestMoves(tab, goMode, options, onRanked),
        )
        .with(
          "lichess",
          () => (tab: string, goMode: GoMode, options: EngineOptions) =>
            lichessGetBestMoves(tab, goMode, options),
        )
        .exhaustive(),
    [engine],
  );

  useEffect(() => {
    const previous = activeAttempt.current;
    if (previous?.fingerprint === requestFingerprint && !previous.cancelled) return;
    if (previous) previous.cancelled = true;
    clearSchedule(previous);
    const now = performance.now();
    const stepBefore = lastStep.current;
    const stepped = stepBefore !== null && stepBefore.key !== stepKey;
    if (stepBefore?.key !== stepKey) {
      // Opening the board is no step, so the first step after it is never a quick one.
      lastStep.current = { key: stepKey, at: stepBefore ? now : Number.NEGATIVE_INFINITY };
    }
    const quick = stepped && now - stepBefore.at < QUICK_STEP_MS;
    const speed = getDefaultStore().get(boardAnimationSpeedAtom);
    const movementMs = speed === "off" ? 0 : BOARD_ANIMATION_DURATION_MS[speed];
    const attempt: SearchAttempt = {
      fingerprint: requestFingerprint,
      engineIdentity: engineIdentity(engine),
      tab: ownerTabId,
      nativeOwner: null,
      predecessorOwner: previous?.nativeOwner ?? previous?.predecessorOwner ?? null,
      cancelled: false,
      hasLines: false,
      failed: false,
      dispatched: false,
      searchFrom: quick ? now + STEP_SETTLE_MS : now,
      publishFrom: stepped ? now + movementMs : (previous?.publishFrom ?? now),
      held: null,
      endWait: null,
    };
    activeAttempt.current = attempt;
    setTerminal(null);
    if (
      !settings.enabled ||
      previous?.tab !== ownerTabId ||
      previous?.engineIdentity !== attempt.engineIdentity
    ) {
      for (const owner of new Set([attempt.predecessorOwner, retainedOwner.current])) {
        if (!owner) continue;
        void releaseNativeOwner(owner, notifyFailure);
      }
    }
    setEngineVariation((prev) => {
      // The same memory again: a step must not re-render every reader of the lines.
      if (prev instanceof AnalysisLineMemory && prev.context === lineContext) return prev;
      const empty = new AnalysisLineMemory();
      empty.context = lineContext;
      return empty;
    });
    setProgress(0);
  }, [
    ownerTabId,
    engine,
    requestFingerprint,
    setEngineVariation,
    setTerminal,
    setProgress,
    settings.enabled,
    settingsFingerprint,
    lineContext,
    notifyFailure,
    stepKey,
  ]);

  useEffect(() => {
    const attempt = activeAttempt.current;
    if (!attempt || attempt.fingerprint !== requestFingerprint || attempt.dispatched) return;
    attempt.dispatched = true;
    const terminalIdentity = (key: string) => ({
      searchedKey: key,
      context: lineContext,
      fingerprint: attempt.fingerprint,
      engineIdentity: attempt.engineIdentity,
      generation: attempt.nativeOwner?.generation ?? null,
      retry,
    });
    const finishWithoutLines = (
      type: Exclude<AnalysisTerminal["type"], "failed"> = "completed-without-lines",
    ) => {
      if (searchedKey !== null && isCurrentAttempt(attempt) && !attempt.hasLines) {
        setTerminal({ ...terminalIdentity(searchedKey), type });
        if (engine.type !== "local") setProgress(100);
      }
    };
    const failAttempt = (error: unknown) => {
      if (searchedKey === null || !isCurrentAttempt(attempt)) return;
      const failure = errorUnlessCancelled(error);
      if (!failure || failure.category === "cancelled") return;
      // The lines found before the failure stay on screen, dimmed beside it.
      publishHeld(attempt);
      attempt.failed = true;
      setTerminal({
        ...terminalIdentity(searchedKey),
        type: "failed",
        snapshot: failure.engineFailure,
        message:
          engine.type === "local"
            ? (engineFileFailureMessage(t, failure) ?? failure.message)
            : (remoteFailureMessage(failure, t) ?? t("Common.RemoteRequest.UnusableAnswer")),
        programUnavailable: failure.engineProgramUnavailable,
        cleanupFailed: failure.backendCategory === "operation-and-cleanup",
      });
      setProgress(0);
      // The panel shows an online engine's failure and Retry; offline, every step would add a notice.
      if (engine.type === "local") notifyUnlessCancelled(t("Common.Error"), error);
    };
    const runSearch = async () => {
      // A local engine has one native search slot per tab.  Cancelling it on
      // every identity change gives FEN/settings/go-mode changes a real
      // cancellation boundary instead of merely hiding stale UI results.
      if (attempt.predecessorOwner) {
        if (attempt.predecessorOwner.releasePromise) {
          await attempt.predecessorOwner.releasePromise;
        } else if (await stopNativeOwner(attempt.predecessorOwner, notifyFailure)) {
          retainedOwner.current = attempt.predecessorOwner;
        }
        attempt.predecessorOwner = null;
      }
      // Absence is a lifecycle boundary too. Retire the predecessor above,
      // without reserving a generation or submitting a local or remote request.
      if (searchingFen === null || searchingMoves === null || searchedKey === null) return;
      // The predecessor is stopped at once, but a position passed while stepping quickly is not
      // searched: starting an engine and showing its first lines would make the steps stutter.
      const wait = waitForSearchTime(attempt);
      if (wait) await wait;
      if (engine.type === "local") {
        if (!isCurrentAttempt(attempt)) return;
        let nativeGeneration: string;
        try {
          nativeGeneration = await prepareEngineSearch(engine, ownerTabId);
        } catch (error) {
          failAttempt(error);
          return;
        }
        if (!isCurrentAttempt(attempt)) {
          try {
            const jotaiStore = getDefaultStore();
            const ownerDisappeared =
              !mounted.current ||
              !enabled.current ||
              jotaiStore.get(activeTabAtom) !== ownerTabId ||
              !(jotaiStore.get(enginesAtom) ?? []).some(
                (candidate) =>
                  candidate.loaded && engineIdentity(candidate) === attempt.engineIdentity,
              );
            if (ownerDisappeared) await releaseEngineSearch(engine, ownerTabId, nativeGeneration);
            else await stopEngine(engine, ownerTabId, nativeGeneration);
          } catch (error) {
            notifyUnlessCancelled(t("Common.Error"), error);
          }
          return;
        }
        attempt.nativeOwner = {
          engine,
          tab: ownerTabId,
          generation: nativeGeneration,
          stopPromise: null,
          releasePromise: null,
        };
      }
      if (!isCurrentAttempt(attempt)) return;

      const options = normalizeEngineOptions(settings.settings ?? []);
      // The command lives for the whole search. Only stop and preparation
      // occupy the transition slot; new navigation must be able to stop it.
      void getBestMoves(
        ownerTabId,
        settings.go,
        { moves: searchingMoves, fen: searchingFen, extraOptions: options },
        attempt.nativeOwner?.generation ?? "",
        (ranked) => {
          if (ranked.length === 0 || !isCurrentAttempt(attempt)) return;
          publishLines(attempt, () => {
            setTerminal(null);
            // Lines remembered for this position are complete; these are one move long. The
            // progress stays open until the complete ones arrive.
            setEngineVariation((prev) => {
              if (prev.has(searchedKey)) return prev;
              const newMap = new AnalysisLineMemory(prev);
              newMap.remember(searchedKey, ranked, attempt);
              return newMap;
            });
          });
        },
      )
        .then((result) => {
          if (result && !Array.isArray(result)) {
            finishWithoutLines(result.type);
            return;
          }
          if (
            isCurrentAttempt(attempt) &&
            result &&
            result[1].length > 0 &&
            result[1].every((line) => line && line.score && Array.isArray(line.uciMoves))
          ) {
            const [progress, bestMoves] = result;
            publishLines(attempt, () => {
              setTerminal(null);
              setEngineVariation((prev) => {
                const newMap = new AnalysisLineMemory(prev);
                newMap.remember(searchedKey, bestMoves, attempt);
                return newMap;
              });
              setProgress(progress);
            });
          }
          finishWithoutLines();
        })
        .catch(failAttempt);
    };
    // Each queued transition handles terminal failures for its own captured attempt.
    pendingTransition.current = () => runSearch().catch(failAttempt);
    if (transitionRunning.current) return;
    transitionRunning.current = true;
    const drain = async () => {
      try {
        while (pendingTransition.current) {
          const next = pendingTransition.current;
          pendingTransition.current = null;
          await next();
        }
      } finally {
        transitionRunning.current = false;
      }
    };
    void drain();
  }, [
    settings.enabled,
    settingsFingerprint,
    settings.go,
    settings.settings,
    searchingFen,
    searchingMoves,
    isGameOver,
    ownerTabId,
    getBestMoves,
    setEngineVariation,
    setTerminal,
    setProgress,
    engine,
    requestFingerprint,
    isCurrentAttempt,
    t,
    notifyFailure,
    searchedKey,
    lineContext,
    retry,
    publishLines,
  ]);
  return null;
}

export default EvalListener;
