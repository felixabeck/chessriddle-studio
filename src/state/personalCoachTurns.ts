import type {
    PersonalPageKind,
    PersonalTurnEvent,
    PersonalTurnInput,
    PersonalTurnUpdate,
} from "@/bindings";
import { coachErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { type GamesDigestLoadResult, loadGamesDigest } from "@/utils/coach/gamesDigest";
import { type Atoms, createAiTurnController } from "./aiTurnController";
import { readPageContext } from "./pageContext";
import {
    boundPersonalConversation,
    type PersonalAnswerMessage,
    personalCoachNoticeAcceptedAtom,
    personalConversationAtom,
    personalHistory,
    type PersonalRunningTurn,
    personalRunningTurnAtom,
} from "./personalCoach";

type TerminalUpdate = Extract<PersonalTurnUpdate, { type: "completed" | "cancelled" | "failed" }>;

export type PersonalSendRequest = {
    question: string;
    connection: string;
    model: string;
    /** `null` sends no effort: the provider's default applies. */
    effort: string | null;
    language: string;
    page: PersonalPageKind;
    /** Optional date injection for deterministic tests. */
    now?: Date;
};

function isTerminalUpdate(update: PersonalTurnUpdate): update is TerminalUpdate {
    return update.type === "completed" || update.type === "cancelled" || update.type === "failed";
}

function answerOf(update: TerminalUpdate): PersonalAnswerMessage {
    const base = {
        id: crypto.randomUUID(),
        role: "assistant" as const,
        text: update.text,
    };
    if (update.type === "completed") {
        return { ...base, state: "completed" };
    }
    if (update.type === "cancelled") {
        return { ...base, state: "cancelled" };
    }
    return { ...base, state: "failed", error: update.error };
}

type PersonalTurnPrepared = {
    digest: GamesDigestLoadResult;
    pageText: string | undefined;
};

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
    createRunningTurn: (question) => ({
        question,
        text: "",
        activity: null,
        stopping: false,
        orphaned: false,
    }),
    // Never start a personal turn if acceptance for this connection was revoked during a wait.
    checkCanProceed: (atoms, request) =>
        atoms.get(personalCoachNoticeAcceptedAtom).includes(request.connection),
    prepare: async (_atoms, request) => {
        // C3b / C5: capture the open page's context once when the question is sent, before any
        // async wait, so a later page change cannot alter this turn.
        const pageText = readPageContext(request.page);
        const digest = await loadGamesDigest(request.now);
        return { digest, pageText };
    },
    isPrepareCancelled: (prepared) => prepared.digest.kind === "cancelled",
    invokeCommand: (atoms, { turnId, ticket, request, prepared }) => {
        const digest =
            prepared.digest.kind === "cancelled"
                ? { kind: "unavailable" as const }
                : prepared.digest;
        const input: PersonalTurnInput = {
            connection: request.connection,
            model: request.model,
            effort: request.effort ?? undefined,
            history: personalHistory(atoms.get(personalConversationAtom)),
            question: request.question,
            language: request.language,
            digest,
            page: request.page,
            pageText: prepared.pageText,
        };
        return tauri.personalTurn(turnId, ticket, input) as Promise<TerminalUpdate>;
    },
    // C5: A personal turn ends ONLY when the command settles; terminal events end nothing.
    endOnTerminalEvent: false,
    isTerminalUpdate,
    applyRunningEvent: (turn, update) => {
        switch (update.type) {
            case "text":
                return { ...turn, text: turn.text + update.delta, activity: null };
            case "reset":
                return { ...turn, text: "" };
            case "activity":
                return {
                    ...turn,
                    activity: { source: update.source, text: update.text ?? null },
                };
        }
    },
    answerOf,
    cancelledUpdate: (text) => ({ type: "cancelled", text }),
    busyUpdate: () => ({ type: "failed", error: "busy", text: "" }),
    // C5: A rejected command keeps streamed text; cancelled if stop/new conversation, else failed.
    onCommandReject: ({ cause, streamedText, stopRequested, orphaned }) =>
        stopRequested || orphaned
            ? { type: "cancelled", text: streamedText }
            : { type: "failed", error: coachErrorCode(cause), text: streamedText },
});

/**
 * Starts one personal Coach turn for this window. Returns immediately if a turn is already running.
 * Loads the games digest, reserves a window-owned native read ticket, checks acceptance after
 * every wait, and keeps the composer held until `personal_turn` settles.
 */
export function sendPersonalCoachMessage(
    atoms: Atoms,
    request: PersonalSendRequest,
): Promise<void> {
    return controller.send(atoms, request);
}

/** Routes one personal Coach turn event. Only text, reset and activity updates are applied. */
export function applyPersonalTurnEvent(atoms: Atoms, event: PersonalTurnEvent): void {
    controller.applyEvent(atoms, event.turn, event.update);
}

/** Asks the running personal Coach turn to stop via its reservation ticket. */
export function stopPersonalCoachTurn(atoms: Atoms): void {
    controller.stop(atoms);
}

/** Starts a fresh personal Coach conversation. Any running turn is stopped and orphaned. */
export function startNewPersonalConversation(atoms: Atoms): void {
    controller.startNewConversation(atoms);
}

/** Test seam: whether a personal Coach turn is currently active. */
export function activePersonalTurnCount(): number {
    return controller.activeTurnCount();
}

/** Test seam: clears any in-flight turn reference between unit tests. */
export function resetPersonalTurnForTests(): void {
    controller.resetForTests();
}
