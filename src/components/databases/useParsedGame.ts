import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { type Cache, unstable_serialize, useSWRConfig } from "swr";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { useNativeRequestOwner } from "@/hooks/useNativeRequestOwner";
import { parsePGN } from "@/utils/chess";
import { LruCache } from "@/utils/lruCache";
import type { TreeState } from "@/utils/treeReducer";

/** A parsed game takes about 40 KB; this many keep switching between recent games immediate. */
export const PARSED_GAME_CACHE_CAPACITY = 20;

// Not in the SWR cache itself, which never drops an entry nor the PGN text in its key.
const parsedGamesByCache = new WeakMap<Cache, LruCache<string, TreeState>>();

function parsedGamesFor(cache: Cache) {
    let games = parsedGamesByCache.get(cache);
    if (!games) {
        games = new LruCache(PARSED_GAME_CACHE_CAPACITY);
        parsedGamesByCache.set(cache, games);
    }
    return games;
}

/**
 * The parsed game for a PGN and initial FEN, or undefined until it is parsed. Previews of the same
 * game share one request. The caller's own game stays while it is shown, also once the cache has
 * dropped it.
 */
export function useParsedGame(pgn: string, fen: string | undefined): TreeState | undefined {
    const { t } = useTranslation();
    const { cache } = useSWRConfig();
    const games = parsedGamesFor(cache);
    const requestKey = [pgn, fen] as const;
    const identity = unstable_serialize(requestKey);
    const run = useNativeRequestOwner(requestKey)!.run;

    const [shown, setShown] = useState(() => ({ identity, game: games.get(identity) }));
    if (shown.identity !== identity) setShown({ identity, game: games.get(identity) });
    const game = shown.identity === identity ? shown.game : undefined;

    useEffect(() => {
        if (game) return;
        let current = true;
        run(async (signal) => {
            try {
                const parsed = await parsePGN(pgn, fen, { signal });
                if (!signal.aborted) games.set(identity, parsed);
                return parsed;
            } catch (error) {
                if (!signal.aborted) notifyUnlessCancelled(t("Common.Error"), error);
                throw error;
            }
        }).then(
            (parsed) => {
                if (current) setShown({ identity, game: parsed });
            },
            // A failure is reported by the request itself; a cancelled request stays silent.
            () => {},
        );
        return () => {
            current = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- a new `t` must not repeat a failed parse
    }, [fen, game, games, identity, pgn, run]);

    return game;
}
