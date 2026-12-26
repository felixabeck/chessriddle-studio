import { afterEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import tauriConfig from "../../src-tauri/tauri.conf.json";
import { normalizeError } from "./errors";
import { AllowedOriginHttpClient, HttpError, remoteHttp } from "./http";

const client = new AllowedOriginHttpClient(["https://api.example.test"]);

afterEach(() => vi.unstubAllGlobals());

describe("AllowedOriginHttpClient", () => {
    test("rejects an origin before it reaches fetch", async () => {
        const fetchMock = vi.fn();
        vi.stubGlobal("fetch", fetchMock);
        await expect(
            client.get("https://other.example.test/data", {
                schema: z.object({ ok: z.boolean() }),
            }),
        ).rejects.toMatchObject({ kind: "network" } satisfies Partial<HttpError>);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    test("requires successful, schema-valid responses", async () => {
        vi.stubGlobal(
            "fetch",
            vi
                .fn()
                .mockResolvedValue(new Response(JSON.stringify({ nope: true }), { status: 200 })),
        );
        await expect(
            client.get("https://api.example.test/data", { schema: z.object({ ok: z.boolean() }) }),
        ).rejects.toMatchObject({ kind: "schema" } satisfies Partial<HttpError>);
    });

    test("classifies a missing manifest as a status failure", async () => {
        vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
        await expect(
            client.get("https://api.example.test/manifest", { schema: z.array(z.unknown()) }),
        ).rejects.toMatchObject({ kind: "status", status: 404 } satisfies Partial<HttpError>);
    });

    test("an answer that is not JSON is a schema failure", async () => {
        vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<html>")));
        await expect(
            client.get("https://api.example.test/data", { schema: z.unknown() }),
        ).rejects.toMatchObject({ kind: "schema" } satisfies Partial<HttpError>);
    });

    test("a connection lost while the answer arrives is a network failure", async () => {
        const body = new ReadableStream({
            pull: (controller) => controller.error(new TypeError("connection lost")),
        });
        vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body)));
        await expect(
            client.get("https://api.example.test/data", { schema: z.object({}) }),
        ).rejects.toMatchObject({ kind: "network" } satisfies Partial<HttpError>);
    });

    test("a refused request carries its status like a native command's failure", () => {
        expect(normalizeError(new HttpError("status", "refused", 429))).toEqual({
            category: "network",
            backendCategory: "network",
            message: "refused",
            remoteHttpRejection: { status: 429, authorizationSent: false },
        });
        expect(normalizeError(new HttpError("timeout", "late"))).toEqual({
            category: "network",
            backendCategory: "network",
            message: "late",
        });
    });

    test("classifies cancelled requests", async () => {
        const controller = new AbortController();
        controller.abort();
        vi.stubGlobal(
            "fetch",
            vi.fn().mockRejectedValue(new DOMException("Aborted", "AbortError")),
        );
        await expect(
            client.get("https://api.example.test/data", {
                schema: z.unknown(),
                signal: controller.signal,
            }),
        ).rejects.toMatchObject({ kind: "abort" } satisfies Partial<HttpError>);
    });
});

describe("remoteHttp", () => {
    test.each([
        "https://www.encroissant.org/databases",
        "https://lichess.org/api/user/someone",
        "https://explorer.lichess.org/masters",
        "https://tablebase.lichess.org/standard",
        "https://api.chess.com/pub/player/someone",
        "https://www.chess.com/game/live/1",
    ])("rejects %s before it reaches fetch", async (address) => {
        const fetchMock = vi.fn();
        vi.stubGlobal("fetch", fetchMock);
        await expect(remoteHttp.get(address, { schema: z.unknown() })).rejects.toMatchObject({
            kind: "network",
        } satisfies Partial<HttpError>);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    test("the window's policy lets the renderer connect to ChessDB as its only outside service", () => {
        const connect = tauriConfig.app.security.csp
            .split(";")
            .map((directive) => directive.trim().split(" "))
            .find(([name]) => name === "connect-src")!;
        expect(connect.filter((source) => source.startsWith("https:"))).toEqual([
            "https://www.chessdb.cn",
        ]);
    });
});
