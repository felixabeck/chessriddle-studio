import type { OwnGamesRequest, PersonalToolOutcome } from "@/bindings";
import type { Atoms } from "@/state/aiTurnController";
import { ownGamesIdentityAtom, sessionsAtom } from "@/state/atoms";
import {
    MAX_OWN_NAME_LENGTH,
    MAX_OWN_NAMES,
    normalizeOwnName,
    type OwnGamesIdentity,
    type OwnNameRefusal,
    removeOwnName,
    switchGameSource,
    tryAddOwnName,
} from "@/state/ownGamesIdentity";
import type { Session } from "@/utils/session";
import { type CatalogGameSource, loadGameSources, resolveGameSourceCatalog } from "./gameSources";
import { clean, error, ok } from "./personalToolAnswer";
import { readStored, storePreference } from "./storedPreference";

const SITE_NAMES = { lichess: "Lichess", chesscom: "Chess.com" } as const;

const REFUSALS: Record<OwnNameRefusal, string> = {
    tooLong: `it is longer than ${MAX_OWN_NAME_LENGTH} characters`,
    invalid: 'it is empty, "?" or "Unknown", which never name the player',
    limit: `the player has ${MAX_OWN_NAMES} own names already, the most there can be; remove one first`,
    duplicate: "it is one of the player's own names already",
};

const quoted = (name: string) => `"${clean(name)}"`;

/** The names of connected accounts, which count as long as the account is connected. */
function accountNames(sessions: readonly Session[]): string[] {
    const names: string[] = [];
    for (const session of sessions) {
        if (session.lichess?.username) {
            names.push(`${quoted(session.lichess.username)} (${SITE_NAMES.lichess})`);
        }
        if (session.chessCom?.username) {
            names.push(`${quoted(session.chessCom.username)} (${SITE_NAMES.chesscom})`);
        }
        if (session.alias) names.push(`${quoted(session.alias)} (an account's display name)`);
    }
    return names;
}

function sourceLine(source: CatalogGameSource): string {
    const state = source.active ? "on" : "off";
    const kind = source.automatic ? "a connected account's games" : "chosen by the player";
    const status =
        source.status === "missing"
            ? "; no longer in the Library, switching it off removes it"
            : source.status === "notReady"
              ? "; not ready to be read"
              : "";
    return `- ${clean(source.sourceId)}: ${quoted(source.title)}, ${state}, ${kind}${status}`;
}

function readText(
    identity: OwnGamesIdentity,
    sessions: readonly Session[],
    catalog: CatalogGameSource[],
) {
    const accounts = accountNames(sessions);
    // Switched-on sources first, so a long Library keeps them within the answer's bound.
    const sources = [...catalog].sort((a, b) => Number(b.active) - Number(a.active));
    return [
        `The player's own names: ${identity.names.length > 0 ? identity.names.map(quoted).join(", ") : "none"}.`,
        `Names of connected accounts, which count while the account is connected: ${accounts.length > 0 ? accounts.join(", ") : "none"}.`,
        'A game is the player\'s when one of its players has one of these names, written in any case and also as "Last, First".',
        sources.length > 0
            ? "Sources (identifier: title, on or off, why):"
            : "No sources: the Library has no databases.",
        ...sources.map(sourceLine),
    ].join("\n");
}

/** The identity as one line: the names and the sources switched on. */
function summary(identity: OwnGamesIdentity, catalog: readonly CatalogGameSource[]): string {
    const on = catalog.filter((source) => source.active).map((source) => clean(source.sourceId));
    return `names: ${identity.names.length > 0 ? identity.names.map(quoted).join(", ") : "none"}; sources on: ${on.length > 0 ? on.join(", ") : "none"}`;
}

/**
 * Reads or changes what counts as the player's own games, as the "Your games" card does: the
 * player's own names and which sources are switched on. Like a setting, a change is not in the
 * Coach's change log; the player changes it back on the card. The background review follows the
 * stored identity by itself.
 */
export async function ownGames(
    atoms: Atoms,
    request: OwnGamesRequest,
    signal: AbortSignal,
): Promise<PersonalToolOutcome> {
    const loaded = await loadGameSources();
    if (signal.aborted) return error("tooSlow");
    // From here to the write nothing waits, so a change on the card meanwhile is never lost.
    const sessions = atoms.get(sessionsAtom);
    const catalogOf = (identity: OwnGamesIdentity) =>
        resolveGameSourceCatalog({ ...loaded, sessions, identity });
    const identity = readStored(atoms, ownGamesIdentityAtom);

    let next: OwnGamesIdentity;
    switch (request.action) {
        case "read":
            return ok(readText(identity, sessions, catalogOf(identity)));
        case "addName": {
            const added = tryAddOwnName(identity, request.name);
            if ("refusal" in added) {
                return ok(
                    `${quoted(request.name)} was not added: ${REFUSALS[added.refusal]}. Nothing was changed.`,
                );
            }
            next = added.identity;
            break;
        }
        case "removeName": {
            next = removeOwnName(identity, request.name);
            if (next === identity) {
                const wanted = normalizeOwnName(request.name);
                const account = sessions.some((session) =>
                    [session.lichess?.username, session.chessCom?.username, session.alias].some(
                        (name) => wanted !== null && normalizeOwnName(name) === wanted,
                    ),
                );
                return ok(
                    account
                        ? `${quoted(request.name)} is the name of a connected account: it counts while the account is connected, and it is disconnected on the Accounts page. Nothing was changed.`
                        : `${quoted(request.name)} is not one of the player's own names. Nothing was changed.`,
                );
            }
            break;
        }
        case "switchSource": {
            const catalog = catalogOf(identity);
            const source = catalog.find((candidate) => candidate.sourceId === request.source);
            if (!source) {
                return ok(
                    `No source has the identifier ${quoted(request.source)}; read lists them. Nothing was changed.`,
                );
            }
            if (source.active === request.on) {
                return ok(
                    `${quoted(source.title)} is ${request.on ? "on" : "off"} already. Nothing was changed.`,
                );
            }
            next = switchGameSource(identity, source, request.on);
            if (next === identity) {
                // A full list of chosen sources refuses one more.
                return ok(
                    `${quoted(source.title)} could not be switched on: too many sources are chosen; switch one off first. Nothing was changed.`,
                );
            }
            break;
        }
    }
    if (!storePreference(atoms, ownGamesIdentityAtom, next)) return error("notStored");
    return ok(
        `Changed. Before: ${summary(identity, catalogOf(identity))}. Now: ${summary(next, catalogOf(next))}. The background review follows the change by itself.`,
    );
}
