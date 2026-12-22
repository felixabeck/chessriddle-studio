import { beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    speechInstalled: vi.fn(),
    speechInstall: vi.fn(),
    speechRemove: vi.fn(),
    runDownloadJob: vi.fn(),
}));

vi.mock("@/platform/tauri", () => ({
    tauri: {
        speechInstalled: mocks.speechInstalled,
        speechInstall: mocks.speechInstall,
        speechRemove: mocks.speechRemove,
    },
}));
vi.mock("@/platform/native", () => ({ platform: () => "linux" }));
vi.mock("@/hooks/downloadJobs", () => ({ runDownloadJob: mocks.runDownloadJob }));

const { helperFor, installSpeechEntry, voiceFor, SPEECH_PROTOCOL_VERSION } =
    await import("./speechCatalog");
type Entry = import("./speechCatalog").SpeechCatalogEntry;

const signed = { size: 1, downloadLink: "https://example.com/a.tar.gz", signature: "sig" };
const credit = {
    author: "A",
    website: "https://example.com",
    license: { name: "CC0", url: "https://example.com/cc0" },
};
const helper = (os: "linux" | "windows" | "macos", protocol = SPEECH_PROTOCOL_VERSION): Entry => ({
    kind: "helper",
    id: `helper-${os}`,
    os,
    version: "1.0.0",
    protocol,
    sha256: "a".repeat(64),
    ...signed,
});
const voice = (id: string, language: string, gender: "male" | "female" = "female"): Entry => ({
    kind: "voice",
    id,
    language,
    gender,
    name: id,
    credit,
    sha256: "b".repeat(64),
    ...signed,
});

const CATALOG = [
    helper("windows"),
    helper("linux"),
    voice("voice-en-us", "en-US"),
    voice("voice-en-gb", "en-GB"),
    voice("voice-de", "de"),
];

describe("choosing from the catalog", () => {
    test("the helper is this system's and speaks the app's protocol", () => {
        expect(helperFor(CATALOG)?.id).toBe("helper-linux");
        expect(helperFor(CATALOG, "macos")).toBeNull();
        expect(helperFor([helper("linux", SPEECH_PROTOCOL_VERSION + 1)])).toBeNull();
    });

    test("a language's voice follows the app's region and never stands in for another language", () => {
        expect(voiceFor(CATALOG, "en", "en-GB")?.id).toBe("voice-en-gb");
        expect(voiceFor(CATALOG, "en", "en-US")?.id).toBe("voice-en-us");
        // No region of the app's: the first voice of the language.
        expect(voiceFor(CATALOG, "en", "de-DE")?.id).toBe("voice-en-us");
        expect(voiceFor(CATALOG, "de", "en-GB")?.id).toBe("voice-de");
        expect(voiceFor(CATALOG, "ja", "en-US")).toBeNull();
    });

    test("a man reads where there is one, unless the player chose another voice", () => {
        const catalog = [...CATALOG, voice("voice-en-norman", "en-US", "male")];
        for (const ui of ["en-US", "en-GB", "de-DE"])
            expect(voiceFor(catalog, "en", ui)?.id).toBe("voice-en-norman");
        const installed = ["voice-en-gb", "voice-gone", "voice-de"].map((id) => ({
            id,
            sha256: "an older release",
        }));
        expect(voiceFor(catalog, "en", "en-US", "voice-en-gb", installed)?.id).toBe("voice-en-gb");
        // A choice the catalog no longer has, of another language or not installed counts as none.
        for (const gone of ["voice-gone", "voice-de", "voice-en-us"])
            expect(voiceFor(catalog, "en", "en-US", gone, installed)?.id).toBe("voice-en-norman");
    });
});

describe("installSpeechEntry", () => {
    const entry = voice("voice-de", "de");
    const older = { id: "voice-de", sha256: "c".repeat(64) };
    const other = { id: "voice-en-us", sha256: "c".repeat(64) };

    beforeEach(() => {
        vi.clearAllMocks();
        mocks.runDownloadJob.mockImplementation((_id: string, run: (ticket: string) => unknown) =>
            run("ticket"),
        );
        mocks.speechInstall.mockResolvedValue(null);
        mocks.speechRemove.mockResolvedValue(true);
    });

    test("installs under its download job and then removes older releases of the same id only", async () => {
        mocks.speechInstalled
            .mockResolvedValueOnce([older, other])
            .mockResolvedValueOnce([older, other, { id: entry.id, sha256: entry.sha256 }]);
        await installSpeechEntry(entry);
        expect(mocks.runDownloadJob).toHaveBeenCalledWith("speech:voice-de", expect.any(Function));
        expect(mocks.speechInstall).toHaveBeenCalledWith(
            {
                id: entry.id,
                kind: "voice",
                downloadLink: entry.downloadLink,
                sha256: entry.sha256,
                signature: entry.signature,
            },
            "speech:voice-de",
            "ticket",
        );
        expect(mocks.speechRemove.mock.calls).toEqual([[older]]);
    });

    test("an entry already on disk is not downloaded again; the clean-up still runs", async () => {
        mocks.speechInstalled.mockResolvedValue([older, { id: entry.id, sha256: entry.sha256 }]);
        await installSpeechEntry(entry);
        expect(mocks.speechInstall).not.toHaveBeenCalled();
        expect(mocks.speechRemove.mock.calls).toEqual([[older]]);
    });
});
