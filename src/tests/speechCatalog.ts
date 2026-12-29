import type { SpeechHelperEntry } from "@/utils/coach/speechCatalog";

/** The download fields of a speech catalog entry, for entries tests make up. */
export const signedDownload = {
    size: 1,
    downloadLink: "https://example.com/a.tar.gz",
    signature: "sig",
};

/** The speech program for Linux. */
export const LINUX_SPEECH_HELPER: SpeechHelperEntry = {
    kind: "helper",
    id: "helper-linux",
    os: "linux",
    version: "1.0.0",
    protocol: 1,
    sha256: "a".repeat(64),
    ...signedDownload,
};
