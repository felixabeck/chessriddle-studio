import { requiredEngineSettings } from "@/components/engines/engineOptions";
import { engineColorSchema } from "@/utils/engineColors";
import { tauri } from "@/platform/tauri";
import type { Platform } from "@/platform/native";
import { CatalogVerificationError, loadSignedCatalog } from "@/utils/signedCatalog";
import useSWR from "swr";
import { z } from "zod";
import type {
    EngineHandle,
    EngineImageHandle,
    EngineResourceHandle,
    EngineOption,
    EngineConfig,
    EngineOptions,
    GoMode,
    InstalledEngineResult,
} from "@/bindings";

/**
 * How many lines the engine is asked for (UCI `MultiPV`), read with `parseInt` semantics (a
 * leading integer counts, a fraction truncates); 1 when unset or that integer is below 1.
 */
export function engineMultiPv(settings: EngineOption[]): number {
    const option = settings.findLast((o) => o.name === "MultiPV");
    const value = option?.type === "string" ? Number.parseInt(option.value, 10) : Number.NaN;
    return Number.isInteger(value) && value >= 1 ? value : 1;
}

export function setEngineMultiPv(settings: EngineOption[], count: number): EngineOption[] {
    return settings.map((option) =>
        option.name === "MultiPV" && option.type === "string"
            ? { ...option, value: String(count || 1) }
            : option,
    );
}

/** The UCI option asking the engine to report win/draw/loss chances with each score. */
const WIN_DRAW_LOSS_OPTION = "UCI_ShowWDL";

/**
 * Options for a whole-game review run: the stored options with `UCI_ShowWDL` switched on, so the
 * saved review carries the draw chance whatever the live-display setting says. Option names are
 * case-insensitive in UCI. An engine without the option ignores it, as with `UCI_Chess960`.
 */
export function withWinDrawLoss(settings: readonly EngineOption[]): EngineOption[] {
    const lower = WIN_DRAW_LOSS_OPTION.toLowerCase();
    return [
        ...settings.filter((option) => option.name.toLowerCase() !== lower),
        { type: "string", name: WIN_DRAW_LOSS_OPTION, value: "true" },
    ];
}

/** Defaults for the settings every local engine entry needs. */
export function requiredEngineSettingsDefaults(config: EngineConfig): EngineOption[] {
    return config.options
        .filter((option) => requiredEngineSettings.includes(option.value.name))
        .filter((option) => option.type !== "button")
        .map((option) => ({
            type: "string" as const,
            name: option.value.name,
            value: String(option.value.default ?? ""),
        }));
}

/** Mirrors native `MAX_ENGINE_LIMIT` (src-tauri/src/engine/types.rs), the shared cap for Time (ms) and Depth (plies). */
export const MAX_GO_TIME_OR_DEPTH = 86_400_000;
/** Mirrors native `GoMode::Nodes(u32)` in src-tauri/src/engine/types.rs. */
export const MAX_GO_NODES = 4_294_967_295;

const boundedDepthGoModeSchema = z.object({
    t: z.literal("Depth"),
    c: z.number().int().min(1).max(MAX_GO_TIME_OR_DEPTH),
});
const boundedTimeGoModeSchema = z.object({
    t: z.literal("Time"),
    c: z.number().int().min(1).max(MAX_GO_TIME_OR_DEPTH),
});
const boundedNodesGoModeSchema = z.object({
    t: z.literal("Nodes"),
    c: z.number().int().min(1).max(MAX_GO_NODES),
});

/** Depth/Time/Nodes only (no Infinite or PlayersTime), each within the native GoMode::validate bounds. */
export const boundedGoModeSchema = z.union([
    boundedDepthGoModeSchema,
    boundedTimeGoModeSchema,
    boundedNodesGoModeSchema,
]);
export type BoundedGoMode = z.infer<typeof boundedGoModeSchema>;

/** An engine opponent without a clock thinks this long per move, as Lichess and Chess.com computers do. */
export const DEFAULT_GAME_ENGINE_MOVE_TIME_MS = 3_000;
export const DEFAULT_GAME_ENGINE_GO: BoundedGoMode = {
    t: "Time",
    c: DEFAULT_GAME_ENGINE_MOVE_TIME_MS,
};

export function effectiveGameGo(go: GoMode | null | undefined): BoundedGoMode {
    const parsed = boundedGoModeSchema.safeParse(go);
    return parsed.success ? parsed.data : DEFAULT_GAME_ENGINE_GO;
}

/** Persistence-acceptance schema: deliberately unbounded and without `.catch`, because engine owner
 *  storage (`src/state/engineOwnerStorage.ts` parseHydratableOwner) only hydrates a key when parsing
 *  leaves the stored value unchanged. Playable values are derived with `effectiveGameGo` /
 *  `boundedGoModeSchema`. */
export const goModeSchema: z.ZodSchema<GoMode> = z.union([
    z.object({
        t: z.literal("Depth"),
        c: z.number(),
    }),
    z.object({
        t: z.literal("Time"),
        c: z.number(),
    }),
    z.object({
        t: z.literal("Nodes"),
        c: z.number(),
    }),
    z.object({
        t: z.literal("Infinite"),
    }),
]);

export const engineResourceHandleSchema: z.ZodType<EngineResourceHandle> = z.object({
    id: z.object({ id: z.string().min(1) }),
    kind: z.enum(["file", "directory"]),
    displayName: z.string().min(1),
});
export const engineSettingsSchema: z.ZodType<EngineOption[]> = z.array(
    z.discriminatedUnion("type", [
        z.object({ type: z.literal("string"), name: z.string(), value: z.string() }),
        z.object({
            type: z.literal("resource"),
            name: z.string(),
            resources: z.array(engineResourceHandleSchema).min(1),
        }),
    ]),
);

export type EngineSettings = z.infer<typeof engineSettingsSchema>;

export function isEngineResourcePathOptionName(name: string): boolean {
    return name.toLocaleLowerCase().includes("path");
}

function isEngineResourceFileOptionName(name: string): boolean {
    return name.toLocaleLowerCase().includes("file");
}

export function isEngineResourceOptionName(name: string): boolean {
    return isEngineResourcePathOptionName(name) || isEngineResourceFileOptionName(name);
}

/** Stockfish's "Debug Log File". The picker can only name an existing file, so it is not offered. */
export function isEngineLogFileOptionName(name: string): boolean {
    return name.toLowerCase() === "debug log file";
}

const persistedEngineSettingsSchema = engineSettingsSchema.transform((settings) => {
    const collapsed = new Map<string, EngineOption>();
    for (const option of settings) {
        collapsed.set(option.name, option);
    }
    return [...collapsed.values()].filter(
        (option) => option.type === "resource" || !isEngineResourceOptionName(option.name),
    );
});

export const engineImageHandleSchema: z.ZodType<EngineImageHandle> = z.object({
    id: z.object({ id: z.string().min(1) }),
    kind: z.literal("engineImage"),
});

const engineHandleSchema: z.ZodType<EngineHandle> = z.object({
    id: z.object({ id: z.string().min(1) }),
    kind: z.literal("engine"),
});

export const localEngineSchema = z.object({
    type: z.literal("local"),
    id: z.string().default(() => crypto.randomUUID()),
    // Absent means never assessed; null means assessed and not a legacy claim.
    // An object keeps this record's historical identity and whether its group was ambiguous.
    legacyAssessment: z
        .object({ identity: z.string(), ambiguous: z.boolean() })
        .nullable()
        .optional(),
    name: z.string(),
    version: z.string(),
    handle: engineHandleSchema,
    // A catalog build's file name, or the name the program from the user's own file reported.
    filename: z.string().min(1),
    imageHandle: engineImageHandleSchema.nullish(),
    color: engineColorSchema.nullish(),
    elo: z.number().nullish(),
    downloadSize: z.number().nullish(),
    downloadLink: z.string().nullish(),
    loaded: z.boolean().nullish(),
    go: goModeSchema.nullish(),
    enabled: z.boolean().nullish(),
    settings: persistedEngineSettingsSchema.nullish(),
});

export type LocalEngine = z.output<typeof localEngineSchema>;

export function isManifestEngineInstalled(
    installed: readonly LocalEngine[],
    manifest: { downloadLink?: string | null },
): boolean {
    const link = manifest.downloadLink;
    return Boolean(link) && installed.some((engine) => engine.downloadLink === link);
}

export function defaultEngineProgressId(downloadLink: string): string {
    return `engine:${downloadLink}`;
}

export function manifestEngineInstallCard(
    installed: readonly LocalEngine[],
    manifest: { downloadLink?: string | null },
): { progressId: string | null; initInstalled: boolean } {
    const link = manifest.downloadLink;
    if (!link) {
        return { progressId: null, initInstalled: false };
    }
    return {
        progressId: defaultEngineProgressId(link),
        initInstalled: isManifestEngineInstalled(installed, { downloadLink: link }),
    };
}

export const bundledEngineImagePath = z
    .string()
    .regex(/^\/engines\/[A-Za-z0-9._-]+\.(png|svg|jpe?g|webp)$/);

/**
 * The bundled catalog document is authenticated by a detached minisign signature over its exact
 * bytes. Per-entry signatures still authenticate only the download URL and SHA-256; the backend
 * remains the containment boundary for `path`.
 */
export const defaultEngineManifestSchema = z
    .object({
        type: z.literal("local"),
        name: z.string().min(1),
        version: z.string(),
        path: z
            .string()
            .min(1)
            // DEFENCE IN DEPTH: mirror the backend's relative-component checks; the backend
            // remains the containment boundary (`engine_relative_components` in
            // `src-tauri/src/infra/path_authority/mod.rs`).
            .refine(
                (path) =>
                    !path.includes("\0") &&
                    !path.includes("\\") &&
                    !path.startsWith("/") &&
                    !/^[A-Za-z]:/.test(path) &&
                    !path.includes("//") &&
                    !path.endsWith("/") &&
                    path.split("/").every((segment) => segment !== "." && segment !== ".."),
                "path must contain only relative, non-traversing components",
            ),
        downloadLink: z.string().url(),
        sha256: z.string().regex(/^[a-fA-F0-9]{64}$/),
        signature: z.string().min(1),
        // Catalog portraits are bundled under public/engines/. Remote URLs are rejected so
        // display cannot fetch extra hosts and CSP img-src does not need widening.
        image: bundledEngineImagePath.optional(),
        imageUrl: bundledEngineImagePath.optional(),
        os: z.enum([
            "linux",
            "macos",
            "ios",
            "freebsd",
            "dragonfly",
            "netbsd",
            "openbsd",
            "solaris",
            "android",
            "windows",
        ]),
        bmi2: z.boolean(),
        // What a player should know before installing it; the card shows a translated sentence.
        note: z.enum(["humanLike", "needsNvidia", "strongest"]).optional(),
    })
    .passthrough();

/** Entry from the verified catalog, used for installation and portraits, never persisted as an engine. */
export type DefaultEngine = Omit<LocalEngine, "handle" | "filename"> & {
    path: string;
    sha256: string;
    signature: string;
    imageUrl?: string;
    os: z.infer<typeof defaultEngineManifestSchema>["os"];
    bmi2: boolean;
    note?: z.infer<typeof defaultEngineManifestSchema>["note"];
};

const remoteEngineSchema = z.object({
    type: z.enum(["chessdb", "lichess"]),
    id: z.string().default(() => crypto.randomUUID()),
    name: z.string(),
    url: z.string(),
    imageHandle: engineImageHandleSchema.nullish(),
    color: engineColorSchema.nullish(),
    loaded: z.boolean().nullish(),
    enabled: z.boolean().nullish(),
    go: goModeSchema.nullish(),
    settings: persistedEngineSettingsSchema.nullish(),
});

export type RemoteEngine = z.output<typeof remoteEngineSchema>;

export const engineSchema = z.union([localEngineSchema, remoteEngineSchema]);
export type Engine = z.output<typeof engineSchema>;

export function parsePersistedEngineJson(value: string) {
    let parsed: unknown;
    try {
        parsed = JSON.parse(value);
    } catch {
        return { success: false as const };
    }
    return engineSchema.safeParse(parsed);
}

export async function stopEngine(
    engine: LocalEngine,
    tab: string,
    generation: string,
): Promise<boolean> {
    return tauri.stopEngine(engine.id, tab, generation);
}

export function prepareEngineSearch(engine: LocalEngine, tab: string): Promise<string> {
    return tauri.prepareEngineSearch(engine.id, engine.handle, tab);
}

export async function releaseEngineSearch(
    engine: LocalEngine,
    tab: string,
    generation: string,
): Promise<void> {
    await tauri.releaseEngineSearch(engine.id, tab, generation);
}

export async function killEngine(engine: LocalEngine, tab: string): Promise<void> {
    await tauri.killEngine(engine.id, tab);
}

export async function retireEngine(engine: LocalEngine): Promise<void> {
    await tauri.retireEngine(engine.id);
}

/** Runs the search to its end; its lines arrive through `subscribeBestMoves`. */
export function getBestMoves(
    engine: LocalEngine,
    tab: string,
    goMode: GoMode,
    options: EngineOptions,
    generation: string,
): Promise<null> {
    return tauri.getBestMoves(engine.id, engine.handle, tab, goMode, options, generation);
}

/** Raised when the bundled engine catalog does not match its release signature. */
export class EngineCatalogVerificationError extends CatalogVerificationError {
    constructor(cause: unknown) {
        super(cause, "engine catalog signature verification failed");
        this.name = "EngineCatalogVerificationError";
    }
}

/** The local CPU-capability IPC failed; no catalog build can safely be offered. */
export class EngineCapabilityQueryError extends Error {
    constructor(cause: unknown) {
        super("engine CPU-capability query failed", { cause });
        this.name = "EngineCapabilityQueryError";
    }
}

export async function loadDefaultEngineCatalog(
    document?: string,
    signature?: string,
): Promise<DefaultEngine[]> {
    // Startup recovery needs engine schemas and application helpers, but no catalog lookup.
    // Load signed catalog bytes on demand for installation, upgrades or saved-engine portraits.
    const [catalogDocument, catalogSignature] = await Promise.all([
        document ?? import("@/catalogs/engines.json?raw").then((module) => module.default),
        signature ?? import("@/catalogs/engines.json.minisig?raw").then((module) => module.default),
    ]);
    let parsed: z.infer<typeof defaultEngineManifestSchema>[];
    try {
        parsed = await loadSignedCatalog(
            catalogDocument,
            catalogSignature,
            z.array(defaultEngineManifestSchema),
        );
    } catch (error) {
        // Keep the engine-specific type so AddEngine maps it to its catalog error.
        if (error instanceof CatalogVerificationError) {
            throw new EngineCatalogVerificationError(error.cause);
        }
        throw error;
    }
    return parsed.map((engine) => {
        const imageUrl = engine.imageUrl ?? engine.image;
        return (imageUrl ? { ...engine, imageUrl } : engine) as unknown as DefaultEngine;
    });
}

export async function loadCompatibleEngineCatalog(os: Platform): Promise<DefaultEngine[]> {
    let bmi2: boolean;
    try {
        bmi2 = await tauri.isBmi2Compatible();
    } catch (error) {
        throw new EngineCapabilityQueryError(error);
    }
    const engines = await loadDefaultEngineCatalog();
    return engines.filter((engine) => engine.os === os && engine.bmi2 === bmi2);
}

export async function loadStockfishCatalogEntry(os: Platform): Promise<DefaultEngine | undefined> {
    return selectStockfishCatalogEntry(await loadCompatibleEngineCatalog(os));
}

export function selectStockfishCatalogEntry(engines: readonly DefaultEngine[] | undefined) {
    return engines?.find((engine) => engine.name === "Stockfish");
}

export function useDefaultEngines(os: Platform | undefined, opened: boolean) {
    const { data, error, isLoading } = useSWR(opened ? os : null, loadCompatibleEngineCatalog);
    return {
        defaultEngines: data,
        error,
        isLoading,
    };
}

export type EngineCatalogMetadata = Pick<
    DefaultEngine,
    "name" | "version" | "elo" | "downloadSize" | "downloadLink"
>;

export function installedEngineFromCompletion(
    id: string,
    engine: EngineCatalogMetadata,
    installed: InstalledEngineResult,
): LocalEngine {
    const { handle, config, filename } = installed;
    return localEngineSchema.parse({
        id,
        type: "local",
        name: engine.name,
        version: engine.version,
        elo: engine.elo,
        downloadSize: engine.downloadSize,
        downloadLink: engine.downloadLink,
        handle,
        filename,
        loaded: true,
        settings: requiredEngineSettingsDefaults(config),
    });
}

/** The stored settings whose options the engine still offers. */
export function advertisedEngineSettings(
    settings: readonly EngineOption[] | null | undefined,
    config: EngineConfig,
): EngineOption[] {
    const names = new Set(config.options.map((option) => option.value.name));
    return (settings ?? []).filter((option) => names.has(option.name));
}

/** Preserve advertised preferences and fill missing required options from the new binary. */
export function upgradeEngineSettings(
    settings: EngineOption[] | null | undefined,
    config: EngineConfig,
): EngineOption[] {
    const kept = advertisedEngineSettings(settings, config);
    return [
        ...kept,
        ...requiredEngineSettingsDefaults(config).filter(
            (option) => !kept.some((stored) => stored.name === option.name),
        ),
    ];
}

/** The name a program reports for itself, "Engine" when it reports none. */
export function reportedEngineName(config: EngineConfig): string {
    return config.name || "Engine";
}

/**
 * The names Studio gives the engines of its catalog: the catalog's own at the install, the one the
 * program reports after an upgrade. Entries hold the program's file name and version, but not
 * which name was given, so each engine the catalog has offered needs its line here.
 */
const CATALOG_ENGINE_NAMES: readonly {
    file: RegExp;
    given: (name: string, version: string) => boolean;
}[] = [
    {
        file: /^stockfish-/,
        given: (name, version) => name === "Stockfish" || name === `Stockfish ${version}`,
    },
    {
        file: /^lc0(\.exe)?$/,
        // Some builds append their revision, as in "Lc0 v0.30.0+git.ee68669".
        given: (name, version) =>
            name === "Leela Chess Zero" || name.replace(/\+\S+$/, "") === `Lc0 v${version}`,
    },
    {
        file: /^RubiChess-/,
        given: (name, version) =>
            name === "RubiChess" ||
            name === `RubiChess ${version} (avx2)` ||
            name === `RubiChess ${version} (popcnt)`,
    },
    { file: /^maia3(\.exe)?$/, given: (name) => name === "Maia" },
];

/** The name of an entry that gets another program: one the user edited stays. */
function nameWithProgram({ name, filename, version }: LocalEngine, config: EngineConfig): string {
    const unedited =
        name === filename ||
        CATALOG_ENGINE_NAMES.some(({ file, given }) => file.test(filename) && given(name, version));
    return unedited ? reportedEngineName(config) : name;
}

/** Swaps binary metadata while retaining this entry's identity and user preferences. */
export function upgradeEngineFromCatalog(
    engine: LocalEngine,
    catalogEntry: EngineCatalogMetadata,
    installed: InstalledEngineResult,
): LocalEngine {
    return localEngineSchema.parse({
        ...engine,
        handle: installed.handle,
        filename: installed.filename,
        name: nameWithProgram(engine, installed.config),
        version: catalogEntry.version,
        elo: catalogEntry.elo,
        downloadLink: catalogEntry.downloadLink,
        downloadSize: catalogEntry.downloadSize,
        settings: upgradeEngineSettings(engine.settings, installed.config),
    });
}

/** A program picked on this computer, with what it reported when it was asked for its options. */
export type PickedEngineProgram = { handle: EngineHandle; config: EngineConfig };

/** Gives the entry another program and keeps its identity and the user's preferences. */
export function withPickedProgram(engine: LocalEngine, picked: PickedEngineProgram): LocalEngine {
    const { downloadLink: _link, downloadSize: _size, elo: _elo, ...kept } = engine;
    return localEngineSchema.parse({
        ...kept,
        handle: picked.handle,
        filename: reportedEngineName(picked.config),
        name: nameWithProgram(engine, picked.config),
        version: "",
        settings: upgradeEngineSettings(engine.settings, picked.config),
    });
}
