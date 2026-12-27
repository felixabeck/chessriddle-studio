import { expect, test, vi } from "vitest";
import type { AnalysisSegmentInput } from "@/bindings";
import { createGameAnalysisRecorder } from "./gameAnalysisTime";

const MINUTE = 60_000;
const GAME = { gameKey: "key-1", white: "Felix", black: "Rival" };
const NOON = new Date(2026, 11, 9, 12).getTime();

function setup(send = vi.fn(async (_: AnalysisSegmentInput[]) => 1)) {
    let at = NOON;
    const warn = vi.fn();
    const recorder = createGameAnalysisRecorder(send, { now: () => at, warn });
    return {
        send,
        warn,
        recorder,
        /** The player does something `ms` after the last thing. */
        after(ms: number) {
            at += ms;
            recorder.input();
        },
    };
}

const last = (send: ReturnType<typeof setup>["send"]) => send.mock.lastCall![0];

test("counts from input to input, a pause up to ten minutes and none after an hour", async () => {
    const { recorder, send, after } = setup();
    recorder.begin(GAME);
    after(30_000);
    after(25 * MINUTE);
    after(61 * MINUTE);
    after(20_000);
    await recorder.end();
    expect(last(send)).toEqual([
        {
            ...GAME,
            id: expect.any(String),
            lastAt: NOON + 86 * MINUTE + 50_000,
            activeMs: 10 * MINUTE + 50_000,
        },
    ]);
});

test("a game only looked at sends nothing, and input without a game counts nowhere", async () => {
    const { recorder, send, after } = setup();
    after(MINUTE);
    recorder.begin(GAME);
    await recorder.end();
    after(MINUTE);
    await recorder.flush();
    expect(send).not.toHaveBeenCalled();
});

test("sends the whole time of the same segment each time a minute is new", async () => {
    const { recorder, send, after } = setup();
    recorder.begin(GAME);
    after(59_000);
    expect(send).not.toHaveBeenCalled();
    after(2_000);
    await recorder.flush();
    expect(send).toHaveBeenCalledOnce();
    after(5_000);
    await recorder.end();
    expect(send).toHaveBeenCalledTimes(2);
    const [first, second] = send.mock.calls.map(([segments]) => segments[0]);
    expect(second.id).toBe(first.id);
    expect([first.activeMs, second.activeMs]).toEqual([61_000, 66_000]);
    await recorder.flush();
    expect(send).toHaveBeenCalledTimes(2);
});

test("time of a failed send goes out with the next one; the failure is logged once", async () => {
    const { recorder, send, warn, after } = setup();
    send.mockRejectedValueOnce(new Error("busy")).mockRejectedValueOnce(new Error("busy"));
    recorder.begin(GAME);
    after(10_000);
    expect(await recorder.end()).toBe(0);
    await recorder.flush();
    expect(warn).toHaveBeenCalledExactlyOnceWith(
        "Saving the time spent on an own game failed: busy",
    );
    recorder.begin({ ...GAME, gameKey: "key-2" });
    after(5_000);
    expect(await recorder.end()).toBe(1);
    expect(last(send).map(({ gameKey, activeMs }) => [gameKey, activeMs])).toEqual([
        ["key-1", 10_000],
        ["key-2", 5_000],
    ]);
});

test("keeps at most fifty unsent segments", async () => {
    const { recorder, send, warn, after } = setup();
    send.mockRejectedValue(new Error("busy"));
    for (let i = 0; i < 51; i += 1) {
        recorder.begin({ ...GAME, gameKey: `key-${i}` });
        after(1_000);
        await recorder.end();
    }
    // Never more than one call may carry, so the first call that works again saves them all.
    expect(Math.max(...send.mock.calls.map(([segments]) => segments.length))).toBe(50);
    expect(last(send)).toHaveLength(50);
    expect(last(send)[0].gameKey).toBe("key-1");
    expect(warn).toHaveBeenCalledWith(
        "Time spent on an own game could not be saved and was dropped",
    );
});

test("a session that goes on the next day is that day's own", async () => {
    const { recorder, send, after } = setup();
    recorder.begin(GAME);
    after(MINUTE / 2);
    after(24 * 60 * MINUTE);
    after(MINUTE / 2);
    await recorder.end();
    expect(last(send).map(({ activeMs }) => activeMs)).toEqual([MINUTE / 2, MINUTE / 2]);
});
