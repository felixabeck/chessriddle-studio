import { createStore } from "jotai";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { VoiceInput } from "@/bindings";
import type { SpeechCatalogEntry } from "@/utils/coach/speechCatalog";

const mocks = vi.hoisted(() => ({
    speechInstalled: vi.fn(),
    speechPlaybackControl: vi.fn(),
    voiceInputStart: vi.fn(),
    voiceInputStop: vi.fn(),
    voiceInputCancel: vi.fn(),
    getSpeechCatalog: vi.fn(),
}));

vi.mock("@/platform/tauri", () => ({
    tauri: {
        speechInstalled: mocks.speechInstalled,
        speechPlaybackControl: mocks.speechPlaybackControl,
        voiceInputStart: mocks.voiceInputStart,
        voiceInputStop: mocks.voiceInputStop,
        voiceInputCancel: mocks.voiceInputCancel,
    },
}));
vi.mock("@/platform/native", () => ({ platform: () => "linux", warn: vi.fn() }));
vi.mock("@/utils/coach/speechCatalog", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/utils/coach/speechCatalog")>()),
    getSpeechCatalog: mocks.getSpeechCatalog,
}));

const { coachReadingAtom, voiceQuestionIdsAtom } = await import("./coachReading");
const {
    applyVoiceInputEvent,
    cancelVoiceInput,
    claimVoiceQuestion,
    insertRecognized,
    markAskedByVoice,
    startVoiceInput,
    stopVoiceInput,
    voiceInputAtom,
    voiceInputProblemAtom,
} = await import("./coachVoiceInput");

const signed = { size: 1, downloadLink: "https://example.com/a.tar.gz", signature: "sig" };
const HELPER: SpeechCatalogEntry = {
    kind: "helper",
    id: "helper-linux",
    os: "linux",
    version: "1.0.0",
    protocol: 1,
    sha256: "a".repeat(64),
    ...signed,
};
const RECOGNIZER: SpeechCatalogEntry = {
    kind: "recognizer",
    id: "recognizer-whisper-small",
    name: "Whisper small",
    credit: {
        author: "OpenAI",
        website: "https://example.com",
        license: { name: "MIT", url: "https://example.com/mit" },
    },
    sha256: "c".repeat(64),
    ...signed,
};
const installed = (...entries: SpeechCatalogEntry[]) =>
    entries.map((entry) => ({ id: entry.id, sha256: entry.sha256 }));

let store: ReturnType<typeof createStore>;
/** The subscription to the events stands. */
const listening = Promise.resolve();

beforeEach(() => {
    vi.clearAllMocks();
    store = createStore();
    mocks.getSpeechCatalog.mockResolvedValue([HELPER, RECOGNIZER]);
    mocks.speechInstalled.mockResolvedValue(installed(HELPER, RECOGNIZER));
    mocks.voiceInputStart.mockResolvedValue(null);
    mocks.voiceInputStop.mockResolvedValue(true);
    mocks.voiceInputCancel.mockResolvedValue(true);
    mocks.speechPlaybackControl.mockResolvedValue(true);
});

function sessionId(): string {
    const status = store.get(voiceInputAtom);
    if (status.kind === "idle") throw new Error("no session");
    return status.sessionId;
}

const event = (id: string, kind: VoiceInput["kind"]): VoiceInput => ({ sessionId: id, kind });

describe("starting a recording", () => {
    test("records with the installed helper and recognizer and stops a reading", async () => {
        store.set(coachReadingAtom, {
            jobId: "job-1",
            messageId: "answer-1",
            status: "playing",
            marker: null,
            chunk: null,
            sources: [],
            speed: 1,
            voice: null,
            byItself: false,
        });
        await startVoiceInput(store, listening);
        // The microphone is still opening: only its first sound means it records.
        expect(store.get(voiceInputAtom).kind).toBe("starting");
        applyVoiceInputEvent(store, event(sessionId(), { type: "level", level: 0 }));
        expect(store.get(voiceInputAtom).kind).toBe("recording");
        expect(mocks.voiceInputStart).toHaveBeenCalledWith({
            sessionId: sessionId(),
            helper: { id: HELPER.id, sha256: HELPER.sha256 },
            helperVersion: "1.0.0",
            recognizer: { id: RECOGNIZER.id, sha256: RECOGNIZER.sha256 },
        });
        expect(store.get(coachReadingAtom)).toBeNull();
        expect(mocks.speechPlaybackControl).toHaveBeenCalledWith("job-1", "stop");
    });

    test("offers the missing downloads instead of recording", async () => {
        mocks.speechInstalled.mockResolvedValue(installed(HELPER));
        await startVoiceInput(store, listening);
        expect(store.get(voiceInputAtom)).toEqual({ kind: "idle" });
        expect(store.get(voiceInputProblemAtom)).toEqual({
            kind: "needsDownload",
            entries: [RECOGNIZER],
        });
        expect(mocks.voiceInputStart).not.toHaveBeenCalled();
    });

    test("a start that fails says why and leaves nothing running", async () => {
        mocks.voiceInputStart.mockRejectedValue(new Error("the speech helper is not installed"));
        await startVoiceInput(store, listening);
        expect(store.get(voiceInputAtom)).toEqual({ kind: "idle" });
        expect(store.get(voiceInputProblemAtom)).toEqual({
            kind: "unavailable",
            message: "the speech helper is not installed",
        });
    });
});

describe("the session's events", () => {
    test("levels, recognizing and the text reach only the current session", async () => {
        await startVoiceInput(store, listening);
        const id = sessionId();
        expect(applyVoiceInputEvent(store, event("other", { type: "level", level: 0.9 }))).toBe(
            null,
        );
        expect(store.get(voiceInputAtom).kind).toBe("starting");
        applyVoiceInputEvent(store, event(id, { type: "level", level: 0.6 }));
        expect(store.get(voiceInputAtom)).toMatchObject({ kind: "recording", level: 0.6 });
        applyVoiceInputEvent(store, event(id, { type: "recognizing" }));
        expect(store.get(voiceInputAtom)).toEqual({ kind: "recognizing", sessionId: id });
        const text = applyVoiceInputEvent(
            store,
            event(id, { type: "ended", outcome: { type: "text", text: "Was spielt man?" } }),
        );
        expect(text).toBe("Was spielt man?");
        expect(store.get(voiceInputAtom)).toEqual({ kind: "idle" });
        // A late event of the ended session changes nothing.
        expect(
            applyVoiceInputEvent(
                store,
                event(id, { type: "ended", outcome: { type: "text", text: "late" } }),
            ),
        ).toBeNull();
    });

    test("a failure inserts nothing and shows its reason", async () => {
        await startVoiceInput(store, listening);
        const text = applyVoiceInputEvent(
            store,
            event(sessionId(), {
                type: "ended",
                outcome: { type: "failed", error: "nothingHeard" },
            }),
        );
        expect(text).toBeNull();
        expect(store.get(voiceInputProblemAtom)).toEqual({
            kind: "failed",
            error: "nothingHeard",
        });
    });

    test("stop asks for recognition and cancel drops the session", async () => {
        await startVoiceInput(store, listening);
        const id = sessionId();
        applyVoiceInputEvent(store, event(id, { type: "level", level: 0.2 }));
        stopVoiceInput(store);
        expect(store.get(voiceInputAtom)).toEqual({ kind: "recognizing", sessionId: id });
        await vi.waitFor(() => expect(mocks.voiceInputStop).toHaveBeenCalledWith(id));
        cancelVoiceInput(store);
        expect(store.get(voiceInputAtom)).toEqual({ kind: "idle" });
        await vi.waitFor(() => expect(mocks.voiceInputCancel).toHaveBeenCalledWith(id));
    });

    test("a cancel never overtakes the start it cancels", async () => {
        let begin = (_value: null) => {};
        mocks.voiceInputStart.mockReturnValue(
            new Promise<null>((resolve) => {
                begin = resolve;
            }),
        );
        const starting = startVoiceInput(store, listening);
        await vi.waitFor(() => expect(mocks.voiceInputStart).toHaveBeenCalled());
        const id = sessionId();
        cancelVoiceInput(store);
        expect(store.get(voiceInputAtom)).toEqual({ kind: "idle" });
        // The native side does not know the session yet; a cancel now would be ignored there.
        await Promise.resolve();
        expect(mocks.voiceInputCancel).not.toHaveBeenCalled();
        begin(null);
        await starting;
        await vi.waitFor(() => expect(mocks.voiceInputCancel).toHaveBeenCalledWith(id));
    });

    test("without its events nothing is recorded", async () => {
        await startVoiceInput(store, Promise.reject(new Error("no events")));
        expect(mocks.voiceInputStart).not.toHaveBeenCalled();
        expect(store.get(voiceInputProblemAtom)).toEqual({
            kind: "unavailable",
            message: "no events",
        });
    });

    test("a cancel that fails is sent again, and the player is told when that fails too", async () => {
        await startVoiceInput(store, listening);
        mocks.voiceInputCancel.mockRejectedValueOnce(new Error("lost"));
        cancelVoiceInput(store);
        await vi.waitFor(() => expect(mocks.voiceInputCancel).toHaveBeenCalledTimes(2));
        expect(store.get(voiceInputProblemAtom)).toBeNull();

        await startVoiceInput(store, listening);
        mocks.voiceInputCancel.mockRejectedValue(new Error("lost"));
        cancelVoiceInput(store);
        await vi.waitFor(() =>
            expect(store.get(voiceInputProblemAtom)).toEqual({ kind: "stopFailed" }),
        );

        // A new recording replaced the old one before its cancel gave up: nothing stays open.
        store.set(voiceInputProblemAtom, null);
        let giveUp = (_error: Error) => {};
        await startVoiceInput(store, listening);
        mocks.voiceInputCancel.mockReturnValue(
            new Promise<boolean>((_, reject) => {
                giveUp = reject;
            }),
        );
        cancelVoiceInput(store);
        await vi.waitFor(() => expect(mocks.voiceInputCancel).toHaveBeenCalledTimes(5));
        await startVoiceInput(store, listening);
        mocks.voiceInputCancel.mockRejectedValue(new Error("lost"));
        giveUp(new Error("lost"));
        await vi.waitFor(() => expect(mocks.voiceInputCancel).toHaveBeenCalledTimes(6));
        await Promise.resolve();
        expect(store.get(voiceInputProblemAtom)).toBeNull();
    });

    test("a cancel while the downloads are checked opens no microphone", async () => {
        const starting = startVoiceInput(store, listening);
        cancelVoiceInput(store);
        await starting;
        expect(mocks.voiceInputStart).not.toHaveBeenCalled();
        expect(mocks.voiceInputCancel).not.toHaveBeenCalled();
    });
});

describe("recognized text in the draft", () => {
    test("goes to the cursor with a space on each side where needed", () => {
        expect(insertRecognized("", "Was nun?", null)).toEqual({ draft: "Was nun?", cursor: 8 });
        expect(insertRecognized("Frage:", "Was nun?", null)).toEqual({
            draft: "Frage: Was nun?",
            cursor: 15,
        });
        expect(insertRecognized("Erst  dann", "jetzt", { start: 5, end: 5 })).toEqual({
            draft: "Erst jetzt dann",
            cursor: 10,
        });
        expect(insertRecognized("Erstxdann", "jetzt", { start: 4, end: 5 })).toEqual({
            draft: "Erst jetzt dann",
            cursor: 10,
        });
    });

    test("a question sent with it is remembered as asked by voice for its own turn only", () => {
        markAskedByVoice(store, "Was spielt man nach e4?");
        claimVoiceQuestion(store, "Something typed", "question-typed");
        expect(store.get(voiceQuestionIdsAtom).has("question-typed")).toBe(false);
        claimVoiceQuestion(store, "Was spielt man nach e4?", "question-voice");
        expect(store.get(voiceQuestionIdsAtom).has("question-voice")).toBe(true);
        // Claimed once: the same text typed later is not asked by voice.
        claimVoiceQuestion(store, "Was spielt man nach e4?", "question-later");
        expect(store.get(voiceQuestionIdsAtom).has("question-later")).toBe(false);
    });

    test("a spoken question that waited and went out with a typed one counts as asked by voice", () => {
        markAskedByVoice(store, "Was spielt man nach e4?");
        claimVoiceQuestion(store, "Was spielt man nach e4?\n\nUnd nach d4?", "question-joined");
        expect(store.get(voiceQuestionIdsAtom).has("question-joined")).toBe(true);
        markAskedByVoice(store, "e4?");
        claimVoiceQuestion(store, "Was spielt man nach e4?", "question-longer");
        expect(store.get(voiceQuestionIdsAtom).has("question-longer")).toBe(false);
    });
});
