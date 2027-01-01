import { useState } from "react";
import type { PlayerTimeControl } from "@/utils/timeControl";
import { ALL_ACCOUNTS, ALL_WEBSITES, type OverviewFilters } from "./overviewStatistics";

/**
 * The website, account and time controls chosen in Overview or Openings. The card holds them,
 * because a tab is destroyed when it is left. A panel applies only what it offers itself.
 */
export function useOverviewFilters() {
    const [filters, setFilters] = useState<OverviewFilters>({
        website: ALL_WEBSITES,
        account: ALL_ACCOUNTS,
        timeControls: [],
    });
    return {
        filters,
        onFiltersChange: (change: Partial<OverviewFilters>) =>
            setFilters((held) => ({ ...held, ...change })),
    };
}

export type OverviewFiltersProps = ReturnType<typeof useOverviewFilters>;

/** One website's one time control, because a rating curve shows one scale. */
export type RatingsFilters = {
    website: string | null;
    account: string | null;
    timeControl: PlayerTimeControl;
};

/**
 * The Ratings tab's own choice for `player`; `null` until the user has chosen, and again for
 * another player, whose curve has a start of its own.
 */
export function useRatingsFilters(player: string | undefined) {
    const [held, setHeld] = useState<{
        player: string | undefined;
        filters: RatingsFilters;
    } | null>(null);
    return {
        chosen: held && held.player === player ? held.filters : null,
        onChoose: (filters: RatingsFilters) => setHeld({ player, filters }),
    };
}

export type RatingsFiltersProps = ReturnType<typeof useRatingsFilters>;
