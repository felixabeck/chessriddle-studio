import { getDefaultStore } from "jotai";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { soundVolumeAtom } from "@/state/atoms";

const mocks = vi.hoisted(() => ({
    prepareVoiceClips: vi.fn(),
    port: vi.fn(),
    warn: vi.fn(),
}));
vi.mock("@/platform/tauri", async () => {
    const actual = await vi.importActual<typeof import("@/platform/tauri")>("@/platform/tauri");
    return { ...actual, tauri: { prepareVoiceClips: mocks.prepareVoiceClips } };
});
vi.mock("@/platform/native", () => ({ warn: mocks.warn }));
vi.mock("./sound", () => ({ getSoundServerPort: mocks.port }));

import { CLIP_TIMEOUT_MS, prepareSpeech, speak } from "./voice";

class FakeAudio {
    static last: FakeAudio;
    played: string[] = [];
    src = "";
    volume = 0;
    playbackRate = 1;
    onended: (() => void) | null = null;
    onerror: (() => void) | null = null;
    error = { code: 4 };
    pause = vi.fn();
    play = vi.fn(() => {
        this.played.push(this.src);
        return Promise.resolve();
    });
    constructor() {
        FakeAudio.last = this;
    }
}

const clip = (file: string, gapAfterMs = 0) => ({ file, gapAfterMs });
const callbacks = () => ({ onEnd: vi.fn(), onError: vi.fn() });
const network = { tag: "backend-error", category: "network", message: "network failure" };
const request = { text: "knight f3", locale: "en", rate: 1.25 } as const;

beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("Audio", FakeAudio);
    vi.clearAllMocks();
    mocks.port.mockResolvedValue(4711);
    mocks.warn.mockResolvedValue(undefined);
    mocks.prepareVoiceClips.mockResolvedValue([clip("a.mp3")]);
    getDefaultStore().set(soundVolumeAtom, 0.4);
});
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});
const settle = () => vi.advanceTimersByTimeAsync(0);

test("an announcement plays its recordings in order, with their pauses, and then ends", async () => {
    mocks.prepareVoiceClips.mockResolvedValue([clip("a.mp3", 100), clip("b.mp3")]);
    const report = callbacks();
    speak(request, report);
    await settle();
    const audio = FakeAudio.last;
    expect(mocks.prepareVoiceClips).toHaveBeenCalledWith("en", "knight f3");
    expect(audio.played).toEqual(["http://127.0.0.1:4711/voice/a.mp3"]);
    expect([audio.playbackRate, audio.volume]).toEqual([1.25, 0.4]);
    audio.onended!();
    await vi.advanceTimersByTimeAsync(79);
    expect(audio.played).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(audio.played[1]).toBe("http://127.0.0.1:4711/voice/b.mp3");
    expect(report.onEnd).not.toHaveBeenCalled();
    audio.onended!();
    await settle();
    expect(report.onEnd).toHaveBeenCalledOnce();
    expect(report.onError).not.toHaveBeenCalled();
});

test("a voice that is on is heard while the move sounds are muted", async () => {
    getDefaultStore().set(soundVolumeAtom, 0);
    speak(request, callbacks());
    await settle();
    expect(FakeAudio.last.volume).toBe(1);
});

test("stopping silences the recording and reports nothing", async () => {
    const report = callbacks();
    const stop = speak(request, report);
    await settle();
    stop();
    await vi.advanceTimersByTimeAsync(CLIP_TIMEOUT_MS);
    expect(FakeAudio.last.pause).toHaveBeenCalled();
    expect(report.onEnd).not.toHaveBeenCalled();
    expect(report.onError).not.toHaveBeenCalled();
});

test("stopping in the pause between two recordings plays no second one", async () => {
    mocks.prepareVoiceClips.mockResolvedValue([clip("a.mp3", 100), clip("b.mp3")]);
    const report = callbacks();
    const stop = speak(request, report);
    await settle();
    FakeAudio.last.onended!();
    await settle();
    stop();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(CLIP_TIMEOUT_MS);
    expect(FakeAudio.last.played).toHaveLength(1);
    expect(report.onEnd).not.toHaveBeenCalled();
});

test("a recording that arrives after another announcement began is not played", async () => {
    let arrive!: (clips: unknown) => void;
    mocks.prepareVoiceClips.mockReturnValueOnce(new Promise((resolve) => (arrive = resolve)));
    const first = callbacks();
    speak(request, first);
    speak({ ...request, text: "e4" }, callbacks());
    await settle();
    const audio = FakeAudio.last;
    arrive([clip("late.mp3")]);
    await settle();
    // Only the second announcement ever got a player.
    expect(FakeAudio.last).toBe(audio);
    expect(audio.played).toEqual(["http://127.0.0.1:4711/voice/a.mp3"]);
    expect(first.onEnd).not.toHaveBeenCalled();
});

test.each([
    ["no download", "download", () => mocks.prepareVoiceClips.mockRejectedValue(network)],
    [
        "a recording the website does not have",
        "download",
        () =>
            mocks.prepareVoiceClips.mockRejectedValue({ ...network, category: "missing-resource" }),
    ],
    ["no sound server", "playback", () => mocks.port.mockResolvedValue(0)],
    [
        "a refused playback",
        "playback",
        () => {
            vi.stubGlobal(
                "Audio",
                class extends FakeAudio {
                    override play = vi.fn(() => Promise.reject(new Error("NotAllowedError")));
                },
            );
        },
    ],
])("%s is reported once and logged", async (_, failure, arrange) => {
    arrange();
    const report = callbacks();
    speak(request, report);
    await settle();
    expect(report.onError).toHaveBeenCalledExactlyOnceWith(failure);
    expect(report.onEnd).not.toHaveBeenCalled();
    expect(mocks.warn).toHaveBeenCalledOnce();
});

test("a recording that cannot be decoded or never ends is reported", async () => {
    const broken = callbacks();
    speak(request, broken);
    await settle();
    FakeAudio.last.onerror!();
    await settle();
    expect(broken.onError).toHaveBeenCalledOnce();
    expect(mocks.warn.mock.lastCall![0]).toContain(
        "voice/a.mp3 could not be played (media error 4)",
    );
    const hanging = callbacks();
    speak(request, hanging);
    await vi.advanceTimersByTimeAsync(CLIP_TIMEOUT_MS);
    expect(hanging.onError).toHaveBeenCalledOnce();
    expect(mocks.warn.mock.lastCall![0]).toContain("voice/a.mp3 did not end");
});

test("a failed download ahead stays silent", async () => {
    mocks.prepareVoiceClips.mockRejectedValue(new Error("offline"));
    prepareSpeech("e4", "en");
    await settle();
    expect(mocks.warn).not.toHaveBeenCalled();
});
