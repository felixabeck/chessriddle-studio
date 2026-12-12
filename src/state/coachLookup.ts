import { z } from "zod";
import type { DatabaseHandle, LookupDatabaseInput, PersonalLookupInput } from "@/bindings";
import { opponentLinkIdOfFile } from "@/state/opponentLinks";
import { validSourceId } from "@/state/ownGamesIdentity";
import { databaseHandleKey, type ManagedDatabaseInfo } from "@/utils/db";

export const COACH_LOOKUP_STORAGE_KEY = "coach-lookup-off";
/** Most sources the player can switch off; one more is refused, never made room for. */
export const MAX_LOOKUP_OFF = 256;
/** Most databases one turn carries; must match `MAX_LOOKUP_DATABASES` in `personal_databases.rs`. */
export const MAX_LOOKUP_DATABASES = 64;
/** Must match `MAX_LOOKUP_TITLE_CHARS` in `personal_databases.rs`. */
const MAX_LOOKUP_TITLE_CHARS = 120;
const MAX_SOURCE_TEXT = 512;

/**
 * Which database a look-up switch belongs to, stable across restarts and refreshes (step 18, E):
 * a standalone database by its file name, a linked collection by its id, an opponent's online
 * database by its link (its file name changes with every refresh).
 */
export type LookupSource =
    | { kind: "database"; fileName: string }
    | { kind: "collection"; id: string }
    | { kind: "opponent"; linkId: string };

/**
 * The databases the player switched off for the Coach's look-ups. `unreadable` marks a stored
 * value that did not validate: then every look-up is off until the player resets it.
 */
export type CoachLookupPreference = { off: LookupSource[]; unreadable?: true };

export const DEFAULT_COACH_LOOKUP: CoachLookupPreference = { off: [] };
export const UNREADABLE_COACH_LOOKUP: CoachLookupPreference = { off: [], unreadable: true };

const text = z.string().trim().min(1).max(MAX_SOURCE_TEXT);
const lookupSourceSchema: z.ZodType<LookupSource, z.ZodTypeDef, unknown> = z.discriminatedUnion(
    "kind",
    [
        z.object({ kind: z.literal("database"), fileName: text }).strict(),
        z.object({ kind: z.literal("collection"), id: text }).strict(),
        z.object({ kind: z.literal("opponent"), linkId: text }).strict(),
    ],
);
const storedSchema = z.object({ off: z.array(lookupSourceSchema).max(MAX_LOOKUP_OFF) }).strict();

/**
 * Reads the stored preference and fails closed: a value that does not validate in full reads as
 * unreadable (every look-up off), never as "nothing switched off".
 */
export const coachLookupSchema: z.ZodType<CoachLookupPreference, z.ZodTypeDef, unknown> = z
    .unknown()
    .transform((raw): CoachLookupPreference => {
        const parsed = storedSchema.safeParse(raw);
        return parsed.success ? { off: dedupe(parsed.data.off) } : UNREADABLE_COACH_LOOKUP;
    });

export function lookupSourceKey(source: LookupSource): string {
    switch (source.kind) {
        case "database":
            return `database:${source.fileName.trim()}`;
        case "collection":
            return `collection:${source.id.trim()}`;
        case "opponent":
            return `opponent:${source.linkId.trim()}`;
    }
}

function dedupe(list: readonly LookupSource[]): LookupSource[] {
    const seen = new Set<string>();
    return list.filter((source) => {
        const key = lookupSourceKey(source);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

/** The look-up identity of a listed database. */
export function lookupSourceOf(database: {
    filename: string;
    collection?: { id: string } | null;
}): LookupSource {
    if (database.collection) return { kind: "collection", id: database.collection.id };
    const linkId = opponentLinkIdOfFile(database.filename);
    if (linkId) return { kind: "opponent", linkId };
    return { kind: "database", fileName: database.filename };
}

/** Whether the Coach may look up `source`: never while the preference is unreadable. */
export function isLookupOn(preference: CoachLookupPreference, source: LookupSource): boolean {
    if (preference.unreadable) return false;
    const key = lookupSourceKey(source);
    return !preference.off.some((off) => lookupSourceKey(off) === key);
}

/**
 * The preference with `source` switched on or off. `"full"` when switching off a source would
 * exceed [`MAX_LOOKUP_OFF`]; `"unreadable"` while the stored value has not been reset.
 */
export function withLookup(
    preference: CoachLookupPreference,
    source: LookupSource,
    on: boolean,
): CoachLookupPreference | "full" | "unreadable" {
    if (preference.unreadable) return "unreadable";
    const parsed = lookupSourceSchema.safeParse(source);
    if (!parsed.success) return preference;
    const key = lookupSourceKey(parsed.data);
    const without = preference.off.filter((off) => lookupSourceKey(off) !== key);
    if (on) return without.length === preference.off.length ? preference : { off: without };
    if (without.length !== preference.off.length) return preference;
    if (preference.off.length >= MAX_LOOKUP_OFF) return "full";
    return { off: [...preference.off, parsed.data] };
}

/**
 * Converting a standalone database into a linked collection keeps its switch: an off entry for
 * the file name becomes one for the collection.
 */
export function carryLookupToCollection(
    preference: CoachLookupPreference,
    fileName: string,
    collectionId: string,
): CoachLookupPreference {
    const from = lookupSourceKey({ kind: "database", fileName });
    if (preference.unreadable || !preference.off.some((off) => lookupSourceKey(off) === from)) {
        return preference;
    }
    return {
        off: dedupe(
            preference.off.map((off) =>
                lookupSourceKey(off) === from ? { kind: "collection", id: collectionId } : off,
            ),
        ),
    };
}

/**
 * The switched-off sources that no listed database has, for the Look-ups card's Remove buttons.
 * A database the listing could not read (`unreadFileNames`) is not missing.
 */
export function missingLookupSources(
    preference: CoachLookupPreference,
    databases: readonly ManagedDatabaseInfo[],
    unreadFileNames: readonly string[] = [],
): LookupSource[] {
    const listed = new Set([
        ...databases.map((db) => lookupSourceKey(lookupSourceOf(db))),
        ...unreadFileNames.map((filename) => lookupSourceKey(lookupSourceOf({ filename }))),
    ]);
    return preference.off.filter((off) => !listed.has(lookupSourceKey(off)));
}

function titleOf(database: ManagedDatabaseInfo): string {
    const title =
        database.collection?.name ?? (database.type === "success" ? database.title : "") ?? "";
    return (title.trim() || database.filename).slice(0, MAX_LOOKUP_TITLE_CHARS);
}

/**
 * The look-up databases of one turn (step 18, E): every readable database of the Library the
 * player did not switch off, in the Library's order, at most [`MAX_LOOKUP_DATABASES`]. The
 * reference database and the own-games sources are marked.
 */
export function buildLookupInput(
    databases: readonly ManagedDatabaseInfo[],
    preference: CoachLookupPreference,
    referenceDb: DatabaseHandle | null,
    ownGames: ReadonlySet<string>,
): PersonalLookupInput {
    const reference = referenceDb ? databaseHandleKey(referenceDb) : null;
    const seenHandle = new Set<string>();
    const candidates: Extract<ManagedDatabaseInfo, { type: "success" }>[] = [];
    for (const database of databases) {
        if (candidates.length >= MAX_LOOKUP_DATABASES) break;
        if (database.type !== "success") continue;
        if (!isLookupOn(preference, lookupSourceOf(database))) continue;
        const key = databaseHandleKey(database.file);
        if (seenHandle.has(key)) continue;
        seenHandle.add(key);
        candidates.push(database);
    }
    const sourceKeyCounts = new Map<string, number>();
    for (const database of candidates) {
        const sourceKey = lookupSourceKey(lookupSourceOf(database));
        sourceKeyCounts.set(sourceKey, (sourceKeyCounts.get(sourceKey) ?? 0) + 1);
    }
    const listed: LookupDatabaseInput[] = candidates.map((database) => {
        const key = databaseHandleKey(database.file);
        const sourceKey = lookupSourceKey(lookupSourceOf(database));
        const isUniqueKey = (sourceKeyCounts.get(sourceKey) ?? 0) === 1;
        return {
            handle: database.file,
            title: titleOf(database),
            ...(isUniqueKey && validSourceId(sourceKey) ? { sourceKey } : {}),
            games: database.game_count,
            reference: key === reference,
            ownGames: ownGames.has(key),
        };
    });
    return { kind: "list", databases: listed };
}

/**
 * The reference database a Coach turn may read: none while it is switched off, or while the
 * preference is unreadable. `listDatabases` is asked only when something is switched off; when
 * it fails or does not list the reference database, the turn goes without it.
 */
export async function coachReferenceDb(
    referenceDb: DatabaseHandle | null,
    preference: CoachLookupPreference,
    listDatabases: () => Promise<readonly ManagedDatabaseInfo[]>,
): Promise<DatabaseHandle | null> {
    if (!referenceDb || preference.unreadable) return null;
    if (preference.off.length === 0) return referenceDb;
    let databases: readonly ManagedDatabaseInfo[];
    try {
        databases = await listDatabases();
    } catch {
        return null;
    }
    const key = databaseHandleKey(referenceDb);
    const listed = databases.find((database) => databaseHandleKey(database.file) === key);
    // Unlisted, its switch cannot be told: the turn goes without it.
    return listed && isLookupOn(preference, lookupSourceOf(listed)) ? referenceDb : null;
}
