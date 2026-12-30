import { createStore } from "jotai";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { PersonalTurnUpdate } from "@/bindings";

/** Leaving a Coach conversation while an answer runs, with the real turns and the real saver. */

const mocks = vi.hoisted(() => ({
    personalTurn: vi.fn(),
    listChanges: vi.fn(),
    save: vi.fn(),
    read: vi.fn(),
    remove: vi.fn(),
}));

vi.mock("@/i18n", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    default: { t: (key: string) => key },
}));

vi.mock("@/platform/tauri", () => ({
    tauriSubscriptions: {
        personalToolRequest: async () => () => {},
        personalToolCancel: async () => () => {},
    },
    tauri: {
        prepareNativeRead: async () => "ticket-1",
        cancelNativeRead: async () => undefined,
        personalTurn: mocks.personalTurn,
        notebookListCoachChanges: mocks.listChanges,
        notebookListEntries: async () => ({ total: 1 }),
        reviewCacheQueryReviewedWindow: async () => ({ rows: [], cut: false }),
        coachConversationSave: mocks.save,
        coachConversationRead: mocks.read,
        coachConversationDelete: mocks.remove,
    },
}));

const { personalCoachNoticeAcceptedAtom, personalConversationAtom, personalRunningTurnAtom } =
    await import("./personalCoach");
const {
    applyPersonalTurnEvent,
    resetPersonalTurnForTests,
    sendPersonalCoachMessage,
    startNewPersonalConversation,
    stopPersonalCoachTurn,
} = await import("./personalCoachTurns");
const {
    deleteSavedConversation,
    drainSavedConversations,
    readStoredConversation,
    resetSavedConversationsForTests,
    resumeSavedConversation,
    startSavedConversationSaver,
    storedBody,
} = await import("./savedConversations");

const OTHER = "7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d";
const OTHER_BODY = storedBody({
    id: OTHER,
    messages: [
        { id: "q0", role: "user", text: "Earlier question" },
        { id: "a0", role: "assistant", text: "Earlier answer", state: "completed" },
    ],
}) as string;

let atoms: ReturnType<typeof createStore>;
let stopSaver: () => void;

beforeEach(() => {
    vi.clearAllMocks();
    resetPersonalTurnForTests();
    resetSavedConversationsForTests();
    mocks.listChanges.mockResolvedValue([]);
    mocks.save.mockResolvedValue(null);
    mocks.read.mockResolvedValue(OTHER_BODY);
    mocks.remove.mockResolvedValue(true);
    atoms = createStore();
    atoms.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
    stopSaver = startSavedConversationSaver(atoms);
});

afterEach(() => stopSaver());

/** A turn whose answer has streamed "Half an ans" and still runs. */
async function startAnswering() {
    let settle!: (update: PersonalTurnUpdate) => void;
    let turn = "";
    mocks.personalTurn.mockImplementationOnce((id: string) => {
        turn = id;
        return new Promise<PersonalTurnUpdate>((resolve) => {
            settle = resolve;
        });
    });
    const id = atoms.get(personalConversationAtom).id;
    const sent = sendPersonalCoachMessage(atoms, {
        question: "A long question",
        connection: "conn-1",
        model: "gpt-test",
        effort: null,
        language: "en-US",
        page: "coach",
    });
    await vi.waitFor(() => expect(turn).not.toBe(""));
    applyPersonalTurnEvent(atoms, { turn, update: { type: "text", delta: "Half an ans" } });
    const running = atoms.get(personalRunningTurnAtom);
    const exchange = [
        { id: running?.questionId, role: "user", text: "A long question" },
        {
            id: running?.answerId,
            role: "assistant",
            text: "Half an ans",
            state: "cancelled",
            turnId: turn,
        },
    ];
    const end = async () => {
        settle({ type: "completed", text: "The late answer", segments: [] });
        await sent;
    };
    return { id, turn, exchange, end };
}

/** The bodies saved for conversation `id`, read back. */
const savedMessages = (id: string) =>
    mocks.save.mock.calls
        .filter(([summary]) => summary.id === id)
        .map(([, body]) => readStoredConversation(body)?.messages);

test("New conversation while an answer runs saves the question and the text so far", async () => {
    const { id, exchange, end } = await startAnswering();
    startNewPersonalConversation(atoms);
    await end();
    await drainSavedConversations(atoms);
    // The late answer changes neither conversation.
    expect(savedMessages(id)).toEqual([exchange]);
    expect(mocks.save).toHaveBeenCalledOnce();
    expect(atoms.get(personalConversationAtom).messages).toEqual([]);
});

test("a left conversation keeps the marks that were resolved while its answer was written", async () => {
    const { id, turn, exchange, end } = await startAnswering();
    const move = {
        type: "gameMove" as const,
        halfMoves: 1,
        san: "e4",
        startFen: null,
        fen: "after e4",
    };
    applyPersonalTurnEvent(atoms, {
        turn,
        update: { type: "marks", marks: [{ written: "move:1.e4", segment: move }] },
    });
    applyPersonalTurnEvent(atoms, { turn, update: { type: "text", delta: " [[move:1.e4]]" } });
    startNewPersonalConversation(atoms);
    await end();
    await drainSavedConversations(atoms);
    expect(savedMessages(id)).toEqual([
        [
            exchange[0],
            {
                ...exchange[1],
                text: "Half an ans [[move:1.e4]]",
                segments: [{ type: "text", text: "Half an ans " }, move],
            },
        ],
    ]);
});

test("a left conversation opened again before its turn ended shows that turn's last changes", async () => {
    const { id, turn, exchange, end } = await startAnswering();
    await resumeSavedConversation(atoms, OTHER);
    expect(atoms.get(personalConversationAtom).id).toBe(OTHER);
    await drainSavedConversations(atoms);
    expect(savedMessages(id)).toEqual([exchange]);

    mocks.read.mockResolvedValueOnce(mocks.save.mock.calls[0][1]);
    await resumeSavedConversation(atoms, id);
    expect(atoms.get(personalConversationAtom).messages).toMatchObject(exchange);
    await vi.waitFor(() => expect(mocks.listChanges).toHaveBeenCalledWith(turn));

    // The turn was still writing: what it wrote last is read when it has ended.
    const change = { id: "c1", undone: false };
    mocks.listChanges.mockResolvedValue([change]);
    await end();
    await vi.waitFor(() =>
        expect(atoms.get(personalConversationAtom).messages[1]).toMatchObject({
            text: "Half an ans",
            changes: { status: "loaded", changes: [change] },
        }),
    );
    expect(atoms.get(personalConversationAtom).messages).toHaveLength(2);
});

test("left again before its turn ended, a reopened conversation keeps the question once", async () => {
    const { id, exchange, end } = await startAnswering();
    await resumeSavedConversation(atoms, OTHER);
    await drainSavedConversations(atoms);
    mocks.read.mockResolvedValueOnce(mocks.save.mock.calls[0][1]);
    await resumeSavedConversation(atoms, id);
    startNewPersonalConversation(atoms);
    await end();
    await drainSavedConversations(atoms);
    expect(savedMessages(id)).toEqual([exchange]);
});

test("leaving the next conversation too, before the turn ended, adds nothing to it", async () => {
    const { id, end } = await startAnswering();
    await resumeSavedConversation(atoms, OTHER);
    startNewPersonalConversation(atoms);
    await end();
    await drainSavedConversations(atoms);
    expect(savedMessages(id)).toHaveLength(1);
    expect(savedMessages(OTHER)).toEqual([]);
});

test("deleting the conversation whose answer runs saves nothing", async () => {
    const { id, end } = await startAnswering();
    await deleteSavedConversation(atoms, id);
    await end();
    await drainSavedConversations(atoms);
    expect(atoms.get(personalConversationAtom).id).not.toBe(id);
    expect(mocks.save).not.toHaveBeenCalled();
});

test("a stopped answer that settled is saved once, also when the conversation is left then", async () => {
    const { id, end } = await startAnswering();
    stopPersonalCoachTurn(atoms);
    await end();
    startNewPersonalConversation(atoms);
    await drainSavedConversations(atoms);
    expect(savedMessages(id)).toMatchObject([
        [{ text: "A long question" }, { text: "The late answer" }],
    ]);
});

test("quitting while an answer runs saves the question; an answer after all replaces it", async () => {
    const { id, exchange, end } = await startAnswering();
    await drainSavedConversations(atoms);
    expect(savedMessages(id)).toEqual([exchange]);
    // The window stayed open: the turn goes on as before.
    expect(atoms.get(personalRunningTurnAtom)).toMatchObject({ orphaned: false });
    await end();
    await drainSavedConversations(atoms);
    expect(savedMessages(id)[1]).toMatchObject([
        { id: exchange[0].id },
        { id: exchange[1].id, text: "The late answer", state: "completed" },
    ]);
});
