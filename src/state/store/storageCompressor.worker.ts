import { compressStorageJson } from "./debouncedStorage";

// Compresses a serialized tab tree off the main thread with the same function the main thread
// uses (`serializeStorageValue`), so the stored bytes are identical.
self.onmessage = (event: MessageEvent<{ id: number; json: string }>) => {
    const { id, json } = event.data;
    try {
        self.postMessage({ id, compressed: compressStorageJson(json) });
    } catch (error) {
        self.postMessage({ id, error: String(error) });
    }
};
