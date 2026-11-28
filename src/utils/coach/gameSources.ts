import type { CollectionDescriptor, DatabaseHandle } from "@/bindings";
import { findAccountDatabase } from "@/components/home/accountDatabase";
import { tauri } from "@/platform/tauri";
import {
    isMarkedGameSource,
    type MarkedGameSource,
    markedGameSourceKey,
    type OwnGamesIdentity,
} from "@/state/ownGamesIdentity";
import { getDatabases, type ManagedDatabaseInfo } from "@/utils/db";
import type { Session } from "@/utils/session";

const EXCLUDED_COLLECTION_STATUSES = new Set(["retired", "trashed", "preservedOriginal"]);

export interface LoadedGameSources {
    collectionsSupported: boolean;
    collections: CollectionDescriptor[];
    databases: ManagedDatabaseInfo[];
    unread: { filename: string; error: string }[];
}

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
    unread: readonly { filename: string; error: string }[];
    sessions: readonly Session[];
    identity: OwnGamesIdentity;
}

export interface CatalogGameSource {
    sourceId: string;
    title: string;
    markedSource: MarkedGameSource;
    automatic: boolean;
    status: "ready" | "notReady" | "missing";
    database: DatabaseHandle | null;
    databaseTitle?: string;
}

export interface ResolvedReviewSource {
    sourceId: string;
    database: DatabaseHandle;
}

export interface ResolvedSourcesSummary {
    resolved: ResolvedReviewSource[];
    missing: string[];
    allKnownSourceIds: string[];
}

/**
 * Single source-of-truth classification of all automatic, available, not-ready, and missing
 * remembered game sources (O1). Shared by the background reviewer and the Coach page.
 */
export function resolveGameSourceCatalog(params: ResolveGameSourcesParams): CatalogGameSource[] {
    const { collectionsSupported, collections, databases, unread, sessions, identity } = params;
    const items: CatalogGameSource[] = [];
    const seenIds = new Set<string>();

    const autoCollectionIds = new Set<string>();
    const autoDatabaseFiles = new Set<string>();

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
        for (const session of sessions) {
            if (session.lichess?.username) {
                const found = findAccountDatabase(listing, "lichess", session.lichess.username);
                if (found && "file" in found) autoDatabaseFiles.add(found.filename);
            }
            if (session.chessCom?.username) {
                const found = findAccountDatabase(listing, "chesscom", session.chessCom.username);
                if (found && "file" in found) autoDatabaseFiles.add(found.filename);
            }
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
                status: ready ? "ready" : "notReady",
                database: ready ? col.database : null,
                databaseTitle: col.name,
            });
        }
    }

    for (const db of databases) {
        const markedSource: MarkedGameSource = { kind: "database", fileName: db.filename };
        const sourceId = markedGameSourceKey(markedSource);
        if (seenIds.has(sourceId)) continue;
        seenIds.add(sourceId);
        const title = db.type === "success" ? db.title : db.filename;
        items.push({
            sourceId,
            title,
            markedSource,
            automatic: autoDatabaseFiles.has(db.filename),
            status: "ready",
            database: db.file,
            databaseTitle: title,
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
            status: "missing",
            database: null,
        });
    }

    return items;
}

/**
 * Resolves automatic and hand-marked active game sources for the background reviewer (O1).
 */
export function resolveActiveSources(params: ResolveGameSourcesParams): ResolvedSourcesSummary {
    const catalog = resolveGameSourceCatalog(params);
    const resolved: ResolvedReviewSource[] = [];
    const missing: string[] = [];
    const allKnownSourceIds: string[] = [];

    for (const item of catalog) {
        const active = item.automatic || isMarkedGameSource(params.identity, item.markedSource);
        if (!active) continue;
        allKnownSourceIds.push(item.sourceId);
        if (item.status === "ready" && item.database) {
            resolved.push({ sourceId: item.sourceId, database: item.database });
        } else {
            missing.push(item.sourceId);
        }
    }

    return { resolved, missing, allKnownSourceIds };
}
