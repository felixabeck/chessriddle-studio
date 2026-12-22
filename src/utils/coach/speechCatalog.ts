import speechCatalogDocument from "@/catalogs/speech.json?raw";
import speechCatalogSignature from "@/catalogs/speech.json.minisig?raw";
import { z } from "zod";
import type { SpeechArtefact } from "@/bindings";
import { platform } from "@/platform/native";
import { tauri } from "@/platform/tauri";
import { runDownloadJob } from "@/hooks/downloadJobs";
import { loadSignedCatalog } from "@/utils/signedCatalog";

/**
 * The Coach voice's downloads (O2, O3): the speech helper per system, the voices and the
 * recognizer, from the bundled, detached-signed catalog `src/catalogs/speech.json`. An entry is
 * installed only when a tree with its id and its digest is on disk (`speechInstalled`).
 */

const id = z.string().regex(/^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$/);
const signed = {
    id,
    size: z.number().int().positive(),
    downloadLink: z.string().url(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    signature: z.string().min(1),
};
const credit = z.object({
    author: z.string().min(1).max(200),
    website: z.string().url(),
    license: z.object({ name: z.string().min(1).max(100), url: z.string().url() }),
});

const helperSchema = z.object({
    kind: z.literal("helper"),
    os: z.enum(["linux", "windows", "macos"]),
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
    protocol: z.number().int().positive(),
    ...signed,
});
const voiceSchema = z.object({
    kind: z.literal("voice"),
    language: z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/),
    /** Left out where the source does not say. */
    gender: z.enum(["male", "female"]).optional(),
    name: z.string().min(1).max(100),
    credit,
    ...signed,
});
const recognizerSchema = z.object({
    kind: z.literal("recognizer"),
    name: z.string().min(1).max(100),
    credit,
    ...signed,
});
const entrySchema = z.discriminatedUnion("kind", [helperSchema, voiceSchema, recognizerSchema]);

export type SpeechHelperEntry = z.infer<typeof helperSchema>;
export type SpeechVoiceEntry = z.infer<typeof voiceSchema>;
export type SpeechRecognizerEntry = z.infer<typeof recognizerSchema>;
export type SpeechCatalogEntry = z.infer<typeof entrySchema>;

/** The protocol the helper must speak (`src-tauri/src/speech/protocol.rs`). */
export const SPEECH_PROTOCOL_VERSION = 1;

/** Throws `CatalogVerificationError` when the catalog's signature does not verify. */
export async function getSpeechCatalog(): Promise<SpeechCatalogEntry[]> {
    return await loadSignedCatalog(
        speechCatalogDocument,
        speechCatalogSignature,
        z.array(entrySchema),
    );
}

/** The helper for this system that speaks the app's protocol, if the catalog has one. */
export function helperFor(
    catalog: readonly SpeechCatalogEntry[],
    os: string = platform(),
): SpeechHelperEntry | null {
    return (
        catalog.find(
            (entry): entry is SpeechHelperEntry =>
                entry.kind === "helper" &&
                entry.os === os &&
                entry.protocol === SPEECH_PROTOCOL_VERSION,
        ) ?? null
    );
}

/** The voices that read a language (ISO 639-1), whatever their region. */
export function voicesOf(
    catalog: readonly SpeechCatalogEntry[],
    language: string,
): SpeechVoiceEntry[] {
    const code = language.split("-")[0].toLowerCase();
    return catalog.filter(
        (entry): entry is SpeechVoiceEntry =>
            entry.kind === "voice" && entry.language.split("-")[0] === code,
    );
}

/**
 * The voice for a language (ISO 639-1): the one the player chose while it is installed (in any
 * release), so a removed one never blocks the reading; else a man's voice where there is one (Felix, 2026-12-22), of the UI's region if possible. `null` when the language has no
 * voice: no other language's voice stands in.
 */
export function voiceFor(
    catalog: readonly SpeechCatalogEntry[],
    language: string,
    uiLanguage: string,
    chosen?: string,
    installed: readonly SpeechArtefact[] = [],
): SpeechVoiceEntry | null {
    const voices = voicesOf(catalog, language);
    const region = uiLanguage.split("-")[1];
    const men = voices.filter((voice) => voice.gender === "male");
    const preferred = men.length > 0 ? men : voices;
    return (
        voices.find(
            (voice) => voice.id === chosen && installed.some(({ id }) => id === voice.id),
        ) ??
        preferred.find((voice) => region && voice.language.endsWith(`-${region}`)) ??
        preferred[0] ??
        null
    );
}

export function recognizerOf(catalog: readonly SpeechCatalogEntry[]): SpeechRecognizerEntry | null {
    return (
        catalog.find((entry): entry is SpeechRecognizerEntry => entry.kind === "recognizer") ?? null
    );
}

export function isInstalled(
    entry: Pick<SpeechCatalogEntry, "id" | "sha256">,
    installed: readonly SpeechArtefact[],
): boolean {
    return installed.some(
        (artefact) => artefact.id === entry.id && artefact.sha256 === entry.sha256,
    );
}

export function speechProgressId(entry: Pick<SpeechCatalogEntry, "id">): string {
    return `speech:${entry.id}`;
}

/**
 * Downloads and installs an entry under its own download job, then removes the trees of the same
 * id with another digest (an older release), so one version of each artefact stays. An entry
 * already on disk is not downloaded again, so a retry after a failed clean-up only cleans up.
 */
export async function installSpeechEntry(entry: SpeechCatalogEntry): Promise<void> {
    if (!isInstalled(entry, await tauri.speechInstalled())) {
        await runDownloadJob(speechProgressId(entry), (ticket) =>
            tauri.speechInstall(
                {
                    id: entry.id,
                    kind: entry.kind,
                    downloadLink: entry.downloadLink,
                    sha256: entry.sha256,
                    signature: entry.signature,
                },
                speechProgressId(entry),
                ticket,
            ),
        );
    }
    const installed = await tauri.speechInstalled();
    for (const artefact of installed) {
        if (artefact.id === entry.id && artefact.sha256 !== entry.sha256) {
            await tauri.speechRemove(artefact);
        }
    }
}

export async function removeSpeechEntry(entry: Pick<SpeechCatalogEntry, "id" | "sha256">) {
    await tauri.speechRemove({ id: entry.id, sha256: entry.sha256 });
}
