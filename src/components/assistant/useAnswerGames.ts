import { atom, useAtomValue, useStore as useAtomStore } from "jotai";
import { useCallback, useMemo } from "react";
import type { PersonalAnswerGame, PersonalGameLink } from "@/bindings";
import type { ReviewedGameTarget } from "@/components/coach/openReviewedGame";
import { reviewedGameKey, type useOpenReviewedGame } from "@/components/coach/useOpenReviewedGame";
import { tabsAtom } from "@/state/atoms";
import { gameOriginKey } from "@/utils/tabs";
import { rootHalfMoves } from "@/utils/treeReducer";

/** What a game link of an answer opens: the game as stored now, found again after a comment edit. */
export function gameLinkTarget(link: PersonalGameLink): ReviewedGameTarget {
    return {
        sourceId: link.sourceId,
        contentId: link.contentId,
        rowNumberHint: link.rowNumberHint,
        identity: {
            kind: "players",
            players: link.players,
            dateKey: link.dateKey,
            analysisKey: link.analysisKey,
        },
    };
}

/**
 * The tabs an answer's moves and lines opened their games in, by tab, with the origin each tab had
 * then. Only such a tab is known to show the game a link names, so only there a line of that game
 * can be inserted. Lives with the window; entries of closed tabs go with the next open.
 */
const openedAnswerGamesAtom = atom<ReadonlyMap<string, { key: string; origin: string }>>(new Map());

/**
 * The games an answer's moves and lines are from: `shows` tells whether the board of `tab` shows
 * one, `origin` which game that tab holds now, and `open` opens one at a position of its main line
 * through `openGame`.
 */
export function useAnswerGames(
    tab: string | undefined,
    openGame: ReturnType<typeof useOpenReviewedGame>["open"],
) {
    const store = useAtomStore();
    const opened = useAtomValue(openedAnswerGamesAtom);
    const tabs = useAtomValue(tabsAtom);
    const entry = tab === undefined ? undefined : opened.get(tab);
    const gameOrigin = tabs.find((candidate) => candidate.value === tab)?.gameOrigin;
    const origin = gameOrigin && gameOriginKey(gameOrigin);
    const shownKey = entry && origin === entry.origin ? entry.key : null;

    const shows = useCallback(
        (game: PersonalAnswerGame) => shownKey !== null && reviewedGameKey(game.game) === shownKey,
        [shownKey],
    );
    const open = useCallback(
        (game: PersonalAnswerGame, fen: string) => {
            const onShown = (tabId: string) => {
                const openTabs = store.get(tabsAtom);
                const shown = openTabs.find((candidate) => candidate.value === tabId);
                if (!shown) return;
                const kept = [...store.get(openedAnswerGamesAtom)].filter(([id]) =>
                    openTabs.some((candidate) => candidate.value === id),
                );
                store.set(
                    openedAnswerGamesAtom,
                    new Map([
                        ...kept,
                        [
                            tabId,
                            {
                                key: reviewedGameKey(game.game),
                                origin: gameOriginKey(shown.gameOrigin),
                            },
                        ],
                    ]),
                );
            };
            return openGame(
                {
                    ...gameLinkTarget(game.game),
                    landingFen: fen,
                    landingHalfMoves: rootHalfMoves(fen),
                },
                onShown,
            );
        },
        [openGame, store],
    );
    return useMemo(() => ({ shows, origin, open }), [shows, origin, open]);
}
