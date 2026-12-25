import type { createStore } from "jotai";
import type { ScopedMutator } from "swr";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { publishDatabaseList } from "@/hooks/useDatabaseList";
import i18n from "@/i18n";
import { errorUnlessCancelled, safeFailureContext, warnSafely } from "@/platform/errors";
import { opponentLinksAtom, preparationColorRequestAtom } from "@/state/atoms";
import { accountsOfDownload } from "@/state/opponentLinks";
import {
    databaseTabStore,
    defaultPlayersQueryOptions,
    type DatabaseViewStoreApi,
} from "@/state/store/database";
import { type DatabaseList, databaseHandleKey, type SuccessDatabaseInfo } from "@/utils/db";
import type { PreparationColor } from "@/utils/preparationNotation";
import { type DatabaseTabTarget, databaseTabTarget, openDatabaseTab } from "./openDatabaseTab";
import { reportOpponentUnavailable } from "./opponentImportNotice";
import { type OpponentPlayer, opponentPlayers } from "./opponentLookup";
import { lookupDatabaseByFilename } from "@/components/databases/databaseLookup";

type Store = ReturnType<typeof createStore>;

/**
 * Shows the opponent's player card: Players tab, searched by name, the player selected, on the
 * Preparation card. False when a step was refused (reported by the store).
 */
function showPlayerCard(view: DatabaseViewStoreApi, player: { id: number; name: string }): boolean {
    const state = view.getState();
    return (
        state.setActiveTab("players") &&
        state.setPlayersQuery({
            name: player.name,
            range: undefined,
            // The strongest matches first. The search matches loosely, so the player himself may lie
            // beyond the first page; the table then reads the selected player by id.
            options: { ...defaultPlayersQueryOptions, sort: "games", direction: "desc" },
        }) &&
        state.setPlayersSelectedPlayer(player.id, player.name) &&
        state.setPlayersActiveTab("preparation")
    );
}

/** Opens a database tab on a player's Preparation card, on the opponent's colour. */
export function openPreparationCard(
    store: Store,
    navigate: (target: DatabaseTabTarget) => unknown,
    {
        database,
        player,
        opponentColor,
    }: {
        database: SuccessDatabaseInfo;
        player: { id: number; name: string };
        opponentColor: PreparationColor;
    },
): boolean {
    store.set(preparationColorRequestAtom, {
        cardDatabaseKey: databaseHandleKey(database.file),
        playerId: player.id,
        opponentColor,
    });
    const opened = openDatabaseTab({
        database,
        navigate,
        prepare: (view) => showPlayerCard(view, player),
    });
    if (!opened) store.set(preparationColorRequestAtom, null);
    return opened;
}

/**
 * Opens an opponent link's downloaded database on its player's Preparation card, in a new
 * database tab, or with `intoTab` in that open tab (the tab the user watched while its games were
 * updated, already retargeted to the new database). In an existing tab a refused step leaves the
 * tab on what was admitted; it never closes the tab the user is looking at.
 */
export async function openOpponentCard(
    store: Store,
    navigate: (target: DatabaseTabTarget) => unknown,
    mutateCache: ScopedMutator,
    linkId: string,
    { intoTab }: { intoTab?: string } = {},
): Promise<boolean> {
    const link = store.get(opponentLinksAtom).find((other) => other.id === linkId);
    if (!link?.database) {
        reportOpponentUnavailable(i18n.t);
        return false;
    }

    let listing: DatabaseList | undefined;
    try {
        listing = await publishDatabaseList(mutateCache);
    } catch (error) {
        notifyUnlessCancelled(i18n.t("Common.Error"), error, "database");
        return false;
    }

    const lookup = listing
        ? lookupDatabaseByFilename(listing.databases, listing.unread, link.database)
        : undefined;
    const entry = lookup?.kind === "found" ? lookup.database : undefined;
    if (!entry || entry.type !== "success") {
        reportOpponentUnavailable(i18n.t);
        return false;
    }

    let players: OpponentPlayer[];
    try {
        players = await opponentPlayers(entry.file, accountsOfDownload(link));
    } catch (cause) {
        if (errorUnlessCancelled(cause)) {
            warnSafely(
                `The players of an opponent's online games could not be read: ${safeFailureContext(cause).message}`,
            );
            reportOpponentUnavailable(i18n.t);
        }
        return false;
    }

    const player = players[0];
    if (!player) {
        reportOpponentUnavailable(i18n.t);
        return false;
    }

    const existing = intoTab === undefined ? null : databaseTabStore(intoTab);
    if (existing) {
        existing.getState().hydrateDatabase(entry);
        const shown = showPlayerCard(existing, player);
        void navigate(databaseTabTarget(intoTab!));
        return shown;
    }
    return openDatabaseTab({
        database: entry,
        navigate,
        prepare: (view) => showPlayerCard(view, player),
    });
}
