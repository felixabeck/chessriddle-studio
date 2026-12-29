import type { CollectionDescriptor, DatabaseHandle } from "@/bindings";
import { findAccountDatabase } from "@/components/home/accountDatabase";
import { tauri } from "@/platform/tauri";
import {
    isExcludedGameSource,
    isMarkedGameSource,
    type MarkedGameSource,
    markedGameSourceKey,
    type OwnGamesIdentity,
    validSourceId,
} from "@/state/ownGamesIdentity";
import { lookupSourceKey, lookupSourceOf } from "@/state/coachLookup";
import { isOpponentDatabaseFile } from "@/state/opponentLinks";
import { getDatabases, type DatabaseList, type ManagedDatabaseInfo } from "@/utils/db";
import type { AccountSite, Session } from "@/utils/session";
import {
    databaseDisplayName,
    lookupDatabaseByFilename,
} from "@/components/databases/databaseLookup";

const EXCLUDED_COLLECTION_STATUSES = new Set(["retired", "trashed", "preservedOriginal"]);

export interface LoadedGameSources {
    collectionsSupported: boolean;
    collections: CollectionDescriptor[];
    databases: ManagedDatabaseInfo[];
    unread: GameSourceUnread[];
}

/** An unreadable entry of the Databases tree; a folder never names a database. */
type GameSourceUnread = { filename: string; error: string; kind?: "database" | "folder" };

export async function loadGameSources(): Promise<LoadedGameSources> {
    const [collectionsSupported, list] = await Promise.all([
        tauri.linkedCollectionsSupported(),
        getDatabases(),
    ]);
    return {
        collectionsSupported,
        collections: list.collections ?? [],
        databases: list.databases,
        unread: list.unread,
    };
}

export interface ResolveGameSourcesParams {
    collectionsSupported: boolean;
    collections: readonly CollectionDescriptor[];
    databases: readonly ManagedDatabaseInfo[];
    unread: readonly GameSourceUnread[];
    sessions: readonly Session[];
    identity: OwnGamesIdentity;
}

/**
 * The connected accounts the source catalog looks databases up by: per session its Lichess
 * account, then its Chess.com account. Nothing else of a session reaches the catalog.
 */
export function sessionAccounts(
    sessions: readonly Session[],
): { site: AccountSite; username: string }[] {
    const accounts: { site: AccountSite; username: string }[] = [];
    for (const session of sessions) {
        if (session.lichess?.username) {
            accounts.push({ site: "lichess", username: session.lichess.username });
        }
        if (session.chessCom?.username) {
            accounts.push({ site: "chesscom", username: session.chessCom.username });
        }
    }
    return accounts;
}

export interface CatalogGameSource {
    sourceId: string;
    title: string;
    markedSource: MarkedGameSource;
    /** The games of a connected account: included unless the user switched the source off. */
    automatic: boolean;
    /** Whether the reviewer reads this source: an account's source not switched off, or a marked one. */
    active: boolean;
    status: "ready" | "notReady" | "missing";
    database: DatabaseHandle | null;
    databaseTitle?: string;
}

/**
 * The database of a Coach-page catalog source that is ready, or `null` when the source is not
 * listed or not ready. Game opens from a listing (including opponent and reference databases)
 * use `resolveSourceDatabase`.
 */
export function readyGameSourceDatabase(
    catalog: readonly CatalogGameSource[],
    sourceId: string,
): { database: DatabaseHandle; databaseTitle?: string } | null {
    const found = catalog.find((source) => source.sourceId === sourceId);
    return found && found.status === "ready" && found.database
        ? { database: found.database, databaseTitle: found.databaseTitle }
        : null;
}

function listingDatabaseTitle(database: ManagedDatabaseInfo): string {
    const title =
        database.collection?.name ?? (database.type === "success" ? database.title : "") ?? "";
    return title.trim() || database.filename;
}

/** A listed database the Coach may open or attach: readable, and a collection only when ready. */
export function isReadyListingDatabase(database: ManagedDatabaseInfo): boolean {
    if (database.type !== "success") return false;
    if (database.collection && database.collection.status !== "ready") return false;
    return true;
}

/**
 * The current listing's unique readable database for a look-up source key, including opponent
 * databases. A collection that is not ready is skipped. Two matches, or none, is `null`.
 */
export async function resolveSourceDatabase(
    sourceId: string,
    options?: {
        signal?: AbortSignal;
        listDatabases?: (options?: { signal?: AbortSignal }) => Promise<DatabaseList>;
    },
): Promise<{ database: DatabaseHandle; databaseTitle?: string } | null> {
    const list = await (options?.listDatabases ?? getDatabases)(
        options?.signal ? { signal: options.signal } : {},
    );
    const matches = list.databases.filter(
        (database) =>
            isReadyListingDatabase(database) &&
            lookupSourceKey(lookupSourceOf(database)) === sourceId,
    );
    if (matches.length !== 1) return null;
    const database = matches[0];
    return { database: database.file, databaseTitle: listingDatabaseTitle(database) };
}

export interface ResolvedReviewSource {
    sourceId: string;
    database: DatabaseHandle;
}

export interface ResolvedSourcesSummary {
    resolved: ResolvedReviewSource[];
    missing: string[];
    allKnownSourceIds: string[];
    /** Sources Studio still lists that are not the player's (any more), readable or not. */
    switchedOffSourceIds: string[];
}

/**
 * Single source-of-truth classification of all automatic, available, not-ready, and missing
 * remembered game sources (O1). Shared by the background reviewer and the Coach page.
 */
export function resolveGameSourceCatalog(params: ResolveGameSourcesParams): CatalogGameSource[] {
    const { collectionsSupported, collections, databases, unread, sessions, identity } = params;
    const items: CatalogGameSource[] = [];
    const seenIds = new Set<string>();
    const isActive = (automatic: boolean, source: MarkedGameSource) =>
        automatic ? !isExcludedGameSource(identity, source) : isMarkedGameSource(identity, source);

    const autoCollectionIds = new Set<string>();
    const autoDatabaseFiles = new Set<string>();
    // Automatic account databases the lookup could not settle (a duplicate or unread copy). They
    // stay known, not ready, so the reviewer keeps their finished reviews.
    const autoUnavailableFiles = new Set<string>();

    if (collectionsSupported) {
        for (const col of collections) {
            if (col.account && !EXCLUDED_COLLECTION_STATUSES.has(col.status)) {
                autoCollectionIds.add(col.id);
            }
        }
    } else {
        const listing = {
            databases: [...databases],
            unread: [...unread],
            collections: [...collections],
        };
        for (const { site, username } of sessionAccounts(sessions)) {
            const found = findAccountDatabase(listing, site, username);
            if (found && "file" in found) autoDatabaseFiles.add(found.filename);
            else if (found?.type === "unavailable")
                found.filenames.forEach((filename) => autoUnavailableFiles.add(filename));
        }
    }

    if (collectionsSupported) {
        for (const col of collections) {
            if (EXCLUDED_COLLECTION_STATUSES.has(col.status)) continue;
            const markedSource: MarkedGameSource = { kind: "collection", id: col.id };
            const sourceId = markedGameSourceKey(markedSource);
            if (seenIds.has(sourceId)) continue;
            seenIds.add(sourceId);
            const ready = col.status === "ready" && col.database !== null;
            items.push({
                sourceId,
                title: col.name,
                markedSource,
                automatic: autoCollectionIds.has(col.id),
                active: isActive(autoCollectionIds.has(col.id), markedSource),
                status: ready ? "ready" : "notReady",
                database: ready ? col.database : null,
                databaseTitle: col.name,
            });
        }
    }

    // A database source is keyed by its leaf name. Two databases in different folders, or a
    // database beside an unreadable copy, sharing a leaf (only possible through another program)
    // make that source unavailable instead of silently choosing one.
    const sourceDatabases = databases.filter((db) => !db.collection);

    for (const db of databases) {
        // A collection's search index is listed as a database too. The collection is the source
        // the user knows, under the name they gave it; the index would show it a second time
        // under the name it was created with. An opponent's downloaded games are never the
        // user's own collection.
        if (db.collection || isOpponentDatabaseFile(db.filename)) continue;
        const markedSource: MarkedGameSource = { kind: "database", fileName: db.filename };
        const sourceId = markedGameSourceKey(markedSource);
        if (seenIds.has(sourceId)) continue;
        seenIds.add(sourceId);
        const title = databaseDisplayName(db);
        const ambiguous =
            lookupDatabaseByFilename(sourceDatabases, unread, db.filename).kind !== "found";
        const automatic =
            autoDatabaseFiles.has(db.filename) || autoUnavailableFiles.has(db.filename);
        items.push({
            sourceId,
            title,
            markedSource,
            automatic,
            active: isActive(automatic, markedSource),
            status: ambiguous ? "notReady" : "ready",
            database: ambiguous ? null : db.file,
            databaseTitle: title,
        });
    }

    for (const filename of autoUnavailableFiles) {
        const markedSource: MarkedGameSource = { kind: "database", fileName: filename };
        const sourceId = markedGameSourceKey(markedSource);
        if (seenIds.has(sourceId)) continue;
        seenIds.add(sourceId);
        items.push({
            sourceId,
            title: filename,
            markedSource,
            automatic: true,
            active: isActive(true, markedSource),
            status: "notReady",
            database: null,
        });
    }

    for (const marked of identity.sources) {
        const sourceId = markedGameSourceKey(marked);
        if (seenIds.has(sourceId)) continue;
        seenIds.add(sourceId);
        items.push({
            sourceId,
            title: marked.kind === "collection" ? marked.id : marked.fileName,
            markedSource: marked,
            automatic: false,
            active: true,
            status: "missing",
            database: null,
        });
    }

    return items;
}

/**
 * Resolves the active game sources for the background reviewer (O1): the sources of connected
 * accounts the user did not switch off, and the sources marked by hand.
 */
export function resolveActiveSources(params: ResolveGameSourcesParams): ResolvedSourcesSummary {
    const catalog = resolveGameSourceCatalog(params);
    const resolved: ResolvedReviewSource[] = [];
    const missing: string[] = [];
    const allKnownSourceIds: string[] = [];
    const switchedOff = new Set<string>();

    for (const item of catalog) {
        if (!item.active) {
            if (validSourceId(item.sourceId)) switchedOff.add(item.sourceId);
            continue;
        }
        allKnownSourceIds.push(item.sourceId);
        if (item.status === "ready" && item.database) {
            resolved.push({ sourceId: item.sourceId, database: item.database });
        } else {
            missing.push(item.sourceId);
        }
    }

    // The catalog leaves out an unreadable database that is not marked; it is still there.
    for (const { filename, kind } of params.unread) {
        if (kind === "folder") continue;
        const sourceId = markedGameSourceKey({ kind: "database", fileName: filename });
        if (!allKnownSourceIds.includes(sourceId) && validSourceId(sourceId))
            switchedOff.add(sourceId);
    }

    return { resolved, missing, allKnownSourceIds, switchedOffSourceIds: [...switchedOff] };
}
