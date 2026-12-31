import type { TFunction } from "i18next";
import { atom, getDefaultStore, useAtomValue } from "jotai";
import { useMemo } from "react";
import { gameStateFamily, pendingGameStartFamily } from "@/state/atoms";
import { tauri } from "@/platform/tauri";
import { normalizeError } from "@/platform/errors";
import { prepareTreeForStorage } from "@/state/store/tabStorage";
import { parseMainLineLegalGame } from "@/utils/chess";
import { positionFromFen } from "@/utils/chessops";
import type { Tab } from "@/utils/tabs";
import { defaultTree, getGameName, type TreeState } from "@/utils/treeReducer";

type JotaiStore = ReturnType<typeof getDefaultStore>;

/** A game read from the clipboard, validated and ready to be stored as a tab's tree. */
export type PastedGame = {
    tree: TreeState;
    /** The tab name, from `pastedGameName`. */
    name: string;
    /** How many games the clipboard held; only the first is pasted. */
    gameCount: number;
    /** A sideline holds a move that cannot be played or read; not all of it is in the tree. */
    shortened: boolean;
};

export type PasteRead = { kind: "game"; game: PastedGame } | { kind: "refused"; message: string };

/** The tab name of a pasted game: the players or the event, else "Analysis Board". */
export function pastedGameName(headers: TreeState["headers"], t: TFunction): string {
    const name = getGameName(headers);
    return name === "Unknown" ? t("Home.Card.AnalysisBoard.Title") : name;
}

/**
 * Reads the clipboard natively and turns it into a storable tree, or a translated reason why
 * not. Never throws for a clipboard that holds no usable game; a failed native call still rejects.
 */
export async function readPastedGame(t: TFunction): Promise<PasteRead> {
    const outcome = await tauri.readClipboardGame();
    let tree: TreeState;
    let gameCount = 1;
    let shortened = false;
    switch (outcome.kind) {
        case "empty":
            return { kind: "refused", message: t("Board.Paste.Empty") };
        case "tooLarge":
            return { kind: "refused", message: t("Board.Paste.TooLarge") };
        case "unavailable":
            return { kind: "refused", message: t("Board.Paste.Unavailable") };
        case "notChess":
            return { kind: "refused", message: t("Board.Paste.NotChess") };
        case "fen": {
            const [position] = positionFromFen(outcome.fen);
            if (!position) return { kind: "refused", message: t("Board.Paste.NotChess") };
            tree = defaultTree(outcome.fen);
            break;
        }
        case "pgn": {
            const parsed = parseMainLineLegalGame(outcome.tokens);
            if (!parsed) return { kind: "refused", message: t("Board.Paste.IllegalMove") };
            tree = parsed.tree;
            shortened = parsed.shortened;
            gameCount = outcome.gameCount;
            break;
        }
    }
    try {
        tree = prepareTreeForStorage(tree);
    } catch (error) {
        return { kind: "refused", message: normalizeError(error).message };
    }
    return {
        kind: "game",
        game: {
            tree,
            name: pastedGameName(tree.headers, t),
            gameCount,
            shortened,
        },
    };
}

/** A play tab's game is running or starting: the one rule for refusing a paste from it. */
function gameInProgress(
    type: Tab["type"],
    state: "settingUp" | "playing" | "gameOver",
    pendingStart: Promise<void> | null,
): boolean {
    return type === "play" && (state === "playing" || pendingStart !== null);
}

/**
 * Whether a play tab has a game running or starting; pasting from it is then refused. A paste
 * opens the game in a new analysis tab. The refusal dates from when leaving a play tab ended its
 * game, which a tab switch no longer does; it stays until it is decided otherwise.
 */
export function isGameInProgress(
    tab: Pick<Tab, "type" | "value">,
    store: JotaiStore = getDefaultStore(),
): boolean {
    return gameInProgress(
        tab.type,
        store.get(gameStateFamily(tab.value)),
        store.get(pendingGameStartFamily(tab.value)),
    );
}

/** `isGameInProgress` as a subscription, for a control that is disabled meanwhile. */
export function useGameInProgress(tab: Pick<Tab, "type" | "value"> | undefined): boolean {
    const type = tab?.type;
    const tabId = tab?.value;
    // Derived, so the pending start is read as a value: subscribing to the promise itself would
    // suspend the board's controls while a game starts.
    const inProgress = useMemo(
        () =>
            atom((get) =>
                type === undefined || tabId === undefined
                    ? false
                    : gameInProgress(
                          type,
                          get(gameStateFamily(tabId)),
                          get(pendingGameStartFamily(tabId)),
                      ),
            ),
        [type, tabId],
    );
    return useAtomValue(inProgress);
}
