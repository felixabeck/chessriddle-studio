import { type PlayerTimeControl, TIME_CLASS_NAME_KEYS } from "@/utils/timeControl";

/** Every category a site's games can have, in display order. */
const LICHESS: readonly PlayerTimeControl[] = [
    "ultra_bullet",
    "bullet",
    "blitz",
    "rapid",
    "classical",
    "correspondence",
];
const CHESSCOM: readonly PlayerTimeControl[] = ["bullet", "blitz", "rapid", "daily"];
const EVERY_SITE: readonly PlayerTimeControl[] = [...LICHESS, "daily"];
/** Every category there is, in display order. */
export const EVERY_TIME_CONTROL: readonly PlayerTimeControl[] = [...EVERY_SITE, "not_stated"];

export const TIME_CONTROL_LABEL_KEYS: Record<PlayerTimeControl, string> = {
    ...TIME_CLASS_NAME_KEYS,
    ultra_bullet: "TimeControl.UltraBullet",
    correspondence: "TimeControl.Correspondence",
    daily: "TimeControl.Daily",
    not_stated: "TimeControl.NotStated",
};

/**
 * The time controls the Website filter's choice offers; "Not stated" only where the player has
 * such games.
 */
export function timeControlOptions(
    website: string | null,
    offerNotStated: boolean,
    t: (key: string) => string,
): { value: PlayerTimeControl; label: string }[] {
    const categories =
        website === "Chess.com" ? CHESSCOM : website === "Lichess" ? LICHESS : EVERY_SITE;
    return [...categories, ...(offerNotStated ? (["not_stated"] as const) : [])].map((value) => ({
        value,
        label: t(TIME_CONTROL_LABEL_KEYS[value]),
    }));
}
