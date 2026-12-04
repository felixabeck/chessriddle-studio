import { createStore } from "jotai";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { PersonalToolCall, PersonalToolOutcome } from "@/bindings";

type Listener<T> = (event: { payload: T }) => void;

const mocks = vi.hoisted(() => ({
    requestListeners: [] as Listener<unknown>[],
    cancelListeners: [] as Listener<unknown>[],
    unlistenRequest: vi.fn(),
    unlistenCancel: vi.fn(),
    personalToolAnswer: vi.fn(),
    answerPersonalTool: vi.fn(),
    warnSafely: vi.fn(),
}));

vi.mock("@/platform/tauri", () => ({
    tauri: { personalToolAnswer: mocks.personalToolAnswer },
    tauriSubscriptions: {
        personalToolRequest: async (listener: Listener<unknown>) => {
            mocks.requestListeners.push(listener);
            return mocks.unlistenRequest;
        },
        personalToolCancel: async (listener: Listener<unknown>) => {
            mocks.cancelListeners.push(listener);
            return mocks.unlistenCancel;
        },
    },
}));
vi.mock("@/platform/errors", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    warnSafely: mocks.warnSafely,
}));
vi.mock("@/utils/coach/personalToolHandlers", () => ({
    answerPersonalTool: mocks.answerPersonalTool,
}));

const { servePersonalTools } = await import("./personalToolOwner");

const practice: PersonalToolCall = { kind: "practiceResults", days: 30 };
const request = (turn: string, call: string) =>
    mocks.requestListeners.forEach((listener) =>
        listener({ payload: { turn, call, request: practice } }),
    );
const cancel = (turn: string, call: string) =>
    mocks.cancelListeners.forEach((listener) => listener({ payload: { turn, call } }));

/** Handlers that wait until resolved, with their abort signals. */
function pendingHandlers() {
    const calls: { signal: AbortSignal; resolve: (outcome: PersonalToolOutcome) => void }[] = [];
    mocks.answerPersonalTool.mockImplementation(
        (_atoms: unknown, _request: unknown, signal: AbortSignal) =>
            new Promise<PersonalToolOutcome>((resolve) => calls.push({ signal, resolve })),
    );
    return calls;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("servePersonalTools", () => {
    beforeEach(() => {
        vi.resetAllMocks();
        mocks.requestListeners.length = 0;
        mocks.cancelListeners.length = 0;
        mocks.personalToolAnswer.mockResolvedValue(null);
    });

    test("answers its own turn's requests only, once per call", async () => {
        const calls = pendingHandlers();
        const owner = await servePersonalTools(createStore(), "turn-1");
        request("turn-2", "c1");
        request("turn-1", "c1");
        request("turn-1", "c1");
        expect(calls).toHaveLength(1);
        calls[0].resolve({ kind: "ok", text: "due 2" });
        await flush();
        expect(mocks.personalToolAnswer).toHaveBeenCalledExactlyOnceWith("turn-1", "c1", {
            kind: "ok",
            text: "due 2",
        });
        owner.stop();
    });

    test("a cancel event aborts its handler, whose late outcome is not sent", async () => {
        const calls = pendingHandlers();
        const owner = await servePersonalTools(createStore(), "turn-1");
        request("turn-1", "c1");
        cancel("turn-2", "c1");
        expect(calls[0].signal.aborted).toBe(false);
        cancel("turn-1", "c1");
        expect(calls[0].signal.aborted).toBe(true);
        calls[0].resolve({ kind: "ok", text: "late" });
        await flush();
        expect(mocks.personalToolAnswer).not.toHaveBeenCalled();
        owner.stop();
    });

    test("stop aborts every running handler and unsubscribes, without the cancel event", async () => {
        const calls = pendingHandlers();
        const owner = await servePersonalTools(createStore(), "turn-1");
        request("turn-1", "c1");
        request("turn-1", "c2");
        owner.stop();
        expect(calls.map((call) => call.signal.aborted)).toEqual([true, true]);
        expect(mocks.unlistenRequest).toHaveBeenCalledOnce();
        expect(mocks.unlistenCancel).toHaveBeenCalledOnce();
        // A request after the stop starts nothing.
        request("turn-1", "c3");
        expect(calls).toHaveLength(2);
        owner.stop();
        expect(mocks.unlistenRequest).toHaveBeenCalledOnce();
    });

    test("a refused answer is logged with its turn, call and tool, not thrown", async () => {
        const calls = pendingHandlers();
        mocks.personalToolAnswer.mockRejectedValue(new Error("refused"));
        const owner = await servePersonalTools(createStore(), "turn-1");
        request("turn-1", "c1");
        calls[0].resolve({ kind: "error", code: "unavailable" });
        await flush();
        expect(mocks.personalToolAnswer).toHaveBeenCalledOnce();
        expect(mocks.warnSafely).toHaveBeenCalledExactlyOnceWith(
            expect.stringMatching(/practiceResults answer of call c1 \(turn turn-1\).*refused/),
        );
        owner.stop();
    });

    test("a failed cancel subscription unsubscribes the request listener and throws", async () => {
        const cancelSubscription = vi
            .spyOn(
                await import("@/platform/tauri").then((m) => m.tauriSubscriptions),
                "personalToolCancel",
            )
            .mockRejectedValueOnce(new Error("listen"));
        await expect(servePersonalTools(createStore(), "turn-1")).rejects.toThrow("listen");
        expect(mocks.unlistenRequest).toHaveBeenCalledOnce();
        cancelSubscription.mockRestore();
    });

    test("a handler that throws answers unavailable at once and is logged", async () => {
        mocks.answerPersonalTool.mockRejectedValueOnce(new Error("handler"));
        const owner = await servePersonalTools(createStore(), "turn-1");
        request("turn-1", "c1");
        await flush();
        expect(mocks.personalToolAnswer).toHaveBeenCalledExactlyOnceWith("turn-1", "c1", {
            kind: "error",
            code: "unavailable",
        });
        expect(mocks.warnSafely).toHaveBeenCalledExactlyOnceWith(
            expect.stringMatching(/practiceResults handler of call c1 \(turn turn-1\) failed/),
        );
        owner.stop();
    });
});
