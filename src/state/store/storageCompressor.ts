import { warnSafely } from "@/platform/errors";
import { info } from "@/platform/native";

/** A request without a reply after this long counts as a failed worker. */
export const STORAGE_COMPRESSOR_REPLY_TIMEOUT_MS = 5_000;

type Reply = { id: number; compressed?: string; error?: string };
type Request = {
    resolve: (compressed: string) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
};

/**
 * One worker for the app's lifetime compresses tab trees for the debounced tree storage flush
 * (f-20261201-06: about 90 ms of main-thread time per edit of a 6,500-move tree). Each request
 * carries an id and a reply resolves only its own request. A worker that cannot start, raises
 * `error` or `messageerror`, refuses a message, returns an error, or leaves a request unanswered
 * for STORAGE_COMPRESSOR_REPLY_TIMEOUT_MS is terminated and not used again: every outstanding
 * request rejects, and `compress` returns null from then on, so the caller compresses on the
 * main thread. Outstanding requests are bounded by the caller (one per tab).
 */
class StorageCompressor {
    private worker: Worker | null = null;
    private broken = typeof Worker === "undefined";
    private announced = false;
    private nextId = 0;
    private readonly requests = new Map<number, Request>();

    /** Starts the worker if it is not running. False once it cannot be used: `compress` returns null. */
    ensureStarted(): boolean {
        return this.start() !== null;
    }

    compress(json: string): Promise<string> | null {
        const worker = this.start();
        if (!worker) return null;
        const id = ++this.nextId;
        return new Promise<string>((resolve, reject) => {
            const timer = setTimeout(
                () => this.fail(new Error("no reply within the timeout")),
                STORAGE_COMPRESSOR_REPLY_TIMEOUT_MS,
            );
            this.requests.set(id, { resolve, reject, timer });
            try {
                worker.postMessage({ id, json });
            } catch (error) {
                this.fail(error instanceof Error ? error : new Error(String(error)));
            }
        });
    }

    private start(): Worker | null {
        if (this.broken) return null;
        if (this.worker) return this.worker;
        try {
            const worker = new Worker(new URL("./storageCompressor.worker.ts", import.meta.url), {
                type: "module",
            });
            worker.onmessage = (event: MessageEvent<Reply>) => this.settle(event.data);
            worker.onmessageerror = () => this.fail(new Error("a reply could not be read"));
            worker.onerror = (event) => {
                event.preventDefault();
                this.fail(new Error(event.message || "the worker failed"));
            };
            this.worker = worker;
            return worker;
        } catch (error) {
            this.fail(error instanceof Error ? error : new Error(String(error)));
            return null;
        }
    }

    private settle({ id, compressed, error }: Reply) {
        const request = this.requests.get(id);
        if (!request) return;
        if (typeof compressed !== "string") {
            this.fail(new Error(error ?? "the worker returned no value"));
            return;
        }
        this.requests.delete(id);
        clearTimeout(request.timer);
        if (!this.announced) {
            this.announced = true;
            void info("Tree storage compresses in a worker").catch(() => undefined);
        }
        request.resolve(compressed);
    }

    private fail(error: Error) {
        if (!this.broken) {
            warnSafely(`Tree storage compresses on the main thread: ${error.message}`);
        }
        this.broken = true;
        this.worker?.terminate();
        this.worker = null;
        const requests = [...this.requests.values()];
        this.requests.clear();
        for (const request of requests) {
            clearTimeout(request.timer);
            request.reject(error);
        }
    }
}

export const storageCompressor = new StorageCompressor();
