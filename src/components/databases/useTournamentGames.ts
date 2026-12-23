import { useEffect, useMemo, useRef } from "react";
import type {
    CrossTableGame,
    DatabaseHandle,
    GameListQuery,
    GameSort,
    NormalizedGame,
    SortDirection,
} from "@/bindings";
import { useNativeRequestOwner } from "@/hooks/useNativeRequestOwner";
import { useSameSubjectSWR } from "@/hooks/useSameSubjectSWR";
import { failureUnlessCancelled } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import type { ListDisplayMode } from "@/state/store/database";
import { query_games } from "@/utils/db";
import { capabilityKey } from "@/utils/pathCapabilities";
import { useDatabaseListQuery } from "./useDatabaseListQuery";

const NO_GAMES: CrossTableGame[] = [];

/**
 * One tournament's games as its card lists them: a page, or in "All" mode the chunks loaded so
 * far. Nothing is read while the list is not `shown`.
 *
 * While a write's re-read runs, the rows on screen stay, in "All" mode until as many are loaded
 * again, so the list keeps its scroll position.
 */
export function useTournamentGameList({
    file,
    tournamentId,
    mode,
    page,
    pageSize,
    sort,
    direction,
    content,
    shown,
}: {
    file: DatabaseHandle;
    tournamentId: number;
    mode: ListDisplayMode;
    page: number;
    pageSize: number;
    sort: GameSort;
    direction: SortDirection;
    /** Names the database's current content; `null` while that is unknown. */
    content: string | null;
    shown: boolean;
}) {
    const query = useMemo<GameListQuery>(
        () => ({
            tournamentId,
            blanksLast: true,
            options: { sort, direction, page, pageSize, skipCount: false },
        }),
        [direction, page, pageSize, sort, tournamentId],
    );
    const list = useDatabaseListQuery<NormalizedGame, GameListQuery>({
        kind: "tournament-games",
        file,
        query,
        mode,
        revision: content ?? "",
        enabled: shown && content !== null,
        fetchPage: query_games,
    });

    const source = `${capabilityKey(file)}:${tournamentId}`;
    const view = [source, mode, page, pageSize, sort, direction].join(":");
    const last = useRef<{
        source: string;
        view: string;
        records: NormalizedGame[];
        total: number | undefined;
    } | null>(null);
    const lastOfView = last.current?.view === view ? last.current : null;

    const { error, hasData, hasMore, isValidating, loadMore } = list;
    const loadedCount = list.records.length;
    const catchingUp =
        error === undefined &&
        hasData &&
        hasMore &&
        lastOfView !== null &&
        loadedCount < lastOfView.records.length;
    const loadMoreRef = useRef(loadMore);
    loadMoreRef.current = loadMore;
    // One chunk per loaded length: a cancelled chunk is not asked for again in a loop.
    useEffect(() => {
        if (catchingUp && !isValidating) loadMoreRef.current();
    }, [catchingUp, isValidating, loadedCount]);

    /** The rows are the current content's. */
    const settled = error === undefined && hasData && !catchingUp;
    const kept = settled || error !== undefined ? null : lastOfView;
    const records = kept?.records ?? list.records;
    const count = list.count ?? undefined;
    let total = count;
    if (kept) total = kept.total;
    // Another page or order of the same games: their number is known before the page arrives.
    else if (!hasData && error === undefined && last.current?.source === source)
        total = last.current.total;

    useEffect(() => {
        if (settled) last.current = { source, view, records: list.records, total: count };
    }, [count, list.records, settled, source, view]);

    return { list, settled, records, total };
}

/**
 * Every game of one tournament without its moves, for the cross table; read only while that is
 * `shown`. The last games stay while a write's re-read runs.
 */
export function useCrossTableGames({
    file,
    tournamentId,
    content,
    shown,
}: {
    file: DatabaseHandle;
    tournamentId: number;
    /** Names the database's current content; `null` while that is unknown. */
    content: string | null;
    shown: boolean;
}): { games: CrossTableGame[]; isLoading: boolean; error: unknown } {
    const requestKey =
        shown && content !== null
            ? (["tournament-cross-table", file, tournamentId, content] as const)
            : null;
    const owner = useNativeRequestOwner(requestKey);
    const { data, error, isLoading } = useSameSubjectSWR(
        requestKey,
        `${capabilityKey(file)}:${tournamentId}`,
        ([, database, id]) =>
            owner!.run((signal) => tauri.getTournamentCrossTableGames(database, id, { signal })),
    );
    const failure = failureUnlessCancelled(error);
    return { games: failure ? NO_GAMES : (data ?? NO_GAMES), isLoading, error: failure };
}
