import { tauri } from "@/platform/tauri";
import databaseCatalogDocument from "@/catalogs/databases.json?raw";
import databaseCatalogSignature from "@/catalogs/databases.json.minisig?raw";
import puzzleCatalogDocument from "@/catalogs/puzzles.json?raw";
import puzzleCatalogSignature from "@/catalogs/puzzles.json.minisig?raw";
import { z } from "zod";
import useSWR, { type Arguments, type ScopedMutator } from "swr";
import type {
    BookMark,
    DatabaseFolderDescriptor,
    DatabaseFolderHandle,
    DatabaseInfo,
    DatabaseInfoResult,
    DatabaseHandle,
    DatabaseRootHandle,
    DatabaseUnreadKind,
    DbGameLookup,
    GameListQuery,
    NormalizedGame,
    Player,
    PlayerQuery,
    PositionSearchQuery,
    PositionStats,
    PuzzleDatabaseInfo,
    QueryResponse,
    ReviewTimeClass,
    SiteTimeControls,
} from "@/bindings";
import { capabilityKey } from "@/utils/pathCapabilities";
import { collectSequential } from "@/utils/collectSequential";
import { dateOrderKey } from "@/utils/pgnDate";
import { loadSignedCatalog } from "@/utils/signedCatalog";
import {
    type AppError,
    logFailureSafely,
    normalizeError,
    safeFailureContext,
} from "@/platform/errors";
import i18n from "i18next";
import { getDefaultStore } from "jotai";
import { fileWorkspaceAtom } from "@/state/atoms";
import { ELO_FILTER_MAX, normalizeRange } from "@/state/explorerFilters";

export { ELO_FILTER_MAX, normalizeRange };

export const NAME_SEARCH_DEBOUNCE_MS = 250;

export type SuccessDatabaseInfo = Extract<DatabaseInfo, { type: "success" }> & {
    collection?: import("@/bindings").CollectionDescriptor;
};
export type ManagedDatabaseInfo = DatabaseInfo & {
    file: DatabaseHandle;
    collection?: import("@/bindings").CollectionDescriptor;
    /** The folder holding the database; absent or `null` directly in the Databases root. */
    parent?: DatabaseFolderHandle | null;
};
export type DatabaseUnreadRow = {
    filename: string;
    error: string;
    kind: DatabaseUnreadKind;
    parent: DatabaseFolderHandle | null;
};
export type DatabaseList = {
    databases: ManagedDatabaseInfo[];
    /** Every folder of the Databases tree. */
    folders: DatabaseFolderDescriptor[];
    unread: DatabaseUnreadRow[];
    /** Every `.db3` leaf in the Databases tree, including unread and retired files hidden from `databases`; never a folder name. */
    workspaceFilenames: string[];
    root: DatabaseRootHandle;
    /** Absent when linked collections are unsupported, rather than an empty authoritative listing. */
    collections?: import("@/bindings").CollectionDescriptor[];
};

/**
 * The list without a database whose deletion committed: its row and one
 * occurrence of its leaf name go, so the Add database card stops calling it
 * installed even when the reload after the deletion fails.
 */
export function withoutDeletedDatabase(
    list: DatabaseList | undefined,
    deleted: DatabaseHandle,
): DatabaseList | undefined {
    const removed = list?.databases.find((database) => sameDatabaseHandle(database.file, deleted));
    if (!list || !removed) return list;
    // A linked collection's name is not a workspace leaf.
    const leafIndex = removed.collection ? -1 : list.workspaceFilenames.indexOf(removed.filename);
    return {
        ...list,
        databases: list.databases.filter((database) => database !== removed),
        workspaceFilenames: list.workspaceFilenames.filter((_, index) => index !== leafIndex),
    };
}

/** Collect original cache keys through SWR's public matcher without changing or revalidating them. */
export async function collectSWRKeys(
    mutate: ScopedMutator,
    matches: (key: Arguments) => boolean,
): Promise<Arguments[]> {
    const keys: Arguments[] = [];
    await mutate((key) => {
        if (matches(key)) keys.push(key);
        return false;
    });
    return keys;
}

/** Error::InvalidInput from src-tauri/src/db/migrations.rs validate_existing_database. */
export const DATABASE_NOT_INITIALIZED = "Invalid input: Database has not been initialized yet";

/**
 * Who made a catalog database and on which terms Studio redistributes it: a
 * licence, or the author's permission while the author names no licence.
 */
export type DatabaseCredit = {
    author: string;
    website: string;
    /** Release the hosted file was made from, as `YYYY-MM`. */
    release?: string;
    /**
     * A re-issue of the same release (2 or more; absent is the first issue), e.g. the cleaned
     * file of a release that was first hosted uncleaned. See `catalogBuildId`.
     */
    edition?: number;
    /** Project that converted the source into the hosted `.db3`. */
    convertedBy?: string;
    /** Copies of one game and unusable games were removed in the conversion. */
    cleaned?: true;
} & (
    | { license: { name: string; url: string }; permission?: never }
    | { permission: true; license?: never }
);

export type DownloadableDatabaseInfo = {
    kind?: "download";
    title: string;
    description: string;
    player_count: number;
    game_count: number;
    storage_size: number;
    downloadLink: string;
    sha256: string;
    signature: string;
    credit?: DatabaseCredit;
};

/**
 * A catalog database Studio builds on the user's computer from other catalog
 * entries (never hosted as one file): `sources` always, each `optionalSources`
 * entry when the user ticks it.
 */
export type CombinedDatabaseInfo = {
    kind: "combined";
    title: string;
    description: string;
    sources: string[];
    optionalSources: string[];
    /** Earlier catalog titles whose workspace leaves still count as this entry. */
    formerTitles?: string[];
};

/** Catalog title and earlier titles that still occupy this entry's install identity. */
export type CatalogLeafIdentity = {
    title: string;
    formerTitles?: readonly string[];
};

export type DatabaseCatalogEntry = DownloadableDatabaseInfo | CombinedDatabaseInfo;

export function isCombinedCatalogEntry(entry: DatabaseCatalogEntry): entry is CombinedDatabaseInfo {
    return entry.kind === "combined";
}

/** A puzzle database advertised by the bundled signed catalog.
 *
 * Unlike locally installed puzzle databases, a catalog entry has no path
 * capability. It becomes a local database only after the native download has
 * verified and installed it.
 */
export type DownloadablePuzzleDatabase = Pick<
    PuzzleDatabaseInfo,
    "title" | "description" | "puzzleCount"
> & {
    /** JSON cannot represent the native bigint storage size. */
    storageSize: number;
    downloadLink: string;
    sha256: string;
    signature: string;
};

const httpsUrlSchema = z
    .string()
    .url()
    .refine((value) => value.startsWith("https://"), "credit links must be https");

const databaseCreditBase = z.object({
    author: z.string().min(1),
    website: httpsUrlSchema,
    release: z
        .string()
        .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
        .optional(),
    edition: z.number().int().min(2).optional(),
    convertedBy: z.string().min(1).optional(),
    cleaned: z.literal(true).optional(),
});

/** Exactly one of `license` and `permission: true`; neither and both fail closed. */
const databaseCreditSchema: z.ZodType<DatabaseCredit> = z.union([
    databaseCreditBase
        .extend({ license: z.object({ name: z.string().min(1), url: httpsUrlSchema }).strict() })
        .strict(),
    databaseCreditBase.extend({ permission: z.literal(true) }).strict(),
]);

const downloadableDatabaseSchema: z.ZodType<DownloadableDatabaseInfo, z.ZodTypeDef, unknown> = z
    .object({
        title: z.string().min(1),
        description: z.string().default(""),
        player_count: z.number(),
        game_count: z.number(),
        storage_size: z.number(),
        downloadLink: z.string().url(),
        sha256: z.string().regex(/^[a-fA-F0-9]{64}$/),
        signature: z.string().min(1),
        credit: databaseCreditSchema.optional(),
        kind: z.literal("download").optional(),
    })
    .passthrough();

const combinedDatabaseSchema: z.ZodType<CombinedDatabaseInfo, z.ZodTypeDef, unknown> = z
    .object({
        kind: z.literal("combined"),
        title: z.string().min(1),
        description: z.string().default(""),
        sources: z.array(z.string().min(1)).min(1),
        optionalSources: z.array(z.string().min(1)).default([]),
        formerTitles: z.array(z.string().min(1)).default([]),
    })
    .strict();

/**
 * The bundled database catalog. Fails closed unless every title is unique and
 * every source a combined entry names is a download entry of the same catalog.
 */
export const downloadableDatabaseManifestSchema: z.ZodType<
    DatabaseCatalogEntry[],
    z.ZodTypeDef,
    unknown
> = z
    .array(z.union([combinedDatabaseSchema, downloadableDatabaseSchema]))
    .superRefine((entries, context) => {
        const titles = new Set<string>();
        const addTitle = (title: string) => {
            if (titles.has(title)) {
                context.addIssue({ code: "custom", message: `duplicate title ${title}` });
            }
            titles.add(title);
        };
        for (const entry of entries) {
            addTitle(entry.title);
            if (isCombinedCatalogEntry(entry)) {
                for (const former of entry.formerTitles ?? []) addTitle(former);
            }
        }
        const downloads = new Set(
            entries.filter((entry) => !isCombinedCatalogEntry(entry)).map((entry) => entry.title),
        );
        for (const entry of entries) {
            if (!isCombinedCatalogEntry(entry)) continue;
            const names = [...entry.sources, ...entry.optionalSources];
            for (const name of names) {
                if (!downloads.has(name)) {
                    context.addIssue({
                        code: "custom",
                        message: `${entry.title} names ${name}, which is no download entry`,
                    });
                }
            }
            if (new Set(names).size !== names.length) {
                context.addIssue({ code: "custom", message: `${entry.title} repeats a source` });
            }
        }
    });

const downloadablePuzzleDatabaseSchema: z.ZodType<DownloadablePuzzleDatabase> = z
    .object({
        title: z.string().min(1),
        description: z.string(),
        puzzleCount: z.number().int().nonnegative(),
        storageSize: z.number().int().nonnegative(),
        downloadLink: z.string().url(),
        sha256: z.string().regex(/^[a-fA-F0-9]{64}$/),
        signature: z.string().min(1),
    })
    .strict();

/** Stable renderer identity for an opaque database capability.
 *
 * Handles are values, not strings: UI controls need a string key while native
 * commands must keep the original branded object. Keep that conversion at the
 * boundary instead of leaking path-shaped values through state.
 */
export function databaseHandleKey(handle: DatabaseHandle): string {
    return capabilityKey(handle);
}

export function sameDatabaseHandle(
    left: DatabaseHandle | null | undefined,
    right: DatabaseHandle | null | undefined,
): boolean {
    return left !== undefined && left !== null && right !== undefined && right !== null
        ? databaseHandleKey(left) === databaseHandleKey(right)
        : left === right;
}

export function databaseHandleFromKey(
    databases: readonly ManagedDatabaseInfo[],
    key: string | null,
): DatabaseHandle | null {
    if (!key) return null;
    return databases.find((database) => databaseHandleKey(database.file) === key)?.file ?? null;
}

export function defaultDatabaseProgressId(downloadLink: string): string {
    return `db:${downloadLink}`;
}

export function defaultPuzzleDatabaseProgressId(downloadLink: string): string {
    return `puzzle_db:${downloadLink}`;
}

export const puzzleDatabaseExtension = ".db3";

/** Workspace leaf a catalog game database downloads to; the native download refuses an existing one. */
export function catalogDatabaseFilename(title: string): string {
    return `${title}.db3`;
}

/** Current and former workspace leaves of a catalog entry. */
export function catalogDatabaseFilenames(entry: CatalogLeafIdentity): string[] {
    return [entry.title, ...(entry.formerTitles ?? [])].map(catalogDatabaseFilename);
}

/** Whether a catalog entry already occupies a workspace leaf, including a former title. */
export function catalogLeafOccupied(
    workspaceFilenames: readonly string[],
    entry: CatalogLeafIdentity,
): boolean {
    return catalogDatabaseFilenames(entry).some((leaf) => workspaceFilenames.includes(leaf));
}

/** Puzzle workspace leaf a catalog puzzle database downloads to. */
export function catalogPuzzleFilename(title: string): string {
    return `${title}${puzzleDatabaseExtension}`;
}

/**
 * A catalog card is installed when its download leaf already exists in the
 * workspace root, the same condition under which the native download refuses.
 * The file's own `Info.Title` is editable and need not equal the catalog title
 * (the June 2025 Lumbra file says "LumbrasGigaBase"), so the title is not an install
 * identity. Unread and retired leaves count: they still occupy the name.
 */
export function manifestDatabaseInstallCard(
    workspaceFilenames: readonly string[],
    manifest: { downloadLink: string; title: string },
): { progressId: string; initInstalled: boolean } {
    return {
        progressId: defaultDatabaseProgressId(manifest.downloadLink),
        initInstalled: workspaceFilenames.includes(catalogDatabaseFilename(manifest.title)),
    };
}

/**
 * The catalog entry an installed workspace database was downloaded from, by the
 * same download-leaf identity `manifestDatabaseInstallCard` uses. Collections
 * are never catalog downloads, whatever their name.
 */
export function catalogEntryForInstalledDatabase<T extends CatalogLeafIdentity>(
    catalog: readonly T[],
    database: Pick<ManagedDatabaseInfo, "filename" | "collection">,
): T | undefined {
    if (database.collection) return undefined;
    return catalog.find((entry) => catalogDatabaseFilenames(entry).includes(database.filename));
}

/**
 * The title the Library and explorer show for a catalog copy: the current
 * catalog title when the file still carries a former catalog title, otherwise
 * the file's own title (a name the user chose stays).
 */
export function publishedCatalogTitle(
    database: Pick<ManagedDatabaseInfo, "filename" | "collection"> & { title: string },
    catalog: readonly CatalogLeafIdentity[],
): string {
    const entry = catalogEntryForInstalledDatabase(catalog, database);
    if (entry && (entry.formerTitles ?? []).includes(database.title)) return entry.title;
    return database.title;
}

type SuccessManagedDatabase = Extract<ManagedDatabaseInfo, { type: "success" }>;

/**
 * The build id of a catalog file: its release (`YYYY-MM`), and for a re-issue of that release
 * `YYYY-MM.N`. The conversion writes it into `Info.CatalogRelease` and a merge records it per
 * source in `Info.CatalogSources`, so every installed-copy comparison uses it.
 */
export function catalogBuildId(
    credit: Pick<DatabaseCredit, "release" | "edition"> | null | undefined,
): string | undefined {
    if (!credit?.release) return undefined;
    return credit.edition ? `${credit.release}.${credit.edition}` : credit.release;
}

/**
 * The installed copy of an older release of a catalog database, which the card
 * may replace: the readable database at the catalog download leaf in the
 * workspace root whose `catalog_release` (written when Studio converted it)
 * differs from the catalog's build id. Older catalog files carry none.
 * Unread leaves, linked collections and copies in a folder are never replaced.
 */
export function outdatedCatalogInstall(
    databases: readonly ManagedDatabaseInfo[],
    manifest: { title: string; credit?: Pick<DatabaseCredit, "release" | "edition"> },
): SuccessManagedDatabase | null {
    const build = catalogBuildId(manifest.credit);
    if (!build) return null;
    const copy = installedCatalogCopy(databases, manifest);
    return copy && copy.catalog_release !== build ? copy : null;
}

/**
 * The credit to show for an installed catalog copy: a copy of another release
 * keeps author, website and licence but not the catalog's release and converter,
 * which describe the file Studio offers now.
 */
export function installedCatalogCredit(
    credit: DatabaseCredit,
    installedRelease: string | null | undefined,
): DatabaseCredit {
    if (!credit.release || installedRelease === catalogBuildId(credit)) return credit;
    const {
        release: _release,
        edition: _edition,
        convertedBy: _convertedBy,
        cleaned: _cleaned,
        ...shared
    } = credit;
    return shared;
}

/** Progress id of a combined card, distinct from every download id (`db:<link>`). */
export function combinedDatabaseProgressId(title: string): string {
    return `db-combined:${title}`;
}

/**
 * The download entries a combined entry draws on, in the combined entry's order;
 * the first required source is the base of the build.
 */
export function combinedSourceEntries(
    catalog: readonly DatabaseCatalogEntry[],
    combined: CombinedDatabaseInfo,
): { required: DownloadableDatabaseInfo[]; optional: DownloadableDatabaseInfo[] } {
    const byTitle = new Map(
        catalog
            .filter((entry): entry is DownloadableDatabaseInfo => !isCombinedCatalogEntry(entry))
            .map((entry) => [entry.title, entry]),
    );
    const entries = (titles: readonly string[]) =>
        titles.flatMap((title) => {
            const entry = byTitle.get(title);
            return entry ? [entry] : [];
        });
    return { required: entries(combined.sources), optional: entries(combined.optionalSources) };
}

/** Catalog title → release of the sources a build with the `selected` optional sources reads. */
export function expectedCatalogSources(
    catalog: readonly DatabaseCatalogEntry[],
    combined: CombinedDatabaseInfo,
    selected: readonly string[],
): Record<string, string> {
    const { required, optional } = combinedSourceEntries(catalog, combined);
    return Object.fromEntries(
        [...required, ...optional.filter((entry) => selected.includes(entry.title))].map(
            (entry) => [entry.title, catalogBuildId(entry.credit) ?? ""],
        ),
    );
}

/**
 * The Library row at a catalog entry's leaf in the Databases root, readable or
 * not; linked collections and copies in a folder are never it.
 */
export function catalogRootRow(
    databases: readonly ManagedDatabaseInfo[],
    entry: CatalogLeafIdentity,
): ManagedDatabaseInfo | null {
    const leaves = catalogDatabaseFilenames(entry);
    const current = catalogDatabaseFilename(entry.title);
    const atRoot = (database: ManagedDatabaseInfo) =>
        !database.collection && !database.parent && leaves.includes(database.filename);
    return (
        databases.find((database) => atRoot(database) && database.filename === current) ??
        databases.find(atRoot) ??
        null
    );
}

/** The readable root copy at a catalog entry's leaf, as the Lumbra update finds it. */
export function installedCatalogCopy(
    databases: readonly ManagedDatabaseInfo[],
    entry: CatalogLeafIdentity,
): SuccessManagedDatabase | null {
    const row = catalogRootRow(databases, entry);
    return row?.type === "success" ? row : null;
}

/**
 * Whether an installed combined database differs from what the card would
 * build now: no recorded sources, another release of one, or another set.
 */
export function combinedUpdateNeeded(
    installed: { catalog_sources?: Partial<Record<string, string>> | null } | null,
    expected: Record<string, string>,
): boolean {
    if (!installed) return false;
    const recorded = installed.catalog_sources;
    if (!recorded) return true;
    const keys = Object.keys(expected);
    return (
        Object.keys(recorded).length !== keys.length ||
        keys.some((title) => recorded[title] !== expected[title])
    );
}

/**
 * The credits an installed combined database shows: each recorded source's
 * catalog credit (with release and converter only when the recorded release is
 * the catalog's), or the default sources' credits without release when the
 * database recorded none.
 */
export function combinedInstalledCredits(
    catalog: readonly DatabaseCatalogEntry[],
    combined: CombinedDatabaseInfo,
    recorded: Partial<Record<string, string>> | null | undefined,
): { title: string; credit: DatabaseCredit }[] {
    const { required, optional } = combinedSourceEntries(catalog, combined);
    const entries = recorded
        ? [...required, ...optional].filter((entry) => entry.title in recorded)
        : required;
    return entries.flatMap((entry) =>
        entry.credit
            ? [
                  {
                      title: entry.title,
                      credit: installedCatalogCredit(entry.credit, recorded?.[entry.title]),
                  },
              ]
            : [],
    );
}

export function manifestPuzzleDatabaseInstallCard(
    installed: readonly Pick<PuzzleDatabaseInfo, "title">[],
    manifest: { downloadLink: string; title: string },
): { progressId: string; initInstalled: boolean } {
    return {
        progressId: defaultPuzzleDatabaseProgressId(manifest.downloadLink),
        initInstalled: installed.some(
            (database) => database.title.replace(puzzleDatabaseExtension, "") === manifest.title,
        ),
    };
}

export type Sides = "WhiteBlack" | "BlackWhite" | "Any";

/**
 * A game list query as the native side receives it: a full Elo band is no Elo filter, and the
 * sort and direction are always set. Every native call that reads or locates rows of the game
 * list sends this form, so they all see the same list.
 */
export function nativeGameListQuery(query: GameListQuery): GameListQuery {
    return {
        ...query,
        range1: normalizeRange(query.range1),
        range2: normalizeRange(query.range2),
        options: {
            ...query.options,
            skipCount: query.options?.skipCount ?? false,
            sort: query.options?.sort || "id",
            direction: query.options?.direction || "desc",
        },
    };
}

export async function query_games(
    db: DatabaseHandle,
    query: GameListQuery,
    options?: { signal?: AbortSignal },
): Promise<QueryResponse<NormalizedGame[]>> {
    return await tauri.getGames(db, nativeGameListQuery(query), options);
}

export async function query_players(
    db: DatabaseHandle,
    query: PlayerQuery,
    options?: { signal?: AbortSignal },
): Promise<QueryResponse<Player[]>> {
    return await tauri.getPlayers(
        db,
        {
            ...query,
            range: normalizeRange(query.range),
            options: {
                ...query.options,
                skipCount: query.options.skipCount || false,
            },
        } satisfies PlayerQuery,
        options,
    );
}

function databaseReadErrorMessage(permission: boolean, missing: boolean): string {
    if (permission) return i18n.t("Databases.LoadError.Permission");
    if (missing) return i18n.t("Databases.LoadError.Missing");
    return i18n.t("Databases.LoadError.Title");
}

export async function getDatabases(options: { signal?: AbortSignal } = {}): Promise<DatabaseList> {
    const store = getDefaultStore();
    const workspace = store.get(fileWorkspaceAtom);
    const root = (await tauri.getDatabaseWorkspace()).root;
    const databases = await tauri.listWorkspaceDatabases(root, options);
    const linkedSupported = await tauri.linkedCollectionsSupported();
    const collections = linkedSupported
        ? await tauri.listLinkedCollections(workspace, options)
        : [];
    const retired = new Set(
        collections.flatMap((collection) =>
            collection.retiredDatabase ? [databaseHandleKey(collection.retiredDatabase)] : [],
        ),
    );
    const listed = databases.entries.filter(
        (database) => !retired.has(databaseHandleKey(database.handle)),
    );
    const { values } = await collectSequential(
        listed,
        async (database, index): Promise<ManagedDatabaseInfo> => ({
            ...(await getDatabase(database.handle, database.filename, index, options.signal)),
            parent: database.parent,
        }),
        { signal: options.signal, operation: "getDatabases metadata" },
    );
    for (const collection of collections) {
        if (collection.status === "trashed" && !collection.account) continue;
        if (collection.status === "retired" || !collection.database) continue;
        if (collection.status !== "ready") {
            values.push({
                type: "error",
                file: collection.database,
                filename: collection.name,
                indexed: false,
                error: i18n.t("Collections.Unavailable", {
                    defaultValue:
                        "The search index is unavailable. Retry, or select the collection's source file again.",
                }),
                collection,
            });
            continue;
        }
        const database = await getDatabase(
            collection.database,
            collection.name,
            values.length,
            options.signal,
        );
        values.push({ ...database, collection });
    }
    const catalog = bundledCatalogLeafIdentities();
    return {
        databases: values.map((database) =>
            database.title === undefined
                ? database
                : {
                      ...database,
                      title: publishedCatalogTitle({ ...database, title: database.title }, catalog),
                  },
        ),
        folders: databases.folders,
        collections: linkedSupported ? collections : undefined,
        root,
        workspaceFilenames: [
            ...databases.entries.map((database) => database.filename),
            ...databases.unread
                .filter((entry) => entry.kind === "database")
                .map((database) => database.filename),
        ],
        unread: databases.unread.map(({ filename, category, kind, parent }) => ({
            filename,
            kind,
            parent,
            error:
                kind === "folder"
                    ? unreadFolderMessage(category)
                    : databaseReadErrorMessage(
                          category === "permission",
                          category === "missing-resource",
                      ),
        })),
    };
}

/** Why a folder of the Databases tree is shown without its contents. */
function unreadFolderMessage(category: string): string {
    return category === "resource-limit"
        ? i18n.t("Library.Folders.TooDeep", {
              defaultValue: "This folder is nested too deeply to show what it holds.",
          })
        : i18n.t("Library.Folders.Unreadable", {
              defaultValue: "This folder could not be read.",
          });
}

export function databaseMetadataFailureMessage(
    metadata: Exclude<DatabaseInfoResult, { status: "ready" }>,
): string {
    if (metadata.status === "upgrading") return i18n.t("Databases.Upgrading.Description");
    if (metadata.status === "busy") return i18n.t("Databases.Busy.Description");
    return metadata.reason === "disk-full"
        ? i18n.t("Databases.UpgradeFailed.DiskFull")
        : metadata.message;
}

async function getDatabase(
    file: DatabaseHandle,
    filename: string,
    itemIndex: number,
    signal?: AbortSignal,
): Promise<ManagedDatabaseInfo> {
    const transientRow = (
        transient: "upgrading" | "busy",
        title?: string | null,
    ): ManagedDatabaseInfo => ({
        type: "error",
        file,
        filename,
        indexed: false,
        transient,
        error: databaseMetadataFailureMessage({ status: transient, filename, title: null }),
        ...(title ? { title } : {}),
    });
    try {
        const metadata = await tauri.getDbInfo(file);
        if (metadata.status === "upgrading") return transientRow("upgrading", metadata.title);
        if (metadata.status === "busy") return transientRow("busy");
        if (metadata.status === "upgrade-failed")
            return {
                type: "error",
                file,
                filename,
                indexed: false,
                upgradeFailed: true,
                error: databaseMetadataFailureMessage(metadata),
            };
        const { status: _status, ...info } = metadata;
        return { type: "success", ...info, file };
    } catch (cause) {
        const normalized = normalizeError(cause);
        const databaseAdmission = normalized.databaseAdmission === true;
        const primaryFailure = safeFailureContext(cause);
        if (signal?.aborted || primaryFailure.category === "cancelled") throw cause;
        if (normalized.databaseBusy === true) return transientRow("busy");
        const logContext = {
            operation: "getDatabases metadata",
            itemIndex,
            filename,
            primaryFailure,
        };
        await logFailureSafely(
            `getDatabases metadata item ${itemIndex} (${filename}) failed: ${primaryFailure.message}`,
            logContext,
            "Database metadata logging failed",
        );
        let error: string;
        if (databaseAdmission) {
            error = i18n.t("Databases.LoadError.Admission");
        } else if (primaryFailure.message === DATABASE_NOT_INITIALIZED) {
            error = i18n.t("Databases.ImportUnfinished");
        } else {
            error = databaseReadErrorMessage(
                primaryFailure.category === "permission",
                primaryFailure.category === "not-found",
            );
        }
        return {
            type: "error",
            file,
            filename,
            indexed: false,
            error,
            ...(databaseAdmission ? { databaseAdmission: true } : {}),
        };
    }
}

export function useDefaultDatabases(opened: boolean) {
    const { data, error, isLoading } = useSWR(opened ? "default-dbs" : null, async () => {
        return await getDefaultDatabases();
    });
    return {
        defaultDatabases: data,
        error,
        isLoading,
    };
}

/**
 * Titles from the bundled catalog JSON, without verifying the signature.
 * Library listing uses this so a former catalog title can be shown under the
 * current name without an extra native verify on every refresh.
 */
function bundledCatalogLeafIdentities(): CatalogLeafIdentity[] {
    try {
        const parsed = downloadableDatabaseManifestSchema.safeParse(
            JSON.parse(databaseCatalogDocument) as unknown,
        );
        return parsed.success ? parsed.data : [];
    } catch {
        return [];
    }
}

/** Bundled default database catalog; throws `CatalogVerificationError` when its signature fails. */
export async function getDefaultDatabases(): Promise<DatabaseCatalogEntry[]> {
    return await loadSignedCatalog(
        databaseCatalogDocument,
        databaseCatalogSignature,
        downloadableDatabaseManifestSchema,
    );
}

/** Bundled default puzzle catalog; throws `CatalogVerificationError` when its signature fails. */
export async function getDefaultPuzzleDatabases(): Promise<DownloadablePuzzleDatabase[]> {
    return await loadSignedCatalog(
        puzzleCatalogDocument,
        puzzleCatalogSignature,
        z.array(downloadablePuzzleDatabaseSchema),
    );
}

export interface Opening {
    move: string;
    white: number;
    black: number;
    draw: number;
    unknown?: number;
    /** Local databases only: games per calendar year. */
    year_counts?: PositionStats["year_counts"];
    /** Local databases only: rated games by rating band. */
    rating_bands?: PositionStats["rating_bands"];
    /** ChessBase books only: the players' average rating. */
    average_rating?: number | null;
    /** ChessBase books only: the move's annotation as a NAG number. */
    annotation?: number | null;
    /** ChessBase books only: how the book's author marked the move. */
    mark?: BookMark | null;
}

export type LocalOptions = {
    path: DatabaseHandle | null;
    fen: string;
    type: "exact" | "partial";
    player: number | null;
    /** Database identity that owns the database-local player id. */
    player_database?: string;
    color: "white" | "black";
    start_date?: string;
    end_date?: string;
    result: "any" | "whitewon" | "draw" | "blackwon";
    /** Elo band both players must satisfy, with the full band meaning no filter. */
    elo?: [number, number];
    /**
     * The time classes a game must count as (`src-tauri/src/db/time_class.rs`); absent for every
     * game. A game without a readable time control counts by its event name, else as classical.
     */
    time_classes?: ReviewTimeClass[];
    include_unknown_results?: boolean;
    sample_order?: NonNullable<PositionSearchQuery["sampleOrder"]>;
    /** The time controls a game must carry, by the site it was played on. */
    site_time_controls?: SiteTimeControls;
};

export function getEffectiveLocalPlayer(
    options: Pick<LocalOptions, "player" | "player_database">,
    database: DatabaseHandle | null,
): number | null {
    return database && options.player_database === databaseHandleKey(database)
        ? options.player
        : null;
}

/** The game a lookup by game number found; a missing one is a failure with its own message. */
export function foundDatabaseGame(lookup: DbGameLookup): NormalizedGame {
    if (lookup.kind === "missing") {
        throw {
            category: "not-found",
            message: i18n.t("Databases.Game.NoLongerExists"),
        } satisfies AppError;
    }
    return lookup.game;
}

/**
 * The games of one or more ids of a player in one tournament, either colour, in playing order
 * (date, then round). A game between two of the ids has no side to score and is left out, as in
 * `get_player_tournaments`. One read per id; any failed read fails the whole list.
 */
export async function getPlayerTournamentGames(
    file: DatabaseHandle,
    tournamentId: number,
    playerIds: readonly number[],
    signal?: AbortSignal,
): Promise<NormalizedGame[]> {
    const responses = await Promise.all(
        playerIds.map((player1) =>
            query_games(
                file,
                {
                    options: { direction: "asc", sort: "id", skipCount: true },
                    tournamentId,
                    player1,
                    sides: "Any",
                },
                { signal },
            ),
        ),
    );
    const ids = new Set(playerIds);
    const games = new Map<number, NormalizedGame>();
    for (const response of responses) {
        for (const game of response.data) {
            if (ids.has(game.white_id) && ids.has(game.black_id)) continue;
            games.set(game.id, game);
        }
    }
    return [...games.values()].sort(comparePlayingOrder);
}

function comparePlayingOrder(a: NormalizedGame, b: NormalizedGame): number {
    const date = dateOrderKey(a.date).localeCompare(dateOrderKey(b.date));
    if (date !== 0) return date;
    const round = (game: NormalizedGame) => Number.parseFloat(game.round ?? "") || 0;
    return round(a) - round(b) || a.id - b.id;
}

export async function searchPosition(options: LocalOptions, tab: string, signal?: AbortSignal) {
    // One band applied to both colours: position search bounds White by range1, Black by range2.
    const elo = normalizeRange(options.elo);
    const player = getEffectiveLocalPlayer(options, options.path);
    return await tauri.searchPosition(
        options.path!,
        {
            player1: options.color === "white" ? player : undefined,
            player2: options.color === "black" ? player : undefined,
            position: {
                fen: options.fen,
                type_: options.type,
            },
            startDate: options.start_date,
            endDate: options.end_date,
            ...(options.result !== "any" ? { wantedResult: options.result } : {}),
            ...(elo ? { range1: elo, range2: elo } : {}),
            ...(options.time_classes ? { timeClasses: options.time_classes } : {}),
            ...(options.include_unknown_results !== undefined
                ? { includeUnknownResults: options.include_unknown_results }
                : {}),
            ...(options.sample_order !== undefined ? { sampleOrder: options.sample_order } : {}),
            ...(options.site_time_controls ? { siteTimeControls: options.site_time_controls } : {}),
        } satisfies PositionSearchQuery,
        tab,
        { signal },
    );
}

/**
 * Whether official ratings may be written into this database: only a loaded one that is not a
 * linked collection's search index (which is never written). Unknown counts as not writable.
 */
export function databaseIsWritable(database: { collection?: unknown } | null | undefined): boolean {
    return database != null && database.collection == null;
}
