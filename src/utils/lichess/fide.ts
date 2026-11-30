import { z } from "zod";
import { tauri } from "@/platform/tauri";
import { parseNativeJsonLogged } from "./api";

// The FIDE requests of the official-ratings dialog. They live outside `api.tsx`, which the entry
// chunk carries, so they load with the dialog.

// Only the fields the FIDE rating system reads are validated.
const fidePlayerSchema = z
    .object({
        id: z.number().int().positive(),
        name: z.string(),
        federation: z.string().nullable().optional(),
        title: z.string().nullable().optional(),
        year: z.number().nullable().optional(),
        standard: z.number().nullable().optional(),
        rapid: z.number().nullable().optional(),
        blitz: z.number().nullable().optional(),
        photo: z
            .object({ small: z.string().nullable().optional() })
            .passthrough()
            .nullable()
            .optional(),
    })
    .passthrough();

export type FidePlayer = z.infer<typeof fidePlayerSchema>;

/** The most FIDE search candidates offered for one name. */
export const MAX_FIDE_CANDIDATES = 20;

/**
 * Every FIDE player Lichess finds for a name, best match first, at most `MAX_FIDE_CANDIDATES`.
 * The caller sends only names the native search accepts as names (see the FIDE rating system).
 */
export async function searchFidePlayers(name: string): Promise<FidePlayer[]> {
    const result = await tauri.getPublicLichessJson({ kind: "fide", query: name });
    const players = await parseNativeJsonLogged(
        result,
        z.array(fidePlayerSchema),
        "FIDE player search",
        "FIDE player response was rejected",
    );
    return players.slice(0, MAX_FIDE_CANDIDATES);
}

/** The FIDE player with this ID. A missing player and a failed request both reject. */
export async function getFidePlayerById(id: string): Promise<FidePlayer> {
    const result = await tauri.getPublicLichessJson({ kind: "fide", query: id });
    return parseNativeJsonLogged(
        result,
        fidePlayerSchema,
        "FIDE player lookup",
        "FIDE player response was rejected",
    );
}

export const FIDE_RATING_KINDS = ["standard", "rapid", "blitz"] as const;
export type FideRatingKind = (typeof FIDE_RATING_KINDS)[number];

/** One published monthly rating: `month` is "YYYY-MM". */
export type MonthlyRating = { month: string; rating: number };

export type FideRatingHistory = Record<FideRatingKind, MonthlyRating[]>;

// Lichess packs each monthly rating into one integer: YYYYMM followed by the 4-digit rating.
const fideRatingHistorySchema = z
    .object({
        standard: z.array(z.number().int()).optional(),
        rapid: z.array(z.number().int()).optional(),
        blitz: z.array(z.number().int()).optional(),
    })
    .passthrough();

const MIN_HISTORY_YEAR = 1970;
const MAX_HISTORY_YEAR = 2100;
const MAX_FIDE_RATING = 3500;

/**
 * Decodes Lichess's packed monthly ratings, dropping an implausible month, year or rating, and
 * returns them ordered by month; a later entry for the same month replaces an earlier one.
 */
export function decodeFideRatings(packed: readonly number[]): MonthlyRating[] {
    const byMonth = new Map<number, number>();
    for (const value of packed) {
        if (!Number.isSafeInteger(value) || value < 0) continue;
        const yearMonth = Math.floor(value / 10_000);
        const rating = value % 10_000;
        const year = Math.floor(yearMonth / 100);
        const month = yearMonth % 100;
        if (year < MIN_HISTORY_YEAR || year > MAX_HISTORY_YEAR) continue;
        if (month < 1 || month > 12) continue;
        if (rating < 1 || rating > MAX_FIDE_RATING) continue;
        byMonth.set(yearMonth, rating);
    }
    return [...byMonth.entries()]
        .sort(([a], [b]) => a - b)
        .map(([yearMonth, rating]) => ({
            month: `${Math.floor(yearMonth / 100)}-${String(yearMonth % 100).padStart(2, "0")}`,
            rating,
        }));
}

/** The FIDE player's published standard, rapid and blitz ratings by month. */
export async function getFideRatingHistory(id: string): Promise<FideRatingHistory> {
    const result = await tauri.getPublicLichessJson({ kind: "fide_ratings", player_id: id });
    const packed = await parseNativeJsonLogged(
        result,
        fideRatingHistorySchema,
        "FIDE rating history",
        "FIDE rating history was rejected",
    );
    return {
        standard: decodeFideRatings(packed.standard ?? []),
        rapid: decodeFideRatings(packed.rapid ?? []),
        blitz: decodeFideRatings(packed.blitz ?? []),
    };
}
