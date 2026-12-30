import type { Color } from "chessops";
import { z } from "zod";
import type { Session } from "@/utils/session";
import type { GameHeaders } from "@/utils/treeReducer";

export const OWN_GAMES_IDENTITY_STORAGE_KEY = "own-games-identity";
export const MAX_OWN_NAMES = 16;
export const MAX_OWN_NAME_LENGTH = 128;
export const MAX_MARKED_SOURCES = 64;
/** Must match `MAX_SOURCE_ID_BYTES` in `src-tauri/src/coach/review_cache.rs`. */
export const MAX_SOURCE_ID_BYTES = 512;
const COLLECTION_SOURCE_ID_PREFIX = "collection:";
const DATABASE_SOURCE_ID_PREFIX = "database:";
const utf8Encoder = new TextEncoder();

export function utf8ByteLength(value: string): number {
    return utf8Encoder.encode(value).length;
}

/** A review or look-up source id the native side will accept. */
export function validSourceId(id: string): boolean {
    return id.length > 0 && utf8ByteLength(id) <= MAX_SOURCE_ID_BYTES && !/\p{Cc}/u.test(id);
}

export const MAX_MARKED_COLLECTION_ID_BYTES =
    MAX_SOURCE_ID_BYTES - utf8ByteLength(COLLECTION_SOURCE_ID_PREFIX);
export const MAX_MARKED_DATABASE_FILE_NAME_BYTES =
    MAX_SOURCE_ID_BYTES - utf8ByteLength(DATABASE_SOURCE_ID_PREFIX);

/** Player-name placeholders (case-folded) that never identify the user. */
const EXCLUDED_PLAYER_NAMES = new Set(["", "?", "unknown"]);

export type MarkedGameSource =
    | { kind: "collection"; id: string }
    | { kind: "database"; fileName: string };

export type OwnGamesIdentity = {
    names: string[];
    /** Sources the user switched on by hand. */
    sources: MarkedGameSource[];
    /** Sources of connected accounts the user switched off. */
    excluded: MarkedGameSource[];
};

export const EMPTY_OWN_GAMES_IDENTITY: OwnGamesIdentity = {
    names: [],
    sources: [],
    excluded: [],
};

/**
 * Normalizes a player or account name for matching: trims surrounding whitespace, applies
 * locale-independent Unicode compatibility normalization and case folding, reads the database
 * form "Last, First" as "First Last" so both spellings of one player match, collapses runs of
 * whitespace, and excludes empty, `"?"`, and the database `"Unknown"` placeholder.
 */
export function normalizeOwnName(value: string | null | undefined): string | null {
    if (typeof value !== "string") return null;
    const folded = value.normalize("NFKC").toLowerCase();
    const parts = folded.split(",");
    const ordered = parts.length === 2 ? `${parts[1]} ${parts[0]}` : folded;
    const normalized = ordered.trim().split(/\s+/).join(" ");
    return EXCLUDED_PLAYER_NAMES.has(normalized) ? null : normalized;
}

/** Stable deduplication key for a marked game source, trimmed consistently with storage. */
export function markedGameSourceKey(source: MarkedGameSource): string {
    return source.kind === "collection"
        ? `${COLLECTION_SOURCE_ID_PREFIX}${source.id.trim()}`
        : `${DATABASE_SOURCE_ID_PREFIX}${source.fileName.trim()}`;
}

const markedCollectionSchema = z
    .object({
        kind: z.literal("collection"),
        id: z
            .string()
            .trim()
            .min(1)
            .refine((value) => utf8ByteLength(value) <= MAX_MARKED_COLLECTION_ID_BYTES),
    })
    .strict();

const markedDatabaseSchema = z
    .object({
        kind: z.literal("database"),
        fileName: z
            .string()
            .trim()
            .min(1)
            .refine((value) => utf8ByteLength(value) <= MAX_MARKED_DATABASE_FILE_NAME_BYTES),
    })
    .strict();

export const markedGameSourceSchema: z.ZodType<MarkedGameSource, z.ZodTypeDef, unknown> =
    z.discriminatedUnion("kind", [markedCollectionSchema, markedDatabaseSchema]);

/** Why a name was not added: the card and the Coach's `own_games` say it in their own words. */
export type OwnNameRefusal = "tooLong" | "invalid" | "limit" | "duplicate";

/** The identity with the name added, or why it was not: one check for the card and the Coach. */
export function tryAddOwnName(
    identity: OwnGamesIdentity,
    rawName: string,
): { identity: OwnGamesIdentity } | { refusal: OwnNameRefusal } {
    const trimmed = rawName.trim();
    if (trimmed.length > MAX_OWN_NAME_LENGTH) return { refusal: "tooLong" };
    const normalized = normalizeOwnName(trimmed);
    if (normalized === null) return { refusal: "invalid" };
    if (identity.names.length >= MAX_OWN_NAMES) return { refusal: "limit" };
    if (identity.names.some((existing) => normalizeOwnName(existing) === normalized)) {
        return { refusal: "duplicate" };
    }
    return { identity: { ...identity, names: [...identity.names, trimmed] } };
}

export function addOwnName(identity: OwnGamesIdentity, rawName: string): OwnGamesIdentity {
    const added = tryAddOwnName(identity, rawName);
    return "identity" in added ? added.identity : identity;
}

export function removeOwnName(identity: OwnGamesIdentity, name: string): OwnGamesIdentity {
    const target = normalizeOwnName(name);
    if (target === null) return identity;
    const nextNames = identity.names.filter((existing) => normalizeOwnName(existing) !== target);
    return nextNames.length === identity.names.length
        ? identity
        : { ...identity, names: nextNames };
}

function containsGameSource(list: readonly MarkedGameSource[], source: MarkedGameSource): boolean {
    const key = markedGameSourceKey(source);
    return list.some((existing) => markedGameSourceKey(existing) === key);
}

/**
 * The list with the source appended, or the same list when the source is invalid or already in
 * it. A full list stays as it is (`reject`) or loses its oldest entry (`evictOldest`).
 */
function withGameSource(
    list: MarkedGameSource[],
    source: MarkedGameSource,
    whenFull: "reject" | "evictOldest",
): MarkedGameSource[] {
    const parsed = markedGameSourceSchema.safeParse(source);
    if (!parsed.success || containsGameSource(list, parsed.data)) return list;
    if (list.length < MAX_MARKED_SOURCES) return [...list, parsed.data];
    return whenFull === "evictOldest"
        ? [...list.slice(-(MAX_MARKED_SOURCES - 1)), parsed.data]
        : list;
}

/** The list without the source, or the same list when the source is not in it. */
function withoutGameSource(list: MarkedGameSource[], source: MarkedGameSource): MarkedGameSource[] {
    const key = markedGameSourceKey(source);
    const next = list.filter((existing) => markedGameSourceKey(existing) !== key);
    return next.length === list.length ? list : next;
}

export function isMarkedGameSource(identity: OwnGamesIdentity, source: MarkedGameSource): boolean {
    return containsGameSource(identity.sources, source);
}

export function markGameSource(
    identity: OwnGamesIdentity,
    source: MarkedGameSource,
): OwnGamesIdentity {
    const sources = withGameSource(identity.sources, source, "reject");
    return sources === identity.sources ? identity : { ...identity, sources };
}

export function unmarkGameSource(
    identity: OwnGamesIdentity,
    source: MarkedGameSource,
): OwnGamesIdentity {
    const sources = withoutGameSource(identity.sources, source);
    return sources === identity.sources ? identity : { ...identity, sources };
}

export function isExcludedGameSource(
    identity: OwnGamesIdentity,
    source: MarkedGameSource,
): boolean {
    return containsGameSource(identity.excluded, source);
}

/**
 * Switches a connected account's source off. At the bound the oldest exclusion makes room, so
 * the switch the user just used always takes effect.
 */
export function excludeGameSource(
    identity: OwnGamesIdentity,
    source: MarkedGameSource,
): OwnGamesIdentity {
    const excluded = withGameSource(identity.excluded, source, "evictOldest");
    return excluded === identity.excluded ? identity : { ...identity, excluded };
}

/** Switches a connected account's source back on. */
export function includeGameSource(
    identity: OwnGamesIdentity,
    source: MarkedGameSource,
): OwnGamesIdentity {
    const excluded = withoutGameSource(identity.excluded, source);
    return excluded === identity.excluded ? identity : { ...identity, excluded };
}

/**
 * Switches a source of the catalog on or off: a connected account's source by its exclusion, any
 * other by its mark. Off on a missing source removes it, as the card's Remove does.
 */
export function switchGameSource(
    identity: OwnGamesIdentity,
    source: { automatic: boolean; markedSource: MarkedGameSource },
    on: boolean,
): OwnGamesIdentity {
    const change = source.automatic
        ? on
            ? includeGameSource
            : excludeGameSource
        : on
          ? markGameSource
          : unmarkGameSource;
    return change(identity, source.markedSource);
}

function sanitizeOwnNames(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    let identity = EMPTY_OWN_GAMES_IDENTITY;
    for (const item of raw) {
        if (typeof item !== "string") continue;
        identity = addOwnName(identity, item);
        if (identity.names.length >= MAX_OWN_NAMES) break;
    }
    return identity.names;
}

/** The first `MAX_MARKED_SOURCES` distinct valid sources of a stored list, in stored order. */
function sanitizeGameSources(raw: unknown): MarkedGameSource[] {
    if (!Array.isArray(raw)) return [];
    let list: MarkedGameSource[] = [];
    for (const item of raw) {
        const parsed = markedGameSourceSchema.safeParse(item);
        if (!parsed.success) continue;
        list = withGameSource(list, parsed.data, "reject");
        if (list.length >= MAX_MARKED_SOURCES) break;
    }
    return list;
}

/**
 * Validates the persisted own-games identity preference. Non-objects fail validation so
 * `createZodStorage` resets them to empty; objects with outdated extra fields or invalid entries
 * keep their valid names and sources within the configured bounds. A value stored before
 * `excluded` existed reads as no exclusions.
 */
export const ownGamesIdentitySchema: z.ZodType<OwnGamesIdentity, z.ZodTypeDef, unknown> = z
    .object({
        names: z.unknown().transform(sanitizeOwnNames),
        sources: z.unknown().transform(sanitizeGameSources),
        excluded: z.unknown().transform(sanitizeGameSources),
    })
    .transform(({ names, sources, excluded }) => ({ names, sources, excluded }));

/**
 * Computes the effective set of normalized own names from the user's hand-entered names and
 * connected account sessions (Lichess usernames, Chess.com usernames and aliases).
 */
export function effectiveOwnNames(
    storedNames: readonly string[],
    sessions: readonly Session[],
): ReadonlySet<string> {
    const names = new Set<string>();
    const add = (value: string | undefined) => {
        const normalized = normalizeOwnName(value);
        if (normalized !== null) names.add(normalized);
    };
    for (const name of storedNames) add(name);
    for (const session of sessions) {
        add(session.lichess?.username);
        add(session.chessCom?.username);
        add(session.alias);
    }
    return names;
}

/** Which of a game's two players carry one of the user's names. */
export type OwnSides = Color | "both" | "none";

/**
 * Compares both player names of a game with `ownNames` (the effective normalized own names).
 */
export function classifyOwnSides(
    white: string | null | undefined,
    black: string | null | undefined,
    ownNames: ReadonlySet<string>,
): OwnSides {
    const normalizedWhite = normalizeOwnName(white);
    const normalizedBlack = normalizeOwnName(black);
    const whiteMatches = normalizedWhite !== null && ownNames.has(normalizedWhite);
    const blackMatches = normalizedBlack !== null && ownNames.has(normalizedBlack);
    if (whiteMatches) return blackMatches ? "both" : "white";
    return blackMatches ? "black" : "none";
}

/**
 * Determines which side of a game belongs to the user. Returns `"white"` or `"black"` only when
 * exactly one of the two player names matches `ownNames`; otherwise returns `null`.
 */
export function matchUserSide(
    white: string | null | undefined,
    black: string | null | undefined,
    ownNames: ReadonlySet<string>,
): Color | null {
    const sides = classifyOwnSides(white, black, ownNames);
    return sides === "white" || sides === "black" ? sides : null;
}

/**
 * Sets Black's side on the headers of a game the user played as Black. A side already set wins, and
 * every other game stays unset, which boards show from White's side.
 */
export function seedOwnOrientation(
    headers: Pick<GameHeaders, "white" | "black" | "orientation">,
    ownNames: ReadonlySet<string>,
): void {
    if (!headers.orientation && matchUserSide(headers.white, headers.black, ownNames) === "black")
        headers.orientation = "black";
}

/** The words of a name search, which match in any order; `name_words` in `same_game.rs`. */
export function nameSearchWords(query: string): string[] {
    return query.split(/[,\p{White_Space}]+/u).filter((word) => word !== "");
}
