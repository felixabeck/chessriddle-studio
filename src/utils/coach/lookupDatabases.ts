import type { PersonalLookupInput } from "@/bindings";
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

/**
 * The look-up databases of one personal turn (step 18, E), read when the question is sent: the
 * Library's databases the player did not switch off, the reference database and the own-games
 * sources marked. `unavailable` when the Library could not be listed, so the Coach says so
 * instead of "no databases".
 */
export async function loadLookupInput(
    atoms: Pick<Atoms, "get">,
    listDatabases: () => Promise<DatabaseList> = () => getDatabases(),
): Promise<PersonalLookupInput> {
    let list: DatabaseList;
    try {
        list = await listDatabases();
    } catch {
        return { kind: "unavailable" };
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
    return buildLookupInput(
        list.databases,
        atoms.get(coachLookupAtom),
        atoms.get(referenceDbAtom),
        ownGames,
    );
}
