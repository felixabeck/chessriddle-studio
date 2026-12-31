import type { DailyStatsData } from "@/bindings";
import type { RatingKind, RatingSystem } from "@/components/home/ratingSystems";
import { onlinePlatformOfSite } from "@/utils/onlineSite";
import { getTimeControl, type PlayerTimeControl } from "@/utils/timeControl";
import { websiteOf } from "./overviewStatistics";
import { EVERY_TIME_CONTROL, TIME_CONTROL_LABEL_KEYS } from "./timeControlOptions";

/** A scale whose ratings can be compared with each other; scales are listed by group, then position. */
export type RatingScale = RatingKind & { group: string; position: number };

/** The scales one statistics row's ratings belong to; none leaves them out of every rating figure. */
export type RatingScalesOf = (
    site: string,
    row: Pick<DailyStatsData, "time_control" | "event_classes" | "online">,
) => readonly RatingScale[];

/**
 * The name of the website a `Site` header points to: an address without its page, else as stored;
 * empty when it names none.
 */
function websiteName(site: string): string {
    const platform = onlinePlatformOfSite(site);
    if (platform) return websiteOf(platform);
    if (site.trim() === "?") return "";
    return site
        .trim()
        .replace(/^https?:\/\/(?:www\.)?/i, "")
        .replace(/\/.*$/, "");
}

/**
 * Online games: one scale per website and time control. The time control is the one the Time
 * control filter knows the game by, so that one choice there leaves one scale of a website. A game that states no time control takes
 * the speeds its event's name names.
 */
export const websiteRatingScales: RatingScalesOf = (site, row) => {
    const website = websiteName(site);
    const stated = getTimeControl(site, row.time_control);
    const timeControls: readonly PlayerTimeControl[] =
        stated === "not_stated" && row.event_classes.length > 0 ? row.event_classes : [stated];
    return timeControls.map((timeControl) => ({
        id: `${website}\n${timeControl}`,
        label: (t) =>
            `${website || t("Databases.OpeningTree.Online")} · ${t(TIME_CONTROL_LABEL_KEYS[timeControl])}`,
        group: website,
        position: EVERY_TIME_CONTROL.indexOf(timeControl),
    }));
};

/**
 * Games over the board: the rating system's kinds, as in the Ratings tab. Online games among them
 * are rated on other scales, so they belong to none.
 */
export function officialRatingScales(
    system: Pick<RatingSystem, "kinds" | "kindsForGame">,
): RatingScalesOf {
    return (_site, row) => {
        if (row.online) return [];
        const played = system.kindsForGame(row.time_control, row.event_classes);
        return system.kinds.flatMap((kind, position) =>
            played.includes(kind.id) ? [{ ...kind, group: "", position }] : [],
        );
    };
}
