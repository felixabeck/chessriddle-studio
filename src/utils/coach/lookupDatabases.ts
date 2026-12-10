import type { PersonalLookupInput, ReviewSourceInput } from "@/bindings";
import {
    coachLookupAtom,
    ownGamesIdentityAtom,
    referenceDbAtom,
    sessionsAtom,
} from "@/state/atoms";
import { buildLookupInput } from "@/state/coachLookup";
import { resolveGameSourceCatalog } from "@/utils/coach/gameSources";
import { databaseHandleKey, type DatabaseList, getDatabases } from "@/utils/db";

import type { Atoms } from "@/state/aiTurnController";

/** Most review sources one turn carries; must match `MAX_REVIEW_SOURCES` in `game_note_tools.rs`. */
export const MAX_REVIEW_SOURCES = 64;
/** Must match `MAX_SOURCE_ID_BYTES` in `review_cache.rs`: a longer id is never a review source. */
const MAX_SOURCE_ID_BYTES = 512;
const encoder = new TextEncoder();

function validSourceId(id: string): boolean {
    return (
        id.length > 0 &&
        encoder.encode(id).length <= MAX_SOURCE_ID_BYTES &&
        // The native side refuses an id with a control character (Rust's `char::is_control`).
        !/\p{Cc}/u.test(id)
    );
}

/** What one personal turn knows of the player's databases, from one listing of the Library. */
export type TurnDatabases = {
    lookup: PersonalLookupInput;
    /**
     * The game sources that are ready, by their review source id (area 1): where a reviewed game
     * the Coach writes a note for is read from. Active sources come first; none when the Library
     * could not be listed.
     */
    reviewSources: ReviewSourceInput[];
};

/**
 * The look-up databases of one personal turn (step 18, E), read when the question is sent: the
 * Library's databases the player did not switch off, the reference database and the own-games
 * sources marked. `unavailable` when the Library could not be listed, so the Coach says so
 * instead of "no databases". The same catalog pass gives the ready review sources (area 1).
 */
export async function loadTurnDatabases(
    atoms: Pick<Atoms, "get">,
    listDatabases: () => Promise<DatabaseList> = () => getDatabases(),
): Promise<TurnDatabases> {
    let list: DatabaseList;
    try {
        list = await listDatabases();
    } catch {
        return { lookup: { kind: "unavailable" }, reviewSources: [] };
    }
    const catalog = resolveGameSourceCatalog({
        collectionsSupported: list.collections !== undefined,
        collections: list.collections ?? [],
        databases: list.databases,
        unread: list.unread,
        sessions: atoms.get(sessionsAtom),
        identity: atoms.get(ownGamesIdentityAtom),
    });
    const ownGames = new Set(
        catalog.flatMap((source) =>
            source.active && source.database ? [databaseHandleKey(source.database)] : [],
        ),
    );
    const reviewSources = [...catalog]
        .sort((a, b) => Number(b.active) - Number(a.active))
        .flatMap((source) =>
            source.status === "ready" && source.database && validSourceId(source.sourceId)
                ? [{ sourceId: source.sourceId, database: source.database }]
                : [],
        )
        .slice(0, MAX_REVIEW_SOURCES);
    return {
        lookup: buildLookupInput(
            list.databases,
            atoms.get(coachLookupAtom),
            atoms.get(referenceDbAtom),
            ownGames,
        ),
        reviewSources,
    };
}
