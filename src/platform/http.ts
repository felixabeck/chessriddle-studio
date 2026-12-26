import { z } from "zod";
import type { AppError, AppErrorCategory } from "./errors";

type HttpErrorKind = "abort" | "timeout" | "network" | "status" | "schema";

const APP_CATEGORY: Record<HttpErrorKind, AppErrorCategory> = {
    abort: "cancelled",
    timeout: "network",
    network: "network",
    status: "network",
    schema: "unexpected",
};

export class HttpError extends Error {
    /** What `normalizeError` reads: the same shape a native command's failure gets. */
    readonly details: AppError;

    constructor(
        readonly kind: HttpErrorKind,
        message: string,
        readonly status?: number,
    ) {
        super(message);
        this.details = {
            category: APP_CATEGORY[kind],
            message,
            ...(APP_CATEGORY[kind] === "network" ? { backendCategory: "network" } : {}),
            ...(status === undefined
                ? {}
                : { remoteHttpRejection: { status, authorizationSent: false } }),
        };
    }
}

type HttpOptions<T> = Omit<RequestInit, "signal"> & {
    schema: z.ZodType<T, z.ZodTypeDef, unknown>;
    signal?: AbortSignal;
    timeoutMs?: number;
};

function parsedJson(body: string): unknown {
    try {
        return JSON.parse(body);
    } catch {
        throw new HttpError("schema", "Remote service returned an invalid response");
    }
}

export class AllowedOriginHttpClient {
    private readonly origins: Set<string>;

    constructor(origins: readonly string[]) {
        this.origins = new Set(origins);
    }

    async get<T>(path: string, options: HttpOptions<T>): Promise<T> {
        const url = new URL(path);
        if (!this.origins.has(url.origin))
            throw new HttpError("network", "Disallowed remote origin");
        const timeout = AbortSignal.timeout(options.timeoutMs ?? 15_000);
        const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
        // Reading the body can fail like the request itself: the connection or the time runs out.
        const received = async <R>(step: Promise<R>): Promise<R> => {
            try {
                return await step;
            } catch {
                if (options.signal?.aborted) throw new HttpError("abort", "Request cancelled");
                if (timeout.aborted) throw new HttpError("timeout", "Request timed out");
                throw new HttpError("network", "Remote request failed");
            }
        };
        const response = await received(fetch(url, { ...options, signal }));
        if (!response.ok)
            throw new HttpError(
                "status",
                `Remote request failed (${response.status})`,
                response.status,
            );
        const parsed = options.schema.safeParse(parsedJson(await received(response.text())));
        if (!parsed.success)
            throw new HttpError("schema", "Remote service returned an invalid response");
        return parsed.data;
    }
}

/**
 * The origins the renderer itself asks; `connect-src` in `tauri.conf.json` names the same ones.
 * Lichess and Chess.com are reached through native commands.
 */
export const remoteHttp = new AllowedOriginHttpClient(["https://www.chessdb.cn"]);
