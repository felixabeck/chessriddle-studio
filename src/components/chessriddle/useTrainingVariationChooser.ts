import { useAtomValue } from "jotai";
import { useEffect } from "react";
import { useHotkeys } from "@/hooks/useHotkeys";
import { useStore } from "zustand";
import { useVariationChooserStore } from "@/components/common/TreeStateContext";
import { chooseVariationAtom } from "@/state/atoms";
import { keyMapAtom } from "@/state/keybinds";
import type { TreeStore } from "@/state/store/tree";
import type { TreeNode } from "@/utils/treeReducer";
import type { trainingHotkeyOptions } from "./trainingHotkeys";
import type { LineStep } from "./TrainingTreeParts";

/**
 * The line navigation of the trainings, by keys and buttons: where several moves continue the
 * line, "next" offers them in the board's variation chooser instead of taking the first one.
 * As on the website the choice stops at both ends of the list.
 */
export function useTrainingVariationChooser({
    treeStore,
    scope,
    nextMoves,
    step,
    shortcutOptions,
    enabled = true,
}: {
    treeStore: TreeStore | null;
    /** What the choice belongs to beside the tree's own position; a change closes the chooser. */
    scope: string;
    /** The moves "next" would choose from; empty where it does not step along the line. */
    nextMoves: () => TreeNode[];
    step: (action: LineStep) => void;
    shortcutOptions: ReturnType<typeof trainingHotkeyOptions>;
    enabled?: boolean;
}) {
    const chooser = useVariationChooserStore(treeStore);
    const { choice, open, selectIndex, close } = useStore(chooser);
    const chooseVariation = useAtomValue(chooseVariationAtom);
    const keys = useAtomValue(keyMapAtom);
    useEffect(() => close(), [scope, close]);

    const play = () => {
        if (!choice) return;
        close();
        treeStore?.getState().goToContinuation(choice.selected);
    };
    const onStep = (action: LineStep) => {
        if (choice && action === "next") return play();
        close();
        if (choice && action === "previous") return;
        const moves = action === "next" && chooseVariation ? nextMoves() : [];
        if (moves.length > 1) open(moves);
        else step(action);
    };

    const stepOptions = { ...shortcutOptions, enabled };
    const choiceOptions = { ...shortcutOptions, enabled: choice !== null };
    useHotkeys(keys.PREVIOUS_MOVE.keys, () => onStep("previous"), stepOptions);
    useHotkeys(keys.NEXT_MOVE.keys, () => onStep("next"), stepOptions);
    useHotkeys("arrowup", () => choice && selectIndex(choice.selected - 1), choiceOptions);
    useHotkeys("arrowdown", () => choice && selectIndex(choice.selected + 1), choiceOptions);
    useHotkeys("escape", () => close(), choiceOptions);

    return { chooser, choice, onStep, play };
}
