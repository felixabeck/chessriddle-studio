import type {
    BackgroundReviewNameSuggestion,
    BackgroundReviewSourceStatus,
} from "@/state/atoms/backgroundReviewState";
import { MAX_OWN_NAME_LENGTH, normalizeOwnName } from "@/state/ownGamesIdentity";

/** Distinct player names one tally holds. Once it is full, only names already in it keep counting. */
export const MAX_TALLIED_NAMES = 512;
/** A name is suggested only when it appears in at least this many unmatched games of a source. */
export const SUGGESTION_MIN_GAMES = 3;
/** A name is suggested only when it appears in at least this share of a source's unmatched games. */
export const SUGGESTION_MIN_SHARE = 0.5;
/** Names the unmatched-games warning offers to add at once. */
export const MAX_OFFERED_SUGGESTIONS = 2;

/**
 * Counts the games of one source in which neither player carries one of the user's names, and
 * per player name the number of those games the name appears in. Both spellings of a name
 * ("Last, First" and "First Last") count as one, shown in the spelling seen first.
 */
export class UnmatchedNameTally {
    private readonly names = new Map<string, BackgroundReviewNameSuggestion>();
    private unmatchedGames = 0;

    get games(): number {
        return this.unmatchedGames;
    }

    addGame(white: string | null | undefined, black: string | null | undefined): void {
        this.unmatchedGames += 1;
        const whiteKey = this.count(white, null);
        this.count(black, whiteKey);
    }

    /**
     * The one name that appears in most of the unmatched games: in at least
     * `SUGGESTION_MIN_GAMES` of them and at least `SUGGESTION_MIN_SHARE` of them, and in more of
     * them than any other name. A personal database names its owner; a reference database names
     * nobody.
     */
    suggestion(): BackgroundReviewNameSuggestion | null {
        let top: BackgroundReviewNameSuggestion | null = null;
        let tied = false;
        for (const entry of this.names.values()) {
            if (top === null || entry.games > top.games) {
                top = entry;
                tied = false;
            } else if (entry.games === top.games) {
                tied = true;
            }
        }
        if (top === null || tied) return null;
        if (top.games < SUGGESTION_MIN_GAMES) return null;
        if (top.games < this.unmatchedGames * SUGGESTION_MIN_SHARE) return null;
        return { ...top };
    }

    /** Counts a name once per game; `countedKey` is the key the game's other player counted under. */
    private count(rawName: string | null | undefined, countedKey: string | null): string | null {
        const key = normalizeOwnName(rawName);
        if (key === null || key === countedKey) return null;
        const entry = this.names.get(key);
        if (entry) {
            entry.games += 1;
            return key;
        }
        // A name the user could not add by typing it is never offered.
        const name = (rawName ?? "").trim();
        if (name.length > MAX_OWN_NAME_LENGTH || this.names.size >= MAX_TALLIED_NAMES) return null;
        this.names.set(key, { name, games: 1 });
        return key;
    }
}

/**
 * The names the unmatched-games warning offers: the suggestions of all sources, one per player,
 * without the names the user already has, the most frequent first, at most
 * `MAX_OFFERED_SUGGESTIONS`.
 */
export function collectNameSuggestions(
    sourceStatuses: Readonly<Record<string, BackgroundReviewSourceStatus>>,
    ownNames: ReadonlySet<string>,
): BackgroundReviewNameSuggestion[] {
    const byKey = new Map<string, BackgroundReviewNameSuggestion>();
    for (const status of Object.values(sourceStatuses)) {
        if (status.kind !== "ok" || !status.nameSuggestion) continue;
        const key = normalizeOwnName(status.nameSuggestion.name);
        if (key === null || ownNames.has(key)) continue;
        const known = byKey.get(key);
        byKey.set(key, {
            name: known?.name ?? status.nameSuggestion.name,
            games: (known?.games ?? 0) + status.nameSuggestion.games,
        });
    }
    return [...byKey.values()].sort((a, b) => b.games - a.games).slice(0, MAX_OFFERED_SUGGESTIONS);
}
