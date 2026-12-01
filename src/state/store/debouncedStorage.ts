import LZString from "lz-string";

// Tree state is persisted compressed. A ~6,600-node game serializes to ~1.5MB of JSON, which
// fills the ~5MB sessionStorage quota after a couple of tabs. compressToUTF16 shrinks it ~5x
// with an exact (lossless) round-trip and stays synchronous (no async hydration / flash). The
// seed writes in createTab / ImportModal use these same helpers so the store reads them back.
export function serializeStorageValue(value: unknown): string {
    return compressStorageJson(storageJson(value));
}

/** The serialization half of `serializeStorageValue`. */
export function storageJson(value: unknown): string {
    return JSON.stringify(value);
}

/**
 * The compression half of `serializeStorageValue`. The tree storage flush runs it in a worker
 * (`storageCompressor.worker.ts`) on `storageJson` output, so both paths store identical bytes.
 */
export function compressStorageJson(json: string): string {
    return LZString.compressToUTF16(json);
}

export function deserializeStorageValue<T>(stored: string): T | null {
    try {
        const json = LZString.decompressFromUTF16(stored);
        return json ? (JSON.parse(json) as T) : null;
    } catch {
        return null;
    }
}

/** Compressed first; pretty JSON is the legacy fallback. */
export function decodeCompressedOrJson(stored: string | null): unknown | null {
    if (typeof stored !== "string") return null;
    const compressed = deserializeStorageValue<unknown>(stored);
    if (compressed !== null) return compressed;
    try {
        return JSON.parse(stored) as unknown;
    } catch {
        return null;
    }
}
