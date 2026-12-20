import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PlayerGameInfo } from "@/bindings";
import type { PlayerTimeControl } from "@/utils/timeControl";
import { hasUnstatedTimeControl } from "./overviewStatistics";
import { timeControlOptions } from "./timeControlOptions";

/**
 * The Time control filter of a statistics panel: what it offers for the chosen website and
 * account, and which of it is ticked. Nothing ticked means every game.
 */
export function useTimeControlFilter(
    info: Pick<PlayerGameInfo, "site_stats_data">,
    website: string | null,
    account: string | null,
) {
    const { t } = useTranslation();
    const [ticked, setTicked] = useState<readonly PlayerTimeControl[]>([]);
    const offerNotStated = useMemo(
        () => hasUnstatedTimeControl(info, website, account),
        [info, website, account],
    );
    const options = timeControlOptions(website, offerNotStated, t);
    // A tick another website offered does not filter where it cannot be seen or taken back.
    const selected = options.map(({ value }) => value).filter((value) => ticked.includes(value));
    return { options, selected, setSelected: setTicked };
}
