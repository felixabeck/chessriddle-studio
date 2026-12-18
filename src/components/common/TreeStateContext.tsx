import { createContext, useContext, useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { createTreeStore, getOrCreateTreeStore, type TreeStore } from "@/state/store/tree";
import {
  createVariationChooserStore,
  subscribeVariationChooser,
  type VariationChooserStore,
} from "@/state/store/variationChooser";
import type { TreeState } from "@/utils/treeReducer";

export const TreeStateContext = createContext<TreeStore | null>(null);
export const VariationChooserContext = createContext<VariationChooserStore | null>(null);

export function useVariationChooser() {
  const store = useContext(VariationChooserContext)!;
  return useStore(store);
}

/** A variation chooser for `tree`, closed whenever the tree leaves the position it was opened at. */
export function useVariationChooserStore(tree: TreeStore | null): VariationChooserStore {
  const [chooser] = useState(createVariationChooserStore);
  useEffect(() => {
    if (!tree) return;
    const unsubscribe = subscribeVariationChooser(tree, chooser);
    return () => {
      unsubscribe();
      chooser.getState().close();
    };
  }, [tree, chooser]);
  return chooser;
}

export function TreeStateProvider({
  id,
  treeKey,
  initial,
  store: externalStore,
  children,
}: {
  id?: string;
  treeKey?: string;
  initial?: TreeState;
  store?: TreeStore;
  children: React.ReactNode;
}) {
  const storeRef = useRef<TreeStore | null>(null);
  if (storeRef.current === null && !externalStore) {
    storeRef.current = id
      ? getOrCreateTreeStore(id, initial, treeKey)
      : createTreeStore(undefined, initial);
  }
  const store = externalStore ?? storeRef.current!;
  const chooser = useVariationChooserStore(store);

  return (
    <TreeStateContext.Provider value={store}>
      <VariationChooserContext.Provider value={chooser}>
        {children}
      </VariationChooserContext.Provider>
    </TreeStateContext.Provider>
  );
}
