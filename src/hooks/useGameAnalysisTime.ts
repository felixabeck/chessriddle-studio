import { useAtomValue } from "jotai";
import { useContext, useEffect } from "react";
import { useStore } from "zustand";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { safeFailureContext, warnSafely } from "@/platform/errors";
import { effectiveOwnNamesAtom } from "@/state/atoms";
import { recordGameAnalysis } from "@/state/gameAnalysisTime";
import { matchUserSide } from "@/state/ownGamesIdentity";
import { computeStoredAnalysisKey } from "@/utils/coach/reviewDocuments";

const FINISHED = new Set(["1-0", "0-1", "1/2-1/2"]);
const INPUTS = ["pointerdown", "keydown", "wheel"] as const;

/**
 * Records how long the player works on the game of this board while it is a finished game of their
 * own. Any input in the window counts, so talking to the docked Coach about the game does too; a
 * move stepped to from the second window reaches the board's tree. Another game or chapter in the
 * tab ends the time of the one before. The game's key is taken when the board shows it, so what the
 * player adds to it does not make it another game.
 */
export function useGameAnalysisTime(): void {
    const store = useContext(TreeStateContext)!;
    const ownNames = useAtomValue(effectiveOwnNamesAtom);
    const documentId = useStore(store, (s) => s.documentId);
    const isOwnFinishedGame = useStore(
        store,
        ({ headers }) =>
            FINISHED.has(headers.result) &&
            matchUserSide(headers.white, headers.black, ownNames) !== null,
    );

    useEffect(() => {
        if (!isOwnFinishedGame) return;
        let stop: (() => void) | null = null;
        let left = false;
        const { root, headers } = store.getState();
        const { white, black } = headers;
        computeStoredAnalysisKey(root)
            .then((gameKey) => {
                if (left) return;
                const { input, end } = recordGameAnalysis({ gameKey, white, black });
                const options = { capture: true, passive: true };
                for (const type of INPUTS) window.addEventListener(type, input, options);
                let position = store.getState().position;
                const unsubscribe = store.subscribe((state) => {
                    if (state.position === position) return;
                    position = state.position;
                    input();
                });
                stop = () => {
                    for (const type of INPUTS) window.removeEventListener(type, input, options);
                    unsubscribe();
                    end();
                };
            })
            .catch((error: unknown) =>
                warnSafely(
                    `The time on this game is not recorded: ${safeFailureContext(error).message}`,
                ),
            );
        return () => {
            left = true;
            stop?.();
        };
    }, [store, documentId, isOwnFinishedGame]);
}
