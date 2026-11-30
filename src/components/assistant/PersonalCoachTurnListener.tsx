import { useLazyTurnListener } from "@/components/panels/coach/useLazyTurnListener";
import { createLazyModuleLoader } from "@/utils/lazyModule";
import { tauriSubscriptions } from "@/platform/tauri";

const loadPersonalCoachTurns = createLazyModuleLoader(() => import("@/state/personalCoachTurns"));

/**
 * The one subscription to personal Coach turn events, mounted by the application shell while
 * the Coach is available. Running turns continue across page switches, dock closes and mode changes.
 */
export function PersonalCoachTurnListener() {
  useLazyTurnListener({
    subscribe: tauriSubscriptions.personalTurn,
    load: loadPersonalCoachTurns,
    apply: (turns, atoms, payload) => turns.applyPersonalTurnEvent(atoms, payload),
    errorLabel: "Personal Coach turn event failed",
  });
  return null;
}
