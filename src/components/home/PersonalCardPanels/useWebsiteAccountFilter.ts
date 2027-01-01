import { useAtomValue } from "jotai";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { sessionsAtom } from "@/state/atoms";
import { type AccountSite, playerGroups } from "@/utils/session";
import { ALL_ACCOUNTS, ALL_WEBSITES } from "./overviewStatistics";

/**
 * The Website and Account filters of a statistics panel: what they offer, and which of it is
 * selected. A held website or account that is not offered, as after a change of the player, does
 * not filter: the first website and all accounts apply instead.
 */
export function useWebsiteAccountFilter({
    playerKey,
    allowAll,
    sites: givenSites,
    extraWebsites,
    held,
    onChange,
}: {
    playerKey: string;
    allowAll: boolean;
    /** The sites to offer instead of the account player's, for statistics without a player key. */
    sites?: AccountSite[];
    /** Rating sources offered after the sites, such as the linked official rating; no accounts. */
    extraWebsites?: readonly { value: string; label: string }[];
    held: { website: string | null; account: string | null };
    onChange: (change: { website: string | null; account: string | null }) => void;
}) {
    const { t } = useTranslation();
    const sessions = useAtomValue(sessionsAtom);

    const player = useMemo(
        () => playerGroups(sessions).find(({ key }) => key === playerKey),
        [playerKey, sessions],
    );
    const sites = useMemo(() => givenSites ?? player?.sites ?? [], [givenSites, player]);
    const websites = useMemo(() => {
        const availableWebsites = [];
        if (sites.includes("chesscom")) {
            availableWebsites.push({ value: "Chess.com", label: "Chess.com" });
        }
        if (sites.includes("lichess")) {
            availableWebsites.push({ value: "Lichess", label: "Lichess" });
        }
        if (allowAll) {
            availableWebsites.unshift({
                value: ALL_WEBSITES,
                label: t("Home.Accounts.AllWebsites"),
            });
        }
        availableWebsites.push(...(extraWebsites ?? []));
        return availableWebsites;
    }, [allowAll, sites, t, extraWebsites]);
    const website =
        (websites.find((option) => option.value === held.website) ?? websites[0])?.value ?? null;

    const accounts = useMemo(
        () =>
            [ALL_ACCOUNTS].concat(
                (player?.sessions ?? [])
                    .filter(
                        (s) =>
                            (website === "Chess.com" && s.chessCom?.username) ||
                            (website === "Lichess" && s.lichess?.username),
                    )
                    .map((s) => s.chessCom?.username || s.lichess?.username)
                    .filter(
                        (username): username is string =>
                            username !== undefined && username !== null,
                    ),
            ),
        [player, website],
    );
    // An account belongs to the website it was chosen on.
    const account =
        website === held.website && held.account !== null && accounts.includes(held.account)
            ? held.account
            : ALL_ACCOUNTS;

    return {
        sites,
        websites,
        website,
        accounts,
        account,
        setWebsite: (next: string | null) => onChange({ website: next, account: ALL_ACCOUNTS }),
        setAccount: (next: string | null) => onChange({ website, account: next }),
    };
}
