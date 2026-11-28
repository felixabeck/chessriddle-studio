import type { Color } from "chessops";
import { z } from "zod";
import type { Session } from "@/utils/session";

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
    sources: MarkedGameSource[];
};

export const EMPTY_OWN_GAMES_IDENTITY: OwnGamesIdentity = {
    names: [],
    sources: [],
};

/**
 * Normalizes a player or account name for matching: trims surrounding whitespace, applies
 * locale-independent Unicode compatibility normalization and case folding, and excludes empty,
 * `"?"`, and the database `"Unknown"` placeholder.
 */
export function normalizeOwnName(value: string | null | undefined): string | null {
    if (typeof value !== "string") return null;
    const folded = value.trim().normalize("NFKC").toLowerCase();
    return EXCLUDED_PLAYER_NAMES.has(folded) ? null : folded;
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

export function addOwnName(identity: OwnGamesIdentity, rawName: string): OwnGamesIdentity {
    const trimmed = rawName.trim();
    if (trimmed.length === 0 || trimmed.length > MAX_OWN_NAME_LENGTH) return identity;
    const normalized = normalizeOwnName(trimmed);
    if (normalized === null) return identity;
    if (identity.names.length >= MAX_OWN_NAMES) return identity;
    if (identity.names.some((existing) => normalizeOwnName(existing) === normalized)) {
        return identity;
    }
    return { ...identity, names: [...identity.names, trimmed] };
}

export function removeOwnName(identity: OwnGamesIdentity, name: string): OwnGamesIdentity {
    const target = normalizeOwnName(name);
    if (target === null) return identity;
    const nextNames = identity.names.filter((existing) => normalizeOwnName(existing) !== target);
    return nextNames.length === identity.names.length
        ? identity
        : { ...identity, names: nextNames };
}

export function isMarkedGameSource(identity: OwnGamesIdentity, source: MarkedGameSource): boolean {
    const key = markedGameSourceKey(source);
    return identity.sources.some((existing) => markedGameSourceKey(existing) === key);
}

export function markGameSource(
    identity: OwnGamesIdentity,
    source: MarkedGameSource,
): OwnGamesIdentity {
    const parsed = markedGameSourceSchema.safeParse(source);
    if (!parsed.success) return identity;
    if (identity.sources.length >= MAX_MARKED_SOURCES) return identity;
    if (isMarkedGameSource(identity, parsed.data)) return identity;
    return { ...identity, sources: [...identity.sources, parsed.data] };
}

export function unmarkGameSource(
    identity: OwnGamesIdentity,
    source: MarkedGameSource,
): OwnGamesIdentity {
    const key = markedGameSourceKey(source);
    const nextSources = identity.sources.filter(
        (existing) => markedGameSourceKey(existing) !== key,
    );
    return nextSources.length === identity.sources.length
        ? identity
        : { ...identity, sources: nextSources };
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

function sanitizeMarkedSources(raw: unknown): MarkedGameSource[] {
    if (!Array.isArray(raw)) return [];
    let identity = EMPTY_OWN_GAMES_IDENTITY;
    for (const item of raw) {
        const parsed = markedGameSourceSchema.safeParse(item);
        if (!parsed.success) continue;
        identity = markGameSource(identity, parsed.data);
        if (identity.sources.length >= MAX_MARKED_SOURCES) break;
    }
    return identity.sources;
}

/**
 * Validates the persisted own-games identity preference. Non-objects fail validation so
 * `createZodStorage` resets them to empty; objects with outdated extra fields or invalid entries
 * keep their valid names and sources within the configured bounds.
 */
export const ownGamesIdentitySchema: z.ZodType<OwnGamesIdentity, z.ZodTypeDef, unknown> = z
    .object({
        names: z.unknown().transform(sanitizeOwnNames),
        sources: z.unknown().transform(sanitizeMarkedSources),
    })
    .transform(({ names, sources }) => ({ names, sources }));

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

/**
 * Determines which side of a game belongs to the user. Returns `"white"` or `"black"` only when
 * exactly one of the two player names matches `ownNames`; otherwise returns `null`.
 */
export function matchUserSide(
    white: string | null | undefined,
    black: string | null | undefined,
    ownNames: ReadonlySet<string>,
): Color | null {
    const normalizedWhite = normalizeOwnName(white);
    const normalizedBlack = normalizeOwnName(black);
    const whiteMatches = normalizedWhite !== null && ownNames.has(normalizedWhite);
    const blackMatches = normalizedBlack !== null && ownNames.has(normalizedBlack);
    if (whiteMatches && !blackMatches) return "white";
    if (blackMatches && !whiteMatches) return "black";
    return null;
}
