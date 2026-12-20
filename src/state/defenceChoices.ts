import { z } from "zod";
import type { DefenceChoices } from "@/utils/preparationGraph";

/** How many positions the remembered defences of all opponents cover; the oldest goes first. */
export const MAX_REMEMBERED_DEFENCES = 50;
/** How many a single preparation keeps. */
export const MAX_PREPARATION_DEFENCES = 20;
/** Longer than any `getBoardState` key or SAN. */
const MAX_POSITION_LENGTH = 100;
const MAX_SAN_LENGTH = 10;

/**
 * Reads stored choices entry by entry, dropping what is no position with a move, and keeps the
 * newest `max`. Whether the repertoire still offers a move is decided where a choice is used.
 */
export function parseDefenceChoices(value: unknown, max: number): DefenceChoices {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
    const entries = Object.entries(value).filter(
        (entry): entry is [string, string] =>
            entry[0].length <= MAX_POSITION_LENGTH &&
            typeof entry[1] === "string" &&
            entry[1].length > 0 &&
            entry[1].length <= MAX_SAN_LENGTH,
    );
    return Object.fromEntries(entries.slice(-max));
}

export const rememberedDefencesSchema: z.ZodType<DefenceChoices, z.ZodTypeDef, unknown> = z
    .unknown()
    .transform((value) => parseDefenceChoices(value, MAX_REMEMBERED_DEFENCES));

/** The choices with `san` at the position as the newest one, or without one (`null`: all moves). */
export function withDefence(
    choices: DefenceChoices,
    boardState: string,
    san: string | null,
    max: number,
): DefenceChoices {
    const entries = Object.entries(choices).filter(([position]) => position !== boardState);
    if (san !== null) entries.push([boardState, san]);
    return Object.fromEntries(entries.slice(-max));
}
