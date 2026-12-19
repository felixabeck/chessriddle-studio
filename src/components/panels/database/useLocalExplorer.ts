import { useId } from "react";
import type { NormalizedGame, PositionStats } from "@/bindings";
import { useTranslation } from "react-i18next";
import { unstable_serialize } from "swr";
import { inlineFailureMessage } from "@/components/files/notifyError";
import { useNativeRequestOwner } from "@/hooks/useNativeRequestOwner";
import { useSameSubjectSWR } from "@/hooks/useSameSubjectSWR";
import { useDatabaseContentRevision } from "@/state/linkedCollections";
import { type LocalOptions, searchPosition } from "@/utils/db";
import { dateOrderKey } from "@/utils/pgnDate";
import { mergePositionStats } from "@/utils/repertoire";

export async function fetchLocalOpening(
    options: LocalOptions,
    progressId: string,
    signal?: AbortSignal,
) {
    if (!options.path) throw Error("Missing reference database");
    const [openings, games] = await searchPosition(options, progressId, signal);
    return {
        openings: openings.sort(
            (a, b) =>
                b.white + b.draw + b.black + b.unknown - (a.white + a.draw + a.black + a.unknown),
        ),
        games,
    };
}

/** The native sample cap of one position search (`MAX_SAMPLES`), kept for a merged result. */
export const MAX_SAMPLE_GAMES = 500;

export type SourcedGame<S> = { source: S; game: NormalizedGame };

/**
 * Unites the position results of several databases into one: moves are summed by SAN, sample
 * games stay tied to the source they came from. One part is returned in its native order.
 */
export function mergeLocalOpenings<S>(
    parts: readonly { source: S; openings: PositionStats[]; games: NormalizedGame[] }[],
): { openings: PositionStats[]; games: SourcedGame<S>[] } {
    const games = parts.flatMap(({ source, games }) => games.map((game) => ({ source, game })));
    if (parts.length <= 1) return { openings: parts[0]?.openings ?? [], games };
    const total = (row: PositionStats) => row.white + row.draw + row.black + row.unknown;
    return {
        openings: mergePositionStats(parts.map(({ openings }) => openings)).sort(
            (a, b) => total(b) - total(a),
        ),
        games: games
            .map((entry) => ({ entry, key: dateOrderKey(entry.game.date) }))
            .sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : 0))
            .slice(0, MAX_SAMPLE_GAMES)
            .map(({ entry }) => entry),
    };
}

export type LocalExplorerResult = {
    openings: PositionStats[];
    games: NormalizedGame[];
    loading: boolean;
    error: string | undefined;
    progressId: string;
};

export function useLocalExplorer(
    options: LocalOptions,
    enabled: boolean,
    progressId?: string,
): LocalExplorerResult {
    const fallbackId = useId();
    const id = progressId ?? `local-explorer:${fallbackId}`;
    const { t } = useTranslation();
    const { revision, unavailable } = useDatabaseContentRevision(options.path);
    const dbType = { type: "local", options } as const;
    const active = enabled && !!options.path;
    const key = active && !unavailable && revision ? ([dbType, ...revision] as const) : null;
    const owner = useNativeRequestOwner(key);
    const { data, isLoading, error } = useSameSubjectSWR(
        key,
        // Another position or filter loads anew; only changed games leave the result in place.
        active ? unstable_serialize(dbType) : "",
        () => owner!.run((signal) => fetchLocalOpening(options, id, signal)),
    );
    const failure =
        active && unavailable
            ? t("Collections.Unavailable", {
                  defaultValue:
                      "The search index is unavailable. Retry, or select the collection's source file again.",
              })
            : inlineFailureMessage(error, "database", t("Databases.LoadError.Title"));
    const result = failure === undefined ? data : undefined;
    return {
        openings: result?.openings ?? [],
        games: result?.games ?? [],
        loading: !result && (isLoading || (active && !unavailable && revision === null)),
        error: failure,
        progressId: id,
    };
}
