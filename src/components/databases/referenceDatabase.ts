import type { DatabaseHandle } from "@/bindings";
import {
    catalogBuildId,
    catalogDatabaseFilename,
    catalogRootRow,
    combinedSourceEntries,
    expectedCatalogSources,
    installedCatalogCopy,
    type CombinedDatabaseInfo,
    type DatabaseCatalogEntry,
    type DownloadableDatabaseInfo,
    type ManagedDatabaseInfo,
} from "@/utils/db";
import type { CarryChoicesTo } from "./databaseReplacement";

/** What the install does with one source database. */
export type SourceStep =
    | { action: "reuse"; entry: DownloadableDatabaseInfo; file: DatabaseHandle }
    | { action: "replace"; entry: DownloadableDatabaseInfo; file: DatabaseHandle }
    | { action: "download"; entry: DownloadableDatabaseInfo };

/** Why a source stops the install before anything is deleted or downloaded. */
export type SourceBlock = {
    title: string;
    reason: "folder" | "unreadable" | "busy" | "preparing";
};

export type ReferencePlan =
    | { blocked: SourceBlock }
    | {
          blocked?: undefined;
          steps: SourceStep[];
          catalogSources: Record<string, string>;
          /** Bytes the downloads and the build need on disk, about twice the sources' size. */
          requiredBytes: number;
      };

/**
 * Plans an install of `combined` with the `selected` optional sources. A source
 * copy in a folder, an unreadable copy at its leaf, a copy the Library is still
 * preparing, or a source whose own card is downloading blocks the install, as
 * does the current title's leaf already taken by another copy. These checks need
 * no download and run before anything is deleted.
 */
export function planReferenceInstall(
    catalog: readonly DatabaseCatalogEntry[],
    combined: CombinedDatabaseInfo,
    selected: readonly string[],
    databases: readonly ManagedDatabaseInfo[],
    workspaceFilenames: readonly string[],
    isDownloading: (entry: DownloadableDatabaseInfo) => boolean,
): ReferencePlan {
    const { required, optional } = combinedSourceEntries(catalog, combined);
    const entries = [...required, ...optional.filter((entry) => selected.includes(entry.title))];
    const target = catalogDatabaseFilename(combined.title);
    const installedCombined = installedCatalogCopy(databases, combined);
    if (installedCombined?.filename !== target) {
        const elsewhere = databases.find(
            (database) =>
                database.filename === target &&
                (database.parent != null || database.collection != null),
        );
        if (elsewhere) return { blocked: { title: combined.title, reason: "folder" } };
        if (workspaceFilenames.includes(target)) {
            return { blocked: { title: combined.title, reason: "unreadable" } };
        }
    }
    const steps: SourceStep[] = [];
    for (const entry of entries) {
        const leaf = catalogDatabaseFilename(entry.title);
        if (isDownloading(entry)) return { blocked: { title: entry.title, reason: "busy" } };
        const elsewhere = databases.find(
            (database) =>
                database.filename === leaf &&
                (database.parent != null || database.collection != null),
        );
        if (elsewhere) return { blocked: { title: entry.title, reason: "folder" } };
        const copy = installedCatalogCopy(databases, entry);
        if (copy) {
            steps.push({
                action: copy.catalog_release === catalogBuildId(entry.credit) ? "reuse" : "replace",
                entry,
                file: copy.file,
            });
        } else if (preparingSource(databases, entry.title)) {
            return { blocked: { title: entry.title, reason: "preparing" } };
        } else if (workspaceFilenames.includes(leaf)) {
            return { blocked: { title: entry.title, reason: "unreadable" } };
        } else {
            steps.push({ action: "download", entry });
        }
    }
    return {
        steps,
        catalogSources: expectedCatalogSources(catalog, combined, selected),
        requiredBytes: 2 * entries.reduce((sum, entry) => sum + entry.storage_size, 0),
    };
}

/** A source the install downloaded or reused is not a readable root copy in the Library afterwards. */
export class MissingSourceError extends Error {
    constructor(readonly title: string) {
        super(`${title} is not in the Library`);
        this.name = "MissingSourceError";
    }
}

/**
 * Whether the Library lists the root copy of a catalog source as not ready yet: a
 * database Studio opens for the first time, a freshly downloaded one included, is
 * checked and possibly upgraded in the background and reads as upgrading or busy
 * until that finishes.
 */
function preparingSource(databases: readonly ManagedDatabaseInfo[], title: string): boolean {
    const row = catalogRootRow(databases, { title });
    return row?.type === "error" && row.transient !== undefined;
}

/** Pause between Library reads while a source is still being prepared. */
export const SOURCE_SETTLE_INTERVAL_MS = 1000;
/** How long the install waits for its sources to be ready before it gives up. */
export const SOURCE_SETTLE_LIMIT_MS = 30 * 60 * 1000;

export interface ReferenceInstallActions {
    /** Library delete of one database (clears renderer state that names it). */
    deleteDatabase: (file: DatabaseHandle) => Promise<void>;
    /**
     * Deletes a database this install replaces, and returns what gives its stored choices (star,
     * explorer filters) to the new copy.
     */
    deleteForReplacement: (file: DatabaseHandle) => Promise<CarryChoicesTo>;
    /**
     * Downloads a source through its own card's job, so that card shows the progress, and
     * reloads the Library before it settles, so a later failure leaves it listed for a retry.
     * `carryTo` receives the new copy of a replaced source.
     */
    download: (entry: DownloadableDatabaseInfo, carryTo?: CarryChoicesTo) => Promise<void>;
    /**
     * Reloads the Library and returns its databases. It is called again while a source is
     * still being prepared, so it must not be cancelled by the Library's own refreshes.
     */
    reload: () => Promise<readonly ManagedDatabaseInfo[]>;
    /**
     * Builds and returns the target from the base (first) and the further sources. `expectedGames` is the
     * sum of their game counts: the build reads every one of those games once, so it is the
     * total its progress counts towards.
     */
    build: (
        base: DatabaseHandle,
        sources: DatabaseHandle[],
        catalogSources: Record<string, string>,
        expectedGames: number,
    ) => Promise<DatabaseHandle>;
    /** Reports a failure to remove a source after a successful build. */
    onRemoveFailure: (title: string, cause: unknown) => void;
    /** Resolves after `ms` milliseconds. */
    wait: (ms: number) => Promise<void>;
}

/**
 * Reads the Library until no source of the install is still being prepared, or
 * until {@link SOURCE_SETTLE_LIMIT_MS} has passed, and returns the last listing: a
 * source read once, right after its download, may not be ready yet although
 * nothing is wrong with it.
 */
async function listingWithReadySources(
    steps: readonly SourceStep[],
    actions: ReferenceInstallActions,
): Promise<readonly ManagedDatabaseInfo[]> {
    for (let waited = 0; ; waited += SOURCE_SETTLE_INTERVAL_MS) {
        const databases = await actions.reload();
        const preparing = steps.some((step) => preparingSource(databases, step.entry.title));
        if (!preparing || waited >= SOURCE_SETTLE_LIMIT_MS) return databases;
        await actions.wait(SOURCE_SETTLE_INTERVAL_MS);
    }
}

/**
 * Runs a planned install: removes the installed combined database (an update),
 * replaces outdated sources, downloads missing ones, waits until the Library has
 * them ready, builds, and only after a
 * successful build removes the sources when asked to. Each new copy takes over the
 * stored choices of the one it replaced. A failure stops the run; the sources installed so far stay, so a retry reuses them.
 */
export async function runReferenceInstall(
    steps: readonly SourceStep[],
    catalogSources: Record<string, string>,
    options: { installed: DatabaseHandle | null; removeSources: boolean },
    actions: ReferenceInstallActions,
): Promise<void> {
    const carryInstalledTo =
        options.installed && (await actions.deleteForReplacement(options.installed));
    for (const step of steps) {
        const carryTo =
            step.action === "replace" ? await actions.deleteForReplacement(step.file) : undefined;
        if (step.action !== "reuse") await actions.download(step.entry, carryTo);
    }
    const databases = await listingWithReadySources(steps, actions);
    const copies = steps.map((step) => {
        const copy = installedCatalogCopy(databases, step.entry);
        if (!copy) throw new MissingSourceError(step.entry.title);
        return copy;
    });
    const files = copies.map((copy) => copy.file);
    const [base, ...sources] = files;
    const expectedGames = copies.reduce((sum, copy) => sum + copy.game_count, 0);
    const built = await actions.build(base, sources, catalogSources, expectedGames);
    carryInstalledTo?.(built);
    if (!options.removeSources) return;
    for (const [index, step] of steps.entries()) {
        try {
            await actions.deleteDatabase(files[index]);
        } catch (cause) {
            actions.onRemoveFailure(step.entry.title, cause);
        }
    }
}
