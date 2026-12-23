import { z } from "zod";
import { DIGEST64 } from "@/utils/digest64";
import type { DefenceChoices, PreparationTicks } from "@/utils/preparationGraph";
import { MAX_PREPARATION_DEFENCES, parseDefenceChoices } from "./defenceChoices";
import { opponentLinkIdOfFile } from "./opponentLinks";
import {
    isStorablePlayerName,
    MAX_PLAYER_NAME_LENGTH,
    normalizePlayerName,
    parseUniqueEntries,
    withEntryReplaced,
} from "./playerNameLinks";

/**
 * Preparations the user started, one per opponent, database and the opponent's colour (an
 * opponent's downloaded online games count as one database): the settings and how far the training
 * got, never the lines themselves. They are read again from the user's files and the opponent's
 * games whenever the preparation opens.
 */

/** At most this many are kept; the least recently changed goes first. */
export const MAX_SAVED_PREPARATIONS = 30;
/** Ticks of one preparation, groups and lines together. */
export const MAX_SAVED_TICKS = 100;
/** Positions the progress counts. */
export const MAX_PROGRESS_POSITIONS = 400;
/** A preparation left alone for this long starts its progress anew. */
const FRESH_START_MS = 30 * 24 * 60 * 60 * 1000;

/** A file name cannot be longer. */
const MAX_DATABASE_FILE_LENGTH = 255;

const entrySchema = z.object({
    id: z.string().uuid(),
    playerName: z.string().trim().min(1).max(MAX_PLAYER_NAME_LENGTH),
    /**
     * File name of the opponent's database when the training started; the path may change, and an
     * opponent's online games get a new file with every update (see `ownerKey`).
     */
    database: z.string().min(1).max(MAX_DATABASE_FILE_LENGTH),
    opponentColor: z.enum(["white", "black"]),
    period: z.union([z.literal("auto"), z.literal(1), z.literal(3), z.literal(5), z.null()]),
    source: z.enum(["otb", "online", "both"]),
    minGames: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(5)]),
    scope: z.enum(["fill", "strict", "all"]),
    minutes: z.union([
        z.literal(10),
        z.literal(15),
        z.literal(20),
        z.literal(30),
        z.literal(45),
        z.literal(60),
    ]),
    choices: z.unknown().transform((value) => parseDefenceChoices(value, MAX_PREPARATION_DEFENCES)),
    ticks: z.unknown().transform(parseTicks),
    startedAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
    /** Digests of the positions the progress counts. */
    positions: z
        .unknown()
        .transform((value) =>
            Array.isArray(value)
                ? value
                      .filter(
                          (item): item is string => typeof item === "string" && DIGEST64.test(item),
                      )
                      .slice(0, MAX_PROGRESS_POSITIONS)
                : [],
        ),
});

export type SavedPreparation = z.infer<typeof entrySchema>;
/** What the user sets for one opponent in one colour; `source` as chosen, not what is available. */
export type PreparationSettings = Pick<
    SavedPreparation,
    "period" | "source" | "minGames" | "scope" | "minutes" | "choices" | "ticks"
>;
/** Which preparation an entry belongs to. */
export type PreparationOwner = Pick<SavedPreparation, "playerName" | "database" | "opponentColor">;

/** The newest choices; what is stored must read back. */
function boundedChoices(choices: DefenceChoices): DefenceChoices {
    return Object.fromEntries(Object.entries(choices).slice(-MAX_PREPARATION_DEFENCES));
}

/** The settings of an opponent never prepared for. */
export function defaultPreparationSettings(
    remembered: DefenceChoices,
    minutes: PreparationSettings["minutes"],
): PreparationSettings {
    return {
        period: "auto",
        source: "otb",
        minGames: 1,
        scope: "fill",
        minutes,
        choices: boundedChoices(remembered),
        ticks: { groups: {}, lines: {} },
    };
}

export function savedSettings({
    period,
    source,
    minGames,
    scope,
    minutes,
    choices,
    ticks,
}: SavedPreparation): PreparationSettings {
    return { period, source, minGames, scope, minutes, choices, ticks };
}

/** The newest ticks, at most `MAX_SAVED_TICKS` together, groups before lines. */
export function boundedTicks({ groups, lines }: PreparationTicks): PreparationTicks {
    const kept = Object.entries(groups).slice(-MAX_SAVED_TICKS);
    const room = MAX_SAVED_TICKS - kept.length;
    return {
        groups: Object.fromEntries(kept),
        lines: room > 0 ? Object.fromEntries(Object.entries(lines).slice(-room)) : {},
    };
}

function parseTicks(value: unknown): PreparationTicks {
    const read = (part: unknown) =>
        typeof part === "object" && part !== null && !Array.isArray(part)
            ? Object.fromEntries(
                  Object.entries(part).filter(
                      (entry): entry is [string, boolean] =>
                          DIGEST64.test(entry[0]) && typeof entry[1] === "boolean",
                  ),
              )
            : {};
    const { groups, lines } = (value ?? {}) as Partial<Record<"groups" | "lines", unknown>>;
    return boundedTicks({ groups: read(groups), lines: read(lines) });
}

/** Downloaded online games belong to their opponent link, whichever file holds them now. */
function ownerKey({ playerName, database, opponentColor }: PreparationOwner): string {
    return JSON.stringify([
        normalizePlayerName(playerName),
        opponentLinkIdOfFile(database) ?? database,
        opponentColor,
    ]);
}

/**
 * Reads the stored list. An invalid element and one repeating an id are dropped; of several with
 * one owner the newest, which is the last, stays.
 */
export const savedPreparationsSchema: z.ZodType<SavedPreparation[], z.ZodTypeDef, unknown> = z
    .unknown()
    .transform((value) => {
        const entries = parseUniqueEntries<SavedPreparation>(
            value,
            (item) => {
                const parsed = entrySchema.safeParse(item);
                return parsed.success ? parsed.data : null;
            },
            Number.POSITIVE_INFINITY,
            [(entry) => entry.id],
        );
        const lastOfOwner = new Map(entries.map((entry) => [ownerKey(entry), entry]));
        return entries
            .filter((entry) => lastOfOwner.get(ownerKey(entry)) === entry)
            .slice(-MAX_SAVED_PREPARATIONS);
    });

export function findSavedPreparation(
    entries: readonly SavedPreparation[],
    owner: PreparationOwner,
): SavedPreparation | undefined {
    const key = ownerKey(owner);
    return entries.find((entry) => ownerKey(entry) === key);
}

/** What a started training stores. */
export type StartedPreparation = Omit<SavedPreparation, "id" | "startedAt" | "updatedAt">;

/**
 * Stores a started training under its owner, as the most recently changed entry. Its progress goes
 * on from the first start, or begins anew when the preparation was left alone for a month. A name
 * that cannot be stored changes nothing.
 */
export function withStartedPreparation(
    entries: readonly SavedPreparation[],
    started: StartedPreparation,
    now: number,
    newId: string,
): SavedPreparation[] {
    if (!isStorablePlayerName(started.playerName)) return [...entries];
    const known = findSavedPreparation(entries, started);
    const entry: SavedPreparation = {
        ...started,
        playerName: started.playerName.trim(),
        choices: boundedChoices(started.choices),
        ticks: boundedTicks(started.ticks),
        positions: started.positions.slice(0, MAX_PROGRESS_POSITIONS),
        id: known?.id ?? newId,
        startedAt: known && now - known.updatedAt <= FRESH_START_MS ? known.startedAt : now,
        updatedAt: now,
    };
    return withEntryReplaced(
        entries,
        entry,
        (other) => ownerKey(other) === ownerKey(entry),
        MAX_SAVED_PREPARATIONS,
    );
}

/** Changes the settings of an entry that exists; its place and progress stay. */
export function withSavedSettings(
    entries: readonly SavedPreparation[],
    owner: PreparationOwner,
    settings: Partial<PreparationSettings>,
): SavedPreparation[] {
    const key = ownerKey(owner);
    return entries.map((entry) =>
        ownerKey(entry) === key
            ? {
                  ...entry,
                  ...settings,
                  choices: boundedChoices(settings.choices ?? entry.choices),
                  ticks: boundedTicks(settings.ticks ?? entry.ticks),
              }
            : entry,
    );
}

export function withoutSavedPreparation(
    entries: readonly SavedPreparation[],
    id: string,
): SavedPreparation[] {
    return entries.filter((entry) => entry.id !== id);
}
