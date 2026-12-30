import { atom, type createStore } from "jotai";
import type { PersonalSegment, PlaybackControl, SpeechArtefact, SpeechPlayback } from "@/bindings";
import { translationFor } from "@/i18n";
import { warn } from "@/platform/native";
import { tauri } from "@/platform/tauri";
import { coachVoicesAtom, coachVoiceSpeedAtom, soundVolumeAtom } from "@/state/atoms";
import type { CoachReadAloud } from "@/state/preferenceSchemas";
import { type PersonalAnswerMessage, personalConversationAtom } from "@/state/personalCoach";
import { isAbortError, subscribeUntil } from "@/state/subscribeUntil";
import { personalGameLinkLabel } from "./PersonalCoachGameLink";
import { repertoireLinkParts } from "./PersonalCoachRepertoireLink";
import {
    type AnswerSpeechWords,
    type SpokenRange,
    answerSpeechChunks,
    differingLetters,
    moveVocabulary,
} from "@/utils/coach/answerSpeech";
import {
    getSpeechCatalog,
    helperFor,
    installSpeechEntry,
    isInstalled,
    type SpeechCatalogEntry,
    type SpeechHelperEntry,
    type SpeechVoiceEntry,
    voiceFor,
    voicesOf,
} from "@/utils/coach/speechCatalog";
import { localePieceLetters } from "@/utils/moveNotation";
import { rootHalfMoves } from "@/utils/treeReducer";

/**
 * Reading Coach answers aloud (coach voice, O8): one job at a time across the app. The renderer
 * mints the job id and drops every event of another id; stopping, a new question, closing the
 * Coach and Esc end the job.
 */

type Store = ReturnType<typeof createStore>;

/** What was asked to be read, to read it again in another voice. */
type ReadingRequest = {
    message: PersonalAnswerMessage;
    question: string | null;
    uiLanguage: string;
};

/** The answer being read, if any. */
export type CoachReading = {
    jobId: string;
    messageId: string;
    /** `preparing` until the first chunk plays. */
    status: "preparing" | "playing" | "paused";
    /** The line move being spoken, as `<segment>:<move>`. */
    marker: string | null;
    /** The chunk being spoken; `null` until the first one plays. */
    chunk: number | null;
    /** The places of the answer each chunk says. */
    sources: readonly (readonly SpokenRange[])[];
    /** The speed the job was last asked to read at; 1 is the voice's own. */
    speed: number;
    /** The voice that reads, the others of its language and what it reads; `null` until known. */
    voice: {
        language: string;
        id: string;
        all: readonly SpeechVoiceEntry[];
        request: ReadingRequest;
    } | null;
    /** Started by "Read answers aloud", not by the player's click. */
    byItself: boolean;
};

const NOTHING_SPOKEN: readonly SpokenRange[] = [];

/** The places of the answer being spoken now. */
export function spokenRanges(reading: CoachReading | null): readonly SpokenRange[] {
    if (!reading || reading.chunk === null) return NOTHING_SPOKEN;
    return reading.sources[reading.chunk] ?? NOTHING_SPOKEN;
}

/** Why an answer could not be read. */
export type CoachReadingProblem =
    | { kind: "noVoice"; language: string }
    /** The catalog has no speech program for this system. */
    | { kind: "noHelper" }
    /** What must be downloaded first: the helper, the voice or both. */
    | { kind: "needsDownload"; entries: SpeechCatalogEntry[] }
    | { kind: "failed"; message: string };

export const coachReadingAtom = atom<CoachReading | null>(null);
export const coachReadingProblemAtom = atom<{
    messageId: string;
    problem: CoachReadingProblem;
} | null>(null);

/**
 * What to read once the downloads that `coachReadingProblemAtom` asks for are there. Whatever ends
 * a reading ends this wish too; the downloads and their request go on.
 */
const readOnceDownloadedAtom = atom<ReadingRequest | null>(null);

/**
 * The downloads that `coachReadingProblemAtom` asks for are there: the answer that waits for them
 * is read, and a request nobody waits for any more just goes.
 */
export function settleSpeechDownloads(store: Store): void {
    const wished = store.get(readOnceDownloadedAtom);
    if (wished) void readAnswer(store, wished.message, wished.question, wished.uiLanguage);
    else store.set(coachReadingProblemAtom, null);
}

/**
 * A voice the player picked, shown by `CoachVoiceOffer`: it takes over once it is installed, and
 * `current` reads until then. `again` is the answer to read again in it: the last one read in its
 * language since it was picked, unless the player stopped the reading.
 */
export type VoiceOffer = {
    language: string;
    voice: SpeechVoiceEntry;
    current: SpeechVoiceEntry;
    again: ReadingRequest | null;
    installing: boolean;
};
export const voiceOfferAtom = atom<VoiceOffer | null>(null);

/**
 * The player picked `voice` for `language`, where `current` reads now. The offer stays until it is
 * answered or another voice is picked; picking the one being installed again changes nothing.
 */
export function offerVoice(
    store: Store,
    { language, voice, current }: Pick<VoiceOffer, "language" | "voice" | "current">,
): void {
    const offer = store.get(voiceOfferAtom);
    if (offer?.installing && offer.voice.id === voice.id) return;
    const reading = store.get(coachReadingAtom);
    const again = reading?.voice?.language === language ? reading.voice.request : null;
    store.set(
        voiceOfferAtom,
        voice.id === current.id ? null : { language, voice, current, again, installing: false },
    );
}

/** The offered voice becomes its language's voice; the answer in `again` is read again in it. */
export function takeOfferedVoice(store: Store): void {
    const offer = store.get(voiceOfferAtom);
    if (!offer) return;
    const { language, voice, again } = offer;
    store.set(voiceOfferAtom, null);
    store.set(coachVoicesAtom, { ...store.get(coachVoicesAtom), [language]: voice.id });
    if (again) void readAnswer(store, again.message, again.question, again.uiLanguage);
}

/**
 * Installs the offered voice and lets it take over, whatever is still shown by then. A failure
 * leaves the offer; a voice picked meanwhile wins.
 */
export async function installOfferedVoice(store: Store): Promise<void> {
    const voice = store.get(voiceOfferAtom)?.voice;
    if (!voice) return;
    const update = (installing: boolean) =>
        store.set(voiceOfferAtom, (offer) =>
            offer?.voice.id === voice.id ? { ...offer, installing } : offer,
        );
    update(true);
    try {
        await installSpeechEntry(voice);
    } catch (error) {
        update(false);
        throw error;
    }
    if (store.get(voiceOfferAtom)?.voice.id === voice.id) takeOfferedVoice(store);
}

let catalog: Promise<SpeechCatalogEntry[]> | null = null;

/** The verified catalog, loaded once; a failed load is tried again next time. */
export function speechCatalog(): Promise<SpeechCatalogEntry[]> {
    catalog ??= getSpeechCatalog().catch((error: unknown) => {
        catalog = null;
        throw error;
    });
    return catalog;
}

/** All of an answer's prose, for telling its language. */
function answerProse(segments: readonly PersonalSegment[]): string {
    return segments
        .filter(
            (segment): segment is Extract<PersonalSegment, { type: "text" }> =>
                segment.type === "text",
        )
        .map((segment) => segment.text)
        .join(" ");
}

/**
 * The language to read in: the answer's, else the question's, else the app's. Detection gives up on
 * short or mixed text rather than guess.
 */
export async function answerLanguage(
    segments: readonly PersonalSegment[],
    question: string | null,
    uiLanguage: string,
): Promise<string> {
    const answer = await tauri.speechDetectLanguage(answerProse(segments));
    if (answer) return answer;
    if (question) {
        const asked = await tauri.speechDetectLanguage(question);
        if (asked) return asked;
    }
    return uiLanguage.split("-")[0];
}

/** The words of `language` a reading needs. */
export async function speechWords(language: string): Promise<AnswerSpeechWords | null> {
    const vocabulary = moveVocabulary(language);
    if (!vocabulary) return null;
    const t = await translationFor(language);
    return {
        vocabulary,
        localLetters: differingLetters(localePieceLetters(language)),
        numberLocale: language,
        minus: t("CoachVoice.Speech.Minus"),
        plus: t("CoachVoice.Speech.Plus"),
        then: t("CoachVoice.Speech.Then"),
        mates: (side, moves) =>
            side === "white"
                ? t("CoachVoice.Speech.WhiteMates", { count: moves })
                : t("CoachVoice.Speech.BlackMates", { count: moves }),
        clock: (hours, minutes, seconds) =>
            [
                hours > 0 ? t("CoachVoice.Speech.Hours", { count: hours }) : "",
                hours > 0 || minutes > 0 ? t("CoachVoice.Speech.Minutes", { count: minutes }) : "",
                t("CoachVoice.Speech.Seconds", { count: seconds }),
            ]
                .filter(Boolean)
                .join(" "),
        changes: t("CoachVoice.Speech.Changes"),
        proposal: t("CoachVoice.Speech.Proposal"),
    };
}

/** How a link is named aloud: what its button shows, in the answer's language. */
function linkLabel(
    t: Awaited<ReturnType<typeof translationFor>>,
    language: string,
    segment: Extract<PersonalSegment, { type: "game" | "puzzle" | "repertoire" | "studio" }>,
): string {
    switch (segment.type) {
        case "game":
            return personalGameLinkLabel(t, segment.game, language);
        case "puzzle":
            return t("PersonalCoach.PuzzleLink.Label", { id: segment.puzzle.puzzleId });
        case "repertoire":
            // English SAN: the reading turns it into the answer language's move words.
            return repertoireLinkParts(segment.link, (san) => san).join(", ");
        case "studio":
            // Unnamed only when the feedback form's name could not be asked.
            return segment.link.label || t("Menu.Help.SendFeedback");
    }
}

/** The read volume: the move sounds' volume, full where they are silent. */
function readingVolume(store: Store): number {
    const volume = store.get(soundVolumeAtom);
    return volume > 0 ? volume : 1;
}

/** The speed the player chose; 1 is the voice's own. */
const chosenSpeed = (store: Store) => store.get(coachVoiceSpeedAtom) / 100;

/** What the helper and one more artefact (a voice, the recognizer) still need before they run. */
export type SpeechReadiness<E> =
    | { kind: "ready"; helper: SpeechHelperEntry; artefact: E }
    /** The catalog has no speech program for this system. */
    | { kind: "noHelper" }
    | { kind: "needsDownload"; entries: SpeechCatalogEntry[] };

export function speechReadiness<E extends SpeechCatalogEntry>(
    entries: readonly SpeechCatalogEntry[],
    installed: readonly SpeechArtefact[],
    artefact: E,
): SpeechReadiness<E> {
    const helper = helperFor(entries);
    if (!helper) return { kind: "noHelper" };
    const missing = [helper, artefact].filter((entry) => !isInstalled(entry, installed));
    if (missing.length > 0) return { kind: "needsDownload", entries: missing };
    return { kind: "ready", helper, artefact };
}

const isCurrent = (store: Store, jobId: string) => store.get(coachReadingAtom)?.jobId === jobId;

/** How long a reading waits at most for the list of changes its answer made. */
export const CHANGES_WAIT_MS = 2000;

/**
 * `message` as the conversation has it now, once its list of changes is read: an answer is added
 * before that list, so one read by itself would not say that the Coach made changes. The wait ends
 * with the job, and after `CHANGES_WAIT_MS`.
 */
async function withItsChanges(
    store: Store,
    jobId: string,
    message: PersonalAnswerMessage,
): Promise<PersonalAnswerMessage> {
    const current = () =>
        store
            .get(personalConversationAtom)
            .messages.find(
                (candidate): candidate is PersonalAnswerMessage =>
                    candidate.id === message.id && candidate.role === "assistant",
            ) ?? message;
    const bound = new AbortController();
    const timer = setTimeout(() => bound.abort(), CHANGES_WAIT_MS);
    try {
        return await subscribeUntil(
            bound.signal,
            (check) => {
                const stops = [personalConversationAtom, coachReadingAtom].map((source) =>
                    store.sub(source, check),
                );
                return () => stops.forEach((stop) => stop());
            },
            () => {
                const answer = current();
                return answer.changes?.status === "loading" && isCurrent(store, jobId)
                    ? undefined
                    : answer;
            },
        );
    } catch (error) {
        if (!isAbortError(error)) throw error;
        return current();
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Reads `message` aloud, ending any reading that runs or waits for its downloads. Problems (no voice for the language, a
 * download needed, a failure) are left in `coachReadingProblemAtom` for the answer to show; one that
 * needs a download is read after it (`settleSpeechDownloads`).
 */
export async function readAnswer(
    store: Store,
    message: PersonalAnswerMessage,
    question: string | null,
    uiLanguage: string,
    byItself = false,
): Promise<void> {
    const segments = message.segments;
    if (!segments || segments.length === 0) return;
    stopReading(store);
    const jobId = crypto.randomUUID();
    const request = { message, question, uiLanguage };
    store.set(coachReadingAtom, {
        jobId,
        messageId: message.id,
        status: "preparing",
        marker: null,
        chunk: null,
        sources: [],
        speed: chosenSpeed(store),
        voice: null,
        byItself,
    });
    store.set(coachReadingProblemAtom, null);
    const fail = (problem: CoachReadingProblem) => {
        if (!isCurrent(store, jobId)) return;
        store.set(coachReadingAtom, null);
        store.set(coachReadingProblemAtom, { messageId: message.id, problem });
        if (problem.kind === "needsDownload") store.set(readOnceDownloadedAtom, request);
    };
    try {
        const [entries, installed, language] = await Promise.all([
            speechCatalog(),
            tauri.speechInstalled(),
            answerLanguage(segments, question, uiLanguage),
        ]);
        if (!isCurrent(store, jobId)) return;
        const voice = voiceFor(
            entries,
            language,
            uiLanguage,
            store.get(coachVoicesAtom)[language],
            installed,
        );
        const words = voice ? await speechWords(language) : null;
        if (!voice || !words) return fail({ kind: "noVoice", language });
        const readiness = speechReadiness(entries, installed, voice);
        if (readiness.kind !== "ready") return fail(readiness);
        const { helper } = readiness;
        const t = await translationFor(language);
        const answer = await withItsChanges(store, jobId, message);
        if (!isCurrent(store, jobId)) return;
        const chunks = answerSpeechChunks(
            segments,
            answer.board?.fen ?? "",
            words,
            (segment) => linkLabel(t, language, segment),
            {
                changes: answer.changes?.status === "loaded" && answer.changes.changes.length > 0,
                proposal: Boolean(answer.planProposal || answer.tasksProposal),
            },
            rootHalfMoves,
        );
        // Nothing to say (an answer of links without words, say): the reading just ends.
        if (chunks.length === 0) {
            if (isCurrent(store, jobId)) store.set(coachReadingAtom, null);
            return;
        }
        const speed = chosenSpeed(store);
        store.set(
            coachReadingAtom,
            (reading) =>
                reading && {
                    ...reading,
                    speed,
                    voice: { language, id: voice.id, all: voicesOf(entries, language), request },
                    sources: chunks.map((chunk) => chunk.source),
                },
        );
        store.set(
            voiceOfferAtom,
            (offer) => offer && { ...offer, again: offer.language === language ? request : null },
        );
        await tauri.speechPlay({
            jobId,
            helper: { id: helper.id, sha256: helper.sha256 },
            helperVersion: helper.version,
            voice: { id: voice.id, sha256: voice.sha256 },
            chunks: chunks.map(({ source: _, ...chunk }) => chunk),
            speed,
            volume: readingVolume(store),
        });
    } catch (error) {
        fail({ kind: "failed", message: error instanceof Error ? error.message : String(error) });
    }
}

/**
 * Sends a control for a job. The renderer's state already says what the player asked for; a
 * control that does not reach the native side is logged, and the job's own end event (or the
 * next job, which replaces it) settles the rest.
 */
function control(jobId: string, action: PlaybackControl): void {
    tauri.speechPlaybackControl(jobId, action).catch((error: unknown) => {
        warn(`speech control ${JSON.stringify(action)} for ${jobId} failed: ${String(error)}`);
    });
}

/** Ends the reading that runs or waits for its downloads, if any. */
export function stopReading(store: Store): void {
    store.set(readOnceDownloadedAtom, null);
    store.set(voiceOfferAtom, (offer) => offer && { ...offer, again: null });
    const reading = store.get(coachReadingAtom);
    if (!reading) return;
    store.set(coachReadingAtom, null);
    control(reading.jobId, "stop");
}

export function pauseReading(store: Store): void {
    const reading = store.get(coachReadingAtom);
    if (reading?.status !== "playing") return;
    store.set(coachReadingAtom, { ...reading, status: "paused" });
    control(reading.jobId, "pause");
}

export function resumeReading(store: Store): void {
    const reading = store.get(coachReadingAtom);
    if (reading?.status !== "paused") return;
    store.set(coachReadingAtom, { ...reading, status: "playing" });
    control(reading.jobId, "resume");
}

export function skipParagraph(store: Store): void {
    const reading = store.get(coachReadingAtom);
    if (!reading || reading.status === "preparing") return;
    control(reading.jobId, "skipParagraph");
}

/**
 * Reads on at the speed the player chose, wherever they chose it: the sentence being spoken starts
 * again at it. A reading still being prepared takes it once its first chunk plays.
 */
export function syncReadingSpeed(store: Store): void {
    const reading = store.get(coachReadingAtom);
    const speed = chosenSpeed(store);
    if (!reading || reading.status === "preparing" || reading.speed === speed) return;
    store.set(coachReadingAtom, { ...reading, speed });
    control(reading.jobId, { setSpeed: speed });
}

/** Applies a playback event to the current reading; events of other jobs are dropped. */
export function applyPlaybackEvent(store: Store, event: SpeechPlayback): void {
    const reading = store.get(coachReadingAtom);
    if (!reading || reading.jobId !== event.jobId) return;
    const { kind } = event;
    if (kind.type === "chunkStarted") {
        store.set(coachReadingAtom, {
            ...reading,
            status: reading.status === "paused" ? "paused" : "playing",
            marker: kind.marker ?? null,
            chunk: kind.index,
        });
        return;
    }
    store.set(coachReadingAtom, null);
    if (kind.reason === "failed") {
        store.set(coachReadingProblemAtom, {
            messageId: reading.messageId,
            problem: { kind: "failed", message: kind.error?.message ?? "" },
        });
    }
}

/**
 * The questions asked by voice, by their message id: live-turn state only, never saved with a
 * conversation. An answer to one of them is read aloud by itself under "When I asked by voice".
 */
export const voiceQuestionIdsAtom = atom<ReadonlySet<string>>(new Set<string>());

/** Whether a newly completed answer is read aloud by itself. */
export function shouldReadAloud(preference: CoachReadAloud, askedByVoice: boolean): boolean {
    return preference === "always" || (preference === "voice" && askedByVoice);
}
