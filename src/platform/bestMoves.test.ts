import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { BestMovesPayload } from "@/bindings";
import { createBestMovesFeed, RETRY_MS, subscribeBestMoves } from "./bestMoves";

const native = vi.hoisted(() => ({ nextBestMoves: vi.fn(), error: vi.fn() }));
vi.mock("./tauri", () => ({ tauri: { nextBestMoves: native.nextBestMoves } }));
vi.mock("./native", () => ({ error: native.error }));

const result = (progress: number) => ({ progress }) as BestMovesPayload;
type Answer = PromiseWithResolvers<BestMovesPayload[] | null>;

let answers: Answer[];
const next = vi.fn((_reader: string) => {
    const answer: Answer = Promise.withResolvers();
    answers.push(answer);
    return answer.promise;
});
const onError = vi.fn();
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    answers = [];
});
afterEach(() => vi.useRealTimers());

test("one loop asks for all listeners, and asks again after every answer", async () => {
    const subscribe = createBestMovesFeed(next, onError);
    expect(next).not.toHaveBeenCalled();
    const first = vi.fn();
    const second = vi.fn();
    const stopFirst = await subscribe(first);
    await subscribe(second);
    expect(next).toHaveBeenCalledOnce();

    answers[0].resolve([result(1), result(2)]);
    await settle();
    for (const listener of [first, second]) {
        expect(listener.mock.calls).toEqual([[{ payload: result(1) }], [{ payload: result(2) }]]);
    }
    expect(next).toHaveBeenCalledTimes(2);
    expect(next.mock.calls[1]).toEqual(next.mock.calls[0]);

    stopFirst();
    answers[1].resolve([result(3)]);
    await settle();
    expect(first).toHaveBeenCalledTimes(2);
    expect(second).toHaveBeenLastCalledWith({ payload: result(3) });
});

test("a page that another one has replaced stops asking", async () => {
    await createBestMovesFeed(next, onError)(vi.fn());
    answers[0].resolve(null);
    await vi.advanceTimersByTimeAsync(10 * RETRY_MS);
    expect(next).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
});

test("a failed request is reported and repeated after a rest", async () => {
    const listener = vi.fn();
    await createBestMovesFeed(next, onError)(listener);
    const failure = new Error("no answer");
    answers[0].reject(failure);
    await vi.advanceTimersByTimeAsync(RETRY_MS - 1);
    expect(onError).toHaveBeenCalledExactlyOnceWith(failure);
    expect(next).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(next).toHaveBeenCalledTimes(2);
    answers[1].resolve([result(4)]);
    await settle();
    expect(listener).toHaveBeenCalledExactlyOnceWith({ payload: result(4) });
});

test("the engines' results come from the waiting command, and a failure reaches the log", async () => {
    native.nextBestMoves
        .mockRejectedValueOnce(new Error("no answer"))
        .mockResolvedValueOnce([result(5)])
        .mockResolvedValueOnce(null);
    const listener = vi.fn();
    await subscribeBestMoves(listener);
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(native.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("no answer"));
    expect(listener).toHaveBeenCalledExactlyOnceWith({ payload: result(5) });
    expect(native.nextBestMoves).toHaveBeenCalledTimes(3);
});
