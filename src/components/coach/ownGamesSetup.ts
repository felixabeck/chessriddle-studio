import type { OwnGamesIdentity } from "@/state/ownGamesIdentity";
import type { CatalogGameSource } from "@/utils/coach/gameSources";
import type { Session } from "@/utils/session";

/** The connected accounts as shown on the Coach page, each label once. */
export function accountLabels(sessions: readonly Session[]): string[] {
    const labels: string[] = [];
    const seen = new Set<string>();
    const push = (label: string) => {
        if (!seen.has(label)) {
            seen.add(label);
            labels.push(label);
        }
    };
    for (const session of sessions) {
        if (session.lichess?.username) {
            push(`${session.lichess.username} (Lichess)`);
        }
        if (session.chessCom?.username) {
            push(`${session.chessCom.username} (Chess.com)`);
        }
        if (!session.lichess?.username && !session.chessCom?.username && session.alias) {
            push(session.alias);
        }
    }
    return labels;
}

/**
 * Whether Studio knows nothing yet about which games are the player's: no connected account, no
 * player name, and no game source the reviewer reads (a remembered source whose file is missing
 * does not count). The Coach page shows its first step while this holds, once its sources are listed.
 */
export function isOwnGamesSetupMissing(
    sessions: readonly Session[],
    identity: OwnGamesIdentity,
    sources: readonly CatalogGameSource[],
): boolean {
    const hasAnyName = accountLabels(sessions).length > 0 || identity.names.length > 0;
    const hasAnySource = sources.some((s) => s.active && s.status !== "missing");
    return !hasAnyName && !hasAnySource;
}
