import {
    type ClockUpdateEvent,
    commands,
    events,
    type GameConfig,
    type GameMoveEvent,
    type GameOverEvent,
    type GameState,
    type OpeningBookConfig,
    type ProgressEvent as WireProgressEvent,
    type Result as GeneratedResult,
    type TimeControl,
} from "@/bindings/generated";
import type {
    AccountCompletion,
    AccountImportRequest,
    DatabaseHandle,
    ProgressEvent,
    ProgressItem,
} from "@/bindings";
import { recordDatabaseWrite } from "./databaseWrites";
import { normalizeError } from "./errors";
import { ChessRiddleCommandError, LibrarySyncCommandError } from "./chessriddle";
import {
    CoachCommandError,
    NotebookCommandError,
    ReviewCacheCommandError,
    RepertoireCheckCommandError,
    SavedConversationCommandError,
} from "./coach";
import { error as logError, getCurrentWindow } from "./native";
import { capabilityKey } from "@/utils/pathCapabilities";

const MAX_SAFE_COUNTER = BigInt(Number.MAX_SAFE_INTEGER);
/**
 * Commands whose failures cross the boundary only as their owner's closed error vocabulary. Each
 * maps to the error class that reduces any cause to that vocabulary.
 */
const CLOSED_ERROR_COMMANDS = new Map<PropertyKey, new (cause: unknown) => Error>([
    ["chessriddleTrainingAvailable", ChessRiddleCommandError],
    ["chessriddleTrainingNext", ChessRiddleCommandError],
    ["chessriddleMistakeCount", ChessRiddleCommandError],
    ["chessriddleTrainingSubmit", ChessRiddleCommandError],
    ["chessriddleTrainingHint", ChessRiddleCommandError],
    ["chessriddleTrainingSolvingAid", ChessRiddleCommandError],
    ["chessriddleTrainingClassify", ChessRiddleCommandError],
    ["chessriddleCoordinatesSubmit", ChessRiddleCommandError],
    ["chessriddleOpenPage", ChessRiddleCommandError],
    ["chessriddleActiveRun", ChessRiddleCommandError],
    ["chessriddleTrainingPlans", ChessRiddleCommandError],
    ["chessriddleStartRun", ChessRiddleCommandError],
    ["chessriddleReadRun", ChessRiddleCommandError],
    ["chessriddleSubmitRun", ChessRiddleCommandError],
    ["chessriddleAbortRun", ChessRiddleCommandError],
    ["chessriddleRunFeedback", ChessRiddleCommandError],
    ["chessriddleTrainingSettings", ChessRiddleCommandError],
    ["chessriddleSaveTrainingSettings", ChessRiddleCommandError],
    ["chessriddleTrainingMotifs", ChessRiddleCommandError],
    ["chessriddleTrainingOpenings", ChessRiddleCommandError],
    ["chessriddleAccount", ChessRiddleCommandError],
    ["connectChessriddle", ChessRiddleCommandError],
    ["waitingChessriddleSignIn", ChessRiddleCommandError],
    ["disconnectChessriddle", ChessRiddleCommandError],
    ["librarySyncSnapshot", LibrarySyncCommandError],
    ["librarySyncTurnOn", LibrarySyncCommandError],
    ["librarySyncTurnOff", LibrarySyncCommandError],
    ["librarySyncSetFileSelected", LibrarySyncCommandError],
    ["librarySyncNow", LibrarySyncCommandError],
    ["librarySyncGetRemote", LibrarySyncCommandError],
    ["librarySyncResolveConflict", LibrarySyncCommandError],
    ["librarySyncAnswerDatabaseFolder", LibrarySyncCommandError],
    ["coachAvailable", CoachCommandError],
    ["coachConnectionHandles", CoachCommandError],
    ["coachConnections", CoachCommandError],
    ["coachSaveApiConnection", CoachCommandError],
    ["coachRemoveConnection", CoachCommandError],
    ["coachModels", CoachCommandError],
    ["personalTurn", CoachCommandError],
    ["coachJobStep", CoachCommandError],
    ["personalToolAnswer", CoachCommandError],
    ["coachSignInChatgpt", CoachCommandError],
    ["coachBeginGrokSignIn", CoachCommandError],
    ["coachFinishGrokSignIn", CoachCommandError],
    ["coachOpenUsage", CoachCommandError],
    ["scoresheetPickPhotos", CoachCommandError],
    ["scoresheetPastePhoto", CoachCommandError],
    ["scoresheetTakeDroppedPhotos", CoachCommandError],
    ["scoresheetRead", CoachCommandError],
    ["scoresheetStorePhotos", CoachCommandError],
    ["scoresheetReadPhotos", CoachCommandError],
    ["coachPastePicture", CoachCommandError],
    ["coachChoosePicture", CoachCommandError],
    ["coachChatChoosePictures", CoachCommandError],
    ["coachChatTakeDroppedPictures", CoachCommandError],
    ["coachReadPosition", CoachCommandError],
    ["coachReadBookMoves", CoachCommandError],
    ["coachPickDocument", CoachCommandError],
    ["coachImportPart", CoachCommandError],
    ["coachImportCompare", CoachCommandError],
    ["coachReadGameNote", CoachCommandError],
    ["coachReadTrackingSheetPart", CoachCommandError],
    ["coachAttachMaterialFile", CoachCommandError],
    ["coachChooseMaterialFile", CoachCommandError],
    ["coachAttachChosenMaterialFile", CoachCommandError],
    ["coachRemoveMaterialFile", CoachCommandError],
    ["coachReadMaterialFile", CoachCommandError],
    ["coachSaveMaterialText", CoachCommandError],
    ["coachPracticeSessionAppend", CoachCommandError],
    ["coachPracticeSessionEnd", CoachCommandError],
    ["coachPracticeSessionRun", CoachCommandError],
    ["coachPracticePuzzle", CoachCommandError],
    ["coachPracticeAttemptNote", NotebookCommandError],
    ["coachPracticeAttemptNoteRead", NotebookCommandError],
    ["reviewCacheReconcileSource", ReviewCacheCommandError],
    ["reviewCacheSettledGames", ReviewCacheCommandError],
    ["reviewCachePruneSources", ReviewCacheCommandError],
    ["reviewCacheGetAnalysis", ReviewCacheCommandError],
    ["reviewCachePutAnalysis", ReviewCacheCommandError],
    ["reviewCachePutGameSummary", ReviewCacheCommandError],
    ["reviewCacheReportInvalid", ReviewCacheCommandError],
    ["reviewCacheQueryReviewedWindow", ReviewCacheCommandError],
    ["reviewCacheLookupByAnalysisKey", ReviewCacheCommandError],
    ["coachConversationsList", SavedConversationCommandError],
    ["coachConversationRead", SavedConversationCommandError],
    ["coachConversationSave", SavedConversationCommandError],
    ["coachConversationRename", SavedConversationCommandError],
    ["coachConversationDelete", SavedConversationCommandError],
    ["coachChessdbAnswers", RepertoireCheckCommandError],
    ["coachChessdbAnswerSave", RepertoireCheckCommandError],
    ["notebookListEntries", NotebookCommandError],
    ["notebookCreateEntry", NotebookCommandError],
    ["notebookImportCheck", NotebookCommandError],
    ["notebookImportSave", NotebookCommandError],
    ["notebookUpdateEntry", NotebookCommandError],
    ["notebookSetEntryArchived", NotebookCommandError],
    ["notebookSetPrincipleFocus", NotebookCommandError],
    ["notebookDeleteEntry", NotebookCommandError],
    ["notebookKeptRepertoireMoves", NotebookCommandError],
    ["notebookLessonTrainingItems", NotebookCommandError],
    ["notebookRecordLessonReview", NotebookCommandError],
    ["notebookExportMarkdown", NotebookCommandError],
    ["notebookDamagedStatus", NotebookCommandError],
    ["notebookRestoreBackup", NotebookCommandError],
    ["notebookStartEmpty", NotebookCommandError],
    ["notebookListMistakeCategories", NotebookCommandError],
    ["notebookCreateMistakeCategory", NotebookCommandError],
    ["notebookRenameMistakeCategory", NotebookCommandError],
    ["notebookReorderMistakeCategories", NotebookCommandError],
    ["notebookDeleteMistakeCategory", NotebookCommandError],
    ["notebookGameNotesExist", NotebookCommandError],
    ["notebookGetGameNote", NotebookCommandError],
    ["notebookSaveGameNote", NotebookCommandError],
    ["notebookSaveGameNotes", NotebookCommandError],
    ["notebookImportGameNotes", NotebookCommandError],
    ["notebookDeleteGameNote", NotebookCommandError],
    ["notebookListGameNotes", NotebookCommandError],
    ["notebookMistakeTally", NotebookCommandError],
    ["notebookPrincipleCounts", NotebookCommandError],
    ["notebookGetTrainingPlan", NotebookCommandError],
    ["notebookDismissTrainingSetup", NotebookCommandError],
    ["notebookSaveTrainingPlan", NotebookCommandError],
    ["notebookListMaterials", NotebookCommandError],
    ["notebookCreateMaterial", NotebookCommandError],
    ["notebookUpdateMaterial", NotebookCommandError],
    ["notebookSetMaterialStatus", NotebookCommandError],
    ["notebookDeleteMaterial", NotebookCommandError],
    ["notebookListSessionNotes", NotebookCommandError],
    ["notebookCreateSessionNote", NotebookCommandError],
    ["notebookUpdateSessionNote", NotebookCommandError],
    ["notebookDeleteSessionNote", NotebookCommandError],
    ["notebookTrainingMinutesSummary", NotebookCommandError],
    ["notebookGetAutoLog", NotebookCommandError],
    ["notebookSetAutoLog", NotebookCommandError],
    ["notebookLogPendingSessions", NotebookCommandError],
    ["notebookLogAccountTraining", NotebookCommandError],
    ["notebookPlayedGamesSince", NotebookCommandError],
    ["notebookLogPlayedGames", NotebookCommandError],
    ["notebookRecordAnalysisTime", NotebookCommandError],
    ["notebookTrainingReviewOfferFacts", NotebookCommandError],
    ["notebookCreateTrainingReview", NotebookCommandError],
    ["notebookSkipTrainingReview", NotebookCommandError],
    ["notebookUpdateTrainingReview", NotebookCommandError],
    ["notebookFillTrainingReviewFacts", NotebookCommandError],
    ["notebookDeleteTrainingReview", NotebookCommandError],
    ["notebookListTrainingReviews", NotebookCommandError],
    ["notebookGetTrainingReview", NotebookCommandError],
    ["notebookEarlierMonthlyRatings", NotebookCommandError],
    ["notebookGameNoteFactsSummary", NotebookCommandError],
    ["notebookListCoachChanges", NotebookCommandError],
    ["notebookUndoCoachChange", NotebookCommandError],
    ["notebookUndoCoachTurn", NotebookCommandError],
    ["coachJob", NotebookCommandError],
    ["coachJobChange", NotebookCommandError],
    ["coachJobUndo", NotebookCommandError],
    ["notebookGetPlayerProfile", NotebookCommandError],
    ["notebookSetPlayerProfileField", NotebookCommandError],
    ["notebookListCalendar", NotebookCommandError],
    ["notebookCreateTasks", NotebookCommandError],
    ["notebookUpdateTask", NotebookCommandError],
    ["notebookSetTaskDone", NotebookCommandError],
    ["notebookSetTaskComment", NotebookCommandError],
    ["notebookDeleteTask", NotebookCommandError],
    ["notebookCreateEvent", NotebookCommandError],
    ["notebookUpdateEvent", NotebookCommandError],
    ["notebookSkipEventDay", NotebookCommandError],
    ["notebookDeleteEvent", NotebookCommandError],
    ["notebookExportCalendar", NotebookCommandError],
    ["notebookAddProposedTasks", NotebookCommandError],
]);

type GameCounterFields = Pick<GameState, "session" | "revision">;
type GameCounterWireInput<T extends GameCounterFields> = Omit<T, keyof GameCounterFields> & {
    [Field in keyof GameCounterFields]: number | GameCounterFields[Field];
};

export type GameConfigInput = Omit<
    GameConfig,
    "whiteTimeControl" | "blackTimeControl" | "openingBook"
> & {
    whiteTimeControl: NumericTimeControl | null;
    blackTimeControl: NumericTimeControl | null;
    openingBook: NumericOpeningBookConfig | null;
};

type NumericTimeControl = Omit<TimeControl, "initialTime" | "increment"> & {
    initialTime: number;
    increment: number;
};

type NumericOpeningBookConfig = Omit<OpeningBookConfig, "maxPly"> & {
    maxPly?: number;
};

export function decodeCounter(value: unknown, field: string): bigint {
    if (typeof value === "bigint") {
        if (value >= 0 && value <= MAX_SAFE_COUNTER) return value;
    } else if (typeof value === "number") {
        if (Number.isSafeInteger(value) && value >= 0) return BigInt(value);
    }
    throw new TypeError(`${field} must be a nonnegative safe integer`);
}

export function encodeCounter(value: bigint, field: string): number {
    if (typeof value !== "bigint" || value < 0 || value > MAX_SAFE_COUNTER) {
        throw new TypeError(`${field} must be a nonnegative safe integer`);
    }
    return Number(value);
}

export function normalizeGameState(value: GameCounterWireInput<GameState>): GameState {
    return normalizeCounterPair(value);
}

export function normalizeGameMoveEvent(value: GameCounterWireInput<GameMoveEvent>): GameMoveEvent {
    return normalizeCounterPair(value);
}

export function normalizeClockUpdateEvent(
    value: GameCounterWireInput<ClockUpdateEvent>,
): ClockUpdateEvent {
    return normalizeCounterPair(value);
}

export function normalizeGameOverEvent(value: GameCounterWireInput<GameOverEvent>): GameOverEvent {
    return normalizeCounterPair(value);
}

function normalizeCounterPair<T extends GameCounterFields>(
    value: GameCounterWireInput<T>,
): Omit<T, keyof GameCounterFields> & GameCounterFields {
    return {
        ...value,
        session: decodeCounter(value.session, "session"),
        revision: decodeCounter(value.revision, "revision"),
    };
}

const MAX_PROGRESS_GENERATION = 18446744073709551615n;

function decodeProgressGeneration(value: unknown): bigint {
    if (typeof value === "string" && /^(0|[1-9][0-9]*)$/.test(value) && value.length <= 20) {
        const generation = BigInt(value);
        if (generation <= MAX_PROGRESS_GENERATION) return generation;
    }
    throw new TypeError("generation must be a canonical unsigned u64 decimal string");
}

function normalizeProgressGeneration<T extends { generation: string }>(
    value: T,
): Omit<T, "generation"> & { generation: bigint } {
    return { ...value, generation: decodeProgressGeneration(value.generation) };
}

type CommandResult<T> = GeneratedResult<T, unknown>;

type SuccessResult<T> = Extract<T, { status: "ok" }>;
type UnwrapResult<T> = [SuccessResult<T>] extends [never]
    ? T
    : SuccessResult<T> extends { data: infer Value }
      ? Awaited<Value>
      : T;
type FacadeCommand<T> = T extends (...args: any[]) => Promise<any>
    ? (...args: Parameters<T>) => Promise<UnwrapResult<Awaited<ReturnType<T>>>>
    : never;
type GeneratedCommands = {
    [Name in keyof typeof commands]: FacadeCommand<(typeof commands)[Name]>;
};
export type NativeReadOptions = { signal?: AbortSignal };
type NativeReadCommandName =
    | "searchPosition"
    | "searchPositionsStats"
    | "searchPositionsCounts"
    | "getPlayersGameInfo"
    | "preloadReferenceDb"
    | "getGames"
    | "getDbGame"
    | "getGamePosition"
    | "getAdjacentGame"
    | "getPlayers"
    | "getTournaments"
    | "getTournamentCrossTableGames"
    | "getPlayerTournaments"
    | "getPlayerEloGames"
    | "listWorkspaceDatabases"
    | "getPuzzle"
    | "listPuzzleDatabases"
    | "getPuzzleThemes"
    | "getThemesForPuzzle"
    | "countPgnGames"
    | "fileRevision"
    | "readGame"
    | "readGames"
    | "lexPgn"
    | "lexPgnGames"
    | "listFileWorkspace"
    | "listWorkspaceTrash"
    | "listLinkedCollections"
    | "resolveLinkedGame"
    | "collectionForDatabase"
    | "scoresheetRead"
    | "scoresheetReadPhotos"
    | "coachReadPosition"
    | "coachReadBookMoves"
    | "coachPickDocument"
    | "coachImportPart"
    | "coachImportCompare"
    | "coachReadGameNote"
    | "coachReadTrackingSheetPart"
    | "coachAttachMaterialFile"
    | "coachChooseMaterialFile"
    | "bookOpen"
    | "bookInfo"
    | "bookRenderPage"
    | "bookRenderSharpPage"
    | "bookContents"
    | "bookSearch"
    | "bookRecognizeRegion";
type NativeReadFacade<T> = T extends (
    ...args: [...infer Args, string | null]
) => Promise<infer Result>
    ? (...args: [...Args, NativeReadOptions?]) => Promise<Result>
    : never;
type TauriCommands = Omit<
    GeneratedCommands,
    "startGame" | NativeReadCommandName | "getProgress" | "failedProgressSnapshot" | "clearProgress"
> & {
    getProgress: (id: string) => Promise<ProgressItem | null>;
    failedProgressSnapshot: () => Promise<ProgressItem[]>;
    clearProgress: (id: string) => Promise<bigint>;
    startGame: (
        gameId: string,
        config: GameConfigInput,
    ) => ReturnType<GeneratedCommands["startGame"]>;
} & {
    [Name in NativeReadCommandName]: NativeReadFacade<GeneratedCommands[Name]>;
} & {
    prepareAnalysis: (tab: string, options?: NativeReadOptions) => Promise<string>;
};

const NATIVE_READ_ARITY: Readonly<Record<NativeReadCommandName, number>> = {
    searchPosition: 3,
    searchPositionsStats: 5,
    searchPositionsCounts: 3,
    getPlayersGameInfo: 3,
    preloadReferenceDb: 1,
    getGames: 2,
    getDbGame: 3,
    getGamePosition: 3,
    getAdjacentGame: 2,
    getPlayers: 2,
    getTournaments: 2,
    getTournamentCrossTableGames: 2,
    getPlayerTournaments: 2,
    getPlayerEloGames: 4,
    listWorkspaceDatabases: 1,
    getPuzzle: 6,
    listPuzzleDatabases: 0,
    getPuzzleThemes: 1,
    getThemesForPuzzle: 2,
    countPgnGames: 1,
    fileRevision: 1,
    readGame: 2,
    readGames: 3,
    lexPgn: 1,
    lexPgnGames: 2,
    listFileWorkspace: 1,
    listWorkspaceTrash: 2,
    listLinkedCollections: 1,
    resolveLinkedGame: 3,
    collectionForDatabase: 1,
    scoresheetRead: 1,
    scoresheetReadPhotos: 1,
    coachReadPosition: 1,
    coachReadBookMoves: 1,
    coachPickDocument: 0,
    coachImportPart: 1,
    coachImportCompare: 1,
    coachReadGameNote: 1,
    coachReadTrackingSheetPart: 1,
    coachAttachMaterialFile: 1,
    coachChooseMaterialFile: 1,
    bookOpen: 0,
    bookInfo: 1,
    bookRenderPage: 2,
    bookRenderSharpPage: 2,
    bookContents: 1,
    bookSearch: 3,
    bookRecognizeRegion: 3,
};

const EXPECTED_SESSION_COMMANDS = new Set<PropertyKey>([
    "getGameState",
    "makeGameMove",
    "takeBackGameMove",
    "resignGame",
    "abortGame",
    "getGameEngineLogs",
]);
const GAME_STATE_COMMANDS = new Set<PropertyKey>([
    "startGame",
    "getGameState",
    "makeGameMove",
    "takeBackGameMove",
    "resignGame",
]);
const DATABASE_WRITE_ARGUMENTS: ReadonlyMap<PropertyKey, number> = new Map([
    ["mergePlayers", 0],
    ["deleteDuplicatedGames", 0],
    ["deleteEmptyGames", 0],
    ["deleteDbGame", 0],
    ["writeDbGame", 0],
    ["writeDbGameHeaders", 0],
    ["fillPlayerElos", 0],
    ["insertDbGame", 0],
    ["deleteDatabase", 0],
    ["editDbInfo", 0],
    ["convertPgn", 2],
    ["mergeDatabases", 1],
    ["restoreCollectionArchive", 1],
    ["migrateLinkedCollection", 2],
    ["restoreDatabaseVersion", 0],
    ["copyGamesToDatabase", 3],
    ["indexGamePatterns", 1],
    ["renumberGames", 0],
]);

function collectDatabaseWriteHandles(
    property: PropertyKey,
    args: unknown[],
    into: Array<DatabaseHandle | null | undefined>,
): void {
    const index = DATABASE_WRITE_ARGUMENTS.get(property);
    if (index !== undefined) into.push(args[index] as DatabaseHandle);
    if (property !== "importAccountGames") return;
    const request = args[0] as AccountImportRequest | undefined;
    if (request?.target?.kind === "unlinked") into.push(request.target.database);
}

function collectImportCommittedDatabase(
    property: PropertyKey,
    value: unknown,
    into: Array<DatabaseHandle | null | undefined>,
): void {
    if (property !== "importAccountGames" || value == null || typeof value !== "object") return;
    if (!("committedDatabase" in value)) return;
    into.push((value as AccountCompletion).committedDatabase);
}

type EventEnvelope<T> = { payload: T };
type EventAdapterError<T> = (error: unknown, event: EventEnvelope<T>) => void;

function eventSubscription<T, Wire = T>(
    subscribe: (callback: (event: EventEnvelope<Wire>) => void) => Promise<() => void>,
    normalize: (payload: Wire) => T,
) {
    return (callback: (event: EventEnvelope<T>) => void, onError?: EventAdapterError<T>) =>
        subscribe((event) => {
            try {
                callback({ ...event, payload: normalize(event.payload) });
            } catch (error) {
                onError?.(normalizeError(error), event as unknown as EventEnvelope<T>);
            }
        });
}

export class TauriCommandError extends Error {
    readonly details;

    constructor(error: unknown) {
        const details = normalizeError(error);
        super(details.message);
        this.name = "TauriCommandError";
        this.details = details;
    }
}

export function unwrapCommand<T>(result: CommandResult<T>): T {
    if (result.status === "ok") return result.data;
    throw new TauriCommandError(result.error);
}

function isCommandResult(value: unknown): value is CommandResult<unknown> {
    return (
        typeof value === "object" &&
        value !== null &&
        "status" in value &&
        ((value as { status?: unknown }).status === "ok" ||
            (value as { status?: unknown }).status === "error")
    );
}

export function cancellationError(): TauriCommandError {
    return new TauriCommandError({
        tag: "backend-error",
        category: "cancellation",
        message: "Cancellation",
    });
}

async function logCleanupFailure(command: PropertyKey, ticket: string, cause: unknown) {
    const message = `native ${String(command)} cleanup failed (${ticket}): ${normalizeError(cause).message}`;
    try {
        await logError(message);
    } catch (loggingError) {
        console.error(
            `Native ${String(command)} cleanup logging failed (${ticket})`,
            normalizeError(loggingError),
        );
    }
}

async function withPreparedTicket<T>({
    signal,
    operation,
    prepare,
    cancel,
    continuation,
}: {
    signal?: AbortSignal;
    operation: PropertyKey;
    prepare: () => Promise<CommandResult<string>>;
    cancel: (ticket: string) => Promise<CommandResult<unknown>>;
    continuation: (ticket: string) => Promise<T>;
}): Promise<T> {
    if (signal?.aborted) throw cancellationError();

    let ticket: string | undefined;
    let aborted = false;
    let cleanupPromise: Promise<void> | undefined;
    const cleanup = () => {
        const cleanupTicket = ticket;
        if (!cleanupTicket) return Promise.resolve();
        cleanupPromise ??= (async () => {
            try {
                unwrapCommand(await cancel(cleanupTicket));
            } catch (error) {
                await logCleanupFailure(operation, cleanupTicket, error);
            }
        })();
        return cleanupPromise;
    };
    const onAbort = () => {
        aborted = true;
        void cleanup();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
        ticket = unwrapCommand(await prepare());
        if (aborted || signal?.aborted) {
            await cleanup();
            throw cancellationError();
        }
        let result: T;
        try {
            result = await continuation(ticket);
        } catch (error) {
            await cleanup();
            throw error;
        }
        if (aborted || signal?.aborted) {
            await cleanup();
            throw cancellationError();
        }
        return result;
    } finally {
        signal?.removeEventListener("abort", onAbort);
    }
}

export function withDownloadTicket<T>(continuation: (ticket: string) => Promise<T>): Promise<T> {
    return withPreparedTicket({
        operation: "download",
        prepare: () => commands.prepareDownload(),
        cancel: (ticket) => commands.releaseDownload(ticket),
        continuation,
    });
}

/** The owner requests conversion cancellation separately. No abort signal may override settlement. */
export function withConversionTicket<T>(continuation: (ticket: string) => Promise<T>): Promise<T> {
    return withPreparedTicket({
        operation: "conversion",
        prepare: () => commands.prepareConversion(),
        cancel: (ticket) => commands.releaseConversion(ticket),
        continuation,
    });
}

function unwrapMaybeClosed(result: unknown, ClosedError?: new (cause: unknown) => Error): any {
    if (!isCommandResult(result)) return result;
    if (ClosedError) {
        if (result.status === "error") throw new ClosedError(result.error);
        return result.data;
    }
    return unwrapCommand(result);
}

async function invokeNativeRead(
    commandName: PropertyKey,
    command: (...args: unknown[]) => Promise<unknown>,
    args: unknown[],
    options: NativeReadOptions | undefined,
    ClosedError?: new (cause: unknown) => Error,
): Promise<unknown> {
    const signal = options?.signal;
    if (!signal) return command(...args, null);
    try {
        return await withPreparedTicket({
            signal,
            operation: commandName,
            prepare: () => commands.prepareNativeRead(),
            cancel: (ticket) => commands.cancelNativeRead(ticket),
            continuation: async (ticket) =>
                unwrapMaybeClosed(await command(...args, ticket), ClosedError),
        });
    } catch (error) {
        if (ClosedError) {
            if (
                signal.aborted ||
                (error instanceof TauriCommandError && error.details.category === "cancelled")
            ) {
                throw new ClosedError("cancelled");
            }
            throw error instanceof ClosedError ? error : new ClosedError(error);
        }
        throw error;
    }
}

async function prepareAnalysis(
    tab: string,
    options: NativeReadOptions | undefined,
): Promise<string> {
    return withPreparedTicket({
        signal: options?.signal,
        operation: "prepareAnalysis",
        prepare: () => commands.prepareAnalysis(tab),
        cancel: (ticket) => commands.cancelAnalysis(ticket),
        continuation: async (ticket) => ticket,
    });
}

/**
 * The only renderer boundary that imports generated Tauri commands and events.
 * Commands always either resolve with their successful payload or reject with a
 * normalized, redacted `TauriCommandError`.
 */
export const tauri: TauriCommands = new Proxy(commands, {
    get(target, property, receiver) {
        const command = Reflect.get(target, property, receiver);
        if (typeof command !== "function") return command;
        return async (...args: unknown[]) => {
            // WebKit seals `__TAURI_INTERNALS__.invoke` (non-writable, non-configurable;
            // measured 2026-09-25). verify:app times reads and lexing through optional hooks.
            const readStartedAt = property === "readGame" ? performance.now() : 0;
            const lexStartedAt = property === "lexPgn" ? performance.now() : 0;
            const readFileId =
                property === "readGame"
                    ? (args[0] as { id?: { id?: string } } | undefined)?.id?.id
                    : undefined;
            const recordedHandles: Array<DatabaseHandle | null | undefined> = [];
            collectDatabaseWriteHandles(property, args, recordedHandles);
            try {
                if (property === "prepareAnalysis") {
                    return await prepareAnalysis(
                        args[0] as string,
                        args[1] as NativeReadOptions | undefined,
                    );
                }
                if (property in NATIVE_READ_ARITY) {
                    const name = property as NativeReadCommandName;
                    const arity = NATIVE_READ_ARITY[name];
                    const options =
                        args.length > arity ? (args.pop() as NativeReadOptions) : undefined;
                    const ClosedError = CLOSED_ERROR_COMMANDS.get(property);
                    const result = await invokeNativeRead(
                        property,
                        command,
                        args,
                        options,
                        ClosedError,
                    );
                    return unwrapMaybeClosed(result, ClosedError);
                }
                if (EXPECTED_SESSION_COMMANDS.has(property)) {
                    args[1] = encodeCounter(args[1] as bigint, "expectedSession");
                }
                if (property === "importAccountGames") {
                    const request = args[0] as import("@/bindings").AccountImportRequest;
                    args[0] = {
                        ...request,
                        sinceMs:
                            request.sinceMs === null
                                ? null
                                : encodeCounter(request.sinceMs, "sinceMs"),
                    };
                }
                const result = await command(...args);
                const ClosedError = CLOSED_ERROR_COMMANDS.get(property);
                if (ClosedError) {
                    return unwrapMaybeClosed(result, ClosedError);
                }
                const value = unwrapMaybeClosed(result);
                collectImportCommittedDatabase(property, value, recordedHandles);
                if (property === "clearProgress") return decodeProgressGeneration(value);
                if (property === "getProgress") {
                    return value === null ? null : normalizeProgressGeneration(value);
                }
                if (property === "failedProgressSnapshot") {
                    return value.map(normalizeProgressGeneration);
                }
                return GAME_STATE_COMMANDS.has(property) ? normalizeGameState(value) : value;
            } catch (error) {
                const ClosedError = CLOSED_ERROR_COMMANDS.get(property);
                if (ClosedError) {
                    throw error instanceof ClosedError ? error : new ClosedError(error);
                }
                if (error instanceof TauriCommandError) throw error;
                throw new TauriCommandError(error);
            } finally {
                // Recording runs in finally on purpose: a rejected write may still have
                // applied, so failure also bumps the revision.
                try {
                    recordDatabaseWrite(recordedHandles);
                } catch (cause) {
                    try {
                        void logError(
                            `database write revision recording failed for ${String(property)} (${recordedHandles.flatMap((handle) => (handle == null ? [] : [capabilityKey(handle)])).join(", ")}): ${normalizeError(cause).message}`,
                        ).catch((loggingError) => {
                            console.error(
                                `database write revision recording logging failed for ${String(property)}`,
                                normalizeError(loggingError),
                            );
                        });
                    } catch (loggingError) {
                        console.error(
                            `database write revision recording logging failed for ${String(property)}`,
                            normalizeError(loggingError),
                        );
                    }
                }
                const mark = (
                    globalThis as {
                        __verifyAppRecordReadGame?: (durationMs: number, fileId?: string) => void;
                    }
                ).__verifyAppRecordReadGame;
                if (property === "readGame" && typeof mark === "function") {
                    mark(performance.now() - readStartedAt, readFileId);
                }
                const markLex = (
                    globalThis as {
                        __verifyAppRecordLexPgn?: (durationMs: number) => void;
                    }
                ).__verifyAppRecordLexPgn;
                if (property === "lexPgn" && typeof markLex === "function") {
                    markLex(performance.now() - lexStartedAt);
                }
            }
        };
    },
}) as unknown as TauriCommands;

/** Typed event subscriptions owned by the same generated-binding boundary. */
export const tauriSubscriptions = {
    nativeDatabaseSelected: (
        callback: Parameters<typeof events.nativeDatabaseSelected.listen>[0],
    ) => events.nativeDatabaseSelected.listen(callback),
    completionChanged: (callback: Parameters<typeof events.completionChanged.listen>[0]) =>
        events.completionChanged.listen(callback),
    windowFocus: (callback: () => void) => getCurrentWindow().listen("tauri://focus", callback),
    bestMoves: (callback: Parameters<typeof events.bestMovesPayload.listen>[0]) =>
        events.bestMovesPayload.listen(callback),
    clockUpdate: eventSubscription(
        (callback) => events.clockUpdateEvent.listen(callback),
        normalizeClockUpdateEvent,
    ),
    personalTurn: (callback: Parameters<typeof events.personalTurnEvent.listen>[0]) =>
        events.personalTurnEvent.listen(callback),
    personalToolRequest: (callback: Parameters<typeof events.personalToolRequest.listen>[0]) =>
        events.personalToolRequest.listen(callback),
    personalToolCancel: (callback: Parameters<typeof events.personalToolCancel.listen>[0]) =>
        events.personalToolCancel.listen(callback),
    scoresheetPhotosDropped: (
        callback: Parameters<typeof events.scoresheetPhotosDropped.listen>[0],
    ) => events.scoresheetPhotosDropped.listen(callback),
    pgnFileDrag: (callback: Parameters<typeof events.pgnFileDrag.listen>[0]) =>
        events.pgnFileDrag.listen(callback),
    convertProgress: (callback: Parameters<typeof events.convertProgress.listen>[0]) =>
        events.convertProgress.listen(callback),
    databaseContentFailure: (
        callback: Parameters<typeof events.databaseContentFailure.listen>[0],
    ) => events.databaseContentFailure.listen(callback),
    gameLinkPending: (callback: Parameters<typeof events.gameLinkPending.listen>[0]) =>
        events.gameLinkPending.listen(callback),
    secondWindowChanged: (callback: Parameters<typeof events.secondWindowChanged.listen>[0]) =>
        events.secondWindowChanged.listen(callback),
    librarySyncChanged: (callback: Parameters<typeof events.librarySyncChanged.listen>[0]) =>
        events.librarySyncChanged.listen(callback),
    coachJobChanged: (callback: Parameters<typeof events.coachJobChanged.listen>[0]) =>
        events.coachJobChanged.listen(callback),
    coachGameChanged: (callback: Parameters<typeof events.coachGameChanged.listen>[0]) =>
        events.coachGameChanged.listen(callback),
    coachFolderRenamed: (callback: Parameters<typeof events.coachFolderRenamed.listen>[0]) =>
        events.coachFolderRenamed.listen(callback),
    signInLink: (callback: Parameters<typeof events.signInLink.listen>[0]) =>
        events.signInLink.listen(callback),
    speechPlayback: (callback: Parameters<typeof events.speechPlayback.listen>[0]) =>
        events.speechPlayback.listen(callback),
    voiceInput: (callback: Parameters<typeof events.voiceInput.listen>[0]) =>
        events.voiceInput.listen(callback),
    gameMove: eventSubscription(
        (callback) => events.gameMoveEvent.listen(callback),
        normalizeGameMoveEvent,
    ),
    gameOver: eventSubscription(
        (callback) => events.gameOverEvent.listen(callback),
        normalizeGameOverEvent,
    ),
    progress: eventSubscription<ProgressEvent, WireProgressEvent>(
        (callback) => events.progressEvent.listen(callback),
        normalizeProgressGeneration,
    ),
};
