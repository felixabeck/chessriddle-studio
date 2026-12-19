import type { useStore as useJotaiStore } from "jotai";
import { useEffect } from "react";
import { warnSafely } from "@/platform/errors";
import {
  activeUserReportsAtom,
  backgroundReviewPausedAtom,
  backgroundReviewSettingsAtom,
  backgroundReviewStateAtom,
  backgroundReviewTriggerAtom,
  derivePreStartBackgroundReviewPhase,
  enginesAtom,
  reviewRequestsAtom,
} from "@/state/atoms";
import { BACKGROUND_REVIEW_STARTUP_DELAY_MS } from "@/state/backgroundReviewSettings";

export type BackgroundReviewerLoader = () => Promise<{
  startProductionBackgroundReviewer: (
    store: ReturnType<typeof useJotaiStore>,
    startupDelayMs?: number,
  ) => () => void;
}>;

const defaultBackgroundReviewerLoader: BackgroundReviewerLoader = () =>
  import("@/utils/coach/backgroundReviewer");

/**
 * Mounted once in the root layout. Synchronously keeps `backgroundReviewStateAtom` truthful
 * (`off`, `paused`, `noEngine`, `waitingForUserReport`, `notStarted`, or `startFailed`) before the
 * background reviewer chunk loads, starts the driver immediately when `backgroundReviewTriggerAtom`
 * is bumped (e.g. opening `/coach`), and otherwise loads it after `startupDelayMs`.
 */
export function BackgroundReviewHost({
  jotaiStore,
  startupDelayMs = BACKGROUND_REVIEW_STARTUP_DELAY_MS,
  loadDriver = defaultBackgroundReviewerLoader,
}: {
  jotaiStore: ReturnType<typeof useJotaiStore>;
  startupDelayMs?: number;
  loadDriver?: BackgroundReviewerLoader;
}) {
  useEffect(() => {
    let cancelled = false;
    let driverOwned = false;
    let loadingStarted = false;
    let startFailed = false;
    let dispose: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const syncPreStartState = () => {
      if (cancelled || driverOwned) return;
      const settings = jotaiStore.get(backgroundReviewSettingsAtom);
      const paused = jotaiStore.get(backgroundReviewPausedAtom);
      const engines = jotaiStore.get(enginesAtom) ?? [];
      const activeUserReports = jotaiStore.get(activeUserReportsAtom);
      const hasRequests = jotaiStore.get(reviewRequestsAtom).length > 0;
      const hasLocalEngine = engines.some((engine) => engine.type === "local");
      const phase =
        startFailed && (settings.enabled || hasRequests)
          ? "startFailed"
          : derivePreStartBackgroundReviewPhase({
              enabled: settings.enabled,
              hasRequests,
              paused,
              hasLocalEngine,
              activeUserReports,
            });
      const current = jotaiStore.get(backgroundReviewStateAtom);
      if (current.phase !== phase || current.currentGame !== null) {
        jotaiStore.set(backgroundReviewStateAtom, {
          ...current,
          phase,
          currentGame: null,
        });
      }
    };

    const startDriverNow = () => {
      if (cancelled || loadingStarted) return;
      loadingStarted = true;
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      void loadDriver()
        .then(({ startProductionBackgroundReviewer }) => {
          if (cancelled) return;
          dispose = startProductionBackgroundReviewer(jotaiStore, 0);
          driverOwned = true;
        })
        .catch((cause: unknown) => {
          if (cancelled) return;
          driverOwned = false;
          startFailed = true;
          warnSafely(`background reviewer failed to load: ${String(cause)}`);
          syncPreStartState();
        });
    };

    syncPreStartState();

    const unsubs = [
      jotaiStore.sub(backgroundReviewSettingsAtom, syncPreStartState),
      jotaiStore.sub(backgroundReviewPausedAtom, syncPreStartState),
      jotaiStore.sub(enginesAtom, syncPreStartState),
      jotaiStore.sub(activeUserReportsAtom, syncPreStartState),
      jotaiStore.sub(reviewRequestsAtom, syncPreStartState),
      jotaiStore.sub(backgroundReviewTriggerAtom, () => {
        if (!loadingStarted) {
          startDriverNow();
        }
      }),
    ];

    timer = window.setTimeout(startDriverNow, startupDelayMs);

    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
      for (const unsub of unsubs) unsub();
      dispose?.();
    };
  }, [jotaiStore, loadDriver, startupDelayMs]);
  return null;
}
