import { z } from "zod";
import { databaseKeyedEntriesSchema, databaseKeyedOwnersSchema } from "./databaseKeyedEntries";
import type { LocalOptions } from "@/utils/db";
import { REVIEW_TIME_CLASSES, type ReviewTimeClass } from "@/utils/timeControl";

export const ELO_FILTER_MAX = 3000;

/** A full `[0, ELO_FILTER_MAX]` band means no Elo filter. */
export function normalizeRange(range?: [number, number] | null): [number, number] | undefined {
    if (!range || (range[0] === 0 && range[1] === ELO_FILTER_MAX)) {
        return undefined;
    }
    return range;
}

/** The board explorer's filters of one local database: every field its filter form can edit. */
export type ExplorerFilters = Pick<
    LocalOptions,
    "player" | "color" | "start_date" | "end_date" | "result" | "elo" | "time_classes"
>;

export type ExplorerFilterEntry = { database: string; filters: ExplorerFilters };

/** Saved filter sets are bounded; the least recently changed database goes first. */
export const MAX_EXPLORER_FILTER_DATABASES = 64;

/** An opaque database capability id; far longer than any id the native side issues. */
export const MAX_DATABASE_KEY_LENGTH = 512;

const PGN_DATE = /^\d{4}\.\d{2}\.\d{2}$/;

/**
 * The stored filter fields. `exclude_fast_events` is the switch the time-class buttons replaced
 * (2026-12-09); it is still read, and `readFastEventsSwitchAsTimeClasses` turns it into their equivalent.
 */
export const explorerFiltersObject = z
    .object({
        player: z.number().int().nullable(),
        color: z.enum(["white", "black"]),
        start_date: z.string().regex(PGN_DATE).optional(),
        end_date: z.string().regex(PGN_DATE).optional(),
        result: z.enum(["any", "whitewon", "draw", "blackwon"]),
        elo: z.tuple([z.number().finite(), z.number().finite()]).optional(),
        time_classes: z
            .array(z.enum(REVIEW_TIME_CLASSES))
            .min(1)
            .max(REVIEW_TIME_CLASSES.length)
            .optional(),
        exclude_fast_events: z.literal(true).optional(),
    })
    .strict();

/** The time classes the old "exclude blitz, bullet and armageddon" switch kept. */
export const TIME_CLASSES_KEPT_BY_FAST_EVENTS_SWITCH: ReviewTimeClass[] = ["rapid", "classical"];

/** Replaces the old switch with the time classes it kept; classes stored beside it win. */
export function readFastEventsSwitchAsTimeClasses<
    T extends { exclude_fast_events?: true; time_classes?: ReviewTimeClass[] },
>(stored: T): Omit<T, "exclude_fast_events"> {
    const { exclude_fast_events, ...filters } = stored;
    if (!exclude_fast_events || filters.time_classes) return filters;
    return { ...filters, time_classes: [...TIME_CLASSES_KEPT_BY_FAST_EVENTS_SWITCH] };
}

export const explorerFiltersSchema = explorerFiltersObject.transform(
    readFastEventsSwitchAsTimeClasses,
);

const entrySchema = z
    .object({
        database: z.string().min(1).max(MAX_DATABASE_KEY_LENGTH),
        filters: explorerFiltersSchema,
    })
    .strict();

export const explorerFilterEntriesSchema = databaseKeyedEntriesSchema<ExplorerFilterEntry>(
    entrySchema,
    MAX_EXPLORER_FILTER_DATABASES,
);

/** The database ids the stored filters own, for the startup path-owner snapshot. */
export const explorerFilterOwnersSchema = databaseKeyedOwnersSchema;

export function defaultExplorerFilters(): ExplorerFilters {
    return { player: null, color: "white", result: "any" };
}

/**
 * The time classes in display order without repeats; none or every class is no filter.
 */
export function normalizeTimeClasses(
    classes: readonly ReviewTimeClass[] | undefined,
): ReviewTimeClass[] | undefined {
    const chosen = REVIEW_TIME_CLASSES.filter((timeClass) => classes?.includes(timeClass));
    return chosen.length === 0 || chosen.length === REVIEW_TIME_CLASSES.length ? undefined : chosen;
}

/**
 * The one form filters are compared and stored in: a full Elo band is no Elo filter, no or every
 * time class is no time-class filter, and the colour is the default while no player is set.
 */
export function normalizeExplorerFilters(filters: ExplorerFilters): ExplorerFilters {
    const player = filters.player ?? null;
    const elo = normalizeRange(filters.elo);
    const timeClasses = normalizeTimeClasses(filters.time_classes);
    return {
        player,
        color: player === null ? "white" : filters.color,
        ...(filters.start_date ? { start_date: filters.start_date } : {}),
        ...(filters.end_date ? { end_date: filters.end_date } : {}),
        result: filters.result,
        ...(elo ? { elo: [elo[0], elo[1]] as [number, number] } : {}),
        ...(timeClasses ? { time_classes: timeClasses } : {}),
    };
}

export function isDefaultExplorerFilters(filters: ExplorerFilters): boolean {
    const normal = normalizeExplorerFilters(filters);
    return (
        normal.player === null &&
        normal.result === "any" &&
        normal.start_date === undefined &&
        normal.end_date === undefined &&
        normal.elo === undefined &&
        normal.time_classes === undefined
    );
}

export function explorerFiltersFor(
    entries: readonly ExplorerFilterEntry[],
    database: string | null,
): ExplorerFilters {
    return (
        entries.find((entry) => entry.database === database)?.filters ?? defaultExplorerFilters()
    );
}

/** Stores one database's filters as the most recently changed entry; a default set is removed. */
export function withExplorerFilters(
    entries: readonly ExplorerFilterEntry[],
    database: string,
    filters: ExplorerFilters,
): ExplorerFilterEntry[] {
    const others = entries.filter((entry) => entry.database !== database);
    if (isDefaultExplorerFilters(filters)) return others;
    return [...others, { database, filters: normalizeExplorerFilters(filters) }].slice(
        -MAX_EXPLORER_FILTER_DATABASES,
    );
}

export function withoutExplorerFilters(
    entries: readonly ExplorerFilterEntry[],
    database: string,
): ExplorerFilterEntry[] {
    return entries.filter((entry) => entry.database !== database);
}

/**
 * Database `from` was replaced by `to`: its filters follow in place, so the list never grows and
 * the bound cannot evict another database. The player goes, because player ids are
 * database-local. Filters `to` already has win.
 */
export function replaceExplorerFilterDatabase(
    entries: readonly ExplorerFilterEntry[],
    from: string,
    to: string,
): ExplorerFilterEntry[] {
    if (from === to) return [...entries];
    const targetExists = entries.some((entry) => entry.database === to);
    return entries.flatMap((entry) => {
        if (entry.database !== from) return [entry];
        if (targetExists) return [];
        const filters = normalizeExplorerFilters({ ...entry.filters, player: null });
        return isDefaultExplorerFilters(filters) ? [] : [{ database: to, filters }];
    });
}
