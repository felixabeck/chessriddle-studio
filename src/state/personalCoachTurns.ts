import type {
    RepertoireFileInput,
    CoachChangeRecord,
    PersonalBoardInput,
    PersonalEngineInput,
    PersonalLookupInput,
    PersonalOverviewInput,
    PersonalPageKind,
    PersonalTurnEvent,
    PersonalTurnInput,
    PersonalTurnUpdate,
    PersonalTurnWork,
    ReviewSourceInput,
} from "@/bindings";
import { stoppedSegments } from "@/components/assistant/personalCoachMarks";
import { coachNotebookRevisionAtom } from "@/components/coach/coachPageState";
import { coachErrorCode, notebookErrorCode } from "@/platform/coach";
import { normalizeError, warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { type GamesDigestLoadResult, loadGamesDigest } from "@/utils/coach/gamesDigest";
import { loadTurnDatabases } from "@/utils/coach/lookupDatabases";
import { buildCoachOverview, coachRepertoireFiles } from "@/utils/coach/personalToolHandlers";
import { REVIEW_RULES_VERSION } from "@/utils/gameReview";
import { charCount } from "@/utils/coach/charCount";
import {
    type AiTurnReservation,
    type Atoms,
    createAiTurnController,
    MAX_CHAT_PICTURES,
    NATIVE_READ_RESERVATION,
    nextAsked,
    startNextRound,
} from "./aiTurnController";
import {
    coachConnectionsAtom,
    type CoachSelection,
    coachSelectionAtom,
    effectiveCoachConnection,
    MAX_QUESTION_CHARS,
} from "./coach";
import { coachWritesAtom } from "./atoms/coachWrites";
import { fileWorkspaceAtom } from "./atoms/directories";
import { closingTabsAtom, tabsAtom } from "./atoms/tabs";
import { readPageContext } from "./pageContext";
import { servePersonalTools } from "./personalToolOwner";
import type { PersonalBoardSend } from "./personalCoachBoard";
import { turnEngine } from "./turnEngine";
import { getCachedTreeStore } from "./store/tree";
import {
    boundPersonalConversation,
    type PersonalAnswerChangesState,
    type PersonalCoachSetupCheckState,
    type PersonalAnswerMessage,
    type PersonalBoardAnswerFields,
    personalCoachNoticeAcceptedAtom,
    type PersonalConversation,
    personalConversationAtom,
    personalDraftAtom,
    personalHistory,
    personalReturnedPicturesAtom,
    type PersonalRunningTurn,
    personalRunningTurnAtom,
    personalSetupCheckAtom,
    personalWaitingQuestionAtom,
} from "./personalCoach";
import { earlierFeedback } from "./personalFeedback";

type TerminalUpdate = Extract<PersonalTurnUpdate, { type: "completed" | "cancelled" | "failed" }>;

export type PersonalSendRequest = {
    question: string;
    /** The question's pictures (JPEG data URLs), sent with it once. */
    pictures?: string[];
    connection: string;
    model: string;
    /** `null` sends no effort: the provider's default applies. */
    effort: string | null;
    language: string;
    page: PersonalPageKind;
    /**
     * Present only when the question is sent from the Coach in a board panel (step 4, K1): the
     * turn then carries the board part and holds the tab's analysis reservation.
     */
    board?: PersonalBoardSend;
    /** The piece of work the first message begins (step 4, K5); practice feedback may begin at the board. */
    work?: PersonalTurnWork;
    /** A pattern review's games packet, already read; it is sent in place of the digest. */
    gamesPacket?: string;
    /** The stored practice session a `practiceFeedback` turn is about (f-20261212-03). */
    practiceSession?: string;
    /**
     * What the open page showed when a question that waited was asked; `null` when it showed
     * nothing. Absent for a question sent at once, whose page is read as the turn starts.
     */
    pageText?: string | null;
    /** When a question that waited was asked (`nextAsked`); the transcript showed it then. */
    asked?: number;
    /** Optional date injection for deterministic tests. */
    now?: Date;
};

/** Whether the tab of a board part began to close or its tree store was retired (K1). */
export function personalBoardAbandoned(atoms: Atoms, board: PersonalBoardSend): boolean {
    return (
        atoms.get(closingTabsAtom).has(board.tab) || getCachedTreeStore(board.tab) !== board.tree
    );
}

function analysisReservation(tab: string): AiTurnReservation {
    return {
        prepare: () => tauri.prepareAnalysis(tab),
        cancel: (ticket) => tauri.cancelAnalysis(ticket),
    };
}

function isTerminalUpdate(update: PersonalTurnUpdate): update is TerminalUpdate {
    return update.type === "completed" || update.type === "cancelled" || update.type === "failed";
}

/** The board a question was asked at, as its answer keeps it. */
function askedBoard(board: NonNullable<PersonalSendRequest["board"]>): PersonalBoardAnswerFields {
    return {
        fen: board.fen,
        path: board.path,
        tab: board.tab,
        ...(board.origin ? { origin: board.origin } : {}),
    };
}

/** What an answer that ended early keeps of its resolved marks, with the board they are from. */
function stoppedParts(
    text: string,
    turn: PersonalRunningTurn | null,
): Pick<PersonalAnswerMessage, "segments" | "board"> {
    const segments = stoppedSegments(text, turn?.marks);
    return segments ? { segments, ...(turn?.board ? { board: turn.board } : {}) } : {};
}

function answerOf(
    update: TerminalUpdate,
    request: PersonalSendRequest,
    turn: PersonalRunningTurn | null,
): Omit<PersonalAnswerMessage, "id"> {
    const base = {
        role: "assistant" as const,
        text: update.text,
    };
    if (update.type === "completed") {
        const board =
            update.board && request.board
                ? {
                      ...(update.board.failedLines > 0
                          ? { failedLines: update.board.failedLines }
                          : {}),
                      ...askedBoard(request.board),
                      ...(update.board.game ? { game: update.board.game } : {}),
                  }
                : undefined;
        return {
            ...base,
            state: "completed",
            segments: update.segments,
            ...(update.planProposal ? { planProposal: update.planProposal } : {}),
            ...(board ? { board } : {}),
            ...(update.tasksProposal ? { tasksProposal: update.tasksProposal } : {}),
            ...(update.feedback ? { feedback: update.feedback } : {}),
        };
    }
    if (update.type === "cancelled") {
        return { ...base, state: "cancelled", ...stoppedParts(update.text, turn) };
    }
    return {
        ...base,
        state: "failed",
        error: update.error,
        model: request.model,
        ...stoppedParts(update.text, turn),
    };
}

type PersonalTurnPrepared = {
    digest: GamesDigestLoadResult | { kind: "packet"; text: string };
    pageText: string | undefined;
    /** The board part, or `null` when the turn must not start (its tab began to close). */
    board?: PersonalBoardInput | null;
    /** The databases the Coach may look up (step 18, E). */
    lookup?: PersonalLookupInput;
    /** The repertoire and practice overview (step 18, C). */
    overview?: PersonalOverviewInput;
    /** The ready review sources a note the Coach writes reads its game from (area 1). */
    reviewSources?: ReviewSourceInput[];
    /** The player's repertoire files, which the Coach reads and adds to (d-20261220-20). */
    repertoireFiles?: RepertoireFileInput[];
    /** The Coach's engine, for a question without a board part. */
    engine?: PersonalEngineInput;
};

let nextChangeRequestToken = 0;
const messageChangeTokens = new Map<string, number>();
let nextSetupCheckToken = 0;

/** Whether the setup check holds an answer that stays while the check repeats (step 10, U4). */
function isSettledSetupCheck(state: PersonalCoachSetupCheckState): boolean {
    return state.status === "needsSetup" || state.status === "hasNotes";
}

/**
 * Checks whether the Coach has any non-archived Coach's note in the notebook (C6).
 * Carries a monotonic token so a late answer or error of an older check changes nothing.
 * A settled answer (`needsSetup`, `hasNotes`) stays while the check repeats, so the start card
 * does not flash; from any other state the check shows `"checking"` (step 10, U4). A cancelled
 * check keeps a settled answer and turns any other state into `"idle"` (shows nothing and offers
 * no setup), so no check ends stuck in `"checking"`; any other error records
 * `{ status: "error", code }`, also over a settled answer.
 */
export async function checkPersonalCoachSetup(atoms: Atoms): Promise<void> {
    const token = ++nextSetupCheckToken;
    if (!isSettledSetupCheck(atoms.get(personalSetupCheckAtom))) {
        atoms.set(personalSetupCheckAtom, { status: "checking" });
    }
    try {
        const result = await tauri.notebookListEntries({
            kind: "coachNote",
            includeArchived: false,
            search: null,
            limit: 1,
            offset: 0,
        });
        if (token !== nextSetupCheckToken) return;
        atoms.set(
            personalSetupCheckAtom,
            result.total === 0 ? { status: "needsSetup" } : { status: "hasNotes" },
        );
    } catch (cause) {
        if (token !== nextSetupCheckToken) return;
        const code = notebookErrorCode(cause);
        if (code === "cancelled") {
            if (!isSettledSetupCheck(atoms.get(personalSetupCheckAtom))) {
                atoms.set(personalSetupCheckAtom, { status: "idle" });
            }
            return;
        }
        atoms.set(personalSetupCheckAtom, { status: "error", code });
    }
}

function updateAnswerMessage(
    atoms: Atoms,
    messageId: string,
    updater: (message: PersonalAnswerMessage) => PersonalAnswerMessage,
): boolean {
    const conversation = atoms.get(personalConversationAtom);
    const index = conversation.messages.findIndex(
        (message): message is PersonalAnswerMessage =>
            message.id === messageId && message.role === "assistant",
    );
    if (index === -1) return false;
    const current = conversation.messages[index] as PersonalAnswerMessage;
    const updated = updater(current);
    const messages = conversation.messages.slice();
    messages[index] = updated;
    atoms.set(personalConversationAtom, { ...conversation, messages });
    return true;
}

/** Whether an already read list holds the same changes with the same undone state. */
function sameUndoneState(
    previous: PersonalAnswerChangesState | undefined,
    next: readonly CoachChangeRecord[],
): boolean {
    if (previous?.status !== "loaded" || previous.changes.length !== next.length) return false;
    return previous.changes.every(
        (change, index) => change.id === next[index].id && change.undone === next[index].undone,
    );
}

/**
 * Loads (or retries loading) the Coach's notebook changes for one answer message (C5).
 * Belongs to `messageId`: puts its result under that message while it is still in the
 * conversation, drops it if the message is gone, and lets a newer request for the same message
 * replace an older one. Both failed and cancelled store reads end in `status: "failed"`.
 */
export async function loadPersonalTurnChanges(
    atoms: Atoms,
    messageId: string,
    turnId: string,
): Promise<void> {
    const token = ++nextChangeRequestToken;
    messageChangeTokens.set(messageId, token);

    const present = updateAnswerMessage(atoms, messageId, (message) => ({
        ...message,
        turnId,
        changes: message.changes?.status === "loaded" ? message.changes : { status: "loading" },
    }));
    if (!present) {
        if (messageChangeTokens.get(messageId) === token) {
            messageChangeTokens.delete(messageId);
        }
        return;
    }

    let nextChanges: PersonalAnswerChangesState;
    try {
        const changes = await tauri.notebookListCoachChanges(turnId);
        nextChanges = { status: "loaded", changes };
    } catch (cause) {
        // C5: Both failed and cancelled requests show the retry line, never an empty list.
        warnSafely(
            `Personal Coach: failed to load changes for turn ${turnId} (${notebookErrorCode(cause)})`,
        );
        nextChanges = { status: "failed" };
    }

    if (messageChangeTokens.get(messageId) !== token) return;
    messageChangeTokens.delete(messageId);
    let previous: PersonalAnswerChangesState | undefined;
    const updated = updateAnswerMessage(atoms, messageId, (message) => {
        previous = message.changes;
        return { ...message, turnId, changes: nextChanges };
    });
    // The Coach page reads the notebook again when this list is new or its undone state moved.
    if (
        updated &&
        nextChanges.status === "loaded" &&
        nextChanges.changes.length > 0 &&
        !sameUndoneState(previous, nextChanges.changes)
    ) {
        atoms.set(coachNotebookRevisionAtom, (n) => n + 1);
    }
}

/**
 * Reads the change lists of the conversation's answers again: a turn (area 1) or the player may
 * have undone some of them. Only answers whose list was already read are asked; each reload belongs
 * to its message like every other one, and a list whose undone state changed bumps the notebook
 * revision so the Coach page shows the restored notes.
 */
function reloadTurnChanges(atoms: Atoms, exceptMessageId?: string): void {
    for (const message of atoms.get(personalConversationAtom).messages) {
        if (
            message.role === "assistant" &&
            message.id !== exceptMessageId &&
            message.turnId &&
            message.changes?.status === "loaded" &&
            message.changes.changes.length > 0
        ) {
            void loadPersonalTurnChanges(atoms, message.id, message.turnId);
        }
    }
}

/**
 * The player undid changes of the Coach, under an answer or on the Coach page. What one undo does
 * to other changes is only known by reading them again, so every list on show follows it: the
 * page's through the notebook revision, and those under the conversation's answers.
 */
export function refreshAfterCoachUndo(atoms: Atoms): void {
    atoms.set(coachNotebookRevisionAtom, (n) => n + 1);
    reloadTurnChanges(atoms);
    void checkPersonalCoachSetup(atoms);
}

const controller = createAiTurnController<
    PersonalSendRequest,
    PersonalTurnPrepared,
    PersonalAnswerMessage,
    PersonalRunningTurn,
    PersonalTurnUpdate,
    TerminalUpdate
>({
    label: "Personal Coach",
    conversationAtom: personalConversationAtom,
    runningTurnAtom: personalRunningTurnAtom,
    boundConversation: boundPersonalConversation,
    createRunningTurn: ({ question, board }) => ({
        question,
        ...(board ? { board: askedBoard(board) } : {}),
        text: "",
        activity: null,
        stopping: false,
        orphaned: false,
    }),
    // Never start a personal turn if acceptance for this connection was revoked during a wait, nor
    // one whose board tab began to close or whose tree store was retired (K1): a turn reserved
    // after the close ended the tab's engines would run with nobody left to stop it.
    checkCanProceed: (atoms, request) =>
        atoms.get(personalCoachNoticeAcceptedAtom).includes(request.connection) &&
        !(request.board && personalBoardAbandoned(atoms, request.board)),
    reservationOf: (request) =>
        request.board ? analysisReservation(request.board.tab) : NATIVE_READ_RESERVATION,
    prepare: async (atoms, request) => {
        // C3b / C5: the open page's context belongs to the moment of asking. A question that waited
        // brings it; for any other it is read here, once and before any async wait, so a later page
        // change cannot alter this turn.
        const pageText =
            request.pageText === undefined
                ? readPageContext(request.page)
                : (request.pageText ?? undefined);
        let board: PersonalBoardInput | null | undefined;
        if (request.board) {
            const boardSend = request.board;
            const { buildPersonalBoardInput } = await import("./personalCoachBoard");
            board =
                boardSend.prepared ??
                (await buildPersonalBoardInput(boardSend, () =>
                    personalBoardAbandoned(atoms, boardSend),
                ));
            if (board === null || personalBoardAbandoned(atoms, boardSend))
                return { digest: { kind: "cancelled" }, pageText, board };
        }
        // A pattern review's packet was read before its start question; it replaces the digest.
        const [digest, { lookup, reviewSources }, overview, repertoireFiles, engine] =
            await Promise.all([
                request.gamesPacket !== undefined
                    ? { kind: "packet" as const, text: request.gamesPacket }
                    : loadGamesDigest(request.now),
                loadTurnDatabases(atoms),
                buildCoachOverview(atoms.get(fileWorkspaceAtom)).catch(
                    (): PersonalOverviewInput => ({ kind: "unavailable", reason: "repertoire" }),
                ),
                // Without the list the Coach reads and adds to no repertoire file.
                coachRepertoireFiles(atoms.get(fileWorkspaceAtom)).catch(
                    (cause: unknown): RepertoireFileInput[] => {
                        warnSafely(
                            `personal Coach: the repertoire files could not be read: ${normalizeError(cause).message}`,
                        );
                        return [];
                    },
                ),
                board ? undefined : turnEngine(atoms),
            ]);
        // Read last, when the turn is about to start: the stored game behind the board while its
        // tab still shows the asked game unchanged (area 2).
        const { boardStoredGame } = await import("./coachGameTabs");
        const storedGame =
            board && request.board
                ? await boardStoredGame(atoms.get(tabsAtom), request.board)
                : undefined;
        return {
            digest,
            pageText,
            board: board && storedGame ? { ...board, storedGame } : board,
            lookup,
            overview,
            reviewSources,
            repertoireFiles,
            engine,
        };
    },
    isPrepareCancelled: (prepared) =>
        prepared.digest.kind === "cancelled" || prepared.board === null,
    invokeCommand: (atoms, { turnId, ticket, request, prepared }) => {
        const digest =
            prepared.digest.kind === "cancelled"
                ? { kind: "unavailable" as const }
                : prepared.digest;
        const conversation = atoms.get(personalConversationAtom);
        const feedback = earlierFeedback(conversation);
        const input: PersonalTurnInput = {
            connection: request.connection,
            // The native side keys the conversation's transcript and cache key by this id (step 7).
            conversation: conversation.id,
            model: request.model,
            effort: request.effort ?? undefined,
            history: personalHistory(conversation),
            question: request.question,
            ...(request.pictures?.length ? { pictures: request.pictures } : {}),
            language: request.language,
            digest,
            page: request.page,
            pageText: prepared.pageText,
            ...(prepared.board ? { board: prepared.board } : {}),
            ...(prepared.engine ? { engine: prepared.engine } : {}),
            ...(request.work ? { work: request.work } : {}),
            ...(request.practiceSession ? { practiceSession: request.practiceSession } : {}),
            // The games the Coach's look-ups see are reviewed under this version (step 4b, D11).
            rulesVersion: REVIEW_RULES_VERSION,
            ...(prepared.lookup ? { lookup: prepared.lookup } : {}),
            ...(prepared.overview ? { overview: prepared.overview } : {}),
            // Read when the turn starts: the native side offers game-note writing only when on.
            writesGameNotes: atoms.get(coachWritesAtom).gameNotes,
            // The games open with unsaved changes are asked for right before each write
            // (`busyGames` in `personalToolHandlers.ts`), as the player edits on meanwhile.
            writesGameComments: atoms.get(coachWritesAtom).gameComments,
            // Area 3: the plan, the calendar, the training log, reviews and material details.
            writesTraining: atoms.get(coachWritesAtom).training,
            ...(prepared.repertoireFiles?.length
                ? { repertoireFiles: prepared.repertoireFiles }
                : {}),
            ...(prepared.reviewSources?.length ? { reviewSources: prepared.reviewSources } : {}),
            ...(feedback.length > 0 ? { feedback } : {}),
        };
        // The window serves the repertoire, preparation and practice tools of this turn; the
        // subscription starts before the turn and ends with it, whatever ends it (step 18, G).
        return servePersonalTools(atoms, turnId).then((tools) =>
            (tauri.personalTurn(turnId, ticket, input) as Promise<TerminalUpdate>).finally(
                tools.stop,
            ),
        );
    },
    isTerminalUpdate,
    applyRunningEvent: (turn, update) => {
        switch (update.type) {
            case "text":
                return { ...turn, text: turn.text + update.delta, activity: null };
            case "marks":
                return {
                    ...turn,
                    marks: new Map([
                        ...(turn.marks ?? []),
                        ...update.marks.map(({ written, segment }) => [written, segment] as const),
                    ]),
                };
            case "boardGame":
                return turn.board ? { ...turn, board: { ...turn.board, game: update.game } } : turn;
            case "reset":
                return startNextRound(turn);
            case "activity":
                return {
                    ...turn,
                    activity: {
                        source: update.source,
                        text: update.text ?? null,
                        ...(update.line ? { line: update.line } : {}),
                        ...(update.startHalfMoves != null
                            ? { startHalfMoves: update.startHalfMoves }
                            : {}),
                        ...(update.beforeMove ? { beforeMove: update.beforeMove } : {}),
                    },
                };
        }
    },
    answerOf,
    // A left conversation is saved and can be opened again; its turn id finds the turn's changes.
    leftAnswerOf: (turn, turnId) => ({
        role: "assistant",
        text: turn.text,
        state: "cancelled",
        turnId,
        ...stoppedParts(turn.text, turn),
    }),
    cancelledUpdate: (text) => ({ type: "cancelled", text }),
    busyUpdate: () => ({ type: "failed", error: "busy", text: "" }),
    // C5: A rejected command keeps streamed text; cancelled if stop/new conversation or, for a
    // board part, when its tab began to close or its store was retired (K1), else failed.
    onCommandReject: ({ atoms, cause, streamedText, stopRequested, orphaned, request }) =>
        stopRequested ||
        orphaned ||
        (request.board !== undefined && personalBoardAbandoned(atoms, request.board))
            ? { type: "cancelled", text: streamedText }
            : { type: "failed", error: coachErrorCode(cause), text: streamedText },
    // C5 / C6: Ask the notebook change log for the answer's changes, and always re-check setup
    // status when the command settles (even if orphaned, since an in-flight turn may have written a
    // note). An orphaned turn's answer is there only when its conversation was opened again.
    onCommandSettled: (atoms, { turnId, answer }) => {
        void loadPersonalTurnChanges(atoms, answer.id, turnId);
        // The Coach can undo an earlier answer's changes (area 1): their lists are read again, and
        // the Coach page reads the notebook again, since the undone answer may be one this window
        // no longer shows (an earlier conversation or before a restart).
        reloadTurnChanges(atoms, answer.id);
        atoms.set(coachNotebookRevisionAtom, (n) => n + 1);
        void checkPersonalCoachSetup(atoms);
    },
});

/**
 * Starts one personal Coach turn for this window. Returns immediately if a turn is already running.
 * Loads the games digest, reserves a window-owned native read ticket and checks acceptance after
 * every wait. When the turn has settled, a question that waited for it goes out or comes back
 * (`settleWaitingQuestion`).
 */
export async function sendPersonalCoachMessage(
    atoms: Atoms,
    request: PersonalSendRequest,
): Promise<void> {
    const outcome = await controller.send(atoms, request);
    // Refused because another turn runs: a waiting question waits for that one.
    if (outcome === null) return;
    settleWaitingQuestion(atoms, outcome.appended && outcome.answer.state !== "failed");
}

/** Two questions as one, a blank line between them; one of pictures alone adds no words. */
function joinedQuestion(first: string, second: string): string {
    if (first.trim() === "") return second;
    return second.trim() === "" ? first : `${first}\n\n${second}`;
}

/** Why a question could not be added to the waiting one. */
export type WaitingQuestionRefusal = "tooLong" | "tooManyPictures";

/**
 * Lets `request` wait for the running answer (2026-12-10). A question already waiting takes this
 * one after a blank line, with its pictures; the newest request's page and board go out. The page is
 * read now, because the player may leave it while the question waits. The model is the one chosen
 * when the question goes out (`retargetWaitingQuestion`).
 * Refused, and nothing changes, when the joined question would be longer than a question may be
 * or carry more pictures than one may. With no turn running any more it is sent at once.
 */
export function addWaitingQuestion(
    atoms: Atoms,
    request: PersonalSendRequest,
): WaitingQuestionRefusal | null {
    const running = atoms.get(personalRunningTurnAtom);
    const waiting = atoms.get(personalWaitingQuestionAtom);
    const question = waiting
        ? joinedQuestion(waiting.request.question, request.question)
        : request.question;
    const pictures = [...(waiting?.request.pictures ?? []), ...(request.pictures ?? [])];
    if (charCount(question.trim()) > MAX_QUESTION_CHARS) return "tooLong";
    if (pictures.length > MAX_CHAT_PICTURES) return "tooManyPictures";
    const joined: PersonalSendRequest = {
        ...request,
        question,
        pictures,
        pageText: readPageContext(request.page) ?? null,
        asked: nextAsked(),
    };
    if (pictures.length === 0) delete joined.pictures;
    // The answer ended before the question arrived: nothing to wait for, it goes out now.
    if (controller.activeTurnCount() === 0) {
        atoms.set(personalWaitingQuestionAtom, null);
        void sendPersonalCoachMessage(atoms, joined);
        return null;
    }
    atoms.set(personalWaitingQuestionAtom, {
        request: joined,
        selection: atoms.get(coachSelectionAtom),
        afterOrphan: waiting ? waiting.afterOrphan : (running?.orphaned ?? false),
    });
    return null;
}

/** Whether two choices are the same; another window's arrives as a new object. */
function sameSelection(a: CoachSelection, b: CoachSelection): boolean {
    return a.connection === b.connection && a.model === b.model && a.effort === b.effort;
}

/**
 * Points the waiting question at `target`, the model the panel shows for the stored choice
 * `selection`, when that is another one than at the moment of asking. The target is compared too: a
 * sole connection is used without being chosen, so replacing it leaves the choice as it was. The
 * caller has checked that `target` is there and that its connection accepted the notice.
 */
export function retargetWaitingQuestion(
    atoms: Atoms,
    selection: CoachSelection,
    target: Pick<PersonalSendRequest, "connection" | "model" | "effort">,
): void {
    const waiting = atoms.get(personalWaitingQuestionAtom);
    if (!waiting) return;
    if (sameSelection(waiting.selection, selection) && sameSelection(waiting.request, target)) {
        return;
    }
    atoms.set(personalWaitingQuestionAtom, {
        ...waiting,
        request: { ...waiting.request, ...target },
        selection,
    });
}

/** Takes the waiting question out of the line, for the composer to edit or to drop. */
export function takeWaitingQuestion(atoms: Atoms): PersonalSendRequest | null {
    const waiting = atoms.get(personalWaitingQuestionAtom);
    if (!waiting) return null;
    atoms.set(personalWaitingQuestionAtom, null);
    return waiting.request;
}

/**
 * Gives the waiting question back to the composer, to edit (↑, its pencil) or because it will not
 * go out: its text before whatever the draft holds, its pictures to the composer's own
 * (`personalReturnedPicturesAtom`). Returns whether a question was waiting.
 */
export function returnWaitingQuestion(atoms: Atoms): boolean {
    const request = takeWaitingQuestion(atoms);
    if (!request) return false;
    atoms.set(personalDraftAtom, (draft) => joinedQuestion(request.question, draft));
    // Also without pictures: the composer then knows a waiting question came back.
    const pictures = request.pictures ?? [];
    atoms.set(personalReturnedPicturesAtom, (current) => [...(current ?? []), ...pictures]);
    return true;
}

/**
 * The running turn is over: a waiting question goes out when the answer was completed or stopped in
 * its conversation, or when it was sent after that turn was orphaned; otherwise it goes back to the
 * composer. A turn that began meanwhile (a start request) keeps it waiting for that one.
 */
function settleWaitingQuestion(atoms: Atoms, answeredOrStopped: boolean): void {
    const waiting = atoms.get(personalWaitingQuestionAtom);
    if (!waiting) return;
    if (controller.activeTurnCount() > 0) return;
    // It would not start: the player turned the Coach off for its connection meanwhile, or the
    // board tab it was asked from began to close. It goes back instead of ending as cancelled.
    // Nor does it go to a model the player has left: a choice no panel could follow
    // (`retargetWaitingQuestion`: its models still load, its notice is not accepted, no panel is open)
    // gives it back as well. So does an unchanged choice that no longer means its connection: that
    // one was removed or needs a sign-in, or a second one makes the player choose.
    const { request } = waiting;
    const selection = atoms.get(coachSelectionAtom);
    const connections = atoms.get(coachConnectionsAtom);
    const cannotStart =
        !sameSelection(waiting.selection, selection) ||
        (connections.status === "ready" &&
            effectiveCoachConnection(selection.connection, connections.connections)?.handle !==
                request.connection) ||
        !atoms.get(personalCoachNoticeAcceptedAtom).includes(request.connection) ||
        (request.board !== undefined && personalBoardAbandoned(atoms, request.board));
    if ((!answeredOrStopped && !waiting.afterOrphan) || cannotStart) {
        returnWaitingQuestion(atoms);
        return;
    }
    atoms.set(personalWaitingQuestionAtom, null);
    void sendPersonalCoachMessage(atoms, waiting.request);
}

/** Routes one personal Coach turn event. Only text, reset and activity updates are applied. */
export function applyPersonalTurnEvent(atoms: Atoms, event: PersonalTurnEvent): void {
    controller.applyEvent(atoms, event.turn, event.update);
}

/**
 * Asks the running personal Coach turn to stop via its reservation ticket. A question that waits
 * for it goes out as soon as it has stopped (`settleWaitingQuestion`), so this also is "Send now".
 */
export function stopPersonalCoachTurn(atoms: Atoms): void {
    controller.stop(atoms);
}

/**
 * Starts a fresh personal Coach conversation. Any running turn is stopped and orphaned; its question
 * and the text so far stay in the conversation left behind, which the saver stores.
 */
export function startNewPersonalConversation(atoms: Atoms): void {
    messageChangeTokens.clear();
    // A question waiting in the old conversation goes back to the composer, not into the new one.
    returnWaitingQuestion(atoms);
    controller.startNewConversation(atoms);
    void checkPersonalCoachSetup(atoms);
}

/**
 * The window's conversation with the running question and the text so far, as it would stay behind
 * if it were left now; `null` when no turn runs in it.
 */
export function personalConversationIfLeft(atoms: Atoms): PersonalConversation | null {
    return controller.conversationIfLeft(atoms);
}

/** Test seam: whether a personal Coach turn is currently active. */
export function activePersonalTurnCount(): number {
    return controller.activeTurnCount();
}

/** Test seam: clears any in-flight turn reference between unit tests. */
export function resetPersonalTurnForTests(): void {
    messageChangeTokens.clear();
    nextSetupCheckToken += 1;
    controller.resetForTests();
}
