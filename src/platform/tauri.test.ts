import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    chessriddleAccount: vi.fn(),
    connectChessriddle: vi.fn(),
    waitingChessriddleSignIn: vi.fn(),
    disconnectChessriddle: vi.fn(),
    chessriddleTrainingAvailable: vi.fn(),
    chessriddleTrainingNext: vi.fn(),
    chessriddleMistakeCount: vi.fn(),
    chessriddleTrainingSubmit: vi.fn(),
    chessriddleTrainingHint: vi.fn(),
    chessriddleTrainingSolvingAid: vi.fn(),
    chessriddleCoordinatesSubmit: vi.fn(),
    chessriddleTrainingClassify: vi.fn(),
    chessriddleOpenPage: vi.fn(),
    chessriddleTrainingSettings: vi.fn(),
    chessriddleSaveTrainingSettings: vi.fn(),
    chessriddleTrainingMotifs: vi.fn(),
    chessriddleTrainingOpenings: vi.fn(),
    chessriddleActiveRun: vi.fn(),
    chessriddleTrainingPlans: vi.fn(),
    chessriddleStartRun: vi.fn(),
    chessriddleReadRun: vi.fn(),
    chessriddleSubmitRun: vi.fn(),
    chessriddleAbortRun: vi.fn(),
    chessriddleRunFeedback: vi.fn(),
    librarySyncSnapshot: vi.fn(),
    librarySyncTurnOn: vi.fn(),
    librarySyncTurnOff: vi.fn(),
    librarySyncSetFileSelected: vi.fn(),
    librarySyncNow: vi.fn(),
    librarySyncGetRemote: vi.fn(),
    librarySyncResolveConflict: vi.fn(),
    librarySyncAnswerDatabaseFolder: vi.fn(),
    coachAvailable: vi.fn(),
    coachConnectionHandles: vi.fn(),
    personalTurn: vi.fn(),
    personalToolAnswer: vi.fn(),
    coachConnections: vi.fn(),
    coachSaveApiConnection: vi.fn(),
    coachRemoveConnection: vi.fn(),
    coachModels: vi.fn(),
    coachSignInChatgpt: vi.fn(),
    coachBeginGrokSignIn: vi.fn(),
    coachFinishGrokSignIn: vi.fn(),
    coachOpenUsage: vi.fn(),
    scoresheetPickPhotos: vi.fn(),
    scoresheetPastePhoto: vi.fn(),
    scoresheetTakeDroppedPhotos: vi.fn(),
    scoresheetRead: vi.fn(),
    scoresheetStorePhotos: vi.fn(),
    scoresheetReadPhotos: vi.fn(),
    coachPastePicture: vi.fn(),
    coachChoosePicture: vi.fn(),
    coachReadPosition: vi.fn(),
    coachReadBookMoves: vi.fn(),
    bookOpen: vi.fn(),
    bookInfo: vi.fn(),
    bookRenderPage: vi.fn(),
    bookRenderSharpPage: vi.fn(),
    bookContents: vi.fn(),
    bookSearch: vi.fn(),
    bookRecognizeRegion: vi.fn(),
    coachPickDocument: vi.fn(),
    coachImportPart: vi.fn(),
    coachImportCompare: vi.fn(),
    coachReadGameNote: vi.fn(),
    coachReadTrackingSheetPart: vi.fn(),
    coachAttachMaterialFile: vi.fn(),
    coachChooseMaterialFile: vi.fn(),
    coachAttachChosenMaterialFile: vi.fn(),
    coachRemoveMaterialFile: vi.fn(),
    coachReadMaterialFile: vi.fn(),
    coachSaveMaterialText: vi.fn(),
    coachPracticeSessionAppend: vi.fn(),
    coachPracticeSessionEnd: vi.fn(),
    coachPracticeSessionRun: vi.fn(),
    coachPracticePuzzle: vi.fn(),
    coachPracticeAttemptNote: vi.fn(),
    coachPracticeAttemptNoteRead: vi.fn(),
    reviewCacheReconcileSource: vi.fn(),
    reviewCacheSettledGames: vi.fn(),
    reviewCachePruneSources: vi.fn(),
    reviewCacheGetAnalysis: vi.fn(),
    reviewCachePutAnalysis: vi.fn(),
    reviewCachePutGameSummary: vi.fn(),
    reviewCacheReportInvalid: vi.fn(),
    reviewCacheQueryReviewedWindow: vi.fn(),
    reviewCacheLookupByAnalysisKey: vi.fn(),
    coachConversationsList: vi.fn(),
    coachConversationRead: vi.fn(),
    coachConversationSave: vi.fn(),
    coachConversationRename: vi.fn(),
    coachConversationDelete: vi.fn(),
    notebookListEntries: vi.fn(),
    notebookCreateEntry: vi.fn(),
    notebookImportCheck: vi.fn(),
    notebookImportSave: vi.fn(),
    notebookGameNotesExist: vi.fn(),
    notebookSaveGameNotes: vi.fn(),
    notebookImportGameNotes: vi.fn(),
    notebookUpdateEntry: vi.fn(),
    notebookSetEntryArchived: vi.fn(),
    notebookSetPrincipleFocus: vi.fn(),
    notebookDeleteEntry: vi.fn(),
    notebookKeptRepertoireMoves: vi.fn(),
    notebookLessonTrainingItems: vi.fn(),
    notebookRecordLessonReview: vi.fn(),
    notebookExportMarkdown: vi.fn(),
    notebookDamagedStatus: vi.fn(),
    notebookRestoreBackup: vi.fn(),
    notebookStartEmpty: vi.fn(),
    notebookListMistakeCategories: vi.fn(),
    notebookCreateMistakeCategory: vi.fn(),
    notebookRenameMistakeCategory: vi.fn(),
    notebookReorderMistakeCategories: vi.fn(),
    notebookDeleteMistakeCategory: vi.fn(),
    notebookGetGameNote: vi.fn(),
    notebookSaveGameNote: vi.fn(),
    notebookDeleteGameNote: vi.fn(),
    notebookListGameNotes: vi.fn(),
    notebookMistakeTally: vi.fn(),
    notebookPrincipleCounts: vi.fn(),
    notebookGetTrainingPlan: vi.fn(),
    notebookDismissTrainingSetup: vi.fn(),
    notebookSaveTrainingPlan: vi.fn(),
    notebookListMaterials: vi.fn(),
    notebookCreateMaterial: vi.fn(),
    notebookUpdateMaterial: vi.fn(),
    notebookSetMaterialStatus: vi.fn(),
    notebookDeleteMaterial: vi.fn(),
    notebookListSessionNotes: vi.fn(),
    notebookCreateSessionNote: vi.fn(),
    notebookUpdateSessionNote: vi.fn(),
    notebookDeleteSessionNote: vi.fn(),
    notebookTrainingMinutesSummary: vi.fn(),
    notebookGetAutoLog: vi.fn(),
    notebookSetAutoLog: vi.fn(),
    notebookLogPendingSessions: vi.fn(),
    notebookLogAccountTraining: vi.fn(),
    notebookTrainingReviewOfferFacts: vi.fn(),
    notebookCreateTrainingReview: vi.fn(),
    notebookSkipTrainingReview: vi.fn(),
    notebookUpdateTrainingReview: vi.fn(),
    notebookFillTrainingReviewFacts: vi.fn(),
    notebookDeleteTrainingReview: vi.fn(),
    notebookListTrainingReviews: vi.fn(),
    notebookGetTrainingReview: vi.fn(),
    notebookEarlierMonthlyRatings: vi.fn(),
    notebookGameNoteFactsSummary: vi.fn(),
    notebookListCoachChanges: vi.fn(),
    notebookUndoCoachChange: vi.fn(),
    notebookUndoCoachTurn: vi.fn(),
    notebookGetPlayerProfile: vi.fn(),
    notebookSetPlayerProfileField: vi.fn(),
    notebookListCalendar: vi.fn(),
    notebookCreateTasks: vi.fn(),
    notebookUpdateTask: vi.fn(),
    notebookSetTaskDone: vi.fn(),
    notebookSetTaskComment: vi.fn(),
    notebookDeleteTask: vi.fn(),
    notebookCreateEvent: vi.fn(),
    notebookUpdateEvent: vi.fn(),
    notebookSkipEventDay: vi.fn(),
    notebookDeleteEvent: vi.fn(),
    notebookExportCalendar: vi.fn(),
    notebookAddProposedTasks: vi.fn(),
    closeSplashscreen: vi.fn(),
    releasePreviousDocumentOperations: vi.fn(),
    startGame: vi.fn(),
    getGameState: vi.fn(),
    makeGameMove: vi.fn(),
    takeBackGameMove: vi.fn(),
    resignGame: vi.fn(),
    abortGame: vi.fn(),
    getGameEngineLogs: vi.fn(),
    getProgress: vi.fn(),
    clearProgress: vi.fn(),
    cancelDownload: vi.fn(),
    cancelDownloadForProgress: vi.fn(),
    importAccountGames: vi.fn(),
    prepareNativeRead: vi.fn(),
    cancelNativeRead: vi.fn(),
    prepareDownload: vi.fn(),
    prepareConversion: vi.fn(),
    releaseConversion: vi.fn(),
    cancelConversion: vi.fn(),
    convertPgn: vi.fn(),
    mergeDatabases: vi.fn(),
    mergePlayers: vi.fn(),
    deleteDuplicatedGames: vi.fn(),
    deleteEmptyGames: vi.fn(),
    deleteDbGame: vi.fn(),
    writeDbGame: vi.fn(),
    writeDbGameHeaders: vi.fn(),
    fillPlayerElos: vi.fn(),
    getPlayerEloGames: vi.fn(),
    insertDbGame: vi.fn(),
    deleteDatabase: vi.fn(),
    editDbInfo: vi.fn(),
    restoreCollectionArchive: vi.fn(),
    migrateLinkedCollection: vi.fn(),
    restoreDatabaseVersion: vi.fn(),
    releaseDownload: vi.fn(),
    prepareAnalysis: vi.fn(),
    cancelAnalysis: vi.fn(),
    getGames: vi.fn(),
    getGamePosition: vi.fn(),
    searchPositionsStats: vi.fn(),
    searchPositionsCounts: vi.fn(),
    getDbGame: vi.fn(),
    inferGameOrientation: vi.fn(),
    countPgnGames: vi.fn(),
    fileRevision: vi.fn(),
    readGame: vi.fn(),
    readGames: vi.fn(),
    deleteGame: vi.fn(),
    lexPgn: vi.fn(),
    lexPgnGames: vi.fn(),
    listFileWorkspace: vi.fn(),
    logError: vi.fn(),
    getCurrentWindow: vi.fn(),
    windowListen: vi.fn(),
    listeners: new Map<string, (event: any) => void>(),
    unlisteners: new Map<string, () => void>(),
}));

test.each([
    "chessriddleAccount",
    "connectChessriddle",
    "waitingChessriddleSignIn",
    "disconnectChessriddle",
] as const)("%s unwraps native replies and keeps account errors closed", async (command) => {
    const { tauri } = await import("./tauri");
    const { ChessRiddleCommandError } = await import("./chessriddle");
    // Connect names its sign-in attempt; the others take nothing.
    const call = () =>
        command === "connectChessriddle" ? tauri.connectChessriddle("attempt-1") : tauri[command]();
    const data =
        command === "disconnectChessriddle" ? { status: "notFound" } : { status: "disconnected" };
    mocks[command].mockResolvedValue({ status: "ok", data });
    await expect(call()).resolves.toEqual(data);
    expect(mocks[command].mock.lastCall).toEqual(
        command === "connectChessriddle" ? ["attempt-1"] : [],
    );
    for (const code of [
        "unavailable",
        "busy",
        "storage",
        "network",
        "rateLimited",
        "server",
        "invalidGrant",
        "authentication",
        "invalidLink",
        "browser",
        "alreadyConnected",
        "cancelled",
        "notConnected",
        "noMatch",
        "dailyLimit",
        "updateRequired",
        "invalidRequest",
        "submissionInProgress",
        "engineTimeout",
        "evaluationPending",
        "evaluationUnverifiable",
        "engineBusy",
        "engineUnavailable",
    ]) {
        mocks[command].mockResolvedValue({ status: "error", error: code });
        await expect(call()).rejects.toMatchObject({
            name: "ChessRiddleCommandError",
            code,
        });
    }
    mocks[command].mockRejectedValue("network");
    await expect(call()).rejects.toMatchObject({ code: "network" });
    mocks[command].mockRejectedValue(new Error("private server diagnostic"));
    await expect(call()).rejects.toEqual(new ChessRiddleCommandError("server"));
});

test.each([
    "chessriddleTrainingAvailable",
    "chessriddleTrainingNext",
    "chessriddleMistakeCount",
    "chessriddleTrainingSubmit",
    "chessriddleTrainingHint",
    "chessriddleTrainingSolvingAid",
    "chessriddleCoordinatesSubmit",
    "chessriddleTrainingClassify",
    "chessriddleOpenPage",
    "chessriddleTrainingSettings",
    "chessriddleSaveTrainingSettings",
    "chessriddleTrainingMotifs",
    "chessriddleTrainingOpenings",
    "chessriddleActiveRun",
    "chessriddleTrainingPlans",
    "chessriddleStartRun",
    "chessriddleReadRun",
    "chessriddleSubmitRun",
    "chessriddleAbortRun",
    "chessriddleRunFeedback",
] as const)("%s uses the closed ChessRiddle boundary", async (command) => {
    const { tauri } = await import("./tauri");
    // Each command has its own public arity. The native mock tests the common adapter.
    const invoke = async () => {
        switch (command) {
            case "chessriddleTrainingAvailable":
                return tauri.chessriddleTrainingAvailable();
            case "chessriddleTrainingNext":
                return tauri.chessriddleTrainingNext({
                    source: "tactics",
                    mode: "tactic",
                    excludeIds: [],
                    difficulty: 0,
                    motif: null,
                    positionalPercentage: null,
                    pieces: null,
                    openingMoves: null,
                    opening: null,
                    maxSolution: null,
                });
            case "chessriddleMistakeCount":
                return tauri.chessriddleMistakeCount();
            case "chessriddleTrainingSubmit":
                return tauri.chessriddleTrainingSubmit({
                    puzzleId: 1,
                    source: "tactics",
                    decisionFen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
                    tree: { move: "", children: [] },
                    elapsedMs: 0,
                    solutionShown: true,
                    rated: false,
                    idempotencyKey: "00000000-0000-4000-8000-000000000001",
                    motif: null,
                    kind: "tactic",
                    classifiedAs: null,
                    opening: null,
                    evaluationGuess: null,
                    language: "en-US",
                });
            case "chessriddleCoordinatesSubmit":
                return tauri.chessriddleCoordinatesSubmit({
                    mode: "findSquare",
                    score: 1,
                    attemptId: "00000000-0000-4000-8000-000000000001",
                    finishedAt: 0,
                });
            case "chessriddleTrainingHint":
                return tauri.chessriddleTrainingHint({
                    puzzleId: 1,
                    decisionFen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
                    moves: [],
                });
            case "chessriddleTrainingSolvingAid":
                return tauri.chessriddleTrainingSolvingAid(1);
            case "chessriddleTrainingClassify":
                return tauri.chessriddleTrainingClassify({
                    puzzleId: 1,
                    decisionFen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
                    guess: "positional",
                });
            case "chessriddleOpenPage":
                return tauri.chessriddleOpenPage({ page: "upgrade" });
            case "chessriddleTrainingSettings":
                return tauri.chessriddleTrainingSettings();
            case "chessriddleSaveTrainingSettings":
                return tauri.chessriddleSaveTrainingSettings({
                    settings: {
                        difficulty: 0,
                        motif: null,
                        showTimer: false,
                        showMoveCounter: false,
                        timerMode: "up",
                        timerDuration: 300,
                        ratedDefault: true,
                        showMoves: false,
                        showEntranceMove: true,
                        positionalPercentage: 50,
                        preMoves: 3,
                        pieces: 6,
                        openingMoves: 8,
                        showOpeningMoves: false,
                        voiceOutput: false,
                        voiceSpeed: 100,
                    },
                    fields: ["showMoves"],
                });
            case "chessriddleTrainingMotifs":
                return tauri.chessriddleTrainingMotifs();
            case "chessriddleTrainingOpenings":
                return tauri.chessriddleTrainingOpenings();
            case "chessriddleActiveRun":
                return tauri.chessriddleActiveRun();
            case "chessriddleTrainingPlans":
                return tauri.chessriddleTrainingPlans();
            case "chessriddleStartRun":
                return tauri.chessriddleStartRun(
                    { kind: "plan", planId: "00000000-0000-4000-8000-000000000001", minutes: 30 },
                    "00000000-0000-4000-8000-000000000002",
                );
            case "chessriddleReadRun":
                return tauri.chessriddleReadRun(1);
            case "chessriddleSubmitRun":
                return tauri.chessriddleSubmitRun({
                    runId: 1,
                    sectionIndex: 0,
                    exerciseIndex: 0,
                    expectedResults: 0,
                    item: { kind: "coordinates", score: 1 },
                    seconds: 30,
                    sectionComplete: false,
                    jump: null,
                    idempotencyKey: "00000000-0000-4000-8000-000000000001",
                });
            case "chessriddleAbortRun":
                return tauri.chessriddleAbortRun(1);
            case "chessriddleRunFeedback":
                return tauri.chessriddleRunFeedback(1, {
                    difficulty: "right",
                    variety: "right",
                    warmupLength: "right",
                    mainLength: "right",
                    cooldownLength: "right",
                    comment: "",
                });
        }
    };
    mocks[command].mockResolvedValue({ status: "ok", data: null });
    await expect(invoke()).resolves.toBeNull();
    for (const code of [
        "notConnected",
        "dailyLimit",
        "updateRequired",
        "invalidRequest",
        "submissionInProgress",
        "engineTimeout",
        "evaluationPending",
        "evaluationUnverifiable",
        "engineBusy",
        "engineUnavailable",
        "goldRequired",
        "notFound",
    ]) {
        mocks[command].mockResolvedValue({ status: "error", error: code });
        await expect(invoke()).rejects.toMatchObject({ name: "ChessRiddleCommandError", code });
    }
    mocks[command].mockRejectedValue(new Error("private diagnostic"));
    await expect(invoke()).rejects.toMatchObject({ code: "server", message: "server" });
});

test.each([
    "coachAvailable",
    "coachConnectionHandles",
    "coachConnections",
    "coachSaveApiConnection",
    "coachRemoveConnection",
    "coachModels",
    "personalTurn",
    "personalToolAnswer",
    "coachSignInChatgpt",
    "coachBeginGrokSignIn",
    "coachFinishGrokSignIn",
    "coachOpenUsage",
    "scoresheetPickPhotos",
    "scoresheetPastePhoto",
    "scoresheetTakeDroppedPhotos",
    "scoresheetRead",
    "scoresheetStorePhotos",
    "scoresheetReadPhotos",
    "coachPastePicture",
    "coachChoosePicture",
    "coachReadPosition",
    "coachReadBookMoves",
    "coachPickDocument",
    "coachImportPart",
    "coachImportCompare",
    "coachReadGameNote",
    "coachReadTrackingSheetPart",
    "coachAttachMaterialFile",
    "coachChooseMaterialFile",
    "coachAttachChosenMaterialFile",
    "coachRemoveMaterialFile",
    "coachReadMaterialFile",
    "coachSaveMaterialText",
    "coachPracticeSessionAppend",
    "coachPracticeSessionEnd",
    "coachPracticeSessionRun",
    "coachPracticePuzzle",
] as const)("%s uses the closed Coach boundary", async (command) => {
    const { tauri } = await import("./tauri");
    const invoke = async () => {
        switch (command) {
            case "coachAvailable":
                return tauri.coachAvailable();
            case "coachConnectionHandles":
                return tauri.coachConnectionHandles();
            case "coachConnections":
                return tauri.coachConnections();
            case "coachSaveApiConnection":
                return tauri.coachSaveApiConnection({
                    label: "Local",
                    address: "http://localhost:1/v1",
                });
            case "coachRemoveConnection":
                return tauri.coachRemoveConnection("handle");
            case "coachModels":
                return tauri.coachModels("handle");
            case "personalTurn":
                return tauri.personalTurn("turn-id", "ticket", {} as never);
            case "personalToolAnswer":
                return tauri.personalToolAnswer("turn-id", "c1", { kind: "ok", text: "" });
            case "coachSignInChatgpt":
                return tauri.coachSignInChatgpt("attempt");
            case "coachBeginGrokSignIn":
                return tauri.coachBeginGrokSignIn("attempt");
            case "coachFinishGrokSignIn":
                return tauri.coachFinishGrokSignIn("attempt");
            case "coachOpenUsage":
                return tauri.coachOpenUsage();
            case "scoresheetPickPhotos":
                return tauri.scoresheetPickPhotos("Images and PDF");
            case "scoresheetPastePhoto":
                return tauri.scoresheetPastePhoto();
            case "scoresheetTakeDroppedPhotos":
                return tauri.scoresheetTakeDroppedPhotos("drop-id");
            case "scoresheetRead":
                return tauri.scoresheetRead({} as never);
            case "scoresheetStorePhotos":
                return tauri.scoresheetStorePhotos(["data:image/jpeg;base64,AAAA"]);
            case "scoresheetReadPhotos":
                return tauri.scoresheetReadPhotos(["a".repeat(64)]);
            case "coachPastePicture":
                return tauri.coachPastePicture();
            case "coachChoosePicture":
                return tauri.coachChoosePicture("Images");
            case "coachReadPosition":
                return tauri.coachReadPosition({} as never);
            case "coachReadBookMoves":
                return tauri.coachReadBookMoves({} as never);
            case "coachPickDocument":
                return tauri.coachPickDocument("Documents");
            case "coachImportPart":
                return tauri.coachImportPart({} as never);
            case "coachImportCompare":
                return tauri.coachImportCompare({} as never);
            case "coachReadGameNote":
                return tauri.coachReadGameNote({} as never);
            case "coachReadTrackingSheetPart":
                return tauri.coachReadTrackingSheetPart({} as never);
            case "coachAttachMaterialFile":
                return tauri.coachAttachMaterialFile("material-1", "Documents");
            case "coachChooseMaterialFile":
                return tauri.coachChooseMaterialFile("choice-1", "Documents");
            case "coachAttachChosenMaterialFile":
                return tauri.coachAttachChosenMaterialFile("material-1", "token");
            case "coachRemoveMaterialFile":
                return tauri.coachRemoveMaterialFile("material-1");
            case "coachReadMaterialFile":
                return tauri.coachReadMaterialFile("material-1", 1);
            case "coachSaveMaterialText":
                return tauri.coachSaveMaterialText("material-1", "body", { kind: "replace" });
            case "coachPracticeSessionAppend":
                return tauri.coachPracticeSessionAppend(
                    { id: "s1", surface: "practice", subject: "Practice" },
                    [],
                );
            case "coachPracticeSessionEnd":
                return tauri.coachPracticeSessionEnd("s1");
            case "coachPracticeSessionRun":
                return tauri.coachPracticeSessionRun("run-1", {
                    completed: true,
                    plannedMinutes: 30,
                    seconds: 60,
                    sections: [],
                    tallies: [],
                    ratingsBefore: null,
                    ratingsAfter: null,
                });
            case "coachPracticePuzzle":
                return tauri.coachPracticePuzzle("s1", 1);
        }
    };
    mocks[command].mockResolvedValue({ status: "ok", data: "reply" });
    await expect(invoke()).resolves.toBe("reply");
    for (const code of [
        "unavailable",
        "keyRejected",
        "invalidAddressScheme",
        "storage",
        "signInAgain",
        "signInFailed",
        "subscriptionNotEligible",
        "chatGptSignInRefused",
        "providerOverloaded",
        "requestTooLong",
        "usageLimitReached",
        "creditsExhausted",
        "photoUnreadable",
        "clipboardEmpty",
        "imagesUnsupported",
        "scoresheetUnreadable",
        "positionUnreadable",
        "documentUnsupported",
        "documentTooLarge",
        "documentUnreadable",
        "proposalsUnreadable",
        "materialEmpty",
        "materialNoText",
        "materialStoreFull",
        "conflict",
        "practiceSessionUnreadable",
        "cancelled",
        "notFound",
    ]) {
        mocks[command].mockResolvedValue({ status: "error", error: code });
        await expect(invoke()).rejects.toMatchObject({ name: "CoachCommandError", code });
    }
    // Anything outside the vocabulary, including a ChessRiddle code, collapses to one code.
    mocks[command].mockResolvedValue({ status: "error", error: "invalidGrant" });
    await expect(invoke()).rejects.toMatchObject({ code: "providerFailure" });
    mocks[command].mockRejectedValue(new Error("sk-private-diagnostic"));
    await expect(invoke()).rejects.toMatchObject({
        name: "CoachCommandError",
        code: "providerFailure",
        message: "providerFailure",
    });
});

test.each([
    "reviewCacheReconcileSource",
    "reviewCacheSettledGames",
    "reviewCachePruneSources",
    "reviewCacheGetAnalysis",
    "reviewCachePutAnalysis",
    "reviewCachePutGameSummary",
    "reviewCacheReportInvalid",
    "reviewCacheQueryReviewedWindow",
    "reviewCacheLookupByAnalysisKey",
] as const)("%s surfaces only the review cache's closed error vocabulary", async (command) => {
    const key = "a".repeat(64);
    const invoke = () => {
        switch (command) {
            case "reviewCacheReconcileSource":
                return tauri.reviewCacheReconcileSource("database:mine.db3", 1, 1, null, [], {
                    kind: "full",
                });
            case "reviewCacheSettledGames":
                return tauri.reviewCacheSettledGames("database:mine.db3", 1, [key]);
            case "reviewCachePruneSources":
                return tauri.reviewCachePruneSources([], [], 1);
            case "reviewCacheGetAnalysis":
                return tauri.reviewCacheGetAnalysis(key, 1);
            case "reviewCachePutAnalysis":
                return tauri.reviewCachePutAnalysis(key, 1, "{}", null);
            case "reviewCachePutGameSummary":
                return tauri.reviewCachePutGameSummary({
                    sourceId: "database:mine.db3",
                    contentId: key,
                    state: "skipped",
                    rulesVersion: 1,
                    dateKey: null,
                    gameTime: null,
                    timeClass: null,
                    userSide: "white",
                    rowNumberHint: 1,
                    failedAttempts: 0,
                    document: "{}",
                    userRating: null,
                    opponentRating: null,
                    platform: "other",
                    repertoireKey: null,
                });
            case "reviewCacheReportInvalid":
                return tauri.reviewCacheReportInvalid("analysis", key, null);
            case "reviewCacheQueryReviewedWindow":
                return tauri.reviewCacheQueryReviewedWindow({
                    rulesVersion: 1,
                    mode: { kind: "count", count: 30 },
                    timeClasses: [],
                    userSide: null,
                });
            case "reviewCacheLookupByAnalysisKey":
                return tauri.reviewCacheLookupByAnalysisKey(key, 1);
        }
    };
    mocks[command].mockResolvedValue({ status: "ok", data: "reply" });
    await expect(invoke()).resolves.toBe("reply");
    for (const code of ["unavailable", "invalidInput", "tooLarge", "storage", "cancelled"]) {
        mocks[command].mockResolvedValue({ status: "error", error: code });
        await expect(invoke()).rejects.toMatchObject({ name: "ReviewCacheCommandError", code });
    }
    mocks[command].mockResolvedValue({
        status: "error",
        error: "SQLITE_IOERR: /tmp/coach/reviews.db3",
    });
    await expect(invoke()).rejects.toMatchObject({
        name: "ReviewCacheCommandError",
        code: "storage",
        message: "storage",
    });
    mocks[command].mockRejectedValue(new Error("raw sqlite failure"));
    await expect(invoke()).rejects.toMatchObject({
        name: "ReviewCacheCommandError",
        code: "storage",
        message: "storage",
    });
});

test.each([
    "coachConversationsList",
    "coachConversationRead",
    "coachConversationSave",
    "coachConversationRename",
    "coachConversationDelete",
] as const)(
    "%s surfaces only the saved conversations' closed error vocabulary",
    async (command) => {
        const id = "0b7c2f8e-4a1d-4c3e-9f00-1a2b3c4d5e6f";
        const invoke = () => {
            switch (command) {
                case "coachConversationsList":
                    return tauri.coachConversationsList();
                case "coachConversationRead":
                    return tauri.coachConversationRead(id);
                case "coachConversationSave":
                    return tauri.coachConversationSave(
                        { id, title: "Q", createdAt: 1, updatedAt: 1, messages: 2 },
                        "{}",
                    );
                case "coachConversationRename":
                    return tauri.coachConversationRename(id, "Name");
                case "coachConversationDelete":
                    return tauri.coachConversationDelete(id);
            }
        };
        mocks[command].mockResolvedValue({ status: "ok", data: "reply" });
        await expect(invoke()).resolves.toBe("reply");
        for (const code of [
            "unavailable",
            "invalidInput",
            "tooLarge",
            "notFound",
            "storage",
            "cancelled",
        ]) {
            mocks[command].mockResolvedValue({ status: "error", error: code });
            await expect(invoke()).rejects.toMatchObject({
                name: "SavedConversationCommandError",
                code,
            });
        }
        mocks[command].mockRejectedValue(
            new Error("raw sqlite failure /tmp/coach/conversations.db3"),
        );
        await expect(invoke()).rejects.toMatchObject({
            name: "SavedConversationCommandError",
            code: "storage",
            message: "storage",
        });
    },
);

test.each([
    "coachPracticeAttemptNote",
    "coachPracticeAttemptNoteRead",
    "notebookListEntries",
    "notebookCreateEntry",
    "notebookImportCheck",
    "notebookImportSave",
    "notebookUpdateEntry",
    "notebookSetEntryArchived",
    "notebookSetPrincipleFocus",
    "notebookDeleteEntry",
    "notebookKeptRepertoireMoves",
    "notebookLessonTrainingItems",
    "notebookRecordLessonReview",
    "notebookExportMarkdown",
    "notebookDamagedStatus",
    "notebookRestoreBackup",
    "notebookStartEmpty",
    "notebookListMistakeCategories",
    "notebookCreateMistakeCategory",
    "notebookRenameMistakeCategory",
    "notebookReorderMistakeCategories",
    "notebookDeleteMistakeCategory",
    "notebookGameNotesExist",
    "notebookGetGameNote",
    "notebookSaveGameNote",
    "notebookSaveGameNotes",
    "notebookImportGameNotes",
    "notebookDeleteGameNote",
    "notebookListGameNotes",
    "notebookMistakeTally",
    "notebookPrincipleCounts",
    "notebookGetTrainingPlan",
    "notebookDismissTrainingSetup",
    "notebookSaveTrainingPlan",
    "notebookListMaterials",
    "notebookCreateMaterial",
    "notebookUpdateMaterial",
    "notebookSetMaterialStatus",
    "notebookDeleteMaterial",
    "notebookListSessionNotes",
    "notebookCreateSessionNote",
    "notebookUpdateSessionNote",
    "notebookDeleteSessionNote",
    "notebookTrainingMinutesSummary",
    "notebookGetAutoLog",
    "notebookSetAutoLog",
    "notebookLogPendingSessions",
    "notebookLogAccountTraining",
    "notebookTrainingReviewOfferFacts",
    "notebookCreateTrainingReview",
    "notebookSkipTrainingReview",
    "notebookUpdateTrainingReview",
    "notebookFillTrainingReviewFacts",
    "notebookDeleteTrainingReview",
    "notebookListTrainingReviews",
    "notebookGetTrainingReview",
    "notebookEarlierMonthlyRatings",
    "notebookGameNoteFactsSummary",
    "notebookListCoachChanges",
    "notebookUndoCoachChange",
    "notebookUndoCoachTurn",
    "notebookGetPlayerProfile",
    "notebookSetPlayerProfileField",
    "notebookListCalendar",
    "notebookCreateTasks",
    "notebookUpdateTask",
    "notebookSetTaskDone",
    "notebookSetTaskComment",
    "notebookDeleteTask",
    "notebookCreateEvent",
    "notebookUpdateEvent",
    "notebookSkipEventDay",
    "notebookDeleteEvent",
    "notebookExportCalendar",
    "notebookAddProposedTasks",
] as const)("%s surfaces only the notebook's closed error vocabulary", async (command) => {
    const key = "a".repeat(64);
    const invoke = () => {
        switch (command) {
            case "notebookListEntries":
                return tauri.notebookListEntries({
                    kind: "principle",
                    includeArchived: false,
                    search: null,
                    limit: 200,
                    offset: 0,
                });
            case "notebookCreateEntry":
                return tauri.notebookCreateEntry({
                    kind: "principle",
                    title: "Develop pieces",
                    body: "",
                    group: null,
                    source: null,
                    inFocus: false,
                    positionFen: null,
                    orientation: null,
                    lineSan: [],
                    pictureId: null,
                    whenToUse: null,
                    sourceId: null,
                    contentId: null,
                    rowNumberHint: null,
                    originLabel: null,
                    originWhite: null,
                });
            case "notebookImportCheck":
                return tauri.notebookImportCheck([{ title: "Develop", body: "" }]);
            case "notebookImportSave":
                return tauri.notebookImportSave(
                    [{ kind: "note", title: "Develop", body: "", group: null }],
                    "Import, pasted text, 2026-11-30",
                );
            case "notebookUpdateEntry":
                return tauri.notebookUpdateEntry(
                    {
                        id: "entry-1",
                        title: "Develop pieces",
                        body: "",
                        group: null,
                        source: null,
                        inFocus: false,
                        positionFen: null,
                        orientation: null,
                        lineSan: [],
                        pictureId: null,
                        whenToUse: null,
                        sourceId: null,
                        contentId: null,
                        rowNumberHint: null,
                        originLabel: null,
                        originWhite: null,
                    },
                    { kind: "replace" },
                );
            case "coachPracticeAttemptNote":
                return tauri.coachPracticeAttemptNote("s1", 1, null, { kind: "nothing" });
            case "coachPracticeAttemptNoteRead":
                return tauri.coachPracticeAttemptNoteRead("s1", 1);
            case "notebookSetEntryArchived":
                return tauri.notebookSetEntryArchived("entry-1", true);
            case "notebookSetPrincipleFocus":
                return tauri.notebookSetPrincipleFocus("entry-1", true);
            case "notebookDeleteEntry":
                return tauri.notebookDeleteEntry("entry-1");
            case "notebookKeptRepertoireMoves":
                return tauri.notebookKeptRepertoireMoves();
            case "notebookLessonTrainingItems":
                return tauri.notebookLessonTrainingItems();
            case "notebookRecordLessonReview":
                return tauri.notebookRecordLessonReview(
                    {
                        entryId: "entry-1",
                        due: 1_700_086_400_000,
                        stability: 3.2,
                        difficulty: 5.1,
                        elapsedDays: 0,
                        scheduledDays: 1,
                        reps: 1,
                        lapses: 0,
                        state: "review",
                        lastReview: 1_700_000_000_000,
                    },
                    { kind: "nothing" },
                );
            case "notebookExportMarkdown":
                return tauri.notebookExportMarkdown();
            case "notebookDamagedStatus":
                return tauri.notebookDamagedStatus();
            case "notebookRestoreBackup":
                return tauri.notebookRestoreBackup();
            case "notebookStartEmpty":
                return tauri.notebookStartEmpty();
            case "notebookListMistakeCategories":
                return tauri.notebookListMistakeCategories([
                    "Own candidate move missed",
                    "Opponent's candidate move missed",
                    "Calculation error",
                    "Evaluation error",
                ]);
            case "notebookCreateMistakeCategory":
                return tauri.notebookCreateMistakeCategory("Tactics");
            case "notebookRenameMistakeCategory":
                return tauri.notebookRenameMistakeCategory("cat-1", "Tactics");
            case "notebookReorderMistakeCategories":
                return tauri.notebookReorderMistakeCategories(["cat-1"]);
            case "notebookDeleteMistakeCategory":
                return tauri.notebookDeleteMistakeCategory("cat-1");
            case "notebookGameNotesExist":
                return tauri.notebookGameNotesExist([key]);
            case "notebookSaveGameNotes":
                return tauri.notebookSaveGameNotes([]);
            case "notebookImportGameNotes":
                return tauri.notebookImportGameNotes([]);
            case "notebookGetGameNote":
                return tauri.notebookGetGameNote(key);
            case "notebookSaveGameNote":
                return tauri.notebookSaveGameNote(
                    {
                        analysisKey: key,
                        white: "White",
                        black: "Black",
                        date: "2026.11.28",
                        dateKey: "20261128",
                        result: "1-0",
                        event: "Match",
                        mainlinePlies: 1,
                        startFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
                        orientation: "white",
                        mainlineSan: ["e4"],
                        conclusion: "Good game",
                        principleMarks: [],
                        takeaways: [],
                    },
                    { kind: "replace" },
                );
            case "notebookDeleteGameNote":
                return tauri.notebookDeleteGameNote(key, { kind: "replace" });
            case "notebookListGameNotes":
                return tauri.notebookListGameNotes({
                    includeArchived: false,
                    search: null,
                    limit: 50,
                    offset: 0,
                });
            case "notebookMistakeTally":
                return tauri.notebookMistakeTally("last10", []);
            case "notebookPrincipleCounts":
                return tauri.notebookPrincipleCounts(["p-1"], []);
            case "notebookGetTrainingPlan":
                return tauri.notebookGetTrainingPlan();
            case "notebookDismissTrainingSetup":
                return tauri.notebookDismissTrainingSetup();
            case "notebookSaveTrainingPlan":
                return tauri.notebookSaveTrainingPlan(
                    {
                        goal: "",
                        note: "",
                        firstWeekday: 1,
                        areas: [],
                        weeklyQuestions: [],
                        monthlyQuestions: [],
                    },
                    { kind: "replace" },
                );
            case "notebookListMaterials":
                return tauri.notebookListMaterials({
                    includeCompleted: false,
                    limit: 100,
                    offset: 0,
                });
            case "notebookCreateMaterial":
                return tauri.notebookCreateMaterial({
                    title: "Woodpecker",
                    kind: null,
                    areaId: null,
                    location: null,
                    note: "",
                    source: null,
                    series: null,
                    status: null,
                });
            case "notebookUpdateMaterial":
                return tauri.notebookUpdateMaterial(
                    {
                        id: "mat-1",
                        title: "Woodpecker",
                        kind: null,
                        areaId: null,
                        location: null,
                        note: "",
                        source: null,
                        series: null,
                        status: null,
                    },
                    { kind: "replace" },
                );
            case "notebookSetMaterialStatus":
                return tauri.notebookSetMaterialStatus("mat-1", "completed");
            case "notebookDeleteMaterial":
                return tauri.notebookDeleteMaterial("mat-1");
            case "notebookListSessionNotes":
                return tauri.notebookListSessionNotes({
                    startDate: "2026-11-23",
                    endDate: "2026-11-29",
                    limit: 100,
                    offset: 0,
                });
            case "notebookCreateSessionNote":
                return tauri.notebookCreateSessionNote({
                    date: "2026-11-28",
                    minutes: 45,
                    areaId: null,
                    materialId: null,
                    text: "Tactics",
                });
            case "notebookUpdateSessionNote":
                return tauri.notebookUpdateSessionNote(
                    {
                        id: "sn-1",
                        date: "2026-11-28",
                        minutes: 60,
                        areaId: null,
                        materialId: null,
                        taskId: null,
                        text: "Updated",
                    },
                    { kind: "replace" },
                );
            case "notebookDeleteSessionNote":
                return tauri.notebookDeleteSessionNote("sn-1");
            case "notebookTrainingMinutesSummary":
                return tauri.notebookTrainingMinutesSummary({
                    startDate: "2026-11-23",
                    endDate: "2026-11-29",
                });
            case "notebookGetAutoLog":
                return tauri.notebookGetAutoLog();
            case "notebookSetAutoLog":
                return tauri.notebookSetAutoLog({ on: false, fastGames: false });
            case "notebookLogPendingSessions":
                return tauri.notebookLogPendingSessions();
            case "notebookLogAccountTraining":
                return tauri.notebookLogAccountTraining();
            case "notebookTrainingReviewOfferFacts":
                return tauri.notebookTrainingReviewOfferFacts({
                    weekStartDate: "2026-11-16",
                    weekEndDate: "2026-11-22",
                    monthStartDate: "2026-10-01",
                    monthEndDate: "2026-10-31",
                });
            case "notebookCreateTrainingReview":
                return tauri.notebookCreateTrainingReview(
                    {
                        periodKind: "week",
                        startDate: "2026-11-16",
                        endDate: "2026-11-22",
                        answers: [],
                        ratings: [],
                        factsJson: null,
                    },
                    { kind: "nothing" },
                );
            case "notebookSkipTrainingReview":
                return tauri.notebookSkipTrainingReview({
                    periodKind: "week",
                    startDate: "2026-11-16",
                    endDate: "2026-11-22",
                });
            case "notebookUpdateTrainingReview":
                return tauri.notebookUpdateTrainingReview(
                    {
                        id: "rev-1",
                        answers: [],
                        ratings: [],
                    },
                    { kind: "replace" },
                );
            case "notebookFillTrainingReviewFacts":
                return tauri.notebookFillTrainingReviewFacts("rev-1", "{}");
            case "notebookDeleteTrainingReview":
                return tauri.notebookDeleteTrainingReview("rev-1");
            case "notebookListTrainingReviews":
                return tauri.notebookListTrainingReviews({ limit: 50, offset: 0 });
            case "notebookGetTrainingReview":
                return tauri.notebookGetTrainingReview("rev-1");
            case "notebookEarlierMonthlyRatings":
                return tauri.notebookEarlierMonthlyRatings("2026-11-01");
            case "notebookGameNoteFactsSummary":
                return tauri.notebookGameNoteFactsSummary({
                    startDateKey: "20261116",
                    endDateKey: "20261122",
                    timeClasses: [],
                });
            case "notebookListCoachChanges":
                return tauri.notebookListCoachChanges(null);
            case "notebookUndoCoachChange":
                return tauri.notebookUndoCoachChange("change-1", []);
            case "notebookUndoCoachTurn":
                return tauri.notebookUndoCoachTurn("turn-1", []);
            case "notebookGetPlayerProfile":
                return tauri.notebookGetPlayerProfile();
            case "notebookSetPlayerProfileField":
                return tauri.notebookSetPlayerProfileField("style", "Solid", { kind: "replace" });
            case "notebookListCalendar":
                return tauri.notebookListCalendar({
                    startDate: "2026-12-07",
                    endDate: "2026-12-13",
                });
            case "notebookCreateTasks":
                return tauri.notebookCreateTasks({
                    date: "2026-12-07",
                    title: "Tactics",
                    minutes: 30,
                    areaId: null,
                    materialId: null,
                    repeat: null,
                });
            case "notebookUpdateTask":
                return tauri.notebookUpdateTask(
                    {
                        id: "task-1",
                        date: "2026-12-07",
                        title: "Tactics",
                        minutes: null,
                        areaId: null,
                        materialId: null,
                        activity: null,
                        games: null,
                    },
                    { kind: "replace" },
                );
            case "notebookSetTaskDone":
                return tauri.notebookSetTaskDone("task-1", true, null);
            case "notebookSetTaskComment":
                return tauri.notebookSetTaskComment("task-1", "Went well", { kind: "replace" });
            case "notebookDeleteTask":
                return tauri.notebookDeleteTask("task-1", "one");
            case "notebookCreateEvent":
                return tauri.notebookCreateEvent({
                    kind: "club",
                    title: "Club",
                    startDate: "2026-12-10",
                    endDate: "2026-12-10",
                    startTime: "19:00",
                    endTime: null,
                    location: "",
                    note: "",
                    repeatWeekly: true,
                    repeatUntil: null,
                    skippedDays: [],
                });
            case "notebookUpdateEvent":
                return tauri.notebookUpdateEvent(
                    "event-1",
                    {
                        kind: "club",
                        title: "Club",
                        startDate: "2026-12-10",
                        endDate: "2026-12-10",
                        startTime: "19:00",
                        endTime: null,
                        location: "",
                        note: "",
                        repeatWeekly: true,
                        repeatUntil: null,
                        skippedDays: [],
                    },
                    { kind: "replace" },
                );
            case "notebookSkipEventDay":
                return tauri.notebookSkipEventDay("event-1", "2026-12-24");
            case "notebookDeleteEvent":
                return tauri.notebookDeleteEvent("event-1");
            case "notebookExportCalendar":
                return tauri.notebookExportCalendar();
            case "notebookAddProposedTasks":
                return tauri.notebookAddProposedTasks([
                    {
                        date: "2026-12-07",
                        title: "Tactics",
                        minutes: 20,
                        areaId: null,
                        materialId: null,
                    },
                ]);
        }
    };
    mocks[command].mockResolvedValue({ status: "ok", data: "reply" });
    await expect(invoke()).resolves.toBe("reply");
    for (const code of [
        "unavailable",
        "damaged",
        "tooNew",
        "invalidInput",
        "notFound",
        "full",
        "focusLimit",
        "storage",
        "writeFailed",
        "cancelled",
    ]) {
        mocks[command].mockResolvedValue({ status: "error", error: code });
        await expect(invoke()).rejects.toMatchObject({ name: "NotebookCommandError", code });
    }
    mocks[command].mockResolvedValue({
        status: "error",
        error: "SQLITE_CORRUPT: /tmp/coach/notebook.db3",
    });
    await expect(invoke()).rejects.toMatchObject({
        name: "NotebookCommandError",
        code: "storage",
        message: "storage",
    });
    mocks[command].mockRejectedValue(new Error("raw sqlite failure"));
    await expect(invoke()).rejects.toMatchObject({
        name: "NotebookCommandError",
        code: "storage",
        message: "storage",
    });
});

test.each([
    "librarySyncSnapshot",
    "librarySyncTurnOn",
    "librarySyncTurnOff",
    "librarySyncSetFileSelected",
    "librarySyncNow",
    "librarySyncGetRemote",
    "librarySyncResolveConflict",
    "librarySyncAnswerDatabaseFolder",
] as const)("%s uses the closed Library sync boundary", async (command) => {
    const { tauri } = await import("./tauri");
    const workspace = { id: { id: "ws-1" }, kind: "fileWorkspace" } as const;
    const file = { id: { id: "file-1" }, kind: "fileWorkspace" } as const;
    const snapshot = {
        workspace,
        revision: 1,
        available: true,
        active: false,
        state: { status: "off" as const },
        files: [],
    };
    const invoke = async () => {
        switch (command) {
            case "librarySyncSnapshot":
                return tauri.librarySyncSnapshot(workspace);
            case "librarySyncTurnOn":
                return tauri.librarySyncTurnOn(workspace, []);
            case "librarySyncTurnOff":
                return tauri.librarySyncTurnOff(workspace, "keep");
            case "librarySyncSetFileSelected":
                return tauri.librarySyncSetFileSelected(workspace, file, true);
            case "librarySyncNow":
                return tauri.librarySyncNow(workspace);
            case "librarySyncGetRemote":
                return tauri.librarySyncGetRemote(workspace, ["id-1"]);
            case "librarySyncResolveConflict":
                return tauri.librarySyncResolveConflict(
                    workspace,
                    file,
                    "keepMine",
                    2,
                    "a".repeat(64),
                );
            case "librarySyncAnswerDatabaseFolder":
                return tauri.librarySyncAnswerDatabaseFolder(workspace, "keep");
        }
    };
    mocks[command].mockResolvedValue({ status: "ok", data: snapshot });
    await expect(invoke()).resolves.toEqual(snapshot);
    for (const code of ["unavailable", "busy", "localStorage", "invalidWorkspace", "notActive"]) {
        mocks[command].mockResolvedValue({ status: "error", error: code });
        await expect(invoke()).rejects.toMatchObject({
            name: "LibrarySyncCommandError",
            code,
        });
    }
    mocks[command].mockRejectedValue(new Error("private diagnostic"));
    const rejected = await invoke().then(
        () => null,
        (error: unknown) => error,
    );
    expect(rejected).toMatchObject({
        name: "LibrarySyncCommandError",
        code: "unavailable",
        message: "unavailable",
    });
    expect((rejected as Error).message).not.toContain("private diagnostic");
});

test("the book commands and the moves reading forward their own arguments, then the window's read ticket", async () => {
    const { tauri } = await import("./tauri");
    const handle = { id: { id: "book" }, kind: "pdfBook" } as const;
    const area = { x0: 1, y0: 2, x1: 3, y1: 4 };
    mocks.prepareNativeRead.mockResolvedValue({ status: "ok", data: "book-ticket" });
    for (const command of [
        mocks.bookOpen,
        mocks.bookInfo,
        mocks.bookRenderPage,
        mocks.bookRenderSharpPage,
        mocks.bookContents,
        mocks.bookSearch,
        mocks.bookRecognizeRegion,
    ]) {
        command.mockResolvedValue({ status: "ok", data: null });
    }
    const signal = new AbortController().signal;
    await tauri.bookOpen({ signal });
    expect(mocks.bookOpen).toHaveBeenLastCalledWith("book-ticket");
    await tauri.bookInfo(handle, { signal });
    expect(mocks.bookInfo).toHaveBeenLastCalledWith(handle, "book-ticket");
    await tauri.bookRenderPage(handle, 7, { signal });
    expect(mocks.bookRenderPage).toHaveBeenLastCalledWith(handle, 7, "book-ticket");
    await tauri.bookRenderSharpPage(handle, 8, { signal });
    expect(mocks.bookRenderSharpPage).toHaveBeenLastCalledWith(handle, 8, "book-ticket");
    await tauri.bookContents(handle, { signal });
    expect(mocks.bookContents).toHaveBeenLastCalledWith(handle, "book-ticket");
    await tauri.bookSearch(handle, "rook", 7, { signal });
    expect(mocks.bookSearch).toHaveBeenLastCalledWith(handle, "rook", 7, "book-ticket");
    await tauri.bookRecognizeRegion(handle, 7, area, { signal });
    expect(mocks.bookRecognizeRegion).toHaveBeenLastCalledWith(handle, 7, area, "book-ticket");
    const input = { connection: "c", model: "m", pages: [], diagram: area, fen: "f" };
    mocks.coachReadBookMoves.mockResolvedValue({ status: "ok", data: null });
    await tauri.coachReadBookMoves(input, { signal });
    expect(mocks.coachReadBookMoves).toHaveBeenLastCalledWith(input, "book-ticket");
});

test("getDbGame forwards identity as the third argument and owns its abort ticket", async () => {
    const { tauri } = await import("./tauri");
    const database = { id: { id: "db" }, kind: "database" } as const;
    const identity = {
        locator: {
            collection: "11111111-1111-4111-8111-111111111111",
            generation: "old",
            ordinal: 2,
            stamp: "a".repeat(64),
        },
        signature: { white: "W", black: "B", event: "E", site: null, date: null, round: null },
    };
    mocks.getDbGame.mockResolvedValue({ status: "ok", data: { kind: "missing" } });
    expect(await tauri.getDbGame(database, 42, identity)).toEqual({ kind: "missing" });
    expect(mocks.getDbGame).toHaveBeenLastCalledWith(database, 42, identity, null);
    mocks.prepareNativeRead.mockResolvedValue({ status: "ok", data: "recent-ticket" });
    const controller = new AbortController();
    await tauri.getDbGame(database, 42, null, { signal: controller.signal });
    expect(mocks.getDbGame).toHaveBeenLastCalledWith(database, 42, null, "recent-ticket");
});

vi.mock("./native", () => ({ error: mocks.logError, getCurrentWindow: mocks.getCurrentWindow }));

test("orientation inference unwraps success and normalizes typed failures", async () => {
    const database = { id: { id: "db" }, kind: "database" } as const;
    for (const data of [null, "black"] as const) {
        mocks.inferGameOrientation.mockResolvedValue({ status: "ok", data });
        expect(await tauri.inferGameOrientation(database, 42)).toBe(data);
        expect(mocks.inferGameOrientation).toHaveBeenLastCalledWith(database, 42);
    }
    mocks.inferGameOrientation.mockResolvedValue({
        status: "error",
        error: { tag: "backend-error", category: "database", message: "Inference failed" },
    });
    await expect(tauri.inferGameOrientation(database, 42)).rejects.toBeInstanceOf(
        TauriCommandError,
    );
});

vi.mock("@/bindings/generated", () => ({
    commands: {
        chessriddleAccount: mocks.chessriddleAccount,
        connectChessriddle: mocks.connectChessriddle,
        waitingChessriddleSignIn: mocks.waitingChessriddleSignIn,
        disconnectChessriddle: mocks.disconnectChessriddle,
        chessriddleTrainingAvailable: mocks.chessriddleTrainingAvailable,
        chessriddleTrainingNext: mocks.chessriddleTrainingNext,
        chessriddleMistakeCount: mocks.chessriddleMistakeCount,
        chessriddleTrainingSubmit: mocks.chessriddleTrainingSubmit,
        chessriddleTrainingHint: mocks.chessriddleTrainingHint,
        chessriddleTrainingSolvingAid: mocks.chessriddleTrainingSolvingAid,
        chessriddleCoordinatesSubmit: mocks.chessriddleCoordinatesSubmit,
        chessriddleTrainingClassify: mocks.chessriddleTrainingClassify,
        chessriddleOpenPage: mocks.chessriddleOpenPage,
        chessriddleTrainingSettings: mocks.chessriddleTrainingSettings,
        chessriddleSaveTrainingSettings: mocks.chessriddleSaveTrainingSettings,
        chessriddleTrainingMotifs: mocks.chessriddleTrainingMotifs,
        chessriddleTrainingOpenings: mocks.chessriddleTrainingOpenings,
        chessriddleActiveRun: mocks.chessriddleActiveRun,
        chessriddleTrainingPlans: mocks.chessriddleTrainingPlans,
        chessriddleStartRun: mocks.chessriddleStartRun,
        chessriddleReadRun: mocks.chessriddleReadRun,
        chessriddleSubmitRun: mocks.chessriddleSubmitRun,
        chessriddleAbortRun: mocks.chessriddleAbortRun,
        chessriddleRunFeedback: mocks.chessriddleRunFeedback,
        librarySyncSnapshot: mocks.librarySyncSnapshot,
        librarySyncTurnOn: mocks.librarySyncTurnOn,
        librarySyncTurnOff: mocks.librarySyncTurnOff,
        librarySyncSetFileSelected: mocks.librarySyncSetFileSelected,
        librarySyncNow: mocks.librarySyncNow,
        librarySyncGetRemote: mocks.librarySyncGetRemote,
        librarySyncResolveConflict: mocks.librarySyncResolveConflict,
        librarySyncAnswerDatabaseFolder: mocks.librarySyncAnswerDatabaseFolder,
        coachAvailable: mocks.coachAvailable,
        coachConnectionHandles: mocks.coachConnectionHandles,
        coachConnections: mocks.coachConnections,
        coachSaveApiConnection: mocks.coachSaveApiConnection,
        coachRemoveConnection: mocks.coachRemoveConnection,
        coachModels: mocks.coachModels,
        personalTurn: mocks.personalTurn,
        personalToolAnswer: mocks.personalToolAnswer,
        coachSignInChatgpt: mocks.coachSignInChatgpt,
        coachBeginGrokSignIn: mocks.coachBeginGrokSignIn,
        coachFinishGrokSignIn: mocks.coachFinishGrokSignIn,
        coachOpenUsage: mocks.coachOpenUsage,
        scoresheetPickPhotos: mocks.scoresheetPickPhotos,
        scoresheetPastePhoto: mocks.scoresheetPastePhoto,
        scoresheetTakeDroppedPhotos: mocks.scoresheetTakeDroppedPhotos,
        scoresheetRead: mocks.scoresheetRead,
        scoresheetStorePhotos: mocks.scoresheetStorePhotos,
        scoresheetReadPhotos: mocks.scoresheetReadPhotos,
        coachPastePicture: mocks.coachPastePicture,
        coachChoosePicture: mocks.coachChoosePicture,
        coachReadPosition: mocks.coachReadPosition,
        coachReadBookMoves: mocks.coachReadBookMoves,
        bookOpen: mocks.bookOpen,
        bookInfo: mocks.bookInfo,
        bookRenderPage: mocks.bookRenderPage,
        bookRenderSharpPage: mocks.bookRenderSharpPage,
        bookContents: mocks.bookContents,
        bookSearch: mocks.bookSearch,
        bookRecognizeRegion: mocks.bookRecognizeRegion,
        coachPickDocument: mocks.coachPickDocument,
        coachImportPart: mocks.coachImportPart,
        coachReadGameNote: mocks.coachReadGameNote,
        coachReadTrackingSheetPart: mocks.coachReadTrackingSheetPart,
        coachAttachMaterialFile: mocks.coachAttachMaterialFile,
        coachChooseMaterialFile: mocks.coachChooseMaterialFile,
        coachAttachChosenMaterialFile: mocks.coachAttachChosenMaterialFile,
        coachRemoveMaterialFile: mocks.coachRemoveMaterialFile,
        coachReadMaterialFile: mocks.coachReadMaterialFile,
        coachSaveMaterialText: mocks.coachSaveMaterialText,
        coachPracticeSessionAppend: mocks.coachPracticeSessionAppend,
        coachPracticeSessionEnd: mocks.coachPracticeSessionEnd,
        coachPracticeSessionRun: mocks.coachPracticeSessionRun,
        coachPracticePuzzle: mocks.coachPracticePuzzle,
        coachPracticeAttemptNote: mocks.coachPracticeAttemptNote,
        coachPracticeAttemptNoteRead: mocks.coachPracticeAttemptNoteRead,
        coachImportCompare: mocks.coachImportCompare,
        reviewCacheReconcileSource: mocks.reviewCacheReconcileSource,
        reviewCacheSettledGames: mocks.reviewCacheSettledGames,
        reviewCachePruneSources: mocks.reviewCachePruneSources,
        reviewCacheGetAnalysis: mocks.reviewCacheGetAnalysis,
        reviewCachePutAnalysis: mocks.reviewCachePutAnalysis,
        reviewCachePutGameSummary: mocks.reviewCachePutGameSummary,
        reviewCacheReportInvalid: mocks.reviewCacheReportInvalid,
        reviewCacheQueryReviewedWindow: mocks.reviewCacheQueryReviewedWindow,
        reviewCacheLookupByAnalysisKey: mocks.reviewCacheLookupByAnalysisKey,
        coachConversationsList: mocks.coachConversationsList,
        coachConversationRead: mocks.coachConversationRead,
        coachConversationSave: mocks.coachConversationSave,
        coachConversationRename: mocks.coachConversationRename,
        coachConversationDelete: mocks.coachConversationDelete,
        notebookListEntries: mocks.notebookListEntries,
        notebookCreateEntry: mocks.notebookCreateEntry,
        notebookImportCheck: mocks.notebookImportCheck,
        notebookGameNotesExist: mocks.notebookGameNotesExist,
        notebookSaveGameNotes: mocks.notebookSaveGameNotes,
        notebookImportGameNotes: mocks.notebookImportGameNotes,
        notebookImportSave: mocks.notebookImportSave,
        notebookUpdateEntry: mocks.notebookUpdateEntry,
        notebookSetEntryArchived: mocks.notebookSetEntryArchived,
        notebookSetPrincipleFocus: mocks.notebookSetPrincipleFocus,
        notebookDeleteEntry: mocks.notebookDeleteEntry,
        notebookKeptRepertoireMoves: mocks.notebookKeptRepertoireMoves,
        notebookLessonTrainingItems: mocks.notebookLessonTrainingItems,
        notebookRecordLessonReview: mocks.notebookRecordLessonReview,
        notebookExportMarkdown: mocks.notebookExportMarkdown,
        notebookDamagedStatus: mocks.notebookDamagedStatus,
        notebookRestoreBackup: mocks.notebookRestoreBackup,
        notebookStartEmpty: mocks.notebookStartEmpty,
        notebookListMistakeCategories: mocks.notebookListMistakeCategories,
        notebookCreateMistakeCategory: mocks.notebookCreateMistakeCategory,
        notebookRenameMistakeCategory: mocks.notebookRenameMistakeCategory,
        notebookReorderMistakeCategories: mocks.notebookReorderMistakeCategories,
        notebookDeleteMistakeCategory: mocks.notebookDeleteMistakeCategory,
        notebookGetGameNote: mocks.notebookGetGameNote,
        notebookSaveGameNote: mocks.notebookSaveGameNote,
        notebookDeleteGameNote: mocks.notebookDeleteGameNote,
        notebookListGameNotes: mocks.notebookListGameNotes,
        notebookMistakeTally: mocks.notebookMistakeTally,
        notebookPrincipleCounts: mocks.notebookPrincipleCounts,
        notebookGetTrainingPlan: mocks.notebookGetTrainingPlan,
        notebookDismissTrainingSetup: mocks.notebookDismissTrainingSetup,
        notebookSaveTrainingPlan: mocks.notebookSaveTrainingPlan,
        notebookListMaterials: mocks.notebookListMaterials,
        notebookCreateMaterial: mocks.notebookCreateMaterial,
        notebookUpdateMaterial: mocks.notebookUpdateMaterial,
        notebookSetMaterialStatus: mocks.notebookSetMaterialStatus,
        notebookDeleteMaterial: mocks.notebookDeleteMaterial,
        notebookListSessionNotes: mocks.notebookListSessionNotes,
        notebookCreateSessionNote: mocks.notebookCreateSessionNote,
        notebookUpdateSessionNote: mocks.notebookUpdateSessionNote,
        notebookDeleteSessionNote: mocks.notebookDeleteSessionNote,
        notebookTrainingMinutesSummary: mocks.notebookTrainingMinutesSummary,
        notebookGetAutoLog: mocks.notebookGetAutoLog,
        notebookSetAutoLog: mocks.notebookSetAutoLog,
        notebookLogPendingSessions: mocks.notebookLogPendingSessions,
        notebookLogAccountTraining: mocks.notebookLogAccountTraining,
        notebookTrainingReviewOfferFacts: mocks.notebookTrainingReviewOfferFacts,
        notebookCreateTrainingReview: mocks.notebookCreateTrainingReview,
        notebookSkipTrainingReview: mocks.notebookSkipTrainingReview,
        notebookUpdateTrainingReview: mocks.notebookUpdateTrainingReview,
        notebookFillTrainingReviewFacts: mocks.notebookFillTrainingReviewFacts,
        notebookDeleteTrainingReview: mocks.notebookDeleteTrainingReview,
        notebookListTrainingReviews: mocks.notebookListTrainingReviews,
        notebookGetTrainingReview: mocks.notebookGetTrainingReview,
        notebookEarlierMonthlyRatings: mocks.notebookEarlierMonthlyRatings,
        notebookGameNoteFactsSummary: mocks.notebookGameNoteFactsSummary,
        notebookListCoachChanges: mocks.notebookListCoachChanges,
        notebookUndoCoachChange: mocks.notebookUndoCoachChange,
        notebookUndoCoachTurn: mocks.notebookUndoCoachTurn,
        notebookGetPlayerProfile: mocks.notebookGetPlayerProfile,
        notebookSetPlayerProfileField: mocks.notebookSetPlayerProfileField,
        notebookListCalendar: mocks.notebookListCalendar,
        notebookCreateTasks: mocks.notebookCreateTasks,
        notebookUpdateTask: mocks.notebookUpdateTask,
        notebookSetTaskDone: mocks.notebookSetTaskDone,
        notebookSetTaskComment: mocks.notebookSetTaskComment,
        notebookDeleteTask: mocks.notebookDeleteTask,
        notebookCreateEvent: mocks.notebookCreateEvent,
        notebookUpdateEvent: mocks.notebookUpdateEvent,
        notebookSkipEventDay: mocks.notebookSkipEventDay,
        notebookDeleteEvent: mocks.notebookDeleteEvent,
        notebookExportCalendar: mocks.notebookExportCalendar,
        notebookAddProposedTasks: mocks.notebookAddProposedTasks,
        closeSplashscreen: mocks.closeSplashscreen,
        releasePreviousDocumentOperations: mocks.releasePreviousDocumentOperations,
        startGame: mocks.startGame,
        getGameState: mocks.getGameState,
        makeGameMove: mocks.makeGameMove,
        takeBackGameMove: mocks.takeBackGameMove,
        resignGame: mocks.resignGame,
        abortGame: mocks.abortGame,
        getGameEngineLogs: mocks.getGameEngineLogs,
        getProgress: mocks.getProgress,
        clearProgress: mocks.clearProgress,
        cancelDownload: mocks.cancelDownload,
        cancelDownloadForProgress: mocks.cancelDownloadForProgress,
        importAccountGames: mocks.importAccountGames,
        prepareNativeRead: mocks.prepareNativeRead,
        cancelNativeRead: mocks.cancelNativeRead,
        prepareDownload: mocks.prepareDownload,
        prepareConversion: mocks.prepareConversion,
        releaseConversion: mocks.releaseConversion,
        cancelConversion: mocks.cancelConversion,
        convertPgn: mocks.convertPgn,
        mergeDatabases: mocks.mergeDatabases,
        mergePlayers: mocks.mergePlayers,
        deleteDuplicatedGames: mocks.deleteDuplicatedGames,
        deleteEmptyGames: mocks.deleteEmptyGames,
        deleteDbGame: mocks.deleteDbGame,
        writeDbGame: mocks.writeDbGame,
        writeDbGameHeaders: mocks.writeDbGameHeaders,
        fillPlayerElos: mocks.fillPlayerElos,
        getPlayerEloGames: mocks.getPlayerEloGames,
        insertDbGame: mocks.insertDbGame,
        deleteDatabase: mocks.deleteDatabase,
        editDbInfo: mocks.editDbInfo,
        restoreCollectionArchive: mocks.restoreCollectionArchive,
        migrateLinkedCollection: mocks.migrateLinkedCollection,
        restoreDatabaseVersion: mocks.restoreDatabaseVersion,
        releaseDownload: mocks.releaseDownload,
        prepareAnalysis: mocks.prepareAnalysis,
        cancelAnalysis: mocks.cancelAnalysis,
        getGames: mocks.getGames,
        getGamePosition: mocks.getGamePosition,
        searchPositionsStats: mocks.searchPositionsStats,
        searchPositionsCounts: mocks.searchPositionsCounts,
        getDbGame: mocks.getDbGame,
        inferGameOrientation: mocks.inferGameOrientation,
        countPgnGames: mocks.countPgnGames,
        fileRevision: mocks.fileRevision,
        readGame: mocks.readGame,
        readGames: mocks.readGames,
        deleteGame: mocks.deleteGame,
        lexPgn: mocks.lexPgn,
        lexPgnGames: mocks.lexPgnGames,
        listFileWorkspace: mocks.listFileWorkspace,
    },
    events: Object.fromEntries(
        [
            "clockUpdateEvent",
            "gameMoveEvent",
            "gameOverEvent",
            "progressEvent",
            "databaseContentFailure",
            "nativeDatabaseSelected",
            "completionChanged",
            "bestMovesPayload",
            "personalTurnEvent",
            "personalToolRequest",
            "personalToolCancel",
            "coachJobChanged",
            "scoresheetPhotosDropped",
            "pgnFileDrag",
            "convertProgress",
            "gameLinkPending",
            "librarySyncChanged",
            "coachGameChanged",
            "coachFolderRenamed",
            "secondWindowChanged",
            "signInLink",
            "speechPlayback",
            "voiceInput",
        ].map((name) => [
            name,
            {
                listen: vi.fn(async (callback) => {
                    mocks.listeners.set(name, callback);
                    const unlisten = vi.fn();
                    mocks.unlisteners.set(name, unlisten);
                    return unlisten;
                }),
            },
        ]),
    ),
}));

import * as databaseWrites from "./databaseWrites";
import { databaseWriteRevision } from "./databaseWrites";
import { normalizeError } from "./errors";
import { TauriCommandError, tauri, tauriSubscriptions, unwrapCommand } from "./tauri";

const DATABASE_WRITE_COMMANDS = [
    { name: "mergePlayers", index: 0, arity: 3 },
    { name: "deleteDuplicatedGames", index: 0, arity: 3 },
    { name: "deleteEmptyGames", index: 0, arity: 1 },
    { name: "deleteDbGame", index: 0, arity: 3 },
    { name: "writeDbGame", index: 0, arity: 4 },
    { name: "writeDbGameHeaders", index: 0, arity: 4 },
    { name: "fillPlayerElos", index: 0, arity: 3 },
    { name: "insertDbGame", index: 0, arity: 2 },
    { name: "deleteDatabase", index: 0, arity: 1 },
    { name: "editDbInfo", index: 0, arity: 3 },
    { name: "convertPgn", index: 2, arity: 7 },
    { name: "mergeDatabases", index: 1, arity: 4 },
    { name: "restoreCollectionArchive", index: 1, arity: 2 },
    { name: "migrateLinkedCollection", index: 2, arity: 7 },
    { name: "restoreDatabaseVersion", index: 0, arity: 3 },
] as const;

const wireState = {
    gameId: "game",
    session: 1,
    revision: 2,
    status: "playing",
    initialFen: "start",
    moves: [],
    currentFen: "start",
    ply: 0,
    turn: "white",
    whiteTime: null,
    blackTime: null,
    whitePlayer: "White",
    blackPlayer: "Black",
};

describe("tauri command facade", () => {
    beforeEach(() => {
        mocks.releasePreviousDocumentOperations.mockReset();
        mocks.prepareNativeRead.mockReset();
        mocks.cancelNativeRead.mockReset();
        mocks.prepareDownload.mockReset();
        mocks.releaseDownload.mockReset();
        mocks.importAccountGames.mockReset().mockResolvedValue({ status: "ok", data: null });
        mocks.prepareAnalysis.mockReset();
        mocks.cancelAnalysis.mockReset();
        for (const { name } of DATABASE_WRITE_COMMANDS) {
            mocks[name].mockReset();
        }
        mocks.getGames.mockReset();
        mocks.searchPositionsStats.mockReset();
        mocks.searchPositionsCounts.mockReset();
        mocks.countPgnGames.mockReset();
        mocks.fileRevision.mockReset();
        mocks.readGame.mockReset();
        mocks.readGames.mockReset();
        mocks.deleteGame.mockReset();
        mocks.lexPgn.mockReset();
        mocks.lexPgnGames.mockReset();
        mocks.listFileWorkspace.mockReset();
        mocks.logError.mockReset().mockResolvedValue(undefined);
        mocks.windowListen.mockReset().mockResolvedValue(vi.fn());
        mocks.getCurrentWindow.mockReset().mockReturnValue({ listen: mocks.windowListen });
    });
    test("exposes the previous-document sweep with normalized failures", async () => {
        mocks.releasePreviousDocumentOperations.mockResolvedValueOnce({ status: "ok", data: null });
        await expect(tauri.releasePreviousDocumentOperations()).resolves.toBeNull();
        expect(mocks.releasePreviousDocumentOperations).toHaveBeenCalledExactlyOnceWith();
        mocks.releasePreviousDocumentOperations.mockResolvedValueOnce({
            status: "error",
            error: {
                tag: "backend-error",
                category: "conflict",
                message: "native operation registry poisoned",
            },
        });
        await expect(tauri.releasePreviousDocumentOperations()).rejects.toBeInstanceOf(
            TauriCommandError,
        );
    });
    test("normalizes progress event generations from decimal string wire values", async () => {
        const callback = vi.fn();
        const payload = {
            id: "job",
            generation: "7",
            progress: 100,
            finished: true,
            state: "succeeded",
            cleared: false,
        };
        const unlisten = await tauriSubscriptions.progress(callback);
        mocks.listeners.get("progressEvent")?.({ payload, id: 9 });
        expect(callback).toHaveBeenCalledWith({
            payload: { ...payload, generation: 7n },
            id: 9,
        });
        unlisten();
    });

    // Every subscription that only forwards to one generated event, with that event's name.
    // A new entry of `tauriSubscriptions` must be listed here or among the specially tested
    // ones below, so no subscription lands untested (f-20261129-07).
    const PASSTHROUGH_SUBSCRIPTIONS = [
        ["nativeDatabaseSelected", "nativeDatabaseSelected"],
        ["completionChanged", "completionChanged"],
        ["bestMoves", "bestMovesPayload"],
        ["personalTurn", "personalTurnEvent"],
        ["personalToolRequest", "personalToolRequest"],
        ["personalToolCancel", "personalToolCancel"],
        ["coachJobChanged", "coachJobChanged"],
        ["scoresheetPhotosDropped", "scoresheetPhotosDropped"],
        ["pgnFileDrag", "pgnFileDrag"],
        ["convertProgress", "convertProgress"],
        ["databaseContentFailure", "databaseContentFailure"],
        ["gameLinkPending", "gameLinkPending"],
        ["librarySyncChanged", "librarySyncChanged"],
        ["coachGameChanged", "coachGameChanged"],
        ["coachFolderRenamed", "coachFolderRenamed"],
        ["secondWindowChanged", "secondWindowChanged"],
        ["signInLink", "signInLink"],
        ["speechPlayback", "speechPlayback"],
        ["voiceInput", "voiceInput"],
    ] as const;
    // Subscriptions with their own tests in this file (normalisation, window events, progress).
    const SPECIALLY_TESTED_SUBSCRIPTIONS = [
        "windowFocus",
        "clockUpdate",
        "gameMove",
        "gameOver",
        "progress",
    ] as const;

    test("every subscription is either a tested pass-through or specially tested", () => {
        const listed = [
            ...PASSTHROUGH_SUBSCRIPTIONS.map(([subscription]) => subscription),
            ...SPECIALLY_TESTED_SUBSCRIPTIONS,
        ].sort();
        expect(Object.keys(tauriSubscriptions).sort()).toEqual(listed);
    });

    test.each(PASSTHROUGH_SUBSCRIPTIONS)(
        "%s listens on the generated %s event and returns its unlisten",
        async (subscription, eventName) => {
            const callback = vi.fn();
            const subscribe = tauriSubscriptions[subscription] as (
                callback: (...args: never[]) => void,
            ) => Promise<() => void>;
            const unlisten = await subscribe(callback);
            expect(mocks.listeners.get(eventName)).toBe(callback);
            expect(unlisten).toBe(mocks.unlisteners.get(eventName));
        },
    );

    test.each([
        "0",
        "9007199254740991",
        "9007199254740992",
        "9007199254740993",
        "9007199254740994",
        "18446744073709551615",
    ])("preserves exact progress generation %s across every adapter", async (generation) => {
        const item = {
            id: "job",
            generation,
            progress: 35,
            finished: false,
            state: "running" as const,
        };
        const expected = { ...item, generation: BigInt(generation) };
        mocks.getProgress.mockResolvedValueOnce({ status: "ok", data: item });
        await expect(tauri.getProgress("job")).resolves.toEqual(expected);
        mocks.clearProgress.mockResolvedValueOnce({ status: "ok", data: generation });
        await expect(tauri.clearProgress("job")).resolves.toBe(BigInt(generation));
        const callback = vi.fn();
        const unlisten = await tauriSubscriptions.progress(callback);
        mocks.listeners.get("progressEvent")?.({ payload: { ...item, cleared: false } });
        expect(callback.mock.calls[0][0].payload).toEqual({ ...expected, cleared: false });
        unlisten();
    });

    test.each([
        0,
        1n,
        null,
        "",
        "00",
        "01",
        "+1",
        "-1",
        " 1",
        "1 ",
        "1.0",
        "1e3",
        "١",
        "18446744073709551616",
    ])(
        "rejects malformed incoming generation %s through command and listener errors",
        async (generation) => {
            const item = {
                id: "job",
                generation,
                progress: 20,
                finished: false,
                state: "running",
                cleared: false,
            };
            mocks.getProgress.mockResolvedValueOnce({ status: "ok", data: item });
            await expect(tauri.getProgress("job")).rejects.toBeInstanceOf(TauriCommandError);
            mocks.clearProgress.mockResolvedValueOnce({ status: "ok", data: generation });
            await expect(tauri.clearProgress("job")).rejects.toBeInstanceOf(TauriCommandError);
            const callback = vi.fn();
            const onError = vi.fn();
            const unlisten = await tauriSubscriptions.progress(callback, onError);
            const event = { payload: item };
            mocks.listeners.get("progressEvent")?.(event);
            expect(callback).not.toHaveBeenCalled();
            expect(onError).toHaveBeenCalledWith(
                expect.objectContaining({ message: expect.stringContaining("generation") }),
                event,
            );
            unlisten();
        },
    );

    test("normalizes progress snapshots and the generation used by download cancellation", async () => {
        const item = {
            id: "job",
            generation: "7",
            progress: 20,
            finished: false,
            state: "running",
        };
        mocks.getProgress.mockResolvedValueOnce({ status: "ok", data: item });
        await expect(tauri.getProgress("job")).resolves.toEqual({ ...item, generation: 7n });
        mocks.getProgress.mockResolvedValueOnce({ status: "ok", data: null });
        await expect(tauri.getProgress("missing")).resolves.toBeNull();
        // cancelDownload returns only a boolean; downloadJobs obtains clearedGeneration here.
        mocks.cancelDownload.mockResolvedValueOnce({ status: "ok", data: true });
        await expect(tauri.cancelDownload("ticket")).resolves.toBe(true);
        mocks.cancelDownloadForProgress.mockResolvedValueOnce({ status: "ok", data: true });
        await expect(tauri.cancelDownloadForProgress("job")).resolves.toBe(true);
        expect(mocks.cancelDownloadForProgress).toHaveBeenCalledWith("job");
        mocks.clearProgress.mockResolvedValueOnce({ status: "ok", data: "9" });
        await expect(tauri.clearProgress("job")).resolves.toBe(9n);
    });

    describe("download sinceMs encoding", () => {
        const destination = { id: "destination" };
        const accountRequest = {
            provider: "lichess",
            account: "Player",
            accountHandle: "opaque-account",
            destination,
            pendingBatch: null,
            target: {
                kind: "unlinked" as const,
                database: { id: { id: "database" }, kind: "database" as const },
                title: "Player Lichess",
            },
        };
        describe.each([
            {
                name: "importAccountGames",
                command: mocks.importAccountGames,
                call: (sinceMs: bigint | null) =>
                    tauri.importAccountGames({ ...accountRequest, sinceMs }),
                wireArgs: (sinceMs: number | null) => [{ ...accountRequest, sinceMs }],
            },
        ])("$name", ({ command, call, wireArgs }) => {
            test("encodes a timestamp as a JSON number and preserves other arguments", async () => {
                await call(1_700_000_000_000n);

                expect(() => JSON.stringify(command.mock.calls[0])).not.toThrow();
                expect(command).toHaveBeenCalledExactlyOnceWith(...wireArgs(1_700_000_000_000));
            });

            test("passes null through unchanged", async () => {
                await call(null);

                expect(command).toHaveBeenCalledExactlyOnceWith(...wireArgs(null));
            });

            test.each([-1n, BigInt(Number.MAX_SAFE_INTEGER) + 1n])(
                "rejects invalid timestamp %s before native dispatch",
                async (sinceMs) => {
                    const result = call(sinceMs);

                    await expect(result).rejects.toBeInstanceOf(TauriCommandError);
                    await expect(result).rejects.toThrow(
                        "sinceMs must be a nonnegative safe integer",
                    );
                    expect(command).not.toHaveBeenCalled();
                },
            );
        });
    });

    test("attaching a material file passes the material, then the read ticket", async () => {
        mocks.prepareNativeRead.mockResolvedValue({ status: "ok", data: "ticket-file" });
        mocks.coachAttachMaterialFile.mockResolvedValue({ status: "ok", data: { parts: 1 } });
        const signal = new AbortController().signal;
        await tauri.coachAttachMaterialFile("material-1", "Documents", { signal });
        expect(mocks.coachAttachMaterialFile).toHaveBeenCalledWith(
            "material-1",
            "Documents",
            "ticket-file",
        );
    });

    test("choosing a material file passes the choice, then the read ticket", async () => {
        mocks.prepareNativeRead.mockResolvedValue({ status: "ok", data: "ticket-file" });
        mocks.coachChooseMaterialFile.mockResolvedValue({ status: "ok", data: { parts: 1 } });
        const signal = new AbortController().signal;
        await tauri.coachChooseMaterialFile("choice-1", "Documents", { signal });
        expect(mocks.coachChooseMaterialFile).toHaveBeenCalledWith(
            "choice-1",
            "Documents",
            "ticket-file",
        );
        // Without a signal the choice is still the command's argument, never read as options.
        await tauri.coachChooseMaterialFile("choice-1", "Documents");
        expect(mocks.coachChooseMaterialFile).toHaveBeenLastCalledWith(
            "choice-1",
            "Documents",
            null,
        );
    });

    test("a signal reserves a ticket and passes it outside positional arguments", async () => {
        mocks.prepareNativeRead.mockResolvedValue({ status: "ok", data: "ticket-1" });
        mocks.getGames.mockResolvedValue({ status: "ok", data: { data: [], count: 0 } });
        const signal = new AbortController().signal;
        await tauri.getGames({ id: { id: "db" }, kind: "database" }, {} as never, { signal });
        expect(mocks.getGames).toHaveBeenCalledWith(
            { id: { id: "db" }, kind: "database" },
            {},
            "ticket-1",
        );
    });

    test("getPlayerEloGames passes the page cursor and a read ticket, and cancels on abort", async () => {
        mocks.prepareNativeRead.mockResolvedValue({ status: "ok", data: "ticket-elo" });
        mocks.getPlayerEloGames.mockResolvedValue({
            status: "ok",
            data: { entries: [], next_after: null },
        });
        const database = { id: { id: "db" }, kind: "database" as const };
        const controller = new AbortController();
        await tauri.getPlayerEloGames(database, 7, "all", 120, { signal: controller.signal });
        expect(mocks.getPlayerEloGames).toHaveBeenCalledWith(database, 7, "all", 120, "ticket-elo");

        mocks.cancelNativeRead.mockResolvedValue({ status: "ok", data: null });
        let release!: () => void;
        mocks.getPlayerEloGames.mockReturnValue(
            new Promise((resolve) => {
                release = () => resolve({ status: "ok", data: { entries: [], next_after: null } });
            }),
        );
        const aborted = new AbortController();
        const pending = tauri.getPlayerEloGames(database, 7, "missing", null, {
            signal: aborted.signal,
        });
        await vi.waitFor(() => expect(mocks.getPlayerEloGames).toHaveBeenCalledTimes(2));
        aborted.abort();
        release();
        await expect(pending).rejects.toBeTruthy();
        expect(mocks.cancelNativeRead).toHaveBeenCalledWith("ticket-elo");
    });

    test("withDownloadTicket owns the generated reservation lifecycle", async () => {
        const { withDownloadTicket } = await import("./tauri");
        mocks.prepareDownload.mockResolvedValue({ status: "ok", data: "download-ticket" });
        mocks.releaseDownload.mockResolvedValue({ status: "ok", data: null });

        const continuation = vi.fn(async (ticket: string) => {
            expect(ticket).toBe("download-ticket");
            throw new Error("download failed");
        });
        await expect(withDownloadTicket(continuation)).rejects.toThrow("download failed");
        expect(mocks.prepareDownload).toHaveBeenCalledOnce();
        expect(mocks.releaseDownload).toHaveBeenCalledWith("download-ticket");

        mocks.prepareDownload.mockResolvedValue({ status: "ok", data: "successful-ticket" });
        await expect(withDownloadTicket(async (ticket) => ticket)).resolves.toBe(
            "successful-ticket",
        );
        expect(mocks.releaseDownload).toHaveBeenCalledOnce();
    });

    test("conversion preparation forwards exact ticket and releases failure without masking it", async () => {
        const { withConversionTicket } = await import("./tauri");
        mocks.prepareConversion.mockResolvedValue({ status: "ok", data: "conversion-ticket" });
        mocks.releaseConversion.mockResolvedValue({ status: "ok", data: null });
        const failure = new Error("Cancellation");
        const run = vi.fn(async (ticket: string) => {
            expect(ticket).toBe("conversion-ticket");
            throw failure;
        });
        await expect(withConversionTicket(run)).rejects.toBe(failure);
        expect(mocks.releaseConversion).toHaveBeenCalledWith("conversion-ticket");
        mocks.releaseConversion.mockClear();
        await expect(withConversionTicket(async () => "committed")).resolves.toBe("committed");
        expect(mocks.releaseConversion).not.toHaveBeenCalled();
    });

    test("conversion preparation rejection never dispatches and cancel failures remain typed", async () => {
        const { tauri, withConversionTicket } = await import("./tauri");
        mocks.prepareConversion.mockResolvedValue({
            status: "error",
            error: {
                tag: "backend-error",
                category: "resource-limit",
                message: "Too many operations",
            },
        });
        const run = vi.fn();
        await expect(withConversionTicket(run)).rejects.toThrow("Too many operations");
        expect(run).not.toHaveBeenCalled();
        mocks.cancelConversion.mockResolvedValue({
            status: "error",
            error: { tag: "backend-error", category: "permission", message: "Permission denied" },
        });
        await expect(tauri.cancelConversion("exact-ticket")).rejects.toMatchObject({
            details: { category: "permission" },
        });
        expect(mocks.cancelConversion).toHaveBeenCalledWith("exact-ticket");
    });

    test("convertPgn forwards all seven generated arguments including nullable ticket and password", async () => {
        const { tauri } = await import("./tauri");
        const database = { id: { id: "db" }, kind: "database" } as const;
        mocks.convertPgn.mockResolvedValue({ status: "ok", data: null });
        await tauri.convertPgn("operation", [], database, "Title", null, "exact-ticket", "secret");
        expect(mocks.convertPgn).toHaveBeenCalledWith(
            "operation",
            [],
            database,
            "Title",
            null,
            "exact-ticket",
            "secret",
        );
        await tauri.convertPgn("account", [], database, "Account", null, null, null);
        expect(mocks.convertPgn).toHaveBeenLastCalledWith(
            "account",
            [],
            database,
            "Account",
            null,
            null,
            null,
        );
    });

    test.each(DATABASE_WRITE_COMMANDS)(
        "$name records the handle at index $index on success and on rejection",
        async ({ name, index, arity }) => {
            const { tauri } = await import("./tauri");
            const recorded = { id: { id: `${name}-recorded` }, kind: "database" as const };
            const decoy = { id: { id: `${name}-decoy` }, kind: "database" as const };
            const args = Array.from({ length: arity }, (_, position) =>
                position === index ? recorded : decoy,
            );
            const invoke = tauri[name] as (...commandArgs: unknown[]) => Promise<unknown>;

            mocks[name].mockResolvedValue({ status: "ok", data: null });
            await invoke(...args);
            expect(databaseWriteRevision(recorded)).toBe(1);
            expect(databaseWriteRevision(decoy)).toBe(0);

            mocks[name].mockRejectedValue(new Error("native write failed"));
            await expect(invoke(...args)).rejects.toBeInstanceOf(TauriCommandError);
            expect(databaseWriteRevision(recorded)).toBe(2);
            expect(databaseWriteRevision(decoy)).toBe(0);
        },
    );

    test("recording failure is logged and does not change the command result or error", async () => {
        const { tauri } = await import("./tauri");
        const handle = { id: { id: "recording-fail-db" }, kind: "database" as const };
        const spy = vi.spyOn(databaseWrites, "recordDatabaseWrite").mockImplementation(() => {
            throw new Error("revision store exploded");
        });
        try {
            mocks.deleteDbGame.mockResolvedValue({ status: "ok", data: null });
            await expect(tauri.deleteDbGame(handle, 1, "stamp")).resolves.toBeNull();
            expect(mocks.logError).toHaveBeenCalledWith(
                expect.stringContaining(
                    "database write revision recording failed for deleteDbGame",
                ),
            );
            expect(mocks.logError.mock.calls[0][0]).toContain("recording-fail-db");
            expect(mocks.logError.mock.calls[0][0]).toContain("revision store exploded");

            mocks.logError.mockClear();
            mocks.deleteDbGame.mockRejectedValue(new Error("native write failed"));
            await expect(tauri.deleteDbGame(handle, 2, "stamp")).rejects.toMatchObject({
                name: "TauriCommandError",
                message: "native write failed",
            });
            expect(mocks.logError).toHaveBeenCalledWith(
                expect.stringContaining(
                    "database write revision recording failed for deleteDbGame",
                ),
            );
            expect(mocks.logError.mock.calls[0][0]).toContain("recording-fail-db");
        } finally {
            spy.mockRestore();
        }
    });

    test("importAccountGames records the unlinked target and committedDatabase", async () => {
        const { tauri } = await import("./tauri");
        const target = { id: { id: "import-target-db" }, kind: "database" as const };
        const committed = { id: { id: "import-committed-db" }, kind: "database" as const };
        const request = {
            provider: "lichess",
            account: "Player",
            accountHandle: null,
            destination: { id: "destination" },
            pendingBatch: null,
            sinceMs: null,
            target: { kind: "unlinked" as const, database: target, title: "Player Lichess" },
        };
        mocks.importAccountGames.mockResolvedValue({
            status: "ok",
            data: { committedDatabase: committed },
        });
        await tauri.importAccountGames(request);
        expect(databaseWriteRevision(target)).toBe(1);
        expect(databaseWriteRevision(committed)).toBe(1);

        mocks.importAccountGames.mockRejectedValue(new Error("import failed"));
        await expect(tauri.importAccountGames(request)).rejects.toBeInstanceOf(TauriCommandError);
        expect(databaseWriteRevision(target)).toBe(2);
        expect(databaseWriteRevision(committed)).toBe(1);
    });

    test("a game position read forwards the list query before its ticket, with or without options", async () => {
        mocks.prepareNativeRead.mockResolvedValue({ status: "ok", data: "ticket-position" });
        mocks.getGamePosition.mockResolvedValue({ status: "ok", data: 12 });
        const database = { id: { id: "position-db" }, kind: "database" as const };
        const query = { options: { skipCount: false, sort: "date", direction: "desc" } } as const;
        // Without options there is no ticket, and the query is not taken for the options.
        await expect(tauri.getGamePosition(database, 7, query)).resolves.toBe(12);
        expect(mocks.getGamePosition).toHaveBeenLastCalledWith(database, 7, query, null);
        await tauri.getGamePosition(database, 7, query, { signal: new AbortController().signal });
        expect(mocks.getGamePosition).toHaveBeenLastCalledWith(
            database,
            7,
            query,
            "ticket-position",
        );
        const signal = new AbortController().signal;
        await tauri.getGamePosition(database, 7, null, { signal });
        expect(mocks.getGamePosition).toHaveBeenLastCalledWith(
            database,
            7,
            null,
            "ticket-position",
        );
    });

    test("a read command does not record a database write", async () => {
        const { tauri } = await import("./tauri");
        const database = { id: { id: "read-get-games-db" }, kind: "database" as const };
        mocks.getGames.mockResolvedValue({ status: "ok", data: { data: [], count: 0 } });
        await tauri.getGames(database, {} as never);
        expect(databaseWriteRevision(database)).toBe(0);
    });

    test("pgn and workspace reads reserve tickets and pass outside positional arguments", async () => {
        mocks.prepareNativeRead.mockResolvedValue({ status: "ok", data: "ticket-pgn" });
        mocks.countPgnGames.mockResolvedValue({ status: "ok", data: 42 });
        mocks.fileRevision.mockResolvedValue({ status: "ok", data: "dev:ino:revision" });
        mocks.readGame.mockResolvedValue({
            status: "ok",
            data: { pgn: "game", stamp: "a".repeat(64), revision: "r1", present: true },
        });
        const page = [
            {
                pgn: '[Event "A"]',
                stamp: "a".repeat(64),
                revision: "r1",
                present: true,
            },
        ];
        mocks.readGames.mockResolvedValue({ status: "ok", data: page });
        mocks.deleteGame.mockResolvedValue({ status: "ok", data: null });
        mocks.lexPgn.mockResolvedValue({ status: "ok", data: [] });
        mocks.lexPgnGames.mockResolvedValue({
            status: "ok",
            data: { status: "games", games: [{ status: "ok", tokens: [] }] },
        });
        mocks.listFileWorkspace.mockResolvedValue({
            status: "ok",
            data: { entries: [], unread: [] },
        });

        const signal = new AbortController().signal;
        const fileHandle = { id: { id: "f1" }, kind: "fileWorkspace" as const };
        const wsHandle = { id: { id: "ws1" }, kind: "fileWorkspace" as const };

        await tauri.countPgnGames(fileHandle, { signal });
        expect(mocks.countPgnGames).toHaveBeenCalledWith(fileHandle, "ticket-pgn");

        await expect(tauri.readGames(fileHandle, 0, 10, { signal })).resolves.toEqual(page);
        expect(mocks.readGames).toHaveBeenCalledWith(fileHandle, 0, 10, "ticket-pgn");

        await tauri.deleteGame(fileHandle, 0, page[0].stamp, page[0].revision);
        expect(mocks.deleteGame).toHaveBeenCalledWith(
            fileHandle,
            0,
            page[0].stamp,
            page[0].revision,
        );

        await tauri.readGame(fileHandle, 2, { signal });
        expect(mocks.readGame).toHaveBeenCalledWith(fileHandle, 2, "ticket-pgn");

        await tauri.fileRevision(fileHandle, { signal });
        expect(mocks.fileRevision).toHaveBeenCalledWith(fileHandle, "ticket-pgn");

        await tauri.lexPgn("1. e4", { signal });
        expect(mocks.lexPgn).toHaveBeenCalledWith("1. e4", "ticket-pgn");

        await expect(tauri.lexPgnGames("1. e4 *", 2000, { signal })).resolves.toEqual({
            status: "games",
            games: [{ status: "ok", tokens: [] }],
        });
        expect(mocks.lexPgnGames).toHaveBeenCalledWith("1. e4 *", 2000, "ticket-pgn");

        await tauri.listFileWorkspace(wsHandle, { signal });
        expect(mocks.listFileWorkspace).toHaveBeenCalledWith(wsHandle, "ticket-pgn");

        // Without signal, passes null
        await tauri.countPgnGames(fileHandle);
        expect(mocks.countPgnGames).toHaveBeenCalledWith(fileHandle, null);

        await tauri.readGames(fileHandle, 0, 10);
        expect(mocks.readGames).toHaveBeenCalledWith(fileHandle, 0, 10, null);

        await tauri.readGame(fileHandle, 2);
        expect(mocks.readGame).toHaveBeenCalledWith(fileHandle, 2, null);

        await tauri.fileRevision(fileHandle);
        expect(mocks.fileRevision).toHaveBeenCalledWith(fileHandle, null);

        await tauri.lexPgn("1. e4");
        expect(mocks.lexPgn).toHaveBeenCalledWith("1. e4", null);

        await tauri.lexPgnGames("1. e4 *", 2000);
        expect(mocks.lexPgnGames).toHaveBeenCalledWith("1. e4 *", 2000, null);

        await tauri.listFileWorkspace(wsHandle);
        expect(mocks.listFileWorkspace).toHaveBeenCalledWith(wsHandle, null);
    });

    describe("optional lex timing hook", () => {
        afterEach(() => vi.unstubAllGlobals());

        test("preserves the command result when the hook is absent", async () => {
            vi.stubGlobal("__verifyAppRecordLexPgn", undefined);
            mocks.lexPgn.mockResolvedValueOnce({ status: "ok", data: [] });
            await expect(tauri.lexPgn("1. e4")).resolves.toEqual([]);
            mocks.lexPgn.mockRejectedValueOnce(new Error("lexer unavailable"));
            await expect(tauri.lexPgn("1. e4")).rejects.toBeInstanceOf(TauriCommandError);
        });

        async function expectLexTiming(
            settle: (result: ReturnType<typeof tauri.lexPgn>) => Promise<unknown>,
        ) {
            const mark = vi.fn();
            vi.stubGlobal("__verifyAppRecordLexPgn", mark);
            const startedAt = performance.now();
            await settle(tauri.lexPgn("1. e4"));
            const elapsedMs = performance.now() - startedAt;
            expect(mark).toHaveBeenCalledOnce();
            const durationMs = mark.mock.calls[0][0];
            expect(Number.isFinite(durationMs)).toBe(true);
            expect(durationMs).toBeGreaterThanOrEqual(0);
            expect(durationMs).toBeLessThanOrEqual(elapsedMs);

            mocks.closeSplashscreen.mockResolvedValueOnce({ status: "ok", data: null });
            await tauri.closeSplashscreen();
            expect(mark).toHaveBeenCalledOnce();
        }

        test("records elapsed time in finally on success", async () => {
            mocks.lexPgn.mockResolvedValueOnce({ status: "ok", data: [] });
            await expectLexTiming((result) => expect(result).resolves.toEqual([]));
        });

        test("records elapsed time in finally on rejection", async () => {
            mocks.lexPgn.mockRejectedValueOnce(new Error("lexer unavailable"));
            await expectLexTiming((result) =>
                expect(result).rejects.toBeInstanceOf(TauriCommandError),
            );
        });
    });

    test("window focus subscriptions return the native listener cleanup", async () => {
        const dispose = vi.fn();
        const callback = vi.fn();
        mocks.windowListen.mockResolvedValueOnce(dispose);

        const unlisten = await tauriSubscriptions.windowFocus(callback);

        expect(mocks.windowListen).toHaveBeenCalledWith("tauri://focus", callback);
        unlisten();
        expect(dispose).toHaveBeenCalledOnce();
    });

    test("abort before preparation rejects without native dispatch", async () => {
        const controller = new AbortController();
        controller.abort();
        await expect(
            tauri.getGames({ id: { id: "db" }, kind: "database" }, {} as never, {
                signal: controller.signal,
            }),
        ).rejects.toMatchObject({ details: { category: "cancelled" } });
        expect(mocks.prepareNativeRead).not.toHaveBeenCalled();
        expect(mocks.getGames).not.toHaveBeenCalled();
    });

    test("abort during preparation cancels the eventual reservation without dispatch", async () => {
        const controller = new AbortController();
        let finishPreparation!: (value: unknown) => void;
        mocks.prepareNativeRead.mockReturnValue(
            new Promise((resolve) => {
                finishPreparation = resolve;
            }),
        );
        mocks.cancelNativeRead.mockResolvedValue({ status: "ok", data: null });
        const result = tauri.getGames({ id: { id: "db" }, kind: "database" }, {} as never, {
            signal: controller.signal,
        });
        controller.abort();
        finishPreparation({ status: "ok", data: "late-ticket" });
        await expect(result).rejects.toMatchObject({ details: { category: "cancelled" } });
        expect(mocks.cancelNativeRead).toHaveBeenCalledWith("late-ticket");
        expect(mocks.getGames).not.toHaveBeenCalled();
    });

    test("analysis preparation retains abort until the eventual reservation exists", async () => {
        const controller = new AbortController();
        let finishPreparation!: (value: unknown) => void;
        mocks.prepareAnalysis.mockReturnValue(
            new Promise((resolve) => {
                finishPreparation = resolve;
            }),
        );
        mocks.cancelAnalysis.mockResolvedValue({ status: "ok", data: null });

        const result = tauri.prepareAnalysis("tab", { signal: controller.signal });
        controller.abort();
        finishPreparation({ status: "ok", data: "analysis-ticket" });

        await expect(result).rejects.toMatchObject({ details: { category: "cancelled" } });
        expect(mocks.cancelAnalysis).toHaveBeenCalledOnce();
        expect(mocks.cancelAnalysis).toHaveBeenCalledWith("analysis-ticket");
    });

    test("analysis abort before preparation skips the native command", async () => {
        const controller = new AbortController();
        controller.abort();
        await expect(
            tauri.prepareAnalysis("tab", { signal: controller.signal }),
        ).rejects.toMatchObject({ details: { category: "cancelled" } });
        expect(mocks.prepareAnalysis).not.toHaveBeenCalled();
    });

    test("successful analysis preparation transfers reservation ownership to its caller", async () => {
        const controller = new AbortController();
        mocks.prepareAnalysis.mockResolvedValue({ status: "ok", data: "analysis-ticket" });

        await expect(tauri.prepareAnalysis("tab", { signal: controller.signal })).resolves.toBe(
            "analysis-ticket",
        );
        controller.abort();
        await Promise.resolve();

        expect(mocks.cancelAnalysis).not.toHaveBeenCalled();
    });

    test("failed preparation removes its abort listener without issuing cleanup", async () => {
        const controller = new AbortController();
        const remove = vi.spyOn(controller.signal, "removeEventListener");
        mocks.prepareNativeRead.mockRejectedValue(new Error("prepare failed"));
        await expect(
            tauri.getGames({ id: { id: "db" }, kind: "database" }, {} as never, {
                signal: controller.signal,
            }),
        ).rejects.toThrow("prepare failed");
        expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
        expect(mocks.cancelNativeRead).not.toHaveBeenCalled();
        expect(mocks.getGames).not.toHaveBeenCalled();
    });

    test("active abort cancels exactly its ticket and cannot return buffered success", async () => {
        const controller = new AbortController();
        mocks.prepareNativeRead.mockResolvedValue({ status: "ok", data: "active-ticket" });
        mocks.cancelNativeRead.mockResolvedValue({ status: "ok", data: null });
        let finishCommand!: (value: unknown) => void;
        mocks.getGames.mockReturnValue(new Promise((resolve) => (finishCommand = resolve)));
        const result = tauri.getGames({ id: { id: "db" }, kind: "database" }, {} as never, {
            signal: controller.signal,
        });
        await Promise.resolve();
        controller.abort();
        finishCommand({ status: "ok", data: { data: [], count: 0 } });
        await expect(result).rejects.toMatchObject({ details: { category: "cancelled" } });
        expect(mocks.cancelNativeRead).toHaveBeenCalledOnce();
        expect(mocks.cancelNativeRead).toHaveBeenCalledWith("active-ticket");
    });

    test("coverage batch routes its filter, tab id and abort options to its own native ticket", async () => {
        const controller = new AbortController();
        const database = { id: { id: "coverage-db" }, kind: "database" } as const;
        const fens = ["coverage-fen"];
        const filter = { player1: 42, includeUnknownResults: true };
        mocks.prepareNativeRead.mockResolvedValue({ status: "ok", data: "coverage-ticket" });
        mocks.cancelNativeRead.mockResolvedValue({ status: "ok", data: null });
        let finishCommand!: (value: unknown) => void;
        mocks.searchPositionsStats.mockReturnValue(
            new Promise((resolve) => {
                finishCommand = resolve;
            }),
        );
        const result = tauri.searchPositionsStats(
            database,
            fens,
            filter,
            false,
            "coverage-calc:test",
            {
                signal: controller.signal,
            },
        );
        await Promise.resolve();
        expect(mocks.searchPositionsStats).toHaveBeenCalledExactlyOnceWith(
            database,
            fens,
            filter,
            false,
            "coverage-calc:test",
            "coverage-ticket",
        );
        controller.abort();
        finishCommand({ status: "ok", data: [] });
        await expect(result).rejects.toMatchObject({ details: { category: "cancelled" } });
        expect(mocks.cancelNativeRead).toHaveBeenCalledExactlyOnceWith("coverage-ticket");
    });

    test("counts batch routes its tab id and abort options to its own native ticket", async () => {
        const controller = new AbortController();
        const database = { id: { id: "coverage-db" }, kind: "database" } as const;
        const fens = ["coverage-fen"];
        mocks.prepareNativeRead.mockResolvedValue({ status: "ok", data: "counts-ticket" });
        mocks.cancelNativeRead.mockResolvedValue({ status: "ok", data: null });
        let finishCommand!: (value: unknown) => void;
        mocks.searchPositionsCounts.mockReturnValue(
            new Promise((resolve) => {
                finishCommand = resolve;
            }),
        );
        const result = tauri.searchPositionsCounts(database, fens, "coverage-calc:test", {
            signal: controller.signal,
        });
        await Promise.resolve();
        expect(mocks.searchPositionsCounts).toHaveBeenCalledExactlyOnceWith(
            database,
            fens,
            "coverage-calc:test",
            "counts-ticket",
        );
        controller.abort();
        finishCommand({ status: "ok", data: [] });
        await expect(result).rejects.toMatchObject({ details: { category: "cancelled" } });
        expect(mocks.cancelNativeRead).toHaveBeenCalledExactlyOnceWith("counts-ticket");
    });

    test("simultaneous owners cancel independently", async () => {
        const first = new AbortController();
        const second = new AbortController();
        mocks.prepareNativeRead
            .mockResolvedValueOnce({ status: "ok", data: "ticket-first" })
            .mockResolvedValueOnce({ status: "ok", data: "ticket-second" });
        mocks.cancelNativeRead.mockResolvedValue({ status: "ok", data: null });
        const completions = new Map<string, (value: unknown) => void>();
        mocks.getGames.mockImplementation(
            (_file: unknown, _query: unknown, ticket: string) =>
                new Promise((resolve) => completions.set(ticket, resolve)),
        );
        const firstResult = tauri.getGames({ id: { id: "first" }, kind: "database" }, {} as never, {
            signal: first.signal,
        });
        const secondResult = tauri.getGames(
            { id: { id: "second" }, kind: "database" },
            {} as never,
            { signal: second.signal },
        );
        await vi.waitFor(() => expect(completions.size).toBe(2));
        first.abort();
        completions.get("ticket-first")!({ status: "ok", data: { data: [], count: 0 } });
        completions.get("ticket-second")!({ status: "ok", data: { data: [], count: 0 } });
        await expect(firstResult).rejects.toMatchObject({ details: { category: "cancelled" } });
        await expect(secondResult).resolves.toEqual({ data: [], count: 0 });
        expect(mocks.cancelNativeRead).toHaveBeenCalledOnce();
        expect(mocks.cancelNativeRead).toHaveBeenCalledWith("ticket-first");
    });

    test("completion before abort retires the listener without native cancellation", async () => {
        const controller = new AbortController();
        mocks.prepareNativeRead.mockResolvedValue({ status: "ok", data: "completed-ticket" });
        mocks.getGames.mockResolvedValue({ status: "ok", data: { data: [], count: 0 } });
        await expect(
            tauri.getGames({ id: { id: "db" }, kind: "database" }, {} as never, {
                signal: controller.signal,
            }),
        ).resolves.toEqual({ data: [], count: 0 });
        controller.abort();
        await Promise.resolve();
        expect(mocks.cancelNativeRead).not.toHaveBeenCalled();
    });

    test("scoresheetRead maps native codes unchanged and rejects with cancelled at all four abort points", async () => {
        const { CoachCommandError } = await import("./coach");
        const input = {
            connection: "conn-1",
            model: "vision-1",
            photos: ["data:image/jpeg;base64,AAAA"],
        };

        // Non-aborted call with { signal } forwards (input, ticket), resolves data, and does not cancel.
        const game = { headers: { white: "A" }, moves: [], stopped: null };
        mocks.prepareNativeRead.mockResolvedValueOnce({ status: "ok", data: "ss-ok" });
        mocks.scoresheetRead.mockResolvedValueOnce({ status: "ok", data: game });
        await expect(
            tauri.scoresheetRead(input, { signal: new AbortController().signal }),
        ).resolves.toEqual(game);
        expect(mocks.scoresheetRead).toHaveBeenCalledWith(input, "ss-ok");
        expect(mocks.cancelNativeRead).not.toHaveBeenCalled();

        // Native error code passes through unchanged as CoachCommandError.
        mocks.prepareNativeRead.mockResolvedValueOnce({ status: "ok", data: "ss-err" });
        mocks.cancelNativeRead.mockResolvedValue({ status: "ok", data: null });
        mocks.scoresheetRead.mockResolvedValueOnce({ status: "error", error: "imagesUnsupported" });
        await expect(
            tauri.scoresheetRead(input, { signal: new AbortController().signal }),
        ).rejects.toSatisfy(
            (err: unknown) => err instanceof CoachCommandError && err.code === "imagesUnsupported",
        );

        // Point 1: aborted before reservation.
        const before = new AbortController();
        before.abort();
        await expect(tauri.scoresheetRead(input, { signal: before.signal })).rejects.toSatisfy(
            (err: unknown) => err instanceof CoachCommandError && err.code === "cancelled",
        );

        // Point 2: aborted during reservation.
        const duringPrep = new AbortController();
        let finishPrep!: (v: unknown) => void;
        mocks.prepareNativeRead.mockReturnValueOnce(
            new Promise((resolve) => {
                finishPrep = resolve;
            }),
        );
        const prepCall = tauri.scoresheetRead(input, { signal: duringPrep.signal });
        duringPrep.abort();
        finishPrep({ status: "ok", data: "ss-prep" });
        await expect(prepCall).rejects.toSatisfy(
            (err: unknown) => err instanceof CoachCommandError && err.code === "cancelled",
        );
        expect(mocks.cancelNativeRead).toHaveBeenCalledWith("ss-prep");

        // Point 3: aborted during native call when native answers with another error after abort.
        const duringNative = new AbortController();
        let finishNative!: (v: unknown) => void;
        mocks.prepareNativeRead.mockResolvedValueOnce({ status: "ok", data: "ss-native" });
        mocks.scoresheetRead.mockReturnValueOnce(
            new Promise((resolve) => {
                finishNative = resolve;
            }),
        );
        const nativeCall = tauri.scoresheetRead(input, { signal: duringNative.signal });
        await vi.waitFor(() => expect(finishNative).toBeTypeOf("function"));
        duringNative.abort();
        finishNative({ status: "error", error: "providerFailure" });
        await expect(nativeCall).rejects.toSatisfy(
            (err: unknown) => err instanceof CoachCommandError && err.code === "cancelled",
        );
        expect(mocks.cancelNativeRead).toHaveBeenCalledWith("ss-native");

        // Point 4: aborted racing a successful native answer.
        const racing = new AbortController();
        let finishRace!: (v: unknown) => void;
        mocks.prepareNativeRead.mockResolvedValueOnce({ status: "ok", data: "ss-race" });
        mocks.scoresheetRead.mockReturnValueOnce(
            new Promise((resolve) => {
                finishRace = resolve;
            }),
        );
        const raceCall = tauri.scoresheetRead(input, { signal: racing.signal });
        await vi.waitFor(() => expect(finishRace).toBeTypeOf("function"));
        racing.abort();
        finishRace({ status: "ok", data: { headers: {}, moves: [], stopped: null } });
        await expect(raceCall).rejects.toSatisfy(
            (err: unknown) => err instanceof CoachCommandError && err.code === "cancelled",
        );
        expect(mocks.cancelNativeRead).toHaveBeenCalledWith("ss-race");
    });

    test("scoresheetReadPhotos forwards ticket, maps photoStorage unchanged, and cancels on abort", async () => {
        const { CoachCommandError } = await import("./coach");
        const ids = ["a".repeat(64)];
        const okResults = [{ status: "ok", dataUrl: "data:image/jpeg;base64,AAAA" }];

        mocks.prepareNativeRead.mockResolvedValueOnce({ status: "ok", data: "photo-read-ok" });
        mocks.scoresheetReadPhotos.mockResolvedValueOnce({ status: "ok", data: okResults });
        await expect(
            tauri.scoresheetReadPhotos(ids, { signal: new AbortController().signal }),
        ).resolves.toEqual(okResults);
        expect(mocks.scoresheetReadPhotos).toHaveBeenCalledWith(ids, "photo-read-ok");
        expect(mocks.cancelNativeRead).not.toHaveBeenCalled();

        mocks.prepareNativeRead.mockResolvedValueOnce({ status: "ok", data: "photo-read-err" });
        mocks.cancelNativeRead.mockResolvedValue({ status: "ok", data: null });
        mocks.scoresheetReadPhotos.mockResolvedValueOnce({
            status: "error",
            error: "photoStorage",
        });
        await expect(
            tauri.scoresheetReadPhotos(ids, { signal: new AbortController().signal }),
        ).rejects.toSatisfy(
            (err: unknown) => err instanceof CoachCommandError && err.code === "photoStorage",
        );

        const controller = new AbortController();
        let finishNative!: (v: unknown) => void;
        mocks.prepareNativeRead.mockResolvedValueOnce({ status: "ok", data: "photo-read-abort" });
        mocks.scoresheetReadPhotos.mockReturnValueOnce(
            new Promise((resolve) => {
                finishNative = resolve;
            }),
        );
        const call = tauri.scoresheetReadPhotos(ids, { signal: controller.signal });
        await vi.waitFor(() => expect(finishNative).toBeTypeOf("function"));
        controller.abort();
        finishNative({ status: "ok", data: okResults });
        await expect(call).rejects.toSatisfy(
            (err: unknown) => err instanceof CoachCommandError && err.code === "cancelled",
        );
        expect(mocks.cancelNativeRead).toHaveBeenCalledWith("photo-read-abort");
    });

    test("generated command errors clean up their claimed reservation", async () => {
        mocks.prepareNativeRead.mockResolvedValue({ status: "ok", data: "failed-ticket" });
        mocks.cancelNativeRead.mockResolvedValue({ status: "ok", data: null });
        mocks.getGames.mockResolvedValue({
            status: "error",
            error: { tag: "backend-error", category: "conflict", message: "claim failed" },
        });
        await expect(
            tauri.getGames({ id: { id: "db" }, kind: "database" }, {} as never, {
                signal: new AbortController().signal,
            }),
        ).rejects.toMatchObject({ details: { category: "validation" } });
        expect(mocks.cancelNativeRead).toHaveBeenCalledWith("failed-ticket");
    });

    test("cleanup rejection preserves the primary error and logs the secondary", async () => {
        mocks.prepareNativeRead.mockResolvedValue({ status: "ok", data: "cleanup-ticket" });
        mocks.cancelNativeRead.mockResolvedValue({ status: "error", error: "cleanup failed" });
        mocks.getGames.mockResolvedValue({ status: "error", error: "primary failed" });
        await expect(
            tauri.getGames({ id: { id: "db" }, kind: "database" }, {} as never, {
                signal: new AbortController().signal,
            }),
        ).rejects.toThrow("primary failed");
        expect(mocks.logError).toHaveBeenCalledOnce();
        expect(mocks.logError.mock.calls[0][0]).toContain("cleanup-ticket");
    });
    test("rejected cleanup logger uses safe fallback without changing the primary error", async () => {
        const fallback = vi.spyOn(console, "error").mockImplementation(() => undefined);
        mocks.prepareNativeRead.mockResolvedValue({ status: "ok", data: "fallback-ticket" });
        mocks.cancelNativeRead.mockResolvedValue({ status: "error", error: "cleanup failed" });
        mocks.logError.mockRejectedValue(new Error("logger failed"));
        mocks.getGames.mockResolvedValue({ status: "error", error: "primary failed" });
        await expect(
            tauri.getGames({ id: { id: "db" }, kind: "database" }, {} as never, {
                signal: new AbortController().signal,
            }),
        ).rejects.toThrow("primary failed");
        expect(fallback).toHaveBeenCalledWith(
            "Native getGames cleanup logging failed (fallback-ticket)",
            expect.objectContaining({ message: "logger failed" }),
        );
        fallback.mockRestore();
    });
    test("returns command payloads instead of generated Result wrappers", async () => {
        mocks.closeSplashscreen.mockResolvedValue({ status: "ok", data: null });
        await expect(tauri.closeSplashscreen()).resolves.toBeNull();
    });

    test("normalizes and redacts generated errors", async () => {
        mocks.closeSplashscreen.mockResolvedValue({
            status: "error",
            error: {
                tag: "backend-error",
                category: "invalid-input",
                message: "Bearer secret-value at /home/user/private.pgn",
            },
        });
        let caught: unknown;
        try {
            await tauri.closeSplashscreen();
        } catch (error) {
            caught = error;
        }
        expect(caught).toBeInstanceOf(TauriCommandError);
        const error = caught as TauriCommandError;
        expect(error.message).not.toContain("secret-value");
        expect(error.message).not.toContain("/home/user");
        expect(error.message).not.toContain("$1");
        expect(error.details).toEqual({
            category: "validation",
            backendCategory: "invalid-input",
            message: "Bearer [redacted] at [path]",
        });
        expect(error.details).toBe(normalizeError(error));
    });

    test("maps a closeSplashscreen platform failure through the typed payload", async () => {
        mocks.closeSplashscreen.mockResolvedValue({
            status: "error",
            error: {
                tag: "backend-error",
                category: "platform",
                message: "platform failure",
            },
        });
        await expect(tauri.closeSplashscreen()).rejects.toMatchObject({
            message: "platform failure",
            details: {
                category: "unexpected",
                backendCategory: "platform",
                message: "platform failure",
            },
        });
    });

    test("redacts an untyped command string error through unwrapCommand", () => {
        let caught: unknown;
        try {
            unwrapCommand({
                status: "error",
                error: "Bearer secret-value at /home/user/private.pgn",
            });
        } catch (error) {
            caught = error;
        }
        expect(caught).toBeInstanceOf(TauriCommandError);
        const error = caught as TauriCommandError;
        expect(error.message).not.toContain("secret-value");
        expect(error.message).not.toContain("/home/user");
        expect(error.message).not.toContain("$1");
    });

    test("maps a generated ErrorPayload through unwrapCommand", () => {
        const result = {
            status: "error" as const,
            error: {
                tag: "backend-error" as const,
                category: "permission" as const,
                message: "denied at /private/secret",
            },
        };
        let caught: unknown;
        try {
            unwrapCommand(result);
        } catch (error) {
            caught = error;
        }
        expect(caught).toBeInstanceOf(TauriCommandError);
        const commandError = caught as TauriCommandError;
        expect(commandError.details).toEqual({
            category: "permission",
            backendCategory: "permission",
            message: "denied at [path]",
        });
        expect(commandError.message).toBe("denied at [path]");
        expect(commandError.message).not.toContain("/private/secret");
    });

    test("rethrows an already-normalised TauriCommandError", async () => {
        const inner = new TauriCommandError("Bearer secret-value at /home/user/private.pgn");
        mocks.closeSplashscreen.mockRejectedValue(inner);
        let caught: unknown;
        try {
            await tauri.closeSplashscreen();
        } catch (error) {
            caught = error;
        }
        expect(caught).toBe(inner);
    });

    test("normalizes game replies and encodes all six expected sessions as safe numbers", async () => {
        for (const command of [
            mocks.getGameState,
            mocks.makeGameMove,
            mocks.takeBackGameMove,
            mocks.resignGame,
        ]) {
            command.mockResolvedValue({ status: "ok", data: wireState });
        }
        mocks.abortGame.mockResolvedValue({ status: "ok", data: null });
        mocks.getGameEngineLogs.mockResolvedValue({ status: "ok", data: [] });

        await expect(tauri.getGameState("game", 1n)).resolves.toMatchObject({
            session: 1n,
            revision: 2n,
        });
        await expect(tauri.makeGameMove("game", 2n, "e2e4", 4)).resolves.toMatchObject({
            session: 1n,
            revision: 2n,
        });
        await expect(tauri.takeBackGameMove("game", 3n)).resolves.toMatchObject({
            session: 1n,
            revision: 2n,
        });
        await expect(tauri.resignGame("game", 4n, "white")).resolves.toMatchObject({
            session: 1n,
            revision: 2n,
        });
        await tauri.abortGame("game", 5n);
        await tauri.getGameEngineLogs("game", 6n, "black");
        expect(mocks.getGameState).toHaveBeenCalledWith("game", 1);
        expect(mocks.makeGameMove).toHaveBeenCalledWith("game", 2, "e2e4", 4);
        expect(mocks.takeBackGameMove).toHaveBeenCalledWith("game", 3);
        expect(mocks.resignGame).toHaveBeenCalledWith("game", 4, "white");
        expect(mocks.abortGame).toHaveBeenCalledWith("game", 5);
        expect(mocks.getGameEngineLogs).toHaveBeenCalledWith("game", 6, "black");
        expect(() => JSON.stringify(mocks.abortGame.mock.calls.at(-1))).not.toThrow();
    });

    test("start uses numeric config unchanged and unrelated commands remain untouched", async () => {
        mocks.startGame.mockResolvedValue({ status: "ok", data: wireState });
        mocks.closeSplashscreen.mockResolvedValue({ status: "ok", data: null });
        const config = {
            white: { type: "human" as const, name: "White" },
            black: { type: "human" as const, name: "Black" },
            whiteTimeControl: { initialTime: 60_000, increment: 1_000 },
            blackTimeControl: { initialTime: 60_000, increment: 1_000 },
            initialFen: null,
            initialMoves: [],
            openingBook: { book: { id: { id: "book" }, kind: "openingBook" as const }, maxPly: 24 },
        };
        await expect(tauri.startGame("game", config)).resolves.toMatchObject({
            session: 1n,
            revision: 2n,
        });
        expect(mocks.startGame).toHaveBeenCalledWith("game", config);
        expect(() => JSON.stringify(mocks.startGame.mock.calls[0])).not.toThrow();
        await tauri.closeSplashscreen();
        expect(mocks.closeSplashscreen).toHaveBeenCalledWith();
    });

    test("drops malformed game events and reports the original envelope once", async () => {
        const cases = [
            ["clockUpdate", "clockUpdateEvent", { ...wireState, session: -1 }],
            ["gameMove", "gameMoveEvent", { ...wireState, session: Number.MAX_SAFE_INTEGER + 1 }],
            ["gameOver", "gameOverEvent", { ...wireState, revision: "bad" }],
        ] as const;
        for (const [subscription, eventName, payload] of cases) {
            const callback = vi.fn();
            const onError = vi.fn();
            await tauriSubscriptions[subscription](callback, onError);
            const envelope = { payload, id: 9 };
            mocks.listeners.get(eventName)?.(envelope);
            expect(callback).not.toHaveBeenCalled();
            expect(onError).toHaveBeenCalledOnce();
            expect(onError.mock.calls[0][1]).toBe(envelope);
        }
    });
});
