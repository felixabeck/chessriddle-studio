import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import useSWR, { unstable_serialize, useSWRConfig } from "swr";
import useSWRImmutable from "swr/immutable";
import type { NormalizedGame } from "@/bindings";
import { inlineFailureMessage } from "@/components/files/notifyError";
import { useNativeRequestOwner } from "@/hooks/useNativeRequestOwner";
import type { ExplorerOnlineSource } from "@/state/atoms";
import type { Opening } from "@/utils/db";
import {
    convertToNormalized,
    getLichessGames,
    getMasterGames,
    type PositionData,
    type PositionGames,
} from "@/utils/lichess/api";
import type { LichessGamesOptions, MasterGamesOptions } from "@/utils/lichess/explorer";

/** An explorer answer's statistics and the games it lists, top games first, each once. */
export function onlineOpening(data: PositionData) {
    const seen = new Set<string>();
    const listedGames = [...(data.topGames ?? []), ...(data.recentGames ?? [])].filter((game) => {
        if (seen.has(game.id)) return false;
        seen.add(game.id);
        return true;
    });
    return {
        openings: data.moves.map((move) => ({
            move: move.san,
            white: move.white,
            black: move.black,
            draw: move.draws,
        })),
        total: { move: "", white: data.white, black: data.black, draw: data.draws },
        listedGames,
        unfinished: data.unfinished === true,
    };
}

type OnlineExplorerRequest = {
    type: ExplorerOnlineSource;
    options: LichessGamesOptions | MasterGamesOptions;
    fen: string;
    handle: string;
};

export type OnlineExplorerResult = {
    /** What was asked, or null when nothing is. */
    request: OnlineExplorerRequest | null;
    openings: Opening[];
    total: Opening | undefined;
    /** The games the answer lists; `useExplorerGames` loads them. */
    listedGames: PositionGames;
    /** Lichess was still collecting the player's games when it answered. */
    unfinished: boolean;
    loading: boolean;
    /** Why there is no answer. */
    error: string | undefined;
    /** Why asking again for the shown unfinished answer failed. */
    refreshError: string | undefined;
};

/**
 * One Lichess column's statistics. Identified by its source, stored filter options, position and
 * account handle, so an answer reaches only the position it was asked for; one that arrives after
 * the position was left is kept for the return. A return to an unfinished answer asks once more and
 * shows the old one meanwhile. There is no request without a signed-in account, and a failed
 * request is not retried by itself.
 */
export function useOnlineExplorer(
    source: ExplorerOnlineSource,
    fen: string,
    options: LichessGamesOptions | MasterGamesOptions,
    handle: string | undefined,
    enabled: boolean,
): OnlineExplorerResult {
    const { t } = useTranslation();
    const key: OnlineExplorerRequest | null =
        enabled && handle ? { type: source, options, fen, handle } : null;
    const { cache } = useSWRConfig();
    // SWR reads `revalidateIfStale` only when the hook arrives at a key, so an unfinished answer
    // that comes in while its position is shown does not ask again.
    const kept: ReturnType<typeof onlineOpening> | undefined = cache.get(
        unstable_serialize(key),
    )?.data;
    const { data, isLoading, error } = useSWR(
        key,
        async () =>
            onlineOpening(
                source === "lch_all"
                    ? await getLichessGames(fen, options as LichessGamesOptions, handle!)
                    : await getMasterGames(fen, options as MasterGamesOptions, handle!),
            ),
        {
            shouldRetryOnError: false,
            revalidateOnFocus: false,
            revalidateOnReconnect: false,
            revalidateIfStale: kept?.unfinished === true,
        },
    );
    const failure = inlineFailureMessage(error, undefined, t("Board.Database.ExplorerLoadError"));
    return {
        request: key,
        openings: data?.openings ?? [],
        total: data?.total,
        listedGames: data?.listedGames ?? [],
        unfinished: data?.unfinished ?? false,
        loading: Boolean(key) && isLoading,
        error: data ? undefined : failure,
        refreshError: data ? failure : undefined,
    };
}

const NO_GAMES: NormalizedGame[] = [];

/**
 * Loads the games an explorer answer lists, one after another, in the listed order. Only a games
 * table on screen mounts this. Unmounting it or listing other games stops the chain after the
 * game being loaded. The games belong to their explorer request and its list, so a game that
 * failed is asked for again at the next position that lists it, and an unfinished answer that was
 * asked again loads its new list.
 */
export function useExplorerGames({
    request,
    listedGames,
}: Pick<OnlineExplorerResult, "request" | "listedGames">) {
    const { t } = useTranslation();
    const key =
        request && listedGames.length > 0
            ? ({
                  type: "lichess-explorer-games",
                  request,
                  games: listedGames.map((game) => game.id),
              } as const)
            : null;
    const owner = useNativeRequestOwner(key);
    const { data, isLoading, error, mutate } = useSWRImmutable(
        key,
        () => owner!.run((signal) => convertToNormalized(listedGames, { signal })),
        { shouldRetryOnError: false },
    );
    const message = inlineFailureMessage(error, undefined, t("Board.Database.ExplorerLoadError"));
    // A table that returns while its stopped chain is still ending joins that chain and receives
    // its cancellation, so it has to ask again.
    const joinedCancelled = data === undefined && error !== undefined && message === undefined;
    useEffect(() => {
        if (joinedCancelled) void mutate();
    }, [joinedCancelled, mutate]);
    return {
        games: data?.games ?? NO_GAMES,
        failures: data?.failures ?? [],
        loading: key !== null && (isLoading || joinedCancelled),
        error: message,
    };
}
