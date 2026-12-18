import { z } from "zod";
import { bookPageSchema, bookViewSchema } from "./bookView";
import { fileMetadataSchema } from "@/components/files/file";
import {
    databaseHandleSchema,
    explorerOnlineSourceSchema,
    linkedGameLocatorSchema,
    openingBookHandleSchema,
    pdfBookHandleSchema,
    type PlayerEntry,
    type PlayersComparison,
    playersComparisonSchema,
    readPlayersComparison,
} from "@/utils/pathCapabilities";
import type { LocalOptions } from "@/utils/db";
import {
    ecoCodeSchema,
    ecoRangeInOrder,
    gamePatternPresetsSchema,
    gamePatternSchema,
} from "@/state/gamePatterns";
import { playersComparisonOf } from "./explorerPlayers";
import {
    explorerFiltersObject,
    isDefaultExplorerFilters,
    MAX_DATABASE_KEY_LENGTH,
    normalizeExplorerFilters,
} from "./explorerFilters";

// Match the Rust i32 query DTOs and the u32 list positions of `get_adjacent_game`.
const listIntegerSchema = z.number().int().min(-2_147_483_648).max(2_147_483_647);
const listPositionSchema = z.number().int().min(0).max(4_294_967_295);
const MAX_LIST_TEXT_LENGTH = 256;
const listTextSchema = z.string().max(MAX_LIST_TEXT_LENGTH).nullish();
const listRangeSchema = z.tuple([listIntegerSchema, listIntegerSchema]).nullish();

/**
 * The database game list a tab was opened from, so the tab can step to the next or previous game
 * of that list: its query without page (filters, sort, direction), and the game's 0-based position
 * in the whole result together with that result's count. Bounded and non-transforming: a stored
 * value parses to itself.
 */
export const databaseGameListSchema = z
    .object({
        query: z
            .object({
                options: z
                    .object({
                        skipCount: z.boolean(),
                        sort: z.enum([
                            "id",
                            "date",
                            "newest",
                            "whiteElo",
                            "blackElo",
                            "plyCount",
                            "white",
                            "black",
                            "result",
                            "event",
                            "site",
                            "round",
                        ]),
                        direction: z.enum(["asc", "desc"]),
                    })
                    .strict()
                    .nullish(),
                player1: listIntegerSchema.nullish(),
                player2: listIntegerSchema.nullish(),
                playerName: listTextSchema,
                tournamentId: listIntegerSchema.nullish(),
                startDate: listTextSchema,
                endDate: listTextSchema,
                range1: listRangeSchema,
                range2: listRangeSchema,
                sides: z.enum(["BlackWhite", "WhiteBlack", "Any"]).nullish(),
                outcome: listTextSchema,
                patterns: gamePatternPresetsSchema.nullish(),
                customPattern: gamePatternSchema.nullish(),
                ecoFrom: ecoCodeSchema.nullish(),
                ecoTo: ecoCodeSchema.nullish(),
                comment: listTextSchema,
                annotator: listTextSchema,
            })
            .strict()
            .refine((query) => ecoRangeInOrder(query.ecoFrom, query.ecoTo)),
        position: listPositionSchema.optional(),
        count: listPositionSchema.optional(),
    })
    .strict()
    // A position is only meaningful inside the count it was taken from.
    .refine(({ position, count }) =>
        position === undefined ? count === undefined : count !== undefined && position < count,
    );

export type DatabaseGameList = z.infer<typeof databaseGameListSchema>;

const gameOriginSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("none") }),
    z.object({ kind: z.literal("databaseDraft"), database: databaseHandleSchema }),
    z.object({ kind: z.literal("fileDraft"), file: fileMetadataSchema }),
    z.object({ kind: z.literal("file"), file: fileMetadataSchema, gameNumber: z.number() }),
    z.object({ kind: z.literal("temp_file"), file: fileMetadataSchema, gameNumber: z.number() }),
    // The tree of every game of a repertoire file (f-20261212-08): one per file, no game number.
    z.object({ kind: z.literal("repertoireTree"), file: fileMetadataSchema }),
    // Existing database origins remain readable. Native resolution runs before tab admission/save.
    z.object({
        kind: z.literal("database"),
        database: databaseHandleSchema,
        gameId: z.number(),
        linked: linkedGameLocatorSchema.optional(),
        list: databaseGameListSchema.optional(),
    }),
]);

const tabExplorerOptionsSchema = explorerFiltersObject
    .extend({
        player_database: z.string().min(1).max(MAX_DATABASE_KEY_LENGTH).optional(),
    })
    // Not transformed: a stored record must parse to itself for the startup path-owner snapshot
    // (`collectOne` in `pathOwners.ts`). `localOptionsFamily` reads the old switch as classes.
    .strict();

/** A pinned tab's second column before player tabs: one database-local player. */
const legacyPinnedComparisonSchema = z
    .object({
        database: databaseHandleSchema,
        player: z.number().int(),
    })
    .strict();

const explorerFurtherColumnSchema = z.union([z.literal("reference"), explorerOnlineSourceSchema]);
const MAX_EXPLORER_FURTHER_COLUMNS = 1 + explorerOnlineSourceSchema.options.length;

const tabExplorerSchema = z
    .object({
        firstSource: z.union([explorerOnlineSourceSchema, openingBookHandleSchema]).optional(),
        pinned: databaseHandleSchema.optional(),
        // The preparation board's player tabs. The one-player shape before them stays valid here,
        // because this schema parses to itself; only `storedTabSchema` converts it.
        comparison: z.union([legacyPinnedComparisonSchema, playersComparisonSchema]).optional(),
        further: z
            .array(explorerFurtherColumnSchema)
            .min(1)
            .max(MAX_EXPLORER_FURTHER_COLUMNS)
            .refine((columns) => new Set(columns).size === columns.length)
            .optional(),
        options: tabExplorerOptionsSchema.optional(),
    })
    .strict()
    .refine((value) => Object.keys(value).length > 0);

/**
 * The chess book open beside a tab's board, the page the player was on (1-based) and how it is
 * shown; a tab stored before views existed has none. Strict and non-transforming, so a stored value
 * parses to itself.
 */
export const tabBookSchema = z
    .object({
        handle: pdfBookHandleSchema,
        page: bookPageSchema,
        view: bookViewSchema.optional(),
    })
    .strict();

export type TabBook = z.infer<typeof tabBookSchema>;

/**
 * The notebook's bound on a group name in characters (code points, as the native store and
 * `NOTEBOOK_MAX_GROUP_CHARS` count them), so a group the notebook accepts is never refused here.
 */
const MAX_LESSON_GROUP_CHARS = 64;

const currentTabSchema = z.object({
    name: z.string(),
    value: z.string(),
    treeKey: z.string().uuid().optional(),
    type: z.enum(["new", "play", "analysis", "puzzles", "endgames", "coordinates", "training"]),
    puzzleSource: z.enum(["chessriddle", "offline", "lessons"]).optional().catch(undefined),
    /** Lesson training's group; absent or `null` = all groups. */
    lessonGroup: z
        .string()
        .refine((group) => group.length > 0 && [...group].length <= MAX_LESSON_GROUP_CHARS)
        .nullable()
        .optional()
        .catch(undefined),
    gameOrigin: gameOriginSchema,
    explorer: tabExplorerSchema.optional(),
    book: tabBookSchema.optional(),
});

export type GameOrigin = z.infer<typeof gameOriginSchema>;
type TabExplorerOptions = z.infer<typeof tabExplorerOptionsSchema>;
export type TabExplorer = z.infer<typeof tabExplorerSchema>;
export type Tab = z.infer<typeof currentTabSchema>;

function buildTabSchema(
    explorer: z.ZodType<TabExplorer | undefined, z.ZodTypeDef, unknown>,
): z.ZodType<Tab, z.ZodTypeDef, unknown> {
    const current = currentTabSchema.extend({ explorer });
    return z.union([
        current,
        current.extend({ type: z.literal("chessriddleTraining") }).transform((tab) => ({
            ...tab,
            type: "puzzles" as const,
            puzzleSource: "chessriddle" as const,
        })),
    ]) as z.ZodType<Tab, z.ZodTypeDef, unknown>;
}

export const tabSchema = buildTabSchema(tabExplorerSchema.optional());

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Drops an invalid `book`, so the tab and its game survive; the panel offers "Open book" again. */
function withoutInvalidBook(value: unknown): unknown {
    if (!isRecord(value) || !Object.hasOwn(value, "book")) return value;
    if (tabBookSchema.safeParse(value.book).success) return value;
    const { book: _dropped, ...rest } = value;
    return rest;
}

/** Drops an invalid database `list`, so the tab survives and steps in game-number order. */
function withoutInvalidDatabaseList(value: unknown): unknown {
    if (!isRecord(value) || !isRecord(value.gameOrigin)) return value;
    const origin = value.gameOrigin;
    if (origin.kind !== "database" || !Object.hasOwn(origin, "list")) return value;
    if (databaseGameListSchema.safeParse(origin.list).success) return value;
    const { list: _dropped, ...rest } = origin;
    return { ...value, gameOrigin: rest };
}

/**
 * A pinned tab's player tabs as they are restored: the one-player shape becomes one tab with the
 * colour the tab's options search (White without options), a bad tab is dropped on its own, and a
 * comparison with no parseable tab is dropped alone, so the pin and options survive.
 */
function withRestoredComparison(value: unknown): unknown {
    if (!isRecord(value) || !isRecord(value.explorer)) return value;
    const explorer = value.explorer;
    if (!Object.hasOwn(explorer, "comparison")) return value;
    const legacy = legacyPinnedComparisonSchema.safeParse(explorer.comparison);
    let comparison: PlayersComparison | null;
    if (legacy.success) {
        const options = isRecord(explorer.options) ? explorer.options : undefined;
        const entry: PlayerEntry = {
            database: legacy.data.database,
            player: legacy.data.player,
            color: options?.color === "black" ? "black" : "white",
            result: "any",
        };
        comparison = playersComparisonOf(entry);
    } else {
        comparison = readPlayersComparison(explorer.comparison);
    }
    const { comparison: _dropped, ...rest } = explorer;
    return { ...value, explorer: comparison ? { ...rest, comparison } : rest };
}

/**
 * Lenient tab schema for reading stored workspaces: drops only an invalid `explorer`, an invalid
 * database `list` or an invalid `book`, and restores a pinned tab's player tabs.
 */
export const storedTabSchema: z.ZodType<Tab, z.ZodTypeDef, unknown> = z.preprocess(
    (value) => withRestoredComparison(withoutInvalidBook(withoutInvalidDatabaseList(value))),
    buildTabSchema(tabExplorerSchema.optional().catch(undefined)).transform((tab) => {
        if (tab.explorer !== undefined) return tab;
        const { explorer: _dropped, ...rest } = tab;
        return rest;
    }),
);

/** Canonical persisted form of a tab's own explorer filters; returns `undefined` at defaults. */
export function canonicalTabExplorerOptions(
    options: Pick<
        LocalOptions,
        | "player"
        | "player_database"
        | "color"
        | "start_date"
        | "end_date"
        | "result"
        | "elo"
        | "time_classes"
    >,
): TabExplorerOptions | undefined {
    const filters = normalizeExplorerFilters({
        player: options.player,
        color: options.color,
        start_date: options.start_date,
        end_date: options.end_date,
        result: options.result,
        elo: options.elo,
        time_classes: options.time_classes,
    });
    if (isDefaultExplorerFilters(filters)) return undefined;
    return {
        ...filters,
        ...(filters.player !== null && options.player_database
            ? { player_database: options.player_database }
            : {}),
    };
}

export function getTabTreeKey(tab: Tab): string {
    return tab.treeKey ?? tab.value;
}

/** The trainers that keep nothing of an exercise: neither a stored tree nor one to copy or repair. */
export function isTreelessTrainer(tab: Pick<Tab, "type">): boolean {
    return tab.type === "endgames" || tab.type === "coordinates" || tab.type === "training";
}

/**
 * Whether a tab keeps a stored game tree. The New Tab page and the treeless trainers do not: they
 * close without a discard question and never block quitting.
 */
export function tabOwnsTree(tab: Pick<Tab, "type">): boolean {
    return tab.type !== "new" && !isTreelessTrainer(tab);
}

export function newWorkspaceId(reservedIds: Iterable<string> = []) {
    const reserved = new Set(reservedIds);
    for (let attempt = 0; attempt < 32; attempt++) {
        const id = crypto.randomUUID();
        if (
            !reserved.has(id) &&
            (typeof sessionStorage === "undefined" || sessionStorage.getItem(id) === null)
        ) {
            return id;
        }
    }
    throw new Error("Could not allocate a unique tab ID.");
}
