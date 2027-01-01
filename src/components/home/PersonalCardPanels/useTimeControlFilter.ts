import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { PlayerGameInfo } from "@/bindings";
import type { PlayerTimeControl } from "@/utils/timeControl";
import { hasUnstatedTimeControl } from "./overviewStatistics";
import { timeControlOptions } from "./timeControlOptions";

/**
 * The Time control filter of a statistics panel: what it offers for the chosen website and
 * account, and which of the `held` ones applies. Nothing ticked means every game.
 */
export function useTimeControlFilter(
    info: Pick<PlayerGameInfo, "site_stats_data">,
    website: string | null,
    account: string | null,
    held: readonly PlayerTimeControl[],
    onChange: (timeControls: PlayerTimeControl[]) => void,
) {
    const { t } = useTranslation();
    const offerNotStated = useMemo(
        () => hasUnstatedTimeControl(info, website, account),
        [info, website, account],
    );
    const options = timeControlOptions(website, offerNotStated, t);
    // A tick another website offered does not filter where it cannot be seen or taken back.
    const selected = options.map(({ value }) => value).filter((value) => held.includes(value));
    return { options, selected, setSelected: onChange };
}
