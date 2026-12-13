import { atom, type WritableAtom } from "jotai";
import equal from "fast-deep-equal";
import type {
    PracticeDeckAddress,
    PracticeDeckInventory,
    PracticeDeckSnapshot,
    PracticeDeckLoad,
    PracticeEpoch,
    PracticeFileDeckCreation,
    PracticeFileDeckSource,
    PracticeMigrationOutcome,
    PracticeReviewPage,
    PracticeStoreAnomaly,
} from "@/bindings";
import { normalizeError, type AppError } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import i18n from "@/i18n";
import type { ReviewLog } from "ts-fsrs";
import { z } from "zod";
import { mergePracticeDecks, type Position, positionSchema } from "@/utils/practicePosition";
import { pathRefSchema } from "@/utils/pathCapabilities";
import { getBoardState } from "@/utils/treeReducer";
import { reportPersistError } from "./persistError";
import { afterFileStructureChange } from "./fileStructureChange";

export const PRACTICE_SYNC_DEBOUNCE_MS = 250;
export const PRACTICE_MAX_CONFLICT_RETRIES = 2;
export const PRACTICE_LOG_PAGE_SIZE = 100;
/** Failure identity covering every deck in one file. */
export const PRACTICE_FILE_WIDE_FAILURE_GAME = -1;
/** Mirrors the native u32::MAX refusal for optimistic practice revisions. */
const PRACTICE_REVISION_MAX = 0xffffffff;

/** The old browser shape is retained only as input for startup and inline migration. */
export const reviewLogSchema = z
    .object({
        fen: z.string(),
    })
    .passthrough();

export const practiceDataSchema = z.object({
    positions: positionSchema.array(),
    logs: reviewLogSchema.array(),
});

export type PracticeData = {
    positions: Position[];
    logs: (ReviewLog & { fen: string })[];
};

export type PracticeDeckStatus =
    | "loading"
    | "ready"
    | "read-failed"
    | "write-blocked"
    | "write-pending";

export type PracticeDeckValue = {
    epoch?: string;
    repairEpoch?: string | null;
    positions: Position[];
    revision: number;
    generation: number;
    unappliedReviews: number;
    orphansAcknowledged: boolean;
    status: PracticeDeckStatus;
    repairable?: boolean;
    /** Set on a file deck whose problem lies in one of the decks it is built from (A14). */
    repairTarget?: PracticeRepairTarget;
    error?: AppError;
};

/** One game's deck of a file (legacy migration, repair of a file deck's sources). */
export type PracticeDeckKey = { file: string; game: number };

/** A repertoire file's own deck: every game's cards, one card per position. */
export type PracticeFileDeckKey = { file: string; deck: "file" };

/** Any deck a practice atom can hold. */
export type PracticeDeckIdentity = PracticeDeckKey | PracticeFileDeckKey;

/** The epoch a file deck reports while it does not exist yet (native `ABSENT_FILE_DECK_EPOCH`). */
export const PRACTICE_FILE_DECK_ABSENT_EPOCH = "absent";

export function isFileDeckKey(identity: PracticeDeckIdentity): identity is PracticeFileDeckKey {
    return "deck" in identity;
}

export function fileDeckKey(file: string): PracticeFileDeckKey {
    return { file, deck: "file" };
}

export function sameDeckIdentity(left: PracticeDeckIdentity, right: PracticeDeckIdentity): boolean {
    if (left.file !== right.file) return false;
    if (isFileDeckKey(left) || isFileDeckKey(right)) {
        return isFileDeckKey(left) && isFileDeckKey(right);
    }
    return left.game === right.game;
}

function deckAddress(identity: PracticeDeckIdentity): PracticeDeckAddress {
    return isFileDeckKey(identity) ? { kind: "file" } : { kind: "game", ordinal: identity.game };
}

/**
 * What a file deck's Repair repairs: the file deck itself, the file's deck map, or one per-game
 * source deck (only through these does a file deck reach a damaged source; f-20261212-09 A14).
 */
export type PracticeRepairTarget =
    | { kind: "file-deck" }
    | { kind: "map" }
    | { kind: "game"; ordinal: number; epoch: string | null };

export type PracticeLegacyDeckKey = {
    key: string;
    identity: PracticeDeckKey;
};

export type PracticeLegacyDeckScan = {
    keys: PracticeLegacyDeckKey[];
    trusted: boolean;
    complete: boolean;
};

export type PracticeMigrationDeckOutcome = {
    key: string;
    identity: PracticeDeckKey;
    status: PracticeMigrationOutcome["status"] | "failed";
    entries?: number;
    positions?: number;
    error?: AppError;
};

export type PracticeMigrationPassResult = {
    outcomes: PracticeMigrationDeckOutcome[];
    inventory: PracticeDeckInventory | null;
    scanTrusted: boolean;
    inventoryTrusted: boolean;
};

export type PracticeRatingMutation = {
    type: "rating";
    positions: Position[];
    entry: ReviewLog & { fen: string };
    entryId: string;
    sourcePosition: Position;
};

export type PracticeDeckMutation =
    | PracticeRatingMutation
    | { type: "sync"; positions: Position[] }
    | { type: "reset"; positions: Position[] }
    | { type: "acknowledge" }
    | { type: "repair" }
    | { type: "retry" };

export type PracticeDeckAction =
    | PracticeDeckValue
    | PracticeDeckMutation
    | ((current: PracticeDeckValue) => PracticeDeckValue);

const positionsDocumentSchema = z.object({ positions: positionSchema.array() });

type PracticeMigrationFailure = {
    error: AppError;
    repairable: boolean;
    repairEpoch?: string | null;
};
let practiceMigrationFailures = new Map<string, PracticeMigrationFailure>();
let practiceWritesBlocked = false;
let reportedInventoryAnomalies = new Set<string>();
let practiceMigrationPromise: Promise<PracticeMigrationPassResult> | undefined;

const LEGACY_DECK_KEY = /^deck-(.+)-(-?\d+)$/;

const FILE_DECK_IDENTITY_SUFFIX = "file";

function identityKey(identity: PracticeDeckIdentity): string {
    return `${identity.file}\u0000${isFileDeckKey(identity) ? FILE_DECK_IDENTITY_SUFFIX : identity.game}`;
}

function displayIdentity(identity: PracticeDeckIdentity): string {
    return isFileDeckKey(identity) ? identity.file : `${identity.file} (${identity.game})`;
}

function errorAsAppError(error: unknown): AppError {
    return normalizeError(error);
}

class PracticeMigrationBlockedError extends Error {
    constructor(
        readonly appError: AppError,
        readonly repairable: boolean,
        readonly repairEpoch?: string | null,
    ) {
        super(appError.message, { cause: appError });
    }
}

function reportMigrationFailures(
    failures: Array<{ identity?: PracticeDeckIdentity; label?: string }>,
    reasonKey:
        | "Board.Practice.MigrationFailed"
        | "Board.Practice.MigrationScanFailed"
        | "Board.Practice.InventoryDamaged"
        | "Board.Practice.InventoryUnreadable",
): void {
    const labels = failures.map(({ identity, label }) =>
        identity ? displayIdentity(identity) : (label ?? i18n.t("Board.Practice.Data")),
    );
    if (typeof reportPersistError === "function") {
        reportPersistError(
            new Error(
                i18n.t(reasonKey, {
                    decks: labels.length > 0 ? labels.join(", ") : i18n.t("Board.Practice.Data"),
                }),
            ),
        );
    }
}

/** Enumerate only legacy deck key names; values are intentionally not read here. */
export function scanLegacyPracticeDeckKeys(storage?: Storage): PracticeLegacyDeckScan {
    const keys: PracticeLegacyDeckKey[] = [];
    let trusted = true;
    try {
        const source = storage ?? globalThis.localStorage;
        for (let index = 0; index < source.length; index += 1) {
            const key = source.key(index);
            if (!key?.startsWith("deck-")) continue;
            const match = LEGACY_DECK_KEY.exec(key);
            const game = match ? Number(match[2]) : Number.NaN;
            if (
                !match ||
                !Number.isSafeInteger(game) ||
                !pathRefSchema.safeParse({ id: match[1] }).success
            ) {
                trusted = false;
                continue;
            }
            keys.push({ key, identity: { file: match[1], game } });
        }
        return { keys, trusted, complete: true };
    } catch {
        return { keys, trusted: false, complete: false };
    }
}

export function reportPracticeInventoryAnomalies(inventory: PracticeDeckInventory): void {
    // Every inventory re-records each deck's classification, because a retry clears it; only the
    // user notification is deduplicated.
    for (const anomaly of inventory.anomalies) {
        if (anomaly.fileId !== null) {
            const identity: PracticeDeckIdentity = anomaly.fileDeck
                ? fileDeckKey(anomaly.fileId)
                : {
                      file: anomaly.fileId,
                      game: anomaly.game ?? PRACTICE_FILE_WIDE_FAILURE_GAME,
                  };
            const error = inventoryAppError(anomaly, displayIdentity(identity));
            // Repair deletes the native deck, so it is offered only where the inventory found this
            // deck's stored content damaged. The inventory validates with the same read path as a
            // load, so a load failure it did not classify is not damage it can prove: I/O, an
            // authorization refusal, or a renderer-side failure. Retry reruns the inventory.
            // A file deck's repair re-validates the deck natively instead of checking an epoch.
            if (anomaly.fileDeck) {
                practiceMigrationFailures.set(identityKey(identity), {
                    error,
                    repairable: anomaly.kind !== "Unreadable",
                    repairEpoch: anomaly.kind !== "Unreadable" ? null : undefined,
                });
                continue;
            }
            practiceMigrationFailures.set(identityKey(identity), {
                error,
                repairable:
                    anomaly.kind !== "Unreadable" &&
                    (typeof anomaly.epoch === "string" ||
                        (anomaly.epoch === null &&
                            anomaly.game === null &&
                            anomaly.kind === "DamagedDeck")),
                repairEpoch:
                    typeof anomaly.epoch === "string"
                        ? anomaly.epoch
                        : anomaly.epoch === null &&
                            anomaly.game === null &&
                            anomaly.kind === "DamagedDeck"
                          ? null
                          : undefined,
            });
        }
    }
    const newAnomalies = inventory.anomalies.filter((anomaly) => {
        const key = `${anomaly.kind}\u0000${anomaly.leaf}`;
        if (reportedInventoryAnomalies.has(key)) return false;
        reportedInventoryAnomalies.add(key);
        return true;
    });
    const unreadable = newAnomalies.filter((anomaly) => anomaly.kind === "Unreadable");
    const damaged = newAnomalies.filter((anomaly) => anomaly.kind !== "Unreadable");
    for (const [anomalies, reasonKey] of [
        [unreadable, "Board.Practice.InventoryUnreadable"],
        [damaged, "Board.Practice.InventoryDamaged"],
    ] as const) {
        if (anomalies.length === 0) continue;
        reportMigrationFailures(
            anomalies.map((anomaly) =>
                anomaly.fileId !== null && anomaly.fileDeck
                    ? { identity: fileDeckKey(anomaly.fileId) }
                    : anomaly.fileId !== null && anomaly.game !== null
                      ? { identity: { file: anomaly.fileId, game: anomaly.game } }
                      : { label: anomaly.leaf },
            ),
            reasonKey,
        );
    }
}

/** Whether an inventory anomaly is one of `identity`'s own deck. */
function anomalyOfIdentity(identity: PracticeDeckIdentity, anomaly: PracticeStoreAnomaly): boolean {
    if (anomaly.fileId !== identity.file) return false;
    if (isFileDeckKey(identity)) return anomaly.fileDeck;
    return !anomaly.fileDeck && anomaly.game === identity.game;
}

function removeIdentityFailuresAndAnomaliesFromResult(
    result: PracticeMigrationPassResult,
    identity: PracticeDeckIdentity,
): PracticeMigrationPassResult {
    const key = identityKey(identity);
    return {
        ...result,
        outcomes: result.outcomes.filter(
            (outcome) => identityKey(outcome.identity) !== key || outcome.status !== "failed",
        ),
        inventory: result.inventory
            ? {
                  ...result.inventory,
                  anomalies: result.inventory.anomalies.filter(
                      (anomaly) => !anomalyOfIdentity(identity, anomaly),
                  ),
              }
            : null,
    };
}

function clearPracticeIdentityState(identity: PracticeDeckIdentity, rerunMigration: boolean): void {
    practiceMigrationFailures.delete(identityKey(identity));
    practiceMigrationFailures.delete(
        identityKey({ file: identity.file, game: PRACTICE_FILE_WIDE_FAILURE_GAME }),
    );
    const previous = practiceMigrationPromise;
    if (!previous) return;
    const cleaned = previous.then((result) =>
        removeIdentityFailuresAndAnomaliesFromResult(result, identity),
    );
    practiceMigrationPromise = rerunMigration ? cleaned.then(() => migrationPass()) : cleaned;
}

/**
 * A delete changes every ordinal in this file, so no cached damage identity of a per-game deck
 * survives it. The file's own deck does not depend on ordinals and keeps its failure.
 */
export function clearPracticeFileMigrationFailures(fileId: string): void {
    const fileDeck = identityKey(fileDeckKey(fileId));
    for (const key of practiceMigrationFailures.keys()) {
        if (key.startsWith(`${fileId}\u0000`) && key !== fileDeck) {
            practiceMigrationFailures.delete(key);
        }
    }
}

function inventoryIdentity(identity: { fileId: string; game: number }): string {
    return identityKey({ file: identity.fileId, game: identity.game });
}

function healthyNativeIdentities(inventory: PracticeDeckInventory): Set<string> {
    const damaged = new Set(
        inventory.anomalies
            .filter((anomaly) => anomaly.fileId !== null && anomaly.game !== null)
            .map((anomaly) => inventoryIdentity({ fileId: anomaly.fileId!, game: anomaly.game! })),
    );
    return new Set(
        inventory.decks.map(inventoryIdentity).filter((identity) => !damaged.has(identity)),
    );
}

function legacyDocument(
    storage: Storage,
    legacy: PracticeLegacyDeckKey,
): { raw: string; data: PracticeData } {
    const raw = storage.getItem(legacy.key);
    if (raw === null) {
        throw new Error(i18n.t("Board.Practice.MigrationValueMissing"));
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw) as unknown;
    } catch (error) {
        throw new Error(i18n.t("Board.Practice.MigrationValueInvalid"), { cause: error });
    }
    const result = practiceDataSchema.safeParse(parsed);
    if (!result.success) {
        throw new Error(i18n.t("Board.Practice.MigrationValueInvalid"), { cause: result.error });
    }
    return { raw, data: result.data as unknown as PracticeData };
}

async function outcomeForHeldDeck(
    legacy: PracticeLegacyDeckKey,
): Promise<PracticeMigrationDeckOutcome> {
    try {
        const authority = await readMigrationEpoch(legacy.identity);
        return {
            key: legacy.key,
            identity: legacy.identity,
            status: authority.legacySuperseded ? "superseded" : "alreadyMigrated",
        };
    } catch (error) {
        return failedMigrationOutcome(legacy, error);
    }
}

async function readMigrationEpoch(identity: PracticeDeckKey): Promise<PracticeEpoch> {
    try {
        return await readPracticeEpoch(identity);
    } catch (error) {
        const appError = errorAsAppError(error);
        if (appError.backendCategory === "invalid-input") {
            practiceMigrationFailures.set(
                identityKey({ file: identity.file, game: PRACTICE_FILE_WIDE_FAILURE_GAME }),
                { error: appError, repairable: true, repairEpoch: null },
            );
        }
        throw error;
    }
}

function failedMigrationOutcome(
    legacy: PracticeLegacyDeckKey,
    error: unknown,
): PracticeMigrationDeckOutcome {
    const appError = errorAsAppError(error);
    const fileFailure = practiceMigrationFailures.get(
        identityKey({ file: legacy.identity.file, game: PRACTICE_FILE_WIDE_FAILURE_GAME }),
    );
    if (!fileFailure) {
        // Repair cannot change a bad legacy value, but preserves an inventory damage finding.
        const known = practiceMigrationFailures.get(identityKey(legacy.identity));
        practiceMigrationFailures.set(identityKey(legacy.identity), {
            error: appError,
            repairable: known?.repairable ?? false,
            repairEpoch: known?.repairEpoch,
        });
    }
    return { key: legacy.key, identity: legacy.identity, status: "failed", error: appError };
}

async function migrateLegacyDeck(
    storage: Storage,
    legacy: PracticeLegacyDeckKey,
): Promise<PracticeMigrationDeckOutcome> {
    try {
        const authority = await readMigrationEpoch(legacy.identity);
        if (authority.legacySuperseded) {
            practiceMigrationFailures.delete(identityKey(legacy.identity));
            return { key: legacy.key, identity: legacy.identity, status: "superseded" };
        }
        const document = legacyDocument(storage, legacy);
        const outcome = await migratePracticeDeck(
            legacy.identity.file,
            legacy.identity.game,
            document.raw,
            authority.epoch,
        );
        if (
            outcome.status === "migrated" &&
            (outcome.entries !== document.data.logs.length ||
                outcome.positions !== document.data.positions.length)
        ) {
            throw new Error(i18n.t("Board.Practice.MigrationCountMismatch"));
        }
        practiceMigrationFailures.delete(identityKey(legacy.identity));
        return {
            key: legacy.key,
            identity: legacy.identity,
            status: outcome.status,
            entries: outcome.entries,
            positions: outcome.positions,
        };
    } catch (error) {
        const appError = errorAsAppError(error);
        if (appError.backendCategory === "conflict") {
            try {
                const authority = await readMigrationEpoch(legacy.identity);
                if (authority.legacySuperseded) {
                    practiceMigrationFailures.delete(identityKey(legacy.identity));
                    return { key: legacy.key, identity: legacy.identity, status: "superseded" };
                }
            } catch (epochError) {
                return failedMigrationOutcome(legacy, epochError);
            }
        }
        return failedMigrationOutcome(legacy, error);
    }
}

async function migrationPass(): Promise<PracticeMigrationPassResult> {
    const scan = scanLegacyPracticeDeckKeys();
    let inventory: PracticeDeckInventory | null = null;
    let inventoryTrusted = true;
    let globalFailure: string | undefined;
    try {
        inventory = await listPracticeDecks();
        reportPracticeInventoryAnomalies(inventory);
    } catch (error) {
        inventoryTrusted = false;
        practiceWritesBlocked = true;
        globalFailure = errorAsAppError(error).message;
    }

    if (!scan.complete || !scan.trusted) {
        practiceWritesBlocked = true;
        if (!scan.complete) globalFailure ??= "saved-data enumeration failed";
        else globalFailure ??= "saved-data enumeration found an invalid deck key";
    }

    const outcomes: PracticeMigrationDeckOutcome[] = [];
    if (scan.complete && inventoryTrusted && inventory) {
        const held = healthyNativeIdentities(inventory);
        let storage: Storage | null;
        try {
            storage = globalThis.localStorage;
        } catch {
            storage = null;
        }
        if (!storage) {
            practiceWritesBlocked = true;
            globalFailure ??= "saved-data storage is unavailable";
        } else {
            for (const legacy of scan.keys) {
                const outcome = held.has(identityKey(legacy.identity))
                    ? await outcomeForHeldDeck(legacy)
                    : await migrateLegacyDeck(storage, legacy);
                outcomes.push(outcome);
            }
        }
    } else {
        for (const legacy of scan.keys) {
            const error = new Error(i18n.t("Board.Practice.MigrationScanFailed"));
            const appError = errorAsAppError(error);
            practiceMigrationFailures.set(identityKey(legacy.identity), {
                error: appError,
                repairable: false,
            });
            outcomes.push({
                key: legacy.key,
                identity: legacy.identity,
                status: "failed",
                error: appError,
            });
        }
    }

    const failures = outcomes.filter((outcome) => outcome.status === "failed");
    if (globalFailure) {
        reportMigrationFailures(
            [
                { label: globalFailure },
                ...failures.map((failure) => ({ identity: failure.identity })),
            ],
            "Board.Practice.MigrationScanFailed",
        );
    } else if (failures.length > 0) {
        reportMigrationFailures(
            failures.map((failure) => ({ identity: failure.identity })),
            "Board.Practice.MigrationFailed",
        );
    }
    if (scan.complete && scan.trusted && inventoryTrusted && !globalFailure)
        practiceWritesBlocked = false;
    let result: PracticeMigrationPassResult = {
        outcomes,
        inventory,
        scanTrusted: scan.complete && scan.trusted,
        inventoryTrusted,
    };
    for (const outcome of outcomes) {
        if (outcome.status !== "failed") {
            result = removeIdentityFailuresAndAnomaliesFromResult(result, outcome.identity);
        }
    }
    return result;
}

function startPracticeMigrationPass(): Promise<PracticeMigrationPassResult> {
    const run = migrationPass().catch((error) => {
        practiceWritesBlocked = true;
        const appError = errorAsAppError(error);
        reportMigrationFailures(
            [{ label: appError.message }],
            "Board.Practice.MigrationScanFailed",
        );
        return {
            outcomes: [],
            inventory: null,
            scanTrusted: false,
            inventoryTrusted: false,
        } satisfies PracticeMigrationPassResult;
    });
    return run;
}

export function ensurePracticeMigration(): Promise<PracticeMigrationPassResult> {
    practiceMigrationPromise ??= startPracticeMigrationPass();
    return practiceMigrationPromise;
}

export async function ensurePracticeFileReorderReady(fileId: string): Promise<void> {
    const pass = ensurePracticeMigration();
    const result = await pass;
    try {
        if (!result.scanTrusted || !result.inventoryTrusted || practiceWritesBlocked) {
            throw new Error(i18n.t("Board.Practice.MigrationScanFailed"));
        }
        const fileDeck = identityKey(fileDeckKey(fileId));
        for (const [key, failure] of practiceMigrationFailures) {
            // A reorder never touches the file's own deck, so its damage does not block one.
            if (key.startsWith(`${fileId}\u0000`) && key !== fileDeck) {
                throw new Error(failure.error.message);
            }
        }
        if (
            result.outcomes.some(
                (outcome) => outcome.identity.file === fileId && outcome.status === "failed",
            )
        ) {
            throw new Error(i18n.t("Board.Practice.MigrationFailed"));
        }
    } catch (error) {
        if (practiceMigrationPromise === pass) practiceMigrationPromise = undefined;
        throw error;
    }
}

/** Whether a run that carries practice progress into a new deck may read and write decks. */
export type PracticeCarryReadiness = {
    /** The pass is trusted and practice writes are not blocked: a new deck may be written. */
    writable: boolean;
    /** Files with a failed migration: their decks are not read and their progress not carried. */
    failedFiles: ReadonlySet<string>;
};

/**
 * Evaluates the settled practice migration pass once for a whole run (combining files into one
 * repertoire). It waits for the pass `ensurePracticeMigration` owns and never starts another one,
 * so a run over several failing files raises no further notice; unlike
 * `ensurePracticeFileReorderReady` it neither throws nor clears the remembered pass.
 */
export async function practiceCarryReadiness(): Promise<PracticeCarryReadiness> {
    const result = await ensurePracticeMigration();
    const failedFiles = new Set<string>();
    for (const key of practiceMigrationFailures.keys()) {
        failedFiles.add(key.slice(0, key.lastIndexOf("\u0000")));
    }
    for (const outcome of result.outcomes) {
        if (outcome.status === "failed") failedFiles.add(outcome.identity.file);
    }
    return {
        writable: result.scanTrusted && result.inventoryTrusted && !practiceWritesBlocked,
        failedFiles,
    };
}

/**
 * The positions of one stored deck (none when it has no deck); throws when it cannot be read. A
 * file deck is read only after its creation step (A8): a failed step is a failure, never "none".
 */
export async function readPracticeDeckPositions(
    identity: PracticeDeckIdentity,
): Promise<Position[]> {
    if (isFileDeckKey(identity)) await ensureFileDeck(identity.file);
    const load = await loadPracticeDeck(identity);
    return load.deck ? parsePositionsDocument(load.deck.positionsDocument) : [];
}

/**
 * Writes the deck of a file just created, before any tab of it exists. Call it only when
 * `practiceCarryReadiness` reported `writable`: a trusted pass has no legacy deck left to migrate.
 */
export async function writeNewPracticeDeck(
    fileId: string,
    game: number,
    positions: Position[],
): Promise<void> {
    const identity = { file: fileId, game };
    const load = await loadPracticeDeck(identity);
    await syncPracticePositions(
        identity,
        load.deck?.generation ?? 0,
        load.deck?.revision ?? 0,
        positionsDocument(positions),
        load.epoch,
    );
}

/** A file deck cannot be built: one of its decks needs repair, or its migration failed. */
class PracticeFileDeckBlockedError extends Error {
    constructor(
        readonly appError: AppError,
        readonly target: PracticeRepairTarget | undefined,
    ) {
        super(appError.message, { cause: appError });
    }
}

function inventoryAppError(anomaly: PracticeStoreAnomaly, label: string): AppError {
    return {
        ...errorAsAppError(
            new Error(
                i18n.t(
                    anomaly.kind === "Unreadable"
                        ? "Board.Practice.InventoryUnreadable"
                        : "Board.Practice.InventoryDamaged",
                    { decks: label },
                ),
            ),
        ),
        backendCategory: anomaly.kind === "Unreadable" ? "io" : "invalid-input",
    };
}

/**
 * Why a file deck cannot be used or built, from a fresh inventory: its own damage first, then
 * (only while it does not exist yet) its map's, then the lowest damaged per-game deck's (A14).
 */
function fileDeckBlock(
    file: string,
    inventory: PracticeDeckInventory,
    fileDeckExists: boolean,
): PracticeFileDeckBlockedError | null {
    const own = inventory.anomalies.filter((anomaly) => anomaly.fileId === file);
    const fileDeck = own.find((anomaly) => anomaly.fileDeck);
    if (fileDeck) {
        return new PracticeFileDeckBlockedError(
            inventoryAppError(fileDeck, displayIdentity(fileDeckKey(file))),
            fileDeck.kind === "Unreadable" ? undefined : { kind: "file-deck" },
        );
    }
    if (fileDeckExists) return null;
    const map = own.find((anomaly) => !anomaly.fileDeck && anomaly.game === null);
    if (map) {
        return new PracticeFileDeckBlockedError(
            inventoryAppError(map, displayIdentity(fileDeckKey(file))),
            map.kind === "DamagedDeck" ? { kind: "map" } : undefined,
        );
    }
    const game = own
        .filter((anomaly) => !anomaly.fileDeck && anomaly.game !== null)
        .sort((left, right) => left.game! - right.game!)[0];
    if (game) {
        return new PracticeFileDeckBlockedError(
            inventoryAppError(game, displayIdentity({ file, game: game.game! })),
            game.kind !== "Unreadable" && typeof game.epoch === "string"
                ? { kind: "game", ordinal: game.game!, epoch: game.epoch }
                : undefined,
        );
    }
    return null;
}

function conflictError(message: string): AppError {
    return { ...errorAsAppError(new Error(message)), backendCategory: "conflict" };
}

/**
 * The step that gives a repertoire file its own deck (f-20261212-09 A3/A8): after the file's
 * legacy migration, from a fresh inventory, the per-game decks are read, merged (the card
 * reviewed most recently wins per position) and committed natively in one compare-and-swap. A
 * file that already has a healthy file deck, or has no per-game deck with positions, needs no
 * step. One rerun on a race; a second race fails.
 */
async function runFileDeckStep(file: string): Promise<void> {
    const pass = await ensurePracticeMigration();
    if (!pass.scanTrusted || !pass.inventoryTrusted || practiceWritesBlocked) {
        throw writesBlockedError();
    }
    for (let attempt = 0; ; attempt += 1) {
        const throwIfRetried = (error: unknown) => {
            if (attempt > 0) throw error;
        };
        const inventory = await listPracticeDecks();
        reportPracticeInventoryAnomalies(inventory);
        const exists = inventory.fileDecks.some((deck) => deck.fileId === file);
        const blocked = fileDeckBlock(file, inventory, exists);
        if (blocked) throw blocked;
        if (exists) return;
        const legacy = legacyMigrationBlock(file, pass);
        if (legacy) throw legacy;
        const games = inventory.decks
            .filter((deck) => deck.fileId === file)
            .map((deck) => deck.game)
            .sort((left, right) => left - right);
        if (games.length === 0) return;
        try {
            const loads = [];
            for (const game of games) {
                loads.push({ game, load: await loadPracticeDeck({ file, game }) });
            }
            const epochs = new Set(loads.map(({ load }) => load.epoch));
            if (epochs.size > 1) {
                throwIfRetried(conflictError(i18n.t("Board.Practice.ConflictRetryExhausted")));
                continue;
            }
            const sources: PracticeFileDeckSource[] = [];
            const decks: Position[][] = [];
            for (const { game, load } of loads) {
                if (!load.deck) continue;
                sources.push({
                    ordinal: game,
                    generation: load.deck.generation,
                    revision: load.deck.revision,
                });
                decks.push(parsePositionsDocument(load.deck.positionsDocument));
            }
            if (sources.length === 0) return;
            await createPracticeFileDeck(
                file,
                loads[0].load.epoch,
                sources,
                mergePracticeDecks(decks),
            );
            return;
        } catch (cause) {
            const error = normalizeError(cause);
            if (error.backendCategory === "conflict") {
                throwIfRetried(error);
                continue;
            }
            // A deck damaged since the listing: a fresh inventory names what to repair.
            throw await classifyFileDeckFailure(file, error);
        }
    }
}

/** An untrusted migration pass fails closed: no repair is offered while practice writes are blocked. */
function writesBlockedError(): PracticeFileDeckBlockedError {
    return new PracticeFileDeckBlockedError(
        errorAsAppError(new Error(i18n.t("Board.Practice.MigrationScanFailed"))),
        undefined,
    );
}

/**
 * A failed legacy migration of one of the file's games blocks its file deck: the progress it holds
 * must reach the per-game deck before the file deck is made from it. Its repair target is the
 * per-game deck when the inventory proved that deck damaged.
 */
function legacyMigrationBlock(
    file: string,
    pass: PracticeMigrationPassResult,
): PracticeFileDeckBlockedError | null {
    const failed = pass.outcomes.find(
        (outcome) => outcome.identity.file === file && outcome.status === "failed",
    );
    if (!failed) return null;
    const known = practiceMigrationFailures.get(identityKey(failed.identity));
    return new PracticeFileDeckBlockedError(
        failed.error ?? errorAsAppError(new Error(i18n.t("Board.Practice.MigrationFailed"))),
        known?.repairable && typeof known.repairEpoch === "string"
            ? { kind: "game", ordinal: failed.identity.game, epoch: known.repairEpoch }
            : undefined,
    );
}

/** Names the repair target of a failure from a fresh inventory, or none when it proves no damage. */
async function classifyFileDeckFailure(
    file: string,
    error: unknown,
): Promise<PracticeFileDeckBlockedError> {
    try {
        const inventory = await listPracticeDecks();
        reportPracticeInventoryAnomalies(inventory);
        const exists = inventory.fileDecks.some((deck) => deck.fileId === file);
        const blocked = fileDeckBlock(file, inventory, exists);
        if (blocked) return blocked;
    } catch {
        // The original failure stands.
    }
    return new PracticeFileDeckBlockedError(normalizeError(error), undefined);
}

const fileDeckSteps = new Map<string, Promise<void>>();

/**
 * Runs the file deck's creation step, one at a time per file. A settled step is forgotten, so a
 * retry or repair runs it again against a fresh inventory. File keys are capability ids, which
 * never name a file of another workspace.
 */
export function ensureFileDeck(file: string): Promise<void> {
    const known = fileDeckSteps.get(file);
    if (known) return known;
    const step = runFileDeckStep(file).finally(() => {
        if (fileDeckSteps.get(file) === step) fileDeckSteps.delete(file);
    });
    fileDeckSteps.set(file, step);
    return step;
}

export function runPracticeMigrationPass(): Promise<PracticeMigrationPassResult> {
    const run = startPracticeMigrationPass();
    practiceMigrationPromise = run;
    return run;
}

export function retireMigratedLegacyDeckKeys(
    storage: Storage,
    outcomes: readonly PracticeMigrationDeckOutcome[],
): void {
    let firstFailure: { error: unknown } | undefined;
    for (const outcome of outcomes) {
        if (outcome.status !== "migrated" && outcome.status !== "alreadyMigrated") continue;
        try {
            storage.removeItem(outcome.key);
        } catch (error) {
            firstFailure ??= { error };
        }
    }
    if (firstFailure) reportPersistError(firstFailure.error);
}

export function retireMigratedLegacyDeckKeysFromBrowser(
    outcomes: readonly PracticeMigrationDeckOutcome[],
): void {
    let storage: Storage;
    try {
        storage = globalThis.localStorage;
    } catch (error) {
        reportPersistError(error);
        return;
    }
    retireMigratedLegacyDeckKeys(storage, outcomes);
}

function migrationBlock(identity: PracticeDeckKey): Error | null {
    if (practiceWritesBlocked) return new Error(i18n.t("Board.Practice.MigrationScanFailed"));
    const failure =
        practiceMigrationFailures.get(
            identityKey({ file: identity.file, game: PRACTICE_FILE_WIDE_FAILURE_GAME }),
        ) ?? practiceMigrationFailures.get(identityKey(identity));
    return failure
        ? new PracticeMigrationBlockedError(failure.error, failure.repairable, failure.repairEpoch)
        : null;
}

async function migrateLegacyDeckInline(identity: PracticeDeckKey): Promise<void> {
    const scan = scanLegacyPracticeDeckKeys();
    if (!scan.complete) {
        practiceWritesBlocked = true;
        throw new Error(i18n.t("Board.Practice.MigrationScanFailed"));
    }
    const legacy = scan.keys.find((entry) => identityKey(entry.identity) === identityKey(identity));
    if (!legacy) return;

    if (!scan.trusted) practiceWritesBlocked = true;

    let inventory: PracticeDeckInventory;
    try {
        inventory = await listPracticeDecks();
    } catch (error) {
        practiceWritesBlocked = true;
        throw error;
    }
    if (healthyNativeIdentities(inventory).has(identityKey(identity))) {
        const outcome = await outcomeForHeldDeck(legacy);
        if (outcome.status === "failed") {
            throw outcome.error ?? new Error(i18n.t("Board.Practice.MigrationFailed"));
        }
        retireMigratedLegacyDeckKeysFromBrowser([outcome]);
        return;
    }

    const outcome = await migrateLegacyDeck(globalThis.localStorage, legacy);
    if (outcome.status === "failed") {
        throw outcome.error ?? new Error(i18n.t("Board.Practice.MigrationFailed"));
    }
    retireMigratedLegacyDeckKeysFromBrowser([outcome]);
    clearPracticeIdentityState(identity, false);
}

export function resetPracticeMigrationForTests(): void {
    practiceMigrationPromise = undefined;
    fileDeckSteps.clear();
    practiceMigrationFailures = new Map();
    practiceWritesBlocked = false;
    reportedInventoryAnomalies = new Set();
}

const emptyDeck = (status: PracticeDeckStatus = "loading"): PracticeDeckValue => ({
    positions: [],
    revision: 0,
    generation: 0,
    unappliedReviews: 0,
    orphansAcknowledged: true,
    status,
});

function invokePractice<T>(fileId: string | null, call: () => Promise<T>): Promise<T> {
    const run = fileId === null ? call() : afterFileStructureChange(fileId, call);
    return run.catch((error) => {
        // Keep the backend category attached: conflict retry must not branch on the renderer's
        // coarser `validation` category or on a localized message.
        throw normalizeError(error);
    });
}

export async function loadPracticeDeck(identity: PracticeDeckIdentity): Promise<PracticeDeckLoad> {
    return invokePractice(identity.file, () =>
        tauri.loadPracticeDeck(identity.file, deckAddress(identity)),
    );
}

export async function recordPracticeReview(
    identity: PracticeDeckIdentity,
    generation: number,
    revision: number,
    baseRevision: number,
    positionsDocument: string,
    entry: string,
    entryId: string,
    expectedEpoch: string,
): Promise<number> {
    return invokePractice(identity.file, () =>
        tauri.recordPracticeReview(identity.file, deckAddress(identity), expectedEpoch, {
            generation,
            revision,
            baseRevision,
            positionsDocument,
            entry,
            entryId,
        }),
    );
}

export async function syncPracticePositions(
    identity: PracticeDeckIdentity,
    generation: number,
    revision: number,
    positionsDocument: string,
    expectedEpoch: string,
): Promise<number> {
    return invokePractice(identity.file, () =>
        tauri.syncPracticePositions(
            identity.file,
            deckAddress(identity),
            generation,
            revision,
            positionsDocument,
            expectedEpoch,
        ),
    );
}

export async function resetPracticeDeck(
    identity: PracticeDeckIdentity,
    generation: number,
    revision: number,
    positionsDocument: string,
    expectedEpoch: string,
): Promise<number> {
    return invokePractice(identity.file, () =>
        tauri.resetPracticeDeck(
            identity.file,
            deckAddress(identity),
            generation,
            revision,
            positionsDocument,
            expectedEpoch,
        ),
    );
}

export async function loadPracticeReviews(
    identity: PracticeDeckIdentity,
    cursor: string | null,
    limit: number,
    expectedEpoch: string,
): Promise<PracticeReviewPage> {
    return invokePractice(identity.file, () =>
        tauri.loadPracticeReviews(
            identity.file,
            deckAddress(identity),
            cursor,
            limit,
            expectedEpoch,
        ),
    );
}

export async function migratePracticeDeck(
    fileId: string,
    game: number,
    legacyDocument: string,
    expectedEpoch: string,
): Promise<PracticeMigrationOutcome> {
    return invokePractice(fileId, () =>
        tauri.migratePracticeDeck(fileId, game, legacyDocument, expectedEpoch),
    );
}

export async function acknowledgePracticeOrphans(
    identity: PracticeDeckIdentity,
    generation: number,
    acknowledgedCount: number,
    expectedEpoch: string,
): Promise<null> {
    return invokePractice(identity.file, () =>
        tauri.acknowledgePracticeOrphans(
            identity.file,
            deckAddress(identity),
            generation,
            acknowledgedCount,
            expectedEpoch,
        ),
    );
}

export async function readPracticeEpoch(identity: PracticeDeckIdentity): Promise<PracticeEpoch> {
    return invokePractice(identity.file, () =>
        tauri.practiceEpoch(identity.file, deckAddress(identity)),
    );
}

export async function repairPracticeDeck(
    identity: PracticeDeckIdentity,
    epoch: string | null,
): Promise<null> {
    return invokePractice(identity.file, () =>
        tauri.repairPracticeDeck(identity.file, deckAddress(identity), epoch),
    );
}

/**
 * Creates a file's own deck (the one native door, A3): `sources` are the per-game decks the
 * merged `positions` were built from, read under `mapEpoch`; a file without per-game decks passes
 * none and no epoch.
 */
export async function createPracticeFileDeck(
    fileId: string,
    mapEpoch: string | null,
    sources: PracticeFileDeckSource[],
    positions: Position[],
): Promise<PracticeFileDeckCreation> {
    return invokePractice(fileId, () =>
        tauri.createPracticeFileDeck(fileId, mapEpoch, sources, positionsDocument(positions)),
    );
}

export async function listPracticeDecks(): Promise<PracticeDeckInventory> {
    return invokePractice(null, () => tauri.listPracticeDecks());
}

function parsePositionsDocument(document: string): Position[] {
    const parsed: unknown = JSON.parse(document);
    return positionsDocumentSchema.parse(parsed).positions as unknown as Position[];
}

function positionsDocument(positions: Position[]): string {
    return JSON.stringify({ positions });
}

function deckFromSnapshot(snapshot: PracticeDeckSnapshot): PracticeDeckValue {
    return {
        positions: parsePositionsDocument(snapshot.positionsDocument),
        revision: snapshot.revision,
        generation: snapshot.generation,
        unappliedReviews: snapshot.unappliedReviews,
        orphansAcknowledged: snapshot.orphansAcknowledged,
        status: "ready",
    };
}

function deckFromLoad(load: PracticeDeckLoad): PracticeDeckValue {
    return { ...(load.deck ? deckFromSnapshot(load.deck) : emptyDeck("ready")), epoch: load.epoch };
}

function payloadEpoch(deck: PracticeDeckValue): string {
    if (!deck.epoch) throw queuedWriteNotSaved();
    return deck.epoch;
}

function failureState(current: PracticeDeckValue, error: unknown): PracticeDeckValue {
    const practiceError = error instanceof PracticeMigrationBlockedError ? error : null;
    const normalized = normalizeError(practiceError?.appError ?? error);
    return {
        ...current,
        status: "read-failed",
        repairable:
            practiceError?.repairable ??
            (normalized.backendCategory === "invalid-input" &&
                normalized.rootFailure === "unusable"),
        error: normalized,
    };
}

function writeFailureState(current: PracticeDeckValue, error: unknown): PracticeDeckValue {
    return {
        ...current,
        status: "write-blocked",
        error: normalizeError(error),
    };
}

function isMutation(update: PracticeDeckAction): update is PracticeDeckMutation {
    return typeof update === "object" && update !== null && "type" in update;
}

function readyState(value: PracticeDeckValue, positions: Position[]): PracticeDeckValue {
    return {
        ...value,
        positions,
        status: "ready",
        error: undefined,
    };
}

function sameCard(left: Position["card"], right: Position["card"]): boolean {
    return equal(JSON.parse(JSON.stringify(left)), JSON.parse(JSON.stringify(right)));
}

type DeckController = {
    identity: PracticeDeckIdentity;
    mounted: boolean;
    requestSequence: number;
    writeBlocked: boolean;
    committed: PracticeDeckValue | null;
    writeChain: Promise<void>;
    syncTimer: ReturnType<typeof setTimeout> | null;
    syncResolve: (() => void) | null;
};

function reportWriteFailure(error: unknown): void {
    reportPersistError(error);
}

function queuedWriteNotSaved(): Error {
    return new Error(i18n.t("Board.Practice.QueuedWriteNotSaved"));
}

type PracticeWriteDroppedNotice = "rating" | "queued-write";

class PracticeWriteDroppedError extends Error {
    constructor(
        readonly deck: PracticeDeckValue,
        cause: unknown,
        readonly noticeKind: PracticeWriteDroppedNotice,
    ) {
        super(
            i18n.t(
                noticeKind === "rating"
                    ? "Board.Practice.RatingDropped"
                    : "Board.Practice.QueuedWriteNotSaved",
            ),
            { cause },
        );
    }
}

async function hydrate(identity: PracticeDeckIdentity): Promise<PracticeDeckValue> {
    if (identity.file === "") return emptyDeck("ready");
    if (isFileDeckKey(identity)) return hydrateFileDeck(identity);
    let repairEpoch: string | null | undefined;
    let epochError: unknown;
    try {
        await ensurePracticeMigration();
        const blocked = migrationBlock(identity);
        if (blocked) throw blocked;
        // Capture authority before observing damage. A delete during the load makes Repair stale.
        try {
            repairEpoch = (await readPracticeEpoch(identity)).epoch;
        } catch (error) {
            epochError = error;
        }
        const snapshot = await loadPracticeDeck(identity);
        return deckFromLoad(snapshot);
    } catch (error) {
        const failed = failureState(emptyDeck(), error);
        if (!failed.repairable) return failed;
        if (error instanceof PracticeMigrationBlockedError) {
            return {
                ...failed,
                repairable: error.repairEpoch !== undefined,
                repairEpoch: error.repairEpoch,
            };
        }
        if (epochError) {
            if (normalizeError(epochError).backendCategory === "invalid-input") repairEpoch = null;
            else return { ...failureState(emptyDeck(), epochError), repairable: false };
        }
        return { ...failed, repairable: repairEpoch !== undefined, repairEpoch };
    }
}

/**
 * A file deck: its creation step first (A8), then the deck. A problem in a deck it is built from
 * names that deck as the repair target (A14).
 */
async function hydrateFileDeck(identity: PracticeFileDeckKey): Promise<PracticeDeckValue> {
    try {
        await ensurePracticeMigration();
        if (practiceWritesBlocked) throw writesBlockedError();
        await ensureFileDeck(identity.file);
        return deckFromLoad(await loadPracticeDeck(identity));
    } catch (cause) {
        const error =
            cause instanceof PracticeFileDeckBlockedError
                ? cause
                : await classifyFileDeckFailure(identity.file, cause);
        return {
            ...failureState(emptyDeck(), error.appError),
            repairable: error.target !== undefined,
            repairTarget: error.target,
            repairEpoch: undefined,
        };
    }
}

/**
 * The first write of a file deck that does not exist yet creates it (A3/A7): `Created` adopts the
 * new deck; `Exists` reloads it, and the write then goes on against the deck that is there.
 */
async function ensureCommittedFileDeck(
    identity: PracticeDeckIdentity,
    committed: PracticeDeckValue,
    positions: Position[],
): Promise<{ deck: PracticeDeckValue; created: boolean }> {
    if (!isFileDeckKey(identity) || committed.epoch !== PRACTICE_FILE_DECK_ABSENT_EPOCH) {
        return { deck: committed, created: false };
    }
    const creation = await createPracticeFileDeck(identity.file, null, [], positions);
    if (creation.status === "created") {
        return {
            deck: readyState(
                {
                    ...committed,
                    epoch: creation.epoch,
                    revision: 1,
                    generation: 0,
                    unappliedReviews: 0,
                    orphansAcknowledged: true,
                },
                positions,
            ),
            created: true,
        };
    }
    return { deck: deckFromLoad(await loadPracticeDeck(identity)), created: false };
}

function positionsBeforeRating(mutation: PracticeRatingMutation): Position[] {
    const key = getBoardState(mutation.sourcePosition.fen);
    return mutation.positions.map((position) =>
        getBoardState(position.fen) === key ? mutation.sourcePosition : position,
    );
}

async function persistRating(
    identity: PracticeDeckIdentity,
    committed: PracticeDeckValue,
    mutation: PracticeRatingMutation,
): Promise<PracticeDeckValue> {
    if (isFileDeckKey(identity) && committed.epoch === PRACTICE_FILE_DECK_ABSENT_EPOCH) {
        // A rating needs a stored card: create the deck from the cards before this rating, then
        // record it as a conflict retry would (the reloaded deck is the base).
        const ensured = await ensureCommittedFileDeck(
            identity,
            committed,
            positionsBeforeRating(mutation),
        );
        committed = ensured.deck;
        if (!ensured.created) {
            throw new PracticeWriteDroppedError(committed, queuedWriteNotSaved(), "rating");
        }
    }
    const baseRevision = committed.revision;
    let revision = committed.revision;
    let generation = committed.generation;
    let positions = mutation.positions;

    for (let retry = 0; ; retry += 1) {
        try {
            const nextRevision = await recordPracticeReview(
                identity,
                generation,
                revision,
                baseRevision,
                positionsDocument(positions),
                JSON.stringify(mutation.entry),
                mutation.entryId,
                payloadEpoch(committed),
            );
            return readyState(
                {
                    ...committed,
                    revision: nextRevision,
                    generation,
                },
                positions,
            );
        } catch (cause) {
            const error = normalizeError(cause);
            if (error.backendCategory !== "conflict") throw error;
            if (retry >= PRACTICE_MAX_CONFLICT_RETRIES) {
                throw new Error(i18n.t("Board.Practice.ConflictRetryExhausted"), {
                    cause: error,
                });
            }

            const reloaded = await loadPracticeDeck(identity);
            const reloadedDeck = deckFromLoad(reloaded);
            if (reloadedDeck.epoch !== committed.epoch) {
                throw new PracticeWriteDroppedError(reloadedDeck, error, "rating");
            }
            if (!reloaded.deck) {
                throw new Error(i18n.t("Board.Practice.DeckDisappeared"), {
                    cause: error,
                });
            }
            if (reloadedDeck.generation !== committed.generation) {
                throw new PracticeWriteDroppedError(reloadedDeck, error, "rating");
            }
            const boardState = getBoardState(mutation.sourcePosition.fen);
            const reloadedIndex = reloadedDeck.positions.findIndex(
                (position) => getBoardState(position.fen) === boardState,
            );
            const updatedPosition = positions.find(
                (position) => getBoardState(position.fen) === boardState,
            );
            const reloadedPosition =
                reloadedIndex === -1 ? undefined : reloadedDeck.positions[reloadedIndex];
            if (
                !reloadedPosition ||
                !updatedPosition ||
                !sameCard(reloadedPosition.card, mutation.sourcePosition.card)
            ) {
                throw new PracticeWriteDroppedError(reloadedDeck, error, "rating");
            }
            positions = reloadedDeck.positions.map((position, index) =>
                index === reloadedIndex ? { ...position, card: updatedPosition.card } : position,
            );
            revision = reloadedDeck.revision;
            generation = reloadedDeck.generation;
        }
    }
}

async function persistSync(
    identity: PracticeDeckIdentity,
    committed: PracticeDeckValue,
    positions: Position[],
    computedGeneration: number,
): Promise<PracticeDeckValue> {
    if (committed.generation !== computedGeneration) {
        return readyState(committed, committed.positions);
    }
    if (isFileDeckKey(identity)) {
        const ensured = await ensureCommittedFileDeck(identity, committed, positions);
        if (ensured.created) return ensured.deck;
        committed = ensured.deck;
    }
    let effectiveCommitted = committed;
    if (!isFileDeckKey(identity) && committed.revision === 0 && committed.generation === 0) {
        await ensurePracticeMigration();
        await migrateLegacyDeckInline(identity);
        const snapshot = await loadPracticeDeck(identity);
        const reloadedDeck = deckFromLoad(snapshot);
        if (reloadedDeck.epoch !== committed.epoch) {
            throw new PracticeWriteDroppedError(
                reloadedDeck,
                queuedWriteNotSaved(),
                "queued-write",
            );
        }
        effectiveCommitted = reloadedDeck;
    }
    const committedCards = new Map(
        effectiveCommitted.positions.map((position) => [
            getBoardState(position.fen),
            position.card,
        ]),
    );
    const mergedPositions = positions.map((position) => {
        const committedCard = committedCards.get(getBoardState(position.fen));
        return committedCard ? { ...position, card: committedCard } : position;
    });
    const revision = await syncPracticePositions(
        identity,
        effectiveCommitted.generation,
        effectiveCommitted.revision,
        positionsDocument(mergedPositions),
        payloadEpoch(effectiveCommitted),
    );
    return readyState({ ...effectiveCommitted, revision }, mergedPositions);
}

async function persistReset(
    identity: PracticeDeckIdentity,
    committed: PracticeDeckValue,
    positions: Position[],
): Promise<PracticeDeckValue> {
    const ensured = await ensureCommittedFileDeck(identity, committed, positions);
    // A deck this reset itself created holds exactly the reset's cards already.
    if (ensured.created) return ensured.deck;
    committed = ensured.deck;
    const revision = await resetPracticeDeck(
        identity,
        committed.generation,
        committed.revision,
        positionsDocument(positions),
        payloadEpoch(committed),
    );
    clearPracticeIdentityState(identity, false);
    return readyState(
        {
            ...committed,
            revision,
            generation: committed.generation + 1,
            unappliedReviews: 0,
            orphansAcknowledged: true,
        },
        positions,
    );
}

type QueuedWrite = {
    allowWhenBlocked?: boolean;
    task: (committed: PracticeDeckValue | null) => Promise<PracticeDeckValue>;
};

function enqueueWrite(controller: DeckController, write: QueuedWrite): Promise<PracticeDeckValue> {
    const run = controller.writeChain.then(async () => {
        if (controller.writeBlocked && !write.allowWhenBlocked) {
            throw queuedWriteNotSaved();
        }
        if (!write.allowWhenBlocked && !controller.committed) {
            throw queuedWriteNotSaved();
        }
        try {
            const next = await write.task(controller.committed);
            controller.committed = next;
            controller.writeBlocked = next.status !== "ready";
            return next;
        } catch (cause) {
            let error = cause;
            if (
                !(cause instanceof PracticeWriteDroppedError) &&
                normalizeError(cause).backendCategory === "conflict"
            ) {
                const reloaded = await hydrate(controller.identity);
                if (reloaded.epoch !== controller.committed?.epoch) {
                    error = new PracticeWriteDroppedError(reloaded, cause, "queued-write");
                }
            }
            if (error instanceof PracticeWriteDroppedError) {
                controller.committed = error.deck;
                controller.writeBlocked = error.deck.status !== "ready";
            } else {
                controller.writeBlocked = true;
            }
            throw error;
        }
    });
    controller.writeChain = run.then(
        () => undefined,
        () => undefined,
    );
    return run;
}

/**
 * What Repair runs for this deck: a per-game deck repairs itself under its epoch; a file deck
 * repairs the target its problem names (A14) — itself, its map (today's damaged-map path, which
 * ignores the ordinal) or one per-game source deck.
 */
function repairCall(
    identity: PracticeDeckIdentity,
    current: PracticeDeckValue,
): { identity: PracticeDeckIdentity; epoch: string | null } | null {
    if (!isFileDeckKey(identity)) {
        return current.repairEpoch === undefined ? null : { identity, epoch: current.repairEpoch };
    }
    switch (current.repairTarget?.kind) {
        case "file-deck":
            return { identity, epoch: null };
        case "map":
            return { identity: { file: identity.file, game: 0 }, epoch: null };
        case "game":
            return {
                identity: { file: identity.file, game: current.repairTarget.ordinal },
                epoch: current.repairTarget.epoch,
            };
        default:
            return null;
    }
}

function createController(identity: PracticeDeckIdentity): DeckController {
    return {
        identity,
        mounted: false,
        requestSequence: 0,
        writeBlocked: false,
        committed: null,
        writeChain: Promise.resolve(),
        syncTimer: null,
        syncResolve: null,
    };
}

export function createPracticeDeckAtom(
    identity: PracticeDeckIdentity,
): WritableAtom<PracticeDeckValue, [PracticeDeckAction], Promise<void> | void> {
    const controller = createController(identity);
    const initial = emptyDeck(identity.file === "" ? "ready" : "loading");
    const stateAtom = atom<PracticeDeckValue>(initial);
    const completeHydration = (
        sequence: number,
        loading: PracticeDeckValue,
        setState: (next: PracticeDeckValue) => void,
        run: Promise<PracticeDeckValue>,
    ): Promise<void> =>
        run.then(
            (next) => {
                // A superseded hydration must not touch the controller a newer one owns.
                if (sequence !== controller.requestSequence) return;
                controller.committed = next.status === "ready" ? next : null;
                controller.writeBlocked = next.status !== "ready";
                if (controller.mounted) setState(next);
            },
            (error) => {
                if (sequence !== controller.requestSequence) return;
                controller.committed = null;
                controller.writeBlocked = true;
                if (controller.mounted) setState(failureState(loading, error));
            },
        );
    const startHydration = (
        sequence: number,
        loading: PracticeDeckValue,
        setState: (next: PracticeDeckValue) => void,
        prelude?: () => Promise<void>,
    ): Promise<void> => {
        const run = controller.writeChain.then(async () => {
            await prelude?.();
            return hydrate(identity);
        });
        return completeHydration(sequence, loading, setState, run);
    };

    stateAtom.onMount = (setState) => {
        controller.mounted = true;
        controller.writeBlocked = false;
        controller.committed = identity.file === "" ? initial : null;
        setState(initial);
        const sequence = ++controller.requestSequence;
        void startHydration(sequence, initial, setState);
        return () => {
            controller.mounted = false;
            controller.requestSequence += 1;
            if (controller.syncTimer) clearTimeout(controller.syncTimer);
            controller.syncTimer = null;
            // A pending tree sync may be dropped on unmount; syncDeck rebuilds it on next open.
            controller.syncResolve?.();
            controller.syncResolve = null;
        };
    };

    const deckAtom = atom(
        (get) => get(stateAtom),
        (get, set, update: PracticeDeckAction) => {
            const current = get(stateAtom);
            const mutation: PracticeDeckMutation = isMutation(update)
                ? update
                : {
                      type: "sync",
                      positions:
                          typeof update === "function"
                              ? update(current).positions
                              : update.positions,
                  };

            if (identity.file === "") {
                if (mutation.type === "sync") {
                    set(stateAtom, readyState(current, mutation.positions));
                }
                return Promise.resolve();
            }

            if (mutation.type === "retry") {
                const sequence = ++controller.requestSequence;
                const loading = emptyDeck("loading");
                controller.writeBlocked = false;
                controller.committed = null;
                set(stateAtom, loading);
                return startHydration(
                    sequence,
                    loading,
                    (next) => set(stateAtom, next),
                    async () => {
                        clearPracticeIdentityState(identity, true);
                        await ensurePracticeMigration();
                    },
                );
            }

            const observeWrite = (
                run: Promise<PracticeDeckValue>,
                sequence: number,
                pending: PracticeDeckValue,
            ): Promise<void> =>
                run.then(
                    (next) => {
                        if (controller.mounted && sequence === controller.requestSequence) {
                            set(stateAtom, next);
                        }
                    },
                    (error) => {
                        reportWriteFailure(error);
                        const resetApplied =
                            mutation.type === "reset" &&
                            normalizeError(error).category === "applied-despite-error";
                        if (resetApplied) clearPracticeIdentityState(identity, false);
                        if (!controller.mounted) return;
                        if (sequence !== controller.requestSequence) {
                            const visible = get(stateAtom);
                            if (
                                !(error instanceof PracticeWriteDroppedError) &&
                                controller.writeBlocked &&
                                visible.status === "ready"
                            ) {
                                set(stateAtom, writeFailureState(visible, error));
                            }
                            return;
                        }
                        if (error instanceof PracticeWriteDroppedError) {
                            set(stateAtom, error.deck);
                            return;
                        }
                        if (resetApplied) {
                            const committed = controller.committed ?? pending;
                            set(
                                stateAtom,
                                writeFailureState(
                                    {
                                        ...pending,
                                        revision:
                                            committed.revision === PRACTICE_REVISION_MAX
                                                ? 1
                                                : committed.revision + 1,
                                        generation: committed.generation + 1,
                                        unappliedReviews: 0,
                                        orphansAcknowledged: true,
                                    },
                                    error,
                                ),
                            );
                            return;
                        }
                        set(stateAtom, writeFailureState(pending, error));
                    },
                );

            if (mutation.type === "repair") {
                const sequence = ++controller.requestSequence;
                const pending = {
                    ...current,
                    status: "write-pending" as const,
                    error: undefined,
                };
                set(stateAtom, pending);
                const run = enqueueWrite(controller, {
                    allowWhenBlocked: true,
                    task: async () => {
                        const repair = repairCall(identity, current);
                        if (!repair) throw queuedWriteNotSaved();
                        const clear = () => {
                            if (!sameDeckIdentity(repair.identity, identity)) {
                                clearPracticeIdentityState(repair.identity, false);
                            }
                            clearPracticeIdentityState(identity, true);
                        };
                        try {
                            await repairPracticeDeck(repair.identity, repair.epoch);
                        } catch (error) {
                            if (normalizeError(error).backendCategory !== "conflict") throw error;
                            clear();
                            throw new PracticeWriteDroppedError(
                                await hydrate(identity),
                                error,
                                "queued-write",
                            );
                        }
                        controller.writeBlocked = false;
                        clear();
                        return hydrate(identity);
                    },
                });
                return observeWrite(run, sequence, pending);
            }

            if (current.status === "loading" || current.status === "read-failed") {
                return Promise.resolve();
            }
            if (controller.writeBlocked || current.status === "write-blocked") {
                reportWriteFailure(queuedWriteNotSaved());
                return Promise.resolve();
            }

            if (mutation.type === "acknowledge") {
                const sequence = ++controller.requestSequence;
                const pending = {
                    ...current,
                    status: "write-pending" as const,
                    error: undefined,
                };
                set(stateAtom, pending);
                const run = enqueueWrite(controller, {
                    task: async (committed) => {
                        if (!committed) throw queuedWriteNotSaved();
                        await acknowledgePracticeOrphans(
                            identity,
                            committed.generation,
                            committed.unappliedReviews,
                            payloadEpoch(current),
                        );
                        return readyState(
                            { ...committed, orphansAcknowledged: true },
                            committed.positions,
                        );
                    },
                });
                return observeWrite(run, sequence, pending);
            }

            const sequence = ++controller.requestSequence;
            const syncGeneration = current.generation;
            const computedEpoch = current.epoch;
            const pending = {
                ...current,
                positions: mutation.positions,
                status: "write-pending" as const,
                error: undefined,
            };
            set(stateAtom, pending);

            const run = () =>
                enqueueWrite(controller, {
                    task: async (committed) => {
                        if (!committed) throw queuedWriteNotSaved();
                        if (committed.epoch !== computedEpoch) {
                            throw new PracticeWriteDroppedError(
                                committed,
                                queuedWriteNotSaved(),
                                mutation.type === "rating" ? "rating" : "queued-write",
                            );
                        }
                        if (mutation.type === "rating") {
                            return persistRating(controller.identity, committed, mutation);
                        }
                        if (mutation.type === "reset") {
                            return persistReset(controller.identity, committed, mutation.positions);
                        }
                        return persistSync(
                            controller.identity,
                            committed,
                            mutation.positions,
                            syncGeneration,
                        );
                    },
                });

            if (mutation.type !== "sync") {
                return observeWrite(run(), sequence, pending);
            }

            if (controller.syncTimer) clearTimeout(controller.syncTimer);
            controller.syncResolve?.();
            return new Promise<void>((resolve) => {
                controller.syncResolve = resolve;
                controller.syncTimer = setTimeout(() => {
                    controller.syncTimer = null;
                    controller.syncResolve = null;
                    void observeWrite(run(), sequence, pending).finally(resolve);
                }, PRACTICE_SYNC_DEBOUNCE_MS);
            });
        },
    );
    return deckAtom;
}
