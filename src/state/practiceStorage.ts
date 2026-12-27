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
    PracticeReviewPage,
    PracticeStoreAnomaly,
} from "@/bindings";
import {
    errorCategoryOf,
    normalizeError,
    safeFailureContext,
    warnSafely,
    type AppError,
} from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import i18n from "@/i18n";
import type { ReviewLog } from "ts-fsrs";
import { z } from "zod";
import { mergePracticeDecks, type Position, positionSchema } from "@/utils/practicePosition";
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

export type PracticeDeckStatus =
    | "loading"
    | "ready"
    | "read-failed"
    | "write-blocked"
    | "write-pending";

export type PracticeDeckValue = {
    epoch?: string;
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

/** One game's deck of a file (a file deck's sources and their repair). */
export type PracticeDeckKey = { file: string; game: number };

/** A repertoire file's own deck: every game's cards, one card per position. */
export type PracticeFileDeckKey = { file: string; deck: "file" };

/** Any stored deck: the native facade, failure records and repair targets address both kinds. */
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

/** The files' per-game decks and maps the last inventory found damaged or unreadable. */
let practiceInventoryFailures = new Map<string, AppError>();
let reportedInventoryAnomalies = new Set<string>();
/** The current inventory; null when it failed, which blocks every practice write. */
let practiceInventoryPromise: Promise<PracticeDeckInventory | null> | undefined;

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

export function reportPracticeInventoryAnomalies(inventory: PracticeDeckInventory): void {
    // An inventory covers the whole store, so its records replace the previous ones; only the user
    // notification is deduplicated.
    practiceInventoryFailures.clear();
    for (const anomaly of inventory.anomalies) {
        // A file deck's own load classifies its failure and names its repair target, so no
        // per-identity record is kept for it here.
        if (anomaly.fileId !== null && !anomaly.fileDeck) {
            const identity: PracticeDeckIdentity = {
                file: anomaly.fileId,
                game: anomaly.game ?? PRACTICE_FILE_WIDE_FAILURE_GAME,
            };
            practiceInventoryFailures.set(
                identityKey(identity),
                inventoryAppError(anomaly, displayIdentity(identity)),
            );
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
        const labels = anomalies.map((anomaly) =>
            anomaly.fileId !== null && anomaly.fileDeck
                ? displayIdentity(fileDeckKey(anomaly.fileId))
                : anomaly.fileId !== null && anomaly.game !== null
                  ? displayIdentity({ file: anomaly.fileId, game: anomaly.game })
                  : anomaly.leaf,
        );
        reportPersistError(new Error(i18n.t(reasonKey, { decks: labels.join(", ") })));
    }
}

/** A delete changes every ordinal in this file, so no cached damage identity survives it. */
export function clearPracticeFileFailures(fileId: string): void {
    for (const key of practiceInventoryFailures.keys()) {
        if (key.startsWith(`${fileId}\u0000`)) {
            practiceInventoryFailures.delete(key);
        }
    }
}

/** One inventory, or null when it failed. Never rejects. */
async function runPracticeInventory(): Promise<PracticeDeckInventory | null> {
    try {
        const inventory = await listPracticeDecks();
        reportPracticeInventoryAnomalies(inventory);
        return inventory;
    } catch (error) {
        const { message } = safeFailureContext(error);
        warnSafely(`Practice inventory failed (${errorCategoryOf(error)}): ${message}`);
        reportPersistError(new Error(i18n.t("Board.Practice.InventoryFailed"), { cause: error }));
        return null;
    }
}

/** The current inventory, first taken at startup, or null when it failed. Never rejects. */
export function ensurePracticeInventory(): Promise<PracticeDeckInventory | null> {
    practiceInventoryPromise ??= runPracticeInventory();
    return practiceInventoryPromise;
}

/**
 * Takes the current inventory again (Retry, Repair, before saved data is cleared), once one still
 * in flight has settled, so its older records cannot replace the newer ones.
 */
export function refreshPracticeInventory(): Promise<PracticeDeckInventory | null> {
    const settled = practiceInventoryPromise ?? Promise.resolve(null);
    practiceInventoryPromise = settled.then(runPracticeInventory);
    return practiceInventoryPromise;
}

export async function ensurePracticeFileReorderReady(fileId: string): Promise<void> {
    const current = ensurePracticeInventory();
    const inventory = await current;
    try {
        if (!inventory) throw new Error(i18n.t("Board.Practice.InventoryFailed"));
        // Only per-game damage is recorded here: a reorder never touches the file's own deck.
        for (const [key, failure] of practiceInventoryFailures) {
            if (key.startsWith(`${fileId}\u0000`)) throw new Error(failure.message);
        }
    } catch (error) {
        if (practiceInventoryPromise === current) practiceInventoryPromise = undefined;
        throw error;
    }
}

/** Whether a run that carries practice progress into a new deck may read and write decks. */
export type PracticeCarryReadiness = {
    /** The startup inventory succeeded: a new deck may be written. */
    writable: boolean;
};

/**
 * Evaluates the settled startup inventory once for a whole run (combining files into one
 * repertoire). It waits for the inventory `ensurePracticeInventory` owns and never starts another
 * one, so a run over several failing files raises no further notice; unlike
 * `ensurePracticeFileReorderReady` it neither throws nor forgets the inventory.
 */
export async function practiceCarryReadiness(): Promise<PracticeCarryReadiness> {
    return { writable: (await ensurePracticeInventory()) !== null };
}

/**
 * The positions of a file deck (none when it has no deck); throws when it cannot be read. A
 * failed creation step (A8) is a failure, never "none".
 */
export async function readPracticeDeckPositions(
    identity: PracticeFileDeckKey,
): Promise<Position[]> {
    const load = await openFileDeck(identity);
    return load.deck ? parsePositionsDocument(load.deck.positionsDocument) : [];
}

/** A file deck cannot be built: one of its decks needs repair, or no inventory succeeded. */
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

/** Fails closed when the startup inventory failed: no repair is offered while writes are blocked. */
async function requirePracticeInventory(): Promise<void> {
    if (await ensurePracticeInventory()) return;
    throw new PracticeFileDeckBlockedError(
        errorAsAppError(new Error(i18n.t("Board.Practice.InventoryFailed"))),
        undefined,
    );
}

/** Settles, never rejects, once every inventory requested so far has ended. */
let sharedInventoryTail: Promise<unknown> = Promise.resolve();
let sharedInventoryWaiting: Promise<PracticeDeckInventory> | undefined;

/**
 * An inventory that starts after this call. It reads every deck of every file, so one runs at a
 * time and all callers that wait for the next one share it.
 */
function freshPracticeInventory(): Promise<PracticeDeckInventory> {
    if (sharedInventoryWaiting) return sharedInventoryWaiting;
    const next = sharedInventoryTail.then(async () => {
        sharedInventoryWaiting = undefined;
        const inventory = await listPracticeDecks();
        reportPracticeInventoryAnomalies(inventory);
        return inventory;
    });
    sharedInventoryWaiting = next;
    sharedInventoryTail = next.catch(() => undefined);
    return next;
}

/**
 * Loads a file's deck. Loading validates it: a present epoch proves a healthy deck and damage is
 * an error, never "absent". Only an absent deck needs the creation step, whose inventory costs a
 * read of the whole practice store.
 */
async function openFileDeck(identity: PracticeFileDeckKey): Promise<PracticeDeckLoad> {
    await requirePracticeInventory();
    const load = await loadPracticeDeck(identity);
    if (load.epoch !== PRACTICE_FILE_DECK_ABSENT_EPOCH) return load;
    return (await ensureFileDeck(identity.file)) ? loadPracticeDeck(identity) : load;
}

/**
 * The step that gives a repertoire file its own deck (f-20261212-09 A3/A8): from a fresh
 * inventory, the per-game decks are read, merged (the card
 * reviewed most recently wins per position) and committed natively in one compare-and-swap. A
 * file that already has a healthy file deck, or has no per-game deck with positions, needs no
 * step. One rerun on a race; a second race fails. Resolves to whether the file has its own deck
 * now.
 */
async function runFileDeckStep(file: string): Promise<boolean> {
    await requirePracticeInventory();
    for (let attempt = 0; ; attempt += 1) {
        const throwIfRetried = (error: unknown) => {
            if (attempt > 0) throw error;
        };
        const inventory = await freshPracticeInventory();
        const exists = inventory.fileDecks.some((deck) => deck.fileId === file);
        const blocked = fileDeckBlock(file, inventory, exists);
        if (blocked) throw blocked;
        if (exists) return true;
        const games = inventory.decks
            .filter((deck) => deck.fileId === file)
            .map((deck) => deck.game)
            .sort((left, right) => left - right);
        if (games.length === 0) return false;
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
            if (sources.length === 0) return false;
            await createPracticeFileDeck(
                file,
                loads[0].load.epoch,
                sources,
                mergePracticeDecks(decks),
            );
            return true;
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

/** Names the repair target of a failure from a fresh inventory, or none when it proves no damage. */
async function classifyFileDeckFailure(
    file: string,
    error: unknown,
): Promise<PracticeFileDeckBlockedError> {
    try {
        const inventory = await freshPracticeInventory();
        const exists = inventory.fileDecks.some((deck) => deck.fileId === file);
        const blocked = fileDeckBlock(file, inventory, exists);
        if (blocked) return blocked;
    } catch {
        // The original failure stands.
    }
    return new PracticeFileDeckBlockedError(normalizeError(error), undefined);
}

const fileDeckSteps = new Map<string, Promise<boolean>>();

/**
 * Runs the file deck's creation step, one at a time per file, and resolves to whether the file has
 * its own deck now. A settled step is forgotten, so a retry or repair runs it again against a
 * fresh inventory. File keys are capability ids, which never name a file of another workspace.
 */
export function ensureFileDeck(file: string): Promise<boolean> {
    const known = fileDeckSteps.get(file);
    if (known) return known;
    const step = runFileDeckStep(file).finally(() => {
        if (fileDeckSteps.get(file) === step) fileDeckSteps.delete(file);
    });
    fileDeckSteps.set(file, step);
    return step;
}

export function resetPracticeInventoryForTests(): void {
    practiceInventoryPromise = undefined;
    fileDeckSteps.clear();
    sharedInventoryTail = Promise.resolve();
    sharedInventoryWaiting = undefined;
    practiceInventoryFailures = new Map();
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
    identity: PracticeFileDeckKey,
    generation: number,
    revision: number,
    baseRevision: number,
    positionsDocument: string,
    entry: string,
    entryId: string,
    expectedEpoch: string,
): Promise<number> {
    return invokePractice(identity.file, () =>
        tauri.recordPracticeReview(identity.file, expectedEpoch, {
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
    identity: PracticeFileDeckKey,
    generation: number,
    revision: number,
    positionsDocument: string,
    expectedEpoch: string,
): Promise<number> {
    return invokePractice(identity.file, () =>
        tauri.syncPracticePositions(
            identity.file,
            generation,
            revision,
            positionsDocument,
            expectedEpoch,
        ),
    );
}

export async function resetPracticeDeck(
    identity: PracticeFileDeckKey,
    generation: number,
    revision: number,
    positionsDocument: string,
    expectedEpoch: string,
): Promise<number> {
    return invokePractice(identity.file, () =>
        tauri.resetPracticeDeck(
            identity.file,
            generation,
            revision,
            positionsDocument,
            expectedEpoch,
        ),
    );
}

export async function loadPracticeReviews(
    identity: PracticeFileDeckKey,
    cursor: string | null,
    limit: number,
    expectedEpoch: string,
): Promise<PracticeReviewPage> {
    return invokePractice(identity.file, () =>
        tauri.loadPracticeReviews(identity.file, cursor, limit, expectedEpoch),
    );
}

export async function acknowledgePracticeOrphans(
    identity: PracticeFileDeckKey,
    generation: number,
    acknowledgedCount: number,
    expectedEpoch: string,
): Promise<null> {
    return invokePractice(identity.file, () =>
        tauri.acknowledgePracticeOrphans(
            identity.file,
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
    const normalized = normalizeError(error);
    return {
        ...current,
        status: "read-failed",
        repairable:
            normalized.backendCategory === "invalid-input" && normalized.rootFailure === "unusable",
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
    identity: PracticeFileDeckKey;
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

/**
 * A file deck, created first when it is absent (A8). A problem in a deck it is built from
 * names that deck as the repair target (A14). An unsaved game (no file) has an empty deck.
 */
async function hydrate(identity: PracticeFileDeckKey): Promise<PracticeDeckValue> {
    if (identity.file === "") return emptyDeck("ready");
    try {
        return deckFromLoad(await openFileDeck(identity));
    } catch (cause) {
        const error =
            cause instanceof PracticeFileDeckBlockedError
                ? cause
                : await classifyFileDeckFailure(identity.file, cause);
        return {
            ...failureState(emptyDeck(), error.appError),
            repairable: error.target !== undefined,
            repairTarget: error.target,
        };
    }
}

/**
 * The first write of a file deck that does not exist yet creates it (A3/A7): `Created` adopts the
 * new deck; `Exists` reloads it, and the write then goes on against the deck that is there.
 */
async function ensureCommittedFileDeck(
    identity: PracticeFileDeckKey,
    committed: PracticeDeckValue,
    positions: Position[],
): Promise<{ deck: PracticeDeckValue; created: boolean }> {
    if (committed.epoch !== PRACTICE_FILE_DECK_ABSENT_EPOCH) {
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
    identity: PracticeFileDeckKey,
    committed: PracticeDeckValue,
    mutation: PracticeRatingMutation,
): Promise<PracticeDeckValue> {
    if (committed.epoch === PRACTICE_FILE_DECK_ABSENT_EPOCH) {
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
    identity: PracticeFileDeckKey,
    committed: PracticeDeckValue,
    positions: Position[],
    computedGeneration: number,
): Promise<PracticeDeckValue> {
    if (committed.generation !== computedGeneration) {
        return readyState(committed, committed.positions);
    }
    const ensured = await ensureCommittedFileDeck(identity, committed, positions);
    if (ensured.created) return ensured.deck;
    const effectiveCommitted = ensured.deck;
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
    identity: PracticeFileDeckKey,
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
 * What Repair runs for a file deck: the target its problem names (A14) — itself, its map (today's
 * damaged-map path, which ignores the ordinal) or one per-game source deck.
 */
function repairCall(
    identity: PracticeFileDeckKey,
    current: PracticeDeckValue,
): { identity: PracticeDeckIdentity; epoch: string | null } | null {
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

function createController(identity: PracticeFileDeckKey): DeckController {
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
    identity: PracticeFileDeckKey,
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
                        await refreshPracticeInventory();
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
                        try {
                            await repairPracticeDeck(repair.identity, repair.epoch);
                        } catch (error) {
                            if (normalizeError(error).backendCategory !== "conflict") throw error;
                            void refreshPracticeInventory();
                            throw new PracticeWriteDroppedError(
                                await hydrate(identity),
                                error,
                                "queued-write",
                            );
                        }
                        controller.writeBlocked = false;
                        void refreshPracticeInventory();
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
