import { createStore } from "jotai";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CoachChangeRecord, PersonalSegment } from "@/bindings";
import type { PersonalAnswerChangesState, PersonalAnswerMessage } from "@/state/personalCoach";
import { LINUX_SPEECH_HELPER as HELPER, signedDownload } from "@/tests/speechCatalog";
import type { SpeechVoiceEntry } from "@/utils/coach/speechCatalog";

const mocks = vi.hoisted(() => ({
    speechInstalled: vi.fn(),
    speechDetectLanguage: vi.fn(),
    speechPlay: vi.fn(),
    speechPlaybackControl: vi.fn(),
    getSpeechCatalog: vi.fn(),
    installSpeechEntry: vi.fn(),
}));

vi.mock("@/platform/tauri", () => ({
    tauri: {
        speechInstalled: mocks.speechInstalled,
        speechDetectLanguage: mocks.speechDetectLanguage,
        speechPlay: mocks.speechPlay,
        speechPlaybackControl: mocks.speechPlaybackControl,
    },
}));
vi.mock("@/platform/native", () => ({ platform: () => "linux" }));
// The answer language's words: its key, so a test sees which word was asked for.
vi.mock("@/i18n", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/i18n")>()),
    translationFor: async () => (key: string) => key.split(".").at(-1),
}));
vi.mock("@/utils/coach/speechCatalog", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/utils/coach/speechCatalog")>()),
    getSpeechCatalog: mocks.getSpeechCatalog,
    installSpeechEntry: mocks.installSpeechEntry,
}));

const { coachVoicesAtom, coachVoiceSpeedAtom, soundVolumeAtom } = await import("@/state/atoms");
const { newPersonalConversation, personalConversationAtom } = await import("@/state/personalCoach");
const reading = await import("./coachReading");
const {
    applyPlaybackEvent,
    CHANGES_WAIT_MS,
    coachReadingAtom,
    coachReadingProblemAtom,
    installOfferedVoice,
    offerVoice,
    readAnswer,
    shouldReadAloud,
    spokenRanges,
    stopReading,
    syncReadingSpeed,
    takeOfferedVoice,
    voiceOfferAtom,
} = reading;

const credit = {
    author: "A",
    website: "https://example.com",
    license: { name: "CC0", url: "https://example.com/cc0" },
};
const GERMAN: SpeechVoiceEntry = {
    kind: "voice",
    id: "voice-de-thorsten",
    language: "de",
    gender: "male",
    name: "Thorsten",
    credit,
    sha256: "b".repeat(64),
    ...signedDownload,
};
const OTHER: SpeechVoiceEntry = {
    ...GERMAN,
    id: "voice-de-other",
    gender: "female",
    sha256: "c".repeat(64),
};

function answer(segments: PersonalSegment[], id = "answer-1"): PersonalAnswerMessage {
    return { id, role: "assistant", text: "", state: "completed", segments };
}

const GERMAN_ANSWER = answer([
    { type: "text", text: "Nach 30.Tc2 war die Stellung gewonnen. Bewertung: +1.24" },
]);

let store: ReturnType<typeof createStore>;

beforeEach(() => {
    store = createStore();
    vi.clearAllMocks();
    mocks.getSpeechCatalog.mockResolvedValue([HELPER, GERMAN]);
    mocks.speechInstalled.mockResolvedValue([
        { id: HELPER.id, sha256: HELPER.sha256 },
        { id: GERMAN.id, sha256: GERMAN.sha256 },
    ]);
    mocks.speechDetectLanguage.mockResolvedValue("de");
    mocks.speechPlay.mockResolvedValue(null);
    mocks.speechPlaybackControl.mockResolvedValue(true);
});

describe("readAnswer", () => {
    test("reads the answer in its language with the Coach voice's own speed and the move volume", async () => {
        store.set(coachVoiceSpeedAtom, 130);
        store.set(soundVolumeAtom, 0.4);
        await readAnswer(store, GERMAN_ANSWER, null, "en-US");

        expect(mocks.speechPlay).toHaveBeenCalledTimes(1);
        const job = mocks.speechPlay.mock.calls[0][0];
        expect(job).toMatchObject({
            helper: { id: HELPER.id, sha256: HELPER.sha256 },
            helperVersion: "1.0.0",
            voice: { id: GERMAN.id, sha256: GERMAN.sha256 },
            speed: 1.3,
            volume: 0.4,
        });
        expect(job.chunks.map((chunk: { text: string }) => chunk.text).join(" ")).toContain(
            "30, Turm c2",
        );
        expect(store.get(coachReadingAtom)).toMatchObject({
            jobId: job.jobId,
            messageId: GERMAN_ANSWER.id,
            status: "preparing",
        });
    });

    test("a link to a place of Studio is read by its name, an unnamed feedback link by the form's", async () => {
        await readAnswer(
            store,
            answer([
                { type: "text", text: "Open " },
                { type: "studio", link: { target: "page:library", label: "Library" } },
                { type: "text", text: " or write to us: " },
                { type: "studio", link: { target: "feedback", label: "" } },
            ]),
            null,
            "en-US",
        );
        const said = mocks.speechPlay.mock.calls[0][0].chunks
            .map((chunk: { text: string }) => chunk.text)
            .join(" ");
        expect(said).toContain("Open Library");
        expect(said).toContain("SendFeedback");
    });

    test("the voice the player chose for the language reads", async () => {
        mocks.getSpeechCatalog.mockResolvedValue([HELPER, GERMAN, OTHER]);
        mocks.speechInstalled.mockResolvedValue([HELPER, GERMAN, OTHER]);
        vi.resetModules();
        const fresh = await import("./coachReading");
        store.set(coachVoicesAtom, { en: "voice-en", de: OTHER.id });
        await fresh.readAnswer(store, GERMAN_ANSWER, null, "en-US");
        // A module of its own reads its own atoms: the choice is read from the shared storage.
        expect(mocks.speechPlay.mock.calls[0][0].voice.id).toBe(OTHER.id);
        expect(store.get(fresh.coachReadingAtom)?.voice).toMatchObject({
            language: "de",
            id: OTHER.id,
            all: [{ id: GERMAN.id }, { id: OTHER.id }],
        });
    });

    test("a chosen voice that is not installed does not block the reading", async () => {
        store.set(coachVoicesAtom, { de: OTHER.id });
        mocks.getSpeechCatalog.mockResolvedValue([HELPER, GERMAN, OTHER]);
        vi.resetModules();
        const fresh = await import("./coachReading");
        await fresh.readAnswer(store, GERMAN_ANSWER, null, "en-US");
        expect(mocks.speechPlay.mock.calls[0][0].voice.id).toBe(GERMAN.id);
    });

    test("silent move sounds still read at full volume", async () => {
        store.set(soundVolumeAtom, 0);
        await readAnswer(store, GERMAN_ANSWER, null, "en-US");
        expect(mocks.speechPlay.mock.calls[0][0].volume).toBe(1);
    });

    test("a language without a voice says so and never reads in another language's voice", async () => {
        mocks.speechDetectLanguage.mockResolvedValue("ja");
        await readAnswer(
            store,
            answer([{ type: "text", text: "これは良い手です。" }]),
            null,
            "de-DE",
        );
        expect(mocks.speechPlay).not.toHaveBeenCalled();
        expect(store.get(coachReadingAtom)).toBeNull();
        expect(store.get(coachReadingProblemAtom)).toEqual({
            messageId: "answer-1",
            problem: { kind: "noVoice", language: "ja" },
        });
    });

    test("a system without a speech program says so, not that the language has no voice", async () => {
        mocks.getSpeechCatalog.mockResolvedValue([GERMAN]);
        // The catalog is loaded once; a new module instance sees the new one.
        vi.resetModules();
        const fresh = await import("./coachReading");
        await fresh.readAnswer(store, GERMAN_ANSWER, null, "en-US");
        expect(store.get(fresh.coachReadingProblemAtom)?.problem).toEqual({ kind: "noHelper" });
    });

    test("an answer with nothing to say ends without a problem", async () => {
        await readAnswer(store, answer([{ type: "text", text: "  " }]), null, "en-US");
        expect(mocks.speechPlay).not.toHaveBeenCalled();
        expect(store.get(coachReadingAtom)).toBeNull();
        expect(store.get(coachReadingProblemAtom)).toBeNull();
    });

    test("an undetectable answer falls back to the question's language, then the app's", async () => {
        mocks.speechDetectLanguage.mockResolvedValueOnce(null).mockResolvedValueOnce("de");
        await readAnswer(store, GERMAN_ANSWER, "Welcher Zug ist am besten?", "en-US");
        expect(mocks.speechDetectLanguage).toHaveBeenLastCalledWith("Welcher Zug ist am besten?");
        expect(mocks.speechPlay.mock.calls[0][0].voice.id).toBe(GERMAN.id);

        mocks.speechDetectLanguage.mockResolvedValue(null);
        await readAnswer(store, GERMAN_ANSWER, null, "de-DE");
        expect(mocks.speechPlay.mock.calls[1][0].voice.id).toBe(GERMAN.id);
    });

    test("a missing helper or voice asks for exactly those downloads", async () => {
        mocks.speechInstalled.mockResolvedValue([{ id: HELPER.id, sha256: HELPER.sha256 }]);
        await readAnswer(store, GERMAN_ANSWER, null, "en-US");
        expect(mocks.speechPlay).not.toHaveBeenCalled();
        expect(store.get(coachReadingProblemAtom)?.problem).toEqual({
            kind: "needsDownload",
            entries: [GERMAN],
        });
        // An older release of the voice on disk is not the one the catalog names.
        mocks.speechInstalled.mockResolvedValue([{ id: GERMAN.id, sha256: "c".repeat(64) }]);
        await readAnswer(store, GERMAN_ANSWER, null, "en-US");
        expect(store.get(coachReadingProblemAtom)?.problem).toEqual({
            kind: "needsDownload",
            entries: [HELPER, GERMAN],
        });
    });

    test("a reading started meanwhile wins: the earlier one never starts", async () => {
        let release: (value: string) => void = () => {};
        mocks.speechDetectLanguage.mockImplementationOnce(
            () => new Promise<string>((resolve) => (release = resolve)),
        );
        const first = readAnswer(store, GERMAN_ANSWER, null, "en-US");
        await vi.waitFor(() => expect(mocks.speechDetectLanguage).toHaveBeenCalled());
        const second = readAnswer(
            store,
            answer(GERMAN_ANSWER.segments!, "answer-2"),
            null,
            "en-US",
        );
        release("de");
        await Promise.all([first, second]);
        expect(mocks.speechPlay).toHaveBeenCalledTimes(1);
        expect(store.get(coachReadingAtom)?.messageId).toBe("answer-2");
    });
});

describe("the changes an answer made", () => {
    const change = { id: "change-1" } as CoachChangeRecord;
    const show = (changes: PersonalAnswerChangesState) =>
        store.set(personalConversationAtom, {
            ...newPersonalConversation(),
            messages: [{ ...GERMAN_ANSWER, changes }],
        });
    const spoken = () =>
        mocks.speechPlay.mock.calls[0][0].chunks.map((chunk: { text: string }) => chunk.text);

    /** A reading that has everything but the list of changes. */
    async function waiting() {
        vi.useFakeTimers();
        show({ status: "loading" });
        // As it was added to the conversation: without its changes.
        const done = readAnswer(store, GERMAN_ANSWER, null, "en-US", true);
        await vi.advanceTimersByTimeAsync(CHANGES_WAIT_MS / 2);
        expect(mocks.speechPlay).not.toHaveBeenCalled();
        return { done };
    }
    afterEach(() => vi.useRealTimers());

    test("are said when their list is read only after the answer was added", async () => {
        const { done } = await waiting();
        // The conversation moves on in other ways first.
        show({ status: "loading" });
        await vi.advanceTimersByTimeAsync(1);
        expect(mocks.speechPlay).not.toHaveBeenCalled();
        show({ status: "loaded", changes: [change] });
        await done;
        expect(spoken().at(-1)).toBe("Changes");
    });

    test.each<PersonalAnswerChangesState>([
        { status: "loaded", changes: [] },
        { status: "failed" },
    ])("an empty or failed list adds no sentence", async (changes) => {
        const { done } = await waiting();
        show(changes);
        await done;
        expect(spoken()).not.toContain("Changes");
    });

    test("a list that does not come does not hold the answer back", async () => {
        const { done } = await waiting();
        await vi.advanceTimersByTimeAsync(CHANGES_WAIT_MS / 2);
        await done;
        expect(spoken()).not.toContain("Changes");
    });

    test("a stop during the wait plays nothing", async () => {
        const { done } = await waiting();
        stopReading(store);
        // The wait ends with the reading, before its list or its bound.
        await done;
        expect(mocks.speechPlay).not.toHaveBeenCalled();
    });
});

describe("playback events and controls", () => {
    async function started() {
        await readAnswer(store, GERMAN_ANSWER, null, "en-US");
        return mocks.speechPlay.mock.calls[0][0].jobId as string;
    }

    test("events of another job are ignored; a chunk's marker marks the spoken move", async () => {
        const jobId = await started();
        applyPlaybackEvent(store, {
            jobId: "someone-else",
            kind: { type: "chunkStarted", index: 0, marker: "1:0" },
        });
        expect(store.get(coachReadingAtom)?.marker).toBeNull();
        applyPlaybackEvent(store, {
            jobId,
            kind: { type: "chunkStarted", index: 1, marker: "1:2" },
        });
        expect(store.get(coachReadingAtom)).toMatchObject({ status: "playing", marker: "1:2" });
        applyPlaybackEvent(store, { jobId, kind: { type: "chunkStarted", index: 2 } });
        expect(store.get(coachReadingAtom)?.marker).toBeNull();
        applyPlaybackEvent(store, {
            jobId: "someone-else",
            kind: { type: "ended", reason: "failed" },
        });
        expect(store.get(coachReadingAtom)).not.toBeNull();
        applyPlaybackEvent(store, { jobId, kind: { type: "ended", reason: "finished" } });
        expect(store.get(coachReadingAtom)).toBeNull();
        expect(store.get(coachReadingProblemAtom)).toBeNull();
    });

    test("a failed job shows its reason", async () => {
        const jobId = await started();
        applyPlaybackEvent(store, {
            jobId,
            kind: {
                type: "ended",
                reason: "failed",
                error: { tag: "backend-error", category: "io", message: "no audio output" },
            },
        });
        expect(store.get(coachReadingProblemAtom)).toEqual({
            messageId: GERMAN_ANSWER.id,
            problem: { kind: "failed", message: "no audio output" },
        });
    });

    test("pause, resume and skip go to the current job by its id", async () => {
        const { pauseReading, resumeReading, skipParagraph } = reading;
        const jobId = await started();
        // Nothing is spoken yet: pausing and skipping wait for the first chunk.
        pauseReading(store);
        skipParagraph(store);
        expect(mocks.speechPlaybackControl).not.toHaveBeenCalled();
        applyPlaybackEvent(store, { jobId, kind: { type: "chunkStarted", index: 0 } });
        pauseReading(store);
        expect(store.get(coachReadingAtom)?.status).toBe("paused");
        resumeReading(store);
        expect(store.get(coachReadingAtom)?.status).toBe("playing");
        skipParagraph(store);
        expect(mocks.speechPlaybackControl.mock.calls).toEqual([
            [jobId, "pause"],
            [jobId, "resume"],
            [jobId, "skipParagraph"],
        ]);
    });

    test("the chunk being spoken names its place in the answer", async () => {
        const jobId = await started();
        // The places stay in the renderer; the native side reads chunks only.
        expect(mocks.speechPlay.mock.calls[0][0].chunks[0]).not.toHaveProperty("source");
        const [segment] = GERMAN_ANSWER.segments!;
        const shown = () =>
            spokenRanges(store.get(coachReadingAtom)).map(
                ({ text }) =>
                    segment.type === "text" && text && segment.text.slice(text.start, text.end),
            );
        expect(shown()).toEqual([]);
        applyPlaybackEvent(store, { jobId, kind: { type: "chunkStarted", index: 0 } });
        expect(shown()).toEqual(["Nach 30.Tc2 war die Stellung gewonnen."]);
        applyPlaybackEvent(store, { jobId, kind: { type: "chunkStarted", index: 1 } });
        expect(shown()).toEqual(["Bewertung: +1.24"]);
    });

    test("a new speed goes to the running job once, and waits for the first chunk", async () => {
        const jobId = await started();
        store.set(coachVoiceSpeedAtom, 300);
        syncReadingSpeed(store);
        expect(mocks.speechPlaybackControl).not.toHaveBeenCalled();
        applyPlaybackEvent(store, { jobId, kind: { type: "chunkStarted", index: 0 } });
        syncReadingSpeed(store);
        syncReadingSpeed(store);
        expect(mocks.speechPlaybackControl.mock.calls).toEqual([[jobId, { setSpeed: 3 }]]);
        // Paused it is sent too: resuming sends nothing but the resume.
        reading.pauseReading(store);
        store.set(coachVoiceSpeedAtom, 150);
        syncReadingSpeed(store);
        expect(mocks.speechPlaybackControl).toHaveBeenLastCalledWith(jobId, { setSpeed: 1.5 });
        expect(store.get(coachReadingAtom)?.status).toBe("paused");
    });

    test("stop ends the current job by its id", async () => {
        const jobId = await started();
        stopReading(store);
        expect(mocks.speechPlaybackControl).toHaveBeenCalledWith(jobId, "stop");
        expect(store.get(coachReadingAtom)).toBeNull();
        // Nothing to stop: nothing is sent.
        stopReading(store);
        expect(mocks.speechPlaybackControl).toHaveBeenCalledTimes(1);
    });
});

describe("a picked voice", () => {
    const pick = (voice = OTHER) => offerVoice(store, { language: "de", voice, current: GERMAN });
    const reads = () => mocks.speechPlay.mock.calls.map(([job]) => job.jobId);

    async function reading() {
        await readAnswer(store, GERMAN_ANSWER, null, "en-US");
        const jobId = store.get(coachReadingAtom)!.jobId;
        applyPlaybackEvent(store, { jobId, kind: { type: "chunkStarted", index: 0 } });
        return jobId;
    }

    test("changes neither the voice nor the reading until it is taken, then reads the answer again", async () => {
        const jobId = await reading();
        pick();
        expect(store.get(coachReadingAtom)).toMatchObject({ jobId, status: "playing" });
        expect(store.get(coachVoicesAtom)).toEqual({});
        expect(mocks.speechPlaybackControl).not.toHaveBeenCalled();

        takeOfferedVoice(store);
        expect(store.get(coachVoicesAtom)).toEqual({ de: OTHER.id });
        expect(store.get(voiceOfferAtom)).toBeNull();
        await vi.waitFor(() => expect(reads()).toHaveLength(2));
        // Taken once only.
        takeOfferedVoice(store);
        expect(reads()).toHaveLength(2);
    });

    test("reads the answer again also when the old voice has finished meanwhile", async () => {
        const jobId = await reading();
        pick();
        applyPlaybackEvent(store, { jobId, kind: { type: "ended", reason: "finished" } });
        takeOfferedVoice(store);
        await vi.waitFor(() => expect(reads()).toHaveLength(2));
    });

    test("stays silent after the player stopped the reading, and still becomes the voice", async () => {
        await reading();
        pick();
        stopReading(store);
        takeOfferedVoice(store);
        expect(store.get(coachReadingAtom)).toBeNull();
        expect(store.get(coachVoicesAtom)).toEqual({ de: OTHER.id });
    });

    test("reads the answer read last again, and none of another language", async () => {
        await reading();
        pick();
        const next = { ...GERMAN_ANSWER, id: "answer-2" };
        await readAnswer(store, next, null, "en-US");
        expect(store.get(voiceOfferAtom)?.again?.message.id).toBe("answer-2");
        offerVoice(store, { language: "en", voice: OTHER, current: GERMAN });
        expect(store.get(voiceOfferAtom)?.again).toBeNull();
        await readAnswer(store, next, null, "en-US");
        expect(store.get(voiceOfferAtom)?.again).toBeNull();
    });

    test("picking the present voice drops the offer", () => {
        pick();
        pick(GERMAN);
        expect(store.get(voiceOfferAtom)).toBeNull();
    });

    test("one being installed takes over once it is there, also when it is picked again meanwhile", async () => {
        let done = () => {};
        mocks.installSpeechEntry.mockReturnValue(new Promise<void>((resolve) => (done = resolve)));
        pick();
        const installed = installOfferedVoice(store);
        expect(mocks.installSpeechEntry).toHaveBeenCalledWith(OTHER);
        pick();
        expect(store.get(voiceOfferAtom)).toMatchObject({ installing: true });
        expect(store.get(coachVoicesAtom)).toEqual({});
        done();
        await installed;
        expect(store.get(coachVoicesAtom)).toEqual({ de: OTHER.id });
        expect(store.get(voiceOfferAtom)).toBeNull();
    });

    test("a failed install leaves the offer to answer; a voice picked meanwhile wins", async () => {
        mocks.installSpeechEntry.mockRejectedValueOnce(new Error("offline"));
        pick();
        await expect(installOfferedVoice(store)).rejects.toThrow("offline");
        expect(store.get(voiceOfferAtom)).toMatchObject({ installing: false });

        mocks.installSpeechEntry.mockResolvedValueOnce(undefined);
        const installed = installOfferedVoice(store);
        const third = { ...OTHER, id: "voice-de-third" };
        pick(third);
        await installed;
        expect(store.get(coachVoicesAtom)).toEqual({});
        expect(store.get(voiceOfferAtom)?.voice.id).toBe(third.id);
    });
});

describe("shouldReadAloud", () => {
    test("a typed question is not read by default; a spoken one is; Always and Never decide alone", () => {
        expect(shouldReadAloud("voice", false)).toBe(false);
        expect(shouldReadAloud("voice", true)).toBe(true);
        expect(shouldReadAloud("always", false)).toBe(true);
        expect(shouldReadAloud("never", true)).toBe(false);
    });
});
