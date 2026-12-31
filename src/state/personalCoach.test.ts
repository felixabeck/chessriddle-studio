import type { AiRunningTurnIdentity } from "./aiTurnController";
import { createStore } from "jotai";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type {
    CoachChangeRecord,
    CoachError,
    NotebookListResult,
    PersonalGameLink,
    PersonalPlanProposal,
    PersonalSegment,
    PersonalTurnUpdate,
} from "@/bindings";
import { CoachCommandError, NotebookCommandError } from "@/platform/coach";
import type { PersonalMessage } from "./personalCoach";
import { REVIEW_RULES_VERSION } from "@/utils/gameReview";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { fileWorkspaceAtom } from "./atoms/directories";

const mocks = vi.hoisted(() => ({
    coachAvailable: vi.fn(),
    coachConnectionHandles: vi.fn(),
    coachConnections: vi.fn(),
    prepareNativeRead: vi.fn(),
    cancelNativeRead: vi.fn(),
    personalTurn: vi.fn(),
    turnEngine: vi.fn(),
    notebookListCoachChanges: vi.fn(),
    notebookListEntries: vi.fn(),
    reviewCacheQueryReviewedWindow: vi.fn(),
    reviewCacheReportInvalid: vi.fn(),
}));

vi.mock("@/platform/tauri", () => ({
    // The window serves no Coach tools in these tests (step 18, G).
    tauriSubscriptions: {
        personalToolRequest: async () => () => {},
        personalToolCancel: async () => () => {},
    },
    tauri: {
        coachAvailable: mocks.coachAvailable,
        coachConnectionHandles: mocks.coachConnectionHandles,
        coachConnections: mocks.coachConnections,
        prepareNativeRead: mocks.prepareNativeRead,
        cancelNativeRead: mocks.cancelNativeRead,
        personalTurn: mocks.personalTurn,
        notebookListCoachChanges: mocks.notebookListCoachChanges,
        notebookListEntries: mocks.notebookListEntries,
        reviewCacheQueryReviewedWindow: mocks.reviewCacheQueryReviewedWindow,
        reviewCacheReportInvalid: mocks.reviewCacheReportInvalid,
    },
}));

vi.mock("./turnEngine", () => ({ turnEngine: mocks.turnEngine }));

const {
    boundPersonalConversation,
    MAX_PERSONAL_MESSAGES,
    personalCoachNoticeAcceptedAtom,
    personalConversationAtom,
    personalDraftAtom,
    personalHistory,
    personalReturnedPicturesAtom,
    personalRunningTurnAtom,
    personalSetupCheckAtom,
    personalWaitingQuestionAtom,
    MAX_PERSONAL_SEGMENTS,
} = await import("./personalCoach");
const {
    activePersonalTurnCount,
    addWaitingQuestion,
    refreshAfterCoachUndo,
    applyPersonalTurnEvent,
    checkPersonalCoachSetup,
    loadPersonalTurnChanges,
    resetPersonalTurnForTests,
    returnWaitingQuestion,
    sendPersonalCoachMessage,
    startNewPersonalConversation,
    stopPersonalCoachTurn,
    takeWaitingQuestion,
} = await import("./personalCoachTurns");
const { coachConnectionsAtom, coachSelectionAtom, MAX_QUESTION_CHARS } = await import("./coach");
const {
    coachNotebookRevisionAtom,
    consumePlanProposalReviewRequest,
    PLAN_PROPOSAL_REQUEST_MAX_AGE_MS,
    placePlanProposalReviewRequest,
    planProposalReviewRequestAtom,
    resetPlanProposalRequestTimerForTests,
} = await import("@/components/coach/coachPageState");
const { coachConnectionHandlesAtom, coachEnabledAtom, coachUsableAtom, refreshCoachUsableAtom } =
    await import("./coachAvailability");
const { PERSONAL_COACH_INTRO_DISMISSED_KEY, personalCoachIntroDismissedAtom } =
    await import("./personalCoachIntro");
const { clearPageContextRegistryForTests, registerPageContextProvider } =
    await import("./pageContext");
const { coachWritesAtom, UNREADABLE_COACH_WRITES } = await import("./atoms/coachWrites");

function makeNotebookListResult(total: number): NotebookListResult {
    return {
        entries: [],
        total,
        counts: {
            principles: 0,
            lessons: 0,
            notes: 0,
            gameNotes: 0,
            coachNotes: total,
            procedures: 0,
        },
        focusCount: 0,
        groups: [],
        latestBackupDate: null,
    };
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
    resetPersonalTurnForTests();
    resetPlanProposalRequestTimerForTests();
    clearPageContextRegistryForTests();
    mocks.coachAvailable.mockResolvedValue(true);
    mocks.coachConnectionHandles.mockResolvedValue(["conn-1"]);
    mocks.prepareNativeRead.mockResolvedValue("ticket-1");
    mocks.cancelNativeRead.mockResolvedValue(undefined);
    mocks.notebookListCoachChanges.mockResolvedValue([]);
    mocks.notebookListEntries.mockResolvedValue(makeNotebookListResult(0));
    mocks.reviewCacheQueryReviewedWindow.mockResolvedValue({ rows: [], cut: false });
});

describe("personalCoach availability & persistence", () => {
    test("the Coach is usable with any existing connection; acceptance is asked per connection later", async () => {
        const store = createStore();
        store.sub(coachEnabledAtom, () => {});
        await vi.waitFor(() => expect(store.get(coachEnabledAtom)).toBe(true));

        await store.set(refreshCoachUsableAtom);
        expect(store.get(coachConnectionHandlesAtom)).toEqual(["conn-1"]);
        // No notice accepted yet: the Coach is usable all the same.
        expect(store.get(coachUsableAtom)).toBe(true);

        mocks.coachConnectionHandles.mockResolvedValueOnce([]);
        await store.set(refreshCoachUsableAtom);
        expect(store.get(coachUsableAtom)).toBe(false);
    });

    test("personalCoachIntroDismissedAtom validates storage and treats absent/invalid as false", () => {
        const store1 = createStore();
        expect(store1.get(personalCoachIntroDismissedAtom)).toBe(false);

        localStorage.setItem(PERSONAL_COACH_INTRO_DISMISSED_KEY, "not-valid-json{{{");
        const store2 = createStore();
        expect(store2.get(personalCoachIntroDismissedAtom)).toBe(false);

        localStorage.setItem(PERSONAL_COACH_INTRO_DISMISSED_KEY, JSON.stringify("yes"));
        const store3 = createStore();
        expect(store3.get(personalCoachIntroDismissedAtom)).toBe(false);

        store3.set(personalCoachIntroDismissedAtom, true);
        expect(store3.get(personalCoachIntroDismissedAtom)).toBe(true);
        const store4 = createStore();
        store4.sub(personalCoachIntroDismissedAtom, () => {});
        expect(store4.get(personalCoachIntroDismissedAtom)).toBe(true);
    });

    test("boundPersonalConversation enforces message count and 192 KiB byte cap, and personalHistory keeps completed, stopped and failed exchanges", () => {
        const many = Array.from({ length: MAX_PERSONAL_MESSAGES + 10 }, (_, i) => ({
            id: `m-${i}`,
            role: "user" as const,
            text: `msg ${i}`,
        }));
        const bounded = boundPersonalConversation({ id: "c1", messages: many });
        expect(bounded.messages.length).toBe(MAX_PERSONAL_MESSAGES);

        // Byte cap (192 KiB = 196,608 bytes since step 19; UTF-16 chars * 2).
        const bigMessages = Array.from({ length: 10 }, (_, i) => ({
            id: `big-${i}`,
            role: "user" as const,
            text: "x".repeat(24_000), // 48,000 bytes each -> 10 = 480,000 bytes > 196,608
        }));
        const byteBounded = boundPersonalConversation({ id: "c-bytes", messages: bigMessages });
        expect(byteBounded.messages.length).toBe(4); // 4 * 48,000 = 192,000 <= 196,608
        expect(byteBounded.messages[0].id).toBe("big-6");
        // A 32,000-character question with its answer stays whole beside the one before it.
        const questionnaire = boundPersonalConversation({
            id: "c-long",
            messages: [
                { id: "q1", role: "user" as const, text: "q".repeat(32_000) },
                { id: "q2", role: "user" as const, text: "r".repeat(32_000) },
            ],
        });
        expect(questionnaire.messages.map((m) => m.id)).toEqual(["q1", "q2"]);

        const history = personalHistory({
            id: "c2",
            messages: [
                { id: "u1", role: "user", text: "q1" },
                { id: "a1", role: "assistant", text: "ans1", state: "completed" },
                { id: "u2", role: "user", text: "q2" },
                { id: "a2", role: "assistant", text: "partial", state: "cancelled" },
                { id: "u3", role: "user", text: "q3" },
                { id: "a3", role: "assistant", text: "", state: "failed", error: "network" },
            ],
        });
        expect(history).toEqual([
            { role: "user", text: "q1" },
            { role: "assistant", text: "ans1" },
            { role: "user", text: "q2" },
            { role: "assistant", text: "partial", stopped: true },
            { role: "user", text: "q3" },
            { role: "assistant", text: "", failed: true },
        ]);
    });

    describe("a failed exchange in personalHistory (f-20261224-53)", () => {
        type End = CoachError | "answered" | "stopped" | "stopped with words";
        const answerFields = (end: End) =>
            end === "answered"
                ? { text: "ok", state: "completed" as const }
                : end === "stopped" || end === "stopped with words"
                  ? { text: end === "stopped" ? "" : "Half an", state: "cancelled" as const }
                  : { text: "", state: "failed" as const, error: end };
        /** The questions the next request carries after `asked`, each question with its end. */
        const questionsAfter = (...asked: [string, End][]) =>
            personalHistory({
                id: "c",
                messages: asked.flatMap(([text, end], index): PersonalMessage[] => [
                    { id: `u${index}`, role: "user", text },
                    { id: `a${index}`, role: "assistant", ...answerFields(end) },
                ]),
            })
                .filter((message) => message.role === "user")
                .map((message) => message.text);

        test.each(["contentFiltered", "imagesUnsupported", "invalidInput"] as const)(
            "a question refused with %s is not sent again",
            (error) => {
                expect(questionsAfter(["q1", "answered"], ["q2", error])).toEqual(["q1"]);
            },
        );

        test("a question stays while others fail for reasons of their own", () => {
            expect(
                questionsAfter(
                    ["plan", "rateLimited"],
                    ["try again", "network"],
                    ["now?", "answered"],
                ),
            ).toEqual(["plan", "try again", "now?"]);
        });

        test("a question survives one failure that may be an outage, also of its retry", () => {
            expect(questionsAfter(["plan", "providerFailure"])).toEqual(["plan"]);
            expect(
                questionsAfter(["plan", "rateLimited"], ["try again", "providerFailure"]),
            ).toEqual(["plan", "try again"]);
        });

        test("a question the provider never takes is left out, whatever failed between", () => {
            expect(questionsAfter(["long", "providerFailure"], ["b", "providerFailure"])).toEqual([
                "b",
            ]);
            expect(
                questionsAfter(
                    ["long", "providerFailure"],
                    ["b", "rateLimited"],
                    ["c", "providerFailure"],
                ),
            ).toEqual(["b", "c"]);
            // It first failed for another reason, so its refusal shows only in the later ones.
            expect(
                questionsAfter(
                    ["long", "rateLimited"],
                    ["b", "providerFailure"],
                    ["c", "providerFailure"],
                ),
            ).toEqual(["c"]);
            // A question too long for the model stays for another model, and goes at the second
            // refusal, so a short one after it is not refused for its length.
            expect(questionsAfter(["long", "requestTooLong"])).toEqual(["long"]);
            expect(questionsAfter(["long", "requestTooLong"], ["short", "requestTooLong"])).toEqual(
                ["short"],
            );
            expect(
                questionsAfter(["long", "providerFailure"], ["short", "contentFiltered"]),
            ).toEqual([]);
        });

        test("a failure counts also when its answer broke off after some words", () => {
            const brokenOff = (id: string, text: string): PersonalMessage[] => [
                { id: `u-${id}`, role: "user", text },
                {
                    id: `a-${id}`,
                    role: "assistant",
                    text: "Half an",
                    state: "failed",
                    error: "providerFailure",
                },
            ];
            const history = personalHistory({
                id: "c",
                messages: [...brokenOff("1", "long"), ...brokenOff("2", "b")],
            });
            expect(history).toEqual([
                { role: "user", text: "b" },
                { role: "assistant", text: "Half an", failed: true },
            ]);
        });

        test("a request the provider took starts the count again", () => {
            for (const end of ["answered", "stopped with words"] as const) {
                expect(
                    questionsAfter(
                        ["plan", "providerFailure"],
                        ["b", end],
                        ["c", "providerFailure"],
                    ),
                ).toEqual(["plan", "b", "c"]);
            }
            expect(
                questionsAfter(
                    ["plan", "providerFailure"],
                    ["b", "stopped"],
                    ["c", "providerFailure"],
                ),
            ).toEqual(["b", "c"]);
        });

        test("a question left out stays out after later answers, which never held it", () => {
            const refused: [string, End][] = [
                ["long", "providerFailure"],
                ["b", "providerFailure"],
                ["c", "answered"],
            ];
            expect(questionsAfter(...refused)).toEqual(["b", "c"]);
            expect(questionsAfter(...refused, ["d", "providerFailure"], ["e", "answered"])).toEqual(
                ["b", "c", "d", "e"],
            );
            // A conversation stored by a build that did not send failed questions: the answer to
            // "b" says nothing about "long", which goes after two new failures.
            expect(
                questionsAfter(
                    ["long", "providerFailure"],
                    ["b", "answered"],
                    ["c", "providerFailure"],
                    ["d", "providerFailure"],
                    ["e", "answered"],
                ),
            ).toEqual(["b", "d", "e"]);
        });
    });
});

describe("an answer's game links in the window's conversation (step 9)", () => {
    const game: PersonalGameLink = {
        sourceId: "src",
        contentId: "a".repeat(64),
        rowNumberHint: 3,
        players: "Me – Elena",
        dateKey: "20261120",
        analysisKey: "b".repeat(64),
    };
    const marked = "You lost to Elena [[game:aaaaaaaaaaaa]] and to Ali [[game:bbbbbbbbbbbb]].";

    test("the history sends the answer's text with every game mark as written", () => {
        const history = personalHistory({
            id: "c",
            messages: [
                { id: "u", role: "user", text: "Show me my most recent loss." },
                {
                    id: "a",
                    role: "assistant",
                    text: marked,
                    state: "completed",
                    // The second mark did not resolve: it is gone from what is shown, not from the text.
                    segments: [
                        { type: "text", text: "You lost to Elena " },
                        { type: "game", game },
                        { type: "text", text: " and to Ali ." },
                    ],
                },
            ],
        });
        expect(history).toEqual([
            { role: "user", text: "Show me my most recent loss." },
            { role: "assistant", text: marked },
        ]);
    });

    test("an answer is measured with its segments", () => {
        // Short texts whose segments are long: ten of them pass the 96 KiB bound only by their segments.
        const answer = (index: number) => ({
            id: `a-${index}`,
            role: "assistant" as const,
            state: "completed" as const,
            text: "short",
            segments: [{ type: "text" as const, text: "x".repeat(10_000) }],
        });
        const bounded = boundPersonalConversation({
            id: "c",
            messages: Array.from({ length: 10 }, (_, index) => answer(index)),
        });
        expect(bounded.messages.length).toBeLessThan(10);
        expect(bounded.messages.at(-1)?.id).toBe("a-9");
    });

    const OVER_THE_BOUND = MAX_PERSONAL_SEGMENTS + 1;

    test("an answer over the segment bound keeps its words, and a game link adds none", () => {
        const segments: PersonalSegment[] = Array.from({ length: OVER_THE_BOUND + 1 }, (_, index) =>
            index % 3 === 0
                ? { type: "text", text: "a " }
                : index % 3 === 1
                  ? { type: "game", game }
                  : { type: "line", san: ["Nf3", "Nc6"], uci: ["g1f3", "b8c6"], startFen: null },
        );
        const [fitted] = boundPersonalConversation({
            id: "c",
            messages: [
                {
                    id: "a",
                    role: "assistant",
                    state: "completed",
                    text: marked,
                    segments,
                },
            ],
        }).messages;
        expect(fitted).toMatchObject({ text: marked });
        const shown = fitted.role === "assistant" ? fitted.segments : undefined;
        expect(shown).toHaveLength(1);
        expect(shown?.[0]).toEqual({
            type: "text",
            // The texts and lines alternate with as many links, which add nothing.
            text: "a Nf3 Nc6".repeat((OVER_THE_BOUND + 1) / 3),
        });
    });

    const studio: PersonalSegment = {
        type: "studio",
        link: { target: "page:library", label: "Library" },
    };
    const repertoire: PersonalSegment = {
        type: "repertoire",
        link: { fileKey: "f", fileName: "Dutch", chapter: null },
    };

    test("an answer with every mark the native side allows keeps its parts", () => {
        // 80 lines, 80 moves of the game, 60 game, 12 puzzle and 12 repertoire links, 12
        // links to Studio, with prose before, between and after.
        const marks: PersonalSegment[] = [
            ...Array<PersonalSegment>(80).fill({
                type: "line",
                san: ["Nf3"],
                uci: ["g1f3"],
                startFen: null,
            }),
            ...Array<PersonalSegment>(80).fill({
                type: "gameMove",
                halfMoves: 1,
                san: "e4",
                startFen: null,
                fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
            }),
            ...Array<PersonalSegment>(60).fill({ type: "game", game }),
            ...Array<PersonalSegment>(12).fill({
                type: "puzzle",
                puzzle: { session: "s", attempt: 1, puzzleId: 1 },
            }),
            ...Array<PersonalSegment>(12).fill(repertoire),
            ...Array<PersonalSegment>(12).fill(studio),
        ];
        const prose: PersonalSegment = { type: "text", text: " " };
        const segments = [prose, ...marks.flatMap((mark) => [mark, prose])];
        const [kept] = boundPersonalConversation({
            id: "c",
            messages: [{ id: "a", role: "assistant", state: "completed", text: "x", segments }],
        }).messages;
        expect(kept).toMatchObject({ segments });
    });

    test("an answer over the segment bound keeps the names of the places of Studio it links", () => {
        const segments: PersonalSegment[] = Array.from({ length: OVER_THE_BOUND }, (_, index) =>
            index % 2 === 0 ? { type: "text", text: "in " } : studio,
        );
        const [fitted] = boundPersonalConversation({
            id: "c",
            messages: [{ id: "a", role: "assistant", state: "completed", text: "x", segments }],
        }).messages;
        const shown = fitted.role === "assistant" ? fitted.segments : undefined;
        expect(shown).toEqual([
            { type: "text", text: `${"in Library".repeat((OVER_THE_BOUND - 1) / 2)}in ` },
        ]);
    });

    test("an answer over the segment bound loses its repertoire links and adds no words for them", () => {
        const segments: PersonalSegment[] = Array.from({ length: OVER_THE_BOUND }, (_, index) =>
            index % 2 === 0 ? { type: "text", text: "a" } : repertoire,
        );
        const [fitted] = boundPersonalConversation({
            id: "c",
            messages: [{ id: "a", role: "assistant", state: "completed", text: "x", segments }],
        }).messages;
        const shown = fitted.role === "assistant" ? fitted.segments : undefined;
        expect(shown).toEqual([{ type: "text", text: "a".repeat((OVER_THE_BOUND + 1) / 2) }]);
    });

    test("an answer over the segment bound keeps a move of the game as its number and move", () => {
        const segments: PersonalSegment[] = Array.from({ length: OVER_THE_BOUND }, (_, index) =>
            index % 2 === 0
                ? { type: "text", text: " " }
                : {
                      type: "gameMove",
                      halfMoves: 38,
                      san: "hxg5",
                      startFen: null,
                      fen: "8/8/8/6p1/8/8/8/k6K w - - 0 20",
                  },
        );
        const [fitted] = boundPersonalConversation({
            id: "c",
            messages: [{ id: "a", role: "assistant", state: "completed", text: "x", segments }],
        }).messages;
        const shown = fitted.role === "assistant" ? fitted.segments : undefined;
        expect(shown).toEqual([
            { type: "text", text: `${" 19...hxg5".repeat((OVER_THE_BOUND - 1) / 2)} ` },
        ]);
    });

    test("an answer over the segment bound keeps where a line of another moment starts", () => {
        const segments: PersonalSegment[] = Array.from({ length: OVER_THE_BOUND }, (_, index) =>
            index % 2 === 0
                ? { type: "text", text: " " }
                : {
                      type: "line",
                      san: ["Kb2", "Kg2"],
                      uci: ["a1b2", "h1g2"],
                      startFen: "8/8/8/6p1/8/8/8/k6K b - - 0 25",
                  },
        );
        const [fitted] = boundPersonalConversation({
            id: "c",
            messages: [{ id: "a", role: "assistant", state: "completed", text: "x", segments }],
        }).messages;
        const shown = fitted.role === "assistant" ? fitted.segments : undefined;
        expect(shown).toEqual([
            { type: "text", text: `${" 25...Kb2 Kg2".repeat((OVER_THE_BOUND - 1) / 2)} ` },
        ]);
    });
});

describe("personalCoachTurns lifecycle (C5, Carried item 1)", () => {
    test("turn stays running after terminal event and ends only when command settles", async () => {
        const store = createStore();
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
        const engine = {
            engine: { id: { id: "e" }, kind: "engine" },
            engineId: "e",
            uciOptions: [],
        };
        // The player opens another Library while the question is prepared.
        mocks.turnEngine.mockImplementationOnce(async () => {
            store.set(fileWorkspaceAtom, { id: { id: "later" }, kind: "fileWorkspace" });
            return engine;
        });

        const cmd = deferred<PersonalTurnUpdate>();
        let capturedTurnId = "";
        mocks.personalTurn.mockImplementation((turnId: string) => {
            capturedTurnId = turnId;
            return cmd.promise;
        });

        const library = { id: { id: "library" }, kind: "fileWorkspace" } as const;
        store.set(fileWorkspaceAtom, library);
        const sendPromise = sendPersonalCoachMessage(store, {
            question: "How is my week?",
            connection: "conn-1",
            model: "gpt-test",
            effort: null,
            language: "en-US",
            page: "coach",
        });

        await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledOnce());
        // The turn carries the review rules version the games look-ups filter by (step 4b, D11).
        expect(mocks.personalTurn.mock.calls[0][2].rulesVersion).toBe(REVIEW_RULES_VERSION);
        // A question without a board carries the Coach's engine.
        expect(mocks.personalTurn.mock.calls[0][2].engine).toEqual(engine);
        // And the Library its repertoire was read from, which a job started in it belongs to.
        expect(mocks.personalTurn.mock.calls[0][2].workspace).toBe(fileWorkspaceKey(library));

        // Stream activity and text.
        applyPersonalTurnEvent(store, {
            turn: capturedTurnId,
            update: { type: "activity", source: "lookingUp", text: "tactics" },
        });
        expect(store.get(personalRunningTurnAtom)?.activity).toEqual({
            source: "lookingUp",
            text: "tactics",
        });

        applyPersonalTurnEvent(store, {
            turn: capturedTurnId,
            update: { type: "text", delta: "Good progress." },
        });
        expect(store.get(personalRunningTurnAtom)?.text).toBe("Good progress.");

        // Terminal event does NOT end the personal turn (C5).
        applyPersonalTurnEvent(store, {
            turn: capturedTurnId,
            update: { type: "completed", text: "Good progress.", segments: [] },
        });
        expect(store.get(personalRunningTurnAtom)).not.toBeNull();
        expect(activePersonalTurnCount()).toBe(1);

        // Command settles -> turn ends and exchange is added.
        cmd.resolve({
            type: "completed",
            text: "Good progress.",
            segments: [{ type: "text", text: "Good progress." }],
        });
        await sendPromise;

        expect(store.get(personalRunningTurnAtom)).toBeNull();
        expect(activePersonalTurnCount()).toBe(0);
        const msgs = store.get(personalConversationAtom).messages;
        expect(msgs).toHaveLength(2);
        expect(msgs[1]).toMatchObject({
            role: "assistant",
            text: "Good progress.",
            state: "completed",
        });
    });

    test("an answer keeps the tasks the Coach proposed, not yet added (step 20, D)", async () => {
        const store = createStore();
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
        const tasksProposal = {
            reason: "Light before Saturday.",
            tasks: [
                {
                    date: "2026-12-10",
                    title: "Tactics",
                    minutes: 20,
                    areaId: null,
                    areaName: null,
                    materialId: null,
                    materialTitle: null,
                },
            ],
        };
        mocks.personalTurn.mockResolvedValue({
            type: "completed",
            text: "Here.",
            segments: [{ type: "text", text: "Here." }],
            tasksProposal,
        });
        await sendPersonalCoachMessage(store, {
            question: "Plan my week",
            connection: "conn-1",
            model: "gpt-test",
            effort: null,
            language: "en-US",
            page: "coach",
        });
        const answer = store.get(personalConversationAtom).messages[1];
        expect(answer.role === "assistant" && answer.tasksProposal).toEqual(tasksProposal);
    });

    test("an answer keeps its message to the developer, and the next question carries it", async () => {
        const store = createStore();
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
        const feedback = {
            feedbackType: "bug",
            text: "No clock.",
            message: "Suggested: No clock.",
        };
        mocks.personalTurn.mockResolvedValue({
            type: "completed",
            text: "Here.",
            segments: [{ type: "text", text: "Here." }],
            feedback,
        });
        const ask = () =>
            sendPersonalCoachMessage(store, {
                question: "Where is the clock?",
                connection: "conn-1",
                model: "gpt-test",
                effort: null,
                language: "en-US",
                page: "coach",
            });
        await ask();
        const answer = store.get(personalConversationAtom).messages[1];
        expect(answer.role === "assistant" && answer.feedback).toEqual(feedback);
        await ask();
        const [first, second] = mocks.personalTurn.mock.calls.map((call) => call[2]);
        expect(first).not.toHaveProperty("feedback");
        expect(second.feedback).toEqual([{ text: "No clock.", answer: "open" }]);
    });

    test("the turn carries the conversation's id, and a new conversation sends a new one", async () => {
        const store = createStore();
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
        mocks.personalTurn.mockResolvedValue({
            type: "completed",
            text: "Answer.",
            segments: [{ type: "text", text: "Answer." }],
        });
        const send = (question: string) =>
            sendPersonalCoachMessage(store, {
                question,
                connection: "conn-1",
                model: "gpt-test",
                effort: null,
                language: "en-US",
                page: "coach",
            });

        const first = store.get(personalConversationAtom).id;
        await send("First?");
        await send("Second?");
        // Both questions of one conversation carry its id; the native side keys its transcript
        // and the provider's cache key by it (step 7, S2).
        expect(mocks.personalTurn.mock.calls[0][2].conversation).toBe(first);
        expect(mocks.personalTurn.mock.calls[1][2].conversation).toBe(first);
        expect(mocks.personalTurn.mock.calls[1][2].history).toEqual([
            { role: "user", text: "First?" },
            { role: "assistant", text: "Answer." },
        ]);

        startNewPersonalConversation(store);
        const second = store.get(personalConversationAtom).id;
        expect(second).not.toBe(first);
        await send("Third?");
        expect(mocks.personalTurn.mock.calls[2][2].conversation).toBe(second);
        expect(mocks.personalTurn.mock.calls[2][2].history).toEqual([]);
    });

    test("a question's pictures go with its turn once; a failed turn keeps them with the question", async () => {
        const store = createStore();
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
        const picture = "data:image/jpeg;base64,/9j/AAAA";
        const send = (question: string, pictures?: string[]) =>
            sendPersonalCoachMessage(store, {
                question,
                ...(pictures ? { pictures } : {}),
                connection: "conn-1",
                model: "gpt-test",
                effort: null,
                language: "en-US",
                page: "coach",
            });
        mocks.personalTurn.mockResolvedValueOnce({
            type: "completed",
            text: "A rook ending.",
            segments: [{ type: "text", text: "A rook ending." }],
        });
        await send("What is on this board?", [picture]);
        expect(mocks.personalTurn.mock.calls[0][2].pictures).toEqual([picture]);

        mocks.personalTurn.mockResolvedValueOnce({
            type: "failed",
            error: "providerFailure",
            text: "",
        });
        await send("And this one?", [picture, picture]);
        const next = mocks.personalTurn.mock.calls[1][2];
        expect(next.pictures).toEqual([picture, picture]);
        expect(next.history[0]).toEqual({
            role: "user",
            text: "What is on this board?",
            pictures: 1,
        });
        // The failed question keeps its pictures, so the composer can put them back.
        const messages = store.get(personalConversationAtom).messages;
        expect(messages.at(-2)).toMatchObject({ role: "user", pictures: [picture, picture] });
        expect(messages.at(-1)).toMatchObject({ role: "assistant", state: "failed" });
    });

    test("rejection keeps streamed text and ends as cancelled after Stop, failed otherwise", async () => {
        const store = createStore();
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);

        // Case 1: Stop requested, then command rejects -> cancelled with streamed text kept.
        const cmd1 = deferred<PersonalTurnUpdate>();
        let turnId1 = "";
        mocks.personalTurn.mockImplementationOnce((id: string) => {
            turnId1 = id;
            return cmd1.promise;
        });
        const p1 = sendPersonalCoachMessage(store, {
            question: "Q1",
            connection: "conn-1",
            model: "gpt-test",
            effort: null,
            language: "en-US",
            page: "coach",
        });
        await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(1));
        applyPersonalTurnEvent(store, {
            turn: turnId1,
            update: { type: "text", delta: "Partial answer" },
        });
        stopPersonalCoachTurn(store);
        expect(mocks.cancelNativeRead).toHaveBeenCalledWith("ticket-1");
        cmd1.reject(new CoachCommandError("busy"));
        await p1;

        const m1 = store.get(personalConversationAtom).messages;
        expect(m1[1]).toMatchObject({
            role: "assistant",
            text: "Partial answer",
            state: "cancelled",
        });

        // Case 2: No stop, command rejects -> failed with streamed text kept.
        const cmd2 = deferred<PersonalTurnUpdate>();
        let turnId2 = "";
        mocks.personalTurn.mockImplementationOnce((id: string) => {
            turnId2 = id;
            return cmd2.promise;
        });
        const p2 = sendPersonalCoachMessage(store, {
            question: "Q2",
            connection: "conn-1",
            model: "gpt-test",
            effort: null,
            language: "en-US",
            page: "coach",
        });
        await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(2));
        applyPersonalTurnEvent(store, {
            turn: turnId2,
            update: { type: "text", delta: "Before error" },
        });
        cmd2.reject(new CoachCommandError("network"));
        await p2;

        const m2 = store.get(personalConversationAtom).messages;
        expect(m2[3]).toMatchObject({
            role: "assistant",
            text: "Before error",
            state: "failed",
            error: "network",
            model: "gpt-test",
        });
    });

    test.each([
        { type: "cancelled" },
        { type: "failed", error: "network" },
        { type: "completed" },
    ] as const)(
        "resolved marks stay through a new round and an early end, and a finished answer replaces them: $type",
        async (end) => {
            const store = createStore();
            store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
            const command = deferred<PersonalTurnUpdate>();
            let turn = "";
            mocks.personalTurn.mockImplementationOnce((id: string) => {
                turn = id;
                return command.promise;
            });
            const sent = sendPersonalCoachMessage(store, {
                question: "Which move?",
                connection: "conn-1",
                model: "gpt-test",
                effort: null,
                language: "en-US",
                page: "coach",
            });
            await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(1));
            const move = (san: string): PersonalSegment => ({
                type: "gameMove",
                halfMoves: 1,
                san,
                startFen: null,
                fen: `after ${san}`,
            });
            const marks = (...sans: string[]): PersonalTurnUpdate => ({
                type: "marks",
                marks: sans.map((san) => ({ written: `move:1.${san}`, segment: move(san) })),
            });
            const apply = (update: PersonalTurnUpdate) =>
                applyPersonalTurnEvent(store, { turn, update });
            apply(marks("e4"));
            apply({ type: "text", delta: "First [[move:1.e4]]" });
            apply({ type: "reset" });
            apply({ type: "text", delta: "Then [[move:1.d4]] [[move:1.c4]]" });
            apply(marks("d4"));
            expect([...(store.get(personalRunningTurnAtom)?.marks?.keys() ?? [])]).toEqual([
                "move:1.e4",
                "move:1.d4",
            ]);

            const text = "Then [[move:1.d4]] [[move:1.c4]]";
            const decided: PersonalSegment[] = [{ type: "text", text: "Then 1.d4 1.c4" }];
            command.resolve(
                end.type === "completed" ? { ...end, text, segments: decided } : { ...end, text },
            );
            await sent;
            expect(store.get(personalConversationAtom).messages[1]).toMatchObject({
                state: end.type,
                text,
                // The finished answer decides, whatever was shown while it was written.
                segments:
                    end.type === "completed"
                        ? decided
                        : [
                              { type: "text", text: "Then " },
                              move("d4"),
                              { type: "text", text: " 1.c4" },
                          ],
            });
        },
    );

    test("Carried item 1: revoking acceptance during reservation cancels ticket and ends turn as cancelled", async () => {
        const store = createStore();
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);

        const reserve = deferred<string>();
        mocks.prepareNativeRead.mockReturnValueOnce(reserve.promise);

        const p = sendPersonalCoachMessage(store, {
            question: "Q",
            connection: "conn-1",
            model: "gpt-test",
            effort: null,
            language: "en-US",
            page: "coach",
        });

        await vi.waitFor(() => expect(mocks.prepareNativeRead).toHaveBeenCalledOnce());
        // Revoke acceptance while reservation is in flight.
        store.set(personalCoachNoticeAcceptedAtom, []);
        reserve.resolve("ticket-revoked");
        await p;

        expect(mocks.cancelNativeRead).toHaveBeenCalledWith("ticket-revoked");
        expect(mocks.personalTurn).not.toHaveBeenCalled();
        const msgs = store.get(personalConversationAtom).messages;
        expect(msgs[1]).toMatchObject({ state: "cancelled", text: "" });
    });

    test("New conversation cancels running turn and ignores its late answer", async () => {
        const store = createStore();
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);

        const cmd = deferred<PersonalTurnUpdate>();
        mocks.personalTurn.mockReturnValueOnce(cmd.promise);

        const p = sendPersonalCoachMessage(store, {
            question: "Old question",
            connection: "conn-1",
            model: "gpt-test",
            effort: null,
            language: "en-US",
            page: "coach",
        });
        await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledOnce());
        startNewPersonalConversation(store);
        expect(mocks.cancelNativeRead).toHaveBeenCalledWith("ticket-1");
        cmd.resolve({ type: "completed", text: "Late answer", segments: [] });
        await p;

        expect(store.get(personalConversationAtom).messages).toEqual([]);
    });

    test("covers prepare cancellation, acceptance revocation during prepare, prepareNativeRead failure, unknown turn events, reset event, and rejected orphaned command", async () => {
        const store = createStore();
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);

        // 1. Cancelled window read during loadGamesDigest cancels the turn before prepareNativeRead / personalTurn.
        mocks.reviewCacheQueryReviewedWindow.mockRejectedValueOnce(
            Object.assign(new Error("cancelled"), { code: "cancelled" }),
        );
        await sendPersonalCoachMessage(store, {
            question: "Digest cancelled",
            connection: "conn-1",
            model: "gpt-test",
            effort: null,
            language: "en-US",
            page: "coach",
        });
        expect(mocks.prepareNativeRead).not.toHaveBeenCalled();
        expect(mocks.personalTurn).not.toHaveBeenCalled();
        expect(store.get(personalConversationAtom).messages.at(-1)).toMatchObject({
            state: "cancelled",
            text: "",
        });

        // 2. Revoking acceptance during prepare (loadGamesDigest) cancels before prepareNativeRead.
        const digestWait = deferred<{ rows: never[]; cut: boolean }>();
        mocks.reviewCacheQueryReviewedWindow.mockReturnValueOnce(digestWait.promise);
        const pRevoke = sendPersonalCoachMessage(store, {
            question: "Revoked during digest",
            connection: "conn-1",
            model: "gpt-test",
            effort: null,
            language: "en-US",
            page: "coach",
        });
        store.set(personalCoachNoticeAcceptedAtom, []);
        digestWait.resolve({ rows: [], cut: false });
        await pRevoke;
        expect(mocks.prepareNativeRead).not.toHaveBeenCalled();
        expect(store.get(personalConversationAtom).messages.at(-1)).toMatchObject({
            state: "cancelled",
        });

        // 3. prepareNativeRead rejection ends turn with busy.
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
        mocks.prepareNativeRead.mockRejectedValueOnce(new Error("busy"));
        await sendPersonalCoachMessage(store, {
            question: "Busy ticket",
            connection: "conn-1",
            model: "gpt-test",
            effort: null,
            language: "en-US",
            page: "coach",
        });
        expect(store.get(personalConversationAtom).messages.at(-1)).toMatchObject({
            state: "failed",
            error: "busy",
        });

        // 4. Unknown turn id event is ignored, reset event clears streamed text, and rejected orphaned command drops cleanly.
        const cmd = deferred<PersonalTurnUpdate>();
        let liveId = "";
        mocks.personalTurn.mockImplementationOnce((id: string) => {
            liveId = id;
            return cmd.promise;
        });
        const pOrphan = sendPersonalCoachMessage(store, {
            question: "Stream then reset then orphan",
            connection: "conn-1",
            model: "gpt-test",
            effort: null,
            language: "en-US",
            page: "coach",
        });
        await vi.waitFor(() => expect(liveId).not.toBe(""));
        applyPersonalTurnEvent(store, {
            turn: "other-turn-id",
            update: { type: "text", delta: "WRONG" },
        });
        expect(store.get(personalRunningTurnAtom)?.text).toBe("");

        applyPersonalTurnEvent(store, {
            turn: liveId,
            update: { type: "text", delta: "First round" },
        });
        expect(store.get(personalRunningTurnAtom)?.text).toBe("First round");

        applyPersonalTurnEvent(store, {
            turn: liveId,
            update: { type: "reset" },
        });
        expect(store.get(personalRunningTurnAtom)?.text).toBe("");
        // What was shown stays shown above the next round (f-20261215-16).
        expect(store.get(personalRunningTurnAtom)?.earlier).toEqual(["First round"]);

        startNewPersonalConversation(store);
        cmd.reject(new CoachCommandError("network"));
        await pOrphan;
        expect(store.get(personalConversationAtom).messages).toEqual([]);
        expect(store.get(personalRunningTurnAtom)).toBeNull();
    });

    test("Decision C: unexpected throw during prepare finishes with failed answer and keeps question visible", async () => {
        const store = createStore();
        const { createAiTurnController } = await import("./aiTurnController");
        type TestAnswer = {
            id: string;
            role: "assistant";
            text: string;
            state: "completed" | "failed" | "cancelled";
            error?: string;
        };
        type TestRunning = AiRunningTurnIdentity & {
            question: string;
            text: string;
            stopping: boolean;
            orphaned: boolean;
        };
        const controller = createAiTurnController<
            { question: string },
            void,
            TestAnswer,
            TestRunning,
            { type: "done" | "failed" | "cancelled"; text: string; error?: string },
            { type: "done" | "failed" | "cancelled"; text: string; error?: string }
        >({
            label: "test-prepare-throw",
            conversationAtom: personalConversationAtom as never,
            runningTurnAtom: personalRunningTurnAtom as never,
            boundConversation: (c) => c,
            createRunningTurn: ({ question }) => ({
                question,
                text: "",
                stopping: false,
                orphaned: false,
            }),
            prepare: async () => {
                throw new Error("boom in prepare");
            },
            invokeCommand: async () => ({ type: "done", text: "ok" }),
            isTerminalUpdate: (
                _u,
            ): _u is { type: "done" | "failed" | "cancelled"; text: string; error?: string } =>
                true,
            applyRunningEvent: (cur) => cur,
            answerOf: (u) => ({
                id: "a1",
                role: "assistant",
                text: u.text,
                state: u.type === "done" ? "completed" : u.type,
                error: u.error,
            }),
            cancelledUpdate: (text) => ({ type: "cancelled", text }),
            busyUpdate: () => ({ type: "failed", text: "", error: "busy" }),
            onCommandReject: ({ streamedText }) => ({
                type: "failed",
                text: streamedText,
                error: "unknown",
            }),
        });

        await controller.send(store, { question: "Keep me visible" });
        const msgs = store.get(personalConversationAtom).messages;
        expect(msgs).toHaveLength(2);
        expect(msgs[0]).toMatchObject({ role: "user", text: "Keep me visible" });
        expect(msgs[1]).toMatchObject({ role: "assistant", state: "failed", error: "unknown" });
        expect(store.get(personalRunningTurnAtom)).toBeNull();
    });

    test("C3b: sends kind alone without provider, sends sanitized text with provider, and snapshots once at send time", async () => {
        const store = createStore();
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);

        // 1. Page without a provider sends its kind alone (pageText undefined).
        mocks.personalTurn.mockResolvedValueOnce({
            type: "completed",
            text: "Answer 1",
            segments: [{ type: "text", text: "Answer 1" }],
        });
        await sendPersonalCoachMessage(store, {
            question: "What page am I on?",
            connection: "conn-1",
            model: "gpt-test",
            effort: null,
            language: "en-US",
            page: "library",
        });
        expect(mocks.personalTurn).toHaveBeenLastCalledWith(
            expect.any(String),
            "ticket-1",
            expect.objectContaining({
                page: "library",
                pageText: undefined,
            }),
        );

        // 2. Page with provider captures text once when sent, unchanged by later page/provider change during async waits.
        let currentSection = "Section: My games\nWindow:\tLast 30 games";
        const providerSpy = vi.fn(() => currentSection);
        registerPageContextProvider("coach", providerSpy);

        const digestWait = deferred<{ rows: never[]; cut: boolean }>();
        mocks.reviewCacheQueryReviewedWindow.mockReturnValueOnce(digestWait.promise);
        mocks.personalTurn.mockResolvedValueOnce({
            type: "completed",
            text: "Answer 2",
            segments: [{ type: "text", text: "Answer 2" }],
        });

        const sendPromise = sendPersonalCoachMessage(store, {
            question: "Explain these numbers",
            connection: "conn-1",
            model: "gpt-test",
            effort: null,
            language: "en-US",
            page: "coach",
        });

        // Provider was already asked once synchronously when the question was sent.
        expect(providerSpy).toHaveBeenCalledTimes(1);

        // Player switches section/page while the digest query is still in flight.
        currentSection = "Section: Notebook\nTab: Notes";
        clearPageContextRegistryForTests();

        digestWait.resolve({ rows: [], cut: false });
        await sendPromise;

        expect(providerSpy).toHaveBeenCalledTimes(1);
        expect(mocks.personalTurn).toHaveBeenLastCalledWith(
            expect.any(String),
            "ticket-1",
            expect.objectContaining({
                page: "coach",
                pageText: "Section: My games\nWindow: Last 30 games",
            }),
        );
    });
});

function sampleChange(overrides: Partial<CoachChangeRecord> = {}): CoachChangeRecord {
    return {
        entryDate: null,
        id: "chg-1",
        changedAt: 1732876800000,
        turnId: "turn-1",
        action: "written",
        entryId: "entry-1",
        entryKind: "coachNote",
        entryTitle: "Goal: 1900 rapid",
        undone: false,
        canUndo: true,
        ...overrides,
    };
}

describe("game-note and game-comment writing on the turn request and earlier answers' changes (areas 1 and 2)", () => {
    const sendOpts = (question: string) => ({
        question,
        connection: "conn-1",
        model: "gpt-test",
        effort: null,
        language: "en-US",
        page: "coach" as const,
    });
    const completed = {
        type: "completed",
        text: "Done.",
        segments: [{ type: "text", text: "Done." }],
    } satisfies PersonalTurnUpdate;

    test("the turn carries the write switch: on by default, off once the player switched it off", async () => {
        const store = createStore();
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
        mocks.personalTurn.mockResolvedValue(completed);
        await sendPersonalCoachMessage(store, sendOpts("Q1"));
        const input = (call: number) => mocks.personalTurn.mock.calls[call][2];
        expect(input(0).writesGameNotes).toBe(true);
        expect(input(0).writesGameComments).toBe(true);
        expect(input(0).writesTraining).toBe(true);
        store.set(coachWritesAtom, {
            version: 3,
            gameNotes: false,
            gameComments: true,
            training: false,
        });
        await sendPersonalCoachMessage(store, sendOpts("Q2"));
        expect(input(1).writesGameNotes).toBe(false);
        expect(input(1).writesGameComments).toBe(true);
        expect(input(1).writesTraining).toBe(false);
        store.set(coachWritesAtom, {
            version: 3,
            gameNotes: true,
            gameComments: false,
            training: true,
        });
        await sendPersonalCoachMessage(store, sendOpts("Q3"));
        expect(input(2).writesGameNotes).toBe(true);
        expect(input(2).writesGameComments).toBe(false);
        store.set(coachWritesAtom, UNREADABLE_COACH_WRITES);
        await sendPersonalCoachMessage(store, sendOpts("Q4"));
        expect(input(3).writesGameNotes).toBe(false);
        expect(input(3).writesGameComments).toBe(false);
        expect(input(3).writesTraining).toBe(false);
    });

    test("a settled turn reads an earlier answer's loaded changes again and bumps the notebook once they were undone", async () => {
        const store = createStore();
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
        const written = sampleChange({ id: "chg-1", entryKind: "gameNote" });
        const turns: string[] = [];
        mocks.personalTurn.mockImplementation((id: string) => {
            turns.push(id);
            return Promise.resolve(completed);
        });
        mocks.notebookListCoachChanges.mockImplementation(async (turnId: string) =>
            turnId === turns[0] ? [turns.length > 1 ? { ...written, undone: true } : written] : [],
        );
        await sendPersonalCoachMessage(store, sendOpts("Write the note"));
        await vi.waitFor(() =>
            expect(store.get(personalConversationAtom).messages[1]).toMatchObject({
                changes: { status: "loaded", changes: [written] },
            }),
        );
        const before = store.get(coachNotebookRevisionAtom);
        await sendPersonalCoachMessage(store, sendOpts("Undo that"));
        await vi.waitFor(() =>
            expect(store.get(personalConversationAtom).messages[1]).toMatchObject({
                changes: { status: "loaded", changes: [{ id: "chg-1", undone: true }] },
            }),
        );
        expect(mocks.notebookListCoachChanges).toHaveBeenCalledWith(turns[0]);
        expect(store.get(coachNotebookRevisionAtom)).toBeGreaterThan(before);
    });

    test("an undo by hand reads the loaded changes of every answer again", async () => {
        const store = createStore();
        const older = sampleChange({ id: "chg-older", turnId: "turn-1", canUndo: false });
        const newer = sampleChange({ id: "chg-newer", turnId: "turn-2" });
        const answer = (id: string, turnId: string, change: CoachChangeRecord) => ({
            id,
            role: "assistant" as const,
            text: "",
            state: "completed" as const,
            turnId,
            changes: { status: "loaded" as const, changes: [change] },
        });
        store.set(personalConversationAtom, {
            id: "conv-1",
            messages: [answer("a1", "turn-1", older), answer("a2", "turn-2", newer)],
        });
        const readAgain: Record<string, CoachChangeRecord> = {
            "turn-1": { ...older, canUndo: true },
            "turn-2": { ...newer, undone: true, canUndo: false },
        };
        mocks.notebookListCoachChanges.mockImplementation(async (turnId: string) => [
            readAgain[turnId],
        ]);
        const before = store.get(coachNotebookRevisionAtom);

        refreshAfterCoachUndo(store);

        await vi.waitFor(() =>
            expect(store.get(personalConversationAtom).messages).toMatchObject([
                { changes: { changes: [readAgain["turn-1"]] } },
                { changes: { changes: [readAgain["turn-2"]] } },
            ]),
        );
        expect(store.get(coachNotebookRevisionAtom)).toBeGreaterThan(before);
    });

    test("a settled turn makes the Coach page read the notebook again even when no shown answer changed", async () => {
        // The Coach may have undone an answer of an earlier conversation, which this window no
        // longer shows.
        const store = createStore();
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
        mocks.personalTurn.mockResolvedValue(completed);
        mocks.notebookListCoachChanges.mockResolvedValue([]);
        const before = store.get(coachNotebookRevisionAtom);
        await sendPersonalCoachMessage(store, sendOpts("Undo the notes of yesterday"));
        expect(store.get(coachNotebookRevisionAtom)).toBe(before + 1);
    });
});

describe("personalCoachTurns change log loading (C5, phase 4)", () => {
    test("asks notebookListCoachChanges after completed, cancelled, failed and rejected turns with streamed text kept", async () => {
        const store = createStore();
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);

        const sendOpts = (question: string) => ({
            question,
            connection: "conn-1",
            model: "gpt-test",
            effort: null,
            language: "en-US",
            page: "coach" as const,
        });

        // 1. Completed turn
        const c1 = sampleChange({ id: "chg-completed", entryTitle: "Completed note" });
        let t1 = "";
        mocks.personalTurn.mockImplementationOnce((id: string) => {
            t1 = id;
            return Promise.resolve({
                type: "completed",
                text: "Done.",
                segments: [{ type: "text", text: "Done." }],
            } satisfies PersonalTurnUpdate);
        });
        mocks.notebookListCoachChanges.mockResolvedValueOnce([c1]);
        await sendPersonalCoachMessage(store, sendOpts("Q1"));
        await vi.waitFor(() => {
            const msg = store.get(personalConversationAtom).messages.at(-1);
            expect(msg?.role === "assistant" && msg.changes?.status === "loaded").toBe(true);
        });
        expect(mocks.notebookListCoachChanges).toHaveBeenCalledWith(t1);
        expect(store.get(personalConversationAtom).messages.at(-1)).toMatchObject({
            state: "completed",
            turnId: t1,
            changes: { status: "loaded", changes: [c1] },
        });

        // 2. Cancelled turn
        const c2 = sampleChange({ id: "chg-cancelled", entryTitle: "Cancelled note" });
        let t2 = "";
        mocks.personalTurn.mockImplementationOnce((id: string) => {
            t2 = id;
            return Promise.resolve({
                type: "cancelled",
                text: "Halfway",
            } satisfies PersonalTurnUpdate);
        });
        mocks.notebookListCoachChanges.mockResolvedValueOnce([c2]);
        await sendPersonalCoachMessage(store, sendOpts("Q2"));
        await vi.waitFor(() => {
            const msg = store.get(personalConversationAtom).messages.at(-1);
            expect(msg?.role === "assistant" && msg.changes?.status === "loaded").toBe(true);
        });
        expect(mocks.notebookListCoachChanges).toHaveBeenCalledWith(t2);
        expect(store.get(personalConversationAtom).messages.at(-1)).toMatchObject({
            state: "cancelled",
            text: "Halfway",
            turnId: t2,
            changes: { status: "loaded", changes: [c2] },
        });

        // 3. Failed turn
        const c3 = sampleChange({ id: "chg-failed", entryTitle: "Failed note" });
        let t3 = "";
        mocks.personalTurn.mockImplementationOnce((id: string) => {
            t3 = id;
            return Promise.resolve({
                type: "failed",
                error: "network",
                text: "Before fail",
            } satisfies PersonalTurnUpdate);
        });
        mocks.notebookListCoachChanges.mockResolvedValueOnce([c3]);
        await sendPersonalCoachMessage(store, sendOpts("Q3"));
        await vi.waitFor(() => {
            const msg = store.get(personalConversationAtom).messages.at(-1);
            expect(msg?.role === "assistant" && msg.changes?.status === "loaded").toBe(true);
        });
        expect(mocks.notebookListCoachChanges).toHaveBeenCalledWith(t3);
        expect(store.get(personalConversationAtom).messages.at(-1)).toMatchObject({
            state: "failed",
            error: "network",
            text: "Before fail",
            turnId: t3,
            changes: { status: "loaded", changes: [c3] },
        });

        // 4. Rejected command (with streamed text kept)
        const c4 = sampleChange({ id: "chg-rejected", entryTitle: "Rejected note" });
        const cmdReject = deferred<PersonalTurnUpdate>();
        let t4 = "";
        mocks.personalTurn.mockImplementationOnce((id: string) => {
            t4 = id;
            return cmdReject.promise;
        });
        mocks.notebookListCoachChanges.mockResolvedValueOnce([c4]);
        const p4 = sendPersonalCoachMessage(store, sendOpts("Q4"));
        await vi.waitFor(() => expect(t4).not.toBe(""));
        applyPersonalTurnEvent(store, {
            turn: t4,
            update: { type: "text", delta: "Streamed before reject" },
        });
        cmdReject.reject(new CoachCommandError("providerFailure"));
        await p4;
        await vi.waitFor(() => {
            const msg = store.get(personalConversationAtom).messages.at(-1);
            expect(msg?.role === "assistant" && msg.changes?.status === "loaded").toBe(true);
        });
        expect(mocks.notebookListCoachChanges).toHaveBeenCalledWith(t4);
        expect(store.get(personalConversationAtom).messages.at(-1)).toMatchObject({
            state: "failed",
            error: "providerFailure",
            text: "Streamed before reject",
            turnId: t4,
            changes: { status: "loaded", changes: [c4] },
        });
    });

    test("puts changes under their own message after a later turn, drops when gone, and lets newer request replace older", async () => {
        const store = createStore();
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);

        const changes1 = deferred<CoachChangeRecord[]>();
        const changes2 = deferred<CoachChangeRecord[]>();
        mocks.notebookListCoachChanges
            .mockReturnValueOnce(changes1.promise)
            .mockReturnValueOnce(changes2.promise);

        mocks.personalTurn
            .mockResolvedValueOnce({
                type: "completed",
                text: "Answer 1",
                segments: [{ type: "text", text: "Answer 1" }],
            })
            .mockResolvedValueOnce({
                type: "completed",
                text: "Answer 2",
                segments: [{ type: "text", text: "Answer 2" }],
            });

        await sendPersonalCoachMessage(store, {
            question: "First",
            connection: "conn-1",
            model: "gpt-test",
            effort: null,
            language: "en-US",
            page: "coach",
        });
        const firstAnswerId = store.get(personalConversationAtom).messages[1].id;

        // Send a second turn while the first turn's changes request is still pending.
        await sendPersonalCoachMessage(store, {
            question: "Second",
            connection: "conn-1",
            model: "gpt-test",
            effort: null,
            language: "en-US",
            page: "coach",
        });
        const secondAnswerId = store.get(personalConversationAtom).messages[3].id;

        // Resolve first turn's changes after the second turn has already settled.
        const c1 = sampleChange({ id: "chg-first", entryTitle: "First turn note" });
        const c2 = sampleChange({ id: "chg-second", entryTitle: "Second turn note" });
        changes1.resolve([c1]);
        changes2.resolve([c2]);

        await vi.waitFor(() => {
            const msgs = store.get(personalConversationAtom).messages;
            expect(msgs[1]).toMatchObject({
                id: firstAnswerId,
                changes: { status: "loaded", changes: [c1] },
            });
            expect(msgs[3]).toMatchObject({
                id: secondAnswerId,
                changes: { status: "loaded", changes: [c2] },
            });
        });

        // Newer request for the same message replaces an older in-flight request.
        const oldRetry = deferred<CoachChangeRecord[]>();
        const newRetry = deferred<CoachChangeRecord[]>();
        mocks.notebookListCoachChanges
            .mockReturnValueOnce(oldRetry.promise)
            .mockReturnValueOnce(newRetry.promise);

        const pOld = loadPersonalTurnChanges(store, firstAnswerId, "turn-first");
        const pNew = loadPersonalTurnChanges(store, firstAnswerId, "turn-first");
        const newerChange = sampleChange({ id: "chg-newer", entryTitle: "Newer result" });
        const staleChange = sampleChange({ id: "chg-stale", entryTitle: "Stale result" });
        newRetry.resolve([newerChange]);
        await pNew;
        oldRetry.resolve([staleChange]);
        await pOld;

        expect(store.get(personalConversationAtom).messages[1]).toMatchObject({
            id: firstAnswerId,
            changes: { status: "loaded", changes: [newerChange] },
        });

        // A list read again unchanged leaves the notebook alone; one whose undone state moved (the
        // Coach undid it in a later turn, area 1) bumps coachNotebookRevisionAtom so an open
        // Notebook tab reloads.
        const revBefore = store.get(coachNotebookRevisionAtom);
        mocks.notebookListCoachChanges.mockResolvedValueOnce([newerChange]);
        await loadPersonalTurnChanges(store, firstAnswerId, "turn-first");
        expect(store.get(coachNotebookRevisionAtom)).toBe(revBefore);
        mocks.notebookListCoachChanges.mockResolvedValueOnce([{ ...newerChange, undone: true }]);
        await loadPersonalTurnChanges(store, firstAnswerId, "turn-first");
        expect(store.get(coachNotebookRevisionAtom)).toBe(revBefore + 1);

        // Dropped when the message is gone (New conversation).
        const lateReq = deferred<CoachChangeRecord[]>();
        mocks.notebookListCoachChanges.mockReturnValueOnce(lateReq.promise);
        const pDrop = loadPersonalTurnChanges(store, firstAnswerId, "turn-first");
        startNewPersonalConversation(store);
        lateReq.resolve([c1]);
        await pDrop;
        expect(store.get(personalConversationAtom).messages).toEqual([]);
    });

    test("failed and cancelled change requests both end in status failed (with retry), never an empty list", async () => {
        const store = createStore();
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);

        // 1. Storage failure -> status: "failed"
        mocks.personalTurn.mockResolvedValueOnce({
            type: "completed",
            text: "Answer",
            segments: [{ type: "text", text: "Answer" }],
        });
        mocks.notebookListCoachChanges.mockRejectedValueOnce(new NotebookCommandError("storage"));
        await sendPersonalCoachMessage(store, {
            question: "Q",
            connection: "conn-1",
            model: "gpt-test",
            effort: null,
            language: "en-US",
            page: "coach",
        });
        await vi.waitFor(() => {
            expect(store.get(personalConversationAtom).messages[1]).toMatchObject({
                changes: { status: "failed" },
            });
        });

        // 2. Cancelled request -> status: "failed" (never empty list)
        const answerId = store.get(personalConversationAtom).messages[1].id;
        mocks.notebookListCoachChanges.mockRejectedValueOnce(new NotebookCommandError("cancelled"));
        await loadPersonalTurnChanges(store, answerId, "turn-cancel-req");
        expect(store.get(personalConversationAtom).messages[1]).toMatchObject({
            changes: { status: "failed" },
        });
    });

    test("completed turn attaches planProposal to the answer message and re-checks setup", async () => {
        const store = createStore();
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);

        const proposal: PersonalPlanProposal = {
            goal: "Reach 1900",
            note: "Focus on endgames",
            areas: [{ name: "Endgames", weeklyTargetMinutes: 90, activities: [] }],
            weeklyQuestions: ["What worked?"],
            monthlyQuestions: ["What improved?"],
        };
        mocks.personalTurn.mockResolvedValueOnce({
            type: "completed",
            text: "Here is a plan.",
            segments: [{ type: "text", text: "Here is a plan." }],
            planProposal: proposal,
        });
        mocks.notebookListEntries.mockResolvedValueOnce(makeNotebookListResult(1));

        await sendPersonalCoachMessage(store, {
            question: "Propose a plan",
            connection: "conn-1",
            model: "gpt-test",
            effort: null,
            language: "en-US",
            page: "coach",
        });

        expect(store.get(personalConversationAtom).messages[1]).toMatchObject({
            role: "assistant",
            state: "completed",
            text: "Here is a plan.",
            planProposal: proposal,
        });
        await vi.waitFor(() => {
            expect(store.get(personalSetupCheckAtom)).toEqual({ status: "hasNotes" });
        });
    });

    test("setup check runs again on new conversation, ignores stale answers, and offers no setup on cancel or error", async () => {
        const store = createStore();

        const firstCheck = deferred<NotebookListResult>();
        const secondCheck = deferred<NotebookListResult>();
        mocks.notebookListEntries
            .mockReturnValueOnce(firstCheck.promise)
            .mockReturnValueOnce(secondCheck.promise);

        const p1 = checkPersonalCoachSetup(store);
        expect(store.get(personalSetupCheckAtom)).toEqual({ status: "checking" });

        // Starting a new conversation triggers a fresh check, invalidating the first.
        startNewPersonalConversation(store);
        expect(mocks.notebookListEntries).toHaveBeenCalledTimes(2);
        expect(mocks.notebookListEntries).toHaveBeenLastCalledWith({
            kind: "coachNote",
            includeArchived: false,
            search: null,
            limit: 1,
            offset: 0,
        });

        // Second check resolves with no notes -> needsSetup.
        secondCheck.resolve(makeNotebookListResult(0));
        await vi.waitFor(() => {
            expect(store.get(personalSetupCheckAtom)).toEqual({ status: "needsSetup" });
        });

        // Late answer from first check says hasNotes -> ignored!
        firstCheck.resolve(makeNotebookListResult(5));
        await p1;
        expect(store.get(personalSetupCheckAtom)).toEqual({ status: "needsSetup" });

        // A cancelled repeat keeps the settled answer (step 10, U4).
        mocks.notebookListEntries.mockRejectedValueOnce(new NotebookCommandError("cancelled"));
        await checkPersonalCoachSetup(store);
        expect(store.get(personalSetupCheckAtom)).toEqual({ status: "needsSetup" });

        // Damaged store records error code, also over a settled answer (shows one line, offers
        // no setup).
        mocks.notebookListEntries.mockRejectedValueOnce(new NotebookCommandError("damaged"));
        await checkPersonalCoachSetup(store);
        expect(store.get(personalSetupCheckAtom)).toEqual({ status: "error", code: "damaged" });

        // A cancelled check after an error offers nothing (idle).
        mocks.notebookListEntries.mockRejectedValueOnce(new NotebookCommandError("cancelled"));
        await checkPersonalCoachSetup(store);
        expect(store.get(personalSetupCheckAtom)).toEqual({ status: "idle" });
    });

    describe("a repeated setup check keeps its settled answer (step 10, U4)", () => {
        test.each(["needsSetup", "hasNotes"] as const)(
            "a repeat from %s keeps that answer until its own answer arrives",
            async (settled) => {
                const store = createStore();
                store.set(personalSetupCheckAtom, { status: settled });
                const answer = deferred<NotebookListResult>();
                mocks.notebookListEntries.mockReturnValueOnce(answer.promise);

                const check = checkPersonalCoachSetup(store);
                expect(store.get(personalSetupCheckAtom)).toEqual({ status: settled });

                const total = settled === "needsSetup" ? 2 : 0;
                answer.resolve(makeNotebookListResult(total));
                await check;
                expect(store.get(personalSetupCheckAtom)).toEqual({
                    status: total === 0 ? "needsSetup" : "hasNotes",
                });
            },
        );

        test("a late answer of an older check changes nothing", async () => {
            const store = createStore();
            store.set(personalSetupCheckAtom, { status: "needsSetup" });
            const older = deferred<NotebookListResult>();
            const newer = deferred<NotebookListResult>();
            mocks.notebookListEntries
                .mockReturnValueOnce(older.promise)
                .mockReturnValueOnce(newer.promise);

            const first = checkPersonalCoachSetup(store);
            const second = checkPersonalCoachSetup(store);
            newer.resolve(makeNotebookListResult(0));
            await second;
            older.resolve(makeNotebookListResult(3));
            await first;
            expect(store.get(personalSetupCheckAtom)).toEqual({ status: "needsSetup" });
        });

        test.each([[{ status: "idle" }], [{ status: "error", code: "damaged" }]] as const)(
            "a check from %o goes through checking",
            async (start) => {
                const store = createStore();
                store.set(personalSetupCheckAtom, start);
                const answer = deferred<NotebookListResult>();
                mocks.notebookListEntries.mockReturnValueOnce(answer.promise);

                const check = checkPersonalCoachSetup(store);
                expect(store.get(personalSetupCheckAtom)).toEqual({ status: "checking" });
                answer.resolve(makeNotebookListResult(1));
                await check;
                expect(store.get(personalSetupCheckAtom)).toEqual({ status: "hasNotes" });
            },
        );

        test("a cancelled newer check of two overlapping ones ends in idle, never in checking", async () => {
            const store = createStore();
            const older = deferred<NotebookListResult>();
            mocks.notebookListEntries
                .mockReturnValueOnce(older.promise)
                .mockRejectedValueOnce(new NotebookCommandError("cancelled"));

            const first = checkPersonalCoachSetup(store);
            expect(store.get(personalSetupCheckAtom)).toEqual({ status: "checking" });
            await checkPersonalCoachSetup(store);
            expect(store.get(personalSetupCheckAtom)).toEqual({ status: "idle" });
            older.resolve(makeNotebookListResult(0));
            await first;
            expect(store.get(personalSetupCheckAtom)).toEqual({ status: "idle" });
        });

        test("a cancelled repeat from hasNotes keeps hasNotes", async () => {
            const store = createStore();
            store.set(personalSetupCheckAtom, { status: "hasNotes" });
            mocks.notebookListEntries.mockRejectedValueOnce(new NotebookCommandError("cancelled"));
            await checkPersonalCoachSetup(store);
            expect(store.get(personalSetupCheckAtom)).toEqual({ status: "hasNotes" });
        });

        test("a damaged store during a repeat from needsSetup gives the error", async () => {
            const store = createStore();
            store.set(personalSetupCheckAtom, { status: "needsSetup" });
            mocks.notebookListEntries.mockRejectedValueOnce(new NotebookCommandError("damaged"));
            await checkPersonalCoachSetup(store);
            expect(store.get(personalSetupCheckAtom)).toEqual({ status: "error", code: "damaged" });
        });
    });

    test("setup check runs again when an orphaned turn settles so a note written in flight clears the setup offer", async () => {
        const store = createStore();
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);

        const turnDeferred = deferred<PersonalTurnUpdate>();
        mocks.personalTurn.mockReturnValueOnce(turnDeferred.promise);
        // 1st notebookListEntries (from startNewPersonalConversation): still 0 notes while turn is in flight.
        // 2nd notebookListEntries (from orphaned turn settling): now 1 note exists.
        mocks.notebookListEntries
            .mockResolvedValueOnce(makeNotebookListResult(0))
            .mockResolvedValueOnce(makeNotebookListResult(1));

        const turnPromise = sendPersonalCoachMessage(store, {
            question: "Note my 1900 goal",
            connection: "conn-1",
            model: "gpt-test",
            effort: null,
            language: "en-US",
            page: "coach",
        });
        await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledOnce());

        // Start a new conversation while the turn is running -> orphans the turn and checks setup (still 0).
        startNewPersonalConversation(store);
        await vi.waitFor(() => {
            expect(store.get(personalSetupCheckAtom)).toEqual({ status: "needsSetup" });
        });

        // Orphaned turn settles after writing a note -> does NOT append or load changes,
        // but DOES re-run checkPersonalCoachSetup so needsSetup becomes hasNotes.
        turnDeferred.resolve({ type: "cancelled", text: "" });
        await turnPromise;

        expect(store.get(personalConversationAtom).messages).toEqual([]);
        expect(mocks.notebookListCoachChanges).not.toHaveBeenCalled();
        await vi.waitFor(() => {
            expect(store.get(personalSetupCheckAtom)).toEqual({ status: "hasNotes" });
        });
    });

    test("plan proposal review request is consumed once and dropped after its 30s lifetime", () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(1_000);
            const store = createStore();
            const proposal: PersonalPlanProposal = {
                goal: "Improve tactics",
                note: "",
                areas: [{ name: "Tactics", weeklyTargetMinutes: 60, activities: [] }],
                weeklyQuestions: [],
                monthlyQuestions: [],
            };

            // 1. Consumed once, cancelling its scheduled drop timer.
            const placed = placePlanProposalReviewRequest(store, proposal, null);
            expect(store.get(planProposalReviewRequestAtom)).toEqual(placed);

            vi.advanceTimersByTime(4_000);
            const firstConsume = consumePlanProposalReviewRequest(store);
            expect(firstConsume).toEqual(placed);
            expect(store.get(planProposalReviewRequestAtom)).toBeNull();
            expect(consumePlanProposalReviewRequest(store)).toBeNull();

            // 2. Dropped automatically when the 30s timer fires before consumption.
            placePlanProposalReviewRequest(store, proposal, null);
            expect(store.get(planProposalReviewRequestAtom)).not.toBeNull();
            vi.advanceTimersByTime(PLAN_PROPOSAL_REQUEST_MAX_AGE_MS);
            expect(store.get(planProposalReviewRequestAtom)).toBeNull();

            // 3. Dropped on consumption if 30s already elapsed according to system clock.
            const placed3 = placePlanProposalReviewRequest(store, proposal, null);
            vi.setSystemTime(placed3.createdAt + PLAN_PROPOSAL_REQUEST_MAX_AGE_MS);
            expect(consumePlanProposalReviewRequest(store)).toBeNull();
            expect(store.get(planProposalReviewRequestAtom)).toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });
});

describe("a question that waits for the running answer (2026-12-10)", () => {
    const base = {
        connection: "conn-1",
        model: "gpt-test",
        effort: null,
        language: "en-US",
        page: "coach" as const,
    };

    async function startRunning(store: ReturnType<typeof createStore>) {
        const cmd = deferred<PersonalTurnUpdate>();
        mocks.personalTurn.mockReturnValueOnce(cmd.promise);
        const sent = sendPersonalCoachMessage(store, { ...base, question: "First" });
        await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledOnce());
        return { cmd, sent };
    }

    test("questions sent while it runs join into one and go out when the answer completes", async () => {
        const store = createStore();
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
        const { cmd, sent } = await startRunning(store);

        expect(
            addWaitingQuestion(store, { ...base, question: "Second", pictures: ["data:a"] }),
        ).toBeNull();
        expect(
            addWaitingQuestion(store, {
                ...base,
                model: "gpt-newer",
                question: "Third",
                pictures: ["data:b"],
            }),
        ).toBeNull();
        expect(store.get(personalWaitingQuestionAtom)).toMatchObject({
            request: { question: "Second\n\nThird", pictures: ["data:a", "data:b"] },
        });

        const asked = store.get(personalWaitingQuestionAtom)?.request.asked;
        expect(asked).toBeGreaterThan(store.get(personalRunningTurnAtom)!.asked);

        let askedWhenGoingOut: number | undefined;
        mocks.personalTurn.mockImplementationOnce(async () => {
            askedWhenGoingOut = store.get(personalRunningTurnAtom)?.asked;
            return { type: "completed", text: "B", segments: [] };
        });
        cmd.resolve({ type: "completed", text: "A", segments: [] });
        await sent;

        await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(2));
        const next = mocks.personalTurn.mock.calls[1][2];
        expect(next.question).toBe("Second\n\nThird");
        expect(next.pictures).toEqual(["data:a", "data:b"]);
        // The newest question's choices go out.
        expect(next.model).toBe("gpt-newer");
        expect(store.get(personalWaitingQuestionAtom)).toBeNull();
        // It was shown when it was asked: going out moves no reader (f-20261215-16).
        expect(askedWhenGoingOut).toBe(asked);
        await vi.waitFor(() => expect(activePersonalTurnCount()).toBe(0));
        expect(store.get(personalConversationAtom).messages.map((m) => m.text)).toEqual([
            "First",
            "A",
            "Second\n\nThird",
            "B",
        ]);
    });

    test("pictures alone join a waiting question, and come back to a draft, without blank lines", async () => {
        const store = createStore();
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
        const { cmd, sent } = await startRunning(store);
        const waitingText = () => store.get(personalWaitingQuestionAtom)?.request.question;

        addWaitingQuestion(store, { ...base, question: "", pictures: ["data:a"] });
        expect(waitingText()).toBe("");
        store.set(personalDraftAtom, "Typed meanwhile");
        expect(returnWaitingQuestion(store)).toBe(true);
        expect(store.get(personalDraftAtom)).toBe("Typed meanwhile");

        addWaitingQuestion(store, { ...base, question: "", pictures: ["data:a"] });
        addWaitingQuestion(store, { ...base, question: "Second" });
        expect(waitingText()).toBe("Second");
        addWaitingQuestion(store, { ...base, question: "", pictures: ["data:b"] });
        expect(store.get(personalWaitingQuestionAtom)).toMatchObject({
            request: { question: "Second", pictures: ["data:a", "data:b"] },
        });
        takeWaitingQuestion(store);
        stopPersonalCoachTurn(store);
        cmd.reject(new CoachCommandError("cancelled"));
        await sent;
    });

    test("a failed answer gives it back to the composer before the draft and sends nothing", async () => {
        const store = createStore();
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
        const { cmd, sent } = await startRunning(store);
        addWaitingQuestion(store, { ...base, question: "Second", pictures: ["data:a"] });
        store.set(personalDraftAtom, "Typed meanwhile");

        cmd.reject(new CoachCommandError("network"));
        await sent;

        expect(store.get(personalWaitingQuestionAtom)).toBeNull();
        expect(store.get(personalDraftAtom)).toBe("Second\n\nTyped meanwhile");
        expect(store.get(personalReturnedPicturesAtom)).toEqual(["data:a"]);
        expect(mocks.personalTurn).toHaveBeenCalledOnce();
    });

    test("Stop sends it as soon as the answer has stopped, with the stopped question before it", async () => {
        const store = createStore();
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
        const first = await startRunning(store);
        addWaitingQuestion(store, { ...base, question: "Second" });

        store.set(personalDraftAtom, "Typed meanwhile");
        stopPersonalCoachTurn(store);
        // It waits until the turn has settled, and a question sent meanwhile joins it.
        expect(mocks.personalTurn).toHaveBeenCalledOnce();
        addWaitingQuestion(store, { ...base, question: "Third" });
        mocks.personalTurn.mockResolvedValueOnce({ type: "completed", text: "B", segments: [] });
        first.cmd.resolve({ type: "cancelled", text: "Half an ans" });
        await first.sent;

        await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(2));
        expect(mocks.personalTurn.mock.calls[1][2]).toMatchObject({
            question: "Second\n\nThird",
            history: [
                { role: "user", text: "First" },
                { role: "assistant", text: "Half an ans", stopped: true },
            ],
        });
        expect(store.get(personalWaitingQuestionAtom)).toBeNull();
        expect(store.get(personalDraftAtom)).toBe("Typed meanwhile");
        await vi.waitFor(() => expect(activePersonalTurnCount()).toBe(0));
    });

    test("New conversation gives back what waited in the old one", async () => {
        const store = createStore();
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
        const second = await startRunning(store);
        addWaitingQuestion(store, { ...base, question: "Old conversation" });
        startNewPersonalConversation(store);
        expect(store.get(personalDraftAtom)).toBe("Old conversation");
        expect(store.get(personalWaitingQuestionAtom)).toBeNull();
        second.cmd.resolve({ type: "completed", text: "Late", segments: [] });
        await second.sent;
        expect(mocks.personalTurn).toHaveBeenCalledOnce();
    });

    test("a question sent after a new conversation goes out when the old answer has stopped", async () => {
        const store = createStore();
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
        const { cmd, sent } = await startRunning(store);
        startNewPersonalConversation(store);
        const conversation = store.get(personalConversationAtom).id;
        addWaitingQuestion(store, { ...base, question: "For the new conversation" });
        expect(store.get(personalWaitingQuestionAtom)?.afterOrphan).toBe(true);

        mocks.personalTurn.mockResolvedValueOnce({ type: "completed", text: "New", segments: [] });
        cmd.reject(new CoachCommandError("cancelled"));
        await sent;

        await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(2));
        expect(mocks.personalTurn.mock.calls[1][2]).toMatchObject({
            question: "For the new conversation",
            conversation,
        });
    });

    test("gives it back instead of sending when its connection was turned off meanwhile", async () => {
        const store = createStore();
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
        const { cmd, sent } = await startRunning(store);
        addWaitingQuestion(store, { ...base, question: "Second" });
        store.set(personalCoachNoticeAcceptedAtom, []);

        cmd.resolve({ type: "completed", text: "A", segments: [] });
        await sent;

        expect(mocks.personalTurn).toHaveBeenCalledOnce();
        expect(store.get(personalWaitingQuestionAtom)).toBeNull();
        expect(store.get(personalDraftAtom)).toBe("Second");
        expect(store.get(personalConversationAtom).messages).toHaveLength(2);
    });

    test.each([
        ["another page is shown", () => "Section: Training"],
        ["the page is gone", null],
    ])("goes out with the page it was asked about when %s by then", async (_, later) => {
        const store = createStore();
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
        const { cmd, sent } = await startRunning(store);
        let page: string | null = "Section: Notebook";
        registerPageContextProvider("coach", () => page);
        addWaitingQuestion(store, { ...base, question: "Which of these first?" });
        if (later) page = later();
        else clearPageContextRegistryForTests();

        cmd.resolve({ type: "completed", text: "A", segments: [] });
        await sent;

        await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(2));
        expect(mocks.personalTurn.mock.calls[1][2]).toMatchObject({
            page: "coach",
            pageText: "Section: Notebook",
        });
    });

    test("a joined question carries the page of the newest one", async () => {
        const store = createStore();
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
        const { cmd, sent } = await startRunning(store);
        let page = "Section: Notebook";
        registerPageContextProvider("coach", () => page);
        addWaitingQuestion(store, { ...base, question: "Second" });
        page = "Section: Training";
        addWaitingQuestion(store, { ...base, question: "Third" });
        page = "Section: Profile";

        cmd.resolve({ type: "completed", text: "A", segments: [] });
        await sent;

        await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(2));
        expect(mocks.personalTurn.mock.calls[1][2].pageText).toBe("Section: Training");
    });

    test.each([
        ["is still the only one", { "conn-1": "ready" }, 2],
        ["is gone", { "conn-2": "ready" }, 1],
        ["needs a new sign-in", { "conn-1": "signInAgain" }, 1],
        ["is one of two and none is chosen", { "conn-1": "ready", "conn-2": "ready" }, 1],
    ])(
        "with no panel open, a connection that %s decides whether it goes out",
        async (_, listed, turns) => {
            const store = createStore();
            store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
            const { cmd, sent } = await startRunning(store);
            addWaitingQuestion(store, { ...base, question: "Second" });
            mocks.coachConnections.mockResolvedValue(
                Object.entries(listed).map(([handle, status]) => ({ handle, status })),
            );
            await store.set(coachConnectionsAtom);

            cmd.resolve({ type: "completed", text: "A", segments: [] });
            await sent;

            await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(turns));
            await vi.waitFor(() => expect(activePersonalTurnCount()).toBe(0));
            expect(store.get(personalDraftAtom)).toBe(turns === 1 ? "Second" : "");
        },
    );

    test("a page that showed nothing when it was asked is not read again when it goes out", async () => {
        const store = createStore();
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
        const { cmd, sent } = await startRunning(store);
        addWaitingQuestion(store, { ...base, question: "Second" });
        registerPageContextProvider("coach", () => "Section: Training");

        cmd.resolve({ type: "completed", text: "A", segments: [] });
        await sent;

        await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(2));
        expect(mocks.personalTurn.mock.calls[1][2].pageText).toBeUndefined();
    });

    test.each([
        ["connection", { connection: "conn-2", model: null, effort: null }],
        ["model", { connection: "conn-1", model: "gpt-cheap", effort: null }],
        ["effort", { connection: "conn-1", model: "gpt-test", effort: "low" }],
    ])(
        "gives it back instead of sending it to the model left by another %s",
        async (_, selection) => {
            const store = createStore();
            store.set(personalCoachNoticeAcceptedAtom, ["conn-1", "conn-2"]);
            store.set(coachSelectionAtom, {
                connection: "conn-1",
                model: "gpt-test",
                effort: null,
            });
            const { cmd, sent } = await startRunning(store);
            addWaitingQuestion(store, { ...base, question: "Second" });
            store.set(coachSelectionAtom, selection);

            cmd.resolve({ type: "completed", text: "A", segments: [] });
            await sent;

            expect(mocks.personalTurn).toHaveBeenCalledOnce();
            expect(store.get(personalWaitingQuestionAtom)).toBeNull();
            expect(store.get(personalDraftAtom)).toBe("Second");
        },
    );

    test("the same choice arriving as a new object still sends it", async () => {
        const store = createStore();
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
        const chosen = { connection: "conn-1", model: "gpt-test", effort: null };
        store.set(coachSelectionAtom, chosen);
        const { cmd, sent } = await startRunning(store);
        addWaitingQuestion(store, { ...base, question: "Second" });
        store.set(coachSelectionAtom, { ...chosen });

        cmd.resolve({ type: "completed", text: "A", segments: [] });
        await sent;

        await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(2));
        expect(mocks.personalTurn.mock.calls[1][2]).toMatchObject({
            question: "Second",
            connection: "conn-1",
            model: "gpt-test",
        });
    });

    test("gives it back instead of sending when the board tab it was asked from is gone", async () => {
        const store = createStore();
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
        const { cmd, sent } = await startRunning(store);
        // No tree store is cached for this tab any more: it was closed.
        addWaitingQuestion(store, {
            ...base,
            question: "About this position",
            board: { tab: "closed-tab", tree: {} } as never,
        });

        cmd.resolve({ type: "completed", text: "A", segments: [] });
        await sent;

        expect(mocks.personalTurn).toHaveBeenCalledOnce();
        expect(store.get(personalDraftAtom)).toBe("About this position");
    });

    test("refuses a join that is too long or carries too many pictures, and keeps what waits", async () => {
        const store = createStore();
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
        await startRunning(store);
        addWaitingQuestion(store, { ...base, question: "Second", pictures: ["data:a", "data:b"] });
        const before = store.get(personalWaitingQuestionAtom);

        expect(
            addWaitingQuestion(store, { ...base, question: "x".repeat(MAX_QUESTION_CHARS) }),
        ).toBe("tooLong");
        expect(
            addWaitingQuestion(store, {
                ...base,
                question: "More",
                pictures: ["data:c", "data:d"],
            }),
        ).toBe("tooManyPictures");
        expect(store.get(personalWaitingQuestionAtom)).toBe(before);
    });

    test("takes it out to edit or drop, and sends at once when no answer runs any more", async () => {
        const store = createStore();
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
        const { cmd, sent } = await startRunning(store);
        addWaitingQuestion(store, { ...base, question: "Second" });
        expect(returnWaitingQuestion(store)).toBe(true);
        expect(returnWaitingQuestion(store)).toBe(false);
        expect(store.get(personalDraftAtom)).toBe("Second");
        addWaitingQuestion(store, { ...base, question: "Dropped" });
        expect(takeWaitingQuestion(store)?.question).toBe("Dropped");
        expect(store.get(personalWaitingQuestionAtom)).toBeNull();

        cmd.resolve({ type: "completed", text: "A", segments: [] });
        await sent;
        expect(mocks.personalTurn).toHaveBeenCalledOnce();

        mocks.personalTurn.mockResolvedValueOnce({ type: "completed", text: "B", segments: [] });
        expect(addWaitingQuestion(store, { ...base, question: "Late" })).toBeNull();
        expect(store.get(personalWaitingQuestionAtom)).toBeNull();
        await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(2));
        expect(mocks.personalTurn.mock.calls[1][2].question).toBe("Late");
    });
});
