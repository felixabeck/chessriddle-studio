import { notifications } from "@mantine/notifications";
import type { TFunction } from "i18next";
import { useAtom } from "jotai";
import { useContext, useEffect } from "react";
import { useTranslation } from "react-i18next";
import type { StoreApi } from "zustand";
import { focusLandingFamily, tabPreparationViewFamily } from "@/state/atoms";
import type { TreeStoreState } from "@/state/store/tree";
import { useTabAtom } from "@/state/tabScope";
import { locateBoardState } from "@/utils/treeReducer";
import { TreeStateContext } from "../common/TreeStateContext";
import { useNotationFocus } from "./useNotationFocus";

/**
 * Finds a one-shot landing's position in the shown tree and hands its path to `land`, or shows a
 * notice when the position is no longer in the chapter. Never changes the tree.
 */
function landAtPosition(
  store: StoreApi<TreeStoreState>,
  landing: { path: number[]; boardState: string },
  t: TFunction,
  land: (position: number[]) => void,
) {
  const found = locateBoardState(store.getState().root, landing.path, landing.boardState);
  if (found) {
    land(found.position);
  } else {
    notifications.show({
      color: "warning",
      message: t("Databases.Preparation.PositionGone", {
        defaultValue: "This position is no longer in the chapter.",
      }),
    });
  }
}

/**
 * Consumes a one-shot preparation landing once the chapter's tree is shown in `BoardAnalysis`:
 * moves the cursor to the located position.
 */
export function PreparationLandingConsumer() {
  const { t } = useTranslation();
  const [view, setView] = useAtom(useTabAtom(tabPreparationViewFamily));
  const store = useContext(TreeStateContext)!;
  const landing = view?.landing ?? null;

  useEffect(() => {
    if (!landing) return;
    landAtPosition(store, landing, t, (position) => store.getState().goToMove(position));
    setView((current) => (current ? { ...current, landing: null } : current));
  }, [landing, setView, store, t]);

  return null;
}

/**
 * Consumes a one-shot focus landing once the tab's board is shown, also when the tab was not
 * mounted at the time of the request: moves the cursor to the position, then focuses the notation
 * there, in that order.
 */
export function FocusLandingConsumer() {
  const { t } = useTranslation();
  const [landing, setLanding] = useAtom(useTabAtom(focusLandingFamily));
  const store = useContext(TreeStateContext)!;
  const { focusAt } = useNotationFocus();

  useEffect(() => {
    if (!landing) return;
    landAtPosition(store, landing, t, focusAt);
    setLanding(null);
  }, [focusAt, landing, setLanding, store, t]);

  return null;
}
