import { RUNNING_TURN_IDENTITY } from "@/tests/runningTurn";
import { createStore } from "jotai";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SavedConversationEntry } from "@/bindings";
import { SavedConversationCommandError } from "@/platform/coach";
import { error, warn } from "@/platform/native";
import type { PersonalAnswerMessage, PersonalConversation } from "./personalCoach";

const mocks = vi.hoisted(() => ({
    list: vi.fn(),
    read: vi.fn(),
    save: vi.fn(),
    rename: vi.fn(),
    remove: vi.fn(),
    loadChanges: vi.fn(),
}));

vi.mock("@/i18n", () => ({ default: { t: (key: string) => key } }));

vi.mock("@/platform/native", () => ({
    warn: vi.fn().mockResolvedValue(undefined),
    error: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/platform/tauri", () => ({
    tauri: {
        coachConversationsList: mocks.list,
        coachConversationRead: mocks.read,
        coachConversationSave: mocks.save,
        coachConversationRename: mocks.rename,
        coachConversationDelete: mocks.remove,
    },
}));

const { newPersonalConversation, personalConversationAtom, personalRunningTurnAtom } =
    await import("./personalCoach");

vi.mock("./personalCoachTurns", () => ({
    loadPersonalTurnChanges: mocks.loadChanges,
    personalConversationIfLeft: () => null,
    startNewPersonalConversation: (atoms: ReturnType<typeof createStore>) => {
        atoms.set(personalRunningTurnAtom, (turn) => (turn ? { ...turn, orphaned: true } : turn));
        atoms.set(personalConversationAtom, newPersonalConversation());
    },
}));

const {
    conversationLabel,
    conversationTitle,
    deleteSavedConversation,
    drainSavedConversations,
    MAX_STORED_BODY_BYTES,
    MAX_TITLE_CHARS,
    MAX_WAITING_SAVES,
    readStoredConversation,
    refreshSavedConversations,
    renameSavedConversation,
    resetSavedConversationsForTests,
    resumeNewestAtStart,
    resumeSavedConversation,
    savedConversationResumeErrorAtom,
    savedConversationListAtom,
    savedConversationSaveErrorAtom,
    startSavedConversationSaver,
    storedBody,
    unreadableConversationsAtom,
} = await import("./savedConversations");

type Conversation = ReturnType<typeof newPersonalConversation>;
type Store = ReturnType<typeof createStore>;

const ID = "3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e";
const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const OTHER = "7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d";

function conversation(id = ID, extra: Partial<Conversation> = {}): Conversation {
    return {
        id,
        messages: [
            { id: "q1", role: "user", text: "Why  did I\nlose this game?" },
            // The field order of a real answer: its turn id is added after the segments.
            {
                id: "a1",
                role: "assistant",
                text: "Because of 23...Qb6.",
                state: "completed",
                segments: [{ type: "text", text: "Because of 23...Qb6." }],
                turnId: "turn-1",
            },
        ],
        ...extra,
    } as Conversation;
}

function summary(id: string, title = "Earlier"): SavedConversationEntry {
    return {
        id,
        title,
        name: null,
        createdAt: 1_800_000_000_000,
        updatedAt: 1_800_000_000_000,
        messages: 2,
    };
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (cause: unknown) => void;
    const promise = new Promise<T>((ok, fail) => {
        resolve = ok;
        reject = fail;
    });
    return { promise, resolve, reject };
}

/** Lets the queue run dry; unlike the quit drain it tries nothing again. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

let atoms: Store;
let stopSaver: (() => void) | null = null;

beforeEach(() => {
    resetSavedConversationsForTests();
    for (const mock of Object.values(mocks)) mock.mockReset();
    mocks.save.mockResolvedValue(null);
    mocks.remove.mockResolvedValue(true);
    mocks.list.mockResolvedValue([]);
    atoms = createStore();
});

afterEach(() => {
    stopSaver?.();
    stopSaver = null;
});

const OTHER_GAME = {
    game: {
        sourceId: "database:mine.db3",
        contentId: "b".repeat(64),
        rowNumberHint: 9,
        players: "Beck – Petrov",
        dateKey: "20261101",
        analysisKey: "c".repeat(64),
    },
    orientation: "black" as const,
};

describe("the stored projection", () => {
    test("drops picture data, notebook changes and the adding mark, and reads back", () => {
        const body = storedBody({
            id: ID,
            messages: [
                { id: "q1", role: "user", text: "Look", pictures: ["data:a", "data:b"] },
                {
                    id: "a1",
                    role: "assistant",
                    text: "Done",
                    state: "completed",
                    turnId: "turn-1",
                    changes: { status: "loaded", changes: [] },
                    tasksProposal: { reason: "r", tasks: [], adding: true },
                },
            ],
        } as Conversation);
        expect(body).not.toBeNull();
        const parsed = JSON.parse(body as string);
        expect(parsed.messages[0]).toEqual({ id: "q1", role: "user", text: "Look", pictures: 2 });
        expect(parsed.messages[1]).not.toHaveProperty("changes");
        expect(parsed.messages[1].tasksProposal).toEqual({ reason: "r", tasks: [] });
        expect(body).not.toContain("data:a");

        const back = readStoredConversation(body as string);
        expect(back?.id).toBe(ID);
        expect(back?.messages[0]).toEqual({
            id: "q1",
            role: "user",
            text: "Look",
            pictures: [null, null],
        });
    });

    test("a title has no control characters and never ends inside an emoji", () => {
        const title = (text: string) =>
            conversationTitle(conversation(ID, { messages: [{ id: "q", role: "user", text }] }));
        expect(title("\u001b[31mWhy\u0000 this?")).toBe("[31mWhy this?");
        const cut = title(`${"x".repeat(MAX_TITLE_CHARS - 2)}😀 and more`);
        expect(cut).toBe(`${"x".repeat(MAX_TITLE_CHARS - 2)}…`);
    });

    test("every part an answer can have is stored and read back unchanged", () => {
        // `Required` makes a field added to the message type fail here until it is stored.
        const answer: Required<Omit<PersonalAnswerMessage, "changes" | "error" | "model">> = {
            id: "a1",
            role: "assistant",
            text: "Better was [[23...Qb6]].",
            state: "completed",
            turnId: "turn-1",
            planProposal: {
                goal: "Reach 2000",
                note: "Endgames first",
                areas: [
                    { name: "Endgames", weeklyTargetMinutes: 90, activities: [] },
                    { name: "Openings", weeklyTargetMinutes: null, activities: [] },
                ],
                weeklyQuestions: ["What went well?"],
                monthlyQuestions: [],
            },
            segments: [
                { type: "text", text: "Better was " },
                { type: "line", san: ["Qb6", "Rb1"], uci: ["d8b6", "a1b1"], startFen: null },
                { type: "line", san: ["e4"], uci: ["e2e4"], startFen: START_FEN },
                {
                    type: "game",
                    game: {
                        sourceId: "database:mine.db3",
                        contentId: "0123456789ab",
                        rowNumberHint: 7,
                        players: "Petrov - Beck",
                        dateKey: null,
                        analysisKey: "a".repeat(64),
                    },
                },
                {
                    type: "puzzle",
                    puzzle: { session: "run-1", attempt: 4, puzzleId: 770261 },
                },
                {
                    type: "repertoire",
                    link: {
                        fileKey: "file-1",
                        fileName: "Dutch",
                        chapter: {
                            number: 1,
                            title: "1.d4",
                            line: ["d4", "f5"],
                            path: [0, 0],
                            halfMoves: 2,
                            fen: START_FEN,
                            orientation: "black",
                        },
                    },
                },
                {
                    type: "repertoire",
                    link: { fileKey: "file-1", fileName: "Dutch", chapter: null },
                },
                {
                    type: "studio",
                    link: { target: "setting:board-image", label: "Board" },
                },
                // The window could not name it, and its message is at the bound in characters,
                // which are two UTF-16 units each.
                {
                    type: "studio",
                    link: {
                        target: "feedback",
                        label: "",
                        draft: { feedbackType: "bug", message: "😀".repeat(5000) },
                    },
                },
                {
                    type: "gameMove",
                    halfMoves: 45,
                    san: "Qb6",
                    startFen: START_FEN,
                    fen: START_FEN,
                },
                {
                    type: "gameMove",
                    halfMoves: 3,
                    san: "Nf3",
                    startFen: START_FEN,
                    fen: START_FEN,
                    game: OTHER_GAME,
                },
                {
                    type: "line",
                    san: ["e4"],
                    uci: ["e2e4"],
                    startFen: START_FEN,
                    game: OTHER_GAME,
                    atFen: START_FEN,
                },
            ],
            board: {
                failedLines: 1,
                fen: START_FEN,
                path: [0, 0, 1],
                tab: "tab-1",
                origin: "database:db-1:9",
                game: OTHER_GAME,
            },
            tasksProposal: {
                reason: "Before the tournament",
                tasks: [
                    {
                        date: "2026-12-16",
                        title: "Rook endings",
                        minutes: 30,
                        areaId: null,
                        areaName: null,
                        materialId: "m1",
                        materialTitle: "Silman",
                        activity: "endgames",
                    },
                ],
                unticked: [0],
                added: { count: 1, firstDay: "2026-12-16" },
            },
        };
        const full: PersonalConversation = {
            id: ID,
            messages: [
                { id: "q1", role: "user", text: "What about move 23?" },
                answer,
                {
                    id: "a2",
                    role: "assistant",
                    text: "Half an ans",
                    state: "failed",
                    error: "network",
                    model: "gpt-test",
                },
                { id: "a3", role: "assistant", text: "", state: "cancelled", planProposal: null },
            ],
        };
        expect(readStoredConversation(storedBody(full) as string)).toEqual(full);
    });

    test("a feedback draft outside the form's bounds is not read back", () => {
        const stored = (draft: { feedbackType: string; message: string }) =>
            JSON.stringify({
                version: 1,
                id: ID,
                messages: [
                    {
                        id: "a1",
                        role: "assistant",
                        text: "x",
                        state: "completed",
                        segments: [
                            { type: "studio", link: { target: "feedback", label: "F", draft } },
                        ],
                    },
                ],
            });
        const message = "Ten chars.";
        expect(readStoredConversation(stored({ feedbackType: "bug", message }))).not.toBeNull();
        for (const wrong of [
            { feedbackType: "bug", message: message.slice(1) },
            { feedbackType: "bug", message: "😀".repeat(5001) },
            { feedbackType: "rant", message },
        ]) {
            expect(readStoredConversation(stored(wrong))).toBeNull();
        }
    });

    test("a task proposal stored before tasks named a trainer reads with none (#21)", () => {
        const stored = {
            version: 1,
            id: ID,
            messages: [
                {
                    id: "a1",
                    role: "assistant",
                    text: "Tasks.",
                    state: "completed",
                    tasksProposal: {
                        reason: "r",
                        tasks: [
                            {
                                date: "2026-12-16",
                                title: "Rook endings",
                                minutes: 30,
                                areaId: null,
                                areaName: null,
                                materialId: null,
                                materialTitle: null,
                            },
                        ],
                    },
                },
            ],
        };
        const parsed = readStoredConversation(JSON.stringify(stored));
        const answer = parsed?.messages[0];
        expect(answer?.role === "assistant" && answer.tasksProposal?.tasks[0].activity).toBeNull();
    });

    test("an answer stored before lines had a start keeps its lines at the answer's position", () => {
        const stored = {
            version: 1,
            id: ID,
            messages: [
                {
                    id: "a1",
                    role: "assistant",
                    text: "Play [[Nf3]].",
                    state: "completed",
                    segments: [
                        { type: "line", san: ["Nf3"], uci: ["g1f3"] },
                        { type: "gameMove", halfMoves: 1, san: "e4", fen: START_FEN },
                    ],
                    board: { fen: START_FEN, path: [] },
                },
            ],
        };
        expect(readStoredConversation(JSON.stringify(stored))?.messages[0]).toMatchObject({
            segments: [
                { type: "line", san: ["Nf3"], startFen: null },
                { type: "gameMove", san: "e4", startFen: null, fen: START_FEN },
            ],
            board: { fen: START_FEN },
        });
    });

    test("a game link saved before links named the main line is kept without it", () => {
        const game = {
            sourceId: "database:mine.db3",
            contentId: "0123456789ab",
            rowNumberHint: 7,
            players: "Petrov – Beck",
            dateKey: "20261101",
        };
        const answer = (link: object) => ({
            id: "a1",
            role: "assistant",
            text: "See [[game:0123456789ab]].",
            state: "completed",
            segments: [{ type: "game", game: link }],
        });
        const body = storedBody(
            conversation(ID, { messages: [answer(game)] } as unknown as Partial<Conversation>),
        ) as string;
        expect(body).not.toContain("analysisKey");
        expect(readStoredConversation(body)!.messages[0]).toMatchObject(
            answer({ ...game, analysisKey: null }),
        );
    });

    test("an empty conversation has no body and no title", () => {
        expect(storedBody(newPersonalConversation())).toBeNull();
        expect(conversationTitle(newPersonalConversation())).toBeNull();
    });

    test("the title is the first question on one line, shortened", () => {
        expect(conversationTitle(conversation())).toBe("Why did I lose this game?");
        const long = conversation(ID, {
            messages: [{ id: "q", role: "user", text: "x".repeat(MAX_TITLE_CHARS + 50) }],
        });
        expect(conversationTitle(long)).toHaveLength(MAX_TITLE_CHARS);
    });

    test("a conversation that starts with pictures alone is named by its first words, until then by a fixed name", () => {
        const pictured = { id: "q0", role: "user" as const, text: "", pictures: [null] };
        expect(conversationTitle(conversation(ID, { messages: [pictured] }))).toBe(
            "Coach.Conversations.PictureTitle",
        );
        expect(
            conversationTitle(
                conversation(ID, {
                    messages: [pictured, { id: "q1", role: "user", text: "And here?" }],
                }),
            ),
        ).toBe("And here?");
        // It is stored and read back with its picture's place.
        const body = storedBody(conversation(ID, { messages: [pictured] }))!;
        expect(readStoredConversation(body)?.messages).toEqual([pictured]);
    });

    test("a body over the bound drops the oldest messages, then cuts the newest one", () => {
        const big = "y".repeat(MAX_STORED_BODY_BYTES / 2);
        const several = storedBody(
            conversation(ID, {
                messages: [
                    { id: "q1", role: "user", text: big },
                    { id: "q2", role: "user", text: big },
                    { id: "q3", role: "user", text: "last" },
                ],
            }),
        ) as string;
        expect(new TextEncoder().encode(several).length).toBeLessThanOrEqual(MAX_STORED_BODY_BYTES);
        expect(JSON.parse(several).messages.map((m: { id: string }) => m.id)).toEqual(["q2", "q3"]);

        const one = storedBody(
            conversation(ID, { messages: [{ id: "q1", role: "user", text: big + big + big }] }),
        ) as string;
        expect(new TextEncoder().encode(one).length).toBeLessThanOrEqual(MAX_STORED_BODY_BYTES);
        expect(JSON.parse(one).messages[0].text.endsWith(" […]")).toBe(true);
    });

    test("an answer too large on its own loses its parts and keeps its words, cut", () => {
        const text = "z".repeat(MAX_STORED_BODY_BYTES);
        const body = storedBody(
            conversation(ID, {
                messages: [
                    {
                        id: "a1",
                        role: "assistant",
                        text,
                        state: "completed",
                        segments: [
                            { type: "text", text },
                            { type: "text", text },
                        ],
                        tasksProposal: { reason: text, tasks: [] },
                    },
                ],
            } as Partial<Conversation>),
        ) as string;
        expect(new TextEncoder().encode(body).length).toBeLessThanOrEqual(MAX_STORED_BODY_BYTES);
        const [answer] = readStoredConversation(body)!.messages;
        expect(answer.text.endsWith(" […]")).toBe(true);
        expect(answer).toMatchObject({ segments: [{ type: "text", text: answer.text }] });
        expect(answer).not.toHaveProperty("tasksProposal");
    });

    test("bodies that are not a conversation of this version are refused", () => {
        expect(readStoredConversation("not json")).toBeNull();
        expect(
            readStoredConversation(JSON.stringify({ version: 2, id: ID, messages: [] })),
        ).toBeNull();
        expect(
            readStoredConversation(
                JSON.stringify({ version: 1, id: ID, messages: [{ id: "x", role: "system" }] }),
            ),
        ).toBeNull();
    });
});

describe("saving", () => {
    test("saves when the conversation changed and not again for the same projection", async () => {
        stopSaver = startSavedConversationSaver(atoms);
        atoms.set(personalConversationAtom, conversation());
        await flush();
        expect(mocks.save).toHaveBeenCalledOnce();
        const [sent, body] = mocks.save.mock.calls[0];
        expect(sent).toMatchObject({ id: ID, title: "Why did I lose this game?", messages: 2 });
        expect(readStoredConversation(body)?.messages).toHaveLength(2);

        // Loading the answer's changes alters no stored field.
        const current = atoms.get(personalConversationAtom);
        atoms.set(personalConversationAtom, {
            ...current,
            messages: current.messages.map((m) =>
                m.role === "assistant" ? { ...m, changes: { status: "loading" } } : m,
            ),
        } as Conversation);
        await flush();
        expect(mocks.save).toHaveBeenCalledOnce();
    });

    test("waits while an answer is still coming, then saves when it settled", async () => {
        stopSaver = startSavedConversationSaver(atoms);
        atoms.set(personalRunningTurnAtom, {
            question: "q",
            text: "",
            activity: null,
            stopping: false,
            orphaned: false,
            ...RUNNING_TURN_IDENTITY,
        });
        atoms.set(personalConversationAtom, conversation());
        await flush();
        expect(mocks.save).not.toHaveBeenCalled();
        atoms.set(personalRunningTurnAtom, null);
        await flush();
        expect(mocks.save).toHaveBeenCalledOnce();
    });

    test("a failed save shows its line, is tried again with the same body, and clears", async () => {
        stopSaver = startSavedConversationSaver(atoms);
        mocks.save.mockRejectedValueOnce(new SavedConversationCommandError("storage"));
        atoms.set(personalConversationAtom, conversation());
        await flush();
        expect(atoms.get(savedConversationSaveErrorAtom)).toBe("storage");
        // The same projection again (a new object) is saved again, because the last one failed.
        atoms.set(personalConversationAtom, { ...atoms.get(personalConversationAtom) });
        await flush();
        expect(mocks.save).toHaveBeenCalledTimes(2);
        expect(atoms.get(savedConversationSaveErrorAtom)).toBeNull();
    });

    describe("after a failed save", () => {
        const refused = new SavedConversationCommandError("storage");
        const savedIds = () => mocks.save.mock.calls.map(([sent]) => sent.id);

        /** `conversation()` failed to save `times` times or, without a number, always does. */
        async function failToSave(times = Number.POSITIVE_INFINITY) {
            stopSaver = startSavedConversationSaver(atoms);
            let left = times;
            mocks.save.mockImplementation(async (sent: { id: string }) => {
                if (sent.id === ID && left-- > 0) throw refused;
                return null;
            });
            atoms.set(personalConversationAtom, conversation());
            await flush();
            expect(atoms.get(savedConversationSaveErrorAtom)).toBe("storage");
        }

        test("leaving the conversation tries it again, with its own time", async () => {
            await failToSave(1);
            atoms.set(personalConversationAtom, newPersonalConversation());
            await flush();
            expect(savedIds()).toEqual([ID, ID]);
            expect(mocks.save.mock.calls[1]).toEqual(mocks.save.mock.calls[0]);
            expect(atoms.get(savedConversationSaveErrorAtom)).toBeNull();
        });

        test("the next save of another conversation tries it again and keeps the warning while it fails", async () => {
            await failToSave();
            atoms.set(personalConversationAtom, conversation(OTHER));
            await flush();
            expect(savedIds()).toEqual([ID, ID, OTHER]);
            expect(atoms.get(savedConversationSaveErrorAtom)).toBe("storage");

            mocks.save.mockResolvedValue(null);
            mocks.save.mockClear();
            atoms.set(personalConversationAtom, {
                ...conversation(OTHER),
                messages: conversation().messages.slice(0, 1),
            });
            await flush();
            expect(savedIds()).toEqual([ID, OTHER]);
            expect(atoms.get(savedConversationSaveErrorAtom)).toBeNull();
        });

        test("a change that alters nothing stored, elsewhere, does not try it again", async () => {
            await failToSave();
            atoms.set(personalConversationAtom, newPersonalConversation());
            await flush();
            mocks.save.mockClear();
            atoms.set(personalConversationAtom, { ...atoms.get(personalConversationAtom) });
            await flush();
            expect(mocks.save).not.toHaveBeenCalled();
        });

        test("leaving through an empty conversation and quitting right after try it once", async () => {
            await failToSave();
            mocks.save.mockClear();
            atoms.set(personalConversationAtom, newPersonalConversation());
            atoms.set(personalConversationAtom, conversation(OTHER));
            await drainSavedConversations(atoms);
            expect(savedIds()).toEqual([ID, OTHER]);
        });

        test("quitting tries it again", async () => {
            await failToSave(1);
            await drainSavedConversations(atoms);
            expect(savedIds()).toEqual([ID, ID]);
        });

        test("opening it shows the unsaved state, not the older stored one", async () => {
            await failToSave();
            atoms.set(personalConversationAtom, conversation(OTHER));
            mocks.read.mockResolvedValue(
                storedBody({ id: ID, messages: conversation().messages.slice(0, 1) }),
            );
            await resumeSavedConversation(atoms, ID);
            expect(atoms.get(personalConversationAtom)).toEqual(conversation());
        });

        test("deleting it drops it and its warning", async () => {
            await failToSave();
            atoms.set(personalConversationAtom, newPersonalConversation());
            await flush();
            mocks.save.mockClear();
            await deleteSavedConversation(atoms, ID);
            expect(atoms.get(savedConversationSaveErrorAtom)).toBeNull();
            await drainSavedConversations(atoms);
            expect(mocks.save).not.toHaveBeenCalled();
        });

        test("deleting one of two keeps the warning for the other", async () => {
            stopSaver = startSavedConversationSaver(atoms);
            mocks.save.mockRejectedValue(refused);
            atoms.set(personalConversationAtom, conversation());
            atoms.set(personalConversationAtom, conversation(OTHER));
            await flush();
            await deleteSavedConversation(atoms, ID);
            expect(atoms.get(savedConversationSaveErrorAtom)).toBe("storage");
        });

        test("only the newest unsaved conversations are kept", async () => {
            stopSaver = startSavedConversationSaver(atoms);
            mocks.save.mockRejectedValue(refused);
            const ids = Array.from({ length: MAX_WAITING_SAVES + 1 }, () => crypto.randomUUID());
            const [first, second, ...later] = ids;
            const longer = [...conversation().messages, { id: "q2", role: "user", text: "And?" }];
            for (const next of [
                conversation(first),
                conversation(second),
                // Changed since: now newer than the second.
                conversation(first, { messages: longer } as Partial<Conversation>),
                ...later.map((id) => conversation(id)),
            ]) {
                atoms.set(personalConversationAtom, next);
                await flush();
            }
            mocks.save.mockClear();
            mocks.save.mockResolvedValue(null);
            await drainSavedConversations(atoms);
            expect(savedIds()).toEqual([first, ...later]);
        });
    });

    test("a change during a running save is saved after it, and an older waiting body never", async () => {
        stopSaver = startSavedConversationSaver(atoms);
        const slow = deferred<null>();
        mocks.save.mockReturnValueOnce(slow.promise);
        const withQuestions = (id: string, count: number) =>
            conversation(id, {
                messages: Array.from({ length: count }, (_, index) => ({
                    id: `q${index}`,
                    role: "user",
                    text: "And?",
                })),
            });
        atoms.set(personalConversationAtom, withQuestions(ID, 1));
        atoms.set(personalConversationAtom, withQuestions(OTHER, 1));
        await flush();
        atoms.set(personalConversationAtom, withQuestions(ID, 2));
        atoms.set(personalConversationAtom, withQuestions(OTHER, 2));
        slow.resolve(null);
        await flush();
        expect(mocks.save.mock.calls.map(([sent]) => [sent.id, sent.messages])).toEqual([
            [ID, 1],
            [ID, 2],
            [OTHER, 2],
        ]);
    });
});

describe("resuming", () => {
    test("installs the read conversation, reloads its changes and does not save it again", async () => {
        stopSaver = startSavedConversationSaver(atoms);
        const body = storedBody(conversation(OTHER)) as string;
        mocks.read.mockResolvedValue(body);
        await resumeSavedConversation(atoms, OTHER);
        await flush();
        expect(atoms.get(personalConversationAtom).id).toBe(OTHER);
        expect(mocks.loadChanges).toHaveBeenCalledWith(atoms, "a1", "turn-1");
        expect(mocks.save).not.toHaveBeenCalled();
    });

    test("a failed read keeps the current conversation and says so", async () => {
        atoms.set(personalConversationAtom, conversation());
        mocks.read.mockRejectedValue(new SavedConversationCommandError("notFound"));
        await resumeSavedConversation(atoms, OTHER);
        expect(atoms.get(personalConversationAtom).id).toBe(ID);
        expect(atoms.get(savedConversationResumeErrorAtom)).toBe("notFound");
    });

    test("an unreadable body keeps the current conversation and marks the row", async () => {
        atoms.set(personalConversationAtom, conversation());
        mocks.read.mockResolvedValue("{}");
        await resumeSavedConversation(atoms, OTHER);
        expect(atoms.get(personalConversationAtom).id).toBe(ID);
        expect(atoms.get(unreadableConversationsAtom).has(OTHER)).toBe(true);
    });

    test("a newer resume makes an older read change nothing", async () => {
        const slow = deferred<string>();
        mocks.read
            .mockReturnValueOnce(slow.promise)
            .mockResolvedValueOnce(storedBody(conversation(OTHER)) as string);
        const seen: string[] = [];
        atoms.sub(personalConversationAtom, () =>
            seen.push(atoms.get(personalConversationAtom).id),
        );
        const first = resumeSavedConversation(atoms, ID);
        const second = resumeSavedConversation(atoms, OTHER);
        slow.resolve(storedBody(conversation(ID)) as string);
        await Promise.all([first, second]);
        expect(atoms.get(personalConversationAtom).id).toBe(OTHER);
        expect(seen).not.toContain(ID);
    });

    test("New conversation while the read runs keeps the new conversation", async () => {
        atoms.set(personalConversationAtom, conversation());
        const slow = deferred<string>();
        mocks.read.mockReturnValueOnce(slow.promise);
        const resuming = resumeSavedConversation(atoms, OTHER);
        const started = newPersonalConversation();
        atoms.set(personalConversationAtom, started);
        slow.resolve(storedBody(conversation(OTHER)) as string);
        await resuming;
        expect(atoms.get(personalConversationAtom)).toBe(started);
    });

    test("choosing the open conversation drops an earlier resume that still reads", async () => {
        atoms.set(personalConversationAtom, conversation());
        const slow = deferred<string>();
        mocks.read.mockReturnValueOnce(slow.promise);
        const resuming = resumeSavedConversation(atoms, OTHER);
        await resumeSavedConversation(atoms, ID);
        slow.resolve(storedBody(conversation(OTHER)) as string);
        await resuming;
        expect(atoms.get(personalConversationAtom).id).toBe(ID);
        expect(mocks.read).toHaveBeenCalledOnce();
    });

    test("changes that finish loading while the read runs do not drop the resume", async () => {
        atoms.set(personalConversationAtom, conversation());
        const slow = deferred<string>();
        mocks.read.mockReturnValueOnce(slow.promise);
        const resuming = resumeSavedConversation(atoms, OTHER);
        atoms.set(personalConversationAtom, { ...atoms.get(personalConversationAtom) });
        slow.resolve(storedBody(conversation(OTHER)) as string);
        await resuming;
        expect(atoms.get(personalConversationAtom).id).toBe(OTHER);
    });
});

describe("deleting", () => {
    test("a confirmed delete of the current conversation starts a new one and drops its saves", async () => {
        stopSaver = startSavedConversationSaver(atoms);
        atoms.set(savedConversationListAtom, { status: "loaded", conversations: [summary(ID)] });
        const blocked = deferred<boolean>();
        mocks.remove.mockReturnValueOnce(blocked.promise);
        atoms.set(personalConversationAtom, conversation());
        await flush();
        expect(mocks.save).toHaveBeenCalledOnce();

        const deleting = deleteSavedConversation(atoms, ID);
        blocked.resolve(true);
        await deleting;
        expect(atoms.get(personalConversationAtom).id).not.toBe(ID);
        expect(atoms.get(savedConversationListAtom)).toEqual({
            status: "loaded",
            conversations: [],
        });

        // The deleted conversation is never saved again in this window.
        atoms.set(
            personalConversationAtom,
            conversation(ID, { messages: [...conversation().messages] }),
        );
        await flush();
        expect(mocks.save).toHaveBeenCalledOnce();
    });

    test("a save queued while a delete runs is dropped once the delete succeeded", async () => {
        stopSaver = startSavedConversationSaver(atoms);
        atoms.set(personalConversationAtom, conversation(OTHER));
        await flush();
        expect(mocks.save).toHaveBeenCalledOnce();
        const blocked = deferred<boolean>();
        mocks.remove.mockReturnValueOnce(blocked.promise);
        const deleting = deleteSavedConversation(atoms, OTHER);
        await Promise.resolve();
        // A change while the delete is still running queues a save behind it.
        atoms.set(personalConversationAtom, {
            ...conversation(OTHER),
            messages: [...conversation(OTHER).messages, { id: "q2", role: "user", text: "And?" }],
        } as Conversation);
        blocked.resolve(true);
        await deleting;
        await flush();
        expect(mocks.remove).toHaveBeenCalledWith(OTHER);
        expect(mocks.save).toHaveBeenCalledOnce();
    });

    test("a failed delete keeps the row and the conversation and still saves it", async () => {
        stopSaver = startSavedConversationSaver(atoms);
        atoms.set(personalConversationAtom, conversation());
        atoms.set(savedConversationListAtom, { status: "loaded", conversations: [summary(ID)] });
        mocks.remove.mockRejectedValueOnce(new SavedConversationCommandError("storage"));
        await expect(deleteSavedConversation(atoms, ID)).rejects.toMatchObject({ code: "storage" });
        expect(atoms.get(personalConversationAtom).id).toBe(ID);
        expect(atoms.get(savedConversationListAtom)).toEqual({
            status: "loaded",
            conversations: [summary(ID)],
        });
        atoms.set(personalConversationAtom, {
            ...conversation(),
            messages: [...conversation().messages, { id: "q2", role: "user", text: "And?" }],
        } as Conversation);
        await flush();
        expect(mocks.save).toHaveBeenCalledTimes(2);
    });
});

describe("renaming", () => {
    const listed = (store: Store) => {
        const list = store.get(savedConversationListAtom);
        return list.status === "loaded" ? list.conversations.map(conversationLabel) : null;
    };

    test("names the row on one line; an empty name or the title itself gives the title back", async () => {
        const store = createStore();
        mocks.list.mockResolvedValue([summary(ID, "Question"), summary(OTHER)]);
        mocks.rename.mockResolvedValue(null);
        await refreshSavedConversations(store);

        await renameSavedConversation(store, summary(ID, "Question"), "  Rook\n endings ");
        expect(mocks.rename).toHaveBeenLastCalledWith(ID, "Rook endings");
        expect(listed(store)).toEqual(["Rook endings", "Earlier"]);

        for (const input of ["  ", "Question"]) {
            await renameSavedConversation(store, summary(ID, "Question"), input);
            expect(mocks.rename).toHaveBeenLastCalledWith(ID, null);
            expect(listed(store)).toEqual(["Question", "Earlier"]);
        }
    });

    test("a failed rename keeps the row and rejects", async () => {
        const store = createStore();
        mocks.list.mockResolvedValue([summary(ID, "Question")]);
        mocks.rename.mockRejectedValue(new SavedConversationCommandError("storage"));
        await refreshSavedConversations(store);
        await expect(
            renameSavedConversation(store, summary(ID, "Question"), "Mine"),
        ).rejects.toBeInstanceOf(SavedConversationCommandError);
        expect(listed(store)).toEqual(["Question"]);
    });
});

describe("the list", () => {
    test("loads, and a failure shows its code", async () => {
        mocks.list.mockResolvedValueOnce([summary(ID)]);
        await refreshSavedConversations(atoms);
        expect(atoms.get(savedConversationListAtom)).toEqual({
            status: "loaded",
            conversations: [summary(ID)],
        });
        mocks.list.mockRejectedValueOnce(new SavedConversationCommandError("unavailable"));
        await refreshSavedConversations(atoms);
        expect(atoms.get(savedConversationListAtom)).toEqual({
            status: "failed",
            code: "unavailable",
        });
    });
});

describe("resuming at start", () => {
    test("the newest saved conversation replaces the initial empty one, once", async () => {
        mocks.list.mockResolvedValue([summary(OTHER), summary(ID)]);
        mocks.read.mockResolvedValue(storedBody(conversation(OTHER)));
        await resumeNewestAtStart(atoms);
        expect(mocks.read).toHaveBeenCalledWith(OTHER);
        expect(atoms.get(personalConversationAtom).id).toBe(OTHER);

        atoms.set(personalConversationAtom, newPersonalConversation());
        await resumeNewestAtStart(atoms);
        expect(mocks.list).toHaveBeenCalledOnce();
    });

    test("a question asked while the list loads keeps the window's conversation", async () => {
        const listed = deferred<SavedConversationEntry[]>();
        mocks.list.mockReturnValueOnce(listed.promise);
        const starting = resumeNewestAtStart(atoms);
        atoms.set(personalConversationAtom, conversation());
        listed.resolve([summary(OTHER)]);
        await starting;
        expect(mocks.read).not.toHaveBeenCalled();
        expect(atoms.get(personalConversationAtom).id).toBe(ID);
    });

    test("New conversation or a question while the newest is read keeps the window's state", async () => {
        const slow = deferred<string>();
        mocks.list.mockResolvedValue([summary(OTHER)]);
        mocks.read.mockReturnValueOnce(slow.promise);
        const starting = resumeNewestAtStart(atoms);
        await vi.waitFor(() => expect(mocks.read).toHaveBeenCalledOnce());
        atoms.set(personalConversationAtom, conversation());
        slow.resolve(storedBody(conversation(OTHER)) as string);
        await starting;
        expect(atoms.get(personalConversationAtom).id).toBe(ID);
    });

    test("a first question that is still being answered keeps the window's conversation", async () => {
        const initial = atoms.get(personalConversationAtom);
        const listed = deferred<SavedConversationEntry[]>();
        mocks.list.mockReturnValueOnce(listed.promise);
        const starting = resumeNewestAtStart(atoms);
        atoms.set(personalRunningTurnAtom, {
            question: "q",
            text: "",
            activity: null,
            stopping: false,
            orphaned: false,
            ...RUNNING_TURN_IDENTITY,
        });
        listed.resolve([summary(OTHER)]);
        await starting;
        expect(mocks.read).not.toHaveBeenCalled();
        expect(atoms.get(personalConversationAtom)).toBe(initial);
    });

    test("a failed list or an unreadable newest body keeps the empty conversation", async () => {
        const initial = atoms.get(personalConversationAtom);
        mocks.list.mockRejectedValueOnce(new SavedConversationCommandError("storage"));
        await resumeNewestAtStart(atoms);
        expect(atoms.get(personalConversationAtom)).toBe(initial);

        resetSavedConversationsForTests();
        vi.mocked(warn).mockClear();
        vi.mocked(error).mockClear();
        mocks.list.mockResolvedValueOnce([summary(OTHER), summary(ID)]);
        mocks.read.mockResolvedValueOnce("{}");
        await resumeNewestAtStart(atoms);
        expect(atoms.get(personalConversationAtom)).toBe(initial);
        // Older conversations are not tried, and the log names the unreadable one.
        expect(mocks.read).toHaveBeenCalledOnce();
        await vi.waitFor(() =>
            expect(
                JSON.stringify([...vi.mocked(warn).mock.calls, ...vi.mocked(error).mock.calls]),
            ).toContain(OTHER),
        );
    });
});

describe("the quit drain", () => {
    test("ends only after the queued save did", async () => {
        const slow = deferred<null>();
        mocks.save.mockReturnValueOnce(slow.promise);
        stopSaver = startSavedConversationSaver(atoms);
        atoms.set(personalConversationAtom, conversation());
        let drained = false;
        const draining = drainSavedConversations(atoms).then(() => {
            drained = true;
        });
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(drained).toBe(false);
        slow.resolve(null);
        await draining;
        expect(drained).toBe(true);
    });
});
