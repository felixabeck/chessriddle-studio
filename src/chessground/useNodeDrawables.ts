import { useStore } from "zustand";
import type { TreeStore } from "@/state/store/tree";

export function useNodeDrawables(store: TreeStore) {
    const shapes = useStore(store, (s) => s.currentNode().shapes);
    const onChange = useStore(store, (s) => s.setShapes);
    return { shapes, onChange };
}
