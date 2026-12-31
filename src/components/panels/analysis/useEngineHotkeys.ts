import type { Move } from "chessops";
import { parseUci } from "chessops";
import { useAtomValue, useStore as useAtomStore } from "jotai";
import type { StoreApi } from "zustand";
import { useHotkeyList } from "@/hooks/useHotkeys";
import { enginesAtom, tabEngineSettingsFamily, threatFamily } from "@/state/atoms";
import { keyMapAtom } from "@/state/keybinds";
import { shownLine } from "@/state/store/shownTree";
import type { TreeStoreState } from "@/state/store/tree";
import { positionFromFen } from "@/utils/chessops";
import { pressesFocusedControl, withKeyboardOwnership } from "@/utils/keyboardOwnership";
import { readEngineLines } from "./engineLines";

/**
 * The shortcuts of a board whose engines run in `tabId`: play the best move of the first engine in
 * panel order that has current lines, and switch threat mode. A press that does nothing keeps its
 * native default, and so does one that presses a control reached with the keyboard.
 */
export function useEngineHotkeys({
    tabId,
    treeStore,
    canPlay = true,
    playMove,
    ignoreEventWhen,
}: {
    tabId: string;
    treeStore: StoreApi<TreeStoreState>;
    /** False while the board takes no engine move; threat mode can still be switched. */
    canPlay?: boolean;
    playMove: (move: Move) => void;
    /** The surface's own reasons to leave a press of either key alone. */
    ignoreEventWhen?: (event: KeyboardEvent) => boolean;
}) {
    const atoms = useAtomStore();
    const keyMap = useAtomValue(keyMapAtom);
    const isIgnored = (event: KeyboardEvent) =>
        event.defaultPrevented ||
        pressesFocusedControl(event) ||
        (ignoreEventWhen?.(event) ?? false);
    useHotkeyList(
        withKeyboardOwnership([
            [
                keyMap.PLAY_BEST_ENGINE_MOVE.keys,
                (event) => {
                    if (isIgnored(event)) return;
                    if (!canPlay || atoms.get(threatFamily(tabId))) return;
                    const state = treeStore.getState();
                    const moves = shownLine(state);
                    for (const engine of atoms.get(enginesAtom) ?? []) {
                        const lines = readEngineLines(
                            atoms.get,
                            tabId,
                            engine,
                            state.root.fen,
                            moves,
                            false,
                        ).actionable;
                        const uci = lines?.find((line) => line.multipv === 1)?.uciMoves[0];
                        if (!uci) continue;
                        const move = parseUci(uci);
                        const [position] = positionFromFen(state.currentNode().fen);
                        if (!move || !position?.isLegal(move)) return;
                        event.preventDefault();
                        playMove(move);
                        return;
                    }
                },
                { preventDefault: false },
            ],
            [
                keyMap.TOGGLE_THREAT_MODE.keys,
                (event) => {
                    if (isIgnored(event)) return;
                    const threat = atoms.get(threatFamily(tabId));
                    const enabled = (atoms.get(enginesAtom) ?? []).some(
                        (engine) =>
                            engine.loaded &&
                            atoms.get(tabEngineSettingsFamily({ tab: tabId, engineId: engine.id }))
                                .enabled,
                    );
                    if (!threat && !enabled) return;
                    atoms.set(threatFamily(tabId), !threat);
                    event.preventDefault();
                },
                { preventDefault: false },
            ],
        ]),
    );
}
