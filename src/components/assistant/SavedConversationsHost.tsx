import { useStore } from "jotai";
import { useEffect } from "react";
import { warnSafely } from "@/platform/errors";
import { registerCoachConversationDrain } from "@/state/quitGate";
import { createLazyModuleLoader } from "@/utils/lazyModule";

const loadSavedConversations = createLazyModuleLoader(() => import("@/state/savedConversations"));

/**
 * Keeps the window's Coach conversation saved, mounted by the application shell while the Coach is
 * available: it starts the saver, resumes the most recent saved conversation once at the start of
 * the window, and lets the quit gate wait for the queued saves.
 */
export function SavedConversationsHost() {
  const atoms = useStore();
  useEffect(() => {
    let stopped = false;
    let cleanup = () => {};
    loadSavedConversations()
      .then((saved) => {
        if (stopped) return;
        const stopSaver = saved.startSavedConversationSaver(atoms);
        const unregister = registerCoachConversationDrain(() => saved.drainSavedConversations());
        cleanup = () => {
          stopSaver();
          unregister();
        };
        void saved.resumeNewestAtStart(atoms);
      })
      .catch((cause: unknown) =>
        warnSafely(
          `Saved Coach conversations could not start: ${cause instanceof Error ? cause.message : String(cause)}`,
        ),
      );
    return () => {
      stopped = true;
      cleanup();
    };
  }, [atoms]);
  return null;
}
