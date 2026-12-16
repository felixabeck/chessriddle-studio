import { z } from "zod";
import type {
    DatabaseHandle,
    FileWorkspaceHandle,
    OpeningBookHandle,
    PathRef,
    PdfBookHandle,
} from "@/bindings";
import { MAX_DATABASE_KEY_LENGTH } from "@/state/explorerFilters";

type NestedCapabilityHandle = { id: PathRef };

/**
 * Renderer widgets require primitive values for keys and selection controls. This is the only
 * projection of an opaque workspace capability: it is never sent back to native tauri.
 */
export function fileWorkspaceKey(handle: FileWorkspaceHandle): string {
    return capabilityKey(handle);
}

/** A primitive widget key derived from an opaque handle, never a native path. */
export function pathRefKey(handle: PathRef): string {
    return handle.id;
}

/** A primitive widget key derived from any opaque authority handle, never a native path. */
export function capabilityKey(handle: PathRef | NestedCapabilityHandle): string {
    return typeof handle.id === "string" ? handle.id : pathRefKey(handle.id);
}

/** Renderer fallback only; display metadata remains separate from an opaque capability. */
export function capabilityDisplayName(displayName: string, fallback: string): string {
    return displayName.trim() || fallback;
}

// Stryker disable all: Vitest proves these exported schemas directly, but the runner cannot
// activate mutants created during ESM module initialization.
export const pathRefSchema = z.object({ id: z.string().min(1) });
export const fileWorkspaceHandleSchema: z.ZodType<FileWorkspaceHandle> = z.object({
    id: pathRefSchema,
    kind: z.literal("fileWorkspace"),
});
export const databaseHandleSchema: z.ZodType<DatabaseHandle> = z.object({
    id: pathRefSchema,
    kind: z.literal("database"),
});
/** A chess book open in a board tab. Strict: a stored value parses to itself. */
export const pdfBookHandleSchema: z.ZodType<PdfBookHandle> = z
    .object({
        id: pathRefSchema.strict(),
        kind: z.literal("pdfBook"),
    })
    .strict();

/** An opening book: Play's, or a ChessBase book of the explorer. Strict: a value parses to itself. */
export const openingBookHandleSchema: z.ZodType<OpeningBookHandle> = z
    .object({
        id: pathRefSchema.strict(),
        kind: z.literal("openingBook"),
    })
    .strict();

/** A Lichess explorer source, used for a tab's first source, further columns, and the app-wide second column. */
export const explorerOnlineSourceSchema = z.enum(["lch_all", "lch_master"]);

/** The most player tabs a players comparison stores; at most `MAX_SHOWN_PLAYERS` are shown. */
export const MAX_STORED_PLAYERS = 16;
/** The most player tabs the explorer shows at once. */
export const MAX_SHOWN_PLAYERS = 8;

const playerColorSchema = z.enum(["white", "black"]);

/** One player tab of the explorer: a database-local player, the colour searched, the result. */
export const playerEntrySchema = z
    .object({
        database: databaseHandleSchema,
        player: z.number().int(),
        color: playerColorSchema,
        result: z.enum(["any", "won", "lost", "draw"]),
    })
    .strict();

export type PlayerEntry = z.infer<typeof playerEntrySchema>;

/** Which tab is selected: (database key, player, colour). Never checked against the entries. */
export const playerIdentitySchema = z
    .object({
        database: z.string().min(1).max(MAX_DATABASE_KEY_LENGTH),
        player: z.number().int(),
        color: playerColorSchema,
    })
    .strict();

export type PlayerIdentity = z.infer<typeof playerIdentitySchema>;

export function playerIdentity(entry: PlayerEntry): PlayerIdentity {
    return { database: capabilityKey(entry.database), player: entry.player, color: entry.color };
}

export function samePlayerIdentity(left: PlayerIdentity, right: PlayerIdentity): boolean {
    return (
        left.database === right.database &&
        left.player === right.player &&
        left.color === right.color
    );
}

function uniqueIdentities(entries: readonly PlayerEntry[]): boolean {
    const keys = entries.map((entry) => JSON.stringify(playerIdentity(entry)));
    return new Set(keys).size === keys.length;
}

/**
 * The explorer's player tabs as one comparison value. Strict and non-transforming, so a stored
 * value parses to itself (the startup path-owner snapshot requires that).
 */
export const playersComparisonSchema = z
    .object({
        kind: z.literal("players"),
        entries: z.array(playerEntrySchema).min(1).max(MAX_STORED_PLAYERS).refine(uniqueIdentities),
        selected: playerIdentitySchema,
    })
    .strict();

export type PlayersComparison = z.infer<typeof playersComparisonSchema>;

/**
 * Reads a stored players value leniently: a bad entry or a repeated identity is dropped on its
 * own, a bad `selected` names the first entry, and a value left without entries reads as `null`.
 */
export function readPlayersComparison(value: unknown): PlayersComparison | null {
    if (typeof value !== "object" || value === null) return null;
    const record = value as Record<string, unknown>;
    if (record.kind !== "players" || !Array.isArray(record.entries)) return null;
    const entries: PlayerEntry[] = [];
    for (const raw of record.entries) {
        const parsed = playerEntrySchema.safeParse(raw);
        if (!parsed.success) continue;
        const identity = playerIdentity(parsed.data);
        if (entries.some((entry) => samePlayerIdentity(playerIdentity(entry), identity))) continue;
        entries.push(parsed.data);
    }
    const kept = entries.slice(0, MAX_STORED_PLAYERS);
    if (kept.length === 0) return null;
    const selected = playerIdentitySchema.safeParse(record.selected);
    return {
        kind: "players",
        entries: kept,
        selected: selected.success ? selected.data : playerIdentity(kept[0]),
    };
}

/**
 * The stored second source of the board explorer: a local database handle, a ChessBase opening
 * book, a Lichess source, the player tabs, or none. Strict: a stored value parses to itself.
 */
export const comparisonSourceSchema = z
    .union([
        databaseHandleSchema,
        openingBookHandleSchema,
        explorerOnlineSourceSchema,
        playersComparisonSchema,
    ])
    .nullable();

export type ComparisonSource = z.infer<typeof comparisonSourceSchema>;

/** The schema the app-wide comparison is read with: player tabs are read leniently. */
export const comparisonSourceReadSchema: z.ZodType<ComparisonSource, z.ZodTypeDef, unknown> =
    z.union([
        databaseHandleSchema,
        openingBookHandleSchema,
        explorerOnlineSourceSchema,
        z.null(),
        z
            .object({ kind: z.literal("players") })
            .passthrough()
            .transform((value) => readPlayersComparison(value)),
    ]);

export function isDatabaseComparisonSource(value: ComparisonSource): value is DatabaseHandle {
    return typeof value === "object" && value !== null && value.kind === "database";
}

/** Whether an explorer source, first or second, is a ChessBase opening book. */
export function isOpeningBookSource(value: unknown): value is OpeningBookHandle {
    return (
        typeof value === "object" &&
        value !== null &&
        "kind" in value &&
        value.kind === "openingBook"
    );
}

export function isPlayersComparisonSource(value: ComparisonSource): value is PlayersComparison {
    return typeof value === "object" && value !== null && value.kind === "players";
}

export const linkedGameLocatorSchema = z.object({
    collection: z.string().uuid(),
    generation: z.string().min(1).max(256),
    ordinal: z.number().int().nonnegative(),
    stamp: z.string().regex(/^[a-f0-9]{64}$/),
});
// Stryker restore all
