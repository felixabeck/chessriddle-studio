import { useAtomValue, useSetAtom } from "jotai";
import { useCallback, useContext } from "react";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { boardTurnedFamily } from "@/state/atoms";
import { useOwnerTab, useTabAtom } from "@/state/tabScope";
import { isTreeTab } from "@/utils/tabs";

/**
 * Turns the board around. In a game the orientation is the game's colour and is saved with it;
 * a repertoire's tree tab takes its colour from its games (f-20261212-08), so there the board is
 * only turned for viewing: the tree keeps the repertoire's colour and nothing becomes unsaved.
 */
export function useToggleOrientation(): () => void {
    const store = useContext(TreeStateContext)!;
    const [tab] = useOwnerTab();
    const treeTab = isTreeTab(tab);
    const setTurned = useSetAtom(useTabAtom(boardTurnedFamily));
    return useCallback(() => {
        if (treeTab) {
            setTurned((turned) => !turned);
            return;
        }
        const { headers, root, setHeaders } = store.getState();
        const orientation = headers.orientation === "black" ? "white" : "black";
        setHeaders({ ...headers, fen: root.fen, orientation });
    }, [store, treeTab, setTurned]);
}

/** The side the board shows at the bottom: the tree's colour, turned on a tree tab's view. */
export function useBoardOrientation(colour: "white" | "black"): "white" | "black" {
    const [tab] = useOwnerTab();
    const turned = useAtomValue(useTabAtom(boardTurnedFamily)) && isTreeTab(tab);
    return turned ? (colour === "white" ? "black" : "white") : colour;
}
