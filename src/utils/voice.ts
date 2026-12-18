import { getDefaultStore } from "jotai";
import { errorCategoryOf, safeFailureContext, warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { soundVolumeAtom } from "@/state/atoms";
import type { SpeechLocale } from "./moveSpeech";
import { getSoundServerPort } from "./sound";

/** A recording lasts a few seconds, also at half speed; one that has not ended by then hangs. */
export const CLIP_TIMEOUT_MS = 15_000;

/** Plays one file to its end. Aborting stops the sound and settles the promise. */
function playFile(player: HTMLAudioElement, url: string, rate: number, signal: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        const settle = (finish: () => void) => {
            clearTimeout(timer);
            player.onended = null;
            player.onerror = null;
            signal.removeEventListener("abort", stop);
            finish();
        };
        const stop = () => {
            player.pause();
            settle(resolve);
        };
        const fail = (cause: unknown) => {
            player.pause();
            settle(() => reject(cause));
        };
        const timer = setTimeout(() => fail(new Error(`${url} did not end`)), CLIP_TIMEOUT_MS);
        signal.addEventListener("abort", stop);
        player.onended = () => settle(resolve);
        player.onerror = () =>
            fail(new Error(`${url} could not be played (media error ${player.error?.code})`));
        player.src = url;
        player.playbackRate = rate;
        // The move sounds' volume, but a voice the user turned on is never silent.
        player.volume = getDefaultStore().get(soundVolumeAtom) || 1;
        player.play().catch((cause: unknown) => {
            if (!signal.aborted) fail(cause);
        });
    });
}

function pause(milliseconds: number, signal: AbortSignal) {
    return new Promise<void>((resolve) => {
        const finish = () => {
            clearTimeout(timer);
            signal.removeEventListener("abort", finish);
            resolve();
        };
        const timer = setTimeout(finish, milliseconds);
        signal.addEventListener("abort", finish);
    });
}

/** Why the voice stays silent: a failed download, or anything on this computer. */
export type SpeechFailure = "download" | "playback";

let speaking: AbortController | null = null;

/**
 * Speaks one announcement, instead of the one being spoken. `onEnd` and `onError` come at most
 * once, and neither after the returned function stopped it or another announcement replaced it.
 */
export function speak(
    { text, locale, rate }: { text: string; locale: SpeechLocale; rate: number },
    { onEnd, onError }: { onEnd: () => void; onError: (failure: SpeechFailure) => void },
): () => void {
    speaking?.abort();
    const controller = new AbortController();
    speaking = controller;
    const { signal } = controller;
    const run = async () => {
        const [port, clips] = await Promise.all([
            getSoundServerPort(),
            tauri.prepareVoiceClips(locale, text),
        ]);
        if (port === 0) throw new Error("There is no sound server");
        if (signal.aborted) return;
        const player = new Audio();
        for (const { file, gapAfterMs } of clips) {
            if (signal.aborted) return;
            await playFile(player, `http://127.0.0.1:${port}/voice/${file}`, rate, signal);
            if (gapAfterMs && !signal.aborted) await pause(gapAfterMs / rate, signal);
        }
    };
    const settle = (report: () => void) => {
        if (signal.aborted) return;
        if (speaking === controller) speaking = null;
        report();
    };
    run().then(
        () => settle(onEnd),
        (cause: unknown) =>
            settle(() => {
                warnSafely(
                    `Voice output failed (${locale}, "${text}"): ${safeFailureContext(cause).message}`,
                );
                const category = errorCategoryOf(cause);
                onError(
                    category === "network" || category === "missing-resource"
                        ? "download"
                        : "playback",
                );
            }),
    );
    return () => controller.abort();
}

/** Downloads the next announcement ahead; a failure shows when it is spoken. */
export function prepareSpeech(text: string, locale: SpeechLocale): void {
    tauri.prepareVoiceClips(locale, text).catch(() => {});
}
