import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { warnSafely } from "@/platform/errors";
import { platform } from "@/platform/native";
import { destroyMainWindow, PAGE_SETTLE_LIMIT_MS } from "./quitWindow";

const steps: string[] = [];

vi.mock("@/platform/native", () => ({
    platform: vi.fn(() => "linux"),
    getCurrentWebviewWindow: () => ({
        destroy: async () => {
            steps.push("ordinary destroy");
        },
    }),
}));
vi.mock("@/platform/errors", () => ({ warnSafely: vi.fn() }));
vi.mock("@/platform/tauri", () => ({
    tauri: {
        closeSettledWindow: async () => {
            steps.push("settled close");
        },
    },
}));

const saveOnClose = () => steps.push("page saved");
const storageAnswer = vi.fn<(name: string) => Promise<boolean>>();

beforeEach(() => {
    steps.length = 0;
    vi.mocked(platform).mockReturnValue("linux");
    vi.mocked(warnSafely).mockClear();
    storageAnswer.mockReset();
    vi.stubGlobal("caches", { has: storageAnswer });
    window.addEventListener("pagehide", saveOnClose);
});

afterEach(() => {
    window.removeEventListener("pagehide", saveOnClose);
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

test("the page saves and its storage answers before its process is ended", async () => {
    let answer!: (found: boolean) => void;
    storageAnswer.mockImplementation(() => {
        steps.push("storage asked");
        return new Promise((resolve) => {
            answer = resolve;
        });
    });
    const quit = destroyMainWindow();
    await Promise.resolve();
    expect(steps).toEqual(["page saved", "storage asked"]);
    answer(false);
    await quit;
    expect(steps).toEqual(["page saved", "storage asked", "settled close"]);
    expect(warnSafely).not.toHaveBeenCalled();
});

test("a page whose storage fails is closed the ordinary way, never ended", async () => {
    storageAnswer.mockRejectedValue(new Error("storage is broken"));
    await destroyMainWindow();
    expect(steps).toEqual(["page saved", "ordinary destroy"]);
    expect(warnSafely).toHaveBeenCalledWith(expect.stringContaining("storage is broken"));
});

test("a page whose storage never answers is closed the ordinary way after the limit", async () => {
    vi.useFakeTimers();
    storageAnswer.mockReturnValue(new Promise(() => undefined));
    const quit = destroyMainWindow();
    await vi.advanceTimersByTimeAsync(PAGE_SETTLE_LIMIT_MS - 1);
    expect(steps).toEqual(["page saved"]);
    await vi.advanceTimersByTimeAsync(1);
    await quit;
    expect(steps).toEqual(["page saved", "ordinary destroy"]);
});

test.each(["macos", "windows"] as const)("%s keeps the ordinary close", async (os) => {
    vi.mocked(platform).mockReturnValue(os);
    await destroyMainWindow();
    expect(steps).toEqual(["ordinary destroy"]);
    expect(storageAnswer).not.toHaveBeenCalled();
});
