import type {
    DatabaseHandle,
    DbGameLookup,
    GameNote,
    NormalizedGame,
    ProposedSide,
    SheetResult,
    TrackingSheetEntry,
} from "@/bindings";
import { matchUserSide } from "@/state/ownGamesIdentity";
import { databaseGameHeaders } from "@/utils/databaseGameTree";
import type { TreeState } from "@/utils/treeReducer";
import { isCancelledError, walkSourceListing, type WalkSourceListingDeps } from "./sourceListing";
import { MAX_EXISTS_QUERY_KEYS, MAX_LOOKED_AT_GAMES } from "./gameHistory";
import { sheetUserResult } from "./gameSheet";
import {
    buildGameNoteSnapshotFromTree,
    type GameNoteBoardSnapshot,
    originFromLoadedGame,
} from "./notebook";
import { computeReviewDateKey } from "./reviewDocuments";

/**
 * Matching a tracking sheet's entries to the player's own games (tracking-sheet import, O2).
 * Everything here is local: nothing of the listing or the games is sent anywhere.
 */

/** Candidates the review offers for one entry at most, newest first. */
export const MAX_SHEET_CANDIDATES = 5;

/** Latin letters that decomposition does not reduce to a base letter, as `transliterate` in
 * `src-tauri/src/db/same_game.rs` writes them. */
const PLAIN_LETTERS: Record<string, string> = {
    ß: "ss",
    ø: "o",
    ł: "l",
    đ: "d",
    ð: "d",
    þ: "th",
    æ: "ae",
    œ: "oe",
    ı: "i",
};

/** A name's letters for comparing: lower case, without diacritics, `ß` as `ss`, `ø` as `o`. */
export function comparableName(text: string): string {
    return text
        .normalize("NFD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .replace(/\P{ASCII}/gu, (letter) => PLAIN_LETTERS[letter] ?? letter);
}

/** The words of a name, compared as `comparableName`; words without a letter are left out. */
function nameWords(text: string): string[] {
    return comparableName(text)
        .split(/[^\p{L}'-]+/u)
        .filter((word) => /\p{L}/u.test(word));
}

/**
 * The words of the surname in a PGN player name: the part before the comma (`Prassas, Nikolaos`),
 * else the last word (`Nikolaos Prassas`).
 */
export function pgnSurnameWords(name: string): string[] {
    const comma = name.indexOf(",");
    const words = nameWords(comma >= 0 ? name.slice(0, comma) : name);
    return comma >= 0 ? words : words.slice(-1);
}

/**
 * Whether the sheet's opponent names the PGN player: every word of the PGN surname is a word of
 * the sheet's name. Words of digits only, such as a birth year or a rating, are no words, so
 * `Prassas 2005` names `Prassas, Nikolaos`.
 */
export function opponentMatches(sheetOpponent: string, pgnName: string): boolean {
    const surname = pgnSurnameWords(pgnName);
    if (surname.length === 0) return false;
    const words = new Set(nameWords(sheetOpponent));
    return surname.every((word) => words.has(word));
}

/** The sheet's `YYYY-MM-DD` day as the review date key `YYYYMMDD`, or `null`. */
export function sheetDayKey(day: string | null | undefined): string | null {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day ?? "");
    return match ? `${match[1]}${match[2]}${match[3]}` : null;
}

/** One listed game that can be the game an entry describes, with the player's side in it. */
export type SheetCandidate = { row: NormalizedGame; side: ProposedSide };

/**
 * The listed `row` as a candidate for the game `entry` describes, or `null`: the player is on one
 * side, the
 * opponent's surname is named, the day equals when the entry names one (a row without a full date
 * never matches a dated entry), and the colour and the player's result agree when the entry states
 * them (a row whose result is not one of the three counts as not stated).
 */
export function candidateFor(
    entry: Pick<TrackingSheetEntry, "day" | "opponent" | "color" | "result">,
    row: NormalizedGame,
    ownNames: ReadonlySet<string>,
): SheetCandidate | null {
    const side = matchUserSide(row.white, row.black, ownNames);
    if (!side) return null;
    if (!opponentMatches(entry.opponent, side === "white" ? row.black : row.white)) return null;
    const day = sheetDayKey(entry.day);
    if (day !== null && computeReviewDateKey(row.date) !== day) return null;
    if (entry.color && entry.color !== side) return null;
    if (entry.result) {
        const rowResult = sheetUserResult(row.result, side);
        if (rowResult !== "unknown" && rowResult !== (entry.result satisfies SheetResult)) {
            return null;
        }
    }
    return { row, side };
}

/** What the matching found for one entry. */
export type SheetMatch =
    | { kind: "matched"; candidate: SheetCandidate }
    | { kind: "choose"; candidates: SheetCandidate[] }
    | { kind: "none" };

/**
 * An entry's match from its candidates (newest first): one is the game; several are the player's
 * choice when the entry names a day (at most `MAX_SHEET_CANDIDATES`), and no match without one,
 * since an undated entry counts only when one game fits.
 */
export function resolveMatch(
    entry: Pick<TrackingSheetEntry, "day">,
    candidates: readonly SheetCandidate[],
): SheetMatch {
    if (candidates.length === 1) return { kind: "matched", candidate: candidates[0] };
    if (candidates.length === 0 || sheetDayKey(entry.day) === null) return { kind: "none" };
    return { kind: "choose", candidates: candidates.slice(0, MAX_SHEET_CANDIDATES) };
}

export type SheetListingOutcome =
    | { status: "done"; matches: SheetMatch[] }
    | { status: "cancelled" }
    | { status: "failed"; error: unknown };

/**
 * Looks for every entry's game over one source's listing (newest first, at most
 * `MAX_LOOKED_AT_GAMES` rows, as the annotated-games import). A failing listing is `failed`, never "no game found".
 */
export async function matchSheetEntries(
    database: DatabaseHandle,
    entries: readonly TrackingSheetEntry[],
    ownNames: ReadonlySet<string>,
    deps: WalkSourceListingDeps,
    { signal }: { signal?: AbortSignal } = {},
): Promise<SheetListingOutcome> {
    const found: SheetCandidate[][] = entries.map(() => []);
    const outcome = await walkSourceListing(
        database,
        deps,
        (row) => {
            entries.forEach((entry, index) => {
                if (found[index].length >= MAX_SHEET_CANDIDATES) return;
                const candidate = candidateFor(entry, row, ownNames);
                if (candidate) found[index].push(candidate);
            });
            return "continue";
        },
        { maxGames: MAX_LOOKED_AT_GAMES, signal },
    );
    if (outcome.status === "cancelled" || signal?.aborted) return { status: "cancelled" };
    if (outcome.status === "failed") return { status: "failed", error: outcome.error };
    return {
        status: "done",
        matches: entries.map((entry, index) => resolveMatch(entry, found[index])),
    };
}

/** A matched game, loaded as a game note keeps it. */
export type SheetGame = {
    /**
     * Players, date, result, start position, main line and the player's side as `orientation`;
     * its `analysisKey` is the game's.
     */
    snapshot: GameNoteBoardSnapshot;
};

export interface SheetGameLoadDeps {
    getDbGame(
        database: DatabaseHandle,
        gameId: number,
        options?: { signal?: AbortSignal },
    ): Promise<DbGameLookup>;
    parsePgn(
        pgn: string,
        initialFen: string,
        options?: { signal?: AbortSignal },
    ): Promise<TreeState>;
}

export type SheetGameLoad =
    | { kind: "loaded"; game: SheetGame }
    /** The row is gone, its moves cannot be read, or a note cannot keep its start position. */
    | { kind: "unopenable"; error: unknown }
    | { kind: "cancelled" };

/**
 * Loads a matched game for its note, whatever its comments: the takeaway is in the sheet, so an
 * uncommented game is the normal case. The note opens from the player's side.
 */
export async function loadSheetGame(
    database: DatabaseHandle,
    candidate: SheetCandidate,
    deps: SheetGameLoadDeps,
    { signal, sourceId }: { signal?: AbortSignal; sourceId?: string } = {},
): Promise<SheetGameLoad> {
    let tree: TreeState;
    let loaded: DbGameLookup;
    try {
        loaded = await deps.getDbGame(database, candidate.row.id, { signal });
        if (signal?.aborted) return { kind: "cancelled" };
        if (loaded.kind !== "found") return { kind: "unopenable", error: "missing" };
        tree = await deps.parsePgn(loaded.game.moves, loaded.game.fen, { signal });
    } catch (error) {
        if (signal?.aborted || isCancelledError(error)) return { kind: "cancelled" };
        return { kind: "unopenable", error };
    }
    if (signal?.aborted) return { kind: "cancelled" };
    const headers = { ...databaseGameHeaders(loaded.game), orientation: candidate.side };
    const snapshot = await buildGameNoteSnapshotFromTree({ root: tree.root, headers });
    if (!snapshot) return { kind: "unopenable", error: "notStorable" };
    const origin = await originFromLoadedGame(sourceId, loaded.game);
    return {
        kind: "loaded",
        game: { snapshot: origin ? { ...snapshot, ...origin } : snapshot },
    };
}

export interface SheetNoteDeps {
    gameNotesExist(analysisKeys: string[]): Promise<boolean[]>;
    getGameNote(analysisKey: string): Promise<GameNote | null>;
}

/** The note stored for each game, or `null`; a failing query fails, never "no note". */
export async function storedNotes(
    keys: readonly string[],
    deps: SheetNoteDeps,
): Promise<Map<string, GameNote | null>> {
    const unique = [...new Set(keys)];
    const notes = new Map<string, GameNote | null>();
    for (let start = 0; start < unique.length; start += MAX_EXISTS_QUERY_KEYS) {
        const batch = unique.slice(start, start + MAX_EXISTS_QUERY_KEYS);
        const exists = await deps.gameNotesExist(batch);
        if (exists.length !== batch.length) throw "invalidInput";
        for (const [index, key] of batch.entries()) {
            notes.set(key, exists[index] ? await deps.getGameNote(key) : null);
        }
    }
    return notes;
}

/** What the review reads of the note a game has: what a save lays the sheet's text under. */
export type StoredNote = Pick<GameNote, "conclusion"> & {
    takeaways: readonly Pick<
        GameNote["takeaways"][number],
        "text" | "categoryId" | "movesBefore"
    >[];
};

/** What the matching of a run's entries found for one entry. */
export type SheetItemMatch =
    | { kind: "matched"; game: SheetGame; existing: StoredNote | null }
    | { kind: "choose"; candidates: SheetCandidate[] }
    | { kind: "none" }
    | { kind: "unopenable" };

export type SheetItemsOutcome =
    | { status: "done"; matches: SheetItemMatch[] }
    | { status: "cancelled" }
    /** The listing failed, or the notebook could not say which games have a note. */
    | { status: "failed"; stage: "listing" | "notes"; error: unknown };

/**
 * Matches `entries` over one source, loads each matched game and reads the note it already has
 * (tracking-sheet import, O2/O3), in the entries' order.
 */
export async function matchAndLoad(
    database: DatabaseHandle,
    entries: readonly TrackingSheetEntry[],
    ownNames: ReadonlySet<string>,
    deps: WalkSourceListingDeps & SheetGameLoadDeps & SheetNoteDeps,
    { signal, sourceId }: { signal?: AbortSignal; sourceId?: string } = {},
): Promise<SheetItemsOutcome> {
    const listed = await matchSheetEntries(database, entries, ownNames, deps, { signal });
    if (listed.status === "cancelled") return listed;
    if (listed.status === "failed")
        return { status: "failed", stage: "listing", error: listed.error };
    /** Per entry, in order. */
    const loaded: (
        | { kind: "game"; game: SheetGame }
        | Exclude<SheetItemMatch, { kind: "matched" }>
    )[] = [];
    for (const match of listed.matches) {
        if (match.kind !== "matched") {
            loaded.push(match);
            continue;
        }
        const load = await loadSheetGame(database, match.candidate, deps, { signal, sourceId });
        if (load.kind === "cancelled") return { status: "cancelled" };
        loaded.push(
            load.kind === "loaded" ? { kind: "game", game: load.game } : { kind: "unopenable" },
        );
    }
    const games = loaded.flatMap((item) => (item.kind === "game" ? [item.game] : []));
    let notes: Map<string, GameNote | null>;
    try {
        notes = await storedNotes(
            games.map((game) => game.snapshot.analysisKey),
            deps,
        );
    } catch (error) {
        if (signal?.aborted) return { status: "cancelled" };
        return { status: "failed", stage: "notes", error };
    }
    if (signal?.aborted) return { status: "cancelled" };
    return {
        status: "done",
        matches: loaded.map((item) =>
            item.kind === "game"
                ? {
                      kind: "matched",
                      game: item.game,
                      existing: notes.get(item.game.snapshot.analysisKey) ?? null,
                  }
                : item,
        ),
    };
}
