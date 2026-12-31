import { beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ error: vi.fn() }));

vi.mock("@/platform/native", () => ({ error: mocks.error, warn: vi.fn() }));

import { boardTabPlace, logCrash, routePlace } from "./crashReport";

beforeEach(() => {
    mocks.error.mockReset().mockResolvedValue(undefined);
});

test("a crash is logged once with its place, redacted message and redacted stack", () => {
    const error = new Error("cannot read /home/anna/Games/secret.pgn, token=abc123");
    error.stack = `Error: ${error.message}\nrender@tauri://localhost/assets/index-1a2b.js:12:34`;

    logCrash(error, boardTabPlace("analysis"));

    expect(mocks.error).toHaveBeenCalledTimes(1);
    const logged = mocks.error.mock.calls[0]?.[0] as string;
    expect(logged).toContain("Crash on board tab (analysis): cannot read [path]");
    expect(logged).toContain("render@tauri://localhost/assets/index-1a2b.js:12:34");
    expect(logged).not.toContain("anna");
    expect(logged).not.toContain("secret.pgn");
    expect(logged).not.toContain("abc123");
});

test("a thrown value without a stack is logged by its message alone", () => {
    logCrash("boom", "page /settings");
    expect(mocks.error).toHaveBeenCalledExactlyOnceWith("Crash on page /settings: boom");
});

test("a page is named by the pattern of its deepest route, not by its address", () => {
    expect(routePlace([{ routeId: "__root__" }, { routeId: "/databases/$databaseId" }])).toBe(
        "page /databases/$databaseId",
    );
    expect(routePlace([])).toBe("page unknown");
});
