import { z } from "zod";
import { createZodStorage } from "./utils";
import { documentPreferences } from "./atoms/rendererState";
import {
    findByPlayerName,
    isStorablePlayerName,
    normalizePlayerName,
    parsePlayerNameEntries,
    withEntryReplaced,
} from "./playerNameLinks";

/** One player's ID in one official rating system, such as `{ system: "fide", id: "1503014" }`. */
export type PlayerSystemId = { system: string; id: string };

/**
 * The official rating-system IDs the user confirmed for one player name. The name is the link's
 * identity, compared in normalised form, as for opponent online accounts.
 */
export type PlayerRatingLink = { playerName: string; ids: PlayerSystemId[] };

export const MAX_PLAYER_RATING_LINKS = 500;
export const MAX_IDS_PER_PLAYER = 8;
const MAX_ID_LENGTH = 32;
const SYSTEM_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
/** FIDE IDs have at most 10 digits today; the native rating-history request accepts 12. */
const MAX_FIDE_ID_DIGITS = 12;

/**
 * The ID rule of every rating system this version knows. An ID of a known system that breaks its
 * rule is never stored and is dropped when read; an unknown system's ID is kept for a later
 * version as long as it fits the general bounds.
 */
export const RATING_SYSTEM_ID_RULES: Readonly<Record<string, (id: string) => boolean>> = {
    fide: (id) => id.length <= MAX_FIDE_ID_DIGITS && /^[0-9]+$/.test(id),
};

/** Whether this ID can be stored for this rating system. */
export function isStorableRatingId(system: string, id: string): boolean {
    if (!SYSTEM_PATTERN.test(system) || id.length === 0 || id.length > MAX_ID_LENGTH) return false;
    const rule = RATING_SYSTEM_ID_RULES[system];
    return rule ? rule(id) : true;
}

/** Whether a rating link can be kept under this name; the "?" placeholder of PGN is refused. */
export function isLinkablePlayerName(playerName: string | null | undefined): playerName is string {
    return isStorablePlayerName(playerName) && playerName.trim() !== "?";
}

const idSchema = z.object({ system: z.string(), id: z.string() }).strict();
const entrySchema = z.object({ playerName: z.string(), ids: z.array(z.unknown()) }).strict();

function parseLink(item: unknown): PlayerRatingLink | null {
    const parsed = entrySchema.safeParse(item);
    if (!parsed.success || !isLinkablePlayerName(parsed.data.playerName)) return null;
    const ids: PlayerSystemId[] = [];
    for (const raw of parsed.data.ids) {
        const parsedId = idSchema.safeParse(raw);
        if (!parsedId.success) continue;
        const { system, id } = parsedId.data;
        if (!isStorableRatingId(system, id) || ids.some((other) => other.system === system))
            continue;
        ids.push({ system, id });
    }
    if (ids.length === 0) return null;
    return { playerName: parsed.data.playerName, ids: ids.slice(0, MAX_IDS_PER_PLAYER) };
}

/**
 * Reads the stored links element by element: a corrupt entry drops alone, an invalid or repeated
 * system ID inside an entry drops alone, an entry left without IDs is removed, and an entry
 * repeating an earlier player name is dropped. A valid stored value parses to itself.
 */
export const playerRatingLinksSchema: z.ZodType<PlayerRatingLink[], z.ZodTypeDef, unknown> = z
    .unknown()
    .transform((value) => parsePlayerNameEntries(value, parseLink, MAX_PLAYER_RATING_LINKS));

export function findPlayerRatingLink(
    links: readonly PlayerRatingLink[],
    playerName: string | null | undefined,
): PlayerRatingLink | undefined {
    return findByPlayerName(links, playerName);
}

/** The player's ID in one rating system, if linked. */
export function linkedRatingId(
    links: readonly PlayerRatingLink[],
    playerName: string | null | undefined,
    system: string,
): string | undefined {
    return findPlayerRatingLink(links, playerName)?.ids.find((entry) => entry.system === system)
        ?.id;
}

export type RatingLinkChange =
    | { ok: true; links: PlayerRatingLink[] }
    | { ok: false; reason: "playerName" | "id" | "full" };

function replaced(links: readonly PlayerRatingLink[], link: PlayerRatingLink): PlayerRatingLink[] {
    const name = normalizePlayerName(link.playerName);
    return withEntryReplaced(
        links,
        link,
        (other) => normalizePlayerName(other.playerName) === name,
        MAX_PLAYER_RATING_LINKS,
    );
}

/**
 * Links the player to this ID in the rating system, replacing an earlier ID of the same system.
 * A name or ID the store would not read back is refused rather than stored.
 */
export function withRatingId(
    links: readonly PlayerRatingLink[],
    playerName: string,
    system: string,
    id: string,
): RatingLinkChange {
    if (!isLinkablePlayerName(playerName)) return { ok: false, reason: "playerName" };
    if (!isStorableRatingId(system, id)) return { ok: false, reason: "id" };
    const existing = findPlayerRatingLink(links, playerName);
    const others = existing?.ids.filter((entry) => entry.system !== system) ?? [];
    if (others.length >= MAX_IDS_PER_PLAYER) return { ok: false, reason: "full" };
    return {
        ok: true,
        links: replaced(links, {
            playerName: existing?.playerName ?? playerName.trim(),
            ids: [...others, { system, id }],
        }),
    };
}

/** Removes the player's ID in one rating system; a link left without IDs is removed. */
export function withoutRatingId(
    links: readonly PlayerRatingLink[],
    playerName: string,
    system: string,
): PlayerRatingLink[] {
    const existing = findPlayerRatingLink(links, playerName);
    if (!existing) return [...links];
    const ids = existing.ids.filter((entry) => entry.system !== system);
    if (ids.length === existing.ids.length) return [...links];
    if (ids.length === 0) return links.filter((link) => link !== existing);
    return replaced(links, { ...existing, ids });
}

export const PLAYER_RATING_LINKS_STORAGE_KEY = "player-rating-links";

/**
 * The official rating-system links of players, least recently changed first. Kept out of the
 * `state/atoms` barrel so the entry chunk does not carry it.
 */
export const playerRatingLinksAtom = documentPreferences.atomWithStorage<PlayerRatingLink[]>(
    PLAYER_RATING_LINKS_STORAGE_KEY,
    [],
    createZodStorage(playerRatingLinksSchema, localStorage),
);
